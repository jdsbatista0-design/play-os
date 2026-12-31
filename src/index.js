// Play OS — Sistema Independente e Especialista em Gestão Patrimonial e Operacional de Cilindros.
// Zero ERP/Olist · Zero CRM · Zero Decorações · Zero Faturamento Comercial.

import pagina from './pagina.html';
import qrcodeJs from './dab301aca62a102889f05980c3e91ace66a60192-qrcode.txt';
import logoPng from './d6b0bbb8c3bf3018877f56d4aa5cfdbc05009cde-logo.png';
import { garantirEsquema } from './esquema.js';
import { garantirAdmin, entrar, sair, usuarioDaRequisicao, cookieSessao, cookieApagar, hashSenha, registrar, tokenAleatorio, FUNCOES, funcoesDo, pode } from './acesso.js';
import * as Cil from './cilindros.js';
import * as Ops from './operacoes.js';
import * as Cli from './clientes_custodia.js';
import * as Intel from './inteligencia.js';
import * as Ctr from './contratos.js';
import * as Usr from './usuarios.js';
import * as Vnd from './vendas.js';
import * as Prd from './produtos.js';
import * as Com from './comercial.js';
import * as Tar from './tarefas.js';
import * as Est from './estoque.js';
import * as Crm from './crm.js';
import * as Gst from './gestao.js';
import * as OS from './os.js';
import * as Decor from './decoracao.js';
import * as Cat from './catalogo.js';
import * as Notas from './notas.js';
import { Erro, json, params, paramsPublicos, limparCacheParams } from './util.js';
import { escolherAmbiente } from './ambiente.js';
import { num } from './regras.js';

