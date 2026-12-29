// Padroniza os 138 SVGs de Números & Letras (40" e 16") no padrão oficial de estúdio Play Balão:
// fundo azul-marinho escuro integrado ao piso, bokeh dourado nas laterais, meia-lua branca com logo oficial
// e cota real (1,00 m para 40" | 0,40 m para 16"). NÃO altera preços nem cadastros em catalogo_dados.js.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'public', 'catalogo', 'prod');
const LOGO_B64 = fs.readFileSync(path.join(__dirname, 'logo_compact.png')).toString('base64');

const CORES = {
  DOU: { nome: 'Dourado', c1: '#FFF5C2', c2: '#E5B03A', c3: '#9B670B', stroke: '#7A4F04', shine: '#FFFFFF' },
  PRA: { nome: 'Prata', c1: '#FFFFFF', c2: '#CBD5E1', c3: '#64748B', stroke: '#475569', shine: '#FFFFFF' },
  ROS: { nome: 'Rose Gold', c1: '#FDE8E2', c2: '#DA8F85', c3: '#9E4F47', stroke: '#7D3A33', shine: '#FFF5F2' },
  PRE: { nome: 'Preto', c1: '#64748B', c2: '#1E293B', c3: '#020617', stroke: '#334155', shine: '#CBD5E1' },
};

