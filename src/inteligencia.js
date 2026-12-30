// Inteligência Patrimonial e Operacional de Cilindros — Play OS:
// - Matriz Consolidada por Capacidade (m³), Localização, Disponibilidade, Custódia, Manutenção e Extravios
// - Avisos de Recolhimento (prazos vencidos, vencendo hoje/3d e cilindros parados >=30d em clientes)
// - Indicadores de Utilização dos Ativos (giro, ociosidade 30/60/90/180d, tempo médio de retorno, extraviados, inspeções)
// - Painel Executivo Patrimonial (ZERO faturamento, ZERO meta comercial, ZERO CRM)
// - Exportação CSV (UTF-8 BOM + ;) e Trilha de Auditoria

import { Erro, params } from './util.js';
import { pode } from './acesso.js';
import { sqlContratoDaSaida } from './contratos.js';
import { hojeBR, num, round2, situacaoTeste, diasEntre, somarDias, prazoComodato, contaCorrenteDiaria, SQL_FILTRO_COMODATOS_PENDENTES } from './regras.js';
import {
  derivarEstado3D, proximaAcaoCilindro, calcularMatrizCapacidades,
  calcularUtilizacaoCilindro, CONDICOES_BLOQUEADAS,
  LABELS_LOCALIZACAO, LABELS_CONDICAO, LABELS_SITUACAO,
  ETAPAS_GESTAO_VISTA, descreverEstadoCilindro, calcularGestaoVista,
} from './regras_cilindros.js';

// ---------- 1. MATRIZ CONSOLIDADA & CONSULTA DE CILINDROS ----------
export async function matrizCilindros(env, u, q) {
  const [p, lote] = await Promise.all([
    params(env),
    env.DB.batch([
      env.DB.prepare(`SELECT codigo, nome, m3, bar_cheio, ordem, ativo FROM cilindro_tipos WHERE COALESCE(ativo, 1) = 1 ORDER BY ordem, m3`),
      env.DB.prepare(`
        SELECT c.id, c.codigo, c.tipo, c.numero_gravado, c.propriedade, c.dono_cliente_id, c.cliente_id,
          c.contrato_ativo_id, c.local, c.gas, c.gas_m3, c.gas_aferido_em, c.ultima_localizacao,
          c.localizacao, c.condicao_op, c.situacao_com,
          c.fabricante, c.data_aquisicao, c.foto, c.validade_teste, c.ultima_inspecao, c.condicao_fisica,
          c.ultima_mov_em, c.criado_em, c.obs,
          t.nome tipo_nome, t.m3,
          cl.nome cliente_nome, cl.telefone cliente_telefone, cl.whatsapp cliente_whatsapp,
          cl.endereco cliente_endereco, cl.bairro cliente_bairro, cl.cidade cliente_cidade,
          dono.nome dono_nome,
          k.id comodato_id, k.entregue_em, k.dias_livres, k.prorrogacao_dias, k.termo_aceite_em, k.regime comodato_regime,
          ct.codigo contrato_codigo, ct.status contrato_status, ct.data_devolucao contrato_devolucao, ct.assinado_em contrato_assinado_em
        FROM cilindros c
        JOIN cilindro_tipos t ON t.codigo = c.tipo
        LEFT JOIN clientes cl ON cl.id = c.cliente_id
        LEFT JOIN clientes dono ON dono.id = c.dono_cliente_id
        LEFT JOIN comodatos k ON k.cilindro_id = c.id AND k.status = 'aberto'
        LEFT JOIN contratos ct ON ct.id = c.contrato_ativo_id
        ORDER BY t.ordem, c.codigo
      `),
      env.DB.prepare(`SELECT r.cilindro_entrega_id e, r.cilindro_recolha_id v, o.id, o.numero FROM rotas_paradas r JOIN ordens_servico o ON o.id = r.os_id
        WHERE r.status NOT IN ('concluido','cancelado') AND (r.cilindro_entrega_id IS NOT NULL OR r.cilindro_recolha_id IS NOT NULL) ORDER BY r.id DESC`),
    ]),
  ]);

  const tipos = lote[0].results;
  // Cilindro com OS aberta: a ação do cartão é abrir essa OS, nunca criar outra.
  const osDoCilindro = new Map();
  for (const o of lote[2].results) for (const id of [o.e, o.v]) if (id) osDoCilindro.set(id, { id: o.id, numero: o.numero });
  const hoje = hojeBR();
  const avisoDias = num(p.aviso_teste_dias || 90);

  const todos = lote[1].results.map((c) => {
    const est = derivarEstado3D(c);
    const teste = situacaoTeste(c.validade_teste, hoje, avisoDias);
    const refDt = String(c.ultima_mov_em || c.criado_em || hoje).slice(0, 10);
    const diasSituacao = Math.max(0, diasEntre(refDt, hoje));
    const trocaLivre = c.comodato_regime === 'troca_livre';
    const limite = trocaLivre ? null : (c.entregue_em ? prazoComodato(c) : (c.contrato_devolucao || null));
    const diasAtraso = limite && est.localizacao === 'no_cliente' && limite < hoje
      ? Math.max(0, diasEntre(limite, hoje)) : 0;
    const extraviado = est.condicao_op === 'extraviado' || est.localizacao === 'desconhecida';
    const emManutencao = est.localizacao === 'em_manutencao' || ['em_manutencao', 'bloqueado_inspecao', 'inapto'].includes(est.condicao_op);
    const item = {
      ...c,
      ...est,
      localizacao_nome: LABELS_LOCALIZACAO[est.localizacao] || est.localizacao,
      condicao_op_nome: LABELS_CONDICAO[est.condicao_op] || est.condicao_op,
      situacao_com_nome: LABELS_SITUACAO[est.situacao_com] || est.situacao_com,
      teste,
      limite,
      dias_na_situacao: diasSituacao,
      diasAtraso,
      extraviado,
      em_manutencao: emManutencao,
      bloqueado: extraviado || emManutencao || CONDICOES_BLOQUEADAS.has(est.condicao_op),
    };
    item.proxima_acao = proximaAcaoCilindro(item, hoje, avisoDias);
    const gv = descreverEstadoCilindro(item, hoje, avisoDias);
    item.etapa = gv.etapa;
    item.etapa_nome = gv.etapa_nome;
    item.etapa_cor = gv.etapa_cor;
    item.estado_atual_label = gv.estado_atual_label;
    item.localizacao_label = gv.localizacao_label;
    item.gas_info = gv.gas;
    item.contratual_label = gv.contratual_label;
    item.pendencias = gv.pendencias;
    item.tem_pendencia = gv.tem_pendencia;
    item.os_aberta = osDoCilindro.get(c.id) || null;
    item.proxima_acao_gv = item.os_aberta ? { acao: 'abrir_os', label: `Abrir ${item.os_aberta.numero}`, estilo: 'pri' }
      : gv.etapa === 'em_retorno' ? { acao: 'receber', label: 'Receber e medir', estilo: 'pri' } : gv.proxima_acao;
    return item;
  });

  const matriz = calcularMatrizCapacidades(tipos, todos);

  let provisorios = [];
  try {
    provisorios = (await env.DB.prepare(`SELECT * FROM cilindros_provisorios WHERE status = 'aguardando_identificacao' ORDER BY id DESC`).all()).results || [];
  } catch {}

  const cap = q?.get('capacidade') || q?.get('tipo') || '';
  const bucket = q?.get('bucket') || '';
  const loc = q?.get('localizacao') || '';
  const cond = q?.get('condicao_op') || '';
  const sit = q?.get('situacao_com') || '';
  const prop = q?.get('propriedade') || '';
  const termo = String(q?.get('q') || '').trim().toLowerCase();

  const cilindros = todos.filter((c) => {
    if (cap && c.tipo !== cap) return false;
    if (loc && c.localizacao !== loc) return false;
    if (cond && c.condicao_op !== cond) return false;
    if (sit && c.situacao_com !== sit) return false;
    if (prop && c.propriedade !== prop) return false;
    if (bucket === 'cheios_disponiveis' && !(c.localizacao === 'na_play' && c.condicao_op === 'cheio' && !c.bloqueado)) return false;
    if (bucket === 'vazios_na_play' && !(c.localizacao === 'na_play' && ['vazio', 'aguardando_envase'].includes(c.condicao_op))) return false;
    if (bucket === 'nos_clientes' && c.localizacao !== 'no_cliente') return false;
    if (bucket === 'em_transporte' && c.localizacao !== 'em_transporte') return false;
    if (bucket === 'no_fornecedor' && c.localizacao !== 'no_fornecedor') return false;
    if (bucket === 'em_manutencao' && !c.em_manutencao) return false;
    if (bucket === 'extraviados' && !c.extraviado) return false;
    if (bucket === 'bloqueados' && !c.bloqueado) return false;
    if (bucket === 'inspecao' && !['vencido', 'a_vencer'].includes(c.teste)) return false;
    if (bucket === 'ativos' && c.condicao_op === 'baixado') return false;
    if (termo && !`${c.codigo} ${c.numero_gravado || ''} ${c.tipo} ${c.tipo_nome} ${c.cliente_nome || ''} ${c.fabricante || ''}`.toLowerCase().includes(termo)) return false;
    return true;
  });

  // Agrupamento de custódia por endereço do cliente
  const pontosCustodia = [];
  const porCli = new Map();
  for (const c of cilindros.filter((x) => x.localizacao === 'no_cliente' && x.cliente_id)) {
    const entry = porCli.get(c.cliente_id) || {
      cliente_id: c.cliente_id, cliente_nome: c.cliente_nome,
      endereco: [c.cliente_endereco, c.cliente_bairro, c.cliente_cidade].filter(Boolean).join(', '),
      bairro: c.cliente_bairro, cidade: c.cliente_cidade,
      cilindros: [], m3_total: 0,
    };
    entry.cilindros.push({ codigo: c.codigo, tipo: c.tipo, tipo_nome: c.tipo_nome, m3: c.m3, dias: c.dias_na_situacao, atraso: c.diasAtraso });
    entry.m3_total = round2(entry.m3_total + num(c.m3));
    porCli.set(c.cliente_id, entry);
  }
  for (const v of porCli.values()) pontosCustodia.push(v);

  const gestaoVistaDados = calcularGestaoVista(tipos, cilindros, provisorios);
  return {
    tipos,
    matriz,
    cilindros,
    custodia_locais: pontosCustodia,
    provisorios,
    etapas_meta: ETAPAS_GESTAO_VISTA,
    gestao_vista: gestaoVistaDados,
  };
}

