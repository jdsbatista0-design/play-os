# Gestão de cilindros e gás — Play OS (Play Balão)

O `REGRAS.md` diz o que não pode acontecer. Este arquivo diz o que o sistema precisa fazer para a Play ser **gerida por números**, e não só controlada.

Cada nível abaixo responde uma pergunta de gestão. Para cada um há indicador com fórmula, dono, rito e alerta. As metas e os ritos vêm da gestão por números da Play Balão: matinal, revisão de segunda, fechamento do mês, regras zero e painel dos sócios.

---

## Princípios (valem para todos os níveis)

1. **Número de gestão não se digita.** Ele sai do que a operação já registrou. O painel só lê.
2. **Vazio é "não lançado", não zero.** Gás não medido aparece como pendência, nunca como 0 m³.
3. **O time é cobrado por atividade; preço, margem e caixa são dos sócios.** A matinal mostra só os números do time.
4. **Todo número mostra de onde veio.** Estimativa leva [E].
5. **Toda exceção tem dono e prazo.** Alerta sem dono não existe.
6. **Separação de funções.** Quem cobra não abona. Quem entrega não mede o gás. Quem conta o inventário não aprova o ajuste.

---

## Os 10 níveis

| Nível | Pergunta que responde | No Play OS hoje |
|---|---|---|
| 1. Registro | Onde está cada cilindro e quem mexeu? | ✅ Existe |
| 2. Regras | O que não pode acontecer está travado? | ❌ Pacote pronto em REGRAS.md + 11 testes |
| 3. Balanço físico | O que o sistema diz bate com o que existe? | ⚠️ Inventário existe; balanço de gás não |
| 4. Fila do dia | O que cada pessoa tem que fazer hoje? | ⚠️ Rotas e avisos de recolhimento existem; fila por pessoa não |
| 5. Ritos | A matinal e a revisão saem prontas? | ❌ |
| 6. Margem do hélio | Quanto a Play ganha em cada m³? | ❌ Não existe nenhum R$ no sistema |
| 7. Frota | Cada cilindro rende o que custa? | ⚠️ Giro e parados existem, sem R$ |
| 8. Planejamento | O que vai faltar antes de faltar? | ❌ |
| 9. Clientes e recorrência | Quem precisa comprar de novo e quando? | ❌ Só custódia por cliente |
| 10. Governança | A Play funciona 90 dias sem o Jow? | ⚠️ Perfis e histórico existem; alçadas e relatório de exceções não |

---

## Nível 1 — Registro (existe, manter)

Cada cilindro tem código, tamanho, dono (Play, cliente ou fornecedor), onde está, gás e contrato. Cada movimento registra quem fez e quando. Não mexer.

## Nível 2 — Regras (ver REGRAS.md)

Prazo, diária, manômetro, enchimento com origem, nota do fornecedor e alçadas. Só passa para o nível 3 quando os 11 testes de `teste/regras_negocio.test.mjs` passarem.

## Nível 3 — Balanço físico: o sistema bate com o físico

- **Balanço de gás (m³), diário e semanal:**
  saldo inicial + entradas pelas notas − entregue a clientes + residual medido que voltou − uso interno (loja) − perda de enchimento = **saldo esperado**.
  Saldo medido (manômetro) − saldo esperado = **diferença**.
- **Inventário cíclico:** todo dia útil o sistema sorteia alguns cilindros para o Álvaro conferir (onde está + manômetro). A quantidade é calculada pelo tamanho da frota, para a volta completa fechar em cerca de um mês sem parar a operação. Cada divergência vai para a gestão.
- **Inventário de abertura:** no dia em que ligar, todos os cilindros são contados e medidos. Esse é o saldo inicial.
- **Indicadores:**
  - perda total % = diferença ÷ entradas do período
  - perda no enchimento % = Σ perda_m3 ÷ Σ m³ que saíram das origens
  - devoluções medidas % = devoluções com leitura ÷ devoluções (meta 100%)
  - cilindros divergentes no inventário cíclico
