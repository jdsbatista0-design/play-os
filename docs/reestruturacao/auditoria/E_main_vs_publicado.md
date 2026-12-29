# E — O que existe em `origin/main` e não existe no publicado (`reestruturacao/v6`)

Data da auditoria: 29/12/2026. Base comum: `89bf9f4` (08/12/2026).
- `origin/main` (tip `0bc99f5`, 16/12/2026): 78 commits depois da base, esquema v32, 175 testes (175/175 no esquema do código e 175/175 no esquema da produção).
- Publicado (`HEAD` = `626887f`, ramo `reestruturacao/v6`): 21 commits depois da base, esquema v37, 97 testes (92 passam e 5 falham no esquema do código; **50 passam e 42 falham** no esquema da produção, `teste/esquema_producao.sql` de main).

Como foi verificado: `git log 89bf9f4..origin/main`, `git diff 89bf9f4 <ramo>`, grep no `src/` dos dois ramos, e os testes que só existem em main rodados contra o código publicado numa cópia temporária (`/tmp/adapt`, fora do repositório). Nada foi alterado em `/home/claude/play-os`.

Observação geral: o publicado **não mexeu em REGRAS.md nem MELHORIA_CONTINUA.md**. O REGRAS.md publicado ainda diz "Sem decoração" (seção 1), embora o código publicado tenha catálogo de decoração. As seções 10 a 13 e o histórico de decisões de 14 a 16/12 só existem em main.

---

## 1. Tabela: main x publicado

Legenda: **sim** = já existe no publicado; **parcial**; **não**. "Grep" conta ocorrências em `src/` do publicado (H) e de main (M).

### 1.1 Correções de bugs e regras de cilindro

