// Central Única de Operações de Cilindros, Logística Externa (Modo Motorista) e Inventário Físico por QR Code.
// 100% independente do Olist · Transações atômicas · Idempotência · Estorno auditável (nunca apaga movimentação).

import { Erro, params } from './util.js';
import { registrar, tokenAleatorio, pode } from './acesso.js';
import { hojeBR, num, round2, situacaoTeste, volumeCilindro } from './regras.js';
import {
  validarEstado3D, paraCamposLegados, derivarEstado3D, CONDICOES_OP,
  LOCALIZACOES, SITUACOES_COM, LABELS_LOCALIZACAO, LABELS_CONDICAO, LABELS_SITUACAO,
} from './regras_cilindros.js';
import * as Ctr from './contratos.js';
import { calcularAvisosRecolhimento } from './inteligencia.js';

export const TIPOS_OPERACAO = [
  'entrega', 'troca', 'retirada', 'recebimento', 'envase', 'transferencia',
  'envio_fornecedor', 'retorno_fornecedor', 'manutencao', 'inspecao', 'ajuste_inventario', 'baixa',
];

const limpo = (v) => { const s = String(v ?? '').trim(); return s || null; };

async function buscarCilindro(env, codigoOuId) {
  if (!codigoOuId) return null;
  const s = String(codigoOuId).trim();
  const c = /^\d+$/.test(s)
    ? await env.DB.prepare(`SELECT c.*, t.nome tipo_nome, t.m3, t.preco_final, t.preco_especial FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE c.id = ?`).bind(Number(s)).first()
    : await env.DB.prepare(`SELECT c.*, t.nome tipo_nome, t.m3, t.preco_final, t.preco_especial FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE upper(c.codigo) = upper(?) OR upper(trim(COALESCE(c.numero_gravado,''))) = upper(?)`).bind(s, s).first();
  if (!c) throw new Erro(404, `Cilindro "${s}" não encontrado.`);
  return c;
}

function calcVolume(condicao, m3Cap, informado) {
  const cap = num(m3Cap);
  if (condicao === 'cheio') return round2(cap);
  if (condicao === 'parcial') {
    if (informado !== undefined && informado !== null && informado !== '') {
      return round2(Math.min(cap, Math.max(0, num(informado))));
    }
    return round2(cap * 0.5);
  }
  return 0;
}

function precoSugeridoCliente(cliente, cil) {
  if (!cliente) return 0;
  try {
    const mapa = JSON.parse(cliente.precos_json || '{}');
    if (mapa && mapa[cil.tipo] != null && num(mapa[cil.tipo]) > 0) return round2(num(mapa[cil.tipo]));
  } catch {}
  if (num(cliente.preco_m3) > 0) return round2(num(cliente.preco_m3) * num(cil.m3));
  if (cliente.tabela === 'especial' && num(cil.preco_especial) > 0) return round2(num(cil.preco_especial));
  return round2(num(cil.preco_final || 0));
}