export async function gestaoVista(env, u, q) {
  const [mat, parRes] = await Promise.all([
    matrizCilindros(env, u, q),
    env.DB.prepare(`
      SELECT p.*, o.numero os_numero, COALESCE(o.escopo, 'gas') os_escopo, o.decoracao_codigo, o.decoracao_resumo, o.leva_baloes_vazios,
        cl.nome cliente_nome, cl.telefone cliente_telefone, cl.whatsapp cliente_whatsapp,
        cl.endereco cliente_endereco, cl.rua cliente_rua, cl.numero cliente_numero, cl.bairro cliente_bairro,
        cl.cidade cliente_cidade, cl.estado cliente_estado, cl.cep cliente_cep,
        CASE WHEN p.foto_comprovante IS NOT NULL AND p.foto_comprovante != '' THEN 1 ELSE 0 END tem_foto_comprovante,
        ce.codigo cil_entrega_codigo, ce.tipo cil_entrega_tipo,
        cr.codigo cil_recolha_codigo, cr.tipo cil_recolha_tipo,
        mot.nome motorista_nome,
        ce.propriedade cil_entrega_propriedade, ce.localizacao cil_entrega_local, ct.codigo contrato_codigo, ${sqlContratoDaSaida('p')},
        (SELECT n.id FROM notas_assinadas n WHERE n.parada_id = p.id) nota_id,
        (SELECT n.status FROM notas_assinadas n WHERE n.parada_id = p.id) nota_status
      FROM rotas_paradas p
      LEFT JOIN contratos ct ON ct.id = p.contrato_id
      JOIN clientes cl ON cl.id = p.cliente_id
      LEFT JOIN ordens_servico o ON o.id = p.os_id
      LEFT JOIN cilindros ce ON ce.id = p.cilindro_entrega_id
      LEFT JOIN cilindros cr ON cr.id = p.cilindro_recolha_id
      LEFT JOIN usuarios mot ON mot.id = p.motorista_id
      WHERE p.status != 'aguardando_producao'
      ORDER BY CASE p.status WHEN 'em_rota' THEN 0 WHEN 'programado' THEN 1 WHEN 'pendente' THEN 2 WHEN 'frustrado' THEN 3 WHEN 'reagendado' THEN 4 ELSE 5 END,
        CASE WHEN COALESCE(p.ordem_rota, 0) > 0 THEN 0 ELSE 1 END,
        COALESCE(p.ordem_rota, 9999) ASC,
        COALESCE(p.data_programada, '9999') ASC,
        COALESCE(p.hora_programada, '23:59') ASC,
        p.id DESC
      LIMIT 150
    `).all().catch(() => ({ results: [] })),
  ]);
  const avisos = await calcularAvisosRecolhimento(env, mat.cilindros, hojeBR());
  const paradas = (parRes.results || []).map(({ foto_comprovante: _omit, ...rest }) => rest);
  return { ...mat, paradas, avisos_recolhimento: avisos };
}

// ---------- 2. AVISOS DE RECOLHIMENTO (PRAZOS VENCIDOS, HOJE, 3 DIAS OU PARADO >=30D) ----------
export async function calcularAvisosRecolhimento(env, cilsEnriquecidos = null, hoje = hojeBR()) {
  const [paradasAbertas, cilsRaw] = await Promise.all([
    env.DB.prepare(`SELECT cilindro_recolha_id, tipo, status FROM rotas_paradas WHERE status IN ('pendente','programado','em_rota','reagendado') AND cilindro_recolha_id IS NOT NULL`).all(),
    cilsEnriquecidos
      ? Promise.resolve(null)
      : env.DB.prepare(`
          SELECT c.*, t.nome tipo_nome, t.m3,
            cl.nome cliente_nome, cl.telefone cliente_telefone, cl.whatsapp cliente_whatsapp,
            cl.endereco cliente_endereco, cl.bairro cliente_bairro, cl.cidade cliente_cidade,
            k.id comodato_id, k.entregue_em, k.dias_livres, k.prorrogacao_dias, k.regime comodato_regime,
            ct.codigo contrato_codigo, ct.data_devolucao contrato_devolucao
          FROM cilindros c
          JOIN cilindro_tipos t ON t.codigo = c.tipo
          LEFT JOIN clientes cl ON cl.id = c.cliente_id
          LEFT JOIN comodatos k ON k.cilindro_id = c.id AND k.status = 'aberto'
          LEFT JOIN contratos ct ON ct.id = c.contrato_ativo_id
          WHERE c.localizacao = 'no_cliente' AND c.condicao_op != 'baixado'
        `).all(),
  ]);
  const naEsteira = new Map(paradasAbertas.results.map((p) => [Number(p.cilindro_recolha_id), p]));
  const fonte = (cilsEnriquecidos || cilsRaw.results).filter((c) => derivarEstado3D(c).localizacao === 'no_cliente' && derivarEstado3D(c).condicao_op !== 'baixado');

  const avisos = [];
  for (const c of fonte) {
    const trocaLivre = c.comodato_regime === 'troca_livre' || c.regime === 'troca_livre';
    const limite = trocaLivre ? null : (c.entregue_em ? prazoComodato(c) : (c.limite || c.contrato_devolucao || null));
    const diasParaVencer = limite ? diasEntre(hoje, limite) : null;
    const diasAtraso = diasParaVencer != null && diasParaVencer < 0 ? Math.abs(diasParaVencer) : 0;
    const refDt = String(c.ultima_mov_em || c.entregue_em || c.criado_em || hoje).slice(0, 10);
    const diasNoCliente = Math.max(0, diasEntre(refDt, hoje));

    let urgencia = null;
    if (diasAtraso > 0) urgencia = 'atrasado';
    else if (diasParaVencer === 0) urgencia = 'hoje';
    else if (diasParaVencer != null && diasParaVencer <= 3) urgencia = 'em_breve';
    else if (diasNoCliente >= 30) urgencia = 'parado';
    if (!urgencia) continue;

    const est = naEsteira.get(Number(c.id)) || null;
    const dataLimBR = limite ? limite.split('-').reverse().join('/') : '';
    const msg = urgencia === 'atrasado'
      ? `Olá ${c.cliente_nome || ''}! O prazo de comodato/locação do cilindro ${c.codigo} (${c.tipo_nome || c.tipo}) venceu em ${dataLimBR} (${diasAtraso} dia(s) de atraso). Podemos agendar a retirada ou troca hoje?`
      : urgencia === 'hoje'
        ? `Olá ${c.cliente_nome || ''}! Hoje (${dataLimBR}) vence o prazo do cilindro ${c.codigo} (${c.tipo_nome || c.tipo}). Podemos agendar a devolução, retirada ou prorrogação?`
        : urgencia === 'em_breve'
          ? `Olá ${c.cliente_nome || ''}! Lembrando que o prazo do cilindro ${c.codigo} (${c.tipo_nome || c.tipo}) vence em ${dataLimBR}. Deseja agendar a retirada, troca ou prorrogação?`
          : `Olá ${c.cliente_nome || ''}! O cilindro ${c.codigo} (${c.tipo_nome || c.tipo}) está sob sua custódia há ${diasNoCliente} dias. Podemos agendar a devolução ou troca?`;

    avisos.push({
      cilindro_id: c.id,
      codigo: c.codigo,
      tipo: c.tipo,
      tipo_nome: c.tipo_nome || c.tipo,
      m3: num(c.m3),
      cliente_id: c.cliente_id,
      cliente_nome: c.cliente_nome || 'Cliente',
      whatsapp: c.cliente_whatsapp || c.cliente_telefone || '',
      endereco: [c.cliente_endereco, c.cliente_bairro, c.cliente_cidade].filter(Boolean).join(', '),
      bairro: c.cliente_bairro || '',
      contrato_codigo: c.contrato_codigo || null,
      limite,
      dias_para_vencer: diasParaVencer,
      dias_atraso: diasAtraso,
      dias_no_cliente: diasNoCliente,
      urgencia,
      ja_na_esteira: !!est,
      esteira_status: est?.status || null,
      esteira_tipo: est?.tipo || null,
      msg_whatsapp: msg,
    });
  }

  const peso = { atrasado: 0, hoje: 1, em_breve: 2, parado: 3 };
  avisos.sort((a, b) => peso[a.urgencia] - peso[b.urgencia] || b.dias_atraso - a.dias_atraso || b.dias_no_cliente - a.dias_no_cliente);
  return avisos;
}