const MANIFEST = JSON.stringify({
  name: 'Play OS · Gestão de Cilindros',
  short_name: 'Play OS',
  start_url: '/',
  display: 'standalone',
  background_color: '#f4f6f9',
  theme_color: '#0B3D52',
  icons: [{ src: '/logo.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
});

const SW_JS = `
const CACHE = 'pbos-patrimonio-v1';
const STATIC = ['/logo.png', '/qrcode.js', '/manifest.webmanifest'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(STATIC)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.pathname.startsWith('/api/')) return;
  if (STATIC.includes(u.pathname)) {
    e.respondWith(caches.match(e.request).then((c) => c || fetch(e.request).then((r) => {
      if (r.ok) { const cl = r.clone(); caches.open(CACHE).then((ca) => ca.put(e.request, cl)); }
      return r;
    })));
  }
});
`;

export default {
  async fetch(req, env) {
    try {
      const est = estatico(req);
      if (est) return est;
      const envAtivo = escolherAmbiente(req, env);
      await garantirEsquema(envAtivo);
      await garantirAdmin(envAtivo);
      return await rotear(req, envAtivo);
    } catch (e) {
      const status = e instanceof Erro ? e.status : 500;
      if (status === 500) console.error(e);
      return json({ erro: status === 500 ? 'Erro interno. Tente novamente; se repetir, avise a gestão.' : e.message }, status);
    }
  },
};

// Muda a cada publicação que altera a tela; o app aberto compara e se atualiza sozinho.
let _versaoTela = null, _tela = null;
function tela() {
  if (_tela) return _tela;
  let h = 2166136261;
  for (let i = 0; i < pagina.length; i++) h = Math.imul(h ^ pagina.charCodeAt(i), 16777619);
  _versaoTela = (h >>> 0).toString(36);
  _tela = pagina.replace('__VERSAO_TELA__', _versaoTela);
  return _tela;
}

function estatico(req) {
  if (req.method !== 'GET') return null;
  const c = new URL(req.url).pathname;
  if (c === '/' || c === '/index.html') return new Response(tela(), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...seguranca() } });
  if (c === '/versao') { tela(); return json({ versao: _versaoTela }); }
  if (c === '/qrcode.js') return new Response(qrcodeJs, { headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=604800' } });
  if (c === '/logo.png') return new Response(logoPng, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=604800' } });
  if (c === '/manifest.webmanifest') return new Response(MANIFEST, { headers: { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=86400' } });
  if (c === '/sw.js') return new Response(SW_JS, { headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' } });
  return null;
}

async function rotear(req, env) {
  const url = new URL(req.url);
  const caminho = url.pathname;
  const metodo = req.method;
  const ip = req.headers.get('CF-Connecting-IP') || '';

  // Etiqueta QR individual do cilindro
  let m = caminho.match(/^\/c\/([A-Za-z0-9-]+)$/);
  if (m) return Response.redirect(`${url.origin}/#/cilindro/${m[1].toUpperCase()}`, 302);

  // Convite de acesso da equipe
  m = caminho.match(/^\/convite\/([a-f0-9]{32})$/);
  if (m) return paginaConvite(env, req, m[1]);

  // Contrato eletrônico público de comodato/locação de cilindro
  m = caminho.match(/^\/contrato\/([a-f0-9]{32})$/);
  if (m && metodo === 'GET') {
    if (!await usuarioDaRequisicao(env, req)) await Ctr.marcarAbertura(env, m[1], ip, req.headers.get('User-Agent') || '');
    const html = await Ctr.paginaPublica(env, m[1], url.origin);
    return new Response(html || 'Contrato não encontrado.', { status: html ? 200 : 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...seguranca() } });
  }
  if (m && metodo === 'POST') {
    exigirCabecalho(req);
    return json(await Ctr.aceitarPublico(env, m[1], await corpo(req), ip, req.headers.get('User-Agent') || '', await usuarioDaRequisicao(env, req)));
  }

  // Orçamento comercial público de decoração com balões (/orcamento/:token)
  m = caminho.match(/^\/orcamento\/([a-f0-9]{32})$/);
  if (m && metodo === 'GET') {
    const html = await Decor.paginaPublicaOrcamento(env, m[1]);
    return new Response(html || 'Orçamento não encontrado.', { status: html ? 200 : 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...seguranca() } });
  }

  // Vitrine pública de seleção do Catálogo Digital (/vitrine/:token)
  m = caminho.match(/^\/vitrine\/([a-f0-9]{32})$/);
  if (m && metodo === 'GET') {
    const html = await Cat.paginaVitrinePublica(env, m[1]);
    return new Response(html || 'Seleção não encontrada.', { status: html ? 200 : 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...seguranca() } });
  }

  // Catálogo Digital Exportável p/ Cliente (Link público + Salvar PDF / Imprimir)
  if (caminho === '/catalogo-cliente' && metodo === 'GET') {
    const html = await Cat.paginaCatalogoExportavel(env, url.searchParams);
    return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...seguranca() } });
  }

  // Termo de comodato (retrocompatível para links já enviados)
  m = caminho.match(/^\/t\/([a-f0-9]{32})$/);
  if (m && metodo === 'GET') return paginaTermo(env, m[1]);
  if (m && metodo === 'POST') {
    exigirCabecalho(req);
    return json(await Cil.aceitarTermo(env, m[1], await corpo(req), ip));
  }

  if (!caminho.startsWith('/api/')) return new Response('Não encontrado', { status: 404 });
  if (metodo !== 'GET') exigirCabecalho(req);

  // Aprovação pública de orçamento de decoração pelo cliente (sem login)
  m = caminho.match(/^\/api\/publico\/orcamento\/([a-f0-9]{32})\/aprovar$/);
  if (m && metodo === 'POST') {
    return json(await Decor.aprovarPublicoOrcamento(env, m[1], await corpo(req), ip));
  }

  if (caminho === '/api/entrar' && metodo === 'POST') {
    const b = await corpo(req);
    const r = await entrar(env, b.email, b.senha, ip);
    if (r.erro) return json({ erro: r.erro }, 401);
    return json({ ok: true }, 200, { 'Set-Cookie': cookieSessao(r.token, req) });
  }

  const u = await usuarioDaRequisicao(env, req);
  if (!u) return json({ erro: 'Sessão expirada. Entre novamente.' }, 401);

  if (caminho === '/api/sair' && metodo === 'POST') {
    await sair(env, req);
    return json({ ok: true }, 200, { 'Set-Cookie': cookieApagar() });
  }

  const q = url.searchParams;
  const b = metodo === 'POST' ? await corpo(req) : {};
  // Equipe (não-gestão) nunca pode enviar nem visualizar custos financeiros do gás/fornecedor
  if (!u.gestao && b && typeof b === 'object') {
    delete b.custo_m3;
    delete b.preco_m3;
    delete b.valor_aquisicao;
    delete b.custo_unit;
  }
  const euObj = () => ({ id: u.id, nome: u.nome, email: u.email, perfil: u.perfil, funcao: u.funcao, funcao_nome: (FUNCOES[u.funcao] || {}).nome, gestao: u.gestao, funcoes: u.funcoes || [u.funcao], permissoes: u.permissoes_efetivas || [] });

  // Exportação CSV patrimonial (UTF-8 BOM + ;)
  m = caminho.match(/^\/api\/exportar\/([a-z_]+)$/);
  if (m && metodo === 'GET') {
    if (m[1] === 'auditoria' && !u.gestao) {
      await registrar(env, u?.id, 'acesso_negado', 'exportar_auditoria', `Tentativa de exportar auditoria sem perfil de gestão (${u?.funcao || ''})`);
      throw new Erro(403, 'Somente a gestão pode exportar a trilha de auditoria.');
    }
    const exp = await Intel.exportarCSV(env, u, m[1]);
    return new Response(exp.csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${exp.nome}"`,
        'Cache-Control': 'no-store',
        ...seguranca(),
      },
    });
  }

  // Quem separa, entrega ou cuida do contrato vê a situação; só quem lida com contrato ou estoque gera.
  const contratoSaida = (id, gerar) => {
    if (!u.gestao && !['contratos', 'logistica', ...(gerar ? [] : ['operacoes_externas'])].some((p) => pode(u, p))) throw new Erro(403, 'Sem permissão para ver este contrato.');
    return Ctr.contratoDaSaida(env, u, id, { gerar, origin: url.origin });
  };
  const rotas = [
    // Boot, busca global e referências
    ['GET', /^\/api\/boot$/, async () => ({ eu: euObj(), ref: await referencias(env) })],
    ['GET', /^\/api\/eu$/, () => euObj()],
    ['GET', /^\/api\/buscar$/, () => buscarGlobal(env, u, q)],

    // 1. Painel patrimonial & Gestão à Vista
    ['GET', /^\/api\/visao-geral$/, () => Intel.visaoGeral(env, u)],
    ['GET', /^\/api\/gestao-vista$/, () => Intel.gestaoVista(env, u, q)],

    // 2. Cilindros (cadastro individual, matriz por capacidade m³, série única, QR Code)
    ['GET', /^\/api\/cilindros\/matriz$/, () => Intel.matrizCilindros(env, u, q)],
    ['GET', /^\/api\/cilindros$/, () => Cil.listar(env, u, q)],
    ['POST', /^\/api\/cilindros$/, () => so(u, ESTOQUE, () => Cil.criar(env, u, b, { viaHttp: true }))],
    ['GET', /^\/api\/cilindros\/([A-Za-z0-9-]+)$/, (c) => Cil.detalhe(env, u, c)],
    ['POST', /^\/api\/cilindros\/([A-Za-z0-9-]+)\/editar$/, (c) => so(u, ESTOQUE, () => Cil.editar(env, u, c, b))],
    ['POST', /^\/api\/capacidades$/, () => soGestao(u, () => Cil.salvarCapacidade(env, u, b))],
    ['POST', /^\/api\/comodatos\/(\d+)\/prorrogar$/, (id) => so(u, ESTOQUE, () => Cil.prorrogar(env, u, id, b))],

    // 3. Movimentações patrimoniais, Operações em Lote, Provisórios, Rotas e Inventário QR
    ['GET', /^\/api\/operacoes$/, () => Ops.listarOperacoes(env, u, q)],
    ['POST', /^\/api\/operacoes$/, () => Ops.registrarOperacao(env, u, b, { origin: url.origin })],
    ['POST', /^\/api\/operacoes\/lote$/, () => Ops.registrarOperacaoLote(env, u, b, { origin: url.origin })],
    ['POST', /^\/api\/operacoes\/massa$/, () => Ops.executarAcaoMassa(env, u, b)],
    ['POST', /^\/api\/operacoes\/fornecedor$/, () => Ops.registrarEntradaFornecedor(env, u, b)],
    ['POST', /^\/api\/operacoes\/(\d+)\/estornar$/, (id) => Ops.estornarOperacao(env, u, id, b)],
    ['GET', /^\/api\/provisorios$/, () => Ops.listarProvisorios(env, q)],
    ['POST', /^\/api\/provisorios$/, () => Ops.criarProvisorio(env, u, b)],
    ['POST', /^\/api\/provisorios\/(\d+)\/regularizar$/, (id) => Ops.regularizarProvisorio(env, u, id, b)],
    ['GET', /^\/api\/logistica$/, () => Ops.listarLogistica(env, u, q)],
    ['POST', /^\/api\/logistica$/, () => Ops.criarParada(env, u, b)],
    ['POST', /^\/api\/logistica\/roteirizar$/, () => Ops.roteirizarParadas(env, u, b)],
    ['POST', /^\/api\/logistica\/(\d+)$/, (id) => Ops.atualizarParada(env, u, id, b)],
    ['POST', /^\/api\/logistica\/(\d+)\/concluir$/, (id) => Ops.concluirParada(env, u, id, b, { origin: url.origin })],
    ['GET', /^\/api\/logistica\/(\d+)\/contrato$/, (id) => contratoSaida(id, false)],
    ['POST', /^\/api\/logistica\/(\d+)\/contrato$/, (id) => contratoSaida(id, true)],
    ['GET', /^\/api\/logistica\/(\d+)\/foto$/, (id) => Ops.obterFotoParada(env, id)],
    ['GET', /^\/api\/inventarios$/, () => Ops.listarInventarios(env)],
    ['POST', /^\/api\/inventarios$/, () => Ops.iniciarInventario(env, u, b)],
    ['POST', /^\/api\/inventarios\/ciclico$/, () => Ops.iniciarInventarioCiclico(env, u, b)],
    ['GET', /^\/api\/inventarios\/(\d+)$/, (id) => Ops.detalheInventario(env, id)],
    ['POST', /^\/api\/inventarios\/(\d+)\/escanear$/, (id) => Ops.escanearInventario(env, u, id, b)],
    ['POST', /^\/api\/inventarios\/(\d+)\/editar$/, (id) => Ops.editarInventario(env, u, id, b)],
    ['POST', /^\/api\/inventarios\/(\d+)\/excluir$/, (id) => Ops.excluirInventario(env, u, id, b)],
    ['POST', /^\/api\/inventarios\/itens\/(\d+)\/aprovar$/, (id) => Ops.aprovarDivergenciaInventario(env, u, id, b)],
    ['POST', /^\/api\/inventarios\/itens\/(\d+)\/editar$/, (id) => Ops.editarItemInventario(env, u, id, b)],
    ['POST', /^\/api\/inventarios\/itens\/(\d+)\/excluir$/, (id) => Ops.excluirItemInventario(env, u, id, b)],
    ['POST', /^\/api\/inventarios\/(\d+)\/fechar$/, (id) => Ops.fecharInventario(env, u, id)],

    // 4. Clientes independentes e Custódia de cilindros
    ['GET', /^\/api\/clientes$/, () => Cli.listarClientesSimples(env, q)],
    ['GET', /^\/api\/clientes-custodia$/, () => comPerm(u, 'clientes', () => Cli.listarClientesCustodia(env, u, q), env, 'clientes_listar')],
    ['POST', /^\/api\/clientes-custodia$/, () => Cli.salvarClienteCustodia(env, u, null, b)],
    ['POST', /^\/api\/clientes-custodia\/importar$/, () => Cli.importarClientesCustodia(env, u, b)],
    ['GET', /^\/api\/clientes-custodia\/(\d+)$/, (id) => comPerm(u, 'clientes', () => Cli.detalheClienteCustodia(env, u, id), env, `cliente #${id}`)],
    ['POST', /^\/api\/clientes-custodia\/(\d+)$/, (id) => Cli.salvarClienteCustodia(env, u, id, b)],

    // 5. Contratos de comodato e locação de cilindros + assinatura eletrônica
    // Pedido único (29/12/2026)
    ['GET', /^\/api\/vendas$/, () => Vnd.listarVendas(env, u, q)],
    ['POST', /^\/api\/vendas$/, () => Vnd.criarVenda(env, u, b)],
    ['POST', /^\/api\/vendas\/simular$/, async () => {
      // Sem cliente ainda, a consulta de preço usa a tabela final.
      const cli = b.cliente_id ? await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(Number(b.cliente_id)).first() : { id: null, nome: '', tabela: 'final' };
      if (!cli) throw new Erro(400, 'Cliente não encontrado.');
      if (!pode(u, 'vendas_criar')) throw new Erro(403, 'Sem permissão para fazer vendas.');
      return Vnd.precificar(env, u, cli, b.itens);
    }],
    ['GET', /^\/api\/vendas\/cliente\/(\d+)$/, (id) => Vnd.resumoClienteVenda(env, u, id)],
    ['GET', /^\/api\/vendas\/(\d+)$/, (id) => Vnd.detalheVenda(env, u, id)],
    ['GET', /^\/api\/vendas\/(\d+)\/contrato$/, (id) => { if (!u.gestao && !['vendas_ver', 'contratos', 'logistica'].some((p) => pode(u, p))) throw new Erro(403, 'Sem permissão para ver este contrato.'); return Tar.contratoDoPedido(env, u, id, { gerar: true, origin: url.origin }); }],
    ['POST', /^\/api\/vendas\/(\d+)\/confirmar$/, (id) => Vnd.confirmarVenda(env, u, id)],
    ['POST', /^\/api\/vendas\/(\d+)\/cancelar$/, (id) => Vnd.cancelarVenda(env, u, id, b)],
    ['GET', /^\/api\/vendas\/(\d+)\/repetir$/, (id) => Vnd.repetirVenda(env, u, id)],
    ['POST', /^\/api\/vendas\/(\d+)\/pagamentos$/, (id) => Vnd.adicionarPagamento(env, u, id, b)],
    ['POST', /^\/api\/pagamentos\/(\d+)$/, (id) => Vnd.confirmarPagamento(env, u, id, b)],
    ['POST', /^\/api\/vendas\/(\d+)\/nota$/, (id) => Vnd.registrarNota(env, u, id, b)],
    ['POST', /^\/api\/pagamentos\/(\d+)\/trocar$/, (id) => Vnd.trocarPagamento(env, u, id, b)],
    ['GET', /^\/api\/produtos\/buscar$/, () => Prd.buscarProdutos(env, u, q)],
    ['GET', /^\/api\/produtos\/reajustes$/, () => Prd.listarReajustes(env, u)],
    ['POST', /^\/api\/produtos\/reajuste\/previa$/, () => Prd.previaReajuste(env, u, b)],
    ['POST', /^\/api\/produtos\/reajuste$/, () => Prd.aplicarReajuste(env, u, b)],
    ['POST', /^\/api\/produtos\/reajuste\/(\d+)\/desfazer$/, (id) => Prd.desfazerReajuste(env, u, id)],
    ['GET', /^\/api\/comercial\/regras$/, async () => { if (!u.gestao && !pode(u, 'crm') && !pode(u, 'vendas_criar')) throw new Erro(403, 'Sem acesso às regras comerciais.'); return { ...(await Com.regrasComerciais(env)), categorias: Com.CATEGORIAS_FLEX, provas: Com.PROVAS_TABELA, pode_editar: Boolean(u.gestao) }; }],
    ['POST', /^\/api\/comercial\/regras$/, () => Com.salvarRegras(env, u, b)],
    ['GET', /^\/api\/comercial\/carteira$/, () => Com.carteiraComercial(env, u, q)],
    ['GET', /^\/api\/comercial\/extrato$/, () => Com.extratoFlex(env, u, q.get('vendedor_id'))],
    ['POST', /^\/api\/comercial\/ajuste$/, () => Com.ajusteManualFlex(env, u, b)],
    ['GET', /^\/api\/comercial\/indicadores$/, () => Com.indicadores(env, u, q)],
    ['POST', /^\/api\/comercial\/credito\/(\d+)$/, (id) => Com.definirCredito(env, u, id, b)],
    ['POST', /^\/api\/comercial\/tabela-especial\/(\d+)$/, (id) => Com.pedirTabelaEspecial(env, u, id, b)],
    ['GET', /^\/api\/gestao\/central$/, () => Gst.centralExecutiva(env, u, q)],
    ['POST', /^\/api\/crm\/oportunidades\/(\d+)\/converter$/, (id) => Crm.converterLead(env, u, id, b)],
    ['GET', /^\/api\/tarefas\/(\d+)\/materiais$/, (id) => Tar.materiaisDaTarefa(env, u, id, q)],
    ['POST', /^\/api\/tarefas\/(\d+)\/devolver$/, (id) => Tar.devolverSobra(env, u, id, b)],
    ['GET', /^\/api\/crm\/carteira$/, () => Crm.carteira(env, u, q)],
    ['POST', /^\/api\/crm\/carteira\/(\d+)$/, (id) => Crm.atribuirCliente(env, u, id, b)],
    ['GET', /^\/api\/crm\/funil$/, () => Crm.funil(env, u, q)],
    ['POST', /^\/api\/crm\/oportunidades$/, () => Crm.criarOportunidade(env, u, b)],
    ['GET', /^\/api\/crm\/oportunidades\/(\d+)$/, (id) => Crm.detalheOportunidade(env, u, id)],
    ['POST', /^\/api\/crm\/oportunidades\/(\d+)$/, (id) => Crm.moverOportunidade(env, u, id, b)],
    ['POST', /^\/api\/crm\/atividades$/, () => Crm.registrarAtividade(env, u, b)],
    ['GET', /^\/api\/crm\/rotina$/, () => Crm.rotina(env, u)],
    ['GET', /^\/api\/crm\/metas$/, () => Crm.progressoMetas(env, u, q)],
    ['POST', /^\/api\/crm\/metas$/, () => Crm.salvarMeta(env, u, b)],
    ['GET', /^\/api\/estoque$/, () => Est.listarItens(env, u, q)],
    ['POST', /^\/api\/estoque\/itens$/, () => Est.salvarItem(env, u, null, b)],
    ['POST', /^\/api\/estoque\/itens\/(\d+)$/, (id) => Est.salvarItem(env, u, id, b)],
    ['GET', /^\/api\/estoque\/itens\/(\d+)\/extrato$/, (id) => Est.extrato(env, u, id, q)],
    ['POST', /^\/api\/estoque\/importar-gestor$/, () => Est.importarDoGestor(env, u)],
    ['GET', /^\/api\/estoque\/analise$/, () => Est.analise(env, u)],
    ['POST', /^\/api\/estoque\/importar-catalogo$/, () => Est.importarDoCatalogo(env, u)],
    ['POST', /^\/api\/estoque\/movimentos$/, () => Est.movimentar(env, u, b)],
    ['POST', /^\/api\/estoque\/movimentos\/(\d+)\/estornar$/, (id) => Est.estornar(env, u, id, b)],
    ['GET', /^\/api\/estoque\/inventarios$/, () => Est.listarInventarios(env, u)],
    ['POST', /^\/api\/estoque\/inventarios$/, () => Est.abrirInventario(env, u, b)],
    ['GET', /^\/api\/estoque\/inventarios\/(\d+)$/, (id) => Est.detalheInventario(env, u, id)],
    ['POST', /^\/api\/estoque\/inventarios\/(\d+)\/contar$/, (id) => Est.contar(env, u, id, b)],
    ['POST', /^\/api\/estoque\/inventarios\/(\d+)\/fechar$/, (id) => Est.fecharInventario(env, u, id)],
    ['GET', /^\/api\/tarefas$/, () => Tar.listarFila(env, u, q)],
    ['GET', /^\/api\/tarefas\/(\d+)$/, (id) => Tar.detalheTarefa(env, u, id)],
    ['POST', /^\/api\/tarefas\/(\d+)\/acao$/, (id) => Tar.agir(env, u, id, b)],
    ['POST', /^\/api\/tarefas\/(\d+)\/material$/, (id) => Tar.solicitarMaterial(env, u, id, b)],
    ['POST', /^\/api\/tarefas\/(\d+)\/distribuir$/, (id) => Tar.distribuir(env, u, id, b)],
    ['GET', /^\/api\/aprovacoes$/, () => Vnd.listarAprovacoes(env, u, q)],
    ['POST', /^\/api\/aprovacoes$/, () => Vnd.solicitarAprovacao(env, u, b)],
    ['POST', /^\/api\/aprovacoes\/(\d+)\/decidir$/, (id) => Vnd.decidirAprovacao(env, u, id, b)],
    ['POST', /^\/api\/aprovacoes\/(\d+)\/responder$/, (id) => Vnd.responderEsclarecimento(env, u, id, b)],
    ['GET', /^\/api\/contratos$/, () => comPerm(u, 'contratos', () => Ctr.listar(env, u, q), env, 'contratos_listar')],
    ['POST', /^\/api\/contratos$/, () => so(u, CLIENTES, () => Ctr.criar(env, u, b, url.origin))],
    ['GET', /^\/api\/contratos\/modelos$/, () => comPerm(u, 'contratos', () => Ctr.listarModelos(env), env, 'contratos_modelos')],
    ['POST', /^\/api\/contratos\/modelos$/, () => Ctr.salvarModelo(env, u, b)],
    ['POST', /^\/api\/contratos\/modelos\/(\d+)\/validar$/, (id) => Ctr.validarModeloJuridico(env, u, id)],
    ['GET', /^\/api\/contratos\/(\d+)\/provas$/, (id) => soGestao(u, () => Ctr.evidencias(env, u, id))],
    ['GET', /^\/api\/contratos\/(\d+)$/, (id) => comPerm(u, 'contratos', () => Ctr.detalhe(env, u, id), env, `contrato #${id}`)],
    ['POST', /^\/api\/contratos\/(\d+)\/enviar$/, (id) => (!b.canal || b.canal === 'whatsapp') && ['motorista', 'entrega'].includes(u.funcao) ? Ctr.enviar(env, u, id, { canal: 'whatsapp' }, url.origin) : so(u, CLIENTES, () => Ctr.enviar(env, u, id, b, url.origin))],
    ['POST', /^\/api\/contratos\/(\d+)\/renovar$/, (id) => so(u, ESTOQUE, () => Ctr.renovar(env, u, id, b, url.origin))],
    ['POST', /^\/api\/contratos\/(\d+)\/devolver-cilindro$/, (id) => Ctr.devolucaoParcialCilindro(env, u, id, b)],
    ['DELETE', /^\/api\/contratos\/(\d+)$/, (id) => Ctr.excluir(env, u, id)],
    ['POST', /^\/api\/contratos\/(\d+)\/arquivar$/, (id) => so(u, CLIENTES, () => Ctr.arquivar(env, u, id, b))],
    ['POST', /^\/api\/contratos\/(\d+)\/cancelar$/, (id) => soGestao(u, () => Ctr.cancelar(env, u, id, b))],
    // 29/12/2026: os botões "Excluir contrato" chamavam DELETE sem rota (404). Rascunho não assinado é cancelado, nunca apagado.
    ['DELETE', /^\/api\/contratos\/(\d+)$/, (id) => so(u, CLIENTES, () => Ctr.excluir(env, u, id))],
    ['GET', /^\/api\/diarias$/, () => Cil.listarDiariasCobrar(env, u, q)],
    ['POST', /^\/api\/diarias\/(\d+)$/, (id) => Cil.atualizarDiaria(env, u, id, b)],
    ['GET', /^\/api\/prorrogacoes$/, () => comPerm(u, 'contratos', () => Ctr.listarPedidosProrrogacao(env, u, q), env, 'prorrogacoes_listar')],
    ['POST', /^\/api\/prorrogacoes\/pedir$/, () => Ctr.pedirProrrogacao(env, u, b)],
    ['POST', /^\/api\/prorrogacoes\/(\d+)\/decidir$/, (id) => Ctr.decidirPedidoProrrogacao(env, u, id, b, url.origin)],

    // 6. Cotação de Decoração com Balões (Escopo B — insumos, composição, gás m³, margem e orçamento comercial)
    ['GET', /^\/api\/decoracao\/insumos$/, () => Decor.listarInsumos(env, u, q)],
    ['POST', /^\/api\/decoracao\/insumos$/, () => Decor.salvarInsumo(env, u, null, b)],
    ['POST', /^\/api\/decoracao\/insumos\/(\d+)$/, (id) => Decor.salvarInsumo(env, u, id, b)],
    ['GET', /^\/api\/decoracao\/cotacoes$/, () => Decor.listarCotacoes(env, u, q)],
    ['POST', /^\/api\/decoracao\/cotacoes$/, () => Decor.salvarCotacao(env, u, null, b)],
    ['POST', /^\/api\/decoracao\/simular$/, () => Decor.simularCotacao(env, u, b)],
    ['GET', /^\/api\/decoracao\/cotacoes\/(\d+)$/, (id) => Decor.detalheCotacao(env, u, id)],
    ['POST', /^\/api\/decoracao\/cotacoes\/(\d+)$/, (id) => Decor.salvarCotacao(env, u, id, b)],
    ['POST', /^\/api\/decoracao\/cotacoes\/(\d+)\/duplicar$/, (id) => Decor.duplicarCotacao(env, u, id)],
    ['POST', /^\/api\/decoracao\/cotacoes\/(\d+)\/status$/, (id) => Decor.atualizarStatusCotacao(env, u, id, b)],

    // 6B. Central de Pricing, Catálogo Digital (1.435 SKUs + 260 decorações + 88 fontes) e Produção
    ['GET', /^\/api\/pricing$/, () => Cat.listarPricing(env, u, q)],
    ['POST', /^\/api\/pricing$/, () => Cat.salvarPricingItem(env, u, null, b)],
    ['POST', /^\/api\/pricing\/lote$/, () => Cat.salvarPricingLote(env, u, b)],
    ['POST', /^\/api\/pricing\/reajustar$/, () => Cat.reajustarPricingLote(env, u, b)],
    ['POST', /^\/api\/pricing\/parametros$/, () => Cat.salvarParametrosPricing(env, u, b)],
    ['GET', /^\/api\/pricing\/([^/]+)\/produtos$/, (cod) => Cat.listarProdutosDoPricing(env, u, decodeURIComponent(cod))],
    ['POST', /^\/api\/pricing\/([^/]+)\/produtos\/sincronizar$/, (cod) => Cat.sincronizarProdutosDoPricing(env, u, decodeURIComponent(cod), b)],
    ['POST', /^\/api\/pricing\/([^/]+)$/, (id) => Cat.salvarPricingItem(env, u, decodeURIComponent(id), b)],
    ['GET', /^\/api\/catalogo\/produtos$/, () => Cat.listarProdutos(env, u, q)],
    ['GET', /^\/api\/catalogo\/produtos\/([^/]+)$/, (id) => Cat.detalheProduto(env, u, decodeURIComponent(id))],
    ['POST', /^\/api\/catalogo\/produtos$/, () => Cat.salvarProduto(env, u, null, b)],
    ['POST', /^\/api\/catalogo\/produtos\/(\d+)$/, (id) => Cat.salvarProduto(env, u, id, b)],
    ['POST', /^\/api\/catalogo\/produtos\/([^/]+)\/esgotado$/, (id) => Cat.alternarEsgotadoProduto(env, u, decodeURIComponent(id), b)],
    ['GET', /^\/api\/catalogo\/modelos$/, () => Cat.listarModelos(env, u, q)],
    ['POST', /^\/api\/catalogo\/modelos$/, () => Cat.salvarModelo(env, u, null, b)],
    ['GET', /^\/api\/catalogo\/modelos\/([^/]+)$/, (cod) => Cat.detalheModelo(env, u, decodeURIComponent(cod))],
    ['POST', /^\/api\/catalogo\/modelos\/(\d+)$/, (id) => Cat.salvarModelo(env, u, id, b)],
    ['POST', /^\/api\/catalogo\/modelos\/([^/]+)\/dimensoes$/, (id) => Cat.salvarDimensoesModelo(env, u, decodeURIComponent(id), b)],
    ['POST', /^\/api\/catalogo\/modelos\/([^/]+)\/esgotado$/, (id) => Cat.alternarEsgotadoModelo(env, u, decodeURIComponent(id), b)],
    ['GET', /^\/api\/catalogo\/fontes$/, () => Cat.listarFontes(env, u, q)],
    ['GET', /^\/api\/catalogo\/sustentacao$/, () => Cat.obterSustentacao(env, u)],
    ['GET', /^\/api\/catalogo\/selecoes$/, () => Cat.listarSelecoes(env, u, q)],
    ['POST', /^\/api\/catalogo\/selecoes$/, () => Cat.criarSelecao(env, u, b, url.origin)],
    ['POST', /^\/api\/catalogo\/selecoes\/(\d+)$/, (id) => Cat.atualizarSelecao(env, u, id, b, url.origin)],
    ['GET', /^\/api\/catalogo\/buscar-os$/, () => Cat.buscarCatalogoParaOS(env, u, q)],
    ['GET', /^\/api\/catalogo\/referencia\/([^/]+)$/, (cod) => Cat.obterReferenciaDecoracao(env, u, decodeURIComponent(cod))],
    ['GET', /^\/api\/gestao\/resumo-negocio$/, () => Cat.resumoNegocioGestao(env, u)],
    ['GET', /^\/api\/producao$/, () => Cat.listarFilaProducao(env, u, q)],
    ['POST', /^\/api\/producao\/(\d+)\/etapa$/, (id) => Cat.avancarEtapaProducao(env, u, id, b)],
    ['POST', /^\/api\/producao\/(\d+)\/pendencia$/, (id) => Cat.sinalizarPendenciaProducao(env, u, id, b)],
    ['POST', /^\/api\/producao\/(\d+)\/pendencia\/resolver$/, (id) => Cat.resolverPendenciaProducao(env, u, id, b)],
    ['POST', /^\/api\/os\/unificada$/, () => Cat.abrirOSUnificada(env, u, b, { origin: url.origin })],

    // 7. Indicadores de utilização dos ativos, OS/SLA, Caça-cilindros, Central Hoje, equipe e auditoria
    ['GET', /^\/api\/os\/andamento$/, () => (!u.gestao && ['motorista', 'entrega'].includes(u.funcao) ? soGestao(u, () => null) : OS.pedidosEmAndamento(env, q))],
    ['GET', /^\/api\/os\/(\d+)$/, (id) => (!u.gestao && ['motorista', 'entrega'].includes(u.funcao) ? soGestao(u, () => null) : OS.fichaOS(env, id))],
    ['GET', /^\/api\/os$/, () => OS.listarOS(env, u, q)],
    ['GET', /^\/api\/os\/indicadores$/, () => OS.indicadoresOS(env, u, q)],
    ['GET', /^\/api\/notas$/, () => Notas.listarNotas(env, u)],
    ['POST', /^\/api\/notas\/antiga$/, () => Notas.lancarNotaAntiga(env, u, b)],
    ['POST', /^\/api\/notas\/liberar-antiga$/, () => Notas.liberarNotaAntiga(env, u, b)],
    ['GET', /^\/api\/notas\/(\d+)$/, (id) => Notas.verNota(env, u, id)],
    ['POST', /^\/api\/notas\/(\d+)\/resolver$/, (id) => Notas.resolverNota(env, u, id, b)],
    ['POST', /^\/api\/notas\/comodato\/(\d+)$/, (id) => Notas.anexarNota(env, u, id, b)],
    ['GET', /^\/api\/caca$/, () => OS.cacaCilindros(env, u, q)],
    ['POST', /^\/api\/caca\/tentativa$/, () => OS.registrarTentativaCaca(env, u, b)],
    ['GET', /^\/api\/central$/, () => OS.centralHoje(env, u, q)],
    ['GET', /^\/api\/gestao\/utilizacao$/, () => Intel.utilizacaoAtivos(env, u, q)],
    ['GET', /^\/api\/gestao\/balanco-gas$/, () => Intel.balancoGas(env, u, q)],
    ['GET', /^\/api\/fila-dia$/, () => Intel.filaDoDia(env, u, q)],
    ['GET', /^\/api\/gestao\/excecoes$/, () => soGestao(u, () => Intel.relatorioExcecoes(env, u, q), env, req, caminho)],
    ['GET', /^\/api\/auditoria$/, () => Intel.listarAuditoria(env, u, q)],
    ['GET', /^\/api\/usuarios$/, () => soGestao(u, () => Usr.listarUsuarios(env))],
    ['GET', /^\/api\/usuarios\/permissoes$/, () => soGestao(u, () => Usr.metadadosPermissoes())],
    ['POST', /^\/api\/usuarios$/, () => soGestao(u, () => Usr.salvarUsuario(env, u, null, b))],
    ['POST', /^\/api\/usuarios\/(\d+)$/, (id) => soGestao(u, () => Usr.salvarUsuario(env, u, id, b))],
    ['POST', /^\/api\/usuarios\/(\d+)\/status$/, (id) => soGestao(u, () => Usr.alternarStatusUsuario(env, u, id, b))],
    ['POST', /^\/api\/usuarios\/(\d+)\/funcoes$/, (id) => Usr.salvarFuncoesExtras(env, u, id, b)],
    ['POST', /^\/api\/usuarios\/convite$/, () => soGestao(u, () => Usr.convidarUsuario(env, u, null, b))],
    ['POST', /^\/api\/usuarios\/(\d+)\/convite$/, (id) => soGestao(u, () => Usr.convidarUsuario(env, u, id, b))],
    ['POST', /^\/api\/senha$/, () => trocarSenha(env, u, b)],
    ['GET', /^\/api\/parametros$/, () => soGestao(u, async () => paramsPublicos(await params(env)))],
    ['POST', /^\/api\/parametros$/, () => soGestao(u, () => salvarParametros(env, u, b))],
  ];

  for (const [mt, re, fn] of rotas) {
    if (mt !== metodo) continue;
    const mm = caminho.match(re);
    if (mm) return json(sanitizarCustosHttp(u, caminho, await fn(...mm.slice(1))));
  }
  return json({ erro: 'Rota não encontrada.' }, 404);
}

