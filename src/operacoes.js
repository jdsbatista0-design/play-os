// Central Única de Movimentações Patrimoniais de Cilindros, Esteira Logística e Inventário Físico por QR Code.
// 100% independente de ERP/Olist · Foco exclusivo em posse, localização, disponibilidade, custódia, manutenção, extravio e inventário.
// Transações atômicas · Idempotência · Estorno auditável (nunca apaga movimentação).

import { Erro, params } from './util.js';
import { registrar, tokenAleatorio, pode } from './acesso.js';
import { hojeBR, num, round2, situacaoTeste } from './regras.js';
import {
  validarEstado3D, paraCamposLegados, derivarEstado3D, CONDICOES_OP,
  LOCALIZACOES, SITUACOES_COM, LABELS_LOCALIZACAO, LABELS_CONDICAO,
} from './regras_cilindros.js';
import * as Ctr from './contratos.js';
import { calcularAvisosRecolhimento } from './inteligencia.js';

export const TIPOS_OPERACAO = [
  'entrega', 'troca', 'retirada', 'devolucao', 'recebimento', 'preparacao',
  'envio_fornecedor', 'retorno_fornecedor', 'manutencao', 'inspecao',
  'extravio', 'ajuste_inventario', 'baixa',
];

const limpo = (v) => { const s = String(v ?? '').trim(); return s || null; };

async function buscarCilindro(env, codigoOuId) {
  if (!codigoOuId) return null;
  const s = String(codigoOuId).trim();
  const c = /^\d+$/.test(s)
    ? await env.DB.prepare(`SELECT c.*, t.nome tipo_nome, t.m3 FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE c.id = ?`).bind(Number(s)).first()
    : await env.DB.prepare(`SELECT c.*, t.nome tipo_nome, t.m3 FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE upper(c.codigo) = upper(?) OR upper(trim(COALESCE(c.numero_gravado,''))) = upper(?)`).bind(s, s).first();
  if (!c) throw new Erro(404, `Cilindro "${s}" não encontrado.`);
  return c;
}

function calcVolumeRef(condicao, m3Cap) {
  const cap = num(m3Cap);
  if (condicao === 'cheio') return round2(cap);
  if (condicao === 'parcial') return round2(cap * 0.5);
  return 0;
}

