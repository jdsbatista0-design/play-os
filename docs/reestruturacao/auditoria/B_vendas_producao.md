# Auditoria B — Venda, Pedido, OS, Produção, Catálogo, Decoração e Pricing (backend)

Repositório: `/home/claude/play-os`, branch `reestruturacao/v6` (commit `626887f`, "código publicado no Worker em 27/12/2026"). Só leitura. Nada foi alterado e nada foi escrito no banco.
Arquivos lidos: `src/index.js`, `src/operacoes.js`, `src/os.js`, `src/catalogo.js` (sem `catalogo_dados.js`, só o cabeçalho), `src/decoracao.js`, `src/regras.js`, `src/esquema.js`, e trechos de `src/cilindros.js`, `src/contratos.js`, `src/inteligencia.js`, `src/pagina.html` e `scripts/alimentar_gestor_play.mjs` para confirmar uso.

---

## 0. Correção de premissas (importante antes de ler o resto)

Algumas tabelas citadas no pedido da auditoria **não existem neste código**:

| Tabela citada | Situação real no código publicado |
|---|---|
| `pedidos`, `pedido_itens`, `pedido_cilindros` | **Não são criadas** por `esquema.js`. Só `pedidos`/`pedido_cilindros` aparecem numa query de `cilindros.js:244-246` (função `entregar`), que é **código morto**: nenhuma rota em `index.js` chama `Cil.entregar`/`trocar`/`conferir` (só `listar, detalhe, criar, editar, salvarCapacidade, prorrogar, listarDiariasCobrar, atualizarDiaria, termoDados, aceitarTermo`). |
| `gestor_itens` | **Não existe** (0 ocorrências em `src/`). |
| `estoque_baixas` | **Não existe** (0 ocorrências). Não há fila de baixa para Olist. |
| `cotacoes`, `fichas` | **Não são criadas**. Só são lidas em `contratos.js:542-545` (`criarDaCotacao`), que não tem rota (código morto; se chamado, quebraria com "no such table"). `regras.js:221 precoFicha` e `regras.js:436 lerComposicao` também não são usados. |

Ou seja: hoje **não existe entidade "Pedido"** no Play OS. A "venda" vive espalhada em `ordens_servico` (OS), `rotas_paradas` (expedição), `os_producao` (produção), `cilindro_operacoes` (movimento de cilindro), `decor_cotacoes` e `catalogo_selecoes` (dois orçamentos). O vínculo com a venda real é só o texto livre `pedido_gestor` (nº do pedido no ERP "Gestor"). Origem Olist: só restam colunas legadas `pedido_olist` (`esquema.js:277`, `715`; `cilindros.js:252`), sem integração.

O cabeçalho do próprio Worker diz: "Zero ERP/Olist · Zero CRM · Zero Decorações · Zero Faturamento Comercial" (`index.js:2`) — mas o código hoje tem decoração, catálogo e pricing.

---

## 1. Mapa dos fluxos existentes

### (a) Pedido
- **Não há fluxo de pedido.** O nº do pedido é digitado à mão (`pedido_gestor`, até 40 caracteres, `regras.js:135-143`) e copiado em `ordens_servico`, `rotas_paradas`, `cilindro_operacoes` e `diarias_lancamentos` (`esquema.js:714-736, 754`).
- Não há itens de pedido, valor de pedido, forma de pagamento nem status de pagamento em lugar nenhum.
- `cilindro_operacoes.receita` existe no esquema (`esquema.js:175`) e **nunca é gravada**. `rotas_paradas.receita_prevista` é inserida sempre como literal `0` (`operacoes.js:1452-1465`).

### (b) OS unificada — `POST /api/os/unificada` → `Cat.abrirOSUnificada` (`catalogo.js:1985-2232`)
Tabelas: `ordens_servico` (tipo `entrega|troca|retirada`, canal `balcao|rota`, status `aberta|em_rota|concluida|cancelada` — CHECK em `esquema.js:747-764`; colunas extras `escopo gas|decoracao|mista`, `decoracao_codigo`, `decoracao_resumo`, `modalidade_expedicao entrega_play|retirada_loja|uber_app`, `taxa_entrega`, datas previstas — `esquema.js:768-777`), `os_producao` (`esquema.js:528-561`), `rotas_paradas`.

