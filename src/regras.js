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

// Comodato: o cliente tem `dias_livres` dias corridos depois do dia da entrega,
// mais os dias de prorrogação. Prazo que cai no sábado ou domingo passa para segunda.
export function prazoComodato(c) {
  return ajustarFimDeSemana(somarDias(c.entregue_em, (c.dias_livres || 0) + (c.prorrogacao_dias || 0)));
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
  const fim = c.devolvido_em || hoje;
  const diasAtraso = Math.max(0, diasEntre(limite, fim));
  const valorDiarias = round2(diasAtraso * (c.diaria || 0));
  const lancado = round2(c.diarias_lancadas || 0);
  let situacao;
  if (c.devolvido_em) situacao = 'encerrado';
  else if (!c.termo_aceite_em) situacao = 'pendente_assinatura';
  else if (diasAtraso > 0) situacao = 'vencido';
  else situacao = 'ativo';
  return {
    limite,
    diasAtraso,
    diasParaVencer: c.devolvido_em ? null : diasEntre(hoje, limite),
    valorDiarias,
    aLancar: round2(Math.max(0, valorDiarias - lancado)),
    situacao,
    vencido: !c.devolvido_em && diasAtraso > 0,
  };
}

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

export function num(v) {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : Number(v);
  return Number.isFinite(n) ? n : 0;
}
export function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }
function round4(n) { return Math.round((n + Number.EPSILON) * 10000) / 10000; }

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
