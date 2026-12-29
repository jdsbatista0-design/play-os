// Cenários do briefing (item 24) que ainda não tinham teste próprio no fluxo do pedido único (29/12/2026):
// 22–23 cancelamento depois da separação e depois de a produção começar, com o material voltando ao estoque;
// 25 devolução de sobra; 14.4 reposição entregue entra no custo; 35 reagendamento; 36 comprovante;
// 39 duas pessoas tirando o mesmo saldo; 42 lead vira cliente sem redigitar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepararEquipe, ENDERECO } from './_ambiente.mjs';
import * as Cli from '../src/clientes_custodia.js';
import * as Ops from '../src/operacoes.js';
import * as Vnd from '../src/vendas.js';
import * as Tar from '../src/tarefas.js';
import * as Est from '../src/estoque.js';
import * as Crm from '../src/crm.js';
import { Ops as OpsComContrato } from './apoio/contrato.mjs';

const METALIZADO = '131445';
let seq = 0;
const chave = () => `cen-${Date.now()}-${++seq}`;
const daVenda = (v, setor) => v.tarefas.find((t) => t.setor === setor);
const FOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

async function base() {
  const U = await prepararEquipe();
  const cli = await Cli.salvarClienteCustodia(U.env, U.jow, null, { nome: 'Maria Festa', documento: '529.982.247-25', whatsapp: '41999990001', ...ENDERECO });
  const item = async (sku, saldo, custo = 2) => (await U.env.DB.prepare(`INSERT INTO estoque_itens (sku, descricao, unidade_consumo, saldo_unidades, custo_unit) VALUES (?, ?, 'un', ?, ?)`).bind(sku, `Material ${sku}`, saldo, custo).run()).meta.last_row_id;
  const saldo = async (id) => (await U.env.DB.prepare(`SELECT saldo_unidades s, reservado_unidades r FROM estoque_itens WHERE id = ?`).bind(id).first());
  return { ...U, cli, item, saldo };
}

test('22–23: cancelar depois de a montagem começar pede aprovação; o material separado volta ao estoque uma vez', async () => {
  const { env, karen, jow, alvaro, josue, cli, item, saldo } = await base();
  const it = await item(METALIZADO, 10);
  const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), itens: [{ tipo: 'balao_cheio', referencia: METALIZADO, quantidade: 2, enchimento: 'gas' }] });
  assert.equal((await saldo(it)).r, 2, 'pedido confirmado reserva');
  await Tar.agir(env, alvaro, daVenda(v, 'separacao').id, { acao: 'concluir' });
  assert.equal((await saldo(it)).s, 8, 'separação baixa do saldo');
  await Tar.agir(env, josue, daVenda(v, 'montagem').id, { acao: 'iniciar' });

  const pedido = await Vnd.cancelarVenda(env, karen, v.id, { motivo: 'Festa cancelada' });
  assert.equal(pedido.aguardando_aprovacao, true, 'com produção em andamento a vendedora só pede');
  const ap = (await Vnd.listarAprovacoes(env, jow)).itens.find((a) => a.tipo === 'cancelamento' && a.venda_id === v.id);
  await Vnd.decidirAprovacao(env, jow, ap.id, { decisao: 'aprovar' });
  const fim = await Vnd.detalheVenda(env, jow, v.id);
  assert.equal(fim.status_comercial, 'cancelado');
  const dev = fim.tarefas.find((t) => t.setor === 'estoque' && t.titulo.includes('Devolver ao estoque'));
  await Tar.agir(env, alvaro, dev.id, { acao: 'concluir' });
  assert.equal((await saldo(it)).s, 10, 'material volta ao saldo quando o estoque conclui a devolução');
  await Est.devolverSeparacao(env, jow, v.id, dev.id);
  assert.equal((await saldo(it)).s, 10, 'não devolve duas vezes');
});

