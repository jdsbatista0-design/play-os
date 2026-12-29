// Fase 5 da reestruturação (29/12/2026): carteira, funil, recompra, rotina e metas.
// Cenário do briefing (item 24): 41 (recompra), mais carteira, funil, rotina e metas (itens 8.1 a 8.6).
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepararEquipe, ENDERECO } from './_ambiente.mjs';
import * as Cli from '../src/clientes_custodia.js';
import * as Vnd from '../src/vendas.js';
import * as Crm from '../src/crm.js';
import { hojeBR, somarDias } from '../src/regras.js';

let seq = 0;
const chave = () => `f5-${Date.now()}-${++seq}`;
const LATEX_PCT = '231211';

async function base() {
  const U = await prepararEquipe();
  const { env, jow } = U;
  const mk = async (nome, doc, tel) => Cli.salvarClienteCustodia(env, jow, null, { nome, documento: doc, whatsapp: tel, ...ENDERECO });
  const ana = await mk('Ana Eventos', '529.982.247-25', '41999990001');
  const bia = await mk('Bia Festas', '111.444.777-35', '41999990002');
  return { ...U, ana, bia };
}
// Cria pedido confirmado numa data do passado (o histórico real que a recompra usa).
async function compraEm(env, u, clienteId, dias) {
  const v = await Vnd.criarVenda(env, u, { cliente_id: clienteId, chave_idempotencia: chave(), itens: [{ tipo: 'produto', referencia: LATEX_PCT, quantidade: 1 }] });
  const d = somarDias(hojeBR(), -dias);
  await env.DB.prepare(`UPDATE vendas SET confirmado_em = ?, criado_em = ? WHERE id = ?`).bind(`${d} 15:00:00`, `${d} 15:00:00`, v.id).run();
  return v;
}

test('41: recompra pela frequência real (mediana dos intervalos)', () => {
  const p = { recompra_antecedencia_dias: 3, recompra_esfriando_fator: 1.5, recompra_inativo_dias: 90 };
  const hoje = '2027-03-01';
  const c = (ds) => ds.map((d) => ({ d, valor: 100 }));
  assert.equal(Crm.calcularRecompra([], p, hoje).situacao, 'sem_compra');
  assert.equal(Crm.calcularRecompra(c(['2027-02-20']), p, hoje).situacao, 'primeira_compra');
  const r = Crm.calcularRecompra(c(['2027-01-01', '2027-01-15', '2027-01-29', '2027-02-12']), p, hoje);
  assert.equal(r.frequencia_dias, 14);
  assert.equal(r.previsao, '2027-02-26');
  assert.equal(r.situacao, 'hora_de_recomprar');
  assert.equal(Crm.calcularRecompra(c(['2027-01-01', '2027-01-15', '2027-01-29']), p, hoje).situacao, 'esfriando');
  assert.equal(Crm.calcularRecompra(c(['2026-10-01', '2026-10-15']), p, hoje).situacao, 'inativo');
});

test('Carteira e rotina (8.1 e 8.6): carteira é da vendedora; ela assume cliente sem dono, não o de outra; rotina mostra recompra e orçamento parado', async () => {
  const { env, jow, karen, dani, ana, bia } = await base();
  await Crm.atribuirCliente(env, karen, ana.id);
  await assert.rejects(() => Crm.atribuirCliente(env, dani, ana.id), /outra vendedora/);
  await assert.rejects(() => Crm.atribuirCliente(env, karen, bia.id, { vendedor_id: dani.id }), /gestão distribui/);
  await Crm.atribuirCliente(env, jow, bia.id, { vendedor_id: dani.id });

  for (const d of [42, 28, 14]) await compraEm(env, karen, ana.id, d);
  const cart = await Crm.carteira(env, karen, new URLSearchParams('minha=1'));
  assert.deepEqual(cart.clientes.map((c) => c.nome), ['Ana Eventos'], 'Karen não vê o cliente da Dani');
  assert.equal(cart.clientes[0].situacao, 'hora_de_recomprar');
  assert.ok(cart.clientes[0].valor_12m > 0);

  const orc = await Vnd.criarVenda(env, karen, { cliente_id: ana.id, chave_idempotencia: chave(), como_orcamento: true, itens: [{ tipo: 'produto', referencia: LATEX_PCT, quantidade: 2 }] });
  await env.DB.prepare(`UPDATE vendas SET criado_em = datetime('now','-5 days') WHERE id = ?`).bind(orc.id).run();
  const rot = await Crm.rotina(env, karen);
  assert.equal(rot.recompras[0].nome, 'Ana Eventos');
  assert.equal(rot.orcamentos_sem_resposta[0].numero, orc.numero);
});

