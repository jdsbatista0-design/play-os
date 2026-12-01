// Regras puras (sem banco) do domínio especialista em gestão de cilindros de gás hélio:
// 1) Máquina de estados em 3 dimensões independentes (Localização × Condição Operacional × Situação Comercial)
// 2) Próxima ação recomendada por ativo
// 3) Gestão preditiva de recargas com nível de confiança explícito
// 4) Produtividade patrimonial dos cilindros (sem dupla contagem em trocas)
// 5) Planejamento da meta de R$ 200.000/mês (realizado vs. meta vs. projeção)

import { hojeBR, diasEntre, somarDias, num, round2, situacaoTeste } from './regras.js';

export const LOCALIZACOES = [
  'na_play',
  'no_cliente',
  'em_transporte',
  'no_fornecedor',
  'em_manutencao',
  'desconhecida',
];

export const CONDICOES_OP = [
  'cheio',
  'parcial',
  'vazio',
  'aguardando_envase',
  'bloqueado_inspecao',
  'em_manutencao',
  'inapto',
  'extraviado',
  'baixado',
];

export const SITUACOES_COM = [
  'disponivel',
  'reservado',
  'em_comodato',
  'em_locacao',
  'aguardando_troca',
  'aguardando_retirada',
  'contrato_vencido',
  'sem_vinculo',
];

export const LABELS_LOCALIZACAO = {
  na_play: 'Na Play',
  no_cliente: 'No cliente',
  em_transporte: 'Em transporte',
  no_fornecedor: 'No fornecedor',
  em_manutencao: 'Em manutenção',
  desconhecida: 'Localização desconhecida',
};

export const LABELS_CONDICAO = {
  cheio: 'Cheio',
  parcial: 'Parcialmente cheio',
  vazio: 'Vazio',
  aguardando_envase: 'Aguardando envase',
  bloqueado_inspecao: 'Bloqueado p/ inspeção',
  em_manutencao: 'Em manutenção',
  inapto: 'Inapto p/ operação',
  extraviado: 'Extraviado',
  baixado: 'Baixado',
};

export const LABELS_SITUACAO = {
  disponivel: 'Disponível',
  reservado: 'Reservado',
  em_comodato: 'Em comodato',
  em_locacao: 'Em locação',
  aguardando_troca: 'Aguardando troca',
  aguardando_retirada: 'Aguardando retirada',
  contrato_vencido: 'Contrato vencido',
  sem_vinculo: 'Sem vínculo comercial',
};

export const CONDICOES_BLOQUEADAS = new Set([
  'bloqueado_inspecao',
  'em_manutencao',
  'inapto',
  'extraviado',
  'baixado',
]);

export const SITUACOES_CLIENTE = new Set([
  'em_comodato',
  'em_locacao',
  'aguardando_troca',
  'aguardando_retirada',
  'contrato_vencido',
]);

