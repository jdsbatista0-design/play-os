// PEDIDO ÚNICO (reestruturação 29/12/2026).
// Uma venda = um pedido, com qualquer combinação de gás, produtos, balões cheios, personalização,
// decoração, entrega e montagem. O servidor calcula TODOS os preços (o navegador nunca manda preço),
// congela o praticado no fechamento e transforma o pedido em tarefas por setor.
// Sem dependência do Gestor: pedido_gestor/pedido_olist viram referências opcionais.
import { Erro } from './util.js';
import { pode, registrar, temFuncao } from './acesso.js';
import { num, round2, hojeBR, somarDias, validarCpfCnpj } from './regras.js';
import { params } from './util.js';
import * as Com from './comercial.js';
import { carregarMapaPricing, enriquecerProduto, calcularModelo, garantirCatalogoPopulado } from './catalogo.js';

const limpo = (v) => {
  const s = String(v ?? '').trim();
  return s || null;
};
const json = (v) => JSON.stringify(v ?? null);
const parse = (raw, fb) => { try { return raw ? JSON.parse(raw) : fb; } catch { return fb; } };

export const TIPOS_ITEM = ['gas', 'produto', 'balao_cheio', 'personalizacao', 'decoracao', 'entrega', 'montagem', 'servico'];
export const MODALIDADES_GAS = ['comodato', 'troca_livre', 'traz_enche', 'uso_no_local'];
export const MODOS_ENTREGA = ['retirada_imediata', 'retirada_agendada', 'entrega_play', 'entrega_app', 'montagem_local'];
export const FORMAS_PAGAMENTO = ['pix', 'dinheiro', 'cartao_credito', 'cartao_debito', 'boleto', 'faturado', 'outro'];
export const MOTIVOS_PERDA = ['preco', 'prazo', 'concorrencia', 'falta_produto', 'sem_retorno', 'desistencia', 'outros'];

// ---------- numeração própria (PED-2027-000001) ----------
// Incremento atômico numa única instrução: dois cliques ao mesmo tempo nunca recebem o mesmo número.
export async function numerar(env, serie, data = hojeBR()) {
  const ano = Number(String(data).slice(0, 4));
  const r = await env.DB.prepare(`
    INSERT INTO numeracao (serie, ano, ultimo) VALUES (?, ?, 1)
    ON CONFLICT(serie, ano) DO UPDATE SET ultimo = ultimo + 1
    RETURNING ultimo
  `).bind(serie, ano).first('ultimo');
  return `${serie}-${ano}-${String(r).padStart(6, '0')}`;
}

// ---------- precificação no servidor ----------
async function contextoPreco(env) {
  await garantirCatalogoPopulado(env);
  const [pricingMap, p] = await Promise.all([carregarMapaPricing(env), params(env)]);
  return { pricingMap, p, custoM3: num(p.custo_m3) > 0 ? num(p.custo_m3) : 165, cacheProd: new Map(), cacheMod: new Map(), cacheTipos: null };
}
async function produtoPorCodigo(env, ctx, codigo) {
  const k = String(codigo || '').trim();
  if (!ctx.cacheProd.has(k)) ctx.cacheProd.set(k, await env.DB.prepare(`SELECT * FROM catalogo_produtos WHERE codigo = ? AND ativo = 1`).bind(k).first());
  return ctx.cacheProd.get(k);
}
async function modeloPorCodigo(env, ctx, codigo) {
  const k = String(codigo || '').trim().toUpperCase();
  // Arranjo criado na hora, sem modelo do catálogo: vale só para este pedido.
  if (k === 'LIVRE') return { codigo: 'LIVRE', nome: 'Arranjo personalizado', categoria: 'arranjo', itens_json: '[]', preco_modo: 'composicao', personalizacao_valor: 0, minutos_montagem: 15, esgotado: 0 };
  if (!ctx.cacheMod.has(k)) ctx.cacheMod.set(k, await env.DB.prepare(`SELECT * FROM catalogo_modelos WHERE upper(codigo) = ? AND ativo = 1`).bind(k).first());
  return ctx.cacheMod.get(k);
}
async function tiposCilindro(env, ctx) {
  if (!ctx.cacheTipos) {
    const rows = (await env.DB.prepare(`SELECT codigo, nome, m3, preco_final, preco_especial FROM cilindro_tipos WHERE COALESCE(ativo,1) = 1`).all()).results || [];
    ctx.cacheTipos = new Map(rows.map((r) => [r.codigo, r]));
  }
  return ctx.cacheTipos;
}
function precoPricing(pr, modo) {
  if (!pr) return null;
  const ordem = modo === 'gas' ? ['preco_gas', 'preco_ar', 'preco_vazio'] : modo === 'vazio' ? ['preco_vazio', 'preco_ar', 'preco_gas'] : ['preco_ar', 'preco_gas', 'preco_vazio'];
  for (const c of ordem) if (pr[c] != null && Number(pr[c]) > 0) return Number(pr[c]);
  return null;
}
function custoPricing(pr) {
  if (!pr) return 0;
  if (pr.custo_unit != null) return Number(pr.custo_unit);
  if (pr.custo_pacote != null && Number(pr.qtd_pacote) > 0) return Number(pr.custo_pacote) / Number(pr.qtd_pacote);
  return 0;
}

// O gás tem preço próprio na tabela especial; nas outras categorias a gestão define o desconto dela.
// Produto com preço especial próprio na lista usa esse preço; o percentual da categoria só vale para quem não tem.
async function precoEspecialDoProduto(env, cliente, sku, preco) {
  if (cliente.tabela !== 'especial') return null;
  const g = await env.DB.prepare(`SELECT preco, preco_especial FROM gestor_itens WHERE codigo = ?`).bind(String(sku)).first();
  if (!(Number(g?.preco_especial) > 0) || !(Number(g?.preco) > 0)) return null;
  return round2(preco * Math.min(1, g.preco_especial / g.preco)); // proporcional: serve para o pacote e para o avulso
}
function precoDaTabela(ctx, cliente, cat, preco) {
  const pct = cliente.tabela === 'especial' ? Number(ctx.flex?.categorias?.[cat]?.especial || 0) : 0;
  return round2(preco * (1 - pct / 100));
}

