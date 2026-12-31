// Um pedido só, da venda à entrega e ao recebimento: estoque, FLEX, crédito e comissão mudam juntos (30/12/2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepararEquipe, ENDERECO } from './_ambiente.mjs';
import * as Cli from '../src/clientes_custodia.js';
import * as Vnd from '../src/vendas.js';
import * as Est from '../src/estoque.js';
import * as Tar from '../src/tarefas.js';
import * as Com from '../src/comercial.js';
import { assinar } from './apoio/contrato.mjs';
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

test('gás do pedido à saída: contrato nasce na separação, um por prazo, e só a assinatura de todos libera', async () => {
  const { env, jow, karen, alvaro, cli } = await base();
  await env.DB.prepare(`UPDATE cilindro_tipos SET preco_final = round(m3 * 400, 2), preco_especial = round(m3 * 350, 2)`).run();
  const v = await Vnd.criarVenda(env, jow, { cliente_id: cli.id, chave_idempotencia: 'g1', itens: [{ tipo: 'gas', capacidade: 'G', modalidade_gas: 'troca_livre', quantidade: 1 }, { tipo: 'gas', capacidade: 'G', modalidade_gas: 'comodato', prazo: 'longo', quantidade: 2 }] });
  const tarefa = async (s) => (await Vnd.detalheVenda(env, jow, v.id)).tarefas.find((t) => t.setor === s);
  assert.equal((await tarefa('contrato')).status, 'bloqueada', 'o contrato espera o número do cilindro');
  const cods = [];
  for (let i = 0; i < 3; i++) { cods.push((await (await import('../src/cilindros.js')).criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0]); }
  await Tar.agir(env, alvaro, (await tarefa('separacao')).id, { acao: 'concluir', cilindros: [{ venda_item_id: v.itens[0].id, codigo: cods[0] }, { venda_item_id: v.itens[1].id, codigo: cods[1] }, { venda_item_id: v.itens[1].id, codigo: cods[2] }] });
  assert.equal((await tarefa('contrato')).status, 'pendente');
  const a = await Tar.contratoDoPedido(env, karen, v.id, { gerar: true });
  assert.equal(a.situacao, 'aguardando'); assert.equal(a.contratos_a_assinar, 2);
  assert.equal(await env.DB.prepare(`SELECT COUNT(*) n FROM contratos WHERE venda_id = ?`).bind(v.id).first('n'), 2, 'abrir de novo não cria outro');
  const dias = (await env.DB.prepare(`SELECT julianday(data_devolucao) - julianday(data_retirada) d FROM contratos WHERE venda_id = ? ORDER BY 1`).bind(v.id).all()).results.map((x) => x.d);
  assert.ok(dias[0] >= 30 && dias[0] <= 34 && dias[1] >= 365, String(dias));
  const ok = { nome: 'Loja Festa', aceito: true, aceite_entrega_tecnica: true };
  await assinar(env, a.contrato.token, ok);
  assert.equal((await tarefa('contrato')).status, 'pendente', 'ainda falta o outro prazo'); assert.equal((await tarefa('expedicao')).status, 'bloqueada');
  const b = await Tar.contratoDoPedido(env, karen, v.id); assert.notEqual(b.contrato.id, a.contrato.id);
  await assinar(env, b.contrato.token, ok);
  assert.equal((await tarefa('contrato')).status, 'concluida'); assert.equal((await tarefa('expedicao')).status, 'pendente');
  await concluir(env, alvaro, (await tarefa('expedicao')).id);
  const com = (await env.DB.prepare(`SELECT regime, dias_livres FROM comodatos WHERE cliente_id = ? ORDER BY dias_livres`).bind(cli.id).all()).results;
  assert.deepEqual(com.map((x) => [x.regime, x.dias_livres >= 30]), [['comodato', true], ['comodato', true], ['troca_livre', true]]);
});

