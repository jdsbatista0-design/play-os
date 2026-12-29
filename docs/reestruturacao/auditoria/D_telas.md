# D — Auditoria de Telas (UX/Frontend) · Play OS

Escopo: `/home/claude/play-os/src/pagina.html` (branch `reestruturacao/v6`, 11.028 linhas, 785.247 bytes), comparado com as rotas de `src/index.js`.
Método: leitura estática do código (grep/python). Nada foi executado no navegador; onde digo "quebra" é dedução da leitura do código, com a linha indicada.

---

## 1. Estrutura de navegação atual

### 1.1 Mecânica
- Um único estado global `S` (linha 684) guarda a aba atual (`S.aba`) e dezenas de sub-estados (`cilSub`, `cliSub`, `prodSub`, `rotasSub`, `cfgSub`, `cfgTab`, `indTab`, `catSub`, `gvModo`, `cacaTab`, `ctrSit`...).
- Navegação por `ir(aba, sub)` (linha 1014). Ela grava `location.hash` (1071–1072), chama `render()` e `carregar(aba)` (1073–1074).
- `window.addEventListener('hashchange', aplicarHash)` (linha 11024). `aplicarHash()` (1085) **também** chama `render()` e `await carregar(aba)` (1171–1172) e reaplica as regras de perfil.
- O shell é `render()` (1298). O menu é o array `menu` (1325–1375), filtrado por `show`. No celular há uma barra inferior `.mnav` com até 5 abas (`mobPrior`, 1395–1399; HTML em 1476–1478). O menu lateral vira gaveta abaixo de 920px (CSS 406–415).
- Os comentários dizem "5 áreas diretas" (linhas 1013 e 1297), mas o menu tem **7 grupos**: Hoje · Catálogo · Produção · Expedição · Cilindros · Clientes · Gestão. Os comentários estão desatualizados.

### 1.2 Regras por perfil/função (linhas 1301–1309 no `render`, repetidas em 1092–1100 no `aplicarHash`)
| Variável | Quem |
|---|---|
| `isMot` | motorista, entrega (não gestão) |
| `isPers` / `isMont` | personalizacao / montagem |
| `isVendas` | vendas, comercial |
| `podeBalanco` | gestão, estoque, operacao, coordenacao |
| `podeCatalogo` | todos menos motorista |
| `podeProducao` | gestão, estoque, operacao, coordenacao, montagem, personalizacao, vendas, comercial, ou permissão `producao` |

Funções existentes no backend (`acesso.js` 6–20): admin, gestao, estoque, motorista, coordenacao, vendas, montagem, personalizacao, e as legadas operacao, entrega, comercial, financeiro.

### 1.3 O que cada função vê no menu
| Função | Itens de 1º nível (rótulo visível) | Subitens no menu lateral | Abas no celular (`.mnav`) |
|---|---|---|---|
| admin / gestao | Hoje, Catálogo, Produção, Expedição, Cilindros, Clientes, Gestão (**7**) | Cilindros: Todos · Caça-cilindros · Inventário e histórico. Clientes: Clientes · Contratos. Gestão: Central de Pricing · Saúde & Balanço · Operação & Prazos · Equipe & Regras (**9 subitens**) | Hoje, Catálogo, Produção, Expedição, Cilindros. **Clientes e Gestão só pelo hambúrguer** |
| estoque / operacao | os mesmos 7 | Gestão tem só "Balanço de Gás" (1372) | igual à gestão |
| coordenacao | os mesmos 7 | Gestão tem só "Operação & Prazos" (1370) | igual |
| financeiro (legado) | Hoje, Catálogo, Expedição, Cilindros, Clientes (5) (+Produção se tiver a permissão) | Cilindros 3, Clientes 2 | 4–5 |
| vendas / comercial | Catálogo, Produção, Clientes (3) | Clientes 2 | Catálogo, Clientes (`mobPrior` 1396 não inclui Produção) |
| montagem | "Decorações" (Catálogo→modelos), "Minha Fila" (2) | — | 2 |
| personalizacao | "Fontes (88)", "Minha Fila" (2) | — | 2 |
| motorista / entrega | "Minhas Rotas" (1) | — | 1 |

### 1.4 Profundidade
Menu → subitem → abas em pílula dentro da tela → modal (`abrirModal`, 59 chamadas) → submodal (`abrirSubModal`) → confirmação (`pedirConfirmacao`, 17 usos). Na prática são **até 5 níveis**. Exemplo: Gestão › Saúde & Balanço › pílula "Giro & Custódia" › modal do cilindro › submodal "Uso interno".

