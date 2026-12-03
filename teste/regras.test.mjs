import test from 'node:test';
import assert from 'node:assert/strict';
import {
  num, hojeBR, agoraBR, somarDias, diasEntre, diaDaSemana, ajustarFimDeSemana, limiteBase, novoLimite,
  atrasoItem, contaSaida, m3DaPressao, pressaoValida, nivelGas, situacaoTeste, telefoneWhats,
  textoTermo, resumoTamanhos, docValido, msgCobranca,
} from '../src/regras.js';

test('números no formato brasileiro', () => {
  assert.equal(num('1.234,56'), 1234.56);
  assert.equal(num('150,5'), 150.5);
  assert.equal(num('200'), 200);
  assert.equal(num(''), 0);
  assert.equal(num('abc'), 0);
});

test('hoje e agora no horário de Brasília', () => {
  // 02/12/2026 01:30 UTC = 01/12/2026 22:30 em Brasília
  const ms = Date.UTC(2026, 11, 2, 1, 30);
  assert.equal(hojeBR(ms), '2026-12-01');
  assert.equal(agoraBR(ms), '2026-12-01 22:30:00');
});

test('fim de semana passa para segunda', () => {
  assert.equal(diaDaSemana('2026-12-05'), 6); // sábado
  assert.equal(ajustarFimDeSemana('2026-12-05'), '2026-12-07');
  assert.equal(ajustarFimDeSemana('2026-12-06'), '2026-12-07');
  assert.equal(ajustarFimDeSemana('2026-12-04'), '2026-12-04');
  assert.equal(ajustarFimDeSemana('2026-12-05', false), '2026-12-05');
});

test('limite: 5 dias livres depois da entrega, com a regra do fim de semana', () => {
  // entrega segunda 30/11 → 5º dia é sábado 05/12 → passa para segunda 07/12
  assert.equal(limiteBase({ entregue_em: '2026-11-30 10:00:00', dias_livres: 5, fim_de_semana: 1 }), '2026-12-07');
  // com a regra desligada fica no sábado
  assert.equal(limiteBase({ entregue_em: '2026-11-30 10:00:00', dias_livres: 5, fim_de_semana: 0 }), '2026-12-05');
  // entrega quarta 02/12 → segunda 07/12 (dia útil, não muda)
  assert.equal(limiteBase({ entregue_em: '2026-12-02', dias_livres: 5, fim_de_semana: 1 }), '2026-12-07');
  assert.equal(limiteBase({ entregue_em: null, dias_livres: 5 }), null);
});

test('renovação conta do limite ou de hoje, o que for depois', () => {
  // ainda no prazo: +3 a partir do limite 07/12 → 10/12
  assert.equal(novoLimite('2026-12-07', '2026-12-04', 3), '2026-12-10');
  // já atrasada: +3 a partir de hoje 09/12 → 12/12 (sábado) → segunda 14/12
  assert.equal(novoLimite('2026-12-07', '2026-12-09', 3), '2026-12-14');
});

test('renovar depois do vencimento não apaga a diária que já venceu', () => {
  const renov = [{ id: 1, data: '2026-12-09', novo_limite: '2026-12-14' }];
  // voltou 16/12: atrasou 07→09 (2 dias) + 14→16 (2 dias)
  assert.deepEqual(atrasoItem('2026-12-07', renov, '2026-12-16'), { limite: '2026-12-14', dias: 4 });
  // voltou 08/12, antes da renovação: só 1 dia
  assert.deepEqual(atrasoItem('2026-12-07', renov, '2026-12-08'), { limite: '2026-12-07', dias: 1 });
  // renovação no prazo não gera atraso
  assert.deepEqual(atrasoItem('2026-12-07', [{ id: 1, data: '2026-12-05', novo_limite: '2026-12-10' }], '2026-12-10'), { limite: '2026-12-10', dias: 0 });
});

