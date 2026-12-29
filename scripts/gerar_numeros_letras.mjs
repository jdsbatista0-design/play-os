// Gera coleção completa de Balões Metalizados Números (0-9) e Letras (A-Z) com artes metálicas 3D SVG
// e limpa preco_ar_override de acessórios/descartáveis em src/catalogo_dados.js.
import fs from 'node:fs';
import path from 'node:path';
import {
  PRICING_INICIAL,
  FONTES_INICIAL,
  SUSTENTACAO_TABELAS,
  PRODUTOS_INICIAL,
  MODELOS_INICIAL,
} from '../src/catalogo_dados.js';

const OUT_DIR = path.join(process.cwd(), 'public', 'catalogo', 'prod');
fs.mkdirSync(OUT_DIR, { recursive: true });

const CORES = {
  DOU: { nome: 'Dourado', c1: '#FFF3B0', c2: '#E5B03A', c3: '#A97310', stroke: '#8C5B06', shine: '#FFFFFF' },
  PRA: { nome: 'Prata', c1: '#FFFFFF', c2: '#CBD5E1', c3: '#64748B', stroke: '#475569', shine: '#FFFFFF' },
  ROS: { nome: 'Rose Gold', c1: '#FDE8E2', c2: '#DA8F85', c3: '#9E4F47', stroke: '#7D3A33', shine: '#FFF5F2' },
  PRE: { nome: 'Preto', c1: '#64748B', c2: '#1E293B', c3: '#020617', stroke: '#0F172A', shine: '#CBD5E1' },
};

function svgBalaoFoil(char, corKey, tamLabel) {
  const c = CORES[corKey];
  const gid = `g_${corKey}_${char}`;
  const is16 = tamLabel.startsWith('16');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 420" width="420" height="420">
  <defs>
    <radialGradient id="${gid}" cx="36%" cy="28%" r="68%">
      <stop offset="0%" stop-color="${c.c1}"/>
      <stop offset="52%" stop-color="${c.c2}"/>
      <stop offset="100%" stop-color="${c.c3}"/>
    </radialGradient>
    <linearGradient id="${gid}_hi" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${c.shine}" stop-opacity="0.72"/>
      <stop offset="45%" stop-color="${c.shine}" stop-opacity="0.08"/>
      <stop offset="100%" stop-color="${c.shine}" stop-opacity="0"/>
    </linearGradient>
    <filter id="sh_${gid}" x="-15%" y="-15%" width="130%" height="135%">
      <feDropShadow dx="0" dy="14" stdDeviation="12" flood-color="#0f172a" flood-opacity="0.16"/>
    </filter>
  </defs>
  <rect width="420" height="420" fill="#ffffff"/>
  <ellipse cx="210" cy="378" rx="92" ry="12" fill="#0f172a" opacity="0.07"/>
  <!-- Costura/borda externa metalizada do foil -->
  <g filter="url(#sh_${gid})">
    <text x="210" y="294" text-anchor="middle" font-family="'Arial Black','Impact','Segoe UI',sans-serif" font-weight="900" font-size="296"
      fill="url(#${gid})" stroke="${c.stroke}" stroke-width="11" stroke-linejoin="round" paint-order="stroke fill">${char}</text>
    <text x="210" y="294" text-anchor="middle" font-family="'Arial Black','Impact','Segoe UI',sans-serif" font-weight="900" font-size="296"
      fill="url(#${gid}_hi)" stroke="${c.c1}" stroke-width="2.5" stroke-linejoin="round" opacity="0.75">${char}</text>
  </g>
  <!-- Brilho especular de foil inflado -->
  <ellipse cx="168" cy="118" rx="34" ry="11" transform="rotate(-24 168 118)" fill="#ffffff" opacity="0.48"/>
  <ellipse cx="256" cy="242" rx="18" ry="6" transform="rotate(-20 256 242)" fill="#ffffff" opacity="0.28"/>
  <!-- Selo discreto de tamanho/cor -->
  <rect x="20" y="372" width="118" height="28" rx="14" fill="#f1f5f9" stroke="#e2e8f0"/>
  <text x="79" y="391" text-anchor="middle" font-family="'Segoe UI',Arial,sans-serif" font-weight="700" font-size="13" fill="#0b3d52">Foil ${tamLabel} · ${is16 ? 'Ar' : 'Gás/Ar'}</text>
</svg>`;
}

const novos = [];
const NUMS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const LETS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

// 1) Números 40" (~100 cm) — Dourado, Prata, Rose Gold, Preto (Gás Hélio ou Ar)
for (const ck of ['DOU', 'PRA', 'ROS', 'PRE']) {
  for (const n of NUMS) {
    const codigo = `NUM40-${ck}-${n}`;
    const foto = `/catalogo/prod/${codigo}.svg`;
    fs.writeFileSync(path.join(OUT_DIR, `${codigo}.svg`), svgBalaoFoil(n, ck, '40"'), 'utf8');
    novos.push({
      codigo,
      nome: `BALÃO NÚMERO ${n} METALIZADO 40" ${CORES[ck].nome.toUpperCase()}`,
      categoria: 'numero_letra',
      marca: 'Play Balão',
      linha_tipo: 'Metalizado Número 40"',
      temas: ['Aniversário', 'Números & Letras', 'Festas'],
      cor: CORES[ck].nome,
      tamanho: '40"',
      pacote_qtd: null,
      pricing_codigo: 'FOIL-NUM-24-40',
      preco_vazio_override: 14.9,
      tempo_sustentacao: '5 a 7 dias (hélio)',
      esgotado: 0,
      foto_url: foto,
      obs: 'Foil metalizado 40" (~100 cm) · vai com Gás Hélio ou Ar',
    });
  }
}