Abas internas (pílulas) por tela:
- Catálogo: 3 (Vitrine / Decorações & Arranjos / Fontes) — 7846–7852, 7882
- Produção: 4 (Esteira Balão Cheio / Esteira Cilindros / Montar Orçamento / Orçamentos) — 10666–10671
- Expedição: 4 (Painel de Expedição / Roteirizador / Modo Motorista / Histórico de OS) — 4142–4147. O Painel tem mais 4 filtros de modalidade (4410–4413).
- Cilindros › Todos: 3 modos (Lista / Kanban / Por Tamanho) — 3789–3792. Cilindros › Inventário e histórico: 2 pílulas (4932–4935). Caça: 3 abas (Vencidos / Perdidos / No caminhão).
- Gestão › Saúde & Balanço: 3 pílulas (Resumo do Negócio / Balanço de Gás / Giro & Custódia) — 7196–7200. Gestão › Equipe & Regras: 3 pílulas (Equipe & Acessos / Regras, Capacidades & Contratos / Auditoria, Antifraude & CSV) — 7218–7222.
- Clientes › Contratos: 4 filtros por cartão (Aguardando assinatura / Ativos / Atrasados / Arquivados) — 5460–5476.

Problemas estruturais:
- **Toda navegação carrega os dados duas vezes.** `ir()` chama `carregar(aba)` (1074) e muda o hash. O `hashchange` dispara `aplicarHash()`, que chama `carregar(aba)` de novo (1172). Na Gestão (do perfil gestão) são 15 requisições em paralelo (1256–1273), portanto 30 por clique. No Hoje são 4×2.
- **Vendas não consegue abrir a Produção.** O menu mostra "Produção" para vendas/comercial (`podeProducao`, 1308). Mas o `aplicarHash` força vendas a ficar em `catalogo` ou `clientes` (1164–1165). Como `ir()` muda o hash, o clique em Produção (e também "Montar Orçamento na Produção" 7794/7811, `abrirMinhaMontagem` 7748–7751, e os atalhos da busca global 1496) acaba levando o vendedor de volta ao Catálogo. As ações de vendas dentro da Produção (`acoesTopo` 10653–10657, "Enviar p/ Álvaro") ficam inalcançáveis por navegação. É dedução da leitura, precisa ser confirmada no navegador.
- As sub-abas trocadas por pílula usam `render()` e não `ir()`, então o hash não muda. O botão Voltar do celular e links copiados não levam à sub-tela.

---

## 2. Inventário de telas, abas e modais

