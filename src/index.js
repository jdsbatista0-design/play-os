// Play Balão · Cilindros e Gás
// Sistema de um setor só: quem recebe o gás, enche os cilindros, separa, faz o termo, entrega,
// cobra/renova o prazo e recebe de volta medindo o gás que sobrou. Sem Olist, sem decoração, sem agendador.
import pagina from './pagina.html';
import qrcodeJs from './qrcode.txt';
import logoPng from './logo.png';
import { Erro, json, html } from './util.js';
import { garantirEsquema } from './banco.js';
import * as Ac from './acesso.js';
import * as Cil from './cilindros.js';
import * as Cli from './clientes.js';
import * as Sai from './saidas.js';
import * as Gas from './gas.js';
import * as Pai from './painel.js';
import * as Aju from './ajustes.js';
import * as Pub from './publico.js';

const MANIFEST = JSON.stringify({
  name: 'Play Balão · Cilindros e Gás',
  short_name: 'Cilindros',
  start_url: '/',
  display: 'standalone',
  background_color: '#f2f5f8',
  theme_color: '#0E4C64',
  icons: [{ src: '/logo.png', sizes: '299x360', type: 'image/png', purpose: 'any' }],
});
// O sistema antigo registrava um service worker; este o remove do celular de quem já tinha aberto.
const SW_LIMPA = `self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil((async()=>{for(const k of await caches.keys())await caches.delete(k);await self.registration.unregister();for(const c of await self.clients.matchAll())c.navigate(c.url);})()));`;

export default {
  async fetch(req, env) {
    try {
      const est = estatico(req);
      if (est) return est;
      await garantirEsquema(env);
      await Ac.garantirAdmin(env);
      return await rotear(req, env);
    } catch (e) {
      const status = e instanceof Erro ? e.status : 500;
      if (status === 500) console.error(e?.stack || e);
      return json({ erro: status === 500 ? 'Erro interno. Tente de novo; se repetir, avise a gestão.' : e.message, ...(e?.extra || {}) }, status);
    }
  },
};

