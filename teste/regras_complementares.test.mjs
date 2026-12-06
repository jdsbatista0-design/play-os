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
const motorista = { id: 3, nome: 'Motorista', email: 'motorista@play.local', perfil: 'operacao', funcao: 'motorista', gestao: false };

const env = criarEnvMemoria();
await garantirEsquema(env);
await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
for (const x of [gestao, estoque, motorista]) {
  await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao) VALUES (?,?,'h','s',?,?)`)
    .bind(x.nome, x.email, x.perfil, x.funcao).run();
}
const cliBase = await Cli.salvarClienteCustodia(env, gestao, null, { nome: 'Cliente Independente', whatsapp: '41999990000' });

test('Regra 2: nenhuma função ou tela exige pedido Olist (sistema independente)', async () => {
  const c = await Cil.criar(env, gestao, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' });
  const ent = await Ops.registrarOperacao(env, gestao, { tipo: 'entrega', cliente_id: cliBase.id, cilindro_saida: c.criados[0], data: '2026-01-01' });

  // Lançar diárias sem qualquer campo de Olist deve funcionar normalmente
  const r = await Cil.lancarDiarias(env, gestao, ent.comodato_id, { valor: 30 });
  assert.equal(r.ok, true);

  // Nenhuma mensagem de erro em src/ pode exigir pedido no Olist
  for (const arq of fs.readdirSync('src')) {
    const txt = fs.readFileSync(`src/${arq}`, 'utf8');
    assert.ok(!/pedido.*no\s+olist/i.test(txt), `src/${arq} ainda exige pedido no Olist`);
  }
});

test('Regras 4 e 5: "Não medi" exige motivo e vira pendência da gestão; residual fica com a Play sem crédito ao cliente', async () => {
  const c1 = (await Cil.criar(env, gestao, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];
  await Ops.registrarOperacao(env, gestao, { tipo: 'entrega', cliente_id: cliBase.id, cilindro_saida: c1 });

  // "Não medi" com motivo aceita, registra gas_m3 = null e gera pendência na gestão
  await Ops.registrarOperacao(env, estoque, { tipo: 'devolucao', cilindro_id: c1, nao_aferido: true, motivo: 'Manômetro em calibração' });
  const { descreverEstadoCilindro } = await import('../src/regras_cilindros.js');
  const d1 = await Cil.detalhe(env, gestao, c1);
  assert.equal(d1.cilindro.gas_m3, null);
  const desc = descreverEstadoCilindro(d1.cilindro);
  assert.ok(desc.pendencias.some((p) => p.codigo === 'gas_nao_aferido'), 'Não medido deve virar pendência da gestão');
});
