// Central Única de Movimentações Patrimoniais de Cilindros, Esteira Logística e Inventário Físico por QR Code.
// 100% independente de ERP/Olist · Foco exclusivo em posse, localização, disponibilidade, custódia, manutenção, extravio e inventário.
// Transações atômicas · Idempotência · Estorno auditável (nunca apaga movimentação).

import { Erro, params } from './util.js';
import { registrar, tokenAleatorio, pode } from './acesso.js';
import { hojeBR, num, round2, prazoComodato, diasDoPrazo, PRAZOS_COMODATO, diasEntre, situacaoTeste, m3PeloManometro, validarCpfCnpj, validarPedidoGestor } from './regras.js';
import {
  validarEstado3D, paraCamposLegados, derivarEstado3D, CONDICOES_OP,
  LOCALIZACOES, SITUACOES_COM, LABELS_LOCALIZACAO, LABELS_CONDICAO,
} from './regras_cilindros.js';
import * as Ctr from './contratos.js';
import { calcularAvisosRecolhimento } from './inteligencia.js';
import { criarOS, garantirOSParada } from './os.js';
import { lerProva, arquivarNota } from './notas.js';

export const TIPOS_OPERACAO = [
  'entrega', 'troca', 'retirada', 'devolucao', 'recebimento', 'preparacao',
  'uso_interno', 'encerrar_uso_interno',
  'envio_fornecedor', 'retorno_fornecedor', 'manutencao', 'inspecao',
  'extravio', 'ajuste_inventario', 'baixa',
];

const TIPOS_FISICOS = new Set(['entrega', 'troca', 'retirada', 'devolucao', 'uso_interno', 'encerrar_uso_interno', 'envio_fornecedor', 'retorno_fornecedor']);

const limpo = (v) => { const s = String(v ?? '').trim(); return s || null; };

