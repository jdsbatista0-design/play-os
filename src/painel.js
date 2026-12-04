// "Hoje" (o que o operador tem que fazer agora) e Indicadores (o que a gestão acompanha).
import { params } from './util.js';
import { exigir, funcaoDe } from './acesso.js';
import { hojeBR, somarDias, diasEntre, dataDe, num, round2, round3, situacaoTeste, nivelGas, linkWhats, msgLembrete, msgCobranca } from './regras.js';
import { tipos } from './comum.js';
import * as Saidas from './saidas.js';

export async function hoje(env, u) {
  exigir(u, 'ver');
  const p = await params(env);
  const dia = hojeBR();
  const aviso = num(p.aviso_teste_dias) || 90;
  const [lt, abertas, frotaRes] = await Promise.all([
    tipos(env),
    Saidas.abertas(env),
    env.DB.prepare(`SELECT f.tipo, f.dono, f.onde, f.saida_id, f.gas_m3, f.validade_teste, t.m3 tipo_m3 FROM frota f JOIN cilindro_tipos t ON t.codigo = f.tipo WHERE f.onde != 'fora'`).all(),
  ]);
  const frota = frotaRes.results;
  const funcao = funcaoDe(u);

  // estoque por tamanho
  const porTipo = Object.fromEntries(lt.map((t) => [t.codigo, { tipo: t.codigo, nome: t.nome, m3: t.m3, cheios: 0, parciais: 0, vazios: 0, separados: 0, na_rua: 0, pedidos: 0, ativo: t.ativo }]));
  let gasM3 = 0;
  let conferir = 0;
  let testeVencido = 0;
  let testeAVencer = 0;
  let fornecedorVazios = 0;
  let noFornecedor = 0;
  for (const c of frota) {
    const x = porTipo[c.tipo];
    if (c.onde === 'conferir') conferir++;
    const st = situacaoTeste(c.validade_teste, dia, aviso);
    if (c.dono === 'play' && st === 'vencido') testeVencido++;
    if (c.dono === 'play' && st === 'a_vencer') testeAVencer++;
    if (c.onde === 'fornecedor') noFornecedor++;
    if (c.onde === 'play' && c.dono !== 'cliente') gasM3 += num(c.gas_m3);
    if (c.onde === 'play' && c.dono === 'fornecedor' && nivelGas(c.gas_m3, c.tipo_m3) === 'vazio') fornecedorVazios++;
    if (!x || c.dono !== 'play') continue;
    if (c.onde === 'cliente') x.na_rua++;
    else if (c.onde === 'play') {
      if (c.saida_id) x.separados++;
      else {
        const n = nivelGas(c.gas_m3, c.tipo_m3);
        if (n === 'cheio') x.cheios++; else if (n === 'parcial') x.parciais++; else x.vazios++;
      }
    }
  }

  const ate = somarDias(dia, 2);
  for (const s of abertas) {
    if (s.status !== 'pedido') continue;
    if ((s.data_prevista || dia) > ate) continue;
    for (const i of s.itens) if (i.situacao === 'pedido' && porTipo[i.tipo]) porTipo[i.tipo].pedidos++;
  }
  const encher = Object.values(porTipo)
    .map((x) => ({ ...x, faltam: Math.max(0, x.pedidos - x.cheios) }))
    .filter((x) => x.faltam > 0 || (x.cheios === 0 && x.vazios > 0 && x.ativo));

  const resumoSaida = (s) => ({
    id: s.id, numero: s.numero, cliente_nome: s.cliente_nome, cliente_telefone: s.cliente_telefone, modo: s.modo,
    data_prevista: s.data_prevista, hora_prevista: s.hora_prevista, endereco: s.endereco, aceite: !!s.aceite_em,
    itens: s.itens.map((i) => ({ tipo: i.tipo, codigo: i.codigo, situacao: i.situacao })),
    limite: s.conta.limite, dias_para_vencer: s.conta.diasParaVencer, saldo: s.conta.saldo, dias_atraso: s.conta.diasAtrasoMax,
    situacao: s.situacao, situacao_rotulo: s.situacao_rotulo,
  });
  const codigosNaRua = (s) => s.itens.filter((i) => i.situacao === 'na_rua').map((i) => i.codigo).join(', ');

  let separar = abertas.filter((s) => s.status === 'pedido');
  let sair = abertas.filter((s) => s.status === 'separada');
  let vencem = abertas.filter((s) => s.status === 'na_rua' && s.conta.naRua > 0 && s.conta.diasParaVencer >= 0 && s.conta.diasParaVencer <= 1);
  let atrasadas = abertas.filter((s) => s.status === 'na_rua' && s.conta.naRua > 0 && s.conta.diasParaVencer < 0);
  const cobrar = abertas.filter((s) => s.status === 'na_rua' && s.conta.naRua === 0 && s.conta.saldo > 0.009);
  if (funcao === 'entrega') {
    // quem entrega vê o que tem para levar e tudo o que pode precisar ser recolhido
    separar = [];
    sair = sair.filter((s) => s.modo === 'entrega');
  }
  separar.sort((a, b) => String(a.data_prevista).localeCompare(String(b.data_prevista)));
  sair.sort((a, b) => String(a.data_prevista).localeCompare(String(b.data_prevista)));
  atrasadas.sort((a, b) => b.conta.saldo - a.conta.saldo);

  const naRuaCil = abertas.reduce((s, x) => s + (x.status === 'na_rua' ? x.conta.naRua : 0), 0);
  const atrasadosCil = atrasadas.reduce((s, x) => s + x.conta.naRua, 0);
  const aReceber = round2(abertas.reduce((s, x) => s + Math.max(0, x.conta.saldo), 0));
  const prontos = Object.values(porTipo).reduce((s, x) => s + x.cheios, 0);
  const minimo = num(p.gas_minimo_m3);

  return {
    dia,
    cartoes: {
      prontos, na_rua: naRuaCil, atrasados: atrasadosCil, a_receber: aReceber, gas_m3: round3(gasM3),
      gas_baixo: minimo > 0 && gasM3 < minimo,
    },
    separar: separar.map(resumoSaida),
    sair: sair.map(resumoSaida),
    vencem: vencem.map((s) => ({ ...resumoSaida(s), whatsapp: linkWhats(s.cliente_telefone, msgLembrete({ cliente: s.cliente_nome, codigos: codigosNaRua(s), limite: s.conta.limite, hoje: dia })) })),
    atrasadas: atrasadas.map((s) => ({ ...resumoSaida(s), whatsapp: linkWhats(s.cliente_telefone, msgCobranca({ cliente: s.cliente_nome, codigos: codigosNaRua(s), limite: s.conta.limite, dias: s.conta.diasAtrasoMax, diaria: s.diaria, saldo: s.conta.saldo, pix: p.pix_chave })) })),
    cobrar: cobrar.map(resumoSaida),
    encher,
    estoque: Object.values(porTipo).filter((x) => x.ativo || x.cheios || x.vazios || x.na_rua),
    avisos: { conferir, teste_vencido: testeVencido, teste_a_vencer: testeAVencer, fornecedor_vazios: fornecedorVazios, no_fornecedor: noFornecedor },
  };
}

