// Pedidos: a venda é feita e confirmada no Olist. O OS importa sozinho os pedidos confirmados
// que precisam de operação (gás ou decoração) e gerencia a custódia dos cilindros e a baixa de materiais.

import * as Olist from './olist.js';
import * as Cil from './cilindros.js';
import * as Fic from './fichas.js';
import * as Est from './estoque.js';
import { tokenAleatorio, registrar } from './acesso.js';
import { Erro, params, limparCacheParams } from './util.js';
import { hojeBR, situacaoTeste, num, round2, precoFicha, somarDias, volumeCilindro, semAcento } from './regras.js';

export const STATUS = ['rascunho', 'separacao', 'montagem', 'pronto', 'em_rota', 'entregue', 'cancelado'];
const ATIVOS = `('separacao','montagem','pronto','em_rota')`;
const MODOS = ['loja', 'casco', 'troca'];
const CODIGO_DECO = /PB-DEC-(\d+)/gi;
const CODIGO_COT = /PB-COT-(\d+)/gi;

export async function situacoesImportar(env) {
  const p = await params(env);
  return String(p.olist_situacoes || 'aprovado,preparando envio,faturado,pronto para envio').split(',').map(semAcento).filter(Boolean);
}

export async function sincronizar(env, uId = null) {
  if (!(await Olist.ligado(env))) return { ligado: false, novos: 0, cancelados: 0 };
  const db = env.DB;
  const quero = await situacoesImportar(env);
  const desde = somarDias(hojeBR(), -10).split('-').reverse().join('/');
  const [vRes, nRes] = await db.batch([
    db.prepare(`SELECT olist_id, situacao FROM olist_vistos`),
    db.prepare(`SELECT id, olist_id, status FROM pedidos WHERE olist_id IS NOT NULL`),
  ]);
  const vistos = new Map(vRes.results.map((x) => [x.olist_id, x.situacao]));
  const nossos = new Map(nRes.results.map((x) => [x.olist_id, x]));
  let novos = 0, cancelados = 0, ignorados = 0, pagina = 1, paginas = 1;
  const porSituacao = {};
  do {
    const r = await Olist.pesquisarPedidos(env, desde, pagina);
    paginas = r.paginas;
    for (const o of r.pedidos) {
      const sit = semAcento(o.situacao);
      porSituacao[o.situacao || '(sem situação)'] = (porSituacao[o.situacao || '(sem situação)'] || 0) + 1;
      const nosso = nossos.get(o.olist_id);
      if (nosso) {
        if (sit === 'cancelado' && !['entregue', 'cancelado'].includes(nosso.status)) { await cancelarInterno(env, uId, nosso.id, 'Cancelado no Olist'); cancelados++; }
        else await db.prepare(`UPDATE pedidos SET situacao_olist = ? WHERE id = ?`).bind(o.situacao, nosso.id).run();
        continue;
      }
      if (!quero.includes(sit)) continue;
      if (vistos.get(o.olist_id) === sit) continue;
      const res = await importarPorId(env, uId, o.olist_id, false);
      if (res.criado) novos++; else ignorados++;
    }
    pagina++;
  } while (pagina <= paginas && pagina <= 10);
  const leitura = { desde, por_situacao: porSituacao, novos, cancelados, ignorados };
  await db.batch([
    db.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('olist_ultima_sync', datetime('now'))`),
    db.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('olist_ultima_leitura', ?)`).bind(JSON.stringify(leitura)),
  ]);
  limparCacheParams();
  return { ligado: true, novos, cancelados, ignorados, por_situacao: porSituacao };
}

async function importarPorId(env, uId, olistId, forcar) {
  const db = env.DB;
  const ja = await db.prepare(`SELECT id FROM pedidos WHERE olist_id = ?`).bind(olistId).first('id');
  if (ja) return { id: ja, criado: false, ja_existia: true };
  const o = await Olist.obterPedido(env, olistId);
  const mapa = await mapaGas(env);
  const itens = o.itens.map((i) => {
    const cl = Olist.classificarItem(i.descricao);
    const tipoCil = mapa.get(i.olist_produto_id)?.cilindro_tipo || cl.cilindro_tipo || null;
    const ehGas = cl.tipo === 'gas' || (mapa.has(i.olist_produto_id) && mapa.get(i.olist_produto_id).modo !== 'm3');
    return { ...i, tipo: ehGas ? 'gas' : cl.tipo, cilindro_tipo: ehGas ? tipoCil : null };
  });
  const textoObs = `${o.obs || ''} ${o.obs_interna || ''} ${o.itens.map((i) => i.descricao).join(' ')}`;
  const codigos = new Set([...textoObs.matchAll(CODIGO_DECO)].map((m) => Number(m[1])));
  const cotacoes = [...new Set([...textoObs.matchAll(CODIGO_COT)].map((m) => Number(m[1])))];
  const cotAbertas = cotacoes.length ? (await db.prepare(`SELECT id FROM cotacoes WHERE status = 'aberta' AND ativo = 1 AND id IN (${cotacoes.map(() => '?').join(',')})`).bind(...cotacoes).all()).results.map((x) => x.id) : [];
  if (cotAbertas.length) for (const x of (await db.prepare(`SELECT id FROM fichas WHERE ativo = 1 AND pedido_id IS NULL AND cotacao_id IN (${cotAbertas.map(() => '?').join(',')})`).bind(...cotAbertas).all()).results) codigos.add(x.id);
  const decos = codigos.size ? (await db.prepare(`SELECT id FROM fichas WHERE natureza = 'orcamento' AND ativo = 1 AND pedido_id IS NULL AND id IN (${[...codigos].map(() => '?').join(',')})`).bind(...codigos).all()).results.map((x) => x.id) : [];
  const temGas = itens.some((i) => i.tipo === 'gas');
  const entrega = o.tem_endereco_entrega || /entrega|propri|motoboy/.test(semAcento(o.forma_envio));
  const temDeco = decos.length > 0 || itens.some((i) => i.tipo === 'decoracao');
  const relevante = forcar || temGas || temDeco;
  const motivo = relevante ? null : `Sem gás nem decoração. Itens: ${o.itens.map((i) => `${Number(i.quantidade)} × ${i.descricao}`).join('; ').slice(0, 400)}`;
  await db.prepare(`INSERT OR REPLACE INTO olist_vistos (olist_id, numero, situacao, relevante, motivo, visto_em) VALUES (?,?,?,?,?, datetime('now'))`).bind(olistId, o.numero, semAcento(o.situacao), relevante ? 1 : 0, motivo).run();
  if (!relevante) return { criado: false };

  const clienteId = await clienteDoPedido(env, o.cliente);
  const r = await db.prepare(`INSERT INTO pedidos (olist_id, numero, cliente_id, vendedor_olist, status, saida, data_saida, endereco, obs, total_olist, situacao_olist, data_pedido, origem, enviado_em)
    VALUES (?,?,?,?, 'separacao', ?,?,?,?,?,?,?, 'olist', datetime('now'))`)
    .bind(o.olist_id, o.numero, clienteId, o.vendedor, entrega ? 'entrega' : 'retirada', o.data_prevista || hojeBR(), entrega ? o.endereco_entrega : null, o.obs, o.total, o.situacao, o.data_pedido).run();
  const id = r.meta.last_row_id;
  await gravarItens(env, id, clienteId, itens, mapa);
  if (decos.length) {
    await db.prepare(`UPDATE fichas SET pedido_id = ?, cliente_id = COALESCE(cliente_id, ?), producao = COALESCE(NULLIF(producao, ''), 'separar'), pers_status = CASE WHEN COALESCE(personalizar, '') != '' THEN 'fazer' ELSE '' END, status = 'lancado', pedido_olist = ? WHERE id IN (${decos.map(() => '?').join(',')})`)
      .bind(id, clienteId, o.numero, ...decos).run();
    if (cotAbertas.length) await db.prepare(`UPDATE cotacoes SET status = 'lancada', pedido_id = ?, pedido_olist = ?, atualizado_em = datetime('now') WHERE id IN (${cotAbertas.map(() => '?').join(',')})`).bind(id, o.numero, ...cotAbertas).run();
    for (const f of decos) { try { await Est.baixarFicha(env, f); } catch (e) { console.error('baixa', e?.message || e); } }
  }
  await registrar(env, uId, 'pedido_importado', `pedido ${id}`, `Olist ${o.numero}${decos.length ? ` · decoração ${decos.map((x) => 'PB-DEC-' + x).join(', ')}` : ''}`);
  return { id, criado: true };
}

