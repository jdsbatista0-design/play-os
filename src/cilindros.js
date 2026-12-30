// Cilindros: cadastro individual, custódia, comodato/locação com termo, prorrogação e capacidades em m³.

import { hojeBR, situacaoComodato, contaCorrenteDiaria, situacaoTeste, prazoComodato, prorrogacaoComodato, num, round2, volumeCilindro, diasEntre, SQL_FILTRO_COMODATOS_PENDENTES } from './regras.js';
import { tokenAleatorio, registrar, pode } from './acesso.js';
import { Erro, params } from './util.js';
import * as Ctr from './contratos.js';
import { derivarEstado3D, paraCamposLegados, validarEstado3D, proximaAcaoCilindro, LABELS_LOCALIZACAO, LABELS_CONDICAO, LABELS_SITUACAO } from './regras_cilindros.js';

const TIPOS_LOCAL = ['loja', 'manutencao', 'baixado'];

export async function listar(env, u, q) {
  const where = [];
  const bind = [];
  for (const campo of ['local', 'gas', 'tipo', 'propriedade']) {
    if (q.get(campo)) { where.push(`c.${campo} = ?`); bind.push(q.get(campo)); }
  }
  if (q.get('q')) {
    where.push(`(c.codigo LIKE ? OR c.numero_gravado LIKE ? OR cl.nome LIKE ? OR dono.nome LIKE ?)`);
    const t = `%${q.get('q')}%`;
    bind.push(t, t, t, t);
  }
  const sql = `
    SELECT c.*, cl.nome cliente_nome, dono.nome dono_nome, t.nome tipo_nome, t.m3,
      k.id comodato_id, k.entregue_em, k.dias_livres, k.diaria, k.prorrogacao_dias, k.termo_aceite_em
    FROM cilindros c
    JOIN cilindro_tipos t ON t.codigo = c.tipo
    LEFT JOIN clientes cl ON cl.id = c.cliente_id
    LEFT JOIN clientes dono ON dono.id = c.dono_cliente_id
    LEFT JOIN comodatos k ON k.cilindro_id = c.id AND k.status = 'aberto'
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY t.ordem, c.codigo`;
  const [r, p] = await Promise.all([env.DB.prepare(sql).bind(...bind).all(), params(env)]);
  return r.results.map((c) => enriquecer(c, p, u));
}

export async function detalhe(env, u, codigo) {
  const db = env.DB;
  const cod = String(codigo || '').trim();
  const c = await db.prepare(`
    SELECT c.*, cl.nome cliente_nome, cl.telefone cliente_telefone, cl.whatsapp cliente_whatsapp, cl.endereco cliente_endereco, cl.bairro cliente_bairro, cl.cidade cliente_cidade,
      dono.nome dono_nome, t.nome tipo_nome, t.m3, t.preco_final, t.preco_especial
    FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo
    LEFT JOIN clientes cl ON cl.id = c.cliente_id
    LEFT JOIN clientes dono ON dono.id = c.dono_cliente_id
    WHERE upper(c.codigo) = upper(?) OR upper(trim(COALESCE(c.numero_gravado,''))) = upper(?)`).bind(cod, cod).first();
  if (!c) throw new Erro(404, 'Cilindro não encontrado.');
  const [p, lote] = await Promise.all([
    params(env),
    db.batch([
      db.prepare(`SELECT k.*, cl.nome cliente_nome, cl.telefone cliente_telefone FROM comodatos k
        JOIN clientes cl ON cl.id = k.cliente_id WHERE k.cilindro_id = ? AND k.status = 'aberto'`).bind(c.id),
      db.prepare(`SELECT m.*, us.nome usuario_nome, cl.nome cliente_nome FROM movimentos m
        LEFT JOIN usuarios us ON us.id = m.usuario_id LEFT JOIN clientes cl ON cl.id = m.cliente_id
        WHERE m.cilindro_id = ? ORDER BY m.id DESC LIMIT 100`).bind(c.id),
      db.prepare(`SELECT op.*, us.nome usuario_nome, cl.nome cliente_nome FROM cilindro_operacoes op
        LEFT JOIN usuarios us ON us.id = op.usuario_id LEFT JOIN clientes cl ON cl.id = op.cliente_id
        WHERE op.cilindro_saida_id = ? OR op.cilindro_retorno_id = ? OR op.cilindro_origem_id = ? OR op.cilindro_destino_id = ?
        ORDER BY op.id DESC LIMIT 80`).bind(c.id, c.id, c.id, c.id),
      db.prepare(`SELECT i.*, us.nome usuario_nome FROM cilindro_inspecoes i
        LEFT JOIN usuarios us ON us.id = i.usuario_id
        WHERE i.cilindro_id = ? ORDER BY i.data_realizacao DESC, i.id DESC LIMIT 30`).bind(c.id),
      db.prepare(`SELECT ct.id, ct.codigo, ct.tipo, ct.titulo, ct.status, ct.data_retirada, ct.data_devolucao, ct.assinado_em, ct.token, cc.papel, cc.vinculado_em, cc.devolvido_em
        FROM contrato_cilindros cc JOIN contratos ct ON ct.id = cc.contrato_id
        WHERE cc.cilindro_id = ? ORDER BY cc.id DESC LIMIT 20`).bind(c.id),
    ]),
  ]);
  const comodato = lote[0].results[0] || null;
  const movimentos = lote[1].results;
  const operacoes = lote[2].results;
  const inspecoes = lote[3].results;
  const contratos = lote[4].results;
  const est = derivarEstado3D(c);
  const hoje = hojeBR();
  const diasNaSituacao = c.ultima_mov_em ? Math.max(0, diasEntre(String(c.ultima_mov_em).slice(0, 10), hoje)) : Math.max(0, diasEntre(String(c.criado_em || hoje).slice(0, 10), hoje));
  const sitCom = comodato ? situacaoComodato(comodato) : null;
  const cilEnr = {
    ...c,
    ...est,
    valor_aquisicao: u?.gestao ? c.valor_aquisicao : null,
    localizacao_nome: LABELS_LOCALIZACAO[est.localizacao] || est.localizacao,
    condicao_op_nome: LABELS_CONDICAO[est.condicao_op] || est.condicao_op,
    situacao_com_nome: LABELS_SITUACAO[est.situacao_com] || est.situacao_com,
    dias_na_situacao: diasNaSituacao,
    diasAtraso: sitCom?.diasAtraso || 0,
    gas_m3_real: volumeCilindro(c, c.m3),
    teste: situacaoTeste(c.validade_teste, hoje, num(p.aviso_teste_dias)),
  };
  cilEnr.proxima_acao = proximaAcaoCilindro(cilEnr, hoje, num(p.aviso_teste_dias));
  const opsSeguras = u?.gestao ? operacoes : operacoes.map((o) => ({ ...o, preco_m3: null }));
  const inspSeguras = u?.gestao ? inspecoes : inspecoes.map((i) => ({ ...i, custo: null }));
  // Pedido aberto com este cilindro: a ficha leva até ele, em vez de oferecer outra OS.
  const osAberta = await db.prepare(`SELECT o.id, o.numero, cl.nome cliente_nome, r.status FROM rotas_paradas r JOIN ordens_servico o ON o.id = r.os_id LEFT JOIN clientes cl ON cl.id = r.cliente_id
    WHERE (r.cilindro_entrega_id = ?1 OR r.cilindro_recolha_id = ?1) AND r.status NOT IN ('concluido','cancelado') ORDER BY r.id LIMIT 1`).bind(c.id).first();
  return {
    cilindro: cilEnr,
    os_aberta: osAberta || null,
    comodato: comodato ? comodatoPublico({ ...comodato, ...sitCom }, u) : null,
    contrato_ativo: contratos.find((ct) => ct.papel === 'ativo' && !['arquivado', 'cancelado'].includes(ct.status)) || null,
    contratos,
    operacoes: opsSeguras,
    inspecoes: inspSeguras,
    movimentos,
  };
}

