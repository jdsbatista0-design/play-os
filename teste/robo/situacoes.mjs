// Situações reais e tortas que o sistema precisa saber resolver. Usadas pelo robô de cliques e pelo teste da matriz.
// Cada uma tem um cliente próprio, com o nome da situação, para o relatório dizer onde travou.
import * as Cil from '../../src/cilindros.js';
import * as Cli from '../../src/clientes_custodia.js';
import * as Ctr from '../../src/contratos.js';
import * as Ops from '../../src/operacoes.js';
import { assinar } from '../apoio/contrato.mjs';

export const cpf = (n) => {
  const b = String(700000000 + n * 7919).slice(0, 9).split('').map(Number);
  for (const t of [10, 11]) { const s = b.reduce((x, d, i) => x + d * (t - i), 0); b.push(((s * 10) % 11) % 10); }
  return b.join('');
};

export async function criarSituacoes(env, us) {
  const run = (sql, ...b) => env.DB.prepare(sql).bind(...b).run();
  const G = us.gestao, criadas = [];
  let n = 0;
  const nova = async (nome, { tipo = 'entrega', modalidade = 'entrega_play', escopo = 'gas', cheio = true, comCliente = tipo !== 'entrega', separado = false, contrato = '' } = {}) => {
    n++;
    const c = await Cli.salvarClienteCustodia(env, G, null, { nome: `S${String(n).padStart(2, '0')} ${nome}`, documento: cpf(n), whatsapp: `4198888${String(1000 + n)}`, rua: 'Rua XV', numero: String(n), cep: '80420-090', bairro: 'Centro', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' });
    const cid = c.id || c.cliente?.id, sai = `RB-${String(n).padStart(4, '0')}`, volta = `RC-${String(n).padStart(4, '0')}`;
    if (cheio && tipo !== 'retirada') await Cil.criar(env, G, { codigo: sai, tipo: 'G', condicao_op: 'cheio', motivo: 'Carga inicial' });
    const cod = async (x) => env.DB.prepare(`SELECT id, codigo FROM cilindros WHERE codigo = ? OR numero_gravado = ? ORDER BY id DESC LIMIT 1`).bind(x, x).first();
    let cv = null;
    if (comCliente) {
      await Cil.criar(env, G, { codigo: volta, tipo: 'G', condicao_op: 'cheio', motivo: 'Carga inicial' });
      cv = await env.DB.prepare(`SELECT id, codigo FROM cilindros ORDER BY id DESC LIMIT 1`).first();
      const ct = await Ctr.criar(env, G, { tipo: 'cilindro', cliente_id: cid, cilindro_ids: [cv.id] });
      await assinar(env, ct.contrato.token, { nome: 'Cliente Robô', aceito: true, aceite_entrega_tecnica: true });
      await Ops.registrarOperacao(env, G, { tipo: 'entrega', cilindro_saida: cv.codigo, cliente_id: cid, pedido_gestor: `B${n}`, motivo: 'Robô' });
    }
    const p = await Ops.criarParada(env, G, { tipo, cliente_id: cid, pedido_gestor: `R${n}`, capacidade_solicitada: tipo === 'retirada' ? undefined : 'G', cilindro_recolha: cv?.codigo, modalidade });
    let cs = null;
    if (separado) {
      cs = await env.DB.prepare(`SELECT id, codigo FROM cilindros WHERE tipo = 'G' AND localizacao = 'na_play' AND condicao_op = 'cheio' AND situacao_com = 'disponivel' ORDER BY id DESC LIMIT 1`).first();
      const r = await Ops.atualizarParada(env, G, p.id, { cilindro_entrega: cs.codigo });
      if (contrato === 'assinado') await assinar(env, r.contrato_saida.contrato.token, { nome: 'Cliente Robô', aceito: true, aceite_entrega_tecnica: true });
    }
    const x = { nome: `S${String(n).padStart(2, '0')} ${nome}`, id: p.id, os: p.os_id, cli: cid, sai: cs, volta: cv };
    criadas.push(x); return x;
  };
  const rota = (x) => run(`UPDATE rotas_paradas SET status = 'em_rota', saiu_em = datetime('now','-5 days') WHERE id = ?`, x.id).then(() => run(`UPDATE ordens_servico SET status = 'em_rota', saiu_em = datetime('now','-5 days') WHERE id = ?`, x.os));

  // Caminho normal, em cada etapa
  await nova('entrega aberta');
  await nova('entrega separada', { separado: true });
  await nova('entrega assinada', { separado: true, contrato: 'assinado' });
  { const x = await nova('entrega em rota', { separado: true, contrato: 'assinado' }); await Ops.atualizarParada(env, G, x.id, { status: 'em_rota' }); }
  { const x = await nova('entrega nao atendida', { separado: true, contrato: 'assinado' }); await Ops.atualizarParada(env, G, x.id, { status: 'em_rota' }); await Ops.atualizarParada(env, G, x.id, { status: 'frustrado', ocorrencia: 'Cliente ausente' }); }
  await nova('troca aberta', { tipo: 'troca' });
  { const x = await nova('troca em rota', { tipo: 'troca', separado: true, contrato: 'assinado' }); await Ops.atualizarParada(env, G, x.id, { status: 'em_rota' }); }
  await nova('retirada aberta', { tipo: 'retirada' });
  { const x = await nova('retirada em rota', { tipo: 'retirada' }); await Ops.atualizarParada(env, G, x.id, { status: 'em_rota' }); }
  await nova('loja aberta', { modalidade: 'retirada_loja' });
  await nova('loja assinada', { modalidade: 'retirada_loja', separado: true, contrato: 'assinado' });
  await nova('uber aberta', { modalidade: 'uber_app' });
  await nova('uber assinada', { modalidade: 'uber_app', separado: true, contrato: 'assinado' });
  { const x = await nova('uber em rota', { modalidade: 'uber_app', separado: true, contrato: 'assinado' }); await Ops.atualizarParada(env, G, x.id, { status: 'em_rota' }); }

  // Dados antigos, gravados antes das travas (existem em produção)
  await rota(await nova('ANTIGA rota sem cilindro'));
  await rota(await nova('ANTIGA rota sem contrato', { separado: true }));
  await rota(await nova('ANTIGA uber rota sem cilindro', { modalidade: 'uber_app' }));
  await rota(await nova('ANTIGA troca rota sem cilindro', { tipo: 'troca' }));
  { // duas retiradas do mesmo cilindro
    const x = await nova('ANTIGA retirada dupla', { tipo: 'retirada' });
    await run(`INSERT INTO ordens_servico (numero, tipo, canal, status, cliente_id, aberta_em) VALUES ('OS-90001','retirada','rota','em_rota',?,datetime('now','-5 days'))`, x.cli);
    const os = await env.DB.prepare(`SELECT id FROM ordens_servico WHERE numero = 'OS-90001'`).first('id');
    await run(`INSERT INTO rotas_paradas (tipo, status, cliente_id, cilindro_recolha_id, os_id, saiu_em, data_programada) VALUES ('retirada','em_rota',?,?,?,datetime('now','-5 days'),date('now','-5 days'))`, x.cli, x.volta.id, os);
    await run(`UPDATE ordens_servico SET parada_id = (SELECT max(id) FROM rotas_paradas) WHERE id = ?`, os);
    await rota(x); await run(`UPDATE cilindros SET localizacao = 'em_transporte', situacao_com = 'aguardando_retirada' WHERE id = ?`, x.volta.id);
    criadas.push({ nome: `${x.nome} (2)`, id: await env.DB.prepare(`SELECT parada_id FROM ordens_servico WHERE id = ?`).bind(os).first('parada_id'), os, cli: x.cli, volta: x.volta });
  }
  { const x = await nova('ANTIGA retirada ja recebida', { tipo: 'retirada' }); await rota(x); await run(`UPDATE cilindros SET localizacao = 'na_play', situacao_com = 'disponivel', condicao_op = 'vazio', local = 'loja', gas = 'vazio', cliente_id = NULL WHERE id = ?`, x.volta.id); }
  { const x = await nova('ANTIGA retirada sem cilindro', { tipo: 'retirada' }); await run(`UPDATE rotas_paradas SET cilindro_recolha_id = NULL WHERE id = ?`, x.id); }
  { const x = await nova('ANTIGA sem tamanho'); await run(`UPDATE rotas_paradas SET capacidade_solicitada = NULL WHERE id = ?`, x.id); }
  { const x = await nova('contrato vencido', { separado: true, contrato: 'assinado' }); await run(`UPDATE contratos SET data_devolucao = date('now','-10 days') WHERE id = (SELECT contrato_id FROM rotas_paradas WHERE id = ?)`, x.id); }
  { const x = await nova('contrato cancelado', { separado: true, contrato: 'assinado' }); await run(`UPDATE contratos SET status = 'cancelado' WHERE id = (SELECT contrato_id FROM rotas_paradas WHERE id = ?)`, x.id); }
  { const x = await nova('cliente sem documento', { separado: false }); await run(`UPDATE clientes SET documento = NULL, documento_limpo = NULL WHERE id = ?`, x.cli); }
  { const x = await nova('separado mas saiu do estoque', { separado: true }); await run(`UPDATE cilindros SET localizacao = 'desconhecida', condicao_op = 'vazio', situacao_com = 'sem_vinculo' WHERE id = ?`, x.sai.id); }
  return criadas;
}
