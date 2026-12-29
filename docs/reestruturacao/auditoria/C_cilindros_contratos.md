# Auditoria C — Cilindros, Gás, Contratos/Comodatos, Diárias, Inteligência e Documentação × Código

Repositório: `/home/claude/play-os`, ramo `reestruturacao/v6` (commit `626887f`, cópia do Worker publicado em 27/12/2026). Esquema `VERSAO = '37'` (`src/esquema.js:4`).
Escopo: só leitura. Nenhum arquivo do repositório foi alterado e o banco de produção não foi consultado. Por isso, **os valores salvos hoje em produção (diária, `bar_cheio`, usuários com perfil gestão) não foram verificados**: o relatório diz o que o código faz e quais são os padrões dele.
Testes locais (`node --test teste/*.test.mjs`): 97 testes, **92 passam e 5 falham** (catálogo/frontend: testes 13, 49, 52, 64 e 73). Nenhuma falha é de cilindro, diária ou contrato.

---

## 1. Modelo de dados

### 1.1 Cilindro: dois modelos de estado convivendo

A tabela `cilindros` (`src/esquema.js:75-104`) tem os dois modelos:

| Modelo | Colunas | Valores |
|---|---|---|
| **Legado (2D)** | `local` (CHECK `loja, cliente, manutencao, conferir, baixado`) + `gas` (CHECK `cheio, parcial, vazio`) | `esquema.js:82-83` |
| **Novo (3D)** | `localizacao` × `condicao_op` × `situacao_com` (todas NOT NULL com default) | `esquema.js:85-87`; domínios em `regras_cilindros.js:9-41` |
| Gás numérico | `gas_m3` (REAL, pode ser NULL) + `gas_aferido_em` | `esquema.js:84`, `:670` |

**Qual é a fonte de verdade:** `derivarEstado3D()` (`regras_cilindros.js:159-182`) usa o 3D sempre que as três colunas estão preenchidas. Como elas são NOT NULL com default, o legado só entra como fallback teórico. Na prática o **3D é a fonte de verdade**, e o legado é espelhado por `paraCamposLegados()` (`regras_cilindros.js:146-157`).

**O espelho é imperfeito:**
- `paraCamposLegados` mapeia `em_transporte`, `no_fornecedor`, `em_conferencia` e `desconhecida` para `local='loja'`, e `extraviado` para `local='baixado'`. O legado mente para cilindro na rua, no fornecedor ou extraviado.
- Algumas operações atualizam só o 3D e não o legado: `atualizarParada` (`operacoes.js:1534, 1537, 1541, 1544`). Exemplo: um cilindro recolhido fica `localizacao='em_transporte'` com `local='cliente'`.
- Estornos gravam combinações como `local='loja'` + `localizacao='no_fornecedor'` (`operacoes.js:935`).

**Quem ainda lê o legado:**
- `Cil.listar` (`GET /api/cilindros`) filtra por `c.local` e `c.gas` (`cilindros.js:14-15`), e `Cil.enriquecer` usa `c.local === 'cliente'` (`cilindros.js:660`). É chamado pelo frontend (`pagina.html:10544`).
- `volumeCilindro()` (`regras.js:200-209`) usa `c.gas` e **devolve 50% da capacidade quando `gas_m3` é NULL**. É usado em `Cil.detalhe` (`cilindros.js:85`, campo `gas_m3_real`) e em `Cil.listar`.
- `derivarEstado3D` faz fallback para o legado (`regras_cilindros.js:163-181`).
- A migração de normalização (`esquema.js:917-919`) converte do legado para o 3D.

**Quem usa só o 3D:** `operacoes.js` (todas as operações), `inteligencia.js`, `os.js`, `clientes_custodia.js`, `contratos.js` (`arquivar`/`cancelar` olham `ci.localizacao`).

**Código morto que opera só no modelo legado** (`cilindros.js`, sem rota em `index.js:199-204`): `entregar` (233), `devolver` (278), `devolverLote` (296), `trocar` (313), `desfazerDevolucao` (330), `encher` (340, que marca o cilindro "cheio" **sem origem**), `encherLote` (353), `casco` (368), `conferir` (385), `mudarLocal` (417), `diariasALancar` (452), `lancarDiarias` (462). `entregar` ainda consulta tabelas inexistentes (`pedido_cilindros`, `pedidos`, `cilindros.js:244`) e a coluna `comodatos.pedido_olist`, que não existe no esquema (`cilindros.js:252`). Hoje esse código não roda, mas é uma armadilha: se for religado, viola as regras de gás.

### 1.2 Operações e histórico

- **`cilindro_operacoes`** (`esquema.js:156-182` + `addCols` `:724-731`) é o livro de operações. Campos: tipo, status, cilindros de saída/retorno/origem/destino, `volume_antes/depois/transferido`, `perda_m3`, `tipo_medicao`, `preco_m3`, `nota`, `fornecedor`, `pedido_gestor`, `os_id`, `estorno_de`, `idempotency_key`. Um estorno não apaga nada: marca a operação como `cancelado` e cria uma nova do tipo `estorno` (`operacoes.js:849-866`).
  - **A leitura bruta do manômetro (bar) não é gravada.** Só o m³ calculado fica salvo. Se `bar_cheio` mudar depois, não dá para recalcular o passado.
  - Na **troca**, o INSERT não grava `tipo_medicao` (`operacoes.js:397-404`), e a coluna fica com o default `'nominal'` mesmo quando a medição foi pelo manômetro ou não foi feita.