Passo a passo:
1. Permissão: motorista bloqueado; precisa `producao|operacoes|logistica|catalogo|cotacoes` (`catalogo.js:1986-1992`).
2. Exige `tem_gas` e/ou `tem_decoracao` (`1995-1999`), cliente (`2001-2002`) e **`pedido_gestor` obrigatório** (`2003-2004`).
3. "Checklist do vendedor" (data/hora, tamanho do cilindro, texto da personalização) se `checklist_vendedor` ou função vendas/comercial (`2007-2017`, `2088-2090`).
4. Trava anti-duplicidade por (cliente, pedido_gestor) com OS não concluída/cancelada (`2020-2026`) e por `ORC-` já efetivado (`2027-2036`).
5. Define `modalidade`, `canal`, `escopo`, datas; `taxa_entrega` vem do corpo HTTP ou de `Ops.calcularTaxaEntregaPlay` (`2038-2060`; tabela fixa em `operacoes.js:1034-1067`).
6. Resolve a referência de decoração (`DEC-xxx` modelo, `ORC-xxxxx` seleção do catálogo, ou SKU) via `obterReferenciaDecoracao` (`2062-2066`, função em `1770-1871`); erro é engolido (`catch {}`).
7. Ramo **gás + rota (ou "preparar na produção")**: `Ops.criarParada` (`2095-2116`), que cria `rotas_paradas` + OS (`operacoes.js:1452-1481`) e reserva o cilindro (`1482-1484`).
   Ramo **gás + balcão** com cilindros: chama `Ops.registrarOperacaoLote` (`2118-2131`). Sem cilindros: `OS.criarOS` balcão (`2132-2144`).
   Ramo **só decoração**: `OS.criarOS` + `INSERT rotas_paradas` com status `aguardando_producao` (`2146-2170`).
8. `UPDATE ordens_servico` com escopo/decoração/modalidade/taxa/datas (`2173-2185`).
9. Se decoração ou "preparar na produção": `INSERT os_producao` com itens de separação, personalização, fonte, montagem (`2188-2218`).
10. Auditoria (`2221`). **Nenhum valor de venda é gravado na OS** (o `valor_estimado` devolvido por `obterReferenciaDecoracao`, `1820/1845/1866`, é descartado).

Outras portas de criação de OS (todas via `os.js:36-57 criarOS`):
- `operacoes.js:1467` `criarParada` (rota) — `POST /api/logistica`.
- `operacoes.js:242-249` (entrega), `387-394` (troca), retirada (`487-492`) em `registrarOperacao` — cria OS "concluída" de balcão quando não vem `os_id`.
- `operacoes.js:2286-2297` `registrarOperacaoLote` — OS concluída de balcão.
- `os.js:59-82 garantirOSParada` — cria OS retroativa para parada antiga.

### (c) Cotações / orçamentos — **dois mecanismos vivos + um morto**
| # | Mecanismo | Tabelas | Rotas | Motor de preço | Liga à OS? |
|---|---|---|---|---|---|
| 1 | **Cotação de Decoração** | `decor_cotacoes`, `decor_cotacao_itens`, `decor_insumos` | `/api/decoracao/*`; público `/orcamento/:token` + `POST /api/publico/orcamento/:token/aprovar` | Custo + margem: `regras.js:276-349 calcularCotacaoDecoracao` (insumos de `decor_insumos`, perda, gás m³ × `custo_m3`, mão de obra em blocos, entrega, margem alvo, arredondamento, desconto/valor manual) | **Não.** Aprovar (`decoracao.js:515-528`) só muda status. Nenhum código lê `decor_cotacoes` ao abrir OS. |
| 2 | **Seleção/Orçamento do Catálogo** | `catalogo_selecoes` (itens em JSON) | `/api/catalogo/selecoes`; vitrine pública `/vitrine/:token` | Preço de venda: `pricing_itens` + overrides de `catalogo_produtos` + modelo (`catalogo.js:1478-1615`) | **Sim**, por código `ORC-xxxxx` em `decoracao_codigo` → `os_producao.selecao_codigo` (`2205`). |
| 3 | `cotacoes`/`fichas` (legado) | não existem | nenhuma | `regras.js:221 precoFicha` | morto (`contratos.js:542`). |

Colisão: os dois mecanismos vivos geram códigos **no mesmo formato `ORC-00001`** — `decoracao.js:76-80` (MAX(id)+1 de `decor_cotacoes`) e `catalogo.js:1602` (id de `catalogo_selecoes`). Ao abrir OS com `ORC-00005`, o sistema busca **só** em `catalogo_selecoes` (`catalogo.js:1777-1778`). Se a vendedora digitar o código de uma cotação de decoração, a OS puxa **outra seleção** (outro cliente, outros itens) ou falha em silêncio (o `catch {}` em `2065`).

