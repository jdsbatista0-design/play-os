// Central de Contratos do Play Balão OS:
// Unifica Comodato de Cilindros de Gás Hélio + Locação de Pegue e Monte, Arcos, Birutas, Torres e Estruturas.
// Ciclo completo: criar (manual, por orçamento ou por saída de cilindro) → enviar (WhatsApp/Webhook automático)
// → assinatura eletrônica com desenho (/contrato/:token) → renovar (com aditivo e histórico) → devolver & arquivar.

import { Erro, params } from './util.js';
import { tokenAleatorio, registrar, pode } from './acesso.js';
import { hojeBR, somarDias, diasEntre, num, round2, prazoComodato, ajustarFimDeSemana, formatarEnderecoCliente } from './regras.js';

export const TIPOS_CONTRATO = {
  cilindro: 'Comodato de Cilindro + Regulador',
  contrato_mae: 'Contrato-Mãe de Comodato Recorrente',
  locacao_cilindro: 'Locação de Cilindro de Gás',
  custodia: 'Termo de Custódia de Cilindro',
  pegue_monte: 'Locação Pegue e Monte',
  cubo_acrilico: 'Locação Kit Cubos de Acrílico',
  tubo_biruta: 'Termo Tubo Biruta',
  caixa_revelacao: 'Termo Caixa de Revelação',
  equipamento: 'Locação Compressor / Máquina de Fumaça',
  estrutura: 'Locação de Estrutura',
  decoracao: 'Contrato de Decoração',
};

export const PRESETS_CONTRATO = {
  cilindro: {
    titulo: 'Comodato de Cilindro + Regulador',
    dias: 5,
    diaria_atraso: 30,
    valor_locacao: 0,
    valor_caucao: 0,
    valor_reposicao: 3000,
    itens: [
      { codigo: 'CIL', nome: 'Cilindro de Gás (informar capacidade m³ e nº de série)', qtd: 1, valor_locacao: 0, valor_reposicao: 2500, obs: 'Perfeito estado de funcionamento' },
      { codigo: 'REG', nome: 'Regulador de Pressão', qtd: 1, valor_locacao: 0, valor_reposicao: 500, obs: 'Perfeito estado de funcionamento' },
    ],
  },
  contrato_mae: {
    titulo: 'Contrato-Mãe de Comodato Recorrente',
    dias: 365,
    diaria_atraso: 30,
    valor_locacao: 0,
    valor_caucao: 0,
    valor_reposicao: 3000,
    itens: [
      { codigo: 'MAE', nome: 'Cobertura recorrente para retiradas de cilindros e reguladores Play Balão', qtd: 1, valor_locacao: 0, valor_reposicao: 3000, obs: 'Válido para todas as entregas vinculadas a este cliente' },
    ],
  },
  locacao_cilindro: {
    titulo: 'Locação de Cilindro de Gás',
    dias: 30,
    diaria_atraso: 30,
    valor_locacao: 0,
    valor_caucao: 0,
    valor_reposicao: 3000,
    itens: [
      { codigo: 'CIL', nome: 'Cilindro de Gás em Locação (informar capacidade m³ e nº de série)', qtd: 1, valor_locacao: 0, valor_reposicao: 2500, obs: 'Perfeito estado de funcionamento' },
    ],
  },
  custodia: {
    titulo: 'Termo de Custódia de Cilindro',
    dias: 15,
    diaria_atraso: 30,
    valor_locacao: 0,
    valor_caucao: 0,
    valor_reposicao: 3000,
    itens: [
      { codigo: 'CIL', nome: 'Cilindro sob custódia', qtd: 1, valor_locacao: 0, valor_reposicao: 2500, obs: '' },
    ],
  },
  pegue_monte: {
    titulo: 'Locação de Materiais para Festas — Pegue e Monte',
    dias: 3,
    diaria_atraso: 100,
    valor_locacao: 530,
    valor_caucao: 0,
    valor_reposicao: 0,
    itens: [
      { codigo: '', nome: 'Mesa Pocket Table (tampo, laterais, painel e parafusos)', qtd: 1, valor_locacao: 0, valor_reposicao: 0, obs: '' },
      { codigo: '', nome: 'Arco Romano / Estrutura de Painel + Tecido', qtd: 1, valor_locacao: 0, valor_reposicao: 0, obs: '' },
      { codigo: '', nome: 'Conjunto de Bandejas e Pedestais', qtd: 1, valor_locacao: 0, valor_reposicao: 0, obs: '' },
    ],
  },
  cubo_acrilico: {
    titulo: 'Locação do Kit Cubos de Acrílico (40cm / 60cm / 80cm)',
    dias: 2,
    diaria_atraso: 125,
    valor_locacao: 135,
    valor_caucao: 50,
    valor_reposicao: 1650,
    itens: [
      { codigo: '234037', nome: 'Kit 03 Cubos de Acrílico Transparente (P 40cm, M 60cm, G 80cm)', qtd: 1, valor_locacao: 135, valor_reposicao: 1650, obs: 'Uso exclusivo decorativo' },
    ],
  },
  tubo_biruta: {
    titulo: 'Locação de Tubo Biruta (Motor Elétrico + Capa de Náilon)',
    dias: 1,
    diaria_atraso: 100,
    valor_locacao: 0,
    valor_caucao: 0,
    valor_reposicao: 3180,
    itens: [
      { codigo: 'BIRUTA', nome: 'Tubo Biruta completo (motor elétrico + capa de náilon)', qtd: 1, valor_locacao: 0, valor_reposicao: 3180, obs: 'Voltagem: 110V / 220V · Instalação: Cliente / Motorista' },
    ],
  },
  caixa_revelacao: {
    titulo: 'Locação de Caixa de Revelação Decorada',
    dias: 2,
    diaria_atraso: 50,
    valor_locacao: 65.60,
    valor_caucao: 50,
    valor_reposicao: 50,
    itens: [
      { codigo: 'CXREV', nome: 'Caixa de Revelação revestida em TNT e decorada', qtd: 1, valor_locacao: 65.60, valor_reposicao: 50, obs: 'Caução de R$ 50,00 devolvido se retornar em perfeito estado' },
    ],
  },
  equipamento: {
    titulo: 'Locação de Compressor de Ar (3/4 saídas) / Máquina de Fumaça',
    dias: 3,
    diaria_atraso: 50,
    valor_locacao: 0,
    valor_caucao: 0,
    valor_reposicao: 1500,
    itens: [
      { codigo: 'INFL', nome: 'Compressor de Ar Comprimido 3 ou 4 saídas (ou Máquina de Fumaça 110V)', qtd: 1, valor_locacao: 0, valor_reposicao: 1500, obs: 'Verificar voltagem 110V antes de ligar' },
    ],
  },
  estrutura: {
    titulo: 'Locação de Estruturas (Arco / Torre de Balão / Painel)',
    dias: 3,
    diaria_atraso: 100,
    valor_locacao: 0,
    valor_caucao: 0,
    valor_reposicao: 0,
    itens: [
      { codigo: '', nome: 'Estrutura de Arco / Portal / Torre de Balão com Base', qtd: 1, valor_locacao: 0, valor_reposicao: 0, obs: '' },
    ],
  },
  decoracao: {
    titulo: 'Contrato de Decoração e Locação de Peças',
    dias: 3,
    diaria_atraso: 100,
    valor_locacao: 0,
    valor_caucao: 0,
    valor_reposicao: 0,
    itens: [],
  },
};

const dataBR = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '—');
const reais = (v) => 'R$ ' + num(v).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const soDigitos = (s) => String(s || '').replace(/\D+/g, '');

function telWhatsapp(tel) {
  const d = soDigitos(tel);
  if (!d) return '';
  return d.length <= 11 ? `55${d}` : d;
}

function parseItens(raw) {
  if (Array.isArray(raw)) return raw;
  try { const j = JSON.parse(raw || '[]'); return Array.isArray(j) ? j : []; } catch { return []; }
}

function normalizarItens(lista) {
  return parseItens(lista)
    .map((i) => ({
      codigo: String(i?.codigo || '').trim(),
      nome: String(i?.nome || '').trim(),
      qtd: Math.max(1, num(i?.qtd ?? i?.quantidade ?? 1) || 1),
      valor_locacao: round2(num(i?.valor_locacao ?? i?.valor ?? 0)),
      valor_reposicao: round2(num(i?.valor_reposicao ?? 0)),
      estado_saida: String(i?.estado_saida || 'Perfeito').trim(),
      estado_retorno: String(i?.estado_retorno || '').trim(),
      obs: String(i?.obs || '').trim(),
    }))
    .filter((i) => i.nome);
}

function formatarListaItens(itens) {
  if (!itens.length) return 'Conforme descritivo acordado entre as partes.';
  return itens.map((i) => {
    const cod = i.codigo ? `[${i.codigo}] ` : '';
    const parts = [`- ${String(i.qtd).padStart(2, '0')}x ${cod}${i.nome}`];
    if (i.valor_reposicao > 0) parts.push(`(valor atual/reposição: ${reais(i.valor_reposicao)})`);
    if (i.obs) parts.push(`— ${i.obs}`);
    return parts.join(' ');
  }).join('\n');
}

export function montarTextoContrato(modelo, dados) {
  const itensTexto = formatarListaItens(dados.itens || []);
  const dias = Math.max(1, diasEntre(dados.data_retirada || hojeBR(), dados.data_devolucao || hojeBR()));
  const mapa = {
    codigo: dados.codigo || '',
    cliente: dados.cliente_nome || '',
    documento: dados.cliente_doc || 'Não informado',
    telefone: dados.cliente_telefone || 'Não informado',
    pedido: dados.pedido_olist || '—',
    titulo: dados.titulo || '',
    tipo: dados.cilindro_tipo_nome || TIPOS_CONTRATO[dados.tipo] || dados.tipo || '',
    cilindro: dados.cilindro_codigo || '',
    itens: itensTexto,
    endereco: dados.endereco_evento || 'Retirada/devolução na loja Play Balão (Curitiba/PR)',
    entregue_em: dataBR(dados.data_retirada),
    data_retirada: dataBR(dados.data_retirada),
    limite: dataBR(dados.data_devolucao),
    data_devolucao: dataBR(dados.data_devolucao),
    dias_livres: String(dias),
    diaria: num(dados.diaria_atraso).toFixed(2).replace('.', ','),
    valor_locacao: reais(dados.valor_locacao),
    valor_caucao: reais(dados.valor_caucao),
    valor_reposicao: reais(dados.valor_reposicao || 0),
  };
  return String(modelo || '').replace(/\{(\w+)\}/g, (_, k) => (k in mapa ? mapa[k] : `{${k}}`));
}