// Resolve um item pedido pela vendedora em: descrição, preço de tabela unitário, custo unitário previsto,
// unidade, fator de unidades (pacote × unidades) e ficha técnica congelada.
async function resolverItem(env, ctx, cliente, raw) {
  const tipo = String(raw.tipo || '').trim();
  if (!TIPOS_ITEM.includes(tipo)) throw new Erro(400, `Tipo de item inválido: ${tipo || '(vazio)'}.`);
  const quantidade = num(raw.quantidade ?? raw.qtd ?? 1);
  if (!(quantidade > 0) || quantidade > 100000) throw new Erro(400, 'Quantidade inválida.');
  const config = raw.config && typeof raw.config === 'object' ? raw.config : {};
  const base = { tipo, quantidade, config, unidade: 'un', fator_unidades: 1, enchimento: null, modalidade_gas: null, capacidade: null, ficha: null, natureza: null };

  if (tipo === 'gas') {
    const tipos = await tiposCilindro(env, ctx);
    const cap = String(raw.capacidade || raw.referencia || '').trim();
    const t = tipos.get(cap);
    if (!t) throw new Erro(400, `Capacidade de cilindro inválida: ${cap || '(vazia)'}.`);
    const modalidade = MODALIDADES_GAS.includes(raw.modalidade_gas) ? raw.modalidade_gas : 'comodato';
    const tabela = cliente.tabela === 'especial' ? 'especial' : 'final';
    const preco = tabela === 'especial' ? t.preco_especial : t.preco_final;
    if (!(Number(preco) > 0)) throw new Erro(400, `O gás ${t.nome} (${t.m3} m³) está sem preço na tabela ${tabela === 'especial' ? 'Especial' : 'Final'}. Peça à gestão para cadastrar no Pricing.`);
    return {
      ...base, referencia: t.codigo, capacidade: t.codigo, modalidade_gas: modalidade, natureza: 'produto',
      descricao: `Gás hélio ${t.nome} · ${String(t.m3).replace('.', ',')} m³ (${({ comodato: 'comodato', troca_livre: 'troca livre', traz_enche: 'traz e enche', uso_no_local: 'uso no local' })[modalidade]})`,
      preco_tabela_unit: round2(Number(preco)),
      custo_unit_previsto: round2(Number(t.m3) * ctx.custoM3),
      prazo_comodato: ['padrao', 'longo', 'livre'].includes(raw.prazo) ? raw.prazo : null,
      ficha: { m3: Number(t.m3), tabela },
    };
  }

  if (tipo === 'produto' || tipo === 'balao_cheio') {
    const row = await produtoPorCodigo(env, ctx, raw.referencia || raw.codigo);
    if (!row) {
      // Produto que só existe na lista completa (vela, fita, balão fora do catálogo): vende pelo preço da lista.
      const g = await (await import('./produtos.js')).produtoGestor(env, raw.referencia || raw.codigo);
      if (!g) throw new Erro(400, `Produto ${raw.referencia || raw.codigo || '(sem código)'} não encontrado.`);
      if (tipo === 'balao_cheio') throw new Erro(400, `${g.nome} ainda não tem preço cheio no Pricing. Venda vazio ou peça o preço à gestão.`);
      if (!(Number(g.preco) > 0)) throw new Erro(400, `${g.nome} está sem preço. Peça à gestão para cadastrar.`);
      return { ...base, referencia: g.codigo, enchimento: 'vazio', natureza: 'produto', descricao: g.nome, unidade: 'un', preco_tabela_unit: await precoEspecialDoProduto(env, cliente, g.codigo, Number(g.preco)) ?? precoDaTabela(ctx, cliente, Com.categoriaFlex('produto', g.categoria), Number(g.preco)),
        custo_unit_previsto: round2(Number(g.custo) || 0), categoria_produto: g.categoria, ficha: { sku: g.codigo, origem: 'lista' } };
    }
    if (Number(row.esgotado) === 1) throw new Erro(400, `${row.nome} está esgotado.`);
    const p = enriquecerProduto(row, ctx.pricingMap);
    let enchimento = tipo === 'produto' ? 'vazio' : (raw.enchimento === 'gas' ? 'gas' : 'ar');
    if (p.categoria === 'acessorio') enchimento = 'vazio';
    const pr = p.pricing_codigo ? ctx.pricingMap.get(p.pricing_codigo) : null;
    const gasM3 = enchimento === 'gas' ? Number(pr?.gas_litros_un || 0) / 1000 : 0;
    // Produto de pacote (ex.: látex "50 un"): o preço vazio do catálogo é o do PACOTE fechado (vem do Gestor).
    // Vazio vende por pacote por padrão; avulso usa o preço unitário do Pricing. Cheio (ar/gás) é sempre por unidade.
    const pacoteQtd = num(String(p.pacote_qtd || '').replace(/[^\d.,]/g, '')) > 1 ? num(String(p.pacote_qtd).replace(/[^\d.,]/g, '')) : 1;
    const porPacote = enchimento === 'vazio' && pacoteQtd > 1 && raw.unidade !== 'un';
    let preco;
    if (enchimento === 'gas') preco = p.preco_gas;
    else if (enchimento === 'ar') preco = p.preco_ar;
    else if (pacoteQtd > 1) preco = porPacote ? (row.preco_vazio_override ?? (pr?.preco_vazio != null ? Number(pr.preco_vazio) * pacoteQtd : null)) : (pr?.preco_vazio ?? (row.preco_vazio_override != null ? row.preco_vazio_override / pacoteQtd : null));
    else preco = p.preco_vazio;
    if (!(Number(preco) > 0)) throw new Erro(400, `${p.nome} não tem preço ${enchimento === 'vazio' ? (porPacote ? 'do pacote' : 'avulso') : enchimento === 'ar' ? 'com ar' : 'com gás'} no Pricing.`);
    return {
      ...base, tipo: enchimento === 'vazio' ? 'produto' : 'balao_cheio', referencia: p.codigo, enchimento, natureza: 'produto',
      descricao: `${p.nome}${p.cor ? ` · ${p.cor}` : ''}${p.tamanho ? ` · ${p.tamanho}` : ''}${enchimento === 'ar' ? ' · cheio com ar' : enchimento === 'gas' ? ' · cheio com hélio' : ''}${porPacote ? ` · pacote ${pacoteQtd} un` : ''}`,
      unidade: porPacote ? 'pct' : 'un',
      fator_unidades: porPacote ? pacoteQtd : 1,
      preco_tabela_unit: (enchimento === 'vazio' ? await precoEspecialDoProduto(env, cliente, p.codigo, Number(preco)) : null) ?? precoDaTabela(ctx, cliente, Com.categoriaFlex('produto', p.categoria), Number(preco)),
      custo_unit_previsto: round2((custoPricing(pr) + gasM3 * ctx.custoM3) * (porPacote ? pacoteQtd : 1)),
      categoria_produto: p.categoria,
      ficha: { sku: p.codigo, pricing_codigo: p.pricing_codigo, cor: p.cor, tamanho: p.tamanho, gas_m3_un: round2(gasM3 * 1000) / 1000 },
    };
  }

  if (tipo === 'decoracao') {
    const row = await modeloPorCodigo(env, ctx, raw.referencia || raw.codigo);
    if (!row) throw new Erro(400, `Modelo ${raw.referencia || raw.codigo || '(sem código)'} não encontrado.`);
    if (Number(row.esgotado) === 1) throw new Erro(400, `O modelo ${row.codigo} está indisponível.`);
    // Modelo-base: a vendedora pode alterar a composição só deste pedido; o cadastro do catálogo não muda.
    const prodMap = new Map();
    const itensBase = parse(row.itens_json, []);
    const compostos = (Array.isArray(config.itens) ? config.itens : []).slice(0, 60).map((x) => ({ codigo_sku: String(x?.codigo_sku || '').trim(), item: limpo(x?.item), qtd: Math.min(5000, Math.max(1, Math.round(num(x?.qtd) || 1))), modo: x?.modo === 'gas' ? 'gas' : 'ar' })).filter((x) => x.codigo_sku);
    const itensPedido = compostos.length ? compostos : itensBase;
    for (const it of itensPedido) if (it.codigo_sku && !prodMap.has(String(it.codigo_sku))) prodMap.set(String(it.codigo_sku), await produtoPorCodigo(env, ctx, it.codigo_sku));
    const virtual = { ...row, itens_json: JSON.stringify(itensPedido), preco_modo: compostos.length ? 'composicao' : row.preco_modo };
    for (const x of compostos) { const p = prodMap.get(x.codigo_sku); if (!p) throw new Erro(400, `Balão ${x.codigo_sku} não encontrado no catálogo.`); if (Number(p.esgotado) === 1) throw new Erro(400, `${p.nome} está esgotado.`); }
    const m = calcularModelo(virtual, ctx.pricingMap, prodMap);
    const semPrecoComp = compostos.length ? m.itens.filter((x) => !(x.preco_unit_venda > 0)) : [];
    if (semPrecoComp.length) throw new Erro(400, `${semPrecoComp.map((x) => x.item).join(', ')}: sem preço ${semPrecoComp[0].modo === 'gas' ? 'com gás' : 'com ar'} no Pricing.`);
    // Modelo sem ficha nem preço de tabela: a vendedora informa o preço combinado e a gestão aprova.
    const semTabela = !(Number(m.preco_venda) > 0);
    const informado = semTabela ? round2(Math.max(0, num(raw.preco_informado || 0))) : 0;
    let custo = 0; let gasM3 = 0;
    for (const it of m.itens) {
      const pr = it.pricing_codigo ? ctx.pricingMap.get(it.pricing_codigo) : null;
      custo += custoPricing(pr) * it.qtd;
      if (it.modo === 'gas') gasM3 += (Number(pr?.gas_litros_un || 0) / 1000) * it.qtd;
    }
    const perdaPct = num(ctx.p.decor_perda_pct || 0) / 100;
    custo = custo * (1 + perdaPct) + gasM3 * ctx.custoM3;
    return {
      ...base, referencia: m.codigo, natureza: 'misto', categoria_produto: row.categoria,
      descricao: `${row.codigo === 'LIVRE' ? limpo(config.nome) || m.nome : m.nome}${config.ambiente ? ` · ${config.ambiente}` : ''}`,
      sem_tabela: semTabela,
      preco_tabela_unit: semTabela ? informado : precoDaTabela(ctx, cliente, Com.categoriaFlex('decoracao', row.categoria), Number(m.preco_venda)),
      custo_unit_previsto: round2(custo),
      ficha: {
        modelo: m.codigo, nome: m.nome, foto: m.foto_real || m.foto_sku_destaque || null,
        altura_m: m.altura_m, largura_m: m.largura_m, minutos_montagem: m.minutos_montagem,
        personalizacao_valor: m.personalizacao_valor, gas_m3: round2(gasM3 * 1000) / 1000, perda_pct: perdaPct * 100,
        itens: m.itens.map((it) => ({ item: it.item, codigo_sku: it.codigo_sku, qtd: it.qtd, modo: it.modo, tamanho: it.tamanho, pricing_codigo: it.pricing_codigo })),
        alterado_no_pedido: compostos.length > 0,
        sem_ficha_tecnica: m.itens.length === 0, // só preço de tabela: custo previsto desconhecido
      },
    };
  }

  // personalizacao, entrega, montagem, servico: itens da Central de Pricing (código do serviço).
  const cod = String(raw.referencia || raw.codigo || '').trim().toUpperCase();
  const pr = ctx.pricingMap.get(cod);
  if (!pr) throw new Erro(400, `Serviço ${cod || '(sem código)'} não encontrado na Central de Pricing.`);
  const modo = raw.enchimento === 'gas' ? 'gas' : raw.enchimento === 'vazio' ? 'vazio' : 'ar';
  const preco = precoPricing(pr, modo);
  if (!(preco > 0)) throw new Erro(400, `${pr.nome} está sem preço no Pricing.`);
  const minutos = tipo === 'montagem' ? num(config.minutos || 0) : 0;
  const horaCusto = num(ctx.p.hora_mao_obra_custo || 0);
  return {
    ...base, referencia: pr.codigo, natureza: tipo === 'personalizacao' ? 'servico' : 'servico',
    descricao: pr.nome,
    preco_tabela_unit: round2(preco),
    custo_unit_previsto: round2(custoPricing(pr) + (minutos / 60) * horaCusto),
    ficha: { pricing_codigo: pr.codigo, grupo: pr.grupo },
  };
}

