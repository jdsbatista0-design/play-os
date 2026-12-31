// FILAS DE TRABALHO POR SETOR (Fase 3 da reestruturação, 29/12/2026).
// O pedido único (vendas.js) vira tarefas: separação, personalização, montagem, expedição, contrato,
// estoque e financeiro. Cada pessoa vê só o que é da função dela; a tarefa seguinte destrava sozinha
// quando as anteriores terminam. A expedição de entrega usa a rota e a tela do motorista que já existem.
import { Erro, params } from './util.js';
import { pode, registrar, funcoesDo } from './acesso.js';
import { num, round2, hojeBR, validarCpfCnpj, prazoComodato, diasDoPrazo } from './regras.js';
import { derivarEstado3D, LABELS_CONDICAO } from './regras_cilindros.js';

const limpo = (v) => {
  const s = String(v ?? '').trim();
  return s || null;
};
const json = (v) => JSON.stringify(v ?? null);
const parse = (raw, fb) => { try { return raw ? JSON.parse(raw) : fb; } catch { return fb; } };

export const ABERTAS = ['bloqueada', 'pendente', 'em_andamento', 'pausada', 'aguardando'];

// Quem pode mexer em cada setor (além da gestão e da pessoa a quem a tarefa foi atribuída).
const BALCAO = ['vendas', 'comercial', 'estoque', 'operacao', 'coordenacao'];
const RUA = ['motorista', 'entrega', 'coordenacao'];
export const FUNCOES_DO_SETOR = {
  separacao: ['estoque', 'operacao'],
  estoque: ['estoque', 'operacao'],
  conferencia: ['estoque', 'operacao', 'coordenacao'],
  personalizacao: ['personalizacao'],
  montagem: ['montagem'],
  contrato: ['vendas', 'comercial', 'coordenacao'],
  financeiro: ['financeiro'],
  comercial: ['vendas', 'comercial'],
  coordenacao: ['coordenacao'],
};

function ehRetirada(modo) {
  return modo === 'retirada_imediata' || modo === 'retirada_agendada';
}

function funcoesDaTarefa(t) {
  if (t.setor !== 'expedicao') return FUNCOES_DO_SETOR[t.setor] || [];
  const det = parse(t.detalhe_json, {});
  if (ehRetirada(det.modo)) return det.com_gas ? ['estoque', 'operacao', 'coordenacao'] : BALCAO;
  return RUA;
}

export function podeAgir(u, t) {
  if (!u) return false;
  if (u.gestao) return true;
  if (t.responsavel_id && Number(t.responsavel_id) === Number(u.id)) return true;
  const minhas = funcoesDo(u);
  return funcoesDaTarefa(t).some((f) => minhas.includes(f));
}

// Remove custo e margem de qualquer profundidade (a ficha congelada da decoração traz custos).
function semCustos(obj) {
  if (Array.isArray(obj)) return obj.map(semCustos);
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (/^(custo|margem)/i.test(k) || /_custo$/i.test(k)) continue;
    out[k] = semCustos(v);
  }
  return out;
}

function montar(u, t) {
  const det = parse(t.detalhe_json, {});
  const verCustos = u?.gestao || pode(u, 'ver_custos');
  const { detalhe_json, ...resto } = t;
  return {
    ...resto,
    depende_de: parse(t.depende_de, []),
    detalhe: verCustos ? det : semCustos(det),
    pode_agir: podeAgir(u, t),
  };
}

const SELECT_TAREFA = `
  SELECT t.*, v.numero venda_numero, v.cliente_id, v.entrega_modo, v.entrega_data, v.entrega_hora, v.entrega_janela,
         v.entrega_endereco, v.obs venda_obs, v.status_comercial, c.nome cliente_nome, c.bairro cliente_bairro, ur.nome responsavel_nome
  FROM tarefas t
  LEFT JOIN vendas v ON v.id = t.venda_id
  LEFT JOIN clientes c ON c.id = v.cliente_id
  LEFT JOIN usuarios ur ON ur.id = t.responsavel_id`;

// ---------- fila ----------
// Sem filtro, cada pessoa vê as tarefas que pode executar. A coordenação e a gestão veem todas.
export async function listarFila(env, u, q = new URLSearchParams()) {
  const where = [];
  const binds = [];
  const status = q.get('status') || 'abertas';
  if (status === 'abertas') where.push(`t.status IN ('pendente','em_andamento','pausada','aguardando','bloqueada')`);
  else if (status === 'hoje_concluidas') where.push(`t.status = 'concluida' AND date(t.concluida_em, '-3 hours') = ?`), binds.push(hojeBR());
  else if (ABERTAS.includes(status) || ['concluida', 'cancelada'].includes(status)) { where.push(`t.status = ?`); binds.push(status); }
  if (q.get('setor')) { where.push(`t.setor = ?`); binds.push(q.get('setor')); }
  if (q.get('venda_id')) { where.push(`t.venda_id = ?`); binds.push(Number(q.get('venda_id'))); }
  if (q.get('responsavel_id')) { where.push(`t.responsavel_id = ?`); binds.push(Number(q.get('responsavel_id'))); }
  const lim = Math.min(300, Math.max(1, parseInt(q.get('limite') || '200', 10) || 200));
  const rows = (await env.DB.prepare(`${SELECT_TAREFA}
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY CASE t.status WHEN 'em_andamento' THEN 0 WHEN 'aguardando' THEN 1 WHEN 'pausada' THEN 2 WHEN 'pendente' THEN 3 WHEN 'bloqueada' THEN 4 ELSE 5 END,
             t.prioridade, COALESCE(t.prazo, '9999'), t.id
    LIMIT ${lim}`).bind(...binds).all()).results || [];
  const veTudo = u.gestao || pode(u, 'tarefas_distribuir');
  const minhas = q.get('minhas') === '1';
  const lista = rows
    .filter((t) => (veTudo && !minhas) || podeAgir(u, t))
    .map((t) => montar(u, t));
  const contadores = { bloqueada: 0, pendente: 0, em_andamento: 0, pausada: 0, aguardando: 0, atrasadas: 0 };
  const hoje = hojeBR();
  for (const t of lista) {
    if (contadores[t.status] !== undefined) contadores[t.status] += 1;
    if (t.prazo && String(t.prazo).slice(0, 10) < hoje && ABERTAS.includes(t.status)) contadores.atrasadas += 1;
  }
  return { tarefas: lista, contadores };
}

