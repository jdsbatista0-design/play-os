// Ordens de Serviço (OS-00001), TMA & SLA em horas úteis, Caça-cilindros e Central "Hoje" (06/12/2026).
import { Erro, params } from './util.js';
import { registrar, pode } from './acesso.js';
import { voltaEm } from './notas.js';
import { sqlContratoDaSaida } from './contratos.js';
import {
  hojeBR, somarDias, diasEntre, num, round2,
  prazoComodato, contaCorrenteDiaria, horasUteisEntre, parseTsUtc, situacaoTeste,
  SQL_FILTRO_COMODATOS_PENDENTES,
} from './regras.js';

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
  const escopo = String(q?.get('escopo') || '').trim();
  const busca = String(q?.get('q') || '').trim().toLowerCase();

  const where = ['1=1'];
  const bind = [];
  if (st === 'abertas') where.push(`o.status IN ('aberta','em_rota')`);
  else if (st === 'concluidas') where.push(`o.status = 'concluida'`);
  else if (st === 'canceladas') where.push(`o.status = 'cancelada'`);
  else if (['aberta', 'em_rota', 'concluida', 'cancelada'].includes(st)) { where.push(`o.status = ?`); bind.push(st); }
  if (['entrega', 'troca', 'retirada'].includes(tipo)) { where.push(`o.tipo = ?`); bind.push(tipo); }
  if (['balcao', 'rota'].includes(canal)) { where.push(`o.canal = ?`); bind.push(canal); }
  if (['gas', 'decoracao', 'mista'].includes(escopo)) { where.push(`COALESCE(o.escopo, 'gas') = ?`); bind.push(escopo); }

  const rows = (await env.DB.prepare(`
    SELECT o.*, cl.nome cliente_nome, cl.whatsapp cliente_whatsapp, cl.telefone cliente_telefone,
      ua.nome aberta_por_nome, uc.nome concluida_por_nome,
      rp.status parada_status, rp.data_programada, rp.evidencia parada_evidencia,
      CASE WHEN rp.foto_comprovante IS NOT NULL AND rp.foto_comprovante != '' THEN 1 ELSE 0 END tem_foto_comprovante,
      ce.codigo parada_cil_entrega, cr.codigo parada_cil_recolha,
      opd.id producao_id, opd.titulo producao_titulo, opd.status_separacao,
      opd.status_personalizacao, opd.status_montagem, opd.precisa_personalizacao,
      opd.fonte_numero, opd.texto_personalizacao
    FROM ordens_servico o
    LEFT JOIN clientes cl ON cl.id = o.cliente_id
    LEFT JOIN usuarios ua ON ua.id = o.aberta_por
    LEFT JOIN usuarios uc ON uc.id = o.concluida_por
    LEFT JOIN rotas_paradas rp ON rp.id = o.parada_id
    LEFT JOIN cilindros ce ON ce.id = rp.cilindro_entrega_id
    LEFT JOIN cilindros cr ON cr.id = rp.cilindro_recolha_id
    LEFT JOIN os_producao opd ON opd.os_id = o.id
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
      const txt = `${x.numero} ${x.pedido_gestor || ''} ${x.cliente_nome || ''} ${x.cilindros.join(' ')} ${x.decoracao_codigo || ''} ${x.decoracao_resumo || ''} ${x.obs || ''}`.toLowerCase();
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

// Onde a OS está, com quem, e o que falta. Uma regra só para a ficha, a busca, a lista e a fila "Hoje".
export function situacaoOS(o) {
  const r = (etapa, papel, falta, acao = '') => ({ etapa, papel, papel_nome: ROTULO_PAPEL[papel] || '', falta, acao });
  if (o.status === 'cancelada') return r('Cancelada', '', '');
  if (o.status === 'concluida') return r(o.tipo === 'retirada' ? 'Retirada concluída' : 'Entregue', '', '');
  const mod = o.modalidade || o.modalidade_expedicao || 'entrega_play';
  const temGas = (o.escopo || 'gas') !== 'decoracao', sai = o.tipo !== 'retirada';
  const semContrato = sai && temGas && (!o.cil_propriedade || o.cil_propriedade === 'play') && !o.contrato_assinado_em;
  // Cilindro separado que não está mais na Play (extraviado, movimentado à mão): precisa separar outro.
  const cilFora = !!o.cil_entrega && !!o.cil_local && !['na_play', 'em_transporte'].includes(o.cil_local);
  // "Em rota" sem cilindro separado não saiu de verdade: a pendência é do estoque.
  if (o.parada_status === 'em_rota' && !(sai && temGas && (!o.cil_entrega || cilFora))) {
    if (semContrato) return r('Em rota sem contrato', 'motorista', 'Colher a assinatura do contrato', 'contrato');
    return mod === 'uber_app' ? r('Com o entregador do aplicativo', 'estoque', 'Confirmar a entrega', 'expedicao') : r('Em rota', 'motorista', 'Concluir no cliente', 'expedicao');
  }
  if (sai && temGas && (!o.cil_entrega || cilFora)) return r('Em separação', 'estoque', cilFora ? `Separar outro cilindro: o ${o.cil_entrega} não está mais na Play` : 'Separar o cilindro', 'separar');
  if (sai && o.producao_id) {
    if (o.pendencia_motivo) return r('Parada na produção', 'vendas', o.pendencia_motivo, 'producao');
    if (o.status_separacao !== 'concluido') return r('Em separação', 'estoque', 'Separar os itens do balão', 'producao');
    if (!['nao_aplica', 'concluido'].includes(o.status_personalizacao)) return r('Na personalização', 'personalizacao', 'Concluir a personalização', 'producao');
    if (o.status_montagem !== 'concluido') return r('Na montagem', 'montagem', 'Concluir a montagem', 'producao');
  }
  if (semContrato) return r('Aguardando assinatura', 'vendas', 'Cliente assinar o contrato', 'contrato');
  if (o.parada_status === 'frustrado') return r('Não atendida', 'coordenacao', o.ocorrencia ? `Reagendar. Motivo: ${o.ocorrencia}` : 'Reagendar com o cliente', 'reagendar');
  if (!sai) return r('Retirada programada', o.canal === 'balcao' ? 'estoque' : 'motorista', 'Retirar no cliente', 'expedicao');
  if (mod === 'retirada_loja') return r('Pronta na loja', 'estoque', 'Cliente retirar no balcão', 'expedicao');
  if (mod === 'uber_app') return r('Pronta para despacho', 'estoque', 'Despachar pelo aplicativo', 'expedicao');
  return r('Pronta para sair', 'motorista', 'Iniciar a entrega', 'expedicao');
}

async function linhasOS(env, onde, vals = []) {
  return (await env.DB.prepare(`
    SELECT o.id, o.numero, o.tipo, o.canal, o.status, o.escopo, o.pedido_gestor, o.cliente_id, o.parada_id, o.aberta_em, o.concluida_em, o.cancelada_em, o.motivo_cancelamento,
      o.modalidade_expedicao, o.decoracao_resumo, COALESCE(o.obs, rp.obs) obs, cl.nome cliente_nome, COALESCE(cl.whatsapp, cl.telefone) telefone, ua.nome aberta_por_nome, uc.nome concluida_por_nome,
      rp.status parada_status, rp.modalidade, rp.data_programada, rp.hora_programada, rp.ocorrencia, rp.saiu_em, rp.capacidade_solicitada, rp.prazo, rp.prazo_dias, rp.cilindro_entrega_id, rp.evidencia,
      ce.codigo cil_entrega, ce.propriedade cil_propriedade, ce.localizacao cil_local, cr.codigo cil_retorno, ct.id contrato_id, ct.codigo contrato_codigo, ct.enviado_em contrato_enviado_em, ${sqlContratoDaSaida('rp')},
      opd.id producao_id, opd.status_separacao, opd.status_personalizacao, opd.status_montagem, opd.pendencia_motivo, opd.separado_em, opd.personalizado_em, opd.montado_em
    FROM ordens_servico o
    LEFT JOIN clientes cl ON cl.id = o.cliente_id
    LEFT JOIN usuarios ua ON ua.id = o.aberta_por LEFT JOIN usuarios uc ON uc.id = o.concluida_por
    LEFT JOIN rotas_paradas rp ON rp.id = o.parada_id
    LEFT JOIN cilindros ce ON ce.id = rp.cilindro_entrega_id LEFT JOIN cilindros cr ON cr.id = rp.cilindro_recolha_id
    LEFT JOIN contratos ct ON ct.id = rp.contrato_id
    LEFT JOIN os_producao opd ON opd.os_id = o.id
    WHERE ${onde}
  `).bind(...vals).all()).results.map((o) => ({ ...o, situacao: situacaoOS(o) }));
}

// Pedidos em andamento (todos, ou de um cliente), do mais antigo para o mais novo.
export async function pedidosEmAndamento(env, q = null) {
  const cli = Number(q?.get('cliente_id')) || 0;
  return { itens: await linhasOS(env, `o.status IN ('aberta','em_rota') ${cli ? 'AND o.cliente_id = ?' : ''} ORDER BY COALESCE(rp.data_programada, substr(o.aberta_em,1,10)), o.id LIMIT 200`, cli ? [cli] : []) };
}

export async function situacoesPorId(env, ids) {
  if (!ids.length) return new Map();
  return new Map((await linhasOS(env, `o.id IN (${ids.map(() => '?').join(',')})`, ids)).map((o) => [Number(o.id), o.situacao]));
}

// Ficha da OS: a linha do tempo inteira do pedido.
export async function fichaOS(env, id) {
  const o = (await linhasOS(env, 'o.id = ?', [Number(id)]))[0];
  if (!o) throw new Erro(404, 'Ordem de serviço não encontrada.');
  const temGas = (o.escopo || 'gas') !== 'decoracao', sai = o.tipo !== 'retirada', fim = o.status === 'concluida';
  const p = [{ nome: 'OS aberta', feito: true, em: o.aberta_em, det: o.aberta_por_nome || '' }];
  if (sai && temGas) p.push({ nome: 'Cilindro separado', feito: !!o.cil_entrega || fim, det: o.cil_entrega || '' });
  if (o.producao_id) {
    p.push({ nome: 'Itens do balão separados', feito: o.status_separacao === 'concluido', em: o.separado_em });
    if (o.status_personalizacao !== 'nao_aplica') p.push({ nome: 'Personalização', feito: o.status_personalizacao === 'concluido', em: o.personalizado_em });
    p.push({ nome: 'Montagem', feito: o.status_montagem === 'concluido', em: o.montado_em });
  }
  if (sai && temGas && (!o.cil_propriedade || o.cil_propriedade === 'play') && (!fim || o.contrato_id)) p.push({ nome: 'Contrato assinado', feito: !!o.contrato_assinado_em, em: o.contrato_assinado_em, det: o.contrato_codigo || '' });
  if (o.canal === 'rota' && (o.modalidade || o.modalidade_expedicao) !== 'retirada_loja') p.push({ nome: 'Saiu para a rota', feito: !!o.saiu_em || o.parada_status === 'em_rota' || fim, em: o.saiu_em });
  p.push({ nome: sai ? 'Entregue ao cliente' : 'Cilindro retirado', feito: fim, em: o.concluida_em, det: fim ? (o.concluida_por_nome || '') : '' });
  return { os: o, passos: p };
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

  return {
    vencidos,
    perdidos,
    parados_caminhao: paradosCaminhao,
    retiradas_marcadas: [...retAgendadaPorCil.keys()],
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
  if (funcao === 'montagem') return 'montagem';
  if (funcao === 'personalizacao') return 'personalizacao';
  return 'vendas';
}

const ROTULO_PAPEL = {
  gestao: 'Gestão',
  estoque: 'Estoque',
  motorista: 'Motorista',
  coordenacao: 'Coordenação',
  vendas: 'Vendas',
  montagem: 'Montagem',
  personalizacao: 'Personalização',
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
      env.DB.prepare(`SELECT count(*) n FROM notas_assinadas WHERE status = 'pendente'`),
      env.DB.prepare(`
        SELECT r.id, r.tipo, r.data_programada, r.hora_programada, r.capacidade_solicitada, o.numero os_numero, cl.nome cliente_nome, t.nome tipo_nome, t.m3
        FROM rotas_paradas r JOIN ordens_servico o ON o.id = r.os_id JOIN clientes cl ON cl.id = r.cliente_id LEFT JOIN cilindro_tipos t ON t.codigo = r.capacidade_solicitada
        WHERE r.tipo IN ('entrega','troca') AND r.cilindro_entrega_id IS NULL AND COALESCE(o.escopo,'gas') != 'decoracao'
          AND r.status IN ('aguardando_producao','pendente','programado','reagendado','frustrado','em_rota') AND COALESCE(r.data_programada, ?) <= ?
        ORDER BY r.data_programada, r.hora_programada, r.id LIMIT 40
      `).bind(hoje, proxUtil),
      env.DB.prepare(`
        SELECT p.id, p.data_entrega, p.titulo, p.status_separacao, p.pendencia_motivo, o.numero os_numero, cl.nome cliente_nome
        FROM os_producao p JOIN ordens_servico o ON o.id = p.os_id LEFT JOIN clientes cl ON cl.id = o.cliente_id
        WHERE o.status NOT IN ('concluida','cancelada') AND COALESCE(o.escopo,'gas') != 'gas' AND (p.pendencia_motivo IS NOT NULL OR (p.status_separacao != 'concluido' AND COALESCE(p.data_entrega, ?) <= ?))
        ORDER BY p.data_entrega, p.id LIMIT 60
      `).bind(hoje, proxUtil),
      env.DB.prepare(`
        SELECT s.id, s.codigo, s.titulo, s.valor_total, s.cliente_id, s.cliente_nome, COALESCE(s.cliente_telefone, cl.whatsapp, cl.telefone) telefone, substr(datetime(s.criado_em, '-3 hours'),1,10) dia
        FROM catalogo_selecoes s LEFT JOIN clientes cl ON cl.id = s.cliente_id
        WHERE s.valor_total > 0 AND COALESCE(s.cliente_nome,'') != '' AND substr(datetime(s.criado_em, '-3 hours'),1,10) BETWEEN ? AND ?
          AND NOT EXISTS (SELECT 1 FROM os_producao p JOIN ordens_servico o ON o.id = p.os_id WHERE p.selecao_codigo = s.codigo AND o.status != 'cancelada')
        ORDER BY s.valor_total DESC LIMIT 10
      `).bind(somarDias(hoje, -15), somarDias(hoje, -1)),
      env.DB.prepare(`
        SELECT x.*, cl.nome cliente_nome, COALESCE(cl.whatsapp, cl.telefone) telefone FROM (
          SELECT op.cliente_id, count(DISTINCT substr(datetime(op.em, '-3 hours'),1,10)) compras, min(substr(datetime(op.em, '-3 hours'),1,10)) primeira, max(substr(datetime(op.em, '-3 hours'),1,10)) ultima, sum(t.m3) m3
          FROM cilindro_operacoes op JOIN cilindros c ON c.id = op.cilindro_saida_id JOIN cilindro_tipos t ON t.codigo = c.tipo
          WHERE op.tipo IN ('entrega','troca') AND op.status != 'cancelado' AND op.cliente_id IS NOT NULL GROUP BY op.cliente_id
        ) x JOIN clientes cl ON cl.id = x.cliente_id
        WHERE x.ultima >= ? AND x.ultima <= ?
          AND NOT EXISTS (SELECT 1 FROM comodatos k WHERE k.cliente_id = x.cliente_id AND k.status = 'aberto' AND k.recolhido_em IS NULL)
          AND NOT EXISTS (SELECT 1 FROM ordens_servico o WHERE o.cliente_id = x.cliente_id AND o.status IN ('aberta','em_rota'))
        ORDER BY x.m3 DESC LIMIT 60
      `).bind(somarDias(hoje, -180), somarDias(hoje, -7)),
      env.DB.prepare(`
        SELECT ct.id, ct.codigo, ct.cliente_id, ct.cliente_nome, ct.enviado_em, substr(datetime(ct.criado_em, '-3 hours'),1,10) dia,
          (SELECT min(r.data_programada) FROM rotas_paradas r WHERE r.contrato_id = ct.id AND r.status NOT IN ('concluido','cancelado')) sai_em
        FROM contratos ct
        WHERE ct.status = 'aguardando_assinatura' AND ct.assinado_em IS NULL AND substr(datetime(ct.criado_em, '-3 hours'),1,10) >= ?
          AND NOT EXISTS (SELECT 1 FROM rotas_paradas r2 WHERE r2.cliente_id = ct.cliente_id AND upper(COALESCE(r2.pedido_gestor,'')) = upper(COALESCE(ct.pedido_olist,'')) AND ct.pedido_olist IS NOT NULL AND r2.tipo IN ('entrega','troca') AND r2.cilindro_entrega_id IS NULL AND r2.status NOT IN ('concluido','cancelado'))
        ORDER BY ct.id LIMIT 20
      `).bind(ha30d),
      env.DB.prepare(`SELECT cliente_id, max(substr(datetime(em, '-3 hours'),1,10)) dia FROM caca_tentativas WHERE comodato_id IS NULL AND cilindro_id IS NULL AND cliente_id IS NOT NULL GROUP BY cliente_id`),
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

  const tempoUtil = (h) => (h >= 24 ? `${Math.floor(h / 24)} ${Math.floor(h / 24) === 1 ? 'dia útil' : 'dias úteis'}` : `${Math.max(1, Math.round(h))}h úteis`);
  const sitAtrasadas = await situacoesPorId(env, (indOs.abertas_atrasadas || []).map((o) => Number(o.id)));
  const itens = [];
  const addItem = (it) => {
    itens.push({
      ...it,
      dono_nome: nomeDono(it.dono_papel),
      peso: round2((it.valor_reais || 0) + (it.dias || 0) * 50),
    });
  };

  // ===== NÍVEL 1: AGORA =====
  // Dono da OS atrasada: quem está com a etapa parada, não sempre o motorista. Produção não tem esta tela; a coordenação cobra.
  const comDonoAtraso = new Set();
  for (const o of (indOs.abertas_atrasadas || [])) {
    const sit = sitAtrasadas.get(Number(o.id));
    const papel = ['personalizacao', 'montagem'].includes(sit?.papel) ? 'coordenacao' : (sit?.papel || 'motorista');
    if (o.parada_id) comDonoAtraso.add(Number(o.parada_id));
    addItem({
      id: `os-atr-${o.id}`,
      nivel: 'agora',
      tipo: 'os_atrasada',
      dono_papel: papel,
      titulo: `${o.numero} fora do prazo para ${o.cliente_nome || 'cliente'}`,
      detalhe: `${sit?.etapa || 'Aberta'}: ${sit?.falta || 'verificar'} · aberta há ${tempoUtil(o.horas_uteis)}${o.pedido_gestor ? ` · pedido ${o.pedido_gestor}` : ''}`,
      dias: Math.ceil(o.horas_uteis / 24),
      valor_reais: 0,
      acao: 'abrir_os',
      acao_label: 'Abrir OS',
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
      titulo: `${c.codigo} (${c.tipo_nome}) no caminhão há ${tempoUtil(c.horas_uteis)}`,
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

  // Prazo vencido: um dono só (coordenação) e uma ação só (resolver com o cliente: vender carga, retirar ou renovar).
  // Quem já foi encaminhado, ou foi contatado e ainda está no prazo de resposta, sai da lista e volta sozinho.
  const esperandoGestao = new Set(prorrPeds.map((p) => Number(p.comodato_id)).filter(Boolean));
  const emEspera = (v) => { const d = voltaEm(v.ultima_tentativa); return !!d && d > hoje; };
  const vencAbertos = caca.vencidos.filter((v) => !esperandoGestao.has(Number(v.comodato_id)) && (v.os_retirada_agendada || !emEspera(v)));
  const gruposVenc = new Map();
  for (const v of vencAbertos) {
    const semResposta = !v.os_retirada_agendada && v.tentativas_qtd >= 3 && v.ultima_tentativa?.resultado === 'sem_resposta';
    const papel = v.os_retirada_agendada ? 'motorista' : semResposta ? 'gestao' : 'coordenacao';
    const chave = `${papel}:${v.cliente_id}`;
    const g = gruposVenc.get(chave) || { papel, cliente_id: v.cliente_id, cliente_nome: v.cliente_nome, whatsapp: v.whatsapp, itens: [], maxDias: 0, saldo: 0, contatos: 0 };
    g.itens.push(v);
    g.maxDias = Math.max(g.maxDias, v.dias_atraso);
    g.contatos = Math.max(g.contatos, v.tentativas_qtd);
    g.saldo = round2(g.saldo + v.saldo_diarias);
    gruposVenc.set(chave, g);
  }
  for (const g of gruposVenc.values()) {
    const cods = g.itens.map((x) => x.codigo).join(', ');
    const mot = g.papel === 'motorista';
    addItem({
      id: `venc-grp-${g.papel}-${g.cliente_id}`,
      nivel: !mot && (g.papel === 'gestao' || g.maxDias >= 5) ? 'agora' : 'hoje',
      tipo: mot ? 'retirada_agendada' : g.papel === 'gestao' ? 'cliente_nao_responde' : g.maxDias >= 15 ? 'vencido_critico' : 'vencido_cliente',
      dono_papel: g.papel,
      titulo: mot ? `Retirar ${cods} de ${g.cliente_nome}`
        : g.papel === 'gestao' ? `${g.cliente_nome} não responde: ${g.contatos} contatos sem retorno`
          : `${g.cliente_nome}: ${g.itens.length === 1 ? 'cilindro vencido' : `${g.itens.length} cilindros vencidos`}`,
      detalhe: `${cods} · até ${g.maxDias} ${g.maxDias === 1 ? 'dia' : 'dias'} de atraso · diárias R$ ${g.saldo.toFixed(2).replace('.', ',')}`,
      dias: g.maxDias,
      valor_reais: g.saldo,
      acao: mot ? 'abrir_rota' : 'resolver_cliente',
      acao_label: mot ? 'Abrir rota' : 'Resolver',
      ref: { cliente_id: g.cliente_id, cliente_nome: g.cliente_nome, whatsapp: mot ? '' : g.whatsapp, codigo: g.itens[0].codigo, codigos: cods, comodato_id: g.itens[0].comodato_id, aba_caca: 'vencidos' },
    });
  }

  // Estoque: o que precisa sair separado
  for (const r of (lote[8]?.results || [])) {
    if (comDonoAtraso.has(Number(r.id))) continue; // já está na fila como OS fora do prazo
    const ehHoje = !r.data_programada || r.data_programada <= hoje;
    addItem({
      id: `sep-${r.id}`, nivel: ehHoje ? 'agora' : 'hoje', tipo: 'separar_cilindro', dono_papel: 'estoque',
      titulo: `Separar ${r.tipo_nome ? `${String(num(r.m3)).replace('.', ',')} m³ (${r.tipo_nome})` : 'cilindro'} para ${r.cliente_nome}`,
      detalhe: `${r.os_numero} · sai ${ehHoje ? 'hoje' : r.data_programada.split('-').reverse().join('/')}${r.hora_programada ? ` às ${r.hora_programada}` : ''}`,
      dias: ehHoje ? 6 : 1, valor_reais: 0, acao: 'separar_cilindro', acao_label: 'Separar',
      ref: { parada_id: r.id, os_numero: r.os_numero, tamanho: r.capacidade_solicitada },
    });
  }
  const prodRows = lote[9]?.results || [];
  const paraSeparar = prodRows.filter((p) => !p.pendencia_motivo);
  if (paraSeparar.length) {
    const temHoje = paraSeparar.some((p) => !p.data_entrega || p.data_entrega <= hoje);
    addItem({
      id: 'sep-decor', nivel: temHoje ? 'agora' : 'hoje', tipo: 'separar_decoracao', dono_papel: 'estoque',
      titulo: `${paraSeparar.length} ${paraSeparar.length === 1 ? 'pedido de balão' : 'pedidos de balão'} para separar`,
      detalhe: paraSeparar.slice(0, 3).map((p) => `${p.os_numero} ${p.cliente_nome || ''}`.trim()).join(' · '),
      dias: temHoje ? 5 : 1, valor_reais: 0, acao: 'abrir_producao', acao_label: 'Separar', ref: { setor: 'separacao' },
    });
  }

  // Vendas: pedido parado, contrato sem assinar, orçamento esfriando e cliente na hora de recomprar
  for (const p of prodRows.filter((x) => x.pendencia_motivo)) {
    addItem({
      id: `pend-${p.id}`, nivel: 'agora', tipo: 'pedido_devolvido', dono_papel: 'vendas',
      titulo: `${p.os_numero} de ${p.cliente_nome || 'cliente'} está parada`, detalhe: p.pendencia_motivo,
      dias: 5, valor_reais: 0, acao: 'abrir_producao', acao_label: 'Corrigir', ref: { setor: 'todos' },
    });
  }
  for (const c of (lote[12]?.results || [])) {
    addItem({
      id: `ctr-ass-${c.id}`, nivel: c.sai_em && c.sai_em <= hoje ? 'agora' : 'hoje', tipo: 'contrato_sem_assinar', dono_papel: 'vendas',
      titulo: c.enviado_em ? `${c.cliente_nome} ainda não assinou o contrato` : `Enviar o contrato para ${c.cliente_nome}`, detalhe: `${c.codigo} · ${c.sai_em ? `entrega ${c.sai_em <= hoje ? 'hoje' : c.sai_em.split('-').reverse().join('/')}` : `criado em ${c.dia.split('-').reverse().join('/')}`} · sem assinatura o cilindro não sai`,
      dias: Math.max(1, diasEntre(c.dia, hoje)), valor_reais: 0, acao: 'cobrar_assinatura', acao_label: c.enviado_em ? 'Reenviar' : 'Enviar', ref: { contrato_id: c.id, cliente_id: c.cliente_id },
    });
  }
  const falado = new Map((lote[13]?.results || []).map((x) => [Number(x.cliente_id), x.dia]));
  const faladoHa = (id, n) => { const d = falado.get(Number(id)); return !!d && diasEntre(d, hoje) < n; };
  for (const s of (lote[10]?.results || []).filter((x) => !x.cliente_id || !faladoHa(x.cliente_id, 3))) {
    addItem({
      id: `orc-${s.id}`, nivel: 'hoje', tipo: 'orcamento_aberto', dono_papel: 'vendas',
      titulo: `Orçamento de ${s.cliente_nome} sem resposta`, detalhe: `${s.codigo} · R$ ${num(s.valor_total).toFixed(2).replace('.', ',')} · enviado em ${s.dia.split('-').reverse().join('/')}`,
      dias: Math.max(1, diasEntre(s.dia, hoje)), valor_reais: num(s.valor_total), acao: 'contato_venda', acao_label: 'WhatsApp',
      ref: { cliente_id: s.cliente_id, cliente_nome: s.cliente_nome, whatsapp: s.telefone || '', assunto: 'orcamento', codigo: s.codigo },
    });
  }
  const recompra = (lote[11]?.results || []).map((x) => {
    const ritmo = x.compras >= 2 ? Math.max(7, Math.round(diasEntre(x.primeira, x.ultima) / (x.compras - 1))) : 30;
    return { ...x, ritmo, sem_comprar: diasEntre(x.ultima, hoje) };
  }).filter((x) => x.sem_comprar >= x.ritmo && !faladoHa(x.cliente_id, 14)).slice(0, 5);
  for (const x of recompra) {
    addItem({
      id: `recompra-${x.cliente_id}`, nivel: 'prevenir', tipo: 'recompra', dono_papel: 'vendas',
      titulo: `${x.cliente_nome} está na hora de comprar gás`,
      detalhe: `Última compra há ${x.sem_comprar} dias${x.compras >= 2 ? ` · costuma comprar a cada ${x.ritmo}` : ''} · já levou ${String(round2(num(x.m3))).replace('.', ',')} m³`,
      dias: 1, valor_reais: num(x.m3) * 10, acao: 'contato_venda', acao_label: 'WhatsApp',
      ref: { cliente_id: x.cliente_id, cliente_nome: x.cliente_nome, whatsapp: x.telefone || '', assunto: 'recompra' },
    });
  }
  const notasSemAssinatura = Number(lote[7]?.results?.[0]?.n || 0);
  if (notasSemAssinatura) {
    addItem({
      id: 'notas-sem-assinatura', nivel: 'hoje', tipo: 'nota_sem_assinatura', dono_papel: 'coordenacao',
      titulo: `${notasSemAssinatura} ${notasSemAssinatura === 1 ? 'entrega' : 'entregas'} sem assinatura`,
      detalhe: 'Anexe a foto da nota assinada ou registre o motivo',
      dias: 1, valor_reais: 0, acao: 'abrir_notas', acao_label: 'Resolver', ref: { filtro: 'sem_assinatura' },
    });
  }

  // ===== NÍVEL 2: HOJE =====
  // Diárias a cobrar de quem já devolveu (exclui extraviados!)
  for (const d of devolvidosComDiaria) {
    addItem({
      id: `dia-dev-${d.id}`,
      nivel: 'hoje',
      tipo: 'diaria_devolvido',
      dono_papel: 'coordenacao',
      titulo: `Cobrar diária de ${d.cliente_nome} (${d.cilindro_codigo})`,
      detalhe: `Devolvido com ${d.cc.diasAtraso} ${d.cc.diasAtraso === 1 ? 'dia' : 'dias'} de atraso · saldo R$ ${d.cc.saldo.toFixed(2).replace('.', ',')}`,
      dias: d.cc.diasAtraso,
      valor_reais: d.cc.saldo,
      cilindro_codigo: d.cilindro_codigo,
      acao: 'ver_diarias',
      acao_label: 'Ver diárias',
      ref: { comodato_id: d.id, cliente_id: d.cliente_id, whatsapp: d.cliente_whatsapp || d.cliente_telefone || '' },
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
        detalhe: `${p.dias_sem_noticia > 0 ? `Sem notícia há ${p.dias_sem_noticia} ${p.dias_sem_noticia === 1 ? 'dia' : 'dias'}` : 'Registrado hoje'}${p.saldo_diarias > 0 ? ` · diárias até extravio: R$ ${p.saldo_diarias.toFixed(2).replace('.', ',')}` : ''} · decidir entre localizar e cobrar a reposição`,
        dias: p.dias_sem_noticia,
        valor_reais: p.saldo_diarias,
        cilindro_codigo: p.codigo,
        acao: 'abrir_caca',
        acao_label: 'Abrir Caça-cilindros',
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
      titulo: `${perdidosSemCliente.length} ${perdidosSemCliente.length === 1 ? 'cilindro' : 'cilindros'} sem localização e sem cliente`,
      detalhe: `Localizar no galpão ou conferir no inventário`,
      dias: perdidosSemCliente[0]?.dias_sem_noticia || 1,
      valor_reais: 0,
      acao: 'abrir_caca',
      acao_label: 'Abrir Caça-cilindros',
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
      titulo: `${bloqueados.length} ${bloqueados.length === 1 ? 'tentativa bloqueada' : 'tentativas bloqueadas'} por falta de permissão em 7 dias`,
      detalhe: `Última: ${bloqueados[0].usuario_nome || 'Usuário'}`,
      dias: 1,
      valor_reais: 0,
      acao: 'abrir_auditoria',
      acao_label: 'Ver auditoria',
      ref: {},
    });
  }

  // ===== NÍVEL 3: PREVENIR =====
  const cacaPorCom = new Map((caca.retiradas_marcadas || []).map((id) => [Number(id), true]));
  for (const v of vencendoEmBreve) {
    if (cacaPorCom.has(Number(v.cilindro_id)) || esperandoGestao.has(Number(v.id))) continue;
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
      acao: temWpp ? 'resolver_cliente' : 'abrir_cliente',
      acao_label: temWpp ? 'Oferecer carga' : 'Abrir cliente',
      ref: { cliente_id: v.cliente_id, cliente_nome: v.cliente_nome, codigo: v.cilindro_codigo, whatsapp: v.cliente_whatsapp || v.cliente_telefone || '' },
    });
  }

  // ===== PEDIDO ÚNICO, FILAS, APROVAÇÕES E COMERCIAL (reestruturação 29/12/2026) =====
  // O Hoje passa a juntar o que veio das telas novas; cada item cai para quem resolve.
  try {
    const todos = async (sql, ...bind) => (await env.DB.prepare(sql).bind(...bind).all()).results || [];
    for (const v of await todos(`SELECT v.id, v.numero, v.entrega_data, c.nome cliente_nome FROM vendas v JOIN clientes c ON c.id = v.cliente_id
        WHERE v.status_comercial = 'confirmado' AND v.entrega_data IS NOT NULL AND v.entrega_data <= ? AND v.status_logistico NOT IN ('entregue','retirado','nao_necessaria') ORDER BY v.entrega_data LIMIT 40`, hoje)) {
      const atrasado = v.entrega_data < hoje;
      addItem({
        id: `ped-${v.id}`, nivel: atrasado ? 'agora' : 'hoje', tipo: atrasado ? 'pedido_atrasado' : 'pedido_hoje', dono_papel: 'coordenacao',
        titulo: atrasado ? `${v.numero} de ${v.cliente_nome} passou da data de entrega` : `${v.numero} de ${v.cliente_nome} sai hoje`,
        detalhe: `Entrega marcada para ${v.entrega_data.split('-').reverse().join('/')}`,
        dias: atrasado ? Math.max(1, Math.round((Date.parse(hoje) - Date.parse(v.entrega_data)) / 86400000)) : 0, valor_reais: 0,
        acao: 'abrir_pedido', acao_label: 'Abrir pedido', ref: { venda_id: v.id },
      });
    }
    for (const t of await todos(`SELECT t.id, t.setor, t.titulo, t.aguardando_motivo, v.numero FROM tarefas t LEFT JOIN vendas v ON v.id = t.venda_id
        WHERE t.status = 'aguardando' ORDER BY t.id LIMIT 40`)) {
      addItem({
        id: `tar-${t.id}`, nivel: 'agora', tipo: 'tarefa_parada', dono_papel: ['separacao', 'estoque'].includes(t.setor) ? 'estoque' : 'coordenacao',
        titulo: `${t.numero ? t.numero + ' parado: ' : 'Parado: '}${t.titulo}`, detalhe: t.aguardando_motivo || 'Aguardando',
        dias: 0, valor_reais: 0, acao: 'abrir_fila', acao_label: 'Abrir fila', ref: { tarefa_id: t.id },
      });
    }
    // O que está liberado na fila para hoje também aparece no Hoje: a pessoa não precisa conferir duas telas.
    for (const t of await todos(`SELECT t.id, t.setor, t.titulo, t.prazo, t.responsavel_funcao, c.nome cliente_nome FROM tarefas t LEFT JOIN vendas v ON v.id = t.venda_id LEFT JOIN clientes c ON c.id = v.cliente_id
        WHERE t.status IN ('pendente','em_andamento','pausada') AND substr(COALESCE(t.prazo, ?),1,10) <= ? AND (t.setor IN ('separacao','estoque','contrato','financeiro') OR (t.setor = 'expedicao' AND t.responsavel_funcao IN ('estoque','vendas'))) ORDER BY t.prazo, t.id LIMIT 60`, hoje, hoje)) {
      const atrasada = t.prazo && String(t.prazo).slice(0, 10) < hoje;
      addItem({
        id: `fila-${t.id}`, nivel: atrasada ? 'agora' : 'hoje', tipo: 'tarefa_fila', dono_papel: t.setor === 'contrato' ? 'vendas' : t.setor === 'financeiro' ? 'coordenacao' : t.setor === 'expedicao' ? t.responsavel_funcao : 'estoque',
        titulo: t.titulo, detalhe: `${t.cliente_nome || ''}${String(t.prazo || '').length > 10 ? ` · até ${String(t.prazo).slice(11, 16)}` : ''}`, dias: 0, valor_reais: 0, acao: 'abrir_fila', acao_label: 'Abrir fila', ref: { tarefa_id: t.id },
      });
    }
    const aprov = await env.DB.prepare(`SELECT COUNT(*) n, COALESCE(SUM(impacto_valor),0) v FROM aprovacoes WHERE status = 'pendente'`).first();
    if (Number(aprov?.n || 0) > 0) {
      addItem({
        id: 'aprov-pend', nivel: 'hoje', tipo: 'aprovacoes', dono_papel: 'gestao',
        titulo: `${aprov.n} ${aprov.n === 1 ? 'decisão esperando' : 'decisões esperando'} a gestão`, detalhe: 'Descontos, perdas, cancelamentos e ajustes',
        dias: 0, valor_reais: round2(aprov.v), acao: 'abrir_aprovacoes', acao_label: 'Abrir aprovações', ref: {},
      });
    }
    for (const o of await todos(`SELECT o.id, COALESCE(cl.nome, o.lead_nome, 'contato') nome, o.proxima_acao, o.proxima_acao_em, o.vendedor_id FROM crm_oportunidades o LEFT JOIN clientes cl ON cl.id = o.cliente_id
        WHERE o.etapa NOT IN ('ganha','perdida') AND o.proxima_acao_em IS NOT NULL AND substr(o.proxima_acao_em,1,10) <= ? ${u?.gestao ? '' : 'AND (o.vendedor_id = ? OR o.vendedor_id IS NULL)'} ORDER BY o.proxima_acao_em LIMIT 20`, hoje, ...(u?.gestao ? [] : [u?.id]))) {
      addItem({
        id: `crm-${o.id}`, nivel: 'hoje', tipo: 'followup', dono_papel: 'vendas',
        titulo: `Retornar para ${o.nome}`, detalhe: o.proxima_acao || 'Próximo contato combinado',
        dias: 0, valor_reais: 0, acao: 'abrir_comercial', acao_label: 'Abrir comercial', ref: { oportunidade_id: o.id },
      });
    }
  } catch (e) {
    if (!/no such table/i.test(String(e?.message))) throw e;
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
    frase = `${nAgora} ${nAgora === 1 ? 'pendência urgente' : 'pendências urgentes'} e ${nHoje} para hoje. Comece por: ${primeiro.titulo}.`;
  } else if (nAgora) {
    frase = `${nAgora} ${nAgora === 1 ? 'pendência urgente' : 'pendências urgentes'}. Comece por: ${primeiro.titulo}.`;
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
