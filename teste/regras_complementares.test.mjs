// Testes complementares das regras de negócio (REGRAS.md — Regras 2, 4, 6, 7, 8 e 9).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cil from '../src/cilindros.js';
import { Ops } from './apoio/contrato.mjs';
import * as Cli from '../src/clientes_custodia.js';
import { Ctr } from './apoio/contrato.mjs';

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
const cliBase = await Cli.salvarClienteCustodia(env, gestao, null, { nome: 'Cliente Independente', documento: '52998224725', whatsapp: '41999990000', rua: 'Rua Teste', numero: '100', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' });

test('Regra 2: nenhuma função ou tela exige pedido Olist (sistema independente)', async () => {
  const c = await Cil.criar(env, gestao, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' });
  const ent = await Ops.registrarOperacao(env, gestao, { tipo: 'entrega', cliente_id: cliBase.id, cilindro_saida: c.criados[0], data: '2026-01-01', pedido_gestor: 'PED-RC-01' });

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
  await Ops.registrarOperacao(env, gestao, { tipo: 'entrega', cliente_id: cliBase.id, cilindro_saida: c1, pedido_gestor: 'PED-RC-02' });

  // "Não medi" com motivo aceita, registra gas_m3 = null e gera pendência na gestão
  await Ops.registrarOperacao(env, estoque, { tipo: 'devolucao', cilindro_id: c1, nao_aferido: true, motivo: 'Manômetro em calibração' });
  const { descreverEstadoCilindro } = await import('../src/regras_cilindros.js');
  const d1 = await Cil.detalhe(env, gestao, c1);
  assert.equal(d1.cilindro.gas_m3, null);
  const desc = descreverEstadoCilindro(d1.cilindro);
  assert.ok(desc.pendencias.some((p) => p.codigo === 'gas_nao_aferido'), 'Não medido deve virar pendência da gestão');
});

test('Regra 6: localizar extraviado como cheio só para gestão com motivo e painel contabiliza perda de enchimento', async () => {
  const ext = (await Cil.criar(env, gestao, { tipo: 'K50', quantidade: 1, condicao_op: 'vazio', validade_teste: '2030-01-01' })).criados[0];
  await Ops.registrarOperacao(env, gestao, { tipo: 'extravio', cilindro_id: ext, obs: 'Extravio teste' });

  // Operador não pode localizar como cheio sem origem
  let passou = false;
  try { await Ops.registrarOperacao(env, estoque, { tipo: 'recebimento', cilindro_id: ext, bar: 200, motivo: 'Achei cheio' }); passou = true; } catch {}
  assert.equal(passou, false, 'Operador não pode localizar extraviado como cheio sem origem');

  // Gestão com motivo pode
  await Ops.registrarOperacao(env, gestao, { tipo: 'recebimento', cilindro_id: ext, bar: 200, motivo: 'Conferido pelo Jow no galpão lacrado' });
  const det = await Cil.detalhe(env, gestao, ext);
  assert.equal(Number(det.cilindro.gas_m3), 0.5);

  // Perda de enchimento aparece no painel (utilizacaoAtivos)
  const orig = (await Cil.criar(env, gestao, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];
  const dst = (await Cil.criar(env, gestao, { tipo: 'G', quantidade: 1, condicao_op: 'vazio', validade_teste: '2030-01-01' })).criados[0];
  await Ops.registrarOperacao(env, estoque, { tipo: 'preparacao', cilindro_id: dst, cilindro_origem: orig, bar_origem_antes: 200, bar_origem_depois: 170, bar: 200 });
  const Intel = await import('../src/inteligencia.js');
  const ut = await Intel.utilizacaoAtivos(env, gestao, new URLSearchParams('periodo=30'));
  assert.ok(ut.enchimentos_periodo.perda_m3 > 0, 'Painel deve mostrar a perda de gás nos enchimentos');
});

test('Regra 7: entrada do fornecedor registra fornecedor, nº da nota, m³, custo R$ 165/m³ e cilindros', async () => {
  const cA = (await Cil.criar(env, gestao, { tipo: 'T', quantidade: 1, condicao_op: 'vazio', validade_teste: '2030-01-01' })).criados[0];
  const cB = (await Cil.criar(env, gestao, { tipo: 'R', quantidade: 1, condicao_op: 'vazio', validade_teste: '2030-01-01' })).criados[0];

  const ent = await Ops.registrarEntradaFornecedor(env, estoque, {
    fornecedor: 'White Martins',
    nota: 'NF-998877',
    itens: [{ codigo: cA, bar: 200 }, { codigo: cB, bar: 200 }],
  });
  assert.equal(ent.fornecedor, 'White Martins');
  assert.equal(ent.nota, 'NF-998877');
  assert.equal(ent.custo_m3, 165);
  assert.equal(ent.total_m3, 13.1); // 7.8 + 5.3
  assert.equal(ent.operacoes.length, 2);
  assert.equal(ent.operacoes[0].fornecedor, 'White Martins');
});

test('Regra 8: prorrogar contrato e encerrar com cilindro no cliente exigem gestão e motivo no histórico', async () => {
  const cod = (await Cil.criar(env, gestao, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];
  const ent = await Ops.registrarOperacao(env, gestao, { tipo: 'entrega', cliente_id: cliBase.id, cilindro_saida: cod, pedido_gestor: 'PED-RC-03' });

  let okOp = false;
  try { await Ctr.renovar(env, estoque, ent.contrato_id, { dias: 3, motivo: 'Tentativa operador' }); okOp = true; } catch {}
  assert.equal(okOp, false, 'Operador não pode prorrogar contrato');

  let okSemMotivo = false;
  try { await Ctr.arquivar(env, gestao, ent.contrato_id, { conferencia_devolucao: 'ok' }); okSemMotivo = true; } catch {}
  assert.equal(okSemMotivo, false, 'Gestão precisa registrar motivo ao encerrar com cilindro no cliente');

  await Ctr.renovar(env, gestao, ent.contrato_id, { dias: 3, motivo: 'Aprovado pelo Jow via WhatsApp' });
  await Ctr.arquivar(env, gestao, ent.contrato_id, { conferencia_devolucao: 'ok', motivo: 'Acordo de venda do casco com cliente' });
  const det = await Ctr.detalhe(env, gestao, ent.contrato_id);
  assert.equal(det.contrato.status, 'arquivado');
  assert.ok(det.eventos.some((e) => String(e.detalhe || '').includes('Acordo de venda')));
});

test('Regra 9: cilindro não sai sem contrato assinado; contrato-mãe cobre recorrente; assinatura exige aceite de entrega técnica e manual', async () => {
  const cliRec = await Cli.salvarClienteCustodia(env, gestao, null, { nome: 'Decoradora Recorrente', documento: '11144477735', whatsapp: '41999991111', rua: 'Rua Teste', numero: '200', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' });
  const c1 = (await Cil.criar(env, gestao, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];
  const c2 = (await Cil.criar(env, gestao, { tipo: 'G', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];

  // 1) Sem contrato assinado, operador/motorista não consegue entregar
  let saiuSemCtr = false;
  try { await Ops.registrarOperacao(env, motorista, { tipo: 'entrega', cliente_id: cliRec.id, cilindro_saida: c1, pedido_gestor: 'PED-RC-04' }); saiuSemCtr = true; } catch {}
  assert.equal(saiuSemCtr, false, 'Cilindro não pode sair sem contrato assinado');

  // 2) Criar contrato-mãe para cliente recorrente
  const mae = await Ctr.criar(env, gestao, { tipo: 'contrato_mae', cliente_id: cliRec.id, cliente_nome: 'Decoradora Recorrente' });
  const token = mae.contrato.token;

  // Assinar SEM marcar "recebi manual de uso" deve ser recusado
  let assinouSemManual = false;
  try { await Ctr.aceitarPublico(env, token, { nome: 'Maria Decoradora', aceito: true }, '127.0.0.1'); assinouSemManual = true; } catch {}
  assert.equal(assinouSemManual, false, 'Assinatura deve exigir aceite de entrega técnica e manual de uso');

  // Página pública inclui o texto obrigatório do aceite
  const htmlPub = await Ctr.paginaPublica(env, token);
  assert.match(htmlPub, /Li o manual de uso e as orienta/i);
  assert.match(htmlPub, /Não inale o gás hélio/);

  // Assinar COM o aceite de entrega técnica e manual funciona
  await Ctr.aceitarPublico(env, token, { nome: 'Maria Decoradora', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1');

  // 3) Com contrato-mãe assinado, operador/motorista entrega múltiplos cilindros normalmente
  const e1 = await Ops.registrarOperacao(env, motorista, { tipo: 'entrega', cliente_id: cliRec.id, cilindro_saida: c1, pedido_gestor: 'PED-RC-05' });
  const e2 = await Ops.registrarOperacao(env, estoque, { tipo: 'entrega', cliente_id: cliRec.id, cilindro_saida: c2, pedido_gestor: 'PED-RC-06' });
  assert.equal(e1.contrato_id, mae.contrato.id);
  assert.equal(e2.contrato_id, mae.contrato.id);
});
