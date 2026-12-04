// Frota de cilindros: lista, ficha, cadastro, conferência, medição, manutenção, cascos de cliente e baixa.
import { Erro, params, limpo, gravar, stmtChave } from './util.js';
import { exigir, stmtAuditoria } from './acesso.js';
import { agoraBR, hojeBR, dataDe, num, pressaoValida, round3 } from './regras.js';
import { tipos, mapaTipos, acharCilindro, stmtEvento, medir, enriquecer, proximosCodigos } from './comum.js';

const COLS = `f.id, f.codigo, f.tipo, f.dono, f.dono_nome, f.numero_gravado, f.validade_teste, f.onde, f.motivo_fora, f.pressao, f.gas_m3, f.medido_em,
  f.saida_id, f.cliente_id, f.legado, f.obs, f.atualizado_em, t.nome tipo_nome, t.m3 tipo_m3, COALESCE(t.pressao_cheio, 200) pressao_cheio, c.nome cliente_nome`;

export async function listar(env, u, q) {
  exigir(u, 'ver');
  const p = await params(env);
  const busca = String(q.get('q') || '').trim().toUpperCase();
  const where = [];
  const vals = [];
  if (busca) { where.push(`(upper(f.codigo) LIKE ? OR upper(COALESCE(f.numero_gravado,'')) LIKE ? OR upper(COALESCE(c.nome,'')) LIKE ?)`); vals.push(`%${busca}%`, `%${busca}%`, `%${busca}%`); }
  if (q.get('onde')) { where.push('f.onde = ?'); vals.push(q.get('onde')); }
  if (q.get('tipo')) { where.push('f.tipo = ?'); vals.push(q.get('tipo')); }
  if (q.get('fora') !== '1' && !q.get('onde')) where.push(`f.onde != 'fora'`);
  const r = await env.DB.prepare(`SELECT ${COLS} FROM frota f LEFT JOIN cilindro_tipos t ON t.codigo = f.tipo LEFT JOIN clientes c ON c.id = f.cliente_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY t.ordem, f.codigo LIMIT 2000`).bind(...vals).all();
  const hoje = hojeBR();
  const aviso = num(p.aviso_teste_dias) || 90;
  return r.results.map((c) => enriquecer(c, aviso, hoje));
}

export async function ficha(env, u, codigo) {
  exigir(u, 'ver');
  const c0 = await acharCilindro(env, codigo);
  const p = await params(env);
  const [cil, evs, saida] = await env.DB.batch([
    env.DB.prepare(`SELECT ${COLS} FROM frota f LEFT JOIN cilindro_tipos t ON t.codigo = f.tipo LEFT JOIN clientes c ON c.id = f.cliente_id WHERE f.id = ?`).bind(c0.id),
    env.DB.prepare(`SELECT e.*, us.nome usuario_nome, cl.nome cliente_nome FROM eventos e LEFT JOIN usuarios us ON us.id = e.usuario_id
      LEFT JOIN clientes cl ON cl.id = e.cliente_id WHERE e.cilindro_id = ? ORDER BY e.id DESC LIMIT 60`).bind(c0.id),
    env.DB.prepare(`SELECT s.id, s.status, s.modo, s.data_prevista, s.entregue_em, cl.nome cliente_nome, cl.telefone
      FROM saidas s JOIN clientes cl ON cl.id = s.cliente_id WHERE s.id = ?`).bind(c0.saida_id || 0),
  ]);
  return {
    cilindro: enriquecer(cil.results[0], num(p.aviso_teste_dias) || 90),
    eventos: evs.results,
    saida: saida.results[0] || null,
  };
}

