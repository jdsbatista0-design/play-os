# Resultado dos testes

Rodado em 29/12/2026 depois de juntar as 93 mudanças publicadas no mesmo dia, no ramo `reestruturacao/v6`, em banco isolado em memória (nada toca produção).

`npm test` roda a suíte duas vezes: no esquema criado pelo código e numa **cópia vazia da estrutura do D1 de produção** (v39, copiada só por leitura em 29/12 às 17:40, `teste/esquema_producao.sql`) migrada para a v40. Nada é gravado na produção.

| Rodada | Testes | Passaram | Falharam |
|---|---|---|---|
| Esquema do código | 177 | 177 | 0 |
| Esquema real de produção | 177 | 177 | 0 |

Linha de base no código publicado (commit 626887f), antes de qualquer mudança: 97 testes, 92 passando e 5 falhando; as 5 falhas eram defeitos reais, corrigidos na Fase 1. Nenhum teste antigo foi apagado. Três asserções antigas foram reescritas porque a regra mudou por pedido do briefing (não para esconder erro): número do Gestor passou a ser opcional (2 asserções) e a ordem do menu passou a ser a dos 11 módulos (1 asserção).

## Os 45 cenários do briefing (item 24)

| # | Cenário | Onde está o teste |
|---|---|---|
| 01–03 | Pacote fechado, balão unitário, acessório | fase2 · 01–03 |
| 04–05 | Balão cheio com ar e com gás | fase2 · 04–05 |
| 06–07 | Decoração personalizada e com vinil | fase2 · 06–07; fase3 · 06, 13, 24… |
| 08 | Gás com comodato | fase2 · 08–10, 12; fase3 · 08 e 14 |
| 09 | Troca livre | fase2 · 08–10, 12 |
| 10 | Traz e enche | fase2 · 08–10, 12 |
| 11 | Pedido misto | fase2 · 11, 13–15 |
| 12 | Vários cilindros | fase2 · 08–10, 12 |
| 13 | Venda com entrega | fase2 · 11, 13–15; fase3 · entrega na rua |
| 14 | Retirada na loja | fase2 · 11, 13–15; fase3 · 08 e 14 |
| 15 | Montagem externa | fase2 · 11, 13–15 |
| 16–17 | Sinal e pagamento parcial | fase2 · 16–17 |
| 18–20 | Desconto pedido, recusado, preço manipulado | fase2 · 18–20 |
| 21 | Cancelamento antes da separação | fase2 · 21; fase4 · 21 e 37 |
| 22 | Cancelamento depois da separação | fase3 · 22; cenarios · 22–23 |
| 23 | Cancelamento com produção iniciada | cenarios · 22–23 |
| 24 | Reposição de balão estourado | fase3 · 24; cenarios · 25 e 14.4 |
| 25 | Devolução de material não usado | cenarios · 25 e 14.4 |
| 26–27 | Divergência de inventário e aprovação do ajuste | fase4 · 26–27 |
| 28–30 | Cilindro com residual, vazio, não medido | cenarios · 28–30; regras_negocio · Regra 4; regras_complementares · Regras 4 e 5 |
| 31 | Contrato vencido | bloqueadores_simulacao · contratos_vencidos; os_sla_caca |
| 32 | Renovação de contrato | bloqueadores_simulacao · C5 |
| 33 | Prorrogação recusada | fase6 · central de aprovações; regras_complementares · Regra 8 |
| 34 | Cliente ausente | fase3 · entrega na rua; cenarios · 35–36 |
| 35 | Reagendamento | cenarios · 35–36 |
| 36 | Entrega com comprovante | cenarios · 35–36; auditoria_massiva_e2e |
| 37 | Falta de material | fase3 · 37; fase4 · 21 e 37 |
| 38 | Clique duplo em finalizar | fase2 · 38 |
| 39 | Dois usuários no mesmo saldo | cenarios · 39 |
| 40 | Acesso sem permissão | fase1 · montagem/motorista; fase2 · Permissões; fase7 · busca; antifraude_equipe |
| 41 | Recompra de cliente recorrente | fase5 · 41 |
| 42 | Lead vira cliente | cenarios · 42 |
| 43 | Orçamento vira pedido | fase2 · 43–45 |
| 44 | Preço muda sem mexer no histórico | fase2 · 43–45 |
| 45 | Pedido sem número do Gestor | fase2 · 43–45; os_sla_caca 5.1 |

Arquivos novos: `fase1_correcoes`, `fase2_pedido_unico`, `fase3_operacao`, `fase4_estoque`, `fase5_crm`, `fase6_gestao`, `fase7_busca_hoje`, `cenarios_briefing` (todos em `teste/`).

## Falhas encontradas e corrigidas pelos testes
- Aprovação pública do orçamento devolvia 403 sempre.
- Enviar e excluir contrato quebravam (coluna inexistente; exclusão apagava histórico).
- Prorrogação no fim de semana deixava contrato e comodato com datas diferentes.
- Editar capacidade de cilindro apagava o preço Final/Especial do gás.
- Custo de pacote saía na API para quem não é gestão.
- Perda pedida pela tela não baixava o estoque (só texto livre).
- Material de pedido cancelado depois da separação não voltava ao saldo.
- Reagendamento na rota deixava o pedido com a data antiga (aparecia como atrasado).
