// Cotação de Decoração com Balões — Escopo B do Play OS:
// Composição de produtos, quantidades, custos, mão de obra, gás hélio automático (m³),
// margem com semáforo, preço final e geração de orçamento comercial (/orcamento/:token + WhatsApp).
// 100% independente de Gestor e Tray. Blindagem estrita de custos para não-gestão.

import { Erro, params } from './util.js';
import { pode, registrar, tokenAleatorio } from './acesso.js';
import { hojeBR, somarDias, num, round2, calcularCotacaoDecoracao } from './regras.js';

const CATEGORIAS_VALIDAS = new Set(['latex', 'bubble', 'foil', 'acessorio', 'estrutura', 'personalizacao', 'outro']);
const STATUS_VALIDOS = new Set(['rascunho', 'enviada', 'aprovada', 'perdida', 'cancelada']);

async function exigirAcessoCotacao(env, u, acao = 'cotacoes') {
  if (pode(u, 'cotacoes') || u?.gestao) return;
  await registrar(env, u?.id, 'acesso_negado', acao, `Tentativa de acesso a Cotação de Decoração sem permissão (${u?.funcao || ''})`);
  throw new Erro(403, 'Sem acesso ao módulo de Cotação de Decoração.');
}

async function exigirGestaoDecor(env, u, acao) {
  if (u?.gestao) return;
  await registrar(env, u?.id, 'acesso_negado', acao, `Tentativa de alterar custos/insumos sem perfil de gestão (${u?.funcao || ''})`);
  throw new Erro(403, 'Somente a Gestão pode cadastrar ou alterar custos de insumos.');
}

function mascararInsumo(ins, ehGestao) {
  if (ehGestao) return ins;
  const { pacote_preco, ...limpo } = ins;
  return limpo;
}

function mensagemSemaforo(nivel) {
  if (nivel === 'erro') return 'Abaixo do custo mínimo — solicite aprovação da Gestão.';
  if (nivel === 'alerta') return 'Margem apertada (<10%) — revise o desconto.';
  return 'Margem saudável.';
}

function mascararCotacao(cot, itens, calc, ehGestao) {
  const sem = calc?.semaforo || {
    nivel: cot.preco_final < cot.custo_base ? 'erro' : cot.margem_pct < 10 ? 'alerta' : 'ok',
    descontoReais: round2(Math.max(0, num(cot.preco_calculado) - num(cot.preco_final))),
    descontoPct: num(cot.preco_calculado) > 0 ? round2((Math.max(0, num(cot.preco_calculado) - num(cot.preco_final)) / num(cot.preco_calculado)) * 100) : 0,
    lucroReais: round2(num(cot.preco_final) - num(cot.custo_base)),
    margemPct: num(cot.margem_pct),
  };

  if (ehGestao) {
    return {
      ...cot,
      semaforo: { ...sem, mensagem: mensagemSemaforo(sem.nivel) },
      itens: itens || undefined,
    };
  }

  // Equipe (Vendas / Coordenação): ZERO exposição de custos internos ou lucro em R$
  const {
    custo_materiais, custo_perda, custo_gas, custo_mao_obra, custo_base, margem_pct,
    ...publico
  } = cot;

  const itensLimpos = itens
    ? itens.map(({ pacote_preco, preco_unit, custo_gas_item, subtotal_custo, ...it }) => it)
    : undefined;

  return {
    ...publico,
    semaforo: {
      nivel: sem.nivel,
      descontoReais: sem.descontoReais,
      descontoPct: sem.descontoPct,
      mensagem: mensagemSemaforo(sem.nivel),
    },
    itens: itensLimpos,
  };
}

async function proximoCodigoOrcamento(env) {
  const row = await env.DB.prepare(`SELECT MAX(id) max_id FROM decor_cotacoes`).first();
  const prox = (Number(row?.max_id) || 0) + 1;
  return `ORC-${String(prox).padStart(5, '0')}`;
}

// ---------- 1. INSUMOS / MATERIAIS DE DECORAÇÃO ----------
export async function listarInsumos(env, u, q = null) {
  await exigirAcessoCotacao(env, u, 'decor_insumos');
  const incluirInativos = u?.gestao && q?.get('todos') === '1';
  const rows = (await env.DB.prepare(`
    SELECT * FROM decor_insumos
    ${incluirInativos ? '' : 'WHERE ativo = 1'}
    ORDER BY categoria ASC, nome ASC
  `).all()).results || [];
  return rows.map((r) => mascararInsumo(r, !!u?.gestao));
}

export async function salvarInsumo(env, u, id, b) {
  await exigirGestaoDecor(env, u, 'decor_insumo_salvar');
  const nome = String(b?.nome || '').trim();
  if (!nome) throw new Erro(400, 'Informe o nome do insumo.');
  const categoria = CATEGORIAS_VALIDAS.has(b?.categoria) ? b.categoria : 'latex';
  const unidade = String(b?.unidade || 'un').trim().slice(0, 12) || 'un';
  const pacoteQtd = Math.max(1, num(b?.pacote_qtd || 1));
  const pacotePreco = round2(Math.max(0, num(b?.pacote_preco || 0)));
  const gasLitros = round2(Math.max(0, num(b?.gas_litros_un || 0)));
  const aplicaPerda = b?.aplica_perda ? 1 : 0;
  const ativo = b?.ativo === 0 || b?.ativo === false ? 0 : 1;

  if (id) {
    const ex = await env.DB.prepare(`SELECT id FROM decor_insumos WHERE id = ?`).bind(Number(id)).first();
    if (!ex) throw new Erro(404, 'Insumo não encontrado.');
    await env.DB.prepare(`
      UPDATE decor_insumos
      SET nome=?, categoria=?, unidade=?, pacote_qtd=?, pacote_preco=?, gas_litros_un=?, aplica_perda=?, ativo=?, atualizado_em=datetime('now')
      WHERE id=?
    `).bind(nome, categoria, unidade, pacoteQtd, pacotePreco, gasLitros, aplicaPerda, ativo, Number(id)).run();
    // O catálogo acompanha o custo atual do insumo (14/12/2026). Orçamento e venda já feitos guardam o preço do dia.
    await env.DB.prepare(`
      UPDATE decor_modelo_itens SET descricao=?, categoria=?, pacote_qtd=?, pacote_preco=?, gas_litros_un=?, aplica_perda=?
      WHERE insumo_id=?
    `).bind(nome, categoria, pacoteQtd, pacotePreco, gasLitros, aplicaPerda, Number(id)).run();
    await registrar(env, u.id, 'decor_insumo_editado', `insumo ${id}`, `${nome} · R$ ${pacotePreco}/${pacoteQtd}`);
    return env.DB.prepare(`SELECT * FROM decor_insumos WHERE id = ?`).bind(Number(id)).first();
  }

  const r = await env.DB.prepare(`
    INSERT INTO decor_insumos (nome, categoria, unidade, pacote_qtd, pacote_preco, gas_litros_un, aplica_perda, ativo)
    VALUES (?,?,?,?,?,?,?,?)
  `).bind(nome, categoria, unidade, pacoteQtd, pacotePreco, gasLitros, aplicaPerda, ativo).run();
  await registrar(env, u.id, 'decor_insumo_criado', `insumo ${r.meta.last_row_id}`, `${nome} · R$ ${pacotePreco}/${pacoteQtd}`);
  return env.DB.prepare(`SELECT * FROM decor_insumos WHERE id = ?`).bind(r.meta.last_row_id).first();
}