async function movSql(env, u, m) {
  return env.DB.prepare(`INSERT INTO movimentos (cilindro_id, tipo, local_antes, local_depois, gas_antes, gas_depois, cliente_id, comodato_id, usuario_id, obs)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .bind(m.cilindro_id, m.tipo, m.local_antes ?? null, m.local_depois ?? null, m.gas_antes ?? null, m.gas_depois ?? null, m.cliente_id ?? null, m.comodato_id ?? null, u?.id ?? null, limpo(m.obs));
}

// ---------- CENTRAL ÚNICA DE OPERAÇÕES (12 TIPOS ATÔMICOS COM IDEMPOTÊNCIA) ----------
export async function registrarOperacao(env, u, b, opc = {}) {
  const tipo = String(b.tipo || '').trim();
  if (!TIPOS_OPERACAO.includes(tipo)) throw new Erro(400, `Tipo de operação inválido: ${tipo}`);

  // Prevenção de duplicação em falha de conexão / duplo clique (idempotency_key)
  const idem = limpo(b.idempotency_key);
  if (idem) {
    const ja = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE idempotency_key = ?`).bind(idem).first();
    if (ja) return { operacao: ja, duplicada: true };
  }

  // Permissão por tipo de operação (RBAC backend)
  if (['ajuste_inventario', 'baixa'].includes(tipo) && !pode(u, 'inventario_aprovar') && !u.gestao) {
    throw new Erro(403, 'Ajuste de inventário e baixa patrimonial exigem perfil Gestor ou Administrador.');
  }
  if (['entrega', 'troca', 'retirada'].includes(tipo)) {
    if (!pode(u, 'operacoes') && !pode(u, 'operacoes_externas') && !pode(u, 'logistica')) {
      throw new Erro(403, 'Sem permissão para registrar esta movimentação.');
    }
  } else if (!pode(u, 'operacoes') && !u.gestao) {
    throw new Erro(403, 'Sem permissão para operações internas de estoque/envase.');
  }

  const p = await params(env);
  const hoje = b.data || hojeBR();
  const obs = limpo(b.obs);
  const ev = limpo(b.evidencia);

  // 1) ENTREGA (Cliente -> Capacidade -> Cilindro -> Contrato -> Saída/Entrega)
  if (tipo === 'entrega') {
    const cil = await buscarCilindro(env, b.cilindro_saida || b.cilindro_id || b.codigo);
    const cliente = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(b.cliente_id).first();
    if (!cliente) throw new Erro(400, 'Selecione o cliente.');
    const est = derivarEstado3D(cil);
    if (!['na_play', 'em_transporte'].includes(est.localizacao)) {
      throw new Erro(400, `O cilindro ${cil.codigo} está em "${LABELS_LOCALIZACAO[est.localizacao]}" e não pode ser entregue.`);
    }
    if (cil.propriedade === 'play' && !['cheio', 'parcial'].includes(est.condicao_op)) {
      throw new Erro(400, `O cilindro ${cil.codigo} está "${LABELS_CONDICAO[est.condicao_op]}". Encha antes de entregar.`);
    }
    if (situacaoTeste(cil.validade_teste, hoje) === 'vencido') {
      throw new Erro(400, `Teste hidrostático vencido em ${cil.validade_teste}. Bloqueie e envie para inspeção.`);
    }
    const situacaoCom = b.situacao_com === 'em_locacao' ? 'em_locacao' : (cil.propriedade === 'play' ? 'em_comodato' : 'sem_vinculo');
    const emTransito = b.estagio === 'saida'; // permite confirmar saída (em_transporte) antes de entrega final
    const locDestino = emTransito ? 'em_transporte' : 'no_cliente';
    const val3d = validarEstado3D(locDestino, est.condicao_op, situacaoCom, { cliente_id: cliente.id });
    if (!val3d.ok) throw new Erro(400, val3d.erro);

    const volCom = b.volume_comercializado != null && b.volume_comercializado !== ''
      ? round2(num(b.volume_comercializado))
      : volumeCilindro(cil, cil.m3);
    const receita = b.receita != null && b.receita !== ''
      ? round2(num(b.receita))
      : precoSugeridoCliente(cliente, cil);
    const precoM3 = volCom > 0 && receita > 0 ? round2(receita / volCom) : null;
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

    // Cria ou vincula contrato automaticamente (sem Olist!)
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
        capacidade_solicitada, volume_comercializado, tipo_medicao, receita, preco_m3, obs, evidencia, usuario_id, em
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(
      idem, 'entrega', emTransito ? 'em_rota' : 'concluido', cliente.id, contratoId, comodatoId, cil.id,
      b.capacidade_solicitada || cil.tipo, volCom, b.tipo_medicao || 'nominal', receita, precoM3, obs, ev, u.id, `${hoje} ${new Date().toISOString().slice(11, 19)}`
    ).run();

    await env.DB.batch([
      await movSql(env, u, { cilindro_id: cil.id, tipo: emTransito ? 'saida_entrega' : 'entrega', local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, cliente_id: cliente.id, comodato_id: comodatoId, obs }),
      env.DB.prepare(`UPDATE clientes SET etapa_funil = CASE WHEN etapa_funil IN ('prospect','qualificado','proposta') THEN 'primeira_compra' WHEN etapa_funil = 'primeira_compra' THEN 'recorrente' ELSE etapa_funil END, situacao_comercial = 'ativo' WHERE id = ?`).bind(cliente.id),
    ]);
    await registrar(env, u.id, 'operacao_entrega', cil.codigo, `${cliente.nome} · ${volCom} m³ · R$ ${receita.toFixed(2)}`, {
      antes: est, depois: { localizacao: locDestino, condicao_op: est.condicao_op, situacao_com: situacaoCom }, motivo: obs,
    });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first(), contrato_id: contratoId, comodato_id: comodatoId };
  }

  // 2) TROCA (OPERAÇÃO ÚNICA ATÔMICA — retorno + saída no mesmo batch, receita em 1 único cilindro!)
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
      throw new Erro(400, `O cilindro ${ret.codigo} está vinculado a outro cliente.`);
    }
    const cliente = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(clienteId).first();
    if (!cliente) throw new Erro(400, 'Cliente não encontrado.');

    // Nunca presumir que cilindro retornado está vazio! Aceita vazio, parcial (com volume real) ou cheio.
    const condRet = ['vazio', 'parcial', 'cheio', 'aguardando_envase', 'bloqueado_inspecao'].includes(b.condicao_retorno) ? b.condicao_retorno : 'vazio';
    const volRet = calcVolume(condRet, ret.m3, b.volume_retorno);
    const sitRet = ['bloqueado_inspecao'].includes(condRet) ? 'sem_vinculo' : 'disponivel';
    const valRet3d = validarEstado3D('na_play', condRet, sitRet);
    if (!valRet3d.ok) throw new Erro(400, valRet3d.erro);

    const sitSai = b.situacao_com === 'em_locacao' ? 'em_locacao' : 'em_comodato';
    const valSai3d = validarEstado3D('no_cliente', estSai.condicao_op, sitSai, { cliente_id: clienteId });
    if (!valSai3d.ok) throw new Erro(400, valSai3d.erro);

    const kAberto = await env.DB.prepare(`SELECT * FROM comodatos WHERE cilindro_id = ? AND status = 'aberto'`).bind(ret.id).first();
    const contratoVinculado = b.contrato_id ? Number(b.contrato_id) : (ret.contrato_ativo_id || (kAberto ? await env.DB.prepare(`SELECT id FROM contratos WHERE comodato_id = ? AND status NOT IN ('arquivado','cancelado') ORDER BY id DESC LIMIT 1`).bind(kAberto.id).first('id') : null));

    const volCom = b.volume_comercializado != null && b.volume_comercializado !== ''
      ? round2(num(b.volume_comercializado))
      : volumeCilindro(sai, sai.m3);
    const receita = b.receita != null && b.receita !== ''
      ? round2(num(b.receita))
      : precoSugeridoCliente(cliente, sai);
    const precoM3 = volCom > 0 && receita > 0 ? round2(receita / volCom) : null;
    const dias = Number.isFinite(parseInt(b.dias_livres, 10)) ? parseInt(b.dias_livres, 10) : num(p.dias_livres || 5);
    const token = tokenAleatorio(16);
    const legRet = paraCamposLegados('na_play', condRet);
    const legSai = paraCamposLegados('no_cliente', estSai.condicao_op);

    // Transação ATÔMICA em 1 único db.batch (nunca conclui pela metade!)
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

    // Substituição no histórico contratual (sem alterar texto já assinado!)
    if (contratoVinculado) {
      await env.DB.batch([
        env.DB.prepare(`UPDATE contrato_cilindros SET papel = 'substituido', devolvido_em = ?, substituido_por = ? WHERE contrato_id = ? AND cilindro_id = ? AND papel = 'ativo'`).bind(hoje, sai.id, contratoVinculado, ret.id),
        env.DB.prepare(`INSERT INTO contrato_cilindros (contrato_id, cilindro_id, papel, obs) VALUES (?, ?, 'ativo', ?)`).bind(contratoVinculado, sai.id, `Substituição por troca de ${ret.codigo}`),
        env.DB.prepare(`INSERT INTO contrato_eventos (contrato_id, acao, detalhe, usuario_id) VALUES (?, 'substituicao_troca', ?, ?)`).bind(contratoVinculado, `Troca física: retornou ${ret.codigo} (${LABELS_CONDICAO[condRet]} ${volRet}m³) e saiu ${sai.codigo}`, u.id),
      ]);
    }

    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (
        idempotency_key, tipo, status, cliente_id, contrato_id, comodato_id,
        cilindro_saida_id, cilindro_retorno_id, capacidade_solicitada,
        volume_antes, volume_comercializado, tipo_medicao, receita, preco_m3, obs, evidencia, usuario_id, em
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(
      idem, 'troca', 'concluido', clienteId, contratoVinculado, novoKomId,
      sai.id, ret.id, sai.tipo, volRet, volCom, b.tipo_medicao || 'nominal', receita, precoM3, obs, ev, u.id, `${hoje} ${new Date().toISOString().slice(11, 19)}`
    ).run();

    await env.DB.batch([
      await movSql(env, u, { cilindro_id: ret.id, tipo: 'troca_volta', local_antes: ret.local, local_depois: legRet.local, gas_antes: ret.gas, gas_depois: legRet.gas, cliente_id: clienteId, comodato_id: kAberto?.id || null, obs: obs || `Retornou ${LABELS_CONDICAO[condRet]} (${volRet} m³)` }),
      await movSql(env, u, { cilindro_id: sai.id, tipo: 'troca_saida', local_antes: sai.local, local_depois: legSai.local, gas_antes: sai.gas, gas_depois: legSai.gas, cliente_id: clienteId, comodato_id: novoKomId, obs }),
      env.DB.prepare(`UPDATE clientes SET etapa_funil = 'recorrente', situacao_comercial = 'ativo' WHERE id = ?`).bind(clienteId),
    ]);

    await registrar(env, u.id, 'operacao_troca', `${ret.codigo}->${sai.codigo}`, `${cliente.nome} · R$ ${receita.toFixed(2)}`, {
      antes: { retorno: estRet, saida: estSai },
      depois: { retorno: { localizacao: 'na_play', condicao_op: condRet, gas_m3: volRet }, saida: { localizacao: 'no_cliente', condicao_op: estSai.condicao_op, situacao_com: sitSai } },
      motivo: obs,
    });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  // 3) RETIRADA (do cliente -> em_transporte ou já recebido na Play com condição real)
  if (tipo === 'retirada') {
    const cil = await buscarCilindro(env, b.cilindro_retorno || b.cilindro_id || b.codigo);
    const est = derivarEstado3D(cil);
    if (!['no_cliente', 'em_transporte'].includes(est.localizacao)) {
      throw new Erro(400, `O cilindro ${cil.codigo} não está em cliente ou transporte (está em: ${LABELS_LOCALIZACAO[est.localizacao]}).`);
    }
    const concluirNaPlay = b.concluir_recebimento !== false;
    const condRet = ['vazio', 'parcial', 'cheio', 'aguardando_envase', 'bloqueado_inspecao'].includes(b.condicao_op) ? b.condicao_op : 'vazio';
    const volRet = calcVolume(condRet, cil.m3, b.gas_m3 ?? b.volume_depois);
    const locDest = concluirNaPlay ? 'na_play' : 'em_transporte';
    const sitDest = concluirNaPlay && !['bloqueado_inspecao'].includes(condRet) && cil.propriedade === 'play' ? 'disponivel' : (concluirNaPlay ? 'sem_vinculo' : 'aguardando_retirada');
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
        await Ctr.arquivarPorComodato(env, u, kAberto.id, hoje, obs || 'Retirada concluída').catch(() => {});
      }
    }

    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cliente_id, contrato_id, comodato_id, cilindro_retorno_id, volume_depois, tipo_medicao, obs, evidencia, usuario_id, em)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(idem, 'retirada', concluirNaPlay ? 'concluido' : 'em_rota', clienteId, cil.contrato_ativo_id || null, kAberto?.id || null, cil.id, volRet, b.tipo_medicao || 'estimado', obs, ev, u.id, `${hoje} ${new Date().toISOString().slice(11, 19)}`).run();

    await env.DB.batch([await movSql(env, u, { cilindro_id: cil.id, tipo: 'retirada', local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, cliente_id: clienteId, comodato_id: kAberto?.id || null, obs: obs || `${LABELS_CONDICAO[condRet]} (${volRet} m³)` })]);
    await registrar(env, u.id, 'operacao_retirada', cil.codigo, `${LABELS_CONDICAO[condRet]} (${volRet} m³)`, { antes: est, depois: { localizacao: locDest, condicao_op: condRet, situacao_com: sitDest }, motivo: obs });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  // 4) RECEBIMENTO NA PLAY / 8) RETORNO DO FORNECEDOR
  if (tipo === 'recebimento' || tipo === 'retorno_fornecedor') {
    const cil = await buscarCilindro(env, b.cilindro_id || b.codigo || b.cilindro_retorno);
    const est = derivarEstado3D(cil);
    const cond = CONDICOES_OP.includes(b.condicao_op) ? b.condicao_op : (tipo === 'retorno_fornecedor' ? 'cheio' : 'vazio');
    const vol = calcVolume(cond, cil.m3, b.gas_m3 ?? b.volume_depois);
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
      INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cilindro_destino_id, volume_antes, volume_depois, tipo_medicao, obs, usuario_id, em)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `).bind(idem, tipo, 'concluido', cil.id, volumeCilindro(cil, cil.m3), vol, b.tipo_medicao || 'estimado', obs, u.id, `${hoje} ${new Date().toISOString().slice(11, 19)}`).run();

    await env.DB.batch([await movSql(env, u, { cilindro_id: cil.id, tipo, local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, obs })]);
    await registrar(env, u.id, `operacao_${tipo}`, cil.codigo, `${LABELS_CONDICAO[cond]} (${vol} m³)`, { antes: est, depois: { localizacao: 'na_play', condicao_op: cond, situacao_com: sit }, motivo: obs });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  // 5) ENVASE (com medição antes/transferido/depois e perda apurada)
  if (tipo === 'envase') {
    const cil = await buscarCilindro(env, b.cilindro_destino || b.cilindro_id || b.codigo);
    const est = derivarEstado3D(cil);
    if (est.localizacao !== 'na_play') throw new Erro(400, `O cilindro ${cil.codigo} precisa estar na Play para envase.`);
    if (situacaoTeste(cil.validade_teste, hoje) === 'vencido') throw new Erro(400, 'Teste hidrostático vencido: envase bloqueado.');
    const orig = b.cilindro_origem ? await buscarCilindro(env, b.cilindro_origem) : null;
    if (orig && orig.id === cil.id) throw new Erro(400, 'Cilindro de origem e destino não podem ser o mesmo.');

    const volAntes = b.volume_antes != null && b.volume_antes !== '' ? round2(num(b.volume_antes)) : volumeCilindro(cil, cil.m3);
    const volDepois = b.volume_depois != null && b.volume_depois !== '' ? round2(Math.min(num(cil.m3), Math.max(0, num(b.volume_depois)))) : round2(num(cil.m3));
    const volTransf = b.volume_transferido != null && b.volume_transferido !== '' ? round2(num(b.volume_transferido)) : round2(Math.max(0, volDepois - volAntes));
    const perda = round2(Math.max(0, (volAntes + volTransf) - volDepois));
    const condNova = volDepois >= num(cil.m3) * 0.95 ? 'cheio' : volDepois > 0 ? 'parcial' : 'vazio';
    const sitNova = cil.propriedade === 'play' ? 'disponivel' : 'sem_vinculo';
    const leg = paraCamposLegados('na_play', condNova);

    const ops = [
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, localizacao = 'na_play', condicao_op = ?, situacao_com = ?, ultima_mov_em = datetime('now') WHERE id = ?`).bind(leg.local, leg.gas, volDepois, condNova, sitNova, cil.id),
    ];
    if (orig) {
      const origAntes = volumeCilindro(orig, orig.m3);
      const origDepois = round2(Math.max(0, origAntes - volTransf));
      const origCond = origDepois <= 0.05 ? 'vazio' : origDepois >= num(orig.m3) * 0.95 ? 'cheio' : 'parcial';
      const legO = paraCamposLegados('na_play', origCond);
      ops.push(env.DB.prepare(`UPDATE cilindros SET gas = ?, gas_m3 = ?, condicao_op = ?, ultima_mov_em = datetime('now') WHERE id = ?`).bind(legO.gas, origDepois, origCond, orig.id));
    }
    await env.DB.batch(ops);

    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (
        idempotency_key, tipo, status, cilindro_origem_id, cilindro_destino_id,
        volume_antes, volume_transferido, volume_depois, perda_m3, tipo_medicao, obs, usuario_id, em
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(idem, 'envase', 'concluido', orig?.id || null, cil.id, volAntes, volTransf, volDepois, perda, b.tipo_medicao || 'medido', obs, u.id, `${hoje} ${new Date().toISOString().slice(11, 19)}`).run();

    await env.DB.batch([await movSql(env, u, { cilindro_id: cil.id, tipo: 'envase', local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, obs: obs || `${volAntes}→${volDepois} m³${perda > 0 ? ` (perda ${perda} m³)` : ''}` })]);
    await registrar(env, u.id, 'operacao_envase', cil.codigo, `${volAntes}→${volDepois} m³`, { antes: est, depois: { condicao_op: condNova, gas_m3: volDepois, perda_m3: perda }, motivo: obs });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  // 6) TRANSFERÊNCIA ENTRE CILINDROS (Origem -> Destino com volumes antes/transferido/depois e perda)
  if (tipo === 'transferencia') {
    const orig = await buscarCilindro(env, b.cilindro_origem);
    const dest = await buscarCilindro(env, b.cilindro_destino);
    if (orig.id === dest.id) throw new Erro(400, 'Cilindro de origem e destino devem ser diferentes.');
    if (derivarEstado3D(orig).localizacao !== 'na_play' || derivarEstado3D(dest).localizacao !== 'na_play') {
      throw new Erro(400, 'Ambos os cilindros precisam estar na Play para transferência.');
    }
    if (situacaoTeste(dest.validade_teste, hoje) === 'vencido') throw new Erro(400, `Cilindro destino ${dest.codigo} com teste hidrostático vencido.`);

    const origAntes = b.volume_origem_antes != null && b.volume_origem_antes !== '' ? round2(num(b.volume_origem_antes)) : volumeCilindro(orig, orig.m3);
    const destAntes = b.volume_antes != null && b.volume_antes !== '' ? round2(num(b.volume_antes)) : volumeCilindro(dest, dest.m3);
    const volTransf = round2(num(b.volume_transferido));
    if (!(volTransf > 0)) throw new Erro(400, 'Informe o volume transferido em m³ (maior que zero).');
    const destDepois = b.volume_depois != null && b.volume_depois !== '' ? round2(Math.min(num(dest.m3), Math.max(0, num(b.volume_depois)))) : round2(Math.min(num(dest.m3), destAntes + volTransf));
    const origDepois = b.volume_origem_depois != null && b.volume_origem_depois !== '' ? round2(Math.max(0, num(b.volume_origem_depois))) : round2(Math.max(0, origAntes - volTransf));
    const perda = round2(Math.max(0, (origAntes - origDepois) - (destDepois - destAntes)));

    const origCond = origDepois <= 0.05 ? 'vazio' : origDepois >= num(orig.m3) * 0.95 ? 'cheio' : 'parcial';
    const destCond = destDepois <= 0.05 ? 'vazio' : destDepois >= num(dest.m3) * 0.95 ? 'cheio' : 'parcial';
    const legO = paraCamposLegados('na_play', origCond);
    const legD = paraCamposLegados('na_play', destCond);

    await env.DB.batch([
      env.DB.prepare(`UPDATE cilindros SET gas = ?, gas_m3 = ?, condicao_op = ?, ultima_mov_em = datetime('now') WHERE id = ?`).bind(legO.gas, origDepois, origCond, orig.id),
      env.DB.prepare(`UPDATE cilindros SET gas = ?, gas_m3 = ?, condicao_op = ?, situacao_com = CASE WHEN propriedade = 'play' THEN 'disponivel' ELSE situacao_com END, ultima_mov_em = datetime('now') WHERE id = ?`).bind(legD.gas, destDepois, destCond, dest.id),
      await movSql(env, u, { cilindro_id: orig.id, tipo: 'transferencia_saida', local_antes: orig.local, local_depois: orig.local, gas_antes: orig.gas, gas_depois: legO.gas, obs: `Transferido ${volTransf}m³ para ${dest.codigo}` }),
      await movSql(env, u, { cilindro_id: dest.id, tipo: 'transferencia_entrada', local_antes: dest.local, local_depois: dest.local, gas_antes: dest.gas, gas_depois: legD.gas, obs: `Recebido ${volTransf}m³ de ${orig.codigo}${perda > 0 ? ` (perda ${perda}m³)` : ''}` }),
    ]);

    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (
        idempotency_key, tipo, status, cilindro_origem_id, cilindro_destino_id,
        volume_antes, volume_transferido, volume_depois, perda_m3, tipo_medicao, obs, usuario_id, em
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(idem, 'transferencia', 'concluido', orig.id, dest.id, destAntes, volTransf, destDepois, perda, b.tipo_medicao || 'medido', obs, u.id, `${hoje} ${new Date().toISOString().slice(11, 19)}`).run();

    await registrar(env, u.id, 'operacao_transferencia', `${orig.codigo}->${dest.codigo}`, `${volTransf} m³ (perda ${perda} m³)`, { motivo: obs });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  // 7) ENVIO AO FORNECEDOR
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
    const rOp = await env.DB.prepare(`INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cilindro_saida_id, obs, usuario_id, em) VALUES (?,?,?,?,?,?,?)`).bind(idem, 'envio_fornecedor', 'concluido', cil.id, obs, u.id, `${hoje} ${new Date().toISOString().slice(11, 19)}`).run();
    await registrar(env, u.id, 'operacao_envio_fornecedor', cil.codigo, obs || 'Enviado ao fornecedor', { antes: est, depois: { localizacao: 'no_fornecedor', condicao_op: condNova } });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  // 9) MANUTENÇÃO / 10) INSPEÇÃO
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
        .bind(cil.id, b.subtipo || (tipo === 'inspecao' ? 'hidrostatico' : 'manutencao'), hoje, novaVal, limpo(b.fornecedor), round2(num(b.custo)), resultado, obs, u.id),
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, localizacao = ?, condicao_op = ?, situacao_com = ?, ultima_inspecao = ?, validade_teste = COALESCE(?, validade_teste), condicao_fisica = COALESCE(?, condicao_fisica), ultima_mov_em = datetime('now') WHERE id = ?`)
        .bind(leg.local, leg.gas, locNova, condNova, sitNova, hoje, novaVal, limpo(b.condicao_fisica), cil.id),
      await movSql(env, u, { cilindro_id: cil.id, tipo, local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, obs: obs || `${tipo}: ${resultado}${novaVal ? ` (val. ${novaVal})` : ''}` }),
    ]);
    const rOp = await env.DB.prepare(`INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cilindro_destino_id, obs, usuario_id, em) VALUES (?,?,?,?,?,?,?)`).bind(idem, tipo, 'concluido', cil.id, obs || resultado, u.id, `${hoje} ${new Date().toISOString().slice(11, 19)}`).run();
    await registrar(env, u.id, `operacao_${tipo}`, cil.codigo, resultado, { antes: est, depois: { localizacao: locNova, condicao_op: condNova, validade_teste: novaVal || cil.validade_teste }, motivo: obs });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  // 11) AJUSTE DE INVENTÁRIO / 12) BAIXA PATRIMONIAL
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
    const volNovo = calcVolume(condNova, cil.m3, b.gas_m3 ?? b.volume_depois);
    const leg = paraCamposLegados(locNova, condNova);

    await env.DB.batch([
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, localizacao = ?, condicao_op = ?, situacao_com = ?, cliente_id = ?, ultima_mov_em = datetime('now') WHERE id = ?`)
        .bind(leg.local, leg.gas, volNovo, locNova, condNova, sitNova, cliNovo, cil.id),
      await movSql(env, u, { cilindro_id: cil.id, tipo, local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, cliente_id: cliNovo, obs }),
    ]);
    const rOp = await env.DB.prepare(`INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cliente_id, cilindro_destino_id, volume_depois, obs, usuario_id, em) VALUES (?,?,?,?,?,?,?,?,?)`).bind(idem, tipo, 'concluido', cliNovo, cil.id, volNovo, obs, u.id, `${hoje} ${new Date().toISOString().slice(11, 19)}`).run();
    await registrar(env, u.id, `operacao_${tipo}`, cil.codigo, obs, {
      antes: est, depois: { localizacao: locNova, condicao_op: condNova, situacao_com: sitNova, gas_m3: volNovo }, motivo: obs,
    });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first() };
  }

  throw new Erro(400, 'Tipo de operação não suportado.');
}

