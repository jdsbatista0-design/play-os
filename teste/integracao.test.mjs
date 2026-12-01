import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { garantirAdmin, entrar } from '../src/acesso.js';
import * as Cil from '../src/cilindros.js';
import * as Gas from '../src/gas.js';
import * as Cot from '../src/cotacoes.js';
import * as Fic from '../src/fichas.js';
import * as Ped from '../src/pedidos.js';
import * as Ctr from '../src/contratos.js';
import { limparCacheParams } from '../src/util.js';

// Adaptador D1 sobre SQLite real em memória (com contador de viagens ao banco para provar ZERO N+1!)
function criarD1(sqlite) {
  let trips = 0;
  function wrapStmt(sql, params = []) {
    return {
      sql,
      params,
      bind(...args) { return wrapStmt(sql, args); },
      async first(col) {
        trips++;
        const row = sqlite.prepare(sql).get(...params);
        if (!row) return null;
        return col ? row[col] : row;
      },
      async all() {
        trips++;
        const results = sqlite.prepare(sql).all(...params);
        return { results };
      },
      async run() {
        trips++;
        const info = sqlite.prepare(sql).run(...params);
        return { meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) } };
      },
    };
  }
  return {
    prepare(sql) { return wrapStmt(sql, []); },
    async batch(stmts) {
      trips++; // batch = 1 única viagem ao D1!
      const out = [];
      for (const s of stmts) {
        const isSelect = /^\s*(SELECT|PRAGMA|WITH)\b/i.test(s.sql);
        if (isSelect) {
          out.push({ results: sqlite.prepare(s.sql).all(...s.params) });
        } else {
          const info = sqlite.prepare(s.sql).run(...s.params);
          out.push({ results: [], meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) } });
        }
      }
      return out;
    },
    getTrips() { return trips; },
    resetTrips() { trips = 0; },
  };
}

// Interceptador de fetch para simular Olist API v2 localmente
function instalarMockOlist(saldosIniciais) {
  const saldos = new Map(Object.entries(saldosIniciais));
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (!u.includes('mock-olist.local')) return origFetch(url, opts);
    const p = new URLSearchParams(opts?.body || '');
    let ret = { status: 'OK' };
    if (u.includes('produto.obter.estoque.php')) {
      const pr = saldos.get(p.get('id'));
      ret = pr ? { status: 'OK', produto: pr } : { status: 'Erro', codigo_erro: 20 };
    } else if (u.includes('produto.atualizar.estoque.php')) {
      const est = JSON.parse(p.get('estoque') || '{}').estoque || {};
      const pr = saldos.get(String(est.idProduto));
      if (pr && est.tipo === 'B') pr.saldo = Number(est.quantidade);
      ret = { status: 'OK', registros: [{ registro: { status: 'OK', id: '999', saldoEstoque: pr ? pr.saldo : est.quantidade } }] };
    }
    return new Response(JSON.stringify({ retorno: ret }), { headers: { 'Content-Type': 'application/json' } });
  };
  return {
    saldos,
    restaurar() { globalThis.fetch = origFetch; },
  };
}

