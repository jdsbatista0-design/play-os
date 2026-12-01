// Conciliação de Gás Hélio: garante que a quantidade de gás nos cilindros físicos da loja
// bata com a quantidade total de gás no estoque do Olist (suporta produto único em m³, produtos
// por tamanho de cilindro K50/G/PC/PP/Q/R/T, ou híbrido).

import { Erro, params, limparCacheParams } from './util.js';
import { registrar } from './acesso.js';
import { num, round2, volumeCilindro } from './regras.js';
import * as Olist from './olist.js';

const round3 = (n) => Math.round((n + Number.EPSILON) * 1000) / 1000;

// Resumo completo em 1 único db.batch: físico por tamanho e total em m³ × saldo no Olist × diferença.
export async function resumo(env, u) {
  const db = env.DB;
  const lote = await db.batch([
    db.prepare(`SELECT codigo, nome, m3, ordem FROM cilindro_tipos ORDER BY ordem`),
    db.prepare(`SELECT id, codigo, tipo, propriedade, local, gas, gas_m3, validade_teste FROM cilindros WHERE local != 'baixado'`),
    db.prepare(`SELECT pc.cilindro_id FROM pedido_cilindros pc JOIN pedidos pe ON pe.id = pc.pedido_id
      WHERE pc.cilindro_id IS NOT NULL AND pc.entregue_em IS NULL AND pe.status IN ('separacao','montagem','pronto','em_rota')`),
    db.prepare(`SELECT * FROM gas_produtos ORDER BY COALESCE(modo, 'cilindro'), cilindro_tipo, olist_produto_id`),
    db.prepare(`SELECT g.*, us.nome usuario_nome FROM gas_conciliacoes g LEFT JOIN usuarios us ON us.id = g.usuario_id ORDER BY g.id DESC LIMIT 15`),
    db.prepare(`SELECT chave, valor FROM parametros WHERE chave IN ('gas_sync_modo','gas_contar_reservado','olist_token')`),
  ]);

  const tipos = lote[0].results;
  const cils = lote[1].results;
  const reserv = new Set(lote[2].results.map((x) => x.cilindro_id));
  const prods = lote[3].results;
  const hist = lote[4].results;
  const p = Object.fromEntries(lote[5].results.map((x) => [x.chave, x.valor]));

  const contarReservado = (p.gas_contar_reservado || 'sim') !== 'nao';
  const m3PorTipo = new Map(tipos.map((t) => [t.codigo, num(t.m3)]));

  const porTipo = tipos.map((t) => ({
    tipo: t.codigo,
    nome: t.nome,
    m3_unit: num(t.m3),
    cheios_livres: 0,
    parciais_livres: 0,
    reservados: 0,
    vazios: 0,
    na_rua: 0,
    cascos_loja: 0,
    parciais_sem_medida: 0,
    m3_livres: 0,
    m3_reservados: 0,
    m3_loja: 0,
    m3_base: 0,
    un_fisico_equiv: 0,
    olist_produtos: [],
    un_olist: 0,
    m3_olist: 0,
    dif_un: 0,
    dif_m3: 0,
  }));
  const mapaTipo = new Map(porTipo.map((x) => [x.tipo, x]));

  let totalLivresM3 = 0, totalReservadosM3 = 0, totalParciaisSemMedida = 0;

  for (const c of cils) {
    const row = mapaTipo.get(c.tipo);
    if (!row) continue;
    if (c.propriedade !== 'play') {
      if (c.local === 'loja') row.cascos_loja++;
      continue;
    }
    if (c.local === 'cliente') { row.na_rua++; continue; }
    if (c.local !== 'loja') continue;

    const vol = volumeCilindro(c, row.m3_unit);
    if (c.gas === 'parcial' && (c.gas_m3 == null || c.gas_m3 === '')) {
      row.parciais_sem_medida++;
      totalParciaisSemMedida++;
    }
    if (reserv.has(c.id)) {
      row.reservados++;
      row.m3_reservados = round3(row.m3_reservados + vol);
      totalReservadosM3 = round3(totalReservadosM3 + vol);
    } else if (c.gas === 'cheio') {
      row.cheios_livres++;
      row.m3_livres = round3(row.m3_livres + vol);
      totalLivresM3 = round3(totalLivresM3 + vol);
    } else if (c.gas === 'parcial') {
      row.parciais_livres++;
      row.m3_livres = round3(row.m3_livres + vol);
      totalLivresM3 = round3(totalLivresM3 + vol);
    } else {
      row.vazios++;
    }
  }

  for (const r of porTipo) {
    r.m3_loja = round3(r.m3_livres + r.m3_reservados);
    r.m3_base = contarReservado ? r.m3_loja : r.m3_livres;
    r.un_fisico_equiv = r.m3_unit > 0 ? round3(r.m3_base / r.m3_unit) : 0;
  }

  // Produtos de gás mapeados no Olist (modo 'm3' = produto único em m³; modo 'cilindro' = 1 produto por tamanho).
  let totalOlistM3 = 0;
  const produtosM3 = [];
  const produtosMapeados = [];

  for (const pr of prods) {
    const modo = pr.modo === 'm3' ? 'm3' : 'cilindro';
    const saldo = pr.saldo_olist != null ? num(pr.saldo_olist) : null;
    const item = {
      olist_produto_id: pr.olist_produto_id,
      nome: pr.nome || (modo === 'm3' ? 'Gás Hélio (m³)' : `Gás ${pr.cilindro_tipo || 'sem tamanho'}`),
      modo,
      cilindro_tipo: pr.cilindro_tipo || null,
      saldo_olist: saldo,
      saldo_em: pr.saldo_em || null,
      m3_olist: 0,
    };
    if (modo === 'm3') {
      item.m3_olist = saldo != null ? round3(saldo) : 0;
      totalOlistM3 = round3(totalOlistM3 + item.m3_olist);
      produtosM3.push(item);
      produtosMapeados.push(item);
    } else if (pr.cilindro_tipo && mapaTipo.has(pr.cilindro_tipo)) {
      const row = mapaTipo.get(pr.cilindro_tipo);
      item.m3_olist = saldo != null ? round3(saldo * row.m3_unit) : 0;
      row.olist_produtos.push(item);
      if (saldo != null) {
        row.un_olist = round3(row.un_olist + saldo);
        row.m3_olist = round3(row.m3_olist + item.m3_olist);
        totalOlistM3 = round3(totalOlistM3 + item.m3_olist);
      }
      produtosMapeados.push(item);
    } else {
      produtosMapeados.push(item);
    }
  }

  for (const r of porTipo) {
    r.dif_un = round3(r.un_fisico_equiv - r.un_olist);
    r.dif_m3 = round3(r.m3_base - r.m3_olist);
  }

  const m3LojaTotal = round3(totalLivresM3 + totalReservadosM3);
  const m3BaseOlist = contarReservado ? m3LojaTotal : totalLivresM3;
  const diferencaM3 = round3(m3BaseOlist - totalOlistM3);
  const temMapeado = produtosMapeados.some((x) => x.modo === 'm3' || x.cilindro_tipo);
  const temSaldoLido = produtosMapeados.some((x) => x.saldo_olist != null);
  const batendo = temMapeado && temSaldoLido && Math.abs(diferencaM3) < 0.05;

  const alertas = [];
  if (!temMapeado) alertas.push({ nivel: 'alerta', texto: 'Vincule o(s) produto(s) de gás hélio do Olist para comparar e bater o estoque automaticamente.' });
  else if (!temSaldoLido) alertas.push({ nivel: 'alerta', texto: 'Toque em "Ler estoque do Olist" para conferir se os cilindros estão batendo com o Olist.' });
  else if (!batendo) {
    alertas.push({
      nivel: 'erro',
      texto: diferencaM3 > 0
        ? `Diferença de +${round2(diferencaM3)} m³: há MAIS gás nos cilindros físicos (${round2(m3BaseOlist)} m³) do que no Olist (${round2(totalOlistM3)} m³).`
        : `Diferença de ${round2(diferencaM3)} m³: o Olist mostra MAIS gás (${round2(totalOlistM3)} m³) do que existe nos cilindros físicos (${round2(m3BaseOlist)} m³).`,
    });
  }
  if (totalParciaisSemMedida > 0) {
    alertas.push({ nivel: 'alerta', texto: `${totalParciaisSemMedida} cilindro(s) parcial(is) sem medição de m³ (estimados em 50%). Informe o nível real para precisão exata.` });
  }

  return {
    olist_ligado: !!(p.olist_token || env.OLIST_TOKEN),
    sync_modo: p.gas_sync_modo || 'manual',
    contar_reservado: contarReservado,
    tem_mapeado: temMapeado,
    tem_saldo_lido: temSaldoLido,
    batendo,
    totais: {
      m3_livres: round2(totalLivresM3),
      m3_reservados: round2(totalReservadosM3),
      m3_loja_total: round2(m3LojaTotal),
      m3_base_olist: round2(m3BaseOlist),
      m3_olist: round2(totalOlistM3),
      diferenca_m3: round2(diferencaM3),
      parciais_sem_medida: totalParciaisSemMedida,
    },
    por_tipo: porTipo,
    produtos_m3: produtosM3,
    produtos: produtosMapeados,
    alertas,
    historico: u && u.precos ? hist : [],
  };
}

