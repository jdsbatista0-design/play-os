// Fase 6 da reestruturação (29/12/2026): central executiva (10 perguntas) e central única de aprovações.
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepararEquipe, ENDERECO } from './_ambiente.mjs';
import * as Cli from '../src/clientes_custodia.js';
import * as Cil from '../src/cilindros.js';
import * as Ctr from '../src/contratos.js';
import * as Vnd from '../src/vendas.js';
import * as Tar from '../src/tarefas.js';
import * as Crm from '../src/crm.js';
import * as Gst from '../src/gestao.js';
import { hojeBR, somarDias } from '../src/regras.js';

const LATEX_PCT = '231211';
let seq = 0;
const chave = () => `f6-${Date.now()}-${++seq}`;

test('Central executiva responde às 10 perguntas com a origem de cada número; só a gestão vê', async () => {
  const { env, jow, karen, alvaro } = await prepararEquipe();
  await env.DB.prepare(`UPDATE cilindro_tipos SET preco_final = round(m3 * 400, 2), preco_especial = round(m3 * 350, 2)`).run();
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Maria Festa', documento: '529.982.247-25', whatsapp: '41999990001', ...ENDERECO });
  await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' });
  await Crm.salvarMeta(env, jow, { mes: hojeBR().slice(0, 7), valor: 1000 });
  const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), pagamentos: [{ forma: 'pix', valor: 100 }], itens: [{ tipo: 'gas', capacidade: 'G', quantidade: 1 }, { tipo: 'produto', referencia: LATEX_PCT, quantidade: 1 }] });
  // Pedido atrasado: entrega ontem, não entregue
  const atras = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), entrega: { modo: 'entrega_play', data: hojeBR() }, itens: [{ tipo: 'produto', referencia: LATEX_PCT, quantidade: 1 }] });
  for (const s of ['UPDATE vendas SET entrega_data = ? WHERE id = ?', 'UPDATE tarefas SET prazo = ? WHERE venda_id = ?']) await env.DB.prepare(s).bind(somarDias(hojeBR(), -1), atras.id).run(); // venceu ontem
  await Tar.agir(env, alvaro, atras.tarefas.find((t) => t.setor === 'separacao').id, { acao: 'aguardar', motivo: 'Falta a cor no estoque' });

  await assert.rejects(() => Gst.centralExecutiva(env, karen), /gestão/);
  const g = await Gst.centralExecutiva(env, jow);
  assert.equal(g.quanto_vendemos.pedidos, 2);
  assert.equal(g.quanto_vendemos.venda_registrada, Math.round((v.total + atras.total) * 100) / 100);
  assert.equal(g.quanto_vendemos.recebimento_confirmado, 0, 'pagamento previsto não conta como recebido');
  assert.equal(g.quanto_vendemos.gas.m3_vendidos, 1);
  assert.equal(g.meta.meta, 1000);
  assert.ok(g.meta.falta < 1000);
  assert.equal(g.pedidos_atrasados.quantidade, 1);
  assert.equal(g.pedidos_atrasados.pedidos[0].numero, atras.numero);
  assert.ok(g.pendencias_equipe.pessoas.some((x) => x.aguardando === 1));
  assert.equal(g.cilindros.cheios_na_play, 1);
  assert.equal(g.gas.m3_disponivel, 1);
  assert.equal(g.gargalo.gargalo.setor, 'separacao');
  for (const k of ['quanto_vendemos', 'meta', 'perdas', 'pedidos_atrasados', 'pendencias_equipe', 'cilindros', 'gas', 'clientes_atencao', 'decisoes', 'gargalo']) {
    assert.ok(g[k].origem, `${k} diz de onde vem o número`);
  }
});

test('Central de aprovações reúne a prorrogação de contrato; só a gestão decide', async () => {
  const { env, jow, alzira } = await prepararEquipe();
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Maria Festa', documento: '529.982.247-25', whatsapp: '41999990001', ...ENDERECO });
  const ctr = await Ctr.criar(env, jow, { tipo: 'contrato_mae', cliente_id: cli.id });
  await env.DB.prepare(`UPDATE contratos SET assinado_em = datetime('now'), status = 'ativo' WHERE id = ?`).bind(ctr.contrato.id).run();
  await env.DB.prepare(`INSERT INTO prorrogacao_pedidos (contrato_id, cliente_id, dias, motivo, solicitado_por) VALUES (?,?,?,?,?)`).bind(ctr.contrato.id, cli.id, 3, 'Festa adiada', alzira.id).run();
  const lista = await Vnd.listarAprovacoes(env, jow);
  const pp = lista.itens.find((a) => String(a.id).startsWith('pp-'));
  assert.ok(pp, 'prorrogação aparece na central única');
  assert.equal(pp.tipo, 'prorrogacao');
  const minhas = await Vnd.listarAprovacoes(env, alzira);
  assert.ok(!minhas.itens.some((a) => String(a.id).startsWith('pp-')), 'quem não decide não vê a fila da gestão');
  await assert.rejects(() => Ctr.decidirPedidoProrrogacao(env, alzira, pp.id.slice(3), { decisao: 'aprovado' }), /gestão/);
  await Ctr.decidirPedidoProrrogacao(env, jow, pp.id.slice(3), { decisao: 'recusado', motivo: 'Já foi prorrogado' });
  assert.ok(!(await Vnd.listarAprovacoes(env, jow)).itens.some((a) => String(a.id).startsWith('pp-')));
});