// Alçada de desconto da vendedora: parâmetro `desconto_livre_pct` definido pela gestão.
// Acima dele (ou qualquer desconto se o parâmetro não existir) vai para aprovação.
function alcadaDesconto(u, p) {
  if (u?.gestao || pode(u, 'aprovar')) return Infinity;
  const v = Number(p.desconto_livre_pct);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

export async function precificar(env, u, cliente, itensEntrada) {
  if (!Array.isArray(itensEntrada) || !itensEntrada.length) throw new Erro(400, 'Adicione pelo menos um item ao pedido.');
  if (itensEntrada.length > 200) throw new Erro(400, 'Pedido com itens demais (máximo 200).');
  const ctx = await contextoPreco(env);
  const { flex } = await Com.regrasComerciais(env);
  ctx.flex = flex;
  const livre = Boolean(u?.gestao || pode(u, 'aprovar')); // a gestão decide o preço; não usa a carteira FLEX de ninguém
  const limitePct = alcadaDesconto(u, ctx.p);
  cliente = { ...cliente, tabela: await Com.tabelaVigente(env, cliente) };
  const itens = [];
  const pendencias = [];
  let ordem = 0;
  for (const raw of itensEntrada) {
    // Proteção: preço nunca vem do navegador. Campos de preço enviados são ignorados e auditados.
    if (raw && (raw.preco_unit != null || raw.preco != null || raw.total != null || raw.valor_unitario != null)) {
      await registrar(env, u?.id, 'preco_enviado_ignorado', 'venda', `Item ${raw.referencia || raw.tipo}: preço enviado pelo navegador foi ignorado`);
    }
    const it = await resolverItem(env, ctx, cliente, raw || {});
    const bruto = round2(it.preco_tabela_unit * it.quantidade);
    let desconto = round2(Math.max(0, num(raw.desconto || 0)));
    if (raw.desconto_pct != null) desconto = round2(bruto * Math.max(0, Math.min(100, num(raw.desconto_pct))) / 100);
    // Vender acima da tabela também é negociação: o acréscimo entra no preço unitário e gera FLEX.
    const acrescimoPct = desconto > 0 ? 0 : Math.max(0, num(raw.acrescimo_pct || 0));
    if (acrescimoPct > flex.acrescimo_max_pct && !livre) throw new Erro(400, `O acréscimo vai até ${flex.acrescimo_max_pct}% sobre a tabela.`);
    const precoUnit = acrescimoPct ? round2(it.preco_tabela_unit * (1 + acrescimoPct / 100)) : it.preco_tabela_unit;
    const cat = Com.categoriaFlex(it.tipo, it.categoria_produto);
    if (it.sem_tabela && it.preco_tabela_unit > 0 && !livre) pendencias.push({ ordem, descricao: it.descricao, bruto, desconto: 0, pct: 0, sem_tabela: true, justificativa: limpo(raw.justificativa_desconto), motivo: `sem preço de tabela, combinado por ${Com.reais(it.preco_tabela_unit)}` });
    const tres = flex.ligado && !it.sem_tabela ? Com.precosFlex(it.preco_tabela_unit, it.custo_unit_previsto, cat, flex, cliente.tabela === 'especial') : null;
    if (desconto > bruto) throw new Erro(400, `Desconto maior que o valor do item ${it.descricao}.`);
    const pct = bruto > 0 ? (desconto / bruto) * 100 : 0;
    let descontoAplicado = desconto;
    const cobra = tres && !flex.simulacao; // em simulação o FLEX só registra; vale a alçada de sempre
    const abaixoDoMinimo = cobra && bruto - desconto < round2(tres.minimo * it.quantidade) - 0.01;
    // O teto de quem já tem preço especial vale sempre, mesmo com o FLEX em simulação.
    const tetoEsp = tres && cliente.tabela === 'especial' ? flex.categorias[cat]?.max_especial : null;
    const acimaDoTeto = tetoEsp != null && tetoEsp < Number(flex.categorias[cat].max) && pct > tetoEsp + 0.01;
    if (desconto > 0 && !livre && (acimaDoTeto || (cobra ? abaixoDoMinimo : pct > limitePct + 1e-9))) {
      pendencias.push({ ordem, descricao: it.descricao, bruto, desconto, pct: round2(pct), justificativa: limpo(raw.justificativa_desconto), motivo: acimaDoTeto ? `cliente já tem preço especial (desconto extra até ${tetoEsp}%)` : cobra ? `abaixo do preço mínimo (${Com.reais(tres.minimo)})` : null });
      descontoAplicado = 0; // só vale depois de aprovado
    }
    const total = round2(precoUnit * it.quantidade - descontoAplicado);
    itens.push({
      ...it, ordem: ordem++,
      preco_unit: precoUnit,
      flex_categoria: cat, flex_ref_unit: tres?.referencia ?? null, flex_min_unit: tres?.minimo ?? null,
      flex: tres && !livre && !pendencias.some((x) => x.ordem === ordem - 1) ? round2(total - tres.referencia * it.quantidade) : 0,
      desconto: descontoAplicado,
      desconto_solicitado: desconto,
      total,
      custo_previsto: round2(it.custo_unit_previsto * it.quantidade),
    });
  }
  // Desconto além da referência sai do saldo da vendedora. Sem saldo, os itens mais descontados vão para a gestão.
  let carteira = null;
  if (flex.ligado && !livre && u?.id) {
    const saldo = (await Com.saldoFlex(env, u.id)).saldo;
    let resultado = round2(itens.reduce((s, i) => s + i.flex, 0));
    const doPedido = resultado;
    for (const i of itens.filter((x) => x.flex < 0).sort((a, b) => a.flex - b.flex)) {
      if (flex.simulacao || resultado >= -Math.max(0, saldo) - 0.005) break;
      const bruto = round2(i.preco_tabela_unit * i.quantidade);
      pendencias.push({ ordem: i.ordem, descricao: i.descricao, bruto, desconto: i.desconto, pct: round2(i.desconto / bruto * 100), justificativa: limpo(itensEntrada[i.ordem]?.justificativa_desconto), motivo: `FLEX insuficiente (saldo ${Com.reais(saldo)})` });
      resultado = round2(resultado - i.flex);
      i.total = round2(i.total + i.desconto); i.desconto = 0; i.flex = 0;
    }
    carteira = { simulacao: flex.simulacao, saldo, deste_pedido: resultado, pedido_sem_limite: doPedido, saldo_depois: round2(saldo + resultado), so_apos_pagamento: flex.credito_apos_pagamento };
  }
  const subtotal = round2(itens.reduce((s, i) => s + i.preco_tabela_unit * i.quantidade, 0));
  const descontoTotal = round2(itens.reduce((s, i) => s + i.desconto, 0));
  const total = round2(itens.reduce((s, i) => s + i.total, 0));
  const custo = round2(itens.reduce((s, i) => s + i.custo_previsto, 0));
  return { itens, subtotal_tabela: subtotal, desconto_total: descontoTotal, total, custo_previsto: custo, pendencias_desconto: pendencias, alcada_pct: (flex.ligado && !flex.simulacao) || limitePct === Infinity ? null : limitePct, tabela: cliente.tabela, flex: carteira };
}

// ---------- cliente na venda (etapa 1) ----------
export async function resumoClienteVenda(env, u, clienteId) {
  exigirVenda(u, 'vendas_ver');
  const c = await env.DB.prepare(`
    SELECT c.id, c.nome, c.nome_fantasia, c.documento, c.telefone, c.whatsapp, c.tipo, c.segmento, c.tabela, c.tabela_validade, c.tabela_aprovada_em, c.bloqueado,
           c.rua, c.numero, c.complemento, c.bairro, c.cidade, c.estado, c.cep, c.vendedor_id, uv.nome vendedor_nome
    FROM clientes c LEFT JOIN usuarios uv ON uv.id = c.vendedor_id WHERE c.id = ?`).bind(Number(clienteId)).first();
  if (!c) throw new Erro(404, 'Cliente não encontrado.');
  const [diarias, contratosVencidos, contratoAssinado, cilindros, ultimos] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) n FROM comodatos WHERE cliente_id = ? AND status = 'aberto' AND diaria_status IN ('aberta','cobrado') AND date(entregue_em, '+' || (dias_livres + prorrogacao_dias) || ' days') < date('now','-3 hours')`).bind(c.id).first('n'),
    env.DB.prepare(`SELECT COUNT(*) n FROM contratos WHERE cliente_id = ? AND status = 'ativo' AND data_devolucao < date('now','-3 hours')`).bind(c.id).first('n'),
    env.DB.prepare(`SELECT id, codigo FROM contratos WHERE cliente_id = ? AND assinado_em IS NOT NULL AND status = 'ativo' ORDER BY id DESC LIMIT 1`).bind(c.id).first(),
    env.DB.prepare(`SELECT COUNT(*) n FROM cilindros WHERE cliente_id = ? OR (localizacao = 'no_cliente' AND contrato_ativo_id IN (SELECT id FROM contratos WHERE cliente_id = ?))`).bind(c.id, c.id).first('n'),
    env.DB.prepare(`SELECT id, numero, total, criado_em FROM vendas WHERE cliente_id = ? AND status_comercial = 'confirmado' ORDER BY id DESC LIMIT 5`).bind(c.id).all(),
  ]);
  c.tabela = await Com.tabelaVigente(env, c);
  const credito = await Com.avaliarCredito(env, c.id);
  // O que este cliente não pode levar aparece na escolha do item, não só ao fechar.
  const { resolverPrazo } = await import('./operacoes.js'), bloqueio_prazo = {};
  for (const k of ['longo', 'livre']) { try { await resolverPrazo(env, u, c, k); } catch (e) { bloqueio_prazo[k] = e.message; } }
  const pendencias = [];
  if (Number(c.bloqueado) === 1) pendencias.push('Cliente bloqueado pela gestão');
  if (diarias > 0) pendencias.push(`${diarias} cilindro(s) com diária em atraso`);
  if (contratosVencidos > 0) pendencias.push(`${contratosVencidos} contrato(s) vencido(s)`);
  return {
    cliente: { ...c, tabela: c.tabela === 'especial' ? 'especial' : 'final' },
    pendencias,
    bloqueio_prazo,
    credito,
    contrato_assinado: contratoAssinado || null,
    cilindros_em_posse: Number(cilindros || 0),
    ultimos_pedidos: ultimos.results || [],
    cilindros: ((await env.DB.prepare(`SELECT ci.codigo, ci.tipo, co.entregue_em FROM comodatos co JOIN cilindros ci ON ci.id = co.cilindro_id WHERE co.cliente_id = ? AND co.status = 'aberto' AND ci.localizacao = 'no_cliente' ORDER BY co.entregue_em`).bind(c.id).all()).results || []),
  };
}

// ---------- criação e confirmação ----------
function exigirVenda(u, perm = 'vendas_criar') {
  if (!pode(u, perm)) throw new Erro(403, perm === 'vendas_criar' ? 'Sem permissão para fazer vendas.' : 'Sem permissão para consultar pedidos.');
}

function validarEntrega(e, cliente) {
  const modo = MODOS_ENTREGA.includes(e?.modo) ? e.modo : 'retirada_imediata';
  const out = { modo, data: limpo(e?.data), hora: limpo(e?.hora), janela: limpo(e?.janela), endereco: limpo(e?.endereco), recebedor: limpo(e?.recebedor), recolher: [...new Set((Array.isArray(e?.recolher) ? e.recolher : []).map((c) => String(c).trim()).filter(Boolean))].slice(0, 20) };
  if (out.recolher.length && modo !== 'entrega_play') out.recolher = []; // no balcão a devolução é registrada na hora
  if (modo !== 'retirada_imediata' && !out.data) throw new Erro(400, 'Informe a data da retirada ou entrega.');
  if (out.data && !/^\d{4}-\d{2}-\d{2}$/.test(out.data)) throw new Erro(400, 'Data de entrega inválida.');
  if (modo !== 'retirada_imediata' && out.data < hojeBR()) throw new Erro(400, 'A data da entrega ou retirada já passou.');
  if (['entrega_play', 'entrega_app', 'montagem_local'].includes(modo) && !out.endereco) {
    const end = [cliente.rua && `${cliente.rua}${cliente.numero ? `, ${cliente.numero}` : ''}`, cliente.complemento, cliente.bairro, cliente.cidade].filter(Boolean).join(' · ');
    if (!end) throw new Erro(400, 'Informe o endereço de entrega (o cliente não tem endereço cadastrado).');
    out.endereco = end;
  }
  if (modo === 'retirada_imediata') out.data = out.data || hojeBR();
  return out;
}

function validarPagamentos(lista, total) {
  // Boleto e faturado parcelados viram uma linha por vencimento (é o contas a receber). Cartão fica numa linha com o nº de parcelas.
  const pags = (Array.isArray(lista) ? lista : []).flatMap((p) => {
    const n = p?.parcelas == null || p.parcelas === '' ? 1 : Number(p.parcelas);
    if (!Number.isInteger(n) || n < 1 || n > 24) throw new Erro(400, 'O número de parcelas vai de 1 a 24.');
    const venc = limpo(p?.vencimento);
    if (venc && !/^\d{4}-\d{2}-\d{2}$/.test(venc)) throw new Erro(400, 'Vencimento inválido.');
    const base = { forma: FORMAS_PAGAMENTO.includes(p?.forma) ? p.forma : null, tipo: ['integral', 'sinal', 'parcial', 'saldo'].includes(p?.tipo) ? p.tipo : 'integral', valor: round2(num(p?.valor)), vencimento: venc, obs: limpo(p?.obs), parcelas: 1, parcela: null };
    if (n === 1) return [base];
    if (base.forma === 'cartao_credito') return [{ ...base, parcelas: n }];
    if (!Com.A_PRAZO.includes(base.forma)) throw new Erro(400, 'Só cartão de crédito, boleto e faturado podem ser parcelados.');
    if (!venc) throw new Erro(400, 'Informe o primeiro vencimento.');
    const passo = Math.min(60, Math.max(1, Number(p.intervalo) || 30)), cada = Math.floor(base.valor * 100 / n) / 100;
    if (!(cada > 0)) throw new Erro(400, 'O valor é pequeno demais para esse número de parcelas.');
    return Array.from({ length: n }, (_, i) => ({ ...base, tipo: 'parcial', valor: i ? cada : round2(base.valor - cada * (n - 1)), vencimento: somarDias(venc, passo * i), parcela: `${i + 1}/${n}` }));
  });
  for (const p of pags) {
    if (!p.forma) throw new Erro(400, 'Forma de pagamento inválida.');
    if (!(p.valor > 0)) throw new Erro(400, 'Valor do pagamento precisa ser maior que zero.');
  }
  const soma = round2(pags.reduce((s, p) => s + p.valor, 0));
  if (soma > total + 0.005) throw new Erro(400, `As formas de pagamento somam ${soma.toFixed(2)}, mais que o total do pedido (${total.toFixed(2)}).`);
  return { pags, soma, condicao: pags.map((p) => `${p.tipo}:${p.forma}${p.parcelas > 1 ? ` ${p.parcelas}x` : ''}`).join('+') || null };
}

// Cria orçamento ou pedido. Idempotente pela chave enviada pelo navegador (clique duplo / reenvio).
export async function criarVenda(env, u, b = {}) {
  exigirVenda(u, 'vendas_criar');
  const chave = limpo(b.chave_idempotencia);
  if (chave) {
    const ja = await env.DB.prepare(`SELECT id FROM vendas WHERE chave_idempotencia = ?`).bind(chave).first('id');
    if (ja) return { ...(await detalheVenda(env, u, ja)), repetido: true };
  }
  const cliente = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(Number(b.cliente_id)).first();
  if (!cliente) throw new Erro(400, 'Escolha o cliente.');
  if (Number(cliente.bloqueado) === 1 && !u.gestao) throw new Erro(400, 'Cliente bloqueado pela gestão. Fale com a gestão antes de vender.');

  const preco = await precificar(env, u, cliente, b.itens);
  const semPreco = preco.itens.find((i) => i.sem_tabela && !(i.preco_tabela_unit > 0));
  if (semPreco) throw new Erro(400, `Informe o preço combinado de ${semPreco.descricao}.`);
  // Quem pode dar troca livre ou prazo longo é conferido aqui, com a vendedora; depois o pedido segue sem nova trava.
  for (const it of preco.itens.filter((i) => i.tipo === 'gas')) {
    const pz = it.modalidade_gas === 'troca_livre' ? 'livre' : it.modalidade_gas === 'comodato' ? it.prazo_comodato : null;
    if (pz) await (await import('./operacoes.js')).resolverPrazo(env, u, cliente, pz);
  }
  // Sem CPF/CNPJ não há contrato, e sem contrato o cilindro não sai: melhor avisar aqui do que na hora da entrega.
  if (b.como_orcamento !== true && preco.itens.some((i) => i.tipo === 'gas' && i.modalidade_gas !== 'traz_enche') && !validarCpfCnpj(cliente.documento)) {
    throw new Erro(400, `${cliente.nome} está sem CPF ou CNPJ válido. Complete o cadastro para levar cilindro.`);
  }
  const entrega = validarEntrega(b.entrega || {}, cliente);
  for (const [i, cod] of entrega.recolher.entries()) {
    const c = await env.DB.prepare(`SELECT codigo, localizacao, condicao_op, cliente_id FROM cilindros WHERE upper(codigo) = upper(?1) OR upper(trim(COALESCE(numero_gravado,''))) = upper(?1)`).bind(cod).first();
    if (!c) throw new Erro(400, `Cilindro ${cod} não encontrado.`);
    const dele = c.localizacao === 'no_cliente' && Number(c.cliente_id) === Number(cliente.id);
    if (!dele && !(c.localizacao === 'desconhecida' && !['baixado', 'extraviado'].includes(c.condicao_op))) throw new Erro(400, `O cilindro ${c.codigo} não está com ${cliente.nome}.`);
    entrega.recolher[i] = c.codigo;
  }
  const pag = validarPagamentos(b.pagamentos, preco.total);
  const comoOrcamento = b.como_orcamento === true || b.como_orcamento === 1 || b.como_orcamento === '1';
  const temPendencia = preco.pendencias_desconto.length > 0;
  const numero = await numerar(env, comoOrcamento ? 'ORC' : (temPendencia ? 'ORC' : 'PED'));
  const statusInicial = comoOrcamento ? 'orcamento' : (temPendencia ? 'rascunho' : 'rascunho');
  const validade = comoOrcamento ? limpo(b.validade) || null : null;

  const stmts = [];
  stmts.push(env.DB.prepare(`
    INSERT INTO vendas (numero, orcamento_numero, chave_idempotencia, cliente_id, vendedor_id, tabela_preco, canal, status_comercial,
      entrega_modo, entrega_data, entrega_hora, entrega_janela, entrega_endereco, entrega_recebedor,
      subtotal_tabela, desconto_total, total, custo_previsto, pagamento_condicao, validade_orcamento, obs,
      pedido_gestor, pedido_olist, criado_por, recolher_json)
    VALUES (?,?,?,?,?,?,?,?, ?,?,?,?,?,?, ?,?,?,?,?,?,?, ?,?,?,?)`).bind(
    numero, numero.startsWith('ORC') ? numero : null, chave, cliente.id, (u.gestao && Number(b.vendedor_id)) || cliente.vendedor_id || u.id,
    preco.tabela, limpo(b.canal) || 'balcao', statusInicial,
    entrega.modo, entrega.data, entrega.hora, entrega.janela, entrega.endereco, entrega.recebedor,
    preco.subtotal_tabela, preco.desconto_total, preco.total, preco.custo_previsto, pag.condicao, validade, limpo(b.obs),
    limpo(b.pedido_gestor), limpo(b.pedido_olist), u.id, entrega.recolher.length ? json(entrega.recolher) : null,
  ));
  const vSub = `(SELECT id FROM vendas WHERE numero = ?)`;
  for (const it of preco.itens) {
    stmts.push(env.DB.prepare(`
      INSERT INTO venda_itens (venda_id, ordem, tipo, referencia, descricao, quantidade, unidade, fator_unidades, enchimento, modalidade_gas, capacidade,
        config_json, ficha_json, preco_tabela_unit, preco_unit, desconto, total, custo_unit_previsto, custo_previsto, natureza, flex_categoria, flex_ref_unit, flex_min_unit, prazo_comodato)
      VALUES (${vSub},?,?,?,?,?,?,?,?,?,?, ?,?,?,?,?,?,?,?,?, ?,?,?,?)`).bind(
      numero, it.ordem, it.tipo, it.referencia, it.descricao, it.quantidade, it.unidade, it.fator_unidades, it.enchimento, it.modalidade_gas, it.capacidade,
      json(it.config), it.ficha ? json(it.ficha) : null, it.preco_tabela_unit, it.preco_unit, it.desconto, it.total, it.custo_unit_previsto, it.custo_previsto, it.natureza,
      it.flex_categoria, it.flex_ref_unit, it.flex_min_unit, it.prazo_comodato || null,
    ));
  }
  for (const p of pag.pags) {
    stmts.push(env.DB.prepare(`INSERT INTO venda_pagamentos (venda_id, forma, tipo, valor, vencimento, obs, parcelas, parcela, criado_por) VALUES (${vSub},?,?,?,?,?,?,?,?)`)
      .bind(numero, p.forma, p.tipo, p.valor, p.vencimento, p.obs, p.parcelas, p.parcela, u.id));
  }
  for (const pd of preco.pendencias_desconto) {
    stmts.push(env.DB.prepare(`
      INSERT INTO aprovacoes (tipo, venda_id, alvo_tabela, alvo_id, original_json, solicitado_json, impacto_valor, motivo, solicitante_id)
      VALUES ('desconto', ${vSub}, 'venda_itens', (SELECT id FROM venda_itens WHERE venda_id = ${vSub} AND ordem = ?), ?, ?, ?, ?, ?)`).bind(
      numero, numero, pd.ordem, json({ valor: pd.bruto }), json({ desconto: pd.desconto, pct: pd.pct, confirmar_apos: !comoOrcamento, sem_tabela: pd.sem_tabela || undefined }),
      -pd.desconto, `${pd.sem_tabela ? 'Preço de' : `Desconto de ${pd.pct}% em`} ${pd.descricao}${pd.motivo ? ` · ${pd.motivo}` : ''}${pd.justificativa ? ` · ${pd.justificativa}` : ''}`, u.id,
    ));
  }
  stmts.push(env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, para, detalhe, usuario_id) VALUES (${vSub}, 'comercial', 'criada', ?, ?, ?)`)
    .bind(numero, statusInicial, `${comoOrcamento ? 'Orçamento' : 'Pedido'} criado: ${preco.itens.length} item(ns), total ${preco.total.toFixed(2)}${temPendencia ? ' · desconto aguardando aprovação' : ''}`, u.id));
  try {
    await env.DB.batch(stmts);
  } catch (e) {
    if (chave && /UNIQUE/i.test(String(e?.message))) {
      const ja = await env.DB.prepare(`SELECT id FROM vendas WHERE chave_idempotencia = ?`).bind(chave).first('id');
      if (ja) return { ...(await detalheVenda(env, u, ja)), repetido: true };
    }
    throw e;
  }
  const id = await env.DB.prepare(`SELECT id FROM vendas WHERE numero = ?`).bind(numero).first('id');
  await registrar(env, u.id, comoOrcamento ? 'orcamento_criado' : 'pedido_criado', numero, `${cliente.nome} · total ${preco.total.toFixed(2)}`);
  if (!comoOrcamento && !temPendencia) return confirmarVenda(env, u, id, { interno: true });
  return detalheVenda(env, u, id);
}

