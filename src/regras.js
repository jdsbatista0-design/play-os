// Regras de negócio puras (sem banco): datas, diárias do comodato, volume de gás m³ e preço da ficha técnica.
// Testadas isoladamente em teste/regras.test.mjs.

// "Hoje" no horário de Brasília (UTC-3, sem horário de verão desde 2019).
export function hojeBR(agora = Date.now()) {
  return new Date(agora - 3 * 3600 * 1000).toISOString().slice(0, 10);
}

export function somarDias(data, dias) {
  const [a, m, d] = data.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
}

export function diasEntre(de, ate) {
  const [a1, m1, d1] = de.split('-').map(Number);
  const [a2, m2, d2] = ate.split('-').map(Number);
  return Math.round((Date.UTC(a2, m2 - 1, d2) - Date.UTC(a1, m1 - 1, d1)) / 86400000);
}

export function semAcento(t) {
  return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

export function validarCpfCnpj(doc) {
  const d = String(doc || '').replace(/\D+/g, '');
  if (!d) return false;
  if (/^(\d)\1+$/.test(d)) return false; // rejeita 11111111111, 00000000000, etc.
  if (d.length === 11) {
    let soma = 0;
    for (let i = 0; i < 9; i++) soma += Number(d[i]) * (10 - i);
    let dv1 = 11 - (soma % 11);
    if (dv1 >= 10) dv1 = 0;
    if (dv1 !== Number(d[9])) return false;
    soma = 0;
    for (let i = 0; i < 10; i++) soma += Number(d[i]) * (11 - i);
    let dv2 = 11 - (soma % 11);
    if (dv2 >= 10) dv2 = 0;
    return dv2 === Number(d[10]);
  }
  if (d.length === 14) {
    const p1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const p2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let soma = 0;
    for (let i = 0; i < 12; i++) soma += Number(d[i]) * p1[i];
    let dv1 = soma % 11 < 2 ? 0 : 11 - (soma % 11);
    if (dv1 !== Number(d[12])) return false;
    soma = 0;
    for (let i = 0; i < 13; i++) soma += Number(d[i]) * p2[i];
    let dv2 = soma % 11 < 2 ? 0 : 11 - (soma % 11);
    return dv2 === Number(d[13]);
  }
  return false;
}

// Prazo do comodato por cilindro. Sempre empréstimo gratuito; muda só o tempo que o cliente pode ficar.
export const PRAZOS_COMODATO = ['padrao', 'longo', 'livre'];
export const DIAS_TROCA_LIVRE = 365; // validade do contrato; na troca livre não corre diária
export const diasDoPrazo = (prazo, p) => (prazo === 'livre' ? DIAS_TROCA_LIVRE : prazo === 'longo' ? (Number(p.prazo_longo_dias) || 30) : Number(p.dias_livres ?? 5));

// Comodato: o cliente tem `dias_livres` dias corridos depois do dia da entrega,
// mais os dias de prorrogação. Prazo que cai no sábado ou domingo passa para segunda.
export function prazoComodato(c) {
  return ajustarFimDeSemana(somarDias(c.entregue_em, (c.dias_livres || 0) + (c.prorrogacao_dias || 0)));
}

// Prorrogação de comodato: o novo prazo conta a partir do prazo ATUAL (já passado para segunda
// quando caiu no fim de semana) e também é ajustado. Devolve quantos dias somar em prorrogacao_dias
// para o comodato bater exatamente com esse novo prazo (o mesmo que o contrato mostra).
export function prorrogacaoComodato(k, dias) {
  const novoLimite = ajustarFimDeSemana(somarDias(prazoComodato(k), Number(dias) || 0));
  return { novoLimite, incremento: incrementoAtePrazo(k, novoLimite) };
}

// Dias a somar em prorrogacao_dias para o prazo do comodato chegar a `limite` (0 se já chega).
export function incrementoAtePrazo(k, limite) {
  const base = somarDias(k.entregue_em, Number(k.dias_livres) || 0);
  const alvo = diasEntre(base, String(limite).slice(0, 10));
  return Math.max(0, alvo - (Number(k.prorrogacao_dias) || 0));
}

export function ajustarFimDeSemana(data) {
  const [a, m, d] = data.split('-').map(Number);
  const dia = new Date(Date.UTC(a, m - 1, d)).getUTCDay();
  if (dia === 6) return somarDias(data, 2);
  if (dia === 0) return somarDias(data, 1);
  return data;
}

// Manômetro: m³ = capacidade × bar lido ÷ bar de cheio, entre 0 e a capacidade (REGRAS.md, regra 4).
export function m3PeloManometro(capacidadeM3, barLido, barCheio) {
  const cap = Number(capacidadeM3);
  const cheio = Number(barCheio);
  if (!(cheio > 0)) throw new Error('Pressão de cheio (bar) não configurada para este tamanho.');
  const v = cap * Number(barLido) / cheio;
  return Math.round(Math.min(cap, Math.max(0, v)) * 100) / 100;
}

export function situacaoComodato(c, hoje = hojeBR()) {
  const limite = prazoComodato(c);
  const fim = c.recolhido_em || c.devolvido_em || hoje;
  const trocaLivre = c.regime === 'troca_livre';
  const diasAtraso = trocaLivre ? 0 : Math.max(0, diasEntre(limite, fim));
  const valorDiarias = trocaLivre ? 0 : round2(diasAtraso * (c.diaria || 0));
  const lancado = round2(c.diarias_lancadas || 0);
  const encerrado = !!(c.recolhido_em || c.devolvido_em || c.status === 'encerrado');
  let situacao;
  if (encerrado) situacao = 'encerrado';
  else if (!c.termo_aceite_em) situacao = 'pendente_assinatura';
  else if (diasAtraso > 0) situacao = 'vencido';
  else situacao = 'ativo';
  return {
    limite,
    diasAtraso,
    diasParaVencer: encerrado ? null : diasEntre(hoje, limite),
    valorDiarias,
    aLancar: round2(Math.max(0, valorDiarias - lancado)),
    situacao,
    vencido: !encerrado && diasAtraso > 0,
  };
}

// Conta corrente de diárias (decisão Jow 06/12/2026):
// devido = diasAtraso × diaria; saldo = max(0, devido − pago − abonado).
// Com saldo zero, status reflete o último lançamento (pago ou abonado).
// Se o cilindro segue no cliente após abono/pagamento, novos dias voltam a gerar saldo > 0 (status 'aberta').
export function contaCorrenteDiaria(k, hoje = hojeBR()) {
  const sit = situacaoComodato(k, hoje);
  const devido = sit.valorDiarias;
  const valorPago = round2(num(k.diaria_valor_pago || 0));
  let valorAbonado = round2(num(k.diaria_abonada_valor || 0));
  // Compatibilidade com abonos gravados antes da v24 (quando ainda não existia diaria_abonada_valor)
  if (valorAbonado === 0 && k.diaria_status === 'abonado' && k.diaria_abonada_em && (k.status === 'encerrado' || k.devolvido_em || k.recolhido_em)) {
    valorAbonado = round2(Math.max(0, devido - valorPago));
  }
  const saldo = round2(Math.max(0, devido - valorPago - valorAbonado));
  let status;
  if (sit.diasAtraso <= 0) {
    status = 'em_dia';
  } else if (saldo <= 0) {
    status = k.diaria_status === 'abonado' ? 'abonado' : 'pago';
  } else {
    status = k.diaria_status === 'cobrado' ? 'cobrado' : 'aberta';
  }
  return {
    ...sit,
    devido,
    valorPago,
    valorAbonado,
    saldo,
    status,
  };
}

// Nº do pedido no Gestor: desde 29/12/2026 é só referência OPCIONAL (o Play OS numera os próprios pedidos).
// O parâmetro `obrigatorio` é mantido por compatibilidade e não bloqueia mais nada. Máx. 40 caracteres.
export function validarPedidoGestor(valor, _obrigatorio = false) {
  const s = String(valor ?? '').trim();
  if (!s) return { ok: true, valor: null };
  if (s.length > 40) return { ok: false, erro: 'O nº do pedido no Gestor pode ter no máximo 40 caracteres.' };
  return { ok: true, valor: s };
}

// Converte timestamp SQLite ('YYYY-MM-DD HH:MM:SS' em UTC) ou ISO para ms UTC.
export function parseTsUtc(ts) {
  if (ts == null || ts === '') return NaN;
  if (typeof ts === 'number') return ts;
  const s = String(ts).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(s + 'T03:00:00Z'); // 00:00 Curitiba
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)) {
    return Date.parse(s.replace(' ', 'T') + (s.length === 16 ? ':00Z' : 'Z'));
  }
  return Date.parse(s);
}

