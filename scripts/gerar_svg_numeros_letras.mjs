// Gera as ilustrações (SVG) dos balões de Números & Letras do catálogo (categoria numero_letra).
// As do Worker publicado em 27/12/2026 foram enviadas de uma máquina local e não estavam no GitHub;
// estas são ilustrações equivalentes (não são fotos) para o repositório ficar completo.
// Uso: node scripts/gerar_svg_numeros_letras.mjs
import fs from 'node:fs';
import path from 'node:path';
import { PRODUTOS_INICIAL } from '../src/catalogo_dados.js';

const CORES = {
  Dourado: ['#F7E08A', '#D4A62A', '#8A6510'],
  Prata: ['#F4F6F8', '#B9C1C9', '#6E7882'],
  'Rose Gold': ['#F8D3C5', '#D99A86', '#9A5B4A'],
  Preto: ['#6B6B6B', '#2B2B2B', '#000000'],
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let n = 0;
for (const p of PRODUTOS_INICIAL) {
  if (p.categoria !== 'numero_letra' || !p.foto_url) continue;
  const glifo = p.codigo.split('-').pop();
  const [c1, c2, c3] = CORES[p.cor] || CORES.Dourado;
  const id = p.codigo.replace(/[^A-Za-z0-9]/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 460" role="img" aria-label="${esc(p.nome)}">
<defs><linearGradient id="g${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset=".55" stop-color="${c2}"/><stop offset="1" stop-color="${c3}"/></linearGradient></defs>
<rect width="400" height="460" fill="#ffffff"/>
<text x="200" y="330" text-anchor="middle" font-family="Arial Black, Arial, Helvetica, sans-serif" font-weight="900" font-size="340" fill="url(#g${id})" stroke="${c3}" stroke-width="6" paint-order="stroke">${esc(glifo)}</text>
<path d="M200 352 C 196 380, 206 400, 198 440" stroke="#9AA4AE" stroke-width="2" fill="none"/>
<text x="200" y="452" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="14" fill="#6E7882">Ilustração · ${esc(p.tamanho || '')} ${esc(p.cor || '')}</text>
</svg>
`;
  const destino = path.join('public', p.foto_url.split('?')[0].replace(/^\//, ''));
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, svg);
  n++;
}
console.log(`${n} ilustrações geradas`);