// Cilindro sem localização que aparece na devolução de um cliente: estava com ele. Fica registrado e a devolução segue normal.
export async function identificarComCliente(env, u, cil, clienteId) {
  const est = derivarEstado3D(cil);
  if (est.localizacao !== 'desconhecida' || ['baixado', 'extraviado'].includes(est.condicao_op) || !Number(clienteId)) return cil;
  const cli = await env.DB.prepare(`SELECT id, nome FROM clientes WHERE id = ?`).bind(Number(clienteId)).first();
  if (!cli) return cil;
  const leg = paraCamposLegados('no_cliente', est.condicao_op);
  const r = await env.DB.prepare(`UPDATE cilindros SET local = ?, localizacao = 'no_cliente', situacao_com = 'em_comodato', cliente_id = ?, ultima_mov_em = datetime('now') WHERE id = ? AND localizacao = 'desconhecida'`).bind(leg.local, cli.id, cil.id).run();
  if (r.meta.changes) await registrar(env, u?.id, 'cilindro_identificado', cil.codigo, `Estava sem localização; identificado com ${cli.nome} na devolução`);
  return buscarCilindro(env, cil.id);
}
export async function buscarCilindro(env, codigoOuId) {
  const s = String(codigoOuId ?? '').trim();
  if (!s) throw new Erro(400, 'Informe o código ou ID do cilindro.');
  const c = /^\d+$/.test(s)
    ? await env.DB.prepare(`SELECT c.*, t.nome tipo_nome, t.m3, t.bar_cheio FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE c.id = ?`).bind(Number(s)).first()
    : await env.DB.prepare(`SELECT c.*, t.nome tipo_nome, t.m3, t.bar_cheio FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE upper(c.codigo) = upper(?) OR upper(trim(COALESCE(c.numero_gravado,''))) = upper(?)`).bind(s, s).first();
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

// ---------- MANÔMETRO EM BAR (REGRAS.md, regras 3 e 4) ----------
async function barCheioDoTipo(env, tipoCodigo) {
  const v = await env.DB.prepare(`SELECT bar_cheio FROM cilindro_tipos WHERE codigo = ?`).bind(tipoCodigo).first('bar_cheio');
  const n = num(v);
  if (!(n > 0)) throw new Erro(400, `Configure a pressão de cheio (bar) do tamanho ${tipoCodigo} em Configurações antes de registrar a leitura.`);
  return n;
}

// Todo cilindro que volta exige leitura do manômetro (0 bar = vazio).
// "Não medi" só com motivo (>= 4 chars) e vira pendência da gestão.
async function lerManometro(env, cil, b, campo = 'bar') {
  const bruto = b[campo];
  if (bruto !== undefined && bruto !== null && bruto !== '') {
    const bar = Number(bruto);
    if (!Number.isFinite(bar) || bar < 0) throw new Erro(400, 'Leitura do manômetro inválida.');
    return { m3: m3PeloManometro(num(cil.m3), bar, await barCheioDoTipo(env, cil.tipo)), bar, aferido: true };
  }
  if (b.nao_aferido === true && campo === 'bar') {
    const mot = String(b.motivo || '').trim();
    if (mot.length < 4) throw new Erro(400, 'Explique por que não mediu o gás (mínimo 4 caracteres).');
    return { m3: null, bar: null, aferido: false, motivo: mot };
  }
  throw new Erro(400, `Leia o manômetro do cilindro ${cil.codigo} e informe a pressão em bar (0 bar = vazio).`);
}

function condicaoPorVolume(m3, cap, pedida) {
  if (pedida === 'bloqueado_inspecao') return 'bloqueado_inspecao';
  if (m3 == null) return 'parcial';
  if (m3 <= 0) return 'vazio';
  if (m3 >= num(cap)) return 'cheio';
  return 'parcial';
}

// ---------- CENTRAL ÚNICA DE MOVIMENTAÇÕES PATRIMONIAIS ----------
async function encerrarCustodiaAberta(env, u, cilId, dataIso, motivo, contratoNovo = 0) {
  const kAbertos = (await env.DB.prepare(`SELECT id FROM comodatos WHERE cilindro_id = ? AND status = 'aberto'`).bind(cilId).all()).results;
  if (kAbertos.length) {
    await env.DB.prepare(`UPDATE comodatos SET status = 'encerrado', devolvido_em = COALESCE(devolvido_em, ?), recebido_por = COALESCE(recebido_por, ?) WHERE cilindro_id = ? AND status = 'aberto'`)
      .bind(dataIso, u?.id || null, cilId).run();
  }
  const ctrs = (await env.DB.prepare(`SELECT DISTINCT contrato_id FROM contrato_cilindros WHERE cilindro_id = ? AND papel = 'ativo' AND contrato_id != ?`).bind(cilId, contratoNovo).all()).results;
  await env.DB.prepare(`UPDATE contrato_cilindros SET papel = 'devolvido', devolvido_em = COALESCE(devolvido_em, ?) WHERE cilindro_id = ? AND papel = 'ativo' AND contrato_id != ?`).bind(dataIso, cilId, contratoNovo).run();
  for (const k of kAbertos) {
    await Ctr.arquivarPorComodato(env, u, k.id, dataIso, motivo).catch(() => {});
  }
  for (const ct of ctrs) {
    const restam = await env.DB.prepare(`SELECT count(*) n FROM contrato_cilindros WHERE contrato_id = ? AND papel = 'ativo'`).bind(ct.contrato_id).first('n');
    if (restam === 0) {
      const cRow = await env.DB.prepare(`SELECT id, contrato_mae, status FROM contratos WHERE id = ?`).bind(ct.contrato_id).first();
      if (cRow && !cRow.contrato_mae && !['arquivado', 'cancelado'].includes(cRow.status)) {
        await env.DB.prepare(`UPDATE contratos SET status = 'arquivado', devolvido_em = COALESCE(devolvido_em, ?), arquivado_por = COALESCE(arquivado_por, ?), conferencia_obs = COALESCE(conferencia_obs, ?), atualizado_em = datetime('now') WHERE id = ?`)
          .bind(dataIso, u?.id || null, motivo, cRow.id).run();
        await env.DB.prepare(`INSERT INTO contrato_eventos (contrato_id, acao, detalhe, usuario_id) VALUES (?, 'arquivado', ?, ?)`).bind(cRow.id, motivo, u?.id || null).run();
      }
    }
  }
}

// Entregou antes do dia escrito no contrato? O prazo nunca fica menor do que o cliente assinou.
function diasDoContrato(ctr, entrega, dias) {
  if (!ctr || ctr.contrato_mae || entrega < hojeBR()) return dias; // lançamento de data passada segue os dias padrão
  return prazoComodato({ entregue_em: entrega, dias_livres: dias, prorrogacao_dias: 0 }) < ctr.data_devolucao ? diasEntre(entrega, ctr.data_devolucao) : dias;
}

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

  // Permissão por tipo de movimentação (RBAC + auditoria de tentativas negadas)
  if (['ajuste_inventario', 'baixa', 'extravio'].includes(tipo) && !pode(u, 'inventario_aprovar') && !u.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `operacao:${tipo}`, 'Tentativa de extravio/ajuste/baixa sem permissão de gestão');
    throw new Erro(403, 'Extravio, ajuste de inventário e baixa patrimonial exigem perfil Gestor ou Administrador.');
  }
  if (['entrega', 'troca', 'retirada', 'devolucao'].includes(tipo)) {
    if (!pode(u, 'operacoes') && !pode(u, 'operacoes_externas') && !pode(u, 'logistica')) {
      await registrar(env, u?.id, 'acesso_negado', `operacao:${tipo}`, `Função ${u?.funcao || 'desconhecida'} sem permissão para movimentação`);
      throw new Erro(403, 'Sem permissão para registrar esta movimentação.');
    }
  } else if (!pode(u, 'operacoes') && !u.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `operacao:${tipo}`, `Função ${u?.funcao || 'desconhecida'} sem permissão para movimentação interna`);
    throw new Erro(403, 'Sem permissão para movimentações internas de cilindros.');
  }

  const p = await params(env);
  if (b.data && String(b.data).slice(0, 10) !== hojeBR() && !u.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `operacao:${tipo}`, `Tentativa de data retroativa/alterada (${b.data})`);
    throw new Erro(403, 'Só a gestão registra operação com data diferente de hoje.');
  }
  const hoje = b.data || hojeBR();
  const obs = limpo(b.obs);
  const ev = limpo(b.evidencia);
  const tsNow = new Date().toISOString().slice(0, 19).replace('T', ' '); // UTC, igual ao restante do banco

  // 1) ENTREGA PATRIMONIAL (Cliente -> Cilindro -> Contrato de Comodato/Locação -> Posse)
  if (tipo === 'entrega') {
    const pedVal = validarPedidoGestor(b.pedido_gestor, true);
    if (!pedVal.ok) throw new Erro(400, pedVal.erro);
    const pedidoGestor = pedVal.valor;
    const cil = await buscarCilindro(env, b.cilindro_saida || b.cilindro_id || b.codigo);
    const cliente = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(b.cliente_id).first();
    if (!cliente) throw new Erro(400, 'Selecione o cliente responsável pela custódia.');
    if (cil.propriedade !== 'play' && cil.dono_cliente_id && Number(cil.dono_cliente_id) !== Number(cliente.id)) {
      throw new Erro(400, `O cilindro ${cil.codigo} pertence a outro cliente e só pode ser devolvido/entregue ao próprio dono.`);
    }
    if (cil.propriedade === 'play' && !validarCpfCnpj(cliente.documento)) {
      throw new Erro(400, `O cliente "${cliente.nome}" não possui CPF/CNPJ válido cadastrado. Atualize o documento do cliente antes de liberar a saída do cilindro.`);
    }
    const est = derivarEstado3D(cil);
    if (!['na_play', 'em_transporte'].includes(est.localizacao)) {
      throw new Erro(400, `O cilindro ${cil.codigo} está em "${LABELS_LOCALIZACAO[est.localizacao]}" e não pode ser entregue.`);
    }
    if (est.localizacao === 'em_transporte' && est.situacao_com === 'aguardando_retirada') {
      throw new Erro(400, `O cilindro ${cil.codigo} está em retorno de cliente e precisa passar por recebimento e conferência de manômetro na Play antes de sair novamente.`);
    }
    if (cil.propriedade === 'play' && est.condicao_op !== 'cheio') {
      throw new Erro(400, `O cilindro ${cil.codigo} está "${LABELS_CONDICAO[est.condicao_op]}" e não pode sair para entrega. Apenas cilindros cheios podem sair para clientes.`);
    }
    if (situacaoTeste(cil.validade_teste, hoje) === 'vencido') {
      throw new Erro(400, `Teste hidrostático vencido em ${cil.validade_teste}. Bloqueie e envie para inspeção.`);
    }
    const situacaoCom = cil.propriedade !== 'play'
      ? 'sem_vinculo'
      : (b.situacao_com === 'em_locacao' ? 'em_locacao' : 'em_comodato');
    const emTransito = b.estagio === 'saida';
    const locDestino = emTransito ? 'em_transporte' : 'no_cliente';
    const val3d = validarEstado3D(locDestino, est.condicao_op, situacaoCom, { cliente_id: cliente.id });
    if (!val3d.ok) throw new Erro(400, val3d.erro);

    let dias = Number.isFinite(parseInt(b.dias_livres, 10)) ? parseInt(b.dias_livres, 10) : num(p.dias_livres || 5);
    const token = tokenAleatorio(16);
    const leg = paraCamposLegados(locDestino, est.condicao_op);

    const ctrAssinado = cil.propriedade === 'play'
      ? await Ctr.buscarContratoAssinadoCliente(env, cliente.id, b.contrato_id || null, cil.id, hoje)
      : null;
    if (cil.propriedade === 'play' && !ctrAssinado) {
      throw new Erro(400, `Cilindro não pode sair sem contrato assinado que cite o ${cil.codigo}.`);
    }

    dias = diasDoContrato(ctrAssinado, hoje, dias);

    let comodatoId = null;
    let contratoId = ctrAssinado ? ctrAssinado.id : (b.contrato_id ? Number(b.contrato_id) : null);
    // B2: garante que nunca sobra comodato órfão aberto para um cilindro que está sendo entregue da Play
    if (cil.propriedade === 'play') {
      await encerrarCustodiaAberta(env, u, cil.id, hoje, 'Saneamento automático antes de nova entrega', ctrAssinado?.id);
    }
    const ops = [];
    let regimeCom = cliente.regime_cilindros === 'troca_livre' ? 'troca_livre' : 'comodato';
    if (b.regime === 'troca_livre' && regimeCom !== 'troca_livre') {
      if (!u.gestao && !opc.prazoAutorizado) {
        await registrar(env, u?.id, 'acesso_negado', 'entrega_troca_livre', `Tentativa de liberar entrega em troca_livre sem perfil de gestão (${u?.funcao || ''})`);
        throw new Erro(403, 'Somente a gestão pode liberar uma saída em regime de Troca Livre.');
      }
      regimeCom = 'troca_livre';
    } else if (b.regime === 'comodato') {
      regimeCom = 'comodato';
    }
    const diariaCom = regimeCom === 'troca_livre' ? 0 : num(ctrAssinado?.diaria_atraso ?? p.diaria ?? 30); // vale o que o cliente assinou
    if (!emTransito && cil.propriedade === 'play') {
      ops.push(
        env.DB.prepare(`INSERT INTO comodatos (cilindro_id, cliente_id, entregue_em, dias_livres, diaria, regime, termo_token, termo_aceite_em, entregue_por, obs)
          SELECT ?,?,?,?,?,?,?,?,?,? FROM cilindros WHERE id = ? AND localizacao IN ('na_play','em_transporte')`)
          .bind(cil.id, cliente.id, hoje, dias, diariaCom, regimeCom, token, ctrAssinado?.assinado_em || null, u.id, obs, cil.id),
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
        await env.DB.prepare(`INSERT INTO contrato_cilindros (contrato_id, cilindro_id, papel) SELECT ?1, ?2, 'ativo' WHERE NOT EXISTS (SELECT 1 FROM contrato_cilindros WHERE contrato_id = ?1 AND cilindro_id = ?2 AND papel = 'ativo')`).bind(contratoId, cil.id).run();
      } else if (b.gerar_contrato !== false) {
        try {
          contratoId = await Ctr.criarDoComodato(env, u, {
            comodatoId, cilindro: { ...cil, tipo_nome: cil.tipo_nome }, cliente,
            entregueEm: hoje, diasLivres: dias, diaria: num(p.diaria || 30), token, origin: opc.origin || '',
          });
        } catch (e) { console.error('contrato entrega', e?.message || e); }
      }
      if (contratoId) {
        await env.DB.prepare(`UPDATE cilindros SET contrato_ativo_id = ? WHERE id = ?`).bind(contratoId, cil.id).run();
        await env.DB.prepare(`UPDATE contratos SET comodato_id = COALESCE(comodato_id, ?) WHERE id = ? AND contrato_mae = 0`).bind(comodatoId, contratoId).run();
      }
    }

    let osId = b.os_id ? Number(b.os_id) : null;
    if (!osId) {
      const osCriada = await criarOS(env, {
        tipo: 'entrega', canal: 'balcao', status: 'concluida', cliente_id: cliente.id,
        pedido_gestor: pedidoGestor, aberta_em: tsNow, concluida_em: tsNow, aberta_por: u.id, concluida_por: u.id, obs,
      });
      osId = osCriada.id;
    }

    const volEntrega = cil.gas_m3 != null && cil.gas_m3 !== '' ? round2(num(cil.gas_m3)) : calcVolumeRef(est.condicao_op, cil.m3);
    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (
        idempotency_key, tipo, status, cliente_id, contrato_id, comodato_id, cilindro_saida_id,
        capacidade_solicitada, volume_antes, categoria_mov, destino_uso, os_id, pedido_gestor, obs, evidencia, usuario_id, em
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(
      idem, 'entrega', emTransito ? 'em_rota' : 'concluido', cliente.id, contratoId, comodatoId, cil.id,
      b.capacidade_solicitada || cil.tipo, volEntrega, 'fisica', 'cliente', osId, pedidoGestor, obs, ev, u.id, tsNow,
    ).run();

    await env.DB.batch([
      await movSql(env, u, { cilindro_id: cil.id, tipo: emTransito ? 'saida_entrega' : 'entrega', local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, cliente_id: cliente.id, comodato_id: comodatoId, obs }),
    ]);
    await registrar(env, u.id, 'mov_entrega', cil.codigo, `${cliente.nome} (${situacaoCom === 'em_locacao' ? 'Locação' : 'Comodato'} · ${dias}d · Pedido ${pedidoGestor})`, {
      antes: est, depois: { localizacao: locDestino, condicao_op: est.condicao_op, situacao_com: situacaoCom, pedido_gestor: pedidoGestor, os_id: osId }, motivo: obs,
    });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first(), contrato_id: contratoId, comodato_id: comodatoId, os_id: osId };
  }

  // 2) TROCA ATÔMICA DE CILINDROS (Retorna casco do cliente + entrega substituto na mesma operação)
  if (tipo === 'troca') {
    const pedVal = validarPedidoGestor(b.pedido_gestor, true);
    if (!pedVal.ok) throw new Erro(400, pedVal.erro);
    const pedidoGestor = pedVal.valor;
    const ret = await identificarComCliente(env, u, await buscarCilindro(env, b.cilindro_retorno || b.volta), b.cliente_id);
    const sai = await buscarCilindro(env, b.cilindro_saida || b.sai);
    if (ret.id === sai.id) throw new Erro(400, 'O cilindro que retorna e o cilindro que sai não podem ser o mesmo.');
    const estRet = derivarEstado3D(ret);
    const estSai = derivarEstado3D(sai);
    if (!['no_cliente', 'em_transporte'].includes(estRet.localizacao)) throw new Erro(400, `O cilindro de retorno ${ret.codigo} precisa estar no cliente ou em retirada.`);
    if (!['na_play', 'em_transporte'].includes(estSai.localizacao)) throw new Erro(400, `O cilindro de saída ${sai.codigo} precisa estar na Play ou em transporte.`);
    if (estSai.localizacao === 'em_transporte' && estSai.situacao_com === 'aguardando_retirada') {
      throw new Erro(400, `O cilindro de saída ${sai.codigo} está em retorno e precisa passar por recebimento na Play antes de sair.`);
    }
    if (sai.propriedade === 'play' ? estSai.condicao_op !== 'cheio' : !['cheio', 'parcial'].includes(estSai.condicao_op)) {
      throw new Erro(400, `O cilindro de saída ${sai.codigo} está "${LABELS_CONDICAO[estSai.condicao_op]}" e não pode sair para entrega (apenas cilindros cheios).`);
    }
    if (situacaoTeste(sai.validade_teste, hoje) === 'vencido') throw new Erro(400, `Cilindro ${sai.codigo} com teste hidrostático vencido.`);

    const kAberto = await env.DB.prepare(`SELECT * FROM comodatos WHERE cilindro_id = ? AND status = 'aberto'`).bind(ret.id).first();
    const clienteRealRet = ret.cliente_id || kAberto?.cliente_id || null;
    const clienteId = b.cliente_id ? Number(b.cliente_id) : clienteRealRet;
    if (!clienteId || (clienteRealRet && Number(clienteRealRet) !== Number(clienteId))) {
      throw new Erro(400, `O cilindro ${ret.codigo} está sob custódia de outro cliente.`);
    }
    const cliente = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(clienteId).first();
    if (!cliente) throw new Erro(400, 'Cliente não encontrado.');
    if (sai.propriedade !== 'play' && sai.dono_cliente_id && Number(sai.dono_cliente_id) !== Number(cliente.id)) {
      throw new Erro(400, `O cilindro ${sai.codigo} pertence a outro cliente e só pode ser entregue ao próprio dono.`);
    }
    if (sai.propriedade === 'play' && !validarCpfCnpj(cliente.documento)) {
      throw new Erro(400, `O cliente "${cliente.nome}" não possui CPF/CNPJ válido cadastrado. Atualize o documento do cliente antes de liberar a saída do cilindro.`);
    }
    const ctrAssinadoSai = sai.propriedade === 'play'
      ? await Ctr.buscarContratoAssinadoCliente(env, cliente.id, b.contrato_id || null, sai.id, hoje)
      : null;
    if (sai.propriedade === 'play' && !ctrAssinadoSai) {
      throw new Erro(400, `Cilindro não pode sair na troca sem contrato assinado que cite o ${sai.codigo}.`);
    }

    // Na rua o motorista não mede: o cilindro que volta fica em transporte até o estoque receber, como na retirada.
    const mediuNaPlay = !(!u.gestao && !pode(u, 'operacoes') && ['motorista', 'entrega'].includes(u.funcao));
    const volRet = mediuNaPlay ? (await lerManometro(env, ret, b)).m3 : null;
    const condRet = mediuNaPlay ? condicaoPorVolume(volRet, ret.m3, b.condicao_retorno) : 'parcial';
    const locRet = mediuNaPlay ? 'na_play' : 'em_transporte';
    const volSai = sai.gas_m3 != null && sai.gas_m3 !== '' ? round2(num(sai.gas_m3)) : calcVolumeRef(estSai.condicao_op, sai.m3);
    const sitRet = !mediuNaPlay ? 'aguardando_retirada' : condRet === 'bloqueado_inspecao' || ret.propriedade !== 'play' ? 'sem_vinculo' : 'disponivel';
    const valRet3d = validarEstado3D(locRet, condRet, sitRet);
    if (!valRet3d.ok) throw new Erro(400, valRet3d.erro);

    const sitSai = sai.propriedade !== 'play'
      ? 'sem_vinculo'
      : (b.situacao_com === 'em_locacao' ? 'em_locacao' : 'em_comodato');
    const valSai3d = validarEstado3D('no_cliente', estSai.condicao_op, sitSai, { cliente_id: clienteId });
    if (!valSai3d.ok) throw new Erro(400, valSai3d.erro);

    // B2: saneia eventual comodato órfão aberto no cilindro de saída antes da troca
    if (sai.propriedade === 'play') {
      await encerrarCustodiaAberta(env, u, sai.id, hoje, 'Saneamento automático antes de saída em troca', ctrAssinadoSai?.id);
    }
    const contratoVinculado = sai.propriedade !== 'play'
      ? null
      : (ctrAssinadoSai?.id || (b.contrato_id ? Number(b.contrato_id) : (ret.contrato_ativo_id || (kAberto ? await env.DB.prepare(`SELECT id FROM contratos WHERE comodato_id = ? AND status NOT IN ('arquivado','cancelado') ORDER BY id DESC LIMIT 1`).bind(kAberto.id).first('id') : null))));

    const dias = diasDoContrato(ctrAssinadoSai, hoje, Number.isFinite(parseInt(b.dias_livres, 10)) ? parseInt(b.dias_livres, 10) : num(p.dias_livres || 5));
    const token = tokenAleatorio(16);
    const legRet = paraCamposLegados(locRet, condRet);
    const legSai = paraCamposLegados('no_cliente', estSai.condicao_op);

    const batchOps = [];
    if (kAberto && !mediuNaPlay) {
      batchOps.push(env.DB.prepare(`UPDATE comodatos SET recolhido_em = COALESCE(recolhido_em, ?) WHERE id = ? AND status = 'aberto'`).bind(hoje, kAberto.id));
    } else if (kAberto) {
      batchOps.push(env.DB.prepare(`UPDATE comodatos SET status = 'encerrado', recolhido_em = COALESCE(recolhido_em, ?), devolvido_em = ?, recebido_por = ? WHERE id = ? AND status = 'aberto'`).bind(hoje, hoje, u.id, kAberto.id));
    }
    const idxRetUpd = batchOps.length;
    batchOps.push(
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, localizacao = ?, condicao_op = ?, situacao_com = ?, cliente_id = NULL, contrato_ativo_id = CASE WHEN ? THEN NULL ELSE contrato_ativo_id END, ultima_mov_em = datetime('now')
        WHERE id = ? AND localizacao IN ('no_cliente','em_transporte')`).bind(legRet.local, legRet.gas, volRet, locRet, condRet, sitRet, mediuNaPlay ? 1 : 0, ret.id),
    );
    let idxNovoKom = -1;
    let regimeTroca = cliente.regime_cilindros === 'troca_livre' ? 'troca_livre' : 'comodato';
    if (b.regime === 'troca_livre' && regimeTroca !== 'troca_livre') {
      if (!u.gestao && !opc.prazoAutorizado) {
        await registrar(env, u?.id, 'acesso_negado', 'troca_troca_livre', `Tentativa de liberar troca em troca_livre sem perfil de gestão (${u?.funcao || ''})`);
        throw new Erro(403, 'Somente a gestão pode liberar uma troca em regime de Troca Livre.');
      }
      regimeTroca = 'troca_livre';
    } else if (b.regime === 'comodato') {
      regimeTroca = 'comodato';
    }
    const diariaTroca = regimeTroca === 'troca_livre' ? 0 : num(ctrAssinadoSai?.diaria_atraso ?? p.diaria ?? 30);
    if (sai.propriedade === 'play') {
      idxNovoKom = batchOps.length;
      batchOps.push(
        env.DB.prepare(`INSERT INTO comodatos (cilindro_id, cliente_id, entregue_em, dias_livres, diaria, regime, termo_token, troca_de, entregue_por, obs)
          SELECT ?,?,?,?,?,?,?,?,?,? FROM cilindros WHERE id = ? AND localizacao IN ('na_play','em_transporte')`)
          .bind(sai.id, clienteId, hoje, dias, diariaTroca, regimeTroca, token, kAberto?.id || null, u.id, obs, sai.id),
      );
    }
    const idxSaiUpd = batchOps.length;
    batchOps.push(
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, localizacao = 'no_cliente', condicao_op = ?, situacao_com = ?, cliente_id = ?, contrato_ativo_id = ?, ultima_mov_em = datetime('now')
        WHERE id = ? AND localizacao IN ('na_play','em_transporte')`).bind(legSai.local, legSai.gas, estSai.condicao_op, sitSai, clienteId, contratoVinculado, sai.id),
    );
    const bRes = await env.DB.batch(batchOps);
    if (bRes[idxRetUpd].meta.changes !== 1 || bRes[idxSaiUpd].meta.changes !== 1) {
      throw new Erro(409, 'Um dos cilindros mudou de situação durante a troca. Recarregue e tente novamente.');
    }
    const novoKomId = idxNovoKom >= 0 ? bRes[idxNovoKom].meta.last_row_id : null;

    if (contratoVinculado) {
      await env.DB.batch([
        env.DB.prepare(`UPDATE contrato_cilindros SET papel = 'substituido', devolvido_em = ?, substituido_por = ? WHERE contrato_id = ? AND cilindro_id = ? AND papel = 'ativo'`).bind(hoje, sai.id, contratoVinculado, ret.id),
        env.DB.prepare(`INSERT INTO contrato_cilindros (contrato_id, cilindro_id, papel, obs) SELECT ?1, ?2, 'ativo', ?3 WHERE NOT EXISTS (SELECT 1 FROM contrato_cilindros WHERE contrato_id = ?1 AND cilindro_id = ?2 AND papel = 'ativo')`).bind(contratoVinculado, sai.id, `Substituição patrimonial de ${ret.codigo}`),
        env.DB.prepare(`UPDATE contratos SET comodato_id = COALESCE(comodato_id, ?) WHERE id = ? AND contrato_mae = 0`).bind(novoKomId, contratoVinculado),
        env.DB.prepare(`INSERT INTO contrato_eventos (contrato_id, acao, detalhe, usuario_id) VALUES (?, 'substituicao_troca', ?, ?)`).bind(contratoVinculado, `Troca física: retornou ${ret.codigo} (${mediuNaPlay ? LABELS_CONDICAO[condRet] : 'a medir no estoque'}) e saiu ${sai.codigo}`, u.id),
      ]);
    }

    let osId = b.os_id ? Number(b.os_id) : null;
    if (!osId) {
      const osCriada = await criarOS(env, {
        tipo: 'troca', canal: 'balcao', status: 'concluida', cliente_id: clienteId,
        pedido_gestor: pedidoGestor, aberta_em: tsNow, concluida_em: tsNow, aberta_por: u.id, concluida_por: u.id, obs,
      });
      osId = osCriada.id;
    }

    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (
        idempotency_key, tipo, status, cliente_id, contrato_id, comodato_id,
        cilindro_saida_id, cilindro_retorno_id, capacidade_solicitada, volume_antes, volume_depois, categoria_mov, os_id, pedido_gestor, obs, evidencia, usuario_id, em
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(
      idem, 'troca', 'concluido', clienteId, contratoVinculado, novoKomId,
      sai.id, ret.id, sai.tipo, volSai, volRet, 'fisica', osId, pedidoGestor, obs, ev, u.id, tsNow,
    ).run();

    await env.DB.batch([
      await movSql(env, u, { cilindro_id: ret.id, tipo: 'troca_volta', local_antes: ret.local, local_depois: legRet.local, gas_antes: ret.gas, gas_depois: legRet.gas, cliente_id: clienteId, comodato_id: kAberto?.id || null, obs: obs || (mediuNaPlay ? `Retornou ${LABELS_CONDICAO[condRet]}` : 'Recolhido pelo motorista, a medir') }),
      await movSql(env, u, { cilindro_id: sai.id, tipo: 'troca_saida', local_antes: sai.local, local_depois: legSai.local, gas_antes: sai.gas, gas_depois: legSai.gas, cliente_id: clienteId, comodato_id: novoKomId, obs }),
    ]);
    await registrar(env, u.id, 'mov_troca', `${ret.codigo}->${sai.codigo}`, cliente.nome, {
      antes: { retorno: estRet, saida: estSai },
      depois: { retorno: { localizacao: locRet, condicao_op: condRet }, saida: { localizacao: 'no_cliente', condicao_op: estSai.condicao_op, situacao_com: sitSai }, pedido_gestor: pedidoGestor, os_id: osId },
      motivo: obs,
    });
    const opRow = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first();
    return { operacao: opRow, os_id: osId };
  }

  // 3) RETIRADA / DEVOLUÇÃO DO CLIENTE
  if (tipo === 'retirada' || tipo === 'devolucao') {
    const cil = await identificarComCliente(env, u, await buscarCilindro(env, b.cilindro_retorno || b.cilindro_id || b.codigo), b.cliente_id);
    const est = derivarEstado3D(cil);
    if (!['no_cliente', 'em_transporte'].includes(est.localizacao)) {
      throw new Erro(400, `O cilindro ${cil.codigo} não está em cliente ou transporte (está em: ${LABELS_LOCALIZACAO[est.localizacao]}).`);
    }
    // U2: se o operador informou um cliente no recebimento, não aceita cliente diferente do detentor da custódia
    if (b.cliente_id && cil.cliente_id && Number(b.cliente_id) !== Number(cil.cliente_id)) {
      const cliReal = await env.DB.prepare(`SELECT nome FROM clientes WHERE id = ?`).bind(cil.cliente_id).first('nome');
      throw new Erro(400, `Cliente divergente: o cilindro ${cil.codigo} está sob custódia de "${cliReal || '#' + cil.cliente_id}", não do cliente selecionado.`);
    }
    // Separação de funções (REGRAS.md / GESTAO.md): motorista não mede gás na loja;
    // coleta na rua entra sempre como em_transporte até o Estoque receber e medir o manômetro.
    const somenteMotorista = !u.gestao && !pode(u, 'operacoes') && ['motorista', 'entrega'].includes(u.funcao);
    const concluirNaPlay = somenteMotorista ? false : (b.concluir_recebimento !== false);
    let condRet;
    let volRet;
    let tipoMed = 'manometro';
    if (concluirNaPlay) {
      const leitura = await lerManometro(env, cil, b);
      volRet = leitura.m3;
      condRet = condicaoPorVolume(volRet, cil.m3, b.condicao_op);
      tipoMed = leitura.aferido ? 'manometro' : 'nao_aferido';
    } else {
      // Motorista recolheu na rua: fica em transporte até o estoque receber e medir.
      volRet = null;
      condRet = 'parcial';
      tipoMed = 'nao_aferido';
    }
    const locDest = concluirNaPlay ? 'na_play' : 'em_transporte';
    const sitDest = concluirNaPlay && condRet !== 'bloqueado_inspecao' && cil.propriedade === 'play' ? 'disponivel' : (concluirNaPlay ? 'sem_vinculo' : 'aguardando_retirada');
    const val3d = validarEstado3D(locDest, condRet, sitDest);
    if (!val3d.ok) throw new Erro(400, val3d.erro);

    const leg = paraCamposLegados(locDest, condRet);
    const kAberto = await env.DB.prepare(`SELECT * FROM comodatos WHERE cilindro_id = ? AND status = 'aberto'`).bind(cil.id).first();
    const clienteId = cil.cliente_id || kAberto?.cliente_id || null;
    const ops = [];
    if (concluirNaPlay && kAberto) {
      ops.push(env.DB.prepare(`UPDATE comodatos SET status = 'encerrado', recolhido_em = COALESCE(recolhido_em, ?), devolvido_em = ?, recebido_por = ? WHERE id = ? AND status = 'aberto'`).bind(hoje, hoje, u.id, kAberto.id));
    } else if (!concluirNaPlay && kAberto) {
      ops.push(env.DB.prepare(`UPDATE comodatos SET recolhido_em = COALESCE(recolhido_em, ?) WHERE id = ? AND status = 'aberto'`).bind(hoje, kAberto.id));
    }
    ops.push(
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, gas_aferido_em = CASE WHEN ? IS NOT NULL THEN datetime('now') ELSE NULL END, localizacao = ?, condicao_op = ?, situacao_com = ?, cliente_id = NULL, contrato_ativo_id = CASE WHEN ? THEN NULL ELSE contrato_ativo_id END, ultima_mov_em = datetime('now') WHERE id = ?`)
        .bind(leg.local, leg.gas, volRet, volRet, locDest, condRet, sitDest, concluirNaPlay ? 1 : 0, cil.id),
    );
    await env.DB.batch(ops);

    if (concluirNaPlay && cil.contrato_ativo_id) {
      await env.DB.prepare(`UPDATE contrato_cilindros SET papel = 'devolvido', devolvido_em = ? WHERE contrato_id = ? AND cilindro_id = ? AND papel = 'ativo'`).bind(hoje, cil.contrato_ativo_id, cil.id).run();
      const restam = await env.DB.prepare(`SELECT count(*) n FROM contrato_cilindros WHERE contrato_id = ? AND papel = 'ativo'`).bind(cil.contrato_ativo_id).first('n');
      if (restam === 0 && kAberto) {
        await Ctr.arquivarPorComodato(env, u, kAberto.id, hoje, obs || 'Devolução concluída').catch(() => {});
      }
    }

    let osId = b.os_id ? Number(b.os_id) : null;
    if (!osId && est.localizacao === 'em_transporte' && est.situacao_com === 'aguardando_retirada') {
      // Medição pelo estoque de cilindro recolhido pelo motorista pertence à mesma OS da recolha
      const opAnterior = await env.DB.prepare(`
        SELECT os_id FROM cilindro_operacoes
        WHERE cilindro_retorno_id = ? AND tipo IN ('retirada','devolucao') AND os_id IS NOT NULL
        ORDER BY id DESC LIMIT 1
      `).bind(cil.id).first();
      if (opAnterior?.os_id) osId = opAnterior.os_id;
    }
    if (!osId) {
      const osCriada = await criarOS(env, {
        tipo: 'retirada', canal: 'balcao', status: 'concluida', cliente_id: clienteId,
        aberta_em: tsNow, concluida_em: tsNow, aberta_por: u.id, concluida_por: u.id, obs,
      });
      osId = osCriada.id;
    }

    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cliente_id, contrato_id, comodato_id, cilindro_retorno_id, volume_depois, tipo_medicao, os_id, obs, evidencia, usuario_id, em)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(idem, tipo, concluirNaPlay ? 'concluido' : 'em_rota', clienteId, cil.contrato_ativo_id || null, kAberto?.id || null, cil.id, volRet, tipoMed, osId, obs || (b.motivo ? `Não medido: ${b.motivo}` : null), ev, u.id, tsNow).run();

    await env.DB.batch([await movSql(env, u, { cilindro_id: cil.id, tipo, local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, cliente_id: clienteId, comodato_id: kAberto?.id || null, obs: obs || LABELS_CONDICAO[condRet] })]);
    await registrar(env, u.id, `mov_${tipo}`, cil.codigo, LABELS_CONDICAO[condRet], { antes: est, depois: { localizacao: locDest, condicao_op: condRet, situacao_com: sitDest, os_id: osId }, motivo: obs });
    const opRow = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first();
    return { operacao: opRow, os_id: osId };
  }

  if (tipo === 'recebimento') {
    const cil = await buscarCilindro(env, b.cilindro_destino || b.cilindro_id || b.codigo || b.cilindro_retorno);
    const est = derivarEstado3D(cil);
    if (est.condicao_op === 'baixado') throw new Erro(400, `O cilindro ${cil.codigo} está baixado e não pode ser recebido.`);
    if (est.localizacao === 'no_fornecedor') {
      throw new Erro(400, `O cilindro ${cil.codigo} está no fornecedor. Registre o retorno do fornecedor informando o nº da Nota Fiscal.`);
    }
    const leitura = await lerManometro(env, cil, b);
    const vol = leitura.m3;
    const cond = condicaoPorVolume(vol, cil.m3, b.condicao_op);
    if ((est.condicao_op === 'extraviado' || est.localizacao === 'desconhecida') && cond === 'cheio' && !b.cilindro_origem) {
      if (!u.gestao || String(b.motivo || b.obs || '').trim().length < 4) {
        await registrar(env, u?.id, 'acesso_negado', `recebimento ${cil.codigo}`, 'Tentativa de localizar cilindro extraviado como cheio sem origem ou gestão');
        throw new Erro(403, 'Localizar cilindro como cheio exige cilindro de origem ou autorização da gestão com motivo.');
      }
    }
    // Auditoria 06/12: gás não aparece do nada em cilindro que já estava na Play (+0,2 m³ tolerância)
    if (est.localizacao === 'na_play' && vol != null && !b.cilindro_origem) {
      const volAntes = cil.gas_m3 != null && cil.gas_m3 !== '' ? num(cil.gas_m3) : (est.condicao_op === 'vazio' || est.condicao_op === 'aguardando_envase' ? 0 : calcVolumeRef(est.condicao_op, cil.m3));
      if (vol > round2(volAntes + 0.2)) {
        if (!u.gestao || String(b.motivo || b.obs || '').trim().length < 4) {
          await registrar(env, u?.id, 'acesso_negado', `recebimento ${cil.codigo}`, `Tentativa de aumentar gás na Play (${volAntes} -> ${vol} m³) sem origem`);
          throw new Erro(403, `Gás não pode aparecer sem origem: ${cil.codigo} já estava na Play com ${volAntes} m³ (informado ${vol} m³). Use enchimento com cilindro de origem ou autorização da gestão com motivo.`);
        }
      }
    }
    const sit = ['cheio', 'parcial', 'vazio', 'aguardando_envase'].includes(cond) && cil.propriedade === 'play' ? 'disponivel' : 'sem_vinculo';
    const val3d = validarEstado3D('na_play', cond, sit);
    if (!val3d.ok) throw new Erro(400, val3d.erro);
    const leg = paraCamposLegados('na_play', cond);
    const locInformada = limpo(b.localizacao_real);
    const obsFinal = obs || (leitura.motivo ? `Não medido: ${leitura.motivo}` : `${LABELS_CONDICAO[cond]}${locInformada ? ' · ' + locInformada : ''}`);
    await encerrarCustodiaAberta(env, u, cil.id, hoje, `Recebimento na Play: ${obsFinal}`);
    await env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, gas_aferido_em = CASE WHEN ? IS NOT NULL THEN datetime('now') ELSE NULL END, ultima_localizacao = COALESCE(?, ultima_localizacao), localizacao = 'na_play', condicao_op = ?, situacao_com = ?, cliente_id = NULL, contrato_ativo_id = NULL, ultima_mov_em = datetime('now') WHERE id = ?`)
      .bind(leg.local, leg.gas, vol, vol, locInformada, cond, sit, cil.id).run();
    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cilindro_destino_id, volume_depois, tipo_medicao, obs, usuario_id, em)
      VALUES (?,?,?,?,?,?,?,?,?)
    `).bind(idem, tipo, 'concluido', cil.id, vol, leitura.aferido ? 'manometro' : 'nao_aferido', obsFinal, u.id, tsNow).run();
    await env.DB.batch([await movSql(env, u, { cilindro_id: cil.id, tipo, local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, obs: obsFinal })]);
    await registrar(env, u.id, `mov_${tipo}`, cil.codigo, LABELS_CONDICAO[cond], { antes: est, depois: { localizacao: 'na_play', condicao_op: cond, situacao_com: sit, gas_m3: vol }, motivo: obsFinal });
    const opRow = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first();
    return { operacao: opRow };
  }

  // 4B) ENCHIMENTO NA PLAY: sempre a partir de um cilindro de origem (REGRAS.md, regra 4)
  if (tipo === 'preparacao') {
    const dest = await buscarCilindro(env, b.cilindro_destino || b.cilindro_id || b.codigo);
    if (!b.cilindro_origem) throw new Erro(400, 'Informe de qual cilindro saiu o gás (cilindro de origem) e as leituras do manômetro.');
    const orig = await buscarCilindro(env, b.cilindro_origem);
    if (orig.id === dest.id) throw new Erro(400, 'Origem e destino não podem ser o mesmo cilindro.');
    const estD = derivarEstado3D(dest);
    const estO = derivarEstado3D(orig);
    if (estD.localizacao !== 'na_play') throw new Erro(400, `O cilindro ${dest.codigo} precisa estar na Play para ser enchido.`);
    if (estO.localizacao !== 'na_play') throw new Erro(400, `O cilindro de origem ${orig.codigo} precisa estar na Play.`);
    if (['baixado', 'inapto', 'bloqueado_inspecao', 'em_manutencao'].includes(estD.condicao_op)) {
      throw new Erro(400, `O cilindro ${dest.codigo} está "${LABELS_CONDICAO[estD.condicao_op]}" e não pode ser enchido.`);
    }
    if (['baixado', 'inapto', 'bloqueado_inspecao', 'em_manutencao'].includes(estO.condicao_op)) {
      throw new Erro(400, `O cilindro de origem ${orig.codigo} está "${LABELS_CONDICAO[estO.condicao_op]}" e não pode fornecer gás.`);
    }
    if (estO.situacao_com === 'uso_interno' || estD.situacao_com === 'uso_interno') {
      throw new Erro(400, 'Encerre o uso interno antes de realizar enchimento.');
    }
    if (orig.propriedade !== 'play') {
      throw new Erro(400, `O cilindro ${orig.codigo} pertence a cliente/terceiro e não pode ser usado como origem de gás.`);
    }
    if (situacaoTeste(dest.validade_teste, hoje) === 'vencido') throw new Erro(400, 'Teste hidrostático vencido: bloqueado até inspeção.');
    const origAntes = (await lerManometro(env, orig, b, 'bar_origem_antes')).m3;
    const origDepois = (await lerManometro(env, orig, b, 'bar_origem_depois')).m3;
    if (origDepois > origAntes) throw new Erro(400, 'A leitura da origem depois do enchimento não pode ser maior que a de antes.');
    if (orig.gas_m3 != null && orig.gas_m3 !== '' && origAntes > round2(num(orig.gas_m3) + 0.25)) {
      throw new Erro(400, `Leitura inicial da origem (${origAntes} m³) supera o saldo aferido em ${orig.codigo} (${num(orig.gas_m3)} m³). Confira o manômetro ou registre a entrada correta.`);
    }
    const destAntes = num(dest.gas_m3);
    const destDepois = (await lerManometro(env, dest, b, 'bar')).m3;
    const saiu = round2(origAntes - origDepois);
    const entrou = round2(Math.max(0, destDepois - destAntes));
    if (entrou > round2(saiu + 0.05)) {
      throw new Erro(400, `Leitura inconsistente: o gás que entrou no destino (${entrou} m³) é maior que o que saiu da origem (${saiu} m³), gerando perda negativa.`);
    }
    const perda = round2(Math.max(0, saiu - entrou));
    const condD = condicaoPorVolume(destDepois, dest.m3);
    const condO = condicaoPorVolume(origDepois, orig.m3);
    const sitD = dest.propriedade === 'play' ? 'disponivel' : 'sem_vinculo';
    const sitO = orig.propriedade === 'play' ? 'disponivel' : 'sem_vinculo';
    for (const [l, c, si] of [['na_play', condD, sitD], ['na_play', condO, sitO]]) {
      const v = validarEstado3D(l, c, si);
      if (!v.ok) throw new Erro(400, v.erro);
    }
    const legD = paraCamposLegados('na_play', condD);
    const legO = paraCamposLegados('na_play', condO);
    await env.DB.batch([
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, gas_aferido_em = datetime('now'), condicao_op = ?, situacao_com = ?, ultima_mov_em = datetime('now') WHERE id = ?`)
        .bind(legD.local, legD.gas, destDepois, condD, sitD, dest.id),
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, gas_aferido_em = datetime('now'), condicao_op = ?, situacao_com = ?, ultima_mov_em = datetime('now') WHERE id = ?`)
        .bind(legO.local, legO.gas, origDepois, condO, sitO, orig.id),
    ]);
    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cilindro_origem_id, cilindro_destino_id, volume_antes, volume_depois, volume_transferido, perda_m3, tipo_medicao, obs, usuario_id, em)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(idem, 'preparacao', 'concluido', orig.id, dest.id, destAntes, destDepois, entrou, perda, 'manometro', obs, u.id, tsNow).run();
    await env.DB.batch([
      await movSql(env, u, { cilindro_id: dest.id, tipo: 'envase', local_antes: dest.local, local_depois: legD.local, gas_antes: dest.gas, gas_depois: legD.gas, obs: `Enchido de ${orig.codigo}: +${entrou} m³ (perda ${perda} m³)` }),
      await movSql(env, u, { cilindro_id: orig.id, tipo: 'origem_envase', local_antes: orig.local, local_depois: legO.local, gas_antes: orig.gas, gas_depois: legO.gas, obs: `Encheu ${dest.codigo}: -${saiu} m³` }),
    ]);
    await registrar(env, u.id, 'mov_preparacao', `${orig.codigo}->${dest.codigo}`, `saiu ${saiu} · entrou ${entrou} · perda ${perda} m³`);
    const opRow = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first();
    return { operacao: opRow };
  }

  // 4C) RETORNO / ENTRADA DO FORNECEDOR (exige nº da nota fiscal + leitura do manômetro + custo por m³)
  if (tipo === 'retorno_fornecedor') {
    const cil = await buscarCilindro(env, b.cilindro_destino || b.cilindro_id || b.codigo || b.cilindro_retorno);
    const est = derivarEstado3D(cil);
    if (est.condicao_op === 'baixado') throw new Erro(400, `O cilindro ${cil.codigo} está baixado e não pode retornar do fornecedor.`);
    if (est.localizacao === 'no_cliente') {
      throw new Erro(400, `O cilindro ${cil.codigo} está com cliente e não pode dar entrada como retorno do fornecedor. Registre a devolução primeiro.`);
    }
    const nota = limpo(b.nota);
    if (!nota) throw new Erro(400, 'Informe o nº da nota fiscal do fornecedor.');
    const fornecedor = limpo(b.fornecedor);
    const precoM3 = (u?.gestao && num(b.custo_m3) > 0) ? num(b.custo_m3) : (num(p.custo_m3) || 165);
    const leitura = await lerManometro(env, cil, b);
    const vol = leitura.m3;
    const cond = condicaoPorVolume(vol, cil.m3, b.condicao_op);
    const sit = ['cheio', 'parcial', 'vazio', 'aguardando_envase'].includes(cond) && cil.propriedade === 'play' ? 'disponivel' : 'sem_vinculo';
    const val3d = validarEstado3D('na_play', cond, sit);
    if (!val3d.ok) throw new Erro(400, val3d.erro);
    const leg = paraCamposLegados('na_play', cond);
    await env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, gas_aferido_em = CASE WHEN ? IS NOT NULL THEN datetime('now') ELSE NULL END, localizacao = 'na_play', condicao_op = ?, situacao_com = ?, cliente_id = NULL, contrato_ativo_id = NULL, ultima_mov_em = datetime('now') WHERE id = ?`)
      .bind(leg.local, leg.gas, vol, vol, cond, sit, cil.id).run();
    const obsFinal = obs || `${fornecedor ? fornecedor + ' · ' : ''}NF ${nota} · ${LABELS_CONDICAO[cond]}`;
    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cilindro_destino_id, volume_depois, preco_m3, nota, fornecedor, tipo_medicao, obs, usuario_id, em)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(idem, 'retorno_fornecedor', 'concluido', cil.id, vol, precoM3, nota, fornecedor, leitura.aferido ? 'manometro' : 'nao_aferido', obsFinal, u.id, tsNow).run();
    await env.DB.batch([await movSql(env, u, { cilindro_id: cil.id, tipo: 'retorno_fornecedor', local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, obs: obsFinal })]);
    await registrar(env, u.id, 'mov_retorno_fornecedor', cil.codigo, `${fornecedor || 'Fornecedor'} · ${nota} · ${vol ?? 0} m³ (R$ ${precoM3}/m³)`, { antes: est, depois: { localizacao: 'na_play', condicao_op: cond, gas_m3: vol, nota, fornecedor, preco_m3: precoM3 }, motivo: obsFinal });
    const opRow = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first();
    return { operacao: opRow };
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
    const opRow = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first();
    return { operacao: opRow };
  }

  // 6) MANUTENÇÃO / INSPEÇÃO (Teste Hidrostático, Válvula, Pintura, Visual)
  if (tipo === 'manutencao' || tipo === 'inspecao') {
    const cil = await buscarCilindro(env, b.cilindro_id || b.codigo);
    const est = derivarEstado3D(cil);
    if (est.condicao_op === 'baixado') throw new Erro(400, `O cilindro ${cil.codigo} já está baixado.`);
    if (!['na_play', 'em_manutencao'].includes(est.localizacao)) {
      throw new Erro(400, `O cilindro ${cil.codigo} está em "${LABELS_LOCALIZACAO[est.localizacao]}". Precisa estar na Play ou em manutenção.`);
    }
    const resultado = b.resultado || (tipo === 'manutencao' ? 'em_andamento' : 'aprovado');
    let locNova = est.localizacao;
    let condNova = est.condicao_op;
    let sitNova = est.situacao_com;
    let gasNovo = cil.gas_m3;
    if (tipo === 'manutencao' && resultado === 'em_andamento') {
      locNova = 'em_manutencao'; condNova = 'em_manutencao'; sitNova = 'sem_vinculo';
    } else if (resultado === 'reprovado') {
      locNova = 'na_play'; condNova = 'inapto'; sitNova = 'sem_vinculo';
    } else if (resultado === 'aprovado') {
      locNova = 'na_play';
      const gasAtual = cil.gas_m3 != null && cil.gas_m3 !== '' ? num(cil.gas_m3) : 0;
      if (b.condicao_op === 'cheio' && gasAtual < num(cil.m3) * 0.95) {
        throw new Erro(400, 'Aprovação de inspeção não cria gás. Registre como vazio e faça enchimento com origem ou nota fiscal.');
      }
      condNova = ['cheio', 'parcial', 'vazio'].includes(b.condicao_op) ? b.condicao_op : (gasAtual > 0.01 ? (gasAtual >= num(cil.m3) * 0.95 ? 'cheio' : 'parcial') : 'vazio');
      if (condNova === 'vazio') gasNovo = 0;
      sitNova = cil.propriedade === 'play' ? 'disponivel' : 'sem_vinculo';
    }
    const leg = paraCamposLegados(locNova, condNova);
    const novaVal = limpo(b.validade_nova);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO cilindro_inspecoes (cilindro_id, tipo, data_realizacao, validade_nova, fornecedor, custo, resultado, obs, usuario_id) VALUES (?,?,?,?,?,?,?,?,?)`)
        .bind(cil.id, b.subtipo || (tipo === 'inspecao' ? 'hidrostatico' : 'manutencao'), hoje, novaVal, limpo(b.fornecedor), 0, resultado, obs, u.id),
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, localizacao = ?, condicao_op = ?, situacao_com = ?, ultima_inspecao = ?, validade_teste = COALESCE(?, validade_teste), condicao_fisica = COALESCE(?, condicao_fisica), ultima_mov_em = datetime('now') WHERE id = ?`)
        .bind(leg.local, leg.gas, gasNovo, locNova, condNova, sitNova, hoje, novaVal, limpo(b.condicao_fisica), cil.id),
      await movSql(env, u, { cilindro_id: cil.id, tipo, local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, obs: obs || `${tipo}: ${resultado}${novaVal ? ` (val. ${novaVal})` : ''}` }),
    ]);
    const rOp = await env.DB.prepare(`INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cilindro_destino_id, obs, usuario_id, em) VALUES (?,?,?,?,?,?,?)`).bind(idem, tipo, 'concluido', cil.id, obs || resultado, u.id, tsNow).run();
    await registrar(env, u.id, `mov_${tipo}`, cil.codigo, resultado, { antes: est, depois: { localizacao: locNova, condicao_op: condNova, validade_teste: novaVal || cil.validade_teste }, motivo: obs });
    const opRow = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first();
    return { operacao: opRow };
  }

  // 7) EXTRAVIO (Registro formal de cilindro extraviado com rastreabilidade do último responsável)
  if (tipo === 'extravio') {
    const cil = await buscarCilindro(env, b.cilindro_id || b.codigo);
    const est = derivarEstado3D(cil);
    if (!obs || obs.length < 4) throw new Erro(400, 'Descreva o ocorrido (mínimo 4 caracteres) para registrar o extravio.');
    const leg = paraCamposLegados('desconhecida', 'extraviado');
    const cliResp = cil.cliente_id || (b.cliente_id ? Number(b.cliente_id) : null);
    const ultLoc = limpo(b.ultima_localizacao) || LABELS_LOCALIZACAO[est.localizacao] || 'Play';

    await encerrarCustodiaAberta(env, u, cil.id, hoje, `Extravio registrado: ${obs}`);
    await env.DB.batch([
      env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = NULL, gas_aferido_em = NULL, ultima_localizacao = ?, localizacao = 'desconhecida', condicao_op = 'extraviado', situacao_com = 'sem_vinculo', cliente_id = NULL, contrato_ativo_id = NULL, ultima_mov_em = datetime('now') WHERE id = ?`)
        .bind(leg.local, leg.gas, ultLoc, cil.id),
      await movSql(env, u, { cilindro_id: cil.id, tipo: 'extravio', local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, cliente_id: cliResp, obs }),
    ]);
    const rOp = await env.DB.prepare(`INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cliente_id, contrato_id, cilindro_destino_id, obs, usuario_id, em) VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(idem, 'extravio', 'concluido', cliResp, cil.contrato_ativo_id || null, cil.id, obs, u.id, tsNow).run();
    await registrar(env, u.id, 'mov_extravio', cil.codigo, obs, {
      antes: { ...est, cliente_id: cil.cliente_id }, depois: { localizacao: 'desconhecida', condicao_op: 'extraviado', situacao_com: 'sem_vinculo' }, motivo: obs,
    });
    const opRow = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first();
    return { operacao: opRow };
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
    const volNovo = b.gas_m3 !== undefined && b.gas_m3 !== null && b.gas_m3 !== ''
      ? round2(Math.min(num(cil.m3), Math.max(0, num(b.gas_m3))))
      : calcVolumeRef(condNova, cil.m3);
    const leg = paraCamposLegados(locNova, condNova);

    if (locNova !== 'no_cliente') {
      await encerrarCustodiaAberta(env, u, cil.id, hoje, `${tipo === 'baixa' ? 'Baixa patrimonial' : 'Ajuste de inventário'}: ${obs}`);
    }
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
    const opRow = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first();
    return { operacao: opRow };
  }

  // 8.5) USO INTERNO (LOJA / DECORAÇÃO — sem pedido comercial nem contrato fictício)
  if (tipo === 'uso_interno') {
    const cil = await buscarCilindro(env, b.cilindro_id || b.codigo || b.cilindro_destino);
    const est = derivarEstado3D(cil);
    if (cil.propriedade !== 'play') throw new Erro(400, `O cilindro ${cil.codigo} pertence a cliente/terceiro e não pode ser usado em uso interno da loja.`);
    if (est.localizacao !== 'na_play') throw new Erro(400, `O cilindro ${cil.codigo} precisa estar fisicamente na Play para uso interno.`);
    if (!['cheio', 'parcial'].includes(est.condicao_op)) throw new Erro(400, `O cilindro ${cil.codigo} está "${LABELS_CONDICAO[est.condicao_op]}". Selecione um cilindro com gás.`);
    if (est.situacao_com === 'uso_interno') throw new Erro(400, `O cilindro ${cil.codigo} já está em uso interno.`);
    const finalidade = limpo(b.finalidade) || obs || 'Decoração / Uso interno Play Balão';
    const gasAtual = cil.gas_m3 != null && cil.gas_m3 !== '' ? round2(num(cil.gas_m3)) : calcVolumeRef(est.condicao_op, cil.m3);
    const volAntes = b.gas_antes != null && b.gas_antes !== ''
      ? round2(Math.min(num(cil.m3), Math.max(0, num(b.gas_antes))))
      : gasAtual;
    if (cil.gas_m3 != null && cil.gas_m3 !== '' && volAntes > round2(gasAtual + 0.05)) {
      throw new Erro(400, `O gás inicial informado (${volAntes} m³) não pode ser maior que o gás aferido no cilindro (${gasAtual} m³).`);
    }

    // Se o usuário já informou volume final no mesmo lançamento (registro direto concluído), já retorna ao ciclo!
    const encerrarJa = b.encerrar_imediatamente === true || (b.gas_depois != null && b.gas_depois !== '');
    if (encerrarJa) {
      const volDepois = round2(Math.min(volAntes, Math.max(0, num(b.gas_depois))));
      const consumo = round2(Math.max(0, volAntes - volDepois));
      const condFinal = volDepois <= 0.01 ? 'vazio' : (volDepois >= num(cil.m3) * 0.98 ? 'cheio' : 'parcial');
      const leg = paraCamposLegados('na_play', condFinal);
      await env.DB.batch([
        env.DB.prepare(`UPDATE cilindros SET local=?, gas=?, gas_m3=?, gas_aferido_em=datetime('now'), localizacao='na_play', condicao_op=?, situacao_com='disponivel', ultima_mov_em=datetime('now') WHERE id=?`)
          .bind(leg.local, leg.gas, volDepois, condFinal, cil.id),
        await movSql(env, u, { cilindro_id: cil.id, tipo: 'uso_interno', local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, obs: `${finalidade} (consumo: ${consumo} m³)` }),
      ]);
      const rOp = await env.DB.prepare(`
        INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cilindro_destino_id, volume_antes, volume_depois, volume_transferido, categoria_mov, destino_uso, obs, evidencia, usuario_id, em)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).bind(idem, 'uso_interno', 'concluido', cil.id, volAntes, volDepois, consumo, 'fisica', 'loja_decoracao', finalidade, limpo(b.responsavel) || u.nome, u.id, tsNow).run();
      await registrar(env, u.id, 'mov_uso_interno', cil.codigo, `${finalidade} · -${consumo} m³`, { antes: { ...est, gas_m3: volAntes }, depois: { localizacao: 'na_play', condicao_op: condFinal, gas_m3: volDepois }, motivo: finalidade });
      return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first(), consumo_m3: consumo };
    }

    await env.DB.batch([
      env.DB.prepare(`UPDATE cilindros SET gas_m3=?, gas_aferido_em=datetime('now'), localizacao='na_play', situacao_com='uso_interno', ultima_mov_em=datetime('now') WHERE id=?`).bind(volAntes, cil.id),
      await movSql(env, u, { cilindro_id: cil.id, tipo: 'uso_interno', local_antes: cil.local, local_depois: 'loja', gas_antes: cil.gas, gas_depois: cil.gas, obs: `Início uso interno: ${finalidade}` }),
    ]);
    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cilindro_destino_id, volume_antes, categoria_mov, destino_uso, obs, evidencia, usuario_id, em)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
    `).bind(idem, 'uso_interno', 'em_andamento', cil.id, volAntes, 'fisica', 'loja_decoracao', finalidade, limpo(b.responsavel) || u.nome, u.id, tsNow).run();
    await registrar(env, u.id, 'mov_uso_interno', cil.codigo, `Iniciado: ${finalidade}`, { antes: est, depois: { localizacao: 'na_play', situacao_com: 'uso_interno', gas_m3: volAntes }, motivo: finalidade });
    const opRow = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first();
    return { operacao: opRow };
  }

  if (tipo === 'encerrar_uso_interno') {
    const cil = await buscarCilindro(env, b.cilindro_id || b.codigo || b.cilindro_destino);
    const est = derivarEstado3D(cil);
    if (est.situacao_com !== 'uso_interno') throw new Erro(400, `O cilindro ${cil.codigo} não está em uso interno.`);
    const volAntes = cil.gas_m3 != null && cil.gas_m3 !== '' ? round2(num(cil.gas_m3)) : calcVolumeRef(est.condicao_op, cil.m3);
    const condInf = ['vazio', 'parcial', 'cheio', 'bloqueado_inspecao'].includes(b.condicao_op) ? b.condicao_op : 'vazio';
    const volDepoisRaw = condInf === 'vazio' || condInf === 'bloqueado_inspecao'
      ? 0
      : (b.gas_depois != null && b.gas_depois !== '' ? round2(Math.max(0, num(b.gas_depois))) : calcVolumeRef(condInf, cil.m3));
    if (volDepoisRaw > round2(volAntes + 0.05)) {
      throw new Erro(400, `O gás restante (${volDepoisRaw} m³) não pode ser maior que o gás antes do uso interno (${volAntes} m³).`);
    }
    const volDepois = round2(Math.min(volAntes, volDepoisRaw));
    const consumo = round2(Math.max(0, volAntes - volDepois));
    const sitFinal = condInf === 'bloqueado_inspecao' || cil.propriedade !== 'play' ? 'sem_vinculo' : 'disponivel';
    const leg = paraCamposLegados('na_play', condInf);
    await env.DB.batch([
      env.DB.prepare(`UPDATE cilindros SET local=?, gas=?, gas_m3=?, gas_aferido_em=datetime('now'), localizacao='na_play', condicao_op=?, situacao_com=?, ultima_mov_em=datetime('now') WHERE id=?`)
        .bind(leg.local, leg.gas, volDepois, condInf, sitFinal, cil.id),
      env.DB.prepare(`UPDATE cilindro_operacoes SET status='concluido' WHERE tipo='uso_interno' AND status='em_andamento' AND cilindro_destino_id=?`).bind(cil.id),
      await movSql(env, u, { cilindro_id: cil.id, tipo: 'encerrar_uso_interno', local_antes: cil.local, local_depois: leg.local, gas_antes: cil.gas, gas_depois: leg.gas, obs: obs || `Fim uso interno (consumo: ${consumo} m³)` }),
    ]);
    const rOp = await env.DB.prepare(`
      INSERT INTO cilindro_operacoes (idempotency_key, tipo, status, cilindro_destino_id, volume_antes, volume_depois, volume_transferido, categoria_mov, destino_uso, obs, evidencia, usuario_id, em)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(idem, 'encerrar_uso_interno', 'concluido', cil.id, volAntes, volDepois, consumo, 'fisica', 'loja_decoracao', obs || 'Retorno de uso interno', u.nome, u.id, tsNow).run();
    await registrar(env, u.id, 'mov_encerrar_uso_interno', cil.codigo, `Consumo ${consumo} m³ · restou ${volDepois} m³`, { antes: { ...est, gas_m3: volAntes }, depois: { localizacao: 'na_play', condicao_op: condInf, gas_m3: volDepois }, motivo: obs });
    return { operacao: await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(rOp.meta.last_row_id).first(), consumo_m3: consumo };
  }

  throw new Erro(400, 'Tipo de movimentação não suportado.');
}

// ESTORNO AUDITÁVEL (movimentações concluídas nunca são apagadas; corrigem-se via estorno)
export async function estornarOperacao(env, u, opId, b = {}) {
  if (!pode(u, 'estorno') && !u.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `estorno #${opId}`, `Tentativa de estorno sem permissão de gestão (${u?.funcao || ''})`);
    throw new Erro(403, 'Somente Gestor ou Administrador pode estornar movimentações.');
  }
  const motivo = String(b.motivo || '').trim();
  if (motivo.length < 4) throw new Erro(400, 'Informe o motivo do estorno (mínimo 4 caracteres).');
  const op = await env.DB.prepare(`SELECT * FROM cilindro_operacoes WHERE id = ?`).bind(opId).first();
  if (!op) throw new Erro(404, 'Movimentação não encontrada.');
  if (op.tipo === 'estorno' || op.status === 'cancelado') throw new Erro(409, 'Esta movimentação já foi estornada ou cancelada.');
  const jaEst = await env.DB.prepare(`SELECT id FROM cilindro_operacoes WHERE estorno_de = ?`).bind(op.id).first();
  if (jaEst) throw new Erro(409, 'Esta movimentação já possui um estorno registrado.');

  const batchOps = [
    env.DB.prepare(`UPDATE cilindro_operacoes SET status = 'cancelado' WHERE id = ?`).bind(op.id),
    env.DB.prepare(`INSERT INTO cilindro_operacoes (tipo, status, cliente_id, contrato_id, cilindro_origem_id, cilindro_destino_id, cilindro_saida_id, cilindro_retorno_id, estorno_de, obs, usuario_id) VALUES ('estorno','concluido',?,?,?,?,?,?,?,?,?)`)
      .bind(op.cliente_id, op.contrato_id, op.cilindro_origem_id, op.cilindro_destino_id, op.cilindro_saida_id, op.cilindro_retorno_id, op.id, `Estorno #${op.id}: ${motivo}`, u.id),
  ];

  if (op.tipo === 'entrega' && op.cilindro_saida_id) {
    const cSai = await env.DB.prepare(`SELECT id, propriedade, localizacao, cliente_id FROM cilindros WHERE id = ?`).bind(op.cilindro_saida_id).first();
    if (cSai && cSai.localizacao === 'no_cliente' && op.cliente_id && Number(cSai.cliente_id) !== Number(op.cliente_id)) {
      throw new Erro(409, 'Não é possível estornar esta entrega porque o cilindro já está sob custódia de outro cliente.');
    }
    await encerrarCustodiaAberta(env, u, op.cilindro_saida_id, hojeBR(), `Estorno entrega #${op.id}: ${motivo}`);
    const sitVolta = cSai?.propriedade === 'play' ? 'disponivel' : 'sem_vinculo';
    batchOps.push(
      env.DB.prepare(`UPDATE cilindros SET local = 'loja', localizacao = 'na_play', situacao_com = ?, cliente_id = NULL, contrato_ativo_id = NULL, ultima_mov_em = datetime('now') WHERE id = ?`).bind(sitVolta, op.cilindro_saida_id),
      await movSql(env, u, { cilindro_id: op.cilindro_saida_id, tipo: 'estorno', local_antes: 'cliente', local_depois: 'loja', cliente_id: op.cliente_id, obs: `Estorno mov #${op.id}: ${motivo}` }),
    );
  } else if (op.tipo === 'troca' && op.cilindro_saida_id && op.cilindro_retorno_id) {
    const cSai = await env.DB.prepare(`SELECT id, propriedade, localizacao, cliente_id FROM cilindros WHERE id = ?`).bind(op.cilindro_saida_id).first();
    const cRet = await env.DB.prepare(`SELECT id, propriedade, localizacao, cliente_id FROM cilindros WHERE id = ?`).bind(op.cilindro_retorno_id).first();
    if (cSai && cSai.localizacao === 'no_cliente' && op.cliente_id && Number(cSai.cliente_id) !== Number(op.cliente_id)) {
      throw new Erro(409, 'Não é possível estornar esta troca porque o cilindro entregue já está com outro cliente.');
    }
    if (cRet && cRet.localizacao === 'no_cliente' && op.cliente_id && Number(cRet.cliente_id) !== Number(op.cliente_id)) {
      throw new Erro(409, 'Não é possível estornar esta troca porque o cilindro devolvido já foi entregue a outro cliente.');
    }
    // 1) Reverte cilindro entregue (sai -> na_play) e encerra comodato aberto na troca
    await encerrarCustodiaAberta(env, u, op.cilindro_saida_id, hojeBR(), `Estorno troca #${op.id}: ${motivo}`);
    const sitSaiVolta = cSai?.propriedade === 'play' ? 'disponivel' : 'sem_vinculo';
    batchOps.push(
      env.DB.prepare(`UPDATE cilindros SET local = 'loja', localizacao = 'na_play', situacao_com = ?, cliente_id = NULL, contrato_ativo_id = NULL, ultima_mov_em = datetime('now') WHERE id = ?`).bind(sitSaiVolta, op.cilindro_saida_id),
      await movSql(env, u, { cilindro_id: op.cilindro_saida_id, tipo: 'estorno', local_antes: 'cliente', local_depois: 'loja', cliente_id: op.cliente_id, obs: `Estorno troca (saída) #${op.id}: ${motivo}` }),
    );
    // 2) Reabre comodato anterior do cilindro devolvido (ret -> no_cliente)
    const kAnt = await env.DB.prepare(`SELECT id FROM comodatos WHERE cilindro_id = ? AND status = 'encerrado' ORDER BY id DESC LIMIT 1`).bind(op.cilindro_retorno_id).first();
    if (kAnt) {
      batchOps.push(env.DB.prepare(`UPDATE comodatos SET status = 'aberto', recolhido_em = NULL, devolvido_em = NULL, recebido_por = NULL WHERE id = ?`).bind(kAnt.id));
    }
    if (op.contrato_id) {
      batchOps.push(
        env.DB.prepare(`UPDATE contrato_cilindros SET papel = 'ativo', devolvido_em = NULL, substituido_por = NULL WHERE contrato_id = ? AND cilindro_id = ?`).bind(op.contrato_id, op.cilindro_retorno_id),
        env.DB.prepare(`DELETE FROM contrato_cilindros WHERE contrato_id = ? AND cilindro_id = ? AND papel = 'ativo'`).bind(op.contrato_id, op.cilindro_saida_id),
      );
    }
    const sitRetVolta = cRet?.propriedade === 'play' ? 'em_comodato' : 'sem_vinculo';
    batchOps.push(
      env.DB.prepare(`UPDATE cilindros SET local = 'cliente', localizacao = 'no_cliente', situacao_com = ?, cliente_id = ?, contrato_ativo_id = ?, ultima_mov_em = datetime('now') WHERE id = ?`).bind(sitRetVolta, op.cliente_id, op.contrato_id || null, op.cilindro_retorno_id),
      await movSql(env, u, { cilindro_id: op.cilindro_retorno_id, tipo: 'estorno', local_antes: 'loja', local_depois: 'cliente', cliente_id: op.cliente_id, obs: `Estorno troca (retorno) #${op.id}: ${motivo}` }),
    );
  } else if (op.tipo === 'preparacao' && op.cilindro_origem_id && op.cilindro_destino_id) {
    const orig = await env.DB.prepare(`SELECT c.*, t.m3 FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE c.id = ?`).bind(op.cilindro_origem_id).first();
    const dst = await env.DB.prepare(`SELECT c.*, t.m3 FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE c.id = ?`).bind(op.cilindro_destino_id).first();
    if (orig && dst) {
      const saiuOrig = round2(num(op.volume_transferido) + Math.max(0, num(op.perda_m3)));
      const origGasNovo = round2(Math.min(num(orig.m3), Math.max(0, num(orig.gas_m3) + saiuOrig)));
      const dstGasNovo = op.volume_antes != null ? round2(Math.max(0, num(op.volume_antes))) : 0;
      const condO = condicaoPorVolume(origGasNovo, orig.m3);
      const condD = condicaoPorVolume(dstGasNovo, dst.m3);
      const legO = paraCamposLegados(orig.localizacao || 'na_play', condO);
      const legD = paraCamposLegados(dst.localizacao || 'na_play', condD);
      batchOps.push(
        env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, condicao_op = ?, ultima_mov_em = datetime('now') WHERE id = ?`).bind(legO.local, legO.gas, origGasNovo, condO, orig.id),
        env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, condicao_op = ?, ultima_mov_em = datetime('now') WHERE id = ?`).bind(legD.local, legD.gas, dstGasNovo, condD, dst.id),
        await movSql(env, u, { cilindro_id: orig.id, tipo: 'estorno', local_antes: orig.local, local_depois: legO.local, gas_antes: orig.gas, gas_depois: legO.gas, obs: `Estorno envase #${op.id} (+${saiuOrig} m³ restaurados): ${motivo}` }),
        await movSql(env, u, { cilindro_id: dst.id, tipo: 'estorno', local_antes: dst.local, local_depois: legD.local, gas_antes: dst.gas, gas_depois: legD.gas, obs: `Estorno envase #${op.id} (restaurado p/ ${dstGasNovo} m³): ${motivo}` }),
      );
    }
  } else if (op.tipo === 'retorno_fornecedor' && op.cilindro_destino_id) {
    const cForn = await env.DB.prepare(`SELECT id, localizacao, local, gas FROM cilindros WHERE id = ?`).bind(op.cilindro_destino_id).first();
    if (cForn && cForn.localizacao === 'no_cliente') {
      throw new Erro(409, 'Não é possível estornar esta entrada de fornecedor porque o cilindro já foi entregue a um cliente.');
    }
    batchOps.push(
      env.DB.prepare(`UPDATE cilindros SET local = 'loja', gas = 'vazio', gas_m3 = 0, localizacao = 'no_fornecedor', condicao_op = 'vazio', situacao_com = 'sem_vinculo', ultima_mov_em = datetime('now') WHERE id = ?`).bind(op.cilindro_destino_id),
      await movSql(env, u, { cilindro_id: op.cilindro_destino_id, tipo: 'estorno', local_antes: cForn?.local || 'loja', local_depois: 'loja', gas_antes: cForn?.gas || 'cheio', gas_depois: 'vazio', obs: `Estorno retorno fornecedor #${op.id}: ${motivo}` }),
    );
  } else if (op.tipo === 'uso_interno' && op.cilindro_destino_id) {
    const cUi = await env.DB.prepare(`SELECT c.*, t.m3 FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE c.id = ?`).bind(op.cilindro_destino_id).first();
    if (cUi) {
      const volRest = op.volume_antes != null ? round2(num(op.volume_antes)) : num(cUi.gas_m3);
      const condR = condicaoPorVolume(volRest, cUi.m3);
      const legR = paraCamposLegados('na_play', condR);
      batchOps.push(
        env.DB.prepare(`UPDATE cilindros SET local = ?, gas = ?, gas_m3 = ?, localizacao = 'na_play', condicao_op = ?, situacao_com = 'disponivel', ultima_mov_em = datetime('now') WHERE id = ?`).bind(legR.local, legR.gas, volRest, condR, cUi.id),
        await movSql(env, u, { cilindro_id: cUi.id, tipo: 'estorno', local_antes: cUi.local, local_depois: legR.local, gas_antes: cUi.gas, gas_depois: legR.gas, obs: `Estorno uso interno #${op.id}: ${motivo}` }),
      );
    }
  } else if (['retirada', 'devolucao'].includes(op.tipo) && op.cilindro_retorno_id) {
    // C4: estorno de devolução recoloca o cilindro no cliente e reabre comodato e contrato
    const cilAtual = await env.DB.prepare(`SELECT id, propriedade, localizacao, cliente_id FROM cilindros WHERE id = ?`).bind(op.cilindro_retorno_id).first();
    if (cilAtual && cilAtual.localizacao === 'no_cliente' && Number(cilAtual.cliente_id) !== Number(op.cliente_id)) {
      throw new Erro(409, 'Não é possível estornar esta devolução porque o cilindro já foi entregue para outro cliente.');
    }
    if (!op.cliente_id) {
      throw new Erro(409, 'Esta devolução não tem cliente vinculado para reabrir custódia.');
    }
    if (op.comodato_id) {
      batchOps.push(env.DB.prepare(`UPDATE comodatos SET status = 'aberto', recolhido_em = NULL, devolvido_em = NULL, recebido_por = NULL WHERE id = ?`).bind(op.comodato_id));
    }
    if (op.contrato_id) {
      batchOps.push(
        env.DB.prepare(`UPDATE contrato_cilindros SET papel = 'ativo', devolvido_em = NULL WHERE contrato_id = ? AND cilindro_id = ?`).bind(op.contrato_id, op.cilindro_retorno_id),
        env.DB.prepare(`UPDATE contratos SET status = CASE WHEN assinado_em IS NOT NULL THEN 'ativo' ELSE 'aguardando_assinatura' END, devolvido_em = NULL, arquivado_em = NULL, atualizado_em = datetime('now') WHERE id = ? AND status = 'arquivado'`).bind(op.contrato_id),
      );
    }
    const sitReabre = cilAtual?.propriedade === 'play' ? 'em_comodato' : 'sem_vinculo';
    batchOps.push(
      env.DB.prepare(`UPDATE cilindros SET local = 'cliente', localizacao = 'no_cliente', situacao_com = ?, cliente_id = ?, contrato_ativo_id = ?, ultima_mov_em = datetime('now') WHERE id = ?`)
        .bind(sitReabre, op.cliente_id, op.contrato_id || null, op.cilindro_retorno_id),
      await movSql(env, u, { cilindro_id: op.cilindro_retorno_id, tipo: 'estorno', local_antes: 'loja', local_depois: 'cliente', cliente_id: op.cliente_id, comodato_id: op.comodato_id || null, obs: `Estorno devolução #${op.id}: ${motivo}` }),
    );
  } else if (op.tipo === 'extravio' && op.cilindro_destino_id) {
    const cExt = await env.DB.prepare(`SELECT id, localizacao FROM cilindros WHERE id = ?`).bind(op.cilindro_destino_id).first();
    if (cExt && cExt.localizacao === 'no_cliente') {
      throw new Erro(409, 'Não é possível estornar este extravio porque o cilindro já foi localizado e entregue a um cliente.');
    }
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
      op.capacidade_solicitada, op.volume_antes, op.volume_depois, op.volume_transferido,
      op.categoria_mov, op.destino_uso, op.estorno_de, op.obs, op.evidencia, op.usuario_id, op.em,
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
  return r.results.map((x) => ({
    ...x,
    categoria_mov: x.categoria_mov || (TIPOS_FISICOS.has(x.tipo) ? 'fisica' : 'status'),
  }));
}

// Calculadora oficial da taxa de entrega Play Balão (tabela Curitiba e RMC)
const BAIRROS_SJP_PROXIMOS = [
  'ipe', 'guatupe', 'cristal', 'parque da fonte', 'ina', 'afonso pena', 'academia',
  'boneca do iguacu', 'cidade jardim', 'aviacao', 'rio pequeno', 'aguas belas',
  'sao domingos', 'centro', 'sao cristovao', 'aristocrata', 'aeroporto',
];
function normGeo(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}
export function calcularTaxaEntregaPlay({ escopo = 'decoracao', tipo = 'entrega', cidade = 'Curitiba', bairro = '', modalidade = 'entrega_play', apenasVazios = false } = {}) {
  const mod = String(modalidade || 'entrega_play').trim();
  if (mod === 'retirada_loja') return { valor: 0, faixa: 'Retirada na loja (Hauer) · Isento' };
  if (mod === 'uber_app') return { valor: 0, faixa: 'Uber Flash / App (frete por conta do cliente)' };

  const cid = normGeo(cidade || 'curitiba');
  const bai = normGeo(bairro || '');
  const ehCuritiba = !cid || cid.includes('curitiba');
  const ehSjp = cid.includes('sao jose dos pinhais') || cid === 'sjp';
  const ehSjpProx = ehSjp && (!bai || BAIRROS_SJP_PROXIMOS.some((b) => bai.includes(b)));
  const ehFaixa1 = ehCuritiba || cid.includes('araucaria') || cid.includes('pinhais') || ehSjpProx;
  const ehLonge = cid.includes('balsa nova') || cid.includes('mandirituba') || cid.includes('bocaiuva') || cid.includes('bacaiuva') || cid.includes('itaperucu');

  if (apenasVazios) return { valor: 25, faixa: 'Entrega de balões vazios (Buffet / Decoradora / Comércio)' };

  if (escopo === 'gas') {
    if (tipo === 'troca') {
      if (ehCuritiba && (bai.includes('hauer') || bai.includes('carmo') || bai.includes('boqueirao'))) {
        return { valor: 20, faixa: 'Troca cilindro · Hauer / Carmo / Boqueirão' };
      }
      if (ehCuritiba || cid.includes('pinhais') || ehSjpProx) {
        return { valor: 40, faixa: 'Troca cilindro · Curitiba / Pinhais / SJP próximos' };
      }
      return { valor: 54, faixa: 'Troca cilindro · Região Metropolitana' };
    }
    if (ehCuritiba) return { valor: 0, faixa: 'Entrega de cilindro · Curitiba ISENTO' };
    if (cid.includes('araucaria') || cid.includes('pinhais') || ehSjpProx) return { valor: 15, faixa: 'Entrega de cilindro · Araucária / Pinhais / SJP próximos' };
    if (ehLonge) return { valor: 70, faixa: 'Entrega de cilindro · Balsa Nova / Mandirituba / Bocaiúva / Itaperuçu' };
    return { valor: 54, faixa: 'Entrega de cilindro · Região Metropolitana' };
  }

  if (ehFaixa1) return { valor: 44, faixa: 'Entrega balões cheios · Curitiba / Araucária / Pinhais / SJP próximos' };
  return { valor: 54, faixa: 'Entrega balões cheios · Região Metropolitana / SJP afastados' };
}

// ---------- EXPEDIÇÃO & ROTAS PATRIMONIAIS (Entrega Play, Retirada na Loja, Uber/App + Modo Motorista) ----------
export async function listarLogistica(env, u, q) {
  const where = ['1=1'], bind = [];
  if (q.get('status')) { where.push('r.status = ?'); bind.push(q.get('status')); }
  else if (q.get('incluir_producao') !== '1') { where.push(`r.status != 'aguardando_producao'`); }
  if (q.get('tipo')) { where.push('r.tipo = ?'); bind.push(q.get('tipo')); }
  if (q.get('data')) { where.push('r.data_programada = ?'); bind.push(q.get('data')); }
  if (q.get('modalidade') && ['entrega_play', 'retirada_loja', 'uber_app'].includes(q.get('modalidade'))) {
    where.push(`COALESCE(r.modalidade, 'entrega_play') = ?`); bind.push(q.get('modalidade'));
  }
  if (q.get('motorista_id')) { where.push('r.motorista_id = ?'); bind.push(Number(q.get('motorista_id'))); }
  if (['motorista', 'entrega'].includes(u.funcao) && q.get('minhas') !== '0') {
    where.push(`(r.motorista_id = ? OR r.motorista_id IS NULL) AND COALESCE(r.modalidade, 'entrega_play') = 'entrega_play'`);
    bind.push(u.id);
  }
  const rows = (await env.DB.prepare(`
    SELECT r.id, r.tipo, r.status, r.prioridade, r.data_programada, r.hora_programada, r.regiao, r.municipio, r.bairro, r.endereco,
      r.cliente_id, r.motorista_id, r.capacidade_solicitada, r.prazo, r.prazo_dias, r.cilindro_entrega_id, r.cilindro_recolha_id,
      r.contrato_id, r.operacao_id, r.os_id, r.pedido_gestor, r.saiu_em, r.obs, r.ocorrencia, r.evidencia, r.criado_em, r.concluido_em,
      COALESCE(r.modalidade, 'entrega_play') modalidade, COALESCE(r.taxa_entrega, 0) taxa_entrega, r.entregador_app, COALESCE(r.ordem_rota, 0) ordem_rota,
      o.numero os_numero, COALESCE(o.escopo, 'gas') os_escopo, o.decoracao_codigo, o.decoracao_resumo, o.leva_baloes_vazios,
      cl.nome cliente_nome, cl.telefone cliente_telefone, cl.whatsapp cliente_whatsapp,
      cl.endereco cliente_endereco, cl.bairro cliente_bairro, cl.cidade cliente_cidade,
      mot.nome motorista_nome,
      ce.codigo cil_entrega_codigo, ce.tipo cil_entrega_tipo,
      cr.codigo cil_recolha_codigo, cr.tipo cil_recolha_tipo,
      ct.codigo contrato_codigo, ct.status contrato_status, ct.token contrato_token, ce.propriedade cil_entrega_propriedade, ce.localizacao cil_entrega_local, r.regulador,
      ${Ctr.sqlContratoDaSaida('r')},
      opd.id producao_id, opd.titulo producao_titulo, opd.instrucoes_montagem producao_briefing,
      opd.status_separacao, opd.status_personalizacao, opd.status_montagem, opd.precisa_personalizacao
    FROM rotas_paradas r
    JOIN clientes cl ON cl.id = r.cliente_id
    LEFT JOIN ordens_servico o ON o.id = r.os_id
    LEFT JOIN usuarios mot ON mot.id = r.motorista_id
    LEFT JOIN cilindros ce ON ce.id = r.cilindro_entrega_id
    LEFT JOIN cilindros cr ON cr.id = r.cilindro_recolha_id
    LEFT JOIN contratos ct ON ct.id = r.contrato_id
    LEFT JOIN os_producao opd ON opd.os_id = r.os_id
    WHERE ${where.join(' AND ')}
    ORDER BY CASE r.status WHEN 'em_rota' THEN 0 WHEN 'programado' THEN 1 WHEN 'pendente' THEN 2 WHEN 'reagendado' THEN 3 ELSE 4 END,
      CASE WHEN COALESCE(r.ordem_rota, 0) > 0 THEN 0 ELSE 1 END,
      COALESCE(r.ordem_rota, 9999) ASC,
      CASE r.prioridade WHEN 'urgente' THEN 0 WHEN 'alta' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
      COALESCE(r.data_programada, '9999'), COALESCE(r.hora_programada, '23:59'), r.id DESC
    LIMIT 200
  `).bind(...bind).all()).results;
  const [motoristas, avisosRecolhimento] = await Promise.all([
    env.DB.prepare(`SELECT id, nome, funcao FROM usuarios WHERE ativo = 1 ORDER BY nome`).all(),
    calcularAvisosRecolhimento(env),
  ]);
  return { paradas: rows, motoristas: motoristas.results, avisos_recolhimento: avisosRecolhimento };
}

// ---------- ROTEIRIZADOR INTELIGENTE CURITIBA & RMC (Play Balão · Hauer) ----------
const PLAY_SEDE = {
  nome: 'Play Balão (Hauer)',
  endereco: 'Rua Tenente Francisco Ferreira de Souza, 1539, Hauer, Curitiba - PR, 81630-010',
  lat: -25.4809,
  lng: -49.2471,
};

const COORD_CURITIBA_RMC = {
  // Região Sul / Hauer (entorno imediato da Play Balão)
  'hauer': [-25.4809, -49.2471], 'vila hauer': [-25.4809, -49.2471], 'carmo': [-25.4955, -49.2422],
  'boqueirao': [-25.5025, -49.2398], 'alto boqueirao': [-25.5356, -49.2478], 'xaxim': [-25.5082, -49.2665],
  'capao raso': [-25.4945, -49.2935], 'novo mundo': [-25.4852, -49.2950], 'pinheirinho': [-25.5142, -49.2975],
  'sitio cercado': [-25.5352, -49.2715], 'umbara': [-25.5685, -49.2735], 'gauchinho': [-25.5590, -49.2520],
  'tatuquara': [-25.5692, -49.3350], 'caximba': [-25.6115, -49.3380], 'campo de santana': [-25.5880, -49.3270],
  'fanny': [-25.4792, -49.2670], 'lindoia': [-25.4790, -49.2768], 'guaira': [-25.4682, -49.2695],
  'parolin': [-25.4628, -49.2652], 'prado velho': [-25.4535, -49.2572], 'guabirotuba': [-25.4620, -49.2388],
  'uberaba': [-25.4820, -49.2165], 'jardim das americas': [-25.4582, -49.2268], 'cajuru': [-25.4532, -49.2082],
  // Região Central & Oeste
  'portao': [-25.4748, -49.2882], 'agua verde': [-25.4565, -49.2835], 'vila izabel': [-25.4572, -49.2965],
  'santa quiteria': [-25.4648, -49.3105], 'fazendinha': [-25.4785, -49.3210], 'cic': [-25.5030, -49.3355],
  'cidade industrial': [-25.5030, -49.3355], 'campo comprido': [-25.4488, -49.3442], 'mossungue': [-25.4375, -49.3360],
  'ecoville': [-25.4375, -49.3360], 'campina do siqueira': [-25.4378, -49.3082], 'seminario': [-25.4470, -49.3035],
  'batel': [-25.4418, -49.2862], 'bigorrilho': [-25.4328, -49.2988], 'champagnat': [-25.4328, -49.2988],
  'merces': [-25.4258, -49.2925], 'centro': [-25.4284, -49.2733], 'reboucas': [-25.4455, -49.2670],
  'jardim botanico': [-25.4425, -49.2452], 'cristo rei': [-25.4352, -49.2465], 'alto da xv': [-25.4265, -49.2545],
  'alto da gloria': [-25.4198, -49.2622], 'juveve': [-25.4142, -49.2610], 'cabral': [-25.4080, -49.2548],
  'ahu': [-25.4052, -49.2670], 'centro civico': [-25.4152, -49.2698], 'sao francisco': [-25.4235, -49.2768],
  'bom retiro': [-25.4095, -49.2798], 'vista alegre': [-25.4112, -49.3005], 'pilarzinho': [-25.3945, -49.2898],
  'santa felicidade': [-25.4018, -49.3335], 'butiatuvinha': [-25.3878, -49.3452], 'cascatinha': [-25.4148, -49.3175],
  'sao braz': [-25.4215, -49.3548], 'orleans': [-25.4345, -49.3595],
  // Região Norte & Leste
  'hugo lange': [-25.4148, -49.2478], 'jardim social': [-25.4142, -49.2368], 'taruma': [-25.4265, -49.2220],
  'capao da imbuia': [-25.4368, -49.2185], 'bacacheri': [-25.3955, -49.2320], 'boa vista': [-25.3880, -49.2480],
  'tingui': [-25.3875, -49.2202], 'atuba': [-25.3775, -49.2088], 'santa candida': [-25.3675, -49.2315],
  'barreirinha': [-25.3728, -49.2622], 'cachoeira': [-25.3658, -49.2745], 'abranches': [-25.3792, -49.2765],
  'sao lourenco': [-25.3895, -49.2682], 'bairro alto': [-25.4120, -49.2065],
  // Região Metropolitana de Curitiba (RMC)
  'sao jose dos pinhais': [-25.5348, -49.2064], 'sjp': [-25.5348, -49.2064], 'afonso pena': [-25.5240, -49.1885],
  'pinhais': [-25.4429, -49.1927], 'weissopolis': [-25.4480, -49.1740], 'emiliano perneta': [-25.4310, -49.1790],
  'colombo': [-25.2925, -49.2262], 'guaraituba': [-25.3490, -49.1820], 'maracana': [-25.3620, -49.1930],
  'araucaria': [-25.5858, -49.4047], 'fazenda rio grande': [-25.6619, -49.3075],
  'piraquara': [-25.4419, -49.0625], 'quatro barras': [-25.3669, -49.0764], 'campina grande do sul': [-25.3042, -49.0550],
  'almirante tamandare': [-25.3189, -49.3042], 'campo magro': [-25.3700, -49.4500], 'campo largo': [-25.4595, -49.5278],
  'balsa nova': [-25.5838, -49.6275], 'mandirituba': [-25.7780, -49.3270], 'itaperucu': [-25.2219, -49.3464],
  'rio branco do sul': [-25.1889, -49.3136], 'bocaiuva do sul': [-25.2064, -49.1142],
  'curitiba': [-25.4284, -49.2733],
};

function normGeoRota(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}
function coordParada(p) {
  const candidatos = [p.bairro, p.cliente_bairro, p.municipio, p.cliente_cidade, p.endereco, p.cliente_endereco];
  for (const raw of candidatos) {
    const n = normGeoRota(raw);
    if (!n) continue;
    if (COORD_CURITIBA_RMC[n]) return { lat: COORD_CURITIBA_RMC[n][0], lng: COORD_CURITIBA_RMC[n][1], ref: raw };
    for (const [k, v] of Object.entries(COORD_CURITIBA_RMC)) {
      if (k.length >= 4 && n.includes(k)) return { lat: v[0], lng: v[1], ref: k };
    }
  }
  return { lat: -25.445, lng: -49.265, ref: p.bairro || p.cliente_bairro || p.municipio || 'Curitiba' };
}
function distKmHaversine(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  // Fator viário urbano 1.32× para aproximar distância real de rua
  return Math.max(0.4, 2 * R * Math.asin(Math.sqrt(s)) * 1.32);
}
function sanitizarEnderecoMaps(p) {
  const ruaNum = p.cliente_rua ? [p.cliente_rua, p.cliente_numero].filter(Boolean).join(', ') : '';
  let log = String(p.endereco || ruaNum || p.cliente_endereco || '').trim();
  const bairro = String(p.bairro || p.cliente_bairro || '').trim();
  const cidade = String(p.municipio || p.cliente_cidade || 'Curitiba').trim();
  const estado = String(p.cliente_estado || 'PR').trim();
  const cep = String(p.cliente_cep || '').replace(/[^\d-]/g, '').trim();

  // Remove prefixo de nome fantasia antes do logradouro (ex.: "Cetac, R. Padre Ildefonso" ou "Cetac - Av. Batel")
  const mPrefix = log.match(/^[^,-]{2,45}[,-]\s*((?:(?:r|av|al|tv|rod|estr|p[cç])\.|(?:rua|avenida|alameda|travessa|rodovia|estrada|pra[cç]a)\b).*)$/i);
  if (mPrefix) log = mPrefix[1].trim();

  // Expande abreviações comuns e remove complementos que travam o geocoder do Google Maps
  log = log
    .replace(/\bR\.\s*/gi, 'Rua ')
    .replace(/\bAv\.\s*/gi, 'Avenida ')
    .replace(/\bAl\.\s*/gi, 'Alameda ')
    .replace(/\bTv\.\s*/gi, 'Travessa ')
    .replace(/\bDes\.\s*/gi, 'Desembargador ')
    .replace(/(\d+)\s*[-/]\s*[A-Za-z]\b/g, '$1')
    .replace(/\b(?:sala|sl\.?|apto\.?|ap\.?|apartamento|bloco|bl\.?|conj\.?|conjunto|loja|lj\.?|andar|fundos|casa\s*\d*)\s*[A-Za-z0-9-]*/gi, '')
    .replace(/\s*[-,]\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const logNorm = normGeoRota(log);
  const partes = [];
  if (log) partes.push(log);
  if (bairro && (!logNorm || !logNorm.includes(normGeoRota(bairro)))) partes.push(bairro);
  const cidNorm = normGeoRota(cidade);
  if (cidade && (!logNorm || !logNorm.includes(cidNorm))) {
    partes.push(estado ? `${cidade} - ${estado}` : cidade);
  } else if (estado && !/\b(PR|SC|SP|RJ|RS|MG)\b/i.test(log)) {
    partes.push(estado);
  }
  if (/^\d{5}-?\d{3}$/.test(cep) && !log.includes(cep)) partes.push(cep);
  return partes.filter(Boolean).join(', ');
}
function enderecoCompletoParada(p) {
  return sanitizarEnderecoMaps(p);
}
function horaMinutos(h) {
  const m = String(h || '').match(/^(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function otimizarRotaParadas(paradas = [], { respeitarHorarios = true } = {}) {
  const lista = (paradas || []).map((p) => ({
    ...p,
    _geo: coordParada(p),
    _end: enderecoCompletoParada(p),
    _hMin: horaMinutos(p.hora_programada),
  }));
  if (!lista.length) return { sequencia: [], distancia_total_km: 0, tempo_estimado_min: 0, maps_url: '' };

  // Agrupa por faixa de horário se houver compromissos marcados (ex.: manhã vs tarde), ou otimiza tudo junto
  const ordenadas = [];
  const restantes = [...lista];
  let atual = PLAY_SEDE;

  while (restantes.length) {
    let bestIdx = 0;
    let bestScore = Infinity;
    for (let i = 0; i < restantes.length; i++) {
      const cand = restantes[i];
      const d = distKmHaversine(atual, cand._geo);
      // Penalidade leve se pular uma entrega com horário marcado muito antes das outras
      let pen = 0;
      if (respeitarHorarios && cand._hMin != null) {
        const maisCedo = Math.min(...restantes.filter((x) => x._hMin != null).map((x) => x._hMin));
        if (cand._hMin - maisCedo >= 90) pen = 45;
      }
      if (cand.prioridade === 'urgente') pen -= 8;
      const score = d + pen;
      if (score < bestScore) { bestScore = score; bestIdx = i; }
    }
    const escolhido = restantes.splice(bestIdx, 1)[0];
    ordenadas.push(escolhido);
    atual = escolhido._geo;
  }

  // Melhoria local 2-Opt (só troca pares sem horário conflitante para encurtar ainda mais o caminho)
  const custoSeq = (arr) => {
    let tot = 0, prev = PLAY_SEDE;
    for (const x of arr) { tot += distKmHaversine(prev, x._geo); prev = x._geo; }
    return tot + distKmHaversine(prev, PLAY_SEDE);
  };
  if (ordenadas.length >= 4 && !respeitarHorarios) {
    let melhorou = true;
    let guard = 0;
    while (melhorou && guard++ < 20) {
      melhorou = false;
      for (let i = 0; i < ordenadas.length - 1; i++) {
        for (let j = i + 1; j < ordenadas.length; j++) {
          const cand = [...ordenadas.slice(0, i), ...ordenadas.slice(i, j + 1).reverse(), ...ordenadas.slice(j + 1)];
          if (custoSeq(cand) + 0.2 < custoSeq(ordenadas)) {
            ordenadas.splice(0, ordenadas.length, ...cand);
            melhorou = true;
          }
        }
      }
    }
  }

  let distTot = 0;
  let tempoTot = 0;
  let prev = PLAY_SEDE;
  const sequencia = ordenadas.map((p, idx) => {
    const dk = Math.round(distKmHaversine(prev, p._geo) * 10) / 10;
    const tMin = Math.max(5, Math.round((dk / 28) * 60)); // ~28 km/h média urbana Curitiba
    distTot += dk;
    tempoTot += tMin + 8; // +8 min parada p/ entrega/conferência
    prev = p._geo;
    const { _geo, _end, _hMin, ...limpoPar } = p;
    return {
      ...limpoPar,
      ordem_rota: idx + 1,
      endereco_maps: _end,
      bairro_ref: _geo.ref,
      dist_anterior_km: dk,
      tempo_trecho_min: tMin,
    };
  });
  const distVolta = Math.round(distKmHaversine(prev, PLAY_SEDE) * 10) / 10;
  distTot = Math.round((distTot + distVolta) * 10) / 10;
  tempoTot += Math.max(5, Math.round((distVolta / 28) * 60));

  // Google Maps Directions Multi-Paradas (até 9 waypoints oficiais no link gratuito, com trânsito ao vivo!)
  const wpsValidos = sequencia
    .map((s) => s.endereco_maps)
    .filter((e) => e && e.length >= 8)
    .slice(0, 9);
  const wps = wpsValidos.map((e) => encodeURIComponent(e)).join('%7C');
  const mapsUrl = wpsValidos.length
    ? `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(PLAY_SEDE.endereco)}&destination=${encodeURIComponent(PLAY_SEDE.endereco)}&waypoints=${wps}&travelmode=driving`
    : '';

  return { sequencia, distancia_total_km: distTot, distancia_volta_km: distVolta, tempo_estimado_min: tempoTot, maps_url: mapsUrl, sede: PLAY_SEDE.nome };
}

export async function roteirizarParadas(env, u, b = {}) {
  if (!pode(u, 'logistica') && !pode(u, 'operacoes_externas') && !u.gestao) {
    throw new Erro(403, 'Sem permissão para organizar rotas.');
  }
  const modo = String(b.modo || 'otimizar');
  if (modo === 'manual' && Array.isArray(b.ordem_ids) && b.ordem_ids.length) {
    const ids = b.ordem_ids.map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0);
    const stmts = ids.map((id, i) => env.DB.prepare(`UPDATE rotas_paradas SET ordem_rota = ? WHERE id = ?`).bind(i + 1, id));
    if (stmts.length) await env.DB.batch(stmts);
    await registrar(env, u.id, 'rota_roteirizada', 'manual', `Sequência manual salva (${ids.length} parada(s))`);
    return { ok: true, modo: 'manual', total: ids.length };
  }

  const idsFiltro = Array.isArray(b.ids) && b.ids.length ? b.ids.map(Number).filter(Boolean) : null;
  const rows = (await env.DB.prepare(`
    SELECT r.*, o.numero os_numero, cl.nome cliente_nome, cl.telefone cliente_telefone, cl.whatsapp cliente_whatsapp,
      cl.endereco cliente_endereco, cl.rua cliente_rua, cl.numero cliente_numero, cl.bairro cliente_bairro,
      cl.cidade cliente_cidade, cl.estado cliente_estado, cl.cep cliente_cep,
      ce.codigo cil_entrega_codigo, cr.codigo cil_recolha_codigo
    FROM rotas_paradas r
    JOIN clientes cl ON cl.id = r.cliente_id
    LEFT JOIN ordens_servico o ON o.id = r.os_id
    LEFT JOIN cilindros ce ON ce.id = r.cilindro_entrega_id
    LEFT JOIN cilindros cr ON cr.id = r.cilindro_recolha_id
    WHERE r.status IN ('pendente','programado','em_rota','reagendado','frustrado')
      AND COALESCE(r.modalidade, 'entrega_play') = 'entrega_play'
    ORDER BY r.id ASC
  `).all()).results;
  const alvo = idsFiltro ? rows.filter((r) => idsFiltro.includes(Number(r.id))) : rows;
  const plano = otimizarRotaParadas(alvo, { respeitarHorarios: b.respeitar_horarios !== false });
  if (plano.sequencia.length) {
    await env.DB.batch(
      plano.sequencia.map((s) => env.DB.prepare(`UPDATE rotas_paradas SET ordem_rota = ? WHERE id = ?`).bind(s.ordem_rota, s.id)),
    );
    await registrar(env, u.id, 'rota_roteirizada', 'otimizar', `${plano.sequencia.length} parada(s) otimizadas (~${plano.distancia_total_km} km)`);
  }
  return { ok: true, modo: 'otimizar', ...plano };
}

// Quem escolhe o prazo: padrão, todos; longo, cliente do ramo (ou a gestão); troca livre, cliente já liberado (ou a gestão).
export async function resolverPrazo(env, u, cl, prazo, autorizado = false) {
  const p = await params(env);
  const livreDoCliente = cl.regime_cilindros === 'troca_livre';
  const pz = PRAZOS_COMODATO.includes(prazo) ? prazo : (livreDoCliente ? 'livre' : 'padrao');
  if (pz === 'livre' && !livreDoCliente && !u?.gestao && !autorizado) {
    await registrar(env, u?.id, 'acesso_negado', 'prazo_troca_livre', `Troca livre para ${cl.nome} sem liberação`);
    throw new Erro(403, `A troca livre ainda não foi liberada para ${cl.nome}. Peça à gestão.`);
  }
  if (pz === 'longo' && (cl.tipo || 'consumidor') === 'consumidor' && !livreDoCliente && !u?.gestao && !autorizado) {
    throw new Erro(403, `O prazo de ${diasDoPrazo('longo', p)} dias é para decorador, lojista ou empresa. Ajuste o tipo do cliente ou peça à gestão.`);
  }
  return { prazo: pz, dias: diasDoPrazo(pz, p) };
}

export async function criarParada(env, u, b, opc = {}) {
  const ehMot = !u?.gestao && ['motorista', 'entrega'].includes(u?.funcao);
  // opc.interno: o próprio pedido libera a expedição quando a produção termina (quem concluiu pode ser a montagem).
  if (!opc.interno && (ehMot || (!pode(u, 'logistica') && !pode(u, 'logistica_solicitar') && !u.gestao))) {
    await registrar(env, u?.id, 'acesso_negado', 'rota_criar', 'Sem acesso para criar OS/agendar movimentação na rota');
    throw new Erro(403, 'Apenas Coordenação, Estoque ou Gestão podem abrir OS na esteira.');
  }
  const tipo = ['entrega', 'troca', 'retirada', 'devolucao'].includes(b.tipo) ? b.tipo : 'entrega';
  const precisaPedido = tipo === 'entrega' || tipo === 'troca';
  const pedVal = validarPedidoGestor(b.pedido_gestor, precisaPedido);
  if (!pedVal.ok) throw new Erro(400, pedVal.erro);
  const pedidoGestor = pedVal.valor;
  const cl = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(b.cliente_id).first();
  if (!cl) throw new Erro(400, 'Selecione o cliente.');
  const cilEnt = b.cilindro_entrega ? await buscarCilindro(env, b.cilindro_entrega) : null;
  if (cilEnt && cilEnt.propriedade !== 'play' && cilEnt.dono_cliente_id && Number(cilEnt.dono_cliente_id) !== Number(cl.id)) {
    throw new Erro(400, `O cilindro ${cilEnt.codigo} pertence a outro cliente e só pode ser entregue ao próprio dono.`);
  }
  if (cilEnt && ['entrega', 'troca'].includes(tipo) && cilEnt.propriedade === 'play') {
    const estEnt = derivarEstado3D(cilEnt);
    if (estEnt.condicao_op !== 'cheio') {
      throw new Erro(400, `O cilindro ${cilEnt.codigo} está "${LABELS_CONDICAO[estEnt.condicao_op]}" e não pode sair para entrega na rota. Apenas cilindros cheios podem sair.`);
    }
  }
  let cilRec = b.cilindro_recolha ? await buscarCilindro(env, b.cilindro_recolha) : null;
  if (cilRec && ['retirada', 'devolucao', 'troca'].includes(tipo)) cilRec = await identificarComCliente(env, u, cilRec, cl.id);
  if (cilRec && ['retirada', 'devolucao', 'troca'].includes(tipo)) {
    const locRec = derivarEstado3D(cilRec).localizacao;
    if (!['no_cliente', 'em_transporte'].includes(locRec)) {
      throw new Erro(400, `O cilindro ${cilRec.codigo} não está fora da Play. A OS de retirada só aceita cilindros que estão fora (em cliente ou em rota).`);
    }
  }
  // Trava anti-duplicidade: impede gerar múltiplas OS abertas para o mesmo cilindro ou mesmo pedido do Gestor
  if (cilRec) {
    const dupRec = await env.DB.prepare(`
      SELECT r.id, o.numero FROM rotas_paradas r LEFT JOIN ordens_servico o ON o.id = r.os_id
      WHERE r.cilindro_recolha_id = ? AND r.status NOT IN ('concluido','cancelado') LIMIT 1
    `).bind(cilRec.id).first();
    if (dupRec) {
      throw new Erro(409, `O cilindro ${cilRec.codigo} já possui a ${dupRec.numero || 'OS ativa'} aberta na Expedição. Acompanhe ou conclua a OS existente em vez de duplicar.`);
    }
  }
  if (cilEnt) {
    const dupEnt = await env.DB.prepare(`
      SELECT r.id, o.numero FROM rotas_paradas r LEFT JOIN ordens_servico o ON o.id = r.os_id
      WHERE r.cilindro_entrega_id = ? AND r.status NOT IN ('concluido','cancelado') LIMIT 1
    `).bind(cilEnt.id).first();
    if (dupEnt) {
      throw new Erro(409, `O cilindro ${cilEnt.codigo} já está vinculado à ${dupEnt.numero || 'OS ativa'} aberta na Expedição.`);
    }
  }
  // Pedido com vários cilindros: a tela manda a 1ª OS em lote_os_id e as outras entram no mesmo pedido.
  const mesmoLote = Number(b.lote_os_id) > 0 && !!(await env.DB.prepare(`
    SELECT id FROM ordens_servico WHERE id = ? AND cliente_id = ? AND upper(COALESCE(pedido_gestor,'')) = upper(?) AND aberta_por = ? AND aberta_em >= datetime('now','-10 minutes')
  `).bind(Number(b.lote_os_id), cl.id, pedidoGestor || '', u.id).first());
  if (pedidoGestor && !b._permitir_mesmo_pedido_lote && !mesmoLote) {
    const dupPed = await env.DB.prepare(`
      SELECT id, numero FROM ordens_servico
      WHERE cliente_id = ? AND upper(COALESCE(pedido_gestor,'')) = upper(?) AND status NOT IN ('concluida','cancelada') LIMIT 1
    `).bind(cl.id, pedidoGestor).first();
    if (dupPed) {
      throw new Erro(409, `O pedido do Gestor "${pedidoGestor}" já possui a ${dupPed.numero} em andamento para este cliente.`);
    }
  }
  // A OS abre sem contrato: ele nasce quando o estoque separa o cilindro, e a saída espera a assinatura.
  let contratoId = b.contrato_id ? Number(b.contrato_id) : null;
  // Entrega só de balões/decoração (escopo 'decoracao') não leva cilindro: não exige contrato de comodato.
  if ((tipo === 'entrega' || tipo === 'troca') && (!cilEnt || cilEnt.propriedade === 'play') && b.escopo !== 'decoracao') {
    if (!validarCpfCnpj(cl.documento)) {
      if (!b.aguardar_producao) {
        throw new Erro(400, `O cliente "${cl.nome}" não possui CPF/CNPJ válido cadastrado. Atualize o documento antes de agendar a entrega.`);
      }
    }
    contratoId = cilEnt ? (await Ctr.buscarContratoAssinadoCliente(env, cl.id, contratoId, cilEnt.id))?.id || null : null;
  }
  const modalidade = ['entrega_play', 'retirada_loja', 'uber_app'].includes(b.modalidade) ? b.modalidade : 'entrega_play';
  const taxaCalc = b.taxa_entrega != null && b.taxa_entrega !== ''
    ? round2(num(b.taxa_entrega))
    : calcularTaxaEntregaPlay({ escopo: b.escopo || 'gas', tipo, cidade: limpo(b.municipio) || cl.cidade || 'Curitiba', bairro: limpo(b.bairro) || cl.bairro || '', modalidade }).valor;
  const status = b.aguardar_producao ? 'aguardando_producao' : ((b.motorista_id || cilEnt) ? 'programado' : 'pendente');
  const pz = precisaPedido ? await resolverPrazo(env, u, cl, b.prazo, Boolean(opc.interno)) : { prazo: null, dias: null };

  const r = await env.DB.prepare(`
    INSERT INTO rotas_paradas (
      tipo, status, prioridade, data_programada, hora_programada, regiao, municipio, bairro, endereco,
      cliente_id, motorista_id, capacidade_solicitada, cilindro_entrega_id, cilindro_recolha_id,
      contrato_id, pedido_gestor, modalidade, taxa_entrega, entregador_app, receita_prevista, obs, criado_por, prazo, prazo_dias
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?)
  `).bind(
    tipo, status, ['baixa', 'normal', 'alta', 'urgente'].includes(b.prioridade) ? b.prioridade : 'normal',
    limpo(b.data_programada) || hojeBR(), limpo(b.hora_programada), limpo(b.regiao) || cl.regiao || null,
    limpo(b.municipio) || cl.cidade || 'Curitiba', limpo(b.bairro) || cl.bairro || null,
    limpo(b.endereco) || cl.endereco || null, cl.id, b.motorista_id ? Number(b.motorista_id) : null,
    limpo(b.capacidade_solicitada) || cilEnt?.tipo || null, cilEnt?.id || null, cilRec?.id || null,
    contratoId, pedidoGestor, modalidade, taxaCalc, limpo(b.entregador_app), limpo(b.obs), u.id, pz.prazo, pz.dias,
  ).run();
  const paradaId = r.meta.last_row_id;

  const os = await criarOS(env, {
    tipo: tipo === 'devolucao' ? 'retirada' : tipo,
    canal: modalidade === 'retirada_loja' ? 'balcao' : 'rota',
    status: 'aberta',
    cliente_id: cl.id,
    pedido_gestor: pedidoGestor,
    parada_id: paradaId,
    aberta_por: u.id,
    obs: limpo(b.obs),
  });
  await env.DB.batch([
    env.DB.prepare(`UPDATE rotas_paradas SET os_id = ? WHERE id = ?`).bind(os.id, paradaId),
    env.DB.prepare(`UPDATE ordens_servico SET modalidade_expedicao = ?, taxa_entrega = ? WHERE id = ?`).bind(modalidade, taxaCalc, os.id),
  ]);

  if (cilEnt && derivarEstado3D(cilEnt).localizacao === 'na_play' && derivarEstado3D(cilEnt).situacao_com === 'disponivel') {
    await env.DB.prepare(`UPDATE cilindros SET situacao_com = 'reservado', ultima_mov_em = datetime('now') WHERE id = ?`).bind(cilEnt.id).run();
  }
  if (cilEnt) await Ctr.contratoDaSaida(env, u, paradaId, { gerar: true });
  await registrar(env, u.id, 'parada_criada', `rota #${paradaId}`, `${os.numero} · ${tipo} · ${cl.nome}${pedidoGestor ? ` · pedido ${pedidoGestor}` : ''}`);
  return { id: paradaId, os_id: os.id, os_numero: os.numero };
}

export async function atualizarParada(env, u, id, b) {
  const p = await env.DB.prepare(`SELECT * FROM rotas_paradas WHERE id = ?`).bind(id).first();
  if (!p) throw new Erro(404, 'Parada da rota não encontrada.');
  if (['concluido', 'cancelado'].includes(p.status) && !u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `rota #${id}`, `Tentativa de alterar parada já ${p.status} sem permissão de gestão`);
    throw new Erro(403, 'Parada já concluída ou cancelada só pode ser alterada pela gestão.');
  }
  const podeExecutarRota = !!(u?.gestao || pode(u, 'logistica') || pode(u, 'operacoes_externas'));
  const podeSolicitar = !!(podeExecutarRota || pode(u, 'logistica_solicitar'));
  if (!podeSolicitar) {
    await registrar(env, u?.id, 'acesso_negado', `rota #${id}`, 'Sem permissão para alterar parada da rota');
    throw new Erro(403, 'Sem permissão para alterar parada da rota.');
  }
  let st = ['aguardando_producao', 'pendente', 'programado', 'em_rota', 'frustrado', 'reagendado', 'cancelado'].includes(b.status) ? b.status : p.status;
  if (!podeExecutarRota) {
    const trocouCil = (b.cilindro_entrega !== undefined && String(b.cilindro_entrega || '') !== String(p.cilindro_entrega_id || ''))
      || (b.cilindro_recolha !== undefined && String(b.cilindro_recolha || '') !== String(p.cilindro_recolha_id || ''));
    const trocouMot = b.motorista_id !== undefined && Number(b.motorista_id || 0) !== Number(p.motorista_id || 0);
    const statusProibido = st !== p.status && !(st === 'cancelado' && !['em_rota', 'concluido'].includes(p.status)) && !(st === 'reagendado' && p.status === 'frustrado');
    if (trocouCil || trocouMot || statusProibido) {
      await registrar(env, u?.id, 'acesso_negado', `rota #${id}`, `Vendas/coordenação tentou alterar status/cilindro/motorista (${p.status} -> ${st})`);
      throw new Erro(403, 'Somente estoque, motorista ou gestão podem colocar na rua ou trocar cilindro/motorista.');
    }
  }
  const cilEnt = b.cilindro_entrega !== undefined ? (b.cilindro_entrega ? (await buscarCilindro(env, b.cilindro_entrega)).id : null) : p.cilindro_entrega_id;
  const cilRec = b.cilindro_recolha !== undefined ? (b.cilindro_recolha ? (await buscarCilindro(env, b.cilindro_recolha)).id : null) : p.cilindro_recolha_id;
  const modNova = ['entrega_play', 'retirada_loja', 'uber_app'].includes(b.modalidade) ? b.modalidade : (p.modalidade || 'entrega_play');
  const taxaNova = b.taxa_entrega !== undefined && b.taxa_entrega !== '' ? round2(num(b.taxa_entrega)) : (p.taxa_entrega ?? 0);
  const ctrNovo = b.contrato_id !== undefined ? (b.contrato_id ? Number(b.contrato_id) : null) : p.contrato_id;

  // Separação: só cilindro da Play cheio, disponível e fora de outra OS. O anterior volta para o estoque.
  const trocouSaida = ['entrega', 'troca'].includes(p.tipo) && Number(cilEnt || 0) !== Number(p.cilindro_entrega_id || 0);
  if (trocouSaida && p.status === 'em_rota') {
    if (p.cilindro_entrega_id) throw new Erro(409, 'Esta entrega já saiu com o cilindro. Registre como não atendida antes de trocar.');
    // "Em rota" sem cilindro é marcação antiga: nada saiu. Separar corrige a OS e ela volta para a fila de saída.
    if (st === 'em_rota') st = 'programado';
  }
  if (trocouSaida && cilEnt) {
    const c = await buscarCilindro(env, cilEnt), e = derivarEstado3D(c);
    if (c.propriedade !== 'play' && c.dono_cliente_id && Number(c.dono_cliente_id) !== Number(p.cliente_id)) throw new Erro(400, `O cilindro ${c.codigo} pertence a outro cliente.`);
    if (e.localizacao !== 'na_play' || (c.propriedade === 'play' && (e.condicao_op !== 'cheio' || e.situacao_com !== 'disponivel'))) throw new Erro(409, `O cilindro ${c.codigo} não está cheio e disponível na Play. Escolha outro.`);
    if (situacaoTeste(c.validade_teste, hojeBR()) === 'vencido') throw new Erro(400, `O teste do cilindro ${c.codigo} venceu em ${c.validade_teste}. Escolha outro.`);
    const dup = await env.DB.prepare(`SELECT o.numero FROM rotas_paradas r LEFT JOIN ordens_servico o ON o.id = r.os_id WHERE r.cilindro_entrega_id = ? AND r.id != ? AND r.status NOT IN ('concluido','cancelado') LIMIT 1`).bind(c.id, id).first();
    if (dup) throw new Erro(409, `O cilindro ${c.codigo} já está separado para a ${dup.numero || 'outra OS'}.`);
  }

  // Prazo combinado mudou antes da assinatura: o contrato é refeito com o prazo certo.
  let pzNovo = null;
  if (b.prazo !== undefined && ['entrega', 'troca'].includes(p.tipo) && b.prazo !== p.prazo) {
    if (['concluido', 'cancelado', 'em_rota'].includes(p.status)) throw new Erro(409, 'O prazo só muda antes da saída. Depois da entrega, use a prorrogação.');
    if (cilEnt) {
      const ass = await Ctr.buscarContratoAssinadoCliente(env, p.cliente_id, p.contrato_id, cilEnt);
      if (ass && !Number(ass.contrato_mae)) throw new Erro(409, 'O cliente já assinou o contrato com o prazo atual. Para mudar, separe outro cilindro e colha nova assinatura.');
    }
    const cl = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(p.cliente_id).first();
    pzNovo = await resolverPrazo(env, u, cl, b.prazo);
  }

  const os = await garantirOSParada(env, p, u);
  if (st === 'em_rota' && p.status !== 'em_rota' && cilEnt && ['entrega', 'troca'].includes(p.tipo)) {
    const c = await buscarCilindro(env, cilEnt);
    if (!['na_play', 'em_transporte'].includes(derivarEstado3D(c).localizacao)) throw new Erro(409, `O ${c.codigo} separado para a ${os.numero} não está mais na Play. O estoque precisa separar outro.`);
  }
  if (st === 'em_rota') await exigirContratoDaSaida(env, u, { ...p, cilindro_entrega_id: cilEnt }, os);
  if (st === 'em_rota' && p.status !== 'em_rota' && ['entrega', 'troca'].includes(p.tipo) && (os.escopo || 'gas') !== 'decoracao' && !cilEnt) {
    throw new Erro(409, `${os.numero} ainda não tem cilindro separado. O estoque precisa separar antes de sair.`);
  }
  const ops = [
    env.DB.prepare(`UPDATE rotas_paradas SET status = ?, motorista_id = ?, data_programada = ?, hora_programada = COALESCE(?, hora_programada), prioridade = ?, cilindro_entrega_id = ?, cilindro_recolha_id = ?, contrato_id = ?, modalidade = ?, taxa_entrega = ?, entregador_app = COALESCE(?, entregador_app), saiu_em = CASE WHEN ? = 'em_rota' THEN COALESCE(saiu_em, datetime('now')) ELSE saiu_em END, ocorrencia = COALESCE(?, ocorrencia), obs = COALESCE(?, obs) WHERE id = ?`)
      .bind(st, b.motorista_id !== undefined ? (b.motorista_id ? Number(b.motorista_id) : null) : p.motorista_id,
        limpo(b.data_programada) || p.data_programada, limpo(b.hora_programada), b.prioridade || p.prioridade, cilEnt, cilRec, ctrNovo, modNova, taxaNova, limpo(b.entregador_app), st, limpo(b.ocorrencia), limpo(b.obs), id),
  ];
  if (st === 'em_rota') {
    ops.push(env.DB.prepare(`UPDATE ordens_servico SET status = 'em_rota', saiu_em = COALESCE(saiu_em, datetime('now')) WHERE id = ?`).bind(os.id));
  } else if (st === 'cancelado') {
    ops.push(env.DB.prepare(`UPDATE ordens_servico SET status = 'cancelada', cancelada_em = datetime('now'), motivo_cancelamento = COALESCE(?, motivo_cancelamento) WHERE id = ?`).bind(limpo(b.ocorrencia) || limpo(b.obs), os.id));
  } else if (st === 'frustrado') {
    ops.push(env.DB.prepare(`UPDATE ordens_servico SET status = 'aberta' WHERE id = ?`).bind(os.id));
  } else if (p.status === 'em_rota') {
    // Voltou para a fila antes de concluir: OS, cilindro de saída e cilindro a recolher voltam juntos.
    ops.push(env.DB.prepare(`UPDATE ordens_servico SET status = 'aberta', saiu_em = NULL WHERE id = ?`).bind(os.id));
    ops.push(env.DB.prepare(`UPDATE rotas_paradas SET saiu_em = NULL WHERE id = ?`).bind(id));
    if (p.cilindro_entrega_id) ops.push(env.DB.prepare(`UPDATE cilindros SET localizacao = 'na_play', situacao_com = 'reservado', ultima_mov_em = datetime('now') WHERE id = ? AND localizacao = 'em_transporte' AND situacao_com = 'reservado'`).bind(p.cilindro_entrega_id));
    if (p.cilindro_recolha_id) ops.push(env.DB.prepare(`UPDATE cilindros SET localizacao = 'no_cliente', situacao_com = 'em_comodato', ultima_mov_em = datetime('now') WHERE id = ? AND localizacao = 'em_transporte' AND situacao_com = 'aguardando_retirada' AND cliente_id IS NOT NULL`).bind(p.cilindro_recolha_id));
  }
  // Ao sair para a rua: saída entra em EM ENTREGA e recolha entra em EM RETIRADA
  if (st === 'em_rota' && cilEnt) {
    ops.push(env.DB.prepare(`UPDATE cilindros SET localizacao = 'em_transporte', situacao_com = 'reservado', ultima_mov_em = datetime('now') WHERE id = ? AND localizacao IN ('na_play','em_transporte')`).bind(cilEnt));
  }
  if (st === 'em_rota' && cilRec) {
    ops.push(env.DB.prepare(`UPDATE cilindros SET localizacao = 'em_transporte', situacao_com = 'aguardando_retirada', ultima_mov_em = datetime('now') WHERE id = ? AND localizacao IN ('no_cliente','em_transporte')`).bind(cilRec));
  }
  // Ao cancelar ou frustrar: devolve saída p/ NA PLAY e recolha p/ NO CLIENTE (nunca fica preso em rota)
  if ((st === 'cancelado' || st === 'frustrado') && p.cilindro_entrega_id) {
    ops.push(env.DB.prepare(`UPDATE cilindros SET localizacao = 'na_play', situacao_com = 'disponivel', ultima_mov_em = datetime('now') WHERE id = ? AND localizacao IN ('na_play','em_transporte') AND situacao_com IN ('reservado','disponivel')`).bind(p.cilindro_entrega_id));
  }
  if ((st === 'cancelado' || st === 'frustrado') && p.cilindro_recolha_id) {
    ops.push(env.DB.prepare(`UPDATE cilindros SET localizacao = 'no_cliente', situacao_com = 'em_comodato', ultima_mov_em = datetime('now') WHERE id = ? AND localizacao = 'em_transporte' AND situacao_com = 'aguardando_retirada'`).bind(p.cilindro_recolha_id));
  }
  if (trocouSaida && cilEnt) ops.push(env.DB.prepare(`UPDATE cilindros SET situacao_com = 'reservado', ultima_mov_em = datetime('now') WHERE id = ? AND propriedade = 'play' AND localizacao = 'na_play'`).bind(cilEnt));
  if (trocouSaida && p.cilindro_entrega_id) ops.push(env.DB.prepare(`UPDATE cilindros SET situacao_com = 'disponivel', ultima_mov_em = datetime('now') WHERE id = ? AND localizacao = 'na_play' AND situacao_com = 'reservado'`).bind(p.cilindro_entrega_id));
  if (b.regulador !== undefined) ops.push(env.DB.prepare(`UPDATE rotas_paradas SET regulador = ? WHERE id = ?`).bind(b.regulador ? 1 : 0, id));
  if (pzNovo) ops.push(env.DB.prepare(`UPDATE rotas_paradas SET prazo = ?, prazo_dias = ? WHERE id = ?`).bind(pzNovo.prazo, pzNovo.dias, id));
  await env.DB.batch(ops);
  if (p.cilindro_entrega_id && ['entrega', 'troca'].includes(p.tipo) && (trocouSaida || st === 'cancelado')) {
    await Ctr.soltarCilindroDaSaida(env, u, p.cliente_id, p.cilindro_entrega_id, st === 'cancelado' ? `${os.numero} cancelada` : `Cilindro trocado antes da saída na ${os.numero}`);
  }
  const contratoSaida = cilEnt && (trocouSaida || pzNovo || b.regulador !== undefined) && !['cancelado', 'frustrado'].includes(st) ? await Ctr.contratoDaSaida(env, u, id, { gerar: true }) : null;
  await registrar(env, u.id, 'parada_atualizada', `rota #${id}`, `${p.status} → ${st}`, { motivo: b.ocorrencia || b.obs });

  // Destravamento automático p/ Wagner: se a produção já terminou mas estava aguardando cilindro/contrato, libera na hora!
  let destravouWagner = false;
  if (st === 'aguardando_producao' && os?.id) {
    const prod = await env.DB.prepare(`SELECT * FROM os_producao WHERE os_id = ?`).bind(os.id).first();
    const prodPronta = prod
      && prod.status_separacao === 'concluido'
      && prod.status_montagem === 'concluido'
      && (prod.status_personalizacao === 'nao_aplica' || prod.status_personalizacao === 'concluido');
    if (prodPronta) {
      const cliReg = p.cliente_id ? await env.DB.prepare(`SELECT regime_cilindros FROM clientes WHERE id = ?`).bind(p.cliente_id).first('regime_cilindros') : null;
      const exigeGas = ['mista', 'gas'].includes(os.escopo) && p.tipo !== 'retirada' && cliReg !== 'casco_cliente';
      let ctrOk = !exigeGas;
      let ctrIdOk = ctrNovo;
      if (exigeGas) {
        const cAss = await Ctr.buscarContratoAssinadoCliente(env, p.cliente_id, ctrNovo, cilEnt);
        if (cAss) { ctrOk = true; ctrIdOk = cAss.id; }
      }
      const cilOk = !exigeGas || Boolean(cilEnt);
      if (cilOk && ctrOk) {
        const novoSt = (b.motorista_id || p.motorista_id || cilEnt) ? 'programado' : 'pendente';
        await env.DB.batch([
          env.DB.prepare(`UPDATE rotas_paradas SET status = ?, contrato_id = COALESCE(?, contrato_id) WHERE id = ?`).bind(novoSt, ctrIdOk, id),
          env.DB.prepare(`UPDATE os_producao SET bloqueio_expedicao = NULL, atualizado_em = datetime('now') WHERE id = ?`).bind(prod.id),
        ]);
        await registrar(env, u.id, 'producao_para_expedicao', os.numero, `Destravado automaticamente para o Wagner (cilindro + contrato OK)`);
        destravouWagner = true;
      } else if (exigeGas) {
        const mot = [];
        if (!cilOk) mot.push('Falta vincular cilindro cheio (Álvaro)');
        if (!ctrOk) mot.push('Falta contrato assinado pelo cliente');
        await env.DB.prepare(`UPDATE os_producao SET bloqueio_expedicao = ?, atualizado_em = datetime('now') WHERE id = ?`).bind(mot.join(' · '), prod.id).run();
      }
    }
  }
  if (p.tarefa_id) await (await import('./tarefas.js')).sincronizarParada(env, u, id);
  return { ok: true, status: destravouWagner ? 'programado' : st, destravado_expedicao: destravouWagner, contrato_saida: contratoSaida };
}

// Sem contrato assinado que cite o cilindro, ninguém sai nem entrega. Vale para todas as funções.
async function exigirContratoDaSaida(env, u, p, os) {
  if (!['entrega', 'troca'].includes(p.tipo) || !p.cilindro_entrega_id) return;
  const c = await buscarCilindro(env, p.cilindro_entrega_id);
  if (c.propriedade !== 'play' || await Ctr.buscarContratoAssinadoCliente(env, p.cliente_id, p.contrato_id, c.id)) return;
  await registrar(env, u?.id, 'acesso_negado', os.numero, `Saída do ${c.codigo} sem contrato assinado`);
  throw new Erro(409, `Falta o cliente assinar o contrato do cilindro ${c.codigo}. Abra a ${os.numero} e colha a assinatura.`);
}

export async function concluirParada(env, u, id, b, opc = {}) {
  if (!u?.gestao && !pode(u, 'logistica') && !pode(u, 'operacoes_externas')) {
    await registrar(env, u?.id, 'acesso_negado', `rota #${id}`, 'Tentativa de concluir parada sem permissão de logística/motorista');
    throw new Erro(403, 'Somente estoque, motorista ou gestão podem concluir paradas da rota.');
  }
  const p = await env.DB.prepare(`SELECT * FROM rotas_paradas WHERE id = ?`).bind(id).first();
  if (!p) throw new Erro(404, 'Parada da rota não encontrada.');
  if (p.status === 'cancelado') throw new Erro(409, 'Esta parada foi cancelada e não pode ser concluída.');
  if (p.status === 'concluido') return { ok: true, ja_concluida: true };

  const os = await garantirOSParada(env, p, u);
  const tipoOp = p.tipo === 'devolucao' ? 'retirada' : p.tipo;
  let pedidoGestor = limpo(b.pedido_gestor) || limpo(p.pedido_gestor) || limpo(os.pedido_gestor);
  if (tipoOp === 'entrega' || tipoOp === 'troca') {
    const pv = validarPedidoGestor(pedidoGestor, true);
    if (!pv.ok) throw new Erro(400, pv.erro);
    pedidoGestor = pv.valor;
    if (pedidoGestor !== p.pedido_gestor || pedidoGestor !== os.pedido_gestor) {
      await env.DB.batch([
        env.DB.prepare(`UPDATE rotas_paradas SET pedido_gestor = ? WHERE id = ?`).bind(pedidoGestor, id),
        env.DB.prepare(`UPDATE ordens_servico SET pedido_gestor = ? WHERE id = ?`).bind(pedidoGestor, os.id),
      ]);
    }
  }

  let fotoComp = null;
  if (b.foto_comprovante !== undefined && b.foto_comprovante !== null && String(b.foto_comprovante).trim() !== '') {
    const rawFoto = String(b.foto_comprovante).trim();
    if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(rawFoto)) {
      throw new Erro(400, 'Foto comprovante inválida. Envie uma imagem JPG, PNG ou WebP.');
    }
    if (rawFoto.length > 450000) {
      throw new Erro(400, 'Foto comprovante muito grande (máximo ~300 KB após compactação).');
    }
    fotoComp = rawFoto;
  }

  const prova = lerProva(b);
  if (prova.recebedor && !limpo(b.evidencia)) b = { ...b, evidencia: `Recebido por ${prova.recebedor}` };

  const cilSai = b.cilindro_entrega || p.cilindro_entrega_id;
  const cilRet = b.cilindro_recolha || p.cilindro_recolha_id;
  if (b.cilindro_entrega && p.cilindro_entrega_id && (await buscarCilindro(env, b.cilindro_entrega)).id !== Number(p.cilindro_entrega_id)) {
    throw new Erro(409, 'O cilindro é outro. Volte, troque na separação e colha a assinatura do contrato novo.');
  }
  if (cilSai) await exigirContratoDaSaida(env, u, { ...p, cilindro_entrega_id: (await buscarCilindro(env, cilSai)).id }, os);
  // O cilindro desta retirada já voltou por outro caminho (balcão ou outra OS): só falta dar baixa na OS.
  if (tipoOp === 'retirada' && cilRet) {
    const cr = await buscarCilindro(env, cilRet), er = derivarEstado3D(cr);
    const jaRecolhido = er.localizacao === 'em_transporte' && !cr.cliente_id;
    if (er.localizacao === 'na_play' || jaRecolhido) {
      const nota = `${cr.codigo} já havia voltado para a Play. Baixa da OS sem nova movimentação.`;
      await env.DB.batch([
        env.DB.prepare(`UPDATE rotas_paradas SET status = 'concluido', evidencia = ?, concluido_em = datetime('now'), concluido_por = ? WHERE id = ?`).bind(nota, u.id, id),
        env.DB.prepare(`UPDATE ordens_servico SET status = 'concluida', concluida_em = datetime('now'), concluida_por = ? WHERE id = ?`).bind(u.id, os.id),
      ]);
      await registrar(env, u.id, 'retirada_ja_recebida', os.numero, nota);
      return { ok: true, ja_recebido: true, os_id: os.id, os_numero: os.numero, aviso: nota };
    }
  }
  const temCilindroNaParada = Boolean(cilSai || cilRet || (os.escopo || 'gas') !== 'decoracao');
  const entregadorApp = limpo(b.entregador_app) || p.entregador_app || null;
  let opRes = null;
  if (temCilindroNaParada) {
    const condRet = b.condicao_retorno || b.condicao_op || 'vazio';
    opRes = await registrarOperacao(env, u, {
      idempotency_key: `parada-${id}`,
      tipo: tipoOp,
      cliente_id: p.cliente_id,
      cilindro_saida: cilSai,
      cilindro_retorno: cilRet,
      condicao_retorno: condRet,
      condicao_op: condRet,
      gas_m3: b.nao_aferido ? 'nao_aferido' : (b.gas_m3 !== undefined && b.gas_m3 !== '' ? b.gas_m3 : undefined),
      bar: b.bar,
      nao_aferido: !!b.nao_aferido,
      motivo: b.motivo || b.obs,
      concluir_recebimento: (!u.gestao && !pode(u, 'operacoes') && ['motorista', 'entrega'].includes(u.funcao)) ? false : true,
      contrato_id: p.contrato_id || undefined,
      dias_livres: p.prazo_dias ?? undefined,
      regime: p.prazo ? (p.prazo === 'livre' ? 'troca_livre' : 'comodato') : undefined,
      os_id: os.id,
      pedido_gestor: pedidoGestor,
      obs: b.obs || p.obs || `Concluído na expedição #${id}`,
      evidencia: b.evidencia || (entregadorApp ? `Entregue via ${entregadorApp} · conf. ${u.nome}` : `Confirmado por ${u.nome}`),
    }, { ...opc, prazoAutorizado: Boolean(p.prazo) }); // o prazo foi conferido quando a OS abriu
  } else {
    await registrar(env, u.id, 'expedicao_concluida', os.numero || `parada #${id}`, `${p.modalidade || 'entrega_play'}${entregadorApp ? ` · ${entregadorApp}` : ''}${b.evidencia ? ` · ${b.evidencia}` : ''}`);
  }

  await env.DB.batch([
    env.DB.prepare(`UPDATE rotas_paradas SET status = 'concluido', operacao_id = ?, entregador_app = COALESCE(?, entregador_app), evidencia = ?, foto_comprovante = COALESCE(?, foto_comprovante), ocorrencia = COALESCE(?, ocorrencia), concluido_em = datetime('now'), concluido_por = ? WHERE id = ?`)
      .bind(opRes?.operacao?.id || null, entregadorApp, limpo(b.evidencia) || (entregadorApp ? `Retirado/Entregue: ${entregadorApp}` : `Confirmado por ${u.nome}`), fotoComp, limpo(b.obs), u.id, id),
    env.DB.prepare(`UPDATE ordens_servico SET status = 'concluida', concluida_em = datetime('now'), concluida_por = ? WHERE id = ?`)
      .bind(u.id, os.id),
  ]);
  const notaStatus = await arquivarNota(env, u, { parada: p, os, comodatoId: opRes?.comodato_id || opRes?.operacao?.comodato_id || null, prova, foto: fotoComp, cilindros: { sai: opRes?.operacao?.cilindro_saida_id || null, volta: opRes?.operacao?.cilindro_retorno_id || null }, contratoId: opRes?.contrato_id || opRes?.operacao?.contrato_id || null });
  if (p.tarefa_id) await (await import('./tarefas.js')).sincronizarParada(env, u, id);
  return { ok: true, operacao_id: opRes?.operacao?.id || null, contrato_id: opRes?.contrato_id || null, os_id: os.id, os_numero: os.numero, tem_foto_comprovante: Boolean(fotoComp), nota_status: notaStatus };
}

export async function obterFotoParada(env, id) {
  const row = await env.DB.prepare(`
    SELECT p.id, p.foto_comprovante, p.evidencia, p.concluido_em, p.tipo, p.status,
      cl.nome cliente_nome, o.numero os_numero
    FROM rotas_paradas p
    LEFT JOIN clientes cl ON cl.id = p.cliente_id
    LEFT JOIN ordens_servico o ON o.id = p.os_id
    WHERE p.id = ?
  `).bind(Number(id)).first();
  if (!row) throw new Erro(404, 'Parada não encontrada.');
  return row;
}

// ---------- INVENTÁRIO E CONCILIAÇÃO FÍSICA POR QR CODE (AUDITÁVEL E ANTIFRAUDE) ----------
export async function listarInventarios(env) {
  return (await env.DB.prepare(`
    SELECT s.*,
      uc.nome criado_nome,
      uf.nome fechado_nome,
      ue.nome editado_nome,
      ux.nome excluido_nome
    FROM inventario_sessoes s
    LEFT JOIN usuarios uc ON uc.id = s.criado_por
    LEFT JOIN usuarios uf ON uf.id = s.fechado_por
    LEFT JOIN usuarios ue ON ue.id = s.editado_por
    LEFT JOIN usuarios ux ON ux.id = s.excluido_por
    ORDER BY s.id DESC LIMIT 60
  `).all()).results;
}

export async function iniciarInventario(env, u, b = {}) {
  if (!pode(u, 'inventario') && !u.gestao) {
    await registrar(env, u?.id, 'acesso_negado', 'inventario_iniciar', 'Tentativa sem permissão de iniciar inventário');
    throw new Erro(403, 'Sem acesso para iniciar inventário.');
  }
  const tipo = ['completo', 'ciclico', 'abertura'].includes(b.tipo) ? b.tipo : 'completo';
  if (tipo === 'abertura' && !u.gestao) {
    await registrar(env, u?.id, 'acesso_negado', 'inventario_abertura', 'Apenas a gestão pode abrir inventário de abertura');
    throw new Erro(403, 'Só a gestão pode iniciar um inventário de abertura.');
  }
  const loc = LOCALIZACOES.includes(b.localizacao) ? b.localizacao : 'na_play';
  const esperados = (await env.DB.prepare(`SELECT id, codigo, localizacao, condicao_op FROM cilindros WHERE localizacao = ? AND condicao_op != 'baixado'`).bind(loc).all()).results;
  const r = await env.DB.prepare(`INSERT INTO inventario_sessoes (tipo, localizacao, esperados_qtd, obs, criado_por) VALUES (?,?,?,?,?)`)
    .bind(tipo, loc, esperados.length, limpo(b.obs), u.id).run();
  const sessId = r.meta.last_row_id;
  if (esperados.length) {
    const ops = esperados.map((c) => env.DB.prepare(`INSERT INTO inventario_itens (sessao_id, cilindro_id, codigo, esperado, encontrado, localizacao_registrada, divergencia) VALUES (?,?,?,1,0,?, 'falta')`)
      .bind(sessId, c.id, c.codigo, c.localizacao));
    for (let i = 0; i < ops.length; i += 60) await env.DB.batch(ops.slice(i, i + 60));
  }
  await registrar(env, u.id, 'inventario_iniciado', `sessao #${sessId}`, `${tipo} · ${LABELS_LOCALIZACAO[loc]} (${esperados.length} esperados)`);
  return detalheInventario(env, sessId);
}

// Nível 3 (GESTAO.md): inventário cíclico automático — sorteia cilindros na Play priorizando os há mais tempo sem contagem (fecha 1 volta por mês útil).
export async function iniciarInventarioCiclico(env, u, b = {}) {
  if (!pode(u, 'inventario') && !u.gestao) {
    await registrar(env, u?.id, 'acesso_negado', 'inventario_ciclico', 'Tentativa sem permissão de iniciar inventário cíclico');
    throw new Erro(403, 'Sem acesso para iniciar inventário cíclico.');
  }
  const loc = LOCALIZACOES.includes(b.localizacao) ? b.localizacao : 'na_play';
  const candidatos = (await env.DB.prepare(`
    SELECT c.id, c.codigo, c.localizacao, c.condicao_op,
      (SELECT max(i.escaneado_em) FROM inventario_itens i JOIN inventario_sessoes s ON s.id = i.sessao_id
       WHERE i.cilindro_id = c.id AND i.encontrado = 1 AND COALESCE(s.excluido, 0) = 0 AND COALESCE(i.excluido, 0) = 0) ultima_contagem
    FROM cilindros c
    WHERE c.localizacao = ? AND c.condicao_op != 'baixado'
    ORDER BY (ultima_contagem IS NOT NULL) ASC, ultima_contagem ASC, c.id ASC
  `).bind(loc).all()).results;
  if (!candidatos.length) throw new Erro(400, 'Nenhum cilindro encontrado neste local para sorteio cíclico.');

  const qtdAuto = Math.max(5, Math.ceil(candidatos.length / 22));
  const qtdSolic = parseInt(b.quantidade || 0, 10);
  const qtd = Math.min(candidatos.length, Math.max(1, Math.min(100, qtdSolic > 0 ? qtdSolic : qtdAuto)));
  const sorteados = candidatos.slice(0, qtd);

  const obs = limpo(b.obs) || `Inventário cíclico do dia (${qtd} de ${candidatos.length} cilindros · ciclo ~22 dias úteis)`;
  const r = await env.DB.prepare(`INSERT INTO inventario_sessoes (tipo, localizacao, esperados_qtd, obs, criado_por) VALUES ('ciclico',?,?,?,?)`)
    .bind(loc, sorteados.length, obs, u.id).run();
  const sessId = r.meta.last_row_id;
  const ops = sorteados.map((c) => env.DB.prepare(`INSERT INTO inventario_itens (sessao_id, cilindro_id, codigo, esperado, encontrado, localizacao_registrada, divergencia) VALUES (?,?,?,1,0,?, 'falta')`)
    .bind(sessId, c.id, c.codigo, c.localizacao));
  for (let i = 0; i < ops.length; i += 60) await env.DB.batch(ops.slice(i, i + 60));

  await registrar(env, u.id, 'inventario_ciclico_iniciado', `sessao #${sessId}`, `${qtd}/${candidatos.length} cilindros sorteados (${LABELS_LOCALIZACAO[loc]})`);
  return detalheInventario(env, sessId);
}

export async function escanearInventario(env, u, sessId, b) {
  if (!pode(u, 'inventario') && !u.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `inventario #${sessId}`, 'Tentativa sem permissão de escanear inventário');
    throw new Erro(403, 'Sem permissão para bipar cilindros no inventário.');
  }
  const s = await env.DB.prepare(`SELECT * FROM inventario_sessoes WHERE id = ? AND status = 'aberta' AND COALESCE(excluido, 0) = 0`).bind(sessId).first();
  if (!s) throw new Erro(404, 'Sessão de inventário aberta não encontrada (pode estar fechada ou excluída).');
  const cil = await buscarCilindro(env, b.codigo || b.cilindro_id);
  const est = derivarEstado3D(cil);

  let barLido = null;
  let gasMedido = null;
  if (b.bar !== undefined && b.bar !== null && b.bar !== '') {
    const barVal = Number(b.bar);
    if (!Number.isFinite(barVal) || barVal < 0) throw new Erro(400, 'Leitura do manômetro (bar) inválida.');
    const bc = await barCheioDoTipo(env, cil.tipo);
    barLido = barVal;
    gasMedido = m3PeloManometro(cil.m3, barVal, bc);
  }
  const condEncontrada = gasMedido != null
    ? condicaoPorVolume(gasMedido, cil.m3, b.condicao_op)
    : (CONDICOES_OP.includes(b.condicao_op) ? b.condicao_op : est.condicao_op);

  const gasDif = gasMedido != null && cil.gas_m3 != null && Math.abs(gasMedido - num(cil.gas_m3)) > 0.15;
  const ja = await env.DB.prepare(`SELECT * FROM inventario_itens WHERE sessao_id = ? AND cilindro_id = ?`).bind(sessId, cil.id).first();

  if (ja) {
    if (ja.excluido) throw new Erro(400, `Item ${cil.codigo} foi excluído pela gestão neste inventário e não pode ser alterado sem edição da gestão.`);
    const div = ja.esperado ? (condEncontrada !== est.condicao_op || gasDif ? 'condicao_diferente' : null) : 'sobra';
    await env.DB.prepare(`UPDATE inventario_itens SET encontrado = 1, condicao_encontrada = ?, bar_lido = COALESCE(?, bar_lido), gas_m3_medido = COALESCE(?, gas_m3_medido), divergencia = ?, escaneado_em = datetime('now') WHERE id = ?`)
      .bind(condEncontrada, barLido, gasMedido, div, ja.id).run();
  } else {
    await env.DB.prepare(`INSERT INTO inventario_itens (sessao_id, cilindro_id, codigo, esperado, encontrado, localizacao_registrada, condicao_encontrada, bar_lido, gas_m3_medido, divergencia, escaneado_em) VALUES (?,?,?,0,1,?,?,?,?, 'sobra',datetime('now'))`)
      .bind(sessId, cil.id, cil.codigo, est.localizacao, condEncontrada, barLido, gasMedido).run();
  }
  await recalcularSessaoInv(env, sessId);
  return detalheInventario(env, sessId);
}

export async function editarInventario(env, u, sessId, b) {
  if (!u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `inventario #${sessId}`, 'Tentativa de editar inventário sem permissão de gestão');
    throw new Erro(403, 'Só a gestão pode editar inventário.');
  }
  const motivo = String(b?.motivo || '').trim();
  if (motivo.length < 4) throw new Erro(400, 'Informe o motivo obrigatório para editar o inventário (mínimo 4 caracteres).');
  const s = await env.DB.prepare(`SELECT * FROM inventario_sessoes WHERE id = ?`).bind(sessId).first();
  if (!s) throw new Erro(404, 'Inventário não encontrado.');
  if (s.excluido || s.status === 'excluido') throw new Erro(400, 'Inventário excluído (anulado) não pode ser editado; permanece bloqueado para auditoria.');

  const novaObs = b.obs !== undefined ? limpo(b.obs) : s.obs;
  const novoStatus = b.reabrir ? 'aberta' : (b.fechar ? 'fechada' : s.status);
  const novaLoc = b.localizacao && LOCALIZACOES.includes(b.localizacao) ? b.localizacao : s.localizacao;

  const antes = { localizacao: s.localizacao, status: s.status, obs: s.obs };
  const depois = { localizacao: novaLoc, status: novoStatus, obs: novaObs };

  await env.DB.prepare(`
    UPDATE inventario_sessoes
    SET localizacao = ?, status = ?, obs = ?,
        editado = 1, editado_por = ?, editado_em = datetime('now'), editado_motivo = ?,
        edicoes_qtd = COALESCE(edicoes_qtd, 0) + 1
    WHERE id = ?
  `).bind(novaLoc, novoStatus, novaObs, u.id, motivo, sessId).run();

  await registrar(env, u.id, 'inventario_editado', `sessao #${sessId}`, `Inventário #${sessId} editado (${s.status} → ${novoStatus})`, {
    antes, depois, motivo,
  });
  return detalheInventario(env, sessId);
}

export async function excluirInventario(env, u, sessId, b) {
  if (!u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `inventario #${sessId}`, 'Tentativa de excluir inventário sem permissão de gestão');
    throw new Erro(403, 'Só a gestão pode excluir (anular) inventário.');
  }
  const motivo = String(b?.motivo || '').trim();
  if (motivo.length < 4) throw new Erro(400, 'Informe o motivo obrigatório para excluir o inventário (mínimo 4 caracteres).');
  const s = await env.DB.prepare(`SELECT * FROM inventario_sessoes WHERE id = ?`).bind(sessId).first();
  if (!s) throw new Erro(404, 'Inventário não encontrado.');
  if (s.excluido || s.status === 'excluido') throw new Erro(400, 'Este inventário já foi excluído/anulado.');

  const antes = { id: s.id, localizacao: s.localizacao, status: s.status, esperados_qtd: s.esperados_qtd, escaneados_qtd: s.escaneados_qtd, divergencias_qtd: s.divergencias_qtd, obs: s.obs };

  // Soft-delete permanente: NUNCA apaga do banco para preservar prova de auditoria
  await env.DB.prepare(`
    UPDATE inventario_sessoes
    SET status = 'excluido', excluido = 1, excluido_por = ?, excluido_em = datetime('now'), excluido_motivo = ?
    WHERE id = ?
  `).bind(u.id, motivo, sessId).run();

  await registrar(env, u.id, 'inventario_excluido', `sessao #${sessId}`, `Inventário #${sessId} marcado como EXCLUÍDO/ANULADO`, {
    antes, depois: { ...antes, status: 'excluido', excluido: 1 }, motivo,
  });
  return detalheInventario(env, sessId);
}