// Horas úteis entre dois timestamps (UTC ou ISO), contando apenas segunda a sexta
// no fuso de Curitiba (UTC-3). Sábado e domingo não contam.
// Ex.: sexta 11h00 Curitiba -> segunda 10h10 Curitiba = 23,17 h.
export function horasUteisEntre(inicioIso, fimIso) {
  const t0 = parseTsUtc(inicioIso);
  const t1 = parseTsUtc(fimIso);
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) return 0;
  const OFF = 3 * 3600 * 1000; // UTC-3
  let cur = t0 - OFF;
  const end = t1 - OFF;
  let totalMs = 0;
  while (cur < end) {
    const d = new Date(cur);
    const dow = d.getUTCDay(); // 0=dom, 6=sab (já deslocado p/ fuso de Curitiba)
    const proxDia = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
    const passoFim = Math.min(end, proxDia);
    if (dow >= 1 && dow <= 5) totalMs += (passoFim - cur);
    cur = passoFim;
  }
  return round2(totalMs / 3600000);
}

// Filtro SQL largo sem LIMIT cego para comodatos abertos ou encerrados com possível saldo de diária.
export const SQL_FILTRO_COMODATOS_PENDENTES = `
  k.status = 'aberto'
  OR (
    COALESCE(k.recolhido_em, k.devolvido_em) IS NOT NULL
    AND (julianday(COALESCE(k.recolhido_em, k.devolvido_em)) - julianday(k.entregue_em) - COALESCE(k.dias_livres, 0) - COALESCE(k.prorrogacao_dias, 0)) * COALESCE(k.diaria, 0)
        > COALESCE(k.diaria_valor_pago, 0) + COALESCE(k.diaria_abonada_valor, 0) - 0.01
  )
`;