// ---------- 3. INDICADORES DE UTILIZAÇÃO DOS ATIVOS (100% PATRIMONIAL & GESTÃO) ----------
export async function utilizacaoAtivos(env, u, q) {
  const diasAlerta = Math.max(1, parseInt(q?.get('dias_parado') || '30', 10));
  const perParam = q?.get('periodo') || '30';
  const periodoDias = perParam === 'all' ? 0 : Math.max(1, parseInt(perParam, 10) || 30);
  const hoje = hojeBR();
  const [cilsRes, opsRes, movsRes, tiposRes, retRes, ctrsRes] = await env.DB.batch([
    env.DB.prepare(`
      SELECT c.*, t.m3, t.nome tipo_nome,
        cl.nome cliente_nome, cl.whatsapp cliente_whatsapp, cl.telefone cliente_telefone,
        ct.codigo contrato_codigo, ct.assinado_em contrato_assinado_em, ct.data_devolucao contrato_devolucao
      FROM cilindros c
      JOIN cilindro_tipos t ON t.codigo = c.tipo
      LEFT JOIN clientes cl ON cl.id = c.cliente_id
      LEFT JOIN contratos ct ON ct.id = c.contrato_ativo_id
      WHERE c.condicao_op != 'baixado'
    `),
    env.DB.prepare(`SELECT id, tipo, status, cliente_id, cilindro_saida_id, cilindro_retorno_id, cilindro_destino_id, volume_antes, volume_depois, volume_transferido, perda_m3, destino_uso, obs, em, CASE WHEN length(em) > 10 THEN substr(datetime(em, '-3 hours'), 1, 10) ELSE substr(em, 1, 10) END dt_br FROM cilindro_operacoes WHERE status != 'cancelado' ORDER BY id DESC LIMIT 5000`),
    env.DB.prepare(`SELECT cilindro_id, tipo, local_depois, em FROM movimentos ORDER BY id DESC LIMIT 8000`),
    env.DB.prepare(`SELECT codigo, nome, m3, bar_cheio, ordem FROM cilindro_tipos WHERE COALESCE(ativo, 1) = 1 ORDER BY ordem`),
    env.DB.prepare(`SELECT AVG(julianday(devolvido_em) - julianday(entregue_em)) media FROM comodatos WHERE devolvido_em IS NOT NULL AND entregue_em IS NOT NULL`),
    env.DB.prepare(`SELECT id, codigo, cliente_id, cliente_nome, data_devolucao, assinado_em, status FROM contratos WHERE status NOT IN ('arquivado','cancelado')`),
  ]);

  const opsOrd = [...opsRes.results].reverse();
  const movsOrd = [...movsRes.results].reverse();
  const opsPorCil = new Map();
  for (const op of opsOrd) {
    const ids = new Set([op.cilindro_saida_id, op.cilindro_retorno_id, op.cilindro_destino_id].filter(Boolean));
    for (const cid of ids) {
      const arr = opsPorCil.get(cid) || []; arr.push(op); opsPorCil.set(cid, arr);
    }
  }
  const movsPorCil = new Map();
  for (const m of movsOrd) {
    const arr = movsPorCil.get(m.cilindro_id) || []; arr.push(m); movsPorCil.set(m.cilindro_id, arr);
  }

  const cilsBrutos = new Map(cilsRes.results.map((c) => [c.id, c]));
  const ativos = cilsRes.results
    .filter((c) => c.propriedade === 'play')
    .map((c) => {
      const uCil = calcularUtilizacaoCilindro(c, opsPorCil.get(c.id) || [], movsPorCil.get(c.id) || [], hoje);
      const teste = situacaoTeste(c.validade_teste, hoje, 90);
      const vencido = uCil.localizacao === 'no_cliente' && c.contrato_devolucao && String(c.contrato_devolucao).slice(0, 10) < hoje;
      const semAssinatura = uCil.localizacao === 'no_cliente' && !c.contrato_assinado_em;
      return {
        ...uCil,
        teste,
        contrato_codigo: c.contrato_codigo || null,
        contrato_devolucao: c.contrato_devolucao || null,
        contrato_assinado: !!c.contrato_assinado_em,
        vencido: !!vencido,
        sem_assinatura: !!semAssinatura,
        cliente_whatsapp: c.cliente_whatsapp || c.cliente_telefone || '',
      };
    });

  const maisUtilizados = [...ativos].sort((a, b) => b.ciclos - a.ciclos || b.utilizacao_pct - a.utilizacao_pct).slice(0, 15);
  const menosUtilizados = [...ativos].sort((a, b) => a.ciclos - b.ciclos || b.dias_sem_mov - a.dias_sem_mov).slice(0, 15);
  const paradosNaPlay = ativos.filter((c) => c.localizacao === 'na_play' && c.dias_sem_mov >= diasAlerta).sort((a, b) => b.dias_sem_mov - a.dias_sem_mov);
  const paradosEmClientes = ativos.filter((c) => c.localizacao === 'no_cliente' && c.dias_sem_mov >= diasAlerta).sort((a, b) => b.dias_sem_mov - a.dias_sem_mov);
  const extraviados = ativos.filter((c) => c.extraviado);

  // Ritmo operacional, Retornos de clientes (residual m³) e Uso Interno (Loja / Decoração) no período
  const cut30 = somarDias(hoje, -30);
  const cutPer = periodoDias > 0 ? somarDias(hoje, -periodoDias) : '1900-01-01';
  const cut90 = somarDias(hoje, -90);
  let entregas30 = 0, trocas30 = 0, devolucoes30 = 0, manutencoes30 = 0;
  let retTotal = 0, retVazios = 0, retComGas = 0, retSemAfer = 0, gasRetornado = 0, gasEntregue = 0;
  let usoIntOps = 0, usoIntGas = 0;
  let enchOps = 0, enchTransf = 0, enchPerda = 0;
  const ultimosUsoInt = [];
  const movs90Cli = new Map();
  for (const op of opsOrd) {
    const dt = String(op.dt_br || op.em || '').slice(0, 10);
    if (dt >= cut30) {
      if (op.tipo === 'entrega') entregas30++;
      else if (op.tipo === 'troca') trocas30++;
      else if (op.tipo === 'retirada' || op.tipo === 'devolucao') devolucoes30++;
      else if (op.tipo === 'manutencao' || op.tipo === 'inspecao') manutencoes30++;
    }
    if (dt >= cutPer) {
      if (op.tipo === 'entrega' || op.tipo === 'troca') {
        const cSai = cilsBrutos.get(op.cilindro_saida_id);
        const vEnt = op.volume_antes != null ? num(op.volume_antes) : (cSai ? num(cSai.m3) : 0);
        gasEntregue = round2(gasEntregue + vEnt);
      }
      if (op.tipo === 'retirada' || op.tipo === 'devolucao' || op.tipo === 'troca') {
        retTotal++;
        if (op.volume_depois == null) retSemAfer++;
        else if (num(op.volume_depois) > 0.01) {
          retComGas++;
          gasRetornado = round2(gasRetornado + num(op.volume_depois));
        } else retVazios++;
      }
      if (op.tipo === 'preparacao' && op.status === 'concluido') {
        enchOps++;
        enchTransf = round2(enchTransf + num(op.volume_transferido));
        enchPerda = round2(enchPerda + num(op.perda_m3));
      }
      if (op.tipo === 'uso_interno' || op.tipo === 'encerrar_uso_interno') {
        if (op.status === 'concluido') {
          usoIntOps++;
          const cons = op.volume_transferido != null ? num(op.volume_transferido) : Math.max(0, num(op.volume_antes) - num(op.volume_depois));
          usoIntGas = round2(usoIntGas + cons);
          const cDst = cilsBrutos.get(op.cilindro_destino_id);
          ultimosUsoInt.push({
            id: op.id, codigo: cDst?.codigo || `#${op.cilindro_destino_id}`, tipo: cDst?.tipo || '',
            consumo_m3: round2(cons), obs: op.obs || 'Uso interno', em: op.em,
          });
        }
      }
    }
    if (op.cliente_id && ['entrega', 'troca'].includes(op.tipo) && dt >= cut90) {
      movs90Cli.set(op.cliente_id, (movs90Cli.get(op.cliente_id) || 0) + 1);
    }
  }
  const emUsoInternoAgora = ativos.filter((c) => c.situacao_com === 'uso_interno').length;
  const retornosPeriodo = {
    periodo_dias: periodoDias,
    total_retornados: retTotal,
    vazios_qtd: retVazios,
    com_gas_qtd: retComGas,
    sem_afericao_qtd: retSemAfer,
    gas_retornado_m3: gasRetornado,
    gas_entregue_m3: gasEntregue,
    consumo_estimado_clientes_m3: retTotal > 0 && retSemAfer < retTotal ? round2(Math.max(0, gasEntregue - gasRetornado)) : null,
  };
  const p = await params(env);
  const custoM3 = num(p.custo_m3) || 165;
  const enchimentosPeriodo = {
    periodo_dias: periodoDias,
    qtd: enchOps,
    transferido_m3: enchTransf,
    perda_m3: enchPerda,
    custo_perda: u?.gestao ? round2(enchPerda * custoM3) : null,
  };
  const usoInternoPeriodo = {
    periodo_dias: periodoDias,
    cilindros_usados: usoIntOps,
    em_uso_agora: emUsoInternoAgora,
    gas_consumido_m3: usoIntGas,
    ultimos: ultimosUsoInt.slice(-10).reverse(),
  };
  const ritmo30d = {
    entregas_30d: entregas30,
    trocas_30d: trocas30,
    devolucoes_30d: devolucoes30,
    manutencoes_30d: manutencoes30,
    saidas_30d: entregas30 + trocas30,
    retornos_30d: devolucoes30 + trocas30,
    saldo_fluxo_30d: (entregas30 + trocas30) - (devolucoes30 + trocas30),
  };

  // Concentração de custódia por cliente (quem concentra frota: alto giro vs estocando parado)
  const porCli = new Map();
  for (const c of ativos.filter((x) => x.localizacao === 'no_cliente' && x.cliente_id)) {
    const x = porCli.get(c.cliente_id) || {
      cliente_id: c.cliente_id,
      cliente_nome: c.cliente_nome,
      whatsapp: c.cliente_whatsapp || '',
      qtd_cilindros: 0,
      m3_alocado: 0,
      max_dias_parado: 0,
      vencidos_qtd: 0,
      sem_assinatura_qtd: 0,
    };
    x.qtd_cilindros++;
    x.m3_alocado = round2(x.m3_alocado + c.m3);
    if (c.dias_sem_mov > x.max_dias_parado) x.max_dias_parado = c.dias_sem_mov;
    if (c.vencido) x.vencidos_qtd++;
    if (c.sem_assinatura) x.sem_assinatura_qtd++;
    porCli.set(c.cliente_id, x);
  }
  const topCustodiaClientes = [...porCli.values()]
    .map((x) => {
      const m90 = movs90Cli.get(x.cliente_id) || 0;
      const perfil = (x.max_dias_parado >= 30 || x.vencidos_qtd > 0) ? 'parado' : m90 >= 3 ? 'alto_giro' : 'normal';
      return { ...x, movimentacoes_90d: m90, perfil };
    })
    .sort((a, b) => b.qtd_cilindros - a.qtd_cilindros || b.m3_alocado - a.m3_alocado);

  const clientesCilindrosParados = topCustodiaClientes
    .filter((x) => x.max_dias_parado >= 30 || x.movimentacoes_90d <= 1)
    .sort((a, b) => b.max_dias_parado - a.max_dias_parado || b.qtd_cilindros - a.qtd_cilindros);

  // Análise de pressão e saúde por capacidade (m³)
  const porCap = tiposRes.results.map((t) => {
    const lista = ativos.filter((c) => c.tipo === t.codigo);
    const total = lista.length;
    const emUso = lista.filter((c) => c.localizacao === 'no_cliente').length;
    const disponiveis = lista.filter((c) => c.localizacao === 'na_play' && c.condicao_op === 'cheio' && !CONDICOES_BLOQUEADAS.has(c.condicao_op) && c.teste !== 'vencido').length;
    const vaziosNaPlay = lista.filter((c) => c.localizacao === 'na_play' && ['vazio', 'aguardando_envase'].includes(c.condicao_op)).length;
    const naPlay = lista.filter((c) => c.localizacao === 'na_play').length;
    const noForn = lista.filter((c) => c.localizacao === 'no_fornecedor').length;
    const manut = lista.filter((c) => c.localizacao === 'em_manutencao' || c.condicao_op === 'em_manutencao').length;
    const ext = lista.filter((c) => c.extraviado).length;
    const parados30 = lista.filter((c) => c.dias_sem_mov >= 30).length;
    const ciclos = lista.reduce((s, c) => s + c.ciclos, 0);
    const usoPct = total > 0 ? round2((emUso / total) * 100) : 0;

    let statusDemanda = 'saudavel', recomendacao = 'Estoque equilibrado';
    if (total === 0) { statusDemanda = 'sem_frota'; recomendacao = 'Sem cilindros cadastrados'; }
    else if (disponiveis === 0 && (emUso > 0 || vaziosNaPlay > 0)) {
      statusDemanda = 'critico';
      recomendacao = vaziosNaPlay > 0 ? `0 prontos — envasar ${vaziosNaPlay} vazio(s)` : '0 prontos — recolher vencidos ou reforçar estoque';
    } else if (usoPct >= 65) { statusDemanda = 'alto_giro'; recomendacao = 'Alta demanda — monitorar reposição'; }
    else if (usoPct < 30 && disponiveis >= 2) { statusDemanda = 'ocioso'; recomendacao = 'Cilindros ociosos na Play'; }

    return {
      codigo: t.codigo, nome: t.nome, m3: num(t.m3),
      total, em_uso: emUso, disponiveis, vazios_na_play: vaziosNaPlay, na_play: naPlay,
      no_fornecedor: noForn, em_manutencao: manut, extraviados: ext, parados_30d: parados30,
      ciclos, utilizacao_pct: usoPct, status_demanda: statusDemanda, recomendacao,
    };
  });

  // Riscos patrimoniais imediatos
  const ctrsAbertos = ctrsRes.results || [];
  const ctrsAssinados = ctrsAbertos.filter((c) => !!c.assinado_em).length;
  const ctrsVencidos = ctrsAbertos.filter((c) => c.data_devolucao && String(c.data_devolucao).slice(0, 10) < hoje).length;
  const cilsSemAssinaturaNaRua = ativos.filter((c) => c.sem_assinatura);
  const inspecoesVencidas = ativos.filter((c) => c.teste === 'vencido').length;
  const inspecoesAVencer = ativos.filter((c) => c.teste === 'a_vencer').length;

  const riscosPatrimoniais = {
    sem_assinatura_na_rua: cilsSemAssinaturaNaRua.length,
    contratos_abertos: ctrsAbertos.length,
    contratos_sem_assinatura: ctrsAbertos.length - ctrsAssinados,
    taxa_assinatura_pct: ctrsAbertos.length ? round2((ctrsAssinados / ctrsAbertos.length) * 100) : 100,
    contratos_vencidos: ctrsVencidos,
    extraviados_qtd: extraviados.length,
    inspecoes_vencidas: inspecoesVencidas,
    inspecoes_a_vencer: inspecoesAVencer,
  };

  const alertasParados = {
    d30: ativos.filter((c) => c.dias_sem_mov >= 30).length,
    d60: ativos.filter((c) => c.dias_sem_mov >= 60).length,
    d90: ativos.filter((c) => c.dias_sem_mov >= 90).length,
    d180: ativos.filter((c) => c.dias_sem_mov >= 180).length,
  };

  const taxaMediaUtilizacao = ativos.length
    ? round2(ativos.reduce((s, c) => s + c.utilizacao_pct, 0) / ativos.length) : 0;
  const ciclosMedios = ativos.length
    ? round2(ativos.reduce((s, c) => s + c.ciclos, 0) / ativos.length) : 0;

  return {
    resumo: {
      total_proprios: ativos.length,
      taxa_utilizacao_media_pct: taxaMediaUtilizacao,
      ciclos_medios_cilindro: ciclosMedios,
      tempo_medio_retorno_dias: retRes.results[0]?.media ? round2(retRes.results[0].media) : 0,
      parados_na_play_qtd: paradosNaPlay.length,
      parados_em_clientes_qtd: paradosEmClientes.length,
      extraviados_qtd: extraviados.length,
      alertas_parados: alertasParados,
    },
    ritmo_30d: ritmo30d,
    retornos_periodo: retornosPeriodo,
    uso_interno_periodo: usoInternoPeriodo,
    enchimentos_periodo: enchimentosPeriodo,
    riscos_patrimoniais: riscosPatrimoniais,
    mais_utilizados: maisUtilizados,
    menos_utilizados: menosUtilizados,
    todos_cilindros: ativos,
    parados_na_play: paradosNaPlay,
    parados_em_clientes: paradosEmClientes,
    extraviados,
    sem_assinatura_na_rua: cilsSemAssinaturaNaRua.slice(0, 20),
    top_custodia_clientes: topCustodiaClientes,
    clientes_cilindros_parados: clientesCilindrosParados,
    por_capacidade: porCap,
  };
}

