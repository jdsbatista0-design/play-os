# Regras do negócio — Play OS (Play Balão)

Este arquivo é a fonte de verdade do sistema. Toda mudança no Play OS precisa respeitar estas regras.

- Cada regra tem teste em `teste/regras_negocio.test.mjs`. **Não altere esses testes para fazê-los passar: altere o código.**
- Regra nova ou mudança de regra só com aprovação do Jow, registrada aqui com a data.
- Uma mudança por commit. Todos os testes (`npm test`) passando antes de publicar.
- Publicar primeiro num ramo de teste. O `main` (produção) só depois do Jow ver funcionando.
- Não mexer no visual sem pedido.

---

## 1. Escopo

- O Play OS cuida **só de cilindros e gás hélio**: receber do fornecedor, encher, separar e entregar, contrato, cobrar atraso e renovar prazo, retiradas e controle do gás que volta.
- **Sem decoração.** A única exceção é o "Uso Interno": gás gasto na própria loja para encher balões. Ele continua, porque é o que mostra quanto do hélio sai em balão.
- **Sem Olist — ERP é o Gestor (06/12/2026).** O Olist foi abandonado e o ERP atual da Play Balão é o **Gestor**, sem integração obrigatória. Nenhum cilindro sai para cliente (entrega ou troca, no balcão, no lote ou na rota) sem informar o **nº do pedido no Gestor** (texto digitado, máx. 40 caracteres). Retirada/devolução não exige pedido.

## 2. Tamanhos oficiais (iguais às tabelas de preço — confirmados pelo Jow em dez/2026)

| Código | Nome | m³ |
|---|---|---|
| K50 | Kit 50 | 0,5 |
| G | G | 1,0 |
| PC | PC | 1,5 |
| PP | PP | 2,2 |
| Q | Q | 2,8 |
| R | R | 5,3 |
| T | T | 7,8 |

## 3. Comodato (cilindro com o cliente)

- **5 dias livres** corridos depois do dia da entrega.
- Se o prazo final cair no **sábado ou domingo, passa para segunda**. Vale também para prazo prorrogado.
- Depois do prazo: valor da **diária** definida em Configurações (padrão inicial R$ 30 em bancos novos). Sem caução.
- Dias livres e diária são parâmetros que a gestão edita na tela de Configurações. O texto do contrato usa sempre o valor do parâmetro.
- **Diária preservada em migrações (06/12/2026):** nenhuma atualização do esquema altera o valor de diária já salvo no banco.
- **Fim do prazo no recolhimento (06/12/2026):** o prazo do cliente termina no dia em que o cilindro é recolhido (pelo motorista ou no balcão), gravado em `comodatos.recolhido_em`, mesmo que o estoque faça a leitura do manômetro depois. O estorno de retirada limpa `recolhido_em`. Em extravio, o comodato encerra na data do extravio (a diária para), mas `recolhido_em` permanece nulo.
- **Prazo por cilindro mesmo com contrato-mãe (06/12/2026):** mesmo quando o cliente tem contrato-mãe (365 dias), cada cilindro segue o prazo individual do seu comodato.
- **Diária em conta corrente (06/12/2026):** `devido = dias de atraso × diária`; `saldo = devido − pago − abonado`. Pagamento soma ao já pago; abono perdoa somente o saldo acumulado até o dia (se o cilindro segue no cliente, novos dias voltam a contar). Extrato imutável em `diarias_lancamentos` (`pagamento` ou `abono`, motivo, `pedido_gestor`). Com saldo zero, o status reflete o último lançamento (`pago` ou `abonado`).

## 4. Gás

- O gás é medido pelo **manômetro, em bar**.
- Cada tamanho tem uma **pressão de cheio** (`bar_cheio`, coluna em `cilindro_tipos`), editável em Configurações. **PENDENTE:** o Jow vai informar os valores de cada tamanho.
- Conversão: **m³ = capacidade × bar lido ÷ bar de cheio**. O resultado fica entre 0 e a capacidade e é arredondado em 2 casas. Função pura em `src/regras.js`: `m3PeloManometro(capacidadeM3, barLido, barCheio)`.
- **Todo cilindro que volta** (devolução, retirada, troca ou recebimento) **exige a leitura em bar** (campo `bar`). Ler 0 bar é válido e significa vazio. Não existe "vazio" por padrão.
- "Não medi" só é aceito com motivo (`nao_aferido: true` + `motivo`). O cilindro vira pendência da gestão até alguém medir.
- O gás que sobra no cilindro devolvido **é da Play**. Não gera crédito ao cliente.
- **Enchimento na Play** (`preparacao`): sempre a partir de um **cilindro de origem**. Informar `cilindro_origem`, `bar_origem_antes`, `bar_origem_depois` e a leitura do destino depois (`bar`).
  - A origem perde os m³ que saíram e o destino ganha os m³ que entraram.
  - **Perda = m³ que saíram da origem − m³ que entraram no destino.** Ela é gravada em `perda_m3` e aparece no painel.
  - Em lote: uma origem para vários destinos.