- **`movimentos`** (`esquema.js:140-154`) é **imutável por trigger** (`esquema.js:798-799`), o que é bom. As colunas `gas_m3_antes/gas_m3_depois` (`esquema.js:803-805`) **nunca são preenchidas** por `movSql` (`operacoes.js:44-48`).
- `auditoria` registra antes, depois e motivo (`acesso.js registrar`).

### 1.3 Comodatos × contratos × contrato_cilindros: há sobreposição

| Tabela | Papel real | Onde nasce |
|---|---|---|
| `comodatos` (`esquema.js:106-129` + `addCols :678-691`) | **Unidade de cobrança por cilindro.** Guarda o prazo (`entregue_em + dias_livres + prorrogacao_dias`), uma **cópia (snapshot) da `diaria`**, a conta corrente da diária, o termo e o regime | `operacoes.js:211` (entrega), `:363` (troca) |
| `contratos` (`esquema.js:261-305`) | Documento assinado (texto, hash, IP, aceite de entrega técnica) e prazo **próprio** em `data_devolucao`, com `diaria_atraso` **própria** | `Ctr.criar` (`contratos.js:395`), `Ctr.criarDoComodato` (`:511`) |
| `contrato_cilindros` (`esquema.js:309-318`) | Vínculo N:N contrato↔cilindro (ativo/devolvido/substituído) | `operacoes.js:228, 383-384`; `contratos.js:487` |
| `cilindros.contrato_ativo_id` | Ponteiro desnormalizado para o contrato | várias |
| `contratos.comodato_id` / `contratos.cilindro_id` | Vínculo 1:1 legado de contrato com comodato e cilindro | `contratos.js:477` |

Problemas da sobreposição:
- **Dois prazos e duas diárias.** A cobrança usa `comodatos` (`regras.js:78-132`). Mas `contratos.enriquecer` calcula atraso e "multa estimada" com `contratos.data_devolucao × diaria_atraso` (`contratos.js:218-247`). `clientes_custodia.js:41, 56, 168` e `inteligencia.js:309, 486` (`utilizacaoAtivos`) marcam "vencido" pela data do **contrato**. Com contrato-mãe (365 dias, `contratos.js:37-46`), esses indicadores nunca mostram vencido, embora a regra seja prazo por cilindro (REGRAS §3).
- **Três formas de vínculo** (`comodato_id`, `contrato_cilindros`, `contrato_ativo_id`). `renovar` precisa varrer as três (`contratos.js:636-651`).
- **Duas assinaturas.** O caminho atual é `/contrato/:token` (`Ctr.aceitarPublico`, que exige aceite de entrega técnica, `contratos.js:912`). O caminho legado `/t/:token` (`index.js:127-132` → `Cil.aceitarTermo`, `cilindros.js:636-649`) **assina o contrato sem o aceite "recebi a entrega técnica"** e sem hash, e mesmo assim deixa o contrato `ativo` (`cilindros.js:645`).

### 1.4 Diárias

- Parâmetro global `parametros.diaria`, padrão **`'30'`** (`esquema.js:602`), editável só em **Configurações** (`index.js:442-464`, `salvarParametros`; UI em `pagina.html:7272`). **Não existe campo de diária na tela de Pricing**: `salvarParametrosPricing` aceita só `custo_m3` e `custo_insumo_balao` (`catalogo.js:555-576`).
- `comodatos.diaria` guarda uma cópia do parâmetro no momento da entrega ou troca (`operacoes.js:208, 359`). Mudar o parâmetro **não afeta comodatos já abertos**.
- `contratos.diaria_atraso` tem DEFAULT **100** (`esquema.js:285`), mas o default nunca é usado, porque `Ctr.criar` sempre grava o valor explícito (`contratos.js:437`):
  - tipo `cilindro` usa `p.diaria`;
  - tipos `contrato_mae`, `locacao_cilindro` e `custodia` usam o **preset fixo de R$ 30** (`contratos.js:28, 40, 51, 62`), e não o parâmetro.
- Conta corrente: `contaCorrenteDiaria` (`regras.js:106-132`), extrato em `diarias_lancamentos` (`esquema.js:706-722`), ações em `atualizarDiaria` (`cilindros.js:557-617`).
- Fallbacks de R$ 30 fixos no código: `cilindros.js:510, 526`; `operacoes.js:208, 233, 359`; `index.js:373`; `contratos.js:437`; `pagina.html:1920, 7272`.

### 1.5 Prorrogação: `prorrogacoes` × `prorrogacao_pedidos`

- `prorrogacoes` (`esquema.js:131-138`) é o **log das extensões aplicadas** a um comodato.
- `prorrogacao_pedidos` (`esquema.js:896-913`) é o **fluxo de pedido e aprovação**: pendente, aprovado ou recusado.
- Há três caminhos para aplicar uma extensão:
  1. `Cil.prorrogar` (`cilindros.js:433-450`): soma ao comodato e depois copia o prazo para o contrato.
  2. `Ctr.renovar` (`contratos.js:596-665`): soma ao contrato e depois aplica `diasAdd` a todos os comodatos ligados.
  3. `decidirPedidoProrrogacao` (`contratos.js:1185-1215`): se o pedido tem contrato, chama `renovar`; se não, soma ao comodato.
  - Esses caminhos **calculam o novo prazo de formas diferentes** (ver o bug na §2.3).