// ---------- 4. PAINEL EXECUTIVO PATRIMONIAL (VISÃO GERAL EM SEGUNDOS) ----------
export async function visaoGeral(env, u) {
  const hoje = hojeBR();
  const [matData, utilData, extra] = await Promise.all([
    matrizCilindros(env, u, new URLSearchParams()),
    utilizacaoAtivos(env, u, new URLSearchParams('dias_parado=30')),
    env.DB.batch([
      env.DB.prepare(`SELECT status, tipo, count(*) n FROM rotas_paradas WHERE status IN ('pendente','programado','em_rota') GROUP BY status, tipo`),
      env.DB.prepare(`SELECT k.id, k.entregue_em, k.dias_livres, k.prorrogacao_dias, k.diaria, k.regime, k.diaria_status, k.diaria_valor_pago, k.diaria_abonada_valor, k.diaria_abonada_em, k.recolhido_em, k.devolvido_em, k.status, c.localizacao FROM comodatos k JOIN cilindros c ON c.id = k.cilindro_id WHERE ${SQL_FILTRO_COMODATOS_PENDENTES}`),
      env.DB.prepare(`SELECT count(*) n FROM contratos WHERE status NOT IN ('arquivado','cancelado') AND assinado_em IS NULL`),
      env.DB.prepare(`SELECT count(*) n FROM inventario_itens WHERE divergencia IS NOT NULL AND aprovado_em IS NULL AND COALESCE(excluido, 0) = 0`),
      env.DB.prepare(`
        SELECT r.id, r.tipo, r.status, r.data_programada, cl.nome cliente_nome,
          ce.codigo cil_entrega_codigo, cr.codigo cil_recolha_codigo
        FROM rotas_paradas r
        JOIN clientes cl ON cl.id = r.cliente_id
        LEFT JOIN cilindros ce ON ce.id = r.cilindro_entrega_id
        LEFT JOIN cilindros cr ON cr.id = r.cilindro_recolha_id
        WHERE r.status NOT IN ('concluido','cancelado') AND r.data_programada IS NOT NULL AND r.data_programada < ?
        ORDER BY r.data_programada ASC LIMIT 30
      `).bind(hoje),
    ]),
  ]);

  const cils = matData.cilindros.filter((c) => c.condicao_op !== 'baixado');
  const proprios = cils.filter((c) => c.propriedade === 'play');
  const deClientes = cils.filter((c) => c.propriedade !== 'play');
  const inspecoesVencendo = cils.filter((c) => ['vencido', 'a_vencer'].includes(c.teste)).length;
  const inspecoesVencidas = cils.filter((c) => c.teste === 'vencido').length;
  const extraviados = cils.filter((c) => c.extraviado);

  let entregasProg = 0, trocasPend = 0, retiradasPend = 0;
  for (const r of extra[0].results) {
    if (r.tipo === 'entrega') entregasProg += r.n;
    else if (r.tipo === 'troca') trocasPend += r.n;
    else if (r.tipo === 'retirada' || r.tipo === 'devolucao') retiradasPend += r.n;
  }

  const entregasAtrasadasLista = extra[4]?.results || [];
  const comodatosAtivos = extra[1]?.results || [];
  const comodatosVencidosNoCliente = comodatosAtivos.filter((k) => k.status === 'aberto' && k.regime !== 'troca_livre' && k.localizacao === 'no_cliente' && prazoComodato(k) < hoje).length;
  let diariasACobrarQtd = 0, diariasACobrarValor = 0;
  for (const k of comodatosAtivos) {
    const cc = contaCorrenteDiaria(k, hoje);
    if (cc.diasAtraso > 0 && cc.saldo > 0) {
      diariasACobrarQtd++;
      diariasACobrarValor = round2(diariasACobrarValor + cc.saldo);
    }
  }
  const avisosRecolhimento = await calcularAvisosRecolhimento(env, matData.cilindros, hoje);

  return {
    hoje,
    patrimonial: {
      total_ativos: cils.length,
      total_proprios: proprios.length,
      total_terceiros: deClientes.length,
      disponiveis: matData.matriz.totais.cheios_disponiveis,
      vazios_na_play: matData.matriz.totais.vazios_na_play,
      em_clientes: matData.matriz.totais.nos_clientes,
      em_transporte: matData.matriz.totais.em_transporte,
      no_fornecedor: matData.matriz.totais.no_fornecedor,
      em_manutencao: matData.matriz.totais.em_manutencao,
      extraviados: extraviados.length,
      bloqueados: matData.matriz.totais.bloqueados,
      m3_total_frota: matData.matriz.totais.m3_total_frota,
      m3_disponivel: matData.matriz.totais.m3_disponivel,
      m3_em_clientes: matData.matriz.totais.m3_em_clientes,
      ociosos_30d: utilData.resumo.parados_na_play_qtd + utilData.resumo.parados_em_clientes_qtd,
      taxa_utilizacao_media_pct: utilData.resumo.taxa_utilizacao_media_pct,
    },
    operacional: {
      esteira_aberta: entregasProg + trocasPend + retiradasPend,
      entregas_programadas: entregasProg,
      entregas_atrasadas: entregasAtrasadasLista.length,
      trocas_pendentes: trocasPend,
      retiradas_pendentes: retiradasPend,
      contratos_vencidos: comodatosVencidosNoCliente,
      diarias_a_cobrar_qtd: diariasACobrarQtd,
      diarias_a_cobrar_valor: diariasACobrarValor,
      contratos_sem_assinatura: extra[2].results[0]?.n || 0,
      inspecoes_vencendo: inspecoesVencendo,
      inspecoes_vencidas: inspecoesVencidas,
      tempo_medio_retorno_dias: utilData.resumo.tempo_medio_retorno_dias,
      divergencias_inventario: extra[3].results[0]?.n || 0,
    },
    matriz: matData.matriz,
    entregas_atrasadas_lista: entregasAtrasadasLista,
    avisos_recolhimento: avisosRecolhimento,
    recolhimentos_contadores: {
      total: avisosRecolhimento.length,
      atrasados: avisosRecolhimento.filter((x) => x.urgencia === 'atrasado').length,
      hoje: avisosRecolhimento.filter((x) => x.urgencia === 'hoje').length,
      em_breve: avisosRecolhimento.filter((x) => x.urgencia === 'em_breve').length,
      parados: avisosRecolhimento.filter((x) => x.urgencia === 'parado').length,
      fora_esteira: avisosRecolhimento.filter((x) => !x.ja_na_esteira).length,
    },
    extraviados_lista: extraviados.slice(0, 10).map((c) => ({
      codigo: c.codigo, tipo_nome: c.tipo_nome, m3: c.m3,
      cliente_nome: c.cliente_nome, dias: c.dias_na_situacao, obs: c.obs,
    })),
  };
}