function enriquecer(c, hoje = hojeBR()) {
  const itens = parseItens(c.itens_json);
  const encerrado = c.status === 'arquivado' || c.status === 'cancelado';
  const fim = c.devolvido_em || hoje;
  const diasAtraso = encerrado ? Math.max(0, diasEntre(c.data_devolucao, fim)) : Math.max(0, diasEntre(c.data_devolucao, hoje));
  const diasParaVencer = encerrado ? null : diasEntre(hoje, c.data_devolucao);
  const vencido = !encerrado && diasAtraso > 0;
  const vencendo = !encerrado && !vencido && diasParaVencer != null && diasParaVencer <= 2;
  const multaEstimada = round2(diasAtraso * num(c.diaria_atraso));
  let situacao = c.status;
  if (c.status === 'arquivado') situacao = 'arquivado';
  else if (c.status === 'cancelado') situacao = 'cancelado';
  else if (vencido) situacao = 'atrasado';
  else if (!c.assinado_em) situacao = 'aguardando_assinatura';
  else situacao = 'ativo';

  return {
    ...c,
    tipo_nome: TIPOS_CONTRATO[c.tipo] || c.tipo,
    itens,
    situacao,
    dias_atraso: diasAtraso,
    dias_para_vencer: diasParaVencer,
    vencido,
    vencendo,
    multa_estimada: multaEstimada,
    link_publico: `/contrato/${c.token}`,
    whatsapp_destino: telWhatsapp(c.cliente_telefone),
  };
}

async function proximoCodigo(env) {
  const ano = hojeBR().slice(0, 4);
  const pref = `CTR-${ano}-`;
  const ult = await env.DB.prepare(`SELECT codigo FROM contratos WHERE codigo LIKE ? ORDER BY length(codigo) DESC, codigo DESC LIMIT 1`)
    .bind(`${pref}%`).first('codigo');
  const seq = ult ? (parseInt(ult.split('-').pop(), 10) || 0) + 1 : 1;
  return `${pref}${String(seq).padStart(4, '0')}`;
}

async function registrarEvento(env, contratoId, acao, detalhe, usuarioId = null) {
  await env.DB.prepare(`INSERT INTO contrato_eventos (contrato_id, acao, detalhe, usuario_id) VALUES (?,?,?,?)`)
    .bind(contratoId, acao, detalhe || null, usuarioId).run();
}

export async function listar(env, u, q) {
  const where = [];
  const bind = [];
  const tipo = q.get('tipo');
  const situacao = q.get('situacao');
  const busca = (q.get('q') || '').trim();
  if (tipo && tipo !== 'todos') { where.push('ct.tipo = ?'); bind.push(tipo); }
  if (situacao === 'arquivado') where.push(`ct.status IN ('arquivado','cancelado')`);
  else if (situacao && situacao !== 'todos' && situacao !== 'atrasado' && situacao !== 'vencendo') {
    if (situacao === 'aguardando_assinatura') where.push(`ct.status NOT IN ('arquivado','cancelado') AND ct.assinado_em IS NULL`);
    else if (situacao === 'ativo') where.push(`ct.status NOT IN ('arquivado','cancelado') AND ct.assinado_em IS NOT NULL`);
  }
  if (busca) {
    where.push(`(ct.codigo LIKE ? OR ct.cliente_nome LIKE ? OR ct.cliente_doc LIKE ? OR ct.titulo LIKE ? OR ct.pedido_olist LIKE ? OR ci.codigo LIKE ?)`);
    const t = `%${busca}%`;
    bind.push(t, t, t, t, t, t);
  }
  const [rowsRes, cilsLinkRes] = await Promise.all([
    env.DB.prepare(`
      SELECT ct.*, ci.codigo cilindro_codigo, ci.tipo cilindro_tipo, us.nome criado_por_nome
      FROM contratos ct
      LEFT JOIN cilindros ci ON ci.id = ct.cilindro_id
      LEFT JOIN usuarios us ON us.id = ct.criado_por
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY
        CASE WHEN ct.status IN ('arquivado','cancelado') THEN 1 ELSE 0 END,
        ct.data_devolucao ASC, ct.id DESC
      LIMIT 250
    `).bind(...bind).all(),
    env.DB.prepare(`
      SELECT cc.contrato_id, c.codigo, c.tipo
      FROM contrato_cilindros cc JOIN cilindros c ON c.id = cc.cilindro_id
      WHERE cc.papel = 'ativo'
    `).all(),
  ]);
  const rows = rowsRes.results;
  const cilsPorCtr = new Map();
  for (const x of cilsLinkRes.results) {
    const arr = cilsPorCtr.get(x.contrato_id) || [];
    arr.push({ codigo: x.codigo, tipo: x.tipo });
    cilsPorCtr.set(x.contrato_id, arr);
  }

  const hoje = hojeBR();
  const enr = rows.map((r) => {
    const x = enriquecer(r, hoje);
    const linked = cilsPorCtr.get(r.id) || [];
    x.cilindros_ativos = linked.length ? linked : (r.cilindro_codigo ? [{ codigo: r.cilindro_codigo, tipo: r.cilindro_tipo }] : []);
    return x;
  });
  let lista = enr;
  if (situacao === 'atrasado') lista = lista.filter((x) => x.vencido);
  else if (situacao === 'vencendo') lista = lista.filter((x) => x.vencendo || x.vencido);

  const contadores = {
    aguardando_assinatura: 0,
    ativos: 0,
    atrasados: 0,
    vencendo: 0,
    arquivados: 0,
    total_abertos: 0,
  };
  for (const x of enr) {
    if (x.status === 'arquivado' || x.status === 'cancelado') contadores.arquivados++;
    else {
      contadores.total_abertos++;
      if (x.vencido) contadores.atrasados++;
      else if (x.vencendo) contadores.vencendo++;
      if (!x.assinado_em) contadores.aguardando_assinatura++;
      else if (!x.vencido) contadores.ativos++;
    }
  }
  return { contratos: lista, contadores };
}

export async function detalhe(env, u, id) {
  const [cRes, evRes, cilRes] = await env.DB.batch([
    env.DB.prepare(`
      SELECT ct.*, ci.codigo cilindro_codigo, ci.tipo cilindro_tipo, us.nome criado_por_nome
      FROM contratos ct
      LEFT JOIN cilindros ci ON ci.id = ct.cilindro_id
      LEFT JOIN usuarios us ON us.id = ct.criado_por
      WHERE ct.id = ?
    `).bind(id),
    env.DB.prepare(`
      SELECT e.*, us.nome usuario_nome
      FROM contrato_eventos e
      LEFT JOIN usuarios us ON us.id = e.usuario_id
      WHERE e.contrato_id = ?
      ORDER BY e.id DESC LIMIT 60
    `).bind(id),
    env.DB.prepare(`
      SELECT cc.*, c.codigo, c.numero_gravado, c.tipo, t.nome tipo_nome, t.m3, c.localizacao, c.condicao_op,
        cs.codigo substituido_por_codigo
      FROM contrato_cilindros cc
      JOIN cilindros c ON c.id = cc.cilindro_id
      JOIN cilindro_tipos t ON t.codigo = c.tipo
      LEFT JOIN cilindros cs ON cs.id = cc.substituido_por
      WHERE cc.contrato_id = ?
      ORDER BY cc.id ASC
    `).bind(id),
  ]);
  const c = cRes.results[0];
  if (!c) throw new Erro(404, 'Contrato não encontrado.');
  return { contrato: enriquecer(c), eventos: evRes.results, cilindros: cilRes.results };
}

const TEXTO_FALLBACK_COMODATO = `TERMO DE COMODATO E RESPONSABILIDADE DE CILINDRO

Comodante: Fly Balão Gás Hélio Ltda. (Play Balão) — Curitiba/PR.
Comodatário(a): {cliente} · CPF/CNPJ: {documento}
Contrato nº {codigo} · Retirada/Entrega: {data_retirada} · Prazo de devolução: {data_devolucao}.

Equipamento(s):
{itens}

1. O(s) cilindro(s) são cedidos em regime de comodato gratuito durante o prazo acordado, devendo ser devolvidos em perfeito estado até {data_devolucao}.
2. Após o prazo estipulado, incidirá diária de atraso de {diaria_atraso}/dia por cilindro até a efetiva devolução.
3. Em caso de extravio ou dano irreparável, o comodatário arcará com o valor de reposição do equipamento.
4. O comodatário declara ter recebido a entrega técnica e as orientações de uso seguro do equipamento.`;

function modeloPorTipo(p, tipo) {
  if (tipo === 'cilindro' || tipo === 'contrato_mae') return p.termo_texto || TEXTO_FALLBACK_COMODATO;
  if (tipo === 'pegue_monte') return p.modelo_contrato_pegue_monte || p.termo_texto || TEXTO_FALLBACK_COMODATO;
  if (tipo === 'cubo_acrilico') return p.modelo_contrato_cubo_acrilico || p.modelo_contrato_estrutura || p.termo_texto || TEXTO_FALLBACK_COMODATO;
  if (tipo === 'tubo_biruta') return p.modelo_contrato_tubo_biruta || p.modelo_contrato_estrutura || p.termo_texto || TEXTO_FALLBACK_COMODATO;
  if (tipo === 'caixa_revelacao') return p.modelo_contrato_caixa_revelacao || p.modelo_contrato_estrutura || p.termo_texto || TEXTO_FALLBACK_COMODATO;
  if (tipo === 'equipamento') return p.modelo_contrato_equipamento || p.modelo_contrato_estrutura || p.termo_texto || TEXTO_FALLBACK_COMODATO;
  if (tipo === 'estrutura') return p.modelo_contrato_estrutura || p.termo_texto || TEXTO_FALLBACK_COMODATO;
  return p.termo_texto || TEXTO_FALLBACK_COMODATO;
}