### 1.6 Inventário de cilindros

- `inventario_sessoes` e `inventario_itens` (`esquema.js:230-259` + `addCols :856-881`) têm os tipos `completo`, `ciclico` e `abertura`. A abertura é só para a gestão (`operacoes.js:1698-1701`).
- O sorteio cíclico pega cerca de 1/22 da frota, no mínimo 5, priorizando os cilindros há mais tempo sem contagem (`operacoes.js:1717-1748`).
- Na bipagem, **o bar é opcional** (`operacoes.js:1764-1771`). Sem bar, o item herda a condição registrada e não é medido. `saldo_gas_medido_m3` soma só os itens medidos (`operacoes.js:2001-2014`), então um cilindro não medido entra no saldo como se tivesse 0.
- Quem contou não aprova a própria divergência (`operacoes.js:1939-1942`, para quem não é gestão).
- A aprovação gera `ajuste_inventario` ou `extravio` (`operacoes.js:1944-1985`). O `ajuste_inventario` grava a operação **sem `volume_antes` e `volume_depois`** (`operacoes.js:759`). Por isso `balancoGas.ajustesM3` (`inteligencia.js:939-941`) é **sempre 0**. Além disso, o ajuste estima 50% do volume para um parcial sem m³ informado (`calcVolumeRef`, `operacoes.js:37-42, 744-746`).

### 1.7 cilindros_provisorios

- Tabela criada em `esquema.js:806-829`. Guarda o cilindro devolvido sem identificação, com `gas_situacao` (`vazio`, `residual`, `cheio` ou `nao_aferido`) e `gas_m3_aferido`.
- A regularização (`operacoes.js:2097-2195`) pode:
  - `vincular` a um cilindro existente: gera um `recebimento` e, sem bar, **inventa o bar equivalente usando `bar_cheio || 200`** (`operacoes.js:2120`);
  - criar `novo_patrimonio` ou `terceiro` (só gestão): **insere o cilindro direto, inclusive "cheio", sem operação de gás** (`operacoes.js:2157-2170`), o que fica fora do balanço;
  - marcar `divergencia`.
- Os provisórios aparecem só na coluna "Aguardando identificação" da Gestão à Vista (`regras_cilindros.js:615-625`).

### 1.8 Gás residual: como é registrado

- **Devolução, retirada, troca, recebimento e retorno do fornecedor** exigem o bar ou `nao_aferido:true` com motivo de pelo menos 4 caracteres (`lerManometro`, `operacoes.js:60-73`). O m³ é `capacidade × bar ÷ bar_cheio` (`regras.js:70-76`). Se o `bar_cheio` do tamanho não estiver configurado, a operação dá erro 400 (`operacoes.js:51-56`).
- **Diferenciação dos 4 estados:**

| Estado pedido pelo dono | Como fica no banco | Diferenciável? |
|---|---|---|
| Zero medido | `gas_m3=0`, `condicao_op='vazio'`, `gas_aferido_em` preenchido | Parcialmente |
| Não medido | `gas_m3=NULL`, **`condicao_op='parcial'`** (`condicaoPorVolume(null)`, `operacoes.js:77`); na op, `tipo_medicao='nao_aferido'`, exceto na troca | Sim no cilindro (`gas_m3 IS NULL`), não na troca |
| Residual medido | `gas_m3>0`, `condicao_op='parcial'` | Sim |
| Disponível (cheio) | `condicao_op='cheio'`, `gas_m3≈capacidade` | Sim |

- **Problemas:**
  - "Não medido" vira `condicao_op='parcial'`: o rótulo diz "Com gás residual" (`regras_cilindros.js:55`) sem que haja gás medido.
  - Vazio por default **sem medição** fica indistinguível do zero medido. `aferirGasCilindro` (`regras_cilindros.js:445-448`) devolve 0 m³ "aferido" para qualquer `vazio` na Play, sem olhar `gas_aferido_em`. O cadastro também nasce `vazio` com `gas_m3=0` (`cilindros.js:117, 128`). Isso viola "Não existe vazio por padrão" (REGRAS §4) e o princípio 2 do GESTAO.
  - Estimativas de 50% ainda existem: cadastro parcial sem bar (`cilindros.js:136`), `calcVolumeRef` em entrega, ajuste e uso interno (`operacoes.js:37-42, 251, 776`) e `volumeCilindro` (`regras.js:208`).
  - **Encerrar uso interno** recebe o restante **em m³, não em bar**, e assume **vazio = 0 por padrão** quando nada é informado (`operacoes.js:819-822`).
  - O motorista que recolhe na rua grava `condicao_op='parcial'` e `gas_m3=NULL` como "em transporte" (`operacoes.js:444-448`). Isso está correto (o motorista não mede), mas o estado "parcial" é falso.
- O fato de negócio "o funcionário informa só o residual medido" está implementado como **leitura em bar**, e não em m³. Isso depende de `bar_cheio`, que ainda está **PENDENTE** (REGRAS §4), e a UI de capacidade preenche **200 bar** por padrão (`pagina.html:7345`, também `:1638, 1644, 7264`).

---

## 2. Fatos de negócio × código