async function mapaGas(env) {
  return new Map((await env.DB.prepare(`SELECT * FROM gas_produtos`).all()).results.map((x) => [x.olist_produto_id, x]));
}
async function precoLista(env, olistProdutoId, mapa) {
  if (!olistProdutoId) return null;
  const m = mapa.get(olistProdutoId);
  if (m && m.preco_lista != null && m.preco_em && m.preco_em >= somarDias(hojeBR(), -1)) return num(m.preco_lista);
  try {
    const pr = await Olist.obterProduto(env, olistProdutoId);
    await env.DB.prepare(`INSERT INTO gas_produtos (olist_produto_id, cilindro_tipo, nome, preco_lista, preco_em) VALUES (?,?,?,?, date('now'))
      ON CONFLICT(olist_produto_id) DO UPDATE SET nome = COALESCE(excluded.nome, gas_produtos.nome), preco_lista = excluded.preco_lista, preco_em = excluded.preco_em`).bind(olistProdutoId, m?.cilindro_tipo || null, pr.nome, pr.preco).run();
    return pr.preco;
  } catch { return null; }
}

async function gravarItens(env, id, clienteId, itens, mapa) {
  const db = env.DB;
  const comEle = new Map((await db.prepare(`SELECT tipo, count(*) n FROM cilindros WHERE cliente_id = ? AND local = 'cliente' AND propriedade = 'play' GROUP BY tipo`).bind(clienteId).all()).results.map((x) => [x.tipo, x.n]));
  for (const i of itens) {
    const lista = i.tipo === 'gas' ? await precoLista(env, i.olist_produto_id, mapa) : null;
    const modo = i.tipo === 'gas' ? ((comEle.get(i.cilindro_tipo) || 0) > 0 ? 'troca' : 'loja') : null;
    const r = await db.prepare(`INSERT INTO pedido_itens (pedido_id, olist_produto_id, codigo, descricao, unidade, quantidade, valor_unitario, preco_tabela, tipo, cilindro_tipo, modo_gas, ordem)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, i.olist_produto_id, i.codigo, i.descricao, i.unidade, i.quantidade, i.valor_unitario, lista, i.tipo, i.cilindro_tipo, modo, i.ordem).run();
    if (i.tipo === 'gas') {
      const ops = [];
      const qtd = Math.max(1, Math.round(num(i.quantidade)));
      let trocas = Math.min(qtd, comEle.get(i.cilindro_tipo) || 0);
      for (let k = 1; k <= qtd; k++) { ops.push(db.prepare(`INSERT INTO pedido_cilindros (pedido_id, item_id, seq, modo) VALUES (?,?,?,?)`).bind(id, r.meta.last_row_id, k, trocas > 0 ? 'troca' : 'loja')); trocas--; }
      await db.batch(ops);
    }
  }
}

export async function importar(env, u, numero) {
  if (['montagem', 'personalizacao'].includes(u.funcao)) throw new Erro(403, 'Sem acesso.');
  numero = String(numero || '').trim();
  if (!numero) throw new Erro(400, 'Digite o nº do pedido do Olist.');
  const achado = await Olist.buscarPedido(env, numero);
  if (!achado) throw new Erro(404, `Pedido ${numero} não encontrado no Olist.`);
  if (semAcento(achado.situacao) === 'cancelado') throw new Erro(409, `O pedido ${numero} está cancelado no Olist.`);
  const r = await importarPorId(env, u.id, achado.olist_id, true);
  return { id: r.id, ja_existia: !!r.ja_existia };
}

export async function atualizarDoOlist(env, u, id) {
  if (['montagem', 'personalizacao'].includes(u.funcao)) throw new Erro(403, 'Sem acesso.');
  const p = await pegar(env, id);
  if (!p.olist_id) throw new Erro(400, 'Este pedido não veio do Olist.');
  if (p.status !== 'separacao') throw new Erro(409, 'Só dá para atualizar antes de concluir a separação.');
  const separados = await env.DB.prepare(`SELECT count(*) n FROM pedido_cilindros WHERE pedido_id = ? AND cilindro_id IS NOT NULL`).bind(id).first('n');
  if (separados) throw new Erro(409, 'Já há cilindro separado neste pedido. Tire os cilindros da separação antes de atualizar.');
  const o = await Olist.obterPedido(env, p.olist_id);
  if (semAcento(o.situacao) === 'cancelado') { await cancelarInterno(env, u.id, id, 'Cancelado no Olist'); return { ok: true, cancelado: true }; }
  const mapa = await mapaGas(env);
  const antigos = (await env.DB.prepare(`SELECT * FROM pedido_itens WHERE pedido_id = ?`).bind(id).all()).results;
  const itens = o.itens.map((i) => {
    const cl = Olist.classificarItem(i.descricao);
    const antes = antigos.find((a) => a.olist_produto_id && a.olist_produto_id === i.olist_produto_id);
    const ehGas = antes ? antes.tipo === 'gas' : (cl.tipo === 'gas' || mapa.has(i.olist_produto_id));
    return { ...i, tipo: ehGas ? 'gas' : (antes?.tipo || cl.tipo), cilindro_tipo: ehGas ? (antes?.cilindro_tipo || mapa.get(i.olist_produto_id)?.cilindro_tipo || cl.cilindro_tipo || null) : null };
  });
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM pedido_cilindros WHERE pedido_id = ?`).bind(id),
    env.DB.prepare(`DELETE FROM pedido_itens WHERE pedido_id = ?`).bind(id),
    env.DB.prepare(`UPDATE pedidos SET situacao_olist = ?, total_olist = ?, obs = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(o.situacao, o.total, o.obs, id),
  ]);
  await gravarItens(env, id, p.cliente_id, itens, mapa);
  await registrar(env, u.id, 'pedido_atualizado', `pedido ${id}`, `Olist ${o.numero}`);
  return { ok: true };
}

async function clienteDoPedido(env, c) {
  const db = env.DB;
  let id = c.documento ? await db.prepare(`SELECT id FROM clientes WHERE documento = ?`).bind(c.documento).first('id') : null;
  if (!id && c.nome) id = await db.prepare(`SELECT id FROM clientes WHERE lower(nome) = lower(?)`).bind(c.nome).first('id');
  if (id) {
    await db.prepare(`UPDATE clientes SET nome=?, telefone=COALESCE(?, telefone), documento=COALESCE(?, documento) WHERE id=?`).bind(c.nome, c.telefone, c.documento, id).run();
    return id;
  }
  const tipo = c.documento && c.documento.length === 14 ? 'empresa' : 'consumidor';
  const r = await db.prepare(`INSERT INTO clientes (nome, documento, telefone, tipo) VALUES (?,?,?,?)`).bind(c.nome || 'Cliente sem nome', c.documento, c.telefone, tipo).run();
  return r.meta.last_row_id;
}

export async function listar(env, u, q) {
  const where = [];
  const bind = [];
  const st = q.get('status');
  if (st === 'abertos') where.push(`p.status IN ${ATIVOS}`);
  else if (st) { where.push('p.status = ?'); bind.push(st); }
  if (q.get('q')) { where.push('(p.numero LIKE ? OR c.nome LIKE ?)'); bind.push(`%${q.get('q')}%`, `%${q.get('q')}%`); }
  const r = await env.DB.prepare(`SELECT p.*, c.nome cliente_nome, c.telefone cliente_telefone,
      (SELECT count(*) FROM pedido_itens i WHERE i.pedido_id = p.id AND i.tipo = 'gas') tem_gas,
      (SELECT count(*) FROM fichas f WHERE f.pedido_id = p.id AND f.ativo = 1) tem_deco,
      (SELECT count(*) FROM fichas f WHERE f.pedido_id = p.id AND f.ativo = 1 AND f.pers_status = 'fazer') tem_pers
    FROM pedidos p LEFT JOIN clientes c ON c.id = p.cliente_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY CASE p.status WHEN 'separacao' THEN 1 WHEN 'montagem' THEN 2 WHEN 'pronto' THEN 3 WHEN 'em_rota' THEN 4 WHEN 'rascunho' THEN 6 ELSE 5 END,
      COALESCE(p.data_saida,'9999'), COALESCE(p.hora_saida,'99'), p.id DESC LIMIT 200`).bind(...bind).all();
  return r.results.map((p) => semValores(p, u));
}

export async function detalhe(env, u, id) {
  const db = env.DB;
  const lote = await db.batch([
    db.prepare(`SELECT p.*, c.nome cliente_nome, c.telefone cliente_telefone, c.documento cliente_documento
      FROM pedidos p LEFT JOIN clientes c ON c.id = p.cliente_id WHERE p.id = ?`).bind(id),
    db.prepare(`SELECT i.*, t.nome tipo_nome, t.m3 FROM pedido_itens i LEFT JOIN cilindro_tipos t ON t.codigo = i.cilindro_tipo WHERE i.pedido_id = ? ORDER BY i.ordem`).bind(id),
    db.prepare(`SELECT pc.*, c.codigo, c.numero_gravado, c.local, c.gas, c.validade_teste, v.codigo volta_codigo, us.nome separado_nome, i.cilindro_tipo, i.descricao,
        k.termo_token, k.termo_aceite_em
      FROM pedido_cilindros pc JOIN pedido_itens i ON i.id = pc.item_id LEFT JOIN cilindros c ON c.id = pc.cilindro_id LEFT JOIN cilindros v ON v.id = pc.volta_cilindro_id
      LEFT JOIN usuarios us ON us.id = pc.separado_por LEFT JOIN comodatos k ON k.id = pc.comodato_id WHERE pc.pedido_id = ? ORDER BY pc.item_id, pc.seq`).bind(id),
    db.prepare(`SELECT chave, valor FROM parametros`),
    db.prepare(`SELECT f.*, COALESCE(e.preco, 0) entrega_preco FROM fichas f LEFT JOIN entregas e ON e.id = f.entrega_id WHERE f.pedido_id = ? AND f.ativo = 1 ORDER BY f.id`).bind(id),
    db.prepare(`SELECT i.ficha_id, i.material_id, i.quantidade, i.cor, m.nome, m.categoria, m.unidade, m.pacote_qtd, m.pacote_preco, m.aplica_perda
      FROM ficha_itens i JOIN materiais m ON m.id = i.material_id JOIN fichas f ON f.id = i.ficha_id WHERE f.pedido_id = ? AND f.ativo = 1 ORDER BY i.ficha_id, i.ordem`).bind(id),
    db.prepare(`SELECT c.codigo, c.tipo, k.entregue_em, k.dias_livres, k.prorrogacao_dias FROM cilindros c LEFT JOIN comodatos k ON k.cilindro_id = c.id AND k.status = 'aberto'
      WHERE c.local = 'cliente' AND c.propriedade = 'play' AND c.cliente_id = (SELECT cliente_id FROM pedidos WHERE id = ?) ORDER BY c.tipo, c.codigo`).bind(id),
    db.prepare(`SELECT f.id, f.nome, f.valor_final FROM fichas f WHERE f.natureza = 'orcamento' AND f.ativo = 1 AND f.pedido_id IS NULL AND f.status != 'cancelado' AND (f.cliente_id IS NULL OR f.cliente_id = (SELECT cliente_id FROM pedidos WHERE id = ?)) ORDER BY f.id DESC LIMIT 20`).bind(id),
  ]);
  const R = lote.map((x) => x.results);
  const p = R[0][0];
  if (!p) throw new Erro(404, 'Pedido não encontrado.');
  const p0 = Object.fromEntries(R[3].map((x) => [x.chave, x.valor]));
  const fichas = R[4].map((f) => {
    const calc = precoFicha(R[5].filter((x) => x.ficha_id === f.id), f.minutos, f.entrega_preco || 0, p0);
    const lista = calc.linhas.map((l) => ({ nome: l.nome, quantidade: l.quantidade, unidade: l.unidade, cor: l.cor, categoria: l.categoria }));
    const { entrega_preco, ...ff } = f;
    return u.precos ? { ...ff, preco_calculado: calc.preco, materiais: lista } : { id: f.id, nome: f.nome, tipo: f.tipo, medidas: f.medidas, descricao: f.descricao, minutos: f.minutos, producao: f.producao, personalizar: f.personalizar, pers_status: f.pers_status, foto: f.foto_ref || f.foto, materiais: lista };
  });
  const hoje = hojeBR();
  const doCliente = R[6].map((c) => {
    if (!c.entregue_em) return { codigo: c.codigo, tipo: c.tipo };
    const lim = somarDias(c.entregue_em, num(c.dias_livres) + num(c.prorrogacao_dias));
    return { codigo: c.codigo, tipo: c.tipo, limite: lim, atrasado: lim < hoje };
  });
  const out = {
    pedido: semValores(p, u),
    itens: R[1].map((i) => u.precos ? i : (({ valor_unitario, preco_tabela, ...r }) => r)(i)),
    cilindros: R[2], decoracoes: fichas, cilindros_do_cliente: doCliente,
    orcamentos_do_cliente: u.precos ? R[7] : [],
  };
  out.pendencias = pendencias(out);
  return out;
}

function pendencias(d) {
  const out = [];
  for (const i of d.itens.filter((x) => x.tipo === 'gas')) if (!i.cilindro_tipo) out.push(`Diga o tamanho do cilindro de "${i.descricao}".`);
  if (d.itens.some((x) => x.tipo === 'decoracao') && !d.decoracoes.length) out.push('O pedido tem decoração no Olist, mas nenhum orçamento ligado.');
  if (d.pedido.saida === 'entrega' && !d.pedido.endereco) out.push('Informe o endereço de entrega.');
  return out;
}

function semValores(p, u) {
  if (u.precos) return p;
  const { total_olist, ...r } = p;
  return r;
}

export async function salvarSaida(env, u, id, b) {
  if (['montagem', 'personalizacao'].includes(u.funcao)) throw new Erro(403, 'Sem acesso.');
  const p = await pegar(env, id);
  if (['entregue', 'cancelado'].includes(p.status)) throw new Erro(409, 'Este pedido já foi encerrado.');
  if (p.status === 'em_rota' && b.saida === 'retirada') throw new Erro(409, 'O pedido já saiu para entrega.');
  const saida = b.saida === 'entrega' ? 'entrega' : 'retirada';
  await env.DB.prepare(`UPDATE pedidos SET saida=?, data_saida=COALESCE(?, data_saida), hora_saida=?, endereco=?, obs=COALESCE(?, obs), atualizado_em=datetime('now') WHERE id=?`)
    .bind(saida, b.data_saida || null, b.hora_saida || null, saida === 'entrega' ? (String(b.endereco || '').trim() || p.endereco) : p.endereco, b.obs != null ? String(b.obs).trim() : null, id).run();
  return { ok: true };
}

export async function definirModo(env, u, id, b) {
  if (!['estoque', 'gestao'].includes(u.funcao)) throw new Erro(403, 'A separação é do estoque.');
  const p = await pegar(env, id);
  if (p.status !== 'separacao') throw new Erro(409, 'Este pedido não está em separação.');
  if (!MODOS.includes(b.modo)) throw new Erro(400, 'Escolha: cilindro da loja, troca ou casco do cliente.');
  const r = await env.DB.prepare(`UPDATE pedido_cilindros SET modo = ? WHERE id = ? AND pedido_id = ? AND cilindro_id IS NULL`).bind(b.modo, b.linha_id, id).run();
  if (r.meta.changes !== 1) throw new Erro(409, 'Tire o cilindro desta linha antes de mudar como ele sai.');
  return { ok: true };
}

export async function definirTamanho(env, u, id, itemId, b) {
  if (!['estoque', 'gestao', 'vendas'].includes(u.funcao)) throw new Erro(403, 'Sem acesso.');
  const p = await pegar(env, id);
  if (p.status !== 'separacao') throw new Erro(409, 'Este pedido não está em separação.');
  const t = await env.DB.prepare(`SELECT codigo FROM cilindro_tipos WHERE codigo = ?`).bind(b.cilindro_tipo).first();
  if (!t) throw new Erro(400, 'Tamanho inválido.');
  const it = await env.DB.prepare(`SELECT * FROM pedido_itens WHERE id = ? AND pedido_id = ? AND tipo = 'gas'`).bind(itemId, id).first();
  if (!it) throw new Erro(404, 'Item não encontrado.');
  const ocupado = await env.DB.prepare(`SELECT count(*) n FROM pedido_cilindros WHERE item_id = ? AND cilindro_id IS NOT NULL`).bind(itemId).first('n');
  if (ocupado) throw new Erro(409, 'Já há cilindro separado neste item.');
  await env.DB.prepare(`UPDATE pedido_itens SET cilindro_tipo = ? WHERE id = ?`).bind(t.codigo, itemId).run();
  if (it.olist_produto_id) await env.DB.prepare(`INSERT INTO gas_produtos (olist_produto_id, cilindro_tipo, nome) VALUES (?,?,?) ON CONFLICT(olist_produto_id) DO UPDATE SET cilindro_tipo = excluded.cilindro_tipo`).bind(it.olist_produto_id, t.codigo, it.descricao).run();
  return { ok: true };
}

export async function naoEhGas(env, u, id, itemId) {
  if (!['estoque', 'gestao'].includes(u.funcao)) throw new Erro(403, 'Sem acesso.');
  const p = await pegar(env, id);
  if (p.status !== 'separacao') throw new Erro(409, 'Este pedido não está em separação.');
  const ocupado = await env.DB.prepare(`SELECT count(*) n FROM pedido_cilindros WHERE item_id = ? AND cilindro_id IS NOT NULL`).bind(itemId).first('n');
  if (ocupado) throw new Erro(409, 'Já há cilindro separado neste item.');
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM pedido_cilindros WHERE item_id = ? AND pedido_id = ?`).bind(itemId, id),
    env.DB.prepare(`UPDATE pedido_itens SET tipo = 'produto', cilindro_tipo = NULL, modo_gas = NULL WHERE id = ? AND pedido_id = ?`).bind(itemId, id),
  ]);
  return { ok: true };
}

