// Gavetas e linha reta (pedido do Jow, 16/12/2026): cada função vê só as gavetas do seu trabalho e faz
// cada tarefa numa linha reta, uma pergunta por tela. Testes da tela (pagina.html) rodando em vm.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function carregarPagina(eu, extras = {}) {
  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  const src = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)][1][1];
  const els = new Map();
  const el = (id) => ({ id, innerHTML: '', textContent: '', value: '', className: '', style: {}, appendChild() {}, remove() {}, focus() {}, select() {}, querySelector: () => el('q'), querySelectorAll: () => [] });
  for (const id of ['root', 'modal-root', 'submodal-root', 'confirm-root', 'toasts', 'g-drop']) els.set(id, el(id));
  const document = { getElementById: (id) => els.get(id) || el(id), createElement: (t) => el(t), addEventListener() {}, querySelector: () => el('q'), querySelectorAll: () => [], activeElement: null };
  const window = { location: { hash: '', origin: 'https://play-os.test', pathname: '/' }, addEventListener() {}, open() {}, innerWidth: 1366, navigator: { clipboard: { writeText: async () => {} } } };
  const enviados = [];
  const ctx = vm.createContext({
    window, document, location: window.location, navigator: window.navigator, console,
    setTimeout: () => 0, clearTimeout: () => {}, requestAnimationFrame: () => 0,
    fetch: async (url, opts) => { enviados.push({ url, body: JSON.parse(opts?.body || 'null') }); return { ok: true, status: 200, json: async () => (extras.resposta ? extras.resposta(url, opts) : {}) }; },
    URL, URLSearchParams, FormData, Intl, Date, Math, JSON, Object, Array, String, Number, Boolean,
    Set, Map, RegExp, Error, TypeError, Promise, encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
  });
  vm.runInContext(src.replace(/\bboot\(\)\s*;?\s*$/, ''), ctx);
  ctx.__eu = eu;
  ctx.__dados = extras.dados || {};
  vm.runInContext(`
    S.eu = __eu; S.ref = { tamanhos: __dados.tipos || [], dias_livres: 5 }; S.tipos = __dados.tipos || [];
    S.cilData = { cilindros: __dados.cilindros || [], tipos: __dados.tipos || [] };
    S.clientesBase = __dados.clientes || [];
    S.centralData = __dados.central || { itens: [], contadores: {} };
  `, ctx);
  return { ctx, els, enviados, html: () => els.get('root').innerHTML };
}

const eu = (funcao, gestao = false) => ({ id: 7, nome: 'Fulana de Teste', email: 'f@t', funcao, perfil: gestao ? 'gestao' : 'operacao', gestao, permissoes: gestao ? ['*'] : [] });

test('Gavetas: cada função vê só as gavetas do seu trabalho', () => {
  const { ctx } = carregarPagina(eu('vendas'));
  const g = (f, gestao = false) => Array.from(vm.runInContext(`gavetasDoUsuario(${JSON.stringify(eu(f, gestao))})`, ctx));
  assert.deepEqual(g('vendas'), ['balcao', 'pedido', 'pedidos', 'contratos', 'decoracao']);
  assert.deepEqual(g('estoque'), ['balcao', 'separar', 'receber', 'encher']);
  assert.deepEqual(g('entrega'), ['rota']);
  assert.deepEqual(g('motorista'), ['rota']);
  assert.deepEqual(g('coordenacao'), ['cobrar', 'contratos', 'prazos']);
  assert.deepEqual(g('montagem'), ['decoracao']);
  assert.deepEqual(g('personalizacao'), ['decoracao']);
  assert.deepEqual(g('producao'), ['decoracao']);
  assert.deepEqual(g('gestao', true), ['balcao', 'pedido', 'pedidos', 'separar', 'receber', 'encher', 'rota', 'contratos', 'cobrar', 'prazos', 'decoracao']);
});

test('Início do funcionário: só as gavetas dele e a próxima tarefa, sem números da gestão nem atalhos repetidos', () => {
  const { ctx, html } = carregarPagina(eu('vendas'));
  vm.runInContext(`S.aba = 'inicio'; render();`, ctx);
  const h = html();
  for (const t of ['Balcão', 'Pedido para entrega', 'Pedidos', 'Contratos', 'Próxima tarefa']) assert.ok(h.includes(t), `faltou "${t}"`);
  for (const t of ['Fora do controle', 'Nova OS (Entrega / Troca)', 'top-nova', '<span>Rotas</span>', '<span>Cilindros</span>', 'class="fab"', 'id="g-search"', 'Identificar']) assert.ok(!h.includes(t), `não deveria mostrar "${t}"`);
  assert.ok(!h.includes('Não foi possível exibir esta tela'));

  const est = carregarPagina(eu('estoque'));
  vm.runInContext(`S.aba = 'inicio'; render();`, est.ctx);
  for (const t of ['Balcão', 'Separar', 'Receber', 'Encher']) assert.ok(est.html().includes(t), `estoque: faltou "${t}"`);

  // Nenhuma gaveta sai com ícone ou texto quebrado, em nenhuma função
  for (const f of ['vendas', 'estoque', 'motorista', 'coordenacao', 'montagem']) {
    const p = carregarPagina(eu(f));
    vm.runInContext(`S.aba = 'inicio'; render();`, p.ctx);
    assert.ok(!/undefined|NaN|\[object /.test(p.html()), `${f}: texto quebrado na tela`);
  }
  // A função aparece pelo nome, não pela chave interna
  for (const [f, nome] of [['montagem', 'Produção · Montagem'], ['personalizacao', 'Produção · Personalização'], ['producao', 'Produção']]) {
    const p = carregarPagina(eu(f));
    vm.runInContext(`S.aba = 'inicio'; render();`, p.ctx);
    assert.ok(p.html().includes(`<div class="sb-urole">${nome}</div>`), `${f}: devia mostrar "${nome}"`);
  }
});

test('Gestão: continua com o Hoje completo e ganha as gavetas no menu', () => {
  const { ctx, html } = carregarPagina(eu('gestao', true));
  vm.runInContext(`S.aba = 'inicio'; render();`, ctx);
  const h = html();
  assert.ok(h.includes('Fora do controle'));
  assert.ok(h.includes('<span>Gavetas</span>'));
});

test('Gaveta: abre pelo menu, guarda o endereço e não abre gaveta de outra função', () => {
  const { ctx, html } = carregarPagina(eu('vendas'));
  vm.runInContext(`ir('gaveta', 'pedidos');`, ctx);
  assert.equal(vm.runInContext(`S.aba + '/' + S.gaveta`, ctx), 'gaveta/pedidos');
  assert.equal(vm.runInContext(`location.hash`, ctx), '#/gaveta/pedidos');
  assert.ok(!html().includes('Não foi possível exibir esta tela'));
  vm.runInContext(`ir('gaveta', 'separar');`, ctx);
  assert.equal(vm.runInContext(`S.aba`, ctx), 'inicio', 'Separar é do estoque, não da vendedora');
});