| Fato | Situação | Onde |
|---|---|---|
| Capacidades 0,5 / 1,0 / 1,5 / 2,2 / 2,8 / 5,3 / 7,8 | ✅ Semente correta (K50 "Kit 50", G, PC, PP, Q, R, T) | `esquema.js:619-627` (INSERT OR IGNORE). A gestão pode editar o m³ em `salvarCapacidade` (`cilindros.js:209-231`). **Bug:** editar pela UI apaga `preco_final` e `preco_especial`, porque o formulário não manda esses campos e o UPSERT grava `excluded.preco_*` sem COALESCE (`cilindros.js:225-226`, formulário em `pagina.html:7341-7346`) |
| **Diária R$ 100/dia após 5 dias livres** (28/12) | ❌ **Divergente.** O padrão no código é **R$ 30** (`esquema.js:602`). O teste exige R$ 30 (`teste/regras_negocio.test.mjs:97`), e REGRAS §3 e o histórico dizem R$ 30. O valor salvo em produção não foi verificado | Ver §1.4 |
| Diária editável **num campo do Pricing** | ❌ Ela fica em Configurações (`pagina.html:7272`, `index.js:443`). O Pricing não tem esse campo (`catalogo.js:555-576`) | — |
| 5 dias livres após a entrega | ✅ `prazoComodato = entregue_em + dias_livres + prorrogação` (`regras.js:57-59`); `dias_livres='5'` (`esquema.js:601`). Na entrega, operador comum pode mandar outro `b.dias_livres` (`operacoes.js:180, 342`): não há trava de gestão, ao contrário do código morto `cilindros.js:250`, que exigia gestão | ⚠️ furo de alçada |
| Sem caução | ✅ O comodato não tem caução; os presets de cilindro usam `valor_caucao: 0` (`contratos.js:30`) | — |
| Prazo no fim de semana passa para segunda | ✅ `ajustarFimDeSemana` (`regras.js:61-67`), aplicado em `prazoComodato` e `renovar` (`contratos.js:604`). ❌ Locação de cilindro e custódia **não ajustam** (`somarDias`, `contratos.js:430`). ❌ **Bug de prorrogação**, ver §2.3 | — |
| Só a gestão aprova prorrogação | ✅ No servidor: `Cil.prorrogar` (`cilindros.js:434`), `Ctr.renovar` (`contratos.js:597`) e `decidirPedidoProrrogacao` (`contratos.js:1186`) exigem `u.gestao`. ⚠️ "Gestão" é qualquer usuário com perfil gestão ou função admin/gestao (`acesso.js:85-86, 170`), e não só o dono | — |
| Só a gestão abona | ✅ `atualizarDiaria` com acao `abonar` exige gestão e motivo de pelo menos 4 caracteres (`cilindros.js:565-571`). ❌ **Abono disfarçado:** qualquer usuário com permissão `clientes` ou `contratos` (estoque, vendas, comercial, coordenação, financeiro) registra **"pago"** com valor livre, **sem nº do pedido obrigatório e sem teto** (`cilindros.js:593-616`). Com isso o saldo zera sem dinheiro entrar | — |
| Coordenação cobra e coordena | ✅ A permissão `cobranca_diarias` (`acesso.js:52, 68`) marca "cobrado" e pede prorrogação (`contratos.js:1129`) | — |
| Nota fiscal não trava mais o pedido (16/12) | ✅ Não há trava de NF em pedido, OS ou saída. A trava que existe é o **nº do pedido no Gestor** (`operacoes.js:147, 272, 1380`). A NF continua **obrigatória na entrada do fornecedor** (`operacoes.js:625-626`, `2439-2440`). Confirmar com o dono se a decisão de 16/12 também vale para essa entrada | — |
| Gás que sobra fica com a Play, sem crédito | ✅ Não existe crédito ao cliente em nenhum ponto. O residual só alimenta o balanço (`inteligencia.js:918-925`) | — |
| Custo do hélio R$ 165/m³ | ✅ `custo_m3='165'` (`esquema.js:603`), editável no Pricing (`catalogo.js:561-565`). ⚠️ O balanço chama de "custo real" (`inteligencia.js:993`) uma média do próprio parâmetro, porque `preco_m3` vem do parâmetro (`operacoes.js:627`). Não é o valor da nota | — |
| Duas tabelas, Final e Especial | ⚠️ Existem `cilindro_tipos.preco_final` e `preco_especial` (`esquema.js:70-71`) e `clientes.tabela` com default `'final'` (`esquema.js:57`). **A saída não grava a tabela usada nem o valor cobrado** (`cilindro_operacoes.receita` nunca é preenchida). O GESTAO fala em três tabelas (Final, Especial e Contrato) | `GESTAO.md` nível 6 |
| Vendedora vende a capacidade; o estoque escolhe o cilindro | ❌ **Parcial.** `criarParada` aceita `cilindro_entrega` de quem tem `logistica_solicitar` (vendas e coordenação, `operacoes.js:1374, 1385`), reserva o cilindro físico (`:1482-1484`) e, **se a capacidade não vier, copia o tipo do cilindro** (`:1462`). Não há checagem de que o cilindro escolhido depois tem a capacidade vendida, nem na troca de cilindro (`atualizarParada`, `operacoes.js:1513`) nem na conclusão. Na entrega de balcão, `capacidade_solicitada` vale `b.capacidade_solicitada || cil.tipo` (`:259`) | — |
| Residual: o funcionário informa só o residual medido; diferenciar zero, não medido, residual e disponível | ⚠️ Ver §1.8. A leitura é em bar (não em m³); zero medido e vazio padrão se confundem; não medido vira "parcial" | — |