export async function detalheTarefa(env, u, id) {
  const t = await env.DB.prepare(`${SELECT_TAREFA} WHERE t.id = ?`).bind(Number(id)).first();
  if (!t) throw new Erro(404, 'Tarefa não encontrada.');
  if (!podeAgir(u, t) && !pode(u, 'tarefas_distribuir') && !pode(u, 'vendas_ver')) throw new Erro(403, 'Esta tarefa não é da sua função.');
  const paradas = (await env.DB.prepare(`SELECT r.id, r.status, r.tipo, r.cilindro_entrega_id, c.codigo cilindro_codigo, o.numero os_numero FROM rotas_paradas r LEFT JOIN cilindros c ON c.id = r.cilindro_entrega_id LEFT JOIN ordens_servico o ON o.id = r.os_id WHERE r.tarefa_id = ?`).bind(t.id).all()).results || [];
  return { ...montar(u, t), paradas };
}

// ---------- ações ----------
const TRANSICOES = {
  iniciar: { de: ['pendente', 'pausada'], para: 'em_andamento' },
  pausar: { de: ['em_andamento'], para: 'pausada' },
  retomar: { de: ['pausada', 'aguardando'], para: 'em_andamento' },
  aguardar: { de: ['pendente', 'em_andamento', 'pausada'], para: 'aguardando' },
  concluir: { de: ['pendente', 'em_andamento', 'pausada'], para: 'concluida' },
};

async function carregar(env, id) {
  const t = await env.DB.prepare(`${SELECT_TAREFA} WHERE t.id = ?`).bind(Number(id)).first();
  if (!t) throw new Erro(404, 'Tarefa não encontrada.');
  return t;
}

function dimensaoDoSetor(setor) {
  if (setor === 'expedicao') return 'logistica';
  if (setor === 'financeiro') return 'financeiro';
  if (setor === 'contrato' || setor === 'comercial') return 'comercial';
  return 'producao';
}

export async function agir(env, u, id, b = {}) {
  const acao = String(b.acao || '').trim();
  const regra = TRANSICOES[acao];
  if (!regra) throw new Erro(400, 'Ação inválida. Use iniciar, pausar, retomar, aguardar ou concluir.');
  const t = await carregar(env, id);
  if (!podeAgir(u, t)) {
    await registrar(env, u?.id, 'acesso_negado', `tarefa #${t.id}`, `Tentou "${acao}" em tarefa de ${t.setor}`);
    throw new Erro(403, 'Esta tarefa não é da sua função.');
  }
  if (t.status === 'bloqueada') throw new Erro(409, 'Esta tarefa ainda espera a etapa anterior terminar.');
  if (t.status === regra.para) return detalheTarefa(env, u, t.id); // clique duplo
  if (!regra.de.includes(t.status)) throw new Erro(409, `Não dá para ${acao} uma tarefa ${t.status.replace('_', ' ')}.`);
  const motivo = limpo(b.motivo);
  if (acao === 'aguardar' && (!motivo || motivo.length < 3)) throw new Erro(400, 'Diga o que está faltando ou qual é o problema.');

  const extras = { detalhe: parse(t.detalhe_json, {}), stmts: [] };
  if (acao === 'concluir') {
    if (t.setor === 'separacao') await prepararConclusaoSeparacao(env, u, t, b, extras);
    if (t.setor === 'expedicao') await prepararConclusaoExpedicao(env, u, t, b, extras);
    if (t.setor === 'contrato') await exigirContratoAssinado(env, t);
  }

  const minutos = acao === 'concluir' && t.iniciada_em
    ? Math.max(0, Math.round((Date.now() - Date.parse(String(t.iniciada_em).replace(' ', 'T') + 'Z')) / 60000))
    : null;
  const r = await env.DB.prepare(`
    UPDATE tarefas SET status = ?, aguardando_motivo = ?,
      iniciada_em = CASE WHEN ? = 'em_andamento' THEN COALESCE(iniciada_em, datetime('now')) ELSE iniciada_em END,
      concluida_em = CASE WHEN ? = 'concluida' THEN datetime('now') ELSE concluida_em END,
      concluida_por = CASE WHEN ? = 'concluida' THEN ? ELSE concluida_por END,
      minutos_gastos = COALESCE(?, minutos_gastos), detalhe_json = ?, foto = COALESCE(?, foto), atualizado_em = datetime('now')
    WHERE id = ? AND status = ?`).bind(
    regra.para, acao === 'aguardar' ? motivo : null, regra.para, regra.para, regra.para, u.id,
    minutos, json(extras.detalhe), limpo(b.foto), t.id, t.status,
  ).run();
  if (!r.meta?.changes) throw new Erro(409, 'Outra pessoa mexeu nesta tarefa agora. Atualize a tela.');
  if (extras.stmts.length) await env.DB.batch(extras.stmts);
  if (t.venda_id) {
    await env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, de, para, detalhe, usuario_id) VALUES (?,?,?,?,?,?,?)`)
      .bind(t.venda_id, dimensaoDoSetor(t.setor), `tarefa_${acao}`, t.status, regra.para, `${t.titulo}${motivo ? ` · ${motivo}` : ''}`, u.id).run();
  }
  await registrar(env, u.id, `tarefa_${acao}`, `tarefa #${t.id}`, `${t.titulo}${motivo ? ` · ${motivo}` : ''}`);
  if (acao === 'concluir') await aposConcluir(env, u, t, extras.detalhe);
  if (acao === 'retomar' && t.setor === 'expedicao' && t.venda_id) await liberarExpedicao(env, u, { ...t, detalhe_json: json(extras.detalhe) });
  return detalheTarefa(env, u, t.id);
}