// Cadastro em lote: tamanho + quantidade (ou lista de números gravados, um por linha).
export async function cadastrar(env, u, b) {
  exigir(u, 'cilindro_editar');
  const lt = await tipos(env);
  const t = mapaTipos(lt)[b.tipo];
  if (!t) throw new Erro(400, 'Escolha o tamanho do cilindro.');
  const dono = ['play', 'fornecedor', 'cliente'].includes(b.dono) ? b.dono : 'play';
  const numeros = String(b.numeros || '').split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
  const qtd = numeros.length || Math.floor(num(b.quantidade));
  if (qtd < 1 || qtd > 100) throw new Erro(400, 'Cadastre de 1 a 100 cilindros por vez.');
  let donoNome = limpo(b.dono_nome, 80);
  let donoCliente = null;
  if (dono === 'cliente') {
    const cl = await env.DB.prepare('SELECT id, nome FROM clientes WHERE id = ?').bind(num(b.dono_cliente_id)).first();
    if (!cl) throw new Erro(400, 'Escolha o cliente dono do casco.');
    donoCliente = cl.id; donoNome = cl.nome;
  }
  if (dono === 'fornecedor' && !donoNome) throw new Erro(400, 'Diga de qual fornecedor é o cilindro.');
  let pressao = null;
  let m3 = 0;
  if (String(b.pressao ?? '').trim() !== '') {
    const erro = pressaoValida(b.pressao, t.pressao_cheio);
    if (erro) throw new Erro(400, erro);
    pressao = num(b.pressao);
    m3 = medir({ tipo_m3: t.m3, pressao_cheio: t.pressao_cheio }, pressao);
  }
  const validade = dataDe(b.validade_teste);
  const p = await params(env);
  const prefixo = dono === 'fornecedor' ? 'F' : dono === 'cliente' ? 'C' : (p.prefixo_cilindro || 'PB');
  if (numeros.length) {
    const ja = await env.DB.prepare(`SELECT numero_gravado FROM frota WHERE upper(trim(numero_gravado)) IN (${numeros.map(() => '?').join(',')})`).bind(...numeros.map((x) => x.toUpperCase())).all();
    if (ja.results.length) throw new Erro(409, `Já cadastrado: ${ja.results.map((x) => x.numero_gravado).join(', ')}.`);
  }
  const codigos = await proximosCodigos(env, prefixo, qtd);
  const agora = agoraBR();
  const stmts = [stmtChave(env, b.chave)];
  for (let i = 0; i < qtd; i++) {
    stmts.push(env.DB.prepare(`INSERT INTO frota (codigo, tipo, dono, dono_nome, dono_cliente_id, numero_gravado, validade_teste, onde, pressao, gas_m3, medido_em, obs, criado_em, atualizado_em)
      VALUES (?,?,?,?,?,?,?, 'play', ?,?,?,?,?,?)`).bind(codigos[i], t.codigo, dono, donoNome, donoCliente, numeros[i] || null, validade,
      pressao, m3, pressao != null ? agora : null, limpo(b.obs), agora, agora));
    stmts.push(env.DB.prepare(`INSERT INTO eventos (cilindro_id, tipo, onde_antes, onde_depois, pressao_depois, m3_antes, m3_depois, usuario_id, obs, em)
      SELECT id, 'cadastro', NULL, 'play', ?, 0, ?, ?, ?, ? FROM frota WHERE codigo = ?`).bind(pressao, m3, u.id, limpo(b.obs), agora, codigos[i]));
  }
  stmts.push(stmtAuditoria(env, u.id, 'cilindros_cadastrados', `${qtd} ${t.codigo}`, codigos.join(', ')));
  await gravar(env, stmts, [[/UNIQUE constraint failed: frota\.codigo/, 'Outro cadastro foi feito ao mesmo tempo. Tente de novo.']]);
  return { codigos };
}

