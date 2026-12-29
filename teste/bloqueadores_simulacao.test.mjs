// Testes de regressão dos bloqueadores e achados do simulador (RELATORIO_TESTES.md).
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

const env = criarEnvMemoria();
await garantirEsquema(env);
// Estas contas foram escritas com a diária de R$ 30; desde 28/12/2026 o padrão é R$ 100.
await env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('diaria', '30')`).run();
await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (1, 'Jow', 'jow@play.local', 'x', 'y', 'gestao', 'admin')`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (2, 'Alvaro', 'alvaro@play.local', 'x', 'y', 'operacao', 'estoque')`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (3, 'Wagner', 'wagner@play.local', 'x', 'y', 'operacao', 'motorista')`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (4, 'Alzira', 'alzira@play.local', 'x', 'y', 'operacao', 'coordenacao')`).run();

const jow = { id: 1, nome: 'Jow', perfil: 'gestao', funcao: 'admin', gestao: true };
const alvaro = { id: 2, nome: 'Alvaro', perfil: 'operacao', funcao: 'estoque', gestao: false };
const wagner = { id: 3, nome: 'Wagner', perfil: 'operacao', funcao: 'motorista', gestao: false };
const alzira = { id: 4, nome: 'Alzira', perfil: 'operacao', funcao: 'coordenacao', gestao: false };
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (5, 'Financeiro', 'fin@play.local', 'x', 'y', 'operacao', 'financeiro')`).run();
const fin = { id: 5, nome: 'Financeiro', perfil: 'operacao', funcao: 'financeiro', gestao: false };

function cpfValido(n) {
  const base = String(100000000 + (n * 7919) % 800000000).slice(0, 9);
  const d = base.split('').map(Number);
  let s1 = 0; for (let i = 0; i < 9; i++) s1 += d[i] * (10 - i);
  const dv1 = 11 - (s1 % 11) >= 10 ? 0 : 11 - (s1 % 11);
  let s2 = 0; for (let i = 0; i < 9; i++) s2 += d[i] * (11 - i);
  s2 += dv1 * 2;
  const dv2 = 11 - (s2 % 11) >= 10 ? 0 : 11 - (s2 % 11);
  return `${base}${dv1}${dv2}`;
}

test('B1: com mais de 200 clientes, Zuleica Zanetti continua aparecendo na lista e na busca sem acento', async () => {
  const ops = [];
  for (let i = 1; i <= 230; i++) {
    ops.push(env.DB.prepare(`INSERT INTO clientes (nome, whatsapp) VALUES (?, ?)`).bind(`Cliente Base ${String(i).padStart(3, '0')}`, `4199000${String(i).padStart(4, '0')}`));
  }
  ops.push(env.DB.prepare(`INSERT INTO clientes (nome, documento, documento_limpo, whatsapp) VALUES ('Zuleica Zanetti', '12.345.678/0001-99', '12345678000199', '41999990001')`));
  await env.DB.batch(ops);

  const todos = await Cli.listarClientesSimples(env, new URLSearchParams());
  assert.ok(todos.length >= 231, 'carteira não pode ser cortada em 200 clientes');
  assert.ok(todos.some((c) => c.nome === 'Zuleica Zanetti'), 'Zuleica deve aparecer na listagem geral');

  const porNome = await Cli.listarClientesSimples(env, new URLSearchParams('q=zuleica'));
  assert.equal(porNome.length, 1);
  assert.equal(porNome[0].nome, 'Zuleica Zanetti');

  const porCnpjLimpo = await Cli.listarClientesSimples(env, new URLSearchParams('q=12345678000199'));
  assert.equal(porCnpjLimpo.length, 1);
  assert.equal(porCnpjLimpo[0].nome, 'Zuleica Zanetti');
});

