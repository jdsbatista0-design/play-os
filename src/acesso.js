// Login, sessões, convites e quem pode fazer o quê.
// Mesmo formato de senha e de sessão do sistema anterior: quem já tinha acesso continua entrando igual.
import { Erro, limpo } from './util.js';
import { agoraBR } from './regras.js';

const COOKIE = 'pbos';
const DIAS_SESSAO = 30;

// Funções deste sistema. Quem tinha outra função (montagem, personalização) fica sem acesso.
export const FUNCOES = {
  gestao: { nome: 'Gestão', perfil: 'gestao' },
  estoque: { nome: 'Cilindros e gás', perfil: 'operacao' },
  entrega: { nome: 'Entrega', perfil: 'operacao' },
  vendas: { nome: 'Vendas (consulta)', perfil: 'vendas' },
};
const APELIDOS = { admin: 'gestao', motorista: 'entrega', comercial: 'vendas' };

export function funcaoDe(u) {
  const f = APELIDOS[u?.funcao] || u?.funcao;
  if (u?.perfil === 'gestao' && !FUNCOES[f]) return 'gestao';
  return FUNCOES[f] ? f : null;
}

const PODE = {
  gestao: ['*'],
  estoque: ['ver', 'saida_criar', 'saida_operar', 'entregar', 'retorno', 'renovar', 'pagamento', 'gas', 'cilindro_editar', 'clientes_editar', 'indicadores'],
  entrega: ['ver', 'entregar', 'retorno'],
  vendas: ['ver', 'saida_criar', 'clientes_editar'],
};

export function pode(u, acao) {
  const f = funcaoDe(u);
  if (!f) return false;
  const l = PODE[f] || [];
  return l.includes('*') || l.includes(acao);
}
export function exigir(u, acao) {
  if (!u) throw new Erro(401, 'Entre de novo.');
  if (!pode(u, acao)) throw new Erro(403, 'Esta tarefa é de outra função. Fale com a gestão.');
}

function hex(b) { return [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); }
function deHex(h) { return new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16))); }

export async function hashSenha(senha, salHex) {
  const sal = salHex ? deHex(salHex) : crypto.getRandomValues(new Uint8Array(16));
  const chave = await crypto.subtle.importKey('raw', new TextEncoder().encode(senha), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: sal, iterations: 100000 }, chave, 256);
  return { hash: hex(new Uint8Array(bits)), sal: hex(sal) };
}
export function tokenAleatorio(bytes = 24) {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}

