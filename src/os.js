// Ordens de Serviço (OS-00001), TMA & SLA em horas úteis, Caça-cilindros e Central "Hoje" (06/12/2026).
import { Erro, params } from './util.js';
import { registrar, pode } from './acesso.js';
import {
  hojeBR, somarDias, diasEntre, num, round2,
  prazoComodato, contaCorrenteDiaria, horasUteisEntre, parseTsUtc, situacaoTeste,
  SQL_FILTRO_COMODATOS_PENDENTES,
} from './regras.js';
import * as Ctr from './contratos.js';
import { regrasRota, checklistOS, agoraLocal, proximaJanela, nomeJanela } from './regras_rota.js';

export const CANAIS_TENTATIVA = ['whatsapp', 'ligacao', 'visita', 'outro'];
export const RESULTADOS_TENTATIVA = [
  'sem_resposta', 'vai_devolver', 'retirada_agendada', 'pediu_prazo',
  'nao_esta_com_cliente', 'recusou', 'encontrado', 'outro',
];

function limpo(s) {
  const t = String(s ?? '').trim();
  return t || null;
}

function agoraUtcSql(agoraIso = null) {
  if (agoraIso) return String(agoraIso).replace('T', ' ').replace('Z', '').slice(0, 19);
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function proximoDiaUtil(hoje) {
  let d = somarDias(hoje, 1);
  const [a, m, dia] = d.split('-').map(Number);
  const dow = new Date(Date.UTC(a, m - 1, dia)).getUTCDay();
  if (dow === 6) d = somarDias(d, 2);
  else if (dow === 0) d = somarDias(d, 1);
  return d;
}

// ---------- 5.0 FLUXO DA ROTA (14/12/2026): eventos, prontidão e status da OS com vários itens ----------
export async function registrarEventoOS(env, osId, acao, detalhe = null, usuarioId = null) {
  const txt = detalhe == null ? null : (typeof detalhe === 'string' ? detalhe : JSON.stringify(detalhe));
  await env.DB.prepare(`INSERT INTO os_eventos (os_id, acao, detalhe, usuario_id) VALUES (?,?,?,?)`)
    .bind(Number(osId), acao, txt, usuarioId || null).run();
}

// O pedido está pronto para sair? (nota, separação e contrato — REGRAS.md, seção 10)
// Em lote e com 1 só ida ao banco (db.batch conta como 1 consulta): a Cloudflare limita a 50 consultas
// por requisição no plano gratuito (1.000 no pago).
function pedacos(lista, n = 90) {
  const out = [];
  for (let i = 0; i < lista.length; i += n) out.push(lista.slice(i, i + n));
  return out;
}

export async function prontidaoEmLote(env, osRows, regras = null) {
  const mapa = new Map();
  if (!osRows?.length) return mapa;
  const r = regras || regrasRota(await params(env));
  const ids = [...new Set(osRows.map((o) => Number(o.id)))];
  const cliIds = [...new Set(osRows.map((o) => Number(o.cliente_id)).filter(Boolean))];
  const stmts = [];
  const chIds = pedacos(ids);
  for (const ch of chIds) {
    const ph = ch.map(() => '?').join(',');
    stmts.push(env.DB.prepare(`
      SELECT p.id, p.os_id, p.tipo, p.status, p.cilindro_entrega_id, p.cilindro_recolha_id, p.capacidade_solicitada, c.propriedade,
        c.codigo cil_codigo, c.localizacao cil_loc, c.condicao_op cil_cond
      FROM rotas_paradas p LEFT JOIN cilindros c ON c.id = p.cilindro_entrega_id
      WHERE p.os_id IN (${ph}) ORDER BY p.id
    `).bind(...ch));
    stmts.push(env.DB.prepare(`SELECT os_id, count(*) n FROM decor_cotacoes WHERE status NOT IN ('cancelada','perdida') AND os_id IN (${ph}) GROUP BY os_id`).bind(...ch));
  }
  const chCli = pedacos(cliIds);
  for (const ch of chCli) {
    stmts.push(env.DB.prepare(`SELECT DISTINCT cliente_id FROM contratos WHERE status NOT IN ('arquivado','cancelado') AND assinado_em IS NOT NULL AND cliente_id IN (${ch.map(() => '?').join(',')})`).bind(...ch));
  }
  const res = await env.DB.batch(stmts);
  const paradasPorOS = new Map();
  const decorPorOS = new Map();
  for (let i = 0; i < chIds.length; i++) {
    for (const p of (res[i * 2].results || [])) {
      if (!paradasPorOS.has(p.os_id)) paradasPorOS.set(p.os_id, []);
      paradasPorOS.get(p.os_id).push(p);
    }
    for (const d of (res[i * 2 + 1].results || [])) decorPorOS.set(Number(d.os_id), Number(d.n));
  }
  const comContrato = new Set();
  for (let j = 0; j < chCli.length; j++) for (const c of (res[chIds.length * 2 + j].results || [])) comContrato.add(Number(c.cliente_id));
  for (const os of osRows) {
    const paradas = (paradasPorOS.get(os.id) || []).filter((x) => x.status !== 'cancelado');
    const tipos = paradas.map((x) => (x.tipo === 'devolucao' ? 'retirada' : x.tipo));
    const decorQtd = decorPorOS.get(Number(os.id)) || 0;
    const temExtras = !!String(os.itens_texto || '').trim() || decorQtd > 0;
    const exigeContrato = paradas.some((x) => (x.tipo === 'entrega' || x.tipo === 'troca') && (!x.cilindro_entrega_id || !x.propriedade || x.propriedade === 'play'));
    const chk = checklistOS({
      tipos, tem_extras: temExtras, exige_contrato: exigeContrato, contrato_ok: comContrato.has(Number(os.cliente_id)),
      nota_status: os.nota_status, separado_em: os.separado_em,
    }, r);
    // Separado sem cilindro escolhido não sai: o motorista precisa saber qual cilindro levar.
    const semCilindro = paradas.some((x) => (x.tipo === 'entrega' || x.tipo === 'troca') && !x.cilindro_entrega_id && x.status !== 'concluido');
    // O cilindro separado precisa continuar na Play (ou no caminhão) e cheio; senão o motorista descobre na porta do cliente (RT-02).
    const cilindroSumiu = paradas.some((x) => (x.tipo === 'entrega' || x.tipo === 'troca') && x.cilindro_entrega_id && x.status !== 'concluido'
      && ((x.cil_loc && !['na_play', 'em_transporte'].includes(x.cil_loc))
        || (x.cil_cond && (x.propriedade === 'play' || !x.propriedade ? x.cil_cond !== 'cheio' : !['cheio', 'parcial'].includes(x.cil_cond)))));
    if ((semCilindro || cilindroSumiu) && chk.separacao === 'ok') {
      chk.separacao = 'pendente';
      chk.faltando = [...chk.faltando.filter((f) => f !== 'separacao'), 'separacao'];
      chk.pronto = false;
    }
    mapa.set(Number(os.id), { ...chk, tipos, paradas, tem_extras: temExtras, decor_qtd: decorQtd });
  }
  return mapa;
}

export async function prontidaoOS(env, os, regras = null) {
  const m = await prontidaoEmLote(env, [os], regras);
  return m.get(Number(os.id));
}

// Status da OS a partir dos seus itens na rota (1 OS pode ter vários cilindros).
export async function sincronizarStatusOS(env, osId, u = null, motivo = null) {
  const ps = (await env.DB.prepare(`SELECT status FROM rotas_paradas WHERE os_id = ?`).bind(Number(osId)).all()).results || [];
  if (!ps.length) return null;
  const ativos = ps.filter((x) => x.status !== 'cancelado');
  let novo;
  if (!ativos.length) novo = 'cancelada';
  else if (ativos.every((x) => x.status === 'concluido')) novo = 'concluida';
  else if (ativos.some((x) => x.status === 'em_rota')) novo = 'em_rota';
  else novo = 'aberta';
  if (novo === 'em_rota') {
    await env.DB.prepare(`UPDATE ordens_servico SET status = 'em_rota', saiu_em = COALESCE(saiu_em, datetime('now')) WHERE id = ?`).bind(osId).run();
  } else if (novo === 'concluida') {
    await env.DB.prepare(`UPDATE ordens_servico SET status = 'concluida', concluida_em = COALESCE(concluida_em, datetime('now')), concluida_por = COALESCE(concluida_por, ?) WHERE id = ?`).bind(u?.id || null, osId).run();
  } else if (novo === 'cancelada') {
    await env.DB.prepare(`UPDATE ordens_servico SET status = 'cancelada', cancelada_em = COALESCE(cancelada_em, datetime('now')), motivo_cancelamento = COALESCE(?, motivo_cancelamento) WHERE id = ?`).bind(motivo || null, osId).run();
  } else {
    await env.DB.prepare(`UPDATE ordens_servico SET status = 'aberta' WHERE id = ?`).bind(osId).run();
  }
  return novo;
}

// Pedido do fluxo que não foi atendido na rua volta para a próxima rota aberta, com o motivo.
export async function reprogramarOSNaoAtendida(env, osId, motivo, u = null, opc = {}) {
  const os = await env.DB.prepare(`SELECT * FROM ordens_servico WHERE id = ?`).bind(Number(osId)).first();
  if (!os || !os.fluxo || os.status !== 'aberta') return null;
  const regras = regrasRota(await params(env));
  const agora = opc.agora || agoraLocal();
  const prox = proximaJanela(agora, regras);
  await env.DB.batch([
    env.DB.prepare(`UPDATE ordens_servico SET data_prevista = ?, turno = ?, cortes_perdidos = cortes_perdidos + 1, ultimo_corte_em = datetime('now'), ultimo_corte_motivo = ? WHERE id = ?`)
      .bind(prox.data, prox.turno, `não atendida: ${motivo || 'sem motivo'}`, os.id),
    env.DB.prepare(`UPDATE rotas_paradas SET data_programada = ? WHERE os_id = ? AND status IN ('pendente','programado','reagendado','frustrado')`).bind(prox.data, os.id),
  ]);
  await registrarEventoOS(env, os.id, 'nao_atendida', { motivo, para: prox, de: { data: os.data_prevista, turno: os.turno } }, u?.id);
  return { ...prox, nome: nomeJanela(prox.data, prox.turno, agora) };
}

// ---------- 5.1 ORDENS DE SERVIÇO ----------
export async function criarOS(env, d) {
  const tipo = ['entrega', 'troca', 'retirada'].includes(d.tipo) ? d.tipo : 'entrega';
  const canal = d.canal === 'rota' ? 'rota' : 'balcao';
  const status = ['aberta', 'em_rota', 'concluida', 'cancelada'].includes(d.status) ? d.status : 'aberta';
  const tmpNum = `TMP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const abertaEm = d.aberta_em || agoraUtcSql();
  const r = await env.DB.prepare(`
    INSERT INTO ordens_servico (
      numero, tipo, canal, status, cliente_id, pedido_gestor, parada_id,
      aberta_em, saiu_em, concluida_em, cancelada_em, motivo_cancelamento,
      aberta_por, concluida_por, obs
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    tmpNum, tipo, canal, status, d.cliente_id || null, limpo(d.pedido_gestor), d.parada_id || null,
    abertaEm, d.saiu_em || null, d.concluida_em || null, d.cancelada_em || null, limpo(d.motivo_cancelamento),
    d.aberta_por || null, d.concluida_por || null, limpo(d.obs),
  ).run();
  const id = r.meta.last_row_id;
  const numero = `OS-${String(id).padStart(5, '0')}`;
  await env.DB.prepare(`UPDATE ordens_servico SET numero = ? WHERE id = ?`).bind(numero, id).run();
  return { id, numero, tipo, canal, status, pedido_gestor: limpo(d.pedido_gestor) };
}

export async function garantirOSParada(env, parada, u) {
  if (parada.os_id) {
    const os = await env.DB.prepare(`SELECT * FROM ordens_servico WHERE id = ?`).bind(parada.os_id).first();
    if (os) return os;
  }
  const tipo = parada.tipo === 'devolucao' ? 'retirada' : (['entrega', 'troca', 'retirada'].includes(parada.tipo) ? parada.tipo : 'entrega');
  const statusOs = parada.status === 'em_rota' ? 'em_rota' : parada.status === 'concluido' ? 'concluida' : parada.status === 'cancelado' ? 'cancelada' : 'aberta';
  const os = await criarOS(env, {
    tipo,
    canal: 'rota',
    status: statusOs,
    cliente_id: parada.cliente_id,
    pedido_gestor: parada.pedido_gestor || null,
    parada_id: parada.id,
    aberta_em: parada.criado_em || agoraUtcSql(),
    saiu_em: parada.saiu_em || null,
    concluida_em: parada.concluido_em || null,
    aberta_por: parada.criado_por || u?.id || null,
    concluida_por: parada.concluido_por || null,
    obs: parada.obs || null,
  });
  await env.DB.prepare(`UPDATE rotas_paradas SET os_id = ? WHERE id = ?`).bind(os.id, parada.id).run();
  return await env.DB.prepare(`SELECT * FROM ordens_servico WHERE id = ?`).bind(os.id).first();
}

export async function listarOS(env, u, q = null) {
  const st = String(q?.get('status') || 'todas').trim();
  const tipo = String(q?.get('tipo') || '').trim();
  const canal = String(q?.get('canal') || '').trim();
  const busca = String(q?.get('q') || '').trim().toLowerCase();

  const where = ['1=1'];
  const bind = [];
  if (st === 'abertas') where.push(`o.status IN ('aberta','em_rota')`);
  else if (st === 'concluidas') where.push(`o.status = 'concluida'`);
  else if (st === 'canceladas') where.push(`o.status = 'cancelada'`);
  else if (['aberta', 'em_rota', 'concluida', 'cancelada'].includes(st)) { where.push(`o.status = ?`); bind.push(st); }
  if (['entrega', 'troca', 'retirada'].includes(tipo)) { where.push(`o.tipo = ?`); bind.push(tipo); }
  if (['balcao', 'rota'].includes(canal)) { where.push(`o.canal = ?`); bind.push(canal); }

  const rows = (await env.DB.prepare(`
    SELECT o.*, cl.nome cliente_nome, cl.whatsapp cliente_whatsapp, cl.telefone cliente_telefone,
      ua.nome aberta_por_nome, uc.nome concluida_por_nome,
      rp.status parada_status, rp.data_programada, rp.evidencia parada_evidencia,
      CASE WHEN rp.foto_comprovante IS NOT NULL AND rp.foto_comprovante != '' THEN 1 ELSE 0 END tem_foto_comprovante,
      ce.codigo parada_cil_entrega, cr.codigo parada_cil_recolha
    FROM ordens_servico o
    LEFT JOIN clientes cl ON cl.id = o.cliente_id
    LEFT JOIN usuarios ua ON ua.id = o.aberta_por
    LEFT JOIN usuarios uc ON uc.id = o.concluida_por
    LEFT JOIN rotas_paradas rp ON rp.id = o.parada_id
    LEFT JOIN cilindros ce ON ce.id = rp.cilindro_entrega_id
    LEFT JOIN cilindros cr ON cr.id = rp.cilindro_recolha_id
    WHERE ${where.join(' AND ')}
    ORDER BY o.id DESC LIMIT 300
  `).bind(...bind).all()).results;

  // Anexa códigos de cilindros das operações vinculadas à OS
  const opsRows = rows.length ? (await env.DB.prepare(`
    SELECT op.os_id, cs.codigo sai, cr.codigo ret
    FROM cilindro_operacoes op
    LEFT JOIN cilindros cs ON cs.id = op.cilindro_saida_id
    LEFT JOIN cilindros cr ON cr.id = op.cilindro_retorno_id
    WHERE op.os_id IS NOT NULL
  `).all()).results : [];
  const cilsPorOs = new Map();
  for (const op of opsRows) {
    const set = cilsPorOs.get(op.os_id) || new Set();
    if (op.sai) set.add(op.sai);
    if (op.ret) set.add(op.ret);
    cilsPorOs.set(op.os_id, set);
  }

  let itens = rows.map((r) => {
    const cils = new Set([...(cilsPorOs.get(r.id) || [])]);
    if (r.parada_cil_entrega) cils.add(r.parada_cil_entrega);
    if (r.parada_cil_recolha) cils.add(r.parada_cil_recolha);
    return { ...r, cilindros: [...cils] };
  });

  if (busca) {
    itens = itens.filter((x) => {
      const txt = `${x.numero} ${x.pedido_gestor || ''} ${x.cliente_nome || ''} ${x.cilindros.join(' ')} ${x.obs || ''}`.toLowerCase();
      return txt.includes(busca);
    });
  }

  const contRows = (await env.DB.prepare(`
    SELECT status, count(*) n FROM ordens_servico GROUP BY status
  `).all()).results || [];
  const porSt = Object.fromEntries(contRows.map((x) => [x.status, Number(x.n) || 0]));
  const cont = {
    abertas: (porSt.aberta || 0) + (porSt.em_rota || 0),
    concluidas: porSt.concluida || 0,
    canceladas: porSt.cancelada || 0,
    total: contRows.reduce((s, x) => s + (Number(x.n) || 0), 0),
  };
  return { itens, contadores: cont };
}

// ---------- 5.2 TMA E SLA EM HORAS ÚTEIS ----------
export async function indicadoresOS(env, u, q = null, opc = {}) {
  const agoraIso = agoraUtcSql(opc.agoraIso);
  const hoje = opc.hoje || hojeBR(Date.parse(agoraIso.replace(' ', 'T') + 'Z'));
  const de = limpo(q?.get('de')) || somarDias(hoje, -30);
  const ate = limpo(q?.get('ate')) || hoje;

  const p = await params(env);
  const metaEntrega = num(p.sla_entrega_horas) > 0 ? num(p.sla_entrega_horas) : 24;
  const metaRetirada = num(p.sla_retirada_horas) > 0 ? num(p.sla_retirada_horas) : 48;

  const [osConcRes, osAbRes, comRecRes] = await env.DB.batch([
    env.DB.prepare(`
      SELECT o.*, cl.nome cliente_nome
      FROM ordens_servico o
      LEFT JOIN clientes cl ON cl.id = o.cliente_id
      WHERE o.status = 'concluida' AND substr(datetime(o.concluida_em, '-3 hours'), 1, 10) BETWEEN ? AND ?
      ORDER BY o.concluida_em DESC
    `).bind(de, ate),
    env.DB.prepare(`
      SELECT o.*, cl.nome cliente_nome, rp.motorista_id, mot.nome motorista_nome
      FROM ordens_servico o
      LEFT JOIN clientes cl ON cl.id = o.cliente_id
      LEFT JOIN rotas_paradas rp ON rp.id = o.parada_id
      LEFT JOIN usuarios mot ON mot.id = rp.motorista_id
      WHERE o.canal = 'rota' AND o.status IN ('aberta','em_rota')
      ORDER BY o.aberta_em ASC
    `),
    env.DB.prepare(`
      SELECT k.id, k.entregue_em, k.dias_livres, k.prorrogacao_dias, k.recolhido_em, k.devolvido_em
      FROM comodatos k
      WHERE COALESCE(k.recolhido_em, k.devolvido_em) BETWEEN ? AND ?
    `).bind(de, ate),
  ]);

  const concluidas = osConcRes.results || [];
  const abertas = osAbRes.results || [];

  const tmaPorTipo = { entrega: [], troca: [], retirada: [] };
  const tmaTodos = [];
  const entHoras = [];
  let entNoPrazo = 0;
  const retHoras = [];
  let retNoPrazo = 0;
  let balcaoQtd = 0;
  const foraDoPrazo = [];
  const porDia = new Map();

  for (const o of concluidas) {
    if (o.canal === 'balcao') {
      balcaoQtd++;
      continue;
    }
    const tsConc = parseTsUtc(o.concluida_em);
    const diaRef = Number.isFinite(tsConc) ? hojeBR(tsConc) : String(o.concluida_em || '').slice(0, 10);
    const dRec = porDia.get(diaRef) || { data: diaRef, entregas: 0, trocas: 0, retiradas: 0, no_prazo: 0, fora_prazo: 0 };

    if (o.saiu_em && o.concluida_em) {
      const hTma = horasUteisEntre(o.saiu_em, o.concluida_em);
      tmaTodos.push(hTma);
      if (tmaPorTipo[o.tipo]) tmaPorTipo[o.tipo].push(hTma);
    }

    const hSla = horasUteisEntre(o.aberta_em, o.concluida_em);
    if (o.tipo === 'entrega' || o.tipo === 'troca') {
      entHoras.push(hSla);
      if (o.tipo === 'entrega') dRec.entregas++; else dRec.trocas++;
      if (hSla <= metaEntrega) { entNoPrazo++; dRec.no_prazo++; }
      else {
        dRec.fora_prazo++;
        foraDoPrazo.push({ ...o, horas_uteis: hSla, meta_horas: metaEntrega });
      }
    } else if (o.tipo === 'retirada') {
      retHoras.push(hSla);
      dRec.retiradas++;
      if (hSla <= metaRetirada) { retNoPrazo++; dRec.no_prazo++; }
      else {
        dRec.fora_prazo++;
        foraDoPrazo.push({ ...o, horas_uteis: hSla, meta_horas: metaRetirada });
      }
    }
    porDia.set(diaRef, dRec);
  }

  const media = (arr) => arr.length ? round2(arr.reduce((s, x) => s + x, 0) / arr.length) : 0;

  const abertasAtrasadas = [];
  for (const o of abertas) {
    const meta = o.tipo === 'retirada' ? metaRetirada : metaEntrega;
    const h = horasUteisEntre(o.aberta_em, agoraIso);
    if (h > meta) {
      abertasAtrasadas.push({ ...o, horas_uteis: h, meta_horas: meta, excesso_horas: round2(h - meta) });
    }
  }

  // Devolução no prazo (cilindros recolhidos no período)
  const comsRec = comRecRes.results || [];
  let devNoPrazo = 0;
  const diasAtrasados = [];
  for (const k of comsRec) {
    const lim = prazoComodato(k);
    const fim = k.recolhido_em || k.devolvido_em;
    const atr = Math.max(0, diasEntre(lim, fim));
    if (atr === 0) devNoPrazo++;
    else diasAtrasados.push(atr);
  }

  return {
    periodo: { de, ate },
    metas: { sla_entrega_horas: metaEntrega, sla_retirada_horas: metaRetirada },
    tma: {
      quantidade: tmaTodos.length,
      media_horas: media(tmaTodos),
      por_tipo: {
        entrega: { quantidade: tmaPorTipo.entrega.length, media_horas: media(tmaPorTipo.entrega) },
        troca: { quantidade: tmaPorTipo.troca.length, media_horas: media(tmaPorTipo.troca) },
        retirada: { quantidade: tmaPorTipo.retirada.length, media_horas: media(tmaPorTipo.retirada) },
      },
    },
    sla_entrega: {
      quantidade: entHoras.length,
      no_prazo: entNoPrazo,
      pct: entHoras.length ? round2((entNoPrazo / entHoras.length) * 100) : 100,
      media_horas: media(entHoras),
      meta_horas: metaEntrega,
    },
    sla_retirada: {
      quantidade: retHoras.length,
      no_prazo: retNoPrazo,
      pct: retHoras.length ? round2((retNoPrazo / retHoras.length) * 100) : 100,
      media_horas: media(retHoras),
      meta_horas: metaRetirada,
    },
    balcao: { quantidade: balcaoQtd },
    devolucao_no_prazo: {
      total: comsRec.length,
      no_prazo: devNoPrazo,
      atrasados: diasAtrasados.length,
      pct: comsRec.length ? round2((devNoPrazo / comsRec.length) * 100) : 100,
      media_dias_atraso: media(diasAtrasados),
    },
    fora_do_prazo: foraDoPrazo,
    abertas_atrasadas: abertasAtrasadas,
    serie_por_dia: [...porDia.values()].sort((a, b) => a.data.localeCompare(b.data)),
  };
}

// ---------- 5.3 CAÇA-CILINDROS ----------
export async function cacaCilindros(env, u, q = null, opc = {}) {
  const agoraIso = agoraUtcSql(opc.agoraIso);
  const hoje = opc.hoje || hojeBR(Date.parse(agoraIso.replace(' ', 'T') + 'Z'));

  const [vencRes, perdRes, camRes, parRetRes, tentRes] = await env.DB.batch([
    env.DB.prepare(`
      SELECT k.*, c.codigo, c.tipo, c.localizacao, t.nome tipo_nome, t.m3,
        cl.nome cliente_nome, cl.whatsapp cliente_whatsapp, cl.telefone cliente_telefone
      FROM comodatos k
      JOIN cilindros c ON c.id = k.cilindro_id
      JOIN cilindro_tipos t ON t.codigo = c.tipo
      JOIN clientes cl ON cl.id = k.cliente_id
      WHERE k.status = 'aberto' AND k.recolhido_em IS NULL AND c.localizacao = 'no_cliente' AND c.condicao_op != 'baixado'
    `),
    env.DB.prepare(`
      SELECT c.id, c.codigo, c.tipo, c.localizacao, c.condicao_op, c.ultima_mov_em, c.criado_em, c.ultima_localizacao,
        t.nome tipo_nome, t.m3,
        (SELECT k.id FROM comodatos k WHERE k.cilindro_id = c.id ORDER BY k.id DESC LIMIT 1) ult_comodato_id
      FROM cilindros c
      JOIN cilindro_tipos t ON t.codigo = c.tipo
      WHERE (c.localizacao = 'desconhecida' OR c.condicao_op = 'extraviado') AND c.condicao_op != 'baixado'
      ORDER BY c.ultima_mov_em ASC
    `),
    env.DB.prepare(`
      SELECT c.id, c.codigo, c.tipo, c.localizacao, c.situacao_com, c.ultima_mov_em, c.cliente_id,
        t.nome tipo_nome, t.m3, cl.nome cliente_nome
      FROM cilindros c
      JOIN cilindro_tipos t ON t.codigo = c.tipo
      LEFT JOIN clientes cl ON cl.id = c.cliente_id
      WHERE c.localizacao = 'em_transporte' AND c.condicao_op != 'baixado'
    `),
    env.DB.prepare(`
      SELECT r.id parada_id, r.cilindro_recolha_id, r.cilindro_entrega_id, r.status, r.os_id, r.cliente_id,
        cl.nome cliente_nome, o.numero os_numero
      FROM rotas_paradas r
      LEFT JOIN ordens_servico o ON o.id = r.os_id
      LEFT JOIN clientes cl ON cl.id = r.cliente_id
      WHERE r.status IN ('pendente','programado','em_rota','reagendado')
    `),
    env.DB.prepare(`
      SELECT ct.*, u.nome usuario_nome
      FROM caca_tentativas ct
      LEFT JOIN usuarios u ON u.id = ct.usuario_id
      ORDER BY ct.id DESC
    `),
  ]);

  // Indexa tentativas por comodato_id e cilindro_id
  const tentPorCom = new Map();
  const tentPorCil = new Map();
  for (const t of (tentRes.results || [])) {
    if (t.comodato_id) {
      const arr = tentPorCom.get(t.comodato_id) || [];
      arr.push(t);
      tentPorCom.set(t.comodato_id, arr);
    }
    if (t.cilindro_id) {
      const arr = tentPorCil.get(t.cilindro_id) || [];
      arr.push(t);
      tentPorCil.set(t.cilindro_id, arr);
    }
  }

  const retAgendadaPorCil = new Map();
  const entParadaPorCil = new Map();
  for (const r of (parRetRes.results || [])) {
    if (r.cilindro_recolha_id) retAgendadaPorCil.set(r.cilindro_recolha_id, r);
    if (r.cilindro_entrega_id) entParadaPorCil.set(r.cilindro_entrega_id, r);
  }

  // 1) Vencidos
  const vencidos = [];
  for (const k of (vencRes.results || [])) {
    const cc = contaCorrenteDiaria(k, hoje);
    if (cc.diasAtraso <= 0) continue;
    const tents = tentPorCom.get(k.id) || tentPorCil.get(k.cilindro_id) || [];
    const par = retAgendadaPorCil.get(k.cilindro_id) || null;
    vencidos.push({
      comodato_id: k.id,
      cilindro_id: k.cilindro_id,
      codigo: k.codigo,
      tipo: k.tipo,
      tipo_nome: k.tipo_nome,
      m3: num(k.m3),
      cliente_id: k.cliente_id,
      cliente_nome: k.cliente_nome,
      whatsapp: k.cliente_whatsapp || k.cliente_telefone || '',
      entregue_em: k.entregue_em,
      limite: cc.limite,
      dias_atraso: cc.diasAtraso,
      saldo_diarias: cc.saldo,
      diaria_status: cc.status,
      tentativas_qtd: tents.length,
      ultima_tentativa: tents[0] || null,
      parada_retirada_id: par?.parada_id || null,
      os_retirada_agendada: par?.os_numero || null,
    });
  }
  vencidos.sort((a, b) => b.dias_atraso - a.dias_atraso || b.m3 - a.m3);

  // 2) Perdidos (com último cliente e saldo de diárias até o extravio, se houver)
  const perdRaw = perdRes.results || [];
  const ultComIds = [...new Set(perdRaw.map((p) => p.ult_comodato_id).filter(Boolean))];
  const comMap = new Map();
  if (ultComIds.length) {
    const cRows = (await env.DB.prepare(`
      SELECT k.*, cl.nome cliente_nome, cl.whatsapp cliente_whatsapp, cl.telefone cliente_telefone
      FROM comodatos k JOIN clientes cl ON cl.id = k.cliente_id
      WHERE k.id IN (${ultComIds.map(() => '?').join(',')})
    `).bind(...ultComIds).all()).results;
    for (const r of cRows) comMap.set(r.id, r);
  }
  const perdidos = perdRaw.map((p) => {
    const k = p.ult_comodato_id ? comMap.get(p.ult_comodato_id) : null;
    const cc = k ? contaCorrenteDiaria(k, hoje) : null;
    const refDt = String(p.ultima_mov_em || p.criado_em || hoje).slice(0, 10);
    const tents = tentPorCil.get(p.id) || (k ? tentPorCom.get(k.id) : null) || [];
    return {
      cilindro_id: p.id,
      codigo: p.codigo,
      tipo: p.tipo,
      tipo_nome: p.tipo_nome,
      m3: num(p.m3),
      condicao_op: p.condicao_op,
      ultima_localizacao: p.ultima_localizacao,
      dias_sem_noticia: Math.max(0, diasEntre(refDt, hoje)),
      comodato_id: k?.id || null,
      ultimo_cliente_id: k?.cliente_id || null,
      ultimo_cliente_nome: k?.cliente_nome || null,
      ultimo_cliente_whatsapp: k ? (k.cliente_whatsapp || k.cliente_telefone || '') : '',
      saldo_diarias: cc ? cc.saldo : 0,
      tentativas_qtd: tents.length,
      ultima_tentativa: tents[0] || null,
    };
  }).sort((a, b) => (b.ultimo_cliente_id ? 1 : 0) - (a.ultimo_cliente_id ? 1 : 0) || b.dias_sem_noticia - a.dias_sem_noticia);

  // 3) Parados no caminhão (> 24 horas úteis em transporte) — busca última operação em 1 query (sem N+1)
  const paradosCaminhao = [];
  const camAcima = (camRes.results || []).filter((c) => horasUteisEntre(c.ultima_mov_em, agoraIso) > 24);
  const ultOpPorCil = new Map();
  if (camAcima.length) {
    const ids = camAcima.map((c) => c.id);
    const ph = ids.map(() => '?').join(',');
    const opsCam = (await env.DB.prepare(`
      SELECT op.cilindro_retorno_id, op.cilindro_saida_id, op.cliente_id, cl.nome cliente_nome, op.os_id, o.numero os_numero
      FROM cilindro_operacoes op
      LEFT JOIN clientes cl ON cl.id = op.cliente_id
      LEFT JOIN ordens_servico o ON o.id = op.os_id
      WHERE op.cilindro_retorno_id IN (${ph}) OR op.cilindro_saida_id IN (${ph})
      ORDER BY op.id DESC
    `).bind(...ids, ...ids).all()).results || [];
    for (const op of opsCam) {
      if (op.cilindro_retorno_id && !ultOpPorCil.has(op.cilindro_retorno_id)) ultOpPorCil.set(op.cilindro_retorno_id, op);
      if (op.cilindro_saida_id && !ultOpPorCil.has(op.cilindro_saida_id)) ultOpPorCil.set(op.cilindro_saida_id, op);
    }
  }
  for (const c of camAcima) {
    const h = horasUteisEntre(c.ultima_mov_em, agoraIso);
    const voltando = c.situacao_com === 'aguardando_retirada';
    const par = voltando ? retAgendadaPorCil.get(c.id) : entParadaPorCil.get(c.id);
    const ultOp = ultOpPorCil.get(c.id) || null;
    const cliId = c.cliente_id || par?.cliente_id || ultOp?.cliente_id || null;
    const cliNome = c.cliente_nome || par?.cliente_nome || ultOp?.cliente_nome || null;
    const osId = par?.os_id || ultOp?.os_id || null;
    const osNum = par?.os_numero || ultOp?.os_numero || null;
    paradosCaminhao.push({
      cilindro_id: c.id,
      codigo: c.codigo,
      tipo: c.tipo,
      tipo_nome: c.tipo_nome,
      m3: num(c.m3),
      direcao: voltando ? 'voltando_sem_medir' : 'indo_entregar',
      horas_uteis: h,
      cliente_id: cliId,
      cliente_nome: cliNome,
      os_id: osId,
      os_numero: osNum,
      parada_id: par?.parada_id || null,
    });
  }
  paradosCaminhao.sort((a, b) => b.horas_uteis - a.horas_uteis);
  // Voltaram da rota há menos de 24h úteis: rotina do estoque (receber e medir). Acima disso vira alerta (parados_caminhao).
  const voltandoRecentes = (camRes.results || [])
    .filter((c) => c.situacao_com === 'aguardando_retirada' && horasUteisEntre(c.ultima_mov_em, agoraIso) <= 24)
    .map((c) => ({ cilindro_id: c.id, codigo: c.codigo, tipo_nome: c.tipo_nome, horas_uteis: horasUteisEntre(c.ultima_mov_em, agoraIso) }));

  return {
    vencidos,
    perdidos,
    parados_caminhao: paradosCaminhao,
    voltando_recentes: voltandoRecentes,
    resumo: {
      vencidos_qtd: vencidos.length,
      perdidos_qtd: perdidos.length,
      caminhao_qtd: paradosCaminhao.length,
      total_em_risco: vencidos.length + perdidos.length + paradosCaminhao.length,
      diarias_pendentes_valor: round2(vencidos.reduce((s, x) => s + x.saldo_diarias, 0) + perdidos.reduce((s, x) => s + x.saldo_diarias, 0)),
    },
  };
}

export async function registrarTentativaCaca(env, u, b = {}) {
  if (!u?.gestao && !pode(u, 'cobranca_diarias') && !pode(u, 'clientes') && !pode(u, 'operacoes') && !pode(u, 'logistica')) {
    await registrar(env, u?.id, 'acesso_negado', 'caca_tentativa', 'Sem permissão para registrar tentativa no Caça-cilindros');
    throw new Erro(403, 'Sem permissão para registrar tentativa de cobrança/contato.');
  }
  const canal = String(b.canal || '').trim();
  const resultado = String(b.resultado || '').trim();
  if (!CANAIS_TENTATIVA.includes(canal)) {
    throw new Erro(400, `Canal inválido. Escolha: ${CANAIS_TENTATIVA.join(', ')}.`);
  }
  if (!RESULTADOS_TENTATIVA.includes(resultado)) {
    throw new Erro(400, `Resultado inválido. Escolha: ${RESULTADOS_TENTATIVA.join(', ')}.`);
  }
  const clienteId = b.cliente_id ? Number(b.cliente_id) : null;
  const comodatoId = b.comodato_id ? Number(b.comodato_id) : null;
  const cilindroId = b.cilindro_id ? Number(b.cilindro_id) : null;
  if (!clienteId && !comodatoId && !cilindroId) {
    throw new Erro(400, 'Informe cliente, comodato ou cilindro para registrar a tentativa.');
  }
  const obs = limpo(b.obs);
  const r = await env.DB.prepare(`
    INSERT INTO caca_tentativas (cliente_id, comodato_id, cilindro_id, canal, resultado, obs, usuario_id)
    VALUES (?,?,?,?,?,?,?)
  `).bind(clienteId, comodatoId, cilindroId, canal, resultado, obs, u.id).run();
  await registrar(env, u.id, 'caca_tentativa', `tentativa #${r.meta.last_row_id}`, `${canal} · ${resultado}${obs ? ' · ' + obs : ''}`);
  return await env.DB.prepare(`SELECT * FROM caca_tentativas WHERE id = ?`).bind(r.meta.last_row_id).first();
}

// ---------- 5.4 TELA "HOJE" (CENTRAL INTELIGENTE POR DONO EM 3 NÍVEIS) ----------
function papelDaFuncao(funcao, gestao) {
  if (gestao || funcao === 'admin' || funcao === 'gestao') return 'gestao';
  if (funcao === 'estoque' || funcao === 'operacao') return 'estoque';
  if (funcao === 'motorista' || funcao === 'entrega') return 'motorista';
  if (funcao === 'coordenacao') return 'coordenacao';
  return 'vendas';
}

const ROTULO_PAPEL = {
  gestao: 'Gestão',
  estoque: 'Estoque',
  motorista: 'Motorista',
  coordenacao: 'Coordenação',
  vendas: 'Vendas',
};

export async function centralHoje(env, u, q = null, opc = {}) {
  const agoraIso = agoraUtcSql(opc.agoraIso);
  const hoje = opc.hoje || hojeBR(Date.parse(agoraIso.replace(' ', 'T') + 'Z'));
  const proxUtil = proximoDiaUtil(hoje);
  const ha30d = somarDias(hoje, -30);
  const ha7d = somarDias(hoje, -7);

  const [caca, indOs, lote] = await Promise.all([
    cacaCilindros(env, u, null, { agoraIso, hoje }),
    indicadoresOS(env, u, new URLSearchParams(`de=${ha30d}&ate=${hoje}`), { agoraIso, hoje }),
    env.DB.batch([
      env.DB.prepare(`SELECT id, nome, funcao, perfil FROM usuarios WHERE ativo = 1`),
      env.DB.prepare(`
        SELECT c.id, c.codigo, c.tipo, c.propriedade, c.validade_teste, c.localizacao, c.condicao_op, c.situacao_com, c.gas_m3, c.cliente_id, c.contrato_ativo_id,
          t.nome tipo_nome, t.m3, cl.nome cliente_nome, ct.codigo contrato_codigo, ct.assinado_em contrato_assinado_em
        FROM cilindros c
        JOIN cilindro_tipos t ON t.codigo = c.tipo
        LEFT JOIN clientes cl ON cl.id = c.cliente_id
        LEFT JOIN contratos ct ON ct.id = c.contrato_ativo_id
        WHERE c.condicao_op != 'baixado'
      `),
      env.DB.prepare(`
        SELECT DISTINCT c.tipo
        FROM cilindro_operacoes op
        JOIN cilindros c ON c.id = op.cilindro_saida_id
        WHERE op.tipo IN ('entrega','troca') AND op.status != 'cancelado' AND substr(datetime(op.em, '-3 hours'),1,10) >= ?
      `).bind(ha30d),
      env.DB.prepare(`
        SELECT k.*, c.codigo cilindro_codigo, c.localizacao cil_loc, c.condicao_op cil_cond,
          t.nome tipo_nome, cl.nome cliente_nome, cl.whatsapp cliente_whatsapp, cl.telefone cliente_telefone
        FROM comodatos k
        JOIN cilindros c ON c.id = k.cilindro_id
        JOIN cilindro_tipos t ON t.codigo = c.tipo
        JOIN clientes cl ON cl.id = k.cliente_id
        WHERE ${SQL_FILTRO_COMODATOS_PENDENTES}
      `),
      env.DB.prepare(`
        SELECT p.*, cl.nome cliente_nome, ct.codigo contrato_codigo, ci.codigo cilindro_codigo, us.nome solicitado_por_nome
        FROM prorrogacao_pedidos p
        LEFT JOIN clientes cl ON cl.id = p.cliente_id
        LEFT JOIN contratos ct ON ct.id = p.contrato_id
        LEFT JOIN comodatos k ON k.id = p.comodato_id
        LEFT JOIN cilindros ci ON ci.id = COALESCE(k.cilindro_id, ct.cilindro_id)
        LEFT JOIN usuarios us ON us.id = p.solicitado_por
        WHERE p.status = 'pendente'
        ORDER BY p.id ASC
      `),
      env.DB.prepare(`
        SELECT a.id, a.alvo, a.detalhe, a.em, u.nome usuario_nome
        FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id
        WHERE a.acao = 'acesso_negado' AND substr(datetime(a.em, '-3 hours'),1,10) >= ?
        ORDER BY a.id DESC LIMIT 20
      `).bind(ha7d),
      env.DB.prepare(`SELECT codigo, nome, m3 FROM cilindro_tipos WHERE COALESCE(ativo, 1) = 1 ORDER BY ordem`),
    ]),
  ]);

  // Exibe sempre a função (Gestão, Estoque, Motorista, Coordenação, Vendas) — nunca nomes de pessoas na fila operacional
  const nomeDono = (papel) => ROTULO_PAPEL[papel] || papel;

  const cils = lote[1].results || [];
  const tiposVendidos30d = new Set((lote[2].results || []).map((x) => x.tipo));
  const comsPend = lote[3].results || [];
  const prorrPeds = lote[4].results || [];
  const bloqueados = lote[5].results || [];
  const tiposLista = lote[6].results || [];

  // Cheios prontos (próprios da Play, disponíveis e com teste hidrostático em dia) e tamanhos em falta
  const prontosPorTipo = new Map();
  let cheiosProntosTotal = 0;
  for (const c of cils) {
    const ehPlay = !c.propriedade || c.propriedade === 'play';
    const testeOk = situacaoTeste(c.validade_teste, hoje) !== 'vencido';
    if (ehPlay && testeOk && c.localizacao === 'na_play' && c.condicao_op === 'cheio' && c.situacao_com === 'disponivel') {
      cheiosProntosTotal++;
      prontosPorTipo.set(c.tipo, (prontosPorTipo.get(c.tipo) || 0) + 1);
    }
  }
  const tamanhosEmFalta = tiposLista.filter((t) => tiposVendidos30d.has(t.codigo) && (prontosPorTipo.get(t.codigo) || 0) === 0);

  // Calcula diárias totais a receber (vencidos + devolvidos com atraso + extraviados)
  let diariasTotalReais = 0;
  const devolvidosComDiaria = [];
  const vencendoEmBreve = [];
  const extraviadosComId = new Set(caca.perdidos.map((p) => p.comodato_id).filter(Boolean));

  for (const k of comsPend) {
    const cc = contaCorrenteDiaria(k, hoje);
    if (cc.diasAtraso > 0 && cc.saldo > 0) {
      diariasTotalReais = round2(diariasTotalReais + cc.saldo);
      const ehDevolvido = (k.status === 'encerrado' || !!k.recolhido_em || !!k.devolvido_em)
        && !extraviadosComId.has(k.id)
        && k.cil_cond !== 'extraviado'
        && k.cil_loc !== 'desconhecida';
      if (ehDevolvido) {
        devolvidosComDiaria.push({ ...k, cc });
      }
    }
    if (k.status === 'aberto' && !k.recolhido_em && k.cil_loc === 'no_cliente' && cc.diasAtraso === 0 && cc.limite <= proxUtil) {
      vencendoEmBreve.push({ ...k, limite: cc.limite });
    }
  }

  const itens = [];
  const addItem = (it) => {
    itens.push({
      ...it,
      dono_nome: nomeDono(it.dono_papel),
      peso: round2((it.valor_reais || 0) + (it.dias || 0) * 50),
    });
  };

  // ===== NÍVEL 1: AGORA =====
  for (const o of (indOs.abertas_atrasadas || [])) {
    addItem({
      id: `os-atr-${o.id}`,
      nivel: 'agora',
      tipo: 'os_atrasada',
      dono_papel: 'motorista',
      titulo: `${o.numero} fora do prazo para ${o.cliente_nome || 'cliente'}`,
      detalhe: `${o.tipo} aberta há ${o.horas_uteis}h úteis (meta ${o.meta_horas}h)${o.pedido_gestor ? ` · pedido ${o.pedido_gestor}` : ''}`,
      dias: Math.ceil(o.horas_uteis / 24),
      valor_reais: 0,
      acao: 'abrir_rota',
      acao_label: 'Abrir rota',
      ref: { os_id: o.id, parada_id: o.parada_id },
    });
  }

  for (const c of caca.parados_caminhao) {
    const voltando = c.direcao === 'voltando_sem_medir';
    addItem({
      id: `cam-${c.cilindro_id}`,
      nivel: 'agora',
      tipo: 'parado_caminhao',
      dono_papel: voltando ? 'estoque' : 'motorista',
      titulo: `${c.codigo} (${c.tipo_nome}) no caminhão há ${c.horas_uteis}h úteis`,
      detalhe: voltando
        ? `Voltando de ${c.cliente_nome || 'cliente'} sem medição${c.os_numero ? ` · ${c.os_numero}` : ''}`
        : `Indo para ${c.cliente_nome || 'cliente'} sem confirmação${c.os_numero ? ` · ${c.os_numero}` : ''}`,
      dias: Math.ceil(c.horas_uteis / 24),
      valor_reais: 0,
      cilindro_codigo: c.codigo,
      acao: voltando ? 'receber_medir' : 'abrir_rota',
      acao_label: voltando ? 'Receber e medir' : 'Abrir rota',
      ref: { codigo: c.codigo, parada_id: c.parada_id, os_id: c.os_id },
    });
  }

  for (const c of (caca.voltando_recentes || [])) {
    addItem({
      id: `vol-${c.cilindro_id}`,
      nivel: 'hoje',
      tipo: 'receber_retorno',
      dono_papel: 'estoque',
      titulo: `${c.codigo} (${c.tipo_nome}) voltou da rota`,
      detalhe: 'Receber na Play e medir o manômetro (0 bar = vazio)',
      dias: 0,
      valor_reais: 0,
      cilindro_codigo: c.codigo,
      acao: 'receber_medir',
      acao_label: 'Receber e medir',
      ref: { codigo: c.codigo },
    });
  }

  for (const t of tamanhosEmFalta) {
    const ehGrande = Number(t.m3 || 0) >= 4;
    const m3Txt = Number(t.m3 || 0) > 0 ? `${String(Number(t.m3)).replace('.', ',')} m³ (${t.nome})` : t.nome;
    addItem({
      id: `falta-${t.codigo}`,
      nivel: 'agora',
      tipo: 'falta_produto',
      dono_papel: 'estoque',
      titulo: `Sem ${m3Txt} cheio para sair`,
      detalhe: `Tamanho teve saída nos últimos 30 dias e está zerado`,
      dias: 5,
      valor_reais: 300,
      acao: ehGrande ? 'carga_fornecedor' : 'encher',
      acao_label: ehGrande ? 'Registrar carga fornecedor' : 'Encher cilindro',
      ref: { tipo: t.codigo, m3: t.m3 },
    });
  }

  for (const c of cils) {
    if ((!c.propriedade || c.propriedade === 'play') && c.localizacao === 'no_cliente' && (!c.contrato_ativo_id || !c.contrato_assinado_em)) {
      addItem({
        id: `sem-ass-${c.id}`,
        nivel: 'agora',
        tipo: 'sem_assinatura',
        dono_papel: 'coordenacao',
        titulo: `${c.codigo} com ${c.cliente_nome || 'cliente'} sem contrato assinado`,
        detalhe: c.contrato_codigo ? `Contrato ${c.contrato_codigo} aguardando assinatura` : 'Sem contrato vinculado',
        dias: 10,
        valor_reais: 0,
        cilindro_codigo: c.codigo,
        acao: 'abrir_contrato',
        acao_label: 'Abrir contrato',
        ref: { contrato_id: c.contrato_ativo_id, codigo: c.codigo, cliente_id: c.cliente_id },
      });
    }
  }

  // Vencidos >= 15d sem retirada agendada vão para AGORA; demais vencidos agrupados por cliente vão para HOJE
  const vencCriticos = caca.vencidos.filter((v) => v.dias_atraso >= 15 && !v.os_retirada_agendada);
  const vencDemais = caca.vencidos.filter((v) => !(v.dias_atraso >= 15 && !v.os_retirada_agendada));

  for (const v of vencCriticos) {
    addItem({
      id: `venc-crit-${v.comodato_id}`,
      nivel: 'agora',
      tipo: 'vencido_critico',
      dono_papel: 'coordenacao',
      titulo: `${v.codigo} vencido há ${v.dias_atraso}d com ${v.cliente_nome}`,
      detalhe: `Sem retirada agendada · saldo R$ ${v.saldo_diarias.toFixed(2).replace('.', ',')}`,
      dias: v.dias_atraso,
      valor_reais: v.saldo_diarias,
      cilindro_codigo: v.codigo,
      acao: 'agendar_retirada',
      acao_label: 'Agendar retirada',
      ref: { comodato_id: v.comodato_id, cliente_id: v.cliente_id, cliente_nome: v.cliente_nome, codigo: v.codigo, whatsapp: v.whatsapp },
    });
  }

  // ===== NÍVEL 2: HOJE =====
  // Vencidos restantes agrupados por cliente + dono (com retirada agendada -> motorista; sem -> coordenação)
  const gruposVenc = new Map();
  for (const v of vencDemais) {
    const papel = v.os_retirada_agendada ? 'motorista' : 'coordenacao';
    const chave = `${papel}:${v.cliente_id}`;
    const g = gruposVenc.get(chave) || { papel, cliente_id: v.cliente_id, cliente_nome: v.cliente_nome, whatsapp: v.whatsapp, itens: [], maxDias: 0, saldo: 0 };
    g.itens.push(v);
    g.maxDias = Math.max(g.maxDias, v.dias_atraso);
    g.saldo = round2(g.saldo + v.saldo_diarias);
    gruposVenc.set(chave, g);
  }
  for (const g of gruposVenc.values()) {
    const cods = g.itens.map((x) => x.codigo).join(', ');
    addItem({
      id: `venc-grp-${g.papel}-${g.cliente_id}`,
      nivel: 'hoje',
      tipo: g.papel === 'motorista' ? 'retirada_agendada' : 'vencido_cliente',
      dono_papel: g.papel,
      titulo: g.papel === 'motorista'
        ? `Retirar ${cods} de ${g.cliente_nome}`
        : `${g.itens.length} cilindro(s) vencido(s) com ${g.cliente_nome}`,
      detalhe: `${cods} · até ${g.maxDias}d de atraso · saldo R$ ${g.saldo.toFixed(2).replace('.', ',')}`,
      dias: g.maxDias,
      valor_reais: g.saldo,
      acao: g.papel === 'motorista' ? 'abrir_rota' : 'abrir_caca',
      acao_label: g.papel === 'motorista' ? 'Abrir rota' : 'Abrir no Caça',
      ref: { cliente_id: g.cliente_id, cliente_nome: g.cliente_nome, whatsapp: g.whatsapp, codigo: g.itens[0].codigo, codigos: cods, comodato_id: g.itens[0].comodato_id, aba_caca: 'vencidos' },
    });
  }

  // Diárias a cobrar de quem já devolveu (exclui extraviados!)
  for (const d of devolvidosComDiaria) {
    addItem({
      id: `dia-dev-${d.id}`,
      nivel: 'hoje',
      tipo: 'diaria_devolvido',
      dono_papel: 'coordenacao',
      titulo: `Cobrar diária de ${d.cliente_nome} (${d.cilindro_codigo})`,
      detalhe: `Devolvido com ${d.cc.diasAtraso}d de atraso · saldo R$ ${d.cc.saldo.toFixed(2).replace('.', ',')}`,
      dias: d.cc.diasAtraso,
      valor_reais: d.cc.saldo,
      cilindro_codigo: d.cilindro_codigo,
      acao: 'ver_diarias',
      acao_label: 'Ver diárias',
      ref: { comodato_id: d.id, cliente_id: d.cliente_id, cliente_nome: d.cliente_nome, whatsapp: d.cliente_whatsapp || d.cliente_telefone || '' },
    });
  }

  // Extraviados com último cliente -> Gestão decide (inclui diárias até o extravio)
  const perdidosSemCliente = [];
  for (const p of caca.perdidos) {
    if (p.ultimo_cliente_id) {
      addItem({
        id: `ext-cli-${p.cilindro_id}`,
        nivel: 'hoje',
        tipo: 'extraviado_cliente',
        dono_papel: 'gestao',
        titulo: `${p.codigo} extraviado com ${p.ultimo_cliente_nome}`,
        detalhe: `Há ${p.dias_sem_noticia}d sem notícia${p.saldo_diarias > 0 ? ` · diárias até extravio: R$ ${p.saldo_diarias.toFixed(2).replace('.', ',')}` : ''} — decidir localizar ou cobrar reposição`,
        dias: p.dias_sem_noticia,
        valor_reais: p.saldo_diarias,
        cilindro_codigo: p.codigo,
        acao: 'abrir_caca',
        acao_label: 'Abrir no Caça',
        ref: { cilindro_id: p.cilindro_id, codigo: p.codigo, cliente_id: p.ultimo_cliente_id, aba_caca: 'perdidos' },
      });
    } else {
      perdidosSemCliente.push(p);
    }
  }
  // Perdidos sem cliente -> Estoque, num item só
  if (perdidosSemCliente.length) {
    addItem({
      id: 'ext-sem-cliente',
      nivel: 'hoje',
      tipo: 'perdidos_sem_cliente',
      dono_papel: 'estoque',
      titulo: `${perdidosSemCliente.length} cilindro(s) sem localização e sem cliente`,
      detalhe: `Localizar no galpão ou conferir no inventário`,
      dias: perdidosSemCliente[0]?.dias_sem_noticia || 1,
      valor_reais: 0,
      acao: 'abrir_caca',
      acao_label: 'Abrir no Caça',
      ref: { aba_caca: 'perdidos' },
    });
  }

  // Prorrogações pendentes -> Gestão
  for (const pr of prorrPeds) {
    addItem({
      id: `prorr-${pr.id}`,
      nivel: 'hoje',
      tipo: 'prorrogacao',
      dono_papel: 'gestao',
      titulo: `Prorrogação +${pr.dias}d para ${pr.cliente_nome || 'cliente'}${pr.cilindro_codigo ? ` (${pr.cilindro_codigo})` : ''}`,
      detalhe: `Pedido por ${pr.solicitado_por_nome || 'equipe'}: "${pr.motivo}"`,
      dias: pr.dias,
      valor_reais: 0,
      acao: 'decidir_prorrogacao',
      acao_label: 'Aprovar / Recusar',
      ref: { pedido_id: pr.id },
    });
  }

  // Cilindros na Play sem leitura do manômetro -> Estoque
  const semLeitura = cils.filter((c) => (c.localizacao === 'na_play' || c.localizacao === 'em_conferencia') && c.gas_m3 == null);
  for (const c of semLeitura.slice(0, 15)) {
    addItem({
      id: `sem-med-${c.id}`,
      nivel: 'hoje',
      tipo: 'sem_medicao',
      dono_papel: 'estoque',
      titulo: `Medir manômetro de ${c.codigo} (${c.tipo_nome})`,
      detalhe: 'Recebido sem leitura — registrar bar na Play',
      dias: 1,
      valor_reais: 0,
      cilindro_codigo: c.codigo,
      acao: 'conferir_manometro',
      acao_label: 'Medir manômetro',
      ref: { codigo: c.codigo },
    });
  }

  // Ações bloqueadas (acesso_negado) -> Gestão
  if (bloqueados.length) {
    addItem({
      id: 'acessos-bloqueados',
      nivel: 'hoje',
      tipo: 'acesso_bloqueado',
      dono_papel: 'gestao',
      titulo: `${bloqueados.length} ação(ões) bloqueada(s) pelo sistema nos últimos 7 dias`,
      detalhe: `Último: ${bloqueados[0].usuario_nome || 'Usuário'} em ${bloqueados[0].alvo || 'sistema'}`,
      dias: 1,
      valor_reais: 0,
      acao: 'abrir_auditoria',
      acao_label: 'Ver auditoria',
      ref: {},
    });
  }

  // ===== NÍVEL 3: PREVENIR =====
  for (const v of vencendoEmBreve) {
    const temWpp = Boolean(v.cliente_whatsapp || v.cliente_telefone);
    addItem({
      id: `prev-${v.id}`,
      nivel: 'prevenir',
      tipo: 'vence_em_breve',
      dono_papel: 'vendas',
      titulo: `${v.cilindro_codigo} com ${v.cliente_nome} vence em ${v.limite.split('-').reverse().join('/')}`,
      detalhe: temWpp ? 'Oferecer a próxima carga de hélio antes de encerrar' : 'Cliente sem telefone cadastrado — atualize na ficha',
      dias: 1,
      valor_reais: 0,
      cilindro_codigo: v.cilindro_codigo,
      acao: temWpp ? 'whatsapp' : 'abrir_cliente',
      acao_label: temWpp ? 'WhatsApp' : 'Abrir cliente',
      ref: { cliente_id: v.cliente_id, cliente_nome: v.cliente_nome, codigo: v.cilindro_codigo, whatsapp: v.cliente_whatsapp || v.cliente_telefone || '' },
    });
  }

  // Ordena por nível (agora -> hoje -> prevenir) e por peso desc
  const ordemNivel = { agora: 0, hoje: 1, prevenir: 2 };
  itens.sort((a, b) => ordemNivel[a.nivel] - ordemNivel[b.nivel] || b.peso - a.peso);

  // Contagem por dono (para a gestão)
  const contagemPorDono = ['gestao', 'estoque', 'motorista', 'coordenacao', 'vendas'].map((papel) => {
    const meus = itens.filter((i) => i.dono_papel === papel);
    return {
      papel,
      nome: nomeDono(papel),
      total: meus.length,
      agora: meus.filter((i) => i.nivel === 'agora').length,
      hoje: meus.filter((i) => i.nivel === 'hoje').length,
      prevenir: meus.filter((i) => i.nivel === 'prevenir').length,
    };
  }).filter((x) => x.total > 0);

  // Filtro por dono: cada pessoa vê só o seu; gestão vê tudo ou filtra por ?dono=
  const meuPapel = papelDaFuncao(u?.funcao, u?.gestao);
  const donoFiltro = u?.gestao ? (limpo(q?.get('dono')) || '') : meuPapel;
  const itensVisiveis = donoFiltro ? itens.filter((i) => i.dono_papel === donoFiltro) : itens;

  const nAgora = itensVisiveis.filter((i) => i.nivel === 'agora').length;
  const nHoje = itensVisiveis.filter((i) => i.nivel === 'hoje').length;
  const primeiro = itensVisiveis[0];
  let frase;
  if (!itensVisiveis.length) {
    frase = 'Tudo em dia hoje. Nenhuma pendência aberta.';
  } else if (nAgora && nHoje) {
    frase = `${nAgora} ${nAgora === 1 ? 'coisa urgente' : 'coisas urgentes'} e ${nHoje} para hoje. Comece por: ${primeiro.titulo}.`;
  } else if (nAgora) {
    frase = `${nAgora} ${nAgora === 1 ? 'coisa urgente' : 'coisas urgentes'}. Comece por: ${primeiro.titulo}.`;
  } else if (nHoje) {
    frase = `${nHoje} ${nHoje === 1 ? 'pendência' : 'pendências'} para hoje. Comece por: ${primeiro.titulo}.`;
  } else {
    frase = `Sem urgências. ${itensVisiveis.length} oportunidade(s) para prevenir.`;
  }

  return {
    hoje,
    frase,
    meu_papel: meuPapel,
    dono_filtro: donoFiltro || 'todos',
    pode_filtrar_dono: !!u?.gestao,
    contagem_por_dono: u?.gestao ? contagemPorDono : [],
    sinais: {
      clientes_esperando: (indOs.abertas_atrasadas || []).length,
      fora_do_controle: caca.resumo.total_em_risco,
      diarias_a_receber: diariasTotalReais,
      cheios_prontos: cheiosProntosTotal,
      tamanhos_em_falta: tamanhosEmFalta.map((t) => ({ codigo: t.codigo, nome: t.nome })),
    },
    contadores: {
      agora: nAgora,
      hoje: nHoje,
      prevenir: itensVisiveis.filter((i) => i.nivel === 'prevenir').length,
      total: itensVisiveis.length,
    },
    itens: itensVisiveis,
  };
}
