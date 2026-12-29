# Auditoria A — Backend do Play OS (Worker "play-os")

Branch auditada: `reestruturacao/v6` (commit `626887f`, "código publicado no Worker em 27/12/2026").
Escopo: `src/index.js`, `src/acesso.js`, `src/usuarios.js`, `src/esquema.js`, `src/util.js`, `src/ambiente.js` e os módulos que as rotas chamam (`cilindros.js`, `operacoes.js`, `clientes_custodia.js`, `contratos.js`, `decoracao.js`, `catalogo.js`, `os.js`, `inteligencia.js`).
Método: leitura do código, `grep` e um script de verificação rodado **em SQLite em memória** (mesmo adaptador D1 de `teste/integracao.test.mjs`), sem tocar no banco de produção.

Legenda das permissões:
- **nenhuma**: rota pública, sem sessão.
- **só sessão**: basta estar logado, qualquer função (inclusive montagem, personalização e motorista).
- `so(ESTOQUE)` = funções admin/gestao/estoque/operacao **e** permissão `operacoes` ou `cilindros_criar` (index.js:469-480).
- `so(CLIENTES)` = funções admin/gestao/estoque/operacao/coordenacao/comercial/vendas **e** permissão `contratos` ou `cilindros_criar` (index.js:470-480).
- `soGestao` = `u.gestao` (index.js:481-485).
- "Sanitizador" = `sanitizarCustosHttp` (index.js:337-363), aplicado a **todas** as respostas JSON do array de rotas para quem não é gestão. Remove: `custo_m3, preco_m3, custo_total, custo_perda, valor_aquisicao, custo_m3_referencia, valor_notas_reais, custo_perda_enchimento_reais, custo_diferenca_reais, perda_total_reais, custo, pacote_preco, custo_materiais, custo_gas, custo_mao_obra, custo_base, custo_gas_item, subtotal_custo, lucro_reais, lucroReais, custoBase, custo_unit`, e também `valor_total` em `/api/operacoes*` e `preco_unit` em `/api/decoracao*`. **Não remove** `custo_pacote`, `custo_gas_un`, `custo_total_gas`, `margem_*`, `menor_margem_pct`, `custo_insumo_balao`, `preco_calculado`, nem textos livres (ex.: `auditoria.detalhe`).
- Além disso, para quem não é gestão, o servidor apaga do corpo da requisição `custo_m3, preco_m3, valor_aquisicao, custo_unit` (index.js:160-166).

---

## 1. Tabela de todas as rotas

### 1.1 Rotas fora de `/api` e rotas públicas

| Método | Caminho | Função | Permissão no servidor | Expõe custo/margem? |
|---|---|---|---|---|
| GET | `/`, `/index.html` | `pagina` (index.js:73) | nenhuma | Não (HTML estático de 785 KB; contém o código da tela de Pricing, sem dados) |
| GET | `/qrcode.js`, `/logo.png`, `/manifest.webmanifest`, `/sw.js` | `estatico` (index.js:74-77) | nenhuma | Não |
| GET | `/c/:codigo` | redirect para `/#/cilindro/:codigo` (index.js:88-89) | nenhuma | Não |
| GET/POST | `/convite/:token32` | `paginaConvite` (index.js:487-523) | token do convite (14 dias) + `X-PB` no POST | Não |
| GET | `/contrato/:token32` | `Ctr.paginaPublica` (contratos.js:989) | token | Não |
| POST | `/contrato/:token32` | `Ctr.aceitarPublico` (contratos.js:904) | token + `X-PB` | Não |
| GET | `/orcamento/:token32` | `Decor.paginaPublicaOrcamento` (decoracao.js:398) | token | Não (só preço final) |
| GET | `/vitrine/:token32` | `Cat.paginaVitrinePublica` (catalogo.js:1873) | token | Não |
| GET | `/catalogo-cliente` | `Cat.paginaCatalogoExportavel` (catalogo.js:2629) | **nenhuma (sem token)** | Não custo; preços de venda opcionais. Carrega catálogo inteiro a cada acesso |
| GET/POST | `/t/:token32` | `paginaTermo` / `Cil.aceitarTermo` (index.js:525; cilindros.js:636) | token (+ `X-PB` no POST) | Não |
| POST | `/api/publico/orcamento/:token32/aprovar` | `Decor.aprovarPublicoOrcamento` (decoracao.js:515) | token + `X-PB` (index.js:135) | Não. **Quebrada**: a página pública envia `X-Play-OS`, não `X-PB` (decoracao.js:504) → 403 |
| POST | `/api/entrar` | `entrar` (acesso.js:139) | nenhuma (limite de 8 tentativas/15 min por e-mail) | Não |
| POST | `/api/sair` | `sair` (acesso.js:175) | só sessão | Não |
| GET | `/api/exportar/:tipo` | `Intel.exportarCSV` (inteligencia.js:656) | permissão `exportar` (inteligencia.js:657); `auditoria` só gestão (index.js:172) | CSVs não incluem custo (só fora do sanitizador, mas as consultas não selecionam custo) |

Todas as rotas `/api/*` não-GET exigem o cabeçalho `X-PB: 1` (index.js:135, 564-566), o que funciona como proteção CSRF junto com o cookie `SameSite=Lax`.

### 1.2 Rotas autenticadas (array `rotas`, index.js:187-327, 122 entradas)