test('entrega na rua: a assinatura do cliente, sem ninguém logado, põe o cilindro na rota do motorista', async () => {
  const { env, jow, karen, alvaro, cli } = await base();
  await env.DB.prepare(`UPDATE cilindro_tipos SET preco_final = 400, preco_especial = 350`).run();
  const cod = (await (await import('../src/cilindros.js')).criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  const { hojeBR } = await import('../src/regras.js');
  const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: 'r1', itens: [{ tipo: 'gas', capacidade: 'G', prazo: 'longo', quantidade: 1 }], entrega: { modo: 'entrega_play', data: hojeBR() } });
  await Tar.agir(env, alvaro, v.tarefas.find((t) => t.setor === 'separacao').id, { acao: 'concluir', cilindros: [{ venda_item_id: v.itens[0].id, codigo: cod }] });
  await assinar(env, (await Tar.contratoDoPedido(env, karen, v.id)).contrato.token, { nome: 'Loja', aceito: true, aceite_entrega_tecnica: true });
  const p = (await env.DB.prepare(`SELECT r.status, r.prazo, r.prazo_dias, c.codigo FROM rotas_paradas r JOIN cilindros c ON c.id = r.cilindro_entrega_id WHERE r.venda_id = ?`).bind(v.id).all()).results;
  assert.deepEqual(p.map((x) => [x.status, x.prazo, x.prazo_dias, x.codigo]), [['programado', 'longo', 30, cod]]);
  const Ops = await import('../src/operacoes.js'), { ASSINATURA } = await import('./apoio/contrato.mjs');
  const pid = await env.DB.prepare(`SELECT id FROM rotas_paradas WHERE venda_id = ?`).bind(v.id).first('id');
  const wagner = { ...(await env.DB.prepare(`SELECT * FROM usuarios WHERE funcao = 'motorista' LIMIT 1`).first()), gestao: false };
  await Ops.atualizarParada(env, wagner, pid, { status: 'em_rota' });
  await Ops.concluirParada(env, wagner, pid, { recebedor: 'Ana', recebedor_nome: 'Ana', assinatura_img: ASSINATURA, assinatura: ASSINATURA, idempotency_key: 'e1' });
  const d = await Vnd.detalheVenda(env, jow, v.id);
  assert.equal(d.status_logistico, 'entregue'); assert.equal(d.tarefas.find((t) => t.setor === 'expedicao').status, 'concluida');
  assert.deepEqual({ ...(await env.DB.prepare(`SELECT regime, dias_livres FROM comodatos WHERE cliente_id = ?`).bind(cli.id).first()) }, { regime: 'comodato', dias_livres: 30 });
});

test('cliente que já assinou contrato de outro cilindro assina o novo; pedido cancelado cancela o contrato', async () => {
  const { env, jow, karen, alvaro, cli } = await base();
  await env.DB.prepare(`UPDATE cilindro_tipos SET preco_final = 400, preco_especial = 350`).run();
  const Cil = await import('../src/cilindros.js');
  const novo = async () => (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  const pedir = async (k) => { const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: k, itens: [{ tipo: 'gas', capacidade: 'G', quantidade: 1 }] }); await Tar.agir(env, alvaro, v.tarefas.find((t) => t.setor === 'separacao').id, { acao: 'concluir', cilindros: [{ venda_item_id: v.itens[0].id, codigo: await novo() }] }); return v; };
  const v1 = await pedir('x1'); await assinar(env, (await Tar.contratoDoPedido(env, karen, v1.id)).contrato.token, { nome: 'Loja', aceito: true, aceite_entrega_tecnica: true });
  const v2 = await pedir('x2'); const c2 = await Tar.contratoDoPedido(env, karen, v2.id);
  assert.equal(c2.situacao, 'aguardando', 'o contrato antigo não cita este cilindro');
  await Vnd.cancelarVenda(env, jow, v2.id, { motivo: 'Cliente desistiu' });
  assert.equal(await env.DB.prepare(`SELECT status FROM contratos WHERE id = ?`).bind(c2.contrato.id).first('status'), 'cancelado');
  await env.DB.prepare(`UPDATE clientes SET documento = NULL WHERE id = ?`).bind(cli.id).run();
  await assert.rejects(Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: 'x3', itens: [{ tipo: 'gas', capacidade: 'G', quantidade: 1 }] }), /CPF ou CNPJ/);
});

