// Ficha técnica: materiais (pacote dividido por unidade), modelos e orçamentos de decoração,
// cálculo em lote (zero N+1), foto de referência e baixa de materiais no Olist.

import { precoFicha, precoUnitario, num, round2 } from './regras.js';
import { registrar } from './acesso.js';
import { Erro, params } from './util.js';
import * as Olist from './olist.js';
import * as Est from './estoque.js';

const CATEGORIAS = ['latex', 'foil', 'bubble', 'gas', 'acessorio', 'estrutura', 'personalizacao', 'outro'];
const TIPOS = ['arranjo', 'arco', 'coluna', 'buque', 'pegue_monte', 'painel', 'outro'];
const STATUS = ['rascunho', 'enviado', 'aprovado', 'lancado', 'cancelado'];

function limparFotoRef(v) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const s = String(v).trim();
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s) && !s.startsWith('/')) {
    throw new Erro(400, 'Formato de imagem inválido.');
  }
  if (s.length > 420000) throw new Erro(400, 'A foto de referência ficou muito grande. Tente outra imagem.');
  return s;
}

// Normaliza acentos/cedilha no SQLite (sem depender de extensões externas) para busca instantânea em 6.000+ itens Olist.
const SQL_NORM = (col) =>
  `lower(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(${col},'Á','a'),'À','a'),'Ã','a'),'Â','a'),'É','e'),'Ê','e'),'Í','i'),'Ó','o'),'Ô','o'),'Õ','o'),'Ú','u'),'Ç','c'),'á','a'),'à','a'),'ã','a'),'â','a'),'é','e'),'ê','e'),'í','i'),'ó','o'),'ô','o'),'õ','o'),'ú','u'),'ç','c'))`;

const normBusca = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

// ---------- Materiais (com busca rápida server-side para suportar 6.000+ produtos do Olist) ----------
export async function materiais(env, u, q = null) {
  const where = ['ativo = 1'];
  const bind = [];
  const termoRaw = q?.get ? String(q.get('q') || '').trim() : '';
  const termo = normBusca(termoRaw);
  const soPct = q?.get ? q.get('so_pct') === '1' : false;
  const soPend = q?.get ? q.get('pendentes') === '1' : false;
  const cat = q?.get ? String(q.get('categoria') || '').trim() : '';
  const lim = q?.get && q.get('limit') ? Math.min(Math.max(parseInt(q.get('limit'), 10) || 60, 1), 300) : (termo ? 50 : 120);
  const colNome = SQL_NORM('nome');
  const colSku = `lower(COALESCE(olist_sku,''))`;

  let orderBy = '(pacote_qtd > 1) DESC, categoria, nome';
  const orderBind = [];
  if (termo) {
    const tokens = termo.split(/\s+/).filter(Boolean).slice(0, 6);
    for (const tk of tokens) {
      if (tk.length === 1 && /^\d$/.test(tk)) {
        // Dígito isolado (ex.: "numero 2 branco"): casa palavra/dígito isolado no nome para não misturar "26" ou SKU "225591"
        where.push(`(' ' || ${colNome} || ' ' LIKE ? OR ${colSku} = ?)`);
        bind.push(`% ${tk} %`, tk);
      } else {
        where.push(`(${colNome} LIKE ? OR ${colSku} LIKE ?)`);
        bind.push(`%${tk}%`, `%${tk}%`);
      }
    }
    orderBy = `CASE WHEN ${colSku} = ? THEN 0 WHEN ${colNome} LIKE ? THEN 1 ELSE 2 END, length(nome), nome`;
    orderBind.push(termo, `%${termo}%`);
  }
  if (soPct) where.push('pacote_qtd > 1');
  if (soPend) where.push('pacote_confirmado = 0');
  if (cat && CATEGORIAS.includes(cat)) { where.push('categoria = ?'); bind.push(cat); }

  const r = await env.DB.prepare(`SELECT * FROM materiais WHERE ${where.join(' AND ')} ORDER BY ${orderBy} LIMIT ?`)
    .bind(...bind, ...orderBind, lim).all();
  return r.results.map((m) => u.precos ? { ...m, preco_unit: precoUnitario(m) } : semPreco(m));
}

export async function resumoMateriais(env, u) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const r = await env.DB.prepare(`
    SELECT count(*) total,
      sum(CASE WHEN pacote_qtd > 1 THEN 1 ELSE 0 END) pacotes,
      sum(CASE WHEN pacote_confirmado = 0 THEN 1 ELSE 0 END) pendentes,
      sum(CASE WHEN olist_id IS NOT NULL OR olist_sku IS NOT NULL THEN 1 ELSE 0 END) do_olist
    FROM materiais WHERE ativo = 1
  `).first();
  return r;
}

