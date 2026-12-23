import fs from 'node:fs';
import path from 'node:path';

const lotesDir = 'C:/Users/IZI/.gemini/antigravity-cli/brain/bc07911e-0be7-4db7-853d-c95bbcb49517/scratch/cat_lotes';
const pags = JSON.parse(fs.readFileSync(path.join(lotesDir, 'consolidado_paginas.json'), 'utf8'));

const norm = (s) => String(s || '')
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/\b\d+\s*(?:"|pol|cm)\b/g, '')
  .replace(/\bc\/\s*\d+\b/g, '')
  .replace(/[^a-z0-9 ]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

// Layout exato (fileira a fileira) verificado visualmente nas 57 páginas de produtos
const MULTI_SIZE_PAGES = new Set(['IMG_7400.jpg', 'IMG_7401.jpg', 'IMG_7402.jpg']);
const LAYOUT_EXATO = {
  'IMG_7341.jpg': { dupla: true, esq: [4, 4, 4, 4], dir: [4, 4, 4, 4] },
  'IMG_7342.jpg': { dupla: true, esq: [4, 4, 4, 4], dir: [4, 4, 4, 4] },
  'IMG_7343.jpg': { dupla: true, esq: [4, 4, 4, 4], dir: [2, 3, 3] },
  'IMG_7349.jpg': { dupla: true, esq: [4, 4, 4, 3], dir: [3, 4, 4] },
  'IMG_7347.jpg': { rows: [1, 3, 1] },
  'IMG_7364.jpg': { rows: [4, 4, 3, 2] },
  'IMG_7365.jpg': { rows: [4, 4, 3, 2] },
  'IMG_7367.jpg': { rows: [4, 4, 4, 2] },
  'IMG_7368.jpg': { rows: [4, 4, 3] },
  'IMG_7376.jpg': { rows: [3, 3, 3] },
  'IMG_7377.jpg': { rows: [3, 3, 2] },
  'IMG_7399.jpg': { rows: [4, 4, 3] },
  'IMG_7400.jpg': { rows: [4, 3, 3] },
  'IMG_7401.jpg': { rows: [4, 3, 3] },
  'IMG_7402.jpg': { rows: [3, 3, 3] },
  'IMG_7407.jpg': { rows: [3, 3, 3] },
  'IMG_7408.jpg': { rows: [4, 4, 3] },
  'IMG_7410.jpg': { rows: [4, 4, 4] },
  'IMG_7416.jpg': { rows: [4, 3, 3, 3] },
  'IMG_7417.jpg': { rows: [4, 4, 4, 3] },
  'IMG_7424.jpg': { rows: [4, 3, 3] },
};

const mapa = [];

for (const p of pags) {
  if (!['catalogo_grade_produtos', 'catalogo_cores_marca'].includes(p.categoria_pagina)) continue;
  const itens = Array.isArray(p.itens) ? p.itens.filter((it) => it && typeof it === 'object' && it.codigo) : [];
  if (!itens.length) continue;

  const figuras = [];
  if (p.categoria_pagina === 'catalogo_grade_produtos') {
    const agrupaMulti = MULTI_SIZE_PAGES.has(p.arquivo);
    for (const it of itens) {
      const k = norm(it.nome);
      const prev = figuras[figuras.length - 1];
      if (agrupaMulti && prev && prev.k === k && k.length >= 2) {
        prev.codigos.push(String(it.codigo).trim());
      } else {
        figuras.push({
          k,
          nome: String(it.nome || '').trim(),
          tamanho: String(it.tamanho || ''),
          codigos: [String(it.codigo).trim()],
        });
      }
    }
    const lay = LAYOUT_EXATO[p.arquivo] || { rows: [4, 4, 4, 4] };
    mapa.push({
      arquivo: p.arquivo,
      categoria_pagina: p.categoria_pagina,
      orientacao: p.orientacao || 'normal',
      layout: lay,
      total_figuras: figuras.length,
      figuras,
    });
  } else {
    for (const it of itens) {
      figuras.push({
        nome: String(it.nome || it.cor || '').trim(),
        linha: String(it.tipo_linha || '').trim(),
        cor: String(it.cor || '').trim(),
        codigos: [String(it.codigo).trim()],
      });
    }
    mapa.push({
      arquivo: p.arquivo,
      categoria_pagina: p.categoria_pagina,
      orientacao: p.orientacao || 'normal',
      total_figuras: figuras.length,
      figuras,
    });
  }
}

fs.writeFileSync(path.join(lotesDir, 'mapa_figuras.json'), JSON.stringify(mapa, null, 2));

let mismatch = 0;
for (const m of mapa) {
  if (m.categoria_pagina !== 'catalogo_grade_produtos') continue;
  const slots = m.layout.dupla
    ? m.layout.esq.reduce((a, b) => a + b, 0) + m.layout.dir.reduce((a, b) => a + b, 0)
    : m.layout.rows.reduce((a, b) => a + b, 0);
  if (slots !== m.total_figuras) {
    mismatch++;
    console.log('DIFF:', m.arquivo, 'slots=', slots, 'figuras=', m.total_figuras);
  }
}
console.log(`Mapa exato gerado! Divergencias de slot vs figuras: ${mismatch}`);
