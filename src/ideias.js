// Catálogo da Play: peças já criadas e precificadas.
import { Erro } from './util.js';
import { lerComposicao, semAcento } from './regras.js';
import * as Olist from './olist.js';
import { materialDoOlist } from './fichas.js';

export async function listar(env, u) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  return (await env.DB.prepare(`SELECT id, nome, tema, preco, descricao, composicao, foto, ano, personalizado FROM ideias WHERE ativo = 1 ORDER BY tema, nome`).all()).results;
}

const tipoDe = (i) => /arco|portal/i.test(i.nome) ? 'arco' : /coluna/i.test(i.nome) ? 'coluna' : /buqu/i.test(i.nome) ? 'buque' : /painel|cen[aá]rio/i.test(i.nome) ? 'painel' : 'arranjo';

export async function desativar(env, u, id) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão tira peças do catálogo.');
  await env.DB.prepare(`UPDATE ideias SET ativo = 0 WHERE id = ?`).bind(id).run();
  return { ok: true };
}

export async function criar(env, u, b) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão adiciona peças ao catálogo.');
  const nome = String(b.nome || '').trim();
  if (!nome) throw new Erro(400, 'Informe o nome da peça.');
  const preco = b.preco !== '' && b.preco != null ? Number(String(b.preco).replace(',', '.')) : null;
  const r = await env.DB.prepare(`INSERT INTO ideias (chave, nome, tema, preco, descricao, composicao, foto, fonte, ano, personalizado) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .bind(`manual|${Date.now()}|${nome}`, nome, String(b.tema || 'Geral').trim(), Number.isFinite(preco) ? preco : null,
      String(b.descricao || '').trim() || null, String(b.composicao || '').trim() || null,
      b.foto || null, 'Manual Play OS', new Date().getFullYear(), b.personalizado ? 1 : 0).run();
  return { id: r.meta.last_row_id };
}

export async function editar(env, u, id, b) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão edita peças do catálogo.');
  const nome = String(b.nome || '').trim();
  if (!nome) throw new Erro(400, 'Informe o nome da peça.');
  const preco = b.preco !== '' && b.preco != null ? Number(String(b.preco).replace(',', '.')) : null;
  await env.DB.prepare(`UPDATE ideias SET nome = ?, tema = ?, preco = ?, descricao = ?, composicao = ?, personalizado = ? WHERE id = ?`)
    .bind(nome, String(b.tema || 'Geral').trim(), Number.isFinite(preco) ? preco : null,
      String(b.descricao || '').trim() || null, String(b.composicao || '').trim() || null, b.personalizado ? 1 : 0, id).run();
  return { ok: true };
}

export async function sugestao(env, u, id) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const [rIdeia, rMats] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM ideias WHERE id = ? AND ativo = 1`).bind(id),
    env.DB.prepare(`SELECT id, nome, olist_sku FROM materiais WHERE ativo = 1`),
  ]);
  const i = rIdeia.results[0];
  if (!i) throw new Erro(404, 'Peça não encontrada no catálogo.');
  const linhas = lerComposicao(i.composicao);
  const mats = rMats.results;
  const norm = (t) => semAcento(t).replace(/[^a-z0-9"]+/g, ' ').trim();
  const olist = await Olist.ligado(env);
  const itens = [], a_vincular = [];
  let consultas = 0;
  for (const l of linhas) {
    if (l.so_personalizacao) continue;
    let mid = null;
    if (l.codigo) mid = mats.find((m) => String(m.olist_sku || '') === l.codigo)?.id || null;
    if (!mid && l.codigo && olist && consultas < 6) {
      consultas++;
      try {
        const achou = (await Olist.buscarProdutos(env, l.codigo)).filter((p) => String(p.codigo || '') === l.codigo);
        if (achou.length === 1) { mid = (await materialDoOlist(env, u, achou[0].olist_id)).id; consultas++; }
      } catch {}
    }
    if (!mid && l.busca) mid = mats.find((m) => norm(m.nome) === norm(l.busca))?.id || null;
    if (mid) {
      const ja = itens.find((x) => x.material_id === mid);
      if (ja) ja.quantidade += l.qtd; else itens.push({ material_id: mid, quantidade: l.qtd, cor: '' });
    } else a_vincular.push({ qtd: l.qtd, linha: l.linha, busca: l.codigo || l.busca || l.linha });
  }
  return {
    ideia: { id: i.id, nome: i.nome, foto: i.foto, preco: i.preco, ano: i.ano, tema: i.tema },
    nome: i.nome, tipo: tipoDe(i), descricao: i.descricao || '', itens, a_vincular,
    pede_personalizacao: !!i.personalizado || linhas.some((l) => l.personaliza),
    sem_composicao: !linhas.length,
  };
}