O front usa os dois: `/api/decoracao/cotacoes` (8 chamadas) e `/api/catalogo/selecoes` (4) em `pagina.html`.

### (d) Produção por setor
Tabela única `os_producao` com três status independentes: `status_separacao`, `status_personalizacao` (`nao_aplica` se não precisa), `status_montagem`; `pendencia_motivo` (devolve ao vendedor) e `bloqueio_expedicao`.
- Fila: `GET /api/producao` → `listarFilaProducao` (`catalogo.js:2234-2362`): filtra por setor, calcula `liberado_personalizacao`, `liberado_montagem`, `pronto_expedicao` e a "trava do Wagner" (cilindro vinculado + contrato assinado, só para escopo gás/mista e regime ≠ `casco_cliente`, `2302-2311`).
- Avanço: `POST /api/producao/:id/etapa` → `avancarEtapaProducao` (`2467-2575`), dois modos:
  - Kanban `coluna_destino` (`2476-2513`): grava os três status de uma vez. **Sem checar a ordem** — qualquer um com permissão de produção arrasta direto para "prontos" e marca separação/personalização/montagem como concluídas.
  - `etapa` + `status` (`2515-2575`): só bloqueia montagem antes de separação/personalização se a função do usuário for exatamente `montagem` (`2524-2531`). Outro perfil conclui montagem sem separação.
- Pendência: `sinalizar` (`2577-2594`) e `resolver` (`2596-2626`).
- Expedição: quando tudo concluído, `liberarParaExpedicaoAutomatico` (`2401-2465`) passa a parada de `aguardando_producao` para `pendente/programado`, ou cria a parada se a OS não tinha (`2431-2464`). Com `concluir_os` e escopo decoração balcão, conclui a OS direto (`2563-2567`).
- Expedição/entrega: `atualizarParada` (`operacoes.js:1489-1584`) e `concluirParada` (`1586-1660`).
- Furos da trava: `atualizarParada` aceita status `pendente/programado` vindo do corpo (`1502`) sem olhar a produção — quem tem `logistica` tira a parada de `aguardando_producao` na mão. `concluirParada` só recusa `cancelado`/`concluido` (`1593-1594`), **não** recusa `aguardando_producao`: uma entrega só de decoração pode ser concluída com a produção pendente.
- Produção **não mexe em estoque** de nada (ver item 7).

### (e) Pricing
- `pricing_itens` (`esquema.js:428-449`): por família/tamanho, `custo_unit`, `custo_pacote`, `qtd_pacote`, `gas_litros_un`, **`preco_ar`, `preco_gas`, `preco_vazio`**. Edição só gestão (`catalogo.js:383-386, 430-434, 555-559, 621-625`); reajuste em lote por % ou margem alvo com simulação (`430-553`); alerta de margem < 35% (`listarPricing`, `259-381`).
- `catalogo_produtos` (`esquema.js:452-474`): 1.4k SKUs ligados por `pricing_codigo`, com `preco_ar_override / preco_gas_override / preco_vazio_override`. Preço final = override ?? pricing (`enriquecerProduto`, `catalogo.js:780-811`). "Voltar ao automático" só gestão (`604-619`). **Mas `salvarProduto` deixa estoque/operação gravar os overrides** (`972-975, 1000-1002`).
- `catalogo_modelos` (decorações DEC-xxx): preço por composição (soma de preços de venda dos itens + `personalizacao_valor`) ou `preco_tabela` (`calcularModelo`, `1190-1282`). `minutos_montagem` **não entra no preço**. Estoque/operação também edita `preco_tabela` e `personalizacao_valor` (`1367-1370, 1391-1402`).
- `decor_insumos` (`esquema.js:357-369`): **segunda tabela de custo de balões**, com 12 itens semente (`esquema.js:976-990`), usada só pela Cotação de Decoração. Não conversa com `pricing_itens`.
- Gás em cilindro: `cilindro_tipos.preco_final` e `preco_especial` (`esquema.js:65-73`) são gravados por `salvarCapacidade` (só gestão, `index.js:203`; `cilindros.js:209-231`) e lidos só no detalhe do cilindro (`cilindros.js:41`). **Não são usados em nenhuma venda** e não aparecem no front (0 ocorrências de `preco_especial` em `pagina.html`). Não existe preço de venda de gás calculado em lugar nenhum.
- Custo do gás: parâmetro `custo_m3` (padrão 165) usado em pricing (`catalogo.js:289-291`), cotação (`regras.js:282`) e balanço de gás. Os alertas de margem do resumo gerencial (`catalogo.js:2941-2958`) ignoram `custo_insumo_balao`, que `listarPricing` inclui (`305-307`) — contagens divergentes.

