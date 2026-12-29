import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cil from '../src/cilindros.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import { assinar, versao, ASSINATURA } from './apoio/contrato.mjs';
import * as Ops from '../src/operacoes.js';
import * as Notas from '../src/notas.js';
import { centralHoje, registrarTentativaCaca } from '../src/os.js';
import * as Cat from '../src/catalogo.js';
import { params } from '../src/util.js';
import { hojeBR, somarDias } from '../src/regras.js';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
function memoria() {
  const raw = new DatabaseSync(':memory:');
  const wrap = (sql, b = []) => ({
    _q: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind: (...a) => wrap(sql, a),
    async first(c) { const r = raw.prepare(sql).get(...b); return r ? (c ? r[c] : r) : null; },
    async all() { return { results: raw.prepare(sql).all(...b) }; },
    async run() { const i = raw.prepare(sql).run(...b); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; },
  });
  return { DB: { prepare: (s) => wrap(s), async batch(st) { const o = []; for (const s of st) o.push(s._q ? await s.all() : await s.run()); return o; } } };
}

const ACEITE = { nome: 'Maria Souza', aceito: true, aceite_entrega_tecnica: true };
async function cenario() {
  const env = memoria();
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  await env.DB.prepare(`UPDATE parametros SET valor = '100' WHERE chave = 'diaria'`).run();
  const us = {};
  for (const [id, nome, perfil, funcao] of [[1, 'Jow', 'gestao', 'gestao'], [2, 'Wagner', 'operacao', 'entrega'], [3, 'Alzira', 'operacao', 'coordenacao'], [4, 'Álvaro', 'operacao', 'estoque'], [5, 'Karen', 'operacao', 'vendas']]) {
    await env.DB.prepare(`INSERT INTO usuarios (id,nome,email,senha_hash,sal,perfil,funcao) VALUES (?,?,?,'x','y',?,?)`).bind(id, nome, `${id}@t.test`, perfil, funcao).run();
    us[funcao] = { id, nome, perfil, funcao, gestao: perfil === 'gestao' };
  }
  const cli = await Cli.salvarClienteCustodia(env, us.gestao, null, { nome: 'Buffet Teste', documento: '52998224725', whatsapp: '41999997777', rua: 'Av. Batel', numero: '1', cep: '80420-090', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' });
  for (const c of ['PB-0001', 'PB-0002', 'PB-0003']) await Cil.criar(env, us.gestao, { codigo: c, tipo: 'T', condicao_op: 'cheio', motivo: 'Carga inicial' });
  const cods = (await env.DB.prepare(`SELECT codigo FROM cilindros ORDER BY id`).all()).results.map((x) => x.codigo);
  return { env, us, cli, cods };
}
const abrirOS = (c, extra = {}) => Ops.criarParada(c.env, c.us.vendas, { tipo: 'entrega', cliente_id: c.cli.id, capacidade_solicitada: 'T', pedido_gestor: '900', data_programada: hojeBR(), ...extra });
const separar = (c, id, i, extra = {}) => Ops.atualizarParada(c.env, c.us.estoque, id, { cilindro_entrega: c.cods[i], ...extra });
const sit = (c, id) => Ctr.contratoDaSaida(c.env, c.us.estoque, id);
const linha = (c, sql, ...b) => c.env.DB.prepare(sql).bind(...b).first();

test('Vendas abre por tamanho; ao separar, o contrato nasce com o cilindro, o valor e as orientações', async () => {
  const c = await cenario(), p = await abrirOS(c);
  assert.equal((await sit(c, p.id)).situacao, 'sem_cilindro');
  const r = await separar(c, p.id, 0);
  assert.equal(r.contrato_saida.situacao, 'aguardando');
  const ct = await linha(c, `SELECT * FROM contratos WHERE id = ?`, r.contrato_saida.contrato.id);
  assert.ok(ct.texto.includes(c.cods[0]) && ct.texto.includes('Regulador') && ct.texto.includes('Não inale') && ct.texto.includes('100,00'));
  assert.equal(ct.valor_reposicao, 3000);
  assert.equal((await linha(c, `SELECT situacao_com s FROM cilindros WHERE codigo = ?`, c.cods[0])).s, 'reservado');
});

test('Contrato antigo assinado não libera cilindro novo, nem para a gestão', async () => {
  const c = await cenario();
  const velho = await Ctr.criar(c.env, c.us.gestao, { tipo: 'cilindro', cliente_id: c.cli.id });
  await assinar(c.env, velho.contrato.token, ACEITE);
  const p = await abrirOS(c); await separar(c, p.id, 0);
  for (const u of [c.us.gestao, c.us.entrega]) {
    await assert.rejects(() => Ops.atualizarParada(c.env, u, p.id, { status: 'em_rota' }), /assinar o contrato/);
    await assert.rejects(() => Ops.concluirParada(c.env, u, p.id, { recebedor: 'M', assinatura: ASSINATURA }), /assinar o contrato/);
  }
  await assert.rejects(() => Ops.registrarOperacao(c.env, c.us.gestao, { tipo: 'entrega', cliente_id: c.cli.id, cilindro_saida: c.cods[1], pedido_gestor: '901' }), /contrato assinado/);
});

test('Assinou: sai, entrega, guarda o que foi declarado e a custódia usa a diária assinada', async () => {
  const c = await cenario(), p = await abrirOS(c); await separar(c, p.id, 0);
  await assinar(c.env, (await sit(c, p.id)).contrato.token, ACEITE);
  await c.env.DB.prepare(`UPDATE parametros SET valor = '150' WHERE chave = 'diaria'`).run();
  await Ops.atualizarParada(c.env, c.us.entrega, p.id, { status: 'em_rota' });
  await Ops.concluirParada(c.env, c.us.entrega, p.id, { recebedor: 'Maria', assinatura: ASSINATURA });
  const n = await linha(c, `SELECT * FROM notas_assinadas WHERE parada_id = ?`, p.id);
  assert.match(n.declaracao, new RegExp(`Recebi o cilindro ${c.cods[0]}.*contrato CTR-`));
  const k = await linha(c, `SELECT * FROM comodatos WHERE status = 'aberto'`), ct = await linha(c, `SELECT * FROM contratos`);
  assert.equal(k.diaria, 100);
  assert.equal(ct.status, 'ativo'); assert.equal(ct.comodato_id, k.id);
  assert.equal((await linha(c, `SELECT count(*) n FROM contrato_cilindros WHERE papel = 'ativo'`)).n, 1);
});

test('Pedido com 2 cilindros: um contrato só, no mesmo link, com os dois', async () => {
  const c = await cenario(), a = await abrirOS(c), b = await abrirOS(c, { lote_os_id: a.os_id });
  const r1 = await separar(c, a.id, 0);
  assert.equal(r1.contrato_saida.faltam_separar.length, 1);
  const r2 = await separar(c, b.id, 1);
  assert.equal(r2.contrato_saida.contrato.token, r1.contrato_saida.contrato.token);
  assert.equal(r2.contrato_saida.faltam_separar.length, 0);
  await assinar(c.env, r2.contrato_saida.contrato.token, ACEITE);
  for (const x of [a, b]) assert.equal((await sit(c, x.id)).situacao, 'assinado');
});

test('Trocou o cilindro depois de assinar: o contrato assinado sai de cena e nasce outro', async () => {
  const c = await cenario(), p = await abrirOS(c); await separar(c, p.id, 0);
  const s1 = await sit(c, p.id); await assinar(c.env, s1.contrato.token, ACEITE);
  const r = await separar(c, p.id, 1);
  assert.equal(r.contrato_saida.situacao, 'aguardando');
  assert.notEqual(r.contrato_saida.contrato.id, s1.contrato.id);
  assert.equal((await linha(c, `SELECT status FROM contratos WHERE id = ?`, s1.contrato.id)).status, 'cancelado');
  assert.equal((await linha(c, `SELECT situacao_com s FROM cilindros WHERE codigo = ?`, c.cods[0])).s, 'disponivel');
  await assert.rejects(() => Ops.concluirParada(c.env, c.us.gestao, p.id, { cilindro_entrega: c.cods[2], recebedor: 'M', assinatura: ASSINATURA }), /cilindro é outro/);
});

test('Mesmo cilindro em duas OS é barrado; cancelar a OS cancela o contrato e devolve o cilindro', async () => {
  const c = await cenario(), a = await abrirOS(c), b = await abrirOS(c, { pedido_gestor: '902' });
  const s = (await separar(c, a.id, 0)).contrato_saida;
  await assert.rejects(() => separar(c, b.id, 0), /não está cheio e disponível|já está separado/);
  await Ops.atualizarParada(c.env, c.us.gestao, a.id, { status: 'cancelado' });
  assert.equal((await linha(c, `SELECT status FROM contratos WHERE id = ?`, s.contrato.id)).status, 'cancelado');
  assert.equal((await separar(c, b.id, 0)).contrato_saida.situacao, 'aguardando');
});

test('Assinatura exige documento, desenho e o texto que está na tela', async () => {
  const c = await cenario(), p = await abrirOS(c), t = (await separar(c, p.id, 0)).contrato_saida.contrato.token;
  const texto = (await linha(c, `SELECT texto FROM contratos WHERE token = ?`, t)).texto;
  const bom = { ...ACEITE, documento: '52998224725', assinatura_img: ASSINATURA, versao: versao(texto) };
  await assert.rejects(() => Ctr.aceitarPublico(c.env, t, { ...bom, documento: '111' }, 'ip'), /CPF ou CNPJ/);
  await assert.rejects(() => Ctr.aceitarPublico(c.env, t, { ...bom, assinatura_img: null }, 'ip'), /dedo/);
  await assert.rejects(() => Ctr.aceitarPublico(c.env, t, { ...bom, aceite_entrega_tecnica: false }, 'ip'), /manual/);
  await separar(c, p.id, 1); // mudou depois que o cliente abriu a página
  await assert.rejects(() => Ctr.aceitarPublico(c.env, t, bom, 'ip'), /atualizado|encerrado/);
});

test('Assinatura não se altera nem se apaga, e adulterar o registro aparece', async () => {
  const c = await cenario(), p = await abrirOS(c), ct = (await separar(c, p.id, 0)).contrato_saida.contrato;
  await assinar(c.env, ct.token, ACEITE);
  assert.equal((await Ctr.conferirAssinaturas(c.env, ct.id))[0].integra, true);
  await assert.rejects(async () => c.env.DB.prepare(`UPDATE contrato_assinaturas SET nome = 'Outro'`).run(), /imutavel/);
  await assert.rejects(async () => c.env.DB.prepare(`DELETE FROM contrato_assinaturas`).run(), /imutavel/);
  await Ctr.renovar(c.env, c.us.gestao, ct.id, { dias: 5, motivo: 'Cliente pediu', valor_adicional: 50 });
  assert.equal((await linha(c, `SELECT assinado_em a FROM contratos WHERE id = ?`, ct.id)).a, null, 'cobrar a mais exige assinatura nova');
  assert.equal((await Ctr.conferirAssinaturas(c.env, ct.id))[0].integra, true, 'a primeira assinatura continua guardada');
});

test('Cliente sem CPF válido não abre OS de gás; envio pelo WhatsApp fica registrado', async () => {
  const c = await cenario(), p = await abrirOS(c), ct = (await separar(c, p.id, 0)).contrato_saida.contrato;
  await Ctr.enviar(c.env, c.us.vendas, ct.id, { canal: 'whatsapp' });
  assert.ok((await linha(c, `SELECT enviado_em e FROM contratos WHERE id = ?`, ct.id)).e);
  await c.env.DB.prepare(`UPDATE clientes SET documento = '1'`).run();
  await assert.rejects(() => abrirOS(c, { pedido_gestor: '903' }), /CPF\/CNPJ/);
});

test('Uber: sem prova de quem recebeu, fica pendente para a coordenação', async () => {
  const c = await cenario(), p = await abrirOS(c, { modalidade: 'uber_app' }); await separar(c, p.id, 0);
  await assinar(c.env, (await sit(c, p.id)).contrato.token, ACEITE);
  const r = await Ops.concluirParada(c.env, c.us.estoque, p.id, { entregador_app: 'João ABC1D23' });
  assert.equal(r.nota_status, 'pendente');
});

test('Minuta nova fica guardada para o advogado, sem valer até a gestão validar', async () => {
  const c = await cenario(), ms = (await Ctr.listarModelos(c.env)).filter((m) => m.tipo === 'cilindro');
  assert.equal(ms.length, 2); assert.equal(ms.find((m) => m.versao === 2).validado_juridico, 0);
  await Ctr.validarModeloJuridico(c.env, c.us.gestao, ms.find((m) => m.versao === 2).id);
  const p = await abrirOS(c), ct = (await separar(c, p.id, 0)).contrato_saida.contrato;
  const t = (await linha(c, `SELECT texto FROM contratos WHERE id = ?`, ct.id)).texto;
  assert.ok(t.includes('CNPJ 02.328.782/0001-18') && !/\{\w+\}/.test(t));
});

test('Provas da assinatura: local, envio e abertura entram no código, ficam fora da página pública e só a gestão consulta', async () => {
  const c = await cenario(), p = await abrirOS(c), ct = (await separar(c, p.id, 0)).contrato_saida.contrato;
  await Ctr.marcarAbertura(c.env, ct.token, 'ip', 'WhatsApp/2.23 A');
  assert.equal((await linha(c, `SELECT aberto_em a FROM contratos WHERE id = ?`, ct.id)).a, null, 'prévia do link não é o cliente abrindo');
  await Ctr.marcarAbertura(c.env, ct.token, 'ip', 'Mozilla/5.0 (iPhone)');
  await assinar(c.env, ct.token, { ...ACEITE, geo: { lat: -25.48, lng: -49.24, precisao: 12.4 } });
  const a = (await Ctr.evidencias(c.env, c.us.gestao, ct.id)).assinaturas[0];
  assert.equal(a.integra, true); assert.ok(a.evidencias.aberto_em);
  assert.deepEqual(a.evidencias.localizacao, { lat: -25.48, lng: -49.24, precisao_m: 12 });
  const html = await Ctr.paginaPublica(c.env, ct.token, 'https://x.test');
  assert.ok(!html.includes('-25.48') && html.includes('https://x.test/contrato/'));
  assert.ok(!JSON.stringify(await Ctr.detalhe(c.env, c.us.vendas, ct.id)).includes('-25.48'));
  await c.env.DB.prepare(`DROP TRIGGER ctr_ass_imut_upd`).run();
  await c.env.DB.prepare(`UPDATE contrato_assinaturas SET evidencias = replace(evidencias, '-25.48', '-23.55')`).run();
  assert.equal((await Ctr.conferirAssinaturas(c.env, ct.id))[0].integra, false, 'trocar o local aparece');
});

test('OS: a etapa e o responsável acompanham o pedido, e o atraso cobra quem está com a etapa parada', async () => {
  const { fichaOS, pedidosEmAndamento } = await import('../src/os.js');
  const c = await cenario(), p = await abrirOS(c), os = await linha(c, `SELECT os_id id FROM rotas_paradas WHERE id = ?`, p.id);
  const s = async () => (await fichaOS(c.env, os.id)).os.situacao;
  assert.equal((await s()).papel, 'estoque');
  await c.env.DB.prepare(`UPDATE ordens_servico SET aberta_em = '2026-01-05 12:00:00' WHERE id = ?`).bind(os.id).run();
  const atraso = async () => (await centralHoje(c.env, c.us.gestao)).itens.filter((i) => i.ref?.parada_id === p.id && ['os_atrasada', 'separar_cilindro'].includes(i.tipo));
  let a = await atraso();
  assert.equal(a.length, 1, 'uma linha só por pedido'); assert.equal(a[0].dono_papel, 'estoque');
  const ct = (await separar(c, p.id, 0)).contrato_saida.contrato;
  assert.equal((await s()).etapa, 'Aguardando assinatura'); assert.equal((await atraso())[0].dono_papel, 'vendas');
  await assinar(c.env, ct.token, ACEITE);
  assert.equal((await s()).etapa, 'Pronta para sair'); assert.equal((await atraso())[0].dono_papel, 'motorista');
  assert.equal((await pedidosEmAndamento(c.env)).itens.length, 1);
  assert.deepEqual((await fichaOS(c.env, os.id)).passos.map((x) => x.feito), [true, true, true, false, false]);
});