export async function criar(env, u, b, origin = '') {
  const p = await params(env);
  const tiposCil = ['cilindro', 'contrato_mae', 'locacao_cilindro', 'custodia'];
  const tipo = tiposCil.includes(b.tipo) ? b.tipo : 'cilindro';
  const preset = PRESETS_CONTRATO[tipo] || PRESETS_CONTRATO.cilindro;
  let clienteId = b.cliente_id ? Number(b.cliente_id) : null;
  let clienteNome = String(b.cliente_nome || '').trim();
  let clienteDoc = String(b.cliente_doc || '').trim() || null;
  let clienteTel = String(b.cliente_telefone || '').trim() || null;

  let enderecoCliente = null;
  if (clienteId) {
    const cl = await env.DB.prepare(`SELECT id, nome, documento, telefone, endereco, rua, numero, complemento, cep, bairro, cidade, estado, pais FROM clientes WHERE id = ?`).bind(clienteId).first();
    if (cl) {
      if (!clienteNome) clienteNome = cl.nome;
      if (!clienteDoc) clienteDoc = cl.documento;
      if (!clienteTel) clienteTel = cl.telefone;
      enderecoCliente = formatarEnderecoCliente(cl) || null;
    }
  }
  if (!clienteNome) throw new Erro(400, 'Informe o nome do cliente para gerar o contrato.');

  // Se não informou cliente_id, tenta achar ou criar cadastro leve para facilitar busca futura
  if (!clienteId && b.salvar_cliente !== false) {
    const existente = await env.DB.prepare(`SELECT id FROM clientes WHERE lower(nome) = lower(?) LIMIT 1`).bind(clienteNome).first('id');
    if (existente) clienteId = existente;
    else {
      const rCl = await env.DB.prepare(`INSERT INTO clientes (nome, documento, telefone) VALUES (?,?,?)`)
        .bind(clienteNome, clienteDoc, clienteTel).run();
      clienteId = rCl.meta.last_row_id;
    }
  }

  const retirada = String(b.data_retirada || hojeBR()).slice(0, 10);
  const diasPadrao = tipo === 'cilindro' ? num(p.dias_livres || 5) : (preset.dias || num(p.dias_locacao || 3));
  const devolucao = String(b.data_devolucao || (tipo === 'cilindro' ? prazoComodato({ entregue_em: retirada, dias_livres: diasPadrao, prorrogacao_dias: 0 }) : somarDias(retirada, diasPadrao))).slice(0, 10);
  if (devolucao < retirada) throw new Erro(400, 'A data de devolução não pode ser anterior à retirada/entrega.');

  const itens = normalizarItens(b.itens);
  const titulo = String(b.titulo || '').trim() || (itens.length ? `${TIPOS_CONTRATO[tipo]} — ${itens[0].nome}` : preset.titulo);
  const valorLocacao = round2(num(b.valor_locacao ?? itens.reduce((s, i) => s + i.valor_locacao * i.qtd, 0)));
  const valorCaucao = round2(num(b.valor_caucao ?? preset.valor_caucao ?? 0));
  const diariaAtraso = round2(num(b.diaria_atraso ?? (tipo === 'cilindro' ? p.diaria : preset.diaria_atraso ?? p.diaria) ?? 30));
  const valorReposicao = round2(num(b.valor_reposicao ?? (itens.reduce((s, i) => s + i.valor_reposicao * i.qtd, 0) || preset.valor_reposicao || 0)));
  const codigo = await proximoCodigo(env);
  const token = b.token || tokenAleatorio(16);

  const tipoMod = tipo === 'contrato_mae' ? 'cilindro' : tipo;
  let modDb = await env.DB.prepare(`SELECT texto FROM contrato_modelos WHERE tipo = ? AND ativo = 1 AND validado_juridico = 1 ORDER BY versao DESC LIMIT 1`).bind(tipoMod).first('texto').catch(() => null);
  if (!modDb && tipoMod !== 'cilindro') {
    modDb = await env.DB.prepare(`SELECT texto FROM contrato_modelos WHERE tipo = 'cilindro' AND ativo = 1 AND validado_juridico = 1 ORDER BY versao DESC LIMIT 1`).first('texto').catch(() => null);
  }
  const texto = String(b.texto || '').trim() || montarTextoContrato(modDb || modeloPorTipo(p, tipoMod), {
    codigo,
    tipo,
    cliente_nome: clienteNome,
    cliente_doc: clienteDoc,
    cliente_telefone: clienteTel,
    pedido_olist: b.pedido_olist || null,
    titulo,
    cilindro_codigo: b.cilindro_codigo || '',
    cilindro_tipo_nome: b.cilindro_tipo_nome || '',
    itens,
    endereco_evento: b.endereco_evento || enderecoCliente || null,
    data_retirada: retirada,
    data_devolucao: devolucao,
    diaria_atraso: diariaAtraso,
    valor_locacao: valorLocacao,
    valor_caucao: valorCaucao,
    valor_reposicao: valorReposicao,
  });

  const isMae = tipo === 'contrato_mae' || b.contrato_mae === true || Number(b.contrato_mae) === 1 ? 1 : 0;
  const r = await env.DB.prepare(`
    INSERT INTO contratos (
      codigo, tipo, status, cliente_id, cliente_nome, cliente_doc, cliente_telefone,
      cotacao_id, comodato_id, cilindro_id, pedido_olist, titulo, itens_json,
      endereco_evento, data_retirada, data_devolucao, valor_locacao, valor_caucao,
      diaria_atraso, valor_reposicao, contrato_mae, texto, token, obs, criado_por
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    codigo, tipo, 'aguardando_assinatura', clienteId, clienteNome, clienteDoc, clienteTel,
    b.cotacao_id || null, b.comodato_id || null, b.cilindro_id || null, b.pedido_olist || null,
    titulo, JSON.stringify(itens), b.endereco_evento || null, retirada, devolucao,
    valorLocacao, valorCaucao, diariaAtraso, valorReposicao, isMae, texto, token, b.obs || null, u?.id || null
  ).run();

  const id = r.meta.last_row_id;
  const cilIds = [...new Set([...(Array.isArray(b.cilindro_ids) ? b.cilindro_ids : []), b.cilindro_id].map((x) => Number(x)).filter((x) => x > 0))];
  if (cilIds.length) {
    const opsCil = [];
    for (const cid of cilIds) {
      opsCil.push(env.DB.prepare(`INSERT INTO contrato_cilindros (contrato_id, cilindro_id, papel) VALUES (?, ?, 'ativo')`).bind(id, cid));
      opsCil.push(env.DB.prepare(`UPDATE cilindros SET contrato_ativo_id = ? WHERE id = ?`).bind(id, cid));
    }
    await env.DB.batch(opsCil);
  }
  await registrarEvento(env, id, 'criado', `${TIPOS_CONTRATO[tipo]} criado (${codigo})${cilIds.length ? ` · ${cilIds.length} cilindro(s)` : ''}`, u?.id || null);
  await registrar(env, u?.id || null, 'contrato_criado', codigo, `${tipo} · ${clienteNome}`);

  let envioAuto = null;
  if ((b.enviar_auto === true || p.contrato_envio_auto === 'sim') && p.contrato_webhook_url && clienteTel) {
    envioAuto = await dispararWebhook(env, id, 'novo_contrato', origin, u?.id || null);
  }

  const full = await detalhe(env, u, id);
  return { ...full, envio_auto: envioAuto };
}

// Vincula automaticamente a entrega de um cilindro à Central de Contratos (chamado por cilindros.js).
export async function criarDoComodato(env, u, { comodatoId, cilindro, cliente, pedidoOlist, entregueEm, diasLivres, diaria, token, origin = '' }) {
  const ja = await env.DB.prepare(`SELECT id FROM contratos WHERE comodato_id = ?`).bind(comodatoId).first('id');
  if (ja) return ja;
  const devolucao = prazoComodato({ entregue_em: entregueEm, dias_livres: num(diasLivres), prorrogacao_dias: 0 });
  const res = await criar(env, u, {
    tipo: 'cilindro',
    cliente_id: cliente.id,
    cliente_nome: cliente.nome,
    cliente_doc: cliente.documento,
    cliente_telefone: cliente.telefone,
    comodato_id: comodatoId,
    cilindro_id: cilindro.id,
    cilindro_codigo: cilindro.codigo,
    cilindro_tipo_nome: cilindro.tipo_nome || cilindro.tipo,
    pedido_olist: pedidoOlist,
    titulo: `Comodato Cilindro ${cilindro.codigo} (${cilindro.tipo_nome || cilindro.tipo}) + Regulador`,
    itens: [
      { codigo: cilindro.codigo, nome: `Cilindro de Gás Hélio ${cilindro.codigo} — ${cilindro.tipo_nome || cilindro.tipo}${cilindro.numero_gravado ? ` (Nº série ${cilindro.numero_gravado})` : ''}`, qtd: 1, valor_locacao: 0, valor_reposicao: 2500 },
      { codigo: 'REG', nome: 'Regulador de Pressão para Gás Hélio', qtd: 1, valor_locacao: 0, valor_reposicao: 500 },
    ],
    data_retirada: entregueEm,
    data_devolucao: devolucao,
    diaria_atraso: diaria,
    valor_reposicao: 3000,
    token,
    salvar_cliente: false,
  }, origin);
  return res.contrato.id;
}

// Cria contrato de locação a partir de um orçamento (cotação) com 1 clique!
export async function criarDaCotacao(env, u, cotacaoId, b = {}, origin = '') {
  const c = await env.DB.prepare(`SELECT * FROM cotacoes WHERE id = ? AND ativo = 1`).bind(cotacaoId).first();
  if (!c) throw new Erro(404, 'Orçamento não encontrado.');
  const fs = (await env.DB.prepare(`SELECT id, nome, tipo, descricao, valor_final FROM fichas WHERE cotacao_id = ? AND ativo = 1 ORDER BY id`).bind(cotacaoId).all()).results;
  const p = await params(env);

  let itens = normalizarItens(b.itens);
  if (!itens.length && c.itens_locacao) {
    const parsed = parseItens(c.itens_locacao);
    if (parsed.length) itens = normalizarItens(parsed);
    else {
      itens = String(c.itens_locacao).split(/\n+/).map((l) => l.trim()).filter(Boolean).map((nome) => ({ nome, qtd: 1, valor_locacao: 0, valor_reposicao: 0, obs: '' }));
    }
  }
  if (!itens.length) {
    itens = fs.map((f) => ({
      nome: f.nome,
      qtd: 1,
      valor_locacao: round2(num(f.valor_final || 0)),
      valor_reposicao: 0,
      obs: f.descricao || '',
    }));
  }

  const temPegueMonte = fs.some((f) => f.tipo === 'pegue_monte') || /pegue\s*e?\s*monte/i.test(`${c.nome} ${c.itens_locacao || ''}`);
  const temEstrutura = fs.some((f) => ['arco', 'coluna', 'painel'].includes(f.tipo)) || /arco|biruta|torre|painel|estrutura|coluna|portal/i.test(`${c.nome} ${c.itens_locacao || ''}`);
  const tipo = b.tipo || (temPegueMonte ? 'pegue_monte' : temEstrutura ? 'estrutura' : 'decoracao');
  const retirada = b.data_retirada || c.data_evento || hojeBR();
  const devolucao = b.data_devolucao || c.data_devolucao || somarDias(retirada, num(p.dias_locacao || 3));

  return criar(env, u, {
    tipo,
    cotacao_id: c.id,
    cliente_id: b.cliente_id ?? c.cliente_id,
    cliente_nome: b.cliente_nome || c.cliente_nome || c.aprovado_nome || c.nome,
    cliente_doc: b.cliente_doc || null,
    cliente_telefone: b.cliente_telefone || c.cliente_telefone || c.aprovado_tel || null,
    pedido_olist: b.pedido_olist || c.pedido_olist || null,
    titulo: b.titulo || `${TIPOS_CONTRATO[tipo]} — ${c.nome}`,
    itens,
    endereco_evento: b.endereco_evento || null,
    data_retirada: retirada,
    data_devolucao: devolucao,
    valor_locacao: b.valor_locacao ?? 0,
    valor_caucao: b.valor_caucao ?? 0,
    diaria_atraso: b.diaria_atraso ?? num(p.diaria_locacao || 50),
    valor_reposicao: b.valor_reposicao ?? 0,
    obs: b.obs || c.observacoes || null,
    enviar_auto: b.enviar_auto,
  }, origin);
}

// Renovar contrato: estende data_devolucao, gera termo aditivo no texto, atualiza comodato se for cilindro,
// e permite disparar aviso/link atualizado automaticamente ao cliente.
export async function renovar(env, u, id, b, origin = '') {
  if (!u?.gestao) throw new Erro(403, 'Só a gestão prorroga prazo de contrato.');
  const c = await env.DB.prepare(`SELECT * FROM contratos WHERE id = ?`).bind(id).first();
  if (!c) throw new Erro(404, 'Contrato não encontrado.');
  if (c.status === 'cancelado') throw new Erro(400, 'Contrato cancelado não pode ser renovado.');

  const dias = parseInt(b.dias || 0, 10);
  let novaData = b.nova_data ? String(b.nova_data).slice(0, 10) : '';
  if (!novaData && dias > 0) novaData = ajustarFimDeSemana(somarDias(c.data_devolucao, dias));
  if (!novaData) throw new Erro(400, 'Informe quantos dias renovar ou a nova data de devolução.');
  if (novaData <= c.data_devolucao) throw new Erro(400, 'A nova data precisa ser posterior à devolução atual.');

  const diasAdd = diasEntre(c.data_devolucao, novaData);
  const motivo = String(b.motivo || '').trim();
  if (motivo.length < 3) throw new Erro(400, 'Informe o motivo da prorrogação (mínimo 3 caracteres).');
  const valorExtra = round2(num(b.valor_adicional || 0));
  const numRenov = (c.renovacoes || 0) + 1;

  const aditivo = [
    '',
    `--- TERMO ADITIVO DE RENOVAÇÃO #${numRenov} (${dataBR(hojeBR())}) ---`,
    `Prazo anterior: ${dataBR(c.data_devolucao)} → Novo prazo de devolução: ${dataBR(novaData)} (+${diasAdd} dia(s)).`,
    valorExtra > 0 ? `Valor adicional da renovação: ${reais(valorExtra)}.` : null,
    `Motivo/Observação: ${motivo}.`,
    'Permanecem inalteradas todas as demais cláusulas do contrato original.',
  ].filter(Boolean).join('\n');

  const novoTexto = `${c.texto}\n${aditivo}`;
  const novoStatus = b.exigir_novo_aceite ? 'aguardando_assinatura' : (c.assinado_em ? 'ativo' : 'aguardando_assinatura');

  const ops = [
    env.DB.prepare(`
      UPDATE contratos
      SET data_devolucao = ?, renovacoes = ?, valor_locacao = valor_locacao + ?, texto = ?,
          status = ?, assinado_em = CASE WHEN ? = 1 THEN NULL ELSE assinado_em END,
          arquivado_em = NULL, devolvido_em = NULL, atualizado_em = datetime('now')
      WHERE id = ?
    `).bind(novaData, numRenov, valorExtra, novoTexto, novoStatus, b.exigir_novo_aceite ? 1 : 0, id),
  ];

  // C5: sincroniza TODOS os comodatos abertos vinculados a este contrato (por comodato_id ou por contrato_cilindros / contrato_ativo_id)
  const comIds = new Set();
  if (c.comodato_id) comIds.add(Number(c.comodato_id));
  const ligados = (await env.DB.prepare(`
    SELECT DISTINCT k.id FROM comodatos k
    LEFT JOIN contrato_cilindros cc ON cc.cilindro_id = k.cilindro_id AND cc.contrato_id = ? AND cc.papel = 'ativo'
    LEFT JOIN cilindros ci ON ci.id = k.cilindro_id
    WHERE k.status = 'aberto' AND (cc.id IS NOT NULL OR ci.contrato_ativo_id = ?)
  `).bind(id, id).all()).results;
  for (const x of ligados) comIds.add(Number(x.id));
  for (const cid of comIds) {
    ops.push(
      env.DB.prepare(`UPDATE comodatos SET prorrogacao_dias = prorrogacao_dias + ? WHERE id = ? AND status = 'aberto'`).bind(diasAdd, cid),
      env.DB.prepare(`INSERT INTO prorrogacoes (comodato_id, dias, motivo, usuario_id) VALUES (?,?,?,?)`).bind(cid, diasAdd, motivo, u.id),
    );
  }
  await env.DB.batch(ops);

  await registrarEvento(env, id, 'renovado', `Renovação #${numRenov}: +${diasAdd}d (novo prazo ${dataBR(novaData)}). ${motivo}`, u.id);
  await registrar(env, u.id, 'contrato_renovado', c.codigo, `+${diasAdd} dias → ${novaData}`);

  const p = await params(env);
  let envioAuto = null;
  if ((b.enviar_auto === true || p.contrato_envio_auto === 'sim') && p.contrato_webhook_url && c.cliente_telefone) {
    envioAuto = await dispararWebhook(env, id, 'renovacao_contrato', origin, u.id);
  }

  const full = await detalhe(env, u, id);
  return { ...full, envio_auto: envioAuto };
}

