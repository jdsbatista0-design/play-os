// Regras puras (sem banco) do domínio de Gestão Patrimonial e Operacional de Cilindros:
// 1) Máquina de estados em 3 dimensões independentes (Localização × Condição Operacional × Custódia/Vínculo)
// 2) Próxima ação patrimonial recomendada por ativo
// 3) Matriz consolidada por capacidade (m³), localização, disponibilidade, custódia e extraviados
// 4) Indicadores de utilização, giro e ociosidade dos ativos (sem mistura com faturamento comercial de gás)

import { hojeBR, diasEntre, num, round2, situacaoTeste } from './regras.js';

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
  desconhecida: 'Desconhecida',
};

export const LABELS_CONDICAO = {
  cheio: 'Pronto (cheio)',
  parcial: 'Parcial',
  vazio: 'Vazio',
  aguardando_envase: 'Aguardando recarga',
  bloqueado_inspecao: 'Bloqueado p/ inspeção',
  em_manutencao: 'Em manutenção',
  inapto: 'Inapto p/ uso',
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
  contrato_vencido: 'Prazo vencido',
  sem_vinculo: 'Sem vínculo',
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

// Validação rigorosa das combinações entre as 3 dimensões de estado patrimonial.
export function validarEstado3D(localizacao, condicao_op, situacao_com, { cliente_id = null } = {}) {
  if (!LOCALIZACOES.includes(localizacao)) return { ok: false, erro: `Localização inválida: ${localizacao}` };
  if (!CONDICOES_OP.includes(condicao_op)) return { ok: false, erro: `Condição operacional inválida: ${condicao_op}` };
  if (!SITUACOES_COM.includes(situacao_com)) return { ok: false, erro: `Situação de custódia inválida: ${situacao_com}` };

  if (condicao_op === 'baixado') {
    if (situacao_com !== 'sem_vinculo') return { ok: false, erro: 'Cilindro baixado deve ficar sem vínculo.' };
    if (localizacao === 'no_cliente' || localizacao === 'em_transporte') {
      return { ok: false, erro: 'Cilindro baixado não pode estar no cliente nem em transporte.' };
    }
  }
  if (condicao_op === 'extraviado') {
    if (situacao_com === 'disponivel' || situacao_com === 'reservado') {
      return { ok: false, erro: 'Cilindro extraviado não pode ficar disponível ou reservado.' };
    }
  }

  if (CONDICOES_BLOQUEADAS.has(condicao_op) && (situacao_com === 'disponivel' || situacao_com === 'reservado')) {
    return { ok: false, erro: `Cilindro "${LABELS_CONDICAO[condicao_op]}" não pode ficar ${LABELS_SITUACAO[situacao_com].toLowerCase()}.` };
  }

  if (localizacao === 'no_cliente') {
    if (!cliente_id) return { ok: false, erro: 'Cilindro no cliente exige identificação do cliente responsável pela custódia.' };
    if (situacao_com === 'disponivel') return { ok: false, erro: 'Cilindro no cliente não pode estar com situação "Disponível".' };
    if (condicao_op === 'aguardando_envase') return { ok: false, erro: 'Cilindro no cliente não pode estar aguardando recarga na Play.' };
  }

  if (localizacao === 'na_play') {
    if (SITUACOES_CLIENTE.has(situacao_com)) {
      return { ok: false, erro: `Cilindro na Play não pode ter situação "${LABELS_SITUACAO[situacao_com]}".` };
    }
  }

  if (localizacao === 'em_manutencao') {
    if (['disponivel', 'reservado', 'em_comodato', 'em_locacao'].includes(situacao_com)) {
      return { ok: false, erro: 'Cilindro em manutenção não pode estar disponível ou em contrato ativo.' };
    }
  }

  if (localizacao === 'no_fornecedor') {
    if (['disponivel', 'em_comodato', 'em_locacao'].includes(situacao_com)) {
      return { ok: false, erro: 'Cilindro no fornecedor não pode estar disponível ou em comodato/locação.' };
    }
  }

  if (situacao_com === 'disponivel' && localizacao !== 'na_play') {
    return { ok: false, erro: 'Somente cilindros fisicamente na Play podem ficar com situação "Disponível".' };
  }

  return { ok: true };
}

export function paraCamposLegados(localizacao, condicao_op) {
  let local = 'loja';
  if (localizacao === 'no_cliente') local = 'cliente';
  else if (localizacao === 'em_manutencao' || ['em_manutencao', 'bloqueado_inspecao', 'inapto'].includes(condicao_op)) local = 'manutencao';
  else if (condicao_op === 'baixado' || condicao_op === 'extraviado') local = 'baixado';
  else local = 'loja';

  let gas = 'vazio';
  if (condicao_op === 'cheio') gas = 'cheio';
  else if (condicao_op === 'parcial') gas = 'parcial';
  return { local, gas };
}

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

// Próxima ação patrimonial recomendada (sem mistura comercial)
export function proximaAcaoCilindro(c, hoje = hojeBR(), avisoTesteDias = 90) {
  const est = derivarEstado3D(c);
  const teste = situacaoTeste(c.validade_teste, hoje, avisoTesteDias);
  const diasParado = c.ultima_mov_em ? Math.max(0, diasEntre(String(c.ultima_mov_em).slice(0, 10), hoje)) : null;

  if (est.condicao_op === 'baixado') return { acao: 'nenhuma', label: 'Ativo baixado', prioridade: 'baixa' };
  if (est.condicao_op === 'extraviado' || est.localizacao === 'desconhecida') {
    return { acao: 'recebimento', label: 'Localizar em inventário / apurar extravio', prioridade: 'urgente' };
  }
  if (teste === 'vencido') {
    return { acao: 'inspecao', label: 'Bloquear e realizar teste hidrostático', prioridade: 'urgente' };
  }
  if (est.situacao_com === 'contrato_vencido' || (c.diasAtraso || 0) > 0) {
    return { acao: 'retirada', label: `Prazo vencido (${c.diasAtraso || 0}d) — recolher ou prorrogar`, prioridade: 'urgente' };
  }
  if (est.localizacao === 'em_manutencao' || est.condicao_op === 'em_manutencao') {
    return { acao: 'inspecao', label: 'Concluir manutenção / liberar para uso', prioridade: 'media' };
  }
  if (est.localizacao === 'no_fornecedor') {
    return { acao: 'retorno_fornecedor', label: 'Confirmar retorno do fornecedor', prioridade: 'media' };
  }
  if (est.localizacao === 'em_transporte') {
    return { acao: 'recebimento', label: 'Confirmar conclusão do transporte', prioridade: 'alta' };
  }
  if (est.localizacao === 'no_cliente') {
    if (est.situacao_com === 'aguardando_troca') return { acao: 'troca', label: 'Programar troca no cliente', prioridade: 'alta' };
    if (est.situacao_com === 'aguardando_retirada') return { acao: 'retirada', label: 'Programar retirada no cliente', prioridade: 'alta' };
    if (diasParado != null && diasParado >= 30) return { acao: 'retirada', label: `Parado há ${diasParado}d no cliente — confirmar custódia ou recolher`, prioridade: 'alta' };
    return { acao: 'retirada', label: 'Em custódia dentro do prazo', prioridade: 'baixa' };
  }
  if (est.localizacao === 'na_play') {
    if (est.condicao_op === 'vazio' || est.condicao_op === 'aguardando_envase') {
      return { acao: 'envio_fornecedor', label: 'Preparar casco ou enviar ao fornecedor', prioridade: 'media' };
    }
    if (teste === 'a_vencer') {
      return { acao: 'inspecao', label: 'Teste hidrostático próximo do vencimento', prioridade: 'alta' };
    }
    if (diasParado != null && diasParado >= 30) {
      return { acao: 'entrega', label: `Ocioso há ${diasParado}d na Play`, prioridade: 'media' };
    }
    return { acao: 'entrega', label: 'Disponível para entrega ou troca', prioridade: 'baixa' };
  }
  return { acao: 'inspecao', label: 'Conferir condição do cilindro', prioridade: 'media' };
}

// Matriz consolidada por capacidade em m³ (foco em disponibilidade, localização, custódia, manutenção e extravios)
export function calcularMatrizCapacidades(tipos, cilindros) {
  const linhas = tipos.map((t) => ({
    codigo: t.codigo,
    nome: t.nome,
    m3: num(t.m3),
    ordem: t.ordem,
    total: 0,
    cheios_disponiveis: 0,
    vazios_na_play: 0,
    nos_clientes: 0,
    em_transporte: 0,
    no_fornecedor: 0,
    em_manutencao: 0,
    extraviados: 0,
    bloqueados: 0,
    parciais_na_play: 0,
    m3_total_frota: 0,
    m3_disponivel: 0,
    m3_em_clientes: 0,
  }));
  const mapa = new Map(linhas.map((l) => [l.codigo, l]));
  for (const c of cilindros) {
    const est = derivarEstado3D(c);
    if (est.condicao_op === 'baixado') continue;
    const row = mapa.get(c.tipo);
    if (!row) continue;
    row.total++;
    row.m3_total_frota = round2(row.m3_total_frota + row.m3);

    const extraviado = est.condicao_op === 'extraviado' || est.localizacao === 'desconhecida';
    const manut = est.localizacao === 'em_manutencao' || ['em_manutencao', 'bloqueado_inspecao', 'inapto'].includes(est.condicao_op);
    const bloqueado = extraviado || manut || CONDICOES_BLOQUEADAS.has(est.condicao_op);

    if (extraviado) {
      row.extraviados++;
      row.bloqueados++;
    } else if (manut || bloqueado) {
      row.em_manutencao++;
      row.bloqueados++;
    } else if (est.localizacao === 'no_cliente') {
      row.nos_clientes++;
      row.m3_em_clientes = round2(row.m3_em_clientes + row.m3);
    } else if (est.localizacao === 'em_transporte') {
      row.em_transporte++;
    } else if (est.localizacao === 'no_fornecedor') {
      row.no_fornecedor++;
    } else if (est.localizacao === 'na_play') {
      if (est.condicao_op === 'cheio' && (est.situacao_com === 'disponivel' || est.situacao_com === 'reservado')) {
        row.cheios_disponiveis++;
        row.m3_disponivel = round2(row.m3_disponivel + row.m3);
      } else if (est.condicao_op === 'parcial') {
        row.parciais_na_play++;
        row.m3_disponivel = round2(row.m3_disponivel + row.m3);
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
    acc.no_fornecedor += r.no_fornecedor;
    acc.em_manutencao += r.em_manutencao;
    acc.extraviados += r.extraviados;
    acc.bloqueados += r.bloqueados;
    acc.parciais_na_play += r.parciais_na_play;
    acc.m3_total_frota = round2(acc.m3_total_frota + r.m3_total_frota);
    acc.m3_disponivel = round2(acc.m3_disponivel + r.m3_disponivel);
    acc.m3_em_clientes = round2(acc.m3_em_clientes + r.m3_em_clientes);
    return acc;
  }, {
    total: 0, cheios_disponiveis: 0, vazios_na_play: 0, nos_clientes: 0,
    em_transporte: 0, no_fornecedor: 0, em_manutencao: 0, extraviados: 0,
    bloqueados: 0, parciais_na_play: 0, m3_total_frota: 0, m3_disponivel: 0, m3_em_clientes: 0,
  });
  return { linhas, totais };
}

// Indicadores puramente patrimoniais e operacionais de utilização de cada cilindro (ZERO receita/faturamento!)
export function calcularUtilizacaoCilindro(cil, opsDoCilindro, movsDoCilindro, hoje = hojeBR()) {
  const est = derivarEstado3D(cil);
  const criadoEm = String(cil.data_aquisicao || cil.criado_em || hoje).slice(0, 10);
  const idadeDias = Math.max(1, diasEntre(criadoEm, hoje));

  let ciclos = 0;
  let manutencoes = 0;
  let ultimaMov = cil.ultima_mov_em ? String(cil.ultima_mov_em).slice(0, 10) : null;

  for (const op of opsDoCilindro || []) {
    if (op.status === 'cancelado' || op.tipo === 'estorno') continue;
    const dt = String(op.em || '').slice(0, 10);
    if (dt && (!ultimaMov || dt > ultimaMov)) ultimaMov = dt;

    const ehSaida = Number(op.cilindro_saida_id) === Number(cil.id);
    if ((op.tipo === 'entrega' || op.tipo === 'troca') && ehSaida) {
      ciclos++;
    } else if (op.tipo === 'manutencao' || op.tipo === 'inspecao') {
      manutencoes++;
    }
  }

  if (!opsDoCilindro?.length && movsDoCilindro?.length) {
    for (const m of movsDoCilindro) {
      const dt = String(m.em || '').slice(0, 10);
      if (dt && (!ultimaMov || dt > ultimaMov)) ultimaMov = dt;
      if (m.tipo === 'entrega' || m.tipo === 'troca_saida') ciclos++;
      if (m.tipo === 'manutencao' || m.tipo === 'inspecao') manutencoes++;
    }
  }

  const diasSemMov = ultimaMov ? Math.max(0, diasEntre(ultimaMov, hoje)) : idadeDias;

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
  const utilizacaoPct = round2((diasCliente / totalDiasTrack) * 100);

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
    dias_play: diasPlay,
    dias_cliente: diasCliente,
    dias_manutencao: diasManut,
    dias_sem_mov: diasSemMov,
    ultima_mov: ultimaMov,
    utilizacao_pct: utilizacaoPct,
    manutencoes,
    extraviado: est.condicao_op === 'extraviado' || est.localizacao === 'desconhecida',
  };
}

// Alias retrocompatível para testes existentes
export const calcularProdutividadeCilindro = calcularUtilizacaoCilindro;