- **Entrada do fornecedor** (`retorno_fornecedor`): **fornecedor**, **nº da nota fiscal obrigatório** (campo `nota`), m³ pela leitura do manômetro, custo por m³ (parâmetro `custo_m3`, padrão R$ 165) e os cilindros que chegaram.
- Não existe "marcar como cheio" sem origem ou sem nota, nem em lote. "Localizar como cheio" só com origem informada ou só para gestão, com motivo.
- **Nas telas:** Receber, Trocar, Devolução e Retirada concluída na loja pedem a leitura em bar. Encher pede o cilindro de origem, as leituras da origem (antes e depois) e a leitura do destino. Retorno do fornecedor pede a leitura e o nº da nota. O sistema mostra na hora os m³ calculados. Em Configurações ficam a pressão de cheio de cada tamanho, os dias livres, a diária e o custo do m³.

## 5. Pessoas e permissões

| Quem | Faz |
|---|---|
| **Álvaro — estoque** (hélio e cilindros) | Recebe do fornecedor, enche, separa, recebe a devolução na loja e **mede o gás**, e faz o fechamento do dia (o sistema bate com o físico) |
| **Wagner — motorista** (entregas e coletas) | Entrega e retira na rua e coleta a assinatura. O cilindro que ele retira volta como "em transporte" até o Álvaro receber e medir |
| **Alzira — coordenação e cobrança** | Cobra as diárias, acompanha contrato sem assinatura e pedido de prorrogação. **Não abona** |
| **Gestão (Jow)** | É o único que **prorroga prazo, abona diária, registra operação com data passada e encerra contrato com cilindro ainda no cliente**. Sempre com motivo no histórico |

- O operador pode **pedir** prorrogação. O pedido fica pendente até o Jow aprovar pelo celular. **Enquanto não aprova, a diária continua correndo.**
- Quem cobra o atraso não pode perdoar o atraso.

## 6. Contrato

- **Cilindro não fica na rua sem contrato assinado.** Cliente recorrente (decoradora, lojista) pode ter um contrato-mãe, assinado uma vez, que cobre todas as entregas.
- A assinatura inclui o aceite "**recebi a entrega técnica e o manual de uso**". No sábado a Play não atende, então o cliente precisa sair sabendo usar.
- O indicador de contratos assinados conta todo cilindro que saiu sem assinatura, mesmo depois que ele voltou.
- **PENDENTE:** valor de reposição por tamanho. Hoje o contrato cobra R$ 2.500 de reposição para qualquer cilindro, do Kit 50 ao T.

## 7. Cobrança de atraso (próxima etapa)

- Tela "Diárias a cobrar" com cliente, cilindro, dias de atraso, valor, botão com mensagem de WhatsApp pronta e as marcações "cobrado" e "pago".
- Abonar a diária: só a gestão, com motivo.

## 8. Painel do dono (próxima etapa)

- **Balanço semanal de gás**: saldo inicial + entradas do fornecedor − entregue a clientes + residual que voltou − uso interno = saldo esperado. Saldo medido no inventário − saldo esperado = perda, em m³ e em R$ pelo custo.
- **Placar**: m³ que saiu para clientes, m³ de uso interno (balões), perda %, diárias a cobrar (R$) e cilindros fora do prazo.

## 9. Ordem de Serviço, TMA, SLA, Caça-cilindros e Tela "Hoje" (06/12/2026)