### (f) "centralHoje" — `GET /api/central` → `os.js:558-985`
Retorna `{ hoje, frase, meu_papel, dono_filtro, pode_filtrar_dono, contagem_por_dono, sinais, contadores, itens }`. Itens por nível:
- **Agora**: OS de **rota** fora do SLA (só `canal='rota'`, `os.js:190`), cilindro parado no caminhão, tamanho de cilindro em falta, cilindro no cliente sem contrato assinado, vencidos ≥15 dias sem retirada.
- **Hoje**: vencidos agrupados por cliente, diárias a cobrar, extraviados, prorrogações pendentes, cilindros sem leitura de manômetro, acessos negados.
- **Prevenir**: comodato vencendo → vendas oferece nova carga.
- Para quem: `papelDaFuncao` (`538-546`) → gestão, estoque, motorista, coordenação, montagem, personalização, vendas. Cada um vê só o seu; gestão vê tudo ou filtra `?dono=` (`943-945`).
- **Lacunas**: nada de produção, orçamento, decoração ou venda entra na Central. Montagem e personalização **nunca recebem item** e ficam fora de `contagem_por_dono` (`930`). Coordenação aparece com o rótulo "Gestão" (`552`). Existe uma **segunda tela "do dia"** paralela, `GET /api/fila-dia` → `inteligencia.js:1049` `filaDoDia`, que recalcula parte dos mesmos sinais (sem assinatura, sem medição, prorrogações).

---

## 2. Classificação por fluxo

| Fluxo | Situação | Evidência |
|---|---|---|
| Pedido | **Inexistente / desconectado** | Nenhuma tabela; só texto `pedido_gestor`; `receita` nunca gravada (`esquema.js:175`); `receita_prevista = 0` (`operacoes.js:1452-1465`). |
| OS unificada | **Incompleto e com bug** | Sem valor; 1 decoração por OS; ramo balcão+cilindros quebra (ver item 3); escrita em vários passos sem transação (`catalogo.js:2094-2218`). |
| OS (outras portas) | **Duplicado** | 5 caminhos criam OS (`operacoes.js:242, 387, 488, 1467, 2286`; `catalogo.js:2133, 2148`; `os.js:59`). |
| Cotação de Decoração | **Completo isolado, desconectado** | Aprovação não vira OS (`decoracao.js:515-528`); código ORC colide com o do catálogo (`decoracao.js:76` × `catalogo.js:1602`). |
| Seleção do Catálogo | **Incompleto** | Sem status/aprovação no servidor; só vira OS por código digitado; `atualizarSelecao` apaga cliente/obs se não vierem no corpo (`catalogo.js:1680-1688`). |
| Cotacoes/fichas legado | **Morto** | `contratos.js:542-545`, tabelas inexistentes. |
| Produção | **Funciona, com furos de sequência** | Kanban sem ordem (`2476-2513`); trava só p/ função `montagem` (`2524`); parada pode sair de `aguardando_producao` por fora (`operacoes.js:1502`, `1593`). |
| Pricing | **Completo, mas duplicado e com governança furada** | 3 fontes de preço/custo (`pricing_itens`, `decor_insumos`, `preco_tabela`); estoque altera override/tabela; preço de gás inexistente. |
| centralHoje | **Incompleto + duplicado** | Sem produção/vendas; `/api/fila-dia` paralelo. |

---

## 3. Onde a venda NÃO consegue juntar gás + balões + decoração no mesmo pedido