// Validação rigorosa das combinações entre as 3 dimensões de estado.
// Retorna { ok: true } ou { ok: false, erro: string }.
export function validarEstado3D(localizacao, condicao_op, situacao_com, { cliente_id = null } = {}) {
  if (!LOCALIZACOES.includes(localizacao)) return { ok: false, erro: `Localização inválida: ${localizacao}` };
  if (!CONDICOES_OP.includes(condicao_op)) return { ok: false, erro: `Condição operacional inválida: ${condicao_op}` };
  if (!SITUACOES_COM.includes(situacao_com)) return { ok: false, erro: `Situação comercial inválida: ${situacao_com}` };

  // Baixado / Extraviado não podem estar disponíveis nem em contrato ativo
  if (condicao_op === 'baixado') {
    if (situacao_com !== 'sem_vinculo') return { ok: false, erro: 'Cilindro baixado deve ficar sem vínculo comercial.' };
    if (localizacao === 'no_cliente' || localizacao === 'em_transporte') {
      return { ok: false, erro: 'Cilindro baixado não pode estar no cliente nem em transporte.' };
    }
  }
  if (condicao_op === 'extraviado') {
    if (situacao_com === 'disponivel' || situacao_com === 'reservado') {
      return { ok: false, erro: 'Cilindro extraviado não pode ficar disponível ou reservado.' };
    }
  }

  // Bloqueado / Manutenção / Inapto não podem ficar disponíveis para venda/entrega
  if (CONDICOES_BLOQUEADAS.has(condicao_op) && (situacao_com === 'disponivel' || situacao_com === 'reservado')) {
    return { ok: false, erro: `Cilindro "${LABELS_CONDICAO[condicao_op]}" não pode ficar ${LABELS_SITUACAO[situacao_com].toLowerCase()}.` };
  }

  // Regras por localização
  if (localizacao === 'no_cliente') {
    if (!cliente_id) return { ok: false, erro: 'Cilindro no cliente exige identificação do cliente responsável.' };
    if (situacao_com === 'disponivel') return { ok: false, erro: 'Cilindro no cliente não pode estar com situação "Disponível".' };
    if (condicao_op === 'aguardando_envase') return { ok: false, erro: 'Cilindro no cliente não pode estar aguardando envase na Play.' };
  }

  if (localizacao === 'na_play') {
    if (SITUACOES_CLIENTE.has(situacao_com)) {
      return { ok: false, erro: `Cilindro na Play não pode ter situação "${LABELS_SITUACAO[situacao_com]}".` };
    }
    if (condicao_op === 'cheio' && situacao_com === 'sem_vinculo') {
      // Permitido para casco de cliente, mas avisar se necessário; regra liberada para cascos próprios/clientes.
    }
  }

  if (localizacao === 'em_manutencao') {
    if (situacao_com === 'disponivel' || situacao_com === 'reservado' || situacao_com === 'em_comodato' || situacao_com === 'em_locacao') {
      return { ok: false, erro: 'Cilindro em manutenção não pode estar disponível ou em contrato ativo.' };
    }
  }

  if (localizacao === 'no_fornecedor') {
    if (situacao_com === 'disponivel' || situacao_com === 'em_comodato' || situacao_com === 'em_locacao') {
      return { ok: false, erro: 'Cilindro no fornecedor não pode estar disponível ou em comodato/locação.' };
    }
  }

  // Disponível para saída imediata exige estar na Play (não pode estar vazio bloqueado)
  if (situacao_com === 'disponivel' && localizacao !== 'na_play') {
    return { ok: false, erro: 'Somente cilindros fisicamente na Play podem ficar com situação "Disponível".' };
  }

  return { ok: true };
}

// Mapeia as 3 dimensões de volta para os campos legados `local` e `gas` (preserva 100% de compatibilidade!)
export function paraCamposLegados(localizacao, condicao_op) {
  let local = 'loja';
  if (localizacao === 'no_cliente') local = 'cliente';
  else if (localizacao === 'em_manutencao' || condicao_op === 'em_manutencao' || condicao_op === 'bloqueado_inspecao' || condicao_op === 'inapto') local = 'manutencao';
  else if (condicao_op === 'baixado' || condicao_op === 'extraviado') local = 'baixado';
  else local = 'loja';

  let gas = 'vazio';
  if (condicao_op === 'cheio') gas = 'cheio';
  else if (condicao_op === 'parcial') gas = 'parcial';
  return { local, gas };
}

