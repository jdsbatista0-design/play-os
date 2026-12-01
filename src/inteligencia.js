// Inteligência Gerencial do Play OS Especialista em Cilindros de Gás Hélio:
// - Visão Geral (entender a operação em < 30 segundos — todos os KPIs clicáveis)
// - Matriz Consolidada por Capacidade + Lista/Kanban/Mapa
// - Produtividade Patrimonial (rankings + alertas 30/60/90/180d)
// - Planejamento da Meta de R$ 200.000/mês (Realizado vs. Meta vs. Projeção)
// - Exportação CSV compatível com Excel (UTF-8 BOM + ;) e Trilha de Auditoria

import { Erro, params } from './util.js';
import { pode, registrar } from './acesso.js';
import { hojeBR, num, round2, situacaoTeste, volumeCilindro, diasEntre, somarDias, prazoComodato } from './regras.js';
import {
  derivarEstado3D, proximaAcaoCilindro, calcularMatrizCapacidades,
  calcularProdutividadeCilindro, calcularMeta200k, CONDICOES_BLOQUEADAS,
  LABELS_LOCALIZACAO, LABELS_CONDICAO, LABELS_SITUACAO,
} from './regras_cilindros.js';
import { filaRecargasPreditivas } from './crm_helio.js';

// ---------- 1. MATRIZ CONSOLIDADA + TELA DE CILINDROS (Seção 6) ----------
export async function matrizCilindros(env, u, q) {
  const [p, lote] = await Promise.all([
    params(env),
    env.DB.batch([
      env.DB.prepare(`SELECT * FROM cilindro_tipos WHERE COALESCE(ativo, 1) = 1 ORDER BY ordem, m3`),
      env.DB.prepare(`
        SELECT c.*, t.nome tipo_nome, t.m3, t.preco_final, t.preco_especial,
          cl.nome cliente_nome, cl.telefone cliente_telefone, cl.whatsapp cliente_whatsapp,
          cl.endereco cliente_endereco, cl.bairro cliente_bairro, cl.cidade cliente_cidade, cl.lat cliente_lat, cl.lng cliente_lng,
          dono.nome dono_nome,
          k.id comodato_id, k.entregue_em, k.dias_livres, k.diaria, k.prorrogacao_dias, k.termo_aceite_em,
          ct.codigo contrato_codigo, ct.status contrato_status, ct.data_devolucao contrato_devolucao
        FROM cilindros c
        JOIN cilindro_tipos t ON t.codigo = c.tipo
        LEFT JOIN clientes cl ON cl.id = c.cliente_id
        LEFT JOIN clientes dono ON dono.id = c.dono_cliente_id
        LEFT JOIN comodatos k ON k.cilindro_id = c.id AND k.status = 'aberto'
        LEFT JOIN contratos ct ON ct.id = c.contrato_ativo_id
        ORDER BY t.ordem, c.codigo
      `),
    ]),
  ]);

  const tipos = lote[0].results;
  const hoje = hojeBR();
  const avisoDias = num(p.aviso_teste_dias || 90);

  const todos = lote[1].results.map((c) => {
    const est = derivarEstado3D(c);
    const teste = situacaoTeste(c.validade_teste, hoje, avisoDias);
    const refDt = String(c.ultima_mov_em || c.criado_em || hoje).slice(0, 10);
    const diasSituacao = Math.max(0, diasEntre(refDt, hoje));
    const diasAtraso = c.contrato_devolucao && est.localizacao === 'no_cliente' && c.contrato_devolucao < hoje
      ? Math.max(0, diasEntre(c.contrato_devolucao, hoje)) : 0;
    const item = {
      ...c,
      ...est,
      localizacao_nome: LABELS_LOCALIZACAO[est.localizacao] || est.localizacao,
      condicao_op_nome: LABELS_CONDICAO[est.condicao_op] || est.condicao_op,
      situacao_com_nome: LABELS_SITUACAO[est.situacao_com] || est.situacao_com,
      gas_m3_real: volumeCilindro(c, c.m3),
      teste,
      dias_na_situacao: diasSituacao,
      diasAtraso,
      bloqueado: CONDICOES_BLOQUEADAS.has(est.condicao_op) || est.localizacao === 'em_manutencao' || est.localizacao === 'desconhecida',
    };
    item.proxima_acao = proximaAcaoCilindro(item, hoje, avisoDias);
    if (!u.precos) { delete item.valor_aquisicao; delete item.diaria; delete item.preco_final; delete item.preco_especial; }
    return item;
  });

  const matriz = calcularMatrizCapacidades(tipos, todos);

  // Filtros opcionais vindos dos cliques na matriz ou busca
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
    if (bucket === 'bloqueados' && !c.bloqueado) return false;
    if (bucket === 'ativos' && c.condicao_op === 'baixado') return false;
    if (termo && !`${c.codigo} ${c.numero_gravado || ''} ${c.tipo} ${c.tipo_nome} ${c.cliente_nome || ''} ${c.fabricante || ''}`.toLowerCase().includes(termo)) return false;
    return true;
  });

  // Agrupamento de pontos com endereço válido para visualização de Mapa
  const pontosMapa = [];
  const porCli = new Map();
  for (const c of cilindros.filter((x) => x.localizacao === 'no_cliente' && x.cliente_id)) {
    const entry = porCli.get(c.cliente_id) || {
      cliente_id: c.cliente_id, cliente_nome: c.cliente_nome,
      endereco: [c.cliente_endereco, c.cliente_bairro, c.cliente_cidade].filter(Boolean).join(', '),
      bairro: c.cliente_bairro, cidade: c.cliente_cidade,
      lat: c.cliente_lat, lng: c.cliente_lng, cilindros: [], m3_total: 0,
    };
    entry.cilindros.push({ codigo: c.codigo, tipo: c.tipo, m3: c.m3, dias: c.dias_na_situacao });
    entry.m3_total = round2(entry.m3_total + num(c.m3));
    porCli.set(c.cliente_id, entry);
  }
  for (const v of porCli.values()) if (v.endereco) pontosMapa.push(v);

  return { tipos, matriz, cilindros, mapa: pontosMapa };
}

