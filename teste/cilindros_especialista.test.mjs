import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validarEstado3D,
  proximaAcaoCilindro,
  calcularMatrizCapacidades,
  calcularPrevisaoRecarga,
  calcularProdutividadeCilindro,
  calcularMeta200k,
} from '../src/regras_cilindros.js';

test('modelo 3D de estados: aceita combinações reais e bloqueia combinações inconsistentes', () => {
  // Combinação real citada na especificação: no cliente + parcialmente cheio + em comodato
  assert.equal(validarEstado3D('no_cliente', 'parcial', 'em_comodato', { cliente_id: 10 }).ok, true);
  assert.equal(validarEstado3D('na_play', 'cheio', 'disponivel').ok, true);
  assert.equal(validarEstado3D('em_manutencao', 'em_manutencao', 'sem_vinculo').ok, true);

  // Combinações inconsistentes bloqueadas
  assert.equal(validarEstado3D('no_cliente', 'cheio', 'disponivel', { cliente_id: 10 }).ok, false);
  assert.equal(validarEstado3D('no_cliente', 'cheio', 'em_comodato', { cliente_id: null }).ok, false);
  assert.equal(validarEstado3D('na_play', 'cheio', 'em_comodato').ok, false);
  assert.equal(validarEstado3D('na_play', 'baixado', 'disponivel').ok, false);
  assert.equal(validarEstado3D('na_play', 'bloqueado_inspecao', 'disponivel').ok, false);
  assert.equal(validarEstado3D('em_manutencao', 'em_manutencao', 'em_comodato').ok, false);
});

test('gestão preditiva de recargas: ciclo real 15d com 13d passados -> próximos 7d com confiança alta', () => {
  const cliente = { nome: 'Decoradora Prime', responsavel_compras: 'Carla' };
  const compras = [
    { data: '2026-09-01', volume_m3: 7.8, receita: 2500 },
    { data: '2026-09-16', volume_m3: 7.8, receita: 2500 },
    { data: '2026-10-01', volume_m3: 7.8, receita: 2500 },
    { data: '2026-10-16', volume_m3: 7.8, receita: 2500 },
  ];
  const prev = calcularPrevisaoRecarga(cliente, compras, '2026-10-29'); // 13 dias depois -> faltam 2 dias
  assert.equal(prev.freq_media_dias, 15);
  assert.equal(prev.confianca, 'alta');
  assert.equal(prev.data_prevista, '2026-10-31');
  assert.equal(prev.dias_para_prevista, 2);
  assert.equal(prev.categoria, 'proximos_7d');
  assert.ok(prev.msg_whatsapp.includes('Carla'));

  // Sem histórico -> usa previsão manual explicitamente identificada
  const manual = calcularPrevisaoRecarga({ nome: 'Novo Cliente', freq_recarga_dias: 20 }, [{ data: '2026-10-10', volume_m3: 5.3 }], '2026-10-30');
  assert.equal(manual.confianca, 'manual');
  assert.equal(manual.categoria, 'hoje');
});

test('produtividade patrimonial: não duplica receita em troca (só conta no cilindro de saída)', () => {
  const cilRet = { id: 1, codigo: 'PB-0001', tipo: 'T', m3: 7.8, propriedade: 'play', localizacao: 'na_play', condicao_op: 'vazio', situacao_com: 'disponivel', criado_em: '2026-01-01', valor_aquisicao: 2500 };
  const cilSai = { id: 2, codigo: 'PB-0002', tipo: 'T', m3: 7.8, propriedade: 'play', localizacao: 'no_cliente', condicao_op: 'cheio', situacao_com: 'em_comodato', criado_em: '2026-01-01', valor_aquisicao: 2500 };
  const opTroca = { id: 99, tipo: 'troca', status: 'concluido', cilindro_retorno_id: 1, cilindro_saida_id: 2, volume_comercializado: 7.8, receita: 2600, em: '2026-10-01 10:00:00' };

  const pRet = calcularProdutividadeCilindro(cilRet, [opTroca], [], '2026-10-15');
  const pSai = calcularProdutividadeCilindro(cilSai, [opTroca], [], '2026-10-15');
  assert.equal(pRet.receita_total, 0);
  assert.equal(pSai.receita_total, 2600);
  assert.equal(pSai.ciclos, 1);
});

test('planejamento da meta de R$ 200.000/mês diferencia realizado, meta e projeção', () => {
  const tipos = [{ codigo: 'K50', nome: 'Kit 50', m3: 0.5 }, { codigo: 'T', nome: 'T', m3: 7.8 }];
  const r = calcularMeta200k(
    { meta_receita: 200000, preco_medio_m3: 400, custo_medio_m3: 150, tributacao_pct: 10, despesas_variaveis_pct: 5, custos_fixos: 40000, volume_medio_cliente: 10, ciclo_medio_dias: 15 },
    { receita_mes: 60000, volume_m3_mes: 150 },
    tipos,
    { qtd: 20, m3_total: 100 }
  );
  assert.equal(r.realizado.pct_atingido, 30);
  assert.equal(r.projecao.volume_necessario_m3, 500);
  assert.equal(r.projecao.receita_faltante, 140000);
  assert.equal(r.projecao.volume_faltante_m3, 350);
  assert.equal(r.projecao.novos_clientes_necessarios, 35);
  assert.equal(r.projecao.equivalente_recargas.find((x) => x.codigo === 'T').recargas_meta_total, 65);
  assert.ok(r.projecao.ponto_equilibrio_receita > 0);
});

test('matriz consolidada por capacidade e próxima ação recomendada', () => {
  const tipos = [{ codigo: 'T', nome: 'T', m3: 7.8, ordem: 7 }];
  const cils = [
    { id: 1, codigo: 'PB-0001', tipo: 'T', m3: 7.8, localizacao: 'na_play', condicao_op: 'cheio', situacao_com: 'disponivel', gas_m3: 7.8, validade_teste: '2029-01-01' },
    { id: 2, codigo: 'PB-0002', tipo: 'T', m3: 7.8, localizacao: 'no_cliente', condicao_op: 'parcial', situacao_com: 'em_comodato', gas_m3: 4, validade_teste: '2020-01-01' },
  ];
  const m = calcularMatrizCapacidades(tipos, cils);
  assert.equal(m.totais.total, 2);
  assert.equal(m.totais.cheios_disponiveis, 1);
  assert.equal(m.totais.nos_clientes, 1);
  const acao = proximaAcaoCilindro(cils[1], '2026-11-30');
  assert.equal(acao.prioridade, 'urgente');
});