| # | Funcionalidade / correção de main (commit) | Arquivos em main | Já existe no publicado? (evidência) | Decisão do dono | Recomendação |
|---|---|---|---|---|---|
| 1 | Cliente com CPF grava `consumidor` (produção recusava `pessoa_fisica` com "Erro interno"); editar não troca o tipo (`4e4e0cd`) | `src/clientes_custodia.js`, `src/esquema.js`, `teste/cliente_tipo.test.mjs` | **Não.** `src/clientes_custodia.js:253` e `:315` ainda gravam `'pessoa_fisica'`. `cliente_tipo.test.mjs` contra o publicado: 0/5. O mesmo INSERT no esquema da produção dá `CHECK constraint failed: tipo IN ('decoradora','consumidor','revenda','empresa')` | Jow aprovou publicar, 16/12/2026 16:55 | **Portar já** (P0). Mudança pequena e isolada (`tipoClienteValido`/`TIPOS_CLIENTE` + CHECK no esquema do código) |
| 2 | Diárias: marcar pago e abonar gravam `pedido_olist` (NOT NULL na produção) (`df7e395`) | `src/cilindros.js` | **Não.** `src/cilindros.js:580` e `:610` inserem em `diarias_lancamentos` sem `pedido_olist`. No esquema da produção: `NOT NULL constraint failed: diarias_lancamentos.pedido_olist` | Mesma aprovação (16/12 16:55) | **Portar já** (P0). Duas linhas |
| 3 | `enviar()` do contrato gravava em `enviado_canal`, coluna que não existe (`ed064f4`) | `src/contratos.js` | **Não.** `src/contratos.js:815` ainda usa `enviado_canal`; o esquema do código e o da produção só têm `enviado_via`. Marcar contrato como enviado pelo WhatsApp falha | Parte do pacote "contrato a 1 toque" (13/12, ramo aprovado e publicado na época) | **Portar já** (P0). Atenção: main corrigiu só a linha 815; a linha 855 (webhook) continua com `enviado_canal` nos **dois** ramos — corrigir também |
| 4 | Cobrança de diária no WhatsApp com o nome do cliente (antes "Olá !") (`acdde8e`) | `src/os.js`, `src/pagina.html` | **Não.** `src/os.js:810` monta `ref` sem `cliente_nome`; `pagina.html:2615-2618` usa `it.ref?.cliente_nome`. Teste 7 de `os_sla_caca.test.mjs` de main falha no publicado | Aprovado 14/12/2026 23:54 | **Portar** (1 linha em `os.js` + `wppOla` na tela) |
| 5 | Troca feita pelo motorista sem medir; cilindro volta `em_transporte` até o estoque medir (`43b3df7`) | `src/operacoes.js` | **Não.** `src/operacoes.js:312` chama `lerManometro` sempre na troca; `lerManometro` lança erro sem leitura ou motivo. A tela publicada diz "Motorista medirá o manômetro na coleta" (`pagina.html:2205`), o contrário da regra | Aprovado 14/12 23:54 (REGRAS 10, "correção da regra da seção 5") | **Portar** (lógica `somenteMotoristaTroca` cabe em `operacoes.js` publicado, que é o mesmo arquivo com acréscimos) |
| 6 | Cilindro sem localização (`desconhecida`) pode voltar de cliente em troca/retirada/devolução (`497ad88`) | `src/operacoes.js`, `src/fluxo.js` | **Não.** `LOCAIS_DE_VOLTA`: H=0, M=6. `operacoes.js:281` só aceita `no_cliente`/`em_transporte`. Na produção há 157 cilindros sem localização (MELHORIA_CONTINUA de main) | Aprovado 14/12 23:54 | **Portar** (P0 operacional: sem isso, a devolução desses cilindros é recusada) |
| 7 | Cilindro que voltou da rota aparece na hora no Hoje do estoque ("Receber e medir") (`331d9da`) | `src/os.js` | **Parcial.** O publicado só mostra depois de 24h úteis (`os.js:701`, item `parado_caminhao`); `voltando_recentes`: H=0 | Aprovado 14/12 23:54 | **Portar** (bloco autocontido em `os.js`) |
| 8 | Cilindro separado para pedido da rota não sai pelo balcão nem por outro pedido (`b33cd2d`) | `src/operacoes.js` | **Não.** O publicado marca `situacao_com='reservado'` (`operacoes.js:1483`), mas entrega/troca do balcão não confere a reserva. `exigirCilindroLivreParaRota`: H=0 | Aprovado 14/12 23:54 | **Portar** (função genérica sobre `rotas_paradas`, que o publicado mantém) |
| 9 | Pedido não sai com cilindro separado que já saiu da Play; separação avisa qual trocar (`14e595e`) | `src/fluxo.js`, `src/os.js` | **Não** (`cilindroSumiu`: H=0). Depende do fluxo de main | Aprovado 14/12 23:54 | **Reescrever** na checagem de liberação do publicado (`catalogo.js:~2300`, `motivosBloq`) |
| 10 | Lista do balcão não oferece cilindro reservado (`5b5dcdb`) | `src/pagina.html` | **Não** (`'uso_interno', 'reservado'`: H=0) | Aprovado 14/12 23:54 | **Portar** (filtro de 1 linha na tela do balcão publicada) |
| 11 | Sem sinal: aviso em português, nova tentativa repete a `idempotency_key`, toque duplo vira 1 envio (`7a503fa`) | `src/pagina.html` | **Não** (`_emVoo`, `_chaveSemResposta`, `semRede`: H=0) | Aprovado 14/12 23:54 | **Portar** (camada sobre `api()` na tela, independente do desenho) |
| 12 | Importar clientes em lote: 500 clientes = 7 consultas (`3d08eb1`) | `src/clientes_custodia.js` | **Não.** Medido: publicado faz **502** consultas para 500 clientes; main faz 7. Passa do limite de 50/requisição do plano gratuito do D1 | Regra de REGRAS 10 (limite Cloudflare, 14/12) | **Portar** |
| 13 | Vendedora atende no balcão (permissão `balcao`) e cadastra o casco do cliente (`e6c7303`, `fb3076b`) | `src/acesso.js`, `src/operacoes.js`, `src/cilindros.js`, `src/index.js` | **Não.** `vendas` no publicado não tem `operacoes` nem `balcao`; `balcaoCadastraCasco`: H=0; só `ESTOQUE` cadastra cilindro | Jow, 16/12/2026 ("balcão: os dois"), aprovado 15:34 | **Portar** (permissão + 4 checagens `pode(u,'balcao')`) |
| 14 | Função `producao` (Josué e Matheus) | `src/acesso.js` | **Parcial.** Publicado tem `montagem` e `personalizacao` com permissão `producao`, mas **não tem a função `producao`**. Se algum usuário da produção ficou com `funcao='producao'` (criada por main), no publicado ele fica sem permissão nenhuma | Jow, 16/12/2026 | **Conferir no D1** (`SELECT funcao, count(*) FROM usuarios GROUP BY funcao`) e, se houver, mapear para `montagem` ou adicionar alias |