// Registrar devolução e arquivar o contrato no histórico permanente.
export async function arquivar(env, u, id, b = {}) {
  const c = await env.DB.prepare(`SELECT * FROM contratos WHERE id = ?`).bind(id).first();
  if (!c) throw new Erro(404, 'Contrato não encontrado.');
  const naRua = await env.DB.prepare(`SELECT count(*) n FROM contrato_cilindros cc JOIN cilindros ci ON ci.id = cc.cilindro_id
    WHERE cc.contrato_id = ? AND cc.papel = 'ativo' AND ci.localizacao IN ('no_cliente','em_transporte')`).bind(id).first('n');
  const principal = c.cilindro_id ? await env.DB.prepare(`SELECT localizacao FROM cilindros WHERE id = ?`).bind(c.cilindro_id).first('localizacao') : null;
  const aindaComCliente = naRua > 0 || ['no_cliente', 'em_transporte'].includes(principal);
  if (aindaComCliente) {
    if (!u?.gestao) {
      throw new Erro(403, 'O cilindro ainda está com o cliente: só a gestão encerra este contrato.');
    }
    const motEnc = String(b.motivo || b.conferencia_obs || '').trim();
    if (motEnc.length < 4) {
      throw new Erro(400, 'Informe o motivo no histórico para encerrar contrato com cilindro ainda no cliente.');
    }
  }
  const devolvidoEm = String(b.devolvido_em || hojeBR()).slice(0, 10);
  const conf = ['ok', 'avaria', 'incompleto'].includes(b.conferencia_devolucao) ? b.conferencia_devolucao : 'ok';
  const motivo = String(b.motivo || b.conferencia_obs || (conf === 'ok' ? 'Devolvido em perfeito estado e arquivado' : `Devolvido com observação (${conf})`)).trim();

  await env.DB.prepare(`
    UPDATE contratos
    SET status = 'arquivado', devolvido_em = ?, conferencia_devolucao = ?,
        arquivado_em = datetime('now'), arquivado_motivo = ?,
        obs = CASE WHEN ? != '' THEN TRIM(COALESCE(obs,'') || CASE WHEN COALESCE(obs,'') != '' THEN '\n' ELSE '' END || ?) ELSE obs END,
        atualizado_em = datetime('now')
    WHERE id = ?
  `).bind(devolvidoEm, conf, motivo, String(b.obs || '').trim(), String(b.obs || '').trim(), id).run();

  await registrarEvento(env, id, 'arquivado', `Devolução em ${dataBR(devolvidoEm)} · Conferência: ${conf}. ${motivo}`, u?.id || null);
  await registrar(env, u?.id || null, 'contrato_arquivado', c.codigo, `${conf} · ${devolvidoEm}`);
  return detalhe(env, u, id);
}

// Sincronizado quando o cilindro é devolvido lá em Cilindros & Gás.
export async function arquivarPorComodato(env, u, comodatoId, devolvidoEm, obs = '') {
  const c = await env.DB.prepare(`SELECT id FROM contratos WHERE comodato_id = ? AND status NOT IN ('arquivado','cancelado')`).bind(comodatoId).first();
  if (!c) return;
  await arquivar(env, u, c.id, { devolvido_em: devolvidoEm, conferencia_devolucao: 'ok', motivo: 'Cilindro devolvido na loja', obs });
}

export async function cancelar(env, u, id, b = {}) {
  const c = await env.DB.prepare(`SELECT * FROM contratos WHERE id = ?`).bind(id).first();
  if (!c) throw new Erro(404, 'Contrato não encontrado.');
  // C3: não permite cancelar contrato com cilindro ainda no cliente
  const naRua = await env.DB.prepare(`
    SELECT count(*) n FROM contrato_cilindros cc JOIN cilindros ci ON ci.id = cc.cilindro_id
    WHERE cc.contrato_id = ? AND cc.papel = 'ativo' AND ci.localizacao IN ('no_cliente','em_transporte')
  `).bind(id).first('n');
  const principalLoc = c.cilindro_id ? await env.DB.prepare(`SELECT localizacao FROM cilindros WHERE id = ?`).bind(c.cilindro_id).first('localizacao') : null;
  const comAberto = c.comodato_id ? await env.DB.prepare(`SELECT status FROM comodatos WHERE id = ?`).bind(c.comodato_id).first('status') : null;
  if (naRua > 0 || ['no_cliente', 'em_transporte'].includes(principalLoc) || comAberto === 'aberto') {
    throw new Erro(400, 'Não é possível cancelar contrato com cilindro ainda no cliente. Recolha o(s) cilindro(s) primeiro.');
  }
  const motivo = String(b.motivo || 'Cancelado pela equipe').trim();
  await env.DB.prepare(`UPDATE contratos SET status = 'cancelado', arquivado_em = datetime('now'), arquivado_motivo = ?, atualizado_em = datetime('now') WHERE id = ?`)
    .bind(motivo, id).run();
  await registrarEvento(env, id, 'cancelado', motivo, u.id);
  await registrar(env, u.id, 'contrato_cancelado', c.codigo, motivo);
  return { ok: true };
}

// Modelos contratuais versionados com validação jurídica + devolução parcial/integral de cilindros
export async function listarModelos(env) {
  try {
    return (await env.DB.prepare(`
      SELECT m.*, uv.nome validado_por_nome, uc.nome criado_por_nome
      FROM contrato_modelos m
      LEFT JOIN usuarios uv ON uv.id = m.validado_por
      LEFT JOIN usuarios uc ON uc.id = m.criado_por
      WHERE m.tipo IN ('cilindro', 'contrato_mae', 'locacao_cilindro', 'custodia')
      ORDER BY m.tipo, m.versao DESC
    `).all()).results;
  } catch {
    return (await env.DB.prepare(`
      SELECT m.*, NULL validado_por_nome, uc.nome criado_por_nome
      FROM contrato_modelos m
      LEFT JOIN usuarios uc ON uc.id = m.criado_por
      WHERE m.tipo IN ('cilindro', 'contrato_mae', 'locacao_cilindro', 'custodia')
      ORDER BY m.tipo, m.versao DESC
    `).all()).results;
  }
}