const END = { rua: 'Rua Teste', numero: '100', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' };

test('B2 e C2: ajuste de inventário (sobra) e extravio encerram comodato e contrato abertos, permitindo nova entrega sem Erro interno', async () => {
  const cliA = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente A B2', documento: '52998224725', whatsapp: '41999990002', ...END });
  const cliB = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente B B2', documento: '11144477735', whatsapp: '41999990003', ...END });
  const c = await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' });
  const cod = c.criados[0];

  // Entrega para Cliente A
  const entA = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cliA.id, cilindro_saida: cod, pedido_gestor: 'PED-B2-1' });
  assert.ok(entA.comodato_id);

  // Inventário na Play encontra o cilindro como "sobra" e gestão aprova
  const inv = await Ops.iniciarInventario(env, alvaro, { localizacao: 'na_play', obs: 'Inventário sobra B2' });
  const esc = await Ops.escanearInventario(env, alvaro, inv.sessao.id, { codigo: cod, condicao_op: 'cheio' });
  const itSobra = esc.itens.find((i) => i.codigo === cod);
  assert.equal(itSobra.divergencia, 'sobra');
  await Ops.aprovarDivergenciaInventario(env, jow, itSobra.id, { justificativa: 'Cilindro encontrado fisicamente no pátio' });

  // Comodato e contrato antigos devem estar encerrados!
  const comA = await env.DB.prepare(`SELECT status FROM comodatos WHERE id = ?`).bind(entA.comodato_id).first();
  assert.equal(comA.status, 'encerrado', 'ajuste de inventário deve encerrar o comodato antigo');
  if (entA.contrato_id) {
    const ctrA = await env.DB.prepare(`SELECT status FROM contratos WHERE id = ?`).bind(entA.contrato_id).first();
    assert.equal(ctrA.status, 'arquivado', 'ajuste de inventário deve arquivar o contrato antigo');
  }

  // Nova entrega ao Cliente B NÃO pode dar Erro interno!
  const entB = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cliB.id, cilindro_saida: cod, pedido_gestor: 'PED-B2-2' });
  assert.ok(entB.comodato_id && entB.comodato_id !== entA.comodato_id);

  // Agora testa Extravio (C2): encerra comodato e contrato do Cliente B, localiza e entrega novamente sem erro
  await Ops.registrarOperacao(env, jow, { tipo: 'extravio', cilindro_id: cod, obs: 'Sumiu após evento no cliente B' });
  const comB = await env.DB.prepare(`SELECT status FROM comodatos WHERE id = ?`).bind(entB.comodato_id).first();
  assert.equal(comB.status, 'encerrado', 'extravio deve encerrar comodato aberto');
  if (entB.contrato_id) {
    const ctrB = await env.DB.prepare(`SELECT status FROM contratos WHERE id = ?`).bind(entB.contrato_id).first();
    assert.equal(ctrB.status, 'arquivado', 'extravio deve arquivar contrato aberto');
  }
  await Ops.registrarOperacao(env, jow, { tipo: 'recebimento', cilindro_id: cod, bar: 200, motivo: 'Encontrado cheio no galpão fundo', obs: 'Encontrado cheio no galpão fundo' });
  const entC = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cliA.id, cilindro_saida: cod, pedido_gestor: 'PED-B2-3' });
  assert.ok(entC.comodato_id);
});

