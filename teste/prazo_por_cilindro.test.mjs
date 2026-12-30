// O mesmo cliente, no mesmo pedido: 1 em troca livre e 2 em comodato de 30 dias. O gás é vendido, o cilindro é emprestado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cil from '../src/cilindros.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import * as Ops from '../src/operacoes.js';
import { situacaoComodato, hojeBR, diasEntre, somarDias } from '../src/regras.js';
import { assinar, ASSINATURA } from './apoio/contrato.mjs';

const raw = new DatabaseSync(':memory:');
const wrap = (sql, b = []) => ({
  _q: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql), bind: (...a) => wrap(sql, a),
  async first(c) { const r = raw.prepare(sql).get(...b); return r ? (c ? r[c] : r) : null; },
  async all() { return { results: raw.prepare(sql).all(...b) }; },
  async run() { const i = raw.prepare(sql).run(...b); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; },
});
const env = { DB: { prepare: (s) => wrap(s), async batch(st) { const o = []; for (const s of st) o.push(s._q ? await s.all() : await s.run()); return o; } } };
const um = (s, ...b) => env.DB.prepare(s).bind(...b).first();
await garantirEsquema(env);
await env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('diaria','100')`).run();
const us = {};
for (const [id, nome, perfil, funcao] of [[1, 'Jow', 'gestao', 'gestao'], [2, 'Wagner', 'operacao', 'entrega'], [4, 'Álvaro', 'operacao', 'estoque'], [5, 'Karen', 'vendas', 'vendas']]) {
  await env.DB.prepare(`INSERT INTO usuarios (id,nome,email,senha_hash,sal,perfil,funcao) VALUES (?,?,?,'x','y',?,?)`).bind(id, nome, `${id}@p.test`, perfil, funcao).run();
  us[funcao] = { id, nome, perfil, funcao, gestao: perfil === 'gestao' };
}
const base = { whatsapp: '41988881234', rua: 'Rua XV', numero: '10', bairro: 'Centro', cidade: 'Curitiba', estado: 'PR', cep: '80000-000', pais: 'Brasil' };
const cliente = async (nome, documento, extra = {}) => { const r = await Cli.salvarClienteCustodia(env, us.gestao, null, { nome, documento, ...base, whatsapp: `419${documento.slice(0, 8)}`, ...extra }); return r.id || r.cliente?.id; };
for (let i = 0; i < 9; i++) await Cil.criar(env, us.gestao, { codigo: `PZ-${i}`, tipo: 'G', condicao_op: 'cheio', motivo: 'Estoque' });
const livreAgora = async () => (await um(`SELECT codigo FROM cilindros WHERE localizacao='na_play' AND condicao_op='cheio' AND situacao_com='disponivel' ORDER BY id LIMIT 1`)).codigo;
const prova = { recebedor: 'Maria', assinatura: ASSINATURA };

test('1 troca livre + 2 de 30 dias no mesmo pedido, da vendedora ao motorista', async () => {
  const cid = await cliente('Decoradora Mista', '52998224725', { regime_cilindros: 'troca_livre' });
  const ps = [];
  for (const prazo of ['livre', 'longo', 'longo']) ps.push(await Ops.criarParada(env, us.vendas, { tipo: 'entrega', cliente_id: cid, pedido_gestor: 'M-1', capacidade_solicitada: 'G', prazo, lote_os_id: ps[0]?.os_id }));
  let r; const cods = [];
  for (const p of ps) { const c = await livreAgora(); cods.push(c); r = await Ops.atualizarParada(env, us.estoque, p.id, { cilindro_entrega: c }); }
  const ctr = [];
  for (const p of ps) ctr.push((await Ctr.contratoDaSaida(env, us.estoque, p.id, { gerar: true })).contrato);
  assert.notEqual(ctr[0].id, ctr[1].id, 'troca livre tem contrato próprio');
  assert.equal(ctr[1].id, ctr[2].id, 'os dois de 30 dias dividem o mesmo contrato');
  const longo = await um(`SELECT * FROM contratos WHERE id = ?`, ctr[1].id);
  assert.ok(longo.texto.includes(cods[1]) && longo.texto.includes(cods[2]) && !longo.texto.includes(cods[0]));
  assert.ok(diasEntre(longo.data_retirada, longo.data_devolucao) >= 30 && diasEntre(longo.data_retirada, longo.data_devolucao) <= 32);
  assert.equal(Number(longo.valor_locacao || 0), 0, 'comodato não tem aluguel');
  for (const id of [ctr[0], ctr[1]]) await assinar(env, id.token, { nome: 'Maria', aceito: true, aceite_entrega_tecnica: true });
  for (const p of ps) { await Ops.atualizarParada(env, us.entrega, p.id, { status: 'em_rota' }); await Ops.concluirParada(env, us.entrega, p.id, prova); }
  const k = async (cod) => um(`SELECT k.* FROM comodatos k JOIN cilindros c ON c.id = k.cilindro_id WHERE c.codigo = ? AND k.status = 'aberto'`, cod);
  const a = await k(cods[0]), b = await k(cods[1]);
  assert.equal(a.regime, 'troca_livre'); assert.equal(Number(a.diaria), 0);
  assert.equal(b.regime, 'comodato'); assert.ok(b.dias_livres >= 30); assert.equal(Number(b.diaria), 100);
  assert.equal(situacaoComodato(b, somarDias(hojeBR(), 20)).diasAtraso, 0, 'no 20º dia não há diária');
  assert.ok(situacaoComodato(b, somarDias(hojeBR(), 40)).diasAtraso > 0, 'depois do prazo a diária corre');
  assert.equal(situacaoComodato(a, somarDias(hojeBR(), 300)).diasAtraso, 0);
  const ficha = await Cli.detalheClienteCustodia(env, us.gestao, cid);
  assert.deepEqual(ficha.cliente.cilindros_lista.map((x) => x.comodato_regime).sort(), ['comodato', 'comodato', 'troca_livre']);
});

test('Quem pode escolher cada prazo', async () => {
  const consumidor = await cliente('Consumidor', '11144477735', { tipo: 'consumidor' });
  const abrir = (u, prazo, ped) => Ops.criarParada(env, u, { tipo: 'entrega', cliente_id: consumidor, pedido_gestor: ped, capacidade_solicitada: 'G', prazo });
  await assert.rejects(abrir(us.vendas, 'longo', 'C-1'), /decorador, lojista ou empresa/);
  await assert.rejects(abrir(us.vendas, 'livre', 'C-2'), /não foi liberada/);
  const p = await abrir(us.gestao, 'longo', 'C-3');
  assert.equal((await um(`SELECT prazo_dias FROM rotas_paradas WHERE id = ?`, p.id)).prazo_dias, 30);
  const padrao = await abrir(us.vendas, undefined, 'C-4');
  assert.equal((await um(`SELECT prazo, prazo_dias FROM rotas_paradas WHERE id = ?`, padrao.id)).prazo_dias, 5);
});

test('Mudar o prazo antes da assinatura refaz o contrato; depois, não muda', async () => {
  const cid = await cliente('Loja Prazo', '39053344705', { tipo: 'revenda' });
  const p = await Ops.criarParada(env, us.vendas, { tipo: 'entrega', cliente_id: cid, pedido_gestor: 'L-1', capacidade_solicitada: 'G' });
  const cod = await livreAgora();
  const t1 = (await Ops.atualizarParada(env, us.estoque, p.id, { cilindro_entrega: cod })).contrato_saida.contrato;
  await Ops.atualizarParada(env, us.vendas, p.id, { prazo: 'longo' });
  const c = await um(`SELECT * FROM contratos WHERE id = ?`, t1.id);
  assert.ok(diasEntre(c.data_retirada, c.data_devolucao) >= 30, 'mesmo link, prazo novo');
  await assinar(env, t1.token, { nome: 'Loja', aceito: true, aceite_entrega_tecnica: true });
  await assert.rejects(Ops.atualizarParada(env, us.gestao, p.id, { prazo: 'padrao' }), /já assinou/);
});