### 2.1 Valor da diária hoje no código e onde é configurado
- Padrão em banco novo: **R$ 30** (`esquema.js:602`). A migração não sobrescreve um valor já salvo (`INSERT OR IGNORE`, `esquema.js:942-944`; teste em `regras_negocio.test.mjs:200-206`).
- Edição: Configurações → `POST /api/parametros` (só gestão, `index.js:339, 446-464`). **Não fica no Pricing.**
- Cobrança efetiva: o valor de `comodatos.diaria`, copiado no momento de cada entrega ou troca (`operacoes.js:208, 359`). Comodatos abertos antes de uma mudança para R$ 100 continuam com o valor antigo.
- Contratos do tipo mãe, locação e custódia saem com **R$ 30 fixo** no texto (`contratos.js:437` + presets), mesmo depois de o parâmetro mudar.

### 2.2 Regra de fim de semana
`prazoComodato` → `ajustarFimDeSemana` (`regras.js:57-67`): sábado passa para segunda (+2) e domingo para segunda (+1). Feriado não é tratado.

### 2.3 BUG: prorrogação × fim de semana (reproduzido)
Quando o prazo original caiu num fim de semana (entregas de segunda ou terça), os dois caminhos de prorrogação divergem:
- **`Ctr.renovar` / pedido aprovado com contrato:** o novo prazo do contrato é a segunda ajustada + N dias, e o comodato recebe `diasAdd` somado à data **crua**. Simulação: entrega em 07/12, prazo em 14/12 (segunda). Com +1 dia, **o contrato diz 15/12 e o comodato cobra a partir de 14/12**; com +2, o contrato diz 16/12 e o comodato 14/12. O cliente paga diária dentro do prazo que o contrato garante.
- **`Cil.prorrogar` (direto):** +1 ou +2 dias a partir da mesma entrega **não estende nada** (prazo bruto + 1 = domingo, que vira a mesma segunda).
- Arquivos: `contratos.js:604, 608, 646-651`; `cilindros.js:440-445`; `regras.js:57-59`.

### 2.4 Outras alçadas verificadas no servidor
- Data passada só para a gestão (`operacoes.js:136-139`) ✅.
- Encerrar contrato com cilindro no cliente só para a gestão, com motivo (`contratos.js:675-683`) ✅.
- Troca livre só a gestão libera (`operacoes.js:199-204, 350-355`; `clientes_custodia.js:243-246`) ✅.
- ❌ "Cilindro não fica na rua sem contrato assinado": **a gestão pode liberar a saída sem contrato** (`operacoes.js:187, 309`: `!u.gestao || b.exigir_assinatura`). Além disso, `buscarContratoAssinadoCliente` aceita **qualquer contrato assinado em aberto do cliente**, mesmo de outro cilindro e mesmo que não seja contrato-mãe (`contratos.js:877`).
- ❌ Rota legada `/t/:token` assina sem o aceite de entrega técnica (§1.3).

---

## 3. Indicadores de `inteligencia.js` e de onde vem o número

Legenda: **R** = calculado da operação real; **E** = estimativa ou fallback; **F** = fixo ou parâmetro; **S** = foto do estado atual do cadastro (não é histórico).

### `matrizCilindros` (`:19-152`)
| Indicador | Origem |
|---|---|
| Matriz por capacidade: total, cheios disponíveis, vazios, nos clientes, em transporte, no fornecedor, em manutenção, extraviados, bloqueados, parciais (`regras_cilindros.js:234-316`) | S |
| m³ da frota (capacidade nominal) | F (capacidade × quantidade) |
| m³ disponível | S/E: usa `gas_m3`, **ou a capacidade cheia se `gas_m3` for NULL** (`regras_cilindros.js:284`) |
| m³ em clientes | F (nominal, não é medido) |
| Dias de atraso por cilindro | R (pelo comodato; sem comodato, cai na data do contrato, `:57`) |
| Kanban da Gestão à Vista: m³ nominal × m³ aferido × sem aferição (`regras_cilindros.js:540-633`) | S. "Aferido" conta vazio como 0 medido (§1.8) |

### `calcularAvisosRecolhimento` (`:188-263`)
Atrasado, vence hoje, vence em até 3 dias, parado há 30 dias ou mais: **R** pelo prazo do comodato, ou pela data do contrato quando não há comodato.

### `utilizacaoAtivos` (`:266-541`)
| Indicador | Origem |
|---|---|
| Ciclos por cilindro, % de utilização, dias na Play/cliente/manutenção (`regras_cilindros.js:319-397`) | R, mas **truncado**: só as últimas 5.000 operações e 8.000 movimentos (`:282-283`) |
| Tempo médio de retorno | R, mas usa `devolvido_em` e não `recolhido_em`, e inclui todos os comodatos (`:285`) |
| Ritmo 30 dias (entregas, trocas, devoluções, manutenções, saldo de fluxo) | R |
| Gás entregue no período | R/E: `volume_antes`, **ou a capacidade cheia** (`:350`) |
| Retornos: vazios, com gás, sem aferição, m³ retornado | R (troca não medida conta como "sem aferição") |
| Consumo estimado dos clientes | E (entregue − retornado, `:392`) |
| Enchimentos: transferido, perda, custo da perda | R; custo = perda × **F** (`custo_m3`) |
| Uso interno: gás consumido | R, mas com **contagem dupla** (ver abaixo) |
| Concentração por cliente (alto giro / parado) | S + R (90 dias) |
| Pressão por capacidade (crítico, alto giro, ocioso) | S, com limiares fixos de 65% e 30% (`:469-473`) |
| Riscos: sem assinatura na rua, taxa de assinatura, contratos vencidos, inspeções | S. "Vencido" usa a **data do contrato**, e com contrato-mãe nunca vence (`:309, 486`) |
| Parados 30/60/90/180 dias | R/S |