| Método | Caminho | Função (arquivo:linha) | Permissão no servidor | Expõe custo/margem? |
|---|---|---|---|---|
| GET | `/api/boot` | `euObj` + `referencias` (index.js:189, 365) | só sessão | Não |
| GET | `/api/eu` | `euObj` (index.js:190) | só sessão | Não |
| GET | `/api/buscar` | `buscarGlobal` (index.js:379) | só sessão (motorista só vê cilindros, index.js:383) | Não |
| GET | `/api/visao-geral` | `Intel.visaoGeral` (inteligencia.js:544) | só sessão | Não |
| GET | `/api/gestao-vista` | `Intel.gestaoVista` (inteligencia.js:154) | só sessão | Não |
| GET | `/api/cilindros/matriz` | `Intel.matrizCilindros` (inteligencia.js:19) | só sessão | Não |
| GET | `/api/cilindros` | `Cil.listar` (cilindros.js:11) | só sessão | `c.*` inclui `valor_aquisicao` → removido pelo sanitizador |
| POST | `/api/cilindros` | `Cil.criar` (cilindros.js:102) | `so(ESTOQUE)` | Não |
| GET | `/api/cilindros/:cod` | `Cil.detalhe` (cilindros.js:36) | só sessão | Mascarado na função (cilindros.js:79, 89-90); traz `preco_final/preco_especial` do tipo (preço de venda) |
| POST | `/api/cilindros/:cod/editar` | `Cil.editar` (cilindros.js:166) | `so(ESTOQUE)` + regra extra (cilindros.js:176) | Não |
| POST | `/api/capacidades` | `Cil.salvarCapacidade` (cilindros.js:209) | `soGestao` | — |
| POST | `/api/comodatos/:id/prorrogar` | `Cil.prorrogar` (cilindros.js:433) | `so(ESTOQUE)` + gestão (cilindros.js:434) | Não |
| GET | `/api/operacoes` | `Ops.listarOperacoes` (operacoes.js:988) | só sessão | `preco_m3` e `valor_total` removidos pelo sanitizador; `receita` (venda) fica |
| POST | `/api/operacoes` | `Ops.registrarOperacao` (operacoes.js:108) | por tipo (operacoes.js:121-133); data retroativa só gestão (136) | Não |
| POST | `/api/operacoes/lote` | `Ops.registrarOperacaoLote` (operacoes.js:2197) | `operacoes` ou `operacoes_externas` (2200) | Não |
| POST | `/api/operacoes/massa` | `Ops.executarAcaoMassa` (operacoes.js:2360) | indireta (cada item passa por `registrarOperacao`); "localizar como cheio" sem origem só gestão (2373) | Não |
| POST | `/api/operacoes/fornecedor` | `Ops.registrarEntradaFornecedor` (operacoes.js:2438) | indireta (`registrarOperacao` → `operacoes`) | Não; `custo_m3` do corpo é apagado para não gestão |
| POST | `/api/operacoes/:id/estornar` | `Ops.estornarOperacao` (operacoes.js:849) | `estorno` = só gestão (850) | — |
| GET | `/api/provisorios` | `Ops.listarProvisorios` (operacoes.js:2051) | só sessão | Não |
| POST | `/api/provisorios` | `Ops.criarProvisorio` (operacoes.js:2066) | `operacoes`/`operacoes_externas`/`logistica` (2067) | Não |
| POST | `/api/provisorios/:id/regularizar` | `Ops.regularizarProvisorio` (operacoes.js:2097) | "vincular": indireta; "novo_patrimonio/terceiro/divergencia": gestão (2146, 2183) | Não |
| GET | `/api/logistica` | `Ops.listarLogistica` (operacoes.js:1070) | só sessão; motorista filtrado por padrão, mas `?minhas=0` remove o filtro (1080) | Não |
| POST | `/api/logistica` | `Ops.criarParada` (operacoes.js:1372) | `logistica`/`logistica_solicitar`; motorista bloqueado (1373-1374) | Não |
| POST | `/api/logistica/roteirizar` | `Ops.roteirizarParadas` (operacoes.js:1333) | `logistica`/`operacoes_externas` (1334) | Não |
| POST | `/api/logistica/:id` | `Ops.atualizarParada` (operacoes.js:1489) | solicitar/executar (1492-1510) | Não |
| POST | `/api/logistica/:id/concluir` | `Ops.concluirParada` (operacoes.js:1586) | `logistica`/`operacoes_externas` (1587) | Não |
| GET | `/api/logistica/:id/foto` | `Ops.obterFotoParada` (operacoes.js:1662) | só sessão | Não |
| GET | `/api/inventarios` | `Ops.listarInventarios` (operacoes.js:1676) | só sessão | Não |
| POST | `/api/inventarios` | `Ops.iniciarInventario` (operacoes.js:1692) | `inventario` (1693); abertura só gestão (1698) | Não |
| POST | `/api/inventarios/ciclico` | `Ops.iniciarInventarioCiclico` (operacoes.js:1717) | `inventario` (1718) | Não |
| GET | `/api/inventarios/:id` | `Ops.detalheInventario` (operacoes.js:2016) | só sessão | Não |
| POST | `/api/inventarios/:id/escanear` | `Ops.escanearInventario` (operacoes.js:1750) | `inventario` (1751) | Não |
| POST | `/api/inventarios/:id/editar` | `Ops.editarInventario` (operacoes.js:1789) | gestão (1790) | — |
| POST | `/api/inventarios/:id/excluir` | `Ops.excluirInventario` (operacoes.js:1821) | gestão (1822) | — |
| POST | `/api/inventarios/itens/:id/aprovar` | `Ops.aprovarDivergenciaInventario` (operacoes.js:1929) | `inventario_aprovar` (só gestão) + não aprova a própria (1930, 1939) | — |
| POST | `/api/inventarios/itens/:id/editar` | `Ops.editarItemInventario` (operacoes.js:1847) | gestão (1848) | — |
| POST | `/api/inventarios/itens/:id/excluir` | `Ops.excluirItemInventario` (operacoes.js:1896) | gestão (1897) | — |
| POST | `/api/inventarios/:id/fechar` | `Ops.fecharInventario` (operacoes.js:1987) | `inventario` (1988) | Não |
| GET | `/api/clientes` | `Cli.listarClientesSimples` (clientes_custodia.js:77) | só sessão | Não (mas devolve CPF/CNPJ, telefone e endereço de todos os clientes) |
| GET | `/api/clientes-custodia` | `Cli.listarClientesCustodia` (clientes_custodia.js:103) | só sessão | Não |
| POST | `/api/clientes-custodia` | `Cli.salvarClienteCustodia` (clientes_custodia.js:195) | `clientes` (196) | Não |
| POST | `/api/clientes-custodia/importar` | `Cli.importarClientesCustodia` (clientes_custodia.js:281) | `clientes` (282) | Não |
| GET | `/api/clientes-custodia/:id` | `Cli.detalheClienteCustodia` (clientes_custodia.js:133) | só sessão | Não |
| POST | `/api/clientes-custodia/:id` | `Cli.salvarClienteCustodia` | `clientes` (196) | Não |
| GET | `/api/contratos` | `Ctr.listar` (contratos.js:263) | só sessão | Não (valores de locação/caução são de venda) |
| POST | `/api/contratos` | `Ctr.criar` (contratos.js:395) | `so(CLIENTES)` | Não |
| GET | `/api/contratos/modelos` | `Ctr.listarModelos` (contratos.js:731) | só sessão | Não |
| POST | `/api/contratos/modelos` | `Ctr.salvarModelo` (contratos.js:752) | gestão (753) | — |
| POST | `/api/contratos/modelos/:id/validar` | `Ctr.validarModeloJuridico` (contratos.js:766) | gestão (767) | — |
| GET | `/api/contratos/:id` | `Ctr.detalhe` (contratos.js:338) | só sessão | Não |
| POST | `/api/contratos/:id/enviar` | `Ctr.enviar` (contratos.js:806) | `so(CLIENTES)` | Não. **Usa coluna `enviado_canal` que não existe no esquema** (contratos.js:815) |
| POST | `/api/contratos/:id/renovar` | `Ctr.renovar` (contratos.js:596) | `so(ESTOQUE)` + gestão (597) | — |
| POST | `/api/contratos/:id/devolver-cilindro` | `Ctr.devolucaoParcialCilindro` (contratos.js:773) | gestão ou `operacoes` (774) | Não |
| POST | `/api/contratos/:id/arquivar` | `Ctr.arquivar` (contratos.js:668) | `so(CLIENTES)` + regra (676) | Não |
| POST | `/api/contratos/:id/cancelar` | `Ctr.cancelar` (contratos.js:709) | `soGestao` | — |
| GET | `/api/diarias` | `Cil.listarDiariasCobrar` (cilindros.js:479) | `cobranca_diarias`/`clientes`/`contratos` (480) | Não |
| POST | `/api/diarias/:id` | `Cil.atualizarDiaria` (cilindros.js:557) | abonar: gestão (566); cobrado/pago: (593) | Não |
| GET | `/api/prorrogacoes` | `Ctr.listarPedidosProrrogacao` (contratos.js:1166) | só sessão | Não |
| POST | `/api/prorrogacoes/pedir` | `Ctr.pedirProrrogacao` (contratos.js:1128) | `contratos`/`cobranca_diarias`/`operacoes` (1129) | Não |
| POST | `/api/prorrogacoes/:id/decidir` | `Ctr.decidirPedidoProrrogacao` (contratos.js:1185) | gestão (1186) | — |
| GET | `/api/decoracao/insumos` | `Decor.listarInsumos` (decoracao.js:83) | `cotacoes` (14) | `pacote_preco` mascarado (25-29) |
| POST | `/api/decoracao/insumos` e `/:id` | `Decor.salvarInsumo` (decoracao.js:94) | gestão (95) | — |
| GET | `/api/decoracao/cotacoes` | `Decor.listarCotacoes` (decoracao.js:127) | `cotacoes` | `custo_*`/`margem_pct` removidos (55-58); **`preco_calculado` fica** |
| POST | `/api/decoracao/cotacoes` e `/:id` | `Decor.salvarCotacao` (decoracao.js:264) | `cotacoes` | Aceita `desconto` e `valor_manual` livres de qualquer usuário com `cotacoes` (287-288) |
| POST | `/api/decoracao/simular` | `Decor.simularCotacao` (decoracao.js:191) | `cotacoes` | Semáforo "erro = abaixo do custo" + `preco_calculado` permitem deduzir o custo (ver §3) |
| GET | `/api/decoracao/cotacoes/:id` | `Decor.detalheCotacao` (decoracao.js:167) | `cotacoes` | Igual a listar |
| POST | `/api/decoracao/cotacoes/:id/duplicar` | `Decor.duplicarCotacao` (decoracao.js:368) | `cotacoes` | — |
| POST | `/api/decoracao/cotacoes/:id/status` | `Decor.atualizarStatusCotacao` (decoracao.js:357) | `cotacoes`; qualquer status, inclusive "aprovada" | — |
| GET | `/api/pricing` | `Cat.listarPricing` (catalogo.js:259) | `exigirCatalogo` (117) | Custos/margens apagados para não gestão (340-350) |
| POST | `/api/pricing` e `/api/pricing/:id` | `Cat.salvarPricingItem` (catalogo.js:621) | gestão (622) | — |
| POST | `/api/pricing/lote` | `Cat.salvarPricingLote` (catalogo.js:383) | gestão (384) | — |
| POST | `/api/pricing/reajustar` | `Cat.reajustarPricingLote` (catalogo.js:430) | gestão (431) | — |
| POST | `/api/pricing/parametros` | `Cat.salvarParametrosPricing` (catalogo.js:555) | gestão (556) | — |
| GET | `/api/pricing/:cod/produtos` | `Cat.listarProdutosDoPricing` (catalogo.js:577) | `exigirCatalogo` | **Sim: `regra` = `SELECT *` de `pricing_itens` (582, 601); sanitizador tira `custo_unit` mas deixa `custo_pacote`** |
| POST | `/api/pricing/:cod/produtos/sincronizar` | `Cat.sincronizarProdutosDoPricing` (catalogo.js:604) | gestão (605) | — |
| GET | `/api/catalogo/produtos` | `Cat.listarProdutos` (catalogo.js:813) | `exigirCatalogo` | Não |
| GET | `/api/catalogo/produtos/:id` | `Cat.detalheProduto` (catalogo.js:930) | `exigirCatalogo` | Não |
| POST | `/api/catalogo/produtos` e `/:id` | `Cat.salvarProduto` (catalogo.js:972) | gestão **ou função estoque/operacao** (973) — inclui `preco_*_override` | Não |
| POST | `/api/catalogo/produtos/:id/esgotado` | `Cat.alternarEsgotadoProduto` (catalogo.js:959) | `exigirEsgotado` (123) | Não |
| GET | `/api/catalogo/modelos` | `Cat.listarModelos` (catalogo.js:1284) | `exigirCatalogo` | Não |
| POST | `/api/catalogo/modelos` e `/:id` | `Cat.salvarModelo` (catalogo.js:1367) | gestão **ou função estoque/operacao** (1368) — inclui `preco_tabela` e `personalizacao_valor` | Não |
| GET | `/api/catalogo/modelos/:cod` | `Cat.detalheModelo` (catalogo.js:1350) | `exigirCatalogo` | Não |
| POST | `/api/catalogo/modelos/:id/dimensoes` | `Cat.salvarDimensoesModelo` (catalogo.js:1444) | só `exigirCatalogo` (qualquer vendedora/montagem edita) | Não |
| POST | `/api/catalogo/modelos/:id/esgotado` | `Cat.alternarEsgotadoModelo` (catalogo.js:1463) | `exigirEsgotado` | Não |
| GET | `/api/catalogo/fontes` | `Cat.listarFontes` (catalogo.js:734) | `exigirCatalogo` | Não |
| GET | `/api/catalogo/sustentacao` | `Cat.obterSustentacao` (catalogo.js:758) | `exigirCatalogo` | Não |
| GET | `/api/catalogo/selecoes` | `Cat.listarSelecoes` (catalogo.js:1701) | `exigirCatalogo` | Não |
| POST | `/api/catalogo/selecoes` | `Cat.criarSelecao` (catalogo.js:1478) | `exigirCatalogo` | Não (preço calculado no servidor; `valor_personalizacao` livre, 1579) |
| POST | `/api/catalogo/selecoes/:id` | `Cat.atualizarSelecao` (catalogo.js:1617) | `exigirCatalogo` (sem checar autor) | Não |
| GET | `/api/catalogo/buscar-os` | `Cat.buscarCatalogoParaOS` (catalogo.js:1732) | `exigirCatalogo` | Não |
| GET | `/api/catalogo/referencia/:cod` | `Cat.obterReferenciaDecoracao` (catalogo.js:1770) | `exigirCatalogo` | Não |
| GET | `/api/gestao/resumo-negocio` | `Cat.resumoNegocioGestao` (catalogo.js:2872) | gestão, permissão `balanco` (não existe no catálogo de permissões) ou função coordenacao (2873) | Custos só para gestão (2939, 2975) |
| GET | `/api/producao` | `Cat.listarFilaProducao` (catalogo.js:2234) | `producao`/`operacoes`/`logistica`/`catalogo` (2235) | Não |
| POST | `/api/producao/:id/etapa` | `Cat.avancarEtapaProducao` (catalogo.js:2467) | `exigirProducao` (129) | Não |
| POST | `/api/producao/:id/pendencia` | `Cat.sinalizarPendenciaProducao` (catalogo.js:2577) | `exigirProducao` | Não |
| POST | `/api/producao/:id/pendencia/resolver` | `Cat.resolverPendenciaProducao` (catalogo.js:2596) | só `exigirCatalogo` (2597) | Não |
| POST | `/api/os/unificada` | `Cat.abrirOSUnificada` (catalogo.js:1985) | não-motorista + `producao`/`operacoes`/`logistica`/`catalogo`/`cotacoes` (1986-1992) | Não |
| GET | `/api/os` | `OS.listarOS` (os.js:84) | só sessão | Não |
| GET | `/api/os/indicadores` | `OS.indicadoresOS` (os.js:166) | só sessão | Não |
| GET | `/api/caca` | `OS.cacaCilindros` (os.js:313) | só sessão | Não |
| POST | `/api/caca/tentativa` | `OS.registrarTentativaCaca` (os.js:509) | (510) | Não |
| GET | `/api/central` | `OS.centralHoje` (os.js:558) | só sessão (filtra por papel, os.js:943-944) | Não |
| GET | `/api/gestao/utilizacao` | `Intel.utilizacaoAtivos` (inteligencia.js:266) | só sessão | `custo_perda` mascarado (401) |
| GET | `/api/gestao/balanco-gas` | `Intel.balancoGas` (inteligencia.js:861) | `operacoes`/`inventario` (862) | Campos de custo removidos pelo sanitizador |
| GET | `/api/fila-dia` | `Intel.filaDoDia` (inteligencia.js:1049) | só sessão | Não |
| GET | `/api/gestao/excecoes` | `Intel.relatorioExcecoes` (inteligencia.js:753) | `soGestao` + gestão (754) | — |
| GET | `/api/auditoria` | `Intel.listarAuditoria` (inteligencia.js:738) | `auditoria` (739) — função "financeiro" tem | **Sim: texto livre `detalhe` traz custos** (catalogo.js:669, decoracao.js:114/122, index.js:465) |
| GET | `/api/usuarios` | `Usr.listarUsuarios` (usuarios.js:35) | `soGestao` | — |
| GET | `/api/usuarios/permissoes` | `Usr.metadadosPermissoes` (usuarios.js:26) | `soGestao` | — |
| POST | `/api/usuarios`, `/api/usuarios/:id` | `Usr.salvarUsuario` (usuarios.js:54) | `soGestao` + gestão (55) | — |
| POST | `/api/usuarios/:id/status` | `Usr.alternarStatusUsuario` (usuarios.js:147) | `soGestao` + gestão | — |
| POST | `/api/usuarios/convite`, `/api/usuarios/:id/convite` | `Usr.convidarUsuario` (usuarios.js:171) | `soGestao` + gestão | — |
| POST | `/api/senha` | `trocarSenha` (index.js:432) | só sessão (exige senha atual) | — |
| GET | `/api/parametros` | `paramsPublicos(params)` (index.js:325; util.js:30) | `soGestao` | Gestão vê `custo_m3` (correto) |
| POST | `/api/parametros` | `salvarParametros` (index.js:446) | `soGestao` | — |