### 1.2 Rota em turnos, nota, OS por pedido

| # | Funcionalidade (commits) | Arquivos | No publicado? | Decisão do dono | Recomendação |
|---|---|---|---|---|---|
| 15 | Rota em turnos: manhã corte 10:00/fim 12:00, tarde 14:00/18:00, sem sábado; o que não está pronto passa sozinho para a próxima rota com motivo; "um pedido não trava o outro"; sair com os prontos em 1 toque (`3434981`, `e8aeecd`, `21dfc8d`) | `src/regras_rota.js` (206 linhas, funções puras), `src/fluxo.js` (808), `src/os.js`, `src/index.js` | **Não.** `rota_manha_corte`, `turno`, `cortes_perdidos`, `excecao_janela`, `data_prevista`: H=0. O publicado tem "Roteirizador" (`/api/logistica/roteirizar`) que ordena por hora/área, sem corte | Pedido do Jow 14/12/2026 (REGRAS 10). Horários da tarde "A CONFIRMAR" | **Reescrever no novo desenho.** `regras_rota.js` é puro e pode ser portado inteiro; a aplicação (corte, saída em lote) precisa ser refeita sobre `ordens_servico` + `os_producao` + `rotas_paradas` do publicado. `fluxo.js` não encaixa: os dois ramos criaram colunas diferentes em `ordens_servico` |
| 16 | **"A nota não trava o pedido"** — chave `nota_exige_entrega`, desligada (`2f9121b`) | `src/esquema.js`, `src/regras_rota.js`, `src/index.js`, `src/pagina.html` | **Respeitado por ausência.** O publicado não tem nota fiscal na OS (`nota_status`, `nota_numero`, `nota_exige_entrega`: H=0); a única nota é a do fornecedor. Nada trava por nota | Jow, 16/12/2026 20:32: "não precisa se preocupar com a nota" | **Não portar agora.** Se a nota entrar no publicado, nascer com `nota_exige_entrega='0'` |
| 17 | Contrato pendente trava a **saída**, não a criação do pedido | `src/fluxo.js`, `src/operacoes.js` | **Parcial.** `operacoes.js:1430-1441` (agendar rota) ainda recusa cliente sem contrato, mas a OS unificada com `aguardar_producao` entra na esteira e só trava a saída (`catalogo.js:2303`, `:2395`) | Jow, 14/12/2026 | **Reescrever**: aplicar a mesma regra ao agendamento direto |
| 18 | 1 OS por pedido (vários cilindros + decoração), fecha no último item | `src/fluxo.js`, `src/os.js`, `src/operacoes.js` | **Parcial.** O publicado tem OS Unificada / Pedido Misto (`/api/os/unificada`, `os_producao`, convergência na Expedição) — mesmo objetivo, outro modelo de dados | Jow, 14/12/2026 | **Manter o do publicado**; conferir com os cenários de `fluxo_rota.test.mjs` |
| 19 | Quadro do dia por turno (Preparar · Pronto p/ sair · Na rua · Entregue) | `src/pagina.html` | **Parcial.** Publicado tem Kanban na Produção e na Expedição, sem turno | Jow, 14/12/2026 | **Reescrever** quando o turno existir (item 15) |
| 20 | Saúde do fluxo para a gestão (% na rota prometida, cortes por motivo, encaixes) | `src/fluxo.js` (`indicadoresFluxo`) | **Não** | REGRAS 10 | **Reescrever** junto com o item 15 |

### 1.3 Decoração