// Separação: o estoque escolhe o cilindro físico de cada item de gás. O cilindro fica reservado para o pedido.
async function prepararConclusaoSeparacao(env, u, t, b, extras) {
  const itensGas = (await env.DB.prepare(`SELECT * FROM venda_itens WHERE venda_id = ? AND tipo = 'gas' AND status = 'ativo' AND COALESCE(modalidade_gas,'') <> 'traz_enche'`).bind(t.venda_id).all()).results || [];
  if (!itensGas.length) return;
  const escolhidos = Array.isArray(b.cilindros) ? b.cilindros : [];
  const usados = new Set();
  const reservas = [];
  for (const it of itensGas) {
    const qtd = Math.round(num(it.quantidade));
    const doItem = escolhidos.filter((c) => Number(c.venda_item_id) === Number(it.id));
    if (doItem.length !== qtd) throw new Erro(400, `Escolha ${qtd} cilindro(s) ${it.capacidade} para "${it.descricao}".`);
    for (const c of doItem) {
      const cod = limpo(c.codigo);
      if (!cod) throw new Erro(400, 'Informe o código do cilindro.');
      const cil = await env.DB.prepare(`SELECT * FROM cilindros WHERE upper(codigo) = upper(?) OR upper(trim(COALESCE(numero_gravado,''))) = upper(?)`).bind(cod, cod).first();
      if (!cil) throw new Erro(404, `Cilindro ${cod} não encontrado.`);
      if (usados.has(cil.id)) throw new Erro(400, `O cilindro ${cil.codigo} foi escolhido duas vezes.`);
      usados.add(cil.id);
      if (cil.tipo !== it.capacidade) throw new Erro(400, `O cilindro ${cil.codigo} é ${cil.tipo}; o pedido pede ${it.capacidade}.`);
      if (cil.propriedade !== 'play') throw new Erro(400, `O cilindro ${cil.codigo} não é da Play.`);
      const est = derivarEstado3D(cil);
      if (est.localizacao !== 'na_play') throw new Erro(400, `O cilindro ${cil.codigo} não está na Play.`);
      if (est.condicao_op !== 'cheio') throw new Erro(400, `O cilindro ${cil.codigo} está "${LABELS_CONDICAO[est.condicao_op] || est.condicao_op}". Só sai cilindro cheio.`);
      if (est.situacao_com !== 'disponivel') throw new Erro(409, `O cilindro ${cil.codigo} já está reservado ou em uso.`);
      reservas.push({ venda_item_id: it.id, cilindro_id: cil.id, codigo: cil.codigo, capacidade: cil.tipo, modalidade: it.modalidade_gas, prazo: prazoDoItem(it) });
    }
  }
  for (const rsv of reservas) {
    // Só reserva se ainda estiver disponível (duas pessoas não pegam o mesmo cilindro)
    const r = await env.DB.prepare(`UPDATE cilindros SET situacao_com = 'reservado', ultima_mov_em = datetime('now') WHERE id = ? AND COALESCE(situacao_com,'disponivel') = 'disponivel'`).bind(rsv.cilindro_id).run();
    if (!r.meta?.changes) {
      for (const desfaz of reservas.filter((x) => x !== rsv && x.reservado)) {
        await env.DB.prepare(`UPDATE cilindros SET situacao_com = 'disponivel' WHERE id = ? AND situacao_com = 'reservado'`).bind(desfaz.cilindro_id).run();
      }
      throw new Erro(409, `O cilindro ${rsv.codigo} acabou de ser reservado por outra pessoa. Escolha outro.`);
    }
    rsv.reservado = true;
  }
  extras.detalhe.cilindros = reservas.map(({ reservado, ...x }) => x);
}

// Expedição no balcão: cliente leva na hora. Com gás, registra a saída de cada cilindro pela movimentação
// oficial (contrato de comodato, posse do cliente, OS). Entrega na rua é concluída pela tela do motorista.
async function prepararConclusaoExpedicao(env, u, t, b, extras) {
  const det = extras.detalhe;
  if (!ehRetirada(det.modo)) {
    if (!u.gestao) throw new Erro(400, 'Entrega na rua é confirmada pelo motorista na tela da rota.');
    return; // gestão pode fechar manualmente
  }
  const sep = await env.DB.prepare(`SELECT detalhe_json FROM tarefas WHERE venda_id = ? AND setor = 'separacao' AND status = 'concluida' ORDER BY id DESC LIMIT 1`).bind(t.venda_id).first('detalhe_json');
  const cils = parse(sep, {}).cilindros || [];
  if (!cils.length) return;
  const Ops = await import('./operacoes.js');
  const v = await env.DB.prepare(`SELECT * FROM vendas WHERE id = ?`).bind(t.venda_id).first();
  const saidas = [];
  for (const c of cils) {
    // Libera a reserva do próprio pedido para a movimentação oficial poder sair com o cilindro.
    await env.DB.prepare(`UPDATE cilindros SET situacao_com = 'disponivel' WHERE id = ? AND situacao_com = 'reservado'`).bind(c.cilindro_id).run();
    try {
      const cl = c.prazo ? await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(v.cliente_id).first() : null;
      const pz = cl ? await Ops.resolverPrazo(env, u, cl, c.prazo, true) : null;
      const r = await Ops.registrarOperacao(env, u, {
        ...(pz ? { dias_livres: pz.dias, regime: pz.prazo === 'livre' ? 'troca_livre' : 'comodato' } : {}),
        idempotency_key: `venda-${v.id}-cil-${c.cilindro_id}`,
        tipo: 'entrega',
        cliente_id: v.cliente_id,
        cilindro_saida: c.codigo,
        pedido_gestor: v.pedido_gestor || undefined,
        obs: `Pedido ${v.numero}`,
        evidencia: `Retirado no balcão · conf. ${u.nome}`,
      }, pz ? { prazoAutorizado: true } : {});
      saidas.push({ codigo: c.codigo, operacao_id: r?.operacao?.id || null, os_id: r?.operacao?.os_id || null });
    } catch (e) {
      // Volta a reserva e devolve o motivo (ex.: contrato não assinado) sem fechar a tarefa.
      await env.DB.prepare(`UPDATE cilindros SET situacao_com = 'reservado' WHERE id = ? AND situacao_com = 'disponivel' AND localizacao = 'na_play'`).bind(c.cilindro_id).run();
      throw e;
    }
  }
  det.saidas = saidas;
  const osIds = saidas.map((s) => s.os_id).filter(Boolean);
  for (const oid of osIds) extras.stmts.push(env.DB.prepare(`UPDATE ordens_servico SET venda_id = ? WHERE id = ?`).bind(v.id, oid));
}

