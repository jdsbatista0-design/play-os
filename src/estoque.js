// ESTOQUE LOCAL DE MATERIAIS (Fase 4 da reestruturação, 29/12/2026).
// Saldo local, NÃO sincronizado com ERP. Conta em unidade de consumo (balão, metro, peça); o pacote fechado
// é só a forma de comprar. Todo movimento fica gravado e não se apaga: correção é estorno com motivo.
// Ajuste de saldo só por inventário cego aprovado pela gestão.
import { Erro, params } from './util.js';
import { pode, registrar } from './acesso.js';
import { num, round2, hojeBR } from './regras.js';

const limpo = (v) => {
  const s = String(v ?? '').trim();
  return s || null;
};
const json = (v) => JSON.stringify(v ?? null);
const parse = (raw, fb) => { try { return raw ? JSON.parse(raw) : fb; } catch { return fb; } };

function exigir(u, perm = 'estoque_materiais') {
  if (!u?.gestao && !pode(u, perm)) throw new Erro(403, 'Sem permissão para o estoque de materiais.');
}
const verCustos = (u) => Boolean(u?.gestao || pode(u, 'ver_custos'));

function montarItem(u, i) {
  const emb = Number(i.qtd_por_embalagem) || 1;
  const disponivel = round2(Number(i.saldo_unidades) - Number(i.reservado_unidades));
  const out = {
    ...i,
    disponivel_unidades: disponivel,
    pacotes_fechados: emb > 1 ? Math.floor(Number(i.saldo_unidades) / emb) : null,
    unidades_avulsas: emb > 1 ? round2(Number(i.saldo_unidades) - Math.floor(Number(i.saldo_unidades) / emb) * emb) : null,
    abaixo_minimo: Number(i.estoque_minimo) > 0 && disponivel < Number(i.estoque_minimo),
  };
  if (!verCustos(u)) delete out.custo_unit;
  return out;
}

export async function listarItens(env, u, q = new URLSearchParams()) {
  if (!u?.gestao && !pode(u, 'estoque_materiais') && !pode(u, 'producao')) throw new Erro(403, 'Sem permissão para o estoque de materiais.');
  const where = ['ativo = 1'];
  const binds = [];
  const busca = limpo(q.get('q'));
  if (busca) { where.push('(sku LIKE ? OR descricao LIKE ? OR cor LIKE ? OR localizacao LIKE ? OR codigo_barras = ?)'); const l = `%${busca}%`; binds.push(l, l, l, l, busca); }
  if (q.get('categoria')) { where.push('categoria = ?'); binds.push(q.get('categoria')); }
  if (q.get('abaixo_minimo') === '1') where.push('estoque_minimo > 0 AND (saldo_unidades - reservado_unidades) < estoque_minimo');
  const limite = Math.min(200, Math.max(1, Number(q.get('limite') || 60)));
  const offset = Math.max(0, Number(q.get('offset') || 0));
  const rows = (await env.DB.prepare(`SELECT * FROM estoque_itens WHERE ${where.join(' AND ')} ORDER BY descricao LIMIT ? OFFSET ?`).bind(...binds, limite + 1, offset).all()).results || [];
  const tot = await env.DB.prepare(`SELECT COUNT(*) n, SUM(CASE WHEN estoque_minimo > 0 AND (saldo_unidades - reservado_unidades) < estoque_minimo THEN 1 ELSE 0 END) abaixo FROM estoque_itens WHERE ativo = 1`).first();
  return {
    aviso: 'Saldo local do Play OS, não sincronizado com ERP.',
    itens: rows.slice(0, limite).map((i) => montarItem(u, i)),
    tem_mais: rows.length > limite,
    total: Number(tot?.n || 0),
    abaixo_minimo: Number(tot?.abaixo || 0),
  };
}

