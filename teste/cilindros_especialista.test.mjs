import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validarEstado3D,
  proximaAcaoCilindro,
  calcularMatrizCapacidades,
  calcularUtilizacaoCilindro,
  aferirGasCilindro,
  classificarEtapaCilindro,
  descreverEstadoCilindro,
  calcularGestaoVista,
  elegivelParaOperacao,
} from '../src/regras_cilindros.js';

test('modelo 3D de estados: aceita combinações patrimoniais reais e bloqueia inconsistências', () => {
  assert.equal(validarEstado3D('no_cliente', 'parcial', 'em_comodato', { cliente_id: 10 }).ok, true);
  assert.equal(validarEstado3D('na_play', 'cheio', 'disponivel').ok, true);
  assert.equal(validarEstado3D('em_manutencao', 'em_manutencao', 'sem_vinculo').ok, true);
  assert.equal(validarEstado3D('desconhecida', 'extraviado', 'sem_vinculo').ok, true);

  // Combinações inconsistentes bloqueadas
  assert.equal(validarEstado3D('no_cliente', 'cheio', 'disponivel', { cliente_id: 10 }).ok, false);
  assert.equal(validarEstado3D('no_cliente', 'cheio', 'em_comodato', { cliente_id: null }).ok, false);
  assert.equal(validarEstado3D('na_play', 'cheio', 'em_comodato').ok, false);
  assert.equal(validarEstado3D('na_play', 'baixado', 'disponivel').ok, false);
  assert.equal(validarEstado3D('na_play', 'extraviado', 'disponivel').ok, false);
  assert.equal(validarEstado3D('na_play', 'bloqueado_inspecao', 'disponivel').ok, false);
  assert.equal(validarEstado3D('em_manutencao', 'em_manutencao', 'em_comodato').ok, false);
});

test('utilização patrimonial: mede ciclos e tempo em custódia sem misturar receita comercial', () => {
  const cilRet = { id: 1, codigo: 'PB-0001', tipo: 'T', m3: 7.8, propriedade: 'play', localizacao: 'na_play', condicao_op: 'vazio', situacao_com: 'disponivel', criado_em: '2026-01-01' };
  const cilSai = { id: 2, codigo: 'PB-0002', tipo: 'T', m3: 7.8, propriedade: 'play', localizacao: 'no_cliente', condicao_op: 'cheio', situacao_com: 'em_comodato', criado_em: '2026-01-01' };
  const opTroca = { id: 99, tipo: 'troca', status: 'concluido', cilindro_retorno_id: 1, cilindro_saida_id: 2, em: '2026-10-01 10:00:00' };

  const uRet = calcularUtilizacaoCilindro(cilRet, [opTroca], [], '2026-10-15');
  const uSai = calcularUtilizacaoCilindro(cilSai, [opTroca], [], '2026-10-15');
  assert.equal(uRet.ciclos, 0);
  assert.equal(uSai.ciclos, 1);
  assert.equal('receita_total' in uSai, false);
  assert.equal(uSai.extraviado, false);
});

test('matriz consolidada por capacidade m³ separa disponíveis, clientes, manutenção e extraviados', () => {
  const tipos = [{ codigo: 'T', nome: 'T', m3: 7.8, ordem: 7 }];
  const cils = [
    { id: 1, codigo: 'PB-0001', tipo: 'T', m3: 7.8, localizacao: 'na_play', condicao_op: 'cheio', situacao_com: 'disponivel', validade_teste: '2029-01-01' },
    { id: 2, codigo: 'PB-0002', tipo: 'T', m3: 7.8, localizacao: 'no_cliente', condicao_op: 'parcial', situacao_com: 'em_comodato', validade_teste: '2020-01-01' },
    { id: 3, codigo: 'PB-0003', tipo: 'T', m3: 7.8, localizacao: 'desconhecida', condicao_op: 'extraviado', situacao_com: 'sem_vinculo', validade_teste: '2029-01-01' },
    { id: 4, codigo: 'PB-0004', tipo: 'T', m3: 7.8, localizacao: 'em_manutencao', condicao_op: 'em_manutencao', situacao_com: 'sem_vinculo', validade_teste: '2029-01-01' },
  ];
  const m = calcularMatrizCapacidades(tipos, cils);
  assert.equal(m.totais.total, 4);
  assert.equal(m.totais.cheios_disponiveis, 1);
  assert.equal(m.totais.nos_clientes, 1);
  assert.equal(m.totais.em_manutencao, 1);
  assert.equal(m.totais.extraviados, 1);
  assert.equal(m.totais.m3_total_frota, 31.2);
  assert.equal(proximaAcaoCilindro(cils[1], '2026-11-30').prioridade, 'urgente');
  assert.equal(proximaAcaoCilindro(cils[2], '2026-11-30').prioridade, 'urgente');
});

