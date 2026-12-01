// Play Balão OS v5 — Decorações com precificação + baixa fracionada no Olist,
// gestão individual de cilindros de gás hélio com conciliação de volume (m³) × Olist,
// propostas comerciais, operações em lote, agenda semanal e zero N+1.

import pagina from './pagina.html';
import qrcodeJs from './dab301aca62a102889f05980c3e91ace66a60192-qrcode.txt';
import logoPng from './d6b0bbb8c3bf3018877f56d4aa5cfdbc05009cde-logo.png';
import { garantirEsquema } from './esquema.js';
import { garantirAdmin, entrar, sair, usuarioDaRequisicao, cookieSessao, cookieApagar, hashSenha, registrar, tokenAleatorio, FUNCOES, pode } from './acesso.js';
import * as Cil from './cilindros.js';
import * as Ops from './operacoes.js';
import * as Crm from './crm_helio.js';
import * as Intel from './inteligencia.js';
import * as Fic from './fichas.js';
import * as Ide from './ideias.js';
import * as Olist from './olist.js';
import * as Ped from './pedidos.js';
import * as Est from './estoque.js';
import * as Cot from './cotacoes.js';
import * as Gestor from './gestor.js';
import * as Gas from './gas.js';
import * as Ctr from './contratos.js';
import { Erro, json, params, paramsPublicos, limparCacheParams } from './util.js';
import { hojeBR, situacaoComodato, situacaoTeste, num, somarDias, round2, volumeCilindro } from './regras.js';

