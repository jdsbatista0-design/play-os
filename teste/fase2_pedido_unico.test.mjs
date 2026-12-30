// Fase 2 da reestruturação (29/12/2026): pedido único. Cenários do briefing, seção 24.
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepararEquipe, ENDERECO } from './_ambiente.mjs';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import * as Vnd from '../src/vendas.js';

const LATEX_PCT = '231211'; // LILÁS, pacote 50 un, preço vazio do pacote vem do Gestor
const ACESSORIO = '234057';
const METALIZADO = '131445'; // FOIL-18-20 (ar e gás)
const MODELO = 'DEC-234'; // modelo com preço de tabela
let seq = 0;
const chave = () => `t-${Date.now()}-${++seq}`;

async function base() {
  const U = await prepararEquipe();
  const { env, jow } = U;
  await env.DB.prepare(`UPDATE cilindro_tipos SET preco_final = round(m3 * 400, 2), preco_especial = round(m3 * 350, 2)`).run();
  await env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('desconto_livre_pct', '5')`).run();
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Maria Festa', documento: '529.982.247-25', whatsapp: '41999990001', regime_cilindros: 'troca_livre', ...ENDERECO });
  const dec = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Decoradora Ana', documento: '111.444.777-35', whatsapp: '41999990002', tipo: 'decoradora', ...ENDERECO });
  await env.DB.prepare(`UPDATE clientes SET tabela = 'especial' WHERE id = ?`).bind(dec.id).run();
  return { ...U, cli, dec };
}
const setores = (v) => v.tarefas.map((t) => t.setor).sort();

test('01–03: pacote fechado, balão unitário e acessório: só separação e retirada; preço do servidor', async () => {
  const { env, karen, cli } = await base();
  const v = await Vnd.criarVenda(env, karen, {
    cliente_id: cli.id, chave_idempotencia: chave(),
    itens: [
      { tipo: 'produto', referencia: LATEX_PCT, quantidade: 2 },
      { tipo: 'produto', referencia: LATEX_PCT, quantidade: 10, unidade: 'un' },
      { tipo: 'produto', referencia: ACESSORIO, quantidade: 1 },
    ],
  });
  assert.match(v.numero, /^PED-\d{4}-000001$/);
  assert.equal(v.status_comercial, 'confirmado');
  const [pct, avulso, aces] = v.itens;
  assert.equal(pct.unidade, 'pct');
  assert.equal(pct.fator_unidades, 50);
  assert.equal(avulso.unidade, 'un');
  assert.ok(avulso.preco_unit < pct.preco_unit, 'avulso tem preço unitário, não o do pacote');
  assert.equal(aces.tipo, 'produto');
  assert.deepEqual(setores(v), ['expedicao', 'separacao']);
  assert.equal(v.status_producao, 'aguardando_separacao');
  assert.equal(v.custo_previsto, undefined, 'vendedora não vê custo');
});

test('04–05: balão cheio com ar e com gás passam pela montagem', async () => {
  const { env, dani, cli } = await base();
  const v = await Vnd.criarVenda(env, dani, {
    cliente_id: cli.id, chave_idempotencia: chave(),
    itens: [{ tipo: 'balao_cheio', referencia: METALIZADO, quantidade: 3, enchimento: 'ar' }, { tipo: 'balao_cheio', referencia: METALIZADO, quantidade: 2, enchimento: 'gas' }],
  });
  assert.ok(v.itens[1].preco_unit > v.itens[0].preco_unit, 'com gás custa mais que com ar');
  assert.deepEqual(setores(v), ['expedicao', 'montagem', 'separacao']);
  const mont = v.tarefas.find((t) => t.setor === 'montagem');
  assert.equal(mont.status, 'bloqueada', 'montagem espera a separação');
  assert.deepEqual(mont.depende_de, ['separacao']);
});

test('06–07: decoração personalizada (texto/vinil) gera personalização antes da montagem e congela a ficha', async () => {
  const { env, karen, cli } = await base();
  const v = await Vnd.criarVenda(env, karen, {
    cliente_id: cli.id, chave_idempotencia: chave(),
    entrega: { modo: 'entrega_play', data: '2027-01-15', hora: '14:00' },
    itens: [
      { tipo: 'decoracao', referencia: MODELO, quantidade: 1, config: { texto: 'Feliz 5 anos, Lia', fonte: 12, cor: 'Dourado', ambiente: 'Salão' } },
      { tipo: 'personalizacao', referencia: 'PERS-FOIL-18', quantidade: 2 },
    ],
  });
  assert.deepEqual(setores(v), ['expedicao', 'montagem', 'personalizacao', 'separacao']);
  const pers = v.tarefas.find((t) => t.setor === 'personalizacao');
  assert.equal(pers.detalhe.itens[0].config.texto, 'Feliz 5 anos, Lia', 'texto exatamente como aprovado');
  assert.deepEqual(v.tarefas.find((t) => t.setor === 'montagem').depende_de, ['separacao', 'personalizacao']);
  assert.ok(v.itens[0].ficha && v.itens[0].ficha.modelo === MODELO, 'ficha congelada no item');
  const exp = v.tarefas.find((t) => t.setor === 'expedicao');
  assert.equal(exp.responsavel_funcao, 'motorista');
  assert.ok(exp.detalhe.endereco.includes('Rua Teste'), 'endereço do cadastro, sem redigitar');
});

test('08–10, 12: gás em comodato (contrato quando falta), troca livre, traz e enche, vários cilindros; tabela especial', async () => {
  const { env, karen, jow, cli, dec } = await base();
  const v = await Vnd.criarVenda(env, karen, {
    cliente_id: cli.id, chave_idempotencia: chave(),
    itens: [{ tipo: 'gas', capacidade: 'G', modalidade_gas: 'comodato', quantidade: 2 }, { tipo: 'gas', capacidade: 'T', modalidade_gas: 'troca_livre', quantidade: 1 }],
  });
  assert.equal(v.itens[0].preco_unit, 400, 'tabela Final: 1 m³ × 400');
  assert.ok(setores(v).includes('contrato'), 'sem contrato assinado: tarefa de contrato para a vendedora');
  assert.equal(v.tarefas.find((t) => t.setor === 'contrato').responsavel_id, karen.id);
  const sep = v.tarefas.find((t) => t.setor === 'separacao');
  assert.equal(sep.detalhe.itens[0].capacidade, 'G', 'vende a capacidade; o estoque escolhe o cilindro');
  assert.equal(sep.detalhe.itens[0].quantidade, 2);
  const v2 = await Vnd.criarVenda(env, karen, { cliente_id: dec.id, chave_idempotencia: chave(), itens: [{ tipo: 'gas', capacidade: 'G', modalidade_gas: 'traz_enche', quantidade: 1 }] });
  assert.equal(v2.itens[0].preco_unit, 350, 'cliente com tabela Especial');
  assert.deepEqual(setores(v2), ['estoque', 'expedicao']);
  // Com contrato assinado não cria tarefa de contrato.
  const ctr = await Ctr.criar(env, jow, { tipo: 'contrato_mae', cliente_id: dec.id });
  await env.DB.prepare(`UPDATE contratos SET assinado_em = datetime('now'), status = 'ativo' WHERE id = ?`).bind(ctr.contrato.id).run();
  const v3 = await Vnd.criarVenda(env, karen, { cliente_id: dec.id, chave_idempotencia: chave(), itens: [{ tipo: 'gas', capacidade: 'PC', modalidade_gas: 'comodato', quantidade: 1 }] });
  assert.ok(!setores(v3).includes('contrato'));
});

test('11, 13–15: pedido misto de balcão (gás + pacotes + arco personalizado + entrega) num pedido só', async () => {
  const { env, karen, cli } = await base();
  const v = await Vnd.criarVenda(env, karen, {
    cliente_id: cli.id, chave_idempotencia: chave(),
    entrega: { modo: 'montagem_local', data: '2027-02-01', hora: '09:00', janela: '08:00-10:00', recebedor: 'Síndico' },
    itens: [
      { tipo: 'gas', capacidade: 'G', modalidade_gas: 'comodato', quantidade: 1 },
      { tipo: 'produto', referencia: LATEX_PCT, quantidade: 2 },
      { tipo: 'decoracao', referencia: MODELO, quantidade: 1, config: { texto: 'Inauguração' } },
      { tipo: 'entrega', referencia: 'TX-ENT-BAL-CWB', quantidade: 1 },
    ],
  });
  assert.equal(v.itens.length, 4);
  assert.equal(new Set(v.tarefas.map((t) => t.venda_id)).size, 1, 'tudo no mesmo pedido');
  assert.ok(v.tarefas.find((t) => t.setor === 'expedicao').titulo.startsWith('Montagem no local'));
  assert.equal(v.status_logistico, 'agendado');
  const ret = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), entrega: { modo: 'retirada_agendada', data: '2027-02-02' }, itens: [{ tipo: 'produto', referencia: ACESSORIO, quantidade: 1 }] });
  assert.equal(ret.tarefas.find((t) => t.setor === 'expedicao').responsavel_funcao, 'vendas', 'retirada na loja é entregue no balcão');
});

test('16–17: sinal e saldo são previstos; só o financeiro confirma; status financeiro acompanha', async () => {
  const { env, karen, fin, cli } = await base();
  const v = await Vnd.criarVenda(env, karen, {
    cliente_id: cli.id, chave_idempotencia: chave(),
    itens: [{ tipo: 'decoracao', referencia: MODELO, quantidade: 1 }],
    pagamentos: [{ forma: 'pix', tipo: 'sinal', valor: 50 }, { forma: 'dinheiro', tipo: 'saldo', valor: 10 }],
  });
  assert.equal(v.status_financeiro, 'pendente', 'selecionar forma não confirma pagamento');
  await assert.rejects(() => Vnd.confirmarPagamento(env, karen, v.pagamentos[0].id), /financeiro ou a gestão/);
  const p1 = await Vnd.confirmarPagamento(env, fin, v.pagamentos[0].id);
  assert.equal(p1.status_financeiro, 'parcial');
  assert.equal(p1.valor_confirmado, 50);
  await assert.rejects(() => Vnd.adicionarPagamento(env, karen, v.id, { forma: 'pix', valor: 999999 }), /mais que o total/);
  const resto = Number(v.total) - 60;
  const p2 = await Vnd.adicionarPagamento(env, karen, v.id, { forma: 'pix', tipo: 'saldo', valor: resto });
  for (const p of p2.pagamentos.filter((x) => x.status === 'previsto')) await Vnd.confirmarPagamento(env, fin, p.id);
  const fim = await Vnd.detalheVenda(env, fin, v.id);
  assert.equal(fim.status_financeiro, 'confirmado');
  assert.equal(fim.eventos.filter((e) => e.acao === 'pagamento_confirmado').length, 3);
});

test('18–20: desconto acima da alçada vai para aprovação; recusa não aplica; preço enviado pelo navegador é ignorado', async () => {
  const { env, karen, jow, cli } = await base();
  const v = await Vnd.criarVenda(env, karen, {
    cliente_id: cli.id, chave_idempotencia: chave(),
    itens: [{ tipo: 'decoracao', referencia: MODELO, quantidade: 1, desconto_pct: 20, justificativa_desconto: 'Cliente recorrente', preco_unit: 1 }],
  });
  assert.equal(v.status_comercial, 'rascunho', 'espera a gestão');
  assert.match(v.numero, /^ORC-/);
  assert.equal(v.itens[0].preco_unit, v.itens[0].preco_tabela_unit, 'preço do navegador ignorado');
  assert.equal(v.itens[0].desconto, 0, 'desconto só vale depois de aprovado');
  const aud = await env.DB.prepare(`SELECT COUNT(*) n FROM auditoria WHERE acao = 'preco_enviado_ignorado'`).first('n');
  assert.equal(aud, 1);
  const [ap] = (await Vnd.listarAprovacoes(env, jow)).itens;
  assert.equal(ap.tipo, 'desconto');
  await assert.rejects(() => Vnd.decidirAprovacao(env, karen, ap.id, { decisao: 'aprovar' }), /gestão/);
  await Vnd.decidirAprovacao(env, jow, ap.id, { decisao: 'aprovar', obs: 'ok' });
  const depois = await Vnd.detalheVenda(env, karen, v.id);
  assert.equal(depois.status_comercial, 'confirmado', 'aprovado: o pedido segue sozinho');
  assert.match(depois.numero, /^PED-/);
  assert.equal(depois.orcamento_numero, v.numero);
  assert.ok(Math.abs(depois.itens[0].desconto - depois.itens[0].preco_tabela_unit * 0.2) < 0.02);
  // Recusa
  const r = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), itens: [{ tipo: 'decoracao', referencia: MODELO, quantidade: 1, desconto: 50 }] });
  const ap2 = (await Vnd.listarAprovacoes(env, jow)).itens.find((a) => a.venda_id === r.id);
  await assert.rejects(() => Vnd.decidirAprovacao(env, jow, ap2.id, { decisao: 'recusar' }), /motivo/);
  await Vnd.decidirAprovacao(env, jow, ap2.id, { decisao: 'recusar', obs: 'Margem baixa' });
  const rec = await Vnd.detalheVenda(env, karen, r.id);
  assert.equal(rec.itens[0].desconto, 0);
  assert.equal(rec.status_comercial, 'rascunho', 'continua orçamento; a vendedora decide confirmar sem desconto');
  const conf = await Vnd.confirmarVenda(env, karen, r.id);
  assert.equal(conf.total, conf.subtotal_tabela);
  // Dentro da alçada (5%) entra direto.
  const ok = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), itens: [{ tipo: 'decoracao', referencia: MODELO, quantidade: 1, desconto_pct: 5 }] });
  assert.equal(ok.status_comercial, 'confirmado');
  assert.ok(ok.desconto_total > 0);
});

test('21: cancelamento antes da separação é direto; depois que a separação começou vira pedido de aprovação', async () => {
  const { env, karen, jow, cli } = await base();
  const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), itens: [{ tipo: 'produto', referencia: LATEX_PCT, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: 1 }] });
  await assert.rejects(() => Vnd.cancelarVenda(env, karen, v.id, {}), /motivo/);
  const c = await Vnd.cancelarVenda(env, karen, v.id, { motivo: 'Cliente desistiu' });
  assert.equal(c.status_comercial, 'cancelado');
  assert.ok(c.tarefas.every((t) => t.status === 'cancelada'));
  assert.ok(c.pagamentos.every((p) => p.status === 'cancelado'));
  const v2 = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), itens: [{ tipo: 'produto', referencia: LATEX_PCT, quantidade: 1 }] });
  await env.DB.prepare(`UPDATE tarefas SET status = 'em_andamento' WHERE venda_id = ? AND setor = 'separacao'`).bind(v2.id).run();
  const pedido = await Vnd.cancelarVenda(env, karen, v2.id, { motivo: 'Mudou a data' });
  assert.equal(pedido.aguardando_aprovacao, true);
  assert.equal(pedido.status_comercial, 'confirmado');
  const ap = (await Vnd.listarAprovacoes(env, jow)).itens.find((a) => a.tipo === 'cancelamento');
  await Vnd.decidirAprovacao(env, jow, ap.id, { decisao: 'aprovar' });
  const fim = await Vnd.detalheVenda(env, jow, v2.id);
  assert.equal(fim.status_comercial, 'cancelado');
  assert.ok(fim.tarefas.some((t) => t.setor === 'estoque' && t.titulo.includes('Devolver ao estoque')), 'material separado volta por tarefa');
});

test('38: clique duplo em finalizar não duplica o pedido nem o número', async () => {
  const { env, karen, cli } = await base();
  const k = chave();
  const corpo = { cliente_id: cli.id, chave_idempotencia: k, itens: [{ tipo: 'produto', referencia: ACESSORIO, quantidade: 1 }] };
  const [a, b] = await Promise.all([Vnd.criarVenda(env, karen, corpo), Vnd.criarVenda(env, karen, corpo)]);
  assert.equal(a.id, b.id);
  const n = await env.DB.prepare(`SELECT COUNT(*) n FROM vendas`).first('n');
  assert.equal(n, 1);
  const t = await env.DB.prepare(`SELECT COUNT(*) n FROM tarefas WHERE setor = 'separacao'`).first('n');
  assert.equal(t, 1);
});

test('43–45: orçamento vira pedido sem redigitar; mudança de preço não mexe no histórico; nenhum número do Gestor', async () => {
  const { env, karen, cli } = await base();
  const orc = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), como_orcamento: true, itens: [{ tipo: 'gas', capacidade: 'G', modalidade_gas: 'troca_livre', quantidade: 1 }] });
  assert.equal(orc.status_comercial, 'orcamento');
  assert.equal(orc.tarefas.length, 0, 'orçamento não gera tarefa');
  await env.DB.prepare(`UPDATE cilindro_tipos SET preco_final = 999 WHERE codigo = 'G'`).run();
  const ped = await Vnd.confirmarVenda(env, karen, orc.id);
  assert.equal(ped.itens[0].preco_unit, 400, 'preço congelado no orçamento');
  assert.equal(ped.pedido_gestor, null, 'sem número do Gestor');
  assert.match(ped.numero, /^PED-/);
  const novo = await Vnd.criarVenda(env, karen, { ...(await Vnd.repetirVenda(env, karen, ped.id)), chave_idempotencia: chave() });
  assert.equal(novo.itens[0].preco_unit, 999, 'repetir pedido usa o preço de hoje');
  const antigo = await Vnd.detalheVenda(env, karen, ped.id);
  assert.equal(antigo.itens[0].preco_unit, 400, 'pedido antigo intacto');
});

test('Permissões: montagem e motorista não vendem; estoque consulta; custo e margem só para a gestão', async () => {
  const { env, josue, wagner, alvaro, jow, karen, cli } = await base();
  await assert.rejects(() => Vnd.criarVenda(env, josue, { cliente_id: cli.id, itens: [{ tipo: 'produto', referencia: ACESSORIO }] }), /permissão/);
  await assert.rejects(() => Vnd.listarVendas(env, wagner), /permissão/);
  const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), itens: [{ tipo: 'gas', capacidade: 'G', modalidade_gas: 'troca_livre', quantidade: 1 }] });
  const vistoEstoque = await Vnd.detalheVenda(env, alvaro, v.id);
  assert.equal(vistoEstoque.custo_previsto, undefined);
  assert.equal(vistoEstoque.itens[0].custo_previsto, undefined);
  const vistoGestao = await Vnd.detalheVenda(env, jow, v.id);
  assert.ok(vistoGestao.custo_previsto > 0);
  assert.ok(vistoGestao.margem_prevista != null);
  // Decoração só com preço de tabela: custo desconhecido, a margem não é inventada.
  const d = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), itens: [{ tipo: 'decoracao', referencia: MODELO, quantidade: 1 }] });
  const dg = await Vnd.detalheVenda(env, jow, d.id);
  assert.equal(dg.custo_incompleto, true);
  assert.equal(dg.margem_prevista, null);
});

test('Numeração por ano e série, sem repetir', async () => {
  const { env } = await base();
  const a = await Vnd.numerar(env, 'PED', '2027-01-02');
  const b = await Vnd.numerar(env, 'PED', '2027-05-02');
  const c = await Vnd.numerar(env, 'ORC', '2027-05-02');
  const d = await Vnd.numerar(env, 'PED', '2028-01-01');
  assert.deepEqual([a, b, c, d], ['PED-2027-000001', 'PED-2027-000002', 'ORC-2027-000001', 'PED-2028-000001']);
});