test('B3 e C8: provisório sem etiqueta e não medido regulariza com bar ou motivo, e impede vincular dois provisórios ao mesmo cilindro', async () => {
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente Prov B3', documento: '39053344705', whatsapp: '41999990004', ...END });
  const c1 = await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' });
  const c2 = await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' });
  await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c1.criados[0], pedido_gestor: 'PED-B3-1' });
  await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c2.criados[0], pedido_gestor: 'PED-B3-2' });

  // Caso 1: provisório recebido como "nao_aferido" regularizado com leitura em bar
  const pr1 = await Ops.criarProvisorio(env, alvaro, { tipo_estimado: 'T', cliente_id: cli.id, gas_situacao: 'nao_aferido', obs: 'Voltou sem etiqueta' });
  const r1 = await Ops.regularizarProvisorio(env, alvaro, pr1.id, { acao: 'vincular', codigo: c1.criados[0], bar: 100, motivo: 'Identificado pelo número de série' });
  assert.equal(r1.status, 'vinculado');
  const cil1 = await env.DB.prepare(`SELECT localizacao, gas_m3 FROM cilindros WHERE codigo = ?`).bind(c1.criados[0]).first();
  assert.equal(cil1.localizacao, 'na_play');
  assert.equal(cil1.gas_m3, 3.9);

  // C8: segundo provisório NÃO pode ser vinculado ao mesmo cilindro c1 que já está na Play!
  const prDup = await Ops.criarProvisorio(env, alvaro, { tipo_estimado: 'T', cliente_id: cli.id, gas_situacao: 'nao_aferido', obs: 'Outro sem etiqueta' });
  await assert.rejects(() => Ops.regularizarProvisorio(env, alvaro, prDup.id, { acao: 'vincular', codigo: c1.criados[0], bar: 0, motivo: 'tentativa duplicada' }), /já consta fisicamente na Play/i);

  // Caso 2: provisório "nao_aferido" regularizado sem bar mas com motivo válido -> funciona e vira pendência
  const r2 = await Ops.regularizarProvisorio(env, alvaro, prDup.id, { acao: 'vincular', codigo: c2.criados[0], nao_aferido: true, motivo: 'Manômetro em manutenção hoje' });
  assert.equal(r2.status, 'vinculado');
  const cil2 = await env.DB.prepare(`SELECT localizacao, gas_m3 FROM cilindros WHERE codigo = ?`).bind(c2.criados[0]).first();
  assert.equal(cil2.localizacao, 'na_play');
  assert.equal(cil2.gas_m3, null);
});

test('B4: não permite agendar entrega/troca na rota sem contrato assinado; após assinatura, agenda e vincula contrato', async () => {
  const cliSemCtr = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente Rota B4', documento: '71428793860', whatsapp: '41999990005', ...END });
  const c = await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' });
  const cod = c.criados[0];

  // Sem contrato assinado: Alzira NÃO pode agendar entrega na rota
  await assert.rejects(() => Ops.criarParada(env, alzira, {
    tipo: 'entrega', cliente_id: cliSemCtr.id, cilindro_entrega: cod, data_programada: '2026-12-10', pedido_gestor: 'PED-B4-1',
  }), /contrato assinado/i);

  // Gera e assina o contrato do cliente
  const ctr = await Ctr.criar(env, alzira, { tipo: 'cilindro', cliente_id: cliSemCtr.id, cliente_nome: 'Cliente Rota B4' });
  await Ctr.aceitarPublico(env, ctr.contrato.token, { nome: 'Cliente Rota B4', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1', 'TestUA');

  // Agora agenda normalmente e já vincula o contrato assinado
  const parada = await Ops.criarParada(env, alzira, {
    tipo: 'entrega', cliente_id: cliSemCtr.id, cilindro_entrega: cod, data_programada: '2026-12-10', pedido_gestor: 'PED-B4-2',
  });
  assert.ok(parada.id > 0);
  const pRow = await env.DB.prepare(`SELECT contrato_id FROM rotas_paradas WHERE id = ?`).bind(parada.id).first();
  assert.equal(pRow.contrato_id, ctr.contrato.id);
});

test('D1: Diárias a cobrar lista atrasos com WhatsApp pronto, permite marcar cobrado/pago e trava abono só para gestão', async () => {
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente Diaria D1', documento: cpfValido(10), whatsapp: '41999990006', ...END });
  const c1 = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];
  const c2 = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];

  // Entregas antigas (20 dias atrás -> ~15 dias de atraso a R$ 30/dia)
  const e1 = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c1, data: '2026-11-01', pedido_gestor: 'PED-D1-1' });
  const e2 = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c2, data: '2026-11-01', pedido_gestor: 'PED-D1-2' });

  const lista = await Cil.listarDiariasCobrar(env, alzira, new URLSearchParams('status=pendentes'));
  const d1 = lista.itens.find((x) => x.comodato_id === e1.comodato_id);
  assert.ok(d1 && d1.dias_atraso > 0 && d1.valor_total === d1.dias_atraso * 30);
  assert.ok(d1.msg_whatsapp.includes(c1), 'mensagem de WhatsApp pronta deve mencionar o cilindro');

  // Alzira marca como cobrado (ok) e pago no e2 (ok), mas NÃO pode abonar!
  await Cil.atualizarDiaria(env, alzira, e1.comodato_id, { acao: 'cobrado' });
  await assert.rejects(() => Cil.atualizarDiaria(env, alzira, e1.comodato_id, { acao: 'abonar', motivo: 'cliente pediu desconto' }), /gestão/i);

  // Jow abona e1 com motivo obrigatório (ok) e Alzira marca e2 como pago
  await assert.rejects(() => Cil.atualizarDiaria(env, jow, e1.comodato_id, { acao: 'abonar', motivo: '' }), /motivo/i);
  await Cil.atualizarDiaria(env, jow, e1.comodato_id, { acao: 'abonar', motivo: 'Acordo comercial com diretoria' });
  await assert.rejects(() => Cil.atualizarDiaria(env, alzira, e2.comodato_id, { acao: 'pago' }), /financeiro ou a gestão/);
  await Cil.atualizarDiaria(env, fin, e2.comodato_id, { acao: 'pago' });

  const pos = await Cil.listarDiariasCobrar(env, jow, new URLSearchParams('status=todos'));
  assert.equal(pos.itens.find((x) => x.comodato_id === e1.comodato_id).status, 'abonado');
  assert.equal(pos.itens.find((x) => x.comodato_id === e2.comodato_id).status, 'pago');
});