Resumo: de 122 rotas autenticadas, **27 GET são "só sessão"** (qualquer função logada lê). Nenhuma rota de escrita está sem checagem no servidor, mas várias checagens são por **nome de função** em vez de permissão (ver §2.4).

---

## 2. Modelo de perfis e permissões

### 2.1 Tabela `usuarios`
- Criada em esquema.js:11-23: `perfil TEXT NOT NULL CHECK (perfil IN ('gestao','vendas','operacao'))`, `funcao TEXT NOT NULL DEFAULT 'gestao'`, `convite`, `convite_expira`, `ativo`.
- `permissoes_json TEXT` só entra por migração (esquema.js:852-854).
- O `CHECK` aceita `vendas` como perfil, mas o código nunca grava esse valor: `PERFIS` só tem `gestao` e `operacao` (acesso.js:22-25) e toda função tem perfil `gestao` ou `operacao` (acesso.js:6-20). Um registro antigo com `perfil='vendas'` cai em `PERFIS.operacao` (acesso.js:169).
- O padrão `funcao DEFAULT 'gestao'` é perigoso: um INSERT sem função vira gestão total (`permissoesEfetivas` dá `['*']` para `funcao === 'gestao'`, acesso.js:83).

### 2.2 Funções existentes (acesso.js:6-20)
| Função | Perfil | Observação |
|---|---|---|
| admin | gestao | acesso total |
| gestao | gestao | acesso total |
| estoque | operacao | |
| motorista | operacao | |
| coordenacao | operacao | "Administrativo/Cobrança" |
| vendas | operacao | "Vendas / Balcão" |
| montagem | operacao | |
| personalizacao | operacao | |
| operacao | operacao | legado (= estoque) |
| entrega | operacao | legado (= motorista) |
| comercial | operacao | legado (= vendas) |
| financeiro | operacao | legado "Auditoria/Consulta" |