export async function salvarModelo(env, u, b) {
  if (!u.gestao) throw new Erro(403, 'Somente Gestor/Admin cria novas versões de modelo contratual.');
  const tipo = String(b.tipo || '').trim();
  const titulo = String(b.titulo || '').trim();
  const texto = String(b.texto || '').trim();
  if (!tipo || !titulo || texto.length < 20) throw new Erro(400, 'Informe tipo, título e texto do modelo contratual.');
  const ult = await env.DB.prepare(`SELECT COALESCE(max(versao), 0) v FROM contrato_modelos WHERE tipo = ?`).bind(tipo).first('v');
  const novaVersao = Number(ult || 0) + 1;
  const r = await env.DB.prepare(`INSERT INTO contrato_modelos (tipo, versao, titulo, texto, validado_juridico, ativo, criado_por) VALUES (?,?,?,?,0,1,?)`)
    .bind(tipo, novaVersao, titulo, texto, u.id).run();
  await registrar(env, u.id, 'modelo_contrato_criado', `${tipo} v${novaVersao}`, titulo);
  return { id: r.meta.last_row_id, versao: novaVersao };
}

export async function validarModeloJuridico(env, u, id) {
  if (!u.gestao) throw new Erro(403, 'Somente Gestor/Admin valida modelos jurídicos.');
  await env.DB.prepare(`UPDATE contrato_modelos SET validado_juridico = 1, validado_por = ?, validado_em = datetime('now') WHERE id = ?`).bind(u.id, Number(id)).run();
  await registrar(env, u.id, 'modelo_contrato_validado', `modelo #${id}`, 'Validado juridicamente');
  return { ok: true };
}

export async function devolucaoParcialCilindro(env, u, contratoId, b) {
  if (!u?.gestao && !pode(u, 'operacoes')) {
    await registrar(env, u?.id, 'acesso_negado', `contrato #${contratoId}`, 'Tentativa de baixa manual de cilindro em contrato sem permissão de estoque ou gestão');
    throw new Erro(403, 'Somente estoque ou gestão podem dar baixa manual de cilindro em contrato.');
  }
  const cilId = Number(b.cilindro_id);
  if (!cilId) throw new Erro(400, 'Informe o cilindro devolvido.');
  const cilRow = await env.DB.prepare(`SELECT id, codigo, localizacao FROM cilindros WHERE id = ?`).bind(cilId).first();
  if (cilRow && cilRow.localizacao === 'no_cliente') {
    throw new Erro(409, `Não é possível dar baixa manual enquanto o cilindro ${cilRow.codigo} ainda está com o cliente. Registre a devolução física primeiro.`);
  }
  const data = String(b.devolvido_em || hojeBR()).slice(0, 10);
  const r = await env.DB.prepare(`UPDATE contrato_cilindros SET papel = 'devolvido', devolvido_em = ?, obs = COALESCE(?, obs) WHERE contrato_id = ? AND cilindro_id = ? AND papel = 'ativo'`)
    .bind(data, String(b.obs || '').trim() || null, Number(contratoId), cilId).run();
  if (r.meta.changes !== 1) throw new Erro(404, 'Cilindro ativo não encontrado neste contrato.');
  await env.DB.prepare(`UPDATE cilindros SET contrato_ativo_id = NULL WHERE id = ? AND contrato_ativo_id = ?`).bind(cilId, Number(contratoId)).run();
  const restam = await env.DB.prepare(`SELECT count(*) n FROM contrato_cilindros WHERE contrato_id = ? AND papel = 'ativo'`).bind(Number(contratoId)).first('n');
  await registrarEvento(env, Number(contratoId), restam === 0 ? 'devolucao_integral' : 'devolucao_parcial', `Cilindro #${cilId} devolvido em ${dataBR(data)}${restam > 0 ? ` (${restam} ainda ativo(s))` : ' (todos devolvidos)'}`, u.id);
  return { ok: true, restantes: restam };
}

export async function excluir(env, u, id) {
  if (!u.gestao && u.funcao !== 'vendas') throw new Erro(403, 'Sem permissão para excluir contrato.');
  const c = await env.DB.prepare(`SELECT * FROM contratos WHERE id = ?`).bind(id).first();
  if (!c) throw new Erro(404, 'Contrato não encontrado.');
  if (c.assinado_em && c.status !== 'cancelado') throw new Erro(409, 'Contrato já assinado pelo cliente não pode ser apagado — use Arquivar ou Cancelar.');
  if (c.comodato_id) throw new Erro(409, 'Contrato vinculado a comodato de cilindro deve ser encerrado pela devolução do cilindro.');
  await env.DB.prepare(`DELETE FROM contratos WHERE id = ?`).bind(id).run();
  await registrar(env, u.id, 'contrato_excluido', c.codigo, c.cliente_nome);
  return { ok: true };
}

// Marca envio manual (WhatsApp / Link) ou dispara webhook automático (n8n, Make, Z-API, Evolution API).
export async function enviar(env, u, id, b = {}, origin = '') {
  const c = await env.DB.prepare(`SELECT * FROM contratos WHERE id = ?`).bind(id).first();
  if (!c) throw new Erro(404, 'Contrato não encontrado.');
  const canal = b.canal || 'whatsapp';
  if (canal === 'webhook') {
    const res = await dispararWebhook(env, id, b.evento || 'envio_manual', origin, u.id);
    if (!res.ok) throw new Erro(502, `Falha no envio automático: ${res.erro}`);
    return { ...(await detalhe(env, u, id)), envio_auto: res };
  }
  // Cópia do contrato já assinado para o cliente guardar (13/12/2026): só registra no histórico,
  // sem mexer na data de envio para assinatura.
  if (canal === 'whatsapp_copia') {
    await registrarEvento(env, id, 'copia_enviada', 'Cópia do contrato aberta no WhatsApp para o cliente', u.id);
    return detalhe(env, u, id);
  }
  // A coluna do banco é enviado_via (enviado_canal não existe e fazia o registro falhar em silêncio).
  await env.DB.prepare(`UPDATE contratos SET enviado_em = datetime('now'), enviado_via = ?, atualizado_em = datetime('now') WHERE id = ?`)
    .bind(canal, id).run();
  await registrarEvento(env, id, 'enviado', `Contrato enviado ao cliente via ${canal}`, u.id);
  return detalhe(env, u, id);
}

export async function dispararWebhook(env, contratoId, evento, origin = '', usuarioId = null) {
  const [p, c] = await Promise.all([
    params(env),
    env.DB.prepare(`SELECT * FROM contratos WHERE id = ?`).bind(contratoId).first(),
  ]);
  const url = String(p.contrato_webhook_url || '').trim();
  if (!url) return { ok: false, erro: 'Webhook de envio automático não configurado em Configurações.' };
  const link = `${origin || ''}/contrato/${c.token}`;
  const mensagem = `Olá ${c.cliente_nome}! Segue seu ${TIPOS_CONTRATO[c.tipo] || 'contrato'} da Play Balão (${c.codigo}) com devolução até ${dataBR(c.data_devolucao)}. Confira e assine pelo celular: ${link}`;
  const payload = {
    evento,
    contrato_id: c.id,
    codigo: c.codigo,
    tipo: c.tipo,
    titulo: c.titulo,
    cliente_nome: c.cliente_nome,
    cliente_telefone: telWhatsapp(c.cliente_telefone),
    data_retirada: c.data_retirada,
    data_devolucao: c.data_devolucao,
    link,
    mensagem,
  };
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (p.contrato_webhook_token) headers.Authorization = `Bearer ${p.contrato_webhook_token}`;
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      const erro = `HTTP ${r.status}${txt ? ': ' + txt.slice(0, 120) : ''}`;
      await env.DB.prepare(`UPDATE contratos SET envio_auto_status = 'erro', envio_auto_erro = ? WHERE id = ?`).bind(erro, contratoId).run();
      await registrarEvento(env, contratoId, 'envio_auto', `Erro no disparo automático: ${erro}`, usuarioId);
      return { ok: false, erro };
    }
    await env.DB.prepare(`UPDATE contratos SET enviado_em = datetime('now'), enviado_canal = 'webhook', envio_auto_status = 'ok', envio_auto_erro = NULL WHERE id = ?`).bind(contratoId).run();
    await registrarEvento(env, contratoId, 'envio_auto', `Enviado automaticamente via webhook (${evento})`, usuarioId);
    return { ok: true };
  } catch (e) {
    const erro = e?.message || 'Erro de conexão';
    await env.DB.prepare(`UPDATE contratos SET envio_auto_status = 'erro', envio_auto_erro = ? WHERE id = ?`).bind(erro, contratoId).run();
    await registrarEvento(env, contratoId, 'envio_auto', `Erro no disparo automático: ${erro}`, usuarioId);
    return { ok: false, erro };
  }
}

// Verifica se existe contrato assinado (específico, contrato-mãe recorrente ou contrato assinado aberto do cliente).
export async function buscarContratoAssinadoCliente(env, clienteId, contratoId = null) {
  if (contratoId && clienteId) {
    const esp = await env.DB.prepare(`SELECT id, codigo, contrato_mae, assinado_em, aceite_entrega_tecnica FROM contratos WHERE id = ? AND cliente_id = ? AND status NOT IN ('arquivado','cancelado') AND assinado_em IS NOT NULL`).bind(Number(contratoId), Number(clienteId)).first();
    if (esp) return esp;
  } else if (contratoId) {
    const esp = await env.DB.prepare(`SELECT id, codigo, contrato_mae, assinado_em, aceite_entrega_tecnica FROM contratos WHERE id = ? AND status NOT IN ('arquivado','cancelado') AND assinado_em IS NOT NULL`).bind(Number(contratoId)).first();
    if (esp) return esp;
  }
  if (clienteId) {
    const mae = await env.DB.prepare(`SELECT id, codigo, contrato_mae, assinado_em, aceite_entrega_tecnica FROM contratos WHERE cliente_id = ? AND (contrato_mae = 1 OR tipo = 'contrato_mae') AND status NOT IN ('arquivado','cancelado') AND assinado_em IS NOT NULL ORDER BY id DESC LIMIT 1`).bind(Number(clienteId)).first();
    if (mae) return mae;
    const aberto = await env.DB.prepare(`SELECT id, codigo, contrato_mae, assinado_em, aceite_entrega_tecnica FROM contratos WHERE cliente_id = ? AND status NOT IN ('arquivado','cancelado') AND assinado_em IS NOT NULL ORDER BY id DESC LIMIT 1`).bind(Number(clienteId)).first();
    if (aberto) return aberto;
  }
  return null;
}