function svgStudioFoil(char, corKey, tamLabel) {
  const c = CORES[corKey];
  const gid = `g_${corKey}_${char}`;
  const is16 = tamLabel.startsWith('16');
  const altReal = is16 ? '0,40 m' : '1,00 m';
  const fontSize = is16 ? 215 : 275;
  const textY = is16 ? 322 : 346;
  const cotaTop = is16 ? 168 : 144;
  const cotaBot = 368;
  const cotaMid = Math.round((cotaTop + cotaBot) / 2);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 450" width="600" height="450">
  <defs>
    <linearGradient id="bg_${gid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0E2033"/>
      <stop offset="72%" stop-color="#152C43"/>
      <stop offset="86%" stop-color="#12263A"/>
      <stop offset="100%" stop-color="#0D1D2E"/>
    </linearGradient>
    <radialGradient id="spot_${gid}" cx="50%" cy="46%" r="54%">
      <stop offset="0%" stop-color="#224364" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="#0E2033" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="bok_${gid}" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#F7C97E" stop-opacity="0.72"/>
      <stop offset="55%" stop-color="#E5A952" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#E5A952" stop-opacity="0"/>
    </radialGradient>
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
    <filter id="sh_${gid}" x="-20%" y="-20%" width="140%" height="145%">
      <feDropShadow dx="0" dy="14" stdDeviation="12" flood-color="#040B14" flood-opacity="0.55"/>
    </filter>
  </defs>

  <!-- Fundo estúdio azul-marinho contínuo integrado ao piso -->
  <rect width="600" height="450" fill="url(#bg_${gid})"/>
  <rect width="600" height="450" fill="url(#spot_${gid})"/>

  <!-- Pontos de luz bokeh dourados desfocados nas laterais -->
  <circle cx="28" cy="185" r="26" fill="url(#bok_${gid})"/>
  <circle cx="62" cy="245" r="18" fill="url(#bok_${gid})"/>
  <circle cx="22" cy="295" r="22" fill="url(#bok_${gid})"/>
  <circle cx="56" cy="140" r="14" fill="url(#bok_${gid})"/>
  <circle cx="572" cy="168" r="26" fill="url(#bok_${gid})"/>
  <circle cx="536" cy="230" r="18" fill="url(#bok_${gid})"/>
  <circle cx="578" cy="286" r="24" fill="url(#bok_${gid})"/>
  <circle cx="546" cy="128" r="13" fill="url(#bok_${gid})"/>

  <!-- Meia-lua branca + Logo Oficial Play Balão no topo -->
  <ellipse cx="300" cy="0" rx="102" ry="52" fill="#FFFFFF"/>
  <image href="data:image/png;base64,${LOGO_B64}" x="282" y="4" width="36" height="43" preserveAspectRatio="xMidYMid meet"/>

  <!-- Sombra suave no piso fosco -->
  <ellipse cx="310" cy="396" rx="95" ry="13" fill="#050D17" opacity="0.45"/>

  <!-- Balão Metalizado 3D -->
  <g filter="url(#sh_${gid})">
    <text x="310" y="${textY}" text-anchor="middle" font-family="'Arial Black','Impact','Segoe UI',sans-serif" font-weight="900" font-size="${fontSize}"
      fill="url(#${gid})" stroke="${c.stroke}" stroke-width="10" stroke-linejoin="round" paint-order="stroke fill">${char}</text>
    <text x="310" y="${textY}" text-anchor="middle" font-family="'Arial Black','Impact','Segoe UI',sans-serif" font-weight="900" font-size="${fontSize}"
      fill="url(#${gid}_hi)" stroke="${c.c1}" stroke-width="2" stroke-linejoin="round" opacity="0.72">${char}</text>
  </g>
  <ellipse cx="272" cy="${textY - Math.round(fontSize * 0.56)}" rx="28" ry="9" transform="rotate(-24 272 ${textY - Math.round(fontSize * 0.56)})" fill="#FFFFFF" opacity="0.46"/>

  <!-- Linha de dimensionamento real (altura nominal oficial do balão) -->
  <g stroke="#E2CEAD" stroke-width="1.4" fill="#E2CEAD">
    <line x1="120" y1="${cotaTop}" x2="215" y2="${cotaTop}" opacity="0.75"/>
    <line x1="120" y1="${cotaBot}" x2="215" y2="${cotaBot}" opacity="0.75"/>
    <line x1="136" y1="${cotaTop + 6}" x2="136" y2="${cotaMid - 24}"/>
    <line x1="136" y1="${cotaMid + 24}" x2="136" y2="${cotaBot - 6}"/>
    <polygon points="136,${cotaTop + 1} 132,${cotaTop + 9} 140,${cotaTop + 9}"/>
    <polygon points="136,${cotaBot - 1} 132,${cotaBot - 9} 140,${cotaBot - 9}"/>
  </g>
  <text x="136" y="${cotaMid - 5}" text-anchor="middle" font-family="'Segoe UI',Arial,sans-serif" font-size="11" letter-spacing="0.8" fill="#D8C7A8">ALTURA</text>
  <text x="136" y="${cotaMid + 14}" text-anchor="middle" font-family="'Segoe UI',Arial,sans-serif" font-weight="700" font-size="16" fill="#F4E8D1">${altReal}</text>

  <!-- Indicação discreta de tamanho comercial -->
  <text x="310" y="426" text-anchor="middle" font-family="'Segoe UI',Arial,sans-serif" font-size="11.5" font-weight="600" fill="#B8CBE0" opacity="0.85">Foil ${tamLabel} · ${c.nome} · ${is16 ? 'Somente Ar' : 'Gás Hélio ou Ar'}</text>
</svg>`;
}

const NUMS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const LETS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
let count = 0;

for (const ck of ['DOU', 'PRA', 'ROS', 'PRE']) {
  for (const n of NUMS) {
    fs.writeFileSync(path.join(OUT_DIR, `NUM40-${ck}-${n}.svg`), svgStudioFoil(n, ck, '40"'), 'utf8');
    count++;
  }
}
for (const ck of ['DOU', 'PRA']) {
  for (const n of NUMS) {
    fs.writeFileSync(path.join(OUT_DIR, `NUM16-${ck}-${n}.svg`), svgStudioFoil(n, ck, '16"'), 'utf8');
    count++;
  }
}
for (const ck of ['DOU', 'PRA']) {
  for (const l of LETS) {
    fs.writeFileSync(path.join(OUT_DIR, `LET16-${ck}-${l}.svg`), svgStudioFoil(l, ck, '16"'), 'utf8');
    count++;
  }
}
for (const l of LETS) {
  fs.writeFileSync(path.join(OUT_DIR, `LET40-DOU-${l}.svg`), svgStudioFoil(l, 'DOU', '40"'), 'utf8');
  count++;
}

console.log(`OK! ${count} SVGs de Números & Letras padronizados no estilo oficial Play Balão.`);
