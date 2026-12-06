# Regras do negócio — Play OS (Play Balão)

Este arquivo é a fonte de verdade do sistema. Toda mudança no Play OS precisa respeitar estas regras.

- Cada regra tem teste em `teste/regras_negocio.test.mjs`. **Não altere esses testes para fazê-los passar: altere o código.**
- Regra nova ou mudança de regra só com aprovação do Jow, registrada aqui com a data.
- Uma mudança por commit. Todos os testes (`npm test`) passando antes de publicar.
- Publicar primeiro num ramo de teste. O `main` (produção) só depois do Jow ver funcionando.
- Não mexer no visual sem pedido.

---

## 1. Escopo

- O Play OS cuida **só de cilindros e gás hélio**: receber do fornecedor, encher, separar e entregar, contrato, cobrar atraso e renovar prazo, retiradas e controle do gás que volta.
- **Sem decoração.** A única exceção é o "Uso Interno": gás gasto na própria loja para encher balões. Ele continua, porque é o que mostra quanto do hélio sai em balão.
- **Sem Olist.** Nenhuma tela ou API pode exigir pedido ou número do Olist. Nota fiscal e faturamento continuam no Olist, fora do sistema.

## 2. Tamanhos oficiais (iguais às tabelas de preço — confirmados pelo Jow em dez/2026)

| Código | Nome | m³ |
|---|---|---|
| K50 | Kit 50 | 0,5 |
| G | G | 1,0 |
| PC | PC | 1,5 |
| PP | PP | 2,2 |
| Q | Q | 2,8 |
| R | R | 5,3 |
| T | T | 7,8 |

## 3. Comodato (cilindro com o cliente)

- **5 dias livres** corridos depois do dia da entrega.
- Se o prazo final cair no **sábado ou domingo, passa para segunda**. Vale também para prazo prorrogado.
- Depois do prazo: **R$ 30 por dia**. Sem caução.
- Dias livres e diária são parâmetros que a gestão edita na tela de Configurações. O texto do contrato usa sempre o valor do parâmetro.
- **Migração obrigatória:** o banco de produção foi criado com diária 100. Ao subir a versão do esquema, trocar a diária de 100 para 30.

## 4. Gás

- O gás é medido pelo **manômetro, em bar**.
- Cada tamanho tem uma **pressão de cheio** (`bar_cheio`, coluna em `cilindro_tipos`), editável em Configurações. **PENDENTE:** o Jow vai informar os valores de cada tamanho.
- Conversão: **m³ = capacidade × bar lido ÷ bar de cheio**. O resultado fica entre 0 e a capacidade e é arredondado em 2 casas. Função pura em `src/regras.js`: `m3PeloManometro(capacidadeM3, barLido, barCheio)`.
- **Todo cilindro que volta** (devolução, retirada, troca ou recebimento) **exige a leitura em bar** (campo `bar`). Ler 0 bar é válido e significa vazio. Não existe "vazio" por padrão.
- "Não medi" só é aceito com motivo (`nao_aferido: true` + `motivo`). O cilindro vira pendência da gestão até alguém medir.
- O gás que sobra no cilindro devolvido **é da Play**. Não gera crédito ao cliente.
- **Enchimento na Play** (`preparacao`): sempre a partir de um **cilindro de origem**. Informar `cilindro_origem`, `bar_origem_antes`, `bar_origem_depois` e a leitura do destino depois (`bar`).
  - A origem perde os m³ que saíram e o destino ganha os m³ que entraram.
  - **Perda = m³ que saíram da origem − m³ que entraram no destino.** Ela é gravada em `perda_m3` e aparece no painel.
  - Em lote: uma origem para vários destinos.
- **Entrada do fornecedor** (`retorno_fornecedor`): **fornecedor**, **nº da nota fiscal obrigatório** (campo `nota`), m³ pela leitura do manômetro, custo por m³ (parâmetro `custo_m3`, padrão R$ 165) e os cilindros que chegaram.
- Não existe "marcar como cheio" sem origem ou sem nota, nem em lote. "Localizar como cheio" só com origem informada ou só para gestão, com motivo.
- **Nas telas:** Receber, Trocar, Devolução e Retirada concluída na loja pedem a leitura em bar. Encher pede o cilindro de origem, as leituras da origem (antes e depois) e a leitura do destino. Retorno do fornecedor pede a leitura e o nº da nota. O sistema mostra na hora os m³ calculados. Em Configurações ficam a pressão de cheio de cada tamanho, os dias livres, a diária e o custo do m³.

## 5. Pessoas e permissões

| Quem | Faz |
|---|---|
| **Álvaro — estoque** (hélio e cilindros) | Recebe do fornecedor, enche, separa, recebe a devolução na loja e **mede o gás**, e faz o fechamento do dia (o sistema bate com o físico) |
| **Wagner — motorista** (entregas e coletas) | Entrega e retira na rua e coleta a assinatura. O cilindro que ele retira volta como "em transporte" até o Álvaro receber e medir |
| **Alzira — coordenação e cobrança** | Cobra as diárias, acompanha contrato sem assinatura e pedido de prorrogação. **Não abona** |
| **Gestão (Jow)** | É o único que **prorroga prazo, abona diária, registra operação com data passada e encerra contrato com cilindro ainda no cliente**. Sempre com motivo no histórico |

- O operador pode **pedir** prorrogação. O pedido fica pendente até o Jow aprovar pelo celular. **Enquanto não aprova, a diária continua correndo.**
- Quem cobra o atraso não pode perdoar o atraso.

## 6. Contrato

- **Cilindro não fica na rua sem contrato assinado.** Cliente recorrente (decoradora, lojista) pode ter um contrato-mãe, assinado uma vez, que cobre todas as entregas.
- A assinatura inclui o aceite "**recebi a entrega técnica e o manual de uso**". No sábado a Play não atende, então o cliente precisa sair sabendo usar.
- O indicador de contratos assinados conta todo cilindro que saiu sem assinatura, mesmo depois que ele voltou.
- **PENDENTE:** valor de reposição por tamanho. Hoje o contrato cobra R$ 2.500 de reposição para qualquer cilindro, do Kit 50 ao T.

## 7. Cobrança de atraso (próxima etapa)

- Tela "Diárias a cobrar" com cliente, cilindro, dias de atraso, valor, botão com mensagem de WhatsApp pronta e as marcações "cobrado" e "pago".
- Abonar a diária: só a gestão, com motivo.

## 8. Painel do dono (próxima etapa)

- **Balanço semanal de gás**: saldo inicial + entradas do fornecedor − entregue a clientes + residual que voltou − uso interno = saldo esperado. Saldo medido no inventário − saldo esperado = perda, em m³ e em R$ pelo custo.
- **Placar**: m³ que saiu para clientes, m³ de uso interno (balões), perda %, diárias a cobrar (R$) e cilindros fora do prazo.

---

### Histórico de decisões

- Dez/2026 — Gestão do sistema detalhada em GESTAO.md (10 níveis).
- Dez/2026 — Só cilindros e gás, sem decoração e sem Olist. 5 dias livres, R$ 30/dia, fim de semana passa para segunda. Gás medido no manômetro (bar). O gás que sobra é da Play. Tamanhos oficiais confirmados (0,5 · 1 · 1,5 · 2,2 · 2,8 · 5,3 · 7,8). Prorrogação, abono, data passada e encerramento com cilindro no cliente: só o Jow.