// ---------- 2. COTAÇÕES DE DECORAÇÃO ----------
export async function listarCotacoes(env, u, q = null) {
  await exigirAcessoCotacao(env, u, 'decor_cotacoes');
  const status = String(q?.get('status') || '').trim();
  const termo = String(q?.get('q') || '').trim();
  const where = ['1=1'];
  const bind = [];
  if (status && STATUS_VALIDOS.has(status)) { where.push('c.status = ?'); bind.push(status); }
  const clienteId = Number(q?.get('cliente_id') || 0);
  if (clienteId > 0) { where.push('c.cliente_id = ?'); bind.push(clienteId); }
  if (q?.get('sem_os') === '1') where.push(`c.status NOT IN ('cancelada','perdida') AND (c.os_id IS NULL OR c.os_id IN (SELECT id FROM ordens_servico WHERE status = 'cancelada'))`);
  if (termo) {
    where.push('(c.codigo LIKE ? OR c.titulo LIKE ? OR COALESCE(c.cliente_nome, \'\') LIKE ?)');
    bind.push(`%${termo}%`, `%${termo}%`, `%${termo}%`);
  }

  const [rowsRes, cntRes] = await env.DB.batch([
    env.DB.prepare(`
      SELECT c.*, us.nome criado_por_nome,
        (SELECT count(*) FROM decor_cotacao_itens i WHERE i.cotacao_id = c.id) itens_qtd,
        m.nome modelo_nome, m.atualizado_em modelo_versao,
        CASE WHEN m.foto_mini IS NOT NULL AND m.foto_mini != '' THEN 1 ELSE 0 END tem_foto,
        o.numero os_numero, o.status os_status, o.data_prevista os_data, o.turno os_turno
      FROM decor_cotacoes c
      LEFT JOIN usuarios us ON us.id = c.criado_por
      LEFT JOIN decor_modelos m ON m.id = c.modelo_id
      LEFT JOIN ordens_servico o ON o.id = c.os_id
      WHERE ${where.join(' AND ')}
      ORDER BY c.atualizado_em DESC, c.id DESC
      LIMIT 150
    `).bind(...bind),
    env.DB.prepare(`SELECT status, count(*) n, COALESCE(SUM(preco_final), 0) valor FROM decor_cotacoes GROUP BY status`),
  ]);

  const contadores = { rascunho: 0, enviada: 0, aprovada: 0, perdida: 0, cancelada: 0, total: 0, valor_aprovado: 0, valor_em_aberto: 0 };
  for (const r of (cntRes.results || [])) {
    if (r.status in contadores) contadores[r.status] = r.n;
    contadores.total += r.n;
    if (r.status === 'aprovada') contadores.valor_aprovado = round2(contadores.valor_aprovado + num(r.valor));
    if (r.status === 'rascunho' || r.status === 'enviada') contadores.valor_em_aberto = round2(contadores.valor_em_aberto + num(r.valor));
  }

  const ehGestao = !!u?.gestao;
  return {
    contadores,
    itens: (rowsRes.results || []).map((c) => mascararCotacao(c, null, null, ehGestao)),
  };
}

export async function detalheCotacao(env, u, id) {
  await exigirAcessoCotacao(env, u, 'decor_cotacao_detalhe');
  const [cot, itRes, p] = await Promise.all([
    env.DB.prepare(`
      SELECT c.*, us.nome criado_por_nome
      FROM decor_cotacoes c LEFT JOIN usuarios us ON us.id = c.criado_por
      WHERE c.id = ?
    `).bind(Number(id)).first(),
    env.DB.prepare(`SELECT * FROM decor_cotacao_itens WHERE cotacao_id = ? ORDER BY ordem ASC, id ASC`).bind(Number(id)).all(),
    params(env),
  ]);
  if (!cot) throw new Erro(404, 'Cotação não encontrada.');
  const itens = itRes.results || [];
  const calc = calcularCotacaoDecoracao(itens, {
    minutos: cot.minutos_mao_obra,
    entrega: cot.valor_entrega,
    gasExtraM3: cot.gas_extra_m3,
    desconto: cot.desconto,
    valorManual: cot.valor_manual,
  }, p);
  return mascararCotacao(cot, calc.linhas, calc, !!u?.gestao);
}

// Prévia de cálculo em tempo real (permite Vendas ver preço sugerido/semáforo sem jamais baixar custos!)
export async function simularCotacao(env, u, b) {
  await exigirAcessoCotacao(env, u, 'decor_simular');
  const p = await params(env);
  const itensNorm = await resolverItens(env, u, b?.itens || []);
  const calc = calcularCotacaoDecoracao(itensNorm, {
    minutos: b?.minutos_mao_obra,
    entrega: b?.valor_entrega,
    gasExtraM3: b?.gas_extra_m3,
    desconto: b?.desconto,
    valorManual: b?.valor_manual,
  }, p);

  if (u?.gestao) {
    return { ...calc, semaforo: { ...calc.semaforo, mensagem: mensagemSemaforo(calc.semaforo.nivel) } };
  }
  return {
    gas_m3_total: calc.gas_m3_total,
    blocos_mao_obra: calc.blocos_mao_obra,
    valor_entrega: calc.valor_entrega,
    preco_calculado: calc.preco_calculado,
    desconto: calc.desconto,
    preco_final: calc.preco_final,
    semaforo: {
      nivel: calc.semaforo.nivel,
      descontoReais: calc.semaforo.descontoReais,
      descontoPct: calc.semaforo.descontoPct,
      mensagem: mensagemSemaforo(calc.semaforo.nivel),
    },
  };
}

