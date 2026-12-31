// CRM OPERACIONAL (Fase 5 da reestruturação, 29/12/2026).
// Carteira (cada cliente tem uma vendedora), funil de oportunidades com próxima ação obrigatória,
// atividades, recompra calculada do histórico real de compras, rotina do dia e metas.
// Nada é importado de CRM externo nesta etapa.
import { Erro, params } from './util.js';
import { pode, registrar } from './acesso.js';
import { num, round2, hojeBR, somarDias, diasEntre } from './regras.js';

const limpo = (v) => {
  const s = String(v ?? '').trim();
  return s || null;
};

export const ETAPAS = ['novo_lead', 'tentativa_contato', 'contato_realizado', 'qualificado', 'orcamento_enviado', 'negociacao', 'ganha', 'perdida'];
export const CANAIS = ['ligacao', 'whatsapp', 'visita', 'email', 'balcao', 'outro'];
const MOTIVOS_PERDA = ['preco', 'prazo', 'concorrencia', 'falta_produto', 'sem_retorno', 'desistencia', 'outros'];

function exigirCrm(u) {
  if (!u?.gestao && !pode(u, 'crm')) throw new Erro(403, 'Sem acesso ao comercial.');
}
const veTodos = (u) => Boolean(u?.gestao || pode(u, 'metas'));

// ---------- recompra ----------
// Datas de compra do cliente: pedidos confirmados do Play OS + OS concluídas (histórico anterior ao pedido único).
async function datasDeCompra(env, clienteIds) {
  if (!clienteIds.length) return new Map();
  const ph = clienteIds.map(() => '?').join(',');
  const rows = (await env.DB.prepare(`
    SELECT cliente_id, d, valor FROM (
      SELECT cliente_id, date(COALESCE(confirmado_em, criado_em), '-3 hours') d, total valor FROM vendas WHERE status_comercial = 'confirmado' AND cliente_id IN (${ph})
      UNION ALL
      SELECT cliente_id, date(COALESCE(concluida_em, aberta_em), '-3 hours') d, 0 valor FROM ordens_servico WHERE status = 'concluida' AND venda_id IS NULL AND cliente_id IN (${ph})
    ) ORDER BY cliente_id, d`).bind(...clienteIds, ...clienteIds).all()).results || [];
  const mapa = new Map();
  for (const r of rows) {
    if (!r.d) continue;
    const l = mapa.get(r.cliente_id) || [];
    l.push({ d: r.d, valor: Number(r.valor || 0) });
    mapa.set(r.cliente_id, l);
  }
  return mapa;
}

// Frequência = mediana dos intervalos entre dias de compra distintos. Precisa de 2 compras para prever.
export function calcularRecompra(compras, p, hoje = hojeBR()) {
  const dias = [...new Set(compras.map((c) => c.d))].sort();
  if (!dias.length) return { situacao: 'sem_compra', ultima_compra: null, compras: 0 };
  const ultima = dias[dias.length - 1];
  const parado = diasEntre(ultima, hoje);
  const inativo = num(p.recompra_inativo_dias || 90);
  const base = { ultima_compra: ultima, compras: dias.length, dias_desde_ultima: parado };
  if (dias.length < 2) return { ...base, situacao: parado > inativo ? 'inativo' : 'primeira_compra', frequencia_dias: null, previsao: null };
  const intervalos = dias.slice(1).map((d, i) => diasEntre(dias[i], d)).sort((a, b) => a - b);
  const meio = Math.floor(intervalos.length / 2);
  const freq = intervalos.length % 2 ? intervalos[meio] : Math.round((intervalos[meio - 1] + intervalos[meio]) / 2);
  const previsao = somarDias(ultima, Math.max(1, freq));
  const antecedencia = num(p.recompra_antecedencia_dias || 3);
  const fator = num(p.recompra_esfriando_fator || 1.5);
  let situacao = 'em_dia';
  if (parado > inativo) situacao = 'inativo';
  else if (parado > freq * fator) situacao = 'esfriando';
  else if (diasEntre(hoje, previsao) <= antecedencia) situacao = 'hora_de_recomprar';
  return { ...base, situacao, frequencia_dias: freq, previsao };
}