function estatico(req) {
  if (req.method !== 'GET') return null;
  const c = new URL(req.url).pathname;
  if (c === '/' || c === '/index.html') return html(pagina);
  if (c === '/qrcode.js') return new Response(qrcodeJs, { headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=604800' } });
  if (c === '/logo.png') return new Response(logoPng, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=604800' } });
  if (c === '/manifest.webmanifest') return new Response(MANIFEST, { headers: { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=86400' } });
  if (c === '/sw.js') return new Response(SW_LIMPA, { headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' } });
  if (c === '/favicon.ico') return new Response(logoPng, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=604800' } });
  return null;
}

function exigirCabecalho(req) {
  if (req.headers.get('X-PB') !== '1') throw new Erro(403, 'Requisição recusada.');
}
async function corpo(req) {
  try { return await req.json(); } catch { throw new Erro(400, 'Dados inválidos.'); }
}

async function rotear(req, env) {
  const url = new URL(req.url);
  const caminho = url.pathname;
  const metodo = req.method;
  const ip = req.headers.get('CF-Connecting-IP') || '';
  const origin = url.origin;

  // etiqueta QR → ficha do cilindro
  let m = caminho.match(/^\/c\/([A-Za-z0-9._-]+)$/);
  if (m) return Response.redirect(`${origin}/#/cil/${encodeURIComponent(m[1].toUpperCase())}`, 302);

  // termo de responsabilidade (público, pelo link)
  m = caminho.match(/^\/t\/([a-f0-9]{32})$/);
  if (m && metodo === 'GET') return Pub.paginaTermo(env, m[1]);
  if (m && metodo === 'POST') { exigirCabecalho(req); return json(await Sai.aceitarTermo(env, m[1], await corpo(req), ip)); }

  // convite de acesso
  m = caminho.match(/^\/convite\/([a-f0-9]{32})$/);
  if (m && metodo === 'GET') return Pub.paginaConvite(env, m[1]);
  if (m && metodo === 'POST') {
    exigirCabecalho(req);
    const r = await Ac.aceitarConvite(env, m[1], await corpo(req), ip);
    return json({ ok: true }, 200, { 'Set-Cookie': Ac.cookieSessao(r.token, req) });
  }

  if (!caminho.startsWith('/api/')) return new Response('Não encontrado', { status: 404 });
  if (metodo !== 'GET') exigirCabecalho(req);

  if (caminho === '/api/entrar' && metodo === 'POST') {
    const b = await corpo(req);
    const r = await Ac.entrar(env, b.email, b.senha, ip);
    return json({ ok: true }, 200, { 'Set-Cookie': Ac.cookieSessao(r.token, req) });
  }
  if (caminho === '/api/sair' && metodo === 'POST') {
    await Ac.sair(env, req);
    return json({ ok: true }, 200, { 'Set-Cookie': Ac.cookieApagar() });
  }

  const u = await Ac.usuarioDaRequisicao(env, req);
  if (!u) return json({ erro: 'Entre de novo.', sem_sessao: true }, 401);
  const q = url.searchParams;
  const b = metodo === 'POST' ? await corpo(req) : {};
  // clique duplo: a mesma chave de formulário já foi gravada → não faz de novo
  if (metodo === 'POST' && typeof b.chave === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(b.chave)) {
    const ja = await env.DB.prepare('SELECT 1 x FROM chaves WHERE chave = ?').bind(b.chave).first('x');
    if (ja) return json({ erro: 'Isso já foi registrado (clique duplo). Nada foi gravado de novo.', duplicado: true }, 409);
  }

  const rotas = [
    ['GET', /^\/api\/eu$/, () => eu(env, u)],
    ['GET', /^\/api\/hoje$/, () => Pai.hoje(env, u)],
    ['GET', /^\/api\/indicadores$/, () => Pai.indicadores(env, u, q)],

    ['GET', /^\/api\/cilindros$/, () => Cil.listar(env, u, q)],
    ['POST', /^\/api\/cilindros$/, () => Cil.cadastrar(env, u, b)],
    ['GET', /^\/api\/cilindros\/([^/]+)$/, (c) => Cil.ficha(env, u, decodeURIComponent(c))],
    ['POST', /^\/api\/cilindros\/([^/]+)\/editar$/, (c) => Cil.editar(env, u, decodeURIComponent(c), b)],
    ['POST', /^\/api\/cilindros\/([^/]+)\/conferir$/, (c) => Cil.conferir(env, u, decodeURIComponent(c), b)],
    ['POST', /^\/api\/cilindros\/([^/]+)\/medir$/, (c) => Cil.medirCilindro(env, u, decodeURIComponent(c), b)],
    ['POST', /^\/api\/cilindros\/([^/]+)\/manutencao$/, (c) => Cil.manutencao(env, u, decodeURIComponent(c), b)],
    ['POST', /^\/api\/cilindros\/([^/]+)\/casco$/, (c) => Cil.casco(env, u, decodeURIComponent(c), b)],
    ['POST', /^\/api\/cilindros\/([^/]+)\/baixa$/, (c) => Cil.baixar(env, u, decodeURIComponent(c), b)],
    ['POST', /^\/api\/cilindros\/([^/]+)\/reativar$/, (c) => Cil.reativar(env, u, decodeURIComponent(c), b)],

    ['GET', /^\/api\/gas$/, () => Gas.resumo(env, u)],
    ['POST', /^\/api\/gas\/recebimento$/, () => Gas.recebimento(env, u, b)],
    ['POST', /^\/api\/gas\/envase$/, () => Gas.envase(env, u, b)],
    ['POST', /^\/api\/gas\/remessa$/, () => Gas.remessa(env, u, b)],

    ['GET', /^\/api\/clientes$/, () => Cli.listar(env, u, q)],
    ['POST', /^\/api\/clientes$/, () => Cli.salvar(env, u, null, b)],
    ['GET', /^\/api\/clientes\/(\d+)$/, (id) => Cli.detalhe(env, u, Number(id))],
    ['POST', /^\/api\/clientes\/(\d+)$/, (id) => Cli.salvar(env, u, Number(id), b)],
    ['POST', /^\/api\/clientes\/(\d+)\/bloqueio$/, (id) => Cli.bloquear(env, u, Number(id), b)],

    ['GET', /^\/api\/saidas$/, () => Sai.listar(env, u, q)],
    ['POST', /^\/api\/saidas$/, () => Sai.criar(env, u, b)],
    ['POST', /^\/api\/saidas\/anterior$/, () => Sai.registrarAnterior(env, u, b)],
    ['GET', /^\/api\/saidas\/(\d+)$/, (id) => Sai.detalhe(env, u, Number(id), origin)],
    ['POST', /^\/api\/saidas\/(\d+)\/editar$/, (id) => Sai.editar(env, u, Number(id), b)],
    ['POST', /^\/api\/saidas\/(\d+)\/separar$/, (id) => Sai.separar(env, u, Number(id), b)],
    ['POST', /^\/api\/saidas\/(\d+)\/desfazer$/, (id) => Sai.desfazerSeparacao(env, u, Number(id), b)],
    ['POST', /^\/api\/saidas\/(\d+)\/termo$/, (id) => Sai.termo(env, u, Number(id), origin)],
    ['POST', /^\/api\/saidas\/(\d+)\/papel$/, (id) => Sai.aceitePapel(env, u, Number(id), b, origin)],
    ['POST', /^\/api\/saidas\/(\d+)\/entregar$/, (id) => Sai.entregar(env, u, Number(id), b)],
    ['POST', /^\/api\/saidas\/(\d+)\/renovar$/, (id) => Sai.renovar(env, u, Number(id), b)],
    ['POST', /^\/api\/saidas\/(\d+)\/pagamento$/, (id) => Sai.pagamento(env, u, Number(id), b)],
    ['POST', /^\/api\/saidas\/(\d+)\/desconto$/, (id) => Sai.desconto(env, u, Number(id), b)],
    ['POST', /^\/api\/saidas\/(\d+)\/nao-devolvido$/, (id) => Sai.naoDevolvido(env, u, Number(id), b)],
    ['POST', /^\/api\/saidas\/(\d+)\/cancelar$/, (id) => Sai.cancelar(env, u, Number(id), b)],
    ['POST', /^\/api\/saidas\/(\d+)\/encerrar$/, (id) => Sai.encerrar(env, u, Number(id))],
    ['POST', /^\/api\/retorno$/, () => Sai.retorno(env, u, b)],

    ['GET', /^\/api\/parametros$/, () => Aju.lerParametros(env, u)],
    ['POST', /^\/api\/parametros$/, () => Aju.salvarParametros(env, u, b)],
    ['GET', /^\/api\/tipos$/, () => Aju.listarTipos(env, u)],
    ['POST', /^\/api\/tipos$/, () => Aju.salvarTipo(env, u, b)],
    ['GET', /^\/api\/usuarios$/, () => { Ac.exigir(u, 'ajustes'); return Ac.listarUsuarios(env); }],
    ['POST', /^\/api\/usuarios\/convite$/, () => { Ac.exigir(u, 'ajustes'); return Ac.convidar(env, u, null, b); }],
    ['POST', /^\/api\/usuarios\/(\d+)$/, (id) => { Ac.exigir(u, 'ajustes'); return Ac.salvarUsuario(env, u, Number(id), b); }],
    ['POST', /^\/api\/usuarios\/(\d+)\/convite$/, (id) => { Ac.exigir(u, 'ajustes'); return Ac.convidar(env, u, Number(id), b); }],
    ['POST', /^\/api\/senha$/, () => Ac.trocarSenha(env, u, b)],
    ['GET', /^\/api\/auditoria$/, () => auditoria(env, u)],
  ];
  for (const [mt, re, fn] of rotas) {
    if (mt !== metodo) continue;
    const mm = caminho.match(re);
    if (mm) return json(await fn(...mm.slice(1)));
  }
  return json({ erro: 'Rota não encontrada.' }, 404);
}

const ACOES = ['ver', 'saida_criar', 'saida_operar', 'entregar', 'retorno', 'renovar', 'pagamento', 'desconto', 'perdido', 'gas', 'cilindro_editar', 'baixa', 'clientes_editar', 'indicadores', 'ajustes'];

async function eu(env, u) {
  const [tipos, parametros] = await Promise.all([Aju.listarTipos(env, u), Aju.lerParametros(env, u)]);
  const { termo_texto, ...p } = parametros;
  return {
    eu: { id: u.id, nome: u.nome, email: u.email, funcao: u.funcao, funcao_nome: u.funcao_nome, gestao: u.gestao },
    pode: Object.fromEntries(ACOES.map((a) => [a, Ac.pode(u, a)])),
    tipos,
    parametros: p,
  };
}

async function auditoria(env, u) {
  Ac.exigir(u, 'ajustes');
  const r = await env.DB.prepare(`SELECT a.id, a.acao, a.alvo, a.detalhe, a.em, u.nome usuario_nome FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id ORDER BY a.id DESC LIMIT 200`).all();
  return r.results;
}
