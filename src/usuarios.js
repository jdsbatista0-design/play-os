// Gestão de funcionários, perfis operacionais e permissões granulares com trilha antifraude.
import { Erro } from './util.js';
import {
  FUNCOES, PERMISSOES, PERMISSOES_SO_GESTAO, CATALOGO_PERMISSOES,
  hashSenha, tokenAleatorio, registrar, permissoesEfetivas, parsePermissoesCustom, listaFuncoesExtras,
} from './acesso.js';

function sanitizarPermissoesEntrada(funcao, raw) {
  if (raw == null || raw === '') return null;
  const f = FUNCOES[funcao];
  if (f?.perfil === 'gestao') return null; // Gestão tem acesso total
  const arr = Array.isArray(raw) ? raw : parsePermissoesCustom(raw);
  if (!arr) return null;
  const permitidasValidas = new Set(CATALOGO_PERMISSOES.map((c) => c.chave));
  if (Array.isArray(arr)) {
    const limpas = [...new Set(arr.map((x) => String(x || '').trim()).filter((x) => permitidasValidas.has(x) && !PERMISSOES_SO_GESTAO.has(x)))];
    return JSON.stringify(limpas);
  }
  const obj = {
    permitir: Array.isArray(arr.permitir) ? arr.permitir.filter((x) => permitidasValidas.has(x) && !PERMISSOES_SO_GESTAO.has(x)) : [],
    negar: Array.isArray(arr.negar) ? arr.negar.filter((x) => permitidasValidas.has(x)) : [],
  };
  return JSON.stringify(obj);
}

export function metadadosPermissoes() {
  return {
    funcoes: FUNCOES,
    permissoes_padrao: PERMISSOES,
    catalogo_permissoes: CATALOGO_PERMISSOES,
    permissoes_so_gestao: [...PERMISSOES_SO_GESTAO],
  };
}

export async function listarUsuarios(env) {
  const rows = (await env.DB.prepare(`
    SELECT id, nome,
      CASE WHEN email LIKE '%@convite.pendente' THEN '' ELSE email END email,
      CASE WHEN email LIKE '%@convite.pendente' THEN 1 ELSE 0 END pendente,
      perfil, funcao, ativo, permissoes_json, funcoes_extra, criado_em,
      CASE WHEN convite IS NOT NULL AND convite_expira > datetime('now') THEN convite END convite
    FROM usuarios
    ORDER BY ativo DESC, nome
  `).all()).results;
  return rows.map((r) => ({
    ...r,
    pendente: Boolean(r.pendente),
    funcao_nome: FUNCOES[r.funcao]?.nome || r.funcao,
    permissoes_custom: parsePermissoesCustom(r.permissoes_json),
    funcoes_extra: listaFuncoesExtras(r.funcoes_extra),
    permissoes_efetivas: permissoesEfetivas(r.funcao, r.perfil, r.permissoes_json, r.funcoes_extra),
  }));
}