// Converte registros legados (v16) para as 3 dimensões sem perder informação
export function derivarEstado3D(c) {
  if (c.localizacao && c.condicao_op && c.situacao_com) {
    return { localizacao: c.localizacao, condicao_op: c.condicao_op, situacao_com: c.situacao_com };
  }
  let localizacao = 'na_play';
  let condicao_op = c.gas === 'cheio' ? 'cheio' : c.gas === 'parcial' ? 'parcial' : 'vazio';
  let situacao_com = 'disponivel';
  if (c.local === 'cliente') {
    localizacao = 'no_cliente';
    situacao_com = c.propriedade === 'play' ? 'em_comodato' : 'sem_vinculo';
  } else if (c.local === 'manutencao') {
    localizacao = 'em_manutencao';
    condicao_op = 'em_manutencao';
    situacao_com = 'sem_vinculo';
  } else if (c.local === 'baixado') {
    localizacao = 'na_play';
    condicao_op = 'baixado';
    situacao_com = 'sem_vinculo';
  } else if (c.local === 'conferir') {
    localizacao = 'desconhecida';
    situacao_com = 'sem_vinculo';
  }
  return { localizacao, condicao_op, situacao_com };
}

// Próxima ação recomendada baseada no estado real 3D + validade de teste + dias parado
export function proximaAcaoCilindro(c, hoje = hojeBR(), avisoTesteDias = 90) {
  const est = derivarEstado3D(c);
  const teste = situacaoTeste(c.validade_teste, hoje, avisoTesteDias);
  const diasParado = c.ultima_mov_em ? Math.max(0, diasEntre(String(c.ultima_mov_em).slice(0, 10), hoje)) : null;

  if (est.condicao_op === 'baixado') return { acao: 'nenhuma', label: 'Ativo baixado', prioridade: 'baixa' };
  if (est.condicao_op === 'extraviado' || est.localizacao === 'desconhecida') {
    return { acao: 'inventario', label: 'Localizar em inventário / apurar extravio', prioridade: 'urgente' };
  }
  if (teste === 'vencido') {
    return { acao: 'inspecao', label: 'Bloquear e enviar para teste hidrostático', prioridade: 'urgente' };
  }
  if (est.situacao_com === 'contrato_vencido' || (c.diasAtraso || 0) > 0) {
    return { acao: 'retirada', label: `Cobrar renovação ou programar retirada (${c.diasAtraso || 0}d atraso)`, prioridade: 'urgente' };
  }
  if (est.localizacao === 'em_manutencao' || est.condicao_op === 'em_manutencao') {
    return { acao: 'recebimento', label: 'Acompanhar conclusão da manutenção / inspeção', prioridade: 'media' };
  }
  if (est.localizacao === 'no_fornecedor') {
    return { acao: 'retorno_fornecedor', label: 'Confirmar retorno do fornecedor', prioridade: 'media' };
  }
  if (est.localizacao === 'em_transporte') {
    return { acao: 'confirmar_entrega', label: 'Confirmar entrega/retirada na rota', prioridade: 'alta' };
  }
  if (est.localizacao === 'no_cliente') {
    if (est.situacao_com === 'aguardando_troca') return { acao: 'troca', label: 'Programar troca no cliente', prioridade: 'alta' };
    if (est.situacao_com === 'aguardando_retirada') return { acao: 'retirada', label: 'Programar retirada no cliente', prioridade: 'alta' };
    if (diasParado != null && diasParado >= 45) return { acao: 'troca', label: `Contatar cliente (${diasParado}d sem giro) — oferecer recarga ou recolher`, prioridade: 'alta' };
    return { acao: 'troca', label: 'Acompanhar consumo e programar próxima troca', prioridade: 'baixa' };
  }
  if (est.localizacao === 'na_play') {
    if (est.condicao_op === 'vazio' || est.condicao_op === 'aguardando_envase') {
      return { acao: 'envase', label: 'Realizar envase ou enviar ao fornecedor', prioridade: 'media' };
    }
    if (est.condicao_op === 'parcial') {
      return { acao: 'transferencia', label: 'Completar carga ou destinar para uso interno', prioridade: 'media' };
    }
    if (teste === 'a_vencer') {
      return { acao: 'inspecao', label: 'Teste hidrostático próximo do vencimento — programar inspeção', prioridade: 'alta' };
    }
    if (diasParado != null && diasParado >= 30) {
      return { acao: 'entrega', label: `Ativo ocioso há ${diasParado}d na Play — priorizar alocação`, prioridade: 'media' };
    }
    return { acao: 'entrega', label: 'Pronto para entrega ou troca', prioridade: 'baixa' };
  }
  return { acao: 'inspecao', label: 'Conferir situação do cilindro', prioridade: 'media' };
}

