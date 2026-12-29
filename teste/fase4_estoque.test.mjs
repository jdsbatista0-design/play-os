// Fase 4 da reestruturação (29/12/2026): estoque local de materiais, inventário cego e custo realizado.
// Cenários do briefing (item 24): 21, 26, 27 e 37, mais o controle por pacote e unidade (13.1) e a reserva e baixa.
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepararEquipe, ENDERECO } from './_ambiente.mjs';
import * as Cli from '../src/clientes_custodia.js';
import * as Vnd from '../src/vendas.js';
import * as Tar from '../src/tarefas.js';
import * as Est from '../src/estoque.js';

const LATEX_PCT = '231211'; // pacote 50 un
let seq = 0;
const chave = () => `f4-${Date.now()}-${++seq}`;

async function base() {
  const U = await prepararEquipe();
  const { env, jow } = U;
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Maria Festa', documento: '529.982.247-25', whatsapp: '41999990001', ...ENDERECO });
  const imp = await Est.importarDoCatalogo(env, jow);
  const item = await env.DB.prepare(`SELECT * FROM estoque_itens WHERE sku = ?`).bind(LATEX_PCT).first();
  return { ...U, cli, imp, item };
}
const itemAgora = (env, id) => env.DB.prepare(`SELECT * FROM estoque_itens WHERE id = ?`).bind(id).first();

test('Catálogo vira estoque local com saldo zero; só a gestão importa e define custo; saldo não se edita', async () => {
  const { env, jow, alvaro, imp, item } = await base();
  assert.ok(imp.criados > 1000, 'materiais criados a partir do catálogo');
  assert.equal(item.saldo_unidades, 0);
  assert.equal(item.qtd_por_embalagem, 50);
  assert.equal((await Est.importarDoCatalogo(env, jow)).criados, 0, 'importar de novo não duplica nem mexe no que existe');
  await assert.rejects(() => Est.importarDoCatalogo(env, alvaro), /gestão/);
  await assert.rejects(() => Est.salvarItem(env, alvaro, item.id, { custo_unit: 1 }), /gestão define o custo/);
  await assert.rejects(() => Est.salvarItem(env, jow, item.id, { saldo_unidades: 999 }), /só por entrada/);
  await assert.rejects(() => Est.movimentar(env, alvaro, { tipo: 'ajuste', item_id: item.id, unidades: 5 }), /inventário aprovado/);
  const lista = await Est.listarItens(env, alvaro, new URLSearchParams(`q=${LATEX_PCT}`));
  assert.match(lista.aviso, /não sincronizado com ERP/);
  assert.equal(lista.itens[0].custo_unit, undefined, 'estoque não vê custo');
});

test('13.1: entrada em pacotes, pedido reserva, separação baixa e calcula custo e margem realizados', async () => {
  const { env, jow, karen, alvaro, cli, item } = await base();
  await Est.salvarItem(env, jow, item.id, { custo_unit: 0.4, estoque_minimo: 30 });
  const ent = await Est.movimentar(env, alvaro, { tipo: 'entrada', item_id: item.id, pacotes: 2, idempotency_key: 'nf-1' });
  assert.equal(ent.saldo_unidades, 100);
  const dup = await Est.movimentar(env, alvaro, { tipo: 'entrada', item_id: item.id, pacotes: 2, idempotency_key: 'nf-1' });
  assert.ok(dup.duplicado, 'mesma nota não entra duas vezes');
  let l = (await Est.listarItens(env, alvaro, new URLSearchParams(`q=${LATEX_PCT}`))).itens[0];
  assert.equal(l.pacotes_fechados, 2);

  const v = await Vnd.criarVenda(env, karen, {
    cliente_id: cli.id, chave_idempotencia: chave(),
    itens: [{ tipo: 'produto', referencia: LATEX_PCT, quantidade: 1 }, { tipo: 'produto', referencia: LATEX_PCT, quantidade: 10, unidade: 'un' }],
  });
  let it = await itemAgora(env, item.id);
  assert.equal(it.reservado_unidades, 60, '1 pacote (50) + 10 avulsos reservados');
  l = (await Est.listarItens(env, alvaro, new URLSearchParams(`q=${LATEX_PCT}`))).itens[0];
  assert.equal(l.disponivel_unidades, 40);

  await Tar.agir(env, alvaro, v.tarefas.find((t) => t.setor === 'separacao').id, { acao: 'concluir' });
  it = await itemAgora(env, item.id);
  assert.equal(it.saldo_unidades, 40);
  assert.equal(it.reservado_unidades, 0);
  l = (await Est.listarItens(env, alvaro, new URLSearchParams(`q=${LATEX_PCT}`))).itens[0];
  assert.equal(l.abaixo_minimo, false);
  const vg = await Vnd.detalheVenda(env, jow, v.id);
  assert.equal(vg.custo_realizado, 24, '60 un × R$ 0,40');
  assert.ok(vg.margem_realizada > 0);
  const vk = await Vnd.detalheVenda(env, karen, v.id);
  assert.equal(vk.custo_realizado, undefined, 'vendedora não vê custo realizado');
  assert.equal(vk.margem_realizada, undefined);
  const ext = await Est.extrato(env, alvaro, item.id);
  assert.deepEqual(ext.movimentos.map((m) => m.tipo).sort(), ['entrada', 'reserva', 'reserva', 'separacao', 'separacao']);
  assert.equal(ext.movimentos[0].custo_unit, undefined);
});

