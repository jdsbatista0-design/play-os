// Contrato de fácil acesso (pedido do Jow, 13/12/2026):
// 1) Contratos como item próprio no menu lateral e na barra do celular, com "Abrir contrato" em 1 toque;
// 2) modelo do contrato em branco para mostrar ao cliente ou assinar no papel;
// 3) cópia do contrato assinado para o cliente pelo WhatsApp, registrada no histórico.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Ctr from '../src/contratos.js';
import * as Cli from '../src/clientes_custodia.js';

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

const gestao = { id: 1, nome: 'Jow', email: 'jow@play.test', perfil: 'gestao', funcao: 'gestao', gestao: true, permissoes: ['*'] };

async function envComContratoAssinado() {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES ('Jow','jow@play.test','x','y','gestao','gestao',1)`).run();
  const cli = await Cli.salvarClienteCustodia(env, gestao, null, {
    nome: 'José Teste', documento: '52998224725', whatsapp: '41999998888',
    rua: 'Rua Teste', numero: '100', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil',
  });
  const r = await Ctr.criar(env, gestao, { tipo: 'cilindro', cliente_id: cli.id, data_retirada: '2026-12-14', data_devolucao: '2026-12-19' });
  await Ctr.aceitarPublico(env, r.contrato.token, { nome: 'José Teste', documento: '52998224725', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1', 'teste');
  return { env, contratoId: r.contrato.id };
}

test('Modelo em branco: usa o texto que vale hoje, com campos do cliente e do cilindro em branco e a diária dos parâmetros', async () => {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('diaria', '100')`).run();
  await env.DB.prepare(`INSERT INTO contrato_modelos (tipo, versao, titulo, texto, validado_juridico, ativo) VALUES ('cilindro', 7, 'Comodato', ?, 1, 1)`)
    .bind('CLÁUSULA DE TESTE\nCOMODATÁRIO: {cliente} ({documento}) · Telefone: {telefone}.\nEndereço: {endereco}.\n{itens}\nDevolução até {data_devolucao}. Diária de R$ {diaria}/dia. {campo_novo}').run();

  const html = await Ctr.paginaModeloEmBranco(env, 'cilindro');
  assert.match(html, /MODELO EM BRANCO/);
  assert.match(html, /CLÁUSULA DE TESTE/, 'Deve usar o modelo validado mais novo, o mesmo que o contrato novo usa');
  assert.match(html, /modelo v7/);
  assert.match(html, /Diária de R\$ 100,00\/dia/, 'A diária vem do parâmetro salvo pela gestão');
  assert.match(html, /Cilindro nº _{16}/, 'Deve trazer linhas em branco para os cilindros');
  assert.match(html, /Regulador de pressão/);
  assert.match(html, /Assinatura do cliente/, 'Deve ter linha de assinatura para o papel');
  assert.doesNotMatch(html, /\{\w+\}/, 'Nenhum campo {xxx} pode sobrar no texto');
  assert.doesNotMatch(html, /José|undefined|null/, 'Modelo em branco não tem dados de cliente');

  const custodia = await Ctr.paginaModeloEmBranco(env, 'custodia');
  assert.match(custodia, /Termo de Custódia/);
  assert.match(custodia, /Cilindro do cliente nº/);
});

test('Modelo em branco: sem modelo validado no banco, usa o texto dos parâmetros', async () => {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE contrato_modelos SET validado_juridico = 0`).run();
  await env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('termo_texto', 'TERMO DOS PARÂMETROS {cliente} até {limite}')`).run();
  const html = await Ctr.paginaModeloEmBranco(env);
  assert.match(html, /TERMO DOS PARÂMETROS _{40} até ____\/____\/________/);
  assert.match(html, /texto padrão do sistema/);
});

test('Cópia para o cliente: registra no histórico sem mexer no envio para assinatura', async () => {
  const { env, contratoId } = await envComContratoAssinado();
  const antes = await env.DB.prepare(`SELECT enviado_em FROM contratos WHERE id = ?`).bind(contratoId).first('enviado_em');
  await Ctr.enviar(env, gestao, contratoId, { canal: 'whatsapp_copia' });
  const depois = await env.DB.prepare(`SELECT enviado_em FROM contratos WHERE id = ?`).bind(contratoId).first('enviado_em');
  assert.equal(depois, antes, 'Cópia não altera a data de envio para assinatura');
  const ev = await env.DB.prepare(`SELECT acao, detalhe FROM contrato_eventos WHERE contrato_id = ? AND acao = 'copia_enviada'`).bind(contratoId).first();
  assert.ok(ev, 'O envio da cópia fica no histórico do contrato');
});