// ---------- 5. EXPORTAÇÃO CSV PATRIMONIAL (UTF-8 BOM + ;) ----------
function csvCel(v) {
  const s = v == null ? '' : String(v).replace(/\r?\n/g, ' ');
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function gerarCSV(cabecalho, linhas) {
  return '\uFEFF' + [cabecalho.map(csvCel).join(';'), ...linhas.map((l) => l.map(csvCel).join(';'))].join('\r\n');
}

export async function exportarCSV(env, u, tipo) {
  if (!pode(u, 'exportar') && !u.gestao) throw new Erro(403, 'Sem permissão para exportar relatórios.');
  const data = hojeBR();

  if (tipo === 'cilindros') {
    const m = await matrizCilindros(env, u, new URLSearchParams());
    return {
      nome: `cilindros-patrimonio-${data}.csv`,
      csv: gerarCSV(
        ['Código', 'Nº Série', 'Capacidade', 'm³', 'Propriedade', 'Fabricante', 'Localização', 'Condição', 'Custódia/Vínculo', 'Cliente', 'Contrato', 'Prazo', 'Dias na Situação', 'Validade Teste', 'Status Teste', 'Próxima Ação'],
        m.cilindros.map((c) => [c.codigo, c.numero_gravado, c.tipo_nome, c.m3, c.propriedade, c.fabricante, c.localizacao_nome, c.condicao_op_nome, c.situacao_com_nome, c.cliente_nome, c.contrato_codigo, c.limite, c.dias_na_situacao, c.validade_teste, c.teste, c.proxima_acao?.label]),
      ),
    };
  }
  if (tipo === 'operacoes' || tipo === 'movimentacoes') {
    const rows = (await env.DB.prepare(`
      SELECT op.id, op.em, op.tipo, op.status, cl.nome cliente, cs.codigo sai, cr.codigo ret, cd.codigo dest, us.nome operador, op.evidencia, op.obs
      FROM cilindro_operacoes op
      LEFT JOIN clientes cl ON cl.id = op.cliente_id
      LEFT JOIN cilindros cs ON cs.id = op.cilindro_saida_id
      LEFT JOIN cilindros cr ON cr.id = op.cilindro_retorno_id
      LEFT JOIN cilindros cd ON cd.id = op.cilindro_destino_id
      LEFT JOIN usuarios us ON us.id = op.usuario_id
      ORDER BY op.id DESC LIMIT 2000
    `).all()).results;
    return {
      nome: `movimentacoes-cilindros-${data}.csv`,
      csv: gerarCSV(
        ['ID', 'Data/Hora', 'Tipo', 'Status', 'Cliente', 'Cilindro Saída', 'Cilindro Retorno', 'Cilindro Alvo', 'Operador', 'Evidência', 'Observações'],
        rows.map((r) => [r.id, r.em, r.tipo, r.status, r.cliente, r.sai, r.ret, r.dest, r.operador, r.evidencia, r.obs]),
      ),
    };
  }
  if (tipo === 'clientes') {
    const rows = (await env.DB.prepare(`
      SELECT cl.id, cl.nome, cl.nome_fantasia, cl.documento, cl.whatsapp, cl.endereco, cl.bairro, cl.cidade, cl.responsavel_compras,
        (SELECT count(*) FROM cilindros c WHERE c.cliente_id = cl.id AND c.localizacao = 'no_cliente' AND c.condicao_op != 'baixado') cils_posse
      FROM clientes cl ORDER BY cl.nome
    `).all()).results;
    return {
      nome: `clientes-custodia-${data}.csv`,
      csv: gerarCSV(
        ['ID', 'Nome/Razão Social', 'Nome Fantasia', 'CPF/CNPJ', 'WhatsApp', 'Endereço', 'Bairro', 'Cidade', 'Responsável', 'Cilindros em Posse'],
        rows.map((r) => [r.id, r.nome, r.nome_fantasia, r.documento, r.whatsapp, r.endereco, r.bairro, r.cidade, r.responsavel_compras, r.cils_posse]),
      ),
    };
  }
  if (tipo === 'utilizacao' || tipo === 'produtividade') {
    const p = await utilizacaoAtivos(env, u, new URLSearchParams());
    const lista = p.todos_cilindros || [...p.mais_utilizados, ...p.menos_utilizados.filter((x) => !p.mais_utilizados.some((y) => y.id === x.id))];
    return {
      nome: `utilizacao-ativos-${data}.csv`,
      csv: gerarCSV(
        ['Código', 'Capacidade', 'm³', 'Localização', 'Cliente', 'Ciclos', 'Dias na Play', 'Dias em Clientes', 'Dias em Manutenção', 'Dias Sem Mov.', 'Taxa Utilização %', 'Manutenções', 'Extraviado'],
        lista.map((c) => [c.codigo, c.tipo, c.m3, c.localizacao, c.cliente_nome, c.ciclos, c.dias_play, c.dias_cliente, c.dias_manutencao, c.dias_sem_mov, c.utilizacao_pct, c.manutencoes, c.extraviado ? 'SIM' : 'NÃO']),
      ),
    };
  }
  if (tipo === 'contratos') {
    const rows = (await env.DB.prepare(`SELECT codigo, tipo, titulo, cliente_nome, cliente_doc, data_retirada, data_devolucao, status, assinado_em, renovacoes FROM contratos ORDER BY id DESC LIMIT 2000`).all()).results;
    return {
      nome: `contratos-cilindros-${data}.csv`,
      csv: gerarCSV(
        ['Código', 'Tipo', 'Título', 'Cliente', 'CPF/CNPJ', 'Retirada', 'Devolução', 'Status', 'Assinado Em', 'Renovações'],
        rows.map((r) => [r.codigo, r.tipo, r.titulo, r.cliente_nome, r.cliente_doc, r.data_retirada, r.data_devolucao, r.status, r.assinado_em, r.renovacoes]),
      ),
    };
  }
  if (tipo === 'auditoria') {
    const rows = (await env.DB.prepare(`SELECT a.id, a.em, u.nome usuario, a.acao, a.alvo, a.detalhe, a.motivo, a.estado_antes, a.estado_depois FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id ORDER BY a.id DESC LIMIT 2000`).all()).results;
    return {
      nome: `auditoria-patrimonio-${data}.csv`,
      csv: gerarCSV(
        ['ID', 'Data/Hora', 'Usuário', 'Ação', 'Alvo', 'Detalhe', 'Motivo', 'Estado Antes', 'Estado Depois'],
        rows.map((r) => [r.id, r.em, r.usuario, r.acao, r.alvo, r.detalhe, r.motivo, r.estado_antes, r.estado_depois]),
      ),
    };
  }
  throw new Erro(400, 'Tipo de exportação inválido.');
}

// ---------- 6. TRILHA DE AUDITORIA ----------
export async function listarAuditoria(env, u, q) {
  if (!pode(u, 'auditoria') && !u.gestao) throw new Erro(403, 'Sem acesso à trilha de auditoria.');
  const lim = Math.min(200, Math.max(20, parseInt(q?.get('limit') || '100', 10)));
  const acao = q?.get('acao') || '';
  const where = acao ? 'WHERE a.acao LIKE ?' : '';
  const stmt = env.DB.prepare(`
    SELECT a.*, u.nome usuario_nome
    FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id
    ${where} ORDER BY a.id DESC LIMIT ?
  `);
  const res = acao ? await stmt.bind(`%${acao}%`, lim).all() : await stmt.bind(lim).all();
  return res.results;
}

// ---------- 7. RELATÓRIO ANTIFRAUDE E EXCEÇÕES (SÓ GESTÃO / JOW) ----------
export async function relatorioExcecoes(env, u, q = null) {
  if (!u?.gestao) throw new Erro(403, 'Relatório antifraude e exceções é exclusivo da Gestão.');
  const dias = Math.min(365, Math.max(1, parseInt(q?.get('dias') || '30', 10)));
  const desde = somarDias(hojeBR(), -dias);
  const p = await params(env);
  const custoM3 = num(p.custo_m3) || 165;

  const [invMexidos, itensMexidos, naoMedidos, estornos, perdas, negados, sensiveis] = await env.DB.batch([
    env.DB.prepare(`
      SELECT s.id, s.localizacao, s.status, s.criado_em, s.editado, s.editado_em, s.editado_motivo, s.edicoes_qtd,
        s.excluido, s.excluido_em, s.excluido_motivo,
        uc.nome criado_nome, ue.nome editado_nome, ux.nome excluido_nome
      FROM inventario_sessoes s
      LEFT JOIN usuarios uc ON uc.id = s.criado_por
      LEFT JOIN usuarios ue ON ue.id = s.editado_por
      LEFT JOIN usuarios ux ON ux.id = s.excluido_por
      WHERE COALESCE(s.editado, 0) = 1 OR COALESCE(s.excluido, 0) = 1
      ORDER BY COALESCE(s.excluido_em, s.editado_em, s.criado_em) DESC LIMIT 60
    `),
    env.DB.prepare(`
      SELECT i.id, i.sessao_id, i.codigo, i.editado, i.editado_em, i.editado_motivo,
        i.excluido, i.excluido_em, i.excluido_motivo,
        ue.nome editado_nome, ux.nome excluido_nome
      FROM inventario_itens i
      LEFT JOIN usuarios ue ON ue.id = i.editado_por
      LEFT JOIN usuarios ux ON ux.id = i.excluido_por
      WHERE COALESCE(i.editado, 0) = 1 OR COALESCE(i.excluido, 0) = 1
      ORDER BY COALESCE(i.excluido_em, i.editado_em) DESC LIMIT 80
    `),
    env.DB.prepare(`
      SELECT op.id, op.em, op.tipo, op.obs, us.nome usuario_nome,
        COALESCE(cr.codigo, cd.codigo) cilindro_codigo
      FROM cilindro_operacoes op
      LEFT JOIN usuarios us ON us.id = op.usuario_id
      LEFT JOIN cilindros cr ON cr.id = op.cilindro_retorno_id
      LEFT JOIN cilindros cd ON cd.id = op.cilindro_destino_id
      WHERE op.tipo_medicao = 'nao_aferido' AND CASE WHEN length(op.em) > 10 THEN substr(datetime(op.em, '-3 hours'), 1, 10) ELSE substr(op.em, 1, 10) END >= ?
      ORDER BY op.id DESC LIMIT 60
    `).bind(desde),
    env.DB.prepare(`
      SELECT op.id, op.em, op.estorno_de, op.obs, us.nome usuario_nome,
        COALESCE(cs.codigo, cr.codigo, cd.codigo) cilindro_codigo
      FROM cilindro_operacoes op
      LEFT JOIN usuarios us ON us.id = op.usuario_id
      LEFT JOIN cilindros cs ON cs.id = op.cilindro_saida_id
      LEFT JOIN cilindros cr ON cr.id = op.cilindro_retorno_id
      LEFT JOIN cilindros cd ON cd.id = op.cilindro_destino_id
      WHERE op.tipo = 'estorno' AND CASE WHEN length(op.em) > 10 THEN substr(datetime(op.em, '-3 hours'), 1, 10) ELSE substr(op.em, 1, 10) END >= ?
      ORDER BY op.id DESC LIMIT 60
    `).bind(desde),
    env.DB.prepare(`
      SELECT op.id, op.em, op.volume_transferido, op.perda_m3, op.obs, us.nome usuario_nome,
        co.codigo origem_codigo, cd.codigo destino_codigo
      FROM cilindro_operacoes op
      LEFT JOIN usuarios us ON us.id = op.usuario_id
      LEFT JOIN cilindros co ON co.id = op.cilindro_origem_id
      LEFT JOIN cilindros cd ON cd.id = op.cilindro_destino_id
      WHERE op.tipo = 'preparacao' AND COALESCE(op.perda_m3, 0) > 0 AND CASE WHEN length(op.em) > 10 THEN substr(datetime(op.em, '-3 hours'), 1, 10) ELSE substr(op.em, 1, 10) END >= ?
      ORDER BY op.id DESC LIMIT 60
    `).bind(desde),
    env.DB.prepare(`
      SELECT a.id, a.em, a.alvo, a.detalhe, a.ip, u.nome usuario_nome, u.funcao
      FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id
      WHERE a.acao = 'acesso_negado' AND CASE WHEN length(a.em) > 10 THEN substr(datetime(a.em, '-3 hours'), 1, 10) ELSE substr(a.em, 1, 10) END >= ?
      ORDER BY a.id DESC LIMIT 80
    `).bind(desde),
    env.DB.prepare(`
      SELECT a.id, a.em, a.acao, a.alvo, a.detalhe, a.motivo, a.estado_antes, a.estado_depois, a.ip, u.nome usuario_nome
      FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id
      WHERE a.acao IN (
        'inventario_editado','inventario_excluido','inventario_item_editado','inventario_item_excluido',
        'mov_estornada','usuario_desativado','usuario_permissoes_alteradas','parametros',
        'contrato_renovado','contrato_arquivado','acesso_negado'
      ) AND CASE WHEN length(a.em) > 10 THEN substr(datetime(a.em, '-3 hours'), 1, 10) ELSE substr(a.em, 1, 10) END >= ?
      ORDER BY a.id DESC LIMIT 100
    `).bind(desde),
  ]);

  const perdasList = perdas.results.map((x) => ({
    ...x,
    custo_perda: round2(num(x.perda_m3) * custoM3),
  }));
  const perdaTotalM3 = round2(perdasList.reduce((s, x) => s + num(x.perda_m3), 0));

  return {
    periodo_dias: dias,
    resumo: {
      inventarios_mexidos: invMexidos.results.length,
      itens_inventario_mexidos: itensMexidos.results.length,
      devolucoes_nao_medidas: naoMedidos.results.length,
      estornos: estornos.results.length,
      perdas_enchimento_qtd: perdasList.length,
      perda_total_m3: perdaTotalM3,
      perda_total_reais: round2(perdaTotalM3 * custoM3),
      acessos_negados: negados.results.length,
      total_alertas: invMexidos.results.length + naoMedidos.results.length + estornos.results.length + negados.results.length,
    },
    inventarios_mexidos: invMexidos.results,
    itens_inventario_mexidos: itensMexidos.results,
    devolucoes_nao_medidas: naoMedidos.results,
    estornos: estornos.results,
    perdas_enchimento: perdasList,
    acessos_negados: negados.results,
    alteracoes_sensiveis: sensiveis.results,
  };
}

// ---------- 8. NÍVEL 3 (GESTAO.md): BALANÇO FÍSICO DE GÁS (DIÁRIO / SEMANAL / MENSAL) ----------
export async function balancoGas(env, u, q = null) {
  if (!u?.gestao && !pode(u, 'operacoes') && !pode(u, 'inventario')) {
    throw new Erro(403, 'Sem acesso ao balanço físico de gás.');
  }
  const dias = Math.min(365, Math.max(1, parseInt(q?.get('dias') || '7', 10)));
  const hoje = hojeBR();
  const desde = somarDias(hoje, -(dias - 1));
  const p = await params(env);
  const custoPadrao = num(p.custo_m3) || 165;

  const [opsRes, cilsPlayRes, aberturaRes, invDivsRes] = await env.DB.batch([
    env.DB.prepare(`
      SELECT op.tipo, op.status, op.volume_antes, op.volume_depois, op.volume_transferido,
        op.perda_m3, op.preco_m3, op.tipo_medicao, op.em,
        cs.tipo tipo_saida, ts.m3 cap_saida
      FROM cilindro_operacoes op
      LEFT JOIN cilindros cs ON cs.id = op.cilindro_saida_id
      LEFT JOIN cilindro_tipos ts ON ts.codigo = cs.tipo
      WHERE op.status != 'cancelado' AND CASE WHEN length(op.em) > 10 THEN substr(datetime(op.em, '-3 hours'), 1, 10) ELSE substr(op.em, 1, 10) END >= ?
      ORDER BY op.id ASC
    `).bind(desde),
    env.DB.prepare(`
      SELECT c.id, c.codigo, c.gas_m3, c.condicao_op, t.m3
      FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo
      WHERE c.localizacao = 'na_play' AND c.condicao_op != 'baixado'
    `),
    env.DB.prepare(`
      SELECT id, tipo, saldo_gas_medido_m3, criado_em, fechado_em
      FROM inventario_sessoes
      WHERE COALESCE(excluido, 0) = 0 AND saldo_gas_medido_m3 IS NOT NULL
        AND tipo IN ('abertura', 'completo')
        AND CASE WHEN length(COALESCE(fechado_em, criado_em)) > 10 THEN substr(datetime(COALESCE(fechado_em, criado_em), '-3 hours'), 1, 10) ELSE substr(COALESCE(fechado_em, criado_em), 1, 10) END <= ?
      ORDER BY id DESC LIMIT 1
    `).bind(desde),
    env.DB.prepare(`
      SELECT count(*) n FROM inventario_itens i
      JOIN inventario_sessoes s ON s.id = i.sessao_id
      WHERE COALESCE(s.excluido, 0) = 0 AND COALESCE(i.excluido, 0) = 0
        AND i.divergencia IS NOT NULL AND i.aprovado_em IS NULL
        AND CASE WHEN length(s.criado_em) > 10 THEN substr(datetime(s.criado_em, '-3 hours'), 1, 10) ELSE substr(s.criado_em, 1, 10) END >= ?
    `).bind(desde),
  ]);

  let entradasFornM3 = 0, valorNotasReais = 0, entregueCliM3 = 0, residualRetM3 = 0;
  let usoInternoM3 = 0, perdaEnchM3 = 0, saiuOrigensM3 = 0;
  let devTotal = 0, devMedidas = 0, devNaoMedidas = 0;
  let ajustesM3 = 0;

  for (const op of opsRes.results) {
    if (op.tipo === 'retorno_fornecedor') {
      const v = num(op.volume_depois);
      entradasFornM3 = round2(entradasFornM3 + v);
      valorNotasReais = round2(valorNotasReais + v * (num(op.preco_m3) || custoPadrao));
    } else if (op.tipo === 'entrega' || op.tipo === 'troca') {
      const vEnt = op.volume_antes != null ? num(op.volume_antes) : num(op.cap_saida);
      entregueCliM3 = round2(entregueCliM3 + vEnt);
    }
    if (op.tipo === 'retirada' || op.tipo === 'devolucao' || op.tipo === 'troca') {
      devTotal++;
      if (op.tipo_medicao === 'nao_aferido' || op.volume_depois == null) {
        devNaoMedidas++;
      } else {
        devMedidas++;
        residualRetM3 = round2(residualRetM3 + num(op.volume_depois));
      }
    }
    if (op.tipo === 'uso_interno' || op.tipo === 'encerrar_uso_interno') {
      if (op.status === 'concluido') {
        const cons = op.volume_transferido != null ? num(op.volume_transferido) : Math.max(0, num(op.volume_antes) - num(op.volume_depois));
        usoInternoM3 = round2(usoInternoM3 + cons);
      }
    }
    if (op.tipo === 'preparacao' && op.status === 'concluido') {
      const tr = num(op.volume_transferido);
      const pe = num(op.perda_m3);
      perdaEnchM3 = round2(perdaEnchM3 + pe);
      saiuOrigensM3 = round2(saiuOrigensM3 + tr + pe);
    }
    if (op.tipo === 'ajuste_inventario') {
      ajustesM3 = round2(ajustesM3 + num(op.volume_depois) - num(op.volume_antes));
    }
  }

  let saldoMedidoM3 = 0, semMedicaoNaPlay = 0;
  for (const c of cilsPlayRes.results) {
    if (c.gas_m3 == null || c.gas_m3 === '') semMedicaoNaPlay++;
    else saldoMedidoM3 = round2(saldoMedidoM3 + num(c.gas_m3));
  }

  const invRef = aberturaRes.results[0] || null;
  const liquidoPeriodo = round2(entradasFornM3 - entregueCliM3 + residualRetM3 - usoInternoM3 - perdaEnchM3);
  const saldoInicialEstimado = !invRef;
  let saldoInicialM3 = 0;
  if (invRef) {
    // Se o inventário de referência foi feito ANTES de `desde`, soma o líquido entre a data do inventário e `desde`
    const invData = String(invRef.fechado_em || invRef.criado_em || '').slice(0, 10);
    let deltaIntermediario = 0;
    if (invData && invData < desde) {
      const opsInt = (await env.DB.prepare(`
        SELECT op.tipo, op.status, op.volume_antes, op.volume_depois, op.volume_transferido, op.perda_m3, op.tipo_medicao, ts.m3 cap_saida
        FROM cilindro_operacoes op
        LEFT JOIN cilindros cs ON cs.id = op.cilindro_saida_id
        LEFT JOIN cilindro_tipos ts ON ts.codigo = cs.tipo
        WHERE op.status != 'cancelado'
          AND substr(datetime(op.em, '-3 hours'), 1, 10) > ?
          AND substr(datetime(op.em, '-3 hours'), 1, 10) < ?
      `).bind(invData, desde).all()).results || [];
      for (const op of opsInt) {
        if (op.tipo === 'retorno_fornecedor') deltaIntermediario = round2(deltaIntermediario + num(op.volume_depois));
        else if (op.tipo === 'entrega' || op.tipo === 'troca') deltaIntermediario = round2(deltaIntermediario - (op.volume_antes != null ? num(op.volume_antes) : num(op.cap_saida)));
        if ((op.tipo === 'retirada' || op.tipo === 'devolucao' || op.tipo === 'troca') && op.tipo_medicao !== 'nao_aferido' && op.volume_depois != null) {
          deltaIntermediario = round2(deltaIntermediario + num(op.volume_depois));
        }
        if ((op.tipo === 'uso_interno' || op.tipo === 'encerrar_uso_interno') && op.status === 'concluido') {
          deltaIntermediario = round2(deltaIntermediario - (op.volume_transferido != null ? num(op.volume_transferido) : Math.max(0, num(op.volume_antes) - num(op.volume_depois))));
        }
        if (op.tipo === 'preparacao' && op.status === 'concluido') {
          deltaIntermediario = round2(deltaIntermediario - num(op.perda_m3));
        }
      }
    }
    saldoInicialM3 = round2(Math.max(0, num(invRef.saldo_gas_medido_m3) + deltaIntermediario));
  } else {
    saldoInicialM3 = round2(Math.max(0, saldoMedidoM3 - liquidoPeriodo - ajustesM3));
  }

  const saldoEsperadoM3 = round2(saldoInicialM3 + liquidoPeriodo);
  const diferencaM3 = round2(saldoMedidoM3 - saldoEsperadoM3);
  const perdaTotalM3 = round2(Math.max(0, -diferencaM3));
  const perdaTotalPct = entradasFornM3 > 0 ? round2((perdaTotalM3 / entradasFornM3) * 100) : 0;
  const perdaEnchPct = saiuOrigensM3 > 0 ? round2((perdaEnchM3 / saiuOrigensM3) * 100) : 0;
  const devMedidasPct = devTotal > 0 ? round2((devMedidas / devTotal) * 100) : 100;
  const custoRealM3 = entradasFornM3 > 0 ? round2(valorNotasReais / entradasFornM3) : custoPadrao;
  const metaPerdaPct = 2;
  const alertaPerda = perdaTotalPct > metaPerdaPct || perdaEnchPct > metaPerdaPct;

  const out = {
    periodo_dias: dias,
    desde,
    ate: hoje,
    dono: 'Estoque',
    quem_decide: 'Gestão',
    meta_perda_pct: metaPerdaPct,
    saldo_inicial_m3: saldoInicialM3,
    saldo_inicial_estimado: saldoInicialEstimado,
    aviso_base: saldoInicialEstimado ? 'Sem inventário de abertura anterior ao período — saldo inicial estimado (registre um Inventário de Abertura para auditar perdas invisíveis).' : null,
    inventario_referencia_id: invRef?.id || null,
    entradas_fornecedor_m3: entradasFornM3,
    entregue_clientes_m3: entregueCliM3,
    residual_retornado_m3: residualRetM3,
    uso_interno_m3: usoInternoM3,
    perda_enchimento_m3: perdaEnchM3,
    perda_enchimento_pct: perdaEnchPct,
    saldo_esperado_m3: saldoEsperadoM3,
    saldo_medido_m3: saldoMedidoM3,
    diferenca_m3: diferencaM3,
    perda_total_m3: perdaTotalM3,
    perda_total_pct: perdaTotalPct,
    sem_medicao_na_play_qtd: semMedicaoNaPlay,
    devolucoes_total: devTotal,
    devolucoes_medidas: devMedidas,
    devolucoes_sem_leitura: devNaoMedidas,
    devolucoes_medidas_pct: devMedidasPct,
    divergencias_inventario_periodo: invDivsRes.results[0]?.n || 0,
    alerta_perda: alertaPerda,
    alerta_regra_zero_alvaro: devNaoMedidas > 0,
  };

  // Princípio 3 do GESTAO.md: valores em R$ só para a Gestão/Sócios
  if (u.gestao) {
    out.custo_m3_referencia = custoRealM3;
    out.valor_notas_reais = valorNotasReais;
    out.custo_perda_enchimento_reais = round2(perdaEnchM3 * custoRealM3);
    out.custo_diferenca_reais = round2(diferencaM3 * custoRealM3);
  }
  return out;
}

// ---------- 9. NÍVEL 4 (GESTAO.md): FILA DO DIA POR PESSOA + REGRAS ZERO ----------
function mapearPessoaFila(u, pedida) {
  const validas = ['jow', 'alvaro', 'wagner', 'alzira', 'vendedoras'];
  if (u?.gestao) return validas.includes(pedida) ? pedida : 'jow';
  if (['estoque', 'operacao'].includes(u?.funcao)) return 'alvaro';
  if (['motorista', 'entrega'].includes(u?.funcao)) return 'wagner';
  if (['coordenacao', 'financeiro'].includes(u?.funcao)) return 'alzira';
  return 'vendedoras';
}

export async function filaDoDia(env, u, q = null) {
  const hoje = hojeBR();
  const amanha = somarDias(hoje, 1);
  const ha15d = somarDias(hoje, -15);
  const pessoa = mapearPessoaFila(u, q?.get('pessoa') || '');

  const [
    entAtrasRes,
    semAssRes,
    semManoRes,
    divInvRes,
    paradasRes,
    cilsRes,
    comAbRes,
    ctrsSemAssRes,
    pedProrrRes,
    invCicRes,
    devRecRes,
  ] = await env.DB.batch([
    env.DB.prepare(`SELECT count(*) n FROM rotas_paradas WHERE status NOT IN ('concluido','cancelado') AND data_programada IS NOT NULL AND data_programada < ?`).bind(hoje),
    env.DB.prepare(`SELECT count(*) n FROM cilindros c LEFT JOIN contratos ct ON ct.id = c.contrato_ativo_id WHERE c.localizacao = 'no_cliente' AND c.propriedade = 'play' AND c.condicao_op != 'baixado' AND (ct.id IS NULL OR ct.assinado_em IS NULL)`),
    env.DB.prepare(`SELECT count(*) n FROM cilindros WHERE localizacao IN ('na_play','em_transporte') AND condicao_op != 'baixado' AND gas_m3 IS NULL`),
    env.DB.prepare(`SELECT count(*) n FROM inventario_itens i JOIN inventario_sessoes s ON s.id = i.sessao_id WHERE COALESCE(s.excluido, 0) = 0 AND COALESCE(i.excluido, 0) = 0 AND i.divergencia IS NOT NULL AND i.aprovado_em IS NULL`),
    env.DB.prepare(`
      SELECT r.id, r.tipo, r.status, r.prioridade, r.data_programada, r.endereco, r.bairro, r.obs,
        cl.nome cliente_nome, cl.whatsapp cliente_whatsapp,
        ce.codigo cil_entrega_codigo, cr.codigo cil_recolha_codigo,
        ${sqlContratoDaSaida('r')}
      FROM rotas_paradas r
      JOIN clientes cl ON cl.id = r.cliente_id
      LEFT JOIN cilindros ce ON ce.id = r.cilindro_entrega_id
      LEFT JOIN cilindros cr ON cr.id = r.cilindro_recolha_id
      LEFT JOIN contratos ct ON ct.id = r.contrato_id
      WHERE r.status NOT IN ('concluido','cancelado')
      ORDER BY (r.data_programada < ?) DESC, COALESCE(r.data_programada, '9999') ASC, r.id ASC
      LIMIT 60
    `).bind(hoje),
    env.DB.prepare(`
      SELECT c.id, c.codigo, c.tipo, c.localizacao, c.condicao_op, c.gas_m3, c.validade_teste,
        t.nome tipo_nome, t.m3, cl.nome cliente_nome
      FROM cilindros c
      JOIN cilindro_tipos t ON t.codigo = c.tipo
      LEFT JOIN clientes cl ON cl.id = c.cliente_id
      WHERE c.condicao_op != 'baixado'
      ORDER BY t.ordem, c.codigo
    `),
    env.DB.prepare(`
      SELECT k.*, c.codigo cilindro_codigo, t.nome tipo_nome, cl.nome cliente_nome, cl.whatsapp cliente_whatsapp, cl.telefone cliente_telefone
      FROM comodatos k
      JOIN cilindros c ON c.id = k.cilindro_id
      JOIN cilindro_tipos t ON t.codigo = c.tipo
      JOIN clientes cl ON cl.id = k.cliente_id
      WHERE ${SQL_FILTRO_COMODATOS_PENDENTES}
      ORDER BY k.entregue_em ASC
    `),
    env.DB.prepare(`
      SELECT ct.id, ct.codigo, ct.cliente_nome, ct.cliente_telefone, ct.data_devolucao, ct.token,
        (SELECT count(*) FROM cilindros c WHERE c.contrato_ativo_id = ct.id AND c.localizacao = 'no_cliente') na_rua
      FROM contratos ct
      WHERE ct.status NOT IN ('arquivado','cancelado') AND ct.assinado_em IS NULL
      ORDER BY na_rua DESC, ct.id DESC LIMIT 40
    `),
    env.DB.prepare(`
      SELECT p.id, p.contrato_id, p.comodato_id, p.dias, p.motivo, p.solicitado_em,
        cl.nome cliente_nome, ct.codigo contrato_codigo, ct.data_devolucao,
        ci.codigo cilindro_codigo, us.nome solicitado_por_nome
      FROM prorrogacao_pedidos p
      LEFT JOIN clientes cl ON cl.id = p.cliente_id
      LEFT JOIN contratos ct ON ct.id = p.contrato_id
      LEFT JOIN comodatos k ON k.id = p.comodato_id
      LEFT JOIN cilindros ci ON ci.id = COALESCE(k.cilindro_id, ct.cilindro_id)
      LEFT JOIN usuarios us ON us.id = p.solicitado_por
      WHERE p.status = 'pendente'
      ORDER BY p.id ASC LIMIT 40
    `),
    env.DB.prepare(`SELECT id, tipo, localizacao, esperados_qtd, escaneados_qtd, divergencias_qtd, criado_em FROM inventario_sessoes WHERE status = 'aberta' AND COALESCE(excluido, 0) = 0 ORDER BY id DESC LIMIT 5`),
    env.DB.prepare(`
      SELECT cl.id cliente_id, cl.nome cliente_nome, cl.whatsapp, cl.telefone, max(k.devolvido_em) ultima_devolucao
      FROM comodatos k
      JOIN clientes cl ON cl.id = k.cliente_id
      WHERE k.status = 'encerrado' AND k.devolvido_em >= ?
        AND NOT EXISTS (SELECT 1 FROM cilindros c WHERE c.cliente_id = cl.id AND c.localizacao = 'no_cliente')
      GROUP BY cl.id
      ORDER BY ultima_devolucao DESC LIMIT 30
    `).bind(ha15d),
  ]);

  const regrasZero = [
    { chave: 'entregas_atrasadas', titulo: 'Entregas/retiradas atrasadas', dono: 'Motorista', valor: entAtrasRes.results[0]?.n || 0, meta: 0 },
    { chave: 'saidas_sem_contrato_assinado', titulo: 'Saídas sem contrato assinado', dono: 'Motorista / Coordenação', valor: semAssRes.results[0]?.n || 0, meta: 0 },
    { chave: 'devolucoes_sem_manometro', titulo: 'Devoluções sem leitura do manômetro', dono: 'Estoque', valor: semManoRes.results[0]?.n || 0, meta: 0 },
    { chave: 'divergencias_inventario', titulo: 'Divergências de inventário sem decisão', dono: 'Estoque / Gestão', valor: divInvRes.results[0]?.n || 0, meta: 0 },
  ];

  const cils = cilsRes.results;
  const coms = comAbRes.results;
  const paradas = paradasRes.results.map((p) => ({
    ...p,
    atrasada: !!(p.data_programada && p.data_programada < hoje),
  }));

  // Monta fila específica para a pessoa selecionada
  const fila = {};

  if (pessoa === 'alvaro') {
    const aMedir = cils.filter((c) => c.localizacao === 'em_transporte' || (c.localizacao === 'na_play' && c.gas_m3 == null));
    const testes = cils.filter((c) => ['vencido', 'a_vencer'].includes(situacaoTeste(c.validade_teste, hoje, 90)));
    const porTam = new Map();
    for (const c of cils.filter((x) => x.localizacao === 'na_play')) {
      const it = porTam.get(c.tipo) || { tipo: c.tipo, nome: c.tipo_nome, prontos: 0, vazios: 0 };
      if (c.condicao_op === 'cheio') it.prontos++;
      else if (c.condicao_op === 'vazio' || c.condicao_op === 'aguardando_envase') it.vazios++;
      porTam.set(c.tipo, it);
    }
    fila.devolucoes_a_medir = aMedir.slice(0, 40);
    fila.inventarios_abertos = invCicRes.results;
    fila.testes_vencendo = testes.slice(0, 30);
    fila.estoque_por_tamanho = [...porTam.values()];
  } else if (pessoa === 'wagner') {
    const vencidosSemRota = [];
    const cilsEmRota = new Set(paradas.map((p) => p.cil_recolha_codigo).filter(Boolean));
    for (const k of coms.filter((x) => x.status === 'aberto' && x.regime !== 'troca_livre')) {
      const lim = prazoComodato(k);
      if (lim <= hoje && !cilsEmRota.has(k.cilindro_codigo)) {
        vencidosSemRota.push({
          cilindro_codigo: k.cilindro_codigo, tipo_nome: k.tipo_nome, cliente_nome: k.cliente_nome,
          limite: lim, dias_atraso: Math.max(0, diasEntre(lim, hoje)),
        });
      }
    }
    fila.paradas = paradas;
    fila.retiradas_vencidas = vencidosSemRota.slice(0, 30);
  } else if (pessoa === 'alzira') {
    const diarias = [];
    for (const k of coms) {
      const cc = contaCorrenteDiaria(k, hoje);
      if (cc.diasAtraso <= 0 || cc.saldo <= 0) continue;
      diarias.push({
        comodato_id: k.id, cliente_nome: k.cliente_nome, whatsapp: k.cliente_whatsapp || k.cliente_telefone || '',
        cilindro_codigo: k.cilindro_codigo, dias_atraso: cc.diasAtraso, saldo_cobrar: cc.saldo, status: cc.status, limite: cc.limite,
      });
    }
    fila.diarias_a_cobrar = diarias.slice(0, 40);
    fila.contratos_sem_assinatura = ctrsSemAssRes.results;
    fila.pedidos_prorrogacao = pedProrrRes.results;
  } else if (pessoa === 'vendedoras') {
    const vencendo = [];
    for (const k of coms.filter((x) => x.status === 'aberto' && x.regime !== 'troca_livre')) {
      const lim = prazoComodato(k);
      if (lim >= hoje && lim <= amanha) {
        vencendo.push({
          cliente_id: k.cliente_id, cliente_nome: k.cliente_nome, whatsapp: k.cliente_whatsapp || k.cliente_telefone || '',
          cilindro_codigo: k.cilindro_codigo, tipo_nome: k.tipo_nome, limite: lim,
          quando: lim === hoje ? 'Vence hoje' : 'Vence amanhã',
        });
      }
    }
    fila.vencendo_hoje_amanha = vencendo.slice(0, 30);
    fila.devolveram_recente = devRecRes.results;
  } else if (pessoa === 'jow') {
    const [bal, exc] = await Promise.all([
      balancoGas(env, u, new URLSearchParams('dias=7')),
      relatorioExcecoes(env, u, new URLSearchParams('dias=30')),
    ]);
    fila.pedidos_prorrogacao = pedProrrRes.results;
    fila.balanco_gas_7d = bal;
    fila.excecoes_resumo = exc.resumo;
    fila.acessos_negados = (exc.acessos_negados || []).slice(0, 10);
    fila.inventarios_mexidos = (exc.inventarios_mexidos || []).slice(0, 10);
  }

  return {
    hoje,
    pessoa,
    pode_trocar_visao: !!u?.gestao,
    regras_zero: regrasZero,
    regras_zero_violadas: regrasZero.filter((r) => r.valor > r.meta).length,
    fila,
  };
}