export async function editarItemInventario(env, u, itemId, b) {
  if (!u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `inventario_item #${itemId}`, 'Tentativa de editar item de inventário sem permissão de gestão');
    throw new Erro(403, 'Só a gestão pode editar itens de inventário.');
  }
  const motivo = String(b?.motivo || '').trim();
  if (motivo.length < 4) throw new Erro(400, 'Informe o motivo obrigatório para editar o item (mínimo 4 caracteres).');
  const it = await env.DB.prepare(`SELECT i.*, s.excluido sess_excluido FROM inventario_itens i JOIN inventario_sessoes s ON s.id = i.sessao_id WHERE i.id = ?`).bind(itemId).first();
  if (!it) throw new Erro(404, 'Item de inventário não encontrado.');
  if (it.sess_excluido) throw new Erro(400, 'Inventário excluído não aceita edições.');

  const novoEnc = b.encontrado !== undefined ? (b.encontrado ? 1 : 0) : it.encontrado;
  const novaCond = b.condicao_encontrada && CONDICOES_OP.includes(b.condicao_encontrada) ? b.condicao_encontrada : it.condicao_encontrada;
  let novaDiv = it.divergencia;
  if (b.divergencia !== undefined) {
    novaDiv = b.divergencia || null;
  } else if (!novoEnc && it.esperado) {
    novaDiv = 'falta';
  } else if (novoEnc && !it.esperado) {
    novaDiv = 'sobra';
  } else if (novoEnc && it.esperado) {
    const cil = await env.DB.prepare(`SELECT condicao_op FROM cilindros WHERE id = ?`).bind(it.cilindro_id).first();
    novaDiv = novaCond && cil && novaCond !== cil.condicao_op ? 'condicao_diferente' : null;
  }

  const antes = { codigo: it.codigo, encontrado: it.encontrado, condicao_encontrada: it.condicao_encontrada, divergencia: it.divergencia };
  const depois = { codigo: it.codigo, encontrado: novoEnc, condicao_encontrada: novaCond, divergencia: novaDiv };

  await env.DB.batch([
    env.DB.prepare(`
      UPDATE inventario_itens
      SET encontrado = ?, condicao_encontrada = ?, divergencia = ?,
          editado = 1, editado_por = ?, editado_em = datetime('now'), editado_motivo = ?
      WHERE id = ?
    `).bind(novoEnc, novaCond, novaDiv, u.id, motivo, itemId),
    env.DB.prepare(`
      UPDATE inventario_sessoes
      SET editado = 1, editado_por = ?, editado_em = datetime('now'), editado_motivo = ?,
          edicoes_qtd = COALESCE(edicoes_qtd, 0) + 1
      WHERE id = ?
    `).bind(u.id, `Item ${it.codigo}: ${motivo}`, it.sessao_id),
  ]);
  await recalcularSessaoInv(env, it.sessao_id);
  await registrar(env, u.id, 'inventario_item_editado', `sessao #${it.sessao_id} · ${it.codigo}`, `Item ${it.codigo} editado no inventário #${it.sessao_id}`, {
    antes, depois, motivo,
  });
  return detalheInventario(env, it.sessao_id);
}

