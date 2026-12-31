// Produtos numa busca só (catálogo + lista completa trazida do Gestor) e reajuste de preços em massa.
// Todo reajuste mostra antes/depois, fica registrado como lote e pode ser desfeito.
import { Erro } from './util.js';
import { registrar, pode } from './acesso.js';
import { num, round2 } from './regras.js';

export function categoriaDoNome(nome = '') {
  const n = String(nome).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  if (/^GAS\b|^CILINDRO/.test(n)) return 'gas';
  if (/^LOCACAO|^FRETE|^TAXA/.test(n)) return 'servico';
  if (/^(BALAO|ANAGRAN|BOLHA|CONWIN)/.test(n)) return /BUBBLE|BOLHA/.test(n) ? 'bubble' : /METALIZADO|FOIL|MICROFOIL|ANAGRAN|CONWIN/.test(n) ? 'metalizado' : /LATEX|LISO|PEROLADO|CANDY|NEON/.test(n) ? 'latex' : 'balao';
  return 'acessorio';
}
const CATEGORIAS = { latex: 'Látex', metalizado: 'Metalizados', bubble: 'Bubble e bolhas', balao: 'Outros balões', acessorio: 'Acessórios', gas: 'Gás hélio', servico: 'Locação e serviços' };
const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// A lista fica um minuto na memória: a busca da vendedora não relê 6 mil linhas do banco a cada palavra.
const cache = new WeakMap();
async function listaGestor(env, fresca = false) {
  const c = cache.get(env.DB);
  if (!fresca && c && Date.now() - c.em < 60000) return c.linhas;
  const linhas = (await env.DB.prepare(`SELECT codigo, nome, unidade, custo, preco, preco_especial, saldo, marca, gtin, localizacao FROM gestor_itens`).all()).results || [];
  // Categoria, números e texto de busca ficam prontos: cada busca só compara, sem refazer a conta de 6 mil nomes.
  for (const r of linhas) {
    Object.assign(r, { categoria: categoriaDoNome(r.nome), preco: num(r.preco), preco_especial: num(r.preco_especial), custo: num(r.custo), saldo: num(r.saldo) });
    Object.defineProperty(r, 'alvo', { value: semAcento(`${r.codigo} ${r.nome} ${r.marca} ${r.gtin}`) });
  }
  cache.set(env.DB, { em: Date.now(), linhas });
  return linhas;
}
// Busca por palavras em qualquer ordem, sem depender de acento. O volume (6 mil itens) cabe numa leitura.
async function filtrar(env, f = {}, fresca = true) {
  const palavras = semAcento(f.q).split(/\s+/).filter(Boolean);
  const rows = await listaGestor(env, fresca);
  return rows.filter((r) => {
    if (f.categoria && r.categoria !== f.categoria) return false;
    if (f.marca && semAcento(r.marca) !== semAcento(f.marca)) return false;
    if (f.com_saldo && !(r.saldo > 0)) return false;
    if (f.margem_abaixo && !(r.preco > 0 && r.custo > 0 && (1 - r.custo / r.preco) * 100 < num(f.margem_abaixo))) return false;
    return palavras.every((p) => r.alvo.includes(p));
  }).map((r) => ({ ...r }));
}
const margem = (preco, custo) => (preco > 0 && custo > 0 ? round2((1 - custo / preco) * 100) : null);

