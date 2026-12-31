// Regras comerciais da vendedora e do cliente: FLEX (conta corrente de negociação), comissão por faixa e crédito.
// FLEX e comissão são independentes: a comissão remunera o faturamento; o FLEX dá poder de negociar e nunca vira dinheiro.
// Todos os números ficam em `parametros` e só a gestão muda, na Central de Pricing.
import { Erro, params, limparCacheParams } from './util.js';
import { registrar, pode } from './acesso.js';
import { hojeBR, somarDias, diasEntre, num, round2 } from './regras.js';

export const CATEGORIAS_FLEX = {
  gas: 'Gás hélio', latex: 'Balões látex', metalizado: 'Metalizados', bubble: 'Bubble e bolhas', acessorio: 'Acessórios',
  arranjo: 'Arranjos', decoracao: 'Decorações', servico: 'Personalização, montagem e serviços', frete: 'Frete',
};
export const REGRAS_PADRAO = {
  flex: {
    ligado: true, simulacao: true, validade_dias: 90, margem_minima_pct: 20, acrescimo_max_pct: 10, credito_apos_pagamento: true,
    categorias: {
      gas: { gera: 2, max: 5 }, latex: { gera: 5, max: 10, max_especial: 0 }, metalizado: { gera: 5, max: 10 }, bubble: { gera: 5, max: 10, max_especial: 0 }, acessorio: { gera: 5, max: 10 },
      arranjo: { gera: 5, max: 10 }, decoracao: { gera: 5, max: 10 }, servico: { gera: 0, max: 0 }, frete: { gera: 0, max: 0 },
    },
  },
  comissao: { progressiva: false, faixas: [{ de: 0, pct: 0.5 }, { de: 65000, pct: 1 }, { de: 80000, pct: 1.5 }, { de: 100000, pct: 2 }, { de: 150000, pct: 2.5 }] },
  credito: { min_compras: 3, janela_meses: 6, fator_limite: 1, dias_recorrente: 14, dias_empresa: 28, bloqueia_atraso: true, bloqueia_diaria: true },
};

export const reais = (v) => `R$ ${Number(v).toFixed(2).replace('.', ',')}`;
const lerJson = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };
export async function regrasComerciais(env) {
  const p = await params(env);
  const f = lerJson(p.regras_flex) || {}, c = lerJson(p.regras_comissao) || {}, k = lerJson(p.regras_credito) || {};
  return {
    flex: { ...REGRAS_PADRAO.flex, ...f, categorias: Object.fromEntries(Object.entries({ ...REGRAS_PADRAO.flex.categorias, ...(f.categorias || {}) }).map(([k, x]) => [k, { ...REGRAS_PADRAO.flex.categorias[k], ...x }])) },
    comissao: { ...REGRAS_PADRAO.comissao, ...c },
    credito: { ...REGRAS_PADRAO.credito, ...k },
    reposicao_cilindro: num(p.reposicao_cilindro ?? 2500),
  };
}