const CAMPOS_CUSTO_GESTAO = new Set([
  'custo_m3', 'preco_m3', 'custo_total', 'custo_perda', 'valor_aquisicao',
  'custo_m3_referencia', 'valor_notas_reais', 'custo_perda_enchimento_reais',
  'custo_diferenca_reais', 'perda_total_reais', 'custo',
  'pacote_preco', 'custo_materiais', 'custo_gas', 'custo_mao_obra',
  'custo_base', 'custo_gas_item', 'subtotal_custo', 'lucro_reais', 'lucroReais', 'custoBase', 'custo_unit',
  // 29/12/2026: campos que vazavam ou que nascem no pedido único
  'custo_pacote', 'custo_unit_previsto', 'custo_previsto', 'custo_realizado', 'margem_pct', 'margem_prevista',
  'margem_realizada', 'margem_reais', 'hora_mao_obra_custo', 'custo_mao_obra_interno',
]);
export function sanitizarCustosHttp(u, caminho, dado) {
  if (u?.gestao || pode(u, 'ver_custos') || dado == null || typeof dado !== 'object') return dado;
  const ocultarValorTotal = caminho.startsWith('/api/operacoes');
  const ocultarPrecoUnitCusto = caminho.startsWith('/api/decoracao');
  const limpar = (v) => {
    if (Array.isArray(v)) return v.map(limpar);
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, val] of Object.entries(v)) {
        if (CAMPOS_CUSTO_GESTAO.has(k)) continue;
        if (ocultarValorTotal && k === 'valor_total') continue;
        if (ocultarPrecoUnitCusto && k === 'preco_unit') continue;
        out[k] = limpar(val);
      }
      return out;
    }
    return v;
  };
  return limpar(dado);
}