Não existe função "balcão" separada: balcão está dentro de `vendas`.

### 2.3 Mapa função → permissões (acesso.js:61-74)
| Função | Permissões padrão |
|---|---|
| admin, gestao | `*` |
| estoque, operacao | visao, cilindros, cilindros_criar, operacoes, clientes, contratos, logistica, inventario, catalogo, catalogo_esgotado, producao |
| motorista, entrega | logistica, operacoes_externas, cilindros |
| coordenacao | visao, cilindros, clientes, contratos, cobranca_diarias, logistica_solicitar, cotacoes, catalogo |
| vendas, comercial | visao, cilindros, clientes, contratos, logistica_solicitar, cotacoes, catalogo |
| montagem, personalizacao | catalogo, producao |
| financeiro | visao, cilindros, clientes, contratos, cobranca_diarias, exportar, auditoria |

Permissões que nenhuma função operacional pode receber (`PERMISSOES_SO_GESTAO`, acesso.js:27-39): estorno, inventario_aprovar, inventario_editar, prorrogar, abonar, data_retroativa, encerrar_com_cilindro, usuarios_gerir, parametros, excecoes, pricing. O catálogo de permissões editáveis está em acesso.js:41-59.

### 2.4 Onde é aplicado
- Cálculo: `permissoesEfetivas` (acesso.js:82-102) junta o padrão da função com `permissoes_json` (lista que substitui, ou `{permitir, negar}`), e sempre retira as exclusivas de gestão. `pode(u, perm)` (acesso.js:104-113).
- Carregado a cada requisição em `usuarioDaRequisicao` (acesso.js:162-173).
- Saneamento da gravação em `sanitizarPermissoesEntrada` (usuarios.js:8-24) e recusa explícita em usuarios.js:74-80. Mudança de função/permissão derruba as sessões (usuarios.js:104-107).
- Aplicação nas rotas: `so()` e `soGestao()` em index.js:469-485, e `pode()`/`u.gestao` dentro de cada módulo (lista na §1.2).
- **Checagens por nome de função, que ignoram `permissoes_json`**:
  - `so()` exige que a função esteja na lista ESTOQUE/CLIENTES (index.js:469-470, 475). Uma montadora com `permitir: ['contratos']` continua bloqueada em `POST /api/contratos`.
  - `salvarProduto`/`salvarModelo` só para `estoque`/`operacao` (catalogo.js:973, 1368).
  - Busca e listas de motorista (`['motorista','entrega']`): index.js:383, operacoes.js:433, 1080, 1373, 2262; catalogo.js:1986.
  - Checklist de vendedor só se a função for `vendas`/`comercial` (catalogo.js:2007).
  - Trava de montagem só se a função for `montagem` (catalogo.js:2524).
  - Papel na Central e Fila do Dia: os.js:538-546; inteligencia.js:1040-1047.
  - `resumoNegocioGestao` libera por função `coordenacao` e por uma permissão `balanco` que não existe no catálogo (catalogo.js:2873).
  - `Ctr.excluir` libera função `vendas` (contratos.js:795), mas essa função não tem rota.

