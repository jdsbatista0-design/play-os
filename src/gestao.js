// CENTRAL DE GESTÃO (Fase 6 da reestruturação, 29/12/2026).
// Responde às 10 perguntas do dono com números calculados da operação. Cada número diz de onde vem.
// Venda registrada, recebimento confirmado e nota fiscal são coisas diferentes e aparecem separadas.
import { Erro, params } from './util.js';
import { pode } from './acesso.js';
import { num, round2, hojeBR, somarDias } from './regras.js';

const periodo = (q) => {
  const hoje = hojeBR();
  const de = (q.get('de') || `${hoje.slice(0, 7)}-01`).slice(0, 10);
  const ate = (q.get('ate') || hoje).slice(0, 10);
  return { de, ate, hoje };
};
const DATA_VENDA = `date(COALESCE(v.confirmado_em, v.criado_em), '-3 hours')`;

export async function centralExecutiva(env, u, q = new URLSearchParams()) {
  if (!u?.gestao) throw new Erro(403, 'A central executiva é da gestão.');
  const { de, ate, hoje } = periodo(q);
  const p = await params(env);
  const db = env.DB;
  const um = (sql, ...b) => db.prepare(sql).bind(...b).first();
  const todos = async (sql, ...b) => (await db.prepare(sql).bind(...b).all()).results || [];

  // 1. Quanto vendemos?
  const vendas = await um(`SELECT COUNT(*) pedidos, COALESCE(SUM(total),0) total, COALESCE(SUM(desconto_total),0) descontos, COALESCE(SUM(custo_realizado),0) custo_real, COALESCE(SUM(CASE WHEN custo_realizado IS NOT NULL THEN total END),0) total_com_custo
    FROM vendas v WHERE v.status_comercial = 'confirmado' AND ${DATA_VENDA} BETWEEN ? AND ?`, de, ate);
  const hojeV = await um(`SELECT COUNT(*) pedidos, COALESCE(SUM(total),0) total FROM vendas v WHERE v.status_comercial = 'confirmado' AND ${DATA_VENDA} = ?`, hoje);
  const recebido = await um(`SELECT COALESCE(SUM(pg.valor),0) t FROM venda_pagamentos pg WHERE pg.status = 'confirmado' AND date(pg.confirmado_em, '-3 hours') BETWEEN ? AND ?`, de, ate);
  const aReceber = await um(`SELECT COALESCE(SUM(v.total - v.valor_confirmado),0) t, COUNT(*) n FROM vendas v WHERE v.status_comercial = 'confirmado' AND v.status_financeiro IN ('pendente','parcial','faturado_prazo','vencido')`);
  const notas = await um(`SELECT COUNT(*) n FROM vendas v WHERE v.status_fiscal = 'emitido' AND ${DATA_VENDA} BETWEEN ? AND ?`, de, ate);
  const porCategoria = await todos(`SELECT vi.tipo, COALESCE(SUM(vi.total),0) total FROM venda_itens vi JOIN vendas v ON v.id = vi.venda_id WHERE v.status_comercial = 'confirmado' AND vi.status = 'ativo' AND ${DATA_VENDA} BETWEEN ? AND ? GROUP BY vi.tipo ORDER BY total DESC`, de, ate);
  const porVendedora = await todos(`SELECT us.nome, COUNT(*) pedidos, COALESCE(SUM(v.total),0) total FROM vendas v LEFT JOIN usuarios us ON us.id = v.vendedor_id WHERE v.status_comercial = 'confirmado' AND ${DATA_VENDA} BETWEEN ? AND ? GROUP BY v.vendedor_id ORDER BY total DESC`, de, ate);
  const gasM3 = await um(`SELECT COALESCE(SUM(vi.quantidade * COALESCE(json_extract(vi.ficha_json, '$.m3'), 0)),0) m3, COALESCE(SUM(vi.total),0) total FROM venda_itens vi JOIN vendas v ON v.id = vi.venda_id WHERE v.status_comercial = 'confirmado' AND vi.status = 'ativo' AND vi.tipo = 'gas' AND ${DATA_VENDA} BETWEEN ? AND ?`, de, ate);
  const pedidos = Number(vendas.pedidos || 0);
  const q1 = {
    venda_registrada: round2(vendas.total), pedidos, ticket_medio: pedidos ? round2(vendas.total / pedidos) : 0,
    hoje: { pedidos: hojeV.pedidos, total: round2(hojeV.total) },
    recebimento_confirmado: round2(recebido.t), a_receber: round2(aReceber.t), pedidos_a_receber: aReceber.n,
    notas_emitidas: notas.n, descontos_concedidos: round2(vendas.descontos),
    margem_realizada_pct: Number(vendas.total_com_custo) > 0 ? round2(((vendas.total_com_custo - vendas.custo_real) / vendas.total_com_custo) * 100) : null,
    por_categoria: porCategoria.map((r) => ({ ...r, total: round2(r.total) })), por_vendedora: porVendedora,
    gas: { m3_vendidos: round2(gasM3.m3), receita: round2(gasM3.total), preco_medio_m3: gasM3.m3 > 0 ? round2(gasM3.total / gasM3.m3) : null },
    origem: 'Pedidos confirmados no Play OS no período. Recebimento = pagamentos confirmados pelo financeiro. Nota fiscal = pedidos com nota marcada como emitida.',
  };

  // 2. Quanto falta para a meta?
  const meta = await um(`SELECT valor FROM metas WHERE mes = ? AND usuario_id IS NULL AND categoria = 'total'`, ate.slice(0, 7));
  const diasMes = new Date(Date.UTC(Number(ate.slice(0, 4)), Number(ate.slice(5, 7)), 0)).getUTCDate();
  const vendasMes = ate.slice(0, 7) === de.slice(0, 7) && de.slice(8) === '01' ? q1.venda_registrada
    : round2((await um(`SELECT COALESCE(SUM(total),0) t FROM vendas v WHERE v.status_comercial = 'confirmado' AND substr(${DATA_VENDA},1,7) = ?`, ate.slice(0, 7))).t);
  const diaRef = ate.slice(0, 7) === hoje.slice(0, 7) ? Number(hoje.slice(8, 10)) : diasMes;
  const q2 = meta ? {
    meta: Number(meta.valor), realizado: vendasMes, falta: round2(Math.max(0, meta.valor - vendasMes)), pct: round2((vendasMes / meta.valor) * 100),
    projecao: round2((vendasMes / Math.max(1, diaRef)) * diasMes), origem: 'Meta da empresa (Comercial › Metas) e pedidos confirmados no mês.',
  } : { meta: null, origem: 'Nenhuma meta da empresa cadastrada para o mês (Comercial › Metas).' };

  // 3. Quanto estamos perdendo?
  const perdasMat = await um(`SELECT COALESCE(SUM(-m.unidades * COALESCE(m.custo_unit,0)),0) reais, COUNT(*) n FROM estoque_movimentos m WHERE m.tipo = 'perda' AND date(m.em, '-3 hours') BETWEEN ? AND ?`, de, ate);
  const perdasTop = await todos(`SELECT e.descricao, SUM(-m.unidades) unidades, ROUND(SUM(-m.unidades * COALESCE(m.custo_unit,0)),2) reais FROM estoque_movimentos m JOIN estoque_itens e ON e.id = m.item_id WHERE m.tipo = 'perda' AND date(m.em, '-3 hours') BETWEEN ? AND ? GROUP BY m.item_id ORDER BY reais DESC LIMIT 5`, de, ate);
  const diariasAbertas = await um(`SELECT COUNT(*) n FROM comodatos WHERE status = 'aberto' AND COALESCE(diaria_status,'aberta') IN ('aberta','cobrado') AND date(entregue_em, '+' || (dias_livres + prorrogacao_dias) || ' days') < ?`, hoje);
  const q3 = {
    perdas_material_reais: round2(perdasMat.reais), perdas_registros: perdasMat.n, maiores_perdas: perdasTop,
    descontos_concedidos: q1.descontos_concedidos, cilindros_com_diaria_vencida: diariasAbertas.n,
    origem: 'Perdas lançadas no estoque local (Solicitar material) × custo do material; descontos aprovados; comodatos além dos dias livres. Diferenças de leitura de gás não entram como perda confirmada.',
  };

  // 4. Quais pedidos estão atrasados?
  const atrasados = await todos(`SELECT v.id, v.numero, c.nome cliente_nome, v.entrega_data, v.entrega_hora, v.status_producao, v.status_logistico FROM vendas v JOIN clientes c ON c.id = v.cliente_id
    WHERE v.status_comercial = 'confirmado' AND v.entrega_data < ? AND v.status_logistico NOT IN ('entregue','retirado','nao_necessaria') ORDER BY v.entrega_data LIMIT 30`, hoje);
  const q4 = { quantidade: atrasados.length, pedidos: atrasados, origem: 'Pedidos confirmados com data de entrega passada e ainda não entregues/retirados.' };

  // 5. Quais funcionários estão com pendências?
  const tarefas = await todos(`SELECT t.setor, t.status, t.prazo, t.responsavel_funcao, t.responsavel_id, us.nome responsavel_nome, t.criado_em, t.iniciada_em FROM tarefas t LEFT JOIN usuarios us ON us.id = t.responsavel_id WHERE t.status IN ('pendente','em_andamento','pausada','aguardando')`);
  const porPessoa = new Map();
  for (const t of tarefas) {
    const k = t.responsavel_nome || `Setor ${t.setor}`;
    const r = porPessoa.get(k) || { quem: k, abertas: 0, atrasadas: 0, aguardando: 0 };
    r.abertas += 1;
    if (t.prazo && String(t.prazo).slice(0, 10) < hoje) r.atrasadas += 1;
    if (t.status === 'aguardando') r.aguardando += 1;
    porPessoa.set(k, r);
  }
  const q5 = { pessoas: [...porPessoa.values()].sort((a, b) => b.atrasadas - a.atrasadas || b.abertas - a.abertas), origem: 'Tarefas abertas dos pedidos (Minha fila). Sem responsável nomeado, aparece pelo setor.' };

  // 6. Quantos cilindros estão fora?
  const cil = await um(`SELECT
      SUM(CASE WHEN localizacao IN ('no_cliente') THEN 1 ELSE 0 END) com_clientes,
      SUM(CASE WHEN localizacao = 'em_transporte' THEN 1 ELSE 0 END) em_transporte,
      SUM(CASE WHEN localizacao = 'na_play' AND condicao_op = 'cheio' AND COALESCE(propriedade,'play') = 'play' AND COALESCE(situacao_com,'disponivel') = 'disponivel' AND (validade_teste IS NULL OR validade_teste = '' OR validade_teste >= ?) THEN 1 ELSE 0 END) cheios_na_play,
      SUM(CASE WHEN localizacao = 'na_play' AND condicao_op IN ('vazio','parcial') THEN 1 ELSE 0 END) para_encher,
      SUM(CASE WHEN validade_teste IS NOT NULL AND validade_teste < ? THEN 1 ELSE 0 END) teste_vencido,
      COUNT(*) total
    FROM cilindros WHERE COALESCE(local,'') <> 'baixado' AND COALESCE(condicao_op,'') <> 'baixado'`, hoje, hoje);
  const q6 = { ...cil, com_diaria_vencida: diariasAbertas.n, origem: 'Cadastro de cilindros (localização e condição atuais).' };

  // 7. Quanto gás temos?
  const gas = await um(`SELECT COALESCE(SUM(CASE WHEN c.condicao_op = 'cheio' THEN t.m3 WHEN c.condicao_op = 'parcial' THEN COALESCE(c.gas_m3, 0) ELSE 0 END),0) m3
    FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE c.localizacao = 'na_play' AND c.propriedade = 'play'`);
  const custoM3 = num(p.custo_m3 || 165);
  const consumoDia = q1.gas.m3_vendidos / Math.max(1, (Date.parse(ate) - Date.parse(de)) / 86400000 + 1);
  const q7 = {
    m3_disponivel: round2(gas.m3), valor_estimado: round2(gas.m3 * custoM3), custo_m3: custoM3,
    cobertura_dias: consumoDia > 0 ? Math.floor(gas.m3 / consumoDia) : null,
    m3_vendidos_periodo: q1.gas.m3_vendidos,
    origem: 'Cilindros da Play na loja: cheios pela capacidade, parciais pela última leitura. É estimativa pela leitura, não pesagem.',
  };

  // 8. Quais clientes precisam de atenção?
  const bloqueados = await um(`SELECT COUNT(*) n FROM clientes WHERE COALESCE(bloqueado,0) = 1`);
  const semAssinatura = await um(`SELECT COUNT(*) n FROM contratos WHERE status = 'aguardando_assinatura'`);
  const vencidos = await um(`SELECT COUNT(*) n FROM contratos WHERE status = 'ativo' AND data_devolucao < ?`, hoje);
  const { carteira } = await import('./crm.js');
  const cart = await carteira(env, u, new URLSearchParams('limite=1'));
  const q8 = {
    hora_de_recomprar: cart.contagem.hora_de_recomprar || 0, esfriando: cart.contagem.esfriando || 0, inativos: cart.contagem.inativo || 0,
    diarias_vencidas: diariasAbertas.n, contratos_sem_assinatura: semAssinatura.n, contratos_vencidos: vencidos.n, bloqueados: bloqueados.n,
    origem: 'Carteira (recompra pelo histórico real), contratos e comodatos.',
  };

  // 9. Quais decisões dependem da gestão?
  const aprov = await todos(`SELECT tipo, COUNT(*) n, COALESCE(SUM(impacto_valor),0) impacto FROM aprovacoes WHERE status = 'pendente' GROUP BY tipo`);
  const prorrog = await um(`SELECT COUNT(*) n FROM prorrogacao_pedidos WHERE status = 'pendente'`).catch(() => ({ n: 0 }));
  const q9 = { total: aprov.reduce((s, a) => s + a.n, 0) + Number(prorrog?.n || 0), por_tipo: aprov, prorrogacoes_contrato: Number(prorrog?.n || 0), origem: 'Central de aprovações e pedidos de prorrogação de contrato.' };

  // 10. Onde está o gargalo?
  const setores = new Map();
  for (const t of tarefas) {
    const r = setores.get(t.setor) || { setor: t.setor, abertas: 0, atrasadas: 0, aguardando: 0, horas_paradas: 0 };
    r.abertas += 1;
    if (t.prazo && String(t.prazo).slice(0, 10) < hoje) r.atrasadas += 1;
    if (t.status === 'aguardando') r.aguardando += 1;
    r.horas_paradas += Math.max(0, (Date.now() - Date.parse(String(t.criado_em).replace(' ', 'T') + 'Z')) / 3600000);
    setores.set(t.setor, r);
  }
  const ranking = [...setores.values()].map((r) => ({ ...r, horas_paradas: round2(r.horas_paradas / Math.max(1, r.abertas)) }))
    .sort((a, b) => (b.atrasadas * 3 + b.aguardando * 2 + b.abertas) - (a.atrasadas * 3 + a.aguardando * 2 + a.abertas));
  const tempos = await todos(`SELECT setor, ROUND(AVG(minutos_gastos)) media_min, COUNT(*) n FROM tarefas WHERE status = 'concluida' AND minutos_gastos IS NOT NULL AND date(concluida_em, '-3 hours') BETWEEN ? AND ? GROUP BY setor`, de, ate);
  const q10 = { gargalo: ranking[0] || null, setores: ranking, tempo_medio_por_etapa: tempos, origem: 'Tarefas abertas por setor (atrasadas pesam mais que aguardando, que pesa mais que abertas) e tempo das concluídas no período.' };

  return {
    periodo: { de, ate }, quanto_vendemos: q1, meta: q2, perdas: q3, pedidos_atrasados: q4, pendencias_equipe: q5,
    cilindros: q6, gas: q7, clientes_atencao: q8, decisoes: q9, gargalo: q10,
  };
}
