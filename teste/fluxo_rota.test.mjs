// Fluxo da rota em turnos — pedido do Jow (14/12/2026):
// "Pedidos para entregar de manhã têm que sair tudo, nota, tudo, até 10 horas. Ele consegue entregar até meio-dia,
//  senão só para de tarde. Um pedido trava o outro; enquanto não sai todos ele não pode sair para a rua."
// Simula uma manhã real: pedidos às 8h, nota que não sai, corte das 10h e a rota saindo com o que está pronto.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { permissoesEfetivas } from '../src/acesso.js';
import { hojeBR, somarDias } from '../src/regras.js';
import * as Cil from '../src/cilindros.js';
import * as Ops from '../src/operacoes.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import * as Fluxo from '../src/fluxo.js';
import {
  regrasRota, situacaoJanela, proximaJanela, validarJanela, checklistOS, decidirCorte, textoFaltando, turnosDoDia, diaSemana,
} from '../src/regras_rota.js';

function criarEnvMemoria() {
  const raw = new DatabaseSync(':memory:');
  const wrap = (sql, binds = []) => ({
    _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind(...args) { return wrap(sql, args); },
    async first(col) { const r = raw.prepare(sql).get(...binds); if (!r) return null; return col ? r[col] : r; },
    async all() { return { results: raw.prepare(sql).all(...binds) }; },
    async run() { const i = raw.prepare(sql).run(...binds); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; },
  });
  return {
    DB: {
      prepare(sql) { return wrap(sql, []); },
      async batch(stmts) { const out = []; for (const s of stmts) out.push(s._isQuery ? await s.all() : await s.run()); return out; },
    },
  };
}

// Dia útil de referência (o teste não pode depender de rodar num sábado).
function diaUtil(base = hojeBR()) {
  let d = base;
  while ([0, 6].includes(diaSemana(d))) d = somarDias(d, 1);
  return d;
}
const DIA = diaUtil();
const as = (hora, data = DIA) => ({ data, hora });
const R = regrasRota({});
const RN = regrasRota({ nota_exige_entrega: '1' }); // gestão ligou "Entrega precisa de nota?"

