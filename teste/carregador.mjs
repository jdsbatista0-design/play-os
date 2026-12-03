// Permite importar src/index.js no Node: .html e .txt viram texto, .png vira bytes (como o wrangler faz).
import { readFile } from 'node:fs/promises';

export async function load(url, context, nextLoad) {
  if (url.endsWith('.html') || url.endsWith('.txt')) {
    const texto = await readFile(new URL(url), 'utf8');
    return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(texto)};` };
  }
  if (url.endsWith('.png')) {
    const b = await readFile(new URL(url));
    return { format: 'module', shortCircuit: true, source: `export default Uint8Array.from(atob(${JSON.stringify(b.toString('base64'))}), (c) => c.charCodeAt(0));` };
  }
  return nextLoad(url, context);
}
