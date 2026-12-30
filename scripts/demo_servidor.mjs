// Servidor HTTP local para demonstração do Play OS com banco fictício de 30 dias (Seção 6).
// Roda 100% em SQLite local — nunca acessa Cloudflare nem o banco de produção.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { abrirEnvSqlite, gerarDemo30Dias } from './demo_gerar.mjs';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.html') || url.endsWith('.txt')) {
      const txt = fs.readFileSync(fileURLToPath(url), 'utf8');
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(txt)};` };
    }
    if (url.endsWith('.png')) {
      const buf = fs.readFileSync(fileURLToPath(url));
      const b64 = buf.toString('base64');
      return {
        format: 'module',
        shortCircuit: true,
        source: `const b = Buffer.from(${JSON.stringify(b64)}, 'base64'); export default b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);`,
      };
    }
    return nextLoad(url, context);
  },
});

const dbPath = path.resolve(process.env.DEMO_DB || '.wrangler/demo-30d.sqlite');
const regen = process.argv.includes('--regen');
if (regen || !fs.existsSync(dbPath)) {
  const res = await gerarDemo30Dias(dbPath);
  console.log('Banco demo gerado em:', res.dbPath, '| Hoje:', res.hoje);
}

const env = abrirEnvSqlite(dbPath);
const { default: worker } = await import('../src/index.js');

// Modo robô: situações tortas no banco e volta ao ponto marcado depois de cada clique.
if (process.env.ROBO) {
  const { criarSituacoes } = await import('../teste/robo/situacoes.mjs');
  const gestao = await env.DB.prepare(`SELECT * FROM usuarios WHERE email = 'jow@demo.local'`).first();
  console.log('Situações:', (await criarSituacoes(env, { gestao: { ...gestao, gestao: true } })).length);
  await (await import('../teste/robo/vendas.mjs')).criarVendas(env);
}

const publicDir = path.resolve('public');
const porta = Number(process.env.PORT || 8788);
const server = http.createServer(async (req, res) => {
  try {
    // Serve assets estáticos de ./public (ex.: /catalogo/prod/*.jpg, /catalogo/fontes/*.jpg)
    const reqUrl = new URL(`http://127.0.0.1:${porta}${req.url || '/'}`);
    if ((req.method === 'GET' || req.method === 'HEAD') && reqUrl.pathname.startsWith('/catalogo/')) {
      const rel = path.normalize(reqUrl.pathname).replace(/^([/\\])+/, '');
      const full = path.resolve(publicDir, rel);
      if (full.startsWith(publicDir) && fs.existsSync(full) && fs.statSync(full).isFile()) {
        const ext = path.extname(full).toLowerCase();
        const ct = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.png' ? 'image/png' : 'application/octet-stream';
        res.statusCode = 200;
        res.setHeader('Content-Type', ct);
        res.setHeader('Cache-Control', 'no-cache');
        res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(full));
        return;
      }
      res.statusCode = 404;
      res.end('Not found');
      return;
    }
    if (process.env.ROBO && reqUrl.pathname === '/__marca') { env.raw.exec('BEGIN; SAVEPOINT robo'); return res.end('ok'); }
    if (process.env.ROBO && reqUrl.pathname === '/__volta') { env.raw.exec('ROLLBACK TO robo'); return res.end('ok'); }
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const url = `http://127.0.0.1:${porta}${req.url || '/'}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
    }
    const webReq = new Request(url, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method || 'GET') ? undefined : body,
    });
    const webRes = await worker.fetch(webReq, env);
    res.statusCode = webRes.status;
    webRes.headers.forEach((v, k) => res.setHeader(k, v));
    const arr = new Uint8Array(await webRes.arrayBuffer());
    res.end(Buffer.from(arr));
  } catch (e) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ erro: e?.message || 'Erro interno no servidor demo' }));
  }
});

server.listen(porta, '127.0.0.1', () => {
  console.log(`\n=== PLAY OS DEMO LOCAL (30 DIAS FICTÍCIOS) ===`);
  console.log(`URL: http://127.0.0.1:${porta}`);
  console.log(`Banco local: ${dbPath} (produção NÃO tocada)`);
  console.log(`\nLogins de teste (senha: demo1234):`);
  console.log(` - Gestão:          jow@demo.local`);
  console.log(` - Estoque:         alvaro@demo.local`);
  console.log(` - Motorista:       wagner@demo.local`);
  console.log(` - Adm / Cobrança:  alzira@demo.local`);
  console.log(` - Vendas:          karen@demo.local`);
  console.log(` - Montagem:        montagem@demo.local`);
  console.log(` - Personalização:  pers@demo.local\n`);
});
