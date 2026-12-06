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