// Orçamento → pedido, ou pedido que esperava aprovação de desconto → confirmado.
export async function confirmarVenda(env, u, id, opc = {}) {
  if (!opc.interno) exigirVenda(u, 'vendas_criar');
  const v = await env.DB.prepare(`SELECT * FROM vendas WHERE id = ?`).bind(Number(id)).first();
  if (!v) throw new Erro(404, 'Pedido não encontrado.');
  if (v.status_comercial === 'confirmado') return detalheVenda(env, u, v.id);
  if (['cancelado', 'perdido'].includes(v.status_comercial)) throw new Erro(400, 'Pedido cancelado ou perdido não pode ser confirmado.');
  const pend = await env.DB.prepare(`SELECT COUNT(*) n FROM aprovacoes WHERE venda_id = ? AND status IN ('pendente','esclarecimento')`).bind(v.id).first('n');
  if (pend > 0) throw new Erro(400, 'Há solicitação aguardando aprovação da gestão. O pedido é confirmado assim que ela decidir.');
  const precoRecusado = await env.DB.prepare(`SELECT decisao_obs FROM aprovacoes WHERE venda_id = ? AND tipo = 'desconto' AND status = 'recusada' AND json_extract(solicitado_json, '$.sem_tabela') = 1 LIMIT 1`).bind(v.id).first();
  if (precoRecusado) throw new Erro(400, `A gestão recusou o preço combinado${precoRecusado.decisao_obs ? `: ${precoRecusado.decisao_obs}` : ''}. Repita o pedido com outro preço.`);
  // Orçamento convertido: preços continuam os congelados no orçamento enquanto ele estiver válido.
  if (v.validade_orcamento && v.validade_orcamento < hojeBR() && !u.gestao) {
    throw new Erro(400, 'Orçamento vencido. Faça um novo orçamento com os preços de hoje.');
  }
  const itens = (await env.DB.prepare(`SELECT * FROM venda_itens WHERE venda_id = ? AND status = 'ativo' ORDER BY ordem`).bind(v.id).all()).results || [];
  // Última conferência antes de fechar: crédito do cliente e saldo FLEX (o orçamento pode ter sido feito dias atrás).
  if (!u.gestao && !pode(u, 'aprovar')) {
    const pags = (await env.DB.prepare(`SELECT * FROM venda_pagamentos WHERE venda_id = ? AND status = 'previsto'`).bind(v.id).all()).results || [];
    const motivos = [];
    const credito = await Com.conferirCredito(env, v.cliente_id, pags);
    if (credito) motivos.push(credito);
    const { flex } = await Com.regrasComerciais(env);
    const efeito = flex.ligado && !flex.simulacao ? round2(itens.reduce((s, i) => s + (i.flex_ref_unit == null ? 0 : Number(i.total) - i.flex_ref_unit * i.quantidade), 0)) : 0;
    const dono = efeito < 0 ? await Com.donoDoFlex(env, u, v.criado_por) : null;
    if (dono) {
      const jaAprovado = await env.DB.prepare(`SELECT id FROM aprovacoes WHERE venda_id = ? AND tipo = 'desconto' AND status = 'aprovada' LIMIT 1`).bind(v.id).first();
      const { saldo } = await Com.saldoFlex(env, dono);
      if (!jaAprovado && -efeito > Math.max(0, saldo) + 0.005) motivos.push(`O pedido usa ${Com.reais(-efeito)} de FLEX e o saldo é ${Com.reais(saldo)}`);
    }
    if (motivos.length) {
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO aprovacoes (tipo, venda_id, alvo_tabela, alvo_id, solicitado_json, impacto_valor, motivo, solicitante_id) VALUES ('liberacao_excepcional', ?, 'vendas', ?, ?, ?, ?, ?)`)
          .bind(v.id, v.id, json({ acao: 'fechar_pedido', confirmar_apos: true }), Number(v.total), motivos.join(' · '), u.id),
        env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, detalhe, usuario_id) VALUES (?, 'aprovacao', 'liberacao_solicitada', ?, ?)`).bind(v.id, motivos.join(' · '), u.id),
      ]);
      return { ...(await detalheVenda(env, u, v.id)), aguardando_aprovacao: true };
    }
  }
  let numero = v.numero;
  const stmts = [];
  if (numero.startsWith('ORC')) {
    numero = await numerar(env, 'PED');
    stmts.push(env.DB.prepare(`UPDATE vendas SET numero = ?, orcamento_numero = COALESCE(orcamento_numero, ?) WHERE id = ?`).bind(numero, v.numero, v.id));
  }
  const cliente = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(v.cliente_id).first();
  const contratoOk = await env.DB.prepare(`SELECT id FROM contratos WHERE cliente_id = ? AND assinado_em IS NOT NULL AND status NOT IN ('arquivado','cancelado') AND (contrato_mae = 1 OR tipo = 'contrato_mae') AND data_devolucao >= ? LIMIT 1`).bind(v.cliente_id, v.entrega_data || hojeBR()).first('id');
  const plano = planejarTarefas({ ...v, numero }, itens, { contratoOk: Boolean(contratoOk), cliente });
  for (const t of plano.tarefas) {
    stmts.push(env.DB.prepare(`
      INSERT INTO tarefas (venda_id, venda_item_id, setor, titulo, detalhe_json, responsavel_funcao, responsavel_id, prazo, prioridade, status, depende_de)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(
      v.id, t.venda_item_id || null, t.setor, t.titulo, json(t.detalhe || {}), t.responsavel_funcao, t.responsavel_id || null,
      t.prazo, t.prioridade || 2, t.depende_de.length ? 'bloqueada' : 'pendente', json(t.depende_de),
    ));
  }
  stmts.push(env.DB.prepare(`
    UPDATE vendas SET status_comercial = 'confirmado', confirmado_em = datetime('now'), status_producao = ?, status_logistico = ?,
      status_fiscal = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(plano.status_producao, plano.status_logistico, plano.status_fiscal, v.id));
  stmts.push(env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, de, para, detalhe, usuario_id) VALUES (?, 'comercial', 'confirmado', ?, 'confirmado', ?, ?)`)
    .bind(v.id, v.status_comercial, `Pedido ${numero} confirmado · ${plano.tarefas.length} tarefa(s) criada(s)`, u.id));
  // CRM: oportunidade ligada vira ganha.
  stmts.push(env.DB.prepare(`UPDATE crm_oportunidades SET etapa = 'ganha', venda_id = ?, atualizado_em = datetime('now') WHERE etapa NOT IN ('ganha','perdida') AND (venda_id = ? OR (cliente_id = ? AND id = (SELECT MAX(id) FROM crm_oportunidades WHERE cliente_id = ? AND etapa NOT IN ('ganha','perdida'))))`)
    .bind(v.id, v.id, v.cliente_id, v.cliente_id));
  await env.DB.batch(stmts);
  // Reserva no estoque local o que o pedido usa. Falta não trava a venda: fica avisado no pedido.
  const { faltas } = await (await import('./estoque.js')).reservarVenda(env, u, v.id);
  if (faltas.length) {
    await env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, detalhe, usuario_id) VALUES (?, 'producao', 'falta_estoque', ?, ?)`)
      .bind(v.id, `Saldo local insuficiente: ${faltas.join(', ')}`, u.id).run();
  }
  await Com.lancarFlex(env, u, v, itens);
  await recalcularStatus(env, v.id);
  await Com.ajustarFlexPorPagamento(env, v.id);
  await registrar(env, u.id, 'pedido_confirmado', numero, `${cliente?.nome || ''} · total ${Number(v.total).toFixed(2)}`);
  return detalheVenda(env, u, v.id);
}

