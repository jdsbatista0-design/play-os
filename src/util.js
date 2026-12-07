export class Erro extends Error {
  constructor(status, mensagem) { super(mensagem); this.status = status; }
}

export function json(dados, status = 200, extra = {}) {
  return new Response(JSON.stringify(dados), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });
}

let _paramsPorDb = new WeakMap();

export function limparCacheParams(env = null) {
  if (env?.DB) _paramsPorDb.delete(env.DB);
  else _paramsPorDb = new WeakMap();
}

export async function params(env, { forcar = false } = {}) {
  const agora = Date.now();
  const db = env?.DB;
  const cached = db ? _paramsPorDb.get(db) : null;
  if (!forcar && cached && agora < cached.exp) return { ...cached.dados };
  const r = await db.prepare(`SELECT chave, valor FROM parametros`).all();
  const dados = Object.fromEntries(r.results.map((x) => [x.chave, x.valor]));
  if (db) _paramsPorDb.set(db, { dados, exp: agora + 15000 });
  return { ...dados };
}

export function paramsPublicos(p) {
  const { olist_token, contrato_webhook_token, ...resto } = p;
  return resto;
}
