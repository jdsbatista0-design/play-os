// Testes TDD do Ciclo 2 de Melhoria Contínua (Regime Troca Livre, Escalabilidade, CSV completo, Busca Mobile e Senha)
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
import { somarDias, hojeBR } from '../src/regras.js';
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
  rua: 'Rua XV de Novembro', numero: '500', cep: '80020-310',
  bairro: 'Centro', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil',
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
  const alzira = await mk('Alzira', 'alzira@play.test', 'operacao', 'coordenacao');
  const alvaro = await mk('Álvaro', 'alvaro@play.test', 'operacao', 'estoque');
  return { env, jow, alzira, alvaro };
}

test('Ciclo 2.1: Regime de Troca Livre (só gestão ativa; sem diária automática; custódia e contrato mantidos)', async () => {
  const { env, jow, alzira } = await setup();

  // Operador (não-gestão) NÃO pode definir cliente como troca_livre (antifraude de isenção de diária)
  await assert.rejects(
    () => Cli.salvarClienteCustodia(env, alzira, null, {
      nome: 'Tentativa Troca Livre', documento: '52998224725', whatsapp: '41999990001',
      regime_cilindros: 'troca_livre', ...END,
    }),
    (err) => err.status === 403 && /gestão|troca livre/i.test(err.message),
  );

  // Gestão cadastra cliente em regime troca_livre com contrato-mãe assinado
  const cliTL = await Cli.salvarClienteCustodia(env, jow, null, {
    nome: 'Decoradora Troca Livre', documento: '52998224725', whatsapp: '41999990002',
    regime_cilindros: 'troca_livre', ...END,
  });
  const ctr = await Ctr.criar(env, jow, { tipo: 'contrato_mae', contrato_mae: 1, cliente_id: cliTL.id, cliente_nome: 'Decoradora Troca Livre' });
  await Ctr.aceitarPublico(env, ctr.contrato.token, { nome: 'Decoradora Troca Livre', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1');

  // Entrega há 20 dias para cliente de Troca Livre
  const cod = (await Cil.criar(env, jow, { tipo: 'T', quantidade: 1, condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'base' })).criados[0];
  const ent = await Ops.registrarOperacao(env, jow, {
    tipo: 'entrega', cliente_id: cliTL.id, cilindro_saida: cod,
    data: somarDias(hojeBR(), -20), motivo: 'Simulação troca livre', pedido_gestor: 'PED-TL-1',
  });

  const kom = await env.DB.prepare(`SELECT regime, diaria FROM comodatos WHERE id = ?`).bind(ent.comodato_id).first();
  assert.equal(kom.regime, 'troca_livre', 'comodato deve nascer com regime = troca_livre');
  assert.equal(Number(kom.diaria), 0, 'troca_livre não cobra diária automática');

  // Não pode gerar diária falsa em Diárias a cobrar nem em Caça-cilindros (vencidos)
  const diarias = await Cil.listarDiariasCobrar(env, jow, new URLSearchParams('status=todos'));
  assert.ok(!diarias.itens.some((x) => x.comodato_id === ent.comodato_id), 'Troca livre não entra em Diárias a cobrar');

  const caca = await OS.cacaCilindros(env, jow);
  assert.ok(!caca.vencidos.some((v) => v.comodato_id === ent.comodato_id), 'Troca livre não entra como atraso de diária em Caça');

  // Mas continua 100% rastreado em custódia do cliente!
  const det = await Cli.detalheClienteCustodia(env, jow, cliTL.id);
  assert.equal(det.cliente.regime_cilindros, 'troca_livre');
  assert.equal(det.cliente.cilindros_posse, 1);
  assert.equal(det.cliente.capacidade_posse_m3, 7.8);
});

test('Ciclo 2.2: CSV de utilização exporta 100% da frota (>30) e cheios_prontos exclui teste vencido e terceiros', async () => {
  const { env, jow } = await setup();

  // Cria 35 cilindros próprios cheios com validade OK + 1 com teste vencido + 1 de cliente
  await Cil.criar(env, jow, { tipo: 'G', quantidade: 35, condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'lote' });
  await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, condicao_op: 'cheio', validade_teste: '2020-01-01', motivo: 'vencido' });
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Dono Casco', documento: '11144477735', whatsapp: '41999990009', ...END });
  await Cil.criar(env, jow, { tipo: 'G', quantidade: 1, propriedade: 'cliente', dono_cliente_id: cli.id, condicao_op: 'cheio', validade_teste: '2030-01-01', motivo: 'casco' });

  // Exportação CSV de utilização deve listar TODOS os 36 próprios (nunca truncado em 30!)
  const csv = await Intel.exportarCSV(env, jow, 'utilizacao');
  const linhasDados = csv.csv.trim().split('\n').slice(1);
  assert.equal(linhasDados.length, 36, 'CSV de utilização deve exportar 100% dos cilindros próprios da frota');

  // Central Hoje deve contar exatamente 35 cheios prontos (exclui teste vencido e casco de cliente!)
  const central = await OS.centralHoje(env, jow);
  assert.equal(central.sinais.cheios_prontos, 35, 'cheios_prontos deve excluir cilindro com teste vencido e casco de cliente');
});

test('Ciclo 2.3: Frontend possui busca rápida mobile, UI de troca de senha e seletor de regime no cliente', () => {
  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
  assert.ok(html.includes('abrirBuscaMobile'), 'Deve existir botão/modal de busca rápida no mobile');
  assert.ok(html.includes('/api/buscar?q='), 'Busca global deve consultar /api/buscar (cilindros, clientes e contratos)');
  assert.ok(html.includes('abrirModalTrocarSenha') && html.includes('/api/senha'), 'Deve existir modal de troca da própria senha');
  assert.ok(html.includes('name="regime_cilindros"'), 'Cadastro de cliente deve possuir seletor de regime (Comodato / Troca Livre / Casco Próprio)');
});
