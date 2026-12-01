export class Erro extends Error {
  constructor(status, mensagem) { super(mensagem); this.status = status; }
}

export function json(dados, status = 200, extra = {}) {
  return new Response(JSON.stringify(dados), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });
}

// Cache leve em memória por isolate (evita ida extra ao D1 em toda requisição; invalidado a cada escrita).
let _paramsCache = null;
let _paramsExp = 0;

export function limparCacheParams() {
  _paramsCache = null;
  _paramsExp = 0;
}

export async function params(env, { forcar = false } = {}) {
  const agora = Date.now();
  if (!forcar && _paramsCache && agora < _paramsExp) return { ..._paramsCache };
  const r = await env.DB.prepare(`SELECT chave, valor FROM parametros`).all();
  _paramsCache = Object.fromEntries(r.results.map((x) => [x.chave, x.valor]));
  _paramsExp = agora + 15000;
  return { ..._paramsCache };
}

// Parâmetros que podem ir para a tela (o token do Olist nunca sai do servidor).
export function paramsPublicos(p) {
  const { olist_token, ...resto } = p;
  return { ...resto, olist_ligado: !!olist_token };
}