1. **Bug — retirada na loja/balcão com gás e cilindros escolhidos.** O front manda `cilindros_codigos` (`pagina.html:2430-2456`); o backend chama `Ops.registrarOperacaoLote(env, u, { tipo, cliente_id, pedido_gestor, cilindros: cods, ... })` (`catalogo.js:2121-2128`), mas a função espera `modo`, `entradas` e `saidas` (`operacoes.js:2198-2205`). Resultado: erro 400 "Modo de operação inválido." Gás + decoração com retirada na loja e cilindro já escolhido **não abre**.
2. **Um cilindro só por OS de rota.** `criarParada` guarda um `cilindro_entrega_id` e um `cilindro_recolha_id` (`operacoes.js:1452-1465`); o front manda só `w.saidas[0]` (`pagina.html`, payload em 2430). Venda mista com 2+ cilindros perde os demais. Na troca mista, o cilindro que volta não é enviado.
3. **Uma decoração só por OS.** `ordens_servico.decoracao_codigo` é um campo único (`esquema.js:770`) e só um `os_producao` é criado (`catalogo.js:2193`). Dois arranjos ou "arranjo + balões avulsos" exigem uma seleção do catálogo que agrupe tudo, ou duas OS — e a segunda é **bloqueada** pela trava do mesmo `pedido_gestor` (`2020-2026`).
4. **Cotação de Decoração não entra na OS.** O código `ORC-` dela é procurado na tabela errada (`catalogo.js:1777-1778`).
5. **Balões avulsos de gás (sem decoração)** não têm caminho próprio: viram "decoração" com SKU (`obterReferenciaDecoracao` ramo 3, `1850-1868`) ou itens livres em `itens_separacao`.
6. **Gás vendido não tem preço**: `cilindro_tipos.preco_final/preco_especial` não são usados; a OS não soma gás + balões + decoração + taxa num total.
7. **Consumo de gás da decoração** (`uso_interno`, `operacoes.js:766-810`) não guarda `os_id`, então não se liga à OS que o consumiu.

---

## 4. Onde o preço final pode ser alterado e se o servidor recalcula

| Ponto | Quem pode | O servidor recalcula? | Evidência |
|---|---|---|---|
| Cotação de Decoração: `valor_manual` | Qualquer um com `cotacoes` (vendas, coordenação, comercial) | Calcula o preço sugerido, mas **o final passa a ser o valor manual**, mesmo abaixo do custo. O semáforo "erro" só avisa "solicite aprovação"; não bloqueia salvar, enviar nem aprovar. | `decoracao.js:288`, `regras.js:325-328`, `regras.js:268-271`, `decoracao.js:32` |
| Cotação de Decoração: `desconto` | Idem | Subtrai sem limite (só não fica negativo) | `decoracao.js:287`, `regras.js:324-328` |
| Cotação: `valor_entrega`, `minutos_mao_obra`, `gas_extra_m3` | Idem | Valores digitados entram no custo; entrega não usa `calcularTaxaEntregaPlay` | `decoracao.js:284-286` |
| Cotação: custo de item avulso | Só gestão (equipe fica com custo 0) | Sim | `decoracao.js:241-243` |
| Cotação já **aprovada pelo cliente** | Quem tem `cotacoes` | Pode ser reeditada (só `cancelada` é bloqueada) e o preço muda com o "aprovado" mantido | `decoracao.js:300-302` |
| Status da cotação | Quem tem `cotacoes` | Muda para qualquer status, inclusive `aprovada`, sem checar margem | `decoracao.js:357-366` |
| Seleção do Catálogo: preço dos itens | — | **Sim, recalcula** do pricing/overrides/modelo; ignora preço enviado | `catalogo.js:1503-1573` |
| Seleção: `valor_personalizacao` | Quem tem `catalogo` | Somado como veio | `catalogo.js:1579-1580` |
| Seleção: modelo "portfólio" sem receita | — | `preco_venda = null` vira **R$ 0** no total, sem aviso | `catalogo.js:1248-1250`, `1530-1531` |
| Overrides de SKU (`preco_*_override`) | Gestão **e estoque/operação** | Gravado como veio | `catalogo.js:972-975, 1000-1002` |
| Modelo `preco_tabela`, `personalizacao_valor` | Gestão **e estoque/operação** | Gravado como veio | `catalogo.js:1367-1370, 1393-1402` |
| `pricing_itens` | Só gestão | Sim, com auditoria antes/depois | `catalogo.js:621-704` |
| `taxa_entrega` (OS unificada, criar/alterar parada) | Quem abre/edita a OS ou parada | Se vier no corpo, **substitui** o cálculo; `atualizarParada` deixa até vendas (`logistica_solicitar`) mudar | `catalogo.js:2050-2060`, `operacoes.js:1446-1448`, `1516` |
| Filtro global de campos | — | `index.js:161-167` só remove `custo_m3, preco_m3, valor_aquisicao, custo_unit` do corpo de não-gestão; não remove `valor_manual`, `desconto`, `preco_*_override`, `preco_tabela`, `taxa_entrega`, `valor_personalizacao` | `index.js:161-167` |

Resumo: o catálogo recalcula do lado do servidor; a cotação de decoração e a taxa de entrega confiam no valor enviado; e quem não é gestão consegue mexer em preço de tabela pelos cadastros de produto e modelo.

