// Um pedido só, da venda à entrega e ao recebimento: estoque, FLEX, crédito e comissão mudam juntos (30/12/2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepararEquipe, ENDERECO } from './_ambiente.mjs';
import * as Cli from '../src/clientes_custodia.js';
import * as Vnd from '../src/vendas.js';
import * as Est from '../src/estoque.js';
import * as Tar from '../src/tarefas.js';
import * as Com from '../src/comercial.js';
import * as Prd from '../src/produtos.js';

async function base() {
  const U = await prepararEquipe(), { env, jow } = U;
  await (await import('../src/catalogo.js')).garantirCatalogoPopulado(env);
  await env.DB.prepare(`INSERT OR REPLACE INTO gestor_itens (codigo, nome, unidade, custo, preco, saldo, minimo, marca) VALUES ('231211','LILÁS LATEX','PCT',20,40,3,1,'X'),('990001','VELA 5','UNI',3,8.5,12,0,'X'),('990002','FITA NEGATIVA','UNI',3,8.5,-4,0,'X'),('000007','GÁS HÉLIO 0,50','m3',82,283,1,0,'WM')`).run();
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Loja Festa', documento: '111.444.777-35', whatsapp: '41999990002', tipo: 'revenda', ...ENDERECO });
  return { ...U, cli };
}
const it = (env, sku) => env.DB.prepare(`SELECT * FROM estoque_itens WHERE sku = ?`).bind(sku).first();

test('carga do Gestor: converte pacote em unidade, ignora gás, não repete e não mexe em quem já tem movimento', async () => {
  const { env, jow, karen } = await base();
  await assert.rejects(Est.importarDoGestor(env, karen), /gestão/);
  const r = await Est.importarDoGestor(env, jow);
  assert.deepEqual([r.criados, r.saldos], [3, 2]);
  const l = await it(env, '231211'); assert.deepEqual([l.saldo_unidades, l.qtd_por_embalagem, l.custo_unit, l.estoque_minimo], [150, 50, 0.4, 50]);
  assert.equal((await it(env, '990002')).saldo_unidades, 0); assert.equal(await it(env, '000007'), null);
  await Est.movimentar(env, jow, { tipo: 'consumo', sku: '990001', unidades: 2, motivo: 'Uso na loja' });
  assert.deepEqual(await Est.importarDoGestor(env, jow), { ok: true, criados: 0, saldos: 0 });
  assert.equal((await it(env, '990001')).saldo_unidades, 10);
});

test('do pedido ao recebimento: reserva, separa, entrega, recebe, libera FLEX e conta na comissão', async () => {
  const { env, jow, karen, alvaro, cli } = await base();
  await Est.importarDoGestor(env, jow);
  const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: 'c1', itens: [{ tipo: 'produto', referencia: '231211', quantidade: 1 }, { tipo: 'produto', referencia: '990001', quantidade: 2 }], pagamentos: [{ forma: 'pix', valor: 1 }] });
  assert.equal((await it(env, '231211')).reservado_unidades, 50);
  assert.equal((await Prd.buscarProdutos(env, karen, new URLSearchParams('q=231211'))).itens[0].saldo, 2, 'a vendedora vê o que ainda pode vender');
  for (const s of ['separacao', 'expedicao']) {
    const t = (await Vnd.detalheVenda(env, jow, v.id)).tarefas.find((x) => x.setor === s);
    await concluir(env, s === 'expedicao' ? karen : alvaro, t.id);
  }
  const l = await it(env, '231211'); assert.deepEqual([l.saldo_unidades, l.reservado_unidades], [100, 0]);
  const d = await Vnd.detalheVenda(env, jow, v.id);
  assert.equal(d.status_logistico, 'retirado'); assert.equal(d.custo_realizado, 26);
  const x = await Vnd.adicionarPagamento(env, karen, v.id, { forma: 'dinheiro', valor: d.total - 1 });
  for (const p of x.pagamentos) await Vnd.confirmarPagamento(env, jow, p.id, {});
  const c = (await Com.carteiraComercial(env, karen)).itens[0];
  assert.ok(c.flex.saldo > 0); assert.equal(c.faturamento, d.total); assert.equal(c.recebido, d.total);
  const a = await Est.analise(env, jow); assert.ok(a.valor_total > 0); assert.equal(a.comprar.length >= 1, true);
  await assert.rejects(Est.analise(env, karen), /gestão/);
});

test('saldo errado no sistema não trava a separação do que já está na mão', async () => {
  const { env, jow, karen, alvaro, cli } = await base();
  await Est.importarDoGestor(env, jow);
  const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: 'c2', itens: [{ tipo: 'produto', referencia: '990002', quantidade: 1 }] });
  await concluir(env, alvaro, v.tarefas.find((t) => t.setor === 'separacao').id);
  assert.equal((await Vnd.detalheVenda(env, jow, v.id)).tarefas.find((t) => t.setor === 'separacao').status, 'concluida');
});

test('decoração baixa os balões da composição, uma vez só', async () => {
  const { env, jow, karen, alvaro, cli } = await base();
  await Est.importarDoGestor(env, jow);
  const m = await env.DB.prepare(`SELECT codigo, itens_json FROM catalogo_modelos WHERE ativo = 1 AND itens_json LIKE '%codigo_sku%' LIMIT 1`).first();
  const itens = [{ item: 'Látex lilás', codigo_sku: '231211', qtd: 20, modo: 'ar', pricing_codigo: (await env.DB.prepare(`SELECT pricing_codigo p FROM catalogo_produtos WHERE codigo = '231211'`).first('p')) }];
  const cod = m?.codigo || (await env.DB.prepare(`SELECT codigo FROM catalogo_modelos WHERE ativo = 1 LIMIT 1`).first('codigo'));
  const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: 'c3', itens: [{ tipo: 'decoracao', referencia: cod, quantidade: 2, config: { itens } }] });
  const r = (await it(env, '231211')).reservado_unidades; assert.ok(r >= 40, `reservou ${r}`);
  await concluir(env, alvaro, v.tarefas.find((t) => t.setor === 'separacao').id);
  const l = await it(env, '231211'); assert.equal(l.saldo_unidades, 150 - r); assert.equal(l.reservado_unidades, 0);
});

const concluir = (env, u, id) => Tar.agir(env, u, id, { acao: 'concluir' });
