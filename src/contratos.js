// Central de Contratos do Play Balão OS:
// Unifica Comodato de Cilindros de Gás Hélio + Locação de Pegue e Monte, Arcos, Birutas, Torres e Estruturas.
// Ciclo completo: criar (manual, por orçamento ou por saída de cilindro) → enviar (WhatsApp/Webhook automático)
// → assinatura eletrônica com desenho (/contrato/:token) → renovar (com aditivo e histórico) → devolver & arquivar.

import { Erro, params } from './util.js';
import { tokenAleatorio, registrar, pode } from './acesso.js';
import { validarCpfCnpj, hojeBR, somarDias, diasEntre, num, round2, prazoComodato, ajustarFimDeSemana, prorrogacaoComodato, incrementoAtePrazo, formatarEnderecoCliente } from './regras.js';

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
    diaria_atraso: 100, // referência; o valor real vem do parâmetro "diaria" (Pricing)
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
    diaria_atraso: 100, // referência; o valor real vem do parâmetro "diaria" (Pricing)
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
    diaria_atraso: 100, // referência; o valor real vem do parâmetro "diaria" (Pricing)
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
    diaria_atraso: 100, // referência; o valor real vem do parâmetro "diaria" (Pricing)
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
  if (situacao !== 'arquivado') where.push(`NOT (ct.status = 'cancelado' AND ct.assinado_em IS NULL)`);
  if (situacao === 'arquivado') where.push(`ct.status IN ('arquivado','cancelado')`);
  // Rascunho excluído antes da assinatura fica no banco (histórico), mas só aparece no filtro de arquivados.
  if (situacao !== 'arquivado') where.push(`NOT (ct.status = 'cancelado' AND ct.assinado_em IS NULL AND COALESCE(ct.arquivado_motivo,'') = 'Excluído antes da assinatura')`);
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
  const assinaturas = (await conferirAssinaturas(env, id)).map((a) => ({ id: a.id, nome: a.nome, documento: a.documento, assinado_em: a.assinado_em, hash: a.hash, integra: a.integra }));
  return { contrato: enriquecer(c), eventos: evRes.results, cilindros: cilRes.results, assinaturas };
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

// O cliente declara que leu estas orientações: por isso elas fazem parte do texto assinado.
const ORIENTACOES_USO = `ORIENTAÇÕES DE USO E SEGURANÇA
- Não inale o gás hélio, nem por brincadeira: ele tira o oxigênio do corpo e pode matar.
- Use em local ventilado e mantenha crianças longe do cilindro.
- Deixe o cilindro sempre em pé e preso, para não tombar.
- Mantenha longe de fogo, calor e sol forte.
- Abra a válvula devagar e feche totalmente depois de usar.
- Não tente consertar, pintar, recarregar ou emprestar o cilindro.
- No transporte, leve em pé, preso, com a válvula fechada e o carro ventilado.
- Vazamento, queda ou dano: feche a válvula se for seguro, ventile o local, afaste as pessoas e ligue para a Play Balão: (41) 3376-9002.`;
const comOrientacoes = (texto, tipo) => (['cilindro', 'contrato_mae', 'locacao_cilindro'].includes(tipo) && !texto.includes('ORIENTAÇÕES DE USO E SEGURANÇA') ? `${texto}\n\n${ORIENTACOES_USO}` : texto);

async function modeloVigente(env, p, tipo) {
  const tipoMod = tipo === 'contrato_mae' ? 'cilindro' : tipo;
  const buscar = (t) => env.DB.prepare(`SELECT texto FROM contrato_modelos WHERE tipo = ? AND ativo = 1 AND validado_juridico = 1 ORDER BY versao DESC LIMIT 1`).bind(t).first('texto').catch(() => null);
  return (await buscar(tipoMod)) || (tipoMod !== 'cilindro' ? await buscar('cilindro') : null) || modeloPorTipo(p, tipoMod);
}