// ---------- pedido → tarefas por setor ----------
// Cada setor só entra quando o item precisa dele. Dependências são por setor dentro do pedido:
// a tarefa fica "bloqueada" até as tarefas das quais depende estarem concluídas.
export function planejarTarefas(v, itens, { contratoOk = false } = {}) {
  const prazo = v.entrega_data || hojeBR();
  const prazoHora = v.entrega_hora ? `${prazo} ${v.entrega_hora}` : prazo;
  const tarefas = [];
  const temItem = (f) => itens.some(f);
  // Personalização entra quando há item de personalização ou texto aprovado num balão/decoração.
  const precisaPers = (i) => i.tipo === 'personalizacao' || Boolean(String(parse(i.config_json, {}).texto || '').trim());
  const fisicos = itens.filter((i) => ['produto', 'balao_cheio', 'decoracao', 'gas'].includes(i.tipo));
  const precisaMontagem = temItem((i) => i.tipo === 'balao_cheio' || i.tipo === 'decoracao');
  const precisaPersonalizacao = temItem(precisaPers);
  const gasComodato = itens.filter((i) => i.tipo === 'gas' && i.modalidade_gas !== 'traz_enche');
  const trazEnche = itens.filter((i) => i.tipo === 'gas' && i.modalidade_gas === 'traz_enche');

  const separaveis = fisicos.filter((i) => i.tipo !== 'gas' || i.modalidade_gas !== 'traz_enche');
  if (separaveis.length) {
    tarefas.push({
      setor: 'separacao', titulo: `Separar pedido ${v.numero}`, responsavel_funcao: 'estoque', prazo: prazoHora, prioridade: 1, depende_de: [],
      detalhe: { itens: separaveis.map((i) => ({ venda_item_id: i.id, descricao: i.descricao, quantidade: i.quantidade, unidade: i.unidade, capacidade: i.capacidade, ficha: parse(i.ficha_json, null) })) },
    });
  }
  // O contrato cita o cilindro separado: a assinatura vem depois da separação e antes da saída.
  if (gasComodato.length && !contratoOk) {
    tarefas.push({ setor: 'contrato', titulo: `Contrato para o cliente assinar · ${v.numero}`, responsavel_funcao: 'vendas', responsavel_id: v.vendedor_id, prazo, prioridade: 1, depende_de: ['separacao'] });
  }
  for (const i of trazEnche) {
    tarefas.push({ setor: 'estoque', venda_item_id: i.id, titulo: `Encher casco do cliente (${i.capacidade}) · ${v.numero}`, responsavel_funcao: 'estoque', prazo: prazoHora, prioridade: 1, depende_de: [] });
  }
  if (precisaPersonalizacao) {
    tarefas.push({
      setor: 'personalizacao', titulo: `Personalizar · ${v.numero}`, responsavel_funcao: 'personalizacao', prazo: prazoHora, prioridade: 1, depende_de: ['separacao'],
      detalhe: { itens: itens.filter(precisaPers).map((i) => ({ venda_item_id: i.id, descricao: i.descricao, config: parse(i.config_json, {}) })) },
    });
  }
  if (precisaMontagem) {
    tarefas.push({
      setor: 'montagem', titulo: `Montar · ${v.numero}`, responsavel_funcao: 'montagem', prazo: prazoHora, prioridade: 1,
      depende_de: precisaPersonalizacao ? ['separacao', 'personalizacao'] : ['separacao'],
      detalhe: { itens: itens.filter((i) => i.tipo === 'balao_cheio' || i.tipo === 'decoracao').map((i) => ({ venda_item_id: i.id, descricao: i.descricao, quantidade: i.quantidade, config: parse(i.config_json, {}), ficha: parse(i.ficha_json, null) })) },
    });
  }
  const anteriores = [...new Set(tarefas.map((t) => t.setor))];
  if (v.entrega_modo !== 'retirada_imediata' || anteriores.length) {
    const ehRetirada = v.entrega_modo === 'retirada_imediata' || v.entrega_modo === 'retirada_agendada';
    // Cilindro saindo no balcão passa pelo estoque (registro oficial da saída e do comodato).
    const comGas = separaveis.some((i) => i.tipo === 'gas');
    const respBalcao = comGas ? 'estoque' : 'vendas';
    tarefas.push({
      setor: 'expedicao',
      titulo: ehRetirada ? `Entregar no balcão · ${v.numero}` : v.entrega_modo === 'montagem_local' ? `Montagem no local · ${v.numero}` : `Entregar · ${v.numero}`,
      responsavel_funcao: ehRetirada ? respBalcao : 'motorista', responsavel_id: ehRetirada && !comGas ? v.vendedor_id : null,
      prazo: prazoHora, prioridade: 1, depende_de: anteriores,
      detalhe: { modo: v.entrega_modo, endereco: v.entrega_endereco, janela: v.entrega_janela, recebedor: v.entrega_recebedor, com_gas: comGas },
    });
  }
  const statusProducao = precisaMontagem || precisaPersonalizacao || separaveis.length ? 'aguardando_separacao' : 'nao_necessaria';
  const statusLogistico = v.entrega_modo === 'retirada_imediata' ? (anteriores.length ? 'aguardando' : 'retirado') : 'agendado';
  return { tarefas, status_producao: statusProducao, status_logistico: statusLogistico, status_fiscal: 'pendente' };
}

// Status derivados das tarefas e pagamentos. Nunca marca pagamento como confirmado por conta própria.
export async function recalcularStatus(env, vendaId, usuarioId = null) {
  const v = await env.DB.prepare(`SELECT * FROM vendas WHERE id = ?`).bind(vendaId).first();
  if (!v || v.status_comercial !== 'confirmado') return v;
  const ts = (await env.DB.prepare(`SELECT setor, status FROM tarefas WHERE venda_id = ? AND status <> 'cancelada'`).bind(vendaId).all()).results || [];
  const pg = await env.DB.prepare(`SELECT COALESCE(SUM(CASE WHEN status='confirmado' THEN valor END),0) conf, COUNT(*) n, COALESCE(SUM(CASE WHEN status='previsto' AND forma='faturado' THEN valor END),0) fat FROM venda_pagamentos WHERE venda_id = ?`).bind(vendaId).first();
  const st = (s) => ts.filter((t) => t.setor === s);
  const feito = (s) => st(s).length > 0 && st(s).every((t) => t.status === 'concluida');
  const andando = (s) => st(s).some((t) => ['em_andamento', 'pausada'].includes(t.status));
  let prod = v.status_producao;
  if (prod !== 'nao_necessaria') {
    if (['montagem', 'personalizacao', 'separacao'].every((s) => !st(s).length || feito(s))) prod = 'pronto';
    else if (st('montagem').length && (andando('montagem') || (feito('separacao') && (!st('personalizacao').length || feito('personalizacao'))))) prod = 'montagem';
    else if (st('personalizacao').length && (andando('personalizacao') || feito('separacao'))) prod = 'personalizacao';
    else if (andando('separacao')) prod = 'em_separacao';
    else prod = 'aguardando_separacao';
  }
  let log = v.status_logistico;
  const exp = st('expedicao');
  if (exp.length) {
    if (exp.every((t) => t.status === 'concluida')) log = v.entrega_modo.startsWith('retirada') ? 'retirado' : 'entregue';
    else if (exp.some((t) => t.status === 'em_andamento')) log = 'em_rota';
    else if (exp.some((t) => t.status === 'aguardando')) log = 'ocorrencia';
    else if (exp.every((t) => t.status === 'pendente')) log = 'liberado';
    else log = v.entrega_modo.startsWith('retirada') ? 'aguardando' : 'agendado';
  }
  const conf = round2(Number(pg.conf || 0));
  let fin = v.status_financeiro;
  if (fin !== 'estornado') {
    if (conf >= Number(v.total) - 0.005 && Number(v.total) > 0) fin = 'confirmado';
    else if (conf > 0) fin = 'parcial';
    else if (Number(pg.fat || 0) > 0) fin = 'faturado_prazo';
    else fin = 'pendente';
  }
  const muda = [];
  if (prod !== v.status_producao) muda.push(['producao', v.status_producao, prod]);
  if (log !== v.status_logistico) muda.push(['logistica', v.status_logistico, log]);
  if (fin !== v.status_financeiro) muda.push(['financeiro', v.status_financeiro, fin]);
  if (!muda.length && conf === Number(v.valor_confirmado)) return v;
  const stmts = [env.DB.prepare(`UPDATE vendas SET status_producao = ?, status_logistico = ?, status_financeiro = ?, valor_confirmado = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(prod, log, fin, conf, vendaId)];
  for (const [dim, de, para] of muda) stmts.push(env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, de, para, usuario_id) VALUES (?,?, 'status', ?,?,?)`).bind(vendaId, dim, de, para, usuarioId));
  await env.DB.batch(stmts);
  return { ...v, status_producao: prod, status_logistico: log, status_financeiro: fin };
}