// Cilindros da Play que o pedido leva e o contrato que cobre cada um. O contrato cita o número do cilindro,
// por isso só nasce depois da separação; cada prazo tem o seu.
async function cilindrosDoPedido(env, vendaId) {
  const sep = await env.DB.prepare(`SELECT detalhe_json FROM tarefas WHERE venda_id = ? AND setor = 'separacao' AND status = 'concluida' ORDER BY id DESC LIMIT 1`).bind(vendaId).first('detalhe_json');
  return parse(sep, {}).cilindros || [];
}
export async function contratoDoPedido(env, u, vendaId, { gerar = false, origin = '' } = {}) {
  const Ctr = await import('./contratos.js');
  const v = await env.DB.prepare(`SELECT v.id, v.numero, v.pedido_gestor, v.entrega_data, v.cliente_id, c.nome, c.documento, COALESCE(c.whatsapp, c.telefone) tel FROM vendas v JOIN clientes c ON c.id = v.cliente_id WHERE v.id = ?`).bind(Number(vendaId)).first();
  if (!v) throw new Erro(404, 'Pedido não encontrado.');
  const base = { venda_id: v.id, os_numero: v.numero, cliente_id: v.cliente_id, cliente_nome: v.nome, cliente_telefone: v.tel || '' };
  const cils = await cilindrosDoPedido(env, v.id);
  if (!cils.length) return { ...base, situacao: 'sem_cilindro' };
  const faltam = [];
  for (const c of cils) if (!(await Ctr.buscarContratoAssinadoCliente(env, v.cliente_id, null, c.cilindro_id))) faltam.push(c);
  if (!faltam.length) return { ...base, situacao: 'assinado', cilindro: cils.map((c) => c.codigo).join(', '), contrato: await env.DB.prepare(`SELECT ct.id, ct.codigo, ct.token, ct.contrato_mae, ct.assinado_em, ct.enviado_em FROM contratos ct WHERE ct.id = ?`).bind((await Ctr.buscarContratoAssinadoCliente(env, v.cliente_id, null, cils[0].cilindro_id)).id).first() };
  if (!validarCpfCnpj(v.documento)) return { ...base, situacao: 'falta_documento' };
  const grupos = new Map();
  for (const c of faltam) grupos.set(c.prazo || 'padrao', [...(grupos.get(c.prazo || 'padrao') || []), c]);
  const p = await params(env), hoje = hojeBR(), retirada = v.entrega_data > hoje ? v.entrega_data : hoje;
  let primeiro = null;
  for (const [prazo, g] of grupos) {
    const ids = g.map((c) => c.cilindro_id);
    let ct = await env.DB.prepare(`SELECT ct.* FROM contratos ct WHERE ct.cliente_id = ? AND ct.status = 'aguardando_assinatura' AND ct.assinado_em IS NULL
      AND (SELECT COUNT(*) FROM contrato_cilindros cc WHERE cc.contrato_id = ct.id AND cc.papel = 'ativo' AND cc.cilindro_id IN (${ids.map(() => '?').join(',')})) = ? ORDER BY ct.id DESC LIMIT 1`).bind(v.cliente_id, ...ids, ids.length).first();
    if (!ct && gerar) {
      const det = (await env.DB.prepare(`SELECT c.id, c.codigo, c.numero_gravado, t.nome tipo_nome, t.m3 FROM cilindros c LEFT JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE c.id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results || [];
      const itens = det.map((c) => ({ codigo: c.codigo, nome: `Cilindro de gás hélio ${c.codigo}, ${String(num(c.m3)).replace('.', ',')} m³ (${c.tipo_nome})${c.numero_gravado ? `, nº de série ${c.numero_gravado}` : ''}`, qtd: 1, valor_locacao: 0, valor_reposicao: num(p.reposicao_cilindro ?? 2500) }));
      const r = await Ctr.criar(env, u, { tipo: 'cilindro', cliente_id: v.cliente_id, cliente_telefone: v.tel, pedido_olist: v.pedido_gestor || v.numero, titulo: `Comodato: ${det.map((c) => c.codigo).join(', ')}`, itens, cilindro_ids: ids, cilindro_codigo: det.map((c) => c.codigo).join(', '),
        data_retirada: retirada, data_devolucao: prazoComodato({ entregue_em: retirada, dias_livres: diasDoPrazo(prazo, p), prorrogacao_dias: 0 }), valor_reposicao: itens.reduce((s, i) => s + i.valor_reposicao, 0) }, origin, { sistema: true });
      ct = r.contrato;
      await env.DB.prepare(`UPDATE contratos SET venda_id = ? WHERE id = ?`).bind(v.id, ct.id).run();
    }
    if (ct && !primeiro) primeiro = { ct, codigos: g.map((c) => c.codigo).join(', ') };
  }
  if (!primeiro) return { ...base, situacao: 'sem_contrato' };
  const { ct } = primeiro;
  return { ...base, situacao: 'aguardando', cilindro: primeiro.codigos, contratos_a_assinar: grupos.size, contrato: { id: ct.id, codigo: ct.codigo, token: ct.token, contrato_mae: !!ct.contrato_mae, assinado_em: ct.assinado_em, enviado_em: ct.enviado_em } };
}

async function exigirContratoAssinado(env, t) {
  if (t.venda_id && (await cilindrosDoPedido(env, t.venda_id)).length) {
    if ((await contratoDoPedido(env, null, t.venda_id)).situacao !== 'assinado') throw new Erro(400, 'O contrato ainda não foi assinado pelo cliente. A tarefa fecha sozinha quando ele assinar.');
    return;
  }
  const v = await env.DB.prepare(`SELECT cliente_id FROM vendas WHERE id = ?`).bind(t.venda_id).first();
  const ok = v && await env.DB.prepare(`SELECT id FROM contratos WHERE cliente_id = ? AND assinado_em IS NOT NULL AND status = 'ativo' LIMIT 1`).bind(v.cliente_id).first('id');
  if (!ok) throw new Erro(400, 'O contrato ainda não foi assinado pelo cliente. A tarefa fecha sozinha quando ele assinar.');
}

// Depois de concluir: destrava quem dependia desta etapa, retoma tarefas que esperavam este material
// e atualiza os status do pedido.
async function aposConcluir(env, u, t, det) {
  // Separação: o material sai do estoque local e entra no custo realizado do pedido.
  if (t.setor === 'separacao' && t.venda_id) await (await import('./estoque.js')).baixarSeparacao(env, u, t.venda_id, t.id);
  // Cilindro separado: o contrato sai pronto, com o número dele, para a vendedora mandar ao cliente.
  if (t.setor === 'separacao' && t.venda_id && det?.cilindros?.length) {
    const x = await contratoDoPedido(env, u, t.venda_id, { gerar: true });
    const tem = await env.DB.prepare(`SELECT id FROM tarefas WHERE venda_id = ? AND setor = 'contrato' AND status <> 'cancelada'`).bind(t.venda_id).first('id');
    if (x.situacao === 'assinado' && tem) await env.DB.prepare(`UPDATE tarefas SET status = 'concluida', concluida_em = datetime('now') WHERE id = ? AND status <> 'concluida'`).bind(tem).run();
    if (x.situacao !== 'assinado' && !tem) {
      // O pedido nasceu coberto por um contrato que deixou de valer: a assinatura volta a ser uma etapa.
      const v = await env.DB.prepare(`SELECT numero, vendedor_id FROM vendas WHERE id = ?`).bind(t.venda_id).first();
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO tarefas (venda_id, setor, titulo, responsavel_funcao, responsavel_id, prazo, prioridade, status, detalhe_json, depende_de) VALUES (?, 'contrato', ?, 'vendas', ?, ?, 1, 'pendente', '{}', '["separacao"]')`).bind(t.venda_id, `Contrato para o cliente assinar · ${v.numero}`, v.vendedor_id, hojeBR()),
        env.DB.prepare(`UPDATE tarefas SET depende_de = '["separacao","contrato"]' WHERE venda_id = ? AND setor = 'expedicao' AND status = 'bloqueada'`).bind(t.venda_id),
      ]);
    }
  }
  if (t.setor === 'estoque' && det?.motivo === 'cancelamento' && t.venda_id) await (await import('./estoque.js')).devolverSeparacao(env, u, t.venda_id, t.id);
  if (t.setor === 'estoque' && det?.retoma_tarefa_id && det?.estoque_item_id) await (await import('./estoque.js')).entregarReposicao(env, u, t, det);
  if (t.setor === 'estoque' && det?.retoma_tarefa_id) {
    await env.DB.prepare(`UPDATE tarefas SET status = 'pendente', aguardando_motivo = NULL, atualizado_em = datetime('now') WHERE id = ? AND status = 'aguardando'`).bind(det.retoma_tarefa_id).run();
  }
  if (t.venda_id) await destravarVenda(env, u, t.venda_id);
}