export async function criar(env, u, b, origin = '', opc = {}) {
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
  // 29/12/2026: todos os tipos de contrato de cilindro usam a diária vigente do Pricing (parâmetro "diaria"),
  // não um valor fixo no código. Só a gestão pode negociar diária, valores ou texto diferentes do modelo.
  // opc.sistema: o próprio sistema monta o contrato (separação, comodato, cotação) com valores do Pricing.
  if (!u?.gestao && !opc.sistema) {
    const tentou = ['diaria_atraso', 'valor_caucao', 'valor_reposicao', 'valor_locacao', 'texto'].filter((k) => b[k] !== undefined && b[k] !== null && String(b[k]).trim() !== '');
    if (tentou.length) {
      await registrar(env, u?.id, 'acesso_negado', 'contrato_novo', `Tentativa de alterar ${tentou.join(', ')} do contrato sem ser gestão`);
      throw new Erro(403, 'Diária, valores e texto do contrato seguem o modelo aprovado. Peça à gestão para negociar condição diferente.');
    }
  }
  const diariaAtraso = round2(num(b.diaria_atraso ?? p.diaria ?? preset.diaria_atraso ?? 100));
  const valorReposicao = round2(num(b.valor_reposicao ?? (itens.reduce((s, i) => s + i.valor_reposicao * i.qtd, 0) || preset.valor_reposicao || 0)));
  const codigo = await proximoCodigo(env);
  const token = b.token || tokenAleatorio(16);

  const texto = String(b.texto || '').trim() || montarTextoContrato(await modeloVigente(env, p, tipo), {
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

  const textoFinal = comOrientacoes(texto, tipo);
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
    valorLocacao, valorCaucao, diariaAtraso, valorReposicao, isMae, textoFinal, token, b.obs || null, u?.id || null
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
  if (clienteId) await ligarParadas(env, id, clienteId, isMae);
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
  }, origin, { sistema: true });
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
  }, origin, { sistema: !['diaria_atraso', 'valor_caucao', 'valor_reposicao', 'valor_locacao'].some((k) => b[k] != null && String(b[k]).trim() !== '') });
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
  const novoAceite = !!b.exigir_novo_aceite || valorExtra > 0; // cobrar a mais só com assinatura nova

  const aditivo = [
    '',
    `--- TERMO ADITIVO DE RENOVAÇÃO #${numRenov} (${dataBR(hojeBR())}) ---`,
    `Prazo anterior: ${dataBR(c.data_devolucao)} → Novo prazo de devolução: ${dataBR(novaData)} (+${diasAdd} dia(s)).`,
    valorExtra > 0 ? `Valor adicional da renovação: ${reais(valorExtra)}.` : null,
    `Motivo/Observação: ${motivo}.`,
    'Permanecem inalteradas todas as demais cláusulas do contrato original.',
  ].filter(Boolean).join('\n');

  const novoTexto = `${c.texto}\n${aditivo}`;
  const novoStatus = novoAceite ? 'aguardando_assinatura' : (c.assinado_em ? 'ativo' : 'aguardando_assinatura');

  const ops = [
    env.DB.prepare(`
      UPDATE contratos
      SET data_devolucao = ?, renovacoes = ?, valor_locacao = valor_locacao + ?, texto = ?,
          status = ?, assinado_em = CASE WHEN ? = 1 THEN NULL ELSE assinado_em END,
          aberto_em = CASE WHEN ? = 1 THEN NULL ELSE aberto_em END,
          arquivado_em = NULL, devolvido_em = NULL, atualizado_em = datetime('now')
      WHERE id = ?
    `).bind(novaData, numRenov, valorExtra, novoTexto, novoStatus, novoAceite ? 1 : 0, novoAceite ? 1 : 0, id),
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
    // O comodato passa a vencer exatamente no novo prazo do contrato (sem diferença de fim de semana)
    const k = await env.DB.prepare(`SELECT entregue_em, dias_livres, prorrogacao_dias FROM comodatos WHERE id = ? AND status = 'aberto'`).bind(cid).first();
    if (!k) continue;
    const inc = incrementoAtePrazo(k, novaData);
    if (inc <= 0) continue;
    ops.push(
      env.DB.prepare(`UPDATE comodatos SET prorrogacao_dias = prorrogacao_dias + ? WHERE id = ? AND status = 'aberto'`).bind(inc, cid),
      env.DB.prepare(`INSERT INTO prorrogacoes (comodato_id, dias, motivo, usuario_id) VALUES (?,?,?,?)`).bind(cid, inc, motivo, u.id),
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
  if (!u.gestao && !pode(u, 'contratos')) throw new Erro(403, 'Sem permissão para excluir contrato.');
  const c = await env.DB.prepare(`SELECT * FROM contratos WHERE id = ?`).bind(id).first();
  if (!c) throw new Erro(404, 'Contrato não encontrado.');
  if (c.assinado_em && c.status !== 'cancelado') throw new Erro(409, 'Contrato já assinado pelo cliente não pode ser apagado — use Arquivar ou Cancelar.');
  if (c.comodato_id) throw new Erro(409, 'Contrato vinculado a comodato de cilindro deve ser encerrado pela devolução do cilindro.');
  if (c.status === 'cancelado') return { ok: true };
  // Nada se apaga: sai das listas e o histórico fica.
  await env.DB.batch([
    env.DB.prepare(`UPDATE contratos SET status = 'cancelado', arquivado_em = datetime('now'), arquivado_por = ?, arquivado_motivo = 'Excluído antes da assinatura', atualizado_em = datetime('now') WHERE id = ?`).bind(u.id, id),
    env.DB.prepare(`UPDATE cilindros SET contrato_ativo_id = NULL WHERE contrato_ativo_id = ?`).bind(id),
    env.DB.prepare(`UPDATE rotas_paradas SET contrato_id = NULL WHERE contrato_id = ? AND status NOT IN ('concluido','cancelado')`).bind(id),
  ]);
  await registrarEvento(env, id, 'cancelado', 'Excluído antes da assinatura', u.id);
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
      await registrarEvento(env, contratoId, 'envio_auto', `Erro no disparo automático: ${erro}`, usuarioId);
      return { ok: false, erro };
    }
    await env.DB.prepare(`UPDATE contratos SET enviado_em = datetime('now'), enviado_via = 'webhook', atualizado_em = datetime('now') WHERE id = ?`).bind(contratoId).run();
    await registrarEvento(env, contratoId, 'envio_auto', `Enviado automaticamente via webhook (${evento})`, usuarioId);
    return { ok: true };
  } catch (e) {
    const erro = e?.message || 'Erro de conexão';
    await registrarEvento(env, contratoId, 'envio_auto', `Erro no disparo automático: ${erro}`, usuarioId);
    return { ok: false, erro };
  }
}