- **Regra zero nova (Álvaro):** cilindro devolvido sem leitura no fim do dia = 0.
- **Alerta:** perda da semana acima da meta (meta inicial de 2%, recalibrar depois de 4 semanas de dados) e divergência de inventário. Dono: Álvaro; quem decide: Jow.

## Nível 4 — Fila do dia: o sistema diz o que cada um faz hoje

Cada pessoa abre o sistema e vê **só a sua lista**, na ordem do que vence primeiro.

| Pessoa | Fila do dia |
|---|---|
| Álvaro (estoque) | Quantos cilindros de cada tamanho precisam estar cheios hoje e amanhã; devoluções a medir; conferência do inventário cíclico; teste hidrostático vencendo; o que mandar ao fornecedor |
| Wagner (motorista) | Rota com horário; retiradas vencidas; o que levar e o que trazer; assinaturas pendentes |
| Alzira (coordenação e cobrança) | Diárias a cobrar, com mensagem de WhatsApp pronta; contratos sem assinatura; pedidos de prorrogação aguardando o Jow; regras zero de ontem |
| Vendedoras (Karen, Ana Paula, Danyelle) | Clientes cujo cilindro volta hoje ou amanhã (hora de oferecer a próxima compra); clientes que devolveram e não compraram dentro do seu ciclo (lista "esfriando" automática) |
| Jow | Só exceções: aprovações pendentes e alertas |

**Regras zero do Play OS**, calculadas pelo sistema e mostradas na matinal:
- entrega ou retirada atrasada (Wagner) = 0
- saída sem contrato assinado = 0
- devolução sem leitura do manômetro (Álvaro) = 0
- saída de hélio sem nº do pedido = 0 (**depende da decisão 1**)

## Nível 5 — Ritos com números prontos

- **Matinal (15 min, Alzira conduz), bloco "Cilindros e gás" gerado pelo sistema:** regras zero de ontem (qual cilindro ou pedido, por quê, quem corrige hoje); retiradas e rota de hoje; cilindros cheios por tamanho contra a necessidade do dia; faltas de ontem.
- **Revisão de segunda (Alzira e Jow):**
  - m³ que saiu para clientes × m³ de uso interno (balões da loja). Essa é a resposta para "quanto sai em cilindro e quanto sai em balão".
  - perda %, devoluções medidas %
  - diárias geradas × cobradas × pagas
  - faltas, cilindros fora do prazo, aprovações dadas pelo Jow
- **Fechamento do mês (até o dia 10):** m³ do mês contra o mesmo mês do ano anterior, margem do hélio (nível 6), perda, giro da frota (nível 7) e o Placar do Time.
- O que o Play OS registra **não é redigitado** no placar das 17h.

## Nível 6 — Margem do hélio: quanto a Play ganha em cada m³ (depende da decisão 1)

- **Custo real do m³ = Σ valor das notas do fornecedor ÷ Σ m³ das notas**, no período. É um número calculado, não informado. Hoje há R$ 165 informado contra cerca de R$ 180 da auditoria. São R$ 15/m³, cerca de R$ 3,5 mil por mês sobre 234 m³ [E]. A nota resolve a dúvida.
- **Margem por saída** = valor cobrado − m³ entregue × custo real. Abrir por tamanho, por tabela (Final, Especial, Contrato), por cliente, por vendedora e por mês.
- **Margem do hélio do mês** (base do Placar do Time) = Σ receita de hélio − (m³ vendido + perda) × custo real.
  **A perda entra na conta do prêmio:** o time passa a ser guardião do gás.
