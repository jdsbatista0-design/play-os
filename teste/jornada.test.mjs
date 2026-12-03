// Jornada completa pelo servidor de verdade (src/index.js) sobre SQLite real.
// Rode com: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { criarD1 } from './d1.mjs';
import { hashSenha } from '../src/acesso.js';
import { m3DaPressao } from '../src/regras.js';

const worker = (await import('../src/index.js')).default;
const DB = criarD1();
const env = { DB };

// ---------- relógio controlado (segunda, 30/11/2026, 10h em Brasília)
const BASE = Date.UTC(2026, 10, 30, 13, 0, 0);
let deslocamentoDias = 0;
const agoraReal = Date.now;
Date.now = () => BASE + deslocamentoDias * 86400000 + (agoraReal() % 1000);
const avancar = (dias) => { deslocamentoDias += dias; };

// ---------- banco como está em produção hoje (sistema antigo, esquema v13)
DB.sqlite.exec(`
CREATE TABLE meta (chave TEXT PRIMARY KEY, valor TEXT);
INSERT INTO meta VALUES ('versao','13');
CREATE TABLE parametros (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);
INSERT INTO parametros VALUES ('diaria','100'),('dias_livres','5'),('aviso_teste_dias','90'),('prefixo_cilindro','PB'),('olist_token','segredo'),
 ('termo_texto','TERMO DE RESPONSABILIDADE\nCliente: {cliente}\nCPF/CNPJ: {documento}\nPedido: {pedido}\nCilindro(s) {codigo} ({tipo}), entregue(s) em {entregue_em}.\n1. Devolver até {limite} ({dias_livres} dias contados da data da entrega).\n2. Diária de R$ {diaria} por cilindro após o prazo.');
CREATE TABLE usuarios (id INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT NOT NULL, email TEXT NOT NULL UNIQUE, senha_hash TEXT NOT NULL, sal TEXT NOT NULL,
  perfil TEXT NOT NULL CHECK (perfil IN ('gestao','vendas','operacao')), ativo INTEGER NOT NULL DEFAULT 1, criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  funcao TEXT NOT NULL DEFAULT 'gestao', convite TEXT, convite_expira TEXT);
CREATE TABLE sessoes (token TEXT PRIMARY KEY, usuario_id INTEGER NOT NULL REFERENCES usuarios(id), expira TEXT NOT NULL);
CREATE TABLE tentativas (email TEXT NOT NULL, quando TEXT NOT NULL);
CREATE TABLE auditoria (id INTEGER PRIMARY KEY AUTOINCREMENT, usuario_id INTEGER, acao TEXT NOT NULL, alvo TEXT, detalhe TEXT, em TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE clientes (id INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT NOT NULL, documento TEXT, telefone TEXT,
  tipo TEXT NOT NULL DEFAULT 'consumidor' CHECK (tipo IN ('decoradora','consumidor','revenda','empresa')), olist_id TEXT, criado_em TEXT NOT NULL DEFAULT (datetime('now')), tabela TEXT NOT NULL DEFAULT 'final');
CREATE UNIQUE INDEX clientes_olist ON clientes(olist_id);
CREATE TABLE cilindro_tipos (codigo TEXT PRIMARY KEY, nome TEXT NOT NULL, m3 REAL NOT NULL, ordem INTEGER NOT NULL, preco_final REAL, preco_especial REAL);
INSERT INTO cilindro_tipos VALUES ('K50','Kit 50',0.5,1,283.4,244.7),('G','G',1,2,514.7,425.6),('PC','PC',1.5,3,644.3,579.8),('PP','PP',2.2,4,747.8,697.4),
  ('Q','Q',2.8,5,952.6,887.3),('R','R',5.3,6,1749.77,1320.56),('T','T',7.8,7,2574.8,1944.8);
CREATE TABLE cilindros (id INTEGER PRIMARY KEY AUTOINCREMENT, codigo TEXT NOT NULL UNIQUE, tipo TEXT NOT NULL REFERENCES cilindro_tipos(codigo),
  propriedade TEXT NOT NULL DEFAULT 'play' CHECK (propriedade IN ('play','cliente','terceiro')), dono_cliente_id INTEGER REFERENCES clientes(id),
  numero_gravado TEXT, validade_teste TEXT, local TEXT NOT NULL DEFAULT 'loja' CHECK (local IN ('conferir','loja','cliente','manutencao','baixado')),
  gas TEXT NOT NULL DEFAULT 'vazio' CHECK (gas IN ('cheio','parcial','vazio')), cliente_id INTEGER REFERENCES clientes(id), obs TEXT,
  gestor_codigo TEXT, gestor_info TEXT, criado_em TEXT NOT NULL DEFAULT (datetime('now')), CHECK ((local = 'cliente') = (cliente_id IS NOT NULL)));
INSERT INTO cilindros (codigo, tipo, numero_gravado, local, gas, gestor_info) VALUES
  ('PB-0001','K50',NULL,'loja','vazio',NULL),
  ('PB-0002','T','12.791','conferir','vazio','cheio, parado +1 ano'),
  ('PB-0003','G','160.6825','conferir','vazio','saiu há até 60 dias'),
  ('PB-0004','G','160.6826','conferir','vazio','saiu há até 60 dias');
`);
for (const [nome, email, perfil, funcao] of [
  ['Jonathas', 'jow@play.test', 'gestao', 'gestao'],
  ['Álvaro', 'alvaro@play.test', 'operacao', 'estoque'],
  ['Wagner', 'wagner@play.test', 'operacao', 'entrega'],
  ['Karen', 'karen@play.test', 'vendas', 'vendas'],
  ['Josué', 'josue@play.test', 'operacao', 'montagem'],
]) {
  const h = await hashSenha('senha123');
  DB.sqlite.prepare('INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao) VALUES (?,?,?,?,?,?)').run(nome, email, h.hash, h.sal, perfil, funcao);
}