const CAMPOS_COBERTURA = `ct.id, ct.codigo, ct.contrato_mae, ct.assinado_em, ct.aceite_entrega_tecnica, ct.data_retirada, ct.data_devolucao, ct.diaria_atraso`;

// Um contrato só libera um cilindro se foi assinado, está aberto e cita aquele cilindro. O contrato-mãe em vigor cobre todos.
export async function buscarContratoAssinadoCliente(env, clienteId, contratoId = null, cilindroId = null, naData = hojeBR()) {
  if (!clienteId || !cilindroId) return null;
  return env.DB.prepare(`
    SELECT ${CAMPOS_COBERTURA} FROM contratos ct
    WHERE ct.cliente_id = ? AND ct.assinado_em IS NOT NULL AND ct.status NOT IN ('arquivado','cancelado') AND ct.data_devolucao >= ?
      AND (ct.contrato_mae = 1 OR ct.tipo = 'contrato_mae'
        OR EXISTS (SELECT 1 FROM contrato_cilindros cc WHERE cc.contrato_id = ct.id AND cc.cilindro_id = ? AND cc.papel = 'ativo'))
    ORDER BY (ct.id = ?) DESC, ct.contrato_mae ASC, ct.id DESC LIMIT 1
  `).bind(Number(clienteId), naData, Number(cilindroId), Number(contratoId) || 0).first();
}

// O mesmo critério, para as listas: só mostra "assinado" quando o contrato vale para o cilindro separado.
export const sqlContratoDaSaida = (r) => `CASE WHEN ct.assinado_em IS NOT NULL AND ct.status NOT IN ('arquivado','cancelado') AND (${r}.status = 'concluido' OR (ct.data_devolucao >= date('now','-3 hours')
        AND (ct.contrato_mae = 1 OR EXISTS (SELECT 1 FROM contrato_cilindros cc WHERE cc.contrato_id = ct.id AND cc.cilindro_id = ${r}.cilindro_entrega_id AND cc.papel = 'ativo')))) THEN ct.assinado_em END contrato_assinado_em`;

// Liga o contrato às saídas que ele cobre, e só a elas.
async function ligarParadas(env, contratoId, clienteId, ehMae) {
  await env.DB.prepare(`
    UPDATE rotas_paradas SET contrato_id = ?
    WHERE cliente_id = ? AND tipo IN ('entrega','troca') AND status NOT IN ('concluido','cancelado')
      AND (cilindro_entrega_id IN (SELECT cilindro_id FROM contrato_cilindros WHERE contrato_id = ? AND papel = 'ativo') ${ehMae ? 'OR contrato_id IS NULL' : ''})
  `).bind(contratoId, clienteId, contratoId).run();
}