async function sha256Hex(texto) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(texto || '')));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function resumoDispositivo(ua) {
  const s = String(ua || '').trim();
  if (!s) return 'Não informado';
  const sist = /iPhone|iPad/i.test(s) ? 'iOS (iPhone/iPad)'
    : /Android/i.test(s) ? 'Android'
    : /Windows/i.test(s) ? 'Windows'
    : /Mac OS X|Macintosh/i.test(s) ? 'macOS'
    : /Linux/i.test(s) ? 'Linux' : 'Navegador';
  const nav = /Edg\//i.test(s) ? 'Edge'
    : /Chrome\//i.test(s) ? 'Chrome'
    : /Safari\//i.test(s) && !/Chrome/i.test(s) ? 'Safari'
    : /Firefox\//i.test(s) ? 'Firefox' : '';
  return nav ? `${sist} · ${nav}` : sist;
}

// Aceite eletrônico público do cliente (/contrato/:token).
export async function aceitarPublico(env, token, b, ip, userAgent = '') {
  const c = await env.DB.prepare(`SELECT * FROM contratos WHERE token = ?`).bind(token).first();
  if (!c) throw new Erro(404, 'Contrato não encontrado.');
  if (c.status === 'cancelado') throw new Erro(400, 'Este contrato foi cancelado.');
  if (c.assinado_em) return { ok: true, ja: true, hash: c.assinado_hash || null };
  const nome = String(b.nome || '').trim();
  const doc = String(b.documento || '').trim() || c.cliente_doc || null;
  if (nome.length < 3 || !b.aceito) throw new Erro(400, 'Informe seu nome completo e marque que concorda com os termos.');
  if (!b.aceite_entrega_tecnica) throw new Erro(400, 'Marque o aceite: "Recebi a entrega técnica e o manual de uso".');
  let assinaturaImg = null;
  if (typeof b.assinatura_img === 'string' && b.assinatura_img.startsWith('data:image/png;base64,') && b.assinatura_img.length <= 180000) {
    assinaturaImg = b.assinatura_img;
  }

  const assinadoEm = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const uaLimpo = String(userAgent || '').trim().slice(0, 240) || null;
  const hashIntegridade = await sha256Hex(`${c.codigo}|${c.texto}|${nome}|${doc || ''}|${assinadoEm}|${ip || ''}`);

  const ops = [
    env.DB.prepare(`
      UPDATE contratos
      SET status = CASE WHEN status IN ('arquivado','cancelado') THEN status ELSE 'ativo' END,
          assinado_em = ?, assinado_nome = ?, assinado_doc = ?, assinado_ip = ?,
          assinado_ua = ?, assinado_hash = ?,
          assinatura_img = ?, aceite_entrega_tecnica = 1, atualizado_em = datetime('now')
      WHERE id = ?
    `).bind(assinadoEm, nome, doc, ip || null, uaLimpo, hashIntegridade, assinaturaImg, c.id),
  ];
  // Sincroniza o aceite também no comodato do cilindro!
  if (c.comodato_id) {
    ops.push(
      env.DB.prepare(`
        UPDATE comodatos
        SET termo_aceite_em = COALESCE(termo_aceite_em, ?),
            termo_aceite_nome = COALESCE(termo_aceite_nome, ?),
            termo_aceite_doc = COALESCE(termo_aceite_doc, ?),
            termo_aceite_ip = COALESCE(termo_aceite_ip, ?),
            termo_texto = COALESCE(termo_texto, ?)
        WHERE id = ?
      `).bind(assinadoEm, nome, doc, ip || null, c.texto, c.comodato_id)
    );
  }
  await env.DB.batch(ops);
  await registrarEvento(env, c.id, 'assinado', `Assinado eletronicamente por ${nome}${doc ? ` (${doc})` : ''} · entrega técnica e manual de uso aceitos · IP ${ip || 'local'} · SHA-256 ${hashIntegridade.slice(0, 16)}…`, null);
  await registrar(env, null, 'contrato_assinado', c.codigo, nome);
  return { ok: true, hash: hashIntegridade };
}