function numero(v, min, max, nome) {
  const n = Number(v);
  if (v === '' || v === null || v === undefined || !Number.isFinite(n) || n < min || n > max) throw new Erro(400, `${nome}: informe um valor de ${min} a ${max}.`);
  return round2(n);
}
export async function salvarRegras(env, u, b = {}) {
  if (!u?.gestao) throw new Erro(403, 'Só a gestão muda as regras comerciais.');
  const antes = await regrasComerciais(env), novo = {};
  if (b.flex) {
    const f = { ...antes.flex, ...b.flex }, cats = {};
    for (const [k, nome] of Object.entries(CATEGORIAS_FLEX)) {
      const x = { ...antes.flex.categorias[k], ...(b.flex.categorias?.[k] || {}) };
      cats[k] = { gera: numero(x.gera, 0, 50, `${nome}: FLEX gerado`), max: numero(x.max, 0, 60, `${nome}: desconto máximo`), especial: numero(x.especial ?? 0, 0, 60, `${nome}: desconto da tabela especial`), max_especial: numero(x.max_especial ?? x.max, 0, 60, `${nome}: desconto máximo na tabela especial`) };
      if (cats[k].max < cats[k].gera) throw new Erro(400, `${nome}: o desconto máximo não pode ser menor que o FLEX gerado.`);
    }
    novo.regras_flex = { ligado: Boolean(f.ligado), simulacao: Boolean(f.simulacao), validade_dias: numero(f.validade_dias, 1, 730, 'Validade do saldo'), margem_minima_pct: numero(f.margem_minima_pct, 0, 90, 'Margem mínima'),
      acrescimo_max_pct: numero(f.acrescimo_max_pct, 0, 100, 'Acréscimo máximo'), credito_apos_pagamento: Boolean(f.credito_apos_pagamento), categorias: cats };
  }
  if (b.comissao) {
    const fx = (Array.isArray(b.comissao.faixas) ? b.comissao.faixas : []).map((x) => ({ de: numero(x.de, 0, 1e8, 'Faturamento da faixa'), pct: numero(x.pct, 0, 50, 'Comissão da faixa') })).sort((x, y) => x.de - y.de);
    if (!fx.length) throw new Erro(400, 'Informe ao menos uma faixa de comissão.');
    fx.forEach((x, i) => { if (i && (x.de === fx[i - 1].de || x.pct < fx[i - 1].pct)) throw new Erro(400, 'As faixas precisam subir: faturamento maior, comissão igual ou maior.'); });
    novo.regras_comissao = { progressiva: Boolean(b.comissao.progressiva ?? antes.comissao.progressiva), faixas: fx };
  }
  if (b.credito) {
    const c = { ...antes.credito, ...b.credito };
    novo.regras_credito = { min_compras: numero(c.min_compras, 1, 100, 'Compras pagas'), janela_meses: numero(c.janela_meses, 1, 36, 'Período analisado'), fator_limite: numero(c.fator_limite, 0, 20, 'Limite'),
      dias_recorrente: numero(c.dias_recorrente, 0, 180, 'Prazo do cliente recorrente'), dias_empresa: numero(c.dias_empresa, 0, 180, 'Prazo da empresa ou revenda'), bloqueia_atraso: Boolean(c.bloqueia_atraso), bloqueia_diaria: Boolean(c.bloqueia_diaria) };
  }
  const chaves = Object.keys(novo);
  if (!chaves.length) throw new Erro(400, 'Nada para salvar.');
  await env.DB.batch(chaves.map((k) => env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, JSON.stringify(novo[k]))));
  limparCacheParams(env);
  await registrar(env, u.id, 'regras_comerciais', chaves.join(', '), 'Regras comerciais atualizadas', { antes: JSON.stringify(antes), depois: JSON.stringify(novo) });
  return regrasComerciais(env);
}

// ---------- FLEX: três preços por produto ----------
export function categoriaFlex(tipo, categoria = '') {
  const c = String(categoria || '');
  if (tipo === 'gas') return 'gas';
  if (tipo === 'entrega') return 'frete';
  if (tipo === 'decoracao') return c === 'arranjo' || c === 'buque' || c === 'centro_mesa' ? 'arranjo' : 'decoracao';
  if (tipo === 'produto' || tipo === 'balao_cheio') return c.startsWith('latex') ? 'latex' : c === 'acessorio' ? 'acessorio' : c === 'bubble' || c === 'orbz' ? 'bubble' : 'metalizado';
  return 'servico';
}
// Tabela, referência (desconto que a empresa já aceita) e mínimo. O mínimo também respeita a margem sobre o custo.
// Quem já compra na tabela especial tem um teto próprio (max_especial), para os dois descontos não se somarem.
export function precosFlex(tabela, custo, cat, regras, especial = false) {
  const r = { ...(regras.categorias[cat] || { gera: 0, max: 0 }) };
  if (especial && r.max_especial != null) r.max = Math.min(r.max, r.max_especial);
  const pisoMargem = custo > 0 ? custo / (1 - regras.margem_minima_pct / 100) : 0;
  const minimo = round2(Math.min(tabela, Math.max(tabela * (1 - r.max / 100), pisoMargem)));
  const referencia = round2(Math.max(tabela * (1 - r.gera / 100), minimo));
  return { tabela: round2(tabela), referencia, minimo, limitado_pela_margem: pisoMargem > tabela * (1 - r.max / 100) };
}

// Extrato → saldo. Débito consome primeiro o crédito mais antigo; crédito vencido e não usado sai do saldo.
export function calcularFlex(movs, hoje = hojeBR()) {
  const lotes = []; let divida = 0, vencido = 0, gerado = 0, usado = 0, pendente = 0;
  const expirar = (dia) => { for (const l of lotes) if (l.resta > 0 && l.vence && l.vence < dia) { vencido = round2(vencido + l.resta); l.resta = 0; } };
  for (const m of [...movs].sort((a, b) => String(a.data).localeCompare(String(b.data)) || a.id - b.id)) {
    if (m.status === 'cancelado') continue;
    if (m.status === 'pendente') { pendente = round2(pendente + m.valor); continue; }
    expirar(m.data);
    if (m.valor > 0) {
      gerado = round2(gerado + m.valor);
      const paga = Math.min(divida, m.valor); divida = round2(divida - paga);
      lotes.push({ resta: round2(m.valor - paga), vence: m.expira_em, id: m.id });
    } else {
      let falta = -m.valor; usado = round2(usado + falta);
      for (const l of lotes) { const t = Math.min(l.resta, falta); l.resta = round2(l.resta - t); falta = round2(falta - t); if (!falta) break; }
      divida = round2(divida + falta);
    }
  }
  expirar(hoje);
  const vivos = lotes.filter((l) => l.resta > 0), limite = somarDias(hoje, 15);
  return { saldo: round2(vivos.reduce((s, l) => s + l.resta, 0) - divida), gerado, usado, vencido, pendente,
    vence_em_15_dias: round2(vivos.filter((l) => l.vence && l.vence <= limite).reduce((s, l) => s + l.resta, 0)) };
}
const movimentos = async (env, vendedorId) => (await env.DB.prepare(`
  SELECT m.*, v.numero venda_numero, c.nome cliente_nome, us.nome autor FROM flex_movimentos m LEFT JOIN vendas v ON v.id = m.venda_id LEFT JOIN clientes c ON c.id = v.cliente_id LEFT JOIN usuarios us ON us.id = m.criado_por
  WHERE m.vendedor_id = ? ORDER BY m.data, m.id`).bind(Number(vendedorId)).all()).results || [];
