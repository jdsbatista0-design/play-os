// Bateria massiva de auditoria End-to-End, integridade de assets, fuzzing de rotas HTTP,
// validação sintática de 100% dos onclicks gerados (com apóstrofos/aspas/acentos) e matriz RBAC nos 7 perfis!
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { abrirEnvSqlite } from '../scripts/demo_gerar.mjs';
import { garantirEsquema } from '../src/esquema.js';
import { permissoesEfetivas, hashSenha, entrar, cookieSessao } from '../src/acesso.js';
import * as Cat from '../src/catalogo.js';
import { Ops, FOTO } from './apoio/contrato.mjs';
import { PRODUTOS_INICIAL, MODELOS_INICIAL, FONTES_INICIAL, PRICING_INICIAL } from '../src/catalogo_dados.js';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.html') || url.endsWith('.txt')) {
      const txt = fs.readFileSync(fileURLToPath(url), 'utf8');
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(txt)};` };
    }
    if (url.endsWith('.png')) {
      const buf = fs.readFileSync(fileURLToPath(url));
      const b64 = buf.toString('base64');
      return {
        format: 'module',
        shortCircuit: true,
        source: `const b = Buffer.from(${JSON.stringify(b64)}, 'base64'); export default b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);`,
      };
    }
    return nextLoad(url, context);
  },
});
const { default: worker } = await import('../src/index.js');

function criarEnvMemoria() {
  const e = abrirEnvSqlite(':memory:');
  return { DB: e.DB };
}

function extrairHandlersOn(html) {
  const out = [];
  for (const m of html.matchAll(/\son(?:click|change|submit|input|drop|dragstart|dragover|dragleave)="([^"]*)"/gi)) {
    const decoded = m[1]
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
    out.push(decoded);
  }
  return out;
}

test('Auditoria 1: Integridade física 100% dos assets (260 decorações + 1.435 produtos + 88 fontes) e zero Butterfly', () => {
  const pubRoot = path.resolve('public');

  // 260 decorações: arquivo físico existe, > 4KB, zero Butterfly no texto, zero composição quebrada
  assert.equal(MODELOS_INICIAL.length, 260);
  let checkedDec = 0;
  for (const m of MODELOS_INICIAL) {
    assert.ok(m.foto_real, `${m.codigo} sem foto_real`);
    const rel = m.foto_real.split('?')[0].replace(/^\//, '');
    const fp = path.join(pubRoot, rel);
    assert.ok(fs.existsSync(fp), `Foto ausente no disco: ${m.codigo} -> ${fp}`);
    const st = fs.statSync(fp);
    assert.ok(st.size > 4000, `Foto corrompida/vazia (${st.size}B): ${m.codigo}`);
    assert.ok(!/butterfly/i.test(`${m.nome} ${m.tema} ${m.descricao} ${m.obs || ''}`), `Butterfly no texto de ${m.codigo}`);
    assert.equal((m.itens || []).length, 0, `${m.codigo} não deve ter composição quebrada`);
    checkedDec++;
  }
  assert.equal(checkedDec, 260);

  // 1.435 produtos: arquivo físico existe quando foto_url definido, zero marca Butterfly, preços não-negativos
  assert.equal(PRODUTOS_INICIAL.length, 1573);
  let fotosProdOk = 0;
  for (const p of PRODUTOS_INICIAL) {
    assert.ok(!/butterfly/i.test(String(p.marca || '')), `Marca Butterfly em produto ${p.codigo}`);
    if (p.foto_url) {
      const rel = p.foto_url.split('?')[0].replace(/^\//, '');
      const fp = path.join(pubRoot, rel);
      assert.ok(fs.existsSync(fp), `Foto de produto ausente: ${p.codigo} -> ${fp}`);
      fotosProdOk++;
    }
    for (const k of ['preco_vazio_override', 'preco_ar_override', 'preco_gas_override']) {
      if (p[k] != null) assert.ok(Number.isFinite(Number(p[k])) && Number(p[k]) >= 0, `Preço inválido em ${p.codigo}.${k}`);
    }
  }
  assert.ok(fotosProdOk >= 1350, `Esperava >= 1350 produtos com foto no disco, achou ${fotosProdOk}`);

  // 88 fontes individuais: todas existem no disco
  assert.equal(FONTES_INICIAL.length, 88);
  for (const f of FONTES_INICIAL) {
    const fp = path.join(pubRoot, 'catalogo', 'fontes', `f${String(f.numero).padStart(2, '0')}.jpg`);
    assert.ok(fs.existsSync(fp), `Tira de fonte ausente: ${fp}`);
  }

  // Pricing: nenhuma linha com valores negativos ou NaN
  for (const pr of PRICING_INICIAL) {
    assert.ok(pr.codigo && pr.nome);
    for (const k of ['custo_unit', 'preco_ar', 'preco_gas', 'preco_vazio']) {
      if (pr[k] != null) assert.ok(Number.isFinite(Number(pr[k])) && Number(pr[k]) >= 0, `Pricing inválido ${pr.codigo}.${k}`);
    }
  }
});

test('Auditoria 2: Validação sintática de 100% dos onclicks gerados em TODOS os 260 modelos, 100 produtos variados (com aspas/apóstrofos) e ficha rica de Produção', async () => {
  const { DB } = criarEnvMemoria();
  const env = { DB };
  await garantirEsquema(env);
  const uG = { id: 1, nome: 'Gestor', funcao: 'admin', perfil: 'admin', gestao: true, permissoes: permissoesEfetivas({ funcao: 'admin', perfil: 'admin' }) };

  await Cat.garantirCatalogoPopulado(env);
  const [mods, prods] = await Promise.all([
    Cat.listarModelos(env, uG),
    Cat.listarProdutos(env, uG, new URLSearchParams('limit=1500')),
  ]);

  // Injeta apóstrofos e aspas duplas em nomes para stress-testar escJs!
  const modStress = [
    ...mods.itens,
    { ...mods.itens[0], id: 9999, codigo: 'DEC-STRESS', nome: "Arranjo 'LOVE' & Mother's Day 11\" Especial" },
  ];
  const prodStress = [
    ...prods.itens.slice(0, 120),
    { ...prods.itens[0], id: 9999, codigo: 'STRESS-1', nome: "Balão 'Happy' Mother's Day 18\" Azul" },
  ];

  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  const scriptSrc = html.match(/<script>([\s\S]*?)<\/script>/)[1];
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

  // 1) Renderiza TODOS os 261 modelos e valida sintaxe JS de CADA handler onclick gerado!
  ctx.__mods = { ...mods, itens: modStress, total: modStress.length };
  ctx.__prods = { ...prods, itens: prodStress, total: prodStress.length };
  ctx.__uG = uG;
  vm.runInContext(`
    S.eu = __uG; S.ref = { tamanhos: [] };
    S.catModData = __mods; S.catProdData = __prods;
    S.aba = 'catalogo'; S.catSub = 'modelos'; render();
  `, ctx);
  const htmlMods = els.get('root').innerHTML;
  const hMods = extrairHandlersOn(htmlMods);
  assert.ok(hMods.length >= 700, `Esperava >= 700 handlers em modelos, achou ${hMods.length}`);
  for (const expr of hMods) {
    assert.doesNotThrow(() => new Function('event', expr), `Handler JS inválido em Decorações: ${expr}`);
  }

  // 2) Renderiza modal de detalhe do modelo com apóstrofo 'LOVE' e aspas 11" e valida cada onclick (incluindo zoom da foto!)
  ctx.__mStress = modStress[modStress.length - 1];
  vm.runInContext(`
    const m = __mStress;
    const fotosShow = [m.foto_real];
    // Simula renderização do modal exatamente como abrirDetalheModelo faz
    const _origApi = api;
    api = async () => m;
    abrirDetalheModelo('DEC-STRESS').then(() => { api = _origApi; });
  `, ctx);
  await new Promise((r) => setTimeout(r, 15));
  const modalDecHtml = els.get('modal-root').innerHTML;
  assert.ok(modalDecHtml.includes('verImagemAmpliada'), 'Modal de decoração deve ter zoom de imagem');
  for (const expr of extrairHandlersOn(modalDecHtml)) {
    assert.doesNotThrow(() => new Function('event', expr), `Handler JS inválido no modal de decoração 'LOVE': ${expr}`);
  }

  // 3) Renderiza 121 produtos (incluindo apóstrofo + aspas) e valida TODOS os onclicks + modal de ficha de produto
  vm.runInContext(`S.aba='catalogo'; S.catSub='produtos'; render();`, ctx);
  for (const expr of extrairHandlersOn(els.get('root').innerHTML)) {
    assert.doesNotThrow(() => new Function('event', expr), `Handler JS inválido em Produtos: ${expr}`);
  }
  vm.runInContext(`renderModalFichaProduto(__prods.itens[__prods.itens.length - 1]);`, ctx);
  for (const expr of extrairHandlersOn(els.get('modal-root').innerHTML)) {
    assert.doesNotThrow(() => new Function('event', expr), `Handler JS inválido na Ficha do Produto: ${expr}`);
  }

  // 4) Renderiza Produção (Kanban) + Modal RICO de Detalhes da Produção (com cliente contendo apóstrofo "D'Avila")
  ctx.__prodItem = {
    id: 77, os_id: 77, os_numero: 'OS-00077', os_escopo: 'mista', os_canal: 'rota',
    modalidade_expedicao: 'uber_app', taxa_entrega: 0, pedido_gestor: 'G-7777',
    titulo: "Arco 'LOVE' + Balão D'Avila", cliente_id: 1, cliente_nome: "Buffet D'Avila's Festas",
    cliente_whatsapp: '41999998888', cliente_endereco: "Rua D'Oeste, 100", cliente_bairro: 'Hauer', cliente_cidade: 'Curitiba',
    foto_referencia: '/catalogo/decoracoes/DEC-001.jpg', precisa_personalizacao: true,
    fonte_numero: 31, fonte_nome: 'Great Vibes', texto_personalizacao: "Parabéns D'Avila!", cor_personalizacao: 'Dourado',
    leva_baloes_vazios: true, descricao_vazios: '2 pcts 11" pérola',
    itens_separacao: [{ qtd: 5, item: "Balão 11\" 'Ouro'", codigo_sku: '232713', modo: 'gas', sku_foto: '/catalogo/prod/232713.jpg', sku_obs: 'Loc.: C-09' }],
    status_separacao: 'concluido', status_personalizacao: 'pendente', status_montagem: 'pendente', pronto_expedicao: false,
    parada_id: 12, cilindro_codigo: 'PB-0001', cilindro_tipo: 'T', cilindro_tipo_nome: 'T', cilindro_m3: 7.8,
    contrato_codigo: 'CTR-2026-001', contrato_assinado_em: '2026-12-24 10:00:00',
    data_entrega: '2026-12-24', hora_entrega: '15:00',
  };
  vm.runInContext(`
    S.prodData = { itens: [__prodItem], contadores: { separacao: 0, personalizacao: 1, montagem: 1, prontos: 0, total: 1 } };
    S.aba = 'producao'; render();
    abrirDetalheProducao(77);
  `, ctx);
  const htmlProdBoard = els.get('root').innerHTML;
  const htmlProdModal = els.get('modal-root').innerHTML;
  assert.ok(htmlProdModal.includes('Lista Completa de Separação') && htmlProdModal.includes('Loc.: C-09') && htmlProdModal.includes('Imprimir Ficha / Comprovante'));
  for (const expr of [...extrairHandlersOn(htmlProdBoard), ...extrairHandlersOn(htmlProdModal)]) {
    assert.doesNotThrow(() => new Function('event', expr), `Handler JS inválido em Produção: ${expr}`);
  }
});

test('Auditoria 3: Matriz completa HTTP + RBAC nos 7 perfis + Fuzzing de rotas contra o Worker real (0 erros 500)', async () => {
  const { DB } = criarEnvMemoria();
  const env = { DB, ASSETS: { fetch: async () => new Response('ok') } };
  await garantirEsquema(env);

  // Cria os 7 perfis oficiais
  const perfis = [
    ['gestao', 'admin', 'gestao'],
    ['estoque', 'estoque', 'operacao'],
    ['motorista', 'motorista', 'operacao'],
    ['coordenacao', 'coordenacao', 'operacao'],
    ['vendas', 'vendas', 'vendas'],
    ['montagem', 'montagem', 'operacao'],
    ['personalizacao', 'personalizacao', 'operacao'],
  ];
  const cookies = {};
  const { hash: sHash, sal: sSal } = await hashSenha('audit1234');
  for (const [slug, funcao, perfil] of perfis) {
    await DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, funcao, perfil, ativo) VALUES (?,?,?,?,?,?,1)`)
      .bind(`User ${slug}`, `${slug}@audit.local`, sHash, sSal, funcao, perfil).run();
    const resLogin = await entrar(env, `${slug}@audit.local`, 'audit1234', '127.0.0.1');
    cookies[slug] = cookieSessao(resLogin.token, new Request('https://play-os.test/')).split(';')[0];
  }

  const req = async (method, urlPath, perfilSlug = 'gestao', body = null) => {
    const headers = { 'content-type': 'application/json' };
    if (perfilSlug) headers.cookie = cookies[perfilSlug];
    const init = { method, headers };
    if (body != null) init.body = JSON.stringify(body);
    return await worker.fetch(new Request(`https://play-os.test${urlPath}`, init), env, {});
  };

  // 1) Anônimo bloqueado (401) em todas as rotas privadas
  const rotasPrivadas = [
    '/api/eu', '/api/boot', '/api/visao-geral', '/api/cilindros', '/api/clientes', '/api/logistica',
    '/api/os', '/api/central', '/api/caca', '/api/pricing', '/api/catalogo/produtos',
    '/api/catalogo/modelos', '/api/catalogo/fontes', '/api/producao', '/api/gestao/balanco-gas',
  ];
  for (const ep of rotasPrivadas) {
    const res = await req('GET', ep, null);
    assert.equal(res.status, 401, `Rota privada ${ep} deveria retornar 401 para anônimo, retornou ${res.status}`);
  }

  // 2) Varredura GET de TODAS as 29 rotas principais em TODOS os 7 perfis (203 requisições): NENHUMA pode dar 500!
  let totalReqs = 0;
  const rotasGet = [
    '/api/eu', '/api/boot', '/api/visao-geral', '/api/gestao-vista', '/api/cilindros', '/api/cilindros/matriz',
    '/api/clientes', '/api/clientes-custodia', '/api/contratos', '/api/contratos/modelos', '/api/logistica',
    '/api/operacoes', '/api/provisorios', '/api/inventarios', '/api/os', '/api/os/indicadores',
    '/api/central', '/api/caca', '/api/diarias', '/api/pricing',
    '/api/catalogo/produtos?limit=20', '/api/catalogo/modelos', '/api/catalogo/fontes',
    '/api/catalogo/sustentacao', '/api/catalogo/selecoes', '/api/producao',
    '/api/gestao/balanco-gas', '/api/gestao/excecoes', '/api/gestao/utilizacao',
    '/api/usuarios', '/api/auditoria', '/api/prorrogacoes', '/api/parametros',
  ];
  for (const [slug] of perfis) {
    for (const ep of rotasGet) {
      const res = await req('GET', ep, slug);
      totalReqs++;
      assert.ok(res.status !== 500, `ERRO 500 em GET ${ep} como ${slug}: ${await res.clone().text()}`);
      assert.ok([200, 403].includes(res.status), `Status inesperado ${res.status} em GET ${ep} como ${slug}`);
    }
  }

  // 3) Fuzzing de busca com payloads hostis (SQLi, XSS, apóstrofos, %, unicode, strings enormes)
  const payloadsFuzz = [
    "' OR '1'='1", '"; DROP TABLE cilindros;--', '<script>alert(1)</script>',
    '%%%%%', "D'Avila's 11\" \"LOVE\"", 'áéíóúçñü🎈🚀', 'a'.repeat(400),
  ];
  for (const q of payloadsFuzz) {
    const qe = encodeURIComponent(q);
    for (const ep of [`/api/catalogo/produtos?q=${qe}&limit=10`, `/api/catalogo/modelos?q=${qe}`, `/api/clientes?q=${qe}`, `/api/cilindros?q=${qe}`, `/api/producao?q=${qe}`, `/api/os?q=${qe}`]) {
      const res = await req('GET', ep, 'gestao');
      totalReqs++;
      assert.equal(res.status, 200, `Fuzz falhou em ${ep} -> status ${res.status}`);
    }
  }

  // 4) IDs inexistentes / malformados nunca podem dar 500
  for (const ep of ['/api/catalogo/produtos/NAOEXISTE-999', '/api/catalogo/modelos/DEC-99999', '/api/logistica/999999/foto', '/api/cilindros/NAOEXISTE']) {
    const res = await req('GET', ep, 'gestao');
    totalReqs++;
    assert.ok([400, 404].includes(res.status), `ID inexistente em ${ep} deu ${res.status}`);
  }

  // 5) RBAC crítico: Vendas não edita pricing (403); Motorista não edita pricing nem cria usuário (403)
  assert.equal((await req('POST', '/api/pricing', 'vendas', { codigo: 'HACK', nome: 'X' })).status, 403);
  assert.equal((await req('POST', '/api/pricing', 'motorista', { codigo: 'HACK', nome: 'X' })).status, 403);
  assert.equal((await req('POST', '/api/usuarios', 'motorista', { nome: 'X', email: 'x@x.com', funcao: 'vendas' })).status, 403);
  totalReqs += 3;

  // 6) Páginas públicas HTML (/catalogo-cliente e /) nunca dão 500
  const pubCat = await req('GET', '/catalogo-cliente', null);
  assert.equal(pubCat.status, 200);
  const pubHtml = await pubCat.text();
  assert.ok(pubHtml.includes('Play Balão') && pubHtml.includes('← Voltar'));
  totalReqs++;

  assert.ok(totalReqs >= 220, `Bateria HTTP deve rodar >= 220 requisições, rodou ${totalReqs}`);
});