---

## 5. Onde o `pedido_gestor` é obrigatório

| # | Local | Quando | Mensagem de erro |
|---|---|---|---|
| 1 | `catalogo.js:2003-2004` (`abrirOSUnificada`) | **Sempre**, inclusive só decoração e retirada na loja | "Informe o nº do pedido no Gestor." |
| 2 | `operacoes.js:147-148` (`registrarOperacao`, entrega) | Toda entrega de cilindro | "Informe o nº do pedido no Gestor para liberar a saída." (`regras.js:138`) |
| 3 | `operacoes.js:273-274` (`registrarOperacao`, troca) | Toda troca | mesma de `regras.js:138` |
| 4 | `operacoes.js:1378-1381` (`criarParada`) | Parada de entrega ou troca (`precisaPedido`) | mesma de `regras.js:138` |
| 5 | `operacoes.js:1598-1602` (`concluirParada`) | Concluir entrega/troca, **inclusive entrega só de decoração** | mesma de `regras.js:138` |
| 6 | `operacoes.js:2210-2213` (`registrarOperacaoLote`) | Quando há saída | mesma de `regras.js:138` |
| — | `regras.js:141` | Qualquer um dos anteriores com mais de 40 caracteres | "O nº do pedido no Gestor pode ter no máximo 40 caracteres." |

Não é exigido em: retirada/devolução (`operacoes.js:1378`), produção (avançar etapa) e diárias (`cilindros.js:563`, opcional).
Efeito colateral: a trava "1 pedido = 1 OS ativa" (`catalogo.js:2020-2026`, `operacoes.js:1421-1429`) usa esse texto livre como chave; erro de digitação fura a trava, e uma venda legítima com duas OS é bloqueada. Em `criarParada` a trava pode ser **desligada pelo corpo HTTP** com `_permitir_mesmo_pedido_lote` (`operacoes.js:1421`), que nenhum código interno envia.

---

## 6. Campos digitados ou copiados mais de uma vez

- **Cliente**: `decor_cotacoes.cliente_nome/cliente_telefone` digitados se não escolher cliente cadastrado (`decoracao.js:270-281`); o mesmo em `catalogo_selecoes` (`catalogo.js:1594-1596`). `atualizarSelecao` sobrescreve nome/telefone/obs com nulo se não vierem (`catalogo.js:1680-1688`).
- **Endereço**: copiado de `clientes` para `rotas_paradas.regiao/municipio/bairro/endereco` em 3 lugares (`operacoes.js:1460-1462`, `catalogo.js:2163-2165`, `2449-2451`) ou digitado por cima em `criarParada`. A cotação tem `local_evento` livre (`decoracao.js:294`), sem ligação com a parada. Contratos têm `endereco_evento` à parte.
- **Data/hora de entrega** em três lugares: `ordens_servico.data/hora_entrega_prevista`, `os_producao.data_entrega/hora_entrega`, `rotas_paradas.data/hora_programada`. O front manda o mesmo valor em `data_programada` e `data_entrega_prevista`. `resolverPendenciaProducao` atualiza só `os_producao` (`catalogo.js:2605-2620`), e as outras duas ficam divergentes.
- **`pedido_gestor`** em 4 tabelas; só `concluirParada` sincroniza OS ↔ parada (`operacoes.js:1603-1608`).
- **`taxa_entrega` e `modalidade`** em OS e parada; `atualizarParada` muda só a parada (`operacoes.js:1515-1516`, `1520-1523`).
- **Personalização** (texto, fonte, cor) digitada na seleção e copiada para `os_producao`; `resolverPendenciaProducao` muda `fonte_numero` e não atualiza `fonte_nome` (`catalogo.js:2603`, `2611-2619`).
- **Título da decoração**: `ordens_servico.decoracao_resumo` e `os_producao.titulo`.
- **Valor de entrega**: digitado na cotação de decoração (`decoracao.js:285`) e calculado por tabela na OS (`operacoes.js:1034-1067`). São duas regras para o mesmo frete.
- **Capacidade do cilindro**: `rotas_paradas.capacidade_solicitada` e `cilindro_operacoes.capacidade_solicitada`.

---

## 7. Estoque de materiais (balões e insumos)

