// Gerador de banco local de demonstração com 30 dias de operação fictícia (Seção 6 — 06/12/2026).
// NUNCA conecta na produção nem usa dados reais de clientes.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { hojeBR, somarDias } from '../src/regras.js';
import * as Cli from '../src/clientes_custodia.js';
import * as Cil from '../src/cilindros.js';
import * as Ctr from '../src/contratos.js';
import { assinar } from '../teste/apoio/contrato.mjs';
import * as Ops from '../src/operacoes.js';
import * as OS from '../src/os.js';
import * as Decor from '../src/decoracao.js';
import * as Cat from '../src/catalogo.js';
import { permissoesEfetivas, hashSenha } from '../src/acesso.js';

export function abrirEnvSqlite(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const raw = new DatabaseSync(dbPath);
  const wrap = (sql, binds = []) => ({
    _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind(...args) { return wrap(sql, args); },
    async first(col) {
      const r = raw.prepare(sql).get(...binds);
      if (!r) return null;
      return col ? r[col] : r;
    },
    async all() { return { results: raw.prepare(sql).all(...binds) }; },
    async run() {
      const i = raw.prepare(sql).run(...binds);
      return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } };
    },
  });
  return {
    raw,
    DB: {
      prepare(sql) { return wrap(sql, []); },
      async batch(stmts) {
        const out = [];
        for (const s of stmts) out.push(s._isQuery ? await s.all() : await s.run());
        return out;
      },
    },
  };
}

function cpfFicticio(n) {
  const base = String(900000000 + (n % 89999999)).padStart(9, '0').split('').map(Number);
  let s = 0;
  for (let i = 0; i < 9; i++) s += base[i] * (10 - i);
  const d1 = (s * 10) % 11 === 10 ? 0 : (s * 10) % 11;
  base.push(d1);
  s = 0;
  for (let i = 0; i < 10; i++) s += base[i] * (11 - i);
  const d2 = (s * 10) % 11 === 10 ? 0 : (s * 10) % 11;
  base.push(d2);
  return base.join('');
}

function tsSql(dataIso, horaUtc = '14:00:00') {
  return `${dataIso} ${horaUtc}`;
}