### 2.5 Acúmulo de funções
**Não.** `usuarios.funcao` é um único TEXT (esquema.js:18) e `salvarUsuario` aceita uma única `b.funcao` (usuarios.js:63). Dá para somar permissões pelo `permissoes_json` (`permitir`), mas as telas e regras amarradas a nome de função (§2.4) não acompanham. Na prática, quem faz "balcão + estoque" ou "coordenação + vendas" precisa escolher uma função e completar com permissões avulsas, e algumas regras continuam a seguir só a função principal.

---

## 3. Lacunas de segurança concretas

### 3.1 Exposição de custo para perfis não autorizados
1. **`GET /api/pricing/:cod/produtos` vaza `custo_pacote`** para qualquer função com catálogo (vendas, montagem, personalização, coordenação). `regra` é `SELECT * FROM pricing_itens` devolvido cru (catalogo.js:582, 601), e o sanitizador não tem `custo_pacote` na lista (index.js:337-343). Confirmado em memória: para um usuário vendas, `regra` trouxe `custo_pacote=29, custo_unit=0.29`. Pelo HTTP, o `custo_unit` sai, mas o `custo_pacote` fica (e com `qtd_pacote` dá o custo unitário).
2. **Trilha de auditoria com custos em texto livre**: `pricing_editar` grava o custo do pacote no `detalhe` (catalogo.js:669), insumos de decoração gravam o `pacote_preco` (decoracao.js:114, 122) e parâmetros gravam o JSON com `custo_m3` (index.js:465). `GET /api/auditoria` libera quem tem a permissão `auditoria` (inteligencia.js:739): a função `financeiro`, ou qualquer função que receba `auditoria` via `permissoes_json` (não está em `PERMISSOES_SO_GESTAO`). O sanitizador só remove chaves de objeto, não texto.
3. **Decoração permite deduzir o custo**: para não gestão, `simularCotacao` devolve `preco_calculado` e `semaforo.nivel` (decoracao.js:206-219). O nível vira "erro" quando `preco_final < custo_base` (decoracao.js:39), então variar `valor_manual` revela o custo base. `preco_calculado` também continua nas listas e no detalhe (decoracao.js:55-58).
4. **Sanitizador por lista de proibidos**: qualquer campo novo de custo que não esteja na lista vaza. Hoje ficam de fora `custo_pacote, custo_gas_un, custo_total_gas, margem_vazio_pct, margem_ar_pct, margem_gas_pct, menor_margem_pct, custo_insumo_balao, preco_calculado`. Hoje eles só não vazam porque `listarPricing` os apaga na própria função (catalogo.js:340-350).

### 3.2 Vendedora (ou outra função não gestão) alterando preço com valor manual
1. **Cotação de decoração**: `desconto` e `valor_manual` são aceitos de qualquer usuário com `cotacoes` (decoracao.js:287-288, 290), inclusive abaixo do custo. O semáforo só avisa; não bloqueia nem pede aprovação.
2. **Status da cotação**: vendas pode marcar "aprovada" (decoracao.js:357-363) sem o cliente aprovar.
3. **Taxa de entrega manual**: `taxa_entrega` vinda do corpo substitui a tabela em `abrirOSUnificada` (catalogo.js:2050-2051), `criarParada` (operacoes.js:1446-1447) e `atualizarParada` (operacoes.js:1516) — todas acessíveis a vendas (`logistica_solicitar`/`catalogo`).
4. **Contrato**: em `POST /api/contratos` (vendas pode), `valor_locacao`, `valor_caucao`, `diaria_atraso`, `valor_reposicao` e **o texto inteiro do contrato (`b.texto`)** vêm do corpo (contratos.js:435-438, 447). O texto substitui o modelo validado pelo jurídico.
5. **Preço de catálogo por quem não é gestão**: estoque/operacao grava `preco_ar_override/preco_gas_override/preco_vazio_override` (catalogo.js:992, 1002-1004, 1028-1033) e `preco_tabela`/`personalizacao_valor` de modelos (catalogo.js:1383-1404, 1418-1438). Isso contorna a permissão `pricing`, que é exclusiva de gestão.
6. **Seleção de catálogo**: `valor_personalizacao` é livre (só ≥ 0) (catalogo.js:1579-1580).
7. **Pagamento de diária**: `acao=pago` aceita qualquer `valor` sem teto no saldo e sem chave de repetição (cilindros.js:604-613). Um duplo clique registra dois pagamentos.

