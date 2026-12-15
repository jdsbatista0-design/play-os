// Ensaio do primeiro dia (14/12/2026), simulado numa cópia da produção:
// 1) o motorista não conseguia confirmar uma TROCA na rua (o sistema pedia o manômetro, que o motorista não mede);
// 2) os 157 cilindros "sem localização" estão, na vida real, com os clientes: troca e retirada recusavam esses cilindros.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { permissoesEfetivas } from '../src/acesso.js';
import { hojeBR, somarDias } from '../src/regras.js';
import { diaSemana } from '../src/regras_rota.js';
import * as Cil from '../src/cilindros.js';
import * as Ops from '../src/operacoes.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import * as Fluxo from '../src/fluxo.js';

function criarEnvMemoria() {
  const raw = new DatabaseSync(':memory:');
  const wrap = (sql, binds = []) => ({
    _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind(...args) { return wrap(sql, args); },
    async first(col) { const r = raw.prepare(sql).get(...binds); if (!r) return null; return col ? r[col] : r; },
    async all() { return { results: raw.prepare(sql).all(...binds) }; },
    async run() { const i = raw.prepare(sql).run(...binds); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; },
  });
  return {
    DB: {
      prepare(sql) { return wrap(sql, []); },
      async batch(stmts) { const out = []; for (const s of stmts) out.push(s._isQuery ? await s.all() : await s.run()); return out; },
    },
  };
}

function diaUtil(base = hojeBR()) {
  let d = base;
  while ([0, 6].includes(diaSemana(d))) d = somarDias(d, 1);
  return d;
}
const DIA = diaUtil();
const as = (hora, data = DIA) => ({ data, hora });

async function setup() {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  const mk = async (nome, perfil, funcao) => {
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (?,?,'x','y',?,?,1)`)
      .bind(nome, `${nome.toLowerCase()}@play.test`, perfil, funcao).run();
    return { id: r.meta.last_row_id, nome, perfil, funcao, gestao: perfil === 'gestao', permissoes_efetivas: permissoesEfetivas(funcao, perfil, null) };
  };
  const jow = await mk('Jow', 'gestao', 'gestao');
  const alvaro = await mk('Alvaro', 'operacao', 'estoque');
  // Na produção o Wagner está com a função antiga "entrega" (mesmas permissões do motorista)
  const wagner = await mk('Wagner', 'operacao', 'entrega');
  const karen = await mk('Karen', 'vendas', 'vendas');
  const end = { rua: 'Rua Teste', numero: '10', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' };
  const buffet = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Buffet Estrela', documento: '52998224725', whatsapp: '41999990001', ...end });
  const ctr = await Ctr.criar(env, jow, { tipo: 'cilindro', contrato_mae: 1, cliente_id: buffet.id, data_retirada: somarDias(DIA, -10), data_devolucao: somarDias(DIA, 355) });
  await Ctr.aceitarPublico(env, ctr.contrato.token, { nome: 'Buffet Estrela', documento: '52998224725', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1');
  const cheio = async (tipo) => (await Cil.criar(env, jow, { tipo, condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  // Como na produção: cilindro cadastrado sem localização (está com algum cliente, ninguém sabe qual)
  const semLocal = async (codigo, tipo) => {
    await env.DB.prepare(`INSERT INTO cilindros (codigo, tipo, numero_gravado, local, gas, gas_m3, localizacao, condicao_op, situacao_com, propriedade)
      VALUES (?, ?, ?, 'conferir', 'vazio', NULL, 'desconhecida', 'vazio', 'sem_vinculo', 'play')`).bind(codigo, tipo, `S-${codigo}`).run();
    return codigo;
  };
  return { env, jow, alvaro, wagner, karen, buffet, cheio, semLocal };
}

const cil = (env, codigo) => env.DB.prepare(`SELECT localizacao, condicao_op, situacao_com, cliente_id FROM cilindros WHERE codigo = ?`).bind(codigo).first();
const idDe = async (env, codigo) => (await env.DB.prepare(`SELECT id FROM cilindros WHERE codigo = ?`).bind(codigo).first('id'));

test('Motorista confirma a troca na rua sem medir: o cilindro que volta fica em transporte até o estoque medir na Play', async () => {
  const { env, alvaro, wagner, karen, buffet, cheio } = await setup();
  const comCliente = await cheio('T');
  const vaiSair = await cheio('T');
  await Ops.registrarOperacao(env, alvaro, { idempotency_key: 'ent-1', tipo: 'entrega', cliente_id: buffet.id, cilindro_saida: comCliente, pedido_gestor: 'G-1' });
  const kAntigo = await env.DB.prepare(`SELECT id FROM comodatos WHERE cilindro_id = ? AND status = 'aberto'`).bind(await idDe(env, comCliente)).first('id');
  assert.ok(kAntigo, 'Cliente fica com o cilindro em comodato');

  const os = await Fluxo.criarOSRota(env, karen, {
    cliente_id: buffet.id, pedido_gestor: 'G-2', data: DIA, turno: 'manha', nota_numero: 'NF-2',
    itens: [{ tipo: 'troca', cilindro_recolha: comCliente, tamanho: 'T' }],
  }, { agora: as('08:00') });
  await Fluxo.marcarSeparacaoOS(env, alvaro, os.id, { cilindros: { [os.itens[0].id]: vaiSair } });
  await Fluxo.sairComProntos(env, wagner, { data: DIA, turno: 'manha' }, { agora: as('09:00') });

  // A tela do motorista não tem campo de manômetro: ele só confirma o que trocou
  const r = await Ops.concluirParada(env, wagner, os.itens[0].id, { cilindro_entrega: vaiSair, cilindro_recolha: comCliente, evidencia: 'Portaria' });
  assert.equal(r.ok, true);

  const volta = await cil(env, comCliente);
  assert.deepEqual([volta.localizacao, volta.situacao_com], ['em_transporte', 'aguardando_retirada'], 'Volta no caminhão até o estoque medir');
  const saiu = await cil(env, vaiSair);
  assert.deepEqual([saiu.localizacao, saiu.situacao_com, saiu.cliente_id], ['no_cliente', 'em_comodato', buffet.id]);
  const kAnt = await env.DB.prepare(`SELECT status, recolhido_em FROM comodatos WHERE id = ?`).bind(kAntigo).first();
  assert.equal(kAnt.recolhido_em, hojeBR(), 'O prazo do cliente termina no dia da recolha (REGRAS 3)');
  const kNovo = await env.DB.prepare(`SELECT status FROM comodatos WHERE cilindro_id = ? AND status = 'aberto'`).bind(await idDe(env, vaiSair)).first();
  assert.ok(kNovo, 'O cilindro novo abre comodato');

  // Na Play, o estoque recebe e mede: aí o comodato antigo fecha
  await Ops.registrarOperacao(env, alvaro, { idempotency_key: 'rec-1', tipo: 'retirada', cilindro_retorno: comCliente, bar: 0 });
  const naPlay = await cil(env, comCliente);
  assert.deepEqual([naPlay.localizacao, naPlay.condicao_op], ['na_play', 'vazio']);
  assert.equal((await env.DB.prepare(`SELECT status FROM comodatos WHERE id = ?`).bind(kAntigo).first('status')), 'encerrado');
});
