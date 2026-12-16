// Testes TDD do Ciclo 1 de Melhoria Contínua (P0 e P1 auditados em 07/12/2026)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cil from '../src/cilindros.js';
import * as Ops from '../src/operacoes.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import * as Intel from '../src/inteligencia.js';
import * as OS from '../src/os.js';
import { descreverEstadoCilindro, calcularMatrizCapacidades } from '../src/regras_cilindros.js';
import { permissoesEfetivas } from '../src/acesso.js';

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

const END = {
  rua: 'Av. Sete de Setembro', numero: '1000', cep: '80230-010',
  bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil',
};

async function setup() {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();

  const mk = async (nome, email, perfil, funcao) => {
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (?,?,'h','s',?,?,1)`)
      .bind(nome, email, perfil, funcao).run();
    return { id: r.meta.last_row_id, nome, email, perfil, funcao, gestao: perfil === 'gestao', permissoes_efetivas: permissoesEfetivas(funcao, perfil, null) };
  };
  const jow = await mk('Jow', 'jow@play.test', 'gestao', 'gestao');
  const alvaro = await mk('Álvaro', 'alvaro@play.test', 'operacao', 'estoque');
  const wagner = await mk('Wagner', 'wagner@play.test', 'operacao', 'motorista');
  const alzira = await mk('Alzira', 'alzira@play.test', 'operacao', 'coordenacao');
  const karen = await mk('Karen', 'karen@play.test', 'operacao', 'vendas');

  const cliA = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente Alpha', documento: '52998224725', whatsapp: '41999990001', ...END });
  const cliB = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente Beta', documento: '11144477735', whatsapp: '41999990002', ...END });
  const ctrA = await Ctr.criar(env, jow, { tipo: 'contrato_mae', contrato_mae: 1, cliente_id: cliA.id, cliente_nome: 'Cliente Alpha' });
  await Ctr.aceitarPublico(env, ctrA.contrato.token, { nome: 'Cliente Alpha', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1');

  return { env, jow, alvaro, wagner, alzira, karen, cliA, cliB, ctrA: ctrA.contrato };
}

test('P0-1: preparacao bloqueia perda negativa (gas do nada), origem de cliente e cilindro baixado/inapto', async () => {
  const { env, jow, alvaro, cliA } = await setup();
  const orig = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'base' })).criados[0];
  const dst = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, condicao_op: 'vazio', validade_teste: '2030-01-01' })).criados[0];
  const origCli = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, propriedade: 'cliente', dono_cliente_id: cliA.id, condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'casco cliente' })).criados[0];
  const baixado = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, condicao_op: 'vazio', validade_teste: '2030-01-01' })).criados[0];
  await Ops.registrarOperacao(env, jow, { tipo: 'baixa', cilindro_id: baixado, obs: 'Condenado no teste' });

  // 1) Perda negativa: origem não baixou nada (200 -> 200) mas destino ganhou 1 m³ -> BLOQUEAR!
  await assert.rejects(
    () => Ops.registrarOperacao(env, alvaro, { tipo: 'preparacao', cilindro_id: dst, cilindro_origem: orig, bar_origem_antes: 200, bar_origem_depois: 200, bar: 200 }),
    /maior que|negativa|saiu da origem/i,
  );

  // 2) Origem pertencente a cliente não pode ser usada para encher outro cilindro
  await assert.rejects(
    () => Ops.registrarOperacao(env, alvaro, { tipo: 'preparacao', cilindro_id: dst, cilindro_origem: origCli, bar_origem_antes: 200, bar_origem_depois: 170, bar: 200 }),
    /cliente|terceiro|próprio/i,
  );

  // 3) Destino baixado nunca pode ser enchido e ressuscitado
  await assert.rejects(
    () => Ops.registrarOperacao(env, alvaro, { tipo: 'preparacao', cilindro_id: baixado, cilindro_origem: orig, bar_origem_antes: 200, bar_origem_depois: 170, bar: 200 }),
    /baixado|inapto|manutenção|bloqueado/i,
  );
});

test('P0-2 e P0-3: contrato de Cliente A não libera Cliente B; troca exige contrato e não cria comodato em casco de cliente; entrega bloqueia cilindro em retorno', async () => {
  const { env, jow, alvaro, wagner, cliA, cliB, ctrA } = await setup();

  // 1) Contrato assinado do Cliente A NÃO pode ser aceito para Cliente B
  const ctrParaB = await Ctr.buscarContratoAssinadoCliente(env, cliB.id, ctrA.id);
  assert.equal(ctrParaB, null, 'buscarContratoAssinadoCliente não pode devolver contrato de outro cliente');

  const c1 = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'base' })).criados[0];
  await assert.rejects(
    () => Ops.registrarOperacao(env, alvaro, { tipo: 'entrega', cliente_id: cliB.id, cilindro_saida: c1, contrato_id: ctrA.id, pedido_gestor: 'PED-X1' }),
    /contrato assinado/i,
  );

  // 2) Cilindro recolhido pelo motorista (em_transporte + aguardando_retirada) NÃO pode ser entregue antes de conferir no estoque
  await Ops.registrarOperacao(env, alvaro, { tipo: 'entrega', cliente_id: cliA.id, cilindro_saida: c1, pedido_gestor: 'PED-X2' });
  await Ops.registrarOperacao(env, wagner, { tipo: 'retirada', cilindro_retorno: c1, bar: 0 });
  await assert.rejects(
    () => Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cliA.id, cilindro_saida: c1, pedido_gestor: 'PED-X3' }),
    /retorno|conferência|recebimento|pronto/i,
  );
  // Estoque recebe e mede; agora cilindro volta limpo para a Play
  await Ops.registrarOperacao(env, alvaro, { tipo: 'recebimento', cilindro_id: c1, bar: 0 });

  // 3) Casco de cliente entregue/devolvido ao próprio dono NÃO cria comodato nem pendência falsa de contrato
  const cCli = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, propriedade: 'cliente', dono_cliente_id: cliB.id, condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'casco cliente' })).criados[0];
  const entCli = await Ops.registrarOperacao(env, alvaro, { tipo: 'entrega', cliente_id: cliB.id, cilindro_saida: cCli, pedido_gestor: 'PED-CLI-1' });
  assert.equal(entCli.comodato_id, null, 'Casco do próprio cliente não deve abrir comodato com diária');
  const rowCli = await env.DB.prepare(`SELECT * FROM cilindros WHERE codigo = ?`).bind(cCli).first();
  const desc = descreverEstadoCilindro(rowCli);
  assert.ok(!desc.pendencias.some((p) => p.codigo === 'sem_contrato'), 'Casco do cliente não deve acusar pendência de contrato');

  // 4) Uso interno bloqueia casco de cliente e bloqueia aumento de gás ao encerrar
  const cCliNaPlay = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, propriedade: 'cliente', dono_cliente_id: cliB.id, condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'casco cliente 2' })).criados[0];
  await assert.rejects(
    () => Ops.registrarOperacao(env, alvaro, { tipo: 'uso_interno', cilindro_id: cCliNaPlay, finalidade: 'Festa loja' }),
    /cliente|próprio|Play/i,
  );
  const cPlay = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'parcial', gas_m3: 2.0, validade_teste: '2030-01-01', motivo: 'parcial' })).criados[0];
  await Ops.registrarOperacao(env, alvaro, { tipo: 'uso_interno', cilindro_id: cPlay, finalidade: 'Vitrine loja', gas_antes: 2.0 });
  await assert.rejects(
    () => Ops.registrarOperacao(env, alvaro, { tipo: 'encerrar_uso_interno', cilindro_id: cPlay, condicao_op: 'cheio', gas_depois: 7.8 }),
    /maior|origem|nascer|antes/i,
  );
  await Ops.registrarOperacao(env, alvaro, { tipo: 'encerrar_uso_interno', cilindro_id: cPlay, condicao_op: 'parcial', gas_depois: 1.5 });
  const uiAberta = await env.DB.prepare(`SELECT count(*) n FROM cilindro_operacoes WHERE tipo = 'uso_interno' AND status = 'em_andamento' AND cilindro_destino_id = (SELECT id FROM cilindros WHERE codigo = ?)`).bind(cPlay).first('n');
  assert.equal(uiAberta, 0, 'encerrar_uso_interno deve marcar a operação uso_interno anterior como concluída');
});

test('P0-4: estorno real para preparacao, troca, retorno_fornecedor e uso_interno', async () => {
  const { env, jow, alvaro, cliA } = await setup();

  // 1) Estorno de preparacao devolve gás à origem e limpa destino
  const orig = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'base' })).criados[0];
  const dst = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, condicao_op: 'vazio', validade_teste: '2030-01-01' })).criados[0];
  const prep = await Ops.registrarOperacao(env, alvaro, { tipo: 'preparacao', cilindro_id: dst, cilindro_origem: orig, bar_origem_antes: 200, bar_origem_depois: 170, bar: 200 });
  await Ops.estornarOperacao(env, jow, prep.operacao.id, { motivo: 'Lançado no cilindro errado' });
  const origPos = await env.DB.prepare(`SELECT gas_m3, condicao_op FROM cilindros WHERE codigo = ?`).bind(orig).first();
  const dstPos = await env.DB.prepare(`SELECT gas_m3, condicao_op FROM cilindros WHERE codigo = ?`).bind(dst).first();
  assert.equal(Number(origPos.gas_m3), 7.8, 'estorno de preparação deve restaurar o gás da origem');
  assert.equal(Number(dstPos.gas_m3), 0, 'estorno de preparação deve restaurar o gás do destino');
  assert.equal(dstPos.condicao_op, 'vazio');

  // 2) Estorno de troca devolve cilindro de saída para a Play e recoloca cilindro de retorno no cliente
  const cSai1 = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'base' })).criados[0];
  const cSai2 = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'base' })).criados[0];
  await Ops.registrarOperacao(env, alvaro, { tipo: 'entrega', cliente_id: cliA.id, cilindro_saida: cSai1, pedido_gestor: 'PED-EST-1' });
  const tr = await Ops.registrarOperacao(env, alvaro, { tipo: 'troca', cliente_id: cliA.id, cilindro_retorno: cSai1, cilindro_saida: cSai2, bar: 0, pedido_gestor: 'PED-EST-2' });
  await Ops.estornarOperacao(env, jow, tr.operacao.id, { motivo: 'Troca lançada duplicada' });
  const r1 = await env.DB.prepare(`SELECT localizacao, cliente_id FROM cilindros WHERE codigo = ?`).bind(cSai1).first();
  const r2 = await env.DB.prepare(`SELECT localizacao, cliente_id FROM cilindros WHERE codigo = ?`).bind(cSai2).first();
  assert.equal(r1.localizacao, 'no_cliente', 'estorno de troca deve devolver cilindro retornado ao cliente');
  assert.equal(r1.cliente_id, cliA.id);
  assert.equal(r2.localizacao, 'na_play', 'estorno de troca deve retornar cilindro entregue para a Play');
  assert.equal(r2.cliente_id, null);

  // 3) Estorno de retorno_fornecedor zera gás e retorna cilindro para no_fornecedor
  const cForn = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'vazio', validade_teste: '2030-01-01' })).criados[0];
  await Ops.registrarOperacao(env, alvaro, { tipo: 'envio_fornecedor', cilindro_id: cForn });
  const rf = await Ops.registrarOperacao(env, alvaro, { tipo: 'retorno_fornecedor', cilindro_id: cForn, nota: 'NF-55', bar: 200 });
  await Ops.estornarOperacao(env, jow, rf.operacao.id, { motivo: 'Nota lançada no código errado' });
  const rfPos = await env.DB.prepare(`SELECT localizacao, condicao_op, gas_m3 FROM cilindros WHERE codigo = ?`).bind(cForn).first();
  assert.equal(rfPos.localizacao, 'no_fornecedor');
  assert.equal(rfPos.condicao_op, 'vazio');
  assert.equal(Number(rfPos.gas_m3), 0);
});

test('P1: listarOS traz contadores reais de todos os status; registrarOperacaoLote bloqueia sem permissão antes de criar OS; buscarCilindro vazio dá 400; matriz não infla parcial', async () => {
  const { env, jow, alvaro, wagner, alzira, cliA } = await setup();

  // 1) Usuário sem permissão de movimentar cilindro NÃO pode criar OS fantasma no lote.
  // Desde 16/12/2026 a vendedora atende no balcão (decisão do Jow: "os dois"); quem não movimenta é a coordenação.
  const c1 = (await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'base' })).criados[0];
  const osAntes = await env.DB.prepare(`SELECT count(*) n FROM ordens_servico`).first('n');
  await assert.rejects(
    () => Ops.registrarOperacaoLote(env, alzira, { modo: 'entrega', cliente_id: cliA.id, pedido_gestor: 'PED-NO-PERM', saidas: [{ codigo: c1 }] }),
    (err) => err.status === 403,
  );
  const osDepois = await env.DB.prepare(`SELECT count(*) n FROM ordens_servico`).first('n');
  assert.equal(osDepois, osAntes, 'lote recusado por permissão não pode criar OS fantasma');

  // 2) Motorista NÃO pode criar pedido de prorrogação (403 + acesso_negado)
  const ent = await Ops.registrarOperacao(env, alvaro, { tipo: 'entrega', cliente_id: cliA.id, cilindro_saida: c1, pedido_gestor: 'PED-PR-1' });
  await assert.rejects(
    () => Ctr.pedirProrrogacao(env, wagner, { contrato_id: ent.contrato_id, dias: 5, motivo: 'teste indevido' }),
    (err) => err.status === 403,
  );

  // 3) buscarCilindro sem código lança 400 (nunca 500 TypeError)
  await assert.rejects(
    () => Ops.registrarOperacao(env, alvaro, { tipo: 'recebimento', bar: 0 }),
    (err) => err.status === 400,
  );

  // 4) listarOS filtrado em "abertas" ainda retorna contagem real de "concluidas"
  const osAb = await OS.listarOS(env, jow, new URLSearchParams('status=abertas'));
  assert.ok(osAb.contadores.concluidas >= 1, 'contadores.concluidas deve refletir o banco todo mesmo com filtro status=abertas');

  // 5) calcularMatrizCapacidades usa gas_m3 real para parcial e não conta casco de cliente cheio como vazio
  const tipos = [{ codigo: 'T', nome: 'T', m3: 7.8, ordem: 7 }];
  const m = calcularMatrizCapacidades(tipos, [
    { tipo: 'T', m3: 7.8, propriedade: 'play', localizacao: 'na_play', condicao_op: 'parcial', situacao_com: 'disponivel', gas_m3: 2.0 },
    { tipo: 'T', m3: 7.8, propriedade: 'cliente', localizacao: 'na_play', condicao_op: 'cheio', situacao_com: 'sem_vinculo', gas_m3: 7.8 },
  ]);
  assert.equal(m.totais.m3_disponivel, 2.0, 'parcial deve somar gas_m3 aferido (2,0 m³), não capacidade nominal cheia (7,8 m³)');
  assert.equal(m.totais.vazios_na_play, 0, 'casco de cliente cheio na Play não pode ser contado como vazio');

  // 6) Frontend: sem quebra de linha literal dentro de onclick no botão Enviar no WhatsApp do convite
  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  assert.ok(!html.includes("abrirWhatsApp('','${esc(msg).replace(/'/g, '')}'"), 'onclick do convite não pode interpolar string com quebra de linha literal');
  assert.ok(html.includes("S.gvModo='kanban'") && html.includes('gv-board'), 'Gestão à vista deve possuir modo Kanban real com colunas');
});