test('pagamento dividido: Pix + crédito 3x + boleto em 3 vencimentos fecham o total; desconto aprovado ajusta a sobra', async () => {
  const { env, jow, karen, cli } = await base();
  await env.DB.prepare(`UPDATE cilindro_tipos SET preco_final = 1000, preco_especial = 900`).run();
  await Com.definirCredito(env, jow, cli.id, { limite: 5000, dias: 90 });
  const { hojeBR, somarDias } = await import('../src/regras.js'), d1 = somarDias(hojeBR(), 28);
  const novo = (k, extra, item = {}) => Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: k, itens: [{ tipo: 'gas', capacidade: 'G', quantidade: 1, ...item }], ...extra });
  const v = await novo('p1', { pagamentos: [{ forma: 'pix', valor: 300 }, { forma: 'cartao_credito', valor: 600, parcelas: 3 }, { forma: 'boleto', valor: 100, parcelas: 3, vencimento: d1, intervalo: 14 }] });
  assert.equal(v.status_comercial, 'confirmado');
  assert.deepEqual(v.pagamentos.map((p) => [p.forma, p.valor, p.parcelas, p.parcela, p.vencimento]), [
    ['pix', 300, 1, null, null], ['cartao_credito', 600, 3, null, null],
    ['boleto', 33.34, 1, '1/3', d1], ['boleto', 33.33, 1, '2/3', somarDias(d1, 14)], ['boleto', 33.33, 1, '3/3', somarDias(d1, 28)]]);
  for (const [p, m] of [[{ forma: 'pix', valor: 10, parcelas: 2 }, /parcelados/], [{ forma: 'boleto', valor: 10, parcelas: 2 }, /vencimento/], [{ forma: 'cartao_credito', valor: 10, parcelas: 99 }, /1 a 24/], [{ forma: 'pix', valor: 1001 }, /mais que o total/]]) await assert.rejects(novo('px' + m, { pagamentos: [p] }), m);
  const w = await novo('p2', { pagamentos: [{ forma: 'pix', valor: 600 }, { forma: 'dinheiro', valor: 400 }] }, { desconto_pct: 30, justificativa_desconto: 'Cliente antigo' });
  const ap = await env.DB.prepare(`SELECT id FROM aprovacoes WHERE venda_id = ? AND status = 'pendente'`).bind(w.id).first('id');
  await Vnd.decidirAprovacao(env, jow, ap, { decisao: 'aprovar' });
  const x = await Vnd.detalheVenda(env, jow, w.id);
  assert.equal(x.total, 700); assert.deepEqual(x.pagamentos.map((p) => p.valor), [600, 100]);
  await assert.rejects(Vnd.registrarNota(env, karen, v.id, { numero: '' }), /número/);
  assert.equal((await Vnd.registrarNota(env, karen, v.id, { numero: '1234' })).status_fiscal, 'emitido');
  await assert.rejects(Vnd.registrarNota(env, karen, x.id, { numero: '1234' }), /já está no pedido/);
  assert.deepEqual((await Vnd.listarVendas(env, jow, new URLSearchParams('status=nota'))).itens.map((i) => i.id), [x.id]);
});