test('21 e 37: cancelar antes da separação devolve a reserva; consumo sem saldo é barrado', async () => {
  const { env, jow, karen, alvaro, cli, item } = await base();
  await Est.movimentar(env, alvaro, { tipo: 'entrada', item_id: item.id, pacotes: 1 });
  const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), itens: [{ tipo: 'produto', referencia: LATEX_PCT, quantidade: 20, unidade: 'un' }] });
  assert.equal((await itemAgora(env, item.id)).reservado_unidades, 20);
  await Vnd.cancelarVenda(env, karen, v.id, { motivo: 'Cliente desistiu' });
  assert.equal((await itemAgora(env, item.id)).reservado_unidades, 0);
  await assert.rejects(() => Est.movimentar(env, alvaro, { tipo: 'consumo', item_id: item.id, unidades: 80, motivo: 'Teste' }), /Saldo insuficiente/);
  await assert.rejects(() => Est.movimentar(env, alvaro, { tipo: 'consumo', item_id: item.id, unidades: 5 }), /para que foi/);
  // Gestão estorna um lançamento errado; o original continua no extrato.
  const mv = await Est.movimentar(env, alvaro, { tipo: 'consumo', item_id: item.id, unidades: 5, motivo: 'Vitrine' });
  await assert.rejects(() => Est.estornar(env, alvaro, mv.movimento_id, { motivo: 'erro de digitação' }), /gestão/);
  await Est.estornar(env, jow, mv.movimento_id, { motivo: 'Lançado em dobro' });
  assert.equal((await itemAgora(env, item.id)).saldo_unidades, 50);
  await assert.rejects(() => Est.estornar(env, jow, mv.movimento_id, { motivo: 'De novo' }), /já foi estornado/);
});

test('26–27: inventário cego — quem conta não vê o sistema; diferença só ajusta com aprovação da gestão', async () => {
  const { env, jow, alvaro, item } = await base();
  await Est.movimentar(env, alvaro, { tipo: 'entrada', item_id: item.id, pacotes: 2 });
  const inv = await Est.abrirInventario(env, alvaro, { item_ids: [item.id] });
  assert.equal(inv.itens[0].saldo_sistema, undefined, 'contagem cega');
  await assert.rejects(() => Est.abrirInventario(env, alvaro, { item_ids: [item.id] }), /contagem aberta/);
  await assert.rejects(() => Est.fecharInventario(env, alvaro, inv.id), /Faltam 1/);
  await Est.contar(env, alvaro, inv.id, { item_id: item.id, pacotes: 1, unidades: 45, qtd_por_embalagem: 50 });
  // Durante a contagem saiu material: o ajuste deve somar só a diferença contada.
  await Est.movimentar(env, alvaro, { tipo: 'consumo', item_id: item.id, unidades: 10, motivo: 'Vitrine' });
  const f = await Est.fecharInventario(env, alvaro, inv.id);
  assert.equal(f.divergencias, 1);
  assert.equal((await itemAgora(env, item.id)).saldo_unidades, 90, 'nada muda antes da aprovação');
  const vis = await Est.detalheInventario(env, alvaro, inv.id);
  assert.equal(vis.itens[0].diferenca, -5, 'depois de fechada, a diferença aparece');
  await Vnd.decidirAprovacao(env, jow, f.aprovacao_id, { decisao: 'aprovar' });
  assert.equal((await itemAgora(env, item.id)).saldo_unidades, 85, '100 − 10 consumidos − 5 de diferença');
  const aj = await env.DB.prepare(`SELECT unidades, aprovacao_id FROM estoque_movimentos WHERE tipo = 'ajuste'`).first();
  assert.equal(aj.unidades, -5);
  assert.equal(aj.aprovacao_id, f.aprovacao_id);
  assert.equal((await Est.detalheInventario(env, jow, inv.id)).status, 'aprovado');
});
