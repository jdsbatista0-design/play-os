import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cil from '../src/cilindros.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import * as Ops from '../src/operacoes.js';
import * as Notas from '../src/notas.js';
import { centralHoje } from '../src/os.js';
import { hojeBR, somarDias } from '../src/regras.js';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
function memoria() {
  const raw = new DatabaseSync(':memory:');
  const wrap = (sql, b = []) => ({
    _q: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind: (...a) => wrap(sql, a),
    async first(c) { const r = raw.prepare(sql).get(...b); return r ? (c ? r[c] : r) : null; },
    async all() { return { results: raw.prepare(sql).all(...b) }; },
    async run() { const i = raw.prepare(sql).run(...b); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; },
  });
  return { DB: { prepare: (s) => wrap(s), async batch(st) { const o = []; for (const s of st) o.push(s._q ? await s.all() : await s.run()); return o; } } };
}
async function cenario() {
  const env = memoria();
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  const us = {};
  for (const [id, nome, perfil, funcao] of [[1, 'Jow', 'gestao', 'gestao'], [2, 'Wagner', 'operacao', 'entrega'], [3, 'Alzira', 'operacao', 'coordenacao'], [4, 'Álvaro', 'operacao', 'estoque'], [5, 'Josué', 'operacao', 'montagem']]) {
    await env.DB.prepare(`INSERT INTO usuarios (id,nome,email,senha_hash,sal,perfil,funcao) VALUES (?,?,?,'x','y',?,?)`).bind(id, nome, `${id}@t.test`, perfil, funcao).run();
    us[funcao] = { id, nome, perfil, funcao, gestao: perfil === 'gestao' };
  }
  const cli = await Cli.salvarClienteCustodia(env, us.gestao, null, { nome: 'Buffet Teste', documento: '52998224725', whatsapp: '41999997777', rua: 'Av. Batel', numero: '1', cep: '80420-090', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' });
  for (const c of ['PB-0001', 'PB-0002', 'PB-0003']) await Cil.criar(env, us.gestao, { codigo: c, tipo: 'T', condicao_op: 'cheio', motivo: 'Carga inicial' });
  const cods = (await env.DB.prepare(`SELECT codigo FROM cilindros ORDER BY id`).all()).results.map((x) => x.codigo);
  const ctr = await Ctr.criar(env, us.gestao, { tipo: 'cilindro', cliente_id: cli.id });
  await Ctr.aceitarPublico(env, ctr.contrato.token, { nome: 'Buffet', documento: '52998224725', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1');
  return { env, us, cli, cods };
}
const abrir = (c, i, extra = {}) => Ops.criarParada(c.env, c.us.estoque, { tipo: 'entrega', cliente_id: c.cli.id, cilindro_entrega: c.cods[i], pedido_gestor: '500', data_programada: hojeBR(), ...extra });

test('Pedido com 2 cilindros abre as 2 OS; o mesmo pedido digitado de novo continua barrado', async () => {
  const c = await cenario();
  const a = await abrir(c, 0);
  await abrir(c, 1, { lote_os_id: a.os_id });
  await assert.rejects(() => abrir(c, 2), /já possui a OS/);
  await assert.rejects(() => abrir(c, 2, { lote_os_id: 9999 }), /já possui a OS/);
});

test('Assinou: a nota se arquiva sozinha, fica ligada ao cilindro e a lista não carrega imagem', async () => {
  const c = await cenario();
  const p = await abrir(c, 0);
  await Ops.atualizarParada(c.env, c.us.entrega, p.id, { status: 'em_rota' });
  const r = await Ops.concluirParada(c.env, c.us.entrega, p.id, { recebedor: 'Maria', assinatura: PNG });
  assert.equal(r.nota_status, 'arquivada');
  const l = await Notas.listarNotas(c.env, c.us.estoque);
  assert.equal(l.itens.length, 1);
  assert.equal(l.itens[0].recebedor, 'Maria');
  assert.equal(l.itens[0].situacao, 'no_prazo');
  assert.equal(l.resumo.sem_assinatura, 0);
  assert.ok(!JSON.stringify(l).includes('base64'));
  assert.equal((await Notas.verNota(c.env, c.us.estoque, l.itens[0].nota_id)).assinatura, PNG);
  await assert.rejects(() => Notas.verNota(c.env, c.us.montagem, l.itens[0].nota_id), /Sem acesso/);
  await assert.rejects(() => Notas.listarNotas(c.env, c.us.montagem), /Sem acesso/);
});

test('Sem assinatura: a entrega fecha, cai para a coordenação e só resolve com foto ou motivo', async () => {
  const c = await cenario();
  const p = await abrir(c, 0);
  const r = await Ops.concluirParada(c.env, c.us.entrega, p.id, { recebedor: 'Portaria', sem_assinatura_motivo: 'Deixei na portaria' });
  assert.equal(r.nota_status, 'pendente');
  const l = await Notas.listarNotas(c.env, c.us.coordenacao);
  assert.match(l.pendentes[0].pendencia, /Deixei na portaria/);
  assert.ok((await centralHoje(c.env, c.us.coordenacao)).itens.some((i) => i.id === 'notas-sem-assinatura'));
  await assert.rejects(() => Notas.resolverNota(c.env, c.us.coordenacao, l.pendentes[0].id, {}), /foto da nota/);
  await Notas.resolverNota(c.env, c.us.coordenacao, l.pendentes[0].id, { foto: PNG });
  assert.equal((await Notas.listarNotas(c.env, c.us.coordenacao)).pendentes.length, 0);
});

test('Assinatura inválida é barrada antes de mexer no cilindro', async () => {
  const c = await cenario();
  const p = await abrir(c, 0);
  await assert.rejects(() => Ops.concluirParada(c.env, c.us.entrega, p.id, { recebedor: 'X', assinatura: 'data:image/png;base64,"><script>' }), /Assinatura inválida/);
  assert.equal(await c.env.DB.prepare(`SELECT count(*) n FROM comodatos`).first('n'), 0);
});

test('Venceu: aparece para o estoque; renovar só com a gestão; retirar tira da lista', async () => {
  const c = await cenario();
  for (const i of [0, 1]) await Ops.concluirParada(c.env, c.us.entrega, (await abrir(c, i, { pedido_gestor: `6${i}` })).id, { recebedor: 'Maria', assinatura: PNG });
  await c.env.DB.prepare(`UPDATE comodatos SET entregue_em = ?`).bind(somarDias(hojeBR(), -20)).run();
  let l = await Notas.listarNotas(c.env, c.us.estoque);
  assert.equal(l.resumo.resolver, 2);
  assert.ok((await centralHoje(c.env, c.us.estoque)).itens.some((i) => i.id === 'notas-vencidas'));
  const [a, b] = l.itens;
  await assert.rejects(() => Cil.prorrogar(c.env, c.us.estoque, a.comodato_id, { dias: 30, motivo: 'Pediu mais prazo' }), /gestão/);
  const ped = await Ctr.pedirProrrogacao(c.env, c.us.estoque, { comodato_id: a.comodato_id, dias: 30, motivo: 'Pediu mais prazo' });
  await assert.rejects(() => Ctr.pedirProrrogacao(c.env, c.us.estoque, { comodato_id: a.comodato_id, dias: 5, motivo: 'De novo' }), /Já existe/);
  await Ops.criarParada(c.env, c.us.estoque, { tipo: 'retirada', cliente_id: b.cliente_id, cilindro_recolha: b.codigo });
  l = await Notas.listarNotas(c.env, c.us.estoque);
  assert.equal(l.resumo.resolver, 0);
  assert.equal(l.resumo.encaminhado, 2);
  await Ctr.decidirPedidoProrrogacao(c.env, c.us.gestao, ped.id, { decisao: 'aprovado' });
  l = await Notas.listarNotas(c.env, c.us.estoque);
  assert.equal(l.itens.find((x) => x.comodato_id === a.comodato_id).situacao, 'no_prazo');
  const ret = await c.env.DB.prepare(`SELECT id FROM rotas_paradas WHERE tipo = 'retirada'`).first('id');
  await Ops.atualizarParada(c.env, c.us.entrega, ret, { status: 'em_rota' });
  await Ops.concluirParada(c.env, c.us.entrega, ret, { recebedor: 'João', assinatura: PNG });
  assert.equal((await Notas.listarNotas(c.env, c.us.estoque)).itens.length, 1);
});

test('Nota antiga da pasta: só gestão, só cilindro sem localização, sem diária e já aparece vencida', async () => {
  const c = await cenario();
  const b = { cliente_id: c.cli.id, codigo: c.cods[0], data: somarDias(hojeBR(), -60) };
  await assert.rejects(() => Notas.lancarNotaAntiga(c.env, c.us.estoque, b), /Só a gestão/);
  await assert.rejects(() => Notas.lancarNotaAntiga(c.env, c.us.gestao, b), /já tem lugar/);
  await c.env.DB.prepare(`UPDATE cilindros SET localizacao = 'desconhecida', local = 'conferir' WHERE codigo = ?`).bind(c.cods[0]).run();
  await assert.rejects(() => Notas.lancarNotaAntiga(c.env, c.us.gestao, { ...b, data: '2026-02-31' }), /data/);
  await Notas.lancarNotaAntiga(c.env, c.us.gestao, b);
  const l = await Notas.listarNotas(c.env, c.us.estoque);
  assert.equal(l.itens[0].situacao, 'resolver');
  assert.equal(l.itens[0].saldo_diarias, 0);
  await assert.rejects(() => Notas.lancarNotaAntiga(c.env, c.us.gestao, b), /já tem lugar/);
  // e o ciclo fecha: dá para retirar e receber
  const p = await Ops.criarParada(c.env, c.us.estoque, { tipo: 'retirada', cliente_id: c.cli.id, cilindro_recolha: c.cods[0] });
  await Ops.concluirParada(c.env, c.us.entrega, p.id, { recebedor: 'Ana', assinatura: PNG });
  assert.equal((await Notas.listarNotas(c.env, c.us.estoque)).itens.length, 0);
});