export async function excluirItemInventario(env, u, itemId, b) {
  if (!u?.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `inventario_item #${itemId}`, 'Tentativa de excluir item de inventário sem permissão de gestão');
    throw new Erro(403, 'Só a gestão pode excluir item de inventário.');
  }
  const motivo = String(b?.motivo || '').trim();
  if (motivo.length < 4) throw new Erro(400, 'Informe o motivo obrigatório para excluir o item (mínimo 4 caracteres).');
  const it = await env.DB.prepare(`SELECT i.*, s.excluido sess_excluido FROM inventario_itens i JOIN inventario_sessoes s ON s.id = i.sessao_id WHERE i.id = ?`).bind(itemId).first();
  if (!it) throw new Erro(404, 'Item de inventário não encontrado.');
  if (it.sess_excluido) throw new Erro(400, 'Inventário já está excluído.');

  const antes = { codigo: it.codigo, esperado: it.esperado, encontrado: it.encontrado, divergencia: it.divergencia };
  await env.DB.batch([
    env.DB.prepare(`
      UPDATE inventario_itens
      SET excluido = 1, excluido_por = ?, excluido_em = datetime('now'), excluido_motivo = ?,
          editado = 1, editado_por = ?, editado_em = datetime('now'), editado_motivo = ?
      WHERE id = ?
    `).bind(u.id, motivo, u.id, motivo, itemId),
    env.DB.prepare(`
      UPDATE inventario_sessoes
      SET editado = 1, editado_por = ?, editado_em = datetime('now'), editado_motivo = ?,
          edicoes_qtd = COALESCE(edicoes_qtd, 0) + 1
      WHERE id = ?
    `).bind(u.id, `Item ${it.codigo} excluído: ${motivo}`, it.sessao_id),
  ]);
  await recalcularSessaoInv(env, it.sessao_id);
  await registrar(env, u.id, 'inventario_item_excluido', `sessao #${it.sessao_id} · ${it.codigo}`, `Item ${it.codigo} marcado como EXCLUÍDO no inventário #${it.sessao_id}`, {
    antes, depois: { ...antes, excluido: 1 }, motivo,
  });
  return detalheInventario(env, it.sessao_id);
}