async function resolverItens(env, u, itensRaw) {
  const arr = Array.isArray(itensRaw) ? itensRaw : [];
  const ids = [...new Set(arr.map((x) => Number(x.insumo_id)).filter((n) => n > 0))];
  const mapIns = new Map();
  if (ids.length) {
    const rows = (await env.DB.prepare(`SELECT * FROM decor_insumos WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results || [];
    for (const r of rows) mapIns.set(Number(r.id), r);
  }
  const out = [];
  let ordem = 0;
  for (const raw of arr) {
    const qtd = num(raw.quantidade);
    if (!(qtd > 0)) continue;
    const ins = raw.insumo_id ? mapIns.get(Number(raw.insumo_id)) : null;
    const descricao = String(raw.descricao || ins?.nome || '').trim();
    if (!descricao) continue;
    const categoria = CATEGORIAS_VALIDAS.has(raw.categoria) ? raw.categoria : (ins?.categoria || 'outro');
    const pacoteQtd = ins ? Math.max(1, num(ins.pacote_qtd)) : Math.max(1, num(raw.pacote_qtd || 1));
    // Equipe não pode sobrescrever custo de insumo do catálogo; apenas Gestão pode informar custo avulso
    const pacotePreco = ins
      ? num(ins.pacote_preco)
      : (u?.gestao ? round2(Math.max(0, num(raw.pacote_preco || 0))) : 0);
    const gasLitros = ins ? num(ins.gas_litros_un) : round2(Math.max(0, num(raw.gas_litros_un || 0)));
    const aplicaPerda = ins ? (ins.aplica_perda ? 1 : 0) : (raw.aplica_perda ? 1 : 0);
    const usaGas = raw.usa_gas ? 1 : 0;
    out.push({
      insumo_id: ins ? ins.id : null,
      descricao,
      categoria,
      quantidade: qtd,
      usa_gas: usaGas,
      gas_litros_un: gasLitros,
      pacote_qtd: pacoteQtd,
      pacote_preco: pacotePreco,
      aplica_perda: aplicaPerda,
      cor: String(raw.cor || '').trim().slice(0, 60) || null,
      ordem: ordem++,
    });
  }
  return out;
}

export async function salvarCotacao(env, u, id, b) {
  await exigirAcessoCotacao(env, u, 'decor_cotacao_salvar');
  const titulo = String(b?.titulo || '').trim();
  if (!titulo) throw new Erro(400, 'Informe o título da decoração / evento.');

  const p = await params(env);
  let clienteId = b?.cliente_id ? Number(b.cliente_id) : null;
  let clienteNome = String(b?.cliente_nome || '').trim() || null;
  let clienteTel = String(b?.cliente_telefone || '').trim() || null;
  if (clienteId && (!clienteNome || !clienteTel)) {
    const cli = await env.DB.prepare(`SELECT nome, whatsapp, telefone FROM clientes WHERE id = ?`).bind(clienteId).first();
    if (cli) {
      if (!clienteNome) clienteNome = cli.nome;
      if (!clienteTel) clienteTel = cli.whatsapp || cli.telefone || null;
    } else {
      clienteId = null;
    }
  }

  const itens = await resolverItens(env, u, b?.itens || []);
  const minutos = Math.max(0, Math.round(num(b?.minutos_mao_obra || 0)));
  const entrega = round2(Math.max(0, num(b?.valor_entrega || 0)));
  const gasExtra = round2(Math.max(0, num(b?.gas_extra_m3 || 0)));
  const desconto = round2(Math.max(0, num(b?.desconto || 0)));
  const valorManual = b?.valor_manual != null && b?.valor_manual !== '' ? round2(Math.max(0, num(b.valor_manual))) : null;

  const calc = calcularCotacaoDecoracao(itens, { minutos, entrega, gasExtraM3: gasExtra, desconto, valorManual }, p);
  const validadePadrao = somarDias(hojeBR(), Math.max(1, num(p.decor_validade_dias || 7)));
  const validade = String(b?.validade || '').trim() || validadePadrao;
  const dataEvento = String(b?.data_evento || '').trim() || null;
  const localEvento = String(b?.local_evento || '').trim() || null;
  const obs = String(b?.observacoes || '').trim() || null;
  const obsInt = String(b?.observacoes_internas || '').trim() || null;

  let cotId = id ? Number(id) : null;
  if (cotId) {
    const ex = await env.DB.prepare(`SELECT id, status FROM decor_cotacoes WHERE id = ?`).bind(cotId).first();
    if (!ex) throw new Erro(404, 'Cotação não encontrada.');
    if (['cancelada'].includes(ex.status) && !u?.gestao) throw new Erro(409, 'Cotação cancelada não pode ser editada.');
    await env.DB.prepare(`
      UPDATE decor_cotacoes
      SET titulo=?, cliente_id=?, cliente_nome=?, cliente_telefone=?, data_evento=?, local_evento=?,
          minutos_mao_obra=?, valor_entrega=?, gas_extra_m3=?, desconto=?, valor_manual=?,
          custo_materiais=?, custo_perda=?, gas_m3_total=?, custo_gas=?, custo_mao_obra=?, custo_base=?,
          margem_pct=?, preco_calculado=?, preco_final=?, validade=?, observacoes=?, observacoes_internas=?,
          atualizado_em=datetime('now')
      WHERE id=?
    `).bind(
      titulo, clienteId, clienteNome, clienteTel, dataEvento, localEvento,
      minutos, entrega, gasExtra, desconto, valorManual,
      calc.custo_materiais, calc.custo_perda, calc.gas_m3_total, calc.custo_gas, calc.custo_mao_obra, calc.custo_base,
      calc.margem_pct, calc.preco_calculado, calc.preco_final, validade, obs, obsInt,
      cotId,
    ).run();
    await env.DB.prepare(`DELETE FROM decor_cotacao_itens WHERE cotacao_id = ?`).bind(cotId).run();
    await registrar(env, u.id, 'decor_cotacao_editada', `cotacao ${cotId}`, `${titulo} · R$ ${calc.preco_final}`);
  } else {
    const codigo = await proximoCodigoOrcamento(env);
    const token = tokenAleatorio(16);
    const r = await env.DB.prepare(`
      INSERT INTO decor_cotacoes (
        codigo, titulo, cliente_id, cliente_nome, cliente_telefone, data_evento, local_evento,
        minutos_mao_obra, valor_entrega, gas_extra_m3, desconto, valor_manual,
        custo_materiais, custo_perda, gas_m3_total, custo_gas, custo_mao_obra, custo_base,
        margem_pct, preco_calculado, preco_final, status, validade, observacoes, observacoes_internas,
        token, criado_por
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'rascunho',?,?,?,?,?)
    `).bind(
      codigo, titulo, clienteId, clienteNome, clienteTel, dataEvento, localEvento,
      minutos, entrega, gasExtra, desconto, valorManual,
      calc.custo_materiais, calc.custo_perda, calc.gas_m3_total, calc.custo_gas, calc.custo_mao_obra, calc.custo_base,
      calc.margem_pct, calc.preco_calculado, calc.preco_final, validade, obs, obsInt,
      token, u.id,
    ).run();
    cotId = r.meta.last_row_id;
    await registrar(env, u.id, 'decor_cotacao_criada', codigo, `${titulo} · R$ ${calc.preco_final}`);
  }

  if (itens.length) {
    await env.DB.batch(itens.map((it) => env.DB.prepare(`
      INSERT INTO decor_cotacao_itens (
        cotacao_id, insumo_id, descricao, categoria, quantidade, usa_gas, gas_litros_un,
        pacote_qtd, pacote_preco, aplica_perda, cor, ordem
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(
      cotId, it.insumo_id, it.descricao, it.categoria, it.quantidade, it.usa_gas, it.gas_litros_un,
      it.pacote_qtd, it.pacote_preco, it.aplica_perda, it.cor, it.ordem,
    )));
  }

  return detalheCotacao(env, u, cotId);
}

export async function atualizarStatusCotacao(env, u, id, b) {
  await exigirAcessoCotacao(env, u, 'decor_cotacao_status');
  const status = String(b?.status || '').trim();
  if (!STATUS_VALIDOS.has(status)) throw new Erro(400, 'Status de cotação inválido.');
  const ex = await env.DB.prepare(`SELECT id, codigo, status FROM decor_cotacoes WHERE id = ?`).bind(Number(id)).first();
  if (!ex) throw new Erro(404, 'Cotação não encontrada.');
  await env.DB.prepare(`UPDATE decor_cotacoes SET status=?, vendido_em = CASE WHEN ? = 'aprovada' THEN COALESCE(vendido_em, datetime('now')) ELSE vendido_em END, atualizado_em=datetime('now') WHERE id=?`).bind(status, status, Number(id)).run();
  await registrar(env, u.id, 'decor_cotacao_status', ex.codigo, `${ex.status} → ${status}`);
  return detalheCotacao(env, u, Number(id));
}

export async function duplicarCotacao(env, u, id) {
  await exigirAcessoCotacao(env, u, 'decor_cotacao_duplicar');
  const [cot, itRes] = await Promise.all([
    env.DB.prepare(`SELECT * FROM decor_cotacoes WHERE id = ?`).bind(Number(id)).first(),
    env.DB.prepare(`SELECT * FROM decor_cotacao_itens WHERE cotacao_id = ? ORDER BY ordem ASC, id ASC`).bind(Number(id)).all(),
  ]);
  if (!cot) throw new Erro(404, 'Cotação não encontrada.');
  return salvarCotacao(env, u, null, {
    titulo: `${cot.titulo} (Cópia)`,
    cliente_id: cot.cliente_id,
    cliente_nome: cot.cliente_nome,
    cliente_telefone: cot.cliente_telefone,
    data_evento: cot.data_evento,
    local_evento: cot.local_evento,
    minutos_mao_obra: cot.minutos_mao_obra,
    valor_entrega: cot.valor_entrega,
    gas_extra_m3: cot.gas_extra_m3,
    desconto: cot.desconto,
    valor_manual: cot.valor_manual,
    observacoes: cot.observacoes,
    observacoes_internas: cot.observacoes_internas,
    itens: itRes.results || [],
  });
}

// ---------- 3. ORÇAMENTO COMERCIAL PÚBLICO (/orcamento/:token) ----------
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[x]));
const brl = (v) => 'R$ ' + num(v).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dataBR = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : 'A combinar');

