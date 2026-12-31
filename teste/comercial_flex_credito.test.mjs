// FLEX, comissão, crédito, tabela especial, prazo por cilindro no pedido e reajuste em massa (30/12/2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepararEquipe, ENDERECO } from './_ambiente.mjs';
import * as Cli from '../src/clientes_custodia.js';
import * as Vnd from '../src/vendas.js';
import * as Com from '../src/comercial.js';
import * as Prd from '../src/produtos.js';
import { hojeBR, somarDias } from '../src/regras.js';

const FOIL = '131445';
let n = 0;
async function base() {
  const U = await prepararEquipe(), { env, jow } = U;
  await env.DB.prepare(`UPDATE cilindro_tipos SET preco_final = round(m3 * 400, 2), preco_especial = round(m3 * 350, 2)`).run();
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Decoradora Ana', documento: '111.444.777-35', whatsapp: '41999990002', tipo: 'decoradora', ...ENDERECO });
  // Produto de R$ 100 com custo 40: os números ficam iguais aos exemplos da política.
  await env.DB.prepare(`INSERT OR REPLACE INTO gestor_itens (codigo, nome, unidade, custo, preco, saldo, marca) VALUES ('T100','BALÃO METALIZADO TESTE','UNI',40,100,10,'CTI'),('T101','VELA TESTE','UNI',50,60,5,'X'),('T102','FITA TESTE','UNI',1,0,5,'X')`).run();
  await Com.salvarRegras(env, jow, { flex: { simulacao: false } });
  const vender = (u, itens, x = {}) => Vnd.criarVenda(env, u, { cliente_id: cli.id, chave_idempotencia: `f-${++n}`, itens, ...x });
  const p = (x = {}) => ({ tipo: 'produto', referencia: 'T100', quantidade: 1, ...x });
  const saldo = async (u) => (await Com.saldoFlex(env, u.id));
  const semEspera = async () => { await Com.salvarRegras(env, jow, { flex: { credito_apos_pagamento: false } }); };
  return { ...U, cli, vender, p, saldo, semEspera };
}