- **Não existe saldo local de balões ou insumos.** `decor_insumos` só tem custo (`esquema.js:357-369`); `catalogo_produtos` não tem coluna de quantidade.
- **Disponibilidade = flag manual** `esgotado` (`catalogo.js:959-970`, permissão `catalogo_esgotado`/`operacoes`). Ela bloqueia o item na seleção (`1529`, `1549`) mas **não bloqueia** abrir OS com SKU esgotado via `decoracao_codigo`.
- **"Estoque do Gestor" é texto congelado**: o script `scripts/alimentar_gestor_play.mjs:129-142` gravou no `obs` do produto "Estoque Gestor: N un · Loc.: X" a partir de CSV, na hora de gerar os dados semente. Não é atualizado e não é tabela.
- **Reserva, baixa e perda**: nenhuma para balões. Separação concluída (`avancarEtapaProducao`) não debita nada. Perda existe só como % no custo da cotação (`regras.js:277`, `292`).
- **`gestor_itens` e `estoque_baixas` não existem** (item 0). Não há fila para Olist nem para o Gestor.
- **O que existe de estoque** é só de **cilindro e gás**: estado 3D de cada cilindro, `gas_m3` medido por manômetro, reserva de cilindro (`situacao_com='reservado'`, `operacoes.js:1482-1484`; `atualizarParada` em rota, `1533-1535`), consumo em `uso_interno`, recarga de fornecedor (`operacoes.js:2438-2477`) e balanço de gás (`inteligencia.js:~874-913`).

---

## 8. Idempotência e clique duplo

| Ação | Proteção | Problema |
|---|---|---|
| `abrirOSUnificada` | Consulta (cliente + pedido) antes de gravar (`catalogo.js:2020-2026`) | Consulta e gravação separadas, sem índice único → 2 cliques simultâneos podem criar 2 OS. Gravação em 4-6 passos sem transação (`2094-2218`): se falhar no meio, sobra OS/parada sem produção, e a trava passa a **impedir** a nova tentativa ("já gerou a OS-xxxxx"). O front não manda chave de idempotência; no segundo caminho do front (`pagina.html:~9983`, `confirmarEfetivarProducao`) não encontrei trava de botão no trecho lido (o primeiro usa `w.salvando`). |
| `criarParada` | Mesma consulta + trava por cilindro (`operacoes.js:1403-1429`) | Mesma corrida; desligável por `_permitir_mesmo_pedido_lote` no corpo. |
| `registrarOperacao` | `idempotency_key UNIQUE` (`esquema.js:158`), checada no início (`operacoes.js:114-118`) | A chave só é gravada no fim (`254`, `398` etc.), depois de mudar o cilindro e criar a OS; se falhar, sobra OS órfã. O front gera chave nova por clique (`pagina.html:812 uuidIdem = Date.now()+random`), então **não protege contra clique duplo** (o que protege na entrega é o `UPDATE ... WHERE localizacao IN (...)` com `changes !== 1`, `operacoes.js:216-223`). |
| `registrarOperacaoLote` | Chaves derivadas de `OP-<timestamp>` (`2206`, `2318`, `2340`) | Nova a cada chamada; OS "concluída" criada antes de processar os itens (`2286`); falha no meio deixa lote parcial. |
| `concluirParada` | Chave fixa `parada-<id>` (`1631`) + retorno se já concluída (`1594`) | **Boa** — padrão a copiar. |
| Cotação de Decoração | Nenhuma | Código `ORC-` por `MAX(id)+1` (`decoracao.js:76-80`): concorrência gera colisão no UNIQUE → erro 500 genérico; clique duplo sequencial cria 2 rascunhos. Edição apaga e regrava itens fora de transação (`decoracao.js:318`, `341-352`). |
| Seleção do Catálogo | Nenhuma | Clique duplo cria 2 `ORC-`. Código via `TMP-` + UPDATE (`1586-1603`), dois passos. |
| `criarOS` | — | INSERT com número `TMP-...` e depois UPDATE (`os.js:40-55`); se o segundo passo falhar, a OS fica com número temporário. |
| Aprovação pública do orçamento | Nenhuma | Pode ser chamada várias vezes, sobrescreve `aprovado_em`; aprova orçamento vencido, `perdida` ou `rascunho` (`decoracao.js:515-528`). |
| Entrada de fornecedor | Nenhuma por nota | A mesma NF pode ser lançada duas vezes (`operacoes.js:2438-2477`). |

---

## Top 10 problemas (por prioridade)

