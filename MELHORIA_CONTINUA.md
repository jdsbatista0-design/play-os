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

## Ciclo 2 — Ramo `melhoria/ciclo-2` (Esquema `v27` · 72/72 testes)

### Melhorias implementadas (P1, P2 e P3)

| Sev. | Problema / Oportunidade | Solução aplicada | Arquivos |
|---|---|---|---|
| **P1** | **Falta de diferenciação entre Comodato, Troca Livre e Casco Próprio** gerava cobrança indevida de diária e atrasos falsos para clientes em regime de troca livre | Criadas colunas `clientes.regime_cilindros` (`comodato` \| `troca_livre` \| `casco_cliente`) e `comodatos.regime` na migração **`v27`**; só a Gestão pode ativar `troca_livre` (antifraude com `403` + `acesso_negado`); `situacaoComodato`, `matrizCilindros`, `calcularAvisosRecolhimento`, `visaoGeral` e `filaDoDia` isentam `troca_livre` de diária automática e atraso falso, mantendo 100% da rastreabilidade de custódia e contrato; seletor e badges de regime adicionados no cadastro, listagem e detalhe do cliente | `src/esquema.js`, `src/regras.js`, `src/clientes_custodia.js`, `src/operacoes.js`, `src/inteligencia.js`, `src/pagina.html`, `REGRAS.md` |
| **P1** | **`detalheClienteCustodia(id)` lia a carteira inteira de clientes** e `utilizacaoAtivos` lia `cilindro_operacoes` e `movimentos` sem limite (risco de Error 1102/CPU no D1) | `detalheClienteCustodia(id)` reescrito para **O(1)** (1 único `DB.batch` filtrado por `cliente_id`); `utilizacaoAtivos` limitado a janelas recentes (`LIMIT 5000` / `LIMIT 8000` invertidos) preservando 100% da precisão | `src/clientes_custodia.js`, `src/inteligencia.js` |
| **P2** | **Sem busca global no celular** e busca do desktop não achava contratos nem funcionava na aba Gestão | Adicionado botão de busca rápida no cabeçalho mobile (`abrirBuscaMobile`) e integrado `GET /api/buscar?q=` com debounce no desktop e no mobile (encontrando **Cilindros**, **Clientes** e **Contratos**); `buscarGlobal` respeita permissão do motorista (exibe apenas cilindros) | `src/index.js`, `src/pagina.html` |
| **P2** | **Usuários não tinham tela para alterar a própria senha** (rota `POST /api/senha` já existia no backend sem UI) | Adicionado botão **`Senha`** no rodapé do menu lateral e modal `abrirModalTrocarSenha()` com validação de confirmação e mínimo de 6 caracteres, encerrando outras sessões ao salvar | `src/pagina.html` |
| **P2** | **Divergência de fuso horário UTC vs UTC-3 (Curitiba)** nos cortes diários entre 21h e 23h59 | Padronizado corte diário em horário de Curitiba (`CASE WHEN length(em) > 10 THEN substr(datetime(em, '-3 hours'), 1, 10) ELSE substr(em, 1, 10) END`) em `centralHoje`, `utilizacaoAtivos`, `balancoGas` e `relatorioExcecoes`, preservando datas retroativas puras (`YYYY-MM-DD`) | `src/os.js`, `src/inteligencia.js` |
| **P3** | **CSV de Utilização truncava em no máximo 30 cilindros** e **`cheios_prontos` da Central Hoje incluía teste vencido e casco de cliente** | `utilizacaoAtivos` passou a expor `todos_cilindros` e `exportarCSV('utilizacao')` exporta **100% da frota própria**; `centralHoje` agora filtra `cheios_prontos` por `propriedade === 'play'` e `situacaoTeste !== 'vencido'` | `src/inteligencia.js`, `src/os.js` |

### Evidências e validação do Ciclo 2
- **Antes:** `69` testes (3 novos testes TDD do Ciclo 2 falhavam reproduzindo ausência de `troca_livre`, CSV truncado em 15/30 linhas, `cheios_prontos` inflado por teste vencido/terceiro e ausência de busca mobile / modal de senha / seletor de regime).
- **Depois:** **`72/72` testes passando** em ~517 ms (zero regressão), incluindo [teste/melhoria_ciclo2.test.mjs](teste/melhoria_ciclo2.test.mjs) e novos asserts de renderização e permissão em [teste/frontend_render.test.mjs](teste/frontend_render.test.mjs).
- **Servidor local:** atualizado em `http://127.0.0.1:8788` com banco demo `v27`.

