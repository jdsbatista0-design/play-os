// CLI reutilizável do Padrão Visual Oficial — Catálogo Play Balão
// Aplica o template determinístico (enquadramento 4:3 1200x900, arco branco + logo oficial PNG
// e linhas de dimensionamento reais quando cadastradas) em qualquer nova imagem de estúdio.
//
// Uso:
//   node scripts/padrao_catalogo/padronizar_catalogo.mjs --in foto_estudio.jpg --out public/catalogo/decoracoes/DEC-262.jpg
//   node scripts/padrao_catalogo/padronizar_catalogo.mjs --in foto_estudio.jpg --out saida.jpg --codigo DEC-001
//   node scripts/padrao_catalogo/padronizar_catalogo.mjs --in foto_estudio.jpg --out saida.jpg --altura 1.80 --largura 1.20
//   node scripts/padrao_catalogo/padronizar_catalogo.mjs --importar-csv scripts/padrao_catalogo/planilha_dimensoes_pendentes.csv

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const COMPOSITOR_PS1 = path.join(__dirname, 'compositor_padrao_play.ps1');
const LOGO_PATH = path.join(ROOT, 'src', 'd6b0bbb8c3bf3018877f56d4aa5cfdbc05009cde-logo.png');
const DIM_JSON_PATH = path.join(__dirname, 'dimensoes_catalogo.json');

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k.startsWith('--')) {
      const name = k.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        out[name] = true;
      } else {
        out[name] = next;
        i++;
      }
    }
  }
  return out;
}

function fmtMetros(v) {
  const n = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return null;
  return n.toFixed(2).replace('.', ',') + ' m';
}

function importarCsv(csvPath) {
  const raw = fs.readFileSync(csvPath, 'utf8').replace(/^\uFEFF/, '');
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const cfg = JSON.parse(fs.readFileSync(DIM_JSON_PATH, 'utf8'));
  let atualizados = 0;

  for (let i = 1; i < lines.length; i++) {
    const cols = [];
    let cur = '';
    let inQ = false;
    for (const ch of lines[i]) {
      if (ch === '"') { inQ = !inQ; continue; }
      if (ch === ';' && !inQ) { cols.push(cur); cur = ''; continue; }
      cur += ch;
    }
    cols.push(cur);
    const [codigo, , , , fotoAtual, altRaw, largRaw] = cols;
    const alt = altRaw ? Number(String(altRaw).replace(',', '.')) : null;
    const larg = largRaw ? Number(String(largRaw).replace(',', '.')) : null;
    if (!codigo || (!alt && !larg)) continue;

    const existing = cfg.itens[codigo] || {
      arquivo: path.basename(fotoAtual || `${codigo}.jpg`),
      com_pessoa_referencia: true,
      cotas: [],
    };
    const cotas = [];
    if (alt && Number.isFinite(alt) && alt > 0) {
      existing.altura_m = alt;
      cotas.push({
        tipo: 'vertical',
        label: 'ALTURA',
        valor: fmtMetros(alt),
        x: 0.14,
        x2: 0.30,
        y: 0.18,
        y2: 0.90,
      });
    }
    if (larg && Number.isFinite(larg) && larg > 0) {
      existing.largura_m = larg;
      cotas.push({
        tipo: 'horizontal',
        label: 'LARGURA',
        valor: fmtMetros(larg),
        x: 0.24,
        x2: 0.64,
        y: 0.945,
        textOffset: -14,
      });
    }
    if (cotas.length > 0) {
      existing.com_pessoa_referencia = true;
      existing.cotas = cotas;
      cfg.itens[codigo] = existing;
      atualizados++;
    }
  }

  fs.writeFileSync(DIM_JSON_PATH, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  console.log(`OK! ${atualizados} item(ns) com medidas reais sincronizados em dimensoes_catalogo.json.`);
}

export function comporImagemPadrao({ inputPath, outputPath, codigo, altura, largura, cotasCustom, width = 1200, height = 900 }) {
  const cfg = JSON.parse(fs.readFileSync(DIM_JSON_PATH, 'utf8'));
  let cotas = Array.isArray(cotasCustom) ? cotasCustom : [];

  if (!cotas.length && codigo && cfg.itens?.[codigo]?.cotas?.length) {
    cotas = cfg.itens[codigo].cotas;
  }
  if (!cotas.length && (altura || largura)) {
    if (altura && fmtMetros(altura)) {
      cotas.push({ tipo: 'vertical', label: 'ALTURA', valor: fmtMetros(altura), x: 0.14, x2: 0.30, y: 0.18, y2: 0.90 });
    }
    if (largura && fmtMetros(largura)) {
      cotas.push({ tipo: 'horizontal', label: 'LARGURA', valor: fmtMetros(largura), x: 0.24, x2: 0.64, y: 0.945, textOffset: -14 });
    }
  }

  const tmpJson = path.join(os.tmpdir(), `play_cotas_${Date.now()}_${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(tmpJson, JSON.stringify(cotas), 'utf8');
  try {
    fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
    execFileSync('powershell', [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', COMPOSITOR_PS1,
      '-InputImage', path.resolve(inputPath),
      '-OutputImage', path.resolve(outputPath),
      '-LogoPath', LOGO_PATH,
      '-Width', String(width),
      '-Height', String(height),
      '-CotasFile', tmpJson,
    ], { stdio: 'pipe' });
  } finally {
    if (fs.existsSync(tmpJson)) fs.unlinkSync(tmpJson);
  }
}

// Execução direta via CLI
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv);
  if (args['importar-csv']) {
    importarCsv(path.resolve(args['importar-csv']));
  } else if (args.in && args.out) {
    comporImagemPadrao({
      inputPath: args.in,
      outputPath: args.out,
      codigo: args.codigo,
      altura: args.altura,
      largura: args.largura,
    });
    console.log(`OK! Imagem padronizada salva em: ${path.resolve(args.out)}`);
  } else {
    console.log('Uso:');
    console.log('  node scripts/padrao_catalogo/padronizar_catalogo.mjs --in <base.jpg> --out <final.jpg> [--codigo DEC-001] [--altura 1.80] [--largura 1.20]');
    console.log('  node scripts/padrao_catalogo/padronizar_catalogo.mjs --importar-csv scripts/padrao_catalogo/planilha_dimensoes_pendentes.csv');
  }
}