test('25 e 14.4: sobra devolvida volta ao saldo; reposição entregue sai do estoque e entra no custo do pedido', async () => {
  const { env, karen, jow, alvaro, matheus, josue, cli, item, saldo } = await base();
  const it = await item(METALIZADO, 20, 3);
  const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), itens: [{ tipo: 'balao_cheio', referencia: METALIZADO, quantidade: 4, enchimento: 'gas', config: { texto: 'Lia' } }] });
  await Tar.agir(env, alvaro, daVenda(v, 'separacao').id, { acao: 'concluir' });
  await Tar.agir(env, matheus, daVenda(v, 'personalizacao').id, { acao: 'concluir' });
  const mont = daVenda(v, 'montagem');
  await Tar.agir(env, josue, mont.id, { acao: 'iniciar' });
  const opcoes = await Tar.materiaisDaTarefa(env, josue, mont.id);
  assert.ok(opcoes.do_pedido.some((m) => m.id === it), 'a montagem escolhe o material do pedido sem ver custo');
  assert.equal(opcoes.do_pedido[0].custo_unit, undefined);
  const custoAntes = (await Vnd.detalheVenda(env, jow, v.id)).custo_realizado;

  const sol = await Tar.solicitarMaterial(env, josue, mont.id, { estoque_item_id: it, quantidade: 1, motivo: 'perda', idempotency_key: 'estourou-1' });
  await Tar.agir(env, alvaro, sol.tarefa_reposicao_id, { acao: 'concluir' });
  const custoReposicao = (await Vnd.detalheVenda(env, jow, v.id)).custo_realizado;
  assert.equal(Math.round((custoReposicao - custoAntes) * 100) / 100, 6, 'perda (R$ 3) e reposição (R$ 3) entram no custo realizado');
  assert.equal((await saldo(it)).s, 20 - 4 - 1 - 1, 'perda e reposição saem do saldo, cada uma uma vez');
  await Tar.agir(env, alvaro, sol.tarefa_reposicao_id, { acao: 'concluir' }).catch(() => null);
  assert.equal((await saldo(it)).s, 14, 'concluir de novo não baixa duas vezes');

  await Tar.agir(env, josue, mont.id, { acao: 'iniciar' });
  await Tar.devolverSobra(env, josue, mont.id, { estoque_item_id: it, quantidade: 2, idempotency_key: 'sobra-1' });
  await Tar.devolverSobra(env, josue, mont.id, { estoque_item_id: it, quantidade: 2, idempotency_key: 'sobra-1' });
  assert.equal((await saldo(it)).s, 16, 'sobra volta uma vez');
  await assert.rejects(() => Tar.devolverSobra(env, karen, mont.id, { estoque_item_id: it, quantidade: 1 }), /função/);
  const custoDepois = (await Vnd.detalheVenda(env, jow, v.id)).custo_realizado;
  assert.equal(Math.round((custoReposicao - custoDepois) * 100) / 100, 6, 'a sobra devolvida (2 × R$ 3) sai do custo');
});

test('35–36: reagendar na rota leva a nova data ao pedido; entrega concluída guarda o comprovante', async () => {
  const { env, karen, alvaro, wagner, cli } = await base();
  const v = await Vnd.criarVenda(env, karen, {
    cliente_id: cli.id, chave_idempotencia: chave(),
    entrega: { modo: 'entrega_play', data: '2027-01-20', hora: '14:00', endereco: 'Rua Teste, 100' },
    itens: [{ tipo: 'produto', referencia: '231211', quantidade: 1 }],
  });
  await Tar.agir(env, alvaro, daVenda(v, 'separacao').id, { acao: 'concluir' });
  const exp = await Tar.detalheTarefa(env, wagner, daVenda(v, 'expedicao').id);
  const paradaId = exp.paradas[0].id;
  await Ops.atualizarParada(env, wagner, paradaId, { status: 'em_rota' });
  await Ops.atualizarParada(env, wagner, paradaId, { status: 'frustrado', ocorrencia: 'Cliente ausente' });
  assert.equal((await Tar.detalheTarefa(env, wagner, exp.id)).status, 'aguardando', '34: cliente ausente deixa a entrega esperando');
  await Ops.atualizarParada(env, wagner, paradaId, { status: 'reagendado', data_programada: '2027-01-22', hora_programada: '10:00' });
  const vd = await Vnd.detalheVenda(env, karen, v.id);
  assert.equal(vd.entrega_data, '2027-01-22', 'a data do pedido acompanha o reagendamento');
  assert.equal((await Tar.detalheTarefa(env, wagner, exp.id)).status, 'pendente');
  assert.ok(vd.eventos.some((e) => e.acao === 'reagendado'), 'fica na linha do tempo do pedido');

  await Ops.atualizarParada(env, wagner, paradaId, { status: 'em_rota' });
  const fim = await Ops.concluirParada(env, wagner, paradaId, { evidencia: 'Recebido pela Maria', foto_comprovante: FOTO });
  assert.equal(fim.tem_foto_comprovante, true);
  assert.equal((await Vnd.detalheVenda(env, karen, v.id)).status_logistico, 'entregue');
});