async function referencias(env) {
  const [tiposRes, p] = await Promise.all([
    env.DB.prepare(`SELECT codigo, nome, m3, bar_cheio, ordem FROM cilindro_tipos WHERE COALESCE(ativo, 1) = 1 ORDER BY ordem, m3`).all(),
    params(env),
  ]);
  return {
    tamanhos: tiposRes.results,
    dias_livres: num(p.dias_livres ?? 5),
    prazo_longo_dias: num(p.prazo_longo_dias ?? 30) || 30,
    diaria: num(p.diaria ?? 30),
    reposicao_cilindro: num(p.reposicao_cilindro ?? 2500),
    reposicao_regulador: num(p.reposicao_regulador ?? 500),
    aviso_teste_dias: num(p.aviso_teste_dias ?? 90),
    prefixo: p.prefixo_cilindro || 'PB',
  };
}

async function buscarGlobal(env, u, q) {
  // Busca global (reestruturação 29/12/2026): cliente por nome, telefone ou CPF/CNPJ; pedido e orçamento novos;
  // OS antiga; produto/SKU; cilindro; contrato. Cada grupo só volta para quem tem a permissão dele.
  const raw = String(q.get('q') || '').trim();
  const vazio = { cilindros: [], clientes: [], contratos: [], ordens: [], orcamentos: [], pedidos: [], produtos: [] };
  if (raw.length < 2) return vazio;
  const t = `%${raw}%`;
  const dig = raw.replace(/\D+/g, '');
  const tDig = dig.length >= 3 ? `%${dig}%` : '__sem_digitos__';
  const soCilindros = !u?.gestao && ['motorista', 'entrega'].includes(u?.funcao);
  const verCli = !soCilindros && pode(u, 'clientes');
  const verCtr = !soCilindros && pode(u, 'contratos');
  const verVendas = !soCilindros && (pode(u, 'vendas_ver') || pode(u, 'vendas_criar'));
  const verCat = !soCilindros && pode(u, 'catalogo');
  const verOS = !soCilindros && (pode(u, 'producao') || pode(u, 'logistica') || pode(u, 'logistica_solicitar') || verVendas);
  const vazioR = Promise.resolve({ results: [] });
  const tel = `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(%s,''),' ',''),'-',''),'(',''),')',''),'+','')`;
  const [cils, clis, ctrs, ords, orcs, peds, prods] = await Promise.all([
    env.DB.prepare(`
      SELECT c.id, c.codigo, c.tipo, c.numero_gravado, c.localizacao, c.condicao_op, ${verCli ? 'cl.nome' : 'NULL'} cliente_nome
      FROM cilindros c LEFT JOIN clientes cl ON cl.id = c.cliente_id
      WHERE c.codigo LIKE ? OR COALESCE(c.numero_gravado,'') LIKE ? OR (${verCli ? 1 : 0} = 1 AND COALESCE(cl.nome,'') LIKE ?)
      ORDER BY c.codigo ASC LIMIT 10
    `).bind(t, t, t).all(),
    verCli ? env.DB.prepare(`
      SELECT c.id, c.nome, c.nome_fantasia, c.bairro, c.whatsapp FROM clientes c
      WHERE c.nome LIKE ? OR COALESCE(c.nome_fantasia,'') LIKE ? OR COALESCE(c.documento_limpo,'') LIKE ?
        OR ${tel.replace('%s', 'c.whatsapp')} LIKE ? OR ${tel.replace('%s', 'c.telefone')} LIKE ?
      ORDER BY c.nome LIMIT 10
    `).bind(t, t, tDig, tDig, tDig).all() : vazioR,
    verCtr ? env.DB.prepare(`
      SELECT id, codigo, cliente_nome, status, assinado_em FROM contratos
      WHERE codigo LIKE ? OR cliente_nome LIKE ? ORDER BY id DESC LIMIT 10
    `).bind(t, t).all() : vazioR,
    verOS ? env.DB.prepare(`
      SELECT o.id, o.numero, o.tipo, o.escopo, o.status, o.pedido_gestor, o.decoracao_resumo,
        ${verCli ? 'cl.nome' : 'NULL'} cliente_nome, op.id producao_id, op.instrucoes_montagem briefing
      FROM ordens_servico o
      LEFT JOIN clientes cl ON cl.id = o.cliente_id
      LEFT JOIN os_producao op ON op.os_id = o.id
      WHERE o.numero LIKE ? OR COALESCE(o.pedido_gestor,'') LIKE ? OR (${verCli ? 1 : 0} = 1 AND COALESCE(cl.nome,'') LIKE ?)
        OR COALESCE(o.decoracao_resumo,'') LIKE ? OR COALESCE(op.instrucoes_montagem,'') LIKE ?
      ORDER BY o.id DESC LIMIT 8
    `).bind(t, t, t, t, t).all().catch(() => ({ results: [] })) : vazioR,
    (verCat && verCli) ? env.DB.prepare(`
      SELECT id, codigo, token, titulo, cliente_nome, valor_total, obs FROM catalogo_selecoes
      WHERE codigo LIKE ? OR titulo LIKE ? OR COALESCE(cliente_nome,'') LIKE ? OR COALESCE(obs,'') LIKE ?
      ORDER BY id DESC LIMIT 6
    `).bind(t, t, t, t).all().catch(() => ({ results: [] })) : vazioR,
    verVendas ? env.DB.prepare(`
      SELECT v.id, v.numero, v.orcamento_numero, v.status_comercial, v.status_logistico, v.entrega_data, v.total, c.nome cliente_nome
      FROM vendas v JOIN clientes c ON c.id = v.cliente_id
      WHERE v.numero LIKE ? OR COALESCE(v.orcamento_numero,'') LIKE ? OR COALESCE(v.pedido_gestor,'') LIKE ? OR c.nome LIKE ?
        OR COALESCE(v.entrega_endereco,'') LIKE ? OR COALESCE(c.documento_limpo,'') LIKE ? OR ${tel.replace('%s', 'c.whatsapp')} LIKE ?
      ORDER BY v.id DESC LIMIT 8
    `).bind(t, t, t, t, t, tDig, tDig).all().catch(() => ({ results: [] })) : vazioR,
    verCat ? env.DB.prepare(`
      SELECT codigo, nome, cor, tamanho, pacote_qtd FROM catalogo_produtos
      WHERE codigo LIKE ? OR nome LIKE ? ORDER BY nome LIMIT 6
    `).bind(t, t).all().catch(() => ({ results: [] })) : vazioR,
  ]);
  const sits = await OS.situacoesPorId(env, (ords.results || []).map((o) => Number(o.id)));
  for (const o of (ords.results || [])) o.situacao = sits.get(Number(o.id));
  return {
    cilindros: cils.results || [],
    clientes: clis.results || [],
    contratos: ctrs.results || [],
    ordens: ords.results || [],
    orcamentos: orcs.results || [],
    pedidos: peds.results || [],
    produtos: prods.results || [],
  };
}

