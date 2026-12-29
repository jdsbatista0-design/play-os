// Regras do negócio da Play Balão (ver REGRAS.md).
// NÃO altere estes testes para fazê-los passar: altere o código.
// Mudança de regra só com aprovação do Jow, registrada no REGRAS.md.

import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as R from '../src/regras.js';
import { garantirEsquema } from '../src/esquema.js';
import { params, limparCacheParams } from '../src/util.js';
import * as Cil from '../src/cilindros.js';
import { Ops } from './apoio/contrato.mjs';
import * as Cli from '../src/clientes_custodia.js';
import { Ctr } from './apoio/contrato.mjs';

// ---------- Banco D1 em memória (mesmo adaptador de integracao.test.mjs) ----------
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
for (const x of [gestao, estoque, motorista]) {
  await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao) VALUES (?,?,'h','s',?,?)`)
    .bind(x.nome, x.email, x.perfil, x.funcao).run();
}
const cliente = await Cli.salvarClienteCustodia(env, gestao, null, {
  nome: 'Decoradora Teste', documento: '11.222.333/0001-81', whatsapp: '41988887777',
  rua: 'Rua Teste', numero: '100', cep: '81630-010', bairro: 'Hauer', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil',
});

async function novoCilindro(tipo, condicao) {
  const r = await Cil.criar(env, gestao, { tipo, quantidade: 1, condicao_op: condicao, validade_teste: '2030-01-01' });
  return r.criados[0];
}
async function gasDe(codigo) {
  const d = await Cil.detalhe(env, gestao, codigo);
  return Number(d.cilindro.gas_m3);
}
async function definirBarCheio(bar) {
  try {
    await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = ?`).bind(bar).run();
  } catch {
    throw new Error('Regra 4: falta a coluna bar_cheio (pressão de cheio por tamanho) em cilindro_tipos.');
  }
}
async function recusa(fn, msg) {
  let passou = false;
  try { await fn(); passou = true; } catch { /* recusado: correto */ }
  assert.equal(passou, false, msg);
}
const hoje = R.hojeBR();
let seq = 0;
const chave = () => `regra-${++seq}`;

// ---------- Regra 3: comodato ----------

test('Regra 3: prazo que cai no sábado ou domingo passa para segunda', () => {
  // 30/11/2026 é segunda: 5 dias = sábado 05/12 -> segunda 07/12
  assert.equal(R.prazoComodato({ entregue_em: '2026-11-30', dias_livres: 5, prorrogacao_dias: 0 }), '2026-12-07');
  // 01/12 (terça) + 5 = domingo 06/12 -> segunda 07/12
  assert.equal(R.prazoComodato({ entregue_em: '2026-12-01', dias_livres: 5, prorrogacao_dias: 0 }), '2026-12-07');
  // 02/12 (quarta) + 5 = segunda 07/12 -> não muda
  assert.equal(R.prazoComodato({ entregue_em: '2026-12-02', dias_livres: 5, prorrogacao_dias: 0 }), '2026-12-07');
  // Prorrogado: 02/12 + 5 + 5 = sábado 12/12 -> segunda 14/12
  assert.equal(R.prazoComodato({ entregue_em: '2026-12-02', dias_livres: 5, prorrogacao_dias: 5 }), '2026-12-14');
});

test('Regra 3: atraso conta a partir da segunda, a R$ 30 por dia', () => {
  const k = { entregue_em: '2026-11-30', dias_livres: 5, prorrogacao_dias: 0, diaria: 30, termo_aceite_em: '2026-11-30' };
  assert.equal(R.situacaoComodato(k, '2026-12-07').diasAtraso, 0, 'Devolvido na segunda não tem atraso');
  const s = R.situacaoComodato(k, '2026-12-09');
  assert.equal(s.diasAtraso, 2);
  assert.equal(s.valorDiarias, 60);
});

test('Regra 3: parâmetros padrão — 5 dias livres, diária R$ 30, custo do m³ R$ 165', async () => {
  limparCacheParams();
  const p = await params(env, { forcar: true });
  assert.equal(Number(p.dias_livres), 5);
  assert.equal(Number(p.diaria), 100, 'Diária padrão deve ser R$ 100 (decisão de 28/12/2026)');
  assert.equal(Number(p.custo_m3), 165, 'Falta o parâmetro custo_m3 (padrão R$ 165)');
});