test('entrega que já recolhe: o cheio que sai vira troca com o vazio e o que sobra entra como retirada', async () => {
  const { env, jow, karen, alvaro, cli } = await base();
  await env.DB.prepare(`UPDATE cilindro_tipos SET preco_final = 400, preco_especial = 350`).run();
  const Cil = await import('../src/cilindros.js'), { hojeBR } = await import('../src/regras.js');
  const novo = async () => (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  const fechar = async (k, cods, entrega) => {
    const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: k, itens: [{ tipo: 'gas', capacidade: 'G', quantidade: cods.length }], entrega });
    await Tar.agir(env, alvaro, v.tarefas.find((t) => t.setor === 'separacao').id, { acao: 'concluir', cilindros: cods.map((codigo) => ({ venda_item_id: v.itens[0].id, codigo })) });
    await assinar(env, (await Tar.contratoDoPedido(env, karen, v.id)).contrato.token, { nome: 'Loja', aceito: true, aceite_entrega_tecnica: true });
    return v;
  };
  const a = await novo(), b = await novo(), c = await novo();
  const v1 = await fechar('t1', [a, b]);
  await concluir(env, alvaro, (await Vnd.detalheVenda(env, jow, v1.id)).tarefas.find((t) => t.setor === 'expedicao').id);
  assert.deepEqual((await Vnd.resumoClienteVenda(env, karen, cli.id)).cilindros.map((x) => x.codigo).sort(), [a, b].sort());
  await assert.rejects(fechar('t0', [c], { modo: 'entrega_play', data: hojeBR(), recolher: ['NAO-EXISTE'] }), /não encontrado/);
  await assert.rejects(fechar('t9', [c], { modo: 'entrega_play', data: hojeBR(), recolher: [c] }), /não está com/);
  const v2 = await fechar('t2', [c], { modo: 'entrega_play', data: hojeBR(), recolher: [a, b] });
  const p = (await env.DB.prepare(`SELECT r.tipo, ce.codigo ent, cr.codigo rec, r.status FROM rotas_paradas r LEFT JOIN cilindros ce ON ce.id = r.cilindro_entrega_id LEFT JOIN cilindros cr ON cr.id = r.cilindro_recolha_id WHERE r.venda_id = ? ORDER BY r.id`).bind(v2.id).all()).results;
  assert.deepEqual(p.map((x) => [x.tipo, x.ent, x.rec]), [['troca', c, a], ['retirada', null, b]]);
});

test('decoração sem preço de tabela: exige o preço combinado e a gestão aprova antes de ir para a produção', async () => {
  const { env, jow, karen, cli } = await base();
  const cod = await env.DB.prepare(`SELECT codigo FROM catalogo_modelos WHERE COALESCE(itens_json,'[]') = '[]' LIMIT 1`).first('codigo');
  const pedir = (u, k, extra) => Vnd.criarVenda(env, u, { cliente_id: cli.id, chave_idempotencia: k, itens: [{ tipo: 'decoracao', referencia: cod, quantidade: 1, ...extra }] });
  await assert.rejects(pedir(karen, 'd0', {}), /preço combinado/);
  const v = await pedir(karen, 'd1', { preco_informado: 350 });
  assert.notEqual(v.status_comercial, 'confirmado'); assert.equal(v.total, 350);
  await Vnd.decidirAprovacao(env, jow, v.aprovacoes[0].id, { decisao: 'aprovar' });
  const d = await Vnd.detalheVenda(env, jow, v.id); assert.equal(d.status_comercial, 'confirmado'); assert.equal(d.total, 350);
  assert.equal((await pedir(jow, 'd2', { preco_informado: 350 })).status_comercial, 'confirmado', 'a gestão define o preço direto');
});

test('busca do catálogo aceita palavras fora de ordem e sem acento', async () => {
  const { env, karen } = await base(), Cat = await import('../src/catalogo.js');
  const q = async (t) => (await Cat.listarProdutos(env, karen, new URLSearchParams({ q: t }))).itens.map((x) => x.codigo);
  assert.ok((await q('azul balao formando')).length > 0); assert.ok((await q('ancora marine')).length > 0); assert.equal((await q('xyzxyz')).length, 0);
});

test('preço recusado não vira pedido; vendedora não lança venda em nome de outra; data passada é recusada', async () => {
  const { env, jow, karen, cli } = await base();
  const cod = await env.DB.prepare(`SELECT codigo FROM catalogo_modelos LIMIT 1`).first('codigo');
  const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: 'r1', vendedor_id: jow.id, itens: [{ tipo: 'decoracao', referencia: cod, quantidade: 1, preco_informado: 50 }] });
  assert.equal(v.vendedor_id, karen.id);
  await Vnd.decidirAprovacao(env, jow, v.aprovacoes[0].id, { decisao: 'recusar', obs: 'Abaixo do custo' });
  await assert.rejects(Vnd.confirmarVenda(env, karen, v.id), /recusou o preço combinado: Abaixo do custo/);
  await assert.rejects(Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: 'r2', itens: [{ tipo: 'produto', referencia: '990001', quantidade: 1 }], entrega: { modo: 'entrega_play', data: '2020-01-01' } }), /já passou/);
});

