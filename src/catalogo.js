// Módulo unificado: Central de Pricing, Catálogo Digital (1.323 SKUs + 178 receitas reais + 88 fontes),
// OS Unificada (Gás + Balão Cheio/Decoração) e Filas de Produção por Setor (Kanban).

import { Erro, limparCacheParams } from './util.js';
import { pode, registrar, tokenAleatorio, temFuncao } from './acesso.js';
import { num, round2 } from './regras.js';
import {
  PRICING_INICIAL,
  FONTES_INICIAL,
  SUSTENTACAO_TABELAS,
  PRODUTOS_INICIAL,
  MODELOS_INICIAL,
} from './catalogo_dados.js';
import * as OS from './os.js';
import * as Ops from './operacoes.js';

export const FAMILIAS_PRICING = {
  latex: { nome: '🎈 Látex', grupos: ['latex_unitario', 'latex_duplo'] },
  bubbles: { nome: '🫧 Bubbles & Bolhas', grupos: ['bubble_deco', 'bolha_chinesa'] },
  foils: { nome: '✨ Foils & Enchimento', grupos: ['foil_enchimento'] },
  personalizacao: { nome: '✍ Personalização', grupos: ['personalizacao'] },
  montagem: { nome: '🎀 Bases, Topos, Arcos & Especiais', grupos: ['bases', 'topo_bolo', 'arcos', 'especiais'] },
  gas_entregas: { nome: '🔵 Gás, Locação & Entregas', grupos: ['gas_cilindros', 'locacao_equip', 'taxas_entrega'] },
};

export const GRUPOS_PRICING = {
  latex_unitario: 'Látex Unitário (Vazio / Com Ar / Com Gás)',
  latex_duplo: 'Látex Duplo',
  bubble_deco: 'Deco Bubble & Takahara',
  bolha_chinesa: 'Balão Bolha (Chinesa)',
  foil_enchimento: 'Enchimento Metalizados (Foil)',
  topo_bolo: 'Topos de Bolo',
  bases: 'Bases de Balões',
  personalizacao: 'Personalização em Vinil / Impressão',
  arcos: 'Arcos (Espiral e Orgânico)',
  especiais: 'Especiais (Presente / Revelação)',
  gas_cilindros: 'Gás Hélio (Cilindros e Cascos)',
  locacao_equip: 'Locação de Equipamentos',
  taxas_entrega: 'Taxas de Entrega e Troca',
};

export const CATEGORIAS_PRODUTO = {
  metalizado: 'Metalizado / Foil',
  numero_letra: 'Números & Letras',
  latex_liso: 'Látex (Cartela de Marcas)',
  latex_estampado: 'Látex Estampado',
  bubble: 'Bubble / Deco Bubble',
  orbz: 'Orbz / Esfera / 4D',
  acessorio: 'Acessórios e Pesos',
};

export const CATEGORIAS_MODELO = {
  arranjo: 'Arranjo / Buquê de Mesa',
  buque: 'Buquê Flutuante',
  arco: 'Arco / Guirlanda',
  coluna: 'Coluna / Torre',
  painel: 'Painel / Quadro',
  centro_mesa: 'Centro de Mesa',
  topo_bolo: 'Topo de Bolo',
  caixa_revelacao: 'Caixa Revelação',
  escultura: 'Escultura / Especial',
};

function limpo(s) {
  const t = String(s ?? '').trim();
  return t || null;
}

function numOuNulo(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = num(v);
  return Number.isFinite(n) && n >= 0 ? round2(n) : null;
}

function medidaOuNula(v, nomeCampo = 'Medida') {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(/\s*m$/i, '').replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0 || n > 50) {
    throw new Erro(400, `${nomeCampo} inválida: informe um valor em metros maior que 0 e até 50 (ex.: 1,90).`);
  }
  return round2(n);
}

function formatarDimensoes(alt, larg) {
  const f = (v) => Number(v).toFixed(2).replace('.', ',') + ' m';
  const temA = alt != null && Number(alt) > 0;
  const temL = larg != null && Number(larg) > 0;
  if (temA && temL) return `${f(alt)} alt × ${f(larg)} larg`;
  if (temA) return `${f(alt)} alt`;
  if (temL) return `${f(larg)} larg`;
  return null;
}

const ALTURAS_INICIAIS_DEC = {
  'DEC-001': 2.3, 'DEC-002': 0.75, 'DEC-003': 2.6, 'DEC-004': 1.9,
  'DEC-005': 1.3, 'DEC-006': 0.7, 'DEC-008': 0.8, 'DEC-009': 0.85,
  'DEC-010': 0.9, 'DEC-011': 2.3, 'DEC-012': 1.45,
};

function parseJson(raw, fallback) {
  if (raw == null) return fallback;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw)); } catch { return fallback; }
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function fmtBRL(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  return 'R$ ' + Number(v).toFixed(2).replace('.', ',');
}

function exigirCatalogo(u) {
  if (!u?.gestao && !pode(u, 'catalogo') && !pode(u, 'cotacoes') && !pode(u, 'producao') && !pode(u, 'operacoes')) {
    throw new Erro(403, 'Sem permissão para acessar o Catálogo.');
  }
}

function exigirEsgotado(u) {
  if (!u?.gestao && !pode(u, 'catalogo_esgotado') && !pode(u, 'operacoes')) {
    throw new Erro(403, 'Somente Gestão ou Estoque podem alterar a disponibilidade (esgotado).');
  }
}

function exigirProducao(u) {
  if (!u?.gestao && !pode(u, 'producao') && !pode(u, 'operacoes') && !pode(u, 'logistica')) {
    throw new Erro(403, 'Sem permissão para atuar na fila de produção.');
  }
}

// ---------- SEED LAZY DO CATÁLOGO (1x por banco, em lotes de 40 via db.batch) ----------
const _populadoPorDb = new WeakSet();

async function executarEmLotes(db, stmts, tam = 40) {
  for (let i = 0; i < stmts.length; i += tam) {
    await db.batch(stmts.slice(i, i + tam));
  }
}

export async function garantirCatalogoPopulado(env) {
  const db = env?.DB;
  if (!db) return;
  if (_populadoPorDb.has(db)) return;

  const [cP, cProd, cMod, cFont] = await db.batch([
    db.prepare(`SELECT count(*) n FROM pricing_itens`),
    db.prepare(`SELECT count(*) n FROM catalogo_produtos`),
    db.prepare(`SELECT count(*) n FROM catalogo_modelos`),
    db.prepare(`SELECT count(*) n FROM catalogo_fontes`),
  ]);

  if ((cP.results?.[0]?.n || 0) === 0) {
    const ops = PRICING_INICIAL.map((p) =>
      db.prepare(`
        INSERT OR IGNORE INTO pricing_itens
          (codigo, grupo, subgrupo, marca, linha_tipo, tamanho, nome, unidade, qtd_pacote, custo_pacote, custo_unit, gas_litros_un, preco_ar, preco_gas, preco_vazio, tempo_sustentacao, obs)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).bind(
        p.codigo, p.grupo, p.subgrupo || null, p.marca || null, p.linha_tipo || null, p.tamanho || null,
        p.nome, p.unidade || 'un', p.qtd_pacote || 1, p.custo_pacote ?? null, p.custo_unit ?? null, p.gas_litros_un ?? 0,
        p.preco_ar ?? null, p.preco_gas ?? null, p.preco_vazio ?? null, p.tempo_sustentacao || null, p.obs || null,
      )
    );
    await executarEmLotes(db, ops, 40);
  }

  if ((cFont.results?.[0]?.n || 0) === 0) {
    const ops = FONTES_INICIAL.map((f) =>
      db.prepare(`INSERT OR IGNORE INTO catalogo_fontes (numero, nome, estilo, foto_folha) VALUES (?,?,?,?)`)
        .bind(f.numero, f.nome, f.estilo || 'cursiva', f.foto_folha || null)
    );
    await executarEmLotes(db, ops, 40);
  }

  if ((cProd.results?.[0]?.n || 0) < PRODUTOS_INICIAL.length) {
    const ops = PRODUTOS_INICIAL.map((p) =>
      db.prepare(`
        INSERT OR IGNORE INTO catalogo_produtos
          (codigo, nome, categoria, marca, linha_tipo, temas_json, cor, tamanho, pacote_qtd, pricing_codigo, preco_ar_override, preco_gas_override, preco_vazio_override, tempo_sustentacao, foto_url, esgotado, obs)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).bind(
        p.codigo, p.nome, p.categoria || 'metalizado', p.marca || 'Play Balão', p.linha_tipo || 'Metalizado',
        JSON.stringify(Array.isArray(p.temas) ? p.temas : []), p.cor || null, p.tamanho || null,
        p.pacote_qtd || null, p.pricing_codigo || null,
        p.preco_ar_override ?? null, p.preco_gas_override ?? null, p.preco_vazio_override ?? null,
        p.tempo_sustentacao || null,
        p.foto_url || `/catalogo/prod/${p.codigo}.jpg`, p.esgotado ? 1 : 0, p.obs || null,
      )
    );
    await executarEmLotes(db, ops, 100);
    await db.prepare(`UPDATE catalogo_produtos SET marca = 'Play Balão' WHERE lower(marca) LIKE '%butterfly%'`).run();
    await db.prepare(`UPDATE catalogo_produtos SET preco_ar_override = NULL, preco_gas_override = NULL WHERE categoria = 'acessorio'`).run();
  }

  if ((cMod.results?.[0]?.n || 0) < MODELOS_INICIAL.length) {
    const ops = MODELOS_INICIAL.map((m) =>
      db.prepare(`
        INSERT OR IGNORE INTO catalogo_modelos
          (codigo, nome, categoria, tema, descricao, itens_json, personalizacao_valor, minutos_montagem, preco_modo, preco_tabela, foto_real, altura_m, largura_m, pagina_caderno)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).bind(
        m.codigo, m.nome, m.categoria || 'arranjo', m.tema || 'Aniversário / Geral',
        m.descricao || null, JSON.stringify(Array.isArray(m.receita) ? m.receita : (Array.isArray(m.itens) ? m.itens : [])),
        m.personalizacao_valor || 0, m.tempo_min || m.minutos_montagem || 15,
        m.preco_modo === 'tabela' ? 'tabela' : 'composicao', m.preco_tabela ?? null,
        m.foto_real || null, ALTURAS_INICIAIS_DEC[m.codigo] ?? null, null, m.pagina_caderno || null,
      )
    );
    await executarEmLotes(db, ops, 80);
  }
  const opsAlt = Object.entries(ALTURAS_INICIAIS_DEC).map(([cod, alt]) =>
    db.prepare(`UPDATE catalogo_modelos SET altura_m = ? WHERE codigo = ? AND altura_m IS NULL`).bind(alt, cod)
  );
  await executarEmLotes(db, opsAlt, 40);

  _populadoPorDb.add(db);
}

// =====================================================================
// ETAPA 1 — CENTRAL DE PRICING, 88 FONTES E TABELAS DE SUSTENTAÇÃO
// =====================================================================

function inferirQtdPacotePricing(it) {
  if (Number(it.qtd_pacote) > 0) return Number(it.qtd_pacote);
  const g = String(it.grupo || '');
  const t = `${it.nome || ''} ${it.tamanho || ''} ${it.linha_tipo || ''}`.toLowerCase();
  if (g === 'latex_unitario' || g === 'latex_pacote') {
    if (/24"|36"|big/.test(t)) return 10;
    if (/16"|12"|chrome|reflex|glossy|satin|duplo|estampad/.test(t)) return 25;
    return 50;
  }
  if (g === 'bubble') return 1;
  return 1;
}

function arredondarComercial(valor, regra = '0.50', paraCima = false) {
  const v = Number(valor);
  if (!Number.isFinite(v) || v <= 0) return 0;
  if (regra === '0.01') return round2(v);
  // Abaixo de R$ 2,00 (ex.: látex 5" vazio) arredonda em degraus de R$ 0,10 para não distorcer preço unitário baixo
  if (v < 2 && regra !== '0.01') {
    return round2((paraCima ? Math.ceil(v * 10) : Math.round(v * 10)) / 10);
  }
  if (regra === '1.00') return round2(paraCima ? Math.ceil(v) : Math.round(v));
  if (regra === '0.90') {
    const base = Math.floor(v) + 0.9;
    if (paraCima) return round2(base + 1e-6 >= v ? base : base + 1);
    const baixo = Math.max(0.9, base - 1);
    return round2(Math.abs(v - base) <= Math.abs(v - baixo) ? base : baixo);
  }
  // Padrão Play Balão: múltiplo de R$ 0,50
  return round2((paraCima ? Math.ceil(v * 2 - 1e-9) : Math.round(v * 2)) / 2);
}

export async function listarPricing(env, u, q = null) {
  exigirCatalogo(u);
  await garantirCatalogoPopulado(env);
  const grupo = limpo(q?.get('grupo'));
  const familia = limpo(q?.get('familia'));
  const soAlerta = q?.get('alerta') === '1';
  const busca = String(q?.get('q') || '').trim().toLowerCase();
  const incluirInativos = u?.gestao && q?.get('inativos') === '1';

  const where = [incluirInativos ? '1=1' : 'ativo = 1'];
  const bind = [];
  if (grupo) {
    where.push('grupo = ?');
    bind.push(grupo);
  } else if (familia && FAMILIAS_PRICING[familia]) {
    const gs = FAMILIAS_PRICING[familia].grupos;
    where.push(`grupo IN (${gs.map(() => '?').join(',')})`);
    bind.push(...gs);
  }

  const [rowsRes, allCountRes, paramRows, vincRes, totProdRes, totDecRes] = await Promise.all([
    env.DB.prepare(`SELECT * FROM pricing_itens WHERE ${where.join(' AND ')} ORDER BY id ASC`).bind(...bind).all(),
    env.DB.prepare(`SELECT grupo, count(*) n FROM pricing_itens WHERE ativo = 1 GROUP BY grupo`).all(),
    env.DB.prepare(`SELECT chave, valor FROM parametros WHERE chave IN ('custo_m3', 'custo_insumo_balao', 'diaria', 'dias_livres')`).all().catch(() => ({ results: [] })),
    env.DB.prepare(`
      SELECT upper(pricing_codigo) cod, count(*) total,
        sum(CASE WHEN preco_ar_override IS NOT NULL OR preco_gas_override IS NOT NULL OR preco_vazio_override IS NOT NULL THEN 1 ELSE 0 END) overrides
      FROM catalogo_produtos WHERE ativo = 1 AND pricing_codigo IS NOT NULL
      GROUP BY upper(pricing_codigo)
    `).all().catch(() => ({ results: [] })),
    env.DB.prepare(`SELECT count(*) n FROM catalogo_produtos WHERE ativo = 1`).first().catch(() => ({ n: 0 })),
    env.DB.prepare(`SELECT count(*) n FROM catalogo_modelos WHERE ativo = 1`).first().catch(() => ({ n: 0 })),
  ]);
  const rows = rowsRes.results || [];
  const paramsMap = new Map((paramRows.results || []).map((r) => [r.chave, r.valor]));
  const custoM3 = num(paramsMap.get('custo_m3')) > 0 ? num(paramsMap.get('custo_m3')) : 165;
  const custoInsumo = num(paramsMap.get('custo_insumo_balao')) >= 0 ? round2(num(paramsMap.get('custo_insumo_balao') || 0)) : 0;
  const vincMap = new Map((vincRes.results || []).map((r) => [String(r.cod || '').toUpperCase(), { total: Number(r.total || 0), overrides: Number(r.overrides || 0) }]));

  const contagemGrupos = {};
  for (const c of (allCountRes.results || [])) contagemGrupos[c.grupo] = Number(c.n || 0);
  const contagemFamilias = {};
  for (const [fk, fv] of Object.entries(FAMILIAS_PRICING)) {
    contagemFamilias[fk] = fv.grupos.reduce((s, g) => s + (contagemGrupos[g] || 0), 0);
  }

  let alertasMargem = 0;
  let margensNegativas = 0;

  let itens = rows.map((r) => {
    const qtdPct = inferirQtdPacotePricing(r);
    const custoUn = r.custo_unit != null ? round2(num(r.custo_unit)) : null;
    const custoPct = r.custo_pacote != null ? round2(num(r.custo_pacote)) : (custoUn != null ? round2(custoUn * qtdPct) : null);
    const custoGasUn = r.gas_litros_un > 0 ? round2((num(r.gas_litros_un) / 1000) * custoM3) : 0;
    const custoTotalGas = custoUn != null ? round2(custoUn + custoGasUn + custoInsumo) : null;
    const custoTotalAr = custoUn != null ? round2(custoUn + (r.grupo === 'latex_unitario' || r.grupo === 'latex_duplo' ? custoInsumo * 0.35 : 0)) : null;
    const margemVazio = (custoUn != null && r.preco_vazio > 0) ? round2(((r.preco_vazio - custoUn) / r.preco_vazio) * 100) : null;
    const margemAr = (custoTotalAr != null && r.preco_ar > 0) ? round2(((r.preco_ar - custoTotalAr) / r.preco_ar) * 100) : null;
    const margemGas = (custoTotalGas != null && r.preco_gas > 0) ? round2(((r.preco_gas - custoTotalGas) / r.preco_gas) * 100) : null;
    const mList = [margemVazio, margemAr, margemGas].filter((m) => m != null);
    const menorMargem = mList.length ? Math.min(...mList) : null;
    const alerta = menorMargem != null && menorMargem < 35;
    if (alerta) alertasMargem++;
    if (menorMargem != null && menorMargem < 0) margensNegativas++;
    const vinc = vincMap.get(String(r.codigo || '').toUpperCase()) || { total: 0, overrides: 0 };

    const out = {
      ...r,
      qtd_pacote: qtdPct,
      custo_pacote: custoPct,
      custo_unit: custoUn,
      custo_gas_un: custoGasUn,
      custo_total_gas: custoTotalGas,
      margem_vazio_pct: margemVazio,
      margem_ar_pct: margemAr,
      margem_gas_pct: margemGas,
      menor_margem_pct: menorMargem,
      alerta_margem: alerta,
      qtd_produtos: vinc.total,
      qtd_override: vinc.overrides,
    };
    if (!u?.gestao) {
      delete out.custo_unit;
      delete out.custo_pacote;
      delete out.custo_gas_un;
      delete out.custo_total_gas;
      delete out.margem_vazio_pct;
      delete out.margem_ar_pct;
      delete out.margem_gas_pct;
      delete out.menor_margem_pct;
      delete out.alerta_margem;
    }
    return out;
  });

  if (soAlerta && u?.gestao) {
    itens = itens.filter((x) => x.alerta_margem);
  }
  if (busca) {
    itens = itens.filter((x) =>
      `${x.codigo} ${x.nome} ${x.grupo} ${x.subgrupo || ''} ${x.marca || ''} ${x.linha_tipo || ''} ${x.tamanho || ''}`
        .toLowerCase().includes(busca)
    );
  }

  return {
    itens,
    grupos: GRUPOS_PRICING,
    familias: FAMILIAS_PRICING,
    contagem_grupos: contagemGrupos,
    contagem_familias: contagemFamilias,
    custo_m3: u?.gestao ? custoM3 : undefined,
    custo_insumo_balao: u?.gestao ? custoInsumo : undefined,
    diaria_cilindro: num(paramsMap.get('diaria') || 100),
    dias_livres_cilindro: num(paramsMap.get('dias_livres') || 5),
    resumo: {
      total_itens: Object.values(contagemGrupos).reduce((s, n) => s + n, 0),
      total_produtos: Number(totProdRes?.n || 0),
      total_decoracoes: Number(totDecRes?.n || 0),
      alertas_margem: u?.gestao ? alertasMargem : undefined,
      margens_negativas: u?.gestao ? margensNegativas : undefined,
    },
    pode_editar: Boolean(u?.gestao),
  };
}

export async function salvarPricingLote(env, u, b = {}) {
  if (!u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', 'pricing', 'Tentativa de editar Pricing em lote sem perfil de gestão');
    throw new Erro(403, 'Somente a gestão pode alterar a Central de Pricing.');
  }
  await garantirCatalogoPopulado(env);
  const lista = Array.isArray(b.itens) ? b.itens : [];
  if (!lista.length) throw new Erro(400, 'Nenhuma alteração enviada para salvar.');

  const atuaisRes = await env.DB.prepare(`SELECT * FROM pricing_itens`).all();
  const byId = new Map((atuaisRes.results || []).map((r) => [Number(r.id), r]));
  const stmts = [];
  const codigos = [];

  for (const item of lista) {
    const atual = byId.get(Number(item.id));
    if (!atual) continue;
    const qtdPacote = item.qtd_pacote !== undefined ? Math.max(1, Math.round(num(item.qtd_pacote) || 1)) : inferirQtdPacotePricing(atual);
    let custoPacote = item.custo_pacote !== undefined ? numOuNulo(item.custo_pacote) : atual.custo_pacote;
    let custoUnit = item.custo_unit !== undefined ? numOuNulo(item.custo_unit) : atual.custo_unit;
    if (item.custo_pacote !== undefined && custoPacote != null && (item.custo_unit === undefined || item.priorizar_pacote)) {
      custoUnit = round2(custoPacote / qtdPacote);
    } else if (item.custo_unit !== undefined && custoUnit != null && item.custo_pacote === undefined) {
      custoPacote = round2(custoUnit * qtdPacote);
    } else if (custoPacote != null && custoUnit == null) {
      custoUnit = round2(custoPacote / qtdPacote);
    }
    const gasLitros = item.gas_litros_un !== undefined ? Math.max(0, num(item.gas_litros_un)) : atual.gas_litros_un;
    const precoVazio = item.preco_vazio !== undefined ? numOuNulo(item.preco_vazio) : atual.preco_vazio;
    const precoAr = item.preco_ar !== undefined ? numOuNulo(item.preco_ar) : atual.preco_ar;
    const precoGas = item.preco_gas !== undefined ? numOuNulo(item.preco_gas) : atual.preco_gas;

    stmts.push(
      env.DB.prepare(`
        UPDATE pricing_itens
        SET qtd_pacote=?, custo_pacote=?, custo_unit=?, gas_litros_un=?, preco_vazio=?, preco_ar=?, preco_gas=?, atualizado_em=datetime('now')
        WHERE id=?
      `).bind(qtdPacote, custoPacote, custoUnit, gasLitros, precoVazio, precoAr, precoGas, atual.id)
    );
    codigos.push(atual.codigo);
  }
  if (!stmts.length) throw new Erro(400, 'Nenhum item válido para atualizar.');
  await executarEmLotes(env.DB, stmts, 50);
  await registrar(env, u.id, 'pricing_editar_lote', `${stmts.length} itens`, `Atualizados: ${codigos.slice(0, 10).join(', ')}${codigos.length > 10 ? '...' : ''}`);
  return { ok: true, atualizados: stmts.length };
}

export async function reajustarPricingLote(env, u, b = {}) {
  if (!u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', 'pricing', 'Tentativa de reajustar Pricing em lote sem perfil de gestão');
    throw new Erro(403, 'Somente a gestão pode reajustar a Central de Pricing.');
  }
  await garantirCatalogoPopulado(env);

  const modo = b.modo === 'por_margem' ? 'por_margem' : 'por_percentual';
  const familia = limpo(b.familia);
  const grupo = limpo(b.grupo);
  const camposIn = Array.isArray(b.campos) && b.campos.length ? b.campos : ['preco_vazio', 'preco_ar', 'preco_gas'];
  const campos = camposIn.filter((c) => ['preco_vazio', 'preco_ar', 'preco_gas'].includes(c));
  if (!campos.length) throw new Erro(400, 'Escolha pelo menos uma coluna de preço (Vazio, Com Ar ou Com Gás).');

  const arred = ['0.50', '0.90', '1.00', '0.01'].includes(String(b.arredondamento || '0.50'))
    ? String(b.arredondamento || '0.50')
    : '0.50';
  const simular = Boolean(b.simular);
  const apenasAbaixo = b.apenas_abaixo !== undefined ? Boolean(b.apenas_abaixo) : (modo === 'por_margem');

  const margemAlvo = num(b.margem_alvo);
  const percentual = num(b.percentual);
  if (modo === 'por_margem' && !(margemAlvo >= 5 && margemAlvo <= 95)) {
    throw new Erro(400, 'Informe uma margem alvo entre 5% e 95%.');
  }
  if (modo === 'por_percentual' && !(percentual >= -80 && percentual <= 300 && percentual !== 0)) {
    throw new Erro(400, 'Informe um reajuste percentual diferente de 0% (entre -80% e +300%).');
  }

  const where = ['ativo = 1'];
  const bind = [];
  if (grupo) {
    where.push('grupo = ?');
    bind.push(grupo);
  } else if (familia && FAMILIAS_PRICING[familia]) {
    const gs = FAMILIAS_PRICING[familia].grupos;
    where.push(`grupo IN (${gs.map(() => '?').join(',')})`);
    bind.push(...gs);
  }

  const [rowsRes, paramRows] = await Promise.all([
    env.DB.prepare(`SELECT * FROM pricing_itens WHERE ${where.join(' AND ')} ORDER BY id ASC`).bind(...bind).all(),
    env.DB.prepare(`SELECT chave, valor FROM parametros WHERE chave IN ('custo_m3', 'custo_insumo_balao')`).all().catch(() => ({ results: [] })),
  ]);
  const paramsMap = new Map((paramRows.results || []).map((r) => [r.chave, r.valor]));
  const custoM3 = num(paramsMap.get('custo_m3')) > 0 ? num(paramsMap.get('custo_m3')) : 165;
  const custoInsumo = num(paramsMap.get('custo_insumo_balao')) >= 0 ? round2(num(paramsMap.get('custo_insumo_balao') || 0)) : 0;

  const alteracoes = [];
  const stmts = [];

  for (const r of (rowsRes.results || [])) {
    const custoUn = r.custo_unit != null ? num(r.custo_unit) : null;
    const custoGasUn = r.gas_litros_un > 0 ? (num(r.gas_litros_un) / 1000) * custoM3 : 0;
    const novo = { preco_vazio: r.preco_vazio, preco_ar: r.preco_ar, preco_gas: r.preco_gas };
    let mudou = false;

    for (const c of campos) {
      const atualVal = r[c] != null ? num(r[c]) : null;
      if (atualVal == null || atualVal <= 0) continue; // Não cria preço onde a modalidade não se aplica (ex.: 5" com gás)

      let calc = atualVal;
      if (modo === 'por_percentual') {
        calc = arredondarComercial(atualVal * (1 + percentual / 100), arred, false);
      } else {
        if (custoUn == null) continue;
        const custoBase = c === 'preco_gas'
          ? custoUn + custoGasUn + custoInsumo
          : c === 'preco_ar'
            ? custoUn + (r.grupo === 'latex_unitario' || r.grupo === 'latex_duplo' ? custoInsumo * 0.35 : 0)
            : custoUn;
        if (custoBase <= 0) continue;
        const ideal = custoBase / (1 - margemAlvo / 100);
        calc = arredondarComercial(ideal, arred, true);
        if (apenasAbaixo && calc <= atualVal) continue;
      }

      if (Math.abs(calc - atualVal) >= 0.01) {
        novo[c] = calc;
        mudou = true;
      }
    }

    if (mudou) {
      const custoGasTot = custoUn != null ? round2(custoUn + custoGasUn + custoInsumo) : null;
      const novaMarGas = (custoGasTot != null && novo.preco_gas > 0) ? round2(((novo.preco_gas - custoGasTot) / novo.preco_gas) * 100) : null;
      const novaMarAr = (custoUn != null && novo.preco_ar > 0) ? round2(((novo.preco_ar - custoUn) / novo.preco_ar) * 100) : null;
      alteracoes.push({
        id: r.id,
        codigo: r.codigo,
        nome: r.nome,
        grupo: r.grupo,
        antes: { preco_vazio: r.preco_vazio, preco_ar: r.preco_ar, preco_gas: r.preco_gas },
        depois: novo,
        nova_margem_ar_pct: novaMarAr,
        nova_margem_gas_pct: novaMarGas,
      });
      if (!simular) {
        stmts.push(
          env.DB.prepare(`
            UPDATE pricing_itens SET preco_vazio=?, preco_ar=?, preco_gas=?, atualizado_em=datetime('now') WHERE id=?
          `).bind(novo.preco_vazio, novo.preco_ar, novo.preco_gas, r.id)
        );
      }
    }
  }

  if (!simular && stmts.length) {
    await executarEmLotes(env.DB, stmts, 50);
    const desc = modo === 'por_margem'
      ? `Margem alvo ${margemAlvo}% (${apenasAbaixo ? 'só abaixo' : 'todos'}) · arred. R$ ${arred} · ${stmts.length} item(ns)`
      : `Reajuste ${percentual > 0 ? '+' : ''}${percentual}% · arred. R$ ${arred} · ${stmts.length} item(ns)`;
    await registrar(env, u.id, 'pricing_reajuste_lote', grupo || familia || 'todos', desc);
  }

  return {
    ok: true,
    simular,
    modo,
    arredondamento: arred,
    total_alterados: alteracoes.length,
    alteracoes,
  };
}

export async function salvarParametrosPricing(env, u, b = {}) {
  if (!u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', 'pricing', 'Tentativa de editar parâmetros de Pricing sem gestão');
    throw new Erro(403, 'Somente a gestão pode alterar os parâmetros do motor de Pricing.');
  }
  const ops = [];
  if (b.custo_m3 !== undefined) {
    const v = num(b.custo_m3);
    if (!(v > 0 && v < 10000)) throw new Erro(400, 'Informe um custo do gás hélio válido (R$/m³).');
    ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('custo_m3', ?)`).bind(String(round2(v))));
  }
  if (b.custo_insumo_balao !== undefined) {
    const v = num(b.custo_insumo_balao);
    if (!(v >= 0 && v < 500)) throw new Erro(400, 'Informe um custo de insumo padrão válido (R$/un).');
    ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('custo_insumo_balao', ?)`).bind(String(round2(v))));
  }
  // Diária de cilindro em evento (decisão 28/12/2026: editável no Pricing). Vale para entregas e contratos
  // NOVOS; comodato e contrato já abertos guardam a diária do dia em que foram feitos.
  if (b.diaria !== undefined) {
    const v = num(b.diaria);
    if (!(v >= 0 && v < 10000)) throw new Erro(400, 'Informe uma diária válida (R$ por cilindro por dia).');
    ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('diaria', ?)`).bind(String(round2(v))));
  }
  if (b.dias_livres !== undefined) {
    const v = Math.round(num(b.dias_livres));
    if (!(v >= 0 && v <= 60)) throw new Erro(400, 'Dias livres deve ficar entre 0 e 60.');
    ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('dias_livres', ?)`).bind(String(v)));
  }
  if (!ops.length) throw new Erro(400, 'Nenhum parâmetro informado.');
  await env.DB.batch(ops);
  limparCacheParams(env); // sem isto a diária nova só valia depois de 15 s
  await registrar(env, u.id, 'pricing_parametros', 'motor', JSON.stringify(b));
  return { ok: true };
}

export async function listarProdutosDoPricing(env, u, codigo) {
  exigirCatalogo(u);
  await garantirCatalogoPopulado(env);
  const cod = String(codigo || '').trim().toUpperCase();
  const [regra, rowsRes] = await Promise.all([
    env.DB.prepare(`SELECT * FROM pricing_itens WHERE upper(codigo) = ?`).bind(cod).first(),
    env.DB.prepare(`
      SELECT id, codigo, nome, marca, linha_tipo, tamanho, cor, foto_url, esgotado,
        preco_vazio_override, preco_ar_override, preco_gas_override
      FROM catalogo_produtos
      WHERE ativo = 1 AND upper(pricing_codigo) = ?
      ORDER BY marca ASC, nome ASC
    `).bind(cod).all(),
  ]);
  if (!regra) throw new Erro(404, 'Regra de pricing não encontrada.');
  const itens = (rowsRes.results || []).map((r) => ({
    ...r,
    foto_url: comVersaoFoto(r.foto_url || `/catalogo/prod/${r.codigo}.jpg`),
    esgotado: Number(r.esgotado) === 1,
    tem_override: r.preco_vazio_override != null || r.preco_ar_override != null || r.preco_gas_override != null,
    preco_vazio_final: r.preco_vazio_override ?? regra.preco_vazio,
    preco_ar_final: r.preco_ar_override ?? regra.preco_ar,
    preco_gas_final: r.preco_gas_override ?? regra.preco_gas,
  }));
  return { regra, total: itens.length, total_override: itens.filter((x) => x.tem_override).length, itens };
}

export async function sincronizarProdutosDoPricing(env, u, codigo, b = {}) {
  if (!u?.gestao) throw new Erro(403, 'Somente a gestão pode sincronizar preços do Catálogo com o Pricing.');
  await garantirCatalogoPopulado(env);
  const cod = String(codigo || '').trim().toUpperCase();
  const limparVazio = Boolean(b.limpar_vazio);
  const limparAr = b.limpar_ar !== undefined ? Boolean(b.limpar_ar) : true;
  const limparGas = b.limpar_gas !== undefined ? Boolean(b.limpar_gas) : true;
  const sets = [];
  if (limparVazio) sets.push('preco_vazio_override = NULL');
  if (limparAr) sets.push('preco_ar_override = NULL');
  if (limparGas) sets.push('preco_gas_override = NULL');
  if (!sets.length) throw new Erro(400, 'Selecione ao menos um campo para voltar ao automático.');
  const r = await env.DB.prepare(`UPDATE catalogo_produtos SET ${sets.join(', ')}, atualizado_em = datetime('now') WHERE ativo = 1 AND upper(pricing_codigo) = ?`).bind(cod).run();
  await registrar(env, u.id, 'pricing_sincronizar_catalogo', cod, `Overrides removidos (${sets.join(', ')})`);
  return { ok: true, alterados: Number(r.meta?.changes || 0) };
}

export async function salvarPricingItem(env, u, idOuCodigo, b = {}) {
  if (!u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', 'pricing', 'Tentativa de editar Central de Pricing sem perfil de gestão');
    throw new Erro(403, 'Somente a gestão pode alterar a Central de Pricing.');
  }
  await garantirCatalogoPopulado(env);

  if (idOuCodigo) {
    const atual = /^\d+$/.test(String(idOuCodigo))
      ? await env.DB.prepare(`SELECT * FROM pricing_itens WHERE id = ?`).bind(Number(idOuCodigo)).first()
      : await env.DB.prepare(`SELECT * FROM pricing_itens WHERE upper(codigo) = upper(?)`).bind(String(idOuCodigo)).first();
    if (!atual) throw new Erro(404, 'Item de pricing não encontrado.');

    const nome = b.nome !== undefined ? limpo(b.nome) : atual.nome;
    if (!nome) throw new Erro(400, 'Nome do item de pricing é obrigatório.');
    const precoAr = b.preco_ar !== undefined ? numOuNulo(b.preco_ar) : atual.preco_ar;
    const precoGas = b.preco_gas !== undefined ? numOuNulo(b.preco_gas) : atual.preco_gas;
    const precoVazio = b.preco_vazio !== undefined ? numOuNulo(b.preco_vazio) : atual.preco_vazio;
    const qtdPacote = b.qtd_pacote !== undefined ? Math.max(1, Math.round(num(b.qtd_pacote) || 1)) : inferirQtdPacotePricing(atual);
    let custoPacote = b.custo_pacote !== undefined ? numOuNulo(b.custo_pacote) : atual.custo_pacote;
    let custoUnit = b.custo_unit !== undefined ? numOuNulo(b.custo_unit) : atual.custo_unit;
    if (b.custo_pacote !== undefined && custoPacote != null && (b.custo_unit === undefined || b.priorizar_pacote)) {
      custoUnit = round2(custoPacote / qtdPacote);
    } else if (b.custo_unit !== undefined && custoUnit != null && b.custo_pacote === undefined) {
      custoPacote = round2(custoUnit * qtdPacote);
    } else if (custoPacote != null && custoUnit == null) {
      custoUnit = round2(custoPacote / qtdPacote);
    }
    const gasLitros = b.gas_litros_un !== undefined ? Math.max(0, num(b.gas_litros_un)) : atual.gas_litros_un;
    const subgrupo = b.subgrupo !== undefined ? limpo(b.subgrupo) : atual.subgrupo;
    const marca = b.marca !== undefined ? limpo(b.marca) : atual.marca;
    const linhaTipo = b.linha_tipo !== undefined ? limpo(b.linha_tipo) : atual.linha_tipo;
    const tamanho = b.tamanho !== undefined ? limpo(b.tamanho) : atual.tamanho;
    const tempoSust = b.tempo_sustentacao !== undefined ? limpo(b.tempo_sustentacao) : atual.tempo_sustentacao;
    const obs = b.obs !== undefined ? limpo(b.obs) : atual.obs;
    const ativo = b.ativo !== undefined ? (b.ativo ? 1 : 0) : atual.ativo;

    await env.DB.prepare(`
      UPDATE pricing_itens
      SET nome=?, subgrupo=?, marca=?, linha_tipo=?, tamanho=?, qtd_pacote=?, custo_pacote=?, custo_unit=?, gas_litros_un=?,
          preco_ar=?, preco_gas=?, preco_vazio=?, tempo_sustentacao=?, obs=?, ativo=?, atualizado_em=datetime('now')
      WHERE id=?
    `).bind(
      nome, subgrupo, marca, linhaTipo, tamanho, qtdPacote, custoPacote, custoUnit, gasLitros,
      precoAr, precoGas, precoVazio, tempoSust, obs, ativo, atual.id,
    ).run();

    const novo = await env.DB.prepare(`SELECT * FROM pricing_itens WHERE id = ?`).bind(atual.id).first();
    await registrar(env, u.id, 'pricing_editar', atual.codigo, `Pct ${qtdPacote}un (${fmtBRL(custoPacote)}) · Ar ${fmtBRL(precoAr)} · Gás ${fmtBRL(precoGas)} · Vazio ${fmtBRL(precoVazio)}`, {
      antes: { qtd_pacote: atual.qtd_pacote, custo_pacote: atual.custo_pacote, preco_ar: atual.preco_ar, preco_gas: atual.preco_gas, preco_vazio: atual.preco_vazio, custo_unit: atual.custo_unit },
      depois: { qtd_pacote: novo.qtd_pacote, custo_pacote: novo.custo_pacote, preco_ar: novo.preco_ar, preco_gas: novo.preco_gas, preco_vazio: novo.preco_vazio, custo_unit: novo.custo_unit },
    });
    return novo;
  }

  // Criar novo item de pricing
  const codigo = String(b.codigo || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const nome = limpo(b.nome);
  const grupo = limpo(b.grupo) || 'latex_unitario';
  if (!codigo) throw new Erro(400, 'Informe um código único para o item (ex.: LATEX-18-LISO).');
  if (!nome) throw new Erro(400, 'Informe o nome do item.');
  const ja = await env.DB.prepare(`SELECT id FROM pricing_itens WHERE codigo = ?`).bind(codigo).first();
  if (ja) throw new Erro(409, `Já existe um item de pricing com o código ${codigo}.`);

  const qtdPacote = Math.max(1, Math.round(num(b.qtd_pacote) || 1));
  let custoPacote = numOuNulo(b.custo_pacote);
  let custoUnit = numOuNulo(b.custo_unit);
  if (custoPacote != null && custoUnit == null) custoUnit = round2(custoPacote / qtdPacote);
  else if (custoUnit != null && custoPacote == null) custoPacote = round2(custoUnit * qtdPacote);

  const r = await env.DB.prepare(`
    INSERT INTO pricing_itens
      (codigo, grupo, subgrupo, marca, linha_tipo, tamanho, nome, unidade, qtd_pacote, custo_pacote, custo_unit, gas_litros_un, preco_ar, preco_gas, preco_vazio, tempo_sustentacao, obs)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    codigo, grupo, limpo(b.subgrupo), limpo(b.marca), limpo(b.linha_tipo), limpo(b.tamanho),
    nome, limpo(b.unidade) || 'un', qtdPacote, custoPacote, custoUnit, Math.max(0, num(b.gas_litros_un || 0)),
    numOuNulo(b.preco_ar), numOuNulo(b.preco_gas), numOuNulo(b.preco_vazio),
    limpo(b.tempo_sustentacao), limpo(b.obs),
  ).run();
  const criado = await env.DB.prepare(`SELECT * FROM pricing_itens WHERE id = ?`).bind(r.meta.last_row_id).first();
  await registrar(env, u.id, 'pricing_criar', codigo, nome);
  return criado;
}

