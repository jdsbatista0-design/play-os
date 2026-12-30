// Nenhuma OS pode ficar sem saída: para cada situação (normal, torta ou antiga), a pessoa indicada pelo sistema
// faz o que o sistema pede, passo a passo, até concluir. Só com as permissões dela.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cil from '../src/cilindros.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import * as Ops from '../src/operacoes.js';
import { fichaOS } from '../src/os.js';
import { assinar, ASSINATURA } from './apoio/contrato.mjs';
import { criarSituacoes } from './robo/situacoes.mjs';

function memoria() {
  const raw = new DatabaseSync(':memory:');
  const wrap = (sql, b = []) => ({
    _q: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql), bind: (...a) => wrap(sql, a),
    async first(c) { const r = raw.prepare(sql).get(...b); return r ? (c ? r[c] : r) : null; },
    async all() { return { results: raw.prepare(sql).all(...b) }; },
    async run() { const i = raw.prepare(sql).run(...b); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; },
  });
  return { DB: { prepare: (s) => wrap(s), async batch(st) { const o = []; for (const s of st) o.push(s._q ? await s.all() : await s.run()); return o; } } };
}
const env = memoria(), us = {};
await garantirEsquema(env);
await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
for (const [id, nome, perfil, funcao] of [[1, 'Jow', 'gestao', 'gestao'], [2, 'Wagner', 'operacao', 'entrega'], [3, 'Alzira', 'operacao', 'coordenacao'], [4, 'Álvaro', 'operacao', 'estoque'], [5, 'Karen', 'operacao', 'vendas']]) {
  await env.DB.prepare(`INSERT INTO usuarios (id,nome,email,senha_hash,sal,perfil,funcao) VALUES (?,?,?,'x','y',?,?)`).bind(id, nome, `${id}@t.test`, perfil, funcao).run();
  us[funcao] = { id, nome, perfil, funcao, gestao: perfil === 'gestao' };
}
us.motorista = us.entrega;
const um = (sql, ...b) => env.DB.prepare(sql).bind(...b).first();
for (let i = 0; i < 12; i++) await Cil.criar(env, us.gestao, { codigo: `ES-${i}`, tipo: 'G', condicao_op: 'cheio', motivo: 'Estoque' });
const situacoes = await criarSituacoes(env, us);
const prova = { recebedor: 'Maria', assinatura: ASSINATURA };

async function passo(x, s) {
  const u = us[s.papel]; assert.ok(u, `responsável sem usuário: ${s.papel}`);
  if (s.acao === 'separar') {
    const c = await um(`SELECT codigo FROM cilindros c WHERE tipo = 'G' AND localizacao = 'na_play' AND condicao_op = 'cheio' AND situacao_com = 'disponivel' AND NOT EXISTS (SELECT 1 FROM rotas_paradas r WHERE r.cilindro_entrega_id = c.id AND r.status NOT IN ('concluido','cancelado')) LIMIT 1`);
    return Ops.atualizarParada(env, u, x.id, { cilindro_entrega: c.codigo });
  }
  if (s.acao === 'contrato') {
    let r = await Ctr.contratoDaSaida(env, u, x.id, { gerar: true });
    if (r.situacao === 'falta_documento') { const c = await um(`SELECT * FROM clientes WHERE id = ?`, x.cli); await Cli.salvarClienteCustodia(env, u, x.cli, { ...c, documento: '52998224725' }); r = await Ctr.contratoDaSaida(env, u, x.id, { gerar: true }); }
    assert.equal(r.situacao, 'aguardando', `contrato: ${r.situacao}`);
    return assinar(env, r.contrato.token, { nome: 'Cliente', aceito: true, aceite_entrega_tecnica: true, documento: '52998224725' });
  }
  if (s.acao === 'reagendar') return Ops.atualizarParada(env, u, x.id, { status: 'reagendado', data_programada: '2030-01-02' });
  if (s.falta === 'Iniciar a entrega' || s.falta === 'Iniciar a retirada') return Ops.atualizarParada(env, u, x.id, { status: 'em_rota' });
  // Retirada aberta sem cilindro: a tela pede para escolher um dos que estão com o cliente.
  const p = await um(`SELECT * FROM rotas_paradas WHERE id = ?`, x.id);
  const volta = p.tipo === 'retirada' && !p.cilindro_recolha_id ? (await um(`SELECT codigo FROM cilindros WHERE cliente_id = ? AND localizacao = 'no_cliente'`, x.cli))?.codigo : undefined;
  return Ops.concluirParada(env, u, x.id, { ...prova, cilindro_recolha: volta, entregador_app: 'João ABC1D23', bar: u.funcao === 'entrega' ? undefined : 20 });
}

test('Cilindro com OS aberta: o cartão abre essa OS em vez de criar outra', async () => {
  const { matrizCilindros } = await import('../src/inteligencia.js');
  const r = await um(`SELECT cilindro_recolha_id id, os_id FROM rotas_paradas WHERE status NOT IN ('concluido','cancelado') AND cilindro_recolha_id IS NOT NULL LIMIT 1`);
  const c = (await matrizCilindros(env, us.gestao, new URLSearchParams())).cilindros.find((y) => y.id === r.id);
  assert.equal(c.proxima_acao_gv.acao, 'abrir_os');
  assert.equal(c.os_aberta.id, r.os_id);
});

for (const x of situacoes) {
  test(`Sem beco sem saída: ${x.nome}`, async () => {
    const trilha = [];
    for (let i = 0; i < 9; i++) {
      const s = (await fichaOS(env, x.os)).os.situacao;
      if (!s.papel) { assert.ok(['Entregue', 'Retirada concluída'].includes(s.etapa), s.etapa); return; }
      trilha.push(`${s.etapa} → ${s.papel_nome}: ${s.falta}`);
      try { await passo(x, s); } catch (e) { assert.fail(`${trilha.join(' | ')} ⇒ ${e.message}`); }
    }
    assert.fail(`Não terminou: ${trilha.join(' | ')}`);
  });
}
