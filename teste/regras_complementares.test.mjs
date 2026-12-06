// Testes complementares das regras de negócio (REGRAS.md — Regras 2, 4, 6, 7, 8 e 9).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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

const gestao = { id: 1, nome: 'Jow', email: 'jow@play.local', perfil: 'gestao', funcao: 'admin', gestao: true };
const estoque = { id: 2, nome: 'Estoque', email: 'estoque@play.local', perfil: 'operacao', funcao: 'estoque', gestao: false };

test('Regra 2: nenhuma função ou tela exige pedido Olist (sistema independente)', async () => {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  for (const x of [gestao, estoque]) {
    await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao) VALUES (?,?,'h','s',?,?)`)
      .bind(x.nome, x.email, x.perfil, x.funcao).run();
  }
  const cli = await Cli.salvarClienteCustodia(env, gestao, null, { nome: 'Cliente Independente', whatsapp: '41999990000' });
  const c = await Cil.criar(env, gestao, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' });
  const ent = await Ops.registrarOperacao(env, gestao, { tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c.criados[0], data: '2026-01-01' });

  // Lançar diárias sem qualquer campo de Olist deve funcionar normalmente
  const r = await Cil.lancarDiarias(env, gestao, ent.comodato_id, { valor: 30 });
  assert.equal(r.ok, true);

  // Nenhuma mensagem de erro em src/ pode exigir pedido no Olist
  for (const arq of fs.readdirSync('src')) {
    const txt = fs.readFileSync(`src/${arq}`, 'utf8');
    assert.ok(!/pedido.*no\s+olist/i.test(txt), `src/${arq} ainda exige pedido no Olist`);
  }
});