// Teste hidrostático: vencido não pode ser enchido.
export function situacaoTeste(validade, hoje = hojeBR(), avisoDias = 90) {
  if (!validade) return 'sem_registro';
  const faltam = diasEntre(hoje, validade);
  if (faltam < 0) return 'vencido';
  if (faltam <= avisoDias) return 'a_vencer';
  return 'ok';
}

// Volume real de gás em m³ dentro de um cilindro.
// Cheio = capacidade m³ do tipo; vazio = 0; parcial = gas_m3 informado (ou 50% se legado sem medição).
export function volumeCilindro(c, m3Tipo) {
  const cap = Math.max(0, num(m3Tipo ?? c.m3));
  if (c.gas === 'vazio') return 0;
  if (c.gas === 'cheio') return round2(cap);
  if (c.gas_m3 != null && c.gas_m3 !== '') {
    const v = num(c.gas_m3);
    return round2(Math.min(cap, Math.max(0, v)));
  }
  return round2(cap * 0.5);
}

// Preço unitário de um material comprado em pacote (ex.: pacote de 50 balões 11" por R$ 95 → R$ 1,90).
export function precoUnitario(m) {
  const qtd = Number(m.pacote_qtd) || 1;
  return round4((Number(m.pacote_preco) || 0) / qtd);
}

// Fórmula da ficha técnica:
// [materiais a preço de balcão; látex e itens com perda × (1 + perda)]
// + [mão de obra em blocos de 15 min × valor do bloco] + [entrega/montagem]
// → × (1 + margem) → arredonda para cima.
export function precoFicha(itens, minutos, entrega, p) {
  const perda = num(p.perda_pct) / 100;
  const blocoMin = num(p.bloco_minutos) || 15;
  const valorHora = num(p.valor_hora);
  const margem = num(p.margem_pct) / 100;
  const arred = num(p.arredondar_para) || 1;

  let materiais = 0;
  let perdaValor = 0;
  const linhas = itens.map((i) => {
    const unit = precoUnitario(i);
    const base = unit * num(i.quantidade);
    const comPerda = i.aplica_perda ? base * perda : 0;
    materiais += base;
    perdaValor += comPerda;
    return { ...i, preco_unit: unit, subtotal: round2(base + comPerda) };
  });
  const blocos = Math.ceil((num(minutos) || 0) / blocoMin);
  const maoDeObra = blocos * valorHora * (blocoMin / 60);
  const entregaValor = num(entrega);
  const antesMargem = materiais + perdaValor + maoDeObra + entregaValor;
  const margemValor = antesMargem * margem;
  const bruto = antesMargem + margemValor;
  const preco = Math.ceil(round2(bruto) / arred - 1e-9) * arred;
  return {
    linhas,
    materiais: round2(materiais),
    perda: round2(perdaValor),
    blocos,
    maoDeObra: round2(maoDeObra),
    entrega: round2(entregaValor),
    custoBase: round2(antesMargem),
    margem: round2(margemValor),
    bruto: round2(bruto),
    preco: round2(preco),
  };
}