test('Envio pelo WhatsApp grava data e canal na coluna enviado_via (antes falhava em silêncio)', async () => {
  const { env, contratoId } = await envComContratoAssinado();
  await Ctr.enviar(env, gestao, contratoId, { canal: 'whatsapp' });
  const c = await env.DB.prepare(`SELECT enviado_em, enviado_via FROM contratos WHERE id = ?`).bind(contratoId).first();
  assert.ok(c.enviado_em);
  assert.equal(c.enviado_via, 'whatsapp');
});

test('Tela: Contratos é etapa de Clientes, a um toque na barra de etapas, e cada contrato assinado abre em 1 toque', async () => {
  const { env } = await envComContratoAssinado();
  const ctrs = await Ctr.listar(env, gestao, new URLSearchParams());

  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
  const scriptSrc = scripts[1][1].replace(/\bboot\(\)\s*;?\s*$/, '');
  const el = () => ({ innerHTML: '', value: '', style: {}, focus() {}, querySelector: () => el(), querySelectorAll: () => [] });
  const els = new Map();
  const document = {
    getElementById: (id) => { if (!els.has(id)) els.set(id, el()); return els.get(id); },
    createElement: () => el(), addEventListener() {}, querySelector: () => el(), querySelectorAll: () => [],
  };
  const window = { location: { hash: '', origin: 'https://play-os.test', pathname: '/' }, addEventListener() {}, open() {}, innerWidth: 390, navigator: {} };
  const ctx = vm.createContext({
    window, document, location: window.location, navigator: window.navigator, console,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    URL, URLSearchParams, Intl, Date, Math, JSON, Object, Array, String, Number, Boolean, Set, Map, RegExp, Error, Promise,
    encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
  });
  vm.runInContext(scriptSrc, ctx);
  ctx.__ctrs = ctrs;
  vm.runInContext(`
    carregar = async () => {};
    S.eu = { id: 1, nome: 'Jow', funcao: 'gestao', gestao: true, permissoes: ['*'] };
    S.ref = { tamanhos: [] }; S.tipos = [];
    S.cliData = { clientes: [], resumo: { total_clientes: 0 } };
    S.ctrDados = __ctrs; S.ctrSit = 'abertos';
  `, ctx);

  // Menu por ordem de serviço (Jow, 16/12/2026 16:55 e 20:25): a barra do celular tem as áreas; o contrato é do
  // cliente, então Contratos é uma etapa de Clientes (substitui o atalho fixo de 13/12/2026).
  vm.runInContext(`ir('inicio')`, ctx);
  const raiz = () => document.getElementById('root').innerHTML;
  const barra = raiz().split('<nav class="mnav">')[1] || '';
  assert.match(barra, /<span>OS<\/span>/, 'A barra do celular tem as ordens de serviço');
  assert.match(barra, /ir\('gestao',/, 'A Gestão continua na barra do celular');
  vm.runInContext(`ir('clientes')`, ctx);
  const etapas = raiz().split('<nav class="abas-area"')[1] || '';
  assert.match(etapas, /onclick="ir\('contratos'\)"><span>Contratos<\/span>/, 'Contratos a um toque na barra de etapas de Clientes');

  vm.runInContext(`ir('contratos')`, ctx);
  assert.equal(vm.runInContext('S.aba', ctx), 'clientes');
  assert.equal(vm.runInContext('S.cliSub', ctx), 'contratos');
  const tela = raiz();
  assert.match(tela, /Abrir contrato/, 'Contrato assinado abre o PDF em 1 toque');
  assert.match(tela, /enviarCopiaCtr\(/, 'Contrato assinado tem o botão de enviar cópia');
  assert.match(tela, /\/modelo-contrato/, 'A tela de contratos tem o modelo em branco');

  vm.runInContext(`ir('clientes')`, ctx);
  assert.equal(vm.runInContext('S.cliSub', ctx), 'clientes', 'O botão Clientes volta para a lista de clientes');
});

test('Página do contrato: quem é da equipe tem "Voltar ao Play OS"; o cliente não vê (Jow, 16/12/2026 20:32)', async () => {
  const { env, contratoId } = await envComContratoAssinado();
  const token = await env.DB.prepare(`SELECT token FROM contratos WHERE id = ?`).bind(contratoId).first('token');
  const doCliente = await Ctr.paginaPublica(env, token);
  assert.ok(!doCliente.includes('Voltar ao Play OS'), 'o cliente não vê o caminho para o sistema');
  const daEquipe = await Ctr.paginaPublica(env, token, { equipe: true });
  assert.match(daEquipe, /<a[^>]*class="voltar-os"[^>]*>[^<]*Voltar ao Play OS<\/a>/);
  assert.match(daEquipe, /window\.close\(\)/, 'aberto pelo botão (aba nova): Voltar fecha a aba e o Play OS continua onde estava');
  assert.match(daEquipe, /history\.back\(\)/, 'link colado na mesma aba: Voltar volta para o Play OS');
});
