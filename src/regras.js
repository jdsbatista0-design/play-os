// Regras puras (sem banco) do sistema de cilindros e gás da Play Balão.
// Tudo aqui é testado em teste/regras.test.mjs.

// ---------------------------------------------------------------- números
export function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const s = String(v ?? '').trim();
  if (!s) return 0;
  // aceita "1.234,56", "1234,56" e "1234.56"
  const limpo = /,\d{1,3}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  const x = Number(limpo);
  return Number.isFinite(x) ? x : 0;
}
export function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }
export function round3(n) { return Math.round((Number(n) + Number.EPSILON) * 1000) / 1000; }

// ---------------------------------------------------------------- datas (horário de Brasília, UTC−3)
export function agoraBR(ms = Date.now()) {
  return new Date(ms - 3 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
}
export function hojeBR(ms = Date.now()) {
  return agoraBR(ms).slice(0, 10);
}
export function dataDe(v) {
  const s = String(v || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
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
// 0 = domingo … 6 = sábado
export function diaDaSemana(data) {
  const [a, m, d] = data.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d)).getUTCDay();
}
// A Play não abre no fim de semana: prazo que cai no sábado ou domingo passa para segunda.
export function ajustarFimDeSemana(data, ligado = true) {
  if (!ligado) return data;
  const dw = diaDaSemana(data);
  if (dw === 6) return somarDias(data, 2);
  if (dw === 0) return somarDias(data, 1);
  return data;
}
const SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
export function dataCurta(data) {
  const d = dataDe(data);
  if (!d) return '';
  return `${d.slice(8, 10)}/${d.slice(5, 7)}`;
}
export function dataLonga(data) {
  const d = dataDe(data);
  if (!d) return '';
  return `${SEMANA[diaDaSemana(d)]}, ${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
}

// ---------------------------------------------------------------- gás: manômetro → m³
// O hélio comprime menos que um gás ideal: Z ≈ 1 + 0,000484 · P(bar abs) a 20 °C.
// m³ úteis = m³ do cilindro cheio × (f(P) − f(0)) ÷ (f(P cheio) − f(0)), com f(P) = P_abs ÷ Z.
// Assim, meio manômetro NÃO é meio cilindro (a 100 de 200 bar sobram ~52%, não 50%).
const K_HELIO = 0.000484;
const ATM = 1.01325;
function f(pg) {
  const pa = Math.max(0, pg) + ATM;
  return pa / (1 + K_HELIO * pa);
}
export function m3DaPressao(pressao, m3Cheio, pressaoCheio) {
  const p = num(pressao), cap = num(m3Cheio), pc = num(pressaoCheio);
  if (cap <= 0 || pc <= 0 || p <= 0) return 0;
  return round3(cap * (f(p) - f(0)) / (f(pc) - f(0)));
}
export function pressaoValida(pressao, pressaoCheio) {
  const p = num(pressao);
  const max = Math.round(num(pressaoCheio) * 1.2);
  if (String(pressao ?? '').trim() === '' || !Number.isFinite(Number(String(pressao).replace(',', '.')))) return 'Informe a pressão do manômetro (bar).';
  if (p < 0) return 'Pressão não pode ser negativa.';
  if (p > max) return `Pressão de ${p} bar está acima do normal para este tamanho (máx. ${max} bar). Confira o manômetro.`;
  return null;
}
export const LIMITE_CHEIO = 0.95;
export const LIMITE_VAZIO = 0.03;
export function nivelGas(m3, m3Cheio) {
  const cap = num(m3Cheio);
  if (cap <= 0) return 'vazio';
  const r = num(m3) / cap;
  if (r >= LIMITE_CHEIO) return 'cheio';
  if (r <= LIMITE_VAZIO) return 'vazio';
  return 'parcial';
}
export function pctGas(m3, m3Cheio) {
  const cap = num(m3Cheio);
  if (cap <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((num(m3) / cap) * 100)));
}

// ---------------------------------------------------------------- teste hidrostático
export function situacaoTeste(validade, hoje = hojeBR(), avisoDias = 90) {
  const v = dataDe(validade);
  if (!v) return 'sem_registro';
  const faltam = diasEntre(hoje, v);
  if (faltam < 0) return 'vencido';
  if (faltam <= avisoDias) return 'a_vencer';
  return 'ok';
}

// ---------------------------------------------------------------- prazo e diárias da saída
// Limite base: data da entrega + dias livres (ajustado para segunda se cair no fim de semana).
// Se o termo aceito mostrava uma data maior (entrega prevista mais tarde que a real), vale a do termo.
export function limiteBase(saida) {
  const e = dataDe(saida.entregue_em);
  if (!e) return null;
  const calc = ajustarFimDeSemana(somarDias(e, Number(saida.dias_livres) || 0), saida.fim_de_semana !== 0 && saida.fim_de_semana !== false);
  const termo = dataDe(saida.limite_termo);
  return termo && termo > calc ? termo : calc;
}

// Limite que vai escrito no termo antes da entrega (a partir da data prevista).
export function limitePrevisto(dataPrevista, diasLivres, fimDeSemana = true) {
  const d = dataDe(dataPrevista);
  if (!d) return null;
  return ajustarFimDeSemana(somarDias(d, Number(diasLivres) || 0), fimDeSemana);
}

// Novo limite de uma renovação: conta a partir do limite atual ou de hoje (o que for depois).
// Se a saída já estava atrasada, o atraso até hoje continua devido — renovar não apaga diária vencida.
export function novoLimite(limiteAtual, hoje, dias, fimDeSemana = true) {
  const desde = limiteAtual && limiteAtual > hoje ? limiteAtual : hoje;
  return ajustarFimDeSemana(somarDias(desde, Number(dias) || 0), fimDeSemana);
}

// Dias de atraso de UM cilindro, considerando as renovações feitas até ele voltar.
export function atrasoItem(base, renovacoes, fim) {
  let limite = base;
  let dias = 0;
  if (!base || !fim) return { limite: base, dias: 0 };
  const lista = [...(renovacoes || [])].sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : (a.id || 0) - (b.id || 0)));
  for (const r of lista) {
    if (r.data > fim) break;
    if (r.data > limite) dias += diasEntre(limite, r.data);
    limite = r.novo_limite;
  }
  if (fim > limite) dias += diasEntre(limite, fim);
  return { limite, dias };
}

// Conta completa da saída: prazo, diárias por cilindro, lançamentos e saldo.
// itens: [{ id, situacao, devolvido_em, perdido_em }]
// renovacoes: [{ id, data, novo_limite, valor }]
// lancamentos: [{ tipo: pagamento|desconto|indenizacao|renovacao, valor }]
export function contaSaida(saida, itens, renovacoes, lancamentos, hoje = hojeBR()) {
  const base = limiteBase(saida);
  const ativos = (itens || []).filter((i) => ['na_rua', 'devolvido', 'perdido'].includes(i.situacao));
  const fimDeSemana = saida.fim_de_semana !== 0 && saida.fim_de_semana !== false;
  let limite = base;
  if (base) {
    for (const r of [...(renovacoes || [])].sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : (a.id || 0) - (b.id || 0)))) limite = r.novo_limite;
  }
  const diaria = num(saida.diaria);
  const porItem = {};
  let diarias = 0;
  let diasAtrasoMax = 0;
  let naRua = 0;
  for (const it of ativos) {
    if (it.situacao === 'na_rua') naRua++;
    const fim = it.situacao === 'devolvido' ? dataDe(it.devolvido_em) : it.situacao === 'perdido' ? dataDe(it.perdido_em) : hoje;
    const a = base ? atrasoItem(base, renovacoes, fim) : { limite: null, dias: 0 };
    const valor = round2(a.dias * diaria);
    porItem[it.id] = { dias: a.dias, valor, ate: fim };
    diarias += valor;
    if (it.situacao === 'na_rua') diasAtrasoMax = Math.max(diasAtrasoMax, a.dias);
  }
  const soma = (t) => round2((lancamentos || []).filter((l) => l.tipo === t).reduce((s, l) => s + num(l.valor), 0));
  const indenizacoes = soma('indenizacao');
  const renovacoesCobradas = soma('renovacao');
  const pagos = soma('pagamento');
  const descontos = soma('desconto');
  diarias = round2(diarias);
  const devido = round2(diarias + indenizacoes + renovacoesCobradas);
  const saldo = round2(devido - pagos - descontos);
  const diasParaVencer = limite && naRua > 0 ? diasEntre(hoje, limite) : null;
  let situacao;
  if (saida.status === 'cancelada') situacao = 'cancelada';
  else if (saida.status === 'encerrada') situacao = 'encerrada';
  else if (saida.status === 'pedido') situacao = 'separar';
  else if (saida.status === 'separada') situacao = saida.aceite_em ? 'pronta' : 'sem_termo';
  else if (naRua > 0) situacao = diasParaVencer < 0 ? 'atrasada' : diasParaVencer === 0 ? 'vence_hoje' : diasParaVencer === 1 ? 'vence_amanha' : 'no_prazo';
  else situacao = saldo > 0.009 ? 'cobrar' : 'encerrar';
  return {
    limite, base, diasParaVencer, naRua, diasAtrasoMax, porItem,
    diarias, indenizacoes, renovacoesCobradas, devido, pagos, descontos, saldo,
    situacao, fimDeSemana,
  };
}

export const ROTULO_SITUACAO = {
  separar: 'Separar',
  sem_termo: 'Falta o termo',
  pronta: 'Pronta para sair',
  no_prazo: 'No prazo',
  vence_amanha: 'Vence amanhã',
  vence_hoje: 'Vence hoje',
  atrasada: 'Atrasada',
  cobrar: 'Voltou, falta pagar',
  encerrar: 'Pronta para encerrar',
  encerrada: 'Encerrada',
  cancelada: 'Cancelada',
};

// ---------------------------------------------------------------- textos
export function brl(v) {
  return num(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
export function m3txt(v) {
  return `${round2(num(v)).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} m³`;
}
export function telefoneWhats(tel) {
  let d = String(tel || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('55') && d.length >= 12) return d;
  if (d.startsWith('0')) d = d.replace(/^0+/, '');
  if (d.length === 10 || d.length === 11) return `55${d}`;
  return null;
}
export function linkWhats(tel, texto) {
  const n = telefoneWhats(tel);
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(texto)}` : `https://wa.me/?text=${encodeURIComponent(texto)}`;
}
function primeiroNome(nome) {
  const s = String(nome || '').trim().split(/\s+/)[0] || '';
  return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : '';
}

export function msgTermo({ cliente, link, diasLivres }) {
  return `Olá, ${primeiroNome(cliente)}! Aqui é da Play Balão.\n\nPara liberar o(s) cilindro(s) de hélio, leia e aceite o termo de responsabilidade neste link:\n${link}\n\nO prazo de devolução é de ${diasLivres} dias depois da entrega.`;
}
export function msgLembrete({ cliente, codigos, limite, hoje }) {
  const quando = limite === hoje ? 'vence hoje' : `vence ${dataLonga(limite)}`;
  return `Olá, ${primeiroNome(cliente)}! Aqui é da Play Balão.\n\nO prazo do(s) cilindro(s) ${codigos} ${quando}. Podemos combinar a devolução?\n\nSe precisar de mais dias, fale com a gente antes do vencimento.`;
}
export function msgCobranca({ cliente, codigos, limite, dias, diaria, saldo, pix }) {
  const linhas = [
    `Olá, ${primeiroNome(cliente)}! Aqui é da Play Balão.`,
    '',
    `O prazo do(s) cilindro(s) ${codigos} venceu em ${dataCurta(limite)}.`,
    `Pelo termo de responsabilidade, a diária é de ${brl(diaria)} por cilindro: até hoje são ${dias} dia(s), total de ${brl(saldo)}.`,
  ];
  if (pix) linhas.push('', `Pix: ${pix}`);
  linhas.push('', 'Vamos combinar a devolução hoje?');
  return linhas.join('\n');
}

// Termo: troca {campos} pelo valor. Campo desconhecido fica como está.
export function textoTermo(modelo, dados) {
  return String(modelo || '').replace(/\{([a-z_]+)\}/g, (m, k) => (dados[k] != null && dados[k] !== '' ? String(dados[k]) : m));
}

// Resumo "2 T e 1 G" a partir de uma lista de tamanhos.
export function resumoTamanhos(tipos, nomes = {}) {
  const cont = new Map();
  for (const t of tipos) cont.set(t, (cont.get(t) || 0) + 1);
  const partes = [...cont.entries()].map(([t, n]) => `${n} ${nomes[t] || t}`);
  if (partes.length <= 1) return partes.join('');
  return `${partes.slice(0, -1).join(', ')} e ${partes[partes.length - 1]}`;
}

// ---------------------------------------------------------------- documento (CPF/CNPJ)
export function docLimpo(v) { return String(v || '').replace(/\D/g, ''); }
export function docValido(v) {
  const d = docLimpo(v);
  if (d.length === 11) {
    if (/^(\d)\1+$/.test(d)) return false;
    const calc = (n) => { let s = 0; for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
    return calc(9) === Number(d[9]) && calc(10) === Number(d[10]);
  }
  if (d.length === 14) {
    if (/^(\d)\1+$/.test(d)) return false;
    const calc = (n) => { const pesos = n === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]; let s = 0; for (let i = 0; i < n; i++) s += Number(d[i]) * pesos[i]; const r = s % 11; return r < 2 ? 0 : 11 - r; };
    return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
  }
  return false;
}
export function docFormatado(v) {
  const d = docLimpo(v);
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  return String(v || '');
}
