# Play OS — Acompanhamento da reestruturação

Arquivo vivo: atualizado ao fim de cada etapa para retomar o trabalho sem precisar explicar o contexto.

- Ramo de trabalho: `reestruturacao/v6` (GitHub). Base: commit 626887f = código exato do Worker publicado em 27/12/2026.
- Produção: **intocada**. Publicar = deploy do Worker + migração do D1 v37 → nova versão. Só com o sim do Jow.
- Banco de produção: só leituras (SELECT) nesta etapa.
- Testes: `npm test` (esquema do código) e `npm run test:producao` (esquema real do D1).

## Status por fase

Legenda: ✅ feito · 🔄 em andamento · ⏳ a fazer · ⛔ bloqueado (motivo)

### Fase 1 — Diagnóstico e organização
- ✅ Auditoria (docs/reestruturacao/DIAGNOSTICO.md e auditoria/)
- ✅ Base fiel ao publicado no ramo reestruturacao/v6
- ✅ Linha de base de testes: 92/97 (5 falhas herdadas do publicado)
- ⏳ Teste no esquema real de produção (v37)
- ⏳ Correção dos defeitos quebrados (7)
- ⏳ Travas de preço e de custo no servidor
- ⏳ Diária R$ 100 editável no Pricing (sem mudar contratos já assinados)
- ⏳ Funções acumuláveis e permissões por função no servidor
- ⏳ Navegação em módulos + busca global ampliada

### Fase 2 — Pedido único
- ⏳ Tabelas vendas/itens/pagamentos/eventos/numeração/tarefas/aprovações
- ⏳ Tela Nova Venda (7 etapas)
- ⏳ Pedido sem número do Gestor
- ⏳ Orçamento → pedido; repetir pedido

### Fase 3 — Operação · Fase 4 — Estoque e custos · Fase 5 — Comercial · Fase 6 — Gestão · Fase 7 — Revisão final
- ⏳ (ver PLANO.md)

## Decisões registradas
- 29/12/2026: base = versão publicada (não o main). Do main, portar correções de produção, teste no esquema de produção e regras de rota.

## Pendências que dependem do Jow
- Publicar em produção (ao fim de cada fase pronta).

## Histórico
- 29/12/2026: auditoria concluída; diagnóstico e plano escritos.
