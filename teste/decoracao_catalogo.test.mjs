// Catálogo de decorações com foto — pedido do Jow (14/12/2026):
// "Usar as fotos de referência nossa como catálogo, podendo reaproveitar a decoração que está no catálogo
//  ou criar um modelo novo e colocar a foto. Serve para precificar e quantificar quantas e quais decorações
//  a gente está vendendo, e ajudar o Álvaro a separar o que ele tem que colocar."
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { permissoesEfetivas } from '../src/acesso.js';
import { hojeBR, somarDias } from '../src/regras.js';
import { diaSemana } from '../src/regras_rota.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Decor from '../src/decoracao.js';
import * as Fluxo from '../src/fluxo.js';

function criarEnv() {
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
    _sql: sql, _binds: binds, _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind(...args) { return wrap(sql, args); },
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

// Foto mínima válida (1×1 PNG) — o catálogo guarda a foto e a miniatura
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function diaUtil(base) {
  let d = base;
  while ([0, 6].includes(diaSemana(d))) d = somarDias(d, 1);
  return d;
}
const DIA = diaUtil(somarDias(hojeBR(), 7));
const as = (hora) => ({ data: DIA, hora });

async function setup() {
  const env = criarEnv();
  await garantirEsquema(env);
  const mk = async (nome, perfil, funcao) => {
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (?,?,'x','y',?,?,1)`)
      .bind(nome, `${nome.toLowerCase()}@play.test`, perfil, funcao).run();
    return { id: r.meta.last_row_id, nome, perfil, funcao, gestao: perfil === 'gestao', permissoes_efetivas: permissoesEfetivas(funcao, perfil, null) };
  };
  const jow = await mk('Jow', 'gestao', 'gestao');
  const alvaro = await mk('Alvaro', 'operacao', 'estoque');
  const wagner = await mk('Wagner', 'operacao', 'motorista');
  const karen = await mk('Karen', 'operacao', 'vendas');
  const end = { rua: 'Rua Teste', numero: '10', cep: '80230-010', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' };
  const festa = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Festa da Ana', documento: '11144477735', whatsapp: '41999990002', ...end });
  const insumos = (await env.DB.prepare(`SELECT id, nome FROM decor_insumos`).all()).results;
  const ins = (parte) => insumos.find((i) => i.nome.includes(parte)).id;
  return { env, jow, alvaro, wagner, karen, festa, ins };
}

async function criarArco(env, u, ins) {
  return Decor.salvarModelo(env, u, null, {
    nome: 'Arco orgânico 3 m', tipo: 'arco', descricao: 'Arco desconstruído em 3 tons',
    foto: PNG, foto_mini: PNG, minutos_mao_obra: 90, valor_entrega: 40,
    itens: [
      { insumo_id: ins('Látex 9"'), quantidade: 120, cor: 'rosa', usa_gas: 0 },
      { insumo_id: ins('Látex 5"'), quantidade: 60, cor: 'dourado' },
      { insumo_id: ins('Estrutura'), quantidade: 1 },
    ],
  });
}

test('Catálogo: vendedora cadastra decoração com foto; preço sugerido sai da composição; custo só para a gestão', async () => {
  const { env, jow, karen, ins } = await setup();
  const m = await criarArco(env, karen, ins);
  assert.equal(m.nome, 'Arco orgânico 3 m');
  assert.equal(m.tipo, 'arco');
  assert.equal(m.tem_foto, 1);
  assert.ok(m.preco_sugerido > 0, 'preço sugerido calculado a partir dos insumos + mão de obra + entrega');
  assert.equal(m.custo_base, undefined, 'vendedora não vê custo');
  assert.ok(m.itens.every((l) => l.pacote_preco === undefined), 'vendedora não vê preço de pacote');

  const visto = await Decor.detalheModelo(env, jow, m.id);
  assert.ok(visto.custo_base > 0 && visto.margem_pct > 0, 'gestão vê custo e margem');
  assert.equal(visto.preco_sugerido, m.preco_sugerido);

  const lista = await Decor.listarModelos(env, karen, new URLSearchParams({ tipo: 'arco' }));
  assert.equal(lista.modelos.length, 1);
  assert.equal(lista.modelos[0].custo_base, undefined);

  const foto = await Decor.fotoModelo(env, m.id, true);
  assert.equal(foto.tipo, 'image/png');
  assert.ok(foto.bytes.length > 10);

  await assert.rejects(() => Decor.salvarModelo(env, karen, m.id, { nome: m.nome, tipo: 'arco', ativo: false, itens: [] }), /Só a gestão tira um modelo do catálogo/);
  await Decor.salvarModelo(env, jow, m.id, { nome: m.nome, tipo: 'arco', ativo: false, itens: [{ insumo_id: ins('Látex 9"'), quantidade: 10 }] });
  assert.equal((await Decor.listarModelos(env, karen, null)).modelos.length, 0, 'fora do catálogo não aparece para a equipe');
  await assert.rejects(() => Decor.salvarModelo(env, karen, null, { nome: 'Sem foto direito', foto: 'http://x.com/a.jpg', itens: [] }), /inválida/);
});

test('Venda pelo catálogo: reaproveita o modelo × quantidade; "venda fechada" já conta como vendida', async () => {
  const { env, jow, karen, festa, ins } = await setup();
  const m = await criarArco(env, karen, ins);
  const v = await Decor.venderModelo(env, karen, m.id, { quantidade: 2, cliente_id: festa.id, data_evento: DIA, cores: 'azul e branco', fechada: true });
  assert.equal(v.status, 'aprovada');
  assert.equal(v.modelo_id, m.id);
  assert.equal(v.quantidade, 2);
  assert.equal(v.titulo, 'Arco orgânico 3 m × 2');
  const latex = v.itens.find((i) => i.descricao.includes('9"'));
  assert.equal(latex.quantidade, 240, 'composição multiplicada pela quantidade');
  assert.equal(latex.cor, 'azul e branco');

  const orc = await Decor.venderModelo(env, karen, m.id, { cliente_nome: 'Avulso', cliente_telefone: '41988887777' });
  assert.equal(orc.status, 'rascunho', 'sem "fechada" vira orçamento para enviar');

  const lista = await Decor.listarModelos(env, karen, null);
  assert.equal(lista.modelos[0].vendas_qtd, 1);
  assert.equal(lista.modelos[0].unidades_vendidas, 2);

  // Decoração feita sob medida vira modelo do catálogo
  const sob = await Decor.salvarCotacao(env, jow, null, { titulo: 'Painel 15 anos', itens: [{ insumo_id: ins('Látex 11"'), quantidade: 80 }] });
  const novo = await Decor.cotacaoParaModelo(env, karen, sob.id, { nome: 'Painel redondo 2 m', tipo: 'painel', foto: PNG, foto_mini: PNG });
  assert.equal(novo.tipo, 'painel');
  assert.equal((await env.DB.prepare(`SELECT modelo_id FROM decor_cotacoes WHERE id = ?`).bind(sob.id).first('modelo_id')), novo.id);
});

test('Separação: o Álvaro vê o que pôr na rua (balões somados por cor + reserva de perda) e marca como separado', async () => {
  const { env, jow, alvaro, wagner, karen, festa, ins } = await setup();
  const m = await criarArco(env, karen, ins);
  const v = await Decor.venderModelo(env, karen, m.id, { quantidade: 1, cliente_id: festa.id, data_evento: DIA, fechada: true });
  const os = await Fluxo.criarOSRota(env, karen, { cliente_id: festa.id, pedido_gestor: '7100', decor_ids: [v.id] }, { agora: as('08:00') });
  assert.equal(os.decoracoes.length, 1);
  assert.deepEqual(os.checklist.faltando.sort(), ['separacao'], 'a nota não trava o pedido (Jow, 16/12/2026 20:32)');

  const sep = await Decor.listaSeparacaoDecor(env, alvaro, new URLSearchParams({ os_id: String(os.id) }));
  assert.equal(sep.decoracoes.length, 1);
  const rosa = sep.materiais.find((x) => x.descricao.includes('9"') && x.cor === 'rosa');
  assert.equal(rosa.quantidade, 120);
  assert.equal(rosa.reserva, 12, '10% de reserva no látex');
  const estrutura = sep.materiais.find((x) => x.categoria === 'estrutura');
  assert.equal(estrutura.reserva, 0, 'estrutura não tem perda');

  await assert.rejects(() => Decor.listaSeparacaoDecor(env, wagner, new URLSearchParams({ os_id: String(os.id) })), /Sem acesso/);

  const depois = await Fluxo.marcarSeparacaoOS(env, alvaro, os.id, {}, { agora: as('08:30') });
  assert.equal(depois.checklist.separacao, 'ok');
  assert.ok(depois.decoracoes[0].separado_em, 'separar o pedido marca a decoração junto');

  const doDia = await Decor.listaSeparacaoDecor(env, jow, new URLSearchParams({ data: DIA }));
  assert.equal(doDia.decoracoes.length, 1, 'lista do dia mostra a decoração da rota');
});

test('Números: quantas e quais decorações a Play vende; custo e lucro só para a gestão', async () => {
  const { env, jow, karen, festa, ins } = await setup();
  const m = await criarArco(env, karen, ins);
  await Decor.venderModelo(env, karen, m.id, { quantidade: 3, cliente_id: festa.id, fechada: true });
  await Decor.venderModelo(env, karen, m.id, { quantidade: 1, cliente_id: festa.id, fechada: true });
  await Decor.venderModelo(env, karen, m.id, { quantidade: 1, cliente_nome: 'Talvez' });
  const sob = await Decor.salvarCotacao(env, karen, null, { titulo: 'Balões soltos', itens: [{ insumo_id: ins('Látex 9"'), quantidade: 10 }] });
  await Decor.atualizarStatusCotacao(env, karen, sob.id, { status: 'aprovada' });

  const nk = await Decor.numerosDecoracao(env, karen, new URLSearchParams({ dias: '30' }));
  assert.equal(nk.vendas, 3);
  assert.equal(nk.unidades, 5);
  assert.equal(nk.por_tipo.find((t) => t.tipo === 'arco').unidades, 4);
  assert.equal(nk.por_tipo.find((t) => t.tipo === 'sob_medida').vendas, 1);
  assert.equal(nk.top_modelos[0].nome, 'Arco orgânico 3 m');
  assert.equal(nk.funil.criados, 4);
  assert.equal(nk.funil.aprovada, 3);
  assert.equal(nk.lucro, undefined, 'vendedora não vê lucro');

  const nj = await Decor.numerosDecoracao(env, jow, null);
  assert.ok(nj.lucro > 0 && nj.margem_pct > 0);
});

test('Limite de 50 consultas: lista de separação de 12 decorações faz poucas consultas', async () => {
  const { env, jow } = await setup();
  const ids = [];
  for (let k = 0; k < 12; k++) {
    const cot = await Decor.salvarCotacao(env, jow, null, {
      titulo: `Arco ${k + 1}`, cliente_nome: 'Festa', cliente_telefone: '41999990000',
      itens: [{ descricao: 'Balão Látex 9"', categoria: 'latex', quantidade: 40, aplica_perda: 1, cor: 'rosa' }, { descricao: 'Fitilho', categoria: 'acessorio', quantidade: 2 }],
    });
    ids.push(cot.id);
  }
  const antes = env.cont.n;
  const r = await Decor.listaSeparacaoDecor(env, jow, new URLSearchParams({ ids: ids.join(',') }));
  const n = env.cont.n - antes;
  assert.equal(r.decoracoes.length, 12);
  assert.ok(n <= 6, `lista de separação fez ${n} consultas`);
  const latex = r.materiais.find((x) => x.descricao === 'Balão Látex 9"');
  assert.equal(latex.quantidade, 480);
  assert.equal(latex.reserva, 12 * Math.ceil(40 * 0.1), 'reserva de perda em cada decoração (10%)');
});

test('Separar a decoração na aba Decoração também libera o pedido que só tem decoração; desfazer volta a travar', async () => {
  const { env, alvaro, karen, festa, ins } = await setup();
  const m = await criarArco(env, karen, ins);
  const v = await Decor.venderModelo(env, karen, m.id, { cliente_id: festa.id, fechada: true });
  const os = await Fluxo.criarOSRota(env, karen, { cliente_id: festa.id, pedido_gestor: '7200', nota_numero: '991', decor_ids: [v.id] }, { agora: as('08:00') });
  assert.deepEqual(os.checklist.faltando, ['separacao']);

  const r = await Decor.marcarDecorSeparada(env, alvaro, v.id, {});
  assert.equal(r.os_separada, true);
  const pronto = await Fluxo.detalheOSFluxo(env, alvaro, os.id, { agora: as('08:10') });
  assert.equal(pronto.checklist.pronto, true, 'nota + decoração separada = pronto para sair');
  assert.ok(pronto.eventos.some((e) => e.acao === 'separada'), 'a linha do tempo da OS registra a separação');

  await Decor.marcarDecorSeparada(env, alvaro, v.id, { desfazer: true });
  const voltou = await Fluxo.detalheOSFluxo(env, alvaro, os.id, { agora: as('08:12') });
  assert.equal(voltou.checklist.separacao, 'pendente');
});

test('Vendedora edita o modelo sem apagar o custo do item personalizado que a gestão cadastrou', async () => {
  const { env, jow, karen, ins } = await setup();
  const m = await Decor.salvarModelo(env, jow, null, {
    nome: 'Coluna com bubble', tipo: 'coluna', minutos_mao_obra: 30,
    itens: [{ insumo_id: ins('Látex 9"'), quantidade: 40 }, { descricao: 'Base de coluna', categoria: 'estrutura', quantidade: 1, pacote_preco: 35, pacote_qtd: 1 }],
  });
  const antes = (await Decor.detalheModelo(env, jow, m.id)).custo_base;
  const doc = await Decor.detalheModelo(env, karen, m.id);
  await Decor.salvarModelo(env, karen, m.id, { nome: 'Coluna com bubble 1,8 m', tipo: 'coluna', minutos_mao_obra: 30, itens: doc.itens });
  const depois = await Decor.detalheModelo(env, jow, m.id);
  assert.equal(depois.nome, 'Coluna com bubble 1,8 m');
  assert.equal(depois.custo_base, antes, 'o custo da base de coluna continua o mesmo');
  assert.equal(depois.itens.find((i) => i.descricao === 'Base de coluna').pacote_preco, 35);
});

test('Catálogo inicial do Drive (14/12/2026): foto guardada como arquivo em /catalogo vira redirecionamento; caminho fora do padrão não', async () => {
  const { env, karen, ins } = await setup();
  const m = await criarArco(env, karen, ins);
  await env.DB.prepare(`UPDATE decor_modelos SET foto = ?, foto_mini = ? WHERE id = ?`)
    .bind('/catalogo/arco-organico-cilindros.jpg', '/catalogo/mini/arco-organico-cilindros.jpg', m.id).run();
  assert.deepEqual(await Decor.fotoModelo(env, m.id, true), { redirect: '/catalogo/mini/arco-organico-cilindros.jpg' }, 'grade usa a miniatura');
  assert.deepEqual(await Decor.fotoModelo(env, m.id, false), { redirect: '/catalogo/arco-organico-cilindros.jpg' }, 'detalhe usa a foto grande');
  const orc = await Decor.venderModelo(env, karen, m.id, { cliente_nome: 'Avulso', cliente_telefone: '41988887777' });
  const { token } = await env.DB.prepare(`SELECT token FROM decor_cotacoes WHERE id = ?`).bind(orc.id).first();
  assert.deepEqual(await Decor.fotoOrcamentoPublico(env, token), { redirect: '/catalogo/arco-organico-cilindros.jpg' }, 'proposta do cliente mostra a foto do catálogo');
  for (const ruim of ['/catalogo/../segredo.jpg', '/api/usuarios', 'https://x.com/a.jpg', '/catalogo/Arco.JPG', '//x.com/a.jpg']) {
    await env.DB.prepare(`UPDATE decor_modelos SET foto = ?, foto_mini = NULL WHERE id = ?`).bind(ruim, m.id).run();
    assert.equal(await Decor.fotoModelo(env, m.id, false), null, `não redireciona para ${ruim}`);
  }
});

test('Custo do insumo (14/12/2026): mudar o custo atualiza o preço dos modelos do catálogo; orçamento já feito guarda o preço do dia', async () => {
  const { env, jow, karen, ins } = await setup();
  const m = await criarArco(env, karen, ins);
  const orc = await Decor.venderModelo(env, karen, m.id, { cliente_nome: 'Avulso', cliente_telefone: '41988887777' });
  const antes = (await Decor.detalheModelo(env, jow, m.id)).preco_sugerido;
  const idLatex = ins('Látex 9"');
  const atual = await env.DB.prepare(`SELECT * FROM decor_insumos WHERE id = ?`).bind(idLatex).first();
  await Decor.salvarInsumo(env, jow, idLatex, { ...atual, pacote_preco: atual.pacote_preco * 3 });
  const depois = (await Decor.detalheModelo(env, jow, m.id)).preco_sugerido;
  assert.ok(depois > antes, `o modelo passa a custar mais (${antes} → ${depois})`);
  const item = await env.DB.prepare(`SELECT pacote_preco FROM decor_modelo_itens WHERE modelo_id = ? AND insumo_id = ?`).bind(m.id, idLatex).first();
  assert.equal(item.pacote_preco, Math.round(atual.pacote_preco * 3 * 100) / 100, 'o item do modelo leva o custo novo');
  const cot = await env.DB.prepare(`SELECT preco_final FROM decor_cotacoes WHERE id = ?`).bind(orc.id).first();
  assert.equal(cot.preco_final, orc.preco_final, 'o orçamento já enviado não muda');
  const itemCot = await env.DB.prepare(`SELECT pacote_preco FROM decor_cotacao_itens WHERE cotacao_id = ? AND insumo_id = ?`).bind(orc.id, idLatex).first();
  assert.equal(itemCot.pacote_preco, atual.pacote_preco, 'o item do orçamento guarda o custo do dia');
});

test('gestão vê quantos itens do modelo estão sem custo, e o custo informado no insumo chega ao modelo', async () => {
  const { env, jow, ins } = await setup();
  const urso = await Decor.salvarInsumo(env, jow, null, { nome: 'Urso de pelúcia', categoria: 'acessorio', unidade: 'un', pacote_qtd: 1, pacote_preco: 0 });
  const m = await Decor.salvarModelo(env, jow, null, { nome: 'Balão de ar com urso', tipo: 'outro',
    itens: [{ insumo_id: urso.id, quantidade: 1 }, { insumo_id: ins('Látex 9"'), quantidade: 10 }] });
  const achar = async () => (await Decor.listarModelos(env, jow, new URLSearchParams({ todos: '1' }))).modelos.find((x) => x.id === m.id);
  assert.equal((await achar()).itens_sem_custo, 1);
  await Decor.salvarInsumo(env, jow, urso.id, { nome: 'Urso de pelúcia', categoria: 'acessorio', unidade: 'un', pacote_qtd: 1, pacote_preco: 12 });
  assert.equal((await achar()).itens_sem_custo, 0, 'custo informado no insumo chega ao modelo');
});