export async function editar(env, u, codigo, b) {
  exigir(u, 'cilindro_editar');
  const c = await acharCilindro(env, codigo);
  const lt = mapaTipos(await tipos(env));
  const sets = [];
  const vals = [];
  let tipoNovo = null;
  if (b.tipo != null && b.tipo !== c.tipo) {
    if (!lt[b.tipo]) throw new Erro(400, 'Tamanho inválido.');
    if (c.saida_id) throw new Erro(409, 'Este cilindro está numa saída. Desfaça a separação antes de trocar o tamanho.');
    tipoNovo = lt[b.tipo];
    sets.push('tipo = ?'); vals.push(b.tipo);
    if (c.pressao != null) { sets.push('gas_m3 = ?'); vals.push(medir({ tipo_m3: tipoNovo.m3, pressao_cheio: tipoNovo.pressao_cheio }, c.pressao)); }
  }
  if (b.numero_gravado !== undefined) {
    const n = limpo(b.numero_gravado, 40);
    if (n) {
      const ja = await env.DB.prepare('SELECT codigo FROM frota WHERE upper(trim(numero_gravado)) = ? AND id != ?').bind(n.toUpperCase(), c.id).first('codigo');
      if (ja) throw new Erro(409, `Este número gravado já está no cilindro ${ja}.`);
    }
    sets.push('numero_gravado = ?'); vals.push(n);
  }
  if (b.validade_teste !== undefined) { sets.push('validade_teste = ?'); vals.push(dataDe(b.validade_teste)); }
  if (b.obs !== undefined) { sets.push('obs = ?'); vals.push(limpo(b.obs)); }
  if (b.dono != null && ['play', 'fornecedor', 'cliente'].includes(b.dono) && b.dono !== c.dono) {
    if (!u.gestao) throw new Erro(403, 'Só a gestão muda o dono do cilindro.');
    sets.push('dono = ?', 'dono_nome = ?'); vals.push(b.dono, limpo(b.dono_nome, 80));
  } else if (b.dono_nome !== undefined) { sets.push('dono_nome = ?'); vals.push(limpo(b.dono_nome, 80)); }
  if (!sets.length) return { codigo: c.codigo };
  const agora = agoraBR();
  sets.push('atualizado_em = ?'); vals.push(agora);
  const stmts = [env.DB.prepare(`UPDATE frota SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, c.id)];
  if (tipoNovo && c.onde === 'play') {
    const m3n = c.pressao != null ? medir({ tipo_m3: tipoNovo.m3, pressao_cheio: tipoNovo.pressao_cheio }, c.pressao) : num(c.gas_m3);
    stmts.push(stmtEvento(env, { cilindro_id: c.id, tipo: 'ajuste', onde_antes: 'play', onde_depois: 'play', pressao_antes: c.pressao, pressao_depois: c.pressao, m3_antes: c.gas_m3, m3_depois: m3n, usuario_id: u.id, obs: `tamanho corrigido de ${c.tipo} para ${tipoNovo.codigo}`, em: agora }));
  }
  stmts.push(stmtAuditoria(env, u.id, 'cilindro_editado', c.codigo, JSON.stringify(b)));
  await env.DB.batch(stmts);
  return { codigo: c.codigo };
}

// Conferência (inventário): confirma onde está, mede o gás e anota o teste.
// No primeiro registro de um cilindro "a conferir", o gás medido vira saldo de abertura (não é perda).
export async function conferir(env, u, codigo, b) {
  exigir(u, 'cilindro_editar');
  const c = await acharCilindro(env, codigo);
  if (c.onde === 'cliente') throw new Erro(409, `${c.codigo} está numa saída com cliente. Use "Voltou do cliente" para receber.`);
  if (c.saida_id) throw new Erro(409, `${c.codigo} está separado para a saída S-${c.saida_id}. Desfaça a separação antes.`);
  if (c.onde === 'fornecedor') throw new Erro(409, `${c.codigo} foi encher no fornecedor. Quando voltar, registre em "Chegou gás".`);
  const onde = ['play', 'manutencao', 'fora'].includes(b.onde) ? b.onde : 'play';
  const agora = agoraBR();
  let pressao = c.pressao;
  let m3 = num(c.gas_m3);
  if (onde === 'play') {
    const erro = pressaoValida(b.pressao, c.pressao_cheio);
    if (erro) throw new Erro(400, erro);
    pressao = num(b.pressao);
    m3 = medir(c, pressao);
  } else {
    pressao = null; m3 = 0;
  }
  if (onde === 'fora' && !u.gestao && !limpo(b.motivo)) throw new Erro(400, 'Diga o motivo (ex.: não encontrado).');
  const validade = b.validade_teste !== undefined ? dataDe(b.validade_teste) : c.validade_teste;
  const numero = b.numero_gravado !== undefined ? limpo(b.numero_gravado, 40) : c.numero_gravado;
  const tipoEv = c.onde === 'conferir' ? 'abertura' : 'conferencia';
  const stmts = [
    stmtChave(env, b.chave),
    env.DB.prepare(`UPDATE frota SET onde = ?, motivo_fora = ?, pressao = ?, gas_m3 = ?, medido_em = ?, validade_teste = ?, numero_gravado = ?, obs = COALESCE(?, obs), atualizado_em = ? WHERE id = ? AND onde = ?`)
      .bind(onde, onde === 'fora' ? (limpo(b.motivo, 80) || 'não encontrado') : null, pressao, m3, onde === 'play' ? agora : c.medido_em, validade, numero, limpo(b.obs), agora, c.id, c.onde),
    stmtEvento(env, {
      cilindro_id: c.id, tipo: tipoEv, onde_antes: c.onde, onde_depois: onde, pressao_antes: c.pressao, pressao_depois: pressao,
      m3_antes: c.gas_m3, m3_depois: m3, usuario_id: u.id, obs: limpo(b.obs) || (onde === 'fora' ? limpo(b.motivo) : null), em: agora,
    }),
  ];
  await gravar(env, stmts);
  return { codigo: c.codigo, onde, m3: round3(m3) };
}

// Nova leitura do manômetro de um cilindro parado na Play (achou vazamento, corrigiu leitura…).
export async function medirCilindro(env, u, codigo, b) {
  exigir(u, 'cilindro_editar');
  const c = await acharCilindro(env, codigo);
  if (c.onde !== 'play') throw new Erro(409, 'Só dá para medir aqui cilindro que está na Play. Para outros casos use conferência ou retorno.');
  const erro = pressaoValida(b.pressao, c.pressao_cheio);
  if (erro) throw new Erro(400, erro);
  const pressao = num(b.pressao);
  const m3 = medir(c, pressao);
  const agora = agoraBR();
  await gravar(env, [
    stmtChave(env, b.chave),
    env.DB.prepare('UPDATE frota SET pressao = ?, gas_m3 = ?, medido_em = ?, atualizado_em = ? WHERE id = ?').bind(pressao, m3, agora, agora, c.id),
    stmtEvento(env, { cilindro_id: c.id, tipo: 'ajuste', onde_antes: 'play', onde_depois: 'play', pressao_antes: c.pressao, pressao_depois: pressao, m3_antes: c.gas_m3, m3_depois: m3, usuario_id: u.id, obs: limpo(b.obs) || 'nova leitura do manômetro', em: agora }),
  ]);
  return { codigo: c.codigo, m3: round3(m3), diferenca: round3(m3 - num(c.gas_m3)) };
}

export async function manutencao(env, u, codigo, b) {
  exigir(u, 'cilindro_editar');
  const c = await acharCilindro(env, codigo);
  const agora = agoraBR();
  if (b.acao === 'enviar') {
    if (c.onde !== 'play' || c.saida_id) throw new Erro(409, 'Só vai para manutenção cilindro livre na Play.');
    await gravar(env, [
      stmtChave(env, b.chave),
      env.DB.prepare(`UPDATE frota SET onde = 'manutencao', pressao = 0, gas_m3 = 0, atualizado_em = ? WHERE id = ?`).bind(agora, c.id),
      stmtEvento(env, { cilindro_id: c.id, tipo: 'manutencao', onde_antes: 'play', onde_depois: 'manutencao', pressao_antes: c.pressao, pressao_depois: 0, m3_antes: c.gas_m3, m3_depois: 0, usuario_id: u.id, obs: limpo(b.obs) || 'enviado para manutenção/teste', em: agora }),
    ]);
    return { codigo: c.codigo, onde: 'manutencao' };
  }
  if (b.acao === 'voltar') {
    if (c.onde !== 'manutencao') throw new Erro(409, 'Este cilindro não está em manutenção.');
    const validade = dataDe(b.validade_teste) || c.validade_teste;
    await gravar(env, [
      stmtChave(env, b.chave),
      env.DB.prepare(`UPDATE frota SET onde = 'play', pressao = 0, gas_m3 = 0, medido_em = ?, validade_teste = ?, atualizado_em = ? WHERE id = ?`).bind(agora, validade, agora, c.id),
      stmtEvento(env, { cilindro_id: c.id, tipo: 'manutencao_fim', onde_antes: 'manutencao', onde_depois: 'play', pressao_depois: 0, m3_antes: 0, m3_depois: 0, usuario_id: u.id, obs: limpo(b.obs) || (validade ? `teste válido até ${validade}` : 'voltou da manutenção'), em: agora }),
    ]);
    return { codigo: c.codigo, onde: 'play' };
  }
  throw new Erro(400, 'Ação inválida.');
}

// Casco do cliente: ele traz o cilindro dele para encher e leva de volta.
export async function casco(env, u, codigo, b) {
  exigir(u, 'cilindro_editar');
  const c = await acharCilindro(env, codigo);
  if (c.dono !== 'cliente') throw new Erro(409, 'Este cilindro não é de cliente.');
  const agora = agoraBR();
  const erro = pressaoValida(b.pressao, c.pressao_cheio);
  if (erro) throw new Erro(400, erro);
  const pressao = num(b.pressao);
  const m3 = medir(c, pressao);
  if (b.acao === 'receber') {
    if (c.onde === 'play') throw new Erro(409, 'Este casco já está na Play.');
    await gravar(env, [
      stmtChave(env, b.chave),
      env.DB.prepare(`UPDATE frota SET onde = 'play', motivo_fora = NULL, pressao = ?, gas_m3 = ?, medido_em = ?, atualizado_em = ? WHERE id = ?`).bind(pressao, m3, agora, agora, c.id),
      stmtEvento(env, { cilindro_id: c.id, tipo: 'casco_recebido', onde_antes: c.onde, onde_depois: 'play', pressao_depois: pressao, m3_antes: 0, m3_depois: m3, usuario_id: u.id, obs: limpo(b.obs), em: agora }),
    ]);
    return { codigo: c.codigo, onde: 'play' };
  }
  if (b.acao === 'devolver') {
    if (c.onde !== 'play') throw new Erro(409, 'Este casco não está na Play.');
    await gravar(env, [
      stmtChave(env, b.chave),
      env.DB.prepare(`UPDATE frota SET onde = 'fora', motivo_fora = 'com o dono', pressao = ?, gas_m3 = ?, medido_em = ?, atualizado_em = ? WHERE id = ?`).bind(pressao, m3, agora, agora, c.id),
      stmtEvento(env, { cilindro_id: c.id, tipo: 'casco_devolvido', onde_antes: 'play', onde_depois: 'fora', pressao_antes: pressao, m3_antes: m3, m3_depois: m3, usuario_id: u.id, obs: limpo(b.obs), em: agora }),
    ]);
    return { codigo: c.codigo, onde: 'fora' };
  }
  throw new Erro(400, 'Ação inválida.');
}

// Baixa (gestão): perdido fora de saída, sucata, vendido…
export async function baixar(env, u, codigo, b) {
  exigir(u, 'baixa');
  const c = await acharCilindro(env, codigo);
  if (c.saida_id || c.onde === 'cliente') throw new Erro(409, 'Este cilindro está numa saída. Se o cliente não devolveu, use "Não devolvido" na saída.');
  if (c.onde === 'fora') throw new Erro(409, 'Este cilindro já está fora da frota.');
  const motivo = limpo(b.motivo, 80);
  if (!motivo) throw new Erro(400, 'Diga o motivo da baixa.');
  const agora = agoraBR();
  await gravar(env, [
    stmtChave(env, b.chave),
    env.DB.prepare(`UPDATE frota SET onde = 'fora', motivo_fora = ?, pressao = 0, gas_m3 = 0, atualizado_em = ? WHERE id = ?`).bind(motivo, agora, c.id),
    stmtEvento(env, { cilindro_id: c.id, tipo: 'baixa', onde_antes: c.onde, onde_depois: 'fora', pressao_antes: c.pressao, m3_antes: c.gas_m3, m3_depois: 0, usuario_id: u.id, obs: motivo, em: agora }),
    stmtAuditoria(env, u.id, 'cilindro_baixado', c.codigo, motivo),
  ]);
  return { codigo: c.codigo, onde: 'fora' };
}

// Volta um cilindro que estava fora (achado, devolvido pelo fornecedor errado…) para conferência.
export async function reativar(env, u, codigo, b) {
  exigir(u, 'cilindro_editar');
  const c = await acharCilindro(env, codigo);
  if (c.onde !== 'fora') throw new Erro(409, 'Este cilindro não está fora da frota.');
  const agora = agoraBR();
  await gravar(env, [
    stmtChave(env, b.chave),
    env.DB.prepare(`UPDATE frota SET onde = 'conferir', motivo_fora = NULL, pressao = NULL, gas_m3 = 0, atualizado_em = ? WHERE id = ?`).bind(agora, c.id),
    stmtEvento(env, { cilindro_id: c.id, tipo: 'reativado', onde_antes: 'fora', onde_depois: 'conferir', m3_antes: 0, m3_depois: 0, usuario_id: u.id, obs: limpo(b.obs) || 'voltou para a frota', em: agora }),
  ]);
  return { codigo: c.codigo, onde: 'conferir' };
}