// Importa todos os produtos ativos do Olist paginando com segurança (respeita rate limit do plano).
export async function importarTodosOlist(env, u, b = {}) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão sincroniza todos os produtos do Olist.');
  const maxPag = Math.min(Math.max(parseInt(b.max_paginas || 15, 10), 1), 30);
  const inicio = Math.max(1, parseInt(b.pagina_inicial || 1, 10));
  let importados = 0, atualizados = 0, paginasTotal = inicio, pagAtual = inicio;

  for (let p = inicio; p < inicio + maxPag; p++) {
    pagAtual = p;
    const res = await Olist.listarProdutosPagina(env, p);
    paginasTotal = res.paginas || paginasTotal;
    if (!res.produtos.length) break;

    const ops = [];
    for (const pr of res.produtos) {
      if (pr.unidade === 'm3' && /g[aá]s h[eé]lio\s+0,50|cilindro/i.test(pr.nome)) continue;
      const aplicaPerda = pr.categoria === 'latex' ? 1 : 0;
      ops.push(env.DB.prepare(`
        INSERT INTO materiais (nome, categoria, unidade, pacote_qtd, pacote_confirmado, pacote_preco, aplica_perda, olist_sku, olist_id, ativo, atualizado_em)
        VALUES (?,?,?,?,?,?,?,?,?,1,datetime('now'))
        ON CONFLICT(olist_id) DO UPDATE SET
          nome = excluded.nome,
          olist_sku = COALESCE(excluded.olist_sku, materiais.olist_sku),
          pacote_preco = excluded.pacote_preco,
          pacote_qtd = CASE WHEN materiais.pacote_confirmado = 1 THEN materiais.pacote_qtd ELSE excluded.pacote_qtd END,
          unidade = CASE WHEN materiais.pacote_confirmado = 1 THEN materiais.unidade ELSE excluded.unidade END,
          pacote_confirmado = CASE WHEN materiais.pacote_confirmado = 1 THEN 1 ELSE excluded.pacote_confirmado END,
          ativo = 1,
          atualizado_em = datetime('now')
      `).bind(pr.nome, pr.categoria, pr.unidade_uso || 'un', pr.pacote_qtd, pr.pacote_confirmado, pr.preco, aplicaPerda, pr.codigo, pr.olist_id));
      importados++;
    }
    for (let i = 0; i < ops.length; i += 50) await env.DB.batch(ops.slice(i, i + 50));
    if (p >= paginasTotal) break;
  }
  await registrar(env, u.id, 'olist_produtos_importados', `pág ${inicio}-${pagAtual}/${paginasTotal}`, `${importados} itens processados`);
  return { processados: importados, atualizados, pagina_final: pagAtual, paginas_total: paginasTotal, tem_mais: pagAtual < paginasTotal };
}

// Importação em lote de produtos (CSV/JSON do Olist) com conversão automática pct → uni.
export async function importarLoteMateriais(env, u, b) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão importa produtos em lote.');
  const itens = Array.isArray(b.itens) ? b.itens : [];
  if (!itens.length) throw new Erro(400, 'Envie a lista de produtos para importar.');
  let processados = 0, pacotes = 0;
  const ops = [];
  for (const raw of itens.slice(0, 500)) {
    const nome = String(raw.nome || '').trim();
    if (!nome) continue;
    const sku = String(raw.sku || raw.codigo || '').trim() || null;
    const olistId = String(raw.olist_id || (sku ? `csv:${sku}` : '')).trim() || null;
    const preco = round2(num(raw.preco));
    const emb = Olist.detectarEmbalagem(nome, raw.unidade || 'un', raw.unidade_por_caixa || 0);
    const cat = Olist.categoriaPeloNome(nome);
    const aplicaPerda = cat === 'latex' ? 1 : 0;
    if (emb.qtd > 1) pacotes++;
    ops.push(env.DB.prepare(`
      INSERT INTO materiais (nome, categoria, unidade, pacote_qtd, pacote_confirmado, pacote_preco, aplica_perda, olist_sku, olist_id, ativo, atualizado_em)
      VALUES (?,?,?,?,?,?,?,?,?,1,datetime('now'))
      ON CONFLICT(olist_id) DO UPDATE SET
        nome = excluded.nome,
        categoria = excluded.categoria,
        olist_sku = COALESCE(excluded.olist_sku, materiais.olist_sku),
        pacote_preco = excluded.pacote_preco,
        pacote_qtd = CASE WHEN materiais.pacote_confirmado = 1 THEN materiais.pacote_qtd ELSE excluded.pacote_qtd END,
        unidade = CASE WHEN materiais.pacote_confirmado = 1 THEN materiais.unidade ELSE excluded.unidade END,
        pacote_confirmado = CASE WHEN materiais.pacote_confirmado = 1 THEN 1 ELSE excluded.pacote_confirmado END,
        ativo = 1,
        atualizado_em = datetime('now')
    `).bind(nome, cat, emb.unidade, emb.qtd, emb.confirmado ? 1 : 0, preco, aplicaPerda, sku, olistId));
    processados++;
  }
  for (let i = 0; i < ops.length; i += 60) await env.DB.batch(ops.slice(i, i + 60));
  return { processados, pacotes };
}

export async function salvarMaterial(env, u, id, b) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão altera materiais e preços.');
  const nome = String(b.nome || '').trim();
  if (!nome) throw new Erro(400, 'Dê um nome ao material.');
  if (!CATEGORIAS.includes(b.categoria)) throw new Erro(400, 'Escolha a categoria.');
  const qtd = num(b.pacote_qtd) || 1;
  if (qtd <= 0) throw new Erro(400, 'A quantidade do pacote precisa ser maior que zero.');
  const vals = [nome, b.categoria, String(b.unidade || 'un'), qtd, round2(num(b.pacote_preco)), b.aplica_perda ? 1 : 0, b.olist_sku || null];
  if (id) {
    const atual = await env.DB.prepare(`SELECT olist_id, pacote_preco FROM materiais WHERE id = ?`).bind(id).first();
    if (atual?.olist_id) vals[4] = atual.pacote_preco;
    await env.DB.prepare(`UPDATE materiais SET nome=?, categoria=?, unidade=?, pacote_qtd=?, pacote_preco=?, aplica_perda=?, olist_sku=?, ativo=?, pacote_confirmado=1, atualizado_em=datetime('now') WHERE id=?`)
      .bind(...vals, b.ativo === false ? 0 : 1, id).run();
    await registrar(env, u.id, 'material_alterado', `material ${id}`, JSON.stringify(b));
    return { id: Number(id) };
  }
  const r = await env.DB.prepare(`INSERT INTO materiais (nome, categoria, unidade, pacote_qtd, pacote_preco, aplica_perda, olist_sku) VALUES (?,?,?,?,?,?,?)`).bind(...vals).run();
  return { id: r.meta.last_row_id };
}

