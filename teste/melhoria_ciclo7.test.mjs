import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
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
  return {
    DB: {
      prepare(sql) { return wrap(sql, []); },
      async batch(stmts) { const out = []; for (const s of stmts) out.push(s._isQuery ? await s.all() : await s.run()); return out; },
    },
  };
}

test('Ciclo 7: contrato nunca é gerado com texto em branco (mesmo se tipo legado contrato_mae ou sem modelo no banco)', async () => {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`INSERT INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (1,'Gestor','gestor@play.test','x','y','gestao','gestao',1)`).run();
  const u = { id: 1, nome: 'Gestor', email: 'gestor@play.test', perfil: 'gestao', funcao: 'gestao', gestao: true, permissoes: ['*'] };

  const cli = await Cli.salvarClienteCustodia(env, u, null, {
    nome: 'Cris Balões Teste', documento: '11222333000181', whatsapp: '41999990001',
    rua: 'Rua das Flores', numero: '50', cep: '80020-000', bairro: 'Centro', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil',
  });

  // 1) Tipo comodato padrão gera texto completo
  const r1 = await Ctr.criar(env, u, { tipo: 'cilindro', cliente_id: cli.id });
  assert.ok((r1.contrato.texto || '').trim().length > 80, 'Contrato de comodato deve ter texto preenchido');

  // 2) Tipo legado contrato_mae (sem linha em contrato_modelos) nunca pode gerar texto vazio
  const r2 = await Ctr.criar(env, u, { tipo: 'contrato_mae', cliente_id: cli.id });
  assert.ok((r2.contrato.texto || '').trim().length > 80, 'Contrato legado contrato_mae não pode ficar em branco');

  // 3) Mesmo apagando todos os modelos e termo_texto, fallback garante contrato legível
  await env.DB.prepare(`DELETE FROM contrato_modelos`).run();
  await env.DB.prepare(`UPDATE parametros SET valor = '' WHERE chave = 'termo_texto'`).run();
  const r3 = await Ctr.criar(env, u, { tipo: 'cilindro', cliente_id: cli.id });
  assert.ok((r3.contrato.texto || '').trim().length > 80, 'Fallback deve impedir contrato com texto em branco');
  assert.ok(r3.contrato.texto.includes('Cris Balões Teste'), 'Fallback deve substituir nome do cliente');

  // 4) É possível criar múltiplos contratos para o mesmo cliente e excluir contrato não assinado
  await Ctr.excluir(env, u, r2.contrato.id);
  const lista = await Ctr.listar(env, u, new URLSearchParams());
  assert.ok(!lista.contratos.some((c) => c.id === r2.contrato.id), 'Contrato não assinado deve poder ser excluído');
  assert.ok(lista.contratos.some((c) => c.id === r1.contrato.id), 'Outro contrato do mesmo cliente deve permanecer intacto');
});

test('Ciclo 7: UI sem Contrato-Mãe, sem diária de atraso em botões e com pilha de modais (#submodal-root)', () => {
  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  const ops = fs.readFileSync(new URL('../src/operacoes.js', import.meta.url), 'utf8');

  assert.ok(!html.includes('Gerar Contrato-Mãe'), 'Botão Gerar Contrato-Mãe deve ser removido');
  assert.ok(!html.includes('Contrato-Mãe (Anual)'), 'Opção Contrato-Mãe (Anual) deve ser removida');
  assert.ok(!html.includes('/dia</b>'), 'Botões e cabeçalhos de contrato não devem exibir /dia');
  assert.ok(!html.includes('${brl(diariaCfg)}/d'), 'Botão Comodato não deve exibir R$ X/d');
  assert.ok(!ops.includes('contrato-mãe'), 'Mensagens de erro em operacoes.js não devem mencionar contrato-mãe');

  assert.ok(html.includes('id="submodal-root"'), 'Deve existir camada #submodal-root para sub-modais');
  assert.ok(html.includes('function abrirSubModal(') && html.includes('function fecharSubModal('), 'Deve haver helpers de sub-modal');
  assert.ok(html.includes('excluirCtrSub(') && html.includes('excluirContratoNoFluxo('), 'Contratos sem assinatura devem permitir exclusão');
});
