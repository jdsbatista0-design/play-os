// Autenticação, sessões, RBAC para gestão patrimonial de cilindros e auditoria completa.

const COOKIE = 'pbos';
const DIAS_SESSAO = 30;

export const FUNCOES = {
  admin: { nome: 'Administrador', perfil: 'gestao', descricao: 'Acesso total ao sistema, equipe, parâmetros e auditoria' },
  gestao: { nome: 'Gestão (Total)', perfil: 'gestao', descricao: 'Acesso total: custos, Central de Pricing, aprovações, prorrogações, abonos, inventários e antifraude' },
  estoque: { nome: 'Estoque', perfil: 'operacao', descricao: 'Fornecedor c/ NF, enchimento c/ origem, manômetro no retorno, OS e separação de produção' },
  motorista: { nome: 'Motorista', perfil: 'operacao', descricao: 'Rotas do dia, entregas, coletas (volta em transporte p/ conferência) e assinatura' },
  coordenacao: { nome: 'Gestão · Administrativo / Cobrança', perfil: 'operacao', descricao: 'Mesmo setor de Gestão para clientes, contratos, cobrança de diárias e TMA (sem custos, sem abonar/estornar)' },
  vendas: { nome: 'Vendas / Balcão', perfil: 'operacao', descricao: 'Catálogo digital, consulta de preços de venda, frota, clientes e contratos' },
  montagem: { nome: 'Montagem / Produção', perfil: 'operacao', descricao: 'Fila de montagem de balões cheios, arranjos, arcos e consulta de catálogo' },
  personalizacao: { nome: 'Personalização', perfil: 'operacao', descricao: 'Fila de personalização em vinil/adesivo, fontes (1–88) e briefing de balões' },
  // Retrocompatibilidade para usuários já existentes no D1
  operacao: { nome: 'Operação / Estoque', perfil: 'operacao', descricao: 'Operação de estoque e movimentações de pátio' },
  entrega: { nome: 'Motorista / Entrega', perfil: 'operacao', descricao: 'Entregas e coletas em rota' },
  comercial: { nome: 'Atendimento / Contratos', perfil: 'operacao', descricao: 'Atendimento, clientes e contratos' },
  financeiro: { nome: 'Financeiro', perfil: 'operacao', descricao: 'Confere e confirma pagamentos, acompanha diárias e pendências (sem custos)' },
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
  'pricing',
  'ver_custos',
  'aprovar',
  'metas',
]);

export const CATALOGO_PERMISSOES = [
  { chave: 'visao', nome: 'Ver Painel e Indicadores Operacionais', grupo: 'Geral' },
  { chave: 'cilindros', nome: 'Consultar Frota e Ficha de Cilindros', grupo: 'Estoque' },
  { chave: 'cilindros_criar', nome: 'Cadastrar Novos Cilindros', grupo: 'Estoque' },
  { chave: 'operacoes', nome: 'Registrar Entradas, Saídas, Trocas e Enchimentos', grupo: 'Estoque' },
  { chave: 'inventario', nome: 'Abrir e Bipar Contagens de Inventário', grupo: 'Estoque' },
  { chave: 'logistica', nome: 'Gerenciar Rotas do Dia e Concluir Paradas', grupo: 'Logística' },
  { chave: 'operacoes_externas', nome: 'Executar Entregas e Coletas em Rua (Motorista)', grupo: 'Logística' },
  { chave: 'logistica_solicitar', nome: 'Solicitar Entregas / Retiradas na Rota', grupo: 'Logística' },
  { chave: 'clientes', nome: 'Cadastrar e Editar Clientes', grupo: 'Clientes e Contratos' },
  { chave: 'contratos', nome: 'Criar e Enviar Contratos p/ Assinatura', grupo: 'Clientes e Contratos' },
  { chave: 'cobranca_diarias', nome: 'Cobrar Diárias em Atraso (sem abonar)', grupo: 'Clientes e Contratos' },
  { chave: 'cotacoes', nome: 'Criar e Enviar Orçamentos de Decoração com Balões', grupo: 'Decoração' },
  { chave: 'catalogo', nome: 'Consultar Catálogo Digital, Preços de Venda e Montar Seleções', grupo: 'Catálogo e Produção' },
  { chave: 'catalogo_esgotado', nome: 'Marcar e Reativar Itens Esgotados no Catálogo', grupo: 'Catálogo e Produção' },
  { chave: 'producao', nome: 'Atuar na Fila de Produção (Separação, Personalização e Montagem)', grupo: 'Catálogo e Produção' },
  { chave: 'vendas_criar', nome: 'Fazer Venda e Orçamento (Pedido Único)', grupo: 'Vendas' },
  { chave: 'vendas_ver', nome: 'Consultar Pedidos', grupo: 'Vendas' },
  { chave: 'crm', nome: 'Carteira, Leads, Funil e Recompra', grupo: 'Vendas' },
  { chave: 'confirmar_pagamento', nome: 'Confirmar Pagamentos Recebidos', grupo: 'Financeiro' },
  { chave: 'estoque_materiais', nome: 'Movimentar Estoque de Materiais (Separar, Repor, Contar)', grupo: 'Estoque' },
  { chave: 'tarefas_distribuir', nome: 'Distribuir e Reatribuir Tarefas da Equipe', grupo: 'Coordenação' },
  { chave: 'exportar', nome: 'Exportar Planilhas CSV', grupo: 'Auditoria' },
  { chave: 'auditoria', nome: 'Visualizar Trilha de Auditoria', grupo: 'Auditoria' },
];

