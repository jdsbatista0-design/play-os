// Gestor → Olist: leva o cadastro e o estoque do sistema antigo (Gestor) para o Olist, produto por produto.
import { Erro, limparCacheParams } from './util.js';
import { registrar } from './acesso.js';
import * as Olist from './olist.js';

const PAUSA_MS = 2200;
const MAX_TENTATIVAS = 3;

let garantido = false;
export async function garantir(env) {
  if (garantido) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS gestor_itens (
      codigo TEXT PRIMARY KEY, nome TEXT, unidade TEXT, custo REAL, preco REAL, saldo REAL, minimo REAL, maximo REAL,
      localizacao TEXT, ncm TEXT, cest TEXT, origem TEXT, gtin TEXT, peso REAL, altura REAL, largura REAL, comprimento REAL,
      marca TEXT, fornecedor TEXT, descricao_cpl TEXT, obs TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS olist_produtos (
      olist_id TEXT PRIMARY KEY, codigo TEXT, nome TEXT, preco REAL, custo REAL, unidade TEXT, situacao TEXT, tipo_variacao TEXT)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS olist_produtos_codigo ON olist_produtos(codigo)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS gestor_sync (
      codigo TEXT PRIMARY KEY, olist_id TEXT, nome_olist TEXT,
      estado TEXT NOT NULL DEFAULT 'ler',
      cadastro TEXT, saldo_olist REAL, saldo_novo REAL, estoque TEXT,
      backup TEXT, ausentes TEXT, tentativas INTEGER NOT NULL DEFAULT 0, erro TEXT, feito_em TEXT,
      atualizado_em TEXT NOT NULL DEFAULT (datetime('now')))`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS gestor_sync_estado ON gestor_sync(estado)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS gestor_sync_fila ON gestor_sync(estado, codigo)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS gestor_sync_fila_estoque ON gestor_sync(estoque, codigo)`),
  ]);
  garantido = true;
}

const lerParam = (env, k) => env.DB.prepare(`SELECT valor FROM parametros WHERE chave = ?`).bind(k).first('valor');
const gravarParam = async (env, k, v) => { await env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, String(v)).run(); limparCacheParams(); };
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (v) => { const x = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(x) ? x : 0; };
const texto = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const digitos = (v) => String(v ?? '').replace(/\D/g, '');
const lista = (v, chave) => (Array.isArray(v) ? v.map((x) => (x && x[chave]) || x).filter(Boolean) : []);
const UNIDADES = { UNI: 'UN', UND: 'UN', UNID: 'UN', PC: 'PC', PCT: 'PCT', M3: 'M3' };
const unidade = (u) => { const s = texto(u).toUpperCase(); return UNIDADES[s] || s; };

const CAMPOS = [
  ['nome', (g) => texto(g.nome), 'texto'],
  ['unidade', (g) => unidade(g.unidade), 'texto'],
  ['preco', (g) => num(g.preco), 'numero'],
  ['preco_custo', (g) => num(g.custo), 'numero'],
  ['ncm', (g) => digitos(g.ncm), 'digitos'],
  ['cest', (g) => digitos(g.cest), 'digitos'],
  ['origem', (g) => texto(g.origem), 'texto'],
  ['gtin', (g) => digitos(g.gtin), 'digitos'],
  ['peso_bruto', (g) => num(g.peso), 'numero'],
  ['alturaEmbalagem', (g) => num(g.altura), 'numero'],
  ['larguraEmbalagem', (g) => num(g.largura), 'numero'],
  ['comprimentoEmbalagem', (g) => num(g.comprimento), 'numero'],
  ['estoque_minimo', (g) => num(g.minimo), 'numero'],
  ['estoque_maximo', (g) => num(g.maximo), 'numero'],
  ['localizacao', (g) => texto(g.localizacao), 'texto'],
  ['marca', (g) => texto(g.marca), 'texto'],
  ['descricao_complementar', (g) => texto(g.descricao_cpl), 'texto'],
  ['obs', (g) => texto(g.obs), 'texto'],
];

function igual(tipo, a, b) {
  if (tipo === 'numero') return Math.abs(num(a) - num(b)) < 0.005;
  if (tipo === 'digitos') return digitos(a) === digitos(b);
  return texto(a).toUpperCase() === texto(b).toUpperCase();
}
const vazio = (tipo, v) => (tipo === 'numero' ? num(v) === 0 : texto(v) === '' || /^[_.\s-]*$/.test(String(v)));

export function diferencas(prodOlist, g) {
  const mud = {}, ausentes = [];
  for (const [campo, valor, tipo] of CAMPOS) {
    const novo = valor(g);
    if (vazio(tipo, novo)) continue;
    if (!(campo in prodOlist)) { ausentes.push(campo); continue; }
    if (!igual(tipo, prodOlist[campo], novo)) mud[campo] = [prodOlist[campo] ?? null, novo];
  }
  return { mud, ausentes };
}