test('Regra 3: contrato gerado na entrega tem a diária vigente (R$ 100/dia) e devolução na segunda quando o prazo cai no fim de semana', async () => {
  const cod = await novoCilindro('T', 'cheio');
  const r = await Ops.registrarOperacao(env, gestao, { idempotency_key: chave(), tipo: 'entrega', cliente_id: cliente.id, cilindro_saida: cod, data: '2026-11-30', pedido_gestor: 'PED-RN-01' });
  assert.ok(r.contrato_id, 'A entrega deve gerar contrato');
  const { contrato } = await Ctr.detalhe(env, gestao, r.contrato_id);
  assert.equal(contrato.data_devolucao, '2026-12-07', 'Prazo do contrato cai no sábado: deve passar para segunda');
  assert.match(contrato.texto, /R\$\s?100,00\s?\/\s?dia/, 'O texto do contrato deve trazer a diária vigente de R$ 100,00/dia');
});

// ---------- Regra 4: gás ----------

test('Regra 4: conversão do manômetro (bar) para m³', () => {
  assert.equal(typeof R.m3PeloManometro, 'function', 'Crie m3PeloManometro(capacidadeM3, barLido, barCheio) em src/regras.js');
  assert.equal(R.m3PeloManometro(7.8, 50, 200), 1.95);
  assert.equal(R.m3PeloManometro(7.8, 200, 200), 7.8);
  assert.equal(R.m3PeloManometro(7.8, 0, 200), 0);
  assert.equal(R.m3PeloManometro(1, 250, 200), 1, 'Nunca passa da capacidade');
  assert.equal(R.m3PeloManometro(2.2, -5, 200), 0, 'Nunca fica negativo');
  assert.throws(() => R.m3PeloManometro(7.8, 50, 0), 'Sem pressão de cheio não dá para converter');
});

test('Regra 4: cilindro que volta exige leitura do manômetro; com leitura, o gás que sobra fica registrado para a Play', async () => {
  await definirBarCheio(200);
  const cod = await novoCilindro('T', 'cheio');
  await Ops.registrarOperacao(env, gestao, { idempotency_key: chave(), tipo: 'entrega', cliente_id: cliente.id, cilindro_saida: cod, pedido_gestor: 'PED-RN-02' });

  await recusa(() => Ops.registrarOperacao(env, estoque, { idempotency_key: chave(), tipo: 'devolucao', cilindro_id: cod }),
    'Devolução sem leitura do manômetro não pode ser aceita (hoje vira 0 m³ e o gás que sobrou some)');
  await recusa(() => Ops.registrarOperacao(env, estoque, { idempotency_key: chave(), tipo: 'devolucao', cilindro_id: cod, nao_aferido: true }),
    '"Não medi" só com motivo');

  await Ops.registrarOperacao(env, estoque, { idempotency_key: chave(), tipo: 'devolucao', cilindro_id: cod, bar: 50 });
  assert.equal(await gasDe(cod), 1.95, 'T devolvido com 50 de 200 bar = 1,95 m³ da Play');
});

test('Regra 4: enchimento sai de um cilindro de origem — a origem perde, o destino ganha e a perda fica registrada', async () => {
  await definirBarCheio(200);
  const origem = await novoCilindro('T', 'cheio'); // 7,8 m³
  const destino = await novoCilindro('G', 'vazio'); // 0 m³

  await recusa(() => Ops.registrarOperacao(env, estoque, { idempotency_key: chave(), tipo: 'preparacao', cilindro_id: destino, bar: 200 }),
    'Enchimento sem cilindro de origem não pode ser aceito (hoje o gás aparece do nada)');

  const r = await Ops.registrarOperacao(env, estoque, {
    idempotency_key: chave(), tipo: 'preparacao', cilindro_id: destino,
    cilindro_origem: origem, bar_origem_antes: 200, bar_origem_depois: 174, bar: 200,
  });
  // Origem: 7,8 × 174/200 = 6,79 m³ (saíram 1,01). Destino: 1,00 m³. Perda: 0,01 m³.
  assert.equal(await gasDe(origem), 6.79, 'A origem deve perder os m³ que saíram');
  assert.equal(await gasDe(destino), 1, 'O destino deve ganhar os m³ que entraram');
  assert.ok(r.operacao.cilindro_origem_id, 'A operação deve registrar o cilindro de origem');
  assert.equal(Number(r.operacao.perda_m3), 0.01, 'Perda = saiu da origem − entrou no destino');
});