**Contagem dupla no uso interno:** ao encerrar, a operação inicial `uso_interno` muda para `concluido` (`operacoes.js:832`) sem `volume_transferido` nem `volume_depois`. Os indicadores calculam então `max(0, volume_antes − 0)` = **todo o gás inicial**, além do consumo da operação de encerramento (`inteligencia.js:366-370` e `:927-931`). O uso interno fica superestimado no balanço e no indicador.

### `visaoGeral` (`:544-645`)
Combina os anteriores. Além disso: esteira aberta, entregas atrasadas (R, pela data programada), comodatos vencidos no cliente (R), diárias a cobrar em quantidade e R$ (R, conta corrente), contratos sem assinatura (S), divergências de inventário (R).

### `relatorioExcecoes` (`:753-858`, só gestão)
| Indicador | Origem |
|---|---|
| Inventários e itens editados ou excluídos | R |
| Devoluções não medidas | R por `tipo_medicao='nao_aferido'`. **Trocas não medidas escapam**, porque gravam `'nominal'` (§1.2) |
| Estornos, acessos negados, alterações sensíveis | R |
| Perda de enchimento em m³ e R$ | R × **F** |

### `balancoGas` (`:861-1037`)
| Indicador | Origem |
|---|---|
| Entradas do fornecedor (m³) | R (manômetro) |
| "Valor das notas" e "custo real do m³" | **F disfarçado de R**: m³ × `preco_m3`, e `preco_m3` vem do parâmetro (`operacoes.js:627`); não existe campo de valor da nota |
| Entregue a clientes | R/E: capacidade cheia se `volume_antes` for NULL (`:915`) |
| Residual retornado | R (só os medidos) |
| Uso interno | R, com a contagem dupla acima |
| Perda de enchimento (m³ e %) | R |
| Ajustes de inventário | **Sempre 0** (§1.6) |
| Saldo inicial | R se houver inventário de abertura ou completo com gás medido; senão **E** (= medido − líquido, `:984`), o que faz a diferença ser tautológica (≈0) |
| Saldo "medido" | **S**: soma `cilindros.gas_m3` na Play (`:944-948`). É o estado do sistema, não uma medição física, e ignora cilindros em transporte ou no fornecedor |
| Diferença, perda total %, alerta | Derivados. A meta de 2% é **F** no código (`:994`) |
| Devoluções medidas % | R |
| Fora do balanço (o gás "aparece" sem lançamento) | Cadastro cheio (`cilindros.js:129`), provisório novo patrimônio (`operacoes.js:2157`), `recebimento` de extraviado com bar, ajuste de inventário |

### `filaDoDia` (`:1049-1228`)
Regras zero:
| Regra zero | Origem |
|---|---|
| Entregas atrasadas | R (data programada) |
| "Saídas sem contrato assinado" | **S**: só cilindros que estão na rua agora. Não é o histórico de saídas que REGRAS §6 pede |
| "Devoluções sem manômetro" | **S**: qualquer cilindro na Play ou em transporte com `gas_m3` NULL. Não são as devoluções do dia |
| Divergências de inventário | R |

Filas por pessoa (R/S): Álvaro (a medir, testes, estoque por tamanho), Wagner (paradas e retiradas vencidas, que incluem as que **vencem hoje**, `:1172`), Alzira (diárias, contratos sem assinatura, pedidos de prorrogação), vendedoras (vence hoje ou amanhã; devolveram há até 15 dias sem cilindro), Jow (balanço de 7 dias e exceções).

**Indicadores do GESTAO.md que não existem:** custo real do m³ pela nota, margem do hélio, preço médio do T, desconto concedido, giro em R$, faltas ("Faltou"), dias de cobertura, ponto de pedido, previsão semanal, ciclo de recompra, diárias geradas × cobradas × pagas por semana, relatório semanal de exceções enviado aos sócios.

---

## 4. Inconsistências entre documentação e código