export async function rodar(env, { orcamento = 24, prazoMs = 54000 } = {}) {
  await garantir(env);
  const fase = (await lerParam(env, 'gestor_fase')) || 'parado';
  if (!['listar', 'comparar', 'aplicar', 'desfazer'].includes(fase)) return { fase };
  if (!(await Olist.ligado(env))) return { fase, desligado: true };
  const agora = Date.now();
  const trava = Number(await lerParam(env, 'gestor_trava')) || 0;
  if (agora - trava < 90000) return { fase, ocupado: true };
  await gravarParam(env, 'gestor_trava', agora);
  const inicio = Date.now();
  let consultas = 0;
  const pode = () => consultas < orcamento && Date.now() - inicio < prazoMs;
  let proxima = 0;
  const chamar = async (serv, p) => { const t = Date.now(); if (t < proxima) await dormir(proxima - t); proxima = Math.max(t, proxima) + PAUSA_MS; consultas++; return Olist.chamar(env, serv, p); };
  try {
    let f = fase;
    while (pode()) {
      if (f === 'listar') f = await passoListar(env, chamar);
      else if (f === 'comparar') f = await passoComparar(env, chamar);
      else if (f === 'aplicar') f = await passoAplicar(env, chamar, 'mudar', 'feito');
      else if (f === 'desfazer') f = await passoAplicar(env, chamar, 'feito', 'desfeito');
      else break;
      if (f !== fase) { await gravarParam(env, 'gestor_fase', f); if (!['comparar', 'aplicar', 'desfazer'].includes(f)) break; }
    }
    return { fase: f, consultas };
  } catch (e) {
    if (e.status === 429) return { fase, consultas, limite: true };
    await gravarParam(env, 'gestor_ultimo_erro', `${new Date().toISOString()} ${e.message || e}`);
    throw e;
  } finally {
    await gravarParam(env, 'gestor_trava', 0);
  }
}

async function passoListar(env, chamar) {
  const pagina = Number(await lerParam(env, 'gestor_pagina')) || 1;
  const ret = await chamar('produtos.pesquisa.php', { pesquisa: '', pagina });
  const ps = ret.vazio ? [] : lista(ret.produtos, 'produto');
  if (ps.length) {
    await env.DB.batch(ps.map((p) => env.DB.prepare(`INSERT OR REPLACE INTO olist_produtos (olist_id, codigo, nome, preco, custo, unidade, situacao, tipo_variacao) VALUES (?,?,?,?,?,?,?,?)`)
      .bind(String(p.id), texto(p.codigo) || null, texto(p.nome), num(p.preco), num(p.preco_custo), texto(p.unidade), texto(p.situacao), texto(p.tipoVariacao))));
  }
  const paginas = Number(ret.numero_paginas || 1);
  if (!ps.length || pagina >= paginas) {
    await gravarParam(env, 'gestor_pagina', 1);
    await casar(env);
    return 'comparar';
  }
  await gravarParam(env, 'gestor_pagina', pagina + 1);
  return 'listar';
}

