// Linha reta (pedido do Jow, 16/12/2026): "o funcionário precisa seguir em uma linha reta, cada assunto numa
// gaveta separada". Estes testes rodam a página de verdade contra o Worker de verdade (login, rotas, regras),
// passo a passo, como a vendedora e o estoque fazem no computador da loja.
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
import * as Cli from '../src/clientes_custodia.js';
import * as Cil from '../src/cilindros.js';
import * as Ctr from '../src/contratos.js';
import * as Ops from '../src/operacoes.js';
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

function criarEnv() {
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

const END = { rua: 'Rua Teste', numero: '10', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' };

async function montarDados() {
  const env = criarEnv();
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  const { hash, sal } = await hashSenha('demo1234');
  const mk = async (nome, perfil, funcao) => {
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (?,?,?,?,?,?,1)`)
      .bind(nome, `${nome.toLowerCase()}@play.test`, hash, sal, perfil, funcao).run();
    return { id: r.meta.last_row_id, nome, perfil, funcao, gestao: perfil === 'gestao', permissoes_efetivas: permissoesEfetivas(funcao, perfil, null) };
  };
  const jow = await mk('Jow', 'gestao', 'gestao');
  await mk('Karen', 'operacao', 'vendas');
  await mk('Alvaro', 'operacao', 'estoque');
  const buffet = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Buffet Estrela', documento: '52998224725', whatsapp: '41999990001', ...END });
  const ctr = await Ctr.criar(env, jow, { tipo: 'cilindro', contrato_mae: 1, cliente_id: buffet.id, data_retirada: somarDias(hojeBR(), -10), data_devolucao: somarDias(hojeBR(), 355) });
  await Ctr.aceitarPublico(env, ctr.contrato.token, { nome: 'Buffet Estrela', documento: '52998224725', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1');
  const semCtr = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Festa Sem Contrato', documento: '11144477735', whatsapp: '41999990002', ...END });
  const semDoc = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente Sem Documento', whatsapp: '41999990003', ...END });
  const cheio = async (tipo) => (await Cil.criar(env, jow, { tipo, condicao_op: 'cheio' })).criados[0];
  const x = await cheio('PP');
  await Ops.registrarOperacaoLote(env, jow, { idempotency_key: 's-1', modo: 'entrega', cliente_id: buffet.id, saidas: [{ codigo: x }], pedido_gestor: 'G-0' });
  const y = await cheio('PP');
  const z = await cheio('PP');
  return { env, jow, buffet, semCtr, semDoc, x, y, z };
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
  const el = () => ({ innerHTML: '', value: '', style: {}, focus() {}, select() {}, appendChild() {}, remove() {}, querySelector: () => el(), querySelectorAll: () => [] });
  const els = new Map();
  const toasts = [];
  const document = {
    getElementById: (k) => { if (!els.has(k)) els.set(k, el()); return els.get(k); },
    createElement: () => { const e = el(); Object.defineProperty(e, 'textContent', { set(v) { toasts.push(v); }, get() { return ''; } }); return e; },
    addEventListener() {}, querySelector: () => el(), querySelectorAll: () => [],
  };
  const window = { location: { hash: '', origin: base, pathname: '/' }, addEventListener() {}, open() {}, innerWidth: 1366, navigator: {} };
  const fetchPag = (url, opts = {}) => worker.fetch(new Request(base + url, { method: opts.method || 'GET', headers: { ...(opts.headers || {}), Cookie: cookie }, body: opts.body }), env);
  const ctx = vm.createContext({
    window, document, location: window.location, navigator: window.navigator, console, history: { replaceState() {} },
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    fetch: fetchPag, URL, URLSearchParams, Intl, Date, Math, JSON, Object, Array, String, Number, Boolean, Set, Map, RegExp, Error, Promise,
    encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
  });
  vm.runInContext(script, ctx);
  await vm.runInContext(`(async () => { const b = await api('/api/boot'); S.eu = b.eu; S.ref = b.ref; S.tipos = b.ref?.tamanhos || []; })()`, ctx);
  const rodar = (js) => vm.runInContext(js, ctx);
  const tela = () => els.get('root')?.innerHTML || '';
  const modal = () => els.get('modal-root')?.innerHTML || '';
  const passo = () => rodar('S.lr && S.lr.passo');
  const erro = () => rodar('S.lr && S.lr.erro') || '';
  // Abre a gaveta como pelo menu e espera os dados dela (cilindros e clientes)
  const gaveta = async (id) => { rodar(`ir('gaveta','${id}')`); await rodar('carregarGaveta()'); };
  return { ctx, rodar, tela, modal, passo, erro, gaveta, toasts, el: (k) => els.get(k)?.innerHTML || '' };
}

const cil = (env, codigo) => env.DB.prepare(`SELECT localizacao, condicao_op, cliente_id, propriedade, dono_cliente_id FROM cilindros WHERE codigo = ?`).bind(codigo).first();
function semErroDeTela(html, nome) {
  assert.ok(!html.includes('Não foi possível exibir esta tela'), `${nome}: caiu no erro de tela`);
  assert.ok(!/undefined|NaN|\[object /.test(html), `${nome}: texto quebrado na tela`);
}

test('Balcão · trocar: escolhe o cliente, bipa o vazio, mede, bipa o cheio, põe o pedido e registra', async () => {
  const { env, buffet, x, y } = await montarDados();
  const p = await abrirPagina(env, 'karen@play.test');
  await p.gaveta('balcao');
  p.rodar(`abrirLinha('balcao')`);
  assert.equal(p.passo(), 'cliente');
  assert.match(p.tela(), /Quem é o cliente\?/);
  assert.match(p.tela(), /Passo 1 de/);
  semErroDeTela(p.tela(), 'cliente');

  p.rodar(`lrBuscaCliente('estrel')`);
  assert.match(p.el('lr-res'), /Buffet Estrela/, 'a busca acha o cliente pelo pedaço do nome');
  await p.rodar(`lrEscolherCliente(${buffet.id})`);
  assert.equal(p.passo(), 'quer');
  assert.match(p.tela(), /O que o cliente quer\?/);
  for (const t of ['Levar cilindro cheio', 'Trocar o vazio por um cheio', 'Devolver cilindro', 'Casco do cliente']) assert.ok(p.tela().includes(t), `faltou "${t}"`);

  await p.rodar(`lrSet('quer','trocar',true)`);
  assert.equal(p.passo(), 'volta');
  assert.match(p.tela(), new RegExp(x), 'o cilindro que está com o cliente aparece para tocar');
  p.rodar(`lrAddCil('volta','${x}')`);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'leitura');
  assert.match(p.tela(), /manômetro/);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'leitura', 'sem leitura não passa');
  assert.match(p.erro(), /leitura/i);
  p.rodar(`lrLeitura(0,'bar','0')`);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'sai');
  p.rodar(`lrAddCil('sai','${y}')`);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'pedido', 'cliente com contrato assinado não para no passo do contrato');
  p.rodar(`lrSet('pedido_gestor','G-77')`);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'conferir');
  const conf = p.tela();
  semErroDeTela(conf, 'conferir');
  for (const t of ['Buffet Estrela', x, y, 'G-77', '0 bar', 'Registrar']) assert.ok(conf.includes(t), `conferir: faltou "${t}"`);
  await p.rodar('lrContinuar()');
  assert.ok(p.rodar('S.lr.fim'), p.erro() || 'não terminou');
  assert.match(p.tela(), /Atender outro cliente/);
  assert.equal((await cil(env, x)).localizacao, 'na_play', 'o vazio voltou para a Play');
  const sai = await cil(env, y);
  assert.equal(sai.localizacao, 'no_cliente');
  assert.equal(sai.cliente_id, buffet.id);
  const os = await env.DB.prepare(`SELECT tipo, canal, pedido_gestor FROM ordens_servico WHERE pedido_gestor = 'G-77'`).first();
  assert.deepEqual({ ...os }, { tipo: 'troca', canal: 'balcao', pedido_gestor: 'G-77' });
});

test('Balcão · levar sem contrato: o passo Contrato segura, gera e manda o link; assinado, registra', async () => {
  const { env, semCtr, y } = await montarDados();
  const p = await abrirPagina(env, 'karen@play.test');
  await p.gaveta('balcao');
  p.rodar(`abrirLinha('balcao')`);
  await p.rodar(`lrEscolherCliente(${semCtr.id})`);
  await p.rodar(`lrSet('quer','levar',true)`);
  assert.equal(p.passo(), 'sai');
  p.rodar(`lrAddCil('sai','${y}')`);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'contrato');
  assert.match(p.tela(), /assinar o contrato/);
  assert.ok(!/>\s*Registrar\s*</.test(p.tela()), 'sem assinatura não aparece Registrar');
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'contrato', 'não passa do contrato sem assinatura');

  await p.rodar('lrGerarContrato()');
  const c = await env.DB.prepare(`SELECT id, token, assinado_em FROM contratos WHERE cliente_id = ?`).bind(semCtr.id).first();
  assert.ok(c && !c.assinado_em, 'contrato gerado, esperando assinatura');
  assert.match(p.modal(), /WhatsApp/, 'abre a mensagem com o link para o cliente');
  assert.match(p.modal(), new RegExp(`/contrato/${c.token}`));
  p.rodar('fecharModal(true)');
  assert.match(p.tela(), /Já assinou/);

  await Ctr.aceitarPublico(env, c.token, { nome: 'Festa Sem Contrato', documento: '11144477735', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1');
  await p.rodar('lrConferirContrato()');
  assert.equal(p.passo(), 'pedido', 'assinou: segue sozinho para o pedido');
  p.rodar(`lrSet('pedido_gestor','G-80')`);
  await p.rodar('lrContinuar()');
  await p.rodar('lrContinuar()');
  assert.ok(p.rodar('S.lr.fim'), p.erro() || 'não terminou');
  assert.equal((await cil(env, y)).cliente_id, semCtr.id);
});

test('Balcão · devolver sem etiqueta e cliente sem documento: nada trava sem dizer o que fazer', async () => {
  const { env, semCtr, semDoc } = await montarDados();
  const p = await abrirPagina(env, 'karen@play.test');
  await p.gaveta('balcao');
  p.rodar(`abrirLinha('balcao')`);
  await p.rodar(`lrEscolherCliente(${semCtr.id})`);
  await p.rodar(`lrSet('quer','devolver',true)`);
  assert.equal(p.passo(), 'volta');
  const t = p.tela();
  assert.match(t, /id="lr-cod"/, 'campo para bipar ou digitar');
  assert.match(t, /Sem etiqueta/);
  assert.match(t, /não tem cilindro registrado/i, 'lista vazia diz o que fazer');
  semErroDeTela(t, 'volta vazia');
  p.rodar(`lrSemEtiqueta('PP')`);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'conferir', 'sem etiqueta não pede leitura nem pedido');
  await p.rodar('lrContinuar()');
  assert.ok(p.rodar('S.lr.fim'), p.erro() || 'não terminou');
  const prov = await env.DB.prepare(`SELECT tipo_estimado, cliente_id FROM cilindros_provisorios`).all();
  assert.equal(prov.results.length, 1, 'o sem etiqueta ficou registrado para identificar');
  assert.equal(prov.results[0].tipo_estimado, 'PP');
  assert.equal(prov.results[0].cliente_id, semCtr.id);

  // Cliente sem CPF/CNPJ quer levar um cheio da Play: a linha pede o cadastro antes de seguir
  p.rodar(`abrirLinha('balcao')`);
  await p.rodar(`lrEscolherCliente(${semDoc.id})`);
  await p.rodar(`lrSet('quer','levar',true)`);
  assert.equal(p.passo(), 'cadastro');
  assert.match(p.tela(), /CPF ou CNPJ/);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'cadastro', 'sem documento não segue');
  await p.rodar('lrCompletarCadastro()');
  assert.match(p.modal(), /Editar Cliente/, 'abre o cadastro do cliente para completar');
});

test('Balcão · casco que nunca entrou: a vendedora cadastra na hora, já cheio, e entrega sem contrato', async () => {
  const { env, semCtr } = await montarDados();
  const p = await abrirPagina(env, 'karen@play.test');
  await p.gaveta('balcao');
  p.rodar(`abrirLinha('balcao')`);
  await p.rodar(`lrEscolherCliente(${semCtr.id})`);
  await p.rodar(`lrSet('quer','casco',true)`);
  assert.equal(p.passo(), 'casco');
  await p.rodar(`lrSet('casco','buscar',true)`);
  assert.equal(p.passo(), 'sai');
  assert.match(p.tela(), /Cadastrar o casco/, 'casco que não está na lista tem saída');
  await p.rodar(`lrCadastrarCasco('PP','cheio')`);
  const cod = p.rodar('S.lr.d.sai[0] && S.lr.d.sai[0].codigo');
  assert.ok(cod, p.erro() || 'casco não entrou na lista');
  const casco = await cil(env, cod);
  assert.equal(casco.propriedade, 'cliente');
  assert.equal(casco.dono_cliente_id, semCtr.id);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'pedido', 'casco do cliente não pede contrato');
  p.rodar(`lrSet('pedido_gestor','G-90')`);
  await p.rodar('lrContinuar()');
  await p.rodar('lrContinuar()');
  assert.ok(p.rodar('S.lr.fim'), p.erro() || 'não terminou');
  assert.equal((await cil(env, cod)).localizacao, 'no_cliente');

  // A vendedora cadastra só o casco do cliente; cilindro da Play continua com o estoque
  await assert.rejects(p.rodar(`api('/api/cilindros',{method:'POST',body:{tipo:'PP',propriedade:'play',condicao_op:'cheio'}})`), /permiss/i);
});

test('Balcão · voltar não apaga, erro do servidor volta ao passo do cilindro, leitor de código e sair', async () => {
  const { env, buffet, x, y } = await montarDados();
  const p = await abrirPagina(env, 'karen@play.test');
  await p.gaveta('balcao');
  p.rodar(`abrirLinha('balcao')`);
  p.rodar('lrSair()');
  assert.equal(p.rodar('S.lr'), null, 'sem nada digitado, sai direto');

  p.rodar(`abrirLinha('balcao')`);
  await p.rodar(`lrEscolherCliente(${buffet.id})`);
  await p.rodar(`lrSet('quer','trocar',true)`);
  p.rodar(`lrAddCil('volta',' ${x.toLowerCase()} ')`);
  assert.equal(p.rodar('S.lr.d.volta[0].codigo'), x, 'código bipado em minúsculas e com espaço vira o código certo');
  await p.rodar('lrContinuar()');
  p.rodar('lrVoltar()');
  assert.equal(p.passo(), 'volta');
  assert.equal(p.rodar('S.lr.d.volta.length'), 1, 'voltar não apaga o que foi bipado');
  await p.rodar('lrContinuar()');
  p.rodar(`lrLeitura(0,'nao_aferido',true)`);
  p.rodar(`lrLeitura(0,'motivo','sem manômetro')`);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'sai');
  const t = p.tela();
  assert.match(t, /id="lr-cod"[^>]*autofocus/, 'campo do código já vem focado');
  assert.match(t, /event\.key\s*===\s*'Enter'/, 'Enter do leitor adiciona o cilindro');
  p.rodar(`lrAddCil('sai','PB-9999')`);
  assert.match(p.erro(), /PB-9999/, 'código que não existe avisa na hora');
  p.rodar(`lrAddCil('sai','${x}')`);
  assert.match(p.erro(), /não está pronto|não pode sair|não está na Play/i, 'cilindro que está voltando não pode sair');
  p.rodar(`lrAddCil('sai','${y}')`);
  await p.rodar('lrContinuar()');
  p.rodar(`lrSet('pedido_gestor','G-9')`);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'conferir');

  await env.DB.prepare(`UPDATE cilindros SET condicao_op = 'vazio', gas = 'vazio' WHERE codigo = ?`).bind(y).run();
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'sai', 'erro do cilindro de saída volta para o passo do cilindro');
  assert.match(p.erro(), new RegExp(y));
  assert.equal(p.rodar('S.lr.d.pedido_gestor'), 'G-9', 'o resto continua preenchido');
  assert.equal((await cil(env, x)).localizacao, 'no_cliente', 'nada foi gravado pela metade');

  p.rodar('lrSair()');
  assert.ok(p.rodar('S.lr'), 'com dados, pede confirmação antes de sair');
  assert.match(p.el('confirm-root'), /Sair sem registrar/);
});

test('Pedido · entregar: tamanhos, só rotas abertas, nº do Gestor; o pedido nasce e a tela diz o que falta', async () => {
  const { env, semCtr } = await montarDados();
  const p = await abrirPagina(env, 'karen@play.test');
  await p.gaveta('pedido');
  assert.equal(p.passo(), 'cliente', 'a gaveta abre direto na primeira pergunta');
  await p.rodar(`lrEscolherCliente(${semCtr.id})`);
  for (const t of ['Entregar cilindro cheio', 'Trocar no endereço do cliente', 'Buscar cilindro de volta', 'Casco do cliente']) assert.ok(p.tela().includes(t), `faltou "${t}"`);
  await p.rodar(`lrSet('quer','entregar',true)`);
  assert.equal(p.passo(), 'tamanhos');
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'tamanhos', 'sem tamanho não segue');
  assert.match(p.erro(), /tamanho/);
  p.rodar(`lrQtd('PP',1)`);
  p.rodar(`lrQtd('PP',1)`);
  assert.equal(p.rodar('S.lr.d.itens.PP'), 2);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'quando');
  const js = JSON.parse(p.rodar('JSON.stringify(lrJanelas())'));
  assert.ok(js.length >= 1, 'há rota para escolher');
  for (const j of js) assert.equal(p.rodar(`situacaoJanelaFx('${j.data}','${j.turno}')`), 'aberta', 'só aparece rota que ainda aceita pedido');
  await p.rodar(`lrEscolherJanela('${js[0].data}','${js[0].turno}')`);
  assert.equal(p.passo(), 'pedido');
  p.rodar(`lrSet('pedido_gestor','G-55')`);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'conferir');
  semErroDeTela(p.tela(), 'conferir pedido');
  assert.match(p.tela(), /2× /);
  assert.match(p.tela(), /Recado para o motorista/, 'campo opcional para o motorista');
  p.rodar(`lrSet('obs','Portaria dos fundos')`);
  await p.rodar('lrContinuar()');
  assert.ok(p.rodar('S.lr.fim'), p.erro() || 'não terminou');
  const os = await env.DB.prepare(`SELECT id, numero, canal, data_prevista, turno, obs FROM ordens_servico WHERE pedido_gestor = 'G-55'`).first();
  assert.equal(os.canal, 'rota');
  assert.match(os.obs || '', /Portaria dos fundos/, 'o recado vai para o motorista');
  assert.equal(os.data_prevista, js[0].data);
  assert.equal(os.turno, js[0].turno);
  const n = await env.DB.prepare(`SELECT count(*) n FROM rotas_paradas WHERE os_id = ? AND tipo = 'entrega' AND capacidade_solicitada = 'PP'`).bind(os.id).first('n');
  assert.equal(n, 2);
  assert.match(p.tela(), new RegExp(os.numero));
  assert.match(p.tela(), /Mandar o contrato/, 'cliente sem contrato: a tela final oferece mandar');
});

test('Pedido · buscar usa o cilindro que está com o cliente e não pede nº do Gestor; trocar pede', async () => {
  const { env, buffet, x } = await montarDados();
  const p = await abrirPagina(env, 'karen@play.test');
  await p.gaveta('pedido');
  await p.rodar(`lrEscolherCliente(${buffet.id})`);
  await p.rodar(`lrSet('quer','buscar',true)`);
  assert.equal(p.passo(), 'volta');
  assert.match(p.tela(), new RegExp(x), 'o cilindro que está com o cliente aparece para tocar');
  assert.ok(!p.rodar('lrPassos()').includes('pedido'), 'buscar não pede o nº do Gestor');
  p.rodar(`lrAddCil('volta','${x}')`);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'quando');
  const j = JSON.parse(p.rodar('JSON.stringify(lrJanelas()[0])'));
  await p.rodar(`lrEscolherJanela('${j.data}','${j.turno}')`);
  assert.equal(p.passo(), 'conferir');
  await p.rodar('lrContinuar()');
  assert.ok(p.rodar('S.lr.fim'), p.erro() || 'não terminou');
  const par = await env.DB.prepare(`SELECT p.tipo, c.codigo FROM rotas_paradas p JOIN cilindros c ON c.id = p.cilindro_recolha_id`).first();
  assert.deepEqual({ ...par }, { tipo: 'retirada', codigo: x });

  p.rodar(`abrirLinha('pedido')`);
  await p.rodar(`lrEscolherCliente(${buffet.id})`);
  await p.rodar(`lrSet('quer','trocar',true)`);
  assert.ok(p.rodar('lrPassos()').includes('pedido'), 'trocar leva cheio: pede o nº do Gestor');
});

test('Pedido · cliente sem endereço: a linha pede o cadastro antes de lançar', async () => {
  const { env } = await montarDados();
  const r = await env.DB.prepare(`INSERT INTO clientes (nome, whatsapp) VALUES ('Sem Endereco Teste', '41988880000')`).run();
  const p = await abrirPagina(env, 'karen@play.test');
  await p.gaveta('pedido');
  await p.rodar(`lrEscolherCliente(${r.meta.last_row_id})`);
  await p.rodar(`lrSet('quer','buscar',true)`);
  assert.equal(p.passo(), 'cadastro');
  assert.match(p.tela(), /endereço/);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'cadastro', 'sem endereço não segue');
});

test('Atalhos antigos abrem a linha reta: troca no balcão já com cliente e cilindro; entrega pela rota', async () => {
  const { env, buffet, x } = await montarDados();
  const p = await abrirPagina(env, 'karen@play.test');
  await p.rodar(`iniciarFluxo('troca',{cliente_id:${buffet.id},cilindro_retorno:'${x}'})`);
  assert.equal(p.rodar('S.lr.fluxo'), 'balcao');
  assert.equal(p.rodar('S.lr.d.quer'), 'trocar');
  assert.equal(p.rodar('S.lr.d.volta[0].codigo'), x);
  assert.equal(p.passo(), 'leitura', 'pula o que já foi respondido e para na primeira pergunta aberta');
  assert.ok(!/Nova OS/.test(p.modal()), 'a janela antiga não abre');

  p.rodar('S.lr = null');
  await p.rodar(`iniciarFluxo('entrega',{canal:'rota',cliente_id:${buffet.id}})`);
  assert.equal(p.rodar('S.lr.fluxo'), 'pedido');
  assert.equal(p.rodar('S.lr.d.quer'), 'entregar');
  assert.equal(p.passo(), 'tamanhos');
});

test('Separar: a fila mostra o pedido; bipa cada cilindro do tamanho pedido e o pedido fica separado', async () => {
  const { env, jow, buffet, y, z } = await montarDados();
  const g = (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio' })).criados[0];
  const os = await Fluxo.criarOSRota(env, jow, { cliente_id: buffet.id, pedido_gestor: 'G-70', itens: [{ tipo: 'entrega', tamanho: 'PP', quantidade: 2 }] });
  const p = await abrirPagina(env, 'alvaro@play.test');
  await p.gaveta('separar');
  assert.match(p.tela(), new RegExp(os.numero), 'o pedido aparece na fila');
  assert.match(p.tela(), /2× /);
  p.rodar(`abrirLinha('separar',{os_id:${os.id}})`);
  await p.rodar('lrCarregarOSSeparar(S.lr)');
  assert.equal(p.passo(), 'bipar');
  semErroDeTela(p.tela(), 'separar');
  p.rodar(`lrSepararCil('${g}')`);
  assert.match(p.erro(), /pede/, 'tamanho errado avisa na hora');
  p.rodar(`lrSepararCil('${y}')`);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'bipar', 'falta um cilindro: não segue');
  assert.match(p.erro(), /Falta bipar 1/);
  p.rodar(`lrSepararCil('${z}')`);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'conferir');
  await p.rodar('lrContinuar()');
  assert.ok(p.rodar('S.lr.fim'), p.erro() || 'não terminou');
  const o = await env.DB.prepare(`SELECT separado_em FROM ordens_servico WHERE id = ?`).bind(os.id).first();
  assert.ok(o.separado_em, 'pedido separado');
  const res = (await env.DB.prepare(`SELECT c.codigo, c.situacao_com FROM rotas_paradas p JOIN cilindros c ON c.id = p.cilindro_entrega_id WHERE p.os_id = ? ORDER BY c.codigo`).bind(os.id).all()).results;
  assert.deepEqual(res.map((r) => r.codigo).sort(), [y, z].sort());
  assert.ok(res.every((r) => r.situacao_com === 'reservado'), 'os cilindros ficam reservados para o pedido');
});

test('Receber: o que voltou da rota aparece na fila, mede e entra na Play; Encher mostra o vazio com um botão', async () => {
  const { env, jow, x } = await montarDados();
  await env.DB.prepare(`UPDATE cilindros SET localizacao = 'em_transporte', situacao_com = 'aguardando_retirada' WHERE codigo = ?`).bind(x).run();
  const v = (await Cil.criar(env, jow, { tipo: 'PP', condicao_op: 'vazio' })).criados[0];
  const p = await abrirPagina(env, 'alvaro@play.test');
  p.rodar(`S.aba = 'inicio'`);
  await p.rodar('carregarInicioGavetas()');
  assert.match(p.tela(), new RegExp(`Receber o ${x}`), 'a próxima tarefa do estoque é receber o que voltou');
  await p.gaveta('receber');
  assert.match(p.tela(), new RegExp(x));
  // A carga do fornecedor tem etapa própria em Cilindros (Jow, 16/12/2026 16:55); Voltou é só o que voltou da rota.
  assert.doesNotMatch(p.tela(), /Carga do fornecedor/);
  await p.gaveta('fornecedor');
  assert.match(p.tela(), /Registrar carga do fornecedor/);
  await p.gaveta('receber');
  p.rodar(`abrirLinha('receber',{codigo:'${x}'})`);
  assert.equal(p.passo(), 'leitura', 'já vem com o cilindro: pergunta a leitura');
  p.rodar(`lrLeitura(0,'bar','12')`);
  await p.rodar('lrContinuar()');
  assert.equal(p.passo(), 'conferir');
  await p.rodar('lrContinuar()');
  assert.ok(p.rodar('S.lr.fim'), p.erro() || 'não terminou');
  assert.equal((await cil(env, x)).localizacao, 'na_play');

  await p.gaveta('encher');
  const t = p.tela();
  semErroDeTela(t, 'encher');
  assert.match(t, new RegExp(v));
  assert.match(t, new RegExp(`abrirModalEncher\\('${v}'\\)`), 'um botão por cilindro abre a tela de encher');
  assert.match(t, new RegExp(x), 'o que acabou de voltar entra na fila do Encher');
});

test('Cada gaveta de cada função abre sem erro e sem tela de acesso negado', async () => {
  const { env, jow } = await montarDados();
  const { hash, sal } = await hashSenha('demo1234');
  for (const [nome, funcao] of [['Wagner', 'motorista'], ['Alzira', 'coordenacao'], ['Josue', 'montagem']]) {
    await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (?,?,?,?,'operacao',?,1)`)
      .bind(nome, `${nome.toLowerCase()}@play.test`, hash, sal, funcao).run();
  }
  assert.ok(jow);
  for (const email of ['karen', 'alvaro', 'wagner', 'alzira', 'josue']) {
    const p = await abrirPagina(env, `${email}@play.test`);
    const gavs = Array.from(p.rodar('gavetasDoUsuario(S.eu)'));
    assert.ok(gavs.length, `${email} sem gaveta`);
    for (const g of gavs) {
      p.rodar('S.lr = null');
      p.rodar(acaoDe(p, g));
      await p.rodar(`carregar(S.aba)`);
      const t = p.tela();
      semErroDeTela(t, `${email} › ${g}`);
      assert.ok(!/Sem acesso|Somente a gestão|exige outra permissão/i.test(t), `${email} › ${g}: acesso negado na tela`);
      assert.ok(!p.toasts.some((x) => /permiss|Sem acesso|Somente a gestão/i.test(x)), `${email} › ${g}: ${p.toasts.join(' | ')}`);
    }
  }
});
function acaoDe(p, g) { return p.rodar(`acaoGaveta('${g}')`); }

