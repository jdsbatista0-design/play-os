// Pedidos em todas as etapas (orçamento, aprovação, separação, balcão, rota, cancelado), para o robô clicar.
import * as Vnd from '../../src/vendas.js';
import * as Tar from '../../src/tarefas.js';
import * as Est from '../../src/estoque.js';
import * as Com from '../../src/comercial.js';
import * as Cli from '../../src/clientes_custodia.js';
import * as Crm from '../../src/crm.js';
import { cpf } from './situacoes.mjs';
import { hojeBR, somarDias } from '../../src/regras.js';

export async function criarVendas(env) {
  const user = async (f) => { const r = await env.DB.prepare(`SELECT * FROM usuarios WHERE funcao = ? LIMIT 1`).bind(f).first(); return { ...r, gestao: r.perfil === 'gestao' }; };
  const G = await user('gestao'), K = await user('vendas'), A = await user('estoque'), H = hojeBR();
  await env.DB.prepare(`UPDATE cilindro_tipos SET preco_final = round(m3 * 400, 2), preco_especial = round(m3 * 330, 2)`).run();
  await env.DB.prepare(`INSERT OR REPLACE INTO gestor_itens (codigo, nome, unidade, custo, preco, saldo, minimo, marca) VALUES ('231211','BALÃO LATEX LILÁS','PCT',20,40,30,1,'X'),('251586','BALÃO METALIZADO 17 ESTRELA ROSA OURO','UNI',5.8,10.7,3413,0,'CTI'),('990001','VELA NUMERO 5 DOURADA','UNI',3,8.5,12,20,'X'),('990002','FITA CETIM','UNI',3,8.5,-4,0,'X')`).run();
  await Est.importarDoGestor(env, G);
  await Com.salvarRegras(env, G, { flex: { simulacao: false, credito_apos_pagamento: false } });
  await Com.ajusteManualFlex(env, G, { vendedor_id: K.id, valor: 40, motivo: 'Saldo inicial de teste' });
  const e = { rua: 'Rua Um', numero: '10', bairro: 'Centro', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil', cep: '80000-000' };
  const cli = async (nome, tel, doc, tipo) => { const r = await Cli.salvarClienteCustodia(env, G, null, { nome, whatsapp: tel, documento: doc, tipo, ignorar_duplicidade: true, ...e }); await env.DB.prepare(`UPDATE clientes SET vendedor_id = ? WHERE id = ?`).bind(K.id, r.id).run(); return r.id; };
  const loja = await cli('Loja Alegria Venda', '41988887771', cpf(501), 'revenda'), pessoa = await cli('Bruna Festa Venda', '41988887772', cpf(502), 'consumidor');
  let n = 0;
  const vende = (u, cliente_id, itens, x = {}) => Vnd.criarVenda(env, u, { cliente_id, chave_idempotencia: `robo-${++n}`, itens, ...x });
  const lat = (q = 1, x = {}) => ({ tipo: 'produto', referencia: '231211', quantidade: q, ...x }), met = (x = {}) => ({ tipo: 'produto', referencia: '251586', quantidade: 10, ...x });
  const gas = (x = {}) => ({ tipo: 'gas', capacidade: 'G', modalidade_gas: 'comodato', quantidade: 1, ...x });
  const pix = (valor) => ({ pagamentos: [{ forma: 'pix', valor }] });
  const conclui = async (v, s, u = A) => { const t = (await Vnd.detalheVenda(env, G, v.id)).tarefas.find((x) => x.setor === s && x.status !== 'concluida'); if (t) await Tar.agir(env, u, t.id, { acao: 'concluir' }); };
  await vende(K, loja, [lat(2)], { como_orcamento: true, validade: somarDias(H, 5) });
  await vende(K, loja, [met({ desconto_pct: 25 })]);
  await vende(K, pessoa, [lat()], { pagamentos: [{ forma: 'boleto', valor: 10, vencimento: somarDias(H, 10) }] });
  await vende(K, loja, [lat(), met()], pix(100));
  await vende(K, loja, [gas({ prazo: 'longo' }), gas()], { entrega: { modo: 'entrega_play', data: H, hora: '15:00' } });
  const sep = await vende(K, loja, [lat()], pix(10)); await conclui(sep, 'separacao');
  const rua = await vende(K, loja, [met()], { entrega: { modo: 'entrega_play', data: H } }); await conclui(rua, 'separacao');
  const pronto = await vende(K, pessoa, [lat()], pix(10)); await conclui(pronto, 'separacao'); await conclui(pronto, 'expedicao', K);
  const canc = await vende(K, loja, [lat()]); await conclui(canc, 'separacao'); await Vnd.cancelarVenda(env, K, canc.id, { motivo: 'Cliente desistiu' });
  const dec = await env.DB.prepare(`SELECT codigo FROM catalogo_modelos WHERE ativo = 1 AND itens_json LIKE '%codigo_sku%' LIMIT 1`).first('codigo') || 'DEC-234';
  const arco = await vende(K, pessoa, [{ tipo: 'decoracao', referencia: dec, quantidade: 1, config: { texto: 'Lia 5 anos' } }], { entrega: { modo: 'entrega_play', data: H } });
  await vende(K, pessoa, [{ tipo: 'decoracao', referencia: dec, quantidade: 1 }]).then((v) => conclui(v, 'separacao'));
  await conclui(arco, 'separacao');
  await Com.pedirTabelaEspecial(env, K, loja, { provas: [{ tipo: 'fachada', ref: 'foto na pasta' }, { tipo: 'rede', ref: '@alegria' }] });
  await Crm.criarOportunidade(env, K, { lead_nome: 'Buffet Novo', lead_telefone: '41977776666', proxima_acao: 'Ligar', proxima_acao_em: H });
  await Crm.salvarMeta(env, G, { mes: H.slice(0, 7), valor: 80000, usuario_id: K.id });
}
