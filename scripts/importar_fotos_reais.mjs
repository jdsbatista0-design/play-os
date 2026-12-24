// Importador automático de fotos reais colocadas em ./fotos_reais_catalogo/
// Uso: node scripts/importar_fotos_reais.mjs
import fs from 'node:fs';
import path from 'node:path';

const rootDir = path.resolve('.');
const srcRoot = path.join(rootDir, 'fotos_reais_catalogo');
const dstDecor = path.join(rootDir, 'public', 'catalogo', 'decoracoes');
const dstProd = path.join(rootDir, 'public', 'catalogo', 'prod');
fs.mkdirSync(dstDecor, { recursive: true });
fs.mkdirSync(dstProd, { recursive: true });

const exts = new Set(['.jpg', '.jpeg', '.png', '.webp']);
function coletar(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) coletar(full, out);
    else if (exts.has(path.extname(ent.name).toLowerCase())) out.push(full);
  }
  return out;
}

const arquivos = coletar(srcRoot);
let impDecor = 0, impProd = 0, ignorados = [];

for (const full of arquivos) {
  const rel = path.relative(srcRoot, full).replace(/\\/g, '/');
  const base = path.basename(full, path.extname(full)).toUpperCase();
  const ext = path.extname(full).toLowerCase() === '.jpeg' ? '.jpg' : path.extname(full).toLowerCase();

  const mDec = base.match(/DEC[-_ ]?(\d{1,3})/);
  const mSku = base.match(/\b(\d{5,7})\b/);

  if (mDec || rel.toLowerCase().startsWith('decoracoes/')) {
    const num = mDec ? mDec[1].padStart(3, '0') : base.replace(/[^A-Z0-9_-]/g, '');
    const cod = mDec ? `DEC-${num}` : num;
    fs.copyFileSync(full, path.join(dstDecor, `${cod}${ext}`));
    impDecor++;
  } else if (mSku || rel.toLowerCase().startsWith('produtos/')) {
    const cod = mSku ? mSku[1] : base.replace(/[^A-Z0-9_-]/g, '');
    fs.copyFileSync(full, path.join(dstProd, `${cod}.jpg`));
    impProd++;
  } else {
    ignorados.push(rel);
  }
}

// Sincroniza a lista de fotos existentes em public/catalogo/decoracoes/ dentro de src/catalogo.js
const decFiles = fs.existsSync(dstDecor)
  ? fs.readdirSync(dstDecor).filter((f) => exts.has(path.extname(f).toLowerCase())).sort()
  : [];
const mapaEntries = decFiles.map((f) => {
  const cod = path.basename(f, path.extname(f)).toUpperCase();
  return `  '${cod}': '/catalogo/decoracoes/${f}',`;
});

const catJsPath = path.join(rootDir, 'src', 'catalogo.js');
let catJs = fs.readFileSync(catJsPath, 'utf8');
const novoBloco = `const FOTOS_DECOR_STUDIO = {\n${mapaEntries.join('\n')}\n};`;
catJs = catJs.replace(/const FOTOS_DECOR_STUDIO = [\s\S]*?;\n/, `${novoBloco}\n`);
fs.writeFileSync(catJsPath, catJs, 'utf8');

console.log(`Importação concluída! Decorações: ${impDecor} | Produtos: ${impProd} | Total decorações com foto padrão: ${decFiles.length}`);
if (ignorados.length) console.log('Arquivos sem código identificado (renomeie com DEC-XXX ou SKU):', ignorados);
