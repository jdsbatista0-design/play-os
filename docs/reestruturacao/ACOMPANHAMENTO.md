# Play OS — Acompanhamento da reestruturação

Arquivo vivo: atualizado ao fim de cada etapa para retomar o trabalho sem precisar explicar o contexto.

- Ramo de trabalho: `reestruturacao/v6` (GitHub). Base: commit 626887f = código exato do Worker publicado em 27/12/2026.
- Produção: **intocada**. Publicar = deploy do Worker + migração do D1 v37 → v38. Só com o sim do Jow.
- Banco de produção: só leituras (SELECT) nesta etapa.
- Testes: `npm test` roda tudo duas vezes — no esquema do código e no esquema real do D1 (`teste/esquema_producao.sql`).

## Status por fase

Legenda: ✅ feito · 🔄 em andamento · ⏳ a fazer · ⛔ bloqueado (motivo)

### Fase 1 — Diagnóstico, correções e travas
- ✅ Auditoria (docs/reestruturacao/DIAGNOSTICO.md e auditoria/)
- ✅ Base fiel ao publicado no ramo reestruturacao/v6 (inclui os 138 desenhos de Números e Letras)
- ✅ Testes também no esquema real de produção (v37): 0 falhas
- ✅ Fluxos quebrados corrigidos: aprovação pública de decoração, envio/exclusão de contrato, OS unificada com retirada, diária "pago" com coluna obrigatória
- ✅ Travas de preço (catálogo/modelo) e de custo/margem nas respostas da API
- ✅ Diária R$ 100 e dias livres editáveis no Pricing (contratos assinados não mudam)
- ✅ Diária "paga" só pelo financeiro/gestão (Alzira marca "cobrado")
- ✅ Funções acumuláveis (gestão autoriza) e permissões por função no servidor
- ✅ Prorrogação no fim de semana: contrato e comodato vencem no mesmo dia
- ✅ Editar capacidade não apaga mais o preço Final/Especial do gás
- ✅ Vendas não é mais jogada da Produção para o Catálogo; navegação sem carga dupla
- ✅ Montagem, personalização e motorista não leem clientes/contratos pela API
- ⏳ Navegação nos 11 módulos + busca global ampliada (vai junto com as telas da Fase 3)

### Fase 2 — Pedido único
- ✅ Migração v38 (incremental, sem apagar nada): vendas, itens, pagamentos, eventos, numeração, tarefas, aprovações, estoque, CRM, metas
- ✅ Numeração própria PED-/ORC-/OS-AAAA-000001 (atômica)
- ✅ Preço sempre calculado no servidor; preço do navegador ignorado e auditado
- ✅ Desconto acima da alçada vira aprovação; 5 status separados
- ✅ Orçamento → pedido; repetir pedido com preço de hoje; cancelamento com aprovação após separação
- ✅ Pedido sem número do Gestor (backend e telas); nº do Gestor/Olist só como referência
- ⏳ Tela Nova Venda (7 etapas) — junto com a Fase 3

### Fase 3 — Operação
- ⏳ Filas por setor (Hoje), iniciar/pausar/concluir/aguardar/problema, dependências
- ⏳ Separação com escolha do cilindro físico; SOLICITAR MATERIAL
- ⏳ Expedição ligada à rota/motorista existente; retorno de cilindro para leitura de resíduo
- ⏳ Telas: Nova Venda, fila Hoje por função, telas dos setores

### Fase 4 — Estoque e custos · Fase 5 — Comercial · Fase 6 — Gestão · Fase 7 — Revisão final
- ⏳ (ver PLANO.md)

## Decisões registradas
- 29/12/2026: base = versão publicada (não o main). Do main, portar correções de produção, teste no esquema de produção e regras de rota.
- 29/12/2026: tabela nova de pedidos chama `vendas` (produção já tem `pedidos` do Olist).
- 29/12/2026: nº do Gestor vira referência opcional (briefing item 9.2).
- 29/12/2026: prorrogação conta do prazo já ajustado para segunda.

## Pendências que dependem do Jow
- Publicar em produção (deploy + migração v38).
- Na publicação: usuário admin "kayano" (desconhecido, já logou); token antigo do Olist guardado em parâmetros (remover); avisar a equipe da regra nova da diária.

## Histórico
- 29/12/2026: auditoria concluída; diagnóstico e plano escritos.
- 29/12/2026: Fase 1 e Fase 2 (backend) concluídas no ramo; 125 testes passando nos dois esquemas.