export async function aprovarDivergenciaInventario(env, u, itemId, b) {
  if (!pode(u, 'inventario_aprovar') && !u.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `inventario_item #${itemId}`, 'Tentativa de aprovar divergência de inventário sem permissão de gestão');
    throw new Erro(403, 'Somente Gestor ou Administrador aprova ajustes de inventário.');
  }
  const just = String(b.justificativa || '').trim();
  if (just.length < 4) throw new Erro(400, 'Informe a justificativa obrigatória para aprovar a conciliação.');
  const it = await env.DB.prepare(`SELECT i.*, s.localizacao sess_loc, s.excluido sess_excluido, s.criado_por sess_criado_por FROM inventario_itens i JOIN inventario_sessoes s ON s.id = i.sessao_id WHERE i.id = ?`).bind(itemId).first();
  if (!it) throw new Erro(404, 'Item de inventário não encontrado.');
  if (it.sess_excluido || it.excluido) throw new Erro(400, 'Não é possível aprovar item de inventário excluído.');
  if (!u.gestao && it.sess_criado_por && Number(it.sess_criado_por) === Number(u.id)) {
    await registrar(env, u.id, 'acesso_negado', `inventario_item #${itemId}`, 'Tentativa de auto-aprovação de inventário bloqueada');
    throw new Erro(403, 'Quem contou o inventário não pode aprovar a própria divergência.');
  }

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
      gas_m3: it.gas_m3_medido != null ? it.gas_m3_medido : undefined,
      situacao_com: it.sess_loc === 'na_play' ? 'disponivel' : 'sem_vinculo',
      obs: `Inventário #${it.sessao_id} (condição/gás conciliado): ${just}`,
    });
  }
  await env.DB.prepare(`UPDATE inventario_itens SET aprovado_em = datetime('now'), aprovado_por = ?, justificativa = ? WHERE id = ?`).bind(u.id, just, itemId).run();
  await recalcularSessaoInv(env, it.sessao_id);
  return detalheInventario(env, it.sessao_id);
}