### 3.3 Endpoints sem checagem de função no servidor (só sessão)
Montagem, personalização e motorista conseguem ler, entre outros:
- clientes com CPF/CNPJ, telefone e endereço: `GET /api/clientes` (clientes_custodia.js:77-101), `/api/clientes-custodia` e `/:id` (clientes_custodia.js:103, 133);
- contratos completos (`ct.*`, com documento do cliente, token público e assinatura): `GET /api/contratos`, `/:id` (contratos.js:282, 341);
- painéis gerenciais: `/api/visao-geral`, `/api/gestao-vista`, `/api/gestao/utilizacao`, `/api/cilindros/matriz`, `/api/os/indicadores`, `/api/caca`;
- inventários e fotos de comprovante: `/api/inventarios`, `/:id`, `/api/logistica/:id/foto` (operacoes.js:1662-1673, 1676, 2016).

Escritas com checagem mais fraca do que o nome sugere:
- `POST /api/catalogo/modelos/:id/dimensoes` (catalogo.js:1445) e `POST /api/producao/:id/pendencia/resolver` (catalogo.js:2597) só pedem catálogo;
- `POST /api/catalogo/selecoes/:id` não confere o autor (catalogo.js:1618).

Bypass de duplicidade por flag do corpo: `POST /api/logistica` aceita `b._permitir_mesmo_pedido_lote` vindo do cliente (operacoes.js:1421), o que desliga a trava "1 pedido = 1 OS". Já `b.aguardar_producao` dispensa CPF e contrato assinado na criação (operacoes.js:1435-1441) e manda a parada para `aguardando_producao`.

### 3.4 Falta de idempotência na criação de pedido/OS
- `abrirOSUnificada`: a única trava é "ler se existe OS ativa com o mesmo `pedido_gestor`" e depois inserir (catalogo.js:2019-2026). Não há índice único nem transação: dois envios simultâneos criam duas OS. A gravação é uma sequência de vários INSERT/UPDATE soltos (catalogo.js:2094-2219); se falhar no meio, ficam OS sem produção ou parada sem OS.
- `criarOS` insere com número `TMP-...` e depois faz UPDATE para `OS-00001` (os.js:40-55): são dois passos.
- `registrarOperacao` só é idempotente se o cliente mandar `idempotency_key` (operacoes.js:114-118). Nos lotes, a chave padrão é `OP-${Date.now()}` (operacoes.js:2206, 2318, 2340), `executarAcaoMassa` (2385) e `registrarEntradaFornecedor` (2447, 2453): um novo envio gera chaves novas e duplica.
- `criarSelecao`, `salvarCotacao` (criação), `Ctr.criar`, `criarProvisorio` e `atualizarDiaria` (pago) não têm chave de idempotência.

### 3.5 Outros
- **Aprovação pública de orçamento quebrada**: a página manda `X-Play-OS: 1` (decoracao.js:504), mas o servidor exige `X-PB: 1` antes de chegar à rota (index.js:135, 138-140) → sempre 403. A função também aceita aprovar de novo, sobrescreve `aprovado_nome` e aprova orçamento "perdida" (decoracao.js:515-528).
- **`/catalogo-cliente` público e sem cache**: lê `catalogo_produtos` e `catalogo_modelos` inteiros a cada acesso (catalogo.js:2643-2645, resposta `no-store`, index.js:121-124). Qualquer um pode gerar custo de leitura no D1.
- Login: limite só por e-mail, não por IP (acesso.js:142-146); senha mínima de 6 caracteres; sessão de 30 dias; token de sessão gravado em claro em `sessoes.token` (acesso.js:156).
- Sem `Content-Security-Policy` (index.js:573-575).
- O webhook de contrato faz `fetch` para uma URL de `parametros.contrato_webhook_url` (contratos.js:826, 846), mas `salvarParametros` não permite gravar essa chave (index.js:446-460). Só dá para configurar direto no banco.

---

## 4. Esquema (esquema.js, versão '37')

### 4.1 Tabelas criadas, por domínio
| Domínio | Tabelas (linha em esquema.js) | Usada no código (fora do esquema)? |
|---|---|---|
| Sistema/acesso | `meta` (7), `parametros` (9), `usuarios` (11), `sessoes` (25), `tentativas` (31), `auditoria` (345) | sim (`meta` só no esquema) |
| Clientes | `clientes` (33) | sim |
| Cilindros | `cilindro_tipos` (65), `cilindros` (75), `movimentos` (140, com gatilho de imutabilidade 798-799), `cilindro_operacoes` (156), `cilindro_inspecoes` (186), `cilindros_provisorios` (808) | sim |
| Custódia/comodato | `comodatos` (106), `prorrogacoes` (131), `diarias_lancamentos` (708), `prorrogacao_pedidos` (896), `caca_tentativas` (781) | sim |
| Contratos | `contratos` (261), `contrato_cilindros` (309), `contrato_eventos` (322), `contrato_modelos` (332) | sim |
| Logística/OS | `rotas_paradas` (201), `ordens_servico` (747), `os_producao` (528) | sim |
| Inventário | `inventario_sessoes` (230), `inventario_itens` (244) | sim |
| Decoração (cotação por insumos) | `decor_insumos` (357), `decor_cotacoes` (372), `decor_cotacao_itens` (411) | sim |
| Catálogo/Pricing | `pricing_itens` (428), `catalogo_produtos` (452), `catalogo_modelos` (477), `catalogo_fontes` (500), `catalogo_selecoes` (508) | sim |

Contagem de referências SQL fora de esquema.js (FROM/JOIN/INTO/UPDATE): `comodatos` 52, `cilindro_operacoes` 49, `os_producao` 36, `catalogo_produtos` 30, `pricing_itens` 18, `decor_cotacoes` 13, `catalogo_selecoes` 10, `cilindros_provisorios` 9, `decor_insumos` 7, `catalogo_fontes` 6, `movimentos` 4, `contrato_eventos` 4, `prorrogacoes` 3, `caca_tentativas` 3, `diarias_lancamentos` 3, `tentativas` 3, `meta` 0.

