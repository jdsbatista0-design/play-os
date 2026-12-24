// Alimenta o Play OS com TODAS as 10 tabelas reais do Gestor (CSVs em fotos_reais_catalogo/decoracoes/)
// Atualiza custos/pacotes reais na Central de Pricing + marcas/preços vazios/estoque/localização/classificação gás-hélio nos 1.434 produtos!
import fs from 'node:fs';
import path from 'node:path';
import {
  PRICING_INICIAL,
  FONTES_INICIAL,
  SUSTENTACAO_TABELAS,
  PRODUTOS_INICIAL,
  MODELOS_INICIAL,
} from '../src/catalogo_dados.js';

const dir = path.resolve('fotos_reais_catalogo/decoracoes');
function pcsv(file) {
  const full = path.join(dir, file);
  if (!fs.existsSync(full)) return [];
  const ls = fs.readFileSync(full, 'utf8').split(/\r?\n/).filter(Boolean);
  const h = ls[0].split(';').map((s) => s.trim());
  return ls.slice(1).map((l) => {
    const c = [];
    let cur = '', q = false;
    for (const ch of l) {
      if (ch === '"') { q = !q; continue; }
      if (ch === ';' && !q) { c.push(cur); cur = ''; continue; }
      cur += ch;
    }
    c.push(cur);
    const o = {};
    h.forEach((k, i) => { o[k] = c[i] ?? ''; });
    return o;
  });
}

const cadArr = pcsv('1. Cadastro dos produtos.csv');
const cad = new Map();
for (const r of cadArr) {
  const k = r.itm_codigo.trim();
  cad.set(k, r);
  cad.set(k.replace(/^0+/, ''), r);
}
const mkMap = (file, keyField = 'itm_codigo') => {
  const m = new Map();
  for (const r of pcsv(file)) {
    const k = String(r[keyField] || '').trim();
    if (!k) continue;
    m.set(k, r);
    m.set(k.replace(/^0+/, ''), r);
  }
  return m;
};
const pre = mkMap('2. Preços e custos.csv');
const est = mkMap('3. Controle de estoque.csv');
const dim = mkMap('6. Peso e dimensões.csv');
const cat = mkMap('7. Categorias e variações.csv');
const sit = mkMap('9. Informações comerciais e operacionais.csv');
const seo = mkMap('10. Descrições e SEO.csv');

function extrairQtdPacote(txt, emb) {
  const eNum = Number(emb);
  if (Number.isFinite(eNum) && eNum > 1 && eNum <= 500) return Math.round(eNum);
  const m = String(txt || '').match(/(?:c\/|com|pct|pacote)\s*(\d{1,3})\b|\b(\d{2,3})\s*(?:un|und|unid)\b/i);
  if (m) {
    const n = Number(m[1] || m[2]);
    if (n >= 2 && n <= 500) return n;
  }
  return null;
}

let corrigidosLatexGas = 0;
let enriquecidosGestor = 0;
let comLocalizacao = 0;
let comEspecificacao = 0;

// 1) Atualiza PRODUTOS_INICIAL com dados 100% reais do Gestor
const produtosAtualizados = PRODUTOS_INICIAL.map((p) => {
  const cod = String(p.codigo).trim();
  const c = cad.get(cod);
  const pr = pre.get(cod);
  const e = est.get(cod);
  const s = seo.get(cod);
  const dm = dim.get(cod);
  const si = sit.get(cod);

  const novo = { ...p };
  if (/butterfly/i.test(String(novo.marca || ''))) novo.marca = 'Play Balão';

  if (c) {
    enriquecidosGestor++;
    const descG = String(c.itm_descricao || '').trim();
    const txtFull = `${descG} ${novo.nome || ''}`;

    // Preço vazio real do Gestor
    const pv = Number(pr?.itm_preco || 0);
    if (pv > 0) novo.preco_vazio_override = Math.round(pv * 100) / 100;

    // Quantidade no pacote real (ex.: C/ 12, C/ 25, C/ 50, C/ 100)
    const qPct = extrairQtdPacote(txtFull, e?.itm_embalagem);
    if (qPct && !novo.pacote_qtd) novo.pacote_qtd = `${qPct} un`;

    // Corrige balões de LÁTEX (11", 12", 16", 9", pacotes C/ 12, C/ 25, C/ 50) que estavam errados como FOIL-AR-P ("Somente ar")!
    const ehLatexNoGestor = /l[aá]tex|imp\s*\d+|estamp|c\/\s*(12|25|50|100)|sortido|cristal|perol|chrome|reflex|fashion|satin/i.test(txtFull)
      && !/foil|metaliz|microfoil|bubble|bolha|orbz/i.test(descG);
    const tamStr = String(novo.tamanho || descG);
    if ((ehLatexNoGestor || /c\/\s*(12|25|50)/i.test(novo.nome || '')) && novo.pricing_codigo === 'FOIL-AR-P') {
      corrigidosLatexGas++;
      novo.categoria = /estamp|impress|anivers|cupcake|happy|parab|po[aá]|estrel|cora[cç]|bich|dino|unicorn|natal|pascoa/i.test(txtFull)
        ? 'latex_estampado'
        : 'latex_liso';
      if (/16"|16\b/.test(tamStr)) {
        novo.pricing_codigo = /chrome|reflex/.test(txtFull.toLowerCase()) ? 'LATEX-16-REFLEX' : 'LATEX-16-LISO';
        novo.tempo_sustentacao = '24 a 36 horas (hélio)';
      } else if (/9"|09"|9\b/.test(tamStr)) {
        novo.pricing_codigo = 'LATEX-09-NAC';
        novo.tempo_sustentacao = '8 a 12 horas (hélio)';
      } else if (/5"|05"/.test(tamStr)) {
        novo.pricing_codigo = 'LATEX-05-LISO';
        novo.tempo_sustentacao = 'Somente ar (não flutua)';
      } else {
        novo.pricing_codigo = /chrome|reflex/.test(txtFull.toLowerCase())
          ? 'LATEX-11-REFLEX'
          : (novo.categoria === 'latex_estampado' ? 'LATEX-12-SILK' : 'LATEX-11-LISO');
        novo.tempo_sustentacao = '12 a 18 horas (hélio)';
      }
      if (novo.linha_tipo === 'Metalizado') {
        novo.linha_tipo = novo.categoria === 'latex_estampado' ? 'Látex Estampado' : 'Látex Liso';
      }
    }

    // Enriquece observação com saldo real, localização na loja e especificação técnica do Gestor
    const partesObs = [];
    const saldo = Number(e?.saldo);
    if (Number.isFinite(saldo)) partesObs.push(`Estoque Gestor: ${Math.round(saldo)} ${c.itm_unidade || 'un'}`);
    const loc = String(e?.itm_localizacao || '').trim();
    if (loc && loc !== 'NULL') { partesObs.push(`Loc.: ${loc}`); comLocalizacao++; }
    const spec = String(s?.ITM_Especificacao || s?.ITM_DescricaoCpl || '').trim();
    if (spec && spec !== 'NULL') { partesObs.push(spec.slice(0, 110)); comEspecificacao++; }
    const alt = Number(dm?.itm_altura || 0);
    if (alt > 0 && !novo.tamanho) novo.tamanho = `${Math.round(alt)}cm`;
    if (si?.itm_situacao === 'I') partesObs.push('Inativo no Gestor');

    if (partesObs.length) {
      novo.obs = partesObs.join(' · ');
    }
  }
  return novo;
});

