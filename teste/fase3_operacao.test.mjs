// Fase 3 da reestruturação (29/12/2026): o pedido vira trabalho por setor.
// Cenários do briefing (item 24): 06, 08, 13, 14, 22, 24, 34, 36 e 37 — setores certos, dependências,
// solicitar material, perda, cilindro físico na separação, expedição na rota e no balcão, contrato destravando a saída.
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepararEquipe, ENDERECO } from './_ambiente.mjs';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import * as Cil from '../src/cilindros.js';
import * as Ops from '../src/operacoes.js';
import * as Vnd from '../src/vendas.js';
import * as Tar from '../src/tarefas.js';
import { assinar } from './apoio/contrato.mjs';

const METALIZADO = '131445';
let seq = 0;
const chave = () => `f3-${Date.now()}-${++seq}`;

async function base() {
  const U = await prepararEquipe();
  const { env, jow } = U;
  await env.DB.prepare(`UPDATE cilindro_tipos SET preco_final = round(m3 * 400, 2), preco_especial = round(m3 * 350, 2)`).run();
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Maria Festa', documento: '529.982.247-25', whatsapp: '41999990001', ...ENDERECO });
  const novoCil = async (tipo = 'G') => (await Cil.criar(env, jow, { tipo, condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  return { ...U, cli, novoCil };
}
const daVenda = (v, setor) => v.tarefas.find((t) => t.setor === setor);
const fila = async (env, u, extra = '') => (await Tar.listarFila(env, u, new URLSearchParams(extra))).tarefas;

test('08 e 14: balcão com gás em comodato — separação escolhe o cilindro, contrato assinado destrava a saída', async () => {
  const { env, karen, alvaro, matheus, jow, cli, novoCil } = await base();
  const g1 = await novoCil('G');
  const t1 = await novoCil('T');
  const v = await Vnd.criarVenda(env, karen, {
    cliente_id: cli.id, chave_idempotencia: chave(),
    itens: [{ tipo: 'gas', capacidade: 'G', modalidade_gas: 'comodato', quantidade: 1 }],
  });
  const sep = daVenda(v, 'separacao');
  const exp = daVenda(v, 'expedicao');
  const ctrT = daVenda(v, 'contrato');
  assert.equal(exp.responsavel_funcao, 'estoque', 'cilindro sai no balcão pelo estoque');
  assert.deepEqual(exp.depende_de.sort(), ['contrato', 'separacao']);

  // Cada um vê só o seu trabalho
  const filaAlvaro = await fila(env, alvaro);
  assert.ok(filaAlvaro.some((t) => t.id === sep.id) && !filaAlvaro.some((t) => t.id === ctrT.id));
  assert.ok((await fila(env, karen)).some((t) => t.id === ctrT.id));
  assert.equal((await fila(env, matheus)).length, 0, 'personalização não vê pedido só de gás');
  await assert.rejects(() => Tar.agir(env, matheus, sep.id, { acao: 'iniciar' }), /função/);
  await assert.rejects(() => Tar.agir(env, alvaro, exp.id, { acao: 'iniciar' }), /etapa anterior/);

  await Tar.agir(env, alvaro, sep.id, { acao: 'iniciar' });
  await assert.rejects(() => Tar.agir(env, alvaro, sep.id, { acao: 'concluir' }), /Escolha 1 cilindro/);
  await assert.rejects(() => Tar.agir(env, alvaro, sep.id, { acao: 'concluir', cilindros: [{ venda_item_id: v.itens[0].id, codigo: t1 }] }), /pede G/);
  const sepFeita = await Tar.agir(env, alvaro, sep.id, { acao: 'concluir', cilindros: [{ venda_item_id: v.itens[0].id, codigo: g1 }] });
  assert.equal(sepFeita.status, 'concluida');
  assert.equal(sepFeita.detalhe.cilindros[0].codigo, g1);
  const cilRes = await env.DB.prepare(`SELECT situacao_com FROM cilindros WHERE codigo = ?`).bind(g1).first('situacao_com');
  assert.equal(cilRes, 'reservado');

  // O mesmo cilindro não serve para outro pedido
  const v2 = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), itens: [{ tipo: 'gas', capacidade: 'G', modalidade_gas: 'comodato', quantidade: 1 }] });
  await assert.rejects(() => Tar.agir(env, alvaro, daVenda(v2, 'separacao').id, { acao: 'concluir', cilindros: [{ venda_item_id: v2.itens[0].id, codigo: g1 }] }), /reservado/);

  // Contrato: a vendedora não fecha a tarefa à mão sem assinatura; a assinatura fecha sozinha e libera a saída.
  await assert.rejects(() => Tar.agir(env, karen, ctrT.id, { acao: 'concluir' }), /não foi assinado/);
  assert.equal((await Tar.detalheTarefa(env, alvaro, exp.id)).status, 'bloqueada');
  const ctr = await Ctr.criar(env, jow, { tipo: 'contrato_mae', cliente_id: cli.id });
  await assinar(env, ctr.contrato.token, { nome: 'Maria Festa', aceito: true, aceite_entrega_tecnica: true });
  assert.equal((await Tar.detalheTarefa(env, karen, ctrT.id)).status, 'concluida');
  assert.equal((await Tar.detalheTarefa(env, alvaro, exp.id)).status, 'pendente', 'saída liberada');

  const expFeita = await Tar.agir(env, alvaro, exp.id, { acao: 'concluir' });
  assert.equal(expFeita.status, 'concluida');
  const cil = await env.DB.prepare(`SELECT localizacao, situacao_com, cliente_id FROM cilindros WHERE codigo = ?`).bind(g1).first();
  assert.equal(cil.localizacao, 'no_cliente');
  assert.equal(cil.cliente_id, cli.id);
  const com = await env.DB.prepare(`SELECT COUNT(*) n FROM comodatos WHERE cliente_id = ? AND status = 'aberto'`).bind(cli.id).first('n');
  assert.equal(com, 1, 'saída oficial abriu o comodato');
  const vd = await Vnd.detalheVenda(env, karen, v.id);
  assert.equal(vd.status_logistico, 'retirado');
  const os = await env.DB.prepare(`SELECT COUNT(*) n FROM ordens_servico WHERE venda_id = ?`).bind(v.id).first('n');
  assert.ok(os >= 1, 'a OS do balcão fica ligada ao pedido');
});