// ---------- leitura ----------
const ROTULOS = {
  comercial: { rascunho: 'Rascunho', orcamento: 'Orçamento', enviado: 'Enviado', aprovado: 'Aprovado', confirmado: 'Confirmado', cancelado: 'Cancelado', perdido: 'Perdido' },
  financeiro: { pendente: 'A receber', parcial: 'Pago em parte', confirmado: 'Pago', faturado_prazo: 'Faturado a prazo', vencido: 'Vencido', estornado: 'Estornado' },
  fiscal: { nao_aplicavel: 'Sem nota', pendente: 'Nota pendente', aguardando_externo: 'Nota no sistema externo', emitido: 'Nota emitida', cancelado: 'Nota cancelada' },
  producao: { nao_necessaria: 'Sem produção', aguardando_separacao: 'Aguardando separação', em_separacao: 'Em separação', personalizacao: 'Personalização', montagem: 'Montagem', conferencia: 'Conferência', pronto: 'Pronto' },
  logistica: { nao_necessaria: 'Sem entrega', aguardando: 'Aguardando', agendado: 'Agendado', liberado: 'Liberado', em_rota: 'Em rota', entregue: 'Entregue', retirado: 'Retirado', ocorrencia: 'Ocorrência' },
};
export function resumoStatus(v) {
  if (v.status_comercial === 'cancelado') return 'Cancelado';
  if (v.status_comercial === 'perdido') return 'Perdido';
  if (v.status_comercial !== 'confirmado') return ROTULOS.comercial[v.status_comercial] || v.status_comercial;
  if (['entregue', 'retirado'].includes(v.status_logistico)) return v.status_financeiro === 'confirmado' ? 'Concluído' : 'Entregue · a receber';
  if (v.status_logistico === 'ocorrencia') return 'Ocorrência na entrega';
  if (v.status_producao === 'pronto') return 'Pronto para sair';
  if (v.status_producao !== 'nao_necessaria') return ROTULOS.producao[v.status_producao];
  return ROTULOS.logistica[v.status_logistico] || 'Em andamento';
}

export async function detalheVenda(env, u, id) {
  exigirVenda(u, 'vendas_ver');
  const v = await env.DB.prepare(`
    SELECT v.*, c.nome cliente_nome, c.telefone cliente_telefone, c.whatsapp cliente_whatsapp, uv.nome vendedor_nome
    FROM vendas v JOIN clientes c ON c.id = v.cliente_id LEFT JOIN usuarios uv ON uv.id = v.vendedor_id WHERE v.id = ?`).bind(Number(id)).first();
  if (!v) throw new Erro(404, 'Pedido não encontrado.');
  const [itens, pags, evs, tarefas, aprov] = await Promise.all([
    env.DB.prepare(`SELECT * FROM venda_itens WHERE venda_id = ? ORDER BY ordem`).bind(v.id).all(),
    env.DB.prepare(`SELECT p.*, u.nome confirmado_por_nome FROM venda_pagamentos p LEFT JOIN usuarios u ON u.id = p.confirmado_por WHERE p.venda_id = ? ORDER BY p.id`).bind(v.id).all(),
    env.DB.prepare(`SELECT e.*, u.nome usuario_nome FROM venda_eventos e LEFT JOIN usuarios u ON u.id = e.usuario_id WHERE e.venda_id = ? ORDER BY e.id`).bind(v.id).all(),
    env.DB.prepare(`SELECT t.*, u.nome responsavel_nome FROM tarefas t LEFT JOIN usuarios u ON u.id = t.responsavel_id WHERE t.venda_id = ? ORDER BY t.id`).bind(v.id).all(),
    env.DB.prepare(`SELECT a.*, u.nome solicitante_nome FROM aprovacoes a LEFT JOIN usuarios u ON u.id = a.solicitante_id WHERE a.venda_id = ? ORDER BY a.id`).bind(v.id).all(),
  ]);
  const verCustos = pode(u, 'ver_custos');
  const semCusto = (o) => { if (verCustos) return o; const { custo_previsto, custo_realizado, custo_unit_previsto, ...r } = o; return r; };
  const aguardaAprovacao = v.status_comercial !== 'confirmado' && (aprov.results || []).some((a) => ['pendente', 'esclarecimento'].includes(a.status));
  const out = semCusto({
    ...v,
    resumo: aguardaAprovacao ? 'Aguardando aprovação da gestão' : resumoStatus(v),
    aguarda_aprovacao: aguardaAprovacao,
    rotulos: {
      comercial: ROTULOS.comercial[v.status_comercial], financeiro: ROTULOS.financeiro[v.status_financeiro], fiscal: ROTULOS.fiscal[v.status_fiscal],
      producao: ROTULOS.producao[v.status_producao], logistica: ROTULOS.logistica[v.status_logistico],
    },
    itens: (itens.results || []).map((i) => semCusto({ ...i, config: parse(i.config_json, {}), ficha: parse(i.ficha_json, null) })),
    pagamentos: pags.results || [],
    eventos: evs.results || [],
    tarefas: (tarefas.results || []).map((t) => ({ ...t, detalhe: parse(t.detalhe_json, {}), depende_de: parse(t.depende_de, []) })),
    aprovacoes: aprov.results || [],
  });
  if (verCustos) {
    // Margem prevista só quando todos os itens têm custo conhecido (decoração sem ficha técnica não tem).
    out.custo_incompleto = out.itens.some((i) => i.ficha?.sem_ficha_tecnica);
    out.margem_prevista = Number(v.total) > 0 && !out.custo_incompleto ? round2(((Number(v.total) - Number(v.custo_previsto)) / Number(v.total)) * 100) : null;
    if (v.custo_realizado != null) out.margem_realizada = Number(v.total) > 0 ? round2(((Number(v.total) - Number(v.custo_realizado)) / Number(v.total)) * 100) : null;
  }
  return out;
}

export async function listarVendas(env, u, q = new URLSearchParams()) {
  exigirVenda(u, 'vendas_ver');
  const where = [];
  const bind = [];
  const status = q.get('status');
  if (status === 'orcamentos') where.push(`v.status_comercial IN ('rascunho','orcamento','enviado','aprovado')`);
  else if (status === 'abertos') where.push(`v.status_comercial = 'confirmado' AND NOT (v.status_logistico IN ('entregue','retirado','nao_necessaria') AND v.status_financeiro IN ('confirmado'))`);
  else if (status === 'nota') where.push(`v.status_comercial = 'confirmado' AND v.status_fiscal IN ('pendente','aguardando_externo')`);
  else if (status === 'a_receber') where.push(`v.status_comercial = 'confirmado' AND v.status_financeiro IN ('pendente','parcial','faturado_prazo','vencido')`);
  else if (status && ROTULOS.comercial[status]) { where.push('v.status_comercial = ?'); bind.push(status); }
  if (q.get('cliente_id')) { where.push('v.cliente_id = ?'); bind.push(Number(q.get('cliente_id'))); }
  if (q.get('minhas') === '1') { where.push('v.vendedor_id = ?'); bind.push(u.id); }
  const busca = String(q.get('q') || '').trim();
  if (busca) { where.push(`(v.numero LIKE ? OR v.orcamento_numero LIKE ? OR c.nome LIKE ? OR c.telefone LIKE ? OR v.pedido_gestor LIKE ?)`); const l = `%${busca}%`; bind.push(l, l, l, l, l); }
  const limite = Math.min(100, Math.max(1, Number(q.get('limite') || 30)));
  const pagina = Math.max(1, Number(q.get('pagina') || 1));
  const rows = (await env.DB.prepare(`
    SELECT v.id, v.numero, v.orcamento_numero, v.cliente_id, c.nome cliente_nome, v.total, v.status_comercial, v.status_financeiro, v.status_fiscal,
           v.status_producao, v.status_logistico, v.entrega_modo, v.entrega_data, v.entrega_hora, v.criado_em, uv.nome vendedor_nome,
           (SELECT COUNT(*) FROM aprovacoes a WHERE a.venda_id = v.id AND a.status IN ('pendente','esclarecimento')) aprovacoes_abertas
    FROM vendas v JOIN clientes c ON c.id = v.cliente_id LEFT JOIN usuarios uv ON uv.id = v.vendedor_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY v.id DESC LIMIT ? OFFSET ?`).bind(...bind, limite + 1, (pagina - 1) * limite).all()).results || [];
  return { itens: rows.slice(0, limite).map((v) => ({ ...v, resumo: v.aprovacoes_abertas && v.status_comercial !== 'confirmado' && !['cancelado', 'perdido'].includes(v.status_comercial) ? 'Aguardando aprovação' : resumoStatus(v) })), tem_mais: rows.length > limite, pagina };
}

// ---------- pagamentos ----------
export async function adicionarPagamento(env, u, vendaId, b = {}) {
  exigirVenda(u, 'vendas_criar');
  const v = await env.DB.prepare(`SELECT id, cliente_id, total, status_comercial FROM vendas WHERE id = ?`).bind(Number(vendaId)).first();
  if (!v) throw new Erro(404, 'Pedido não encontrado.');
  if (['cancelado', 'perdido'].includes(v.status_comercial)) throw new Erro(400, 'Pedido cancelado.');
  const atual = await env.DB.prepare(`SELECT COALESCE(SUM(valor),0) s FROM venda_pagamentos WHERE venda_id = ? AND status IN ('previsto','confirmado')`).bind(v.id).first('s');
  const { pags } = validarPagamentos([b], Number(v.total) - Number(atual));
  if (v.status_comercial === 'confirmado' && !u.gestao) {
    const barrado = await Com.conferirCredito(env, v.cliente_id, pags);
    if (barrado) throw new Erro(400, `${barrado}. Combine outra forma de pagamento ou peça à gestão para registrar.`);
  }
  await env.DB.batch([
    ...pags.map((p) => env.DB.prepare(`INSERT INTO venda_pagamentos (venda_id, forma, tipo, valor, vencimento, obs, parcelas, parcela, criado_por) VALUES (?,?,?,?,?,?,?,?,?)`).bind(v.id, p.forma, p.tipo, p.valor, p.vencimento, p.obs, p.parcelas, p.parcela, u.id)),
    env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, detalhe, usuario_id) VALUES (?, 'financeiro', 'pagamento_previsto', ?, ?)`).bind(v.id, pags.map((p) => `${p.forma} ${p.valor.toFixed(2)}${p.parcela ? ` (${p.parcela})` : ''}`).join(' + '), u.id),
  ]);
  await recalcularStatus(env, v.id, u.id);
  return detalheVenda(env, u, v.id);
}

// Enquanto o pagamento não entrou, a forma e o vencimento combinados podem mudar (ex.: crédito recusado → PIX).
export async function trocarPagamento(env, u, pagamentoId, b = {}) {
  exigirVenda(u, 'vendas_criar');
  const p = await env.DB.prepare(`SELECT p.*, v.cliente_id, v.status_comercial FROM venda_pagamentos p JOIN vendas v ON v.id = p.venda_id WHERE p.id = ?`).bind(Number(pagamentoId)).first();
  if (!p) throw new Erro(404, 'Pagamento não encontrado.');
  if (p.status !== 'previsto' || ['cancelado', 'perdido'].includes(p.status_comercial)) throw new Erro(400, 'Este pagamento não pode mais ser alterado.');
  if (!FORMAS_PAGAMENTO.includes(b.forma)) throw new Erro(400, 'Forma de pagamento inválida.');
  const venc = limpo(b.vencimento);
  if (venc && !/^\d{4}-\d{2}-\d{2}$/.test(venc)) throw new Erro(400, 'Vencimento inválido.');
  if (p.status_comercial === 'confirmado' && !u.gestao) {
    if (Com.A_PRAZO.includes(p.forma) && Com.A_PRAZO.includes(b.forma)) throw new Erro(403, 'Só a gestão muda o vencimento de um pedido já fechado.');
    const barrado = await Com.conferirCredito(env, p.cliente_id, [{ forma: b.forma, valor: p.valor, vencimento: venc }]);
    if (barrado) throw new Erro(400, barrado);
  }
  await env.DB.batch([
    env.DB.prepare(`UPDATE venda_pagamentos SET forma = ?, vencimento = ? WHERE id = ? AND status = 'previsto'`).bind(b.forma, venc, p.id),
    env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, de, para, detalhe, usuario_id) VALUES (?, 'financeiro', 'pagamento_alterado', ?, ?, ?, ?)`).bind(p.venda_id, p.forma, b.forma, venc ? `vencimento ${venc}` : null, u.id),
  ]);
  await recalcularStatus(env, p.venda_id, u.id);
  return detalheVenda(env, u, p.venda_id);
}