// ESTORNO AUDITÁVEL (Seção 17: movimentações concluídas nunca são apagadas; corrigem-se via estorno)
export async function estornarOperacao(env, u, opId, b = {}) {
  if (!pode(u, 'estorno') && !u.gestao) throw new Erro(403, 'Somente Gestor ou Administrador pode estornar movimentações.');
  const motivo = String(b.motivo || '').trim();
  if (motivo.length < 4) throw new Erro(400, 'Informe o motivo do estorno (mínimo 4 caracteres).');
  const op = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(opId).first();
  if (!op) throw new Erro(404, 'Operação não encontrada.');
  if (op.tipo === 'estorno' || op.status === 'cancelado') throw new Erro(409, 'Esta operação já foi estornada ou cancelada.');
  const jaEst = await env.DB.prepare(`SELECT id FROM cilindro_operacoes WHERE estorno_de = ?`).bind(op.id).first();
  if (jaEst) throw new Erro(409, 'Esta operação já possui um estorno registrado.');

  const batchOps = [
    env.DB.prepare(`UPDATE cilindro_operacoes SET status = 'cancelado' WHERE id = ?`).bind(op.id),
    env.DB.prepare(`INSERT INTO cilindro_operacoes (tipo, status, cliente_id, contrato_id, cilindro_saida_id, cilindro_retorno_id, receita, estorno_de, obs, usuario_id) VALUES ('estorno','concluido',?,?,?,?,?,?,?,?)`)
      .bind(op.cliente_id, op.contrato_id, op.cilindro_saida_id, op.cilindro_retorno_id, -num(op.receita), op.id, `Estorno #${op.id}: ${motivo}`, u.id),
  ];

  // Reverte estado físico básico quando entrega simples ou troca recente
  if (op.tipo === 'entrega' && op.cilindro_saida_id) {
    batchOps.push(
      env.DB.prepare(`UPDATE comodatos SET status = 'encerrado', devolvido_em = ? WHERE id = ? AND status = 'aberto'`).bind(hojeBR(), op.comodato_id || 0),
      env.DB.prepare(`UPDATE cilindros SET local = 'loja', localizacao = 'na_play', situacao_com = 'disponivel', cliente_id = NULL, contrato_ativo_id = NULL, ultima_mov_em = datetime('now') WHERE id = ?`).bind(op.cilindro_saida_id),
      await movSql(env, u, { cilindro_id: op.cilindro_saida_id, tipo: 'estorno', local_antes: 'cliente', local_depois: 'loja', cliente_id: op.cliente_id, obs: `Estorno op #${op.id}: ${motivo}` }),
    );
  }
  await env.DB.batch(batchOps);
  await registrar(env, u.id, 'operacao_estornada', `op #${op.id}`, motivo, { antes: { tipo: op.tipo, receita: op.receita }, depois: { status: 'cancelado' }, motivo });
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
    SELECT op.*, cl.nome cliente_nome, us.nome usuario_nome,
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
  return r.results.map((x) => u.precos ? x : { ...x, receita: undefined, preco_m3: undefined });
}