export const saldoFlex = async (env, vendedorId) => calcularFlex(await movimentos(env, vendedorId));

// A carteira é individual, de quem fez o pedido. Venda feita pela gestão não gera nem consome FLEX de ninguém.
export async function donoDoFlex(env, u, criadoPor = null) {
  const id = criadoPor ?? u?.id;
  const f = id ? await env.DB.prepare(`SELECT perfil, funcao FROM usuarios WHERE id = ?`).bind(id).first() : null;
  return f && f.perfil !== 'gestao' && f.funcao !== 'gestao' ? Number(id) : null;
}

// Fecha o pedido: um lançamento por venda, com o resultado de todos os itens.
export async function lancarFlex(env, u, v, itens) {
  const { flex } = await regrasComerciais(env);
  if (!flex.ligado) return null;
  if (await env.DB.prepare(`SELECT id FROM flex_movimentos WHERE venda_id = ? AND tipo = 'venda'`).bind(v.id).first()) return null;
  const valor = round2(itens.reduce((s, i) => s + (i.flex_ref_unit == null ? 0 : Number(i.total) - Number(i.flex_ref_unit) * Number(i.quantidade)), 0));
  const dono = await donoDoFlex(env, u, v.criado_por);
  if (!valor || !dono) return null;
  const pend = valor > 0 && flex.credito_apos_pagamento, hoje = hojeBR();
  await env.DB.prepare(`INSERT INTO flex_movimentos (vendedor_id, venda_id, tipo, valor, status, data, expira_em, detalhe, criado_por) VALUES (?,?,'venda',?,?,?,?,?,?)`)
    .bind(dono, v.id, valor, pend ? 'pendente' : 'liberado', hoje, valor > 0 ? somarDias(hoje, flex.validade_dias) : null,
      valor > 0 ? 'Vendeu acima do preço de referência' : 'Desconto acima do que a empresa já concede', u?.id || null).run();
  return valor;
}
// Pagou tudo: o crédito é liberado e a validade conta daí. Estornou: volta a pendente.
export async function ajustarFlexPorPagamento(env, vendaId) {
  const m = await env.DB.prepare(`SELECT m.*, v.total, v.status_comercial FROM flex_movimentos m JOIN vendas v ON v.id = m.venda_id WHERE m.venda_id = ? AND m.tipo = 'venda' AND m.valor > 0`).bind(Number(vendaId)).first();
  if (!m || m.status === 'cancelado') return;
  const { flex } = await regrasComerciais(env);
  if (!flex.credito_apos_pagamento) return;
  const pago = Number(await env.DB.prepare(`SELECT COALESCE(SUM(valor),0) s FROM venda_pagamentos WHERE venda_id = ? AND status = 'confirmado'`).bind(Number(vendaId)).first('s'));
  const quitado = pago >= Number(m.total) - 0.01, hoje = hojeBR();
  if (quitado && m.status === 'pendente') await env.DB.prepare(`UPDATE flex_movimentos SET status = 'liberado', data = ?, expira_em = ? WHERE id = ?`).bind(hoje, somarDias(hoje, flex.validade_dias), m.id).run();
  else if (!quitado && m.status === 'liberado') await env.DB.prepare(`UPDATE flex_movimentos SET status = 'pendente' WHERE id = ?`).bind(m.id).run();
}
// Cancelou: o crédito some e o débito volta. O lançamento original fica no extrato.
export async function estornarFlex(env, u, vendaId, motivo) {
  await env.DB.prepare(`UPDATE flex_movimentos SET status = 'cancelado', detalhe = trim(COALESCE(detalhe,'') || ' · estornado: ' || ?) WHERE venda_id = ? AND status != 'cancelado'`).bind(motivo || 'pedido cancelado', Number(vendaId)).run();
}
export async function ajusteManualFlex(env, u, b = {}) {
  if (!u?.gestao) throw new Erro(403, 'Só a gestão ajusta o FLEX.');
  const valor = round2(num(b.valor)), motivo = String(b.motivo || '').trim(), id = Number(b.vendedor_id);
  if (!valor || Math.abs(valor) > 100000) throw new Erro(400, 'Informe o valor do ajuste.');
  if (motivo.length < 4) throw new Erro(400, 'Informe o motivo do ajuste.');
  const v = await env.DB.prepare(`SELECT nome FROM usuarios WHERE id = ? AND ativo = 1`).bind(id).first();
  if (!v) throw new Erro(404, 'Vendedora não encontrada.');
  const { flex } = await regrasComerciais(env), hoje = hojeBR();
  await env.DB.prepare(`INSERT INTO flex_movimentos (vendedor_id, tipo, valor, status, data, expira_em, detalhe, criado_por) VALUES (?,'ajuste',?,'liberado',?,?,?,?)`)
    .bind(id, valor, hoje, valor > 0 ? somarDias(hoje, flex.validade_dias) : null, motivo, u.id).run();
  await registrar(env, u.id, 'flex_ajuste', v.nome, `${valor.toFixed(2)} · ${motivo}`);
  return { ok: true, ...(await saldoFlex(env, id)) };
}