export async function salvarItem(env, u, id, b = {}) {
  exigir(u);
  const sku = limpo(b.sku);
  const descricao = limpo(b.descricao);
  if (!id && (!sku || !descricao)) throw new Erro(400, 'Informe código (SKU) e descrição.');
  const campos = {
    sku, descricao, codigo_barras: limpo(b.codigo_barras), categoria: limpo(b.categoria), marca: limpo(b.marca), cor: limpo(b.cor),
    tamanho: limpo(b.tamanho), unidade_compra: limpo(b.unidade_compra), unidade_consumo: limpo(b.unidade_consumo),
    qtd_por_embalagem: b.qtd_por_embalagem != null && b.qtd_por_embalagem !== '' ? Math.max(1, num(b.qtd_por_embalagem)) : null,
    localizacao: limpo(b.localizacao), estoque_minimo: b.estoque_minimo != null && b.estoque_minimo !== '' ? Math.max(0, num(b.estoque_minimo)) : null,
  };
  if (b.custo_unit != null && b.custo_unit !== '') {
    if (!u.gestao) {
      await registrar(env, u.id, 'acesso_negado', `estoque_item ${id || sku}`, 'Tentou definir custo do material');
      throw new Erro(403, 'Só a gestão define o custo do material.');
    }
    campos.custo_unit = round2(num(b.custo_unit));
  }
  // Saldo nunca é editado aqui: entra por movimento ou por inventário aprovado.
  if (b.saldo_unidades != null || b.reservado_unidades != null) throw new Erro(400, 'O saldo muda só por entrada, consumo ou inventário aprovado.');
  if (id) {
    const atual = await env.DB.prepare(`SELECT * FROM estoque_itens WHERE id = ?`).bind(Number(id)).first();
    if (!atual) throw new Erro(404, 'Material não encontrado.');
    const sets = Object.entries(campos).filter(([, v]) => v !== null && v !== undefined);
    if (!sets.length) return montarItem(u, atual);
    await env.DB.prepare(`UPDATE estoque_itens SET ${sets.map(([k]) => `${k} = ?`).join(', ')}, atualizado_em = datetime('now') WHERE id = ?`).bind(...sets.map(([, v]) => v), atual.id).run();
    await registrar(env, u.id, 'estoque_item_editado', atual.sku, sets.map(([k]) => k).join(', '));
    return montarItem(u, await env.DB.prepare(`SELECT * FROM estoque_itens WHERE id = ?`).bind(atual.id).first());
  }
  const r = await env.DB.prepare(`INSERT INTO estoque_itens (sku, descricao, codigo_barras, categoria, marca, cor, tamanho, unidade_compra, unidade_consumo, qtd_por_embalagem, localizacao, estoque_minimo, custo_unit)
    VALUES (?,?,?,?,?,?,?,COALESCE(?,'pct'),COALESCE(?,'un'),COALESCE(?,1),?,COALESCE(?,0),COALESCE(?,0))`).bind(
    sku, descricao, campos.codigo_barras, campos.categoria, campos.marca, campos.cor, campos.tamanho, campos.unidade_compra, campos.unidade_consumo,
    campos.qtd_por_embalagem, campos.localizacao, campos.estoque_minimo, campos.custo_unit ?? null,
  ).run().catch((e) => { if (/UNIQUE/i.test(String(e?.message))) throw new Erro(409, `Já existe material com o código ${sku}.`); throw e; });
  await registrar(env, u.id, 'estoque_item_criado', sku, descricao);
  return montarItem(u, await env.DB.prepare(`SELECT * FROM estoque_itens WHERE id = ?`).bind(r.meta.last_row_id).first());
}

// Gestão: cria (saldo zero) os materiais a partir do catálogo, sem mexer em nada que já existe.
export async function importarDoCatalogo(env, u) {
  if (!u?.gestao) throw new Erro(403, 'Só a gestão importa o catálogo para o estoque.');
  await (await import('./catalogo.js')).garantirCatalogoPopulado(env);
  const r = await env.DB.prepare(`
    INSERT OR IGNORE INTO estoque_itens (sku, descricao, categoria, marca, cor, tamanho, unidade_compra, unidade_consumo, qtd_por_embalagem, localizacao, custo_unit, sistema_origem)
    SELECT p.codigo, p.nome, p.categoria, p.marca, p.cor, p.tamanho,
           CASE WHEN COALESCE(CAST(p.pacote_qtd AS INTEGER), 0) > 1 THEN 'pct' ELSE 'un' END, 'un', MAX(1, COALESCE(CAST(p.pacote_qtd AS INTEGER), 1)),
           CASE WHEN instr(COALESCE(p.obs,''), 'Loc.:') > 0 THEN trim(substr(p.obs, instr(p.obs, 'Loc.:') + 5)) ELSE NULL END,
           COALESCE(pr.custo_unit, CASE WHEN COALESCE(pr.qtd_pacote, 0) > 0 THEN pr.custo_pacote / pr.qtd_pacote END, 0),
           'catalogo'
    FROM catalogo_produtos p LEFT JOIN pricing_itens pr ON pr.codigo = p.pricing_codigo
    WHERE COALESCE(p.ativo, 1) = 1`).run();
  const n = Number(r.meta?.changes || 0);
  await registrar(env, u.id, 'estoque_importado_catalogo', 'estoque_itens', `${n} material(is) criados com saldo zero`);
  return { ok: true, criados: n };
}