- **Preço médio do T** (painel dos sócios) sai do sistema. Em outubro estava em R$ 1.992, contra R$ 2.574,80 da Final e R$ 1.944,80 da Especial: **o T está saindo praticamente pela Especial.**
- **Alçada de desconto dentro do sistema**, conforme a aprovada pelos sócios. A proposta de out/26 era: vendedora 0% em hélio; Alzira até 5%; acima disso, só os sócios. Confirmar. O sistema pede a aprovação e registra quem deu.
- **Desconto concedido no mês** = Σ (preço de tabela − valor cobrado).
- **Alertas:** venda abaixo da tabela sem aprovação; degrau de preço abaixo do custo (hoje o PC → PP da Final sai a R$ 148/m³, abaixo do custo); margem do mês abaixo da linha d'água do Placar.

## Nível 7 — Frota: cada cilindro é um ativo que precisa render

- **Giro:** ciclos por mês por cilindro e por tamanho; dias médios fora; tempo parado na Play cheio (capital parado) e vazio (esperando enchimento); parados há mais de 30, 60 e 90 dias (já existe em Giro e Parados).
- **Margem por cilindro no mês** = margem média por saída do tamanho × ciclos. Mostra quais tamanhos pagam o próprio custo.
- **Capital em risco:** cilindros vencidos no cliente × valor de reposição do tamanho (valores pendentes, ver REGRAS.md).
- **Dimensionamento por tamanho:** cilindros necessários = saídas por semana × dias médios fora ÷ 7 + margem de segurança.
  Isso decide entre **comprar cilindro novo ou acelerar o giro**. Exemplo: reduzir os dias fora de 8 para 6 libera 25% da frota.
- **Teste hidrostático:** calendário de vencimentos do ano e custo previsto.

## Nível 8 — Planejamento: o que vai faltar antes de faltar

- **Botão "Faltou" no balcão:** tamanho, cliente e o que aconteceu (levou outro tamanho ou perdeu a venda).
  A Play registra 13 faltas de produto por mês (meta: 10 no 4º tri/26 e 5 até o fim de 2027). O sistema mostra quantas são de hélio. Se todas forem venda perdida, são cerca de R$ 4,8 mil por mês, com ticket médio de R$ 370 [E].
- **Previsão semanal por tamanho** = média das últimas semanas × peso do mês (pedidos do mesmo mês do ano anterior: dez 392, jan 197) + agendados.
- **Plano de enchimento:** quinta à tarde o sistema diz quantos cilindros de cada tamanho precisam estar cheios para sexta.
  Sábado é fechado. Em feriado na sexta (25/12, 01/01, 26/03), a quinta vira a "sexta forte".
- **Estoque de gás:**
  - em m³ e em **dias de cobertura** = estoque ÷ consumo médio diário
  - **ponto de pedido** ao fornecedor = consumo diário × prazo de entrega + segurança
  - sugestão de pedido para a White Martins
- **Caixa do gás:** compra prevista contra o caixa mínimo de governança (R$ 60 mil). O alerta vai para os sócios antes de comprar.

## Nível 9 — Clientes e recorrência

- **Ciclo de recompra** de cada cliente (dias entre compras). Passou do ciclo, vai para a lista da vendedora.
- **A devolução é o momento da venda:** quando o cilindro volta, a vendedora do cliente recebe "ofereça a próxima".
- **Contratos com empresas e revenda (4 T/mês):** consumo real contra o contratado, com alerta quando cair.
- **Diárias por cliente:** quem sempre atrasa e quanto está em aberto.
  **Regra de crédito:** cliente com diária em aberto não leva cilindro novo sem aprovação.
- **Pontos Play Balão** (depende da decisão 2): estoque mínimo e máximo de cilindros por ponto, reposição na rota do Wagner e giro por ponto.
- **Clientes compradores de hélio por mês** (painel dos sócios) saem do sistema.

## Nível 10 — Governança: a Play funciona 90 dias sem o Jow

- **Alçadas no sistema** (quem pode o quê e até quanto): desconto, prorrogação, abono, baixa, ajuste de inventário e data passada.
  O pedido vai para aprovação no celular do Jow. Enquanto isso, vale a regra padrão (a diária continua correndo).
