// Pedidos do Jow (16/12/2026 20:27 e 20:32), vendo o Play OS na produção:
//  - "esse identificar e nova os em cima sempre não precisa": o topo não carrega Nova OS nem Identificar.
//    A Nova OS fica na área de ordens de serviço; o Identificar fica em Cilindros › Onde estão.
//  - "esse passo 2 tem muitas opções, confunde": três respostas curtas; o casco do cliente fica à parte.
//  - "não tem abrir contrato; quando copio e colo o link não tem voltar": botão Abrir contrato (aba nova) e,
//    na página do contrato, quem é da equipe tem Voltar ao Play OS.
//  - "depois de todo o preparo, como manda pra rota?": a tela diz que o pedido vai sozinho para a rota, e quem
//    pode separar tem o botão Separar no próprio pedido.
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
  const abertos = [];
  const document = { getElementById: (id) => els.get(id) || el(id), createElement: (t) => el(t), addEventListener() {}, querySelector: () => el('q'), querySelectorAll: () => [], activeElement: null };
  const window = { location: { hash: '', origin: 'https://play-os.test', pathname: '/' }, addEventListener() {}, open: (u, alvo) => { abertos.push([u, alvo]); return {}; }, innerWidth: extras.largura || 1366, navigator: { clipboard: { writeText: async () => {} } } };
  const ctx = vm.createContext({
    window, document, location: window.location, navigator: window.navigator, console,
    setTimeout: () => 0, clearTimeout: () => {}, requestAnimationFrame: () => 0,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    URL, URLSearchParams, FormData, Intl, Date, Math, JSON, Object, Array, String, Number, Boolean,
    Set, Map, RegExp, Error, TypeError, Promise, encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
  });
  vm.runInContext(src.replace(/\bboot\(\)\s*;?\s*$/, ''), ctx);
  ctx.__eu = eu;
  ctx.__dados = extras.dados || {};
  vm.runInContext(`
    S.eu = __eu; S.ref = { tamanhos: [], dias_livres: 5 }; S.tipos = [];
    S.cilData = { cilindros: [], tipos: [] }; S.clientesBase = [];
    S.centralData = __dados.central || { itens: [], contadores: {} };
    if (__dados.quadro) S.quadro = __dados.quadro;
  `, ctx);
  const rodar = (js) => vm.runInContext(js, ctx);
  return { ctx, rodar, abertos, html: () => els.get('root').innerHTML };
}