// Mapeamento das 88 fontes para Google Fonts (preview ao vivo do texto digitado pelo cliente!) + tira individual f01..f88.jpg
export const WEB_FONTS_MAP = {
  1: "'Dancing Script', cursive", 2: "'Sacramento', cursive", 3: "'Pacifico', cursive", 4: "'Lobster Two', cursive",
  5: "'Yellowtail', cursive", 6: "'Parisienne', cursive", 7: "'Satisfy', cursive", 8: "'Allura', cursive",
  9: "'Alex Brush', cursive", 10: "'Kaushan Script', cursive", 11: "'Cookie', cursive", 12: "'Marck Script', cursive",
  13: "'Tangerine', cursive", 14: "'Pacifico', cursive", 15: "'Caveat', cursive", 16: "'Lobster', cursive",
  17: "'Kalam', cursive", 18: "'Satisfy', cursive", 19: "'Great Vibes', cursive", 20: "'Parisienne', cursive",
  21: "'Alex Brush', cursive", 22: "'Dancing Script', cursive", 23: "'Kaushan Script', cursive", 24: "'Cherish', cursive",
  25: "'Allura', cursive", 26: "'Sacramento', cursive", 27: "'Dancing Script', cursive", 28: "'Yellowtail', cursive",
  29: "'Parisienne', cursive", 30: "'Lobster Two', cursive", 31: "'Great Vibes', cursive", 32: "'Cookie', cursive",
  33: "'Kaushan Script', cursive", 34: "'Satisfy', cursive", 35: "'Alex Brush', cursive", 36: "'Dancing Script', cursive",
  37: "'Caveat', cursive", 38: "'Allura', cursive", 39: "'Great Vibes', cursive", 40: "'Sacramento', cursive",
  41: "'Pacifico', cursive", 42: "'Parisienne', cursive", 43: "'Marck Script', cursive", 44: "'Lobster Two', cursive",
  45: "'Yellowtail', cursive", 46: "'Cherish', cursive", 47: "'Alex Brush', cursive", 48: "'Satisfy', cursive",
  49: "'Tangerine', cursive",
  50: "'Oswald', sans-serif", 51: "'Patrick Hand', cursive", 52: "'Fredoka', sans-serif", 53: "'Chewy', cursive",
  54: "'Bebas Neue', sans-serif", 55: "'Anton', sans-serif", 56: "'Shojumaru', cursive", 57: "'Bangers', cursive",
  58: "'Fredoka', sans-serif", 59: "'Courgette', cursive", 60: "'Irish Grover', cursive", 61: "'Luckiest Guy', cursive",
  62: "'Lobster', cursive", 63: "'Amatic SC', cursive", 64: "'Permanent Marker', cursive", 65: "'Permanent Marker', cursive",
  66: "'Cinzel Decorative', serif", 67: "'Playfair Display', serif", 68: "'Cormorant Garamond', serif", 69: "'Cinzel', serif",
  70: "'Bungee', cursive", 71: "'Righteous', cursive", 72: "'Oswald', sans-serif", 73: "'Creepster', cursive",
  74: "'Cinzel Decorative', serif",
  75: "'Cinzel Decorative', serif", 76: "'Bangers', cursive", 77: "'Anton', sans-serif", 78: "'Creepster', cursive",
  79: "'Cinzel', serif", 80: "'Cormorant Garamond', serif", 81: "'Bungee', cursive", 82: "'Kaushan Script', cursive",
  83: "'Shojumaru', cursive", 84: "'Press Start 2P', monospace", 85: "'Bebas Neue', sans-serif", 86: "'Pacifico', cursive",
  87: "'Luckiest Guy', cursive", 88: "'Berkshire Swash', cursive",
};

export async function listarFontes(env, u, q = null) {
  exigirCatalogo(u);
  await garantirCatalogoPopulado(env);
  const estilo = limpo(q?.get('estilo'));
  const busca = String(q?.get('q') || '').trim().toLowerCase();
  const rows = (await env.DB.prepare(`SELECT * FROM catalogo_fontes WHERE ativo = 1 ORDER BY numero ASC`).all()).results || [];
  let itens = rows.map((f) => ({
    ...f,
    amostra_url: `/catalogo/fontes/f${String(f.numero).padStart(2, '0')}.jpg`,
    web_font: WEB_FONTS_MAP[f.numero] || "'Great Vibes', cursive",
  }));
  if (estilo) itens = itens.filter((f) => f.estilo === estilo);
  if (busca) itens = itens.filter((f) => `${f.numero} ${f.nome} ${f.estilo}`.toLowerCase().includes(busca));
  return {
    itens,
    total: itens.length,
    folhas: [
      { titulo: 'Fontes 1 a 27 (Cursivas)', url: '/catalogo/fontes/fontes_1_27.jpg' },
      { titulo: 'Fontes 28 a 55 (Cursivas e Forma)', url: '/catalogo/fontes/fontes_28_55.jpg' },
      { titulo: 'Fontes 56 a 88 (Forma e Personagens)', url: '/catalogo/fontes/fontes_56_88.jpg' },
    ],
  };
}

export async function obterSustentacao(env, u) {
  exigirCatalogo(u);
  return SUSTENTACAO_TABELAS;
}

// =====================================================================
// ETAPA 2 — CATÁLOGO DIGITAL (1.323 PRODUTOS + 178 MODELOS + VITRINE)
// =====================================================================

export async function carregarMapaPricing(env) {
  const rows = (await env.DB.prepare(`SELECT * FROM pricing_itens WHERE ativo = 1`).all()).results || [];
  return new Map(rows.map((r) => [r.codigo, r]));
}

