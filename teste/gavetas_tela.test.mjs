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
const menuLateral = (h) => h.split('<nav class="sb-nav">')[1].split('</nav>')[0];
const acesos = (h) => [...menuLateral(h).matchAll(/<button class="sb-btn on"[^>]*>\s*<span class="sb-btn-l">[\s\S]*?<span>([^<]+)<\/span>/g)].map((m) => m[1]);

test('Gavetas: cada função vê só as gavetas do seu trabalho', () => {
  const { ctx } = carregarPagina(eu('vendas'));
  const g = (f, gestao = false) => Array.from(vm.runInContext(`gavetasDoUsuario(${JSON.stringify(eu(f, gestao))})`, ctx));
  assert.deepEqual(g('vendas'), ['balcao', 'pedido', 'pedidos', 'contratos', 'decoracao']);
  assert.deepEqual(g('estoque'), ['balcao', 'separar', 'receber', 'encher']);
  assert.deepEqual(g('entrega'), ['rota']);
  assert.deepEqual(g('motorista'), ['rota']);
  assert.deepEqual(g('coordenacao'), ['cobrar', 'caca', 'contratos', 'prazos']);
  assert.deepEqual(g('montagem'), ['decoracao']);
  assert.deepEqual(g('personalizacao'), ['decoracao']);
  assert.deepEqual(g('producao'), ['decoracao']);
  assert.deepEqual(g('gestao', true), ['balcao', 'pedido', 'pedidos', 'separar', 'receber', 'encher', 'rota', 'contratos', 'cobrar', 'caca', 'prazos', 'decoracao']);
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

test('Gestão: os assuntos são o menu principal, sem o nome "Gavetas"; o que é só da gestão fica no grupo Gestão', () => {
  // Pedido do Jow (16/12/2026 15:45): "o submenu que tá Balcão, Pedido... seria o menu principal".
  const { ctx, html } = carregarPagina(eu('gestao', true));
  vm.runInContext(`S.aba = 'inicio'; render();`, ctx);
  const h = html();
  assert.ok(h.includes('Fora do controle'), 'a gestão continua com o Hoje completo');
  const texto = h.replace(/<[^>]+>/g, ' ');
  assert.ok(!/gaveta/i.test(texto), 'o nome Gavetas não aparece na tela');
  const nav = h.split('<nav class="sb-nav">')[1].split('</nav>')[0];
  const principais = [...nav.matchAll(/<span class="sb-btn-l">[\s\S]*?<span>([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(principais, ['Hoje', 'Balcão', 'Pedido para entrega', 'Pedidos', 'Separar', 'Receber', 'Encher', 'Rotas', 'Contratos', 'Cobrar', 'Caça-cilindros', 'Prazos', 'Decoração', 'Gestão']);
  for (const t of ['Clientes', 'Inventário e histórico', 'Balanço & Giro', 'Equipe & Regras', 'Auditoria']) assert.ok(nav.includes(`<span>${t}</span>`), `grupo Gestão sem "${t}"`);
  const barra = h.split('<nav class="mnav">')[1] || '';
  for (const t of ["ir('inicio')", "ir('gaveta','pedidos')", "ir('rotas')", "ir('contratos')", "ir('gestao')"]) assert.ok(barra.includes(t), `barra do celular da gestão sem ${t}`);
  assert.ok(barra.includes('<span>Rotas</span>'), 'na barra do celular a gestão vê "Rotas", como no menu');

  // Só um assunto aceso por vez
  vm.runInContext(`ir('gestao','indicadores')`, ctx);
  const acesos = [...html().split('<nav class="sb-nav">')[1].split('</nav>')[0].matchAll(/<button class="sb-btn on"[^>]*>\s*<span class="sb-btn-l">[\s\S]*?<span>([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(acesos, ['Gestão']);
});

test('Funcionário: o nome "gaveta" não aparece na tela', () => {
  for (const f of ['vendas', 'estoque', 'coordenacao', 'montagem']) {
    const p = carregarPagina(eu(f));
    vm.runInContext(`S.aba = 'inicio'; render();`, p.ctx);
    assert.ok(!/gaveta/i.test(p.html().replace(/<[^>]+>/g, ' ')), `${f}: aparece "gaveta" na tela`);
  }
  const p = carregarPagina(eu('vendas'));
  assert.ok(!/gaveta/i.test(vm.runInContext(`telaGaveta('nada')`, p.ctx).replace(/<[^>]+>/g, ' ')), 'aviso de tela inexistente fala em "gaveta"');
});

test('Contratos depois de Cobrar: abre a lista de contratos e acende Contratos, não Cobrar', () => {
  for (const [f, gestao] of [['gestao', true], ['coordenacao', false]]) {
    const { ctx, html } = carregarPagina(eu(f, gestao));
    vm.runInContext(vm.runInContext(`acaoGaveta('cobrar')`, ctx), ctx);
    assert.deepEqual(acesos(html()), ['Cobrar'], `${f}: Cobrar aceso`);
    vm.runInContext(vm.runInContext(`acaoGaveta('contratos')`, ctx), ctx);
    assert.equal(vm.runInContext(`S.ctrSit`, ctx), 'abertos', `${f}: Contratos ficou preso no filtro de cobrança`);
    assert.deepEqual(acesos(html()), ['Contratos'], `${f}: Contratos aceso`);
  }
});

test('Menu lateral comprido: redesenhar a tela não volta o menu para o topo e mostra o item aceso', () => {
  // No computador da loja (1366x768) o menu da gestão não cabe inteiro: o item clicado não pode sumir.
  const { ctx, els } = carregarPagina(eu('gestao', true));
  let item = null;
  const nav = { scrollTop: 0, rolouAte: '', getBoundingClientRect: () => ({ top: 60, bottom: 700 }), querySelector: (sel) => (sel === '.sb-sub.on' ? item : null) };
  let conteudo = '';
  // No navegador, trocar o HTML do menu volta a rolagem dele para o topo.
  Object.defineProperty(els.get('root'), 'innerHTML', { get: () => conteudo, set: (v) => { conteudo = v; nav.scrollTop = 0; } });
  const original = ctx.document.querySelector;
  ctx.document.querySelector = (sel) => (sel === '.sb-nav' ? nav : original(sel));
  nav.scrollTop = 240;
  vm.runInContext(`render()`, ctx);
  assert.equal(nav.scrollTop, 240, 'o menu voltou para o topo ao redesenhar');
  item = { getBoundingClientRect: () => ({ top: 760, bottom: 796 }), scrollIntoView: () => { nav.rolouAte = 'item aceso'; } };
  vm.runInContext(`render()`, ctx);
  assert.equal(nav.rolouAte, 'item aceso', 'o item aceso ficou escondido embaixo do menu');
});

test('Gestão: chegar em Clientes ou Cilindros por um atalho abre o grupo Gestão do menu', () => {
  for (const destino of [`ir('clientes')`, `ir('cilindros','frota')`]) {
    const { ctx, html } = carregarPagina(eu('gestao', true));
    vm.runInContext(destino, ctx);
    assert.match(menuLateral(html()), /<div class="sb-grp open" style="--c:#475569;/, `${destino}: grupo Gestão fechado`);
  }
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

test('Pedido para entrega não fala em "casa": não sabemos se o cliente é casa ou loja (Jow, 16/12/2026)', () => {
  const { ctx } = carregarPagina(eu('vendas'));
  const textos = vm.runInContext(`JSON.stringify([LR_QUER_PEDIDO, LR_CASCO_PEDIDO])`, ctx);
  assert.ok(!/\bcasa\b/i.test(textos), 'aparece "casa" nas opções do pedido');
  assert.match(textos, /Trocar no endereço do cliente/);
});

test('Motorista: botões grandes na rota e na confirmação da entrega (Jow, 16/12/2026: "o botão tá pequeno")', () => {
  // Medida das regras de estilo que o motorista toca: pelo menos 52px de altura e letra de 15px; o botão principal, mais.
  const pagina = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  const regra = (seletor) => {
    const m = pagina.match(new RegExp(seletor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}'));
    assert.ok(m, `falta a regra ${seletor}`);
    return { altura: Number((m[1].match(/min-height:(\d+)px/) || [])[1] || 0), letra: Number((m[1].match(/font-size:(\d+)px/) || [])[1] || 0) };
  };
  for (const [seletor, altura, letra] of [
    ['.fx-mot .fx-principal', 60, 18], ['.fx-mot .fx-sair', 56, 17], ['.fx-mot .fx-nao', 52, 15], ['.fx-mot .fx-nav .btn', 52, 15],
    ['.modal.mot .df .btn', 56, 16], ['.modal.mot .df .btn.ok', 60, 18], ['.modal.mot .db .btn', 48, 15],
  ]) {
    const r = regra(seletor);
    assert.ok(r.altura >= altura && r.letra >= letra, `${seletor}: ${r.altura}px / ${r.letra}px`);
  }

  const { ctx, els } = carregarPagina(eu('entrega'));
  vm.runInContext(`S.aba = 'rotas'; S.quadro = { eh_hoje: true, data: hojeIso(), pode: { rua: true }, janelas: [], cards: [] };`, ctx);
  assert.ok(vm.runInContext(`visaoMotoristaFx()`, ctx), 'o motorista vê o quadro no jeito dele');
  const banner = vm.runInContext(`bannerJanelaFx(S.quadro, { turno: 'manha', situacao: 'aberta', corte: '10:00', minutos_para_corte: 60, contagem: { pronto: 2, preparar: 0, na_rua: 0, entregue: 0 } })`, ctx);
  assert.match(banner, /class="btn acc fx-sair"[^>]*>Sair com os 2 prontos/);
  assert.match(vm.runInContext(`telaQuadroFx()`, ctx), /class="fx-mot"/);
  vm.runInContext(`S.quadro.cards = [{ id: 5, numero: 'OS-5', cliente_nome: 'Cliente Teste', etapa: 'na_rua', status: 'em_rota', itens: [] }]; abrirConcluirOSFx(5);`, ctx);
  assert.match(els.get('modal-root').innerHTML, /class="modal\s[^"]*\bmot\b/, 'a confirmação da entrega abre no tamanho do motorista');
});

test('Vendedora sem pendência: a próxima tarefa é oferecer a próxima carga a quem está para vencer', async () => {
  const item = { id: 'prev-9', nivel: 'prevenir', dono_papel: 'vendas', titulo: 'PB-0202 com Buffet Estrela vence em 20/12/2026', detalhe: 'Oferecer a próxima carga de hélio antes de encerrar', acao: 'whatsapp', acao_label: 'WhatsApp', ref: { cliente_id: 1 } };
  const { ctx, html, enviados } = carregarPagina(eu('vendas'), { resposta: (url) => (url.startsWith('/api/central') ? { itens: [item], contadores: { prevenir: 1 } } : url.startsWith('/api/cilindros/matriz') ? { cilindros: [] } : {}) });
  vm.runInContext(`S.aba = 'inicio';`, ctx);
  await vm.runInContext('carregarInicioGavetas()', ctx);
  assert.ok(enviados.some((e) => e.url.startsWith('/api/central?dono=vendas')), 'o início da vendedora busca as oportunidades dela');
  const h = html();
  assert.ok(h.includes('PB-0202 com Buffet Estrela vence em 20/12/2026'), 'a oportunidade vira a próxima tarefa');
  assert.ok(h.includes("executarAcaoCentral('prev-9')"), 'o botão abre o WhatsApp com a mensagem pronta');
});