### 4.2 Não existe tabela de pedido
Não há tabela `pedidos` no esquema atual. O "pedido" é só o texto `pedido_gestor` em `ordens_servico`, `rotas_paradas`, `cilindro_operacoes` e `diarias_lancamentos`, mais `pedido_olist` em `contratos` e `diarias_lancamentos`.

### 4.3 Tabelas legadas ou duplicadas
| Item | Situação |
|---|---|
| `frota`, `saidas`, `eventos`, `materiais`, `gestor_itens` | **Não são criadas em esquema.js nem citadas no código do Worker** (grep). Se existem no D1 de produção, são órfãs. Não consultei o banco; dá para confirmar com um `SELECT name FROM sqlite_master` só de leitura. "frota" e "saidas" aparecem só como palavras/variáveis (operacoes.js:2205). Os dados do Gestor (10 CSVs) entram offline por `scripts/alimentar_gestor_play.mjs`, que regera `catalogo_dados.js`; em tempo de execução não existe `gestor_itens`. |
| `cotacoes`, `fichas` | Não são criadas no esquema, mas `Ctr.criarDaCotacao` faz SELECT nelas (contratos.js:543, 545). A função não tem rota nem chamador: é código morto que quebraria num banco novo. |
| `pedidos`, `pedido_cilindros` | Citadas em `Cil.entregar` (cilindros.js:244-245), que também insere `comodatos.pedido_olist` (cilindros.js:252), coluna que o esquema não tem. `entregar/devolver/trocar/encher/casco/conferir/mudarLocal/lancarDiarias` (cilindros.js:233-478) não têm rota HTTP: são o caminho antigo, substituído por `operacoes.js`. |
| `cilindros.local`/`gas` vs `localizacao`/`condicao_op`/`situacao_com` | Dois modelos de estado no mesmo registro (esquema.js:82-87). A normalização (esquema.js:917-919) converte o antigo para o novo; o código antigo de cilindros.js ainda usa `local`/`gas`. |
| `movimentos` vs `cilindro_operacoes` | Duas trilhas de movimentação. `movimentos` é imutável (gatilhos) e só é gravada pelo código antigo (`mov`, cilindros.js:683) e lida em detalhe e utilização. |
| `prorrogacoes` vs `prorrogacao_pedidos` | Duas tabelas para prorrogação (histórico × pedido/aprovação). |
| `comodatos` vs `contratos` + `contrato_cilindros` | A custódia é registrada nos dois (operacoes.js:211, 231 cria comodato e contrato). |
| Preço/custo de material em 4 lugares | `decor_insumos` (pacote_preco, gás), `decor_cotacao_itens` (cópia), `pricing_itens` (custo/preço por grupo), `catalogo_produtos` (override de preço por SKU) e `catalogo_modelos` (preço de tabela). `decor_insumos` (12 itens semeados, esquema.js:975-993) e `pricing_itens` (116 itens) são duas bases de custo independentes para o mesmo balão; a cotação de decoração não usa o Pricing. |
| Orçamento em 3 lugares | `decor_cotacoes` (ORC por insumo), `catalogo_selecoes` (seleção do catálogo, também chamada de "ORC-", catalogo.js:2028-2036) e o legado `cotacoes`/`fichas`. |
| `PERFIS` sem `vendas` | O CHECK de `usuarios.perfil` aceita `vendas` (esquema.js:17), o código não (acesso.js:22-25). |

### 4.4 Descompassos esquema × código (colunas)
- `contratos.enviado_canal`, `envio_auto_status`, `envio_auto_erro` são usados (contratos.js:815, 850, 854, 859), mas o esquema só tem `enviado_via` (esquema.js:291). **Confirmado em memória**: `Ctr.enviar` falha com "no such column: enviado_canal". Em produção só funciona se a coluna existir por migração antiga (verificar com leitura).
- `comodatos.pedido_olist` (cilindros.js:252) não existe no esquema (código morto).
- O esquema só roda migração quando `meta.versao` ≠ '37' (esquema.js:638), e todos os `CREATE` engolem erro em silêncio (esquema.js:648-650; também 706-720, 745-768 etc.). Uma falha de migração não aparece.
- `garantirCatalogoPopulado` refaz a carga e **sobrescreve** a marca e os overrides de acessórios sempre que `count(catalogo_produtos) < 1573` (catalogo.js:179-197).

---

## 5. Dependência de Gestor/Olist

### 5.1 Onde o código EXIGE `pedido_gestor`
| Onde | Regra |
|---|---|
| regras.js:135-143 | `validarPedidoGestor(valor, obrigatorio)`: vazio e obrigatório → "Informe o nº do pedido no Gestor para liberar a saída." |
| operacoes.js:147-148 | `registrarOperacao` tipo **entrega**: obrigatório |
| operacoes.js:273-274 | tipo **troca**: obrigatório |
| operacoes.js:1379-1381 | `criarParada` entrega/troca: obrigatório |
| operacoes.js:1598-1602 | `concluirParada` entrega/troca: obrigatório (motorista não conclui sem o número) |
| operacoes.js:2210-2212 | `registrarOperacaoLote` com saídas: obrigatório |
| **catalogo.js:2003-2004** | `abrirOSUnificada`: **sempre** obrigatório, até para OS só de decoração ou retirada |
| catalogo.js:2019-2026; operacoes.js:1421-1429 | A trava de duplicidade da OS usa `pedido_gestor` como chave |

Opcionais/legado: `diarias_lancamentos.pedido_gestor` (cilindros.js:563, 580, 610); `contratos.pedido_olist` (contratos.js:471-477); `diarias_lancamentos.pedido_olist` (esquema.js:715); `olist_token` escondido em `paramsPublicos` (util.js:31).

### 5.2 Chamadas a APIs externas
- **Não há nenhuma chamada a Olist, Tiny ou Gestor.** Os comentários dizem "Zero ERP/Olist" (index.js:2).
- Única chamada `fetch` no servidor: webhook de envio de contrato (contratos.js:846), para uma URL configurável (ver §3.5).
- Os outros `fetch` são scripts de navegador dentro do HTML gerado (contratos.js:1063, decoracao.js:503, index.js:515, 539).
- Dados do Gestor: importação offline (`scripts/alimentar_gestor_play.mjs`) → `catalogo_dados.js` → carga inicial no D1.

### 5.3 Defeito ligado a esse fluxo
`abrirOSUnificada` no balcão com cilindros chama `Ops.registrarOperacaoLote` passando `{ tipo, cilindros }` (catalogo.js:2121-2128), mas a função espera `{ modo, saidas/entradas }` (operacoes.js:2198-2205). **Confirmado em memória: sempre retorna 400 "Modo de operação inválido."** Ou seja, "OS de gás no balcão com cilindros já escolhidos" não funciona pela OS Unificada.

