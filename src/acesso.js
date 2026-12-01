// Autenticação, sessões, RBAC real no backend (6 funções especialistas + legado) e auditoria completa.

const COOKIE = 'pbos';
const DIAS_SESSAO = 30;

export const FUNCOES = {
  admin: { nome: 'Administrador', perfil: 'gestao' },
  gestao: { nome: 'Gestor', perfil: 'gestao' },
  comercial: { nome: 'Comercial', perfil: 'vendas' },
  vendas: { nome: 'Comercial / Vendas', perfil: 'vendas' },
  estoque: { nome: 'Estoque e Envase', perfil: 'operacao' },
  motorista: { nome: 'Motorista / Logística', perfil: 'operacao' },
  entrega: { nome: 'Motorista / Entrega', perfil: 'operacao' },
  financeiro: { nome: 'Financeiro (Gerencial)', perfil: 'vendas' },
  montagem: { nome: 'Montagem (Decorações)', perfil: 'operacao' },
  personalizacao: { nome: 'Personalização (Decorações)', perfil: 'operacao' },
};

export const PERFIS = {
  gestao: { nome: 'Gestão', precos: true, gestao: true },
  vendas: { nome: 'Comercial', precos: true, gestao: false },
  operacao: { nome: 'Operação', precos: false, gestao: false },
};

// Matriz de permissões reais no backend por função (Seção 17)
export const PERMISSOES = {
  admin: ['*'],
  gestao: ['visao', 'cilindros', 'cilindros_criar', 'operacoes', 'estorno', 'clientes', 'crm', 'contratos', 'contratos_modelos', 'logistica', 'inventario', 'inventario_aprovar', 'gestao', 'meta', 'exportar', 'auditoria', 'decoracao'],
  comercial: ['visao', 'cilindros', 'clientes', 'crm', 'contratos', 'logistica_solicitar', 'decoracao'],
  vendas: ['visao', 'cilindros', 'clientes', 'crm', 'contratos', 'logistica_solicitar', 'decoracao'],
  estoque: ['visao', 'cilindros', 'cilindros_criar', 'operacoes', 'logistica', 'inventario'],
  motorista: ['logistica', 'operacoes_externas', 'cilindros'],
  entrega: ['logistica', 'operacoes_externas', 'cilindros'],
  financeiro: ['visao', 'cilindros', 'clientes', 'contratos', 'gestao', 'meta', 'exportar', 'auditoria'],
  montagem: ['decoracao_montagem', 'cilindros'],
  personalizacao: ['decoracao_montagem', 'cilindros'],
};

export function pode(u, perm) {
  if (!u) return false;
  if (u.perfil === 'gestao' || u.funcao === 'admin' || u.funcao === 'gestao') return true;
  const lista = PERMISSOES[u.funcao] || [];
  return lista.includes('*') || lista.includes(perm);
}

export async function hashSenha(senha, salHex) {
  const sal = salHex ? hexParaBytes(salHex) : crypto.getRandomValues(new Uint8Array(16));
  const chave = await crypto.subtle.importKey('raw', new TextEncoder().encode(senha), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: sal, iterations: 100000 }, chave, 256);
  return { hash: bytesParaHex(new Uint8Array(bits)), sal: bytesParaHex(sal) };
}