// A nota fiscal ainda sai pelo Gestor: aqui fica o número, para nenhum pedido ficar sem nota.
export async function registrarNota(env, u, vendaId, b = {}) {
  if (!u?.gestao && !['confirmar_pagamento', 'vendas_criar', 'cobranca_diarias'].some((p) => pode(u, p))) throw new Erro(403, 'Sem permissão para registrar nota.');
  const n = String(b.numero || '').trim();
  if (!/^[\dA-Za-z./-]{1,20}$/.test(n)) throw new Erro(400, 'Informe o número da nota emitida.');
  const v = await env.DB.prepare(`SELECT id, numero, status_comercial, status_fiscal, nota_numero FROM vendas WHERE id = ?`).bind(Number(vendaId)).first();
  if (!v) throw new Erro(404, 'Pedido não encontrado.');
  if (v.status_comercial !== 'confirmado') throw new Erro(400, 'Só pedido fechado recebe nota.');
  const outra = await env.DB.prepare(`SELECT numero FROM vendas WHERE nota_numero = ? AND id <> ?`).bind(n, v.id).first('numero');
  if (outra) throw new Erro(409, `A nota ${n} já está no pedido ${outra}.`);
  await env.DB.batch([
    env.DB.prepare(`UPDATE vendas SET nota_numero = ?, nota_em = datetime('now'), status_fiscal = 'emitido', atualizado_em = datetime('now') WHERE id = ?`).bind(n, v.id),
    env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, de, para, usuario_id) VALUES (?, 'fiscal', 'nota_registrada', ?, ?, ?)`).bind(v.id, v.nota_numero || null, n, u.id),
  ]);
  return detalheVenda(env, u, v.id);
}

// Só financeiro ou gestão confirma que o dinheiro entrou. Selecionar a forma não confirma nada.
export async function confirmarPagamento(env, u, pagamentoId, b = {}) {
  if (!pode(u, 'confirmar_pagamento')) {
    await registrar(env, u?.id, 'acesso_negado', `pagamento #${pagamentoId}`, 'Tentativa de confirmar pagamento sem permissão');
    throw new Erro(403, 'Só o financeiro ou a gestão confirma pagamento.');
  }
  const p = await env.DB.prepare(`SELECT * FROM venda_pagamentos WHERE id = ?`).bind(Number(pagamentoId)).first();
  if (!p) throw new Erro(404, 'Pagamento não encontrado.');
  const acao = b.acao === 'estornar' ? 'estornar' : 'confirmar';
  if (acao === 'confirmar') {
    if (p.status === 'confirmado') return detalheVenda(env, u, p.venda_id);
    if (p.status !== 'previsto') throw new Erro(400, 'Este pagamento não está a confirmar.');
    await env.DB.batch([
      env.DB.prepare(`UPDATE venda_pagamentos SET status = 'confirmado', confirmado_por = ?, confirmado_em = datetime('now'), comprovante = COALESCE(?, comprovante) WHERE id = ? AND status = 'previsto'`).bind(u.id, limpo(b.comprovante), p.id),
      env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, detalhe, usuario_id) VALUES (?, 'financeiro', 'pagamento_confirmado', ?, ?)`).bind(p.venda_id, `${p.forma} ${Number(p.valor).toFixed(2)}`, u.id),
    ]);
  } else {
    if (p.status !== 'confirmado') throw new Erro(400, 'Só pagamento confirmado pode ser estornado.');
    const motivo = limpo(b.motivo);
    if (!motivo) throw new Erro(400, 'Informe o motivo do estorno.');
    await env.DB.batch([
      env.DB.prepare(`UPDATE venda_pagamentos SET status = 'estornado', obs = trim(COALESCE(obs,'') || ' · estorno: ' || ?) WHERE id = ?`).bind(motivo, p.id),
      env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, detalhe, usuario_id) VALUES (?, 'financeiro', 'pagamento_estornado', ?, ?)`).bind(p.venda_id, `${p.forma} ${Number(p.valor).toFixed(2)} · ${motivo}`, u.id),
    ]);
  }
  await registrar(env, u.id, acao === 'confirmar' ? 'pagamento_confirmado' : 'pagamento_estornado', `pagamento #${p.id}`, `${p.forma} ${Number(p.valor).toFixed(2)}`);
  await recalcularStatus(env, p.venda_id, u.id);
  await Com.ajustarFlexPorPagamento(env, p.venda_id);
  return detalheVenda(env, u, p.venda_id);
}

// ---------- cancelamento ----------
// Antes da separação: a vendedora cancela. Depois que a separação ou a produção começou, vira pedido de
// cancelamento para a gestão (material já saiu da prateleira). Material separado volta por tarefa de estoque.
export async function cancelarVenda(env, u, id, b = {}) {
  exigirVenda(u, 'vendas_criar');
  const motivo = limpo(b.motivo);
  if (!motivo) throw new Erro(400, 'Informe o motivo do cancelamento.');
  const v = await env.DB.prepare(`SELECT * FROM vendas WHERE id = ?`).bind(Number(id)).first();
  if (!v) throw new Erro(404, 'Pedido não encontrado.');
  if (['cancelado', 'perdido'].includes(v.status_comercial)) return detalheVenda(env, u, v.id);
  if (v.status_comercial !== 'confirmado') {
    const perdido = MOTIVOS_PERDA.includes(b.motivo_perda);
    await env.DB.batch([
      env.DB.prepare(`UPDATE vendas SET status_comercial = ?, motivo_perda = ?, motivo_cancelamento = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(perdido ? 'perdido' : 'cancelado', perdido ? b.motivo_perda : null, motivo, v.id),
      env.DB.prepare(`UPDATE aprovacoes SET status = 'cancelada' WHERE venda_id = ? AND status = 'pendente'`).bind(v.id),
      env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, de, para, detalhe, usuario_id) VALUES (?, 'comercial', ?, ?, ?, ?, ?)`).bind(v.id, perdido ? 'perdido' : 'cancelado', v.status_comercial, perdido ? 'perdido' : 'cancelado', motivo, u.id),
    ]);
    return detalheVenda(env, u, v.id);
  }
  const ts = (await env.DB.prepare(`SELECT * FROM tarefas WHERE venda_id = ? AND status <> 'cancelada'`).bind(v.id).all()).results || [];
  const comecou = ts.some((t) => ['separacao', 'personalizacao', 'montagem', 'estoque'].includes(t.setor) && t.status !== 'pendente' && t.status !== 'bloqueada');
  const saiu = ts.some((t) => t.setor === 'expedicao' && t.status === 'concluida');
  if (saiu) throw new Erro(400, 'O pedido já foi entregue. Registre devolução ou estorno em vez de cancelar.');
  if (comecou && !u.gestao) {
    const ja = await env.DB.prepare(`SELECT id FROM aprovacoes WHERE venda_id = ? AND tipo = 'cancelamento' AND status = 'pendente'`).bind(v.id).first('id');
    if (!ja) {
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO aprovacoes (tipo, venda_id, alvo_tabela, alvo_id, original_json, solicitado_json, impacto_valor, motivo, solicitante_id) VALUES ('cancelamento', ?, 'vendas', ?, ?, ?, ?, ?, ?)`)
          .bind(v.id, v.id, json({ status_producao: v.status_producao }), json({ cancelar: true }), -Number(v.total), motivo, u.id),
        env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, detalhe, usuario_id) VALUES (?, 'comercial', 'cancelamento_solicitado', ?, ?)`).bind(v.id, motivo, u.id),
      ]);
    }
    return { ...(await detalheVenda(env, u, v.id)), aguardando_aprovacao: true };
  }
  await executarCancelamento(env, u, v, ts, motivo);
  return detalheVenda(env, u, v.id);
}

async function executarCancelamento(env, u, v, ts, motivo) {
  const separado = ts.some((t) => t.setor === 'separacao' && ['em_andamento', 'concluida', 'pausada'].includes(t.status));
  const stmts = [
    env.DB.prepare(`UPDATE vendas SET status_comercial = 'cancelado', motivo_cancelamento = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(motivo, v.id),
    env.DB.prepare(`UPDATE tarefas SET status = 'cancelada', atualizado_em = datetime('now') WHERE venda_id = ? AND status NOT IN ('concluida','cancelada')`).bind(v.id),
    env.DB.prepare(`UPDATE venda_pagamentos SET status = 'cancelado' WHERE venda_id = ? AND status = 'previsto'`).bind(v.id),
    env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, de, para, detalhe, usuario_id) VALUES (?, 'comercial', 'cancelado', 'confirmado', 'cancelado', ?, ?)`).bind(v.id, motivo, u.id),
  ];
  if (separado) {
    stmts.push(env.DB.prepare(`INSERT INTO tarefas (venda_id, setor, titulo, responsavel_funcao, prazo, prioridade, status, detalhe_json) VALUES (?, 'estoque', ?, 'estoque', ?, 1, 'pendente', ?)`)
      .bind(v.id, `Devolver ao estoque o material separado · ${v.numero} (cancelado)`, hojeBR(), json({ motivo: 'cancelamento', venda_numero: v.numero })));
  }
  const conf = await env.DB.prepare(`SELECT COUNT(*) n FROM venda_pagamentos WHERE venda_id = ? AND status = 'confirmado'`).bind(v.id).first('n');
  if (conf > 0) {
    stmts.push(env.DB.prepare(`INSERT INTO tarefas (venda_id, setor, titulo, responsavel_funcao, prazo, prioridade, status) VALUES (?, 'financeiro', ?, 'financeiro', ?, 1, 'pendente')`)
      .bind(v.id, `Devolver ou estornar o pagamento recebido · ${v.numero} (cancelado)`, hojeBR()));
  }
  await env.DB.batch(stmts);
  await (await import('./tarefas.js')).liberarReservasVenda(env, v.id);
  await (await import('./estoque.js')).liberarReservaVenda(env, u, v.id);
  await Com.estornarFlex(env, u, v.id, motivo);
  await registrar(env, u.id, 'pedido_cancelado', v.numero, motivo);
}

