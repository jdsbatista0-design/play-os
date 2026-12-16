// Decisões do Jow em 16/12/2026 para as gavetas:
// - Balcão: "os dois" — quem estiver livre (vendedora ou estoque) entrega, troca e recebe a devolução no balcão;
//   encher cilindro e carga do fornecedor continuam com o estoque.
// - Produção: Josué (montagem) e Matheus (personalização) entram só na separação da decoração.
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
import * as Decor from '../src/decoracao.js';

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
  const karen = await mk('Karen', 'operacao', 'vendas');
  const josue = await mk('Josue', 'operacao', 'montagem');
  const matheus = await mk('Matheus', 'operacao', 'personalizacao');
  const end = { rua: 'Rua Teste', numero: '10', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' };
  const buffet = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Buffet Estrela', documento: '52998224725', whatsapp: '41999990001', ...end });
  const ctr = await Ctr.criar(env, jow, { tipo: 'cilindro', contrato_mae: 1, cliente_id: buffet.id, data_retirada: somarDias(DIA, -10), data_devolucao: somarDias(DIA, 355) });
  await Ctr.aceitarPublico(env, ctr.contrato.token, { nome: 'Buffet Estrela', documento: '52998224725', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1');
  const cheio = async (tipo) => (await Cil.criar(env, jow, { tipo, condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  return { env, jow, karen, josue, matheus, buffet, cheio };
}

const cil = (env, codigo) => env.DB.prepare(`SELECT localizacao, condicao_op, cliente_id FROM cilindros WHERE codigo = ?`).bind(codigo).first();

test('Balcão: a vendedora entrega e troca no balcão quando o cliente tem contrato', async () => {
  const { env, karen, buffet, cheio } = await setup();
  const x = await cheio('PP');
  const y = await cheio('PP');
  await Ops.registrarOperacaoLote(env, karen, { idempotency_key: 'b-1', modo: 'entrega', cliente_id: buffet.id, saidas: [{ codigo: x }], pedido_gestor: 'G-1' });
  assert.deepEqual(Object.values(await cil(env, x)).slice(0, 1), ['no_cliente']);

  await Ops.registrarOperacaoLote(env, karen, {
    idempotency_key: 'b-2', modo: 'troca', cliente_id: buffet.id, pedido_gestor: 'G-2',
    entradas: [{ codigo: x, bar: 0 }], saidas: [{ codigo: y }],
  });
  assert.equal((await cil(env, x)).localizacao, 'na_play');
  assert.equal((await cil(env, y)).localizacao, 'no_cliente');
  assert.equal((await cil(env, y)).cliente_id, buffet.id);
});

test('Balcão: a vendedora não enche cilindro nem registra carga do fornecedor', async () => {
  const { env, karen, cheio } = await setup();
  const x = await cheio('PP');
  await assert.rejects(Ops.registrarOperacao(env, karen, { idempotency_key: 'e-1', tipo: 'preparacao', cilindro_saida: x }), (e) => e.status === 403);
  await assert.rejects(Ops.registrarEntradaFornecedor(env, karen, { nota: 'NF-1', fornecedor: 'White Martins', itens: [{ codigo: x, bar: 200 }] }), (e) => e.status === 403);
});

test('Produção: Josué e Matheus veem e marcam a separação da decoração', async () => {
  const { env, josue, matheus } = await setup();
  for (const u of [josue, matheus]) {
    await assert.doesNotReject(Decor.listaSeparacaoDecor(env, u));
    await assert.rejects(Decor.marcarDecorSeparada(env, u, 999999), (e) => e.status === 404, 'Passa pela permissão e só não acha a decoração');
  }
});

test('Produção: não cria pedido da rota nem movimenta cilindro', async () => {
  const { env, josue, buffet, cheio } = await setup();
  const x = await cheio('PP');
  await assert.rejects(Fluxo.criarOSRota(env, josue, {
    cliente_id: buffet.id, pedido_gestor: 'G-9', data: DIA, turno: 'manha', itens: [{ tipo: 'entrega', tamanho: 'PP' }],
  }), (e) => e.status === 403);
  await assert.rejects(Ops.registrarOperacaoLote(env, josue, { idempotency_key: 'p-1', modo: 'entrega', cliente_id: buffet.id, saidas: [{ codigo: x }], pedido_gestor: 'G-9' }), (e) => e.status === 403);
});

test('Balcão: a vendedora recebe devolução sem etiqueta e cadastra só o casco do cliente', async () => {
  const { env, karen, buffet } = await setup();
  const r = await Ops.registrarOperacaoLote(env, karen, {
    idempotency_key: 'b-prov', modo: 'retirada', cliente_id: buffet.id, entradas: [{ sem_identificacao: true, tipo_estimado: 'PP' }],
  });
  assert.equal(r.provisorios.length, 1, 'o sem etiqueta fica para identificar');
  assert.equal(Cil.balcaoCadastraCasco(karen, { propriedade: 'cliente', dono_cliente_id: buffet.id }), true);
  assert.equal(Cil.balcaoCadastraCasco(karen, { propriedade: 'play' }), false, 'cilindro da Play continua com o estoque');
  const casco = await Cil.criar(env, karen, { tipo: 'PP', propriedade: 'cliente', dono_cliente_id: buffet.id, condicao_op: 'vazio', localizacao: 'no_cliente' }, { balcao: true });
  const c = await env.DB.prepare(`SELECT localizacao, propriedade, dono_cliente_id FROM cilindros WHERE codigo = ?`).bind(casco.criados[0]).first();
  assert.deepEqual({ ...c }, { localizacao: 'na_play', propriedade: 'cliente', dono_cliente_id: buffet.id }, 'casco cadastrado no balcão fica na Play');
  await assert.rejects(Cil.criar(env, karen, { tipo: 'PP', propriedade: 'cliente', dono_cliente_id: buffet.id, condicao_op: 'em_manutencao' }, { balcao: true }), /vazio, cheio ou com sobra/);
});