1. **Não existe Pedido nem valor de venda.** Nenhuma tabela de pedido/itens/total; `receita` nunca gravada; OS sem valor (`esquema.js:175`, `operacoes.js:1452-1465`, `catalogo.js:2173-2185`). Sem isso não há faturamento, margem real nem conversão confiável.
2. **Bug em produção: gás + decoração com retirada na loja e cilindro escolhido falha** — chamada com assinatura errada de `registrarOperacaoLote` (`catalogo.js:2121-2128` × `operacoes.js:2198-2205`).
3. **Dois sistemas de orçamento com códigos `ORC-` que colidem**; a Cotação de Decoração aprovada não vira OS e, se digitada, puxa a seleção errada (`decoracao.js:76-80`, `catalogo.js:1602`, `1777-1778`).
4. **Preço final sem governança**: `valor_manual`/`desconto` sem limite nem aprovação, mesmo abaixo do custo; edição após aprovação do cliente; estoque altera overrides e preço de tabela (`regras.js:325-328`, `decoracao.js:300-302`, `catalogo.js:972-975`, `1367-1370`).
5. **Uma venda = uma OS = um cilindro + uma decoração**: mistos com vários itens ficam impossíveis ou bloqueados pela trava do `pedido_gestor` (`catalogo.js:2020-2026`, `operacoes.js:1452-1465`, `esquema.js:770`).
6. **Sequência da produção burlável**: Kanban pula etapas; só a função `montagem` é travada; a parada sai de `aguardando_producao` por `atualizarParada` e pode ser concluída sem produção (`catalogo.js:2476-2513`, `2524`; `operacoes.js:1502`, `1593`).
7. **`pedido_gestor` (texto livre) é a chave de tudo**: obrigatório até em decoração de balcão, trava duplicidade por texto e pode ser desligada pelo corpo HTTP (`catalogo.js:2003-2004`; `operacoes.js:1421`).
8. **Sem estoque de balões/insumos**: só a flag manual `esgotado` e um texto congelado do Gestor; nada de reserva, baixa ou perda; `gestor_itens`/`estoque_baixas` não existem.
9. **Escritas em vários passos sem transação e sem idempotência real** em OS unificada, cotação, seleção e lote (item 8), gerando registros órfãos e bloqueando a nova tentativa.
10. **Três fontes de preço/custo e duas Centrais "do dia"**: `pricing_itens` × `decor_insumos` × `preco_tabela`; preço de gás em `cilindro_tipos` não usado; `centralHoje` sem produção/vendas e `filaDoDia` paralelo (`esquema.js:357`, `428`; `os.js:558`; `inteligencia.js:1049`). Também há código morto que referencia tabelas inexistentes (`cilindros.js:233-276`, `contratos.js:542`, `regras.js:221`, `436`).

---

## O que já existe e deve ser aproveitado

- **Motor de Pricing** (`pricing_itens` + overrides + reajuste em lote por % ou margem, com simulação, arredondamento comercial e auditoria antes/depois — `catalogo.js:240-704`). É a melhor base para ser a fonte única de preço de balões.
- **Cálculo de preço no servidor da Seleção do Catálogo** (`catalogo.js:1478-1615`), que ignora o preço enviado pelo cliente — modelo para o item de pedido.
- **Receitas dos modelos DEC-xxx** (`calcularModelo`, `catalogo.js:1190-1282`) que já explodem a decoração em itens de separação com SKU, foto e modo ar/gás — base para baixa de estoque e lista de separação.
- **Esteira `os_producao`** com três etapas, pendência ao vendedor, trava do Wagner e liberação automática para expedição (`catalogo.js:2234-2626`).
- **Expedição** (`rotas_paradas`, modalidades, tabela de frete `calcularTaxaEntregaPlay`, roteirizador `otimizarRotaParadas`, foto comprovante, `concluirParada` idempotente — `operacoes.js:1034-1660`).
- **Patrimônio de cilindros**: estado 3D, reserva, contrato assinado obrigatório, manômetro, `idempotency_key UNIQUE`, estorno auditável (`operacoes.js:108-848`, `849-986`).
- **Motor de custo da decoração** (`calcularCotacaoDecoracao` + semáforo de margem, `regras.js:260-349`) e a **ocultação de custos para quem não é gestão** (`index.js:161-167`, `337-366`; `decoracao.js:37-74`) — servem como regra de aprovação de desconto quando houver pedido.
- **Páginas públicas com token** (orçamento, vitrine, contrato) e aprovação com nome/IP (`decoracao.js:398-528`, `catalogo.js:1873`).
- **`centralHoje`** como "fila por dono" em 3 níveis (`os.js:558-985`) — estrutura pronta para receber itens de produção, orçamento e pedido.
- **Auditoria** `registrar(...)` com antes/depois em todas as ações.
