// Menu por ordem de serviço (decisões do Jow, 16/12/2026 16:55 e 20:25): Hoje · Ordens de serviço · Cilindros · Clientes ·
// Gestão; a OS nasce do gás ou da decoração e anda por preparar → rota → voltou; contrato e cobrança (diárias) são do
// cliente e ficam em Clientes; cada etapa mora numa área só, igual para todo mundo; cada função vê só a parte dela;
// Encher da Play fica em Cilindros; o Hoje da gestão tem quatro números e a lista do que está travado.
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
  const window = { location: { hash: '', origin: 'https://play-os.test', pathname: '/' }, addEventListener() {}, open() {}, innerWidth: extras.largura || 1366, navigator: { clipboard: { writeText: async () => {} } } };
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
  return { ctx, els, rodar, html: () => els.get('root').innerHTML };
}

const eu = (funcao, gestao = false) => ({ id: 7, nome: 'Fulana de Teste', email: 'f@t', funcao, perfil: gestao ? 'gestao' : 'operacao', gestao, permissoes: gestao ? ['*'] : [] });
const FUNCOES = { gestao: eu('gestao', true), vendas: eu('vendas'), estoque: eu('estoque'), motorista: eu('entrega'), coordenacao: eu('coordenacao'), producao: eu('montagem') };
const menuLateral = (h) => h.split('<nav class="sb-nav">')[1].split('</nav>')[0];
const itensMenu = (h) => [...menuLateral(h).matchAll(/<span class="sb-btn-l">[\s\S]*?<span>([^<]+)<\/span>/g)].map((m) => m[1]);
const barraAbas = (h) => (h.split('<nav class="abas-area"')[1] || '').split('</nav>')[0];
const abasNaTela = (h) => [...barraAbas(h).matchAll(/<button[^>]*>\s*<span>([^<]+)<\/span>/g)].map((m) => m[1]);
const abaAcesa = (h) => (barraAbas(h).match(/<button class="on"[^>]*>\s*<span>([^<]+)<\/span>/) || [])[1];
const textoDe = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('Menu: Hoje · Ordens de serviço · Cilindros · Clientes · Gestão, e cada função vê só a parte dela', () => {
  const esperado = {
    gestao: ['Hoje', 'Ordens de serviço', 'Cilindros', 'Clientes', 'Gestão'],
    vendas: ['Início', 'Ordens de serviço', 'Clientes'],
    estoque: ['Início', 'Ordens de serviço', 'Cilindros'],
    motorista: ['Início', 'Minha rota'],
    coordenacao: ['Início', 'Ordens de serviço', 'Cilindros', 'Clientes'],
    producao: ['Início', 'Ordens de serviço'],
  };
  for (const [f, u] of Object.entries(FUNCOES)) {
    const p = carregarPagina(u);
    p.rodar(`S.aba = 'inicio'; render();`);
    assert.deepEqual(itensMenu(p.html()), esperado[f], f);
    assert.ok(!menuLateral(p.html()).includes('sb-subs'), `${f}: o menu não abre submenus; as etapas ficam nas abas da tela`);
  }
});

test('Abas de cada área: a ordem de serviço anda por etapas, e cada função vê só as etapas dela', () => {
  const esperado = {
    gestao: { os: ['Preparar', 'Rota', 'Voltou', 'Decoração', 'Prazos'], cilindros: ['Onde estão', 'Caça', 'Encher', 'Fornecedor', 'Inventário'], clientes: ['Cadastro', 'Contratos', 'Cobrar'], gestao: ['Números', 'Equipe & Regras', 'Auditoria'] },
    vendas: { os: ['Preparar', 'Decoração'], clientes: ['Cadastro', 'Contratos'] },
    estoque: { os: ['Separar', 'Voltou'], cilindros: ['Encher', 'Fornecedor'] },
    motorista: { rota: ['Minha rota'] },
    coordenacao: { os: ['Prazos'], cilindros: ['Caça'], clientes: ['Cobrar', 'Contratos'] },
    producao: { os: ['Decoração'] },
  };
  for (const [f, u] of Object.entries(FUNCOES)) {
    const p = carregarPagina(u);
    const areas = JSON.parse(p.rodar(`JSON.stringify(areasDoUsuario(S.eu).filter((a) => a.id !== 'inicio').map((a) => [a.id, a.abas.map((x) => tituloAba(x))]))`));
    assert.deepEqual(Object.fromEntries(areas), esperado[f], f);
  }
});

