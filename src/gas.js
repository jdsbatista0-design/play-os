// Gás hélio: entrada do fornecedor, envase (do cilindro grande para os menores), remessa ao fornecedor e saldo em m³.
import { Erro, params, limpo, gravar, stmtChave } from './util.js';
import { exigir, stmtAuditoria } from './acesso.js';
import { agoraBR, hojeBR, dataDe, num, round2, round3, pressaoValida, nivelGas, situacaoTeste } from './regras.js';
import { tipos, mapaTipos, acharVarios, stmtEvento, medir, proximosCodigos, normalizarCodigo } from './comum.js';

export async function resumo(env, u) {
  exigir(u, 'ver');
  const [porTipo, ult] = await env.DB.batch([
    env.DB.prepare(`SELECT f.tipo, f.dono, t.nome tipo_nome, t.m3 tipo_m3, t.ordem,
        count(*) n,
        sum(CASE WHEN f.saida_id IS NULL THEN 1 ELSE 0 END) livres,
        sum(CASE WHEN f.gas_m3 >= t.m3 * 0.95 AND f.saida_id IS NULL THEN 1 ELSE 0 END) cheios,
        sum(CASE WHEN f.gas_m3 > t.m3 * 0.03 AND f.gas_m3 < t.m3 * 0.95 AND f.saida_id IS NULL THEN 1 ELSE 0 END) parciais,
        sum(CASE WHEN f.gas_m3 <= t.m3 * 0.03 AND f.saida_id IS NULL THEN 1 ELSE 0 END) vazios,
        sum(CASE WHEN f.saida_id IS NOT NULL THEN 1 ELSE 0 END) separados,
        round(sum(f.gas_m3), 3) m3
      FROM frota f JOIN cilindro_tipos t ON t.codigo = f.tipo
      WHERE f.onde = 'play' GROUP BY f.tipo, f.dono ORDER BY t.ordem, f.dono`),
    env.DB.prepare(`SELECT 'recebimento' tipo, id, data, fornecedor, nota, cilindros, m3, custo, NULL m3_cheios, em FROM recebimentos
      UNION ALL SELECT 'envase', id, data, NULL, NULL, cilindros, m3_fontes, NULL, m3_cheios, em FROM envases
      UNION ALL SELECT 'remessa', id, data, fornecedor, nota, cilindros, m3_residuo, NULL, NULL, em FROM remessas
      ORDER BY em DESC LIMIT 15`),
  ]);
  const linhas = porTipo.results;
  const play = linhas.filter((l) => l.dono === 'play');
  const fornecedor = linhas.filter((l) => l.dono === 'fornecedor');
  const m3Play = round3(play.reduce((s, l) => s + num(l.m3), 0));
  const m3Fornecedor = round3(fornecedor.reduce((s, l) => s + num(l.m3), 0));
  const p = await params(env);
  return {
    m3_total: round3(m3Play + m3Fornecedor),
    m3_cilindros_play: m3Play,
    m3_cilindros_fornecedor: m3Fornecedor,
    minimo_m3: num(p.gas_minimo_m3),
    por_tipo: linhas,
    ultimos: ult.results,
    fornecedores: String(p.fornecedores || '').split(/[\n;]+/).map((x) => x.trim()).filter(Boolean),
  };
}