test('conta da saída: diária por cilindro até cada um voltar, pagamentos e situação', () => {
  const saida = { status: 'na_rua', entregue_em: '2026-11-30 09:00:00', dias_livres: 5, diaria: 100, fim_de_semana: 1, aceite_em: 'x' };
  const itens = [
    { id: 1, situacao: 'devolvido', devolvido_em: '2026-12-08 15:00:00' }, // 1 dia
    { id: 2, situacao: 'na_rua' }, // até hoje 10/12 → 3 dias
    { id: 3, situacao: 'devolvido', devolvido_em: '2026-12-07 09:00:00' }, // no prazo
  ];
  const lanc = [{ tipo: 'pagamento', valor: 100 }];
  const c = contaSaida(saida, itens, [], lanc, '2026-12-10');
  assert.equal(c.limite, '2026-12-07');
  assert.equal(c.porItem[1].dias, 1);
  assert.equal(c.porItem[2].dias, 3);
  assert.equal(c.porItem[3].dias, 0);
  assert.equal(c.diarias, 400);
  assert.equal(c.saldo, 300);
  assert.equal(c.situacao, 'atrasada');
  assert.equal(c.naRua, 1);
  // no prazo
  const c2 = contaSaida(saida, [{ id: 9, situacao: 'na_rua' }], [], [], '2026-12-06');
  assert.equal(c2.situacao, 'vence_amanha');
  assert.equal(c2.saldo, 0);
  // todos voltaram e pagou tudo → pronta para encerrar
  const c3 = contaSaida(saida, [{ id: 1, situacao: 'devolvido', devolvido_em: '2026-12-08' }], [], [{ tipo: 'pagamento', valor: 100 }], '2026-12-10');
  assert.equal(c3.saldo, 0);
  assert.equal(c3.situacao, 'encerrar');
  // perdido: diária para no dia da perda e soma a indenização
  const c4 = contaSaida(saida, [{ id: 1, situacao: 'perdido', perdido_em: '2026-12-09' }], [], [{ tipo: 'indenizacao', valor: 2000 }], '2026-12-20');
  assert.equal(c4.diarias, 200);
  assert.equal(c4.saldo, 2200);
});

test('manômetro → m³ com a correção do hélio', () => {
  assert.equal(m3DaPressao(200, 7.8, 200), 7.8);
  assert.equal(m3DaPressao(0, 7.8, 200), 0);
  const meio = m3DaPressao(100, 7.8, 200);
  // meio manômetro dá um pouco mais que metade (o hélio comprime menos que gás ideal)
  assert.ok(meio > 3.9 && meio < 4.2, `meio = ${meio}`);
  assert.equal(nivelGas(7.8, 7.8), 'cheio');
  assert.equal(nivelGas(7.5, 7.8), 'cheio');
  assert.equal(nivelGas(meio, 7.8), 'parcial');
  assert.equal(nivelGas(0.1, 7.8), 'vazio');
  assert.equal(pressaoValida('', 200), 'Informe a pressão do manômetro (bar).');
  assert.match(pressaoValida(2000, 200), /acima do normal/);
  assert.equal(pressaoValida('150,5', 200), null);
});

test('teste hidrostático', () => {
  assert.equal(situacaoTeste(null, '2026-12-02'), 'sem_registro');
  assert.equal(situacaoTeste('2026-12-01', '2026-12-02'), 'vencido');
  assert.equal(situacaoTeste('2027-01-15', '2026-12-02', 90), 'a_vencer');
  assert.equal(situacaoTeste('2028-01-15', '2026-12-02', 90), 'ok');
});

test('WhatsApp, termo e textos', () => {
  assert.equal(telefoneWhats('(41) 99999-8888'), '5541999998888');
  assert.equal(telefoneWhats('5541999998888'), '5541999998888');
  assert.equal(telefoneWhats('9999'), null);
  assert.equal(textoTermo('Cliente: {cliente} / {x}', { cliente: 'Ana' }), 'Cliente: Ana / {x}');
  assert.equal(resumoTamanhos(['T', 'T', 'G']), '2 T e 1 G');
  assert.equal(docValido('529.982.247-25'), true);
  assert.equal(docValido('111.111.111-11'), false);
  assert.equal(docValido('11.222.333/0001-81'), true);
  const m = msgCobranca({ cliente: 'MARIA SILVA', codigos: 'PB-0001', limite: '2026-12-07', dias: 3, diaria: 100, saldo: 300, pix: 'chave' });
  assert.match(m, /Olá, Maria!/);
  assert.match(m, /R\$\s?300,00/);
  assert.match(m, /Pix: chave/);
});

test('datas: somar e contar dias', () => {
  assert.equal(somarDias('2026-12-30', 3), '2027-01-02');
  assert.equal(diasEntre('2026-12-30', '2027-01-02'), 3);
});
