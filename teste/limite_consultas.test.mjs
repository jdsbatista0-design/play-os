// Limite da Cloudflare: 50 consultas ao banco por requisição no plano gratuito (um db.batch conta como 1).
// Se uma tela passar disso, a requisição quebra em produção. Este teste conta as idas ao banco de cada
// operação do fluxo da rota com volume de dia cheio (pedido grande, 30 cortes de uma vez, rota com 7 pedidos).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { permissoesEfetivas, hashSenha } from '../src/acesso.js';
import { hojeBR, somarDias } from '../src/regras.js';
import { diaSemana } from '../src/regras_rota.js';
import * as Cil from '../src/cilindros.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import * as Fluxo from '../src/fluxo.js';

// O Worker importa a página e os arquivos estáticos como módulos (igual ao scripts/demo_servidor.mjs).
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.html') || url.endsWith('.txt')) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(fs.readFileSync(fileURLToPath(url), 'utf8'))};` };
    }
    if (url.endsWith('.png')) {
      return { format: 'module', shortCircuit: true, source: 'export default new ArrayBuffer(0);' };
    }
    return nextLoad(url, context);
  },
});
const { default: worker } = await import('../src/index.js');

const LIMITE_CLOUDFLARE = 50;
// Margem para o que toda requisição já gasta antes da tela (sessão, esquema, auditoria).
const ORCAMENTO_TELA = 30;

function criarEnvContado() {
  const raw = new DatabaseSync(':memory:');
  const cont = { n: 0 };
  const exec = (sql, binds, modo, col) => {
    const st = raw.prepare(sql);
    if (modo === 'first') { const r = st.get(...binds); if (!r) return null; return col ? r[col] : r; }
    if (modo === 'all') return { results: st.all(...binds) };
    const i = st.run(...binds);
    return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } };
  };
  const wrap = (sql, binds = []) => ({
    _sql: sql,
    _binds: binds,
    _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind(...args) {
      assert.ok(args.length <= 100, `D1 aceita no máximo 100 parâmetros por consulta (veio ${args.length})`);
      return wrap(sql, args);
    },
    async first(col) { cont.n++; return exec(sql, binds, 'first', col); },
    async all() { cont.n++; return exec(sql, binds, 'all'); },
    async run() { cont.n++; return exec(sql, binds, 'run'); },
  });
  return {
    cont,
    DB: {
      prepare(sql) { return wrap(sql, []); },
      async batch(stmts) { cont.n++; return stmts.map((s) => exec(s._sql, s._binds, s._isQuery ? 'all' : 'run')); },
    },
  };
}

async function contar(env, fn) {
  const antes = env.cont.n;
  const r = await fn();
  return { r, n: env.cont.n - antes };
}

function diaUtil(base) {
  let d = base;
  while ([0, 6].includes(diaSemana(d))) d = somarDias(d, 1);
  return d;
}
const DIA = diaUtil(somarDias(hojeBR(), 7));
let ONTEM_UTIL = somarDias(DIA, -1);
while ([0, 6].includes(diaSemana(ONTEM_UTIL))) ONTEM_UTIL = somarDias(ONTEM_UTIL, -1);
const as = (hora, data = DIA) => ({ data, hora });