### REGRAS.md
1. **§3 e histórico dizem R$ 30**, mas a decisão de 28/12 é R$ 100. A doc, o padrão do código (`esquema.js:602`) e o teste (`regras_negocio.test.mjs:97`) estão desatualizados. Como REGRAS proíbe mexer no teste para passar, mudar o valor exige o registro da decisão + novo teste.
2. **§1 "Sem decoração"** e histórico de 07/12 "remover Orçamentos do menu", mas o código tem decoração completa (`decoracao.js`, `catalogo.js`, `os_producao`, OS mista) e Orçamentos na UI (`pagina.html:714, 6763`). O MELHORIA ciclo 3 reintroduziu o escopo B **sem registro de decisão no REGRAS**.
3. **§4 "Não existe marcar como cheio sem origem ou sem nota"** conflita com a decisão de 07/12 (cadastro na situação real, `cilindros.js:116`), com o provisório novo patrimônio (`operacoes.js:2165`) e com o ajuste de inventário, e o REGRAS não foi atualizado para registrar essas exceções.
4. **§4 "Todo cilindro que volta exige leitura em bar"**: o encerramento do uso interno usa m³ com default vazio (`operacoes.js:819-822`); o inventário aceita sem bar; o provisório inventa bar com 200.
5. **§4 `bar_cheio` PENDENTE**, mas a UI salva 200 bar por padrão (`pagina.html:7345`).
6. **§6 "Cilindro não fica na rua sem contrato assinado"**: a gestão pula a exigência (`operacoes.js:187`).
7. **§6 "O indicador conta todo cilindro que saiu sem assinatura, mesmo depois que voltou"**: o código conta só os que estão na rua agora (`inteligencia.js:1069`, `:310`).
8. **§6 PENDENTE reposição por tamanho**: segue R$ 2.500 por cilindro, R$ 500 por regulador e R$ 3.000 de total fixo (`contratos.js:528-534`).
9. **§3 "O texto do contrato usa sempre o valor do parâmetro"**: falso para contrato-mãe, locação e custódia (preset de R$ 30, `contratos.js:437`). O termo `/t/` usa `p.termo_texto`, cujos marcadores `{itens}`, `{data_retirada}`, `{telefone}` e `{endereco}` **ficam vazios** em `termoDados` (`cilindros.js:628-632`).
10. **§5 "Gestão (Jow) é o único"**: o código autoriza qualquer perfil gestão. Ver também o abono disfarçado de "pago" (§2).
11. **"Cada regra tem teste em `teste/regras_negocio.test.mjs`"**: 5 testes falham hoje (fora deste escopo).

### GESTAO.md
1. A tabela "No Play OS hoje" está desatualizada. O nível 2 está marcado como ❌, mas está implementado. O nível 3 diz "balanço de gás não", mas existe `balancoGas`. O nível 4 diz "fila por pessoa não", mas existe `filaDoDia`. O nível 6 diz "não existe R$", mas há diárias e custo.
2. Princípio 2, "Vazio é não lançado, não zero": violado em `aferirGasCilindro` (`regras_cilindros.js:445-448`) e no cadastro.
3. Princípio 4, "Estimativa leva [E]": só o saldo inicial avisa (`aviso_base`). Gás entregue com fallback cheio, consumo estimado e m³ disponível com fallback não levam a marca.
4. Nível 6, "Custo real = Σ R$ notas ÷ Σ m³": o código não guarda o valor da nota, e o "custo real" exibido é o parâmetro.
5. Nível 6 cita as tabelas "Final, Especial, Contrato", mas o dono decidiu **duas** (Final e Especial).
6. "Regra zero: devolução sem leitura no fim do dia = 0": o código mede o estoque atual, não o dia.

### MELHORIA_CONTINUA.md
1. O estado documentado é "Esquema v26/v27/v28, 69–75 testes", mas o código está em `VERSAO '37'` com 97 testes (92 passando). Os ciclos 4, 7 e 8 têm testes (`teste/melhoria_ciclo4/7/8.test.mjs`), mas **não têm registro no documento**.
2. O ciclo 1 diz que a "Ficha exibe gas_m3 real ou Não aferido", mas a API de detalhe ainda devolve `gas_m3_real` com o fallback de 50% (`cilindros.js:85` → `regras.js:208`).
3. O backlog do ciclo 4 promete "remoção de funções mortas em `src/cilindros.js`": elas continuam lá (§1.1).
4. O ciclo 2 diz "preservando 100% da precisão" com `LIMIT 5000/8000`: os ciclos de cilindros antigos ficam truncados.

### Erros de esquema que o código referencia
- `contratos.enviar` e `dispararWebhook` gravam `enviado_canal`, `envio_auto_status` e `envio_auto_erro` (`contratos.js:815, 850, 854, 859`). **Essas colunas não existem no esquema.** Num banco novo, `POST /api/contratos/:id/enviar` falha. Em produção depende de uma coluna legada (não verificado).
- `criarDaCotacao` usa as tabelas `cotacoes` e `fichas` (`contratos.js:543-545`), que não estão no esquema e não têm rota.

---

## 5. Tabelas legadas

Grep por `FROM|JOIN|INTO|UPDATE|CREATE TABLE <nome>` em `src/`, `scripts/` e `teste/`:

| Tabela | Uso no código |
|---|---|
| `frota`, `saidas`, `saida_itens`, `eventos`, `envases`, `recebimentos`, `remessas`, `renovacoes`, `lancamentos` | **Nenhum uso.** Os nomes só aparecem como palavras soltas: variável `saidas` em `operacoes.js:2205`, coluna `contratos.renovacoes`, `diarias_lancamentos`. Se existem no D1 de produção, são lixo morto |
| `pedidos`, `pedido_cilindros` | Só no código morto `cilindros.js:244` |
| `cotacoes`, `fichas` | Só no código morto `contratos.js:543-545` |

Recomendação: confirmar no D1 (só leitura) quais dessas tabelas existem e quantas linhas têm. Arquivar só depois de exportar.

---

## Top 10 problemas

