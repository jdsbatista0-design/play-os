import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { permissoesEfetivas } from '../src/acesso.js';
import * as Cat from '../src/catalogo.js';
import * as Cil from '../src/cilindros.js';
import * as Cli from '../src/clientes_custodia.js';
import { Ctr } from './apoio/contrato.mjs';
import * as OS from '../src/os.js';
import { Ops } from './apoio/contrato.mjs';

function criarEnvMemoria(extra = {}) {
  const raw = new DatabaseSync(':memory:');
  const wrap = (sql, binds = []) => ({
    _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind(...args) { return wrap(sql, args); },
    async first(col) { const r = raw.prepare(sql).get(...binds); if (!r) return null; return col ? r[col] : r; },
    async all() { return { results: raw.prepare(sql).all(...binds) }; },
    async run() { const i = raw.prepare(sql).run(...binds); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; },
  });
  return {
    ...extra,
    DB: {
      prepare(sql) { return wrap(sql, []); },
      async batch(stmts) { const out = []; for (const s of stmts) out.push(s._isQuery ? await s.all() : await s.run()); return out; },
    },
  };
}

async function prepararBase(extraEnv = {}) {
  const env = criarEnvMemoria(extraEnv);
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (1,'Gestor','gestao@play.test','x','y','gestao','gestao',1)`),
    env.DB.prepare(`INSERT INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (2,'Vendedora','vendas@play.test','x','y','operacao','vendas',1)`),
    env.DB.prepare(`INSERT INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (3,'Estoquista','estoque@play.test','x','y','operacao','estoque',1)`),
    env.DB.prepare(`INSERT INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (4,'Montador','montagem@play.test','x','y','operacao','montagem',1)`),
    env.DB.prepare(`INSERT INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (5,'Personalizador','pers@play.test','x','y','operacao','personalizacao',1)`),
  ]);
  const mkUser = (id, nome, funcao, gestao = false) => ({
    id, nome, email: `${funcao}@play.test`, perfil: gestao ? 'gestao' : 'operacao', funcao, gestao,
    permissoes_efetivas: permissoesEfetivas(funcao, gestao ? 'gestao' : 'operacao', null),
  });
  return {
    env,
    uGestao: mkUser(1, 'Gestor', 'gestao', true),
    uVendas: mkUser(2, 'Vendedora', 'vendas', false),
    uEstoque: mkUser(3, 'Estoquista', 'estoque', false),
    uMontagem: mkUser(4, 'Montador', 'montagem', false),
    uPers: mkUser(5, 'Personalizador', 'personalizacao', false),
  };
}

test('Etapa 1: Central de Pricing, 88 Fontes, Sustentação, cascata de preço e blindagem de custos', async () => {
  const { env, uGestao, uVendas } = await prepararBase();

  const prG = await Cat.listarPricing(env, uGestao);
  assert.ok(prG.itens.length >= 100, `Esperado >= 100 linhas oficiais na Central de Pricing, veio ${prG.itens.length}`);
  assert.equal(prG.pode_editar, true);
  assert.ok(prG.itens.some((x) => x.custo_unit != null), 'Gestão deve ver custo_unit');

  const prV = await Cat.listarPricing(env, uVendas);
  assert.equal(prV.pode_editar, false);
  assert.ok(prV.itens.every((x) => x.custo_unit === undefined), 'Vendas NUNCA pode ver custo_unit');

  await assert.rejects(() => Cat.salvarPricingItem(env, uVendas, 'LATEX-11-LISO', { preco_ar: 99 }), /Somente a gestão/);

  // Altera preço e pacote na Central de Pricing -> calcula custo unitário e reflete ao vivo no produto e nas receitas!
  await Cat.salvarPricingItem(env, uGestao, 'LATEX-11-LISO', { qtd_pacote: 50, custo_pacote: 40.00, preco_ar: 4.50, preco_gas: 16.00 });
  const prG2 = await Cat.listarPricing(env, uGestao);
  const it11 = prG2.itens.find((x) => x.codigo === 'LATEX-11-LISO');
  assert.equal(it11.qtd_pacote, 50);
  assert.equal(it11.custo_pacote, 40);
  assert.equal(it11.custo_unit, 0.8);
  const prods = await Cat.listarProdutos(env, uGestao, new URLSearchParams('marca=Belbal&tamanho=11"&limit=20'));
  const latex11 = prods.itens.find((p) => p.pricing_codigo === 'LATEX-11-LISO');
  assert.ok(latex11, 'Deve existir produto Belbal 11" vinculado a LATEX-11-LISO');
  assert.equal(latex11.preco_ar, 4.50);
  assert.equal(latex11.preco_gas, 16.00);

  // 88 fontes e tabelas de sustentação
  const fontes = await Cat.listarFontes(env, uVendas);
  assert.equal(fontes.total, 88, 'Deve conter exatamente as 88 fontes oficiais');
  assert.equal(fontes.folhas.length, 3);
  const sust = await Cat.obterSustentacao(env, uVendas);
  assert.ok(sust.latex.length > 0 && sust.microfoil.length > 0 && sust.bubbles.length > 0);
});

test('Etapa 2: Catálogo Digital (1.573 SKUs incl. Números & Letras, 62 esgotados, filtros combinados, toggle esgotado, modelos e vitrine pública)', async () => {
  const { env, uGestao, uVendas, uEstoque } = await prepararBase();

  const todosG = await Cat.listarProdutos(env, uGestao, new URLSearchParams('limit=20'));
  assert.equal(todosG.total_disponiveis + todosG.total_esgotados, 1573, 'Catálogo deve ter 1.573 SKUs únicos (1.435 + 138 Números & Letras)');
  assert.equal(todosG.total_esgotados, 62, 'Deve importar os 62 itens marcados ESGOTADO');
  const numLet = await Cat.listarProdutos(env, uGestao, new URLSearchParams('categoria=numero_letra&limit=10'));
  assert.equal(numLet.total, 138, 'Deve listar 138 SKUs de Números e Letras');
  const acess = await Cat.listarProdutos(env, uGestao, new URLSearchParams('categoria=acessorio&limit=30'));
  assert.ok(acess.itens.every((x) => x.preco_ar == null && x.preco_gas == null), 'Acessórios/descartáveis nunca podem ter preço Com Ar ou Com Gás');

  // Vendas não vê esgotados por padrão
  const visVendas = await Cat.listarProdutos(env, uVendas, new URLSearchParams('disponibilidade=todos&limit=50'));
  assert.ok(visVendas.itens.every((x) => !x.esgotado), 'Vendas nunca vê esgotados');

  // Filtros combinados por Marca -> Linha/Tipo da marca
  assert.ok(todosG.filtros.marcas.includes('Belbal') && todosG.filtros.marcas.includes('Qualatex'));
  const belbal = await Cat.listarProdutos(env, uVendas, new URLSearchParams('marca=Belbal&limit=50'));
  assert.ok(belbal.itens.length > 0 && belbal.itens.every((x) => x.marca === 'Belbal'));

  // Toggle Esgotado por Estoque oculta do cliente e bloqueia na Seleção
  const alvo = belbal.itens[0];
  await Cat.alternarEsgotadoProduto(env, uEstoque, alvo.id, { esgotado: true });
  await assert.rejects(
    () => Cat.criarSelecao(env, uVendas, { itens: [{ tipo: 'produto', codigo: alvo.codigo, qtd: 1, modo: 'gas' }] }, 'https://play.test'),
    /esgotado/i
  );

  // Reativa e cria seleção digital /vitrine/:token
  await Cat.alternarEsgotadoProduto(env, uEstoque, alvo.id, { esgotado: false });
  const sel = await Cat.criarSelecao(env, uVendas, {
    titulo: 'Festa Teste',
    cliente_nome: 'Maria',
    fonte_numero: 31,
    texto_personalizacao: 'Parabéns Maria!',
    cor_personalizacao: 'Dourado',
    itens: [{ tipo: 'produto', codigo: alvo.codigo, qtd: 2, modo: 'ar' }],
  }, 'https://play.test');
  assert.ok(sel.codigo.startsWith('ORC-'));
  const htmlVit = await Cat.paginaVitrinePublica(env, sel.token);
  assert.ok(htmlVit.includes(sel.codigo) && htmlVit.includes('Parabéns Maria!') && htmlVit.includes('Great vibes') && !htmlVit.includes('custo_unit'));

  // Se o item ficar esgotado depois de enviar o link, a vitrine pública oculta em tempo real
  await Cat.alternarEsgotadoProduto(env, uGestao, alvo.id, { esgotado: true });
  const htmlVitPos = await Cat.paginaVitrinePublica(env, sel.token);
  assert.ok(!htmlVitPos.includes(alvo.codigo), 'Item esgotado após envio deve sumir da vitrine pública');

  // 260 decorações oficiais 100% auditadas visualmente (11 estúdio + 249 portfólio real, ZERO Butterfly, ZERO composição quebrada!)
  const mods = await Cat.listarModelos(env, uGestao);
  assert.equal(mods.total, 260, 'Deve conter as 260 decorações oficiais auditadas (11 estúdio + 249 portfólio real)');
  const comFoto = mods.itens.filter((x) => Boolean(x.foto_real)).length;
  assert.equal(comFoto, 260, `Todas as 260 decorações devem ter foto real auditada, veio ${comFoto}`);
  const itensZerados = mods.itens.flatMap((x) => x.itens).filter((it) => !it.subtotal_venda || it.subtotal_venda <= 0).length;
  assert.equal(itensZerados, 0, 'Nenhum item cadastrado deve ficar com preço R$ 0,00');
  const detP = await Cat.detalheProduto(env, uVendas, alvo.id);
  assert.equal(detP.codigo, alvo.codigo);
  assert.ok(Array.isArray(detP.variantes));
  const m1 = await Cat.detalheModelo(env, uGestao, 'DEC-001');
  assert.ok(m1.foto_real && m1.itens.length === 0, 'DEC-001 deve ter foto real auditada sem composição quebrada');

  // Catálogo Digital Exportável para Cliente (/catalogo-cliente)
  const htmlExp = await Cat.paginaCatalogoExportavel(env, new URLSearchParams('precos=1'));
  assert.ok(htmlExp.includes('Play Balão · Catálogo Digital') && htmlExp.includes('Salvar PDF') && !htmlExp.includes('custo_unit'));
  assert.ok(!htmlExp.includes(alvo.codigo), 'Item esgotado não pode aparecer no catálogo exportável do cliente');
  assert.equal(m1.preco_modo, 'composicao');
  const mTab = await Cat.salvarModelo(env, uGestao, m1.id, { nome: m1.nome, preco_modo: 'tabela', preco_tabela: 249.90 });
  assert.equal(mTab.preco_modo, 'tabela');
  assert.equal(mTab.preco_venda, 249.90);
});

test('Etapa 3: OS Unificada (Gás + Balão Cheio no mesmo Pedido do Gestor) e Filas por Setor', async () => {
  const { env, uGestao, uEstoque, uMontagem, uPers } = await prepararBase();

  // Prepara cliente, cilindro cheio e contrato assinado para OS Mista
  const cli = await Cli.salvarClienteCustodia(env, uGestao, null, {
    nome: 'Buffet Festa Real', documento: '52998224725', whatsapp: '41999990000',
    rua: 'Rua XV', numero: '500', cep: '80020-310', bairro: 'Centro', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil',
  });
  await Cil.criar(env, uGestao, { codigo: 'PB-0100', tipo: 'T', condicao_op: 'cheio', motivo: 'Inicial' });
  const cilId = await env.DB.prepare(`SELECT id FROM cilindros WHERE codigo = 'PB-0100'`).first('id');
  const ctr = await Ctr.criar(env, uGestao, {
    tipo: 'cilindro', cliente_id: cli.id,
    itens: [{ codigo: 'PB-0100', nome: 'Cilindro PB-0100', qtd: 1, valor_reposicao: 2500 }],
  }, 'https://play.test');
  const tok = ctr.contrato?.token || ctr.token;
  await Ctr.aceitarPublico(env, tok, {
    nome: 'Buffet Festa Real', documento: '52998224725', aceito: true, aceite_entrega_tecnica: true,
  }, '127.0.0.1', 'TestUA');

  // Referência DEC-001 (foto oficial de estúdio)
  const refDec = await Cat.obterReferenciaDecoracao(env, uEstoque, 'DEC-001');
  assert.equal(refDec.tipo_ref, 'modelo');
  assert.ok(String(refDec.foto_referencia || '').includes('DEC-001.jpg'));

  // Estoque abre 1 OS Mista (Gás + Balão Cheio + Pacotes vazios) no mesmo pedido do Gestor
  const res = await Cat.abrirOSUnificada(env, uEstoque, {
    tem_gas: true,
    tem_decoracao: true,
    tipo: 'entrega',
    canal: 'rota',
    cliente_id: cli.id,
    pedido_gestor: 'GEST-9088',
    cilindro_entrega_id: cilId,
    decoracao_codigo: 'DEC-001',
    precisa_personalizacao: true,
    fonte_numero: 31,
    texto_personalizacao: 'Feliz Aniversário!',
    cor_personalizacao: 'Dourado',
    leva_baloes_vazios: true,
    descricao_vazios: '2 pcts 11" azul',
    data_entrega_prevista: '2026-12-28',
    hora_entrega_prevista: '14:00',
  });

  assert.equal(res.escopo, 'mista');
  assert.ok(res.os_numero.startsWith('OS-'));
  assert.ok(res.parada_id > 0);
  assert.ok(res.producao.id > 0);

  // Verifica filas por setor (Estoque, Personalização, Montagem)
  const filaSep = await Cat.listarFilaProducao(env, uEstoque, new URLSearchParams('setor=separacao'));
  assert.equal(filaSep.contadores.separacao, 1);
  assert.equal(filaSep.contadores.personalizacao, 1);
  assert.equal(filaSep.contadores.montagem, 1);
  assert.equal(filaSep.contadores.prontos, 0);

  // Personalizador vê seu setor e conclui personalização
  const filaPers = await Cat.listarFilaProducao(env, uPers);
  assert.equal(filaPers.itens.length, 1);
  assert.equal(filaPers.itens[0].fonte_numero, 31);
  await Cat.avancarEtapaProducao(env, uPers, res.producao.id, { etapa: 'personalizacao', status: 'concluido' });

  // Estoque conclui separação
  await Cat.avancarEtapaProducao(env, uEstoque, res.producao.id, { etapa: 'separacao', status: 'concluido' });

  // Montador conclui montagem -> vai para Prontos / Expedição!
  const fim = await Cat.avancarEtapaProducao(env, uMontagem, res.producao.id, { etapa: 'montagem', status: 'concluido' });
  assert.equal(fim.pronto_expedicao, true);

  const filaProntos = await Cat.listarFilaProducao(env, uEstoque, new URLSearchParams('setor=prontos'));
  assert.equal(filaProntos.itens.length, 1);

  // Lista de OS exibe escopo mista e status da produção
  const osList = await OS.listarOS(env, uEstoque, new URLSearchParams('escopo=mista'));
  assert.equal(osList.itens.length, 1);
  assert.equal(osList.itens[0].decoracao_codigo, 'DEC-001');
  assert.equal(osList.itens[0].status_montagem, 'concluido');
});

test('Etapa 4: Catálogo sem dependência de GPT/OpenAI, zero Butterfly e 260 decorações 100% auditadas com foto real', async () => {
  const { env, uGestao } = await prepararBase();
  const [mods, prods] = await Promise.all([
    Cat.listarModelos(env, uGestao),
    Cat.listarProdutos(env, uGestao, new URLSearchParams('limit=2000')),
  ]);
  assert.ok(prods.total >= 1400, `Esperava >= 1400 produtos no catálogo, achou ${prods.total}`);
  assert.equal(mods.total, 260, `Esperava 260 decorações auditadas no catálogo, achou ${mods.total}`);
  assert.equal(mods.total_com_foto, 260, `Todas as 260 decorações devem ter foto real, achou ${mods.total_com_foto}`);
  assert.equal(mods.total_sem_foto, 0, 'Nenhuma receita sem foto quebrada deve poluir Decorações');
  const comButterfly = prods.itens.filter((p) => /butterfly/i.test(String(p.marca || '')));
  assert.equal(comButterfly.length, 0, 'Nenhum produto deve ter marca Butterfly');

  // Valida enriquecimento real do Gestor (232713 -> Sempertex, Látex Estampado com Gás Hélio, Loc. C-09) e upload manual de foto em Produto e Decoração
  const p232 = await Cat.detalheProduto(env, uGestao, '232713');
  assert.equal(p232.marca, 'Sempertex');
  assert.ok(p232.preco_gas > 0 && String(p232.obs || '').includes('Loc.:'), '232713 deve ter preço com gás hélio e localização real do Gestor');
  const pEdit = await Cat.salvarProduto(env, uGestao, p232.id, { foto_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' });
  assert.equal(pEdit.foto_url, 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', 'Upload manual de foto em produto deve preservar base64 sem quebrar');
  const mEdit = await Cat.salvarModelo(env, uGestao, mods.itens[0].id, { foto_real: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' });
  assert.equal(mEdit.foto_real, 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', 'Upload manual de foto em decoração deve funcionar sem reenviar nome');

  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  assert.ok(!html.includes('OPENAI_API_KEY') && !html.includes('gpt-image-1') && !html.includes('OpenAI'), 'Sistema não deve conter dependências de OpenAI/GPT');
  assert.ok(html.includes('uploadFotoRapidaProduto') && html.includes('uploadFotoRapidaModelo') && html.includes('prod-scale-card'), 'UI deve ter upload manual de foto em produtos/decorações e novo comparativo flutuante');
});

test('Frontend: renderização completa de Catálogo, Pricing, 88 Fontes, Estúdio IA, OS Mista e Produção por perfil', async () => {
  const { env, uGestao, uVendas, uMontagem } = await prepararBase();
  const [prods, mods, prG, prV, fontes, sust, sels, filaProd] = await Promise.all([
    Cat.listarProdutos(env, uGestao, new URLSearchParams('limit=12')),
    Cat.listarModelos(env, uGestao),
    Cat.listarPricing(env, uGestao),
    Cat.listarPricing(env, uVendas),
    Cat.listarFontes(env, uGestao),
    Cat.obterSustentacao(env, uGestao),
    Cat.listarSelecoes(env, uGestao),
    Cat.listarFilaProducao(env, uMontagem),
  ]);

  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  const scriptSrc = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)][1][1].replace(/\bboot\(\)\s*;?\s*$/, '');
  const els = new Map();
  const makeEl = (id) => ({ id, innerHTML: '', textContent: '', value: '', className: '', style: {}, appendChild() {}, remove() {}, focus() {}, querySelector: () => makeEl('q'), querySelectorAll: () => [] });
  for (const id of ['root', 'modal-root', 'submodal-root', 'confirm-root', 'toasts', 'g-drop']) els.set(id, makeEl(id));
  const document = { getElementById: (id) => els.get(id) || makeEl(id), createElement: makeEl, addEventListener() {}, querySelector: () => makeEl('q'), querySelectorAll: () => [] };
  const window = { location: { hash: '', origin: 'https://play-os.test', pathname: '/' }, addEventListener() {}, open() {}, navigator: { clipboard: { writeText: async () => {} } } };
  const ctx = vm.createContext({
    window, document, location: window.location, navigator: window.navigator, console,
    setTimeout: () => 0, clearTimeout: () => {}, fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    URL, URLSearchParams, FormData, Intl, Date, Math, JSON, Object, Array, String, Number, Boolean,
    Set, Map, RegExp, Error, Promise, encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
  });
  vm.runInContext(scriptSrc, ctx);

  ctx.__d = { uGestao, uVendas, uMontagem, prods, mods, prG, prV, fontes, sust, sels, filaProd };
  vm.runInContext(`
    S.eu = __d.uGestao; S.ref = { tamanhos: [] };
    S.catProdData = __d.prods; S.catModData = __d.mods; S.catPricingData = __d.prG;
    S.catFontesData = __d.fontes; S.catSustData = __d.sust; S.catSelecoesData = __d.sels;
    S.prodData = __d.filaProd;
  `, ctx);

  for (const [nome, code] of [
    ['catalogo/produtos', `S.aba='catalogo';S.catSub='produtos';render();`],
    ['catalogo/modelos (Decorações & Arranjos)', `S.aba='catalogo';S.catSub='modelos';render();`],
    ['catalogo/configurador (Bancada Balcão + IA)', `S.aba='catalogo';S.catSub='configurador';S.cfgStudio.resultadosBusca=__d.prods;render();`],
    ['catalogo/configurador com personalização (88 fontes)', `S.aba='catalogo';S.catSub='configurador';S.cfgStudio.personalizacao=true;render();`],
    ['catalogo/fontes (88 individualizadas)', `S.aba='catalogo';S.catSub='fontes';render();`],
    ['gestao/pricing (Motor de Preços em Gestão com Qtd/Pct e R$)', `S.aba='gestao';S.cfgSub='pricing';render();`],
    ['catalogo/selecoes', `S.aba='catalogo';S.catSub='selecoes';render();`],
    ['producao (Kanban Esteira 4 colunas)', `S.eu=__d.uGestao;S.aba='producao';render();`],
    ['producao (Montagem)', `S.eu=__d.uMontagem;S.aba='producao';render();`],
  ]) {
    vm.runInContext(code, ctx);
    const out = els.get('root').innerHTML;
    assert.ok(out.length > 300 && !out.includes('Não foi possível exibir esta tela'), `${nome} falhou ao renderizar`);
    assert.ok(!/\bNaN\b/.test(out), `${nome} contém NaN`);
  }

  // Valida nomes limpos, sem "Modelos & Receitas", sem "Abrir OS" em Seleções, Pricing fora do Catálogo (dentro de Gestão), Kanban na Produção
  vm.runInContext(`S.eu=__d.uGestao;S.aba='catalogo';S.catSub='selecoes';render();`, ctx);
  const htmlCat = els.get('root').innerHTML;
  assert.ok(htmlCat.includes('Decorações &amp; Arranjos') || htmlCat.includes('Decorações & Arranjos'));
  assert.ok(!htmlCat.includes('Modelos &amp; Receitas') && !htmlCat.includes('Modelos & Receitas'));
  assert.ok(!htmlCat.includes('Abrir OS'));
  assert.ok(!htmlCat.includes('Tabela de Preços'), 'Pricing deve ficar em Gestão, não nas abas do Catálogo');

  vm.runInContext(`S.aba='gestao';S.cfgSub='pricing';render();`, ctx);
  const htmlPricing = els.get('root').innerHTML;
  assert.ok(htmlPricing.includes('Qtd/Pct') && htmlPricing.includes('Custo Pct (R$)') && htmlPricing.includes('Central de Pricing'), 'Motor de Pricing em Gestão deve exibir Qtd/Pct e R$');

  vm.runInContext(`S.aba='producao';render();`, ctx);
  const htmlProdK = els.get('root').innerHTML;
  assert.ok(!htmlProdK.includes('Gás + Balão'), 'Botão Nova OS em Produção não deve dizer Gás + Balão');
  assert.ok(htmlProdK.includes('1. Separação') && htmlProdK.includes('2. Personalização') && htmlProdK.includes('3. Montagem') && htmlProdK.includes('4. Prontos'), 'Produção deve renderizar esteira Kanban de 4 colunas');

  // Vendas não vê Central de Pricing nem custos
  vm.runInContext(`S.eu=__d.uVendas;S.catPricingData=__d.prV;S.aba='catalogo';S.catSub='produtos';render();`, ctx);
  assert.ok(!els.get('root').innerHTML.includes('Central de Pricing'), 'Vendas não deve ver Central de Pricing');

  // Nova OS busca no catálogo e exibe campos unificados sem rótulo poluído
  const buscaOs = await Cat.buscarCatalogoParaOS(env, uGestao, new URLSearchParams('q=DEC-001'));
  assert.ok(buscaOs.itens.some((x) => x.codigo === 'DEC-001'), 'Nova OS deve buscar decorações do catálogo por código ou termo');

  vm.runInContext(`
    S.eu = __d.uGestao;
    _W = { modo: 'entrega', tem_gas: true, tem_decoracao: true, decoracao_codigo: 'DEC-001', precisa_personalizacao: true, fonte_numero: '31', leva_baloes_vazios: true, cliente_id: null, pedido_gestor: '', entradas: [], saidas: [], salvando: false };
    renderFluxo();
  `, ctx);
  const modalMista = els.get('modal-root').innerHTML;
  assert.ok(modalMista.includes('Buscar no catálogo') && modalMista.includes('Também leva pacotes/balões vazios do Gestor'));

  // Valida seleção unificada (1 único carrinho) + barra nunca vaza para Produção + botão claro "Ver itens e montar"
  vm.runInContext(`
    S.eu = __d.uGestao;
    S.cfgStudio.itens = [];
    addCarrinhoCat({ tipo: 'produto', codigo: 'P1', nome: 'Balão Teste 1', modo: 'gas', preco_unit: 12.5 });
    addCarrinhoCat({ tipo: 'produto', codigo: 'P2', nome: 'Balão Teste 2', modo: 'ar', preco_unit: 10.74 });
    S.aba = 'catalogo'; S.catSub = 'produtos'; render();
  `, ctx);
  const htmlCatSel = els.get('root').innerHTML;
  assert.ok(htmlCatSel.includes('Montar Orçamento na Produção (2)'), 'Barra no Catálogo deve levar direto ao Orçamento na Produção com os 2 itens');
  assert.ok(htmlCatSel.includes('1. Vitrine') && htmlCatSel.includes('2. Decorações') && htmlCatSel.includes('3. Fontes (88)'), 'Catálogo limpo deve exibir apenas Vitrine, Decorações e Fontes');

  vm.runInContext(`S.aba = 'producao'; render();`, ctx);
  const htmlProdSel = els.get('root').innerHTML;
  assert.ok(!htmlProdSel.includes('cat-cart-bar'), 'Barra de seleção do Catálogo NUNCA pode vazar para a tela de Produção');
  assert.ok(htmlProdSel.includes('Montar Orçamento (2)'), 'Aba de orçamento dentro da Produção deve mostrar a contagem dos 2 itens');

  // Trilhos únicos por função (Vendas, Montagem, Personalização, Motorista)
  vm.runInContext(`S.eu = __d.uVendas; S.aba = 'catalogo'; S.catSub = 'produtos'; render();`, ctx);
  const htmlVendas = els.get('root').innerHTML;
  assert.ok(htmlVendas.includes('Catálogo') && htmlVendas.includes('Produção') && htmlVendas.includes('Clientes'));
  assert.ok(htmlVendas.includes('>Hoje<'), 'Vendas começa pela fila do dia (28/12/2026)');
  assert.ok(!htmlVendas.includes('>Cilindros<') && !htmlVendas.includes('>Expedição<'), 'Vendas não deve ver abas operacionais fora do seu trilho');

  vm.runInContext(`S.eu = __d.uMontagem; S.aba = 'producao'; S.prodSetor = 'montagem'; render();`, ctx);
  const htmlMont = els.get('root').innerHTML;
  assert.ok(htmlMont.includes('Minha Fila') && htmlMont.includes('Decorações') && !htmlMont.includes('Cilindros'));

  vm.runInContext(`S.eu = { id: 9, nome: 'Motorista', funcao: 'motorista', gestao: false, permissoes: [] }; S.aba = 'rotas'; render();`, ctx);
  const htmlMot = els.get('root').innerHTML;
  assert.ok(htmlMot.includes('Minhas Rotas') && !htmlMot.includes('>Catálogo<') && !htmlMot.includes('>Clientes<'));

  // Valida ordem de preços padronizada: Vazio -> Com Ar -> Com Gás no Pricing e na Vitrine
  const idxVazPr = htmlPricing.indexOf('Vazio / Pct (R$)');
  const idxArPr = htmlPricing.indexOf('Com Ar (R$)');
  const idxGasPr = htmlPricing.indexOf('Com Gás (R$)');
  assert.ok(idxVazPr > 0 && idxArPr > idxVazPr && idxGasPr > idxArPr, 'Central de Pricing deve exibir colunas na ordem Vazio -> Com Ar -> Com Gás');

  // Valida página exportável (/catalogo-cliente) com botão Voltar e ordem Vazio -> Com Ar -> Com Gás
  const htmlExport = await Cat.paginaCatalogoExportavel(env, new URLSearchParams('precos=1'));
  assert.ok(htmlExport.includes('← Voltar') && htmlExport.includes('voltarSistema()'), 'Catálogo exportável deve ter botão Voltar');
  const iVazE = htmlExport.indexOf('Vazio \'');
  const iArE = htmlExport.indexOf('Com Ar \'');
  const iGasE = htmlExport.indexOf('Com Gás \'');
  assert.ok(iVazE > 0 && iArE > iVazE && iGasE > iArE, 'Catálogo exportável deve exibir preços na ordem Vazio -> Com Ar -> Com Gás');

  // Valida drag-and-drop do Kanban da Produção e os 3 botões focados em pedidos/orçamentos (Carga WM, Encher e Identificar ficam em Cilindros)
  assert.ok(htmlProdK.includes('ondrop="pkDrop(event,\'separacao\')"') && htmlProdK.includes('ondrop="pkDrop(event,\'prontos\')"'), 'Kanban de Produção deve suportar drag-and-drop nas 4 colunas');
  assert.ok(htmlProdK.includes('Nova OS · Cilindro / Gás') && htmlProdK.includes('Nova OS · Balão / Decoração') && htmlProdK.includes('Nova OS · Retirada de Cilindro') && htmlProdK.includes('Montar Orçamento (Balão Cheio)'), 'Produção deve concentrar abertura de OS e Montar Orçamento');
  assert.ok(!htmlProdK.includes('Carga White Martins'), 'Carga White Martins deve ficar em Cilindros, não em Produção');

  vm.runInContext(`S.eu=__d.uGestao;S.aba='inicio';render();`, ctx);
  const htmlHoje = els.get('root').innerHTML;
  assert.ok(!htmlHoje.includes('hero-actions'), 'Hoje não deve mais exibir os 4 botões de abertura de OS');

  // Ordem dos módulos (briefing de 29/12/2026, item 2): Hoje, Comercial, Vendas, Catálogo, Produção, Estoque,
  // Cilindros e gás, Contratos, Expedição, Gestão, Configurações. Cada perfil vê só os que usa, sempre nessa ordem.
  const nav = htmlHoje.slice(htmlHoje.indexOf('sb-nav'), htmlHoje.indexOf('sb-foot'));
  const ordem = ['Hoje', 'Comercial', 'Vendas', 'Catálogo', 'Produção', 'Estoque', 'Cilindros e gás', 'Contratos', 'Expedição', 'Gestão', 'Configurações'];
  const pos = ordem.map((m) => [m, nav.indexOf(`<span>${m}</span>`)]).filter(([, i]) => i >= 0);
  for (const m of ['Hoje', 'Catálogo', 'Produção', 'Cilindros e gás', 'Contratos', 'Expedição', 'Gestão', 'Configurações']) {
    assert.ok(pos.some(([n]) => n === m), `A gestão vê o módulo ${m}`);
  }
  assert.deepEqual(pos.map(([n]) => n), [...pos].sort((a, b) => a[1] - b[1]).map(([n]) => n), 'Menu lateral segue a ordem dos 11 módulos');

  // Valida fluxo Catálogo -> Montar Orçamento -> Efetivar Pedido -> Produção e fotos padrão Play Balão em DEC-001..DEC-004
  const mod1 = await Cat.detalheModelo(env, uGestao, 'DEC-001');
  assert.ok(String(mod1.foto_real || '').includes('/catalogo/decoracoes/DEC-001.jpg'), 'DEC-001 deve carregar foto padrão Play Balão');
  assert.ok(html.includes('Efetivar Pedido → Produção') && html.includes('pb-studio-stage'), 'Catálogo deve ter botão Efetivar Pedido -> Produção e palco padrão Play Balão');

  // Valida integridade 100% das 260 decorações (sem folhas de catálogo A4, sem composições quebradas, sem fotos banidas)
  assert.ok(!mods.itens.some((m) => /cat[aá]logo/i.test(m.obs || '')), 'Nenhuma página de catálogo A4 deve entrar em Decorações');
  assert.ok(mods.itens.every((m) => Boolean(m.foto_real)), 'Todas as decorações visíveis devem ter foto real auditada');
  assert.ok(mods.itens.every((m) => m.itens.length === 0), 'Nenhuma decoração deve carregar composições quebradas/inventadas');

  // Valida modal rico da Produção, drag-and-drop blindado e escJs contra apóstrofos
  assert.ok(html.includes('function abrirDetalheProducao(') && html.includes('function imprimirFichaProducao('), 'Produção deve ter modal rico de ficha completa e impressão');
  assert.ok(html.includes('function pkDragOver(') && html.includes('function expDrop('), 'Kanbans de Produção e Expedição devem suportar drag-and-drop');
  assert.ok(html.includes('const escJs ='), 'UI deve ter helper escJs para blindar onclick contra apóstrofos');

  // Valida transição automática Produção -> Expedição (Uber / Retirada na Loja / Entrega Play) + Taxas oficiais Play Balão
  assert.equal(Ops.calcularTaxaEntregaPlay({ escopo: 'decoracao', cidade: 'Curitiba', modalidade: 'entrega_play' }).valor, 44);
  assert.equal(Ops.calcularTaxaEntregaPlay({ escopo: 'decoracao', cidade: 'Colombo', modalidade: 'entrega_play' }).valor, 54);
  assert.equal(Ops.calcularTaxaEntregaPlay({ escopo: 'gas', tipo: 'entrega', cidade: 'Curitiba', modalidade: 'entrega_play' }).valor, 0);
  assert.equal(Ops.calcularTaxaEntregaPlay({ escopo: 'gas', tipo: 'troca', cidade: 'Curitiba', bairro: 'Hauer', modalidade: 'entrega_play' }).valor, 20);
  assert.equal(Ops.calcularTaxaEntregaPlay({ escopo: 'decoracao', cidade: 'Curitiba', modalidade: 'retirada_loja' }).valor, 0);
  assert.equal(Ops.calcularTaxaEntregaPlay({ escopo: 'decoracao', cidade: 'Curitiba', modalidade: 'uber_app' }).valor, 0);

  const rCliUber = await env.DB.prepare(`INSERT INTO clientes (nome, documento, documento_limpo, bairro, cidade) VALUES ('Cliente Uber Teste','11144477735','11144477735','Hauer','Curitiba')`).run();
  const cliIdUber = rCliUber.meta.last_row_id;
  const osUber = await Cat.abrirOSUnificada(env, uGestao, {
    tem_gas: false,
    tem_decoracao: true,
    modalidade_expedicao: 'uber_app',
    cliente_id: cliIdUber,
    pedido_gestor: 'G-UBER-99',
    decoracao_codigo: 'DEC-002',
    data_entrega_prevista: '2026-12-24',
    hora_entrega_prevista: '15:00',
  });
  // Enquanto estiver em produção, não suja a fila de prontos da Expedição
  const expAntes = await Ops.listarLogistica(env, uGestao, new URLSearchParams());
  assert.ok(!expAntes.paradas.some((p) => p.id === osUber.parada_id), 'Enquanto em produção, parada fica aguardando_producao');
  // Ao concluir a última etapa (mover para Prontos), entra AUTOMATICAMENTE na Expedição!
  const avRes = await Cat.avancarEtapaProducao(env, uGestao, osUber.producao.id, { coluna_destino: 'prontos' });
  assert.equal(avRes.enviado_expedicao, true, 'Finalizar esteira de produção deve liberar automaticamente para a Expedição');
  const expDepois = await Ops.listarLogistica(env, uGestao, new URLSearchParams());
  const parUber = expDepois.paradas.find((p) => p.id === osUber.parada_id);
  assert.ok(parUber && parUber.status === 'pendente' && parUber.modalidade === 'uber_app', 'Parada Uber deve aparecer pronta na Expedição automaticamente');
  // Concluir despacho para Uber sem cilindro (só balão cheio) deve funcionar perfeitamente
  const concUber = await Ops.concluirParada(env, uGestao, parUber.id, { entregador_app: 'Carlos · Onix Prata ABC-1D23', evidencia: 'Enviado no porta-malas' });
  assert.equal(concUber.ok, true, 'Despacho de balões para Uber/App sem cilindro deve concluir normalmente');

  // Valida lançamento manual de medidas (Altura / Largura) pelo vendedor sem alterar preços
  const rVend = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao) VALUES ('Vendedor Balcão','vend@play.test','x','y','operacao','vendas')`).run();
  const uVendedor = { id: rVend.meta.last_row_id, nome: 'Vendedor Balcão', funcao: 'vendas', perfil: 'operacao', gestao: false };
  const uMotorista = { id: rVend.meta.last_row_id, nome: 'Wagner Motorista', funcao: 'motorista', perfil: 'operacao', gestao: false };

  const dec013Antes = await Cat.detalheModelo(env, uVendedor, 'DEC-013');
  assert.equal(dec013Antes.altura_m, null, 'DEC-013 não deve ter altura inventada');
  assert.equal(dec013Antes.largura_m, null, 'DEC-013 não deve ter largura inventada');
  assert.equal(dec013Antes.dimensoes_label, null, 'DEC-013 sem medidas deve ter dimensoes_label null');

  const dec001Atual = await Cat.detalheModelo(env, uVendedor, 'DEC-001');
  assert.equal(dec001Atual.altura_m, 2.3, 'DEC-001 deve carregar altura inicial cadastrada (2,30 m)');
  assert.equal(dec001Atual.largura_m, null, 'DEC-001 não deve inventar largura');

  // Vendedor lança altura e largura manualmente (aceitando vírgula)
  const dec013Depois = await Cat.salvarDimensoesModelo(env, uVendedor, 'DEC-013', { altura_m: '1,85', largura_m: '1,10' });
  assert.equal(dec013Depois.altura_m, 1.85);
  assert.equal(dec013Depois.largura_m, 1.1);
  assert.equal(dec013Depois.dimensoes_label, '1,85 m alt × 1,10 m larg');
  assert.equal(dec013Depois.preco_venda, dec013Antes.preco_venda, 'Lançar medidas não pode alterar preço');

  // Vendedor pode limpar medidas deixando em branco
  const dec013Limpo = await Cat.salvarDimensoesModelo(env, uVendedor, 'DEC-013', { altura_m: '', largura_m: '' });
  assert.equal(dec013Limpo.altura_m, null);
  assert.equal(dec013Limpo.largura_m, null);

  // Valida rejeição de medida inválida e de perfil sem permissão de catálogo
  await assert.rejects(() => Cat.salvarDimensoesModelo(env, uVendedor, 'DEC-013', { altura_m: '-1' }), /inválida/i);
  await assert.rejects(() => Cat.salvarDimensoesModelo(env, uMotorista, 'DEC-013', { altura_m: '1.50' }), /Sem permissão/i);
  assert.ok(html.includes('salvarDimensoesModeloRapido(') && html.includes('name="altura_m"') && html.includes('name="largura_m"'), 'UI deve exibir campos manuais de altura e largura para o vendedor');
});
