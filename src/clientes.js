// Clientes do gás: cadastro próprio (sem Olist).
import { Erro, limpo } from './util.js';
import { exigir, stmtAuditoria } from './acesso.js';
import { agoraBR, hojeBR, docLimpo, docValido, telefoneWhats, contaSaida } from './regras.js';

const TIPOS = ['consumidor', 'decoradora', 'revenda', 'empresa'];

export async function listar(env, u, q) {
  exigir(u, 'ver');
  const busca = String(q.get('q') || '').trim();
  const vals = [];
  let where = '';
  if (busca) {
    const d = docLimpo(busca);
    where = `WHERE (c.nome LIKE ? ${d.length >= 3 ? 'OR replace(replace(replace(replace(COALESCE(c.documento,\'\'),\'.\',\'\'),\'-\',\'\'),\'/\',\'\'),\' \',\'\') LIKE ? OR replace(replace(replace(replace(COALESCE(c.telefone,\'\'),\'(\',\'\'),\')\',\'\'),\'-\',\'\'),\' \',\'\') LIKE ?' : ''})`;
    vals.push(`%${busca}%`);
    if (d.length >= 3) vals.push(`%${d}%`, `%${d}%`);
  }
  const r = await env.DB.prepare(`SELECT c.id, c.nome, c.documento, c.telefone, c.tipo, c.bairro, c.cidade, COALESCE(c.bloqueado, 0) bloqueado,
      (SELECT count(*) FROM frota f WHERE f.cliente_id = c.id AND f.onde = 'cliente') na_rua,
      (SELECT count(*) FROM saidas s WHERE s.cliente_id = c.id) saidas
    FROM clientes c ${where} ORDER BY na_rua DESC, c.nome LIMIT 300`).bind(...vals).all();
  return r.results;
}

export async function detalhe(env, u, id) {
  exigir(u, 'ver');
  const [cl, sds, its, rens, lans, cils] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM clientes WHERE id = ?').bind(id),
    env.DB.prepare('SELECT * FROM saidas WHERE cliente_id = ? ORDER BY id DESC LIMIT 50').bind(id),
    env.DB.prepare('SELECT i.*, f.codigo FROM saida_itens i LEFT JOIN frota f ON f.id = i.cilindro_id WHERE i.saida_id IN (SELECT id FROM saidas WHERE cliente_id = ?)').bind(id),
    env.DB.prepare('SELECT * FROM renovacoes WHERE saida_id IN (SELECT id FROM saidas WHERE cliente_id = ?)').bind(id),
    env.DB.prepare('SELECT * FROM lancamentos WHERE saida_id IN (SELECT id FROM saidas WHERE cliente_id = ?)').bind(id),
    env.DB.prepare(`SELECT f.codigo, f.tipo, f.onde, f.dono, f.saida_id FROM frota f WHERE f.cliente_id = ? OR f.dono_cliente_id = ? ORDER BY f.codigo`).bind(id, id),
  ]);
  const cliente = cl.results[0];
  if (!cliente) throw new Erro(404, 'Cliente não encontrado.');
  const hoje = hojeBR();
  const saidas = sds.results.map((s) => {
    const itens = its.results.filter((i) => i.saida_id === s.id);
    const conta = contaSaida(s, itens, rens.results.filter((r) => r.saida_id === s.id), lans.results.filter((l) => l.saida_id === s.id), hoje);
    return { id: s.id, status: s.status, modo: s.modo, data_prevista: s.data_prevista, entregue_em: s.entregue_em, itens: itens.length, codigos: itens.map((i) => i.codigo).filter(Boolean), conta: { limite: conta.limite, saldo: conta.saldo, situacao: conta.situacao, naRua: conta.naRua } };
  });
  const saldo = saidas.reduce((s, x) => s + (['cancelada'].includes(x.status) ? 0 : x.conta.saldo), 0);
  return { cliente, saidas, cilindros: cils.results, saldo: Math.round(saldo * 100) / 100 };
}

export async function salvar(env, u, id, b) {
  exigir(u, 'clientes_editar');
  const nome = limpo(b.nome, 120);
  if (!nome) throw new Erro(400, 'Diga o nome do cliente.');
  const doc = docLimpo(b.documento);
  if (doc && !docValido(doc)) throw new Erro(400, 'CPF ou CNPJ inválido. Confira os números.');
  const tel = limpo(b.telefone, 30);
  if (tel && !telefoneWhats(tel)) throw new Erro(400, 'Telefone inválido. Use DDD + número (ex.: 41 99999-8888).');
  const tipo = TIPOS.includes(b.tipo) ? b.tipo : 'consumidor';
  if (doc) {
    const ja = await env.DB.prepare(`SELECT id, nome FROM clientes WHERE replace(replace(replace(COALESCE(documento,''),'.',''),'-',''),'/','') = ? AND id != ?`).bind(doc, id || 0).first();
    if (ja) throw new Erro(409, `Este CPF/CNPJ já é do cliente ${ja.nome}.`, { cliente_id: ja.id });
  }
  const campos = [nome, doc || null, tel, tipo, limpo(b.endereco, 200), limpo(b.bairro, 80), limpo(b.cidade, 80), limpo(b.email, 120), limpo(b.obs, 500), agoraBR()];
  if (id) {
    const atual = await env.DB.prepare('SELECT id FROM clientes WHERE id = ?').bind(id).first();
    if (!atual) throw new Erro(404, 'Cliente não encontrado.');
    await env.DB.batch([
      env.DB.prepare('UPDATE clientes SET nome=?, documento=?, telefone=?, tipo=?, endereco=?, bairro=?, cidade=?, email=?, obs=?, atualizado_em=? WHERE id=?').bind(...campos, id),
      stmtAuditoria(env, u.id, 'cliente_alterado', `cliente ${id}`, nome),
    ]);
    return { id: Number(id) };
  }
  const r = await env.DB.prepare('INSERT INTO clientes (nome, documento, telefone, tipo, endereco, bairro, cidade, email, obs, atualizado_em, tabela) VALUES (?,?,?,?,?,?,?,?,?,?, ?)')
    .bind(...campos, ['decoradora', 'revenda'].includes(tipo) ? 'especial' : 'final').run();
  await env.DB.prepare('INSERT INTO auditoria (usuario_id, acao, alvo, detalhe, em) VALUES (?,?,?,?,?)').bind(u.id, 'cliente_criado', `cliente ${r.meta.last_row_id}`, nome, agoraBR()).run();
  return { id: r.meta.last_row_id };
}

// Bloquear: cliente inadimplente só leva cilindro com liberação da gestão.
export async function bloquear(env, u, id, b) {
  exigir(u, 'ajustes');
  const v = b.bloqueado ? 1 : 0;
  const r = await env.DB.prepare('UPDATE clientes SET bloqueado = ?, atualizado_em = ? WHERE id = ?').bind(v, agoraBR(), id).run();
  if (r.meta.changes !== 1) throw new Erro(404, 'Cliente não encontrado.');
  await env.DB.prepare('INSERT INTO auditoria (usuario_id, acao, alvo, detalhe, em) VALUES (?,?,?,?,?)').bind(u.id, v ? 'cliente_bloqueado' : 'cliente_liberado', `cliente ${id}`, limpo(b.motivo), agoraBR()).run();
  return { id: Number(id), bloqueado: v };
}