| # | Funcionalidade (commits) | Arquivos | No publicado? | Decisão do dono | Recomendação |
|---|---|---|---|---|---|
| 21 | **Catálogo do caderno: 64 modelos** (51 ativos, 13 desativados por item sem custo), 109 insumos novos, 404 itens de composição, tempos de montagem (`23970f2`, `17d425d`, `f919538`, `927a0c5`) | `src/semente_caderno.js`, `src/semente_caderno_dados.js` (4.982 linhas), `public/catalogo/cad-*.jpg` + `mini/` | **Não no código; sim no banco.** O publicado não lê `decor_modelos`/`decor_modelo_itens`/`decor_insumos` (grep H=0 em `catalogo.js`). Seu catálogo são 260 modelos `DEC-*` em `catalogo_modelos`, **todos com `itens: []`** (sem composição) e `pagina_caderno` nulo. Os 92 `decor_modelos` do D1 = 28 do Drive + 64 do caderno, carregados pela v31/v32 quando main estava no ar: **os dados estão lá, mas órfãos**. As 92 fotos e 92 miniaturas (`public/catalogo/*.jpg`, `mini/`, 7,1 MB) **não existem nos assets publicados** (só `cartelas/ decoracoes/ fontes/ prod/`), então `foto` desses registros aponta para 404 | Jow, 14/12/2026: 64 modelos, 13 desativados, vinil R$ 2,50 provisório | **Reescrever no novo desenho**: migrar do D1 (`decor_modelos` + `decor_modelo_itens`) para `catalogo_modelos.itens_json` e copiar as imagens de main. O mapeamento de insumos não é automático: dos 87 insumos do caderno com código do Gestor, 19 batem com `PRODUTOS_INICIAL` do publicado e 0 com `PRICING_INICIAL` (códigos tipo `LATEX-05-LISO`). Não portar `semente_caderno.js` (escreve em tabelas que o publicado não usa e já rodou: marca `semente_caderno_20261214` em `meta`) |
| 22 | Catálogo inicial do Drive: 28 modelos com foto e composição estimada | `public/catalogo/*.jpg`, carga no D1 | **Mesma situação do item 21** (dados no D1, fotos ausentes) | Jow, 14/12/2026 | Junto com o 21 |
| 23 | Custo novo do insumo atualiza os modelos; orçamento guarda o preço do dia (`a85154a`) | `src/decoracao.js` | **Parcial.** Publicado tem Central de Pricing com reajuste em lote; como os modelos não têm composição, não há o que propagar | Jow, 14/12/2026 ("tudo o que a decoração consome é insumo") | **Reescrever** depois do item 21 |
| 24 | Insumo sem custo marcado, filtro "Sem custo", modelo mostra quantos itens sem custo (`507c6b1`) | `src/decoracao.js`, `src/pagina.html` | **Não** (`itens_sem_custo`: H=0) | Jow, 14/12/2026 | **Reescrever** sobre `pricing_itens` |
| 25 | Separação da decoração somada por cor com reserva de perda (`decor_perda_pct`) (`9a0b0e4`, `86b668c`) | `src/decoracao.js`, `src/pagina.html` | **Parcial.** Publicado tem `itens_separacao_json` em `os_producao` e fila de Produção por setor; sem soma por cor nem reserva de perda | REGRAS 11 | **Reescrever** quando houver composição |
| 26 | Números da decoração (vendidas, ticket, % orçamentos fechados; custo/margem só gestão) | `src/decoracao.js` | **Parcial.** Publicado tem `/api/gestao/resumo-negocio`; esconde `custo_unit` fora da gestão (`index.js`) | REGRAS 11 | Conferir o que falta; baixa prioridade |

### 1.4 Contrato

| # | Funcionalidade | Arquivos | No publicado? | Decisão do dono | Recomendação |
|---|---|---|---|---|---|
| 27 | Modelo de contrato em branco (`GET /modelo-contrato`, só com login) (`ed064f4`) | `src/contratos.js`, `src/index.js`, `src/pagina.html` | **Não** (`paginaModeloEmBranco`: H=0; `contrato_acesso.test.mjs`: 0/6) | Pedido do Jow 13/12/2026 | **Portar** (função isolada + 1 rota) |
| 28 | Enviar cópia do contrato assinado pelo WhatsApp (`copia_enviada`) | `src/contratos.js`, `src/pagina.html` | **Não** (`whatsapp_copia`, `enviarCopiaCtr`: H=0) | 13/12/2026 | **Portar** |
| 29 | Abrir contrato em aba nova + "Voltar ao Play OS" só para a equipe logada (`ed92891`) | `src/contratos.js` (`paginaPublica(env, token, {equipe})`), `src/index.js` | **Parcial.** "Abrir contrato" existe na lista (`pagina.html:5781`); "Voltar ao Play OS": H=0 | Jow, 16/12/2026 20:32 | **Portar** (servidor: 3 linhas; tela: botões onde há "Mandar contrato") |