---

## Ciclo 3 — Ramo `melhoria/ciclo-3` (Esquema `v28` · 75/75 testes)

### Escopo entregue — Escopo B completo: Cotação de Decoração com Balões

| Sev. | Entrega | Solução aplicada | Arquivos |
|---|---|---|---|
| **P0/Escopo B** | **Banco `v28` e catálogo inicial de insumos de balões** | Criadas tabelas idempotentes `decor_insumos`, `decor_cotacoes` (`ORC-00001`) e `decor_cotacao_itens` (sem conflitar com tabelas legadas do D1); seed inicial com 12 materiais clássicos (Látex 5"–24", Bubble 18"/24", Metalizados 18"/40", Fitilho/Peso, Vinil, Estrutura) já com consumo padrão de gás hélio em litros/un e parâmetros `decor_*` | `src/esquema.js` |
| **P0/Escopo B** | **Motor de precificação com gás automático e semáforo de margem** | Função pura `calcularCotacaoDecoracao` calcula materiais + perda de látex (%) + gás hélio automático (L → m³ × `custo_m3`) + mão de obra em blocos de 15 min + entrega/montagem → margem padrão → arredondamento → desconto/valor final → semáforo (`ok` / `alerta` / `erro`) | `src/regras.js` |
| **P0/Escopo B** | **API completa, RBAC, blindagem de custos e proposta pública `/orcamento/:token`** | Módulo `src/decoracao.js` + rotas em `src/index.js` + permissão granular `cotacoes` em `src/acesso.js` (Gestão, Vendas e Coordenação acessam; Estoque e Motorista bloqueados com `403` + `acesso_negado`); custos unitários, `custo_base`, `custo_gas` e `lucro_reais` totalmente ocultos de não-gestão (no módulo e em `sanitizarCustosHttp`); proposta pública `/orcamento/:token` imprimível (PDF) com aprovação eletrônica online do cliente | `src/decoracao.js`, `src/index.js`, `src/acesso.js` |
| **P1/UX** | **Tela `Orçamentos` (Orçamentos + Insumos) + simulação ao vivo + WhatsApp** | Novo item **`Orçamentos`** no menu lateral (oculto para Estoque e Motorista), editor de composição com recálculo ao vivo (`/api/decoracao/simular`), resumo transparente de gás em m³ e preço final, envio em 1 clique no WhatsApp, duplicação de orçamento, edição de insumos e parâmetros de decoração pela Gestão e 2 orçamentos demo no gerador local | `src/pagina.html`, `scripts/demo_gerar.mjs` |

### Evidências e validação do Ciclo 3
- **Antes:** Escopo B inexistente na interface e API (72 testes); 3 novos testes TDD em [teste/melhoria_ciclo3.test.mjs](teste/melhoria_ciclo3.test.mjs) falhavam antes da implementação.
- **Depois:** **`75/75` testes passando** em ~572 ms (zero regressão), validando cálculo puro, RBAC, blindagem de custos para Vendas, página pública `/orcamento/:token`, aprovação eletrônica, renderização do frontend em [teste/frontend_render.test.mjs](teste/frontend_render.test.mjs) e geração demo 30d.
- **Servidor local:** atualizado em `http://127.0.0.1:8788` com banco demo `v28` contendo 2 orçamentos fictícios prontos (`ORC-00001` enviado e `ORC-00002` aprovado).

---

## Backlog Priorizado para o Ciclo 4

1. **[P2] Fluxo dedicado de Enchimento de Casco Próprio do Cliente:** entrada do casco do cliente, aferição/enchimento e devolução guiados em 1 fluxo rápido com recibo.
2. **[P2] Hardening de autenticação e limpeza:** rate-limit por `email + IP`, limpeza periódica da tabela `tentativas`, relatório detalhado de erros na importação CSV de clientes e remoção de funções mortas/legadas em `src/pagina.html` e `src/cilindros.js`.
3. **[P3] Inteligência gerencial e UX:** filtros rápidos por regime de cliente (`Comodato` / `Troca livre` / `Casco próprio`) na tela de Clientes, atalho `Ctrl+K` para busca global no desktop e modelos/kits prontos de decoração (ex.: "Combo Arco + Buquê Hélio") para montar orçamento em 1 clique.

