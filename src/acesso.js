// Autenticação, sessões, RBAC para gestão patrimonial de cilindros e auditoria completa.

const COOKIE = 'pbos';
const DIAS_SESSAO = 30;

export const FUNCOES = {
  admin: { nome: 'Administrador', perfil: 'gestao', descricao: 'Acesso total ao sistema, equipe, parâmetros e auditoria' },
  gestao: { nome: 'Gestão / Sócio', perfil: 'gestao', descricao: 'Aprovações, prorrogações, abonos, editar/excluir inventários e relatório antifraude' },
  estoque: { nome: 'Estoque', perfil: 'operacao', descricao: 'Fornecedor c/ NF, enchimento c/ origem, manômetro no retorno e contagem de inventário' },
  motorista: { nome: 'Motorista', perfil: 'operacao', descricao: 'Rotas do dia, entregas, coletas (volta em transporte p/ conferência) e assinatura' },
  coordenacao: { nome: 'Coordenação / Cobrança', perfil: 'operacao', descricao: 'Clientes, contratos, cobrança de diárias e acompanhamento (não abona, não estorna)' },
  vendas: { nome: 'Vendas / Balcão', perfil: 'operacao', descricao: 'Pedidos, clientes, contratos e atendimento no balcão (entregar, trocar e receber devolução)' },
  // Decisão do Jow (16/12/2026): Josué e Matheus entram só na separação da decoração.
  producao: { nome: 'Produção (decoração)', perfil: 'operacao', descricao: 'Separa o material da decoração' },
  // Retrocompatibilidade para usuários já existentes no D1
  operacao: { nome: 'Operação / Estoque', perfil: 'operacao', descricao: 'Operação de estoque e movimentações de pátio' },
  entrega: { nome: 'Motorista / Entrega', perfil: 'operacao', descricao: 'Entregas e coletas em rota' },
  comercial: { nome: 'Atendimento / Contratos', perfil: 'operacao', descricao: 'Atendimento, clientes e contratos' },
  financeiro: { nome: 'Auditoria / Consulta', perfil: 'operacao', descricao: 'Consulta e relatórios' },
  montagem: { nome: 'Produção / Montagem', perfil: 'operacao', descricao: 'Separa o material da decoração' },
  personalizacao: { nome: 'Produção / Personalização', perfil: 'operacao', descricao: 'Separa o material da decoração' },
};

export const PERFIS = {
  gestao: { nome: 'Gestão', gestao: true },
  operacao: { nome: 'Operação', gestao: false },
};

export const PERMISSOES_SO_GESTAO = new Set([
  'estorno',
  'inventario_aprovar',
  'inventario_editar',
  'prorrogar',
  'abonar',
  'data_retroativa',
  'encerrar_com_cilindro',
  'usuarios_gerir',
  'parametros',
  'excecoes',
]);

export const CATALOGO_PERMISSOES = [
  { chave: 'visao', nome: 'Ver Painel e Indicadores Operacionais', grupo: 'Geral' },
  { chave: 'cilindros', nome: 'Consultar Frota e Ficha de Cilindros', grupo: 'Estoque' },
  { chave: 'cilindros_criar', nome: 'Cadastrar Novos Cilindros', grupo: 'Estoque' },
  { chave: 'operacoes', nome: 'Registrar Entradas, Saídas, Trocas e Enchimentos', grupo: 'Estoque' },
  { chave: 'balcao', nome: 'Atender no Balcão: Entregar, Trocar e Receber Devolução', grupo: 'Estoque' },
  { chave: 'inventario', nome: 'Abrir e Bipar Contagens de Inventário', grupo: 'Estoque' },
  { chave: 'logistica', nome: 'Gerenciar Rotas do Dia e Concluir Paradas', grupo: 'Logística' },
  { chave: 'operacoes_externas', nome: 'Executar Entregas e Coletas em Rua (Motorista)', grupo: 'Logística' },
  { chave: 'logistica_solicitar', nome: 'Solicitar Entregas / Retiradas na Rota', grupo: 'Logística' },
  { chave: 'nota_fiscal', nome: 'Marcar nota fiscal emitida no pedido da rota', grupo: 'Logística' },
  { chave: 'separacao', nome: 'Separar pedidos da rota (cilindros e decoração)', grupo: 'Logística' },
  { chave: 'clientes', nome: 'Cadastrar e Editar Clientes', grupo: 'Clientes e Contratos' },
  { chave: 'contratos', nome: 'Criar e Enviar Contratos p/ Assinatura', grupo: 'Clientes e Contratos' },
  { chave: 'cobranca_diarias', nome: 'Cobrar Diárias em Atraso (sem abonar)', grupo: 'Clientes e Contratos' },
  { chave: 'cotacoes', nome: 'Criar e Enviar Orçamentos de Decoração com Balões', grupo: 'Decoração' },
  { chave: 'producao_decor', nome: 'Separar o Material da Decoração (Produção)', grupo: 'Decoração' },
  { chave: 'exportar', nome: 'Exportar Planilhas CSV', grupo: 'Auditoria' },
  { chave: 'auditoria', nome: 'Visualizar Trilha de Auditoria', grupo: 'Auditoria' },
];

