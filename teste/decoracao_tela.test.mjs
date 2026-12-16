// Tela de Decoração (14/12/2026): roda a página de verdade contra o Worker de verdade (login, rotas e
// permissões), com catálogo, venda pelo modelo, separação do Álvaro e números.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { permissoesEfetivas, hashSenha } from '../src/acesso.js';
import { hojeBR, somarDias } from '../src/regras.js';
import { diaSemana } from '../src/regras_rota.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Decor from '../src/decoracao.js';
import * as Fluxo from '../src/fluxo.js';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.html') || url.endsWith('.txt')) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(fs.readFileSync(fileURLToPath(url), 'utf8'))};` };
    }
    if (url.endsWith('.png')) return { format: 'module', shortCircuit: true, source: 'export default new ArrayBuffer(0);' };
    return nextLoad(url, context);
  },
});
const { default: worker } = await import('../src/index.js');

// Dia útil de referência: o teste não pode depender de rodar num fim de semana (sábado não tem rota)
let DIA = somarDias(hojeBR(), 1);
while ([0, 6].includes(diaSemana(DIA))) DIA = somarDias(DIA, 1);

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function criarEnv() {
  const raw = new DatabaseSync(':memory:');
  const wrap = (sql, binds = []) => ({
    _sql: sql, _binds: binds, _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind(...args) { return wrap(sql, args); },
    async first(col) { const r = raw.prepare(sql).get(...binds); if (!r) return null; return col ? r[col] : r; },
    async all() { return { results: raw.prepare(sql).all(...binds) }; },
    async run() { const i = raw.prepare(sql).run(...binds); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; },
  });
  return {
    DB: {
      prepare(sql) { return wrap(sql, []); },
      async batch(stmts) { const out = []; for (const s of stmts) out.push(s._isQuery ? await s.all() : await s.run()); return out; },
    },
  };
}

