import test from 'node:test';
import assert from 'node:assert/strict';
import {
  somarDias, diasEntre, prazoComodato, situacaoComodato, situacaoTeste,
  volumeCilindro, precoUnitario, precoFicha, resumoMargem, lerComposicao, semAcento,
} from '../src/regras.js';
import { detectarEmbalagem } from '../src/olist.js';

test('datas e comodato: prazo, atraso e diárias', () => {
  assert.equal(somarDias('2026-12-01', 5), '2026-12-06');
  assert.equal(diasEntre('2026-12-01', '2026-12-07'), 6);
  const k = { entregue_em: '2026-12-01', dias_livres: 5, prorrogacao_dias: 2, diaria: 100, termo_aceite_em: '2026-12-01' };
  assert.equal(prazoComodato(k), '2026-12-08');
  const s = situacaoComodato(k, '2026-12-10');
  assert.equal(s.diasAtraso, 2);
  assert.equal(s.valorDiarias, 200);
  assert.equal(s.aLancar, 200);
  assert.equal(s.vencido, true);
  assert.equal(s.situacao, 'vencido');
});

test('teste hidrostático: vencido, a vencer e ok', () => {
  assert.equal(situacaoTeste('2026-11-01', '2026-11-30', 90), 'vencido');
  assert.equal(situacaoTeste('2027-01-15', '2026-11-30', 90), 'a_vencer');
  assert.equal(situacaoTeste('2028-05-01', '2026-11-30', 90), 'ok');
  assert.equal(situacaoTeste(null, '2026-11-30', 90), 'sem_registro');
});

test('volume real de gás m³ nos cilindros (cheio, vazio, parcial medido e legado)', () => {
  assert.equal(volumeCilindro({ gas: 'cheio', gas_m3: null }, 7.8), 7.8);
  assert.equal(volumeCilindro({ gas: 'vazio', gas_m3: 7.8 }, 7.8), 0);
  assert.equal(volumeCilindro({ gas: 'parcial', gas_m3: 3.25 }, 7.8), 3.25);
  assert.equal(volumeCilindro({ gas: 'parcial', gas_m3: 99 }, 7.8), 7.8);
  assert.equal(volumeCilindro({ gas: 'parcial', gas_m3: null }, 5.3), 2.65);
});

test('precificação de ficha técnica e semáforo de margem', () => {
  assert.equal(precoUnitario({ pacote_preco: 95, pacote_qtd: 50 }), 1.9);
  const p = { perda_pct: 8, valor_hora: 80, bloco_minutos: 15, margem_pct: 15, arredondar_para: 1 };
  const calc = precoFicha([{ pacote_preco: 100, pacote_qtd: 50, quantidade: 25, aplica_perda: 1 }], 30, 20, p);
  // materiais=50, perda=4, maoDeObra=40 (2 blocos * 20), entrega=20 -> custoBase=114 -> +15%=131.1 -> ceil=132
  assert.equal(calc.materiais, 50);
  assert.equal(calc.perda, 4);
  assert.equal(calc.maoDeObra, 40);
  assert.equal(calc.custoBase, 114);
  assert.equal(calc.preco, 132);

  const mgOk = resumoMargem(calc.custoBase, calc.preco, 132);
  assert.equal(mgOk.nivel, 'ok');
  const mgAlerta = resumoMargem(calc.custoBase, calc.preco, 120);
  assert.equal(mgAlerta.nivel, 'alerta');
  const mgErro = resumoMargem(calc.custoBase, calc.preco, 100);
  assert.equal(mgErro.nivel, 'erro');
});

test('normalização sem acento e leitura de composição', () => {
  assert.equal(semAcento('Unicórnio Mágico 15º'), 'unicornio magico 15º');
  const comp = lerComposicao('02 Baldo 18" Game 241485\n01 Personalizacao');
  assert.equal(comp[0].qtd, 2);
  assert.equal(comp[0].codigo, '241485');
  assert.equal(comp[1].so_personalizacao, true);
});

test('detecção de embalagem Olist (pct → uni, m, g, ml)', () => {
  assert.deepEqual(detectarEmbalagem('BALÃO LATEX 16 CANDY AMARELO (PASTEL MATE) C /25', 'PCT'), { qtd: 25, unidade: 'un', confirmado: true });
  assert.deepEqual(detectarEmbalagem('BALÃO LATEX 12 PRETO C/ 50', 'PCT'), { qtd: 50, unidade: 'un', confirmado: true });
  assert.deepEqual(detectarEmbalagem('FITILHO VERDE ROLO C/ 150 M', 'RL'), { qtd: 150, unidade: 'm', confirmado: true });
  assert.deepEqual(detectarEmbalagem('CONFETE COLORIDO PACOTE COM 400G', 'PCT'), { qtd: 400, unidade: 'g', confirmado: true });
  assert.deepEqual(detectarEmbalagem('CONWIN ADESIVO MESA PEQUENO C/108 UNID', 'PCT'), { qtd: 108, unidade: 'un', confirmado: true });
  assert.deepEqual(detectarEmbalagem('BALÃO METALIZADO 43 RENA 3 D', 'PCT'), { qtd: 1, unidade: 'un', confirmado: false });
});
