// Testes TDD — Decisões de 06/12/2026 e Correções Obrigatórias da Auditoria (Seções 3 e 4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { garantirAdmin, permissoesEfetivas } from '../src/acesso.js';
import { params, limparCacheParams } from '../src/util.js';
import { escolherAmbiente } from '../src/ambiente.js';
import { horasUteisEntre, contaCorrenteDiaria, somarDias, hojeBR } from '../src/regras.js';
import * as Cil from '../src/cilindros.js';
import * as Ops from '../src/operacoes.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import * as Intel from '../src/inteligencia.js';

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
    _raw: raw,
  };
}

async function setupBase() {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  // Estas contas foram escritas com a diária de R$ 30; desde 28/12/2026 o padrão é R$ 100.
  await env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('diaria', '30')`).run();
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 150 WHERE codigo = 'K50'`).run();
  const criarU = async (nome, email, perfil, funcao) => {
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (?,?,'x','y',?,?,1)`)
      .bind(nome, email, perfil, funcao).run();
    return {
      id: r.meta.last_row_id, nome, email, perfil, funcao,
      gestao: perfil === 'gestao',
      permissoes_efetivas: permissoesEfetivas(funcao, perfil, null),
    };
  };
  const jow = await criarU('Jow', 'jow@play.test', 'gestao', 'gestao');
  const alvaro = await criarU('Álvaro', 'alvaro@play.test', 'operacao', 'estoque');
  const wagner = await criarU('Wagner', 'wagner@play.test', 'operacao', 'motorista');
  const alzira = await criarU('Alzira', 'alzira@play.test', 'operacao', 'coordenacao');
  const karen = await criarU('Karen', 'karen@play.test', 'operacao', 'vendas');
  const fin = await criarU('Financeiro', 'fin@play.test', 'operacao', 'financeiro');
  const cli = await Cli.salvarClienteCustodia(env, jow, null, {
    nome: 'Cliente Exemplo', documento: '52998224725', whatsapp: '41999990001',
    rua: 'Rua Exemplo', numero: '100', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil',
  });
  const ctr = await Ctr.criar(env, jow, {
    tipo: 'cilindro', contrato_mae: 1, cliente_id: cli.id,
    data_retirada: somarDias(hojeBR(), -30), data_devolucao: somarDias(hojeBR(), 335),
  });
  await Ctr.aceitarPublico(env, ctr.contrato.token, {
    nome: 'Cliente Exemplo', documento: '52998224725', aceito: true, aceite_entrega_tecnica: true,
  }, '127.0.0.1');
  return { env, jow, alvaro, wagner, alzira, karen, fin, cli, ctr: ctr.contrato };
}

test('escolherAmbiente: preview usa DB_DEMO ou responde 503 e nunca produção; produção/localhost usam DB', () => {
  const dbProd = { nome: 'prod' };
  const dbDemo = { nome: 'demo' };

  const prevComDemo = escolherAmbiente(new Request('https://abc123-play-os.jdsbatista0.workers.dev/api/eu'), { DB: dbProd, DB_DEMO: dbDemo });
  assert.equal(prevComDemo.DB, dbDemo);

  assert.throws(
    () => escolherAmbiente(new Request('https://feat-x-play-os.jdsbatista0.workers.dev/api/eu'), { DB: dbProd }),
    (err) => err.status === 503,
  );

  const prod = escolherAmbiente(new Request('https://play-os.jdsbatista0.workers.dev/api/eu'), { DB: dbProd, DB_DEMO: dbDemo });
  assert.equal(prod.DB, dbProd);

  const local = escolherAmbiente(new Request('http://127.0.0.1:8787/api/eu'), { DB: dbProd, DB_DEMO: dbDemo });
  assert.equal(local.DB, dbProd);

  const proprio = escolherAmbiente(new Request('https://os.playbalao.com.br/api/eu'), { DB: dbProd, DB_DEMO: dbDemo });
  assert.equal(proprio.DB, dbProd);
});

test('Caches por banco (WeakSet/WeakMap): dois bancos no mesmo processo não vazam esquema, params nem admin', async () => {
  const envA = criarEnvMemoria();
  const envB = criarEnvMemoria();
  await garantirEsquema(envA);
  await garantirEsquema(envB);
  await envA.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('diaria', '30')`).run();
  await envB.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('diaria', '100')`).run();
  limparCacheParams(envA);
  limparCacheParams(envB);

  const pA = await params(envA);
  const pB = await params(envB);
  assert.equal(pA.diaria, '30');
  assert.equal(pB.diaria, '100');

  envA.ADMIN_EMAIL = 'a@play.test'; envA.ADMIN_SENHA = 'segredo123';
  envB.ADMIN_EMAIL = 'b@play.test'; envB.ADMIN_SENHA = 'segredo123';
  await garantirAdmin(envA);
  await garantirAdmin(envB);
  const uA = await envA.DB.prepare(`SELECT email FROM usuarios`).first('email');
  const uB = await envB.DB.prepare(`SELECT email FROM usuarios`).first('email');
  assert.equal(uA, 'a@play.test');
  assert.equal(uB, 'b@play.test');
});

test('Triggers imutáveis em movimentos: impede UPDATE e DELETE no histórico', async () => {
  const { env, jow } = await setupBase();
  await Cil.criar(env, jow, { codigo: 'PB-9001', tipo: 'G', condicao_op: 'vazio' });
  const m = await env.DB.prepare(`SELECT id FROM movimentos LIMIT 1`).first();
  assert.ok(m?.id);
  await assert.rejects(() => env.DB.prepare(`UPDATE movimentos SET obs = 'adulterado' WHERE id = ?`).bind(m.id).run());
  await assert.rejects(() => env.DB.prepare(`DELETE FROM movimentos WHERE id = ?`).bind(m.id).run());
});

test('Horas úteis (Curitiba UTC-3): sexta 11h00 → segunda 10h10 = 23,17 h (sábado e domingo não contam)', () => {
  // 2026-12-04 é sexta-feira; 2026-12-07 é segunda-feira. UTC-3 -> +3h em UTC.
  const h = horasUteisEntre('2026-12-04 14:00:00', '2026-12-07 13:10:00');
  assert.equal(h, 23.17);
  // Mesmo dia útil: 09:00 às 11:30 = 2.50h
  assert.equal(horasUteisEntre('2026-12-07 12:00:00', '2026-12-07 14:30:00'), 2.5);
  // Sábado inteiro até domingo = 0h
  assert.equal(horasUteisEntre('2026-12-05 15:00:00', '2026-12-06 18:00:00'), 0);
});

test('Diária em conta corrente + extrato diarias_lancamentos + abono só perdoa saldo do dia + recolhido_em encerra prazo', async () => {
  const { env, jow, alzira, wagner, alvaro, cli, fin } = await setupBase();
  const c1 = (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Carga inicial' })).criados[0];
  const hoje = hojeBR();
  const entregue = somarDias(hoje, -12); // 5 dias livres -> ~6-7 dias de atraso

  const ent = await Ops.registrarOperacao(env, jow, {
    idempotency_key: 'cc-ent-1', tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c1,
    data: entregue, pedido_gestor: 'PED-1001',
  });
  const kId = ent.comodato_id;

  // 1) Pagamento parcial soma ao já pago e grava em diarias_lancamentos
  // 29/12/2026: coordenação cobra, mas só financeiro/gestão confirma pagamento (senão vira abono disfarçado).
  await assert.rejects(() => Cil.atualizarDiaria(env, alzira, kId, { acao: 'pago', valor: 30 }), /financeiro ou a gestão/);
  await Cil.atualizarDiaria(env, fin, kId, { acao: 'pago', valor: 30, obs: 'PIX parcial', pedido_gestor: 'PED-1001' });
  await Cil.atualizarDiaria(env, fin, kId, { acao: 'pago', valor: 30, obs: 'PIX parte 2' });
  const k1 = await env.DB.prepare(`SELECT * FROM comodatos WHERE id = ?`).bind(kId).first();
  assert.equal(Number(k1.diaria_valor_pago), 60, 'Pagar deve somar ao já pago');

  // 2) Abonar perdoa só o saldo atual do dia; se dias passam com cilindro ainda no cliente, novos dias voltam a contar
  const sitHoje = contaCorrenteDiaria(k1, hoje);
  assert.ok(sitHoje.saldo > 0);
  await Cil.atualizarDiaria(env, jow, kId, { acao: 'abonar', motivo: 'Cortesia até hoje' });
  const k2 = await env.DB.prepare(`SELECT * FROM comodatos WHERE id = ?`).bind(kId).first();
  const ccHoje = contaCorrenteDiaria(k2, hoje);
  assert.equal(ccHoje.saldo, 0);
  assert.equal(ccHoje.status, 'abonado');

  // 2 dias depois, ainda sem devolver -> volta a ter saldo > 0 e status 'aberta'
  const ccFuturo = contaCorrenteDiaria(k2, somarDias(hoje, 2));
  assert.equal(ccFuturo.saldo, 60, 'Dias seguintes após abono voltam a contar se o cilindro segue no cliente');
  assert.equal(ccFuturo.status, 'aberta');

  const extr = (await env.DB.prepare(`SELECT * FROM diarias_lancamentos WHERE comodato_id = ? ORDER BY id`).bind(kId).all()).results;
  assert.equal(extr.length, 3);
  assert.deepEqual(extr.map((x) => x.tipo), ['pagamento', 'pagamento', 'abono']);
  assert.equal(extr[0].pedido_gestor, 'PED-1001');

  // 3) Recolhimento pelo motorista grava recolhido_em e para o prazo naquele dia, mesmo medindo depois
  const dataRecolha = somarDias(hoje, -2);
  await Ops.registrarOperacao(env, wagner, {
    idempotency_key: 'cc-ret-mot', tipo: 'retirada', cilindro_retorno: c1,
    concluir_recebimento: false,
  });
  const kRec = await env.DB.prepare(`SELECT * FROM comodatos WHERE id = ?`).bind(kId).first();
  assert.ok(kRec.recolhido_em, 'Motorista ao recolher deve gravar recolhido_em no comodato');

  // Simula recolha há 2 dias e medição hoje -> prazo para em recolhido_em (2 dias atrás)
  await env.DB.prepare(`UPDATE comodatos SET recolhido_em = ? WHERE id = ?`).bind(dataRecolha, kId).run();
  const kAntesMed = await env.DB.prepare(`SELECT * FROM comodatos WHERE id = ?`).bind(kId).first();
  const ccNaRecolha = contaCorrenteDiaria(kAntesMed, hoje);
  const ccNoFuturo = contaCorrenteDiaria(kAntesMed, somarDias(hoje, 10));
  assert.equal(ccNaRecolha.diasAtraso, ccNoFuturo.diasAtraso, 'Prazo deve parar em recolhido_em mesmo com dias passando até medir');

  // Estoque mede hoje -> devolvido_em = hoje, mas recolhido_em permanece dataRecolha
  const rMed = await Ops.registrarOperacao(env, alvaro, {
    idempotency_key: 'cc-ret-est', tipo: 'retirada', cilindro_retorno: c1, bar: 0,
  });
  const kFim = await env.DB.prepare(`SELECT * FROM comodatos WHERE id = ?`).bind(kId).first();
  assert.equal(kFim.recolhido_em, dataRecolha, 'Medição posterior preserva recolhido_em original');

  // Estorno de retirada limpa recolhido_em
  await Ops.estornarOperacao(env, jow, rMed.operacao.id, { motivo: 'Lançado no cilindro errado' });
  const kEst = await env.DB.prepare(`SELECT * FROM comodatos WHERE id = ?`).bind(kId).first();
  assert.equal(kEst.recolhido_em, null, 'Estorno de retirada deve limpar recolhido_em');
});

test('Extravio encerra comodato (diária para) sem marcar recolhido_em; contrato-mãe 365d não esconde atraso', async () => {
  const { env, jow, cli } = await setupBase();
  const c1 = (await Cil.criar(env, jow, { tipo: 'T', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  const hoje = hojeBR();
  const entregue = somarDias(hoje, -15);
  const ent = await Ops.registrarOperacao(env, jow, {
    idempotency_key: 'ext-ent-1', tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c1,
    data: entregue, pedido_gestor: 'PED-1002',
  });

  // Mesmo com contrato-mãe de 365 dias, matrizCilindros e calcularAvisosRecolhimento enxergam o atraso do comodato!
  const mat = await Intel.matrizCilindros(env, jow, new URLSearchParams());
  const cMat = mat.cilindros.find((x) => x.codigo === c1);
  assert.ok(cMat.diasAtraso > 0, 'Contrato-mãe de 365d não pode esconder o atraso individual do cilindro');

  const avisos = await Intel.calcularAvisosRecolhimento(env, mat.cilindros, hoje);
  const av = avisos.find((x) => x.codigo === c1);
  assert.ok(av && av.urgencia === 'atrasado', 'calcularAvisosRecolhimento deve acusar atraso mesmo sob contrato-mãe');

  // Extravio encerra comodato mas não marca recolhido_em
  await Ops.registrarOperacao(env, jow, { idempotency_key: 'ext-1', tipo: 'extravio', cilindro_id: c1, obs: 'Cliente sumiu com casco' });
  const kExt = await env.DB.prepare(`SELECT * FROM comodatos WHERE id = ?`).bind(ent.comodato_id).first();
  assert.equal(kExt.status, 'encerrado');
  assert.ok(kExt.devolvido_em);
  assert.equal(kExt.recolhido_em, null, 'Extravio não deve marcar recolhido_em');
});

test('Sem LIMIT cego: com 220 comodatos encerrados pagos, vencido antigo continua aparecendo em Diárias, Fila e Visão Geral', async () => {
  const { env, jow, alzira, cli } = await setupBase();
  const c1 = (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  const hoje = hojeBR();
  // Cria 1 comodato vencido antigo (id baixo)
  await Ops.registrarOperacao(env, jow, {
    idempotency_key: 'lim-ent-antigo', tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c1,
    data: somarDias(hoje, -20), pedido_gestor: 'PED-ANTIGO',
  });
  // Insere 220 comodatos encerrados sem atraso (IDs altos) para testar ausência de LIMIT 200 cego
  const cil2Cod = (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'vazio' })).criados[0];
  const cilId2 = (await env.DB.prepare(`SELECT id FROM cilindros WHERE codigo = ?`).bind(cil2Cod).first('id'));
  const stmts = [];
  for (let i = 0; i < 220; i++) {
    stmts.push(env.DB.prepare(`INSERT INTO comodatos (cilindro_id, cliente_id, entregue_em, dias_livres, diaria, devolvido_em, recolhido_em, status, termo_token) VALUES (?,?,?,5,30,?,?,'encerrado',lower(hex(randomblob(8))))`)
      .bind(cilId2, cli.id, somarDias(hoje, -3), somarDias(hoje, -1), somarDias(hoje, -1)));
  }
  await env.DB.batch(stmts);

  const di = await Cil.listarDiariasCobrar(env, alzira, new URLSearchParams('status=pendentes'));
  assert.ok(di.itens.some((x) => x.cilindro_codigo === c1), 'listarDiariasCobrar deve encontrar vencido antigo');

  const fl = await Intel.filaDoDia(env, alzira, new URLSearchParams('pessoa=alzira'));
  assert.ok(fl.fila.diarias_a_cobrar.some((x) => x.cilindro_codigo === c1), 'filaDoDia deve encontrar vencido antigo mesmo após 220 encerrados');

  const vg = await Intel.visaoGeral(env, jow);
  assert.ok(vg.operacional.diarias_a_cobrar_qtd >= 1, 'visaoGeral deve contar o vencido antigo');
});

test('Permissões de auditoria: rotas, parada concluída, baixa manual em contrato, provisório e acesso_negado', async () => {
  const { env, jow, alvaro, wagner, alzira, karen, cli, ctr } = await setupBase();
  const c1 = (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  const c2 = (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];

  // Vendas pode pedir rota e ajustar obs/data/prioridade
  const par = await Ops.criarParada(env, karen, {
    tipo: 'entrega', cliente_id: cli.id, cilindro_entrega: c1, pedido_gestor: 'PED-3001', obs: 'Manhã',
  });
  await Ops.atualizarParada(env, karen, par.id, { prioridade: 'alta', obs: 'Urgente antes das 12h' });

  // Vendas e coordenação NÃO podem pôr em_rota nem trocar cilindro ou motorista
  await assert.rejects(() => Ops.atualizarParada(env, karen, par.id, { status: 'em_rota' }), /403|permissão|Somente|acesso/i);
  await assert.rejects(() => Ops.atualizarParada(env, alzira, par.id, { cilindro_entrega: c2 }), /403|permissão|Somente|acesso/i);
  await assert.rejects(() => Ops.atualizarParada(env, alzira, par.id, { motorista_id: wagner.id }), /403|permissão|Somente|acesso/i);

  // Motorista pode pôr em_rota e concluir; depois de concluída, não-gestão não muda mais
  await Ops.atualizarParada(env, wagner, par.id, { status: 'em_rota' });
  await Ops.concluirParada(env, wagner, par.id, { evidencia: 'Assinado' });
  await assert.rejects(() => Ops.atualizarParada(env, alvaro, par.id, { obs: 'Tentativa alterar concluída' }), /concluíd|gestão|Somente/i);

  // Baixa manual de cilindro em contrato: só estoque ou gestão, e nunca com cilindro ainda no cliente
  const cRow = await env.DB.prepare(`SELECT id FROM cilindros WHERE codigo = ?`).bind(c1).first();
  await assert.rejects(() => Ctr.devolucaoParcialCilindro(env, alzira, ctr.id, { cilindro_id: cRow.id }), /permissão|estoque|gestão/i);
  await assert.rejects(() => Ctr.devolucaoParcialCilindro(env, alvaro, ctr.id, { cilindro_id: cRow.id }), /ainda está com o cliente|no cliente/i);

  // Provisório como terceiro ou divergência: só gestão
  const pr = await Ops.criarProvisorio(env, alvaro, { tipo_estimado: 'G', gas_situacao: 'vazio', obs: 'Sem QR' });
  await assert.rejects(() => Ops.regularizarProvisorio(env, alvaro, pr.id, { acao: 'terceiro' }), /gestão|Gestor/i);
  await assert.rejects(() => Ops.regularizarProvisorio(env, alvaro, pr.id, { acao: 'divergencia' }), /gestão|Gestor/i);

  // Toda recusa gravou acesso_negado na auditoria
  const neg = await env.DB.prepare(`SELECT count(*) n FROM auditoria WHERE acao = 'acesso_negado'`).first('n');
  assert.ok(neg >= 6, `Esperava >= 6 registros de acesso_negado, obteve ${neg}`);
});

test('Gás não nasce do nada na Play (+0,2 m³), retorno fornecedor bloqueia cliente, inventário usa bar_cheio real', async () => {
  const { env, jow, alvaro, cli } = await setupBase();
  const c1 = (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'vazio' })).criados[0];
  const c2 = (await Cil.criar(env, jow, { tipo: 'K50', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0]; // K50 tem bar_cheio = 150

  // Cilindro já na Play com 0 m³: recebimento com 200 bar (1.0 m³ > 0 + 0.2) sem origem é recusado para estoque
  await assert.rejects(
    () => Ops.registrarOperacao(env, alvaro, { idempotency_key: 'gas-nada-1', tipo: 'recebimento', cilindro_id: c1, bar: 200 }),
    /origem|gestão|gás/i,
  );
  // Tolerância até +0,2 m³ funciona (30 bar em G de 1 m³ / 200 bar = 0,15 m³)
  await Ops.registrarOperacao(env, alvaro, { idempotency_key: 'gas-tol-1', tipo: 'recebimento', cilindro_id: c1, bar: 30 });

  // Entrega c2 para cliente -> retorno do fornecedor deve recusar cilindro que está com cliente
  await Ops.registrarOperacao(env, jow, {
    idempotency_key: 'forn-cli-ent', tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c2, pedido_gestor: 'PED-4001',
  });
  await assert.rejects(
    () => Ops.registrarOperacao(env, alvaro, { idempotency_key: 'forn-cli-ret', tipo: 'retorno_fornecedor', cilindro_id: c2, bar: 150, nota: 'NF-99', fornecedor: 'White Martins' }),
    /cliente/i,
  );

  // Inventário usa bar_cheio real do tamanho (K50 = 150 bar -> 75 bar = 0.25 m³, não 0.19 m³ de 200 fixo!)
  const c3 = (await Cil.criar(env, jow, { tipo: 'K50', condicao_op: 'vazio' })).criados[0];
  const inv = await Ops.iniciarInventario(env, alvaro, { localizacao: 'na_play' });
  const det = await Ops.escanearInventario(env, alvaro, inv.sessao.id, { codigo: c3, bar: 75 });
  const item = det.itens.find((i) => i.codigo === c3);
  assert.equal(Number(item.gas_m3_medido), 0.25, 'Inventário deve usar bar_cheio real do tamanho (150 bar para K50), não 200 fixo');
});