// ---------- 2. PRODUTIVIDADE PATRIMONIAL DOS CILINDROS (Seção 11) ----------
export async function produtividadePatrimonial(env, u, q) {
  const diasAlerta = Math.max(1, parseInt(q?.get('dias_parado') || '30', 10));
  const hoje = hojeBR();
  const [cilsRes, opsRes, movsRes, tiposRes] = await env.DB.batch([
    env.DB.prepare(`SELECT c.*, t.m3, t.nome tipo_nome, cl.nome cliente_nome FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo LEFT JOIN clientes cl ON cl.id = c.cliente_id WHERE c.condicao_op != 'baixado'`),
    env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE status != 'cancelado' ORDER BY em ASC`),
    env.DB.prepare(`SELECT cilindro_id, tipo, local_depois, em FROM movimentos ORDER BY id ASC`),
    env.DB.prepare(`SELECT * FROM cilindro_tipos WHERE COALESCE(ativo, 1) = 1 ORDER BY ordem`),
  ]);

  const opsPorCil = new Map();
  for (const op of opsRes.results) {
    const ids = new Set([op.cilindro_saida_id, op.cilindro_retorno_id, op.cilindro_origem_id, op.cilindro_destino_id].filter(Boolean));
    for (const cid of ids) {
      const arr = opsPorCil.get(cid) || []; arr.push(op); opsPorCil.set(cid, arr);
    }
  }
  const movsPorCil = new Map();
  for (const m of movsRes.results) {
    const arr = movsPorCil.get(m.cilindro_id) || []; arr.push(m); movsPorCil.set(m.cilindro_id, arr);
  }

  const proprios = cilsRes.results
    .filter((c) => c.propriedade === 'play')
    .map((c) => calcularProdutividadeCilindro(c, opsPorCil.get(c.id) || [], movsPorCil.get(c.id) || [], hoje));

  const maisProdutivos = [...proprios].sort((a, b) => b.receita_total - a.receita_total || b.ciclos - a.ciclos).slice(0, 15);
  const menosProdutivos = [...proprios].sort((a, b) => a.receita_total - b.receita_total || b.dias_sem_mov - a.dias_sem_mov).slice(0, 15);
  const paradosNaPlay = proprios.filter((c) => c.localizacao === 'na_play' && c.dias_sem_mov >= diasAlerta).sort((a, b) => b.dias_sem_mov - a.dias_sem_mov);
  const paradosEmClientes = proprios.filter((c) => c.localizacao === 'no_cliente' && c.dias_sem_mov >= diasAlerta).sort((a, b) => b.dias_sem_mov - a.dias_sem_mov);

  // Clientes que retêm mais ativos do que o consumo justifica (razão m³ alocado vs. consumo nos últimos 90d)
  const porCli = new Map();
  const cut90 = somarDias(hoje, -90);
  const vol90Cli = new Map();
  for (const op of opsRes.results) {
    if (op.cliente_id && ['entrega', 'troca'].includes(op.tipo) && String(op.em).slice(0, 10) >= cut90) {
      vol90Cli.set(op.cliente_id, round2((vol90Cli.get(op.cliente_id) || 0) + num(op.volume_comercializado)));
    }
  }
  for (const c of proprios.filter((x) => x.localizacao === 'no_cliente' && x.cliente_id)) {
    const x = porCli.get(c.cliente_id) || { cliente_id: c.cliente_id, cliente_nome: c.cliente_nome, qtd_cilindros: 0, m3_retido: 0, max_dias_parado: 0 };
    x.qtd_cilindros++;
    x.m3_retido = round2(x.m3_retido + c.m3);
    if (c.dias_sem_mov > x.max_dias_parado) x.max_dias_parado = c.dias_sem_mov;
    porCli.set(c.cliente_id, x);
  }
  const clientesExcessoAtivos = [...porCli.values()]
    .map((x) => {
      const m3_90d = vol90Cli.get(x.cliente_id) || 0;
      const giros90d = x.m3_retido > 0 ? round2(m3_90d / x.m3_retido) : 0;
      return { ...x, consumo_90d_m3: m3_90d, giros_90d: giros90d };
    })
    .filter((x) => x.giros_90d < 1.5 || x.max_dias_parado >= 45)
    .sort((a, b) => a.giros_90d - b.giros_90d || b.m3_retido - a.m3_retido);

  // Capacidades por procura e ociosidade
  const porCap = tiposRes.results.map((t) => {
    const lista = proprios.filter((c) => c.tipo === t.codigo);
    const total = lista.length;
    const emUso = lista.filter((c) => c.localizacao === 'no_cliente').length;
    const parados = lista.filter((c) => c.localizacao === 'na_play').length;
    const ciclos = lista.reduce((s, c) => s + c.ciclos, 0);
    const receita = round2(lista.reduce((s, c) => s + c.receita_total, 0));
    const utilizacao = total > 0 ? round2((emUso / total) * 100) : 0;
    return { codigo: t.codigo, nome: t.nome, m3: num(t.m3), total, em_uso: emUso, na_play: parados, ciclos, receita, utilizacao_pct: utilizacao };
  });

  // Alertas configuráveis (30 / 60 / 90 / 180 dias)
  const alertasParados = {
    d30: proprios.filter((c) => c.dias_sem_mov >= 30).length,
    d60: proprios.filter((c) => c.dias_sem_mov >= 60).length,
    d90: proprios.filter((c) => c.dias_sem_mov >= 90).length,
    d180: proprios.filter((c) => c.dias_sem_mov >= 180).length,
  };

  const capitalConhecido = round2(proprios.reduce((s, c) => s + num(c.valor_aquisicao), 0));
  const receitaTotalFrota = round2(proprios.reduce((s, c) => s + c.receita_total, 0));

  return {
    resumo: {
      total_proprios: proprios.length,
      capital_investido: u.precos ? capitalConhecido : undefined,
      receita_total: u.precos ? receitaTotalFrota : undefined,
      parados_na_play_qtd: paradosNaPlay.length,
      parados_em_clientes_qtd: paradosEmClientes.length,
      alertas_parados: alertasParados,
    },
    mais_produtivos: maisProdutivos,
    menos_produtivos: menosProdutivos,
    parados_na_play: paradosNaPlay,
    parados_em_clientes: paradosEmClientes,
    clientes_excesso_ativos: clientesExcessoAtivos,
    por_capacidade: porCap,
    todos: proprios,
  };
}

// ---------- 3. GESTÃO DA META DE R$ 200 MIL (Seção 15) ----------
export async function obterMeta200k(env, u) {
  if (!pode(u, 'meta') && !u.precos) throw new Erro(403, 'Sem acesso ao planejamento da meta.');
  const mesAtual = hojeBR().slice(0, 7);
  const [cfgRes, realRes, tiposRes, frotaRes] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM metas_helio WHERE chave = 'padrao'`),
    env.DB.prepare(`
      SELECT COALESCE(sum(receita), 0) receita_mes, COALESCE(sum(volume_comercializado), 0) volume_m3_mes, count(*) operacoes_mes
      FROM cilindro_operacoes WHERE status != 'cancelado' AND tipo IN ('entrega','troca') AND substr(em, 1, 7) = ?
    `).bind(mesAtual),
    env.DB.prepare(`SELECT * FROM cilindro_tipos WHERE COALESCE(ativo, 1) = 1 ORDER BY ordem`),
    env.DB.prepare(`
      SELECT count(*) qtd, COALESCE(sum(t.m3), 0) m3_total
      FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo
      WHERE c.propriedade = 'play' AND c.condicao_op NOT IN ('baixado','extraviado','inapto')
    `),
  ]);
  const cfg = cfgRes.results[0] || {};
  const real = realRes.results[0] || { receita_mes: 0, volume_m3_mes: 0, operacoes_mes: 0 };
  const frota = frotaRes.results[0] || { qtd: 0, m3_total: 0 };
  return {
    mes: mesAtual,
    ...calcularMeta200k(cfg, real, tiposRes.results, frota),
  };
}

