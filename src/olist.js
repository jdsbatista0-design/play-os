// Olist ERP (antigo Tiny), API v2.
// POST https://api.tiny.com.br/api2/<serviço>.php com token e formato=json.
// O token fica no banco (parametros.olist_token), cadastrado pela gestão; nunca volta para o navegador.
// Plano Crescer: 30 consultas por minuto. "Nenhum registro" (código 20) vira lista vazia.

import { Erro, params } from './util.js';

const BASE = 'https://api.tiny.com.br/api2';

export async function token(env) {
  const p = await params(env);
  return p.olist_token || env.OLIST_TOKEN || '';
}

export async function ligado(env) { return !!(await token(env)); }

export async function chamar(env, servico, parametros = {}, tk) {
  tk = tk || await token(env);
  if (!tk) throw new Erro(400, 'O Olist ainda não está ligado. A gestão liga em Configurações → Integração com o Olist.');
  const corpo = new URLSearchParams({ token: tk, formato: 'json' });
  for (const [k, v] of Object.entries(parametros)) if (v !== undefined && v !== null && (v !== '' || k === 'pesquisa')) corpo.set(k, String(v));
  let r;
  try {
    r = await fetch(`${env.OLIST_URL || BASE}/${servico}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: corpo.toString(),
    });
  } catch {
    throw new Erro(502, 'O Olist não respondeu. Tente de novo em instantes.');
  }
  if (r.status === 429) throw new Erro(429, 'Limite de consultas do plano do Olist atingido. Espere um minuto.');
  let j;
  try { j = await r.json(); } catch { throw new Erro(502, 'O Olist respondeu algo inesperado.'); }
  const ret = j && j.retorno ? j.retorno : {};
  if (ret.status === 'Erro') {
    const cod = Number(ret.codigo_erro);
    if (cod === 20) return { ...ret, vazio: true };
    if (cod === 2) throw new Erro(400, 'Token do Olist inválido. Confira em Configurações → Integração com o Olist.');
    if (cod === 6) throw new Erro(429, 'Limite de consultas do plano do Olist atingido. Espere um minuto.');
    const msg = (ret.erros || []).map((e) => e.erro || e).join('; ') || 'erro desconhecido';
    throw new Erro(502, `O Olist recusou a consulta: ${msg}`);
  }
  return ret;
}

const lista = (v, chave) => (Array.isArray(v) ? v.map((x) => (x && x[chave]) || x).filter(Boolean) : []);
const n = (v) => { const x = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(x) ? x : 0; };

export async function buscarContatos(env, termo) {
  const ret = await chamar(env, 'contatos.pesquisa.php', { pesquisa: termo, situacao: 'Ativo' });
  return lista(ret.contatos, 'contato').slice(0, 15).map(contatoLimpo);
}

export async function obterContato(env, id) {
  const ret = await chamar(env, 'contato.obter.php', { id });
  if (ret.vazio || !ret.contato) throw new Erro(404, 'Cliente não encontrado no Olist.');
  return contatoLimpo(ret.contato);
}

function contatoLimpo(c) {
  return {
    olist_id: String(c.id),
    nome: String(c.nome || c.fantasia || '').trim(),
    documento: String(c.cpf_cnpj || '').replace(/\D/g, '') || null,
    telefone: String(c.celular || c.fone || '').replace(/\D/g, '') || null,
    tipo_pessoa: c.tipo_pessoa || null,
    cidade: c.cidade || null,
  };
}

export async function buscarProdutos(env, termo) {
  const ret = await chamar(env, 'produtos.pesquisa.php', { pesquisa: termo, situacao: 'A' });
  return lista(ret.produtos, 'produto').filter((p) => p.tipoVariacao !== 'P').slice(0, 20).map(produtoLimpo);
}

export async function listarProdutosPagina(env, pagina = 1) {
  const ret = await chamar(env, 'produtos.pesquisa.php', { pesquisa: '', situacao: 'A', pagina });
  if (ret.vazio) return { produtos: [], paginas: 0 };
  return {
    paginas: Number(ret.numero_paginas || 1),
    produtos: lista(ret.produtos, 'produto').filter((p) => p.tipoVariacao !== 'P').map(produtoLimpo),
  };
}

export async function obterProduto(env, id) {
  const ret = await chamar(env, 'produto.obter.php', { id });
  if (ret.vazio || !ret.produto) throw new Erro(404, 'Produto não encontrado no Olist.');
  return produtoLimpo(ret.produto);
}

// Consulta o saldo atual de estoque de um produto no Olist (usado na conciliação de gás).
export async function obterEstoque(env, id) {
  const ret = await chamar(env, 'produto.obter.estoque.php', { id });
  if (ret.vazio || !ret.produto) throw new Erro(404, 'Estoque do produto não encontrado no Olist.');
  const p = ret.produto;
  return {
    olist_id: String(p.id || id),
    codigo: p.codigo || null,
    nome: String(p.nome || '').trim(),
    saldo: p.saldo != null ? n(p.saldo) : 0,
    reservado: p.saldoReservado != null ? n(p.saldoReservado) : 0,
    disponivel: p.saldo != null ? n(p.saldo) - (p.saldoReservado != null ? n(p.saldoReservado) : 0) : 0,
  };
}

function produtoLimpo(p) {
  const emb = detectarEmbalagem(p.nome, p.unidade, p.unidade_por_caixa);
  return {
    olist_id: String(p.id),
    codigo: p.codigo || null,
    nome: String(p.nome || '').trim(),
    preco: n(p.preco),
    unidade: (p.unidade || 'un').toLowerCase(),
    pacote_qtd: emb.qtd,
    unidade_uso: emb.unidade,
    pacote_confirmado: emb.confirmado ? 1 : 0,
    categoria: categoriaPeloNome(p.nome),
  };
}

// Detecta embalagem real (pct → uni, rolo → m, confete → g, líquido → ml) com regras calibradas nos 6.460 produtos da Play Balão.
export function detectarEmbalagem(nome, unidadeOlist = 'un', unidadePorCaixa = 0) {
  const unOlist = String(unidadeOlist || 'un').trim().toLowerCase();
  const cont = conteudoNoNome(nome);
  if (cont && cont.qtd > 0) return { qtd: cont.qtd, unidade: cont.unidade, confirmado: true };
  const qUn = qtdNoNome(nome);
  if (qUn > 0) return { qtd: qUn, unidade: 'un', confirmado: true };
  const cx = n(unidadePorCaixa);
  if (cx > 1) return { qtd: cx, unidade: 'un', confirmado: true };
  if (['pct', 'pc', 'cx', 'kit', 'rl'].includes(unOlist)) {
    return { qtd: 1, unidade: unOlist === 'rl' ? 'm' : 'un', confirmado: false };
  }
  return { qtd: 1, unidade: unOlist === 'g' ? 'g' : unOlist === 'kg' ? 'g' : 'un', confirmado: true };
}

export function conteudoNoNome(nome) {
  const s = String(nome || '').toLowerCase().replace(',', '.');
  let m = s.match(/\b(\d+(?:\.\d+)?)\s*(ml|l|lt|litros?)\b/);
  if (m) return { qtd: Math.round(Number(m[1]) * (m[2] === 'ml' ? 1 : 1000)), unidade: 'ml' };
  m = s.match(/(?:c\s*\/\s*|com\s+|rolo\s+(?:c\s*\/\s*)?)(\d+(?:\.\d+)?)\s*(m|mt|mts|metros?)\b/) || s.match(/\b(\d+(?:\.\d+)?)\s*(mt|mts|metros?)\b/);
  if (m) return { qtd: Number(m[1]), unidade: 'm' };
  m = s.match(/\b(\d+(?:\.\d+)?)\s*(g|gr|gramas?|kg)\b/);
  if (m) return { qtd: Math.round(Number(m[1]) * (m[2] === 'kg' ? 1000 : 1)), unidade: 'g' };
  return null;
}

export function qtdNoNome(nome) {
  const s = String(nome || '').toLowerCase();
  const m = s.match(/(?:pct|pc|pacote|pac|c\s*\/|com|cx|caixa)\.?\s*(?:com\s*)?(\d{1,4})(?!\s*(?:cm|mm|m\b|mt|mts|g\b|gr|kg|ml|l\b|lt|"))/i)
    || s.match(/\b(\d{1,4})\s*(?:un|und|unid|unidades|pcs|pçs|baloes|balões)\b/i);
  return m ? Number(m[1]) : 0;
}

export function categoriaPeloNome(nome) {
  const s = String(nome || '').toLowerCase();
  if (/h[eé]lio|\bg[aá]s\b|cilindro/.test(s)) return 'gas';
  if (/bubble|bolha/.test(s)) return 'bubble';
  if (/metaliz|foil|microfoil|letra|n[uú]mero/.test(s)) return 'foil';
  if (/l[aá]tex|bal[aã]o|sempertex|s[aã]o roque|joy|kalisan|qualatex|belbal|tuftex/.test(s)) return 'latex';
  if (/fita|fitilho|peso|cola|hi-?float|shine|vareta|cortiça|barbante/.test(s)) return 'acessorio';
  if (/estrutura|arco|base|suporte|painel/.test(s)) return 'estrutura';
  return 'outro';
}

export async function buscarPedido(env, numero) {
  const ret = await chamar(env, 'pedidos.pesquisa.php', { numero });
  const p = lista(ret.pedidos, 'pedido').find((x) => String(x.numero) === String(numero));
  if (!p) return null;
  return { olist_id: String(p.id), numero: String(p.numero), data: p.data_pedido, cliente: p.nome, valor: n(p.valor), situacao: p.situacao, vendedor: p.nome_vendedor || null };
}

export async function testar(env, tk) {
  await chamar(env, 'contatos.pesquisa.php', { pesquisa: 'a' }, tk);
  return { ok: true };
}

export async function obterPedido(env, id) {
  const ret = await chamar(env, 'pedido.obter.php', { id });
  if (ret.vazio || !ret.pedido) throw new Erro(404, 'Pedido não encontrado no Olist.');
  const p = ret.pedido;
  const c = p.cliente || {};
  const e = p.endereco_entrega || null;
  const end = (x) => x ? [[x.endereco, x.numero].filter(Boolean).join(', '), x.complemento, x.bairro, [x.cidade, x.uf].filter(Boolean).join('/')].filter(Boolean).join(' · ') : '';
  const iso = (d) => { const m = String(d || '').match(/^(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
  return {
    olist_id: String(p.id),
    numero: String(p.numero),
    data_pedido: iso(p.data_pedido),
    data_prevista: iso(p.data_prevista),
    situacao: p.situacao || null,
    obs: p.obs || null,
    obs_interna: p.obs_interna || null,
    forma_envio: p.forma_envio || null,
    tem_endereco_entrega: !!(e && (e.endereco || e.cep)),
    total: n(p.total_pedido),
    vendedor: p.nome_vendedor || null,
    cliente: {
      nome: String(c.nome || '').trim(),
      documento: String(c.cpf_cnpj || '').replace(/\D/g, '') || null,
      telefone: String(c.fone || '').replace(/\D/g, '') || null,
      codigo: c.codigo || null,
      endereco: end(c),
    },
    endereco_entrega: end(e) || end(c),
    itens: lista(p.itens, 'item').map((i, k) => ({
      olist_produto_id: i.id_produto != null ? String(i.id_produto) : null,
      codigo: i.codigo || null,
      descricao: String(i.descricao || '').trim(),
      unidade: i.unidade || 'UN',
      quantidade: n(i.quantidade),
      valor_unitario: n(i.valor_unitario),
      ordem: k,
    })),
  };
}

const M3 = { '0,5': 'K50', '0,50': 'K50', '1,0': 'G', '1,00': 'G', '1,5': 'PC', '1,50': 'PC', '2,2': 'PP', '2,20': 'PP', '2,8': 'Q', '2,80': 'Q', '5,3': 'R', '5,30': 'R', '7,8': 'T', '7,80': 'T' };
export function classificarItem(descricao) {
  const s = String(descricao || '').toLowerCase().replace(/\./g, ',');
  if (/decora|arco|arranjo|pegue e monte|painel de bal/.test(s)) return { tipo: 'decoracao' };
  if (!/h[eé]lio|\bg[aá]s\b|cilindro|recarga/.test(s)) return { tipo: 'produto' };
  if (/^\s*bal[aã]o|\bcom g[aá]s|c\/\s*g[aá]s|inflad|enchiment/.test(s) && !/cilindro|recarga|kit\s*50|m3|m³/.test(s)) return { tipo: 'produto' };
  const m = s.match(/(\d,\d{1,2})\s*(m3|m³)?/);
  if (m && M3[m[1]]) return { tipo: 'gas', cilindro_tipo: M3[m[1]] };
  if (/kit\s*50/.test(s)) return { tipo: 'gas', cilindro_tipo: 'K50' };
  const t = s.match(/(?:cilindro|tamanho|tam\.?)\s+(pc|pp|g|q|r|t)\b/) || s.match(/\b(pc|pp)\b/);
  if (t) return { tipo: 'gas', cilindro_tipo: t[1].toUpperCase() };
  return { tipo: 'gas', cilindro_tipo: null };
}

export async function pesquisarPedidos(env, dataInicial, pagina = 1) {
  const ret = await chamar(env, 'pedidos.pesquisa.php', { dataInicial, pagina });
  if (ret.vazio) return { pedidos: [], paginas: 0 };
  return {
    paginas: Number(ret.numero_paginas || 1),
    pedidos: lista(ret.pedidos, 'pedido').map((x) => ({ olist_id: String(x.id), numero: String(x.numero), situacao: String(x.situacao || ''), data: x.data_pedido })),
  };
}

// Lança no estoque do Olist: S = saída, E = entrada (estorno), B = balanço (define saldo exato).
export async function lancarEstoque(env, idProduto, tipo, quantidade, observacoes) {
  const estoque = { estoque: { idProduto: String(idProduto), tipo, quantidade: Number(quantidade.toFixed(4)), observacoes: String(observacoes || '').slice(0, 100) } };
  const ret = await chamar(env, 'produto.atualizar.estoque.php', { estoque: JSON.stringify(estoque) });
  const reg = (Array.isArray(ret.registros) ? ret.registros : []).map((x) => x.registro || x)[0] || {};
  if (reg.status === 'Erro') throw new Erro(502, `O Olist recusou a movimentação: ${(reg.erros || []).map((e) => e.erro || e).join('; ') || 'erro desconhecido'}`);
  return { id: reg.id != null ? String(reg.id) : null, saldo: reg.saldoEstoque != null ? n(reg.saldoEstoque) : null };
}