export async function cancelar(env, u, id) {
  if (!u.gestao) throw new Erro(403, 'Cancele no Olist: o pedido é cancelado aqui sozinho. Só a gestão cancela direto aqui.');
  const p = await pegar(env, id);
  if (['entregue', 'cancelado'].includes(p.status)) throw new Erro(409, 'Este pedido não pode mais ser cancelado.');
  await cancelarInterno(env, u.id, id, 'Cancelado pela gestão');
  return { ok: true };
}

async function cancelarInterno(env, uId, id, motivo) {
  try { await Est.estornarPedido(env, id); } catch (e) { console.error('estorno', e?.message || e); }
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM pedido_cilindros WHERE pedido_id = ? AND entregue_em IS NULL`).bind(id),
    env.DB.prepare(`UPDATE fichas SET producao = '', pers_status = '', pedido_id = NULL, status = 'aprovado' WHERE pedido_id = ?`).bind(id),
    env.DB.prepare(`UPDATE cotacoes SET status = 'aberta', pedido_id = NULL, pedido_olist = NULL, atualizado_em = datetime('now') WHERE pedido_id = ? AND status = 'lancada'`).bind(id),
    env.DB.prepare(`UPDATE pedidos SET status='cancelado', atualizado_em=datetime('now') WHERE id=?`).bind(id),
  ]);
  await registrar(env, uId, 'pedido_cancelado', `pedido ${id}`, motivo);
}

export async function alocar(env, u, id, b) {
  if (!['estoque', 'gestao'].includes(u.funcao)) throw new Erro(403, 'A separação é do estoque.');
  const p = await pegar(env, id);
  if (p.status !== 'separacao') throw new Erro(409, 'Este pedido não está em separação.');
  const l = await env.DB.prepare(`SELECT pc.*, i.cilindro_tipo FROM pedido_cilindros pc JOIN pedido_itens i ON i.id = pc.item_id WHERE pc.id = ? AND pc.pedido_id = ?`).bind(b.linha_id, id).first();
  if (!l) throw new Erro(404, 'Linha do pedido não encontrada.');
  if (!l.cilindro_tipo && !b.limpar) throw new Erro(400, 'Diga primeiro o tamanho do cilindro deste item.');
  if (b.limpar) {
    await env.DB.prepare(`UPDATE pedido_cilindros SET cilindro_id = NULL, separado_por = NULL, separado_em = NULL WHERE id = ?`).bind(l.id).run();
    return { ok: true };
  }
  let c;
  if (l.modo === 'casco') {
    const numero = String(b.numero_gravado || '').trim();
    if (!numero) throw new Erro(400, 'Digite o nº gravado no casco do cliente.');
    c = await env.DB.prepare(`SELECT * FROM cilindros WHERE propriedade = 'cliente' AND dono_cliente_id = ? AND numero_gravado = ? AND local != 'baixado'`).bind(p.cliente_id, numero).first();
    const validade = b.validade_teste || c?.validade_teste || null;
    if (!validade) throw new Erro(400, 'Informe a validade do teste gravada no casco.');
    if (situacaoTeste(validade) === 'vencido') throw new Erro(400, 'Teste do casco vencido: não encher. Avise a vendedora para oferecer um cilindro da loja.');
    if (!c) {
      const r = await Cil.criar(env, u, { tipo: l.cilindro_tipo, propriedade: 'cliente', dono_cliente_id: p.cliente_id, numero_gravado: numero, validade_teste: validade, gas: 'vazio' });
      c = await env.DB.prepare(`SELECT * FROM cilindros WHERE codigo = ?`).bind(r.criados[0]).first();
    } else {
      if (c.local === 'cliente') await Cil.casco(env, u, c.codigo, { acao: 'receber', pedido_olist: p.numero });
      await env.DB.prepare(`UPDATE cilindros SET validade_teste = ? WHERE id = ?`).bind(validade, c.id).run();
    }
    await Cil.encher(env, u, c.codigo, { pedido_olist: p.numero });
  } else {
    const codigo = String(b.codigo || '').trim().toUpperCase();
    c = await env.DB.prepare(`SELECT * FROM cilindros WHERE codigo = ? OR (numero_gravado = ? AND propriedade = 'play')`).bind(codigo, String(b.codigo || '').trim()).first();
    if (!c) throw new Erro(404, `Cilindro ${codigo} não encontrado.`);
    if (c.propriedade !== 'play') throw new Erro(400, `${c.codigo} não é da Play Balão.`);
    if (c.tipo !== l.cilindro_tipo) throw new Erro(400, `${c.codigo} é ${c.tipo}; este pedido pede ${l.cilindro_tipo}.`);
    if (c.local === 'conferir') throw new Erro(400, `${c.codigo} ainda está a conferir no inventário. Confira antes.`);
    if (c.local !== 'loja') throw new Erro(400, `${c.codigo} não está na loja.`);
    if (c.gas !== 'cheio') throw new Erro(400, `${c.codigo} não está cheio. Encha antes de separar.`);
    if (situacaoTeste(c.validade_teste) === 'vencido') throw new Erro(400, `${c.codigo} está com o teste vencido.`);
    const reservado = await reservaAtiva(env, c.id, l.id);
    if (reservado) throw new Erro(409, `${c.codigo} já está separado para o pedido ${reservado}.`);
  }
  try {
    await env.DB.prepare(`UPDATE pedido_cilindros SET cilindro_id = ?, separado_por = ?, separado_em = datetime('now') WHERE id = ?`).bind(c.id, u.id, l.id).run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message || e))) throw new Erro(409, `${c.codigo} acabou de ser separado para outro pedido.`);
    throw e;
  }
  return { ok: true, codigo: c.codigo };
}

export async function reservaAtiva(env, cilindroId, exceptoLinha = 0) {
  return await env.DB.prepare(`SELECT p.numero FROM pedido_cilindros pc JOIN pedidos p ON p.id = pc.pedido_id
    WHERE pc.cilindro_id = ? AND pc.id != ? AND p.status IN ${ATIVOS} AND pc.entregue_em IS NULL`).bind(cilindroId, exceptoLinha).first('numero');
}

export async function marcarItem(env, u, id, itemId, b) {
  if (!['estoque', 'gestao'].includes(u.funcao)) throw new Erro(403, 'A separação é do estoque.');
  const p = await pegar(env, id);
  if (p.status !== 'separacao') throw new Erro(409, 'Este pedido não está em separação.');
  await env.DB.prepare(`UPDATE pedido_itens SET separado = ? WHERE id = ? AND pedido_id = ?`).bind(b.separado ? 1 : 0, itemId, id).run();
  return { ok: true };
}

export async function concluirSeparacao(env, u, id) {
  if (!['estoque', 'gestao'].includes(u.funcao)) throw new Erro(403, 'A separação é do estoque.');
  const p = await pegar(env, id);
  if (p.status !== 'separacao') throw new Erro(409, 'Este pedido não está em separação.');
  const [fCil, fDeco, fCont] = await env.DB.batch([
    env.DB.prepare(`SELECT count(*) n FROM pedido_cilindros WHERE pedido_id = ? AND cilindro_id IS NULL`).bind(id),
    env.DB.prepare(`SELECT count(*) n FROM fichas WHERE pedido_id = ? AND ativo = 1`).bind(id),
    env.DB.prepare(`SELECT count(*) n FROM pedido_cilindros WHERE pedido_id = ? AND modo IN ('loja','troca')`).bind(id),
  ]);
  const faltaCil = fCil.results[0]?.n || 0;
  if (faltaCil) throw new Erro(400, `Falta dizer qual cilindro sai em ${faltaCil} linha(s).`);
  const deco = fDeco.results[0]?.n || 0;
  const comContrato = fCont.results[0]?.n || 0;
  let token = p.termo_token;
  if (comContrato && !token) {
    token = tokenAleatorio(16);
    await env.DB.prepare(`UPDATE pedidos SET termo_token = ? WHERE id = ?`).bind(token, id).run();
  }
  await env.DB.batch([
    env.DB.prepare(`UPDATE fichas SET producao = 'separado', producao_por = ?, producao_em = datetime('now') WHERE pedido_id = ? AND ativo = 1 AND producao = 'separar'`).bind(u.id, id),
    env.DB.prepare(`UPDATE pedidos SET status = 'pronto', pronto_em = datetime('now'), atualizado_em = datetime('now') WHERE id = ?`).bind(id),
  ]);
  await registrar(env, u.id, 'separacao_concluida', `pedido ${id}`, null);
  if (deco) {
    try { await Est.baixarPedido(env, id); } catch (e) { console.error('baixa', e?.message || e); }
  }
  return { ok: true, status: 'pronto', termo_token: comContrato ? token : null };
}

export async function conferirMontagem(env, pedidoId) {
  return Fic.talvezPronto(env, pedidoId);
}

export async function saiu(env, u, id) {
  if (!['entrega', 'gestao', 'estoque', 'vendas'].includes(u.funcao)) throw new Erro(403, 'Sem acesso.');
  const p = await pegar(env, id);
  if (p.status !== 'pronto' || p.saida !== 'entrega') throw new Erro(409, 'Só pedido pronto e com entrega sai para a rota.');
  await env.DB.prepare(`UPDATE pedidos SET status = 'em_rota', saiu_em = datetime('now') WHERE id = ? AND status = 'pronto'`).bind(id).run();
  await registrar(env, u.id, 'pedido_saiu', `pedido ${id}`, null);
  return { ok: true };
}

export async function entregue(env, u, id, b) {
  const p = await pegar(env, id);
  if (!((p.status === 'pronto' && p.saida === 'retirada') || p.status === 'em_rota' || (p.status === 'pronto' && u.gestao))) {
    throw new Erro(409, p.saida === 'entrega' && p.status === 'pronto' ? 'Marque "Saiu para entrega" antes.' : 'Este pedido ainda não está pronto.');
  }
  const data = b.data || hojeBR();
  const voltas = b.voltas || {};
  const linhas = (await env.DB.prepare(`SELECT pc.*, c.codigo FROM pedido_cilindros pc JOIN cilindros c ON c.id = pc.cilindro_id WHERE pc.pedido_id = ? AND pc.entregue_em IS NULL ORDER BY pc.id`).bind(id).all()).results;
  const usados = new Set();
  for (const l of linhas) {
    if (l.modo !== 'troca' || l.volta_cilindro_id) continue;
    const v = String(voltas[l.id] || '').trim().toUpperCase();
    if (!v) throw new Erro(400, `Diga qual cilindro vazio voltou na troca do ${l.codigo}.`);
    if (usados.has(v)) throw new Erro(400, `${v} foi informado em duas trocas.`);
    usados.add(v);
    const cv = await env.DB.prepare(`SELECT * FROM cilindros WHERE codigo = ?`).bind(v).first();
    if (!cv) throw new Erro(400, `${v} não existe.`);
    if (cv.local === 'cliente' && cv.cliente_id === p.cliente_id) continue;
    const voltou = await ultimaDevolucao(env, cv.id, p.cliente_id);
    if (!voltou) throw new Erro(400, `${v} não está com este cliente.`);
  }
  for (const l of linhas) {
    if (l.modo === 'casco') {
      await Cil.casco(env, u, l.codigo, { acao: 'devolver', pedido_olist: p.numero });
      await env.DB.prepare(`UPDATE pedido_cilindros SET entregue_em = datetime('now') WHERE id = ?`).bind(l.id).run();
      continue;
    }
    let trocaDe = null;
    if (l.modo === 'troca') {
      if (l.volta_cilindro_id) {
        trocaDe = await ultimaDevolucao(env, l.volta_cilindro_id, p.cliente_id);
      } else {
        const v = String(voltas[l.id]).trim().toUpperCase();
        const cv = await env.DB.prepare(`SELECT id, local, cliente_id FROM cilindros WHERE codigo = ?`).bind(v).first();
        if (cv.local === 'cliente' && cv.cliente_id === p.cliente_id) trocaDe = (await Cil.devolver(env, u, v, { devolvido_em: data, gas: 'vazio', troca: true })).comodato_id;
        else trocaDe = await ultimaDevolucao(env, cv.id, p.cliente_id);
        await env.DB.prepare(`UPDATE pedido_cilindros SET volta_cilindro_id = ? WHERE id = ?`).bind(cv.id, l.id).run();
      }
    }
    const jaSaiu = await env.DB.prepare(`SELECT k.id FROM comodatos k JOIN cilindros c ON c.id = k.cilindro_id WHERE k.cilindro_id = ? AND k.status = 'aberto' AND k.cliente_id = ? AND c.local = 'cliente'`).bind(l.cilindro_id, p.cliente_id).first('id');
    const r = jaSaiu ? { comodato_id: jaSaiu } : await Cil.entregar(env, u, l.codigo, { cliente_id: p.cliente_id, pedido_olist: p.numero, entregue_em: data, troca_de: trocaDe }, { pedido: true });
    await env.DB.prepare(`UPDATE pedido_cilindros SET comodato_id = ?, entregue_em = datetime('now') WHERE id = ?`).bind(r.comodato_id, l.id).run();
    if (p.termo_aceite_em) await env.DB.prepare(`UPDATE comodatos SET termo_aceite_em = ?, termo_aceite_nome = ?, termo_aceite_doc = ?, termo_aceite_ip = ?, termo_texto = ? WHERE id = ? AND termo_aceite_em IS NULL`)
      .bind(p.termo_aceite_em, p.termo_aceite_nome, p.termo_aceite_doc, p.termo_aceite_ip, p.termo_texto, r.comodato_id).run();
  }
  await env.DB.batch([
    env.DB.prepare(`UPDATE pedidos SET status = 'entregue', entregue_em = datetime('now') WHERE id = ?`).bind(id),
    env.DB.prepare(`UPDATE fichas SET status = 'lancado' WHERE pedido_id = ? AND ativo = 1`).bind(id),
  ]);
  await registrar(env, u.id, p.saida === 'retirada' ? 'pedido_retirado' : 'pedido_entregue', `pedido ${id}`, null);
  const contratos = (await env.DB.prepare(`SELECT c.codigo, k.termo_token FROM pedido_cilindros pc JOIN comodatos k ON k.id = pc.comodato_id JOIN cilindros c ON c.id = pc.cilindro_id WHERE pc.pedido_id = ?`).bind(id).all()).results;
  return { ok: true, contratos };
}

async function ultimaDevolucao(env, cilindroId, clienteId) {
  return env.DB.prepare(`SELECT k.id FROM comodatos k JOIN cilindros c ON c.id = k.cilindro_id
    WHERE k.cilindro_id = ? AND k.cliente_id = ? AND k.status = 'encerrado' AND c.local = 'loja'
      AND k.id = (SELECT max(id) FROM comodatos WHERE cilindro_id = k.cilindro_id)
      AND NOT EXISTS (SELECT 1 FROM comodatos n WHERE n.troca_de = k.id)`).bind(cilindroId, clienteId).first('id');
}

export async function valorDecoracao(env, u, fichaId, b, calcular) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const f = await env.DB.prepare(`SELECT * FROM fichas WHERE id = ?`).bind(fichaId).first();
  if (!f) throw new Erro(404, 'Decoração não encontrada.');
  const preco = await calcular(f);
  const valor = round2(num(b.valor_final));
  if (!(valor > 0)) throw new Erro(400, 'Informe o valor.');
  const desconto = preco > 0 ? (1 - valor / preco) * 100 : 0;
  await env.DB.prepare(`UPDATE fichas SET valor_final = ?, aprovacao = '', aprovacao_preco = ?, status = CASE WHEN status IN ('rascunho','enviado') THEN 'aprovado' ELSE status END, atualizado_em = datetime('now') WHERE id = ?`)
    .bind(valor, preco, fichaId).run();
  await registrar(env, u.id, 'valor_decoracao', `ficha ${fichaId}`, `${valor} (calculado ${preco}, desconto ${desconto.toFixed(1)}%)`);
  return { ok: true, desconto: round2(desconto), preco };
}

export async function textoOlist(env, u, fichaId, calcular) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const f = await env.DB.prepare(`SELECT f.*, c.nome cliente_nome FROM fichas f LEFT JOIN clientes c ON c.id = f.cliente_id WHERE f.id = ? AND f.natureza = 'orcamento' AND f.ativo = 1`).bind(fichaId).first();
  if (!f) throw new Erro(404, 'Orçamento não encontrado.');
  const valor = f.valor_final != null ? num(f.valor_final) : await calcular(f);
  const br = (d) => d ? String(d).slice(0, 10).split('-').reverse().join('/') : '';
  const reais = (v) => 'R$ ' + num(v).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const texto = [`PB-DEC-${f.id} · Decoração: ${f.nome}`, f.medidas ? `Medidas: ${f.medidas}` : null, f.cliente_nome ? `Cliente: ${f.cliente_nome}` : null,
    f.data_evento ? `Evento: ${br(f.data_evento)}` : null, f.personalizar ? `Personalização: ${f.personalizar}` : null, f.descricao ? `Detalhes: ${f.descricao}` : null, `Valor da decoração: ${reais(valor)}`].filter(Boolean).join('\n');
  return { codigo: `PB-DEC-${f.id}`, valor, texto };
}

export async function vincularDecoracao(env, u, pedidoId, fichaId) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const p = await pegar(env, pedidoId);
  if (p.status !== 'separacao') throw new Erro(409, 'Só dá para ligar a decoração enquanto o pedido está na separação.');
  const r = await env.DB.prepare(`UPDATE fichas SET pedido_id = ?, cliente_id = COALESCE(cliente_id, ?), producao = COALESCE(NULLIF(producao, ''), 'separar'), pers_status = CASE WHEN COALESCE(personalizar, '') != '' THEN 'fazer' ELSE '' END, status = 'lancado', pedido_olist = ? WHERE id = ? AND natureza = 'orcamento' AND ativo = 1 AND pedido_id IS NULL`)
    .bind(pedidoId, p.cliente_id, p.numero, fichaId).run();
  if (r.meta.changes !== 1) throw new Erro(409, 'Este orçamento não está disponível para ligar.');
  try { await Est.baixarFicha(env, fichaId); } catch (e) { console.error('baixa', e?.message || e); }
  await registrar(env, u.id, 'decoracao_ligada', `pedido ${pedidoId}`, `ficha ${fichaId}`);
  return { ok: true };
}

export async function filaEstoque(env, u) {
  return listar(env, u, new URLSearchParams('status=separacao'));
}

export async function filaExpedicao(env, u) {
  const [prontos, rota] = await Promise.all([
    listar(env, u, new URLSearchParams('status=pronto')),
    listar(env, u, new URLSearchParams('status=em_rota')),
  ]);
  return { retirar: prontos.filter((p) => p.saida === 'retirada'), entregar: prontos.filter((p) => p.saida === 'entrega'), em_rota: rota };
}

async function pegar(env, id) {
  const p = await env.DB.prepare(`SELECT * FROM pedidos WHERE id = ?`).bind(id).first();
  if (!p) throw new Erro(404, 'Pedido não encontrado.');
  return p;
}

// Disponibilidade por tamanho + m³ total (exposta agora para Vendas, Estoque e Gestão!).
export async function disponibilidade(env) {
  const hoje = hojeBR();
  const [tRes, a, b, c] = await env.DB.batch([
    env.DB.prepare(`SELECT codigo, nome, m3, ordem FROM cilindro_tipos ORDER BY ordem`),
    env.DB.prepare(`SELECT id, tipo, local, gas, gas_m3, validade_teste FROM cilindros WHERE propriedade = 'play' AND local IN ('loja','cliente')`),
    env.DB.prepare(`SELECT pc.cilindro_id FROM pedido_cilindros pc JOIN pedidos pe ON pe.id = pc.pedido_id
      WHERE pc.cilindro_id IS NOT NULL AND pc.entregue_em IS NULL AND pe.status IN ('separacao','montagem','pronto','em_rota')`),
    env.DB.prepare(`SELECT i.cilindro_tipo t, count(*) n FROM pedido_cilindros pc JOIN pedido_itens i ON i.id = pc.item_id JOIN pedidos pe ON pe.id = pc.pedido_id
      WHERE pc.cilindro_id IS NULL AND pc.modo != 'casco' AND pe.status = 'separacao' GROUP BY i.cilindro_tipo`),
  ]);
  const tipos = tRes.results;
  const cil = a.results, reserv = new Set(b.results.map((x) => x.cilindro_id)), falta = c.results;
  const out = {};
  for (const t of tipos) out[t.codigo] = { tipo: t.codigo, nome: t.nome, m3: num(t.m3), cheios: 0, parciais: 0, vazios: 0, comprometidos: 0, na_rua: 0, m3_disponivel: 0 };
  for (const x of cil) {
    const o = out[x.tipo];
    if (!o) continue;
    if (x.local === 'cliente') o.na_rua++;
    else if (reserv.has(x.id)) o.comprometidos++;
    else if (situacaoTeste(x.validade_teste, hoje) === 'vencido') continue;
    else if (x.gas === 'cheio') { o.cheios++; o.m3_disponivel = round2(o.m3_disponivel + volumeCilindro(x, o.m3)); }
    else if (x.gas === 'parcial') { o.parciais++; o.m3_disponivel = round2(o.m3_disponivel + volumeCilindro(x, o.m3)); }
    else o.vazios++;
  }
  for (const f of falta) {
    const o = out[f.t];
    if (!o) continue;
    o.comprometidos += f.n;
    o.cheios = Math.max(0, o.cheios - f.n);
  }
  return tipos.map((t) => out[t.codigo]);
}

export async function termoDados(env, token) {
  const p = await env.DB.prepare(`SELECT pe.*, cl.nome cliente_nome, cl.documento FROM pedidos pe JOIN clientes cl ON cl.id = pe.cliente_id WHERE pe.termo_token = ?`).bind(token).first();
  if (!p) return null;
  if (p.status === 'cancelado' && !p.termo_aceite_em) return null;
  const [cilRes, par] = await Promise.all([
    env.DB.prepare(`SELECT c.codigo, t.nome tipo_nome FROM pedido_cilindros pc JOIN cilindros c ON c.id = pc.cilindro_id JOIN cilindro_tipos t ON t.codigo = c.tipo
      WHERE pc.pedido_id = ? AND pc.modo IN ('loja','troca') ORDER BY c.codigo`).bind(p.id).all(),
    params(env),
  ]);
  const cil = cilRes.results;
  const br = (d) => d ? String(d).slice(0, 10).split('-').reverse().join('/') : '';
  const entrega = p.data_saida || hojeBR();
  const lista = cil.map((c) => `${c.codigo} (${c.tipo_nome})`).join(', ');
  const texto = (par.termo_texto || '').replace(/\{(\w+)\}/g, (_, k) => ({
    cliente: p.cliente_nome, documento: p.documento || 'documento não informado', codigo: lista, tipo: cil.length > 1 ? `${cil.length} cilindros` : (cil[0]?.tipo_nome || ''),
    pedido: p.numero || '—', entregue_em: br(entrega), dias_livres: par.dias_livres, limite: br(somarDias(entrega, num(par.dias_livres))),
    diaria: num(par.diaria).toFixed(2).replace('.', ','),
  })[k] ?? '');
  return { k: { codigo: lista, tipo_nome: cil.length > 1 ? `${cil.length} cilindros` : (cil[0]?.tipo_nome || ''), cliente_nome: p.cliente_nome, entregue_em: entrega, pedido_olist: p.numero,
    termo_aceite_em: p.termo_aceite_em, termo_aceite_nome: p.termo_aceite_nome, termo_aceite_doc: p.termo_aceite_doc, termo_aceite_ip: p.termo_aceite_ip }, texto: p.termo_texto || texto };
}

export async function aceitarTermo(env, token, b, ip) {
  const nome = String(b.nome || '').trim();
  if (nome.length < 3 || !b.aceito) throw new Erro(400, 'Escreva seu nome completo e marque que leu e concorda.');
  const doc = String(b.documento || '').trim() || null;
  const d = await termoDados(env, token);
  if (!d) throw new Erro(409, 'Este contrato não vale mais (pedido cancelado).');
  const r = await env.DB.prepare(`UPDATE pedidos SET termo_aceite_em = datetime('now'), termo_aceite_nome = ?, termo_aceite_doc = ?, termo_aceite_ip = ?, termo_texto = ? WHERE termo_token = ? AND termo_aceite_em IS NULL AND status != 'cancelado'`).bind(nome, doc, ip, d.texto, token).run();
  if (r.meta.changes !== 1) throw new Erro(409, 'Este contrato já foi aceito ou não existe.');
  const p = await env.DB.prepare(`SELECT * FROM pedidos WHERE termo_token = ?`).bind(token).first();
  await env.DB.prepare(`UPDATE comodatos SET termo_aceite_em = ?, termo_aceite_nome = ?, termo_aceite_doc = ?, termo_aceite_ip = ?, termo_texto = ?
    WHERE termo_aceite_em IS NULL AND id IN (SELECT comodato_id FROM pedido_cilindros WHERE pedido_id = ? AND comodato_id IS NOT NULL)`).bind(p.termo_aceite_em, nome, doc, ip, d.texto, p.id).run();
  await registrar(env, null, 'contrato_aceito', `pedido ${p.id}`, `Aceito por ${nome}`);
  return { ok: true };
}
