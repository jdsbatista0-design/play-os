// Testes TDD do Ciclo 3 — Escopo B: Cotação de Decoração com Balões (composição, gás, mão de obra, margem, blindagem de custos e orçamento comercial público)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { calcularCotacaoDecoracao } from '../src/regras.js';
import { permissoesEfetivas, pode } from '../src/acesso.js';
import * as Decor from '../src/decoracao.js';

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

async function setup() {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  const mk = async (nome, email, perfil, funcao) => {
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (?,?,'h','s',?,?,1)`)
      .bind(nome, email, perfil, funcao).run();
    return { id: r.meta.last_row_id, nome, email, perfil, funcao, gestao: perfil === 'gestao', permissoes_efetivas: permissoesEfetivas(funcao, perfil, null) };
  };
  const jow = await mk('Jow', 'jow@play.test', 'gestao', 'gestao');
  const karen = await mk('Karen', 'karen@play.test', 'operacao', 'vendas');
  const alvaro = await mk('Álvaro', 'alvaro@play.test', 'operacao', 'estoque');
  const wagner = await mk('Wagner', 'wagner@play.test', 'operacao', 'motorista');
  return { env, jow, karen, alvaro, wagner };
}

test('Ciclo 3.1: Regra pura calcularCotacaoDecoracao calcula materiais, perda, gás m³, mão de obra, margem e semáforo', () => {
  const calc = calcularCotacaoDecoracao(
    [
      { descricao: 'Balão Látex 11"', quantidade: 30, pacote_qtd: 50, pacote_preco: 50, aplica_perda: 1, usa_gas: 1, gas_litros_un: 14 },
      { descricao: 'Número Metalizado 40"', quantidade: 2, pacote_qtd: 1, pacote_preco: 15, aplica_perda: 0, usa_gas: 1, gas_litros_un: 55 },
    ],
    { minutos: 40, entrega: 50, gasExtraM3: 0, desconto: 0 },
    { custo_m3: 165, decor_perda_pct: 10, decor_valor_hora: 80, decor_bloco_min: 15, decor_margem_pct: 50, decor_arredondar: 5 },
  );

  // Materiais: 30 × R$1 + 2 × R$15 = R$ 60; Perda 10% sobre R$30 látex = R$ 3
  assert.equal(calc.custo_materiais, 60);
  assert.equal(calc.custo_perda, 3);
  // Gás: 30*0.014 + 2*0.055 = 0.42 + 0.11 = 0.53 m³; Custo gás: 0.53 * 165 = R$ 87,45
  assert.equal(calc.gas_m3_total, 0.53);
  assert.equal(calc.custo_gas, 87.45);
  // Mão de obra: 40 min -> 3 blocos de 15 min -> 0.75h * 80 = R$ 60
  assert.equal(calc.blocos_mao_obra, 3);
  assert.equal(calc.custo_mao_obra, 60);
  // Custo base: 60 + 3 + 87.45 + 60 + 50 = 260.45
  assert.equal(calc.custo_base, 260.45);
  // Com margem 50%: 260.45 * 1.5 = 390.675 -> arredonda p/ cima múltiplo de 5 = 395
  assert.equal(calc.preco_calculado, 395);
  assert.equal(calc.preco_final, 395);
  assert.equal(calc.semaforo.nivel, 'ok');

  // Desconto abaixo do custo base dispara alerta de prejuízo ('erro')
  const prej = calcularCotacaoDecoracao(
    [{ descricao: 'Balão Látex 11"', quantidade: 30, pacote_qtd: 50, pacote_preco: 50, aplica_perda: 1, usa_gas: 1, gas_litros_un: 14 }],
    { minutos: 30, entrega: 50, desconto: 250 },
    { custo_m3: 165, decor_perda_pct: 10, decor_valor_hora: 80, decor_bloco_min: 15, decor_margem_pct: 50, decor_arredondar: 5 },
  );
  assert.equal(prej.semaforo.nivel, 'erro');
});

test('Ciclo 3.2: Fluxo completo de Cotação de Decoração, permissões, blindagem de custos e proposta pública', async () => {
  const { env, jow, karen, alvaro, wagner } = await setup();

  assert.equal(pode(jow, 'cotacoes'), true);
  assert.equal(pode(karen, 'cotacoes'), true);
  assert.equal(pode(alvaro, 'cotacoes'), false);
  assert.equal(pode(wagner, 'cotacoes'), false);

  // Estoque e motorista são bloqueados com 403 e registro de acesso_negado
  await assert.rejects(() => Decor.listarCotacoes(env, alvaro, new URLSearchParams()), (e) => e.status === 403);
  await assert.rejects(() => Decor.listarCotacoes(env, wagner, new URLSearchParams()), (e) => e.status === 403);

  // Seed de insumos deve existir
  const insumosJow = await Decor.listarInsumos(env, jow);
  assert.ok(insumosJow.length >= 8, 'Deve existir catálogo inicial de insumos de decoração');
  assert.ok(insumosJow[0].pacote_preco > 0, 'Gestão vê custo do pacote');

  // Vendas lista insumos SEM ver preço de custo do pacote!
  const insumosKaren = await Decor.listarInsumos(env, karen);
  assert.equal(insumosKaren.length, insumosJow.length);
  assert.equal(insumosKaren[0].pacote_preco, undefined, 'Vendas NÃO pode ver custo do insumo');

  // Vendas NÃO pode criar/alterar custo de insumo (só Gestão)
  await assert.rejects(
    () => Decor.salvarInsumo(env, karen, null, { nome: 'Balão Teste', categoria: 'latex', pacote_qtd: 50, pacote_preco: 10 }),
    (e) => e.status === 403,
  );

  // Vendas cria uma cotação usando 2 insumos do catálogo (com hélio)
  const insLatex = insumosJow.find((i) => i.categoria === 'latex' && i.gas_litros_un > 0);
  const insFoil = insumosJow.find((i) => i.categoria === 'foil' && i.gas_litros_un > 0);
  const criada = await Decor.salvarCotacao(env, karen, null, {
    titulo: 'Aniversário Maria 15 anos',
    cliente_nome: 'Família Silva',
    cliente_telefone: '41999991111',
    data_evento: '2026-12-20',
    local_evento: 'Salão Batel',
    minutos_mao_obra: 45,
    valor_entrega: 60,
    desconto: 10,
    observacoes: 'Cores rosa, dourado e branco',
    itens: [
      { insumo_id: insLatex.id, quantidade: 40, usa_gas: 1, cor: 'Rosa e Branco' },
      { insumo_id: insFoil.id, quantidade: 2, usa_gas: 1, cor: 'Dourado' },
    ],
  });
  assert.match(criada.codigo, /^ORC-\d{5}$/, 'Código da cotação deve ser sequencial ORC-00001');
  assert.ok(criada.preco_final > 0);
  assert.ok(criada.gas_m3_total > 0);

  // Vendas NÃO vê custos internos no detalhe (blindagem no módulo + sanitizarCustosHttp)
  const detKaren = await Decor.detalheCotacao(env, karen, criada.id);
  const idxSrc = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.ok(idxSrc.includes("'custo_base'") && idxSrc.includes("'pacote_preco'"), 'sanitizarCustosHttp deve blindar custo_base e pacote_preco');
  assert.equal(detKaren.custo_base, undefined, 'Vendas não pode ver custo_base');
  assert.equal(detKaren.custo_gas, undefined, 'Vendas não pode ver custo_gas');
  assert.equal(detKaren.custo_materiais, undefined, 'Vendas não pode ver custo_materiais');
  assert.equal(detKaren.custo_mao_obra, undefined, 'Vendas não pode ver custo_mao_obra');
  assert.ok(detKaren.preco_final > 0 && detKaren.gas_m3_total > 0 && detKaren.semaforo?.nivel, 'Vendas vê preço final, gás m³ e semáforo');

  // Gestão vê decomposição completa de custos e margem
  const detJow = await Decor.detalheCotacao(env, jow, criada.id);
  assert.ok(detJow.custo_base > 0 && detJow.custo_gas > 0 && detJow.custo_mao_obra > 0, 'Gestão vê custos completos');

  // Duplicar cotação cria novo ORC-00002 em rascunho
  const dup = await Decor.duplicarCotacao(env, karen, criada.id);
  assert.notEqual(dup.id, criada.id);
  assert.match(dup.codigo, /^ORC-\d{5}$/);

  // Página pública /orcamento/:token renderiza proposta sem custos internos e permite aprovação do cliente
  const htmlPub = await Decor.paginaPublicaOrcamento(env, detJow.token);
  assert.ok(htmlPub.includes('Aniversário Maria 15 anos') && htmlPub.includes('ORC-00001'));
  assert.ok(!htmlPub.includes('custo_base') && !htmlPub.includes('Custo base'), 'Proposta pública nunca expõe custos internos');

  const aprov = await Decor.aprovarPublicoOrcamento(env, detJow.token, { nome: 'Maria Silva', telefone: '41999991111' }, '127.0.0.1');
  assert.equal(aprov.ok, true);
  const detPosAprov = await Decor.detalheCotacao(env, jow, criada.id);
  assert.equal(detPosAprov.status, 'aprovada');
  assert.equal(detPosAprov.aprovado_nome, 'Maria Silva');
});

test('Ciclo 3.3: Fluxo de UI claro (Novo cilindro, Nova OS, Encher cilindro e sem menu Orçamentos)', () => {
  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  assert.ok(!html.includes("label: 'Orçamentos'"), 'Módulo Orçamentos não deve aparecer no menu lateral (decisão Jow 07/12/2026)');
  assert.ok(!html.includes('Encher Pequenos') && html.includes('Encher cilindro'), 'Termo Encher Pequenos deve ser substituído por Encher cilindro');
  assert.ok(html.includes('Novo cilindro'), 'Botão dentro de Cilindros deve dizer Novo cilindro');
  assert.ok(html.includes('Nova OS') && html.includes('Nova Ordem de Serviço'), 'Criação de Ordem de Serviço deve ser explícita em Rotas/OS e no modal');
});