// Matriz consolidada por capacidade (Seção 6)
export function calcularMatrizCapacidades(tipos, cilindros) {
  const linhas = tipos.map((t) => ({
    codigo: t.codigo,
    nome: t.nome,
    m3: num(t.m3),
    ordem: t.ordem,
    preco_final: t.preco_final,
    preco_especial: t.preco_especial,
    total: 0,
    cheios_disponiveis: 0,
    vazios_na_play: 0,
    nos_clientes: 0,
    em_transporte: 0,
    bloqueados: 0,
    no_fornecedor: 0,
    parciais_na_play: 0,
    m3_disponivel: 0,
  }));
  const mapa = new Map(linhas.map((l) => [l.codigo, l]));
  for (const c of cilindros) {
    const est = derivarEstado3D(c);
    if (est.condicao_op === 'baixado') continue;
    const row = mapa.get(c.tipo);
    if (!row) continue;
    row.total++;
    const bloqueado = CONDICOES_BLOQUEADAS.has(est.condicao_op) || est.localizacao === 'em_manutencao' || est.localizacao === 'desconhecida';
    if (bloqueado) {
      row.bloqueados++;
    } else if (est.localizacao === 'no_cliente') {
      row.nos_clientes++;
    } else if (est.localizacao === 'em_transporte') {
      row.em_transporte++;
    } else if (est.localizacao === 'no_fornecedor') {
      row.no_fornecedor++;
    } else if (est.localizacao === 'na_play') {
      if (est.condicao_op === 'cheio' && (est.situacao_com === 'disponivel' || est.situacao_com === 'reservado')) {
        row.cheios_disponiveis++;
        row.m3_disponivel = round2(row.m3_disponivel + num(c.gas_m3 ?? row.m3));
      } else if (est.condicao_op === 'parcial') {
        row.parciais_na_play++;
        row.m3_disponivel = round2(row.m3_disponivel + num(c.gas_m3 ?? row.m3 * 0.5));
      } else {
        row.vazios_na_play++;
      }
    }
  }
  const totais = linhas.reduce((acc, r) => {
    acc.total += r.total;
    acc.cheios_disponiveis += r.cheios_disponiveis;
    acc.vazios_na_play += r.vazios_na_play;
    acc.nos_clientes += r.nos_clientes;
    acc.em_transporte += r.em_transporte;
    acc.bloqueados += r.bloqueados;
    acc.no_fornecedor += r.no_fornecedor;
    acc.parciais_na_play += r.parciais_na_play;
    acc.m3_disponivel = round2(acc.m3_disponivel + r.m3_disponivel);
    return acc;
  }, { total: 0, cheios_disponiveis: 0, vazios_na_play: 0, nos_clientes: 0, em_transporte: 0, bloqueados: 0, no_fornecedor: 0, parciais_na_play: 0, m3_disponivel: 0 });
  return { linhas, totais };
}

