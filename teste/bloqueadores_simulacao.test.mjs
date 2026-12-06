// Testes de regressão dos bloqueadores e achados do simulador (RELATORIO_TESTES.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cil from '../src/cilindros.js';
import * as Ops from '../src/operacoes.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';

function criarEnvMemoria() {
  const raw = new DatabaseSync(':memory:');
  const wrap = (sql, binds = []) => ({
    _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind(...args) { return wrap(sql, args); },
    async first(col) { const r = raw.prepare(sql).get(...binds); if (!r) return null; return col ? r[col] : r; },
    async all() { return { results: raw.prepare(sql).all(...binds) }; },
    async run() { const i = raw.prepare(sql).run(...binds); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; },
  });
  const DB = {
    prepare(sql) { return wrap(sql, []); },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(s._isQuery ? await s.all() : await s.run()); return out; },
  };
  return { DB };
}

const env = criarEnvMemoria();
await garantirEsquema(env);
await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (1, 'Jow', 'jow@play.local', 'x', 'y', 'gestao', 'admin')`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (2, 'Alvaro', 'alvaro@play.local', 'x', 'y', 'operacao', 'estoque')`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (3, 'Wagner', 'wagner@play.local', 'x', 'y', 'operacao', 'motorista')`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (4, 'Alzira', 'alzira@play.local', 'x', 'y', 'operacao', 'coordenacao')`).run();

const jow = { id: 1, nome: 'Jow', perfil: 'gestao', funcao: 'admin', gestao: true };
const alvaro = { id: 2, nome: 'Alvaro', perfil: 'operacao', funcao: 'estoque', gestao: false };
const wagner = { id: 3, nome: 'Wagner', perfil: 'operacao', funcao: 'motorista', gestao: false };
const alzira = { id: 4, nome: 'Alzira', perfil: 'operacao', funcao: 'coordenacao', gestao: false };

test('B1: com mais de 200 clientes, Zuleica Zanetti continua aparecendo na lista e na busca sem acento', async () => {
  const ops = [];
  for (let i = 1; i <= 230; i++) {
    ops.push(env.DB.prepare(`INSERT INTO clientes (nome, whatsapp) VALUES (?, ?)`).bind(`Cliente Base ${String(i).padStart(3, '0')}`, `4199000${String(i).padStart(4, '0')}`));
  }
  ops.push(env.DB.prepare(`INSERT INTO clientes (nome, documento, documento_limpo, whatsapp) VALUES ('Zuleica Zanetti', '12.345.678/0001-99', '12345678000199', '41999990001')`));
  await env.DB.batch(ops);

  const todos = await Cli.listarClientesSimples(env, new URLSearchParams());
  assert.ok(todos.length >= 231, 'carteira não pode ser cortada em 200 clientes');
  assert.ok(todos.some((c) => c.nome === 'Zuleica Zanetti'), 'Zuleica deve aparecer na listagem geral');

  const porNome = await Cli.listarClientesSimples(env, new URLSearchParams('q=zuleica'));
  assert.equal(porNome.length, 1);
  assert.equal(porNome[0].nome, 'Zuleica Zanetti');

  const porCnpjLimpo = await Cli.listarClientesSimples(env, new URLSearchParams('q=12345678000199'));
  assert.equal(porCnpjLimpo.length, 1);
  assert.equal(porCnpjLimpo[0].nome, 'Zuleica Zanetti');
});

test('B2 e C2: ajuste de inventário (sobra) e extravio encerram comodato e contrato abertos, permitindo nova entrega sem Erro interno', async () => {
  const cliA = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente A B2', documento: '52998224725', whatsapp: '41999990002' });
  const cliB = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente B B2', documento: '11144477735', whatsapp: '41999990003' });
  const c = await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' });
  const cod = c.criados[0];

  // Entrega para Cliente A
  const entA = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cliA.id, cilindro_saida: cod });
  assert.ok(entA.comodato_id);

  // Inventário na Play encontra o cilindro como "sobra" e gestão aprova
  const inv = await Ops.iniciarInventario(env, alvaro, { localizacao: 'na_play', obs: 'Inventário sobra B2' });
  const esc = await Ops.escanearInventario(env, alvaro, inv.sessao.id, { codigo: cod, condicao_op: 'cheio' });
  const itSobra = esc.itens.find((i) => i.codigo === cod);
  assert.equal(itSobra.divergencia, 'sobra');
  await Ops.aprovarDivergenciaInventario(env, jow, itSobra.id, { justificativa: 'Cilindro encontrado fisicamente no pátio' });

  // Comodato e contrato antigos devem estar encerrados!
  const comA = await env.DB.prepare(`SELECT status FROM comodatos WHERE id = ?`).bind(entA.comodato_id).first();
  assert.equal(comA.status, 'encerrado', 'ajuste de inventário deve encerrar o comodato antigo');
  if (entA.contrato_id) {
    const ctrA = await env.DB.prepare(`SELECT status FROM contratos WHERE id = ?`).bind(entA.contrato_id).first();
    assert.equal(ctrA.status, 'arquivado', 'ajuste de inventário deve arquivar o contrato antigo');
  }

  // Nova entrega ao Cliente B NÃO pode dar Erro interno!
  const entB = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cliB.id, cilindro_saida: cod });
  assert.ok(entB.comodato_id && entB.comodato_id !== entA.comodato_id);

  // Agora testa Extravio (C2): encerra comodato e contrato do Cliente B, localiza e entrega novamente sem erro
  await Ops.registrarOperacao(env, jow, { tipo: 'extravio', cilindro_id: cod, obs: 'Sumiu após evento no cliente B' });
  const comB = await env.DB.prepare(`SELECT status FROM comodatos WHERE id = ?`).bind(entB.comodato_id).first();
  assert.equal(comB.status, 'encerrado', 'extravio deve encerrar comodato aberto');
  if (entB.contrato_id) {
    const ctrB = await env.DB.prepare(`SELECT status FROM contratos WHERE id = ?`).bind(entB.contrato_id).first();
    assert.equal(ctrB.status, 'arquivado', 'extravio deve arquivar contrato aberto');
  }
  await Ops.registrarOperacao(env, jow, { tipo: 'recebimento', cilindro_id: cod, bar: 200, motivo: 'Encontrado cheio no galpão fundo', obs: 'Encontrado cheio no galpão fundo' });
  const entC = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cliA.id, cilindro_saida: cod });
  assert.ok(entC.comodato_id);
});