// ---------- carteira ----------
export async function carteira(env, u, q = new URLSearchParams()) {
  exigirCrm(u);
  const where = [];
  const binds = [];
  const vend = q.get('vendedor_id');
  if (!veTodos(u)) { where.push('(c.vendedor_id = ? OR c.vendedor_id IS NULL)'); binds.push(u.id); }
  else if (vend === 'sem') where.push('c.vendedor_id IS NULL');
  else if (vend) { where.push('c.vendedor_id = ?'); binds.push(Number(vend)); }
  if (q.get('minha') === '1') { where.push('c.vendedor_id = ?'); binds.push(u.id); }
  const busca = limpo(q.get('q'));
  if (busca) { where.push('(c.nome LIKE ? OR c.telefone LIKE ? OR c.whatsapp LIKE ?)'); const l = `%${busca}%`; binds.push(l, l, l); }
  if (q.get('tipo')) { where.push('c.tipo = ?'); binds.push(q.get('tipo')); }
  const clientes = (await env.DB.prepare(`
    SELECT c.id, c.nome, c.tipo, c.segmento, c.tabela, c.bairro, c.cidade, c.telefone, c.whatsapp, c.vendedor_id, uv.nome vendedor_nome, c.bloqueado
    FROM clientes c LEFT JOIN usuarios uv ON uv.id = c.vendedor_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY c.nome LIMIT 1000`).bind(...binds).all()).results || [];
  const p = await params(env);
  const compras = await datasDeCompra(env, clientes.map((c) => c.id));
  const hoje = hojeBR();
  const umAno = somarDias(hoje, -365);
  const prox = (await env.DB.prepare(`
    SELECT cliente_id, MIN(retorno_em) retorno FROM crm_atividades WHERE retorno_em IS NOT NULL AND retorno_em >= date('now','-3 hours','-30 days') GROUP BY cliente_id`).all()).results || [];
  const proxMap = new Map(prox.map((r) => [r.cliente_id, r.retorno]));
  let lista = clientes.map((c) => {
    const cs = compras.get(c.id) || [];
    const rec = calcularRecompra(cs, p, hoje);
    return { ...c, ...rec, valor_12m: round2(cs.filter((x) => x.d >= umAno).reduce((s, x) => s + x.valor, 0)), proximo_contato: proxMap.get(c.id) || null };
  });
  const sit = q.get('situacao');
  if (sit) lista = lista.filter((c) => c.situacao === sit);
  const contagem = {};
  for (const c of lista) contagem[c.situacao] = (contagem[c.situacao] || 0) + 1;
  const ordem = { hora_de_recomprar: 0, esfriando: 1, em_dia: 2, primeira_compra: 3, inativo: 4, sem_compra: 5 };
  lista.sort((a, b) => (ordem[a.situacao] - ordem[b.situacao]) || String(a.previsao || '9').localeCompare(String(b.previsao || '9')) || a.nome.localeCompare(b.nome));
  return { clientes: lista.slice(0, Math.min(500, Number(q.get('limite') || 200))), contagem, total: lista.length };
}

// Cada cliente tem uma vendedora. A vendedora assume cliente sem dono; trocar de dono é da gestão.
export async function atribuirCliente(env, u, clienteId, b = {}) {
  exigirCrm(u);
  const c = await env.DB.prepare(`SELECT id, nome, vendedor_id FROM clientes WHERE id = ?`).bind(Number(clienteId)).first();
  if (!c) throw new Erro(404, 'Cliente não encontrado.');
  const novo = b.vendedor_id ? Number(b.vendedor_id) : u.id;
  if (!veTodos(u)) {
    if (novo !== u.id) throw new Erro(403, 'Só a gestão distribui a carteira.');
    if (c.vendedor_id && c.vendedor_id !== u.id) {
      await registrar(env, u.id, 'acesso_negado', `cliente #${c.id}`, 'Tentou assumir cliente de outra vendedora');
      throw new Erro(403, 'Este cliente já é de outra vendedora. Peça à gestão.');
    }
  }
  const pessoa = await env.DB.prepare(`SELECT id, ativo FROM usuarios WHERE id = ?`).bind(novo).first();
  if (!pessoa?.ativo) throw new Erro(400, 'Vendedora não encontrada ou inativa.');
  await env.DB.prepare(`UPDATE clientes SET vendedor_id = ? WHERE id = ?`).bind(novo, c.id).run();
  await registrar(env, u.id, 'carteira_atribuida', c.nome, `vendedor ${c.vendedor_id || '—'} → ${novo}`);
  return { ok: true };
}