export async function paginaPublicaOrcamento(env, token) {
  const cot = await env.DB.prepare(`SELECT * FROM decor_cotacoes WHERE token = ?`).bind(String(token || '')).first();
  if (!cot) return null;
  const itens = (await env.DB.prepare(`SELECT descricao, categoria, quantidade, usa_gas, cor FROM decor_cotacao_itens WHERE cotacao_id = ? ORDER BY ordem ASC, id ASC`).bind(cot.id).all()).results || [];
  const p = await params(env);
  const wpp = String(p.empresa_whatsapp || '').replace(/\D+/g, '');
  const temFotoModelo = cot.modelo_id
    ? !!(await env.DB.prepare(`SELECT 1 ok FROM decor_modelos WHERE id = ? AND foto IS NOT NULL AND foto != ''`).bind(cot.modelo_id).first())
    : false;

  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Orçamento ${esc(cot.codigo)} · Play Balão</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f4f6f9;color:#0f172a;padding:18px}
  .doc{max-width:740px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:18px;overflow:hidden;box-shadow:0 10px 30px rgba(15,23,42,.08)}
  .hd{background:#0b3d52;color:#fff;padding:24px 26px;display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap}
  .hd-l{display:flex;align-items:center;gap:12px}
  .hd img{width:46px;height:46px;border-radius:12px;background:#fff}
  .hd h1{margin:0;font-size:20px;letter-spacing:-.02em}
  .hd .sub{font-size:13px;opacity:.85;margin-top:2px}
  .cod{font-family:ui-monospace,monospace;font-size:13px;font-weight:700;background:rgba(255,255,255,.15);padding:6px 12px;border-radius:99px}
  .bd{padding:24px 26px}
  .meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-bottom:20px;font-size:13.5px}
  .meta b{display:block;font-size:11px;text-transform:uppercase;color:#64748b;letter-spacing:.04em;margin-bottom:2px}
  h2{font-size:15px;margin:0 0 10px;color:#0b3d52;text-transform:uppercase;letter-spacing:.04em}
  table{width:100%;border-collapse:collapse;margin-bottom:18px}
  th,td{padding:10px 8px;border-bottom:1px solid #f1f5f9;text-align:left;font-size:14px}
  th{font-size:11.5px;text-transform:uppercase;color:#64748b}
  .qtd{text-align:right;font-weight:700;width:72px}
  .tag{display:inline-block;padding:2px 8px;border-radius:99px;font-size:11.5px;font-weight:600;background:#e0f2fe;color:#0369a1;margin-left:6px}
  .tot{background:#f0f9ff;border:1px solid #bae6fd;border-radius:14px;padding:18px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px}
  .tot-v{font-size:28px;font-weight:800;color:#0b3d52}
  .obs{margin-top:16px;padding:12px 14px;border-radius:10px;background:#fffbeb;border:1px solid #fde68a;font-size:13.5px;color:#78350f}
  .aprov{margin-top:22px;padding:18px;border-radius:14px;border:1.5px solid #cbd5e1;background:#fafbfd}
  .aprov.ok{background:#ecfdf5;border-color:#6ee7b7;color:#065f46}
  .row{display:flex;gap:10px;flex-wrap:wrap;margin-top:12px}
  input{flex:1;min-width:180px;padding:10px 12px;border:1.5px solid #cbd5e1;border-radius:10px;font-size:14px}
  button,.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:11px 18px;border-radius:10px;border:0;font-weight:700;font-size:14px;cursor:pointer;text-decoration:none}
  .btn-pri{background:#0b3d52;color:#fff}
  .btn-ok{background:#047857;color:#fff}
  .btn-sec{background:#e2e8f0;color:#0f172a}
  @media print{body{background:#fff;padding:0}.doc{box-shadow:none;border:0}.no-print{display:none!important}}
  @media (max-width:600px){body{padding:8px}.meta{grid-template-columns:1fr}.hd,.bd{padding:18px}}
</style></head><body>
<div class="doc">
  <div class="hd">
    <div class="hd-l"><img src="/logo.png" alt="Play Balão"><div><h1>Play Balão</h1><div class="sub">Orçamento de Decoração com Balões</div></div></div>
    <div class="cod">${esc(cot.codigo)}</div>
  </div>
  <div class="bd">
    <h1 style="font-size:21px;margin:0 0 14px">${esc(cot.titulo)}</h1>
    ${temFotoModelo ? `<img src="/orcamento/${esc(cot.token)}/foto" alt="Foto de referência da decoração" style="width:100%;max-height:420px;object-fit:cover;border-radius:14px;border:1px solid #e2e8f0;margin-bottom:16px">` : ''}
    <div class="meta">
      <div><b>Cliente</b>${esc(cot.cliente_nome || 'A definir')}</div>
      <div><b>Data do evento</b>${dataBR(cot.data_evento)}</div>
      <div><b>Local</b>${esc(cot.local_evento || 'A combinar')}</div>
      <div><b>Validade da proposta</b>${dataBR(cot.validade)}</div>
    </div>

    <h2>Composição da Decoração</h2>
    <table>
      <thead><tr><th>Item / Descrição</th><th class="qtd">Qtd.</th></tr></thead>
      <tbody>
        ${itens.map((i) => `<tr>
          <td><b>${esc(i.descricao)}</b>${i.cor ? ` <span style="color:#475569">· ${esc(i.cor)}</span>` : ''}${i.usa_gas ? `<span class="tag">Gás Hélio</span>` : ''}</td>
          <td class="qtd">${Number(i.quantidade).toLocaleString('pt-BR')}</td>
        </tr>`).join('') || `<tr><td colspan="2" style="color:#64748b">Decoração personalizada conforme combinado.</td></tr>`}
        ${num(cot.valor_entrega) > 0 ? `<tr><td><b>Entrega e montagem no local</b></td><td class="qtd">Incluso</td></tr>` : ''}
      </tbody>
    </table>

    <div class="tot">
      <div>
        <div style="font-size:12px;font-weight:700;text-transform:uppercase;color:#0369a1">Investimento total</div>
        ${num(cot.desconto) > 0 && num(cot.preco_calculado) > num(cot.preco_final) ? `<div style="font-size:13px;color:#475569;margin-top:2px">De <s>${brl(cot.preco_calculado)}</s> com condição especial</div>` : ''}
      </div>
      <div class="tot-v">${brl(cot.preco_final)}</div>
    </div>

    ${cot.observacoes ? `<div class="obs"><b>Observações:</b> ${esc(cot.observacoes)}</div>` : ''}

    ${cot.aprovado_em ? `<div class="aprov ok">
      <b>Orçamento aprovado online ✓</b>
      <div style="font-size:13px;margin-top:4px">Aprovado por <b>${esc(cot.aprovado_nome || '')}</b> em ${esc(String(cot.aprovado_em).slice(0, 16))}. Nossa equipe entrará em contato para confirmar os detalhes.</div>
    </div>` : `<div class="aprov no-print" id="box-aprov">
      <b>Gostou da proposta? Aprove online agora</b>
      <form class="row" onsubmit="aprovar(event)">
        <input name="nome" required placeholder="Seu nome completo" value="${esc(cot.cliente_nome || '')}">
        <input name="telefone" placeholder="Seu WhatsApp" value="${esc(cot.cliente_telefone || '')}">
        <button class="btn btn-ok" type="submit">Aprovar Orçamento ✓</button>
      </form>
      <div id="msg-aprov" style="font-size:13px;margin-top:8px;font-weight:600"></div>
    </div>`}

    <div class="row no-print" style="margin-top:16px">
      <button class="btn btn-sec" onclick="window.print()">Imprimir / Salvar PDF</button>
      ${wpp ? `<a class="btn btn-pri" target="_blank" href="https://wa.me/${wpp.startsWith('55') ? wpp : '55' + wpp}?text=${encodeURIComponent(`Olá! Estou vendo o orçamento ${cot.codigo} (${cot.titulo}) no valor de ${brl(cot.preco_final)}.`)}">Falar no WhatsApp</a>` : ''}
    </div>
  </div>
</div>
<script>
async function aprovar(e){
  e.preventDefault();
  const f = e.target;
  const msg = document.getElementById('msg-aprov');
  msg.textContent = 'Registrando aprovação...';
  try{
    const r = await fetch('/api/publico/orcamento/${esc(cot.token)}/aprovar', {
      method:'POST', headers:{'Content-Type':'application/json','X-Play-OS':'1'},
      body: JSON.stringify({ nome: f.nome.value, telefone: f.telefone.value })
    });
    const d = await r.json();
    if(!r.ok) throw new Error(d.erro || 'Não foi possível aprovar.');
    location.reload();
  }catch(err){ msg.style.color='#b91c1c'; msg.textContent = err.message; }
}
</script></body></html>`;
}

export async function aprovarPublicoOrcamento(env, token, b, ip = null) {
  const cot = await env.DB.prepare(`SELECT id, codigo, status, aprovado_em FROM decor_cotacoes WHERE token = ?`).bind(String(token || '')).first();
  if (!cot) throw new Erro(404, 'Orçamento não encontrado.');
  if (cot.status === 'cancelada') throw new Erro(409, 'Este orçamento foi cancelado.');
  const nome = String(b?.nome || '').trim();
  if (!nome) throw new Erro(400, 'Informe seu nome para confirmar a aprovação.');
  const tel = String(b?.telefone || '').trim() || null;
  await env.DB.prepare(`
    UPDATE decor_cotacoes
    SET status='aprovada', aprovado_em=datetime('now'), vendido_em=COALESCE(vendido_em, datetime('now')), aprovado_nome=?, aprovado_tel=?, aprovado_ip=?, atualizado_em=datetime('now')
    WHERE id=?
  `).bind(nome, tel, ip, cot.id).run();
  await registrar(env, null, 'decor_cotacao_aprovada_publico', cot.codigo, `Aprovado online por ${nome}${ip ? ` (${ip})` : ''}`);
  return { ok: true, codigo: cot.codigo };
}


// ======================================================================================
// CATÁLOGO DE DECORAÇÕES COM FOTO (pedido do Jow, 14/12/2026)
// "Usar as fotos de referência nossa como catálogo: reaproveitar a decoração que está no catálogo
//  ou criar um modelo novo e colocar a foto. Serve para precificar, quantificar quantas e quais
//  decorações a gente vende e ajudar o Álvaro a separar o que tem que colocar."
// ======================================================================================
export const TIPOS_DECOR = {
  arco: 'Arco',
  painel: 'Painel / parede',
  coluna: 'Coluna / totem',
  buque: 'Buquê com hélio',
  centro_mesa: 'Centro de mesa',
  bubble: 'Bubble personalizado',
  numero: 'Número / letra',
  teto: 'Teto / cascata',
  kit: 'Kit festa',
  outro: 'Outro',
};
const RE_FOTO = /^data:image\/(jpeg|jpg|png|webp);base64,/i;

function validarFoto(v, max, rotulo) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  if (!RE_FOTO.test(s)) throw new Erro(400, `${rotulo} inválida. Envie uma imagem JPG, PNG ou WebP.`);
  if (s.length > max) throw new Erro(400, `${rotulo} muito grande. Tire a foto de novo (o sistema compacta sozinho).`);
  return s;
}

function podeSepararDecor(u) {
  return !!(u?.gestao || pode(u, 'separacao') || pode(u, 'cotacoes') || pode(u, 'producao_decor'));
}

async function itensDosModelos(env, ids) {
  const mapa = new Map();
  if (!ids.length) return mapa;
  for (let i = 0; i < ids.length; i += 80) {
    const parte = ids.slice(i, i + 80);
    const rows = (await env.DB.prepare(`SELECT * FROM decor_modelo_itens WHERE modelo_id IN (${parte.map(() => '?').join(',')}) ORDER BY ordem, id`).bind(...parte).all()).results || [];
    for (const r of rows) {
      if (!mapa.has(r.modelo_id)) mapa.set(r.modelo_id, []);
      mapa.get(r.modelo_id).push(r);
    }
  }
  return mapa;
}

function precoDoModelo(m, itens, p, quantidade = 1) {
  const q = Math.max(1, Math.round(num(quantidade) || 1));
  return calcularCotacaoDecoracao(
    itens.map((i) => ({ ...i, quantidade: num(i.quantidade) * q })),
    { minutos: num(m.minutos_mao_obra) * q, entrega: num(m.valor_entrega) },
    p,
  );
}

export async function listarModelos(env, u, q = null) {
  await exigirAcessoCotacao(env, u, 'decor_modelos');
  const where = [];
  const bind = [];
  if (!(u?.gestao && q?.get('todos') === '1')) where.push('m.ativo = 1');
  const tipo = String(q?.get('tipo') || '').trim();
  if (tipo && TIPOS_DECOR[tipo]) { where.push('m.tipo = ?'); bind.push(tipo); }
  const busca = String(q?.get('q') || '').trim();
  if (busca) { where.push('(m.nome LIKE ? OR COALESCE(m.descricao, \'\') LIKE ?)'); bind.push(`%${busca}%`, `%${busca}%`); }
  const [rowsRes, p] = await Promise.all([
    env.DB.prepare(`
      SELECT m.id, m.nome, m.tipo, m.descricao, m.minutos_mao_obra, m.valor_entrega, m.ativo, m.atualizado_em,
        CASE WHEN m.foto_mini IS NOT NULL AND m.foto_mini != '' THEN 1 ELSE 0 END tem_foto,
        (SELECT count(*) FROM decor_cotacoes c WHERE c.modelo_id = m.id AND c.status = 'aprovada') vendas_qtd,
        (SELECT COALESCE(SUM(c.quantidade), 0) FROM decor_cotacoes c WHERE c.modelo_id = m.id AND c.status = 'aprovada') unidades_vendidas
      FROM decor_modelos m
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY vendas_qtd DESC, m.nome ASC
      LIMIT 300
    `).bind(...bind).all(),
    params(env),
  ]);
  const rows = rowsRes.results || [];
  const itens = await itensDosModelos(env, rows.map((r) => r.id));
  const ehGestao = !!u?.gestao;
  return {
    tipos: TIPOS_DECOR,
    modelos: rows.map((m) => {
      const its = itens.get(m.id) || [];
      const calc = precoDoModelo(m, its, p);
      const base = {
        ...m,
        tipo_nome: TIPOS_DECOR[m.tipo] || m.tipo,
        itens_qtd: its.length,
        preco_sugerido: calc.preco_final,
        gas_m3: calc.gas_m3_total,
      };
      if (ehGestao) {
        base.custo_base = calc.custo_base;
        base.margem_pct = calc.margem_pct;
        base.itens_sem_custo = its.filter((i) => !(Number(i.pacote_preco) > 0)).length;
      }
      return base;
    }),
  };
}

export async function detalheModelo(env, u, id) {
  await exigirAcessoCotacao(env, u, 'decor_modelo_detalhe');
  const m = await env.DB.prepare(`
    SELECT id, nome, tipo, descricao, minutos_mao_obra, valor_entrega, ativo, criado_em, atualizado_em,
      CASE WHEN foto IS NOT NULL AND foto != '' THEN 1 ELSE 0 END tem_foto
    FROM decor_modelos WHERE id = ?
  `).bind(Number(id)).first();
  if (!m) throw new Erro(404, 'Modelo não encontrado no catálogo.');
  const [itRes, p, vend] = await Promise.all([
    env.DB.prepare(`SELECT * FROM decor_modelo_itens WHERE modelo_id = ? ORDER BY ordem, id`).bind(m.id).all(),
    params(env),
    env.DB.prepare(`SELECT count(*) n, COALESCE(SUM(quantidade), 0) un, COALESCE(SUM(preco_final), 0) valor FROM decor_cotacoes WHERE modelo_id = ? AND status = 'aprovada'`).bind(m.id).first(),
  ]);
  const itens = itRes.results || [];
  const calc = precoDoModelo(m, itens, p);
  const ehGestao = !!u?.gestao;
  const linhas = calc.linhas.map((l) => {
    if (ehGestao) return l;
    const { pacote_preco, preco_unit, custo_gas_item, subtotal_custo, ...resto } = l;
    return resto;
  });
  return {
    ...m,
    tipo_nome: TIPOS_DECOR[m.tipo] || m.tipo,
    itens: linhas,
    preco_sugerido: calc.preco_final,
    gas_m3: calc.gas_m3_total,
    vendas: { qtd: Number(vend?.n || 0), unidades: Number(vend?.un || 0), valor: round2(num(vend?.valor)) },
    ...(ehGestao ? { custo_base: calc.custo_base, margem_pct: calc.margem_pct, lucro_reais: calc.lucro_reais } : {}),
  };
}

// Vendedora cria modelo novo com a foto da decoração; custos dos insumos continuam só com a gestão.
export async function salvarModelo(env, u, id, b = {}, opc = {}) {
  await exigirAcessoCotacao(env, u, 'decor_modelo_salvar');
  const nome = String(b.nome || '').trim().slice(0, 120);
  if (!nome) throw new Erro(400, 'Dê um nome para a decoração (ex.: Arco orgânico 3 m).');
  const tipo = TIPOS_DECOR[b.tipo] ? b.tipo : 'outro';
  const descricao = String(b.descricao || '').trim().slice(0, 600) || null;
  const minutos = Math.max(0, Math.round(num(b.minutos_mao_obra || 0)));
  const entrega = round2(Math.max(0, num(b.valor_entrega || 0)));
  const foto = validarFoto(b.foto, 600000, 'Foto');
  const fotoMini = validarFoto(b.foto_mini, 90000, 'Miniatura da foto');
  if (foto && !fotoMini) throw new Erro(400, 'Envie a foto pelo sistema para gerar a miniatura do catálogo.');
  const itens = await resolverItens(env, u, b.itens || []);
  let modeloId = id ? Number(id) : null;
  // A equipe não vê custo: item personalizado mantém o custo que a gestão já cadastrou (no modelo ou no orçamento de origem)
  if (!u?.gestao && itens.some((i) => !i.insumo_id)) {
    const conhecidos = [...(opc.custosAvulsos || [])];
    if (modeloId) {
      const ant = (await env.DB.prepare(`SELECT descricao, pacote_preco, pacote_qtd FROM decor_modelo_itens WHERE modelo_id = ? AND insumo_id IS NULL`).bind(modeloId).all()).results || [];
      conhecidos.push(...ant);
    }
    const porDesc = new Map(conhecidos.filter((x) => num(x.pacote_preco) > 0).map((x) => [String(x.descricao || '').trim().toLowerCase(), x]));
    for (const it of itens) {
      const k = porDesc.get(String(it.descricao || '').trim().toLowerCase());
      if (!it.insumo_id && k) { it.pacote_preco = num(k.pacote_preco); it.pacote_qtd = Math.max(1, num(k.pacote_qtd)); }
    }
  }
  if (modeloId) {
    const ex = await env.DB.prepare(`SELECT id, ativo FROM decor_modelos WHERE id = ?`).bind(modeloId).first();
    if (!ex) throw new Erro(404, 'Modelo não encontrado no catálogo.');
    const ativo = b.ativo === undefined ? ex.ativo : (b.ativo ? 1 : 0);
    if (ativo !== ex.ativo && !u?.gestao) throw new Erro(403, 'Só a gestão tira um modelo do catálogo.');
    const sets = ['nome = ?', 'tipo = ?', 'descricao = ?', 'minutos_mao_obra = ?', 'valor_entrega = ?', 'ativo = ?', "atualizado_em = datetime('now')"];
    const vals = [nome, tipo, descricao, minutos, entrega, ativo];
    if (foto) { sets.push('foto = ?', 'foto_mini = ?'); vals.push(foto, fotoMini); } else if (b.remover_foto) { sets.push('foto = NULL', 'foto_mini = NULL'); }
    await env.DB.prepare(`UPDATE decor_modelos SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, modeloId).run();
    await env.DB.prepare(`DELETE FROM decor_modelo_itens WHERE modelo_id = ?`).bind(modeloId).run();
    await registrar(env, u.id, 'decor_modelo_editado', `modelo ${modeloId}`, nome);
  } else {
    const r = await env.DB.prepare(`
      INSERT INTO decor_modelos (nome, tipo, descricao, foto, foto_mini, minutos_mao_obra, valor_entrega, criado_por)
      VALUES (?,?,?,?,?,?,?,?)
    `).bind(nome, tipo, descricao, foto, fotoMini, minutos, entrega, u.id).run();
    modeloId = r.meta.last_row_id;
    await registrar(env, u.id, 'decor_modelo_criado', `modelo ${modeloId}`, nome);
  }
  if (itens.length) {
    await env.DB.batch(itens.map((it, i) => env.DB.prepare(`
      INSERT INTO decor_modelo_itens (modelo_id, insumo_id, descricao, categoria, quantidade, usa_gas, gas_litros_un, pacote_qtd, pacote_preco, aplica_perda, cor, ordem)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(modeloId, it.insumo_id, it.descricao, it.categoria, it.quantidade, it.usa_gas, it.gas_litros_un, it.pacote_qtd, it.pacote_preco, it.aplica_perda, it.cor, i)));
  }
  return detalheModelo(env, u, modeloId);
}

// Fotos do catálogo inicial (vindas do Drive da Play) ficam como arquivo em public/catalogo e o banco guarda
// só o caminho: a rota da foto redireciona para o arquivo. Foto nova, pelo editor, continua indo para o banco.
const RE_FOTO_ARQUIVO = /^\/catalogo\/(mini\/)?[a-z0-9][a-z0-9-]{0,80}\.jpg$/;
function fotoGuardada(valor) {
  const s = String(valor || '');
  if (RE_FOTO_ARQUIVO.test(s)) return { redirect: s };
  return dataUrlParaBytes(s);
}

export async function fotoModelo(env, id, mini = false) {
  const row = await env.DB.prepare(`SELECT ${mini ? 'COALESCE(foto_mini, foto)' : 'COALESCE(foto, foto_mini)'} f FROM decor_modelos WHERE id = ?`).bind(Number(id)).first();
  if (!row?.f) return null;
  return fotoGuardada(row.f);
}

export async function fotoOrcamentoPublico(env, token) {
  const row = await env.DB.prepare(`SELECT COALESCE(m.foto, m.foto_mini) f FROM decor_cotacoes c JOIN decor_modelos m ON m.id = c.modelo_id WHERE c.token = ?`).bind(String(token || '')).first();
  if (!row?.f) return null;
  return fotoGuardada(row.f);
}

function dataUrlParaBytes(dataUrl) {
  const m = /^data:(image\/[a-z+.-]+);base64,(.*)$/is.exec(String(dataUrl));
  if (!m) return null;
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { tipo: m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase(), bytes };
}

// Venda a partir do catálogo: copia a composição do modelo (× quantidade) para um orçamento novo.
export async function venderModelo(env, u, modeloId, b = {}) {
  await exigirAcessoCotacao(env, u, 'decor_modelo_vender');
  const m = await env.DB.prepare(`SELECT * FROM decor_modelos WHERE id = ? AND ativo = 1`).bind(Number(modeloId)).first();
  if (!m) throw new Erro(404, 'Modelo não encontrado no catálogo.');
  const itens = (await env.DB.prepare(`SELECT * FROM decor_modelo_itens WHERE modelo_id = ? ORDER BY ordem, id`).bind(m.id).all()).results || [];
  const qtd = Math.max(1, Math.min(500, Math.round(num(b.quantidade || 1))));
  const cor = String(b.cores || '').trim().slice(0, 60);
  const cot = await salvarCotacao(env, u, null, {
    titulo: String(b.titulo || '').trim() || (qtd > 1 ? `${m.nome} × ${qtd}` : m.nome),
    cliente_id: b.cliente_id || null,
    cliente_nome: b.cliente_nome,
    cliente_telefone: b.cliente_telefone,
    data_evento: b.data_evento,
    local_evento: b.local_evento,
    minutos_mao_obra: num(m.minutos_mao_obra) * qtd,
    valor_entrega: b.valor_entrega !== undefined && b.valor_entrega !== '' ? b.valor_entrega : m.valor_entrega,
    observacoes: b.observacoes,
    itens: itens.map((i) => ({
      insumo_id: i.insumo_id, descricao: i.descricao, categoria: i.categoria, quantidade: num(i.quantidade) * qtd,
      usa_gas: i.usa_gas, gas_litros_un: i.gas_litros_un, pacote_qtd: i.pacote_qtd, pacote_preco: u?.gestao ? i.pacote_preco : undefined,
      aplica_perda: i.aplica_perda, cor: cor && ['latex', 'bubble', 'foil'].includes(i.categoria) ? cor : i.cor,
    })),
  });
  // Item avulso do modelo (sem insumo do catálogo) guarda o custo cadastrado pela gestão
  if (!u?.gestao && itens.some((i) => !i.insumo_id && num(i.pacote_preco) > 0)) {
    await env.DB.batch(itens.filter((x) => !x.insumo_id).map((i) => env.DB.prepare(
      `UPDATE decor_cotacao_itens SET pacote_preco = ?, pacote_qtd = ? WHERE cotacao_id = ? AND insumo_id IS NULL AND descricao = ?`,
    ).bind(i.pacote_preco, i.pacote_qtd, cot.id, i.descricao)));
    await recalcularCotacao(env, cot.id);
  }
  // "Venda fechada": o cliente já decidiu (balcão / WhatsApp) — entra direto como vendida.
  const fechada = !!b.fechada;
  await env.DB.prepare(`
    UPDATE decor_cotacoes SET modelo_id = ?, tipo = ?, quantidade = ?,
      status = CASE WHEN ? THEN 'aprovada' ELSE status END,
      vendido_em = CASE WHEN ? THEN COALESCE(vendido_em, datetime('now')) ELSE vendido_em END
    WHERE id = ?
  `).bind(m.id, m.tipo, qtd, fechada ? 1 : 0, fechada ? 1 : 0, cot.id).run();
  await registrar(env, u.id, 'decor_venda_modelo', cot.codigo, `${m.nome} × ${qtd}${fechada ? ' · venda fechada' : ' · orçamento'}`);
  return detalheCotacao(env, u, cot.id);
}

async function recalcularCotacao(env, cotId) {
  const [cot, itRes, p] = await Promise.all([
    env.DB.prepare(`SELECT * FROM decor_cotacoes WHERE id = ?`).bind(cotId).first(),
    env.DB.prepare(`SELECT * FROM decor_cotacao_itens WHERE cotacao_id = ? ORDER BY ordem, id`).bind(cotId).all(),
    params(env),
  ]);
  const calc = calcularCotacaoDecoracao(itRes.results || [], {
    minutos: cot.minutos_mao_obra, entrega: cot.valor_entrega, gasExtraM3: cot.gas_extra_m3, desconto: cot.desconto, valorManual: cot.valor_manual,
  }, p);
  await env.DB.prepare(`
    UPDATE decor_cotacoes SET custo_materiais=?, custo_perda=?, gas_m3_total=?, custo_gas=?, custo_mao_obra=?, custo_base=?, margem_pct=?, preco_calculado=?, preco_final=? WHERE id=?
  `).bind(calc.custo_materiais, calc.custo_perda, calc.gas_m3_total, calc.custo_gas, calc.custo_mao_obra, calc.custo_base, calc.margem_pct, calc.preco_calculado, calc.preco_final, cotId).run();
}

// Decoração feita sob medida vira modelo do catálogo, com a foto.
export async function cotacaoParaModelo(env, u, cotId, b = {}) {
  await exigirAcessoCotacao(env, u, 'decor_cotacao_modelo');
  const cot = await env.DB.prepare(`SELECT * FROM decor_cotacoes WHERE id = ?`).bind(Number(cotId)).first();
  if (!cot) throw new Erro(404, 'Orçamento não encontrado.');
  const itens = (await env.DB.prepare(`SELECT * FROM decor_cotacao_itens WHERE cotacao_id = ? ORDER BY ordem, id`).bind(cot.id).all()).results || [];
  const div = Math.max(1, Number(cot.quantidade || 1));
  const revisados = Array.isArray(b.itens) && b.itens.length ? b.itens : null;
  const modelo = await salvarModelo(env, u, null, {
    nome: String(b.nome || '').trim() || cot.titulo,
    tipo: b.tipo,
    descricao: b.descricao,
    foto: b.foto,
    foto_mini: b.foto_mini,
    minutos_mao_obra: b.minutos_mao_obra !== undefined ? b.minutos_mao_obra : num(cot.minutos_mao_obra) / div,
    valor_entrega: b.valor_entrega !== undefined ? b.valor_entrega : cot.valor_entrega,
    itens: revisados || itens.map((i) => ({ ...i, quantidade: Math.max(1, Math.round(num(i.quantidade) / div)) })),
  }, { custosAvulsos: itens.filter((i) => !i.insumo_id) });
  await env.DB.prepare(`UPDATE decor_cotacoes SET modelo_id = ?, tipo = ? WHERE id = ?`).bind(modelo.id, modelo.tipo, cot.id).run();
  return modelo;
}

// ---------- LISTA DE SEPARAÇÃO (estoque) ----------
// Por OS (?os_id=), por orçamentos (?ids=1,2) ou do dia (?data=AAAA-MM-DD: decorações nas OS da data
// + aprovadas com evento na data que ainda não estão em OS — retirada no balcão).
export async function listaSeparacaoDecor(env, u, q = null) {
  if (!podeSepararDecor(u)) {
    await registrar(env, u?.id, 'acesso_negado', 'decor_separacao', 'Sem permissão para ver a separação de decoração');
    throw new Erro(403, 'Sem acesso à separação de decoração.');
  }
  const osId = Number(q?.get('os_id') || 0);
  const ids = String(q?.get('ids') || '').split(',').map(Number).filter((n) => n > 0).slice(0, 60);
  const data = /^\d{4}-\d{2}-\d{2}$/.test(String(q?.get('data') || '')) ? q.get('data') : null;
  let where;
  let bind;
  if (osId) { where = 'c.os_id = ?'; bind = [osId]; }
  else if (ids.length) { where = `c.id IN (${ids.map(() => '?').join(',')})`; bind = ids; }
  else {
    const d = data || hojeBR();
    where = `((o.id IS NOT NULL AND o.status NOT IN ('cancelada') AND o.data_prevista = ?) OR (c.os_id IS NULL AND c.status = 'aprovada' AND c.data_evento = ?))`;
    bind = [d, d];
  }
  const rows = (await env.DB.prepare(`
    SELECT c.id, c.codigo, c.titulo, c.status, c.cliente_nome, c.quantidade, c.tipo, c.modelo_id, c.data_evento, c.local_evento,
      c.separado_em, c.gas_m3_total, c.observacoes_internas, c.os_id,
      o.numero os_numero, o.turno os_turno, o.data_prevista os_data, o.status os_status,
      m.nome modelo_nome, m.atualizado_em modelo_versao, CASE WHEN m.foto_mini IS NOT NULL AND m.foto_mini != '' THEN 1 ELSE 0 END tem_foto
    FROM decor_cotacoes c
    LEFT JOIN ordens_servico o ON o.id = c.os_id
    LEFT JOIN decor_modelos m ON m.id = c.modelo_id
    WHERE c.status NOT IN ('cancelada','perdida') AND ${where}
    ORDER BY COALESCE(o.turno, 'zz'), c.id
    LIMIT 80
  `).bind(...bind).all()).results || [];
  const p = await params(env);
  const perda = Math.max(0, num(p.decor_perda_pct ?? 10)) / 100;
  // Itens de todas as decorações numa consulta só (no máximo 80 decorações → cabe no limite de 100 parâmetros)
  const itensPorCot = new Map();
  if (rows.length) {
    const its = (await env.DB.prepare(`
      SELECT cotacao_id, descricao, categoria, quantidade, cor, usa_gas, gas_litros_un, aplica_perda
      FROM decor_cotacao_itens WHERE cotacao_id IN (${rows.map(() => '?').join(',')}) ORDER BY ordem, id
    `).bind(...rows.map((r) => r.id)).all()).results || [];
    for (const i of its) {
      if (!itensPorCot.has(i.cotacao_id)) itensPorCot.set(i.cotacao_id, []);
      itensPorCot.get(i.cotacao_id).push(i);
    }
  }
  const decoracoes = [];
  const soma = new Map();
  let gasTotal = 0;
  for (const r of rows) {
    const its = itensPorCot.get(r.id) || [];
    const itens = its.map((i) => {
      const base = num(i.quantidade);
      const reserva = i.aplica_perda ? Math.ceil(base * perda) : 0;
      const k = `${i.descricao}|${i.cor || ''}`;
      const ac = soma.get(k) || { descricao: i.descricao, cor: i.cor || '', categoria: i.categoria, quantidade: 0, reserva: 0 };
      ac.quantidade += base;
      ac.reserva += reserva;
      soma.set(k, ac);
      return { descricao: i.descricao, cor: i.cor || '', categoria: i.categoria, quantidade: base, reserva, com_helio: !!i.usa_gas };
    });
    gasTotal += num(r.gas_m3_total);
    decoracoes.push({ ...r, tipo_nome: TIPOS_DECOR[r.tipo] || null, itens });
  }
  const ordemCat = ['latex', 'bubble', 'foil', 'acessorio', 'estrutura', 'personalizacao', 'outro'];
  const materiais = [...soma.values()].sort((a, b) => ordemCat.indexOf(a.categoria) - ordemCat.indexOf(b.categoria) || a.descricao.localeCompare(b.descricao));
  return { data: data || null, decoracoes, materiais, gas_m3_total: round2(gasTotal), perda_pct: round2(perda * 100) };
}

export async function marcarDecorSeparada(env, u, id, b = {}) {
  if (!podeSepararDecor(u)) {
    await registrar(env, u?.id, 'acesso_negado', `decor ${id}`, 'Tentou marcar separação de decoração sem permissão');
    throw new Erro(403, 'Sem acesso à separação de decoração.');
  }
  const c = await env.DB.prepare(`
    SELECT d.id, d.codigo, d.os_id, o.status os_status, o.separado_em os_separado_em
    FROM decor_cotacoes d LEFT JOIN ordens_servico o ON o.id = d.os_id WHERE d.id = ?
  `).bind(Number(id)).first();
  if (!c) throw new Erro(404, 'Decoração não encontrada.');
  const osAberta = c.os_id && c.os_status === 'aberta';
  const ops = [b.desfazer
    ? env.DB.prepare(`UPDATE decor_cotacoes SET separado_em = NULL, separado_por = NULL WHERE id = ?`).bind(c.id)
    : env.DB.prepare(`UPDATE decor_cotacoes SET separado_em = datetime('now'), separado_por = ? WHERE id = ?`).bind(u.id, c.id)];
  if (osAberta && b.desfazer) {
    // Decoração voltou a faltar: o pedido deixa de estar separado
    ops.push(env.DB.prepare(`UPDATE ordens_servico SET separado_em = NULL, separado_por = NULL WHERE id = ? AND status = 'aberta'`).bind(c.os_id));
  } else if (osAberta) {
    // Pedido sem cilindro para escolher: fica separado quando todas as decorações estiverem separadas
    ops.push(env.DB.prepare(`
      UPDATE ordens_servico SET separado_em = datetime('now'), separado_por = ?
      WHERE id = ? AND status = 'aberta' AND separado_em IS NULL
        AND NOT EXISTS (SELECT 1 FROM rotas_paradas p WHERE p.os_id = ordens_servico.id AND p.tipo IN ('entrega','troca') AND p.status NOT IN ('cancelado','concluido'))
        AND NOT EXISTS (SELECT 1 FROM decor_cotacoes d WHERE d.os_id = ordens_servico.id AND d.status NOT IN ('cancelada','perdida') AND d.separado_em IS NULL)
    `).bind(u.id, c.os_id));
  }
  const res = await env.DB.batch(ops);
  const osMudou = osAberta && Number(res[1]?.meta?.changes || 0) > 0;
  if (osMudou) {
    await env.DB.prepare(`INSERT INTO os_eventos (os_id, acao, detalhe, usuario_id) VALUES (?,?,?,?)`)
      .bind(c.os_id, b.desfazer ? 'separacao_desfeita' : 'separada', JSON.stringify({ decoracao: c.codigo }), u.id).run();
  }
  await registrar(env, u.id, b.desfazer ? 'decor_separacao_desfeita' : 'decor_separada', c.codigo, null);
  return { ok: true, os_separada: osMudou && !b.desfazer };
}

// ---------- NÚMEROS: quantas e quais decorações a Play vende ----------
export async function numerosDecoracao(env, u, q = null) {
  await exigirAcessoCotacao(env, u, 'decor_numeros');
  const dias = Math.max(1, Math.min(365, Math.round(num(q?.get('dias') || 30))));
  const de = somarDias(hojeBR(), -(dias - 1));
  const [vendRes, funilRes] = await env.DB.batch([
    env.DB.prepare(`
      SELECT c.id, c.tipo, c.modelo_id, c.quantidade, c.preco_final, c.custo_base, c.gas_m3_total, m.nome modelo_nome, m.atualizado_em modelo_versao,
        CASE WHEN m.foto_mini IS NOT NULL AND m.foto_mini != '' THEN 1 ELSE 0 END tem_foto
      FROM decor_cotacoes c LEFT JOIN decor_modelos m ON m.id = c.modelo_id
      WHERE c.status = 'aprovada' AND substr(datetime(COALESCE(c.vendido_em, c.atualizado_em), '-3 hours'), 1, 10) >= ?
    `).bind(de),
    env.DB.prepare(`
      SELECT status, count(*) n FROM decor_cotacoes WHERE substr(datetime(criado_em, '-3 hours'), 1, 10) >= ? GROUP BY status
    `).bind(de),
  ]);
  const vendas = vendRes.results || [];
  const porTipo = new Map();
  const porModelo = new Map();
  let valor = 0; let unidades = 0; let gas = 0; let custo = 0;
  for (const v of vendas) {
    const un = Math.max(1, Number(v.quantidade || 1));
    valor += num(v.preco_final); unidades += un; gas += num(v.gas_m3_total); custo += num(v.custo_base);
    const t = v.tipo && TIPOS_DECOR[v.tipo] ? v.tipo : 'sob_medida';
    const at = porTipo.get(t) || { tipo: t, nome: TIPOS_DECOR[t] || 'Sob medida (sem modelo)', vendas: 0, unidades: 0, valor: 0, gas_m3: 0 };
    at.vendas++; at.unidades += un; at.valor = round2(at.valor + num(v.preco_final)); at.gas_m3 = round2(at.gas_m3 + num(v.gas_m3_total));
    porTipo.set(t, at);
    if (v.modelo_id) {
      const am = porModelo.get(v.modelo_id) || { modelo_id: v.modelo_id, nome: v.modelo_nome, tem_foto: v.tem_foto, modelo_versao: v.modelo_versao, vendas: 0, unidades: 0, valor: 0 };
      am.vendas++; am.unidades += un; am.valor = round2(am.valor + num(v.preco_final));
      porModelo.set(v.modelo_id, am);
    }
  }
  const funil = Object.fromEntries((funilRes.results || []).map((r) => [r.status, Number(r.n)]));
  const fechados = (funil.aprovada || 0) + (funil.perdida || 0);
  return {
    periodo: { de, ate: hojeBR(), dias },
    vendas: vendas.length,
    unidades,
    valor: round2(valor),
    ticket_medio: vendas.length ? round2(valor / vendas.length) : 0,
    gas_m3: round2(gas),
    por_tipo: [...porTipo.values()].sort((a, b) => b.unidades - a.unidades || b.valor - a.valor),
    top_modelos: [...porModelo.values()].sort((a, b) => b.vendas - a.vendas || b.valor - a.valor).slice(0, 10),
    funil: { criados: Object.values(funil).reduce((s, n) => s + n, 0), ...funil, conversao_pct: fechados ? Math.round(((funil.aprovada || 0) / fechados) * 100) : null },
    ...(u?.gestao ? { custo: round2(custo), lucro: round2(valor - custo), margem_pct: valor > 0 ? round2(((valor - custo) / valor) * 100) : 0 } : {}),
  };
}
