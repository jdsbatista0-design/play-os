// Baixa dos materiais da decoração no estoque do Olist.
import { Erro } from './util.js';
import { registrar } from './acesso.js';
import * as Olist from './olist.js';

const MAX_TENTATIVAS = 5;

export async function baixarFicha(env, fichaId) {
  await env.DB.prepare(`INSERT OR IGNORE INTO estoque_baixas (ficha_id, pedido_id, material_id, olist_id, nome, tipo, unidades, pacotes, estado)
    SELECT i.ficha_id, COALESCE(f.pedido_id, 0), i.material_id, m.olist_id, m.nome, 'S', SUM(i.quantidade), ROUND(SUM(i.quantidade) / CASE WHEN m.pacote_qtd > 0 THEN m.pacote_qtd ELSE 1 END, 4),
      CASE WHEN m.olist_id IS NULL THEN 'sem_olist' ELSE 'pendente' END
    FROM ficha_itens i JOIN materiais m ON m.id = i.material_id JOIN fichas f ON f.id = i.ficha_id
    WHERE i.ficha_id = ? AND m.categoria != 'gas' GROUP BY i.material_id`).bind(fichaId).run();
  return processar(env, { fichaId });
}

export async function baixarPedido(env, pedidoId) {
  const fs = (await env.DB.prepare(`SELECT id FROM fichas WHERE pedido_id = ? AND ativo = 1 AND producao != 'separar' AND producao != ''`).bind(pedidoId).all()).results;
  for (const f of fs) await baixarFicha(env, f.id);
}

export async function estornarPedido(env, pedidoId) {
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO estoque_baixas (ficha_id, pedido_id, material_id, olist_id, nome, tipo, unidades, pacotes, estado)
      SELECT ficha_id, pedido_id, material_id, olist_id, nome, 'E', unidades, pacotes, 'pendente' FROM estoque_baixas
      WHERE pedido_id = ? AND tipo = 'S' AND estado = 'feita'`).bind(pedidoId),
    env.DB.prepare(`UPDATE estoque_baixas SET estado = 'cancelada' WHERE pedido_id = ? AND tipo = 'S' AND estado IN ('pendente','erro')`).bind(pedidoId),
  ]);
  return processar(env, { pedidoId });
}

export async function processar(env, { fichaId = null, pedidoId = null, limite = 20 } = {}) {
  if (!(await Olist.ligado(env))) return { enviadas: 0, falhas: 0, desligado: true };
  const filtro = fichaId ? 'AND ficha_id = ?' : pedidoId ? 'AND pedido_id = ?' : '';
  const st = env.DB.prepare(`SELECT * FROM estoque_baixas WHERE (estado = 'pendente' OR (estado = 'erro' AND tentativas < ${MAX_TENTATIVAS})) ${filtro} ORDER BY id LIMIT ?`);
  const linhas = (await (filtro ? st.bind(fichaId || pedidoId, limite) : st.bind(limite)).all()).results;
  let enviadas = 0, falhas = 0;
  for (const b of linhas) {
    const trava = await env.DB.prepare(`UPDATE estoque_baixas SET tentativas = tentativas + 1 WHERE id = ? AND tentativas = ? AND estado IN ('pendente','erro')`).bind(b.id, b.tentativas).run();
    if (trava.meta.changes !== 1) continue;
    try {
      const obs = `Play OS PB-DEC-${b.ficha_id}${b.tipo === 'E' ? ' estorno (pedido cancelado)' : ''}`;
      const r = await Olist.lancarEstoque(env, b.olist_id, b.tipo, b.pacotes, obs);
      await env.DB.prepare(`UPDATE estoque_baixas SET estado = 'feita', erro = NULL, saldo = ?, olist_lancamento = ?, feito_em = datetime('now') WHERE id = ?`).bind(r.saldo, r.id, b.id).run();
      enviadas++;
    } catch (e) {
      await env.DB.prepare(`UPDATE estoque_baixas SET estado = 'erro', erro = ? WHERE id = ?`).bind(String(e.message || e).slice(0, 300), b.id).run();
      falhas++;
      if (e.status === 429 || e.status === 400) break;
    }
  }
  return { enviadas, falhas };
}

export async function resumo(env, u) {
  if (!u.precos) throw new Erro(403, 'Sem acesso.');
  const lote = await env.DB.batch([
    env.DB.prepare(`SELECT count(*) n FROM estoque_baixas WHERE estado = 'pendente' OR (estado = 'erro' AND tentativas < ${MAX_TENTATIVAS})`),
    env.DB.prepare(`SELECT b.*, p.numero FROM estoque_baixas b LEFT JOIN pedidos p ON p.id = b.pedido_id WHERE b.estado = 'erro' ORDER BY b.id DESC LIMIT 30`),
    env.DB.prepare(`SELECT nome, count(*) vezes, SUM(unidades) unidades FROM estoque_baixas WHERE estado = 'sem_olist' AND criado_em >= date('now', 'start of month') GROUP BY material_id ORDER BY vezes DESC LIMIT 20`),
    env.DB.prepare(`SELECT count(*) n FROM estoque_baixas WHERE tipo = 'S' AND estado = 'feita' AND feito_em >= date('now', 'start of month')`),
  ]);
  return {
    fila: lote[0].results[0]?.n || 0,
    falhas: lote[1].results,
    sem_olist: lote[2].results,
    feitas_mes: lote[3].results[0]?.n || 0,
  };
}

export async function daFicha(env, u, fichaId) {
  if (!u.precos) return [];
  return (await env.DB.prepare(`SELECT nome, tipo, unidades, pacotes, estado, erro, saldo, feito_em FROM estoque_baixas WHERE ficha_id = ? ORDER BY id`).bind(fichaId).all()).results;
}

export async function reenviar(env, u) {
  if (!u.gestao) throw new Erro(403, 'Só a gestão reenvia a baixa.');
  await env.DB.prepare(`UPDATE estoque_baixas SET tentativas = 0 WHERE estado = 'erro'`).run();
  const r = await processar(env, { limite: 25 });
  await registrar(env, u.id, 'baixa_reenviada', null, `${r.enviadas} enviada(s), ${r.falhas} falha(s)`);
  return r;
}