// Situação do contrato de uma saída. Com gerar = true, faz ou atualiza o contrato com os cilindros já separados do pedido.
export async function contratoDaSaida(env, u, paradaId, { gerar = false, origin = '' } = {}) {
  const x = await env.DB.prepare(`
    SELECT r.*, o.numero os_numero, COALESCE(o.escopo,'gas') escopo, c.codigo cil_codigo, c.propriedade, cl.nome cliente_nome, cl.documento cliente_doc, COALESCE(cl.whatsapp, cl.telefone) cliente_tel
    FROM rotas_paradas r JOIN clientes cl ON cl.id = r.cliente_id LEFT JOIN ordens_servico o ON o.id = r.os_id LEFT JOIN cilindros c ON c.id = r.cilindro_entrega_id
    WHERE r.id = ?
  `).bind(Number(paradaId)).first();
  if (!x) throw new Erro(404, 'Entrega não encontrada.');
  const base = { parada_id: x.id, os_numero: x.os_numero, cliente_id: x.cliente_id, cliente_nome: x.cliente_nome, cliente_telefone: x.cliente_tel || '', cilindro: x.cil_codigo || null };
  if (!['entrega', 'troca'].includes(x.tipo) || x.escopo === 'decoracao') return { ...base, situacao: 'nao_precisa' };

  const pedido = String(x.pedido_gestor || '').trim();
  // Cada prazo tem o seu contrato: no mesmo pedido, a troca livre e o de 30 dias não se misturam.
  const prazoSaida = x.prazo || '';
  const irmas = (await env.DB.prepare(`
    SELECT r.id, r.capacidade_solicitada, r.data_programada, r.regulador, r.contrato_id, r.endereco, r.bairro, r.municipio, o.numero os_numero, c.id cil_id, c.codigo, c.numero_gravado, c.propriedade, t.nome tipo_nome, t.m3
    FROM rotas_paradas r LEFT JOIN ordens_servico o ON o.id = r.os_id LEFT JOIN cilindros c ON c.id = r.cilindro_entrega_id LEFT JOIN cilindro_tipos t ON t.codigo = c.tipo
    WHERE r.cliente_id = ? AND r.tipo IN ('entrega','troca') AND COALESCE(o.escopo,'gas') != 'decoracao' AND r.status NOT IN ('concluido','cancelado')
      AND (r.id = ? OR (? != '' AND upper(trim(COALESCE(r.pedido_gestor,''))) = upper(?))) AND COALESCE(r.prazo,'') = ?
    ORDER BY r.id
  `).bind(x.cliente_id, x.id, pedido, pedido, prazoSaida).all()).results;
  base.faltam_separar = irmas.filter((i) => !i.cil_id).map((i) => ({ parada_id: i.id, os_numero: i.os_numero, tamanho: i.capacidade_solicitada }));
  if (!x.cilindro_entrega_id) return { ...base, situacao: 'sem_cilindro' };
  if (x.propriedade !== 'play') return { ...base, situacao: 'nao_precisa' };

  const ver = (c, situacao) => ({ ...base, situacao, contrato: { id: c.id, codigo: c.codigo, token: c.token, contrato_mae: !!c.contrato_mae, assinado_em: c.assinado_em, enviado_em: c.enviado_em } });
  const cobre = await buscarContratoAssinadoCliente(env, x.cliente_id, x.contrato_id, x.cilindro_entrega_id);
  if (cobre) {
    if (Number(x.contrato_id) !== cobre.id) await env.DB.prepare(`UPDATE rotas_paradas SET contrato_id = ? WHERE id = ?`).bind(cobre.id, x.id).run();
    return ver(await env.DB.prepare(`SELECT * FROM contratos WHERE id = ?`).bind(cobre.id).first(), 'assinado');
  }

  const grupo = [];
  for (const i of irmas) {
    if (i.cil_id && i.propriedade === 'play' && !(await buscarContratoAssinadoCliente(env, x.cliente_id, i.contrato_id, i.cil_id))) grupo.push(i);
  }
  const ids = grupo.map((i) => i.cil_id);
  const marcas = ids.map(() => '?').join(',');
  let aberto = await env.DB.prepare(`
    SELECT ct.* FROM contratos ct
    WHERE ct.cliente_id = ? AND ct.tipo = 'cilindro' AND ct.contrato_mae = 0 AND ct.assinado_em IS NULL AND ct.status = 'aguardando_assinatura' AND ct.comodato_id IS NULL
      AND (EXISTS (SELECT 1 FROM contrato_cilindros cc WHERE cc.contrato_id = ct.id AND cc.papel = 'ativo' AND cc.cilindro_id IN (${marcas})) OR (? != '' AND upper(trim(COALESCE(ct.pedido_olist,''))) = upper(?)))
      AND NOT EXISTS (SELECT 1 FROM contrato_cilindros c2 JOIN rotas_paradas r2 ON r2.cilindro_entrega_id = c2.cilindro_id AND r2.status NOT IN ('concluido','cancelado')
        WHERE c2.contrato_id = ct.id AND c2.papel = 'ativo' AND COALESCE(r2.prazo,'') != ?)
    ORDER BY ct.id DESC LIMIT 1
  `).bind(x.cliente_id, ...ids, pedido, pedido, prazoSaida).first();
  if (!gerar) return aberto ? ver(aberto, 'aguardando') : { ...base, situacao: 'sem_contrato' };
  if (!validarCpfCnpj(x.cliente_doc)) return { ...base, situacao: 'falta_documento' };

  const p = await params(env);
  const itens = grupo.flatMap((i) => [
    { codigo: i.codigo, nome: `Cilindro de gás hélio ${i.codigo}, ${String(num(i.m3)).replace('.', ',')} m³ (${i.tipo_nome})${i.numero_gravado ? `, nº de série ${i.numero_gravado}` : ''}`, qtd: 1, valor_locacao: 0, valor_reposicao: num(p.reposicao_cilindro ?? 2500) },
    ...(i.regulador ? [{ codigo: 'REG', nome: `Regulador de pressão do cilindro ${i.codigo}`, qtd: 1, valor_locacao: 0, valor_reposicao: num(p.reposicao_regulador ?? 500) }] : []),
  ]);
  const hoje = hojeBR();
  const datas = grupo.map((i) => String(i.data_programada || hoje).slice(0, 10)).sort();
  const retirada = datas.at(-1) > hoje ? datas.at(-1) : hoje;
  const devolucao = prazoComodato({ entregue_em: retirada, dias_livres: num(x.prazo_dias ?? p.dias_livres ?? 5), prorrogacao_dias: 0 });
  const titulo = `Comodato: ${grupo.map((i) => i.codigo).join(', ')}`;
  const reposicao = round2(itens.reduce((t, i) => t + i.valor_reposicao, 0));
  if (!aberto) {
    const r = await criar(env, u, {
      tipo: 'cilindro', cliente_id: x.cliente_id, cliente_telefone: x.cliente_tel, pedido_olist: pedido || null, titulo, itens, cilindro_ids: ids,
      cilindro_codigo: grupo.map((i) => i.codigo).join(', '), data_retirada: retirada, data_devolucao: devolucao, valor_reposicao: reposicao,
    }, origin, { sistema: true });
    return ver(r.contrato, 'aguardando');
  }
  // Ainda sem assinatura: o mesmo link passa a mostrar os cilindros certos.
  const cl = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(x.cliente_id).first();
  const texto = comOrientacoes(montarTextoContrato(await modeloVigente(env, p, 'cilindro'), {
    codigo: aberto.codigo, tipo: 'cilindro', cliente_nome: cl.nome, cliente_doc: cl.documento, cliente_telefone: x.cliente_tel, pedido_olist: pedido || null, titulo,
    cilindro_codigo: grupo.map((i) => i.codigo).join(', '), itens, endereco_evento: aberto.endereco_evento || formatarEnderecoCliente(cl) || null,
    data_retirada: retirada, data_devolucao: devolucao, diaria_atraso: num(p.diaria), valor_reposicao: reposicao,
  }), 'cilindro');
  if (texto !== aberto.texto) {
    const antes = (await env.DB.prepare(`SELECT cilindro_id FROM contrato_cilindros WHERE contrato_id = ?`).bind(aberto.id).all()).results.map((r) => r.cilindro_id);
    const upd = await env.DB.prepare(`
      UPDATE contratos SET cliente_nome = ?, cliente_doc = ?, cliente_telefone = ?, pedido_olist = ?, titulo = ?, itens_json = ?, texto = ?, data_retirada = ?, data_devolucao = ?, diaria_atraso = ?, valor_reposicao = ?, enviado_em = NULL, atualizado_em = datetime('now')
      WHERE id = ? AND assinado_em IS NULL
    `).bind(cl.nome, cl.documento, x.cliente_tel, pedido || null, titulo, JSON.stringify(normalizarItens(itens)), texto, retirada, devolucao, num(p.diaria), reposicao, aberto.id).run();
    if (upd.meta.changes !== 1) return contratoDaSaida(env, u, paradaId, { gerar, origin });
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM contrato_cilindros WHERE contrato_id = ?`).bind(aberto.id),
      ...ids.map((c) => env.DB.prepare(`INSERT INTO contrato_cilindros (contrato_id, cilindro_id, papel) VALUES (?, ?, 'ativo')`).bind(aberto.id, c)),
      ...ids.map((c) => env.DB.prepare(`UPDATE cilindros SET contrato_ativo_id = ? WHERE id = ?`).bind(aberto.id, c)),
      ...antes.filter((c) => !ids.includes(c)).map((c) => env.DB.prepare(`UPDATE cilindros SET contrato_ativo_id = NULL WHERE id = ? AND contrato_ativo_id = ?`).bind(c, aberto.id)),
    ]);
    await registrarEvento(env, aberto.id, 'atualizado', `Contrato atualizado antes da assinatura: ${grupo.map((i) => i.codigo).join(', ')}`, u?.id || null);
  }
  await ligarParadas(env, aberto.id, x.cliente_id, 0);
  return ver(await env.DB.prepare(`SELECT * FROM contratos WHERE id = ?`).bind(aberto.id).first(), 'aguardando');
}

// A entrega não aconteceu: o cilindro sai do contrato. Se não sobrou nenhum, o contrato é cancelado e o histórico fica.
export async function soltarCilindroDaSaida(env, u, clienteId, cilindroId, motivo) {
  const rows = (await env.DB.prepare(`SELECT cc.contrato_id id, ct.codigo FROM contrato_cilindros cc JOIN contratos ct ON ct.id = cc.contrato_id
    WHERE cc.cilindro_id = ? AND cc.papel = 'ativo' AND ct.cliente_id = ? AND ct.contrato_mae = 0 AND ct.status NOT IN ('arquivado','cancelado')`).bind(cilindroId, clienteId).all()).results;
  for (const r of rows) {
    await env.DB.batch([
      env.DB.prepare(`UPDATE contrato_cilindros SET papel = 'nao_entregue', obs = ? WHERE contrato_id = ? AND cilindro_id = ? AND papel = 'ativo'`).bind(motivo, r.id, cilindroId),
      env.DB.prepare(`UPDATE cilindros SET contrato_ativo_id = NULL WHERE id = ? AND contrato_ativo_id = ?`).bind(cilindroId, r.id),
    ]);
    const n = await env.DB.prepare(`SELECT count(*) n FROM contrato_cilindros WHERE contrato_id = ? AND papel != 'nao_entregue'`).bind(r.id).first('n');
    if (!n) await env.DB.prepare(`UPDATE contratos SET status = 'cancelado', arquivado_em = datetime('now'), arquivado_motivo = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(motivo, r.id).run();
    await registrarEvento(env, r.id, n ? 'atualizado' : 'cancelado', motivo, u?.id || null);
  }
}