test('Auditoria 4: Fluxos E2E reais com estado (Catálogo → ORC → Produção → Expedição automática → Loja/Uber/Rota + Gás/Comodato/Bloqueio Residual + Pricing)', async () => {
  const { DB } = criarEnvMemoria();
  const env = { DB, ASSETS: { fetch: async () => new Response('ok') } };
  await garantirEsquema(env);

  const { hash: sHash, sal: sSal } = await hashSenha('e2e12345');
  await DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, funcao, perfil, ativo) VALUES (?,?,?,?,?,?,1)`)
    .bind('Admin E2E', 'admin@e2e.local', sHash, sSal, 'admin', 'gestao').run();
  await DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, funcao, perfil, ativo) VALUES (?,?,?,?,?,?,1)`)
    .bind('Motorista E2E', 'mot@e2e.local', sHash, sSal, 'motorista', 'operacao').run();

  const ckGestao = cookieSessao((await entrar(env, 'admin@e2e.local', 'e2e12345', '127.0.0.1')).token, new Request('https://play-os.test/')).split(';')[0];
  const ckMot = cookieSessao((await entrar(env, 'mot@e2e.local', 'e2e12345', '127.0.0.1')).token, new Request('https://play-os.test/')).split(';')[0];

  const apiCall = async (method, urlPath, body = null, ck = ckGestao) => {
    const headers = { 'content-type': 'application/json', 'X-PB': '1', origin: 'https://play-os.test' };
    if (ck) headers.cookie = ck;
    const init = { method, headers };
    if (body != null) init.body = JSON.stringify(body);
    const res = await worker.fetch(new Request(`https://play-os.test${urlPath}`, init), env, {});
    const txt = await res.text();
    let json = null;
    try { json = JSON.parse(txt); } catch {}
    return { status: res.status, json, text: txt };
  };

  // 0) Proteção CSRF: POST sem cabeçalho X-PB: 1 deve ser recusado com 403
  const rSemCsrf = await worker.fetch(new Request('https://play-os.test/api/clientes-custodia', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: ckGestao }, body: JSON.stringify({ nome: 'Teste' }),
  }), env, {});
  assert.equal(rSemCsrf.status, 403, 'POST sem X-PB deve retornar 403');

  // 1) Criar cliente com apóstrofo no nome + 2 cilindros (1 cheio, 1 parcial/residual)
  const rCli = await apiCall('POST', '/api/clientes-custodia', {
    nome: "Cris Balões & D'Avila", documento: '11222333000181', whatsapp: '41999991111',
    rua: 'Rua Ten. Francisco Ferreira de Souza', numero: '500', bairro: 'Hauer',
    cidade: 'Curitiba', estado: 'PR', cep: '81630010', pais: 'Brasil',
  });
  assert.equal(rCli.status, 200, `Falha criar cliente: ${rCli.text}`);
  const cliId = rCli.json.id || rCli.json.cliente?.id;
  assert.ok(cliId, 'Cliente deve retornar ID');

  const rCilCheio = await apiCall('POST', '/api/cilindros', {
    tipo: 'T', localizacao: 'na_play', condicao_op: 'cheio', bar_atual: 200, numero_gravado: 'SER-001',
  });
  assert.equal(rCilCheio.status, 200, `Falha criar cilindro cheio: ${rCilCheio.text}`);
  const rCilResid = await apiCall('POST', '/api/cilindros', {
    tipo: 'T', localizacao: 'na_play', condicao_op: 'parcial', bar_atual: 60, numero_gravado: 'SER-002',
  });
  assert.equal(rCilResid.status, 200, `Falha criar cilindro residual: ${rCilResid.text}`);

  const rListCil = await apiCall('GET', '/api/cilindros');
  const cilsList = rListCil.json.itens || rListCil.json.cilindros || rListCil.json;
  const cilCheioObj = cilsList.find((c) => c.numero_gravado === 'SER-001');
  const cilResidObj = cilsList.find((c) => c.numero_gravado === 'SER-002');
  assert.ok(cilCheioObj?.codigo && cilResidObj?.codigo, 'Cilindros criados devem aparecer em GET /api/cilindros');
  const cilCheioId = cilCheioObj.id;
  const cilCheioCod = cilCheioObj.codigo;
  const cilResidCod = cilResidObj.codigo;

  // 2) Criar 2 contratos de comodato seguidos pro mesmo cliente (regressão do bug "Cris Balões não consegui criar outro")
  const ctr1 = await apiCall('POST', '/api/contratos', {
    tipo: 'cilindro', cliente_id: cliId, data_retirada: '2026-12-24', data_devolucao: '2026-12-29',
    cilindro_ids: cilCheioId ? [cilCheioId] : [], obs: 'Pedido Gestor G-9001',
  });
  assert.equal(ctr1.status, 200, `Falha contrato 1: ${ctr1.text}`);
  assert.ok(ctr1.json.contrato?.token, 'Contrato 1 deve ter token');

  const ctr2 = await apiCall('POST', '/api/contratos', {
    tipo: 'cilindro', cliente_id: cliId, data_retirada: '2026-12-24', data_devolucao: '2026-12-30',
    obs: 'Pedido Gestor G-9002',
  });
  assert.equal(ctr2.status, 200, `Falha contrato 2 pro mesmo cliente: ${ctr2.text}`);
  assert.notEqual(ctr1.json.contrato.id, ctr2.json.contrato.id);

  // Assinar contrato 1 publicamente (sem cookie!)
  const rPubCtr = await apiCall('GET', `/contrato/${ctr1.json.contrato.token}`, null, null);
  assert.equal(rPubCtr.status, 200);
  const rAss = await apiCall('POST', `/contrato/${ctr1.json.contrato.token}`, {
    nome: "Cris D'Avila", documento: '11222333000181', aceito: true, versao: rPubCtr.text.match(/versao: '([a-f0-9]{64})'/)[1],
    foto: FOTO,
    assinatura_img: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    aceite_entrega_tecnica: true,
  }, null);
  assert.equal(rAss.status, 200, `Falha assinar contrato público: ${rAss.text}`);

  // 3) Catálogo → Salvar Seleção Digital (ORC) → Abrir Vitrine Pública
  const prods = await apiCall('GET', '/api/catalogo/produtos?limit=5');
  assert.equal(prods.status, 200);
  const sku = prods.json.itens[0];
  assert.ok(sku?.codigo, 'Catálogo deve ter produtos carregados');

  const rSel = await apiCall('POST', '/api/catalogo/selecoes', {
    titulo: "Buquê 'LOVE' D'Avila", cliente_nome: "Cris Balões & D'Avila", cliente_telefone: '41999991111',
    texto_personalizacao: "Parabéns D'Avila!", fonte_numero: 31, cor_personalizacao: 'Dourado',
    itens: [{ tipo: 'produto', codigo: sku.codigo, nome: sku.nome, modo: 'gas', qtd: 3, preco_unit: sku.preco_gas || 15 }],
  });
  assert.equal(rSel.status, 200, `Falha criar seleção ORC: ${rSel.text}`);
  assert.ok(rSel.json.token && rSel.json.codigo?.startsWith('ORC-'));

  const rVit = await apiCall('GET', `/vitrine/${rSel.json.token}`, null, null);
  assert.equal(rVit.status, 200, 'Vitrine pública do cliente deve retornar 200');
  assert.ok(rVit.text.includes('Play Balão'));

  // 4) Efetivar Pedido Uber/App (Balões Cheios) → Produção (drag-and-drop) → Expedição Automática → Despacho Uber c/ foto
  const rOsUber = await apiCall('POST', '/api/os/unificada', {
    cliente_id: cliId, tipo: 'entrega', tem_decoracao: true, tem_gas: false, canal: 'balcao',
    modalidade_expedicao: 'uber_app', taxa_entrega: 0,
    pedido_gestor: 'G-UBER-01', selecao_codigo: rSel.json.codigo,
    titulo_decoracao: "Buquê 'LOVE' Uber", precisa_personalizacao: true,
    fonte_numero: 31, texto_personalizacao: "Parabéns D'Avila!", cor_personalizacao: 'Dourado',
    leva_baloes_vazios: true, descricao_vazios: '2 pcts látex 11" branco',
    data_programada: '2026-12-24', hora_programada: '14:30',
  });
  assert.equal(rOsUber.status, 200, `Falha abrir OS Uber: ${rOsUber.text}`);
  const filaProd = await apiCall('GET', '/api/producao?setor=todos');
  assert.equal(filaProd.status, 200);
  const itemProd = filaProd.json.itens.find((x) => x.pedido_gestor === 'G-UBER-01');
  assert.ok(itemProd, 'OS de decoração deve entrar na fila da Produção');
  assert.ok(itemProd.cliente_endereco && itemProd.cliente_whatsapp, 'Ficha rica deve incluir endereço e WhatsApp do cliente');

  // Regressão: orçamento ORC efetivado DEVE marcar efetivado=true para sair da Coluna 0 e avançar na esteira!
  const rSelsPos = await apiCall('GET', '/api/catalogo/selecoes');
  const selPos = rSelsPos.json.itens.find((x) => x.codigo === rSel.json.codigo);
  assert.equal(selPos?.efetivado, true, 'ORC efetivado deve sair da Coluna 0 (efetivado=true)');
  assert.ok(selPos?.os_numero, 'ORC efetivado deve carregar o nº da OS');

  // Drag-and-drop para Personalização -> Montagem -> Prontos (Expedição automática!)
  for (const colDest of ['personalizacao', 'montagem', 'prontos']) {
    const rMov = await apiCall('POST', `/api/producao/${itemProd.id}/etapa`, { coluna_destino: colDest });
    assert.equal(rMov.status, 200, `Falha mover produção para ${colDest}: ${rMov.text}`);
  }

  // Verificar entrada AUTOMÁTICA na Expedição (/api/logistica)!
  const logi = await apiCall('GET', '/api/logistica');
  assert.equal(logi.status, 200);
  const paradaUber = logi.json.paradas.find((p) => p.pedido_gestor === 'G-UBER-01');
  assert.ok(paradaUber, 'Ao finalizar Produção, pedido DEVE aparecer automaticamente na Expedição!');
  assert.equal(paradaUber.modalidade, 'uber_app');

  // Despachar p/ Uber sem precisar de cilindro de gás + foto comprovante!
  const fotoFake = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
  const rConcUber = await apiCall('POST', `/api/logistica/${paradaUber.id}/concluir`, {
    entregador_app: 'Uber Flash · João (ABC-1234)',
    recebido_por: 'Motorista Uber João',
    foto_comprovante: fotoFake,
  });
  assert.equal(rConcUber.status, 200, `Falha concluir despacho Uber (sem gás): ${rConcUber.text}`);

  const rFotoSalva = await apiCall('GET', `/api/logistica/${paradaUber.id}/foto`);
  assert.equal(rFotoSalva.status, 200);
  assert.ok(rFotoSalva.json.foto_comprovante?.startsWith('data:image/'), 'Foto comprovante deve ser recuperável');

  // 5) Regra de ouro: Cilindro com gás residual/parcial NUNCA pode sair pra rua!
  const rBloqRes = await apiCall('POST', '/api/operacoes', {
    tipo: 'entrega', cliente_id: cliId, cilindro_saida: cilResidCod,
    pedido_olist: 'G-RES-99', obs: 'Tentativa ilegal com residual',
  });
  assert.ok(rBloqRes.status >= 400 && rBloqRes.status < 500, `Cilindro parcial/residual DEVE ser bloqueado na saída (deu ${rBloqRes.status})`);

  // Saída com cilindro CHEIO + contrato assinado: deve funcionar!
  const rOsGas = await apiCall('POST', '/api/os/unificada', {
    cliente_id: cliId, tipo: 'entrega', tem_gas: true, tem_decoracao: true, canal: 'rota',
    modalidade_expedicao: 'entrega_play', taxa_entrega: 44,
    pedido_gestor: 'G-MISTA-01', cilindro_entrega_codigo: cilCheioCod,
    titulo_decoracao: 'Arco Misto + Cilindro 7,8m³', preparar_na_producao: true,
    data_programada: '2026-12-24', hora_programada: '16:00',
  });
  assert.equal(rOsGas.status, 200, `Falha abrir OS mista gás+decoração: ${rOsGas.text}`);
  const fila2 = await apiCall('GET', '/api/producao?setor=todos');
  const itemGas = fila2.json.itens.find((x) => x.pedido_gestor === 'G-MISTA-01');
  assert.ok(itemGas, 'OS mista deve aparecer na Produção');
  assert.equal(itemGas.cilindro_codigo, cilCheioCod);
  assert.ok(itemGas.contrato_assinado_em, 'Produção deve mostrar contrato assinado do cliente');

  // Conclui produção -> Motorista inicia rota -> Motorista conclui entrega
  assert.equal((await apiCall('POST', `/api/producao/${itemGas.id}/etapa`, { coluna_destino: 'prontos' })).status, 200);
  const logi2 = await apiCall('GET', '/api/logistica');
  const paradaGas = logi2.json.paradas.find((p) => p.pedido_gestor === 'G-MISTA-01');
  assert.ok(paradaGas, 'OS mista pronta deve estar na Expedição');

  assert.equal((await apiCall('POST', `/api/logistica/${paradaGas.id}`, { status: 'em_rota' }, ckMot)).status, 200);
  const rEntGas = await apiCall('POST', `/api/logistica/${paradaGas.id}/concluir`, {
    cilindro_entrega_codigo: cilCheioCod, recebido_por: "Cris D'Avila",
  }, ckMot);
  assert.equal(rEntGas.status, 200, `Falha motorista concluir entrega de gás: ${rEntGas.text}`);

  const cilApos = await apiCall('GET', `/api/cilindros/${cilCheioCod}`);
  assert.equal(cilApos.status, 200);
  assert.equal(cilApos.json.cilindro?.localizacao, 'no_cliente', 'Cilindro deve ficar em cliente após entrega');

  // 6) Edição na Central de Pricing deve recalcular preços sem erro
  const rPrList = await apiCall('GET', '/api/pricing');
  assert.equal(rPrList.status, 200);
  const prItem = rPrList.json.itens[0];
  assert.ok(prItem?.id);
  const rPrEdit = await apiCall('POST', `/api/pricing/${prItem.id}`, {
    preco_vazio: 2.5, preco_ar: 6.5, preco_gas: 16.5,
  });
  assert.equal(rPrEdit.status, 200, `Falha editar pricing: ${rPrEdit.text}`);
});