test('cilindro sem localização: volta no balcão ou na entrega sem travar, e fica registrado com quem estava', async () => {
  const { env, jow, alvaro, cli } = await base();
  const Cil = await import('../src/cilindros.js'), Op = await import('../src/operacoes.js'), { hojeBR } = await import('../src/regras.js');
  const cods = []; for (let i = 0; i < 3; i++) cods.push((await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0]);
  await env.DB.prepare(`UPDATE cilindros SET localizacao = 'desconhecida', condicao_op = 'vazio', local = 'conferir', situacao_com = 'sem_vinculo'`).run();
  await assert.rejects(Op.registrarOperacao(env, alvaro, { tipo: 'retirada', cilindro_retorno: cods[0], manometro_bar: 0 }), /não está em cliente/, 'sem dizer o cliente continua barrado');
  await Op.registrarOperacao(env, alvaro, { tipo: 'retirada', cilindro_retorno: cods[0], cliente_id: cli.id, pressao_bar: 0, bar: 0, gas_m3: 0, motivo: 'Vazio' });
  const c = await env.DB.prepare(`SELECT localizacao, cliente_id FROM cilindros WHERE codigo = ?`).bind(cods[0]).first();
  assert.equal(c.localizacao, 'na_play');
  assert.equal(await env.DB.prepare(`SELECT cliente_id FROM cilindro_operacoes ORDER BY id DESC LIMIT 1`).first('cliente_id'), cli.id);
  const p = await Op.criarParada(env, alvaro, { tipo: 'retirada', escopo: 'gas', cliente_id: cli.id, cilindro_recolha: cods[1], data: hojeBR() });
  assert.ok(p); assert.equal((await env.DB.prepare(`SELECT cliente_id FROM cilindros WHERE codigo = ?`).bind(cods[1]).first('cliente_id')), cli.id);
  assert.equal(await env.DB.prepare(`SELECT COUNT(*) n FROM auditoria WHERE acao = 'cilindro_identificado'`).first('n'), 2);
});

test('decoração montada no pedido: os balões formam o preço, a separação recebe a lista e não precisa de aprovação', async () => {
  const { env, karen, alvaro, cli } = await base();
  const cat = (await env.DB.prepare(`SELECT p.codigo, p.nome FROM catalogo_produtos p JOIN pricing_itens i ON i.codigo = p.pricing_codigo WHERE p.ativo = 1 AND p.esgotado = 0 AND i.preco_ar > 0 AND i.preco_gas > 0 LIMIT 2`).all()).results;
  const novo = (k, referencia, config) => Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: k, itens: [{ tipo: 'decoracao', referencia, quantidade: 2, config }] });
  const comp = [{ codigo_sku: cat[0].codigo, item: 'x', qtd: 10, modo: 'ar' }, { codigo_sku: cat[1].codigo, item: 'y', qtd: 3, modo: 'gas' }];
  const v = await novo('m1', 'LIVRE', { nome: 'Arco da Lia', ambiente: 'Salão', itens: comp });
  assert.equal(v.status_comercial, 'confirmado'); assert.ok(v.total > 0); assert.equal(v.itens[0].descricao, 'Arco da Lia · Salão');
  assert.deepEqual(v.itens[0].ficha.itens.map((x) => [x.codigo_sku, x.qtd, x.modo]), comp.map((x) => [x.codigo_sku, x.qtd, x.modo]));
  const f = (await Tar.listarFila(env, alvaro)).tarefas.find((t) => t.venda_id === v.id && t.setor === 'separacao');
  assert.equal(f.detalhe.itens[0].ficha.itens.length, 2);
  await assert.rejects(novo('m2', 'LIVRE', { itens: [{ codigo_sku: 'NADA', qtd: 1 }] }), /não encontrado no catálogo/);
  await assert.rejects(novo('m3', 'LIVRE', {}), /preço combinado/);
  const r = await Vnd.repetirVenda(env, karen, v.id); assert.equal(r.itens[0].config.itens.length, 2);
});