test('Na tela, a área mostra a barra das etapas com a etapa acesa e o caminho no topo; com uma etapa só, sem barra', () => {
  const v = carregarPagina(FUNCOES.vendas);
  v.rodar(`ir('gaveta','pedidos')`);
  assert.deepEqual(abasNaTela(v.html()), ['Preparar', 'Decoração']);
  assert.equal(abaAcesa(v.html()), 'Preparar');
  assert.match(v.html(), /<span class="crumb-area">Ordens de serviço<\/span>\s*<span[^>]*>\/<\/span><b>Preparar<\/b>/);
  const acesos = [...menuLateral(v.html()).matchAll(/<button class="sb-btn on"[^>]*>\s*<span class="sb-btn-l">[\s\S]*?<span>([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(acesos, ['Ordens de serviço']);
  v.rodar(`ir('contratos')`);
  assert.deepEqual(abasNaTela(v.html()), ['Cadastro', 'Contratos']);
  assert.equal(abaAcesa(v.html()), 'Contratos');
  assert.match(v.html(), /<span class="crumb-area">Clientes<\/span>\s*<span[^>]*>\/<\/span><b>Contratos<\/b>/);

  const c = carregarPagina(FUNCOES.coordenacao);
  c.rodar(`ir('cilindros','caca')`);
  assert.equal(barraAbas(c.html()), '', 'coordenação: Cilindros só tem Caça, então não tem barra');
  assert.match(c.html(), /<span class="crumb-area">Cilindros<\/span>/);
  c.rodar(`ir('clientes','diarias')`);
  assert.deepEqual(abasNaTela(c.html()), ['Cobrar', 'Contratos']);
  assert.equal(abaAcesa(c.html()), 'Cobrar');
  assert.match(c.html(), /<span class="crumb-area">Clientes<\/span>/);
});

test('Contrato e cobrança são do cliente; cada etapa mora numa área só, igual para todo mundo', () => {
  // Pedido do Jow (16/12/2026 20:25): "ordem de serviço ter contrato, cobrar tá errado".
  const casa = new Map();
  for (const [f, u] of Object.entries(FUNCOES)) {
    const p = carregarPagina(u);
    for (const [id, abas] of JSON.parse(p.rodar(`JSON.stringify(areasDoUsuario(S.eu).map((a) => [a.id, a.abas]))`))) {
      const area = id === 'rota' ? 'os' : id; // "Minha rota" é a área de OS do motorista, com o nome do trabalho dele
      for (const x of abas) {
        if (casa.has(x)) assert.equal(casa.get(x), area, `${f}: a etapa "${x}" está em ${area}, para outra função em ${casa.get(x)}`);
        else casa.set(x, area);
      }
    }
  }
  assert.equal(casa.get('contratos'), 'clientes');
  assert.equal(casa.get('cobrar'), 'clientes');
  assert.equal(casa.get('prazos'), 'os');
  // Na tela da gestão: Cobrar e Contratos acendem Clientes; Prazos acende Ordens de serviço
  const g = carregarPagina(FUNCOES.gestao);
  g.rodar(`ir('clientes','diarias')`);
  assert.deepEqual(abasNaTela(g.html()), ['Cadastro', 'Contratos', 'Cobrar']);
  assert.equal(abaAcesa(g.html()), 'Cobrar');
  g.rodar(`ir('gestao','tma')`);
  assert.equal(abaAcesa(g.html()), 'Prazos');
  assert.match(g.html(), /<span class="crumb-area">Ordens de serviço<\/span>\s*<span[^>]*>\/<\/span><b>Prazos<\/b>/);
});

test('Barra do celular: as áreas de cada função, com nomes curtos', () => {
  const barra = (u) => {
    const p = carregarPagina(u, { largura: 390 });
    p.rodar(`S.aba = 'inicio'; render();`);
    return [...(p.html().split('<nav class="mnav">')[1] || '').split('</nav>')[0].matchAll(/<span>([^<]+)<\/span>/g)].map((m) => m[1]);
  };
  assert.deepEqual(barra(FUNCOES.gestao), ['Hoje', 'OS', 'Cilindros', 'Clientes', 'Gestão']);
  assert.deepEqual(barra(FUNCOES.vendas), ['Início', 'OS', 'Clientes']);
  assert.deepEqual(barra(FUNCOES.motorista), ['Início', 'Rota']);
});

test('Nova OS: pergunta se é de gás ou de decoração e se o cliente está aqui ou vai pela rota, e segue na linha certa', () => {
  const v = carregarPagina(FUNCOES.vendas);
  v.rodar(`abrirNovaOS()`);
  let t = textoDe(v.html());
  assert.match(t, /A OS é de quê\?/);
  for (const x of ['Gás', 'Decoração']) assert.ok(t.includes(x), `faltou "${x}"`);
  v.rodar(`escolherNovaOS('gas')`);
  t = textoDe(v.html());
  assert.match(t, /Onde está o cliente\?/);
  for (const x of ['Está aqui na loja', 'Vai pela rota']) assert.ok(t.includes(x), `faltou "${x}"`);
  v.rodar(`escolherNovaOS('aqui')`);
  assert.equal(v.rodar('S.lr && S.lr.fluxo'), 'balcao');

  v.rodar(`S.lr = null; abrirNovaOS(); escolherNovaOS('gas'); escolherNovaOS('rota')`);
  assert.equal(v.rodar('S.lr && S.lr.fluxo'), 'pedido');
  v.rodar(`S.lr = null; abrirNovaOS(); escolherNovaOS('decoracao')`);
  assert.equal(v.rodar(`S.aba + '/' + S.decorSub`), 'decoracao/catalogo');

  // O estoque só atende no balcão: a Nova OS já abre o balcão
  const e = carregarPagina(FUNCOES.estoque);
  e.rodar(`abrirNovaOS()`);
  assert.equal(e.rodar('S.lr && S.lr.fluxo'), 'balcao');

  // Quem não abre OS não vê o botão
  for (const f of ['coordenacao', 'producao', 'motorista']) {
    const p = carregarPagina(FUNCOES[f]);
    assert.equal(p.rodar('podeNovaOS()'), false, f);
    p.rodar(`S.aba = 'inicio'; render();`);
    assert.ok(!textoDe(p.html()).includes('Nova OS'), `${f}: não devia ver Nova OS`);
  }
  // Quem abre OS vê o botão no início e na área de ordens de serviço
  const v2 = carregarPagina(FUNCOES.vendas);
  v2.rodar(`S.aba = 'inicio'; render();`);
  assert.match(v2.html(), /onclick="abrirNovaOS\(\)"/);
  v2.rodar(`ir('gaveta','pedidos')`);
  assert.match(v2.html(), /onclick="abrirNovaOS\(\)"/);
});

test('Hoje da gestão: quatro números e a lista do que está travado; sem atalhos de OS, sem faixa da rota e sem filtros', () => {
  const central = {
    itens: [
      { id: 'a1', nivel: 'agora', tipo: 'os_atrasada', titulo: 'Cliente esperando a entrega', detalhe: 'Pedido de ontem', dono_nome: 'Vendas', acao_label: 'Abrir pedido', acao: 'abrir_os', ref: {} },
      { id: 'h1', nivel: 'hoje', tipo: 'diaria_atrasada', titulo: 'Diária vencida da Fulana', detalhe: '2 dias', dono_nome: 'Cobrança', acao_label: 'Cobrar', acao: 'ver_diarias', ref: {} },
      { id: 'h2', nivel: 'hoje', tipo: 'acesso_bloqueado', titulo: '3 ação(ões) bloqueada(s) pelo sistema', detalhe: 'Último: Wagner em decor_separacao', dono_nome: 'Gestão', acao_label: 'Ver auditoria', acao: 'abrir_auditoria', ref: {} },
      { id: 'p1', nivel: 'prevenir', tipo: 'vence_logo', titulo: 'Oferecer a próxima carga', detalhe: 'vence amanhã', dono_nome: 'Vendas', acao_label: 'WhatsApp', acao: 'whatsapp', ref: {} },
    ],
    contadores: { agora: 1, hoje: 2, prevenir: 1, total: 4 },
    sinais: { clientes_esperando: 2, fora_do_controle: 3, diarias_a_receber: 150, cheios_prontos: 9, tamanhos_em_falta: [] },
    frase: '1 pendência agora.', pode_filtrar_dono: true, contagem_por_dono: [{ papel: 'vendas', nome: 'Vendas', total: 2, agora: 1 }],
  };
  const quadro = { eh_hoje: true, turno_atual: 'manha', data: '2026-12-17', janelas: [{ turno: 'manha', corte: '10:00', situacao: 'aberta', contagem: { preparar: 1, pronto: 1, na_rua: 1, entregue: 1 } }],
    cards: [{ id: 1, turno: 'manha', etapa: 'pronto' }, { id: 2, turno: 'manha', etapa: 'preparar', checklist: { faltando: ['nota'] } }, { id: 3, turno: 'manha', etapa: 'na_rua' }, { id: 4, turno: 'manha', etapa: 'entregue' }] };
  const p = carregarPagina(FUNCOES.gestao, { dados: { central, quadro } });
  p.rodar(`S.aba = 'inicio'; render();`);
  const h = p.html();
  const t = textoDe(h);
  for (const x of ['OS de hoje', '3 prontas', '1 travada', 'Clientes esperando', 'Cilindros fora do controle', 'Diárias a receber', 'R$ 150,00', 'O que está travado', 'Cliente esperando a entrega', 'Abrir pedido', 'Diária vencida da Fulana']) assert.ok(t.includes(x), `faltou "${x}"`);
  for (const x of ['Nova OS (Entrega / Troca)', 'Nova OS (Retirada)', 'Carga White Martins', 'Encher cilindro', 'Rota da manhã', 'Cheios prontos', 'Oferecer a próxima carga', 'ação(ões) bloqueada(s)', 'decor_separacao']) assert.ok(!t.includes(x), `não devia mostrar "${x}"`);
  assert.ok(!h.includes('hero-actions') && !h.includes('filtrarCentralDono'), 'sem atalhos antigos nem filtros por pessoa');
});

test('Fornecedor: etapa própria em Cilindros; Voltou só com o que voltou da rota', () => {
  const e = carregarPagina(FUNCOES.estoque);
  e.rodar(`ir('gaveta','fornecedor')`);
  assert.match(e.html(), /onclick="abrirModalCargaFornecedor\(\)"[^>]*>Registrar carga do fornecedor/);
  assert.match(e.html(), /<span class="crumb-area">Cilindros<\/span>/);
  e.rodar(`ir('gaveta','receber')`);
  assert.ok(!textoDe(e.html()).includes('Carga do fornecedor'), 'Voltou não mistura a carga do fornecedor');
  assert.match(e.html(), /<span class="crumb-area">Ordens de serviço<\/span>\s*<span[^>]*>\/<\/span><b>Voltou<\/b>/);
});

test('Voltar para a etapa pelo menu depois de terminar mostra a fila, não a tela de fim', () => {
  // Visto no dia simulado (16/12/2026): o estoque separou, tocou em Ordens de serviço e ficou na tela "separado".
  const e = carregarPagina(FUNCOES.estoque);
  e.rodar(`S.lr = { fluxo: 'separar', gaveta: 'separar', passo: 'bipar', d: {}, fim: { titulo: 'OS-00009 separado', linhas: [], botoes: [] } }; ir('gaveta','separar')`);
  assert.equal(e.rodar('S.lr'), null, 'a linha terminada fica para trás');
  assert.ok(!textoDe(e.html()).includes('OS-00009 separado'));
  assert.deepEqual(abasNaTela(e.html()), ['Separar', 'Voltou'], 'a barra das etapas volta');
  // Uma linha em andamento continua guardada
  e.rodar(`S.lr = { fluxo: 'separar', gaveta: 'separar', passo: 'bipar', d: { os_id: 9, cils: [{ codigo: 'PB-0001' }] }, fim: null }; ir('gaveta','separar')`);
  assert.ok(e.rodar('S.lr && S.lr.d.os_id === 9'), 'atendimento em andamento não se perde');
});

test('Uma porta só por tela: um botão Nova OS, e as telas com o nome da etapa', () => {
  const contaNova = (h) => (h.match(/onclick="abrirNovaOS\(\)"/g) || []).length;
  // Gestão também tem a Nova OS na barra das etapas das ordens de serviço (o topo não tem, Jow 16/12/2026 20:27)
  const g = carregarPagina(FUNCOES.gestao);
  g.rodar(`ir('gaveta','pedidos')`);
  assert.equal(contaNova(g.html()), 1, 'gestão: um botão Nova OS na tela');
  assert.ok(!g.html().includes(`onclick="ir('gaveta','pedido')"`), 'Preparar não tem outra porta para lançar pedido');
  assert.match(g.html(), /<h2>Preparar<\/h2>/);
  // Funcionário não tem o topo: a Nova OS fica na barra das etapas
  const v = carregarPagina(FUNCOES.vendas);
  v.rodar(`ir('gaveta','pedidos')`);
  assert.equal(contaNova(v.html()), 1, 'vendas: um botão Nova OS na tela');
  assert.ok(!v.html().includes(`onclick="ir('gaveta','pedido')"`));
  const e = carregarPagina(FUNCOES.estoque);
  e.rodar(`ir('gaveta','receber')`);
  assert.match(e.html(), /<h2>Voltou da rota<\/h2>/);
  // O ícone do botão grande de Nova OS tem tamanho de ícone
  const pagina = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  assert.match(pagina, /\.gv-nova svg\{width:2\dpx;height:2\dpx/);
});