// Gestão: traz os materiais e o saldo da lista do Gestor uma única vez. Quem já tem movimento no Play OS não muda.
// Látex e outros produtos de pacote: o Gestor conta pacotes; aqui o saldo é em unidades.
export async function importarDoGestor(env, u) {
  if (!u?.gestao) throw new Erro(403, 'Só a gestão traz o saldo do Gestor.');
  const { categoriaDoNome } = await import('./produtos.js');
  const g = ((await env.DB.prepare(`SELECT g.*, p.pacote_qtd, p.categoria cat, p.cor, p.tamanho FROM gestor_itens g LEFT JOIN catalogo_produtos p ON p.codigo = g.codigo`).all()).results || []).map((r) => ({ ...r, categoria: r.cat || categoriaDoNome(r.nome) })).filter((r) => !['gas', 'servico'].includes(r.categoria));
  if (!g.length) throw new Erro(400, 'A lista de produtos do Gestor ainda não foi trazida para o Play OS.');
  const linhas = g.map((r) => { const e = Math.max(1, parseInt(String(r.pacote_qtd || '').replace(/[^\d]/g, ''), 10) || 1); return [r.codigo, r.nome || r.codigo, r.categoria, r.marca || null, r.cor || null, r.tamanho || null, e, r.localizacao || null, Math.max(0, num(r.minimo)) * e, Math.round(num(r.custo) / e * 10000) / 10000, Math.max(0, num(r.saldo)) * e, r.gtin || null]; });
  const x = (n) => `json_extract(value,'$[${n}]')`;
  let criados = 0, saldos = 0;
  for (let i = 0; i < linhas.length; i += 1500) {
    const j = JSON.stringify(linhas.slice(i, i + 1500));
    const r = await env.DB.batch([
      env.DB.prepare(`INSERT OR IGNORE INTO estoque_itens (sku, descricao, categoria, marca, cor, tamanho, unidade_compra, unidade_consumo, qtd_por_embalagem, localizacao, estoque_minimo, custo_unit, codigo_barras, sistema_origem)
        SELECT ${x(0)}, ${x(1)}, ${x(2)}, ${x(3)}, ${x(4)}, ${x(5)}, CASE WHEN ${x(6)} > 1 THEN 'pct' ELSE 'un' END, 'un', ${x(6)}, ${x(7)}, ${x(8)}, ${x(9)}, ${x(11)}, 'gestor' FROM json_each(?)`).bind(j),
      env.DB.prepare(`INSERT OR IGNORE INTO estoque_movimentos (item_id, tipo, unidades, origem, motivo, custo_unit, chave_idempotencia, usuario_id)
        SELECT e.id, 'entrada', ${x(10)}, 'Gestor', 'Saldo inicial trazido do Gestor', ${x(9)}, 'carga-gestor-' || e.sku, ? FROM json_each(?) JOIN estoque_itens e ON e.sku = ${x(0)}
        WHERE ${x(10)} > 0 AND NOT EXISTS (SELECT 1 FROM estoque_movimentos m WHERE m.item_id = e.id)`).bind(u.id, j),
      env.DB.prepare(`UPDATE estoque_itens SET saldo_unidades = m.unidades, custo_unit = CASE WHEN estoque_itens.custo_unit > 0 THEN estoque_itens.custo_unit ELSE m.custo_unit END, atualizado_em = datetime('now') FROM estoque_movimentos m
        WHERE m.item_id = estoque_itens.id AND m.chave_idempotencia = 'carga-gestor-' || estoque_itens.sku AND estoque_itens.saldo_unidades = 0 AND (SELECT COUNT(*) FROM estoque_movimentos y WHERE y.item_id = estoque_itens.id) = 1`),
    ]);
    criados += Number(r[0].meta?.changes || 0); saldos += Number(r[1].meta?.changes || 0);
  }
  await registrar(env, u.id, 'estoque_carga_gestor', 'estoque_itens', `${criados} materiais criados, ${saldos} saldos trazidos`);
  return { ok: true, criados, saldos };
}

// Dinheiro parado, giro e o que comprar. Consumo = saídas dos últimos 90 dias (ou desde a primeira movimentação).
export async function analise(env, u) {
  if (!verCustos(u)) throw new Erro(403, 'A análise do estoque é da gestão.');
  const hoje = hojeBR();
  const inicio = await env.DB.prepare(`SELECT MIN(date(em,'-3 hours')) d FROM estoque_movimentos`).first('d');
  const dias = inicio ? Math.max(1, Math.min(90, Math.round((Date.parse(hoje) - Date.parse(inicio)) / 864e5) + 1)) : 0;
  const rows = (await env.DB.prepare(`
    SELECT e.id, e.sku, e.descricao, e.categoria, e.saldo_unidades saldo, e.reservado_unidades reservado, e.custo_unit custo, e.estoque_minimo minimo, COALESCE(m.saiu,0) saiu, m.ultima, m.primeira
    FROM estoque_itens e LEFT JOIN (SELECT item_id, SUM(CASE WHEN tipo IN ('separacao','consumo','transferencia_producao','perda') AND em >= datetime('now','-90 days') THEN -unidades ELSE 0 END) saiu,
      MAX(CASE WHEN tipo IN ('separacao','consumo','transferencia_producao') THEN date(em,'-3 hours') END) ultima, MIN(date(em,'-3 hours')) primeira FROM estoque_movimentos GROUP BY item_id) m ON m.item_id = e.id WHERE e.ativo = 1`).all()).results || [];
  const itens = rows.map((r) => { const dia = dias ? r.saiu / dias : 0, disp = r.saldo - r.reservado; return { ...r, valor: round2(Math.max(0, r.saldo) * r.custo), giro: round2(r.saiu * r.custo), cobertura_dias: dia > 0 ? Math.round(disp / dia) : null, parado_dias: r.saldo > 0 ? Math.round((Date.parse(hoje) - Date.parse(r.ultima || r.primeira || hoje)) / 864e5) : null, disponivel: round2(disp) }; });
  const total = round2(itens.reduce((s, i) => s + i.valor, 0)), por = {};
  for (const i of itens) por[i.categoria || 'sem categoria'] = round2((por[i.categoria || 'sem categoria'] || 0) + i.valor);
  const parados = itens.filter((i) => i.parado_dias >= 90 && i.valor > 0).sort((a, b) => b.valor - a.valor);
  return {
    valor_total: total, dias_de_historico: dias, itens_com_saldo: itens.filter((i) => i.saldo > 0).length,
    por_categoria: Object.entries(por).map(([categoria, valor]) => ({ categoria, valor, pct: total ? round2(valor / total * 100) : 0 })).filter((x) => x.valor > 0).sort((a, b) => b.valor - a.valor),
    parados: { quantidade: parados.length, valor: round2(parados.reduce((s, i) => s + i.valor, 0)), itens: parados.slice(0, 50) },
    maiores: [...itens].sort((a, b) => b.valor - a.valor).slice(0, 30),
    comprar: itens.filter((i) => (i.minimo > 0 && i.disponivel < i.minimo) || (i.cobertura_dias != null && i.cobertura_dias <= 15 && i.saiu > 0)).sort((a, b) => (a.cobertura_dias ?? 0) - (b.cobertura_dias ?? 0)).slice(0, 50),
  };
}