const FOTO_VER = '20261227a';
const FOTOS_DECOR_STUDIO = {"DEC-001":"/catalogo/decoracoes/DEC-001.jpg","DEC-002":"/catalogo/decoracoes/DEC-002.jpg","DEC-003":"/catalogo/decoracoes/DEC-003.jpg","DEC-004":"/catalogo/decoracoes/DEC-004.jpg","DEC-005":"/catalogo/decoracoes/DEC-005.jpg","DEC-006":"/catalogo/decoracoes/DEC-006.jpg","DEC-008":"/catalogo/decoracoes/DEC-008.jpg","DEC-009":"/catalogo/decoracoes/DEC-009.jpg","DEC-010":"/catalogo/decoracoes/DEC-010.jpg","DEC-011":"/catalogo/decoracoes/DEC-011.jpg","DEC-012":"/catalogo/decoracoes/DEC-012.jpg","DEC-013":"/catalogo/decoracoes/REALD-001.jpg","DEC-014":"/catalogo/decoracoes/REALD-002.jpg","DEC-015":"/catalogo/decoracoes/REALD-003.jpg","DEC-016":"/catalogo/decoracoes/REALD-004.jpg","DEC-017":"/catalogo/decoracoes/REALD-005.jpg","DEC-018":"/catalogo/decoracoes/REALD-006.jpg","DEC-019":"/catalogo/decoracoes/REALD-007.jpg","DEC-020":"/catalogo/decoracoes/REALD-008.jpg","DEC-021":"/catalogo/decoracoes/REALD-009.jpg","DEC-022":"/catalogo/decoracoes/REALD-010.jpg","DEC-023":"/catalogo/decoracoes/REALD-011.jpg","DEC-024":"/catalogo/decoracoes/REALD-012.jpg","DEC-025":"/catalogo/decoracoes/REALD-013.jpg","DEC-026":"/catalogo/decoracoes/REALD-014.jpg","DEC-027":"/catalogo/decoracoes/REALD-016.jpg","DEC-028":"/catalogo/decoracoes/REALD-017.jpg","DEC-029":"/catalogo/decoracoes/REALD-018.jpg","DEC-030":"/catalogo/decoracoes/REALD-019.jpg","DEC-031":"/catalogo/decoracoes/REALD-020.jpg","DEC-032":"/catalogo/decoracoes/REALD-021.jpg","DEC-033":"/catalogo/decoracoes/REALD-022.jpg","DEC-034":"/catalogo/decoracoes/REALD-024.jpg","DEC-035":"/catalogo/decoracoes/REALD-025.jpg","DEC-036":"/catalogo/decoracoes/REALD-026.jpg","DEC-037":"/catalogo/decoracoes/REALD-027.jpg","DEC-038":"/catalogo/decoracoes/REALD-028.jpg","DEC-039":"/catalogo/decoracoes/REALD-029.jpg","DEC-040":"/catalogo/decoracoes/REALD-030.jpg","DEC-041":"/catalogo/decoracoes/REALD-031.jpg","DEC-042":"/catalogo/decoracoes/REALD-033.jpg","DEC-043":"/catalogo/decoracoes/REALD-034.jpg","DEC-044":"/catalogo/decoracoes/REALD-035.jpg","DEC-045":"/catalogo/decoracoes/REALD-036.jpg","DEC-046":"/catalogo/decoracoes/REALD-037.jpg","DEC-047":"/catalogo/decoracoes/REALD-038.jpg","DEC-048":"/catalogo/decoracoes/REALD-039.jpg","DEC-049":"/catalogo/decoracoes/REALD-040.jpg","DEC-050":"/catalogo/decoracoes/REALD-041.jpg","DEC-051":"/catalogo/decoracoes/REALD-042.jpg","DEC-052":"/catalogo/decoracoes/REALD-043.jpg","DEC-053":"/catalogo/decoracoes/REALD-044.jpg","DEC-054":"/catalogo/decoracoes/REALD-045.jpg","DEC-055":"/catalogo/decoracoes/REALD-048.jpg","DEC-056":"/catalogo/decoracoes/REALD-049.jpg","DEC-057":"/catalogo/decoracoes/REALD-050.jpg","DEC-058":"/catalogo/decoracoes/REALD-051.jpg","DEC-059":"/catalogo/decoracoes/REALD-052.jpg","DEC-060":"/catalogo/decoracoes/REALD-053.jpg","DEC-061":"/catalogo/decoracoes/REALD-054.jpg","DEC-062":"/catalogo/decoracoes/REALD-055.jpg","DEC-063":"/catalogo/decoracoes/REALD-057.jpg","DEC-064":"/catalogo/decoracoes/REALD-058.jpg","DEC-065":"/catalogo/decoracoes/REALD-059.jpg","DEC-066":"/catalogo/decoracoes/REALD-060.jpg","DEC-067":"/catalogo/decoracoes/REALD-061.jpg","DEC-068":"/catalogo/decoracoes/REALD-062.jpg","DEC-069":"/catalogo/decoracoes/REALD-063.jpg","DEC-070":"/catalogo/decoracoes/REALD-064.jpg","DEC-071":"/catalogo/decoracoes/REALD-065.jpg","DEC-072":"/catalogo/decoracoes/REALD-066.jpg","DEC-073":"/catalogo/decoracoes/REALD-067.jpg","DEC-074":"/catalogo/decoracoes/REALD-068.jpg","DEC-075":"/catalogo/decoracoes/REALD-069.jpg","DEC-076":"/catalogo/decoracoes/REALD-071.jpg","DEC-077":"/catalogo/decoracoes/REALD-072.jpg","DEC-078":"/catalogo/decoracoes/REALD-073.jpg","DEC-079":"/catalogo/decoracoes/REALD-074.jpg","DEC-080":"/catalogo/decoracoes/REALD-075.jpg","DEC-081":"/catalogo/decoracoes/REALD-076.jpg","DEC-082":"/catalogo/decoracoes/REALD-077.jpg","DEC-083":"/catalogo/decoracoes/REALD-078.jpg","DEC-084":"/catalogo/decoracoes/REALD-079.jpg","DEC-085":"/catalogo/decoracoes/REALD-080.jpg","DEC-086":"/catalogo/decoracoes/REALD-081.jpg","DEC-087":"/catalogo/decoracoes/REALD-082.jpg","DEC-088":"/catalogo/decoracoes/REALD-083.jpg","DEC-089":"/catalogo/decoracoes/REALD-085.jpg","DEC-090":"/catalogo/decoracoes/REALD-086.jpg","DEC-091":"/catalogo/decoracoes/REALD-088.jpg","DEC-092":"/catalogo/decoracoes/REALD-089.jpg","DEC-093":"/catalogo/decoracoes/REALD-090.jpg","DEC-094":"/catalogo/decoracoes/REALD-091.jpg","DEC-095":"/catalogo/decoracoes/REALD-092.jpg","DEC-096":"/catalogo/decoracoes/REALD-093.jpg","DEC-097":"/catalogo/decoracoes/REALD-094.jpg","DEC-098":"/catalogo/decoracoes/REALD-095.jpg","DEC-099":"/catalogo/decoracoes/REALD-097.jpg","DEC-100":"/catalogo/decoracoes/REALD-098.jpg","DEC-101":"/catalogo/decoracoes/REALD-099.jpg","DEC-102":"/catalogo/decoracoes/REALD-100.jpg","DEC-103":"/catalogo/decoracoes/REALD-101.jpg","DEC-104":"/catalogo/decoracoes/REALD-102.jpg","DEC-105":"/catalogo/decoracoes/REALD-103.jpg","DEC-106":"/catalogo/decoracoes/REALD-104.jpg","DEC-107":"/catalogo/decoracoes/REALD-105.jpg","DEC-108":"/catalogo/decoracoes/REALD-107.jpg","DEC-109":"/catalogo/decoracoes/REALD-108.jpg","DEC-110":"/catalogo/decoracoes/REALD-109.jpg","DEC-111":"/catalogo/decoracoes/REALD-110.jpg","DEC-112":"/catalogo/decoracoes/REALD-111.jpg","DEC-113":"/catalogo/decoracoes/REALD-113.jpg","DEC-114":"/catalogo/decoracoes/REALD-116.jpg","DEC-115":"/catalogo/decoracoes/REALD-117.jpg","DEC-116":"/catalogo/decoracoes/REALD-118.jpg","DEC-117":"/catalogo/decoracoes/REALD-119.jpg","DEC-118":"/catalogo/decoracoes/REALD-120.jpg","DEC-119":"/catalogo/decoracoes/REALD-121.jpg","DEC-120":"/catalogo/decoracoes/REALD-123.jpg","DEC-121":"/catalogo/decoracoes/REALD-130.jpg","DEC-122":"/catalogo/decoracoes/REALD-131.jpg","DEC-123":"/catalogo/decoracoes/REALD-132.jpg","DEC-124":"/catalogo/decoracoes/REALD-133.jpg","DEC-125":"/catalogo/decoracoes/REALD-135.jpg","DEC-126":"/catalogo/decoracoes/REALD-136.jpg","DEC-127":"/catalogo/decoracoes/REALD-137.jpg","DEC-128":"/catalogo/decoracoes/REALD-138.jpg","DEC-129":"/catalogo/decoracoes/REALD-140.jpg","DEC-130":"/catalogo/decoracoes/REALD-141.jpg","DEC-131":"/catalogo/decoracoes/REALD-142.jpg","DEC-132":"/catalogo/decoracoes/REALD-143.jpg","DEC-133":"/catalogo/decoracoes/REALD-144.jpg","DEC-134":"/catalogo/decoracoes/REALD-145.jpg","DEC-135":"/catalogo/decoracoes/REALD-146.jpg","DEC-136":"/catalogo/decoracoes/REALD-147.jpg","DEC-137":"/catalogo/decoracoes/REALD-148.jpg","DEC-138":"/catalogo/decoracoes/REALD-149.jpg","DEC-139":"/catalogo/decoracoes/REALD-151.jpg","DEC-140":"/catalogo/decoracoes/REALD-152.jpg","DEC-141":"/catalogo/decoracoes/REALD-154.jpg","DEC-142":"/catalogo/decoracoes/REALD-156.jpg","DEC-143":"/catalogo/decoracoes/REALD-157.jpg","DEC-144":"/catalogo/decoracoes/REALD-158.jpg","DEC-145":"/catalogo/decoracoes/REALD-159.jpg","DEC-146":"/catalogo/decoracoes/REALD-160.jpg","DEC-147":"/catalogo/decoracoes/REALD-162.jpg","DEC-148":"/catalogo/decoracoes/REALD-163.jpg","DEC-149":"/catalogo/decoracoes/REALD-164.jpg","DEC-150":"/catalogo/decoracoes/REALD-166.jpg","DEC-151":"/catalogo/decoracoes/REALD-167.jpg","DEC-152":"/catalogo/decoracoes/REALD-169.jpg","DEC-153":"/catalogo/decoracoes/REALD-170.jpg","DEC-154":"/catalogo/decoracoes/REALD-171.jpg","DEC-155":"/catalogo/decoracoes/REALD-172.jpg","DEC-156":"/catalogo/decoracoes/REALD-173.jpg","DEC-157":"/catalogo/decoracoes/REALD-174.jpg","DEC-158":"/catalogo/decoracoes/REALD-175.jpg","DEC-159":"/catalogo/decoracoes/REALD-176.jpg","DEC-160":"/catalogo/decoracoes/REALD-177.jpg","DEC-161":"/catalogo/decoracoes/REALD-178.jpg","DEC-162":"/catalogo/decoracoes/REALD-179.jpg","DEC-163":"/catalogo/decoracoes/REALD-180.jpg","DEC-164":"/catalogo/decoracoes/REALD-181.jpg","DEC-165":"/catalogo/decoracoes/REALD-182.jpg","DEC-166":"/catalogo/decoracoes/REALD-183.jpg","DEC-167":"/catalogo/decoracoes/REALD-185.jpg","DEC-168":"/catalogo/decoracoes/REALD-186.jpg","DEC-169":"/catalogo/decoracoes/REALD-187.jpg","DEC-170":"/catalogo/decoracoes/REALD-188.jpg","DEC-171":"/catalogo/decoracoes/REALD-189.jpg","DEC-172":"/catalogo/decoracoes/REALD-190.jpg","DEC-173":"/catalogo/decoracoes/REALD-191.jpg","DEC-174":"/catalogo/decoracoes/REALD-192.jpg","DEC-175":"/catalogo/decoracoes/REALD-193.jpg","DEC-176":"/catalogo/decoracoes/REALD-194.jpg","DEC-177":"/catalogo/decoracoes/REALD-195.jpg","DEC-178":"/catalogo/decoracoes/REALD-196.jpg","DEC-179":"/catalogo/decoracoes/REALD-198.jpg","DEC-180":"/catalogo/decoracoes/REALD-199.jpg","DEC-181":"/catalogo/decoracoes/REALD-200.jpg","DEC-182":"/catalogo/decoracoes/REALD-201.jpg","DEC-183":"/catalogo/decoracoes/REALD-202.jpg","DEC-184":"/catalogo/decoracoes/REALD-203.jpg","DEC-185":"/catalogo/decoracoes/REALD-204.jpg","DEC-186":"/catalogo/decoracoes/REALD-205.jpg","DEC-187":"/catalogo/decoracoes/REALD-206.jpg","DEC-188":"/catalogo/decoracoes/REALD-207.jpg","DEC-189":"/catalogo/decoracoes/REALD-208.jpg","DEC-190":"/catalogo/decoracoes/REALD-209.jpg","DEC-191":"/catalogo/decoracoes/REALD-212.jpg","DEC-192":"/catalogo/decoracoes/REALD-213.jpg","DEC-193":"/catalogo/decoracoes/REALD-214.jpg","DEC-194":"/catalogo/decoracoes/REALD-215.jpg","DEC-195":"/catalogo/decoracoes/REALD-216.jpg","DEC-196":"/catalogo/decoracoes/REALD-217.jpg","DEC-197":"/catalogo/decoracoes/REALD-218.jpg","DEC-198":"/catalogo/decoracoes/REALD-219.jpg","DEC-199":"/catalogo/decoracoes/REALD-220.jpg","DEC-200":"/catalogo/decoracoes/REALD-221.jpg","DEC-201":"/catalogo/decoracoes/REALD-222.jpg","DEC-202":"/catalogo/decoracoes/REALD-223.jpg","DEC-203":"/catalogo/decoracoes/REALD-224.jpg","DEC-204":"/catalogo/decoracoes/REALD-225.jpg","DEC-205":"/catalogo/decoracoes/REALD-226.jpg","DEC-206":"/catalogo/decoracoes/REALD-228.jpg","DEC-207":"/catalogo/decoracoes/REALD-229.jpg","DEC-208":"/catalogo/decoracoes/REALD-232.jpg","DEC-209":"/catalogo/decoracoes/REALD-233.jpg","DEC-210":"/catalogo/decoracoes/REALD-234.jpg","DEC-211":"/catalogo/decoracoes/REALD-235.jpg","DEC-212":"/catalogo/decoracoes/REALD-236.jpg","DEC-213":"/catalogo/decoracoes/REALD-237.jpg","DEC-214":"/catalogo/decoracoes/REALD-238.jpg","DEC-215":"/catalogo/decoracoes/REALD-239.jpg","DEC-216":"/catalogo/decoracoes/REALD-240.jpg","DEC-217":"/catalogo/decoracoes/REALD-241.jpg","DEC-218":"/catalogo/decoracoes/REALD-242.jpg","DEC-219":"/catalogo/decoracoes/REALD-243.jpg","DEC-220":"/catalogo/decoracoes/REALD-244.jpg","DEC-221":"/catalogo/decoracoes/REALD-245.jpg","DEC-222":"/catalogo/decoracoes/REALD-246.jpg","DEC-223":"/catalogo/decoracoes/REALD-247.jpg","DEC-224":"/catalogo/decoracoes/REALD-248.jpg","DEC-225":"/catalogo/decoracoes/REALD-249.jpg","DEC-226":"/catalogo/decoracoes/REALD-250.jpg","DEC-227":"/catalogo/decoracoes/REALD-251.jpg","DEC-228":"/catalogo/decoracoes/REALD-252.jpg","DEC-229":"/catalogo/decoracoes/REALD-253.jpg","DEC-230":"/catalogo/decoracoes/REALD-256.jpg","DEC-231":"/catalogo/decoracoes/REALD-257.jpg","DEC-232":"/catalogo/decoracoes/REALD-258.jpg","DEC-233":"/catalogo/decoracoes/REALD-260.jpg","DEC-234":"/catalogo/decoracoes/REALD-261.jpg","DEC-235":"/catalogo/decoracoes/REALD-262.jpg","DEC-236":"/catalogo/decoracoes/REALD-263.jpg","DEC-237":"/catalogo/decoracoes/REALD-264.jpg","DEC-238":"/catalogo/decoracoes/REALD-265.jpg","DEC-239":"/catalogo/decoracoes/REALD-267.jpg","DEC-240":"/catalogo/decoracoes/REALD-268.jpg","DEC-241":"/catalogo/decoracoes/REALD-269.jpg","DEC-242":"/catalogo/decoracoes/REALD-270.jpg","DEC-243":"/catalogo/decoracoes/REALD-271.jpg","DEC-244":"/catalogo/decoracoes/REALD-272.jpg","DEC-245":"/catalogo/decoracoes/REALD-273.jpg","DEC-246":"/catalogo/decoracoes/REALD-274.jpg","DEC-247":"/catalogo/decoracoes/REALD-275.jpg","DEC-248":"/catalogo/decoracoes/REALD-276.jpg","DEC-249":"/catalogo/decoracoes/REALD-277.jpg","DEC-250":"/catalogo/decoracoes/REALD-278.jpg","DEC-251":"/catalogo/decoracoes/REALD-279.jpg","DEC-252":"/catalogo/decoracoes/REALD-280.jpg","DEC-253":"/catalogo/decoracoes/REALD-281.jpg","DEC-254":"/catalogo/decoracoes/REALD-282.jpg","DEC-255":"/catalogo/decoracoes/REALD-283.jpg","DEC-256":"/catalogo/decoracoes/REALD-284.jpg","DEC-257":"/catalogo/decoracoes/REALD-286.jpg","DEC-258":"/catalogo/decoracoes/REALD-287.jpg","DEC-259":"/catalogo/decoracoes/REALD-289.jpg","DEC-260":"/catalogo/decoracoes/REALD-290.jpg","DEC-261":"/catalogo/decoracoes/REALD-291.jpg"};
function comVersaoFoto(url) {
  if (!url || typeof url !== 'string') return url || null;
  if (url.startsWith('data:') || url.includes('?v=')) return url;
  return `${url}?v=${FOTO_VER}`;
}

export function enriquecerProduto(row, pricingMap) {
  const p = row.pricing_codigo ? pricingMap.get(row.pricing_codigo) : null;
  const temas = parseJson(row.temas_json, []);
  return {
    id: row.id,
    codigo: row.codigo,
    nome: row.nome,
    categoria: row.categoria,
    categoria_nome: CATEGORIAS_PRODUTO[row.categoria] || row.categoria,
    marca: row.marca,
    linha_tipo: row.linha_tipo,
    temas,
    cor: row.cor,
    tamanho: row.tamanho,
    pacote_qtd: row.pacote_qtd,
    pricing_codigo: row.pricing_codigo,
    pricing_nome: p?.nome || null,
    pricing_grupo: p?.grupo || null,
    gas_litros_un: Number(p?.gas_litros_un || 0),
    preco_ar: row.categoria === 'acessorio' ? null : (row.preco_ar_override ?? p?.preco_ar ?? null),
    preco_gas: row.categoria === 'acessorio' ? null : (row.preco_gas_override ?? p?.preco_gas ?? null),
    preco_vazio: row.preco_vazio_override ?? p?.preco_vazio ?? null,
    preco_ar_override: row.preco_ar_override,
    preco_gas_override: row.preco_gas_override,
    preco_vazio_override: row.preco_vazio_override,
    tem_override: row.preco_ar_override != null || row.preco_gas_override != null || row.preco_vazio_override != null,
    tempo_sustentacao: row.tempo_sustentacao || p?.tempo_sustentacao || null,
    foto_url: comVersaoFoto(row.foto_url || `/catalogo/prod/${row.codigo}.jpg`),
    esgotado: Number(row.esgotado) === 1,
    obs: row.obs,
  };
}

export async function listarProdutos(env, u, q = null) {
  exigirCatalogo(u);
  await garantirCatalogoPopulado(env);

  const podeVerEsgotado = Boolean(u?.gestao || pode(u, 'catalogo_esgotado') || pode(u, 'operacoes'));
  const modoCliente = q?.get('modo') === 'cliente';
  const disp = String(q?.get('disponibilidade') || (modoCliente ? 'disponiveis' : (podeVerEsgotado ? 'todos' : 'disponiveis'))).trim();
  const marca = limpo(q?.get('marca'));
  const linha = limpo(q?.get('linha_tipo'));
  const tema = limpo(q?.get('tema'));
  const cor = limpo(q?.get('cor'));
  const tamanho = limpo(q?.get('tamanho'));
  const categoria = limpo(q?.get('categoria'));
  const busca = String(q?.get('q') || '').trim().toLowerCase();
  const limit = Math.min(200, Math.max(12, Number(q?.get('limit') || 60)));
  const offset = Math.max(0, Number(q?.get('offset') || 0));

  const [pricingMap, rowsRes] = await Promise.all([
    carregarMapaPricing(env),
    env.DB.prepare(`SELECT * FROM catalogo_produtos WHERE ativo = 1 ORDER BY codigo ASC`).all(),
  ]);

  const todos = (rowsRes.results || []).map((r) => enriquecerProduto(r, pricingMap));

  // Ordem de vitrine profissional: produtos visuais/temáticos e bubbles primeiro, látex liso agrupado por marca/cor
  const ORD_CAT = { bubble: 1, metalizado: 2, numero_letra: 3, kit_acessorio: 4, latex_liso: 5 };
  todos.sort((a, b) => {
    const esg = (a.esgotado ? 1 : 0) - (b.esgotado ? 1 : 0);
    if (esg !== 0) return esg;
    const ca = ORD_CAT[a.categoria] || 9;
    const cb = ORD_CAT[b.categoria] || 9;
    if (ca !== cb) return ca - cb;
    return String(a.marca || '').localeCompare(String(b.marca || ''), 'pt-BR')
      || String(a.linha_tipo || '').localeCompare(String(b.linha_tipo || ''), 'pt-BR')
      || String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR');
  });

  // Facetas dinâmicas (sobre itens visíveis ao perfil)
  const baseFacetas = (!podeVerEsgotado || modoCliente) ? todos.filter((x) => !x.esgotado) : todos;
  const marcasSet = new Set();
  const linhasPorMarca = {};
  const linhasSet = new Set();
  const temasSet = new Set();
  const coresSet = new Set();
  const tamanhosSet = new Set();
  const contagemCategorias = {};
  let totalDisp = 0;
  let totalEsg = 0;

  for (const x of todos) {
    if (x.esgotado) totalEsg++; else totalDisp++;
  }
  for (const x of baseFacetas) {
    contagemCategorias[x.categoria] = (contagemCategorias[x.categoria] || 0) + 1;
    if (x.marca) {
      marcasSet.add(x.marca);
      if (!linhasPorMarca[x.marca]) linhasPorMarca[x.marca] = new Set();
      if (x.linha_tipo) linhasPorMarca[x.marca].add(x.linha_tipo);
    }
    if (x.linha_tipo) linhasSet.add(x.linha_tipo);
    for (const tm of (x.temas || [])) if (tm) temasSet.add(tm);
    if (x.cor) coresSet.add(x.cor);
    if (x.tamanho) tamanhosSet.add(x.tamanho);
  }

  let filtrados = todos;
  if (!podeVerEsgotado || modoCliente || disp === 'disponiveis') {
    filtrados = filtrados.filter((x) => !x.esgotado);
  } else if (disp === 'esgotados') {
    filtrados = filtrados.filter((x) => x.esgotado);
  }
  if (marca) filtrados = filtrados.filter((x) => x.marca === marca);
  if (linha) filtrados = filtrados.filter((x) => x.linha_tipo === linha);
  if (categoria) filtrados = filtrados.filter((x) => x.categoria === categoria);
  if (tema) filtrados = filtrados.filter((x) => (x.temas || []).includes(tema));
  if (cor) filtrados = filtrados.filter((x) => String(x.cor || '').toLowerCase() === cor.toLowerCase());
  if (tamanho) filtrados = filtrados.filter((x) => String(x.tamanho || '') === tamanho);
  if (busca) {
    filtrados = filtrados.filter((x) =>
      `${x.codigo} ${x.nome} ${x.marca} ${x.linha_tipo} ${(x.temas || []).join(' ')} ${x.cor || ''} ${x.tamanho || ''}`
        .toLowerCase().includes(busca)
    );
  }

  const total = filtrados.length;
  const pagina = filtrados.slice(offset, offset + limit);

  const linhasPorMarcaObj = {};
  for (const [mk, st] of Object.entries(linhasPorMarca)) {
    linhasPorMarcaObj[mk] = [...st].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }

  return {
    itens: pagina,
    total,
    limit,
    offset,
    total_disponiveis: totalDisp,
    total_esgotados: totalEsg,
    pode_marcar_esgotado: podeVerEsgotado,
    filtros: {
      marcas: [...marcasSet].sort((a, b) => a.localeCompare(b, 'pt-BR')),
      linhas_por_marca: linhasPorMarcaObj,
      linhas: [...linhasSet].sort((a, b) => a.localeCompare(b, 'pt-BR')),
      temas: [...temasSet].sort((a, b) => a.localeCompare(b, 'pt-BR')),
      cores: [...coresSet].sort((a, b) => a.localeCompare(b, 'pt-BR')),
      tamanhos: [...tamanhosSet].sort((a, b) => {
        const na = parseInt(a, 10) || 999;
        const nb = parseInt(b, 10) || 999;
        return na !== nb ? na - nb : a.localeCompare(b);
      }),
      categorias: CATEGORIAS_PRODUTO,
      contagem_categorias: contagemCategorias,
    },
  };
}

export async function detalheProduto(env, u, idOuCodigo) {
  exigirCatalogo(u);
  await garantirCatalogoPopulado(env);
  const podeVerEsgotado = Boolean(u?.gestao || pode(u, 'catalogo_esgotado') || pode(u, 'operacoes'));
  const chave = String(idOuCodigo || '').trim();
  let row = await env.DB.prepare(`SELECT * FROM catalogo_produtos WHERE upper(codigo) = upper(?)`).bind(chave).first();
  if (!row && /^\d+$/.test(chave)) {
    row = await env.DB.prepare(`SELECT * FROM catalogo_produtos WHERE id = ?`).bind(Number(chave)).first();
  }
  if (!row) throw new Erro(404, 'Produto não encontrado no catálogo.');
  const pm = await carregarMapaPricing(env);
  const prod = enriquecerProduto(row, pm);

  // Busca variantes (outros tamanhos ou cores da mesma marca/linha para troca em 1 clique!)
  const varRows = (await env.DB.prepare(`
    SELECT * FROM catalogo_produtos
    WHERE ativo = 1 AND id != ? AND marca = ? AND linha_tipo = ?
    ${podeVerEsgotado ? '' : 'AND esgotado = 0'}
    ORDER BY CASE WHEN lower(COALESCE(cor,'')) = lower(?) THEN 0 ELSE 1 END, tamanho ASC, nome ASC
    LIMIT 18
  `).bind(row.id, row.marca || '', row.linha_tipo || '', row.cor || '').all()).results || [];

  return {
    ...prod,
    pode_marcar_esgotado: podeVerEsgotado,
    variantes: varRows.map((v) => enriquecerProduto(v, pm)),
  };
}