// Gestão Preditiva de Recargas (Seção 10)
// `compras`: array de { data: 'YYYY-MM-DD', volume_m3, receita } ordenado cronologicamente (do mais antigo para o mais recente)
export function calcularPrevisaoRecarga(cliente, compras, hoje = hojeBR()) {
  const ordenadas = [...(compras || [])]
    .filter((x) => x.data)
    .sort((a, b) => String(a.data).localeCompare(String(b.data)));

  const totalCompras = ordenadas.length;
  const ultima = totalCompras ? ordenadas[totalCompras - 1] : null;
  const diasDesdeUltima = ultima ? Math.max(0, diasEntre(String(ultima.data).slice(0, 10), hoje)) : null;

  // Intervalos reais entre compras (deduplicando mesmo dia)
  const datasUnicas = [...new Set(ordenadas.map((x) => String(x.data).slice(0, 10)))];
  const intervalos = [];
  for (let i = 1; i < datasUnicas.length; i++) {
    const d = diasEntre(datasUnicas[i - 1], datasUnicas[i]);
    if (d > 0) intervalos.push(d);
  }

  let freqDias = null;
  let confianca = 'sem_historico';
  let origemPrevisao = 'sem_dados';

  if (intervalos.length >= 3) {
    // Média ponderada dando mais peso aos últimos ciclos
    const recentes = intervalos.slice(-6);
    const pesos = recentes.map((_, idx) => idx + 1);
    const somaP = pesos.reduce((a, b) => a + b, 0);
    freqDias = Math.max(1, Math.round(recentes.reduce((s, v, idx) => s + v * pesos[idx], 0) / somaP));
    confianca = 'alta';
    origemPrevisao = 'historico_real';
  } else if (intervalos.length >= 1) {
    freqDias = Math.max(1, Math.round(intervalos.reduce((a, b) => a + b, 0) / intervalos.length));
    confianca = 'media';
    origemPrevisao = 'historico_curto';
  } else if (num(cliente.freq_recarga_dias) > 0) {
    freqDias = Math.round(num(cliente.freq_recarga_dias));
    confianca = 'manual';
    origemPrevisao = 'previsao_manual';
  }

  const dataPrevista = ultima && freqDias ? somarDias(String(ultima.data).slice(0, 10), freqDias) : null;
  const diasParaPrevista = dataPrevista ? diasEntre(hoje, dataPrevista) : null;

  // Consumo 30 / 60 / 90 / 365 dias
  const somaPeriodo = (deDias, ateDias = 0) => {
    const ini = somarDias(hoje, -deDias);
    const fim = somarDias(hoje, -ateDias);
    return round2(ordenadas.filter((x) => x.data > ini && x.data <= fim).reduce((s, x) => s + num(x.volume_m3), 0));
  };
  const m3_30d = somaPeriodo(30, 0);
  const m3_30d_ant = somaPeriodo(60, 30);
  const m3_60d = somaPeriodo(60, 0);
  const m3_90d = somaPeriodo(90, 0);
  const m3_365d = somaPeriodo(365, 0);
  const consumoMedioMensal = round2(m3_90d > 0 ? m3_90d / 3 : m3_365d > 0 ? m3_365d / 12 : num(cliente.potencial_m3_mes));
  const tendenciaPct = m3_30d_ant > 0 ? round2(((m3_30d - m3_30d_ant) / m3_30d_ant) * 100) : (m3_30d > 0 ? 100 : 0);

  let categoria = 'acompanhando';
  if (!ultima && !freqDias) {
    categoria = 'sem_historico';
  } else if (diasDesdeUltima != null && freqDias && diasDesdeUltima >= Math.max(60, freqDias * 2.5)) {
    categoria = 'inativo';
  } else if (diasParaPrevista != null && diasParaPrevista < 0) {
    categoria = 'atrasada';
  } else if (diasParaPrevista === 0) {
    categoria = 'hoje';
  } else if (diasParaPrevista === 1) {
    categoria = 'amanha';
  } else if (diasParaPrevista != null && diasParaPrevista <= 7) {
    categoria = 'proximos_7d';
  } else if (m3_30d_ant > 0 && tendenciaPct <= -30) {
    categoria = 'queda_consumo';
  }

  const volUltima = ultima ? num(ultima.volume_m3) : num(cliente.potencial_m3_mes);
  const primeiroNome = String(cliente.responsavel_compras || cliente.nome_fantasia || cliente.nome || '').trim().split(/\s+/)[0];
  const msgWhatsapp = categoria === 'inativo'
    ? `Olá${primeiroNome ? ' ' + primeiroNome : ''}! Faz ${diasDesdeUltima} dias desde sua última recarga de gás hélio aqui na Play Balão. Precisa programar uma entrega ou troca para esta semana?`
    : categoria === 'atrasada'
      ? `Olá${primeiroNome ? ' ' + primeiroNome : ''}! Notei que já se passaram ${diasDesdeUltima} dias da sua última recarga de gás hélio. Quer que a gente já reserve um cilindro cheio para entrega ou troca?`
      : `Olá${primeiroNome ? ' ' + primeiroNome : ''}! Passando para confirmar se já está na hora de programar sua próxima recarga de gás hélio na Play Balão. Temos cilindros cheios prontos para entrega!`;

  return {
    total_compras: totalCompras,
    ultima_compra: ultima ? String(ultima.data).slice(0, 10) : null,
    dias_desde_ultima: diasDesdeUltima,
    freq_media_dias: freqDias,
    confianca,
    origem_previsao: origemPrevisao,
    data_prevista: dataPrevista,
    dias_para_prevista: diasParaPrevista,
    volume_estimado_m3: round2(volUltima),
    m3_30d, m3_60d, m3_90d, m3_365d,
    consumo_medio_mensal_m3: consumoMedioMensal,
    tendencia_pct: tendenciaPct,
    categoria,
    msg_whatsapp: msgWhatsapp,
  };
}