test('06, 13, 24, 34, 36 e 37: entrega na rua — personalização, solicitar material, montagem e motorista na rota', async () => {
  const { env, karen, alvaro, matheus, josue, wagner, cli } = await base();
  const v = await Vnd.criarVenda(env, karen, {
    cliente_id: cli.id, chave_idempotencia: chave(),
    entrega: { modo: 'entrega_play', data: '2027-01-20', hora: '15:00' },
    itens: [{ tipo: 'balao_cheio', referencia: METALIZADO, quantidade: 3, enchimento: 'gas', config: { texto: 'Lia 5 anos' } }],
  });
  const [sep, pers, mont, exp] = ['separacao', 'personalizacao', 'montagem', 'expedicao'].map((s) => daVenda(v, s));
  assert.ok(sep && pers && mont && exp);
  const filaMatheus = await fila(env, matheus);
  assert.equal(filaMatheus.length, 1);
  assert.equal(filaMatheus[0].status, 'bloqueada');
  assert.equal(filaMatheus[0].detalhe.itens[0].config.texto, 'Lia 5 anos');

  await Tar.agir(env, alvaro, sep.id, { acao: 'concluir' }); // sem gás em cilindro: nada a escolher
  assert.equal((await Tar.detalheTarefa(env, matheus, pers.id)).status, 'pendente');
  assert.equal((await Tar.detalheTarefa(env, josue, mont.id)).status, 'bloqueada', 'montagem espera a personalização');

  // Solicitar material: a tarefa espera e volta sozinha quando o estoque entrega.
  await Tar.agir(env, matheus, pers.id, { acao: 'iniciar' });
  const sol = await Tar.solicitarMaterial(env, matheus, pers.id, { material: 'Vinil dourado', quantidade: 1, motivo: 'falta', idempotency_key: 'k1' });
  const solDup = await Tar.solicitarMaterial(env, matheus, pers.id, { material: 'Vinil dourado', quantidade: 1, motivo: 'falta', idempotency_key: 'k1' });
  assert.equal(solDup.tarefa_reposicao_id, sol.tarefa_reposicao_id, 'clique duplo não pede duas vezes');
  const persAg = await Tar.detalheTarefa(env, matheus, pers.id);
  assert.equal(persAg.status, 'aguardando');
  assert.match(persAg.aguardando_motivo, /Vinil dourado/);
  assert.ok((await fila(env, alvaro)).some((t) => t.id === sol.tarefa_reposicao_id), 'pedido de material cai na fila do estoque');
  await Tar.agir(env, alvaro, sol.tarefa_reposicao_id, { acao: 'concluir' });
  assert.equal((await Tar.detalheTarefa(env, matheus, pers.id)).status, 'pendente');

  await Tar.agir(env, matheus, pers.id, { acao: 'iniciar' });
  await Tar.agir(env, matheus, pers.id, { acao: 'concluir' });
  await Tar.agir(env, josue, mont.id, { acao: 'iniciar' });
  await Tar.agir(env, josue, mont.id, { acao: 'pausar' });
  await Tar.agir(env, josue, mont.id, { acao: 'retomar' });
  const montFeita = await Tar.agir(env, josue, mont.id, { acao: 'concluir' });
  assert.ok(montFeita.minutos_gastos !== null, 'tempo gasto registrado');

  // Expedição liberada: a parada aparece na rota do motorista, ligada ao pedido
  const expDet = await Tar.detalheTarefa(env, wagner, exp.id);
  assert.equal(expDet.status, 'pendente');
  assert.equal(expDet.paradas.length, 1);
  const parada = await env.DB.prepare(`SELECT * FROM rotas_paradas WHERE id = ?`).bind(expDet.paradas[0].id).first();
  assert.equal(parada.venda_id, v.id);
  assert.equal(parada.status, 'pendente');
  assert.equal(parada.data_programada, '2027-01-20');
  await assert.rejects(() => Tar.agir(env, wagner, exp.id, { acao: 'concluir' }), /tela da rota/);

  await Ops.atualizarParada(env, wagner, parada.id, { status: 'em_rota' });
  assert.equal((await Tar.detalheTarefa(env, wagner, exp.id)).status, 'em_andamento');
  assert.equal((await Vnd.detalheVenda(env, karen, v.id)).status_logistico, 'em_rota');
  await Ops.atualizarParada(env, wagner, parada.id, { status: 'frustrado', ocorrencia: 'Ninguém em casa' });
  const expFrust = await Tar.detalheTarefa(env, wagner, exp.id);
  assert.equal(expFrust.status, 'aguardando');
  assert.match(expFrust.aguardando_motivo, /Ninguém em casa/);
  await Ops.atualizarParada(env, wagner, parada.id, { status: 'em_rota' });
  await Ops.concluirParada(env, wagner, parada.id, { evidencia: 'Entregue à Maria' });
  assert.equal((await Tar.detalheTarefa(env, wagner, exp.id)).status, 'concluida');
  const vd = await Vnd.detalheVenda(env, karen, v.id);
  assert.equal(vd.status_logistico, 'entregue');
  assert.equal(vd.status_producao, 'pronto');
});