- **Ordem de Serviço (`OS-00001`):** todo atendimento ao cliente (entrega, troca ou retirada; balcão ou rota) gera uma OS sequencial (`ordens_servico`). No balcão, a OS abre e fecha junto com a operação (lote de troca = 1 OS só; duplo clique com mesma `idempotency_key` não duplica). Na rota, a OS acompanha a parada (`aberta → em_rota → concluida` ou `cancelada`; `frustrado` volta para `aberta`); a medição posterior pelo estoque pertence à mesma OS da recolha.
- **TMA e SLA (horas úteis seg–sex em Curitiba UTC-3):**
  - **TMA:** da saída para a rua (`saiu_em`) até a entrega/troca concluída.
  - **SLA de entrega:** da OS aberta até entrega/troca concluída (meta provisória: `sla_entrega_horas = 24`h úteis).
  - **SLA de retirada:** do pedido de retirada até a recolha concluída (meta provisória: `sla_retirada_horas = 48`h úteis).
  - Só entram OS de rota. Feriados ainda contam (pendente).
- **Caça-cilindros:** lista operacional de vencidos (ordenado por dias e m³), perdidos (desconhecidos/extraviados com último cliente) e parados no caminhão (> 24h úteis em transporte), com registro validado de tentativas de cobrança/contato (`canal` + `resultado`).
- **Tela inicial "Hoje" (`GET /api/central`):** frase orientadora, 4 sinais clicáveis e uma lista única em 3 níveis (**Agora · Hoje · Prevenir**), filtrada por dono (cada pessoa vê só o seu; gestão vê tudo + contagem e filtro por dono).

## 14. Notas assinadas e prazos (28/12/2026) — Jow aprovou publicar em 29/12/2026, 12:14

Pedido do Jow: melhorar o fluxo da abertura da OS até a pasta de notas (Wagner → cliente assina → Alzira → Álvaro arquiva → vencidos para renovar ou retirar).

- **A nota se arquiva sozinha.** O motorista só confirma com o nome de quem recebeu e a assinatura na tela (ou a foto da nota de papel assinada).
- **Sem assinatura não trava a rua.** O motorista escreve o que aconteceu, a entrega fecha e a pendência vai para a coordenação, que arquiva com foto ou motivo.
- **Um pedido, uma assinatura.** Itens do mesmo pedido na rua fecham juntos.
- **Pedido com vários cilindros** abre uma OS por cilindro no mesmo lançamento. Digitar o mesmo pedido de novo continua barrado.
- **Notas e prazos (Expedição):** vencidas, vencem em 3 dias, encaminhadas, todas com cliente e sem assinatura. Em cada uma: renovar ou retirar. Prorrogar continua só com a gestão; os outros pedem. Um pedido de renovação por cilindro de cada vez.
- **Entrega de gás sem cilindro separado não sai** pela tela.
- **Nota antiga da pasta (Jow, 28/12/2026: "sim"):** o estoque lança enquanto a gestão deixar liberado (chave em Notas e prazos). Só cilindro sem localização. Entra **sem diária**.

## 15. Fila do dia por função (28/12/2026) — Jow aprovou publicar em 29/12/2026, 12:14

Pedido do Jow: "pensa no negócio e como melhorar os fluxos, fluido, seguro e fácil de gerir, para todos da equipe".

- **Vencimento é hora de vender.** Antes de vencer, a vendedora oferece a próxima carga. Depois de vencer, a coordenação resolve. O estoque não liga para cliente: separa, enche, recebe e mede.
- **Uma tela para a conversa (Resolver):** quer gás cheio (troca), pode buscar, vai trazer na loja, quer mais prazo, não respondeu. Cada resposta já faz o próximo passo.
- **O caso some e volta sozinho:** não respondeu volta no próximo dia útil; vai trazer, em 2 dias úteis. Com 3 contatos sem resposta, sobe para a gestão.
- **Vendas:** começa em Hoje e abre OS de gás por tamanho. Recebe contrato sem assinar, orçamento sem resposta (1 a 15 dias), pedido devolvido e cliente que passou do ritmo de compra (5 por dia, os de maior volume).
- **Estoque:** recebe na fila o cilindro a separar e o balão a separar.
- **Motorista:** sai com todas as prontas em um toque. O servidor barra entrega de gás sem cilindro separado.
- **Gestão:** Hoje abre em "Só eu decido"; a equipe fica nos filtros.
- **Diária: R$ 100 (Jow, 28/12/2026).** Diária e dias livres se mudam só na Central de Pricing. Valor novo vale para entrega nova; a que está na rua mantém a combinada. A mudança fica na auditoria com antes e depois.

---

### Histórico de decisões