// Produtividade Patrimonial de cada Cilindro (Seção 11)
// Receita é atribuída 1 única vez por operação (em `cilindro_saida_id` na entrega/troca — NUNCA em dois cilindros!).
export function calcularProdutividadeCilindro(cil, opsDoCilindro, movsDoCilindro, hoje = hojeBR()) {
  const est = derivarEstado3D(cil);
  const criadoEm = String(cil.data_aquisicao || cil.criado_em || hoje).slice(0, 10);
  const idadeDias = Math.max(1, diasEntre(criadoEm, hoje));
  const idadeMeses = Math.max(1, idadeDias / 30);

  let ciclos = 0;
  let recargas = 0;
  let receitaTotal = 0;
  let volumeComercializado = 0;
  let manutencoes = 0;
  let ultimaMov = cil.ultima_mov_em ? String(cil.ultima_mov_em).slice(0, 10) : null;

  for (const op of opsDoCilindro || []) {
    if (op.status === 'cancelado' || op.tipo === 'estorno') continue;
    const dt = String(op.em || '').slice(0, 10);
    if (dt && (!ultimaMov || dt > ultimaMov)) ultimaMov = dt;

    const ehSaida = Number(op.cilindro_saida_id) === Number(cil.id);
    const ehDestino = Number(op.cilindro_destino_id) === Number(cil.id);
    if ((op.tipo === 'entrega' || op.tipo === 'troca') && ehSaida) {
      ciclos++;
      recargas++;
      receitaTotal += num(op.receita);
      volumeComercializado += num(op.volume_comercializado || cil.m3);
    } else if (op.tipo === 'envase' && (ehDestino || ehSaida)) {
      recargas++;
    } else if (op.tipo === 'manutencao' || op.tipo === 'inspecao') {
      manutencoes++;
    }
  }

  // Fallback para histórico legado de `movimentos` antes das `cilindro_operacoes`
  if (!opsDoCilindro?.length && movsDoCilindro?.length) {
    for (const m of movsDoCilindro) {
      const dt = String(m.em || '').slice(0, 10);
      if (dt && (!ultimaMov || dt > ultimaMov)) ultimaMov = dt;
      if (m.tipo === 'entrega' || m.tipo === 'troca_saida') ciclos++;
      if (m.tipo === 'envase') recargas++;
      if (m.tipo === 'manutencao') manutencoes++;
    }
  }

  const diasSemMov = ultimaMov ? Math.max(0, diasEntre(ultimaMov, hoje)) : idadeDias;
  // Estimativa de distribuição de tempo pelo histórico (ou posição atual se recém-criado)
  let diasCliente = 0, diasPlay = 0, diasManut = 0;
  const eventos = (movsDoCilindro || [])
    .filter((m) => m.local_depois)
    .sort((a, b) => String(a.em).localeCompare(String(b.em)));
  if (eventos.length) {
    for (let i = 0; i < eventos.length; i++) {
      const ini = String(eventos[i].em).slice(0, 10);
      const fim = i + 1 < eventos.length ? String(eventos[i + 1].em).slice(0, 10) : hoje;
      const d = Math.max(0, diasEntre(ini, fim));
      const loc = eventos[i].local_depois;
      if (loc === 'cliente' || loc === 'no_cliente') diasCliente += d;
      else if (loc === 'manutencao' || loc === 'em_manutencao') diasManut += d;
      else diasPlay += d;
    }
  } else {
    if (est.localizacao === 'no_cliente') diasCliente = idadeDias;
    else if (est.localizacao === 'em_manutencao') diasManut = idadeDias;
    else diasPlay = idadeDias;
  }

  const totalDiasTrack = Math.max(1, diasCliente + diasPlay + diasManut);
  const indiceUtilizacaoPct = round2((diasCliente / totalDiasTrack) * 100);
  const receitaMes = round2(receitaTotal / idadeMeses);
  const receitaCiclo = ciclos > 0 ? round2(receitaTotal / ciclos) : 0;
  const custoAquisicao = num(cil.valor_aquisicao);
  const paybackMeses = custoAquisicao > 0 && receitaMes > 0 ? round2(custoAquisicao / receitaMes) : null;

  return {
    id: cil.id,
    codigo: cil.codigo,
    numero_gravado: cil.numero_gravado,
    tipo: cil.tipo,
    m3: num(cil.m3),
    propriedade: cil.propriedade,
    localizacao: est.localizacao,
    condicao_op: est.condicao_op,
    situacao_com: est.situacao_com,
    cliente_id: cil.cliente_id,
    cliente_nome: cil.cliente_nome || null,
    ciclos,
    recargas,
    dias_play: diasPlay,
    dias_cliente: diasCliente,
    dias_manutencao: diasManut,
    dias_sem_mov: diasSemMov,
    ultima_mov: ultimaMov,
    receita_total: round2(receitaTotal),
    volume_total_m3: round2(volumeComercializado),
    receita_mes: receitaMes,
    receita_ciclo: receitaCiclo,
    valor_aquisicao: custoAquisicao || null,
    payback_meses: paybackMeses,
    utilizacao_pct: indiceUtilizacaoPct,
    manutencoes,
  };
}