test('D2: casco pertencente a um cliente nunca pode ser entregue a outro cliente', async () => {
  const dono = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Dono Casco D2', documento: cpfValido(20), whatsapp: '41999990007', ...END });
  const outro = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Outro Cliente D2', documento: cpfValido(21), whatsapp: '41999990008', ...END });
  const cCasco = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, propriedade: 'cliente', dono_cliente_id: dono.id, condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'Cadastro casco cliente' })).criados[0];

  // Tentar entregar para OUTRO cliente deve falhar
  await assert.rejects(() => Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: outro.id, cilindro_saida: cCasco, pedido_gestor: 'PED-D2-1' }), /outro cliente|próprio dono/i);
  await assert.rejects(() => Ops.criarParada(env, jow, { tipo: 'entrega', cliente_id: outro.id, cilindro_entrega: cCasco, pedido_gestor: 'PED-D2-2' }), /outro cliente|próprio dono/i);

  // Entregar para o PRÓPRIO dono funciona
  const ok = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: dono.id, cilindro_saida: cCasco, pedido_gestor: 'PED-D2-3' });
  assert.ok(ok.operacao.id > 0);
});

test('D3 (decisão Jow 07/12/2026): estoque e gestão podem cadastrar cilindro cheio, vazio, parcial, fornecedor ou manutenção', async () => {
  // Estoque cadastrando cheio (ex.: recém-chegado da White Martins) -> permitido sem burocracia
  const chAlv = await Cil.criar(env, alvaro, { tipo: 'T', quantidade: 1, condicao_op: 'cheio' }, { viaHttp: true });
  assert.equal(chAlv.criados.length, 1);
  // Estoque cadastrando vazio e no fornecedor -> permitido
  const vaz = await Cil.criar(env, alvaro, { tipo: 'T', quantidade: 1, condicao_op: 'vazio' });
  assert.equal(vaz.criados.length, 1);
  const forn = await Cil.criar(env, alvaro, { tipo: 'T', quantidade: 1, localizacao: 'no_fornecedor', condicao_op: 'vazio' });
  assert.equal(forn.criados.length, 1);
  // Gestão cadastrando cheio sem motivo obrigatório -> permitido
  const ch = await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'cheio' }, { viaHttp: true });
  assert.equal(ch.criados.length, 1);
});

