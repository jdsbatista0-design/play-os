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
        (SELECT count(*) FROM decor_cotacao_itens i WHERE i.cotacao_id = c.id) itens_qtd
      FROM decor_cotacoes c
      LEFT JOIN usuarios us ON us.id = c.criado_por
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
  await env.DB.prepare(`UPDATE decor_cotacoes SET status=?, atualizado_em=datetime('now') WHERE id=?`).bind(status, Number(id)).run();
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
    SET status='aprovada', aprovado_em=datetime('now'), aprovado_nome=?, aprovado_tel=?, aprovado_ip=?, atualizado_em=datetime('now')
    WHERE id=?
  `).bind(nome, tel, ip, cot.id).run();
  await registrar(env, null, 'decor_cotacao_aprovada_publico', cot.codigo, `Aprovado online por ${nome}${ip ? ` (${ip})` : ''}`);
  return { ok: true, codigo: cot.codigo };
}