async function montarDados() {
  const env = criarEnv();
  await garantirEsquema(env);
  const { hash, sal } = await hashSenha('demo1234');
  const mk = async (nome, perfil, funcao) => {
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (?,?,?,?,?,?,1)`)
      .bind(nome, `${nome.toLowerCase()}@play.test`, hash, sal, perfil, funcao).run();
    return { id: r.meta.last_row_id, nome, perfil, funcao, gestao: perfil === 'gestao', permissoes_efetivas: permissoesEfetivas(funcao, perfil, null) };
  };
  const jow = await mk('Jow', 'gestao', 'gestao');
  await mk('Alvaro', 'operacao', 'estoque');
  await mk('Wagner', 'operacao', 'motorista');
  const karen = await mk('Karen', 'operacao', 'vendas');
  const end = { rua: 'Rua Teste', numero: '10', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' };
  const festa = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Festa da Ana', documento: '11144477735', whatsapp: '41999990002', ...end });
  const ins = (await env.DB.prepare(`SELECT id, nome FROM decor_insumos`).all()).results;
  const id = (parte) => ins.find((i) => i.nome.includes(parte)).id;
  const arco = await Decor.salvarModelo(env, karen, null, {
    nome: 'Arco orgânico 3 m', tipo: 'arco', foto: PNG, foto_mini: PNG, minutos_mao_obra: 90, valor_entrega: 40,
    itens: [{ insumo_id: id('Látex 9"'), quantidade: 120, cor: 'rosa' }, { insumo_id: id('Estrutura'), quantidade: 1 }],
  });
  await Decor.salvarModelo(env, karen, null, { nome: 'Buquê de 7 balões', tipo: 'buque', itens: [{ insumo_id: id('Látex 11"'), quantidade: 7, usa_gas: 1 }] });
  const venda = await Decor.venderModelo(env, karen, arco.id, { cliente_id: festa.id, data_evento: DIA, fechada: true });
  const agora = { data: hojeBR(), hora: '07:00' };
  await Fluxo.criarOSRota(env, karen, { cliente_id: festa.id, pedido_gestor: '7300', decor_ids: [venda.id], data: DIA, turno: 'tarde' }, { agora });
  await Decor.venderModelo(env, karen, arco.id, { cliente_nome: 'Lia', cliente_telefone: '41988887777' });
  return { env, arco, venda };
}

async function abrirPagina(env, email) {
  const base = 'http://localhost';
  const login = await worker.fetch(new Request(`${base}/api/entrar`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-PB': '1' }, body: JSON.stringify({ email, senha: 'demo1234' }),
  }), env);
  assert.equal(login.status, 200, `login de ${email}`);
  const cookie = String(login.headers.get('set-cookie') || '').split(';')[0];
  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)][1][1].replace(/\bboot\(\)\s*;?\s*$/, '');
  const el = () => ({ innerHTML: '', value: '', style: {}, focus() {}, appendChild() {}, remove() {}, querySelector: () => el(), querySelectorAll: () => [] });
  const els = new Map();
  const toasts = [];
  const document = {
    getElementById: (k) => { if (!els.has(k)) els.set(k, el()); return els.get(k); },
    createElement: () => { const e = el(); Object.defineProperty(e, 'textContent', { set(v) { toasts.push(v); }, get() { return ''; } }); return e; },
    addEventListener() {}, querySelector: () => el(), querySelectorAll: () => [],
  };
  const window = { location: { hash: '', origin: base, pathname: '/' }, addEventListener() {}, open() {}, innerWidth: 390, navigator: {} };
  const fetchPag = (url, opts = {}) => worker.fetch(new Request(base + url, { method: opts.method || 'GET', headers: { ...(opts.headers || {}), Cookie: cookie }, body: opts.body }), env);
  const ctx = vm.createContext({
    window, document, location: window.location, navigator: window.navigator, console, history: { replaceState() {} },
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    fetch: fetchPag, URL, URLSearchParams, Intl, Date, Math, JSON, Object, Array, String, Number, Boolean, Set, Map, RegExp, Error, Promise,
    encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
  });
  vm.runInContext(script, ctx);
  await vm.runInContext(`(async () => { const b = await api('/api/boot'); S.eu = b.eu; S.ref = b.ref; S.tipos = b.ref?.tamanhos || []; })()`, ctx);
  const tela = () => els.get('root')?.innerHTML || '';
  const modal = () => els.get('modal-root')?.innerHTML || '';
  const rodar = (js) => vm.runInContext(js, ctx);
  const aba = async (sub) => { rodar(`S.aba='decoracao';S.decorSub='${sub}';render()`); await rodar(`carregar('decoracao')`); return tela(); };
  return { ctx, tela, modal, rodar, aba, toasts };
}

function semErroDeTela(html, nome) {
  assert.ok(html.length > 200, `${nome}: tela vazia`);
  assert.ok(!html.includes('Não foi possível exibir esta tela'), `${nome}: caiu no erro de tela`);
  assert.ok(!/\bNaN\b/.test(html), `${nome}: NaN na tela`);
  assert.ok(!/>\s*undefined\s*</.test(html) && !html.includes('undefined</'), `${nome}: undefined na tela`);
}

test('Tela Decoração (vendedora): catálogo com foto, vender pelo modelo, vendas com OS, números sem lucro', async () => {
  const { env, arco } = await montarDados();
  const p = await abrirPagina(env, 'karen@play.test');

  // Menu por ordem de serviço (Jow, 16/12/2026 16:55): a Decoração é etapa das ordens de serviço da vendedora.
  p.rodar(`ir('inicio')`);
  assert.match(p.tela(), /<button class="gv-tile" onclick="ir\('decoracao'\)">/, 'no início da vendedora aparece Decoração');
  p.rodar(`ir('gaveta','pedidos')`);
  assert.match(p.tela().split('<nav class="abas-area"')[1] || '', /onclick="ir\('decoracao'\)"><span>Decoração<\/span>/, 'Decoração na barra de etapas das OS da vendedora');

  const cat = await p.aba('catalogo');
  semErroDeTela(cat, 'catálogo');
  assert.match(cat, /Arco orgânico 3 m/);
  assert.match(cat, new RegExp(`/api/decoracao/modelos/${arco.id}/foto\\?mini=1`), 'grade usa a miniatura da foto');
  assert.match(cat, /abrirVendaModelo\(/, 'cada decoração tem o botão Vender');
  assert.match(cat, /Buquê com hélio \(1\)/, 'filtro por tipo com contagem');

  const foto = await worker.fetch(new Request(`http://localhost/api/decoracao/modelos/${arco.id}/foto?mini=1`), env);
  assert.equal(foto.status, 401, 'foto do catálogo só com login');

  // Catálogo inicial do Drive: a foto fica em public/catalogo e a proposta do cliente redireciona para ela
  await env.DB.prepare(`UPDATE decor_modelos SET foto = ?, foto_mini = ? WHERE id = ?`).bind('/catalogo/arco-organico-cilindros.jpg', '/catalogo/mini/arco-organico-cilindros.jpg', arco.id).run();
  const { token } = await env.DB.prepare(`SELECT token FROM decor_cotacoes WHERE modelo_id = ? LIMIT 1`).bind(arco.id).first();
  const pub = await worker.fetch(new Request(`http://localhost/orcamento/${token}/foto`), env);
  assert.equal(pub.status, 302, 'foto em arquivo vira redirecionamento');
  assert.equal(pub.headers.get('Location'), '/catalogo/arco-organico-cilindros.jpg');
  assert.ok(fs.existsSync(new URL('../public/catalogo/arco-organico-cilindros.jpg', import.meta.url)), 'o arquivo da foto está no projeto');
  assert.ok(fs.existsSync(new URL('../public/catalogo/mini/arco-organico-cilindros.jpg', import.meta.url)), 'a miniatura está no projeto');

  await p.rodar(`abrirModeloDecor(${arco.id})`);
  semErroDeTela(p.modal(), 'detalhe do modelo');
  assert.match(p.modal(), /O que vai nesta decoração/);
  assert.match(p.modal(), /120× Balão Látex 9&quot;/);
  assert.ok(!/Custo|lucro/.test(p.modal()), 'vendedora não vê custo nem lucro');

  await p.rodar(`abrirVendaModelo(${arco.id})`);
  assert.match(p.modal(), /Venda fechada/);
  p.rodar(`_DV.quantidade = 2; _DV.cliente_id = S.clientesBase[0].id; _DV.cores = 'azul'`);
  await p.rodar(`confirmarVendaModelo(true)`);
  assert.match(p.modal(), /Venda registrada/, 'confirmação da venda');
  assert.match(p.modal(), /Agendar entrega \(Nova OS\)/, 'próximo passo: agendar a entrega');
  const n = await env.DB.prepare(`SELECT count(*) n FROM decor_cotacoes WHERE status = 'aprovada' AND quantidade = 2 AND modelo_id = ?`).bind(arco.id).first('n');
  assert.equal(n, 1, 'venda gravada com o modelo e a quantidade');

  const vendas = await p.aba('vendas');
  semErroDeTela(vendas, 'vendas');
  assert.match(vendas, /OS-\d+ · /, 'venda com OS mostra o número e o turno da entrega');
  assert.match(vendas, /agendarEntregaDecor\(/, 'venda fechada sem OS oferece Agendar entrega');

  const num = await p.aba('numeros');
  semErroDeTela(num, 'números');
  assert.match(num, /Decorações vendidas/);
  assert.match(num, /Quais tipos vendem/);
  assert.ok(!/lucro/i.test(num), 'vendedora não vê lucro');

  p.rodar(`abrirEditorModelo(null)`);
  semErroDeTela(p.modal(), 'nova decoração');
  assert.match(p.modal(), /Tirar ou escolher foto/);
  assert.match(p.modal(), /accept="image\/\*"/);
});

test('Tela Decoração (Álvaro, estoque): só a aba Separar, com o material somado do dia', async () => {
  const { env, venda } = await montarDados();
  const p = await abrirPagina(env, 'alvaro@play.test');
  p.rodar(`S.decorSepData = '${DIA}'`);
  const sep = await p.aba('catalogo');
  assert.equal(p.rodar('S.decorSub'), 'separar', 'estoque cai direto em Separar');
  semErroDeTela(sep, 'separar');
  assert.ok(!sep.includes(`ir('decoracao','catalogo')`), 'estoque não vê o catálogo de vendas');
  assert.match(sep, /Material para (amanhã|\d\d\/\d\d)/);
  assert.match(sep, /132<\/b>\s*<span>Balão Látex 9&quot; · <b>rosa<\/b>/, '120 balões + 12 de reserva');
  assert.match(sep, /rota da tarde/);
  await p.rodar(`marcarDecorSeparadaUI(${venda.id}, false)`);
  assert.ok(p.toasts.some((t) => /separad/i.test(t)), 'confirma a separação');
  assert.match(p.tela(), /tudo separado ✓/);
});

test('Tela Decoração (gestão): números com lucro; motorista não vê Decoração', async () => {
  const { env } = await montarDados();
  const j = await abrirPagina(env, 'jow@play.test');
  const num = await j.aba('numeros');
  semErroDeTela(num, 'números (gestão)');
  assert.match(num, /lucro R\$/);
  for (const sub of ['catalogo', 'vendas', 'separar', 'insumos']) semErroDeTela(await j.aba(sub), `gestão/${sub}`);

  const w = await abrirPagina(env, 'wagner@play.test');
  w.rodar(`ir('inicio')`);
  assert.ok(!w.tela().includes(`ir('decoracao')`), 'motorista não tem o menu Decoração');
  const r = await worker.fetch(new Request('http://localhost/api/decoracao/modelos'), env);
  assert.equal(r.status, 401);
});

test('Navegação colorida (14/12/2026): cada área tem a sua cor no menu, na barra do celular, no título e nas abas', async () => {
  const { env } = await montarDados();
  const j = await abrirPagina(env, 'jow@play.test');
  j.rodar(`ir('rotas')`);
  const html = j.tela();
  // Menu por ordem de serviço (Jow, 16/12/2026 16:55): as áreas são Hoje · Ordens de serviço · Cilindros · Clientes · Gestão.
  const cores = { Hoje: '#B45309', 'Ordens de serviço': '#2563EB', Cilindros: '#0F766E', Clientes: '#15803D', Gestão: '#475569' };
  const usadas = new Set();
  for (const [area, cor] of Object.entries(cores)) {
    assert.match(html, new RegExp(`style="--c:${cor};--c-soft:#[0-9A-F]{6}" onclick="[^"]*">\\s*<span class="sb-btn-l">[\\s\\S]*?<span>${area}</span>`), `menu lateral: ${area} com a cor ${cor}`);
    assert.ok(!usadas.has(cor), 'cada área tem uma cor diferente');
    usadas.add(cor);
  }
  const barra = html.split('<nav class="mnav">')[1] || '';
  assert.match(barra, /class="on" style="--c:#2563EB;/, 'na barra do celular, a área ativa (OS, com a rota aberta) usa a cor das ordens de serviço');
  assert.match(html, /<div class="main-area" style="--c:#2563EB;/, 'a área aberta pinta o título e as abas com a sua cor');
  assert.match(html, /class="crumb-dot"/);
});