// Vincula um produto do Olist à conciliação de gás (modo 'm3' = estoque unificado em m³, ou modo 'cilindro' = por tamanho).
export async function salvarProduto(env, u, b) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão configura os produtos de gás do Olist.');
  const olistId = String(b.olist_produto_id || '').trim();
  if (!olistId) throw new Erro(400, 'Informe o produto do Olist.');
  const modo = b.modo === 'm3' ? 'm3' : 'cilindro';
  const tipo = modo === 'm3' ? null : String(b.cilindro_tipo || '').trim().toUpperCase() || null;
  if (modo === 'cilindro') {
    const ok = await env.DB.prepare(`SELECT codigo FROM cilindro_tipos WHERE codigo = ?`).bind(tipo).first();
    if (!ok) throw new Erro(400, 'Escolha o tamanho do cilindro (ou marque como produto em m³).');
  }
  let nome = String(b.nome || '').trim() || null;
  let saldo = b.saldo_olist != null && b.saldo_olist !== '' ? num(b.saldo_olist) : null;
  let saldoEm = saldo != null ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null;

  if (await Olist.ligado(env)) {
    try {
      const est = await Olist.obterEstoque(env, olistId);
      if (!nome && est.nome) nome = est.nome;
      saldo = est.saldo;
      saldoEm = new Date().toISOString().slice(0, 19).replace('T', ' ');
    } catch { /* mantém dados enviados se Olist falhar agora */ }
  }

  await env.DB.prepare(`INSERT INTO gas_produtos (olist_produto_id, cilindro_tipo, nome, modo, saldo_olist, saldo_em)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(olist_produto_id) DO UPDATE SET cilindro_tipo = excluded.cilindro_tipo, nome = COALESCE(excluded.nome, gas_produtos.nome),
      modo = excluded.modo, saldo_olist = COALESCE(excluded.saldo_olist, gas_produtos.saldo_olist), saldo_em = COALESCE(excluded.saldo_em, gas_produtos.saldo_em)`)
    .bind(olistId, tipo, nome, modo, saldo, saldoEm).run();

  await registrar(env, u.id, 'gas_produto_vinculado', olistId, `${modo}${tipo ? ' ' + tipo : ''} · ${nome || ''}`);
  return resumo(env, u);
}