export async function destravarVenda(env, u, vendaId) {
  const ts = (await env.DB.prepare(`SELECT * FROM tarefas WHERE venda_id = ? AND status <> 'cancelada'`).bind(vendaId).all()).results || [];
  const concluido = (setor) => ts.filter((x) => x.setor === setor).every((x) => x.status === 'concluida');
  const liberadas = [];
  for (const x of ts.filter((y) => y.status === 'bloqueada')) {
    const dep = parse(x.depende_de, []);
    if (dep.every(concluido)) {
      const r = await env.DB.prepare(`UPDATE tarefas SET status = 'pendente', atualizado_em = datetime('now') WHERE id = ? AND status = 'bloqueada'`).bind(x.id).run();
      if (r.meta?.changes) liberadas.push(x);
    }
  }
  for (const x of liberadas) {
    if (x.setor !== 'expedicao') continue;
    // A assinatura do cliente destrava sem ninguém logado: a saída entra em nome da vendedora do pedido.
    const quem = u?.id ? u : await env.DB.prepare(`SELECT us.* FROM vendas v JOIN usuarios us ON us.id = COALESCE(v.vendedor_id, v.criado_por) WHERE v.id = ?`).bind(vendaId).first();
    try { await liberarExpedicao(env, quem, x); } catch (e) {
      // Nunca fica pronta sem estar na rota: a tarefa mostra o motivo e Retomar tenta de novo.
      await env.DB.prepare(`UPDATE tarefas SET status = 'aguardando', aguardando_motivo = ? WHERE id = ?`).bind(`Não entrou na rota: ${e.message}`, x.id).run();
      await registrar(env, quem?.id || null, 'expedicao_nao_liberada', `tarefa #${x.id}`, e.message);
    }
  }
  const { recalcularStatus } = await import('./vendas.js');
  await recalcularStatus(env, vendaId, u?.id || null);
  return liberadas.length;
}