// ---------- movimentos ----------
// tipo, unidades (+ entra, − sai), e quanto muda na reserva.
const EFEITO = {
  entrada: { saldo: 1, reserva: 0 },
  reposicao: { saldo: 1, reserva: 0 },
  devolucao_interna: { saldo: 1, reserva: 0 },
  reserva: { saldo: 0, reserva: 1 },
  liberacao_reserva: { saldo: 0, reserva: -1 },
  separacao: { saldo: -1, reserva: -1 },
  transferencia_producao: { saldo: -1, reserva: 0 },
  consumo: { saldo: -1, reserva: 0 },
  perda: { saldo: -1, reserva: 0 },
};
const MANUAIS = ['entrada', 'reposicao', 'devolucao_interna', 'consumo', 'transferencia_producao'];

export async function movimentar(env, u, b = {}, opc = {}) {
  if (!opc.interno) exigir(u);
  const tipo = String(b.tipo || '').trim();
  if (!opc.interno && !MANUAIS.includes(tipo)) throw new Erro(400, 'Movimento inválido aqui. Perda vai por Solicitar material; ajuste só por inventário aprovado.');
  if (!EFEITO[tipo]) throw new Erro(400, 'Tipo de movimento inválido.');
  const item = await env.DB.prepare(`SELECT * FROM estoque_itens WHERE id = ? OR sku = ?`).bind(Number(b.item_id) || -1, limpo(b.sku) || '').first();
  if (!item) throw new Erro(404, 'Material não encontrado.');
  const emb = Number(item.qtd_por_embalagem) || 1;
  const pacotes = Math.max(0, num(b.pacotes || 0));
  const unidades = round2(Math.max(0, num(b.unidades || 0)) + pacotes * emb);
  if (!(unidades > 0)) throw new Erro(400, 'Informe a quantidade (pacotes e/ou unidades).');
  const chave = limpo(b.idempotency_key);
  if (chave) {
    const ja = await env.DB.prepare(`SELECT id FROM estoque_movimentos WHERE chave_idempotencia = ?`).bind(chave).first('id');
    if (ja) return { ok: true, movimento_id: ja, duplicado: true };
  }
  const ef = EFEITO[tipo];
  const novoSaldo = round2(Number(item.saldo_unidades) + ef.saldo * unidades);
  const novaReserva = round2(Math.max(0, Number(item.reservado_unidades) + ef.reserva * unidades));
  if (ef.saldo < 0 && novoSaldo < 0 && !u?.gestao && !opc.permitirNegativo) {
    throw new Erro(400, `Saldo insuficiente de ${item.descricao}: tem ${item.saldo_unidades} ${item.unidade_consumo}. Conte o estoque ou avise a gestão.`);
  }
  let custo = tipo === 'entrada' && b.custo_unit != null && b.custo_unit !== '' && u?.gestao ? round2(num(b.custo_unit)) : Number(item.custo_unit) || 0;
  const motivo = limpo(b.motivo) || null;
  if (['consumo', 'transferencia_producao'].includes(tipo) && !motivo && !opc.interno) throw new Erro(400, 'Diga para que foi o material.');
  // Entrada com custo novo (gestão): custo médio ponderado.
  let custoMedio = Number(item.custo_unit) || 0;
  if (tipo === 'entrada' && u?.gestao && b.custo_unit != null && b.custo_unit !== '') {
    const saldoAnt = Math.max(0, Number(item.saldo_unidades));
    custoMedio = saldoAnt + unidades > 0 ? round2((saldoAnt * custoMedio + unidades * custo) / (saldoAnt + unidades)) : custo;
  }
  // Atualiza o saldo só se ninguém mexeu no material desde a leitura, e grava o movimento na mesma transação
  // apenas se o saldo foi atualizado (changes() = 1): nunca fica movimento sem saldo ou saldo sem movimento.
  const res = await env.DB.batch([
    env.DB.prepare(`UPDATE estoque_itens SET saldo_unidades = ?, reservado_unidades = ?, custo_unit = ?, atualizado_em = datetime('now') WHERE id = ? AND saldo_unidades = ? AND reservado_unidades = ?`)
      .bind(novoSaldo, novaReserva, custoMedio, item.id, item.saldo_unidades, item.reservado_unidades),
    env.DB.prepare(`INSERT INTO estoque_movimentos (item_id, tipo, unidades, pacotes, origem, destino, motivo, venda_id, tarefa_id, aprovacao_id, estorno_de, custo_unit, chave_idempotencia, usuario_id)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE changes() = 1`).bind(item.id, tipo, ef.saldo * unidades || ef.reserva * unidades, pacotes, limpo(b.origem), limpo(b.destino), motivo,
      b.venda_id || null, b.tarefa_id || null, b.aprovacao_id || null, b.estorno_de || null, custo, chave, u?.id || null),
  ]);
  if (!res[0]?.meta?.changes) throw new Erro(409, 'Outra pessoa movimentou este material agora. Tente de novo.');
  if (!opc.interno) await registrar(env, u.id, `estoque_${tipo}`, item.sku, `${unidades} ${item.unidade_consumo}${motivo ? ` · ${motivo}` : ''}`);
  return { ok: true, movimento_id: res[1].meta.last_row_id, saldo_unidades: novoSaldo, reservado_unidades: novaReserva, custo_unit: custo };
}