const UNIDADES = ['un', 'ml', 'm', 'g'];
export async function embalagem(env, u, id, b) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const qtd = num(b.pacote_qtd);
  if (!(qtd > 0)) throw new Erro(400, 'Diga quanto vem na embalagem (maior que zero).');
  if (!UNIDADES.includes(b.unidade)) throw new Erro(400, 'Escolha a unidade: un, ml, m ou g.');
  const r = await env.DB.prepare(`UPDATE materiais SET pacote_qtd = ?, unidade = ?, pacote_confirmado = 1, atualizado_em = datetime('now') WHERE id = ?`).bind(qtd, b.unidade, id).run();
  if (!r.meta.changes) throw new Erro(404, 'Material não encontrado.');
  await registrar(env, u.id, 'material_embalagem', `material ${id}`, `${qtd} ${b.unidade}`);
  return { id: Number(id) };
}

export async function materialDoOlist(env, u, olistId) {
  const p = await Olist.obterProduto(env, olistId);
  const ja = await env.DB.prepare(`SELECT * FROM materiais WHERE olist_id = ?`).bind(p.olist_id).first();
  if (ja) {
    await env.DB.prepare(`UPDATE materiais SET pacote_preco = ?, olist_sku = ?, ativo = 1, atualizado_em = datetime('now') WHERE id = ?`).bind(p.preco, p.codigo, ja.id).run();
    return { id: ja.id, ja_existia: true };
  }
  const r = await env.DB.prepare(`INSERT INTO materiais (nome, categoria, unidade, pacote_qtd, pacote_preco, aplica_perda, olist_sku, olist_id) VALUES (?,?,?,?,?,?,?,?)`)
    .bind(p.nome, p.categoria, p.unidade_uso || (p.pacote_qtd > 1 ? 'un' : p.unidade), p.pacote_qtd, p.preco, p.categoria === 'latex' ? 1 : 0, p.codigo, p.olist_id).run();
  await registrar(env, u.id, 'material_do_olist', p.olist_id, `${p.nome} — pacote ${p.pacote_qtd} por ${p.preco}`);
  return { id: r.meta.last_row_id };
}

