// Testes TDD do Ciclo 4 — Eliminação de "pontos burros" de UX, estado e permissões em todo o sistema
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { FUNCOES, permissoesEfetivas } from '../src/acesso.js';
import * as Usuarios from '../src/usuarios.js';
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
  const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES ('Gestor','gestor@play.test','h','s','gestao','gestao',1)`).run();
  const gestor = { id: r.meta.last_row_id, nome: 'Gestor', email: 'gestor@play.test', perfil: 'gestao', funcao: 'gestao', gestao: true, permissoes_efetivas: permissoesEfetivas('gestao', 'gestao', null) };
  return { env, gestor };
}

test('Ciclo 4.1: Equipe retorna pendente=true para convidado, permite editar pendente sem e-mail e cargos não têm nomes fixos', async () => {
  const { env, gestor } = await setup();

  // Cargos não devem conter nomes fixos de pessoas
  for (const f of Object.values(FUNCOES)) {
    assert.ok(!/\((Jow|Álvaro|Wagner|Alzira)\)/i.test(f.nome), `Cargo não deve ter nome fixo: ${f.nome}`);
  }

  // Criar convite para novo funcionário
  const conv = await Usuarios.convidarUsuario(env, gestor, null, { nome: 'Carlos Motorista', funcao: 'motorista' });
  assert.ok(conv.id && conv.convite);

  const lista = await Usuarios.listarUsuarios(env);
  const carlos = lista.find((u) => u.id === conv.id);
  const gRow = lista.find((u) => u.id === gestor.id);
  assert.equal(carlos.pendente, true, 'Convidado sem ativação deve vir com pendente=true');
  assert.equal(carlos.convite, conv.convite, 'Convite ativo deve ser retornado para permitir Enviar acesso sem regenerar');
  assert.equal(gRow.pendente, false, 'Usuário ativo deve vir com pendente=false');

  // Editar nome/função de convidado pendente sem preencher e-mail NÃO deve dar erro 400
  const edit = await Usuarios.salvarUsuario(env, gestor, carlos.id, { nome: 'Carlos Silva', email: '', funcao: 'estoque', permissoes: ['cilindros', 'logistica'] });
  assert.equal(edit.nome, 'Carlos Silva');
  assert.equal(edit.funcao, 'estoque');
});

test('Ciclo 4.2: Central Hoje usa conferir_manometro para cilindro na Play sem leitura e abre aba perdidos para extraviado', async () => {
  const { env, gestor } = await setup();
  const rCli = await env.DB.prepare(`INSERT INTO clientes (nome, documento, documento_limpo, bairro) VALUES ('Cliente Ext','11.222.333/0001-81','11222333000181','Batel')`).run();
  await env.DB.prepare(`INSERT INTO cilindros (codigo, tipo, local, gas, gas_m3, localizacao, condicao_op, situacao_com, propriedade) VALUES ('PB-4001','G','loja','vazio',NULL,'na_play','vazio','disponivel','play')`).run();
  const rCilExt = await env.DB.prepare(`INSERT INTO cilindros (codigo, tipo, local, gas, localizacao, condicao_op, situacao_com, cliente_id, propriedade) VALUES ('PB-4002','T','cliente','cheio','desconhecida','extraviado','sem_vinculo',?,'play')`).bind(rCli.meta.last_row_id).run();
  await env.DB.prepare(`INSERT INTO comodatos (cilindro_id, cliente_id, entregue_em, dias_livres, diaria, status, termo_token) VALUES (?,?,'2026-11-01',5,30,'encerrado',lower(hex(randomblob(8))))`).bind(rCilExt.meta.last_row_id, rCli.meta.last_row_id).run();

  const central = await OS.centralHoje(env, gestor, new URLSearchParams());
  const itemMed = central.itens.find((i) => i.tipo === 'sem_medicao' && i.cilindro_codigo === 'PB-4001');
  assert.ok(itemMed, 'Deve gerar alerta de sem_medicao para PB-4001 na Play sem leitura');
  assert.equal(itemMed.acao, 'conferir_manometro', 'Deve abrir conferência de manômetro (não fluxo de retirada que dá erro 400)');

  const itemExt = central.itens.find((i) => i.tipo === 'extraviado_cliente' && i.cilindro_codigo === 'PB-4002');
  assert.ok(itemExt, 'Deve gerar alerta de extraviado_cliente para PB-4002');
  assert.equal(itemExt.ref?.aba_caca, 'perdidos', 'Abrir no Caça deve cair direto na aba Perdidos');
});

test('Ciclo 4.3: UI corrige botões de Equipe (Enviar acesso / Redefinir acesso), Modo Motorista e status Cancelado de contratos', () => {
  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  assert.ok(html.includes('Enviar acesso') && html.includes('Redefinir acesso'), 'Equipe deve diferenciar Enviar acesso (pendente) e Redefinir acesso (ativo)');
  assert.ok(!html.includes('+ Novo link de convite'), 'Botão redundante + Novo link de convite deve estar unificado em + Novo funcionário');
  assert.ok(html.includes('S.modoMotorista=true;render()') && html.includes('Modo Motorista'), 'Modo Motorista deve ser uma aba/botão limpo no padrão das pills');
  assert.ok(html.includes("c.status === 'cancelado' ? 'Cancelado'"), 'Lista de contratos deve exibir status Cancelado em vez de Assinado/Vencido');
  assert.ok(!html.includes('Saiu p/ Rua'), 'Texto antigo Saiu p/ Rua não deve mais existir');
  assert.ok(!/\((Jow|Álvaro|Wagner|Alzira)\)/i.test(html), 'UI não deve conter nomes fixos de pessoas em cargos ou mensagens');
  assert.ok(html.includes('.crow > :nth-child(3),.crow > :nth-child(4),.crow > :nth-child(5){grid-column:2'), 'Lista de cilindros mobile não deve espremer badge/gás na coluna de 28px do checkbox');
  assert.ok(html.includes('.pills button{flex:0 0 auto;'), 'Pills com scroll horizontal devem usar flex:0 0 auto para não encavalar no celular');
});