export async function removerProduto(env, u, olistId) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão altera produtos de gás.');
  await env.DB.prepare(`DELETE FROM gas_produtos WHERE olist_produto_id = ?`).bind(olistId).run();
  await registrar(env, u.id, 'gas_produto_removido', olistId, null);
  return resumo(env, u);
}

export async function salvarConfig(env, u, b) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão altera a conciliação de gás.');
  const ops = [];
  if (['manual', 'auto'].includes(b.sync_modo)) {
    ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('gas_sync_modo', ?)`).bind(b.sync_modo));
  }
  if (b.contar_reservado !== undefined) {
    ops.push(env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('gas_contar_reservado', ?)`).bind(b.contar_reservado ? 'sim' : 'nao'));
  }
  if (ops.length) {
    await env.DB.batch(ops);
    limparCacheParams();
  }
  return resumo(env, u);
}

// Consulta o saldo atual no Olist para todos os produtos de gás mapeados.
export async function consultarOlist(env, u) {
  if (!u.precos && u.funcao !== 'estoque') throw new Erro(403, 'Sem acesso.');
  if (!(await Olist.ligado(env))) throw new Erro(400, 'O Olist não está ligado.');
  const prods = (await env.DB.prepare(`SELECT olist_produto_id FROM gas_produtos`).all()).results;
  if (!prods.length) throw new Erro(400, 'Nenhum produto de gás do Olist está vinculado ainda.');

  const atualizados = [];
  const erros = [];
  for (const pr of prods) {
    try {
      const est = await Olist.obterEstoque(env, pr.olist_produto_id);
      await env.DB.prepare(`UPDATE gas_produtos SET nome = COALESCE(NULLIF(?, ''), nome), saldo_olist = ?, saldo_em = datetime('now') WHERE olist_produto_id = ?`)
        .bind(est.nome, est.saldo, pr.olist_produto_id).run();
      atualizados.push(est);
    } catch (e) {
      erros.push({ olist_produto_id: pr.olist_produto_id, erro: e.message });
      if (e.status === 429 || e.status === 400) break;
    }
  }
  const r = await resumo(env, u);
  await env.DB.prepare(`INSERT INTO gas_conciliacoes (acao, m3_fisico, m3_reservado, m3_disponivel, m3_olist, diferenca_m3, detalhe, usuario_id)
    VALUES ('consulta', ?,?,?,?,?,?,?)`)
    .bind(r.totais.m3_loja_total, r.totais.m3_reservados, r.totais.m3_livres, r.totais.m3_olist, r.totais.diferenca_m3,
      `${atualizados.length} produto(s) lido(s)${erros.length ? `, ${erros.length} erro(s)` : ''}`, u?.id || null).run();
  return { ...r, atualizados: atualizados.length, erros };
}