export async function atualizarPrecosOlist(env, u) {
  const ms = (await env.DB.prepare(`SELECT id, olist_id, pacote_preco FROM materiais WHERE olist_id IS NOT NULL AND ativo = 1 ORDER BY atualizado_em LIMIT 25`).all()).results;
  let mudaram = 0;
  for (const m of ms) {
    const p = await Olist.obterProduto(env, m.olist_id);
    if (Math.abs(p.preco - m.pacote_preco) >= 0.01) mudaram++;
    await env.DB.prepare(`UPDATE materiais SET pacote_preco = ?, olist_sku = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(p.preco, p.codigo, m.id).run();
  }
  const total = await env.DB.prepare(`SELECT count(*) n FROM materiais WHERE olist_id IS NOT NULL AND ativo = 1`).first('n');
  if (mudaram) await registrar(env, u.id, 'precos_olist', null, `${mudaram} preço(s) mudaram`);
  return { conferidos: ms.length, mudaram, total };
}

export async function entregas(env, u) {
  const r = await env.DB.prepare(`SELECT * FROM entregas WHERE ativo = 1 ORDER BY preco, nome`).all();
  return r.results.map((e) => u.precos ? e : { id: e.id, nome: e.nome });
}

export async function salvarEntrega(env, u, id, b) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão altera a tabela de entrega.');
  const nome = String(b.nome || '').trim();
  if (!nome) throw new Erro(400, 'Dê um nome (ex.: Entrega Curitiba centro).');
  if (id) {
    await env.DB.prepare(`UPDATE entregas SET nome=?, preco=?, ativo=? WHERE id=?`).bind(nome, round2(num(b.preco)), b.ativo === false ? 0 : 1, id).run();
    return { id: Number(id) };
  }
  const r = await env.DB.prepare(`INSERT INTO entregas (nome, preco) VALUES (?,?)`).bind(nome, round2(num(b.preco))).run();
  return { id: r.meta.last_row_id };
}

// ---------- Cálculo em lote (ZERO N+1) ----------
export async function calcularEmLote(env, fichas, p) {
  const mapa = new Map();
  if (!fichas.length) return mapa;
  const ids = [...new Set(fichas.map((f) => f.id))];
  const db = env.DB;
  const ops = [db.prepare(`SELECT id, preco FROM entregas`)];
  // Chunk de até 80 IDs por consulta (limite de parâmetros SQLite/D1).
  for (let i = 0; i < ids.length; i += 80) {
    const ch = ids.slice(i, i + 80);
    ops.push(db.prepare(`SELECT i.ficha_id, i.material_id, i.quantidade, i.cor, m.nome, m.categoria, m.unidade, m.pacote_qtd, m.pacote_preco, m.aplica_perda
      FROM ficha_itens i JOIN materiais m ON m.id = i.material_id
      WHERE i.ficha_id IN (${ch.map(() => '?').join(',')}) ORDER BY i.ficha_id, i.ordem`).bind(...ch));
  }
  const res = await db.batch(ops);
  const entPorId = new Map(res[0].results.map((e) => [e.id, num(e.preco)]));
  const itensPorFicha = new Map();
  for (let k = 1; k < res.length; k++) {
    for (const row of res[k].results) {
      let arr = itensPorFicha.get(row.ficha_id);
      if (!arr) { arr = []; itensPorFicha.set(row.ficha_id, arr); }
      arr.push(row);
    }
  }
  for (const f of fichas) {
    const itens = itensPorFicha.get(f.id) || [];
    const entrega = f.entrega_id ? (entPorId.get(f.entrega_id) || 0) : 0;
    mapa.set(f.id, precoFicha(itens, f.minutos, entrega, p));
  }
  return mapa;
}

// ---------- Fichas ----------
export async function listar(env, u, q) {
  const where = ['f.ativo = 1'];
  const bind = [];
  if (q.get('natureza')) { where.push('f.natureza = ?'); bind.push(q.get('natureza')); }
  if (q.get('status')) { where.push('f.status = ?'); bind.push(q.get('status')); }
  if (q.get('q')) { where.push('(f.nome LIKE ? OR cl.nome LIKE ? OR f.pedido_olist LIKE ?)'); const t = `%${q.get('q')}%`; bind.push(t, t, t); }
  const [r, p] = await Promise.all([
    env.DB.prepare(`SELECT f.*, cl.nome cliente_nome FROM fichas f LEFT JOIN clientes cl ON cl.id = f.cliente_id
      WHERE ${where.join(' AND ')} ORDER BY f.atualizado_em DESC LIMIT 300`).bind(...bind).all(),
    params(env),
  ]);
  if (!u.precos) return r.results.map(fichaSemPreco);
  const calcs = await calcularEmLote(env, r.results, p);
  return r.results.map((f) => {
    const calc = calcs.get(f.id);
    return { ...f, preco_calculado: calc.preco, custo_base: calc.custoBase, desatualizado: desatualizado(f, calc.preco) };
  });
}

export async function detalhe(env, u, id) {
  const db = env.DB;
  const [p, lote] = await Promise.all([
    params(env),
    db.batch([
      db.prepare(`SELECT f.*, cl.nome cliente_nome, cl.telefone cliente_telefone, e.nome entrega_nome, COALESCE(e.preco, 0) entrega_preco
        FROM fichas f LEFT JOIN clientes cl ON cl.id = f.cliente_id LEFT JOIN entregas e ON e.id = f.entrega_id WHERE f.id = ?`).bind(id),
      db.prepare(`SELECT i.material_id, i.quantidade, i.cor, m.nome, m.categoria, m.unidade, m.pacote_qtd, m.pacote_preco, m.aplica_perda
        FROM ficha_itens i JOIN materiais m ON m.id = i.material_id WHERE i.ficha_id = ? ORDER BY i.ordem`).bind(id),
    ]),
  ]);
  const f = lote[0].results[0];
  if (!f) throw new Erro(404, 'Ficha não encontrada.');
  const calc = precoFicha(lote[1].results, f.minutos, f.entrega_preco || 0, p);
  const { entrega_preco, ...ff } = f;
  if (!u.precos) {
    return { ficha: fichaSemPreco(ff), separacao: calc.linhas.map((l) => ({ material_id: l.material_id, nome: l.nome, categoria: l.categoria, unidade: l.unidade, quantidade: l.quantidade, cor: l.cor })), minutos: f.minutos };
  }
  return { ficha: { ...ff, desatualizado: desatualizado(ff, calc.preco) }, calculo: calc, parametros: pick(p, ['perda_pct', 'valor_hora', 'bloco_minutos', 'margem_pct', 'arredondar_para']) };
}

export async function simular(env, u, b) {
  if (!u.precos) throw new Erro(403, 'Sem acesso a preços.');
  const itensNorm = normalizarItens(b.itens);
  const [p, itens, entrega] = await Promise.all([
    params(env),
    itensComMaterial(env, itensNorm),
    b.entrega_id ? env.DB.prepare(`SELECT preco FROM entregas WHERE id = ?`).bind(b.entrega_id).first('preco') : Promise.resolve(0),
  ]);
  return precoFicha(itens, num(b.minutos), entrega || 0, p);
}

export async function salvar(env, u, id, b) {
  if (!u.precos) throw new Erro(403, 'O perfil de operação não edita fichas.');
  const nome = String(b.nome || '').trim();
  if (!nome) throw new Erro(400, 'Dê um nome à ficha.');
  const natureza = b.natureza === 'orcamento' ? 'orcamento' : 'modelo';
  if (natureza === 'modelo' && !u.precos) throw new Erro(403, 'Sem acesso para criar ou alterar modelos do catálogo.');
  const cotacaoId = id ? await env.DB.prepare(`SELECT cotacao_id FROM fichas WHERE id = ?`).bind(id).first('cotacao_id') : (natureza === 'orcamento' ? parseInt(b.cotacao_id, 10) || null : null);
  if (cotacaoId) {
    const st = await env.DB.prepare(`SELECT status FROM cotacoes WHERE id = ? AND ativo = 1`).bind(cotacaoId).first('status');
    if (!st) throw new Erro(404, 'Cotação não encontrada.');
    if (st !== 'aberta') throw new Erro(409, 'Esta cotação já virou pedido no Olist. Duplique para mudar.');
  }
  if (id || b.pedido_id) {
    const pid = b.pedido_id || (await env.DB.prepare(`SELECT pedido_id FROM fichas WHERE id = ?`).bind(id).first('pedido_id'));
    const st = pid ? await env.DB.prepare(`SELECT status FROM pedidos WHERE id = ?`).bind(pid).first('status') : null;
    if (st && st !== 'rascunho') throw new Erro(409, 'O pedido desta decoração já foi para a separação.');
  }
  const tipo = TIPOS.includes(b.tipo) ? b.tipo : 'outro';
  const itens = normalizarItens(b.itens);
  const temValorFechado = natureza === 'orcamento' && b.valor_final !== null && b.valor_final !== '' && num(b.valor_final) > 0;
  if (!itens.length && !temValorFechado) throw new Erro(400, 'Adicione ao menos um material ou informe o valor fechado da peça.');
  if (itens.length) {
    const existem = await env.DB.prepare(`SELECT count(*) n FROM materiais WHERE id IN (${itens.map(() => '?').join(',')})`).bind(...itens.map((i) => i.material_id)).first('n');
    if (existem !== new Set(itens.map((i) => i.material_id)).size) throw new Erro(400, 'Há material que não existe mais na lista.');
  }
  const fotoRef = limparFotoRef(b.foto_ref);
  const fotoCatArg = b.foto && String(b.foto).startsWith('/') ? String(b.foto).trim() : null;
  const vals = [nome, natureza, tipo, b.descricao || null, b.medidas || null, Math.max(0, parseInt(b.minutos || 0, 10)),
    b.entrega_id || null, b.olist_sku || null, natureza === 'orcamento' ? (b.cliente_id || null) : null, b.data_evento || null, String(b.personalizar || '').trim() || null];
  let fichaId = id ? Number(id) : null;
  if (fichaId) {
    const r = await env.DB.prepare(`UPDATE fichas SET nome=?, natureza=?, tipo=?, descricao=?, medidas=?, minutos=?, entrega_id=?, olist_sku=?, cliente_id=?, data_evento=?, personalizar=?, atualizado_em=datetime('now') WHERE id=? AND ativo=1`)
      .bind(...vals, fichaId).run();
    if (r.meta.changes !== 1) throw new Erro(404, 'Ficha não encontrada.');
    if (fotoRef !== undefined) {
      await env.DB.prepare(`UPDATE fichas SET foto_ref = ? WHERE id = ?`).bind(fotoRef, fichaId).run();
    }
    if (fotoCatArg) {
      await env.DB.prepare(`UPDATE fichas SET foto = ? WHERE id = ?`).bind(fotoCatArg, fichaId).run();
    }
  } else {
    const r = await env.DB.prepare(`INSERT INTO fichas (nome, natureza, tipo, descricao, medidas, minutos, entrega_id, olist_sku, cliente_id, data_evento, personalizar, foto, foto_ref, origem_id, criado_por, cotacao_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(...vals, fotoCatArg, fotoRef ?? null, b.origem_id || null, u.id, cotacaoId).run();
    fichaId = r.meta.last_row_id;
  }
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM ficha_itens WHERE ficha_id = ?`).bind(fichaId),
    ...itens.map((i, n) => env.DB.prepare(`INSERT INTO ficha_itens (ficha_id, material_id, quantidade, cor, ordem) VALUES (?,?,?,?,?)`).bind(fichaId, i.material_id, i.quantidade, i.cor, n)),
  ]);
  const pedidoId = natureza === 'orcamento' ? (b.pedido_id || (await env.DB.prepare(`SELECT pedido_id FROM fichas WHERE id = ?`).bind(fichaId).first('pedido_id'))) : null;
  if (pedidoId) {
    await env.DB.prepare(`UPDATE fichas SET pedido_id = ?, valor_final = NULL, aprovacao = '', status = 'rascunho' WHERE id = ?`).bind(pedidoId, fichaId).run();
  }
  const ideiaId = parseInt(b.ideia_id, 10);
  if (!id && ideiaId > 0) {
    await env.DB.prepare(`UPDATE fichas SET ideia_id = ?, foto = (SELECT foto FROM ideias WHERE id = ?) WHERE id = ?`).bind(ideiaId, ideiaId, fichaId).run();
  }
  if (natureza === 'orcamento' && !pedidoId && b.valor_final !== undefined) {
    const v = b.valor_final === null || b.valor_final === '' ? null : round2(num(b.valor_final));
    if (v !== null && !(v > 0)) throw new Erro(400, 'O valor para o cliente precisa ser maior que zero.');
    await env.DB.prepare(`UPDATE fichas SET valor_final = ? WHERE id = ?`).bind(v, fichaId).run();
  }
  if (cotacaoId) await env.DB.prepare(`UPDATE cotacoes SET atualizado_em = datetime('now') WHERE id = ?`).bind(cotacaoId).run();

  let catalogoId = null;
  let modeloId = null;
  if (b.salvar_no_catalogo) {
    if (!itens.length) throw new Erro(400, 'Para salvar no Catálogo Oficial, monte a ficha técnica com pelo menos 1 material.');
    const fSalva = await env.DB.prepare(`SELECT * FROM fichas WHERE id = ?`).bind(fichaId).first();
    const p = await params(env);
    const calc = await calcular(env, fSalva, p);
    const precoCat = fSalva.valor_final != null ? num(fSalva.valor_final) : calc.preco;
    const compTxt = calc.linhas.map((l) => `${l.quantidade} ${l.nome}${l.cor ? ` (${l.cor})` : ''}`).join('\n') || null;
    const temaCat = String(b.tema_catalogo || '').trim() || (tipo === 'pegue_monte' ? 'Pegue e Monte e Locação' : tipo === 'arco' ? 'Arcos, portais e painéis' : 'Catálogo Play Balão');
    const fotoCat = fSalva.foto_ref || fSalva.foto || null;

    // 1) Cria o Modelo Oficial com 100% da ficha técnica (ficha_itens reais vinculados aos materiais do Olist)
    const rMod = await env.DB.prepare(`
      INSERT INTO fichas (nome, natureza, tipo, descricao, medidas, minutos, entrega_id, personalizar, foto, foto_ref, origem_id, criado_por)
      VALUES (?, 'modelo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      nome, tipo, fSalva.descricao || null, fSalva.medidas || null, fSalva.minutos || 0,
      fSalva.entrega_id || null, fSalva.personalizar || null, fSalva.foto || null, fSalva.foto_ref || null, fichaId, u.id
    ).run();
    modeloId = rMod.meta.last_row_id;
    await env.DB.batch(
      itens.map((i, n) => env.DB.prepare(`INSERT INTO ficha_itens (ficha_id, material_id, quantidade, cor, ordem) VALUES (?,?,?,?,?)`).bind(modeloId, i.material_id, i.quantidade, i.cor, n))
    );

    // 2) Registra referência visual vinculada (retrocompatível)
    const rCat = await env.DB.prepare(`INSERT INTO ideias (chave, nome, tema, preco, descricao, composicao, foto, fonte, ano, personalizado) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .bind(`mod|${modeloId}|${Date.now()}`, nome, temaCat, precoCat > 0 ? precoCat : null, fSalva.descricao || null, compTxt, fotoCat, 'Play OS', new Date().getFullYear(), fSalva.personalizar ? 1 : 0).run();
    catalogoId = rCat.meta.last_row_id;
    await env.DB.batch([
      env.DB.prepare(`UPDATE fichas SET ideia_id = ? WHERE id = ?`).bind(catalogoId, fichaId),
      env.DB.prepare(`UPDATE fichas SET ideia_id = ? WHERE id = ?`).bind(catalogoId, modeloId),
    ]);
  }

  await registrar(env, u.id, id ? 'ficha_alterada' : 'ficha_criada', `ficha ${fichaId}`, nome);
  return { id: fichaId, pedido_id: pedidoId || null, cotacao_id: cotacaoId, catalogo_id: catalogoId, modelo_id: modeloId };
}

// Catálogo Oficial: SOMENTE peças com ficha técnica real (ficha_itens vinculados aos materiais Olist). Zero N+1.
export async function modelosCatalogo(env, u) {
  const [r, p] = await Promise.all([
    env.DB.prepare(`SELECT f.*, id2.tema tema_catalogo FROM fichas f LEFT JOIN ideias id2 ON id2.id = f.ideia_id WHERE f.ativo = 1 AND f.natureza = 'modelo' ORDER BY f.atualizado_em DESC LIMIT 200`).all(),
    params(env),
  ]);
  const modelos = r.results;
  if (!modelos.length) return [];
  const ids = modelos.map((m) => m.id);
  const ops = [];
  for (let i = 0; i < ids.length; i += 80) {
    const ch = ids.slice(i, i + 80);
    ops.push(env.DB.prepare(`SELECT i.ficha_id, i.material_id, i.quantidade, i.cor, m.nome, m.categoria, m.unidade, m.pacote_qtd, m.pacote_preco, m.aplica_perda
      FROM ficha_itens i JOIN materiais m ON m.id = i.material_id
      WHERE i.ficha_id IN (${ch.map(() => '?').join(',')}) ORDER BY i.ficha_id, i.ordem`).bind(...ch));
  }
  const entRes = await env.DB.prepare(`SELECT id, preco FROM entregas`).all();
  const entPorId = new Map(entRes.results.map((e) => [e.id, num(e.preco)]));
  const itensRes = await env.DB.batch(ops);
  const porFicha = new Map();
  for (const b of itensRes) {
    for (const row of b.results) {
      let arr = porFicha.get(row.ficha_id);
      if (!arr) { arr = []; porFicha.set(row.ficha_id, arr); }
      arr.push(row);
    }
  }
  return modelos
    .map((m) => {
      const itens = porFicha.get(m.id) || [];
      if (!itens.length) return null; // Regra de ouro: catálogo oficial exige ficha técnica real!
      const calc = precoFicha(itens, m.minutos, m.entrega_id ? (entPorId.get(m.entrega_id) || 0) : 0, p);
      return {
        id: m.id,
        nome: m.nome,
        tipo: m.tipo,
        tema: m.tema_catalogo || 'Catálogo Oficial',
        descricao: m.descricao,
        medidas: m.medidas,
        minutos: m.minutos,
        personalizar: m.personalizar,
        foto: m.foto_ref || m.foto || null,
        preco_calculado: u.precos ? calc.preco : undefined,
        itens: itens.map((x) => ({ material_id: x.material_id, nome: x.nome, categoria: x.categoria, unidade: x.unidade, quantidade: x.quantidade, cor: x.cor })),
      };
    })
    .filter(Boolean);
}

export async function duplicar(env, u, id, b) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const f = await env.DB.prepare(`SELECT * FROM fichas WHERE id = ?`).bind(id).first();
  if (!f) throw new Erro(404, 'Ficha não encontrada.');
  const itens = (await env.DB.prepare(`SELECT material_id, quantidade, cor FROM ficha_itens WHERE ficha_id = ? ORDER BY ordem`).bind(id).all()).results;
  return salvar(env, u, null, {
    ...f, nome: b.nome || `${f.nome} — ${b.cliente_nome || 'orçamento'}`, natureza: 'orcamento',
    cliente_id: b.cliente_id, data_evento: b.data_evento, olist_sku: null, origem_id: f.id, itens, pedido_id: b.pedido_id || null,
  });
}

export async function mudarStatus(env, u, id, b) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  if (!STATUS.includes(b.status)) throw new Erro(400, 'Status inválido.');
  const f = await env.DB.prepare(`SELECT * FROM fichas WHERE id = ?`).bind(id).first();
  if (!f || f.natureza !== 'orcamento') throw new Erro(400, 'Só orçamentos mudam de status.');
  let valor = f.valor_final;
  if (b.status === 'aprovado') {
    valor = b.valor_final != null ? round2(num(b.valor_final)) : (await calcular(env, f, await params(env))).preco;
    if (!(valor > 0)) throw new Erro(400, 'Informe o valor final negociado.');
  }
  if (b.status === 'lancado' && !String(b.pedido_olist || '').trim()) throw new Erro(400, 'Informe o nº do pedido no Olist.');
  const producao = b.status === 'cancelado' ? '' : (['aprovado', 'lancado'].includes(b.status) && !f.producao ? 'separar' : f.producao);
  await env.DB.prepare(`UPDATE fichas SET status=?, valor_final=?, pedido_olist=COALESCE(?, pedido_olist), producao=?, atualizado_em=datetime('now') WHERE id=?`)
    .bind(b.status, valor, String(b.pedido_olist || '').trim() || null, producao, id).run();
  await registrar(env, u.id, 'orcamento_status', `ficha ${id}`, `${b.status} ${valor ?? ''} ${b.pedido_olist ?? ''}`);
  return { ok: true, valor_final: valor };
}

const ETAPAS = {
  separado: { de: ['separar'], quem: ['estoque', 'gestao'], texto: 'Materiais separados' },
  montando: { de: ['separado', 'separar'], quem: ['montagem', 'gestao'], texto: 'Montagem iniciada' },
  pronta: { de: ['montando'], quem: ['montagem', 'gestao'], texto: 'Decoração pronta' },
  separar: { de: ['separado', 'montando', 'pronta'], quem: ['gestao', 'estoque', 'montagem'], texto: 'Voltou uma etapa' },
};
export async function avancarProducao(env, u, id, b) {
  const f = await env.DB.prepare(`
    SELECT f.id, f.nome, f.producao, f.status, f.pedido_id, f.cotacao_id, c.aprovado_em, c.status cot_status
    FROM fichas f LEFT JOIN cotacoes c ON c.id = f.cotacao_id
    WHERE f.id = ? AND f.natureza = 'orcamento' AND f.ativo = 1
  `).bind(id).first();
  if (!f) throw new Erro(404, 'Peça não encontrada.');

  // Fluxo direto da fila de Montagem (cotações aprovadas no Play OS)
  if (f.cotacao_id && !f.pedido_id) {
    if (!f.aprovado_em && f.cot_status !== 'lancada') throw new Erro(400, 'Só decorações aprovadas entram na fila de montagem.');
    if (f.cot_status === 'cancelada') throw new Erro(409, 'Esta decoração foi cancelada.');
    const permitidos = ['montagem', 'personalizacao', 'estoque', 'vendas', 'gestao'];
    if (!permitidos.includes(u.funcao)) throw new Erro(403, 'Sem acesso à fila de montagem.');
    const mapaCot = { fila: '', separar: '', montando: 'montando', pronta: 'pronta' };
    if (!(b.etapa in mapaCot)) throw new Erro(400, 'Etapa inválida.');
    const destino = mapaCot[b.etapa];
    await env.DB.prepare(`UPDATE fichas SET producao = ?, producao_por = ?, producao_em = datetime('now') WHERE id = ?`)
      .bind(destino, u.id, id).run();
    await registrar(env, u.id, 'producao', `ficha ${id}`, `${f.producao || 'fila'} → ${destino || 'fila'}`);
    return { ok: true, producao: destino };
  }

  const etapa = ETAPAS[b.etapa];
  if (!etapa) throw new Erro(400, 'Etapa inválida.');
  if (!etapa.quem.includes(u.funcao)) throw new Erro(403, 'Esta etapa é de outra função.');
  if (!['aprovado', 'lancado'].includes(f.status)) throw new Erro(400, 'Só decoração aprovada entra na produção.');
  let destino = b.etapa;
  if (b.etapa === 'separar') destino = { separado: 'separar', montando: 'separado', pronta: 'montando' }[f.producao];
  if (!etapa.de.includes(f.producao) || !destino) throw new Erro(409, 'A produção desta decoração já mudou. Abra de novo.');
  const r = await env.DB.prepare(`UPDATE fichas SET producao=?, producao_por=?, producao_em=datetime('now') WHERE id=? AND producao=?`).bind(destino, u.id, id, f.producao).run();
  if (r.meta.changes !== 1) throw new Erro(409, 'A produção desta decoração já mudou. Abra de novo.');
  await registrar(env, u.id, 'producao', `ficha ${id}`, `${f.producao} → ${destino}`);
  if (destino === 'separado') { try { await Est.baixarFicha(env, id); } catch (e) { console.error('baixa', e?.message || e); } }
  if (destino === 'pronta' && f.pedido_id) await talvezPronto(env, f.pedido_id);
  if (b.etapa === 'separar' && f.pedido_id) {
    await env.DB.prepare(`UPDATE pedidos SET status = 'montagem', pronto_em = NULL WHERE id = ? AND status = 'pronto'`).bind(f.pedido_id).run();
  }
  return { ok: true, producao: destino };
}

export async function arquivar(env, u, id) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const f = await env.DB.prepare(`SELECT f.natureza, p.status pedido_status, c.status cotacao_status FROM fichas f LEFT JOIN pedidos p ON p.id = f.pedido_id LEFT JOIN cotacoes c ON c.id = f.cotacao_id WHERE f.id = ?`).bind(id).first();
  if (!f) throw new Erro(404, 'Ficha não encontrada.');
  if (f.cotacao_status && f.cotacao_status !== 'aberta') throw new Erro(409, 'Esta cotação já virou pedido no Olist.');
  if (f.pedido_status && f.pedido_status !== 'rascunho') throw new Erro(409, 'O pedido desta decoração já foi para a separação.');
  await env.DB.prepare(`UPDATE fichas SET ativo = 0 WHERE id = ?`).bind(id).run();
  await registrar(env, u.id, 'ficha_arquivada', `ficha ${id}`, null);
  return { ok: true };
}

export async function olistAtualizado(env, u, id, b) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão registra o preço publicado no Olist.');
  const f = await env.DB.prepare(`SELECT * FROM fichas WHERE id = ?`).bind(id).first();
  if (!f || f.natureza !== 'modelo') throw new Erro(400, 'Só modelos têm preço no Olist.');
  const preco = b.preco != null ? round2(num(b.preco)) : (await calcular(env, f, await params(env))).preco;
  await env.DB.prepare(`UPDATE fichas SET preco_olist = ?, olist_sku = COALESCE(?, olist_sku) WHERE id = ?`).bind(preco, b.olist_sku || null, id).run();
  await registrar(env, u.id, 'preco_olist', `ficha ${id}`, preco);
  return { ok: true, preco_olist: preco };
}

export async function desatualizadas(env) {
  const [r, p] = await Promise.all([
    env.DB.prepare(`SELECT * FROM fichas WHERE ativo = 1 AND natureza = 'modelo'`).all(),
    params(env),
  ]);
  const calcs = await calcularEmLote(env, r.results, p);
  const out = [];
  for (const f of r.results) {
    const calc = calcs.get(f.id);
    if (desatualizado(f, calc.preco)) out.push({ id: f.id, nome: f.nome, olist_sku: f.olist_sku, preco_olist: f.preco_olist, preco_calculado: calc.preco });
  }
  return out;
}

// ---------- internos ----------
export async function calcular(env, f, p) {
  const map = await calcularEmLote(env, [f], p);
  return map.get(f.id);
}

async function itensComMaterial(env, itens) {
  if (!itens.length) return [];
  const ms = (await env.DB.prepare(`SELECT * FROM materiais WHERE id IN (${itens.map(() => '?').join(',')})`).bind(...itens.map((i) => i.material_id)).all()).results;
  const porId = new Map(ms.map((m) => [m.id, m]));
  return itens.filter((i) => porId.has(i.material_id)).map((i) => ({ ...porId.get(i.material_id), material_id: i.material_id, quantidade: i.quantidade, cor: i.cor }));
}

function normalizarItens(itens) {
  return (Array.isArray(itens) ? itens : [])
    .map((i) => ({ material_id: parseInt(i.material_id, 10), quantidade: round2(num(i.quantidade)), cor: String(i.cor || '').trim() || null }))
    .filter((i) => i.material_id > 0 && i.quantidade > 0);
}

function desatualizado(f, preco) {
  return f.natureza === 'modelo' && (f.preco_olist == null || Math.abs(f.preco_olist - preco) >= 0.01);
}

function semPreco(m) {
  const { pacote_preco, ...resto } = m;
  return resto;
}
function fichaSemPreco(f) {
  const { preco_olist, valor_final, aprovacao_preco, ...resto } = f;
  return resto;
}
function pick(o, ks) { return Object.fromEntries(ks.map((k) => [k, o[k]])); }

export async function talvezPronto(env, pedidoId) {
  if (!pedidoId) return;
  const falta = await env.DB.prepare(`SELECT count(*) n FROM fichas WHERE pedido_id = ? AND ativo = 1 AND (producao != 'pronta' OR pers_status = 'fazer')`).bind(pedidoId).first('n');
  if (!falta) await env.DB.prepare(`UPDATE pedidos SET status = 'pronto', pronto_em = datetime('now') WHERE id = ? AND status = 'montagem'`).bind(pedidoId).run();
}

export async function personalizacao(env, u, id, b) {
  const f = await env.DB.prepare(`
    SELECT f.id, f.personalizar, f.pers_status, f.pedido_id, f.cotacao_id, p.status pedido_status, c.aprovado_em, c.status cot_status
    FROM fichas f
    LEFT JOIN pedidos p ON p.id = f.pedido_id
    LEFT JOIN cotacoes c ON c.id = f.cotacao_id
    WHERE f.id = ? AND f.ativo = 1
  `).bind(id).first();
  if (!f) throw new Erro(404, 'Decoração não encontrada.');

  if (f.cotacao_id && !f.pedido_id) {
    if (!['personalizacao', 'montagem', 'gestao', 'vendas'].includes(u.funcao)) throw new Erro(403, 'Sem acesso à personalização.');
    if (!f.personalizar) throw new Erro(400, 'Esta peça não tem personalização.');
    if (!f.aprovado_em && f.cot_status !== 'lancada') throw new Erro(400, 'Só decorações aprovadas entram na personalização.');
    const novo = b.feita ? 'feita' : 'fazer';
    await env.DB.prepare(`UPDATE fichas SET pers_status = ?, pers_por = ?, pers_em = datetime('now') WHERE id = ?`).bind(novo, u.id, id).run();
    await registrar(env, u.id, 'personalizacao', `ficha ${id}`, novo);
    return { ok: true, pers_status: novo };
  }

  if (!['personalizacao', 'gestao'].includes(u.funcao)) throw new Erro(403, 'Sem acesso à personalização.');
  if (!f.pers_status || !f.pedido_id) throw new Erro(404, 'Esta decoração não tem personalização em pedido.');
  if (!['separacao', 'montagem', 'pronto'].includes(f.pedido_status)) throw new Erro(409, 'O pedido já saiu ou foi cancelado.');
  const novo = b.feita ? 'feita' : 'fazer';
  await env.DB.prepare(`UPDATE fichas SET pers_status = ?, pers_por = ?, pers_em = datetime('now') WHERE id = ?`).bind(novo, u.id, id).run();
  await registrar(env, u.id, 'personalizacao', `ficha ${id}`, novo);
  if (novo === 'feita') await talvezPronto(env, f.pedido_id);
  else await env.DB.prepare(`UPDATE pedidos SET status = 'montagem', pronto_em = NULL WHERE id = ? AND status = 'pronto'`).bind(f.pedido_id).run();
  return { ok: true, pers_status: novo };
}