export const PERMISSOES = {
  admin: ['*'],
  gestao: ['*'],
  estoque: ['visao', 'cilindros', 'cilindros_criar', 'operacoes', 'clientes', 'contratos', 'logistica', 'inventario', 'separacao', 'nota_fiscal'],
  operacao: ['visao', 'cilindros', 'cilindros_criar', 'operacoes', 'clientes', 'contratos', 'logistica', 'inventario', 'separacao', 'nota_fiscal'],
  motorista: ['logistica', 'operacoes_externas', 'cilindros'],
  entrega: ['logistica', 'operacoes_externas', 'cilindros'],
  coordenacao: ['visao', 'cilindros', 'clientes', 'contratos', 'cobranca_diarias', 'logistica_solicitar', 'cotacoes', 'nota_fiscal'],
  comercial: ['visao', 'cilindros', 'clientes', 'contratos', 'logistica_solicitar', 'cotacoes', 'nota_fiscal'],
  // Balcão: "os dois" (decisão do Jow, 16/12/2026) — a vendedora também entrega, troca e recebe devolução no balcão.
  vendas: ['visao', 'cilindros', 'clientes', 'contratos', 'logistica_solicitar', 'cotacoes', 'nota_fiscal', 'balcao'],
  financeiro: ['visao', 'cilindros', 'clientes', 'contratos', 'cobranca_diarias', 'exportar', 'auditoria'],
  producao: ['producao_decor'],
  montagem: ['producao_decor'],
  personalizacao: ['producao_decor'],
};

export function parsePermissoesCustom(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw)); } catch { return null; }
}

export function permissoesEfetivas(funcao, perfil, permissoesCustom = null) {
  const isGestao = perfil === 'gestao' || funcao === 'admin' || funcao === 'gestao';
  if (isGestao) return ['*'];
  const base = new Set(PERMISSOES[funcao] || []);
  const custom = parsePermissoesCustom(permissoesCustom);
  if (custom) {
    if (Array.isArray(custom)) {
      base.clear();
      for (const p of custom) if (!PERMISSOES_SO_GESTAO.has(p)) base.add(p);
    } else {
      if (Array.isArray(custom.permitir)) {
        for (const p of custom.permitir) if (!PERMISSOES_SO_GESTAO.has(p)) base.add(p);
      }
      if (Array.isArray(custom.negar)) {
        for (const p of custom.negar) base.delete(p);
      }
    }
  }
  for (const restrita of PERMISSOES_SO_GESTAO) base.delete(restrita);
  return [...base];
}

export function pode(u, perm) {
  if (!u) return false;
  const isGestao = u.gestao || u.perfil === 'gestao' || u.funcao === 'admin' || u.funcao === 'gestao';
  if (isGestao) return true;
  if (PERMISSOES_SO_GESTAO.has(perm)) return false;
  const lista = Array.isArray(u.permissoes_efetivas)
    ? u.permissoes_efetivas
    : permissoesEfetivas(u.funcao, u.perfil, u.permissoes_json || u.permissoes);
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

const _adminPorDb = new WeakSet();
export async function garantirAdmin(env) {
  const db = env?.DB;
  if (db && _adminPorDb.has(db)) return;
  const n = await db.prepare(`SELECT count(*) n FROM usuarios`).first('n');
  if (n > 0) { if (db) _adminPorDb.add(db); return; }
  if (!env.ADMIN_EMAIL || !env.ADMIN_SENHA) return;
  const { hash, sal } = await hashSenha(env.ADMIN_SENHA);
  await db.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao) VALUES (?,?,?,?, 'gestao', 'admin')`)
    .bind(env.ADMIN_NOME || 'Administrador', env.ADMIN_EMAIL.trim().toLowerCase(), hash, sal).run();
  if (db) _adminPorDb.add(db);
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
    `SELECT u.id, u.nome, u.email, u.perfil, u.funcao, u.permissoes_json FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
     WHERE s.token = ? AND s.expira > datetime('now') AND u.ativo = 1`).bind(token).first();
  if (!u) return null;
  const p = PERFIS[u.perfil] || PERFIS.operacao;
  const gestao = p.gestao || u.funcao === 'admin' || u.funcao === 'gestao';
  const permissoes_efetivas = permissoesEfetivas(u.funcao, u.perfil, u.permissoes_json);
  return { ...u, perfil_nome: p.nome, gestao, permissoes_efetivas, token };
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
  const ip = extra?.ip ? String(extra.ip) : null;
  try {
    await env.DB.prepare(`INSERT INTO auditoria (usuario_id, acao, alvo, detalhe, estado_antes, estado_depois, motivo, ip) VALUES (?,?,?,?,?,?,?,?)`)
      .bind(usuarioId ?? null, acao, alvo ?? null, detalhe == null ? null : String(detalhe), antes, depois, motivo, ip).run();
  } catch {
    try {
      await env.DB.prepare(`INSERT INTO auditoria (usuario_id, acao, alvo, detalhe, estado_antes, estado_depois, motivo) VALUES (?,?,?,?,?,?,?)`)
        .bind(usuarioId ?? null, acao, alvo ?? null, detalhe == null ? null : String(detalhe), antes, depois, motivo).run();
    } catch {
      await env.DB.prepare(`INSERT INTO auditoria (usuario_id, acao, alvo, detalhe) VALUES (?,?,?,?)`)
        .bind(usuarioId ?? null, acao, alvo ?? null, detalhe == null ? null : String(detalhe)).run();
    }
  }
}

function lerCookie(req, nome) {
  const c = req.headers.get('Cookie') || '';
  const m = c.match(new RegExp(`(?:^|;\\s*)${nome}=([a-f0-9]+)`));
  return m ? m[1] : null;
}
function bytesParaHex(b) { return [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); }
function hexParaBytes(h) { return new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16))); }