// ---------- funil ----------
function validarProxima(b, etapa) {
  if (['ganha', 'perdida'].includes(etapa)) return { acao: null, em: null };
  const acao = limpo(b.proxima_acao);
  const em = limpo(b.proxima_acao_em);
  if (!acao || !em) throw new Erro(400, 'Toda oportunidade aberta precisa de próxima ação e data.');
  if (!/^\d{4}-\d{2}-\d{2}/.test(em)) throw new Erro(400, 'Data da próxima ação inválida.');
  return { acao, em: em.slice(0, 16) };
}

export async function criarOportunidade(env, u, b = {}) {
  exigirCrm(u);
  const clienteId = b.cliente_id ? Number(b.cliente_id) : null;
  if (!clienteId && !limpo(b.lead_nome)) throw new Erro(400, 'Informe o cliente ou o nome do contato.');
  if (!clienteId && !limpo(b.lead_telefone)) throw new Erro(400, 'Informe o telefone do contato.');
  if (clienteId) {
    const c = await env.DB.prepare(`SELECT id, vendedor_id FROM clientes WHERE id = ?`).bind(clienteId).first();
    if (!c) throw new Erro(404, 'Cliente não encontrado.');
    if (c.vendedor_id && c.vendedor_id !== u.id && !veTodos(u)) throw new Erro(403, 'Este cliente é da carteira de outra vendedora.');
  } else {
    // Evita lead repetido: mesmo telefone já aberto.
    const tel = String(b.lead_telefone).replace(/\D/g, '');
    const dup = await env.DB.prepare(`SELECT id FROM crm_oportunidades WHERE etapa NOT IN ('ganha','perdida') AND replace(replace(replace(replace(COALESCE(lead_telefone,''),' ',''),'-',''),'(',''),')','') LIKE ?`).bind(`%${tel.slice(-8)}`).first('id');
    if (dup) throw new Erro(409, `Já existe uma oportunidade aberta com esse telefone (#${dup}).`);
  }
  const etapa = ETAPAS.includes(b.etapa) && !['ganha', 'perdida'].includes(b.etapa) ? b.etapa : 'novo_lead';
  const px = validarProxima(b, etapa);
  const r = await env.DB.prepare(`INSERT INTO crm_oportunidades (cliente_id, lead_nome, lead_telefone, lead_origem, vendedor_id, etapa, valor_estimado, proxima_acao, proxima_acao_em) VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(clienteId, limpo(b.lead_nome), limpo(b.lead_telefone), limpo(b.lead_origem), veTodos(u) && b.vendedor_id ? Number(b.vendedor_id) : u.id, etapa, b.valor_estimado != null && b.valor_estimado !== '' ? round2(num(b.valor_estimado)) : null, px.acao, px.em).run();
  await registrar(env, u.id, 'oportunidade_criada', `op #${r.meta.last_row_id}`, limpo(b.lead_nome) || `cliente ${clienteId}`);
  return detalheOportunidade(env, u, r.meta.last_row_id);
}

async function carregarOp(env, u, id) {
  const o = await env.DB.prepare(`SELECT o.*, c.nome cliente_nome, uv.nome vendedor_nome FROM crm_oportunidades o LEFT JOIN clientes c ON c.id = o.cliente_id LEFT JOIN usuarios uv ON uv.id = o.vendedor_id WHERE o.id = ?`).bind(Number(id)).first();
  if (!o) throw new Erro(404, 'Oportunidade não encontrada.');
  if (!veTodos(u) && o.vendedor_id !== u.id) throw new Erro(403, 'Esta oportunidade é de outra vendedora.');
  return o;
}

export async function detalheOportunidade(env, u, id) {
  exigirCrm(u);
  const o = await carregarOp(env, u, id);
  const atividades = (await env.DB.prepare(`SELECT a.*, us.nome usuario_nome FROM crm_atividades a LEFT JOIN usuarios us ON us.id = a.usuario_id WHERE a.oportunidade_id = ? ORDER BY a.id DESC`).bind(o.id).all()).results || [];
  return { ...o, atividades };
}

export async function moverOportunidade(env, u, id, b = {}) {
  exigirCrm(u);
  const o = await carregarOp(env, u, id);
  if (['ganha', 'perdida'].includes(o.etapa) && !u.gestao) throw new Erro(409, 'Oportunidade já encerrada.');
  const etapa = ETAPAS.includes(b.etapa) ? b.etapa : o.etapa;
  let motivo = null;
  if (etapa === 'perdida') {
    motivo = MOTIVOS_PERDA.includes(b.motivo_perda) ? b.motivo_perda : null;
    if (!motivo) throw new Erro(400, 'Informe o motivo da perda.');
  }
  const px = validarProxima({ proxima_acao: b.proxima_acao ?? o.proxima_acao, proxima_acao_em: b.proxima_acao_em ?? o.proxima_acao_em }, etapa);
  await env.DB.prepare(`UPDATE crm_oportunidades SET etapa = ?, motivo_perda = ?, proxima_acao = ?, proxima_acao_em = ?, valor_estimado = COALESCE(?, valor_estimado), atualizado_em = datetime('now') WHERE id = ?`)
    .bind(etapa, motivo, px.acao, px.em, b.valor_estimado != null && b.valor_estimado !== '' ? round2(num(b.valor_estimado)) : null, o.id).run();
  if (etapa !== o.etapa) await registrar(env, u.id, 'oportunidade_etapa', `op #${o.id}`, `${o.etapa} → ${etapa}${motivo ? ` (${motivo})` : ''}`);
  return detalheOportunidade(env, u, o.id);
}

// Lead vira cliente sem redigitar (briefing 8.4 e cenário 42): nome e telefone vêm do lead; o cadastro único
// continua barrando CPF repetido e avisando telefone parecido. A oportunidade passa a apontar para o cliente.
export async function converterLead(env, u, id, b = {}) {
  exigirCrm(u);
  const o = await carregarOp(env, u, id);
  if (o.cliente_id) throw new Erro(409, 'Esta oportunidade já é de um cliente cadastrado.');
  const { salvarClienteCustodia } = await import('./clientes_custodia.js');
  const dados = { ...b, nome: limpo(b.nome) || o.lead_nome, whatsapp: limpo(b.whatsapp) || o.lead_telefone };
  const cli = await salvarClienteCustodia(env, u, null, dados);
  await env.DB.batch([
    env.DB.prepare(`UPDATE crm_oportunidades SET cliente_id = ?, atualizado_em = datetime('now') WHERE id = ? AND cliente_id IS NULL`).bind(cli.id, o.id),
    env.DB.prepare(`UPDATE clientes SET vendedor_id = COALESCE(vendedor_id, ?), origem = COALESCE(origem, ?) WHERE id = ?`).bind(o.vendedor_id || u.id, o.lead_origem || null, cli.id),
  ]);
  await registrar(env, u.id, 'lead_convertido', `op #${o.id}`, `cliente #${cli.id}`);
  const cliente = await env.DB.prepare(`SELECT id, nome, whatsapp FROM clientes WHERE id = ?`).bind(cli.id).first();
  return { cliente, oportunidade: await detalheOportunidade(env, u, o.id) };
}

export async function funil(env, u, q = new URLSearchParams()) {
  exigirCrm(u);
  const where = [];
  const binds = [];
  if (!veTodos(u) || q.get('minhas') === '1') { where.push('o.vendedor_id = ?'); binds.push(u.id); }
  else if (q.get('vendedor_id')) { where.push('o.vendedor_id = ?'); binds.push(Number(q.get('vendedor_id'))); }
  const desde = limpo(q.get('desde')) || somarDias(hojeBR(), -90);
  where.push(`(o.etapa NOT IN ('ganha','perdida') OR date(o.atualizado_em) >= ?)`); binds.push(desde);
  const rows = (await env.DB.prepare(`SELECT o.*, c.nome cliente_nome, uv.nome vendedor_nome FROM crm_oportunidades o LEFT JOIN clientes c ON c.id = o.cliente_id LEFT JOIN usuarios uv ON uv.id = o.vendedor_id WHERE ${where.join(' AND ')} ORDER BY COALESCE(o.proxima_acao_em, '9999'), o.id`).bind(...binds).all()).results || [];
  const hoje = hojeBR();
  const colunas = ETAPAS.map((e) => {
    const ops = rows.filter((o) => o.etapa === e).map((o) => ({ ...o, atrasada: Boolean(o.proxima_acao_em && o.proxima_acao_em.slice(0, 10) < hoje && !['ganha', 'perdida'].includes(o.etapa)) }));
    return { etapa: e, quantidade: ops.length, valor: round2(ops.reduce((s, o) => s + Number(o.valor_estimado || 0), 0)), oportunidades: ops };
  });
  const ganhas = colunas.find((c) => c.etapa === 'ganha').quantidade;
  const perdidas = colunas.find((c) => c.etapa === 'perdida').quantidade;
  const motivos = {};
  for (const o of rows.filter((x) => x.etapa === 'perdida')) motivos[o.motivo_perda] = (motivos[o.motivo_perda] || 0) + 1;
  return { colunas, conversao_pct: ganhas + perdidas ? round2((ganhas / (ganhas + perdidas)) * 100) : null, motivos_perda: motivos, desde };
}

// ---------- atividades ----------
export async function registrarAtividade(env, u, b = {}) {
  exigirCrm(u);
  const canal = CANAIS.includes(b.canal) ? b.canal : null;
  if (!canal) throw new Erro(400, 'Informe como foi o contato (ligação, WhatsApp, visita…).');
  const clienteId = b.cliente_id ? Number(b.cliente_id) : null;
  const opId = b.oportunidade_id ? Number(b.oportunidade_id) : null;
  if (!clienteId && !opId) throw new Erro(400, 'Informe o cliente ou a oportunidade.');
  if (opId) await carregarOp(env, u, opId);
  const r = await env.DB.prepare(`INSERT INTO crm_atividades (cliente_id, oportunidade_id, canal, resultado, obs, retorno_em, usuario_id) VALUES (?,?,?,?,?,?,?)`)
    .bind(clienteId, opId, canal, limpo(b.resultado), limpo(b.obs), limpo(b.retorno_em), u.id).run();
  // Atividade na oportunidade atualiza a próxima ação (nunca fica sem).
  if (opId && limpo(b.retorno_em)) {
    await env.DB.prepare(`UPDATE crm_oportunidades SET proxima_acao = COALESCE(?, proxima_acao), proxima_acao_em = ?, etapa = CASE WHEN etapa = 'novo_lead' THEN 'tentativa_contato' ELSE etapa END, atualizado_em = datetime('now') WHERE id = ?`)
      .bind(limpo(b.proxima_acao) || limpo(b.resultado), limpo(b.retorno_em), opId).run();
  }
  return { ok: true, id: r.meta.last_row_id };
}

// ---------- rotina do dia ----------
export async function rotina(env, u) {
  exigirCrm(u);
  const hoje = hojeBR();
  // A vendedora vê os seus e os que ainda não têm vendedora; a gestão vê todos. Cliente sem dona não pode ficar esquecido.
  const cart = await carteira(env, u, new URLSearchParams('limite=500'));
  const recompras = cart.clientes.filter((c) => c.situacao === 'hora_de_recomprar');
  const esfriando = cart.clientes.filter((c) => c.situacao === 'esfriando').slice(0, 20);
  const followups = (await env.DB.prepare(`SELECT o.*, c.nome cliente_nome FROM crm_oportunidades o LEFT JOIN clientes c ON c.id = o.cliente_id WHERE o.vendedor_id = ? AND o.etapa NOT IN ('ganha','perdida') AND date(o.proxima_acao_em) <= ? ORDER BY o.proxima_acao_em`).bind(u.id, hoje).all()).results || [];
  const orcamentos = (await env.DB.prepare(`SELECT v.id, v.numero, v.total, v.criado_em, v.validade_orcamento, c.nome cliente_nome FROM vendas v JOIN clientes c ON c.id = v.cliente_id WHERE v.vendedor_id = ? AND v.status_comercial IN ('orcamento','enviado') AND date(v.criado_em, '-3 hours') <= date(?, '-2 days') ORDER BY v.id`).bind(u.id, hoje).all()).results || [];
  const contratos = (await env.DB.prepare(`SELECT t.id, t.titulo, t.venda_id, c.nome cliente_nome FROM tarefas t JOIN vendas v ON v.id = t.venda_id JOIN clientes c ON c.id = v.cliente_id WHERE t.setor = 'contrato' AND t.status IN ('pendente','em_andamento','aguardando') AND (t.responsavel_id = ? OR v.vendedor_id = ?)`).bind(u.id, u.id).all()).results || [];
  const meta = await progressoMetas(env, u, new URLSearchParams(`usuario_id=${u.id}`));
  return { data: hoje, recompras, esfriando, followups, orcamentos_sem_resposta: orcamentos, contratos_para_assinar: contratos, meta: meta.metas[0] || null, carteira: cart.contagem };
}

// ---------- metas ----------
export async function salvarMeta(env, u, b = {}) {
  if (!u?.gestao && !pode(u, 'metas')) throw new Erro(403, 'Só a gestão define metas.');
  const mes = limpo(b.mes);
  if (!mes || !/^\d{4}-\d{2}$/.test(mes)) throw new Erro(400, 'Informe o mês (AAAA-MM).');
  const valor = round2(num(b.valor));
  if (!(valor > 0)) throw new Erro(400, 'Informe o valor da meta.');
  const cat = ['total', 'gas', 'decoracao', 'produtos', 'novos_clientes', 'pedidos'].includes(b.categoria) ? b.categoria : 'total';
  await env.DB.prepare(`INSERT INTO metas (mes, usuario_id, categoria, valor) VALUES (?,?,?,?) ON CONFLICT(mes, usuario_id, categoria) DO UPDATE SET valor = excluded.valor`)
    .bind(mes, b.usuario_id ? Number(b.usuario_id) : null, cat, valor).run();
  await registrar(env, u.id, 'meta_salva', `${mes} ${cat}`, `${b.usuario_id || 'empresa'}: ${valor}`);
  return progressoMetas(env, u, new URLSearchParams(`mes=${mes}`));
}

export async function progressoMetas(env, u, q = new URLSearchParams()) {
  exigirCrm(u);
  const mes = limpo(q.get('mes')) || hojeBR().slice(0, 7);
  const where = ['m.mes = ?'];
  const binds = [mes];
  if (!veTodos(u)) { where.push('(m.usuario_id = ? OR m.usuario_id IS NULL)'); binds.push(u.id); }
  else if (q.get('usuario_id')) { where.push('m.usuario_id = ?'); binds.push(Number(q.get('usuario_id'))); }
  const metas = (await env.DB.prepare(`SELECT m.*, us.nome usuario_nome FROM metas m LEFT JOIN usuarios us ON us.id = m.usuario_id WHERE ${where.join(' AND ')} ORDER BY m.usuario_id IS NULL, us.nome`).bind(...binds).all()).results || [];
  const out = [];
  const diasMes = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).getUTCDate();
  const hoje = hojeBR();
  const diaHoje = hoje.slice(0, 7) === mes ? Number(hoje.slice(8, 10)) : (hoje.slice(0, 7) > mes ? diasMes : 0);
  for (const m of metas) {
    const filtroV = m.usuario_id ? 'AND v.vendedor_id = ?' : '';
    const bv = m.usuario_id ? [m.usuario_id] : [];
    let realizado = 0;
    if (m.categoria === 'pedidos') {
      realizado = await env.DB.prepare(`SELECT COUNT(*) n FROM vendas v WHERE v.status_comercial = 'confirmado' AND substr(date(COALESCE(v.confirmado_em, v.criado_em), '-3 hours'), 1, 7) = ? ${filtroV}`).bind(mes, ...bv).first('n');
    } else if (m.categoria === 'novos_clientes') {
      realizado = await env.DB.prepare(`SELECT COUNT(DISTINCT v.cliente_id) n FROM vendas v WHERE v.status_comercial = 'confirmado' AND substr(date(COALESCE(v.confirmado_em, v.criado_em), '-3 hours'), 1, 7) = ? ${filtroV}
        AND NOT EXISTS (SELECT 1 FROM vendas v2 WHERE v2.cliente_id = v.cliente_id AND v2.status_comercial = 'confirmado' AND v2.id < v.id)`).bind(mes, ...bv).first('n');
    } else {
      const tipos = { gas: "('gas')", decoracao: "('decoracao','balao_cheio','personalizacao','montagem')", produtos: "('produto')" }[m.categoria];
      realizado = await env.DB.prepare(`SELECT COALESCE(SUM(vi.total),0) t FROM venda_itens vi JOIN vendas v ON v.id = vi.venda_id WHERE v.status_comercial = 'confirmado' AND vi.status = 'ativo' AND substr(date(COALESCE(v.confirmado_em, v.criado_em), '-3 hours'), 1, 7) = ? ${tipos ? `AND vi.tipo IN ${tipos}` : ''} ${filtroV}`).bind(mes, ...bv).first('t');
    }
    realizado = round2(Number(realizado || 0));
    const projecao = diaHoje > 0 ? round2((realizado / diaHoje) * diasMes) : null;
    out.push({ ...m, realizado, pct: round2((realizado / Number(m.valor)) * 100), projecao, origem: 'Pedidos confirmados no Play OS (não inclui vendas feitas fora dele).' });
  }
  return { mes, metas: out };
}