export async function fecharInventario(env, u, sessId) {
  if (!pode(u, 'inventario') && !u.gestao) {
    await registrar(env, u?.id, 'acesso_negado', `inventario #${sessId}`, 'Tentativa sem permissão de fechar inventário');
    throw new Erro(403, 'Sem permissão para encerrar inventário.');
  }
  const s = await env.DB.prepare(`SELECT * FROM inventario_sessoes WHERE id = ?`).bind(sessId).first();
  if (!s) throw new Erro(404, 'Inventário não encontrado.');
  if (s.excluido || s.status === 'excluido') throw new Erro(400, 'Inventário excluído não pode ser encerrado.');
  await recalcularSessaoInv(env, sessId);
  await env.DB.prepare(`UPDATE inventario_sessoes SET status = 'fechada', fechado_por = ?, fechado_em = datetime('now') WHERE id = ?`).bind(u.id, sessId).run();
  await registrar(env, u.id, 'inventario_fechado', `sessao #${sessId}`, `Inventário #${sessId} encerrado`);
  return detalheInventario(env, sessId);
}

async function recalcularSessaoInv(env, sessId) {
  const r = await env.DB.prepare(`
    SELECT
      sum(CASE WHEN COALESCE(excluido, 0) = 0 AND esperado = 1 THEN 1 ELSE 0 END) esp,
      sum(CASE WHEN COALESCE(excluido, 0) = 0 AND encontrado = 1 THEN 1 ELSE 0 END) esc,
      sum(CASE WHEN COALESCE(excluido, 0) = 0 AND divergencia IS NOT NULL AND aprovado_em IS NULL THEN 1 ELSE 0 END) div,
      sum(CASE WHEN COALESCE(excluido, 0) = 0 AND encontrado = 1 AND gas_m3_medido IS NOT NULL THEN gas_m3_medido ELSE 0 END) gas_med,
      sum(CASE WHEN COALESCE(excluido, 0) = 0 AND encontrado = 1 AND gas_m3_medido IS NOT NULL THEN 1 ELSE 0 END) gas_cnt
    FROM inventario_itens WHERE sessao_id = ?
  `).bind(sessId).first();
  const saldoGas = (r?.gas_cnt || 0) > 0 ? round2(r.gas_med || 0) : null;
  await env.DB.prepare(`UPDATE inventario_sessoes SET esperados_qtd = ?, escaneados_qtd = ?, divergencias_qtd = ?, saldo_gas_medido_m3 = ? WHERE id = ?`)
    .bind(r?.esp || 0, r?.esc || 0, r?.div || 0, saldoGas, sessId).run();
}