test('gestão à vista: separa capacidade nominal, gás aferido e não aferido sem duplicar cilindros entre colunas', () => {
  const tipos = [
    { codigo: 'K50', nome: 'Kit 50', m3: 0.5, ordem: 1 },
    { codigo: 'T', nome: 'T', m3: 7.8, ordem: 7 },
  ];
  const cils = [
    { id: 1, codigo: 'PB-0001', tipo: 'K50', m3: 0.5, localizacao: 'na_play', condicao_op: 'cheio', situacao_com: 'disponivel', dias_na_situacao: 2 },
    { id: 2, codigo: 'PB-0002', tipo: 'K50', m3: 0.5, localizacao: 'na_play', condicao_op: 'vazio', situacao_com: 'disponivel', dias_na_situacao: 8 },
    { id: 3, codigo: 'PB-0003', tipo: 'T', m3: 7.8, localizacao: 'no_cliente', condicao_op: 'cheio', situacao_com: 'em_comodato', cliente_id: 1, cliente_nome: 'Buffet', dias_na_situacao: 10 },
    { id: 4, codigo: 'PB-0004', tipo: 'T', m3: 7.8, localizacao: 'desconhecida', condicao_op: 'extraviado', situacao_com: 'sem_vinculo', dias_na_situacao: 15 },
    { id: 5, codigo: 'PB-0005', tipo: 'T', m3: 7.8, localizacao: 'na_play', condicao_op: 'parcial', gas_m3: 2.4, situacao_com: 'disponivel', dias_na_situacao: 3 },
  ];

  // No cliente e extraviado NUNCA presumem cheio nem viram zero: são "nao_aferido" (null)
  assert.equal(aferirGasCilindro(cils[0]).gas_aferido_m3, 0.5);
  assert.equal(aferirGasCilindro(cils[1]).gas_aferido_m3, 0);
  assert.equal(aferirGasCilindro(cils[2]).gas_aferido_m3, null);
  assert.equal(aferirGasCilindro(cils[2]).gas_situacao, 'nao_aferido');
  assert.equal(aferirGasCilindro(cils[3]).gas_aferido_m3, null);
  assert.equal(aferirGasCilindro(cils[4]).gas_aferido_m3, 2.4);
  assert.equal(aferirGasCilindro(cils[4]).gas_situacao, 'residual');

  // Extraviado separa estado atual de próxima ação (nunca botão "Encontrado" verde)
  const descExt = descreverEstadoCilindro(cils[3], '2026-12-05');
  assert.equal(descExt.etapa, 'extraviados');
  assert.equal(descExt.proxima_acao.label, 'Registrar localização');
  assert.notEqual(descExt.proxima_acao.estilo, 'ok');

  // Soma das colunas == soma da matriz == total da frota (zero duplicidade)
  const gv = calcularGestaoVista(tipos, cils, []);
  const somaColunas = gv.etapas.reduce((s, e) => s + e.qtd, 0);
  const somaMatriz = gv.matriz.reduce((s, l) => s + l.total_qtd, 0);
  assert.equal(somaColunas, 5);
  assert.equal(somaMatriz, 5);
  assert.equal(gv.resumo.total_cilindros, 5);
  assert.equal(gv.resumo.gas_aferido_m3, 2.9); // 0.5 (cheio) + 0 (vazio) + 2.4 (residual); os 2 sem aferição ficam fora
  assert.equal(gv.resumo.sem_afericao_qtd, 2);
  assert.equal(classificarEtapaCilindro(cils[4]), 'residual');
});

test('Onda 2: matriz de elegibilidade por operação, uso interno e provisórios sem duplicar patrimônio', () => {
  const tipos = [{ codigo: 'T', nome: 'T', m3: 7.8, ordem: 7 }];
  const pronto = { id: 1, codigo: 'PB-1001', tipo: 'T', m3: 7.8, localizacao: 'na_play', condicao_op: 'cheio', situacao_com: 'disponivel' };
  const vazio = { id: 2, codigo: 'PB-1002', tipo: 'T', m3: 7.8, localizacao: 'na_play', condicao_op: 'vazio', situacao_com: 'disponivel' };
  const noCli = { id: 3, codigo: 'PB-1003', tipo: 'T', m3: 7.8, localizacao: 'no_cliente', condicao_op: 'cheio', situacao_com: 'em_comodato', cliente_id: 9 };
  const usoInt = { id: 4, codigo: 'PB-1004', tipo: 'T', m3: 7.8, localizacao: 'na_play', condicao_op: 'parcial', gas_m3: 4.0, situacao_com: 'uso_interno' };
  const extr = { id: 5, codigo: 'PB-1005', tipo: 'T', m3: 7.8, localizacao: 'desconhecida', condicao_op: 'extraviado', situacao_com: 'sem_vinculo' };

  assert.equal(elegivelParaOperacao(pronto, 'entregar'), true);
  assert.equal(elegivelParaOperacao(pronto, 'uso_interno'), true);
  assert.equal(elegivelParaOperacao(pronto, 'recolher'), false);
  assert.equal(elegivelParaOperacao(vazio, 'entregar'), false);
  assert.equal(elegivelParaOperacao(vazio, 'encher'), true);
  assert.equal(elegivelParaOperacao(noCli, 'recolher'), true);
  assert.equal(elegivelParaOperacao(noCli, 'troca_entrada'), true);
  assert.equal(elegivelParaOperacao(noCli, 'entregar'), false);
  assert.equal(elegivelParaOperacao(usoInt, 'entregar'), false);
  assert.equal(elegivelParaOperacao(usoInt, 'uso_interno'), false);
  assert.equal(elegivelParaOperacao(extr, 'localizar'), true);
  assert.equal(elegivelParaOperacao(extr, 'entregar'), false);

  assert.equal(classificarEtapaCilindro(usoInt), 'uso_interno');

  // Provisório aparece apenas na coluna aguardando_id, sem inflar total_cilindros patrimoniais
  const gv = calcularGestaoVista(tipos, [pronto, usoInt], [{ id: 1, codigo_temp: 'PROV-0001', tipo_estimado: 'T', gas_m3_aferido: 1.5 }]);
  assert.equal(gv.resumo.total_cilindros, 2);
  const colProv = gv.etapas.find((e) => e.id === 'aguardando_id');
  assert.equal(colProv.qtd, 1);
  assert.equal(colProv.gas_aferido_m3, 1.5);
});