// Entrada de gás: cilindros que chegaram cheios do fornecedor (dele ou nossos que foram encher).
export async function recebimento(env, u, b) {
  exigir(u, 'gas');
  const itens = Array.isArray(b.itens) ? b.itens : [];
  if (!itens.length) throw new Erro(400, 'Informe os cilindros que chegaram.');
  if (itens.length > 60) throw new Erro(400, 'No máximo 60 cilindros por entrada.');
  const fornecedor = limpo(b.fornecedor, 80);
  if (!fornecedor) throw new Erro(400, 'Diga o fornecedor.');
  const lt = mapaTipos(await tipos(env));
  const data = dataDe(b.data) || hojeBR();
  const agora = agoraBR();
  const vistos = new Set();
  const novos = [];
  const linhas = [];
  const achados = await acharVarios(env, itens.map((it) => it.codigo), { obrigatorio: false });
  const codsNovos = new Set();
  for (const [n, it] of itens.entries()) {
    const cod = normalizarCodigo(it.codigo);
    if (cod && !/^[A-Z0-9._-]{1,30}$/.test(cod)) throw new Erro(400, `Código "${cod}" inválido: use só letras, números, ponto e traço.`);
    const c = cod ? achados.get(cod) || null : null;
    if (!c && cod) { if (codsNovos.has(cod)) throw new Erro(400, `${cod} está repetido na lista.`); codsNovos.add(cod); }
    let t;
    if (c) {
      if (vistos.has(c.id)) throw new Erro(400, `${c.codigo} está repetido na lista.`);
      if (c.dono === 'cliente') throw new Erro(409, `${c.codigo} é casco de cliente, não entra como gás do fornecedor.`);
      if (c.onde === 'cliente' || c.saida_id) throw new Erro(409, `${c.codigo} está numa saída de cliente. Não pode entrar como gás novo.`);
      if (c.onde === 'play' && num(c.gas_m3) > 0.01 && !b.sobrescrever) throw new Erro(409, `${c.codigo} já está na Play com ${round2(c.gas_m3)} m³. Se ele foi encher e voltou, registre a remessa antes; para corrigir a leitura, use "Medir".`);
      t = lt[c.tipo];
      vistos.add(c.id);
    } else {
      t = lt[it.tipo];
      if (!t) throw new Erro(400, `Linha ${n + 1}: escolha o tamanho do cilindro${cod ? ` ${cod}` : ''}.`);
    }
    const pz = String(it.pressao ?? '').trim() === '' ? t.pressao_cheio : it.pressao;
    const erro = pressaoValida(pz, t.pressao_cheio);
    if (erro) throw new Erro(400, `${cod || `Linha ${n + 1}`}: ${erro}`);
    const pressao = num(pz);
    const m3 = medir({ tipo_m3: t.m3, pressao_cheio: t.pressao_cheio }, pressao);
    if (!c) novos.push({ idx: linhas.length, cod, tipo: t.codigo });
    linhas.push({ c, cod, tipo: t.codigo, pressao, m3, m3Antes: c && c.onde === 'play' ? num(c.gas_m3) : 0 });
  }
  // códigos para os cilindros novos do fornecedor sem número
  const semCodigo = novos.filter((x) => !x.cod);
  const gerados = semCodigo.length ? await proximosCodigos(env, 'F', semCodigo.length) : [];
  semCodigo.forEach((x, i) => { linhas[x.idx].cod = gerados[i]; });
  const m3Total = round3(linhas.reduce((s, l) => s + (l.m3 - l.m3Antes), 0));
  const custo = String(b.custo ?? '').trim() === '' ? null : round2(num(b.custo));
  const insRec = env.DB.prepare('INSERT INTO recebimentos (data, fornecedor, nota, cilindros, m3, custo, obs, usuario_id, em) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(data, fornecedor, limpo(b.nota, 40), linhas.length, m3Total, custo, limpo(b.obs), u.id, agora);
  const stmts = [stmtChave(env, b.chave), insRec].filter(Boolean);
  for (const l of linhas) {
    if (!l.c) {
      stmts.push(env.DB.prepare(`INSERT INTO frota (codigo, tipo, dono, dono_nome, onde, pressao, gas_m3, medido_em, criado_em, atualizado_em)
        VALUES (?, ?, 'fornecedor', ?, 'play', ?, ?, ?, ?, ?)`).bind(l.cod, l.tipo, fornecedor, l.pressao, l.m3, agora, agora, agora));
      stmts.push(env.DB.prepare(`INSERT INTO eventos (cilindro_id, tipo, onde_antes, onde_depois, pressao_depois, m3_antes, m3_depois, recebimento_id, usuario_id, obs, em)
        SELECT id, 'recebimento', 'fornecedor', 'play', ?, 0, ?, (SELECT max(id) FROM recebimentos), ?, ?, ? FROM frota WHERE codigo = ?`)
        .bind(l.pressao, l.m3, u.id, `chegou de ${fornecedor}`, agora, l.cod));
    } else {
      stmts.push(env.DB.prepare(`UPDATE frota SET onde = 'play', motivo_fora = NULL, pressao = ?, gas_m3 = ?, medido_em = ?, atualizado_em = ? WHERE id = ?`)
        .bind(l.pressao, l.m3, agora, agora, l.c.id));
      stmts.push(env.DB.prepare(`INSERT INTO eventos (cilindro_id, tipo, onde_antes, onde_depois, pressao_antes, pressao_depois, m3_antes, m3_depois, recebimento_id, usuario_id, obs, em)
        VALUES (?, 'recebimento', ?, 'play', ?, ?, ?, ?, (SELECT max(id) FROM recebimentos), ?, ?, ?)`)
        .bind(l.c.id, l.c.onde, l.c.pressao, l.pressao, l.m3Antes, l.m3, u.id, `chegou de ${fornecedor}`, agora));
    }
  }
  stmts.push(stmtAuditoria(env, u.id, 'gas_recebido', fornecedor, `${linhas.length} cilindros, ${m3Total} m³`));
  const r = await gravar(env, stmts, [[/UNIQUE constraint failed: frota\.codigo/, 'Um código de cilindro novo já existe. Confira a lista.']]);
  return { id: r[stmts.indexOf(insRec)].meta.last_row_id, m3: m3Total, cilindros: linhas.length, codigos: linhas.map((l) => l.cod), custo_m3: custo && m3Total > 0 ? round2(custo / m3Total) : null };
}

// Envase: passa gás de uma ou mais fontes (cilindros grandes) para os cilindros menores.
// Mede antes e depois: o que saiu das fontes menos o que entrou nos cilindros é a perda do envase.
export async function envase(env, u, b) {
  exigir(u, 'gas');
  const fontesIn = Array.isArray(b.fontes) ? b.fontes : [];
  const alvosIn = Array.isArray(b.alvos) ? b.alvos : [];
  if (!fontesIn.length) throw new Erro(400, 'Informe o cilindro de onde sai o gás (fonte).');
  if (!alvosIn.length) throw new Erro(400, 'Informe os cilindros que foram enchidos.');
  if (fontesIn.length > 6 || alvosIn.length > 60) throw new Erro(400, 'Lista grande demais para um envase.');
  const p = await params(env);
  const hoje = hojeBR();
  const aviso = num(p.aviso_teste_dias) || 90;
  const vistos = new Set();
  const fontes = [];
  const achados = await acharVarios(env, [...fontesIn, ...alvosIn].map((x) => x.codigo));
  for (const f of fontesIn) {
    const c = achados.get(normalizarCodigo(f.codigo));
    if (vistos.has(c.id)) throw new Erro(400, `${c.codigo} está repetido.`);
    vistos.add(c.id);
    if (c.onde !== 'play') throw new Erro(409, `Fonte ${c.codigo} não está na Play.`);
    if (c.dono === 'cliente') throw new Erro(409, `${c.codigo} é casco de cliente: o gás dele não é da Play.`);
    if (c.saida_id) throw new Erro(409, `Fonte ${c.codigo} está separada para a saída S-${c.saida_id}.`);
    const pa = String(f.pressao_antes ?? '').trim() === '' ? c.pressao : f.pressao_antes;
    let e = pressaoValida(pa, c.pressao_cheio); if (e) throw new Erro(400, `Fonte ${c.codigo} (antes): ${e}`);
    e = pressaoValida(f.pressao_depois, c.pressao_cheio); if (e) throw new Erro(400, `Fonte ${c.codigo} (depois): ${e}`);
    const antes = num(pa); const depois = num(f.pressao_depois);
    if (depois > antes) throw new Erro(400, `Fonte ${c.codigo}: a pressão depois (${depois}) não pode ser maior que antes (${antes}).`);
    fontes.push({ c, antes, depois, m3a: medir(c, antes), m3d: medir(c, depois) });
  }
  const alvos = [];
  for (const a of alvosIn) {
    const c = achados.get(normalizarCodigo(a.codigo));
    if (vistos.has(c.id)) throw new Erro(400, `${c.codigo} está repetido ou é fonte e alvo ao mesmo tempo.`);
    vistos.add(c.id);
    if (c.onde !== 'play') throw new Erro(409, `${c.codigo} não está na Play${c.onde === 'conferir' ? ' (ainda a conferir)' : ''}.`);
    if (c.dono === 'fornecedor') throw new Erro(409, `${c.codigo} é do fornecedor: não se enche cilindro do fornecedor.`);
    if (situacaoTeste(c.validade_teste, hoje, aviso) === 'vencido') throw new Erro(409, `${c.codigo} está com o teste hidrostático vencido. Não pode ser enchido.`);
    const pa = String(a.pressao_antes ?? '').trim() === '' ? (c.pressao ?? 0) : a.pressao_antes;
    const pd = String(a.pressao_depois ?? '').trim() === '' ? c.pressao_cheio : a.pressao_depois;
    let e = pressaoValida(pa, c.pressao_cheio); if (e) throw new Erro(400, `${c.codigo} (antes): ${e}`);
    e = pressaoValida(pd, c.pressao_cheio); if (e) throw new Erro(400, `${c.codigo} (depois): ${e}`);
    const antes = num(pa); const depois = num(pd);
    if (depois < antes) throw new Erro(400, `${c.codigo}: a pressão depois (${depois}) é menor que antes (${antes}).`);
    alvos.push({ c, antes, depois, m3a: medir(c, antes), m3d: medir(c, depois) });
  }
  const m3Fontes = round3(fontes.reduce((s, f) => s + (f.m3a - f.m3d), 0));
  const m3Cheios = round3(alvos.reduce((s, a) => s + (a.m3d - a.m3a), 0));
  // gás não aparece do nada: se os cilindros receberam bem mais do que a fonte perdeu, alguma leitura está errada
  if (m3Cheios > m3Fontes * 1.1 + 0.05) {
    throw new Erro(409, `As leituras não fecham: os cilindros receberam ${String(m3Cheios).replace('.', ',')} m³, mas a fonte só perdeu ${String(m3Fontes).replace('.', ',')} m³. Confira as pressões ou inclua a outra fonte usada.`);
  }
  const agora = agoraBR();
  const data = hoje;
  const ins = env.DB.prepare('INSERT INTO envases (data, m3_fontes, m3_cheios, cilindros, obs, usuario_id, em) VALUES (?,?,?,?,?,?,?)')
    .bind(data, m3Fontes, m3Cheios, alvos.length, limpo(b.obs), u.id, agora);
  const stmts = [stmtChave(env, b.chave), ins].filter(Boolean);
  for (const f of fontes) {
    stmts.push(env.DB.prepare('UPDATE frota SET pressao = ?, gas_m3 = ?, medido_em = ?, atualizado_em = ? WHERE id = ?').bind(f.depois, f.m3d, agora, agora, f.c.id));
    stmts.push(env.DB.prepare(`INSERT INTO eventos (cilindro_id, tipo, onde_antes, onde_depois, pressao_antes, pressao_depois, m3_antes, m3_depois, envase_id, usuario_id, em)
      VALUES (?, 'envase_fonte', 'play', 'play', ?, ?, ?, ?, (SELECT max(id) FROM envases), ?, ?)`).bind(f.c.id, f.antes, f.depois, f.m3a, f.m3d, u.id, agora));
  }
  for (const a of alvos) {
    stmts.push(env.DB.prepare('UPDATE frota SET pressao = ?, gas_m3 = ?, medido_em = ?, atualizado_em = ? WHERE id = ?').bind(a.depois, a.m3d, agora, agora, a.c.id));
    stmts.push(env.DB.prepare(`INSERT INTO eventos (cilindro_id, tipo, onde_antes, onde_depois, pressao_antes, pressao_depois, m3_antes, m3_depois, envase_id, usuario_id, em)
      VALUES (?, 'envase_alvo', 'play', 'play', ?, ?, ?, ?, (SELECT max(id) FROM envases), ?, ?)`).bind(a.c.id, a.antes, a.depois, a.m3a, a.m3d, u.id, agora));
  }
  stmts.push(stmtAuditoria(env, u.id, 'envase', `${alvos.length} cilindros`, `fontes ${m3Fontes} m³ → cheios ${m3Cheios} m³`));
  const r = await gravar(env, stmts);
  const perda = round3(m3Fontes - m3Cheios);
  return {
    id: r[stmts.indexOf(ins)].meta.last_row_id,
    m3_fontes: m3Fontes, m3_cheios: m3Cheios, perda_m3: perda,
    perda_pct: m3Fontes > 0 ? Math.round((perda / m3Fontes) * 1000) / 10 : 0,
    cheios: alvos.filter((a) => nivelGas(a.m3d, a.c.tipo_m3) === 'cheio').length,
    fontes: fontes.map((f) => ({ codigo: f.c.codigo, sobra_m3: round3(f.m3d), pressao: f.depois })),
  };
}

// Remessa: cilindros que voltam para o fornecedor (vazios dele) ou vão encher lá (nossos).
// O gás que ainda está dentro é resíduo devolvido: foi pago e não foi vendido.
export async function remessa(env, u, b) {
  exigir(u, 'gas');
  const itens = Array.isArray(b.itens) ? b.itens : [];
  if (!itens.length) throw new Erro(400, 'Informe os cilindros que vão para o fornecedor.');
  if (itens.length > 60) throw new Erro(400, 'No máximo 60 cilindros por remessa.');
  const fornecedor = limpo(b.fornecedor, 80);
  if (!fornecedor) throw new Erro(400, 'Diga o fornecedor.');
  const vistos = new Set();
  const linhas = [];
  const achados = await acharVarios(env, itens.map((it) => it.codigo));
  for (const it of itens) {
    const c = achados.get(normalizarCodigo(it.codigo));
    if (vistos.has(c.id)) throw new Erro(400, `${c.codigo} está repetido.`);
    vistos.add(c.id);
    if (c.onde !== 'play') throw new Erro(409, `${c.codigo} não está na Play.`);
    if (c.saida_id) throw new Erro(409, `${c.codigo} está separado para a saída S-${c.saida_id}.`);
    if (c.dono === 'cliente') throw new Erro(409, `${c.codigo} é casco de cliente.`);
    const pz = String(it.pressao ?? '').trim() === '' ? 0 : it.pressao;
    const e = pressaoValida(pz, c.pressao_cheio);
    if (e) throw new Erro(400, `${c.codigo}: ${e}`);
    const pressao = num(pz);
    linhas.push({ c, pressao, m3: medir(c, pressao) });
  }
  const residuo = round3(linhas.reduce((s, l) => s + l.m3, 0));
  const agora = agoraBR();
  const data = dataDe(b.data) || hojeBR();
  const ins = env.DB.prepare('INSERT INTO remessas (data, fornecedor, nota, cilindros, m3_residuo, obs, usuario_id, em) VALUES (?,?,?,?,?,?,?,?)')
    .bind(data, fornecedor, limpo(b.nota, 40), linhas.length, residuo, limpo(b.obs), u.id, agora);
  const stmts = [stmtChave(env, b.chave), ins].filter(Boolean);
  for (const l of linhas) {
    const destino = l.c.dono === 'play' ? 'fornecedor' : 'fora';
    stmts.push(env.DB.prepare(`UPDATE frota SET onde = ?, motivo_fora = ?, pressao = 0, gas_m3 = 0, medido_em = ?, atualizado_em = ? WHERE id = ?`)
      .bind(destino, destino === 'fora' ? `devolvido a ${fornecedor}` : null, agora, agora, l.c.id));
    stmts.push(env.DB.prepare(`INSERT INTO eventos (cilindro_id, tipo, onde_antes, onde_depois, pressao_antes, pressao_depois, m3_antes, m3_depois, remessa_id, usuario_id, obs, em)
      VALUES (?, 'remessa_fornecedor', 'play', ?, ?, 0, ?, 0, (SELECT max(id) FROM remessas), ?, ?, ?)`)
      .bind(l.c.id, destino, l.pressao, l.m3, u.id, l.c.dono === 'play' ? `foi encher em ${fornecedor}` : `devolvido a ${fornecedor}`, agora));
  }
  stmts.push(stmtAuditoria(env, u.id, 'remessa_fornecedor', fornecedor, `${linhas.length} cilindros, resíduo ${residuo} m³`));
  const r = await gravar(env, stmts);
  return { id: r[stmts.indexOf(ins)].meta.last_row_id, cilindros: linhas.length, residuo_m3: residuo };
}