- **Relatório semanal de exceções para os sócios:** tudo que fugiu da regra (quem, o quê, quanto em R$), aprovações dadas, perdas e divergências.
- **Gatilhos com dono:**
  - perda acima da meta
  - margem abaixo da linha d'água
  - caixa projetado abaixo de R$ 60 mil
  - faltas acima de 10 no mês
  - cliente de contrato abaixo do consumo
- **Painel dos sócios:** a parte de hélio e cilindros (preço médio do T, faltas, clientes compradores, contratos com empresas, Pontos ativos) é alimentada pelo sistema.
- **Contingência:** backup do banco e roteiro de papel por 1 dia se o sistema cair, lançado no dia seguinte.

---

## Indicadores (resumo)

| Indicador | Fórmula | Dono | Quando |
|---|---|---|---|
| Perda total % | (esperado − medido) ÷ entradas | Álvaro | semana |
| Perda no enchimento % | Σ perda_m3 ÷ Σ saiu das origens | Álvaro | semana |
| Devoluções medidas % | com leitura ÷ total | Álvaro | dia |
| Entregas atrasadas | rota vencida e não concluída | Wagner | dia |
| Saídas sem contrato assinado | contagem | Wagner / Alzira | dia |
| Diárias geradas, cobradas e pagas | R$ | Alzira | semana |
| m³ cliente × m³ loja | Σ saídas × Σ uso interno | Jow | semana |
| Custo real do m³ | Σ R$ notas ÷ Σ m³ notas | Jow | mês |
| Margem do hélio | receita − (m³ vendido + perda) × custo real | Jow | mês |
| Preço médio do T | Σ R$ dos T ÷ nº de T | Jow | semana |
| Desconto concedido | Σ (tabela − cobrado) | Jow | semana |
| Giro por tamanho | saídas ÷ cilindros do tamanho | Álvaro | mês |
| Faltas de hélio | botão "Faltou" | Alzira | semana |
| Dias de cobertura de gás | estoque ÷ consumo diário | Álvaro | dia |

---

## Ordem de construção (no calendário da Play)

| Quando | O quê | Por quê |
|---|---|---|
| **Dezembro (pico: 392 pedidos no ano passado)** | Níveis 2 e 3 **em paralelo ao papel**: inventário de abertura com manômetro; o Álvaro registra enchimentos e devoluções medidas | Não trocar o papel pelo sistema no mês mais cheio. Aprender sem risco |
| **Janeiro (baixa: 197 pedidos; ERP no ar em 19/01; fim do talão)** | Ligar de vez: níveis 2, 3 e 4, com as regras zero valendo | Uma mudança só para o time: sistema novo e ERP juntos |
| **Fevereiro** | Níveis 5 e 6: ritos automáticos e margem | Depende da decisão 1 |
| **Março** | Níveis 7 e 8: frota e planejamento, com 2 meses de dados reais | A tempo da decisão de 31/03 sobre a meta de R$ 150 mil por mês |
| **Abril** | Níveis 9 e 10: clientes, contratos, Pontos e governança | A tempo da decisão de 30/04 sobre o vendedor externo (4 contratos e 5 Pontos) |

---

## Decisões pendentes (do Jow)

1. **Valor na saída:** o Play OS registra, em cada saída de hélio, o nº do pedido, a tabela (Final, Especial ou Contrato) e o valor cobrado? É só um campo, sem integração com o Olist. **Sem isso, os níveis 6, 7 e 9 não existem.**
2. **Pontos Play Balão:** os Pontos vão ficar com cilindros da Play?
3. **Custo do m³:** passa a ser calculado pelas notas do fornecedor, em vez de um número fixo?
4. **Prêmio do time sobre a margem depois da perda:** a perda de gás desconta do Placar do Time?
5. Ainda pendentes do REGRAS.md: pressão de cheio de cada tamanho e valor de reposição por tamanho.