export async function criar(env, u, b, opc = {}) {
  const p = await params(env);
  const tipo = await env.DB.prepare(`SELECT codigo, m3, bar_cheio FROM cilindro_tipos WHERE codigo = ?`).bind(b.tipo).first();
  if (!tipo) throw new Erro(400, 'Escolha a capacidade do cilindro.');
  const propriedade = ['play', 'cliente', 'terceiro'].includes(b.propriedade) ? b.propriedade : 'play';
  if (propriedade !== 'play' && !b.dono_cliente_id) throw new Erro(400, 'Informe de quem é o cilindro.');
  const qtd = propriedade === 'play' ? Math.min(Math.max(parseInt(b.quantidade || 1, 10), 1), 200) : 1;

  const serie = qtd === 1 ? (String(b.numero_gravado || '').trim() || null) : null;
  if (serie) {
    const dup = await env.DB.prepare(`SELECT codigo FROM cilindros WHERE upper(trim(numero_gravado)) = upper(?)`).bind(serie).first();
    if (dup) throw new Erro(409, `Número de série "${serie}" já está cadastrado no cilindro ${dup.codigo}.`);
  }

  // Decisão Jow (07/12/2026): Estoque e Gestão podem cadastrar cilindro na situação real (cheio, vazio, parcial, fornecedor, manutenção, bloqueado) sem trava burocrática.
  const condicaoOp = b.condicao_op || (['cheio', 'parcial', 'vazio'].includes(b.gas) ? b.gas : 'vazio');
  const localizacao = b.localizacao || (condicaoOp === 'em_manutencao' ? 'em_manutencao' : 'na_play');
  const situacaoCom = b.situacao_com || (
    propriedade === 'play' && localizacao === 'na_play' && ['cheio', 'parcial', 'vazio', 'aguardando_envase'].includes(condicaoOp)
      ? 'disponivel'
      : localizacao === 'no_cliente' ? 'em_comodato' : 'sem_vinculo'
  );
  const val3d = validarEstado3D(localizacao, condicaoOp, situacaoCom, { cliente_id: b.cliente_id || null });
  if (!val3d.ok) throw new Erro(400, val3d.erro);

  const leg = paraCamposLegados(localizacao, condicaoOp);
  let gasM3 = 0;
  if (condicaoOp === 'cheio') gasM3 = num(tipo.m3);
  else if (condicaoOp === 'parcial') {
    if (b.bar != null && b.bar !== '' && num(tipo.bar_cheio) > 0) {
      gasM3 = round2(Math.min(num(tipo.m3), Math.max(0, num(tipo.m3) * num(b.bar) / num(tipo.bar_cheio))));
    } else if (b.gas_m3 != null && b.gas_m3 !== '') {
      gasM3 = round2(Math.min(num(tipo.m3), Math.max(0, num(b.gas_m3))));
    } else {
      gasM3 = round2(num(tipo.m3) * 0.5);
    }
  }
  const foto = b.foto && (String(b.foto).startsWith('data:image/') || String(b.foto).startsWith('/')) ? String(b.foto).slice(0, 420000) : null;
  const prefixo = (p.prefixo_cilindro || 'PB').toUpperCase();
  const ultimo = await env.DB.prepare(`SELECT codigo FROM cilindros WHERE codigo LIKE ? ORDER BY length(codigo) DESC, codigo DESC LIMIT 1`).bind(`${prefixo}-%`).first('codigo');
  let seq = ultimo ? parseInt(ultimo.split('-').pop(), 10) || 0 : 0;
  const criados = [];
  const clienteIdCriar = localizacao === 'no_cliente' && b.cliente_id ? Number(b.cliente_id) : null;
  for (let i = 0; i < qtd; i++) {
    seq += 1;
    const codigo = `${prefixo}-${String(seq).padStart(4, '0')}`;
    const r = await env.DB.prepare(`
      INSERT INTO cilindros (
        codigo, tipo, propriedade, dono_cliente_id, cliente_id, numero_gravado, fabricante, data_aquisicao, valor_aquisicao,
        foto, condicao_fisica, validade_teste, local, gas, gas_m3, localizacao, condicao_op, situacao_com, ultima_mov_em, obs
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),?)`)
      .bind(
        codigo, b.tipo, propriedade, propriedade === 'play' ? null : b.dono_cliente_id, clienteIdCriar,
        serie, limpo(b.fabricante), limpo(b.data_aquisicao), b.valor_aquisicao != null && b.valor_aquisicao !== '' ? round2(num(b.valor_aquisicao)) : null,
        foto, b.condicao_fisica || 'boa', limpo(b.validade_teste),
        leg.local, leg.gas, gasM3, localizacao, condicaoOp, situacaoCom, limpo(b.obs)
      ).run();
    await mov(env, u, { cilindro_id: r.meta.last_row_id, tipo: propriedade === 'cliente' ? 'casco_recebido' : 'cadastro', local_depois: leg.local, gas_depois: leg.gas, cliente_id: propriedade === 'play' ? null : b.dono_cliente_id });
    criados.push(codigo);
  }
  await registrar(env, u.id, 'cilindro_cadastrado', criados.join(','), `${qtd}x ${b.tipo}`, { depois: { criados, tipo: b.tipo, propriedade, localizacao, condicaoOp, situacaoCom } });
  return { criados };
}