---

## Contrato de fácil acesso — Ramo `melhoria/contrato-facil-acesso` (13/12/2026 · 91/91 testes)

Pedido do Jow: deixar o contrato a um toque, com modelo em branco e cópia para o cliente. Sem mudança de esquema.

| O quê | Como ficou | Arquivos |
|---|---|---|
| Contratos escondidos no celular (só pelo menu ☰ → Clientes → Contratos) | **Contratos** virou item próprio no menu lateral e na barra de baixo do celular (6 botões; a Gestão continua). `ir('contratos')` abre a aba de contratos de Clientes; `ir('clientes')` volta para a lista de clientes | `src/pagina.html` |
| Contrato assinado e vencido sem botão de PDF | Todo contrato assinado mostra **Abrir contrato** (página com "Salvar em PDF / Imprimir") e **Enviar cópia** na lista; a ficha também tem **Enviar cópia** | `src/pagina.html` |
| Modelo em branco | Rota `GET /modelo-contrato` (e `?tipo=custodia`), só com login: o mesmo texto que o contrato novo usa (modelo validado mais novo → modelo de cilindro → `termo_texto`), campos do cliente e do cilindro em branco, diária e prazo dos parâmetros, aceites e linhas de assinatura. Cabe em 1 folha A4. Botão **Modelo em branco** na tela de contratos | `src/contratos.js`, `src/index.js`, `src/pagina.html` |
| Cópia para o cliente | `enviarCopiaCtr()` abre o WhatsApp com o link do contrato assinado (data da assinatura no horário de Brasília). Também aparece logo depois da assinatura. Registra `copia_enviada` no histórico do contrato sem mexer em `enviado_em` | `src/pagina.html`, `src/contratos.js` |
| Bug: `enviar()` gravava em `enviado_canal`, coluna que não existe | Agora grava em `enviado_via`; o envio pelo WhatsApp volta a entrar no histórico | `src/contratos.js` |
| Linha de contrato espremida no celular (contrato sem assinatura) e busca espremida | Coluna do cliente com base de 220px; botões descem para a linha de baixo | `src/pagina.html` |

Testes: [teste/contrato_acesso.test.mjs](teste/contrato_acesso.test.mjs) (5 novos). Telas conferidas em 360px, 390px e desktop.

## Fluxo da rota em turnos + Decoração — Ramo `melhoria/fluxo-rota-decoracao` (14/12/2026 · Esquema `v31` · 108/108 testes)

Pedido do Jow: fluxo que começa pela Nova OS, Kanban do dia para a logística, regra de corte (manhã pronta até 10h, entregue até 12h; senão vai para a tarde; um pedido não trava o outro) e decoração redesenhada com catálogo de fotos. Regras na seção 10 e 11 do [REGRAS.md](REGRAS.md).

| O quê | Como ficou | Arquivos |
|---|---|---|
| Um pedido travava o outro na saída | Rota em turnos com relógio: no corte, o que não está pronto passa sozinho para a próxima rota com o motivo; a rota sai com os prontos em 1 toque | `src/regras_rota.js`, `src/fluxo.js` |
| 1 OS por cilindro | **1 OS por pedido** (vários cilindros, decoração, outros itens); fecha quando o último item é entregue | `src/fluxo.js`, `src/os.js`, `src/operacoes.js` |
| Sem visão do dia para o motorista e o estoque | **Quadro do dia** por turno (Preparar · Pronto p/ sair · Na rua · Entregue) com nota, separação e contrato em cada cartão; faixa do fluxo no Hoje | `src/pagina.html` |
| Nota e separação fora do sistema | Nº da nota na OS; estoque escolhe o cilindro cheio por tamanho (com bipe) e separa a decoração junto | `src/fluxo.js`, `src/pagina.html` |
| Risco de passar de 50 consultas por requisição (limite do plano gratuito da Cloudflare) | Cortes, saída, cancelamento e separação em lote: quadro com 30 cortes = 5 consultas (antes 92); saída de 7 pedidos = 5 (antes 138) | `src/fluxo.js`, `src/os.js`, `teste/limite_consultas.test.mjs` |
| Decoração fora do menu desde 07/12 | **Decoração** volta: Catálogo com foto (vender tocando na foto), Vendas (com OS da entrega e Agendar entrega), Separar (material do dia somado por cor), Números (quantas e quais vendemos; lucro só gestão) | `src/decoracao.js`, `src/index.js`, `src/pagina.html` |