test('Auditoria 5: Renderização de UI nos 7 perfis + empilhamento de modais (zoom/fechar) + abrirNovoContrato via Produção', async () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'src', 'pagina.html'), 'utf8');
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch);

  const els = new Map();
  const makeEl = (id) => ({
    id, innerHTML: '', textContent: '', value: '', checked: false, style: {},
    classList: { toggle() {}, add() {}, remove() {} },
    contains() { return false; },
    addEventListener() {}, removeEventListener() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
  });
  for (const id of ['root', 'modal-root', 'submodal-root', 'confirm-root', 'toast-root', 'sb-nav', 'mb-nav', 'top-title', 'top-sub', 'top-actions', 'sb-role', 'sb-name', 'nc-cils', 'nc-cnt', 'nc-cli-sel']) {
    els.set(id, makeEl(id));
  }
  const ctx = vm.createContext({
    console, setTimeout, clearTimeout, setInterval, clearInterval, URLSearchParams, Date, Math, JSON, Number, String, Boolean, Array, Object, Set, Map, RegExp, Error, Promise, encodeURIComponent, decodeURIComponent,
    location: { origin: 'http://127.0.0.1:8788', pathname: '/', search: '', hash: '' },
    addEventListener() {}, removeEventListener() {},
    history: { replaceState() {}, pushState() {} },
    navigator: { clipboard: { writeText: async () => {} } },
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    document: {
      getElementById: (id) => els.get(id) || makeEl(id),
      querySelector: () => null, querySelectorAll: () => [],
      createElement: () => makeEl('dyn'),
      addEventListener() {},
      body: { classList: { toggle() {}, add() {}, remove() {} } },
    },
    window: {},
    fetch: async (u) => ({
      ok: true, status: 200,
      json: async () => (String(u).includes('/api/clientes') ? [{ id: 5, nome: "Cris Balões D'Avila", whatsapp: '41999991111' }] : { cilindros: [], tipos: [], itens: [] }),
      text: async () => '{}',
    }),
  });
  ctx.window = ctx;
  vm.runInContext(scriptMatch[1], ctx);

  // 1) Empilhamento de modais: abrirDetalheProducao -> verImagemAmpliada -> fecharModal() DEVE manter modal pai aberto!
  vm.runInContext(`
    S.eu = { id: 1, nome: 'Gestor', funcao: 'admin', gestao: true };
    S.prodData = { itens: [{ id: 10, os_numero: 'OS-10', titulo: "Arco 'LOVE'", foto_referencia: '/catalogo/decoracoes/DEC-001.jpg', cliente_nome: "D'Avila", itens_separacao: [{ qtd: 2, item: 'Balão 11"', modo: 'vazio' }], status_separacao: 'pendente', status_montagem: 'pendente' }] };
    abrirDetalheProducao(10);
  `, ctx);
  assert.ok(els.get('modal-root').innerHTML.includes('OS-10'));
  assert.ok(els.get('modal-root').innerHTML.includes('Balão Vazio'), 'Item vazio deve mostrar rótulo Balão Vazio');
  vm.runInContext(`verImagemAmpliada('/catalogo/decoracoes/DEC-001.jpg', "Arranjo 'LOVE'");`, ctx);
  assert.ok(els.get('submodal-root').innerHTML.includes('DEC-001.jpg'), 'Zoom com modal pai aberto deve ir para submodal-root');
  assert.ok(els.get('submodal-root').innerHTML.includes('fecharModal()'), 'Botão Fechar do zoom deve usar fecharModal()');
  vm.runInContext(`fecharModal();`, ctx);
  assert.equal(els.get('submodal-root').innerHTML, '', 'fecharModal() deve fechar o zoom');
  assert.ok(els.get('modal-root').innerHTML.includes('OS-10'), 'Modal pai da Produção deve permanecer aberto após fechar zoom!');
  vm.runInContext(`fecharModal();`, ctx);
  assert.equal(els.get('modal-root').innerHTML, '', 'Segundo fecharModal() fecha o modal pai');

  // 2) Zoom aberto SEM modal pai -> fecharModal() DEVE fechar o modal normalmente!
  vm.runInContext(`verImagemAmpliada('/catalogo/decoracoes/DEC-001.jpg', 'Foto Direta');`, ctx);
  assert.ok(els.get('modal-root').innerHTML.includes('DEC-001.jpg'));
  vm.runInContext(`fecharModal();`, ctx);
  assert.equal(els.get('modal-root').innerHTML, '', 'fecharModal() deve fechar zoom aberto sem modal pai');

  // 3) abrirNovoContrato({cliente_id: 5, pedido_olist: 'PED-777'}) vindo da Produção deve pré-selecionar cliente 5 e obs!
  vm.runInContext(`
    S.clientesBase = [{ id: 5, nome: "Cris Balões D'Avila", whatsapp: '41999991111' }];
    S.cilData = { cilindros: [], tipos: [] };
    abrirNovoContrato({ cliente_id: 5, pedido_olist: 'PED-777' });
  `, ctx);
  await new Promise((r) => setTimeout(r, 15));
  const ncState = vm.runInContext(`({ cli: _nc.cliente_id, obs: _nc.obs })`, ctx);
  assert.equal(ncState.cli, '5', 'abrirNovoContrato com objeto deve extrair cliente_id corretamente');
  assert.ok(ncState.obs.includes('PED-777'), 'abrirNovoContrato deve preservar referência do pedido');
  assert.ok(!els.get('modal-root').innerHTML.includes('[object Object]'), 'Modal de contrato não pode conter [object Object]');

  // 4) abrirEditarModelo(null) sem modal pai deve usar fecharModal() nos botões Fechar/Cancelar
  vm.runInContext(`fecharTodosModais(); abrirEditarModelo(null);`, ctx);
  await new Promise((r) => setTimeout(r, 15));
  const editModHtml = els.get('modal-root').innerHTML;
  assert.ok(editModHtml.includes('fecharModal()') && !editModHtml.includes('fecharSubModal()'), 'Modal Editar/Nova Decoração deve usar fecharModal()');

  // 5) Renderiza telas principais nos 7 perfis e garante zero NaN / [object Object] / handler quebrado
  const perfisUi = [
    { nome: 'Gestão', funcao: 'admin', gestao: true },
    { nome: 'Estoque', funcao: 'estoque', gestao: false },
    { nome: 'Motorista', funcao: 'motorista', gestao: false },
    { nome: 'Coordenação', funcao: 'coordenacao', gestao: false },
    { nome: 'Vendas', funcao: 'vendas', gestao: false },
    { nome: 'Montagem', funcao: 'montagem', gestao: false },
    { nome: 'Personalização', funcao: 'personalizacao', gestao: false },
  ];
  for (const eu of perfisUi) {
    ctx.__euTmp = eu;
    vm.runInContext(`
      S.eu = __euTmp;
      S.gvData = {
        paradas: [{ id: 1, tipo: 'entrega', modalidade: 'retirada_loja', status: 'programado', cliente_nome: "D'Avila", os_numero: 'OS-1', pedido_gestor: 'P-1', data_programada: '2026-12-24' }],
        avisos_recolhimento: [], cilindros: [], tipos: [], etapas_meta: ETAPAS_GV_FALLBACK, provisorios: [],
      };
      S.catSelecoesData = { itens: [{ id: 1, codigo: 'ORC-1', token: 'tok1', titulo: "Arranjo 'LOVE'", cliente_nome: "D'Avila", valor_total: 120, itens: [] }] };
      for (const aba of ['producao', 'rotas', 'catalogo']) {
        S.aba = aba;
        if (aba === 'rotas') S.sub = 'dia';
        if (aba === 'catalogo') S.catSub = 'produtos';
        if (aba === 'producao') {
          S.prodSub = 'esteira';
          render();
          S.prodSub = 'cilindros';
        }
        render();
      }
    `, ctx);
    const out = els.get('root').innerHTML;
    assert.ok(!out.includes('[object Object]'), `Perfil ${eu.funcao} gerou [object Object]`);
    assert.ok(!out.includes('NaN'), `Perfil ${eu.funcao} gerou NaN`);
    assert.ok(!/butterfly/i.test(out), `Perfil ${eu.funcao} vazou marca Butterfly`);
    for (const expr of extrairHandlersOn(out)) {
      assert.doesNotThrow(() => new Function('event', expr), `Handler inválido no perfil ${eu.funcao}: ${expr}`);
    }
  }
});

