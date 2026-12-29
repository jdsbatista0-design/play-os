import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cat from '../src/catalogo.js';
import * as Ops from '../src/operacoes.js';
import * as Ctr from '../src/contratos.js';

function criarD1(db) {
  const wrap = (sql, args = []) => ({
    _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind(...v) { return wrap(sql, v); },
    async run() {
      const r = db.prepare(sql).run(...args);
      return { success: true, meta: { last_row_id: Number(r.lastInsertRowid || 0), changes: Number(r.changes || 0) } };
    },
    async first(col) {
      const row = db.prepare(sql).get(...args);
      if (!row) return null;
      return col ? row[col] : row;
    },
    async all() {
      return { results: db.prepare(sql).all(...args) };
    },
  });
  return {
    prepare(sql) { return wrap(sql, []); },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(s._isQuery ? await s.all() : await s.run());
      return out;
    },
  };
}

async function setup() {
  const raw = new DatabaseSync(':memory:');
  const env = { DB: criarD1(raw) };
  await garantirEsquema(env);
  await Cat.garantirCatalogoPopulado(env);

  const criarUser = async (nome, email, perfil, funcao) => {
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao) VALUES (?,?,?,?,?,?)`)
      .bind(nome, email, 'h', 's', perfil, funcao).run();
    return { id: r.meta.last_row_id, nome, email, perfil, funcao, gestao: perfil === 'gestao' };
  };

  const uGestao = await criarUser('Jow', 'jow@play.test', 'gestao', 'admin');
  const uVendedor = await criarUser('Vendedora Ana', 'ana@play.test', 'operacao', 'vendas');
  const uAlvaro = await criarUser('Álvaro', 'alvaro@play.test', 'operacao', 'estoque');
  const uMatheus = await criarUser('Matheus', 'matheus@play.test', 'operacao', 'personalizacao');
  const uJosue = await criarUser('Josué', 'josue@play.test', 'operacao', 'montagem');
  const uWagner = await criarUser('Wagner', 'wagner@play.test', 'operacao', 'motorista');

  const rCli = await env.DB.prepare(`
    INSERT INTO clientes (nome, documento, documento_limpo, telefone, cep, rua, numero, bairro, cidade, estado, pais)
    VALUES ('Cliente Festa Real', '52998224725', '52998224725', '41999990000', '80020-310', 'Rua XV', '100', 'Centro', 'Curitiba', 'PR', 'Brasil')
  `).run();

  const rCil = await env.DB.prepare(`
    INSERT INTO cilindros (codigo, tipo, numero_gravado, propriedade, local, localizacao, gas, condicao_op, situacao_com, gas_m3)
    VALUES ('G-900', 'G', 'SERIE-900', 'play', 'loja', 'na_play', 'cheio', 'cheio', 'disponivel', 1.0)
  `).run();

  return { env, uGestao, uVendedor, uAlvaro, uJosue, uMatheus, uWagner, clienteId: rCli.meta.last_row_id, cilId: rCil.meta.last_row_id };
}

test('Fluxo ponta a ponta: Vendedor (checklist) -> Álvaro (pendência + separação) -> Matheus (personalização) -> Josué (trava de ordem + montagem) -> Wagner (trava de cilindro + contrato assinado e destravamento automático)', async () => {
  const { env, uVendedor, uAlvaro, uJosue, uMatheus, uWagner, clienteId } = await setup();

  // 1) Vendedor tenta enviar sem data/hora -> checklist bloqueia!
  await assert.rejects(() => Cat.abrirOSUnificada(env, uVendedor, {
    tem_gas: true, tem_decoracao: true, cliente_id: clienteId, pedido_gestor: 'G-7701',
    decoracao_codigo: 'DEC-001', precisa_personalizacao: true, texto_personalizacao: 'Parabéns Bia!',
    capacidade_solicitada: 'G', modalidade_expedicao: 'entrega_play',
  }), /Checklist do vendedor.*data e o horário/i);

  // 2) Vendedor tenta enviar pedido com personalização sem texto -> checklist bloqueia!
  await assert.rejects(() => Cat.abrirOSUnificada(env, uVendedor, {
    tem_gas: true, tem_decoracao: true, cliente_id: clienteId, pedido_gestor: 'G-7701',
    decoracao_codigo: 'DEC-001', precisa_personalizacao: true,
    capacidade_solicitada: 'G', modalidade_expedicao: 'entrega_play',
    data_entrega_prevista: '2026-12-30', hora_entrega_prevista: '15:00',
  }), /Checklist do vendedor.*texto da personalização/i);

  // 3) Vendedor envia pedido misto completo direto para a fila do Álvaro (mesmo antes do contrato estar assinado e do cilindro vinculado!)
  const os = await Cat.abrirOSUnificada(env, uVendedor, {
    tem_gas: true, tem_decoracao: true, cliente_id: clienteId, pedido_gestor: 'G-7701',
    decoracao_codigo: 'DEC-001', precisa_personalizacao: true,
    texto_personalizacao: 'Parabéns Bia!', fonte_numero: 31, cor_personalizacao: 'Dourado',
    capacidade_solicitada: 'G', modalidade_expedicao: 'entrega_play',
    data_entrega_prevista: '2026-12-30', hora_entrega_prevista: '15:00',
  });
  assert.equal(os.escopo, 'mista');
  const prodId = os.producao.id;

  // 4) Álvaro sinaliza pendência p/ Vendedor (falta cor de balão) -> bloqueia avanço até Vendedor resolver!
  await Cat.sinalizarPendenciaProducao(env, uAlvaro, prodId, { motivo: 'Confirmar se cliente aceita lilás perolado' });
  await assert.rejects(() => Cat.avancarEtapaProducao(env, uAlvaro, prodId, { etapa: 'separacao', status: 'concluido' }), /pendência/i);

  // Vendedor resolve pendência e devolve limpo p/ o Álvaro
  const resPend = await Cat.resolverPendenciaProducao(env, uVendedor, prodId, { observacao: 'Cliente aprovou lilás perolado' });
  assert.equal(resPend.pendencia_motivo, null);

  // 5) Josué (Montagem) NÃO pode finalizar montagem antes do Álvaro separar e do Matheus personalizar!
  await assert.rejects(() => Cat.avancarEtapaProducao(env, uJosue, prodId, { etapa: 'montagem', status: 'concluido' }), /Aguarde Separação \(Álvaro\) e Personalização \(Matheus\)/i);

  // 6) Álvaro conclui Separação -> libera na fila ativa do Matheus (Personalização)
  await Cat.avancarEtapaProducao(env, uAlvaro, prodId, { etapa: 'separacao', status: 'concluido' });
  const filaMatheus = await Cat.listarFilaProducao(env, uMatheus);
  assert.equal(filaMatheus.itens[0].liberado_personalizacao, true);

  // Josué ainda não pode concluir antes do Matheus!
  await assert.rejects(() => Cat.avancarEtapaProducao(env, uJosue, prodId, { etapa: 'montagem', status: 'concluido' }), /Personalização \(Matheus\)/i);

  // 7) Matheus conclui Personalização -> libera na fila ativa do Josué (Montagem)
  await Cat.avancarEtapaProducao(env, uMatheus, prodId, { etapa: 'personalizacao', status: 'concluido' });
  const filaJosue = await Cat.listarFilaProducao(env, uJosue);
  assert.equal(filaJosue.itens[0].liberado_montagem, true);

  // 8) Josué conclui Montagem -> TRAVA AUTOMÁTICA p/ o Wagner (falta cilindro vinculado E contrato assinado!)
  const fimMont = await Cat.avancarEtapaProducao(env, uJosue, prodId, { etapa: 'montagem', status: 'concluido' });
  assert.equal(fimMont.pronto_expedicao, true);
  assert.equal(fimMont.enviado_expedicao, false, 'Sem cilindro vinculado e contrato assinado, NÃO pode liberar para o Wagner');
  assert.match(fimMont.bloqueio_wagner, /cilindro cheio/i);
  assert.match(fimMont.bloqueio_wagner, /contrato assinado/i);

  // Confirma que a parada NÃO aparece na rota do Wagner ainda!
  const rotaWagnerAntes = await Ops.listarLogistica(env, uWagner, new URLSearchParams());
  assert.ok(!rotaWagnerAntes.paradas.some((p) => p.id === os.parada_id), 'Parada travada não deve sujar a rota do Wagner');

  // 9) Álvaro vincula o cilindro cheio G-900 -> ainda falta contrato assinado, então segue travada p/ o Wagner
  const vincCil = await Ops.atualizarParada(env, uAlvaro, os.parada_id, { cilindro_entrega: 'G-900' });
  assert.equal(vincCil.destravado_expedicao, false);

  // 10) Vendedor gera contrato de comodato e cliente assina eletronicamente -> DESTRAVA AUTOMATICAMENTE para o Wagner!
  const ctr = await Ctr.criar(env, uVendedor, { tipo: 'cilindro', cliente_id: clienteId, pedido_olist: 'G-7701' }, 'https://play-os.test');
  await Ctr.aceitarPublico(env, ctr.contrato.token, { nome: 'Cliente Festa Real', documento: '52998224725', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1', 'TestUA');

  // Agora aparece AUTOMATICAMENTE na fila do Wagner!
  const rotaWagnerDepois = await Ops.listarLogistica(env, uWagner, new URLSearchParams());
  const parWagner = rotaWagnerDepois.paradas.find((p) => p.id === os.parada_id);
  assert.ok(parWagner, 'Após cilindro vinculado + contrato assinado, parada deve liberar automaticamente na fila do Wagner');
  assert.equal(parWagner.status, 'programado');
  assert.equal(parWagner.cil_entrega_codigo, 'G-900');

  // 11) Wagner conclui a entrega!
  const conc = await Ops.concluirParada(env, uWagner, os.parada_id, { evidencia: 'Entregue ao cliente', sem_foto_motivo: 'ok' });
  assert.equal(conc.ok, true);
});
