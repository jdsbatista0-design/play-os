# Play OS — Programa Permanente de Melhoria Contínua

Documento vivo de auditoria em 4 níveis, diagnóstico priorizado (P0–P3), registros de ciclos executados e backlog contínuo.

- **Regra de ouro:** nenhum ciclo trabalha diretamente em produção (`main`). Todo ciclo nasce em ramo isolado (`melhoria/ciclo-N`), passa por TDD completo (`npm test`) e validação em servidor local (`http://127.0.0.1:8788`, banco SQLite fictício) antes de qualquer autorização de publicação.

---

## Estado Inicial Auditado (07/12/2026)

- **Base:** `main` @ `9334599` · Esquema `v25` · 65 testes automatizados passando.
- **Escopo A (Cilindros de gás hélio):** operacional e em produção, porém com falhas críticas P0/P1 descobertas na auditoria profunda em 4 níveis.
- **Escopo B (Cotação de decoração com balões):** **ausente** na versão atual — foi removido no commit `d74a90c` ("Sistema só de cilindros e gás"), restando apenas funções puras órfãs em `src/regras.js` (`precoUnitario`, `precoFicha`, `resumoMargem`, `lerComposicao`) e `criarDaCotacao` em `src/contratos.js`. Registrado como prioridade estratégica no **Backlog do Ciclo 2** aguardando confirmação do Jow para reativação/evolução no menu.

---

## Ciclo 1 — Ramo `melhoria/ciclo-1` (Esquema `v26` · 69/69 testes)

### Problemas corrigidos (P0 e P1)

| Sev. | Problema auditado | Correção aplicada | Arquivos |
|---|---|---|---|
| **P0** | **`preparacao` (enchimento) aceitava perda negativa**, criação de gás sem origem, origem de cliente e cilindro baixado/inapto | Bloqueada `perda_m3 < 0` (`entrou > saiu + 0,05`), origem com `propriedade !== 'play'`, saldo inicial da origem acima do aferido e cilindros baixados/inaptos/em manutenção/uso interno | `src/operacoes.js` |
| **P0** | **`buscarContratoAssinadoCliente` aceitava contrato do Cliente A na entrega do Cliente B** | Adicionada validação estrita `AND cliente_id = ?` quando `contratoId` e `clienteId` são informados | `src/contratos.js` |
| **P0** | **`troca` e `entrega` quebravam custódia/casco de cliente**: troca dispensava contrato assinado, criava comodato/diária em casco de cliente; entrega aceitava cilindro em retorno (`aguardando_retirada`) | `troca` agora exige contrato assinado para casco Play, nunca cria comodato em casco de cliente e valida cliente real via comodato aberto; `entrega`/`troca` bloqueiam saída de cilindro ainda em retorno sem conferência; casco de cliente não gera pendência falsa de contrato nem é usado em `uso_interno` | `src/operacoes.js`, `src/regras_cilindros.js`, `src/os.js` |
| **P0** | **Estorno não revertia `preparacao`, `troca`, `retorno_fornecedor` nem `uso_interno`** | Implementado estorno físico/patrimonial completo e auditável para `preparacao`, `troca`, `retorno_fornecedor` e `uso_interno`, além de proteção contra corrupção de custódia posterior em `entrega`/`retirada`/`extravio` | `src/operacoes.js` |
| **P0** | **Gás estimado (50%/nominal) exibido como "Gás aferido" na Ficha e somado cheio na Matriz; Balanço ignorava intervalo entre inventário antigo e `desde`** | Ficha exibe `gas_m3` real ou `Não aferido`; `calcularMatrizCapacidades` usa `gas_m3` aferido em parciais e não conta casco de cliente cheio como vazio; `balancoGas` soma o delta real entre inventário antigo e `desde` e expõe `aviso_base` transparente quando não há inventário de abertura | `src/pagina.html`, `src/regras_cilindros.js`, `src/inteligencia.js` |
| **P0** | **Botão "Enviar no WhatsApp" do convite de funcionário falhava com `SyntaxError`** (quebra de linha literal dentro de `onclick`) | Mensagem armazenada em `window._conviteWpp` eliminando quebra de string no HTML | `src/pagina.html` |
| **P0** | **Gestão à Vista sem Kanban real de etapas e somatórios divergentes** | Adicionado modo **Kanban** real (`.gv-board` com colunas por etapa operacional, `cardCilindro`, drag-and-drop e somatórios de gás aferido/nominal por coluna); `semEtapa` passou a respeitar o filtro de contrato e a Matriz fechou o `TOTAL` com a soma das colunas | `src/pagina.html` |
| **P1** | **Perda de foco a cada caractere digitado** em Ordens de serviço, Inventário e campo `bar` da Carga White Martins | Substituído `render()`/`abrirModal()` no `oninput` por atualização cirúrgica do container da lista/resumo (`atualizarListaOS`, `atualizarListaInvItens`, `atualizarResumoCargaForn`) | `src/pagina.html` |
| **P1** | **Contadores zerados em Ordens de serviço** (`listarOS` contava só sobre a página filtrada) | Contadores calculados com `GROUP BY status` no banco todo | `src/os.js` |
| **P1** | **Query N+1 em `cacaCilindros`** + **18 índices faltantes** no D1 | Eliminado o N+1 (1 query em lote para cilindros em transporte) e criados 18 índices idempotentes na migração **`v26`** | `src/os.js`, `src/esquema.js` |
| **P1** | **Brechas de permissão e HTTP 500**: motorista em `CLIENTES`, `POST /api/prorrogacoes/pedir` aberto, `registrarOperacaoLote` criando OS fantasma antes de checar permissão, `/api/exportar/auditoria` sem trava de gestão, `buscarCilindro` vazio dando 500, `corpo()` aceitando `null` | Motorista removido de `CLIENTES`, `so()` respeita `permissoes_efetivas`, `pedirProrrogacao` e `registrarOperacaoLote` checam permissão antes de gravar, `/api/exportar/auditoria` exclusivo gestão, `buscarCilindro` retorna 400 e `corpo()` normaliza para objeto | `src/index.js`, `src/operacoes.js`, `src/contratos.js`, `src/cilindros.js` |
| **P1** | **Botões e filtros quebrados na UI**: `≥30d/60d/90d` em Giro & Parados, legenda da Distribuição da Frota, filtro "Sem assinatura" em Contratos, ações diretas para `em_conferencia`/`em_entrega`/`no_fornecedor`, prefixo `55` no WhatsApp do fluxo, saldo/pago/abonado em Diárias, `enviarCtr()` sem log de envio | Todos corrigidos e verificados no teste de renderização do frontend | `src/pagina.html`, `src/clientes_custodia.js` |