export async function extrato(env, u, itemId, q = new URLSearchParams()) {
  if (!u?.gestao && !pode(u, 'estoque_materiais')) throw new Erro(403, 'Sem permissão para o estoque de materiais.');
  const rows = (await env.DB.prepare(`
    SELECT m.*, us.nome usuario_nome, v.numero venda_numero FROM estoque_movimentos m
    LEFT JOIN usuarios us ON us.id = m.usuario_id LEFT JOIN vendas v ON v.id = m.venda_id
    WHERE m.item_id = ? ORDER BY m.id DESC LIMIT ?`).bind(Number(itemId), Math.min(500, Number(q.get('limite') || 100))).all()).results || [];
  return { movimentos: verCustos(u) ? rows : rows.map(({ custo_unit, ...r }) => r) };
}

// Gestão corrige um lançamento errado com estorno (o original continua no histórico).
export async function estornar(env, u, movId, b = {}) {
  if (!u?.gestao) throw new Erro(403, 'Só a gestão estorna movimento de estoque.');
  const motivo = limpo(b.motivo);
  if (!motivo || motivo.length < 4) throw new Erro(400, 'Explique o motivo do estorno.');
  const m = await env.DB.prepare(`SELECT * FROM estoque_movimentos WHERE id = ?`).bind(Number(movId)).first();
  if (!m) throw new Erro(404, 'Movimento não encontrado.');
  if (m.tipo === 'estorno') throw new Erro(400, 'Não se estorna um estorno.');
  const ja = await env.DB.prepare(`SELECT id FROM estoque_movimentos WHERE estorno_de = ? AND tipo = 'estorno'`).bind(m.id).first('id');
  if (ja) throw new Erro(409, 'Este movimento já foi estornado.');
  const ef = EFEITO[m.tipo] || { saldo: Math.sign(m.unidades), reserva: 0 };
  const qtd = Math.abs(Number(m.unidades));
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO estoque_movimentos (item_id, tipo, unidades, motivo, estorno_de, venda_id, custo_unit, usuario_id) VALUES (?, 'estorno', ?, ?, ?, ?, ?, ?)`).bind(m.item_id, -Number(m.unidades), motivo, m.id, m.venda_id, m.custo_unit, u.id),
    env.DB.prepare(`UPDATE estoque_itens SET saldo_unidades = saldo_unidades - ?, reservado_unidades = MAX(0, reservado_unidades - ?), atualizado_em = datetime('now') WHERE id = ?`)
      .bind(m.tipo === 'ajuste' ? Number(m.unidades) : ef.saldo * qtd, ef.reserva * qtd, m.item_id),
  ]);
  await registrar(env, u.id, 'estoque_estorno', `mov #${m.id}`, motivo);
  return { ok: true };
}

// ---------- pedido: reserva, separação e custo realizado ----------
async function itensDeEstoqueDaVenda(env, vendaId) {
  const diretos = (await env.DB.prepare(`
    SELECT vi.id venda_item_id, vi.quantidade, vi.fator_unidades, vi.unidade, e.id item_id, e.custo_unit, e.descricao
    FROM venda_itens vi JOIN estoque_itens e ON e.sku = vi.referencia AND e.ativo = 1
    WHERE vi.venda_id = ? AND vi.status = 'ativo' AND vi.tipo IN ('produto','balao_cheio')`).bind(vendaId).all()).results || [];
  // Decoração e arranjo consomem a composição da ficha congelada no pedido, com a perda prevista.
  const decor = (await env.DB.prepare(`SELECT id, quantidade, ficha_json FROM venda_itens WHERE venda_id = ? AND status = 'ativo' AND tipo = 'decoracao'`).bind(vendaId).all()).results || [];
  for (const d of decor) {
    const ficha = parse(d.ficha_json, {}) || {}, soma = new Map();
    for (const c of ficha.itens || []) if (c.codigo_sku && Number(c.qtd) > 0) soma.set(String(c.codigo_sku), (soma.get(String(c.codigo_sku)) || 0) + Number(c.qtd));
    for (const [sku, qtd] of soma) {
      const e = await env.DB.prepare(`SELECT id item_id, custo_unit, descricao FROM estoque_itens WHERE sku = ? AND ativo = 1`).bind(sku).first();
      if (e) diretos.push({ ...e, venda_item_id: `${d.id}-${sku}`, quantidade: Math.ceil(qtd * Number(d.quantidade) * (1 + Number(ficha.perda_pct || 0) / 100)), fator_unidades: 1, unidade: 'un' });
    }
  }
  return diretos;
}
const unidadesDoItem = (r) => round2(Number(r.quantidade) * (r.unidade === 'pct' ? Number(r.fator_unidades) || 1 : 1));

