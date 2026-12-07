import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cil from '../src/cilindros.js';
import * as Ops from '../src/operacoes.js';
import * as Usr from '../src/usuarios.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Intel from '../src/inteligencia.js';
import { pode } from '../src/acesso.js';

function criarEnvMemoria() {
  const raw = new DatabaseSync(':memory:');
  const wrap = (sql, binds = []) => ({
    _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind(...args) { return wrap(sql, args); },
    async first(col) { const r = raw.prepare(sql).get(...binds); if (!r) return null; return col ? r[col] : r; },
    async all() { return { results: raw.prepare(sql).all(...binds) }; },
    async run() { const i = raw.prepare(sql).run(...binds); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; },
  });
  const DB = {
    prepare(sql) { return wrap(sql, []); },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(s._isQuery ? await s.all() : await s.run()); return out; },
  };
  return { DB };
}

const env = criarEnvMemoria();
await garantirEsquema(env);
await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();

// Usuários simulando a equipe real da Play
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (1, 'Jow', 'jow@play.local', 'x', 'y', 'gestao', 'admin')`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (2, 'Alvaro Estoque', 'alvaro@play.local', 'x', 'y', 'operacao', 'estoque')`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (3, 'Wagner Motorista', 'wagner@play.local', 'x', 'y', 'operacao', 'motorista')`).run();
await env.DB.prepare(`INSERT OR IGNORE INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao) VALUES (4, 'Alzira Coordenacao', 'alzira@play.local', 'x', 'y', 'operacao', 'coordenacao')`).run();

const jow = { id: 1, nome: 'Jow', perfil: 'gestao', funcao: 'admin', gestao: true };
const alvaro = { id: 2, nome: 'Alvaro Estoque', perfil: 'operacao', funcao: 'estoque', gestao: false };
const wagner = { id: 3, nome: 'Wagner Motorista', perfil: 'operacao', funcao: 'motorista', gestao: false };
const alzira = { id: 4, nome: 'Alzira Coordenacao', perfil: 'operacao', funcao: 'coordenacao', gestao: false };

test('Inventário antifraude: editar e excluir marcam permanentemente quem mexeu, nunca apagam e bloqueiam não-gestão', async () => {
  const criado = await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, localizacao: 'na_play', condicao_op: 'vazio' });
  const codC1 = criado.criados[0];
  const inv = await Ops.iniciarInventario(env, alvaro, { localizacao: 'na_play', obs: 'Contagem matinal' });
  const sessId = inv.sessao.id;
  const item = inv.itens.find((i) => i.codigo === codC1);
  assert.ok(item, 'cilindro deve aparecer como esperado no inventário');

  // 1) Operador/estoque NÃO pode editar nem excluir inventário — tentativa fica registrada como acesso_negado
  await assert.rejects(() => Ops.editarInventario(env, alvaro, sessId, { obs: 'Tentando mascarar', motivo: 'ajuste' }), /gestão/i);
  await assert.rejects(() => Ops.excluirInventario(env, alvaro, sessId, { motivo: 'apagar erro' }), /gestão/i);
  await assert.rejects(() => Ops.editarItemInventario(env, alvaro, item.id, { encontrado: 1, motivo: 'forjando' }), /gestão/i);
  await assert.rejects(() => Ops.excluirItemInventario(env, alvaro, item.id, { motivo: 'sumir item' }), /gestão/i);

  const negados = await env.DB.prepare(`SELECT count(*) n FROM auditoria WHERE acao = 'acesso_negado' AND usuario_id = ?`).bind(alvaro.id).first('n');
  assert.ok(negados >= 4, 'tentativas indevidas devem gerar registro de acesso_negado na auditoria');

  // 2) Gestão precisa informar motivo obrigatório para editar
  await assert.rejects(() => Ops.editarInventario(env, jow, sessId, { obs: 'Sem motivo', motivo: '' }), /motivo/i);

  // 3) Gestão edita o inventário e um item — ambos ficam permanentemente marcados como EDITADOS com quem/quando/motivo
  const edit1 = await Ops.editarInventario(env, jow, sessId, { obs: 'Contagem corrigida pela diretoria', motivo: 'Ajuste de observação pós conferência' });
  assert.equal(edit1.sessao.editado, 1);
  assert.equal(edit1.sessao.editado_por, jow.id);
  assert.equal(edit1.sessao.editado_motivo, 'Ajuste de observação pós conferência');
  assert.equal(edit1.sessao.edicoes_qtd, 1);

  const editItem = await Ops.editarItemInventario(env, jow, item.id, { encontrado: 1, condicao_encontrada: 'vazio', motivo: 'Confirmado fisicamente na baia 2' });
  const itemPos = editItem.itens.find((i) => i.id === item.id);
  assert.equal(itemPos.editado, 1);
  assert.equal(itemPos.editado_por, jow.id);
  assert.equal(itemPos.editado_motivo, 'Confirmado fisicamente na baia 2');
  assert.ok(editItem.sessao.edicoes_qtd >= 2);

  // 4) Gestão exclui um item — NÃO apaga do banco, marca excluido = 1 com motivo e trilha
  const excItem = await Ops.excluirItemInventario(env, jow, item.id, { motivo: 'Item duplicado por engano na conferência' });
  const itemExc = excItem.itens.find((i) => i.id === item.id);
  assert.ok(itemExc, 'item excluído nunca some do banco');
  assert.equal(itemExc.excluido, 1);
  assert.equal(itemExc.excluido_por, jow.id);
  assert.equal(itemExc.excluido_motivo, 'Item duplicado por engano na conferência');

  // 5) Gestão exclui (anula) o inventário inteiro — NÃO apaga do banco, fica listado com status = excluido
  const excSess = await Ops.excluirInventario(env, jow, sessId, { motivo: 'Contagem aberta no local errado' });
  assert.equal(excSess.sessao.excluido, 1);
  assert.equal(excSess.sessao.status, 'excluido');
  assert.equal(excSess.sessao.excluido_por, jow.id);
  assert.equal(excSess.sessao.excluido_motivo, 'Contagem aberta no local errado');
  assert.ok(excSess.historico_alteracoes.length >= 4, 'histórico de alterações do inventário deve estar completo');

  // Inventário excluído continua visível na listagem (nunca desaparece) e bloqueia novos scans
  const lista = await Ops.listarInventarios(env);
  const naLista = lista.find((s) => s.id === sessId);
  assert.ok(naLista && naLista.excluido === 1, 'inventário excluído deve continuar aparecendo na lista marcado como excluído');
  await assert.rejects(() => Ops.escanearInventario(env, alvaro, sessId, { codigo: codC1 }), /excluíd|não encontrada/i);
  await assert.rejects(() => Ops.editarInventario(env, jow, sessId, { obs: 'tentar reabrir', motivo: 'teste bloqueio' }), /excluído/i);
});

test('Funcionários e permissões: cadastro direto, perfis da Play, permissões granulares e derrubada imediata de sessão', async () => {
  // 1) Não-gestão não pode cadastrar ou alterar funcionários
  await assert.rejects(() => Usr.salvarUsuario(env, alvaro, null, {
    nome: 'Intruso', email: 'intruso@play.local', senha: '123456', funcao: 'admin',
  }), /gestão/i);

  // 2) Gestão cadastra funcionária Alzira (Coordenação / Cobrança) com permissões customizadas
  const nova = await Usr.salvarUsuario(env, jow, null, {
    nome: 'Karen Vendas',
    email: 'karen@play.local',
    senha: 'senha123',
    funcao: 'vendas',
    permissoes: ['visao', 'cilindros', 'clientes', 'contratos', 'logistica_solicitar'],
  });
  assert.ok(nova.id > 0);
  assert.equal(nova.funcao, 'vendas');
  assert.equal(nova.perfil, 'operacao');

  // 3) Ninguém consegue injetar permissão exclusiva de gestão (ex.: estorno, abonar, inventario_editar) num operacional
  await assert.rejects(() => Usr.salvarUsuario(env, jow, nova.id, {
    nome: 'Karen Vendas',
    email: 'karen@play.local',
    funcao: 'vendas',
    permissoes: ['visao', 'estorno'],
  }), /exclusiva de Gestão/i);

  // 4) Verifica pode() com permissões granulares: tem clientes, NÃO tem operacoes nem estorno nem inventario
  const uKaren = { id: nova.id, perfil: 'operacao', funcao: 'vendas', gestao: false, permissoes_efetivas: nova.permissoes_efetivas };
  assert.equal(pode(uKaren, 'clientes'), true);
  assert.equal(pode(uKaren, 'operacoes'), false);
  assert.equal(pode(uKaren, 'estorno'), false);
  assert.equal(pode(uKaren, 'inventario'), false);

  // 5) Simula sessão ativa e desativa funcionária — exige motivo e derruba a sessão imediatamente
  await env.DB.prepare(`INSERT INTO sessoes (token, usuario_id, expira) VALUES ('tok-karen-ativo', ?, datetime('now', '+10 days'))`).bind(nova.id).run();
  await assert.rejects(() => Usr.alternarStatusUsuario(env, jow, nova.id, { ativo: false, motivo: '' }), /motivo/i);
  const bloq = await Usr.alternarStatusUsuario(env, jow, nova.id, { ativo: false, motivo: 'Desligamento / bloqueio preventivo' });
  assert.equal(bloq.ativo, 0);

  const sessRest = await env.DB.prepare(`SELECT count(*) n FROM sessoes WHERE usuario_id = ?`).bind(nova.id).first('n');
  assert.equal(sessRest, 0, 'sessões ativas devem ser derrubadas imediatamente ao bloquear funcionário');

  // 6) Listagem traz permissões efetivas e trilha de auditoria registra criação e bloqueio
  const lista = await Usr.listarUsuarios(env);
  const reg = lista.find((x) => x.id === nova.id);
  assert.equal(reg.ativo, 0);
  assert.ok(Array.isArray(reg.permissoes_efetivas));
  const auditBloq = await env.DB.prepare(`SELECT * FROM auditoria WHERE acao = 'usuario_desativado' AND alvo = 'karen@play.local'`).first();
  assert.ok(auditBloq && auditBloq.motivo.includes('Desligamento'));
});

test('Blindagem antifraude: motorista volta sempre em transporte, coordenação não estorna nem enche, e relatório de exceções consolida alertas', async () => {
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente Antifraude', documento: '52998224725', whatsapp: '41999991111', rua: 'Rua Teste', numero: '100', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' });
  const c = await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, localizacao: 'na_play', condicao_op: 'cheio', validade_teste: '2030-01-01' });
  const cod = c.criados[0];

  // Entrega para o cliente
  const ent = await Ops.registrarOperacao(env, jow, { tipo: 'entrega', cliente_id: cli.id, cilindro_saida: cod, pedido_gestor: 'PED-AF-01' });

  // 1) Motorista recolhe na rua — mesmo tentando forçar concluir_recebimento: true, sistema obriga ficar em_transporte até o Estoque medir
  const retMot = await Ops.registrarOperacao(env, wagner, {
    tipo: 'retirada',
    cilindro_retorno: cod,
    concluir_recebimento: true,
    bar: 0,
  });
  assert.equal(retMot.operacao.status, 'em_rota');
  const cilDepoisMot = await env.DB.prepare(`SELECT localizacao, gas_m3 FROM cilindros WHERE codigo = ?`).bind(cod).first();
  assert.equal(cilDepoisMot.localizacao, 'em_transporte', 'coleta do motorista deve ficar em_transporte até o estoque conferir');
  assert.equal(cilDepoisMot.gas_m3, null, 'motorista não define saldo de gás medido na loja');

  // 2) Motorista NÃO pode executar recebimento na loja nem enchimento nem estorno
  await assert.rejects(() => Ops.registrarOperacao(env, wagner, { tipo: 'recebimento', cilindro_id: cod, bar: 0 }), /permissão/i);
  await assert.rejects(() => Ops.estornarOperacao(env, wagner, ent.operacao.id, { motivo: 'tentar sumir entrega' }), /Gestor|Administrador/i);

  // 3) Coordenação (Alzira) NÃO pode estornar, nem encher cilindro, nem acessar relatório antifraude
  await assert.rejects(() => Ops.estornarOperacao(env, alzira, ent.operacao.id, { motivo: 'tentativa indevida' }), /Gestor|Administrador/i);
  await assert.rejects(() => Ops.registrarOperacao(env, alzira, { tipo: 'recebimento', cilindro_id: cod, bar: 0 }), /permissão/i);
  await assert.rejects(() => Intel.relatorioExcecoes(env, alzira), /Gestão/i);

  // 4) Estoque (Álvaro) conclui recebimento medindo no manômetro (0 bar) — agora sim vai para na_play
  await Ops.registrarOperacao(env, alvaro, { tipo: 'recebimento', cilindro_id: cod, bar: 0 });
  const cilNaPlay = await env.DB.prepare(`SELECT localizacao, condicao_op, gas_m3 FROM cilindros WHERE codigo = ?`).bind(cod).first();
  assert.equal(cilNaPlay.localizacao, 'na_play');
  assert.equal(cilNaPlay.condicao_op, 'vazio');
  assert.equal(cilNaPlay.gas_m3, 0);

  // 5) Relatório de Exceções (exclusivo Gestão) consolida inventários mexidos e tentativas de acesso negado
  const rel = await Intel.relatorioExcecoes(env, jow);
  assert.ok(rel.resumo.inventarios_mexidos >= 1, 'deve apontar inventário editado/excluído');
  assert.ok(rel.resumo.itens_inventario_mexidos >= 1, 'deve apontar item de inventário mexido');
  assert.ok(rel.resumo.acessos_negados >= 6, 'deve apontar todas as tentativas bloqueadas');
  assert.ok(rel.alteracoes_sensiveis.length >= 1, 'deve listar alterações sensíveis');
});