// ---------- comissão ----------
// Padrão: a taxa da faixa vale sobre o mês inteiro. Progressiva: cada taxa vale só sobre a parte dentro da faixa.
export function calcularComissao(vendido, faixas, progressiva = false) {
  let atual = null, proxima = null;
  for (const f of faixas) { if (vendido >= f.de) atual = f; else { proxima = f; break; } }
  const pct = atual?.pct || 0;
  const valor = progressiva ? faixas.reduce((s, f, i) => s + Math.max(0, Math.min(vendido, faixas[i + 1]?.de ?? Infinity) - f.de) * f.pct / 100, 0) : vendido * pct / 100;
  return { pct, valor: round2(valor), proxima: proxima ? { de: proxima.de, pct: proxima.pct, falta: round2(proxima.de - vendido) } : null };
}

// Minha carteira comercial: cada vendedora vê a sua; a gestão vê todas.
export async function carteiraComercial(env, u, q = new URLSearchParams()) {
  if (!u?.gestao && !pode(u, 'crm')) throw new Erro(403, 'Sem acesso à carteira comercial.');
  const mes = /^\d{4}-\d{2}$/.test(q.get('mes') || '') ? q.get('mes') : hojeBR().slice(0, 7);
  const alvo = u.gestao ? Number(q.get('vendedor_id')) || null : u.id;
  const { comissao, flex } = await regrasComerciais(env);
  const pessoas = (await env.DB.prepare(`SELECT id, nome FROM usuarios WHERE ativo = 1 AND (? IS NULL OR id = ?) AND (id = ? OR funcao IN ('vendas','comercial') OR id IN (SELECT vendedor_id FROM flex_movimentos)) ORDER BY nome`).bind(alvo, alvo, alvo ?? 0).all()).results || [];
  const itens = [];
  for (const p of pessoas) {
    const v = await env.DB.prepare(`
      SELECT COUNT(*) pedidos, COALESCE(SUM(v.total),0) vendido, COALESCE(SUM(v.subtotal_tabela),0) tabela,
        COALESCE(SUM((SELECT COALESCE(SUM(pg.valor),0) FROM venda_pagamentos pg WHERE pg.venda_id = v.id AND pg.status = 'confirmado')),0) recebido
      FROM vendas v WHERE v.status_comercial = 'confirmado' AND v.vendedor_id = ? AND substr(date(COALESCE(v.confirmado_em, v.criado_em), '-3 hours'),1,7) = ?`).bind(p.id, mes).first();
    const c = calcularComissao(Number(v.vendido), comissao.faixas, comissao.progressiva), f = await saldoFlex(env, p.id);
    itens.push({ vendedor_id: p.id, nome: p.nome, pedidos: v.pedidos, faturamento: round2(v.vendido), recebido: round2(v.recebido),
      desconto_medio_pct: Number(v.tabela) > 0 ? round2((1 - Number(v.vendido) / Number(v.tabela)) * 100) : 0,
      comissao_pct: c.pct, comissao_prevista: c.valor, comissao_recebida: Number(v.vendido) > 0 ? round2(c.valor * Math.min(1, Number(v.recebido) / Number(v.vendido))) : 0, proxima_faixa: c.proxima, flex: f });
  }
  return { mes, itens, faixas: comissao.faixas, flex_ligado: flex.ligado, simulacao: flex.simulacao, validade_dias: flex.validade_dias };
}
export async function extratoFlex(env, u, vendedorId) {
  const id = Number(vendedorId) || u.id;
  if (!u?.gestao && id !== u.id) throw new Erro(403, 'A carteira FLEX é individual.');
  const m = await movimentos(env, id);
  return { saldo: calcularFlex(m), itens: m.reverse().slice(0, 200) };
}