async function movSql(env, u, m) {
  return env.DB.prepare(`INSERT INTO movimentos (cilindro_id, tipo, local_antes, local_depois, gas_antes, gas_depois, cliente_id, comodato_id, usuario_id, obs)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .bind(m.cilindro_id, m.tipo, m.local_antes ?? null, m.local_depois ?? null, m.gas_antes ?? null, m.gas_depois ?? null, m.cliente_id ?? null, m.comodato_id ?? null, u?.id ?? null, limpo(m.obs));
}

// ---------- CENTRAL ÚNICA DE MOVIMENTAÇÕES PATRIMONIAIS ----------
export async function registrarOperacao(env, u, b, opc = {}) {
  let tipo = String(b.tipo || '').trim();
  if (tipo === 'envase') tipo = 'preparacao'; // compatibilidade de API
  if (!TIPOS_OPERACAO.includes(tipo)) throw new Erro(400, `Tipo de movimentação inválido: ${tipo}`);

  // Prevenção de duplicação em falha de conexão / duplo clique
  const idem = limpo(b.idempotency_key);
  if (idem) {
    const ja = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE idempotency_key = ?`).bind(idem).first();
    if (ja) return { operacao: ja, duplicada: true };
  }

  // Permissão por tipo de movimentação (RBAC)
  if (['ajuste_inventario', 'baixa', 'extravio'].includes(tipo) && !pode(u, 'inventario_aprovar') && !u.gestao) {
    throw new Erro(403, 'Extravio, ajuste de inventário e baixa patrimonial exigem perfil Gestor ou Administrador.');
  }
  if (['entrega', 'troca', 'retirada', 'devolucao'].includes(tipo)) {
    if (!pode(u, 'operacoes') && !pode(u, 'operacoes_externas') && !pode(u, 'logistica')) {
      throw new Erro(403, 'Sem permissão para registrar esta movimentação.');
    }
  } else if (!pode(u, 'operacoes') && !u.gestao) {
    throw new Erro(403, 'Sem permissão para movimentações internas de cilindros.');
  }

  const p = await params(env);
  const hoje = b.data || hojeBR();
  const obs = limpo(b.obs);
  const ev = limpo(b.evidencia);
  const tsNow = `${hoje} ${new Date().toISOString().slice(11, 19)}`;

  // 1) ENTREGA PATRIMONIAL (Cliente -> Cilindro -> Contrato de Comodato/Locação -> Posse)
  if (tipo === 'entrega') {
    const cil = await buscarCilindro(env, b.cilindro_saida || b.cilindro_id || b.codigo);
    const cliente = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(b.cliente_id).first();
    if (!cliente) throw new Erro(400, 'Selecione o cliente responsável pela custódia.');
    const est = derivarEstado3D(cil);
    if (!['na_play', 'em_transporte'].includes(est.localizacao)) {
      throw new Erro(400, `O cilindro ${cil.codigo} está em "${LABELS_LOCALIZACAO[est.localizacao]}" e não pode ser entregue.`);
    }
    if (cil.propriedade === 'play' && !['cheio', 'parcial'].includes(est.condicao_op)) {
      throw new Erro(400, `O cilindro ${cil.codigo} está "${LABELS_CONDICAO[est.condicao_op]}". Marque como pronto antes de entregar.`);
    }
    if (situacaoTeste(cil.validade_teste, hoje) === 'vencido') {
      throw new Erro(400, `Teste hidrostático vencido em ${cil.validade_teste}. Bloqueie e envie para inspeção.`);
    }
    const situacaoCom = b.situacao_com === 'em_locacao' ? 'em_locacao' : (cil.propriedade === 'play' ? 'em_comodato' : 'sem_vinculo');
    const emTransito = b.estagio === 'saida';
    const locDestino = emTransito ? 'em_transporte' : 'no_cliente';
    const val3d = validarEstado3D(locDestino, est.condicao_op, situacaoCom, { cliente_id: cliente.id });
    if (!val3d.ok) throw new Erro(400, val3d.erro);

    const dias = Number.isFinite(parseInt(b.dias_livres, 10)) ? parseInt(b.dias_livres, 10) : num(p.dias_livres || 5);
    const token = tokenAleatorio(16);
    const leg = paraCamposLegados(locDestino, est.condicao_op);

    let comodatoId = null;
    let contratoId = b.contrato_id ? Number(b.contrato_id) : null;
    const ops = [];
    if (!emTransito && cil.propriedade === 'play') {
      ops.push(
        env.DB.prepare(`INSERT INTO comodatos (cilindro_id, cliente_id, entregue_em, dias_livres, diaria, termo_token, entregue_por, obs)
          SELECT ?,?,?,?,?,?,?,? FROM cilindros WHERE id = ? AND localizacao IN ('na_play','em_transporte')`)
          .bind(cil.id, cliente.id, hoje, dias, num(p.diaria || 100), token, u.id, obs, cil.id),
      );
    }
    ops.push(
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, localizacao = ?, condicao_op = ?, situacao_com = ?, cliente_id = ?, contrato_ativo_id = COALESCE(?, contrato_ativo_id), ultima_mov_em = datetime('now')
        WHERE id = ? AND localizacao IN ('na_play','em_transporte')`)
        .bind(leg.local, leg.gas, locDestino, est.condicao_op, situacaoCom, locDestino === 'no_cliente' ? cliente.id : null, contratoId, cil.id),
    );
    const resB = await env.DB.batch(ops);
    const updRes = resB[resB.length - 1];
    if (updRes.meta.changes !== 1) throw new Erro(409, 'O cilindro mudou de estado simultaneamente. Recarregue e tente novamente.');
    if (!emTransito && cil.propriedade === 'play') comodatoId = resB[0].meta.last_row_id;

    if (!emTransito && cil.propriedade === 'play') {
      if (contratoId) {
        await env.DB.prepare(`INSERT INTO contrato_cilindros (contrato_id, cilindro_id, papel) VALUES (?, ?, 'ativo')`).bind(contratoId, cil.id).run();
      } else if (b.gerar_contrato !== false) {
        try {
          contratoId = await Ctr.criarDoComodato(env, u, {
            comodatoId, cilindro: { ...cil, tipo_nome: cil.tipo_nome }, cliente,
            entregueEm: hoje, diasLivres: dias, diaria: num(p.diaria || 100), token, origin: opc.origin || '',
          });
        } catch (e) { console.error('contrato entrega', e?.message || e); }
      }
      if (contratoId) {
        await env.DB.prepare(`UPDATE cilindros SET contrato_ativo_id = ? WHERE id = ?`).bind(contratoId, cil.id).run();
      }
    }

    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (
        idempotency_key, tipo, status, cliente_id, contrato_id, comodato_id, cilindro_saida_id,
        capacidade_solicitada, obs, evidencia, usuario_id, em
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(
      idem, 'entrega', emTransito ? 'em_rota' : 'concluido', cliente.id, contratoId, comodatoId, cil.id,
      b.capacidade_solicitada || cil.tipo, obs, ev, u.id, tsNow,
    ).run();

    await env.DB.batch([
      await movSql(env, u, { cilindro_id: cil.id, tipo: emTransito ? 'saida_entrega' : 'entrega', local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, cliente_id: cliente.id, comodato_id: comodatoId, obs }),
    ]);
    await registrar(env, u.id, 'mov_entrega', cil.codigo, `${cliente.nome} (${situacaoCom === 'em_locacao' ? 'Locação' : 'Comodato'} · ${dias}d)`, {
      antes: est, depois: { localizacao: locDestino, condicao_op: est.condicao_op, situacao_com: situacaoCom }, motivo: obs,
    });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first(), contrato_id: contratoId, comodato_id: comodatoId };
  }

  // 2) TROCA ATÔMICA DE CILINDROS (Retorna casco do cliente + entrega substituto na mesma operação)
  if (tipo === 'troca') {
    const ret = await buscarCilindro(env, b.cilindro_retorno || b.volta);
    const sai = await buscarCilindro(env, b.cilindro_saida || b.sai);
    if (ret.id === sai.id) throw new Erro(400, 'O cilindro que retorna e o cilindro que sai não podem ser o mesmo.');
    const estRet = derivarEstado3D(ret);
    const estSai = derivarEstado3D(sai);
    if (estRet.localizacao !== 'no_cliente') throw new Erro(400, `O cilindro de retorno ${ret.codigo} precisa estar no cliente.`);
    if (!['na_play', 'em_transporte'].includes(estSai.localizacao)) throw new Erro(400, `O cilindro de saída ${sai.codigo} precisa estar na Play ou em transporte.`);
    if (!['cheio', 'parcial'].includes(estSai.condicao_op)) throw new Erro(400, `O cilindro de saída ${sai.codigo} está "${LABELS_CONDICAO[estSai.condicao_op]}".`);
    if (situacaoTeste(sai.validade_teste, hoje) === 'vencido') throw new Erro(400, `Cilindro ${sai.codigo} com teste hidrostático vencido.`);

    const clienteId = b.cliente_id ? Number(b.cliente_id) : ret.cliente_id;
    if (!clienteId || (ret.cliente_id && Number(ret.cliente_id) !== Number(clienteId))) {
      throw new Erro(400, `O cilindro ${ret.codigo} está sob custódia de outro cliente.`);
    }
    const cliente = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(clienteId).first();
    if (!cliente) throw new Erro(400, 'Cliente não encontrado.');

    const condRet = ['vazio', 'parcial', 'cheio', 'aguardando_envase', 'bloqueado_inspecao'].includes(b.condicao_retorno) ? b.condicao_retorno : 'vazio';
    const volRet = calcVolumeRef(condRet, ret.m3);
    const sitRet = condRet === 'bloqueado_inspecao' ? 'sem_vinculo' : 'disponivel';
    const valRet3d = validarEstado3D('na_play', condRet, sitRet);
    if (!valRet3d.ok) throw new Erro(400, valRet3d.erro);

    const sitSai = b.situacao_com === 'em_locacao' ? 'em_locacao' : 'em_comodato';
    const valSai3d = validarEstado3D('no_cliente', estSai.condicao_op, sitSai, { cliente_id: clienteId });
    if (!valSai3d.ok) throw new Erro(400, valSai3d.erro);

    const kAberto = await env.DB.prepare(`SELECT * FROM comodatos WHERE cilindro_id = ? AND status = 'aberto'`).bind(ret.id).first();
    const contratoVinculado = b.contrato_id ? Number(b.contrato_id) : (ret.contrato_ativo_id || (kAberto ? await env.DB.prepare(`SELECT id FROM contratos WHERE comodato_id = ? AND status NOT IN ('arquivado','cancelado') ORDER BY id DESC LIMIT 1`).bind(kAberto.id).first('id') : null));

    const dias = Number.isFinite(parseInt(b.dias_livres, 10)) ? parseInt(b.dias_livres, 10) : num(p.dias_livres || 5);
    const token = tokenAleatorio(16);
    const legRet = paraCamposLegados('na_play', condRet);
    const legSai = paraCamposLegados('no_cliente', estSai.condicao_op);

    const batchOps = [];
    if (kAberto) {
      batchOps.push(env.DB.prepare(`UPDATE comodatos SET status = 'encerrado', devolvido_em = ?, recebido_por = ? WHERE id = ? AND status = 'aberto'`).bind(hoje, u.id, kAberto.id));
    }
    batchOps.push(
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, localizacao = 'na_play', condicao_op = ?, situacao_com = ?, cliente_id = NULL, contrato_ativo_id = NULL, ultima_mov_em = datetime('now')
        WHERE id = ? AND localizacao = 'no_cliente'`).bind(legRet.local, legRet.gas, volRet, condRet, sitRet, ret.id),
      env.DB.prepare(`INSERT INTO comodatos (cilindro_id, cliente_id, entregue_em, dias_livres, diaria, termo_token, troca_de, entregue_por, obs)
        SELECT ?,?,?,?,?,?,?,?,? FROM cilindros WHERE id = ? AND localizacao IN ('na_play','em_transporte')`)
        .bind(sai.id, clienteId, hoje, dias, num(p.diaria || 100), token, kAberto?.id || null, u.id, obs, sai.id),
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, localizacao = 'no_cliente', condicao_op = ?, situacao_com = ?, cliente_id = ?, contrato_ativo_id = ?, ultima_mov_em = datetime('now')
        WHERE id = ? AND localizacao IN ('na_play','em_transporte')`).bind(legSai.local, legSai.gas, estSai.condicao_op, sitSai, clienteId, contratoVinculado, sai.id),
    );
    const bRes = await env.DB.batch(batchOps);
    const idxRetUpd = kAberto ? 1 : 0;
    const idxNovoKom = kAberto ? 2 : 1;
    const idxSaiUpd = kAberto ? 3 : 2;
    if (bRes[idxRetUpd].meta.changes !== 1 || bRes[idxSaiUpd].meta.changes !== 1) {
      throw new Erro(409, 'Um dos cilindros mudou de situação durante a troca. Recarregue e tente novamente.');
    }
    const novoKomId = bRes[idxNovoKom].meta.last_row_id;

    if (contratoVinculado) {
      await env.DB.batch([
        env.DB.prepare(`UPDATE contrato_cilindros SET papel = 'substituido', devolvido_em = ?, substituido_por = ? WHERE contrato_id = ? AND cilindro_id = ? AND papel = 'ativo'`).bind(hoje, sai.id, contratoVinculado, ret.id),
        env.DB.prepare(`INSERT INTO contrato_cilindros (contrato_id, cilindro_id, papel, obs) VALUES (?, ?, 'ativo', ?)`).bind(contratoVinculado, sai.id, `Substituição patrimonial de ${ret.codigo}`),
        env.DB.prepare(`INSERT INTO contrato_eventos (contrato_id, acao, detalhe, usuario_id) VALUES (?, 'substituicao_troca', ?, ?)`).bind(contratoVinculado, `Troca física: retornou ${ret.codigo} (${LABELS_CONDICAO[condRet]}) e saiu ${sai.codigo}`, u.id),
      ]);
    }

    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (
        idempotency_key, tipo, status, cliente_id, contrato_id, comodato_id,
        cilindro_saida_id, cilindro_retorno_id, capacidade_solicitada, obs, evidencia, usuario_id, em
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(
      idem, 'troca', 'concluido', clienteId, contratoVinculado, novoKomId,
      sai.id, ret.id, sai.tipo, obs, ev, u.id, tsNow,
    ).run();

    await env.DB.batch([
      await movSql(env, u, { cilindro_id: ret.id, tipo: 'troca_volta', local_antes: ret.local, local_depois: legRet.local, gas_antes: ret.gas, gas_depois: legRet.gas, cliente_id: clienteId, comodato_id: kAberto?.id || null, obs: obs || `Retornou ${LABELS_CONDICAO[condRet]}` }),
      await movSql(env, u, { cilindro_id: sai.id, tipo: 'troca_saida', local_antes: sai.local, local_depois: legSai.local, gas_antes: sai.gas, gas_depois: legSai.gas, cliente_id: clienteId, comodato_id: novoKomId, obs }),
    ]);
    await registrar(env, u.id, 'mov_troca', `${ret.codigo}->${sai.codigo}`, cliente.nome, {
      antes: { retorno: estRet, saida: estSai },
      depois: { retorno: { localizacao: 'na_play', condicao_op: condRet }, saida: { localizacao: 'no_cliente', condicao_op: estSai.condicao_op, situacao_com: sitSai } },
      motivo: obs,
    });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  // 3) RETIRADA / DEVOLUÇÃO DO CLIENTE
  if (tipo === 'retirada' || tipo === 'devolucao') {
    const cil = await buscarCilindro(env, b.cilindro_retorno || b.cilindro_id || b.codigo);
    const est = derivarEstado3D(cil);
    if (!['no_cliente', 'em_transporte'].includes(est.localizacao)) {
      throw new Erro(400, `O cilindro ${cil.codigo} não está em cliente ou transporte (está em: ${LABELS_LOCALIZACAO[est.localizacao]}).`);
    }
    const concluirNaPlay = b.concluir_recebimento !== false;
    const condRet = ['vazio', 'parcial', 'cheio', 'aguardando_envase', 'bloqueado_inspecao'].includes(b.condicao_op) ? b.condicao_op : 'vazio';
    const volRet = calcVolumeRef(condRet, cil.m3);
    const locDest = concluirNaPlay ? 'na_play' : 'em_transporte';
    const sitDest = concluirNaPlay && condRet !== 'bloqueado_inspecao' && cil.propriedade === 'play' ? 'disponivel' : (concluirNaPlay ? 'sem_vinculo' : 'aguardando_retirada');
    const val3d = validarEstado3D(locDest, condRet, sitDest);
    if (!val3d.ok) throw new Erro(400, val3d.erro);

    const leg = paraCamposLegados(locDest, condRet);
    const kAberto = await env.DB.prepare(`SELECT * FROM comodatos WHERE cilindro_id = ? AND status = 'aberto'`).bind(cil.id).first();
    const clienteId = cil.cliente_id || kAberto?.cliente_id || null;
    const ops = [];
    if (concluirNaPlay && kAberto) {
      ops.push(env.DB.prepare(`UPDATE comodatos SET status = 'encerrado', devolvido_em = ?, recebido_por = ? WHERE id = ? AND status = 'aberto'`).bind(hoje, u.id, kAberto.id));
    }
    ops.push(
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, localizacao = ?, condicao_op = ?, situacao_com = ?, cliente_id = NULL, contrato_ativo_id = CASE WHEN ? THEN NULL ELSE contrato_ativo_id END, ultima_mov_em = datetime('now') WHERE id = ?`)
        .bind(leg.local, leg.gas, volRet, locDest, condRet, sitDest, concluirNaPlay ? 1 : 0, cil.id),
    );
    await env.DB.batch(ops);

    if (concluirNaPlay && cil.contrato_ativo_id) {
      await env.DB.prepare(`UPDATE contrato_cilindros SET papel = 'devolvido', devolvido_em = ? WHERE contrato_id = ? AND cilindro_id = ? AND papel = 'ativo'`).bind(hoje, cil.contrato_ativo_id, cil.id).run();
      const restam = await env.DB.prepare(`SELECT count(*) n FROM contrato_cilindros WHERE contrato_id = ? AND papel = 'ativo'`).bind(cil.contrato_ativo_id).first('n');
      if (restam === 0 && kAberto) {
        await Ctr.arquivarPorComodato(env, u, kAberto.id, hoje, obs || 'Devolução concluída').catch(() => {});
      }
    }

    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cliente_id, contrato_id, comodato_id, cilindro_retorno_id, obs, evidencia, usuario_id, em)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
    `).bind(idem, tipo, concluirNaPlay ? 'concluido' : 'em_rota', clienteId, cil.contrato_ativo_id || null, kAberto?.id || null, cil.id, obs, ev, u.id, tsNow).run();

    await env.DB.batch([await movSql(env, u, { cilindro_id: cil.id, tipo, local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, cliente_id: clienteId, comodato_id: kAberto?.id || null, obs: obs || LABELS_CONDICAO[condRet] })]);
    await registrar(env, u.id, `mov_${tipo}`, cil.codigo, LABELS_CONDICAO[condRet], { antes: est, depois: { localizacao: locDest, condicao_op: condRet, situacao_com: sitDest }, motivo: obs });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  // 4) RECEBIMENTO NA PLAY / RETORNO DO FORNECEDOR / PREPARAÇÃO (MARCAR PRONTO PARA SAÍDA)
  if (tipo === 'recebimento' || tipo === 'retorno_fornecedor' || tipo === 'preparacao') {
    const cil = await buscarCilindro(env, b.cilindro_destino || b.cilindro_id || b.codigo || b.cilindro_retorno);
    const est = derivarEstado3D(cil);
    if (tipo === 'preparacao') {
      if (est.localizacao !== 'na_play') throw new Erro(400, `O cilindro ${cil.codigo} precisa estar na Play.`);
      if (situacaoTeste(cil.validade_teste, hoje) === 'vencido') throw new Erro(400, 'Teste hidrostático vencido: bloqueado até inspeção.');
    }
    const condPadrao = (tipo === 'retorno_fornecedor' || tipo === 'preparacao') ? 'cheio' : 'vazio';
    const cond = CONDICOES_OP.includes(b.condicao_op) ? b.condicao_op : condPadrao;
    const vol = calcVolumeRef(cond, cil.m3);
    const sit = ['cheio', 'parcial', 'vazio', 'aguardando_envase'].includes(cond) && cil.propriedade === 'play' ? 'disponivel' : 'sem_vinculo';
    const val3d = validarEstado3D('na_play', cond, sit);
    if (!val3d.ok) throw new Erro(400, val3d.erro);
    const leg = paraCamposLegados('na_play', cond);

    const kAberto = await env.DB.prepare(`SELECT id FROM comodatos WHERE cilindro_id = ? AND status = 'aberto'`).bind(cil.id).first();
    const ops = [];
    if (kAberto) ops.push(env.DB.prepare(`UPDATE comodatos SET status = 'encerrado', devolvido_em = ?, recebido_por = ? WHERE id = ?`).bind(hoje, u.id, kAberto.id));
    ops.push(env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, localizacao = 'na_play', condicao_op = ?, situacao_com = ?, cliente_id = NULL, contrato_ativo_id = NULL, ultima_mov_em = datetime('now') WHERE id = ?`).bind(leg.local, leg.gas, vol, cond, sit, cil.id));
    await env.DB.batch(ops);

    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cilindro_destino_id, obs, usuario_id, em)
      VALUES (?,?,?,?,?,?,?)
    `).bind(idem, tipo, 'concluido', cil.id, obs || LABELS_CONDICAO[cond], u.id, tsNow).run();

    await env.DB.batch([await movSql(env, u, { cilindro_id: cil.id, tipo, local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, obs: obs || LABELS_CONDICAO[cond] })]);
    await registrar(env, u.id, `mov_${tipo}`, cil.codigo, LABELS_CONDICAO[cond], { antes: est, depois: { localizacao: 'na_play', condicao_op: cond, situacao_com: sit }, motivo: obs });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  // 5) ENVIO AO FORNECEDOR
  if (tipo === 'envio_fornecedor') {
    const cil = await buscarCilindro(env, b.cilindro_id || b.codigo);
    const est = derivarEstado3D(cil);
    if (est.localizacao !== 'na_play') throw new Erro(400, 'Somente cilindros na Play podem ser enviados ao fornecedor.');
    const condNova = b.condicao_op === 'bloqueado_inspecao' ? 'bloqueado_inspecao' : 'aguardando_envase';
    const leg = paraCamposLegados('no_fornecedor', condNova);
    await env.DB.batch([
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, localizacao = 'no_fornecedor', condicao_op = ?, situacao_com = 'sem_vinculo', ultima_mov_em = datetime('now') WHERE id = ?`).bind(leg.local, leg.gas, condNova, cil.id),
      await movSql(env, u, { cilindro_id: cil.id, tipo: 'envio_fornecedor', local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, obs }),
    ]);
    const rOp = await env.DB.prepare(`INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cilindro_saida_id, obs, usuario_id, em) VALUES (?,?,?,?,?,?,?)`).bind(idem, 'envio_fornecedor', 'concluido', cil.id, obs, u.id, tsNow).run();
    await registrar(env, u.id, 'mov_envio_fornecedor', cil.codigo, obs || 'Enviado ao fornecedor', { antes: est, depois: { localizacao: 'no_fornecedor', condicao_op: condNova } });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  // 6) MANUTENÇÃO / INSPEÇÃO (Teste Hidrostático, Válvula, Pintura, Visual)
  if (tipo === 'manutencao' || tipo === 'inspecao') {
    const cil = await buscarCilindro(env, b.cilindro_id || b.codigo);
    const est = derivarEstado3D(cil);
    if (est.localizacao === 'no_cliente') throw new Erro(400, 'Cilindro está no cliente. Registre a retirada antes de manutenção/inspeção.');
    const resultado = b.resultado || (tipo === 'manutencao' ? 'em_andamento' : 'aprovado');
    let locNova = est.localizacao;
    let condNova = est.condicao_op;
    let sitNova = est.situacao_com;
    if (tipo === 'manutencao' && resultado === 'em_andamento') {
      locNova = 'em_manutencao'; condNova = 'em_manutencao'; sitNova = 'sem_vinculo';
    } else if (resultado === 'reprovado') {
      locNova = 'na_play'; condNova = 'inapto'; sitNova = 'sem_vinculo';
    } else if (resultado === 'aprovado') {
      locNova = 'na_play';
      condNova = ['cheio', 'parcial', 'vazio'].includes(b.condicao_op) ? b.condicao_op : 'vazio';
      sitNova = cil.propriedade === 'play' ? 'disponivel' : 'sem_vinculo';
    }
    const leg = paraCamposLegados(locNova, condNova);
    const novaVal = limpo(b.validade_nova);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO cilindro_inspecoes (cilindro_id, tipo, data_realizacao, validade_nova, fornecedor, custo, resultado, obs, usuario_id) VALUES (?,?,?,?,?,?,?,?,?)`)
        .bind(cil.id, b.subtipo || (tipo === 'inspecao' ? 'hidrostatico' : 'manutencao'), hoje, novaVal, limpo(b.fornecedor), 0, resultado, obs, u.id),
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, localizacao = ?, condicao_op = ?, situacao_com = ?, ultima_inspecao = ?, validade_teste = COALESCE(?, validade_teste), condicao_fisica = COALESCE(?, condicao_fisica), ultima_mov_em = datetime('now') WHERE id = ?`)
        .bind(leg.local, leg.gas, locNova, condNova, sitNova, hoje, novaVal, limpo(b.condicao_fisica), cil.id),
      await movSql(env, u, { cilindro_id: cil.id, tipo, local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, obs: obs || `${tipo}: ${resultado}${novaVal ? ` (val. ${novaVal})` : ''}` }),
    ]);
    const rOp = await env.DB.prepare(`INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cilindro_destino_id, obs, usuario_id, em) VALUES (?,?,?,?,?,?,?)`).bind(idem, tipo, 'concluido', cil.id, obs || resultado, u.id, tsNow).run();
    await registrar(env, u.id, `mov_${tipo}`, cil.codigo, resultado, { antes: est, depois: { localizacao: locNova, condicao_op: condNova, validade_teste: novaVal || cil.validade_teste }, motivo: obs });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  // 7) EXTRAVIO (Registro formal de cilindro extraviado com rastreabilidade do último responsável)
  if (tipo === 'extravio') {
    const cil = await buscarCilindro(env, b.cilindro_id || b.codigo);
    const est = derivarEstado3D(cil);
    if (!obs || obs.length < 4) throw new Erro(400, 'Descreva o ocorrido (mínimo 4 caracteres) para registrar o extravio.');
    const leg = paraCamposLegados('desconhecida', 'extraviado');
    const cliResp = cil.cliente_id || (b.cliente_id ? Number(b.cliente_id) : null);

    await env.DB.batch([
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, localizacao = 'desconhecida', condicao_op = 'extraviado', situacao_com = 'sem_vinculo', cliente_id = NULL, contrato_ativo_id = NULL, ultima_mov_em = datetime('now') WHERE id = ?`)
        .bind(leg.local, leg.gas, cil.id),
      await movSql(env, u, { cilindro_id: cil.id, tipo: 'extravio', local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, cliente_id: cliResp, obs }),
    ]);
    const rOp = await env.DB.prepare(`INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cliente_id, contrato_id, cilindro_destino_id, obs, usuario_id, em) VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(idem, 'extravio', 'concluido', cliResp, cil.contrato_ativo_id || null, cil.id, obs, u.id, tsNow).run();
    await registrar(env, u.id, 'mov_extravio', cil.codigo, obs, {
      antes: { ...est, cliente_id: cil.cliente_id }, depois: { localizacao: 'desconhecida', condicao_op: 'extraviado', situacao_com: 'sem_vinculo' }, motivo: obs,
    });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  // 8) AJUSTE DE INVENTÁRIO / BAIXA PATRIMONIAL
  if (tipo === 'ajuste_inventario' || tipo === 'baixa') {
    const cil = await buscarCilindro(env, b.cilindro_id || b.codigo);
    const est = derivarEstado3D(cil);
    if (!obs || obs.length < 4) throw new Erro(400, 'Informe o motivo detalhado (mínimo 4 caracteres) para auditoria.');
    const locNova = tipo === 'baixa' ? 'na_play' : (LOCALIZACOES.includes(b.localizacao) ? b.localizacao : est.localizacao);
    const condNova = tipo === 'baixa' ? 'baixado' : (CONDICOES_OP.includes(b.condicao_op) ? b.condicao_op : est.condicao_op);
    const sitNova = tipo === 'baixa' ? 'sem_vinculo' : (SITUACOES_COM.includes(b.situacao_com) ? b.situacao_com : est.situacao_com);
    const cliNovo = locNova === 'no_cliente' ? (b.cliente_id ? Number(b.cliente_id) : cil.cliente_id) : null;
    const val3d = validarEstado3D(locNova, condNova, sitNova, { cliente_id: cliNovo });
    if (!val3d.ok) throw new Erro(400, val3d.erro);
    const volNovo = calcVolumeRef(condNova, cil.m3);
    const leg = paraCamposLegados(locNova, condNova);

    await env.DB.batch([
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, localizacao = ?, condicao_op = ?, situacao_com = ?, cliente_id = ?, contrato_ativo_id = CASE WHEN ? = 'no_cliente' THEN contrato_ativo_id ELSE NULL END, ultima_mov_em = datetime('now') WHERE id = ?`)
        .bind(leg.local, leg.gas, volNovo, locNova, condNova, sitNova, cliNovo, locNova, cil.id),
      await movSql(env, u, { cilindro_id: cil.id, tipo, local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, cliente_id: cliNovo, obs }),
    ]);
    const rOp = await env.DB.prepare(`INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cliente_id, cilindro_destino_id, obs, usuario_id, em) VALUES (?,?,?,?,?,?,?,?)`)
      .bind(idem, tipo, 'concluido', cliNovo, cil.id, obs, u.id, tsNow).run();
    await registrar(env, u.id, `mov_${tipo}`, cil.codigo, obs, {
      antes: est, depois: { localizacao: locNova, condicao_op: condNova, situacao_com: sitNova }, motivo: obs,
    });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  throw new Erro(400, 'Tipo de movimentação não suportado.');
}

// ESTORNO AUDITÁVEL (movimentações concluídas nunca são apagadas; corrigem-se via estorno)
export async function estornarOperacao(env, u, opId, b = {}) {
  if (!pode(u, 'estorno') && !u.gestao) throw new Erro(403, 'Somente Gestor ou Administrador pode estornar movimentações.');
  const motivo = String(b.motivo || '').trim();
  if (motivo.length < 4) throw new Erro(400, 'Informe o motivo do estorno (mínimo 4 caracteres).');
  const op = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(opId).first();
  if (!op) throw new Erro(404, 'Movimentação não encontrada.');
  if (op.tipo === 'estorno' || op.status === 'cancelado') throw new Erro(409, 'Esta movimentação já foi estornada ou cancelada.');
  const jaEst = await env.DB.prepare(`SELECT id FROM cilindro_operacoes WHERE estorno_de = ?`).bind(op.id).first();
  if (jaEst) throw new Erro(409, 'Esta movimentação já possui um estorno registrado.');

  const batchOps = [
    env.DB.prepare(`UPDATE cilindro_operacoes SET status = 'cancelado' WHERE id = ?`).bind(op.id),
    env.DB.prepare(`INSERT INTO cilindro_operacoes (tipo, status, cliente_id, contrato_id, cilindro_saida_id, cilindro_retorno_id, estorno_de, obs, usuario_id) VALUES ('estorno','concluido',?,?,?,?,?,?,?)`)
      .bind(op.cliente_id, op.contrato_id, op.cilindro_saida_id, op.cilindro_retorno_id, op.id, `Estorno #${op.id}: ${motivo}`, u.id),
  ];

  if (op.tipo === 'entrega' && op.cilindro_saida_id) {
    batchOps.push(
      env.DB.prepare(`UPDATE comodatos SET status = 'encerrado', devolvido_em = ? WHERE id = ? AND status = 'aberto'`).bind(hojeBR(), op.comodato_id || 0),
      env.DB.prepare(`UPDATE cilindros SET local = 'loja', localizacao = 'na_play', situacao_com = 'disponivel', cliente_id = NULL, contrato_ativo_id = NULL, ultima_mov_em = datetime('now') WHERE id = ?`).bind(op.cilindro_saida_id),
      await movSql(env, u, { cilindro_id: op.cilindro_saida_id, tipo: 'estorno', local_antes: 'cliente', local_depois: 'loja', cliente_id: op.cliente_id, obs: `Estorno mov #${op.id}: ${motivo}` }),
    );
  } else if (op.tipo === 'extravio' && op.cilindro_destino_id) {
    batchOps.push(
      env.DB.prepare(`UPDATE cilindros SET local = 'loja', localizacao = 'na_play', condicao_op = 'vazio', situacao_com = 'disponivel', ultima_mov_em = datetime('now') WHERE id = ?`).bind(op.cilindro_destino_id),
      await movSql(env, u, { cilindro_id: op.cilindro_destino_id, tipo: 'estorno', local_antes: 'baixado', local_depois: 'loja', obs: `Extravio revertido #${op.id}: ${motivo}` }),
    );
  }
  await env.DB.batch(batchOps);
  await registrar(env, u.id, 'mov_estornada', `mov #${op.id}`, motivo, { antes: { tipo: op.tipo }, depois: { status: 'cancelado' }, motivo });
  return { ok: true };
}

export async function listarOperacoes(env, u, q) {
  const where = ['1=1'], bind = [];
  if (q.get('tipo')) { where.push('op.tipo = ?'); bind.push(q.get('tipo')); }
  if (q.get('cliente_id')) { where.push('op.cliente_id = ?'); bind.push(Number(q.get('cliente_id'))); }
  if (q.get('de')) { where.push('substr(op.em,1,10) >= ?'); bind.push(q.get('de')); }
  if (q.get('ate')) { where.push('substr(op.em,1,10) <= ?'); bind.push(q.get('ate')); }
  if (q.get('q')) {
    const t = `%${q.get('q')}%`;
    where.push('(cl.nome LIKE ? OR cs.codigo LIKE ? OR cr.codigo LIKE ? OR cd.codigo LIKE ? OR op.obs LIKE ?)');
    bind.push(t, t, t, t, t);
  }
  const lim = Math.min(200, Math.max(20, parseInt(q.get('limit') || '80', 10)));
  const r = await env.DB.prepare(`
    SELECT op.id, op.tipo, op.status, op.cliente_id, op.contrato_id, op.comodato_id,
      op.cilindro_saida_id, op.cilindro_retorno_id, op.cilindro_origem_id, op.cilindro_destino_id,
      op.capacidade_solicitada, op.estorno_de, op.obs, op.evidencia, op.usuario_id, op.em,
      cl.nome cliente_nome, us.nome usuario_nome,
      cs.codigo cil_saida_codigo, cs.tipo cil_saida_tipo,
      cr.codigo cil_retorno_codigo, cr.tipo cil_retorno_tipo,
      co.codigo cil_origem_codigo, cd.codigo cil_destino_codigo
    FROM cilindro_operacoes op
    LEFT JOIN clientes cl ON cl.id = op.cliente_id
    LEFT JOIN usuarios us ON us.id = op.usuario_id
    LEFT JOIN cilindros cs ON cs.id = op.cilindro_saida_id
    LEFT JOIN cilindros cr ON cr.id = op.cilindro_retorno_id
    LEFT JOIN cilindros co ON co.id = op.cilindro_origem_id
    LEFT JOIN cilindros cd ON cd.id = op.cilindro_destino_id
    WHERE ${where.join(' AND ')}
    ORDER BY op.id DESC LIMIT ?
  `).bind(...bind, lim).all();
  return r.results;
}

// ---------- ESTEIRA LOGÍSTICA PATRIMONIAL (Entregas, Trocas e Retiradas + Modo Motorista) ----------
export async function listarLogistica(env, u, q) {
  const where = ['1=1'], bind = [];
  if (q.get('status')) { where.push('r.status = ?'); bind.push(q.get('status')); }
  if (q.get('tipo')) { where.push('r.tipo = ?'); bind.push(q.get('tipo')); }
  if (q.get('data')) { where.push('r.data_programada = ?'); bind.push(q.get('data')); }
  if (q.get('motorista_id')) { where.push('r.motorista_id = ?'); bind.push(Number(q.get('motorista_id'))); }
  if (['motorista', 'entrega'].includes(u.funcao) && q.get('minhas') !== '0') {
    where.push('(r.motorista_id = ? OR r.motorista_id IS NULL)'); bind.push(u.id);
  }
  const rows = (await env.DB.prepare(`
    SELECT r.id, r.tipo, r.status, r.prioridade, r.data_programada, r.regiao, r.municipio, r.bairro, r.endereco,
      r.cliente_id, r.motorista_id, r.capacidade_solicitada, r.cilindro_entrega_id, r.cilindro_recolha_id,
      r.contrato_id, r.operacao_id, r.obs, r.ocorrencia, r.evidencia, r.criado_em, r.concluido_em,
      cl.nome cliente_nome, cl.telefone cliente_telefone, cl.whatsapp cliente_whatsapp,
      cl.endereco cliente_endereco, cl.bairro cliente_bairro, cl.cidade cliente_cidade,
      mot.nome motorista_nome,
      ce.codigo cil_entrega_codigo, ce.tipo cil_entrega_tipo,
      cr.codigo cil_recolha_codigo, cr.tipo cil_recolha_tipo
    FROM rotas_paradas r
    JOIN clientes cl ON cl.id = r.cliente_id
    LEFT JOIN usuarios mot ON mot.id = r.motorista_id
    LEFT JOIN cilindros ce ON ce.id = r.cilindro_entrega_id
    LEFT JOIN cilindros cr ON cr.id = r.cilindro_recolha_id
    WHERE ${where.join(' AND ')}
    ORDER BY CASE r.status WHEN 'em_rota' THEN 0 WHEN 'programado' THEN 1 WHEN 'pendente' THEN 2 WHEN 'reagendado' THEN 3 ELSE 4 END,
      CASE r.prioridade WHEN 'urgente' THEN 0 WHEN 'alta' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
      COALESCE(r.data_programada, '9999'), r.id DESC
    LIMIT 200
  `).bind(...bind).all()).results;
  const [motoristas, avisosRecolhimento] = await Promise.all([
    env.DB.prepare(`SELECT id, nome, funcao FROM usuarios WHERE ativo = 1 ORDER BY nome`).all(),
    calcularAvisosRecolhimento(env),
  ]);
  return { paradas: rows, motoristas: motoristas.results, avisos_recolhimento: avisosRecolhimento };
}

export async function criarParada(env, u, b) {
  if (!pode(u, 'logistica') && !pode(u, 'logistica_solicitar') && !u.gestao) throw new Erro(403, 'Sem acesso para agendar movimentação.');
  const tipo = ['entrega', 'troca', 'retirada', 'devolucao'].includes(b.tipo) ? b.tipo : 'entrega';
  const cl = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(b.cliente_id).first();
  if (!cl) throw new Erro(400, 'Selecione o cliente.');
  const cilEnt = b.cilindro_entrega ? await buscarCilindro(env, b.cilindro_entrega) : null;
  const cilRec = b.cilindro_recolha ? await buscarCilindro(env, b.cilindro_recolha) : null;
  const status = (b.motorista_id || cilEnt) ? 'programado' : 'pendente';

  const r = await env.DB.prepare(`
    INSERT INTO rotas_paradas (
      tipo, status, prioridade, data_programada, regiao, municipio, bairro, endereco,
      cliente_id, motorista_id, capacidade_solicitada, cilindro_entrega_id, cilindro_recolha_id,
      contrato_id, receita_prevista, obs, criado_por
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)
  `).bind(
    tipo, status, ['baixa', 'normal', 'alta', 'urgente'].includes(b.prioridade) ? b.prioridade : 'normal',
    limpo(b.data_programada) || hojeBR(), limpo(b.regiao) || cl.regiao || null,
    limpo(b.municipio) || cl.cidade || 'Curitiba', limpo(b.bairro) || cl.bairro || null,
    limpo(b.endereco) || cl.endereco || null, cl.id, b.motorista_id ? Number(b.motorista_id) : null,
    limpo(b.capacidade_solicitada) || cilEnt?.tipo || null, cilEnt?.id || null, cilRec?.id || null,
    b.contrato_id ? Number(b.contrato_id) : null, limpo(b.obs), u.id,
  ).run();

  if (cilEnt && derivarEstado3D(cilEnt).localizacao === 'na_play' && derivarEstado3D(cilEnt).situacao_com === 'disponivel') {
    await env.DB.prepare(`UPDATE cilindros SET situacao_com = 'reservado' WHERE id = ?`).bind(cilEnt.id).run();
  }
  await registrar(env, u.id, 'parada_criada', `esteira #${r.meta.last_row_id}`, `${tipo} · ${cl.nome}`);
  return { id: r.meta.last_row_id };
}

export async function atualizarParada(env, u, id, b) {
  const p = await env.DB.prepare(`SELECT * FROM rotas_paradas WHERE id = ?`).bind(id).first();
  if (!p) throw new Erro(404, 'Item da esteira não encontrado.');
  const st = ['pendente', 'programado', 'em_rota', 'frustrado', 'reagendado', 'cancelado'].includes(b.status) ? b.status : p.status;
  const cilEnt = b.cilindro_entrega !== undefined ? (b.cilindro_entrega ? (await buscarCilindro(env, b.cilindro_entrega)).id : null) : p.cilindro_entrega_id;
  const cilRec = b.cilindro_recolha !== undefined ? (b.cilindro_recolha ? (await buscarCilindro(env, b.cilindro_recolha)).id : null) : p.cilindro_recolha_id;

  const ops = [
    env.DB.prepare(`UPDATE rotas_paradas SET status = ?, motorista_id = ?, data_programada = ?, prioridade = ?, cilindro_entrega_id = ?, cilindro_recolha_id = ?, ocorrencia = COALESCE(?, ocorrencia), obs = COALESCE(?, obs) WHERE id = ?`)
      .bind(st, b.motorista_id !== undefined ? (b.motorista_id ? Number(b.motorista_id) : null) : p.motorista_id,
        limpo(b.data_programada) || p.data_programada, b.prioridade || p.prioridade, cilEnt, cilRec, limpo(b.ocorrencia), limpo(b.obs), id),
  ];
  if (st === 'em_rota' && cilEnt) {
    ops.push(env.DB.prepare(`UPDATE cilindros SET localizacao = 'em_transporte', ultima_mov_em = datetime('now') WHERE id = ? AND localizacao = 'na_play'`).bind(cilEnt));
  }
  if (st === 'cancelado' && p.cilindro_entrega_id) {
    ops.push(env.DB.prepare(`UPDATE cilindros SET localizacao = 'na_play', situacao_com = 'disponivel' WHERE id = ? AND localizacao IN ('na_play','em_transporte') AND situacao_com IN ('reservado','disponivel')`).bind(p.cilindro_entrega_id));
  }
  await env.DB.batch(ops);
  await registrar(env, u.id, 'parada_atualizada', `esteira #${id}`, `${p.status} → ${st}`, { motivo: b.ocorrencia || b.obs });
  return { ok: true, status: st };
}

export async function concluirParada(env, u, id, b, opc = {}) {
  const p = await env.DB.prepare(`SELECT * FROM rotas_paradas WHERE id = ?`).bind(id).first();
  if (!p) throw new Erro(404, 'Item da esteira não encontrado.');
  if (p.status === 'concluido') return { ok: true, ja_concluida: true };

  const cilSai = b.cilindro_entrega || p.cilindro_entrega_id;
  const cilRet = b.cilindro_recolha || p.cilindro_recolha_id;
  const opRes = await registrarOperacao(env, u, {
    idempotency_key: `parada-${id}`,
    tipo: p.tipo === 'devolucao' ? 'retirada' : p.tipo,
    cliente_id: p.cliente_id,
    cilindro_saida: cilSai,
    cilindro_retorno: cilRet,
    condicao_retorno: b.condicao_retorno || 'vazio',
    condicao_op: b.condicao_op || b.condicao_retorno || 'vazio',
    contrato_id: p.contrato_id || undefined,
    obs: b.obs || p.obs || `Concluído na esteira #${id}`,
    evidencia: b.evidencia || `Confirmado por ${u.nome}`,
  }, opc);

  await env.DB.prepare(`UPDATE rotas_paradas SET status = 'concluido', operacao_id = ?, evidencia = ?, ocorrencia = COALESCE(?, ocorrencia), concluido_em = datetime('now'), concluido_por = ? WHERE id = ?`)
    .bind(opRes?.operacao?.id || null, limpo(b.evidencia) || `Confirmado por ${u.nome}`, limpo(b.obs), u.id, id).run();
  return { ok: true, operacao_id: opRes?.operacao?.id || null, contrato_id: opRes?.contrato_id || null };
}

// ---------- INVENTÁRIO E CONCILIAÇÃO FÍSICA POR QR CODE ----------
export async function listarInventarios(env) {
  return (await env.DB.prepare(`
    SELECT s.*, uc.nome criado_nome, uf.nome fechado_nome
    FROM inventario_sessoes s
    LEFT JOIN usuarios uc ON uc.id = s.criado_por
    LEFT JOIN usuarios uf ON uf.id = s.fechado_por
    ORDER BY s.id DESC LIMIT 40
  `).all()).results;
}

export async function iniciarInventario(env, u, b) {
  if (!pode(u, 'inventario') && !u.gestao) throw new Erro(403, 'Sem acesso para iniciar inventário.');
  const loc = LOCALIZACOES.includes(b.localizacao) ? b.localizacao : 'na_play';
  const esperados = (await env.DB.prepare(`SELECT id, codigo, localizacao, condicao_op FROM cilindros WHERE localizacao = ? AND condicao_op != 'baixado'`).bind(loc).all()).results;
  const r = await env.DB.prepare(`INSERT INTO inventario_sessoes (localizacao, esperados_qtd, obs, criado_por) VALUES (?,?,?,?)`)
    .bind(loc, esperados.length, limpo(b.obs), u.id).run();
  const sessId = r.meta.last_row_id;
  if (esperados.length) {
    const ops = esperados.map((c) => env.DB.prepare(`INSERT INTO inventario_itens (sessao_id, cilindro_id, codigo, esperado, encontrado, localizacao_registrada, divergencia) VALUES (?,?,?,1,0,?, 'falta')`)
      .bind(sessId, c.id, c.codigo, c.localizacao));
    for (let i = 0; i < ops.length; i += 60) await env.DB.batch(ops.slice(i, i + 60));
  }
  await registrar(env, u.id, 'inventario_iniciado', `sessao #${sessId}`, `${LABELS_LOCALIZACAO[loc]} (${esperados.length} esperados)`);
  return detalheInventario(env, sessId);
}

export async function escanearInventario(env, u, sessId, b) {
  const s = await env.DB.prepare(`SELECT * FROM inventario_sessoes WHERE id = ? AND status = 'aberta'`).bind(sessId).first();
  if (!s) throw new Erro(404, 'Sessão de inventário aberta não encontrada.');
  const cil = await buscarCilindro(env, b.codigo || b.cilindro_id);
  const est = derivarEstado3D(cil);
  const condEncontrada = CONDICOES_OP.includes(b.condicao_op) ? b.condicao_op : est.condicao_op;
  const ja = await env.DB.prepare(`SELECT * FROM inventario_itens WHERE sessao_id = ? AND cilindro_id = ?`).bind(sessId, cil.id).first();

  if (ja) {
    const div = ja.esperado ? (condEncontrada !== est.condicao_op ? 'condicao_diferente' : null) : 'sobra';
    await env.DB.prepare(`UPDATE inventario_itens SET encontrado = 1, condicao_encontrada = ?, divergencia = ?, escaneado_em = datetime('now') WHERE id = ?`)
      .bind(condEncontrada, div, ja.id).run();
  } else {
    await env.DB.prepare(`INSERT INTO inventario_itens (sessao_id, cilindro_id, codigo, esperado, encontrado, localizacao_registrada, condicao_encontrada, divergencia, escaneado_em) VALUES (?,?,?,0,1,?,?,'sobra',datetime('now'))`)
      .bind(sessId, cil.id, cil.codigo, est.localizacao, condEncontrada).run();
  }
  await recalcularSessaoInv(env, sessId);
  return detalheInventario(env, sessId);
}

export async function aprovarDivergenciaInventario(env, u, itemId, b) {
  if (!pode(u, 'inventario_aprovar') && !u.gestao) throw new Erro(403, 'Somente Gestor ou Administrador aprova ajustes de inventário.');
  const just = String(b.justificativa || '').trim();
  if (just.length < 4) throw new Erro(400, 'Informe a justificativa obrigatória para aprovar a conciliação.');
  const it = await env.DB.prepare(`SELECT i.*, s.localizacao sess_loc FROM inventario_itens i JOIN inventario_sessoes s ON s.id = i.sessao_id WHERE i.id = ?`).bind(itemId).first();
  if (!it) throw new Erro(404, 'Item de inventário não encontrado.');

  if (it.divergencia === 'sobra') {
    await registrarOperacao(env, u, {
      tipo: 'ajuste_inventario',
      cilindro_id: it.cilindro_id,
      localizacao: it.sess_loc,
      condicao_op: it.condicao_encontrada || 'vazio',
      situacao_com: it.sess_loc === 'na_play' ? 'disponivel' : 'sem_vinculo',
      obs: `Inventário #${it.sessao_id} (encontrado em ${LABELS_LOCALIZACAO[it.sess_loc]}): ${just}`,
    });
  } else if (it.divergencia === 'falta') {
    const marcarExtravio = b.destino !== 'desconhecida';
    if (marcarExtravio) {
      await registrarOperacao(env, u, {
        tipo: 'extravio',
        cilindro_id: it.cilindro_id,
        obs: `Inventário #${it.sessao_id} (não encontrado em ${LABELS_LOCALIZACAO[it.sess_loc]}): ${just}`,
      });
    } else {
      await registrarOperacao(env, u, {
        tipo: 'ajuste_inventario',
        cilindro_id: it.cilindro_id,
        localizacao: 'desconhecida',
        condicao_op: 'vazio',
        situacao_com: 'sem_vinculo',
        obs: `Inventário #${it.sessao_id} (localização em apuração): ${just}`,
      });
    }
  } else if (it.divergencia === 'condicao_diferente') {
    await registrarOperacao(env, u, {
      tipo: 'ajuste_inventario',
      cilindro_id: it.cilindro_id,
      localizacao: it.sess_loc,
      condicao_op: it.condicao_encontrada,
      situacao_com: it.sess_loc === 'na_play' ? 'disponivel' : 'sem_vinculo',
      obs: `Inventário #${it.sessao_id} (condição conciliada): ${just}`,
    });
  }
  await env.DB.prepare(`UPDATE inventario_itens SET aprovado_em = datetime('now'), aprovado_por = ?, justificativa = ? WHERE id = ?`).bind(u.id, just, itemId).run();
  await recalcularSessaoInv(env, it.sessao_id);
  return detalheInventario(env, it.sessao_id);
}

export async function fecharInventario(env, u, sessId) {
  await recalcularSessaoInv(env, sessId);
  await env.DB.prepare(`UPDATE inventario_sessoes SET status = 'fechada', fechado_por = ?, fechado_em = datetime('now') WHERE id = ?`).bind(u.id, sessId).run();
  return detalheInventario(env, sessId);
}

async function recalcularSessaoInv(env, sessId) {
  const r = await env.DB.prepare(`
    SELECT sum(encontrado) esc, sum(CASE WHEN divergencia IS NOT NULL AND aprovado_em IS NULL THEN 1 ELSE 0 END) div
    FROM inventario_itens WHERE sessao_id = ?
  `).bind(sessId).first();
  await env.DB.prepare(`UPDATE inventario_sessoes SET escaneados_qtd = ?, divergencias_qtd = ? WHERE id = ?`)
    .bind(r?.esc || 0, r?.div || 0, sessId).run();
}

export async function detalheInventario(env, sessId) {
  const [s, itens] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM inventario_sessoes WHERE id = ?`).bind(sessId),
    env.DB.prepare(`SELECT i.*, c.tipo, c.numero_gravado, c.localizacao loc_atual, c.condicao_op cond_atual
      FROM inventario_itens i JOIN cilindros c ON c.id = i.cilindro_id WHERE i.sessao_id = ? ORDER BY (i.divergencia IS NOT NULL) DESC, i.codigo`).bind(sessId),
  ]);
  if (!s.results[0]) throw new Erro(404, 'Inventário não encontrado.');
  return { sessao: s.results[0], itens: itens.results };
}