// Entrega na rua: cria a parada na rota (uma por cilindro; sem gás, uma parada só) ligada ao pedido.
// Troca livre no pedido sai sem data de devolução; no comodato vale o prazo escolhido por cilindro.
const prazoDoItem = (it) => (it.modalidade_gas === 'troca_livre' ? 'livre' : it.modalidade_gas === 'comodato' ? it.prazo_comodato || 'padrao' : null);
// O motorista trabalha na tela da rota de sempre; a tarefa acompanha o que ele faz lá.
export async function liberarExpedicao(env, u, tarefa) {
  const det = parse(tarefa.detalhe_json, {});
  if (ehRetirada(det.modo)) return null;
  const ja = await env.DB.prepare(`SELECT COUNT(*) n FROM rotas_paradas WHERE tarefa_id = ? AND status <> 'cancelado'`).bind(tarefa.id).first('n');
  if (ja > 0) return null;
  const v = await env.DB.prepare(`SELECT * FROM vendas WHERE id = ?`).bind(tarefa.venda_id).first();
  const sep = await env.DB.prepare(`SELECT detalhe_json FROM tarefas WHERE venda_id = ? AND setor = 'separacao' AND status = 'concluida' ORDER BY id DESC LIMIT 1`).bind(v.id).first('detalhe_json');
  const cils = parse(sep, {}).cilindros || [];
  const Ops = await import('./operacoes.js');
  const modalidade = v.entrega_modo === 'entrega_app' ? 'uber_app' : 'entrega_play';
  const base = {
    cliente_id: v.cliente_id,
    pedido_gestor: v.pedido_gestor || undefined,
    data_programada: v.entrega_data || hojeBR(),
    hora_programada: v.entrega_hora || undefined,
    endereco: v.entrega_endereco || undefined,
    modalidade,
    taxa_entrega: 0, // a taxa já está nos itens do pedido
    obs: `Pedido ${v.numero}${v.entrega_janela ? ` · janela ${v.entrega_janela}` : ''}${v.entrega_recebedor ? ` · receber: ${v.entrega_recebedor}` : ''}`,
  };
  const criadas = [];
  const problemas = [];
  const alvos = cils.length ? cils.map((c) => ({ ...base, tipo: 'entrega', escopo: 'gas', cilindro_entrega: c.codigo, prazo: c.prazo || undefined, _cil: c })) : [{ ...base, tipo: 'entrega', escopo: 'decoracao' }];
  // Vazios que voltam nesta viagem: cada entrega vira troca; o que sobrar entra como retirada.
  const recolher = [];
  for (const cod of parse(v.recolher_json, [])) {
    const fora = await env.DB.prepare(`SELECT c.codigo FROM cilindros c WHERE c.codigo = ? AND c.localizacao IN ('no_cliente','desconhecida') AND NOT EXISTS (SELECT 1 FROM rotas_paradas r WHERE r.cilindro_recolha_id = c.id AND r.status NOT IN ('concluido','cancelado'))`).bind(cod).first('codigo');
    if (fora) recolher.push(fora);
  }
  for (const a of alvos) if (a._cil && recolher.length) { a.tipo = 'troca'; a.cilindro_recolha = recolher.shift(); }
  for (const cod of recolher) alvos.push({ ...base, tipo: 'retirada', escopo: 'gas', cilindro_recolha: cod });
  for (const alvo of alvos) {
    const { _cil, ...corpo } = alvo;
    let res;
    try {
      if (_cil) await env.DB.prepare(`UPDATE cilindros SET situacao_com = 'disponivel' WHERE id = ? AND situacao_com = 'reservado' AND localizacao = 'na_play'`).bind(_cil.cilindro_id).run();
      res = await Ops.criarParada(env, u, corpo, { interno: true });
    } catch (e) {
      // Sem CPF/CNPJ ou sem contrato: a parada fica esperando na produção e a tarefa mostra o motivo.
      problemas.push(e.message);
      res = await Ops.criarParada(env, u, { ...corpo, aguardar_producao: true }, { interno: true });
    }
    criadas.push(res);
    await env.DB.batch([
      env.DB.prepare(`UPDATE rotas_paradas SET venda_id = ?, tarefa_id = ? WHERE id = ?`).bind(v.id, tarefa.id, res.id),
      env.DB.prepare(`UPDATE ordens_servico SET venda_id = ?, escopo = ? WHERE id = ?`).bind(v.id, corpo.escopo, res.os_id),
    ]);
  }
  det.paradas = criadas.map((c) => ({ id: c.id, os_id: c.os_id, os_numero: c.os_numero }));
  const novoStatus = problemas.length ? 'aguardando' : 'pendente';
  await env.DB.prepare(`UPDATE tarefas SET detalhe_json = ?, status = ?, aguardando_motivo = ?, atualizado_em = datetime('now') WHERE id = ?`)
    .bind(json(det), novoStatus, problemas.length ? [...new Set(problemas)].join(' · ') : null, tarefa.id).run();
  await env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, para, detalhe, usuario_id) VALUES (?, 'logistica', 'na_rota', ?, ?, ?)`)
    .bind(v.id, novoStatus, `${criadas.map((c) => c.os_numero).join(', ')} na rota${problemas.length ? ` · ${problemas.join(' · ')}` : ''}`, u?.id || null).run();
  return criadas;
}

// Chamado pela rota (atualizar/concluir parada): a tarefa de expedição acompanha o motorista.
export async function sincronizarParada(env, u, paradaId) {
  const p = await env.DB.prepare(`SELECT id, tarefa_id, venda_id, status, ocorrencia, data_programada, hora_programada FROM rotas_paradas WHERE id = ?`).bind(paradaId).first();
  if (!p?.tarefa_id) return null;
  // Reagendou na rota: a data de entrega do pedido acompanha, para o pedido não aparecer como atrasado.
  if (p.status === 'reagendado' && p.venda_id && p.data_programada) {
    const v = await env.DB.prepare(`SELECT entrega_data FROM vendas WHERE id = ?`).bind(p.venda_id).first();
    if (v && v.entrega_data !== p.data_programada) {
      await env.DB.batch([
        env.DB.prepare(`UPDATE vendas SET entrega_data = ?, entrega_hora = COALESCE(?, entrega_hora), atualizado_em = datetime('now') WHERE id = ?`).bind(p.data_programada, p.hora_programada || null, p.venda_id),
        env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, de, para, detalhe, usuario_id) VALUES (?, 'logistica', 'reagendado', ?, ?, ?, ?)`)
          .bind(p.venda_id, v.entrega_data, p.data_programada, p.ocorrencia || null, u?.id || null),
      ]);
    }
  }
  const t = await env.DB.prepare(`SELECT * FROM tarefas WHERE id = ?`).bind(p.tarefa_id).first();
  if (!t || ['concluida', 'cancelada'].includes(t.status)) return null;
  const todas = (await env.DB.prepare(`SELECT status FROM rotas_paradas WHERE tarefa_id = ? AND status <> 'cancelado'`).bind(t.id).all()).results || [];
  let novo = t.status;
  let motivo = t.aguardando_motivo;
  if (todas.length && todas.every((x) => x.status === 'concluido')) novo = 'concluida';
  else if (todas.some((x) => x.status === 'frustrado')) { novo = 'aguardando'; motivo = p.ocorrencia || 'Entrega frustrada'; }
  else if (todas.some((x) => x.status === 'em_rota')) { novo = 'em_andamento'; motivo = null; }
  else if (todas.some((x) => x.status === 'reagendado')) { novo = 'pendente'; motivo = null; }
  else if (todas.every((x) => x.status === 'aguardando_producao')) novo = t.status;
  else if (t.status === 'aguardando') { novo = 'pendente'; motivo = null; }
  if (novo === t.status && motivo === t.aguardando_motivo) return t.status;
  await env.DB.prepare(`
    UPDATE tarefas SET status = ?, aguardando_motivo = ?,
      iniciada_em = CASE WHEN ? = 'em_andamento' THEN COALESCE(iniciada_em, datetime('now')) ELSE iniciada_em END,
      concluida_em = CASE WHEN ? = 'concluida' THEN datetime('now') ELSE concluida_em END,
      concluida_por = CASE WHEN ? = 'concluida' THEN ? ELSE concluida_por END,
      atualizado_em = datetime('now') WHERE id = ?`).bind(novo, novo === 'aguardando' ? motivo : null, novo, novo, novo, u?.id || null, t.id).run();
  if (t.venda_id) {
    await env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, de, para, detalhe, usuario_id) VALUES (?, 'logistica', 'rota', ?, ?, ?, ?)`)
      .bind(t.venda_id, t.status, novo, motivo || null, u?.id || null).run();
    await destravarVenda(env, u, t.venda_id);
  }
  return novo;
}

// Contrato assinado: fecha as tarefas de contrato do cliente e destrava os pedidos que esperavam por ele.
export async function contratoAssinado(env, clienteId) {
  const ts = (await env.DB.prepare(`
    SELECT t.id, t.venda_id FROM tarefas t JOIN vendas v ON v.id = t.venda_id
    WHERE v.cliente_id = ? AND t.setor = 'contrato' AND t.status IN ('pendente','em_andamento','pausada','aguardando')`).bind(clienteId).all()).results || [];
  for (const t of ts) {
    if ((await cilindrosDoPedido(env, t.venda_id)).length && (await contratoDoPedido(env, null, t.venda_id)).situacao !== 'assinado') continue; // ainda falta assinar outro contrato deste pedido
    await env.DB.prepare(`UPDATE tarefas SET status = 'concluida', concluida_em = datetime('now'), aguardando_motivo = NULL, atualizado_em = datetime('now') WHERE id = ?`).bind(t.id).run();
    await env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, para, detalhe) VALUES (?, 'comercial', 'contrato_assinado', 'concluida', 'Cliente assinou o contrato')`).bind(t.venda_id).run();
    await destravarVenda(env, null, t.venda_id);
  }
  // Paradas de pedidos que esperavam o contrato voltam para a fila do motorista.
  const travadas = (await env.DB.prepare(`SELECT id, motorista_id, cilindro_entrega_id FROM rotas_paradas WHERE cliente_id = ? AND venda_id IS NOT NULL AND status = 'aguardando_producao'`).bind(clienteId).all()).results || [];
  for (const p of travadas) {
    await env.DB.prepare(`UPDATE rotas_paradas SET status = ? WHERE id = ?`).bind((p.motorista_id || p.cilindro_entrega_id) ? 'programado' : 'pendente', p.id).run();
    await sincronizarParada(env, null, p.id);
  }
  return ts.length;
}

