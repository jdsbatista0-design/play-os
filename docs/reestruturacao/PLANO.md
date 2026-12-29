# Play OS — Plano de execução da reestruturação

Princípio: evoluir o que está no ar, sem reescrever. Cada fase termina testada e utilizável. Nada vai para produção sem o sim do Jow.

## Arquitetura alvo (o mínimo necessário)

- Continua Cloudflare Worker + D1 + página única. Sem framework novo.
- **Pedido único** (tabelas novas, migração só aditiva):
  - `vendas` (Pedido: PED-AAAA-NNNNNN; Orçamento: ORC-AAAA-NNNNNN), com cinco status separados: comercial, financeiro, fiscal, produção, logística.
  - `venda_itens`: qualquer combinação (gás por capacidade, pacote, unidade, balão cheio ar/hélio, personalização, decoração por modelo-base com ficha congelada, entrega, montagem). Preço de tabela e preço praticado congelados no fechamento.
  - `venda_pagamentos`: previsto × confirmado (só financeiro/gestão confirma).
  - `venda_eventos`: linha do tempo única do pedido.
  - `numeracao`: série/ano/último, gerada em transação (sem buraco por clique duplo).
  - `tarefas`: o pedido vira tarefas por setor (separação, personalização, montagem, expedição, contrato, cobrança), cada uma com responsável (função ou pessoa), prazo, status e dependência. As telas de setor e o Hoje leem daqui.
  - `aprovacoes`: desconto, alteração de preço, prorrogação, abono, ajuste de estoque, cancelamento, perda acima do limite. Uma central só.
- `pedido_gestor` e `pedido_olist` viram referências opcionais (dados antigos preservados).
- OS e rota continuam existindo (motorista e roteirizador já funcionam): a OS de expedição passa a nascer do pedido, com `venda_id`.
- **Estoque local de materiais** (fase 4): `estoque_saldos` por SKU com unidade de consumo e pacote fechado; `estoque_movimentos` imutável (entrada, reserva, liberação, separação, consumo, perda, devolução, ajuste aprovado, estorno). Marcado na tela como "saldo local, não sincronizado com ERP".
- **CRM operacional** (fase 5): carteira (cliente único com vendedora), leads e oportunidades com próxima ação obrigatória, atividades (ligação, WhatsApp, visita), recompra calculada do histórico real de vendas, metas configuráveis.
- **Integração futura**: colunas opcionais `origem_sistema`, `id_externo`, `sincronizado_em`, `sinc_status`, `chave_idempotencia` nas tabelas de pedido, item, movimento e cliente. Nenhuma chamada externa agora.
- **Permissões**: o usuário passa a ter uma lista de funções (acumula funções com autorização da gestão); as checagens no servidor passam a ser por permissão, não pelo nome da função. Custos e margens só saem da API para quem tem `ver_custos`.

## Fases

| Fase | Entrega | Critério de pronto |
|---|---|---|
| 1. Diagnóstico e organização | auditoria; base fiel ao publicado; teste no esquema real de produção; correção dos 7 defeitos quebrados; travas de preço e custo; diária R$ 100 editável no Pricing; funções acumuláveis; permissões no servidor; navegação nos 11 módulos com busca global | suíte verde nos dois esquemas |
| 2. Pedido único | Nova Venda (cliente → itens → configuração → entrega → pagamento → revisão → finalizar), numeração própria, sem Gestor obrigatório, orçamento → pedido, repetir pedido | cenários 1–20, 38, 43–45 |
| 3. Operação | pedido gera tarefas; telas de Separação, Personalização, Montagem (com Solicitar material), Expedição e Motorista lendo as tarefas; linha do tempo | cenários 13–15, 21–25, 34–37 |
| 4. Estoque e custos | saldo local unidade/pacote, reserva, consumo, perdas, inventário cego com aprovação, custo e margem realizados | cenários 24–27, 37, 39 |
| 5. Comercial | carteira, leads, funil, prospecção, recompra, contratos na rotina da vendedora, metas | cenários 41–42, 31–33 |
| 6. Gestão | central executiva (10 perguntas), central de aprovações, indicadores com origem do número | cenários 18–19, 27, 33 |
| 7. Revisão final | performance (paginação, cache, código morto), responsividade, documentação, manuais, plano de reversão | todos os 45 cenários |

## O que não será feito nesta etapa

Integração com Olist, Gestor, Tray, Agendor, HubSpot ou emissor fiscal; emissão de nota; contabilidade; conciliação bancária.