async function casar(env) {
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO gestor_sync (codigo, estado) SELECT codigo, 'ler' FROM gestor_itens`),
    env.DB.prepare(`UPDATE gestor_sync SET olist_id = (SELECT o.olist_id FROM olist_produtos o WHERE o.codigo = gestor_sync.codigo),
      nome_olist = (SELECT o.nome FROM olist_produtos o WHERE o.codigo = gestor_sync.codigo) WHERE estado = 'ler'`),
    env.DB.prepare(`UPDATE gestor_sync SET estado = 'duplicado' WHERE estado = 'ler' AND (SELECT count(*) FROM olist_produtos o WHERE o.codigo = gestor_sync.codigo) > 1`),
    env.DB.prepare(`UPDATE gestor_sync SET estado = 'sem_olist' WHERE estado = 'ler' AND olist_id IS NULL`),
    env.DB.prepare(`UPDATE gestor_sync SET estado = 'pulado', erro = 'produto com variação no Olist' WHERE estado = 'ler'
      AND (SELECT tipo_variacao FROM olist_produtos o WHERE o.olist_id = gestor_sync.olist_id) IN ('P','V')`),
  ]);
}

async function passoComparar(env, chamar) {
  const s = await env.DB.prepare(`SELECT * FROM gestor_sync INDEXED BY gestor_sync_fila WHERE estado = 'ler' AND tentativas < ${MAX_TENTATIVAS} ORDER BY estado, codigo LIMIT 1`).first();
  if (!s) return (await lerParam(env, 'gestor_auto')) === 'sim' ? 'aplicar' : 'aguardando';
  await env.DB.prepare(`UPDATE gestor_sync SET tentativas = tentativas + 1 WHERE codigo = ?`).bind(s.codigo).run();
  const g = await env.DB.prepare(`SELECT * FROM gestor_itens WHERE codigo = ?`).bind(s.codigo).first();
  try {
    const [ret, est] = await Promise.all([chamar('produto.obter.php', { id: s.olist_id }), chamar('produto.obter.estoque.php', { id: s.olist_id })]);
    const p = ret.produto;
    if (!p) throw new Error('produto não veio do Olist');
    if (p.classe_produto === 'K' || (Array.isArray(p.variacoes) && p.variacoes.length)) {
      await env.DB.prepare(`UPDATE gestor_sync SET estado = 'pulado', erro = 'kit ou variação', backup = ?, atualizado_em = datetime('now') WHERE codigo = ?`).bind(JSON.stringify(p), s.codigo).run();
      return 'comparar';
    }
    const saldoOlist = est.produto && est.produto.saldo != null ? num(est.produto.saldo) : null;
    const { mud, ausentes } = diferencas(p, g);
    const saldoNovo = num(g.saldo);
    let estoque = 'igual';
    if (saldoOlist == null) estoque = 'sem_leitura';
    else if (saldoNovo < 0) estoque = 'negativo_no_gestor';
    else if (Math.abs(saldoOlist - saldoNovo) >= 0.0001) estoque = 'mudar';
    const muda = Object.keys(mud).length > 0;
    await env.DB.prepare(`UPDATE gestor_sync SET estado = ?, cadastro = ?, saldo_olist = ?, saldo_novo = ?, estoque = ?, backup = ?, ausentes = ?, erro = NULL, atualizado_em = datetime('now') WHERE codigo = ?`)
      .bind(muda ? 'mudar' : 'igual', JSON.stringify(mud), saldoOlist, saldoNovo, estoque, JSON.stringify(p), ausentes.join(',') || null, s.codigo).run();
  } catch (e) {
    if (e.status === 429) throw e;
    await env.DB.prepare(`UPDATE gestor_sync SET erro = ?, estado = CASE WHEN tentativas >= ${MAX_TENTATIVAS} THEN 'erro' ELSE 'ler' END WHERE codigo = ?`).bind(String(e.message || e).slice(0, 300), s.codigo).run();
  }
  return 'comparar';
}

const NAO_ENVIAR = new Set(['variacoes', 'idProdutoPai', 'preco_custo_medio', 'categoria', 'anexos', 'imagens_externas', 'kit', 'mapeamentos']);
export function montarAlteracao(backup, mud, volta = false) {
  const p = { sequencia: 1 };
  for (const [k, v] of Object.entries(backup)) if (!NAO_ENVIAR.has(k) && (v === null || ['string', 'number', 'boolean'].includes(typeof v))) p[k] = v;
  for (const [campo, [antes, depois]] of Object.entries(mud)) p[campo] = volta ? antes : depois;
  return { produtos: [{ produto: p }] };
}

async function passoAplicar(env, chamar, de, para) {
  const volta = de === 'feito';
  const limite = Number(await lerParam(env, 'gestor_limite')) || 0;
  if (limite && !volta) {
    const feitos = await env.DB.prepare(`SELECT count(*) n FROM gestor_sync WHERE estado = 'feito' OR estoque = 'feito'`).first('n');
    if (feitos >= limite) return 'aguardando';
  }
  const estoqueLiberado = volta || (await lerParam(env, 'gestor_estoque')) === 'sim';
  let s = await env.DB.prepare(`SELECT * FROM gestor_sync INDEXED BY gestor_sync_fila WHERE estado = ? AND tentativas < ${MAX_TENTATIVAS + 3} ORDER BY estado, codigo LIMIT 1`).bind(de).first();
  let parte = 'cadastro';
  if (!s && estoqueLiberado) {
    s = await env.DB.prepare(`SELECT * FROM gestor_sync INDEXED BY gestor_sync_fila_estoque WHERE estoque = ? AND tentativas < ${MAX_TENTATIVAS + 3} ORDER BY estoque, codigo LIMIT 1`).bind(de).first();
    parte = 'estoque';
  }
  if (!s) return volta ? 'parado' : 'fim';
  await env.DB.prepare(`UPDATE gestor_sync SET tentativas = tentativas + 1 WHERE codigo = ?`).bind(s.codigo).run();
  try {
    if (parte === 'cadastro') {
      const mud = JSON.parse(s.cadastro || '{}');
      const ret = await chamar('produto.alterar.php', { produto: JSON.stringify(montarAlteracao(JSON.parse(s.backup || '{}'), mud, volta)) });
      const reg = (Array.isArray(ret.registros) ? ret.registros : []).map((x) => x.registro || x)[0] || {};
      if (reg.status === 'Erro') throw new Error(`Olist recusou: ${(reg.erros || []).map((x) => x.erro || x).join('; ')}`);
      await env.DB.prepare(`UPDATE gestor_sync SET estado = ?, erro = NULL, tentativas = 0, feito_em = datetime('now'), atualizado_em = datetime('now') WHERE codigo = ?`).bind(para, s.codigo).run();
    } else {
      const qtd = volta ? s.saldo_olist : s.saldo_novo;
      const r = await Olist.lancarEstoque(env, s.olist_id, 'B', qtd, volta ? 'Desfeito: saldo de antes do Gestor' : 'Saldo do Gestor (29/11)');
      if (r.saldo != null && Math.abs(r.saldo - qtd) > 0.001) throw new Error(`saldo ficou ${r.saldo}, esperado ${qtd}`);
      await env.DB.prepare(`UPDATE gestor_sync SET estoque = ?, erro = NULL, tentativas = 0, feito_em = datetime('now'), atualizado_em = datetime('now') WHERE codigo = ?`).bind(para, s.codigo).run();
    }
  } catch (e) {
    if (e.status === 429) throw e;
    await env.DB.prepare(`UPDATE gestor_sync SET erro = ?, atualizado_em = datetime('now') WHERE codigo = ?`).bind(`${parte}: ${String(e.message || e)}`.slice(0, 300), s.codigo).run();
  }
  return volta ? 'desfazer' : 'aplicar';
}

export async function resumo(env, u) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão.');
  await garantir(env);
  const lote = await env.DB.batch([
    env.DB.prepare(`SELECT chave, valor FROM parametros WHERE chave IN ('gestor_fase','gestor_estoque','gestor_ultimo_erro')`),
    env.DB.prepare(`SELECT estado, count(*) n FROM gestor_sync GROUP BY estado`),
    env.DB.prepare(`SELECT j.key campo, count(*) n FROM gestor_sync s, json_each(s.cadastro) j WHERE s.estado IN ('mudar','feito') GROUP BY j.key ORDER BY n DESC`),
    env.DB.prepare(`SELECT estoque, count(*) n, SUM(saldo_novo - saldo_olist) dif FROM gestor_sync WHERE estoque IS NOT NULL GROUP BY estoque`),
    env.DB.prepare(`SELECT codigo, nome_olist, erro FROM gestor_sync WHERE erro IS NOT NULL ORDER BY atualizado_em DESC LIMIT 15`),
    env.DB.prepare(`SELECT count(*) n FROM gestor_itens`),
    env.DB.prepare(`SELECT count(*) n FROM olist_produtos`),
  ]);
  const ps = Object.fromEntries(lote[0].results.map((x) => [x.chave, x.valor]));
  return {
    fase: ps.gestor_fase || 'parado',
    estoque_liberado: ps.gestor_estoque === 'sim',
    itens_gestor: lote[5].results[0]?.n || 0,
    produtos_olist: lote[6].results[0]?.n || 0,
    estados: lote[1].results,
    campos: lote[2].results,
    estoque: lote[3].results,
    erros: lote[4].results,
    ultimo_erro: ps.gestor_ultimo_erro || null,
  };
}

export async function amostra(env, u, estado) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão.');
  return (await env.DB.prepare(`SELECT codigo, nome_olist, cadastro, saldo_olist, saldo_novo, estoque, erro FROM gestor_sync WHERE estado = ? ORDER BY codigo LIMIT 50`).bind(estado).all()).results
    .map((r) => ({ ...r, cadastro: JSON.parse(r.cadastro || '{}') }));
}

const TRANSICOES = { listar: ['parado', 'fim', 'aguardando'], aplicar: ['aguardando'], desfazer: ['fim', 'aguardando', 'parado'], parado: ['listar', 'comparar', 'aplicar', 'desfazer', 'aguardando'] };
export async function mudarFase(env, u, fase) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão.');
  const atual = (await lerParam(env, 'gestor_fase')) || 'parado';
  if (!TRANSICOES[fase] || !TRANSICOES[fase].includes(atual)) throw new Erro(409, `Não dá para ir de "${atual}" para "${fase}".`);
  if (fase === 'listar') await env.DB.batch([env.DB.prepare(`DELETE FROM olist_produtos`), env.DB.prepare(`DELETE FROM gestor_sync`)]);
  if (fase === 'aplicar') await gravarParam(env, 'gestor_limite', 0);
  await gravarParam(env, 'gestor_fase', fase);
  await registrar(env, u.id, 'gestor_olist', null, `${atual} → ${fase}`);
  return { fase };
}