async function setup() {
  const env = criarEnvContado();
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  const { hash, sal } = await hashSenha('demo1234');
  const mk = async (nome, perfil, funcao) => {
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (?,?,?,?,?,?,1)`)
      .bind(nome, `${nome.toLowerCase()}@play.test`, hash, sal, perfil, funcao).run();
    return { id: r.meta.last_row_id, nome, perfil, funcao, gestao: perfil === 'gestao', permissoes_efetivas: permissoesEfetivas(funcao, perfil, null) };
  };
  const jow = await mk('Jow', 'gestao', 'gestao');
  const alvaro = await mk('Alvaro', 'operacao', 'estoque');
  const wagner = await mk('Wagner', 'operacao', 'motorista');
  const karen = await mk('Karen', 'operacao', 'vendas');
  const end = { rua: 'Rua Teste', numero: '10', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' };
  const buffet = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Buffet Estrela', documento: '52998224725', whatsapp: '41999990001', ...end });
  const ctr = await Ctr.criar(env, jow, { tipo: 'cilindro', contrato_mae: 1, cliente_id: buffet.id, data_retirada: somarDias(DIA, -30), data_devolucao: somarDias(DIA, 335) });
  await Ctr.aceitarPublico(env, ctr.contrato.token, { nome: 'Buffet Estrela', documento: '52998224725', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1');
  const T = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 14, condicao_op: 'cheio', motivo: 'Inicial' })).criados;
  const PP = (await Cil.criar(env, jow, { tipo: 'PP', quantidade: 2, condicao_op: 'cheio', motivo: 'Inicial' })).criados;
  return { env, jow, alvaro, wagner, karen, buffet, T, PP };
}

test('Limite de 50 consultas: pedido grande, separação, nota, quadro com 30 cortes, saída, ocorrência e cancelamento', async (t) => {
  const { env, jow, alvaro, wagner, karen, buffet, T, PP } = await setup();
  assert.ok(T.length >= 14, 'setup precisa de 14 cilindros T cheios');
  const med = {};

  // 1) Karen abre um pedido grande: 5 T por tamanho + 1 PP escolhido + outros itens
  const c1 = await contar(env, () => Fluxo.criarOSRota(env, karen, {
    cliente_id: buffet.id, pedido_gestor: '7001',
    itens: [{ tipo: 'entrega', tamanho: 'T', quantidade: 5 }, { tipo: 'entrega', cilindro_entrega: PP[0] }],
    itens_texto: '2 pacotes de balão 9" + fitilho',
  }, { agora: as('08:00') }));
  med.criar_pedido_6_cilindros = c1.n;
  const os1 = c1.r;
  assert.equal(os1.itens.length, 6);

  // 2) Álvaro separa os 5 T (escolhe cilindro por cilindro) e conclui
  const tItens = os1.itens.filter((i) => i.capacidade_solicitada === 'T');
  const escolha = Object.fromEntries(tItens.map((it, k) => [it.id, T[k]]));
  const c2 = await contar(env, () => Fluxo.marcarSeparacaoOS(env, alvaro, os1.id, { cilindros: escolha }, { agora: as('08:20') }));
  med.separar_5_cilindros = c2.n;
  assert.equal(c2.r.checklist.separacao, 'ok');

  // 3) Karen lança a nota
  const c3 = await contar(env, () => Fluxo.marcarNotaOS(env, karen, os1.id, { numero: '4821' }, { agora: as('08:25') }));
  med.lancar_nota = c3.n;
  assert.equal(c3.r.checklist.pronto, true);

  // 4) 30 pedidos de ontem que não saíram: o quadro de hoje move todos de uma vez
  for (let k = 0; k < 30; k++) {
    await Fluxo.criarOSRota(env, karen, { cliente_id: buffet.id, pedido_gestor: String(8000 + k), itens: [{ tipo: 'entrega', tamanho: 'T', quantidade: 1 }] }, { agora: as('07:00', ONTEM_UTIL) });
  }
  const c4 = await contar(env, () => Fluxo.quadroLogistica(env, wagner, null, { agora: as('08:30') }));
  med.quadro_com_30_cortes = c4.n;
  assert.equal(c4.r.movidos.length, 30, 'os 30 pedidos atrasados mudam de rota no mesmo carregamento');
  const c4b = await contar(env, () => Fluxo.quadroLogistica(env, wagner, null, { agora: as('08:31') }));
  med.quadro_sem_cortes = c4b.n;
  assert.equal(c4b.r.movidos.length, 0, 'abrir o quadro de novo não move de novo');

  // 5) Mais 6 pedidos prontos (nota + separação) e a rota sai com todos num toque
  const prontos = [];
  for (let k = 0; k < 6; k++) {
    const o = await Fluxo.criarOSRota(env, karen, { cliente_id: buffet.id, pedido_gestor: String(9000 + k), nota_numero: String(5000 + k), itens: [{ tipo: 'entrega', tamanho: 'T', quantidade: 1 }] }, { agora: as('08:40') });
    await Fluxo.marcarSeparacaoOS(env, alvaro, o.id, { cilindros: { [o.itens[0].id]: T[5 + k] } }, { agora: as('08:45') });
    prontos.push(o.id);
  }
  const c5 = await contar(env, () => Fluxo.sairComProntos(env, wagner, { turno: 'manha' }, { agora: as('09:10') }));
  med.sair_com_7_prontos = c5.n;
  assert.equal(c5.r.sairam.length, 7, 'o pedido grande + 6 prontos saem; os 30 sem nota ficam');
  assert.ok(c5.r.ficaram.length >= 30);
  const naRua = await env.DB.prepare(`SELECT count(*) n FROM cilindros WHERE localizacao = 'em_transporte'`).first('n');
  assert.equal(naRua, 12, '5 T + 1 PP + 6 T em transporte');

  // 6) Um pedido não atendido volta para a próxima rota, outro aberto é cancelado
  const c6 = await contar(env, () => Fluxo.naoAtendidaOS(env, wagner, os1.id, { motivo: 'Local fechado' }, { agora: as('10:30') }));
  med.nao_atendida = c6.n;
  assert.equal(c6.r.status, 'aberta');
  const aberto = c4.r.cards.find((c) => c.etapa === 'preparar');
  const c7 = await contar(env, () => Fluxo.cancelarOSRota(env, jow, aberto.id, { motivo: 'Cliente desistiu' }));
  med.cancelar = c7.n;

  // 7) Detalhe e indicadores
  med.detalhe_os = (await contar(env, () => Fluxo.detalheOSFluxo(env, jow, os1.id, { agora: as('10:31') }))).n;
  med.indicadores = (await contar(env, () => Fluxo.indicadoresFluxo(env, jow, null, { agora: as('10:32') }))).n;

  t.diagnostic(`consultas por operação: ${JSON.stringify(med)}`);
  for (const [nome, n] of Object.entries(med)) {
    assert.ok(n <= ORCAMENTO_TELA, `${nome} fez ${n} consultas (orçamento ${ORCAMENTO_TELA}, limite Cloudflare ${LIMITE_CLOUDFLARE})`);
  }
  // Operações em lote não podem crescer com o volume
  assert.ok(med.quadro_com_30_cortes <= 10, `quadro com 30 cortes: ${med.quadro_com_30_cortes} consultas`);
  assert.ok(med.sair_com_7_prontos <= 10, `saída de 7 pedidos: ${med.sair_com_7_prontos} consultas`);
});

test('Limite de 50 consultas: requisição inteira pelo Worker (sessão + tela) fica longe do limite', async (t) => {
  const { env } = await setup();
  const base = 'http://localhost';
  const login = await worker.fetch(new Request(`${base}/api/entrar`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-PB': '1' }, body: JSON.stringify({ email: 'wagner@play.test', senha: 'demo1234' }),
  }), env);
  assert.equal(login.status, 200);
  const cookie = String(login.headers.get('set-cookie') || '').split(';')[0];
  const antes = env.cont.n;
  const r = await worker.fetch(new Request(`${base}/api/logistica/quadro`, { headers: { Cookie: cookie, 'X-PB': '1' } }), env);
  const n = env.cont.n - antes;
  assert.equal(r.status, 200);
  t.diagnostic(`GET /api/logistica/quadro pelo Worker: ${n} consultas`);
  assert.ok(n <= 20, `GET /api/logistica/quadro fez ${n} consultas no total`);
});

test('Limite de 50 consultas: importar 500 clientes de uma vez faz poucas consultas', async () => {
  const { env, jow } = await setup();
  const { importarClientesCustodia } = await import('../src/clientes_custodia.js');
  const linhas = Array.from({ length: 500 }, (_, k) => ({ nome: `Cliente Importado ${k + 1}`, telefone: `4198${String(100000 + k).padStart(7, '0')}`, bairro: 'Hauer', cidade: 'Curitiba', estado: 'PR' }));
  const antes = env.cont.n;
  const r = await importarClientesCustodia(env, jow, { linhas });
  const n = env.cont.n - antes;
  assert.equal(r.importados, 500);
  assert.ok(n <= 10, `importar 500 clientes fez ${n} consultas`);
  const total = await env.DB.prepare(`SELECT count(*) n FROM clientes WHERE nome LIKE 'Cliente Importado %'`).first('n');
  assert.equal(total, 500);
});