test('39: duas pessoas tirando o mesmo saldo ao mesmo tempo: uma consegue, a outra é barrada, saldo nunca fica negativo', async () => {
  const { env, alvaro, jow, item, saldo } = await base();
  const it = await item('FITA-01', 10);
  const r = await Promise.allSettled([
    Est.movimentar(env, alvaro, { tipo: 'transferencia_producao', item_id: it, unidades: 8, motivo: 'Montagem A' }),
    Est.movimentar(env, jow, { tipo: 'transferencia_producao', item_id: it, unidades: 8, motivo: 'Montagem B' }),
  ]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  assert.match(String(r.find((x) => x.status === 'rejected').reason?.message), /saldo|estoque|insuficiente|movimentou/i);
  assert.equal((await saldo(it)).s, 2);
});

test('42: lead vira cliente sem redigitar, com a vendedora e a origem; CPF repetido é barrado', async () => {
  const { env, karen, dani, cli } = await base();
  const op = await Crm.criarOportunidade(env, karen, { lead_nome: 'Buffet Alegria', lead_telefone: '(41) 98888-7777', lead_origem: 'Instagram', proxima_acao: 'Mandar catálogo', proxima_acao_em: '2027-01-10' });
  await assert.rejects(() => Crm.converterLead(env, dani, op.id, {}), /outra vendedora/);
  await assert.rejects(() => Crm.converterLead(env, karen, op.id, {}), /Endereço/, 'cadastro único continua pedindo endereço completo');
  const r = await Crm.converterLead(env, karen, op.id, { documento: '11.222.333/0001-81', ...ENDERECO });
  assert.equal(r.cliente.nome, 'Buffet Alegria');
  const c = await env.DB.prepare(`SELECT whatsapp, vendedor_id, origem FROM clientes WHERE id = ?`).bind(r.cliente.id).first();
  assert.match(c.whatsapp, /98888/);
  assert.equal(c.vendedor_id, karen.id);
  assert.equal(c.origem, 'Instagram');
  assert.equal(r.oportunidade.cliente_id, r.cliente.id);
  await assert.rejects(() => Crm.converterLead(env, karen, op.id, {}), /já é de um cliente/);
  const op2 = await Crm.criarOportunidade(env, karen, { lead_nome: 'Outra Maria', lead_telefone: '41977776666', proxima_acao: 'Ligar', proxima_acao_em: '2027-01-10' });
  await assert.rejects(() => Crm.converterLead(env, karen, op2.id, { documento: '529.982.247-25', ...ENDERECO }), /Já existe um cliente/);
  assert.ok(cli.id);
});

test('28–30: cilindro que volta com residual, vazio (zero medido) e não medido ficam diferentes; o residual fica com a Play', async () => {
  const { env, jow, alvaro, cli } = await base();
  const Cil = await import('../src/cilindros.js');
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  const sai = async () => {
    const cod = (await Cil.criar(env, jow, { tipo: 'T', condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'Inicial' })).criados[0];
    await OpsComContrato.registrarOperacao(env, jow, { idempotency_key: chave(), tipo: 'entrega', cliente_id: cli.id, cilindro_saida: cod }); // apoio: cobre o cilindro com contrato assinado
    return cod;
  };
  const gas = async (cod) => (await env.DB.prepare(`SELECT gas_m3, condicao_op FROM cilindros WHERE codigo = ?`).bind(cod).first());
  const residual = await sai();
  const vazio = await sai();
  const naoMedido = await sai();
  await Ops.registrarOperacao(env, alvaro, { idempotency_key: chave(), tipo: 'devolucao', cilindro_id: residual, bar: 50 });
  await Ops.registrarOperacao(env, alvaro, { idempotency_key: chave(), tipo: 'devolucao', cilindro_id: vazio, bar: 0 });
  await assert.rejects(() => Ops.registrarOperacao(env, alvaro, { idempotency_key: chave(), tipo: 'devolucao', cilindro_id: naoMedido }), /manômetro|leitura|medi/i);
  await Ops.registrarOperacao(env, alvaro, { idempotency_key: chave(), tipo: 'devolucao', cilindro_id: naoMedido, nao_aferido: true, motivo: 'Manômetro quebrado' });
  assert.equal((await gas(residual)).gas_m3, 1.95, 'T com 50 de 200 bar: 1,95 m³ da Play');
  assert.equal((await gas(vazio)).gas_m3, 0, 'zero medido é zero');
  assert.equal((await gas(naoMedido)).gas_m3, null, 'não medido fica sem número, não vira zero');
});