async function sha256Hex(texto) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(texto || '')));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// O código cobre tudo que prova a assinatura, inclusive o desenho.
const hashAssinatura = (a) => sha256Hex([a.codigo, a.texto, a.nome, a.documento, a.assinado_em, a.ip || '', a.dispositivo || '', a.assinatura_img, ...(a.evidencias ? [a.evidencias] : [])].join('|'));

export const DECLARACAO_ASSINATURA = 'Li e concordo com todas as cláusulas. Aceito assinar por meio eletrônico, com o mesmo valor da assinatura em papel (MP 2.200-2/2001, art. 10, § 2º), e estou ciente de que nome, CPF/CNPJ, localização (se permitida), data, hora, IP e aparelho ficam guardados como prova deste contrato.';
const lerEvidencias = (a) => { try { return a?.evidencias ? JSON.parse(a.evidencias) : null; } catch { return null; } };

export async function conferirAssinaturas(env, contratoId) {
  const codigo = await env.DB.prepare(`SELECT codigo FROM contratos WHERE id = ?`).bind(Number(contratoId)).first('codigo');
  const rows = (await env.DB.prepare(`SELECT * FROM contrato_assinaturas WHERE contrato_id = ? ORDER BY id DESC`).bind(Number(contratoId)).all()).results;
  return Promise.all(rows.map(async (a) => ({ ...a, integra: (await hashAssinatura({ ...a, codigo })) === a.hash })));
}