async function trocarSenha(env, u, b) {
  const atual = await env.DB.prepare(`SELECT senha_hash, sal FROM usuarios WHERE id = ?`).bind(u.id).first();
  if ((await hashSenha(String(b.atual || ''), atual.sal)).hash !== atual.senha_hash) throw new Erro(400, 'Senha atual incorreta.');
  if (String(b.nova || '').length < 6) throw new Erro(400, 'A nova senha precisa ter 6 caracteres ou mais.');
  const h = await hashSenha(String(b.nova));
  await env.DB.prepare(`UPDATE usuarios SET senha_hash=?, sal=? WHERE id=?`).bind(h.hash, h.sal, u.id).run();
  await env.DB.prepare(`DELETE FROM sessoes WHERE usuario_id = ? AND token <> ?`).bind(u.id, u.token).run();
  return { ok: true };
}

const NUMERICOS = [
  'dias_livres', 'prazo_longo_dias', 'diaria', 'aviso_teste_dias', 'custo_m3', 'sla_entrega_horas', 'sla_retirada_horas',
  'decor_perda_pct', 'decor_valor_hora', 'decor_bloco_min', 'decor_margem_pct', 'decor_arredondar', 'decor_validade_dias',
];
async function salvarParametros(env, u, b) {
  const ops = [];
  for (const [k, v] of Object.entries(b)) {
    if (NUMERICOS.includes(k)) {
      const n = num(v);
      if (!(n >= 0)) throw new Erro(400, `Valor inválido em ${k}.`);
      ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, String(n)));
    } else if (k === 'termo_texto' || k === 'prefixo_cilindro') {
      const s = String(v).trim();
      if (!s) throw new Erro(400, `${k} não pode ficar vazio.`);
      ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, k === 'prefixo_cilindro' ? s.toUpperCase().replace(/[^A-Z0-9]/g, '') : s));
    } else if (k === 'empresa_whatsapp') {
      ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, String(v ?? '').trim()));
    }
  }
  if (ops.length) {
    await env.DB.batch(ops);
    limparCacheParams(env);
  }
  await registrar(env, u.id, 'parametros', null, JSON.stringify(b).slice(0, 1000));
  return paramsPublicos(await params(env, { forcar: true }));
}