### 1.5 Telas e menu (desenho)

| # | Funcionalidade | Arquivos | No publicado? | Decisão do dono | Recomendação |
|---|---|---|---|---|---|
| 30 | Gavetas por função, início com a próxima tarefa, "linha reta" (uma pergunta por tela) no Balcão, Pedido, Separar, Receber; Encher com um botão por cilindro (`1879ea8`…`2793348`) | `src/pagina.html` | **Não** (`gaveta`: H=0, M=76; `gavetas_tela.test.mjs`: 0/9) | Aprovado 16/12 15:34 (depois reorganizado pela seção 13) | **Reescrever no novo desenho** se o Jow mantiver o pedido "linha reta"; o menu do publicado é outro (Hoje · Catálogo · Produção · Expedição · Cilindros · Clientes · Gestão) |
| 31 | Menu por ordem de serviço (Hoje · Ordens de serviço · Cilindros · Clientes · Gestão; abas por área; Nova OS porta única) (`3efcc6b`…`0bc99f5`) | `src/pagina.html` | **Não** (`menu_os.test.mjs`: 0/10). Conflita com o menu do publicado | Aprovado 16/12/2026 20:17 | **Decisão do Jow** entre os dois desenhos; não portar às cegas |
| 32 | Contratos e Cobrar em Clientes; Prazos em OS (`8d08077`) | `src/pagina.html` | **Parcial.** Contratos está em Clientes (`pagina.html:1359`); Prazos fica em Gestão › "Operação & Prazos" | Jow, 16/12/2026 20:25 | Ajuste pequeno de menu, junto com o 31 |
| 33 | Topo sem Nova OS nem Identificar; Identificar em Cilindros (`f4388ac`) | `src/pagina.html` | **Parcial.** Identificar já fica na barra de Cilindros (`pagina.html:3796`) | Jow, 16/12/2026 20:27 | Conferir na tela publicada |
| 34 | Passo 2 com três respostas (Levar cheio · Trocar · Devolver / Entregar cheio · Trocar · Buscar) e casco à parte (`d8ba42c`, `0bc99f5`) | `src/pagina.html` | **Não** (`topo_passo2_contrato.test.mjs`: 1/5) | Jow, 16/12/2026 20:27 ("muitas opções, confunde") | **Reescrever** nos modais do publicado |
| 35 | Motorista: botões de 52–62 px (Entreguei, Não atendida, Maps/Waze, Confirmar) (`e93d010`) | `src/pagina.html` | **Não** (`min-height:62px`/`52px`: H=0) | Jow, 16/12/2026 ("o botão tá pequeno") | **Portar** (CSS) |
| 36 | "Endereço do cliente" em vez de "casa" (`0fe130b`) | `src/pagina.html` | **Sim** (grep "casa do cliente": H=0) | Jow, 16/12/2026 | Nada a fazer |
| 37 | Recado para o motorista; oportunidade de próxima carga para a vendedora; Caça-cilindros da coordenação (`a038be8`, `49eabd6`, `5e3512d`) | `src/pagina.html`, `src/os.js` | Recado: **não** (H=0). Oportunidade: **parcial** (lembrete de vencimento, `pagina.html:2707`). Caça-cilindros: **sim** (menu Cilindros) | Aprovado 16/12 15:34 | Recado: **portar** (campo opcional na OS) |
| 38 | Uma cor por área no menu (`660a11d`); menu lateral não volta ao topo (`fc8736b`) | `src/pagina.html` | **Não** (H=0) | — | Opcional; o de rolagem é barato |

### 1.6 Testes e infraestrutura