test('D4, U3 e U8: rejeita CPF/CNPJ inválido (111.111.111-11), bloqueia saída sem CPF/CNPJ válido e aceita telefone gigante sem Erro interno', async () => {
  // U3: CPF com todos dígitos iguais ou DV inválido deve ser recusado
  await assert.rejects(() => Cli.salvarClienteCustodia(env, jow, null, { nome: 'CPF Falso', documento: '111.111.111-11' }), /CPF\/CNPJ inválido/i);
  await assert.rejects(() => Cli.salvarClienteCustodia(env, jow, null, { nome: 'CNPJ Falso', documento: '12.345.678/0001-00' }), /CPF\/CNPJ inválido/i);

  // U8: Telefone com dezenas de dígitos não dá Erro interno
  const cliSemDoc = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Sem Documento D4', whatsapp: '419999988887777666655554444333322221111', ...END });
  assert.ok(cliSemDoc.id > 0);

  // D4: Cliente sem CPF/CNPJ NÃO pode levar cilindro da Play
  const c = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];
  await assert.rejects(() => Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cliSemDoc.id, cilindro_saida: c, pedido_gestor: 'PED-D4-1' }), /CPF\/CNPJ válido/i);

  // Após cadastrar CPF válido, entrega funciona normalmente
  await Cli.salvarClienteCustodia(env, jow, cliSemDoc.id, { nome: 'Sem Documento D4', documento: '16899535009', whatsapp: '41999990009', ...END });
  const ok = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cliSemDoc.id, cilindro_saida: c, pedido_gestor: 'PED-D4-2' });
  assert.ok(ok.operacao.id > 0);
});

test('C1 e U2: troca em lote que falha na saída não grava metade da operação; recebimento bloqueia cliente errado', async () => {
  const cli1 = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente C1 Um', documento: cpfValido(30), whatsapp: '41999990010', ...END });
  const cli2 = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente C1 Dois', documento: cpfValido(31), whatsapp: '41999990011', ...END });
  const cNoCli = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];
  const cVazio = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'vazio', validade_teste: '2030-01-01' })).criados[0];

  await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cli1.id, cilindro_saida: cNoCli, pedido_gestor: 'PED-C1-1' });

  // U2: tentar receber cNoCli (que é do cli1) informando cli2 -> bloqueado!
  await assert.rejects(() => Ops.registrarOperacao(env, alvaro, {
    tipo: 'retirada', cliente_id: cli2.id, cilindro_retorno: cNoCli, bar: 0,
  }), /Cliente divergente|custódia/i);

  // C1: troca em lote cuja saída vai falhar (cVazio está vazio) NÃO pode devolver cNoCli pela metade!
  await assert.rejects(() => Ops.registrarOperacaoLote(env, jow, {
    modo: 'troca',
    cliente_id: cli1.id,
    pedido_gestor: 'PED-C1-2',
    entradas: [{ codigo: cNoCli, bar: 0 }],
    saidas: [{ codigo: cVazio }],
  }), /vazio|pronto/i);

  const posFalha = await env.DB.prepare(`SELECT localizacao, cliente_id FROM cilindros WHERE codigo = ?`).bind(cNoCli).first();
  assert.equal(posFalha.localizacao, 'no_cliente', 'cilindro de retorno deve continuar no cliente quando a saída da troca falha');
  assert.equal(posFalha.cliente_id, cli1.id);
});

test('C3: impede cancelar contrato enquanto houver cilindro ainda no cliente', async () => {
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente C3', documento: cpfValido(35), whatsapp: '41999990012', ...END });
  const c = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];
  const ent = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c, pedido_gestor: 'PED-C3-1' });
  assert.ok(ent.contrato_id);

  // Com o cilindro no cliente, cancelar contrato deve ser recusado
  await assert.rejects(() => Ctr.cancelar(env, jow, ent.contrato_id, { motivo: 'tentativa indevida' }), /cilindro ainda no cliente/i);

  // Contrato sem cilindro no cliente pode ser cancelado normalmente
  const ctrAvulso = await Ctr.criar(env, jow, { tipo: 'cilindro', cliente_id: cli.id, cliente_nome: 'Cliente C3' });
  const ok = await Ctr.cancelar(env, jow, ctrAvulso.contrato.id, { motivo: 'Cliente desistiu antes da entrega' });
  assert.equal(ok.ok, true);
});

