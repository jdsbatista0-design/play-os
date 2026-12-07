import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cil from '../src/cilindros.js';
import * as Ops from '../src/operacoes.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Intel from '../src/inteligencia.js';

// Adaptador mínimo compatível com a API D1 sobre node:sqlite em memória
function criarEnvMemoria() {
  const raw = new DatabaseSync(':memory:');
  const wrap = (sql, binds = []) => ({
    _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind(...args) { return wrap(sql, args); },
    async first(col) {
      const r = raw.prepare(sql).get(...binds);
      if (!r) return null;
      return col ? r[col] : r;
    },
    async all() {
      return { results: raw.prepare(sql).all(...binds) };
    },
    async run() {
      const info = raw.prepare(sql).run(...binds);
      return { meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) } };
    },
  });
  const DB = {
    prepare(sql) { return wrap(sql, []); },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(s._isQuery ? await s.all() : await s.run());
      return out;
    },
  };
  return { DB };
}

test('fluxo patrimonial completo em D1 memória: esquema v18, cadastro, entrega, troca, extravio, inventário e indicadores', async () => {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();

  await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao) VALUES ('Gestor', 'g@play.local', 'h', 's', 'gestao', 'admin')`).run();
  const u = { id: 1, nome: 'Gestor', email: 'g@play.local', perfil: 'gestao', funcao: 'admin', gestao: true };

  // 1. Cliente independente com prevenção de duplicidade por CNPJ
  const cli = await Cli.salvarClienteCustodia(env, u, null, { nome: 'Eventos Sul', documento: '11.222.333/0001-81', whatsapp: '41999990001', rua: 'Rua Teste', numero: '100', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' });
  await assert.rejects(() => Cli.salvarClienteCustodia(env, u, null, { nome: 'Outro', documento: '11222333000181', ignorar_duplicidade: true }), /CPF\/CNPJ/);

  // 2. Cadastro individual de cilindros + unicidade de número de série
  const c1 = await Cil.criar(env, u, { tipo: 'T', quantidade: 1, numero_gravado: 'SERIE-A1', condicao_op: 'cheio', validade_teste: '2030-01-01' });
  const c2 = await Cil.criar(env, u, { tipo: 'T', quantidade: 1, numero_gravado: 'SERIE-A2', condicao_op: 'cheio', validade_teste: '2030-01-01' });
  await assert.rejects(() => Cil.criar(env, u, { tipo: 'T', quantidade: 1, numero_gravado: 'SERIE-A1', condicao_op: 'cheio' }), /série/i);

  // 3. Entrega -> gera contrato de comodato + atualiza custódia
  const ent = await Ops.registrarOperacao(env, u, { idempotency_key: 'k1', tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c1.criados[0], pedido_gestor: 'PED-INT-01' }, { origin: 'http://local' });
  assert.ok(ent.contrato_id);
  const entDup = await Ops.registrarOperacao(env, u, { idempotency_key: 'k1', tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c1.criados[0], pedido_gestor: 'PED-INT-01' });
  assert.equal(entDup.duplicada, true);

  // 4. Troca atômica (retorna c1, sai c2)
  await Ops.registrarOperacao(env, u, { tipo: 'troca', cliente_id: cli.id, cilindro_retorno: c1.criados[0], cilindro_saida: c2.criados[0], condicao_retorno: 'vazio', bar: 0, pedido_gestor: 'PED-INT-02' });
  const det1 = await Cil.detalhe(env, u, c1.criados[0]);
  const det2 = await Cil.detalhe(env, u, c2.criados[0]);
  assert.equal(det1.cilindro.localizacao, 'na_play');
  assert.equal(det2.cilindro.localizacao, 'no_cliente');

  // 5. Registro de extravio com motivo obrigatório + detecção no Painel
  await Ops.registrarOperacao(env, u, { tipo: 'extravio', cilindro_id: c2.criados[0], obs: 'Não localizado na obra' });
  const vg = await Intel.visaoGeral(env, u);
  assert.equal(vg.patrimonial.extraviados, 1);
  assert.equal(vg.extraviados_lista[0].codigo, c2.criados[0]);

  // 6. Recuperação via recebimento na Play
  await Ops.registrarOperacao(env, u, { tipo: 'recebimento', cilindro_id: c2.criados[0], condicao_op: 'vazio', bar: 0, obs: 'Encontrado e devolvido' });
  const vg2 = await Intel.visaoGeral(env, u);
  assert.equal(vg2.patrimonial.extraviados, 0);

  // 7. Exportação CSV patrimonial UTF-8 BOM
  const csv = await Intel.exportarCSV(env, u, 'cilindros');
  assert.ok(csv.csv.startsWith('\uFEFF'));
  assert.ok(csv.csv.includes('SERIE-A1'));
});