test('24: perda registrada uma vez; acima do limite pede aprovação; custo não aparece para a produção', async () => {
  const { env, karen, alvaro, matheus, cli } = await base();
  const it = await env.DB.prepare(`INSERT INTO estoque_itens (sku, descricao, unidade_consumo, saldo_unidades, custo_unit) VALUES ('VIN-DOU', 'Vinil dourado (m)', 'm', 20, 30)`).run();
  const v = await Vnd.criarVenda(env, karen, {
    cliente_id: cli.id, chave_idempotencia: chave(),
    itens: [{ tipo: 'balao_cheio', referencia: METALIZADO, quantidade: 1, enchimento: 'gas', config: { texto: 'Bia' } }],
  });
  await Tar.agir(env, alvaro, daVenda(v, 'separacao').id, { acao: 'concluir' });
  const pers = daVenda(v, 'personalizacao');
  const r = await Tar.solicitarMaterial(env, matheus, pers.id, { estoque_item_id: it.meta.last_row_id, quantidade: 2, motivo: 'perda', obs: 'rasgou no corte', idempotency_key: 'perda-1' });
  assert.ok(r.perda.movimento_id);
  assert.ok(r.perda.aprovacao_id, 'R$ 60 de perda passa do limite de R$ 50');
  await Tar.solicitarMaterial(env, matheus, pers.id, { estoque_item_id: it.meta.last_row_id, quantidade: 2, motivo: 'perda', idempotency_key: 'perda-1' });
  const movs = await env.DB.prepare(`SELECT COUNT(*) n FROM estoque_movimentos WHERE tipo = 'perda'`).first('n');
  assert.equal(movs, 1, 'a mesma perda não é lançada duas vezes');
  const saldo = await env.DB.prepare(`SELECT saldo_unidades FROM estoque_itens WHERE id = ?`).bind(it.meta.last_row_id).first('saldo_unidades');
  assert.equal(saldo, 18);
  const ap = await env.DB.prepare(`SELECT tipo, impacto_valor FROM aprovacoes WHERE id = ?`).bind(r.perda.aprovacao_id).first();
  assert.equal(ap.tipo, 'perda_acima_limite');
  assert.equal(ap.impacto_valor, 60);
  // A ficha congelada da tarefa não leva custo para a personalização
  const t = (await fila(env, matheus)).find((x) => x.id === pers.id);
  assert.ok(!JSON.stringify(t.detalhe).match(/"custo/), 'sem custo na tarefa da produção');
});

test('Distribuir: coordenação atribui a quem tem a função; vendedora não distribui', async () => {
  const { env, karen, alzira, josue, cli } = await base();
  const v = await Vnd.criarVenda(env, karen, {
    cliente_id: cli.id, chave_idempotencia: chave(),
    itens: [{ tipo: 'balao_cheio', referencia: METALIZADO, quantidade: 2, enchimento: 'ar' }],
  });
  const mont = daVenda(v, 'montagem');
  const d = await Tar.distribuir(env, alzira, mont.id, { responsavel_id: josue.id, prioridade: 1 });
  assert.equal(d.responsavel_id, josue.id);
  await assert.rejects(() => Tar.distribuir(env, alzira, mont.id, { responsavel_id: karen.id }), /não tem a função/);
  await assert.rejects(() => Tar.distribuir(env, karen, mont.id, { prioridade: 1 }), /coordenação ou a gestão/);
  assert.ok((await fila(env, alzira)).some((t) => t.id === mont.id), 'coordenação enxerga todas as filas');
});

test('22: cancelar pedido depois da separação devolve o cilindro reservado', async () => {
  const { env, karen, alvaro, jow, cli, novoCil } = await base();
  const g1 = await novoCil('G');
  const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), itens: [{ tipo: 'gas', capacidade: 'G', modalidade_gas: 'comodato', quantidade: 1 }] });
  await Tar.agir(env, alvaro, daVenda(v, 'separacao').id, { acao: 'concluir', cilindros: [{ venda_item_id: v.itens[0].id, codigo: g1 }] });
  await Vnd.cancelarVenda(env, jow, v.id, { motivo: 'Cliente desistiu da festa' });
  const st = await env.DB.prepare(`SELECT situacao_com FROM cilindros WHERE codigo = ?`).bind(g1).first('situacao_com');
  assert.equal(st, 'disponivel');
});