test('Auditoria 6: Roteirizador Inteligente Curitiba/RMC (otimização de ordem + reordenação manual + link Maps multi-paradas + Vendas na Produção)', async () => {
  // 1) Teste da função pura otimizarRotaParadas saindo do Hauer:
  // Boqueirão (perto do Hauer) DEVE vir antes de Colombo (norte distante) quando sem horário conflitante!
  const plano = Ops.otimizarRotaParadas([
    { id: 101, cliente_nome: 'Cliente Colombo', bairro: 'Maracanã', municipio: 'Colombo', endereco: 'Av. Estrada da Ribeira, 100' },
    { id: 102, cliente_nome: 'Cliente Boqueirão', bairro: 'Boqueirão', municipio: 'Curitiba', endereco: 'Av. Marechal Floriano, 8000' },
    { id: 103, cliente_nome: 'Cliente Água Verde', bairro: 'Água Verde', municipio: 'Curitiba', endereco: 'Av. República Argentina, 1500' },
  ], { respeitarHorarios: false });
  assert.equal(plano.sequencia.length, 3);
  assert.equal(plano.sequencia[0].id, 102, 'Parada mais próxima da sede Hauer (Boqueirão) deve ser a #1');
  assert.equal(plano.sequencia[2].id, 101, 'Parada mais distante ao norte (Colombo) deve ser a #3');
  assert.ok(plano.distancia_total_km > 10 && plano.tempo_estimado_min > 20);
  assert.ok(plano.maps_url.startsWith('https://www.google.com/maps/dir/?api=1&origin=') && plano.maps_url.includes('waypoints='));

  // 2) Teste HTTP de POST /api/logistica/roteirizar (otimizar + manual) e leitura de Produção por Vendas
  const { DB } = criarEnvMemoria();
  const env = { DB, ASSETS: { fetch: async () => new Response('ok') } };
  await garantirEsquema(env);
  const { hash: sHash, sal: sSal } = await hashSenha('rot12345');
  await DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, funcao, perfil, ativo) VALUES (?,?,?,?,?,?,1)`).bind('Mot', 'mot@rot.local', sHash, sSal, 'motorista', 'operacao').run();
  await DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, funcao, perfil, ativo) VALUES (?,?,?,?,?,?,1)`).bind('Ven', 'ven@rot.local', sHash, sSal, 'vendas', 'operacao').run();
  const ckMot = cookieSessao((await entrar(env, 'mot@rot.local', 'rot12345', '127.0.0.1')).token, new Request('https://play-os.test/')).split(';')[0];
  const ckVen = cookieSessao((await entrar(env, 'ven@rot.local', 'rot12345', '127.0.0.1')).token, new Request('https://play-os.test/')).split(';')[0];

  // Vendas consegue ler a esteira de Produção (acompanhamento), mas NÃO consegue avançar etapas!
  const rVenProd = await worker.fetch(new Request('https://play-os.test/api/producao', { headers: { cookie: ckVen } }), env, {});
  assert.equal(rVenProd.status, 200, 'Vendas deve conseguir acompanhar a aba Produção');
  const rVenAv = await worker.fetch(new Request('https://play-os.test/api/producao/1/etapa', {
    method: 'POST', headers: { 'content-type': 'application/json', 'X-PB': '1', cookie: ckVen }, body: JSON.stringify({ coluna_destino: 'montagem' }),
  }), env, {});
  assert.equal(rVenAv.status, 403, 'Vendas NÃO pode alterar etapas da execução');

  // Motorista consegue chamar POST /api/logistica/roteirizar
  const rRot = await worker.fetch(new Request('https://play-os.test/api/logistica/roteirizar', {
    method: 'POST', headers: { 'content-type': 'application/json', 'X-PB': '1', cookie: ckMot }, body: JSON.stringify({ modo: 'otimizar' }),
  }), env, {});
  assert.equal(rRot.status, 200, 'Motorista deve conseguir otimizar suas rotas');

  // Exportação de catálogo sob medida (?codigos=...) misturando produto + decorações
  const rExpSel = await worker.fetch(new Request('https://play-os.test/catalogo-cliente?codigos=232713,DEC-001,DEC-006'), env, {});
  assert.equal(rExpSel.status, 200);
  const htmlExpSel = await rExpSel.text();
  assert.ok(htmlExpSel.includes('Seleção Personalizada para Você') && htmlExpSel.includes('232713') && htmlExpSel.includes('DEC-001') && htmlExpSel.includes('DEC-006'), 'Catálogo exportável deve exibir exatamente os itens selecionados');
});