---

## 6. Desempenho

| Ponto | Evidência | Impacto |
|---|---|---|
| Página única de 785.247 bytes | `src/pagina.html`; ~726 KB são `<script>` e ~58 KB `<style>`; gzip ≈ 181 KB. Servida com `no-cache` (index.js:73) | Revalida a cada abertura; JS enorme para parsear no celular |
| Catálogo embutido no Worker | `src/catalogo_dados.js` = 853.993 bytes (gzip ≈ 62 KB): 116 pricing, 88 fontes, 1.573 produtos, 260 modelos. É importado por `catalogo.js` e entra no bundle junto com o HTML | Bundle de ~1,8 MB só nesses dois arquivos; aumenta o cold start. Os dados só servem para a carga inicial, mas ficam em memória em toda requisição |
| `listarProdutos` sem paginação no banco | `SELECT * FROM catalogo_produtos WHERE ativo = 1` (catalogo.js:832), filtragem e paginação em JS (898) | 1.573 linhas lidas a cada página/filtro |
| `listarModelos` / `detalheModelo` | Lê **todos** os produtos e todos os modelos (catalogo.js:1297-1298, 1359) | ~1.833 linhas por requisição, inclusive para abrir um único modelo |
| `/catalogo-cliente` público | Catálogo inteiro (catalogo.js:2643-2645), `no-store` | Leitura cheia sem login |
| `listarClientesSimples` | Todos os clientes + 2 subconsultas correlacionadas por cliente, sem LIMIT no SQL; limita só depois (clientes_custodia.js:83-93); padrão `limit=5000` (81) | Chamada também na **busca global** a cada termo (index.js:393) |
| `carregarCustodia` | 4 consultas cheias (clientes, cilindros em cliente, agregado de operações, contratos) (clientes_custodia.js:12-30) | A cada abertura de Clientes |
| `Cil.listar` | Todos os cilindros, sem LIMIT (cilindros.js:22-33) | Cresce com a frota |
| `utilizacaoAtivos` | Até 5.000 operações + 8.000 movimentos + todos os cilindros e contratos (inteligencia.js:273-286) | Pesado no painel |
| `garantirCatalogoPopulado` | 4 `count(*)` na primeira chamada por isolate (catalogo.js:149-154) e possível recarga em massa | Cold start |
| Imagens em base64 no D1 | Fotos de produto/modelo até ~2 MB (catalogo.js:978, 1374) e `imagem_ia` até 3,5 MB (catalogo.js:1582) gravadas em colunas TEXT | Linhas grandes; `SELECT *` dessas tabelas carrega as imagens junto |
| `gestor_itens` (6.455) | Não existe no código do Worker (ver §4.3) | — |

---

## Top 10 problemas (ordem de prioridade)

1. **Vendedora define preço livre** em cotação (`desconto`/`valor_manual`, decoracao.js:287-288), taxa de entrega (catalogo.js:2050; operacoes.js:1446, 1516), valores e **texto do contrato** (contratos.js:435-447). Não há aprovação de gestão e nada bloqueia abaixo do custo.
2. **Vazamento de custo**: `custo_pacote` em `GET /api/pricing/:cod/produtos` (catalogo.js:582/601; lista do sanitizador em index.js:337-343); custos em texto na auditoria lida por `financeiro` (inteligencia.js:739; catalogo.js:669); dedução do custo pelo semáforo/`preco_calculado` da decoração (decoracao.js:206-219).
3. **OS sem idempotência real**: trava só por leitura de `pedido_gestor`, sem índice único nem transação, com várias gravações soltas (catalogo.js:2019-2219; os.js:40-55). Lotes usam `Date.now()` como chave (operacoes.js:2206).
4. **Gestor obrigatório para tudo**: `abrirOSUnificada` exige `pedido_gestor` sempre (catalogo.js:2004); entrega, troca, conclusão de parada e lote também (operacoes.js:147, 273, 1380, 1600, 2211). O sistema não opera sem o ERP externo, e a chave de duplicidade depende dele.
5. **Fluxos quebrados**: aprovação pública de orçamento sempre 403 (decoracao.js:504 × index.js:135); OS Unificada no balcão com cilindros sempre 400 (catalogo.js:2121 × operacoes.js:2198); `enviar contrato` usa a coluna `enviado_canal`, que não existe no esquema (contratos.js:815).
6. **Permissão por nome de função**: `so()`, edição de catálogo, regras de motorista/montagem/vendas (index.js:469-475; catalogo.js:973, 1368, 2007, 2524). O `permissoes_json` não funciona de verdade e ninguém acumula funções (esquema.js:18).
7. **Estoque altera preço de venda** (overrides de SKU e preço de tabela de modelo, catalogo.js:992-1004, 1383-1404), contornando `pricing`, que é exclusivo de gestão.
8. **Leitura ampla para qualquer logado**: 27 GETs "só sessão" expõem CPF/CNPJ, endereço e contratos completos a montagem, personalização e motorista (clientes_custodia.js:77; contratos.js:282, 341).
9. **Esquema com legado e duplicidade**: 4 bases de preço/custo (decor_insumos × pricing_itens × catalogo_produtos × catalogo_modelos), 3 tipos de orçamento, comodatos × contratos, movimentos × cilindro_operacoes; código morto citando `pedidos`, `pedido_cilindros`, `cotacoes` e `fichas` (cilindros.js:244; contratos.js:543-545); migrações que engolem erro (esquema.js:648-650).
10. **Desempenho**: HTML de 785 KB com `no-cache`, 854 KB de dados no bundle, catálogo de 1.573 produtos lido inteiro a cada página (catalogo.js:832, 1297), clientes inteiros com subconsultas na busca global (clientes_custodia.js:83; index.js:393) e `/catalogo-cliente` público sem cache.

---

### Anexo — verificação feita
Script em SQLite em memória (adaptador D1 igual ao de `teste/integracao.test.mjs`), esquema criado por `garantirEsquema`:
- `Ctr.enviar` → `no such column: enviado_canal`
- `Cat.abrirOSUnificada({ tem_gas, modalidade:'retirada_loja', cilindros_codigos:[...] })` → `400 Modo de operação inválido.`
- `Cat.listarProdutosDoPricing` como vendas → `regra` com `custo_pacote=29, custo_unit=0.29`
- Contagens após a carga: pricing_itens 116, catalogo_produtos 1573, catalogo_modelos 260, catalogo_fontes 88

Nada foi gravado no repositório nem no banco de produção.