export async function salvarUsuario(env, u, id, b) {
  if (!u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', id ? `usuario #${id}` : 'usuario_novo', 'Tentativa de criar/editar funcionário sem permissão de gestão');
    throw new Erro(403, 'Somente a gestão pode cadastrar ou alterar funcionários.');
  }
  const nome = String(b.nome || '').trim();
  let email = String(b.email || '').trim().toLowerCase();
  if (!nome) throw new Erro(400, 'Preencha o nome do funcionário.');
  if (!id && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Erro(400, 'Preencha um e-mail válido.');
  if (!FUNCOES[b.funcao]) throw new Erro(400, 'Escolha uma função válida.');
  const perfil = FUNCOES[b.funcao].perfil;
  const ativo = b.ativo === false || b.ativo === 0 || b.ativo === '0' ? 0 : 1;
  if (id && Number(id) === Number(u.id) && (perfil !== 'gestao' || !ativo)) {
    throw new Erro(400, 'Você não pode remover ou desativar o próprio acesso de gestão.');
  }
  if (!id && String(b.senha || '').length < 6) {
    throw new Erro(400, 'A senha inicial precisa ter 6 caracteres ou mais.');
  }

  // Checa se tentou injetar permissão exclusiva de gestão em usuário operacional
  if (perfil !== 'gestao' && b.permissoes) {
    const listaTentada = Array.isArray(b.permissoes) ? b.permissoes : (Array.isArray(b.permissoes?.permitir) ? b.permissoes.permitir : []);
    const proibida = listaTentada.find((p) => PERMISSOES_SO_GESTAO.has(p));
    if (proibida) {
      throw new Erro(400, `A permissão "${proibida}" é exclusiva de Gestão/Sócio e não pode ser liberada para perfil operacional.`);
    }
  }

  const permsJson = b.permissoes !== undefined ? sanitizarPermissoesEntrada(b.funcao, b.permissoes) : undefined;
  const motivo = String(b.motivo || '').trim() || null;

  try {
    if (id) {
      const ant = await env.DB.prepare(`SELECT id, nome, email, perfil, funcao, ativo, permissoes_json FROM usuarios WHERE id = ?`).bind(id).first();
      if (!ant) throw new Erro(404, 'Funcionário não encontrado.');
      const antPendente = /@convite\.pendente$/i.test(String(ant.email || ''));
      if (!email && antPendente) email = ant.email;
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Erro(400, 'Preencha um e-mail válido.');
      const novoPerms = permsJson !== undefined ? permsJson : (ant.funcao !== b.funcao ? null : ant.permissoes_json);

      await env.DB.prepare(`UPDATE usuarios SET nome=?, email=?, perfil=?, funcao=?, ativo=?, permissoes_json=? WHERE id=?`)
        .bind(nome, email, perfil, b.funcao, ativo, novoPerms, id).run();

      const mudouSenha = Boolean(b.senha);
      if (mudouSenha) {
        if (String(b.senha).length < 6) throw new Erro(400, 'A senha precisa ter 6 caracteres ou mais.');
        const h = await hashSenha(String(b.senha));
        await env.DB.prepare(`UPDATE usuarios SET senha_hash=?, sal=? WHERE id=?`).bind(h.hash, h.sal, id).run();
      }
      // Antifraude: desativar, trocar senha ou alterar função/permissões derruba sessões ativas imediatamente
      const mudouAcesso = !ativo || mudouSenha || ant.funcao !== b.funcao || (ant.permissoes_json || null) !== (novoPerms || null);
      if (mudouAcesso && Number(id) !== Number(u.id)) {
        await env.DB.prepare(`DELETE FROM sessoes WHERE usuario_id = ?`).bind(id).run();
      }
      const acaoAudit = !ativo && ant.ativo ? 'usuario_desativado' : ((ant.permissoes_json || null) !== (novoPerms || null) || ant.funcao !== b.funcao ? 'usuario_permissoes_alteradas' : 'usuario_alterado');
      await registrar(env, u.id, acaoAudit, email, `${nome} (${FUNCOES[b.funcao].nome})`, {
        antes: { nome: ant.nome, email: ant.email, funcao: ant.funcao, ativo: ant.ativo, permissoes: parsePermissoesCustom(ant.permissoes_json) },
        depois: { nome, email, funcao: b.funcao, ativo, permissoes: parsePermissoesCustom(novoPerms) },
        motivo,
      });
      return {
        id: Number(id),
        nome,
        email,
        perfil,
        funcao: b.funcao,
        ativo,
        permissoes_efetivas: permissoesEfetivas(b.funcao, perfil, novoPerms),
      };
    }

    const h = await hashSenha(String(b.senha));
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo, permissoes_json) VALUES (?,?,?,?,?,?,?,?)`)
      .bind(nome, email, h.hash, h.sal, perfil, b.funcao, ativo, permsJson ?? null).run();
    await registrar(env, u.id, 'usuario_criado', email, `${nome} (${FUNCOES[b.funcao].nome})`, {
      depois: { nome, email, funcao: b.funcao, ativo, permissoes: parsePermissoesCustom(permsJson) },
      motivo,
    });
    return {
      id: r.meta.last_row_id,
      nome,
      email,
      perfil,
      funcao: b.funcao,
      ativo,
      permissoes_efetivas: permissoesEfetivas(b.funcao, perfil, permsJson ?? null),
    };
  } catch (e) {
    if (/UNIQUE/.test(String(e.message))) throw new Erro(400, 'Já existe um funcionário cadastrado com esse e-mail.');
    throw e;
  }
}

export async function alternarStatusUsuario(env, u, id, b) {
  if (!u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `usuario #${id}`, 'Tentativa de bloquear/ativar funcionário sem permissão de gestão');
    throw new Erro(403, 'Somente a gestão pode bloquear ou reativar funcionários.');
  }
  if (Number(id) === Number(u.id)) throw new Erro(400, 'Você não pode desativar o próprio acesso.');
  const ant = await env.DB.prepare(`SELECT id, nome, email, funcao, ativo FROM usuarios WHERE id = ?`).bind(id).first();
  if (!ant) throw new Erro(404, 'Funcionário não encontrado.');
  const novoAtivo = b?.ativo !== undefined ? (b.ativo ? 1 : 0) : (ant.ativo ? 0 : 1);
  const motivo = String(b?.motivo || '').trim();
  if (!novoAtivo && motivo.length < 4) throw new Erro(400, 'Informe o motivo para bloquear/desativar o funcionário (mínimo 4 caracteres).');

  await env.DB.prepare(`UPDATE usuarios SET ativo = ? WHERE id = ?`).bind(novoAtivo, id).run();
  if (!novoAtivo) {
    await env.DB.prepare(`DELETE FROM sessoes WHERE usuario_id = ?`).bind(id).run();
  }
  await registrar(env, u.id, novoAtivo ? 'usuario_reativado' : 'usuario_desativado', ant.email || `usuario #${id}`, `${ant.nome} (${novoAtivo ? 'Reativado' : 'Bloqueado e sessões derrubadas'})`, {
    antes: { ativo: ant.ativo },
    depois: { ativo: novoAtivo },
    motivo: motivo || 'Reativado pela gestão',
  });
  return { ok: true, id: Number(id), ativo: novoAtivo };
}

