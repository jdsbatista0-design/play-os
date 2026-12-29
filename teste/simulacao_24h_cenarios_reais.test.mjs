import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { garantirEsquema } from '../src/esquema.js';
import { hashSenha, entrar, cookieSessao } from '../src/acesso.js';
import { abrirEnvSqlite } from '../scripts/demo_gerar.mjs';
import { Ctr, ASSINATURA, FOTO, versao } from './apoio/contrato.mjs';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.html') || url.endsWith('.txt')) {
      const txt = fs.readFileSync(fileURLToPath(url), 'utf8');
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(txt)};` };
    }
    if (url.endsWith('.png')) {
      const buf = fs.readFileSync(fileURLToPath(url));
      return { format: 'module', shortCircuit: true, source: `export default Uint8Array.from(atob(${JSON.stringify(buf.toString('base64'))}), c => c.charCodeAt(0)).buffer;` };
    }
    return nextLoad(url, context);
  },
});

const { default: worker } = await import('../src/index.js');

async function setupEmpresaReal() {
  const { DB } = abrirEnvSqlite(':memory:');
  const env = { DB, ASSETS: { fetch: async () => new Response('ok') } };
  await garantirEsquema(env);
  const { hash, sal } = await hashSenha('play1234');
  const perfis = [
    ['Gestão', 'gestao@play.local', 'admin', 'gestao'],
    ['Estoque', 'estoque@play.local', 'estoque', 'operacao'],
    ['Coordenação', 'coord@play.local', 'coordenacao', 'operacao'],
    ['Vendas', 'vendas@play.local', 'vendas', 'operacao'],
    ['Personalização', 'pers@play.local', 'personalizacao', 'operacao'],
    ['Montagem', 'mont@play.local', 'montagem', 'operacao'],
    ['Motorista', 'mot@play.local', 'motorista', 'operacao'],
  ];
  const ck = {};
  for (const [nome, email, funcao, perfil] of perfis) {
    await DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, funcao, perfil, ativo) VALUES (?,?,?,?,?,?,1)`).bind(nome, email, hash, sal, funcao, perfil).run();
    const s = await entrar(env, email, 'play1234', '127.0.0.1');
    ck[funcao] = cookieSessao(s.token, new Request('https://play-os.test/')).split(';')[0];
  }
  const req = async (method, urlPath, cookie, body = null) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (body != null) { headers['content-type'] = 'application/json'; headers['X-PB'] = '1'; }
    const res = await worker.fetch(new Request(`https://play-os.test${urlPath}`, { method, headers, body: body != null ? JSON.stringify(body) : undefined }), env, {});
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text };
  };
  return { DB, env, ck, req };
}