export async function alternarEsgotadoProduto(env, u, idOuCodigo, b = {}) {
  exigirEsgotado(u);
  await garantirCatalogoPopulado(env);
  const row = /^\d+$/.test(String(idOuCodigo))
    ? await env.DB.prepare(`SELECT * FROM catalogo_produtos WHERE id = ?`).bind(Number(idOuCodigo)).first()
    : await env.DB.prepare(`SELECT * FROM catalogo_produtos WHERE codigo = ?`).bind(String(idOuCodigo).trim()).first();
  if (!row) throw new Erro(404, 'Produto não encontrado no catálogo.');
  const novoVal = b.esgotado !== undefined ? (b.esgotado ? 1 : 0) : (Number(row.esgotado) === 1 ? 0 : 1);
  await env.DB.prepare(`UPDATE catalogo_produtos SET esgotado = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(novoVal, row.id).run();
  await registrar(env, u.id, 'catalogo_esgotado', row.codigo, `${row.nome} -> ${novoVal ? 'ESGOTADO' : 'DISPONÍVEL'}`);
  return { ok: true, id: row.id, codigo: row.codigo, esgotado: novoVal === 1 };
}

export async function salvarProduto(env, u, id, b = {}) {
  if (!u?.gestao && !temFuncao(u, 'estoque', 'operacao')) {
    throw new Erro(403, 'Somente a gestão ou estoque pode editar fotos e fichas de produtos.');
  }
  await bloquearPrecoSemPricing(env, u, b, ['preco_ar_override', 'preco_gas_override', 'preco_vazio_override', 'pricing_codigo'], 'catalogo_produtos', id);
  await garantirCatalogoPopulado(env);
  if (b.foto_url && String(b.foto_url).length > 2_800_000) {
    throw new Erro(400, 'Foto muito grande (máximo ~2 MB).');
  }

  const temasArr = Array.isArray(b.temas)
    ? b.temas.map((x) => String(x).trim()).filter(Boolean)
    : String(b.tema || '').split(',').map((x) => x.trim()).filter(Boolean);

  if (id) {
    const atual = await env.DB.prepare(`SELECT * FROM catalogo_produtos WHERE id = ?`).bind(Number(id)).first();
    if (!atual) throw new Erro(404, 'Produto não encontrado.');
    const nome = b.nome !== undefined ? (limpo(b.nome) || atual.nome) : atual.nome;
    await env.DB.prepare(`
      UPDATE catalogo_produtos
      SET nome=?, categoria=?, marca=?, linha_tipo=?, temas_json=?, cor=?, tamanho=?, pacote_qtd=?,
          pricing_codigo=?, preco_ar_override=?, preco_gas_override=?, preco_vazio_override=?,
          tempo_sustentacao=?, foto_url=?, esgotado=?, obs=?, atualizado_em=datetime('now')
      WHERE id=?
    `).bind(
      nome, limpo(b.categoria) || atual.categoria, limpo(b.marca) || atual.marca, limpo(b.linha_tipo) || atual.linha_tipo,
      JSON.stringify(temasArr.length ? temasArr : parseJson(atual.temas_json, [])),
      b.cor !== undefined ? limpo(b.cor) : atual.cor,
      b.tamanho !== undefined ? limpo(b.tamanho) : atual.tamanho,
      b.pacote_qtd !== undefined ? limpo(b.pacote_qtd) : atual.pacote_qtd,
      b.pricing_codigo !== undefined ? limpo(b.pricing_codigo) : atual.pricing_codigo,
      b.preco_ar_override !== undefined ? numOuNulo(b.preco_ar_override) : atual.preco_ar_override,
      b.preco_gas_override !== undefined ? numOuNulo(b.preco_gas_override) : atual.preco_gas_override,
      b.preco_vazio_override !== undefined ? numOuNulo(b.preco_vazio_override) : atual.preco_vazio_override,
      b.tempo_sustentacao !== undefined ? limpo(b.tempo_sustentacao) : atual.tempo_sustentacao,
      b.foto_url !== undefined ? limpo(b.foto_url) : atual.foto_url,
      b.esgotado !== undefined ? (b.esgotado ? 1 : 0) : atual.esgotado,
      b.obs !== undefined ? limpo(b.obs) : atual.obs,
      atual.id,
    ).run();
    const novo = await env.DB.prepare(`SELECT * FROM catalogo_produtos WHERE id = ?`).bind(atual.id).first();
    const pm = await carregarMapaPricing(env);
    await registrar(env, u.id, 'catalogo_produto_editar', atual.codigo, b.foto_url && b.nome === undefined ? 'Foto atualizada' : nome);
    return enriquecerProduto(novo, pm);
  }

  const nome = limpo(b.nome);
  if (!nome) throw new Erro(400, 'Nome do produto é obrigatório.');

  const codigo = String(b.codigo || '').trim().toUpperCase();
  if (!codigo) throw new Erro(400, 'Informe o código único do produto.');
  const ja = await env.DB.prepare(`SELECT id FROM catalogo_produtos WHERE codigo = ?`).bind(codigo).first();
  if (ja) throw new Erro(409, `Já existe um produto cadastrado com o código ${codigo}.`);

  const r = await env.DB.prepare(`
    INSERT INTO catalogo_produtos
      (codigo, nome, categoria, marca, linha_tipo, temas_json, cor, tamanho, pacote_qtd, pricing_codigo,
       preco_ar_override, preco_gas_override, preco_vazio_override, tempo_sustentacao, foto_url, esgotado, obs)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    codigo, nome, limpo(b.categoria) || 'metalizado', limpo(b.marca) || 'Play Balão', limpo(b.linha_tipo) || 'Metalizado',
    JSON.stringify(temasArr), limpo(b.cor), limpo(b.tamanho), limpo(b.pacote_qtd), limpo(b.pricing_codigo),
    numOuNulo(b.preco_ar_override), numOuNulo(b.preco_gas_override), numOuNulo(b.preco_vazio_override),
    limpo(b.tempo_sustentacao), limpo(b.foto_url), b.esgotado ? 1 : 0, limpo(b.obs),
  ).run();
  const criado = await env.DB.prepare(`SELECT * FROM catalogo_produtos WHERE id = ?`).bind(r.meta.last_row_id).first();
  const pm = await carregarMapaPricing(env);
  await registrar(env, u.id, 'catalogo_produto_criar', codigo, nome);
  return enriquecerProduto(criado, pm);
}

// ---------- MODELOS & RECEITAS DO CADERNO (DEC-001..DEC-178) ----------