// ---------- crédito do cliente ----------
export const A_PRAZO = ['boleto', 'faturado'];
export async function avaliarCredito(env, clienteId) {
  const c = await env.DB.prepare(`SELECT id, nome, tipo, bloqueado, credito_limite, credito_dias FROM clientes WHERE id = ?`).bind(Number(clienteId)).first();
  if (!c) throw new Erro(404, 'Cliente não encontrado.');
  const { credito: r, reposicao_cilindro } = await regrasComerciais(env), hoje = hojeBR();
  const desde = somarDias(hoje, -Math.round(r.janela_meses * 30.4));
  const [h, ab, atr, cils, diarias] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) n, COALESCE(SUM(v.total),0) s, MIN(date(v.confirmado_em,'-3 hours')) primeira FROM vendas v WHERE v.cliente_id = ? AND v.status_comercial = 'confirmado' AND date(v.confirmado_em,'-3 hours') >= ?
      AND (SELECT COALESCE(SUM(valor),0) FROM venda_pagamentos p WHERE p.venda_id = v.id AND p.status = 'confirmado') >= v.total - 0.01`).bind(c.id, desde).first(),
    env.DB.prepare(`SELECT COALESCE(SUM(p.valor),0) s FROM venda_pagamentos p JOIN vendas v ON v.id = p.venda_id WHERE v.cliente_id = ? AND v.status_comercial = 'confirmado' AND p.status = 'previsto' AND p.forma IN ('boleto','faturado')`).bind(c.id).first('s'),
    env.DB.prepare(`SELECT COUNT(*) n, COALESCE(SUM(p.valor),0) s, MIN(p.vencimento) desde FROM venda_pagamentos p JOIN vendas v ON v.id = p.venda_id WHERE v.cliente_id = ? AND v.status_comercial = 'confirmado' AND p.status = 'previsto' AND p.vencimento IS NOT NULL AND p.vencimento < ?`).bind(c.id, hoje).first(),
    env.DB.prepare(`SELECT COUNT(*) n FROM comodatos WHERE cliente_id = ? AND status = 'aberto'`).bind(c.id).first('n'),
    env.DB.prepare(`SELECT COUNT(*) n FROM comodatos WHERE cliente_id = ? AND regime != 'troca_livre' AND diaria_status IN ('aberta','cobrado') AND date(COALESCE(recolhido_em, devolvido_em, ?)) > date(entregue_em, '+' || (dias_livres + prorrogacao_dias + 2) || ' days')`).bind(c.id, hoje).first('n'),
  ]);
  const meses = h.primeira ? Math.max(1, Math.min(r.janela_meses, Math.ceil((diasEntre(h.primeira, hoje) + 1) / 30.4))) : 1;
  const media = round2(Number(h.s) / meses), usado = round2(Number(ab)), motivos = [];
  let nivel = 'a_vista', nome = 'À vista', dias = 0, limite = 0;
  if (c.credito_limite != null) { nivel = 'aprovado'; nome = 'Aprovado pela gestão'; dias = Number(c.credito_dias ?? r.dias_empresa); limite = Number(c.credito_limite); }
  else if (h.n >= r.min_compras) { nivel = 'recorrente'; nome = 'Recorrente'; dias = r.dias_recorrente; limite = round2(media * r.fator_limite); }
  else motivos.push(`${h.n} de ${r.min_compras} compras pagas nos últimos ${r.janela_meses} meses`);
  let bloqueado = false;
  if (Number(c.bloqueado) === 1) { bloqueado = true; motivos.push('Cliente bloqueado pela gestão'); }
  if (atr.n > 0 && r.bloqueia_atraso) { bloqueado = true; motivos.push(`${atr.n} pagamento(s) em atraso, R$ ${Number(atr.s).toFixed(2).replace('.', ',')}`); }
  if (diarias > 0 && r.bloqueia_diaria) { bloqueado = true; motivos.push(`${diarias} cilindro(s) com diária em aberto`); }
  const risco = bloqueado ? 'alto' : nivel === 'a_vista' || usado > limite * 0.8 ? 'medio' : 'baixo';
  return { cliente_id: c.id, nivel, nivel_nome: nome, bloqueado, risco, dias, limite, usado, disponivel: bloqueado ? 0 : round2(Math.max(0, limite - usado)),
    compras_pagas: h.n, media_mensal: media, atraso: round2(atr.s), cilindros: cils, valor_cilindros: round2(cils * reposicao_cilindro), motivos };
}
// O que o pedido pede de prazo cabe no crédito? Devolve o motivo quando não cabe.
export async function conferirCredito(env, clienteId, pags) {
  const prazo = (pags || []).filter((p) => A_PRAZO.includes(p.forma));
  if (!prazo.length) return null;
  const c = await avaliarCredito(env, clienteId), soma = round2(prazo.reduce((s, p) => s + Number(p.valor), 0)), hoje = hojeBR();
  if (prazo.some((p) => !p.vencimento)) throw new Erro(400, 'Informe o vencimento do boleto ou faturado.');
  const longe = Math.max(...prazo.map((p) => diasEntre(hoje, p.vencimento)));
  if (c.bloqueado) return `Crédito bloqueado: ${c.motivos.join('; ')}`;
  if (c.nivel === 'a_vista') return `Cliente ainda compra à vista: ${c.motivos.join('; ')}`;
  if (longe > c.dias) return `Prazo de ${longe} dias; o cliente tem até ${c.dias}`;
  if (soma > c.disponivel + 0.005) return `A prazo ${reais(soma)}; disponível ${reais(c.disponivel)}`;
  return null;
}
export async function definirCredito(env, u, clienteId, b = {}) {
  if (!u?.gestao) throw new Erro(403, 'Só a gestão define o crédito do cliente.');
  const automatico = b.automatico === true;
  const limite = automatico ? null : numero(b.limite, 0, 1e7, 'Limite'), dias = automatico ? null : numero(b.dias, 0, 180, 'Prazo em dias');
  const r = await env.DB.prepare(`UPDATE clientes SET credito_limite = ?, credito_dias = ? WHERE id = ?`).bind(limite, dias, Number(clienteId)).run();
  if (!r.meta.changes) throw new Erro(404, 'Cliente não encontrado.');
  await registrar(env, u.id, 'credito_definido', `cliente #${clienteId}`, automatico ? 'Voltou para a regra automática' : `Limite ${limite.toFixed(2)}, ${dias} dias`);
  return avaliarCredito(env, clienteId);
}

