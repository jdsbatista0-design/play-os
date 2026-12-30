// Tipo do cliente (16/12/2026): a produção só aceita decoradora, consumidor, revenda ou empresa.
// O cadastro de cliente com CPF gravava "pessoa_fisica" e dava "Erro interno" na produção
// (print do Jow às 16:23, completando o endereço no Pedido para entrega).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cli from '../src/clientes_custodia.js';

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

const jow = { id: 1, nome: 'Jow', email: 'jow@play.local', perfil: 'gestao', funcao: 'gestao', gestao: true };
const endereco = { rua: 'Rua das Flores', numero: '32', cep: '83280000', bairro: 'Centro', cidade: 'Guaratuba', estado: 'PR', pais: 'Brasil' };

async function montar() {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao) VALUES ('Jow','jow@play.local','h','s','gestao','gestao')`).run();
  return env;
}
const tipoDe = (env, id) => env.DB.prepare(`SELECT tipo FROM clientes WHERE id = ?`).bind(id).first('tipo');

test('Cliente com CPF é gravado como consumidor; com CNPJ, como empresa; sem documento, consumidor', async () => {
  const env = await montar();
  const pf = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Fulana Teste CPF', documento: '529.982.247-25', whatsapp: '41999990001', ...endereco });
  assert.equal(await tipoDe(env, pf.id), 'consumidor');
  const pj = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Loja Teste CNPJ', documento: '11.222.333/0001-81', whatsapp: '41999990002', ...endereco });
  assert.equal(await tipoDe(env, pj.id), 'empresa');
  const sem = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente Sem Documento', whatsapp: '41999990003', ...endereco });
  assert.equal(await tipoDe(env, sem.id), 'consumidor');
});

test('Completar o endereço de um cliente com CPF (o caso do print do Jow) grava sem erro e mantém o tipo', async () => {
  const env = await montar();
  const r = await env.DB.prepare(`INSERT INTO clientes (nome, documento, documento_limpo, tipo) VALUES ('Fulano Sem Endereço', '52998224725', '52998224725', 'consumidor')`).run();
  const id = r.meta.last_row_id;
  await Cli.salvarClienteCustodia(env, jow, id, { nome: 'Fulano Sem Endereço', documento: '52998224725', ...endereco });
  const c = await env.DB.prepare(`SELECT tipo, rua, numero, cidade FROM clientes WHERE id = ?`).bind(id).first();
  assert.deepEqual({ ...c }, { tipo: 'consumidor', rua: 'Rua das Flores', numero: '32', cidade: 'Guaratuba' });
});

test('Editar o cadastro não troca o tipo que o cliente já tem (decoradora continua decoradora)', async () => {
  const env = await montar();
  for (const [tipo, doc] of [['decoradora', '52998224725'], ['revenda', '11222333000181']]) {
    const r = await env.DB.prepare(`INSERT INTO clientes (nome, documento, documento_limpo, tipo) VALUES (?, ?, ?, ?)`).bind(`Cliente ${tipo}`, doc, doc, tipo).run();
    await Cli.salvarClienteCustodia(env, jow, r.meta.last_row_id, { nome: `Cliente ${tipo}`, documento: doc, ...endereco });
    assert.equal(await tipoDe(env, r.meta.last_row_id), tipo);
  }
});

test('Tipo que a produção não aceita é recusado com mensagem clara, sem "Erro interno"', async () => {
  const env = await montar();
  await assert.rejects(
    Cli.salvarClienteCustodia(env, jow, null, { nome: 'Tipo Errado', documento: '529.982.247-25', tipo: 'pessoa_fisica', ...endereco }),
    (e) => e.status === 400 && /tipo de cliente/i.test(e.message),
  );
});

test('Importar clientes: CPF entra como consumidor e CNPJ como empresa', async () => {
  const env = await montar();
  await Cli.importarClientesCustodia(env, jow, { linhas: [
    { nome: 'Importada CPF', documento: '529.982.247-25' },
    { nome: 'Importada CNPJ', documento: '11.222.333/0001-81' },
    { nome: 'Importada Tipo Estranho', documento: '', tipo: 'PJ' },
  ] });
  const tipos = Object.fromEntries((await env.DB.prepare(`SELECT nome, tipo FROM clientes ORDER BY id`).all()).results.map((x) => [x.nome, x.tipo]));
  assert.deepEqual(tipos, { 'Importada CPF': 'consumidor', 'Importada CNPJ': 'empresa', 'Importada Tipo Estranho': 'consumidor' });
});