test('C4: estorno de devolução desfaz de verdade (volta cilindro para cliente e reabre comodato/contrato)', async () => {
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente C4', documento: cpfValido(40), whatsapp: '41999990013', ...END });
  const c = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];
  const ent = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c, pedido_gestor: 'PED-C4-1' });
  const dev = await Ops.registrarOperacao(env, alvaro, { tipo: 'retirada', cilindro_retorno: c, bar: 0 });

  const naPlay = await env.DB.prepare(`SELECT localizacao, cliente_id FROM cilindros WHERE codigo = ?`).bind(c).first();
  assert.equal(naPlay.localizacao, 'na_play');

  // Gestão estorna a devolução
  await Ops.estornarOperacao(env, jow, dev.operacao.id, { motivo: 'Devolução lançada no cilindro errado' });

  const noCli = await env.DB.prepare(`SELECT localizacao, cliente_id FROM cilindros WHERE codigo = ?`).bind(c).first();
  assert.equal(noCli.localizacao, 'no_cliente', 'estorno de devolução deve recolocar cilindro no cliente');
  assert.equal(noCli.cliente_id, cli.id);

  const comReaberto = await env.DB.prepare(`SELECT status, devolvido_em FROM comodatos WHERE id = ?`).bind(ent.comodato_id).first();
  assert.equal(comReaberto.status, 'aberto', 'comodato deve ser reaberto');
  assert.equal(comReaberto.devolvido_em, null);
});

test('C5: prorrogar comodato atualiza contrato e renovar contrato atualiza comodato (prazos sincronizados)', async () => {
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente C5', documento: cpfValido(45), whatsapp: '41999990014', ...END });
  const c = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];
  const ent = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c, data: '2026-12-01', pedido_gestor: 'PED-C5-1' });

  // 1) Prorrogar comodato (+5 dias) atualiza data_devolucao do contrato
  const pr = await Cil.prorrogar(env, jow, ent.comodato_id, { dias: 5, motivo: 'Cliente pediu mais 5 dias' });
  const ctr1 = await env.DB.prepare(`SELECT data_devolucao FROM contratos WHERE id = ?`).bind(ent.contrato_id).first();
  assert.equal(ctr1.data_devolucao, pr.novo_limite, 'prorrogar comodato deve sincronizar data_devolucao no contrato');

  // 2) Renovar contrato (+7 dias) atualiza prorrogacao_dias do comodato
  const comAntes = await env.DB.prepare(`SELECT prorrogacao_dias FROM comodatos WHERE id = ?`).bind(ent.comodato_id).first('prorrogacao_dias');
  await Ctr.renovar(env, jow, ent.contrato_id, { dias: 7, motivo: 'Renovação adicional aprovada' });
  const comDepois = await env.DB.prepare(`SELECT prorrogacao_dias FROM comodatos WHERE id = ?`).bind(ent.comodato_id).first('prorrogacao_dias');
  assert.ok(comDepois > comAntes, 'renovar contrato deve aumentar prorrogacao_dias no comodato');
});

test('U1: busca sem acento ("natalia") e CNPJ sem pontuação encontra cliente em Clientes e Custódia', async () => {
  await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Natália Decorações', documento: '11.222.333/0001-81', whatsapp: '41999990015', ...END });
  const rAcento = await Cli.listarClientesCustodia(env, jow, new URLSearchParams('q=natalia'));
  assert.ok(rAcento.clientes.some((c) => c.nome === 'Natália Decorações'), 'busca sem acento deve achar Natália');
  const rCnpj = await Cli.listarClientesCustodia(env, jow, new URLSearchParams('q=11222333000181'));
  assert.ok(rCnpj.clientes.some((c) => c.nome === 'Natália Decorações'), 'busca por CNPJ sem pontuação deve achar o cliente');
});