// Pedido confirmado: reserva o que existe no estoque local (não bloqueia a venda se faltar: avisa).
export async function reservarVenda(env, u, vendaId) {
  const faltas = [];
  for (const r of await itensDeEstoqueDaVenda(env, vendaId)) {
    const un = unidadesDoItem(r);
    const it = await env.DB.prepare(`SELECT saldo_unidades, reservado_unidades FROM estoque_itens WHERE id = ?`).bind(r.item_id).first();
    if (Number(it.saldo_unidades) - Number(it.reservado_unidades) < un) faltas.push(r.descricao);
    await movimentar(env, u, { tipo: 'reserva', item_id: r.item_id, unidades: un, venda_id: vendaId, idempotency_key: `res-${vendaId}-${r.venda_item_id}` }, { interno: true });
  }
  return { faltas };
}

// Separação concluída: baixa do estoque e soma o custo realizado do pedido.
export async function baixarSeparacao(env, u, vendaId, tarefaId) {
  let custo = 0;
  for (const r of await itensDeEstoqueDaVenda(env, vendaId)) {
    const un = unidadesDoItem(r);
    const temReserva = await env.DB.prepare(`SELECT id FROM estoque_movimentos WHERE chave_idempotencia = ?`).bind(`res-${vendaId}-${r.venda_item_id}`).first('id');
    const mv = await movimentar(env, u, { tipo: temReserva ? 'separacao' : 'consumo', item_id: r.item_id, unidades: un, venda_id: vendaId, tarefa_id: tarefaId, motivo: 'Separação do pedido', idempotency_key: `sep-${vendaId}-${r.venda_item_id}` }, { interno: true, permitirNegativo: true });
    if (!mv.duplicado) custo += un * Number(r.custo_unit || 0);
  }
  await atualizarCustoRealizado(env, vendaId);
  return { custo: round2(custo) };
}

// Cancelado antes da separação: devolve a reserva.
export async function liberarReservaVenda(env, u, vendaId) {
  const movs = (await env.DB.prepare(`SELECT * FROM estoque_movimentos WHERE venda_id = ? AND tipo = 'reserva' AND chave_idempotencia LIKE 'res-%'`).bind(vendaId).all()).results || [];
  for (const m of movs) {
    const sep = await env.DB.prepare(`SELECT id FROM estoque_movimentos WHERE chave_idempotencia = ?`).bind(m.chave_idempotencia.replace('res-', 'sep-')).first('id');
    if (sep) continue;
    await movimentar(env, u, { tipo: 'liberacao_reserva', item_id: m.item_id, unidades: Math.abs(Number(m.unidades)), venda_id: vendaId, idempotency_key: `lib-${m.chave_idempotencia}` }, { interno: true });
  }
}

// Pedido cancelado depois da separação: quando o estoque conclui a tarefa "Devolver ao estoque", o que foi
// separado volta ao saldo uma vez só. Se algo foi usado ou estragou, o estoque registra a perda à parte.
export async function devolverSeparacao(env, u, vendaId, tarefaId) {
  const movs = (await env.DB.prepare(`SELECT * FROM estoque_movimentos WHERE venda_id = ? AND tipo IN ('separacao','consumo') AND chave_idempotencia LIKE 'sep-%'`).bind(vendaId).all()).results || [];
  let un = 0;
  for (const m of movs) {
    const r = await movimentar(env, u, { tipo: 'devolucao_interna', item_id: m.item_id, unidades: Math.abs(Number(m.unidades)), venda_id: vendaId, tarefa_id: tarefaId, motivo: 'Pedido cancelado: material separado voltou', idempotency_key: `dev-${m.chave_idempotencia}` }, { interno: true });
    if (!r.duplicado) un += Math.abs(Number(m.unidades));
  }
  await atualizarCustoRealizado(env, vendaId);
  return { unidades: round2(un) };
}

// Reposição entregue (Solicitar material): o material extra sai do estoque para a produção e entra no custo do pedido.
export async function entregarReposicao(env, u, tarefa, det) {
  if (!det?.estoque_item_id || !(Number(det.quantidade) > 0)) return null;
  const r = await movimentar(env, u, { tipo: 'transferencia_producao', item_id: det.estoque_item_id, unidades: Number(det.quantidade), venda_id: tarefa.venda_id || null, tarefa_id: tarefa.id, motivo: `Reposição para ${det.setor_origem || 'produção'} (${det.motivo || 'falta'})`, idempotency_key: `rep-${tarefa.id}` }, { interno: true, permitirNegativo: true });
  if (tarefa.venda_id) await atualizarCustoRealizado(env, tarefa.venda_id);
  return r;
}

// Sobra utilizável que a produção devolve (cenário 25): volta ao saldo e abate do custo do pedido.
export async function devolverSobra(env, u, tarefa, b = {}) {
  const item = await env.DB.prepare(`SELECT * FROM estoque_itens WHERE id = ?`).bind(Number(b.estoque_item_id) || -1).first();
  if (!item) throw new Erro(404, 'Escolha o material que está devolvendo.');
  const qtd = round2(num(b.quantidade));
  if (!(qtd > 0)) throw new Erro(400, 'Informe a quantidade devolvida.');
  const r = await movimentar(env, u, { tipo: 'devolucao_interna', item_id: item.id, unidades: qtd, venda_id: tarefa.venda_id || null, tarefa_id: tarefa.id, motivo: limpo(b.obs) || 'Sobra utilizável devolvida pela produção', idempotency_key: limpo(b.idempotency_key) ? `sobra-${b.idempotency_key}` : null }, { interno: true });
  if (tarefa.venda_id) await atualizarCustoRealizado(env, tarefa.venda_id);
  return r;
}