export async function buscarProdutos(env, u, q) {
  if (!pode(u, 'vendas_criar') && !pode(u, 'vendas_ver') && !u?.gestao) throw new Erro(403, 'Sem permissão para consultar produtos.');
  const f = { q: q.get('q'), categoria: q.get('categoria'), com_saldo: q.get('com_saldo') === '1' };
  const custos = pode(u, 'ver_custos'), limite = Math.min(100, num(q.get('limite')) || 40);
  const lista = (await filtrar(env, f, false)).filter((r) => r.categoria !== 'gas').sort((a, b) => (b.saldo > 0) - (a.saldo > 0) || a.nome.localeCompare(b.nome));
  // Saldo do Play OS (já descontado o reservado) quando o material está no estoque; senão, o da lista do Gestor.
  const pagina = lista.slice(0, limite);
  if (pagina.length) {
    const e = new Map(((await env.DB.prepare(`SELECT sku, (saldo_unidades - reservado_unidades) / MAX(1, qtd_por_embalagem) s FROM estoque_itens WHERE ativo = 1 AND sistema_origem = 'gestor' AND sku IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(pagina.map((r) => r.codigo))).all()).results || []).map((x) => [x.sku, x.s]));
    for (const r of pagina) if (e.has(r.codigo)) r.saldo = Math.floor(e.get(r.codigo) * 10) / 10;
  }
  return { total: lista.length, itens: pagina.map((r) => ({ codigo: r.codigo, nome: r.nome, unidade: r.unidade, marca: r.marca, localizacao: r.localizacao, preco: r.preco, preco_especial: r.preco_especial || null, saldo: r.saldo, categoria: r.categoria, categoria_nome: CATEGORIAS[r.categoria], ...(custos ? { custo: r.custo, margem_pct: margem(r.preco, r.custo) } : {}) })), categorias: CATEGORIAS };
}
export const produtoGestor = async (env, codigo) => {
  const r = await env.DB.prepare(`SELECT codigo, nome, unidade, custo, preco, saldo, marca FROM gestor_itens WHERE codigo = ?`).bind(String(codigo || '').trim()).first();
  return r ? { ...r, categoria: categoriaDoNome(r.nome) } : null;
};

function novoPreco(r, a) {
  const v = num(a.valor);
  let p = a.tipo === 'pct' ? r.preco * (1 + v / 100) : a.tipo === 'valor' ? r.preco + v : r.custo > 0 ? r.custo / (1 - v / 100) : null;
  if (p == null || !(p > 0)) return null;
  if (a.arredondar === '90') p = Math.max(0.9, Math.ceil(round2(p - 0.9)) + 0.9);
  if (a.arredondar === '10') p = Math.ceil(round2(p * 10)) / 10;
  return round2(p);
}
async function calcular(env, u, b) {
  if (!u?.gestao) throw new Erro(403, 'Só a gestão reajusta preços.');
  const a = b.ajuste || {}, v = Number(a.valor);
  if (!['pct', 'valor', 'margem'].includes(a.tipo) || !Number.isFinite(v)) throw new Erro(400, 'Escolha o tipo de reajuste e o valor.');
  if (a.tipo === 'margem' && (v <= 0 || v >= 90)) throw new Erro(400, 'A margem desejada vai de 1% a 89%.');
  if (a.tipo === 'pct' && (v < -50 || v > 200 || v === 0)) throw new Erro(400, 'O reajuste vai de -50% a 200%.');
  const lista = await filtrar(env, b.filtro || {}), itens = [], fora = { sem_preco: 0, sem_custo: 0, sem_mudanca: 0, abaixo_custo: 0 };
  // Cada produto tem dois preços. O reajuste vale para os dois, a não ser que a gestão escolha um só.
  const quais = a.tabela === 'final' ? ['final'] : a.tabela === 'especial' ? ['especial'] : ['final', 'especial'];
  const linhas = lista.flatMap((x) => quais.filter((t) => t === 'final' || x.preco_especial > 0).map((t) => ({ ...x, tabela: t, preco: t === 'final' ? x.preco : x.preco_especial })));
  for (const r of linhas) {
    if (!(r.preco > 0) && a.tipo !== 'margem') { fora.sem_preco++; continue; }
    const p = novoPreco(r, a);
    if (p == null) { fora.sem_custo++; continue; }
    if (a.tipo === 'margem' && a.so_aumentar && p <= r.preco) { fora.sem_mudanca++; continue; }
    if (Math.abs(p - r.preco) < 0.005) { fora.sem_mudanca++; continue; }
    if (r.custo > 0 && p < r.custo && p < r.preco) { fora.abaixo_custo++; continue; }
    itens.push({ codigo: r.codigo, tabela: r.tabela, nome: r.nome, saldo: r.saldo, custo: r.custo, antes: r.preco, depois: p, margem_antes: margem(r.preco, r.custo), margem_depois: margem(p, r.custo) });
  }
  return { itens, fora };
}
export async function previaReajuste(env, u, b = {}) {
  const { itens, fora } = await calcular(env, u, b);
  const valor = (k) => round2(itens.reduce((s, i) => s + (i.tabela === 'final' ? Math.max(0, i.saldo) * i[k] : 0), 0));
  return { quantidade: itens.length, produtos: new Set(itens.map((i) => i.codigo)).size, fora, estoque_antes: valor('antes'), estoque_depois: valor('depois'), itens: itens.sort((x, y) => Math.abs(y.depois - y.antes) - Math.abs(x.depois - x.antes)).slice(0, 100) };
}
// O lote entra num JSON só, então registro e preços mudam juntos.
export async function aplicarReajuste(env, u, b = {}) {
  const { itens } = await calcular(env, u, b);
  if (!itens.length) throw new Erro(400, 'Nenhum produto muda de preço com esse reajuste.');
  if (Number(b.quantidade_conferida) !== itens.length) throw new Erro(409, 'Os produtos mudaram desde a conferência. Veja a prévia de novo.');
  const motivo = String(b.motivo || '').trim();
  if (motivo.length < 4) throw new Erro(400, 'Informe o motivo do reajuste.');
  const pares = itens.map((i) => [i.codigo, i.depois, i.tabela]);
  const res = await env.DB.batch([
    env.DB.prepare(`INSERT INTO reajustes_preco (motivo, regra_json, itens_json, quantidade, usuario_id) VALUES (?,?,?,?,?)`).bind(motivo, JSON.stringify({ filtro: b.filtro, ajuste: b.ajuste }), JSON.stringify(itens.map((i) => [i.codigo, i.antes, i.depois, i.tabela])), itens.length, u.id),
    ...precosEmLote(env, pares),
  ]);
  cache.delete(env.DB);
  await registrar(env, u.id, 'reajuste_em_massa', `${itens.length} produtos`, motivo);
  return { ok: true, id: res[0].meta.last_row_id, quantidade: itens.length };
}
function precosEmLote(env, todos) {
  const j = JSON.stringify(todos.filter((x) => x[2] !== 'especial')), e = JSON.stringify(todos.filter((x) => x[2] === 'especial'));
  return [
    env.DB.prepare(`UPDATE gestor_itens SET preco_especial = x.p FROM (SELECT json_extract(value,'$[0]') c, json_extract(value,'$[1]') p FROM json_each(?)) x WHERE gestor_itens.codigo = x.c`).bind(e),
    env.DB.prepare(`UPDATE gestor_itens SET preco = x.p FROM (SELECT json_extract(value,'$[0]') c, json_extract(value,'$[1]') p FROM json_each(?)) x WHERE gestor_itens.codigo = x.c`).bind(j),
    env.DB.prepare(`UPDATE catalogo_produtos SET preco_vazio_override = x.p FROM (SELECT json_extract(value,'$[0]') c, json_extract(value,'$[1]') p FROM json_each(?)) x WHERE catalogo_produtos.codigo = x.c AND catalogo_produtos.preco_vazio_override IS NOT NULL`).bind(j),
  ];
}
export async function listarReajustes(env, u) {
  if (!u?.gestao) throw new Erro(403, 'Só a gestão vê os reajustes.');
  return { itens: (await env.DB.prepare(`SELECT r.id, r.motivo, r.quantidade, r.criado_em, r.desfeito_em, us.nome autor FROM reajustes_preco r LEFT JOIN usuarios us ON us.id = r.usuario_id ORDER BY r.id DESC LIMIT 20`).all()).results || [] };
}
// Desfaz só o que ainda está com o preço deste lote: mudança feita depois não é perdida.
export async function desfazerReajuste(env, u, id) {
  if (!u?.gestao) throw new Erro(403, 'Só a gestão desfaz reajuste.');
  const r = await env.DB.prepare(`SELECT * FROM reajustes_preco WHERE id = ?`).bind(Number(id)).first();
  if (!r) throw new Erro(404, 'Reajuste não encontrado.');
  if (r.desfeito_em) throw new Erro(400, 'Este reajuste já foi desfeito.');
  const atual = new Map(((await env.DB.prepare(`SELECT codigo, preco, preco_especial FROM gestor_itens`).all()).results || []).flatMap((x) => [[`${x.codigo}|final`, num(x.preco)], [`${x.codigo}|especial`, num(x.preco_especial)]]));
  const itens = JSON.parse(r.itens_json), volta = itens.filter(([c, , dep, t]) => Math.abs((atual.get(`${c}|${t || 'final'}`) ?? -1) - dep) < 0.005).map(([c, antes, , t]) => [c, antes, t]);
  await env.DB.batch([env.DB.prepare(`UPDATE reajustes_preco SET desfeito_em = datetime('now'), desfeito_por = ? WHERE id = ?`).bind(u.id, r.id), ...precosEmLote(env, volta)]);
  cache.delete(env.DB);
  await registrar(env, u.id, 'reajuste_desfeito', `lote #${r.id}`, `${volta.length} de ${itens.length} produtos voltaram`);
  return { ok: true, voltaram: volta.length, mantidos: itens.length - volta.length };
}