export async function salvarMeta200k(env, u, b) {
  if (!pode(u, 'meta') && !u.gestao) throw new Erro(403, 'Somente Gestor/Admin/Financeiro altera parâmetros da meta.');
  await env.DB.prepare(`
    INSERT INTO metas_helio (chave, meta_receita, preco_medio_m3, custo_medio_m3, tributacao_pct, despesas_variaveis_pct, custos_fixos, volume_medio_cliente, ciclo_medio_dias, atualizado_por, atualizado_em)
    VALUES ('padrao',?,?,?,?,?,?,?,?,?,datetime('now'))
    ON CONFLICT(chave) DO UPDATE SET
      meta_receita=excluded.meta_receita, preco_medio_m3=excluded.preco_medio_m3, custo_medio_m3=excluded.custo_medio_m3,
      tributacao_pct=excluded.tributacao_pct, despesas_variaveis_pct=excluded.despesas_variaveis_pct, custos_fixos=excluded.custos_fixos,
      volume_medio_cliente=excluded.volume_medio_cliente, ciclo_medio_dias=excluded.ciclo_medio_dias, atualizado_por=excluded.atualizado_por, atualizado_em=datetime('now')
  `).bind(
    Math.max(1, num(b.meta_receita || 200000)), Math.max(1, num(b.preco_medio_m3 || 340)),
    Math.max(0, num(b.custo_medio_m3 || 145)), Math.max(0, num(b.tributacao_pct ?? 10)),
    Math.max(0, num(b.despesas_variaveis_pct ?? 6)), Math.max(0, num(b.custos_fixos || 38000)),
    Math.max(0.5, num(b.volume_medio_cliente || 7.8)), Math.max(1, parseInt(b.ciclo_medio_dias || 15, 10)),
    u.id
  ).run();
  await registrar(env, u.id, 'meta_atualizada', 'meta_200k', `Meta R$ ${num(b.meta_receita || 200000)}`);
  return obterMeta200k(env, u);
}

