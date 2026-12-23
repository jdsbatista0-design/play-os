// Gera src/catalogo_dados.js a partir dos 8 lotes consolidados das 176 fotos originais.
import fs from 'node:fs';
import path from 'node:path';

const lotesDir = 'C:/Users/IZI/.gemini/antigravity-cli/brain/bc07911e-0be7-4db7-853d-c95bbcb49517/scratch/cat_lotes';
const paginas = JSON.parse(fs.readFileSync(path.join(lotesDir, 'consolidado_paginas.json'), 'utf8'));
const l8 = JSON.parse(fs.readFileSync(path.join(lotesDir, 'lote8.json'), 'utf8'));
const l7 = JSON.parse(fs.readFileSync(path.join(lotesDir, 'lote7.json'), 'utf8'));

function parseReais(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v || '').replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(?:,|$))/g, '').replace(',', '.');
  const m = s.match(/\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function normTamanho(t) {
  if (!t) return null;
  const s = String(t).trim().replace(/^0(\d)/, '$1');
  return s;
}

function detectarMarcaELinha(marcaPag, tipoLinhaRaw, nomeRaw) {
  const tl = String(tipoLinhaRaw || '').trim();
  const nm = String(nomeRaw || '').trim();
  let marca = 'Butterfly Festas';
  let linha = tl || 'Metalizado';
  let categoria = 'metalizado';

  if (/belbal/i.test(tl)) { marca = 'Belbal'; categoria = 'latex_liso'; }
  else if (/sempertex/i.test(tl)) { marca = 'Sempertex'; categoria = 'latex_liso'; }
  else if (/qualatex/i.test(tl)) { marca = 'Qualatex'; categoria = 'latex_liso'; }
  else if (/s[aã]o\s*roque/i.test(tl)) { marca = 'São Roque'; categoria = 'latex_liso'; }
  else if (/bubble|deco/i.test(tl) || /bubble/i.test(nm)) { marca = 'Butterfly Festas'; categoria = 'bubble'; }
  else if (/orbz/i.test(tl) || /orbz/i.test(nm)) { marca = 'Butterfly Festas'; categoria = 'orbz'; }
  else if (/l[aá]tex/i.test(tl)) { marca = 'Butterfly Festas'; categoria = 'latex_estampado'; }
  else if (/acess[oó]rio|peso/i.test(tl)) { marca = 'Butterfly Festas'; categoria = 'acessorio'; }

  linha = linha
    .replace(/^(Belbal|Sempertex|Qualatex|S[aã]o\s*Roque)\s*[-–]?\s*/i, '')
    .trim();
  if (!linha || /^(Belbal|Sempertex|Qualatex|S[aã]o\s*Roque)$/i.test(linha)) linha = 'Padrão';
  if (/^bubbles?$/i.test(linha)) linha = 'Bubble';
  if (/^metalizado\s+ver[aã]o$/i.test(linha)) linha = 'Metalizado';
  if (/^metalizado\s+ver[aã]o\s+/i.test(linha)) linha = 'Metalizado ' + linha.replace(/^metalizado\s+ver[aã]o\s+/i, '');
  if (/^metalizado\s+figura$/i.test(linha)) linha = 'Metalizado';
  return { marca, linha, categoria };
}

function limparTema(t) {
  if (!t) return null;
  let s = String(t).trim();
  s = s.replace(/^Cat[aá]logo\s+de\s+/i, '');
  s = s.replace(/\s*\(L[aá]tex\)\s*$/i, '');
  s = s.replace(/\s*\(cont\.\)\s*$/i, '');
  if (/^(Neutros|Azuis|Verdes|Rosas|Roxos|Vermelhos|Amarelos|Laranjas|Cinzas|Marrons)\s*-/i.test(s)) {
    return 'Cartela de Cores · ' + s.split('-')[0].trim();
  }
  if (/Fundo do Mar/i.test(s)) return 'Fundo do Mar';
  if (/Animais|Selva/i.test(s)) return 'Animais / Selva';
  if (/Ver[aã]o|Tropical/i.test(s)) return 'Verão / Tropical';
  if (/Alimentos|Doces/i.test(s)) return 'Alimentos e Doces';
  if (/Contos de Fadas|Fantasia/i.test(s)) return 'Contos de Fadas / Fantasia';
  if (/Pastel/i.test(s)) return 'Metalizados Pastel';
  return s;
}

function sustentacaoPadrao(categoria, tamanho) {
  const pol = parseInt(String(tamanho || '').replace(/\D+/g, ''), 10) || 0;
  if (categoria === 'bubble') return '7 a 21 dias (hélio)';
  if (categoria === 'metalizado' || categoria === 'orbz') {
    if (pol > 0 && pol <= 14) return 'Somente ar (não flutua)';
    if (pol >= 17 && pol <= 20) return '3 a 5 dias (hélio)';
    if (pol >= 21) return '5 a 10 dias (hélio)';
    return '3 a 7 dias (hélio)';
  }
  if (categoria === 'latex_liso' || categoria === 'latex_estampado') {
    if (pol > 0 && pol <= 5) return 'Somente ar (<1h no hélio)';
    if (pol === 7) return 'Em média 7h (hélio)';
    if (pol === 9) return 'Em média 10h (hélio)';
    if (pol === 11 || pol === 12) return '12h a 24h c/ Hi-Float';
    if (pol === 14) return 'Em média 24h (hélio)';
    if (pol === 16) return '+ de 30h (hélio)';
    if (pol === 18) return '+ de 36h (hélio)';
    if (pol >= 24) return '2 a 5 dias (hélio)';
  }
  return null;
}

function mapearPricingCodigo(categoria, marca, linha, tamanho) {
  const pol = parseInt(String(tamanho || '').replace(/\D+/g, ''), 10) || 0;
  const ln = String(linha || '').toLowerCase();
  if (categoria === 'bubble') {
    if (pol >= 24) return 'BUB-24-DECO';
    return 'BUB-20-DECO';
  }
  if (categoria === 'orbz') return 'FOIL-ORBZ';
  if (categoria === 'metalizado') {
    if (pol <= 14) return 'FOIL-AR-P';
    if (pol <= 20) return 'FOIL-18-20';
    return 'FOIL-21-50';
  }
  if (categoria === 'latex_liso' || categoria === 'latex_estampado') {
    if (pol <= 5) return 'LATEX-05-LISO';
    if (pol === 7) return /chrome|glossy|reflex|metallic/.test(ln) ? 'LATEX-07-CHROME' : 'LATEX-07-LISO';
    if (pol === 9) return 'LATEX-09-NAC';
    if (pol === 11 || pol === 12) {
      if (categoria === 'latex_estampado') return 'LATEX-11-DEC';
      if (/chrome|glossy|reflex|metallic/.test(ln)) return 'LATEX-11-REFLEX';
      if (/silk|perolado/.test(ln)) return 'LATEX-12-SILK';
      return 'LATEX-11-LISO';
    }
    if (pol === 14) return 'LATEX-16-LISO';
    if (pol === 16) {
      if (/reflex|chrome|glossy|metallic/.test(ln)) return 'LATEX-16-REFLEX';
      if (/silk|perolado/.test(ln)) return 'LATEX-16-SILK';
      return 'LATEX-16-LISO';
    }
    if (pol === 24) {
      if (/reflex|glossy|chrome/.test(ln)) return 'LATEX-24-REFLEX';
      if (/silk|perolado/.test(ln)) return 'LATEX-24-SILK';
      return 'LATEX-24-LISO';
    }
    if (pol === 30) return 'LATEX-30-LISO';
    if (pol >= 36) return marca === 'São Roque' ? 'LATEX-36-NAC' : 'LATEX-36-LISO';
  }
  return null;
}

// 1) PRODUTOS ÚNICOS (1.323 SKUs sem duplicidade, preservando página/posição para recorte de foto)
const prodMap = new Map();
for (const p of paginas) {
  if (!['catalogo_grade_produtos', 'catalogo_cores_marca'].includes(p.categoria_pagina)) continue;
  const itens = Array.isArray(p.itens) ? p.itens : [];
  itens.forEach((it, idx) => {
    if (!it || typeof it !== 'object' || !it.codigo) return;
    const codigo = String(it.codigo).trim();
    const esg = Boolean(it.esgotado || String(it.status || '').toUpperCase() === 'ESGOTADO');
    const tam = normTamanho(it.tamanho);
    const { marca, linha, categoria } = detectarMarcaELinha(p.marca, it.tipo_linha, it.nome);
    const temaLimpo = limparTema(p.tema_ou_linha);

    if (prodMap.has(codigo)) {
      const prev = prodMap.get(codigo);
      if (temaLimpo && !prev.temas.includes(temaLimpo)) prev.temas.push(temaLimpo);
      if (esg) prev.esgotado = 1;
      if (!prev.cor && it.cor) prev.cor = String(it.cor).trim();
      // Se antes era cartela e agora tem grade de foto individual, prefere a página de grade para recorte
      if (prev.origem_cat !== 'catalogo_grade_produtos' && p.categoria_pagina === 'catalogo_grade_produtos') {
        prev.pagina_origem = p.arquivo;
        prev.origem_cat = p.categoria_pagina;
        prev.orientacao = p.orientacao || 'normal';
        prev.layout_grade = p.layout_grade || '';
        prev.idx_pagina = idx;
        prev.total_pagina = itens.length;
      }
      return;
    }

    prodMap.set(codigo, {
      codigo,
      nome: String(it.nome || '').trim(),
      categoria,
      marca,
      linha_tipo: linha,
      temas: temaLimpo ? [temaLimpo] : [],
      cor: it.cor ? String(it.cor).trim() : null,
      tamanho: tam,
      pacote_qtd: it.pacote_qtd != null ? String(it.pacote_qtd) : null,
      pricing_codigo: mapearPricingCodigo(categoria, marca, linha, tam),
      tempo_sustentacao: sustentacaoPadrao(categoria, tam),
      esgotado: esg ? 1 : 0,
      pagina_origem: p.arquivo,
      origem_cat: p.categoria_pagina,
      orientacao: p.orientacao || 'normal',
      layout_grade: p.layout_grade || '',
      idx_pagina: idx,
      total_pagina: itens.length,
    });
  });
}

const PRODUTOS_INICIAL = [...prodMap.values()].sort((a, b) => a.codigo.localeCompare(b.codigo));

// 2) CENTRAL DE PRICING OFICIAL (20 tabelas extraídas das fotos IMG_7425–7450)
const PRICING_INICIAL = [
  // Látex unitário (Ar vs Gás vs Vazio) — IMG_7425 + IMG_7430
  { codigo: 'LATEX-05-LISO', grupo: 'latex_unitario', subgrupo: 'Látex Liso', marca: 'Importado / Nacional', linha_tipo: 'Liso / Candy', tamanho: '5"', nome: 'Balão Látex 5" Liso / Candy', unidade: 'un', custo_unit: 0.30, gas_litros_un: 0, preco_ar: 1.50, preco_gas: null, preco_vazio: 0.60, tempo_sustentacao: 'Somente ar (<1h no hélio)' },
  { codigo: 'LATEX-05-REFLEX', grupo: 'latex_unitario', subgrupo: 'Látex Especial', marca: 'Importado / Nacional', linha_tipo: 'Chrome / Glossy / Reflex / Metallic', tamanho: '5"', nome: 'Balão Látex 5" Chrome / Glossy / Reflex', unidade: 'un', custo_unit: 0.65, gas_litros_un: 0, preco_ar: 2.20, preco_gas: null, preco_vazio: 1.20, tempo_sustentacao: 'Somente ar (<1h no hélio)' },
  { codigo: 'LATEX-07-LISO', grupo: 'latex_unitario', subgrupo: 'Látex Liso', marca: 'Importado / Nacional', linha_tipo: 'Liso', tamanho: '7"', nome: 'Balão Látex 7" (c/ fitilho, Hi-Float, Shine)', unidade: 'un', custo_unit: 0.45, gas_litros_un: 5, preco_ar: 1.80, preco_gas: 5.57, preco_vazio: 0.80, tempo_sustentacao: 'Em média 7 horas' },
  { codigo: 'LATEX-07-CHROME', grupo: 'latex_unitario', subgrupo: 'Látex Especial', marca: 'Qualatex / Belbal', linha_tipo: 'Chrome / Glossy', tamanho: '7"', nome: 'Balão Látex 7" Chrome (c/ fitilho, Hi-Float, Shine)', unidade: 'un', custo_unit: 0.90, gas_litros_un: 5, preco_ar: 2.60, preco_gas: 6.93, preco_vazio: 1.80, tempo_sustentacao: 'Em média 7 horas' },
  { codigo: 'LATEX-09-NAC', grupo: 'latex_unitario', subgrupo: 'Látex Nacional', marca: 'São Roque / Nacional', linha_tipo: 'Uniq Nacional', tamanho: '9"', nome: 'Balão Látex 9" Uniq Nacional (c/ fitilho, Hi-Float, Shine)', unidade: 'un', custo_unit: 0.55, gas_litros_un: 7, preco_ar: 2.00, preco_gas: 7.10, preco_vazio: 1.00, tempo_sustentacao: 'Em média 10 horas' },
  { codigo: 'LATEX-11-LISO', grupo: 'latex_unitario', subgrupo: 'Látex Importado', marca: 'Qualatex / Belbal / Sempertex', linha_tipo: 'Liso / Perolado / Metálico', tamanho: '11"', nome: 'Balão Látex 11" Liso / Coração (c/ fitilho, Hi-Float, Shine)', unidade: 'un', custo_unit: 0.95, gas_litros_un: 15, preco_ar: 3.00, preco_gas: 13.13, preco_vazio: 1.90, tempo_sustentacao: '12h a 24h c/ Hi-Float' },
  { codigo: 'LATEX-11-REFLEX', grupo: 'latex_unitario', subgrupo: 'Látex Especial', marca: 'Qualatex / Belbal / Sempertex', linha_tipo: 'Reflex / Glossy / Chrome', tamanho: '11"', nome: 'Balão Látex 11"/12" Reflex / Glossy / Chrome', unidade: 'un', custo_unit: 1.90, gas_litros_un: 15, preco_ar: 5.50, preco_gas: 15.20, preco_vazio: 3.30, tempo_sustentacao: '22h a 26h c/ Hi-Float' },
  { codigo: 'LATEX-12-SILK', grupo: 'latex_unitario', subgrupo: 'Látex Especial', marca: 'Sempertex', linha_tipo: 'Perolado Silk', tamanho: '12"', nome: 'Balão Látex 12" Perolado Silk', unidade: 'un', custo_unit: 1.60, gas_litros_un: 15, preco_ar: 4.50, preco_gas: 14.84, preco_vazio: 3.30, tempo_sustentacao: '16h a 18h c/ Hi-Float' },
  { codigo: 'LATEX-11-DEC', grupo: 'latex_unitario', subgrupo: 'Látex Estampado', marca: 'Qualatex / Sempertex', linha_tipo: 'Decorado / Superagate', tamanho: '11"', nome: 'Balão Látex 11" Decorado / Superagate', unidade: 'un', custo_unit: 1.60, gas_litros_un: 15, preco_ar: 4.50, preco_gas: 14.84, preco_vazio: 3.30, tempo_sustentacao: '18h a 24h c/ Hi-Float' },
  { codigo: 'LATEX-11-CONF', grupo: 'latex_unitario', subgrupo: 'Látex Especial', marca: 'Importado', linha_tipo: 'Com Confete', tamanho: '11"', nome: 'Balão Látex 11" com Confete', unidade: 'un', custo_unit: 2.50, gas_litros_un: 15, preco_ar: 7.50, preco_gas: 19.88, preco_vazio: null, tempo_sustentacao: '12h a 18h' },
  { codigo: 'LATEX-11-DEC-CONF', grupo: 'latex_unitario', subgrupo: 'Látex Especial', marca: 'Importado', linha_tipo: 'Decorado c/ Confete', tamanho: '11"', nome: 'Balão Látex 11" Decorado com Confete', unidade: 'un', custo_unit: 3.20, gas_litros_un: 15, preco_ar: 9.00, preco_gas: 23.30, preco_vazio: null, tempo_sustentacao: '12h a 18h' },
  { codigo: 'LATEX-11-DUPLO', grupo: 'latex_duplo', subgrupo: 'Látex Duplo', marca: 'Importado', linha_tipo: 'Liso c/ Reflex ou Chrome dentro', tamanho: '11"/12"', nome: 'Balão Látex 11"/12" Duplo (c/ Reflex/Chrome dentro)', unidade: 'un', custo_unit: 2.60, gas_litros_un: 15, preco_ar: 6.50, preco_gas: 16.10, preco_vazio: null, tempo_sustentacao: '18h a 24h' },
  { codigo: 'LATEX-15-MOUSE', grupo: 'latex_unitario', subgrupo: 'Látex Especial', marca: 'Qualatex', linha_tipo: 'Mousehead (Orelha de Rato)', tamanho: '15"', nome: 'Balão Látex 15" Mousehead (Orelha de Rato)', unidade: 'un', custo_unit: 3.50, gas_litros_un: 28, preco_ar: 9.50, preco_gas: 25.10, preco_vazio: 6.92, tempo_sustentacao: '18h a 24h' },
  { codigo: 'LATEX-16-LISO', grupo: 'latex_unitario', subgrupo: 'Látex Importado', marca: 'Qualatex / Sempertex', linha_tipo: 'Liso', tamanho: '16"', nome: 'Balão Látex 16" Liso', unidade: 'un', custo_unit: 2.50, gas_litros_un: 42, preco_ar: 8.00, preco_gas: 29.60, preco_vazio: 4.85, tempo_sustentacao: '+ de 30 horas' },
  { codigo: 'LATEX-16-SILK', grupo: 'latex_unitario', subgrupo: 'Látex Especial', marca: 'Sempertex', linha_tipo: 'Perolado Silk', tamanho: '16"', nome: 'Balão Látex 16" Perolado Silk', unidade: 'un', custo_unit: 5.20, gas_litros_un: 42, preco_ar: 13.00, preco_gas: 32.30, preco_vazio: 10.70, tempo_sustentacao: '+ de 30 horas' },
  { codigo: 'LATEX-16-REFLEX', grupo: 'latex_unitario', subgrupo: 'Látex Especial', marca: 'Sempertex', linha_tipo: 'Reflex', tamanho: '16"', nome: 'Balão Látex 16" Reflex', unidade: 'un', custo_unit: 7.00, gas_litros_un: 42, preco_ar: 17.00, preco_gas: 35.00, preco_vazio: 14.30, tempo_sustentacao: '+ de 30 horas' },
  { codigo: 'LATEX-16-CONF', grupo: 'latex_unitario', subgrupo: 'Látex Especial', marca: 'Importado', linha_tipo: 'Com Confete', tamanho: '16"', nome: 'Balão Látex 16" com Confete', unidade: 'un', custo_unit: 4.50, gas_litros_un: 42, preco_ar: 12.00, preco_gas: 39.50, preco_vazio: null, tempo_sustentacao: '+ de 24 horas' },
  { codigo: 'LATEX-16-DUPLO', grupo: 'latex_duplo', subgrupo: 'Látex Duplo', marca: 'Importado', linha_tipo: '16" c/ 11" ou 14" dentro', tamanho: '16"', nome: 'Balão Látex 16" Duplo (c/ 11" ou 14" dentro)', unidade: 'un', custo_unit: 4.00, gas_litros_un: 42, preco_ar: 11.00, preco_gas: 35.00, preco_vazio: null, tempo_sustentacao: '+ de 30 horas' },
  { codigo: 'LATEX-17-CTI', grupo: 'latex_unitario', subgrupo: 'Látex Especial', marca: 'CTI', linha_tipo: 'Bubble Látex / Pavão', tamanho: '17"/18"', nome: 'Balão 17" CTI (Bubble Látex) / 18" Pavão', unidade: 'un', custo_unit: 5.00, gas_litros_un: 56, preco_ar: 12.00, preco_gas: 35.00, preco_vazio: null, tempo_sustentacao: '+ de 36 horas' },
  { codigo: 'LATEX-24-LISO', grupo: 'latex_unitario', subgrupo: 'Látex Gigante', marca: 'Importado', linha_tipo: 'Liso / Decorado', tamanho: '24"', nome: 'Balão Látex 24" Liso / Decorado', unidade: 'un', custo_unit: 12.00, gas_litros_un: 142, preco_ar: 25.00, preco_gas: 89.90, preco_vazio: null, tempo_sustentacao: '2 a 4 dias' },
  { codigo: 'LATEX-24-SILK', grupo: 'latex_unitario', subgrupo: 'Látex Gigante', marca: 'Sempertex', linha_tipo: 'Perolado Silk', tamanho: '24"', nome: 'Balão Látex 24" Perolado Silk', unidade: 'un', custo_unit: 15.00, gas_litros_un: 142, preco_ar: 30.00, preco_gas: 98.00, preco_vazio: null, tempo_sustentacao: '2 a 4 dias' },
  { codigo: 'LATEX-24-REFLEX', grupo: 'latex_unitario', subgrupo: 'Látex Gigante', marca: 'Sempertex / Belbal', linha_tipo: 'Glossy / Reflex', tamanho: '24"', nome: 'Balão Látex 24" Glossy / Reflex', unidade: 'un', custo_unit: 18.00, gas_litros_un: 142, preco_ar: 35.00, preco_gas: 107.00, preco_vazio: null, tempo_sustentacao: '2 a 4 dias' },
  { codigo: 'LATEX-30-LISO', grupo: 'latex_unitario', subgrupo: 'Látex Gigante', marca: 'Qualatex', linha_tipo: 'Liso / Metálico / Perolado', tamanho: '30"', nome: 'Balão Látex 30" Liso / Metálico / Perolado', unidade: 'un', custo_unit: 22.00, gas_litros_un: 226, preco_ar: 42.00, preco_gas: 136.70, preco_vazio: null, tempo_sustentacao: '3 a 5 dias' },
  { codigo: 'LATEX-30-AGATE', grupo: 'latex_unitario', subgrupo: 'Látex Gigante', marca: 'Qualatex', linha_tipo: 'Superagate', tamanho: '30"', nome: 'Balão Látex 30" Superagate', unidade: 'un', custo_unit: 28.00, gas_litros_un: 226, preco_ar: 52.00, preco_gas: 159.20, preco_vazio: null, tempo_sustentacao: '3 a 5 dias' },
  { codigo: 'LATEX-36-LISO', grupo: 'latex_unitario', subgrupo: 'Látex Gigante', marca: 'Qualatex', linha_tipo: 'Liso / Perolado', tamanho: '36"', nome: 'Balão Látex 36" Liso / Perolado', unidade: 'un', custo_unit: 38.00, gas_litros_un: 425, preco_ar: 65.00, preco_gas: 233.00, preco_vazio: null, tempo_sustentacao: '3 a 5 dias' },
  { codigo: 'LATEX-36-NAC', grupo: 'latex_unitario', subgrupo: 'Látex Nacional', marca: 'São Roque', linha_tipo: 'Nacional 36"', tamanho: '36"', nome: 'Balão Látex 36" São Roque Nacional', unidade: 'un', custo_unit: 34.00, gas_litros_un: 425, preco_ar: 60.00, preco_gas: 227.60, preco_vazio: null, tempo_sustentacao: '3 a 5 dias' },
  { codigo: 'LATEX-36-CONF', grupo: 'latex_unitario', subgrupo: 'Látex Gigante', marca: 'Qualatex', linha_tipo: 'Liso c/ Confete', tamanho: '36"', nome: 'Balão Látex 36" Liso com Confete', unidade: 'un', custo_unit: 44.00, gas_litros_un: 425, preco_ar: 75.00, preco_gas: 245.60, preco_vazio: null, tempo_sustentacao: '3 a 5 dias' },
  { codigo: 'LATEX-36-COR', grupo: 'latex_unitario', subgrupo: 'Látex Gigante', marca: 'Importado', linha_tipo: 'Coração 36"', tamanho: '36"', nome: 'Balão 36" Coração (gás hélio, fitilho, Hi-Float, Shine)', unidade: 'un', custo_unit: 25.00, gas_litros_un: 220, preco_ar: 45.00, preco_gas: 116.00, preco_vazio: null, tempo_sustentacao: '2 a 4 dias' },
  { codigo: 'LATEX-260-LISO', grupo: 'latex_unitario', subgrupo: 'Modelagem', marca: 'Qualatex / Sempertex', linha_tipo: '260 / 360', tamanho: '260"', nome: 'Balão Canudo 260" Liso / Cromado', unidade: 'un', custo_unit: 0.45, gas_litros_un: 0, preco_ar: 2.00, preco_gas: null, preco_vazio: 0.90, tempo_sustentacao: 'Somente ar' },

  // Deco Bubble 20" / 24" / Takahara — IMG_7431, IMG_7432, IMG_7444
  { codigo: 'BUB-20-DECO', grupo: 'bubble_deco', subgrupo: 'Deco Bubble 20"', marca: 'Qualatex', linha_tipo: 'Deco Bubble + 11" Liso/Dec', tamanho: '20"', nome: 'Deco Bubble 20" + Látex 11" dentro (fitilho)', unidade: 'un', custo_unit: 11.00, gas_litros_un: 35, preco_ar: 44.00, preco_gas: 44.00, preco_vazio: null, tempo_sustentacao: '7 a 21 dias' },
  { codigo: 'BUB-20-REFLEX', grupo: 'bubble_deco', subgrupo: 'Deco Bubble 20"', marca: 'Qualatex', linha_tipo: 'Deco Bubble + 11" Reflex/Agate ou 3x 5"', tamanho: '20"', nome: 'Deco Bubble 20" + 11" Reflex/Chrome/Agate ou 3x 5"', unidade: 'un', custo_unit: 13.00, gas_litros_un: 35, preco_ar: 44.00, preco_gas: 49.40, preco_vazio: null, tempo_sustentacao: '7 a 21 dias' },
  { codigo: 'BUB-20-LETRA', grupo: 'bubble_deco', subgrupo: 'Deco Bubble 20"', marca: 'Qualatex', linha_tipo: 'Deco Bubble + Letra/Número 14"', tamanho: '20"', nome: 'Deco Bubble 20" + Letra ou Número 14" dentro', unidade: 'un', custo_unit: 15.00, gas_litros_un: 35, preco_ar: 49.00, preco_gas: 55.70, preco_vazio: null, tempo_sustentacao: '7 a 21 dias' },
  { codigo: 'BUB-24-DECO', grupo: 'bubble_deco', subgrupo: 'Deco Bubble 24"', marca: 'Qualatex', linha_tipo: 'Deco Bubble 24" Liso + 11" dentro', tamanho: '24"', nome: 'Deco Bubble 24" Liso + Látex 11" dentro', unidade: 'un', custo_unit: 18.00, gas_litros_un: 65, preco_ar: 55.00, preco_gas: 76.40, preco_vazio: null, tempo_sustentacao: '10 a 25 dias' },
  { codigo: 'BUB-24-DEC-11', grupo: 'bubble_deco', subgrupo: 'Deco Bubble 24"', marca: 'Qualatex', linha_tipo: 'Deco Bubble 24" Decorado + 11"/16"', tamanho: '24"', nome: 'Deco Bubble 24" Decorado + 11"/16" dentro', unidade: 'un', custo_unit: 16.00, gas_litros_un: 65, preco_ar: 49.00, preco_gas: 66.50, preco_vazio: null, tempo_sustentacao: '10 a 25 dias' },
  { codigo: 'BUB-24-16', grupo: 'bubble_deco', subgrupo: 'Deco Bubble 24"', marca: 'Qualatex', linha_tipo: 'Deco Bubble 24" Liso + 16" ou Coração 11"', tamanho: '24"', nome: 'Deco Bubble 24" Liso + 16" (Liso/Reflex) ou Coração 11"', unidade: 'un', custo_unit: 19.00, gas_litros_un: 65, preco_ar: 58.00, preco_gas: 79.10, preco_vazio: null, tempo_sustentacao: '10 a 25 dias' },
  { codigo: 'BUB-24-10B5', grupo: 'bubble_deco', subgrupo: 'Deco Bubble 24"', marca: 'Qualatex', linha_tipo: 'Deco Bubble 24" Liso + 10x 5"', tamanho: '24"', nome: 'Deco Bubble 24" Liso + 10 balões 5" dentro', unidade: 'un', custo_unit: 21.00, gas_litros_un: 65, preco_ar: 65.00, preco_gas: 89.00, preco_vazio: null, tempo_sustentacao: '10 a 25 dias' },
  { codigo: 'BUB-24-15B5', grupo: 'bubble_deco', subgrupo: 'Deco Bubble 24"', marca: 'Qualatex', linha_tipo: 'Deco Bubble 24" Liso + 15x 5"', tamanho: '24"', nome: 'Deco Bubble 24" Liso + 15 balões 5" dentro', unidade: 'un', custo_unit: 23.00, gas_litros_un: 65, preco_ar: 72.00, preco_gas: 99.98, preco_vazio: null, tempo_sustentacao: '10 a 25 dias' },
  { codigo: 'BUB-24-LETRA', grupo: 'bubble_deco', subgrupo: 'Deco Bubble 24"', marca: 'Qualatex', linha_tipo: 'Deco Bubble 24" Liso + Letra/Número 14"', tamanho: '24"', nome: 'Deco Bubble 24" Liso + Letra/Número 14" dentro', unidade: 'un', custo_unit: 22.00, gas_litros_un: 65, preco_ar: 68.00, preco_gas: 95.30, preco_vazio: null, tempo_sustentacao: '10 a 25 dias' },
  { codigo: 'BUB-24-TAKA-10B5', grupo: 'bubble_deco', subgrupo: 'Deco Bubble Takahara 24"', marca: 'Takahara', linha_tipo: 'Takahara 24" + 10x 5" ou 11"', tamanho: '24"', nome: 'Deco Bubble 24" Takahara + 10x 5" ou 1x 11" dentro', unidade: 'un', custo_unit: 22.00, gas_litros_un: 65, preco_ar: null, preco_gas: 90.80, preco_vazio: null, tempo_sustentacao: '10 a 25 dias' },
  { codigo: 'BUB-24-TAKA-16', grupo: 'bubble_deco', subgrupo: 'Deco Bubble Takahara 24"', marca: 'Takahara', linha_tipo: 'Takahara 24" + 16" Liso/Silk/Reflex', tamanho: '24"', nome: 'Deco Bubble 24" Takahara + 16" (Liso R$94,40 / Silk R$97,10 / Reflex R$102,50)', unidade: 'un', custo_unit: 24.00, gas_litros_un: 65, preco_ar: null, preco_gas: 94.40, preco_vazio: null, tempo_sustentacao: '10 a 25 dias' },
  { codigo: 'BUB-24-TAKA-24', grupo: 'bubble_deco', subgrupo: 'Deco Bubble Takahara 24"', marca: 'Takahara', linha_tipo: 'Takahara 24" + 24" dentro', tamanho: '24"', nome: 'Deco Bubble 24" Takahara + 24" dentro (Liso R$116 / Reflex R$129,50)', unidade: 'un', custo_unit: 30.00, gas_litros_un: 75, preco_ar: null, preco_gas: 116.00, preco_vazio: null, tempo_sustentacao: '10 a 25 dias' },
  { codigo: 'BUB-ENCH-20', grupo: 'bubble_deco', subgrupo: 'Somente Enchimento Bubble', marca: 'Qualatex', linha_tipo: 'Enchimento sem balão', tamanho: '20"/22"', nome: 'Somente Enchimento Deco Bubble 20" / Bubble 22" (sem balão)', unidade: 'un', custo_unit: 6.00, gas_litros_un: 35, preco_ar: 10.00, preco_gas: 20.60, preco_vazio: null, tempo_sustentacao: '7 a 21 dias' },
  { codigo: 'BUB-ENCH-24', grupo: 'bubble_deco', subgrupo: 'Somente Enchimento Bubble', marca: 'Qualatex', linha_tipo: 'Enchimento sem balão', tamanho: '24"', nome: 'Somente Enchimento Deco Bubble 24" / Duplo 24" (sem balão)', unidade: 'un', custo_unit: 10.00, gas_litros_un: 65, preco_ar: 10.00, preco_gas: 26.00, preco_vazio: null, tempo_sustentacao: '10 a 25 dias' },

  // Bolha Chinesa (Ar vs Gás) — IMG_7433, IMG_7434
  { codigo: 'BOLHA-10', grupo: 'bolha_chinesa', subgrupo: 'Bolha Chinesa', marca: 'Bolha Chinesa', linha_tipo: 'Bolha Transparente', tamanho: '10"', nome: 'Balão Bolha 10" (puro / c/ fitilho)', unidade: 'un', custo_unit: 3.14, gas_litros_un: 20, preco_ar: 17.00, preco_gas: 28.25, preco_vazio: 3.14, tempo_sustentacao: '3 a 7 dias' },
  { codigo: 'BOLHA-13-COMP', grupo: 'bolha_chinesa', subgrupo: 'Bolha Chinesa', marca: 'Bolha Chinesa', linha_tipo: 'Bolha + Confete/3x 5"', tamanho: '13"', nome: 'Balão Bolha 13" + Confete/Glitter ou 3x 5" (sem base)', unidade: 'un', custo_unit: 4.50, gas_litros_un: 25, preco_ar: 26.00, preco_gas: 32.30, preco_vazio: null, tempo_sustentacao: '3 a 7 dias' },
  { codigo: 'BOLHA-18', grupo: 'bolha_chinesa', subgrupo: 'Bolha Chinesa', marca: 'Bolha Chinesa', linha_tipo: 'Bolha 18" Pura / c/ 16"', tamanho: '18"', nome: 'Balão Bolha 18" (puro ou c/ balão 16" dentro)', unidade: 'un', custo_unit: 5.50, gas_litros_un: 35, preco_ar: 35.00, preco_gas: 32.30, preco_vazio: null, tempo_sustentacao: '5 a 10 dias' },
  { codigo: 'BOLHA-18-COMP', grupo: 'bolha_chinesa', subgrupo: 'Bolha Chinesa', marca: 'Bolha Chinesa', linha_tipo: 'Bolha 18" c/ Confete / 6x 5" / Coração', tamanho: '18"', nome: 'Balão Bolha 18" + Confete/Glitter ou 6x 5" ou Coração 9"', unidade: 'un', custo_unit: 8.00, gas_litros_un: 35, preco_ar: 49.00, preco_gas: 49.67, preco_vazio: null, tempo_sustentacao: '5 a 10 dias' },
  { codigo: 'BOLHA-40CM', grupo: 'bolha_chinesa', subgrupo: 'Bolha Chinesa', marca: 'Bolha Chinesa', linha_tipo: 'Bolha 30(40) cm', tamanho: '30(40)cm', nome: 'Balão Bolha 30(40) cm (puro / c/ confete R$48,77 gás / R$49,40 ar)', unidade: 'un', custo_unit: 7.00, gas_litros_un: 45, preco_ar: 38.60, preco_gas: 39.96, preco_vazio: null, tempo_sustentacao: '5 a 10 dias' },
  { codigo: 'BOLHA-50CM', grupo: 'bolha_chinesa', subgrupo: 'Bolha Chinesa', marca: 'Bolha Chinesa', linha_tipo: 'Bolha 50 cm', tamanho: '50cm', nome: 'Balão Bolha 50 cm (puro / c/ confete R$59,93 gás / R$59,30 ar)', unidade: 'un', custo_unit: 9.00, gas_litros_un: 65, preco_ar: 57.50, preco_gas: 50.30, preco_vazio: null, tempo_sustentacao: '7 a 14 dias' },
  { codigo: 'BOLHA-70CM', grupo: 'bolha_chinesa', subgrupo: 'Bolha Chinesa', marca: 'Bolha Chinesa', linha_tipo: 'Bolha 70 cm', tamanho: '70cm', nome: 'Balão Bolha 70 cm (puro / c/ confete R$121,40 / c/ 36" R$138,50)', unidade: 'un', custo_unit: 18.00, gas_litros_un: 150, preco_ar: 75.00, preco_gas: 106.37, preco_vazio: null, tempo_sustentacao: '7 a 14 dias' },
  { codigo: 'BOLHA-PRESENTE', grupo: 'bolha_chinesa', subgrupo: 'Bolha Presente', marca: 'Bolha Chinesa', linha_tipo: 'Bolha Presente 30(40)cm', tamanho: '30(40)cm', nome: 'Bolha 30(40) Presente + base 8x 5" + papel seda (presente do cliente)', unidade: 'un', custo_unit: 15.00, gas_litros_un: 0, preco_ar: 71.00, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Somente ar' },

  // Enchimento de Metalizados (Foil) — Ar vs Gás (NÃO inclui o balão) — IMG_7434, IMG_7435
  { codigo: 'FOIL-AR-P', grupo: 'foil_enchimento', subgrupo: 'Enchimento Foil (sem balão)', marca: 'Qualatex / Anagram / Grabo / Flexmetal', linha_tipo: 'Foil Pequeno', tamanho: '4" a 14"', nome: 'Enchimento Foil 4", 9" e 14" (somente ar, sem balão)', unidade: 'un', custo_unit: 0.30, gas_litros_un: 0, preco_ar: 1.50, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Somente ar (não flutua)' },
  { codigo: 'FOIL-18-20', grupo: 'foil_enchimento', subgrupo: 'Enchimento Foil (sem balão)', marca: 'Qualatex / Anagram / Grabo / Flexmetal', linha_tipo: 'Foil 18" a 20"', tamanho: '18" a 20"', nome: 'Enchimento Foil 18" a 20" (sem balão)', unidade: 'un', custo_unit: 2.50, gas_litros_un: 15, preco_ar: 6.00, preco_gas: 11.24, preco_vazio: null, tempo_sustentacao: '3 a 5 dias' },
  { codigo: 'FOIL-21-50', grupo: 'foil_enchimento', subgrupo: 'Enchimento Foil (sem balão)', marca: 'Qualatex / Anagram / Grabo / Flexmetal', linha_tipo: 'Foil 21" a 50" (Shape)', tamanho: '21" a 50"', nome: 'Enchimento Foil 21" a 50" (sem balão)', unidade: 'un', custo_unit: 6.50, gas_litros_un: 42, preco_ar: 10.00, preco_gas: 26.00, preco_vazio: null, tempo_sustentacao: '5 a 10 dias' },
  { codigo: 'FOIL-NUM-24-40', grupo: 'foil_enchimento', subgrupo: 'Enchimento Foil (sem balão)', marca: 'Qualatex / Anagram / Grabo', linha_tipo: 'Números e Letras 24" a 40"', tamanho: '24" a 40"', nome: 'Enchimento Foil Número ou Letra 24" a 40" (sem balão)', unidade: 'un', custo_unit: 7.50, gas_litros_un: 45, preco_ar: 10.00, preco_gas: 29.60, preco_vazio: null, tempo_sustentacao: '5 a 10 dias' },
  { codigo: 'FOIL-NUM-64', grupo: 'foil_enchimento', subgrupo: 'Enchimento Foil (sem balão)', marca: 'Importado', linha_tipo: 'Número 64"', tamanho: '64"', nome: 'Enchimento Número 64" (sem balão)', unidade: 'un', custo_unit: 10.00, gas_litros_un: 65, preco_ar: 15.00, preco_gas: 37.70, preco_vazio: null, tempo_sustentacao: '5 a 10 dias' },
  { codigo: 'FOIL-ORBZ', grupo: 'foil_enchimento', subgrupo: 'Enchimento Foil (sem balão)', marca: 'Anagram / Qualatex', linha_tipo: 'Orbz / Esfera / Square', tamanho: '18"/22"', nome: 'Enchimento Orbz / Esfera / Square (sem balão)', unidade: 'un', custo_unit: 5.50, gas_litros_un: 35, preco_ar: 10.00, preco_gas: 24.20, preco_vazio: null, tempo_sustentacao: '5 a 14 dias' },
  { codigo: 'FOIL-32-36-EST', grupo: 'foil_enchimento', subgrupo: 'Enchimento Foil (sem balão)', marca: 'Qualatex / Anagram', linha_tipo: 'Coração 32" / Meia-Lua 35" / Estrela 36"', tamanho: '32" a 36"', nome: 'Enchimento Foil Coração 32" / Meia-Lua 35" / Estrela 36"', unidade: 'un', custo_unit: 9.00, gas_litros_un: 55, preco_ar: 10.00, preco_gas: 35.00, preco_vazio: null, tempo_sustentacao: '7 a 14 dias' },
  { codigo: 'FOIL-36-COR-RED', grupo: 'foil_enchimento', subgrupo: 'Enchimento Foil (sem balão)', marca: 'Qualatex / Anagram', linha_tipo: 'Coração 36" / Redondo 36"', tamanho: '36"', nome: 'Enchimento Foil Coração 36" ou Redondo 36"', unidade: 'un', custo_unit: 13.00, gas_litros_un: 80, preco_ar: 10.00, preco_gas: 49.40, preco_vazio: null, tempo_sustentacao: '7 a 14 dias' },
  { codigo: 'FOIL-AIRWALKER', grupo: 'foil_enchimento', subgrupo: 'Enchimento Foil Especial', marca: 'Anagram', linha_tipo: 'Air Walker', tamanho: 'Air Walker', nome: 'Enchimento Balão Air Walker (Gás Hélio + Ar)', unidade: 'un', custo_unit: 22.00, gas_litros_un: 120, preco_ar: null, preco_gas: 80.00, preco_vazio: null, tempo_sustentacao: '7 a 14 dias' },
  { codigo: 'FOIL-DINO-3D', grupo: 'foil_enchimento', subgrupo: 'Enchimento Foil Especial', marca: 'Importado', linha_tipo: 'Dinossauro 3D / Peixe RC', tamanho: '3D', nome: 'Enchimento Dinossauro 3D ou Peixe/Tubarão Controle Remoto', unidade: 'un', custo_unit: 14.00, gas_litros_un: 85, preco_ar: null, preco_gas: 53.00, preco_vazio: null, tempo_sustentacao: '5 a 10 dias' },

  // Topo de Bolo — IMG_7430, IMG_7431
  { codigo: 'TOPO-L5-SIMP', grupo: 'topo_bolo', subgrupo: 'Topo de Bolo', marca: 'Butterfly Festas', linha_tipo: 'Látex 5" Simples', tamanho: '5"', nome: 'Topo de Bolo Látex 5" Simples + vareta peq. (sem personaliz.)', unidade: 'un', custo_unit: 3.50, gas_litros_un: 0, preco_ar: 17.00, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Ar' },
  { codigo: 'TOPO-L5-CONF', grupo: 'topo_bolo', subgrupo: 'Topo de Bolo', marca: 'Butterfly Festas', linha_tipo: 'Látex 5" Confete/Glitter ou Bolha 10" c/ 11"', tamanho: '5"/10"', nome: 'Topo de Bolo Látex 5" c/ Confete/Glitter ou Bolha 10" c/ 11"', unidade: 'un', custo_unit: 4.50, gas_litros_un: 0, preco_ar: 20.60, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Ar' },
  { codigo: 'TOPO-L5-REFL', grupo: 'topo_bolo', subgrupo: 'Topo de Bolo', marca: 'Butterfly Festas', linha_tipo: 'Látex 5" Reflex ou Bolha 10" Confete', tamanho: '5"/10"', nome: 'Topo de Bolo Látex 5" Reflex ou Bolha 10" c/ Confete', unidade: 'un', custo_unit: 5.50, gas_litros_un: 0, preco_ar: 26.00, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Ar' },
  { codigo: 'TOPO-L5-CUST', grupo: 'topo_bolo', subgrupo: 'Topo de Bolo', marca: 'Butterfly Festas', linha_tipo: 'Chrome/Reflex Customizado', tamanho: '5"', nome: 'Topo de Bolo Látex 5" Chrome/Reflex Customizado', unidade: 'un', custo_unit: 7.00, gas_litros_un: 0, preco_ar: 31.40, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Ar' },
  { codigo: 'TOPO-L5-ORG', grupo: 'topo_bolo', subgrupo: 'Topo de Bolo', marca: 'Butterfly Festas', linha_tipo: 'Orgânico (10x 5")', tamanho: '5"', nome: 'Topo de Bolo Látex 5" Orgânico (10 balões 5")', unidade: 'un', custo_unit: 8.00, gas_litros_un: 0, preco_ar: 35.00, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Ar' },
  { codigo: 'TOPO-L5-FIT', grupo: 'topo_bolo', subgrupo: 'Topo de Bolo', marca: 'Butterfly Festas', linha_tipo: 'c/ Fitilhos', tamanho: '5"', nome: 'Topo de Bolo Látex 5" com Fitilhos', unidade: 'un', custo_unit: 10.00, gas_litros_un: 0, preco_ar: 44.00, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Ar' },

  // Bases de Balões — IMG_7431
  { codigo: 'BASE-05-LISO', grupo: 'bases', subgrupo: 'Bases de Látex', marca: 'Butterfly Festas', linha_tipo: 'Liso / Decorado', tamanho: '5"', nome: 'Base de Balões Látex 5" Lisos ou Decorados', unidade: 'un', custo_unit: 5.00, gas_litros_un: 0, preco_ar: 26.00, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Ar' },
  { codigo: 'BASE-05-DUPLO', grupo: 'bases', subgrupo: 'Bases de Látex', marca: 'Butterfly Festas', linha_tipo: 'Duplos', tamanho: '5"', nome: 'Base de Balões Látex 5" Duplos', unidade: 'un', custo_unit: 7.00, gas_litros_un: 0, preco_ar: 30.50, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Ar' },
  { codigo: 'BASE-05-REFL', grupo: 'bases', subgrupo: 'Bases de Látex', marca: 'Butterfly Festas', linha_tipo: 'Chrome / Glossy / Reflex', tamanho: '5"', nome: 'Base de Balões Látex 5" Chrome / Glossy / Reflex', unidade: 'un', custo_unit: 8.00, gas_litros_un: 0, preco_ar: 32.84, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Ar' },
  { codigo: 'BASE-11-LISO', grupo: 'bases', subgrupo: 'Bases de Látex', marca: 'Butterfly Festas', linha_tipo: 'Liso / Decorado', tamanho: '11"', nome: 'Base de Balões 11" Lisos ou Decorados', unidade: 'un', custo_unit: 8.00, gas_litros_un: 0, preco_ar: 35.00, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Ar' },
  { codigo: 'BASE-11-DUPLO', grupo: 'bases', subgrupo: 'Bases de Látex', marca: 'Butterfly Festas', linha_tipo: 'Duplos', tamanho: '11"', nome: 'Base de Balões 11" Duplos', unidade: 'un', custo_unit: 11.00, gas_litros_un: 0, preco_ar: 45.68, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Ar' },
  { codigo: 'BASE-11-REFL', grupo: 'bases', subgrupo: 'Bases de Látex', marca: 'Butterfly Festas', linha_tipo: 'Chrome / Glossy / Reflex', tamanho: '11"', nome: 'Base de Balões 11" Chrome / Glossy / Reflex', unidade: 'un', custo_unit: 12.00, gas_litros_un: 0, preco_ar: 49.00, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Ar' },
  { codigo: 'BASE-11-AGATE', grupo: 'bases', subgrupo: 'Bases de Látex', marca: 'Butterfly Festas', linha_tipo: 'Superagate', tamanho: '11"', nome: 'Base de Balões 11" Superagate', unidade: 'un', custo_unit: 14.00, gas_litros_un: 0, preco_ar: 54.00, preco_gas: null, preco_vazio: null, tempo_sustentacao: 'Ar' },

  // Personalização em Vinil Adesivo — IMG_7437, IMG_7438, IMG_7439
  { codigo: 'PERS-FOIL-18', grupo: 'personalizacao', subgrupo: 'Vinil em Foil', marca: 'Personalização', linha_tipo: 'Vinil Liso', tamanho: '18"', nome: 'Personalização Foil 18" Vinil Liso (até 3 palavras, por lado)', unidade: 'lado', custo_unit: 3.50, gas_litros_un: 0, preco_ar: 16.10, preco_gas: 16.10, preco_vazio: null },
  { codigo: 'PERS-FOIL-26', grupo: 'personalizacao', subgrupo: 'Vinil em Foil', marca: 'Personalização', linha_tipo: 'Vinil Liso', tamanho: '26"', nome: 'Personalização Foil Número 26" Vinil Liso (por lado)', unidade: 'lado', custo_unit: 4.50, gas_litros_un: 0, preco_ar: 19.60, preco_gas: 19.60, preco_vazio: null },
  { codigo: 'PERS-FOIL-40', grupo: 'personalizacao', subgrupo: 'Vinil em Foil', marca: 'Personalização', linha_tipo: 'Vinil Liso', tamanho: '40"', nome: 'Personalização Foil Número 40" Vinil Liso (por lado)', unidade: 'lado', custo_unit: 5.50, gas_litros_un: 0, preco_ar: 23.70, preco_gas: 23.70, preco_vazio: null },
  { codigo: 'PERS-FOIL-36-L', grupo: 'personalizacao', subgrupo: 'Vinil em Foil', marca: 'Personalização', linha_tipo: 'Vinil Liso', tamanho: '36"', nome: 'Personalização Foil 36" Vinil Liso (até 10 palavras, por lado)', unidade: 'lado', custo_unit: 10.00, gas_litros_un: 0, preco_ar: 45.60, preco_gas: 45.60, preco_vazio: null },
  { codigo: 'PERS-FOIL-36-G', grupo: 'personalizacao', subgrupo: 'Vinil em Foil', marca: 'Personalização', linha_tipo: 'Vinil Gliter', tamanho: '36"', nome: 'Personalização Foil 36" Vinil Gliter (até 7 palavras, por lado)', unidade: 'lado', custo_unit: 16.00, gas_litros_un: 0, preco_ar: 68.50, preco_gas: 68.50, preco_vazio: null },
  { codigo: 'PERS-BUB-24-L', grupo: 'personalizacao', subgrupo: 'Vinil em Bubble', marca: 'Personalização', linha_tipo: 'Vinil Liso', tamanho: '24"', nome: 'Personalização Bubble 24" Vinil Liso (3 palavras, por lado)', unidade: 'lado', custo_unit: 7.00, gas_litros_un: 0, preco_ar: 31.10, preco_gas: 31.10, preco_vazio: null },
  { codigo: 'PERS-BUB-24-G', grupo: 'personalizacao', subgrupo: 'Vinil em Bubble', marca: 'Personalização', linha_tipo: 'Vinil Gliter', tamanho: '24"', nome: 'Personalização Bubble 24" Vinil Gliter (3 palavras, por lado)', unidade: 'lado', custo_unit: 12.00, gas_litros_un: 0, preco_ar: 47.80, preco_gas: 47.80, preco_vazio: null },
  { codigo: 'PERS-DES-FOIL', grupo: 'personalizacao', subgrupo: 'Desenho / Silhueta', marca: 'Personalização', linha_tipo: 'Silhueta Liso / Gliter', tamanho: '4x5cm', nome: 'Desenho Silhueta no Foil 18" (Liso R$4,70 / Gliter R$7,20)', unidade: 'un', custo_unit: 1.20, gas_litros_un: 0, preco_ar: 4.70, preco_gas: 4.70, preco_vazio: null },
  { codigo: 'PERS-DES-BUB', grupo: 'personalizacao', subgrupo: 'Desenho / Silhueta', marca: 'Personalização', linha_tipo: 'Silhueta 8x8cm', tamanho: '8x8cm', nome: 'Desenho Silhueta no Bubble 24" (Liso R$10,30 / Gliter R$15,40)', unidade: 'un', custo_unit: 2.50, gas_litros_un: 0, preco_ar: 10.30, preco_gas: 10.30, preco_vazio: null },
  { codigo: 'PERS-GLOSSY', grupo: 'personalizacao', subgrupo: 'Impressão', marca: 'Personalização', linha_tipo: 'Papel Glossy', tamanho: 'até 15cm', nome: 'Desenho Papel Glossy (até 15 cm altura)', unidade: 'un', custo_unit: 3.00, gas_litros_un: 0, preco_ar: 13.80, preco_gas: 13.80, preco_vazio: null },
  { codigo: 'PERS-TOPO', grupo: 'personalizacao', subgrupo: 'Topo de Bolo', marca: 'Personalização', linha_tipo: 'Escrito/Desenho', tamanho: '5"/25cm', nome: 'Personalização Topo de Bolo (Látex R$4,70 / Bolha 25cm R$10,30)', unidade: 'un', custo_unit: 1.50, gas_litros_un: 0, preco_ar: 4.70, preco_gas: 4.70, preco_vazio: null },
  { codigo: 'PERS-BOLHA-50', grupo: 'personalizacao', subgrupo: 'Bolha / Látex Grande', marca: 'Personalização', linha_tipo: 'Vinil Bolha 50cm', tamanho: '50cm', nome: 'Personalização Balão Bolha 50 cm', unidade: 'un', custo_unit: 9.00, gas_litros_un: 0, preco_ar: 40.50, preco_gas: 40.50, preco_vazio: null },
  { codigo: 'PERS-36-70', grupo: 'personalizacao', subgrupo: 'Bolha / Látex Grande', marca: 'Personalização', linha_tipo: 'Vinil 36" / 70cm', tamanho: '36"/70cm', nome: 'Personalização Látex 36" ou Bolha 70 cm', unidade: 'un', custo_unit: 11.00, gas_litros_un: 0, preco_ar: 47.80, preco_gas: 47.80, preco_vazio: null },

  // Arcos (Espiral 6m e Orgânico por metro) — IMG_7450
  { codigo: 'ARCO-ESP-6M-NAC', grupo: 'arcos', subgrupo: 'Arco Espiral 6m', marca: 'São Roque', linha_tipo: 'Liso / Candy Nacional', tamanho: '6m', nome: 'Arco 6m Espiral São Roque (c/ estrutura, entrega/recolha Curitiba)', unidade: 'un', custo_unit: 140.00, gas_litros_un: 0, preco_ar: 395.00, preco_gas: null, preco_vazio: null },
  { codigo: 'ARCO-ESP-6M-IMP', grupo: 'arcos', subgrupo: 'Arco Espiral 6m', marca: 'Importado / SR Metallic', linha_tipo: 'Liso / Candy / Metálico', tamanho: '6m', nome: 'Arco 6m Espiral Importado ou São Roque Metallic (c/ estrutura)', unidade: 'un', custo_unit: 185.00, gas_litros_un: 0, preco_ar: 494.00, preco_gas: null, preco_vazio: null },
  { codigo: 'ARCO-ESP-6M-SILK', grupo: 'arcos', subgrupo: 'Arco Espiral 6m', marca: 'Sempertex', linha_tipo: 'Silk', tamanho: '6m', nome: 'Arco 6m Espiral Balão Silk (c/ estrutura)', unidade: 'un', custo_unit: 190.00, gas_litros_un: 0, preco_ar: 496.00, preco_gas: null, preco_vazio: null },
  { codigo: 'ARCO-ESP-6M-REFL', grupo: 'arcos', subgrupo: 'Arco Espiral 6m', marca: 'Sempertex', linha_tipo: 'Reflex', tamanho: '6m', nome: 'Arco 6m Espiral Balão Reflex (c/ estrutura)', unidade: 'un', custo_unit: 260.00, gas_litros_un: 0, preco_ar: 656.00, preco_gas: null, preco_vazio: null },
  { codigo: 'ARCO-ORG-M-NAC', grupo: 'arcos', subgrupo: 'Arco Orgânico (por metro)', marca: 'São Roque / Nacional', linha_tipo: 'Liso / Metálico Nacional', tamanho: '1m', nome: '1 metro Arco Orgânico Balão Nacional (add bolha = 2x valor bolha)', unidade: 'm', custo_unit: 28.00, gas_litros_un: 0, preco_ar: 77.39, preco_gas: null, preco_vazio: null },
  { codigo: 'ARCO-ORG-M-IMP', grupo: 'arcos', subgrupo: 'Arco Orgânico (por metro)', marca: 'Importado', linha_tipo: 'Liso / Metálico / Candy', tamanho: '1m', nome: '1 metro Arco Orgânico Balão Importado', unidade: 'm', custo_unit: 35.00, gas_litros_un: 0, preco_ar: 93.50, preco_gas: null, preco_vazio: null },
  { codigo: 'ARCO-ORG-M-SILK', grupo: 'arcos', subgrupo: 'Arco Orgânico (por metro)', marca: 'Sempertex', linha_tipo: 'Silk', tamanho: '1m', nome: '1 metro Arco Orgânico Balão Silk', unidade: 'm', custo_unit: 44.00, gas_litros_un: 0, preco_ar: 116.00, preco_gas: null, preco_vazio: null },
  { codigo: 'ARCO-ORG-M-REFL', grupo: 'arcos', subgrupo: 'Arco Orgânico (por metro)', marca: 'Sempertex', linha_tipo: 'Reflex', tamanho: '1m', nome: '1 metro Arco Orgânico Balão Reflex', unidade: 'm', custo_unit: 62.00, gas_litros_un: 0, preco_ar: 161.00, preco_gas: null, preco_vazio: null },

  // Especiais: Balão Presente, Balão Revelação, Caixas Revelação — IMG_7435, IMG_7436
  { codigo: 'ESP-PRESENTE', grupo: 'especiais', subgrupo: 'Balão Presente', marca: 'Butterfly Festas', linha_tipo: 'Balão Presente', tamanho: '18"', nome: 'Balão Presente completo (15x 5" + foil 9" + celofane; máx 1kg / 10cm)', unidade: 'un', custo_unit: 25.00, gas_litros_un: 0, preco_ar: 83.60, preco_gas: null, preco_vazio: null },
  { codigo: 'ESP-REV-24-AR', grupo: 'especiais', subgrupo: 'Balão Revelação', marca: 'Belbal / Gemar', linha_tipo: '24"/31" c/ 10x 5" Ar', tamanho: '24"/31"', nome: 'Balão Revelação 24"/31" (hélio) + 10x 5" Ar + base', unidade: 'un', custo_unit: 38.00, gas_litros_un: 150, preco_ar: null, preco_gas: 120.50, preco_vazio: null },
  { codigo: 'ESP-REV-24-GAS', grupo: 'especiais', subgrupo: 'Balão Revelação', marca: 'Belbal / Gemar', linha_tipo: '24"/31" c/ 10x 5" Hélio', tamanho: '24"/31"', nome: 'Balão Revelação 24"/31" (hélio) + 10x 5" Hélio + base (efeito máx 2h)', unidade: 'un', custo_unit: 52.00, gas_litros_un: 200, preco_ar: null, preco_gas: 153.00, preco_vazio: null },
  { codigo: 'ESP-REV-36-AR', grupo: 'especiais', subgrupo: 'Balão Revelação', marca: 'Qualatex', linha_tipo: '36" c/ 20x 5" Ar', tamanho: '36"', nome: 'Balão Revelação 36" (hélio) + 20x 5" Ar + base', unidade: 'un', custo_unit: 48.00, gas_litros_un: 425, preco_ar: null, preco_gas: 134.00, preco_vazio: null },
  { codigo: 'ESP-REV-36-GAS', grupo: 'especiais', subgrupo: 'Balão Revelação', marca: 'Qualatex', linha_tipo: '36" c/ 20x 5" Hélio', tamanho: '36"', nome: 'Balão Revelação 36" (hélio) + 20x 5" Hélio + base', unidade: 'un', custo_unit: 95.00, gas_litros_un: 520, preco_ar: null, preco_gas: 297.00, preco_vazio: null },
  { codigo: 'ESP-CX-REV-P', grupo: 'especiais', subgrupo: 'Caixa Revelação (Locação)', marca: 'Fly Balão', linha_tipo: 'Caixa P 50x50x50', tamanho: '50x50x50cm', nome: 'Locação Caixa Revelação P (retira/devolve + caução R$50; sem balões)', unidade: 'un', custo_unit: 0, gas_litros_un: 0, preco_ar: 65.60, preco_gas: null, preco_vazio: null },
  { codigo: 'ESP-CX-REV-G', grupo: 'especiais', subgrupo: 'Caixa Revelação (Locação)', marca: 'Fly Balão', linha_tipo: 'Caixa G 50x50x100', tamanho: '50x50x100cm', nome: 'Locação Caixa Revelação G (entrega/recolha inclusa; sem balões)', unidade: 'un', custo_unit: 0, gas_litros_un: 0, preco_ar: 191.60, preco_gas: null, preco_vazio: null },
  { codigo: 'ESP-CX-REV-LUX', grupo: 'especiais', subgrupo: 'Caixa Revelação (Locação)', marca: 'Fly Balão', linha_tipo: 'Caixa Luxo', tamanho: 'Luxo', nome: 'Locação Caixa Revelação Luxo (entrega/recolha inclusa; sem balões)', unidade: 'un', custo_unit: 0, gas_litros_un: 0, preco_ar: 206.00, preco_gas: null, preco_vazio: null },

  // Gás Hélio Cilindros (Cliente Final e Tabela Especial) + Cascos — IMG_7426, 7427, 7429
  { codigo: 'GAS-050', grupo: 'gas_cilindros', subgrupo: 'Gás Hélio (Final vs Especial)', marca: 'Fly Balão', linha_tipo: 'Kit 50 (0,50 m³)', tamanho: '0,50 m³', nome: 'Gás Hélio Kit 50 · 0,50 m³ (até 50 balões 9" · 38cm / 6kg)', unidade: 'cil', custo_unit: 82.50, gas_litros_un: 500, preco_ar: 244.70, preco_gas: 283.40, preco_vazio: null, obs: 'Coluna Ar = Tabela Especial (R$244,70) | Coluna Gás = Cliente Final (R$283,40)' },
  { codigo: 'GAS-100', grupo: 'gas_cilindros', subgrupo: 'Gás Hélio (Final vs Especial)', marca: 'Fly Balão', linha_tipo: 'G (1,00 m³)', tamanho: '1,00 m³', nome: 'Gás Hélio G · 1,00 m³ (até 100 balões 9" · 50cm / 13kg)', unidade: 'cil', custo_unit: 165.00, gas_litros_un: 1000, preco_ar: 425.60, preco_gas: 514.70, preco_vazio: 999.00, obs: 'Especial R$425,60 | Final R$514,70 | Casco venda R$999,00' },
  { codigo: 'GAS-150', grupo: 'gas_cilindros', subgrupo: 'Gás Hélio (Final vs Especial)', marca: 'Fly Balão', linha_tipo: 'PC (1,50 m³)', tamanho: '1,50 m³', nome: 'Gás Hélio PC · 1,50 m³ (até 150 balões 9" · 70cm / 13kg)', unidade: 'cil', custo_unit: 247.50, gas_litros_un: 1500, preco_ar: 579.80, preco_gas: 644.30, preco_vazio: 1196.00, obs: 'Especial R$579,80 | Final R$644,30 | Casco venda R$1.196,00' },
  { codigo: 'GAS-220', grupo: 'gas_cilindros', subgrupo: 'Gás Hélio (Final vs Especial)', marca: 'Fly Balão', linha_tipo: 'PP (2,20 m³)', tamanho: '2,20 m³', nome: 'Gás Hélio PP · 2,20 m³ (até 200 balões 9" · 90cm / 17kg)', unidade: 'cil', custo_unit: 363.00, gas_litros_un: 2200, preco_ar: 697.40, preco_gas: 747.80, preco_vazio: 1292.30, obs: 'Especial R$697,40 | Final R$747,80 | Casco venda R$1.292,30' },
  { codigo: 'GAS-280', grupo: 'gas_cilindros', subgrupo: 'Gás Hélio (Final vs Especial)', marca: 'Fly Balão', linha_tipo: 'Q (2,80 m³)', tamanho: '2,80 m³', nome: 'Gás Hélio Q · 2,80 m³ (até 250 balões 9" · 120cm / 25kg)', unidade: 'cil', custo_unit: 462.00, gas_litros_un: 2800, preco_ar: 887.30, preco_gas: 952.60, preco_vazio: null, obs: 'Especial R$887,30 | Final R$952,60' },
  { codigo: 'GAS-530', grupo: 'gas_cilindros', subgrupo: 'Gás Hélio (Final vs Especial)', marca: 'Fly Balão', linha_tipo: 'R (5,30 m³)', tamanho: '5,30 m³', nome: 'Gás Hélio R · 5,30 m³ (até 600 balões 9" · 160cm / 60kg)', unidade: 'cil', custo_unit: 874.50, gas_litros_un: 5300, preco_ar: 1320.56, preco_gas: 1749.77, preco_vazio: null, obs: 'Especial R$1.320,56 | Final R$1.749,77' },
  { codigo: 'GAS-780', grupo: 'gas_cilindros', subgrupo: 'Gás Hélio (Final vs Especial)', marca: 'Fly Balão', linha_tipo: 'T (7,80 m³)', tamanho: '7,80 m³', nome: 'Gás Hélio T · 7,80 m³ (até 1000 balões 9" · 170cm / 70kg)', unidade: 'cil', custo_unit: 1287.00, gas_litros_un: 7800, preco_ar: 1944.80, preco_gas: 2574.80, preco_vazio: 2510.00, obs: 'Especial R$1.944,80 | Final R$2.574,80 | Casco venda R$2.510,00' },

  // Locação Compressor / Tubo Biruta + Taxas de Entrega — IMG_7428, 7440–7442
  { codigo: 'LOC-INFLADOR', grupo: 'locacao_equip', subgrupo: 'Equipamentos', marca: 'Fly Balão', linha_tipo: 'Inflador 4 bicos', tamanho: 'até 3 dias', nome: 'Locação Inflador de Ar Elétrico 4 bicos (máx. 3 dias)', unidade: 'loc', custo_unit: 0, gas_litros_un: 0, preco_ar: 93.50, preco_gas: null, preco_vazio: null },
  { codigo: 'LOC-BIRUTA-1D', grupo: 'locacao_equip', subgrupo: 'Equipamentos', marca: 'Fly Balão', linha_tipo: 'Tubo Biruta 4,5m', tamanho: '1 dia', nome: 'Locação Tubo Biruta 4,5m Bivolt (1 dia R$93,50 | +dias R$72,80/d | venda R$836)', unidade: 'loc', custo_unit: 0, gas_litros_un: 0, preco_ar: 93.50, preco_gas: null, preco_vazio: 836.00 },
  { codigo: 'TX-ENT-BAL-CWB', grupo: 'taxas_entrega', subgrupo: 'Entrega Balões Cheios', marca: 'Fly Balão', linha_tipo: 'Curitiba / Araucária / Pinhais / SJP', tamanho: 'Faixa 1', nome: 'Taxa Entrega Balões Cheios — Curitiba, Araucária, Pinhais e SJP (bairros próximos)', unidade: 'un', custo_unit: 0, gas_litros_un: 0, preco_ar: 44.00, preco_gas: 44.00, preco_vazio: 25.00 },
  { codigo: 'TX-ENT-BAL-RMC', grupo: 'taxas_entrega', subgrupo: 'Entrega Balões Cheios', marca: 'Fly Balão', linha_tipo: 'RMC Estendida', tamanho: 'Faixa 2', nome: 'Taxa Entrega Balões Cheios — Colombo, Campo Largo, Alm. Tamandaré, Fazenda RG, Piraquara, Quatro Barras, SJP afastados', unidade: 'un', custo_unit: 0, gas_litros_un: 0, preco_ar: 54.00, preco_gas: 54.00, preco_vazio: 25.00 },
  { codigo: 'TX-ENT-CIL-RMC', grupo: 'taxas_entrega', subgrupo: 'Entrega Cilindros', marca: 'Fly Balão', linha_tipo: 'Cilindros / Infladores', tamanho: 'Curitiba Isento', nome: 'Taxa Entrega Cilindro — Curitiba ISENTO | Araucária/Pinhais/SJP R$15 | RMC R$54 | Balsa Nova/Mandirituba R$70', unidade: 'un', custo_unit: 0, gas_litros_un: 0, preco_ar: 15.00, preco_gas: 0.00, preco_vazio: null },
  { codigo: 'TX-TROCA-CIL', grupo: 'taxas_entrega', subgrupo: 'Troca de Cilindro', marca: 'Fly Balão', linha_tipo: 'Deslocamento Troca', tamanho: 'Curitiba / RMC', nome: 'Taxa Troca Cilindro — Hauer/Carmo/Boqueirão R$20 | Curitiba/Pinhais/SJP R$40 | RMC R$54', unidade: 'un', custo_unit: 0, gas_litros_un: 0, preco_ar: 40.00, preco_gas: 40.00, preco_vazio: null },
];

// 3) 88 FONTES DE PERSONALIZAÇÃO (IMG_7447–7449)
const FONTES_INICIAL = [];
const p47 = l8.find((x) => x.arquivo === 'IMG_7447.jpg')?.dados;
const p48 = l8.find((x) => x.arquivo === 'IMG_7448.jpg')?.dados;
const p49 = l8.find((x) => x.arquivo === 'IMG_7449.jpg')?.dados;
for (const f of (p47?.fontes || [])) FONTES_INICIAL.push({ numero: f.numero, nome: f.nome, estilo: 'cursiva', foto_folha: '/catalogo/fontes/fontes_1_27.jpg' });
for (const f of (p48?.letras_cursivas || [])) FONTES_INICIAL.push({ numero: f.numero, nome: f.nome, estilo: 'cursiva', foto_folha: '/catalogo/fontes/fontes_28_55.jpg' });
for (const f of (p48?.letras_de_forma || [])) FONTES_INICIAL.push({ numero: f.numero, nome: f.nome, estilo: 'forma', foto_folha: '/catalogo/fontes/fontes_28_55.jpg' });
for (const f of (p49?.letras_de_forma || [])) FONTES_INICIAL.push({ numero: f.numero, nome: f.nome, estilo: 'forma', foto_folha: '/catalogo/fontes/fontes_56_88.jpg' });
for (const f of (p49?.personagens || [])) FONTES_INICIAL.push({ numero: f.numero, nome: f.nome, estilo: 'personagem', foto_folha: '/catalogo/fontes/fontes_56_88.jpg' });
FONTES_INICIAL.sort((a, b) => a.numero - b.numero);

// 4) TABELAS DE RENDIMENTO E TEMPO DE SUSTENTAÇÃO (IMG_7443, 7445, 7446)
const p45 = l8.find((x) => x.arquivo === 'IMG_7445.jpg')?.dados || {};
const p46 = l8.find((x) => x.arquivo === 'IMG_7446.jpg')?.dados || {};
const p43 = l8.find((x) => x.arquivo === 'IMG_7443.jpg')?.dados || {};
const SUSTENTACAO_TABELAS = {
  latex: p45.linhas || [],
  microfoil: Array.isArray(p46.tabela_de_gas_para_baloes_de_microfoil_metalizado) ? p46.tabela_de_gas_para_baloes_de_microfoil_metalizado : [],
  bubbles: Array.isArray(p46.tabela_de_gas_para_baloes_deco_bubbles) ? p46.tabela_de_gas_para_baloes_deco_bubbles : [],
  qualatex_ref: p43.grafico_helio_latex_e_cloudbuster?.linhas || [],
};

// 5) 180 RECEITAS DO CADERNO (DEC-001..DEC-180) — ZERO CLIPART!
function parseMinutos(txt) {
  if (!txt) return 30;
  const s = String(txt).toLowerCase();
  const hm = s.match(/(\d+)\s*:\s*(\d+)/);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  const h = s.match(/(\d+(?:[.,]\d+)?)\s*h/);
  if (h) return Math.round(Number(h[1].replace(',', '.')) * 60);
  const m = s.match(/(\d+)\s*min/);
  if (m) return Number(m[1]);
  return 30;
}

function classificarCategoriaModelo(tit, desc) {
  const txt = `${tit || ''} ${desc || ''}`.toLowerCase();
  if (/arco|guirlanda|portal/.test(txt)) return 'arco';
  if (/coluna|torre|pilastra/.test(txt)) return 'coluna';
  if (/painel|quadro|moldura/.test(txt)) return 'painel';
  if (/topo de bolo/.test(txt)) return 'topo_bolo';
  if (/caixa/.test(txt)) return 'caixa_revelacao';
  if (/buqu[êe]/.test(txt)) return 'buque';
  if (/escultura|polvo|dente|la[cç]o|boneco|coelho|flor|rosa|girassol|[aá]rvore|caneta/.test(txt)) return 'escultura';
  if (/mesa|vaso|bandeja|cesta|cachep/.test(txt)) return 'centro_mesa';
  return 'arranjo';
}

function inferirTemaModelo(txt) {
  const s = String(txt || '').toLowerCase();
  if (/natal|noel|rena|christmas|pisca|quebra/.test(s)) return 'Natal';
  if (/2025|2026|ano novo|r[ée]veillon|espumante|celebrate/.test(s)) return 'Ano Novo';
  if (/p[aá]scoa|coelho|cenoura|ovo/.test(s)) return 'Páscoa';
  if (/m[ãa]e|mother|mom/.test(s)) return 'Dia das Mães';
  if (/mulher/.test(s)) return 'Dia da Mulher';
  if (/pai\b/.test(s)) return 'Dia dos Pais';
  if (/halloween|bruxa|ab[óo]bora|morcego|vampiro|fantasma|aranha|esqueleto|boo/.test(s)) return 'Halloween';
  if (/dinossauro|dino|rex/.test(s)) return 'Dinossauros';
  if (/sereia|mar|polvo|baleia|cavalo-marinho|narval/.test(s)) return 'Fundo do Mar';
  if (/unic[óo]rnio|princesa|fada/.test(s)) return 'Contos de Fadas / Fantasia';
  if (/love|cora[cç][ãa]o|valentin|rom[âa]ntic|beijo|cupido/.test(s)) return 'Romântico / Love';
  if (/revela[cç][ãa]o|boy or girl|baby|beb[êe]|nascimento/.test(s)) return 'Bebê / Chá Revelação';
  if (/formatura|grad|adm|ufpr/.test(s)) return 'Formatura';
  if (/espa[cç]o|astronauta|foguete|planeta|et\b|alien/.test(s)) return 'Astronauta / Espaço';
  if (/safari|floresta|urso|le[ãa]o|elefante|girafa/.test(s)) return 'Animais / Selva';
  if (/mario|chaves|hello kitty|mickey|minnie|stich|stitch|sininho|rugrats/.test(s)) return 'Personagens';
  if (/flor|rosa|girassol|margarida|primavera/.test(s)) return 'Primavera / Flores';
  if (/outubro rosa/.test(s)) return 'Outubro Rosa';
  return 'Aniversário / Geral';
}

function parseInsumoLinha(raw) {
  const s = String(raw || '').trim();
  const codM = s.match(/\((\d{6})\)/) || s.match(/\b(\d{6})\b/);
  const qtdM = s.match(/^(\d+(?:[.,]\d+)?)\s+/);
  const tamM = s.match(/\b(\d{1,2})"/);
  const usaGas = /\b(com\s+g[aá]s|g[aá]s\s*h[ée]lio|no\s+g[aá]s|\bgas\b)/i.test(s);
  const qtd = qtdM ? Number(qtdM[1].replace(',', '.')) : 1;
  const tam = tamM ? `${parseInt(tamM[1], 10)}"` : null;
  let pricing_codigo = null;
  if (/bolha\s*10/i.test(s)) pricing_codigo = 'BOLHA-10';
  else if (/bolha\s*13/i.test(s)) pricing_codigo = 'BOLHA-13-COMP';
  else if (/bolha\s*(16|18)/i.test(s)) pricing_codigo = 'BOLHA-18';
  else if (/deco\s*20/i.test(s)) pricing_codigo = 'BUB-20-DECO';
  else if (/deco\s*24|bubble\s*24|bolha\s*24/i.test(s)) pricing_codigo = 'BUB-24-DECO';
  else if (/bubble\s*22/i.test(s)) pricing_codigo = 'BUB-20-DECO';
  else if (/260|350|360|160/.test(s)) pricing_codigo = 'LATEX-260-LISO';
  else if (/n[úu]mero|letra/i.test(s) && /26|28|38|40/.test(s)) pricing_codigo = 'FOIL-NUM-24-40';
  else if (/64"/.test(s)) pricing_codigo = 'FOIL-NUM-64';
  else if (codM) {
    const sku = prodMap.get(codM[1]);
    if (sku) pricing_codigo = sku.pricing_codigo;
  }
  if (!pricing_codigo && tam) {
    const p = parseInt(tam, 10);
    if (p === 5) pricing_codigo = /reflex|chrome|glossy|cromad/i.test(s) ? 'LATEX-05-REFLEX' : 'LATEX-05-LISO';
    else if (p === 7) pricing_codigo = /chrome/i.test(s) ? 'LATEX-07-CHROME' : 'LATEX-07-LISO';
    else if (p === 9) pricing_codigo = 'LATEX-09-NAC';
    else if (p === 11 || p === 12) pricing_codigo = /reflex|chrome|glossy|cromad/i.test(s) ? 'LATEX-11-REFLEX' : /silk|perolad/i.test(s) ? 'LATEX-12-SILK' : /decorad|agate/i.test(s) ? 'LATEX-11-DEC' : 'LATEX-11-LISO';
    else if (p === 16) pricing_codigo = /reflex/i.test(s) ? 'LATEX-16-REFLEX' : /silk/i.test(s) ? 'LATEX-16-SILK' : 'LATEX-16-LISO';
    else if (p === 24) pricing_codigo = /reflex|glossy/i.test(s) ? 'LATEX-24-REFLEX' : /silk/i.test(s) ? 'LATEX-24-SILK' : 'LATEX-24-LISO';
    else if (p === 36) pricing_codigo = 'LATEX-36-LISO';
  }
  return {
    qtd,
    item: s,
    codigo_sku: codM ? codM[1] : null,
    tamanho: tam,
    modo: usaGas ? 'gas' : 'ar',
    pricing_codigo,
  };
}

const MODELOS_INICIAL = [];
let decSeq = 0;
for (const p of paginas) {
  if (p.categoria_pagina !== 'caderno_receita') continue;
  for (const r of (p.receitas || [])) {
    const insRaw = Array.isArray(r.insumos) ? r.insumos : (Array.isArray(r.itens) ? r.itens : []);
    if (!insRaw.length) continue; // ignora esboços sem receita anotada
    decSeq++;
    const tit = (r.titulo || (r.descricao_desenho || '').slice(0, 70) || `Modelo Caderno #${decSeq}`).trim();
    const persVal = parseReais(r.personalizacao_valor || r.valor_personalizacao) || 0;
    const temPers = persVal > 0 || insRaw.some((x) => /personaliza/i.test(String(x)));
    const receita = insRaw.filter((x) => !/^personaliza/i.test(String(x).trim())).map(parseInsumoLinha);
    MODELOS_INICIAL.push({
      codigo: `DEC-${String(decSeq).padStart(3, '0')}`,
      nome: tit,
      categoria: classificarCategoriaModelo(tit, r.descricao_desenho),
      tema: inferirTemaModelo(`${tit} ${r.descricao_desenho || ''} ${insRaw.join(' ')}`),
      descricao: r.descricao_desenho || '',
      tempo_min: parseMinutos(r.tempo_montagem || r.tempo),
      precisa_personalizacao: temPers ? 1 : 0,
      personalizacao_valor: persVal,
      precisa_montagem: 1,
      pagina_caderno: p.pagina_caderno || null,
      arquivo_caderno: p.arquivo,
      receita,
    });
  }
}

// Grava arquivo compacto JS para o Worker + JSON de recorte para PowerShell
const outJs = `// Dados oficiais consolidados das 176 fotos de catálogos, tabelas de preços, sustentação, 88 fontes e receitas do caderno.
// Gerado automaticamente por scripts/gerar_seed_catalogo.mjs — ZERO clipart.

export const PRICING_INICIAL = ${JSON.stringify(PRICING_INICIAL)};

export const FONTES_INICIAL = ${JSON.stringify(FONTES_INICIAL)};

export const SUSTENTACAO_TABELAS = ${JSON.stringify(SUSTENTACAO_TABELAS)};

export const PRODUTOS_INICIAL = ${JSON.stringify(PRODUTOS_INICIAL.map(({ pagina_origem, origem_cat, orientacao, layout_grade, idx_pagina, total_pagina, ...rest }) => ({
  ...rest,
  foto_url: `/catalogo/prod/${rest.codigo}.jpg`,
})))};

export const MODELOS_INICIAL = ${JSON.stringify(MODELOS_INICIAL)};
`;

fs.writeFileSync('C:/Users/IZI/play-os/src/catalogo_dados.js', outJs);
fs.writeFileSync(path.join(lotesDir, 'mapa_recorte.json'), JSON.stringify(PRODUTOS_INICIAL, null, 2));

console.log(`Gerado src/catalogo_dados.js (${(outJs.length / 1024).toFixed(1)} KB):`);
console.log(` - PRICING_INICIAL: ${PRICING_INICIAL.length} linhas oficiais`);
console.log(` - FONTES_INICIAL: ${FONTES_INICIAL.length} fontes`);
console.log(` - PRODUTOS_INICIAL: ${PRODUTOS_INICIAL.length} SKUs únicos (${PRODUTOS_INICIAL.filter((x) => x.esgotado).length} esgotados)`);
console.log(` - MODELOS_INICIAL: ${MODELOS_INICIAL.length} receitas reais do caderno`);