// Planejamento Gerencial da Meta de R$ 200.000/mês (Seção 15)
// Diferencia explicitamente REALIZADO, META e PROJEÇÃO.
export function calcularMeta200k(cfg, realizado, tipos, frotaPropriaAtiva) {
  const metaReceita = Math.max(1, num(cfg.meta_receita || 200000));
  const precoM3 = Math.max(1, num(cfg.preco_medio_m3 || 340));
  const custoM3 = Math.max(0, num(cfg.custo_medio_m3 || 145));
  const tribPct = Math.max(0, num(cfg.tributacao_pct ?? 10));
  const varPct = Math.max(0, num(cfg.despesas_variaveis_pct ?? 6));
  const custosFixos = Math.max(0, num(cfg.custos_fixos || 38000));
  const volMedioCliente = Math.max(0.5, num(cfg.volume_medio_cliente || 7.8));
  const cicloMedioDias = Math.max(1, num(cfg.ciclo_medio_dias || 15));

  const recAtual = round2(num(realizado.receita_mes));
  const volAtual = round2(num(realizado.volume_m3_mes));
  const precoRealizadoM3 = volAtual > 0 ? round2(recAtual / volAtual) : 0;

  const volNecessarioM3 = round2(metaReceita / precoM3);
  const receitaFaltante = round2(Math.max(0, metaReceita - recAtual));
  const volumeFaltanteM3 = round2(Math.max(0, receitaFaltante / precoM3));
  const pctAtingido = round2((recAtual / metaReceita) * 100);

  // Margem de contribuição unitária por m³ e ponto de equilíbrio
  const impostosVarPorM3 = precoM3 * ((tribPct + varPct) / 100);
  const margemContribPorM3 = round2(precoM3 - custoM3 - impostosVarPorM3);
  const margemContribPct = round2((margemContribPorM3 / precoM3) * 100);
  const margemContribProjetada = round2(volNecessarioM3 * margemContribPorM3);
  const resultadoLiquidoProjetado = round2(margemContribProjetada - custosFixos);
  const pontoEquilibrioM3 = margemContribPorM3 > 0 ? round2(custosFixos / margemContribPorM3) : null;
  const pontoEquilibrioReceita = pontoEquilibrioM3 != null ? round2(pontoEquilibrioM3 * precoM3) : null;

  // Equivalente em recargas por capacidade
  const equivalenteRecargas = (tipos || []).map((t) => {
    const cap = Math.max(0.1, num(t.m3));
    return {
      codigo: t.codigo,
      nome: t.nome,
      m3: cap,
      recargas_meta_total: Math.ceil(volNecessarioM3 / cap),
      recargas_faltantes: Math.ceil(volumeFaltanteM3 / cap),
    };
  });

  // Novos clientes e frota patrimonial necessária considerando os ciclos reais (30 / cicloMedioDias giros/mês)
  const novosClientesNecessarios = volumeFaltanteM3 > 0 ? Math.ceil(volumeFaltanteM3 / volMedioCliente) : 0;
  const girosPorMes = 30 / cicloMedioDias;
  const m3MedioPorCilindro = frotaPropriaAtiva.qtd > 0
    ? round2(frotaPropriaAtiva.m3_total / frotaPropriaAtiva.qtd)
    : 5.3;
  const capacidadeMensalAtualM3 = round2(frotaPropriaAtiva.m3_total * girosPorMes);
  const deficitCapacidadeM3 = round2(Math.max(0, volNecessarioM3 - capacidadeMensalAtualM3));
  const cilindrosExtrasEstimados = deficitCapacidadeM3 > 0
    ? Math.ceil(deficitCapacidadeM3 / (m3MedioPorCilindro * girosPorMes))
    : 0;

  return {
    meta: {
      meta_receita: metaReceita,
      preco_medio_m3: precoM3,
      custo_medio_m3: custoM3,
      tributacao_pct: tribPct,
      despesas_variaveis_pct: varPct,
      custos_fixos: custosFixos,
      volume_medio_cliente: volMedioCliente,
      ciclo_medio_dias: cicloMedioDias,
    },
    realizado: {
      receita_mes: recAtual,
      volume_m3_mes: volAtual,
      preco_realizado_m3: precoRealizadoM3,
      pct_atingido: pctAtingido,
      frota_propria_qtd: frotaPropriaAtiva.qtd,
      frota_propria_m3: round2(frotaPropriaAtiva.m3_total),
    },
    projecao: {
      volume_necessario_m3: volNecessarioM3,
      receita_faltante: receitaFaltante,
      volume_faltante_m3: volumeFaltanteM3,
      novos_clientes_necessarios: novosClientesNecessarios,
      margem_contrib_m3: margemContribPorM3,
      margem_contrib_pct: margemContribPct,
      margem_contrib_projetada: margemContribProjetada,
      resultado_liquido_projetado: resultadoLiquidoProjetado,
      ponto_equilibrio_m3: pontoEquilibrioM3,
      ponto_equilibrio_receita: pontoEquilibrioReceita,
      giros_mes_estimados: round2(girosPorMes),
      capacidade_mensal_frota_m3: capacidadeMensalAtualM3,
      deficit_capacidade_m3: deficitCapacidadeM3,
      cilindros_extras_estimados: cilindrosExtrasEstimados,
      equivalente_recargas: equivalenteRecargas,
    },
  };
}
