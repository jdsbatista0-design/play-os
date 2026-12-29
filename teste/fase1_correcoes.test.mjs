// Fase 1 da reestruturação (29/12/2026): defeitos confirmados na auditoria e travas de preço, custo e pagamento.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { prepararEquipe, ENDERECO, importarWorker } from './_ambiente.mjs';
const { sanitizarCustosHttp } = await importarWorker();
import { permissoesEfetivas, pode } from '../src/acesso.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Ctr from '../src/contratos.js';
import * as Cat from '../src/catalogo.js';
import * as Cil from '../src/cilindros.js';
import * as Usr from '../src/usuarios.js';

const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');
const decorSrc = fs.readFileSync(new URL('../src/decoracao.js', import.meta.url), 'utf8');
const indexSrc = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');

test('Aprovação do orçamento pelo cliente envia o cabeçalho que o servidor exige (antes: 403 sempre)', () => {
  assert.ok(decorSrc.includes("'X-PB':'1'"));
  assert.ok(!decorSrc.includes('X-Play-OS'));
  assert.ok(indexSrc.includes("req.headers.get('X-PB') !== '1'"));
});

test('Contrato: enviar grava enviado_via (coluna existe) e excluir é cancelamento sem apagar o histórico', async () => {
  const { env, jow, karen } = await prepararEquipe();
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente Contrato', documento: '529.982.247-25', whatsapp: '41999990001', ...ENDERECO });
  const r = await Ctr.criar(env, karen, { tipo: 'cilindro', cliente_id: cli.id });
  await Ctr.enviar(env, karen, r.contrato.id, { canal: 'whatsapp' });
  const enviado = await env.DB.prepare(`SELECT enviado_via, enviado_em FROM contratos WHERE id = ?`).bind(r.contrato.id).first();
  assert.equal(enviado.enviado_via, 'whatsapp');
  assert.ok(enviado.enviado_em);
  await Ctr.excluir(env, karen, r.contrato.id);
  const depois = await env.DB.prepare(`SELECT status, arquivado_motivo FROM contratos WHERE id = ?`).bind(r.contrato.id).first();
  assert.equal(depois.status, 'cancelado', 'o registro continua no banco');
  const ev = await env.DB.prepare(`SELECT COUNT(*) n FROM contrato_eventos WHERE contrato_id = ?`).bind(r.contrato.id).first('n');
  assert.ok(ev >= 2, 'eventos do contrato preservados');
  assert.ok(indexSrc.includes("['DELETE', /^\\/api\\/contratos\\/(\\d+)$/"), 'rota DELETE existe');
});

test('Contrato: vendedora não altera diária, valores nem texto; diária vem do Pricing (R$ 100)', async () => {
  const { env, jow, karen } = await prepararEquipe();
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente Diária', documento: '111.444.777-35', whatsapp: '41999990002', ...ENDERECO });
  await assert.rejects(() => Ctr.criar(env, karen, { tipo: 'cilindro', cliente_id: cli.id, diaria_atraso: 10 }), /modelo aprovado/);
  await assert.rejects(() => Ctr.criar(env, karen, { tipo: 'contrato_mae', cliente_id: cli.id, texto: 'Texto livre sem multa' }), /modelo aprovado/);
  const r = await Ctr.criar(env, karen, { tipo: 'contrato_mae', cliente_id: cli.id });
  assert.equal(Number(r.contrato.diaria_atraso), 100);
  const g = await Ctr.criar(env, jow, { tipo: 'cilindro', cliente_id: cli.id, diaria_atraso: 50 });
  assert.equal(Number(g.contrato.diaria_atraso), 50, 'gestão negocia condição diferente');
  const neg = await env.DB.prepare(`SELECT COUNT(*) n FROM auditoria WHERE acao = 'acesso_negado' AND alvo = 'contrato_novo'`).first('n');
  assert.equal(neg, 2);
});

test('Diária no Pricing: gestão altera; contrato já criado guarda o valor antigo', async () => {
  const { env, jow, karen } = await prepararEquipe();
  const cli = await Cli.salvarClienteCustodia(env, jow, null, { nome: 'Cliente Antigo', documento: '935.411.347-80', whatsapp: '41999990003', ...ENDERECO });
  const antigo = await Ctr.criar(env, jow, { tipo: 'cilindro', cliente_id: cli.id });
  await assert.rejects(() => Cat.salvarParametrosPricing(env, karen, { diaria: 10 }), /gestão/);
  await Cat.salvarParametrosPricing(env, jow, { diaria: 120, dias_livres: 5 });
  const novo = await Ctr.criar(env, jow, { tipo: 'cilindro', cliente_id: cli.id });
  assert.equal(Number(novo.contrato.diaria_atraso), 120);
  const velho = await env.DB.prepare(`SELECT diaria_atraso FROM contratos WHERE id = ?`).bind(antigo.contrato.id).first('diaria_atraso');
  assert.equal(Number(velho), 100, 'nunca altera retroativamente');
  const dados = await Cat.listarPricing(env, jow, new URLSearchParams());
  assert.equal(dados.diaria_cilindro, 120);
  assert.ok(html.includes('id="pr-param-diaria"'), 'campo da diária na Central de Pricing');
});

