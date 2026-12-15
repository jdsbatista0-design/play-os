// Fluxo da rota em turnos — pedido do Jow (14/12/2026).
//
// "Normalmente é criada uma nova OS pra start": a OS é o pedido inteiro (vários cilindros, decoração e
// outros itens) e anda num quadro de 4 colunas: Preparar → Pronto p/ sair → Na rua → Entregue.
// Para sair, o pedido precisa de 3 coisas: nota emitida, separação feita e contrato assinado (quando tem
// cilindro da Play). No horário de corte de cada rota, o que não estiver pronto passa sozinho para a
// próxima rota, com o motivo. A rota sai com o que está pronto — um pedido não trava o outro.
//
// Limite da Cloudflare: 50 consultas ao banco por requisição no plano gratuito (1.000 no pago); um db.batch
// conta como 1. Por isso cortes, saída, cancelamento e separação trabalham em lote, com poucas idas ao banco.
import { Erro, params } from './util.js';
import { registrar, pode } from './acesso.js';
import { num, validarPedidoGestor, validarCpfCnpj, somarDias, hojeBR, situacaoTeste } from './regras.js';
import {
  TURNOS, NOME_TURNO, regrasRota, agoraLocal, localDeUtc, situacaoJanela, proximaJanela, validarJanela,
  minutosParaCorte, checklistOS, etapaOS, decidirCorte, textoFaltando, nomeJanela, turnosDoDia,
} from './regras_rota.js';
import { derivarEstado3D, LABELS_CONDICAO, LABELS_LOCALIZACAO } from './regras_cilindros.js';
import { prontidaoEmLote, prontidaoOS } from './os.js';
import * as Ops from './operacoes.js';
import * as Ctr from './contratos.js';

const limpo = (v) => { const s = String(v ?? '').trim(); return s || null; };
const ehMotorista = (u) => !u?.gestao && ['motorista', 'entrega'].includes(u?.funcao);
const podeCriar = (u) => !!(u?.gestao || pode(u, 'logistica') || pode(u, 'logistica_solicitar'));
const podeNota = (u) => !!(u?.gestao || pode(u, 'nota_fiscal'));
const podeSeparar = (u) => !!(u?.gestao || pode(u, 'separacao'));
const podeRua = (u) => !!(u?.gestao || pode(u, 'logistica') || pode(u, 'operacoes_externas'));
const podeCancelar = (u) => !!(u?.gestao || ['estoque', 'operacao', 'coordenacao'].includes(u?.funcao));
const PARADA_ABERTA = `('pendente','programado','reagendado','frustrado')`;

async function negar(env, u, alvo, detalhe, msg) {
  await registrar(env, u?.id, 'acesso_negado', alvo, detalhe);
  throw new Erro(403, msg);
}

async function carregarOS(env, id) {
  const os = await env.DB.prepare(`SELECT * FROM ordens_servico WHERE id = ?`).bind(Number(id)).first();
  if (!os) throw new Erro(404, 'OS não encontrada.');
  return os;
}

function turnoDe(os) {
  return TURNOS.includes(os?.turno) ? os.turno : 'manha';
}

function evento(env, osId, acao, detalhe, usuarioId) {
  const txt = detalhe == null ? null : (typeof detalhe === 'string' ? detalhe : JSON.stringify(detalhe));
  return env.DB.prepare(`INSERT INTO os_eventos (os_id, acao, detalhe, usuario_id) VALUES (?,?,?,?)`).bind(Number(osId), acao, txt, usuarioId || null);
}