test('Simulação 24h — Cenário 1: Filha voltando do exterior (Consultor → Briefing → Upsell → Gestor → OS única → Produção → Não atendida → Reagendar → Entregue com foto)', async () => {
  const { ck, req } = await setupEmpresaReal();

  // 1) Cadastra família cliente
  const rCli = await req('POST', '/api/clientes-custodia', ck.vendas, {
    nome: 'Família Oliveira (Surpresa Sofia)',
    documento: '52998224725',
    whatsapp: '41999112233',
    rua: 'Avenida do Batel',
    numero: '1550',
    bairro: 'Batel',
    cidade: 'Curitiba',
    estado: 'PR',
    cep: '80420-090',
    pais: 'Brasil',
  });
  assert.equal(rCli.status, 200, `Cadastro cliente falhou: ${rCli.text}`);
  const clienteId = rCli.json.id;

  // 2) Vendedor atua como Consultor de Decoração: monta composição + Letras 40" + Base (Pricing) + Personalização + Briefing da experiência
  const briefing = '🎯 Filha voltando do exterior — surpresa no quarto com balões flutuantes · Ambiente: Quarto / Casa · Acabamento: Base de Balões Látex 5" Lisos ou Decorados';
  const rOrc = await req('POST', '/api/catalogo/selecoes', ck.vendas, {
    titulo: 'Buquê Flutuante de Loja · Família Oliveira',
    cliente_id: clienteId,
    cliente_nome: 'Família Oliveira',
    cliente_telefone: '41999112233',
    fonte_numero: 31,
    texto_personalizacao: 'Bem-vinda de volta, Sofia!',
    cor_personalizacao: 'Dourado',
    valor_personalizacao: 31.1,
    obs: briefing,
    itens: [
      { tipo: 'produto', codigo: 'LET40-DOU-B', qtd: 1, modo: 'gas' },
      { tipo: 'produto', codigo: '232713', qtd: 2, modo: 'gas' },
      { tipo: 'pricing', codigo: 'BASE-05-LISO', qtd: 1, modo: 'ar' },
    ],
  });
  assert.equal(rOrc.status, 200, `Orçamento falhou: ${rOrc.text}`);
  assert.ok(rOrc.json.codigo.startsWith('ORC-'));

  // 3) Cliente abre vitrine pública e pede ajuste antes de fechar -> Vendedor edita o MESMO orçamento mantendo o mesmo link!
  const rVit1 = await req('GET', `/vitrine/${rOrc.json.token}`, null);
  assert.equal(rVit1.status, 200);
  assert.ok(rVit1.text.includes('Bem-vinda de volta, Sofia!') && rVit1.text.includes('Filha voltando do exterior'));
  assert.ok(rVit1.text.includes('fonts.googleapis.com') && rVit1.text.includes('Aprovar no WhatsApp'), 'Vitrine deve exibir Google Font ao vivo e botão de aprovação WhatsApp');
  assert.ok(rVit1.text.includes('Serviço / Montagem'), 'Item de Pricing na vitrine deve mostrar Serviço / Montagem');

  const rOrcEdit = await req('POST', `/api/catalogo/selecoes/${rOrc.json.id}`, ck.vendas, {
    titulo: 'Buquê Flutuante de Loja · Família Oliveira',
    cliente_id: clienteId,
    cliente_nome: 'Família Oliveira',
    cliente_telefone: '41999112233',
    fonte_numero: 31,
    texto_personalizacao: 'Bem-vinda Sofia!',
    cor_personalizacao: 'Rose Gold',
    valor_personalizacao: 31.1,
    obs: briefing,
    itens: [
      { tipo: 'produto', codigo: 'LET40-DOU-B', qtd: 1, modo: 'gas' },
      { tipo: 'produto', codigo: '232713', qtd: 4, modo: 'gas' },
      { tipo: 'pricing', codigo: 'BASE-05-LISO', qtd: 1, modo: 'ar' },
    ],
  });
  assert.equal(rOrcEdit.status, 200, `Edição de orçamento falhou: ${rOrcEdit.text}`);
  assert.equal(rOrcEdit.json.codigo, rOrc.json.codigo, 'Edição deve manter o mesmo código ORC');
  assert.equal(rOrcEdit.json.token, rOrc.json.token, 'Edição deve manter o mesmo link da Vitrine');
  assert.ok(rOrcEdit.json.valor_total > rOrc.json.valor_total, 'Aumento de 2 para 4 balões deve recalcular total');

  const rVit = await req('GET', `/vitrine/${rOrc.json.token}`, null);
  assert.ok(rVit.text.includes('Bem-vinda Sofia!') && rVit.text.includes('Rose Gold'), 'Mesmo link da Vitrine já reflete a edição');

  // 4) Pedido faturado no Gestor (G-9001) → Estoque efetiva em 1 única OS
  const rOs = await req('POST', '/api/os/unificada', ck.estoque, {
    tem_gas: false,
    tem_decoracao: true,
    modalidade_expedicao: 'entrega_play',
    cliente_id: clienteId,
    pedido_gestor: 'G-9001',
    decoracao_codigo: rOrc.json.codigo,
    precisa_personalizacao: true,
    fonte_numero: 31,
    texto_personalizacao: 'Bem-vinda de volta, Sofia!',
    cor_personalizacao: 'Dourado',
    data_entrega_prevista: '2026-12-26',
    hora_entrega_prevista: '10:00',
  });
  assert.equal(rOs.status, 200, `OS unificada falhou: ${rOs.text}`);
  const prodId = rOs.json.producao?.id || rOs.json.producao_id;
  assert.ok(prodId, `OS unificada deve retornar producao.id: ${rOs.text}`);

  // 4B) Trava anti-duplicidade: tentar efetivar o MESMO pedido G-9001 ou editar orçamento já efetivado DEVE ser bloqueado (409)!
  const rDupPed = await req('POST', '/api/os/unificada', ck.estoque, {
    tem_gas: false, tem_decoracao: true, modalidade_expedicao: 'entrega_play',
    cliente_id: clienteId, pedido_gestor: 'G-9001', decoracao_codigo: rOrc.json.codigo,
  });
  assert.equal(rDupPed.status, 409, 'Mesmo pedido do Gestor NUNCA pode gerar 2 OS abertas');

  const rEditBloq = await req('POST', `/api/catalogo/selecoes/${rOrc.json.id}`, ck.vendas, {
    titulo: 'Tentativa pós-efetivação', itens: [{ tipo: 'produto', codigo: '232713', qtd: 1, modo: 'gas' }],
  });
  assert.equal(rEditBloq.status, 409, 'Orçamento já efetivado em OS não pode mais ser editado');

  // 4C) Busca Global acha o pedido pelo nº do Gestor (G-9001) ou pela história (exterior) — e motorista não vê dados globais!
  const rBus = await req('GET', '/api/buscar?q=G-9001', ck.vendas);
  assert.equal(rBus.status, 200);
  assert.ok((rBus.json.ordens || []).some((o) => o.pedido_gestor === 'G-9001'), 'Busca Global deve achar OS pelo nº do Gestor');
  const rBusBrief = await req('GET', '/api/buscar?q=exterior', ck.admin);
  assert.ok((rBusBrief.json.ordens || []).length >= 1 && (rBusBrief.json.orcamentos || []).length >= 1, 'Busca Global deve achar OS e Orçamento pelo briefing');
  const rBusMot = await req('GET', '/api/buscar?q=G-9001', ck.motorista);
  assert.equal((rBusMot.json.ordens || []).length, 0, 'Motorista não deve receber OS/orçamentos globais na busca');

  // 5) Esteira de Produção: Separação (Estoque) -> Personalização -> Montagem -> cai automático na Expedição
  const rSep = await req('POST', `/api/producao/${prodId}/etapa`, ck.estoque, { etapa: 'separacao', status: 'concluido' });
  assert.equal(rSep.status, 200);
  const rPer = await req('POST', `/api/producao/${prodId}/etapa`, ck.personalizacao, { etapa: 'personalizacao', status: 'concluido' });
  assert.equal(rPer.status, 200);
  const rMon = await req('POST', `/api/producao/${prodId}/etapa`, ck.montagem, { etapa: 'montagem', status: 'concluido' });
  assert.equal(rMon.status, 200);
  assert.equal(rMon.json.enviado_expedicao, true, 'Ao concluir Montagem deve liberar automaticamente na Expedição');

  // 6) Expedição recebe com o Briefing da Experiência visível para o Motorista
  const rLog = await req('GET', '/api/logistica', ck.motorista);
  assert.equal(rLog.status, 200);
  const parada = rLog.json.paradas.find((x) => Number(x.cliente_id) === Number(clienteId));
  assert.ok(parada, 'Parada deve aparecer na Expedição do motorista');
  const paradaId = parada.id;
  assert.ok(String(parada.producao_briefing || '').includes('Filha voltando do exterior'), 'Motorista deve ver o Briefing da Experiência');

  // 7) Motorista NÃO pode criar OS nem transformar em troca!
  const rMotCria = await req('POST', '/api/logistica', ck.motorista, { tipo: 'troca', cliente_id: clienteId, pedido_gestor: 'G-9999' });
  assert.equal(rMotCria.status, 403, 'Motorista NUNCA pode criar OS ou definir troca');

  // 8) Motorista sai para entrega → Cliente ausente (Não atendida) → Volta para fila sem duplicar OS → 2ª tentativa conclui com foto!
  const rSai1 = await req('POST', `/api/logistica/${paradaId}`, ck.motorista, { status: 'em_rota' });
  assert.equal(rSai1.status, 200);
  const rFrust = await req('POST', `/api/logistica/${paradaId}`, ck.motorista, { status: 'frustrado', ocorrencia: 'Portaria fechada, cliente pediu entrega às 14h' });
  assert.equal(rFrust.status, 200);

  const rLogPosFrust = await req('GET', '/api/logistica', ck.motorista);
  const parFrust = rLogPosFrust.json.paradas.filter((x) => Number(x.cliente_id) === Number(clienteId));
  assert.equal(parFrust.length, 1, 'Não atendida deve manter 1 única OS reagendável (zero duplicação)');
  assert.equal(parFrust[0].status, 'frustrado');

  const rSai2 = await req('POST', `/api/logistica/${paradaId}`, ck.motorista, { status: 'em_rota' });
  assert.equal(rSai2.status, 200);
  const fotoFake = 'data:image/jpeg;base64,' + Buffer.from('foto-surpresa-sofia-ok').toString('base64');
  const rConc = await req('POST', `/api/logistica/${paradaId}/concluir`, ck.motorista, {
    evidencia: 'Entregue para a mãe no hall', foto_comprovante: fotoFake,
  });
  assert.equal(rConc.status, 200, `Conclusão falhou: ${rConc.text}`);
});