// 2) Números 16" (~40 cm) — Dourado e Prata (Somente Ar)
for (const ck of ['DOU', 'PRA']) {
  for (const n of NUMS) {
    const codigo = `NUM16-${ck}-${n}`;
    const foto = `/catalogo/prod/${codigo}.svg`;
    fs.writeFileSync(path.join(OUT_DIR, `${codigo}.svg`), svgBalaoFoil(n, ck, '16"'), 'utf8');
    novos.push({
      codigo,
      nome: `BALÃO NÚMERO ${n} METALIZADO 16" ${CORES[ck].nome.toUpperCase()}`,
      categoria: 'numero_letra',
      marca: 'Play Balão',
      linha_tipo: 'Metalizado Número 16"',
      temas: ['Aniversário', 'Números & Letras', 'Festas'],
      cor: CORES[ck].nome,
      tamanho: '16"',
      pacote_qtd: null,
      pricing_codigo: 'FOIL-AR-P',
      preco_vazio_override: 6.9,
      tempo_sustentacao: 'Somente Ar (não flutua)',
      esgotado: 0,
      foto_url: foto,
      obs: 'Foil metalizado 16" (~40 cm) · somente Ar (painel/mesa)',
    });
  }
}

// 3) Letras A-Z 16" (~40 cm) — Dourado e Prata (Somente Ar)
for (const ck of ['DOU', 'PRA']) {
  for (const l of LETS) {
    const codigo = `LET16-${ck}-${l}`;
    const foto = `/catalogo/prod/${codigo}.svg`;
    fs.writeFileSync(path.join(OUT_DIR, `${codigo}.svg`), svgBalaoFoil(l, ck, '16"'), 'utf8');
    novos.push({
      codigo,
      nome: `BALÃO LETRA ${l} METALIZADO 16" ${CORES[ck].nome.toUpperCase()}`,
      categoria: 'numero_letra',
      marca: 'Play Balão',
      linha_tipo: 'Metalizado Letra 16"',
      temas: ['Números & Letras', 'Personalizados', 'Festas'],
      cor: CORES[ck].nome,
      tamanho: '16"',
      pacote_qtd: null,
      pricing_codigo: 'FOIL-AR-P',
      preco_vazio_override: 6.9,
      tempo_sustentacao: 'Somente Ar (não flutua)',
      esgotado: 0,
      foto_url: foto,
      obs: 'Foil metalizado 16" (~40 cm) · somente Ar (painel/frases)',
    });
  }
}

// 4) Letras A-Z 40" (~100 cm) — Dourado (Gás Hélio ou Ar)
for (const l of LETS) {
  const codigo = `LET40-DOU-${l}`;
  const foto = `/catalogo/prod/${codigo}.svg`;
  fs.writeFileSync(path.join(OUT_DIR, `${codigo}.svg`), svgBalaoFoil(l, 'DOU', '40"'), 'utf8');
  novos.push({
    codigo,
    nome: `BALÃO LETRA ${l} METALIZADO 40" DOURADO`,
    categoria: 'numero_letra',
    marca: 'Play Balão',
    linha_tipo: 'Metalizado Letra 40"',
    temas: ['Números & Letras', 'Personalizados', 'Festas'],
    cor: 'Dourado',
    tamanho: '40"',
    pacote_qtd: null,
    pricing_codigo: 'FOIL-NUM-24-40',
    preco_vazio_override: 14.9,
    tempo_sustentacao: '5 a 7 dias (hélio)',
    esgotado: 0,
    foto_url: foto,
    obs: 'Foil metalizado 40" (~100 cm) · vai com Gás Hélio ou Ar',
  });
}

// Limpa preco_ar_override/preco_gas_override de acessórios (pratinhos, boleiras, descartáveis não vão ar nem gás!)
const novosCodSet = new Set(novos.map((x) => x.codigo));
const baseLimpa = PRODUTOS_INICIAL
  .filter((p) => !novosCodSet.has(p.codigo))
  .map((p) => {
    if (p.categoria === 'acessorio') {
      const cp = { ...p };
      delete cp.preco_ar_override;
      delete cp.preco_gas_override;
      return cp;
    }
    return p;
  });

const produtosFinal = [...baseLimpa, ...novos];

const saida = `// Dados gerados automaticamente a partir dos catálogos reais da Play Balão\n`
  + `// Contém: Central de Pricing, 88 Fontes, Tabelas de Sustentação, ${produtosFinal.length} Produtos (incl. 138 Números & Letras) e ${MODELOS_INICIAL.length} Decorações reais.\n\n`
  + `export const PRICING_INICIAL = ${JSON.stringify(PRICING_INICIAL)};\n\n`
  + `export const FONTES_INICIAL = ${JSON.stringify(FONTES_INICIAL)};\n\n`
  + `export const SUSTENTACAO_TABELAS = ${JSON.stringify(SUSTENTACAO_TABELAS)};\n\n`
  + `export const PRODUTOS_INICIAL = ${JSON.stringify(produtosFinal)};\n\n`
  + `export const MODELOS_INICIAL = ${JSON.stringify(MODELOS_INICIAL)};\n`;

fs.writeFileSync(path.join(process.cwd(), 'src', 'catalogo_dados.js'), saida, 'utf8');
console.log(`OK! Gerados ${novos.length} SKUs de Números & Letras (total catálogo: ${produtosFinal.length} produtos).`);