export function tokenAleatorio(bytes = 24) {
  return bytesParaHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

let temAdmin = false;
export async function garantirAdmin(env) {
  if (temAdmin) return;
  const n = await env.DB.prepare(`SELECT count(*) n FROM usuarios`).first('n');
  if (n > 0) { temAdmin = true; return; }
  if (!env.ADMIN_EMAIL || !env.ADMIN_SENHA) return;
  const { hash, sal } = await hashSenha(env.ADMIN_SENHA);
  await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao) VALUES (?,?,?,?, 'gestao', 'admin')`)
    .bind(env.ADMIN_NOME || 'Administrador', env.ADMIN_EMAIL.trim().toLowerCase(), hash, sal).run();
  temAdmin = true;
}

export async function entrar(env, email, senha, ip) {
  email = String(email || '').trim().toLowerCase();
  const db = env.DB;
  const [rec, u] = await db.batch([
    db.prepare(`SELECT count(*) n FROM tentativas WHERE email = ? AND quando > datetime('now','-15 minutes')`).bind(email),
    db.prepare(`SELECT * FROM usuarios WHERE email = ? AND ativo = 1`).bind(email),
  ]);
  if ((rec.results[0]?.n || 0) >= 8) return { erro: 'Muitas tentativas. Espere 15 minutos.' };
  const usr = u.results[0];
  const ok = usr && (await hashSenha(String(senha || ''), usr.sal)).hash === usr.senha_hash;
  if (!ok) {
    await db.prepare(`INSERT INTO tentativas (email, quando) VALUES (?, datetime('now'))`).bind(email).run();
    return { erro: 'E-mail ou senha incorretos.' };
  }
  const token = tokenAleatorio();
  await db.batch([
    db.prepare(`DELETE FROM tentativas WHERE email = ?`).bind(email),
    db.prepare(`INSERT INTO sessoes (token, usuario_id, expira) VALUES (?, ?, datetime('now', ?))`).bind(token, usr.id, `+${DIAS_SESSAO} days`),
    db.prepare(`INSERT INTO auditoria (usuario_id, acao, alvo, detalhe) VALUES (?, 'login', NULL, ?)`).bind(usr.id, ip || null),
  ]);
  return { token };
}

export async function usuarioDaRequisicao(env, req) {
  const token = lerCookie(req, COOKIE);
  if (!token) return null;
  const u = await env.DB.prepare(
    `SELECT u.id, u.nome, u.email, u.perfil, u.funcao FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
     WHERE s.token = ? AND s.expira > datetime('now') AND u.ativo = 1`).bind(token).first();
  if (!u) return null;
  const p = PERFIS[u.perfil] || PERFIS.operacao;
  return { ...u, perfil_nome: p.nome, precos: p.precos, gestao: p.gestao || u.funcao === 'admin', token };
}

export async function sair(env, req) {
  const token = lerCookie(req, COOKIE);
  if (token) await env.DB.prepare(`DELETE FROM sessoes WHERE token = ?`).bind(token).run();
}

export function cookieSessao(token, req) {
  const seguro = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DIAS_SESSAO * 86400}${seguro}`;
}
export function cookieApagar() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export async function registrar(env, usuarioId, acao, alvo, detalhe, extra = null) {
  const antes = extra?.antes != null ? (typeof extra.antes === 'string' ? extra.antes : JSON.stringify(extra.antes)) : null;
  const depois = extra?.depois != null ? (typeof extra.depois === 'string' ? extra.depois : JSON.stringify(extra.depois)) : null;
  const motivo = extra?.motivo ? String(extra.motivo) : null;
  try {
    await env.DB.prepare(`INSERT INTO auditoria (usuario_id, acao, alvo, detalhe, estado_antes, estado_depois, motivo) VALUES (?,?,?,?,?,?,?)`)
      .bind(usuarioId ?? null, acao, alvo ?? null, detalhe == null ? null : String(detalhe), antes, depois, motivo).run();
  } catch {
    await env.DB.prepare(`INSERT INTO auditoria (usuario_id, acao, alvo, detalhe) VALUES (?,?,?,?)`)
      .bind(usuarioId ?? null, acao, alvo ?? null, detalhe == null ? null : String(detalhe)).run();
  }
}

function lerCookie(req, nome) {
  const c = req.headers.get('Cookie') || '';
  const m = c.match(new RegExp(`(?:^|;\\s*)${nome}=([a-f0-9]+)`));
  return m ? m[1] : null;
}
function bytesParaHex(b) { return [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); }
function hexParaBytes(h) { return new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16))); }