test('Simulação 24h — Cenário 2 e 3: Zero OS duplicadas na retirada de cilindro, bloqueio de residual e Casco Próprio do Cliente', async () => {
  const { DB, env, ck, req } = await setupEmpresaReal();

  // Cadastra cliente + cilindro cheio + contrato assinado
  const rCli = await req('POST', '/api/clientes-custodia', ck.admin, {
    nome: 'Buffet Curitiba Real', documento: '11222333000181', whatsapp: '41988776655',
    rua: 'Avenida República Argentina', numero: '2100', bairro: 'Água Verde', cidade: 'Curitiba', estado: 'PR', cep: '80620-010', pais: 'Brasil',
  });
  assert.equal(rCli.status, 200, `Cadastro cli2 falhou: ${rCli.text}`);
  const cliId = rCli.json.id;
  const rCil = await req('POST', '/api/cilindros', ck.estoque, { tipo: 'G', condicao_op: 'cheio', bar_atual: 200 });
  assert.equal(rCil.status, 200, `Cadastro cilindro falhou: ${rCil.text}`);
  const cilCod = rCil.json.cilindro?.codigo || rCil.json.codigo || (typeof rCil.json.criados?.[0] === 'string' ? rCil.json.criados[0] : rCil.json.criados?.[0]?.codigo) || rCil.json.codigos?.[0];
  assert.ok(cilCod, `Cadastro cilindro deve retornar codigo: ${rCil.text}`);


  // Entrega ao cliente (OS única)
  const rEnt = await req('POST', '/api/logistica', ck.estoque, {
    tipo: 'entrega', cliente_id: cliId, cilindro_entrega: cilCod, pedido_gestor: 'G-8801', data_programada: '2026-12-24',
  });
  assert.equal(rEnt.status, 200, `Criar entrega falhou: ${rEnt.text}`);
  // Tentar criar 2ª entrega pro mesmo cilindro bloqueia com 409!
  const rEntDup = await req('POST', '/api/logistica', ck.estoque, {
    tipo: 'entrega', cliente_id: cliId, cilindro_entrega: cilCod, pedido_gestor: 'G-8802', data_programada: '2026-12-24',
  });
  assert.equal(rEntDup.status, 409, 'Cilindro já vinculado a uma OS aberta NÃO pode gerar 2ª OS');

  // O contrato nasceu com a separação: sem assinatura não entrega
  const semAss = await req('POST', `/api/logistica/${rEnt.json.id}/concluir`, ck.motorista, { cilindro_entrega: cilCod, evidencia: 'x' });
  assert.equal(semAss.status, 409);
  const rCtr = await req('GET', `/api/logistica/${rEnt.json.id}/contrato`, ck.motorista);
  assert.equal(rCtr.json.situacao, 'aguardando', rCtr.text);
  await Ctr.aceitarPublico(env, rCtr.json.contrato.token, { nome: 'Buffet Curitiba Real', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1', 'SimTest');

  // Conclui entrega -> cilindro agora está no cliente
  const rConcEnt = await req('POST', `/api/logistica/${rEnt.json.id}/concluir`, ck.motorista, {
    cilindro_entrega: cilCod, evidencia: 'Recebido no buffet',
  });
  assert.equal(rConcEnt.status, 200, `Concluir entrega falhou: ${rConcEnt.text}`);

  // Agenda retirada (1 OS!)
  const rRet1 = await req('POST', '/api/logistica', ck.estoque, {
    tipo: 'retirada', cliente_id: cliId, cilindro_recolha: cilCod, data_programada: '2026-12-25',
  });
  assert.equal(rRet1.status, 200, `Criar retirada falhou: ${rRet1.text}`);

  // Tenta agendar 2ª retirada pro MESMO cilindro (o bug das 3 OS!) -> BLOQUEADO com 409!
  const rRet2 = await req('POST', '/api/logistica', ck.estoque, {
    tipo: 'retirada', cliente_id: cliId, cilindro_recolha: cilCod, data_programada: '2026-12-25',
  });
  assert.equal(rRet2.status, 409, 'NUNCA pode gerar 2 OS de retirada para o mesmo cilindro');

  // Motorista recolhe -> volta em_transporte -> Estoque mede 60 bar (RESIDUAL!) -> BLOQUEADO para nova entrega!
  const rConcRet = await req('POST', `/api/logistica/${rRet1.json.id}/concluir`, ck.motorista, {
    cilindro_recolha: cilCod, evidencia: 'Recolhido no buffet',
  });
  assert.equal(rConcRet.status, 200);
  await DB.prepare(`UPDATE cilindros SET localizacao='na_play', condicao_op='parcial', situacao_com='disponivel', gas_m3=2.1 WHERE codigo=?`).bind(cilCod).run();

  const rEntRes = await req('POST', '/api/logistica', ck.estoque, {
    tipo: 'entrega', cliente_id: cliId, cilindro_entrega: cilCod, pedido_gestor: 'G-8803', data_programada: '2026-12-26',
  });
  assert.equal(rEntRes.status, 400, 'Cilindro com gás residual NÃO pode sair para entrega');

  // Resumo executivo da Gestão responde 200 com visão completa do negócio (Balão Cheio + Expedição + Pricing)
  const rNeg = await req('GET', '/api/gestao/resumo-negocio', ck.admin);
  assert.equal(rNeg.status, 200);
  assert.ok(rNeg.json.orcamentos_30d && rNeg.json.producao && rNeg.json.expedicao_30d && rNeg.json.pricing);
});

test('Simulação 24h — Auditoria completa de UI & Botões em todos os 7 perfis (zero troca na Expedição, Briefing visível, Gestão 4 pilares)', async () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'src', 'pagina.html'), 'utf8');
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch);

  const els = new Map();
  const makeEl = (id) => ({
    id, innerHTML: '', textContent: '', value: '', checked: false, style: {},
    classList: { toggle() {}, add() {}, remove() {} },
    contains() { return false; },
    appendChild() {}, remove() {},
    addEventListener() {}, removeEventListener() {},
    querySelector() { return null; }, querySelectorAll: () => [],
  });
  for (const id of ['root', 'modal-root', 'submodal-root', 'confirm-root', 'toast-root']) els.set(id, makeEl(id));

  const ctx = vm.createContext({
    console, setTimeout, clearTimeout, setInterval, clearInterval, URLSearchParams, Date, Math, JSON, Number, String, Boolean, Array, Object, Set, Map, RegExp, Error, Promise, encodeURIComponent, decodeURIComponent,
    location: { origin: 'https://play-os.test', pathname: '/', search: '', hash: '' },
    addEventListener() {}, removeEventListener() {},
    history: { replaceState() {}, pushState() {} },
    navigator: { clipboard: { writeText: async () => {} } },
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    document: { getElementById: (id) => els.get(id) || makeEl(id), querySelector: () => null, querySelectorAll: () => [], createElement: () => makeEl('d'), addEventListener() {}, body: { classList: { toggle() {}, add() {}, remove() {} } } },
    window: {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' }),
  });
  ctx.window = ctx;
  vm.runInContext(scriptMatch[1], ctx);

  vm.runInContext(`
    S.eu = { id: 1, nome: 'Gestão', funcao: 'admin', gestao: true };
    S.gvData = {
      paradas: [{ id: 1, os_numero: 'OS-1', tipo: 'entrega', modalidade: 'entrega_play', status: 'programado', cliente_nome: 'Família Oliveira', producao_briefing: '🎯 Filha voltando do exterior — surpresa no quarto', endereco: 'Av. do Batel, 1550', bairro: 'Batel', municipio: 'Curitiba' }],
      avisos_recolhimento: [{ cliente_id: 1, codigo: 'PB-1', cliente_nome: 'Cli', urgencia: 'atrasado', dias_atraso: 5, ja_na_esteira: false }],
      cilindros: [], tipos: [], etapas_meta: ETAPAS_GV_FALLBACK, provisorios: [],
    };
    S.negocioResumo = { orcamentos_30d: { total: 5, efetivados: 3, abertos: 2, taxa_conversao_pct: 60, valor_orcado: 1500, valor_efetivado: 900 }, producao: { em_andamento: 2, etapas: { separacao: 1, personalizacao: 0, montagem: 1, prontos: 1 }, atrasados: [] }, expedicao_30d: { entrega_play: 4, retirada_loja: 3, uber_app: 2 }, catalogo: { total: 1573, esgotados: 62 }, pricing: { alertas_margem: 1, margens_negativas: 0, custo_m3: 165 } };
    S.osIndData = { periodo: { de: '2026-12-01', ate: '2026-12-24' }, tma: { media_horas: 4.5, quantidade: 10, por_tipo: {} }, sla_entrega: { pct: 95, no_prazo: 9, quantidade: 10, media_horas: 4, meta_horas: 24 }, sla_retirada: { pct: 90, no_prazo: 9, quantidade: 10, media_horas: 10, meta_horas: 48 }, devolucao_no_prazo: { pct: 85, no_prazo: 17, total: 20 }, abertas_atrasadas: [], fora_do_prazo: [], serie_por_dia: [] };
    S.catPricingAll = { itens: [{ codigo: 'BASE-05-LISO', grupo: 'bases', nome: 'Base 5" Liso', preco_ar: 26 }, { codigo: 'PERS-BUB-24-L', grupo: 'personalizacao', nome: 'Bubble 24" Vinil Liso', preco_ar: 31.1 }], custo_m3: 165 };
    S.catFontesData = { itens: [{ numero: 31, nome: 'Great vibes', estilo: 'cursiva', web_font: "'Great Vibes', cursive" }] };
  `, ctx);

  // 1) Expedição NÃO tem "+ Gerar OS troca" nem "+ Gerar OS coleta", e MOSTRA o Briefing!
  vm.runInContext(`S.aba = 'rotas'; S.rotasSub = 'dia'; render();`, ctx);
  const expHtml = els.get('root').innerHTML;
  assert.ok(!expHtml.includes('+ Gerar OS troca') && !expHtml.includes('+ Gerar OS coleta'), 'Expedição NÃO pode ter botões de criar OS/troca');
  assert.ok(expHtml.includes('Filha voltando do exterior'), 'Expedição deve exibir o Briefing da Experiência');

  // 2) Montar Orçamento tem Briefing da Experiência + Sugestões do Consultor!
  vm.runInContext(`S.aba = 'producao'; S.prodSub = 'orcamento'; render();`, ctx);
  const orcHtml = els.get('root').innerHTML;
  assert.ok(orcHtml.includes('Briefing da Experiência do Cliente'), 'Montar Orçamento deve ter campo de Briefing da Experiência');
  assert.ok(orcHtml.includes('Sugestões do Consultor'), 'Montar Orçamento deve oferecer sugestões inteligentes de mix/upsell');

  // 3) Gestão: Saúde & Balanço (Resumo do Negócio) + Operação & Prazos + Equipe & Regras
  vm.runInContext(`S.aba = 'gestao'; S.cfgSub = 'indicadores'; S.indTab = 'resumo'; render();`, ctx);
  const gesRes = els.get('root').innerHTML;
  assert.ok(gesRes.includes('Balão Cheio &amp; Vendas') || gesRes.includes('Balão Cheio & Vendas'));
  assert.ok(gesRes.includes('Mix de Expedição'));

  vm.runInContext(`S.aba = 'gestao'; S.cfgSub = 'tma'; render();`, ctx);
  const gesTma = els.get('root').innerHTML;
  assert.ok(gesTma.includes('Gargalo da Esteira Balão Cheio'));

  // 4) Cilindros tem o botão Identificar (e o Header global NÃO tem mais Identificar!)
  vm.runInContext(`S.aba = 'cilindros'; S.cilSub = 'frota'; render();`, ctx);
  const cilHtml = els.get('root').innerHTML;
  assert.ok(cilHtml.includes('abrirLeitorQR()'), 'Identificar (QR) deve estar dentro de Cilindros');
  const headerPart = cilHtml.slice(0, cilHtml.indexOf('<main'));
  assert.ok(!headerPart.includes('abrirLeitorQR()'), 'Header global não deve mais exibir Identificar');

  // 5) abrirConcluirParada funciona mesmo quando a parada só está em S.prodLogi.paradas e exibe o Briefing!
  vm.runInContext(`
    S.gvData.paradas = [];
    S.prodLogi = { paradas: [{ id: 77, os_numero: 'OS-77', os_escopo: 'decoracao', tipo: 'entrega', modalidade: 'entrega_play', status: 'programado', cliente_nome: 'Família Oliveira', producao_briefing: '🎯 Surpresa Sofia no quarto', endereco: 'Av. Batel, 1550', bairro: 'Batel', municipio: 'Curitiba' }] };
    abrirConcluirParada(77);
  `, ctx);
  const concHtml = els.get('modal-root').innerHTML;
  assert.ok(concHtml.includes('OS-77') && concHtml.includes('Surpresa Sofia no quarto'), 'abrirConcluirParada deve achar parada em S.prodLogi e exibir Briefing');

  // 6) editarOrcamentoCfg restaura formato, briefing_ambiente e toggles de preço Vazio/Ar/Gás
  vm.runInContext(`
    S.catSelecoesData = { itens: [{
      id: 99, codigo: 'ORC-00099', titulo: 'Buquê · Dona Helena', cliente_nome: 'Dona Helena',
      cliente_telefone: '41999887766', valor_total: 88, efetivado: false,
      obs: '🎯 Chegada do exterior · Ambiente: Quarto / Casa · Acabamento: Pesinho',
      itens: [{ tipo: 'produto', categoria: 'bubble', codigo: '924126', nome: 'ANIVERSÁRIO ESPAÇO SIDERAL', qtd: 2, modo: 'gas', preco_unit: 44, preco_vazio: 22, preco_ar: 28, preco_gas: 44, subtotal: 88 }],
    }] };
    editarOrcamentoCfg(99);
  `, ctx);
  const editRes = vm.runInContext(`({ fmt: S.cfgStudio.formato, amb: S.cfgStudio.briefing_ambiente, ocas: S.cfgStudio.briefing_ocasiao, it: S.cfgStudio.itens[0] })`, ctx);
  assert.equal(editRes.fmt, 'Buquê');
  assert.equal(editRes.amb, 'Quarto / Casa');
  assert.equal(editRes.ocas, 'Chegada do exterior');
  assert.equal(editRes.it.preco_unit, 44);
  assert.equal(editRes.it.preco_gas, 44);
  assert.equal(editRes.it.preco_ar, 28);

  // 7) CSS Mobile tem regras específicas p/ .prod-kanban.cols2, .cols5 e .cols6 + botão Cancelar OS na Produção
  assert.ok(html.includes('.prod-kanban.cols5{grid-template-columns:repeat(5,minmax(272px,85vw))}'));
  assert.ok(html.includes('.prod-kanban.cols6{grid-template-columns:repeat(6,minmax(272px,85vw))}'));
  assert.ok(html.includes('function cancelarOSProducao'));
  assert.ok(html.includes("it.modo === 'vazio' ? 'Vazio / Pacote' : 'Ar'"));
});