export async function detalheInventario(env, sessId) {
  const [s, itens, hist] = await env.DB.batch([
    env.DB.prepare(`
      SELECT s.*,
        uc.nome criado_nome, uf.nome fechado_nome, ue.nome editado_nome, ux.nome excluido_nome
      FROM inventario_sessoes s
      LEFT JOIN usuarios uc ON uc.id = s.criado_por
      LEFT JOIN usuarios uf ON uf.id = s.fechado_por
      LEFT JOIN usuarios ue ON ue.id = s.editado_por
      LEFT JOIN usuarios ux ON ux.id = s.excluido_por
      WHERE s.id = ?
    `).bind(sessId),
    env.DB.prepare(`
      SELECT i.*, c.tipo, c.numero_gravado, c.localizacao loc_atual, c.condicao_op cond_atual,
        ue.nome editado_nome, ux.nome excluido_nome, ua.nome aprovado_nome
      FROM inventario_itens i
      JOIN cilindros c ON c.id = i.cilindro_id
      LEFT JOIN usuarios ue ON ue.id = i.editado_por
      LEFT JOIN usuarios ux ON ux.id = i.excluido_por
      LEFT JOIN usuarios ua ON ua.id = i.aprovado_por
      WHERE i.sessao_id = ?
      ORDER BY COALESCE(i.excluido, 0) ASC, (i.divergencia IS NOT NULL) DESC, i.codigo
    `).bind(sessId),
    env.DB.prepare(`
      SELECT a.id, a.em, a.acao, a.alvo, a.detalhe, a.motivo, a.estado_antes, a.estado_depois, u.nome usuario_nome
      FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id
      WHERE a.alvo LIKE ? AND a.acao LIKE 'inventario%'
      ORDER BY a.id DESC LIMIT 40
    `).bind(`sessao #${sessId}%`),
  ]);
  if (!s.results[0]) throw new Erro(404, 'Inventário não encontrado.');
  return { sessao: s.results[0], itens: itens.results, historico_alteracoes: hist.results };
}

// ---------- REGISTROS PROVISÓRIOS (AGUARDANDO IDENTIFICAÇÃO — RECEBER SEM ETIQUETA/CADASTRO) ----------
export async function listarProvisorios(env, q) {
  const status = q?.get('status') || 'aguardando_identificacao';
  const where = status === 'todos' ? '1=1' : 'p.status = ?';
  const bind = status === 'todos' ? [] : [status];
  return (await env.DB.prepare(`
    SELECT p.*, ur.nome recebido_por_nome, ug.nome regularizado_por_nome, c.codigo cil_vinculado_codigo
    FROM cilindros_provisorios p
    LEFT JOIN usuarios ur ON ur.id = p.recebido_por
    LEFT JOIN usuarios ug ON ug.id = p.regularizado_por
    LEFT JOIN cilindros c ON c.id = p.cilindro_vinculado_id
    WHERE ${where}
    ORDER BY p.id DESC LIMIT 100
  `).bind(...bind).all()).results;
}