// Igualar o estoque de gás no Olist ao gás físico real dos cilindros no Play OS (balanço 'B').
export async function sincronizarComOlist(env, u, b = {}) {
  if (u && !['gestao', 'estoque'].includes(u.funcao)) throw new Erro(403, 'Só gestão ou estoque sincroniza o gás no Olist.');
  if (!(await Olist.ligado(env))) throw new Erro(400, 'O Olist não está ligado.');

  const rAntes = await resumo(env, u || { precos: true, gestao: true });
  if (!rAntes.tem_mapeado) throw new Erro(400, 'Vincule primeiro o(s) produto(s) de gás do Olist.');

  const motivo = String(b.motivo || 'Conciliação cilindros Play OS').trim().slice(0, 70);
  const enviados = [];
  const erros = [];

  // Caso 1: Existe produto único em m³ (modo 'm3') → ajusta esse produto para o total m³ físico da loja
  // (descontando eventual m³ já controlado por produtos específicos de cilindro, se houver híbrido).
  const prodsCil = rAntes.produtos.filter((p) => p.modo === 'cilindro' && p.cilindro_tipo);
  const prodsM3 = rAntes.produtos.filter((p) => p.modo === 'm3');

  let m3JaSincronizadoEmCilindro = 0;

  // Primeiro sincroniza produtos mapeados por tamanho de cilindro (1 produto por tamanho).
  for (const row of rAntes.por_tipo) {
    if (!row.olist_produtos.length) continue;
    // Se houver 1 produto para este tamanho, ajusta para o equivalente físico (ex.: 4 cheios + 1 meio = 4,5).
    const alvoProd = row.olist_produtos[0];
    const alvoQtd = round3(row.un_fisico_equiv);
    m3JaSincronizadoEmCilindro = round3(m3JaSincronizadoEmCilindro + row.m3_base);
    if (alvoProd.saldo_olist != null && Math.abs(alvoProd.saldo_olist - alvoQtd) < 0.001 && !b.forcar) {
      continue;
    }
    try {
      const res = await Olist.lancarEstoque(env, alvoProd.olist_produto_id, 'B', alvoQtd, `Play OS (${row.tipo}): ${motivo}`);
      const saldoFinal = res.saldo != null ? res.saldo : alvoQtd;
      await env.DB.prepare(`UPDATE gas_produtos SET saldo_olist = ?, saldo_em = datetime('now') WHERE olist_produto_id = ?`).bind(saldoFinal, alvoProd.olist_produto_id).run();
      enviados.push({ olist_produto_id: alvoProd.olist_produto_id, nome: alvoProd.nome, antes: alvoProd.saldo_olist, depois: saldoFinal, unidade: 'cil' });
    } catch (e) {
      erros.push({ olist_produto_id: alvoProd.olist_produto_id, nome: alvoProd.nome, erro: e.message });
      if (e.status === 429 || e.status === 400) break;
    }
  }

  // Se houver produto único de Gás Hélio em m³, ajusta para o total m³ físico restante (ou total completo se só usar produto m³).
  if (prodsM3.length && !erros.some((e) => /Limite|Token/i.test(e.erro))) {
    const alvoProd = prodsM3[0];
    const alvoM3 = round3(Math.max(0, rAntes.totais.m3_base_olist - m3JaSincronizadoEmCilindro));
    if (alvoProd.saldo_olist == null || Math.abs(alvoProd.saldo_olist - alvoM3) >= 0.001 || b.forcar) {
      try {
        const res = await Olist.lancarEstoque(env, alvoProd.olist_produto_id, 'B', alvoM3, `Play OS (m³): ${motivo}`);
        const saldoFinal = res.saldo != null ? res.saldo : alvoM3;
        await env.DB.prepare(`UPDATE gas_produtos SET saldo_olist = ?, saldo_em = datetime('now') WHERE olist_produto_id = ?`).bind(saldoFinal, alvoProd.olist_produto_id).run();
        enviados.push({ olist_produto_id: alvoProd.olist_produto_id, nome: alvoProd.nome, antes: alvoProd.saldo_olist, depois: saldoFinal, unidade: 'm³' });
      } catch (e) {
        erros.push({ olist_produto_id: alvoProd.olist_produto_id, nome: alvoProd.nome, erro: e.message });
      }
    }
  }

  const rDepois = await resumo(env, u || { precos: true, gestao: true });
  await env.DB.prepare(`INSERT INTO gas_conciliacoes (acao, m3_fisico, m3_reservado, m3_disponivel, m3_olist, diferenca_m3, detalhe, usuario_id)
    VALUES ('sincronizar', ?,?,?,?,?,?,?)`)
    .bind(rDepois.totais.m3_loja_total, rDepois.totais.m3_reservados, rDepois.totais.m3_livres, rDepois.totais.m3_olist, rDepois.totais.diferenca_m3,
      `${motivo} · ${enviados.length} atualizado(s)${erros.length ? `, ${erros.length} erro(s)` : ''}`, u?.id || null).run();
  if (u) await registrar(env, u.id, 'gas_sincronizado_olist', `${rDepois.totais.m3_base_olist} m³`, JSON.stringify({ enviados, erros }).slice(0, 1000));

  return { ...rDepois, enviados, erros };
}

