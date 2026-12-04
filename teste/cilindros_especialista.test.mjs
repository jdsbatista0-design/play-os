import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validarEstado3D,
  proximaAcaoCilindro,
  calcularMatrizCapacidades,
  calcularUtilizacaoCilindro,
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
