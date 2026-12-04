import test from 'node:test';
import assert from 'node:assert/strict';
import {
  somarDias, diasEntre, prazoComodato, situacaoComodato, situacaoTeste, semAcento,
} from '../src/regras.js';

test('datas e comodato: prazo, prorrogação e atraso', () => {
  assert.equal(somarDias('2026-12-01', 5), '2026-12-06');
  assert.equal(diasEntre('2026-12-01', '2026-12-07'), 6);
  const k = { entregue_em: '2026-12-01', dias_livres: 5, prorrogacao_dias: 2, diaria: 100, termo_aceite_em: '2026-12-01' };
  assert.equal(prazoComodato(k), '2026-12-08');
  const s = situacaoComodato(k, '2026-12-10');
  assert.equal(s.diasAtraso, 2);
  assert.equal(s.vencido, true);
  assert.equal(s.situacao, 'vencido');
});

test('teste hidrostático: vencido, a vencer, ok e sem registro', () => {
  assert.equal(situacaoTeste('2026-11-01', '2026-11-30', 90), 'vencido');
  assert.equal(situacaoTeste('2027-01-15', '2026-11-30', 90), 'a_vencer');
  assert.equal(situacaoTeste('2028-05-01', '2026-11-30', 90), 'ok');
  assert.equal(situacaoTeste(null, '2026-11-30', 90), 'sem_registro');
});

test('normalização sem acento para busca de clientes e cilindros', () => {
  assert.equal(semAcento('Curitiba — São José dos Pinhais'), 'curitiba — sao jose dos pinhais');
});