// ---------------------------------------------------------------- indicadores
const CATEGORIA = {
  recebimento: 'comprado',
  envase_fonte: 'envase', envase_alvo: 'envase',
  saida_cliente: 'entregue',
  retorno_cliente: 'voltou',
  remessa_fornecedor: 'residuo',
  abertura: 'abertura', retorno_anterior: 'abertura', anterior_cliente: 'abertura', cadastro: 'abertura', reativado: 'abertura',
  ajuste: 'ajuste', conferencia: 'ajuste',
  manutencao: 'manutencao', manutencao_fim: 'manutencao', baixa: 'manutencao',
};
const DELTA = `(CASE WHEN e.onde_depois = 'play' THEN COALESCE(e.m3_depois, 0) ELSE 0 END - CASE WHEN e.onde_antes = 'play' THEN COALESCE(e.m3_antes, 0) ELSE 0 END)`;

export async function indicadores(env, u, q) {
  exigir(u, 'indicadores');
  const dia = hojeBR();
  const de = dataDe(q.get('de')) || `${dia.slice(0, 8)}01`;
  const ate = dataDe(q.get('ate')) || dia;
  const ini = `${de} 00:00:00`;
  const fim = `${ate} 23:59:59`;
  const parado = `${somarDias(dia, -30)} 00:00:00`;
  const p = await params(env);
  const aviso = num(p.aviso_teste_dias) || 90;
  const db = env.DB;
  const [evPer, depoisFim, depoisIni, agora, rec, recCusto, env_, rem, ent, ret, lan, ren, frota, parados] = await db.batch([
    db.prepare(`SELECT e.tipo, f.dono, count(*) n, sum(${DELTA}) delta, sum(COALESCE(e.m3_depois,0) - COALESCE(e.m3_antes,0)) ganho
      FROM eventos e JOIN frota f ON f.id = e.cilindro_id WHERE e.em >= ? AND e.em <= ? GROUP BY e.tipo, f.dono`).bind(ini, fim),
    db.prepare(`SELECT COALESCE(sum(${DELTA}), 0) d FROM eventos e JOIN frota f ON f.id = e.cilindro_id WHERE e.em > ? AND f.dono != 'cliente'`).bind(fim),
    db.prepare(`SELECT COALESCE(sum(${DELTA}), 0) d FROM eventos e JOIN frota f ON f.id = e.cilindro_id WHERE e.em >= ? AND f.dono != 'cliente'`).bind(ini),
    db.prepare(`SELECT COALESCE(sum(gas_m3), 0) m3 FROM frota WHERE onde = 'play' AND dono != 'cliente'`),
    db.prepare(`SELECT count(*) n, COALESCE(sum(cilindros),0) cilindros, COALESCE(sum(m3),0) m3, sum(custo) custo, COALESCE(sum(CASE WHEN custo IS NOT NULL THEN m3 END),0) m3_com_custo FROM recebimentos WHERE data >= ? AND data <= ?`).bind(de, ate),
    db.prepare(`SELECT sum(custo) custo, sum(m3) m3 FROM recebimentos WHERE custo IS NOT NULL AND m3 > 0`),
    db.prepare(`SELECT count(*) n, COALESCE(sum(cilindros),0) cilindros, COALESCE(sum(m3_fontes),0) m3_fontes, COALESCE(sum(m3_cheios),0) m3_cheios FROM envases WHERE data >= ? AND data <= ?`).bind(de, ate),
    db.prepare(`SELECT count(*) n, COALESCE(sum(cilindros),0) cilindros, COALESCE(sum(m3_residuo),0) m3 FROM remessas WHERE data >= ? AND data <= ?`).bind(de, ate),
    db.prepare(`SELECT i.tipo, count(*) n, count(DISTINCT s.id) saidas FROM saida_itens i JOIN saidas s ON s.id = i.saida_id
      WHERE s.entregue_em >= ? AND s.entregue_em <= ? AND i.situacao IN ('na_rua','devolvido','perdido') AND i.m3_saida IS NOT NULL GROUP BY i.tipo`).bind(ini, fim),
    db.prepare(`SELECT count(*) n, avg(julianday(substr(i.devolvido_em,1,10)) - julianday(substr(s.entregue_em,1,10))) dias_medios,
      COALESCE(sum(i.m3_saida),0) m3_saida, COALESCE(sum(i.m3_volta),0) m3_volta
      FROM saida_itens i JOIN saidas s ON s.id = i.saida_id WHERE i.situacao = 'devolvido' AND i.devolvido_em >= ? AND i.devolvido_em <= ? AND i.m3_saida IS NOT NULL`).bind(ini, fim),
    db.prepare(`SELECT tipo, count(*) n, COALESCE(sum(valor),0) valor FROM lancamentos WHERE em >= ? AND em <= ? GROUP BY tipo`).bind(ini, fim),
    db.prepare(`SELECT count(*) n, COALESCE(sum(dias),0) dias, COALESCE(sum(valor),0) valor FROM renovacoes WHERE data >= ? AND data <= ?`).bind(de, ate),
    db.prepare(`SELECT f.onde, f.dono, f.saida_id, f.gas_m3, f.validade_teste, t.m3 tipo_m3 FROM frota f JOIN cilindro_tipos t ON t.codigo = f.tipo`),
    db.prepare(`SELECT count(*) n FROM frota f WHERE f.dono = 'play' AND f.onde = 'play' AND f.saida_id IS NULL AND NOT EXISTS (SELECT 1 FROM eventos e WHERE e.cilindro_id = f.id AND e.em >= ?)`).bind(parado),
  ]);

  // balanço do gás no período
  const cat = { comprado: 0, envase: 0, entregue: 0, voltou: 0, residuo: 0, abertura: 0, ajuste: 0, manutencao: 0 };
  let cascoM3 = 0;
  for (const r of evPer.results) {
    if (r.dono === 'cliente') { if (r.tipo === 'envase_alvo') cascoM3 += num(r.ganho); continue; }
    const k = CATEGORIA[r.tipo];
    if (k) cat[k] += num(r.delta);
  }
  for (const k of Object.keys(cat)) cat[k] = round3(cat[k]);
  const estoqueAgora = round3(num(agora.results[0].m3));
  const estoqueFim = round3(estoqueAgora - num(depoisFim.results[0].d));
  const estoqueIni = round3(estoqueAgora - num(depoisIni.results[0].d));

  const r0 = rec.results[0];
  const custoM3Periodo = r0.custo != null && num(r0.m3_com_custo) > 0 ? num(r0.custo) / num(r0.m3_com_custo) : null;
  const rc = recCusto.results[0];
  const custoM3Geral = rc.custo != null && num(rc.m3) > 0 ? num(rc.custo) / num(rc.m3) : null;
  const custoM3 = custoM3Periodo ?? custoM3Geral;

  const e0 = env_.results[0];
  const perdaEnvase = round3(num(e0.m3_fontes) - num(e0.m3_cheios));
  const entregue = round3(-cat.entregue + cascoM3);
  const voltou = round3(cat.voltou);
  const residuo = round3(num(rem.results[0].m3));
  const sumico = round3(Math.max(0, -cat.ajuste));
  const esvaziado = round3(Math.max(0, -cat.manutencao));
  const perdaTotal = round3(Math.max(0, perdaEnvase) + residuo + sumico + esvaziado);
  const consumido = round3(entregue - voltou);
  // só faz sentido quando saiu gás para cliente no período
  const aproveitamento = entregue > 0.05 && consumido + perdaTotal > 0 ? Math.round((Math.max(0, consumido) / (Math.max(0, consumido) + perdaTotal)) * 1000) / 10 : null;

  // frota agora
  const fr = { ativos: 0, prontos: 0, parciais: 0, vazios: 0, separados: 0, com_cliente: 0, no_fornecedor: 0, manutencao: 0, conferir: 0, fora: 0, fornecedor_conosco: 0, teste_vencido: 0, teste_a_vencer: 0, teste_sem_registro: 0 };
  for (const c of frota.results) {
    if (c.onde === 'fora') { if (c.dono === 'play') fr.fora++; continue; }
    if (c.dono === 'fornecedor') { if (c.onde === 'play') fr.fornecedor_conosco++; continue; }
    if (c.dono !== 'play') continue;
    fr.ativos++;
    const st = situacaoTeste(c.validade_teste, dia, aviso);
    if (st === 'vencido') fr.teste_vencido++; else if (st === 'a_vencer') fr.teste_a_vencer++; else if (st === 'sem_registro') fr.teste_sem_registro++;
    if (c.onde === 'conferir') fr.conferir++;
    else if (c.onde === 'cliente') fr.com_cliente++;
    else if (c.onde === 'fornecedor') fr.no_fornecedor++;
    else if (c.onde === 'manutencao') fr.manutencao++;
    else if (c.saida_id) fr.separados++;
    else { const n = nivelGas(c.gas_m3, c.tipo_m3); if (n === 'cheio') fr.prontos++; else if (n === 'parcial') fr.parciais++; else fr.vazios++; }
  }
  const base = fr.ativos - fr.conferir;
  fr.ocupacao_pct = base > 0 ? Math.round((fr.com_cliente / base) * 1000) / 10 : null;
  fr.parados_30d = num(parados.results[0].n);

  // prazos e dinheiro (agora)
  const abertas = await Saidas.abertas(env);
  let atrasadosCil = 0, atrasadasSaidas = 0, aReceber = 0, aReceberAtrasado = 0, naRua = 0;
  for (const s of abertas) {
    if (s.status !== 'na_rua') continue;
    naRua += s.conta.naRua;
    aReceber += Math.max(0, s.conta.saldo);
    if (s.conta.naRua > 0 && s.conta.diasParaVencer < 0) { atrasadosCil += s.conta.naRua; atrasadasSaidas++; aReceberAtrasado += Math.max(0, s.conta.saldo); }
  }
  const lanc = Object.fromEntries(lan.results.map((l) => [l.tipo, { n: l.n, valor: round2(l.valor) }]));
  const rt = ret.results[0];
  const r1 = ren.results[0];

  return {
    periodo: { de, ate },
    gas: {
      estoque_inicio: estoqueIni,
      estoque_fim: estoqueFim,
      estoque_agora: estoqueAgora,
      balanco: [
        { chave: 'comprado', rotulo: 'Comprado do fornecedor', m3: cat.comprado },
        { chave: 'entregue', rotulo: 'Saiu com clientes', m3: cat.entregue },
        { chave: 'voltou', rotulo: 'Voltou nos cilindros', m3: cat.voltou },
        { chave: 'envase', rotulo: 'Perda no envase', m3: cat.envase },
        { chave: 'residuo', rotulo: 'Resíduo devolvido ao fornecedor', m3: cat.residuo },
        { chave: 'ajuste', rotulo: 'Ajustes de leitura / vazamento', m3: cat.ajuste },
        { chave: 'manutencao', rotulo: 'Esvaziado (manutenção/baixa)', m3: cat.manutencao },
        { chave: 'abertura', rotulo: 'Entrada no inventário (conferência)', m3: cat.abertura },
      ],
      comprado_m3: round3(num(r0.m3)), comprado_cilindros: r0.cilindros, compras: r0.n,
      custo: r0.custo != null ? round2(r0.custo) : null,
      custo_m3: custoM3 != null ? round2(custoM3) : null,
      entregue_m3: entregue, casco_m3: round3(cascoM3),
      voltou_m3: voltou, voltou_pct: entregue > 0 ? Math.round((voltou / entregue) * 1000) / 10 : null,
      consumido_m3: consumido,
      perda_envase_m3: perdaEnvase, perda_envase_pct: num(e0.m3_fontes) > 0 ? Math.round((perdaEnvase / num(e0.m3_fontes)) * 1000) / 10 : null,
      residuo_m3: residuo, sumico_m3: sumico, esvaziado_m3: esvaziado,
      perda_total_m3: perdaTotal, perda_total_rs: custoM3 != null ? round2(perdaTotal * custoM3) : null,
      aproveitamento_pct: aproveitamento,
    },
    producao: {
      envases: e0.n, cilindros_enchidos: e0.cilindros,
      saidas: ent.results.reduce((s, x) => s + x.saidas, 0), cilindros_entregues: ent.results.reduce((s, x) => s + x.n, 0),
      por_tipo: ent.results,
      retornos: rt.n, dias_medios_com_cliente: rt.dias_medios != null ? Math.round(rt.dias_medios * 10) / 10 : null,
      remessas: rem.results[0].n, cilindros_remessa: rem.results[0].cilindros,
    },
    frota: fr,
    prazos: {
      na_rua: naRua, atrasados: atrasadosCil, saidas_atrasadas: atrasadasSaidas,
      a_receber: round2(aReceber), a_receber_atrasado: round2(aReceberAtrasado),
      renovacoes: r1.n, renovacoes_dias: r1.dias, renovacoes_valor: round2(r1.valor),
      recebido: lanc.pagamento?.valor || 0, descontos: lanc.desconto?.valor || 0, indenizacoes: lanc.indenizacao?.valor || 0,
    },
  };
}
