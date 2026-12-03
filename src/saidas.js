// Saídas de cilindro para cliente: pedido → separação → termo → entrega/retirada → na rua → retorno.
// Prazo, renovação, cobrança das diárias, pagamento, desconto e cilindro não devolvido.
import { Erro, params, limpo, gravar, stmtChave } from './util.js';
import { exigir, pode, stmtAuditoria, tokenAleatorio } from './acesso.js';
import {
  agoraBR, hojeBR, dataDe, dataCurta, num, round2, round3, contaSaida, limitePrevisto, novoLimite, textoTermo,
  resumoTamanhos, pressaoValida, nivelGas, pctGas, situacaoTeste, docLimpo, docValido, docFormatado,
  linkWhats, msgTermo, msgCobranca, msgLembrete, brl, ROTULO_SITUACAO,
} from './regras.js';
import { tipos, mapaTipos, acharCilindro, acharVarios, normalizarCodigo, stmtEvento, medir } from './comum.js';

const FORMAS = ['pix', 'dinheiro', 'cartao', 'boleto', 'transferencia'];
const TRAVAS = [
  [/saida_itens_cilindro_ativo|UNIQUE constraint failed: saida_itens\.cilindro_id/, 'Este cilindro acabou de ser separado em outra saída.'],
  [/CHECK constraint failed/, 'O cilindro mudou de lugar enquanto você registrava. Atualize a tela e tente de novo.'],
];