// ---------- SOLICITAR MATERIAL ----------
// Quem está produzindo e percebe falta ou perda pede reposição ao estoque em um toque.
// A tarefa atual fica "aguardando material" e volta sozinha quando o estoque entregar.
// Perda com item do estoque local vira UM registro de perda; acima do limite pede aprovação da gestão.
// Materiais que a pessoa da tarefa pode escolher ao pedir reposição ou devolver sobra: primeiro os do pedido,
// depois a busca no estoque local. Só nome, SKU e unidade (sem custo nem saldo).
export async function materiaisDaTarefa(env, u, id, q = new URLSearchParams()) {
  const t = await carregar(env, id);
  if (!podeAgir(u, t)) throw new Erro(403, 'Esta tarefa não é da sua função.');
  const doPedido = t.venda_id ? ((await env.DB.prepare(`
    SELECT DISTINCT e.id, e.sku, e.descricao, e.unidade_consumo FROM venda_itens vi JOIN estoque_itens e ON e.sku = vi.referencia AND e.ativo = 1
    WHERE vi.venda_id = ? AND vi.status = 'ativo' ORDER BY e.descricao`).bind(t.venda_id).all()).results || []) : [];
  const termo = limpo(q.get('q'));
  const busca = termo && termo.length >= 2 ? ((await env.DB.prepare(`
    SELECT id, sku, descricao, unidade_consumo FROM estoque_itens WHERE ativo = 1 AND (descricao LIKE ? OR sku LIKE ? OR COALESCE(cor,'') LIKE ?) ORDER BY descricao LIMIT 15`)
    .bind(`%${termo}%`, `%${termo}%`, `%${termo}%`).all()).results || []) : [];
  return { do_pedido: doPedido, busca };
}

// Devolver sobra utilizável (montagem/personalização): volta ao estoque local e sai do custo do pedido.
export async function devolverSobra(env, u, id, b = {}) {
  const t = await carregar(env, id);
  if (!podeAgir(u, t)) throw new Erro(403, 'Esta tarefa não é da sua função.');
  const r = await (await import('./estoque.js')).devolverSobra(env, u, t, b);
  if (t.venda_id) {
    await env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, detalhe, usuario_id) VALUES (?, 'producao', 'sobra_devolvida', ?, ?)`)
      .bind(t.venda_id, `${num(b.quantidade)} un do material #${Number(b.estoque_item_id)}`, u.id).run();
  }
  return { ok: true, movimento_id: r?.id || r?.movimento_id || null, duplicado: !!r?.duplicado };
}

