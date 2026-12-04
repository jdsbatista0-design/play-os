export class Erro extends Error {
  constructor(status, mensagem, extra = null) { super(mensagem); this.status = status; this.extra = extra; }
}

export function json(dados, status = 200, extra = {}) {
  return new Response(JSON.stringify(dados), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });
}

export function html(texto, status = 200, extra = {}) {
  return new Response(texto, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      ...extra,
    },
  });
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function limpo(v, max = 500) {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, max) : null;
}

// Parâmetros com cache curto por isolate (invalidado a cada gravação).
let _cache = null;
let _exp = 0;
export function limparCacheParams() { _cache = null; _exp = 0; }
export async function params(env, { forcar = false } = {}) {
  const agora = Date.now();
  if (!forcar && _cache && agora < _exp) return { ..._cache };
  const r = await env.DB.prepare('SELECT chave, valor FROM parametros').all();
  _cache = Object.fromEntries(r.results.map((x) => [x.chave, x.valor]));
  _exp = agora + 15000;
  return { ..._cache };
}

// Chave contra clique duplo: a tela manda uma chave por formulário aberto.
// O INSERT vai como primeira instrução do batch: se a chave já existe, o batch inteiro é recusado.
export function stmtChave(env, chave) {
  const c = String(chave || '').trim();
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(c)) return null;
  return env.DB.prepare('INSERT INTO chaves (chave) VALUES (?)').bind(c);
}

export function ehDuplicado(e) {
  const m = String(e?.message || e || '');
  return /UNIQUE constraint failed: chaves\.chave/i.test(m);
}

// Executa um batch traduzindo as travas do banco em mensagens para o operador.
export async function gravar(env, stmts, traducoes = []) {
  try {
    return await env.DB.batch(stmts.filter(Boolean));
  } catch (e) {
    if (ehDuplicado(e)) throw new Erro(409, 'Isso já foi registrado (clique duplo). Nada foi gravado de novo.', { duplicado: true });
    const m = String(e?.message || e || '');
    for (const [re, msg] of traducoes) if (re.test(m)) throw new Erro(409, msg);
    throw e;
  }
}