// Semáforo de margem/desconto para ajudar a vendedora a não vender no prejuízo.
export function resumoMargem(custoBase, precoCalculado, valorVenda) {
  const base = num(custoBase);
  const calc = num(precoCalculado);
  const venda = num(valorVenda);
  const descontoReais = round2(Math.max(0, calc - venda));
  const descontoPct = calc > 0 ? round2((descontoReais / calc) * 100) : 0;
  const lucroReais = round2(venda - base);
  const margemPct = venda > 0 ? round2((lucroReais / venda) * 100) : 0;
  let nivel = 'ok';
  if (lucroReais < 0) nivel = 'erro';
  else if (margemPct < 10) nivel = 'alerta';
  return { custoBase: round2(base), descontoReais, descontoPct, lucroReais, margemPct, nivel };
}

// Cálculo completo de Cotação de Decoração com Balões (Escopo B do Play OS):
// materiais + perda látex + gás hélio automático (litros -> m³ × custo_m3) + mão de obra (blocos) + entrega -> margem -> arredondamento -> desconto/manual -> semáforo.
export function calcularCotacaoDecoracao(itens = [], opts = {}, p = {}) {
  const perdaPct = Math.max(0, num(p.decor_perda_pct ?? p.perda_pct ?? 10)) / 100;
  const blocoMin = Math.max(1, num(p.decor_bloco_min ?? p.bloco_minutos ?? 15));
  const valorHora = Math.max(0, num(p.decor_valor_hora ?? p.valor_hora ?? 80));
  const margemAlvoPct = Math.max(0, num(p.decor_margem_pct ?? p.margem_pct ?? 50)) / 100;
  const arred = Math.max(1, num(p.decor_arredondar ?? p.arredondar_para ?? 5));
  const custoM3 = Math.max(0, num(p.custo_m3 ?? 165));

  let custoMateriais = 0;
  let custoPerda = 0;
  let gasM3Itens = 0;

  const linhas = (itens || []).map((i) => {
    const qtd = Math.max(0, num(i.quantidade));
    const unit = precoUnitario(i);
    const matBase = unit * qtd;
    const perdaVal = i.aplica_perda ? matBase * perdaPct : 0;
    const litrosUn = Math.max(0, num(i.gas_litros_un));
    const gasM3 = i.usa_gas && litrosUn > 0 ? (qtd * litrosUn) / 1000 : 0;
    const gasVal = gasM3 * custoM3;

    custoMateriais += matBase;
    custoPerda += perdaVal;
    gasM3Itens += gasM3;

    return {
      ...i,
      quantidade: qtd,
      preco_unit: unit,
      gas_m3: round2(gasM3),
      custo_gas_item: round2(gasVal),
      subtotal_custo: round2(matBase + perdaVal + gasVal),
    };
  });

  const gasExtra = Math.max(0, num(opts.gasExtraM3 ?? opts.gas_extra_m3 ?? 0));
  const gasM3Total = round2(gasM3Itens + gasExtra);
  const custoGas = round2(gasM3Total * custoM3);

  const minutos = Math.max(0, num(opts.minutos ?? opts.minutos_mao_obra ?? 0));
  const blocos = minutos > 0 ? Math.ceil(minutos / blocoMin) : 0;
  const custoMaoObra = round2(blocos * valorHora * (blocoMin / 60));
  const valorEntrega = round2(Math.max(0, num(opts.entrega ?? opts.valor_entrega ?? 0)));

  const custoBase = round2(custoMateriais + custoPerda + custoGas + custoMaoObra + valorEntrega);
  const bruto = custoBase * (1 + margemAlvoPct);
  const precoCalculado = bruto > 0 ? round2(Math.ceil(round2(bruto) / arred - 1e-9) * arred) : 0;

  const desconto = round2(Math.max(0, num(opts.desconto ?? 0)));
  const temManual = opts.valorManual != null && opts.valorManual !== '' && Number.isFinite(Number(opts.valorManual));
  const precoFinal = temManual
    ? round2(Math.max(0, num(opts.valorManual)))
    : round2(Math.max(0, precoCalculado - desconto));

  const semaforo = resumoMargem(custoBase, precoCalculado, precoFinal);
  return {
    linhas,
    custo_materiais: round2(custoMateriais),
    custo_perda: round2(custoPerda),
    gas_m3_total: gasM3Total,
    custo_gas: custoGas,
    blocos_mao_obra: blocos,
    custo_mao_obra: custoMaoObra,
    valor_entrega: valorEntrega,
    custo_base: custoBase,
    margem_alvo_pct: round2(margemAlvoPct * 100),
    preco_calculado: precoCalculado,
    desconto,
    preco_final: precoFinal,
    margem_pct: semaforo.margemPct,
    lucro_reais: semaforo.lucroReais,
    semaforo,
  };
}