export async function solicitarMaterial(env, u, id, b = {}) {
  const t = await carregar(env, id);
  if (!podeAgir(u, t)) throw new Erro(403, 'Esta tarefa não é da sua função.');
  if (!ABERTAS.includes(t.status) || t.status === 'bloqueada') throw new Erro(409, 'Só dá para pedir material de uma tarefa em aberto.');
  const motivo = ['falta', 'perda', 'defeito'].includes(b.motivo) ? b.motivo : 'falta';
  const qtd = num(b.quantidade);
  if (!(qtd > 0)) throw new Erro(400, 'Informe a quantidade.');
  let item = null;
  if (b.estoque_item_id) {
    item = await env.DB.prepare(`SELECT * FROM estoque_itens WHERE id = ?`).bind(Number(b.estoque_item_id)).first();
    if (!item) throw new Erro(404, 'Material não encontrado no estoque.');
  }
  const material = item?.descricao || limpo(b.material);
  if (!material) throw new Erro(400, 'Diga qual material precisa.');
  const chave = limpo(b.idempotency_key) ? `solmat-${b.idempotency_key}` : null;
  if (chave) {
    const ja = await env.DB.prepare(`SELECT id FROM tarefas WHERE setor = 'estoque' AND json_extract(detalhe_json, '$.chave') = ?`).bind(chave).first('id');
    if (ja) return { ok: true, tarefa_reposicao_id: ja, duplicada: true };
  }
  const titulo = `Repor ${qtd} ${item?.unidade_consumo || 'un'} de ${material}${t.venda_numero ? ` · ${t.venda_numero}` : ''}`;
  const det = { retoma_tarefa_id: t.id, material, estoque_item_id: item?.id || null, quantidade: qtd, motivo, obs: limpo(b.obs), solicitado_por: u.nome, setor_origem: t.setor, chave };
  const r = await env.DB.prepare(`INSERT INTO tarefas (venda_id, setor, titulo, detalhe_json, responsavel_funcao, prazo, prioridade, status) VALUES (?, 'estoque', ?, ?, 'estoque', ?, 1, 'pendente')`)
    .bind(t.venda_id || null, titulo, json(det), hojeBR()).run();
  const novaId = r.meta.last_row_id;
  await env.DB.prepare(`UPDATE tarefas SET status = 'aguardando', aguardando_motivo = ?, atualizado_em = datetime('now') WHERE id = ? AND status IN ('pendente','em_andamento','pausada','aguardando')`)
    .bind(`Aguardando material: ${material}`, t.id).run();

  let perda = null;
  if (motivo !== 'falta') {
    const valor = round2(qtd * num(item?.custo_unit));
    if (item) {
      const mov = await env.DB.prepare(`INSERT INTO estoque_movimentos (item_id, tipo, unidades, motivo, venda_id, tarefa_id, custo_unit, chave_idempotencia, usuario_id) VALUES (?, 'perda', ?, ?, ?, ?, ?, ?, ?)`)
        .bind(item.id, -qtd, `${motivo === 'defeito' ? 'Defeito' : 'Perda'} na ${t.setor}${limpo(b.obs) ? `: ${limpo(b.obs)}` : ''}`, t.venda_id || null, t.id, item.custo_unit, chave ? `${chave}-perda` : null, u.id).run();
      await env.DB.prepare(`UPDATE estoque_itens SET saldo_unidades = saldo_unidades - ?, atualizado_em = datetime('now') WHERE id = ?`).bind(qtd, item.id).run();
      perda = { movimento_id: mov.meta.last_row_id };
      const p = await params(env);
      const limite = num(p.perda_limite_reais || 50);
      if (valor > limite) {
        const ap = await env.DB.prepare(`INSERT INTO aprovacoes (tipo, venda_id, alvo_tabela, alvo_id, solicitante_id, motivo, impacto_valor) VALUES ('perda_acima_limite', ?, 'estoque_movimentos', ?, ?, ?, ?)`)
          .bind(t.venda_id || null, perda.movimento_id, u.id, `Perda de ${qtd} ${material} na ${t.setor}`, valor).run();
        perda.aprovacao_id = ap.meta.last_row_id;
      }
    }
    await registrar(env, u.id, 'material_perda', material, `${qtd} un · ${t.setor}${t.venda_numero ? ` · ${t.venda_numero}` : ''}`);
  }
  if (t.venda_id) {
    await env.DB.prepare(`INSERT INTO venda_eventos (venda_id, dimensao, acao, detalhe, usuario_id) VALUES (?, 'producao', 'solicitar_material', ?, ?)`)
      .bind(t.venda_id, `${t.setor}: ${qtd} ${material} (${motivo})`, u.id).run();
  }
  await registrar(env, u.id, 'material_solicitado', `tarefa #${t.id}`, titulo);
  return { ok: true, tarefa_reposicao_id: novaId, perda };
}

// ---------- distribuir (coordenação / gestão) ----------
export async function distribuir(env, u, id, b = {}) {
  if (!u.gestao && !pode(u, 'tarefas_distribuir')) {
    await registrar(env, u?.id, 'acesso_negado', `tarefa #${id}`, 'Tentou redistribuir tarefa');
    throw new Erro(403, 'Só a coordenação ou a gestão distribuem tarefas.');
  }
  const t = await carregar(env, id);
  if (['concluida', 'cancelada'].includes(t.status)) throw new Erro(409, 'Tarefa já encerrada.');
  const sets = [];
  const binds = [];
  if (b.responsavel_id !== undefined) {
    const rid = b.responsavel_id ? Number(b.responsavel_id) : null;
    if (rid) {
      const pessoa = await env.DB.prepare(`SELECT id, funcao, funcoes_extra, perfil, ativo FROM usuarios WHERE id = ?`).bind(rid).first();
      if (!pessoa || !pessoa.ativo) throw new Erro(400, 'Pessoa não encontrada ou inativa.');
      const fs = [pessoa.funcao, ...parse(pessoa.funcoes_extra, [])];
      if (pessoa.perfil !== 'gestao' && !funcoesDaTarefa(t).some((f) => fs.includes(f))) {
        throw new Erro(400, 'Essa pessoa não tem a função deste setor. Dê a função a ela antes, em Equipe.');
      }
    }
    sets.push('responsavel_id = ?'); binds.push(rid);
  }
  if (b.prioridade !== undefined) { sets.push('prioridade = ?'); binds.push(Math.min(3, Math.max(1, parseInt(b.prioridade, 10) || 2))); }
  if (b.prazo !== undefined) { sets.push('prazo = ?'); binds.push(limpo(b.prazo)); }
  if (!sets.length) throw new Erro(400, 'Nada para mudar.');
  await env.DB.prepare(`UPDATE tarefas SET ${sets.join(', ')}, atualizado_em = datetime('now') WHERE id = ?`).bind(...binds, t.id).run();
  await registrar(env, u.id, 'tarefa_distribuida', `tarefa #${t.id}`, t.titulo, { antes: { responsavel_id: t.responsavel_id, prioridade: t.prioridade, prazo: t.prazo }, depois: b });
  return detalheTarefa(env, u, t.id);
}

// Cancelamento do pedido: devolve cilindros reservados e cancela paradas ainda não iniciadas.
export async function liberarReservasVenda(env, vendaId) {
  const seps = (await env.DB.prepare(`SELECT detalhe_json FROM tarefas WHERE venda_id = ? AND setor = 'separacao'`).bind(vendaId).all()).results || [];
  const stmts = [];
  const cliente = await env.DB.prepare(`SELECT cliente_id FROM vendas WHERE id = ?`).bind(vendaId).first('cliente_id');
  for (const s of seps) {
    for (const c of parse(s.detalhe_json, {}).cilindros || []) {
      await (await import('./contratos.js')).soltarCilindroDaSaida(env, null, cliente, c.cilindro_id, 'Pedido cancelado antes da saída');
      stmts.push(env.DB.prepare(`UPDATE cilindros SET situacao_com = 'disponivel', ultima_mov_em = datetime('now') WHERE id = ? AND situacao_com = 'reservado' AND localizacao = 'na_play'`).bind(c.cilindro_id));
    }
  }
  stmts.push(env.DB.prepare(`UPDATE rotas_paradas SET status = 'cancelado' WHERE venda_id = ? AND status IN ('aguardando_producao','pendente','programado')`).bind(vendaId));
  stmts.push(env.DB.prepare(`UPDATE ordens_servico SET status = 'cancelada' WHERE venda_id = ? AND status IN ('aberta')`).bind(vendaId));
  await env.DB.batch(stmts);
}
