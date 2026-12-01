// Cotação = a decoração inteira do cliente: vários arranjos, um total, proposta pública (/p/:token)
// e ficha técnica pública de montagem sem preço (/d/:token). Totalmente sem N+1.

import { Erro, params } from './util.js';
import { registrar, tokenAleatorio } from './acesso.js';
import { num, round2, resumoMargem } from './regras.js';
import * as Fic from './fichas.js';

const reais = (v) => 'R$ ' + num(v).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dataBR = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
const qtdBR = (q) => Number(q).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const escHtml = (t) => String(t ?? '').replace(/[&<>"']/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[x]));

async function pegar(env, id) {
  const c = await env.DB.prepare(`SELECT * FROM cotacoes WHERE id = ? AND ativo = 1`).bind(id).first();
  if (!c) throw new Erro(404, 'Cotação não encontrada.');
  return c;
}
export async function editavel(env, cotacaoId) {
  const c = await pegar(env, cotacaoId);
  if (c.status !== 'aberta') throw new Erro(409, c.status === 'lancada' ? 'Esta cotação já virou pedido no Olist. Duplique para mudar.' : 'Esta cotação foi cancelada.');
  return c;
}

// Arranjos de UMA cotação em lote (sem N+1).
async function arranjos(env, cotacaoId, p) {
  const fs = (await env.DB.prepare(`SELECT * FROM fichas WHERE cotacao_id = ? AND ativo = 1 ORDER BY id`).bind(cotacaoId).all()).results;
  const calcs = await Fic.calcularEmLote(env, fs, p);
  return fs.map((f) => {
    const calc = calcs.get(f.id);
    return {
      ...f,
      preco_calculado: calc.preco,
      custo_base: calc.custoBase,
      valor: f.valor_final != null ? num(f.valor_final) : calc.preco,
      linhas: calc.linhas,
    };
  });
}

const totais = (c, arr) => {
  const subtotal = round2(arr.reduce((s, a) => s + a.valor, 0));
  const precoCalculado = round2(arr.reduce((s, a) => s + a.preco_calculado, 0));
  const custoBase = round2(arr.reduce((s, a) => s + (a.custo_base || 0), 0));
  const desconto = round2(num(c.desconto));
  const total = round2(Math.max(0, subtotal - desconto));
  const margem = resumoMargem(custoBase, precoCalculado, total);
  return { subtotal, preco_calculado: precoCalculado, desconto, total, margem };
};

// ZERO N+1: carrega todas as cotações + todas as fichas + todos os itens em 2 idas ao D1!
export async function listar(env, u, q) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const where = ['c.ativo = 1'], bind = [];
  if (q.get('status')) { where.push('c.status = ?'); bind.push(q.get('status')); }
  if (q.get('minhas')) { where.push('c.criado_por = ?'); bind.push(u.id); }
  if (q.get('q')) { where.push('(c.nome LIKE ? OR c.pedido_olist LIKE ?)'); bind.push(`%${q.get('q')}%`, `%${q.get('q')}%`); }
  const [csRes, p] = await Promise.all([
    env.DB.prepare(`SELECT c.*, us.nome vendedora FROM cotacoes c LEFT JOIN usuarios us ON us.id = c.criado_por
      WHERE ${where.join(' AND ')} ORDER BY c.atualizado_em DESC LIMIT 200`).bind(...bind).all(),
    params(env),
  ]);
  const cs = csRes.results;
  if (!cs.length) return [];

  const cotIds = cs.map((c) => c.id);
  const fichasOps = [];
  for (let i = 0; i < cotIds.length; i += 80) {
    const ch = cotIds.slice(i, i + 80);
    fichasOps.push(env.DB.prepare(`SELECT id, cotacao_id, nome, minutos, entrega_id, valor_final, foto, foto_ref FROM fichas WHERE ativo = 1 AND cotacao_id IN (${ch.map(() => '?').join(',')}) ORDER BY id`).bind(...ch));
  }
  const fichasRes = await env.DB.batch(fichasOps);
  const todasFichas = fichasRes.flatMap((r) => r.results);
  const calcs = await Fic.calcularEmLote(env, todasFichas, p);

  const porCot = new Map();
  for (const f of todasFichas) {
    const calc = calcs.get(f.id);
    let arr = porCot.get(f.cotacao_id);
    if (!arr) { arr = []; porCot.set(f.cotacao_id, arr); }
    arr.push({
      ...f,
      preco_calculado: calc.preco,
      custo_base: calc.custoBase,
      valor: f.valor_final != null ? num(f.valor_final) : calc.preco,
    });
  }

  return cs.map((c) => {
    const arr = porCot.get(c.id) || [];
    const foto = arr.find((a) => a.foto_ref || a.foto);
    return {
      ...c,
      link: undefined,
      arranjos: arr.length,
      foto: foto ? (foto.foto_ref || foto.foto) : null,
      ...totais(c, arr),
    };
  });
}

export async function criar(env, u, b) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const nome = String(b.nome || '').trim() || 'Novo orçamento';
  const r = await env.DB.prepare(`
    INSERT INTO cotacoes (nome, data_evento, observacoes, cliente_id, cliente_nome, cliente_telefone, tem_locacao, itens_locacao, data_devolucao, link, proposta_token, criado_por)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    nome, b.data_evento || null, String(b.observacoes || '').trim() || null,
    b.cliente_id || null, String(b.cliente_nome || '').trim() || null, String(b.cliente_telefone || '').trim() || null,
    b.tem_locacao ? 1 : 0, String(b.itens_locacao || '').trim() || null, b.data_devolucao || null,
    tokenAleatorio(16), tokenAleatorio(16), u.id
  ).run();
  await registrar(env, u.id, 'cotacao_criada', `cotação ${r.meta.last_row_id}`, nome);
  return { id: r.meta.last_row_id };
}

// Adiciona uma peça do catálogo direto num orçamento aberto (ou cria o orçamento automaticamente se cotacao_id não for enviado).
export async function adicionarDoCatalogo(env, u, b) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const ideia = await env.DB.prepare(`SELECT * FROM ideias WHERE id = ? AND ativo = 1`).bind(b.ideia_id).first();
  if (!ideia) throw new Erro(404, 'Peça não encontrada no catálogo.');

  let cotacaoId = b.cotacao_id ? Number(b.cotacao_id) : null;
  if (cotacaoId) {
    await editavel(env, cotacaoId);
  } else {
    const temLoc = /loca[cç][aã]o|estrutura|painel|arco|portal|pegue|biruta|torre|cubo|urso/i.test(`${ideia.nome} ${ideia.descricao || ''}`);
    const nova = await criar(env, u, {
      nome: String(b.cotacao_nome || '').trim() || ideia.nome,
      cliente_nome: b.cliente_nome || null,
      cliente_telefone: b.cliente_telefone || null,
      data_evento: b.data_evento || null,
      tem_locacao: temLoc,
      itens_locacao: temLoc ? ideia.nome : null,
    });
    cotacaoId = nova.id;
  }

  const tipo = /pegue\s*e?\s*monte/i.test(ideia.nome) ? 'pegue_monte'
    : /arco|portal/i.test(ideia.nome) ? 'arco'
    : /coluna|torre|biruta/i.test(ideia.nome) ? 'coluna'
    : /buqu/i.test(ideia.nome) ? 'buque'
    : /painel|cen[aá]rio/i.test(ideia.nome) ? 'painel' : 'arranjo';

  const r = await env.DB.prepare(`
    INSERT INTO fichas (nome, natureza, tipo, descricao, minutos, valor_final, ideia_id, foto, cotacao_id, criado_por)
    VALUES (?, 'orcamento', ?, ?, 0, ?, ?, ?, ?, ?)
  `).bind(ideia.nome, tipo, ideia.descricao || null, ideia.preco != null ? num(ideia.preco) : null, ideia.id, ideia.foto || null, cotacaoId, u.id).run();

  const temLocPeca = ['pegue_monte', 'arco', 'coluna', 'painel'].includes(tipo) || /loca[cç][aã]o|estrutura|painel|arco|biruta|torre|pegue/i.test(`${ideia.nome} ${ideia.descricao || ''}`);
  if (temLocPeca) {
    await env.DB.prepare(`UPDATE cotacoes SET tem_locacao = 1, itens_locacao = CASE WHEN COALESCE(itens_locacao,'') = '' THEN ? ELSE itens_locacao END, atualizado_em = datetime('now') WHERE id = ?`)
      .bind(ideia.nome, cotacaoId).run();
  } else {
    await env.DB.prepare(`UPDATE cotacoes SET atualizado_em = datetime('now') WHERE id = ?`).bind(cotacaoId).run();
  }
  return { cotacao_id: cotacaoId, ficha_id: r.meta.last_row_id };
}

// Adiciona item rápido calculado (ex.: Arco por metro, Balões c/ Hélio, Locação) em 1 toque.
export async function adicionarItemRapido(env, u, cotacaoId, b) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  await editavel(env, cotacaoId);
  const nome = String(b.nome || '').trim();
  if (!nome) throw new Erro(400, 'Informe o nome da peça.');
  const valor = round2(num(b.valor_final));
  if (!(valor > 0)) throw new Erro(400, 'Informe um valor maior que zero.');
  const tiposValidos = ['arranjo', 'arco', 'coluna', 'buque', 'pegue_monte', 'painel', 'outro'];
  const tipo = tiposValidos.includes(b.tipo) ? b.tipo : 'arranjo';
  const r = await env.DB.prepare(`
    INSERT INTO fichas (nome, natureza, tipo, descricao, medidas, minutos, personalizar, valor_final, foto, cotacao_id, criado_por)
    VALUES (?, 'orcamento', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    nome, tipo, String(b.descricao || '').trim() || null, String(b.medidas || '').trim() || null,
    Math.max(0, parseInt(b.minutos || 0, 10)), String(b.personalizar || '').trim() || null,
    valor, b.foto || null, cotacaoId, u.id
  ).run();
  if (b.marca_locacao) {
    const itemLoc = String(b.item_locacao || nome).trim();
    await env.DB.prepare(`
      UPDATE cotacoes SET
        tem_locacao = 1,
        itens_locacao = CASE WHEN COALESCE(itens_locacao,'') = '' THEN ? ELSE itens_locacao || char(10) || ? END,
        atualizado_em = datetime('now')
      WHERE id = ?
    `).bind(itemLoc, itemLoc, cotacaoId).run();
  } else {
    await env.DB.prepare(`UPDATE cotacoes SET atualizado_em = datetime('now') WHERE id = ?`).bind(cotacaoId).run();
  }
  return { cotacao_id: Number(cotacaoId), ficha_id: r.meta.last_row_id };
}

// Edição inline instantânea de uma peça do orçamento (preço, nome ou personalização).
export async function atualizarPecaRapida(env, u, fichaId, b) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const f = await env.DB.prepare(`SELECT id, cotacao_id, nome, personalizar, valor_final FROM fichas WHERE id = ? AND ativo = 1`).bind(fichaId).first();
  if (!f?.cotacao_id) throw new Erro(404, 'Peça não encontrada no orçamento.');
  await editavel(env, f.cotacao_id);
  const nome = b.nome !== undefined ? String(b.nome).trim() || f.nome : f.nome;
  const pers = b.personalizar !== undefined ? (String(b.personalizar).trim() || null) : f.personalizar;
  const val = b.valor_final !== undefined ? (b.valor_final === '' || b.valor_final === null ? null : round2(num(b.valor_final))) : f.valor_final;
  if (val !== null && !(val > 0)) throw new Erro(400, 'O valor precisa ser maior que zero.');
  await env.DB.batch([
    env.DB.prepare(`UPDATE fichas SET nome = ?, personalizar = ?, valor_final = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(nome, pers, val, fichaId),
    env.DB.prepare(`UPDATE cotacoes SET atualizado_em = datetime('now') WHERE id = ?`).bind(f.cotacao_id),
  ]);
  return { ok: true, cotacao_id: f.cotacao_id };
}

// Aprovação manual pela vendedora (quando o cliente fecha direto no WhatsApp ou balcão).
export async function aprovarManual(env, u, id, b = {}) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const c = await pegar(env, id);
  if (b.desfazer) {
    await env.DB.prepare(`UPDATE cotacoes SET aprovado_em = NULL, aprovado_nome = NULL, atualizado_em = datetime('now') WHERE id = ?`).bind(id).run();
    return { ok: true, aprovado: false };
  }
  const quem = String(b.nome || c.cliente_nome || `Confirmado por ${u.nome}`).trim();
  await env.DB.prepare(`UPDATE cotacoes SET aprovado_em = datetime('now'), aprovado_nome = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(quem, id).run();
  await registrar(env, u.id, 'cotacao_aprovada_manual', `cotação ${id}`, quem);
  return { ok: true, aprovado: true };
}

export async function salvar(env, u, id, b) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  await editavel(env, id);
  const nome = String(b.nome || '').trim();
  if (!nome) throw new Erro(400, 'Dê um nome ao orçamento (ex.: Aniversário da Laura).');
  const desconto = b.desconto === '' || b.desconto == null ? 0 : round2(num(b.desconto));
  if (desconto < 0) throw new Erro(400, 'O desconto não pode ser negativo.');
  const p = await params(env);
  const sub = totais({ desconto: 0 }, await arranjos(env, id, p)).subtotal;
  if (desconto > sub) throw new Erro(400, 'O desconto é maior que o valor da decoração.');
  await env.DB.prepare(`
    UPDATE cotacoes SET
      nome = ?, data_evento = ?, observacoes = ?, desconto = ?,
      cliente_id = COALESCE(?, cliente_id),
      cliente_nome = ?, cliente_telefone = ?,
      tem_locacao = ?, itens_locacao = ?, data_devolucao = ?,
      proposta_validade = COALESCE(?, proposta_validade),
      atualizado_em = datetime('now')
    WHERE id = ?
  `).bind(
    nome, b.data_evento || null, String(b.observacoes || '').trim() || null, desconto,
    b.cliente_id !== undefined ? (b.cliente_id || null) : null,
    b.cliente_nome !== undefined ? (String(b.cliente_nome || '').trim() || null) : null,
    b.cliente_telefone !== undefined ? (String(b.cliente_telefone || '').trim() || null) : null,
    b.tem_locacao ? 1 : 0,
    b.itens_locacao !== undefined ? (String(b.itens_locacao || '').trim() || null) : null,
    b.data_devolucao || null,
    b.proposta_validade !== undefined ? (b.proposta_validade || null) : null,
    id
  ).run();
  return { id: Number(id) };
}

export async function detalhe(env, u, id) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const [c, p, ctrs] = await Promise.all([
    pegar(env, id),
    params(env),
    env.DB.prepare(`SELECT id, codigo, tipo, status, data_retirada, data_devolucao, assinado_em, token FROM contratos WHERE cotacao_id = ? ORDER BY id DESC`).bind(id).all(),
  ]);
  if (!c.proposta_token) {
    const pt = tokenAleatorio(16);
    await env.DB.prepare(`UPDATE cotacoes SET proposta_token = ? WHERE id = ?`).bind(pt, c.id).run();
    c.proposta_token = pt;
  }
  const arr = await arranjos(env, id, p);
  return {
    cotacao: c,
    arranjos: arr.map(({ linhas, ...a }) => ({
      ...a,
      itens: linhas.length,
      linhas: linhas.map((l) => ({ material_id: l.material_id, nome: l.nome, categoria: l.categoria, unidade: l.unidade, quantidade: l.quantidade, cor: l.cor })),
    })),
    contratos: ctrs.results,
    ...totais(c, arr),
  };
}

// Usa um Modelo Oficial do Catálogo (com ficha técnica completa de materiais) num orçamento existente ou criando um novo.
export async function usarModelo(env, u, b) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const mod = await env.DB.prepare(`SELECT * FROM fichas WHERE id = ? AND natureza = 'modelo' AND ativo = 1`).bind(b.modelo_id).first();
  if (!mod) throw new Erro(404, 'Modelo não encontrado no Catálogo Oficial.');
  const qtdItens = await env.DB.prepare(`SELECT count(*) n FROM ficha_itens WHERE ficha_id = ?`).bind(mod.id).first('n');
  if (!(qtdItens > 0)) throw new Erro(400, 'Este modelo não tem ficha técnica com materiais.');

  let cotacaoId = b.cotacao_id ? Number(b.cotacao_id) : null;
  if (cotacaoId) {
    await editavel(env, cotacaoId);
  } else {
    const nova = await criar(env, u, {
      nome: String(b.cotacao_nome || '').trim() || mod.nome,
      cliente_nome: b.cliente_nome || null,
      cliente_telefone: b.cliente_telefone || null,
      data_evento: b.data_evento || null,
    });
    cotacaoId = nova.id;
  }
  const copia = await copiarArranjo(env, u, mod.id, cotacaoId, false);
  return { cotacao_id: cotacaoId, ficha_id: copia.id };
}