### 2.1 Telas principais (corpo da página)
| Nome visível | Função JS (linha) | Endpoints (via `carregar`/funções próprias) | Para quem |
|---|---|---|---|
| Login | `telaLogin` 1615 | POST /api/entrar, /api/sair | todos |
| **Hoje** | `telaVisaoGeral` 2583 | /api/central, /api/visao-geral, /api/cilindros/matriz, /api/clientes (1197–1203) | gestão, estoque/operacao, coordenacao, financeiro |
| Catálogo › Vitrine | `telaCatalogo` 7836 → `renderCatProdutos` 7945 | /api/catalogo/produtos, /api/catalogo/produtos/:id, …/esgotado | todos menos motorista (não aparece para montagem/personalização) |
| Catálogo › Decorações & Arranjos | `renderCatModelos` 8307 | /api/catalogo/modelos, /api/catalogo/modelos/:id, …/dimensoes, …/esgotado | idem + montagem ("Decorações") |
| Catálogo › Fontes (88) | `renderCatFontes` 9083 | /api/catalogo/fontes | idem + personalização |
| Produção › Esteira Balão Cheio (5 colunas: 0 Vendedores · 1 Separação·Álvaro · 2 Personalização·Matheus · 3 Montagem·Josué · 4 Prontos·Wagner; 10703–10736) | `telaProducao` 10572 | /api/producao, /api/catalogo/selecoes, /api/catalogo/fontes, /api/contratos, /api/gestao-vista, /api/logistica?incluir_producao=1, /api/pricing (`carregarProducao` 10183); POST /api/producao/:id/etapa, …/pendencia, …/pendencia/resolver | gestão, estoque, operacao, coordenacao (vendas: ver item 1.4) |
| Produção › Esteira Cilindros (6 colunas) | `renderEsteiraCilindrosProd` 10824 | mesmos dados; POST /api/logistica/:id | idem |
| Produção › Montar Orçamento (configurador/"Estúdio") | `renderCatConfigurador` 9289 (+ `gerarSimulacaoArranjoCanvas` 9592) | /api/catalogo/produtos, POST /api/catalogo/selecoes(/:id) | idem |
| Produção › Orçamentos | `renderCatSelecoes` 10084 | /api/catalogo/selecoes | idem |
| Minha Fila · Personalização (Matheus) | `telaProducao` ramo `isPers` 10600 | /api/producao?setor=personalizacao | personalização |
| Minha Fila · Montagem (Josué) | `telaProducao` ramo `isMont` 10620 | /api/producao?setor=montagem | montagem |
| Expedição › Painel de Expedição (3 colunas: Fila de Saída · Em Rota · Concluídas) | `telaRotasUnificada` 4117 → `telaRotasDia` 4375 | /api/gestao-vista, /api/clientes, /api/os (1209–1213); POST /api/logistica/:id, …/concluir, GET …/foto | gestão, estoque, operacao, coordenacao, financeiro |
| Expedição › Roteirizador | `telaRoteirizador` 4191 | POST /api/logistica/roteirizar | idem + motorista |
| Expedição › Modo Motorista / **Minhas Rotas** | `telaRotasDia` com `S.modoMotorista` (4386) + `telaRotasModoMotoristaCard` 4337 | idem | motorista (forçado), demais como alternância |
| Expedição › Histórico de OS | `telaOrdensServico` 4691 | /api/os?status= | não motorista |
| Cilindros › Todos (Lista / Kanban / Por Tamanho) | `telaCilindros` 4924 → `telaGestaoVista` 3771 → `renderGVCorpo` 3839 | /api/gestao-vista, /api/clientes, /api/inventarios, /api/operacoes?limit=80, /api/caca (1219–1221); /api/exportar/cilindros | gestão, estoque, operacao, coordenacao, financeiro |
| Cilindros › Caça-cilindros | `telaCacaCilindros` 4752 | /api/caca; POST /api/caca/tentativa | idem |
| Cilindros › Inventário (QR) | `telaInventario` 6220 | /api/inventarios(/:id), …/escanear, …/fechar, …/ciclico, …/itens/:id/(aprovar\|editar\|excluir) | idem |
| Cilindros › Movimentações | `telaHistorico` 6461 | /api/operacoes, POST /api/operacoes/:id/estornar, /api/exportar/operacoes | idem |
| Clientes › Clientes | `telaClientes` 5139 → `telaClientesLista` 5222 | /api/clientes-custodia, /api/clientes (+5 outras em 1230) | todos menos motorista e setores de produção |
| Clientes › Contratos (inclui Diárias e pedidos de prorrogação) | `telaContratosLista` 5447 (+ `telaDiariasLista` 5157) | /api/contratos, /api/diarias, /api/contratos/modelos, /api/prorrogacoes?status=pendente, /api/exportar/contratos | idem |
| Gestão › Central de Pricing | `telaConfiguracoes` 7185 → `renderCatPricing` 8657 | /api/pricing, …/lote, …/reajustar, …/parametros, …/:cod/produtos(/sincronizar), /api/catalogo/sustentacao | só gestão |
| Gestão › Saúde & Balanço › Resumo do Negócio | `telaResumoNegocio` 6560 | /api/gestao/resumo-negocio | só gestão |
| Gestão › Balanço de Gás | `telaBalancoGas` 5918 | /api/gestao/balanco-gas | gestão, estoque, operacao |
| Gestão › Giro & Custódia | `telaIndicadores` 6109 | /api/gestao/utilizacao, /api/exportar/utilizacao | só gestão |
| Gestão › Operação & Prazos | `telaTmaPrazos` 6652 | /api/os/indicadores | gestão, coordenacao |
| Gestão › Equipe & Regras (Equipe / Regras / Auditoria) | `telaConfiguracoes` 7211+ | /api/usuarios, /api/usuarios/permissoes, /api/parametros, /api/contratos/modelos, /api/auditoria, /api/gestao/excecoes, /api/exportar/* | só gestão |

Ao entrar em Gestão, o perfil gestão dispara 15 requisições de uma vez (1256–1273), inclusive Pricing e Auditoria, mesmo quando abre só "Operação & Prazos".

### 2.2 Modais (59 `abrirModal`), agrupados
- **Nova OS (assistente multi-cilindros)** — `iniciarFluxo` 1660 / `renderFluxo` 1907 (~440 linhas) / `concluirFluxo` 2406 → POST /api/os/unificada, /api/operacoes/lote, /api/logistica; gera e exclui comodato dentro do fluxo (`gerarContratoNoFluxo` 2543, `excluirContratoNoFluxo` 2572). Modos: entrega, troca, retirada, enchimento. Abre a partir de 20+ botões (Produção 10659–10660, cartão do cilindro 4995–5000, cliente 5265–5284, Hoje 2692, Caça 4843, soltar cartão no Kanban 3748/3751...).
- **Cilindro**: detalhe `abrirCilindro` 4979; Novo 5071; Editar 5116; Inspeção 5055; Encher 3192; Encher pequenos/casco do cliente 3405; Carga White Martins 3278; Uso interno 2979 / Encerrar 3023; Localizar/Manômetro 3119; Regularizar provisório 3071; Ação em massa 2850; Identificar por QR 7561; Etiqueta QR (janela de impressão) 7641.
- **Expedição**: Concluir parada 4613; Foto comprovante 4600; Detalhe da parada de gás 10743; Tentativa (Caça) 4850.
- **Clientes/Contratos**: Cliente 5271; Novo/editar cliente 5326; Importar CSV 5404; Novo contrato 5546; Contrato criado 5701; Contrato 5764; Prorrogar/solicitar 5869; Encerrar 5884; Modelos de contrato 5893; Decidir prorrogação 2712.
- **Inventário**: Nova conferência 6337; Editar/Excluir sessão 6383/6402; Editar/Excluir item 6417/6445.
- **Catálogo/Produção**: Ficha do produto 8073; Detalhe/Editar decoração 8430/8504; Exportar catálogo ao cliente 7887; Efetivar pedido "Enviar p/ Álvaro" 9891; Orçamento pronto 9870; Detalhe produção 10289; Pendência 10489/10511; Vincular cilindro 10542; Ficha de produção para imprimir 10420; Imagem ampliada 10014.
- **Pricing**: Reajuste em lote 8861; Produtos do pricing 8986; Novo item 9037.
- **Gestão**: Funcionário 7370; Link de acesso 7457; Nova capacidade 7338.
- **Conta**: Alterar senha 1590; Busca mobile 1550; WhatsApp 990.

### 2.3 Código morto (inalcançável a partir de `boot`/`render`/eventos) — ~46 KB de JS
Análise de alcance a partir das raízes (boot, aplicarHash, render): 30 funções nunca são alcançadas, entre elas:
- Módulo inteiro **"Orçamentos de Decoração"** (6748–7184, seção de 57 KB): `telaDecoracao` 6757, `telaDecorCotacoes` 6773, `telaDecorInsumos` 6852, `abrirModalCotacao` 6921, `renderModalCotacao` 7049, `salvarCotacaoSub` 7132 etc. A aba `decoracao` não existe no `render()` (1383–1389), e o `aplicarHash` redireciona `#/decoracao` para o Catálogo (1121–1123). Ainda assim, `carregar('decoracao')` (1246–1255) continua no código.
- `telaFilaDoDia` 5961 (8,8 KB, antiga "fila do dia" com prorrogações). Por isso `/api/fila-dia` nunca é chamado.
- `abrirModalSelecaoCliente` 10118 / `salvarSelecaoCliente` 10149, `abrirConvite` 7543, `addCarrinhoCat` 7729, `levarSelecaoParaConfigurador` 7832, `renderListaCils`/`filtrarCils`/`atualizarListaCil` 4904–4970, `atualizarResumoFluxo` 2376, `acaoRegraZero` 5953.

---

## 3. Tela inicial "Hoje"

Front: `telaVisaoGeral` (2583–2677). Back: `centralHoje` em `os.js` 558–985.

Estrutura igual para todos que a veem:
1. Frase-resumo (`c.frase`) em faixa de destaque (2632).
2. 4 KPIs clicáveis (2634–2655): **Clientes esperando** (OS fora do prazo → Expedição/Histórico de OS), **Fora do controle** (→ Caça), **Diárias a receber em R$** (→ Contratos atrasados), **Cheios prontos** (+ "Em falta: tamanhos" → Cilindros filtrado).
3. Pílulas por dono (2657–2661), **só para a gestão**.
4. Lista em 3 níveis: **Agora · Urgente**, **Hoje · Resolver no dia**, **Prevenir · Oportunidades**. Cada item tem o selo do dono, um título, um detalhe, o botão WhatsApp (quando há telefone) e um botão de ação (`executarAcaoCentral` 2687, com 14 ações que levam a rota, caça, cliente, contrato, prorrogação, enchimento, manômetro etc.).

Os KPIs são globais e **não** são filtrados por dono. Apenas a lista é filtrada: `os.js` 943–946 (`donoFiltro = gestao ? ?dono : meuPapel`).

O que cada função vê na lista (dono atribuído em `os.js` 670–930; papel por `papelDaFuncao` 538–546):
| Função | Vê o Hoje? | Itens que recebe |
|---|---|---|
| gestão/admin | Sim, todos os itens, com filtro por dono | próprios: extraviado em cliente, prorrogação a decidir, acesso bloqueado (auditoria) |
| estoque/operacao | Sim | falta de produto (tamanho zerado), cilindro voltando no caminhão sem medição, perdidos sem cliente, sem medição de manômetro |
| coordenacao | Sim | contrato sem assinatura, vencido crítico, vencidos por cliente, diária de devolvido. O selo mostra **"Gestão"** (`ROTULO_PAPEL.coordenacao = 'Gestão'`, os.js 552), então nas pílulas da gestão aparecem **dois "Gestão"** |
| financeiro (legado) | Sim | cai no papel **"vendas"** (fallback em os.js 545): vê "vence em breve" (WhatsApp) |
| motorista | **Não** (menu oculto; `aplicarHash` força Rotas, 1157) | itens de motorista (OS atrasada, cilindro indo no caminhão, retirada agendada) **só a gestão vê** |
| vendas/comercial | **Não** (`show: !isVendas`, 1327) | itens "vence em breve" (dono vendas) **ninguém do comercial vê** |
| montagem/personalização | Não | nenhum item é atribuído a eles |

Observações:
- O ramo `isMot` dentro do Hoje (KPI "Rotas do dia", 2652–2656) é inalcançável, porque o motorista nunca abre o Hoje.
- O KPI "Diárias a receber (R$)" aparece também para estoque.
- O Hoje não traz nada de Produção/Balão Cheio (pedidos atrasados na esteira, pendências devolvidas ao vendedor). Isso existe só em Gestão › Operação & Prazos (6677+) e no aviso amarelo da Produção (10689).

---

## 4. Botões que não funcionam / endpoints inexistentes

Extraí as 213 chamadas `api('/api/...')` + `href="/api/..."` (121 caminhos distintos) e comparei com as 126 rotas de `index.js` (tabela 182–327, mais entrar/sair/exportar/publico). Considerei o método (GET/POST/DELETE).

### 4.1 Chamadas sem rota no backend
| Linha | Chamada | Botão visível | Resultado |
|---|---|---|---|
| 2576 | `api('/api/contratos/${id}', { method: 'DELETE' })` em `excluirContratoNoFluxo` | "Excluir este" dentro da Nova OS (1949) | **404 "Rota não encontrada."** O roteador só aceita GET/POST (index.js 328–333). A função `Ctr.excluir` existe em contratos.js (~794) mas não tem rota. |
| 5849 | idem, em `excluirCtrSub` | "Excluir contrato" no modal do contrato (5819) | **404** |

Todas as outras 211 chamadas batem com uma rota existente e com o método certo. Os links públicos usados (`/contrato/`, `/vitrine/`, `/orcamento/`, `/c/`, `/convite/`, `/catalogo-cliente`) existem.

### 4.2 Rotas do backend que nenhuma tela usa
`GET /api/eu`, `POST /api/comodatos/:id/prorrogar`, `GET/POST /api/provisorios`, `POST /api/contratos/:id/cancelar`, `GET /api/fila-dia`. Na prática, as rotas `/api/decoracao/*` também ficaram órfãs, porque só o código morto as chama (item 2.3).

### 4.3 Botões que aparecem mas o backend recusa (por perfil)
- "Novo cilindro" (3800) aparece para qualquer um que veja Cilindros (coordenacao, financeiro), mas `POST /api/cilindros` exige ESTOQUE (index.js 469 e 202).
- Exportações via `<a href="/api/exportar/...">` (3799, 5487, 6484, 7204, 7319): quando o usuário não tem permissão `exportar`, o navegador abre a página com o JSON cru `{"erro":"..."}` (inteligencia.js 657), sem toast.
- `carregarProducao` pede `/api/pricing` e `/api/contratos` para todos os perfis de produção. Uma falha é engolida pelo `allSettled` (10201) sem aviso.

### 4.4 Outros
- Em `telaRotasDia`, `avisos_recolhimento` é calculado (4380) e nunca exibido: avisos de recolhimento do backend não aparecem na Expedição.
- O `manifest.webmanifest` está ligado (linha 8) e o worker serve `/sw.js`, mas o HTML nunca registra o service worker (não há `serviceWorker` em pagina.html). O PWA fica sem cache offline.

---

## 5. Telas duplicadas / mesma informação em vários lugares

| Informação | Onde aparece |
|---|---|
| **OS / paradas de entrega** (6+ lugares) | Hoje (OS fora do prazo); Expedição › Painel (Fila de saída/Em rota/Concluídas, 4416+); Expedição › Modo Motorista; Expedição › Roteirizador; Expedição › Histórico de OS (4691); Produção › Esteira Balão Cheio coluna "4. Prontos · Wagner" (10734), que é a mesma fila da coluna "1. Fila de Saída · Expedição" (4418); Produção › Esteira Cilindros coluna "3. Expedição / Rota" (10915); Gestão › Operação & Prazos (atrasados, 6677+); busca global |
| **Cilindros** (7+ lugares) | Cilindros › Todos em 3 modos (Lista/Kanban/Por Tamanho); Cilindros › Caça; Cilindros › Inventário; Produção › Esteira Cilindros (6 colunas — Separar, Em cliente, Retorno·Manômetro, Para encher — que repetem as etapas do Kanban de Cilindros, ETAPAS_GV 2741–2755); Gestão › Giro & Custódia (lista com botões Recolher/Entregar, 6201–6213); Hoje (Cheios prontos / Fora do controle); modal do cliente (cilindros em posse) |
| **Contratos/comodato** (6 lugares) | Clientes › Contratos; Produção › Esteira Cilindros coluna "1. Comodato · Assinatura" (10878); Nova OS (gerar/excluir comodato inline, 1928–1958); ação "Novo Contrato Comodato" na Produção (vendas, 10656); Gestão › Regras (modelos versionados 7282) + modal `abrirModelosContrato` 5893; Hoje (sem assinatura) |
| **Prorrogações (aprovação)** | Hoje (item "decidir prorrogação" → modal 2712); Contratos (bloco "Pedidos de prorrogação aguardando aprovação", 5494–5502); código morto `telaFilaDoDia` (5983) |
| **Diárias** | Hoje KPI; Caça KPI "Diárias pendentes" (4782); Contratos › Atrasados + `telaDiariasLista` (5509); selo do menu Clientes (1320) |
| **Criar pedido/venda** (2 caminhos paralelos) | Nova OS (`renderFluxo`, POST /api/os/unificada 2430) **e** Montar Orçamento → "Efetivar Pedido → Separação" (`confirmarEfetivarProducao`, POST /api/os/unificada 9983) |
| **Busca** | Busca global no topo + campo próprio em Cilindros (3782), Produção (10673), Histórico de OS (4705), Contratos, Clientes, Catálogo |
| **Balanço de Gás** | "Saúde & Balanço" (gestão) e "Balanço de Gás" (estoque) são a mesma tela com nomes diferentes |

---

## 6. Recursos específicos

- **Busca global: existe.** Campo no topo (1463–1467) com resultado local instantâneo + `/api/buscar` com debounce de 220 ms (1519–1548). Retorna OS, orçamentos, cilindros, clientes e contratos (index.js 379+). No celular vira um modal (1550), cujo subtítulo ainda diz "Cilindros, clientes e contratos" (1552) e omite OS/orçamentos. Fica oculta para montagem/personalização (1463). Para vendas, clicar numa OS leva a Produção/Expedição, que o `aplicarHash` bloqueia.
- **Nova Venda / carrinho: não há uma tela única.** Existem três peças:
  1. Barra de seleção do Catálogo ("carrinho", `renderBarraCarrinhoCat` 7797, só na aba Catálogo), que leva à Produção.
  2. "Montar Orçamento" (configurador, 9289), que salva o orçamento (selecao) e depois "Efetivar" (9891).
  3. "Nova OS" (modal 1907) para gás e/ou balão.
  Não há tela de pedido com itens + cliente + pagamento + entrega num só lugar.
- **Tela do motorista no celular: existe.** "Minhas Rotas" (4122–4140) com cartões grandes (`telaRotasModoMotoristaCard` 4337): número da sequência, Maps/Waze, "Avisar A caminho" por WhatsApp, Iniciar/Concluir/"Não consegui atender", foto comprovante comprimida (4560). Também tem "Otimizar ordem" e "Rota completa (Maps)" (4386–4396). A barra inferior fica com uma única aba. Endereço da sede fixo no código (4157).
- **Central de aprovações: não existe.** As aprovações estão espalhadas: prorrogações (Hoje + Contratos), abono de diárias (`abonarDiariaSub` 5206 em Contratos), divergências de inventário (`conciliarInv` 6381 em Cilindros › Inventário), modelos de contrato a validar (Gestão › Regras 7286 / modal 5903), pendências de produção devolvidas ao vendedor (Produção 10689), estorno de movimentação (Movimentações 6554).

---

## 7. Peso e responsividade

| Parte | Bytes | % |
|---|---|---|
| CSS no `<style>` (14–673) | 57.446 | 7,3% |
| JS no `<script>` (682–11026) | ~726.000 | 92,5% |
| (dentro do JS) atributos `style="..."` inline nos templates: 1.429 ocorrências | ~47.100 | ~6% |
| Dados embutidos (base64/fontes/listas grandes) | ~0 — não há base64. Maiores objetos literais: `S` 4,7 KB, `IC` (ícones SVG) 4,3 KB, `LBL` 2,9 KB | <2% |
| Código morto (item 2.3) | ~46.000 | ~6% |

- O JS é praticamente todo **HTML montado em template strings**. Por seção (KB): Catálogo+Pricing+Produção+Estúdio 226; Gestão à Vista/Rotas 73; Nova OS 64; componentes de cilindro 59; Decoração (morto) 57; Contratos 50; Inventário 32. Sem minificação, sem divisão em arquivos, 338 funções globais, 323 emojis.
- 40 famílias do Google Fonts são carregadas por um `<link>` bloqueante na linha 12 (usadas só no catálogo de fontes/personalização), para **todos** os usuários, inclusive o motorista no 4G.
- **Responsividade**: 7 `@media` (98, 406, 609, 612, 615, 662, 666), com cortes em 1080/960/920/760/720. Abaixo de 920px:
  - O menu lateral vira gaveta e a busca do topo some (fica só o ícone).
  - A barra inferior `.mnav` mostra até 5 abas.
  - **Os modais viram bottom-sheet** (478–485, animação `sheetIn` 384, `safe-area-inset-bottom`).
  - Kanbans de 5–6 colunas viram rolagem horizontal com scroll-snap (615–630).
  - O arrastar-e-soltar (Expedição, Kanban de cilindros, Produção) é HTML5 drag & drop, sem suporte a toque (0 `touchstart`/`pointerdown`). Na Expedição e na Produção há botões alternativos. No Kanban de Cilindros, mover por arrasto é o atalho principal.
  - Para a gestão no celular, Clientes e Gestão ficam fora da barra inferior.

---

## 8. Textos e jargões técnicos visíveis ao funcionário

- **Status crus do banco**: a busca global mostra `esc(o.status)` (1498), por exemplo "em_rota", "concluida", "aberta". Os erros genéricos aparecem como "Erro HTTP 500" (889) e a tela de falha mostra `err.message` cru (1392).
- **Nomes de pessoas fixos no código** (44 ocorrências): "Minha Fila · Personalização (Matheus)" (10604), "Montagem & Enchimento (Josué)" (10624), colunas "1. Separação · Álvaro", "2. Personalização · Matheus", "3. Montagem · Josué", "4. Prontos · Wagner" (10722, 10726, 10730, 10734), "Enviar Pedido p/ Álvaro" (9907), "Fluxo Oficial da Equipe: Vendedores → Álvaro → Matheus → Josué → Wagner" (10698). Se alguém sair ou mudar de função, a tela mente.
- **Vocabulário técnico/interno**: m³ aferido/nominal/residual (23+ rótulos, por exemplo "Gás aferido", "Residual (m³)"), "bar" e manômetro ANTES/DEPOIS, "Equação do Balanço Físico (m³)" (5942), "Inventário de Abertura (fixa saldo inicial do Balanço de Gás)" (6343), "Esteira Paralela" (10373), "Pedido Misto", "Regime do cilindro / Troca Livre", "Casco próprio do cliente", "Termo de Custódia", "Conciliar", "Trilha de Auditoria Imutável", "marcado permanentemente como EDITADO" (6385), "Relatório Antifraude", "TMA da rua", "SLA entrega/troca (h úteis)", "Giro médio · ciclos/cil", "Central de Pricing · Motor de Preços", "Overrides", "Tempo de Sustentação & Rendimento", "Carga WM" (3798), "Nº do pedido no Gestor *" (nome de outro sistema), placeholder "Buscar … ou PB-..." (1465).
- **Rótulos inconsistentes para a mesma coisa**: "Hoje" (menu) vs "Visão geral" (código); "Expedição" vs "Rotas" vs "Minhas Rotas"; "Saúde & Balanço" vs "Balanço de Gás"; "Catálogo" vs "Decorações" vs "Fontes (88)"; modo `kanban` exibido como "Lista" e `board` como "Kanban" (3790–3791); coordenação exibida como "Gestão".
- **Contagens fixas como texto de reserva**: "1.435" produtos, "260" decorações, "88" fontes (7849–7851).

---

## Top 10 problemas de UX

1. **Vendas não chega à Produção**: o menu mostra Produção, mas `aplicarHash` (1164–1165) devolve o vendedor ao Catálogo. Montar/efetivar orçamento pela navegação fica bloqueado para o vendedor.
2. **"Excluir contrato" sempre falha** (DELETE sem rota, 2576 e 5849 → 404 "Rota não encontrada.").
3. **Recarga dupla em toda navegação** (`ir` 1074 + `aplicarHash` 1172). Na Gestão são 30 requisições por clique. Lentidão perceptível, principalmente no celular.
4. **Hoje não serve a quem mais precisa**: motorista, vendas, montagem e personalização não têm Hoje. Itens atribuídos a "motorista" e "vendas" só são vistos pela gestão. Coordenação aparece como "Gestão" (duas pílulas iguais).
5. **A mesma informação em 6–7 lugares** (OS, cilindros, contratos). As esteiras da Produção repetem a Expedição e o Kanban de Cilindros, e não há um lugar "dono" de cada objeto.
6. **Dois caminhos para criar pedido** (Nova OS e Orçamento→Efetivar) e nenhuma tela de "Nova Venda" com carrinho. O vendedor depende do Catálogo→Produção, que está bloqueado (item 1).
7. **Aprovações espalhadas** em 5+ telas, sem uma central nem um contador único para a gestão.
8. **Profundidade e densidade**: até 5 níveis (menu › sub › pílula › modal › submodal), 7 grupos com 9 subitens e ~25 pílulas. Na gestão, Clientes e Gestão ficam fora da barra do celular.
9. **Jargão técnico e nomes de pessoas fixos na interface** (status crus, "Erro HTTP", m³ aferido/nominal, "Esteira Paralela", "Álvaro/Matheus/Josué/Wagner").
10. **Peso e manutenção**: arquivo único de 785 KB com ~46 KB de código morto (módulo de Decoração inteiro), 40 fontes Google bloqueantes para todos, 1.429 estilos inline, sem service worker registrado e sem suporte a toque no arrastar-e-soltar.

## O que já é bom e deve ser preservado

- **Hoje com dono e 3 níveis (Agora / Hoje / Prevenir)**, frase-resumo e botão de ação direto em cada item, inclusive WhatsApp pronto (2583–2733, os.js 558+). É o melhor conceito do sistema; falta só estender a todos os papéis.
- **Modo Motorista** (4337): cartão grande, sequência, Maps/Waze, "A caminho" por WhatsApp, foto comprovante comprimida, otimizar rota.
- **Filas dedicadas "Minha Fila"** para personalização e montagem, com foco no que está liberado e o que vem a seguir (10600–10642).
- **Busca global única** no backend (OS, pedido do Gestor, orçamento, cilindro, cliente, contrato), com resultado local imediato e debounce.
- **Bottom-sheet no celular**, gaveta lateral, barra inferior por perfil, `safe-area`, Kanban com scroll-snap.
- **Assistente de Nova OS** que valida contrato assinado, gera o comodato inline e libera a saída sozinho (1927–1958). A ideia de "não deixar sair sem contrato" é valiosa.
- **Identificar por QR/código** (7561, BarcodeDetector) e **inventário por QR** com conciliação e trilha de edição.
- **Confirmações com motivo obrigatório** em ações sensíveis (prorrogação, abono, estorno), com auditoria, e menus/ações já filtrados por papel.
- **Backend coeso**: 211 de 213 chamadas batem com rotas existentes. O problema está na organização das telas, não nos dados.