test('simulação registra o extrato sem barrar; comissão progressiva não salta', async () => {
  const { env, jow, karen, vender, p, saldo } = await base();
  await env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('desconto_livre_pct', '10')`).run();
  await Com.salvarRegras(env, jow, { flex: { simulacao: true } });
  assert.equal((await vender(karen, [p({ desconto_pct: 10 })])).status_comercial, 'confirmado');
  assert.equal((await saldo(karen)).saldo, -5);
  assert.equal((await vender(karen, [p({ desconto_pct: 12 })])).status_comercial, 'rascunho', 'a alçada de sempre continua valendo');
  const fx = Com.REGRAS_PADRAO.comissao.faixas;
  assert.equal(Com.calcularComissao(83500, fx).valor, 1252.5);
  assert.equal(Com.calcularComissao(79999, fx, true).valor, 474.99); assert.equal(Com.calcularComissao(80001, fx, true).valor, 475.02);
});

test('três preços: 105, 100, 98, 95, 92 e 90 geram +10, +5, +3, 0, -3 e -5', async () => {
  const { env, jow, karen, vender, p, saldo } = await base();
  await Com.salvarRegras(env, jow, { flex: { credito_apos_pagamento: false } });
  const r = Com.precosFlex(100, 40, 'metalizado', (await Com.regrasComerciais(env)).flex);
  assert.deepEqual([r.tabela, r.referencia, r.minimo], [100, 95, 90]);
  const esperado = [[{ acrescimo_pct: 5 }, 10], [{}, 15], [{ desconto_pct: 2 }, 18], [{ desconto_pct: 5 }, 18], [{ desconto_pct: 8 }, 15], [{ desconto_pct: 10 }, 10]];
  for (const [x, s] of esperado) { const v = await vender(karen, [p(x)]); assert.equal(v.status_comercial, 'confirmado'); assert.equal((await saldo(karen)).saldo, s); }
});

test('começa em zero: desconto além da referência sem saldo vai para a gestão, que pode deixar negativo', async () => {
  const { env, jow, karen, vender, p, saldo } = await base();
  const v = await vender(karen, [p({ desconto_pct: 10 })]);
  assert.equal(v.status_comercial, 'rascunho');
  assert.equal(v.total, 100, 'o desconto só vale depois de aprovado');
  assert.match(v.aprovacoes[0].motivo, /FLEX insuficiente/);
  await Vnd.decidirAprovacao(env, jow, v.aprovacoes[0].id, { decisao: 'aprovar' });
  const d = await Vnd.detalheVenda(env, karen, v.id);
  assert.equal(d.status_comercial, 'confirmado'); assert.equal(d.total, 90);
  assert.equal((await saldo(karen)).saldo, -5, 'a carteira é de quem vendeu, não de quem aprovou');
  assert.equal((await saldo(jow)).saldo, 0);
});

test('preço mínimo não é ultrapassado nem com saldo; no mesmo pedido um item compensa o outro', async () => {
  const { env, jow, karen, vender, p, saldo, semEspera } = await base(); await semEspera();
  await Com.ajusteManualFlex(env, jow, { vendedor_id: karen.id, valor: 500, motivo: 'Saldo de teste' });
  const v = await vender(karen, [p({ desconto_pct: 11 })]);
  assert.equal(v.status_comercial, 'rascunho'); assert.match(v.aprovacoes[0].motivo, /preço mínimo/);
  await Com.ajusteManualFlex(env, jow, { vendedor_id: karen.id, valor: -500, motivo: 'Tira o saldo' });
  const w = await vender(karen, [p({ acrescimo_pct: 5 }), p({ desconto_pct: 10 })]);
  assert.equal(w.status_comercial, 'confirmado'); assert.equal((await saldo(karen)).saldo, 5);
  await assert.rejects(vender(karen, [p({ acrescimo_pct: 30 })]), /até 10%/);
});

test('margem mínima levanta o piso; o preço mínimo nunca fica acima da tabela', () => {
  const f = Com.REGRAS_PADRAO.flex;
  assert.equal(Com.precosFlex(100, 76, 'metalizado', f).minimo, 95);
  assert.equal(Com.precosFlex(100, 95, 'metalizado', f).minimo, 100);
  assert.equal(Com.precosFlex(100, 10, 'frete', f).minimo, 100);
});

test('crédito espera o pagamento, volta no estorno e some no cancelamento; débito volta', async () => {
  const { env, jow, karen, vender, p, saldo } = await base();
  const v = await vender(karen, [p()], { pagamentos: [{ forma: 'pix', valor: 100 }] });
  assert.deepEqual([(await saldo(karen)).saldo, (await saldo(karen)).pendente], [0, 5]);
  await Vnd.confirmarPagamento(env, jow, v.pagamentos[0].id, {});
  assert.equal((await saldo(karen)).saldo, 5);
  const w = await vender(karen, [p({ desconto_pct: 8 })]);
  assert.equal((await saldo(karen)).saldo, 2);
  await Vnd.cancelarVenda(env, karen, w.id, { motivo: 'Cliente desistiu' });
  assert.equal((await saldo(karen)).saldo, 5);
  await Vnd.confirmarPagamento(env, jow, v.pagamentos[0].id, { acao: 'estornar', motivo: 'PIX devolvido' });
  assert.equal((await saldo(karen)).saldo, 0);
});

test('validade de 90 dias com consumo do crédito mais antigo', () => {
  const m = (id, data, valor, expira_em = null) => ({ id, data, valor, expira_em, status: 'liberado' });
  const movs = [m(1, '2026-01-01', 100, '2026-04-01'), m(2, '2026-03-01', 50, '2026-05-30'), m(3, '2026-03-10', -80)];
  assert.equal(Com.calcularFlex(movs, '2026-03-20').saldo, 70);
  assert.equal(Com.calcularFlex(movs, '2026-04-02').saldo, 50, 'só os 20 não usados do primeiro venceram');
  assert.equal(Com.calcularFlex(movs, '2026-04-02').vencido, 20);
  assert.equal(Com.calcularFlex(movs, '2026-06-01').saldo, 0);
});

test('comissão por faixa e próxima meta', async () => {
  const fx = Com.REGRAS_PADRAO.comissao.faixas;
  assert.equal(Com.calcularComissao(40000, fx).valor, 200, 'abaixo de 50 mil também é 0,5%');
  assert.equal(Com.calcularComissao(50000, fx).valor, 250);
  assert.equal(Com.calcularComissao(100000, fx).valor, 2000);
  assert.deepEqual(Com.calcularComissao(76000, fx).proxima, { de: 80000, pct: 1.5, falta: 4000 });
  const { env, karen, dani, jow } = await base();
  assert.equal((await Com.carteiraComercial(env, karen)).itens.length, 1, 'vendedora vê só a dela');
  await assert.rejects(Com.extratoFlex(env, karen, dani.id), /individual/);
  await assert.rejects(Com.salvarRegras(env, karen, { comissao: { faixas: fx } }), /gestão/);
  await assert.rejects(Com.salvarRegras(env, jow, { comissao: { faixas: [{ de: 10, pct: 2 }, { de: 20, pct: 1 }] } }), /subir/);
});

test('crédito: novo paga à vista; 3 compras pagas liberam 14 dias; atraso bloqueia; gestão pode liberar', async () => {
  const { env, jow, karen, cli, vender, p } = await base(), hoje = hojeBR();
  const bol = (dias, valor = 100) => ({ pagamentos: [{ forma: 'boleto', valor, vencimento: somarDias(hoje, dias) }] });
  const v = await vender(karen, [p()], bol(7));
  assert.equal(v.aguardando_aprovacao, true); assert.equal(v.status_comercial, 'rascunho');
  await Vnd.decidirAprovacao(env, jow, v.aprovacoes.at(-1).id, { decisao: 'recusar', obs: 'Primeira compra' });
  await Vnd.trocarPagamento(env, karen, v.pagamentos[0].id, { forma: 'pix' });
  assert.equal((await Vnd.confirmarVenda(env, karen, v.id)).status_comercial, 'confirmado', 'recusado o boleto, o pedido segue no PIX');
  await Vnd.confirmarPagamento(env, jow, v.pagamentos[0].id, {});
  for (let i = 0; i < 2; i++) { const x = await vender(karen, [p()], { pagamentos: [{ forma: 'pix', valor: 100 }] }); await Vnd.confirmarPagamento(env, jow, x.pagamentos[0].id, {}); }
  const c = await Com.avaliarCredito(env, cli.id);
  assert.deepEqual([c.nivel, c.dias, c.limite, c.disponivel], ['recorrente', 14, 300, 300]);
  assert.equal((await vender(karen, [p()], bol(14))).status_comercial, 'confirmado');
  assert.match((await vender(karen, [p()], bol(20))).aprovacoes[0].motivo, /Prazo de 20 dias/);
  assert.match((await vender(karen, [p({ quantidade: 3 })], bol(10, 300))).aprovacoes[0].motivo, /disponível/);
  await env.DB.prepare(`UPDATE venda_pagamentos SET vencimento = ? WHERE forma = 'boleto' AND status = 'previsto'`).bind(somarDias(hoje, -1)).run();
  const b = await Com.avaliarCredito(env, cli.id);
  assert.equal(b.bloqueado, true); assert.equal(b.disponivel, 0);
  assert.equal((await Com.definirCredito(env, jow, cli.id, { limite: 5000, dias: 28 })).nivel, 'aprovado');
  await assert.rejects(Com.definirCredito(env, karen, cli.id, { limite: 1, dias: 1 }), /gestão/);
});

test('tabela especial: exige comprovação, gestão aprova, vence sem compra em 90 dias', async () => {
  const { env, jow, karen, cli } = await base();
  await assert.rejects(Com.pedirTabelaEspecial(env, karen, cli.id, { provas: [{ tipo: 'fachada', ref: 'foto no WhatsApp' }] }), /duas/);
  await assert.rejects(Com.pedirTabelaEspecial(env, karen, cli.id, { provas: [{ tipo: 'cnpj_ramo', ref: 'loja de festas' }] }), /não tem CNPJ/);
  const { id } = await Com.pedirTabelaEspecial(env, karen, cli.id, { provas: [{ tipo: 'fachada', ref: 'foto recebida' }, { tipo: 'rede', ref: '@anafestas' }] });
  await assert.rejects(Vnd.decidirAprovacao(env, karen, id, { decisao: 'aprovar' }), /gestão/);
  await Vnd.decidirAprovacao(env, jow, id, { decisao: 'aprovar' });
  assert.equal((await Vnd.resumoClienteVenda(env, karen, cli.id)).cliente.tabela, 'especial');
  await Com.salvarRegras(env, jow, { flex: { categorias: { metalizado: { especial: 10 } } } });
  const c = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(cli.id).first();
  assert.equal((await Vnd.precificar(env, karen, c, [{ tipo: 'produto', referencia: 'T100', quantidade: 1 }])).total, 90);
  await env.DB.prepare(`UPDATE clientes SET tabela_aprovada_em = ? WHERE id = ?`).bind(somarDias(hojeBR(), -91), cli.id).run();
  assert.equal((await Vnd.resumoClienteVenda(env, karen, cli.id)).cliente.tabela, 'final');
});

test('mesmo pedido: troca livre + 2 cilindros por 30 dias', async () => {
  const { env, jow, karen, cli, vender } = await base();
  const itens = [{ tipo: 'gas', capacidade: 'G', modalidade_gas: 'troca_livre', quantidade: 1 }, { tipo: 'gas', capacidade: 'T', modalidade_gas: 'comodato', prazo: 'longo', quantidade: 2 }];
  await assert.rejects(vender(karen, itens), /troca livre ainda não foi liberada/);
  const v = await vender(jow, itens);
  assert.deepEqual(v.itens.map((i) => i.prazo_comodato), [null, 'longo']);
  assert.equal(v.status_comercial, 'confirmado');
  const outro = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Pessoa Física', documento: '529.982.247-25', whatsapp: '41999990009', ...ENDERECO });
  await assert.rejects(Vnd.criarVenda(env, karen, { cliente_id: outro.id, chave_idempotencia: 'cf', itens: [itens[1]] }), /30 dias/);
});

test('busca única e reajuste em massa com prévia, registro e volta', async () => {
  const { env, jow, karen } = await base();
  const q = (s) => new URLSearchParams(s);
  const r = await Prd.buscarProdutos(env, karen, q('q=teste metalizado'));
  assert.equal(r.itens[0].codigo, 'T100'); assert.equal(r.itens[0].saldo, 10); assert.equal(r.itens[0].custo, undefined);
  const b = { filtro: { q: 'teste' }, ajuste: { tipo: 'pct', valor: 10 }, motivo: 'Fornecedor subiu' };
  await assert.rejects(Prd.previaReajuste(env, karen, b), /gestão/);
  const p = await Prd.previaReajuste(env, jow, b);
  assert.equal(p.quantidade, 2); assert.equal(p.fora.sem_preco, 1);
  await assert.rejects(Prd.aplicarReajuste(env, jow, { ...b, quantidade_conferida: 9 }), /prévia/);
  const a = await Prd.aplicarReajuste(env, jow, { ...b, quantidade_conferida: 2 });
  const preco = (c) => env.DB.prepare(`SELECT preco FROM gestor_itens WHERE codigo = ?`).bind(c).first('preco');
  assert.equal(await preco('T100'), 110);
  await env.DB.prepare(`UPDATE gestor_itens SET preco = 70 WHERE codigo = 'T101'`).run();
  assert.deepEqual(await Prd.desfazerReajuste(env, jow, a.id), { ok: true, voltaram: 1, mantidos: 1 });
  assert.equal(await preco('T100'), 100); assert.equal(await preco('T101'), 70);
  const m = await Prd.previaReajuste(env, jow, { filtro: { q: 'vela teste' }, ajuste: { tipo: 'margem', valor: 50, arredondar: '90' } });
  assert.equal(m.itens[0].depois, 100.9);
});

test('dois preços por produto: cliente especial paga o especial e o reajuste muda os dois', async () => {
  const { env, jow, karen, cli } = await base();
  await env.DB.prepare(`UPDATE gestor_itens SET preco_especial = 80 WHERE codigo = 'T100'`).run();
  await Com.salvarRegras(env, jow, { flex: { categorias: { metalizado: { especial: 10 } } } });
  const preco = async (tabela, ref = 'T100') => (await Vnd.precificar(env, karen, { ...(await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(cli.id).first()), tabela }, [{ tipo: 'produto', referencia: ref, quantidade: 1 }])).itens[0].preco_tabela_unit;
  assert.deepEqual([await preco('final'), await preco('especial'), await preco('especial', 'T101')], [100, 80, 60], 'preço próprio vence o percentual da categoria');
  const b = { filtro: { q: 'metalizado teste' }, ajuste: { tipo: 'pct', valor: 10 }, motivo: 'Fornecedor subiu' };
  const p = await Prd.previaReajuste(env, jow, b); assert.deepEqual([p.quantidade, p.produtos], [2, 1]);
  const a = await Prd.aplicarReajuste(env, jow, { ...b, quantidade_conferida: 2 });
  assert.deepEqual([await preco('final'), await preco('especial')], [110, 88]);
  assert.equal((await Prd.previaReajuste(env, jow, { ...b, ajuste: { tipo: 'pct', valor: 5, tabela: 'especial' } })).itens[0].tabela, 'especial');
  await Prd.desfazerReajuste(env, jow, a.id);
  assert.deepEqual([await preco('final'), await preco('especial')], [100, 80]);
});

test('indicadores: base ativa, compra média, curva e mix', async () => {
  const { env, jow, vender, p } = await base();
  await vender(jow, [p({ quantidade: 3 }), { tipo: 'gas', capacidade: 'G', quantidade: 1 }]);
  const i = await Com.indicadores(env, jow);
  assert.equal(i.base_ativa, 1); assert.equal(i.positivados_mes, 1); assert.equal(i.clientes[0].classe, 'A');
  assert.equal(i.mix.length, 2); assert.equal(i.compra_media_mensal, 700, 'quem começou neste mês não tem a média dividida por três');
});

test('quem já compra na tabela especial não soma desconto extra no látex e no bubble', async () => {
  const f = Com.REGRAS_PADRAO.flex;
  for (const c of ['latex', 'bubble']) { assert.equal(Com.precosFlex(85, 40, c, f, true).minimo, 85); assert.equal(Com.precosFlex(100, 40, c, f).minimo, 90); }
  assert.equal(Com.precosFlex(85, 40, 'metalizado', f, true).minimo, 76.5);
});