test('Funil (8.3): exige próxima ação; lead repetido é barrado; perda pede motivo; venda fechada vira ganha', async () => {
  const { env, karen, dani, ana } = await base();
  await assert.rejects(() => Crm.criarOportunidade(env, karen, { lead_nome: 'Buffet Sol', lead_telefone: '41 98888-7777' }), /próxima ação/);
  const amanha = somarDias(hojeBR(), 1);
  const op = await Crm.criarOportunidade(env, karen, { lead_nome: 'Buffet Sol', lead_telefone: '41 98888-7777', lead_origem: 'Instagram', valor_estimado: 1500, proxima_acao: 'Ligar', proxima_acao_em: amanha });
  await assert.rejects(() => Crm.criarOportunidade(env, dani, { lead_nome: 'Buffet do Sol', lead_telefone: '(41) 98888-7777', proxima_acao: 'x', proxima_acao_em: amanha }), /Já existe/);
  await assert.rejects(() => Crm.moverOportunidade(env, dani, op.id, { etapa: 'qualificado' }), /outra vendedora/);
  await Crm.registrarAtividade(env, karen, { oportunidade_id: op.id, canal: 'whatsapp', resultado: 'Pediu orçamento de arco', retorno_em: amanha });
  assert.equal((await Crm.detalheOportunidade(env, karen, op.id)).etapa, 'tentativa_contato');
  await assert.rejects(() => Crm.moverOportunidade(env, karen, op.id, { etapa: 'perdida' }), /motivo da perda/);
  await Crm.moverOportunidade(env, karen, op.id, { etapa: 'perdida', motivo_perda: 'preco' });
  const f = await Crm.funil(env, karen);
  assert.equal(f.motivos_perda.preco, 1);

  const op2 = await Crm.criarOportunidade(env, karen, { cliente_id: ana.id, proxima_acao: 'Enviar orçamento', proxima_acao_em: amanha });
  await Vnd.criarVenda(env, karen, { cliente_id: ana.id, chave_idempotencia: chave(), itens: [{ tipo: 'produto', referencia: LATEX_PCT, quantidade: 1 }] });
  assert.equal((await Crm.detalheOportunidade(env, karen, op2.id)).etapa, 'ganha', 'pedido confirmado fecha a oportunidade');
  assert.equal((await Crm.funil(env, karen)).conversao_pct, 50);
});

test('Metas (8.6): só a gestão define; progresso vem dos pedidos confirmados, com projeção', async () => {
  const { env, jow, karen, ana } = await base();
  const mes = hojeBR().slice(0, 7);
  await assert.rejects(() => Crm.salvarMeta(env, karen, { mes, valor: 1000 }), /gestão/);
  await Crm.salvarMeta(env, jow, { mes, usuario_id: karen.id, valor: 10000 });
  await Crm.salvarMeta(env, jow, { mes, usuario_id: karen.id, categoria: 'pedidos', valor: 10 });
  const v = await Vnd.criarVenda(env, karen, { cliente_id: ana.id, chave_idempotencia: chave(), itens: [{ tipo: 'produto', referencia: LATEX_PCT, quantidade: 2 }] });
  const m = await Crm.progressoMetas(env, karen);
  const tot = m.metas.find((x) => x.categoria === 'total');
  assert.equal(tot.realizado, v.total);
  assert.equal(m.metas.find((x) => x.categoria === 'pedidos').realizado, 1);
  assert.ok(tot.projecao >= tot.realizado);
  assert.match(tot.origem, /Play OS/);
});