export async function criarProvisorio(env, u, b) {
  if (!pode(u, 'operacoes') && !pode(u, 'operacoes_externas') && !pode(u, 'logistica') && !u.gestao) {
    throw new Erro(403, 'Sem permissão para registrar recebimento provisório.');
  }
  const ult = await env.DB.prepare(`SELECT COALESCE(max(id), 0) m FROM cilindros_provisorios`).first('m');
  const codTemp = `PROV-${String(Number(ult || 0) + 1).padStart(4, '0')}`;
  let cliNome = limpo(b.cliente_nome);
  const cliId = b.cliente_id ? Number(b.cliente_id) : null;
  if (cliId && !cliNome) {
    cliNome = await env.DB.prepare(`SELECT nome FROM clientes WHERE id = ?`).bind(cliId).first('nome');
  }
  const gasSit = ['vazio', 'residual', 'cheio', 'nao_aferido'].includes(b.gas_situacao) ? b.gas_situacao : 'nao_aferido';
  const gasM3 = gasSit === 'nao_aferido' ? null : (gasSit === 'vazio' ? 0 : (b.gas_m3_aferido != null && b.gas_m3_aferido !== '' ? round2(Math.max(0, num(b.gas_m3_aferido))) : null));
  const condFis = ['boa', 'avaria', 'manutencao'].includes(b.condicao_fisica) ? b.condicao_fisica : 'boa';

  const r = await env.DB.prepare(`
    INSERT INTO cilindros_provisorios (
      codigo_temp, status, tipo_estimado, numero_serie_informado, cliente_id, cliente_nome,
      condicao_fisica, gas_situacao, gas_m3_aferido, operacao_origem_id, recebido_por, obs
    ) VALUES (?, 'aguardando_identificacao', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    codTemp, limpo(b.tipo_estimado), limpo(b.numero_serie_informado), cliId, cliNome,
    condFis, gasSit, gasM3, b.operacao_origem_id ? Number(b.operacao_origem_id) : null, u.id, limpo(b.obs),
  ).run();

  await registrar(env, u.id, 'provisorio_recebido', codTemp, `${cliNome || 'Origem não informada'} · ${b.tipo_estimado || 'Cap. indefinida'} · ${gasSit}`, {
    depois: { codigo_temp: codTemp, tipo_estimado: b.tipo_estimado, gas_situacao: gasSit, gas_m3: gasM3 }, motivo: limpo(b.obs),
  });
  return await env.DB.prepare(`SELECT * FROM cilindros_provisorios WHERE id = ?`).bind(r.meta.last_row_id).first();
}

export async function regularizarProvisorio(env, u, id, b) {
  const pr = await env.DB.prepare(`SELECT * FROM cilindros_provisorios WHERE id = ? AND status = 'aguardando_identificacao'`).bind(Number(id)).first();
  if (!pr) throw new Erro(404, 'Registro provisório pendente não encontrado.');
  const acao = String(b.acao || '').trim(); // 'vincular' | 'novo_patrimonio' | 'terceiro' | 'divergencia'
  const obs = limpo(b.obs) || `Regularizado a partir de ${pr.codigo_temp}`;

  if (acao === 'vincular') {
    const cil = await buscarCilindro(env, b.cilindro_id || b.codigo);
    const estCil = derivarEstado3D(cil);
    // C8: impede vincular dois provisórios ao mesmo cilindro que já está fisicamente na Play
    if (estCil.localizacao === 'na_play' && estCil.condicao_op !== 'extraviado') {
      throw new Erro(409, `O cilindro ${cil.codigo} já consta fisicamente na Play e não pode receber outra vinculação provisória duplicada.`);
    }
    const condOp = pr.condicao_fisica === 'avaria' || pr.condicao_fisica === 'manutencao'
      ? 'bloqueado_inspecao'
      : (b.condicao_op || (pr.gas_situacao === 'cheio' ? 'cheio' : pr.gas_situacao === 'residual' ? 'parcial' : 'vazio'));
    const temBar = b.bar !== undefined && b.bar !== null && b.bar !== '';
    let barFinal = temBar ? Number(b.bar) : undefined;
    let naoAf = temBar ? false : (b.nao_aferido === true || pr.gas_situacao === 'nao_aferido');
    // Se não veio bar novo mas o provisório já tinha sido aferido como vazio ou m³ conhecido, calcula bar equivalente
    if (!temBar && !naoAf) {
      if (pr.gas_situacao === 'vazio') barFinal = 0;
      else if (pr.gas_m3_aferido != null && num(cil.m3) > 0) {
        const bc = num(cil.bar_cheio) || 200;
        barFinal = Math.round((num(pr.gas_m3_aferido) / num(cil.m3)) * bc);
      } else {
        naoAf = true;
      }
    }
    const motivoFinal = limpo(b.motivo) || limpo(b.obs) || limpo(pr.obs) || `Regularização de ${pr.codigo_temp}`;
    await registrarOperacao(env, u, {
      idempotency_key: `reg-${pr.id}-${cil.id}`,
      tipo: 'recebimento',
      cilindro_id: cil.id,
      condicao_op: condOp,
      bar: naoAf ? undefined : barFinal,
      gas_m3: naoAf ? 'nao_aferido' : pr.gas_m3_aferido,
      nao_aferido: naoAf,
      motivo: motivoFinal,
      localizacao_real: 'Play Balão (regularização de provisório)',
      obs: `${pr.codigo_temp} vinculado a ${cil.codigo}${pr.cliente_nome ? ' · origem: ' + pr.cliente_nome : ''}. ${obs}`,
    });
    await env.DB.prepare(`UPDATE cilindros_provisorios SET status = 'vinculado', cilindro_vinculado_id = ?, regularizado_por = ?, regularizado_em = datetime('now'), obs = COALESCE(obs || ' | ', '') || ? WHERE id = ?`)
      .bind(cil.id, u.id, obs, pr.id).run();
    await registrar(env, u.id, 'provisorio_vinculado', pr.codigo_temp, `Vinculado ao patrimônio ${cil.codigo}`);
    return { ok: true, status: 'vinculado', codigo: cil.codigo };
  }

  if (acao === 'novo_patrimonio' || acao === 'terceiro') {
    if (!u.gestao) {
      await registrar(env, u?.id, 'acesso_negado', `provisorio ${pr.codigo_temp}`, `Tentativa de regularizar provisório como ${acao} sem permissão de gestão`);
      throw new Erro(403, 'Somente a gestão pode regularizar provisório como novo patrimônio ou terceiro.');
    }
    const tipo = limpo(b.tipo) || pr.tipo_estimado;
    if (!tipo) throw new Erro(400, 'Informe a capacidade (m³) do cilindro.');
    const tipoRow = await env.DB.prepare(`SELECT codigo, m3 FROM cilindro_tipos WHERE codigo = ?`).bind(tipo).first();
    if (!tipoRow) throw new Erro(400, `Capacidade "${tipo}" inválida.`);
    const serie = limpo(b.numero_gravado) || pr.numero_serie_informado;
    if (serie) {
      const dup = await env.DB.prepare(`SELECT codigo FROM cilindros WHERE upper(trim(numero_gravado)) = upper(?)`).bind(serie).first();
      if (dup) throw new Erro(409, `Já existe um cilindro cadastrado com a série "${serie}" (${dup.codigo}). Use "Vincular a cilindro existente".`);
    }
    const p = await params(env);
    const pref = (p.prefixo_cilindro || 'PB').toUpperCase();
    const ult = await env.DB.prepare(`SELECT codigo FROM cilindros WHERE codigo LIKE ? ORDER BY length(codigo) DESC, codigo DESC LIMIT 1`).bind(`${pref}-%`).first('codigo');
    const seq = ult ? (parseInt(ult.split('-').pop(), 10) || 0) + 1 : 1;
    const novoCod = `${pref}-${String(seq).padStart(4, '0')}`;
    const prop = acao === 'terceiro' ? 'terceiro' : 'play';
    const condOp = pr.condicao_fisica === 'avaria' ? 'bloqueado_inspecao' : (pr.gas_situacao === 'cheio' ? 'cheio' : pr.gas_situacao === 'residual' ? 'parcial' : 'vazio');
    const leg = paraCamposLegados('na_play', condOp);
    const rCil = await env.DB.prepare(`
      INSERT INTO cilindros (codigo, tipo, numero_gravado, propriedade, dono_cliente_id, local, gas, gas_m3, gas_aferido_em, localizacao, condicao_op, situacao_com, ultima_mov_em, obs)
      VALUES (?,?,?,?,?,?,?,?,CASE WHEN ? IS NOT NULL THEN datetime('now') ELSE NULL END,'na_play',?,?,datetime('now'),?)
    `).bind(
      novoCod, tipo, serie, prop, acao === 'terceiro' ? pr.cliente_id : null,
      leg.local, leg.gas, pr.gas_m3_aferido, pr.gas_m3_aferido, condOp, prop === 'play' && condOp !== 'bloqueado_inspecao' ? 'disponivel' : 'sem_vinculo',
      `Regularizado de ${pr.codigo_temp}. ${obs}`,
    ).run();
    const novoId = rCil.meta.last_row_id;
    await env.DB.prepare(`UPDATE cilindros_provisorios SET status = ?, cilindro_vinculado_id = ?, regularizado_por = ?, regularizado_em = datetime('now'), obs = COALESCE(obs || ' | ', '') || ? WHERE id = ?`)
      .bind(acao, novoId, u.id, obs, pr.id).run();
    await registrar(env, u.id, `provisorio_${acao}`, pr.codigo_temp, `Gerou ${novoCod} (${tipo})`);
    return { ok: true, status: acao, codigo: novoCod };
  }

  if (acao === 'divergencia') {
    if (!u.gestao) {
      await registrar(env, u?.id, 'acesso_negado', `provisorio ${pr.codigo_temp}`, 'Tentativa de marcar provisório como divergência sem permissão de gestão');
      throw new Erro(403, 'Somente a gestão pode encerrar provisório como divergência.');
    }
    await env.DB.prepare(`UPDATE cilindros_provisorios SET status = 'divergencia', regularizado_por = ?, regularizado_em = datetime('now'), obs = COALESCE(obs || ' | ', '') || ? WHERE id = ?`)
      .bind(u.id, obs, pr.id).run();
    await registrar(env, u.id, 'provisorio_divergencia', pr.codigo_temp, obs);
    return { ok: true, status: 'divergencia' };
  }

  throw new Erro(400, 'Ação de regularização inválida.');
}

// ---------- OPERAÇÃO EM LOTE (MÚLTIPLOS CILINDROS: ENTREGA, DEVOLUÇÃO COM/SEM ID, TROCA ENTRADA × SAÍDA) ----------
export async function registrarOperacaoLote(env, u, b, opc = {}) {
  const modo = String(b.modo || '').trim(); // 'entrega' | 'retirada' | 'troca'
  if (!['entrega', 'retirada', 'troca'].includes(modo)) throw new Erro(400, 'Modo de operação inválido.');
  if (!u?.gestao && !pode(u, 'operacoes') && !pode(u, 'operacoes_externas')) {
    await registrar(env, u?.id, 'acesso_negado', `operacao_lote:${modo}`, `Sem permissão para movimentar cilindros (${u?.funcao || ''})`);
    throw new Erro(403, 'Sem permissão para registrar movimentações de cilindros.');
  }
  const entradas = Array.isArray(b.entradas) ? b.entradas : [];
  const saidas = Array.isArray(b.saidas) ? b.saidas : [];
  const loteId = `OP-${Date.now().toString(36).toUpperCase()}`;
  const obsBase = limpo(b.obs);
  const clienteId = b.cliente_id ? Number(b.cliente_id) : null;

  const precisaPedido = saidas.length > 0;
  const pedVal = validarPedidoGestor(b.pedido_gestor, precisaPedido);
  if (!pedVal.ok) throw new Erro(400, pedVal.erro);
  const pedidoGestor = pedVal.valor;

  if (modo === 'entrega' && !saidas.length) throw new Erro(400, 'Selecione ao menos 1 cilindro para entrega.');
  if (modo === 'retirada' && !entradas.length) throw new Erro(400, 'Informe ao menos 1 cilindro entrando (cadastrado ou sem identificação).');
  if (modo === 'troca' && (!entradas.length || !saidas.length)) throw new Erro(400, 'Na troca, informe ao menos 1 cilindro na Entrada e 1 cilindro identificado na Saída.');

  // C1: PRÉ-VALIDAÇÃO TUDO-OU-NADA antes de gravar qualquer entrada ou saída no banco
  const hoje = b.data || hojeBR();
  let cliente = null;
  if (clienteId) {
    cliente = await env.DB.prepare(`SELECT * FROM clientes WHERE id = ?`).bind(clienteId).first();
    if (!cliente) throw new Erro(400, 'Cliente não encontrado.');
  }
  if (saidas.length) {
    if (!cliente) throw new Erro(400, 'Selecione o cliente responsável pela custódia.');
    const vistosSai = new Set();
    let temPlayNaSaida = false;
    for (const it of saidas) {
      const cod = String(it.codigo || it.cilindro_id || '').trim();
      if (!cod || vistosSai.has(cod)) throw new Erro(400, `Cilindro de saída inválido ou duplicado (${cod}).`);
      vistosSai.add(cod);
      const cSai = await buscarCilindro(env, cod);
      const estS = derivarEstado3D(cSai);
      if (!['na_play', 'em_transporte'].includes(estS.localizacao)) {
        throw new Erro(400, `O cilindro ${cSai.codigo} está em "${LABELS_LOCALIZACAO[estS.localizacao]}" e não pode ser entregue.`);
      }
      if (cSai.propriedade !== 'play' && cSai.dono_cliente_id && Number(cSai.dono_cliente_id) !== Number(cliente.id)) {
        throw new Erro(400, `O cilindro ${cSai.codigo} pertence a outro cliente e só pode ser entregue ao próprio dono.`);
      }
      if (cSai.propriedade === 'play') {
        temPlayNaSaida = true;
        if (estS.condicao_op !== 'cheio') {
          throw new Erro(400, `O cilindro ${cSai.codigo} está "${LABELS_CONDICAO[estS.condicao_op]}" e não pode sair para entrega. Apenas cilindros cheios podem sair para clientes.`);
        }
      }
      if (situacaoTeste(cSai.validade_teste, hoje) === 'vencido') {
        throw new Erro(400, `Teste hidrostático vencido em ${cSai.validade_teste} (${cSai.codigo}).`);
      }
    }
    if (temPlayNaSaida) {
      if (!validarCpfCnpj(cliente.documento)) {
        throw new Erro(400, `O cliente "${cliente.nome}" não possui CPF/CNPJ válido cadastrado. Atualize o documento antes de liberar a saída.`);
      }
      for (const it of saidas) {
        const c = await buscarCilindro(env, String(it.codigo || it.cilindro_id).trim());
        if (c.propriedade === 'play' && !(await Ctr.buscarContratoAssinadoCliente(env, cliente.id, b.contrato_id || null, c.id, hoje))) {
          throw new Erro(400, `Cilindro não pode sair sem contrato assinado que cite o ${c.codigo}.`);
        }
      }
    }
  }
  const somenteMotorista = !u.gestao && !pode(u, 'operacoes') && ['motorista', 'entrega'].includes(u.funcao);
  const vistosEnt = new Set();
  const codsSaida = new Set(saidas.map((x) => String(x.codigo || x.cilindro_id || '').trim().toUpperCase()).filter(Boolean));
  for (const it of entradas) {
    if (it.sem_identificacao) continue;
    const cod = String(it.codigo || it.cilindro_id || '').trim();
    if (!cod || vistosEnt.has(cod)) throw new Erro(400, `Cilindro de retorno inválido ou duplicado (${cod}).`);
    if (codsSaida.has(cod.toUpperCase())) throw new Erro(400, `O cilindro ${cod} não pode estar simultaneamente na Entrada e na Saída.`);
    vistosEnt.add(cod);
    const cEnt = await identificarComCliente(env, u, await buscarCilindro(env, cod), clienteId);
    const estE = derivarEstado3D(cEnt);
    if (!['no_cliente', 'em_transporte'].includes(estE.localizacao)) {
      throw new Erro(400, `O cilindro ${cEnt.codigo} não está em cliente ou transporte (está em: ${LABELS_LOCALIZACAO[estE.localizacao]}).`);
    }
    if (clienteId && cEnt.cliente_id && Number(clienteId) !== Number(cEnt.cliente_id)) {
      const cliReal = await env.DB.prepare(`SELECT nome FROM clientes WHERE id = ?`).bind(cEnt.cliente_id).first('nome');
      throw new Erro(400, `Cliente divergente: o cilindro ${cEnt.codigo} está sob custódia de "${cliReal || '#' + cEnt.cliente_id}", não do cliente selecionado.`);
    }
    if (!somenteMotorista) {
      await lerManometro(env, cEnt, { bar: it.bar, nao_aferido: !!it.nao_aferido, motivo: it.motivo || it.obs || obsBase });
    }
  }

  const prazosSaida = [];
  for (const it of saidas) prazosSaida.push(it.prazo ? await resolverPrazo(env, u, cliente, it.prazo) : null);

  const tsLote = `${hoje} ${new Date().toISOString().slice(11, 19)}`;
  const osLote = await criarOS(env, {
    tipo: entradas.length && saidas.length ? 'troca' : (saidas.length ? 'entrega' : 'retirada'),
    canal: 'balcao',
    status: 'concluida',
    cliente_id: clienteId,
    pedido_gestor: pedidoGestor,
    aberta_em: tsLote,
    concluida_em: tsLote,
    aberta_por: u.id,
    concluida_por: u.id,
    obs: obsBase,
  });

  const resultados = { lote_id: loteId, modo, os_id: osLote.id, os_numero: osLote.numero, pedido_gestor: pedidoGestor, entradas: [], provisorios: [], saidas: [], contrato_id: null };

  // 1) Processa todas as ENTRADAS (cadastradas ou provisórias sem identificação)
  for (let i = 0; i < entradas.length; i++) {
    const it = entradas[i];
    if (it.sem_identificacao) {
      const pr = await criarProvisorio(env, u, {
        tipo_estimado: it.tipo_estimado || it.tipo,
        numero_serie_informado: it.numero_serie,
        cliente_id: clienteId,
        cliente_nome: b.cliente_nome,
        condicao_fisica: it.condicao_fisica || 'boa',
        gas_situacao: it.gas_situacao || 'nao_aferido',
        gas_m3_aferido: it.gas_m3,
        obs: `[${loteId}] ${it.obs || obsBase || 'Recebido sem identificação'}`,
      });
      resultados.provisorios.push(pr);
    } else {
      const rEnt = await registrarOperacao(env, u, {
        idempotency_key: b.idempotency_key ? `${b.idempotency_key}-in-${i}` : `${loteId}-in-${i}`,
        tipo: 'retirada',
        cliente_id: clienteId || undefined,
        cilindro_retorno: it.codigo || it.cilindro_id,
        condicao_op: it.condicao_op || 'vazio',
        bar: it.bar,
        gas_m3: it.nao_aferido ? 'nao_aferido' : it.gas_m3,
        nao_aferido: !!it.nao_aferido,
        motivo: it.motivo || it.obs || obsBase,
        concluir_recebimento: true,
        os_id: osLote.id,
        obs: `[${loteId}] ${it.obs || obsBase || (modo === 'troca' ? 'Entrada de troca' : 'Devolução')}`,
      }, opc);
      resultados.entradas.push(rEnt.operacao);
    }
  }

  // 2) Processa todas as SAÍDAS (sempre cilindros identificados, prontos e disponíveis na Play)
  let contratoCompartilhado = b.contrato_id ? Number(b.contrato_id) : null;
  for (let i = 0; i < saidas.length; i++) {
    const it = saidas[i];
    const rSai = await registrarOperacao(env, u, {
      idempotency_key: b.idempotency_key ? `${b.idempotency_key}-out-${i}` : `${loteId}-out-${i}`,
      tipo: 'entrega',
      cliente_id: clienteId,
      cilindro_saida: it.codigo || it.cilindro_id,
      contrato_id: contratoCompartilhado || undefined,
      gerar_contrato: !contratoCompartilhado,
      dias_livres: prazosSaida[i]?.dias ?? b.dias_livres,
      regime: prazosSaida[i] ? (prazosSaida[i].prazo === 'livre' ? 'troca_livre' : 'comodato') : b.regime,
      os_id: osLote.id,
      pedido_gestor: pedidoGestor,
      obs: `[${loteId}] ${it.obs || obsBase || (modo === 'troca' ? 'Saída de troca' : 'Entrega')}`,
    }, prazosSaida[i] ? { ...opc, prazoAutorizado: true } : opc);
    if (!contratoCompartilhado && rSai.contrato_id) contratoCompartilhado = rSai.contrato_id;
    resultados.saidas.push(rSai.operacao);
  }
  resultados.contrato_id = contratoCompartilhado;
  return resultados;
}

// ---------- AÇÕES EM MASSA NO PÁTIO (ENCHER / LOCALIZAR / FORNECEDOR / MANUTENÇÃO EM 1 CLIQUE) ----------
export async function executarAcaoMassa(env, u, b) {
  const acao = String(b.acao || '').trim();
  if (!['encher', 'localizar', 'envio_fornecedor', 'manutencao'].includes(acao)) {
    throw new Erro(400, 'Ação em lote inválida.');
  }
  const codigos = [...new Set((Array.isArray(b.codigos) ? b.codigos : []).map((x) => String(x || '').trim()).filter(Boolean))];
  if (!codigos.length) throw new Erro(400, 'Selecione ao menos 1 cilindro.');
  if (codigos.length > 100) throw new Erro(400, 'Selecione no máximo 100 cilindros por vez.');

  if (acao === 'encher' && !b.cilindro_origem) {
    throw new Erro(400, 'Enchimento em lote precisa do cilindro de origem e das leituras do manômetro de cada cilindro.');
  }
  if (acao === 'localizar' && b.condicao_op === 'cheio' && !b.cilindro_origem) {
    if (!u.gestao || String(b.motivo || b.obs || '').trim().length < 4) {
      throw new Erro(403, 'Localizar em lote como cheio exige cilindro de origem ou autorização da gestão com motivo.');
    }
  }
  const loteId = `LOTE-${Date.now().toString(36).toUpperCase()}`;
  const obsBase = limpo(b.obs);
  const processados = [];
  const erros = [];

  for (let i = 0; i < codigos.length; i++) {
    const cod = codigos[i];
    try {
      const idem = `${loteId}-${i}`;
      if (acao === 'encher') {
        const lt = (b.leituras || {})[cod] || {};
        await registrarOperacao(env, u, {
          idempotency_key: idem,
          tipo: 'preparacao',
          cilindro_id: cod,
          cilindro_origem: b.cilindro_origem,
          bar_origem_antes: lt.bar_origem_antes,
          bar_origem_depois: lt.bar_origem_depois,
          bar: lt.bar,
          obs: obsBase ? `[${loteId}] ${obsBase}` : `[${loteId}] Enchimento em lote`,
        });
      } else if (acao === 'localizar') {
        const cond = ['cheio', 'vazio', 'bloqueado_inspecao'].includes(b.condicao_op) ? b.condicao_op : 'vazio';
        await registrarOperacao(env, u, {
          idempotency_key: idem,
          tipo: 'recebimento',
          cilindro_id: cod,
          condicao_op: cond,
          localizacao_real: limpo(b.localizacao_real) || 'Galpão Play Balão',
          bar: ((b.leituras || {})[cod] || {}).bar,
          nao_aferido: !!b.nao_aferido,
          motivo: b.motivo || obsBase,
          obs: obsBase ? `[${loteId}] ${obsBase}` : `[${loteId}] Conferência / localização em lote`,
        });
      } else if (acao === 'envio_fornecedor') {
        await registrarOperacao(env, u, {
          idempotency_key: idem,
          tipo: 'envio_fornecedor',
          cilindro_id: cod,
          condicao_op: 'aguardando_envase',
          obs: obsBase ? `[${loteId}] ${obsBase}` : `[${loteId}] Envio em lote p/ enchimento`,
        });
      } else if (acao === 'manutencao') {
        await registrarOperacao(env, u, {
          idempotency_key: idem,
          tipo: 'manutencao',
          cilindro_id: cod,
          subtipo: b.subtipo || 'visual',
          resultado: 'em_andamento',
          obs: obsBase ? `[${loteId}] ${obsBase}` : `[${loteId}] Encaminhado em lote p/ manutenção`,
        });
      }
      processados.push(cod);
    } catch (e) {
      erros.push({ codigo: cod, erro: e.message || 'Falha' });
    }
  }
  return { lote_id: loteId, acao, total: codigos.length, processados, erros };
}

// ---------- ENTRADA DO FORNECEDOR EM LOTE (FORNECEDOR + NOTA FISCAL + CUSTO m³ + CILINDROS) ----------
export async function registrarEntradaFornecedor(env, u, b) {
  const nota = limpo(b.nota);
  if (!nota) throw new Erro(400, 'Informe o nº da nota fiscal do fornecedor.');
  const fornecedor = limpo(b.fornecedor);
  if (!fornecedor) throw new Erro(400, 'Informe o nome do fornecedor.');
  const itens = Array.isArray(b.itens) ? b.itens : (Array.isArray(b.cilindros) ? b.cilindros : []);
  if (!itens.length) throw new Erro(400, 'Informe os cilindros que chegaram do fornecedor.');
  const p = await params(env);
  const custoM3 = num(b.custo_m3) || num(p.custo_m3) || 165;
  const loteId = `NF-${Date.now().toString(36).toUpperCase()}`;
  const operacoes = [];
  let totalM3 = 0;
  for (let i = 0; i < itens.length; i++) {
    const it = itens[i];
    const r = await registrarOperacao(env, u, {
      idempotency_key: `${loteId}-${i}`,
      tipo: 'retorno_fornecedor',
      cilindro_id: it.codigo || it.cilindro_id,
      bar: it.bar,
      nota,
      fornecedor,
      custo_m3: custoM3,
      obs: limpo(b.obs) || `${fornecedor} · NF ${nota}`,
    });
    operacoes.push(r.operacao);
    totalM3 = round2(totalM3 + num(r.operacao?.volume_depois));
  }
  const valorTotal = round2(totalM3 * custoM3);
  return {
    lote_id: loteId,
    fornecedor,
    nota,
    custo_m3: custoM3,
    total_m3: totalM3,
    valor_total: valorTotal,
    custo_total: valorTotal,
    cilindros: operacoes.map((o) => o?.cilindro_destino_id),
    operacoes,
  };
}