export async function duplicar(env, u, id) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const c = await pegar(env, id);
  const nova = await criar(env, u, { nome: `${c.nome} (cópia)`, data_evento: null, observacoes: c.observacoes });
  await env.DB.prepare(`UPDATE cotacoes SET desconto = ? WHERE id = ?`).bind(c.desconto, nova.id).run();
  const fs = (await env.DB.prepare(`SELECT id FROM fichas WHERE cotacao_id = ? AND ativo = 1 ORDER BY id`).bind(id).all()).results;
  for (const f of fs) await copiarArranjo(env, u, f.id, nova.id, false);
  return nova;
}

export async function duplicarArranjo(env, u, fichaId) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const f = await env.DB.prepare(`SELECT cotacao_id FROM fichas WHERE id = ? AND ativo = 1`).bind(fichaId).first();
  if (!f?.cotacao_id) throw new Erro(404, 'Arranjo não encontrado.');
  await editavel(env, f.cotacao_id);
  return copiarArranjo(env, u, fichaId, f.cotacao_id, true);
}

export async function usarArranjo(env, u, cotacaoId, fichaId) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  await editavel(env, cotacaoId);
  return copiarArranjo(env, u, fichaId, cotacaoId, false);
}

async function copiarArranjo(env, u, fichaId, cotacaoId, marcarCopia) {
  const f = await env.DB.prepare(`SELECT * FROM fichas WHERE id = ? AND ativo = 1`).bind(fichaId).first();
  if (!f) throw new Erro(404, 'Arranjo não encontrado.');
  const itens = (await env.DB.prepare(`SELECT material_id, quantidade, cor FROM ficha_itens WHERE ficha_id = ? ORDER BY ordem`).bind(fichaId).all()).results;
  const r = await env.DB.prepare(`INSERT INTO fichas (nome, natureza, tipo, descricao, medidas, minutos, entrega_id, personalizar, origem_id, criado_por, ideia_id, foto, foto_ref, cotacao_id, valor_final)
    VALUES (?, 'orcamento', ?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(marcarCopia ? `${f.nome} (cópia)` : f.nome, f.tipo, f.descricao, f.medidas, f.minutos, f.entrega_id, f.personalizar, f.id, u.id, f.ideia_id, f.foto, f.foto_ref || null, cotacaoId, f.natureza === 'orcamento' ? f.valor_final : null).run();
  const novo = r.meta.last_row_id;
  if (itens.length) await env.DB.batch(itens.map((i, n) => env.DB.prepare(`INSERT INTO ficha_itens (ficha_id, material_id, quantidade, cor, ordem) VALUES (?,?,?,?,?)`).bind(novo, i.material_id, i.quantidade, i.cor, n)));
  await env.DB.prepare(`UPDATE cotacoes SET atualizado_em = datetime('now') WHERE id = ?`).bind(cotacaoId).run();
  return { id: novo, cotacao_id: Number(cotacaoId) };
}

export async function cancelar(env, u, id) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  await editavel(env, id);
  await env.DB.prepare(`UPDATE cotacoes SET status = 'cancelada', atualizado_em = datetime('now') WHERE id = ?`).bind(id).run();
  await registrar(env, u.id, 'cotacao_cancelada', `cotação ${id}`, null);
  return { ok: true };
}

export async function excluir(env, u, id) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const c = await pegar(env, id);
  if (c.status === 'lancada') throw new Erro(409, 'Orçamento já lançado não pode ser excluído.');
  const temCtr = await env.DB.prepare(`SELECT count(*) n FROM contratos WHERE cotacao_id = ? AND status NOT IN ('cancelado')`).bind(id).first('n');
  if (temCtr > 0) throw new Erro(409, 'Este orçamento possui contrato vinculado. Cancele o contrato primeiro ou cancele o orçamento.');
  await env.DB.batch([
    env.DB.prepare(`UPDATE fichas SET ativo = 0 WHERE cotacao_id = ?`).bind(id),
    env.DB.prepare(`UPDATE cotacoes SET ativo = 0, atualizado_em = datetime('now') WHERE id = ?`).bind(id),
  ]);
  await registrar(env, u.id, 'cotacao_excluida', `cotação ${id}`, c.nome);
  return { ok: true };
}

export async function textoOlist(env, u, id, origem) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const [c, p] = await Promise.all([pegar(env, id), params(env)]);
  const arr = await arranjos(env, id, p);
  if (!arr.length) throw new Erro(400, 'Coloque pelo menos um arranjo na cotação.');
  const t = totais(c, arr);
  const l = [`PB-COT-${c.id} · DECORAÇÃO — ${c.nome.toUpperCase()}`];
  if (c.data_evento) l.push(`Evento: ${dataBR(c.data_evento)}`);
  arr.forEach((a, n) => {
    l.push('', `ARRANJO ${String(n + 1).padStart(2, '0')} — ${a.nome.toUpperCase()}`);
    for (const x of a.linhas) if (x.categoria !== 'gas') l.push(`- ${qtdBR(x.quantidade)} ${x.unidade === 'un' || x.unidade === 'uni' ? '' : x.unidade + ' '}${x.nome}${x.cor ? ` (${x.cor})` : ''}`.replace(/\s+/g, ' '));
    if (a.medidas) l.push(`- Dimensão: ${a.medidas}`);
    if (a.personalizar) l.push(`- Personalização: ${a.personalizar}`);
    if (a.descricao) l.push(`- Detalhes: ${a.descricao}`);
    l.push(`Valor: ${reais(a.valor)}`);
  });
  l.push('');
  if (t.desconto > 0) l.push(`Subtotal: ${reais(t.subtotal)}`, `Desconto: ${reais(t.desconto)}`);
  l.push(`VALOR TOTAL: ${reais(t.total)}`);
  if (c.observacoes) l.push('', 'OBSERVAÇÕES:', c.observacoes);
  l.push('', `Fotos e ficha para a montagem: ${origem}/d/${c.link}`);
  return { codigo: `PB-COT-${c.id}`, total: t.total, texto: l.join('\n') };
}

// Página pública (sem login) para quem monta (/d/:token): fotos (catálogo + referência), materiais com checklist local, medidas e personalização. Sem preço.
export async function paginaPublica(env, token) {
  const c = await env.DB.prepare(`SELECT * FROM cotacoes WHERE link = ? AND ativo = 1`).bind(token).first();
  if (!c) return null;
  const arr = await arranjos(env, c.id, await params(env));
  const corpo = arr.map((a, n) => {
    const fotos = [];
    if (a.foto_ref) fotos.push(`<figure><img src="${escHtml(a.foto_ref)}" alt="Referência do cliente"><figcaption>Referência enviada</figcaption></figure>`);
    if (a.foto) fotos.push(`<figure><img src="${escHtml(a.foto)}?v=2" alt="Foto catálogo"><figcaption>Catálogo Play Balão</figcaption></figure>`);
    const itensHtml = a.linhas.filter((x) => x.categoria !== 'gas').map((x, idx) =>
      `<li><label><input type="checkbox" data-chk="${a.id}-${idx}"> <span><b>${qtdBR(x.quantidade)} ${x.unidade === 'un' || x.unidade === 'uni' ? '' : escHtml(x.unidade)}</b> ${escHtml(x.nome)}${x.cor ? ` <i>(${escHtml(x.cor)})</i>` : ''}</span></label></li>`
    ).join('');
    return `<section>
      <div class="sec-top"><h2>${String(n + 1).padStart(2, '0')} · ${escHtml(a.nome)}</h2>${a.minutos ? `<span class="tag">${a.minutos} min</span>` : ''}</div>
      ${fotos.length ? `<div class="fotos ${fotos.length > 1 ? 'duas' : ''}">${fotos.join('')}</div>` : ''}
      ${a.personalizar ? `<div class="pers"><b>Personalização:</b> ${escHtml(a.personalizar)}</div>` : ''}
      ${a.medidas ? `<p class="meta"><b>Dimensão:</b> ${escHtml(a.medidas)}</p>` : ''}
      ${a.descricao ? `<p class="meta"><b>Detalhes:</b> ${escHtml(a.descricao)}</p>` : ''}
      <ul class="chklist">${itensHtml}</ul>
    </section>`;
  }).join('');
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(c.nome)} · Montagem · Play Balão</title><link rel="icon" href="/logo.png">
<style>
  *{box-sizing:border-box}body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f2f5f8;color:#122029}
  main{max-width:720px;margin:auto;padding:16px 14px 40px}
  header{display:flex;gap:14px;align-items:center;background:#0E4C64;color:#fff;padding:16px;border-radius:18px;margin-bottom:16px}
  header img{width:54px;height:54px;object-fit:contain;background:#fff;border-radius:12px;padding:4px}
  h1{font-size:20px;margin:0;line-height:1.2}.sub{opacity:.88;font-size:13px;margin-top:4px}
  section{background:#fff;border-radius:18px;padding:16px;margin:14px 0;box-shadow:0 2px 10px rgba(14,76,100,.06)}
  .sec-top{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px}
  h2{font-size:18px;margin:0;color:#0E4C64}.tag{background:#E2F1F7;color:#0E4C64;font-weight:700;font-size:12px;padding:4px 10px;border-radius:999px;white-space:nowrap}
  .fotos{display:grid;gap:10px;margin-bottom:12px}.fotos.duas{grid-template-columns:1fr 1fr}
  figure{margin:0;background:#f7f5f2;border-radius:14px;overflow:hidden}
  figure img{width:100%;max-height:60vh;object-fit:contain;display:block}
  figcaption{font-size:12px;color:#5f6b75;text-align:center;padding:6px}
  .pers{background:#FFF4E5;border-left:4px solid #F58220;border-radius:10px;padding:10px 12px;margin:10px 0;font-size:15px}
  .meta{margin:6px 0;font-size:15px;white-space:pre-line}
  ul.chklist{list-style:none;padding:0;margin:12px 0 0}
  ul.chklist li{border-top:1px solid #edf1f4;padding:10px 0}
  ul.chklist label{display:flex;gap:10px;align-items:flex-start;cursor:pointer;font-size:15px;line-height:1.4}
  ul.chklist input{width:22px;height:22px;accent-color:#0E4C64;flex:none;margin-top:1px}
  ul.chklist input:checked + span{text-decoration:line-through;color:#8a96a0}
</style></head>
<body><main><div style="margin-bottom:10px"><a href="/#/montagem/${c.id}" style="display:inline-flex;align-items:center;gap:6px;text-decoration:none;color:#0E4C64;font-weight:700;font-size:13px;background:#fff;padding:7px 12px;border-radius:10px;border:1px solid #d5e0e8">← Voltar para Montagem no Play OS</a></div><header><img src="/logo.png" alt="Play Balão"><div><h1>${escHtml(c.nome)}</h1><div class="sub">PB-COT-${c.id}${c.data_evento ? ` · Evento ${dataBR(c.data_evento)}` : ''}${c.pedido_olist ? ` · Pedido Olist ${escHtml(c.pedido_olist)}` : ''}</div></div></header>
${corpo || '<section><p>Nenhum arranjo nesta cotação.</p></section>'}${c.observacoes ? `<section><h2>Observações</h2><p class="meta">${escHtml(c.observacoes)}</p></section>` : ''}
</main><script>
  const K='pb_chk_${c.id}';const st=JSON.parse(localStorage.getItem(K)||'{}');
  document.querySelectorAll('[data-chk]').forEach(el=>{
    if(st[el.dataset.chk]) el.checked=true;
    el.onchange=()=>{st[el.dataset.chk]=el.checked;localStorage.setItem(K,JSON.stringify(st));};
  });
</script></body></html>`;
}

// Página pública de PROPOSTA COMERCIAL para o cliente final (/p/:token): fotos, valores e aprovação em 1 toque.
export async function paginaProposta(env, token) {
  const c = await env.DB.prepare(`SELECT * FROM cotacoes WHERE proposta_token = ? AND ativo = 1`).bind(token).first();
  if (!c) return null;
  const arr = await arranjos(env, c.id, await params(env));
  const t = totais(c, arr);
  const cards = arr.map((a, n) => {
    const img = a.foto_ref || (a.foto ? a.foto + '?v=2' : null);
    return `<article class="arr">
      ${img ? `<img src="${escHtml(img)}" alt="${escHtml(a.nome)}">` : ''}
      <div class="arr-body">
        <div class="row"><h2>${String(n + 1).padStart(2, '0')} · ${escHtml(a.nome)}</h2><b class="val">${reais(a.valor)}</b></div>
        ${a.medidas ? `<div class="chip">Dimensão: ${escHtml(a.medidas)}</div>` : ''}
        ${a.personalizar ? `<p class="pers"><b>Personalização:</b> ${escHtml(a.personalizar)}</p>` : ''}
        ${a.descricao ? `<p class="desc">${escHtml(a.descricao)}</p>` : ''}
      </div>
    </article>`;
  }).join('');

  const blocoAprov = c.aprovado_em
    ? `<div class="ok-box"><b>Proposta aprovada!</b><br>Aprovada por ${escHtml(c.aprovado_nome)} em ${escHtml(c.aprovado_em.slice(0, 16).replace('T', ' '))} UTC. Nossa equipe já foi avisada para seguir com seu pedido.</div>`
    : c.status === 'cancelada'
      ? `<div class="warn-box">Esta proposta foi cancelada. Fale com a nossa equipe para um novo orçamento.</div>`
      : `<form id="aprov" class="aprov">
          <h3>Gostou? Aprove sua decoração</h3>
          <p class="sub-dark">Confirme seu nome abaixo para nossa vendedora já preparar o pedido no Olist.</p>
          <label>Seu nome completo<input name="nome" required minlength="3" placeholder="Ex.: Ana Paula Silva"></label>
          <label>Seu WhatsApp (opcional)<input name="telefone" inputmode="tel" placeholder="(41) 99999-9999"></label>
          <button type="submit">Aprovar esta decoração (${reais(t.total)})</button>
          <p id="msg" class="err"></p>
        </form>
        <script>
          document.getElementById('aprov').onsubmit=async(e)=>{e.preventDefault();const f=e.target,bt=f.querySelector('button');bt.disabled=true;
          const r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json','X-PB':'1'},body:JSON.stringify({nome:f.nome.value,telefone:f.telefone.value})});
          const j=await r.json().catch(()=>({}));
          if(r.ok){location.reload();}else{bt.disabled=false;document.getElementById('msg').textContent=j.erro||'Não foi possível aprovar agora.';}};
        </script>`;

  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Orçamento ${escHtml(c.nome)} · Play Balão</title><link rel="icon" href="/logo.png">
<style>
  *{box-sizing:border-box}body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f4f7fa;color:#14212b}
  main{max-width:680px;margin:auto;padding:16px 14px 48px}
  header{background:linear-gradient(135deg,#0E4C64,#156887);color:#fff;border-radius:20px;padding:20px;display:flex;gap:14px;align-items:center;margin-bottom:16px;box-shadow:0 8px 24px rgba(14,76,100,.18)}
  header img{width:64px;height:64px;object-fit:contain;background:#fff;border-radius:14px;padding:6px}
  h1{margin:0;font-size:21px;line-height:1.25}.sub{font-size:13px;opacity:.9;margin-top:4px}
  .arr{background:#fff;border-radius:18px;overflow:hidden;margin-bottom:14px;box-shadow:0 2px 12px rgba(14,76,100,.06)}
  .arr img{width:100%;max-height:420px;object-fit:contain;background:#f7f5f2;display:block}
  .arr-body{padding:16px}.row{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
  h2{margin:0;font-size:17px;color:#0E4C64}.val{font-size:18px;color:#0E4C64;white-space:nowrap}
  .chip{display:inline-block;margin-top:8px;background:#E2F1F7;color:#0E4C64;font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px}
  .pers{background:#FFF4E5;border-radius:10px;padding:8px 10px;margin:10px 0 0;font-size:14px}
  .desc{color:#52616d;font-size:14px;margin:8px 0 0;white-space:pre-line}
  .tot{background:#fff;border-radius:18px;padding:18px;margin:14px 0;box-shadow:0 2px 12px rgba(14,76,100,.06)}
  .tot-line{display:flex;justify-content:space-between;padding:5px 0;font-size:15px}
  .tot-final{border-top:2px solid #edf1f4;margin-top:8px;padding-top:12px;font-size:22px;font-weight:800;color:#0E4C64}
  .aprov{background:#fff;border-radius:18px;padding:18px;box-shadow:0 4px 18px rgba(14,76,100,.08);border:2px solid #F58220}
  .aprov h3{margin:0 0 4px;color:#0E4C64}.sub-dark{margin:0 0 12px;color:#52616d;font-size:14px}
  label{display:block;font-weight:600;font-size:14px;margin-bottom:10px}
  input{display:block;width:100%;margin-top:5px;padding:12px;border:1px solid #cbd5df;border-radius:12px;font-size:16px}
  button{width:100%;padding:15px;border:0;border-radius:14px;background:#F58220;color:#fff;font-size:16px;font-weight:800;cursor:pointer;margin-top:6px}
  button:disabled{opacity:.6}.err{color:#b42318;font-size:14px;margin:8px 0 0}
  .ok-box{background:#e6f6ee;border:1px solid #9ad7b3;color:#067647;padding:16px;border-radius:16px;font-size:15px}
  .warn-box{background:#fef3e2;border:1px solid #f7cf92;color:#b54708;padding:16px;border-radius:16px;font-size:15px}
  footer{text-align:center;color:#7b8894;font-size:12px;margin-top:24px}
</style></head>
<body><main>
  <header><img src="/logo.png" alt="Play Balão"><div><h1>${escHtml(c.nome)}</h1><div class="sub">Orçamento PB-COT-${c.id}${c.data_evento ? ` · Evento ${dataBR(c.data_evento)}` : ''}${c.proposta_validade ? ` · Válido até ${dataBR(c.proposta_validade)}` : ''}</div></div></header>
  ${cards || '<div class="tot">Nenhum arranjo adicionado ainda.</div>'}
  <div class="tot">
    ${t.desconto > 0 ? `<div class="tot-line"><span>Subtotal</span><span>${reais(t.subtotal)}</span></div><div class="tot-line" style="color:#067647"><span>Desconto</span><span>− ${reais(t.desconto)}</span></div>` : ''}
    <div class="tot-line tot-final"><span>Total da decoração</span><span>${reais(t.total)}</span></div>
    ${c.observacoes ? `<p class="desc" style="margin-top:12px"><b>Observações:</b>\n${escHtml(c.observacoes)}</p>` : ''}
  </div>
  ${blocoAprov}
  <footer>Play Balão · Decorações e Gás Hélio · Curitiba/PR</footer>
</main></body></html>`;
}

export async function aprovarProposta(env, token, b, ip) {
  const nome = String(b.nome || '').trim();
  if (nome.length < 3) throw new Erro(400, 'Informe seu nome completo para aprovar.');
  const tel = String(b.telefone || '').replace(/\D/g, '') || null;
  const r = await env.DB.prepare(`UPDATE cotacoes SET aprovado_em = datetime('now'), aprovado_nome = ?, aprovado_tel = ?, aprovado_ip = ?, atualizado_em = datetime('now')
    WHERE proposta_token = ? AND ativo = 1 AND status != 'cancelada' AND aprovado_em IS NULL`)
    .bind(nome, tel, ip || null, token).run();
  if (r.meta.changes !== 1) throw new Erro(409, 'Esta proposta já foi aprovada ou não está mais ativa.');
  const c = await env.DB.prepare(`SELECT id, nome FROM cotacoes WHERE proposta_token = ?`).bind(token).first();
  await registrar(env, null, 'proposta_aprovada', `cotação ${c.id}`, `Aprovada por ${nome}${tel ? ' · ' + tel : ''}`);
  return { ok: true };
}

export async function vendidas(env) {
  const cs = (await env.DB.prepare(`SELECT c.id, c.nome, c.data_evento, c.pedido_olist, c.link,
      (SELECT count(*) FROM fichas f WHERE f.cotacao_id = c.id AND f.ativo = 1) arranjos,
      (SELECT COALESCE(f.foto_ref, f.foto) FROM fichas f WHERE f.cotacao_id = c.id AND f.ativo = 1 AND (f.foto_ref IS NOT NULL OR f.foto IS NOT NULL) ORDER BY f.id LIMIT 1) foto
    FROM cotacoes c WHERE c.ativo = 1 AND c.status = 'lancada' AND (c.data_evento IS NULL OR c.data_evento >= date('now', '-3 days')) AND c.atualizado_em >= datetime('now', '-45 days')
    ORDER BY COALESCE(c.data_evento, '9999'), c.id DESC LIMIT 100`).all()).results;
  return cs;
}

// Fila interna de MONTAGEM (sem N+1 e ZERO preços!): acessível para equipe de montagem, personalização, estoque, vendas e gestão.
export async function filaMontagem(env, u, q) {
  const incluirAbertas = q?.get('incluir_abertas') === '1';
  const filtroStatus = incluirAbertas
    ? `c.status != 'cancelada' AND (c.aprovado_em IS NOT NULL OR c.status = 'lancada' OR c.data_evento IS NOT NULL)`
    : `c.status != 'cancelada' AND (c.aprovado_em IS NOT NULL OR c.status = 'lancada')`;
  const cs = (await env.DB.prepare(`
    SELECT c.id, c.nome, c.cliente_nome, c.data_evento, c.observacoes, c.aprovado_em, c.aprovado_nome, c.status, c.link
    FROM cotacoes c
    WHERE c.ativo = 1 AND ${filtroStatus}
    ORDER BY CASE WHEN c.data_evento IS NULL THEN 1 ELSE 0 END, c.data_evento ASC, c.id DESC
    LIMIT 120
  `).all()).results;
  if (!cs.length) return { fila: [], contadores: { total: 0, fila: 0, montando: 0, prontas: 0, pers_pendentes: 0 } };

  const cotIds = cs.map((c) => c.id);
  const fOps = [];
  for (let i = 0; i < cotIds.length; i += 80) {
    const ch = cotIds.slice(i, i + 80);
    fOps.push(env.DB.prepare(`
      SELECT id, cotacao_id, nome, tipo, descricao, medidas, minutos, personalizar, foto, foto_ref, producao, pers_status
      FROM fichas WHERE ativo = 1 AND cotacao_id IN (${ch.map(() => '?').join(',')}) ORDER BY id
    `).bind(...ch));
  }
  const fRes = await env.DB.batch(fOps);
  const todasPecas = fRes.flatMap((r) => r.results);

  const matPorFicha = new Map();
  if (todasPecas.length) {
    const fIds = todasPecas.map((f) => f.id);
    const iOps = [];
    for (let i = 0; i < fIds.length; i += 80) {
      const ch = fIds.slice(i, i + 80);
      iOps.push(env.DB.prepare(`
        SELECT i.ficha_id, i.material_id, i.quantidade, i.cor, m.nome, m.categoria, m.unidade
        FROM ficha_itens i JOIN materiais m ON m.id = i.material_id
        WHERE i.ficha_id IN (${ch.map(() => '?').join(',')})
        ORDER BY i.ficha_id, i.ordem
      `).bind(...ch));
    }
    const iRes = await env.DB.batch(iOps);
    for (const r of iRes) {
      for (const row of r.results) {
        let arr = matPorFicha.get(row.ficha_id);
        if (!arr) { arr = []; matPorFicha.set(row.ficha_id, arr); }
        arr.push({ material_id: row.material_id, nome: row.nome, categoria: row.categoria, unidade: row.unidade, quantidade: row.quantidade, cor: row.cor });
      }
    }
  }

  const pecasPorCot = new Map();
  for (const f of todasPecas) {
    let arr = pecasPorCot.get(f.cotacao_id);
    if (!arr) { arr = []; pecasPorCot.set(f.cotacao_id, arr); }
    arr.push({
      ...f,
      materiais: matPorFicha.get(f.id) || [],
    });
  }

  const contadores = { total: 0, fila: 0, montando: 0, prontas: 0, pers_pendentes: 0 };
  const fila = cs.map((c) => {
    const pecas = pecasPorCot.get(c.id) || [];
    const totalPecas = pecas.length;
    const prontas = pecas.filter((p) => p.producao === 'pronta').length;
    const emMontagem = pecas.filter((p) => p.producao === 'montando').length;
    const persPendentes = pecas.filter((p) => p.personalizar && p.pers_status !== 'feita').length;
    const minutosTotal = pecas.reduce((s, p) => s + (Number(p.minutos) || 0), 0);
    const situacao = totalPecas > 0 && prontas === totalPecas ? 'pronta' : (emMontagem > 0 || prontas > 0) ? 'montando' : 'fila';
    const foto = pecas.find((p) => p.foto_ref || p.foto);
    contadores.total++;
    if (situacao === 'pronta') contadores.prontas++;
    else if (situacao === 'montando') contadores.montando++;
    else contadores.fila++;
    contadores.pers_pendentes += persPendentes;
    return {
      ...c,
      aprovado: !!(c.aprovado_em || c.status === 'lancada'),
      foto: foto ? (foto.foto_ref || foto.foto) : null,
      total_pecas: totalPecas,
      prontas,
      em_montagem: emMontagem,
      pers_pendentes: persPendentes,
      minutos_total: minutosTotal,
      situacao,
      pecas,
    };
  });

  return { fila, contadores };
}
