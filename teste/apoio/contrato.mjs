// Apoio dos testes. O sistema só libera o cilindro citado em contrato assinado; os testes que tratam de
// outro assunto usam estas funções para cumprir a regra. Quem testa a própria regra usa src/ direto.
import { createHash } from 'node:crypto';
import * as CtrReal from '../../src/contratos.js';
import * as OpsReal from '../../src/operacoes.js';

export const ASSINATURA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk';
export const FOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEB';
export const versao = (texto) => createHash('sha256').update(String(texto)).digest('hex');

export async function assinar(env, token, dados = {}, ip = '127.0.0.1', ua = 'Teste') {
  const c = await env.DB.prepare(`SELECT texto, cliente_doc FROM contratos WHERE token = ?`).bind(token).first();
  return CtrReal.aceitarPublico(env, token, { documento: c?.cliente_doc || '52998224725', assinatura_img: ASSINATURA, foto: FOTO, versao: versao(c?.texto), ...dados }, ip, ua);
}

export async function cobrir(env, u, clienteId, codigoOuId, data) {
  const cil = await env.DB.prepare(`SELECT id, propriedade FROM cilindros WHERE codigo = ? OR id = ?`).bind(String(codigoOuId), Number(codigoOuId) || 0).first();
  const cli = await env.DB.prepare(`SELECT id, nome, documento FROM clientes WHERE id = ?`).bind(Number(clienteId) || 0).first();
  if (!cil || !cli || cil.propriedade !== 'play' || await CtrReal.buscarContratoAssinadoCliente(env, cli.id, null, cil.id, data)) return;
  const ct = await env.DB.prepare(`SELECT id FROM contratos WHERE cliente_id = ? AND assinado_em IS NOT NULL AND status NOT IN ('arquivado','cancelado') AND data_devolucao >= COALESCE(?, date('now','-3 hours')) ORDER BY contrato_mae DESC, id DESC LIMIT 1`).bind(cli.id, data || null).first();
  if (ct) { await env.DB.prepare(`INSERT INTO contrato_cilindros (contrato_id, cilindro_id, papel) VALUES (?,?,'ativo')`).bind(ct.id, cil.id).run(); return; }
  if (!u?.gestao || !/^(\d{3}\.?\d{3}\.?\d{3}-?\d{2}|\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})$/.test(cli.documento || '')) return;
  const n = await CtrReal.criar(env, u, { tipo: 'cilindro', cliente_id: cli.id, cilindro_ids: [cil.id], data_retirada: data });
  await assinar(env, n.contrato.token, { nome: 'Cliente do Teste', aceito: true, aceite_entrega_tecnica: true }).catch(() => {});
}

export const Ctr = { ...CtrReal, aceitarPublico: assinar };
export const Ops = {
  ...OpsReal,
  async registrarOperacao(env, u, b, opc) {
    if (['entrega', 'troca'].includes(b.tipo) && !b.exigir_assinatura) await cobrir(env, u, b.cliente_id || (await env.DB.prepare(`SELECT cliente_id FROM cilindros WHERE codigo = ?`).bind(String(b.cilindro_retorno || '')).first('cliente_id')), b.cilindro_saida || b.cilindro_id || b.codigo, b.data);
    return OpsReal.registrarOperacao(env, u, b, opc);
  },
  async registrarOperacaoLote(env, u, b, opc) {
    if (!b.exigir_assinatura) for (const s of b.saidas || []) await cobrir(env, u, b.cliente_id, s.codigo || s.cilindro_id, b.data);
    return OpsReal.registrarOperacaoLote(env, u, b, opc);
  },
  async atualizarParada(env, u, id, b) {
    if (b.status === 'em_rota') { const p = await env.DB.prepare(`SELECT * FROM rotas_paradas WHERE id = ?`).bind(id).first(); if (p && ['entrega', 'troca'].includes(p.tipo)) await cobrir(env, u, p.cliente_id, b.cilindro_entrega || p.cilindro_entrega_id); }
    return OpsReal.atualizarParada(env, u, id, b);
  },
  async concluirParada(env, u, id, b, opc) {
    const p = await env.DB.prepare(`SELECT * FROM rotas_paradas WHERE id = ?`).bind(id).first();
    if (p && ['entrega', 'troca'].includes(p.tipo)) await cobrir(env, u, p.cliente_id, b.cilindro_entrega || p.cilindro_entrega_id);
    return OpsReal.concluirParada(env, u, id, b, opc);
  },
};