// Ajusta o nível real de gás (cheio / parcial em m³ ou % / vazio) de um cilindro na loja (ex.: após encher balões na loja).
export async function ajustarGasCilindro(env, u, codigo, b) {
  if (!['gestao', 'estoque', 'montagem'].includes(u.funcao)) throw new Erro(403, 'Sem acesso para ajustar gás do cilindro.');
  const c = await env.DB.prepare(`SELECT c.*, t.m3 FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE c.codigo = ?`)
    .bind(String(codigo || '').toUpperCase()).first();
  if (!c) throw new Erro(404, `Cilindro ${codigo} não encontrado.`);
  if (c.local !== 'loja') throw new Erro(400, 'Só dá para ajustar o gás de cilindro que está na loja.');

  const cap = num(c.m3);
  let novoM3;
  if (b.gas_m3 !== undefined && b.gas_m3 !== '' && b.gas_m3 !== null) {
    novoM3 = round2(Math.min(cap, Math.max(0, num(b.gas_m3))));
  } else if (b.pct !== undefined && b.pct !== '' && b.pct !== null) {
    const pct = Math.min(100, Math.max(0, num(b.pct)));
    novoM3 = round2((cap * pct) / 100);
  } else if (b.gas === 'cheio') novoM3 = cap;
  else if (b.gas === 'vazio') novoM3 = 0;
  else if (b.gas === 'parcial') novoM3 = round2(cap * 0.5);
  else throw new Erro(400, 'Informe o nível de gás (m³ ou percentual).');

  const novoGas = novoM3 <= 0.01 ? 'vazio' : novoM3 >= cap - 0.01 ? 'cheio' : 'parcial';
  const antesM3 = volumeCilindro(c, cap);
  const motivo = String(b.motivo || '').trim() || `Ajuste de gás: ${antesM3} → ${novoM3} m³`;

  await env.DB.batch([
    env.DB.prepare(`UPDATE cilindros SET gas = ?, gas_m3 = ? WHERE id = ?`).bind(novoGas, novoM3, c.id),
    env.DB.prepare(`INSERT INTO movimentos (cilindro_id, tipo, local_antes, local_depois, gas_antes, gas_depois, usuario_id, obs)
      VALUES (?, 'ajuste_gas', 'loja', 'loja', ?, ?, ?, ?)`).bind(c.id, c.gas, novoGas, u.id, `${antesM3} m³ → ${novoM3} m³ · ${motivo}`),
  ]);

  // Se o modo automático estiver ligado, sincroniza silenciosamente com o Olist.
  const p = await params(env);
  let sync = null;
  if (p.gas_sync_modo === 'auto' && await Olist.ligado(env)) {
    try { sync = await sincronizarComOlist(env, u, { motivo: `${c.codigo}: ${antesM3}→${novoM3} m³` }); } catch {}
  }

  return { ok: true, codigo: c.codigo, gas: novoGas, gas_m3: novoM3, antes_m3: antesM3, sincronizado: !!sync };
}
