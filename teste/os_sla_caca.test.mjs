// Testes TDD — Seções 5.1 (OS + Pedido Gestor), 5.2 (TMA/SLA), 5.3 (Caça-cilindros) e 5.4 (Central Hoje).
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
import * as OS from '../src/os.js';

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

async function setup() {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  const mk = async (nome, email, perfil, funcao) => {
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (?,?,'x','y',?,?,1)`)
      .bind(nome, email, perfil, funcao).run();
    return {
      id: r.meta.last_row_id, nome, email, perfil, funcao,
      gestao: perfil === 'gestao',
      permissoes_efetivas: permissoesEfetivas(funcao, perfil, null),
    };
  };
  const jow = await mk('Jow', 'jow@play.test', 'gestao', 'gestao');
  const alvaro = await mk('Álvaro', 'alvaro@play.test', 'operacao', 'estoque');
  const wagner = await mk('Wagner', 'wagner@play.test', 'operacao', 'motorista');
  const alzira = await mk('Alzira', 'alzira@play.test', 'operacao', 'coordenacao');
  const karen = await mk('Karen', 'karen@play.test', 'operacao', 'vendas');
  const dani = await mk('Dani', 'dani@play.test', 'operacao', 'vendas');

  const cli = await Cli.salvarClienteCustodia(env, jow, null, {
    nome: 'Festa Exemplo', documento: '52998224725', whatsapp: '41999990001',
    rua: 'Rua Exemplo', numero: '100', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil',
  });
  const ctr = await Ctr.criar(env, jow, {
    tipo: 'cilindro', contrato_mae: 1, cliente_id: cli.id,
    data_retirada: somarDias(hojeBR(), -30), data_devolucao: somarDias(hojeBR(), 335),
  });
  await Ctr.aceitarPublico(env, ctr.contrato.token, {
    nome: 'Festa Exemplo', documento: '52998224725', aceito: true, aceite_entrega_tecnica: true,
  }, '127.0.0.1');
  return { env, jow, alvaro, wagner, alzira, karen, dani, cli, ctr: ctr.contrato };
}

test('5.1 OS e pedido do Gestor: obrigatório em entrega/troca (máx 40), dispensado em retirada; lote troca = 1 OS; duplo clique não duplica OS', async () => {
  const { env, jow, alvaro, wagner, karen, cli } = await setup();
  const c1 = (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  const c2 = (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  const c3 = (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];

  // Entrega sem pedido_gestor falha; > 40 chars falha
  await assert.rejects(() => Ops.registrarOperacao(env, alvaro, {
    idempotency_key: 'os-sem-ped', tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c1,
  }), /Gestor/i);
  await assert.rejects(() => Ops.registrarOperacao(env, alvaro, {
    idempotency_key: 'os-ped-longo', tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c1,
    pedido_gestor: '12345678901234567890123456789012345678901',
  }), /40/i);

  // Entrega no balcão cria OS-00001 concluída; duplo clique não duplica
  const e1 = await Ops.registrarOperacao(env, alvaro, {
    idempotency_key: 'os-ent-1', tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c1, pedido_gestor: '48001',
  });
  assert.ok(e1.operacao.os_id);
  const os1 = await env.DB.prepare(`SELECT * FROM ordens_servico WHERE id = ?`).bind(e1.operacao.os_id).first();
  assert.equal(os1.numero, 'OS-00001');
  assert.equal(os1.canal, 'balcao');
  assert.equal(os1.status, 'concluida');
  assert.equal(os1.pedido_gestor, '48001');

  const e1Dup = await Ops.registrarOperacao(env, alvaro, {
    idempotency_key: 'os-ent-1', tipo: 'entrega', cliente_id: cli.id, cilindro_saida: c1, pedido_gestor: '48001',
  });
  assert.equal(e1Dup.operacao.os_id, e1.operacao.os_id);
  const qtdOsAposDup = await env.DB.prepare(`SELECT count(*) n FROM ordens_servico`).first('n');
  assert.equal(qtdOsAposDup, 1, 'Duplo clique com mesma idempotency_key não cria outra OS');

  // Lote troca no balcão (volta c1 + sai c2) gera UMA única OS
  const tr = await Ops.registrarOperacaoLote(env, alvaro, {
    idempotency_key: 'os-lote-troca', modo: 'troca', cliente_id: cli.id, pedido_gestor: '48002',
    entradas: [{ codigo: c1, bar: 0 }],
    saidas: [{ codigo: c2 }],
  });
  assert.ok(tr.os_id);
  const osTroca = await env.DB.prepare(`SELECT * FROM ordens_servico WHERE id = ?`).bind(tr.os_id).first();
  assert.equal(osTroca.numero, 'OS-00002');
  assert.equal(osTroca.tipo, 'troca');
  const qtdOsPosTroca = await env.DB.prepare(`SELECT count(*) n FROM ordens_servico`).first('n');
  assert.equal(qtdOsPosTroca, 2, 'Troca em lote deve abrir 1 OS só');

  // Rota: criarParada sem pedido em entrega falha; retirada não exige pedido
  await assert.rejects(() => Ops.criarParada(env, karen, {
    tipo: 'entrega', cliente_id: cli.id, cilindro_entrega: c3,
  }), /Gestor/i);

  const parEnt = await Ops.criarParada(env, karen, {
    tipo: 'entrega', cliente_id: cli.id, cilindro_entrega: c3, pedido_gestor: '48003',
  });
  assert.ok(parEnt.os_id);
  let osRota = await env.DB.prepare(`SELECT * FROM ordens_servico WHERE id = ?`).bind(parEnt.os_id).first();
  assert.equal(osRota.canal, 'rota');
  assert.equal(osRota.status, 'aberta');

  // em_rota grava saiu_em; frustrado volta para aberta; em_rota + concluir fecha OS
  await Ops.atualizarParada(env, wagner, parEnt.id, { status: 'em_rota' });
  osRota = await env.DB.prepare(`SELECT * FROM ordens_servico WHERE id = ?`).bind(parEnt.os_id).first();
  assert.equal(osRota.status, 'em_rota');
  assert.ok(osRota.saiu_em);

  await Ops.atualizarParada(env, wagner, parEnt.id, { status: 'frustrado', ocorrencia: 'Cliente ausente' });
  osRota = await env.DB.prepare(`SELECT * FROM ordens_servico WHERE id = ?`).bind(parEnt.os_id).first();
  assert.equal(osRota.status, 'aberta', 'Frustrado deve voltar OS para aberta');

  await Ops.atualizarParada(env, wagner, parEnt.id, { status: 'em_rota' });
  await Ops.concluirParada(env, wagner, parEnt.id, { evidencia: 'Entregue' });
  osRota = await env.DB.prepare(`SELECT * FROM ordens_servico WHERE id = ?`).bind(parEnt.os_id).first();
  assert.equal(osRota.status, 'concluida');
  assert.ok(osRota.concluida_em);

  // Retirada na rota não exige pedido; medição posterior pelo estoque usa a MESMA OS da recolha!
  const parRet = await Ops.criarParada(env, karen, {
    tipo: 'retirada', cliente_id: cli.id, cilindro_recolha: c2,
  });
  await Ops.atualizarParada(env, wagner, parRet.id, { status: 'em_rota' });
  await Ops.concluirParada(env, wagner, parRet.id, { evidencia: 'Recolhido' });
  const rMed = await Ops.registrarOperacao(env, alvaro, {
    idempotency_key: 'os-med-c2', tipo: 'retirada', cilindro_retorno: c2, bar: 50,
  });
  assert.equal(rMed.operacao.os_id, parRet.os_id, 'Medição pelo estoque pertence à mesma OS da recolha');

  // Busca na lista de OS
  const lista = await OS.listarOS(env, jow, new URLSearchParams('q=48003'));
  assert.equal(lista.itens.length, 1);
  assert.equal(lista.itens[0].pedido_gestor, '48003');
});

test('5.2 TMA e SLA: calcula TMA, SLA entrega/retirada em horas úteis, balcão, devolução no prazo e abertas atrasadas', async () => {
  const { env, jow, cli } = await setup();
  // OS de rota entrega no prazo: segunda 09h aberta -> 10h saiu -> 12h concluída (TMA 2h, SLA 3h <= 24h)
  await env.DB.prepare(`
    INSERT INTO ordens_servico (numero, tipo, canal, status, cliente_id, pedido_gestor, aberta_em, saiu_em, concluida_em)
    VALUES
      ('OS-00001', 'entrega', 'rota', 'concluida', ?, 'P1', '2026-12-07 12:00:00', '2026-12-07 13:00:00', '2026-12-07 15:00:00'),
      ('OS-00002', 'entrega', 'rota', 'concluida', ?, 'P2', '2026-12-07 12:00:00', '2026-12-08 15:00:00', '2026-12-08 17:00:00'),
      ('OS-00003', 'retirada', 'rota', 'concluida', ?, NULL, '2026-12-04 14:00:00', '2026-12-07 12:00:00', '2026-12-07 13:10:00'),
      ('OS-00004', 'entrega', 'balcao', 'concluida', ?, 'P4', '2026-12-07 14:00:00', NULL, '2026-12-07 14:00:00'),
      ('OS-00005', 'entrega', 'rota', 'aberta', ?, 'P5', '2026-12-01 12:00:00', NULL, NULL)
  `).bind(cli.id, cli.id, cli.id, cli.id, cli.id).run();

  const ind = await OS.indicadoresOS(env, jow, new URLSearchParams('de=2026-12-01&ate=2026-12-10'), { agoraIso: '2026-12-09 15:00:00' });
  assert.equal(ind.balcao.quantidade, 1);
  assert.equal(ind.sla_entrega.quantidade, 2);
  assert.equal(ind.sla_entrega.no_prazo, 1); // OS-00001 (3h <= 24h) sim; OS-00002 (29h > 24h) não
  assert.equal(ind.sla_entrega.pct, 50);
  assert.equal(ind.sla_retirada.quantidade, 1);
  assert.equal(ind.sla_retirada.no_prazo, 1); // OS-00003 (23.17h <= 48h)
  assert.equal(ind.sla_retirada.media_horas, 23.17);
  assert.equal(ind.tma.quantidade, 3);
  assert.equal(ind.fora_do_prazo.length, 1);
  assert.equal(ind.fora_do_prazo[0].numero, 'OS-00002');
  assert.equal(ind.abertas_atrasadas.length, 1);
  assert.equal(ind.abertas_atrasadas[0].numero, 'OS-00005');
});

test('5.3 e 5.4 Caça-cilindros + Central Hoje: níveis, donos, validação de tentativa e filtro por pessoa', async () => {
  const { env, jow, alvaro, wagner, alzira, karen, cli } = await setup();
  const cVenc = (await Cil.criar(env, jow, { tipo: 'T', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  const cExt = (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  const cCam = (await Cil.criar(env, jow, { tipo: 'G', condicao_op: 'cheio', motivo: 'Inicial' })).criados[0];
  const hoje = hojeBR();

  // 1) Vencido há > 15 dias sem retirada agendada -> Agora (dono: Alzira)
  const eVenc = await Ops.registrarOperacao(env, jow, {
    idempotency_key: 'cc-venc', tipo: 'entrega', cliente_id: cli.id, cilindro_saida: cVenc,
    data: somarDias(hoje, -25), pedido_gestor: 'P-VENC',
  });

  // 2) Extraviado com último cliente -> Hoje (dono: Jow), NÃO aparece como "devolveu com atraso" para Alzira
  await Ops.registrarOperacao(env, jow, {
    idempotency_key: 'cc-ext-e', tipo: 'entrega', cliente_id: cli.id, cilindro_saida: cExt,
    data: somarDias(hoje, -12), pedido_gestor: 'P-EXT',
  });
  await Ops.registrarOperacao(env, jow, { idempotency_key: 'cc-ext', tipo: 'extravio', cilindro_id: cExt, obs: 'Perdido no evento' });

  // 3) Parado no caminhão há > 24h úteis voltando sem medir -> Agora (dono: Álvaro)
  await Ops.registrarOperacao(env, jow, {
    idempotency_key: 'cc-cam-e', tipo: 'entrega', cliente_id: cli.id, cilindro_saida: cCam,
    data: somarDias(hoje, -6), pedido_gestor: 'P-CAM',
  });
  await Ops.registrarOperacao(env, wagner, { idempotency_key: 'cc-cam-r', tipo: 'retirada', cilindro_retorno: cCam, concluir_recebimento: false });
  await env.DB.prepare(`UPDATE cilindros SET ultima_mov_em = datetime('now', '-5 days') WHERE codigo = ?`).bind(cCam).run();

  // Tentativa no Caça: canal e resultado obrigatórios e validados
  await assert.rejects(() => OS.registrarTentativaCaca(env, alzira, { cliente_id: cli.id, canal: 'pombo', resultado: 'sem_resposta' }), /canal/i);
  await assert.rejects(() => OS.registrarTentativaCaca(env, alzira, { cliente_id: cli.id, canal: 'whatsapp', resultado: 'invalido' }), /resultado/i);
  await OS.registrarTentativaCaca(env, alzira, {
    cliente_id: cli.id, comodato_id: eVenc.comodato_id, canal: 'whatsapp', resultado: 'sem_resposta', obs: 'Mandei msg 10h',
  });

  const caca = await OS.cacaCilindros(env, alzira, new URLSearchParams());
  assert.equal(caca.vencidos.length, 1);
  assert.equal(caca.vencidos[0].codigo, cVenc);
  assert.equal(caca.vencidos[0].tentativas_qtd, 1);
  assert.equal(caca.perdidos.length, 1);
  assert.equal(caca.perdidos[0].codigo, cExt);
  assert.equal(caca.perdidos[0].ultimo_cliente_nome, 'Festa Exemplo');
  assert.equal(caca.parados_caminhao.length, 1);
  assert.equal(caca.parados_caminhao[0].codigo, cCam);
  assert.equal(caca.parados_caminhao[0].direcao, 'voltando_sem_medir');

  // Central Hoje (Jow vê tudo + contagem por dono)
  const centralJow = await OS.centralHoje(env, jow, new URLSearchParams());
  assert.ok(centralJow.frase.length > 10);
  assert.ok(centralJow.sinais.fora_do_controle >= 3);
  assert.ok(centralJow.itens.some((i) => i.nivel === 'agora' && i.dono_papel === 'estoque' && i.tipo === 'parado_caminhao'));
  assert.ok(centralJow.itens.some((i) => i.nivel === 'agora' && i.dono_papel === 'coordenacao' && i.tipo === 'vencido_critico'));
  assert.ok(centralJow.itens.some((i) => i.dono_papel === 'gestao' && i.tipo === 'extraviado_cliente' && i.valor_reais > 0));
  assert.ok(!centralJow.itens.some((i) => i.tipo === 'diaria_devolvido' && i.cilindro_codigo === cExt), 'Extraviado nunca aparece como devolveu com atraso');
  // Exibe sempre a função (Gestão, Estoque, Motorista, Coordenação, Vendas) — nunca nomes de pessoas na fila operacional
  const itemAlvaro = centralJow.itens.find((i) => i.dono_papel === 'estoque');
  assert.equal(itemAlvaro.dono_nome, 'Estoque');

  // Cada pessoa vê só o que é dela
  const centralAlvaro = await OS.centralHoje(env, alvaro, new URLSearchParams());
  assert.ok(centralAlvaro.itens.every((i) => i.dono_papel === 'estoque'));
  const centralAlzira = await OS.centralHoje(env, alzira, new URLSearchParams());
  assert.ok(centralAlzira.itens.every((i) => i.dono_papel === 'coordenacao'));
});

test('6. Demo local de 30 dias fictícios gera todos os cenários operacionais sem erros', async () => {
  const { gerarDemo30Dias } = await import('../scripts/demo_gerar.mjs');
  const res = await gerarDemo30Dias(':memory:');
  assert.ok(res.sinais.clientes_esperando >= 1, 'deve ter clientes esperando (OS atrasada)');
  assert.ok(res.sinais.fora_do_controle >= 5, 'deve ter cilindros fora do controle');
  assert.ok(res.sinais.diarias_a_receber > 0, 'deve ter diárias a receber');
  assert.ok(res.sinais.tamanhos_em_falta.length >= 1, 'deve alertar tamanho em falta');
  assert.ok(res.central_contadores.agora >= 1 && res.central_contadores.hoje >= 1 && res.central_contadores.prevenir >= 1);
  assert.ok(res.caca_resumo.vencidos_qtd >= 1 && res.caca_resumo.perdidos_qtd >= 1 && res.caca_resumo.caminhao_qtd >= 1);
});

test('7. Item da Central com WhatsApp sempre leva o nome do cliente (a mensagem nunca sai "Olá !")', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { gerarDemo30Dias, abrirEnvSqlite } = await import('../scripts/demo_gerar.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'central-wpp-'));
  const dbPath = path.join(dir, 'demo.sqlite');
  await gerarDemo30Dias(dbPath);
  const env = abrirEnvSqlite(dbPath);
  try {
    const jowId = (await env.DB.prepare(`SELECT id FROM usuarios WHERE email = 'jow@demo.local'`).first()).id;
    const jow = { id: jowId, nome: 'Jow (Demo)', perfil: 'gestao', funcao: 'gestao', gestao: true, permissoes_efetivas: permissoesEfetivas('gestao', 'gestao', null) };
    const central = await OS.centralHoje(env, jow);
    const comWpp = central.itens.filter((i) => String(i.ref?.whatsapp || '').trim());
    assert.ok(comWpp.some((i) => i.tipo === 'diaria_devolvido'), 'o cenário precisa ter cobrança de diária de quem já devolveu');
    for (const i of comWpp) {
      assert.ok(String(i.ref?.cliente_nome || '').trim(), `${i.id} (${i.tipo}) vai para o WhatsApp sem o nome do cliente`);
    }
  } finally {
    env.raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