Testes novos: [teste/fluxo_rota.test.mjs](teste/fluxo_rota.test.mjs), [teste/limite_consultas.test.mjs](teste/limite_consultas.test.mjs), [teste/decoracao_catalogo.test.mjs](teste/decoracao_catalogo.test.mjs), [teste/decoracao_tela.test.mjs](teste/decoracao_tela.test.mjs) (a tela roda contra o Worker de verdade, com login e permissões). Telas conferidas em 390px e desktop no servidor local com relógio fixo (14/12/2026 09:38).

A confirmar com o Jow: horários da tarde (14h/18h), coleta sem nota, lista de tipos de decoração e as fotos de referência do catálogo.

## Catálogo inicial do Drive — Ramo `catalogo/fotos-drive` (14/12/2026 · 111/111 testes)

Pedido do Jow: colocar os insumos e o catálogo das decorações conforme as fotos do Drive da Play (pasta FOTOS).

| O quê | Como ficou | Arquivos |
|---|---|---|
| Fotos do Drive sem caminho para o banco | 28 fotos escolhidas viram arquivo do próprio site (`public/catalogo`, 1100 px e miniatura de 360 px, sem dados de GPS). O modelo guarda só o caminho e a rota da foto redireciona para o arquivo. Foto nova, pelo editor, continua indo para o banco | `wrangler.jsonc`, `src/decoracao.js`, `src/index.js`, `scripts/demo_servidor.mjs` |
| Insumos de exemplo | Carga de dados (fora do código): 41 insumos com o custo de compra do Gestor; os de exemplo ficam desativados, menos a personalização em vinil | — |

A composição de cada modelo foi estimada pela foto e precisa ser conferida por quem monta. Comparando com o preço de 2024 (23 modelos): buquês e bubbles com hélio saem a 79% do preço de 2024 (mediana); arranjos de mesa e peças pequenas, a 156%.

## Catálogo do caderno — Ramo `catalogo/fotos-drive` (14/12/2026)

- **Origem:** 20 páginas fotografadas do caderno de decoração (pasta do Drive da Play), com 64 rabiscos, a lista de material de cada um, códigos do Gestor e, em 29 deles, o tempo de montagem.
- **Imagem:** ilustração vetorial de cada rabisco (`public/catalogo/cad-*.jpg`), marcada "ilustração" no canto. Não desenha personagem de marca: o painel "cabeça de Mickey" virou "Painel de 3 aros 2 x 2 m".
- **Custo, tudo como insumo:** cada material do caderno virou insumo (109 novos, além dos 20 que já existiam). O código do Gestor vai no nome; quando o Gestor não tem o tamanho, o nome diz de qual item veio o "custo de referência". 19 insumos entraram sem custo e os 13 modelos que os usam ficam fora do catálogo até ter o custo.
- **Carga:** única, na versão 32 do esquema (`src/semente_caderno.js` com os dados em `src/semente_caderno_dados.js`), só em banco que já existia e que tem os insumos de base; marca `semente_caderno_20261214` em `meta` para não rodar de novo.
- **Preço:** os 64 foram recalculados com `calcularCotacaoDecoracao`, a mesma função do Play OS.
- **Pendências:** 19 itens sem custo no Gestor (13 modelos desativados), 35 tempos estimados, hélio deduzido em 3 buquês, balão surpresa 36" sem dizer se vai com hélio, 2 códigos do caderno que não batem com o Gestor (197129 e 924118).

## Ensaio do primeiro dia — Ramo `ensaio/primeiro-dia` (14/12/2026 · 121/121 testes)

