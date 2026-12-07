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

const endValido = {
  rua: 'Av. Sete de Setembro',
  numero: '2450',
  complemento: 'Loja 2',
  cep: '80230010',
  bairro: 'Batel',
  cidade: 'Curitiba',
  estado: 'pr',
  pais: 'Brasil',
};

test('Cadastro de cliente exige endereço completo: rua, número, CEP, bairro, cidade, estado e país', async () => {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao) VALUES ('Jow','jow@play.local','h','s','gestao','gestao')`).run();

  // Cada campo obrigatório ausente deve ser rejeitado (400)
  for (const campo of ['rua', 'numero', 'cep', 'bairro', 'cidade', 'estado', 'pais']) {
    const payload = { nome: `Cliente Sem ${campo}`, documento: '52998224725', whatsapp: '41999990001', ...endValido, [campo]: '' };
    await assert.rejects(
      () => Cli.salvarClienteCustodia(env, jow, null, payload),
      (err) => err.status === 400 && /endereço|cep|rua|número|bairro|cidade|estado|país/i.test(err.message),
      `Deve bloquear cadastro sem ${campo}`,
    );
  }

  // CEP inválido no Brasil (< 8 dígitos) deve ser rejeitado
  await assert.rejects(
    () => Cli.salvarClienteCustodia(env, jow, null, {
      nome: 'Cliente CEP Curto', documento: '52998224725', whatsapp: '41999990002', ...endValido, cep: '80230',
    }),
    (err) => err.status === 400 && /CEP/i.test(err.message),
  );

  // Cadastro completo funciona, normaliza CEP e UF e preenche endereco composto
  const criado = await Cli.salvarClienteCustodia(env, jow, null, {
    nome: 'Buffet Endereço Completo',
    documento: '52998224725',
    whatsapp: '41999990003',
    ...endValido,
  });
  assert.ok(criado.id > 0);

  const det = await Cli.detalheClienteCustodia(env, jow, criado.id);
  assert.equal(det.cliente.rua, 'Av. Sete de Setembro');
  assert.equal(det.cliente.numero, '2450');
  assert.equal(det.cliente.complemento, 'Loja 2');
  assert.equal(det.cliente.cep, '80230-010');
  assert.equal(det.cliente.bairro, 'Batel');
  assert.equal(det.cliente.cidade, 'Curitiba');
  assert.equal(det.cliente.estado, 'PR');
  assert.equal(det.cliente.pais, 'Brasil');
  assert.equal(det.cliente.endereco, 'Av. Sete de Setembro, 2450 - Loja 2');

  // Listagem simples também traz campos de endereço
  const simples = await Cli.listarClientesSimples(env, new URLSearchParams('q=80230010'));
  assert.equal(simples.length, 1);
  assert.equal(simples[0].cep, '80230-010');
  assert.equal(simples[0].estado, 'PR');
  assert.equal(simples[0].pais, 'Brasil');

  // Edição tentando apagar campo obrigatório deve ser rejeitada
  await assert.rejects(
    () => Cli.salvarClienteCustodia(env, jow, criado.id, {
      nome: 'Buffet Endereço Completo', documento: '52998224725', whatsapp: '41999990003', ...endValido, bairro: '',
    }),
    (err) => err.status === 400 && /bairro/i.test(err.message),
  );
});
