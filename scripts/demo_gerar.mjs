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
import * as Ops from '../src/operacoes.js';
import * as OS from '../src/os.js';
import * as Decor from '../src/decoracao.js';
import * as Fluxo from '../src/fluxo.js';
import { fotoDecorDemo } from './demo_fotos.mjs';
import { agoraLocal } from '../src/regras_rota.js';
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
    { nome: 'Álvaro (Demo)', email: 'alvaro@demo.local', perfil: 'operacao', funcao: 'estoque' },
    { nome: 'Wagner (Demo)', email: 'wagner@demo.local', perfil: 'operacao', funcao: 'motorista' },
    { nome: 'Alzira (Demo)', email: 'alzira@demo.local', perfil: 'operacao', funcao: 'coordenacao' },
    { nome: 'Karen (Demo)', email: 'karen@demo.local', perfil: 'operacao', funcao: 'vendas' },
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
  const { gestao: jow, estoque: alvaro, motorista: wagner, coordenacao: alzira, vendas: karen } = U;

  // 2) 14 clientes claramente fictícios com contrato-mãe assinado (exceto 1 sem assinatura para testar alerta)
  const nomesClientes = [
    ['Buffet Estrela Demo Ltda', 'Batel'],
    ['Decoradora Arco-Íris Demo', 'Água Verde'],
    ['Eventos Pinheiros Demo', 'Bigorrilho'],
    ['Casa de Festas Sol Demo', 'Cabral'],
    ['Espaço Kids Alegria Demo', 'Juvevê'],
    ['Ateliê Balões Curitiba Demo', 'Mercês'],
    ['Lojista Centro Festas Demo', 'Centro'],
    ['Studio Cenografia Demo', 'Batel'],
    ['Salão Jardim Real Demo', 'Santa Felicidade'],
    ['Buffet Infantil Nuvem Demo', 'Portão'],
    ['Produtora Palco Sul Demo', 'Rebouças'],
    ['Floricultura & Balões Demo', 'Batel'],
    ['Cliente Festa Ana Demo', 'Bacacheri'],
    ['Cliente Evento Pedro Demo', 'Ecoville'],
  ];
  const clientes = [];
  for (let i = 0; i < nomesClientes.length; i++) {
    const [nome, bairro] = nomesClientes[i];
    const cli = await Cli.salvarClienteCustodia(env, jow, null, {
      nome,
      documento: cpfFicticio(100 + i),
      whatsapp: `4190000${String(1000 + i)}`,
      rua: 'Rua Fictícia Demo',
      numero: String(100 + i * 10),
      cep: `80230-${String(100 + i).padStart(3, '0')}`,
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
      await Ctr.aceitarPublico(env, ctr.contrato.token, {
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
    await Cil.atualizarDiaria(env, alzira, comRow.id, { acao: 'pago', pedido_gestor: 'G-3010-D' });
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
    await Cil.atualizarDiaria(env, alzira, eP.comodato_id, { acao: 'pago', valor: 60, motivo: 'Pagamento parcial no balcão' });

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

  // 6) Fluxo da rota em turnos (14/12/2026): uma manhã de verdade no quadro do dia
  await semearFluxoDemo(env, { jow, alvaro, wagner, karen }, clientes, hoje);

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


// Quadro do dia de demonstração: pedidos em todas as colunas, um sem nota, um sem contrato e um que ficou de ontem.
async function semearFluxoDemo(env, U, clientes, hoje) {
  const { jow, alvaro, wagner, karen } = U;
  const ag = agoraLocal();
  const cedo = { data: ag.data, hora: '07:30' };
  const cheios = async (tipo, n) => (await env.DB.prepare(`SELECT codigo FROM cilindros WHERE tipo = ? AND condicao_op = 'cheio' AND localizacao = 'na_play' AND situacao_com = 'disponivel' AND propriedade = 'play' ORDER BY id LIMIT ?`).bind(tipo, n).all()).results.map((x) => x.codigo);
  const noCliente = (await env.DB.prepare(`SELECT c.codigo, c.cliente_id, c.tipo FROM cilindros c WHERE c.localizacao = 'no_cliente' AND c.cliente_id IS NOT NULL AND c.id NOT IN (SELECT cilindro_recolha_id FROM rotas_paradas WHERE cilindro_recolha_id IS NOT NULL AND status NOT IN ('concluido','cancelado')) ORDER BY c.id`).all()).results;
  const tenta = async (rot, fn) => { try { return await fn(); } catch (e) { console.warn('[demo fluxo]', rot, e.message); return null; } };
  const dia = (d) => somarDias(hoje, d);
  const util = (d) => { let x = d; for (let i = 0; i < 4; i++) { const w = new Date(x + 'T12:00:00Z').getUTCDay(); if (w !== 0 && w !== 6) break; x = somarDias(x, 1); } return x; };
  const amanha = util(dia(1));

  // Pronto: nota + separação (2 × 7,8 m³ pedidos por tamanho)
  const a = await tenta('A', () => Fluxo.criarOSRota(env, karen, { cliente_id: clientes[0].id, pedido_gestor: 'G-5101', data: ag.data, turno: 'manha', itens: [{ tipo: 'entrega', tamanho: 'T', quantidade: 2 }], itens_texto: '30 balões 9" dourados' }, { agora: cedo }));
  if (a) {
    const [t1, t2] = await cheios('T', 2);
    await tenta('A nota', () => Fluxo.marcarNotaOS(env, karen, a.id, { numero: '4821' }));
    await tenta('A sep', () => Fluxo.marcarSeparacaoOS(env, alvaro, a.id, { cilindros: { [a.itens[0].id]: t1, [a.itens[1].id]: t2 } }));
  }
  // Preparar: falta nota e separação
  await tenta('B', () => Fluxo.criarOSRota(env, karen, { cliente_id: clientes[1].id, pedido_gestor: 'G-5102', data: ag.data, turno: 'manha', itens: [{ tipo: 'entrega', tamanho: 'PP' }] }, { agora: cedo }));
  // Preparar: cliente sem contrato assinado (só sai depois da assinatura)
  await tenta('C', () => Fluxo.criarOSRota(env, karen, { cliente_id: clientes[13].id, pedido_gestor: 'G-5103', data: ag.data, turno: 'manha', itens: [{ tipo: 'entrega', tamanho: 'G' }] }, { agora: cedo }));
  // Preparar: troca com nota, falta separar
  const trocaCli = noCliente.find((c) => Number(c.cliente_id) !== Number(clientes[13].id));
  if (trocaCli) {
    await tenta('D', () => Fluxo.criarOSRota(env, karen, { cliente_id: trocaCli.cliente_id, pedido_gestor: 'G-5104', nota_numero: '4822', data: ag.data, turno: 'manha', itens: [{ tipo: 'troca', cilindro_recolha: trocaCli.codigo, tamanho: trocaCli.tipo }] }, { agora: cedo }));
  }
  // Pronto: coleta (não precisa de nota)
  const coletaCli = noCliente.find((c) => c !== trocaCli && Number(c.cliente_id) !== Number(trocaCli?.cliente_id));
  if (coletaCli) await tenta('E', () => Fluxo.criarOSRota(env, alvaro, { cliente_id: coletaCli.cliente_id, data: ag.data, turno: 'manha', itens: [{ tipo: 'retirada', cilindro_recolha: coletaCli.codigo }] }, { agora: cedo }));
  // Na rua: pedido que já saiu
  const f = await tenta('F', () => Fluxo.criarOSRota(env, karen, { cliente_id: clientes[4].id, pedido_gestor: 'G-5105', nota_numero: '4815', data: ag.data, turno: 'manha', itens: [{ tipo: 'entrega', tamanho: 'R' }] }, { agora: cedo }));
  if (f) {
    const [r1] = await cheios('R', 1);
    await tenta('F sep', () => Fluxo.marcarSeparacaoOS(env, alvaro, f.id, { cilindros: { [f.itens[0].id]: r1 } }));
    await tenta('F sai', () => Fluxo.sairComProntos(env, wagner, { data: ag.data, turno: 'manha', os_ids: [f.id] }, { agora: { data: ag.data, hora: '07:40' } }));
  }
  // Entregue
  const g = await tenta('G', () => Fluxo.criarOSRota(env, karen, { cliente_id: clientes[5].id, pedido_gestor: 'G-5106', nota_numero: '4810', data: ag.data, turno: 'manha', itens: [{ tipo: 'entrega', tamanho: 'K50' }] }, { agora: cedo }));
  if (g) {
    const [k1] = await cheios('K50', 1);
    await tenta('G sep', () => Fluxo.marcarSeparacaoOS(env, alvaro, g.id, { cilindros: { [g.itens[0].id]: k1 } }));
    await tenta('G sai', () => Fluxo.sairComProntos(env, wagner, { data: ag.data, turno: 'manha', os_ids: [g.id] }, { agora: { data: ag.data, hora: '07:35' } }));
    await tenta('G ok', () => Ops.concluirParada(env, wagner, g.itens[0].id, { evidencia: 'Recepção' }));
  }
  // Tarde e amanhã
  await tenta('H', () => Fluxo.criarOSRota(env, karen, { cliente_id: clientes[6].id, pedido_gestor: 'G-5107', nota_numero: '4823', data: ag.data, turno: 'tarde', itens: [{ tipo: 'entrega', tamanho: 'T' }] }, { agora: cedo }));
  await tenta('I', () => Fluxo.criarOSRota(env, karen, { cliente_id: clientes[7].id, pedido_gestor: 'G-5108', data: amanha, turno: 'manha', itens: [{ tipo: 'entrega', tamanho: 'PP', quantidade: 3 }], itens_texto: 'Kit 4 fitilhos' }, { agora: cedo }));
  // Ficou de ontem sem nota: no primeiro acesso ao quadro ele vem para hoje, marcado como "perdeu a rota"
  const ontem = await tenta('J', () => Fluxo.criarOSRota(env, karen, { cliente_id: clientes[8].id, pedido_gestor: 'G-5099', data: ag.data, turno: 'tarde', itens: [{ tipo: 'entrega', tamanho: 'G' }] }, { agora: cedo }));
  if (ontem) {
    const ontemData = (() => { let x = somarDias(ag.data, -1); for (let i = 0; i < 4; i++) { const w = new Date(x + 'T12:00:00Z').getUTCDay(); if (w !== 0 && w !== 6) break; x = somarDias(x, -1); } return x; })();
    await env.DB.prepare(`UPDATE ordens_servico SET data_prevista = ? WHERE id = ?`).bind(ontemData, ontem.id).run();
    await env.DB.prepare(`UPDATE rotas_paradas SET data_programada = ? WHERE os_id = ?`).bind(ontemData, ontem.id).run();
  }
  await semearDecoracaoDemo(env, U, clientes, ag);
  await Fluxo.quadroLogistica(env, jow, new URLSearchParams(''), { agora: ag });
}

// Catálogo de decoração (14/12/2026): 6 modelos com fotos ilustrativas, vendas dos últimos 30 dias,
// orçamentos em aberto e, hoje, um arco na rota da tarde e um buquê retirado no balcão.
async function semearDecoracaoDemo(env, U, clientes, ag) {
  const { jow, karen } = U;
  const tenta = async (rot, fn) => { try { return await fn(); } catch (e) { console.warn('[demo decoração]', rot, e.message); return null; } };
  const ins = (await env.DB.prepare(`SELECT id, nome FROM decor_insumos`).all()).results;
  const id = (parte) => ins.find((i) => i.nome.includes(parte))?.id;
  const modelos = [
    { nome: 'Arco orgânico 3 m', tipo: 'arco', cena: 'arco', cores: ['rosa', 'dourado', 'branco'], desc: 'Arco desconstruído em 3 tons, montado no local da festa.', min: 120, entrega: 60, itens: [['Látex 9"', 140, 'rosa'], ['Látex 5"', 80, 'dourado'], ['Látex 11"', 30, 'branco'], ['Estrutura', 1]] },
    { nome: 'Painel de balões 2 × 2 m', tipo: 'painel', cena: 'painel', cores: ['azul', 'branco', 'prata'], desc: 'Parede cheia de balões para fundo de foto.', min: 180, entrega: 80, itens: [['Látex 9"', 220, 'azul'], ['Látex 9"', 120, 'branco'], ['Látex 5"', 100, 'prata']] },
    { nome: 'Coluna com topo 1,8 m', tipo: 'coluna', cena: 'coluna', cores: ['lilas', 'branco'], desc: 'Coluna em anéis com balão gigante no topo.', min: 60, entrega: 30, itens: [['Látex 11"', 39, 'lilás e branco'], ['Big 24"', 1, 'lilás'], ['Estrutura', 1]] },
    { nome: 'Buquê de 7 balões com hélio', tipo: 'buque', cena: 'buque', cores: ['vermelho', 'dourado', 'branco'], desc: 'Sete balões 11" com hélio, fitilho e peso.', min: 15, entrega: 0, itens: [['Látex 11"', 7, 'vermelho, dourado e branco', true], ['Fitilho', 1]] },
    { nome: 'Centro de mesa 5 balões', tipo: 'centro_mesa', cena: 'centro_mesa', cores: ['verde', 'branco', 'dourado'], desc: 'Cinco balões 9" com hélio sobre base.', min: 10, entrega: 0, itens: [['Látex 9"', 5, 'verde, branco e dourado', true], ['Fitilho', 1]] },
    { nome: 'Bubble personalizado com confete', tipo: 'bubble', cena: 'bubble', cores: ['rosa', 'lilas', 'branco'], desc: 'Bubble 24" com balões dentro e nome em vinil.', min: 20, entrega: 0, itens: [['Bubble 24"', 1, 'transparente', true], ['Látex 5"', 9, 'rosa e lilás'], ['Personalização', 1]] },
  ];
  const criados = [];
  for (const [k, m] of modelos.entries()) {
    const f = fotoDecorDemo(m.cena, m.cores, 11 + k);
    const r = await tenta(m.nome, () => Decor.salvarModelo(env, k % 2 ? karen : jow, null, {
      nome: m.nome, tipo: m.tipo, descricao: m.desc, foto: f.foto, foto_mini: f.foto_mini, minutos_mao_obra: m.min, valor_entrega: m.entrega,
      itens: m.itens.map(([parte, quantidade, cor, gas]) => ({ insumo_id: id(parte), quantidade, cor: cor || '', usa_gas: gas ? 1 : 0 })).filter((i) => i.insumo_id),
    }));
    if (r) criados.push(r);
  }
  if (criados.length < modelos.length) return;
  // Vendas fechadas nos últimos 30 dias (aba Números)
  const vendas = [[0, 2], [3, 1], [3, 1], [0, 1], [4, 3], [1, 1], [2, 2], [5, 1], [3, 2], [0, 1]];
  for (const [n, [mi, quantidade]] of vendas.entries()) {
    const dias = n * 3 + 1;
    const v = await tenta('venda', () => Decor.venderModelo(env, karen, criados[mi].id, { quantidade, cliente_id: clientes[(n * 3 + 1) % clientes.length].id, data_evento: somarDias(ag.data, -dias), fechada: true }));
    if (v) await env.DB.prepare(`UPDATE decor_cotacoes SET vendido_em = datetime('now', ?), criado_em = datetime('now', ?), atualizado_em = datetime('now', ?) WHERE id = ?`).bind(`-${dias} days`, `-${dias + 1} days`, `-${dias} days`, v.id).run();
  }
  // Orçamentos em aberto e um perdido
  await tenta('orçamento enviado', async () => {
    const o = await Decor.venderModelo(env, karen, criados[1].id, { cliente_nome: 'Escola Pequeno Príncipe', cliente_telefone: '41999990077', data_evento: somarDias(ag.data, 12) });
    await Decor.atualizarStatusCotacao(env, karen, o.id, { status: 'enviada' });
  });
  await tenta('orçamento rascunho', () => Decor.venderModelo(env, karen, criados[5].id, { cliente_nome: 'Lia (aniversário 1 ano)', cliente_telefone: '41988887777', data_evento: somarDias(ag.data, 5) }));
  await tenta('orçamento perdido', async () => {
    const o = await Decor.venderModelo(env, karen, criados[0].id, { cliente_nome: 'Buffet concorrente', cliente_telefone: '41977776666' });
    await Decor.atualizarStatusCotacao(env, karen, o.id, { status: 'perdida' });
  });
  // Hoje: arco na rota da tarde (falta separar) e buquê retirado no balcão
  const arcoHoje = await tenta('arco hoje', () => Decor.venderModelo(env, karen, criados[0].id, { quantidade: 1, cliente_id: clientes[2].id, data_evento: ag.data, cores: 'rosa e dourado', fechada: true }));
  if (arcoHoje) {
    await tenta('OS arco', () => Fluxo.criarOSRota(env, karen, {
      cliente_id: clientes[2].id, pedido_gestor: 'G-5110', nota_numero: '4824', data: ag.data, turno: 'tarde', decor_ids: [arcoHoje.id],
      itens: [{ tipo: 'entrega', tamanho: 'PP' }], obs: 'Montar até 15h',
    }, { agora: { data: ag.data, hora: '07:30' } }));
  }
  await tenta('buquê balcão', () => Decor.venderModelo(env, karen, criados[3].id, { quantidade: 2, cliente_nome: 'Marina (retira no balcão)', cliente_telefone: '41999990099', data_evento: ag.data, fechada: true }));
  await tenta('aprovada sem OS', () => Decor.venderModelo(env, karen, criados[4].id, { quantidade: 6, cliente_id: clientes[9].id, data_evento: somarDias(ag.data, 2), cores: 'verde e branco', fechada: true }));
}