test('Auditoria 24h · Cenário 6: Vendedora vê preco_unit (sem vazar custos), Acessório só Vazio, OS Mista some da Coluna 4 ao entregar e Cancelamento libera tudo', async () => {
  const { env, ck, req } = await setupEmpresaReal();

  // 1) Vendas NÃO vê custos no /api/pricing, mas VÊ preco_unit nos itens de orçamento!
  const prV = await req('GET', '/api/pricing', ck.vendas);
  assert.equal(prV.status, 200);
  const prStr = JSON.stringify(prV.json);
  for (const k of ['custo_m3', 'custo_unit', 'custo_pacote', 'custo_insumo', 'custo_base', 'lucro_reais']) {
    assert.ok(!prStr.includes(`"${k}"`), `Pricing não pode vazar ${k} para Vendas`);
  }

  const prods = await req('GET', '/api/catalogo/produtos?limit=20', ck.vendas);
  const balao = prods.json.itens.find((x) => x.categoria !== 'acessorio' && x.preco_gas != null);
  const acess = (await req('GET', '/api/catalogo/produtos?categoria=acessorio&limit=5', ck.vendas)).json.itens[0];
  assert.ok(acess && acess.preco_ar == null && acess.preco_gas == null, 'Acessório nunca tem preço ar/gás');

  const sel = await req('POST', '/api/catalogo/selecoes', ck.vendas, {
    titulo: 'Buquê · Família Mista',
    cliente_nome: 'Família Mista',
    itens: [
      { tipo: 'produto', codigo: balao.codigo, qtd: 2, modo: 'gas' },
      { tipo: 'produto', codigo: acess.codigo, qtd: 1, modo: 'ar' }, // backend deve forçar vazio!
    ],
    obs: '🎯 Surpresa aeroporto · Ambiente: Quarto / Casa',
  });
  assert.equal(sel.status, 200);
  assert.ok(Number(sel.json.itens[0].preco_unit) > 0, 'Vendedora deve receber preco_unit do item');
  assert.ok(sel.json.itens[0].preco_gas != null, 'Vendedora deve receber tabela de modos para Editar');
  assert.equal(sel.json.itens[1].modo, 'vazio', 'Acessório deve ser forçado para modo vazio');
  assert.equal(sel.json.itens[1].preco_ar, null);
  assert.equal(sel.json.itens[1].preco_gas, null);

  // 2) OS Mista (Balão + Cilindro) -> Produção -> Expedição -> Entrega -> SOME da Coluna 4!
  const cli = await req('POST', '/api/clientes-custodia', ck.admin, {
    nome: 'Família Mista', documento: '52998224725', telefone: '41999112233', cep: '80020-310', rua: 'Rua XV de Novembro', numero: '500', bairro: 'Centro', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil',
  });
  const cliId = cli.json.id;
  const cil = (await req('POST', '/api/cilindros', ck.admin, { tipo: 'G', numero_gravado: 'AUD-MISTA-1', condicao_op: 'cheio', bar: 200 })).json.criados[0];

  const osMista = await req('POST', '/api/os/unificada', ck.estoque, {
    tem_gas: true, tem_decoracao: true, cliente_id: cliId, pedido_gestor: 'G-AUD-100', decoracao_codigo: sel.json.codigo, modalidade_expedicao: 'entrega_play', cilindro_entrega: cil,
  });
  assert.equal(osMista.status, 200);
  assert.equal(osMista.json.escopo, 'mista');
  const ctr = await req('GET', `/api/logistica/${osMista.json.parada_id}/contrato`, ck.vendas);
  const txt = (await env.DB.prepare('SELECT texto FROM contratos WHERE id = ?').bind(ctr.json.contrato.id).first()).texto;
  const ass = await req('POST', `/contrato/${ctr.json.contrato.token}`, null, { nome: 'Família Mista', documento: '52998224725', aceito: true, aceite_entrega_tecnica: true, assinatura_img: ASSINATURA, foto: FOTO, versao: versao(txt) });
  assert.equal(ass.status, 200, ass.text);

  const av = await req('POST', `/api/producao/${osMista.json.producao.id}/etapa`, ck.estoque, { coluna_destino: 'prontos' });
  assert.equal(av.status, 200);
  assert.equal(av.json.enviado_expedicao, true);

  const conc = await req('POST', `/api/logistica/${osMista.json.parada_id}/concluir`, ck.motorista, { evidencia: 'Entregue com sucesso', sem_foto_motivo: 'ok' });
  assert.equal(conc.status, 200);

  const filaAtiva = await req('GET', '/api/producao?setor=todos', ck.estoque);
  assert.ok(!(filaAtiva.json.itens || []).some((x) => x.os_id === osMista.json.os_id), 'OS já entregue não pode permanecer presa na Coluna 4 da Produção');

  const filaHist = await req('GET', '/api/producao?setor=todos&incluir_concluidas=1', ck.estoque);
  assert.ok((filaHist.json.itens || []).some((x) => x.os_id === osMista.json.os_id), 'Com incluir_concluidas=1 o histórico ainda é consultável');

  // 3) Cancelamento de OS libera cilindro + reabre ORC para edição!
  const selC = await req('POST', '/api/catalogo/selecoes', ck.vendas, {
    titulo: 'Cancela Teste', itens: [{ tipo: 'produto', codigo: balao.codigo, qtd: 1, modo: 'ar' }],
  });
  const cilC = (await req('POST', '/api/cilindros', ck.admin, { tipo: 'G', numero_gravado: 'AUD-CANC-1', condicao_op: 'cheio', bar: 200 })).json.criados[0];
  const osC = await req('POST', '/api/os/unificada', ck.estoque, {
    tem_gas: true, tem_decoracao: true, cliente_id: cliId, pedido_gestor: 'G-AUD-CANC', decoracao_codigo: selC.json.codigo, modalidade_expedicao: 'entrega_play', cilindro_entrega: cilC,
  });
  assert.equal(osC.status, 200);
  const canc = await req('POST', `/api/logistica/${osC.json.parada_id}`, ck.estoque, { status: 'cancelado', ocorrencia: 'Cliente cancelou' });
  assert.equal(canc.status, 200);

  const cilCD = await req('GET', `/api/cilindros/${cilC}`, ck.estoque);
  assert.equal(cilCD.json.cilindro.localizacao, 'na_play');
  assert.equal(cilCD.json.cilindro.situacao_com, 'disponivel');

  const reEdit = await req('POST', `/api/catalogo/selecoes/${selC.json.id}`, ck.vendas, {
    titulo: 'Reeditado após cancelar', itens: [{ tipo: 'produto', codigo: balao.codigo, qtd: 2, modo: 'ar' }],
  });
  assert.equal(reEdit.status, 200);

  // 4) Modalidades Retirada Loja + Uber App + Casco Próprio de Cliente + RBAC Gestão
  const osUber = await req('POST', '/api/os/unificada', ck.estoque, {
    tem_gas: false, tem_decoracao: true, cliente_id: cliId, pedido_gestor: 'G-AUD-UBER', decoracao_titulo: 'Arranjo Uber', modalidade_expedicao: 'uber_app',
  });
  await req('POST', `/api/producao/${osUber.json.producao.id}/etapa`, ck.estoque, { coluna_destino: 'prontos' });
  const concUber = await req('POST', `/api/logistica/${osUber.json.parada_id}/concluir`, ck.estoque, { entregador_app: 'Uber Flash · João', evidencia: 'Retirado pelo app' });
  assert.equal(concUber.status, 200);

  const cilCli = (await req('POST', '/api/cilindros', ck.admin, { tipo: 'T', numero_gravado: 'AUD-OWN-1', propriedade: 'cliente', dono_cliente_id: cliId, condicao_op: 'cheio', bar: 190 })).json.criados[0];
  const devOwn = await req('POST', '/api/operacoes', ck.estoque, { tipo: 'entrega', cilindro_id: cilCli, cliente_id: cliId, pedido_gestor: 'G-AUD-OWN' });
  assert.equal(devOwn.status, 200);

  // RBAC: nenhum perfil não-gestão consegue alterar Pricing em lote/reajuste/parâmetros
  for (const perfil of ['coordenacao', 'estoque', 'vendas', 'personalizacao', 'montagem', 'motorista']) {
    const rReaj = await req('POST', '/api/pricing/reajustar', ck[perfil], { modo: 'percentual', percentual: 5, aplicar: false });
    assert.equal(rReaj.status, 403, `${perfil} não pode reajustar pricing`);
    const rPar = await req('POST', '/api/pricing/parametros', ck[perfil], { custo_m3: 190 });
    assert.equal(rPar.status, 403, `${perfil} não pode alterar custo_m3`);
  }
});