// ---------- repetir pedido / aproveitar orçamento ----------
// Devolve os itens do pedido anterior para uma venda nova. Os preços são os de HOJE (o servidor recalcula).
export async function repetirVenda(env, u, id) {
  exigirVenda(u, 'vendas_criar');
  const v = await env.DB.prepare(`SELECT id, cliente_id, numero, entrega_modo FROM vendas WHERE id = ?`).bind(Number(id)).first();
  if (!v) throw new Erro(404, 'Pedido não encontrado.');
  const itens = (await env.DB.prepare(`SELECT tipo, referencia, quantidade, unidade, enchimento, modalidade_gas, capacidade, prazo_comodato, config_json FROM venda_itens WHERE venda_id = ? AND status = 'ativo' ORDER BY ordem`).bind(v.id).all()).results || [];
  return {
    cliente_id: v.cliente_id,
    origem: v.numero,
    itens: itens.map((i) => ({ tipo: i.tipo === 'balao_cheio' ? 'balao_cheio' : i.tipo, referencia: i.referencia, quantidade: i.quantidade, unidade: i.unidade, enchimento: i.enchimento, modalidade_gas: i.modalidade_gas, capacidade: i.capacidade, prazo: i.prazo_comodato || undefined, config: parse(i.config_json, {}) })),
    entrega: { modo: v.entrega_modo },
  };
}

// ---------- aprovações (central única) ----------
export async function listarAprovacoes(env, u, q = new URLSearchParams()) {
  const status = q.get('status') || 'pendente';
  const minhas = !pode(u, 'aprovar');
  const rows = (await env.DB.prepare(`
    SELECT a.*, us.nome solicitante_nome, ud.nome decisor_nome, v.numero venda_numero, c.nome cliente_nome
    FROM aprovacoes a LEFT JOIN usuarios us ON us.id = a.solicitante_id LEFT JOIN usuarios ud ON ud.id = a.decisor_id
    LEFT JOIN vendas v ON v.id = a.venda_id LEFT JOIN clientes c ON c.id = v.cliente_id
    WHERE (? = 'todas' OR a.status = ?) ${minhas ? 'AND a.solicitante_id = ?' : ''}
    ORDER BY CASE a.status WHEN 'pendente' THEN 0 WHEN 'esclarecimento' THEN 1 ELSE 2 END, a.id DESC LIMIT 200`).bind(status, status, ...(minhas ? [u.id] : [])).all()).results || [];
  const itens = rows.map((a) => ({ ...a, original: parse(a.original_json, null), solicitado: parse(a.solicitado_json, null) }));
  // Central única: os pedidos de prorrogação de contrato (fluxo que já existia) entram na mesma lista da gestão.
  if (!minhas && ['pendente', 'todas'].includes(status)) {
    try {
      const pp = (await env.DB.prepare(`
        SELECT p.*, c.nome cliente_nome, us.nome solicitante_nome, ct.codigo contrato_codigo FROM prorrogacao_pedidos p
        LEFT JOIN clientes c ON c.id = p.cliente_id LEFT JOIN usuarios us ON us.id = p.solicitado_por LEFT JOIN contratos ct ON ct.id = p.contrato_id
        WHERE p.status = 'pendente' ORDER BY p.id`).all()).results || [];
      for (const x of pp) {
        itens.push({ id: `pp-${x.id}`, tipo: 'prorrogacao', status: 'pendente', motivo: `+${x.dias} dia(s)${x.contrato_codigo ? ` no contrato ${x.contrato_codigo}` : ''}: ${x.motivo}`, cliente_nome: x.cliente_nome, solicitante_nome: x.solicitante_nome, solicitado_em: x.solicitado_em, origem: 'contrato' });
      }
    } catch { /* tabela antiga ausente */ }
  }
  return { itens };
}

export async function solicitarAprovacao(env, u, b = {}) {
  const tipos = ['preco', 'substituicao', 'alteracao_pedido', 'liberacao_excepcional', 'perda_acima_limite', 'ajuste_estoque', 'divergencia_inventario'];
  if (!tipos.includes(b.tipo)) throw new Erro(400, 'Tipo de solicitação inválido.');
  const motivo = limpo(b.motivo);
  if (!motivo) throw new Erro(400, 'Explique o motivo da solicitação.');
  const r = await env.DB.prepare(`INSERT INTO aprovacoes (tipo, venda_id, alvo_tabela, alvo_id, original_json, solicitado_json, impacto_valor, motivo, prazo, solicitante_id) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .bind(b.tipo, b.venda_id ? Number(b.venda_id) : null, limpo(b.alvo_tabela), b.alvo_id ? Number(b.alvo_id) : null, json(b.original ?? null), json(b.solicitado ?? null),
      b.impacto_valor != null ? round2(num(b.impacto_valor)) : null, motivo, limpo(b.prazo), u.id).run();
  await registrar(env, u.id, 'aprovacao_solicitada', `aprovacao #${r.meta.last_row_id}`, `${b.tipo}: ${motivo}`);
  return { ok: true, id: r.meta.last_row_id };
}

// Executores por tipo. Cada decisão fica registrada com quem decidiu, quando e a observação.
const EXECUTORES = {
  async desconto(env, u, a, aprovada) {
    const sol = parse(a.solicitado_json, {});
    const it = await env.DB.prepare(`SELECT * FROM venda_itens WHERE id = ?`).bind(a.alvo_id).first();
    if (!it) return;
    if (aprovada) {
      const bruto = round2(Number(it.preco_unit) * Number(it.quantidade));
      const desconto = round2(Math.min(bruto, Number(sol.desconto || 0)));
      await env.DB.prepare(`UPDATE venda_itens SET desconto = ?, total = ? WHERE id = ?`).bind(desconto, round2(bruto - desconto), it.id).run();
    }
    const tot = await env.DB.prepare(`SELECT COALESCE(SUM(total),0) t, COALESCE(SUM(desconto),0) d FROM venda_itens WHERE venda_id = ? AND status = 'ativo'`).bind(it.venda_id).first();
    await env.DB.prepare(`UPDATE vendas SET total = ?, desconto_total = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(round2(tot.t), round2(tot.d), it.venda_id).run();
    // O pagamento foi combinado pelo valor sem o desconto: a sobra sai das últimas parcelas ainda não pagas.
    const pgs = (await env.DB.prepare(`SELECT id, valor, status FROM venda_pagamentos WHERE venda_id = ? AND status IN ('previsto','confirmado') ORDER BY id DESC`).bind(it.venda_id).all()).results || [];
    let sobra = round2(pgs.reduce((x, p) => x + Number(p.valor), 0) - round2(tot.t));
    for (const p of pgs.filter((x) => x.status === 'previsto')) {
      if (sobra <= 0.004) break;
      const tira = Math.min(sobra, Number(p.valor)); sobra = round2(sobra - tira);
      await env.DB.prepare(tira >= Number(p.valor) - 0.004 ? `UPDATE venda_pagamentos SET status = 'cancelado' WHERE id = ?1` : `UPDATE venda_pagamentos SET valor = ?2 WHERE id = ?1`).bind(...(tira >= Number(p.valor) - 0.004 ? [p.id] : [p.id, round2(Number(p.valor) - tira)])).run();
    }
    const pend = await env.DB.prepare(`SELECT COUNT(*) n FROM aprovacoes WHERE venda_id = ? AND status IN ('pendente','esclarecimento') AND id <> ?`).bind(it.venda_id, a.id).first('n');
    if (aprovada && !pend && sol.confirmar_apos) return { confirmar: it.venda_id };
  },
  // Fechar pedido fora da regra (crédito ou FLEX) ou dar a tabela especial ao cliente.
  async liberacao_excepcional(env, u, a, aprovada) {
    const sol = parse(a.solicitado_json, {});
    if (!aprovada) return;
    if (sol?.acao === 'tabela_especial') await Com.aplicarTabelaEspecial(env, u, a.alvo_id);
    if (sol?.acao === 'fechar_pedido') return { confirmar: a.venda_id };
  },
  async divergencia_inventario(env, u, a, aprovada) {
    await (await import('./estoque.js')).aplicarAprovacaoInventario(env, u, a, aprovada);
  },
  async cancelamento(env, u, a, aprovada) {
    if (!aprovada) return;
    const v = await env.DB.prepare(`SELECT * FROM vendas WHERE id = ?`).bind(a.venda_id).first();
    if (!v || v.status_comercial !== 'confirmado') return;
    const ts = (await env.DB.prepare(`SELECT * FROM tarefas WHERE venda_id = ? AND status <> 'cancelada'`).bind(v.id).all()).results || [];
    await executarCancelamento(env, u, v, ts, a.motivo);
  },
};

export async function decidirAprovacao(env, u, id, b = {}) {
  if (!pode(u, 'aprovar')) {
    await registrar(env, u?.id, 'acesso_negado', `aprovacao #${id}`, 'Tentativa de decidir aprovação sem ser gestão');
    throw new Erro(403, 'Somente a gestão decide aprovações.');
  }
  const a = await env.DB.prepare(`SELECT * FROM aprovacoes WHERE id = ?`).bind(Number(id)).first();
  if (!a) throw new Erro(404, 'Solicitação não encontrada.');
  if (!['pendente', 'esclarecimento'].includes(a.status)) throw new Erro(400, 'Esta solicitação já foi decidida.');
  const decisao = b.decisao;
  if (!['aprovar', 'recusar', 'esclarecer'].includes(decisao)) throw new Erro(400, 'Decisão inválida.');
  const obs = limpo(b.obs);
  if (decisao !== 'aprovar' && !obs) throw new Erro(400, decisao === 'recusar' ? 'Explique o motivo da recusa.' : 'Escreva a pergunta para quem pediu.');
  const novo = decisao === 'aprovar' ? 'aprovada' : decisao === 'recusar' ? 'recusada' : 'esclarecimento';
  const r = await env.DB.prepare(`UPDATE aprovacoes SET status = ?, decisor_id = ?, decidido_em = datetime('now'), decisao_obs = ? WHERE id = ? AND status IN ('pendente','esclarecimento')`)
    .bind(novo, u.id, obs, a.id).run();
  if (!r.meta.changes) throw new Erro(409, 'Outra pessoa decidiu esta solicitação agora há pouco.');
  if (a.venda_id) {
    await env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, detalhe, usuario_id) VALUES (?, 'aprovacao', ?, ?, ?)`)
      .bind(a.venda_id, `${a.tipo}_${novo}`, obs || null, u.id).run();
  }
  await registrar(env, u.id, `aprovacao_${novo}`, `aprovacao #${a.id}`, `${a.tipo}: ${a.motivo}${obs ? ` · ${obs}` : ''}`);
  let efeito = null;
  if (novo !== 'esclarecimento' && EXECUTORES[a.tipo]) efeito = await EXECUTORES[a.tipo](env, u, a, novo === 'aprovada');
  if (efeito?.confirmar) await confirmarVenda(env, u, efeito.confirmar, { interno: true });
  return { ok: true, status: novo };
}

// Quem pediu responde a um pedido de esclarecimento; volta para a fila da gestão.
export async function responderEsclarecimento(env, u, id, b = {}) {
  const a = await env.DB.prepare(`SELECT * FROM aprovacoes WHERE id = ?`).bind(Number(id)).first();
  if (!a) throw new Erro(404, 'Solicitação não encontrada.');
  if (a.status !== 'esclarecimento') throw new Erro(400, 'Esta solicitação não está pedindo esclarecimento.');
  if (a.solicitante_id !== u.id && !u.gestao) throw new Erro(403, 'Só quem pediu responde.');
  const resp = limpo(b.resposta);
  if (!resp) throw new Erro(400, 'Escreva a resposta.');
  await env.DB.prepare(`UPDATE aprovacoes SET status = 'pendente', motivo = motivo || ' · Resposta: ' || ? WHERE id = ?`).bind(resp, a.id).run();
  return { ok: true };
}

export { temFuncao };