// ---------- tabela especial (lojista e decorador) ----------
export const PROVAS_TABELA = {
  cnpj_ramo: { nome: 'CNPJ com atividade de festa, decoração ou loja', forte: true },
  notas: { nome: '3 notas de compra do ramo nos últimos 90 dias', forte: true },
  fachada: { nome: 'Foto da fachada da loja', forte: false },
  rede: { nome: 'Rede social ou Google Meu Negócio ativo', forte: false },
  comprovante: { nome: 'Comprovante de venda presencial', forte: false },
};
const VALIDADE_TABELA_DIAS = 365, SEM_COMPRA_DIAS = 90;
// Tabela que vale hoje. A especial aprovada volta para a final quando vence ou após 90 dias sem compra.
export async function tabelaVigente(env, cliente) {
  if (cliente.tabela !== 'especial') return 'final';
  if (!cliente.tabela_validade) return 'especial';
  const hoje = hojeBR();
  let motivo = cliente.tabela_validade < hoje ? 'comprovação vencida' : null;
  if (!motivo) {
    const ultima = await env.DB.prepare(`SELECT MAX(date(confirmado_em,'-3 hours')) d FROM vendas WHERE cliente_id = ? AND status_comercial = 'confirmado'`).bind(cliente.id).first('d');
    const base = [ultima, cliente.tabela_aprovada_em].filter(Boolean).sort().pop();
    if (base && diasEntre(base, hoje) > SEM_COMPRA_DIAS) motivo = `${SEM_COMPRA_DIAS} dias sem compra`;
  }
  if (!motivo) return 'especial';
  await env.DB.prepare(`UPDATE clientes SET tabela = 'final', tabela_validade = NULL WHERE id = ?`).bind(cliente.id).run();
  await registrar(env, null, 'tabela_voltou_final', cliente.nome, motivo);
  cliente.tabela = 'final';
  return 'final';
}
export async function pedirTabelaEspecial(env, u, clienteId, b = {}) {
  if (!u?.gestao && !pode(u, 'vendas_criar')) throw new Erro(403, 'Sem permissão.');
  const c = await env.DB.prepare(`SELECT id, nome, tabela, documento_limpo FROM clientes WHERE id = ?`).bind(Number(clienteId)).first();
  if (!c) throw new Erro(404, 'Cliente não encontrado.');
  const provas = (Array.isArray(b.provas) ? b.provas : []).map((p) => ({ tipo: String(p.tipo), ref: String(p.ref || '').trim().slice(0, 500) })).filter((p) => PROVAS_TABELA[p.tipo]);
  if (new Set(provas.map((p) => p.tipo)).size !== provas.length) throw new Erro(400, 'Cada comprovação entra uma vez.');
  for (const p of provas) if (p.ref.length < 4) throw new Erro(400, `Informe os dados de: ${PROVAS_TABELA[p.tipo].nome}.`);
  if (provas.some((p) => p.tipo === 'cnpj_ramo') && c.documento_limpo?.length !== 14) throw new Erro(400, 'O cadastro do cliente não tem CNPJ. Atualize o cadastro ou use outra comprovação.');
  if (!provas.some((p) => PROVAS_TABELA[p.tipo].forte) && provas.length < 2) throw new Erro(400, 'Informe o CNPJ do ramo, as 3 notas de compra ou duas das outras comprovações.');
  if (await env.DB.prepare(`SELECT id FROM aprovacoes WHERE alvo_tabela = 'clientes' AND alvo_id = ? AND status IN ('pendente','esclarecimento') AND json_extract(solicitado_json,'$.acao') = 'tabela_especial'`).bind(c.id).first()) throw new Erro(409, 'Já existe um pedido de tabela especial em análise para este cliente.');
  const r = await env.DB.prepare(`INSERT INTO aprovacoes (tipo, alvo_tabela, alvo_id, original_json, solicitado_json, motivo, solicitante_id) VALUES ('liberacao_excepcional','clientes',?,?,?,?,?)`)
    .bind(c.id, JSON.stringify({ tabela: c.tabela || 'final' }), JSON.stringify({ acao: 'tabela_especial', provas }), `Tabela especial para ${c.nome}: ${provas.map((p) => `${PROVAS_TABELA[p.tipo].nome} (${p.ref})`).join('; ')}`, u.id).run();
  await registrar(env, u.id, 'tabela_especial_pedida', c.nome, provas.map((p) => p.tipo).join(', '));
  return { ok: true, id: r.meta.last_row_id };
}
export async function aplicarTabelaEspecial(env, u, clienteId) {
  const hoje = hojeBR();
  await env.DB.prepare(`UPDATE clientes SET tabela = 'especial', tabela_aprovada_em = ?, tabela_validade = ? WHERE id = ?`).bind(hoje, somarDias(hoje, VALIDADE_TABELA_DIAS), Number(clienteId)).run();
}

