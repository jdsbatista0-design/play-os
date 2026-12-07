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

test('Nível 3 (Balanço físico de gás): calcula saldo inicial + entradas − entregue + residual − uso interno − perda = esperado vs medido e oculta R$ do estoque', async () => {
  // Cria inventário de abertura para fixar o saldo inicial
  const invAb = await Ops.iniciarInventario(env, jow, { tipo: 'abertura', localizacao: 'na_play', obs: 'Abertura de saldo' });
  const primeiroCod = invAb.itens[0].codigo;
  await Ops.escanearInventario(env, jow, invAb.sessao.id, { codigo: primeiroCod, bar: 200 });
  await Ops.fecharInventario(env, jow, invAb.sessao.id);

  // Entrada do fornecedor com NF (7,8 m³ a R$ 165/m³)
  const cVazio = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'vazio', validade_teste: '2030-01-01' })).criados[0];
  await Ops.registrarOperacao(env, alvaro, { tipo: 'retorno_fornecedor', cilindro_id: cVazio, fornecedor: 'White Martins', nota: 'NF-BAL-01', bar: 200 });

  // Uso interno da loja (consome 1,0 m³)
  await Ops.registrarOperacao(env, alvaro, { tipo: 'uso_interno', cilindro_id: cVazio, gas_antes: 7.8, gas_depois: 6.8, finalidade: 'Balões loja balanço' });

  // Consulta balanço como Jow (vê m³ e R$) e como Álvaro (vê m³ mas NÃO vê R$!)
  const balJow = await Intel.balancoGas(env, jow, new URLSearchParams('dias=7'));
  assert.ok(balJow.entradas_fornecedor_m3 >= 7.8);
  assert.ok(balJow.uso_interno_m3 >= 1.0);
  assert.equal(typeof balJow.saldo_esperado_m3, 'number');
  assert.equal(typeof balJow.saldo_medido_m3, 'number');
  assert.equal(typeof balJow.diferenca_m3, 'number');
  assert.equal(typeof balJow.custo_diferenca_reais, 'number', 'gestão vê valores em R$');

  const balAlvaro = await Intel.balancoGas(env, alvaro, new URLSearchParams('dias=7'));
  assert.equal(balAlvaro.entradas_fornecedor_m3, balJow.entradas_fornecedor_m3);
  assert.equal(balAlvaro.custo_diferenca_reais, undefined, 'estoque não vê valores em R$ (Princípio 3 do GESTAO.md)');
  assert.equal(balAlvaro.valor_notas_reais, undefined);
});

test('Nível 4 (Pedidos de prorrogação): Alzira pede, prazo não muda enquanto pendente, só Jow aprova ou recusa', async () => {
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente Prorrog N4', documento: cpfValido(1), whatsapp: '41999990020', rua: 'Rua Teste', numero: '100', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' });
  const c = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];
  const ent = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c, data: '2026-12-01', pedido_gestor: 'PED-N4-01' });

  const prazoAntes = await env.DB.prepare(`SELECT data_devolucao FROM contratos WHERE id = ?`).bind(ent.contrato_id).first('data_devolucao');

  // Alzira registra pedido de prorrogação de +5 dias
  const ped = await Ctr.pedirProrrogacao(env, alzira, { contrato_id: ent.contrato_id, dias: 5, motivo: 'Cliente pediu extensão para evento no domingo' });
  assert.equal(ped.status, 'pendente');

  // Enquanto não aprova, prazo NÃO muda (diária continua correndo)
  const prazoDurante = await env.DB.prepare(`SELECT data_devolucao FROM contratos WHERE id = ?`).bind(ent.contrato_id).first('data_devolucao');
  assert.equal(prazoDurante, prazoAntes, 'prazo não pode mudar antes da aprovação do Jow');

  // Alzira NÃO pode aprovar o próprio pedido
  await assert.rejects(() => Ctr.decidirPedidoProrrogacao(env, alzira, ped.id, { decisao: 'aprovado' }), /gestão/i);

  // Jow aprova o pedido -> contrato e comodato são prorrogados automaticamente
  const apr = await Ctr.decidirPedidoProrrogacao(env, jow, ped.id, { decisao: 'aprovado', motivo: 'Cliente bom pagador' });
  assert.equal(apr.status, 'aprovado');

  const prazoDepois = await env.DB.prepare(`SELECT data_devolucao FROM contratos WHERE id = ?`).bind(ent.contrato_id).first('data_devolucao');
  assert.ok(prazoDepois > prazoAntes, 'aprovação deve prorrogar o prazo do contrato');
  const comProrr = await env.DB.prepare(`SELECT prorrogacao_dias FROM comodatos WHERE id = ?`).bind(ent.comodato_id).first('prorrogacao_dias');
  assert.ok(comProrr >= 5, 'aprovação deve sincronizar prorrogação no comodato');
});

test('Nível 4 (Fila do Dia e Regras Zero): cada pessoa vê apenas a própria fila; Jow vê exceções e pode inspecionar todas', async () => {
  // Cada perfil vê automaticamente sua própria fila e NÃO pode espiar a fila de exceções do Jow
  const fAlvaro = await Intel.filaDoDia(env, alvaro, new URLSearchParams('pessoa=jow'));
  assert.equal(fAlvaro.pessoa, 'alvaro', 'Álvaro não pode forçar visão do Jow');
  assert.equal(fAlvaro.pode_trocar_visao, false);
  assert.equal(fAlvaro.regras_zero.length, 4);
  assert.ok(Array.isArray(fAlvaro.fila.devolucoes_a_medir));
  assert.ok(Array.isArray(fAlvaro.fila.estoque_por_tamanho));

  const fWagner = await Intel.filaDoDia(env, wagner);
  assert.equal(fWagner.pessoa, 'wagner');
  assert.ok(Array.isArray(fWagner.fila.paradas));
  assert.ok(Array.isArray(fWagner.fila.retiradas_vencidas));

  const fAlzira = await Intel.filaDoDia(env, alzira);
  assert.equal(fAlzira.pessoa, 'alzira');
  assert.ok(Array.isArray(fAlzira.fila.diarias_a_cobrar));
  assert.ok(Array.isArray(fAlzira.fila.contratos_sem_assinatura));
  assert.ok(Array.isArray(fAlzira.fila.pedidos_prorrogacao));

  const fKaren = await Intel.filaDoDia(env, karen);
  assert.equal(fKaren.pessoa, 'vendedoras');
  assert.ok(Array.isArray(fKaren.fila.vencendo_hoje_amanha));
  assert.ok(Array.isArray(fKaren.fila.devolveram_recente));

  // Jow vê a visão de exceções e pode alternar para qualquer pessoa
  const fJow = await Intel.filaDoDia(env, jow);
  assert.equal(fJow.pessoa, 'jow');
  assert.equal(fJow.pode_trocar_visao, true);
  assert.ok(fJow.fila.balanco_gas_7d);
  assert.ok(fJow.fila.excecoes_resumo);

  const fJowOlhandoAlvaro = await Intel.filaDoDia(env, jow, new URLSearchParams('pessoa=alvaro'));
  assert.equal(fJowOlhandoAlvaro.pessoa, 'alvaro');
});