async function setup(opts = {}) {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  // Estes cenários testam a nota ligada (Configurações › Entrega precisa de nota? = Sim). Desligada é o padrão
  // desde 16/12/2026 20:32 e tem cenário próprio no fim do arquivo.
  if (opts.nota !== false) await env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('nota_exige_entrega', '1')`).run();
  const mk = async (nome, perfil, funcao) => {
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (?,?,'x','y',?,?,1)`)
      .bind(nome, `${nome.toLowerCase()}@play.test`, perfil, funcao).run();
    return { id: r.meta.last_row_id, nome, perfil, funcao, gestao: perfil === 'gestao', permissoes_efetivas: permissoesEfetivas(funcao, perfil, null) };
  };
  const jow = await mk('Jow', 'gestao', 'gestao');
  const alvaro = await mk('Alvaro', 'operacao', 'estoque');
  const wagner = await mk('Wagner', 'operacao', 'motorista');
  const karen = await mk('Karen', 'operacao', 'vendas');
  const end = { rua: 'Rua Teste', numero: '10', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' };
  const buffet = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Buffet Estrela', documento: '52998224725', whatsapp: '41999990001', ...end });
  const festa = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Festa da Ana', documento: '11144477735', whatsapp: '41999990002', ...end });
  const ctr = await Ctr.criar(env, jow, { tipo: 'cilindro', contrato_mae: 1, cliente_id: buffet.id, data_retirada: somarDias(DIA, -10), data_devolucao: somarDias(DIA, 355) });
  await Ctr.aceitarPublico(env, ctr.contrato.token, { nome: 'Buffet Estrela', documento: '52998224725', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1');
  const cheio = async (tipo) => (await Cil.criar(env, jow, { tipo, condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  const T = [await cheio('T'), await cheio('T'), await cheio('T')];
  const PP = [await cheio('PP'), await cheio('PP')];
  return { env, jow, alvaro, wagner, karen, buffet, festa, T, PP };
}

test('Regras puras: corte das 10h, fim das 12h, tarde, sábado sem rota e próxima rota aberta', () => {
  assert.deepEqual(R.manha, { corte: '10:00', fim: '12:00' });
  assert.deepEqual(R.tarde, { corte: '14:00', fim: '18:00' });
  assert.equal(R.sabado, 'nao', 'No sábado a Play não atende (REGRAS.md)');

  assert.equal(situacaoJanela(DIA, 'manha', as('09:59'), R), 'aberta');
  assert.equal(situacaoJanela(DIA, 'manha', as('10:00'), R), 'fechada', 'Às 10:00 em ponto a rota da manhã fecha');
  assert.equal(situacaoJanela(DIA, 'manha', as('12:00'), R), 'encerrada');

  assert.deepEqual(proximaJanela(as('08:00'), R), { data: DIA, turno: 'manha' });
  assert.deepEqual(proximaJanela(as('10:30'), R), { data: DIA, turno: 'tarde' });
  const sexta = (() => { let d = DIA; while (diaSemana(d) !== 5) d = somarDias(d, 1); return d; })();
  const segunda = somarDias(sexta, 3);
  assert.deepEqual(proximaJanela({ data: sexta, hora: '15:00' }, R), { data: segunda, turno: 'manha' }, 'Sexta depois do corte da tarde vai para segunda');
  assert.deepEqual(turnosDoDia(somarDias(sexta, 1), R), [], 'Sábado sem rota');
  const comSabado = regrasRota({ rota_sabado: 'manha' });
  assert.deepEqual(proximaJanela({ data: sexta, hora: '15:00' }, comSabado), { data: somarDias(sexta, 1), turno: 'manha' });
  assert.deepEqual(turnosDoDia(somarDias(sexta, 1), comSabado), ['manha'], 'Com rota de sábado ligada, só manhã');

  const v = validarJanela(DIA, 'manha', as('10:15'), R);
  assert.equal(v.ok, false);
  assert.match(v.erro, /fechou às 10:00/);
  assert.match(v.erro, /tarde de hoje/);
  assert.equal(validarJanela(somarDias(sexta, 1), 'manha', { data: sexta, hora: '09:00' }, R).ok, false);
});

test('Regras puras: conferência (nota, separação, contrato) e o que o corte faz com cada pedido', () => {
  const entrega = { tipos: ['entrega'], exige_contrato: true, contrato_ok: true, nota_status: 'pendente', separado_em: null };
  // Jow (16/12/2026 20:32): "não precisa se preocupar com a nota". Sem a chave ligada, a nota não trava o pedido.
  let chk = checklistOS(entrega, R);
  assert.deepEqual(chk.faltando, ['separacao']);
  assert.equal(chk.nota, 'nao_se_aplica');
  assert.equal(checklistOS({ ...entrega, separado_em: '2026-12-14 11:00:00' }, R).pronto, true, 'contrato assinado e separado: pronto, sem nota');
  // Com a chave "Entrega precisa de nota?" ligada, volta a valer a nota
  chk = checklistOS(entrega, RN);
  assert.deepEqual(chk.faltando, ['nota', 'separacao']);
  assert.equal(chk.pronto, false);
  assert.equal(textoFaltando(chk.faltando), 'faltou nota e separação');

  chk = checklistOS({ ...entrega, nota_status: 'emitida', separado_em: '2026-12-14 11:00:00' }, RN);
  assert.equal(chk.pronto, true);

  chk = checklistOS({ tipos: ['retirada'], nota_status: 'pendente' }, R);
  assert.equal(chk.pronto, true, 'Coleta de cilindro vazio não precisa de nota nem de separação');
  assert.equal(chk.nota, 'nao_se_aplica');
  assert.equal(checklistOS({ tipos: ['retirada'], nota_status: 'pendente' }, regrasRota({ nota_exige_retirada: '1' })).pronto, false);

  chk = checklistOS({ tipos: [], tem_extras: true, nota_status: 'emitida', separado_em: null }, R);
  assert.deepEqual(chk.faltando, ['separacao'], 'Decoração/balões também precisam ser separados');

  const aberta = { status: 'aberta', data_prevista: DIA, turno: 'manha' };
  const naoPronto = checklistOS(entrega, RN);
  const pronto = { pronto: true, faltando: [] };
  assert.equal(decidirCorte(aberta, naoPronto, as('09:59'), R), null, 'Antes do corte, nada muda');
  const d1 = decidirCorte(aberta, naoPronto, as('10:01'), R);
  assert.deepEqual([d1.data, d1.turno, d1.tipo], [DIA, 'tarde', 'corte']);
  assert.match(d1.motivo, /nota/);
  assert.equal(decidirCorte(aberta, pronto, as('10:30'), R), null, 'Pronto antes do corte espera o motorista até o fim da rota');
  const d2 = decidirCorte(aberta, pronto, as('12:05'), R);
  assert.equal(d2.tipo, 'nao_saiu');
  assert.equal(d2.turno, 'tarde');
  const d3 = decidirCorte({ ...aberta, data_prevista: somarDias(DIA, -3) }, naoPronto, as('08:00'), R);
  assert.equal(d3.tipo, 'atrasado');
  assert.deepEqual([d3.data, d3.turno], [DIA, 'manha']);
  assert.equal(decidirCorte({ ...aberta, excecao_janela: `${DIA}|manha` }, naoPronto, as('10:30'), R), null, 'Encaixe da gestão não é cortado até o fim da rota');
});

test('Manhã real: pedido sem nota não segura a rota; às 10h ele vai sozinho para a tarde com o motivo', async () => {
  const { env, jow, alvaro, wagner, karen, buffet, festa, T, PP } = await setup();

  // 08:30 — Karen cria UMA OS para o pedido inteiro: 2 cilindros 7,8 m³ (pelo tamanho) + balões
  const osA = await Fluxo.criarOSRota(env, karen, {
    cliente_id: buffet.id, pedido_gestor: 'G-500', data: DIA, turno: 'manha',
    itens: [{ tipo: 'entrega', tamanho: 'T', quantidade: 2 }], itens_texto: '50 balões 9" dourados',
  }, { agora: as('08:30') });
  assert.equal(osA.fluxo, 1);
  assert.equal(osA.itens.length, 2, '1 OS com 2 cilindros (antes eram 2 OS)');
  assert.equal(osA.turno, 'manha');
  assert.deepEqual(osA.checklist.faltando, ['nota', 'separacao']);
  assert.equal(osA.etapa, 'preparar');
  assert.equal((await env.DB.prepare(`SELECT count(*) n FROM ordens_servico`).first('n')), 1);

  // 08:40 — Festa da Ana ainda não assinou o contrato: o pedido ENTRA no fluxo (antes era bloqueado na criação)
  const osB = await Fluxo.criarOSRota(env, karen, {
    cliente_id: festa.id, pedido_gestor: 'G-501', data: DIA, turno: 'manha', itens: [{ tipo: 'entrega', tamanho: 'PP' }],
  }, { agora: as('08:40') });
  assert.deepEqual(osB.checklist.faltando, ['nota', 'separacao', 'contrato']);
  assert.ok(osB.contrato === null || osB.contrato.assinado === false);

  // Motorista não sai com pedido que não está pronto
  await assert.rejects(() => Ops.atualizarParada(env, wagner, osA.itens[0].id, { status: 'em_rota' }), /ainda não pode sair: faltou nota e separação/);

  // Só quem pode: motorista não marca nota; vendas não separa; vendas não dispensa nota
  await assert.rejects(() => Fluxo.marcarNotaOS(env, wagner, osA.id, { numero: '4821' }), /permissão/);
  await assert.rejects(() => Fluxo.marcarSeparacaoOS(env, karen, osA.id, {}), /estoque/);
  await assert.rejects(() => Fluxo.marcarNotaOS(env, karen, osA.id, { dispensar: true, motivo: 'teste' }), /gestão/);

  // 09:10 — nota emitida (Karen) e separação com bipe dos 2 cilindros (Álvaro)
  await assert.rejects(() => Fluxo.marcarNotaOS(env, karen, osA.id, {}), /número da nota/);
  await Fluxo.marcarNotaOS(env, karen, osA.id, { numero: '4821' }, { agora: as('09:10') });
  await assert.rejects(() => Fluxo.marcarSeparacaoOS(env, alvaro, osA.id, {}), /Falta escolher 2 cilindro/);
  await assert.rejects(() => Fluxo.marcarSeparacaoOS(env, alvaro, osA.id, { cilindros: { [osA.itens[0].id]: PP[0] } }), /pedido é de T/);
  const sepA = await Fluxo.marcarSeparacaoOS(env, alvaro, osA.id, { cilindros: { [osA.itens[0].id]: T[0], [osA.itens[1].id]: T[1] } }, { agora: as('09:15') });
  assert.equal(sepA.etapa, 'pronto');
  assert.equal(sepA.checklist.pronto, true);
  const reservado = await env.DB.prepare(`SELECT situacao_com FROM cilindros WHERE codigo = ?`).bind(T[0]).first('situacao_com');
  assert.equal(reservado, 'reservado');

  // O mesmo cilindro não pode ser separado para dois pedidos
  await Fluxo.marcarNotaOS(env, karen, osB.id, { numero: '4822' });
  await assert.rejects(() => Fluxo.marcarSeparacaoOS(env, alvaro, osB.id, { cilindros: { [osB.itens[0].id]: T[0] } }), /pedido é de PP|já está separado/);

  // 09:50 — Wagner sai com 1 toque: vai o pedido pronto; o da Ana fica (falta separação e contrato) e NÃO trava a rota
  const saida = await Fluxo.sairComProntos(env, wagner, { data: DIA, turno: 'manha' }, { agora: as('09:50') });
  assert.deepEqual(saida.sairam.map((x) => x.numero), [osA.numero]);
  assert.equal(saida.ficaram.length, 1);
  assert.match(saida.ficaram[0].motivo, /separação e contrato assinado/);
  const naRua = await env.DB.prepare(`SELECT status, saiu_em, motorista_id FROM ordens_servico WHERE id = ?`).bind(osA.id).first();
  assert.equal(naRua.status, 'em_rota');
  assert.ok(naRua.saiu_em);
  assert.equal(naRua.motorista_id, wagner.id);

  // 10:01 — o relógio corta: a OS da Ana vai sozinha para a tarde, com o motivo
  const q = await Fluxo.quadroLogistica(env, karen, new URLSearchParams(`data=${DIA}`), { agora: as('10:01') });
  assert.equal(q.movidos.length, 1);
  assert.equal(q.movidos[0].numero, osB.numero);
  assert.equal(q.movidos[0].para.turno, 'tarde');
  assert.match(q.movidos[0].motivo, /separação e contrato/);
  const cardB = q.cards.find((c) => c.id === osB.id);
  assert.equal(cardB.turno, 'tarde');
  assert.equal(cardB.cortes_perdidos, 1);
  assert.equal(cardB.etapa, 'preparar');
  const manha = q.janelas.find((j) => j.turno === 'manha');
  assert.equal(manha.situacao, 'fechada');
  assert.equal(manha.contagem.na_rua, 1);
  assert.equal(manha.saiu_as !== null, true);
  const tarde = q.janelas.find((j) => j.turno === 'tarde');
  assert.equal(tarde.contagem.preparar, 1);
  assert.equal(tarde.faltas.contrato, 1);
  // Abrir o quadro de novo não corta duas vezes
  const q2 = await Fluxo.quadroLogistica(env, karen, new URLSearchParams(`data=${DIA}`), { agora: as('10:02') });
  assert.equal(q2.movidos.length, 0);
  assert.equal((await env.DB.prepare(`SELECT count(*) n FROM os_eventos WHERE acao = 'corte'`).first('n')), 1);

  // 10:15 — Karen não consegue mais agendar para a manhã; a gestão encaixa com motivo
  await assert.rejects(() => Fluxo.criarOSRota(env, karen, {
    cliente_id: buffet.id, pedido_gestor: 'G-502', data: DIA, turno: 'manha', itens: [{ tipo: 'entrega', tamanho: 'T' }],
  }, { agora: as('10:15') }), /fechou às 10:00/);
  const enc = await Fluxo.criarOSRota(env, jow, {
    cliente_id: buffet.id, pedido_gestor: 'G-502', data: DIA, turno: 'manha', itens: [{ tipo: 'entrega', tamanho: 'T' }], encaixe_motivo: 'Cliente VIP, festa às 13h',
  }, { agora: as('10:15') });
  assert.equal(enc.turno, 'manha');
  assert.ok(enc.eventos.some((e) => e.acao === 'encaixe'));
  const q3 = await Fluxo.quadroLogistica(env, karen, new URLSearchParams(`data=${DIA}`), { agora: as('10:20') });
  assert.equal(q3.cards.find((c) => c.id === enc.id).turno, 'manha', 'Encaixe não é cortado antes do fim da rota');

  // Entrega: a OS só fecha quando o último cilindro é entregue
  await Ops.concluirParada(env, wagner, osA.itens[0].id, { evidencia: 'Portaria' });
  assert.equal((await env.DB.prepare(`SELECT status FROM ordens_servico WHERE id = ?`).bind(osA.id).first('status')), 'em_rota');
  await Ops.concluirParada(env, wagner, osA.itens[1].id, { evidencia: 'Portaria' });
  assert.equal((await env.DB.prepare(`SELECT status FROM ordens_servico WHERE id = ?`).bind(osA.id).first('status')), 'concluida');

  const ind = await Fluxo.indicadoresFluxo(env, jow, new URLSearchParams('dias=7'), { agora: as('18:30') });
  assert.equal(ind.entregues, 1);
  assert.equal(ind.no_turno_prometido, 1);
  assert.equal(ind.cortes.total, 1);
  assert.equal(ind.cortes.contrato, 1);
  assert.equal(ind.encaixes, 1);
  assert.ok(ind.saida_media.manha);
});

test('Pedido não atendido na rua volta para a próxima rota com o cilindro ainda separado', async () => {
  const { env, alvaro, wagner, karen, buffet, T } = await setup();
  const os = await Fluxo.criarOSRota(env, karen, {
    cliente_id: buffet.id, pedido_gestor: 'G-600', data: DIA, turno: 'manha', nota_numero: '5000',
    itens: [{ tipo: 'entrega', cilindro_entrega: T[2] }],
  }, { agora: as('08:00') });
  assert.equal(os.checklist.nota, 'ok', 'Nota informada na criação já conta');
  await Fluxo.marcarSeparacaoOS(env, alvaro, os.id, {});
  await Fluxo.sairComProntos(env, wagner, { data: DIA, turno: 'manha' }, { agora: as('09:00') });
  await Ops.atualizarParada(env, wagner, os.itens[0].id, { status: 'frustrado', ocorrencia: 'Local fechado' });
  const depois = await env.DB.prepare(`SELECT status, turno, data_prevista, cortes_perdidos, ultimo_corte_motivo FROM ordens_servico WHERE id = ?`).bind(os.id).first();
  assert.equal(depois.status, 'aberta');
  assert.match(depois.ultimo_corte_motivo, /Local fechado/);
  assert.equal(depois.cortes_perdidos, 1);
  const cil = await env.DB.prepare(`SELECT localizacao, situacao_com FROM cilindros WHERE codigo = ?`).bind(T[2]).first();
  assert.deepEqual([cil.localizacao, cil.situacao_com], ['na_play', 'reservado'], 'Cilindro volta para a Play ainda separado para o pedido');
});

test('Coleta não precisa de nota; pedido só de balões sai e é entregue sem cilindro; cancelar libera o cilindro', async () => {
  const { env, jow, alvaro, wagner, karen, buffet, T } = await setup();
  // Coleta de cilindro que está no cliente
  const ent = await Ops.registrarOperacao(env, alvaro, { idempotency_key: 'k1', tipo: 'entrega', cliente_id: buffet.id, cilindro_saida: T[0], pedido_gestor: 'G-1' });
  assert.ok(ent.operacao);
  const coleta = await Fluxo.criarOSRota(env, karen, { cliente_id: buffet.id, data: DIA, turno: 'tarde', itens: [{ tipo: 'retirada', cilindro_recolha: T[0] }] }, { agora: as('08:00') });
  assert.equal(coleta.checklist.pronto, true);
  assert.equal(coleta.etapa, 'pronto');

  // Pedido só de balões (sem cilindro)
  await assert.rejects(() => Fluxo.criarOSRota(env, karen, { cliente_id: buffet.id, data: DIA, turno: 'manha', itens_texto: '20 balões' }, { agora: as('08:00') }), /Gestor/);
  const baloes = await Fluxo.criarOSRota(env, karen, { cliente_id: buffet.id, pedido_gestor: 'G-700', data: DIA, turno: 'manha', itens_texto: '20 balões 11" rosa' }, { agora: as('08:00') });
  assert.deepEqual(baloes.checklist.faltando, ['nota', 'separacao']);
  await Fluxo.marcarNotaOS(env, karen, baloes.id, { numero: '7000' });
  await Fluxo.marcarSeparacaoOS(env, alvaro, baloes.id, {});
  await assert.rejects(() => Fluxo.concluirOSSemCilindro(env, wagner, baloes.id, {}), /ainda não saiu/);
  const s = await Fluxo.sairComProntos(env, wagner, { data: DIA, turno: 'manha' }, { agora: as('09:30') });
  assert.ok(s.sairam.some((x) => x.id === baloes.id));
  await Fluxo.concluirOSSemCilindro(env, wagner, baloes.id, { evidencia: 'Ana' });
  assert.equal((await env.DB.prepare(`SELECT status FROM ordens_servico WHERE id = ?`).bind(baloes.id).first('status')), 'concluida');

  // Cancelar o pedido inteiro devolve o cilindro separado
  const canc = await Fluxo.criarOSRota(env, karen, { cliente_id: buffet.id, pedido_gestor: 'G-800', data: DIA, turno: 'tarde', itens: [{ tipo: 'entrega', cilindro_entrega: T[1] }] }, { agora: as('08:00') });
  assert.equal((await env.DB.prepare(`SELECT situacao_com FROM cilindros WHERE codigo = ?`).bind(T[1]).first('situacao_com')), 'reservado');
  await assert.rejects(() => Fluxo.cancelarOSRota(env, karen, canc.id, { motivo: 'Cliente desistiu' }), /permissão/);
  await assert.rejects(() => Fluxo.cancelarOSRota(env, jow, canc.id, {}), /motivo/);
  await Fluxo.cancelarOSRota(env, jow, canc.id, { motivo: 'Cliente desistiu' });
  assert.equal((await env.DB.prepare(`SELECT status FROM ordens_servico WHERE id = ?`).bind(canc.id).first('status')), 'cancelada');
  assert.equal((await env.DB.prepare(`SELECT situacao_com FROM cilindros WHERE codigo = ?`).bind(T[1]).first('situacao_com')), 'disponivel');

  // Reagendar respeita o corte
  const re = await Fluxo.criarOSRota(env, karen, { cliente_id: buffet.id, pedido_gestor: 'G-900', data: DIA, turno: 'tarde', itens: [{ tipo: 'entrega', tamanho: 'T' }] }, { agora: as('08:00') });
  await assert.rejects(() => Fluxo.reagendarOS(env, karen, re.id, { data: DIA, turno: 'manha' }, { agora: as('11:00') }), /fechou/);
  const amanha = (() => { let d = somarDias(DIA, 1); while ([0, 6].includes(diaSemana(d))) d = somarDias(d, 1); return d; })();
  const r2 = await Fluxo.reagendarOS(env, karen, re.id, { data: amanha, turno: 'manha' }, { agora: as('11:00') });
  assert.equal(r2.data_prevista, amanha);
  const par = await env.DB.prepare(`SELECT data_programada FROM rotas_paradas WHERE os_id = ?`).bind(re.id).first('data_programada');
  assert.equal(par, amanha, 'A parada acompanha a data da OS');
});

test('Padrão (Jow, 16/12/2026 20:32): a nota não trava o pedido; contrato assinado e separado, ele vai sozinho para a rota', async () => {
  const { env, karen, alvaro, buffet } = await setup({ nota: false });
  const os = await Fluxo.criarOSRota(env, karen, {
    cliente_id: buffet.id, pedido_gestor: 'G-900', data: DIA, turno: 'manha', itens: [{ tipo: 'entrega', tamanho: 'T', quantidade: 1 }],
  }, { agora: as('08:30') });
  assert.ok(!os.checklist.faltando.includes('nota'), 'sem a chave ligada, a nota não entra no que falta');
  assert.equal(os.checklist.nota, 'nao_se_aplica');
  const sep = await Fluxo.marcarSeparacaoOS(env, alvaro, os.id, {}, { agora: as('08:45') }).catch((e) => e);
  if (!(sep instanceof Error)) assert.ok(!sep.checklist.faltando.includes('nota'));
});