- 07/12/2026 — Decisão do Jow: (1) cadastro inicial de cilindro permite qualquer situação real (cheio — ex.: recém-chegado da White Martins —, vazio, parcial, no fornecedor, em manutenção ou bloqueado) tanto para Estoque quanto Gestão, sem exigir motivo obrigatório nem bloquear cheio; (2) modal de Novo Contrato lê prazo e valor da diária dinamicamente dos parâmetros salvos; (3) remover o módulo Orçamentos do menu lateral mantendo o sistema enxuto e focado em Cilindros, Rotas/OS, Clientes/Contratos e Gestão; (4) fluxo de criação explícito (`+ Nova OS`, `+ Novo cilindro`, `+ Novo cliente`, `+ Novo contrato`, `Encher cilindro`).
- 07/12/2026 — Regime de Troca Livre vs Comodato: clientes podem operar em `comodato` (padrão, 5 dias livres + diária), `troca_livre` (somente a gestão pode liberar; exige contrato assinado e pedido no Gestor, mantém custódia completa, sem cobrança automática de diária) ou `casco_cliente` (cilindro próprio do cliente trazido para enchimento).
- 06/12/2026 — Decisão do Jow: cadastro e edição de cliente exigem endereço completo obrigatório (**rua, número, CEP, bairro, cidade, estado e país**).
- 06/12/2026 — Decisões do Jow: (1) nenhuma migração altera a diária salva; (2) prazo termina em `recolhido_em` (dia da recolha); (3) ERP é o Gestor, nº do pedido obrigatório em entrega/troca (máx. 40 chars); (4) OS sequencial (`OS-00001`) para todo atendimento; (5) medir TMA e SLA de entrega/retirada em horas úteis (24h/48h); (6) criar Caça-cilindros; (7) tela inicial inteligente "Hoje" em 3 níveis com dono por item; (8) diária em conta corrente (`diarias_lancamentos`) e ambiente preview isolado (`DB_DEMO`).
- Dez/2026 — Gestão do sistema detalhada em GESTAO.md (10 níveis).
- Dez/2026 — Só cilindros e gás, sem decoração e sem Olist. 5 dias livres, R$ 30/dia, fim de semana passa para segunda. Gás medido no manômetro (bar). O gás que sobra é da Play. Tamanhos oficiais confirmados (0,5 · 1 · 1,5 · 2,2 · 2,8 · 5,3 · 7,8). Prorrogação, abono, data passada e encerramento com cilindro no cliente: só o Jow.

## 16. Contrato do cilindro (Jow aprovou publicar em 29/12/2026, 12:14; registros da assinatura, 14:47)

- Quem abre a OS pede **tamanho e quantidade**. Quem escolhe o cilindro é o **estoque**, na separação.
- Ao separar, o sistema gera o contrato com o código do cilindro, tamanho, série, regulador, valor de reposição, prazo e diária. Pedido com vários cilindros tem um contrato só.
- Contrato só libera o cilindro **citado nele**. Contrato antigo, vencido ou de outro cilindro não serve. O contrato-mãe em vigor cobre todos. A regra vale para todos, inclusive a gestão, e fica no servidor.
- Sem assinatura não sai em rota, não é entregue na loja nem despachado por Uber.
- Trocou o cilindro antes de sair: o contrato anterior perde o efeito e nasce outro para assinar.
- Para assinar: nome, CPF/CNPJ válido, desenho no quadro e leitura das orientações de segurança, que fazem parte do texto. Se o texto mudou depois que a página abriu, o cliente precisa ler de novo.
- O cliente aceita de forma expressa assinar por meio eletrônico. A localização é pedida, mas ele pode negar (fica registrado). O sistema guarda ainda envio, abertura, telefone do cadastro e, se for no aparelho da equipe, quem estava logado. **Não se pede foto do rosto com documento** (Jow, 29/12/2026).
- Esses registros entram no código de conferência. Só a gestão vê a localização, e cada consulta fica no histórico.
- Próximo passo, ainda não feito: ligar um provedor externo de assinatura por trás, sem mudar o trabalho da equipe.
- Reposição do cilindro não devolvido: **R$ 2.500** (Jow, 29/12/2026).
- Cada assinatura fica guardada com o texto exato e um código de conferência. Não pode ser alterada nem apagada.
- A diária cobrada é a do contrato assinado. O prazo nunca é menor que o do contrato.
- Na entrega, quem recebe declara o que recebeu. Sem prova, inclusive no Uber, vira pendência da coordenação.
- Valor de reposição do cilindro e do regulador: Central de Pricing, só a gestão.
- Contrato não assinado que for excluído vira cancelado. Nada se apaga.
- A minuta mais completa entra como modelo **não validado** e só vale depois que a gestão validar, com o aval do advogado.