let temAdmin = false;
export async function garantirAdmin(env) {
  if (temAdmin) return;
  const n = await env.DB.prepare('SELECT count(*) n FROM usuarios').first('n');
  if (n > 0) { temAdmin = true; return; }
  if (!env.ADMIN_EMAIL || !env.ADMIN_SENHA) return;
  const { hash, sal } = await hashSenha(env.ADMIN_SENHA);
  await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao) VALUES (?,?,?,?, 'gestao', 'gestao')`)
    .bind(env.ADMIN_NOME || 'Gestão', String(env.ADMIN_EMAIL).trim().toLowerCase(), hash, sal).run();
  temAdmin = true;
}
export function _reiniciarAdmin() { temAdmin = false; }

export async function entrar(env, email, senha, ip) {
  email = String(email || '').trim().toLowerCase();
  const db = env.DB;
  const [rec, us] = await db.batch([
    db.prepare(`SELECT count(*) n FROM tentativas WHERE email = ? AND quando > datetime('now','-15 minutes')`).bind(email),
    db.prepare('SELECT * FROM usuarios WHERE email = ? AND ativo = 1').bind(email),
  ]);
  if ((rec.results[0]?.n || 0) >= 8) throw new Erro(429, 'Muitas tentativas. Espere 15 minutos.');
  const usr = us.results[0];
  const ok = usr && (await hashSenha(String(senha || ''), usr.sal)).hash === usr.senha_hash;
  if (!ok) {
    await db.prepare(`INSERT INTO tentativas (email, quando) VALUES (?, datetime('now'))`).bind(email).run();
    throw new Erro(401, 'E-mail ou senha incorretos.');
  }
  if (!funcaoDe(usr)) throw new Erro(403, 'Este sistema agora é só de cilindros e gás, e sua função não usa ele. Fale com a gestão.');
  const token = tokenAleatorio();
  await db.batch([
    db.prepare('DELETE FROM tentativas WHERE email = ?').bind(email),
    db.prepare(`DELETE FROM sessoes WHERE expira < datetime('now')`),
    db.prepare(`INSERT INTO sessoes (token, usuario_id, expira) VALUES (?, ?, datetime('now', ?))`).bind(token, usr.id, `+${DIAS_SESSAO} days`),
    db.prepare(`INSERT INTO auditoria (usuario_id, acao, alvo, detalhe, em) VALUES (?, 'login', NULL, ?, ?)`).bind(usr.id, ip || null, agoraBR()),
  ]);
  return { token };
}

export async function usuarioDaRequisicao(env, req) {
  const token = lerCookie(req);
  if (!token) return null;
  const u = await env.DB.prepare(
    `SELECT u.id, u.nome, u.email, u.perfil, u.funcao FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
     WHERE s.token = ? AND s.expira > datetime('now') AND u.ativo = 1`).bind(token).first();
  if (!u) return null;
  const f = funcaoDe(u);
  if (!f) return null;
  return { id: u.id, nome: u.nome, email: u.email, funcao: f, funcao_nome: FUNCOES[f].nome, gestao: f === 'gestao', token };
}

export async function sair(env, req) {
  const token = lerCookie(req);
  if (token) await env.DB.prepare('DELETE FROM sessoes WHERE token = ?').bind(token).run();
}
export function cookieSessao(token, req) {
  const seguro = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DIAS_SESSAO * 86400}${seguro}`;
}
export function cookieApagar() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
function lerCookie(req) {
  const c = req.headers.get('Cookie') || '';
  const m = c.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]+)`));
  return m ? m[1] : null;
}

export async function registrar(env, usuarioId, acao, alvo, detalhe) {
  try {
    await env.DB.prepare('INSERT INTO auditoria (usuario_id, acao, alvo, detalhe, em) VALUES (?,?,?,?,?)')
      .bind(usuarioId ?? null, acao, alvo ?? null, detalhe == null ? null : String(detalhe).slice(0, 500), agoraBR()).run();
  } catch (e) { console.error('auditoria', e?.message || e); }
}
export function stmtAuditoria(env, usuarioId, acao, alvo, detalhe) {
  return env.DB.prepare('INSERT INTO auditoria (usuario_id, acao, alvo, detalhe, em) VALUES (?,?,?,?,?)')
    .bind(usuarioId ?? null, acao, alvo ?? null, detalhe == null ? null : String(detalhe).slice(0, 500), agoraBR());
}

// ---------------------------------------------------------------- usuários (gestão)
export async function listarUsuarios(env) {
  const r = await env.DB.prepare(`SELECT id, nome, CASE WHEN email LIKE '%@convite.pendente' THEN '' ELSE email END email, perfil, funcao, ativo, criado_em,
    CASE WHEN convite IS NOT NULL AND convite_expira > datetime('now') THEN convite END convite FROM usuarios ORDER BY ativo DESC, nome`).all();
  return r.results.map((x) => {
    const f = funcaoDe(x);
    return { ...x, funcao: f || x.funcao, funcao_nome: f ? FUNCOES[f].nome : 'Sem acesso a este sistema', tem_acesso: !!f && !!x.ativo };
  });
}

export async function salvarUsuario(env, u, id, b) {
  const atual = await env.DB.prepare('SELECT * FROM usuarios WHERE id = ?').bind(id).first();
  if (!atual) throw new Erro(404, 'Pessoa não encontrada.');
  const sets = [];
  const vals = [];
  if (b.nome != null) { const n = limpo(b.nome, 80); if (!n) throw new Erro(400, 'Diga o nome.'); sets.push('nome = ?'); vals.push(n); }
  if (b.funcao != null) {
    if (!FUNCOES[b.funcao]) throw new Erro(400, 'Função inválida.');
    if (Number(id) === u.id && b.funcao !== 'gestao') throw new Erro(400, 'Você não pode tirar a sua própria gestão.');
    sets.push('funcao = ?', 'perfil = ?'); vals.push(b.funcao, FUNCOES[b.funcao].perfil);
  }
  if (b.ativo != null) {
    if (Number(id) === u.id && !b.ativo) throw new Erro(400, 'Você não pode desativar a si mesmo.');
    sets.push('ativo = ?'); vals.push(b.ativo ? 1 : 0);
  }
  if (!sets.length) return { id: Number(id) };
  const stmts = [env.DB.prepare(`UPDATE usuarios SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id)];
  if (b.ativo === false || b.ativo === 0 || b.funcao != null) stmts.push(env.DB.prepare('DELETE FROM sessoes WHERE usuario_id = ?').bind(id));
  stmts.push(stmtAuditoria(env, u.id, 'usuario_alterado', `usuario ${id}`, JSON.stringify(b)));
  await env.DB.batch(stmts);
  return { id: Number(id) };
}