| # | Funcionalidade | Arquivos | No publicado? | Decisão do dono | Recomendação |
|---|---|---|---|---|---|
| 39 | **Testes no esquema da produção** (`npm run test:producao`, `npm test` roda os dois) (`c59a1c7`, `ec1a9dd`) | `teste/esquema_producao.sql` (943 linhas, estrutura do D1 em 16/12), `teste/com_esquema_producao.mjs`, `package.json` | **Não.** Rodado no publicado: **50/92 passam, 42 falham** (35 por `CHECK ... tipo IN (...)`, mais `pedido_olist` e outros) | Registrado no histórico de 16/12 16:55 | **Portar já** (P0). Antes, atualizar `esquema_producao.sql` com `SELECT sql FROM sqlite_master` do D1 atual (v37), porque o arquivo é de 16/12 |
| 40 | Limite de consultas por requisição (contador de D1) | `teste/limite_consultas.test.mjs` | **Não** | REGRAS 10 (limite Cloudflare) | **Adaptar** o contador (`criarEnvContado`) às telas do publicado |
| 41 | `wrangler.jsonc` com `assets` | `wrangler.jsonc` | **Sim** (publicado já tem `assets` com binding `ASSETS`) | — | Nada a fazer |
| 42 | Docs: REGRAS.md seções 10–13 e histórico; MELHORIA_CONTINUA de 13 a 16/12 | `REGRAS.md`, `MELHORIA_CONTINUA.md` | **Não.** REGRAS publicado ainda diz "Sem decoração" | Fonte de verdade do projeto (REGRAS.md, linha 1) | **Portar os textos** e reconciliar com o desenho v6, marcando o que foi substituído |

---

## 2. Pontos de atenção

### (a) Bugs de produção corrigidos em main e ausentes no publicado
- **Cliente com CPF:** o código publicado grava `tipo='pessoa_fisica'` (`clientes_custodia.js:253`, `:315`). O D1 da produção tem `CHECK (tipo IN ('decoradora','consumidor','revenda','empresa'))` em `clientes` (segundo `esquema_producao.sql` de main). O publicado só faz migração aditiva (`addCols`, sem recriar tabelas), então a regra continua lá. Reproduzido: o INSERT dá `CHECK constraint failed`. Efeito: o mesmo "Erro interno" do print do Jow de 16/12 16:23 ao cadastrar ou completar cliente com CPF.
- **Diárias:** `cilindros.js:580` (abono) e `:610` (pagamento) não mandam `pedido_olist`, que é `NOT NULL` na produção. Reproduzido: `NOT NULL constraint failed: diarias_lancamentos.pedido_olist`. Efeito: marcar pago ou abonar dá "Erro interno".
- **Também ausente:** contrato marcado como enviado grava em `enviado_canal`, coluna que não existe (item 3).
- Recomendação: portar os três antes de qualquer outra coisa e confirmar no D1 com `SELECT sql FROM sqlite_master WHERE name IN ('clientes','diarias_lancamentos','contratos')`.

### (b) "A nota não trava o pedido" (`nota_exige_entrega`)
O publicado não tem nota fiscal no pedido (nenhuma ocorrência de `nota_status`, `nota_exige_entrega` ou `nota_numero`). Então a decisão do Jow de 16/12 20:32 é respeitada por ausência. Não há o que portar agora; se a nota for criada no v6, deve nascer desligada.

### (c) Regras de rota e corte manhã/tarde (`regras_rota.js`)
O publicado não tem turnos, corte, passagem automática para a próxima rota nem exceção da gestão. O que tem é o Roteirizador, que ordena paradas. `regras_rota.js` é feito só de funções puras (`regrasRota`, `validarRegrasRota`, `horaValida`, `diaSemana`…) e importa apenas `somarDias` de `regras.js`. Dá para copiar inteiro. Já a aplicação (`fluxo.js`, 808 linhas) depende das colunas que main criou em `ordens_servico` (`fluxo`, `turno`, `data_prevista`, `nota_*`, `cortes_perdidos`…) e do `os_eventos`, que o v6 não usa. Ela precisa ser reescrita sobre `os_producao` e `rotas_paradas`. Horários da tarde (14:00/18:00) e coleta sem nota continuam "A CONFIRMAR" pelo Jow.

### (d) Caderno de 64 modelos (`semente_caderno`) e os 92 `decor_modelos` do D1
Sim, os dados já estão no D1: 92 = 28 do Drive + 64 do caderno, carregados pela v31/v32 de main, com a composição em `decor_modelo_itens` e os 109 insumos em `decor_insumos`. Só que o código publicado **não lê essas tabelas**: ele usa `catalogo_modelos` (260 `DEC-*` sem composição) e `pricing_itens`. Além disso, os arquivos de imagem desses 92 modelos (`public/catalogo/*.jpg` e `mini/`) **não estão nos assets publicados**. Portar `semente_caderno.js` não adianta, porque ela escreve nas tabelas antigas e já foi marcada como rodada em `meta`. O caminho é uma migração única `decor_modelos` → `catalogo_modelos`, mais a cópia das 184 imagens e o mapeamento manual dos insumos para os códigos do v6 (só 19 de 87 batem automaticamente).