- **Como:** cópia local da produção (465 cilindros, 157 sem localização, 6 clientes, equipe e parâmetros reais) com o relógio em terça 08:20. Cada função trabalhou no celular (390 px): Karen lançou pedidos, o cliente assinou o contrato pelo link, o Álvaro separou, encheu e recebeu, o Wagner saiu e confirmou entrega e troca.
- **Achados que travavam o dia:** (1) o motorista não conseguia confirmar uma troca (a troca pedia o manômetro, que a tela do motorista não tem); (2) troca e retirada recusavam os cilindros sem localização, que na vida real estão com os clientes; (3) o estoque só via o cilindro que voltou na rota depois de 24h úteis; (4) a cobrança de diária no WhatsApp saía "Olá !" sem o nome; (5) todos os convites da equipe tinham vencido em 11/12.
- **Botões (pedido do Jow):** a próxima tarefa da função vira um botão grande no topo do Hoje; as ações principais vêm na ordem de cada função, a primeira ocupando a linha; a primeira pendência ganha o botão "Começar"; o motorista tem "Entreguei / Troquei / Recolhi" grande, "Não atendida" logo abaixo e Maps/Waze em botões; com pedido na rua, a coluna "Na rua" vem primeiro para ele; a barra do celular não corta mais "Balanço".
- **Ficou para depois:** troca por tamanho quando ninguém sabe o código do cilindro que está com o cliente (hoje: entrega com observação e a volta registrada no balcão); nomes de insumo com "custo de referência" aparecem na separação; o aceite de "entrega técnica" é marcado na assinatura do contrato, antes da entrega.

## Cenários do PDF de redesenho — Ramo `ensaio/primeiro-dia` (14/12/2026, noite · 126/126 testes)

- **Como:** os 7 cenários que o PDF marca como P0 (CT-01, OS-07, OS-18, TR-02, TR-10, RT-11, RT-18), mais ES-14 e TR-03, rodados na API e no celular da cópia da produção, com os nomes dos clientes trocados por fictícios.
- **Passaram sem mudar nada:** contrato trava a saída para estoque e motorista (CT-01) e a saída da rota (motorista e gestão); o mesmo cilindro não fica separado para dois pedidos (OS-07, também com os dois ao mesmo tempo); o toque duplo em "Entreguei" grava uma operação só (OS-18); troca no balcão com volta sem etiqueta cria provisório (TR-02) e saída sem etiqueta é recusada (TR-03); duas trocas no balcão disputando o mesmo cheio não gravam metade (TR-10).
- **Corrigido:** (1) o balcão entregava o cilindro já separado para um pedido da rota e o pedido saía assim mesmo (ES-14/RT-02): agora a reserva trava a entrega, a troca e o balcão, e a saída da rota confere se o cilindro separado continua na Play; (2) a lista do balcão não oferece mais cilindro separado; (3) sem sinal aparecia "Failed to fetch" e cada toque mandava uma chave nova: agora a mensagem é em português, a nova tentativa repete a chave (o servidor não duplica) e o toque duplo vira um envio só (RT-11/RT-18/OS-18).
- **Achados para o Jow decidir:** a gestão passa pela trava do contrato no balcão sem justificar (a Alzira está como gestão); os 157 cilindros sem localização da produção aparecem como "Extraviados" no quadro e nos indicadores da gestão; o link de teste dos ramos (preview) grava no banco de produção.
- **Ficou para depois:** troca da rota e balcão gravam a volta, a saída e o histórico em etapas; se a conexão cair no meio (a Cloudflare pode cancelar o trabalho quando o celular desconecta), o histórico pode ficar incompleto. O servidor aceita confirmar a entrega de uma parada que não saiu (a tela não oferece). Novo envio de "Criar OS" depois de perder a resposta cria outra OS (a tela já trava o toque duplo).


## Gavetas e linha reta — Ramo `gavetas/linha-reta` (16/12/2026 · 148/148 testes)

- **Pedido do Jow:** "muito botão pra clicar, muita informação para o funcionário, fluxo travado sem saber por onde seguir". Ninguém da equipe tinha entrado ainda (o Jow não tinha liberado).
- **Diagnóstico (cópia da produção, régua de 14/12):** a janela "Nova OS · Entrega" tinha 54 a 75 botões e campos e cerca de 600 palavras numa tela só; o mesmo assunto tinha cinco portas; e fluxos travavam pedindo um histórico que nunca foi lançado (o casco da cliente que nunca entrou no sistema, os 157 cilindros sem localização).
- **O que mudou:** gavetas por função; início com a próxima tarefa; linha reta no Balcão, no Pedido para entrega, no Separar e no Receber; Encher com um botão por cilindro; casco que nunca entrou é cadastrado na hora; os atalhos antigos abrem a gaveta certa (seção 12 das regras).
- **Medida (mesma régua, Karen no computador da loja):**