1. **Diária divergente da decisão de 28/12.** O código, o REGRAS e o teste usam R$ 30. Contrato-mãe, locação e custódia têm R$ 30 fixo no texto. Comodatos abertos guardam o valor antigo. O campo fica em Configurações e não no Pricing (`esquema.js:602`, `contratos.js:28-62, 437`, `operacoes.js:208, 359`).
2. **Bug de prorrogação no fim de semana.** O contrato e o comodato divergem em até 2 dias: o cliente é cobrado dentro do prazo do contrato, e `Cil.prorrogar` de +1/+2 pode não estender nada (`contratos.js:604-651`, `cilindros.js:440`).
3. **Abono disfarçado.** Estoque, vendas e coordenação conseguem lançar "pago" de qualquer valor, sem pedido no Gestor, e zerar o saldo. A separação de funções fica furada (`cilindros.js:593-616`).
4. **Dois prazos e duas diárias** (comodato × contrato). Indicadores de custódia, riscos e contratos usam `contratos.data_devolucao`, e com contrato-mãe o cilindro nunca aparece vencido (`clientes_custodia.js:41`, `inteligencia.js:309, 486`, `contratos.js:218-247`).
5. **Gás não medido e vazio padrão se confundem com medição.** Não medido vira "parcial", vazio padrão conta como 0 aferido, e há estimativas de 50% e bar de 200 inventados (`operacoes.js:77`, `regras_cilindros.js:445`, `regras.js:208`, `operacoes.js:2120`, `cilindros.js:136`).
6. **Balanço de gás pouco confiável.** O "custo real" é o parâmetro; o saldo "medido" é o cadastro; ajustes valem sempre 0; o uso interno é contado em dobro; há entradas de gás fora do balanço (cadastro cheio, provisório, recebimento) (`inteligencia.js:861-1037`, `operacoes.js:759, 832`).
7. **Capacidade vendida × cilindro físico.** Vendas escolhe e reserva o cilindro na abertura da OS, não há validação de que o tipo bate com o vendido, e a capacidade é copiada do cilindro (`operacoes.js:1374-1385, 1462, 1513`).
8. **Saída sem contrato.** A gestão pula a exigência, e qualquer contrato assinado do cliente serve. A rota legada `/t/:token` assina sem o aceite de entrega técnica (`operacoes.js:187, 309`, `contratos.js:877`, `cilindros.js:636-649`).
9. **Dois modelos de estado.** O legado `local/gas` é espelhado de forma incompleta e ainda é lido por `GET /api/cilindros` e por `volumeCilindro`. Há cerca de 470 linhas de código morto legado em `cilindros.js`, com regras que contradizem o REGRAS (por exemplo, encher sem origem) (`cilindros.js:233-476`).
10. **Edição de capacidade apaga `preco_final` e `preco_especial`** (as tabelas Final e Especial) e salva 200 bar por padrão. A saída também não registra a tabela nem o valor cobrado (`cilindros.js:225-226`, `pagina.html:7341-7346`).

Menções adicionais: colunas inexistentes em `contratos.enviar` (`contratos.js:815`); bar bruto não é gravado nas operações; troca grava `tipo_medicao='nominal'` e escapa do relatório de exceções; `dias_livres` pode ser alterado na entrega por quem não é gestão (`operacoes.js:180`); indicadores truncados por LIMIT; "regras zero" calculadas como foto do estado e não do dia.

## O que já está bom e deve ser preservado

- **Função pura de prazo e conta corrente da diária** (`regras.js:57-132`), testada: 5 dias corridos, fim de semana passa para segunda, prazo termina em `recolhido_em`, extrato imutável em `diarias_lancamentos`, abono que perdoa só o saldo do dia.
- **Alçadas no servidor com auditoria de tentativas negadas** (`registrar('acesso_negado')`) para abono, prorrogação, data passada, troca livre, encerramento com cilindro no cliente, inventário de abertura e autoaprovação de inventário.
- **Fluxo pedido → aprovação de prorrogação** (`prorrogacao_pedidos`), em que a diária continua correndo enquanto o pedido está pendente.
- **Manômetro em bar com "não medi" justificado** (`lerManometro`), **enchimento só com cilindro de origem**, com perda calculada e bloqueio de perda negativa, e **trava contra "gás que aparece"** no recebimento (`operacoes.js:513-524, 555-615`).
- **Modelo 3D com `validarEstado3D`** e transições atômicas (`UPDATE ... WHERE localizacao IN (...)` + checagem de `changes`), idempotência por `idempotency_key`, e estorno que não apaga nada.
- **`movimentos` imutável por trigger** (`esquema.js:798-799`) e auditoria com antes, depois e motivo.
- **Nº do pedido no Gestor obrigatório** em entrega, troca e lote, sem trava de NF de venda.
- **Separação motorista × estoque:** o motorista recolhe e o cilindro volta "em transporte" até o estoque medir (`operacoes.js:434-448`).
- **Contrato eletrônico** com hash SHA-256, IP, user agent e aceite de entrega técnica (`contratos.js:904-986`); contrato-mãe com prazo por cilindro.
- **Capacidades oficiais corretas** na semente (`esquema.js:619-627`) e migrações aditivas que nunca sobrescrevem a diária salva.
- **Caça-cilindros, avisos de recolhimento e fila por pessoa** já calculados a partir da operação. A base para os ritos do GESTAO existe; falta corrigir as fontes.