### Evidências e validação do Ciclo 1
- **Antes:** `65` testes (4 novos testes TDD do Ciclo 1 falhavam reproduzindo perda negativa de gás, contrato de Cliente A aceito no Cliente B, estorno de preparação sem devolver gás e OS fantasma criada por usuário sem permissão).
- **Depois:** **`69/69` testes passando** em ~500 ms (zero regressão), incluindo [teste/melhoria_ciclo1.test.mjs](teste/melhoria_ciclo1.test.mjs) e o novo modo Kanban validado em [teste/frontend_render.test.mjs](teste/frontend_render.test.mjs).
- **Servidor local:** atualizado em `http://127.0.0.1:8788` com banco demo `v26` para inspeção visual no PC e no celular.

---

## Backlog Priorizado para o Ciclo 2

1. **[P0/Escopo B] Cotação de Decoração com Balões:** restaurar e modernizar o módulo de cotação (composição de produtos, custos, mão de obra, consumo de gás, margem com semáforo e geração de orçamento comercial para WhatsApp/PDF), isolado de Gestor/Tray e ocultando custos de quem não tem permissão. *(Aguardando confirmação do Jow para iniciar no Ciclo 2.)*
2. **[P1] Regime de Troca Livre vs Comodato:** diferenciar formalmente no cadastro de cliente/contrato o regime `comodato` (com diária) do regime `troca_livre` e do fluxo `enchimento_casco_cliente` (com entrada, enchimento e devolução guiados em 1 fluxo dedicado).
3. **[P1] Escalabilidade de `utilizacaoAtivos` e `detalheClienteCustodia`:** substituir leitura completa de `movimentos`/`cilindro_operacoes` por agregações SQL com janela de data e evitar carregar toda a carteira em `detalheClienteCustodia(id)`.
4. **[P2] Busca global no mobile + `/api/buscar` unificado:** habilitar busca rápida de cilindros, clientes e contratos no cabeçalho mobile e integrar `GET /api/buscar` no desktop.
5. **[P2] Padronização de fuso horário UTC-3 (`datetime(em, '-3 hours')`)** em todas as queries de corte diário (`balancoGas`, `relatorioExcecoes`, `centralHoje`) e validação de endereço/CPF com relatório de erros na importação CSV.
6. **[P2] Hardening de autenticação e rotas:** rate-limit por `email + IP`, limpeza periódica da tabela `tentativas`, UI para troca da própria senha (`POST /api/senha`), e remoção de código morto em `src/pagina.html` e funções legadas não roteadas em `src/cilindros.js`.
7. **[P3] CSV de Utilização completo** (remover corte `.slice(0, 15)` na exportação) e unificação definitiva do conceito de "Cheios prontos" (excluindo teste vencido e terceiros em todas as telas).