test('Auditoria 7: Motor de Pricing conectado (Famílias, Reajuste por Margem R$ 0,50, Lote, Parâmetros, SKUs vinculados, Orçamento com tipo pricing e RBAC)', async () => {
  const { DB } = criarEnvMemoria();
  const env = { DB, ASSETS: { fetch: async () => new Response('ok') } };
  await garantirEsquema(env);
  const { hash: sHash, sal: sSal } = await hashSenha('prc12345');
  await DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, funcao, perfil, ativo) VALUES (?,?,?,?,?,?,1)`).bind('Gestor', 'ges@prc.local', sHash, sSal, 'admin', 'gestao').run();
  await DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, funcao, perfil, ativo) VALUES (?,?,?,?,?,?,1)`).bind('Vendas', 'ven@prc.local', sHash, sSal, 'vendas', 'operacao').run();
  const ckGes = cookieSessao((await entrar(env, 'ges@prc.local', 'prc12345', '127.0.0.1')).token, new Request('https://play-os.test/')).split(';')[0];
  const ckVen = cookieSessao((await entrar(env, 'ven@prc.local', 'prc12345', '127.0.0.1')).token, new Request('https://play-os.test/')).split(';')[0];

  const req = async (method, urlPath, cookie, body = null) => {
    const headers = { cookie };
    if (body) { headers['content-type'] = 'application/json'; headers['X-PB'] = '1'; }
    const res = await worker.fetch(new Request(`https://play-os.test${urlPath}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, {});
    return { status: res.status, json: await res.json().catch(() => null) };
  };

  // 1) Gestão vê famílias, custos, margens e qtd_produtos; Vendas vê preços mas NUNCA vê custos/margens
  const rGes = await req('GET', '/api/pricing?familia=latex', ckGes);
  assert.equal(rGes.status, 200);
  assert.ok(rGes.json.familias?.latex && rGes.json.itens.length >= 20, 'Família látex deve agrupar latex_unitario + latex_duplo');
  assert.ok(rGes.json.itens.some((x) => x.qtd_produtos > 0), 'Regras de látex devem informar quantos SKUs do Catálogo controlam');
  assert.ok(rGes.json.custo_m3 > 0 && rGes.json.itens.some((x) => x.custo_unit != null), 'Gestão deve ver custo_m3 e custos');

  const rVen = await req('GET', '/api/pricing', ckVen);
  assert.equal(rVen.status, 200);
  assert.equal(rVen.json.custo_m3, undefined, 'Vendas NUNCA pode ver custo_m3');
  assert.ok(rVen.json.itens.every((x) => x.custo_unit === undefined && x.margem_gas_pct === undefined), 'Vendas NUNCA pode ver custos ou margens');
  const rVenBloq = await req('POST', '/api/pricing/reajustar', ckVen, { modo: 'por_percentual', percentual: 10, simular: true });
  assert.equal(rVenBloq.status, 403, 'Vendas NÃO pode reajustar Pricing');

  // 2) Atualizar parâmetros do motor (custo_m3 + custo_insumo_balao)
  const rPar = await req('POST', '/api/pricing/parametros', ckGes, { custo_m3: 180, custo_insumo_balao: 0.5 });
  assert.equal(rPar.status, 200);
  const rPosPar = await req('GET', '/api/pricing?familia=latex', ckGes);
  assert.equal(rPosPar.json.custo_m3, 180);
  assert.equal(rPosPar.json.custo_insumo_balao, 0.5);

  // 3) Simular reajuste por Margem Alvo 75% com arredondamento R$ 0,50 (sem gravar) e depois aplicar
  const rSim = await req('POST', '/api/pricing/reajustar', ckGes, {
    modo: 'por_margem', familia: 'latex', campos: ['preco_gas'], margem_alvo: 75, arredondamento: '0.50', apenas_abaixo: true, simular: true,
  });
  assert.equal(rSim.status, 200);
  assert.ok(rSim.json.simular === true && rSim.json.total_alterados > 0, 'Simulação deve listar itens abaixo de 75% de margem');
  for (const a of rSim.json.alteracoes) {
    if (a.depois.preco_gas >= 2) {
      assert.equal(Math.round((a.depois.preco_gas * 2) % 1), 0, `Preço ${a.depois.preco_gas} deve ser múltiplo de R$ 0,50`);
    }
  }
  const rApl = await req('POST', '/api/pricing/reajustar', ckGes, {
    modo: 'por_margem', familia: 'latex', campos: ['preco_gas'], margem_alvo: 75, arredondamento: '0.50', apenas_abaixo: true, simular: false,
  });
  assert.equal(rApl.status, 200);
  assert.equal(rApl.json.total_alterados, rSim.json.total_alterados);

  // 4) Salvar em lote (1 chamada para múltiplas linhas)
  const alvo1 = rPosPar.json.itens[0];
  const rLote = await req('POST', '/api/pricing/lote', ckGes, {
    itens: [{ id: alvo1.id, qtd_pacote: 50, custo_pacote: 20, preco_vazio: 1.0, preco_ar: 2.5, preco_gas: alvo1.preco_gas }],
  });
  assert.equal(rLote.status, 200);
  assert.equal(rLote.json.atualizados, 1);

  // 5) Listar produtos vinculados a uma regra de Pricing e sincronizar overrides
  const regraComSku = rGes.json.itens.find((x) => x.qtd_produtos > 0);
  const rSkus = await req('GET', `/api/pricing/${encodeURIComponent(regraComSku.codigo)}/produtos`, ckGes);
  assert.equal(rSkus.status, 200);
  assert.ok(rSkus.json.total > 0, 'Deve retornar produtos do Catálogo ligados à regra');
  const rSync = await req('POST', `/api/pricing/${encodeURIComponent(regraComSku.codigo)}/produtos/sincronizar`, ckGes, { limpar_ar: true, limpar_gas: true });
  assert.equal(rSync.status, 200);

  // 6) Criar Orçamento conectando Produto + Base (tipo: 'pricing') + Arco (tipo: 'pricing') + Personalização
  const rOrc = await req('POST', '/api/catalogo/selecoes', ckVen, {
    titulo: 'Buquê Completo Conectado',
    cliente_nome: 'Maria Festa',
    valor_personalizacao: 31.1,
    itens: [
      { tipo: 'produto', codigo: '232713', qtd: 2, modo: 'gas' },
      { tipo: 'pricing', codigo: 'BASE-05-LISO', qtd: 1, modo: 'ar' },
      { tipo: 'pricing', codigo: 'ARCO-ORG-M-NAC', qtd: 2, modo: 'ar' },
    ],
  });
  assert.equal(rOrc.status, 200, `Falha orçamento conectado: ${JSON.stringify(rOrc.json)}`);
  assert.equal(rOrc.json.itens.length, 3);
  assert.ok(rOrc.json.itens.some((i) => i.tipo === 'pricing' && i.codigo === 'BASE-05-LISO' && i.subtotal === 26), 'Base do Pricing deve somar R$ 26,00 reais no orçamento');
  assert.ok(rOrc.json.valor_total > 180, 'Total do orçamento deve somar balões + base + arco + personalização');
});
