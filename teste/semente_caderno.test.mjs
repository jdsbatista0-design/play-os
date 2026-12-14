// Carga única do catálogo do caderno (14/12/2026): tudo vira insumo, 64 modelos, preço igual ao calculado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { semearCaderno, CHAVE_SEMENTE_CADERNO } from '../src/semente_caderno.js';
import DADOS from '../src/semente_caderno_dados.js';
import { calcularCotacaoDecoracao } from '../src/regras.js';

function criarEnv() {
  const raw = new DatabaseSync(':memory:');
  const exec = (sql, binds, modo, col) => {
    const st = raw.prepare(sql);
    if (modo === 'first') { const r = st.get(...binds); if (!r) return null; return col ? r[col] : r; }
    if (modo === 'all') return { results: st.all(...binds) };
    const i = st.run(...binds);
    return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } };
  };
  const wrap = (sql, binds = []) => ({
    _sql: sql, _binds: binds, _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind(...args) { return wrap(sql, args); },
    async first(col) { return exec(sql, binds, 'first', col); },
    async all() { return exec(sql, binds, 'all'); },
    async run() { return exec(sql, binds, 'run'); },
  });
  return { DB: { prepare(sql) { return wrap(sql, []); }, async batch(stmts) { return stmts.map((s) => exec(s._sql, s._binds, s._isQuery ? 'all' : 'run')); } } };
}

async function bancoDeProducao() {
  const env = criarEnv();
  await garantirEsquema(env);
  const db = env.DB;
  for (const b of DADOS.base) {
    if (b.nome === 'Personalização em Vinil (Adesivo)') continue; // já vem na semente inicial, a R$ 15
    await db.prepare(`INSERT INTO decor_insumos (nome, categoria, unidade, pacote_qtd, pacote_preco, gas_litros_un, aplica_perda, ativo) VALUES (?,?,?,?,?,?,?,1)`)
      .bind(b.nome, b.categoria, b.unidade, b.pacote_qtd, b.pacote_preco, b.gas_litros_un, b.aplica_perda).run();
  }
  return db;
}

async function precoDoBanco(db, modeloId) {
  const m = await db.prepare(`SELECT * FROM decor_modelos WHERE id = ?`).bind(modeloId).first();
  const its = (await db.prepare(`SELECT * FROM decor_modelo_itens WHERE modelo_id = ? ORDER BY ordem`).bind(modeloId).all()).results;
  const p = Object.fromEntries((await db.prepare(`SELECT chave, valor FROM parametros`).all()).results.map((r) => [r.chave, r.valor]));
  return calcularCotacaoDecoracao(its, { minutos: m.minutos_mao_obra, entrega: m.valor_entrega }, p).preco_final;
}

test('banco novo não recebe a carga do caderno', async () => {
  const env = criarEnv();
  await garantirEsquema(env);
  assert.equal(await env.DB.prepare(`SELECT count(*) n FROM decor_modelos`).first('n'), 0);
  assert.equal((await semearCaderno(env.DB, null)).feito, false);
});

test('sem os insumos de base a carga não roda', async () => {
  const env = criarEnv();
  await garantirEsquema(env);
  const r = await semearCaderno(env.DB, '31');
  assert.equal(r.feito, false);
  assert.equal(r.motivo, 'faltam insumos de base');
  assert.equal(await env.DB.prepare(`SELECT count(*) n FROM decor_modelos`).first('n'), 0);
});

test('carga do caderno: tudo como insumo, 64 modelos, 13 fora do catálogo, preço igual ao calculado, roda uma vez', async () => {
  const db = await bancoDeProducao();
  const antesIns = await db.prepare(`SELECT count(*) n FROM decor_insumos`).first('n');
  const r = await semearCaderno(db, '31');
  assert.equal(r.feito, true);
  assert.equal(await db.prepare(`SELECT count(*) n FROM decor_insumos`).first('n'), antesIns + DADOS.insumos.length);
  assert.equal(await db.prepare(`SELECT count(*) n FROM decor_modelos`).first('n'), 64);
  assert.equal(await db.prepare(`SELECT count(*) n FROM decor_modelos WHERE ativo = 1`).first('n'), 51);
  assert.equal(await db.prepare(`SELECT count(*) n FROM decor_modelo_itens`).first('n'), DADOS.itens.length);
  assert.equal(await db.prepare(`SELECT count(*) n FROM decor_modelo_itens WHERE insumo_id IS NULL`).first('n'), 0, 'todo item aponta para um insumo');
  assert.equal(await db.prepare(`SELECT pacote_preco FROM decor_insumos WHERE nome = 'Personalização em Vinil (Adesivo)'`).first('pacote_preco'), 2.5);
  // os 13 fora do catálogo são exatamente os que usam insumo sem custo
  const semCusto = await db.prepare(`SELECT count(DISTINCT m.id) n FROM decor_modelos m JOIN decor_modelo_itens i ON i.modelo_id = m.id WHERE i.pacote_preco <= 0`).first('n');
  assert.equal(semCusto, 13);
  assert.equal(await db.prepare(`SELECT count(*) n FROM decor_modelos m WHERE ativo = 0 AND EXISTS (SELECT 1 FROM decor_modelo_itens i WHERE i.modelo_id = m.id AND i.pacote_preco <= 0)`).first('n'), 13);
  for (const m of DADOS.modelos) {
    const id = await db.prepare(`SELECT id FROM decor_modelos WHERE foto = ?`).bind(`/catalogo/${m.slug}.jpg`).first('id');
    assert.equal(await precoDoBanco(db, id), m.preco_esperado, m.nome);
  }
  // segunda vez não duplica nada
  assert.equal((await semearCaderno(db, '32')).feito, false);
  assert.equal(await db.prepare(`SELECT count(*) n FROM decor_modelo_itens`).first('n'), DADOS.itens.length);
  assert.ok(await db.prepare(`SELECT valor FROM meta WHERE chave = ?`).bind(CHAVE_SEMENTE_CADERNO).first('valor'));
});

test('custo informado no insumo novo chega ao modelo do caderno', async () => {
  const db = await bancoDeProducao();
  await semearCaderno(db, '31');
  const urso = await db.prepare(`SELECT id FROM decor_insumos WHERE nome = 'Urso de pelúcia'`).first('id');
  assert.ok(urso);
  const usa = await db.prepare(`SELECT count(*) n FROM decor_modelo_itens WHERE insumo_id = ?`).bind(urso).first('n');
  assert.equal(usa, 1);
});