const MANIFEST = JSON.stringify({
  name: 'Play Balão OS',
  short_name: 'Play OS',
  start_url: '/',
  display: 'standalone',
  background_color: '#f2f5f8',
  theme_color: '#0E4C64',
  icons: [{ src: '/logo.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
});

const SW_JS = `
const CACHE = 'pbos-v5';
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
  if (STATIC.includes(u.pathname) || u.pathname.startsWith('/catalogo/')) {
    e.respondWith(caches.match(e.request).then((c) => c || fetch(e.request).then((r) => {
      if (r.ok) { const cl = r.clone(); caches.open(CACHE).then((ca) => ca.put(e.request, cl)); }
      return r;
    })));
  }
});
`;

export default {
  async scheduled(evento, env, ctx) {
    const minuto = new Date(evento.scheduledTime || Date.now()).getUTCMinutes();
    ctx.waitUntil((async () => {
      if (minuto % 5 === 0) {
        try { await garantirEsquema(env); await Ped.sincronizar(env, null); }
        catch (e) { console.error('sincronizar Olist', e?.message || e); }
        try { await Est.processar(env); } catch (e) { console.error('baixa de estoque', e?.message || e); }
      } else {
        try { await garantirEsquema(env); await Gestor.rodar(env); } catch (e) { console.error('gestor → olist', e?.message || e); }
      }
    })());
  },
  async fetch(req, env) {
    try {
      const est = estatico(req);
      if (est) return est;
      await garantirEsquema(env);
      await garantirAdmin(env);
      return await rotear(req, env);
    } catch (e) {
      const status = e instanceof Erro ? e.status : 500;
      if (status === 500) console.error(e);
      return json({ erro: status === 500 ? 'Erro interno. Tente de novo; se repetir, avise a gestão.' : e.message }, status);
    }
  },
};

function estatico(req) {
  if (req.method !== 'GET') return null;
  const c = new URL(req.url).pathname;
  if (c === '/' || c === '/index.html') return new Response(pagina, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...seguranca() } });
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

  // Montagem (sem preço, sem login)
  let m = caminho.match(/^\/d\/([a-f0-9]{32})$/);
  if (m && metodo === 'GET') {
    const html = await Cot.paginaPublica(env, m[1]);
    return new Response(html || 'Link não encontrado.', { status: html ? 200 : 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
  }
  // Proposta comercial para o cliente final (com fotos, valores e botão Aprovar)
  m = caminho.match(/^\/p\/([a-f0-9]{32})$/);
  if (m && metodo === 'GET') {
    const html = await Cot.paginaProposta(env, m[1]);
    return new Response(html || 'Proposta não encontrada.', { status: html ? 200 : 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...seguranca() } });
  }
  if (m && metodo === 'POST') {
    exigirCabecalho(req);
    return json(await Cot.aprovarProposta(env, m[1], await corpo(req), ip));
  }
  // Etiqueta QR do cilindro
  m = caminho.match(/^\/c\/([A-Za-z0-9-]+)$/);
  if (m) return Response.redirect(`${url.origin}/#/cilindro/${m[1].toUpperCase()}`, 302);

  // Convite de acesso
  m = caminho.match(/^\/convite\/([a-f0-9]{32})$/);
  if (m) return paginaConvite(env, req, m[1]);

  // Contrato eletrônico público (comodato de cilindro, pegue e monte, estruturas/arcos/birutas/torres)
  m = caminho.match(/^\/contrato\/([a-f0-9]{32})$/);
  if (m && metodo === 'GET') {
    const html = await Ctr.paginaPublica(env, m[1]);
    return new Response(html || 'Contrato não encontrado.', { status: html ? 200 : 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...seguranca() } });
  }
  if (m && metodo === 'POST') {
    exigirCabecalho(req);
    return json(await Ctr.aceitarPublico(env, m[1], await corpo(req), ip));
  }

  // Termo de comodato (retrocompatível)
  m = caminho.match(/^\/t\/([a-f0-9]{32})$/);
  if (m && metodo === 'GET') return paginaTermo(env, m[1]);
  if (m && metodo === 'POST') {
    exigirCabecalho(req);
    const b = await corpo(req);
    const doPedido = await env.DB.prepare(`SELECT id FROM pedidos WHERE termo_token = ?`).bind(m[1]).first();
    return json(doPedido ? await Ped.aceitarTermo(env, m[1], b, ip) : await Cil.aceitarTermo(env, m[1], b, ip));
  }

  if (!caminho.startsWith('/api/')) return new Response('Não encontrado', { status: 404 });
  if (metodo !== 'GET') exigirCabecalho(req);

  if (caminho === '/api/entrar' && metodo === 'POST') {
    const b = await corpo(req);
    const r = await entrar(env, b.email, b.senha, ip);
    if (r.erro) return json({ erro: r.erro }, 401);
    return json({ ok: true }, 200, { 'Set-Cookie': cookieSessao(r.token, req) });
  }

  const u = await usuarioDaRequisicao(env, req);
  if (!u) return json({ erro: 'Entre de novo.' }, 401);

  if (caminho === '/api/sair' && metodo === 'POST') {
    await sair(env, req);
    return json({ ok: true }, 200, { 'Set-Cookie': cookieApagar() });
  }

  const q = url.searchParams;
  const b = metodo === 'POST' ? await corpo(req) : {};
  const euObj = () => ({ id: u.id, nome: u.nome, email: u.email, perfil: u.perfil, funcao: u.funcao, funcao_nome: (FUNCOES[u.funcao] || {}).nome, precos: u.precos, gestao: u.gestao });

  // Exportação CSV / Excel (UTF-8 BOM)
  m = caminho.match(/^\/api\/exportar\/([a-z_]+)$/);
  if (m && metodo === 'GET') {
    const exp = await Intel.exportarCSV(env, u, m[1]);
    return new Response(exp.csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${exp.nome}"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  const rotas = [
    // === PLATAFORMA ESPECIALISTA EM GESTÃO DE CILINDROS DE GÁS HÉLIO (6 ÁREAS · 100% INDEPENDENTE DO OLIST) ===
    // 1. Visão geral
    ['GET', /^\/api\/visao-geral$/, () => Intel.visaoGeral(env, u)],
    // 2. Cilindros (Matriz consolidada, 3D, capacidades, QR)
    ['GET', /^\/api\/cilindros\/matriz$/, () => Intel.matrizCilindros(env, u, q)],
    ['POST', /^\/api\/capacidades$/, () => soGestao(u, () => Cil.salvarCapacidade(env, u, b))],
    // 3. Central Única de Operações (12 tipos atômicos + estorno + logística + inventário QR)
    ['GET', /^\/api\/operacoes$/, () => Ops.listarOperacoes(env, u, q)],
    ['POST', /^\/api\/operacoes$/, () => Ops.registrarOperacao(env, u, b, { origin: url.origin })],
    ['POST', /^\/api\/operacoes\/(\d+)\/estornar$/, (id) => Ops.estornarOperacao(env, u, id, b)],
    ['GET', /^\/api\/logistica$/, () => Ops.listarLogistica(env, u, q)],
    ['POST', /^\/api\/logistica$/, () => Ops.criarParada(env, u, b)],
    ['POST', /^\/api\/logistica\/(\d+)$/, (id) => Ops.atualizarParada(env, u, id, b)],
    ['POST', /^\/api\/logistica\/(\d+)\/concluir$/, (id) => Ops.concluirParada(env, u, id, b, { origin: url.origin })],
    ['GET', /^\/api\/inventarios$/, () => Ops.listarInventarios(env)],
    ['POST', /^\/api\/inventarios$/, () => Ops.iniciarInventario(env, u, b)],
    ['GET', /^\/api\/inventarios\/(\d+)$/, (id) => Ops.detalheInventario(env, id)],
    ['POST', /^\/api\/inventarios\/(\d+)\/escanear$/, (id) => Ops.escanearInventario(env, u, id, b)],
    ['POST', /^\/api\/inventarios\/itens\/(\d+)\/aprovar$/, (id) => Ops.aprovarDivergenciaInventario(env, u, id, b)],
    ['POST', /^\/api\/inventarios\/(\d+)\/fechar$/, (id) => Ops.fecharInventario(env, u, id)],
    // 4. Clientes de Hélio + CRM + Importação Planilha + Recargas Preditivas
    ['GET', /^\/api\/clientes-helio$/, () => Crm.listarClientesHelio(env, u, q)],
    ['POST', /^\/api\/clientes-helio$/, () => Crm.salvarClienteHelio(env, u, null, b)],
    ['POST', /^\/api\/clientes-helio\/importar$/, () => Crm.importarClientesLote(env, u, b)],
    ['GET', /^\/api\/clientes-helio\/(\d+)$/, (id) => Crm.detalheClienteHelio(env, u, id)],
    ['POST', /^\/api\/clientes-helio\/(\d+)$/, (id) => Crm.salvarClienteHelio(env, u, id, b)],
    ['POST', /^\/api\/clientes-helio\/(\d+)\/atividades$/, (id) => Crm.registrarAtividade(env, u, id, b)],
    ['GET', /^\/api\/recargas-preditivas$/, () => Crm.filaRecargasPreditivas(env, u)],
    // 5. Contratos (multi-cilindro + modelos versionados + validação jurídica + devolução parcial)
    ['GET', /^\/api\/contratos\/modelos$/, () => Ctr.listarModelos(env)],
    ['POST', /^\/api\/contratos\/modelos$/, () => Ctr.salvarModelo(env, u, b)],
    ['POST', /^\/api\/contratos\/modelos\/(\d+)\/validar$/, (id) => Ctr.validarModeloJuridico(env, u, id)],
    ['POST', /^\/api\/contratos\/(\d+)\/devolver-cilindro$/, (id) => Ctr.devolucaoParcialCilindro(env, u, id, b)],
    // 6. Gestão (Produtividade patrimonial + Meta R$ 200k + Auditoria)
    ['GET', /^\/api\/gestao\/produtividade$/, () => Intel.produtividadePatrimonial(env, u, q)],
    ['GET', /^\/api\/gestao\/meta$/, () => Intel.obterMeta200k(env, u)],
    ['POST', /^\/api\/gestao\/meta$/, () => Intel.salvarMeta200k(env, u, b)],
    ['GET', /^\/api\/auditoria$/, () => Intel.listarAuditoria(env, u, q)],

    // Central de Contratos (Cilindros + Pegue e Monte + Estruturas/Arcos/Birutas/Torres)
    ['GET', /^\/api\/contratos$/, () => Ctr.listar(env, u, q)],
    ['POST', /^\/api\/contratos$/, () => so(u, CLIENTES, () => Ctr.criar(env, u, b, url.origin))],
    ['GET', /^\/api\/contratos\/(\d+)$/, (id) => Ctr.detalhe(env, u, id)],
    ['POST', /^\/api\/contratos\/(\d+)\/enviar$/, (id) => so(u, CLIENTES, () => Ctr.enviar(env, u, id, b, url.origin))],
    ['POST', /^\/api\/contratos\/(\d+)\/renovar$/, (id) => so(u, ['gestao', 'vendas', 'estoque'], () => Ctr.renovar(env, u, id, b, url.origin))],
    ['POST', /^\/api\/contratos\/(\d+)\/arquivar$/, (id) => so(u, CLIENTES, () => Ctr.arquivar(env, u, id, b))],
    ['POST', /^\/api\/contratos\/(\d+)\/cancelar$/, (id) => so(u, ['gestao', 'vendas'], () => Ctr.cancelar(env, u, id, b))],
    ['POST', /^\/api\/contratos\/(\d+)\/excluir$/, (id) => so(u, ['gestao', 'vendas'], () => Ctr.excluir(env, u, id))],

    // Endpoints unificados (alta velocidade, 1 única viagem)
    ['GET', /^\/api\/boot$/, () => boot(env, u, euObj())],
    ['GET', /^\/api\/painel\/resumo$/, () => painelOperacional(env, u)],
    ['GET', /^\/api\/gestao\/resumo$/, () => soGestao(u, () => gestaoResumo(env, u))],
    ['GET', /^\/api\/frota\/resumo$/, () => frotaResumo(env, u)],
    ['GET', /^\/api\/disponibilidade$/, () => Ped.disponibilidade(env)],
    ['GET', /^\/api\/agenda$/, () => agenda(env, u)],
    ['GET', /^\/api\/buscar$/, () => buscarGlobal(env, u, q)],

    // Conciliação de Gás (Cilindros Play OS ↔ Estoque total Olist)
    ['GET', /^\/api\/gas$/, () => Gas.resumo(env, u)],
    ['POST', /^\/api\/gas\/consultar$/, () => Gas.consultarOlist(env, u)],
    ['POST', /^\/api\/gas\/produtos$/, () => Gas.salvarProduto(env, u, b)],
    ['POST', /^\/api\/gas\/produtos\/([^/]+)\/remover$/, (id) => Gas.removerProduto(env, u, decodeURIComponent(id))],
    ['POST', /^\/api\/gas\/config$/, () => Gas.salvarConfig(env, u, b)],
    ['POST', /^\/api\/gas\/sincronizar$/, () => Gas.sincronizarComOlist(env, u, b)],
    ['POST', /^\/api\/cilindros\/([A-Z0-9-]+)\/gas$/, (c) => Gas.ajustarGasCilindro(env, u, c, b)],

    // Diárias de comodato (agora expostas!)
    ['GET', /^\/api\/diarias$/, () => soPrecos(u, () => Cil.diariasALancar(env))],
    ['POST', /^\/api\/comodatos\/(\d+)\/diarias$/, (id) => soGestao(u, () => Cil.lancarDiarias(env, u, id, b))],

    // Operações em lote de cilindros
    ['POST', /^\/api\/cilindros\/lote\/encher$/, () => so(u, ESTOQUE, () => Cil.encherLote(env, u, b))],
    ['POST', /^\/api\/cilindros\/lote\/devolver$/, () => so(u, CUSTODIA, () => Cil.devolverLote(env, u, b))],

    // Rotas existentes (100% retrocompatíveis)
    ['GET', /^\/api\/eu$/, () => euObj()],
    ['GET', /^\/api\/painel$/, () => painel(env, u)],
    ['GET', /^\/api\/referencias$/, () => referencias(env, u)],

    ['GET', /^\/api\/clientes$/, () => clientes(env, q)],
    ['POST', /^\/api\/clientes$/, () => so(u, CLIENTES, () => salvarCliente(env, u, null, b))],
    ['POST', /^\/api\/clientes\/(\d+)$/, (id) => so(u, CLIENTES, () => salvarCliente(env, u, id, b))],

    ['GET', /^\/api\/cilindros$/, () => Cil.listar(env, u, q)],
    ['POST', /^\/api\/cilindros$/, () => so(u, ESTOQUE, () => Cil.criar(env, u, b))],
    ['GET', /^\/api\/cilindros\/([A-Z0-9-]+)$/, (c) => Cil.detalhe(env, u, c)],
    ['POST', /^\/api\/cilindros\/([A-Z0-9-]+)\/editar$/, (c) => so(u, ESTOQUE, () => Cil.editar(env, u, c, b))],
    ['POST', /^\/api\/cilindros\/([A-Z0-9-]+)\/entregar$/, (c) => so(u, CUSTODIA, () => Cil.entregar(env, u, c, b, { origin: url.origin }))],
    ['POST', /^\/api\/cilindros\/([A-Z0-9-]+)\/devolver$/, (c) => so(u, CUSTODIA, () => Cil.devolver(env, u, c, b))],
    ['POST', /^\/api\/cilindros\/([A-Z0-9-]+)\/encher$/, (c) => so(u, ESTOQUE, () => Cil.encher(env, u, c, b))],
    ['POST', /^\/api\/cilindros\/([A-Z0-9-]+)\/casco$/, (c) => so(u, CUSTODIA, () => Cil.casco(env, u, c, b))],
    ['POST', /^\/api\/cilindros\/([A-Z0-9-]+)\/local$/, (c) => so(u, ESTOQUE, () => Cil.mudarLocal(env, u, c, b))],
    ['POST', /^\/api\/cilindros\/([A-Z0-9-]+)\/conferir$/, (c) => so(u, CUSTODIA, () => Cil.conferir(env, u, c, b))],
    ['POST', /^\/api\/troca$/, () => so(u, CUSTODIA, () => Cil.trocar(env, u, b))],
    ['POST', /^\/api\/comodatos\/(\d+)\/prorrogar$/, (id) => so(u, ['gestao', 'vendas', 'estoque'], () => Cil.prorrogar(env, u, id, b))],
    ['POST', /^\/api\/fichas\/(\d+)\/personalizacao$/, (id) => Fic.personalizacao(env, u, id, b)],
    ['GET', /^\/api\/ideias$/, () => Ide.listar(env, u)],
    ['POST', /^\/api\/ideias$/, () => Ide.criar(env, u, b)],
    ['POST', /^\/api\/ideias\/(\d+)$/, (id) => Ide.editar(env, u, id, b)],
    ['POST', /^\/api\/ideias\/(\d+)\/desativar$/, (id) => Ide.desativar(env, u, id)],
    ['GET', /^\/api\/ideias\/(\d+)\/sugestao$/, (id) => Ide.sugestao(env, u, id)],
    ['GET', /^\/api\/catalogo-modelos$/, () => Fic.modelosCatalogo(env, u)],
    ['GET', /^\/api\/montagem$/, () => Cot.filaMontagem(env, u, q)],
    ['GET', /^\/api\/cotacoes$/, () => Cot.listar(env, u, url.searchParams)],
    ['GET', /^\/api\/decoracoes-vendidas$/, () => Cot.vendidas(env)],
    ['POST', /^\/api\/cotacoes$/, () => Cot.criar(env, u, b)],
    ['POST', /^\/api\/cotacoes\/do-modelo$/, () => Cot.usarModelo(env, u, b)],
    ['POST', /^\/api\/cotacoes\/do-catalogo$/, () => Cot.adicionarDoCatalogo(env, u, b)],
    ['GET', /^\/api\/cotacoes\/(\d+)$/, (id) => Cot.detalhe(env, u, id)],
    ['POST', /^\/api\/cotacoes\/(\d+)$/, (id) => Cot.salvar(env, u, id, b)],
    ['POST', /^\/api\/cotacoes\/(\d+)\/item-rapido$/, (id) => Cot.adicionarItemRapido(env, u, id, b)],
    ['POST', /^\/api\/cotacoes\/(\d+)\/aprovar$/, (id) => Cot.aprovarManual(env, u, id, b)],
    ['POST', /^\/api\/cotacoes\/(\d+)\/contrato$/, (id) => soPrecos(u, () => Ctr.criarDaCotacao(env, u, id, b, url.origin))],
    ['POST', /^\/api\/fichas\/(\d+)\/rapido$/, (id) => Cot.atualizarPecaRapida(env, u, id, b)],
    ['POST', /^\/api\/cotacoes\/(\d+)\/duplicar$/, (id) => Cot.duplicar(env, u, id)],
    ['POST', /^\/api\/cotacoes\/(\d+)\/cancelar$/, (id) => Cot.cancelar(env, u, id)],
    ['POST', /^\/api\/cotacoes\/(\d+)\/excluir$/, (id) => Cot.excluir(env, u, id)],
    ['POST', /^\/api\/cotacoes\/(\d+)\/usar\/(\d+)$/, (id, f) => Cot.usarArranjo(env, u, id, f)],
    ['GET', /^\/api\/cotacoes\/(\d+)\/texto-olist$/, (id) => Cot.textoOlist(env, u, id, url.origin)],
    ['POST', /^\/api\/fichas\/(\d+)\/duplicar-arranjo$/, (id) => Cot.duplicarArranjo(env, u, id)],
    ['GET', /^\/api\/gestor-olist$/, () => Gestor.resumo(env, u)],
    ['GET', /^\/api\/gestor-olist\/amostra\/([a-z_]+)$/, (e) => Gestor.amostra(env, u, e)],
    ['POST', /^\/api\/gestor-olist\/fase$/, () => Gestor.mudarFase(env, u, b.fase)],
    ['GET', /^\/api\/baixas$/, () => Est.resumo(env, u)],
    ['POST', /^\/api\/baixas\/reenviar$/, () => Est.reenviar(env, u)],
    ['GET', /^\/api\/fichas\/(\d+)\/baixas$/, (id) => Est.daFicha(env, u, id)],

    ['GET', /^\/api\/materiais$/, () => Fic.materiais(env, u, q)],
    ['GET', /^\/api\/materiais\/resumo$/, () => Fic.resumoMateriais(env, u)],
    ['POST', /^\/api\/materiais$/, () => Fic.salvarMaterial(env, u, null, b)],
    ['POST', /^\/api\/materiais\/importar-lote$/, () => Fic.importarLoteMateriais(env, u, b)],
    ['POST', /^\/api\/materiais\/(\d+)$/, (id) => Fic.salvarMaterial(env, u, id, b)],
    ['POST', /^\/api\/materiais\/(\d+)\/embalagem$/, (id) => Fic.embalagem(env, u, id, b)],
    ['GET', /^\/api\/entregas$/, () => Fic.entregas(env, u)],
    ['POST', /^\/api\/entregas$/, () => Fic.salvarEntrega(env, u, null, b)],
    ['POST', /^\/api\/entregas\/(\d+)$/, (id) => Fic.salvarEntrega(env, u, id, b)],
    ['GET', /^\/api\/fichas$/, () => Fic.listar(env, u, q)],
    ['POST', /^\/api\/fichas$/, () => Fic.salvar(env, u, null, b)],
    ['POST', /^\/api\/fichas\/simular$/, () => Fic.simular(env, u, b)],
    ['GET', /^\/api\/fichas\/desatualizadas$/, () => soGestao(u, () => Fic.desatualizadas(env))],
    ['GET', /^\/api\/fichas\/(\d+)$/, (id) => Fic.detalhe(env, u, id)],
    ['POST', /^\/api\/fichas\/(\d+)$/, (id) => Fic.salvar(env, u, id, b)],
    ['POST', /^\/api\/fichas\/(\d+)\/duplicar$/, (id) => Fic.duplicar(env, u, id, b)],
    ['POST', /^\/api\/fichas\/(\d+)\/status$/, (id) => Fic.mudarStatus(env, u, id, b)],
    ['POST', /^\/api\/fichas\/(\d+)\/producao$/, (id) => Fic.avancarProducao(env, u, id, b)],
    ['POST', /^\/api\/fichas\/(\d+)\/arquivar$/, (id) => Fic.arquivar(env, u, id)],
    ['POST', /^\/api\/fichas\/(\d+)\/olist$/, (id) => Fic.olistAtualizado(env, u, id, b)],

    ['GET', /^\/api\/pedidos$/, () => Ped.listar(env, u, q)],
    ['POST', /^\/api\/pedidos\/importar$/, () => Ped.importar(env, u, b.numero)],
    ['POST', /^\/api\/pedidos\/sincronizar$/, async () => { if (['montagem', 'personalizacao'].includes(u.funcao)) throw new Erro(403, 'Sem acesso.'); return Ped.sincronizar(env, u.id); }],
    ['GET', /^\/api\/pedidos\/(\d+)$/, (id) => Ped.detalhe(env, u, id)],
    ['POST', /^\/api\/pedidos\/(\d+)\/saida$/, (id) => Ped.salvarSaida(env, u, id, b)],
    ['POST', /^\/api\/pedidos\/(\d+)\/atualizar$/, (id) => Ped.atualizarDoOlist(env, u, id)],
    ['POST', /^\/api\/pedidos\/(\d+)\/modo$/, (id) => Ped.definirModo(env, u, id, b)],
    ['POST', /^\/api\/pedidos\/(\d+)\/itens\/(\d+)\/tamanho$/, (id, it) => Ped.definirTamanho(env, u, id, it, b)],
    ['POST', /^\/api\/pedidos\/(\d+)\/itens\/(\d+)\/nao-gas$/, (id, it) => Ped.naoEhGas(env, u, id, it)],
    ['POST', /^\/api\/pedidos\/(\d+)\/cancelar$/, (id) => Ped.cancelar(env, u, id)],
    ['POST', /^\/api\/pedidos\/(\d+)\/alocar$/, (id) => Ped.alocar(env, u, id, b)],
    ['POST', /^\/api\/pedidos\/(\d+)\/itens\/(\d+)$/, (id, it) => Ped.marcarItem(env, u, id, it, b)],
    ['POST', /^\/api\/pedidos\/(\d+)\/separado$/, (id) => Ped.concluirSeparacao(env, u, id)],
    ['POST', /^\/api\/pedidos\/(\d+)\/saiu$/, (id) => Ped.saiu(env, u, id)],
    ['POST', /^\/api\/pedidos\/(\d+)\/entregue$/, (id) => Ped.entregue(env, u, id, b)],
    ['POST', /^\/api\/pedidos\/(\d+)\/decoracao$/, (id) => Ped.vincularDecoracao(env, u, id, b.ficha_id)],
    ['GET', /^\/api\/estoque$/, () => Ped.filaEstoque(env, u)],
    ['GET', /^\/api\/expedicao$/, () => Ped.filaExpedicao(env, u)],
    ['POST', /^\/api\/fichas\/(\d+)\/valor$/, (id) => Ped.valorDecoracao(env, u, id, b, async (f) => (await Fic.calcular(env, f, await params(env))).preco)],
    ['GET', /^\/api\/fichas\/(\d+)\/texto-olist$/, (id) => Ped.textoOlist(env, u, id, async (f) => (await Fic.calcular(env, f, await params(env))).preco)],

    ['GET', /^\/api\/olist$/, async () => {
      const p = await params(env);
      let leitura = null; try { leitura = JSON.parse(p.olist_ultima_leitura || 'null'); } catch {}
      const fora = u.precos ? (await env.DB.prepare(`SELECT numero, situacao, motivo, visto_em FROM olist_vistos WHERE relevante = 0 ORDER BY visto_em DESC LIMIT 15`).all()).results : [];
      return { ligado: await Olist.ligado(env), ultima_sync: p.olist_ultima_sync || null, leitura, situacoes: p.olist_situacoes || '', fora };
    }],
    ['POST', /^\/api\/olist$/, () => soGestao(u, () => salvarTokenOlist(env, u, b))],
    ['GET', /^\/api\/olist\/clientes$/, () => Olist.buscarContatos(env, textoBusca(q))],
    ['POST', /^\/api\/olist\/clientes\/(\d+)$/, (id) => clienteDoOlist(env, u, id)],
    ['GET', /^\/api\/olist\/produtos$/, () => soPrecos(u, () => Olist.buscarProdutos(env, textoBusca(q)))],
    ['POST', /^\/api\/olist\/produtos\/(\d+)$/, (id) => soPrecos(u, () => Fic.materialDoOlist(env, u, id))],
    ['POST', /^\/api\/olist\/importar-produtos$/, () => soGestao(u, () => Fic.importarTodosOlist(env, u, b))],
    ['POST', /^\/api\/olist\/atualizar-precos$/, () => soGestao(u, () => Fic.atualizarPrecosOlist(env, u))],
    ['GET', /^\/api\/olist\/pedidos\/([\w-]+)$/, async (n) => (await Olist.buscarPedido(env, n)) || { nao_encontrado: true }],

    ['GET', /^\/api\/usuarios$/, () => soGestao(u, () => usuarios(env))],
    ['POST', /^\/api\/usuarios$/, () => soGestao(u, () => salvarUsuario(env, u, null, b))],
    ['POST', /^\/api\/usuarios\/(\d+)$/, (id) => soGestao(u, () => salvarUsuario(env, u, id, b))],
    ['POST', /^\/api\/usuarios\/convite$/, () => soGestao(u, () => convidar(env, u, null, b))],
    ['POST', /^\/api\/usuarios\/(\d+)\/convite$/, (id) => soGestao(u, () => convidar(env, u, id, b))],
    ['POST', /^\/api\/senha$/, () => trocarSenha(env, u, b)],
    ['GET', /^\/api\/parametros$/, () => soGestao(u, async () => paramsPublicos(await params(env)))],
    ['POST', /^\/api\/parametros$/, () => soGestao(u, () => salvarParametros(env, u, b))],
  ];
  for (const [mt, re, fn] of rotas) {
    if (mt !== metodo) continue;
    const mm = caminho.match(re);
    if (mm) return json(await fn(...mm.slice(1)));
  }
  return json({ erro: 'Rota não encontrada.' }, 404);
}

// ---------- Endpoints unificados (acabam com as cascatas de rede no frontend) ----------
async function boot(env, u, eu) {
  const [ref, disp] = await Promise.all([referencias(env, u), Ped.disponibilidade(env)]);
  return { eu, ref, disponibilidade: disp };
}

async function gestaoResumo(env, u) {
  const [pn, abertas, lancadas, sep, xp, bx, gas, diarias, go] = await Promise.all([
    painel(env, u),
    Cot.listar(env, u, new URLSearchParams('status=aberta')),
    Cot.listar(env, u, new URLSearchParams('status=lancada')),
    Ped.filaEstoque(env, u),
    Ped.filaExpedicao(env, u),
    Est.resumo(env, u),
    Gas.resumo(env, u),
    Cil.diariasALancar(env),
    Gestor.resumo(env, u).catch(() => null),
  ]);
  const mes = String(pn.hoje).slice(0, 7);
  const doMes = lancadas.filter((x) => String(x.atualizado_em || '').slice(0, 7) === mes);
  const aprovadasClientes = abertas.filter((x) => x.aprovado_em);
  const gasSep = sep.filter((y) => y.tem_gas > 0).length;
  const gasSai = [...xp.entregar, ...xp.retirar, ...xp.em_rota].filter((y) => y.tem_gas > 0).length;
  const diariasTotal = round2(diarias.reduce((s, d) => s + d.aLancar, 0));

  const alertas = [];
  if (!gas.batendo && gas.tem_mapeado && gas.tem_saldo_lido) {
    alertas.push({ tipo: 'erro', titulo: 'Gás divergente do Olist', texto: `Diferença de ${gas.totais.diferenca_m3 > 0 ? '+' : ''}${gas.totais.diferenca_m3} m³ entre cilindros (${gas.totais.m3_base_olist} m³) e Olist (${gas.totais.m3_olist} m³).`, href: '#/gas' });
  } else if (!gas.tem_mapeado) {
    alertas.push({ tipo: 'alerta', titulo: 'Conciliação de gás não configurada', texto: 'Vincule o(s) produto(s) de gás do Olist para garantir que o volume dos cilindros bata 100%.', href: '#/gas' });
  }
  if (pn.gestao.contratos_pendentes > 0) {
    alertas.push({ tipo: 'erro', titulo: `${pn.gestao.contratos_pendentes} cilindro(s) na rua sem contrato aceito`, texto: 'Envie ou colha o aceite do termo de comodato para proteger o patrimônio.', href: '#/cilindros?f=cliente' });
  }
  if (pn.cilindros.atrasado > 0) {
    alertas.push({ tipo: 'erro', titulo: `${pn.cilindros.atrasado} cilindro(s) atrasado(s)`, texto: diariosTxt(diarias.length, diariasTotal), href: '#/diarias' });
  }
  if (aprovadasClientes.length > 0) {
    alertas.push({ tipo: 'ok', titulo: `${aprovadasClientes.length} proposta(s) aprovada(s) pelo cliente`, texto: 'Prontas para lançar o pedido no Olist.', href: '#/cotacoes' });
  }
  if (bx.falhas.length > 0) {
    alertas.push({ tipo: 'erro', titulo: `${bx.falhas.length} falha(s) na baixa de decoração no Olist`, texto: 'Reenvie as baixas pendentes.', href: '#baixas' });
  }
  return {
    painel: pn,
    cotacoes: {
      abertas_qtd: abertas.length,
      abertas_valor: round2(abertas.reduce((t, x) => t + x.total, 0)),
      aprovadas_clientes: aprovadasClientes.length,
      mes_qtd: doMes.length,
      mes_valor: round2(doMes.reduce((t, x) => t + x.total, 0)),
    },
    cilindros_pedidos: { separar: gasSep, sair: gasSai },
    baixas: bx,
    gas: {
      batendo: gas.batendo,
      tem_mapeado: gas.tem_mapeado,
      tem_saldo_lido: gas.tem_saldo_lido,
      totais: gas.totais,
    },
    diarias: { qtd: diarias.length, total: diariasTotal },
    gestor_olist: go && go.fase !== 'parado' && go.itens_gestor ? go : null,
    alertas,
  };
}
function diariosTxt(qtd, total) {
  if (!qtd) return 'Acompanhe os recolhimentos urgentes.';
  return `${qtd} comodato(s) com R$ ${total.toFixed(2).replace('.', ',')} em diárias a cobrar.`;
}

async function painelOperacional(env, u) {
  const [pn, ag, ctrRes, gas, disp, abertas, diarias] = await Promise.all([
    painel(env, u),
    agenda(env, u),
    Ctr.listar(env, u, new URLSearchParams()),
    Gas.resumo(env, u),
    Ped.disponibilidade(env),
    u.precos ? Cot.listar(env, u, new URLSearchParams('status=aberta')) : Promise.resolve([]),
    u.precos ? Cil.diariasALancar(env) : Promise.resolve([]),
  ]);
  const aprovadasClientes = abertas.filter((x) => x.aprovado_em);
  const contratosPendentes = ctrRes.contratos.filter((c) => c.situacao === 'aguardando_assinatura').slice(0, 8);
  const contratosUrgentes = ctrRes.contratos.filter((c) => c.vencido || c.vencendo).slice(0, 8);
  return {
    hoje: pn.hoje,
    painel: pn,
    agenda: ag,
    disponibilidade: disp,
    contratos: {
      contadores: ctrRes.contadores,
      pendentes_assinatura: contratosPendentes,
      urgentes: contratosUrgentes,
    },
    orcamentos: u.precos ? {
      abertos_qtd: abertas.length,
      abertos_valor: round2(abertas.reduce((s, x) => s + x.total, 0)),
      aprovados_clientes: aprovadasClientes.length,
      ultimos: abertas.slice(0, 6),
    } : null,
    gas: {
      olist_ligado: gas.olist_ligado,
      batendo: gas.batendo,
      tem_mapeado: gas.tem_mapeado,
      tem_saldo_lido: gas.tem_saldo_lido,
      totais: gas.totais,
    },
    diarias: u.precos ? { qtd: diarias.length, total: round2(diarias.reduce((s, d) => s + d.aLancar, 0)), lista: diarias.slice(0, 8) } : null,
  };
}

async function frotaResumo(env, u) {
  const [pn, sep, xp, gas, cils] = await Promise.all([
    painel(env, u),
    Ped.filaEstoque(env, u),
    Ped.filaExpedicao(env, u),
    Gas.resumo(env, u),
    Cil.listar(env, u, new URLSearchParams()),
  ]);
  const comGas = (l) => l.filter((y) => y.tem_gas > 0);
  return {
    painel: pn,
    separar: comGas(sep),
    sair: comGas([...xp.entregar, ...xp.retirar, ...xp.em_rota]),
    cilindros: cils,
    gas,
  };
}

// Agenda operacional consolidada (próximos 14 dias): eventos/decorações + saídas + devoluções de contratos (cilindros e estruturas).
async function agenda(env, u) {
  const hoje = hojeBR();
  const fim = somarDias(hoje, 14);
  const db = env.DB;
  const [peds, cots, coms, ctrs] = await db.batch([
    db.prepare(`SELECT pe.id, pe.numero, pe.status, pe.saida, pe.data_saida, pe.hora_saida, cl.nome cliente_nome,
        (SELECT count(*) FROM pedido_itens i WHERE i.pedido_id = pe.id AND i.tipo = 'gas') tem_gas,
        (SELECT count(*) FROM fichas f WHERE f.pedido_id = pe.id AND f.ativo = 1) tem_deco
      FROM pedidos pe LEFT JOIN clientes cl ON cl.id = pe.cliente_id
      WHERE pe.status IN ('separacao','montagem','pronto','em_rota') AND pe.data_saida IS NOT NULL AND pe.data_saida <= ?
      ORDER BY pe.data_saida, COALESCE(pe.hora_saida, '99')`).bind(fim),
    db.prepare(`SELECT c.id, c.nome, c.cliente_nome, c.data_evento, c.status, c.pedido_olist, c.aprovado_em, c.link,
        (SELECT count(*) FROM fichas f WHERE f.cotacao_id = c.id AND f.ativo = 1) arranjos
      FROM cotacoes c WHERE c.ativo = 1 AND c.status IN ('aberta','lancada') AND c.data_evento IS NOT NULL AND c.data_evento >= ? AND c.data_evento <= ?
      ORDER BY c.data_evento`).bind(somarDias(hoje, -1), fim),
    db.prepare(`SELECT k.id, k.entregue_em, k.dias_livres, k.prorrogacao_dias, k.termo_aceite_em, c.codigo, c.tipo, cl.nome cliente_nome, cl.telefone cliente_telefone
      FROM comodatos k JOIN cilindros c ON c.id = k.cilindro_id JOIN clientes cl ON cl.id = k.cliente_id
      WHERE k.status = 'aberto'`),
    db.prepare(`SELECT id, codigo, tipo, titulo, cliente_nome, cliente_telefone, data_devolucao, assinado_em
      FROM contratos WHERE status NOT IN ('arquivado','cancelado') AND comodato_id IS NULL AND data_devolucao <= ?
      ORDER BY data_devolucao`).bind(fim),
  ]);

  const dias = new Map();
  const add = (data, bucket, item) => {
    const key = data < hoje ? 'atrasados' : data;
    if (!dias.has(key)) dias.set(key, { data: key, pedidos: [], decoracoes: [], recolher: [], contratos: [] });
    dias.get(key)[bucket].push(item);
  };

  for (const p of peds.results) add(p.data_saida, 'pedidos', p);
  for (const c of cots.results) {
    if (!u.precos && c.status !== 'lancada') continue;
    add(c.data_evento, 'decoracoes', c);
  }
  for (const k of coms.results) {
    const s = situacaoComodato(k, hoje);
    if (s.limite <= fim) add(s.limite, 'recolher', { ...k, limite: s.limite, diasAtraso: s.diasAtraso, vencido: s.vencido });
  }
  for (const ct of ctrs.results) {
    add(ct.data_devolucao, 'contratos', { ...ct, vencido: ct.data_devolucao < hoje });
  }

  const lista = [...dias.values()].sort((a, b) => (a.data === 'atrasados' ? -1 : b.data === 'atrasados' ? 1 : a.data.localeCompare(b.data)));
  return { hoje, ate: fim, dias: lista };
}

// Busca global instantânea em 1 único db.batch.
async function buscarGlobal(env, u, q) {
  const termo = String(q.get('q') || '').trim();
  if (termo.length < 2) return { cilindros: [], contratos: [], pedidos: [], cotacoes: [], clientes: [], ideias: [] };
  const t = `%${termo}%`;
  const db = env.DB;
  const ops = [
    db.prepare(`SELECT c.codigo, c.tipo, c.local, c.gas, c.numero_gravado, cl.nome cliente_nome FROM cilindros c LEFT JOIN clientes cl ON cl.id = c.cliente_id
      WHERE c.codigo LIKE ? OR c.numero_gravado LIKE ? OR cl.nome LIKE ? ORDER BY c.codigo LIMIT 8`).bind(t, t, t),
    db.prepare(`SELECT id, codigo, tipo, titulo, cliente_nome, status, data_devolucao FROM contratos
      WHERE codigo LIKE ? OR cliente_nome LIKE ? OR titulo LIKE ? OR pedido_olist LIKE ? ORDER BY id DESC LIMIT 8`).bind(t, t, t, t),
    db.prepare(`SELECT pe.id, pe.numero, pe.status, pe.saida, pe.data_saida, cl.nome cliente_nome FROM pedidos pe LEFT JOIN clientes cl ON cl.id = pe.cliente_id
      WHERE pe.numero LIKE ? OR cl.nome LIKE ? ORDER BY pe.id DESC LIMIT 8`).bind(t, t),
    db.prepare(`SELECT id, nome, documento, telefone, tipo FROM clientes WHERE nome LIKE ? OR documento LIKE ? OR telefone LIKE ? ORDER BY nome LIMIT 8`).bind(t, t, t),
  ];
  if (u.precos) {
    ops.push(
      db.prepare(`SELECT id, nome, cliente_nome, status, data_evento, pedido_olist FROM cotacoes WHERE ativo = 1 AND (nome LIKE ? OR cliente_nome LIKE ? OR pedido_olist LIKE ?) ORDER BY id DESC LIMIT 8`).bind(t, t, t),
      db.prepare(`SELECT id, nome, tema, preco, foto FROM ideias WHERE ativo = 1 AND (nome LIKE ? OR tema LIKE ? OR descricao LIKE ?) ORDER BY nome LIMIT 8`).bind(t, t, t)
    );
  }
  const res = await db.batch(ops);
  return {
    cilindros: res[0].results,
    contratos: res[1].results,
    pedidos: res[2].results,
    clientes: res[3].results,
    cotacoes: u.precos ? res[4].results : [],
    ideias: u.precos ? res[5].results : [],
  };
}

// ---------- Painel ----------
async function painel(env, u) {
  const hoje = hojeBR();
  const db = env.DB;
  const mes = hoje.slice(0, 7);
  const lote = await db.batch([
    db.prepare(`SELECT chave, valor FROM parametros`),
    db.prepare(`SELECT codigo, m3 FROM cilindro_tipos ORDER BY ordem`),
    db.prepare(`SELECT c.id, c.codigo, c.tipo, c.local, c.gas, c.gas_m3, c.propriedade, c.validade_teste, dono.nome dono_nome
      FROM cilindros c LEFT JOIN clientes dono ON dono.id = c.dono_cliente_id WHERE c.local != 'baixado'`),
    db.prepare(`SELECT pc.cilindro_id FROM pedido_cilindros pc JOIN pedidos pe ON pe.id = pc.pedido_id
      WHERE pc.cilindro_id IS NOT NULL AND pc.entregue_em IS NULL AND pe.status IN ('separacao','montagem','pronto','em_rota')`),
    db.prepare(`SELECT k.*, c.codigo, c.tipo, cl.nome cliente_nome, cl.telefone cliente_telefone FROM comodatos k
      JOIN cilindros c ON c.id = k.cilindro_id JOIN clientes cl ON cl.id = k.cliente_id WHERE k.status = 'aberto'`),
    db.prepare(`SELECT pe.id, pe.numero, pe.olist_id, pe.status, pe.saida, pe.data_saida, pe.hora_saida, pe.vendedor_id, cl.nome cliente_nome
      FROM pedidos pe LEFT JOIN clientes cl ON cl.id = pe.cliente_id WHERE pe.status IN ('rascunho','separacao','montagem','pronto','em_rota')
      ORDER BY COALESCE(pe.data_saida,'9999'), COALESCE(pe.hora_saida,'99')`),
    db.prepare(`SELECT f.id, f.nome, f.tipo, f.producao, f.medidas, COALESCE(f.foto_ref, f.foto) foto, f.personalizar, f.pers_status, pe.status pedido_status, pe.id pedido_id, pe.numero, pe.data_saida, pe.hora_saida, cl.nome cliente_nome
      FROM fichas f JOIN pedidos pe ON pe.id = f.pedido_id LEFT JOIN clientes cl ON cl.id = pe.cliente_id
      WHERE f.ativo = 1 AND pe.status IN ('separacao','montagem') ORDER BY COALESCE(pe.data_saida,'9999'), COALESCE(pe.hora_saida,'99')`),
    db.prepare(`SELECT f.id, f.nome, f.status, f.valor_final, f.data_evento, f.criado_por, cl.nome cliente_nome FROM fichas f LEFT JOIN clientes cl ON cl.id = f.cliente_id
      WHERE f.ativo = 1 AND f.natureza = 'orcamento' AND f.pedido_id IS NULL AND f.status NOT IN ('lancado','cancelado') ORDER BY f.id DESC LIMIT 50`),
    db.prepare(`SELECT c.tipo, count(*) n FROM movimentos m JOIN cilindros c ON c.id = m.cilindro_id
      WHERE m.tipo IN ('entrega','troca_saida','casco_devolvido') AND substr(m.em,1,7) = ? GROUP BY c.tipo`).bind(mes),
    db.prepare(`SELECT count(*) n, COALESCE(sum(f.valor_final),0) v FROM fichas f JOIN pedidos pe ON pe.id = f.pedido_id
      WHERE f.ativo = 1 AND pe.status = 'entregue' AND substr(pe.entregue_em,1,7) = ?`).bind(mes),
    db.prepare(`SELECT count(*) n FROM pedidos WHERE status = 'entregue' AND substr(entregue_em,1,7) = ?`).bind(mes),
    db.prepare(`SELECT i.cilindro_tipo tipo, sum(i.quantidade) qtd, sum(i.quantidade * i.valor_unitario) vendido, sum(i.quantidade * i.preco_tabela) tabela
      FROM pedido_itens i JOIN pedidos pe ON pe.id = i.pedido_id
      WHERE i.tipo = 'gas' AND i.preco_tabela > 0 AND pe.status != 'cancelado' AND substr(COALESCE(pe.data_pedido, pe.criado_em),1,7) = ? GROUP BY i.cilindro_tipo`).bind(mes),
    db.prepare(`SELECT valor FROM parametros WHERE chave = 'olist_ultima_sync'`),
  ]);
  const R = lote.map((x) => x.results);
  const p = Object.fromEntries(R[0].map((x) => [x.chave, x.valor]));
  const aviso = num(p.aviso_teste_dias);
  const tipos = R[1];
  const m3Mapa = new Map(tipos.map((t) => [t.codigo, num(t.m3)]));
  const cil = R[2];
  const reservados = new Set(R[3].map((x) => x.cilindro_id));

  const abertos = R[4].map((k) => {
    const s = situacaoComodato(k, hoje);
    return { id: k.id, codigo: k.codigo, tipo: k.tipo, cliente_id: k.cliente_id, cliente_nome: k.cliente_nome, cliente_telefone: k.cliente_telefone, pedido_olist: k.pedido_olist, entregue_em: k.entregue_em, termo_aceite_em: k.termo_aceite_em, termo_token: k.termo_token, limite: s.limite, diasAtraso: s.diasAtraso, diasParaVencer: s.diasParaVencer, vencido: s.vencido };
  });
  const atrasadoIds = new Set(abertos.filter((k) => k.vencido).map((k) => k.codigo));

  const situacao = (c) => {
    if (c.local === 'conferir') return 'conferir';
    if (c.local === 'manutencao') return 'manutencao';
    if (c.local === 'cliente') return atrasadoIds.has(c.codigo) ? 'atrasado' : 'cliente';
    if (reservados.has(c.id)) return 'reservado';
    if (situacaoTeste(c.validade_teste, hoje) === 'vencido') return 'teste_vencido';
    return c.gas === 'cheio' ? 'cheio' : c.gas === 'parcial' ? 'parcial' : 'vazio';
  };
  const colunas = ['cheio', 'parcial', 'vazio', 'reservado', 'cliente', 'atrasado', 'manutencao', 'teste_vencido', 'conferir'];
  const play = cil.filter((c) => c.propriedade === 'play');
  const linhas = tipos.map((t) => {
    const l = { tipo: t.codigo, total: 0, m3_loja: 0 };
    for (const k of colunas) l[k] = 0;
    for (const c of play.filter((x) => x.tipo === t.codigo)) {
      l[situacao(c)] += 1;
      l.total += 1;
      if (c.local === 'loja') l.m3_loja = round2(l.m3_loja + volumeCilindro(c, t.m3));
    }
    return l;
  });
  const total = { tipo: 'Total', total: play.length, m3_loja: round2(linhas.reduce((s, l) => s + l.m3_loja, 0)) };
  for (const k of colunas) total[k] = linhas.reduce((s, l) => s + l[k], 0);

  const contagem = {
    total: play.length, cheio: total.cheio, parcial: total.parcial, vazio: total.vazio, reservado: total.reservado, com_cliente: total.cliente + total.atrasado,
    atrasado: total.atrasado, a_conferir: total.conferir, manutencao: total.manutencao, teste_vencido: total.teste_vencido,
    teste_a_vencer: play.filter((c) => c.local !== 'conferir' && situacaoTeste(c.validade_teste, hoje, aviso) === 'a_vencer').length,
    m3_loja: total.m3_loja,
  };

  const ped = R[5];
  const etapa = (s) => ped.filter((x) => x.status === s);
  const atrasados = ped.filter((x) => x.status !== 'rascunho' && x.data_saida && x.data_saida < hoje);
  const doDia = ped.filter((x) => x.data_saida === hoje && x.status !== 'rascunho');
  const recolher = abertos.filter((k) => k.vencido || k.diasParaVencer <= 1).sort((a, b) => b.diasAtraso - a.diasAtraso || a.diasParaVencer - b.diasParaVencer);

  const out = { hoje, funcao: u.funcao, cilindros: contagem, recolher, etapas: { separacao: etapa('separacao').length, montagem: etapa('montagem').length, pronto: etapa('pronto').length, em_rota: etapa('em_rota').length } };

  if (u.funcao === 'estoque' || u.gestao) {
    const paraEncher = play.filter((c) => c.local === 'loja' && c.gas !== 'cheio' && situacaoTeste(c.validade_teste, hoje) !== 'vencido');
    out.separar = etapa('separacao');
    out.encher = { total: paraEncher.length, por_tipo: tipos.map((t) => ({ tipo: t.codigo, n: paraEncher.filter((c) => c.tipo === t.codigo).length })).filter((x) => x.n) };
    out.cheios_por_tipo = linhas.map((l) => ({ tipo: l.tipo, n: l.cheio })).filter((x) => x.n);
    out.cascos = cil.filter((c) => c.propriedade !== 'play' && c.local === 'loja').map((c) => ({ codigo: c.codigo, tipo: c.tipo, gas: c.gas, dono_nome: c.dono_nome }));
  }
  if (u.funcao === 'montagem' || u.gestao) out.montagem = R[6];
  if (u.funcao === 'personalizacao' || u.gestao) out.personalizar = R[6].filter((f) => f.pers_status);
  if (['entrega', 'estoque', 'vendas'].includes(u.funcao) || u.gestao) {
    out.expedicao = { retirar: etapa('pronto').filter((x) => x.saida === 'retirada'), entregar: etapa('pronto').filter((x) => x.saida === 'entrega'), em_rota: etapa('em_rota') };
  }
  if (u.precos) {
    out.orcamentos = u.gestao ? R[7] : R[7].filter((x) => x.criado_por === u.id);
    out.andamento = ped.filter((x) => x.status !== 'rascunho');
    out.antigos = etapa('rascunho');
    out.ultima_sync = R[12][0]?.valor || null;
  }
  if (u.gestao) {
    const saidas = R[8];
    const deco = R[9][0];
    const entregues = R[10][0].n;
    out.gestao = {
      matriz: { colunas, linhas: [...linhas.filter((l) => l.total), total] },
      pedidos: { rascunho: etapa('rascunho').length, separacao: etapa('separacao').length, montagem: etapa('montagem').length, pronto: etapa('pronto').length, em_rota: etapa('em_rota').length, hoje: doDia.length, atrasados, sem_olist: ped.filter((x) => !x.olist_id).length },
      mes: { pedidos_entregues: entregues || 0, cilindros_saidos: saidas.reduce((s, x) => s + x.n, 0), m3: Math.round(saidas.reduce((s, x) => s + x.n * (m3Mapa.get(x.tipo) || 0), 0) * 10) / 10, decoracoes: deco.n, decoracoes_valor: Math.round(deco.v * 100) / 100 },
      desconto_gas: R[11].map((x) => ({ tipo: x.tipo, qtd: x.qtd, preco_medio: x.qtd ? Math.round(x.vendido / x.qtd * 100) / 100 : 0, tabela_media: x.qtd ? Math.round(x.tabela / x.qtd * 100) / 100 : 0,
        desconto_pct: x.tabela ? Math.round((1 - x.vendido / x.tabela) * 1000) / 10 : 0, perdido: Math.round((x.tabela - x.vendido) * 100) / 100 })),
      ultima_sync: R[12][0]?.valor || null,
      contratos_pendentes: abertos.filter((k) => !k.termo_aceite_em).length,
    };
  }
  return out;
}

async function referencias(env) {
  const [tiposRes, p] = await Promise.all([
    env.DB.prepare(`SELECT * FROM cilindro_tipos ORDER BY ordem`).all(),
    params(env),
  ]);
  const t = tiposRes.results.map(({ preco_final, preco_especial, ...r }) => r);
  return { tipos: t, olist: !!p.olist_token || !!env.OLIST_TOKEN, dias_livres: num(p.dias_livres), aviso_teste_dias: num(p.aviso_teste_dias), desconto_livre_pct: num(p.desconto_livre_pct || 10), desconto_gas_pct: num(p.desconto_gas_pct || 5), prefixo: p.prefixo_cilindro };
}

async function clientes(env, q) {
  const t = `%${q.get('q') || ''}%`;
  const r = await env.DB.prepare(`SELECT c.*, (SELECT count(*) FROM cilindros x WHERE x.cliente_id = c.id) cilindros_com_ele
    FROM clientes c WHERE c.nome LIKE ? OR c.documento LIKE ? OR c.telefone LIKE ? ORDER BY c.nome LIMIT 50`).bind(t, t, t).all();
  return r.results;
}

async function salvarCliente(env, u, id, b) {
  const nome = String(b.nome || '').trim();
  if (nome.length < 2) throw new Erro(400, 'Escreva o nome do cliente.');
  const tipo = ['decoradora', 'consumidor', 'revenda', 'empresa'].includes(b.tipo) ? b.tipo : 'consumidor';
  const tel = String(b.telefone || '').replace(/\D/g, '') || null;
  const doc = String(b.documento || '').replace(/[^\d]/g, '') || null;
  if (id) {
    const atual = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(id).first();
    if (!atual) throw new Erro(404, 'Cliente não encontrado.');
    const derivada = ['decoradora', 'revenda'].includes(tipo) ? 'especial' : 'final';
    const tabela = u.gestao && ['final', 'especial'].includes(b.tabela) ? b.tabela : (tipo !== atual.tipo ? derivada : atual.tabela);
    if (tipo !== atual.tipo) await registrar(env, u.id, 'cliente_tipo', `cliente ${id}`, `${atual.tipo} → ${tipo} (tabela ${tabela})`);
    await env.DB.prepare(`UPDATE clientes SET nome=?, documento=?, telefone=?, tipo=?, tabela=?, olist_id=COALESCE(?, olist_id) WHERE id=?`).bind(nome, doc ?? atual.documento, tel ?? atual.telefone, tipo, tabela, b.olist_id || null, id).run();
    await registrar(env, u.id, 'cliente_alterado', `cliente ${id}`, nome);
    return { id: Number(id) };
  }
  if (doc) {
    const ja = await env.DB.prepare(`SELECT id FROM clientes WHERE documento = ?`).bind(doc).first('id');
    if (ja) return { id: ja, ja_existia: true };
  }
  const tabela = u.gestao && ['final', 'especial'].includes(b.tabela) ? b.tabela : (['decoradora', 'revenda'].includes(tipo) ? 'especial' : 'final');
  const r = await env.DB.prepare(`INSERT INTO clientes (nome, documento, telefone, tipo, tabela, olist_id) VALUES (?,?,?,?,?,?)`).bind(nome, doc, tel, tipo, tabela, b.olist_id || null).run();
  return { id: r.meta.last_row_id };
}

async function usuarios(env) {
  return (await env.DB.prepare(`SELECT id, nome, CASE WHEN email LIKE '%@convite.pendente' THEN '' ELSE email END email, perfil, funcao, ativo, criado_em,
    CASE WHEN convite IS NOT NULL AND convite_expira > datetime('now') THEN convite END convite FROM usuarios ORDER BY ativo DESC, nome`).all()).results;
}

async function salvarUsuario(env, u, id, b) {
  const nome = String(b.nome || '').trim();
  const email = String(b.email || '').trim().toLowerCase();
  if (!nome || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Erro(400, 'Preencha nome e e-mail válido.');
  if (!FUNCOES[b.funcao]) throw new Erro(400, 'Escolha a função.');
  b.perfil = FUNCOES[b.funcao].perfil;
  if (id && Number(id) === u.id && (b.perfil !== 'gestao' || b.ativo === false)) throw new Erro(400, 'Você não pode tirar o próprio acesso de gestão.');
  if (!id && String(b.senha || '').length < 6) throw new Erro(400, 'A senha inicial precisa de 6 caracteres ou mais.');
  try {
    if (id) {
      await env.DB.prepare(`UPDATE usuarios SET nome=?, email=?, perfil=?, funcao=?, ativo=? WHERE id=?`).bind(nome, email, b.perfil, b.funcao, b.ativo === false ? 0 : 1, id).run();
      if (b.senha) {
        if (String(b.senha).length < 6) throw new Erro(400, 'A senha precisa de 6 caracteres ou mais.');
        const h = await hashSenha(String(b.senha));
        await env.DB.prepare(`UPDATE usuarios SET senha_hash=?, sal=? WHERE id=?`).bind(h.hash, h.sal, id).run();
        await env.DB.prepare(`DELETE FROM sessoes WHERE usuario_id = ?`).bind(id).run();
      }
      if (b.ativo === false) await env.DB.prepare(`DELETE FROM sessoes WHERE usuario_id = ?`).bind(id).run();
      await registrar(env, u.id, 'usuario_alterado', email, b.perfil);
      return { id: Number(id) };
    }
    const h = await hashSenha(String(b.senha));
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao) VALUES (?,?,?,?,?,?)`).bind(nome, email, h.hash, h.sal, b.perfil, b.funcao).run();
    await registrar(env, u.id, 'usuario_criado', email, b.perfil);
    return { id: r.meta.last_row_id };
  } catch (e) {
    if (/UNIQUE/.test(String(e.message))) throw new Erro(400, 'Já existe alguém com esse e-mail.');
    throw e;
  }
}

async function trocarSenha(env, u, b) {
  const atual = await env.DB.prepare(`SELECT senha_hash, sal FROM usuarios WHERE id = ?`).bind(u.id).first();
  if ((await hashSenha(String(b.atual || ''), atual.sal)).hash !== atual.senha_hash) throw new Erro(400, 'Senha atual incorreta.');
  if (String(b.nova || '').length < 6) throw new Erro(400, 'A nova senha precisa de 6 caracteres ou mais.');
  const h = await hashSenha(String(b.nova));
  await env.DB.prepare(`UPDATE usuarios SET senha_hash=?, sal=? WHERE id=?`).bind(h.hash, h.sal, u.id).run();
  await env.DB.prepare(`DELETE FROM sessoes WHERE usuario_id = ? AND token <> ?`).bind(u.id, u.token).run();
  return { ok: true };
}

const NUMERICOS = ['desconto_livre_pct', 'dias_livres', 'diaria', 'dias_locacao', 'diaria_locacao', 'aviso_teste_dias', 'perda_pct', 'valor_hora', 'bloco_minutos', 'margem_pct', 'arredondar_para'];
const TEXTOS_LIVRES = ['modelo_contrato_pegue_monte', 'modelo_contrato_cubo_acrilico', 'modelo_contrato_tubo_biruta', 'modelo_contrato_caixa_revelacao', 'modelo_contrato_equipamento', 'modelo_contrato_estrutura', 'modelo_contrato_decoracao', 'empresa_whatsapp', 'contrato_webhook_url', 'contrato_webhook_token'];
async function salvarParametros(env, u, b) {
  const ops = [];
  for (const [k, v] of Object.entries(b)) {
    if (NUMERICOS.includes(k)) {
      const n = num(v);
      if (!(n >= 0)) throw new Erro(400, `Valor inválido em ${k}.`);
      if (['bloco_minutos', 'arredondar_para'].includes(k) && n <= 0) throw new Erro(400, `${k} precisa ser maior que zero.`);
      ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, String(n)));
    } else if (k === 'olist_situacoes') {
      const s = String(v).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).join(',');
      if (!s) throw new Erro(400, 'Diga ao menos uma situação do Olist.');
      ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, s));
    } else if (k === 'termo_texto' || k === 'prefixo_cilindro') {
      const s = String(v).trim();
      if (!s) throw new Erro(400, `${k} não pode ficar vazio.`);
      ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, k === 'prefixo_cilindro' ? s.toUpperCase().replace(/[^A-Z0-9]/g, '') : s));
    } else if (TEXTOS_LIVRES.includes(k)) {
      ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, String(v ?? '').trim()));
    } else if (k === 'contrato_envio_auto' && ['sim', 'nao'].includes(v)) {
      ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, v));
    } else if (k === 'gas_sync_modo' && ['manual', 'auto'].includes(v)) {
      ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, v));
    } else if (k === 'gas_contar_reservado' && ['sim', 'nao'].includes(v)) {
      ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, v));
    }
  }
  if (ops.length) {
    await env.DB.batch(ops);
    limparCacheParams();
  }
  await registrar(env, u.id, 'parametros', null, JSON.stringify(b).slice(0, 2000));
  return paramsPublicos(await params(env, { forcar: true }));
}

function soPrecos(u, fn) { if (!u.precos) throw new Erro(403, 'Sem acesso.'); return fn(); }
function textoBusca(q) { const t = String(q.get('q') || '').trim(); if (t.length < 3) throw new Erro(400, 'Digite pelo menos 3 letras.'); return t; }

async function salvarTokenOlist(env, u, b) {
  if (b.remover) {
    await env.DB.prepare(`DELETE FROM parametros WHERE chave = 'olist_token'`).run();
    limparCacheParams();
    await registrar(env, u.id, 'olist_desligado', null, null);
    return { ligado: false };
  }
  const tk = String(b.token || '').trim();
  if (tk.length < 20) throw new Erro(400, 'Cole o token completo gerado no Olist.');
  await Olist.testar(env, tk);
  await env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('olist_token', ?)`).bind(tk).run();
  limparCacheParams();
  await registrar(env, u.id, 'olist_ligado', null, null);
  return { ligado: true };
}

async function clienteDoOlist(env, u, olistId) {
  const c = await Olist.obterContato(env, olistId);
  const tipo = c.tipo_pessoa === 'J' ? 'empresa' : 'consumidor';
  const ja = await env.DB.prepare(`SELECT id FROM clientes WHERE olist_id = ? OR (documento IS NOT NULL AND documento = ?)`).bind(c.olist_id, c.documento).first('id');
  if (ja) {
    await env.DB.prepare(`UPDATE clientes SET nome=?, documento=COALESCE(?, documento), telefone=COALESCE(?, telefone), olist_id=? WHERE id=?`).bind(c.nome, c.documento, c.telefone, c.olist_id, ja).run();
    return { id: ja, nome: c.nome };
  }
  const r = await env.DB.prepare(`INSERT INTO clientes (nome, documento, telefone, tipo, tabela, olist_id) VALUES (?,?,?,?,?,?)`).bind(c.nome, c.documento, c.telefone, tipo, ['decoradora', 'revenda'].includes(tipo) ? 'especial' : 'final', c.olist_id).run();
  await registrar(env, u.id, 'cliente_do_olist', c.olist_id, c.nome);
  return { id: r.meta.last_row_id, nome: c.nome };
}

const ESTOQUE = ['admin', 'gestao', 'estoque'];
const CUSTODIA = ['admin', 'gestao', 'estoque', 'entrega', 'motorista'];
const CLIENTES = ['admin', 'gestao', 'comercial', 'vendas', 'estoque', 'entrega', 'motorista'];
function so(u, funcoes, fn) { if (u.gestao || funcoes.includes(u.funcao)) return fn(); throw new Erro(403, 'Esta tarefa é de outra função.'); }
function soGestao(u, fn) { if (!u.gestao) throw new Erro(403, 'Só a gestão tem acesso.'); return fn(); }

async function convidar(env, u, id, b) {
  const token = tokenAleatorio(16);
  if (id) {
    const r = await env.DB.prepare(`UPDATE usuarios SET convite = ?, convite_expira = datetime('now', '+14 days') WHERE id = ?`).bind(token, id).run();
    if (r.meta.changes !== 1) throw new Erro(404, 'Pessoa não encontrada.');
    await registrar(env, u.id, 'convite_reenviado', `usuario ${id}`, null);
    return { id: Number(id), convite: token };
  }
  const nome = String(b.nome || '').trim();
  if (!nome) throw new Erro(400, 'Diga o nome da pessoa.');
  if (!FUNCOES[b.funcao]) throw new Erro(400, 'Escolha a função.');
  const h = await hashSenha(tokenAleatorio(24));
  const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, convite, convite_expira) VALUES (?,?,?,?,?,?,?, datetime('now', '+14 days'))`)
    .bind(nome, `${token}@convite.pendente`, h.hash, h.sal, FUNCOES[b.funcao].perfil, b.funcao, token).run();
  await registrar(env, u.id, 'convite_criado', nome, b.funcao);
  return { id: r.meta.last_row_id, convite: token };
}

async function paginaConvite(env, req, token) {
  const c = await env.DB.prepare(`SELECT id, nome, funcao FROM usuarios WHERE convite = ? AND convite_expira > datetime('now') AND ativo = 1`).bind(token).first();
  if (req.method === 'POST') {
    exigirCabecalho(req);
    if (!c) throw new Erro(410, 'Este convite não vale mais. Peça um novo para a gestão.');
    const b = await corpo(req);
    const email = String(b.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Erro(400, 'Digite um e-mail válido.');
    if (String(b.senha || '').length < 6) throw new Erro(400, 'A senha precisa de 6 caracteres ou mais.');
    if (b.senha !== b.senha2) throw new Erro(400, 'As duas senhas não são iguais.');
    const ja = await env.DB.prepare(`SELECT id FROM usuarios WHERE email = ? AND id != ?`).bind(email, c.id).first();
    if (ja) throw new Erro(409, 'Este e-mail já tem acesso. Use outro ou entre com ele.');
    const h = await hashSenha(String(b.senha));
    await env.DB.prepare(`UPDATE usuarios SET email = ?, senha_hash = ?, sal = ?, convite = NULL, convite_expira = NULL WHERE id = ?`).bind(email, h.hash, h.sal, c.id).run();
    await registrar(env, c.id, 'convite_aceito', email, null);
    const r = await entrar(env, email, b.senha, req.headers.get('CF-Connecting-IP') || '');
    return json({ ok: true }, 200, { 'Set-Cookie': cookieSessao(r.token, req) });
  }
  const corpoHtml = c ? `<p>Olá, <b>${esc(c.nome)}</b>! Crie seu acesso ao sistema da Play Balão (${esc((FUNCOES[c.funcao] || {}).nome || '')}).</p>
    <form id="f"><label>Seu e-mail<input name="email" type="email" required autocomplete="email"></label>
    <label>Crie uma senha<input name="senha" type="password" required minlength="6" autocomplete="new-password"></label>
    <label>Repita a senha<input name="senha2" type="password" required minlength="6" autocomplete="new-password"></label>
    <button>Criar meu acesso</button><p id="msg"></p></form>
    <script>document.getElementById('f').onsubmit=async(e)=>{e.preventDefault();const f=e.target;const b=Object.fromEntries(new FormData(f));
    const r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json','X-PB':'1'},body:JSON.stringify(b)});const j=await r.json();
    if(r.ok){location.href='/'}else{document.getElementById('msg').textContent=j.erro||'Não foi possível criar.'}};</script>`
    : '<p>Este convite não vale mais. Peça um novo para a gestão.</p>';
  return new Response(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Acesso — Play Balão</title><link rel="icon" href="/logo.png">
  <style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f2f5f8;color:#14212b}main{max-width:420px;margin:0 auto;padding:24px}img{height:90px;display:block;margin:0 auto 10px}
  label{display:block;margin:12px 0;font-weight:600}input{display:block;width:100%;box-sizing:border-box;margin-top:6px;padding:12px;font-size:16px;border:1px solid #cbd5df;border-radius:12px}
  button{width:100%;padding:14px;font-size:16px;font-weight:700;border:0;border-radius:12px;background:#0E4C64;color:#fff;cursor:pointer}#msg{color:#b42318}</style></head>
  <body><main><img src="/logo.png" alt="Play Balão">${corpoHtml}</main></body></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...seguranca() } });
}

async function paginaTermo(env, token) {
  const d = (await Cil.termoDados(env, token)) || (await Ped.termoDados(env, token));
  if (!d) return new Response('Termo não encontrado.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  const { k, texto } = d;
  const aceito = k.termo_aceite_em
    ? `<div class="ok"><b>Contrato aceito</b> por ${esc(k.termo_aceite_nome)}${k.termo_aceite_doc ? ` (${esc(k.termo_aceite_doc)})` : ''} em ${esc(k.termo_aceite_em)} (UTC), IP ${esc(k.termo_aceite_ip || '')}.</div>
       <button class="sec" onclick="print()">Salvar em PDF / imprimir</button>`
    : `<form id="f"><h2>Aceite eletrônico</h2><label>Nome completo<input name="nome" required minlength="3" autocomplete="name"></label>
       <label>CPF ou CNPJ<input name="documento" inputmode="numeric"></label>
       <label class="chk"><input type="checkbox" name="aceito" required> Li e concordo com os termos deste contrato de comodato.</label>
       <button>Aceitar contrato</button><p id="msg"></p></form>
       <script>
       document.getElementById('f').onsubmit=async(e)=>{e.preventDefault();const f=e.target,bt=f.querySelector('button');bt.disabled=true;
       const b={nome:f.nome.value,documento:f.documento.value,aceito:f.aceito.checked};
       const r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json','X-PB':'1'},body:JSON.stringify(b)});
       const j=await r.json();if(r.ok){location.reload()}else{bt.disabled=false;document.getElementById('msg').textContent=j.erro||'Não foi possível registrar.'}};
       </script>`;
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Contrato de comodato — Play Balão — ${esc(k.codigo)}</title><link rel="icon" href="/logo.png"><style>
  *{box-sizing:border-box}body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f2f5f8;color:#14212b}
  main{max-width:680px;margin:0 auto;padding:20px}header{display:flex;gap:14px;align-items:center;margin-bottom:14px;background:#0E4C64;color:#fff;padding:16px;border-radius:16px}header img{height:60px;background:#fff;border-radius:10px;padding:4px}
  h1{font-size:19px;margin:0}h2{font-size:17px;color:#0E4C64}.sub{opacity:.88;font-size:13px;margin-top:2px}
  .resumo{display:grid;grid-template-columns:1fr 1fr;gap:10px;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:14px;margin-bottom:12px;font-size:15px}
  .resumo b{display:block;font-size:12px;color:#64748b;font-weight:600}
  pre{white-space:pre-wrap;font-family:inherit;font-size:15px;line-height:1.58;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:16px}
  form{background:#fff;border:2px solid #F58220;border-radius:16px;padding:16px;margin-top:14px}
  label{display:block;margin:12px 0;font-weight:600;font-size:14px}input:not([type=checkbox]){display:block;width:100%;margin-top:6px;padding:12px;font-size:16px;border:1px solid #cbd5e1;border-radius:10px}
  .chk{display:flex;gap:10px;align-items:center;font-weight:500}.chk input{width:22px;height:22px;accent-color:#0E4C64}
  button{width:100%;padding:14px;font-size:16px;font-weight:700;border:0;border-radius:12px;background:#0E4C64;color:#fff;cursor:pointer}
  button.sec{background:#fff;color:#0E4C64;border:1px solid #0E4C64;margin-top:12px}
  .ok{background:#e6f6ee;border:1px solid #9ad7b3;padding:14px;border-radius:12px;color:#067647;margin-top:12px}#msg{color:#b42318}
  @media print{body{background:#fff}header{background:#fff;color:#000;border:1px solid #ccc}button,form{display:none}pre,.resumo{border:0;padding:0}}</style></head>
  <body><main><header><img src="/logo.png" alt="Play Balão"><div><h1>Contrato de comodato de cilindro</h1><div class="sub">Fly Balão Gás Hélio Ltda. — Play Balão</div></div></header>
  <div class="resumo"><div><b>Cliente</b>${esc(k.cliente_nome)}</div><div><b>Cilindro</b>${esc(k.codigo)} · ${esc(k.tipo_nome)}</div>
  <div><b>Entregue em</b>${esc(String(k.entregue_em).split('-').reverse().join('/'))}</div><div><b>Pedido Olist</b>${esc(k.pedido_olist || '—')}</div></div>
  <pre>${esc(texto)}</pre>${aceito}</main></body></html>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...seguranca() } });
}

function exigirCabecalho(req) {
  if (req.headers.get('X-PB') !== '1') throw new Erro(403, 'Requisição recusada.');
}
async function corpo(req) {
  try { return await req.json(); } catch { throw new Erro(400, 'Dados inválidos.'); }
}
function seguranca() {
  return { 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
