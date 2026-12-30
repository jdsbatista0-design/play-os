import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cil from '../src/cilindros.js';
import { Ops } from './apoio/contrato.mjs';
import * as Cli from '../src/clientes_custodia.js';
import { Ctr } from './apoio/contrato.mjs';
import * as Intel from '../src/inteligencia.js';
import * as Usu from '../src/usuarios.js';
import * as OS from '../src/os.js';
import * as Decor from '../src/decoracao.js';
import { permissoesEfetivas } from '../src/acesso.js';

function criarEnvMemoria() {
  const raw = new DatabaseSync(':memory:');
  const wrap = (sql, binds = []) => ({
    _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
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

function extrairScriptPrincipal() {
  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length >= 2, 'pagina.html deve conter script principal');
  return scripts[1][1];
}

function criarDOMFake() {
  const els = new Map();
  const makeEl = (id) => ({
    id, innerHTML: '', textContent: '', value: '', className: '', style: {},
    onclick: null, onsubmit: null,
    appendChild() {}, remove() {}, focus() {},
    querySelector: () => makeEl('q'), querySelectorAll: () => [],
  });
  for (const id of ['root', 'modal-root', 'submodal-root', 'confirm-root', 'toasts', 'g-drop', 'gv-corpo']) els.set(id, makeEl(id));
  const document = {
    getElementById: (id) => els.get(id) || makeEl(id),
    createElement: (tag) => makeEl(tag),
    addEventListener() {},
    querySelector: () => makeEl('q'),
    querySelectorAll: () => [],
  };
  const window = {
    location: { hash: '', origin: 'https://play-os.test', pathname: '/' },
    addEventListener() {}, open() {},
    navigator: { clipboard: { writeText: async () => {} } },
  };
  return { document, window, els };
}

test('Frontend: sintaxe válida e renderização sem erros em todas as abas e perfis com dados reais da API', async () => {
  const scriptSrc = extrairScriptPrincipal();
  new vm.Script(scriptSrc, { filename: 'pagina.html' });

  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES ('Jow','jow@play.test','x','y','gestao','gestao',1)`).run();
  const u = { id: 1, nome: 'Jow', email: 'jow@play.test', perfil: 'gestao', funcao: 'gestao', gestao: true, permissoes: ['*'] };

  // Cria cliente, cilindros e operações mínimas
  await Cli.salvarClienteCustodia(env, u, null, {
    nome: 'Cliente Teste', documento: '52998224725', whatsapp: '41999998888',
    rua: 'Rua Teste', numero: '100', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil',
  });
  await Cil.criar(env, u, { codigo: 'PB-0001', tipo: 'G', condicao_op: 'vazio' });
  await Cil.criar(env, u, { codigo: 'PB-0002', tipo: 'T', condicao_op: 'cheio', motivo: 'Carga inicial' });
  const tipos = (await env.DB.prepare(`SELECT * FROM cilindro_tipos ORDER BY ordem`).all()).results;

  const qVazia = new URLSearchParams();
  const [
    visao, matriz, clientesBase, util, gv, invs, ops, cliCust, ctrs, diarias, modelos,
    params, users, perms, audit, excecoes, balanco,
    centralJow, osLista, cacaDados, osInd, decorCots, decorIns,
  ] = await Promise.all([
    Intel.visaoGeral(env, u),
    Intel.matrizCilindros(env, u, qVazia),
    Cli.listarClientesSimples(env, qVazia),
    Intel.utilizacaoAtivos(env, u, new URLSearchParams('dias_parado=30&periodo=30')),
    Intel.gestaoVista(env, u, qVazia),
    Ops.listarInventarios(env),
    Ops.listarOperacoes(env, u, new URLSearchParams('limit=50')),
    Cli.listarClientesCustodia(env, u, qVazia),
    Ctr.listar(env, u, qVazia),
    Cil.listarDiariasCobrar(env, u, new URLSearchParams('status=todos')),
    Ctr.listarModelos(env),
    env.DB.prepare(`SELECT chave, valor FROM parametros`).all().then((r) => r.results),
    Usu.listarUsuarios(env),
    Promise.resolve(Usu.metadadosPermissoes()),
    env.DB.prepare(`SELECT * FROM auditoria ORDER BY id DESC LIMIT 50`).all().then((r) => r.results),
    Intel.relatorioExcecoes(env, u, new URLSearchParams('dias=30')),
    Intel.balancoGas(env, u, new URLSearchParams('dias=7')),
    OS.centralHoje(env, u, qVazia),
    OS.listarOS(env, u, qVazia),
    OS.cacaCilindros(env, u, qVazia),
    OS.indicadoresOS(env, u, qVazia),
    Decor.listarCotacoes(env, u, qVazia),
    Decor.listarInsumos(env, u, new URLSearchParams('todos=1')),
  ]);

  const { document, window, els } = criarDOMFake();
  const ctx = vm.createContext({
    window, document, location: window.location, navigator: window.navigator, console,
    setTimeout: () => 0, clearTimeout: () => {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    URL, URLSearchParams, FormData, Intl, Date, Math, JSON, Object, Array, String, Number, Boolean,
    Set, Map, RegExp, Error, Promise, encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
  });

  const scriptSemBoot = scriptSrc.replace(/\bboot\(\)\s*;?\s*$/, '');
  vm.runInContext(scriptSemBoot, ctx);

  const loginHtml = vm.runInContext('telaLogin()', ctx);
  assert.ok(loginHtml.includes('Entrar'), 'telaLogin deve renderizar formulário');

  ctx.__init = {
    eu: u, ref: { tamanhos: tipos },
    visao, matriz, clientesBase, util, gv, invs, ops, cliCust, ctrs, diarias, modelos,
    params, users, perms, audit, excecoes, balanco, centralJow, osLista, cacaDados, osInd, decorCots, decorIns,
  };
  vm.runInContext(`
    S.eu = __init.eu; S.ref = __init.ref; S.tipos = __init.ref.tamanhos || [];
    S.visao = __init.visao; S.cilData = __init.matriz; S.clientesBase = __init.clientesBase;
    S.utilData = __init.util; S.gvData = __init.gv; S.invLista = __init.invs; S.opLista = __init.ops;
    S.cliData = __init.cliCust; S.ctrDados = __init.ctrs; S.diariasDados = __init.diarias;
    S.ctrModelos = __init.modelos; S.cfgParams = __init.params; S.cfgUsers = __init.users;
    S.cfgPermMeta = __init.perms; S.auditLista = __init.audit; S.cfgExcecoes = __init.excecoes;
    S.balancoData = __init.balanco;
    S.centralData = __init.centralJow; S.osData = __init.osLista; S.cacaData = __init.cacaDados; S.osIndData = __init.osInd;
    S.decorCotacoes = __init.decorCots; S.decorInsumos = __init.decorIns;
  `, ctx);

  const cenarios = [
    ['Hoje (Central)', () => `S.aba='inicio';render();`],
    ['rotas/dia', () => `S.aba='rotas';S.rotasSub='dia';render();`],
    ['rotas/os', () => `S.aba='rotas';S.rotasSub='os';render();`],
    ['cilindros/todos (Lista)', () => `S.aba='cilindros';S.cilSub='frota';S.gvModo='kanban';render();`],
    ['cilindros/todos (Kanban)', () => `S.aba='cilindros';S.cilSub='frota';S.gvModo='board';render();`],
    ['cilindros/todos (Por Tamanho)', () => `S.aba='cilindros';S.cilSub='frota';S.gvModo='matriz';render();`],
    ['cilindros/caca (Vencidos)', () => `S.aba='cilindros';S.cilSub='caca';S.cacaTab='vencidos';render();`],
    ['cilindros/caca (Perdidos)', () => `S.aba='cilindros';S.cilSub='caca';S.cacaTab='perdidos';render();`],
    ['cilindros/caca (Caminhão)', () => `S.aba='cilindros';S.cilSub='caca';S.cacaTab='caminhao';render();`],
    ['cilindros/controle (Inventário)', () => `S.aba='cilindros';S.cilSub='controle';S.cilCtrlTab='inventario';render();`],
    ['cilindros/controle (Movimentações)', () => `S.aba='cilindros';S.cilSub='controle';S.cilCtrlTab='historico';render();`],
    ['clientes/clientes', () => `S.aba='clientes';S.cliSub='clientes';render();`],
    ['clientes/contratos (Abertos)', () => `S.aba='clientes';S.cliSub='contratos';S.ctrSit='abertos';render();`],
    ['clientes/contratos (Vencidos e renovação + Diárias)', () => `S.aba='clientes';S.cliSub='contratos';S.ctrSit='atrasado';render();`],
    ['gestao/indicadores (Balanço)', () => `S.aba='gestao';S.cfgSub='indicadores';S.indTab='balanco';render();`],
    ['gestao/indicadores (Giro)', () => `S.aba='gestao';S.cfgSub='indicadores';S.indTab='giro';render();`],
    ['gestao/tma (TMA e prazos)', () => `S.aba='gestao';S.cfgSub='tma';render();`],
    ['gestao/regras (Parâmetros & Equipe)', () => `S.aba='gestao';S.cfgSub='regras';S.cfgTab='geral';render();`],
    ['gestao/regras (Modelos)', () => `S.aba='gestao';S.cfgSub='regras';S.cfgTab='modelos';render();`],
    ['gestao/auditoria', () => `S.aba='gestao';S.cfgSub='auditoria';render();`],
  ];

  for (const [nome, fn] of cenarios) {
    vm.runInContext(fn(), ctx);
    const out = els.get('root').innerHTML;
    assert.ok(out.length > 200, `${nome}: HTML muito curto`);
    assert.ok(!out.includes('Não foi possível exibir esta tela'), `${nome}: caiu no fallback de erro! HTML: ${out.slice(0, 400)}`);
    assert.ok(!/\bNaN\b/.test(out), `${nome}: contém NaN no HTML renderizado`);
    assert.ok(!/>\s*undefined\s*</.test(out), `${nome}: contém undefined visível no HTML`);
  }

  // Testa navegação nas 5 áreas diretas, menu recolhível e compatibilidade com atalhos legados
  vm.runInContext(`
    ir('inicio');
    if (S.aba !== 'inicio') throw new Error('ir inicio falhou');
    S.sbFechado = false;
    window.innerWidth = 1200;
    alternarMenuLateral();
    if (!S.sbFechado) throw new Error('fechar menu desktop falhou');
    toggleMenuGrp('cilindros');
    ir('rotas');
    if (S.aba !== 'rotas') throw new Error('ir rotas falhou');
    ir('fluxo', 'rotas');
    if (S.aba !== 'rotas') throw new Error('atalho legado fluxo/rotas falhou');
    ir('fluxo', 'matriz');
    if (S.aba !== 'cilindros' || S.cilSub !== 'frota' || S.gvModo !== 'matriz') throw new Error('atalho legado fluxo/matriz falhou');
    ir('inicio', 'balanco');
    if (S.aba !== 'gestao' || S.cfgSub !== 'indicadores' || S.indTab !== 'balanco') throw new Error('ir inicio/balanco falhou');
    ir('inicio', 'giro');
    if (S.aba !== 'gestao' || S.cfgSub !== 'indicadores' || S.indTab !== 'giro') throw new Error('ir inicio/giro falhou');
    ir('clientes', 'diarias');
    if (S.aba !== 'clientes' || S.cliSub !== 'contratos' || S.ctrSit !== 'atrasado') throw new Error('atalho legado clientes/diarias deve abrir Contratos > Vencidos e renovação');
    ir('rotas', 'os');
    if (S.aba !== 'rotas' || S.rotasSub !== 'os') throw new Error('ir rotas/os falhou');
    ir('rotas', 'caca');
    if (S.aba !== 'cilindros' || S.cilSub !== 'caca') throw new Error('atalho legado rotas/caca deve abrir Cilindros > Caça-cilindros');
    ir('cilindros', 'caca');
    if (S.aba !== 'cilindros' || S.cilSub !== 'caca') throw new Error('ir cilindros/caca falhou');
    ir('cilindros', 'inventario');
    if (S.aba !== 'cilindros' || S.cilSub !== 'controle' || S.cilCtrlTab !== 'inventario') throw new Error('ir cilindros/inventario deve abrir Inventário e histórico na aba Inventário');
    ir('cilindros', 'historico');
    if (S.aba !== 'cilindros' || S.cilSub !== 'controle' || S.cilCtrlTab !== 'historico') throw new Error('ir cilindros/historico deve abrir Inventário e histórico na aba Movimentações');
    ir('gestao', 'tma');
    if (S.aba !== 'gestao' || S.cfgSub !== 'tma') throw new Error('ir gestao/tma falhou');
    ir('config', 'auditoria');
    if (S.aba !== 'gestao' || S.cfgSub !== 'auditoria') throw new Error('atalho legado config/auditoria falhou');
  `, ctx);

  // 29/12/2026: nº do Gestor é referência OPCIONAL em Entrega/Troca (aparece, sem trava) e some na Retirada
  vm.runInContext(`
    _W = { modo: 'entrega', cliente_id: 1, cliente_nome: 'Cliente Teste', pedido_gestor: '', erroPedido: '', buscaCli: '', buscaEnt: '', capEnt: '', buscaSai: '', capSai: '', entradas: [], saidas: [{ codigo: 'PB-0002', tipo: 'T', tipo_nome: 'T', m3: 7.8, gas_aferido_m3: 7.8 }], novoCliAberto: false, provFormAberto: false, salvando: false };
    renderFluxo();
  `, ctx);
  const modalEntSemPed = els.get('modal-root').innerHTML;
  assert.ok(modalEntSemPed.includes('Nº do pedido no Gestor (opcional)') && !/id="fl-ped-gestor" class="[^"]*err-inp/.test(modalEntSemPed), 'entrega mostra o nº do Gestor como campo opcional, sem trava');

  vm.runInContext(`
    _W = { modo: 'retirada', cliente_id: 1, cliente_nome: 'Cliente Teste', pedido_gestor: '', erroPedido: '', buscaCli: '', buscaEnt: '', capEnt: '', buscaSai: '', capSai: '', entradas: [], saidas: [], novoCliAberto: false, provFormAberto: false, salvando: false };
    renderFluxo();
  `, ctx);
  const modalRet = els.get('modal-root').innerHTML;
  assert.ok(!modalRet.includes('Nº do pedido no Gestor'), 'retirada não deve exigir pedido no Gestor');

  // Valida aba Enchimento (Casco próprio do cliente) na Nova OS: receber p/ encher (sem pedido) e devolver cheio (com pedido)
  vm.runInContext(`_W.modo = 'enchimento'; _W.enchEtapa = 'receber'; renderFluxo();`, ctx);
  const modalEnchRec = els.get('modal-root').innerHTML;
  assert.ok(modalEnchRec.includes('Receber casco p/ encher') && modalEnchRec.includes('Cadastrar casco') && !modalEnchRec.includes('Nº do pedido no Gestor'), 'Enchimento etapa receber não deve exigir pedido Gestor nem contrato de comodato');
  vm.runInContext(`_W.modo = 'enchimento'; _W.enchEtapa = 'devolver'; renderFluxo();`, ctx);
  const modalEnchDev = els.get('modal-root').innerHTML;
  assert.ok(modalEnchDev.includes('Devolver casco cheio') && modalEnchDev.includes('Nº do pedido no Gestor'), 'Enchimento etapa devolver cheio deve exigir pedido Gestor');

  // Valida campos de endereço obrigatórios no modal de cadastro de cliente e no cadastro rápido
  await vm.runInContext(`abrirModalNovoCliente(null)`, ctx);
  const modalNovoCli = els.get('modal-root').innerHTML;
  for (const nm of ['name="cep"', 'name="rua"', 'name="numero"', 'name="bairro"', 'name="cidade"', 'name="estado"', 'name="pais"', 'name="regime_cilindros"']) {
    assert.ok(modalNovoCli.includes(nm), `Modal de novo cliente deve conter campo obrigatório ${nm}`);
  }
  assert.ok(modalNovoCli.includes('value="troca_livre"'), 'Gestão deve ver opção Troca livre no cadastro de cliente');

  // Valida novos modais (Busca rápida mobile, Troca de senha, Novo Cilindro e Novo Contrato com diária dinâmica)
  vm.runInContext(`abrirBuscaMobile();`, ctx);
  const modalBuscaMob = els.get('modal-root').innerHTML;
  assert.ok(modalBuscaMob.includes('mob-search-inp') && modalBuscaMob.includes('Busca rápida'), 'Modal de busca mobile deve renderizar input de busca');
  vm.runInContext(`abrirModalTrocarSenha();`, ctx);
  const modalSenha = els.get('modal-root').innerHTML;
  assert.ok(modalSenha.includes('name="atual"') && modalSenha.includes('name="nova"') && modalSenha.includes('name="nova2"'), 'Modal de troca de senha deve conter os 3 campos');
  vm.runInContext(`abrirModalNovoCilindro();`, ctx);
  const modalNovoCil = els.get('modal-root').innerHTML;
  assert.ok(modalNovoCil.includes('no_fornecedor') && modalNovoCil.includes('em_manutencao') && !modalNovoCil.includes('só gestão'), 'Cadastro de cilindro deve oferecer situações reais sem trava de só gestão');
  await vm.runInContext(`S.ref = { ...S.ref, dias_livres: 7, diaria: 45 }; abrirNovoContrato(null);`, ctx);
  const modalNovoCtr = els.get('modal-root').innerHTML;
  assert.ok(modalNovoCtr.includes('7 dias livres'), 'Novo contrato deve refletir dinamicamente os dias livres das configurações');
  assert.ok(!modalNovoCtr.includes('Contrato-Mãe') && !modalNovoCtr.includes('45,00/dia'), 'Novo contrato não deve exibir Contrato-Mãe nem diária de atraso em botões');

  // Valida pilha de modais em 2 camadas: fechar sub-modal (QR / Bipar) mantém o modal pai (Nova OS) aberto
  vm.runInContext(`
    _W = { modo: 'retirada', cliente_id: 1, cliente_nome: 'Cliente Teste', pedido_gestor: '', erroPedido: '', buscaCli: '', buscaEnt: '', capEnt: '', buscaSai: '', capSai: '', entradas: [], saidas: [], novoCliAberto: false, provFormAberto: false, salvando: false };
    renderFluxo();
  `, ctx);
  assert.ok(els.get('modal-root').innerHTML.includes('Nova Ordem de Serviço'), 'Modal pai (Nova OS) deve estar aberto');
  await vm.runInContext(`abrirLeitorQR((cod)=>{addEntradaFluxo(cod);renderFluxo();}, { filtro: 'entrada' });`, ctx);
  assert.ok(els.get('submodal-root').innerHTML.includes('Bipar cilindro fora da Play'), 'Leitor QR deve abrir na camada #submodal-root');
  assert.ok(els.get('modal-root').innerHTML.includes('Nova Ordem de Serviço'), 'Modal pai deve continuar intacto abaixo do sub-modal');
  vm.runInContext(`fecharModal();`, ctx);
  assert.equal(els.get('submodal-root').innerHTML, '', 'fecharModal() deve fechar apenas o sub-modal quando há sub-modal aberto');
  assert.ok(els.get('modal-root').innerHTML.includes('Nova Ordem de Serviço'), 'Modal pai (Nova OS) deve permanecer aberto após fechar o QR');
  vm.runInContext(`fecharModal();`, ctx);
  assert.equal(els.get('modal-root').innerHTML, '', 'Segundo fecharModal() deve fechar o modal pai');
  vm.runInContext(`renderContratoCriado({ id: 1, codigo: 'CTR-00001', token: 'abc', cliente_id: 1, cliente_nome: 'Cliente Teste', titulo: 'Comodato', data_devolucao: '2026-12-12' }, { id: 1, nome: 'Cliente Teste' }, []);`, ctx);
  const modalCtrCriado = els.get('modal-root').innerHTML;
  assert.ok(modalCtrCriado.includes('Ver contrato') && modalCtrCriado.includes('Concluir') && modalCtrCriado.includes('Próxima etapa: Criar OS'), 'Tela pós-criação de contrato deve oferecer Ver contrato, Concluir, WhatsApp opcional e Próxima etapa explícita');
  vm.runInContext(`_W.novoCliAberto = true; renderFluxo();`, ctx);
  const modalFluxoCli = els.get('modal-root').innerHTML;
  for (const nm of ['name="cep"', 'name="rua"', 'name="numero"', 'name="bairro"', 'name="cidade"', 'name="estado"', 'name="pais"']) {
    assert.ok(modalFluxoCli.includes(nm), `Cadastro rápido de cliente no fluxo deve conter campo obrigatório ${nm}`);
  }

  // Testa blindagem de custos para a equipe (Álvaro / estoque) tanto na camada HTTP quanto nos modais
  await env.DB.prepare(`INSERT INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (2,'Álvaro','alvaro@play.test','x','y','operacao','estoque',1)`).run();
  const uAlvaro = { id: 2, nome: 'Álvaro', email: 'alvaro@play.test', perfil: 'operacao', funcao: 'estoque', gestao: false, permissoes_efetivas: permissoesEfetivas('estoque', 'operacao', null) };
  const entAlvaroBruto = await Ops.registrarEntradaFornecedor(env, uAlvaro, {
    fornecedor: 'White Martins',
    nota: 'NF-WM-99',
    itens: [{ codigo: 'PB-0001', bar: 200 }],
  });
  // Valida que o detalhe do cilindro oculta valor_aquisicao e preco_m3 para não-gestão
  const detAlvaro = await Cil.detalhe(env, uAlvaro, 'PB-0001');
  assert.equal(detAlvaro.cilindro.valor_aquisicao, null, 'não-gestão não pode ver valor_aquisicao do cilindro');
  assert.ok(detAlvaro.operacoes.every((o) => o.preco_m3 == null), 'não-gestão não pode ver preco_m3 no histórico do cilindro');
  // E o Balanço de Gás oculta todos os campos em R$ para o estoque
  const balAlvaro = await Intel.balancoGas(env, uAlvaro, new URLSearchParams('dias=7'));
  assert.equal(balAlvaro.custo_m3_referencia, undefined, 'não-gestão não pode ver custo_m3 no balanço');
  assert.equal(balAlvaro.valor_notas_reais, undefined, 'não-gestão não pode ver valor das notas no balanço');
  assert.equal(balAlvaro.custo_diferenca_reais, undefined, 'não-gestão não pode ver custo da diferença no balanço');
  assert.ok(entAlvaroBruto.operacoes.length === 1);

  // Modais de Carga White Martins e Encher Pequenos para Álvaro (sem custo) vs Jow (com custo)
  ctx.__uAlvaro = uAlvaro;
  vm.runInContext(`
    S.eu = __uAlvaro;
    _CF = { fornecedor: 'White Martins', nota: 'NF-1', barPadrao: 200, custo_m3: 165, obs: '', cap: '', busca: '', itens: [{ codigo: 'PB-0001', tipo: 'G', tipo_nome: 'G', m3: 1, bar: 200 }] };
    renderCargaFornecedor();
  `, ctx);
  const modalFornAlvaro = els.get('modal-root').innerHTML;
  assert.ok(!modalFornAlvaro.includes('Custo por m³') && !modalFornAlvaro.includes('R$'), 'Álvaro não pode ver custo no modal Carga White Martins');

  vm.runInContext(`
    _EP = { origem: 'PB-0002', bar_origem_antes: 200, bar_origem_depois: 180, destino: 'PB-0001', bar_destino: 200, obs: '', feitos: 0 };
    renderEncherPequenos();
  `, ctx);
  const modalEncherAlvaro = els.get('modal-root').innerHTML;
  assert.ok(modalEncherAlvaro.includes('Salvar e encher próximo') && !modalEncherAlvaro.includes('R$'), 'Encher Pequenos deve ter fluxo em sequência e sem R$ para o time');

  // Álvaro (não-gestão) NÃO vê opção Troca livre no cadastro de novo cliente
  await vm.runInContext(`abrirModalNovoCliente(null)`, ctx);
  const modalCliAlvaro = els.get('modal-root').innerHTML;
  assert.ok(!modalCliAlvaro.includes('value="troca_livre"'), 'Operador não-gestão não deve ver opção Troca livre no cadastro de cliente');

  // Vendas: abrir Produção → Orçamentos não pode ser jogado de volta para o Catálogo pelo hash
  await vm.runInContext(`
    S.eu = { id: 99, nome: 'Karen', perfil: 'operacao', funcao: 'vendas', funcoes: ['vendas'], gestao: false, permissoes: [] };
    location.hash = '#/producao/orcamento';
    aplicarHash();
  `, ctx);
  assert.equal(vm.runInContext('S.aba', ctx), 'producao', 'Vendas deve conseguir ficar na Produção (orçamentos)');
  // ir() marca o próprio hash: o hashchange seguinte não recarrega a tela outra vez
  vm.runInContext(`ir('clientes', 'clientes');`, ctx);
  assert.equal(vm.runInContext('S._hashProprio', ctx), '#/clientes/clientes');
  vm.runInContext(`aplicarHash();`, ctx);
  assert.equal(vm.runInContext('S._hashProprio', ctx), null, 'hashchange do próprio ir() é ignorado uma vez');

  // Pedido único: a tela do pedido, a lista, as aprovações e a Minha fila renderizam sem erro
  vm.runInContext(`
    S.eu = { id: 99, nome: 'Karen', perfil: 'operacao', funcao: 'vendas', funcoes: ['vendas'], gestao: false, permissoes: ['vendas_criar', 'vendas_ver', 'catalogo', 'clientes'] };
    S.aba = 'vendas'; S.vendSub = 'nova'; nvNovo(); S.clientesBase = [{ id: 1, nome: 'Maria Festa', bairro: 'Centro' }];
    S.tipos = [{ codigo: 'G', nome: 'G', m3: 1 }];
  `, ctx);
  vm.runInContext(`S.nv.cliente = { id: 1, nome: 'Maria Festa' }; S.nv.itens = [{ tipo: 'gas', capacidade: 'G', modalidade_gas: 'comodato', prazo: 'padrao', quantidade: 1 }, { tipo: 'balao_cheio', referencia: '131445', quantidade: 2, enchimento: 'gas', _det: true, _desc: 'Foil' }];
    S.nv.sim = { itens: [{ descricao: 'Gás G', quantidade: 1, preco_tabela_unit: 400, preco_unit: 400, total: 400, desconto: 0, desconto_solicitado: 0 }, { descricao: 'Foil', quantidade: 2, preco_tabela_unit: 10, preco_unit: 10, total: 20, desconto: 0, desconto_solicitado: 0 }], total: 420, pendencias_desconto: [], alcada_pct: 5 };
    S.nv.pagamentos = [{ forma: 'pix', valor: 120, parcelas: 1 }, { forma: 'boleto', valor: 200, parcelas: 3, vencimento: '2027-01-10', intervalo: 30 }]; render();`, ctx);
  const tela = els.get('root').innerHTML;
  for (const t of ['Cliente', 'O que vai no pedido', 'Entrega', 'Pagamento', 'Comodato ', 'Troca livre', 'Texto / nome', 'Falta combinar', 'Fechar pedido', 'Orçamento']) assert.ok(tela.includes(t), 'tela única mostra: ' + t);
  assert.ok(tela.includes('66,68') && tela.includes('66,66'), 'parcelas fecham o valor exato');
  assert.ok(!tela.includes('custo'), 'sem custo para a vendedora');
  assert.equal(vm.runInContext('nvProblema(false)[0]', ctx).replace(/\s/g, ' '), 'Falta combinar R$ 100,00 no pagamento.');
  assert.equal(vm.runInContext('nvProblema(true)', ctx), null, 'orçamento não exige pagamento');
  vm.runInContext(`S.nv.resultado = { id: 5, numero: 'PED-2027-000001', total: 400, status_comercial: 'confirmado', resumo: 'Aguardando separação', tarefas: [{ setor: 'separacao' }, { setor: 'expedicao' }] }; render();`, ctx);
  assert.ok(els.get('root').innerHTML.includes('PED-2027-000001') && els.get('root').innerHTML.includes('Separação'));
  vm.runInContext(`S.vendSub = 'pedidos'; S.vendLista = { itens: [{ id: 5, numero: 'PED-2027-000001', cliente_nome: 'Maria', total: 400, resumo: 'Pronto para sair' }] }; render();`, ctx);
  assert.ok(els.get('root').innerHTML.includes('Pronto para sair'));
  vm.runInContext(`S.vendSub = 'aprovacoes'; S.aprovLista = { itens: [{ id: 1, tipo: 'desconto', status: 'esclarecimento', motivo: 'Cliente antigo', venda_numero: 'ORC-2027-000002' }] }; render();`, ctx);
  assert.ok(els.get('root').innerHTML.includes('Responder'), 'quem pediu responde ao esclarecimento');
  vm.runInContext(`
    S.aba = 'fila'; S.filaData = { contadores: { pendente: 1 }, tarefas: [
      { id: 1, setor: 'separacao', titulo: 'Separar pedido PED-2027-000001', status: 'pendente', pode_agir: true, prazo: '2027-01-20', cliente_nome: 'Maria', detalhe: { itens: [{ descricao: 'Gás G', quantidade: 1, capacidade: 'G', venda_item_id: 3 }] } },
      { id: 2, setor: 'personalizacao', titulo: 'Personalizar', status: 'bloqueada', pode_agir: false, detalhe: { itens: [{ descricao: 'Foil', config: { texto: 'Lia 5 anos' } }] } },
    ] };
    render();
  `, ctx);
  const filaHtml = els.get('root').innerHTML;
  assert.ok(filaHtml.includes('Separar pedido') && filaHtml.includes('Iniciar') && filaHtml.includes('Solicitar material') && filaHtml.includes('Lia 5 anos'));
  await vm.runInContext(`(async () => { const real = api; api = async () => ({ cilindros: [{ codigo: 'PB-0001', tipo: 'G', localizacao: 'na_play', condicao_op: 'cheio', propriedade: 'play' }, { codigo: 'PB-0002', tipo: 'G', localizacao: 'na_play', condicao_op: 'vazio', propriedade: 'play' }] }); await concluirTarefa(1); api = real; })()`, ctx);
  assert.ok(els.get('modal-root').innerHTML.includes('PB-0001') && !els.get('modal-root').innerHTML.includes('PB-0002'), 'só oferece cilindro cheio e livre');
  assert.ok(els.get('modal-root').innerHTML.includes('Escolher os cilindros'), 'concluir separação com gás pede o cilindro físico');
  vm.runInContext(`
    S.eu = { id: 7, nome: 'Álvaro', perfil: 'operacao', funcao: 'estoque', funcoes: ['estoque'], gestao: false, permissoes: ['estoque_materiais'] };
    S.aba = 'estoque'; S.estSub = 'saldos'; S.estData = { aviso: 'Saldo local do Play OS, não sincronizado com ERP.', total: 1, abaixo_minimo: 1, itens: [{ id: 1, sku: '231211', descricao: 'LILÁS', unidade_consumo: 'un', qtd_por_embalagem: 50, saldo_unidades: 60, reservado_unidades: 10, disponivel_unidades: 50, pacotes_fechados: 1, unidades_avulsas: 10, abaixo_minimo: true }] };
    render();
  `, ctx);
  const estHtml = els.get('root').innerHTML;
  assert.ok(estHtml.includes('não sincronizado com ERP') && estHtml.includes('1 pct + 10 un') && estHtml.includes('abaixo do mínimo'));
  vm.runInContext(`S.estSub = 'inventario'; S.estInv = { id: 3, status: 'aberto', contados: 0, itens: [{ item_id: 1, sku: '231211', descricao: 'LILÁS', qtd_por_embalagem: 50 }] }; render();`, ctx);
  const invHtml = els.get('root').innerHTML;
  assert.ok(invHtml.includes('Contagem #3') && !invHtml.includes('saldo_sistema'), 'contagem cega na tela');
  vm.runInContext(`
    S.eu = { id: 99, nome: 'Karen', perfil: 'operacao', funcao: 'vendas', funcoes: ['vendas'], gestao: false, permissoes: ['crm', 'vendas_criar', 'vendas_ver'] };
    S.aba = 'comercial'; S.crmSub = 'rotina';
    S.crmRotina = { meta: { realizado: 500, valor: 1000, pct: 50, projecao: 900 }, followups: [{ id: 1, lead_nome: 'Buffet Sol', proxima_acao: 'Ligar' }], recompras: [{ id: 2, nome: 'Ana Eventos', frequencia_dias: 14, ultima_compra: '2027-01-01' }], orcamentos_sem_resposta: [], contratos_para_assinar: [], esfriando: [] };
    render();
  `, ctx);
  const rotHtml = els.get('root').innerHTML;
  assert.ok(rotHtml.includes('Hora de recomprar') && rotHtml.includes('Ana Eventos') && rotHtml.includes('Buffet Sol') && rotHtml.includes('50%'));
  vm.runInContext(`S.crmSub = 'funil'; S.crmFunil = { desde: '2026-10-01', conversao_pct: 50, motivos_perda: { preco: 1 }, colunas: [{ etapa: 'novo_lead', quantidade: 1, valor: 0, oportunidades: [{ id: 1, lead_nome: 'Buffet Sol', proxima_acao: 'Ligar', proxima_acao_em: '2027-01-02', atrasada: true }] }] }; render();`, ctx);
  assert.ok(els.get('root').innerHTML.includes('Novo lead') && els.get('root').innerHTML.includes('Preço 1'));
  vm.runInContext(`S.crmSub = 'carteira'; S.crmCarteira = { total: 1, contagem: { esfriando: 1 }, clientes: [{ id: 2, nome: 'Ana', situacao: 'esfriando', valor_12m: 300 }] }; render();`, ctx);
  assert.ok(els.get('root').innerHTML.includes('Esfriando') && els.get('root').innerHTML.includes('Assumir'));
  vm.runInContext(`
    S.eu = { id: 1, nome: 'Jow', perfil: 'gestao', funcao: 'gestao', funcoes: ['gestao'], gestao: true, permissoes: ['*'] };
    S.aba = 'gestao'; S.cfgSub = 'central';
    const o = { origem: 'x' };
    S.gstCentral = { periodo: { de: '2027-01-01', ate: '2027-01-20' },
      quanto_vendemos: { ...o, venda_registrada: 1000, hoje: { total: 100 }, pedidos: 4, ticket_medio: 250, recebimento_confirmado: 400, a_receber: 600, margem_realizada_pct: 40, gas: { m3_vendidos: 5 }, por_categoria: [{ tipo: 'gas', total: 800 }], por_vendedora: [{ nome: 'Karen', total: 1000, pedidos: 4 }] },
      meta: { ...o, meta: 2000, realizado: 1000, pct: 50, falta: 1000, projecao: 1550 }, perdas: { ...o, perdas_material_reais: 30, descontos_concedidos: 10, cilindros_com_diaria_vencida: 2, maiores_perdas: [] },
      pedidos_atrasados: { ...o, pedidos: [] }, pendencias_equipe: { ...o, pessoas: [{ quem: 'Álvaro', abertas: 3, atrasadas: 1, aguardando: 0 }] },
      cilindros: { ...o, com_clientes: 120 }, gas: { ...o, m3_disponivel: 40, valor_estimado: 6600, cobertura_dias: 8 }, clientes_atencao: { ...o, hora_de_recomprar: 3, esfriando: 2, inativos: 1, diarias_vencidas: 2, contratos_sem_assinatura: 1, contratos_vencidos: 0 },
      decisoes: { ...o, total: 2 }, gargalo: { ...o, gargalo: { setor: 'montagem', abertas: 5, atrasadas: 2, aguardando: 1, horas_paradas: 6 } } };
    render();
  `, ctx);
  const cHtml = els.get('root').innerHTML;
  assert.ok(cHtml.includes('Quanto vendemos?') && cHtml.includes('Onde está o gargalo?') && cHtml.includes('Montagem') && cHtml.includes('Abrir aprovações') && cHtml.includes('De onde vem'));
});