export async function convidar(env, u, id, b) {
  const token = tokenAleatorio(16);
  if (id) {
    const r = await env.DB.prepare(`UPDATE usuarios SET convite = ?, convite_expira = datetime('now', '+14 days') WHERE id = ?`).bind(token, id).run();
    if (r.meta.changes !== 1) throw new Erro(404, 'Pessoa não encontrada.');
    await registrar(env, u.id, 'convite_reenviado', `usuario ${id}`, null);
    return { id: Number(id), convite: token };
  }
  const nome = limpo(b.nome, 80);
  if (!nome) throw new Erro(400, 'Diga o nome da pessoa.');
  if (!FUNCOES[b.funcao]) throw new Erro(400, 'Escolha a função.');
  const h = await hashSenha(tokenAleatorio(24));
  const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, convite, convite_expira) VALUES (?,?,?,?,?,?,?, datetime('now', '+14 days'))`)
    .bind(nome, `${token}@convite.pendente`, h.hash, h.sal, FUNCOES[b.funcao].perfil, b.funcao, token).run();
  await registrar(env, u.id, 'convite_criado', nome, b.funcao);
  return { id: r.meta.last_row_id, convite: token };
}

export async function conviteValido(env, token) {
  return env.DB.prepare(`SELECT id, nome, funcao, perfil FROM usuarios WHERE convite = ? AND convite_expira > datetime('now') AND ativo = 1`).bind(token).first();
}

export async function aceitarConvite(env, token, b, ip) {
  const c = await conviteValido(env, token);
  if (!c) throw new Erro(410, 'Este convite não vale mais. Peça um novo para a gestão.');
  if (!funcaoDe(c)) throw new Erro(403, 'Sua função não usa este sistema. Fale com a gestão.');
  const email = String(b.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Erro(400, 'Digite um e-mail válido.');
  if (String(b.senha || '').length < 6) throw new Erro(400, 'A senha precisa de 6 caracteres ou mais.');
  if (b.senha !== b.senha2) throw new Erro(400, 'As duas senhas não são iguais.');
  const ja = await env.DB.prepare('SELECT id FROM usuarios WHERE email = ? AND id != ?').bind(email, c.id).first();
  if (ja) throw new Erro(409, 'Este e-mail já tem acesso. Use outro ou entre com ele.');
  const h = await hashSenha(String(b.senha));
  await env.DB.prepare('UPDATE usuarios SET email = ?, senha_hash = ?, sal = ?, convite = NULL, convite_expira = NULL WHERE id = ?').bind(email, h.hash, h.sal, c.id).run();
  await registrar(env, c.id, 'convite_aceito', email, null);
  return entrar(env, email, b.senha, ip);
}

export async function trocarSenha(env, u, b) {
  const usr = await env.DB.prepare('SELECT * FROM usuarios WHERE id = ?').bind(u.id).first();
  const ok = usr && (await hashSenha(String(b.atual || ''), usr.sal)).hash === usr.senha_hash;
  if (!ok) throw new Erro(400, 'A senha atual não confere.');
  if (String(b.nova || '').length < 6) throw new Erro(400, 'A nova senha precisa de 6 caracteres ou mais.');
  const h = await hashSenha(String(b.nova));
  await env.DB.batch([
    env.DB.prepare('UPDATE usuarios SET senha_hash = ?, sal = ? WHERE id = ?').bind(h.hash, h.sal, u.id),
    env.DB.prepare('DELETE FROM sessoes WHERE usuario_id = ? AND token != ?').bind(u.id, u.token),
  ]);
  return { ok: true };
}