test('fluxo completo: esquema v14, envase em lote, conciliação de gás m³ × Olist, diárias, propostas e zero N+1', async () => {
  limparCacheParams();
  const sqlite = new DatabaseSync(':memory:');
  const DB = criarD1(sqlite);
  const mock = instalarMockOlist({
    '9001': { id: '9001', codigo: 'GAS-M3', nome: 'Gás Hélio (m³)', saldo: 10.0 },
  });

  const env = {
    DB,
    ADMIN_NOME: 'Alzira',
    ADMIN_EMAIL: 'admin@playbalao.local',
    ADMIN_SENHA: 'dev123456',
    OLIST_URL: 'https://mock-olist.local/api2',
    OLIST_TOKEN: 'token_mock_teste_12345678901234',
  };

  try {
    await garantirEsquema(env);
    await garantirAdmin(env);

    const login = await entrar(env, 'admin@playbalao.local', 'dev123456', '127.0.0.1');
    assert.ok(login.token, 'Login admin deve gerar token');
    const u = { id: 1, nome: 'Alzira', perfil: 'gestao', funcao: 'gestao', precos: true, gestao: true };

    // 1) Cadastrar 2 cilindros T (7.8m3), 1 K50 (0.5m3) e 1 T com teste vencido
    const cT = await Cil.criar(env, u, { tipo: 'T', quantidade: 2, gas: 'vazio', validade_teste: '2029-12-31' });
    const cK = await Cil.criar(env, u, { tipo: 'K50', quantidade: 1, gas: 'vazio', validade_teste: '2029-12-31' });
    const cVenc = await Cil.criar(env, u, { tipo: 'T', quantidade: 1, gas: 'vazio', validade_teste: '2020-01-01' });

    // 2) Envase em lote: 3 válidos devem encher, 1 vencido deve ser bloqueado!
    const loteE = await Cil.encherLote(env, u, { codigos: [...cT.criados, ...cK.criados, ...cVenc.criados] });
    assert.equal(loteE.ok.length, 3);
    assert.equal(loteE.erros.length, 1);
    assert.equal(loteE.erros[0].codigo, cVenc.criados[0]);

    // 3) Ajuste parcial em PB-0001: 7.8 -> 3.9 m3 (uso em decoração na loja)
    const aj = await Gas.ajustarGasCilindro(env, u, 'PB-0001', { gas_m3: 3.9, motivo: 'Enchimento de balões' });
    assert.equal(aj.gas, 'parcial');
    assert.equal(aj.gas_m3, 3.9);

    // 4) Conciliação de Gás: físico = 3.9 + 7.8 + 0.5 = 12.2 m³ vs Olist = 10.0 m³
    const g1 = await Gas.salvarProduto(env, u, { olist_produto_id: '9001', modo: 'm3', nome: 'Gás Hélio (m³)' });
    assert.equal(g1.totais.m3_base_olist, 12.2);
    assert.equal(g1.totais.m3_olist, 10);
    assert.equal(g1.totais.diferenca_m3, 2.2);
    assert.equal(g1.batendo, false);

    // 5) Sincronizar (igualar Olist aos cilindros): saldo no Olist vira 12.2 m³ e bate 100%!
    const g2 = await Gas.sincronizarComOlist(env, u, { motivo: 'Conciliação teste' });
    assert.equal(g2.totais.m3_olist, 12.2);
    assert.equal(g2.totais.diferenca_m3, 0);
    assert.equal(g2.batendo, true);
    assert.equal(mock.saldos.get('9001').saldo, 12.2);

    // 6) Entregar cilindro com atraso, devolver em lote e conferir Diárias a Cobrar!
    const cli = await DB.prepare(`INSERT INTO clientes (nome, telefone) VALUES ('Maria Festas', '41999990000')`).run();
    const ent = await Cil.entregar(env, u, 'PB-0002', { cliente_id: cli.meta.last_row_id, entregue_em: '2026-11-01', pedido_olist: '5010' });
    assert.ok(ent.termo_token);
    const devLote = await Cil.devolverLote(env, u, { codigos: ['PB-0002'], devolvido_em: '2026-11-10', gas: 'vazio' });
    assert.equal(devLote.ok.length, 1);
    assert.equal(devLote.ok[0].diasAtraso, 4); // entregue 01/11 + 5 livres = 06/11 -> 10/11 = 4 dias
    const diarias = await Cil.diariasALancar(env);
    assert.equal(diarias.length, 1);
    assert.equal(diarias[0].aLancar, 400);

    // 7) Disponibilidade de cilindros
    const disp = await Ped.disponibilidade(env);
    const dispK50 = disp.find((x) => x.tipo === 'K50');
    assert.equal(dispK50.cheios, 1);
    assert.equal(dispK50.m3_disponivel, 0.5);

    // 8) Cotação + Foto referência + Proposta pública + Aprovação + Montagem
    const mats = await Fic.materiais(env, u);
    const cot = await Cot.criar(env, u, { nome: 'Festa Sofia 5 anos', data_evento: '2026-12-05' });
    await Fic.salvar(env, u, null, {
      nome: 'Arco Unicórnio',
      natureza: 'orcamento',
      tipo: 'arco',
      minutos: 30,
      cotacao_id: cot.id,
      personalizar: 'Sofia 5 anos',
      foto_ref: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==',
      itens: [{ material_id: mats[0].id, quantidade: 2, cor: 'Rosa' }],
      salvar_no_catalogo: true,
      tema_catalogo: 'Arcos, portais e painéis',
    });
    const noCat = await DB.prepare(`SELECT id, nome, tema FROM ideias WHERE nome = 'Arco Unicórnio'`).first();
    assert.ok(noCat && noCat.tema === 'Arcos, portais e painéis');
    // Catálogo Oficial deve listar somente peças com ficha técnica real e copiar todos os ficha_itens ao criar orçamento!
    const mods = await Fic.modelosCatalogo(env, u);
    assert.equal(mods.length, 1);
    assert.equal(mods[0].nome, 'Arco Unicórnio');
    assert.equal(mods[0].itens.length, 1);
    assert.equal(mods[0].itens[0].cor, 'Rosa');
    const doMod = await Cot.usarModelo(env, u, { modelo_id: mods[0].id, cliente_nome: 'Teste Ficha' });
    const detMod = await Cot.detalhe(env, u, doMod.cotacao_id);
    assert.equal(detMod.arranjos[0].linhas.length, 1);
    assert.equal(detMod.arranjos[0].linhas[0].cor, 'Rosa');
    await Cot.excluir(env, u, doMod.cotacao_id);

    const det = await Cot.detalhe(env, u, cot.id);
    assert.ok(det.cotacao.proposta_token);
    assert.ok(det.margem.margemPct > 0);
    const propHtml = await Cot.paginaProposta(env, det.cotacao.proposta_token);
    assert.ok(propHtml.includes('Festa Sofia 5 anos'));
    await Cot.aprovarProposta(env, det.cotacao.proposta_token, { nome: 'Ana Mãe da Sofia', telefone: '41988887777' }, '10.0.0.1');
    const detAprov = await Cot.detalhe(env, u, cot.id);
    assert.equal(detAprov.cotacao.aprovado_nome, 'Ana Mãe da Sofia');

    // Fila interna de Montagem: acessível por perfil 'montagem', ZERO preços, e permite avançar produção + personalização!
    const rMontU = await DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES ('Equipe Montagem', 'mont@play.local', 'x', 's', 'operacao', 'montagem', 1)`).run();
    const uMont = { id: rMontU.meta.last_row_id, nome: 'Equipe Montagem', perfil: 'operacao', funcao: 'montagem', precos: false, gestao: false };
    const filaM = await Cot.filaMontagem(env, uMont, new URLSearchParams());
    const itemM = filaM.fila.find((x) => x.id === cot.id);
    assert.ok(itemM, 'Cotação aprovada deve aparecer na fila de Montagem');
    assert.equal(itemM.pecas[0].materiais.length, 1);
    assert.equal(itemM.total, undefined, 'Montagem não deve receber preços');
    assert.equal(itemM.pecas[0].valor_final, undefined, 'Montagem não deve receber valor_final');
    await Fic.avancarProducao(env, uMont, itemM.pecas[0].id, { etapa: 'montando' });
    await Fic.personalizacao(env, uMont, itemM.pecas[0].id, { feita: true });
    await Fic.avancarProducao(env, uMont, itemM.pecas[0].id, { etapa: 'pronta' });
    const filaM2 = await Cot.filaMontagem(env, uMont, new URLSearchParams());
    assert.equal(filaM2.fila.find((x) => x.id === cot.id).situacao, 'pronta');

    const montHtml = await Cot.paginaPublica(env, det.cotacao.link);
    assert.ok(montHtml.includes('Sofia 5 anos'));
    assert.ok(!montHtml.includes('VALOR TOTAL')); // sem preços na montagem!

    // 9) PROVA DE PERFORMANCE ZERO N+1: criar 20 cotações com 2 arranjos cada (40 fichas) e medir trips ao D1!
    for (let i = 0; i < 20; i++) {
      const cx = await Cot.criar(env, u, { nome: `Evento Perf ${i}` });
      for (let j = 0; j < 2; j++) {
        await Fic.salvar(env, u, null, {
          nome: `Arranjo ${j}`, natureza: 'orcamento', tipo: 'arranjo', minutos: 15, cotacao_id: cx.id,
          itens: [{ material_id: mats[0].id, quantidade: 1 }],
        });
      }
    }
    DB.resetTrips();
    const listaCots = await Cot.listar(env, u, new URLSearchParams('status=aberta'));
    const tripsListar = DB.getTrips();
    assert.equal(listaCots.length, 21);
    assert.ok(tripsListar <= 4, `Esperava <= 4 viagens ao D1 para 21 cotações (41 arranjos), mas fez ${tripsListar}`);

    // 10) Central de Contratos completa: cilindro devolvido já foi arquivado + fluxo Catálogo → Orçamento → Contrato → Assinatura → Renovação → Arquivamento
    const ctrsCil = await Ctr.listar(env, u, new URLSearchParams('tipo=cilindro'));
    assert.equal(ctrsCil.contratos.length, 1);
    assert.equal(ctrsCil.contratos[0].status, 'arquivado');

    const ideia = await DB.prepare(`SELECT id FROM ideias WHERE ativo = 1 LIMIT 1`).first();
    const doCat = await Cot.adicionarDoCatalogo(env, u, { ideia_id: ideia.id, cliente_nome: 'Carla Eventos', cliente_telefone: '41998887766', data_evento: '2026-12-10' });
    assert.ok(doCat.cotacao_id);
    const ctrLoc = await Ctr.criarDaCotacao(env, u, doCat.cotacao_id, {
      tipo: 'pegue_monte',
      cliente_nome: 'Carla Eventos',
      cliente_telefone: '41998887766',
      data_retirada: '2026-12-10',
      data_devolucao: '2026-12-13',
      valor_locacao: 350,
    });
    assert.equal(ctrLoc.contrato.tipo, 'pegue_monte');
    assert.equal(ctrLoc.contrato.situacao, 'aguardando_assinatura');
    const pubHtml = await Ctr.paginaPublica(env, ctrLoc.contrato.token);
    assert.ok(pubHtml.includes('Carla Eventos'));
    await Ctr.aceitarPublico(env, ctrLoc.contrato.token, { nome: 'Carla Eventos', documento: '12345678900', aceito: true }, '10.0.0.2');
    const renov = await Ctr.renovar(env, u, ctrLoc.contrato.id, { dias: 4, motivo: 'Cliente pediu mais 4 dias' });
    assert.equal(renov.contrato.data_devolucao, '2026-12-17');
    assert.equal(renov.contrato.renovacoes, 1);
    assert.ok(renov.contrato.texto.includes('TERMO ADITIVO DE RENOVAÇÃO #1'));
    const arq = await Ctr.arquivar(env, u, ctrLoc.contrato.id, { devolvido_em: '2026-12-17', conferencia_devolucao: 'ok' });
    assert.equal(arq.contrato.status, 'arquivado');
  } finally {
    mock.restaurar();
    sqlite.close();
  }
});

test('conciliação de gás por tamanho de cilindro (modo cilindro K50 e T)', async () => {
  limparCacheParams();
  const sqlite = new DatabaseSync(':memory:');
  const DB = criarD1(sqlite);
  const mock = instalarMockOlist({
    '8001': { id: '8001', codigo: 'GAS-T', nome: 'Gás Hélio 7,80 m³ (T)', saldo: 1 },
    '8002': { id: '8002', codigo: 'GAS-K50', nome: 'Gás Hélio Kit 50 (0,5 m³)', saldo: 5 },
  });
  const env = { DB, OLIST_URL: 'https://mock-olist.local/api2', OLIST_TOKEN: 'token_mock_teste_12345678901234' };
  const u = { id: 1, nome: 'Gestão', perfil: 'gestao', funcao: 'gestao', precos: true, gestao: true };
  try {
    // Recria tabela sem interferir na flag global `pronto` do esquema.js: usa SQL direto de inicialização via nova instância isolada
    sqlite.exec(`
      CREATE TABLE parametros (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);
      CREATE TABLE usuarios (id INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT, email TEXT, senha_hash TEXT, sal TEXT, perfil TEXT, funcao TEXT, ativo INTEGER DEFAULT 1);
      CREATE TABLE clientes (id INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT, documento TEXT, telefone TEXT, tipo TEXT DEFAULT 'consumidor', tabela TEXT DEFAULT 'final', olist_id TEXT);
      CREATE TABLE cilindro_tipos (codigo TEXT PRIMARY KEY, nome TEXT, m3 REAL, ordem INTEGER, preco_final REAL, preco_especial REAL);
      CREATE TABLE cilindros (id INTEGER PRIMARY KEY AUTOINCREMENT, codigo TEXT UNIQUE, tipo TEXT, propriedade TEXT DEFAULT 'play', dono_cliente_id INTEGER, numero_gravado TEXT, fabricante TEXT, data_aquisicao TEXT, valor_aquisicao REAL, foto TEXT, condicao_fisica TEXT DEFAULT 'boa', validade_teste TEXT, ultima_inspecao TEXT, local TEXT DEFAULT 'loja', gas TEXT DEFAULT 'vazio', gas_m3 REAL, localizacao TEXT DEFAULT 'na_play', condicao_op TEXT DEFAULT 'vazio', situacao_com TEXT DEFAULT 'disponivel', cliente_id INTEGER, contrato_ativo_id INTEGER, ultima_mov_em TEXT, obs TEXT, gestor_codigo TEXT, gestor_info TEXT, criado_em TEXT DEFAULT (datetime('now')));
      CREATE TABLE pedidos (id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT);
      CREATE TABLE pedido_cilindros (id INTEGER PRIMARY KEY AUTOINCREMENT, pedido_id INTEGER, item_id INTEGER, seq INTEGER, modo TEXT, cilindro_id INTEGER, entregue_em TEXT);
      CREATE TABLE movimentos (id INTEGER PRIMARY KEY AUTOINCREMENT, cilindro_id INTEGER, tipo TEXT, local_antes TEXT, local_depois TEXT, gas_antes TEXT, gas_depois TEXT, cliente_id INTEGER, comodato_id INTEGER, pedido_olist TEXT, usuario_id INTEGER, obs TEXT, em TEXT DEFAULT (datetime('now')));
      CREATE TABLE gas_produtos (olist_produto_id TEXT PRIMARY KEY, cilindro_tipo TEXT, nome TEXT, modo TEXT DEFAULT 'cilindro', preco_lista REAL, preco_em TEXT, saldo_olist REAL, saldo_em TEXT);
      CREATE TABLE gas_conciliacoes (id INTEGER PRIMARY KEY AUTOINCREMENT, acao TEXT, m3_fisico REAL, m3_reservado REAL, m3_disponivel REAL, m3_olist REAL, diferenca_m3 REAL, detalhe TEXT, usuario_id INTEGER, em TEXT DEFAULT (datetime('now')));
      CREATE TABLE auditoria (id INTEGER PRIMARY KEY AUTOINCREMENT, usuario_id INTEGER, acao TEXT, alvo TEXT, detalhe TEXT, em TEXT DEFAULT (datetime('now')));
      INSERT INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (1, 'Gestão', 'g@g.com', 'x', 'y', 'gestao', 'gestao');
      INSERT INTO parametros (chave, valor) VALUES ('prefixo_cilindro', 'PB'), ('gas_contar_reservado', 'sim'), ('gas_sync_modo', 'manual');
      INSERT INTO cilindro_tipos VALUES ('K50', 'Kit 50', 0.5, 1, 283.4, 244.7), ('T', 'T', 7.8, 7, 2574.8, 1944.8);
    `);

    // 2 cilindros T cheios (15.6 m³) + 2 K50 cheios (1.0 m³) = 16.6 m³ físico
    await Cil.criar(env, u, { tipo: 'T', quantidade: 2, gas: 'cheio', validade_teste: '2029-12-31' });
    await Cil.criar(env, u, { tipo: 'K50', quantidade: 2, gas: 'cheio', validade_teste: '2029-12-31' });

    await Gas.salvarProduto(env, u, { olist_produto_id: '8001', modo: 'cilindro', cilindro_tipo: 'T', nome: 'Gás T' });
    const gAntes = await Gas.salvarProduto(env, u, { olist_produto_id: '8002', modo: 'cilindro', cilindro_tipo: 'K50', nome: 'Gás K50' });
    // Olist tinha 1 T (7.8) + 5 K50 (2.5) = 10.3 m³ -> dif = +6.3 m³
    assert.equal(gAntes.totais.m3_base_olist, 16.6);
    assert.equal(gAntes.totais.m3_olist, 10.3);
    assert.equal(gAntes.totais.diferenca_m3, 6.3);
    assert.equal(gAntes.batendo, false);

    const gDepois = await Gas.sincronizarComOlist(env, u, { motivo: 'Bater por tamanho' });
    assert.equal(gDepois.batendo, true);
    assert.equal(gDepois.totais.diferenca_m3, 0);
    assert.equal(mock.saldos.get('8001').saldo, 2);
    assert.equal(mock.saldos.get('8002').saldo, 2);
  } finally {
    mock.restaurar();
    sqlite.close();
  }
});
