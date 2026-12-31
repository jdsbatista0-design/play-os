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
  'em_conferencia',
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
  'uso_interno',
  'em_comodato',
  'em_locacao',
  'aguardando_troca',
  'aguardando_retirada',
  'contrato_vencido',
  'sem_vinculo',
];

export const LABELS_LOCALIZACAO = {
  na_play: 'Na Play',
  no_cliente: 'Em cliente',
  em_transporte: 'Em transporte',
  no_fornecedor: 'No fornecedor',
  em_manutencao: 'Em manutenção',
  em_conferencia: 'Em conferência',
  desconhecida: 'Desconhecida',
};

export const LABELS_CONDICAO = {
  cheio: 'Pronto (cheio)',
  parcial: 'Com gás residual',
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
  uso_interno: 'Uso interno (Decoração)',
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
    if (c.propriedade && c.propriedade !== 'play') {
      return { acao: 'detalhe', label: 'Casco próprio do cliente', prioridade: 'baixa' };
    }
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
      const ehPlay = !c.propriedade || c.propriedade === 'play';
      // "Pronto" tem uma definição só no sistema: cheio, da Play, livre e com o teste hidrostático em dia.
      if (est.condicao_op === 'cheio' && ehPlay && est.situacao_com === 'disponivel' && !(c.validade_teste && String(c.validade_teste).slice(0, 10) < hojeBR())) {
        row.cheios_disponiveis++;
        const volCh = c.gas_m3 != null && c.gas_m3 !== '' ? num(c.gas_m3) : row.m3;
        row.m3_disponivel = round2(row.m3_disponivel + volCh);
      } else if (est.condicao_op === 'parcial' && ehPlay && est.situacao_com !== 'uso_interno') {
        row.parciais_na_play++;
        const volParc = c.gas_m3 != null && c.gas_m3 !== '' ? num(c.gas_m3) : 0;
        row.m3_disponivel = round2(row.m3_disponivel + volParc);
      } else if (est.condicao_op === 'vazio' || est.condicao_op === 'aguardando_envase') {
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

// ---------- 5. MOTOR UNIFICADO DA GESTÃO À VISTA (KANBAN + MATRIZ + GÁS REAL + STATUS ≠ AÇÃO) ----------
export const ETAPAS_GESTAO_VISTA = [
  { id: 'vazios', nome: 'Vazios', grupo: 'ciclo', cor: '#64748b' },
  { id: 'preparacao', nome: 'Em preparação / enchimento', grupo: 'ciclo', cor: '#0284c7' },
  { id: 'prontos', nome: 'Prontos', grupo: 'ciclo', cor: '#047857' },
  { id: 'reservados', nome: 'Reservados', grupo: 'ciclo', cor: '#2563eb' },
  { id: 'em_entrega', nome: 'Em entrega', grupo: 'ciclo', cor: '#d97706' },
  { id: 'nos_clientes', nome: 'Em cliente', grupo: 'ciclo', cor: '#0B3D52' },
  { id: 'em_retorno', nome: 'Para retirar', grupo: 'ciclo', cor: '#ea580c' },
  { id: 'em_conferencia', nome: 'Em conferência', grupo: 'ciclo', cor: '#b45309' },
  { id: 'aguardando_id', nome: 'Aguardando identificação', grupo: 'ramificacao', cor: '#7c3aed' },
  { id: 'residual', nome: 'Para encher (c/ sobra)', grupo: 'ciclo', cor: '#0891b2' },
  { id: 'uso_interno', nome: 'Uso interno', grupo: 'ramificacao', cor: '#6d28d9' },
  { id: 'manutencao', nome: 'Em manutenção', grupo: 'ramificacao', cor: '#c2410c' },
  { id: 'extraviados', nome: 'Extraviados', grupo: 'ramificacao', cor: '#b91c1c' },
];

export const MAPA_ETAPAS_GV = Object.fromEntries(ETAPAS_GESTAO_VISTA.map((e) => [e.id, e]));

// Separa estritamente capacidade nominal (m³) × gás efetivamente aferido (m³) × não aferido (null).
// Regra: ausência de aferição NUNCA vira 0 e cilindro no cliente NUNCA é presumido cheio.
export function aferirGasCilindro(c) {
  const est = derivarEstado3D(c);
  const nominal = round2(num(c.m3));
  const aferidoEm = c.gas_aferido_em || c.ultima_mov_em || null;

  if (est.condicao_op === 'extraviado' || est.localizacao === 'desconhecida') {
    return { capacidade_nominal_m3: nominal, gas_aferido_m3: null, gas_situacao: 'nao_aferido', gas_label: 'Não aferido', aferido_em: null };
  }
  if (est.localizacao === 'no_cliente') {
    return { capacidade_nominal_m3: nominal, gas_aferido_m3: null, gas_situacao: 'nao_aferido', gas_label: 'No cliente (não aferido)', aferido_em: aferidoEm };
  }
  if (est.condicao_op === 'cheio') {
    const vol = c.gas_m3 != null && c.gas_m3 !== '' ? round2(Math.min(nominal, Math.max(0, num(c.gas_m3)))) : nominal;
    return { capacidade_nominal_m3: nominal, gas_aferido_m3: vol, gas_situacao: 'cheio', gas_label: `Cheio (${vol.toFixed(2).replace('.', ',')} m³)`, aferido_em: aferidoEm };
  }
  if (est.condicao_op === 'parcial') {
    if (c.gas_m3 != null && c.gas_m3 !== '') {
      const vol = round2(Math.min(nominal, Math.max(0, num(c.gas_m3))));
      return { capacidade_nominal_m3: nominal, gas_aferido_m3: vol, gas_situacao: 'residual', gas_label: `Residual (${vol.toFixed(2).replace('.', ',')} m³)`, aferido_em: aferidoEm };
    }
    return { capacidade_nominal_m3: nominal, gas_aferido_m3: null, gas_situacao: 'nao_aferido', gas_label: 'Residual (não aferido)', aferido_em: null };
  }
  if (est.condicao_op === 'vazio' || est.condicao_op === 'aguardando_envase') {
    if (['na_play', 'no_fornecedor', 'em_manutencao', 'em_conferencia'].includes(est.localizacao)) {
      return { capacidade_nominal_m3: nominal, gas_aferido_m3: 0, gas_situacao: 'vazio', gas_label: 'Vazio (0,00 m³)', aferido_em: aferidoEm };
    }
  }
  return { capacidade_nominal_m3: nominal, gas_aferido_m3: null, gas_situacao: 'nao_aferido', gas_label: 'Não aferido', aferido_em: null };
}

// Cada cilindro ativo pertence a EXATAMENTE 1 etapa principal (sem duplicidade na Gestão à Vista).
export function classificarEtapaCilindro(c) {
  const est = derivarEstado3D(c);
  if (est.condicao_op === 'baixado') return null;
  if (est.condicao_op === 'extraviado' || est.localizacao === 'desconhecida') return 'extraviados';
  if (est.localizacao === 'em_manutencao' || ['em_manutencao', 'bloqueado_inspecao', 'inapto'].includes(est.condicao_op)) return 'manutencao';
  if (est.situacao_com === 'uso_interno' || est.condicao_op === 'uso_interno') return 'uso_interno';
  if (est.localizacao === 'em_conferencia' || est.condicao_op === 'em_conferencia') return 'em_conferencia';
  if (est.localizacao === 'no_cliente') return 'nos_clientes';
  if (est.localizacao === 'em_transporte') {
    return est.situacao_com === 'aguardando_retirada' ? 'em_retorno' : 'em_entrega';
  }
  if (est.localizacao === 'no_fornecedor' || est.condicao_op === 'aguardando_envase') return 'preparacao';
  if (est.situacao_com === 'reservado') return 'reservados';
  if (est.condicao_op === 'cheio') return 'prontos';
  if (est.condicao_op === 'parcial') return 'residual';
  return 'vazios';
}

// Separa estritamente ESTADO ATUAL × LOCALIZAÇÃO × GÁS × CONTRATO × PENDÊNCIAS × PRÓXIMA AÇÃO.
export function descreverEstadoCilindro(c, hoje = hojeBR(), avisoTesteDias = 90) {
  const est = derivarEstado3D(c);
  const etapa = classificarEtapaCilindro(c);
  const metaEtapa = MAPA_ETAPAS_GV[etapa] || { id: 'vazios', nome: 'Baixado', cor: '#64748b' };
  const gas = aferirGasCilindro(c);
  const teste = c.teste || situacaoTeste(c.validade_teste, hoje, avisoTesteDias);
  const diasAtraso = Number(c.diasAtraso || 0);

  const pendencias = [];
  const ehPlay = !c.propriedade || c.propriedade === 'play';
  if (diasAtraso > 0) pendencias.push({ codigo: 'atraso', label: `Devolução atrasada ${diasAtraso}d`, severidade: 'err' });
  if (ehPlay && est.localizacao === 'no_cliente' && !c.contrato_assinado_em && c.contrato_ativo_id) {
    pendencias.push({ codigo: 'sem_assinatura', label: 'Contrato sem assinatura', severidade: 'warn' });
  } else if (ehPlay && est.localizacao === 'no_cliente' && !c.contrato_ativo_id) {
    pendencias.push({ codigo: 'sem_contrato', label: 'Sem contrato vinculado', severidade: 'warn' });
  }
  if (teste === 'vencido') pendencias.push({ codigo: 'teste_vencido', label: 'Teste hidrostático vencido', severidade: 'err' });
  else if (teste === 'a_vencer') pendencias.push({ codigo: 'teste_vencer', label: 'Teste vence em breve', severidade: 'warn' });
  if (est.localizacao === 'na_play' && gas.gas_aferido_m3 == null) {
    pendencias.push({ codigo: 'gas_nao_aferido', label: 'Gás não medido (pendência gestão)', severidade: 'warn' });
  }

  let contratual_label = 'Livre';
  if (est.localizacao === 'no_cliente') {
    if (diasAtraso > 0) contratual_label = `Atrasado ${diasAtraso}d`;
    else if (c.contrato_codigo && c.contrato_assinado_em) contratual_label = `${c.contrato_codigo} · Assinado`;
    else if (c.contrato_codigo) contratual_label = `${c.contrato_codigo} · Sem assinatura`;
    else contratual_label = 'Em custódia (sem contrato)';
  } else if (est.situacao_com === 'reservado') contratual_label = 'Reservado';
  else if (['extraviados', 'manutencao', 'uso_interno'].includes(etapa)) contratual_label = 'Sem vínculo';

  // Próxima ação: SEMPRE verbo explícito, nunca parecendo status atual e nunca verde sólido em item extraviado/erro
  let proxima_acao = { acao: 'detalhe', label: 'Abrir ficha', estilo: 'sec' };
  if (etapa === 'extraviados') proxima_acao = { acao: 'localizar', label: 'Registrar localização', estilo: 'sec' };
  else if (etapa === 'prontos') proxima_acao = { acao: 'entrega', label: 'Entregar', estilo: 'pri' };
  else if (etapa === 'vazios') proxima_acao = { acao: 'preparacao', label: 'Registrar enchimento', estilo: 'sec' };
  else if (etapa === 'preparacao') proxima_acao = { acao: est.localizacao === 'no_fornecedor' ? 'retorno_fornecedor' : 'preparacao', label: est.localizacao === 'no_fornecedor' ? 'Confirmar retorno' : 'Marcar pronto', estilo: 'pri' };
  else if (etapa === 'residual') proxima_acao = { acao: 'preparacao', label: 'Registrar enchimento', estilo: 'sec' };
  else if (etapa === 'nos_clientes') proxima_acao = { acao: 'retirada', label: 'Receber devolução', estilo: 'pri' };
  else if (etapa === 'em_entrega') proxima_acao = { acao: 'confirmar_entrega', label: 'Confirmar entrega', estilo: 'pri' };
  else if (etapa === 'em_retorno') proxima_acao = { acao: 'retirada', label: 'Confirmar recebimento', estilo: 'pri' };
  else if (etapa === 'em_conferencia') proxima_acao = { acao: 'conferir', label: 'Conferir e classificar', estilo: 'pri' };
  else if (etapa === 'uso_interno') proxima_acao = { acao: 'encerrar_uso_interno', label: 'Encerrar uso interno', estilo: 'sec' };
  else if (etapa === 'manutencao') proxima_acao = { acao: 'inspecao', label: 'Registrar inspeção', estilo: 'sec' };
  else if (etapa === 'reservados') proxima_acao = { acao: 'confirmar_entrega', label: 'Abrir na rota', estilo: 'pri' };

  const localizacao_label = est.localizacao === 'no_cliente'
    ? (c.cliente_nome ? `Cliente: ${c.cliente_nome}` : 'No cliente')
    : est.localizacao === 'desconhecida'
      ? (c.ultima_localizacao ? `Desconhecida (últ.: ${c.ultima_localizacao})` : 'Desconhecida (últ.: Play)')
      : (LABELS_LOCALIZACAO[est.localizacao] || est.localizacao);

  return {
    etapa,
    etapa_nome: metaEtapa.nome,
    etapa_cor: metaEtapa.cor,
    estado_atual_label: metaEtapa.nome,
    localizacao_label,
    gas,
    contratual_label,
    pendencias,
    tem_pendencia: pendencias.length > 0,
    proxima_acao,
  };
}

// Calcula Kanban + Matriz a partir da mesma lista filtrada (100% consistente: soma Kanban == soma Matriz == frota filtrada)
export function calcularGestaoVista(tipos, cilindros, provisorios = []) {
  const etapasMap = new Map();
  for (const e of ETAPAS_GESTAO_VISTA) {
    etapasMap.set(e.id, {
      ...e,
      qtd: 0,
      por_capacidade: Object.fromEntries(tipos.map((t) => [t.codigo, 0])),
      nominal_m3: 0,
      gas_aferido_m3: 0,
      sem_afericao_qtd: 0,
      soma_dias: 0,
      tempo_medio_dias: 0,
      pendencias_qtd: 0,
    });
  }

  const matrizLinhas = tipos.map((t) => ({
    codigo: t.codigo,
    nome: t.nome,
    m3: round2(num(t.m3)),
    ordem: t.ordem,
    celulas: Object.fromEntries(ETAPAS_GESTAO_VISTA.map((e) => [e.id, { qtd: 0, nominal_m3: 0, gas_aferido_m3: 0, sem_afericao_qtd: 0 }])),
    total_qtd: 0,
    total_nominal_m3: 0,
    total_gas_aferido_m3: 0,
    total_sem_afericao: 0,
  }));
  const matMap = new Map(matrizLinhas.map((l) => [l.codigo, l]));

  const resumo = {
    total_cilindros: 0,
    total_provisorios: provisorios.length,
    nominal_m3: 0,
    gas_aferido_m3: 0,
    sem_afericao_qtd: 0,
    pendencias_qtd: 0,
  };

  for (const c of cilindros) {
    const etapa = c.etapa || classificarEtapaCilindro(c);
    if (!etapa || !etapasMap.has(etapa)) continue;
    const col = etapasMap.get(etapa);
    const gas = c.gas_info || aferirGasCilindro(c);
    const dias = Number(c.dias_na_situacao || 0);
    const pend = c.tem_pendencia ? 1 : 0;

    col.qtd++;
    if (c.tipo in col.por_capacidade) col.por_capacidade[c.tipo]++;
    col.nominal_m3 = round2(col.nominal_m3 + gas.capacidade_nominal_m3);
    if (gas.gas_aferido_m3 != null) col.gas_aferido_m3 = round2(col.gas_aferido_m3 + gas.gas_aferido_m3);
    else col.sem_afericao_qtd++;
    col.soma_dias += dias;
    col.pendencias_qtd += pend;

    resumo.total_cilindros++;
    resumo.nominal_m3 = round2(resumo.nominal_m3 + gas.capacidade_nominal_m3);
    if (gas.gas_aferido_m3 != null) resumo.gas_aferido_m3 = round2(resumo.gas_aferido_m3 + gas.gas_aferido_m3);
    else resumo.sem_afericao_qtd++;
    resumo.pendencias_qtd += pend;

    const ml = matMap.get(c.tipo);
    if (ml) {
      const cel = ml.celulas[etapa];
      cel.qtd++;
      cel.nominal_m3 = round2(cel.nominal_m3 + gas.capacidade_nominal_m3);
      if (gas.gas_aferido_m3 != null) cel.gas_aferido_m3 = round2(cel.gas_aferido_m3 + gas.gas_aferido_m3);
      else cel.sem_afericao_qtd++;

      ml.total_qtd++;
      ml.total_nominal_m3 = round2(ml.total_nominal_m3 + gas.capacidade_nominal_m3);
      if (gas.gas_aferido_m3 != null) ml.total_gas_aferido_m3 = round2(ml.total_gas_aferido_m3 + gas.gas_aferido_m3);
      else ml.total_sem_afericao++;
    }
  }

  // Registros provisórios aparecem exclusivamente na coluna aguardando_id (sem inflar total_cilindros patrimoniais)
  const colProv = etapasMap.get('aguardando_id');
  if (colProv && provisorios.length) {
    colProv.qtd = provisorios.length;
    colProv.pendencias_qtd = provisorios.length;
    for (const pr of provisorios) {
      if (pr.tipo_estimado && pr.tipo_estimado in colProv.por_capacidade) colProv.por_capacidade[pr.tipo_estimado]++;
      if (pr.gas_m3_aferido != null) colProv.gas_aferido_m3 = round2(colProv.gas_aferido_m3 + num(pr.gas_m3_aferido));
      else colProv.sem_afericao_qtd++;
    }
  }

  const etapas = [...etapasMap.values()].map((e) => ({
    ...e,
    tempo_medio_dias: e.qtd > 0 ? round2(e.soma_dias / e.qtd) : 0,
  }));

  return { etapas, matriz: matrizLinhas, resumo };
}

// Matriz central de elegibilidade por operação física
export function elegivelParaOperacao(c, operacao) {
  const est = derivarEstado3D(c);
  if (est.condicao_op === 'baixado') return operacao === 'consultar';
  const bloq = CONDICOES_BLOQUEADAS.has(est.condicao_op) || c.teste === 'vencido';
  if (operacao === 'consultar') return true;
  if (operacao === 'entregar' || operacao === 'troca_saida') {
    const condOk = (c.propriedade && c.propriedade !== 'play') ? ['cheio', 'parcial'].includes(est.condicao_op) : est.condicao_op === 'cheio';
    return est.localizacao === 'na_play' && condOk && !bloq && est.situacao_com !== 'uso_interno';
  }
  if (operacao === 'recolher' || operacao === 'troca_entrada') {
    return ['no_cliente', 'em_transporte'].includes(est.localizacao);
  }
  if (operacao === 'encher') {
    return ['na_play', 'no_fornecedor'].includes(est.localizacao) && ['vazio', 'parcial', 'aguardando_envase'].includes(est.condicao_op) && !bloq && est.situacao_com !== 'uso_interno';
  }
  if (operacao === 'uso_interno') {
    return est.localizacao === 'na_play' && ['cheio', 'parcial'].includes(est.condicao_op) && !bloq && est.situacao_com !== 'uso_interno';
  }
  if (operacao === 'localizar') {
    return est.condicao_op === 'extraviado' || est.localizacao === 'desconhecida';
  }
  return false;
}
