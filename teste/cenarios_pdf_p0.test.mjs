// Cenários P0 do PDF "Play OS: redesenho e 200 cenários" (14/12/2026), rodados primeiro numa cópia da produção:
// ES-14/OS-07: o balcão entregava um cilindro que o estoque já tinha separado para um pedido da rota;
// RT-02: o pedido saía para a rua mesmo com o cilindro separado fora da Play (o motorista descobria na porta do cliente);
// RT-11/RT-18: sem sinal a tela mostrava "Failed to fetch", e cada novo toque mandava uma chave nova (sem proteção contra duplicar).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { permissoesEfetivas } from '../src/acesso.js';
import { hojeBR, somarDias } from '../src/regras.js';
import { diaSemana } from '../src/regras_rota.js';
import * as Cil from '../src/cilindros.js';
import * as Ops from '../src/operacoes.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import * as Fluxo from '../src/fluxo.js';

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

function diaUtil(base = hojeBR()) {
  let d = base;
  while ([0, 6].includes(diaSemana(d))) d = somarDias(d, 1);
  return d;
}
const DIA = diaUtil();
const as = (hora, data = DIA) => ({ data, hora });

async function setup() {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  const mk = async (nome, perfil, funcao) => {
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (?,?,'x','y',?,?,1)`)
      .bind(nome, `${nome.toLowerCase()}@play.test`, perfil, funcao).run();
    return { id: r.meta.last_row_id, nome, perfil, funcao, gestao: perfil === 'gestao', permissoes_efetivas: permissoesEfetivas(funcao, perfil, null) };
  };
  const jow = await mk('Jow', 'gestao', 'gestao');
  const alvaro = await mk('Alvaro', 'operacao', 'estoque');
  const wagner = await mk('Wagner', 'operacao', 'entrega');
  const karen = await mk('Karen', 'vendas', 'vendas');
  const end = { rua: 'Rua Teste', numero: '10', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' };
  const comContrato = async (nome, documento, whatsapp) => {
    const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome, documento, whatsapp, ...end });
    const ctr = await Ctr.criar(env, jow, { tipo: 'cilindro', contrato_mae: 1, cliente_id: cli.id, data_retirada: somarDias(DIA, -10), data_devolucao: somarDias(DIA, 355) });
    await Ctr.aceitarPublico(env, ctr.contrato.token, { nome, documento, aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1');
    return cli;
  };
  const buffet = await comContrato('Buffet Estrela', '52998224725', '41999990001');
  const loja = await comContrato('Loja Sol', '11144477735', '41999990002');
  const cheio = async (tipo) => (await Cil.criar(env, jow, { tipo, condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  return { env, jow, alvaro, wagner, karen, buffet, loja, cheio };
}

const cil = (env, codigo) => env.DB.prepare(`SELECT localizacao, condicao_op, situacao_com, cliente_id FROM cilindros WHERE codigo = ?`).bind(codigo).first();

async function pedidoSeparado(ctx, cilindro, pedido = 'G-1') {
  const { env, alvaro, karen, buffet } = ctx;
  const os = await Fluxo.criarOSRota(env, karen, {
    cliente_id: buffet.id, pedido_gestor: pedido, data: DIA, turno: 'manha', nota_numero: `NF-${pedido}`,
    itens: [{ tipo: 'entrega', tamanho: 'PP' }],
  }, { agora: as('08:00') });
  await Fluxo.marcarSeparacaoOS(env, alvaro, os.id, { cilindros: { [os.itens[0].id]: cilindro } });
  return os;
}

test('ES-14/OS-07: cilindro separado para um pedido da rota não sai pelo balcão nem numa troca de outro pedido', async () => {
  const ctx = await setup();
  const { env, jow, alvaro, wagner, buffet, loja, cheio } = ctx;
  const x = await cheio('PP');
  const os = await pedidoSeparado(ctx, x);

  await assert.rejects(
    Ops.registrarOperacaoLote(env, alvaro, { modo: 'entrega', cliente_id: loja.id, saidas: [{ codigo: x }], pedido_gestor: 'B-1' }),
    /separado para OS-/,
  );
  await assert.rejects(
    Ops.registrarOperacao(env, jow, { idempotency_key: 'd-1', tipo: 'entrega', cliente_id: loja.id, cilindro_saida: x, pedido_gestor: 'B-2' }),
    /separado para OS-/,
    'Nem a gestão leva o cilindro separado para outro pedido',
  );

  // Troca no balcão: a volta do cliente não pode ficar gravada sozinha quando a saída é recusada
  const naLoja = await cheio('PP');
  await Ops.registrarOperacao(env, alvaro, { idempotency_key: 'l-1', tipo: 'entrega', cliente_id: loja.id, cilindro_saida: naLoja, pedido_gestor: 'B-3' });
  await assert.rejects(
    Ops.registrarOperacaoLote(env, alvaro, { modo: 'troca', cliente_id: loja.id, pedido_gestor: 'B-4', entradas: [{ codigo: naLoja, bar: 0 }], saidas: [{ codigo: x }] }),
    /separado para OS-/,
  );
  assert.equal((await cil(env, naLoja)).localizacao, 'no_cliente', 'A volta não foi gravada pela metade');
  await assert.rejects(
    Ops.registrarOperacao(env, alvaro, { idempotency_key: 't-1', tipo: 'troca', cliente_id: loja.id, cilindro_retorno: naLoja, cilindro_saida: x, bar: 0, pedido_gestor: 'B-5' }),
    /separado para OS-/,
  );

  const sx = await cil(env, x);
  assert.deepEqual([sx.localizacao, sx.situacao_com], ['na_play', 'reservado'], 'Continua separado na Play');

  // O pedido para o qual ele foi separado sai e é entregue normalmente
  await Fluxo.sairComProntos(env, wagner, { data: DIA, turno: 'manha' }, { agora: as('09:00') });
  await Ops.concluirParada(env, wagner, os.itens[0].id, { evidencia: 'Portaria' });
  const fim = await cil(env, x);
  assert.deepEqual([fim.localizacao, fim.cliente_id], ['no_cliente', buffet.id]);
});

test('RT-02: pedido cujo cilindro separado saiu da Play não vai para a rua, e a separação pede outro cheio', async () => {
  const ctx = await setup();
  const { env, alvaro, wagner, cheio } = ctx;
  const x = await cheio('PP');
  const y = await cheio('PP');
  const os = await pedidoSeparado(ctx, x);

  // O cilindro separado sai da Play por outro caminho (ajuste, inventário, engano no cadastro...)
  await env.DB.prepare(`UPDATE cilindros SET localizacao = 'no_cliente', situacao_com = 'em_comodato' WHERE codigo = ?`).bind(x).run();

  const r = await Fluxo.sairComProntos(env, wagner, { data: DIA, turno: 'manha' }, { agora: as('09:00') });
  const ficou = r.ficaram.find((f) => f.id === os.id);
  assert.ok(ficou, 'O pedido não sai sem o cilindro na Play');
  assert.ok(ficou.faltando.includes('separacao'));
  assert.equal(await env.DB.prepare(`SELECT status FROM ordens_servico WHERE id = ?`).bind(os.id).first('status'), 'aberta');

  // Confirmar de novo o mesmo cilindro não resolve: o estoque é avisado do motivo
  await assert.rejects(
    Fluxo.marcarSeparacaoOS(env, alvaro, os.id, { cilindros: { [os.itens[0].id]: x } }),
    new RegExp(`${x} não está mais na Play`),
  );

  // Com outro cheio, o pedido sai
  await Fluxo.marcarSeparacaoOS(env, alvaro, os.id, { cilindros: { [os.itens[0].id]: y } });
  const r2 = await Fluxo.sairComProntos(env, wagner, { data: DIA, turno: 'manha' }, { agora: as('09:05') });
  assert.ok(r2.sairam.some((s) => s.id === os.id));
});

// ---------- Tela (pagina.html) ----------
function carregarPagina(fetchImpl) {
  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  const src = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)][1][1];
  const el = (id) => ({ id, innerHTML: '', textContent: '', value: '', className: '', style: {}, appendChild() {}, remove() {}, focus() {}, querySelector: () => el('q'), querySelectorAll: () => [] });
  const document = { getElementById: (id) => el(id), createElement: (t) => el(t), addEventListener() {}, querySelector: () => el('q'), querySelectorAll: () => [] };
  const window = { location: { hash: '', origin: 'https://play-os.test', pathname: '/' }, addEventListener() {}, open() {}, navigator: { clipboard: { writeText: async () => {} } } };
  const ctx = vm.createContext({
    window, document, location: window.location, navigator: window.navigator, console,
    setTimeout: () => 0, clearTimeout: () => {}, fetch: fetchImpl,
    URL, URLSearchParams, FormData, Intl, Date, Math, JSON, Object, Array, String, Number, Boolean,
    Set, Map, RegExp, Error, TypeError, Promise, encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
  });
  vm.runInContext(src.replace(/\bboot\(\)\s*;?\s*$/, ''), ctx);
  return ctx;
}

test('RT-11/RT-18: sem sinal a tela avisa em português e a nova tentativa repete a mesma chave (o servidor não duplica)', async () => {
  const enviados = [];
  let modo = 'sem_rede';
  const ctx = carregarPagina(async (url, opts) => {
    enviados.push({ url, body: JSON.parse(opts.body || 'null') });
    if (modo === 'sem_rede') throw new TypeError('Failed to fetch');
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  });
  ctx.corpo = (chave) => ({ idempotency_key: chave, tipo: 'retirada', cilindro_retorno: 'PB-0001', bar: 0 });

  await assert.rejects(vm.runInContext(`api('/api/operacoes', { method: 'POST', body: corpo('k1') })`, ctx), (e) => {
    assert.match(e.message, /Sem conexão/);
    assert.doesNotMatch(e.message, /Failed to fetch/);
    return true;
  });

  modo = 'ok';
  await vm.runInContext(`api('/api/operacoes', { method: 'POST', body: corpo('k2') })`, ctx);
  assert.equal(enviados.at(-1).body.idempotency_key, 'k1', 'A nova tentativa do mesmo registro usa a chave da tentativa sem resposta');

  await vm.runInContext(`api('/api/operacoes', { method: 'POST', body: corpo('k3') })`, ctx);
  assert.equal(enviados.at(-1).body.idempotency_key, 'k3', 'Depois de uma resposta, um registro novo usa chave nova');
});

test('OS-18: dois toques seguidos no mesmo botão mandam um envio só', async () => {
  let chamadas = 0;
  const esperando = [];
  const liberar = () => esperando.splice(0).forEach((r) => r());
  const ctx = carregarPagina(async () => {
    chamadas++;
    await new Promise((r) => { esperando.push(r); });
    return { ok: true, status: 200, json: async () => ({ numero: 'OS-00001' }) };
  });
  const corpo = `{ idempotency_key: Math.random().toString(36), tipo: 'entrega', cliente_id: 1, cilindro_saida: 'PB-0001' }`;
  const p1 = vm.runInContext(`api('/api/operacoes', { method: 'POST', body: ${corpo} })`, ctx);
  const p2 = vm.runInContext(`api('/api/operacoes', { method: 'POST', body: ${corpo} })`, ctx);
  await new Promise((r) => setImmediate(r));
  liberar();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(chamadas, 1);
  assert.equal(r1.numero, 'OS-00001');
  assert.equal(r2.numero, 'OS-00001');
});

test('ES-14 na tela: o balcão não oferece cilindro separado para um pedido da rota', () => {
  const ctx = carregarPagina(async () => ({ ok: true, status: 200, json: async () => ({}) }));
  ctx.c = (situacao_com) => ({ codigo: 'PB-0001', tipo: 'PP', propriedade: 'play', localizacao: 'na_play', condicao_op: 'cheio', situacao_com });
  assert.equal(vm.runInContext(`elegivelFluxo(c('disponivel'), 'saida')`, ctx), true);
  assert.equal(vm.runInContext(`elegivelFluxo(c('reservado'), 'saida')`, ctx), false);
});