## 17. Palavras do sistema (29/12/2026)

- Usar os nomes que a equipe já conhece: **Entrega, Troca, Retirada, Enchimento; Entrega Play, Loja (Balcão), Uber / App**. Não renomear sem o Jow pedir.
- Linguagem profissional e direta. Sem gíria nem frase de conversa em botão, título ou aviso.

## 18. Onde está o pedido (Jow aprovou publicar em 29/12/2026, 15:38)

- Toda OS mostra **etapa, responsável e o que falta**, com a mesma regra na ficha, na busca, nos pedidos em andamento e na fila "Hoje" (`situacaoOS` em `src/os.js`).
- OS fora do prazo cobra **quem está com a etapa parada**, não sempre o motorista. Atraso em personalização ou montagem vai para a coordenação.
- Vendas acompanha os pedidos sem depender da expedição e informa o cliente com mensagem pronta.
- Cilindro que voltou no caminhão: o estoque informa só a leitura. Cilindro de parada ainda em rota não é oferecido como próximo.

## 19. Nenhuma tela oferece o que o sistema recusa (29/12/2026)

- **Toda OS aberta tem saída.** Dado antigo, incompleto ou duplicado também: a tela mostra o próximo passo e o sistema aceita esse passo.
- Entrega que saiu sem cilindro registrado: ao separar, o cilindro é vinculado e a entrega **volta para a fila de saída**, para colher contrato e sair de novo.
- Entrega que já saiu **com** cilindro: volta para a fila antes de trocar.
- O motorista conclui a troca sem ler manômetro; o estoque mede quando o cilindro chega.
- Botão só aparece para quem pode usar e quando a ação é possível. Coordenação e vendas acompanham a produção, sem mover etapa.
- Antes de publicar: `npm test` (inclui `teste/sem_beco_sem_saida.test.mjs`) e, em mudança de fluxo, o robô de cliques em `teste/robo/`.

## 20. Prazo do comodato por cilindro (30/12/2026)

- Publicação aprovada pelo Jow em 30/12/2026, 01:50.
- O cilindro é sempre **empréstimo gratuito** (comodato). O cliente paga o gás. Não existe aluguel.
- O prazo é de **cada cilindro**, não do cliente. No mesmo pedido cabem: **5 dias** (evento), **30 dias** e **troca livre**. Os dias ficam na Central de Pricing.
- Cada prazo tem o seu contrato. Dois cilindros com o mesmo prazo, no mesmo pedido, dividem um contrato.
- Troca livre: sem diária; contrato vale 365 dias. Só para cliente liberado pela gestão.
- 30 dias: decorador, loja de festas ou empresa. Para cliente final, só a gestão.
- O prazo muda na ficha da OS até a assinatura. Depois da entrega, só prorrogação aprovada pela gestão.
- Todo teste roda também no banco igual ao da produção (`npm test`), porque ele recusa dados que o banco de teste aceitava.

## 21. Política comercial (30/12/2026 · construída, aguarda publicação aprovada pelo Jow)

- **FLEX**: cada produto tem preço de tabela, referência e mínimo. O pedido lança preço vendido menos referência na carteira de quem vendeu. Começa em zero, vale 90 dias, usa primeiro o crédito mais antigo, não vira dinheiro e não passa de uma vendedora para outra. Venda feita pela gestão não mexe na carteira de ninguém.
- Abaixo do mínimo, ou sem saldo, o desconto vai para a gestão aprovar. O crédito libera quando o cliente paga. Cancelou, estorna.
- **Simulação**: nasce ligada. Registra o extrato, mas não barra desconto. A gestão desliga em Pricing › Regras comerciais.
- **Comissão**: faixa sobre o faturamento do mês inteiro; abaixo de R$ 50 mil também paga 0,5% (Jow, 30/12/2026). A forma progressiva é uma opção da gestão.
- **Crédito**: cliente novo paga à vista. Com 3 compras pagas em 6 meses, até 14 dias e limite igual à média mensal. Prazo maior, só definido pela gestão. Atraso ou diária em aberto bloqueia.
- **Tabela especial**: CNPJ do ramo ou 3 notas de compra; sem eles, duas das outras comprovações. A gestão aprova. Vale 12 meses e volta para a final após 90 dias sem compra.
- **Dois preços por produto** (Jow, 30/12/2026): final e especial. Cliente com tabela especial aprovada paga o especial.
- **Contrato no pedido**: nasce quando o estoque escolhe o cilindro, um por prazo. A saída só libera com todos assinados.
- **Reajuste em massa**: sempre com antes e depois, motivo registrado e opção de desfazer.