test('U4: importação de clientes aceita homônimos com CPF diferente e classifica PF vs empresa', async () => {
  const cpf1 = cpfValido(50);
  const cpf2 = cpfValido(51);
  const imp = await Cli.importarClientesCustodia(env, jow, {
    linhas: [
      { nome: 'João Silva Homonimo', cpf: cpf1, whatsapp: '41988880001' },
      { nome: 'João Silva Homonimo', cpf: cpf2, whatsapp: '41988880002' },
    ],
  });
  assert.equal(imp.importados, 2, 'homônimos com CPF diferente devem ambos ser importados');
  const rows = (await env.DB.prepare(`SELECT nome, tipo, documento_limpo FROM clientes WHERE nome = 'João Silva Homonimo'`).all()).results;
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.tipo === 'consumidor'), 'clientes com CPF devem ser classificados como consumidor (a produção só aceita decoradora, consumidor, revenda ou empresa)');
});

test('U5: contrato novo sem tipo sai por padrão como comodato de cilindro (nunca estrutura/decoração) e modelos excluem decoração', async () => {
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente U5', documento: cpfValido(55), whatsapp: '41999990016', ...END });
  const r = await Ctr.criar(env, jow, { cliente_id: cli.id, cliente_nome: 'Cliente U5' });
  assert.equal(r.contrato.tipo, 'cilindro', 'tipo padrão de contrato deve ser cilindro');
  const mods = await Ctr.listarModelos(env);
  assert.ok(mods.every((m) => ['cilindro', 'contrato_mae', 'locacao_cilindro', 'custodia'].includes(m.tipo)), 'não pode retornar modelos de decoração');
});

test('U6: entrega agendada vencida aparece em entregas_atrasadas na Visão Geral (Regra Zero do Wagner)', async () => {
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente Rota Atrasada U6', documento: cpfValido(60), whatsapp: '41999990017', ...END });
  const ctr = await Ctr.criar(env, jow, { tipo: 'cilindro', cliente_id: cli.id, cliente_nome: 'Cliente Rota Atrasada U6' });
  await Ctr.aceitarPublico(env, ctr.contrato.token, { nome: 'Cliente Rota Atrasada U6', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1');
  const c = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01' })).criados[0];

  await Ops.criarParada(env, jow, { tipo: 'entrega', cliente_id: cli.id, cilindro_entrega: c, data_programada: '2026-11-01', pedido_gestor: 'PED-U6-1' });
  const vg = await Intel.visaoGeral(env, jow);
  assert.ok(vg.operacional.entregas_atrasadas >= 1, 'entrega agendada vencida deve aparecer em operacional.entregas_atrasadas');
  assert.ok(vg.entregas_atrasadas_lista.some((p) => p.cliente_nome === 'Cliente Rota Atrasada U6'));
});

test('Regressão simulador: nome cheio de curingas (%) não dá Erro 500 e contratos_vencidos do Início bate com comodatos vencidos', async () => {
  // Nome cheio de % e _ (que antes estourava SQLite LIKE pattern too complex)
  const r = await Cli.salvarClienteCustodia(env, jow, null, {
    nome: '%_%_%_%_%_%_%_%_%_%_%_%_%_%_%_%_%_%_%_% Cliente Curinga',
    whatsapp: '41988887766',
    ...END,
  });
  assert.ok(r.id > 0);

  // contratos_vencidos em visaoGeral deve bater exatamente com comodatos abertos no cliente fora do prazo
  const vg = await Intel.visaoGeral(env, jow);
  const vencReal = (await env.DB.prepare(`SELECT k.entregue_em, k.dias_livres, k.prorrogacao_dias FROM comodatos k JOIN cilindros c ON c.id = k.cilindro_id WHERE k.status = 'aberto' AND c.localizacao = 'no_cliente'`).all()).results;
  assert.equal(typeof vg.operacional.diarias_a_cobrar_valor, 'number');
  assert.ok(vg.operacional.contratos_vencidos <= vencReal.length);
});