test('Pedido · marcar a nota na tela final atualiza o que falta', async () => {
  const { env, buffet } = await montarDados();
  // A nota só trava o pedido com a chave "Entrega precisa de nota?" ligada (desligada por padrão desde 16/12/2026 20:32).
  await env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('nota_exige_entrega', '1')`).run();
  await (await import('../src/util.js')).params(env, { forcar: true });
  const p = await abrirPagina(env, 'karen@play.test');
  await p.gaveta('pedido');
  await p.rodar(`lrEscolherCliente(${buffet.id})`);
  await p.rodar(`lrSet('quer','entregar',true)`);
  p.rodar(`lrQtd('PP',1)`);
  await p.rodar('lrContinuar()');
  const j = JSON.parse(p.rodar('JSON.stringify(lrJanelas()[0])'));
  await p.rodar(`lrEscolherJanela('${j.data}','${j.turno}')`);
  p.rodar(`lrSet('pedido_gestor','G-61')`);
  await p.rodar('lrContinuar()');
  await p.rodar('lrContinuar()');
  assert.match(p.tela(), /Falta: nota/);
  const id = (await env.DB.prepare(`SELECT id FROM ordens_servico WHERE pedido_gestor = 'G-61'`).first()).id;
  await p.rodar(`api('/api/os/${id}/nota',{method:'POST',body:{numero:'7001'}}).then(() => atualizarFluxoTela())`);
  assert.ok(!/Falta: nota/.test(p.tela()), 'depois da nota, a tela final não pede mais a nota');
  assert.ok(!/Marcar a nota/.test(p.tela()));
});