export async function gerarDemo30Dias(dbPath = path.resolve('.wrangler/demo-30d.sqlite')) {
  if (dbPath !== ':memory:' && fs.existsSync(dbPath)) {
    fs.unlinkSync(dbPath);
  }
  const env = abrirEnvSqlite(dbPath);
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();

  const hoje = hojeBR();
  const dia = (delta) => somarDias(hoje, delta);

  // 1) Equipe fictícia (senha padrão: demo1234)
  const equipeDef = [
    { nome: 'Jow (Demo)', email: 'jow@demo.local', perfil: 'gestao', funcao: 'gestao' },
    { nome: 'Estoque (Demo)', email: 'alvaro@demo.local', perfil: 'operacao', funcao: 'estoque' },
    { nome: 'Motorista (Demo)', email: 'wagner@demo.local', perfil: 'operacao', funcao: 'motorista' },
    { nome: 'Adm / Cobrança (Demo)', email: 'alzira@demo.local', perfil: 'operacao', funcao: 'coordenacao' },
    { nome: 'Financeiro (Demo)', email: 'financeiro@demo.local', perfil: 'operacao', funcao: 'financeiro' },
    { nome: 'Vendas (Demo)', email: 'karen@demo.local', perfil: 'operacao', funcao: 'vendas' },
    { nome: 'Montagem (Demo)', email: 'montagem@demo.local', perfil: 'operacao', funcao: 'montagem' },
    { nome: 'Personalização (Demo)', email: 'pers@demo.local', perfil: 'operacao', funcao: 'personalizacao' },
  ];
  const U = {};
  for (const m of equipeDef) {
    const { hash, sal } = await hashSenha('demo1234');
    const r = await env.DB.prepare(`
      INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo)
      VALUES (?,?,?,?,?,?,1)
    `).bind(m.nome, m.email, hash, sal, m.perfil, m.funcao).run();
    const id = r.meta.last_row_id;
    U[m.funcao] = {
      id, nome: m.nome, email: m.email, perfil: m.perfil, funcao: m.funcao,
      gestao: m.perfil === 'gestao',
      permissoes_efetivas: permissoesEfetivas(m.funcao, m.perfil, null),
    };
  }
  const { gestao: jow, estoque: alvaro, motorista: wagner, coordenacao: alzira, vendas: karen, financeiro: fin } = U;

  // 2) 14 clientes claramente fictícios com contrato-mãe assinado (exceto 1 sem assinatura para testar alerta)
  const nomesClientes = [
    ['Buffet Estrela Demo Ltda', 'Batel', 'Avenida do Batel', '1230', '80420-090'],
    ['Decoradora Arco-Íris Demo', 'Água Verde', 'Avenida República Argentina', '1505', '80620-010'],
    ['Eventos Pinheiros Demo', 'Bigorrilho', 'Rua Padre Anchieta', '2050', '80730-000'],
    ['Casa de Festas Sol Demo', 'Cabral', 'Avenida Paraná', '650', '80035-130'],
    ['Espaço Kids Alegria Demo', 'Juvevê', 'Rua Augusto Stresser', '890', '80030-340'],
    ['Ateliê Balões Curitiba Demo', 'Mercês', 'Rua Manoel Ribas', '1120', '80810-000'],
    ['Lojista Centro Festas Demo', 'Centro', 'Rua XV de Novembro', '620', '80020-310'],
    ['Studio Cenografia Demo', 'Batel', 'Avenida Vicente Machado', '1420', '80420-011'],
    ['Salão Jardim Real Demo', 'Santa Felicidade', 'Avenida Manoel Ribas', '5480', '82020-000'],
    ['Buffet Infantil Nuvem Demo', 'Portão', 'Avenida Presidente Kennedy', '3120', '80610-010'],
    ['Produtora Palco Sul Demo', 'Rebouças', 'Avenida Sete de Setembro', '2775', '80230-010'],
    ['Floricultura & Balões Demo', 'Batel', 'Rua Coronel Dulcídio', '510', '80420-170'],
    ['Cliente Festa Ana Demo', 'Bacacheri', 'Avenida Prefeito Erasto Gaertner', '940', '82510-160'],
    ['Cliente Evento Pedro Demo', 'Ecoville', 'Rua Professor Pedro Viriato Parigot de Souza', '2850', '81200-100'],
  ];
  const clientes = [];
  for (let i = 0; i < nomesClientes.length; i++) {
    const [nome, bairro, rua, numero, cep] = nomesClientes[i];
    const cli = await Cli.salvarClienteCustodia(env, jow, null, {
      nome,
      documento: cpfFicticio(100 + i),
      whatsapp: `4190000${String(1000 + i)}`,
      rua,
      numero,
      cep,
      bairro,
      cidade: 'Curitiba',
      estado: 'PR',
      pais: 'Brasil',
    });
    const ctr = await Ctr.criar(env, alzira, {
      tipo: 'contrato_mae',
      contrato_mae: 1,
      cliente_id: cli.id,
      cliente_nome: nome,
    });
    if (i !== 13) {
      await assinar(env, ctr.contrato.token, {
        nome, aceito: true, aceite_entrega_tecnica: true,
      }, '127.0.0.1', 'DemoSeed');
    }
    clientes.push({ ...cli, nome, contrato_id: ctr.contrato.id });
  }

  // 3) Frota fictícia (28 cilindros; K25 ficará com 0 cheios após venda para acionar "Em falta")
  const frota = {};
  const criarLote = async (tipo, qtd, cond = 'cheio') => {
    const r = await Cil.criar(env, jow, {
      tipo, quantidade: qtd, condicao_op: cond,
      validade_teste: '2030-06-01',
      motivo: cond === 'cheio' ? 'Saldo inicial da demonstração' : undefined,
    });
    frota[tipo] = (frota[tipo] || []).concat(r.criados);
  };
  await criarLote('T', 8, 'cheio');
  await criarLote('R', 5, 'cheio');
  await criarLote('PP', 5, 'cheio');
  await criarLote('G', 6, 'cheio');
  await criarLote('K50', 3, 'cheio');
  await criarLote('PC', 1, 'cheio');

  // Entrada de fornecedor (White Martins) + enchimento de pequeno com perda
  const vT = (await Cil.criar(env, alvaro, { tipo: 'T', quantidade: 1, condicao_op: 'vazio', validade_teste: '2030-06-01' })).criados[0];
  const vG = (await Cil.criar(env, alvaro, { tipo: 'G', quantidade: 1, condicao_op: 'vazio', validade_teste: '2030-06-01' })).criados[0];
  await Ops.registrarEntradaFornecedor(env, alvaro, {
    fornecedor: 'White Martins',
    nota: 'NF-DEMO-8801',
    itens: [{ codigo: vT, bar: 200 }],
  });
  await Ops.registrarOperacao(env, alvaro, {
    tipo: 'preparacao',
    cilindro_id: vG,
    cilindro_origem: vT,
    bar_origem_antes: 200,
    bar_origem_depois: 172,
    bar: 200,
    obs: 'Transvase bancada demo',
  });

  // 4) Cenários de TMA e SLA nos últimos 30 dias (OS concluídas no prazo e fora do prazo + balcão)
  // 4a) 3 entregas em rota concluídas NO PRAZO (4h a 10h úteis)
  const rotaNoPrazoCils = [frota.T[0], frota.R[0], frota.PP[0]];
  for (let i = 0; i < rotaNoPrazoCils.length; i++) {
    const cod = rotaNoPrazoCils[i];
    const cli = clientes[i];
    const p = await Ops.criarParada(env, alzira, {
      tipo: 'entrega', cliente_id: cli.id, cilindro_entrega: cod,
      pedido_gestor: `G-300${i + 1}`, data_programada: dia(-20 + i * 3),
    });
    await Ops.atualizarParada(env, wagner, p.id, { status: 'em_rota' });
    await Ops.concluirParada(env, wagner, p.id, { cilindro_entrega: cod, evidencia: 'Recebido portaria' });
    const dAb = dia(-20 + i * 3);
    await env.DB.prepare(`UPDATE ordens_servico SET aberta_em = ?, saiu_em = ?, concluida_em = ? WHERE id = ?`)
      .bind(tsSql(dAb, '12:00:00'), tsSql(dAb, '13:30:00'), tsSql(dAb, '16:00:00'), p.os_id).run();
    // Devolvido no prazo (3 dias depois)
    await Ops.registrarOperacao(env, jow, {
      tipo: 'retirada', cilindro_retorno: cod, bar: i === 0 ? 40 : 0, data: dia(-17 + i * 3), motivo: 'Simulação demo 30d',
    });
  }

  // 4b) 2 entregas em rota concluídas FORA DO PRAZO (~34h úteis) + 1 retirada fora do prazo (~54h úteis)
  {
    const cod = frota.T[1];
    const p = await Ops.criarParada(env, karen, {
      tipo: 'entrega', cliente_id: clientes[3].id, cilindro_entrega: cod,
      pedido_gestor: 'G-3010', data_programada: dia(-12),
    });
    await Ops.atualizarParada(env, wagner, p.id, { status: 'em_rota' });
    await Ops.concluirParada(env, wagner, p.id, { cilindro_entrega: cod });
    await env.DB.prepare(`UPDATE ordens_servico SET aberta_em = ?, saiu_em = ?, concluida_em = ? WHERE id = ?`)
      .bind(tsSql(dia(-12), '12:00:00'), tsSql(dia(-10), '14:00:00'), tsSql(dia(-10), '18:00:00'), p.os_id).run();
    // Devolvido com atraso (diária paga integralmente!)
    const comRow = await env.DB.prepare(`SELECT id FROM comodatos WHERE cilindro_id = (SELECT id FROM cilindros WHERE codigo = ?) ORDER BY id DESC LIMIT 1`).bind(cod).first();
    await env.DB.prepare(`UPDATE comodatos SET entregue_em = ? WHERE id = ?`).bind(dia(-18), comRow.id).run();
    await Ops.registrarOperacao(env, jow, { tipo: 'retirada', cilindro_retorno: cod, bar: 0, data: dia(-8), motivo: 'Simulação demo 30d' });
    await Cil.atualizarDiaria(env, fin, comRow.id, { acao: 'pago', pedido_gestor: 'G-3010-D' });
  }
  {
    // Retirada agendada fora do prazo (> 48h úteis)
    const cod = frota.G[0];
    await Ops.registrarOperacao(env, jow, {
      tipo: 'entrega', cliente_id: clientes[4].id, cilindro_saida: cod,
      pedido_gestor: 'G-3011', data: dia(-15), motivo: 'Simulação demo 30d',
    });
    const pRet = await Ops.criarParada(env, alzira, {
      tipo: 'retirada', cliente_id: clientes[4].id, cilindro_recolha: cod, data_programada: dia(-10),
    });
    await Ops.atualizarParada(env, wagner, pRet.id, { status: 'em_rota' });
    await Ops.concluirParada(env, wagner, pRet.id, { cilindro_recolha: cod });
    await Ops.registrarOperacao(env, alvaro, { tipo: 'recebimento', cilindro_id: cod, bar: 10 });
    await env.DB.prepare(`UPDATE ordens_servico SET aberta_em = ?, saiu_em = ?, concluida_em = ? WHERE id = ?`)
      .bind(tsSql(dia(-10), '12:00:00'), tsSql(dia(-6), '13:00:00'), tsSql(dia(-6), '16:30:00'), pRet.os_id).run();
  }

  // 4c) 2 vendas no balcão (incluindo o único PC para deixar PC em falta!)
  await Ops.registrarOperacao(env, jow, {
    tipo: 'entrega', cliente_id: clientes[5].id, cilindro_saida: frota.PC[0],
    pedido_gestor: 'G-3020', data: dia(-2), motivo: 'Simulação demo 30d',
  });
  // Devolvido com atraso + diária em aberto / parcialmente paga / abonada
  {
    const codParcial = frota.G[1];
    const eP = await Ops.registrarOperacao(env, jow, {
      tipo: 'entrega', cliente_id: clientes[6].id, cilindro_saida: codParcial,
      pedido_gestor: 'G-3021', data: dia(-22), motivo: 'Simulação demo 30d',
    });
    await Ops.registrarOperacao(env, jow, { tipo: 'retirada', cilindro_retorno: codParcial, bar: 0, data: dia(-6), motivo: 'Simulação demo 30d' });
    await Cil.atualizarDiaria(env, fin, eP.comodato_id, { acao: 'pago', valor: 60, motivo: 'Pagamento parcial no balcão' });

    const codAbono = frota.G[2];
    const eA = await Ops.registrarOperacao(env, jow, {
      tipo: 'entrega', cliente_id: clientes[7].id, cilindro_saida: codAbono,
      pedido_gestor: 'G-3022', data: dia(-20), motivo: 'Simulação demo 30d',
    });
    await Ops.registrarOperacao(env, jow, { tipo: 'retirada', cilindro_retorno: codAbono, bar: 0, data: dia(-7), motivo: 'Simulação demo 30d' });
    await Cil.atualizarDiaria(env, jow, eA.comodato_id, { acao: 'abonar', motivo: 'Cortesia diretoria — cliente recorrente' });

    // Cilindro devolvido com "Não medi" para gerar pendência de medição do Estoque (Hoje)
    const codNaoMed = frota.G[3];
    await Ops.registrarOperacao(env, jow, {
      tipo: 'entrega', cliente_id: clientes[8].id, cilindro_saida: codNaoMed,
      pedido_gestor: 'G-3023', data: dia(-4),
    });
    await Ops.registrarOperacao(env, alvaro, {
      tipo: 'retirada', cilindro_retorno: codNaoMed, nao_aferido: true,
      motivo: 'Manômetro em bancada na hora da descarga',
    });
  }

  // 5) CENÁRIOS ATIVOS NO PAINEL HOJE & CAÇA-CILINDROS:
  // 5a) Pedido esquecido (OS de entrega aberta há > 30h úteis -> AGORA motorista + "Clientes esperando")
  {
    const cod = frota.T[2];
    const pEsq = await Ops.criarParada(env, karen, {
      tipo: 'entrega', cliente_id: clientes[0].id, cilindro_entrega: cod,
      pedido_gestor: 'G-4001', data_programada: dia(-3), obs: 'Cliente pediu urgência para sábado',
    });
    await env.DB.prepare(`UPDATE ordens_servico SET aberta_em = ? WHERE id = ?`)
      .bind(tsSql(dia(-4), '12:00:00'), pEsq.os_id).run();
  }

  // 5b) Troca na rua sem confirmação há > 30h úteis (em_transporte indo entregar -> No caminhão + AGORA)
  {
    const codCli = frota.R[1];
    await Ops.registrarOperacao(env, jow, {
      tipo: 'entrega', cliente_id: clientes[1].id, cilindro_saida: codCli,
      pedido_gestor: 'G-4002', data: dia(-10),
    });
    const codSai = frota.R[2];
    const pTr = await Ops.criarParada(env, alzira, {
      tipo: 'troca', cliente_id: clientes[1].id, cilindro_entrega: codSai, cilindro_recolha: codCli,
      pedido_gestor: 'G-4003', data_programada: dia(-3),
    });
    await Ops.atualizarParada(env, wagner, pTr.id, { status: 'em_rota' });
    await env.DB.prepare(`UPDATE cilindros SET ultima_mov_em = ? WHERE codigo = ?`).bind(tsSql(dia(-4), '13:00:00'), codSai).run();
    await env.DB.prepare(`UPDATE ordens_servico SET aberta_em = ?, saiu_em = ? WHERE id = ?`)
      .bind(tsSql(dia(-4), '12:00:00'), tsSql(dia(-4), '13:00:00'), pTr.os_id).run();
  }

  // 5c) Cilindro recolhido pelo motorista há > 30h úteis e ainda não medido pelo Álvaro (em_transporte voltando -> AGORA Álvaro)
  {
    const cod = frota.T[3];
    await Ops.registrarOperacao(env, jow, {
      tipo: 'entrega', cliente_id: clientes[2].id, cilindro_saida: cod,
      pedido_gestor: 'G-4004', data: dia(-14),
    });
    await Ops.registrarOperacao(env, wagner, { tipo: 'retirada', cilindro_retorno: cod, bar: 0 });
    await env.DB.prepare(`UPDATE cilindros SET ultima_mov_em = ? WHERE codigo = ?`).bind(tsSql(dia(-4), '14:00:00'), cod).run();
  }

  // 5d) Vencido crítico (>= 15 dias) SEM retirada agendada, COM tentativas registradas (AGORA Alzira)
  {
    const cod = frota.T[4];
    const e = await Ops.registrarOperacao(env, jow, {
      tipo: 'entrega', cliente_id: clientes[9].id, cilindro_saida: cod,
      pedido_gestor: 'G-4005', data: dia(-26),
    });
    await Cil.atualizarDiaria(env, alzira, e.comodato_id, { acao: 'cobrado' });
    const cilRow = await env.DB.prepare(`SELECT id FROM cilindros WHERE codigo = ?`).bind(cod).first();
    await OS.registrarTentativaCaca(env, alzira, {
      cliente_id: clientes[9].id, comodato_id: e.comodato_id, cilindro_id: cilRow.id,
      canal: 'whatsapp', resultado: 'sem_resposta', obs: 'Enviada cobrança no WhatsApp, sem leitura',
    });
    await OS.registrarTentativaCaca(env, alzira, {
      cliente_id: clientes[9].id, comodato_id: e.comodato_id, cilindro_id: cilRow.id,
      canal: 'ligacao', resultado: 'pediu_prazo', obs: 'Pediu até sexta-feira para devolver',
    });
    // Pedido de prorrogação pendente feito pela Alzira (HOJE Gestão)
    await Ctr.pedirProrrogacao(env, alzira, {
      contrato_id: e.contrato_id, comodato_id: e.comodato_id, dias: 5,
      motivo: 'Cliente prometeu devolver na sexta após evento',
    });
  }

  // 5e) Vencido recente (< 15d) SEM retirada agendada e SEM tentativas (HOJE Alzira)
  {
    const cod = frota.PP[1];
    await Ops.registrarOperacao(env, jow, {
      tipo: 'entrega', cliente_id: clientes[10].id, cilindro_saida: cod,
      pedido_gestor: 'G-4006', data: dia(-12),
    });
  }

  // 5f) Vencido recente COM retirada agendada (HOJE Wagner)
  {
    const cod = frota.PP[2];
    await Ops.registrarOperacao(env, jow, {
      tipo: 'entrega', cliente_id: clientes[11].id, cilindro_saida: cod,
      pedido_gestor: 'G-4007', data: dia(-11),
    });
    await Ops.criarParada(env, alzira, {
      tipo: 'retirada', cliente_id: clientes[11].id, cilindro_recolha: cod, data_programada: hoje,
    });
  }

  // 5g) Extraviado com último cliente (HOJE Gestão) + 2 perdidos sem cliente (HOJE Estoque em 1 item só)
  {
    const codExtCli = frota.T[5];
    await Ops.registrarOperacao(env, jow, {
      tipo: 'entrega', cliente_id: clientes[12].id, cilindro_saida: codExtCli,
      pedido_gestor: 'G-4008', data: dia(-24),
    });
    await Ops.registrarOperacao(env, jow, {
      tipo: 'extravio', cilindro_id: codExtCli, obs: 'Cliente informou que sumiu após a festa no salão',
    });
    await Ops.registrarOperacao(env, jow, { tipo: 'extravio', cilindro_id: frota.K50[0], obs: 'Não localizado na conferência do galpão' });
    await Ops.registrarOperacao(env, jow, { tipo: 'extravio', cilindro_id: frota.K50[1], obs: 'Não localizado na conferência do galpão' });
  }

  // 5h) Cilindro vencendo amanhã (PREVENIR Vendas)
  {
    const codPrev = frota.G[4];
    await Ops.registrarOperacao(env, jow, {
      tipo: 'entrega', cliente_id: clientes[3].id, cilindro_saida: codPrev,
      pedido_gestor: 'G-4009', data: dia(-4),
    });
  }

  // 5i) Tentativa de acesso negado recente (HOJE Gestão)
  try {
    await Ops.registrarOperacao(env, wagner, { tipo: 'recebimento', cilindro_id: frota.T[3], bar: 0 });
  } catch {}

  // 5j) 2 Orçamentos demo de Decoração com Balões (Escopo B)
  {
    const ins = await Decor.listarInsumos(env, jow);
    const ins11 = ins.find((i) => i.nome.includes('11"')) || ins[0];
    const insNum = ins.find((i) => i.nome.includes('40"')) || ins[1];
    const insBub = ins.find((i) => i.categoria === 'bubble') || ins[2];
    const orc1 = await Decor.salvarCotacao(env, karen, null, {
      titulo: 'Aniversário 15 Anos · Arco Orgânico + Buquês Hélio',
      cliente_id: clientes[0].id,
      data_evento: somarDias(hoje, 12),
      local_evento: 'Espaço Batel',
      minutos_mao_obra: 90,
      valor_entrega: 80,
      observacoes: 'Paleta rosa antigo, dourado cromado e branco.',
      itens: [
        { insumo_id: ins11.id, quantidade: 60, usa_gas: 1, cor: 'Rosa e Dourado' },
        { insumo_id: insNum.id, quantidade: 2, usa_gas: 1, cor: 'Dourado (1 e 5)' },
        { insumo_id: insBub.id, quantidade: 3, usa_gas: 1, cor: 'Transparente c/ confete' },
      ],
    });
    await Decor.atualizarStatusCotacao(env, karen, orc1.id, { status: 'enviada' });

    const orc2 = await Decor.salvarCotacao(env, jow, null, {
      titulo: 'Inauguração Loja Centro · Colunas + Balões Hélio',
      cliente_id: clientes[2].id,
      data_evento: somarDias(hoje, 5),
      local_evento: 'Centro · Rua XV',
      minutos_mao_obra: 60,
      valor_entrega: 60,
      desconto: 20,
      observacoes: 'Montagem às 08h30 antes da abertura.',
      itens: [
        { insumo_id: ins11.id, quantidade: 80, usa_gas: 1, cor: 'Azul Marinho e Prata' },
      ],
    });
    await Decor.aprovarPublicoOrcamento(env, orc2.token, { nome: clientes[2].nome, telefone: '41999990003' }, '127.0.0.1');
  }

  // 5k) Seleção ORC + 3 Ordens de Produção (OS Mista + Balão Cheio + Personalização) para a aba Produção já nascer viva!
  {
    const prodsDemo = await Cat.listarProdutos(env, karen, new URLSearchParams('limit=6'));
    const p1 = prodsDemo.itens[0];
    const p2 = prodsDemo.itens[1] || p1;
    const selDemo = await Cat.criarSelecao(env, karen, {
      titulo: 'Buquê Flutuante · Sofia 15 Anos',
      cliente_nome: clientes[0].nome,
      cliente_telefone: '41900001000',
      fonte_numero: 31,
      texto_personalizacao: 'Parabéns Sofia · 15 Anos!',
      cor_personalizacao: 'Dourado',
      valor_personalizacao: 31.10,
      obs: 'Pesinho decorativo + fitilhos dourados',
      itens: [
        { tipo: 'produto', codigo: p1.codigo, qtd: 1, modo: p1.preco_gas != null ? 'gas' : 'ar' },
        { tipo: 'produto', codigo: p2.codigo, qtd: 2, modo: p2.preco_gas != null ? 'gas' : 'ar' },
      ],
    }, 'http://127.0.0.1:8788');

    const cilLivre = await env.DB.prepare(`SELECT id FROM cilindros WHERE codigo = ?`).bind(frota.T[6]).first('id');
    // OS 1: Mista (Gás + Balão Cheio + Pacotes vazios + Personalização) — pendente Separação, Personalização e Montagem
    await Cat.abrirOSUnificada(env, alvaro, {
      tem_gas: true,
      tem_decoracao: true,
      tipo: 'entrega',
      canal: 'rota',
      cliente_id: clientes[0].id,
      pedido_gestor: 'G-5101',
      cilindro_entrega_id: cilLivre,
      decoracao_codigo: selDemo.codigo,
      precisa_personalizacao: true,
      fonte_numero: 31,
      texto_personalizacao: 'Parabéns Sofia · 15 Anos!',
      cor_personalizacao: 'Dourado',
      leva_baloes_vazios: true,
      descricao_vazios: '2 pcts látex 11" pérola + 1 pacote fitilho dourado',
      data_entrega_prevista: hoje,
      hora_entrega_prevista: '14:30',
    });

    // OS 2: Balão Cheio (Uber / App) com Personalização — Separação concluída, pronta para Personalização e Montagem
    const os2 = await Cat.abrirOSUnificada(env, alvaro, {
      tem_gas: false,
      tem_decoracao: true,
      canal: 'rota',
      modalidade_expedicao: 'uber_app',
      cliente_id: clientes[3].id,
      pedido_gestor: 'G-5102',
      decoracao_codigo: 'DEC-001',
      precisa_personalizacao: true,
      fonte_numero: 52,
      texto_personalizacao: 'Feliz Aniversário Pedro!',
      cor_personalizacao: 'Azul Royal',
      data_entrega_prevista: hoje,
      hora_entrega_prevista: '16:00',
    });
    if (os2.producao?.id) {
      await Cat.avancarEtapaProducao(env, alvaro, os2.producao.id, { etapa: 'separacao', status: 'concluido' });
    }

    // OS 3: Balão Cheio (Retirada na Loja) sem personalização — Separação concluída, aguardando só Montagem
    const os3 = await Cat.abrirOSUnificada(env, alvaro, {
      tem_gas: false,
      tem_decoracao: true,
      canal: 'balcao',
      modalidade_expedicao: 'retirada_loja',
      cliente_id: clientes[4].id,
      pedido_gestor: 'G-5103',
      decoracao_codigo: 'DEC-005',
      precisa_personalizacao: false,
      data_entrega_prevista: hoje,
      hora_entrega_prevista: '17:30',
    });
    if (os3.producao?.id) {
      await Cat.avancarEtapaProducao(env, alvaro, os3.producao.id, { etapa: 'separacao', status: 'concluido' });
    }

    // OS 4: Balão Cheio já finalizado (Retirada na Loja) — cai automaticamente na Expedição!
    const os4 = await Cat.abrirOSUnificada(env, alvaro, {
      tem_gas: false,
      tem_decoracao: true,
      canal: 'balcao',
      modalidade_expedicao: 'retirada_loja',
      cliente_id: clientes[5].id,
      pedido_gestor: 'G-5104',
      decoracao_codigo: 'DEC-002',
      precisa_personalizacao: false,
      data_entrega_prevista: hoje,
      hora_entrega_prevista: '11:30',
    });
    if (os4.producao?.id) {
      await Cat.avancarEtapaProducao(env, alvaro, os4.producao.id, { coluna_destino: 'prontos' });
    }

    // OS 5: Balão Cheio já finalizado (Uber / App) — cai automaticamente na Expedição pronto para despacho!
    const os5 = await Cat.abrirOSUnificada(env, alvaro, {
      tem_gas: false,
      tem_decoracao: true,
      canal: 'rota',
      modalidade_expedicao: 'uber_app',
      cliente_id: clientes[6].id,
      pedido_gestor: 'G-5105',
      decoracao_codigo: 'DEC-004',
      precisa_personalizacao: false,
      data_entrega_prevista: hoje,
      hora_entrega_prevista: '15:00',
    });
    if (os5.producao?.id) {
      await Cat.avancarEtapaProducao(env, alvaro, os5.producao.id, { coluna_destino: 'prontos' });
    }
  }

  const resumoCentral = await OS.centralHoje(env, jow);
  const resumoCaca = await OS.cacaCilindros(env, jow);
  const resumoInd = await OS.indicadoresOS(env, jow);
  env.raw.close();

  return {
    dbPath,
    hoje,
    usuarios: equipeDef.map((e) => `${e.email} (${e.funcao}) — senha: demo1234`),
    central_contadores: resumoCentral.contadores,
    sinais: resumoCentral.sinais,
    caca_resumo: resumoCaca.resumo,
    tma_horas: resumoInd.tma.media_horas,
    sla_entrega_pct: resumoInd.sla_entrega.pct,
    sla_retirada_pct: resumoInd.sla_retirada.pct,
  };
}

// Execução direta via CLI: node scripts/demo_gerar.mjs
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const destino = process.argv[2] || path.resolve('.wrangler/demo-30d.sqlite');
  const res = await gerarDemo30Dias(destino);
  console.log('\n=== DEMO PLAY OS (30 DIAS FICTÍCIOS) GERADA ===');
  console.log('Banco local:', res.dbPath);
  console.log('Data base:', res.hoje);
  console.log('Sinais Hoje:', res.sinais);
  console.log('Contadores Hoje:', res.central_contadores);
  console.log('Caça-cilindros:', res.caca_resumo);
  console.log(`TMA: ${res.tma_horas}h | SLA entrega: ${res.sla_entrega_pct}% | SLA retirada: ${res.sla_retirada_pct}%`);
  console.log('\nLogins de demonstração (senha: demo1234):');
  for (const u of res.usuarios) console.log(' -', u);
}
