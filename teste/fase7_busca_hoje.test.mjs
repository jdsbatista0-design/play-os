// Fase 7 da reestruturação (29/12/2026): busca global ampliada e Hoje juntando o que veio das telas novas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepararEquipe, ENDERECO, importarWorker } from './_ambiente.mjs';
import * as Cli from '../src/clientes_custodia.js';
import * as Vnd from '../src/vendas.js';
import * as Tar from '../src/tarefas.js';
import * as OS from '../src/os.js';
import { hojeBR, somarDias } from '../src/regras.js';

const LATEX_PCT = '231211';
let seq = 0;
const chave = () => `f7-${Date.now()}-${++seq}`;

async function sessoes(env) {
  const { hashSenha, entrar, cookieSessao } = await import('../src/acesso.js');
  const { hash, sal } = await hashSenha('teste1234');
  const ck = {};
  for (const [slug, funcao] of [['mont', 'montagem'], ['mot', 'motorista'], ['vend', 'vendas']]) {
    await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, funcao, perfil, ativo) VALUES (?,?,?,?,?,?,1)`).bind(slug, `${slug}@t.local`, hash, sal, funcao, 'operacao').run();
    ck[slug] = cookieSessao((await entrar(env, `${slug}@t.local`, 'teste1234', '127.0.0.1')).token, new Request('https://play-os.test/')).split(';')[0];
  }
  return ck;
}

test('Busca global acha cliente por telefone e CPF, pedido novo e produto; quem não pode não vê cliente', async () => {
  const W = await importarWorker();
  const { env, jow, karen } = await prepararEquipe();
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Maria Festa', documento: '529.982.247-25', whatsapp: '(41) 99999-0001', ...ENDERECO });
  const v = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), itens: [{ tipo: 'produto', referencia: LATEX_PCT, quantidade: 1 }] });
  const ck = await sessoes(env);
  const buscar = async (termo, c) => (await W.default.fetch(new Request(`https://play-os.test/api/buscar?q=${encodeURIComponent(termo)}`, { headers: { cookie: c } }), env, {})).json();

  assert.ok((await buscar('999990001', ck.vend)).clientes.some((c) => c.id === cli.id), 'acha pelo telefone sem máscara');
  assert.ok((await buscar('52998224725', ck.vend)).clientes.some((c) => c.id === cli.id), 'acha pelo CPF sem pontos');
  const porPedido = await buscar(v.numero, ck.vend);
  assert.equal(porPedido.pedidos[0]?.id, v.id, 'acha o pedido novo pelo número');
  assert.ok((await buscar('Maria', ck.vend)).pedidos.some((p) => p.id === v.id), 'acha o pedido pelo nome do cliente');
  assert.ok((await buscar(LATEX_PCT, ck.vend)).produtos.length >= 1, 'acha o produto pelo SKU');

  const mont = await buscar('Maria', ck.mont);
  assert.equal(mont.clientes.length, 0, 'montagem não recebe clientes');
  assert.equal(mont.pedidos.length, 0, 'montagem não recebe pedidos');
  assert.equal(mont.orcamentos.length, 0, 'montagem não recebe orçamentos com nome de cliente');
  const mot = await buscar('Maria', ck.mot);
  assert.equal(mot.clientes.length + mot.contratos.length + mot.pedidos.length, 0, 'motorista só busca cilindro');
});

test('Hoje mostra pedido atrasado, tarefa parada, decisões e retorno do comercial para quem resolve', async () => {
  const { env, jow, karen, alvaro } = await prepararEquipe();
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Maria Festa', documento: '529.982.247-25', whatsapp: '41999990001', ...ENDERECO });
  const atras = await Vnd.criarVenda(env, karen, { cliente_id: cli.id, chave_idempotencia: chave(), entrega: { modo: 'entrega_play', data: hojeBR() }, itens: [{ tipo: 'produto', referencia: LATEX_PCT, quantidade: 1 }] });
  for (const s of ['UPDATE vendas SET entrega_data = ? WHERE id = ?', 'UPDATE tarefas SET prazo = ? WHERE venda_id = ?']) await env.DB.prepare(s).bind(somarDias(hojeBR(), -1), atras.id).run(); // venceu ontem
  await Tar.agir(env, alvaro, atras.tarefas.find((t) => t.setor === 'separacao').id, { acao: 'aguardar', motivo: 'Falta a cor no estoque' });
  await env.DB.prepare(`INSERT INTO aprovacoes (tipo, status, motivo, solicitante_id, impacto_valor) VALUES ('desconto','pendente','Cliente antigo',?,30)`).bind(karen.id).run();
  await env.DB.prepare(`INSERT INTO crm_oportunidades (cliente_id, vendedor_id, etapa, proxima_acao, proxima_acao_em) VALUES (?,?,'qualificado','Ligar sobre o aniversário',?)`).bind(cli.id, karen.id, hojeBR()).run();

  const g = await OS.centralHoje(env, jow);
  const tipos = new Set(g.itens.map((i) => i.tipo));
  for (const t of ['pedido_atrasado', 'tarefa_parada', 'aprovacoes', 'followup']) assert.ok(tipos.has(t), `a gestão vê ${t}`);
  assert.equal(g.itens.find((i) => i.tipo === 'pedido_atrasado').nivel, 'agora');
  const k = await OS.centralHoje(env, karen);
  assert.ok(k.itens.some((i) => i.tipo === 'followup'), 'a vendedora vê o próprio retorno');
  assert.ok(!k.itens.some((i) => i.tipo === 'aprovacoes'), 'a vendedora não vê a fila de decisões da gestão');
});