test('Custos não saem da API para quem não é gestão (custo_pacote vazava)', () => {
  const dado = { itens: [{ codigo: 'X', preco_ar: 2, custo_pacote: 30, custo_unit: 0.3, custo_previsto: 5, margem_pct: 40 }] };
  const karen = { id: 2, funcao: 'vendas', perfil: 'operacao', gestao: false, permissoes_efetivas: permissoesEfetivas('vendas', 'operacao') };
  const limpo = sanitizarCustosHttp(karen, '/api/pricing/X/produtos', dado);
  assert.deepEqual(Object.keys(limpo.itens[0]), ['codigo', 'preco_ar']);
  const jow = { id: 1, funcao: 'gestao', perfil: 'gestao', gestao: true };
  assert.equal(sanitizarCustosHttp(jow, '/api/pricing/X/produtos', dado).itens[0].custo_pacote, 30);
});

test('Preço do catálogo só muda pelo Pricing: estoque edita foto e ficha, mas não preço', async () => {
  const { env, jow, alvaro } = await prepararEquipe();
  const lista = await Cat.listarProdutos(env, jow, new URLSearchParams('limite=1'));
  const p = (lista.itens || lista.produtos || [])[0];
  assert.ok(p, 'catálogo populado');
  await Cat.salvarProduto(env, alvaro, p.id, { foto_url: '/catalogo/prod/x.jpg', preco_ar_override: p.preco_ar_override ?? '' });
  await assert.rejects(() => Cat.salvarProduto(env, alvaro, p.id, { preco_ar_override: 999 }), /Central de Pricing/);
  await Cat.salvarProduto(env, jow, p.id, { preco_ar_override: 9.9 });
  const neg = await env.DB.prepare(`SELECT COUNT(*) n FROM auditoria WHERE acao = 'acesso_negado' AND detalhe LIKE '%preço%'`).first('n');
  assert.equal(neg, 1);
});

test('Diária paga: coordenação e vendas cobram, só financeiro ou gestão confirma pagamento', async () => {
  const { alzira, karen, fin, jow } = await prepararEquipe();
  assert.equal(pode(fin, 'confirmar_pagamento'), true);
  assert.equal(pode(jow, 'confirmar_pagamento'), true);
  assert.equal(pode(alzira, 'confirmar_pagamento'), false);
  assert.equal(pode(karen, 'confirmar_pagamento'), false);
});

test('Funções acumuladas: gestão autoriza, auditoria registra, permissões somam e só no servidor', async () => {
  const { env, jow, alzira, alvaro } = await prepararEquipe();
  await assert.rejects(() => Usr.salvarFuncoesExtras(env, alzira, alvaro.id, { funcoes: ['vendas'] }), /gestão/);
  await assert.rejects(() => Usr.salvarFuncoesExtras(env, jow, alvaro.id, { funcoes: ['gestao'] }), /inválida/);
  const r = await Usr.salvarFuncoesExtras(env, jow, alvaro.id, { funcoes: ['vendas', 'estoque'], motivo: 'Cobre o balcão no sábado' });
  assert.deepEqual(r.funcoes_extra, ['vendas'], 'a função principal não se repete');
  const row = await env.DB.prepare(`SELECT funcao, funcoes_extra FROM usuarios WHERE id = ?`).bind(alvaro.id).first();
  const perms = permissoesEfetivas(row.funcao, 'operacao', null, row.funcoes_extra);
  assert.ok(perms.includes('estoque_materiais') && perms.includes('vendas_criar'));
  assert.ok(!perms.includes('pricing') && !perms.includes('ver_custos'), 'acumular nunca dá permissão de gestão');
  const aud = await env.DB.prepare(`SELECT estado_antes, estado_depois FROM auditoria WHERE acao = 'usuario_funcoes_extra'`).first();
  assert.ok(aud && aud.estado_depois.includes('vendas'));
});