export async function convidarUsuario(env, u, id, b) {
  if (!u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', 'usuario_convite', 'Tentativa de gerar convite sem permissão de gestão');
    throw new Erro(403, 'Somente a gestão pode convidar funcionários.');
  }
  const token = tokenAleatorio(16);
  if (id) {
    const r = await env.DB.prepare(`UPDATE usuarios SET convite = ?, convite_expira = datetime('now', '+14 days') WHERE id = ?`).bind(token, id).run();
    if (r.meta.changes !== 1) throw new Erro(404, 'Usuário não encontrado.');
    await registrar(env, u.id, 'convite_reenviado', `usuario ${id}`, null);
    return { id: Number(id), convite: token };
  }
  const nome = String(b.nome || '').trim();
  if (!nome) throw new Erro(400, 'Informe o nome da pessoa.');
  if (!FUNCOES[b.funcao]) throw new Erro(400, 'Escolha a função.');
  const permsJson = b.permissoes !== undefined ? sanitizarPermissoesEntrada(b.funcao, b.permissoes) : null;
  const h = await hashSenha(tokenAleatorio(24));
  const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, permissoes_json, convite, convite_expira) VALUES (?,?,?,?,?,?,?,?, datetime('now', '+14 days'))`)
    .bind(nome, `${token}@convite.pendente`, h.hash, h.sal, FUNCOES[b.funcao].perfil, b.funcao, permsJson, token).run();
  await registrar(env, u.id, 'convite_criado', nome, b.funcao, { depois: { nome, funcao: b.funcao, permissoes: parsePermissoesCustom(permsJson) } });
  return { id: r.meta.last_row_id, convite: token };
}

// Acúmulo de funções (29/12/2026): só a gestão autoriza; fica registrado na auditoria com antes/depois.
export async function salvarFuncoesExtras(env, u, id, b = {}) {
  if (!u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `usuario #${id}`, 'Tentativa de alterar funções acumuladas sem ser gestão');
    throw new Erro(403, 'Somente a gestão autoriza acumular funções.');
  }
  const ant = await env.DB.prepare(`SELECT id, nome, funcao, funcoes_extra FROM usuarios WHERE id = ?`).bind(id).first();
  if (!ant) throw new Erro(404, 'Funcionário não encontrado.');
  const pedidas = Array.isArray(b.funcoes) ? b.funcoes.map(String) : [];
  const invalidas = pedidas.filter((f) => !FUNCOES[f] || f === 'admin' || f === 'gestao');
  if (invalidas.length) throw new Erro(400, `Função inválida para acumular: ${invalidas.join(', ')}.`);
  const novas = listaFuncoesExtras(pedidas).filter((f) => f !== ant.funcao);
  const json = novas.length ? JSON.stringify(novas) : null;
  await env.DB.prepare(`UPDATE usuarios SET funcoes_extra = ? WHERE id = ?`).bind(json, id).run();
  await env.DB.prepare(`DELETE FROM sessoes WHERE usuario_id = ?`).bind(id).run(); // novo acesso vale no próximo login
  await registrar(env, u.id, 'usuario_funcoes_extra', `usuario #${id}`, `${ant.nome}: ${novas.map((f) => FUNCOES[f].nome).join(', ') || 'nenhuma função extra'}`, {
    antes: { funcoes_extra: listaFuncoesExtras(ant.funcoes_extra) }, depois: { funcoes_extra: novas }, motivo: String(b.motivo || '').trim() || null,
  });
  return { ok: true, funcoes_extra: novas };
}