const ESTOQUE = ['admin', 'gestao', 'estoque', 'operacao'];
const CLIENTES = ['admin', 'gestao', 'estoque', 'operacao', 'coordenacao', 'comercial', 'vendas'];
async function so(u, funcoes, fn, env = null, req = null, alvo = null) {
  if (u.gestao) return fn();
  const perms = Array.isArray(u.permissoes_efetivas) ? u.permissoes_efetivas : null;
  const permNecessaria = funcoes === ESTOQUE ? 'operacoes' : 'contratos';
  if (funcoesDo(u).some((f) => funcoes.includes(f)) && (!perms || perms.includes('*') || perms.includes(permNecessaria) || perms.includes('cilindros_criar'))) {
    return fn();
  }
  if (env) await registrar(env, u?.id, 'acesso_negado', alvo || 'rota', `Função ${u?.funcao || ''} bloqueada`, { ip: req?.headers?.get('CF-Connecting-IP') || null });
  throw new Erro(403, 'Esta ação exige outra permissão.');
}
// Leitura que expõe dados de cliente (CPF/CNPJ, endereço, contrato): só quem tem a permissão.
async function comPerm(u, perm, fn, env = null, alvo = null) {
  if (u.gestao || pode(u, perm)) return fn();
  if (env) await registrar(env, u?.id, 'acesso_negado', alvo || 'leitura', `Função ${u?.funcao || ''} sem permissão "${perm}"`);
  throw new Erro(403, 'Esta tela não faz parte da sua função.');
}
async function soGestao(u, fn, env = null, req = null, alvo = null) {
  if (u.gestao) return fn();
  if (env) await registrar(env, u?.id, 'acesso_negado', alvo || 'rota_gestao', `Tentativa de acesso exclusivo de gestão (${u?.funcao || ''})`, { ip: req?.headers?.get('CF-Connecting-IP') || null });
  throw new Erro(403, 'Somente a gestão tem acesso.');
}