test('Fase 1 · prorrogação conta do prazo ajustado (fim de semana → segunda) e comodato bate com o contrato', async () => {
  const { prazoComodato, prorrogacaoComodato, incrementoAtePrazo } = await import('../src/regras.js');
  // Entrega seg 07/12 + 5 dias = sáb 12/12 → prazo seg 14/12
  const k = { entregue_em: '2026-12-07', dias_livres: 5, prorrogacao_dias: 0 };
  assert.equal(prazoComodato(k), '2026-12-14');
  // +1 dia: terça 15/12 (antes do conserto ficava na mesma segunda 14/12)
  const p1 = prorrogacaoComodato(k, 1);
  assert.equal(p1.novoLimite, '2026-12-15');
  assert.equal(prazoComodato({ ...k, prorrogacao_dias: p1.incremento }), '2026-12-15');
  // +2 dias: quarta 16/12
  const p2 = prorrogacaoComodato(k, 2);
  assert.equal(prazoComodato({ ...k, prorrogacao_dias: p2.incremento }), '2026-12-16');
  // Duas prorrogações seguidas de +1 a partir de sexta: sex 11 → seg 14 → ter 15 (a 2ª sempre estende)
  const k2 = { entregue_em: '2026-12-06', dias_livres: 5, prorrogacao_dias: 0 };
  assert.equal(prazoComodato(k2), '2026-12-11');
  const a = prorrogacaoComodato(k2, 1);
  assert.equal(a.novoLimite, '2026-12-14');
  const k2b = { ...k2, prorrogacao_dias: a.incremento };
  const b = prorrogacaoComodato(k2b, 1);
  assert.equal(b.novoLimite, '2026-12-15');
  assert.equal(prazoComodato({ ...k2b, prorrogacao_dias: k2b.prorrogacao_dias + b.incremento }), '2026-12-15');
  // Sincronizar com o contrato: incremento até a data do contrato; nunca encurta
  assert.equal(incrementoAtePrazo(k, '2026-12-15'), 3);
  assert.equal(incrementoAtePrazo({ ...k, prorrogacao_dias: 9 }, '2026-12-15'), 0);
});

test('Fase 1 · editar capacidade sem mandar preço não apaga a tabela Final/Especial do gás', async () => {
  const { prepararEquipe } = await import('./_ambiente.mjs');
  const Cil = await import('../src/cilindros.js');
  const { env, jow } = await prepararEquipe();
  await Cil.salvarCapacidade(env, jow, { codigo: 'ZZ', nome: 'Teste', m3: 2, preco_final: 900, preco_especial: 800 });
  await Cil.salvarCapacidade(env, jow, { codigo: 'ZZ', nome: 'Teste renomeado', m3: 2, bar_cheio: 150 });
  const t = await env.DB.prepare(`SELECT * FROM cilindro_tipos WHERE codigo = 'ZZ'`).first();
  assert.equal(t.nome, 'Teste renomeado');
  assert.equal(t.preco_final, 900);
  assert.equal(t.preco_especial, 800);
});

test('Fase 1 · montagem, personalização e motorista não leem clientes nem contratos pela API', async () => {
  const W = await importarWorker();
  const { hashSenha, entrar, cookieSessao } = await import('../src/acesso.js');
  const { env } = await prepararEquipe();
  const { hash, sal } = await hashSenha('teste1234');
  const ck = {};
  for (const [slug, funcao, perfil] of [['mont', 'montagem', 'operacao'], ['pers', 'personalizacao', 'operacao'], ['mot', 'motorista', 'operacao'], ['vend', 'vendas', 'operacao'], ['est', 'estoque', 'operacao']]) {
    await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, funcao, perfil, ativo) VALUES (?,?,?,?,?,?,1)`).bind(slug, `${slug}@t.local`, hash, sal, funcao, perfil).run();
    ck[slug] = cookieSessao((await entrar(env, `${slug}@t.local`, 'teste1234', '127.0.0.1')).token, new Request('https://play-os.test/')).split(';')[0];
  }
  const get = (path, c) => W.default.fetch(new Request(`https://play-os.test${path}`, { headers: { cookie: c } }), env, {});
  for (const rota of ['/api/clientes-custodia', '/api/contratos', '/api/contratos/modelos', '/api/prorrogacoes']) {
    for (const slug of ['mont', 'pers', 'mot']) {
      assert.equal((await get(rota, ck[slug])).status, 403, `${slug} não pode ler ${rota}`);
    }
    for (const slug of ['vend', 'est']) {
      assert.equal((await get(rota, ck[slug])).status, 200, `${slug} continua lendo ${rota}`);
    }
  }
  const neg = await env.DB.prepare(`SELECT count(*) n FROM auditoria WHERE acao = 'acesso_negado'`).first('n');
  assert.ok(neg >= 12, 'Cada tentativa negada fica registrada');
});