// ---------- chamadas HTTP
const ORIGEM = 'https://play-os.teste';
let maxConsultas = 0;
async function http(cookie, metodo, caminho, corpo) {
  const headers = { 'X-PB': '1' };
  if (cookie) headers.Cookie = cookie;
  if (corpo !== undefined) headers['Content-Type'] = 'application/json';
  DB.zerar();
  const r = await worker.fetch(new Request(ORIGEM + caminho, { method: metodo, headers, body: corpo !== undefined ? JSON.stringify(corpo) : undefined }), env);
  maxConsultas = Math.max(maxConsultas, DB.consultas);
  assert.ok(DB.consultas <= 45, `${metodo} ${caminho} fez ${DB.consultas} consultas ao banco (limite do plano gratuito: 50)`);
  const tipo = r.headers.get('Content-Type') || '';
  const dados = tipo.includes('json') ? await r.json() : await r.text();
  return { status: r.status, dados, headers: r.headers };
}
async function entrar(email) {
  const r = await http(null, 'POST', '/api/entrar', { email, senha: 'senha123' });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  return r.headers.get('Set-Cookie').split(';')[0];
}
const chave = () => `k${Math.random().toString(36).slice(2)}${Date.now()}`;
function ok(r) { assert.ok(r.status >= 200 && r.status < 300, `esperava sucesso, veio ${r.status}: ${JSON.stringify(r.dados)}`); return r.dados; }
function falha(r, status, re) {
  assert.equal(r.status, status, `esperava ${status}, veio ${r.status}: ${JSON.stringify(r.dados)}`);
  if (re) assert.match(r.dados.erro, re);
  return r.dados;
}
const perto = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b}`);

let jow, alvaro, wagner, karen;

test('migração: copia os cilindros antigos sem mexer nas tabelas velhas', async () => {
  jow = await entrar('jow@play.test');
  const frota = DB.sqlite.prepare('SELECT codigo, onde, dono, legado FROM frota ORDER BY codigo').all();
  assert.equal(frota.length, 4);
  assert.equal(frota[0].onde, 'play'); // estava "loja"
  assert.equal(frota[1].onde, 'conferir');
  assert.equal(frota[1].legado, 'cheio, parado +1 ano');
  assert.equal(DB.sqlite.prepare('SELECT count(*) n FROM cilindros').get().n, 4, 'tabela antiga continua lá');
  const cols = DB.sqlite.prepare('PRAGMA table_info(cilindro_tipos)').all().map((c) => c.name);
  assert.ok(cols.includes('pressao_cheio'));
  // roda de novo sem duplicar
  const { _reiniciar, garantirEsquema } = await import('../src/banco.js');
  DB.sqlite.prepare(`DELETE FROM meta WHERE chave = 'gas_versao'`).run();
  _reiniciar();
  await garantirEsquema(env);
  assert.equal(DB.sqlite.prepare('SELECT count(*) n FROM frota').get().n, 4);
});

test('acesso: cada função entra; montagem fica de fora; senha errada não entra', async () => {
  alvaro = await entrar('alvaro@play.test');
  wagner = await entrar('wagner@play.test');
  karen = await entrar('karen@play.test');
  falha(await http(null, 'POST', '/api/entrar', { email: 'josue@play.test', senha: 'senha123' }), 403, /só de cilindros e gás/);
  falha(await http(null, 'POST', '/api/entrar', { email: 'jow@play.test', senha: 'errada' }), 401);
  falha(await http(null, 'GET', '/api/hoje'), 401);
  const eu = ok(await http(alvaro, 'GET', '/api/eu'));
  assert.equal(eu.eu.funcao, 'estoque');
  assert.equal(eu.pode.gas, true);
  assert.equal(eu.pode.ajustes, false);
  assert.equal(eu.parametros.olist_token, undefined, 'o token do Olist nunca vai para a tela');
  // sem o cabeçalho anti-CSRF a gravação é recusada
  const r = await worker.fetch(new Request(`${ORIGEM}/api/clientes`, { method: 'POST', headers: { Cookie: alvaro, 'Content-Type': 'application/json' }, body: '{}' }), env);
  assert.equal(r.status, 403);
});

test('conferência: abertura do inventário com o manômetro', async () => {
  const hoje = ok(await http(alvaro, 'GET', '/api/hoje'));
  assert.equal(hoje.avisos.conferir, 3);
  const r = ok(await http(alvaro, 'POST', '/api/cilindros/12.791/conferir', { onde: 'play', pressao: '200', validade_teste: '2029-05-01', chave: chave() }));
  assert.equal(r.codigo, 'PB-0002');
  perto(r.m3, 7.8);
  ok(await http(alvaro, 'POST', '/api/cilindros/PB-0003/conferir', { onde: 'play', pressao: 0, validade_teste: '2028-01-01', chave: chave() }));
  falha(await http(alvaro, 'POST', '/api/cilindros/PB-0004/conferir', { onde: 'play', pressao: 2000, chave: chave() }), 400, /acima do normal/);
  // PB-0004 fica para registrar como "já estava com cliente"
  ok(await http(alvaro, 'POST', '/api/cilindros/PB-0001/conferir', { onde: 'play', pressao: 0, chave: chave() }));
  const lista = ok(await http(alvaro, 'GET', '/api/cilindros'));
  assert.equal(lista.find((c) => c.codigo === 'PB-0002').rotulo, 'Pronto (cheio)');
});

test('cadastro: dois G novos com teste em dia', async () => {
  const r = ok(await http(alvaro, 'POST', '/api/cilindros', { tipo: 'G', quantidade: 2, validade_teste: '2030-01-01', pressao: '0', chave: chave() }));
  assert.deepEqual(r.codigos, ['PB-0005', 'PB-0006']);
  falha(await http(karen, 'POST', '/api/cilindros', { tipo: 'G', quantidade: 1, chave: chave() }), 403);
});

let fonte1;
let fonte2;
test('gás: entrada do fornecedor com custo', async () => {
  const r = ok(await http(alvaro, 'POST', '/api/gas/recebimento', {
    fornecedor: 'Gases Sul', nota: '123', custo: '3120',
    itens: [{ codigo: '', tipo: 'T', pressao: '' }, { codigo: 'gs-77', tipo: 'T', pressao: '200' }], chave: chave(),
  }));
  perto(r.m3, 15.6);
  assert.equal(r.custo_m3, 200);
  [fonte1, fonte2] = r.codigos;
  assert.equal(fonte1, 'F-0001');
  assert.equal(fonte2, 'GS-77');
  falha(await http(wagner, 'POST', '/api/gas/recebimento', { fornecedor: 'X', itens: [{ tipo: 'T' }], chave: chave() }), 403);
  const g = ok(await http(alvaro, 'GET', '/api/gas'));
  perto(g.m3_total, 7.8 + 15.6);
});

test('envase: da fonte grande para os G, com a perda medida', async () => {
  falha(await http(alvaro, 'POST', '/api/gas/envase', { fontes: [{ codigo: fonte1, pressao_depois: 172 }], alvos: [{ codigo: fonte2 }], chave: chave() }), 409, /fornecedor/);
  falha(await http(alvaro, 'POST', '/api/gas/envase', {
    fontes: [{ codigo: fonte1, pressao_antes: 200, pressao_depois: 172 }],
    alvos: [{ codigo: 'PB-0005' }, { codigo: 'PB-0006' }, { codigo: 'PB-0003' }], chave: chave(),
  }), 409, /não fecham/);
  const r = ok(await http(alvaro, 'POST', '/api/gas/envase', {
    fontes: [{ codigo: fonte1, pressao_antes: 200, pressao_depois: 172 }, { codigo: fonte2, pressao_depois: 145 }],
    alvos: [{ codigo: 'PB-0005', pressao_depois: 200 }, { codigo: 'PB-0006' }, { codigo: 'PB-0003', pressao_depois: 200 }],
    chave: chave(),
  }));
  const esperadoFonte = 7.8 - m3DaPressao(172, 7.8, 200) + 7.8 - m3DaPressao(145, 7.8, 200);
  perto(r.m3_fontes, esperadoFonte, 0.002);
  perto(r.m3_cheios, 3, 0.002);
  assert.equal(r.cheios, 3);
  assert.ok(r.perda_m3 > -0.1 && r.perda_m3 < 0.1, `perda ${r.perda_m3}`);
  falha(await http(alvaro, 'POST', '/api/gas/envase', { fontes: [{ codigo: fonte1, pressao_antes: 100, pressao_depois: 150 }], alvos: [{ codigo: 'PB-0001' }], chave: chave() }), 400, /maior que antes/);
});

let cliente;
let saida;
test('cliente e pedido: vendas cria, entrega não separa', async () => {
  falha(await http(karen, 'POST', '/api/clientes', { nome: 'Maria Silva', documento: '111.111.111-11', telefone: '41999998888' }), 400, /CPF/);
  cliente = ok(await http(karen, 'POST', '/api/clientes', { nome: 'Maria Silva', documento: '529.982.247-25', telefone: '(41) 99999-8888', tipo: 'decoradora', endereco: 'Rua A, 10', bairro: 'Hauer', cidade: 'Curitiba' })).id;
  falha(await http(karen, 'POST', '/api/clientes', { nome: 'Outra', documento: '52998224725' }), 409, /já é do cliente/);
  saida = ok(await http(karen, 'POST', '/api/saidas', { cliente_id: cliente, modo: 'retirada', itens: [{ tipo: 'G', qtd: 2 }], chave: chave() })).id;
  const d = ok(await http(alvaro, 'GET', `/api/saidas/${saida}`));
  assert.equal(d.situacao, 'separar');
  assert.equal(d.itens.length, 2);
  falha(await http(wagner, 'POST', `/api/saidas/${saida}/separar`, { codigo: 'PB-0005', chave: chave() }), 403);
  const hoje = ok(await http(alvaro, 'GET', '/api/hoje'));
  assert.equal(hoje.separar.length, 1);
});

test('separação: só cilindro certo, cheio e livre', async () => {
  falha(await http(alvaro, 'POST', `/api/saidas/${saida}/separar`, { codigo: 'PB-0002', chave: chave() }), 409, /pede 2 G; PB-0002 é T/);
  falha(await http(alvaro, 'POST', `/api/saidas/${saida}/separar`, { codigo: fonte1, chave: chave() }), 409, /fornecedor/);
  falha(await http(alvaro, 'POST', `/api/saidas/${saida}/separar`, { codigo: 'PB-0004', chave: chave() }), 409, /não foi conferido/);
  const r1 = ok(await http(alvaro, 'POST', `/api/saidas/${saida}/separar`, { codigo: 'PB-0005', chave: chave() }));
  assert.equal(r1.faltam, 1);
  falha(await http(alvaro, 'POST', `/api/saidas/${saida}/separar`, { codigo: 'PB-0005', chave: chave() }), 409, /já está nesta saída/);
  ok(await http(alvaro, 'POST', `/api/saidas/${saida}/separar`, { codigo: 'PB-0006', chave: chave() }));
  const d = ok(await http(alvaro, 'GET', `/api/saidas/${saida}`));
  assert.equal(d.status, 'separada');
  assert.equal(d.situacao, 'sem_termo');
});

let token;
test('termo: sem aceite não sai; cliente aceita pelo link', async () => {
  falha(await http(alvaro, 'POST', `/api/saidas/${saida}/entregar`, { entrega_tecnica: true, chave: chave() }), 409, /aceitou o termo/);
  const t = ok(await http(alvaro, 'POST', `/api/saidas/${saida}/termo`, {}));
  assert.match(t.link, /\/t\/[a-f0-9]{32}$/);
  assert.match(decodeURIComponent(t.whatsapp), /wa\.me\/5541999998888/);
  token = t.link.split('/t/')[1];
  const pagina = await http(null, 'GET', `/t/${token}`);
  assert.equal(pagina.status, 200);
  assert.match(pagina.dados, /Maria Silva/);
  assert.match(pagina.dados, /PB-0005, PB-0006/);
  assert.match(pagina.dados, /07\/12\/2026/, 'limite previsto: 30/11 + 5 = sábado 05/12 → segunda 07/12');
  falha(await http(null, 'POST', `/t/${token}`, { nome: 'Maria Silva', documento: '123', aceito: true }), 400, /CPF ou CNPJ/);
  falha(await http(null, 'POST', `/t/${token}`, { nome: 'Maria', documento: '529.982.247-25', aceito: true }), 400, /nome completo/);
  ok(await http(null, 'POST', `/t/${token}`, { nome: 'Maria da Silva', documento: '52998224725', aceito: true }));
  const depois = await http(null, 'GET', `/t/${token}`);
  assert.match(depois.dados, /aceito eletronicamente/);
  falha(await http(null, 'GET', `/t/${'0'.repeat(32)}`), 404);
});

test('entrega: precisa da entrega técnica; prazo com a regra do fim de semana', async () => {
  falha(await http(wagner, 'POST', `/api/saidas/${saida}/entregar`, { chave: chave() }), 400, /entrega técnica/);
  const r = ok(await http(wagner, 'POST', `/api/saidas/${saida}/entregar`, { entrega_tecnica: true, chave: chave() }));
  assert.equal(r.limite, '2026-12-07');
  const c = ok(await http(alvaro, 'GET', '/api/cilindros/PB-0005'));
  assert.equal(c.cilindro.onde, 'cliente');
  assert.equal(c.cilindro.cliente_nome, 'Maria Silva');
});

test('atraso, renovação (sem apagar diária vencida) e limite de renovações do operador', async () => {
  avancar(9); // quarta 09/12: 2 dias de atraso
  let d = ok(await http(alvaro, 'GET', `/api/saidas/${saida}`));
  assert.equal(d.situacao, 'atrasada');
  assert.equal(d.conta.diasAtrasoMax, 2);
  assert.equal(d.conta.saldo, 400); // 2 dias × 2 cilindros × R$ 100
  assert.ok(d.mensagens.cobranca.includes('wa.me'));
  const hoje = ok(await http(alvaro, 'GET', '/api/hoje'));
  assert.equal(hoje.atrasadas.length, 1);
  assert.equal(hoje.cartoes.atrasados, 2);
  falha(await http(alvaro, 'POST', `/api/saidas/${saida}/renovar`, { dias: 3, chave: chave() }), 400, /motivo/);
  const r = ok(await http(alvaro, 'POST', `/api/saidas/${saida}/renovar`, { dias: 3, motivo: 'festa adiada', chave: chave() }));
  assert.equal(r.novo_limite, '2026-12-14'); // 09 + 3 = sábado 12 → segunda 14
  d = ok(await http(alvaro, 'GET', `/api/saidas/${saida}`));
  assert.equal(d.conta.saldo, 400, 'renovar não apaga o que já venceu');
  assert.equal(d.situacao, 'no_prazo');
  ok(await http(alvaro, 'POST', `/api/saidas/${saida}/renovar`, { dias: 1, motivo: 'pediu mais um dia', valor: '50', chave: chave() }));
  falha(await http(alvaro, 'POST', `/api/saidas/${saida}/renovar`, { dias: 1, motivo: 'de novo', chave: chave() }), 403, /só a gestão/);
  ok(await http(jow, 'POST', `/api/saidas/${saida}/renovar`, { dias: 1, motivo: 'liberado pela gestão', chave: chave() }));
  d = ok(await http(alvaro, 'GET', `/api/saidas/${saida}`));
  assert.equal(d.conta.limite, '2026-12-16');
  assert.equal(d.conta.saldo, 450); // + R$ 50 da renovação cobrada
});

test('retorno: mede o gás que voltou; cobra, paga, desconta e encerra', async () => {
  avancar(8); // quinta 17/12: 1 dia de atraso de novo
  falha(await http(alvaro, 'POST', '/api/retorno', { codigo: 'PB-0002', pressao: 10, chave: chave() }), 409, /não está com nenhum cliente/);
  const r1 = ok(await http(wagner, 'POST', '/api/retorno', { codigo: 'PB-0005', pressao: '50', chave: chave() }));
  assert.equal(r1.nivel, 'parcial');
  perto(r1.m3_volta, m3DaPressao(50, 1, 200), 0.001);
  assert.equal(r1.restantes, 1);
  avancar(1); // sexta 18/12
  const r2 = ok(await http(alvaro, 'POST', '/api/retorno', { codigo: 'PB-0006', pressao: 0, chave: chave() }));
  assert.equal(r2.restantes, 0);
  assert.equal(r2.encerrada, false);
  let d = ok(await http(alvaro, 'GET', `/api/saidas/${saida}`));
  // 400 (atraso antes da renovação) + 100 (PB-0005: 1 dia) + 200 (PB-0006: 2 dias) + 50 (renovação cobrada)
  assert.equal(d.conta.saldo, 750);
  assert.equal(d.situacao, 'cobrar');
  const k = chave();
  ok(await http(alvaro, 'POST', `/api/saidas/${saida}/pagamento`, { valor: '500', forma: 'pix', chave: k }));
  falha(await http(alvaro, 'POST', `/api/saidas/${saida}/pagamento`, { valor: '500', forma: 'pix', chave: k }), 409, /clique duplo/);
  falha(await http(alvaro, 'POST', `/api/saidas/${saida}/pagamento`, { valor: '900', forma: 'pix', chave: chave() }), 400, /saldo/);
  falha(await http(alvaro, 'POST', `/api/saidas/${saida}/desconto`, { valor: '250', motivo: 'cliente antigo', chave: chave() }), 403);
  const fim = ok(await http(jow, 'POST', `/api/saidas/${saida}/desconto`, { valor: '250', motivo: 'cliente antigo', chave: chave() }));
  assert.equal(fim.encerrada, true);
  d = ok(await http(alvaro, 'GET', `/api/saidas/${saida}`));
  assert.equal(d.status, 'encerrada');
  assert.equal(d.conta.saldo, 0);
});

test('cilindro que já estava com cliente antes do sistema', async () => {
  const s = ok(await http(alvaro, 'POST', '/api/saidas/anterior', { cliente_id: cliente, codigos: ['PB-0004'], chave: chave() })).id;
  const d = ok(await http(alvaro, 'GET', `/api/saidas/${s}`));
  assert.equal(d.status, 'na_rua');
  assert.equal(d.situacao, 'no_prazo');
  assert.equal(d.aceite_em, null);
  const t = ok(await http(alvaro, 'POST', `/api/saidas/${s}/termo`, {}));
  assert.ok(t.link);
  const r = ok(await http(alvaro, 'POST', '/api/retorno', { codigo: 'PB-0004', pressao: 20, chave: chave() }));
  assert.equal(r.encerrada, true);
  const ev = DB.sqlite.prepare(`SELECT tipo FROM eventos WHERE cilindro_id = (SELECT id FROM frota WHERE codigo = 'PB-0004') ORDER BY id DESC LIMIT 1`).get();
  assert.equal(ev.tipo, 'retorno_anterior');
});

test('não devolvido: gestão lança a indenização e o cilindro sai da frota', async () => {
  const s = ok(await http(alvaro, 'POST', '/api/saidas', { cliente_id: cliente, modo: 'entrega', endereco: 'Rua B, 20', itens: [{ tipo: 'G', qtd: 1 }], chave: chave() })).id;
  ok(await http(alvaro, 'POST', `/api/saidas/${s}/separar`, { codigo: 'PB-0003', chave: chave() }));
  ok(await http(wagner, 'POST', `/api/saidas/${s}/papel`, { nome: 'Maria da Silva', documento: '529.982.247-25' }));
  ok(await http(wagner, 'POST', `/api/saidas/${s}/entregar`, { entrega_tecnica: true, chave: chave() }));
  const d = ok(await http(jow, 'GET', `/api/saidas/${s}`));
  falha(await http(alvaro, 'POST', `/api/saidas/${s}/nao-devolvido`, { item_id: d.itens[0].id, chave: chave() }), 403);
  const r = ok(await http(jow, 'POST', `/api/saidas/${s}/nao-devolvido`, { item_id: d.itens[0].id, chave: chave() }));
  assert.equal(r.indenizacao, 2000);
  const c = ok(await http(jow, 'GET', '/api/cilindros/PB-0003'));
  assert.equal(c.cilindro.onde, 'fora');
  const d2 = ok(await http(jow, 'GET', `/api/saidas/${s}`));
  assert.equal(d2.conta.saldo, 2000);
  assert.equal(d2.situacao, 'cobrar');
});

test('remessa ao fornecedor: o gás que sobra dentro é resíduo', async () => {
  const r = ok(await http(alvaro, 'POST', '/api/gas/remessa', { fornecedor: 'Gases Sul', itens: [{ codigo: fonte1, pressao: 172 }, { codigo: fonte2, pressao: 145 }], chave: chave() }));
  perto(r.residuo_m3, m3DaPressao(172, 7.8, 200) + m3DaPressao(145, 7.8, 200), 0.002);
  const c = ok(await http(alvaro, 'GET', `/api/cilindros/${fonte1}`));
  assert.equal(c.cilindro.onde, 'fora');
  falha(await http(alvaro, 'POST', '/api/gas/remessa', { fornecedor: 'Gases Sul', itens: [{ codigo: fonte1, pressao: 0 }], chave: chave() }), 409, /não está na Play/);
});

test('indicadores: o balanço do gás fecha e a frota bate', async () => {
  const ind = ok(await http(jow, 'GET', '/api/indicadores?de=2026-11-01&ate=2026-12-31'));
  const g = ind.gas;
  const soma = g.balanco.reduce((s, x) => s + x.m3, 0);
  perto(g.estoque_inicio + soma, g.estoque_fim, 0.005);
  perto(g.comprado_m3, 15.6);
  perto(g.entregue_m3, 3, 0.001); // 2 G da Maria + 1 G que não voltou
  perto(g.voltou_m3, m3DaPressao(50, 1, 200), 0.001);
  assert.equal(g.custo_m3, 200);
  assert.ok(g.perda_total_m3 > 11, 'resíduo devolvido entra como perda');
  assert.ok(g.perda_total_rs > 0);
  assert.equal(ind.prazos.recebido, 500);
  assert.equal(ind.prazos.descontos, 250);
  assert.equal(ind.prazos.indenizacoes, 2000);
  assert.equal(ind.prazos.renovacoes, 3);
  assert.equal(ind.frota.fora, 1);
  falha(await http(alvaro, 'GET', '/api/usuarios'), 403);
  falha(await http(karen, 'GET', '/api/indicadores'), 403);
  ok(await http(wagner, 'GET', '/api/hoje'));
  ok(await http(karen, 'GET', '/api/hoje'));
});

test('ajustes: gestão muda prazo e tamanhos; QR leva à ficha; convite cria acesso', async () => {
  falha(await http(alvaro, 'POST', '/api/parametros', { diaria: '80' }), 403);
  ok(await http(jow, 'POST', '/api/parametros', { diaria: '80', fim_de_semana_segunda: 'sim' }));
  const p = ok(await http(alvaro, 'GET', '/api/eu'));
  assert.equal(p.parametros.diaria, '80');
  ok(await http(jow, 'POST', '/api/tipos', { codigo: 'F9', nome: 'Fornecedor 9 m³', m3: '9', pressao_cheio: '200' }));
  const r = await worker.fetch(new Request(`${ORIGEM}/c/pb-0002`), env);
  assert.equal(r.status, 302);
  assert.match(r.headers.get('Location'), /#\/cil\/PB-0002$/);
  const conv = ok(await http(jow, 'POST', '/api/usuarios/convite', { nome: 'Novo Operador', funcao: 'estoque' }));
  const pg = await http(null, 'GET', `/convite/${conv.convite}`);
  assert.match(pg.dados, /Novo Operador/);
  const ac = await http(null, 'POST', `/convite/${conv.convite}`, { email: 'novo@play.test', senha: 'abc12345', senha2: 'abc12345' });
  assert.equal(ac.status, 200);
  assert.match(ac.headers.get('Set-Cookie'), /pbos=/);
  const us = ok(await http(jow, 'GET', '/api/usuarios'));
  assert.equal(us.find((x) => x.nome === 'Josué').tem_acesso, false);
});

test('nenhuma requisição passou de 45 consultas ao banco', () => {
  assert.ok(maxConsultas <= 45, `máximo: ${maxConsultas}`);
  console.log(`máximo de consultas numa requisição: ${maxConsultas}`);
});