export function num(v) {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : Number(v);
  return Number.isFinite(n) ? n : 0;
}
export function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }
function round4(n) { return Math.round((n + Number.EPSILON) * 10000) / 10000; }

// Endereço completo obrigatório no cadastro de cliente (decisão Jow 06/12/2026):
// rua, número, CEP, bairro, cidade, estado e país.
export function validarEnderecoCliente(b = {}) {
  const txt = (v) => String(v ?? '').trim();
  const rua = txt(b.rua);
  const numero = txt(b.numero);
  const complemento = txt(b.complemento) || null;
  const cepRaw = txt(b.cep);
  const bairro = txt(b.bairro);
  const cidade = txt(b.cidade);
  const estadoRaw = txt(b.estado ?? b.uf);
  const pais = txt(b.pais);

  const faltando = [];
  if (!rua) faltando.push('rua');
  if (!numero) faltando.push('número');
  if (!cepRaw) faltando.push('CEP');
  if (!bairro) faltando.push('bairro');
  if (!cidade) faltando.push('cidade');
  if (!estadoRaw) faltando.push('estado');
  if (!pais) faltando.push('país');
  if (faltando.length) {
    return {
      ok: false,
      erro: `Endereço obrigatório incompleto: informe ${faltando.join(', ')}.`,
      faltando,
    };
  }

  const ehBrasil = /^brasil$/i.test(semAcento(pais));
  let cep = cepRaw;
  let estado = estadoRaw;
  if (ehBrasil) {
    const dig = cepRaw.replace(/\D+/g, '');
    if (dig.length !== 8) {
      return { ok: false, erro: 'CEP inválido. Informe os 8 dígitos do CEP (ex.: 80230-010).', faltando: ['cep'] };
    }
    cep = `${dig.slice(0, 5)}-${dig.slice(5)}`;
    estado = estadoRaw.toUpperCase();
    if (!/^[A-Z]{2}$/.test(estado)) {
      return { ok: false, erro: 'Estado inválido. Informe a sigla com 2 letras (ex.: PR).', faltando: ['estado'] };
    }
  } else if (cepRaw.length < 3) {
    return { ok: false, erro: 'Informe um CEP / código postal válido.', faltando: ['cep'] };
  }

  const endereco = `${rua}, ${numero}${complemento ? ` - ${complemento}` : ''}`;
  return {
    ok: true,
    rua,
    numero,
    complemento,
    cep,
    bairro,
    cidade,
    estado,
    pais,
    endereco,
  };
}

export function formatarEnderecoCliente(c = {}) {
  if (!c) return '';
  const linha1 = c.rua && c.numero
    ? `${c.rua}, ${c.numero}${c.complemento ? ` - ${c.complemento}` : ''}`
    : (c.endereco || '');
  const cidUf = [c.cidade, c.estado].filter(Boolean).join('/');
  const partes = [
    linha1,
    c.bairro,
    cidUf,
    c.cep ? `CEP ${c.cep}` : '',
    c.pais,
  ].filter(Boolean);
  return partes.join(' · ');
}

// Composição de referência do catálogo ("01 Baldo 18\" Game 241485") → linhas para virar materiais.
export function lerComposicao(texto) {
  return String(texto || '').split(/\n+/).map((l) => l.trim()).filter(Boolean).map((linha) => {
    const m = linha.match(/^(\d{1,3})\s+(.*)$/);
    const qtd = m ? Math.max(1, parseInt(m[1], 10)) : 1;
    const resto = m ? m[2] : linha;
    const codigo = (resto.match(/(?:^|[\s_-])(\d{6})(?=$|[\s.,)])/) || [])[1] || null;
    const personaliza = /personali|customiz/i.test(resto);
    let busca = resto
      .replace(/\b(baldo|baldes|balao|bal[aã]o|bal[eé]es|baloes|balado|bal[oõ]es)\b/gi, 'balão')
      .replace(/(?:^|[\s_-])\d{6}(?=$|[\s.,)])/g, ' ')
      .replace(/\S*personali\S*|\S*customiz\S*/gi, ' ')
      .replace(/[_]+/g, ' ').replace(/\s+-\s*$/, '').replace(/[.\s]+$/, '').replace(/\s+/g, ' ').trim();
    const soPersonalizacao = personaliza && !busca.replace(/\b(topo|balão|c\/|com|e)\b/gi, '').trim();
    if (soPersonalizacao) busca = '';
    return { linha, qtd, codigo, busca, personaliza, so_personalizacao: soPersonalizacao };
  });
}