test('Regra 4: "encher em lote" sem cilindro de origem não pode marcar cilindros como cheios', async () => {
  const a = await novoCilindro('K50', 'vazio');
  const b = await novoCilindro('K50', 'vazio');
  let r;
  try { r = await Ops.executarAcaoMassa(env, estoque, { acao: 'encher', codigos: [a, b] }); } catch { r = { processados: [] }; }
  assert.equal(r.processados.length, 0, 'Lote sem origem enche cilindros sem gastar gás de lugar nenhum');
  assert.equal(await gasDe(a), 0);
});

test('Regra 4: gás que chega do fornecedor exige nota fiscal e registra o custo do m³', async () => {
  await definirBarCheio(200);
  const cod = await novoCilindro('T', 'vazio');
  await Ops.registrarOperacao(env, estoque, { idempotency_key: chave(), tipo: 'envio_fornecedor', cilindro_id: cod });

  await recusa(() => Ops.registrarOperacao(env, estoque, { idempotency_key: chave(), tipo: 'retorno_fornecedor', cilindro_id: cod, bar: 200 }),
    'Retorno do fornecedor sem nº da nota fiscal não pode ser aceito');

  const r = await Ops.registrarOperacao(env, estoque, { idempotency_key: chave(), tipo: 'retorno_fornecedor', cilindro_id: cod, bar: 200, nota: 'NF 12345' });
  assert.equal(Number(r.operacao.volume_depois), 7.8);
  assert.equal(Number(r.operacao.preco_m3), 165, 'Custo do m³ deve ser registrado (padrão R$ 165)');
});

// ---------- Regra 5: permissões ----------

test('Regra 5: só a gestão prorroga prazo, registra data passada e encerra contrato com cilindro ainda no cliente', async () => {
  const cod = await novoCilindro('T', 'cheio');
  const r = await Ops.registrarOperacao(env, gestao, { idempotency_key: chave(), tipo: 'entrega', cliente_id: cliente.id, cilindro_saida: cod, pedido_gestor: 'PED-RN-03' });

  await recusa(() => Cil.prorrogar(env, estoque, r.comodato_id, { dias: 3, motivo: 'Cliente pediu' }),
    'Operador não pode prorrogar prazo (só o Jow)');
  await recusa(() => Ctr.arquivar(env, motorista, r.contrato_id, { devolvido_em: '2026-01-10', conferencia_devolucao: 'ok' }),
    'Motorista não pode encerrar contrato com o cilindro ainda no cliente');
  await recusa(() => Ops.registrarOperacao(env, estoque, { idempotency_key: chave(), tipo: 'devolucao', cilindro_id: cod, bar: 0, data: '2026-01-10' }),
    'Operador não pode registrar operação com data passada');

  await Cil.prorrogar(env, gestao, r.comodato_id, { dias: 3, motivo: 'Aprovado pelo Jow' });
  await Ops.registrarOperacao(env, estoque, { idempotency_key: chave(), tipo: 'devolucao', cilindro_id: cod, bar: 0, data: hoje });
});

// ---------- Migração de produção ----------

test('Migração (decisão Jow 06/12/2026): nenhuma atualização muda a diária salva pela gestão', async () => {
  const env2 = criarEnvMemoria();
  const m1 = await import('../src/esquema.js?producao-atual');
  await m1.garantirEsquema(env2);
  await env2.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('diaria', '100')`).run();
  await env2.DB.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '20')`).run();

  const m2 = await import('../src/esquema.js?nova-versao');
  await m2.garantirEsquema(env2);
  const diaria = await env2.DB.prepare(`SELECT valor FROM parametros WHERE chave = 'diaria'`).first('valor');
  assert.equal(Number(diaria), 100, 'Migração nunca deve sobrescrever a diária configurada pela gestão');
});