const eu = (funcao, gestao = false) => ({ id: 7, nome: 'Fulana de Teste', email: 'f@t', funcao, perfil: gestao ? 'gestao' : 'operacao', gestao, permissoes: gestao ? ['*'] : [] });
const GESTAO = eu('gestao', true);
const VENDAS = eu('vendas');
const topo = (h) => (h.split('<header class="top">')[1] || '').split('</header>')[0];
const contaNova = (h) => (h.match(/onclick="abrirNovaOS\(\)"/g) || []).length;
const textoDe = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const opcoes = (h) => [...h.matchAll(/<button class="lr-op[^"]*"[^>]*>([^<]+)<small>/g)].map((m) => m[1].trim());

test('Topo sem Nova OS e sem Identificar; a Nova OS fica só na área de ordens de serviço', () => {
  const g = carregarPagina(GESTAO);
  g.rodar(`S.aba = 'inicio'; render();`);
  assert.ok(!topo(g.html()).includes('abrirNovaOS'), 'Hoje: o topo não tem Nova OS');
  assert.ok(!topo(g.html()).includes('abrirLeitorQR'), 'o topo não tem Identificar');
  assert.ok(!topo(g.html()).includes('Identificar'), 'o topo não tem Identificar');
  assert.equal(contaNova(g.html()), 0, 'o Hoje mostra só os números, sem Nova OS');
  assert.ok(!g.html().includes('class="fab"'), 'sem botão flutuante');

  g.rodar(`ir('gaveta','pedidos')`);
  assert.equal(contaNova(g.html()), 1, 'Ordens de serviço: uma Nova OS');
  assert.match(g.html(), /<div class="area-top">[\s\S]*class="btn pri area-nova" onclick="abrirNovaOS\(\)"/, 'a Nova OS fica na barra das etapas');
  assert.ok(!topo(g.html()).includes('abrirNovaOS'));

  g.rodar(`ir('clientes')`);
  assert.equal(contaNova(g.html()), 0, 'fora das ordens de serviço não tem Nova OS');

  // No meio de uma linha reta, nada de Nova OS nem Identificar
  g.rodar(`S.lr = lrNova('pedido'); S.lr.d = { ...S.lr.d, cliente_id: 5, cliente_nome: 'Fulana', cli: {} }; S.lr.passo = 'quer'; S.aba = 'gaveta'; S.gaveta = 'pedido'; render();`);
  assert.equal(contaNova(g.html()), 0);
  assert.ok(!g.html().includes('abrirLeitorQR()'));

  // No celular também: sem botão flutuante
  const m = carregarPagina(GESTAO, { largura: 390 });
  m.rodar(`ir('gaveta','pedidos')`);
  assert.ok(!m.html().includes('class="fab"'));
  assert.equal(contaNova(m.html()), 1);
});

test('Identificar fica em Cilindros › Onde estão', () => {
  const g = carregarPagina(GESTAO);
  g.rodar(`S.gvData = { cilindros: [], tipos: [] }; ir('cilindros','frota')`);
  assert.match(g.html(), /<button[^>]*onclick="abrirLeitorQR\(\)"[^>]*>(?:(?!<\/button>)[\s\S])*Identificar<\/button>/);
});

test('Passo 2 do pedido: três respostas curtas e o casco do cliente à parte', () => {
  const v = carregarPagina(VENDAS);
  v.rodar(`S.lr = lrNova('pedido'); S.lr.d = { ...S.lr.d, cliente_id: 5, cliente_nome: 'Fulana', cli: {} }; S.lr.passo = 'quer'; S.aba = 'gaveta'; S.gaveta = 'pedido'; render();`);
  assert.match(textoDe(v.html()), /O que o cliente quer\?/);
  assert.deepEqual(opcoes(v.html()), ['Entregar cheio', 'Trocar', 'Buscar']);
  assert.match(v.html(), /O cilindro é do cliente\?[\s\S]{0,120}<button[^>]*class="lr-link"[^>]*onclick="lrSet\('quer','casco',true\)"[^>]*>Casco do cliente<\/button>/);
  v.rodar(`lrSet('quer','casco',true)`);
  assert.equal(v.rodar('S.lr.passo'), 'casco', 'o casco segue na pergunta do casco');

  const b = carregarPagina(VENDAS);
  b.rodar(`S.lr = lrNova('balcao'); S.lr.d = { ...S.lr.d, cliente_id: 5, cliente_nome: 'Fulana', cli: {} }; S.lr.passo = 'quer'; S.aba = 'gaveta'; S.gaveta = 'balcao'; render();`);
  assert.deepEqual(opcoes(b.html()), ['Levar cheio', 'Trocar', 'Devolver']);
  assert.match(b.html(), /class="lr-link"[^>]*onclick="lrSet\('quer','casco',true\)"[^>]*>Casco do cliente<\/button>/);
});

const cardOS = (extra = {}) => ({
  id: 1, numero: 'OS-00001', cliente_nome: 'Fulana', status: 'aberta', etapa: 'preparar', data_prevista: '2026-12-17', turno: 'tarde',
  checklist: { contrato: 'pendente', nota: 'nao_se_aplica', separacao: 'pendente', faltando: ['separacao', 'contrato'], pronto: false },
  contrato_pendente: { id: 3, codigo: 'CTR-2026-0003', token: 'a'.repeat(32) },
  ...extra,
});

test('Preparar: Abrir contrato e Separar no próprio pedido, e a tela diz que o pedido vai sozinho para a rota', () => {
  const quadro = { eh_hoje: true, data: '2026-12-16', amanha: '2026-12-17', pode: { separar: true }, cards: [cardOS()] };
  const g = carregarPagina(GESTAO, { dados: { quadro } });
  g.rodar(`ir('gaveta','pedidos')`);
  const h = g.html();
  assert.match(h, /onclick="acaoContratoOS\(1\)">Mandar contrato</);
  assert.match(h, /onclick="abrirContratoOS\(1\)">Abrir contrato</);
  assert.match(h, /onclick="abrirSeparacaoOS\(1\)">Separar</, 'quem pode separar separa daqui');
  assert.ok(!textoDe(h).includes('Marcar nota') && !textoDe(h).includes('Falta nota'), 'a nota não aparece quando não trava o pedido');
  assert.match(textoDe(h), /vai sozinho para a rota/);

  g.rodar(`abrirContratoOS(1)`);
  assert.deepEqual(g.abertos.at(-1), [`/contrato/${'a'.repeat(32)}`, '_blank'], 'o contrato abre numa aba nova; o Play OS fica onde estava');

  const v = carregarPagina(VENDAS, { dados: { quadro: { ...quadro, pode: { separar: false } } } });
  v.rodar(`ir('gaveta','pedidos')`);
  assert.match(v.html(), /onclick="abrirContratoOS\(1\)">Abrir contrato</);
  assert.ok(!v.html().includes('abrirSeparacaoOS'), 'vendas não separa');
});

test('Fim do pedido: Abrir contrato ao lado de Mandar o contrato, e o aviso de que vai sozinho para a rota', () => {
  const v = carregarPagina(VENDAS);
  const fim = JSON.parse(v.rodar(`JSON.stringify(lrFimPedido({ id: 9, numero: 'OS-00009', data_prevista: '2026-12-17', turno: 'tarde', checklist: { faltando: ['separacao', 'contrato'] } }))`));
  const botoes = fim.botoes.map((b) => b[0]);
  assert.deepEqual(botoes.slice(0, 2), ['Mandar o contrato', 'Abrir contrato']);
  assert.ok(fim.botoes.some((b) => b[1] === 'abrirContratoOS(9)'));
  assert.ok(!botoes.includes('Marcar a nota'));
  assert.match(fim.linhas.join(' '), /vai sozinho para a rota/);
});