// 2) Calibra custos unitários/pacote REAIS na Central de Pricing a partir de 2. Preços e custos.csv
function mediana(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const custosPorPricing = new Map();
for (const p of produtosAtualizados) {
  if (!p.pricing_codigo) continue;
  const pr = pre.get(String(p.codigo).trim());
  const c = cad.get(String(p.codigo).trim());
  const e = est.get(String(p.codigo).trim());
  const custoRaw = Number(pr?.itm_custo || 0);
  if (custoRaw <= 0) continue;
  const qPct = extrairQtdPacote(`${c?.itm_descricao || ''} ${p.nome || ''}`, e?.itm_embalagem) || 1;
  const custoUn = custoRaw / qPct;
  if (custoUn > 0.03 && custoUn < 250) {
    if (!custosPorPricing.has(p.pricing_codigo)) custosPorPricing.set(p.pricing_codigo, []);
    custosPorPricing.get(p.pricing_codigo).push({ custoUn, custoRaw, qPct });
  }
}

let pricingCalibrados = 0;
const pricingAtualizado = PRICING_INICIAL.map((item) => {
  const amostras = custosPorPricing.get(item.codigo);
  const novo = { ...item };
  if (/butterfly/i.test(String(novo.marca || ''))) novo.marca = 'Play Balão';
  if (amostras && amostras.length >= 2) {
    const medUn = mediana(amostras.map((a) => a.custoUn));
    if (medUn && medUn > 0) {
      const qPct = novo.qtd_pacote || Math.round(mediana(amostras.map((a) => a.qPct)) || 1);
      novo.qtd_pacote = qPct;
      novo.custo_unit = Math.round(medUn * 100) / 100;
      novo.custo_pacote = Math.round(novo.custo_unit * qPct * 100) / 100;
      pricingCalibrados++;
    }
  }
  return novo;
});

// Grava src/catalogo_dados.js atualizado
const outDados = `// Gerado automaticamente do acervo oficial Play Balão (Catálogos + 10 CSVs reais do Gestor + Portfólio Real)
// Total: ${pricingAtualizado.length} linhas de pricing | ${FONTES_INICIAL.length} fontes | ${produtosAtualizados.length} produtos | ${MODELOS_INICIAL.length} decorações

export const PRICING_INICIAL = ${JSON.stringify(pricingAtualizado)};

export const FONTES_INICIAL = ${JSON.stringify(FONTES_INICIAL)};

export const SUSTENTACAO_TABELAS = ${JSON.stringify(SUSTENTACAO_TABELAS)};

export const PRODUTOS_INICIAL = ${JSON.stringify(produtosAtualizados)};

export const MODELOS_INICIAL = ${JSON.stringify(MODELOS_INICIAL)};
`;
fs.writeFileSync(path.resolve('src/catalogo_dados.js'), outDados, 'utf8');

console.log({
  produtosTotal: produtosAtualizados.length,
  enriquecidosComGestor: enriquecidosGestor,
  corrigidosParaGasHelio: corrigidosLatexGas,
  comLocalizacaoLoja: comLocalizacao,
  comEspecificacaoGestor: comEspecificacao,
  linhasPricingCalibradasComCustoReal: pricingCalibrados,
  exemplo232713: produtosAtualizados.find((x) => x.codigo === '232713'),
});