export async function editar(env, u, codigo, b) {
  const c = await pegar(env, codigo);
  const serieNova = b.numero_gravado !== undefined ? (String(b.numero_gravado || '').trim() || null) : c.numero_gravado;
  if (serieNova && serieNova.toUpperCase() !== String(c.numero_gravado || '').trim().toUpperCase()) {
    const dup = await env.DB.prepare(`SELECT codigo FROM cilindros WHERE upper(trim(numero_gravado)) = upper(?) AND id != ?`).bind(serieNova, c.id).first();
    if (dup) throw new Erro(409, `Número de série "${serieNova}" já pertence ao cilindro ${dup.codigo}.`);
  }
  if (b.tipo && b.tipo !== c.tipo) {
    const tipoNovo = await env.DB.prepare(`SELECT codigo FROM cilindro_tipos WHERE codigo = ?`).bind(b.tipo).first();
    if (!tipoNovo) throw new Erro(400, `Capacidade "${b.tipo}" inválida.`);
    if (!u?.gestao && (c.localizacao === 'no_cliente' || num(c.gas_m3) > 0)) {
      throw new Erro(403, 'Só a gestão pode alterar a capacidade de um cilindro com gás ou em cliente.');
    }
  }
  const propNova = ['play', 'cliente', 'terceiro'].includes(b.propriedade) ? b.propriedade : null;
  if (propNova === 'cliente' && !c.dono_cliente_id && !b.dono_cliente_id) {
    throw new Erro(400, 'Informe o cliente dono ao alterar propriedade para cliente.');
  }
  const fotoNova = b.foto !== undefined ? (b.foto && (String(b.foto).startsWith('data:image/') || String(b.foto).startsWith('/')) ? String(b.foto).slice(0, 420000) : null) : c.foto;
  const valAq = b.valor_aquisicao !== undefined ? (b.valor_aquisicao === '' || b.valor_aquisicao === null ? null : round2(num(b.valor_aquisicao))) : c.valor_aquisicao;
  await env.DB.prepare(`
    UPDATE cilindros SET
      numero_gravado = ?, validade_teste = ?, obs = ?, tipo = COALESCE(?, tipo),
      fabricante = ?, data_aquisicao = ?, valor_aquisicao = ?, condicao_fisica = ?, foto = ?,
      propriedade = COALESCE(?, propriedade), dono_cliente_id = COALESCE(?, dono_cliente_id)
    WHERE id = ?
  `).bind(
    serieNova, b.validade_teste !== undefined ? limpo(b.validade_teste) : c.validade_teste,
    b.obs !== undefined ? limpo(b.obs) : c.obs, b.tipo || null,
    b.fabricante !== undefined ? limpo(b.fabricante) : c.fabricante,
    b.data_aquisicao !== undefined ? limpo(b.data_aquisicao) : c.data_aquisicao,
    valAq, b.condicao_fisica || c.condicao_fisica || 'boa', fotoNova,
    propNova, b.dono_cliente_id ? Number(b.dono_cliente_id) : null,
    c.id
  ).run();
  await registrar(env, u.id, 'cilindro_editado', c.codigo, b.motivo || 'Cadastro atualizado', {
    antes: { numero_gravado: c.numero_gravado, tipo: c.tipo, validade_teste: c.validade_teste, fabricante: c.fabricante, valor_aquisicao: c.valor_aquisicao },
    depois: { numero_gravado: serieNova, tipo: b.tipo || c.tipo, validade_teste: b.validade_teste ?? c.validade_teste, fabricante: b.fabricante ?? c.fabricante, valor_aquisicao: valAq },
    motivo: b.motivo || 'Edição cadastral',
  });
  return { ok: true };
}