const fmtData = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');
const moeda = (v) => num(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---------------------------------------------------------------- leitura
async function carregar(env, where, vals, limite = 300) {
  const sub = `SELECT s.id FROM saidas s JOIN clientes c ON c.id = s.cliente_id WHERE ${where} ORDER BY s.id DESC LIMIT ${limite}`;
  const [sds, its, rens, lans] = await env.DB.batch([
    env.DB.prepare(`SELECT s.*, c.nome cliente_nome, c.telefone cliente_telefone, c.documento cliente_documento, c.tipo cliente_tipo,
        COALESCE(c.bloqueado, 0) cliente_bloqueado, c.endereco cliente_endereco, c.bairro cliente_bairro, c.cidade cliente_cidade
      FROM saidas s JOIN clientes c ON c.id = s.cliente_id WHERE s.id IN (${sub}) ORDER BY s.id DESC`).bind(...vals),
    env.DB.prepare(`SELECT i.*, f.codigo, f.gas_m3, f.pressao, f.numero_gravado, f.onde cil_onde FROM saida_itens i LEFT JOIN frota f ON f.id = i.cilindro_id
      WHERE i.saida_id IN (${sub}) ORDER BY i.id`).bind(...vals),
    env.DB.prepare(`SELECT r.*, u.nome usuario_nome FROM renovacoes r LEFT JOIN usuarios u ON u.id = r.usuario_id WHERE r.saida_id IN (${sub}) ORDER BY r.id`).bind(...vals),
    env.DB.prepare(`SELECT l.*, u.nome usuario_nome FROM lancamentos l LEFT JOIN usuarios u ON u.id = l.usuario_id WHERE l.saida_id IN (${sub}) ORDER BY l.id`).bind(...vals),
  ]);
  const hoje = hojeBR();
  return sds.results.map((s) => montar(s, its.results.filter((i) => i.saida_id === s.id), rens.results.filter((r) => r.saida_id === s.id), lans.results.filter((l) => l.saida_id === s.id), hoje));
}

function montar(s, itens, renovacoes, lancamentos, hoje) {
  const conta = contaSaida(s, itens, renovacoes, lancamentos, hoje);
  return {
    ...s,
    numero: `S-${s.id}`,
    itens: itens.filter((i) => i.situacao !== 'cancelado').map((i) => ({ ...i, diarias: conta.porItem[i.id] || null })),
    renovacoes_lista: renovacoes,
    lancamentos,
    conta,
    situacao: conta.situacao,
    situacao_rotulo: ROTULO_SITUACAO[conta.situacao] || conta.situacao,
  };
}

async function uma(env, id) {
  const l = await carregar(env, 's.id = ?', [Number(id)], 1);
  if (!l.length) throw new Erro(404, 'Saída não encontrada.');
  return l[0];
}

const PRIORIDADE = { atrasada: 0, vence_hoje: 1, sem_termo: 2, separar: 3, pronta: 4, cobrar: 5, vence_amanha: 6, encerrar: 7, no_prazo: 8, encerrada: 9, cancelada: 10 };

export async function listar(env, u, q) {
  exigir(u, 'ver');
  const aba = q.get('aba') || 'abertas';
  const busca = String(q.get('q') || '').trim();
  const where = [];
  const vals = [];
  if (aba === 'abertas') where.push(`s.status IN ('pedido','separada')`);
  else if (aba === 'rua') where.push(`s.status = 'na_rua'`);
  else if (aba === 'encerradas') where.push(`s.status IN ('encerrada','cancelada')`);
  else where.push(`s.status IN ('pedido','separada','na_rua')`);
  if (busca) {
    const n = busca.replace(/^s-?/i, '');
    if (/^\d+$/.test(n)) { where.push('(s.id = ? OR c.nome LIKE ?)'); vals.push(Number(n), `%${busca}%`); }
    else {
      where.push(`(c.nome LIKE ? OR EXISTS (SELECT 1 FROM saida_itens i JOIN frota f ON f.id = i.cilindro_id WHERE i.saida_id = s.id AND upper(f.codigo) LIKE ?))`);
      vals.push(`%${busca}%`, `%${busca.toUpperCase()}%`);
    }
  }
  const lista = await carregar(env, where.join(' AND '), vals, aba === 'encerradas' ? 100 : 400);
  lista.sort((a, b) => (PRIORIDADE[a.situacao] ?? 9) - (PRIORIDADE[b.situacao] ?? 9)
    || String(a.conta.limite || a.data_prevista || '').localeCompare(String(b.conta.limite || b.data_prevista || '')));
  return lista.map(resumo);
}

function resumo(s) {
  return {
    id: s.id, numero: s.numero, status: s.status, situacao: s.situacao, situacao_rotulo: s.situacao_rotulo,
    modo: s.modo, data_prevista: s.data_prevista, hora_prevista: s.hora_prevista, entregue_em: s.entregue_em,
    cliente_id: s.cliente_id, cliente_nome: s.cliente_nome, cliente_telefone: s.cliente_telefone,
    aceite: !!s.aceite_em, itens: s.itens.map((i) => ({ tipo: i.tipo, codigo: i.codigo, situacao: i.situacao })),
    limite: s.conta.limite, dias_para_vencer: s.conta.diasParaVencer, na_rua: s.conta.naRua, saldo: s.conta.saldo,
    dias_atraso: s.conta.diasAtrasoMax,
  };
}

export async function detalhe(env, u, id, origin = '') {
  exigir(u, 'ver');
  const s = await uma(env, id);
  const p = await params(env);
  const lt = mapaTipos(await tipos(env));
  const hoje = hojeBR();
  const link = s.termo_token ? `${origin}/t/${s.termo_token}` : null;
  const naRua = s.itens.filter((i) => i.situacao === 'na_rua');
  const codigos = (naRua.length ? naRua : s.itens).map((i) => i.codigo).filter(Boolean).join(', ');
  const mensagens = {};
  if (link && !s.aceite_em) mensagens.termo = linkWhats(s.cliente_telefone, msgTermo({ cliente: s.cliente_nome, link, diasLivres: s.dias_livres }));
  if (naRua.length && s.conta.limite && s.conta.diasParaVencer >= 0 && s.conta.diasParaVencer <= 1) {
    mensagens.lembrete = linkWhats(s.cliente_telefone, msgLembrete({ cliente: s.cliente_nome, codigos, limite: s.conta.limite, hoje }));
  }
  if (s.conta.saldo > 0) {
    mensagens.cobranca = linkWhats(s.cliente_telefone, msgCobranca({ cliente: s.cliente_nome, codigos, limite: s.conta.limite, dias: s.conta.diasAtrasoMax, diaria: s.diaria, saldo: s.conta.saldo, pix: p.pix_chave }));
  }
  const renovLimite = Math.floor(num(p.renovacoes_operador) || 2);
  return {
    ...s,
    itens: s.itens.map((i) => ({ ...i, tipo_nome: lt[i.tipo]?.nome || i.tipo, tipo_m3: lt[i.tipo]?.m3 || null })),
    link_termo: link,
    mensagens,
    pode: {
      editar: ['pedido', 'separada'].includes(s.status) && pode(u, 'saida_criar'),
      separar: ['pedido', 'separada'].includes(s.status) && pode(u, 'saida_operar'),
      termo: ['separada', 'na_rua'].includes(s.status) && pode(u, 'saida_operar'),
      papel: ['separada', 'na_rua'].includes(s.status) && !s.aceite_em && (pode(u, 'saida_operar') || pode(u, 'entregar')),
      entregar: s.status === 'separada' && pode(u, 'entregar'),
      retorno: naRua.length > 0 && pode(u, 'retorno'),
      renovar: naRua.length > 0 && pode(u, 'renovar') && (u.gestao || s.renovacoes < renovLimite),
      renovar_gestao: naRua.length > 0 && pode(u, 'renovar') && !u.gestao && s.renovacoes >= renovLimite,
      pagar: s.conta.saldo > 0.009 && pode(u, 'pagamento'),
      descontar: s.conta.saldo > 0.009 && pode(u, 'desconto'),
      perdido: naRua.length > 0 && pode(u, 'perdido'),
      cancelar: ['pedido', 'separada'].includes(s.status) && (s.status === 'pedido' ? pode(u, 'saida_criar') : pode(u, 'saida_operar')),
      encerrar: s.situacao === 'encerrar' && pode(u, 'saida_operar'),
    },
    renovacoes_operador: renovLimite,
    indenizacao: num(p.indenizacao),
  };
}

// ---------------------------------------------------------------- pedido
function expandirItens(itens, lt) {
  const lista = [];
  for (const it of itens || []) {
    const t = lt[it.tipo];
    if (!t || !t.ativo) throw new Erro(400, `Tamanho inválido: ${it.tipo}.`);
    const n = Math.floor(num(it.qtd));
    if (n < 0 || n > 40) throw new Erro(400, 'Quantidade inválida.');
    for (let i = 0; i < n; i++) lista.push(t.codigo);
  }
  return lista;
}

export async function criar(env, u, b) {
  exigir(u, 'saida_criar');
  const cl = await env.DB.prepare('SELECT * FROM clientes WHERE id = ?').bind(num(b.cliente_id)).first();
  if (!cl) throw new Erro(400, 'Escolha o cliente.');
  if (cl.bloqueado && !u.gestao) throw new Erro(403, `${cl.nome} está bloqueado pela gestão (pendência). Só a gestão libera a saída.`);
  const lt = mapaTipos(await tipos(env));
  const itens = expandirItens(b.itens, lt);
  if (!itens.length) throw new Erro(400, 'Diga quantos cilindros de cada tamanho.');
  if (itens.length > 40) throw new Erro(400, 'No máximo 40 cilindros por saída.');
  const modo = b.modo === 'entrega' ? 'entrega' : 'retirada';
  const data = dataDe(b.data_prevista) || hojeBR();
  const endereco = modo === 'entrega' ? (limpo(b.endereco, 250) || [cl.endereco, cl.bairro, cl.cidade].filter(Boolean).join(', ') || null) : null;
  if (modo === 'entrega' && !endereco) throw new Erro(400, 'Para entrega, informe o endereço.');
  const p = await params(env);
  const agora = agoraBR();
  const ins = env.DB.prepare(`INSERT INTO saidas (cliente_id, modo, data_prevista, hora_prevista, endereco, status, dias_livres, diaria, fim_de_semana, obs, criado_por, criado_em, atualizado_em)
    VALUES (?,?,?,?,?, 'pedido', ?,?,?,?,?,?,?)`).bind(cl.id, modo, data, limpo(b.hora_prevista, 10), endereco,
    Math.floor(num(p.dias_livres)) || 5, num(p.diaria), p.fim_de_semana_segunda === 'nao' ? 0 : 1, limpo(b.obs), u.id, agora, agora);
  const stmts = [stmtChave(env, b.chave), ins].filter(Boolean);
  for (const t of itens) stmts.push(env.DB.prepare(`INSERT INTO saida_itens (saida_id, tipo, situacao) VALUES ((SELECT max(id) FROM saidas), ?, 'pedido')`).bind(t));
  stmts.push(env.DB.prepare(`INSERT INTO auditoria (usuario_id, acao, alvo, detalhe, em) VALUES (?, 'saida_criada', 'S-' || (SELECT max(id) FROM saidas), ?, ?)`).bind(u.id, `${cl.nome}: ${resumoTamanhos(itens)}`, agora));
  const r = await gravar(env, stmts);
  return { id: r[stmts.indexOf(ins)].meta.last_row_id };
}

export async function editar(env, u, id, b) {
  exigir(u, 'saida_criar');
  const s = await uma(env, id);
  if (!['pedido', 'separada'].includes(s.status)) throw new Erro(409, 'Depois que o cilindro saiu não dá para editar a saída.');
  const lt = mapaTipos(await tipos(env));
  const agora = agoraBR();
  const stmts = [stmtChave(env, b.chave)].filter(Boolean);
  const sets = [];
  const vals = [];
  if (b.modo) { sets.push('modo = ?'); vals.push(b.modo === 'entrega' ? 'entrega' : 'retirada'); }
  if (b.data_prevista !== undefined) { sets.push('data_prevista = ?'); vals.push(dataDe(b.data_prevista) || hojeBR()); }
  if (b.hora_prevista !== undefined) { sets.push('hora_prevista = ?'); vals.push(limpo(b.hora_prevista, 10)); }
  if (b.endereco !== undefined) { sets.push('endereco = ?'); vals.push(limpo(b.endereco, 250)); }
  if (b.obs !== undefined) { sets.push('obs = ?'); vals.push(limpo(b.obs)); }
  const novoModo = b.modo || s.modo;
  const novoEnd = b.endereco !== undefined ? limpo(b.endereco, 250) : s.endereco;
  if (novoModo === 'entrega' && !novoEnd) throw new Erro(400, 'Para entrega, informe o endereço.');
  let mexeuItens = false;
  const add = expandirItens(b.adicionar, lt);
  for (const t of add) { stmts.push(env.DB.prepare(`INSERT INTO saida_itens (saida_id, tipo, situacao) VALUES (?, ?, 'pedido')`).bind(s.id, t)); mexeuItens = true; }
  if (b.remover) {
    const it = s.itens.find((i) => i.id === Number(b.remover));
    if (!it) throw new Erro(404, 'Item não encontrado.');
    if (s.itens.length + add.length <= 1) throw new Erro(400, 'A saída precisa de pelo menos um cilindro. Para desistir, cancele a saída.');
    if (it.situacao === 'separado') {
      stmts.push(env.DB.prepare('UPDATE frota SET saida_id = NULL, atualizado_em = ? WHERE id = ? AND saida_id = ?').bind(agora, it.cilindro_id, s.id));
      stmts.push(stmtEvento(env, { cilindro_id: it.cilindro_id, tipo: 'separacao_desfeita', onde_antes: 'play', onde_depois: 'play', m3_antes: it.gas_m3, m3_depois: it.gas_m3, saida_id: s.id, usuario_id: u.id, em: agora }));
    }
    stmts.push(env.DB.prepare(`UPDATE saida_itens SET situacao = 'cancelado', cilindro_id = NULL WHERE id = ? AND situacao IN ('pedido','separado')`).bind(it.id));
    mexeuItens = true;
  }
  sets.push('atualizado_em = ?'); vals.push(agora);
  stmts.push(env.DB.prepare(`UPDATE saidas SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, s.id));
  if (mexeuItens) {
    stmts.push(stmtStatusSeparacao(env, s.id, agora));
    if (s.aceite_em) stmts.push(stmtDesfazAceite(env, s.id));
  }
  await gravar(env, stmts, TRAVAS);
  return { id: s.id, aceite_desfeito: mexeuItens && !!s.aceite_em };
}

function stmtStatusSeparacao(env, id, agora) {
  return env.DB.prepare(`UPDATE saidas SET status = CASE WHEN EXISTS (SELECT 1 FROM saida_itens WHERE saida_id = ? AND situacao = 'pedido') THEN 'pedido' ELSE 'separada' END,
    atualizado_em = ? WHERE id = ? AND status IN ('pedido','separada')`).bind(id, agora, id);
}
function stmtDesfazAceite(env, id) {
  return env.DB.prepare(`UPDATE saidas SET aceite_em = NULL, aceite_nome = NULL, aceite_doc = NULL, aceite_ip = NULL, aceite_modo = NULL, termo_texto = NULL, limite_termo = NULL WHERE id = ?`).bind(id);
}

// ---------------------------------------------------------------- separação
export async function separar(env, u, id, b) {
  exigir(u, 'saida_operar');
  const s = await uma(env, id);
  if (!['pedido', 'separada'].includes(s.status)) throw new Erro(409, 'Esta saída não está em separação.');
  const c = await acharCilindro(env, b.codigo);
  const p = await params(env);
  if (c.saida_id === s.id) throw new Erro(409, `${c.codigo} já está nesta saída.`);
  if (c.saida_id) throw new Erro(409, `${c.codigo} está separado para a saída S-${c.saida_id}.`);
  if (c.onde === 'conferir') throw new Erro(409, `${c.codigo} ainda não foi conferido. Confira (onde está e pressão) antes de usar.`);
  if (c.onde !== 'play') throw new Erro(409, `${c.codigo} não está na Play.`);
  if (c.dono !== 'play') throw new Erro(409, `${c.codigo} é ${c.dono === 'fornecedor' ? 'do fornecedor' : 'casco de cliente'}: não sai em comodato.`);
  if (situacaoTeste(c.validade_teste, hojeBR(), num(p.aviso_teste_dias) || 90) === 'vencido') throw new Erro(409, `${c.codigo} está com o teste hidrostático vencido. Não pode sair.`);
  const pendentes = s.itens.filter((i) => i.situacao === 'pedido');
  let it = b.item_id ? pendentes.find((i) => i.id === Number(b.item_id)) : pendentes.find((i) => i.tipo === c.tipo);
  if (!it) {
    if (!pendentes.length) throw new Erro(409, 'Todos os cilindros desta saída já foram separados.');
    throw new Erro(409, `Esta saída pede ${resumoTamanhos(pendentes.map((i) => i.tipo))}; ${c.codigo} é ${c.tipo}.`);
  }
  if (it.tipo !== c.tipo) throw new Erro(409, `Este item é ${it.tipo}; ${c.codigo} é ${c.tipo}.`);
  const nivel = nivelGas(c.gas_m3, c.tipo_m3);
  if (nivel === 'vazio') throw new Erro(409, `${c.codigo} está vazio. Encha antes de separar.`);
  if (nivel === 'parcial' && !b.aceitar_parcial) {
    throw new Erro(409, `${c.codigo} está com ${pctGas(c.gas_m3, c.tipo_m3)}% (${c.pressao ?? '?'} bar). Mandar assim mesmo?`, { confirmar_parcial: true, pct: pctGas(c.gas_m3, c.tipo_m3) });
  }
  const agora = agoraBR();
  const stmts = [
    stmtChave(env, b.chave),
    env.DB.prepare(`UPDATE saida_itens SET cilindro_id = ?, situacao = 'separado', pressao_saida = ?, m3_saida = ? WHERE id = ? AND situacao = 'pedido'`).bind(c.id, c.pressao, c.gas_m3, it.id),
    env.DB.prepare(`UPDATE frota SET saida_id = ?, atualizado_em = ? WHERE id = ? AND saida_id IS NULL AND onde = 'play'`).bind(s.id, agora, c.id),
    stmtEvento(env, { cilindro_id: c.id, tipo: 'separado', onde_antes: 'play', onde_depois: 'play', pressao_antes: c.pressao, pressao_depois: c.pressao, m3_antes: c.gas_m3, m3_depois: c.gas_m3, saida_id: s.id, cliente_id: s.cliente_id, usuario_id: u.id, em: agora }),
    stmtStatusSeparacao(env, s.id, agora),
  ];
  if (s.aceite_em) stmts.push(stmtDesfazAceite(env, s.id));
  await gravar(env, stmts, TRAVAS);
  const faltam = pendentes.length - 1;
  return { codigo: c.codigo, item_id: it.id, faltam, aceite_desfeito: !!s.aceite_em, parcial: nivel === 'parcial' };
}

export async function desfazerSeparacao(env, u, id, b) {
  exigir(u, 'saida_operar');
  const s = await uma(env, id);
  if (!['pedido', 'separada'].includes(s.status)) throw new Erro(409, 'Esta saída não está em separação.');
  const it = s.itens.find((i) => i.id === Number(b.item_id) && i.situacao === 'separado');
  if (!it) throw new Erro(404, 'Item separado não encontrado.');
  const agora = agoraBR();
  const stmts = [
    stmtChave(env, b.chave),
    env.DB.prepare(`UPDATE saida_itens SET cilindro_id = NULL, situacao = 'pedido', pressao_saida = NULL, m3_saida = NULL WHERE id = ? AND situacao = 'separado'`).bind(it.id),
    env.DB.prepare('UPDATE frota SET saida_id = NULL, atualizado_em = ? WHERE id = ? AND saida_id = ?').bind(agora, it.cilindro_id, s.id),
    stmtEvento(env, { cilindro_id: it.cilindro_id, tipo: 'separacao_desfeita', onde_antes: 'play', onde_depois: 'play', m3_antes: it.gas_m3, m3_depois: it.gas_m3, saida_id: s.id, usuario_id: u.id, em: agora }),
    stmtStatusSeparacao(env, s.id, agora),
  ];
  if (s.aceite_em) stmts.push(stmtDesfazAceite(env, s.id));
  await gravar(env, stmts);
  return { ok: true, aceite_desfeito: !!s.aceite_em };
}

// ---------------------------------------------------------------- termo
async function montarTermo(env, s, p, lt) {
  const hoje = hojeBR();
  const fds = s.fim_de_semana !== 0;
  const cods = s.itens.filter((i) => i.codigo && ['separado', 'na_rua'].includes(i.situacao));
  let dataEntrega;
  let limite;
  if (s.status === 'na_rua') {
    dataEntrega = dataDe(s.entregue_em);
    limite = s.conta.limite;
  } else {
    dataEntrega = dataDe(s.data_prevista) && s.data_prevista >= hoje ? s.data_prevista : hoje;
    limite = limitePrevisto(dataEntrega, s.dias_livres, fds);
  }
  const nomes = Object.fromEntries(Object.values(lt).map((t) => [t.codigo, `${t.nome} (${String(t.m3).replace('.', ',')} m³)`]));
  const texto = textoTermo(p.termo_texto || '', {
    cliente: s.cliente_nome,
    documento: s.cliente_documento ? docFormatado(s.cliente_documento) : '(informado no aceite)',
    pedido: s.numero,
    codigo: cods.map((i) => i.codigo).join(', '),
    tipo: resumoTamanhos(cods.map((i) => i.tipo), nomes),
    cilindros: cods.map((i) => `${i.codigo} (${i.tipo})`).join(', '),
    entregue_em: fmtData(dataEntrega),
    limite: fmtData(limite),
    dias_livres: s.dias_livres,
    diaria: moeda(s.diaria),
    indenizacao: moeda(p.indenizacao),
  });
  return { texto, limite };
}

export async function termo(env, u, id, origin = '') {
  exigir(u, 'saida_operar');
  const s = await uma(env, id);
  if (!['separada', 'na_rua'].includes(s.status)) throw new Erro(409, 'Separe todos os cilindros antes de gerar o termo (o termo leva o número de cada cilindro).');
  const token = s.termo_token || tokenAleatorio(16);
  if (!s.termo_texto || !s.termo_token) {
    const p = await params(env);
    const lt = mapaTipos(await tipos(env));
    const { texto, limite } = await montarTermo(env, s, p, lt);
    await env.DB.prepare('UPDATE saidas SET termo_token = ?, termo_texto = ?, limite_termo = ?, atualizado_em = ? WHERE id = ? AND aceite_em IS NULL')
      .bind(token, texto, s.status === 'na_rua' ? null : limite, agoraBR(), s.id).run();
  }
  const link = `${origin}/t/${token}`;
  return { link, whatsapp: linkWhats(s.cliente_telefone, msgTermo({ cliente: s.cliente_nome, link, diasLivres: s.dias_livres })) };
}

export async function termoPublico(env, token) {
  return env.DB.prepare(`SELECT s.*, c.nome cliente_nome, c.documento cliente_documento FROM saidas s JOIN clientes c ON c.id = s.cliente_id WHERE s.termo_token = ?`).bind(token).first();
}

export async function aceitarTermo(env, token, b, ip) {
  const s = await termoPublico(env, token);
  if (!s) throw new Erro(404, 'Termo não encontrado.');
  if (['cancelada', 'encerrada'].includes(s.status)) throw new Erro(410, 'Este termo não vale mais.');
  if (!s.termo_texto) throw new Erro(409, 'O termo foi atualizado. Peça o link de novo para a Play Balão.');
  if (s.aceite_em) return { ok: true, ja_aceito: true };
  const nome = limpo(b.nome, 120);
  if (!nome || nome.split(/\s+/).length < 2) throw new Erro(400, 'Escreva seu nome completo.');
  if (!docValido(b.documento)) throw new Erro(400, 'CPF ou CNPJ inválido. Confira os números.');
  if (!b.aceito) throw new Erro(400, 'Marque que leu e concorda com o termo.');
  const agora = agoraBR();
  const r = await env.DB.batch([
    env.DB.prepare(`UPDATE saidas SET aceite_em = ?, aceite_nome = ?, aceite_doc = ?, aceite_ip = ?, aceite_modo = 'link', atualizado_em = ?
      WHERE id = ? AND aceite_em IS NULL AND termo_texto IS NOT NULL`).bind(agora, nome, docFormatado(b.documento), limpo(ip, 60), agora, s.id),
    env.DB.prepare(`UPDATE clientes SET documento = ? WHERE id = ? AND (documento IS NULL OR documento = '')`).bind(docLimpo(b.documento), s.cliente_id),
    env.DB.prepare(`INSERT INTO auditoria (usuario_id, acao, alvo, detalhe, em) VALUES (NULL, 'termo_aceito', ?, ?, ?)`).bind(`S-${s.id}`, `${nome} ${docFormatado(b.documento)} ${limpo(ip, 60) || ''}`, agora),
  ]);
  if (r[0].meta.changes !== 1) throw new Erro(409, 'O termo mudou enquanto você lia. Abra o link de novo.');
  return { ok: true };
}

// Termo assinado no papel ou no balcão (no celular do operador).
export async function aceitePapel(env, u, id, b, origin = '') {
  if (!pode(u, 'saida_operar') && !pode(u, 'entregar')) exigir(u, 'saida_operar');
  let s = await uma(env, id);
  if (!['separada', 'na_rua'].includes(s.status)) throw new Erro(409, 'Separe os cilindros antes.');
  if (s.aceite_em) throw new Erro(409, 'O termo desta saída já foi aceito.');
  const nome = limpo(b.nome, 120);
  if (!nome || nome.split(/\s+/).length < 2) throw new Erro(400, 'Escreva o nome completo de quem assinou.');
  if (!docValido(b.documento)) throw new Erro(400, 'CPF ou CNPJ inválido.');
  if (!s.termo_texto) {
    const p = await params(env);
    const lt = mapaTipos(await tipos(env));
    const { texto, limite } = await montarTermo(env, s, p, lt);
    await env.DB.prepare('UPDATE saidas SET termo_token = COALESCE(termo_token, ?), termo_texto = ?, limite_termo = ? WHERE id = ?')
      .bind(tokenAleatorio(16), texto, s.status === 'na_rua' ? null : limite, s.id).run();
    s = await uma(env, id);
  }
  const agora = agoraBR();
  await env.DB.batch([
    env.DB.prepare(`UPDATE saidas SET aceite_em = ?, aceite_nome = ?, aceite_doc = ?, aceite_modo = 'papel', atualizado_em = ? WHERE id = ? AND aceite_em IS NULL`)
      .bind(agora, nome, docFormatado(b.documento), agora, s.id),
    env.DB.prepare(`UPDATE clientes SET documento = ? WHERE id = ? AND (documento IS NULL OR documento = '')`).bind(docLimpo(b.documento), s.cliente_id),
    stmtAuditoria(env, u.id, 'termo_papel', s.numero, `${nome} ${docFormatado(b.documento)}`),
  ]);
  return { ok: true, link: `${origin}/t/${s.termo_token}` };
}

// ---------------------------------------------------------------- entrega / retirada
export async function entregar(env, u, id, b) {
  exigir(u, 'entregar');
  const s = await uma(env, id);
  if (s.status !== 'separada') throw new Erro(409, s.status === 'pedido' ? 'Ainda falta separar cilindro.' : 'Esta saída não está pronta para sair.');
  if (!s.aceite_em) throw new Erro(409, 'O cliente ainda não aceitou o termo. Mande o link ou registre o termo assinado no papel.');
  if (!b.entrega_tecnica) throw new Erro(400, 'Confirme que fez a entrega técnica e entregou o manual ao cliente.');
  const itens = s.itens.filter((i) => i.situacao === 'separado');
  if (!itens.length) throw new Erro(409, 'Nenhum cilindro separado.');
  for (const i of itens) if (i.cil_onde !== 'play') throw new Erro(409, `${i.codigo} não está mais na Play. Confira a separação.`);
  const agora = agoraBR();
  const stmts = [
    stmtChave(env, b.chave),
    env.DB.prepare(`UPDATE saidas SET status = 'na_rua', entregue_em = ?, entregue_por = ?, entrega_tecnica = 1, atualizado_em = ? WHERE id = ? AND status = 'separada'`).bind(agora, u.id, agora, s.id),
    env.DB.prepare(`UPDATE saida_itens SET situacao = 'na_rua',
        pressao_saida = (SELECT pressao FROM frota WHERE id = saida_itens.cilindro_id),
        m3_saida = (SELECT gas_m3 FROM frota WHERE id = saida_itens.cilindro_id)
      WHERE saida_id = ? AND situacao = 'separado'`).bind(s.id),
    env.DB.prepare(`UPDATE frota SET onde = 'cliente', cliente_id = ?, atualizado_em = ? WHERE saida_id = ? AND onde = 'play'`).bind(s.cliente_id, agora, s.id),
  ];
  for (const i of itens) {
    stmts.push(stmtEvento(env, { cilindro_id: i.cilindro_id, tipo: 'saida_cliente', onde_antes: 'play', onde_depois: 'cliente', pressao_antes: i.pressao, pressao_depois: i.pressao, m3_antes: i.gas_m3, m3_depois: i.gas_m3, saida_id: s.id, cliente_id: s.cliente_id, usuario_id: u.id, obs: s.modo === 'entrega' ? 'entregue no cliente' : 'retirado na loja', em: agora }));
  }
  stmts.push(stmtAuditoria(env, u.id, s.modo === 'entrega' ? 'saida_entregue' : 'saida_retirada', s.numero, itens.map((i) => i.codigo).join(', ')));
  await gravar(env, stmts, TRAVAS);
  const depois = await uma(env, id);
  return { ok: true, limite: depois.conta.limite };
}

// Cilindro que já estava com o cliente antes do sistema: entra como saída na rua, prazo contando de hoje.
export async function registrarAnterior(env, u, b) {
  exigir(u, 'saida_operar');
  exigir(u, 'cilindro_editar');
  const cl = await env.DB.prepare('SELECT * FROM clientes WHERE id = ?').bind(num(b.cliente_id)).first();
  if (!cl) throw new Erro(400, 'Escolha o cliente.');
  const codigos = [...new Set((Array.isArray(b.codigos) ? b.codigos : String(b.codigos || '').split(/[\s,;]+/)).map((x) => String(x).trim()).filter(Boolean))];
  if (!codigos.length) throw new Erro(400, 'Informe os cilindros que estão com o cliente.');
  if (codigos.length > 40) throw new Erro(400, 'No máximo 40 por vez.');
  const cils = [];
  const achados = await acharVarios(env, codigos);
  for (const cod of codigos) {
    const c = achados.get(normalizarCodigo(cod));
    if (cils.some((x) => x.id === c.id)) continue;
    if (!['conferir', 'play'].includes(c.onde) || c.saida_id) throw new Erro(409, `${c.codigo} não está livre (${c.onde}).`);
    if (c.dono !== 'play') throw new Erro(409, `${c.codigo} não é da Play.`);
    cils.push(c);
  }
  const p = await params(env);
  const agora = agoraBR();
  const desde = dataDe(b.desde) && b.desde <= hojeBR() ? `${b.desde} 12:00:00` : agora;
  const ins = env.DB.prepare(`INSERT INTO saidas (cliente_id, modo, data_prevista, status, dias_livres, diaria, fim_de_semana, entregue_em, entregue_por, entrega_tecnica, obs, criado_por, criado_em, atualizado_em)
    VALUES (?, 'retirada', ?, 'na_rua', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`).bind(cl.id, desde.slice(0, 10), Math.floor(num(p.dias_livres)) || 5, num(p.diaria),
    p.fim_de_semana_segunda === 'nao' ? 0 : 1, desde, u.id, limpo(b.obs) || 'cilindro que já estava com o cliente antes do sistema', u.id, agora, agora);
  const stmts = [stmtChave(env, b.chave), ins].filter(Boolean);
  for (const c of cils) {
    stmts.push(env.DB.prepare(`INSERT INTO saida_itens (saida_id, tipo, cilindro_id, situacao, pressao_saida, m3_saida) VALUES ((SELECT max(id) FROM saidas), ?, ?, 'na_rua', NULL, NULL)`).bind(c.tipo, c.id));
    stmts.push(env.DB.prepare(`UPDATE frota SET onde = 'cliente', cliente_id = ?, saida_id = (SELECT max(id) FROM saidas), pressao = NULL, gas_m3 = 0, atualizado_em = ? WHERE id = ? AND onde = ?`).bind(cl.id, agora, c.id, c.onde));
    stmts.push(env.DB.prepare(`INSERT INTO eventos (cilindro_id, tipo, onde_antes, onde_depois, m3_antes, m3_depois, saida_id, cliente_id, usuario_id, obs, em)
      VALUES (?, 'anterior_cliente', ?, 'cliente', ?, 0, (SELECT max(id) FROM saidas), ?, ?, 'já estava com o cliente', ?)`).bind(c.id, c.onde, c.onde === 'play' ? c.gas_m3 : 0, cl.id, u.id, agora));
  }
  const r = await gravar(env, stmts, TRAVAS);
  return { id: r[stmts.indexOf(ins)].meta.last_row_id };
}

// ---------------------------------------------------------------- retorno (devolução) com medição do gás que sobrou
export async function retorno(env, u, b) {
  exigir(u, 'retorno');
  const c = await acharCilindro(env, b.codigo);
  const it = await env.DB.prepare(`SELECT i.* FROM saida_itens i WHERE i.cilindro_id = ? AND i.situacao = 'na_rua'`).bind(c.id).first();
  if (!it) {
    if (c.onde === 'conferir') throw new Erro(409, `${c.codigo} ainda não estava em nenhuma saída. Use Conferência para registrar onde ele está.`);
    throw new Erro(409, `${c.codigo} não está com nenhum cliente (está: ${c.onde}).`);
  }
  if (b.saida_id && Number(b.saida_id) !== it.saida_id) throw new Erro(409, `${c.codigo} é da saída S-${it.saida_id}, não desta.`);
  const erro = pressaoValida(b.pressao, c.pressao_cheio);
  if (erro) throw new Erro(400, erro);
  const pressao = num(b.pressao);
  const m3 = medir(c, pressao);
  const s = await uma(env, it.saida_id);
  const agora = agoraBR();
  const anterior = it.m3_saida == null;
  const stmts = [
    stmtChave(env, b.chave),
    env.DB.prepare(`UPDATE saida_itens SET situacao = 'devolvido', devolvido_em = ?, pressao_volta = ?, m3_volta = ?, recebido_por = ?, obs = COALESCE(?, obs) WHERE id = ? AND situacao = 'na_rua'`)
      .bind(agora, pressao, m3, u.id, limpo(b.obs), it.id),
    env.DB.prepare(`UPDATE frota SET onde = 'play', cliente_id = NULL, saida_id = NULL, pressao = ?, gas_m3 = ?, medido_em = ?, atualizado_em = ? WHERE id = ? AND onde = 'cliente'`)
      .bind(pressao, m3, agora, agora, c.id),
    stmtEvento(env, {
      cilindro_id: c.id, tipo: anterior ? 'retorno_anterior' : 'retorno_cliente', onde_antes: 'cliente', onde_depois: 'play',
      pressao_antes: it.pressao_saida, pressao_depois: pressao, m3_antes: it.m3_saida ?? 0, m3_depois: m3,
      saida_id: s.id, cliente_id: s.cliente_id, usuario_id: u.id, obs: limpo(b.obs), em: agora,
    }),
  ];
  // simula a conta já com este cilindro de volta para saber se encerra
  const itensDepois = s.itens.map((i) => (i.id === it.id ? { ...i, situacao: 'devolvido', devolvido_em: agora } : i));
  const conta = contaSaida(s, itensDepois, s.renovacoes_lista, s.lancamentos, hojeBR());
  const restantes = itensDepois.filter((i) => i.situacao === 'na_rua').length;
  if (!restantes && conta.saldo <= 0.009) {
    stmts.push(env.DB.prepare(`UPDATE saidas SET status = 'encerrada', encerrada_em = ?, atualizado_em = ? WHERE id = ? AND status = 'na_rua'`).bind(agora, agora, s.id));
  }
  await gravar(env, stmts, TRAVAS);
  return {
    codigo: c.codigo, saida_id: s.id, numero: s.numero, cliente_nome: s.cliente_nome,
    m3_saida: it.m3_saida, m3_volta: round3(m3), pct_volta: pctGas(m3, c.tipo_m3), nivel: nivelGas(m3, c.tipo_m3),
    diarias_cilindro: conta.porItem[it.id] || null, saldo: conta.saldo, restantes,
    encerrada: !restantes && conta.saldo <= 0.009,
  };
}

// ---------------------------------------------------------------- prazo e dinheiro
export async function renovar(env, u, id, b) {
  exigir(u, 'renovar');
  const s = await uma(env, id);
  if (s.status !== 'na_rua' || !s.conta.naRua) throw new Erro(409, 'Só renova saída com cilindro na rua.');
  const p = await params(env);
  const limiteOp = Math.floor(num(p.renovacoes_operador) || 2);
  if (!u.gestao && s.renovacoes >= limiteOp) throw new Erro(403, `Esta saída já teve ${s.renovacoes} renovação(ões). Da ${limiteOp + 1}ª em diante, só a gestão renova.`);
  const dias = Math.floor(num(b.dias));
  if (dias < 1 || dias > 30) throw new Erro(400, 'Renove de 1 a 30 dias.');
  const motivo = limpo(b.motivo, 200);
  if (!motivo) throw new Erro(400, 'Diga o motivo da renovação.');
  const valor = round2(num(b.valor));
  if (valor < 0) throw new Erro(400, 'Valor inválido.');
  const hoje = hojeBR();
  const novo = novoLimite(s.conta.limite, hoje, dias, s.fim_de_semana !== 0);
  const agora = agoraBR();
  const stmts = [
    stmtChave(env, b.chave),
    env.DB.prepare('INSERT INTO renovacoes (saida_id, data, dias, limite_antes, novo_limite, valor, motivo, usuario_id, em) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(s.id, hoje, dias, s.conta.limite, novo, valor, motivo, u.id, agora),
    env.DB.prepare('UPDATE saidas SET renovacoes = renovacoes + 1, atualizado_em = ? WHERE id = ?').bind(agora, s.id),
    valor > 0 ? env.DB.prepare(`INSERT INTO lancamentos (saida_id, tipo, valor, motivo, usuario_id, em) VALUES (?, 'renovacao', ?, ?, ?, ?)`).bind(s.id, valor, `renovação +${dias} dias`, u.id, agora) : null,
    stmtAuditoria(env, u.id, 'saida_renovada', s.numero, `+${dias} dias até ${novo}: ${motivo}`),
  ];
  await gravar(env, stmts);
  return { novo_limite: novo, atraso_mantido: s.conta.diasParaVencer < 0 ? s.conta.saldo : 0 };
}

async function lancar(env, u, s, tipo, valor, forma, motivo, chave) {
  const agora = agoraBR();
  const saldoDepois = round2(s.conta.saldo - valor);
  const stmts = [
    stmtChave(env, chave),
    env.DB.prepare('INSERT INTO lancamentos (saida_id, tipo, valor, forma, motivo, usuario_id, em) VALUES (?,?,?,?,?,?,?)').bind(s.id, tipo, valor, forma, motivo, u.id, agora),
    stmtAuditoria(env, u.id, tipo === 'pagamento' ? 'diaria_paga' : 'diaria_desconto', s.numero, `${brl(valor)} ${forma || ''} ${motivo || ''}`.trim()),
  ];
  if (!s.conta.naRua && s.status === 'na_rua' && saldoDepois <= 0.009) {
    stmts.push(env.DB.prepare(`UPDATE saidas SET status = 'encerrada', encerrada_em = ?, atualizado_em = ? WHERE id = ? AND status = 'na_rua'`).bind(agora, agora, s.id));
  }
  await gravar(env, stmts);
  return { saldo: saldoDepois, encerrada: !s.conta.naRua && saldoDepois <= 0.009 };
}

export async function pagamento(env, u, id, b) {
  exigir(u, 'pagamento');
  const s = await uma(env, id);
  const valor = round2(num(b.valor));
  if (valor <= 0) throw new Erro(400, 'Informe o valor recebido.');
  if (valor > s.conta.saldo + 0.009) throw new Erro(400, `O saldo desta saída é ${brl(s.conta.saldo)}.`);
  const forma = FORMAS.includes(b.forma) ? b.forma : null;
  if (!forma) throw new Erro(400, 'Escolha a forma de pagamento.');
  return lancar(env, u, s, 'pagamento', valor, forma, limpo(b.obs, 200), b.chave);
}

export async function desconto(env, u, id, b) {
  exigir(u, 'desconto');
  const s = await uma(env, id);
  const valor = round2(num(b.valor));
  if (valor <= 0) throw new Erro(400, 'Informe o valor do desconto.');
  if (valor > s.conta.saldo + 0.009) throw new Erro(400, `O saldo desta saída é ${brl(s.conta.saldo)}.`);
  const motivo = limpo(b.motivo, 200);
  if (!motivo) throw new Erro(400, 'Diga o motivo do desconto.');
  return lancar(env, u, s, 'desconto', valor, null, motivo, b.chave);
}

// Cliente não devolveu (ou danificou): gestão lança a indenização do termo e o cilindro sai da frota.
export async function naoDevolvido(env, u, id, b) {
  exigir(u, 'perdido');
  const s = await uma(env, id);
  const it = s.itens.find((i) => i.id === Number(b.item_id) && i.situacao === 'na_rua');
  if (!it) throw new Erro(404, 'Cilindro na rua não encontrado nesta saída.');
  const p = await params(env);
  const valor = round2(b.valor != null && b.valor !== '' ? num(b.valor) : num(p.indenizacao));
  const agora = agoraBR();
  const stmts = [
    stmtChave(env, b.chave),
    env.DB.prepare(`UPDATE saida_itens SET situacao = 'perdido', perdido_em = ?, obs = COALESCE(?, obs) WHERE id = ? AND situacao = 'na_rua'`).bind(agora, limpo(b.obs), it.id),
    env.DB.prepare(`UPDATE frota SET onde = 'fora', motivo_fora = 'não devolvido pelo cliente', cliente_id = NULL, saida_id = NULL, atualizado_em = ? WHERE id = ? AND onde = 'cliente'`).bind(agora, it.cilindro_id),
    stmtEvento(env, { cilindro_id: it.cilindro_id, tipo: 'perdido', onde_antes: 'cliente', onde_depois: 'fora', m3_antes: it.m3_saida ?? 0, m3_depois: 0, saida_id: s.id, cliente_id: s.cliente_id, usuario_id: u.id, obs: limpo(b.obs) || 'não devolvido', em: agora }),
    valor > 0 ? env.DB.prepare(`INSERT INTO lancamentos (saida_id, tipo, valor, motivo, usuario_id, em) VALUES (?, 'indenizacao', ?, ?, ?, ?)`).bind(s.id, valor, `${it.codigo} não devolvido`, u.id, agora) : null,
    stmtAuditoria(env, u.id, 'cilindro_nao_devolvido', it.codigo, `${s.numero} ${brl(valor)}`),
  ];
  await gravar(env, stmts, TRAVAS);
  return { ok: true, indenizacao: valor };
}

export async function cancelar(env, u, id, b) {
  const s = await uma(env, id);
  exigir(u, s.status === 'pedido' ? 'saida_criar' : 'saida_operar');
  if (!['pedido', 'separada'].includes(s.status)) throw new Erro(409, 'Só cancela saída que ainda não saiu.');
  const agora = agoraBR();
  const stmts = [stmtChave(env, b.chave)];
  for (const it of s.itens.filter((i) => i.situacao === 'separado')) {
    stmts.push(env.DB.prepare('UPDATE frota SET saida_id = NULL, atualizado_em = ? WHERE id = ? AND saida_id = ?').bind(agora, it.cilindro_id, s.id));
    stmts.push(stmtEvento(env, { cilindro_id: it.cilindro_id, tipo: 'separacao_desfeita', onde_antes: 'play', onde_depois: 'play', m3_antes: it.gas_m3, m3_depois: it.gas_m3, saida_id: s.id, usuario_id: u.id, obs: 'saída cancelada', em: agora }));
  }
  stmts.push(env.DB.prepare(`UPDATE saida_itens SET situacao = 'cancelado' WHERE saida_id = ? AND situacao IN ('pedido','separado')`).bind(s.id));
  stmts.push(env.DB.prepare(`UPDATE saidas SET status = 'cancelada', cancelada_motivo = ?, atualizado_em = ? WHERE id = ?`).bind(limpo(b.motivo, 200), agora, s.id));
  stmts.push(stmtAuditoria(env, u.id, 'saida_cancelada', s.numero, limpo(b.motivo, 200)));
  await gravar(env, stmts);
  return { ok: true };
}

export async function encerrar(env, u, id) {
  exigir(u, 'saida_operar');
  const s = await uma(env, id);
  if (s.situacao !== 'encerrar') throw new Erro(409, s.conta.naRua ? 'Ainda tem cilindro na rua.' : `Ainda falta receber ${brl(s.conta.saldo)}.`);
  const agora = agoraBR();
  await env.DB.prepare(`UPDATE saidas SET status = 'encerrada', encerrada_em = ?, atualizado_em = ? WHERE id = ? AND status = 'na_rua'`).bind(agora, agora, s.id).run();
  return { ok: true };
}

// Para o painel do dia e indicadores.
export async function abertas(env) {
  return carregar(env, `s.status IN ('pedido','separada','na_rua')`, [], 1000);
}
export { dataCurta };