export const PERMISSOES = {
  admin: ['*'],
  gestao: ['*'],
  estoque: ['visao', 'cilindros', 'cilindros_criar', 'operacoes', 'clientes', 'contratos', 'logistica', 'inventario', 'catalogo', 'catalogo_esgotado', 'producao', 'estoque_materiais', 'vendas_ver', 'vendas_criar'],
  operacao: ['visao', 'cilindros', 'cilindros_criar', 'operacoes', 'clientes', 'contratos', 'logistica', 'inventario', 'catalogo', 'catalogo_esgotado', 'producao', 'estoque_materiais', 'vendas_ver', 'vendas_criar'],
  motorista: ['logistica', 'operacoes_externas', 'cilindros'],
  entrega: ['logistica', 'operacoes_externas', 'cilindros'],
  coordenacao: ['visao', 'cilindros', 'clientes', 'contratos', 'cobranca_diarias', 'logistica_solicitar', 'cotacoes', 'catalogo', 'vendas_ver', 'vendas_criar', 'tarefas_distribuir'],
  comercial: ['visao', 'cilindros', 'clientes', 'contratos', 'logistica_solicitar', 'cotacoes', 'catalogo', 'vendas_criar', 'vendas_ver', 'crm'],
  vendas: ['visao', 'cilindros', 'clientes', 'contratos', 'logistica_solicitar', 'cotacoes', 'catalogo', 'vendas_criar', 'vendas_ver', 'crm'],
  montagem: ['catalogo', 'producao'],
  personalizacao: ['catalogo', 'producao'],
  financeiro: ['visao', 'cilindros', 'clientes', 'contratos', 'cobranca_diarias', 'exportar', 'auditoria', 'vendas_ver', 'confirmar_pagamento'],
};

export function parsePermissoesCustom(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw)); } catch { return null; }
}

// Funções extras (29/12/2026): um funcionário pode acumular funções com autorização da gestão.
export function listaFuncoesExtras(raw) {
  if (!raw) return [];
  let v = raw;
  if (typeof raw === 'string') { try { v = JSON.parse(raw); } catch { return []; } }
  return Array.isArray(v) ? [...new Set(v.map(String).filter((f) => FUNCOES[f] && f !== 'admin' && f !== 'gestao'))] : [];
}

export function permissoesEfetivas(funcao, perfil, permissoesCustom = null, funcoesExtras = null) {
  const isGestao = perfil === 'gestao' || funcao === 'admin' || funcao === 'gestao';
  if (isGestao) return ['*'];
  const base = new Set(PERMISSOES[funcao] || []);
  for (const f of listaFuncoesExtras(funcoesExtras)) for (const p of (PERMISSOES[f] || [])) base.add(p);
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
    : permissoesEfetivas(u.funcao, u.perfil, u.permissoes_json || u.permissoes, u.funcoes_extra);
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
    `SELECT u.id, u.nome, u.email, u.perfil, u.funcao, u.permissoes_json, u.funcoes_extra FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
     WHERE s.token = ? AND s.expira > datetime('now') AND u.ativo = 1`).bind(token).first();
  if (!u) return null;
  const p = PERFIS[u.perfil] || PERFIS.operacao;
  const gestao = p.gestao || u.funcao === 'admin' || u.funcao === 'gestao';
  const funcoes = [u.funcao, ...listaFuncoesExtras(u.funcoes_extra)];
  const permissoes_efetivas = permissoesEfetivas(u.funcao, u.perfil, u.permissoes_json, u.funcoes_extra);
  return { ...u, perfil_nome: p.nome, gestao, funcoes, permissoes_efetivas, token };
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

// Lista de funções do usuário (principal + extras). Use no lugar de comparar só u.funcao.
export function funcoesDo(u) {
  if (!u) return [];
  if (Array.isArray(u.funcoes) && u.funcoes.length) return u.funcoes;
  return [u.funcao, ...listaFuncoesExtras(u.funcoes_extra)].filter(Boolean);
}
export function temFuncao(u, ...nomes) {
  const fs = funcoesDo(u);
  return nomes.some((n) => fs.includes(n));
}