## 22. Pedido em tela única (pedido do Jow, 30/12/2026)

- Não se escolhe mais o tipo do pedido. Gás, balão vazio ou cheio, decoração, serviço e entrega entram no mesmo pedido, por uma busca só.
- Cada item de gás diz como o cliente leva: comodato (5 ou 30 dias), troca livre, casco do cliente ou uso no local. O comodato não é cobrado.
- O pagamento pode ser dividido entre Pix, dinheiro, débito, crédito, boleto e faturado. Crédito guarda o número de parcelas; boleto e faturado criam uma cobrança por vencimento. A tela só fecha o pedido com o total combinado; orçamento não exige.
- Desconto aprovado depois reduz as últimas cobranças ainda não pagas.
- Decoração sem preço de tabela: a vendedora informa o preço combinado e a gestão aprova. A gestão define direto.
- Na entrega Play, os cilindros vazios marcados voltam na mesma viagem (troca) ou entram como retirada.
- A nota sai no Gestor; o número fica no pedido. O filtro "Sem nota fiscal" mostra o que falta.
- Quem vende abre sempre esta tela. A OS avulsa continua para retirada, troca, enchimento e para o estoque.

## 23. Aprovação do Jow em 30/12/2026, 23h32 ("Sim limita e pode publicar. Tabelas a confirmar mas segue nessa")

- Publicação da versão comercial (seções 21 e 22) aprovada.
- Cliente da tabela especial não recebe desconto extra no látex e no bubble sem aprovação da gestão. Vale mesmo com o FLEX em simulação. O teto é editável em Pricing > Regras comerciais.
- Tabela especial PROVISÓRIA, a confirmar: 15% abaixo da final para balões e acessórios vendidos vazios; 25% no metalizado 17" CTI. Deduzida das vendas de 01 a 16/11/2026. Fica em `gestor_itens.preco_especial`. Gás já tem a sua tabela. Balão cheio, decoração, serviço e frete seguem só com o preço final.

## 24. Melhorias da madrugada de 31/12/2026 (testadas, aguardando aprovação do Jow para publicar)

- Cilindro sem localização pode voltar pelo balcão, pela rota ou junto com uma entrega: basta informar o cliente. O sistema registra que ele estava com esse cliente. Cilindro marcado como extraviado ou baixado continua no fluxo próprio.
- Orçamento que vira pedido pede a forma de pagamento, como o pedido novo.
- Preço combinado recusado pela gestão não vira pedido.
- Vendedora não lança venda em nome de outra. Data de entrega passada é recusada.
- Alzira (coordenação) pode registrar o número da nota no pedido.

## 25. Um caminho só (auditoria de 31/12/2026, aguardando aprovação do Jow para publicar)

- Orçamento, montagem de balão e pedido acontecem na mesma tela. O "Montar Orçamento" separado saiu do menu; o catálogo leva os itens direto para o pedido.
- Decoração pode ser montada no pedido: os balões do catálogo, com ar ou gás, formam o preço do Pricing e viram a lista de separação e montagem. Sem balões, vale o preço combinado com aprovação da gestão. "Arranjo personalizado" dispensa modelo.
- As OS antigas de balão só aparecem no menu enquanto houver alguma aberta. Nada foi apagado.
- Estoque e coordenação também abrem pedido (o balcão é atendido por vendas e estoque). Antes abriam uma OS solta.
- O Hoje mostra também o que está liberado na fila de cada um.
- "Cheio pronto" tem uma definição só: cheio, da Play, livre e com teste em dia.
- Margem só aparece quando todos os itens têm custo. Compra média de quem começou há menos de 90 dias usa os meses que já comprou.
- Datas e horas aparecem no horário de Brasília.
- Cliente sem vendedora aparece na rotina de todas as vendedoras e da gestão.
- Regras comerciais só são lidas por quem vende e pela gestão.