// Custo realizado = materiais que saíram (separação/consumo) + perdas ligadas ao pedido + gás estimado dos cilindros.
export async function atualizarCustoRealizado(env, vendaId) {
  const mat = await env.DB.prepare(`SELECT COALESCE(SUM(-unidades * COALESCE(custo_unit,0)),0) c FROM estoque_movimentos WHERE venda_id = ? AND tipo IN ('separacao','consumo','perda','transferencia_producao','estorno','devolucao_interna')`).bind(vendaId).first('c');
  const prev = await env.DB.prepare(`SELECT COALESCE(SUM(custo_previsto),0) c FROM venda_itens WHERE venda_id = ? AND status = 'ativo' AND tipo IN ('gas','personalizacao','entrega','montagem','servico','decoracao')`).bind(vendaId).first('c');
  const total = round2(Number(mat || 0) + Number(prev || 0));
  await env.DB.prepare(`UPDATE vendas SET custo_realizado = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(total, vendaId).run();
  return total;
}

// ---------- inventário cego ----------
// Quem conta não vê o saldo do sistema. A divergência vai para a gestão aprovar antes de ajustar.
export async function abrirInventario(env, u, b = {}) {
  exigir(u);
  const where = ['ativo = 1'];
  const binds = [];
  if (limpo(b.categoria)) { where.push('categoria = ?'); binds.push(limpo(b.categoria)); }
  if (limpo(b.localizacao)) { where.push('localizacao LIKE ?'); binds.push(`${limpo(b.localizacao)}%`); }
  if (Array.isArray(b.item_ids) && b.item_ids.length) { where.push(`id IN (${b.item_ids.map(() => '?').join(',')})`); binds.push(...b.item_ids.map(Number)); }
  const itens = (await env.DB.prepare(`SELECT id, saldo_unidades FROM estoque_itens WHERE ${where.join(' AND ')} LIMIT 500`).bind(...binds).all()).results || [];
  if (!itens.length) throw new Erro(400, 'Nenhum material neste filtro.');
  const aberto = await env.DB.prepare(`SELECT id FROM inventario_materiais WHERE status = 'aberto' LIMIT 1`).first('id');
  if (aberto) throw new Erro(409, `Já há uma contagem aberta (#${aberto}). Termine ela antes.`);
  const r = await env.DB.prepare(`INSERT INTO inventario_materiais (filtro_json, cega, responsavel_id) VALUES (?, 1, ?)`).bind(json({ categoria: b.categoria || null, localizacao: b.localizacao || null }), u.id).run();
  const invId = r.meta.last_row_id;
  await env.DB.batch(itens.map((i) => env.DB.prepare(`INSERT INTO inventario_materiais_itens (inventario_id, item_id, saldo_sistema) VALUES (?,?,?)`).bind(invId, i.id, i.saldo_unidades)));
  await registrar(env, u.id, 'inventario_materiais_aberto', `inv #${invId}`, `${itens.length} material(is)`);
  return detalheInventario(env, u, invId);
}

export async function detalheInventario(env, u, id) {
  exigir(u);
  const inv = await env.DB.prepare(`SELECT i.*, us.nome responsavel_nome FROM inventario_materiais i LEFT JOIN usuarios us ON us.id = i.responsavel_id WHERE i.id = ?`).bind(Number(id)).first();
  if (!inv) throw new Erro(404, 'Contagem não encontrada.');
  const itens = (await env.DB.prepare(`SELECT ii.*, e.sku, e.descricao, e.localizacao, e.unidade_consumo, e.qtd_por_embalagem, e.custo_unit FROM inventario_materiais_itens ii JOIN estoque_itens e ON e.id = ii.item_id WHERE ii.inventario_id = ? ORDER BY e.localizacao, e.descricao`).bind(inv.id).all()).results || [];
  // Cego: enquanto a contagem está aberta, ninguém além da gestão vê o saldo do sistema.
  const mostraSistema = u.gestao || inv.status !== 'aberto';
  return {
    ...inv,
    itens: itens.map((i) => {
      const o = { ...i, diferenca: i.contado != null ? round2(Number(i.contado) - Number(i.saldo_sistema)) : null };
      if (!mostraSistema) { delete o.saldo_sistema; delete o.diferenca; }
      if (!verCustos(u)) delete o.custo_unit;
      else if (o.diferenca != null) o.diferenca_reais = round2(o.diferenca * Number(i.custo_unit || 0));
      return o;
    }),
    contados: itens.filter((i) => i.contado != null).length,
  };
}

export async function contar(env, u, id, b = {}) {
  exigir(u);
  const inv = await env.DB.prepare(`SELECT * FROM inventario_materiais WHERE id = ?`).bind(Number(id)).first();
  if (!inv || inv.status !== 'aberto') throw new Erro(409, 'Esta contagem não está aberta.');
  const lista = Array.isArray(b.contagens) ? b.contagens : [b];
  const stmts = [];
  for (const c of lista) {
    const emb = num(c.qtd_por_embalagem || 1) || 1;
    const qtd = round2(Math.max(0, num(c.unidades || 0)) + Math.max(0, num(c.pacotes || 0)) * emb);
    if (c.unidades == null && c.pacotes == null) continue;
    stmts.push(env.DB.prepare(`UPDATE inventario_materiais_itens SET contado = ?, contado_em = datetime('now') WHERE inventario_id = ? AND item_id = ?`).bind(qtd, inv.id, Number(c.item_id)));
  }
  if (!stmts.length) throw new Erro(400, 'Informe a quantidade contada.');
  await env.DB.batch(stmts);
  return detalheInventario(env, u, inv.id);
}

// Fecha a contagem. Sem diferença: aprovada na hora. Com diferença: vai para a gestão.
export async function fecharInventario(env, u, id) {
  exigir(u);
  const inv = await env.DB.prepare(`SELECT * FROM inventario_materiais WHERE id = ?`).bind(Number(id)).first();
  if (!inv || inv.status !== 'aberto') throw new Erro(409, 'Esta contagem não está aberta.');
  const itens = (await env.DB.prepare(`SELECT ii.*, e.custo_unit, e.descricao FROM inventario_materiais_itens ii JOIN estoque_itens e ON e.id = ii.item_id WHERE ii.inventario_id = ?`).bind(inv.id).all()).results || [];
  const faltam = itens.filter((i) => i.contado == null).length;
  if (faltam) throw new Erro(400, `Faltam ${faltam} material(is) para contar.`);
  const div = itens.filter((i) => Math.abs(Number(i.contado) - Number(i.saldo_sistema)) > 1e-9);
  if (!div.length) {
    await env.DB.prepare(`UPDATE inventario_materiais SET status = 'aprovado', fechado_em = datetime('now') WHERE id = ?`).bind(inv.id).run();
    return { ok: true, divergencias: 0, status: 'aprovado' };
  }
  const valor = round2(div.reduce((s, i) => s + (Number(i.contado) - Number(i.saldo_sistema)) * Number(i.custo_unit || 0), 0));
  const ap = await env.DB.prepare(`INSERT INTO aprovacoes (tipo, alvo_tabela, alvo_id, impacto_valor, motivo, solicitante_id, solicitado_json) VALUES ('divergencia_inventario', 'inventario_materiais', ?, ?, ?, ?, ?)`)
    .bind(inv.id, valor, `Contagem #${inv.id}: ${div.length} material(is) com diferença`, u.id, json({ itens: div.map((i) => ({ item_id: i.item_id, descricao: i.descricao, sistema: i.saldo_sistema, contado: i.contado })) })).run();
  await env.DB.prepare(`UPDATE inventario_materiais SET status = 'contado', aprovacao_id = ?, fechado_em = datetime('now') WHERE id = ?`).bind(ap.meta.last_row_id, inv.id).run();
  await registrar(env, u.id, 'inventario_materiais_contado', `inv #${inv.id}`, `${div.length} divergência(s)`);
  return { ok: true, divergencias: div.length, status: 'contado', aprovacao_id: ap.meta.last_row_id };
}

// Aprovação da gestão: ajusta cada material pela diferença (movimento 'ajuste' ligado à aprovação).
// O ajuste soma a diferença ao saldo ATUAL, então movimentos feitos durante a contagem não se perdem.
export async function aplicarAprovacaoInventario(env, u, a, aprovada) {
  const inv = await env.DB.prepare(`SELECT * FROM inventario_materiais WHERE id = ?`).bind(a.alvo_id).first();
  if (!inv || inv.status !== 'contado') return;
  if (!aprovada) {
    await env.DB.prepare(`UPDATE inventario_materiais SET status = 'cancelado' WHERE id = ?`).bind(inv.id).run();
    return;
  }
  const itens = (await env.DB.prepare(`SELECT * FROM inventario_materiais_itens WHERE inventario_id = ? AND contado IS NOT NULL AND contado <> saldo_sistema`).bind(inv.id).all()).results || [];
  const stmts = [];
  for (const i of itens) {
    const dif = round2(Number(i.contado) - Number(i.saldo_sistema));
    stmts.push(env.DB.prepare(`INSERT INTO estoque_movimentos (item_id, tipo, unidades, motivo, aprovacao_id, custo_unit, chave_idempotencia, usuario_id) VALUES (?, 'ajuste', ?, ?, ?, (SELECT custo_unit FROM estoque_itens WHERE id = ?), ?, ?)`)
      .bind(i.item_id, dif, `Inventário #${inv.id} aprovado`, a.id, i.item_id, `inv-${inv.id}-${i.item_id}`, u.id));
    stmts.push(env.DB.prepare(`UPDATE estoque_itens SET saldo_unidades = saldo_unidades + ?, atualizado_em = datetime('now') WHERE id = ?`).bind(dif, i.item_id));
  }
  stmts.push(env.DB.prepare(`UPDATE inventario_materiais SET status = 'aprovado' WHERE id = ?`).bind(inv.id));
  await env.DB.batch(stmts);
}

export async function listarInventarios(env, u) {
  exigir(u);
  return { inventarios: (await env.DB.prepare(`SELECT i.*, us.nome responsavel_nome, (SELECT COUNT(*) FROM inventario_materiais_itens x WHERE x.inventario_id = i.id) itens FROM inventario_materiais i LEFT JOIN usuarios us ON us.id = i.responsavel_id ORDER BY i.id DESC LIMIT 30`).all()).results || [] };
}