function normTextoBusca(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function construirIndiceFotosEstoque(prodList) {
  const disp = (prodList || []).filter((p) => Number(p.esgotado) !== 1 && p.foto_url);
  const porCor = new Map();
  const porKw = [];
  for (const p of disp) {
    const txt = normTextoBusca(`${p.nome} ${p.cor || ''} ${p.linha_tipo || ''} ${p.categoria || ''}`);
    if (p.categoria === 'latex_liso' && p.cor) {
      const ck = normTextoBusca(p.cor);
      if (!porCor.has(ck)) porCor.set(ck, p.foto_url);
    }
    porKw.push({ txt, cat: p.categoria, foto: p.foto_url });
  }
  const buscarFotoItem = (itemNome) => {
    const t = normTextoBusca(itemNome);
    if (!t || /vareta|estrutura|painel|peso|fitilho|laço|laco|base plastica|mesa|guardanapo|metros de arco|fita|personalizacao|cilindro/.test(t)) return null;
    if (/bolha|bubble/.test(t)) {
      const m = porKw.find((x) => x.cat === 'bubble' && (t.includes('transparente') ? x.txt.includes('transparente') || x.txt.includes('cristal') : true));
      if (m) return m.foto;
    }
    if (/numero|letra/.test(t)) {
      const numMatch = t.match(/\b([0-9])\b/);
      if (numMatch) {
        const m = porKw.find((x) => x.cat === 'numero_letra' && x.txt.includes(numMatch[1]));
        if (m) return m.foto;
      }
      const m = porKw.find((x) => x.cat === 'numero_letra');
      if (m) return m.foto;
    }
    for (const kw of ['unicornio', 'coracao', 'estrela', 'dinossauro', 'princesa', 'borboleta', 'mickey', 'minnie', 'stitch', 'homem aranha', 'safari', 'flores', 'pascoa', 'natal', 'formatura', 'bebe', 'urso', 'nuvem', 'arco iris', 'happy birthday', 'parabens']) {
      if (t.includes(kw)) {
        const m = porKw.find((x) => x.cat === 'metalizado' && x.txt.includes(kw));
        if (m) return m.foto;
      }
    }
    // Cores de látex reais no estoque
    for (const [cor, foto] of porCor.entries()) {
      if (cor.length >= 4 && t.includes(cor)) return foto;
    }
    const corMap = [
      ['dourad', 'ouro'], ['ouro', 'ouro'], ['rose', 'rose'], ['rosa', 'rosa'],
      ['azul', 'azul'], ['verde', 'verde'], ['vermelh', 'vermelho'], ['rox', 'roxo'],
      ['lilas', 'lilas'], ['amarel', 'amarelo'], ['laranj', 'laranja'], ['pret', 'preto'],
      ['branc', 'branco'], ['prat', 'prata'], ['areia', 'areia'], ['pessego', 'pessego'],
      ['vinho', 'vinho'], ['merlot', 'vinho'], ['tiffany', 'tiffany'], ['pink', 'pink'],
      ['fucsia', 'magenta'], ['cobre', 'cobre'], ['marrom', 'marrom'], ['champan', 'champagne'],
    ];
    for (const [pat, alvo] of corMap) {
      if (t.includes(pat)) {
        const m = porKw.find((x) => x.cat === 'latex_liso' && x.txt.includes(alvo));
        if (m) return m.foto;
      }
    }
    return null;
  };
  return { buscarFotoItem };
}

function limparNomeItemReceita(nomeRaw, qtd) {
  let s = String(nomeRaw || 'Insumo').trim();
  const m = s.match(/^(\d+(?:[.,]\d+)?)\s*(?:x|×)?\s+(.+)$/i);
  if (m && Math.abs(num(m[1]) - num(qtd)) < 0.01) {
    s = m[2].trim();
  }
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function inferirPricingFallbackReceita(it, sku, modo, pricingMap) {
  const txt = normTextoBusca(`${it.item || ''} ${sku?.nome || ''} ${it.tamanho || ''}`);
  // 1) Se o caderno já traz o valor explícito no texto (ex: "Personalização R$ 35,00" ou "25,20 R$")
  const mRs = String(it.item || '').match(/R\$\s*(\d+[.,]\d{2})|(\d+[.,]\d{2})\s*R\$/i);
  if (mRs) {
    const val = num(mRs[1] || mRs[2]);
    if (val > 0) return { pCode: null, precoUnit: round2(val) };
  }
  const usar = (code, fallbackAr, fallbackGas = null) => {
    const pr = code ? pricingMap.get(code) : null;
    if (pr) {
      const v = modo === 'gas' ? (pr.preco_gas ?? pr.preco_ar ?? 0) : (pr.preco_ar ?? pr.preco_gas ?? 0);
      if (v > 0) return { pCode: code, precoUnit: round2(v) };
    }
    return { pCode: code || null, precoUnit: round2(modo === 'gas' && fallbackGas != null ? fallbackGas : fallbackAr) };
  };
  // 2) Bolhas e Bubbles
  if (/bolha/.test(txt)) {
    if (/70/.test(txt)) return usar('BOLHA-70CM', 75, 106.37);
    if (/50/.test(txt)) return usar('BOLHA-50CM', 57.5, 50.3);
    if (/40|30/.test(txt)) return usar('BOLHA-40CM', 38.6, 39.96);
    if (/18|20|24/.test(txt)) return usar('BOLHA-18', 35, 32.3);
    if (/13|14|15/.test(txt)) return usar('BOLHA-13-COMP', 26, 32.3);
    return usar('BOLHA-10', 17, 28.25);
  }
  if (/bubble|deco\b/.test(txt)) {
    if (/20/.test(txt)) return usar('BUB-20-DECO', 44, 44);
    return usar('BUB-24-DECO', 55, 76.4);
  }
  // 3) Arcos, estruturas, painéis e caixas
  if (/metro.*arco|arco.*organico|arco\b/.test(txt)) {
    if (/reflex|chrome|glossy/.test(txt)) return usar('ARCO-ORG-M-REFL', 161);
    if (/silk/.test(txt)) return usar('ARCO-ORG-M-SILK', 116);
    return usar('ARCO-ORG-M-IMP', 93.5);
  }
  if (/caixa/.test(txt)) return usar('ESP-CX-REV-P', 65.6);
  if (/painel/.test(txt)) return usar(null, 120);
  if (/estrutura|vergalhao/.test(txt)) return usar(null, 45);
  // 4) Personalização
  if (/personaliza/.test(txt)) {
    if (/36|70/.test(txt)) return usar('PERS-36-70', 47.8);
    if (/bubble|24/.test(txt)) return usar('PERS-BUB-24-L', 31.1);
    if (/topo/.test(txt)) return usar('PERS-TOPO', 4.7);
    return usar('PERS-FOIL-18', 16.1);
  }
  // 5) Bases e acessórios de montagem
  if (/base.*11/.test(txt)) return usar('BASE-11-LISO', 35);
  if (/base.*(5|05|balao|baloes)/.test(txt)) return usar('BASE-05-LISO', 26);
  if (/base.*plast|suporte/.test(txt)) return usar(null, 12);
  if (/peso/.test(txt)) return usar(null, 4.5);
  if (/vareta/.test(txt)) return usar(null, 3.5);
  if (/laco|fita|fitilho|celofane|guardanapo|seda|lamina|flor|rosa\s*(art|orig)/.test(txt)) return usar(null, 6);
  // 6) Números, Letras e Metalizados / Foil
  if (/numero|letra/.test(txt)) {
    if (/64/.test(txt)) return usar('FOIL-NUM-64', 15, 37.7);
    if (/14|16/.test(txt)) return usar('FOIL-AR-P', 12, 12);
    return usar('FOIL-NUM-24-40', 22, 42);
  }
  if (/coracao|estrela|unicornio|foil|metaliz|dia das maes|aniversario|chaves|hello kitty|dinossauro|princesa|mickey|minnie|urso|sol\b|lua\b|kit\b/.test(txt)) {
    if (/4"|4\b|9"|09/.test(txt)) return usar(null, 8, 12);
    if (/32|36|40|50|gigante/.test(txt)) return usar('FOIL-21-50', 28, 48);
    return usar('FOIL-18-20', 18, 28);
  }
  // 7) Látex por tamanho
  if (/260/.test(txt)) return usar('LATEX-260-LISO', 2);
  if (/36/.test(txt)) return usar('LATEX-36-LISO', 65, 233);
  if (/24/.test(txt)) return usar('LATEX-24-LISO', 25, 89.9);
  if (/17|18/.test(txt)) return usar('LATEX-17-CTI', 12, 35);
  if (/16/.test(txt)) return usar(/reflex|chrome/.test(txt) ? 'LATEX-16-REFLEX' : 'LATEX-16-LISO', 8, 29.6);
  if (/11|12/.test(txt)) return usar(/reflex|chrome|glossy/.test(txt) ? 'LATEX-11-REFLEX' : /silk/.test(txt) ? 'LATEX-12-SILK' : 'LATEX-11-LISO', 3, 13.13);
  if (/9"|09/.test(txt)) return usar('LATEX-09-NAC', 2, 7.1);
  if (/5"|05/.test(txt)) return usar(/reflex|chrome|glossy/.test(txt) ? 'LATEX-05-REFLEX' : 'LATEX-05-LISO', 1.5);
  // Fallback genérico de insumo de loja
  return usar('FOIL-18-20', 12, 22);
}

export function calcularModelo(row, pricingMap, prodMap, fotoIdx = null) {
  const itensRaw = parseJson(row.itens_json, []);
  let totalInsumos = 0;
  let temGas = false;
  let temItemEsgotado = false;
  let fotoSkuFallback = null;
  const fotosPreviewSet = new Set();

  const itens = itensRaw.map((it) => {
    const qtd = num(it.qtd) > 0 ? num(it.qtd) : 1;
    const modo = (it.modo === 'gas' || /gas|helio|hélio/i.test(String(it.item || ''))) ? 'gas' : 'ar';
    if (modo === 'gas') temGas = true;
    const sku = it.codigo_sku ? prodMap.get(String(it.codigo_sku)) : null;
    if (sku && Number(sku.esgotado) === 1) temItemEsgotado = true;
    const fotoItem = comVersaoFoto(sku?.foto_url || (fotoIdx ? fotoIdx.buscarFotoItem(it.item) : null));
    if (!fotoSkuFallback && sku?.foto_url) fotoSkuFallback = comVersaoFoto(sku.foto_url);
    if (fotoItem && fotosPreviewSet.size < 4) fotosPreviewSet.add(fotoItem);

    let pCode = it.pricing_codigo || sku?.pricing_codigo || null;
    const pr = pCode ? pricingMap.get(pCode) : null;
    let precoUnit = modo === 'gas'
      ? (sku?.preco_gas_override ?? pr?.preco_gas ?? pr?.preco_ar ?? 0)
      : (sku?.preco_ar_override ?? pr?.preco_ar ?? pr?.preco_gas ?? 0);
    if (!precoUnit || precoUnit <= 0) {
      const fb = inferirPricingFallbackReceita(it, sku, modo, pricingMap);
      pCode = pCode || fb.pCode;
      precoUnit = fb.precoUnit;
    }
    const subtotal = round2(qtd * precoUnit);
    totalInsumos = round2(totalInsumos + subtotal);

    return {
      qtd,
      item: limparNomeItemReceita(it.item || sku?.nome || 'Insumo', qtd),
      codigo_sku: it.codigo_sku || null,
      sku_nome: sku?.nome || null,
      sku_foto: fotoItem,
      sku_esgotado: sku ? Number(sku.esgotado) === 1 : false,
      tamanho: it.tamanho || sku?.tamanho || null,
      modo,
      pricing_codigo: pCode,
      preco_unit_venda: round2(precoUnit),
      subtotal_venda: subtotal,
    };
  });

  if (!fotoSkuFallback && fotoIdx) {
    const fTit = comVersaoFoto(fotoIdx.buscarFotoItem(`${row.nome} ${row.tema || ''}`));
    if (fTit) fotosPreviewSet.add(fTit);
  }
  const fotosPreview = [...fotosPreviewSet].slice(0, 4);
  if (!fotoSkuFallback && fotosPreview.length) fotoSkuFallback = fotosPreview[0];

  const persVal = round2(num(row.personalizacao_valor || 0));
  const precoComposicao = round2(totalInsumos + persVal);
  const precoModo = row.preco_modo === 'tabela' ? 'tabela' : 'composicao';
  const precoTabela = row.preco_tabela != null ? round2(num(row.preco_tabela)) : null;
  const ehPortfolio = itens.length === 0;
  const precoVenda = precoModo === 'tabela' && precoTabela != null
    ? precoTabela
    : (ehPortfolio ? null : precoComposicao);

  return {
    id: row.id,
    codigo: row.codigo,
    nome: row.nome,
    categoria: row.categoria,
    categoria_nome: CATEGORIAS_MODELO[row.categoria] || row.categoria,
    tema: row.tema || 'Aniversário / Geral',
    descricao: row.descricao || '',
    itens,
    eh_portfolio: ehPortfolio,
    total_insumos: totalInsumos,
    personalizacao_valor: persVal,
    precisa_personalizacao: persVal > 0,
    minutos_montagem: Number(row.minutos_montagem || 15),
    usa_gas: temGas,
    preco_modo: precoModo,
    preco_composicao: precoComposicao,
    preco_tabela: precoTabela,
    preco_venda: precoVenda,
    foto_real: row.foto_real ? comVersaoFoto(row.foto_real) : (FOTOS_DECOR_STUDIO[row.codigo] ? comVersaoFoto(FOTOS_DECOR_STUDIO[row.codigo]) : null),
    altura_m: row.altura_m != null ? round2(Number(row.altura_m)) : null,
    largura_m: row.largura_m != null ? round2(Number(row.largura_m)) : null,
    dimensoes_label: formatarDimensoes(row.altura_m, row.largura_m),
    foto_sku_destaque: fotoSkuFallback,
    fotos_preview: fotosPreview,
    esgotado: Number(row.esgotado) === 1,
    tem_item_esgotado: temItemEsgotado,
    pagina_caderno: row.pagina_caderno || null,
    obs: row.obs || null,
  };
}

export async function listarModelos(env, u, q = null) {
  exigirCatalogo(u);
  await garantirCatalogoPopulado(env);

  const podeVerEsgotado = Boolean(u?.gestao || pode(u, 'catalogo_esgotado') || pode(u, 'operacoes'));
  const disp = String(q?.get('disponibilidade') || (podeVerEsgotado ? 'todos' : 'disponiveis')).trim();
  const tipoFoto = String(q?.get('tipo_foto') || 'todas').trim();
  const categoria = limpo(q?.get('categoria'));
  const tema = limpo(q?.get('tema'));
  const busca = String(q?.get('q') || '').trim().toLowerCase();

  const [pricingMap, prodRows, modRows] = await Promise.all([
    carregarMapaPricing(env),
    env.DB.prepare(`SELECT codigo, nome, cor, linha_tipo, categoria, tamanho, pricing_codigo, preco_ar_override, preco_gas_override, foto_url, esgotado FROM catalogo_produtos`).all(),
    env.DB.prepare(`SELECT * FROM catalogo_modelos WHERE ativo = 1 ORDER BY id ASC`).all(),
  ]);
  const prodsArr = prodRows.results || [];
  const prodMap = new Map(prodsArr.map((r) => [r.codigo, r]));
  const fotoIdx = construirIndiceFotosEstoque(prodsArr);

  const todos = (modRows.results || []).map((r) => calcularModelo(r, pricingMap, prodMap, fotoIdx));
  // Ordenação limpa: 1) Studio c/ receita+foto -> 2) Portfólio real c/ foto -> 3) Receitas do caderno s/ foto
  const prio = (m) => (m.foto_real && !m.eh_portfolio ? 0 : m.foto_real ? 1 : 2);
  todos.sort((a, b) => (prio(a) - prio(b)) || (a.id - b.id));

  const temasSet = new Set();
  let totalEsg = 0;
  let totalComFoto = 0;
  let totalSemFoto = 0;
  for (const m of todos) {
    if (m.esgotado) totalEsg++;
    if (m.tema) temasSet.add(m.tema);
    if (!podeVerEsgotado && m.esgotado) continue;
    if (m.foto_real) totalComFoto++;
    else totalSemFoto++;
  }

  let itens = todos;
  if (!podeVerEsgotado || disp === 'disponiveis') itens = itens.filter((x) => !x.esgotado);
  else if (disp === 'esgotados') itens = itens.filter((x) => x.esgotado);
  if (tipoFoto === 'com_foto') itens = itens.filter((x) => Boolean(x.foto_real));
  else if (tipoFoto === 'sem_foto') itens = itens.filter((x) => !x.foto_real);
  if (categoria) itens = itens.filter((x) => x.categoria === categoria);
  if (tema) itens = itens.filter((x) => x.tema === tema);
  if (busca) {
    itens = itens.filter((x) =>
      `${x.codigo} ${x.nome} ${x.tema} ${x.descricao} ${x.itens.map((i) => `${i.item} ${i.codigo_sku || ''}`).join(' ')}`
        .toLowerCase().includes(busca)
    );
  }

  return {
    itens,
    total: itens.length,
    total_geral: totalComFoto + totalSemFoto,
    total_com_foto: totalComFoto,
    total_sem_foto: totalSemFoto,
    total_esgotados: totalEsg,
    pode_marcar_esgotado: podeVerEsgotado,
    filtros: {
      categorias: CATEGORIAS_MODELO,
      temas: [...temasSet].sort((a, b) => a.localeCompare(b, 'pt-BR')),
    },
  };
}

export async function detalheModelo(env, u, codigoOuId) {
  exigirCatalogo(u);
  await garantirCatalogoPopulado(env);
  const row = /^\d+$/.test(String(codigoOuId))
    ? await env.DB.prepare(`SELECT * FROM catalogo_modelos WHERE id = ?`).bind(Number(codigoOuId)).first()
    : await env.DB.prepare(`SELECT * FROM catalogo_modelos WHERE upper(codigo) = upper(?)`).bind(String(codigoOuId).trim()).first();
  if (!row) throw new Erro(404, 'Modelo de decoração não encontrado.');
  const [pricingMap, prodRows] = await Promise.all([
    carregarMapaPricing(env),
    env.DB.prepare(`SELECT codigo, nome, cor, linha_tipo, categoria, tamanho, pricing_codigo, preco_ar_override, preco_gas_override, foto_url, esgotado FROM catalogo_produtos`).all(),
  ]);
  const prodsArr = prodRows.results || [];
  const prodMap = new Map(prodsArr.map((r) => [r.codigo, r]));
  const fotoIdx = construirIndiceFotosEstoque(prodsArr);
  return calcularModelo(row, pricingMap, prodMap, fotoIdx);
}

export async function salvarModelo(env, u, id, b = {}) {
  if (!u?.gestao && !temFuncao(u, 'estoque', 'operacao')) {
    throw new Erro(403, 'Somente a gestão ou estoque pode editar modelos e fotos do catálogo.');
  }
  await bloquearPrecoSemPricing(env, u, b, ['preco_modo', 'preco_tabela', 'personalizacao_valor', 'itens'], 'catalogo_modelos', id);
  await garantirCatalogoPopulado(env);

  if (b.foto_real && String(b.foto_real).length > 2_800_000) {
    throw new Erro(400, 'Foto muito grande (máximo ~2 MB).');
  }

  const itensJson = Array.isArray(b.itens) ? JSON.stringify(b.itens) : null;

  if (id) {
    const atual = await env.DB.prepare(`SELECT * FROM catalogo_modelos WHERE id = ?`).bind(Number(id)).first();
    if (!atual) throw new Erro(404, 'Modelo não encontrado.');
    const nome = b.nome !== undefined ? (limpo(b.nome) || atual.nome) : atual.nome;
    const precoModo = b.preco_modo !== undefined ? (b.preco_modo === 'tabela' ? 'tabela' : 'composicao') : atual.preco_modo;
    const precoTabela = b.preco_tabela !== undefined ? numOuNulo(b.preco_tabela) : atual.preco_tabela;
    if (precoModo === 'tabela' && precoTabela == null) {
      throw new Erro(400, 'Informe o preço de tabela quando o modo for "Preço de tabela".');
    }
    const alturaM = b.altura_m !== undefined ? medidaOuNula(b.altura_m, 'Altura') : atual.altura_m;
    const larguraM = b.largura_m !== undefined ? medidaOuNula(b.largura_m, 'Largura') : atual.largura_m;
    await env.DB.prepare(`
      UPDATE catalogo_modelos
      SET nome=?, categoria=?, tema=?, descricao=?, itens_json=?, personalizacao_valor=?, minutos_montagem=?,
          preco_modo=?, preco_tabela=?, foto_real=?, altura_m=?, largura_m=?, esgotado=?, obs=?, atualizado_em=datetime('now')
      WHERE id=?
    `).bind(
      nome,
      limpo(b.categoria) || atual.categoria,
      limpo(b.tema) || atual.tema,
      b.descricao !== undefined ? limpo(b.descricao) : atual.descricao,
      itensJson ?? atual.itens_json,
      b.personalizacao_valor !== undefined ? round2(num(b.personalizacao_valor)) : atual.personalizacao_valor,
      b.minutos_montagem !== undefined ? Math.max(0, Math.round(num(b.minutos_montagem))) : atual.minutos_montagem,
      precoModo,
      precoTabela,
      b.foto_real !== undefined ? limpo(b.foto_real) : atual.foto_real,
      alturaM,
      larguraM,
      b.esgotado !== undefined ? (b.esgotado ? 1 : 0) : atual.esgotado,
      b.obs !== undefined ? limpo(b.obs) : atual.obs,
      atual.id,
    ).run();
    await registrar(env, u.id, 'catalogo_modelo_editar', atual.codigo, b.foto_real && b.nome === undefined ? 'Foto real atualizada' : `${nome} (${precoModo})`);
    return await detalheModelo(env, u, atual.id);
  }

  const nome = limpo(b.nome);
  if (!nome) throw new Erro(400, 'Informe o nome do modelo / arranjo.');
  const precoModo = b.preco_modo === 'tabela' ? 'tabela' : 'composicao';
  const precoTabela = numOuNulo(b.preco_tabela);
  if (precoModo === 'tabela' && precoTabela == null) {
    throw new Erro(400, 'Informe o preço de tabela quando o modo for "Preço de tabela".');
  }

  const seq = (await env.DB.prepare(`SELECT count(*) n FROM catalogo_modelos`).first('n')) || 0;
  const codigo = limpo(b.codigo)?.toUpperCase() || `DEC-${String(seq + 1).padStart(3, '0')}`;
  const ja = await env.DB.prepare(`SELECT id FROM catalogo_modelos WHERE codigo = ?`).bind(codigo).first();
  if (ja) throw new Erro(409, `Já existe um modelo com código ${codigo}.`);

  const alturaM = b.altura_m !== undefined ? medidaOuNula(b.altura_m, 'Altura') : null;
  const larguraM = b.largura_m !== undefined ? medidaOuNula(b.largura_m, 'Largura') : null;
  const r = await env.DB.prepare(`
    INSERT INTO catalogo_modelos
      (codigo, nome, categoria, tema, descricao, itens_json, personalizacao_valor, minutos_montagem, preco_modo, preco_tabela, foto_real, altura_m, largura_m, esgotado, obs)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    codigo, nome, limpo(b.categoria) || 'arranjo', limpo(b.tema) || 'Aniversário / Geral', limpo(b.descricao),
    itensJson || '[]', round2(num(b.personalizacao_valor || 0)), Math.max(0, Math.round(num(b.minutos_montagem || 15))),
    precoModo, precoTabela, limpo(b.foto_real), alturaM, larguraM, b.esgotado ? 1 : 0, limpo(b.obs),
  ).run();
  await registrar(env, u.id, 'catalogo_modelo_criar', codigo, nome);
  return await detalheModelo(env, u, r.meta.last_row_id);
}

export async function salvarDimensoesModelo(env, u, idOuCodigo, b = {}) {
  exigirCatalogo(u);
  await garantirCatalogoPopulado(env);
  const row = /^\d+$/.test(String(idOuCodigo))
    ? await env.DB.prepare(`SELECT * FROM catalogo_modelos WHERE id = ?`).bind(Number(idOuCodigo)).first()
    : await env.DB.prepare(`SELECT * FROM catalogo_modelos WHERE upper(codigo) = upper(?)`).bind(String(idOuCodigo).trim()).first();
  if (!row) throw new Erro(404, 'Modelo não encontrado.');

  const alturaM = b.altura_m !== undefined ? medidaOuNula(b.altura_m, 'Altura') : row.altura_m;
  const larguraM = b.largura_m !== undefined ? medidaOuNula(b.largura_m, 'Largura') : row.largura_m;

  await env.DB.prepare(`UPDATE catalogo_modelos SET altura_m = ?, largura_m = ?, atualizado_em = datetime('now') WHERE id = ?`)
    .bind(alturaM, larguraM, row.id)
    .run();
  const resumo = formatarDimensoes(alturaM, larguraM) || 'Medidas removidas';
  await registrar(env, u.id, 'catalogo_modelo_dimensoes', row.codigo, `${row.nome} -> ${resumo}`);
  return await detalheModelo(env, u, row.id);
}

export async function alternarEsgotadoModelo(env, u, idOuCodigo, b = {}) {
  exigirEsgotado(u);
  await garantirCatalogoPopulado(env);
  const row = /^\d+$/.test(String(idOuCodigo))
    ? await env.DB.prepare(`SELECT * FROM catalogo_modelos WHERE id = ?`).bind(Number(idOuCodigo)).first()
    : await env.DB.prepare(`SELECT * FROM catalogo_modelos WHERE upper(codigo) = upper(?)`).bind(String(idOuCodigo).trim()).first();
  if (!row) throw new Erro(404, 'Modelo não encontrado.');
  const novoVal = b.esgotado !== undefined ? (b.esgotado ? 1 : 0) : (Number(row.esgotado) === 1 ? 0 : 1);
  await env.DB.prepare(`UPDATE catalogo_modelos SET esgotado = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(novoVal, row.id).run();
  await registrar(env, u.id, 'catalogo_modelo_esgotado', row.codigo, `${row.nome} -> ${novoVal ? 'ESGOTADO' : 'DISPONÍVEL'}`);
  return { ok: true, id: row.id, codigo: row.codigo, esgotado: novoVal === 1 };
}

// ---------- SELEÇÕES / ORÇAMENTO DIGITAL PARA CLIENTE (/vitrine/:token) ----------

export async function criarSelecao(env, u, b = {}, origin = '') {
  exigirCatalogo(u);
  await garantirCatalogoPopulado(env);

  const itensIn = Array.isArray(b.itens) ? b.itens : [];
  if (!itensIn.length) throw new Erro(400, 'Selecione pelo menos 1 item ou modelo do catálogo.');

  const [pricingMap, prodRows, modRows] = await Promise.all([
    carregarMapaPricing(env),
    env.DB.prepare(`SELECT * FROM catalogo_produtos WHERE ativo = 1`).all(),
    env.DB.prepare(`SELECT * FROM catalogo_modelos WHERE ativo = 1`).all(),
  ]);
  const prodMap = new Map((prodRows.results || []).map((r) => [r.codigo, r]));
  const modMap = new Map((modRows.results || []).map((r) => [r.codigo.toUpperCase(), r]));

  const itensResolvidos = [];
  let valorTotal = 0;

  for (const raw of itensIn) {
    const tipo = raw.tipo === 'modelo' ? 'modelo' : raw.tipo === 'pricing' ? 'pricing' : 'produto';
    const cod = String(raw.codigo || '').trim();
    const qtd = Math.max(0.5, num(raw.qtd || 1));
    const modo = raw.modo === 'gas' ? 'gas' : raw.modo === 'vazio' ? 'vazio' : 'ar';

    if (tipo === 'pricing') {
      const pr = pricingMap.get(cod.toUpperCase());
      if (!pr) throw new Erro(400, `Serviço/item ${cod} não encontrado na Central de Pricing.`);
      const unit = modo === 'gas' ? (pr.preco_gas ?? pr.preco_ar ?? pr.preco_vazio ?? 0)
        : modo === 'vazio' ? (pr.preco_vazio ?? pr.preco_ar ?? pr.preco_gas ?? 0)
        : (pr.preco_ar ?? pr.preco_gas ?? pr.preco_vazio ?? 0);
      const sub = round2(unit * qtd);
      valorTotal = round2(valorTotal + sub);
      itensResolvidos.push({
        tipo: 'pricing',
        codigo: pr.codigo,
        nome: raw.nome_custom || pr.nome,
        grupo: pr.grupo,
        tamanho: pr.tamanho || null,
        qtd,
        modo,
        preco_unit: round2(unit),
        preco_vazio: pr.preco_vazio ?? null,
        preco_ar: pr.preco_ar ?? null,
        preco_gas: pr.preco_gas ?? null,
        subtotal: sub,
        gas_litros_un: Number(pr.gas_litros_un || 0),
        foto_url: null,
      });
    } else if (tipo === 'modelo') {
      const mRow = modMap.get(cod.toUpperCase());
      if (!mRow) throw new Erro(400, `Modelo ${cod} não encontrado no catálogo.`);
      if (Number(mRow.esgotado) === 1) throw new Erro(400, `O modelo ${mRow.codigo} está esgotado e não pode ir para o cliente.`);
      const m = calcularModelo(mRow, pricingMap, prodMap);
      const sub = round2(m.preco_venda * qtd);
      valorTotal = round2(valorTotal + sub);
      itensResolvidos.push({
        tipo: 'modelo',
        codigo: m.codigo,
        nome: m.nome,
        qtd,
        modo: m.usa_gas ? 'gas' : 'ar',
        preco_unit: m.preco_venda,
        subtotal: sub,
        foto_url: m.foto_real || m.foto_sku_destaque || null,
        descricao: m.descricao,
        itens_receita: m.itens,
      });
    } else {
      const pRow = prodMap.get(cod);
      if (!pRow) throw new Erro(400, `Produto ${cod} não encontrado no catálogo.`);
      if (Number(pRow.esgotado) === 1) throw new Erro(400, `O produto ${pRow.codigo} (${pRow.nome}) está esgotado e não pode ir para o cliente.`);
      const p = enriquecerProduto(pRow, pricingMap);
      const modoFinal = p.categoria === 'acessorio' ? 'vazio' : modo;
      const unit = modoFinal === 'gas' ? (p.preco_gas ?? p.preco_ar ?? p.preco_vazio ?? 0)
        : modoFinal === 'vazio' ? (p.preco_vazio ?? p.preco_ar ?? 0)
        : (p.preco_ar ?? p.preco_gas ?? p.preco_vazio ?? 0);
      const sub = round2(unit * qtd);
      valorTotal = round2(valorTotal + sub);
      itensResolvidos.push({
        tipo: 'produto',
        categoria: p.categoria,
        codigo: p.codigo,
        nome: p.nome,
        marca: p.marca,
        linha_tipo: p.linha_tipo,
        cor: p.cor,
        tamanho: p.tamanho,
        tempo_sustentacao: p.tempo_sustentacao,
        pricing_codigo: p.pricing_codigo || null,
        qtd,
        modo: modoFinal,
        preco_unit: round2(unit),
        preco_vazio: p.preco_vazio ?? null,
        preco_ar: p.categoria === 'acessorio' ? null : (p.preco_ar ?? null),
        preco_gas: p.categoria === 'acessorio' ? null : (p.preco_gas ?? null),
        subtotal: sub,
        foto_url: p.foto_url,
      });
    }
  }

  const extraPers = round2(Math.max(0, num(b.valor_personalizacao || 0)));
  valorTotal = round2(valorTotal + extraPers);

  if (b.imagem_ia && String(b.imagem_ia).length > 3_500_000) {
    throw new Erro(400, 'Imagem de exemplo excede o tamanho permitido.');
  }

  const token = tokenAleatorio(16);
  const tmpCod = `TMP-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const titulo = limpo(b.titulo) || (itensResolvidos.length === 1 ? itensResolvidos[0].nome : `Seleção Catálogo (${itensResolvidos.length} itens)`);

  const r = await env.DB.prepare(`
    INSERT INTO catalogo_selecoes
      (codigo, token, titulo, cliente_id, cliente_nome, cliente_telefone, itens_json, fonte_numero, texto_personalizacao, cor_personalizacao, imagem_ia, valor_total, obs, criado_por)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    tmpCod, token, titulo, b.cliente_id ? Number(b.cliente_id) : null, limpo(b.cliente_nome), limpo(b.cliente_telefone),
    JSON.stringify(itensResolvidos), b.fonte_numero ? Number(b.fonte_numero) : null,
    limpo(b.texto_personalizacao), limpo(b.cor_personalizacao), limpo(b.imagem_ia),
    valorTotal, limpo(b.obs), u.id,
  ).run();

  const id = r.meta.last_row_id;
  const codigo = `ORC-${String(id).padStart(5, '0')}`;
  await env.DB.prepare(`UPDATE catalogo_selecoes SET codigo = ? WHERE id = ?`).bind(codigo, id).run();
  await registrar(env, u.id, 'catalogo_selecao_criar', codigo, `${titulo} · ${fmtBRL(valorTotal)}`);

  return {
    id,
    codigo,
    token,
    titulo,
    valor_total: valorTotal,
    url: `${origin}/vitrine/${token}`,
    itens: itensResolvidos,
  };
}

export async function atualizarSelecao(env, u, id, b = {}, origin = '') {
  exigirCatalogo(u);
  await garantirCatalogoPopulado(env);
  const sel = await env.DB.prepare(`SELECT * FROM catalogo_selecoes WHERE id = ?`).bind(Number(id)).first();
  if (!sel) throw new Erro(404, 'Orçamento não encontrado.');
  const jaEf = await env.DB.prepare(`
    SELECT o.numero FROM os_producao op JOIN ordens_servico o ON o.id = op.os_id
    WHERE upper(op.selecao_codigo) = upper(?) AND o.status != 'cancelada' LIMIT 1
  `).bind(sel.codigo).first();
  if (jaEf) throw new Erro(409, `O orçamento ${sel.codigo} já foi efetivado na ${jaEf.numero} e não pode mais ser editado.`);

  const itensIn = Array.isArray(b.itens) ? b.itens : [];
  if (!itensIn.length) throw new Erro(400, 'Selecione pelo menos 1 item ou serviço para o orçamento.');

  const [pricingMap, prodRows, modRows] = await Promise.all([
    carregarMapaPricing(env),
    env.DB.prepare(`SELECT * FROM catalogo_produtos WHERE ativo = 1`).all(),
    env.DB.prepare(`SELECT * FROM catalogo_modelos WHERE ativo = 1`).all(),
  ]);
  const prodMap = new Map((prodRows.results || []).map((r) => [r.codigo, r]));
  const modMap = new Map((modRows.results || []).map((r) => [r.codigo.toUpperCase(), r]));

  const itensResolvidos = [];
  let valorTotal = 0;
  for (const raw of itensIn) {
    const tipo = raw.tipo === 'modelo' ? 'modelo' : raw.tipo === 'pricing' ? 'pricing' : 'produto';
    const cod = String(raw.codigo || '').trim();
    const qtd = Math.max(0.5, num(raw.qtd || 1));
    const modo = raw.modo === 'gas' ? 'gas' : raw.modo === 'vazio' ? 'vazio' : 'ar';

    if (tipo === 'pricing') {
      const pr = pricingMap.get(cod.toUpperCase());
      if (!pr) throw new Erro(400, `Serviço/item ${cod} não encontrado na Central de Pricing.`);
      const unit = modo === 'gas' ? (pr.preco_gas ?? pr.preco_ar ?? pr.preco_vazio ?? 0)
        : modo === 'vazio' ? (pr.preco_vazio ?? pr.preco_ar ?? pr.preco_gas ?? 0)
        : (pr.preco_ar ?? pr.preco_gas ?? pr.preco_vazio ?? 0);
      const sub = round2(unit * qtd);
      valorTotal = round2(valorTotal + sub);
      itensResolvidos.push({ tipo: 'pricing', codigo: pr.codigo, nome: raw.nome_custom || pr.nome, grupo: pr.grupo, tamanho: pr.tamanho || null, qtd, modo, preco_unit: round2(unit), preco_vazio: pr.preco_vazio ?? null, preco_ar: pr.preco_ar ?? null, preco_gas: pr.preco_gas ?? null, subtotal: sub, gas_litros_un: Number(pr.gas_litros_un || 0), foto_url: null });
    } else if (tipo === 'modelo') {
      const mRow = modMap.get(cod.toUpperCase());
      if (!mRow) throw new Erro(400, `Modelo ${cod} não encontrado no catálogo.`);
      if (Number(mRow.esgotado) === 1) throw new Erro(400, `O modelo ${mRow.codigo} está esgotado.`);
      const m = calcularModelo(mRow, pricingMap, prodMap);
      const sub = round2(m.preco_venda * qtd);
      valorTotal = round2(valorTotal + sub);
      itensResolvidos.push({ tipo: 'modelo', codigo: m.codigo, nome: m.nome, qtd, modo: m.usa_gas ? 'gas' : 'ar', preco_unit: m.preco_venda, subtotal: sub, foto_url: m.foto_real || m.foto_sku_destaque || null, descricao: m.descricao, itens_receita: m.itens });
    } else {
      const pRow = prodMap.get(cod);
      if (!pRow) throw new Erro(400, `Produto ${cod} não encontrado no catálogo.`);
      if (Number(pRow.esgotado) === 1) throw new Erro(400, `O produto ${pRow.codigo} (${pRow.nome}) está esgotado.`);
      const p = enriquecerProduto(pRow, pricingMap);
      const modoFinal = p.categoria === 'acessorio' ? 'vazio' : modo;
      const unit = modoFinal === 'gas' ? (p.preco_gas ?? p.preco_ar ?? p.preco_vazio ?? 0)
        : modoFinal === 'vazio' ? (p.preco_vazio ?? p.preco_ar ?? 0)
        : (p.preco_ar ?? p.preco_gas ?? p.preco_vazio ?? 0);
      const sub = round2(unit * qtd);
      valorTotal = round2(valorTotal + sub);
      itensResolvidos.push({ tipo: 'produto', categoria: p.categoria, codigo: p.codigo, nome: p.nome, marca: p.marca, linha_tipo: p.linha_tipo, cor: p.cor, tamanho: p.tamanho, tempo_sustentacao: p.tempo_sustentacao, pricing_codigo: p.pricing_codigo || null, qtd, modo: modoFinal, preco_unit: round2(unit), preco_vazio: p.preco_vazio ?? null, preco_ar: p.categoria === 'acessorio' ? null : (p.preco_ar ?? null), preco_gas: p.categoria === 'acessorio' ? null : (p.preco_gas ?? null), subtotal: sub, foto_url: p.foto_url });
    }
  }
  const extraPers = round2(Math.max(0, num(b.valor_personalizacao || 0)));
  valorTotal = round2(valorTotal + extraPers);
  if (b.imagem_ia && String(b.imagem_ia).length > 3_500_000) throw new Erro(400, 'Imagem excede o tamanho permitido.');

  const titulo = limpo(b.titulo) || sel.titulo;
  const imgFinal = b.imagem_ia !== undefined ? limpo(b.imagem_ia) : sel.imagem_ia;
  await env.DB.prepare(`
    UPDATE catalogo_selecoes
    SET titulo=?, cliente_id=?, cliente_nome=?, cliente_telefone=?, itens_json=?, fonte_numero=?,
        texto_personalizacao=?, cor_personalizacao=?, imagem_ia=?, valor_total=?, obs=?
    WHERE id=?
  `).bind(
    titulo, b.cliente_id ? Number(b.cliente_id) : sel.cliente_id,
    limpo(b.cliente_nome), limpo(b.cliente_telefone),
    JSON.stringify(itensResolvidos), b.fonte_numero ? Number(b.fonte_numero) : null,
    limpo(b.texto_personalizacao), limpo(b.cor_personalizacao), imgFinal,
    valorTotal, limpo(b.obs), sel.id,
  ).run();

  await registrar(env, u.id, 'catalogo_selecao_editar', sel.codigo, `${titulo} · ${fmtBRL(valorTotal)}`);
  return { id: sel.id, codigo: sel.codigo, token: sel.token, titulo, valor_total: valorTotal, url: `${origin}/vitrine/${sel.token}`, itens: itensResolvidos };
}

export async function listarSelecoes(env, u, q = null) {
  exigirCatalogo(u);
  await garantirCatalogoPopulado(env);
  const busca = String(q?.get('q') || '').trim().toLowerCase();
  const rows = (await env.DB.prepare(`
    SELECT s.id, s.codigo, s.token, s.titulo, s.cliente_id, s.cliente_nome, s.cliente_telefone,
      s.itens_json, s.fonte_numero, s.texto_personalizacao, s.cor_personalizacao, s.valor_total, s.obs, s.criado_em,
      CASE WHEN s.imagem_ia IS NOT NULL AND s.imagem_ia != '' THEN 1 ELSE 0 END tem_imagem_ia,
      CASE WHEN s.imagem_ia IS NOT NULL AND s.imagem_ia != '' THEN s.imagem_ia ELSE NULL END imagem_preview,
      (SELECT op.id FROM os_producao op JOIN ordens_servico o ON o.id = op.os_id WHERE op.selecao_codigo = s.codigo AND o.status != 'cancelada' ORDER BY op.id DESC LIMIT 1) producao_id,
      (SELECT o.numero FROM os_producao op JOIN ordens_servico o ON o.id = op.os_id WHERE op.selecao_codigo = s.codigo AND o.status != 'cancelada' ORDER BY op.id DESC LIMIT 1) os_numero
    FROM catalogo_selecoes s
    ORDER BY s.id DESC LIMIT 100
  `).all()).results || [];

  let itens = rows.map((r) => {
    const its = parseJson(r.itens_json, []);
    const thumb = r.imagem_preview || its.find((x) => x.foto_url)?.foto_url || null;
    return {
      ...r,
      itens: its,
      imagem_preview: thumb,
      efetivado: Boolean(r.os_numero || r.producao_id),
    };
  });
  if (busca) {
    itens = itens.filter((x) => `${x.codigo} ${x.titulo} ${x.cliente_nome || ''} ${x.os_numero || ''}`.toLowerCase().includes(busca));
  }
  return { itens };
}

export async function buscarCatalogoParaOS(env, u, q = null) {
  exigirCatalogo(u);
  await garantirCatalogoPopulado(env);
  const termo = String(q?.get('q') || '').trim().toLowerCase();
  const [selRows, modRows] = await Promise.all([
    env.DB.prepare(`SELECT codigo, titulo, cliente_nome, valor_total, fonte_numero, texto_personalizacao, CASE WHEN imagem_ia IS NOT NULL AND imagem_ia != '' THEN imagem_ia ELSE NULL END imagem_ia, itens_json FROM catalogo_selecoes ORDER BY id DESC LIMIT 30`).all(),
    env.DB.prepare(`SELECT codigo, nome, categoria, tema, foto_real FROM catalogo_modelos WHERE ativo = 1 ORDER BY id ASC`).all(),
  ]);
  const out = [];
  for (const s of (selRows.results || [])) {
    const hay = `${s.codigo} ${s.titulo} ${s.cliente_nome || ''} ${s.texto_personalizacao || ''}`.toLowerCase();
    if (!termo || hay.includes(termo)) {
      const its = parseJson(s.itens_json, []);
      out.push({
        tipo_ref: 'selecao',
        codigo: s.codigo,
        titulo: s.titulo,
        subtitulo: `${s.cliente_nome ? s.cliente_nome + ' · ' : ''}${its.length} item(ns) · ${fmtBRL(s.valor_total)}`,
        foto: s.imagem_ia || its.find((x) => x.foto_url)?.foto_url || null,
      });
    }
  }
  for (const m of (modRows.results || [])) {
    const hay = `${m.codigo} ${m.nome} ${m.tema || ''} ${m.categoria || ''}`.toLowerCase();
    if (!termo || hay.includes(termo)) {
      out.push({
        tipo_ref: 'modelo',
        codigo: m.codigo,
        titulo: m.nome,
        subtitulo: `${CATEGORIAS_MODELO[m.categoria] || m.categoria} · ${m.tema || 'Geral'}`,
        foto: m.foto_real || null,
      });
    }
    if (out.length >= 25) break;
  }
  return { itens: out.slice(0, 25) };
}

export async function obterReferenciaDecoracao(env, u, codigoRaw) {
  exigirCatalogo(u);
  await garantirCatalogoPopulado(env);
  const cod = String(codigoRaw || '').trim().toUpperCase();
  if (!cod) throw new Erro(400, 'Informe o código da decoração (DEC-XXX) ou seleção (ORC-XXXXX).');

  // 1) Seleção ORC-XXXXX
  if (cod.startsWith('ORC-')) {
    const sel = await env.DB.prepare(`SELECT * FROM catalogo_selecoes WHERE upper(codigo) = ?`).bind(cod).first();
    if (!sel) throw new Erro(404, `Seleção ${cod} não encontrada.`);
    const fonte = sel.fonte_numero
      ? await env.DB.prepare(`SELECT numero, nome, estilo FROM catalogo_fontes WHERE numero = ?`).bind(sel.fonte_numero).first()
      : null;
    const itensSel = parseJson(sel.itens_json, []);
    const itensSep = [];
    let fotoRef = sel.imagem_ia || null;
    for (const it of itensSel) {
      if (!fotoRef && it.foto_url) fotoRef = it.foto_url;
      if (it.tipo === 'modelo' && Array.isArray(it.itens_receita)) {
        for (const sub of it.itens_receita) {
          itensSep.push({
            qtd: round2((sub.qtd || 1) * (it.qtd || 1)),
            item: sub.item,
            codigo_sku: sub.codigo_sku || null,
            modo: sub.modo || 'ar',
            foto_url: sub.sku_foto || null,
          });
        }
      } else {
        itensSep.push({
          qtd: it.qtd || 1,
          item: `${it.nome}${it.tamanho ? ' ' + it.tamanho : ''}${it.cor ? ' · ' + it.cor : ''}`,
          codigo_sku: it.codigo || null,
          modo: it.modo || 'ar',
          foto_url: it.foto_url || null,
        });
      }
    }
    return {
      tipo_ref: 'selecao',
      codigo: sel.codigo,
      titulo: sel.titulo,
      foto_referencia: fotoRef,
      itens_separacao: itensSep,
      precisa_personalizacao: Boolean(sel.texto_personalizacao || sel.fonte_numero),
      fonte_numero: sel.fonte_numero || null,
      fonte_nome: fonte?.nome || null,
      texto_personalizacao: sel.texto_personalizacao || null,
      cor_personalizacao: sel.cor_personalizacao || null,
      instrucoes_montagem: sel.obs || null,
      valor_estimado: round2(sel.valor_total || 0),
    };
  }

  // 2) Modelo DEC-XXX
  if (cod.startsWith('DEC-')) {
    const m = await detalheModelo(env, u, cod);
    return {
      tipo_ref: 'modelo',
      codigo: m.codigo,
      titulo: m.nome,
      foto_referencia: m.foto_real || m.foto_sku_destaque || null,
      itens_separacao: m.itens.map((i) => ({
        qtd: i.qtd,
        item: i.item,
        codigo_sku: i.codigo_sku,
        modo: i.modo,
        foto_url: i.sku_foto || null,
      })),
      precisa_personalizacao: m.precisa_personalizacao,
      fonte_numero: null,
      fonte_nome: null,
      texto_personalizacao: null,
      cor_personalizacao: null,
      instrucoes_montagem: m.descricao || null,
      valor_estimado: m.preco_venda,
    };
  }

  // 3) SKU direto do catálogo (ex.: 925086)
  const pRow = await env.DB.prepare(`SELECT * FROM catalogo_produtos WHERE upper(codigo) = ?`).bind(cod).first();
  if (pRow) {
    const pm = await carregarMapaPricing(env);
    const p = enriquecerProduto(pRow, pm);
    return {
      tipo_ref: 'produto',
      codigo: p.codigo,
      titulo: `${p.nome}${p.tamanho ? ' ' + p.tamanho : ''}`,
      foto_referencia: p.foto_url,
      itens_separacao: [{ qtd: 1, item: p.nome, codigo_sku: p.codigo, modo: p.preco_gas != null ? 'gas' : 'ar', foto_url: p.foto_url }],
      precisa_personalizacao: false,
      fonte_numero: null,
      fonte_nome: null,
      texto_personalizacao: null,
      cor_personalizacao: null,
      instrucoes_montagem: p.tempo_sustentacao ? `Sustentação: ${p.tempo_sustentacao}` : null,
      valor_estimado: p.preco_gas ?? p.preco_ar ?? 0,
    };
  }

  throw new Erro(404, `Código ${cod} não encontrado no catálogo (use DEC-XXX, ORC-XXXXX ou código do produto).`);
}

export async function paginaVitrinePublica(env, token) {
  await garantirCatalogoPopulado(env);
  const sel = await env.DB.prepare(`SELECT * FROM catalogo_selecoes WHERE token = ?`).bind(token).first();
  if (!sel) return null;

  // Filtra em tempo real para jamais exibir um produto que tenha ficado esgotado após o link ser gerado
  const esgRows = (await env.DB.prepare(`SELECT codigo FROM catalogo_produtos WHERE esgotado = 1`).all()).results || [];
  const esgModRows = (await env.DB.prepare(`SELECT codigo FROM catalogo_modelos WHERE esgotado = 1`).all()).results || [];
  const esgSet = new Set([...esgRows.map((x) => x.codigo), ...esgModRows.map((x) => x.codigo)]);

  const itens = parseJson(sel.itens_json, []).filter((x) => !esgSet.has(x.codigo));
  const [fonte, paramWa] = await Promise.all([
    sel.fonte_numero
      ? env.DB.prepare(`SELECT * FROM catalogo_fontes WHERE numero = ?`).bind(sel.fonte_numero).first()
      : Promise.resolve(null),
    env.DB.prepare(`SELECT valor FROM parametros WHERE chave = 'empresa_whatsapp'`).first().catch(() => null),
  ]);
  const waLoja = String(paramWa?.valor || '').replace(/\D/g, '');
  const webFont = fonte ? (WEB_FONTS_MAP[Number(fonte.numero)] || "'Great Vibes', cursive") : "'Great Vibes', cursive";

  const cardsHtml = itens.map((it) => {
    const modoLbl = it.tipo === 'pricing'
      ? 'Serviço / Montagem'
      : it.categoria === 'acessorio'
        ? 'Unitário / Pacote'
        : it.modo === 'gas' ? 'Cheio c/ Gás Hélio' : it.modo === 'vazio' ? 'Vazio / Pacote' : 'Cheio c/ Ar';
    const imgHtml = it.foto_url
      ? `<img class="prod-img" src="${esc(it.foto_url)}" alt="${esc(it.nome)}">`
      : `<div class="prod-img vazio">${it.tipo === 'pricing' ? '🎀 Serviço / Montagem Play Balão' : '🎈 Modelo sob medida'}</div>`;
    return `<div class="card">
      ${imgHtml}
      <div class="info">
        <div class="cod">${esc(it.codigo)} · ${esc(modoLbl)}</div>
        <h3>${esc(it.nome)}</h3>
        ${it.marca ? `<div class="meta">${esc(it.marca)}${it.linha_tipo ? ' · ' + esc(it.linha_tipo) : ''}${it.tamanho ? ' · ' + esc(it.tamanho) : ''}${it.cor ? ' · ' + esc(it.cor) : ''}</div>` : ''}
        ${it.tempo_sustentacao ? `<div class="sust">⏱ Sustentação: ${esc(it.tempo_sustentacao)}</div>` : ''}
        <div class="preco">${esc(it.qtd)}× ${fmtBRL(it.preco_unit)} = <b>${fmtBRL(it.subtotal)}</b></div>
      </div>
    </div>`;
  }).join('');

  const iaHtml = sel.imagem_ia
    ? `<section class="ia-box"><h2>Prévia visual do arranjo (com itens reais Play Balão)</h2><img src="${esc(sel.imagem_ia)}" alt="Prévia do arranjo"></section>`
    : '';

  const persHtml = (sel.texto_personalizacao || fonte)
    ? `<section class="pers-box">
        <h2>✍ Personalização em Vinil</h2>
        ${sel.texto_personalizacao ? `<div class="pers-prev" style="font-family:${webFont}">"${esc(sel.texto_personalizacao)}"</div>` : ''}
        <div class="meta" style="margin-top:6px">
          ${fonte ? `<b>Fonte:</b> #${esc(fonte.numero)} — ${esc(fonte.nome)} (${esc(fonte.estilo)})` : ''}
          ${sel.cor_personalizacao ? ` · <b>Cor do vinil:</b> ${esc(sel.cor_personalizacao)}` : ''}
        </div>
      </section>`
    : '';

  const msgAprov = encodeURIComponent(`Olá Play Balão! 🎈 Aprovo o orçamento ${sel.codigo} (${sel.titulo}) no valor estimado de ${fmtBRL(sel.valor_total)}. Podemos fechar o pedido!`);
  const linkWaAprov = waLoja ? `https://wa.me/${waLoja.startsWith('55') ? waLoja : '55' + waLoja}?text=${msgAprov}` : `https://wa.me/?text=${msgAprov}`;

  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(sel.titulo)} — Play Balão</title><link rel="icon" href="/logo.png">
  <link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Alex+Brush&family=Allura&family=Amatic+SC:wght@700&family=Anton&family=Bangers&family=Bebas+Neue&family=Caveat:wght@700&family=Cookie&family=Courgette&family=Dancing+Script:wght@700&family=Fredoka:wght@600&family=Great+Vibes&family=Kaushan+Script&family=Lobster&family=Lobster+Two:wght@700&family=Luckiest+Guy&family=Oswald:wght@700&family=Pacifico&family=Parisienne&family=Patrick+Hand&family=Permanent+Marker&family=Sacramento&family=Satisfy&family=Tangerine:wght@700&family=Yellowtail&display=swap" rel="stylesheet">
  <style>
    *{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f7fb;color:#14212b}
    main{max-width:820px;margin:0 auto;padding:18px}
    header{display:flex;gap:14px;align-items:center;background:#0B3D52;color:#fff;padding:16px 18px;border-radius:16px;margin-bottom:16px}
    header img{height:54px;background:#fff;border-radius:10px;padding:4px}
    h1{margin:0;font-size:20px}.sub{opacity:.88;font-size:13px;margin-top:3px}
    .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:12px}
    .card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;display:flex;flex-direction:column}
    .prod-img{width:100%;height:200px;object-fit:contain;background:#fff;border-bottom:1px solid #f1f5f9;padding:8px}
    .prod-img.vazio{display:flex;align-items:center;justify-content:center;color:#0B3D52;font-weight:700;font-size:13.5px;background:#f8fafc;padding:14px;text-align:center}
    .info{padding:12px;display:flex;flex-direction:column;gap:5px}
    .cod{font-size:11px;font-weight:700;color:#0B3D52;text-transform:uppercase;letter-spacing:.3px}
    .info h3{margin:0;font-size:15px;line-height:1.3}
    .meta{font-size:12px;color:#64748b}.sust{font-size:12px;color:#0369a1;font-weight:600}
    .preco{margin-top:4px;font-size:14px;color:#0f172a}
    .ia-box,.pers-box,.total-box,.brief-box{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:16px;margin-top:14px}
    .brief-box{background:#fffdf7;border-color:#fde68a;color:#92400e;font-size:14px;margin-top:0;margin-bottom:14px}
    .pers-prev{font-size:38px;line-height:1.25;color:#0B3D52;text-align:center;padding:14px 10px;background:#fafbfd;border:1px dashed #cbd5e1;border-radius:12px;margin-top:8px}
    .ia-box img{width:100%;max-height:520px;object-fit:contain;border-radius:12px;margin-top:8px}
    h2{margin:0 0 8px;font-size:16px;color:#0B3D52}
    .total-box{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;border:2px solid #0B3D52}
    .total-box .val{font-size:24px;font-weight:800;color:#0B3D52}
    .btn-wa{display:inline-flex;align-items:center;gap:8px;background:#16a34a;color:#fff;text-decoration:none;font-weight:800;padding:12px 20px;border-radius:12px;font-size:15px}
    .btn-wa:hover{background:#15803d}
    footer{text-align:center;color:#64748b;font-size:12px;margin-top:18px}
  </style></head><body><main>
  <header><img src="/logo.png" alt="Play Balão"><div>
    <h1>${esc(sel.titulo)}</h1>
    <div class="sub">Play Balão · Orçamento ${esc(sel.codigo)}${sel.cliente_nome ? ` · ${esc(sel.cliente_nome)}` : ''}</div>
  </div></header>
  ${sel.obs ? `<div class="brief-box"><b>Detalhes do seu momento:</b> ${esc(sel.obs)}</div>` : ''}
  ${iaHtml}
  <div class="grid">${cardsHtml || '<p>Nenhum item disponível nesta seleção no momento.</p>'}</div>
  ${persHtml}
  <div class="total-box">
    <div><b>Valor total estimado</b><div class="meta">Informe o código <b>${esc(sel.codigo)}</b> no atendimento</div></div>
    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      <div class="val">${fmtBRL(sel.valor_total)}</div>
      <a class="btn-wa" href="${linkWaAprov}" target="_blank" rel="noopener">💬 Aprovar no WhatsApp</a>
    </div>
  </div>
  <footer>Play Balão — Gás Hélio &amp; Balões · Curitiba/PR</footer>
  </main></body></html>`;
}

// =====================================================================
// ETAPA 3 — OS UNIFICADA (GÁS + BALÃO CHEIO) & FILAS POR SETOR
// =====================================================================

export async function abrirOSUnificada(env, u, b = {}, ctx = {}) {
  if (!u?.gestao && ['motorista', 'entrega'].includes(u?.funcao)) {
    throw new Erro(403, 'Motorista não abre nova OS; apenas executa as entregas e coletas enviadas pela Produção.');
  }
  const podeAbrirComercial = Boolean(u?.gestao || pode(u, 'producao') || pode(u, 'operacoes') || pode(u, 'logistica') || pode(u, 'catalogo') || pode(u, 'cotacoes'));
  if (!podeAbrirComercial) {
    throw new Erro(403, 'Sem permissão para abrir OS na esteira.');
  }
  await garantirCatalogoPopulado(env);

  const temGas = Boolean(b.tem_gas);
  const temDecoracao = Boolean(b.tem_decoracao);
  if (!temGas && !temDecoracao) {
    throw new Erro(400, 'Marque pelo menos uma opção: Gás / Cilindro ou Balão Cheio / Decoração.');
  }

  const clienteId = b.cliente_id ? Number(b.cliente_id) : null;
  if (!clienteId) throw new Erro(400, 'Selecione o cliente.');
  const pedidoGestor = limpo(b.pedido_gestor);
  if (!pedidoGestor) throw new Erro(400, 'Informe o nº do pedido no Gestor.');

  // Checklist obrigatório na passagem Vendedor -> Álvaro (evita pedido incompleto travando o estoque)
  const exigirChecklist = Boolean(b.checklist_vendedor || (!u?.gestao && ['vendas', 'comercial'].includes(u?.funcao)));
  if (exigirChecklist) {
    const dtChk = limpo(b.data_entrega_prevista) || limpo(b.data_programada);
    const hrChk = limpo(b.hora_entrega_prevista) || limpo(b.hora_programada);
    if (!dtChk || !hrChk) {
      throw new Erro(400, 'Checklist do vendedor: informe a data e o horário previstos para entrega ou retirada antes de enviar ao Álvaro.');
    }
    if (temGas && !b.cilindro_entrega && !b.cilindro_entrega_codigo && !b.cilindro_entrega_id && !limpo(b.capacidade_solicitada) && !(Array.isArray(b.cilindros_codigos) && b.cilindros_codigos.length)) {
      throw new Erro(400, 'Checklist do vendedor: informe o tamanho do cilindro (ex.: G, PC, PP, Q, R, T) para o Álvaro separar.');
    }
  }

  // Trava anti-duplicidade: 1 pedido do Gestor = 1 única OS ativa (nunca duplica por clique duplo ou reenvio)
  const osDupPed = await env.DB.prepare(`
    SELECT id, numero FROM ordens_servico
    WHERE cliente_id = ? AND upper(COALESCE(pedido_gestor,'')) = upper(?) AND status NOT IN ('concluida','cancelada') LIMIT 1
  `).bind(clienteId, pedidoGestor).first();
  if (osDupPed) {
    throw new Erro(409, `O pedido do Gestor "${pedidoGestor}" já gerou a ${osDupPed.numero} (em andamento). Acompanhe a OS existente em vez de duplicar.`);
  }
  const decCodCheck = limpo(b.decoracao_codigo);
  if (decCodCheck && decCodCheck.toUpperCase().startsWith('ORC-')) {
    const osDupOrc = await env.DB.prepare(`
      SELECT o.numero FROM os_producao op JOIN ordens_servico o ON o.id = op.os_id
      WHERE upper(op.selecao_codigo) = upper(?) AND o.status != 'cancelada' LIMIT 1
    `).bind(decCodCheck).first();
    if (osDupOrc) {
      throw new Erro(409, `O orçamento ${decCodCheck.toUpperCase()} já foi efetivado na ${osDupOrc.numero}.`);
    }
  }

  const modalidade = ['entrega_play', 'retirada_loja', 'uber_app'].includes(b.modalidade_expedicao || b.modalidade)
    ? (b.modalidade_expedicao || b.modalidade)
    : (b.canal === 'rota' ? 'entrega_play' : 'retirada_loja');
  const canal = modalidade === 'retirada_loja' ? 'balcao' : 'rota';
  const tipoGas = ['entrega', 'troca', 'retirada'].includes(b.tipo) ? b.tipo : 'entrega';
  const escopo = temGas && temDecoracao ? 'mista' : (temDecoracao ? 'decoracao' : 'gas');
  const dataEntrega = limpo(b.data_entrega_prevista) || limpo(b.data_programada) || null;
  const horaEntrega = limpo(b.hora_entrega_prevista) || limpo(b.hora_programada) || null;
  const levaVazios = b.leva_baloes_vazios ? 1 : 0;
  const descVazios = limpo(b.descricao_vazios);
  const prepararNaProducao = Boolean(b.preparar_na_producao);
  const cliInfo = await env.DB.prepare(`SELECT endereco, bairro, cidade, regiao FROM clientes WHERE id = ?`).bind(clienteId).first();
  const taxaEntrega = b.taxa_entrega != null && b.taxa_entrega !== ''
    ? round2(num(b.taxa_entrega))
    : Ops.calcularTaxaEntregaPlay({
        escopo,
        tipo: tipoGas,
        cidade: cliInfo?.cidade || 'Curitiba',
        bairro: cliInfo?.bairro || '',
        modalidade,
        apenasVazios: Boolean(levaVazios && !temDecoracao && !temGas),
      }).valor;

  // Resolve referência de decoração (DEC-XXX / ORC-XXXXX / SKU ou livre)
  let refDec = null;
  const decCodigo = limpo(b.decoracao_codigo || b.selecao_codigo)?.toUpperCase() || null;
  if (temDecoracao && decCodigo) {
    try { refDec = await obterReferenciaDecoracao(env, u, decCodigo); } catch {}
  }

  const tituloDec = limpo(b.decoracao_titulo) || refDec?.titulo || (decCodigo ? `Decoração ${decCodigo}` : 'Balão Cheio / Decoração');
  const fotoRef = limpo(b.foto_referencia) || refDec?.foto_referencia || null;
  const itensSep = Array.isArray(b.itens_separacao) && b.itens_separacao.length
    ? b.itens_separacao
    : (refDec?.itens_separacao || []);
  const fonteNumero = b.fonte_numero ? Number(b.fonte_numero) : (refDec?.fonte_numero || null);
  let fonteNome = limpo(b.fonte_nome) || refDec?.fonte_nome || null;
  if (fonteNumero && !fonteNome) {
    const fRow = await env.DB.prepare(`SELECT nome FROM catalogo_fontes WHERE numero = ?`).bind(fonteNumero).first();
    if (fRow) fonteNome = fRow.nome;
  }
  const textoPers = limpo(b.texto_personalizacao) ?? refDec?.texto_personalizacao ?? null;
  const corPers = limpo(b.cor_personalizacao) ?? refDec?.cor_personalizacao ?? null;
  const precisaPers = b.precisa_personalizacao !== undefined
    ? Boolean(b.precisa_personalizacao)
    : Boolean(textoPers || fonteNumero || refDec?.precisa_personalizacao);
  if (exigirChecklist && temDecoracao && precisaPers && !textoPers) {
    throw new Erro(400, 'Checklist do vendedor: informe o texto da personalização (e fonte/cor do vinil) para o Matheus.');
  }
  const instrucoes = limpo(b.instrucoes_montagem) || refDec?.instrucoes_montagem || limpo(b.obs) || null;

  let osId = null;
  let osNumero = null;
  let paradaId = null;
  let gasResultado = null;

  if (temGas) {
    if (canal === 'rota' || prepararNaProducao) {
      const pRes = await Ops.criarParada(env, u, {
        tipo: tipoGas,
        escopo,
        modalidade,
        taxa_entrega: taxaEntrega,
        aguardar_producao: Boolean(temDecoracao || prepararNaProducao),
        cliente_id: clienteId,
        pedido_gestor: pedidoGestor,
        data_programada: dataEntrega,
        hora_programada: horaEntrega,
        motorista_id: b.motorista_id || null,
        capacidade_solicitada: b.capacidade_solicitada || null,
        cilindro_entrega: b.cilindro_entrega || b.cilindro_entrega_codigo || b.cilindro_entrega_id || null,
        cilindro_recolha: b.cilindro_recolha || b.cilindro_recolha_codigo || b.cilindro_recolha_id || null,
        contrato_id: b.contrato_id || null,
        obs: limpo(b.obs),
      });
      gasResultado = pRes;
      const primParada = Array.isArray(pRes?.paradas) ? pRes.paradas[0] : pRes;
      paradaId = primParada?.id || null;
      osId = primParada?.os_id || pRes?.os_id || null;
      osNumero = primParada?.os_numero || pRes?.os_numero || null;
    } else {
      const cods = Array.isArray(b.cilindros_codigos) ? b.cilindros_codigos.filter(Boolean) : [];
      if (cods.length) {
        // Correção 29/12/2026: a chamada usava campos que registrarOperacaoLote não lê (tipo/cilindros) e
        // devolvia sempre 400 "Modo de operação inválido." no balcão com cilindro escolhido.
        const lRes = await Ops.registrarOperacaoLote(env, u, {
          modo: tipoGas,
          cliente_id: clienteId,
          pedido_gestor: pedidoGestor,
          saidas: tipoGas === 'retirada' ? [] : cods.map((codigo) => ({ codigo })),
          entradas: Array.isArray(b.entradas) ? b.entradas : (tipoGas === 'retirada' ? cods.map((codigo) => ({ codigo })) : []),
          contrato_id: b.contrato_id || null,
          obs: limpo(b.obs),
          idempotency_key: b.idempotency_key || null,
        }, ctx);
        gasResultado = lRes;
        osId = lRes?.os?.id || lRes?.os_id || null;
        osNumero = lRes?.os?.numero || lRes?.os_numero || null;
      } else {
        const osCriada = await OS.criarOS(env, {
          tipo: tipoGas,
          canal: 'balcao',
          status: 'aberta',
          cliente_id: clienteId,
          pedido_gestor: pedidoGestor,
          aberta_por: u.id,
          obs: limpo(b.obs),
        });
        osId = osCriada.id;
        osNumero = osCriada.numero;
      }
    }
  } else {
    // Somente Balão Cheio / Decoração (entra em produção; ao concluir vai automaticamente p/ Expedição!)
    const osCriada = await OS.criarOS(env, {
      tipo: 'entrega',
      canal,
      status: 'aberta',
      cliente_id: clienteId,
      pedido_gestor: pedidoGestor,
      aberta_por: u.id,
      obs: limpo(b.obs) || tituloDec,
    });
    osId = osCriada.id;
    osNumero = osCriada.numero;
    const pr = await env.DB.prepare(`
      INSERT INTO rotas_paradas
        (tipo, status, data_programada, hora_programada, regiao, municipio, bairro, endereco, cliente_id, motorista_id, os_id, pedido_gestor, modalidade, taxa_entrega, obs, criado_por)
      VALUES ('entrega', 'aguardando_producao', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      dataEntrega, horaEntrega, cliInfo?.regiao || null, cliInfo?.cidade || 'Curitiba', cliInfo?.bairro || null, cliInfo?.endereco || null,
      clienteId, b.motorista_id ? Number(b.motorista_id) : null, osId, pedidoGestor, modalidade, taxaEntrega,
      `Balão Cheio: ${tituloDec}${decCodigo ? ` (${decCodigo})` : ''}${levaVazios ? ' + pacotes vazios' : ''}`, u.id,
    ).run();
    paradaId = pr.meta.last_row_id;
    await env.DB.prepare(`UPDATE ordens_servico SET parada_id = ? WHERE id = ?`).bind(paradaId, osId).run();
  }

  // Garante atualização dos campos unificados na OS
  if (osId) {
    await env.DB.prepare(`
      UPDATE ordens_servico
      SET escopo = ?, decoracao_codigo = ?, decoracao_resumo = ?, leva_baloes_vazios = ?,
          modalidade_expedicao = ?, taxa_entrega = ?,
          data_entrega_prevista = COALESCE(?, data_entrega_prevista),
          hora_entrega_prevista = COALESCE(?, hora_entrega_prevista)
      WHERE id = ?
    `).bind(escopo, decCodigo, temDecoracao ? tituloDec : null, levaVazios, modalidade, taxaEntrega, dataEntrega, horaEntrega, osId).run();
    if (!osNumero) {
      osNumero = await env.DB.prepare(`SELECT numero FROM ordens_servico WHERE id = ?`).bind(osId).first('numero');
    }
  }

  let producao = null;
  if ((temDecoracao || prepararNaProducao) && osId) {
    const titProd = temDecoracao
      ? tituloDec
      : `Preparo Gás & Comodato${b.capacidade_solicitada ? ' · ' + b.capacidade_solicitada : ''}`;
    const rProd = await env.DB.prepare(`
      INSERT INTO os_producao (
        os_id, modelo_codigo, selecao_codigo, titulo, foto_referencia, itens_separacao_json,
        precisa_personalizacao, fonte_numero, fonte_nome, texto_personalizacao, cor_personalizacao,
        leva_baloes_vazios, descricao_vazios, instrucoes_montagem, data_entrega, hora_entrega,
        status_separacao, status_personalizacao, status_montagem
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pendente',?,'pendente')
    `).bind(
      osId,
      temDecoracao ? (refDec?.tipo_ref === 'modelo' ? refDec.codigo : (decCodigo?.startsWith('DEC-') ? decCodigo : null)) : null,
      temDecoracao ? (refDec?.tipo_ref === 'selecao' ? refDec.codigo : (decCodigo?.startsWith('ORC-') ? decCodigo : null)) : null,
      titProd,
      temDecoracao ? fotoRef : null,
      JSON.stringify(temDecoracao ? itensSep : [{ qtd: 1, item: `Conferir contrato de comodato e vincular cilindro ${b.capacidade_solicitada || 'cheio'}`, modo: 'gas' }]),
      temDecoracao && precisaPers ? 1 : 0,
      temDecoracao ? fonteNumero : null,
      temDecoracao ? fonteNome : null,
      temDecoracao ? textoPers : null,
      temDecoracao ? corPers : null,
      levaVazios,
      descVazios,
      instrucoes,
      dataEntrega,
      horaEntrega,
      temDecoracao && precisaPers ? 'pendente' : 'nao_aplica',
    ).run();
    producao = await env.DB.prepare(`SELECT * FROM os_producao WHERE id = ?`).bind(rProd.meta.last_row_id).first();
  }

  await registrar(env, u.id, 'os_unificada_abrir', osNumero || `OS-${osId}`, `${escopo} · Pedido Gestor ${pedidoGestor}${decCodigo ? ' · ' + decCodigo : ''}`);

  return {
    ok: true,
    os_id: osId,
    os_numero: osNumero,
    escopo,
    parada_id: paradaId,
    producao,
    gas: gasResultado,
  };
}

export async function listarFilaProducao(env, u, q = null) {
  if (!u?.gestao && !pode(u, 'producao') && !pode(u, 'operacoes') && !pode(u, 'logistica') && !pode(u, 'catalogo')) {
    throw new Erro(403, 'Sem permissão para visualizar a fila de produção.');
  }
  await garantirCatalogoPopulado(env);

  const setor = String(q?.get('setor') || (
    u?.funcao === 'personalizacao' ? 'personalizacao'
      : u?.funcao === 'montagem' ? 'montagem'
      : 'todos'
  )).trim();
  const busca = String(q?.get('q') || '').trim().toLowerCase();

  const incluirConcluidas = q?.get('incluir_concluidas') === '1';
  const filtroStatusOs = incluirConcluidas ? `o.status != 'cancelada'` : `o.status NOT IN ('cancelada', 'concluida')`;
  const rows = (await env.DB.prepare(`
    SELECT p.*, o.numero os_numero, o.escopo os_escopo, o.canal os_canal, o.status os_status,
      o.cliente_id, o.pedido_gestor, o.parada_id, o.obs os_obs, o.decoracao_codigo, o.decoracao_resumo,
      COALESCE(rp.modalidade, o.modalidade_expedicao, CASE WHEN o.canal = 'rota' THEN 'entrega_play' ELSE 'retirada_loja' END) modalidade_expedicao,
      COALESCE(rp.taxa_entrega, o.taxa_entrega, 0) taxa_entrega,
      cl.nome cliente_nome, cl.whatsapp cliente_whatsapp, cl.telefone cliente_telefone,
      cl.endereco cliente_endereco, cl.cidade cliente_cidade, cl.bairro cliente_bairro, cl.regime_cilindros cliente_regime,
      rp.status parada_status, rp.tipo parada_tipo, rp.data_programada, rp.hora_programada, rp.contrato_id, rp.cilindro_entrega_id, rp.capacidade_solicitada,
      rp.endereco parada_endereco, rp.bairro parada_bairro, rp.municipio parada_municipio, rp.entregador_app,
      ce.codigo cilindro_codigo, ce.tipo cilindro_tipo, ce.numero_gravado cilindro_serie,
      ctip.nome cilindro_tipo_nome, ctip.m3 cilindro_m3,
      ct.codigo contrato_codigo, ct.status contrato_status, ct.assinado_em contrato_assinado_em,
      cm.altura_m modelo_altura_m, cm.largura_m modelo_largura_m
    FROM os_producao p
    JOIN ordens_servico o ON o.id = p.os_id
    LEFT JOIN clientes cl ON cl.id = o.cliente_id
    LEFT JOIN rotas_paradas rp ON rp.id = o.parada_id
    LEFT JOIN cilindros ce ON ce.id = rp.cilindro_entrega_id
    LEFT JOIN cilindro_tipos ctip ON ctip.codigo = ce.tipo
    LEFT JOIN contratos ct ON ct.id = rp.contrato_id
    LEFT JOIN catalogo_modelos cm ON cm.codigo = p.modelo_codigo
    WHERE ${filtroStatusOs}
    ORDER BY COALESCE(p.data_entrega, '9999-12-31') ASC, COALESCE(p.hora_entrega, '23:59') ASC, p.id DESC
    LIMIT 200
  `).all()).results || [];

  // Enriquece itens de separação com foto e localização real de prateleira do catálogo/Gestor
  const codSkus = new Set();
  const itensPorRow = rows.map((r) => {
    const arr = parseJson(r.itens_separacao_json, []);
    for (const it of arr) if (it?.codigo_sku) codSkus.add(String(it.codigo_sku));
    return arr;
  });
  const skuInfoMap = new Map();
  if (codSkus.size) {
    const listaCods = [...codSkus];
    const ph = listaCods.map(() => '?').join(',');
    const skRows = (await env.DB.prepare(`SELECT codigo, nome, marca, tamanho, foto_url, obs FROM catalogo_produtos WHERE codigo IN (${ph})`).bind(...listaCods).all()).results || [];
    for (const sr of skRows) skuInfoMap.set(String(sr.codigo), sr);
  }

  const todos = rows.map((r, idx) => {
    const precisaPers = Number(r.precisa_personalizacao) === 1;
    const pronto = r.status_separacao === 'concluido'
      && r.status_montagem === 'concluido'
      && (r.status_personalizacao === 'nao_aplica' || r.status_personalizacao === 'concluido');
    const liberadoPers = r.status_separacao === 'concluido' && !r.pendencia_motivo;
    const liberadoMont = r.status_separacao === 'concluido'
      && (!precisaPers || r.status_personalizacao === 'concluido')
      && !r.pendencia_motivo;
    const envolveGas = r.os_escopo === 'mista' || r.os_escopo === 'gas';
    const exigeTravaGas = envolveGas && r.parada_tipo !== 'retirada' && r.cliente_regime !== 'casco_cliente';
    const motivosBloq = [];
    if (exigeTravaGas && !r.cilindro_entrega_id) motivosBloq.push('Falta vincular cilindro cheio (Álvaro)');
    if (exigeTravaGas && !r.contrato_assinado_em) motivosBloq.push('Falta contrato assinado pelo cliente');
    const bloqueioWagner = pronto && (r.parada_status === 'aguardando_producao' || motivosBloq.length > 0)
      ? (r.bloqueio_expedicao || motivosBloq.join(' · ') || null)
      : null;
    const liberadoWagner = Boolean(pronto && !bloqueioWagner && r.parada_status !== 'aguardando_producao');

    const itensSep = itensPorRow[idx].map((it) => {
      const sk = it?.codigo_sku ? skuInfoMap.get(String(it.codigo_sku)) : null;
      return {
        ...it,
        sku_foto: it.sku_foto || (sk?.foto_url ? comVersaoFoto(sk.foto_url) : null),
        sku_marca: sk?.marca || null,
        sku_tamanho: it.tamanho || sk?.tamanho || null,
        sku_obs: sk?.obs || null,
      };
    });
    return {
      ...r,
      foto_referencia: r.foto_referencia ? comVersaoFoto(r.foto_referencia) : null,
      fonte_web_font: r.fonte_numero ? (WEB_FONTS_MAP[Number(r.fonte_numero)] || "'Great Vibes', cursive") : null,
      modelo_dimensoes_label: formatarDimensoes(r.modelo_altura_m, r.modelo_largura_m),
      itens_separacao: itensSep,
      precisa_personalizacao: precisaPers,
      leva_baloes_vazios: Number(r.leva_baloes_vazios) === 1,
      pronto_expedicao: pronto,
      liberado_personalizacao: liberadoPers,
      liberado_montagem: liberadoMont,
      bloqueio_wagner: bloqueioWagner,
      liberado_wagner: liberadoWagner,
    };
  });

  const cont = {
    pendencias_vendedor: todos.filter((x) => Boolean(x.pendencia_motivo)).length,
    separacao: todos.filter((x) => x.status_separacao !== 'concluido').length,
    personalizacao: todos.filter((x) => x.precisa_personalizacao && x.status_personalizacao !== 'concluido').length,
    personalizacao_prontos: todos.filter((x) => x.precisa_personalizacao && x.status_personalizacao !== 'concluido' && x.liberado_personalizacao).length,
    montagem: todos.filter((x) => x.status_montagem !== 'concluido').length,
    montagem_liberados: todos.filter((x) => x.status_montagem !== 'concluido' && x.liberado_montagem).length,
    montagem_aguardando: todos.filter((x) => x.status_montagem !== 'concluido' && !x.liberado_montagem).length,
    prontos: todos.filter((x) => x.pronto_expedicao).length,
    travados_wagner: todos.filter((x) => Boolean(x.bloqueio_wagner)).length,
    total: todos.length,
  };

  let itens = todos;
  if (setor === 'separacao') itens = itens.filter((x) => x.status_separacao !== 'concluido');
  else if (setor === 'personalizacao') itens = itens.filter((x) => x.precisa_personalizacao && x.status_personalizacao !== 'concluido');
  else if (setor === 'montagem') itens = itens.filter((x) => x.status_montagem !== 'concluido');
  else if (setor === 'prontos' || setor === 'expedicao') itens = itens.filter((x) => x.pronto_expedicao);

  if (busca) {
    itens = itens.filter((x) =>
      `${x.os_numero} ${x.pedido_gestor || ''} ${x.cliente_nome || ''} ${x.titulo} ${x.modelo_codigo || ''} ${x.selecao_codigo || ''} ${x.texto_personalizacao || ''}`
        .toLowerCase().includes(busca)
    );
  }

  return { itens, contadores: cont, setor };
}

async function verificarTravaWagner(env, os, parada) {
  const envolveGas = os.escopo === 'mista' || os.escopo === 'gas';
  if (!envolveGas || parada?.tipo === 'retirada') {
    return { liberado: true, motivos: [], contrato_id: parada?.contrato_id || null };
  }
  const cliReg = os.cliente_id
    ? await env.DB.prepare(`SELECT regime_cilindros FROM clientes WHERE id = ?`).bind(os.cliente_id).first('regime_cilindros')
    : null;
  if (cliReg === 'casco_cliente') {
    return { liberado: true, motivos: [], contrato_id: parada?.contrato_id || null };
  }

  const motivos = [];
  if (!parada?.cilindro_entrega_id) {
    motivos.push('Falta vincular cilindro cheio (Álvaro)');
  }

  let contratoAssinadoId = null;
  if (parada?.contrato_id) {
    const cEsp = await env.DB.prepare(`SELECT id FROM contratos WHERE id = ? AND status NOT IN ('arquivado','cancelado') AND assinado_em IS NOT NULL`).bind(parada.contrato_id).first();
    if (cEsp) contratoAssinadoId = cEsp.id;
  }
  if (!contratoAssinadoId && os.cliente_id) {
    const cCli = await env.DB.prepare(`
      SELECT id FROM contratos
      WHERE cliente_id = ? AND status NOT IN ('arquivado','cancelado') AND assinado_em IS NOT NULL
      ORDER BY contrato_mae DESC, id DESC LIMIT 1
    `).bind(os.cliente_id).first();
    if (cCli) contratoAssinadoId = cCli.id;
  }
  if (!contratoAssinadoId) {
    motivos.push('Falta contrato assinado pelo cliente');
  }

  return { liberado: motivos.length === 0, motivos, contrato_id: contratoAssinadoId };
}

async function liberarParaExpedicaoAutomatico(env, u, prodRow) {
  const os = await env.DB.prepare(`SELECT * FROM ordens_servico WHERE id = ?`).bind(prodRow.os_id).first();
  if (!os || os.status === 'cancelada' || os.status === 'concluida') return { parada_id: os?.parada_id || null, enviado: false, bloqueio_wagner: null };
  const modalidade = ['entrega_play', 'retirada_loja', 'uber_app'].includes(os.modalidade_expedicao)
    ? os.modalidade_expedicao
    : (os.canal === 'rota' ? 'entrega_play' : 'retirada_loja');

  if (os.parada_id) {
    const p = await env.DB.prepare(`SELECT * FROM rotas_paradas WHERE id = ?`).bind(os.parada_id).first();
    if (p && p.status === 'aguardando_producao') {
      const trava = await verificarTravaWagner(env, os, p);
      if (!trava.liberado) {
        const motivoTxt = trava.motivos.join(' · ');
        await env.DB.prepare(`UPDATE os_producao SET bloqueio_expedicao = ?, atualizado_em = datetime('now') WHERE id = ?`)
          .bind(motivoTxt, prodRow.id).run();
        await registrar(env, u.id, 'producao_travada_wagner', os.numero, `Montagem pronta, mas travada p/ Wagner: ${motivoTxt}`);
        return { parada_id: p.id, enviado: false, bloqueio_wagner: motivoTxt, modalidade };
      }
      const novoSt = (p.motorista_id || p.cilindro_entrega_id) ? 'programado' : 'pendente';
      await env.DB.batch([
        env.DB.prepare(`UPDATE rotas_paradas SET status = ?, contrato_id = COALESCE(?, contrato_id) WHERE id = ?`).bind(novoSt, trava.contrato_id, p.id),
        env.DB.prepare(`UPDATE os_producao SET bloqueio_expedicao = NULL, atualizado_em = datetime('now') WHERE id = ?`).bind(prodRow.id),
      ]);
      await registrar(env, u.id, 'producao_para_expedicao', os.numero, `Liberado automaticamente para Expedição (${modalidade})`);
      return { parada_id: p.id, enviado: true, bloqueio_wagner: null, modalidade };
    }
    await env.DB.prepare(`UPDATE os_producao SET bloqueio_expedicao = NULL WHERE id = ?`).bind(prodRow.id).run();
    return { parada_id: os.parada_id, enviado: Boolean(p && p.status !== 'cancelado'), bloqueio_wagner: null, modalidade };
  }

  // Se a OS ainda não tinha parada (ex.: pedido de balcão / loja / uber criado antes), cria automaticamente na Expedição!
  const travaSemParada = await verificarTravaWagner(env, os, null);
  const cli = os.cliente_id ? await env.DB.prepare(`SELECT endereco, bairro, cidade, regiao FROM clientes WHERE id = ?`).bind(os.cliente_id).first() : null;
  const taxa = os.taxa_entrega != null ? Number(os.taxa_entrega) : Ops.calcularTaxaEntregaPlay({
    escopo: os.escopo || 'decoracao',
    tipo: os.tipo || 'entrega',
    cidade: cli?.cidade || 'Curitiba',
    bairro: cli?.bairro || '',
    modalidade,
  }).valor;
  const statusParada = travaSemParada.liberado ? 'pendente' : 'aguardando_producao';
  const r = await env.DB.prepare(`
    INSERT INTO rotas_paradas
      (tipo, status, data_programada, hora_programada, regiao, municipio, bairro, endereco, cliente_id, os_id, contrato_id, pedido_gestor, modalidade, taxa_entrega, obs, criado_por)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    os.tipo || 'entrega',
    statusParada,
    prodRow.data_entrega || os.data_entrega_prevista || null,
    prodRow.hora_entrega || os.hora_entrega_prevista || null,
    cli?.regiao || null, cli?.cidade || 'Curitiba', cli?.bairro || null, cli?.endereco || null,
    os.cliente_id, os.id, travaSemParada.contrato_id || null, os.pedido_gestor || null, modalidade, taxa,
    `${prodRow.titulo}${prodRow.leva_baloes_vazios ? ' + pacotes vazios' : ''}`, u.id,
  ).run();
  const novaParadaId = r.meta.last_row_id;
  await env.DB.prepare(`UPDATE ordens_servico SET parada_id = ? WHERE id = ?`).bind(novaParadaId, os.id).run();
  if (!travaSemParada.liberado) {
    const motivoTxt = travaSemParada.motivos.join(' · ');
    await env.DB.prepare(`UPDATE os_producao SET bloqueio_expedicao = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(motivoTxt, prodRow.id).run();
    return { parada_id: novaParadaId, enviado: false, bloqueio_wagner: motivoTxt, modalidade };
  }
  await env.DB.prepare(`UPDATE os_producao SET bloqueio_expedicao = NULL WHERE id = ?`).bind(prodRow.id).run();
  await registrar(env, u.id, 'producao_para_expedicao', os.numero, `Criado automaticamente na Expedição #${novaParadaId} (${modalidade})`);
  return { parada_id: novaParadaId, enviado: true, bloqueio_wagner: null, modalidade };
}

export async function avancarEtapaProducao(env, u, id, b = {}) {
  exigirProducao(u);
  const row = await env.DB.prepare(`SELECT * FROM os_producao WHERE id = ?`).bind(Number(id)).first();
  if (!row) throw new Erro(404, 'Ordem de produção não encontrada.');
  if (row.pendencia_motivo && !u?.gestao) {
    throw new Erro(409, `Esta OS está devolvida ao Vendedor por pendência: "${row.pendencia_motivo}". Resolva a pendência antes de avançar.`);
  }

  const colDest = String(b.coluna_destino || '').trim();
  if (colDest) {
    if (!['separacao', 'personalizacao', 'montagem', 'prontos'].includes(colDest)) {
      throw new Erro(400, 'Coluna de destino inválida no Kanban.');
    }
    const precisaPers = Number(row.precisa_personalizacao) === 1;
    if (colDest === 'personalizacao' && !precisaPers) {
      throw new Erro(400, 'Esta ordem não precisa de personalização — mova direto para Montagem.');
    }
    const stSep = colDest === 'separacao' ? 'pendente' : 'concluido';
    const stPers = !precisaPers ? 'nao_aplica'
      : (colDest === 'separacao' || colDest === 'personalizacao') ? 'pendente' : 'concluido';
    const stMont = colDest === 'prontos' ? 'concluido' : 'pendente';

    await env.DB.prepare(`
      UPDATE os_producao
      SET status_separacao=?, separado_por=CASE WHEN ?='concluido' THEN COALESCE(separado_por, ?) ELSE NULL END,
          separado_em=CASE WHEN ?='concluido' THEN COALESCE(separado_em, datetime('now')) ELSE NULL END,
          status_personalizacao=?, personalizado_por=CASE WHEN ?='concluido' THEN COALESCE(personalizado_por, ?) ELSE NULL END,
          personalizado_em=CASE WHEN ?='concluido' THEN COALESCE(personalizado_em, datetime('now')) ELSE NULL END,
          status_montagem=?, montado_por=CASE WHEN ?='concluido' THEN COALESCE(montado_por, ?) ELSE NULL END,
          montado_em=CASE WHEN ?='concluido' THEN COALESCE(montado_em, datetime('now')) ELSE NULL END,
          bloqueio_expedicao=CASE WHEN ?='prontos' THEN bloqueio_expedicao ELSE NULL END,
          atualizado_em=datetime('now')
      WHERE id=?
    `).bind(
      stSep, stSep, u.id, stSep,
      stPers, stPers, u.id, stPers,
      stMont, stMont, u.id, stMont,
      colDest,
      row.id,
    ).run();

    const novo = await env.DB.prepare(`SELECT * FROM os_producao WHERE id = ?`).bind(row.id).first();
    const tudoPronto = novo.status_separacao === 'concluido'
      && novo.status_montagem === 'concluido'
      && (novo.status_personalizacao === 'nao_aplica' || novo.status_personalizacao === 'concluido');
    let expRes = { parada_id: null, enviado: false, bloqueio_wagner: null };
    if (tudoPronto) expRes = await liberarParaExpedicaoAutomatico(env, u, novo);
    await registrar(env, u.id, 'producao_kanban_mover', `OS#${novo.os_id}`, `${novo.titulo} -> coluna ${colDest}`);
    return { ...novo, pronto_expedicao: tudoPronto, enviado_expedicao: expRes.enviado, bloqueio_wagner: expRes.bloqueio_wagner || null, expedicao_parada_id: expRes.parada_id };
  }

  const etapa = String(b.etapa || '').trim();
  const status = ['pendente', 'em_andamento', 'concluido'].includes(b.status) ? b.status : 'concluido';
  if (!['separacao', 'personalizacao', 'montagem'].includes(etapa)) {
    throw new Erro(400, 'Etapa inválida. Escolha: separacao, personalizacao ou montagem.');
  }

  if (etapa === 'montagem' && status === 'concluido' && !u?.gestao && u?.funcao === 'montagem') {
    const faltaSep = row.status_separacao !== 'concluido';
    const faltaPers = Number(row.precisa_personalizacao) === 1 && row.status_personalizacao !== 'concluido';
    if (faltaSep || faltaPers) {
      const pend = [faltaSep ? 'Separação (Álvaro)' : null, faltaPers ? 'Personalização (Matheus)' : null].filter(Boolean).join(' e ');
      throw new Erro(409, `Aguarde ${pend} concluir antes de finalizar a Montagem.`);
    }
  }

  if (etapa === 'separacao') {
    await env.DB.prepare(`
      UPDATE os_producao
      SET status_separacao=?, separado_por=?, separado_em=CASE WHEN ?='concluido' THEN datetime('now') ELSE NULL END, atualizado_em=datetime('now')
      WHERE id=?
    `).bind(status, status === 'concluido' ? u.id : null, status, row.id).run();
  } else if (etapa === 'personalizacao') {
    if (row.status_personalizacao === 'nao_aplica' && !row.precisa_personalizacao) {
      throw new Erro(400, 'Esta ordem não possui personalização.');
    }
    await env.DB.prepare(`
      UPDATE os_producao
      SET status_personalizacao=?, personalizado_por=?, personalizado_em=CASE WHEN ?='concluido' THEN datetime('now') ELSE NULL END, atualizado_em=datetime('now')
      WHERE id=?
    `).bind(status, status === 'concluido' ? u.id : null, status, row.id).run();
  } else if (etapa === 'montagem') {
    await env.DB.prepare(`
      UPDATE os_producao
      SET status_montagem=?, montado_por=?, montado_em=CASE WHEN ?='concluido' THEN datetime('now') ELSE NULL END, atualizado_em=datetime('now')
      WHERE id=?
    `).bind(status, status === 'concluido' ? u.id : null, status, row.id).run();
  }

  const novo = await env.DB.prepare(`SELECT * FROM os_producao WHERE id = ?`).bind(row.id).first();
  const tudoPronto = novo.status_separacao === 'concluido'
    && novo.status_montagem === 'concluido'
    && (novo.status_personalizacao === 'nao_aplica' || novo.status_personalizacao === 'concluido');

  let expRes = { parada_id: null, enviado: false, bloqueio_wagner: null };
  if (tudoPronto) {
    if (b.concluir_os) {
      const os = await env.DB.prepare(`SELECT * FROM ordens_servico WHERE id = ?`).bind(novo.os_id).first();
      if (os && os.escopo === 'decoracao' && os.canal === 'balcao' && os.status === 'aberta') {
        await env.DB.prepare(`UPDATE ordens_servico SET status='concluida', concluida_em=datetime('now'), concluida_por=? WHERE id=?`).bind(u.id, os.id).run();
      }
    } else {
      expRes = await liberarParaExpedicaoAutomatico(env, u, novo);
    }
  }

  await registrar(env, u.id, `producao_${etapa}`, `OS#${novo.os_id}`, `${novo.titulo} · ${etapa} -> ${status}`);
  return { ...novo, pronto_expedicao: tudoPronto, enviado_expedicao: expRes.enviado, bloqueio_wagner: expRes.bloqueio_wagner || null, expedicao_parada_id: expRes.parada_id };
}

export async function sinalizarPendenciaProducao(env, u, id, b = {}) {
  exigirProducao(u);
  const row = await env.DB.prepare(`SELECT * FROM os_producao WHERE id = ?`).bind(Number(id)).first();
  if (!row) throw new Erro(404, 'Ordem de produção não encontrada.');
  const motivo = limpo(b.motivo);
  if (!motivo || motivo.length < 4) {
    throw new Erro(400, 'Informe o motivo da pendência para o vendedor (mínimo 4 caracteres).');
  }
  await env.DB.prepare(`
    UPDATE os_producao
    SET pendencia_motivo = ?, pendencia_por = ?, pendencia_em = datetime('now'),
        status_separacao = CASE WHEN status_separacao = 'em_andamento' THEN 'pendente' ELSE status_separacao END,
        atualizado_em = datetime('now')
    WHERE id = ?
  `).bind(motivo, u.id, row.id).run();
  await registrar(env, u.id, 'producao_pendencia_vendedor', `OS#${row.os_id}`, `${row.titulo} · Pendência: ${motivo}`);
  return await env.DB.prepare(`SELECT * FROM os_producao WHERE id = ?`).bind(row.id).first();
}

export async function resolverPendenciaProducao(env, u, id, b = {}) {
  exigirCatalogo(u);
  const row = await env.DB.prepare(`SELECT * FROM os_producao WHERE id = ?`).bind(Number(id)).first();
  if (!row) throw new Erro(404, 'Ordem de produção não encontrada.');

  const novoTexto = b.texto_personalizacao !== undefined ? limpo(b.texto_personalizacao) : row.texto_personalizacao;
  const novaCor = b.cor_personalizacao !== undefined ? limpo(b.cor_personalizacao) : row.cor_personalizacao;
  const novaFonte = b.fonte_numero !== undefined ? (b.fonte_numero ? Number(b.fonte_numero) : null) : row.fonte_numero;
  const novaInstr = b.instrucoes_montagem !== undefined ? limpo(b.instrucoes_montagem) : row.instrucoes_montagem;
  const novaData = b.data_entrega !== undefined ? (limpo(b.data_entrega) || row.data_entrega) : row.data_entrega;
  const novaHora = b.hora_entrega !== undefined ? (limpo(b.hora_entrega) || row.hora_entrega) : row.hora_entrega;
  const obsResolucao = limpo(b.observacao);

  await env.DB.prepare(`
    UPDATE os_producao
    SET pendencia_motivo = NULL, pendencia_por = NULL, pendencia_em = NULL,
        texto_personalizacao = ?, cor_personalizacao = ?, fonte_numero = ?,
        instrucoes_montagem = ?, data_entrega = ?, hora_entrega = ?,
        atualizado_em = datetime('now')
    WHERE id = ?
  `).bind(
    novoTexto, novaCor, novaFonte,
    obsResolucao ? [novaInstr, `[Vendedor resolveu]: ${obsResolucao}`].filter(Boolean).join('\n') : novaInstr,
    novaData, novaHora,
    row.id,
  ).run();
  await registrar(env, u.id, 'producao_pendencia_resolvida', `OS#${row.os_id}`, `${row.titulo}${obsResolucao ? ' · ' + obsResolucao : ''}`);
  return await env.DB.prepare(`SELECT * FROM os_producao WHERE id = ?`).bind(row.id).first();
}

// =====================================================================
// CATÁLOGO DIGITAL EXPORTÁVEL PARA O CLIENTE (/catalogo-cliente · Link + PDF)
// =====================================================================
export async function paginaCatalogoExportavel(env, q = null) {
  await garantirCatalogoPopulado(env);
  const mostrarPrecos = q?.get('precos') !== '0';
  const filtroCat = limpo(q?.get('categoria')) || '';
  const filtroMarca = limpo(q?.get('marca')) || '';
  const filtroTema = limpo(q?.get('tema')) || '';
  const filtroBusca = String(q?.get('q') || '').trim().toLowerCase();
  const codigosSel = String(q?.get('codigos') || '')
    .split(',')
    .map((x) => x.trim().toUpperCase())
    .filter(Boolean);

  const [pricingMap, prodRows, modRows] = await Promise.all([
    carregarMapaPricing(env),
    env.DB.prepare(`SELECT * FROM catalogo_produtos WHERE ativo = 1 AND esgotado = 0 ORDER BY codigo ASC`).all(),
    codigosSel.length
      ? env.DB.prepare(`SELECT * FROM catalogo_modelos WHERE ativo = 1 AND esgotado = 0 ORDER BY codigo ASC`).all()
      : Promise.resolve({ results: [] }),
  ]);

  const ORD_CAT = { bubble: 1, metalizado: 2, numero_letra: 3, kit_acessorio: 4, latex_liso: 5 };
  let dadosCliente = [];

  if (codigosSel.length) {
    const prodMap = new Map((prodRows.results || []).map((r) => {
      const p = enriquecerProduto(r, pricingMap);
      return [String(p.codigo).toUpperCase(), {
        cod: p.codigo, n: p.nome, cat: p.categoria, mk: p.marca, ln: p.linha_tipo,
        tam: p.tamanho || '', cor: p.cor || '', sust: p.tempo_sustentacao || '',
        img: p.foto_url,
        ar: mostrarPrecos ? p.preco_ar : null,
        gas: mostrarPrecos ? p.preco_gas : null,
        vaz: mostrarPrecos ? p.preco_vazio : null,
      }];
    }));
    const modMap = new Map((modRows.results || []).map((r) => {
      const foto = r.foto_real ? (String(r.foto_real).startsWith('/catalogo/') ? `${r.foto_real}?v=${FOTO_VER}` : r.foto_real) : '';
      const pv = r.preco_modo === 'tabela' && r.preco_tabela != null ? Number(r.preco_tabela) : null;
      return [String(r.codigo).toUpperCase(), {
        cod: r.codigo, n: r.nome, cat: 'decoracao', mk: 'Play Balão', ln: CATEGORIAS_MODELO[r.categoria] || 'Decoração',
        tam: r.tema || '', cor: '', sust: '', img: foto,
        ar: null, gas: null, vaz: null, dec: mostrarPrecos ? pv : null,
      }];
    }));
    const vistos = new Set();
    for (const c of codigosSel) {
      if (vistos.has(c)) continue;
      vistos.add(c);
      const item = prodMap.get(c) || modMap.get(c);
      if (item) dadosCliente.push(item);
    }
  } else {
    let produtos = (prodRows.results || []).map((r) => enriquecerProduto(r, pricingMap)).sort((a, b) => {
      const ca = ORD_CAT[a.categoria] || 9, cb = ORD_CAT[b.categoria] || 9;
      if (ca !== cb) return ca - cb;
      return String(a.marca || '').localeCompare(String(b.marca || ''), 'pt-BR')
        || String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR');
    });

    if (filtroCat) produtos = produtos.filter((p) => p.categoria === filtroCat);
    if (filtroMarca) produtos = produtos.filter((p) => p.marca === filtroMarca);
    if (filtroTema) produtos = produtos.filter((p) => (p.temas || []).includes(filtroTema));
    if (filtroBusca) {
      produtos = produtos.filter((p) => `${p.codigo} ${p.nome} ${p.marca} ${p.linha_tipo} ${(p.temas || []).join(' ')} ${p.cor || ''}`.toLowerCase().includes(filtroBusca));
    }

    dadosCliente = produtos.map((p) => ({
      cod: p.codigo, n: p.nome, cat: p.categoria, mk: p.marca, ln: p.linha_tipo,
      tam: p.tamanho || '', cor: p.cor || '', sust: p.tempo_sustentacao || '',
      img: p.foto_url,
      ar: mostrarPrecos ? p.preco_ar : null,
      gas: mostrarPrecos ? p.preco_gas : null,
      vaz: mostrarPrecos ? p.preco_vazio : null,
    }));
  }

  const ehSelecao = codigosSel.length > 0;
  const subtitulo = ehSelecao
    ? 'Seleção Personalizada para Você'
    : [
        filtroCat ? (CATEGORIAS_PRODUTO[filtroCat] || filtroCat) : 'Catálogo Oficial de Balões',
        filtroMarca || '',
        filtroTema || '',
      ].filter(Boolean).join(' · ');

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Play Balão · ${esc(subtitulo)}</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8fafc;color:#0f172a}
  .top{background:#0B3D52;color:#fff;padding:18px 20px;position:sticky;top:0;z-index:20;box-shadow:0 4px 16px rgba(11,61,82,.18)}
  .top-in{max-width:1180px;margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
  .brand{display:flex;align-items:center;gap:12px}
  .brand img{height:38px;border-radius:8px;background:#fff;padding:3px}
  .brand h1{margin:0;font-size:20px;line-height:1.15}
  .brand small{opacity:.85;font-size:12.5px}
  .act{display:flex;gap:8px;flex-wrap:wrap}
  .btn{border:0;border-radius:10px;padding:9px 14px;font-weight:700;font-size:13px;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:6px}
  .btn.back{background:rgba(255,255,255,.15);color:#fff;border:1px solid rgba(255,255,255,.32)}
  .btn.back:hover{background:rgba(255,255,255,.25)}
  .btn.pdf{background:#f58220;color:#fff}
  .btn.wpp{background:#16a34a;color:#fff}
  .wrap{max-width:1180px;margin:0 auto;padding:16px 18px 40px}
  .bar{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:12px;margin-bottom:14px;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  .inp{border:1px solid #cbd5e1;border-radius:10px;padding:9px 12px;font-size:14px;flex:1;min-width:180px}
  .pills{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px}
  .pills button{border:1px solid #cbd5e1;background:#fff;color:#334155;border-radius:99px;padding:7px 14px;font-size:13px;font-weight:700;cursor:pointer}
  .pills button.on{background:#0B3D52;color:#fff;border-color:#0B3D52}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(215px,1fr));gap:14px}
  .card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;display:flex;flex-direction:column;break-inside:avoid}
  .imgw{background:#fff;height:200px;display:flex;align-items:center;justify-content:center;padding:12px;border-bottom:1px solid #f1f5f9;position:relative;cursor:zoom-in}
  .imgw img{max-width:100%;max-height:100%;object-fit:contain}
  .tam{position:absolute;top:10px;right:10px;background:#f1f5f9;color:#0B3D52;font-size:11px;font-weight:800;padding:3px 7px;border-radius:6px}
  .bd{padding:12px;display:flex;flex-direction:column;gap:5px;flex:1}
  .mk{font-size:11.5px;font-weight:700;color:#0B3D52}
  .nm{font-size:14px;font-weight:700;line-height:1.25}
  .mt{font-size:12px;color:#64748b}
  .st{font-size:11.5px;color:#0369a1;font-weight:600}
  .prs{display:flex;gap:5px;flex-wrap:wrap;margin-top:auto;padding-top:6px}
  .pc{font-size:12px;font-weight:700;padding:4px 8px;border-radius:7px;background:#f1f5f9;color:#0f172a}
  .pc.g{background:#eff6ff;color:#1d4ed8}
  .pc.a{background:#ecfdf5;color:#047857}
  .lb{position:fixed;inset:0;background:rgba(15,23,42,.82);display:none;align-items:center;justify-content:center;z-index:50;padding:20px}
  .lb.on{display:flex}
  .lb-box{background:#fff;border-radius:18px;padding:18px;max-width:520px;width:100%;text-align:center}
  .lb-box img{max-width:100%;max-height:60vh;object-fit:contain}
  @media print{
    body{background:#fff}
    .top{position:static;box-shadow:none;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    .act,.bar,.pills,#more-wrap{display:none!important}
    .grid{grid-template-columns:repeat(4,1fr);gap:10px}
    .imgw{height:140px;padding:6px}
  }
</style>
</head>
<body>
<header class="top">
  <div class="top-in">
    <div class="brand">
      <img src="/logo.png" alt="Play Balão">
      <div>
        <h1>Play Balão · Catálogo Digital</h1>
        <small>${esc(subtitulo)} · <span id="cnt-lbl">${dadosCliente.length}</span> itens disponíveis em estoque</small>
      </div>
    </div>
    <div class="act">
      <button class="btn back" onclick="voltarSistema()">← Voltar</button>
      <button class="btn pdf" onclick="mostrarTodosEImprimir()">🖨 Salvar PDF / Imprimir</button>
      <a class="btn wpp" href="https://wa.me/?text=${encodeURIComponent('Olá Play Balão! Gostaria de fazer um orçamento pelo catálogo digital.')}" target="_blank" rel="noopener">💬 Pedir Orçamento</a>
    </div>
  </div>
</header>
<main class="wrap">
  ${ehSelecao && dadosCliente.length <= 24 ? '' : `
  <div class="pills" id="cat-pills">
    <button class="on" onclick="setCat('',this)">Todos (${dadosCliente.length})</button>
    ${dadosCliente.some((x) => x.cat === 'decoracao') ? `<button onclick="setCat('decoracao',this)">🎨 Decorações & Arranjos</button>` : ''}
    <button onclick="setCat('bubble',this)">🫧 Bubbles & Bolhas</button>
    <button onclick="setCat('metalizado',this)">✨ Metalizados & Personagens</button>
    <button onclick="setCat('numero_letra',this)">🔢 Números & Letras</button>
    <button onclick="setCat('latex_liso',this)">🎈 Látex Lisos</button>
  </div>
  <div class="bar">
    <input class="inp" id="q-inp" placeholder="Buscar por tema, personagem, cor, marca ou código..." oninput="lim=60;desenhar()">
    <select class="inp" style="max-width:200px" id="mk-sel" onchange="lim=60;desenhar()">
      <option value="">Todas as marcas</option>
    </select>
  </div>`}
  <div class="grid" id="grid"></div>
  <div id="more-wrap" style="text-align:center;margin-top:18px"></div>
</main>
<div class="lb" id="lb" onclick="this.classList.remove('on')">
  <div class="lb-box" onclick="event.stopPropagation()">
    <img id="lb-img" src="">
    <h3 id="lb-tit" style="margin:10px 0 4px"></h3>
    <div id="lb-meta" class="mt" style="margin-bottom:10px"></div>
    <button class="btn pdf" onclick="document.getElementById('lb').classList.remove('on')">Fechar</button>
  </div>
</div>
<script>
const ITENS = ${JSON.stringify(dadosCliente)};
const brl = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
let cat = '', lim = 60;
const mks = [...new Set(ITENS.map(x => x.mk).filter(Boolean))].sort();
const mkSel = document.getElementById('mk-sel');
if (mkSel) mks.forEach(m => { const o = document.createElement('option'); o.value = m; o.textContent = m; mkSel.appendChild(o); });
function setCat(c, el) {
  cat = c; lim = 60;
  document.querySelectorAll('#cat-pills button').forEach(b => b.classList.remove('on'));
  el.classList.add('on');
  desenhar();
}
function abrirZoom(i) {
  const p = filtradosAtual[i]; if (!p) return;
  document.getElementById('lb-img').src = p.img;
  document.getElementById('lb-tit').textContent = p.n + (p.tam ? ' (' + p.tam + ')' : '');
  document.getElementById('lb-meta').textContent = [p.mk, p.ln, p.cor, 'Cód. ' + p.cod, p.sust ? '⏱ ' + p.sust : ''].filter(Boolean).join(' · ');
  document.getElementById('lb').classList.add('on');
}
let filtradosAtual = ITENS;
function desenhar() {
  const qInp = document.getElementById('q-inp');
  const q = (qInp ? qInp.value : '').trim().toLowerCase();
  const mk = mkSel ? mkSel.value : '';
  filtradosAtual = ITENS.filter(p => (!cat || p.cat === cat) && (!mk || p.mk === mk) && (!q || (p.cod + ' ' + p.n + ' ' + p.mk + ' ' + p.ln + ' ' + p.cor + ' ' + p.tam).toLowerCase().includes(q)));
  document.getElementById('cnt-lbl').textContent = filtradosAtual.length;
  const vis = filtradosAtual.slice(0, lim);
  document.getElementById('grid').innerHTML = vis.map((p, idx) => '<div class="card">'
    + '<div class="imgw" onclick="abrirZoom(' + idx + ')">' + (p.tam ? '<span class="tam">' + p.tam + '</span>' : '') + '<img src="' + p.img + '" loading="lazy" alt=""></div>'
    + '<div class="bd"><div class="mk">' + p.mk + (p.ln ? ' · ' + p.ln : '') + '</div>'
    + '<div class="nm">' + p.n + '</div>'
    + '<div class="mt">Cód. ' + p.cod + (p.cor ? ' · ' + p.cor : '') + '</div>'
    + (p.sust ? '<div class="st">⏱ ' + p.sust + '</div>' : '')
    + '<div class="prs">'
    + (p.dec != null ? '<span class="pc g">' + brl(p.dec) + '</span>' : (p.cat === 'decoracao' ? '<span class="pc">Sob medida</span>' : ''))
    + (p.vaz != null ? '<span class="pc">' + (p.cat === 'acessorio' ? '' : 'Vazio ') + brl(p.vaz) + '</span>' : '')
    + (p.ar != null && p.cat !== 'acessorio' ? '<span class="pc a">Com Ar ' + brl(p.ar) + '</span>' : '')
    + (p.gas != null && p.cat !== 'acessorio' ? '<span class="pc g">Com Gás ' + brl(p.gas) + '</span>' : '')
    + '</div></div></div>').join('') || '<div style="grid-column:1/-1;text-align:center;padding:30px;color:#64748b">Nenhum produto encontrado.</div>';
  document.getElementById('more-wrap').innerHTML = filtradosAtual.length > lim
    ? '<button class="btn pdf" onclick="lim+=60;desenhar()">Carregar mais (' + (filtradosAtual.length - lim) + ' restantes)</button>'
    : '';
}
function voltarSistema() {
  if (window.opener && !window.opener.closed) { window.close(); return; }
  if (document.referrer && document.referrer.startsWith(location.origin)) { history.back(); return; }
  location.href = '/#/catalogo/produtos';
}
function mostrarTodosEImprimir() {
  lim = Math.min(filtradosAtual.length, 300);
  desenhar();
  setTimeout(() => window.print(), 350);
}
desenhar();
</script>
</body>
</html>`;
}

// ---------- VISÃO UNIFICADA DO NEGÓCIO (GESTÃO: BALÃO CHEIO + ORÇAMENTOS + EXPEDIÇÃO + PRICING) ----------
export async function resumoNegocioGestao(env, u) {
  if (!u?.gestao && !pode(u, 'balanco') && u?.funcao !== 'coordenacao') {
    throw new Erro(403, 'Sem permissão para visualizar o resumo gerencial.');
  }
  await garantirCatalogoPopulado(env);
  const hoje = new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);

  const [orcsRes, prodRes, expRes, catRes, prRes, paramGas] = await Promise.all([
    env.DB.prepare(`
      SELECT s.id, s.codigo, s.valor_total, s.criado_em,
        (SELECT count(*) FROM os_producao op JOIN ordens_servico o ON o.id = op.os_id WHERE op.selecao_codigo = s.codigo AND o.status != 'cancelada') ef
      FROM catalogo_selecoes s
      WHERE date(s.criado_em) >= date('now', '-30 days')
    `).all().catch(() => ({ results: [] })),
    env.DB.prepare(`
      SELECT op.id, op.status_separacao, op.status_personalizacao, op.status_montagem, op.precisa_personalizacao,
        op.data_entrega, op.hora_entrega, op.titulo, o.numero os_numero, o.status os_status,
        cl.nome cliente_nome
      FROM os_producao op
      JOIN ordens_servico o ON o.id = op.os_id
      LEFT JOIN clientes cl ON cl.id = o.cliente_id
      WHERE o.status != 'cancelada'
    `).all().catch(() => ({ results: [] })),
    env.DB.prepare(`
      SELECT COALESCE(modalidade, 'entrega_play') mod, status, count(*) qtd
      FROM rotas_paradas
      WHERE date(criado_em) >= date('now', '-30 days') AND status != 'cancelado'
      GROUP BY COALESCE(modalidade, 'entrega_play'), status
    `).all().catch(() => ({ results: [] })),
    env.DB.prepare(`
      SELECT count(*) total, sum(CASE WHEN esgotado = 1 THEN 1 ELSE 0 END) esgotados
      FROM catalogo_produtos WHERE ativo = 1
    `).first().catch(() => ({ total: 0, esgotados: 0 })),
    env.DB.prepare(`SELECT custo_unit, gas_litros_un, preco_vazio, preco_ar, preco_gas FROM pricing_itens WHERE ativo = 1`).all().catch(() => ({ results: [] })),
    env.DB.prepare(`SELECT valor FROM parametros WHERE chave = 'custo_m3'`).first().catch(() => null),
  ]);

  const orcs = orcsRes.results || [];
  const orcsEfetivados = orcs.filter((x) => Number(x.ef) > 0);
  const valorOrcado = round2(orcs.reduce((s, x) => s + num(x.valor_total), 0));
  const valorEfetivado = round2(orcsEfetivados.reduce((s, x) => s + num(x.valor_total), 0));
  const taxaConversao = orcs.length ? round2((orcsEfetivados.length / orcs.length) * 100) : 0;

  const prods = prodRes.results || [];
  const etapas = { separacao: 0, personalizacao: 0, montagem: 0, prontos: 0, concluidos: 0 };
  const atrasadosProd = [];
  for (const p of prods) {
    if (p.os_status === 'concluida') { etapas.concluidos++; continue; }
    let col = 'prontos';
    if (p.status_separacao !== 'concluido') col = 'separacao';
    else if (p.precisa_personalizacao && p.status_personalizacao !== 'concluido') col = 'personalizacao';
    else if (p.status_montagem !== 'concluido') col = 'montagem';
    etapas[col]++;
    if (col !== 'prontos' && p.data_entrega && String(p.data_entrega).slice(0, 10) < hoje) {
      atrasadosProd.push({ id: p.id, os_numero: p.os_numero, titulo: p.titulo, cliente_nome: p.cliente_nome, data_entrega: p.data_entrega, etapa: col });
    }
  }

  const modalidades = { entrega_play: 0, retirada_loja: 0, uber_app: 0 };
  for (const e of (expRes.results || [])) {
    if (modalidades[e.mod] !== undefined) modalidades[e.mod] += Number(e.qtd || 0);
    else modalidades.entrega_play += Number(e.qtd || 0);
  }

  const custoM3 = num(paramGas?.valor) > 0 ? num(paramGas.valor) : 165;
  let alertasMargem = 0;
  let margensNegativas = 0;
  if (u?.gestao) {
    for (const r of (prRes.results || [])) {
      if (r.custo_unit == null) continue;
      const cu = num(r.custo_unit);
      const cg = r.gas_litros_un > 0 ? (num(r.gas_litros_un) / 1000) * custoM3 : 0;
      const ms = [];
      if (r.preco_vazio > 0) ms.push(((r.preco_vazio - cu) / r.preco_vazio) * 100);
      if (r.preco_ar > 0) ms.push(((r.preco_ar - cu) / r.preco_ar) * 100);
      if (r.preco_gas > 0) ms.push(((r.preco_gas - (cu + cg)) / r.preco_gas) * 100);
      if (ms.length) {
        const mn = Math.min(...ms);
        if (mn < 35) alertasMargem++;
        if (mn < 0) margensNegativas++;
      }
    }
  }

  return {
    orcamentos_30d: {
      total: orcs.length,
      efetivados: orcsEfetivados.length,
      abertos: orcs.length - orcsEfetivados.length,
      taxa_conversao_pct: taxaConversao,
      valor_orcado: valorOrcado,
      valor_efetivado: valorEfetivado,
    },
    producao: {
      em_andamento: etapas.separacao + etapas.personalizacao + etapas.montagem,
      etapas,
      atrasados: atrasadosProd,
    },
    expedicao_30d: modalidades,
    catalogo: {
      total: Number(catRes?.total || 0),
      esgotados: Number(catRes?.esgotados || 0),
    },
    pricing: u?.gestao ? { alertas_margem: alertasMargem, margens_negativas: margensNegativas, custo_m3: custoM3 } : undefined,
  };
}

// 29/12/2026: preço de venda só muda pela Central de Pricing (gestão). Estoque continua editando foto,
// medidas e ficha, mas um campo de preço enviado por quem não tem 'pricing' é recusado e auditado.
async function bloquearPrecoSemPricing(env, u, b, campos, tabela, id) {
  if (pode(u, 'pricing')) return;
  const atual = id ? await env.DB.prepare(`SELECT * FROM ${tabela} WHERE id = ?`).bind(Number(id)).first() : null;
  const igual = (campo, valor) => {
    if (campo === 'itens') {
      const antes = atual ? String(atual.itens_json || '[]') : '[]';
      return JSON.stringify(Array.isArray(valor) ? valor : parseJson(String(valor || '[]'), [])) === JSON.stringify(parseJson(antes, []));
    }
    const vAtual = atual ? atual[campo] : null;
    const vazio = (x) => x === null || x === undefined || String(x).trim() === '';
    if (vazio(valor) && vazio(vAtual)) return true;
    if (vazio(valor) || vazio(vAtual)) return false;
    const n1 = Number(String(valor).replace(',', '.')); const n2 = Number(vAtual);
    if (Number.isFinite(n1) && Number.isFinite(n2)) return Math.abs(n1 - n2) < 0.005;
    return String(valor).trim() === String(vAtual).trim();
  };
  const tentados = campos.filter((c) => b[c] !== undefined && !igual(c, b[c]) && !(c === 'personalizacao_valor' && !atual && !Number(b[c])) && !(c === 'preco_modo' && !atual && b[c] === 'composicao'));
  if (!tentados.length) return;
  await registrar(env, u?.id, 'acesso_negado', `${tabela} ${id || 'novo'}`, `Tentativa de alterar preço sem permissão de Pricing: ${tentados.join(', ')}`);
  throw new Erro(403, 'Preço só muda pela Central de Pricing (gestão). Peça a alteração à gestão.');
}
