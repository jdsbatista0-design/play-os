# Play OS — Acompanhamento da reestruturação

Arquivo vivo: atualizado ao fim de cada etapa para retomar o trabalho sem precisar explicar o contexto.

- Ramo de trabalho: `reestruturacao/v6` (GitHub). Base: commit 626887f (publicado em 27/12/2026), já juntado com o `main` publicado em 29/12 (131ad2c).
- Produção: **intocada**. Publicar = deploy do Worker + migração do D1 v39 → v40. Só com o sim do Jow.
- Banco de produção: só leituras (SELECT) nesta etapa.
- Testes: `npm test` roda tudo duas vezes — no esquema do código e no esquema real do D1 (`teste/esquema_producao.sql`). Hoje: 177/177 nas duas (o esquema de produção é uma cópia só da estrutura, sem dados).

## Entregáveis (briefing, item 26)

| # | Entregável | Arquivo |
|---|---|---|
| 1 | Código atualizado | ramo `reestruturacao/v6` |
| 2 | Diagnóstico inicial | `DIAGNOSTICO.md`, `auditoria/` |
| 3–5 | Funcionalidades preservadas, implementadas e consolidadas | `FUNCIONALIDADES.md` |
| 6 | Estrutura do banco | `BANCO.md` |
| 7 | Matriz de permissões | `PERMISSOES.md` |
| 8–11 | Fluxogramas operacional, comercial, estoque e cilindros | `FLUXOGRAMAS.md` |
| 12 | Regras de negócio | `REGRAS_DE_NEGOCIO.md` (+ `REGRAS.md` da raiz) |
| 13 | Manual por funcionário | `MANUAL_POR_FUNCAO.md` |
| 14 | Resultado dos testes | `TESTES.md` |
| 15 | Pendências reais | `PENDENCIAS.md` |
| 16–17 | Atualização e reversão | `ATUALIZACAO_E_REVERSAO.md` |
| 18 | Preparação para ERP | `INTEGRACAO_ERP.md` |

## Status por fase

Legenda: ✅ feito · 🟡 parcial (ver PENDENCIAS.md) · ⏳ a fazer · ⛔ depende do Jow

### Fase 1 — Diagnóstico e organização ✅
- ✅ Auditoria, base fiel ao publicado, testes no esquema real de produção
- ✅ Fluxos quebrados corrigidos (aprovação pública, contrato, OS com retirada, diária)
- ✅ Travas de preço, custo e margem também na API
- ✅ Funções acumuláveis e permissões no servidor; montagem/personalização/motorista sem acesso a clientes e contratos
- ✅ Prorrogação no fim de semana, preço do gás ao editar capacidade, navegação sem carga dupla
- ✅ Navegação nos 11 módulos e busca global ampliada

### Fase 2 — Pedido único ✅
- ✅ Migração v38 aditiva; numeração PED/ORC/OS; preço do servidor; 5 status; pagamento previsto × confirmado
- ✅ Nova Venda em 7 etapas; orçamento → pedido; repetir pedido; cancelamento com aprovação; sem número do Gestor

### Fase 3 — Operação ✅
- ✅ Tarefas por setor com dependências; Minha fila; distribuição pela coordenação
- ✅ Separação com cilindro físico; contrato destravando a saída; expedição ligada à rota
- ✅ Solicitar material; devolver sobra; reagendamento leva a data ao pedido
- 🟡 Foto final da montagem na tela

### Fase 4 — Estoque e custos ✅
- ✅ Pacote × unidade, reserva, baixa, perda, reposição, devolução, estorno, concorrência
- ✅ Inventário cego com aprovação; custo realizado do pedido
- 🟡 Listas diárias por curva ABC

### Fase 5 — Comercial ✅
- ✅ Carteira, recompra pela frequência real, funil com próxima ação, rotina, metas, lead → cliente
- 🟡 Tela de segmentação; tabelas de preço extras (dependem de preços do Jow)

### Fase 6 — Gestão ✅
- ✅ Central executiva com as 10 perguntas e origem de cada número
- ✅ Central única de aprovações (inclui prorrogação de contrato), no celular
- 🟡 Indicadores de produtividade e logística além da central

### Fase 7 — Revisão final ✅
- ✅ 45 cenários do briefing com teste (mapa em TESTES.md); 177/177 nos dois esquemas
- ✅ Índices, busca por SQL (sem carregar a base toda), menu responsivo com barra no celular
- ✅ Documentação e entregáveis

### Publicação ⛔
- ⛔ Deploy + migração v38 — aguardando o sim do Jow (passo a passo em ATUALIZACAO_E_REVERSAO.md)

## Decisões registradas
- 29/12/2026: base = versão publicada (não o main). Do main, portar correções de produção, teste no esquema de produção e regras de rota.
- 29/12/2026: tabela nova de pedidos chama `vendas` (produção já tem `pedidos` do Olist).
- 29/12/2026: nº do Gestor vira referência opcional (briefing item 9.2).
- 29/12/2026: prorrogação conta do prazo já ajustado para segunda.
- 29/12/2026: a rota e a tela do motorista continuam as de sempre; os pedidos novos entram nelas (nada paralelo).
- 29/12/2026: pedidos de prorrogação antigos entram na fila única de aprovações em vez de ganhar tela nova.
- 29/12/2026: todo desconto vai para aprovação até o Jow definir alçada (nenhum percentual inventado).

## Pendências que dependem do Jow
Ver `PENDENCIAS.md` (itens 1 a 8).

## Histórico
- 29/12/2026: auditoria concluída; diagnóstico e plano escritos.
- 29/12/2026: Fases 1 e 2 concluídas no ramo; 125 testes.
- 29/12/2026: Fases 3 a 6 concluídas; 140 testes.
- 29/12/2026: Fase 7 (11 módulos, busca, Hoje, índices, cenários restantes, documentação); 148 testes.
- 29/12/2026 17:40: juntadas as 93 mudanças publicadas no mesmo dia (contrato por cilindro, notas assinadas, ficha da OS, assinatura com prova). Valeram as regras novas do main; nº do Gestor continua opcional, como pede o briefing. 177 testes nos dois esquemas. Mudanças pelo outro caminho pausadas até a publicação.