async function paginaConvite(env, req, token) {
  const c = await env.DB.prepare(`SELECT id, nome, funcao FROM usuarios WHERE convite = ? AND convite_expira > datetime('now') AND ativo = 1`).bind(token).first();
  if (req.method === 'POST') {
    exigirCabecalho(req);
    if (!c) throw new Erro(410, 'Este convite expirou. Peça um novo à gestão.');
    const b = await corpo(req);
    const email = String(b.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Erro(400, 'Digite um e-mail válido.');
    if (String(b.senha || '').length < 6) throw new Erro(400, 'A senha precisa ter 6 caracteres ou mais.');
    if (b.senha !== b.senha2) throw new Erro(400, 'As senhas não conferem.');
    const ja = await env.DB.prepare(`SELECT id FROM usuarios WHERE email = ? AND id != ?`).bind(email, c.id).first();
    if (ja) throw new Erro(409, 'Este e-mail já está em uso.');
    const h = await hashSenha(String(b.senha));
    await env.DB.batch([
      env.DB.prepare(`UPDATE usuarios SET email = ?, senha_hash = ?, sal = ?, convite = NULL, convite_expira = NULL WHERE id = ?`).bind(email, h.hash, h.sal, c.id),
      env.DB.prepare(`DELETE FROM sessoes WHERE usuario_id = ?`).bind(c.id),
    ]);
    await registrar(env, c.id, 'convite_aceito', email, null);
    const r = await entrar(env, email, b.senha, req.headers.get('CF-Connecting-IP') || '');
    if (r.erro || !r.token) throw new Erro(429, r.erro || 'Não foi possível iniciar sessão agora.');
    return json({ ok: true }, 200, { 'Set-Cookie': cookieSessao(r.token, req) });
  }
  const corpoHtml = c ? `<p>Olá, <b>${esc(c.nome)}</b>! Crie seu acesso ao Play OS (${esc((FUNCOES[c.funcao] || {}).nome || '')}).</p>
    <form id="f"><label>Seu e-mail<input name="email" type="email" required autocomplete="email"></label>
    <label>Crie uma senha<input name="senha" type="password" required minlength="6" autocomplete="new-password"></label>
    <label>Repita a senha<input name="senha2" type="password" required minlength="6" autocomplete="new-password"></label>
    <button>Criar acesso</button><p id="msg"></p></form>
    <script>document.getElementById('f').onsubmit=async(e)=>{e.preventDefault();const f=e.target;const b=Object.fromEntries(new FormData(f));
    const r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json','X-PB':'1'},body:JSON.stringify(b)});const j=await r.json();
    if(r.ok){location.href='/'}else{document.getElementById('msg').textContent=j.erro||'Não foi possível criar.'}};</script>`
    : '<p>Este convite expirou. Peça um novo à gestão.</p>';
  return new Response(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Acesso — Play OS</title><link rel="icon" href="/logo.png">
  <style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f2f5f8;color:#14212b}main{max-width:420px;margin:0 auto;padding:24px}img{height:90px;display:block;margin:0 auto 10px}
  label{display:block;margin:12px 0;font-weight:600}input{display:block;width:100%;box-sizing:border-box;margin-top:6px;padding:12px;font-size:16px;border:1px solid #cbd5df;border-radius:12px}
  button{width:100%;padding:14px;font-size:16px;font-weight:700;border:0;border-radius:12px;background:#0B3D52;color:#fff;cursor:pointer}#msg{color:#b42318}</style></head>
  <body><main><img src="/logo.png" alt="Play Balão">${corpoHtml}</main></body></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...seguranca() } });
}

async function paginaTermo(env, token) {
  const d = await Cil.termoDados(env, token);
  if (!d) return new Response('Termo não encontrado.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  const { k, texto } = d;
  const aceito = k.termo_aceite_em
    ? `<div class="ok"><b>Termo aceito</b> por ${esc(k.termo_aceite_nome)}${k.termo_aceite_doc ? ` (${esc(k.termo_aceite_doc)})` : ''} em ${esc(k.termo_aceite_em)} (UTC).</div>
       <button class="sec" onclick="print()">Salvar em PDF / imprimir</button>`
    : `<form id="f"><h2>Aceite eletrônico</h2><label>Nome completo<input name="nome" required minlength="3" autocomplete="name"></label>
       <label>CPF ou CNPJ<input name="documento" inputmode="numeric"></label>
       <label class="chk"><input type="checkbox" name="aceito" required> Li e concordo com os termos deste comodato de cilindro.</label>
       <button>Aceitar termo</button><p id="msg"></p></form>
       <script>
       document.getElementById('f').onsubmit=async(e)=>{e.preventDefault();const f=e.target,bt=f.querySelector('button');bt.disabled=true;
       const b={nome:f.nome.value,documento:f.documento.value,aceito:f.aceito.checked};
       const r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json','X-PB':'1'},body:JSON.stringify(b)});
       const j=await r.json();if(r.ok){location.reload()}else{bt.disabled=false;document.getElementById('msg').textContent=j.erro||'Não foi possível registrar.'}};
       </script>`;
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Comodato de Cilindro — ${esc(k.codigo)}</title><link rel="icon" href="/logo.png"><style>
  *{box-sizing:border-box}body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f2f5f8;color:#14212b}
  main{max-width:680px;margin:0 auto;padding:20px}header{display:flex;gap:14px;align-items:center;margin-bottom:14px;background:#0B3D52;color:#fff;padding:16px;border-radius:16px}header img{height:60px;background:#fff;border-radius:10px;padding:4px}
  h1{font-size:19px;margin:0}h2{font-size:17px;color:#0B3D52}.sub{opacity:.88;font-size:13px;margin-top:2px}
  .resumo{display:grid;grid-template-columns:1fr 1fr;gap:10px;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:14px;margin-bottom:12px;font-size:15px}
  .resumo b{display:block;font-size:12px;color:#64748b;font-weight:600}
  pre{white-space:pre-wrap;font-family:inherit;font-size:15px;line-height:1.58;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:16px}
  form{background:#fff;border:2px solid #F58220;border-radius:16px;padding:16px;margin-top:14px}
  label{display:block;margin:12px 0;font-weight:600;font-size:14px}input:not([type=checkbox]){display:block;width:100%;margin-top:6px;padding:12px;font-size:16px;border:1px solid #cbd5e1;border-radius:10px}
  .chk{display:flex;gap:10px;align-items:center;font-weight:500}.chk input{width:22px;height:22px;accent-color:#0B3D52}
  button{width:100%;padding:14px;font-size:16px;font-weight:700;border:0;border-radius:12px;background:#0B3D52;color:#fff;cursor:pointer}
  button.sec{background:#fff;color:#0B3D52;border:1px solid #0B3D52;margin-top:12px}
  .ok{background:#e6f6ee;border:1px solid #9ad7b3;padding:14px;border-radius:12px;color:#067647;margin-top:12px}#msg{color:#b42318}
  @media print{body{background:#fff}header{background:#fff;color:#000;border:1px solid #ccc}button,form{display:none}pre,.resumo{border:0;padding:0}}</style></head>
  <body><main><header><img src="/logo.png" alt="Play Balão"><div><h1>Comodato de Cilindro</h1><div class="sub">Fly Balão Gás Hélio Ltda. — Play Balão</div></div></header>
  <div class="resumo"><div><b>Cliente</b>${esc(k.cliente_nome)}</div><div><b>Cilindro</b>${esc(k.codigo)} · ${esc(k.tipo_nome)}</div>
  <div><b>Entregue em</b>${esc(String(k.entregue_em).split('-').reverse().join('/'))}</div><div><b>Capacidade</b>${esc(k.tipo_nome)}</div></div>
  <pre>${esc(texto)}</pre>${aceito}</main></body></html>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...seguranca() } });
}

function exigirCabecalho(req) {
  if (req.headers.get('X-PB') !== '1') throw new Erro(403, 'Requisição recusada.');
}
async function corpo(req) {
  try {
    const v = await req.json();
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { throw new Erro(400, 'Dados inválidos.'); }
}
function seguranca() {
  return { 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