// ---------- indicadores da carteira ----------
// Compra média por mês, base ativa, positivação, perda de clientes e mix. Consumidor final fica fora da perda: compra por festa.
export async function indicadores(env, u, q = new URLSearchParams()) {
  if (!u?.gestao && !pode(u, 'crm')) throw new Erro(403, 'Sem acesso ao comercial.');
  const alvo = u.gestao || pode(u, 'metas') ? Number(q.get('vendedor_id')) || null : u.id;
  const hoje = hojeBR(), mes = hoje.slice(0, 7), d90 = somarDias(hoje, -90), d180 = somarDias(hoje, -180);
  const rows = (await env.DB.prepare(`
    SELECT c.id, c.nome, c.tipo, c.vendedor_id, x.* FROM clientes c JOIN (
      SELECT v.cliente_id, MIN(d) primeira, MAX(d) ultima, SUM(CASE WHEN d >= ? THEN total ELSE 0 END) s90, SUM(CASE WHEN d >= ? AND d < ? THEN total ELSE 0 END) ant90,
        SUM(CASE WHEN substr(d,1,7) = ? THEN total ELSE 0 END) no_mes, SUM(CASE WHEN d >= ? THEN 1 ELSE 0 END) pedidos90, SUM(CASE WHEN d >= ? THEN custo_previsto ELSE 0 END) custo90
      FROM (SELECT *, date(COALESCE(confirmado_em, criado_em),'-3 hours') d FROM vendas WHERE status_comercial = 'confirmado') v GROUP BY v.cliente_id) x ON x.cliente_id = c.id
    WHERE (? IS NULL OR c.vendedor_id = ?)`).bind(d90, d180, d90, mes, d90, d90, alvo, alvo).all()).results || [];
  const mixRows = (await env.DB.prepare(`
    SELECT v.cliente_id, COALESCE(i.flex_categoria, i.tipo) cat, SUM(i.total) s FROM venda_itens i JOIN vendas v ON v.id = i.venda_id JOIN clientes c ON c.id = v.cliente_id
    WHERE v.status_comercial = 'confirmado' AND i.status = 'ativo' AND date(COALESCE(v.confirmado_em, v.criado_em),'-3 hours') >= ? AND (? IS NULL OR c.vendedor_id = ?) GROUP BY 1, 2`).bind(d90, alvo, alvo).all()).results || [];
  const frentes = (await env.DB.prepare(`
    SELECT CASE WHEN i.tipo = 'balao_cheio' OR i.flex_categoria = 'arranjo' OR i.tipo = 'personalizacao' THEN 'Presentes e balões cheios' WHEN i.tipo IN ('decoracao','montagem') THEN 'Decorações e eventos' WHEN i.tipo = 'gas' THEN 'Gás em cilindros' WHEN i.tipo = 'produto' THEN 'Balões vazios e acessórios' ELSE 'Entrega e serviços' END frente,
      SUM(i.total) valor, SUM(i.custo_previsto) custo, SUM(CASE WHEN COALESCE(i.custo_previsto,0) <= 0 AND i.total > 0 AND i.tipo NOT IN ('entrega','servico','montagem') THEN 1 ELSE 0 END) sem_custo, COUNT(DISTINCT v.id) pedidos FROM venda_itens i JOIN vendas v ON v.id = i.venda_id JOIN clientes c ON c.id = v.cliente_id
    WHERE v.status_comercial = 'confirmado' AND i.status = 'ativo' AND substr(date(COALESCE(v.confirmado_em, v.criado_em),'-3 hours'),1,7) = ? AND (? IS NULL OR c.vendedor_id = ?) GROUP BY 1 ORDER BY 2 DESC`).bind(mes, alvo, alvo).all()).results || [];
  const mix = {}, porCliente = new Map();
  for (const m of mixRows) { mix[m.cat] = round2((mix[m.cat] || 0) + m.s); (porCliente.get(m.cliente_id) || porCliente.set(m.cliente_id, new Set()).get(m.cliente_id)).add(m.cat); }
  const pro = rows.filter((r) => r.tipo !== 'consumidor');
  const eram = pro.filter((r) => r.ant90 > 0), sumiram = eram.filter((r) => !(r.s90 > 0));
  const soma90 = round2(rows.reduce((s, r) => s + r.s90, 0)), ativos = rows.filter((r) => r.s90 > 0);
  // Item sem custo cadastrado não entra como margem de 100%: a margem fica em aberto até o custo existir.
  const semCusto = new Set(((await env.DB.prepare(`SELECT DISTINCT v.cliente_id id FROM venda_itens i JOIN vendas v ON v.id = i.venda_id WHERE v.status_comercial = 'confirmado' AND i.status = 'ativo' AND i.total > 0 AND COALESCE(i.custo_previsto,0) <= 0 AND i.tipo NOT IN ('entrega','servico','montagem') AND date(COALESCE(v.confirmado_em, v.criado_em),'-3 hours') >= ?`).bind(d90).all()).results || []).map((x) => x.id));
  // Quem começou há menos de 90 dias tem a média pelos meses que já comprou, não dividida por três.
  const meses = (r) => Math.min(3, Math.max(1, (Date.parse(hoje) - Date.parse(r.primeira)) / 864e5 / 30));
  let acum = 0;
  const abc = [...ativos].sort((a, b) => b.s90 - a.s90).map((r) => {
    const antes = soma90 ? acum / soma90 : 0; acum += r.s90;
    return { id: r.id, nome: r.nome, tipo: r.tipo, classe: antes < 0.8 ? 'A' : antes < 0.95 ? 'B' : 'C', compra_mensal: round2(r.s90 / meses(r)), pedidos: r.pedidos90, variacao_pct: r.ant90 > 0 ? round2((r.s90 / r.ant90 - 1) * 100) : null,
      margem_pct: !pode(u, 'ver_custos') ? undefined : !(r.s90 > 0) || semCusto.has(r.id) ? null : round2((1 - r.custo90 / r.s90) * 100), so_gas: (porCliente.get(r.id)?.size === 1 && porCliente.get(r.id).has('gas')) || false };
  });
  return {
    frentes: frentes.map((f) => ({ frente: f.frente, valor: round2(f.valor), pedidos: f.pedidos, ...(pode(u, 'ver_custos') ? { margem_pct: f.valor > 0 && !f.sem_custo ? round2((1 - f.custo / f.valor) * 100) : null, sem_custo: f.sem_custo } : {}) })),
    base_ativa: ativos.length, positivados_mes: rows.filter((r) => r.no_mes > 0).length, compra_media_mensal: ativos.length ? round2(ativos.reduce((s, r) => s + r.s90 / meses(r), 0) / ativos.length) : 0,
    ticket_medio: round2(soma90 / Math.max(1, rows.reduce((s, r) => s + r.pedidos90, 0))), perda_pct: eram.length ? round2(sumiram.length / eram.length * 100) : null, perdidos: sumiram.map((r) => ({ id: r.id, nome: r.nome, ultima: r.ultima, comprava_mes: round2(r.ant90 / 3) })).sort((a, b) => b.comprava_mes - a.comprava_mes).slice(0, 50),
    novos_recorrentes: pro.filter((r) => r.primeira >= d90 && r.pedidos90 >= 2).length, em_queda: abc.filter((c) => c.variacao_pct != null && c.variacao_pct <= -30).length,
    mix: Object.entries(mix).map(([k, v]) => ({ categoria: k, nome: CATEGORIAS_FLEX[k] || k, valor: v, pct: soma90 ? round2(v / soma90 * 100) : 0 })).sort((a, b) => b.valor - a.valor),
    clientes: abc.slice(0, 200),
  };
}