// Página pública do contrato com assinatura desenhada no dedo/mouse e impressão PDF limpa.
export async function paginaPublica(env, token, opts = {}) {
  const c = await env.DB.prepare(`
    SELECT ct.*, ci.codigo cilindro_codigo, ci.tipo cilindro_tipo
    FROM contratos ct LEFT JOIN cilindros ci ON ci.id = ct.cilindro_id
    WHERE ct.token = ?
  `).bind(token).first();
  if (!c) return null;
  const itens = parseItens(c.itens_json);
  const itensHtml = itens.length
    ? `<div class="card"><h2>Checklist / Equipamentos do Contrato</h2>
      <div style="overflow:auto"><table class="chk-tbl">
        <thead><tr><th>Qtd</th><th>Código</th><th>Descrição do Item / Equipamento</th><th>Reposição</th><th>Saída</th><th>Retorno</th></tr></thead>
        <tbody>${itens.map((i) => `<tr>
          <td><b>${esc(String(i.qtd || 1).padStart(2, '0'))}</b></td>
          <td style="font-family:monospace;font-size:12px">${esc(i.codigo || '—')}</td>
          <td><b>${esc(i.nome)}</b>${i.obs ? `<div class="obs">${esc(i.obs)}</div>` : ''}</td>
          <td style="white-space:nowrap">${i.valor_reposicao > 0 ? esc(reais(i.valor_reposicao)) : '—'}</td>
          <td>${esc(i.estado_saida || 'OK')}</td>
          <td>${esc(c.devolvido_em ? (i.estado_retorno || c.conferencia_devolucao || 'OK') : '—')}</td>
        </tr>`).join('')}</tbody>
      </table></div></div>`
    : '';

  const blocoAceite = c.assinado_em
    ? `<div class="ok-box">
        <div class="ok-tit">Certificado de Assinatura Eletrônica & Integridade</div>
        <div class="meta" style="margin-top:0;margin-bottom:10px">Assinatura eletrônica simples com trilha de auditoria e hash criptográfico (MP nº 2.200-2/2001, Art. 10, § 2º).</div>
        <div class="cert-grid">
          <div><span>Signatário</span><b>${esc(c.assinado_nome)}</b></div>
          <div><span>CPF / CNPJ</span><b>${esc(c.assinado_doc || '—')}</b></div>
          <div><span>Data e hora (UTC)</span><b>${esc(c.assinado_em)}</b></div>
          <div><span>Endereço IP</span><b>${esc(c.assinado_ip || '—')}</b></div>
          <div><span>Dispositivo / Navegador</span><b>${esc(resumoDispositivo(c.assinado_ua))}</b></div>
          <div><span>Aceites obrigatórios</span><b>Cláusulas${c.aceite_entrega_tecnica ? ' + Entrega técnica e manual ✓' : ' ✓'}</b></div>
        </div>
        ${c.assinado_hash ? `<div class="hash-box"><span>Código de integridade (SHA-256)</span><code>${esc(c.assinado_hash)}</code></div>` : ''}
        ${c.assinado_ua ? `<div class="meta" style="font-size:11px;margin-top:6px;word-break:break-all">Agente: ${esc(c.assinado_ua)}</div>` : ''}
        ${c.renovacoes ? `<div class="meta">${c.renovacoes} renovação(ões) registrada(s) no histórico contratual.</div>` : ''}
        ${c.assinatura_img ? `<img class="assinatura-img" src="${esc(c.assinatura_img)}" alt="Assinatura">` : ''}
        <button class="btn sec" onclick="window.print()">Salvar em PDF / Imprimir</button>
      </div>`
    : `<form id="f" class="card form-box">
        <h2>Assinatura eletrônica do cliente</h2>
        <label>Nome completo<input name="nome" required minlength="3" autocomplete="name" value="${esc(c.cliente_nome)}"></label>
        <label>CPF ou CNPJ<input name="documento" inputmode="numeric" placeholder="000.000.000-00" value="${esc(c.cliente_doc || '')}"></label>
        <div class="sig-wrap">
          <div class="sig-head"><span>Assine no quadro abaixo (opcional)</span><button type="button" class="link-btn" id="limpar">Limpar</button></div>
          <canvas id="sig" width="560" height="150"></canvas>
        </div>
        <label class="chk"><input type="checkbox" name="aceito" required> Li e concordo integralmente com todas as cláusulas deste contrato.</label>
        <label class="chk"><input type="checkbox" name="aceite_entrega_tecnica" required> Recebi a entrega técnica e o manual de uso.</label>
        <button class="btn">Assinar contrato</button>
        <p id="msg"></p>
      </form>
      <script>
        const cv = document.getElementById('sig'), ctx = cv.getContext('2d');
        let desenhando = false, riscou = false;
        ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.strokeStyle = '#0E4C64';
        const pos = (e) => {
          const r = cv.getBoundingClientRect();
          const p = e.touches ? e.touches[0] : e;
          return { x: (p.clientX - r.left) * (cv.width / r.width), y: (p.clientY - r.top) * (cv.height / r.height) };
        };
        const ini = (e) => { desenhando = true; riscou = true; const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); };
        const mov = (e) => { if (!desenhando) return; e.preventDefault(); const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); };
        const fim = () => { desenhando = false; };
        cv.addEventListener('mousedown', ini); cv.addEventListener('mousemove', mov); window.addEventListener('mouseup', fim);
        cv.addEventListener('touchstart', ini, { passive: false }); cv.addEventListener('touchmove', mov, { passive: false }); window.addEventListener('touchend', fim);
        document.getElementById('limpar').onclick = () => { ctx.clearRect(0, 0, cv.width, cv.height); riscou = false; };
        document.getElementById('f').onsubmit = async (e) => {
          e.preventDefault();
          const f = e.target, bt = f.querySelector('button.btn');
          bt.disabled = true; bt.textContent = 'Registrando assinatura...';
          const body = { nome: f.nome.value, documento: f.documento.value, aceito: f.aceito.checked, aceite_entrega_tecnica: f.aceite_entrega_tecnica.checked, assinatura_img: riscou ? cv.toDataURL('image/png') : null };
          const r = await fetch(location.pathname, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-PB': '1' }, body: JSON.stringify(body) });
          const j = await r.json();
          if (r.ok) location.reload();
          else { bt.disabled = false; bt.textContent = 'Assinar contrato'; document.getElementById('msg').textContent = j.erro || 'Não foi possível assinar.'; }
        };
      </script>`;

  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(c.codigo)} — ${esc(TIPOS_CONTRATO[c.tipo] || 'Contrato')} — Play Balão</title><link rel="icon" href="/logo.png">
  <style>
    *{box-sizing:border-box}body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f3f6f9;color:#14212b;line-height:1.5}
    main{max-width:740px;margin:0 auto;padding:18px}
    header{display:flex;gap:14px;align-items:center;background:linear-gradient(135deg,#0E4C64,#156585);color:#fff;padding:18px;border-radius:18px;margin-bottom:14px}
    header img{height:58px;background:#fff;border-radius:12px;padding:4px}
    h1{font-size:19px;margin:0}h2{font-size:15px;margin:0 0 10px;color:#0E4C64;text-transform:uppercase;letter-spacing:.04em}
    .sub{opacity:.88;font-size:13px;margin-top:3px}.badge{display:inline-block;background:rgba(255,255,255,.18);padding:2px 9px;border-radius:99px;font-size:12px;font-weight:700;margin-bottom:4px}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin-bottom:14px}
    .kv{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:12px}.kv span{display:block;font-size:11px;color:#64748b;font-weight:700;text-transform:uppercase}.kv b{font-size:15px}
    .card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:16px;margin-bottom:14px}
    .itens{margin:0;padding-left:18px}.itens li{margin:6px 0}.itens span{color:#64748b;font-size:13px}.obs{font-size:12.5px;color:#475569}
    table.chk-tbl{width:100%;border-collapse:collapse;font-size:13.5px}
    table.chk-tbl th{text-align:left;font-size:11px;text-transform:uppercase;color:#64748b;padding:7px 8px;border-bottom:1.5px solid #e2e8f0}
    table.chk-tbl td{padding:8px;border-bottom:1px solid #f1f5f9;vertical-align:top}
    pre{white-space:pre-wrap;font-family:inherit;font-size:14.5px;line-height:1.62;margin:0;color:#1e293b}
    .form-box{border:2px solid #F58220}
    label{display:block;margin:12px 0;font-weight:600;font-size:14px}
    input:not([type=checkbox]){display:block;width:100%;margin-top:5px;padding:12px;font-size:16px;border:1px solid #cbd5e1;border-radius:10px}
    .sig-wrap{margin:14px 0}.sig-head{display:flex;justify-content:space-between;align-items:center;font-size:13px;color:#475569;margin-bottom:6px}
    canvas{width:100%;height:140px;border:1.5px dashed #94a3b8;border-radius:12px;background:#f8fafc;touch-action:none;cursor:crosshair}
    .link-btn{background:none;border:0;color:#0E4C64;font-weight:700;cursor:pointer;font-size:13px}
    .chk{display:flex;gap:10px;align-items:flex-start;font-weight:500}.chk input{width:20px;height:20px;margin-top:2px;accent-color:#0E4C64}
    .btn{width:100%;padding:14px;font-size:16px;font-weight:700;border:0;border-radius:12px;background:#0E4C64;color:#fff;cursor:pointer;margin-top:8px}
    .btn.sec{background:#fff;color:#0E4C64;border:1.5px solid #0E4C64}
    .ok-box{background:#ecfdf3;border:1.5px solid #86efac;border-radius:16px;padding:18px;color:#065f46}
    .ok-tit{font-size:17px;font-weight:800;margin-bottom:4px}.meta{font-size:12.5px;opacity:.85;margin-top:4px}
    .cert-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;margin:10px 0}
    .cert-grid>div{background:rgba(255,255,255,.78);border:1px solid #bbf7d0;border-radius:10px;padding:8px 10px}
    .cert-grid span{display:block;font-size:10.5px;text-transform:uppercase;letter-spacing:.04em;color:#047857;font-weight:700}
    .cert-grid b{font-size:13.5px;color:#064e3b}
    .hash-box{background:#fff;border:1px solid #bbf7d0;border-radius:10px;padding:8px 10px;margin-top:8px}
    .hash-box span{display:block;font-size:10.5px;text-transform:uppercase;color:#047857;font-weight:700;margin-bottom:2px}
    .hash-box code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;color:#064e3b;word-break:break-all}
    .assinatura-img{display:block;max-height:90px;margin:12px 0;background:#fff;border:1px solid #bbf7d0;border-radius:10px;padding:6px}
    #msg{color:#b42318;font-weight:600;margin-top:10px}
    @media print{body{background:#fff}header{background:#fff;color:#000;border:1px solid #ccc}.btn,form{display:none}.card,.kv{border:1px solid #ddd}.voltar-os{display:none}}
    .voltar-os{display:inline-flex;align-items:center;gap:6px;margin:0 0 12px;padding:12px 18px;border-radius:12px;background:#fff;border:1.5px solid #0E4C64;color:#0E4C64;font-weight:800;font-size:16px;text-decoration:none}
  </style></head><body><main>
    ${opts.equipe ? `<a class="voltar-os" href="/" onclick="if(window.opener){window.close();return false}if(history.length>1){history.back();return false}">← Voltar ao Play OS</a>` : ''}
    <header><img src="/logo.png" alt="Play Balão"><div>
      <div class="badge">${esc(c.codigo)} · ${esc(TIPOS_CONTRATO[c.tipo] || c.tipo)}</div>
      <h1>${esc(c.titulo)}</h1>
      <div class="sub">Fly Balão Gás Hélio Ltda. (Play Balão) — Curitiba/PR</div>
    </div></header>
    <div class="grid">
      <div class="kv"><span>Cliente</span><b>${esc(c.cliente_nome)}</b></div>
      <div class="kv"><span>Retirada / Entrega</span><b>${esc(dataBR(c.data_retirada))}</b></div>
      <div class="kv"><span>Prazo de Devolução</span><b>${esc(dataBR(c.data_devolucao))}${c.renovacoes ? ` (Renov. #${c.renovacoes})` : ''}</b></div>
      ${c.valor_locacao > 0 ? `<div class="kv"><span>Valor</span><b>${esc(reais(c.valor_locacao))}</b></div>` : ''}
      ${c.diaria_atraso > 0 ? `<div class="kv"><span>Diária após prazo</span><b>${esc(reais(c.diaria_atraso))}/dia</b></div>` : ''}
    </div>
    ${itensHtml}
    <div class="card"><h2>Termos e Cláusulas</h2><pre>${esc(c.texto)}</pre></div>
    ${blocoAceite}
  </main></body></html>`;
}

// ---------- MODELO EM BRANCO (pedido do Jow, 13/12/2026) ----------
// O mesmo texto que vale hoje para contratos novos, com os campos do cliente e do cilindro em branco:
// para o cliente ler antes de assinar, ou para imprimir e assinar no papel se o sistema estiver fora do ar.
const linhaBranco = (n) => '_'.repeat(n);

export function textoModeloEmBranco(modelo, { tipo = 'cilindro', diaria = 0, diasLivres = 5 } = {}) {
  const data = '____/____/________';
  const linhaCil = tipo === 'custodia'
    ? `- ____ x Cilindro do cliente nº ${linhaBranco(14)}  Tamanho: ${linhaBranco(6)} m³`
    : `- ____ x Cilindro nº ${linhaBranco(16)}  Tamanho: ${linhaBranco(6)} m³`;
  const itens = [linhaCil, linhaCil, linhaCil, ...(tipo === 'custodia' ? [] : ['- ____ x Regulador de pressão'])].join('\n');
  const mapa = {
    codigo: `CTR-${linhaBranco(8)}`,
    cliente: linhaBranco(40),
    documento: linhaBranco(22),
    telefone: `(${linhaBranco(4)}) ${linhaBranco(6)}-${linhaBranco(6)}`,
    pedido: linhaBranco(14),
    titulo: TIPOS_CONTRATO[tipo] || '',
    tipo: linhaBranco(10),
    cilindro: linhaBranco(16),
    itens,
    endereco: linhaBranco(56),
    entregue_em: data,
    data_retirada: data,
    limite: data,
    data_devolucao: data,
    dias_livres: String(diasLivres),
    diaria: num(diaria).toFixed(2).replace('.', ','),
    valor_locacao: linhaBranco(12),
    valor_caucao: linhaBranco(12),
    valor_reposicao: linhaBranco(12),
  };
  return String(modelo || '').replace(/\{(\w+)\}/g, (_, k) => (k in mapa ? mapa[k] : linhaBranco(12)));
}

export async function paginaModeloEmBranco(env, tipoPedido = 'cilindro') {
  const tipo = tipoPedido === 'custodia' ? 'custodia' : 'cilindro';
  const p = await params(env);
  // Mesma escolha de texto do criar(): modelo validado mais novo do tipo → modelo de cilindro → texto dos parâmetros.
  const buscar = (t) => env.DB.prepare(`SELECT texto, versao FROM contrato_modelos WHERE tipo = ? AND ativo = 1 AND validado_juridico = 1 ORDER BY versao DESC LIMIT 1`)
    .bind(t).first().catch(() => null);
  let mod = await buscar(tipo);
  if (!mod && tipo !== 'cilindro') mod = await buscar('cilindro');
  const preset = PRESETS_CONTRATO[tipo] || PRESETS_CONTRATO.cilindro;
  const diaria = round2(num(tipo === 'cilindro' ? (p.diaria ?? 30) : (preset.diaria_atraso ?? p.diaria ?? 30)));
  const diasLivres = tipo === 'cilindro' ? num(p.dias_livres || 5) : (preset.dias || 15);
  const texto = textoModeloEmBranco(mod?.texto || modeloPorTipo(p, tipo), { tipo, diaria, diasLivres });
  const origem = mod ? `modelo v${mod.versao}` : 'texto padrão do sistema';
  const titulo = preset.titulo || TIPOS_CONTRATO[tipo];

  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Modelo em branco — ${esc(titulo)} — Play Balão</title><link rel="icon" href="/logo.png">
  <style>
    *{box-sizing:border-box}body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f3f6f9;color:#14212b;line-height:1.5}
    main{max-width:740px;margin:0 auto;padding:18px}
    header{display:flex;gap:14px;align-items:center;background:linear-gradient(135deg,#0E4C64,#156585);color:#fff;padding:18px;border-radius:18px;margin-bottom:14px}
    header img{height:58px;background:#fff;border-radius:12px;padding:4px}
    h1{font-size:19px;margin:0}h2{font-size:15px;margin:0 0 10px;color:#0E4C64;text-transform:uppercase;letter-spacing:.04em}
    .sub{opacity:.88;font-size:13px;margin-top:3px}.badge{display:inline-block;background:rgba(255,255,255,.18);padding:2px 9px;border-radius:99px;font-size:12px;font-weight:700;margin-bottom:4px}
    .card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:16px;margin-bottom:14px}
    .aviso{border:1.5px solid #F58220;background:#fff8f1}
    .aviso p{margin:8px 0 0;font-size:14px;color:#334155}
    .tabs{display:flex;gap:6px;flex-wrap:wrap}
    .tabs a{padding:7px 12px;border-radius:99px;border:1px solid #cbd5e1;color:#0E4C64;text-decoration:none;font-size:13px;font-weight:700;background:#fff}
    .tabs a.on{background:#0E4C64;color:#fff;border-color:#0E4C64}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-bottom:14px}
    .kv{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:12px}.kv span{display:block;font-size:11px;color:#64748b;font-weight:700;text-transform:uppercase}.kv b{font-size:15px}
    pre{white-space:pre-wrap;font-family:inherit;font-size:14.5px;line-height:1.75;margin:0;color:#1e293b}
    .chk{margin:6px 0;font-size:14px}
    .local{margin:18px 0 8px;font-size:14px}
    .assin{display:grid;grid-template-columns:1fr 1fr;gap:28px;margin-top:44px}
    .assin div{border-top:1.5px solid #334155;padding-top:6px;font-size:13px;color:#334155;line-height:1.9}
    .ref{font-size:12px;color:#64748b;margin-top:16px}
    .btn{width:100%;padding:14px;font-size:16px;font-weight:700;border:0;border-radius:12px;background:#0E4C64;color:#fff;cursor:pointer;margin-top:12px}
    @media (max-width:520px){.assin{grid-template-columns:1fr;gap:40px}}
    @page{size:A4;margin:14mm}
    @media print{body{background:#fff}main{max-width:none;padding:0}header{background:#fff;color:#000;border:1px solid #ccc;padding:10px 12px;border-radius:10px;margin-bottom:8px}header img{height:40px}.badge{background:#eee}.aviso,.btn{display:none}
      .grid{margin-bottom:8px;gap:8px}.kv{padding:6px 10px;border-radius:10px}.card{padding:10px 12px;margin-bottom:8px;border-radius:10px}.card,.kv{border:1px solid #ddd;break-inside:avoid}
      pre{font-size:12px;line-height:1.55}.chk{margin:3px 0;font-size:12.5px}.local{margin:10px 0 4px;font-size:12.5px}.assin{margin-top:30px}.assin div{font-size:12px;line-height:1.7}.ref{margin-top:10px}}
  </style></head><body><main>
    <header><img src="/logo.png" alt="Play Balão"><div>
      <div class="badge">MODELO EM BRANCO · ${esc(TIPOS_CONTRATO[tipo] || tipo)}</div>
      <h1>${esc(titulo)}</h1>
      <div class="sub">Fly Balão Gás Hélio Ltda. (Play Balão) — Curitiba/PR</div>
    </div></header>
    <div class="card aviso">
      <div class="tabs">
        <a href="/modelo-contrato" class="${tipo === 'cilindro' ? 'on' : ''}">Comodato (cilindro da Play)</a>
        <a href="/modelo-contrato?tipo=custodia" class="${tipo === 'custodia' ? 'on' : ''}">Custódia (cilindro do cliente)</a>
      </div>
      <p>É o texto que vale hoje para os contratos novos (${esc(origem)}). Mostre ao cliente antes de assinar, ou imprima e assine no papel se o sistema estiver fora do ar. Para assinar no celular, use <b>Novo Contrato</b> no Play OS.</p>
      <button class="btn" onclick="window.print()">Imprimir / Salvar em PDF</button>
    </div>
    <div class="grid">
      <div class="kv"><span>Prazo padrão</span><b>${esc(String(diasLivres))} dias após a entrega</b></div>
      <div class="kv"><span>Diária após o prazo</span><b>${esc(reais(diaria))}/dia</b></div>
    </div>
    <div class="card"><h2>Termos e Cláusulas</h2><pre>${esc(texto)}</pre></div>
    <div class="card"><h2>Aceite e assinatura</h2>
      <p class="chk">(&nbsp;&nbsp;&nbsp;) Li e concordo integralmente com todas as cláusulas deste contrato.</p>
      <p class="chk">(&nbsp;&nbsp;&nbsp;) Recebi a entrega técnica e o manual de uso.</p>
      <p class="local">Curitiba/PR, ______ de ________________________ de __________.</p>
      <div class="assin">
        <div>Assinatura do cliente<br>Nome: ____________________________<br>CPF/CNPJ: _________________________</div>
        <div>Play Balão — responsável pela entrega<br>Nome: ____________________________</div>
      </div>
      <p class="ref">Nº no Play OS: CTR-____________ (preencher ao lançar no sistema, se este contrato foi assinado no papel)</p>
    </div>
  </main></body></html>`;
}

// ---------- NÍVEL 4 (GESTAO.md / REGRAS.md): PEDIDOS DE PRORROGAÇÃO (OPERADOR PEDE, SÓ GESTÃO APROVA) ----------
export async function pedirProrrogacao(env, u, b = {}) {
  if (!u?.gestao && !pode(u, 'contratos') && !pode(u, 'cobranca_diarias') && !pode(u, 'operacoes')) {
    await registrar(env, u?.id, 'acesso_negado', 'pedir_prorrogacao', `Sem permissão para pedir prorrogação (${u?.funcao || ''})`);
    throw new Erro(403, 'Sem permissão para solicitar prorrogação de prazo.');
  }
  const dias = parseInt(b.dias, 10);
  if (!(dias >= 1 && dias <= 60)) throw new Erro(400, 'Informe quantos dias pedir de prorrogação (1 a 60 dias).');
  const motivo = String(b.motivo || '').trim();
  if (motivo.length < 4) throw new Erro(400, 'Informe o motivo do pedido de prorrogação (mínimo 4 caracteres).');

  let contratoId = b.contrato_id ? Number(b.contrato_id) : null;
  let comodatoId = b.comodato_id ? Number(b.comodato_id) : null;
  let clienteId = b.cliente_id ? Number(b.cliente_id) : null;

  if (contratoId) {
    const c = await env.DB.prepare(`SELECT id, comodato_id, cliente_id, status FROM contratos WHERE id = ?`).bind(contratoId).first();
    if (!c) throw new Erro(404, 'Contrato não encontrado.');
    if (['arquivado', 'cancelado'].includes(c.status)) throw new Erro(400, 'Contrato encerrado ou cancelado não aceita pedido de prorrogação.');
    if (!comodatoId && c.comodato_id) comodatoId = c.comodato_id;
    if (!clienteId && c.cliente_id) clienteId = c.cliente_id;
  } else if (comodatoId) {
    const k = await env.DB.prepare(`SELECT id, cliente_id, status FROM comodatos WHERE id = ? AND status = 'aberto'`).bind(comodatoId).first();
    if (!k) throw new Erro(404, 'Comodato aberto não encontrado.');
    if (!clienteId) clienteId = k.cliente_id;
    const ctr = await env.DB.prepare(`SELECT id FROM contratos WHERE comodato_id = ? AND status NOT IN ('arquivado','cancelado') ORDER BY id DESC LIMIT 1`).bind(comodatoId).first();
    if (ctr) contratoId = ctr.id;
  } else {
    throw new Erro(400, 'Informe o contrato ou comodato para pedir prorrogação.');
  }

  const r = await env.DB.prepare(`
    INSERT INTO prorrogacao_pedidos (contrato_id, comodato_id, cliente_id, dias, motivo, status, solicitado_por)
    VALUES (?,?,?,?,?,'pendente',?)
  `).bind(contratoId, comodatoId, clienteId, dias, motivo, u.id).run();
  await registrar(env, u.id, 'prorrogacao_pedida', contratoId ? `contrato #${contratoId}` : `comodato #${comodatoId}`, `+${dias}d (aguardando gestão)`, { motivo });
  return await env.DB.prepare(`SELECT * FROM prorrogacao_pedidos WHERE id = ?`).bind(r.meta.last_row_id).first();
}

export async function listarPedidosProrrogacao(env, u, q = null) {
  const status = q?.get('status') || 'pendente';
  const where = status === 'todos' ? '1=1' : 'p.status = ?';
  const bind = status === 'todos' ? [] : [status];
  return (await env.DB.prepare(`
    SELECT p.*, cl.nome cliente_nome, ct.codigo contrato_codigo, ct.data_devolucao,
      ci.codigo cilindro_codigo, us.nome solicitado_por_nome, ud.nome decidido_por_nome
    FROM prorrogacao_pedidos p
    LEFT JOIN clientes cl ON cl.id = p.cliente_id
    LEFT JOIN contratos ct ON ct.id = p.contrato_id
    LEFT JOIN comodatos k ON k.id = p.comodato_id
    LEFT JOIN cilindros ci ON ci.id = COALESCE(k.cilindro_id, ct.cilindro_id)
    LEFT JOIN usuarios us ON us.id = p.solicitado_por
    LEFT JOIN usuarios ud ON ud.id = p.decidido_por
    WHERE ${where}
    ORDER BY p.id DESC LIMIT 100
  `).bind(...bind).all()).results;
}

export async function decidirPedidoProrrogacao(env, u, id, b = {}, origin = '') {
  if (!u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `prorrogacao_pedido #${id}`, 'Tentativa de aprovar/recusar pedido de prorrogação sem permissão de gestão');
    throw new Erro(403, 'Só a gestão aprova ou recusa pedidos de prorrogação.');
  }
  const ped = await env.DB.prepare(`SELECT * FROM prorrogacao_pedidos WHERE id = ?`).bind(id).first();
  if (!ped) throw new Erro(404, 'Pedido de prorrogação não encontrado.');
  if (ped.status !== 'pendente') throw new Erro(409, `Este pedido já foi ${ped.status}.`);

  const decisao = String(b.decisao || '').trim();
  if (!['aprovado', 'recusado'].includes(decisao)) throw new Erro(400, 'Informe decisao: "aprovado" ou "recusado".');
  const motDec = String(b.motivo || '').trim();
  if (decisao === 'recusado' && motDec.length < 4) throw new Erro(400, 'Informe o motivo para recusar o pedido (mínimo 4 caracteres).');

  if (decisao === 'aprovado') {
    const motFinal = motDec ? `${ped.motivo} | Aprovação gestão: ${motDec}` : `${ped.motivo} (pedido #${ped.id} aprovado pela gestão)`;
    if (ped.contrato_id) {
      await renovar(env, u, ped.contrato_id, { dias: ped.dias, motivo: motFinal }, origin);
    } else if (ped.comodato_id) {
      await env.DB.batch([
        env.DB.prepare(`UPDATE comodatos SET prorrogacao_dias = prorrogacao_dias + ? WHERE id = ? AND status = 'aberto'`).bind(ped.dias, ped.comodato_id),
        env.DB.prepare(`INSERT INTO prorrogacoes (comodato_id, dias, motivo, usuario_id) VALUES (?,?,?,?)`).bind(ped.comodato_id, ped.dias, motFinal, u.id),
      ]);
    }
  }

  await env.DB.prepare(`UPDATE prorrogacao_pedidos SET status = ?, decidido_por = ?, decidido_em = datetime('now'), decisao_motivo = ? WHERE id = ?`)
    .bind(decisao, u.id, motDec || null, id).run();
  await registrar(env, u.id, `prorrogacao_${decisao}`, `pedido #${id}`, `+${ped.dias}d (${decisao})`, { motivo: motDec || ped.motivo });
  return { ok: true, id: Number(id), status: decisao };
}