| Tela | Antes | Agora |
|---|---|---|
| Início | 7 botões · 89 palavras | 5 botões · 53 palavras |
| Lançar entrega / troca | 75 botões · 680 palavras numa tela | 5 a 17 botões · 44 a 114 palavras por passo |
| Devolução | 33 botões · 206 palavras | 8 botões · 47 palavras no passo do cilindro |

- **Validado:** dia inteiro simulado na cópia (1366×768) com Karen (troca, saída com contrato assinado pelo cliente no celular, pedido para a rota com cadastro completado no meio), Álvaro (separou bipando, viu Encher e Receber), Wagner, Alzira, Josué e a gestão. Nenhum erro de tela nem de JavaScript.
- **Ficou para depois:** "Minha rota" do motorista continua com o quadro do dia; "Cobrar" e "Contratos" da coordenação abrem a mesma tela com filtros diferentes; os 6 clientes da produção estão sem endereço, então o primeiro pedido para a rota de cada um passa pelo cadastro.

### Menu da gestão — Ramo `gavetas/menu-principal` (16/12/2026 15:45 · 153/153 testes)

- **Pedido do Jow:** "publicou errado nome 'gavetas'... o submenu que tá Balcão, Pedido... seria o menu principal".
- **O que mudou:** na gestão, os 12 assuntos saem de dentro do grupo "Gavetas" e viram o menu principal, depois do Hoje. Os itens repetidos (Rotas, Contratos, Decoração, Caça, TMA) saíram; o que é só da gestão ficou no grupo Gestão. A palavra "gaveta" não aparece mais na tela.
- **Achado na cópia (1366×768):** com o menu mais comprido, cada clique redesenhava o menu e ele voltava para o topo, escondendo o item aceso; e Contratos, depois de Cobrar, ficava preso no filtro de atrasados. Os dois foram corrigidos.

## Menu por ordem de serviço — Ramo `os/menu-por-ordem` (16/12/2026 · 167/167 testes nos dois esquemas)

- **Pedido do Jow (16:43):** concentrar o menu: pedidos, pedido para entrega, separar, receber e encher são todos da ordem de serviço, que passa pela rota e pela cobrança; juntar a gestão dos cilindros; o Hoje só com o principal; "casa ou loja"; botão do motorista pequeno.
- **Erro da produção achado no caminho:** o banco da produção tem regras antigas que o esquema do código não tinha. Cliente com CPF dava "Erro interno" (tipo "pessoa_fisica" recusado) e diária paga ou abonada também (coluna `pedido_olist` obrigatória). Corrigido e publicado às 16:55. O `npm test` agora roda também num banco igual ao da produção, e a cópia de ensaio usa o esquema da produção.
- **Medida (itens no menu lateral):**

| Função | Antes (16:15) | Agora |
|---|---|---|
| Gestão | 14 | 5 |
| Vendas | 6 | 3 |
| Estoque | 5 | 3 |
| Coordenação | 5 | 3 |
| Motorista | 2 | 2 |
| Produção | 2 | 2 |

- **Validado:** dia inteiro na cópia fiel à produção (1366×768) com Karen (Nova OS › Gás › Está aqui, contrato assinado no celular do cliente; Nova OS › Gás › Vai pela rota com cadastro completado), Álvaro (separou, Encher, Fornecedor, Voltou), Wagner, Alzira (Cobrar, Prazos, Caça), Josué e a gestão (Hoje, OS, Rota, Cilindros, Gestão, Nova OS). Nenhum erro de tela, de JavaScript ou do servidor. Motorista no celular: Entreguei 62px, Não atendida e Maps/Waze 52px, Confirmar entrega 62px.
- **Achado na cópia e corrigido:** voltar à etapa pelo menu depois de terminar deixava a pessoa na tela de fim, sem a barra das etapas; e a gestão via três botões de criar na mesma tela.