export async function salvarCapacidade(env, u, b) {
  const codigo = String(b.codigo || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const nome = String(b.nome || '').trim();
  const m3 = round2(num(b.m3));
  if (!codigo || !nome || !(m3 > 0)) throw new Erro(400, 'Informe código, identificação e capacidade em m³ maior que zero.');
  const barCheio = b.bar_cheio !== undefined && b.bar_cheio !== null && b.bar_cheio !== '' ? round2(num(b.bar_cheio)) : null;
  if (barCheio !== null && !(barCheio > 0)) throw new Erro(400, 'A pressão de cheio (bar) deve ser maior que zero.');
  const ordem = parseInt(b.ordem, 10) || Math.round(m3 * 10);
  await env.DB.prepare(`
    INSERT INTO cilindro_tipos (codigo, nome, m3, bar_cheio, ordem, preco_final, preco_especial, ativo)
    VALUES (?,?,?,?,?,?,?,1)
    ON CONFLICT(codigo) DO UPDATE SET
      nome = excluded.nome,
      m3 = excluded.m3,
      bar_cheio = COALESCE(excluded.bar_cheio, cilindro_tipos.bar_cheio),
      ordem = excluded.ordem,
      preco_final = COALESCE(excluded.preco_final, cilindro_tipos.preco_final),
      preco_especial = COALESCE(excluded.preco_especial, cilindro_tipos.preco_especial),
      ativo = 1
  `).bind(codigo, nome, m3, barCheio, ordem, b.preco_final != null && b.preco_final !== '' ? round2(num(b.preco_final)) : null, b.preco_especial != null && b.preco_especial !== '' ? round2(num(b.preco_especial)) : null).run();
  await registrar(env, u.id, 'capacidade_salva', codigo, `${nome} (${m3} m³${barCheio ? ` · ${barCheio} bar` : ''})`);
  return { ok: true, codigo };
}

export async function entregar(env, u, codigo, b, opc = {}) {
  const c = await pegar(env, codigo);
  const p = await params(env);
  if (c.propriedade !== 'play') throw new Erro(400, 'Este cilindro não é da Play Balão. Use "Devolver ao dono".');
  if (c.local !== 'loja') throw new Erro(400, `O cilindro não está na loja (está em: ${c.local}).`);
  if (c.gas === 'vazio') throw new Erro(400, 'O cilindro está vazio. Encha antes de entregar.');
  if (!opc.inventario && situacaoTeste(c.validade_teste) === 'vencido') throw new Erro(400, 'Teste hidrostático vencido: o cilindro não pode sair.');
  const cliente = await env.DB.prepare(`SELECT id, nome, documento, telefone FROM clientes WHERE id = ?`).bind(b.cliente_id).first();
  if (!cliente) throw new Erro(400, 'Escolha o cliente.');
  const tipoInfo = await env.DB.prepare(`SELECT nome FROM cilindro_tipos WHERE codigo = ?`).bind(c.tipo).first();
  if (!opc.pedido && !opc.inventario) {
    const reservado = await env.DB.prepare(`SELECT pe.numero FROM pedido_cilindros pc JOIN pedidos pe ON pe.id = pc.pedido_id
      WHERE pc.cilindro_id = ? AND pc.entregue_em IS NULL AND pe.status IN ('separacao','montagem','pronto','em_rota')`).bind(c.id).first('numero');
    if (reservado) throw new Erro(409, `Este cilindro está separado para o pedido ${reservado}. Entregue pelo pedido.`);
  }
  const entregue = b.entregue_em || hojeBR();
  const token = tokenAleatorio(16);
  const dias = Number.isFinite(parseInt(b.dias_livres, 10)) && u.gestao ? parseInt(b.dias_livres, 10) : num(p.dias_livres);
  const r = await env.DB.batch([
    env.DB.prepare(`INSERT INTO comodatos (cilindro_id, cliente_id, pedido_olist, entregue_em, dias_livres, diaria, termo_token, troca_de, entregue_por, obs)
      SELECT ?,?,?,?,?,?,?,?,?,? FROM cilindros WHERE id = ? AND local = 'loja'`)
      .bind(c.id, cliente.id, limpo(b.pedido_olist), entregue, dias, num(p.diaria), token, b.troca_de || null, u.id, b.obs || null, c.id),
    env.DB.prepare(`UPDATE cilindros SET local = 'cliente', cliente_id = ?, localizacao = 'no_cliente', situacao_com = ?, ultima_mov_em = datetime('now') WHERE id = ? AND local = 'loja'`).bind(cliente.id, b.situacao_com || 'em_comodato', c.id),
  ]).catch((e) => { throw traduzir(e); });
  if (r[0].meta.changes !== 1 || r[1].meta.changes !== 1) throw new Erro(409, 'O cilindro mudou de lugar enquanto você registrava. Abra de novo.');
  const comodatoId = r[0].meta.last_row_id;
  if (!opc.inventario) await mov(env, u, { cilindro_id: c.id, tipo: b.troca_de ? 'troca_saida' : 'entrega', local_antes: 'loja', local_depois: 'cliente', gas_antes: c.gas, gas_depois: c.gas, cliente_id: cliente.id, comodato_id: comodatoId, pedido_olist: limpo(b.pedido_olist) });
  // Registra automaticamente na Central de Contratos (com o mesmo token)
  let contratoId = null;
  try {
    contratoId = await Ctr.criarDoComodato(env, u, {
      comodatoId,
      cilindro: { ...c, tipo_nome: tipoInfo?.nome || c.tipo },
      cliente,
      pedidoOlist: limpo(b.pedido_olist),
      entregueEm: entregue,
      diasLivres: dias,
      diaria: num(p.diaria),
      token,
      origin: opc.origin || '',
    });
  } catch (e) { console.error('contrato do comodato', e?.message || e); }
  return { comodato_id: comodatoId, contrato_id: contratoId, termo_token: token };
}

export async function devolver(env, u, codigo, b) {
  const c = await pegarComTipo(env, codigo);
  const k = await env.DB.prepare(`SELECT * FROM comodatos WHERE cilindro_id = ? AND status = 'aberto'`).bind(c.id).first();
  if (!k) throw new Erro(400, 'Este cilindro não tem comodato aberto.');
  const data = b.devolvido_em || hojeBR();
  if (data < k.entregue_em) throw new Erro(400, 'A devolução não pode ser antes da entrega.');
  const gas = ['vazio', 'parcial', 'cheio'].includes(b.gas) ? b.gas : 'vazio';
  const gasM3 = gas === 'cheio' ? num(c.m3) : gas === 'vazio' ? 0 : (b.gas_m3 != null && b.gas_m3 !== '' ? round2(Math.min(num(c.m3), Math.max(0, num(b.gas_m3)))) : round2(num(c.m3) * 0.5));
  const fechou = await env.DB.prepare(`UPDATE comodatos SET status = 'encerrado', devolvido_em = ?, recebido_por = ? WHERE id = ? AND status = 'aberto'`).bind(data, u.id, k.id).run();
  if (fechou.meta.changes !== 1) throw new Erro(409, 'Esta devolução já foi registrada por outra pessoa.');
  await env.DB.prepare(`UPDATE cilindros SET local = 'loja', cliente_id = NULL, gas = ?, gas_m3 = ?, localizacao = 'na_play', condicao_op = ?, situacao_com = 'disponivel', contrato_ativo_id = NULL, ultima_mov_em = datetime('now') WHERE id = ?`).bind(gas, gasM3, gas, c.id).run();
  await mov(env, u, { cilindro_id: c.id, tipo: b.troca ? 'troca_volta' : 'devolucao', local_antes: 'cliente', local_depois: 'loja', gas_antes: c.gas, gas_depois: gas, cliente_id: k.cliente_id, comodato_id: k.id, pedido_olist: k.pedido_olist, obs: b.obs || (gas === 'parcial' ? `Voltou com ${gasM3} m³` : null) });
  try { await Ctr.arquivarPorComodato(env, u, k.id, data, b.obs || ''); } catch (e) { console.error('arquivar contrato comodato', e?.message || e); }
  const s = situacaoComodato({ ...k, devolvido_em: data });
  return { codigo: c.codigo, comodato_id: k.id, cliente_id: k.cliente_id, ...(u.precos ? { valorDiarias: s.valorDiarias, aLancar: s.aLancar } : {}), diasAtraso: s.diasAtraso };
}

// Devolução em lote (bipagem contínua no galpão ou volta de rota).
export async function devolverLote(env, u, b) {
  const lista = Array.isArray(b.itens) ? b.itens : (Array.isArray(b.codigos) ? b.codigos.map((codigo) => ({ codigo, gas: b.gas || 'vazio' })) : []);
  if (!lista.length) throw new Erro(400, 'Adicione ao menos um cilindro para devolver.');
  const ok = [], erros = [];
  for (const it of lista.slice(0, 60)) {
    const cod = String(it.codigo || '').trim().toUpperCase();
    if (!cod) continue;
    try {
      const r = await devolver(env, u, cod, { devolvido_em: b.devolvido_em || hojeBR(), gas: it.gas || 'vazio', gas_m3: it.gas_m3, obs: b.obs });
      ok.push(r);
    } catch (e) {
      erros.push({ codigo: cod, erro: e.message });
    }
  }
  return { ok, erros };
}

export async function trocar(env, u, b) {
  if (!b.volta || !b.sai) throw new Erro(400, 'Informe o cilindro que volta e o que sai.');
  if (b.volta === b.sai) throw new Erro(400, 'O cilindro que volta e o que sai não podem ser o mesmo.');
  const sai = await pegar(env, b.sai);
  if (sai.propriedade !== 'play' || sai.local !== 'loja' || sai.gas === 'vazio' || situacaoTeste(sai.validade_teste) === 'vencido') {
    throw new Erro(400, `O cilindro ${b.sai} precisa estar na loja, cheio e com teste em dia.`);
  }
  const voltou = await devolver(env, u, b.volta, { devolvido_em: b.data, gas: b.gas_volta || 'vazio', troca: true });
  try {
    const saiu = await entregar(env, u, b.sai, { cliente_id: voltou.cliente_id, pedido_olist: b.pedido_olist, entregue_em: b.data, troca_de: voltou.comodato_id });
    return { volta: voltou, sai: saiu };
  } catch (e) {
    await desfazerDevolucao(env, u, b.volta, voltou.comodato_id);
    throw e;
  }
}

async function desfazerDevolucao(env, u, codigo, comodatoId) {
  const c = await pegar(env, codigo);
  const k = await env.DB.prepare(`SELECT * FROM comodatos WHERE id = ?`).bind(comodatoId).first();
  await env.DB.batch([
    env.DB.prepare(`UPDATE comodatos SET status = 'aberto', devolvido_em = NULL, recebido_por = NULL WHERE id = ?`).bind(comodatoId),
    env.DB.prepare(`UPDATE cilindros SET local = 'cliente', cliente_id = ? WHERE id = ?`).bind(k.cliente_id, c.id),
  ]);
  await mov(env, u, { cilindro_id: c.id, tipo: 'estorno_troca', local_antes: 'loja', local_depois: 'cliente', cliente_id: k.cliente_id, comodato_id: comodatoId, obs: 'Troca não concluída; devolução desfeita.' });
}

export async function encher(env, u, codigo, b = {}) {
  const c = await pegarComTipo(env, codigo);
  if (c.local !== 'loja') throw new Erro(400, 'Só dá para encher cilindro que está na loja.');
  const teste = situacaoTeste(c.validade_teste);
  if (teste === 'vencido') throw new Erro(400, 'Teste hidrostático vencido: não encher. Separe para requalificação.');
  if (teste === 'sem_registro' && !b.confirmo_teste) throw new Erro(428, 'Validade do teste não registrada. Confira o cilindro e confirme.');
  const cap = num(c.m3);
  await env.DB.prepare(`UPDATE cilindros SET gas = 'cheio', gas_m3 = ?, condicao_op = 'cheio', situacao_com = CASE WHEN propriedade = 'play' AND localizacao = 'na_play' THEN 'disponivel' ELSE situacao_com END, ultima_mov_em = datetime('now') WHERE id = ?`).bind(cap, c.id).run();
  await mov(env, u, { cilindro_id: c.id, tipo: 'envase', local_antes: 'loja', local_depois: 'loja', gas_antes: c.gas, gas_depois: 'cheio', cliente_id: c.dono_cliente_id, pedido_olist: limpo(b.pedido_olist), obs: teste === 'sem_registro' ? 'Enchido sem validade registrada (confirmado pelo operador).' : null });
  return { ok: true, codigo: c.codigo, gas_m3: cap };
}

// Envase em lote: o operador bipa vários cilindros e confirma todos de uma vez (bloqueando vencidos).
export async function encherLote(env, u, b) {
  const codigos = [...new Set((Array.isArray(b.codigos) ? b.codigos : []).map((x) => String(x || '').trim().toUpperCase()).filter(Boolean))];
  if (!codigos.length) throw new Erro(400, 'Adicione ao menos um cilindro para encher.');
  const ok = [], erros = [];
  for (const cod of codigos.slice(0, 60)) {
    try {
      const r = await encher(env, u, cod, { confirmo_teste: !!b.confirmo_teste, pedido_olist: b.pedido_olist });
      ok.push(r);
    } catch (e) {
      erros.push({ codigo: cod, erro: e.message, status: e.status || 400 });
    }
  }
  return { ok, erros };
}

export async function casco(env, u, codigo, b) {
  const c = await pegarComTipo(env, codigo);
  if (c.propriedade === 'play') throw new Erro(400, 'Este cilindro é da Play Balão: use Entregar e Devolver.');
  if (b.acao === 'devolver') {
    if (c.local !== 'loja') throw new Erro(400, 'O casco não está na loja.');
    await env.DB.prepare(`UPDATE cilindros SET local = 'cliente', cliente_id = ? WHERE id = ?`).bind(c.dono_cliente_id, c.id).run();
    await mov(env, u, { cilindro_id: c.id, tipo: 'casco_devolvido', local_antes: 'loja', local_depois: 'cliente', gas_antes: c.gas, gas_depois: c.gas, cliente_id: c.dono_cliente_id, pedido_olist: limpo(b.pedido_olist) });
  } else if (b.acao === 'receber') {
    if (c.local !== 'cliente') throw new Erro(400, 'O casco já está na loja.');
    const gas = ['vazio', 'parcial', 'cheio'].includes(b.gas) ? b.gas : 'vazio';
    const gasM3 = gas === 'cheio' ? num(c.m3) : gas === 'vazio' ? 0 : round2(num(c.m3) * 0.5);
    await env.DB.prepare(`UPDATE cilindros SET local = 'loja', cliente_id = NULL, gas = ?, gas_m3 = ?, localizacao = 'na_play', condicao_op = ?, situacao_com = 'disponivel', contrato_ativo_id = NULL, ultima_mov_em = datetime('now') WHERE id = ?`).bind(gas, gasM3, gas, c.id).run();
    await mov(env, u, { cilindro_id: c.id, tipo: 'casco_recebido', local_antes: 'cliente', local_depois: 'loja', gas_antes: c.gas, gas_depois: gas, cliente_id: c.dono_cliente_id, pedido_olist: limpo(b.pedido_olist) });
  } else throw new Erro(400, 'Ação inválida.');
  return { ok: true };
}

export async function conferir(env, u, codigo, b) {
  const c = await pegarComTipo(env, codigo);
  if (c.local !== 'conferir') throw new Erro(400, 'Este cilindro já foi conferido.');
  const numero = String(b.numero_gravado ?? c.numero_gravado ?? '').trim() || null;
  const validade = b.validade_teste || c.validade_teste || null;
  if (b.resultado === 'loja') {
    const gas = ['cheio', 'parcial', 'vazio'].includes(b.gas) ? b.gas : 'vazio';
    const gasM3 = gas === 'cheio' ? num(c.m3) : gas === 'vazio' ? 0 : (b.gas_m3 != null && b.gas_m3 !== '' ? round2(num(b.gas_m3)) : round2(num(c.m3) * 0.5));
    await env.DB.prepare(`UPDATE cilindros SET local='loja', gas=?, gas_m3=?, numero_gravado=?, validade_teste=? WHERE id=? AND local='conferir'`).bind(gas, gasM3, numero, validade, c.id).run();
    await mov(env, u, { cilindro_id: c.id, tipo: 'conferido_loja', local_antes: 'conferir', local_depois: 'loja', gas_depois: gas });
    return { ok: true };
  }
  if (b.resultado === 'cliente') {
    if (!b.cliente_id) throw new Erro(400, 'Escolha o cliente que está com o cilindro.');
    if (!b.entregue_em) throw new Erro(400, 'Informe a data em que o cilindro saiu (pode ser aproximada).');
    await env.DB.prepare(`UPDATE cilindros SET local='loja', gas='cheio', gas_m3=?, numero_gravado=?, validade_teste=? WHERE id=? AND local='conferir'`).bind(num(c.m3), numero, validade, c.id).run();
    await mov(env, u, { cilindro_id: c.id, tipo: 'conferido_cliente', local_antes: 'conferir', local_depois: 'cliente', cliente_id: b.cliente_id, obs: 'Encontrado com cliente no inventário' });
    try {
      return await entregar(env, u, codigo, { cliente_id: b.cliente_id, pedido_olist: b.pedido_olist, entregue_em: b.entregue_em, obs: 'Registrado no inventário' }, { inventario: true });
    } catch (e) {
      await env.DB.prepare(`UPDATE cilindros SET local='conferir' WHERE id=? AND local='loja'`).bind(c.id).run();
      throw e;
    }
  }
  if (b.resultado === 'nao_encontrado') {
    await env.DB.prepare(`UPDATE cilindros SET local='baixado', obs=? WHERE id=? AND local='conferir'`).bind(`Não encontrado no inventário${b.obs ? ': ' + b.obs : ''}`, c.id).run();
    await mov(env, u, { cilindro_id: c.id, tipo: 'nao_encontrado', local_antes: 'conferir', local_depois: 'baixado', obs: b.obs || null });
    return { ok: true };
  }
  throw new Erro(400, 'Diga onde o cilindro está.');
}

export async function mudarLocal(env, u, codigo, b) {
  const c = await pegar(env, codigo);
  if (!TIPOS_LOCAL.includes(b.local)) throw new Erro(400, 'Local inválido.');
  if (c.local === 'cliente') throw new Erro(400, 'O cilindro está com cliente. Registre a devolução primeiro.');
  if (c.local === 'conferir') throw new Erro(400, 'Confira o cilindro primeiro (inventário).');
  if (b.local === 'baixado' && !b.obs) throw new Erro(400, 'Diga o motivo da baixa (perda, venda, sucata).');
  const est3d = b.local === 'baixado'
    ? ['na_play', 'baixado', 'sem_vinculo']
    : b.local === 'manutencao'
      ? ['em_manutencao', 'em_manutencao', 'sem_vinculo']
      : ['na_play', c.gas || 'vazio', c.propriedade === 'play' ? 'disponivel' : 'sem_vinculo'];
  await env.DB.prepare(`UPDATE cilindros SET local = ?, localizacao = ?, condicao_op = ?, situacao_com = ?, ultima_mov_em = datetime('now') WHERE id = ?`).bind(b.local, est3d[0], est3d[1], est3d[2], c.id).run();
  await mov(env, u, { cilindro_id: c.id, tipo: b.local === 'baixado' ? 'baixa' : b.local === 'manutencao' ? 'manutencao' : 'retorno_loja', local_antes: c.local, local_depois: b.local, gas_antes: c.gas, gas_depois: c.gas, obs: b.obs });
  return { ok: true };
}

export async function prorrogar(env, u, id, b) {
  if (!u?.gestao) throw new Erro(403, 'Só a gestão prorroga prazo. Registre o pedido para aprovação.');
  const dias = parseInt(b.dias, 10);
  if (!(dias >= 1 && dias <= 60)) throw new Erro(400, 'Prorrogue de 1 a 60 dias.');
  if (!b.motivo || String(b.motivo).trim().length < 3) throw new Erro(400, 'Escreva o motivo da prorrogação.');
  const k = await env.DB.prepare(`SELECT * FROM comodatos WHERE id = ? AND status = 'aberto'`).bind(id).first();
  if (!k) throw new Erro(404, 'Comodato aberto não encontrado.');
  // Conta a partir do prazo atual já ajustado (sábado/domingo → segunda), igual ao contrato
  const { novoLimite, incremento } = prorrogacaoComodato(k, dias);
  const ops = [
    env.DB.prepare(`UPDATE comodatos SET prorrogacao_dias = prorrogacao_dias + ? WHERE id = ?`).bind(incremento, id),
    env.DB.prepare(`INSERT INTO prorrogacoes (comodato_id, dias, motivo, usuario_id) VALUES (?,?,?,?)`).bind(id, dias, String(b.motivo).trim(), u.id),
    // C5: sincroniza o prazo do contrato vinculado ao comodato
    env.DB.prepare(`UPDATE contratos SET data_devolucao = max(data_devolucao, ?), renovacoes = renovacoes + 1, atualizado_em = datetime('now') WHERE contrato_mae = 0 AND status NOT IN ('arquivado','cancelado')
      AND (comodato_id = ? OR id IN (SELECT contrato_id FROM contrato_cilindros WHERE cilindro_id = ? AND papel = 'ativo'))`).bind(novoLimite, id, k.cilindro_id),
  ];
  await env.DB.batch(ops);
  await mov(env, u, { cilindro_id: k.cilindro_id, tipo: 'prorrogacao', cliente_id: k.cliente_id, comodato_id: id, obs: `+${dias} dias (novo prazo ${novoLimite}): ${String(b.motivo).trim()}` });
  return { ok: true, novo_limite: novoLimite };
}

export async function diariasALancar(env) {
  const r = await env.DB.prepare(`
    SELECT k.*, c.codigo, c.tipo, cl.nome cliente_nome, cl.telefone cliente_telefone FROM comodatos k
    JOIN cilindros c ON c.id = k.cilindro_id JOIN clientes cl ON cl.id = k.cliente_id
    ORDER BY k.entregue_em`).all();
  const hoje = hojeBR();
  return r.results.map((k) => ({ ...k, ...situacaoComodato(k, hoje) })).filter((k) => k.aLancar > 0)
    .sort((a, b) => (a.situacao === 'encerrado') - (b.situacao === 'encerrado') || b.aLancar - a.aLancar);
}

export async function lancarDiarias(env, u, id, b) {
  const valor = round2(num(b.valor));
  if (!(valor > 0)) throw new Erro(400, 'Informe o valor lançado.');
  const ref = limpo(b.referencia || b.obs) || 'cobranca-direta';
  const k = await env.DB.prepare(`SELECT * FROM comodatos WHERE id = ?`).bind(id).first();
  if (!k) throw new Erro(404, 'Comodato não encontrado.');
  const s = situacaoComodato(k);
  if (valor > s.aLancar + 0.001) throw new Erro(400, `O valor passa do que está em aberto (R$ ${s.aLancar.toFixed(2)}).`);
  await env.DB.batch([
    env.DB.prepare(`UPDATE comodatos SET diarias_lancadas = diarias_lancadas + ? WHERE id = ?`).bind(valor, id),
    env.DB.prepare(`INSERT INTO diarias_lancamentos (comodato_id, valor, pedido_olist, usuario_id) VALUES (?,?,?,?)`).bind(id, valor, ref, u.id),
  ]);
  await registrar(env, u.id, 'diarias_lancadas', `comodato ${id}`, `R$ ${valor} (${ref})`);
  return { ok: true };
}

// D1: Tela "Diárias a cobrar" (cliente, cilindro, dias de atraso, valor, WhatsApp pronto, cobrado/pago; abonar só gestão).
export async function listarDiariasCobrar(env, u, q = null) {
  if (!u?.gestao && !pode(u, 'cobranca_diarias') && !pode(u, 'clientes') && !pode(u, 'contratos')) {
    await registrar(env, u?.id, 'acesso_negado', 'diarias_listar', 'Sem permissão para listar diárias a cobrar');
    throw new Erro(403, 'Sem acesso à lista de diárias a cobrar.');
  }
  const filtro = q?.get('status') || 'pendentes';
  const hoje = hojeBR();
  const incluirQuitados = ['todos', 'pago', 'abonado'].includes(filtro);
  const whereSql = incluirQuitados
    ? `(${SQL_FILTRO_COMODATOS_PENDENTES}) OR COALESCE(k.diaria_valor_pago, 0) > 0 OR COALESCE(k.diaria_abonada_valor, 0) > 0 OR k.diaria_status IN ('pago','abonado','cobrado')`
    : `(${SQL_FILTRO_COMODATOS_PENDENTES})`;

  const rows = (await env.DB.prepare(`
    SELECT k.*, c.codigo cilindro_codigo, c.tipo cilindro_tipo, c.localizacao, t.nome tipo_nome, t.m3,
      cl.nome cliente_nome, cl.documento cliente_doc, cl.whatsapp cliente_whatsapp, cl.telefone cliente_telefone,
      ua.nome abonado_por_nome
    FROM comodatos k
    JOIN cilindros c ON c.id = k.cilindro_id
    JOIN cilindro_tipos t ON t.codigo = c.tipo
    JOIN clientes cl ON cl.id = k.cliente_id
    LEFT JOIN usuarios ua ON ua.id = k.diaria_abonada_por
    WHERE ${whereSql}
    ORDER BY k.id DESC
  `).all()).results;

  const todos = [];
  for (const r of rows) {
    const cc = contaCorrenteDiaria(r, hoje);
    if (cc.diasAtraso <= 0) continue;
    const limBR = cc.limite.split('-').reverse().join('/');
    const valBR = cc.saldo.toFixed(2).replace('.', ',');
    const msg = `Olá ${r.cliente_nome}! O cilindro ${r.cilindro_codigo} (${r.tipo_nome}) está com ${cc.diasAtraso} dia(s) além do prazo (vencimento ${limBR}), totalizando R$ ${valBR} em diárias (R$ ${num(r.diaria || 30)}/dia). Podemos alinhar o pagamento e a devolução?`;
    todos.push({
      comodato_id: r.id,
      cliente_id: r.cliente_id,
      cliente_nome: r.cliente_nome,
      cliente_doc: r.cliente_doc,
      whatsapp: r.cliente_whatsapp || r.cliente_telefone || '',
      cilindro_codigo: r.cilindro_codigo,
      tipo_nome: r.tipo_nome,
      m3: r.m3,
      cilindro_devolvido: r.status === 'encerrado' || !!r.devolvido_em || !!r.recolhido_em,
      entregue_em: r.entregue_em,
      limite: cc.limite,
      recolhido_em: r.recolhido_em || null,
      devolvido_em: r.devolvido_em,
      dias_atraso: cc.diasAtraso,
      diaria_unitaria: num(r.diaria || 30),
      valor_total: cc.devido,
      valor_pago: cc.valorPago,
      valor_abonado: cc.valorAbonado,
      saldo_cobrar: cc.saldo,
      status: cc.status,
      cobrada_em: r.diaria_cobrada_em,
      paga_em: r.diaria_paga_em,
      abonada_em: r.diaria_abonada_em,
      abonado_por_nome: r.abonado_por_nome,
      abono_motivo: r.diaria_abono_motivo,
      msg_whatsapp: msg,
    });
  }

  const resumo = {
    total_itens: todos.length,
    pendentes_qtd: todos.filter((x) => x.status === 'aberta' || x.status === 'cobrado').length,
    em_aberto_valor: round2(todos.filter((x) => x.status === 'aberta').reduce((s, x) => s + x.saldo_cobrar, 0)),
    cobrado_valor: round2(todos.filter((x) => x.status === 'cobrado').reduce((s, x) => s + x.saldo_cobrar, 0)),
    pago_valor: round2(todos.reduce((s, x) => s + x.valor_pago, 0)),
    abonado_valor: round2(todos.reduce((s, x) => s + x.valor_abonado, 0)),
  };

  let itens = todos;
  if (filtro === 'pendentes') itens = todos.filter((x) => x.status === 'aberta' || x.status === 'cobrado');
  else if (['aberta', 'cobrado', 'pago', 'abonado'].includes(filtro)) itens = todos.filter((x) => x.status === filtro);

  return { itens, resumo };
}

export async function atualizarDiaria(env, u, comodatoId, b = {}) {
  const acao = String(b.acao || '').trim();
  if (!['cobrado', 'pago', 'abonar'].includes(acao)) throw new Erro(400, 'Ação de diária inválida (use cobrado, pago ou abonar).');
  const k = await env.DB.prepare(`SELECT k.*, c.codigo cilindro_codigo, cl.nome cliente_nome FROM comodatos k JOIN cilindros c ON c.id = k.cilindro_id JOIN clientes cl ON cl.id = k.cliente_id WHERE k.id = ?`).bind(comodatoId).first();
  if (!k) throw new Erro(404, 'Comodato não encontrado.');
  const cc = contaCorrenteDiaria(k, hojeBR());
  const pedGestor = limpo(b.pedido_gestor);

  if (acao === 'abonar') {
    if (!u?.gestao) {
      await registrar(env, u?.id, 'acesso_negado', `diaria #${comodatoId}`, 'Tentativa de abonar diária sem permissão de gestão (quem cobra não abona)');
      throw new Erro(403, 'Só a gestão pode abonar diária de atraso. Quem cobra não pode abonar.');
    }
    const motivo = String(b.motivo || '').trim();
    if (motivo.length < 4) throw new Erro(400, 'Informe o motivo obrigatório para abonar a diária (mínimo 4 caracteres).');
    const valAbono = b.valor != null && b.valor !== ''
      ? round2(Math.min(cc.saldo, Math.max(0, num(b.valor))))
      : cc.saldo;
    if (!(valAbono > 0)) throw new Erro(400, 'Não há saldo pendente de diária para abonar hoje.');
    const novoAbonado = round2(cc.valorAbonado + valAbono);
    const novoSaldo = round2(Math.max(0, cc.devido - cc.valorPago - novoAbonado));
    const novoStatus = novoSaldo <= 0 ? 'abonado' : (k.diaria_status === 'cobrado' ? 'cobrado' : 'aberta');
    await env.DB.batch([
      // pedido_olist: na produção a coluna é obrigatória (sem ela, "Erro interno" ao abonar). Vai o pedido do Gestor ou vazio.
      env.DB.prepare(`INSERT INTO diarias_lancamentos (comodato_id, tipo, valor, motivo, pedido_gestor, pedido_olist, usuario_id) VALUES (?, 'abono', ?, ?, ?, ?, ?)`)
        .bind(comodatoId, valAbono, motivo, pedGestor, pedGestor || '', u.id),
      env.DB.prepare(`UPDATE comodatos SET diaria_status = ?, diaria_abonada_em = datetime('now'), diaria_abonada_por = ?, diaria_abono_motivo = ?, diaria_abonada_valor = ? WHERE id = ?`)
        .bind(novoStatus, u.id, motivo, novoAbonado, comodatoId),
    ]);
    await registrar(env, u.id, 'diaria_abonada', `comodato #${comodatoId}`, `${k.cliente_nome} · ${k.cilindro_codigo} · R$ ${valAbono}`, {
      antes: { diaria_status: cc.status, abonado: cc.valorAbonado, saldo: cc.saldo },
      depois: { diaria_status: novoStatus, abonado: novoAbonado, saldo: novoSaldo },
      motivo,
    });
    return { ok: true, status: novoStatus, valor_abonado: valAbono, saldo: novoSaldo };
  }

  if (!u?.gestao && !pode(u, 'cobranca_diarias') && !pode(u, 'clientes') && !pode(u, 'contratos')) {
    await registrar(env, u?.id, 'acesso_negado', `diaria #${comodatoId}`, 'Sem permissão para registrar cobrança/pagamento de diária');
    throw new Erro(403, 'Sem permissão para atualizar cobrança de diárias.');
  }

  if (acao === 'cobrado') {
    await env.DB.prepare(`UPDATE comodatos SET diaria_status = 'cobrado', diaria_cobrada_em = datetime('now') WHERE id = ?`).bind(comodatoId).run();
    await registrar(env, u.id, 'diaria_cobrada', `comodato #${comodatoId}`, `${k.cliente_nome} · ${k.cilindro_codigo} · saldo R$ ${cc.saldo}`, { motivo: limpo(b.obs) });
    return { ok: true, status: 'cobrado', saldo: cc.saldo };
  }

  // 29/12/2026: marcar "pago" zera o saldo; sem dinheiro confirmado isso vira abono disfarçado.
  // Só quem confirma pagamento (financeiro ou gestão) registra; quem cobra (coordenação, vendas, estoque) marca "cobrado".
  if (!pode(u, 'confirmar_pagamento')) {
    await registrar(env, u?.id, 'acesso_negado', `diaria #${comodatoId}`, `Tentativa de marcar diária paga sem permissão de confirmar pagamento (${u?.funcao || ''})`);
    throw new Erro(403, 'Só o financeiro ou a gestão confirma pagamento de diária. Marque como cobrado e avise o financeiro.');
  }
  const valPago = b.valor != null && b.valor !== '' ? round2(num(b.valor)) : cc.saldo;
  if (!(valPago > 0)) throw new Erro(400, 'Valor pago precisa ser maior que zero.');
  const novoPago = round2(cc.valorPago + valPago);
  const novoSaldo = round2(Math.max(0, cc.devido - novoPago - cc.valorAbonado));
  const novoStatus = novoSaldo <= 0 ? 'pago' : (k.diaria_status === 'cobrado' ? 'cobrado' : 'aberta');
  await env.DB.batch([
    // pedido_olist: na produção a coluna é obrigatória (sem ela, "Erro interno" ao marcar pago). Vai o pedido do Gestor ou vazio.
    env.DB.prepare(`INSERT INTO diarias_lancamentos (comodato_id, tipo, valor, motivo, pedido_gestor, pedido_olist, usuario_id) VALUES (?, 'pagamento', ?, ?, ?, ?, ?)`)
      .bind(comodatoId, valPago, limpo(b.obs) || limpo(b.motivo), pedGestor, pedGestor || '', u.id),
    env.DB.prepare(`UPDATE comodatos SET diaria_status = ?, diaria_paga_em = datetime('now'), diaria_valor_pago = ?, diarias_lancadas = ? WHERE id = ?`)
      .bind(novoStatus, novoPago, novoPago, comodatoId),
  ]);
  await registrar(env, u.id, 'diaria_paga', `comodato #${comodatoId}`, `${k.cliente_nome} · ${k.cilindro_codigo} · +R$ ${valPago} (total pago R$ ${novoPago})`, { motivo: limpo(b.obs) });
  return { ok: true, status: novoStatus, valor_pago: novoPago, saldo: novoSaldo };
}

export async function termoDados(env, token) {
  const k = await env.DB.prepare(`
    SELECT k.*, c.codigo, t.nome tipo_nome, cl.nome cliente_nome, cl.documento FROM comodatos k
    JOIN cilindros c ON c.id = k.cilindro_id JOIN cilindro_tipos t ON t.codigo = c.tipo
    JOIN clientes cl ON cl.id = k.cliente_id WHERE k.termo_token = ?`).bind(token).first();
  if (!k) return null;
  const p = await params(env);
  const s = situacaoComodato(k);
  const br = (d) => d ? d.split('-').reverse().join('/') : '';
  const texto = (p.termo_texto || '').replace(/\{(\w+)\}/g, (_, chave) => ({
    cliente: k.cliente_nome, documento: k.documento || 'documento não informado', codigo: k.codigo,
    tipo: k.tipo_nome, pedido: k.pedido_olist || '—', entregue_em: br(k.entregue_em),
    dias_livres: k.dias_livres, limite: br(s.limite), diaria: Number(k.diaria).toFixed(2).replace('.', ','),
  })[chave] ?? '');
  return { k, texto: k.termo_texto || texto };
}

export async function aceitarTermo(env, token, b, ip) {
  const nome = String(b.nome || '').trim();
  if (nome.length < 3 || !b.aceito) throw new Erro(400, 'Escreva seu nome completo e marque que leu e concorda.');
  const d = await termoDados(env, token);
  if (!d) throw new Erro(409, 'Este termo não existe.');
  const r = await env.DB.prepare(`UPDATE comodatos SET termo_aceite_em = datetime('now'), termo_aceite_nome = ?, termo_aceite_doc = ?, termo_aceite_ip = ?, termo_texto = ?
    WHERE termo_token = ? AND termo_aceite_em IS NULL`).bind(nome, String(b.documento || '').trim() || null, ip, d.texto, token).run();
  if (r.meta.changes !== 1) throw new Erro(409, 'Este termo já foi aceito ou não existe.');
  const k = await env.DB.prepare(`SELECT id, cilindro_id, cliente_id FROM comodatos WHERE termo_token = ?`).bind(token).first();
  await env.DB.prepare(`UPDATE contratos SET status = CASE WHEN status IN ('arquivado','cancelado') THEN status ELSE 'ativo' END, assinado_em = COALESCE(assinado_em, datetime('now')), assinado_nome = COALESCE(assinado_nome, ?), assinado_doc = COALESCE(assinado_doc, ?), assinado_ip = COALESCE(assinado_ip, ?) WHERE comodato_id = ?`)
    .bind(nome, String(b.documento || '').trim() || null, ip, k.id).run().catch(() => {});
  await mov(env, null, { cilindro_id: k.cilindro_id, tipo: 'termo_aceito', cliente_id: k.cliente_id, comodato_id: k.id, obs: `Aceito por ${nome}` });
  return { ok: true };
}

export function enriquecer(c, p, u) {
  const out = { ...c, gas_m3_real: volumeCilindro(c, c.m3), teste: situacaoTeste(c.validade_teste, hojeBR(), num(p.aviso_teste_dias)) };
  if (c.comodato_id) {
    const s = situacaoComodato(c);
    out.contrato = s.situacao;
    out.limite = s.limite;
    out.diasAtraso = s.diasAtraso;
    out.diasParaVencer = s.diasParaVencer;
    if (u.precos) out.aLancar = s.aLancar;
  } else out.contrato = c.local === 'cliente' && c.propriedade !== 'play' ? 'casco_do_cliente' : 'sem_contrato';
  if (!u.precos) { delete out.diaria; delete out.diarias_lancadas; }
  return out;
}

function comodatoPublico(k, u) {
  if (u.precos) return k;
  const { diaria, diarias_lancadas, valorDiarias, aLancar, ...resto } = k;
  return resto;
}

async function pegar(env, codigo) {
  const c = await env.DB.prepare(`SELECT * FROM cilindros WHERE codigo = ?`).bind(String(codigo || '').toUpperCase()).first();
  if (!c) throw new Erro(404, `Cilindro ${codigo} não encontrado.`);
  return c;
}

async function pegarComTipo(env, codigo) {
  const c = await env.DB.prepare(`SELECT c.*, t.m3 FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE c.codigo = ?`).bind(String(codigo || '').toUpperCase()).first();
  if (!c) throw new Erro(404, `Cilindro ${codigo} não encontrado.`);
  return c;
}

async function mov(env, u, m) {
  await env.DB.prepare(`INSERT INTO movimentos (cilindro_id, tipo, local_antes, local_depois, gas_antes, gas_depois, cliente_id, comodato_id, usuario_id, obs)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(m.cilindro_id, m.tipo, m.local_antes ?? null, m.local_depois ?? null, m.gas_antes ?? null, m.gas_depois ?? null,
    m.cliente_id ?? null, m.comodato_id ?? null, u ? u.id : null, m.obs ?? null).run();
}

function limpo(v) { const s = String(v ?? '').trim(); return s || null; }

function traduzir(e) {
  if (/UNIQUE constraint failed: comodatos\.cilindro_id|comodato_um_aberto/.test(String(e.message))) {
    return new Erro(409, 'Este cilindro já está com um cliente. Um cilindro não pode estar em dois lugares.');
  }
  return e;
}