const horaBrasilia = (t) => new Date(`${String(t).replace(' ', 'T')}Z`).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });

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

// Localização e telefone de quem assinou: dado pessoal, só para a gestão.
export async function evidencias(env, u, id) {
  const lista = (await conferirAssinaturas(env, id)).map((a) => ({ id: a.id, nome: a.nome, assinado_em: a.assinado_em, integra: a.integra, evidencias: lerEvidencias(a) }));
  await registrarEvento(env, id, 'provas_consultadas', 'Localização e envio da assinatura consultados', u.id);
  return { assinaturas: lista };
}

// Primeira abertura pelo cliente (a da equipe logada não conta).
export async function marcarAbertura(env, token, ip, userAgent = '') {
  if (/WhatsApp\/|facebookexternalhit|bot\b/i.test(userAgent)) return; // prévia do link, não é o cliente
  const c = await env.DB.prepare(`UPDATE contratos SET aberto_em = datetime('now') WHERE token = ? AND aberto_em IS NULL AND assinado_em IS NULL RETURNING id`).bind(token).first();
  if (c) await registrarEvento(env, c.id, 'aberto', `Contrato aberto pelo cliente · IP ${ip || 'local'} · ${resumoDispositivo(userAgent)}`, null);
}

// Aceite eletrônico público do cliente (/contrato/:token). `equipe`: usuário logado no aparelho usado para assinar.
export async function aceitarPublico(env, token, b, ip, userAgent = '', equipe = null) {
  const c = await env.DB.prepare(`SELECT * FROM contratos WHERE token = ?`).bind(token).first();
  if (!c) throw new Erro(404, 'Contrato não encontrado.');
  if (['cancelado', 'arquivado'].includes(c.status)) throw new Erro(400, 'Este contrato foi encerrado. Peça um novo link à Play Balão.');
  if (c.assinado_em) return { ok: true, ja: true, hash: c.assinado_hash || null };
  if (!b.versao || b.versao !== await sha256Hex(c.texto)) throw new Erro(409, 'O contrato foi atualizado depois que esta página abriu. Recarregue, leia de novo e assine.');
  const nome = String(b.nome || '').trim();
  const doc = String(b.documento || '').trim();
  if (nome.length < 3 || !b.aceito) throw new Erro(400, 'Informe seu nome completo e marque que concorda com os termos.');
  if (!validarCpfCnpj(doc)) throw new Erro(400, 'Confira o CPF ou CNPJ de quem assina.');
  if (!b.aceite_entrega_tecnica) throw new Erro(400, 'Marque que leu o manual de uso e as orientações de segurança.');
  const assinaturaImg = typeof b.assinatura_img === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]{20,}$/.test(b.assinatura_img) && b.assinatura_img.length <= 180000 ? b.assinatura_img : null;
  if (!assinaturaImg) throw new Erro(400, 'Assine com o dedo no quadro antes de confirmar.');
  const g = b.geo && typeof b.geo === 'object' ? b.geo : {};
  const geoOk = [g.lat, g.lng].every((v) => typeof v === 'number' && Number.isFinite(v)) && Math.abs(g.lat) <= 90 && Math.abs(g.lng) <= 180;
  const evid = JSON.stringify({
    declaracao: DECLARACAO_ASSINATURA,
    localizacao: geoOk ? { lat: g.lat, lng: g.lng, precisao_m: Math.round(Number(g.precisao) || 0) } : null,
    enviado_em: c.enviado_em || null, enviado_via: c.enviado_via || null, telefone: c.cliente_telefone || null,
    aberto_em: c.aberto_em || null,
    aparelho_da_equipe: equipe ? equipe.nome : null,
  });

  const assinadoEm = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const uaLimpo = String(userAgent || '').trim().slice(0, 240) || null;
  const hashIntegridade = await hashAssinatura({ codigo: c.codigo, texto: c.texto, nome, documento: doc, assinado_em: assinadoEm, ip, dispositivo: uaLimpo, assinatura_img: assinaturaImg, evidencias: evid });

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
  ops.push(env.DB.prepare(`INSERT INTO contrato_assinaturas (contrato_id, texto, nome, documento, ip, dispositivo, assinatura_img, hash, assinado_em, evidencias) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .bind(c.id, c.texto, nome, doc, ip || null, uaLimpo, assinaturaImg, hashIntegridade, assinadoEm, evid));
  await env.DB.batch(ops);
  if (c.cliente_id) await ligarParadas(env, c.id, c.cliente_id, c.contrato_mae);
  // Destravamento automático p/ Wagner: se havia OS mista/gás com produção já pronta aguardando assinatura deste contrato, libera agora!
  if (c.cliente_id) {
    try {
      const travadas = (await env.DB.prepare(`
        SELECT r.id parada_id, r.motorista_id, r.cilindro_entrega_id, o.numero os_numero, p.id prod_id
        FROM rotas_paradas r
        JOIN ordens_servico o ON o.id = r.os_id
        JOIN os_producao p ON p.os_id = o.id
        WHERE r.cliente_id = ?
          AND r.contrato_id = ?
          AND r.status = 'aguardando_producao'
          AND p.status_separacao = 'concluido'
          AND p.status_montagem = 'concluido'
          AND p.status_personalizacao IN ('nao_aplica','concluido')
      `).bind(c.cliente_id, c.id).all()).results || [];
      for (const t of travadas) {
        if (t.cilindro_entrega_id) {
          const novoSt = (t.motorista_id || t.cilindro_entrega_id) ? 'programado' : 'pendente';
          await env.DB.batch([
            env.DB.prepare(`UPDATE rotas_paradas SET status = ?, contrato_id = ? WHERE id = ?`).bind(novoSt, c.id, t.parada_id),
            env.DB.prepare(`UPDATE os_producao SET bloqueio_expedicao = NULL, atualizado_em = datetime('now') WHERE id = ?`).bind(t.prod_id),
          ]);
          await registrar(env, null, 'producao_para_expedicao', t.os_numero, `Destravado automaticamente para o Wagner após assinatura do contrato ${c.codigo}`);
        } else {
          await env.DB.prepare(`UPDATE os_producao SET bloqueio_expedicao = 'Falta vincular cilindro cheio (Álvaro)', atualizado_em = datetime('now') WHERE id = ?`).bind(t.prod_id).run();
        }
      }
    } catch {}
  }
  // Pedido único: fecha a tarefa de contrato e libera a entrega dos pedidos deste cliente.
  if (c.cliente_id) await (await import('./tarefas.js')).contratoAssinado(env, c.cliente_id);
  await registrarEvento(env, c.id, 'assinado', `Assinado eletronicamente por ${nome}${doc ? ` (${doc})` : ''} · manual de uso e segurança aceitos${geoOk ? ' · localização' : ''}${equipe ? ` · no aparelho de ${equipe.nome}` : ''} · IP ${ip || 'local'} · SHA-256 ${hashIntegridade.slice(0, 16)}…`, null);
  await registrar(env, null, 'contrato_assinado', c.codigo, nome);
  return { ok: true, hash: hashIntegridade };
}

// Página pública do contrato com assinatura desenhada no dedo/mouse e impressão PDF limpa.
export async function paginaPublica(env, token, origin = '') {
  const c = await env.DB.prepare(`
    SELECT ct.*, ci.codigo cilindro_codigo, ci.tipo cilindro_tipo
    FROM contratos ct LEFT JOIN cilindros ci ON ci.id = ct.cilindro_id
    WHERE ct.token = ?
  `).bind(token).first();
  if (!c) return null;
  const ultimaAss = c.assinado_em ? (await conferirAssinaturas(env, c.id))[0] : null;
  const ev = lerEvidencias(ultimaAss);
  const versao = await sha256Hex(c.texto);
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
          <div><span>Data e hora (Brasília)</span><b>${esc(horaBrasilia(c.assinado_em))}</b></div>
          <div><span>Endereço IP</span><b>${esc(c.assinado_ip || '—')}</b></div>
          <div><span>Dispositivo / Navegador</span><b>${esc(resumoDispositivo(c.assinado_ua))}</b></div>
          <div><span>Aceites obrigatórios</span><b>Cláusulas${c.aceite_entrega_tecnica ? ' + Manual e segurança ✓' : ' ✓'}</b></div>
          ${ev ? `<div><span>Localização</span><b>${ev.localizacao ? 'Registrada (acesso restrito)' : 'Não autorizada pelo signatário'}</b></div>
          <div><span>Link enviado</span><b>${ev.enviado_em ? `${esc(horaBrasilia(ev.enviado_em))}${ev.telefone ? ` · telefone final ${esc(String(ev.telefone).replace(/\D/g, '').slice(-4))}` : ''}` : 'Assinado sem envio registrado'}</b></div>
          <div><span>${ev.aparelho_da_equipe ? 'Assinado na presença de' : 'Contrato aberto em'}</span><b>${esc(ev.aparelho_da_equipe || (ev.aberto_em ? horaBrasilia(ev.aberto_em) : '—'))}</b></div>` : ''}
        </div>
        ${c.assinado_hash ? `<div class="hash-box"><span>Código de integridade (SHA-256)</span><code>${esc(c.assinado_hash)}</code>${ultimaAss ? `<div style="margin-top:6px;font-weight:700;color:${ultimaAss.integra ? '#0a7a43' : '#b42318'}">${ultimaAss.integra ? 'Conferido agora: texto, dados e assinatura não foram alterados.' : 'Atenção: o registro não confere com o código.'}</div>` : ''}</div>` : ''}
        ${ev ? `<div class="meta"><b>Declaração aceita:</b> ${esc(ev.declaracao)}</div>` : ''}
        <div class="meta" style="word-break:break-all"><b>Conferir a autenticidade:</b> ${esc(`${origin}/contrato/${token}`)}</div>
        ${c.assinado_ua ? `<div class="meta" style="font-size:11px;margin-top:6px;word-break:break-all">Agente: ${esc(c.assinado_ua)}</div>` : ''}
        ${c.renovacoes ? `<div class="meta">${c.renovacoes} renovação(ões) registrada(s) no histórico contratual.</div>` : ''}
        ${c.assinatura_img ? `<img class="assinatura-img" src="${esc(c.assinatura_img)}" alt="Assinatura">` : ''}
        <button class="btn sec" onclick="window.print()">Salvar em PDF / Imprimir</button>
      </div>`
    : `<form id="f" class="card form-box">
        <h2>Assinatura eletrônica do cliente</h2>
        <label>Nome completo<input name="nome" required minlength="3" autocomplete="name" value="${esc(c.cliente_nome)}"></label>
        <label>CPF ou CNPJ de quem assina<input name="documento" required inputmode="numeric" placeholder="000.000.000-00" value="${esc(c.cliente_doc || '')}"></label>
        <div class="sig-wrap">
          <div class="sig-head"><span>Assine com o dedo no quadro</span><button type="button" class="link-btn" id="limpar">Limpar</button></div>
          <canvas id="sig" width="560" height="150"></canvas>
        </div>
        <label class="chk"><input type="checkbox" name="aceito" required> ${esc(DECLARACAO_ASSINATURA)}</label>
        <label class="chk"><input type="checkbox" name="aceite_entrega_tecnica" required> Li o manual de uso e as orientações de segurança acima.</label>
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
        const msg = (t) => { document.getElementById('msg').textContent = t; };
        let geo = null;
        const pegarLocal = () => new Promise((ok) => {
          if (!navigator.geolocation) return ok(null);
          const fim = setTimeout(() => ok(null), 12000);
          navigator.geolocation.getCurrentPosition((p) => { clearTimeout(fim); ok({ lat: p.coords.latitude, lng: p.coords.longitude, precisao: p.coords.accuracy }); }, () => { clearTimeout(fim); ok(null); }, { enableHighAccuracy: true, timeout: 10000 });
        });
        document.getElementById('f').onsubmit = async (e) => {
          e.preventDefault();
          if (!riscou) { document.getElementById('msg').textContent = 'Assine com o dedo no quadro.'; return; }
          const f = e.target, bt = f.querySelector('button.btn');
          bt.disabled = true; bt.textContent = 'Registrando assinatura...';
          if (!geo) geo = await pegarLocal();
          const body = { versao: '${versao}', nome: f.nome.value, documento: f.documento.value, aceito: f.aceito.checked, aceite_entrega_tecnica: f.aceite_entrega_tecnica.checked, assinatura_img: cv.toDataURL('image/png'), geo };
          let r = null, j = {};
          try { r = await fetch(location.pathname, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-PB': '1' }, body: JSON.stringify(body) }); j = await r.json(); } catch { j = { erro: 'Sem conexão. Tente de novo: seus dados continuam aqui.' }; }
          if (r?.ok) location.reload();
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
    @media(max-width:560px){table.chk-tbl th:nth-child(1),table.chk-tbl td:nth-child(1),table.chk-tbl th:nth-child(n+5),table.chk-tbl td:nth-child(n+5){display:none}}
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
    @media print{body{background:#fff}header{background:#fff;color:#000;border:1px solid #ccc}.btn,form{display:none}.card,.kv{border:1px solid #ddd}}
  </style></head><body><main>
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

  const jaPedido = await env.DB.prepare(`SELECT id FROM prorrogacao_pedidos WHERE status = 'pendente' AND ((? IS NOT NULL AND comodato_id = ?) OR (? IS NULL AND contrato_id = ?)) LIMIT 1`)
    .bind(comodatoId, comodatoId, comodatoId, contratoId).first();
  if (jaPedido) throw new Erro(409, 'Já existe um pedido de renovação esperando a gestão.');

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
      const k = await env.DB.prepare(`SELECT entregue_em, dias_livres, prorrogacao_dias FROM comodatos WHERE id = ? AND status = 'aberto'`).bind(ped.comodato_id).first();
      const inc = k ? prorrogacaoComodato(k, ped.dias).incremento : 0;
      await env.DB.batch([
        env.DB.prepare(`UPDATE comodatos SET prorrogacao_dias = prorrogacao_dias + ? WHERE id = ? AND status = 'aberto'`).bind(inc, ped.comodato_id),
        env.DB.prepare(`INSERT INTO prorrogacoes (comodato_id, dias, motivo, usuario_id) VALUES (?,?,?,?)`).bind(ped.comodato_id, inc, motFinal, u.id),
      ]);
    }
  }

  await env.DB.prepare(`UPDATE prorrogacao_pedidos SET status = ?, decidido_por = ?, decidido_em = datetime('now'), decisao_motivo = ? WHERE id = ?`)
    .bind(decisao, u.id, motDec || null, id).run();
  await registrar(env, u.id, `prorrogacao_${decisao}`, `pedido #${id}`, `+${ped.dias}d (${decisao})`, { motivo: motDec || ped.motivo });
  return { ok: true, id: Number(id), status: decisao };
}