// ---------- CRIAR: 1 OS por pedido, com vários itens ----------
// b = { cliente_id, itens: [{ tipo, tamanho, quantidade, cilindro_entrega, cilindro_recolha }], decor_ids: [],
//       itens_texto, pedido_gestor, nota_numero, data, turno, encaixe_motivo, obs }
export async function criarOSRota(env, u, b = {}, opc = {}) {
  if (!podeCriar(u)) await negar(env, u, 'os_criar', 'Sem acesso para criar OS de rota', 'Sem acesso para criar OS de rota.');
  const cl = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(Number(b.cliente_id || 0)).first();
  if (!cl) throw new Erro(400, 'Selecione o cliente.');
  const regras = regrasRota(await params(env));
  const agora = opc.agora || agoraLocal();

  const itensRaw = Array.isArray(b.itens) ? b.itens.filter((i) => i && i.tipo) : [];
  const decorIds = [...new Set((Array.isArray(b.decor_ids) ? b.decor_ids : []).map(Number).filter((n) => n > 0))].slice(0, 20);
  const itensTexto = limpo(b.itens_texto) ? String(b.itens_texto).trim().slice(0, 600) : null;
  if (!itensRaw.length && !decorIds.length && !itensTexto) {
    throw new Erro(400, 'Adicione o que vai no pedido: cilindro, decoração ou outros itens.');
  }
  const levaAlgo = itensRaw.some((i) => ['entrega', 'troca'].includes(i.tipo)) || decorIds.length > 0 || !!itensTexto;
  const pv = validarPedidoGestor(b.pedido_gestor, levaAlgo);
  if (!pv.ok) throw new Erro(400, pv.erro);

  // Rota: a escolhida (se ainda aceita pedido) ou a próxima aberta. A gestão pode encaixar numa rota que fechou, com motivo.
  let data = limpo(b.data);
  let turno = limpo(b.turno);
  if (!data) {
    const prox = proximaJanela(agora, regras);
    data = prox.data;
    turno = turno || prox.turno;
  } else if (!turno) {
    turno = turnosDoDia(data, regras).find((t) => situacaoJanela(data, t, agora, regras) === 'aberta') || 'manha';
  }
  const encaixe = await validarOuEncaixar(env, u, data, turno, agora, regras, b.encaixe_motivo);

  // Valida todos os itens antes de gravar (poucas consultas: tamanhos 1x, contrato 1x, cada cilindro citado 2x)
  const itens = await prepararItens(env, cl, itensRaw);
  if (itens.length > 40) throw new Erro(400, 'Pedido grande demais para uma OS (máximo 40 cilindros).');
  const decors = await validarDecoracoesParaOS(env, decorIds, cl.id);

  const tipos = itens.map((x) => x.tipo);
  const tipoOS = tipos.includes('entrega') || decors.length || itensTexto ? 'entrega' : tipos.includes('troca') ? 'troca' : 'retirada';
  const nota = limpo(b.nota_numero) ? String(b.nota_numero).trim().slice(0, 40) : null;
  const tmp = `TMP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const ins = await env.DB.prepare(`
    INSERT INTO ordens_servico (
      numero, tipo, canal, status, cliente_id, pedido_gestor, aberta_por, obs, fluxo, data_prevista, turno, itens_texto,
      nota_status, nota_numero, nota_em, nota_por, excecao_janela, excecao_motivo, excecao_por
    ) VALUES (?,?,'rota','aberta',?,?,?,?,1,?,?,?,?,?,CASE WHEN ? IS NOT NULL THEN datetime('now') END,?,?,?,?)
  `).bind(
    tmp, tipoOS, cl.id, pv.valor, u.id, limpo(b.obs), data, turno, itensTexto,
    nota ? 'emitida' : 'pendente', nota, nota, nota ? u.id : null,
    encaixe?.janela || null, encaixe?.motivo || null, encaixe ? u.id : null,
  ).run();
  const osId = ins.meta.last_row_id;
  const numero = `OS-${String(osId).padStart(5, '0')}`;

  const ops = [env.DB.prepare(`UPDATE ordens_servico SET numero = ? WHERE id = ?`).bind(numero, osId)];
  for (const it of itens) {
    ops.push(env.DB.prepare(`
      INSERT INTO rotas_paradas (
        tipo, status, prioridade, data_programada, municipio, bairro, endereco, cliente_id, capacidade_solicitada,
        cilindro_entrega_id, cilindro_recolha_id, contrato_id, pedido_gestor, receita_prevista, obs, criado_por, os_id
      ) VALUES (?,?,'normal',?,?,?,?,?,?,?,?,?,?,0,?,?,?)
    `).bind(
      it.tipo, it.cilEnt ? 'programado' : 'pendente', data, cl.cidade || 'Curitiba', cl.bairro || null, cl.endereco || null, cl.id, it.capacidade,
      it.cilEnt?.id || null, it.cilRec?.id || null, it.contratoId, ['entrega', 'troca'].includes(it.tipo) ? pv.valor : null, limpo(b.obs), u.id, osId,
    ));
    if (it.cilEnt) {
      ops.push(env.DB.prepare(`UPDATE cilindros SET situacao_com = 'reservado', ultima_mov_em = datetime('now') WHERE id = ? AND localizacao = 'na_play' AND situacao_com = 'disponivel'`).bind(it.cilEnt.id));
    }
  }
  ops.push(env.DB.prepare(`UPDATE ordens_servico SET parada_id = (SELECT MIN(id) FROM rotas_paradas WHERE os_id = ?) WHERE id = ?`).bind(osId, osId));
  for (const d of decors) {
    ops.push(env.DB.prepare(`
      UPDATE decor_cotacoes SET os_id = ?, cliente_id = COALESCE(cliente_id, ?),
        status = CASE WHEN status IN ('rascunho','enviada') THEN 'aprovada' ELSE status END,
        vendido_em = COALESCE(vendido_em, datetime('now')), atualizado_em = datetime('now')
      WHERE id = ?
    `).bind(osId, cl.id, d.id));
  }
  ops.push(evento(env, osId, 'criada', { janela: { data, turno }, itens: itens.length, decoracoes: decors.map((d) => d.codigo), extras: !!itensTexto }, u.id));
  if (encaixe) ops.push(evento(env, osId, 'encaixe', { janela: encaixe.janela, motivo: encaixe.motivo }, u.id));
  if (nota) ops.push(evento(env, osId, 'nota', { numero: nota }, u.id));
  await env.DB.batch(ops);
  await registrar(env, u.id, 'os_criada', numero, `${cl.nome} · ${nomeJanela(data, turno, agora)} · ${itens.length} cilindro(s)${decors.length ? ` · ${decors.length} decoração(ões)` : ''}`);
  return detalheOSFluxo(env, u, osId, { agora, regras });
}

// Mesmas regras de prepararParada (operacoes.js), com cache por pedido para caber no limite de consultas.
async function prepararItens(env, cl, itensRaw) {
  if (!itensRaw.length) return [];
  const tiposValidos = new Set((await env.DB.prepare(`SELECT codigo FROM cilindro_tipos`).all()).results.map((x) => x.codigo));
  let contrato;
  const contratoDoCliente = async () => {
    if (contrato === undefined) contrato = (await Ctr.buscarContratoAssinadoCliente(env, cl.id)) || null;
    return contrato;
  };
  const usados = new Set();
  const out = [];
  for (const raw of itensRaw) {
    const tipo = ['entrega', 'troca', 'retirada', 'devolucao'].includes(raw.tipo) ? (raw.tipo === 'devolucao' ? 'retirada' : raw.tipo) : 'entrega';
    const codEnt = limpo(raw.cilindro_entrega);
    const codRec = limpo(raw.cilindro_recolha);
    const cilEnt = codEnt && tipo !== 'retirada' ? await Ops.buscarCilindro(env, codEnt) : null;
    const cilRec = codRec && tipo !== 'entrega' ? await Ops.buscarCilindro(env, codRec) : null;
    if (tipo === 'retirada' && !cilRec) throw new Erro(400, 'Informe o cilindro que vai ser recolhido.');
    if (tipo === 'troca' && !cilRec) throw new Erro(400, 'Na troca, informe o cilindro que volta do cliente.');
    if (cilEnt) {
      if (cilEnt.propriedade !== 'play' && cilEnt.dono_cliente_id && Number(cilEnt.dono_cliente_id) !== Number(cl.id)) {
        throw new Erro(400, `O cilindro ${cilEnt.codigo} pertence a outro cliente e só pode ser entregue ao próprio dono.`);
      }
      const est = derivarEstado3D(cilEnt);
      if (cilEnt.propriedade === 'play' && est.condicao_op !== 'cheio') {
        throw new Erro(400, `O cilindro ${cilEnt.codigo} está "${LABELS_CONDICAO[est.condicao_op]}" e não pode sair para entrega na rota. Apenas cilindros cheios podem sair.`);
      }
      await Ops.exigirCilindroLivreParaRota(env, cilEnt);
    }
    if (cilRec) {
      const loc = derivarEstado3D(cilRec).localizacao;
      if (!Ops.LOCAIS_DE_VOLTA.includes(loc)) {
        throw new Erro(400, `O cilindro ${cilRec.codigo} não está fora da Play. A OS de retirada só aceita cilindros que estão fora (em cliente ou em rota).`);
      }
    }
    const capacidade = cilEnt?.tipo || limpo(raw.tamanho || raw.capacidade_solicitada) || (tipo === 'troca' ? cilRec?.tipo : null) || null;
    if (capacidade && !tiposValidos.has(capacidade)) throw new Erro(400, `Tamanho de cilindro "${capacidade}" não existe.`);
    if ((tipo === 'entrega' || tipo === 'troca') && !cilEnt && !capacidade) throw new Erro(400, 'Informe o cilindro ou o tamanho que vai sair.');
    let contratoId = null;
    if ((tipo === 'entrega' || tipo === 'troca') && (!cilEnt || cilEnt.propriedade === 'play')) {
      if (!validarCpfCnpj(cl.documento)) {
        throw new Erro(400, `O cliente "${cl.nome}" não possui CPF/CNPJ válido cadastrado. Atualize o documento antes de agendar a entrega.`);
      }
      contratoId = (await contratoDoCliente())?.id || null;
    }
    for (const c of [cilEnt, cilRec].filter(Boolean)) {
      if (usados.has(c.id)) throw new Erro(400, `O cilindro ${c.codigo} está duas vezes no pedido.`);
      usados.add(c.id);
    }
    const qtd = cilEnt || cilRec ? 1 : Math.max(1, Math.min(30, Math.round(num(raw.quantidade || 1))));
    for (let k = 0; k < qtd; k++) out.push({ tipo, cilEnt, cilRec, capacidade, contratoId });
  }
  return out;
}

async function validarOuEncaixar(env, u, data, turno, agora, regras, motivoEncaixe) {
  const v = validarJanela(data, turno, agora, regras);
  if (v.ok) return null;
  const motivo = limpo(motivoEncaixe);
  const sit = TURNOS.includes(turno) && /^\d{4}-\d{2}-\d{2}$/.test(String(data)) ? situacaoJanela(data, turno, agora, regras) : null;
  if (v.fechada && sit === 'fechada' && u?.gestao && motivo && motivo.length >= 4) {
    return { janela: `${data}|${turno}`, motivo };
  }
  if (v.fechada && sit === 'fechada' && !u?.gestao) {
    await registrar(env, u?.id, 'encaixe_negado', `${data}|${turno}`, 'Tentou agendar numa rota que já fechou');
  }
  throw new Erro(400, v.erro + (v.fechada && sit === 'fechada' && u?.gestao ? ' Para encaixar mesmo assim, informe o motivo do encaixe.' : ''));
}

async function validarDecoracoesParaOS(env, ids, clienteId, osAtualId = null) {
  if (!ids.length) return [];
  const rows = (await env.DB.prepare(`
    SELECT d.id, d.codigo, d.status, d.os_id, d.cliente_id, o.status os_status, o.numero os_numero
    FROM decor_cotacoes d LEFT JOIN ordens_servico o ON o.id = d.os_id WHERE d.id IN (${ids.map(() => '?').join(',')})
  `).bind(...ids).all()).results || [];
  if (rows.length !== ids.length) throw new Erro(404, 'Decoração não encontrada.');
  for (const d of rows) {
    if (['cancelada', 'perdida'].includes(d.status)) throw new Erro(400, `A decoração ${d.codigo} está ${d.status}.`);
    if (d.os_id && Number(d.os_id) !== Number(osAtualId || 0) && d.os_status !== 'cancelada') {
      throw new Erro(409, `A decoração ${d.codigo} já está na ${d.os_numero}.`);
    }
    if (d.cliente_id && Number(d.cliente_id) !== Number(clienteId)) throw new Erro(400, `A decoração ${d.codigo} é de outro cliente.`);
  }
  return rows;
}

// ---------- DETALHE DA OS (itens, conferência e linha do tempo) — 2 consultas ----------
export async function detalheOSFluxo(env, u, id, opc = {}) {
  const os = await env.DB.prepare(`
    SELECT o.*, cl.nome cliente_nome, cl.bairro cliente_bairro, cl.whatsapp cliente_whatsapp, cl.telefone cliente_telefone,
      cl.endereco cliente_endereco, cl.rua cliente_rua, cl.numero cliente_numero, cl.cidade cliente_cidade, cl.estado cliente_estado, cl.cep cliente_cep,
      un.nome nota_por_nome, us.nome separado_por_nome
    FROM ordens_servico o
    LEFT JOIN clientes cl ON cl.id = o.cliente_id
    LEFT JOIN usuarios un ON un.id = o.nota_por
    LEFT JOIN usuarios us ON us.id = o.separado_por
    WHERE o.id = ?
  `).bind(Number(id)).first();
  if (!os) throw new Erro(404, 'OS não encontrada.');
  const regras = opc.regras || regrasRota(await params(env));
  const agora = opc.agora || agoraLocal();
  const [parRes, decRes, evRes, ctrRes] = await env.DB.batch([
    env.DB.prepare(`
      SELECT p.id, p.tipo, p.status, p.capacidade_solicitada, p.ocorrencia, p.concluido_em, p.cilindro_entrega_id,
        CASE WHEN p.foto_comprovante IS NOT NULL AND p.foto_comprovante != '' THEN 1 ELSE 0 END tem_foto,
        ce.codigo cil_entrega_codigo, ce.tipo cil_entrega_tipo, ce.propriedade cil_entrega_prop, cr.codigo cil_recolha_codigo, cr.tipo cil_recolha_tipo
      FROM rotas_paradas p LEFT JOIN cilindros ce ON ce.id = p.cilindro_entrega_id LEFT JOIN cilindros cr ON cr.id = p.cilindro_recolha_id
      WHERE p.os_id = ? ORDER BY p.id
    `).bind(os.id),
    env.DB.prepare(`
      SELECT d.id, d.codigo, d.titulo, d.status, d.quantidade, d.tipo, d.modelo_id, d.separado_em, d.preco_final, d.data_evento,
        m.nome modelo_nome, CASE WHEN m.foto_mini IS NOT NULL AND m.foto_mini != '' THEN 1 ELSE 0 END tem_foto, m.atualizado_em modelo_versao
      FROM decor_cotacoes d LEFT JOIN decor_modelos m ON m.id = d.modelo_id
      WHERE d.os_id = ? AND d.status NOT IN ('cancelada','perdida') ORDER BY d.id
    `).bind(os.id),
    env.DB.prepare(`
      SELECT e.id, e.acao, e.detalhe, e.em, us.nome usuario_nome
      FROM os_eventos e LEFT JOIN usuarios us ON us.id = e.usuario_id
      WHERE e.os_id = ? ORDER BY e.id
    `).bind(os.id),
    env.DB.prepare(`
      SELECT id, codigo, token, assinado_em FROM contratos
      WHERE cliente_id = ? AND status NOT IN ('arquivado','cancelado') ORDER BY (assinado_em IS NOT NULL) DESC, id DESC LIMIT 1
    `).bind(os.cliente_id || 0),
  ]);
  const itens = (parRes.results || []).filter((x) => x.status !== 'cancelado');
  const decor = decRes.results || [];
  const ctr = ctrRes.results?.[0] || null;
  const tipos = itens.map((x) => (x.tipo === 'devolucao' ? 'retirada' : x.tipo));
  const exigeContrato = itens.some((x) => (x.tipo === 'entrega' || x.tipo === 'troca') && (!x.cilindro_entrega_id || !x.cil_entrega_prop || x.cil_entrega_prop === 'play'));
  const chk = checklistOS({
    tipos, tem_extras: !!String(os.itens_texto || '').trim() || decor.length > 0, exige_contrato: exigeContrato,
    contrato_ok: !!ctr?.assinado_em, nota_status: os.nota_status, separado_em: os.separado_em,
  }, regras);
  if (chk.separacao === 'ok' && itens.some((x) => (x.tipo === 'entrega' || x.tipo === 'troca') && !x.cilindro_entrega_id && x.status !== 'concluido')) {
    chk.separacao = 'pendente'; chk.faltando = [...chk.faltando, 'separacao']; chk.pronto = false;
  }
  const { foto_comprovante, ...semFoto } = os;
  return {
    ...semFoto,
    tem_foto_os: !!foto_comprovante,
    turno: turnoDe(os),
    janela_nome: os.data_prevista ? nomeJanela(os.data_prevista, turnoDe(os), agora) : null,
    checklist: chk,
    etapa: etapaOS(os.status, chk),
    itens,
    decoracoes: decor,
    eventos: (evRes.results || []).map((e) => ({ ...e, detalhe: lerJson(e.detalhe) })),
    contrato: ctr ? { id: ctr.id, codigo: ctr.codigo, assinado: !!ctr.assinado_em, token: ctr.assinado_em ? null : ctr.token } : null,
  };
}

function lerJson(t) {
  if (t == null) return null;
  try { return JSON.parse(t); } catch { return t; }
}

// ---------- RELÓGIO DA ROTA: corte automático (4 consultas, qualquer quantidade de pedidos) ----------
// Roda toda vez que alguém abre o quadro (não precisa de cron). Idempotente: 2 abas abertas não movem 2 vezes.
export async function aplicarCortes(env, agora, regras) {
  const cand = ((await env.DB.prepare(`
    SELECT id, numero, status, cliente_id, data_prevista, turno, nota_status, separado_em, itens_texto, excecao_janela
    FROM ordens_servico
    WHERE canal = 'rota' AND status = 'aberta' AND data_prevista IS NOT NULL AND data_prevista <= ?
    ORDER BY id LIMIT 300
  `).bind(agora.data).all()).results || []).filter((o) => situacaoJanela(o.data_prevista, turnoDe(o), agora, regras) !== 'aberta');
  if (!cand.length) return [];
  const prontidao = await prontidaoEmLote(env, cand, regras);
  const decisoes = [];
  for (const o of cand) {
    const dec = decidirCorte({ ...o, turno: turnoDe(o) }, prontidao.get(Number(o.id)), agora, regras);
    if (dec) decisoes.push({ o, dec });
  }
  if (!decisoes.length) return [];
  const upd = await env.DB.batch(decisoes.map(({ o, dec }) => env.DB.prepare(`
    UPDATE ordens_servico SET data_prevista = ?, turno = ?, cortes_perdidos = cortes_perdidos + 1,
      ultimo_corte_em = datetime('now'), ultimo_corte_motivo = ?, excecao_janela = NULL
    WHERE id = ? AND status = 'aberta' AND data_prevista = ? AND COALESCE(turno, '') = ?
  `).bind(dec.data, dec.turno, dec.motivo, o.id, o.data_prevista, o.turno || '')));
  const movidos = [];
  const ops = [];
  decisoes.forEach(({ o, dec }, i) => {
    if (!upd[i]?.meta?.changes) return;
    const de = { data: o.data_prevista, turno: turnoDe(o) };
    const para = { data: dec.data, turno: dec.turno };
    ops.push(env.DB.prepare(`UPDATE rotas_paradas SET data_programada = ? WHERE os_id = ? AND status IN ${PARADA_ABERTA}`).bind(dec.data, o.id));
    ops.push(evento(env, o.id, 'corte', { tipo: dec.tipo, motivo: dec.motivo, faltando: dec.faltando, de, para }, null));
    movidos.push({ id: o.id, numero: o.numero, de, para, tipo: dec.tipo, motivo: dec.motivo, faltando: dec.faltando });
  });
  if (ops.length) await env.DB.batch(ops);
  return movidos;
}

// ---------- QUADRO DO DIA (Kanban da logística) ----------
export async function quadroLogistica(env, u, q = null, opc = {}) {
  const regras = regrasRota(await params(env));
  const agora = opc.agora || agoraLocal();
  const dataQ = String(q?.get?.('data') || '').trim();
  const data = /^\d{4}-\d{2}-\d{2}$/.test(dataQ) ? dataQ : agora.data;
  const movidos = await aplicarCortes(env, agora, regras);
  const ehHoje = data === agora.data;

  const filtro = ehHoje
    ? `o.canal = 'rota' AND ((o.status = 'aberta' AND o.data_prevista = ?) OR o.status = 'em_rota' OR (o.status = 'concluida' AND substr(datetime(o.concluida_em, '-3 hours'), 1, 10) = ?))`
    : `o.canal = 'rota' AND o.status = 'aberta' AND o.data_prevista = ?`;
  const binds = ehHoje ? [data, data] : [data];

  const [osRes, parRes, decRes, ctrOkRes, ctrPendRes] = await env.DB.batch([
    env.DB.prepare(`
      SELECT o.id, o.numero, o.tipo, o.status, o.fluxo, o.cliente_id, o.pedido_gestor, o.data_prevista, o.turno, o.aberta_em, o.saiu_em, o.concluida_em,
        o.nota_status, o.nota_numero, o.nota_em, o.separado_em, o.cortes_perdidos, o.ultimo_corte_motivo, o.excecao_janela, o.excecao_motivo,
        o.itens_texto, o.obs, o.recebedor,
        CASE WHEN o.foto_comprovante IS NOT NULL AND o.foto_comprovante != '' THEN 1 ELSE 0 END tem_foto_os,
        cl.nome cliente_nome, cl.bairro cliente_bairro, cl.endereco cliente_endereco, cl.rua cliente_rua, cl.numero cliente_numero,
        cl.cidade cliente_cidade, cl.estado cliente_estado, cl.cep cliente_cep, cl.whatsapp cliente_whatsapp, cl.telefone cliente_telefone,
        un.nome nota_por_nome, us.nome separado_por_nome, um.nome motorista_nome
      FROM ordens_servico o
      LEFT JOIN clientes cl ON cl.id = o.cliente_id
      LEFT JOIN usuarios un ON un.id = o.nota_por
      LEFT JOIN usuarios us ON us.id = o.separado_por
      LEFT JOIN usuarios um ON um.id = o.motorista_id
      WHERE ${filtro}
      ORDER BY o.id ASC LIMIT 400
    `).bind(...binds),
    env.DB.prepare(`
      SELECT p.id, p.os_id, p.tipo, p.status, p.capacidade_solicitada, p.ocorrencia, p.concluido_em, p.motorista_id,
        CASE WHEN p.foto_comprovante IS NOT NULL AND p.foto_comprovante != '' THEN 1 ELSE 0 END tem_foto,
        ce.codigo cil_entrega_codigo, ce.tipo cil_entrega_tipo, ce.propriedade cil_entrega_prop,
        cr.codigo cil_recolha_codigo, cr.tipo cil_recolha_tipo
      FROM rotas_paradas p
      LEFT JOIN cilindros ce ON ce.id = p.cilindro_entrega_id
      LEFT JOIN cilindros cr ON cr.id = p.cilindro_recolha_id
      WHERE p.os_id IN (SELECT o.id FROM ordens_servico o WHERE ${filtro})
      ORDER BY p.id
    `).bind(...binds),
    env.DB.prepare(`
      SELECT d.id, d.os_id, d.codigo, d.titulo, d.quantidade, d.tipo, d.modelo_id, d.separado_em,
        m.nome modelo_nome, CASE WHEN m.foto_mini IS NOT NULL AND m.foto_mini != '' THEN 1 ELSE 0 END tem_foto, m.atualizado_em modelo_versao
      FROM decor_cotacoes d LEFT JOIN decor_modelos m ON m.id = d.modelo_id
      WHERE d.status NOT IN ('cancelada','perdida') AND d.os_id IN (SELECT o.id FROM ordens_servico o WHERE ${filtro})
    `).bind(...binds),
    env.DB.prepare(`
      SELECT DISTINCT cliente_id FROM contratos
      WHERE status NOT IN ('arquivado','cancelado') AND assinado_em IS NOT NULL
        AND cliente_id IN (SELECT o.cliente_id FROM ordens_servico o WHERE ${filtro})
    `).bind(...binds),
    env.DB.prepare(`
      SELECT id, codigo, token, cliente_id FROM contratos
      WHERE status NOT IN ('arquivado','cancelado') AND assinado_em IS NULL
        AND cliente_id IN (SELECT o.cliente_id FROM ordens_servico o WHERE ${filtro})
      ORDER BY id DESC
    `).bind(...binds),
  ]);

  const paradasPorOS = new Map();
  for (const p of (parRes.results || [])) {
    if (!paradasPorOS.has(p.os_id)) paradasPorOS.set(p.os_id, []);
    paradasPorOS.get(p.os_id).push(p);
  }
  const decorPorOS = new Map();
  for (const d of (decRes.results || [])) {
    if (!decorPorOS.has(d.os_id)) decorPorOS.set(d.os_id, []);
    decorPorOS.get(d.os_id).push(d);
  }
  const clientesComContrato = new Set((ctrOkRes.results || []).map((x) => Number(x.cliente_id)));
  const contratoPendente = new Map();
  for (const c of (ctrPendRes.results || [])) if (!contratoPendente.has(Number(c.cliente_id))) contratoPendente.set(Number(c.cliente_id), c);

  const turnoAtual = (turnosDoDia(agora.data, regras).find((t) => situacaoJanela(agora.data, t, agora, regras) !== 'encerrada')) || 'manha';
  const cards = (osRes.results || []).map((o) => {
    const itens = (paradasPorOS.get(o.id) || []).filter((x) => x.status !== 'cancelado');
    const decor = decorPorOS.get(o.id) || [];
    const tipos = itens.map((x) => (x.tipo === 'devolucao' ? 'retirada' : x.tipo));
    const exigeContrato = itens.some((x) => (x.tipo === 'entrega' || x.tipo === 'troca') && (!x.cil_entrega_codigo || !x.cil_entrega_prop || x.cil_entrega_prop === 'play'));
    const chk = checklistOS({
      tipos, tem_extras: !!String(o.itens_texto || '').trim() || decor.length > 0,
      exige_contrato: exigeContrato, contrato_ok: clientesComContrato.has(Number(o.cliente_id)),
      nota_status: o.nota_status, separado_em: o.separado_em,
    }, regras);
    if (chk.separacao === 'ok' && itens.some((x) => (x.tipo === 'entrega' || x.tipo === 'troca') && !x.cil_entrega_codigo && x.status !== 'concluido')) {
      chk.separacao = 'pendente'; chk.faltando = [...chk.faltando, 'separacao']; chk.pronto = false;
    }
    const pend = chk.contrato === 'pendente' ? contratoPendente.get(Number(o.cliente_id)) : null;
    // Pedido na rua de outro dia aparece no turno em andamento, marcado como atrasado.
    const daData = o.data_prevista === data;
    return {
      ...o,
      turno: daData ? turnoDe(o) : turnoAtual,
      atrasado: !daData && o.status === 'em_rota',
      itens,
      decoracoes: decor,
      checklist: chk,
      etapa: etapaOS(o.status, chk),
      contrato_pendente: pend ? { id: pend.id, codigo: pend.codigo, token: pend.token } : null,
      saiu_hora: o.saiu_em ? localDeUtc(o.saiu_em)?.hora : null,
      entregue_hora: o.concluida_em ? localDeUtc(o.concluida_em)?.hora : null,
    };
  });

  const turnosDia = [...new Set([...turnosDoDia(data, regras), ...cards.map((c) => c.turno)])].sort((a, b) => TURNOS.indexOf(a) - TURNOS.indexOf(b));
  const janelas = turnosDia.map((t) => {
    const cs = cards.filter((c) => c.turno === t);
    const saidas = cs.filter((c) => !c.atrasado).map((c) => c.saiu_hora).filter(Boolean).sort();
    return {
      turno: t,
      nome: NOME_TURNO[t],
      corte: regras[t].corte,
      fim: regras[t].fim,
      situacao: situacaoJanela(data, t, agora, regras),
      minutos_para_corte: minutosParaCorte(data, t, agora, regras),
      saiu_as: saidas[0] || null,
      contagem: {
        preparar: cs.filter((c) => c.etapa === 'preparar').length,
        pronto: cs.filter((c) => c.etapa === 'pronto').length,
        na_rua: cs.filter((c) => c.etapa === 'na_rua').length,
        entregue: cs.filter((c) => c.etapa === 'entregue').length,
      },
      faltas: {
        nota: cs.filter((c) => c.etapa === 'preparar' && c.checklist.faltando.includes('nota')).length,
        separacao: cs.filter((c) => c.etapa === 'preparar' && c.checklist.faltando.includes('separacao')).length,
        contrato: cs.filter((c) => c.etapa === 'preparar' && c.checklist.faltando.includes('contrato')).length,
      },
    };
  });

  const prox = proximaJanela(agora, regras);
  return {
    data,
    agora,
    eh_hoje: ehHoje,
    amanha: somarDias(agora.data, 1),
    regras: { manha: regras.manha, tarde: regras.tarde, sabado: regras.sabado },
    proxima_janela: { ...prox, nome: nomeJanela(prox.data, prox.turno, agora) },
    turno_atual: ehHoje ? turnoAtual : (turnosDia[0] || 'manha'),
    janelas,
    cards,
    movidos,
    pode: {
      criar: podeCriar(u),
      nota: podeNota(u),
      separar: podeSeparar(u),
      rua: podeRua(u),
      cancelar: podeCancelar(u),
      encaixar: !!u?.gestao,
    },
  };
}

// ---------- NOTA FISCAL ----------
export async function marcarNotaOS(env, u, id, b = {}, opc = {}) {
  if (!podeNota(u)) await negar(env, u, `os ${id}`, 'Tentou marcar nota fiscal sem permissão', 'Sem permissão para marcar a nota fiscal.');
  const os = await carregarOS(env, id);
  if (os.status !== 'aberta') throw new Erro(409, `${os.numero} já saiu ou foi encerrada.`);
  if (b.desfazer) {
    await env.DB.batch([
      env.DB.prepare(`UPDATE ordens_servico SET nota_status = 'pendente', nota_numero = NULL, nota_em = NULL, nota_por = NULL WHERE id = ?`).bind(os.id),
      evento(env, os.id, 'nota_desfeita', { numero: os.nota_numero }, u.id),
    ]);
  } else if (b.dispensar) {
    if (!u?.gestao) await negar(env, u, os.numero, 'Tentou dispensar a nota sem ser gestão', 'Só a gestão pode liberar pedido sem nota.');
    const motivo = limpo(b.motivo);
    if (!motivo || motivo.length < 4) throw new Erro(400, 'Explique por que este pedido sai sem nota.');
    await env.DB.batch([
      env.DB.prepare(`UPDATE ordens_servico SET nota_status = 'dispensada', nota_numero = NULL, nota_em = datetime('now'), nota_por = ? WHERE id = ?`).bind(u.id, os.id),
      evento(env, os.id, 'nota_dispensada', { motivo }, u.id),
    ]);
  } else {
    const numero = limpo(b.numero);
    if (!numero) throw new Erro(400, 'Digite o número da nota fiscal.');
    if (numero.length > 40) throw new Erro(400, 'O número da nota pode ter no máximo 40 caracteres.');
    await env.DB.batch([
      env.DB.prepare(`UPDATE ordens_servico SET nota_status = 'emitida', nota_numero = ?, nota_em = datetime('now'), nota_por = ? WHERE id = ?`).bind(numero, u.id, os.id),
      evento(env, os.id, 'nota', { numero }, u.id),
    ]);
  }
  return detalheOSFluxo(env, u, os.id, opc);
}

// ---------- SEPARAÇÃO (estoque) ----------
// b.cilindros = { [item_id]: 'PB-0003' } escolhe o cilindro de cada item pedido por tamanho.
// b.concluir === false só grava os cilindros escolhidos, sem marcar o pedido como separado.
export async function marcarSeparacaoOS(env, u, id, b = {}, opc = {}) {
  if (!podeSeparar(u)) await negar(env, u, `os ${id}`, 'Tentou separar pedido sem permissão', 'Só o estoque ou a gestão separam o pedido.');
  const os = await carregarOS(env, id);
  if (os.status !== 'aberta') throw new Erro(409, `${os.numero} já saiu ou foi encerrada.`);
  if (b.desfazer) {
    await env.DB.batch([
      env.DB.prepare(`UPDATE ordens_servico SET separado_em = NULL, separado_por = NULL WHERE id = ?`).bind(os.id),
      env.DB.prepare(`UPDATE decor_cotacoes SET separado_em = NULL, separado_por = NULL WHERE os_id = ?`).bind(os.id),
      evento(env, os.id, 'separacao_desfeita', null, u.id),
    ]);
    return detalheOSFluxo(env, u, os.id, opc);
  }
  const paradas = (await env.DB.prepare(`
    SELECT p.id, p.tipo, p.status, p.capacidade_solicitada, p.cilindro_entrega_id, p.cliente_id, c.codigo cil_codigo,
      c.localizacao cil_loc, c.condicao_op cil_cond, c.propriedade cil_prop
    FROM rotas_paradas p LEFT JOIN cilindros c ON c.id = p.cilindro_entrega_id WHERE p.os_id = ?
  `).bind(os.id).all()).results || [];
  const porId = new Map(paradas.map((p) => [Number(p.id), p]));
  const atrib = b.cilindros && typeof b.cilindros === 'object' ? Object.entries(b.cilindros).filter(([, c]) => limpo(c)).slice(0, 40) : [];
  const ops = [];
  const escolhidos = new Map(paradas.filter((p) => p.cilindro_entrega_id && p.status !== 'cancelado').map((p) => [Number(p.id), p.cil_codigo]));
  const jaUsados = new Set();
  for (const [itemId, codigo] of atrib) {
    const p = porId.get(Number(itemId));
    if (!p) throw new Erro(400, 'Item não pertence a este pedido.');
    if (!['entrega', 'troca'].includes(p.tipo)) throw new Erro(400, 'Só entrega e troca levam cilindro cheio.');
    if (!['pendente', 'programado', 'reagendado', 'frustrado'].includes(p.status)) throw new Erro(409, 'Este item já saiu ou foi encerrado.');
    const cil = await Ops.buscarCilindro(env, codigo);
    if (Number(p.cilindro_entrega_id) === Number(cil.id)) continue;
    if (jaUsados.has(cil.id)) throw new Erro(400, `O cilindro ${cil.codigo} foi escolhido duas vezes.`);
    jaUsados.add(cil.id);
    if (p.capacidade_solicitada && cil.tipo !== p.capacidade_solicitada) {
      throw new Erro(400, `O pedido é de ${p.capacidade_solicitada} e o cilindro ${cil.codigo} é ${cil.tipo}.`);
    }
    if (cil.propriedade !== 'play' && cil.dono_cliente_id && Number(cil.dono_cliente_id) !== Number(p.cliente_id)) {
      throw new Erro(400, `O cilindro ${cil.codigo} pertence a outro cliente.`);
    }
    const est = derivarEstado3D(cil);
    const cheioOk = cil.propriedade === 'play' ? est.condicao_op === 'cheio' : ['cheio', 'parcial'].includes(est.condicao_op);
    if (!cheioOk) throw new Erro(400, `O cilindro ${cil.codigo} está "${LABELS_CONDICAO[est.condicao_op]}". Só cilindro cheio sai para entrega.`);
    if (est.localizacao !== 'na_play') throw new Erro(400, `O cilindro ${cil.codigo} não está na Play (${LABELS_LOCALIZACAO[est.localizacao] || est.localizacao}).`);
    if (situacaoTeste(cil.validade_teste, hojeBR()) === 'vencido') throw new Erro(400, `O cilindro ${cil.codigo} está com o teste hidrostático vencido.`);
    await Ops.exigirCilindroLivreParaRota(env, cil, p.id);
    ops.push(env.DB.prepare(`UPDATE rotas_paradas SET cilindro_entrega_id = ?, capacidade_solicitada = COALESCE(capacidade_solicitada, ?), status = CASE WHEN status = 'pendente' THEN 'programado' ELSE status END WHERE id = ?`).bind(cil.id, cil.tipo, p.id));
    ops.push(env.DB.prepare(`UPDATE cilindros SET situacao_com = 'reservado', ultima_mov_em = datetime('now') WHERE id = ? AND situacao_com = 'disponivel'`).bind(cil.id));
    if (p.cilindro_entrega_id) {
      ops.push(env.DB.prepare(`UPDATE cilindros SET situacao_com = 'disponivel', ultima_mov_em = datetime('now') WHERE id = ? AND localizacao = 'na_play' AND situacao_com = 'reservado'`).bind(p.cilindro_entrega_id));
    }
    escolhidos.set(Number(p.id), cil.codigo);
  }
  if (b.concluir !== false) {
    const semCil = paradas.filter((x) => ['entrega', 'troca'].includes(x.tipo) && x.status !== 'cancelado' && x.status !== 'concluido' && !escolhidos.has(Number(x.id)));
    if (semCil.length) {
      throw new Erro(400, `Falta escolher ${semCil.length} cilindro(s) cheio(s): ${semCil.map((x) => x.capacidade_solicitada || 'tamanho?').join(', ')}.`);
    }
    // Cilindro escolhido antes e mantido agora: confere se ainda está na Play e cheio (RT-02).
    for (const x of paradas) {
      if (!['entrega', 'troca'].includes(x.tipo) || ['cancelado', 'concluido'].includes(x.status) || !x.cilindro_entrega_id) continue;
      if (escolhidos.get(Number(x.id)) !== x.cil_codigo) continue;
      if (x.cil_loc && x.cil_loc !== 'na_play') {
        throw new Erro(400, `O cilindro ${x.cil_codigo} não está mais na Play (${LABELS_LOCALIZACAO[x.cil_loc] || x.cil_loc}). Escolha outro cheio para este pedido.`);
      }
      const cheioOk = x.cil_prop && x.cil_prop !== 'play' ? ['cheio', 'parcial'].includes(x.cil_cond) : x.cil_cond === 'cheio';
      if (x.cil_cond && !cheioOk) {
        throw new Erro(400, `O cilindro ${x.cil_codigo} está "${LABELS_CONDICAO[x.cil_cond] || x.cil_cond}". Escolha outro cheio para este pedido.`);
      }
    }
    ops.push(env.DB.prepare(`UPDATE ordens_servico SET separado_em = datetime('now'), separado_por = ? WHERE id = ?`).bind(u.id, os.id));
    ops.push(env.DB.prepare(`UPDATE decor_cotacoes SET separado_em = COALESCE(separado_em, datetime('now')), separado_por = COALESCE(separado_por, ?) WHERE os_id = ? AND status NOT IN ('cancelada','perdida')`).bind(u.id, os.id));
    ops.push(evento(env, os.id, 'separada', { cilindros: [...escolhidos.values()] }, u.id));
  }
  if (ops.length) await env.DB.batch(ops);
  if (atrib.length) await registrar(env, u.id, 'separacao_cilindro', os.numero, [...escolhidos.values()].join(', '));
  return detalheOSFluxo(env, u, os.id, opc);
}

// ---------- REAGENDAR / ENCAIXAR ----------
export async function reagendarOS(env, u, id, b = {}, opc = {}) {
  if (!podeCriar(u)) await negar(env, u, `os ${id}`, 'Tentou reagendar OS sem permissão', 'Sem permissão para reagendar.');
  const os = await carregarOS(env, id);
  if (os.status !== 'aberta') throw new Erro(409, `${os.numero} já saiu ou foi encerrada.`);
  const regras = regrasRota(await params(env));
  const agora = opc.agora || agoraLocal();
  const data = limpo(b.data) || os.data_prevista || agora.data;
  const turno = limpo(b.turno) || turnoDe(os);
  const encaixe = await validarOuEncaixar(env, u, data, turno, agora, regras, b.encaixe_motivo);
  const de = { data: os.data_prevista, turno: turnoDe(os) };
  await env.DB.batch([
    env.DB.prepare(`UPDATE ordens_servico SET data_prevista = ?, turno = ?, excecao_janela = ?, excecao_motivo = ?, excecao_por = ? WHERE id = ?`)
      .bind(data, turno, encaixe?.janela || null, encaixe?.motivo || null, encaixe ? u.id : null, os.id),
    env.DB.prepare(`UPDATE rotas_paradas SET data_programada = ? WHERE os_id = ? AND status IN ${PARADA_ABERTA}`).bind(data, os.id),
    evento(env, os.id, encaixe ? 'encaixe' : 'reagendada', { de, para: { data, turno }, motivo: encaixe?.motivo || limpo(b.motivo) }, u.id),
  ]);
  return detalheOSFluxo(env, u, os.id, { agora, regras });
}

// ---------- SAIR COM OS PRONTOS (1 toque, 1 lote no banco) ----------
// Mesmas mudanças de atualizarParada(em_rota): item na rua, cilindro que vai "em transporte · reservado",
// cilindro que volta "em transporte · aguardando retirada" e a OS na rua.
export async function sairComProntos(env, u, b = {}, opc = {}) {
  if (!podeRua(u)) await negar(env, u, 'rota_saida', 'Tentou colocar a rota na rua sem permissão', 'Somente motorista, estoque ou gestão colocam a rota na rua.');
  const regras = regrasRota(await params(env));
  const agora = opc.agora || agoraLocal();
  await aplicarCortes(env, agora, regras);
  const data = limpo(b.data) || agora.data;
  if (data !== agora.data) throw new Erro(400, 'Só dá para sair com a rota de hoje.');
  const turno = TURNOS.includes(b.turno) ? b.turno : (turnosDoDia(data, regras).find((t) => situacaoJanela(data, t, agora, regras) !== 'encerrada') || 'manha');
  const soIds = Array.isArray(b.os_ids) && b.os_ids.length ? new Set(b.os_ids.map(Number)) : null;
  const rows = ((await env.DB.prepare(`
    SELECT id, numero, status, cliente_id, nota_status, separado_em, itens_texto FROM ordens_servico
    WHERE canal = 'rota' AND status = 'aberta' AND data_prevista = ? AND COALESCE(turno, 'manha') = ? ORDER BY id LIMIT 120
  `).bind(data, turno).all()).results || []).filter((o) => !soIds || soIds.has(Number(o.id)));
  const prontidao = await prontidaoEmLote(env, rows, regras);
  const sairam = [];
  const ficaram = [];
  const ops = [];
  const motorista = ehMotorista(u) ? u.id : null;
  for (const os of rows) {
    const pr = prontidao.get(Number(os.id));
    if (!pr.pronto) { ficaram.push({ id: os.id, numero: os.numero, faltando: pr.faltando, motivo: textoFaltando(pr.faltando) }); continue; }
    ops.push(env.DB.prepare(`
      UPDATE cilindros SET localizacao = 'em_transporte', situacao_com = 'reservado', ultima_mov_em = datetime('now')
      WHERE localizacao IN ('na_play','em_transporte') AND id IN (SELECT cilindro_entrega_id FROM rotas_paradas WHERE os_id = ? AND status IN ${PARADA_ABERTA} AND cilindro_entrega_id IS NOT NULL)
    `).bind(os.id));
    ops.push(env.DB.prepare(`
      UPDATE cilindros SET localizacao = 'em_transporte', situacao_com = 'aguardando_retirada', ultima_mov_em = datetime('now')
      WHERE localizacao IN ('no_cliente','em_transporte') AND id IN (SELECT cilindro_recolha_id FROM rotas_paradas WHERE os_id = ? AND status IN ${PARADA_ABERTA} AND cilindro_recolha_id IS NOT NULL)
    `).bind(os.id));
    ops.push(env.DB.prepare(`
      UPDATE rotas_paradas SET status = 'em_rota', saiu_em = COALESCE(saiu_em, datetime('now')), motorista_id = COALESCE(?, motorista_id)
      WHERE os_id = ? AND status IN ${PARADA_ABERTA}
    `).bind(motorista, os.id));
    ops.push(env.DB.prepare(`UPDATE ordens_servico SET status = 'em_rota', saiu_em = COALESCE(saiu_em, datetime('now')), motorista_id = COALESCE(motorista_id, ?) WHERE id = ? AND status = 'aberta'`).bind(motorista, os.id));
    ops.push(evento(env, os.id, 'saiu', { janela: { data, turno } }, u.id));
    sairam.push({ id: os.id, numero: os.numero });
  }
  if (ops.length) await env.DB.batch(ops);
  await registrar(env, u.id, 'rota_saiu', `${data}|${turno}`, `${sairam.length} pedido(s) na rua: ${sairam.map((x) => x.numero).join(', ')}${ficaram.length ? ` · ficaram ${ficaram.map((x) => x.numero).join(', ')}` : ''}`);
  return { data, turno, janela_nome: nomeJanela(data, turno, agora), sairam, ficaram };
}

// ---------- ENTREGA DE PEDIDO SEM CILINDRO (só decoração / outros itens) ----------
export async function concluirOSSemCilindro(env, u, id, b = {}) {
  if (!podeRua(u)) await negar(env, u, `os ${id}`, 'Tentou concluir entrega sem permissão', 'Somente motorista, estoque ou gestão confirmam a entrega.');
  const os = await carregarOS(env, id);
  const n = await env.DB.prepare(`SELECT count(*) n FROM rotas_paradas WHERE os_id = ? AND status != 'cancelado'`).bind(os.id).first('n');
  if (Number(n) > 0) throw new Erro(400, 'Este pedido tem cilindro: confirme cada cilindro na entrega.');
  if (os.status === 'concluida') return { ok: true, ja_concluida: true };
  if (os.status !== 'em_rota') throw new Erro(409, `${os.numero} ainda não saiu para a rua.`);
  let foto = null;
  if (limpo(b.foto_comprovante)) {
    foto = String(b.foto_comprovante).trim();
    if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(foto)) throw new Erro(400, 'Foto comprovante inválida. Envie uma imagem JPG, PNG ou WebP.');
    if (foto.length > 450000) throw new Erro(400, 'Foto comprovante muito grande (máximo ~300 KB após compactação).');
  }
  await env.DB.batch([
    env.DB.prepare(`UPDATE ordens_servico SET status = 'concluida', concluida_em = datetime('now'), concluida_por = ?, recebedor = ?, foto_comprovante = COALESCE(?, foto_comprovante) WHERE id = ?`)
      .bind(u.id, limpo(b.evidencia), foto, os.id),
    evento(env, os.id, 'entregue', { recebedor: limpo(b.evidencia) }, u.id),
  ]);
  return { ok: true, os_id: os.id, os_numero: os.numero };
}

export async function fotoOS(env, id) {
  const row = await env.DB.prepare(`SELECT o.id, o.numero os_numero, o.foto_comprovante, o.recebedor evidencia, o.concluida_em concluido_em, cl.nome cliente_nome FROM ordens_servico o LEFT JOIN clientes cl ON cl.id = o.cliente_id WHERE o.id = ?`).bind(Number(id)).first();
  if (!row) throw new Erro(404, 'OS não encontrada.');
  return row;
}

// ---------- NÃO ATENDIDA NA RUA (o pedido inteiro volta para a próxima rota) ----------
// Mesmas mudanças de atualizarParada(frustrado): o cilindro que ia volta para a Play (continua separado
// para o pedido) e o que seria recolhido continua no cliente.
export async function naoAtendidaOS(env, u, id, b = {}, opc = {}) {
  if (!podeRua(u)) await negar(env, u, `os ${id}`, 'Tentou registrar não atendida sem permissão', 'Somente motorista, estoque ou gestão registram a ocorrência.');
  const motivo = limpo(b.motivo);
  if (!motivo || motivo.length < 3) throw new Erro(400, 'Conte por que não foi atendida (ex.: local fechado).');
  const os = await carregarOS(env, id);
  if (os.status !== 'em_rota') throw new Erro(409, `${os.numero} não está na rua.`);
  const regras = regrasRota(await params(env));
  const agora = opc.agora || agoraLocal();
  const prox = proximaJanela(agora, regras);
  await env.DB.batch([
    env.DB.prepare(`
      UPDATE cilindros SET localizacao = 'na_play', situacao_com = 'reservado', ultima_mov_em = datetime('now')
      WHERE localizacao IN ('na_play','em_transporte') AND situacao_com IN ('reservado','disponivel')
        AND id IN (SELECT cilindro_entrega_id FROM rotas_paradas WHERE os_id = ? AND status = 'em_rota' AND cilindro_entrega_id IS NOT NULL)
    `).bind(os.id),
    env.DB.prepare(`
      UPDATE cilindros SET localizacao = 'no_cliente', situacao_com = 'em_comodato', ultima_mov_em = datetime('now')
      WHERE localizacao = 'em_transporte' AND situacao_com = 'aguardando_retirada'
        AND id IN (SELECT cilindro_recolha_id FROM rotas_paradas WHERE os_id = ? AND status = 'em_rota' AND cilindro_recolha_id IS NOT NULL)
    `).bind(os.id),
    env.DB.prepare(`UPDATE rotas_paradas SET status = 'frustrado', ocorrencia = ?, data_programada = ? WHERE os_id = ? AND status = 'em_rota'`).bind(motivo, prox.data, os.id),
    env.DB.prepare(`
      UPDATE ordens_servico SET status = 'aberta', data_prevista = ?, turno = ?, cortes_perdidos = cortes_perdidos + 1,
        ultimo_corte_em = datetime('now'), ultimo_corte_motivo = ? WHERE id = ?
    `).bind(prox.data, prox.turno, `não atendida: ${motivo}`, os.id),
    evento(env, os.id, 'nao_atendida', { motivo, de: { data: os.data_prevista, turno: turnoDe(os) }, para: prox }, u.id),
  ]);
  await registrar(env, u.id, 'os_nao_atendida', os.numero, motivo);
  return detalheOSFluxo(env, u, os.id, { agora, regras });
}

// ---------- CANCELAR O PEDIDO INTEIRO ----------
export async function cancelarOSRota(env, u, id, b = {}) {
  if (!podeCancelar(u)) await negar(env, u, `os ${id}`, 'Tentou cancelar OS sem permissão', 'Sem permissão para cancelar o pedido.');
  const motivo = limpo(b.motivo);
  if (!motivo || motivo.length < 4) throw new Erro(400, 'Informe o motivo do cancelamento.');
  const os = await carregarOS(env, id);
  if (os.status === 'em_rota') throw new Erro(409, `${os.numero} está na rua. Se não foi entregue, registre "não atendida".`);
  if (['concluida', 'cancelada'].includes(os.status)) throw new Erro(409, `${os.numero} já está ${os.status}.`);
  const abertas = (await env.DB.prepare(`SELECT id, cilindro_entrega_id FROM rotas_paradas WHERE os_id = ? AND status IN ${PARADA_ABERTA}`).bind(os.id).all()).results || [];
  const ops = [];
  for (const p of abertas) {
    if (p.cilindro_entrega_id) {
      ops.push(env.DB.prepare(`UPDATE cilindros SET localizacao = 'na_play', situacao_com = 'disponivel', ultima_mov_em = datetime('now') WHERE id = ? AND localizacao IN ('na_play','em_transporte') AND situacao_com IN ('reservado','disponivel')`).bind(p.cilindro_entrega_id));
    }
    ops.push(env.DB.prepare(`UPDATE rotas_paradas SET status = 'cancelado', ocorrencia = COALESCE(?, ocorrencia) WHERE id = ?`).bind(motivo, p.id));
  }
  ops.push(env.DB.prepare(`UPDATE ordens_servico SET status = 'cancelada', cancelada_em = datetime('now'), motivo_cancelamento = ? WHERE id = ?`).bind(motivo, os.id));
  ops.push(env.DB.prepare(`UPDATE decor_cotacoes SET os_id = NULL WHERE os_id = ?`).bind(os.id));
  ops.push(evento(env, os.id, 'cancelada', { motivo }, u.id));
  await env.DB.batch(ops);
  await registrar(env, u.id, 'os_cancelada', os.numero, motivo);
  return { ok: true, os_id: os.id, os_numero: os.numero };
}

// ---------- SAÚDE DO FLUXO (indicadores) ----------
export async function indicadoresFluxo(env, u, q = null, opc = {}) {
  const agora = opc.agora || agoraLocal();
  const dias = Math.max(1, Math.min(180, Math.round(num(q?.get?.('dias') || 30))));
  const de = somarDias(agora.data, -(dias - 1));
  const [osRes, evRes] = await env.DB.batch([
    env.DB.prepare(`
      SELECT id, status, turno, cortes_perdidos, excecao_janela, saiu_em, concluida_em, data_prevista
      FROM ordens_servico
      WHERE canal = 'rota' AND fluxo = 1 AND substr(datetime(aberta_em, '-3 hours'), 1, 10) >= ?
    `).bind(de),
    env.DB.prepare(`
      SELECT e.os_id, e.acao, e.detalhe, e.em, o.turno
      FROM os_eventos e JOIN ordens_servico o ON o.id = e.os_id
      WHERE e.acao IN ('corte','saiu','encaixe','nao_atendida') AND substr(datetime(e.em, '-3 hours'), 1, 10) >= ?
    `).bind(de),
  ]);
  const oss = osRes.results || [];
  const evs = evRes.results || [];
  const concluidas = oss.filter((o) => o.status === 'concluida');
  const noTurno = concluidas.filter((o) => !Number(o.cortes_perdidos)).length;
  const cortes = { total: 0, nota: 0, separacao: 0, contrato: 0, nao_saiu: 0, atrasado: 0 };
  const primeiraSaida = new Map();
  let encaixes = 0;
  let naoAtendidas = 0;
  for (const e of evs) {
    const d = lerJson(e.detalhe) || {};
    if (e.acao === 'corte') {
      cortes.total++;
      if (d.tipo === 'nao_saiu') cortes.nao_saiu++;
      if (d.tipo === 'atrasado') cortes.atrasado++;
      for (const f of (d.faltando || [])) if (f in cortes) cortes[f]++;
    } else if (e.acao === 'saiu') {
      const loc = localDeUtc(e.em);
      if (!loc) continue;
      const t = TURNOS.includes(d?.janela?.turno) ? d.janela.turno : (TURNOS.includes(e.turno) ? e.turno : 'manha');
      const k = `${loc.data}|${t}`;
      if (!primeiraSaida.has(k) || loc.hora < primeiraSaida.get(k)) primeiraSaida.set(k, loc.hora);
    } else if (e.acao === 'encaixe') encaixes++;
    else if (e.acao === 'nao_atendida') naoAtendidas++;
  }
  const mediaHora = (lista) => {
    if (!lista.length) return null;
    const m = Math.round(lista.reduce((s, h) => s + Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5)), 0) / lista.length);
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  };
  const saidasPorTurno = { manha: [], tarde: [] };
  for (const [k, h] of primeiraSaida) saidasPorTurno[k.split('|')[1]]?.push(h);
  return {
    periodo: { de, ate: agora.data, dias },
    pedidos: oss.length,
    entregues: concluidas.length,
    no_turno_prometido: noTurno,
    pct_no_turno: concluidas.length ? Math.round((noTurno / concluidas.length) * 100) : null,
    cortes,
    gargalo: ['nota', 'separacao', 'contrato'].sort((a, b) => cortes[b] - cortes[a]).find((k) => cortes[k] > 0) || null,
    saida_media: { manha: mediaHora(saidasPorTurno.manha), tarde: mediaHora(saidasPorTurno.tarde) },
    encaixes,
    nao_atendidas: naoAtendidas,
  };
}

export { prontidaoOS };