// ---------- GESTÃO LOGÍSTICA (Seção 13: Fila única de entregas, trocas, retiradas e visitas + Modo Motorista) ----------
export async function listarLogistica(env, u, q) {
  const where = ['1=1'], bind = [];
  if (q.get('status')) { where.push('r.status = ?'); bind.push(q.get('status')); }
  if (q.get('tipo')) { where.push('r.tipo = ?'); bind.push(q.get('tipo')); }
  if (q.get('data')) { where.push('r.data_programada = ?'); bind.push(q.get('data')); }
  if (q.get('motorista_id')) { where.push('r.motorista_id = ?'); bind.push(Number(q.get('motorista_id'))); }
  if (q.get('regiao')) { where.push('(r.regiao LIKE ? OR r.bairro LIKE ? OR r.municipio LIKE ?)'); const t = `%${q.get('regiao')}%`; bind.push(t, t, t); }
  if (['motorista', 'entrega'].includes(u.funcao) && q.get('minhas') !== '0') {
    where.push('(r.motorista_id = ? OR r.motorista_id IS NULL)'); bind.push(u.id);
  }
  const rows = (await env.DB.prepare(`
    SELECT r.*, cl.nome cliente_nome, cl.telefone cliente_telefone, cl.whatsapp cliente_whatsapp,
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
  if (!pode(u, 'logistica') && !pode(u, 'logistica_solicitar') && !u.gestao) throw new Erro(403, 'Sem acesso para agendar parada.');
  const tipo = ['entrega', 'troca', 'retirada', 'visita'].includes(b.tipo) ? b.tipo : 'entrega';
  const cl = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(b.cliente_id).first();
  if (!cl) throw new Erro(400, 'Selecione o cliente.');
  const cilEnt = b.cilindro_entrega ? await buscarCilindro(env, b.cilindro_entrega) : null;
  const cilRec = b.cilindro_recolha ? await buscarCilindro(env, b.cilindro_recolha) : null;
  const status = b.motorista_id ? 'programado' : 'pendente';

  const r = await env.DB.prepare(`
    INSERT INTO rotas_paradas (
      tipo, status, prioridade, data_programada, regiao, municipio, bairro, endereco,
      cliente_id, motorista_id, capacidade_solicitada, cilindro_entrega_id, cilindro_recolha_id,
      contrato_id, receita_prevista, obs, criado_por
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    tipo, status, ['baixa', 'normal', 'alta', 'urgente'].includes(b.prioridade) ? b.prioridade : 'normal',
    limpo(b.data_programada) || hojeBR(), limpo(b.regiao) || cl.regiao || null,
    limpo(b.municipio) || cl.cidade || 'Curitiba', limpo(b.bairro) || cl.bairro || null,
    limpo(b.endereco) || cl.endereco || null, cl.id, b.motorista_id ? Number(b.motorista_id) : null,
    limpo(b.capacidade_solicitada) || cilEnt?.tipo || null, cilEnt?.id || null, cilRec?.id || null,
    b.contrato_id ? Number(b.contrato_id) : null, round2(num(b.receita_prevista)), limpo(b.obs), u.id
  ).run();

  // Reserva cilindro de entrega se selecionado
  if (cilEnt && derivarEstado3D(cilEnt).localizacao === 'na_play' && derivarEstado3D(cilEnt).situacao_com === 'disponivel') {
    await env.DB.prepare(`UPDATE cilindros SET situacao_com = 'reservado' WHERE id = ?`).bind(cilEnt.id).run();
  }
  await registrar(env, u.id, 'parada_criada', `parada #${r.meta.last_row_id}`, `${tipo} · ${cl.nome}`);
  return { id: r.meta.last_row_id };
}

export async function atualizarParada(env, u, id, b) {
  const p = await env.DB.prepare(`SELECT * FROM rotas_paradas WHERE id = ?`).bind(id).first();
  if (!p) throw new Erro(404, 'Parada não encontrada.');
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
  await registrar(env, u.id, 'parada_atualizada', `parada #${id}`, `${p.status} → ${st}`, { motivo: b.ocorrencia || b.obs });
  return { ok: true, status: st };
}

export async function concluirParada(env, u, id, b, opc = {}) {
  const p = await env.DB.prepare(`SELECT * FROM rotas_paradas WHERE id = ?`).bind(id).first();
  if (!p) throw new Erro(404, 'Parada não encontrada.');
  if (p.status === 'concluido') return { ok: true, ja_concluida: true };

  let opRes = null;
  if (p.tipo !== 'visita') {
    const cilSai = b.cilindro_entrega || p.cilindro_entrega_id;
    const cilRet = b.cilindro_recolha || p.cilindro_recolha_id;
    opRes = await registrarOperacao(env, u, {
      idempotency_key: `parada-${id}`,
      tipo: p.tipo,
      cliente_id: p.cliente_id,
      cilindro_saida: cilSai,
      cilindro_retorno: cilRet,
      condicao_retorno: b.condicao_retorno || 'vazio',
      condicao_op: b.condicao_op || b.condicao_retorno || 'vazio',
      volume_retorno: b.volume_retorno,
      receita: b.receita !== undefined && b.receita !== '' ? b.receita : (p.receita_prevista || undefined),
      contrato_id: p.contrato_id || undefined,
      obs: b.obs || p.obs || `Concluído na rota #${id}`,
      evidencia: b.evidencia || `Confirmado por ${u.nome}`,
    }, opc);
  }
  await env.DB.prepare(`UPDATE rotas_paradas SET status = 'concluido', operacao_id = ?, evidencia = ?, ocorrencia = COALESCE(?, ocorrencia), concluido_em = datetime('now'), concluido_por = ? WHERE id = ?`)
    .bind(opRes?.operacao?.id || null, limpo(b.evidencia) || `Confirmado por ${u.nome}`, limpo(b.obs), u.id, id).run();
  return { ok: true, operacao_id: opRes?.operacao?.id || null };
}

// ---------- INVENTÁRIO FÍSICO POR QR CODE (Seção 16) ----------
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
  if (just.length < 4) throw new Erro(400, 'Informe a justificativa obrigatória para aprovar a correção.');
  const it = await env.DB.prepare(`SELECT i.*, s.localizacao sess_loc FROM inventario_itens i JOIN inventario_sessoes s ON s.id = i.sessao_id WHERE i.id = ?`).bind(itemId).first();
  if (!it) throw new Erro(404, 'Item de inventário não encontrado.');

  // Só aplica ajuste com justificativa registrada e auditada
  if (it.divergencia === 'sobra') {
    await registrarOperacao(env, u, {
      tipo: 'ajuste_inventario',
      cilindro_id: it.cilindro_id,
      localizacao: it.sess_loc,
      condicao_op: it.condicao_encontrada || 'vazio',
      situacao_com: it.sess_loc === 'na_play' ? 'disponivel' : 'sem_vinculo',
      obs: `Inventário #${it.sessao_id} (sobra encontrada em ${LABELS_LOCALIZACAO[it.sess_loc]}): ${just}`,
    });
  } else if (it.divergencia === 'falta') {
    const acao = b.destino === 'extraviado' ? 'extraviado' : 'desconhecida';
    await registrarOperacao(env, u, {
      tipo: 'ajuste_inventario',
      cilindro_id: it.cilindro_id,
      localizacao: 'desconhecida',
      condicao_op: acao === 'extraviado' ? 'extraviado' : 'vazio',
      situacao_com: 'sem_vinculo',
      obs: `Inventário #${it.sessao_id} (falta em ${LABELS_LOCALIZACAO[it.sess_loc]}): ${just}`,
    });
  } else if (it.divergencia === 'condicao_diferente') {
    await registrarOperacao(env, u, {
      tipo: 'ajuste_inventario',
      cilindro_id: it.cilindro_id,
      localizacao: it.sess_loc,
      condicao_op: it.condicao_encontrada,
      situacao_com: it.sess_loc === 'na_play' ? 'disponivel' : 'sem_vinculo',
      obs: `Inventário #${it.sessao_id} (condição ajustada): ${just}`,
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