### (e) Testes no esquema da produção
Esta é a peça de maior valor e menor custo. Com ela, a suíte publicada cai de 92/97 para 50/92 no banco igual ao da produção, e isso mostra os bugs (a) antes do deploy. Portar `teste/esquema_producao.sql`, `teste/com_esquema_producao.mjs` e os dois scripts do `package.json`. Atualizar o `.sql` com a estrutura atual do D1 (v37), porque o arquivo de main é de 16/12. Observação: algumas falhas são do próprio teste, não do app (ex.: `melhoria_ciclo4.test.mjs` insere em `comodatos` sem `termo_token`; main ajustou esse teste com 2 linhas).

---

## 3. Testes de main que podem ser adaptados para o código publicado

Rodados contra o código publicado numa cópia temporária:

| Teste de main | Resultado no publicado | Adaptação |
|---|---|---|
| `com_esquema_producao.mjs` + `esquema_producao.sql` | roda (50/92 da suíte publicada passam) | **Direto**, depois de atualizar o `.sql` |
| `cliente_tipo.test.mjs` (5) | 0/5 (espera `consumidor`, recebe `pessoa_fisica`) | **Direto**: passa quando o item 1 for portado |
| `os_sla_caca.test.mjs` (teste 7, nome na cobrança) | 4/5 (falha o 7) | **Direto**: passa com o item 4 |
| `contrato_acesso.test.mjs` (6) | 0/6 (`paginaModeloEmBranco is not a function`) | **Direto** depois de portar os itens 27–28; os testes de tela precisam dos seletores do publicado |
| `primeiro_dia_cilindros.test.mjs` (3) | não carrega (importa `regras_rota.js` e `fluxo.js`) | **Adaptar**: trocar `Fluxo.criarOSRota` por `Ops`/`Cat.abrirOSUnificada`; as asserções (troca sem medir, `desconhecida` volta, Hoje do estoque) valem como estão |
| `cenarios_pdf_p0.test.mjs` (5) | não carrega | **Adaptar**: ES-14/OS-07 (reserva) e os 3 testes de tela (sem sinal, toque duplo, balcão sem reservado) são independentes do fluxo; RT-02 precisa do equivalente no v6 |
| `gavetas_permissoes.test.mjs` (5) | não carrega (importa `regras_rota.js`) | **Adaptar**: os 5 testes são de permissão (vendedora no balcão, produção só separa); só 1 usa `Fluxo` |
| `limite_consultas.test.mjs` (3) | não carrega | **Adaptar** o contador; o teste de 500 clientes é direto (publicado: 502 consultas, main: 7) |
| `topo_passo2_contrato.test.mjs` (5) | 1/5 | Só se o desenho de main for escolhido (item 31) |
| `fluxo_rota.test.mjs`, `linha_reta.test.mjs`, `gavetas_tela.test.mjs`, `menu_os.test.mjs`, `decoracao_catalogo.test.mjs`, `decoracao_tela.test.mjs`, `semente_caderno.test.mjs` | não carregam ou 0% | **Não portar como estão**: dependem de `fluxo.js`, `decor_modelos` ou do menu de main. Servem de especificação (lista de cenários) para reescrever o turno e a decoração no v6 |

Baseline do publicado para comparação: no esquema do código, 5 testes já falham (`auditoria_massiva_e2e` 1, `melhoria_catalogo_os` 2, `melhoria_ciclo3` 1, `melhoria_ciclo8` 1).

## Ordem sugerida
1. P0 (horas): itens 1, 2, 3 (+ linha 855), 39 com `.sql` atualizado, 6, 12.
2. P1: 4, 5, 7, 8, 10, 11, 13, 14 (consulta ao D1), 27–29, 35, 42.
3. Desenho (precisa do Jow): 15/19/20 (turnos), 21–25 (migrar os 92 modelos com composição), 30–34 (menu).
