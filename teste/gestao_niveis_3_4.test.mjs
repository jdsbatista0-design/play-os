// Testes dos Níveis 3 e 4 do GESTAO.md:
// - Nível 3: Inventário cíclico automático com manômetro + Balanço físico de gás (diário/semanal)
// - Nível 4: Pedidos de prorrogação com aprovação da gestão + Fila do dia por pessoa + Regras Zero
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cil from '../src/cilindros.js';
import * as Ops from '../src/operacoes.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import * as Intel from '../src/inteligencia.js';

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

function cpfValido(n) {
  const base = String(200000000 + (n * 7919) % 700000000).slice(0, 9);
  const d = base.split('').map(Number);
  let s1 = 0; for (let i = 0; i < 9; i++) s1 += d[i] * (10 - i);
  const dv1 = 11 - (s1 % 11) >= 10 ? 0 : 11 - (s1 % 11);
  let s2 = 0; for (let i = 0; i < 9; i++) s2 += d[i] * (11 - i);
  s2 += dv1 * 2;
  const dv2 = 11 - (s2 % 11) >= 10 ? 0 : 11 - (s2 % 11);
  return `${base}${dv1}${dv2}`;
}

const env = criarEnvMemoria();
await garantirEsquema(env);
await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (1, 'Jow', 'jow@play.local', 'x', 'y', 'gestao', 'admin')`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (2, 'Alvaro', 'alvaro@play.local', 'x', 'y', 'operacao', 'estoque')`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (3, 'Wagner', 'wagner@play.local', 'x', 'y', 'operacao', 'motorista')`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (4, 'Alzira', 'alzira@play.local', 'x', 'y', 'operacao', 'coordenacao')`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (5, 'Karen', 'karen@play.local', 'x', 'y', 'operacao', 'vendas')`).run();

const jow = { id: 1, nome: 'Jow', perfil: 'gestao', funcao: 'admin', gestao: true };
const alvaro = { id: 2, nome: 'Alvaro', perfil: 'operacao', funcao: 'estoque', gestao: false };
const wagner = { id: 3, nome: 'Wagner', perfil: 'operacao', funcao: 'motorista', gestao: false };
const alzira = { id: 4, nome: 'Alzira', perfil: 'operacao', funcao: 'coordenacao', gestao: false };
const karen = { id: 5, nome: 'Karen', perfil: 'operacao', funcao: 'vendas', gestao: false };

test('Nível 3 (Inventário cíclico): sorteia cilindros na Play priorizando os sem contagem e mede manômetro (bar) detectando divergência de gás', async () => {
  const criados = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 10, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados;

  // Inicia inventário cíclico automático (sorteia pelo menos 5 cilindros para 10 disponíveis)
  const cic = await Ops.iniciarInventarioCiclico(env, alvaro, { localizacao: 'na_play' });
  assert.equal(cic.sessao.tipo, 'ciclico');
  assert.equal(cic.itens.length, 5, 'para 10 cilindros, deve sortear 5 no cíclico');

  const alvo1 = cic.itens[0];
  const alvo2 = cic.itens[1];

  // Bipa alvo1 com 200 bar (cheio = 7,8 m³, bate com o sistema -> OK sem divergência)
  const d1 = await Ops.escanearInventario(env, alvaro, cic.sessao.id, { codigo: alvo1.codigo, bar: 200 });
  const it1 = d1.itens.find((i) => i.codigo === alvo1.codigo);
  assert.equal(it1.bar_lido, 200);
  assert.equal(it1.gas_m3_medido, 7.8);
  assert.equal(it1.divergencia, null);

  // Bipa alvo2 com 100 bar (3,9 m³ vs 7,8 m³ no sistema -> gera divergência condicao_diferente!)
  const d2 = await Ops.escanearInventario(env, alvaro, cic.sessao.id, { codigo: alvo2.codigo, bar: 100 });
  const it2 = d2.itens.find((i) => i.codigo === alvo2.codigo);
  assert.equal(it2.bar_lido, 100);
  assert.equal(it2.gas_m3_medido, 3.9);
  assert.equal(it2.divergencia, 'condicao_diferente');
  assert.equal(d2.sessao.saldo_gas_medido_m3, 11.7);

  // Gestão aprova divergência do alvo2 e o saldo real do cilindro passa a 3,9 m³
  await Ops.aprovarDivergenciaInventario(env, jow, it2.id, { justificativa: 'Vazamento na válvula confirmado no manômetro' });
  const cilPos = await env.DB.prepare(`SELECT gas_m3, condicao_op FROM cilindros WHERE codigo = ?`).bind(alvo2.codigo).first();
  assert.equal(cilPos.gas_m3, 3.9);
  assert.equal(cilPos.condicao_op, 'parcial');

  // Novo sorteio cíclico no dia seguinte prioriza os 5 que ainda NÃO foram contados!
  const cic2 = await Ops.iniciarInventarioCiclico(env, alvaro, { localizacao: 'na_play' });
  const codsCic2 = new Set(cic2.itens.map((i) => i.codigo));
  assert.equal(codsCic2.has(alvo1.codigo), false, 'cilindro recém contado não deve voltar no sorteio seguinte antes dos não contados');
  assert.equal(codsCic2.has(alvo2.codigo), false);
});