// Calcula lista priorizada de avisos de recolhimento (vencidos, vence hoje, próximos 3 dias, ou parados >=30d no cliente)
export async function calcularAvisosRecolhimento(env, cilsEnriquecidos = null, hoje = hojeBR()) {
  const [paradasAbertas, cilsRaw] = await Promise.all([
    env.DB.prepare(`SELECT cilindro_recolha_id, tipo, status FROM rotas_paradas WHERE status IN ('pendente','programado','em_rota','reagendado') AND cilindro_recolha_id IS NOT NULL`).all(),
    cilsEnriquecidos
      ? Promise.resolve(null)
      : env.DB.prepare(`
          SELECT c.*, t.nome tipo_nome, t.m3,
            cl.nome cliente_nome, cl.telefone cliente_telefone, cl.whatsapp cliente_whatsapp,
            cl.endereco cliente_endereco, cl.bairro cliente_bairro, cl.cidade cliente_cidade,
            k.id comodato_id, k.entregue_em, k.dias_livres, k.diaria, k.prorrogacao_dias,
            ct.id contrato_id_ref, ct.codigo contrato_codigo, ct.data_devolucao contrato_devolucao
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
    const limite = c.contrato_devolucao || (c.entregue_em ? prazoComodato(c) : null);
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
      ? `Olá ${c.cliente_nome || ''}! O prazo do cilindro ${c.codigo} (${c.tipo_nome || c.tipo}) venceu em ${dataLimBR} (${diasAtraso} dia(s) de atraso). Podemos agendar o recolhimento ou uma troca hoje?`
      : urgencia === 'hoje'
        ? `Olá ${c.cliente_nome || ''}! Hoje (${dataLimBR}) é a data combinada para devolução/recolhimento do cilindro ${c.codigo} (${c.tipo_nome || c.tipo}). Já podemos passar para retirar ou prefere trocar por um cheio?`
        : urgencia === 'em_breve'
          ? `Olá ${c.cliente_nome || ''}! Lembrando que o prazo do cilindro ${c.codigo} (${c.tipo_nome || c.tipo}) vence em ${dataLimBR}. Deseja agendar a retirada, troca ou prorrogação?`
          : `Olá ${c.cliente_nome || ''}! O cilindro ${c.codigo} (${c.tipo_nome || c.tipo}) está com vocês há ${diasNoCliente} dias. Já utilizaram o gás? Podemos agendar a troca ou recolhimento!`;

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
      comodato_id: c.comodato_id || null,
      limite,
      dias_para_vencer: diasParaVencer,
      dias_atraso: diasAtraso,
      dias_no_cliente: diasNoCliente,
      diaria_estimada: diasAtraso > 0 ? round2(diasAtraso * num(c.diaria || 100)) : 0,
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

// ---------- 4. DASHBOARD GERENCIAL / VISÃO GERAL EM 30 SEGUNDOS (Seção 14) ----------
export async function visaoGeral(env, u) {
  const hoje = hojeBR();
  const mes = hoje.slice(0, 7);
  const [matData, prodData, recData, metaData, extra] = await Promise.all([
    matrizCilindros(env, u, new URLSearchParams()),
    produtividadePatrimonial(env, u, new URLSearchParams('dias_parado=30')),
    filaRecargasPreditivas(env, u),
    u.precos ? obterMeta200k(env, u) : Promise.resolve(null),
    env.DB.batch([
      env.DB.prepare(`SELECT status, tipo, count(*) n FROM rotas_paradas WHERE status IN ('pendente','programado','em_rota') GROUP BY status, tipo`),
      env.DB.prepare(`SELECT count(*) n FROM contratos WHERE status NOT IN ('arquivado','cancelado') AND data_devolucao < ?`).bind(hoje),
      env.DB.prepare(`SELECT count(*) n FROM inventario_itens i JOIN inventario_sessoes s ON s.id = i.sessao_id WHERE s.status = 'aberta' AND i.divergencia IS NOT NULL AND i.aprovado_em IS NULL`),
      env.DB.prepare(`SELECT count(*) n, COALESCE(sum(potencial_reais_mes), 0) pot_reais, COALESCE(sum(potencial_m3_mes), 0) pot_m3 FROM clientes WHERE etapa_funil IN ('prospect','qualificado','proposta') AND situacao_comercial != 'perdido'`),
      env.DB.prepare(`SELECT situacao_comercial, etapa_funil, count(*) n FROM clientes GROUP BY situacao_comercial, etapa_funil`),
      env.DB.prepare(`SELECT COALESCE(cl.bairro, cl.cidade, 'Sem região') regiao, COALESCE(sum(op.volume_comercializado), 0) m3, COALESCE(sum(op.receita), 0) receita
        FROM cilindro_operacoes op JOIN clientes cl ON cl.id = op.cliente_id
        WHERE op.status != 'cancelado' AND op.tipo IN ('entrega','troca') AND substr(op.em,1,10) >= ?
        GROUP BY COALESCE(cl.bairro, cl.cidade, 'Sem região') ORDER BY m3 DESC LIMIT 8`).bind(somarDias(hoje, -90)),
      env.DB.prepare(`SELECT substr(em,1,7) mes, COALESCE(sum(volume_comercializado), 0) m3, COALESCE(sum(receita), 0) receita, count(*) ops
        FROM cilindro_operacoes WHERE status != 'cancelado' AND tipo IN ('entrega','troca')
        GROUP BY substr(em,1,7) ORDER BY mes DESC LIMIT 6`),
      env.DB.prepare(`SELECT round(avg(julianday(devolvido_em) - julianday(entregue_em)), 1) media FROM comodatos WHERE devolvido_em IS NOT NULL`),
    ]),
  ]);

  const cils = matData.cilindros;
  const proprios = cils.filter((c) => c.propriedade === 'play' && c.condicao_op !== 'baixado');
  const clientesCils = cils.filter((c) => c.propriedade !== 'play' && c.condicao_op !== 'baixado');
  const inspecoesVencendo = cils.filter((c) => c.condicao_op !== 'baixado' && (c.teste === 'vencido' || c.teste === 'a_vencer')).length;
  const extraviados = cils.filter((c) => c.condicao_op === 'extraviado').length;

  let opPendentes = 0, entProgramadas = 0, trocasPend = 0, retPend = 0;
  for (const r of extra[0].results) {
    opPendentes += r.n;
    if (r.tipo === 'entrega') entProgramadas += r.n;
    if (r.tipo === 'troca') trocasPend += r.n;
    if (r.tipo === 'retirada') retPend += r.n;
  }

  let cliAtivos = 0, cliNovos = 0, cliRecuperados = 0, cliPerdidos = 0;
  for (const r of extra[4].results) {
    if (r.situacao_comercial === 'ativo') cliAtivos += r.n;
    if (r.etapa_funil === 'primeira_compra') cliNovos += r.n;
    if (r.situacao_comercial === 'em_recuperacao') cliRecuperados += r.n;
    if (r.situacao_comercial === 'perdido') cliPerdidos += r.n;
  }

  const funilStats = extra[3].results[0] || { n: 0, pot_reais: 0, pot_m3: 0 };
  const avisosRecolhimento = await calcularAvisosRecolhimento(env, matData.cilindros, hoje);

  return {
    hoje,
    mes,
    avisos_recolhimento: avisosRecolhimento,
    recolhimentos_contadores: {
      total: avisosRecolhimento.length,
      atrasados: avisosRecolhimento.filter((x) => x.urgencia === 'atrasado').length,
      hoje: avisosRecolhimento.filter((x) => x.urgencia === 'hoje').length,
      em_breve: avisosRecolhimento.filter((x) => x.urgencia === 'em_breve').length,
      parados: avisosRecolhimento.filter((x) => x.urgencia === 'parado').length,
    },
    comercial: {
      meta_mensal: metaData ? metaData.meta.meta_receita : undefined,
      receita_mes: metaData ? metaData.realizado.receita_mes : undefined,
      pct_meta: metaData ? metaData.realizado.pct_atingido : undefined,
      volume_m3_mes: metaData ? metaData.realizado.volume_m3_mes : 0,
      preco_medio_m3: metaData ? metaData.realizado.preco_realizado_m3 : undefined,
      clientes_ativos: cliAtivos,
      clientes_novos: cliNovos,
      clientes_recuperacao: cliRecuperados,
      clientes_perdidos: cliPerdidos,
      potencial_funil_reais: u.precos ? round2(funilStats.pot_reais) : undefined,
      potencial_funil_m3: round2(funilStats.pot_m3),
    },
    patrimonial: {
      total_proprios: proprios.length,
      total_clientes: clientesCils.length,
      disponiveis: matData.matriz.totais.cheios_disponiveis,
      em_circulacao: matData.matriz.totais.nos_clientes,
      ociosos_30d: prodData.resumo.parados_na_play_qtd,
      bloqueados: matData.matriz.totais.bloqueados,
      extraviados,
      capital_investido: u.precos ? prodData.resumo.capital_investido : undefined,
      utilizacao_por_capacidade: prodData.por_capacidade,
    },
    operacional: {
      operacoes_pendentes: opPendentes,
      entregas_programadas: entProgramadas,
      trocas_pendentes: trocasPend,
      retiradas_pendentes: retPend,
      contratos_vencidos: extra[1].results[0]?.n || 0,
      inspecoes_vencendo: inspecoesVencendo,
      tempo_medio_retorno_dias: extra[7].results[0]?.media || 0,
      divergencias_inventario: extra[2].results[0]?.n || 0,
    },
    inteligencia: {
      recargas_previstas: recData.contadores.hoje + recData.contadores.amanha + recData.contadores.proximos_7d + recData.contadores.atrasada,
      volume_potencial_7d_m3: recData.contadores.volume_potencial_7d_m3,
      clientes_queda: recData.contadores.queda_consumo,
      clientes_inativos: recData.contadores.inativo,
      cilindros_improdutivos_clientes: prodData.resumo.parados_em_clientes_qtd,
      regioes_top: extra[5].results,
      evolucao_mensal: [...extra[6].results].reverse(),
    },
    matriz: matData.matriz,
    recargas_urgentes: [...recData.grupos.atrasada, ...recData.grupos.hoje, ...recData.grupos.amanha].slice(0, 8),
  };
}

// ---------- 5. EXPORTAÇÃO REAL CSV / EXCEL (UTF-8 BOM + ponto-e-vírgula pt-BR) ----------
function gerarCSV(colunas, linhas) {
  const escCsv = (v) => {
    const s = String(v ?? '').replace(/\r?\n/g, ' ');
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = colunas.map((c) => escCsv(c[1])).join(';');
  const body = linhas.map((row) => colunas.map((c) => escCsv(typeof c[0] === 'function' ? c[0](row) : row[c[0]])).join(';')).join('\r\n');
  return '\uFEFF' + head + '\r\n' + body;
}

export async function exportarCSV(env, u, tipo) {
  if (!pode(u, 'exportar') && !u.gestao && !u.precos) throw new Erro(403, 'Sem permissão para exportar relatórios.');
  if (tipo === 'cilindros') {
    const d = await matrizCilindros(env, u, new URLSearchParams());
    return {
      nome: `play-cilindros-${hojeBR()}.csv`,
      csv: gerarCSV([
        ['codigo', 'Codigo'], ['numero_gravado', 'Numero Serie'], ['tipo_nome', 'Capacidade'], ['m3', 'm3'],
        ['propriedade', 'Propriedade'], ['localizacao_nome', 'Localizacao'], ['condicao_op_nome', 'Condicao'],
        ['situacao_com_nome', 'Situacao Comercial'], ['gas_m3_real', 'Gas m3'], ['cliente_nome', 'Cliente'],
        ['contrato_codigo', 'Contrato'], ['validade_teste', 'Validade Teste'], ['dias_na_situacao', 'Dias na Situacao'],
        ['fabricante', 'Fabricante'], ['valor_aquisicao', 'Valor Aquisicao'],
      ], d.cilindros),
    };
  }
  if (tipo === 'operacoes') {
    const rows = (await env.DB.prepare(`
      SELECT op.*, cl.nome cliente_nome, us.nome usuario_nome, cs.codigo cil_saida, cr.codigo cil_retorno
      FROM cilindro_operacoes op LEFT JOIN clientes cl ON cl.id = op.cliente_id LEFT JOIN usuarios us ON us.id = op.usuario_id
      LEFT JOIN cilindros cs ON cs.id = op.cilindro_saida_id LEFT JOIN cilindros cr ON cr.id = op.cilindro_retorno_id
      ORDER BY op.id DESC LIMIT 2000
    `).all()).results;
    return {
      nome: `play-operacoes-${hojeBR()}.csv`,
      csv: gerarCSV([
        ['id', 'ID'], ['em', 'Data Hora'], ['tipo', 'Operacao'], ['status', 'Status'], ['cliente_nome', 'Cliente'],
        ['cil_saida', 'Cilindro Saida'], ['cil_retorno', 'Cilindro Retorno'], ['volume_comercializado', 'Volume Com. m3'],
        ['receita', 'Receita R$'], ['preco_m3', 'Preco m3'], ['perda_m3', 'Perda m3'], ['usuario_nome', 'Operador'], ['obs', 'Observacoes'],
      ], rows),
    };
  }
  if (tipo === 'clientes') {
    const rows = (await env.DB.prepare(`SELECT * FROM clientes ORDER BY nome`).all()).results;
    return {
      nome: `play-clientes-helio-${hojeBR()}.csv`,
      csv: gerarCSV([
        ['id', 'ID'], ['nome', 'Nome/Razao Social'], ['nome_fantasia', 'Fantasia'], ['documento', 'CPF/CNPJ'],
        ['whatsapp', 'WhatsApp'], ['endereco', 'Endereco'], ['bairro', 'Bairro'], ['cidade', 'Cidade'],
        ['segmento', 'Segmento'], ['etapa_funil', 'Etapa Funil'], ['situacao_comercial', 'Situacao'],
        ['potencial_m3_mes', 'Potencial m3/mes'], ['fornecedor_atual', 'Fornecedor Atual'], ['preco_m3', 'Preco m3'],
      ], rows),
    };
  }
  if (tipo === 'produtividade') {
    const d = await produtividadePatrimonial(env, u, new URLSearchParams());
    return {
      nome: `play-produtividade-ativos-${hojeBR()}.csv`,
      csv: gerarCSV([
        ['codigo', 'Codigo'], ['numero_gravado', 'Serie'], ['tipo', 'Capacidade'], ['m3', 'm3'],
        ['localizacao', 'Localizacao'], ['cliente_nome', 'Cliente'], ['ciclos', 'Ciclos'], ['recargas', 'Recargas'],
        ['dias_play', 'Dias Play'], ['dias_cliente', 'Dias Cliente'], ['dias_sem_mov', 'Dias Parado'],
        ['receita_total', 'Receita Total'], ['receita_mes', 'Receita/Mes'], ['receita_ciclo', 'Receita/Ciclo'],
        ['utilizacao_pct', 'Utilizacao %'], ['payback_meses', 'Payback Meses'],
      ], d.todos),
    };
  }
  if (tipo === 'contratos') {
    const rows = (await env.DB.prepare(`SELECT * FROM contratos ORDER BY id DESC LIMIT 2000`).all()).results;
    return {
      nome: `play-contratos-${hojeBR()}.csv`,
      csv: gerarCSV([
        ['codigo', 'Codigo'], ['tipo', 'Tipo'], ['status', 'Status'], ['cliente_nome', 'Cliente'], ['cliente_doc', 'CPF/CNPJ'],
        ['data_retirada', 'Retirada'], ['data_devolucao', 'Devolucao'], ['assinado_em', 'Assinado Em'],
        ['valor_locacao', 'Valor Locacao'], ['diaria_atraso', 'Diaria Atraso'], ['renovacoes', 'Renovacoes'],
      ], rows),
    };
  }
  if (tipo === 'auditoria') {
    const rows = (await env.DB.prepare(`SELECT a.*, u.nome usuario_nome FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id ORDER BY a.id DESC LIMIT 1000`).all()).results;
    return {
      nome: `play-auditoria-${hojeBR()}.csv`,
      csv: gerarCSV([
        ['id', 'ID'], ['em', 'Data Hora'], ['usuario_nome', 'Usuario'], ['acao', 'Acao'], ['alvo', 'Alvo'],
        ['detalhe', 'Detalhe'], ['motivo', 'Motivo'], ['estado_antes', 'Antes'], ['estado_depois', 'Depois'],
      ], rows),
    };
  }
  throw new Erro(400, 'Tipo de exportação inválido.');
}

export async function listarAuditoria(env, u, q) {
  if (!pode(u, 'auditoria') && !u.gestao) throw new Erro(403, 'Sem acesso à auditoria.');
  const lim = Math.min(200, Math.max(20, parseInt(q?.get('limit') || '80', 10)));
  const rows = (await env.DB.prepare(`SELECT a.*, us.nome usuario_nome FROM auditoria a LEFT JOIN usuarios us ON us.id = a.usuario_id ORDER BY a.id DESC LIMIT ?`).bind(lim).all()).results;
  return rows;
}
