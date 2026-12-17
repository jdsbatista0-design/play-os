# Regras do negócio — Play OS (Play Balão)

Este arquivo é a fonte de verdade do sistema. Toda mudança no Play OS precisa respeitar estas regras.

- Cada regra tem teste em `teste/regras_negocio.test.mjs`. **Não altere esses testes para fazê-los passar: altere o código.**
- Regra nova ou mudança de regra só com aprovação do Jow, registrada aqui com a data.
- Uma mudança por commit. Todos os testes (`npm test`) passando antes de publicar.
- Publicar primeiro num ramo de teste. O `main` (produção) só depois do Jow ver funcionando.
- Não mexer no visual sem pedido.

---

## 1. Escopo

- O Play OS cuida de **cilindros e gás hélio**: receber do fornecedor, encher, separar e entregar, contrato, cobrar atraso e renovar prazo, retiradas e controle do gás que volta.
- **Decoração voltou ao escopo (14/12/2026, pedido do Jow)** como catálogo de vendas com foto, separação de material e números (seção 11). O "Uso Interno" continua: gás gasto na própria loja para encher balões.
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
| **Karen e Dani — vendas** | Atendem o balcão (levar, trocar, devolver e casco do cliente), lançam o pedido para a rota com o nº do Gestor, mandam o contrato e marcam a nota. Vendem a decoração pelo catálogo |
| **Josué e Matheus — produção** (montagem e personalização) | Separam o material da decoração. Não mexem em cilindro nem em pedido |
| **Gestão (Jow)** | É o único que **prorroga prazo, abona diária, registra operação com data passada e encerra contrato com cilindro ainda no cliente**. Sempre com motivo no histórico |

- O operador pode **pedir** prorrogação. O pedido fica pendente até o Jow aprovar pelo celular. **Enquanto não aprova, a diária continua correndo.**
- Quem cobra o atraso não pode perdoar o atraso.
- **Balcão: as duas funções atendem (16/12/2026).** A vendedora e o estoque atendem o cliente no balcão. Quem atende mede o manômetro do que volta ou marca "não medi" com o motivo, cadastra na hora o casco próprio do cliente (vazio para encher ou já cheio aqui) e recebe a devolução sem etiqueta. Cilindro da Play só o estoque e a gestão cadastram. Encher e carga do fornecedor continuam com o estoque.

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

- **Ordem de Serviço (`OS-00001`):** todo atendimento ao cliente (entrega, troca ou retirada; balcão ou rota) gera uma OS sequencial (`ordens_servico`). No balcão, a OS abre e fecha junto com a operação (lote de troca = 1 OS só; duplo clique com mesma `idempotency_key` não duplica). Na rota, **1 OS por pedido** (14/12/2026): a OS leva todos os itens do pedido (vários cilindros, decoração e outros itens) e só fecha quando o último item é entregue (`aberta → em_rota → concluida` ou `cancelada`; não atendida volta para `aberta` na próxima rota); a medição posterior pelo estoque pertence à mesma OS da recolha.
- **TMA e SLA (horas úteis seg–sex em Curitiba UTC-3):**
  - **TMA:** da saída para a rua (`saiu_em`) até a entrega/troca concluída.
  - **SLA de entrega:** da OS aberta até entrega/troca concluída (meta provisória: `sla_entrega_horas = 24`h úteis).
  - **SLA de retirada:** do pedido de retirada até a recolha concluída (meta provisória: `sla_retirada_horas = 48`h úteis).
  - Só entram OS de rota. Feriados ainda contam (pendente).
- **Caça-cilindros:** lista operacional de vencidos (ordenado por dias e m³), perdidos (desconhecidos/extraviados com último cliente) e parados no caminhão (> 24h úteis em transporte), com registro validado de tentativas de cobrança/contato (`canal` + `resultado`).
- **Tela inicial "Hoje" (`GET /api/central`):** frase orientadora, 4 sinais clicáveis e uma lista única em 3 níveis (**Agora · Hoje · Prevenir**), filtrada por dono (cada pessoa vê só o seu; gestão vê tudo + contagem e filtro por dono).

## 10. Rota em turnos (14/12/2026)

Pedido do Jow: "pedidos para entregar de manhã têm que sair tudo, nota, tudo, até 10 horas; ele consegue entregar até meio-dia, senão só à tarde. Um pedido trava o outro: enquanto não sai todos, ele não pode sair para a rua."

- **Cilindro sem localização volta do cliente (aprovado pelo Jow em 14/12/2026).** Os cilindros que estão com os clientes foram cadastrados sem localização. Quando um deles volta, numa troca, retirada ou devolução, na rota ou no balcão, o sistema aceita e ele fica localizado. Cilindro que consta **na Play** continua barrado: é divergência.
- **Troca feita pelo motorista (14/12/2026, correção da regra da seção 5).** O motorista não mede gás: o cilindro que volta numa troca fica **em transporte** até o estoque receber e medir na Play, igual à retirada. O prazo do cliente termina no dia da recolha. Antes, a troca pedia o manômetro e o motorista não conseguia confirmar.
- **Cilindro que voltou da rota aparece na hora** no Hoje do estoque, com o botão "Receber e medir". Depois de 24h úteis no caminhão, vira alerta urgente (como já era).
- **Cilindro separado fica com o pedido (correção aprovada pelo Jow em 14/12/2026).** O cilindro que o estoque separou para um pedido da rota não sai pelo balcão nem por outro pedido, nem pela gestão. Se ele sair da Play por outro caminho, o pedido não sai para a rua e a separação avisa qual cilindro trocar. Antes, o balcão entregava o cilindro separado e o motorista descobria na porta do cliente.
- **Duas rotas por dia útil.** Manhã: pronto até **10:00**, entrega até **12:00**. Tarde: pronto até **14:00**, entrega até **18:00**. **Sábado e domingo sem rota.** Os horários são parâmetros em Gestão (`rota_manha_corte`, `rota_manha_fim`, `rota_tarde_corte`, `rota_tarde_fim`, `rota_sabado`). **A CONFIRMAR pelo Jow:** horários da tarde.
- **Para sair, o pedido precisa estar pronto:** separação feita (o estoque escolhe o cilindro cheio de cada item pedido por tamanho e separa a decoração) e contrato assinado quando leva cilindro da Play. **A nota não trava o pedido (Jow, 16/12/2026 20:32: "não precisa se preocupar com a nota")**: ela só entra no que falta se a gestão ligar "Entrega precisa de nota?" em Gestão › rotas e horários (`nota_exige_entrega`, desligada por padrão). Coleta continua com a chave própria (`nota_exige_retirada`). Texto anterior: nota fiscal emitida (nº da nota do Gestor), separação feita (o estoque escolhe o cilindro cheio de cada item pedido por tamanho e separa a decoração) e contrato assinado quando leva cilindro da Play. Coleta não precisa de nota (`nota_exige_retirada = 0`; **A CONFIRMAR**).
- **Contrato pendente trava a saída, não o pedido:** a OS pode ser criada e preparada enquanto o cliente assina; só não sai para a rua sem assinatura (mudança de 14/12/2026 — antes travava já na criação).
- **Um pedido não trava o outro:** a rota sai com os pedidos prontos, em 1 toque. O que não estiver pronto no horário de corte passa sozinho para a próxima rota, com o motivo ("faltou nota e separação") registrado na OS. Pronto que não saiu até o fim da rota também passa. Pedido de dia anterior que ficou aberto vem para hoje como "perdeu a rota".
- **Exceções só da gestão, sempre com motivo:** encaixar pedido numa rota que já fechou e liberar pedido sem nota.
- **Não atendida na rua:** o pedido inteiro volta para a próxima rota; o cilindro que ia continua separado para ele e o que seria recolhido continua no cliente.
- **Saúde do fluxo (gestão):** % entregue na rota prometida, cortes por motivo (nota, separação, contrato), horário médio de saída por turno, encaixes e não atendidas.
- **Limite da Cloudflare:** cada tela faz no máximo ~16 consultas ao banco (limite de 50 por requisição no plano gratuito); teste em `teste/limite_consultas.test.mjs`.

## 11. Decoração com catálogo de fotos (14/12/2026)

Pedido do Jow: "usar as fotos de referência nossa como catálogo, podendo reaproveitar a decoração do catálogo ou criar um modelo novo e colocar a foto; para precificar e quantificar quantas e quais decorações a gente vende, e ajudar o Álvaro a separar o que tem que colocar."

- **Catálogo:** cada decoração tem foto, tipo, o que vai nela (balões e materiais por cor), mão de obra e entrega. O preço sugerido sai da composição (materiais + perda do látex + hélio + mão de obra + entrega + margem dos parâmetros).
- **Venda:** pelo catálogo (modelo × quantidade, cliente, data, cores) como **venda fechada** ou **orçamento** para enviar pelo WhatsApp; ou orçamento sob medida, que pode virar modelo do catálogo.
- **Entrega:** venda fechada de cliente cadastrado entra numa OS de rota ("Agendar entrega") e segue as regras da seção 10. Sem OS, conta como retirada no balcão na data do evento.
- **Separação:** o estoque vê o material do dia somado por cor, com reserva de perda no látex (`decor_perda_pct`, padrão 10%). Separar todas as decorações de um pedido sem cilindro deixa o pedido separado.
- **Números:** decorações vendidas, faturado, ticket médio, tipos que mais vendem, modelos mais vendidos e % de orçamentos fechados. **Custo, margem e lucro só para a gestão** — a equipe nunca vê custo.
- **Quem faz:** vendas, comercial e coordenação vendem e cadastram; só a gestão tira um modelo do catálogo e mexe em custo de insumo; o estoque vê só a separação; o motorista não vê decoração.
- **Catálogo inicial (14/12/2026):** 28 modelos com fotos da pasta FOTOS do Drive da Play (23 com o preço de venda de 2024 na descrição). A composição de cada um foi estimada pela foto e **falta ser conferida por quem monta**. Os insumos usam o **custo de compra do Gestor** (mediana das cores lisas de cada linha e tamanho; cromados à parte). As fotos do catálogo inicial ficam em `public/catalogo` e o modelo guarda só o caminho; foto nova, pelo editor, vai para o banco.
- **Custo do insumo (14/12/2026):** mudar o custo de um insumo atualiza na hora o preço dos modelos do catálogo que usam esse insumo. Orçamento e venda já feitos guardam o preço do dia em que foram feitos.
- **Catálogo do caderno (14/12/2026):** 64 modelos tirados dos rabiscos do caderno de decoração, com ilustração (não é foto), material e tempo de montagem. Em 35 deles o tempo foi estimado pelo rabisco mais parecido que tinha tempo anotado. Os 13 que usam item sem custo no Gestor (urso de pelúcia, acrílico, plumas, EVA, papel nacarado e outros) ficam **desativados** até alguém informar esse custo.
- **Vinil da personalização (14/12/2026):** R$ 2,50 por peça, **provisório** até a Play confirmar o custo real (decisão do Jow).
- **Tudo o que a decoração consome é insumo (14/12/2026, pedido do Jow):** o modelo só aponta para insumos e o custo mora no insumo, com o código do Gestor no nome quando existe ("custo de referência" quando o Gestor não tem aquele tamanho). Custo novo se muda uma vez, no insumo, e chega a todos os modelos. Insumo sem custo aparece marcado em Insumos, no filtro **Sem custo**, e o modelo que usa mostra quantos itens estão sem custo.
- **Hélio na decoração:** entra pelo custo do m³ (`custo_m3`) mais a margem (`decor_margem_pct`), sem preço mínimo de balcão (decisão do Jow em 14/12/2026).
- **A CONFIRMAR pelo Jow:** lista de tipos (arco, painel, coluna, buquê, centro de mesa, bubble, número/letra, teto, kit festa, outro), custo real do vinil da personalização (hoje R$ 2,50 por peça, provisório), custo dos itens que não estão no Gestor e quem confere a composição dos modelos.

## 12. Gavetas e linha reta (16/12/2026)

A organização do menu mudou em 16/12/2026 16:55 (seção 13); a linha reta e as regras abaixo continuam.

Pedido do Jow: "o funcionário precisa seguir em uma linha reta, cada assunto numa gaveta separada".

| Função | Gavetas |
|---|---|
| Vendas | Balcão · Pedido para entrega · Pedidos · Contratos · Decoração (catálogo e vendas) |
| Estoque | Balcão · Separar · Receber · Encher (a separação da decoração entra pelo Separar) |
| Motorista | Minha rota |
| Coordenação e cobrança | Cobrar · Caça-cilindros · Contratos · Prazos |
| Produção | Decoração (separar o material) |
| Gestão | Menu principal: Hoje, os 12 assuntos acima ("Rotas" no lugar de "Minha rota") e o grupo Gestão com Clientes, Cilindros, Inventário e histórico, Balanço & Giro, Equipe & Regras e Auditoria (16/12/2026 15:45) |

- **Na tela, cada item tem o nome do assunto** (Balcão, Pedidos, Cobrar...). "Gaveta" é só o nome usado neste documento e não aparece na tela (pedido do Jow, 16/12/2026 15:45).
- O início do funcionário mostra **uma tarefa só** (a próxima, com um botão) e as gavetas dele. Os números da gestão ficam só com a gestão.
- Dentro da gaveta, **uma pergunta por tela**, com "passo X de Y". Voltar não apaga o que foi preenchido. Sair com algo preenchido pede confirmação. Erro do servidor volta ao passo que precisa de ajuste.
- **Balcão:** o cilindro da Play só sai com contrato assinado. A tela gera o contrato, manda o link pelo WhatsApp e segue sozinha quando o cliente assina. Sem CPF/CNPJ, a tela pede para completar o cadastro.
- **Pedido para entrega:** só aparecem as rotas que ainda aceitam pedido. Pede o endereço completo do cliente (regra de 06/12/2026) e o CPF/CNPJ quando sai cilindro da Play. O recado para o motorista é opcional, na última tela. O pedido nasce mesmo sem contrato ou nota; a tela final mostra o que falta, com o botão de cada coisa. Sem pendência, a próxima tarefa da vendedora é oferecer a próxima carga a quem está para vencer.
- **Uma porta por assunto:** quem usa gavetas não vê "+ Nova OS", o botão flutuante, a busca geral nem o "Identificar". Os atalhos antigos ("Entregar", "Agendar entrega" da decoração etc.) abrem a gaveta certa. A janela antiga de OS fica só para a gestão.

## 13. Menu por ordem de serviço (16/12/2026 16:55)

Decisões do Jow: o sistema segue a ordem de serviço, da abertura ao acompanhamento, passando pela rota. A OS nasce do gás ou da decoração. Contrato e cobrança (diárias) são do cliente e ficam em Clientes; o pagamento do pedido fica no Gestor (16/12/2026 20:25).

| Função | Menu | Etapas de cada área |
|---|---|---|
| Gestão | Hoje · Ordens de serviço · Cilindros · Clientes · Gestão | OS: Preparar · Rota · Voltou · Decoração · Prazos. Cilindros: Onde estão · Caça · Encher · Fornecedor · Inventário. Clientes: Cadastro · Contratos · Cobrar. Gestão: Números · Equipe & Regras · Auditoria |
| Vendas | Início · Ordens de serviço · Clientes | OS: Preparar · Decoração. Clientes: Cadastro · Contratos |
| Estoque | Início · Ordens de serviço · Cilindros | OS: Separar · Voltou. Cilindros: Encher · Fornecedor |
| Motorista | Início · Minha rota | — |
| Coordenação e cobrança | Início · Ordens de serviço · Cilindros · Clientes | OS: Prazos. Cilindros: Caça. Clientes: Cobrar · Contratos |
| Produção | Início · Ordens de serviço | OS: Decoração |

- O menu não abre submenus: as etapas de cada área ficam numa barra de abas na própria tela. A barra do celular tem as mesmas áreas (Hoje · OS · Cilindros · Clientes · Gestão).
- **Nova OS é a porta única para abrir ordem de serviço:** pergunta se é de gás ou de decoração e, no gás, se o cliente está aqui (segue no Balcão) ou vai pela rota (segue no Pedido para entrega). A decoração segue no catálogo. O estoque só atende no balcão, então a Nova OS dele abre direto o Balcão. Há um botão Nova OS por tela: na barra das etapas de Ordens de serviço (para todos que abrem OS) e no início de quem atende. **O topo não tem Nova OS nem Identificar, e não há botão flutuante (Jow, 16/12/2026 20:27)**; o Identificar (ler o QR do cilindro) fica em Cilindros › Onde estão.
- **Passo 2 do balcão e do pedido (Jow, 16/12/2026 20:27: "muitas opções, confunde"):** três respostas curtas — balcão: Levar cheio · Trocar · Devolver; pedido: Entregar cheio · Trocar · Buscar. O casco do cliente fica à parte, num link abaixo ("O cilindro é do cliente? Casco do cliente").
- **Abrir contrato (Jow, 16/12/2026 20:32):** onde tem Mandar contrato, tem também Abrir contrato, que abre a página do contrato numa aba nova (para conferir ou o cliente assinar ali). Na página do contrato, quem está logado vê "Voltar ao Play OS"; o cliente não vê.
- **Como o pedido vai para a rota:** não tem botão. Com tudo ✓ até o horário da rota, ele vai sozinho para a Minha rota do motorista; a tela Preparar e a tela final do pedido dizem isso. Quem pode separar (estoque e gestão) tem o botão Separar no próprio pedido.
- **Encher:** encher os cilindros da Play fica em Cilindros; encher o casco do cliente é uma OS (Balcão ou Pedido para entrega › Casco do cliente).
- **Fornecedor:** a carga que chega da recarga tem etapa própria em Cilindros; Voltou é só o que voltou da rota.
- **Hoje da gestão:** quatro números (OS de hoje prontas e travadas, clientes esperando, cilindros fora do controle, diárias a receber) e a lista do que está travado, cada item com o botão para resolver. Alertas de auditoria ficam na Auditoria e oportunidades de venda ficam com a vendedora.
- **Contrato e cobrança são do cliente (16/12/2026 20:25, substitui a versão das 16:55):** Contratos e Cobrar (diárias) são etapas de Clientes, não da OS. O contrato-mãe vale para todas as entregas e a diária corre depois que a OS fechou; a OS só confere se o contrato está assinado antes de o cilindro sair. Prazos (pedidos fora do prazo) é etapa das ordens de serviço, para a gestão e para a coordenação.
- **Cada etapa mora numa área só, igual para todo mundo.** A área Minha rota do motorista é a área de OS dele, com o nome do trabalho dele. Na área Clientes, a etapa da lista se chama Cadastro.
- O catálogo da decoração continua dentro de Decoração (catálogo, vendas, separar, números e insumos), para não ter duas portas para a mesma tela.
- Na tela, escreve-se "endereço do cliente", não "casa": não sabemos se é casa ou loja.
- Motorista: os botões que ele toca na rua têm de 52 a 62px de altura (Entreguei, Troquei, Recolhi, Sair com os prontos, Não atendida, Maps e Waze, e Confirmar na entrega).

---

### Histórico de decisões

- 16/12/2026 21:03 — **Jow aprovou a publicação** do ramo `os/topo-passo2-contrato` (no ar às 21:07, conferido no código publicado) e pediu para cancelar o teste dele na produção: OS-00001 e contrato CTR-2026-0003 da ALINE, cancelados às 21:05 do mesmo jeito que o sistema cancela (cilindros PB-0449 e PB-0450 voltaram a disponível; paradas canceladas; evento e auditoria com o motivo).
- 16/12/2026 20:32 — Jow, vendo a produção: "não tem abrir contrato; quando copio e colo o link não tem voltar; não precisa se preocupar com a nota; depois de todo o preparo, como manda pra rota?". Construído no ramo `os/topo-passo2-contrato`: Abrir contrato (aba nova) e Voltar ao Play OS na página do contrato para a equipe; a nota deixa de travar o pedido (chave `nota_exige_entrega`, desligada); Preparar e a tela final dizem que o pedido vai sozinho para a rota; botão Separar no pedido para quem pode separar. Aguardando o Jow ver e aprovar a publicação.
- 16/12/2026 20:27 — Jow: "esse identificar e nova os em cima sempre não precisa, e esse passo 2 tem muitas opções, confunde". Construído no mesmo ramo: topo sem Nova OS e sem Identificar (Nova OS na barra de Ordens de serviço; Identificar em Cilindros › Onde estão; sem botão flutuante) e passo 2 com três respostas e o casco à parte.
- 16/12/2026 20:25 — Jow: "ordem de serviço ter contrato, cobrar tá errado". Decidiu: Contratos e Cobrar (diárias) vão para Clientes; Prazos fica em Ordens de serviço para todos; o pagamento do pedido continua no Gestor (a OS não registra pagamento). **Aprovou publicar** quando os testes passarem.
- 16/12/2026 20:17 — **Jow aprovou a publicação** do ramo `os/menu-por-ordem` na produção: menu por ordem de serviço (seção 13), Nova OS como porta única, Fornecedor em Cilindros, Hoje da gestão com quatro números, botões grandes do motorista e "endereço do cliente". Nenhum dado da produção muda.
- 16/12/2026 — Menu por ordem de serviço construído no ramo `os/menu-por-ordem` (seção 13), com os botões grandes do motorista e "endereço do cliente"; testado também num banco igual ao da produção e no dia inteiro da equipe na cópia fiel.
- 16/12/2026 16:55 — **Jow aprovou a publicação** do ramo `correcao/cliente-cpf` na produção. Erro do print do Jow (16:23, "Erro interno" ao completar o endereço no Pedido para entrega): o banco da produção só aceita os tipos de cliente decoradora, consumidor, revenda e empresa, e o código gravava "pessoa_fisica" para CPF. Agora CPF é consumidor, CNPJ é empresa e editar não troca o tipo que o cliente já tem. Mesma causa em diária paga ou abonada (coluna `pedido_olist` obrigatória na produção). O `npm test` passa a rodar também num banco igual ao da produção (`teste/esquema_producao.sql`). Nenhum dado da produção muda.
- 16/12/2026 16:55 — Decisões do Jow para o **menu por ordem de serviço** (seção 13, ramo próprio, aguardando o Jow ver na cópia): menu da gestão com Hoje · Ordens de serviço · Cilindros · Clientes · Gestão, e cada função vê só a parte dela; a OS nasce do gás ou da decoração e anda por preparar → rota → voltou → com o cliente → cobrar; **Encher** os cilindros da Play fica em Cilindros, e encher o casco do cliente é uma OS; o Hoje da gestão fica com quatro números (OS de hoje prontas e travadas, clientes esperando, cilindros fora do controle, diárias a receber) e a lista do que está travado; "casa do cliente" vira "endereço do cliente"; botões do motorista maiores.
- 16/12/2026 16:15 — **Jow aprovou a publicação** do ramo `gavetas/menu-principal` na produção (menu da gestão sem "Gavetas"). Nenhum dado da produção muda.
- 16/12/2026 15:45 — Pedido do Jow: na gestão, sem o grupo "Gavetas"; os assuntos (Balcão, Pedido...) são o menu principal. Ramo `gavetas/menu-principal`. Junto: Contratos depois de Cobrar abre a lista de contratos, e o menu lateral não volta para o topo a cada clique (seção 12).
- 16/12/2026 15:34 — **Jow aprovou a publicação** do ramo `gavetas/linha-reta` na produção: gavetas por função, início com a próxima tarefa, linha reta no Balcão, no Pedido para entrega, no Separar e no Receber, Encher com um botão por cilindro, Caça-cilindros da coordenação, recado para o motorista, oportunidade de próxima carga para a vendedora e as decisões de balcão e Produção (seções 5 e 12). Nenhum dado da produção muda.
- 16/12/2026 — Pedido do Jow (09:37 e 09:48): menos botão, menos informação, cada assunto numa gaveta e o funcionário numa linha reta. Decisões do Jow nas respostas do mesmo dia: (1) **balcão "os dois"**: vendedora e estoque atendem, e a vendedora mede o manômetro ou marca "não medi" com motivo; (2) **função Produção** para o Josué (montagem) e o Matheus (personalização), só com a separação da decoração; (3) **Alzira passa para Coordenação/Cobrança** (feito na produção em 16/12 09:48, auditoria nº 86); (4) o aparelho é o **computador da loja**. Decorrência do item 1: quem atende o balcão cadastra o casco do cliente e recebe sem etiqueta (seção 5). Gavetas e linha reta na seção 12. Ramo `gavetas/linha-reta`, aguardando o Jow aprovar a publicação.
- 14/12/2026 23:54 — **Jow aprovou a publicação** do ramo `ensaio/primeiro-dia` na produção: cilindro sem localização volta do cliente; troca do motorista sem medir (correção da seção 5); cilindro que voltou da rota aparece na hora para o estoque; cobrança com o nome do cliente; botões principais por função; cilindro separado fica com o pedido; aviso sem sinal em português sem duplicar na nova tentativa. Continuam com o Jow: função da Alzira, exceção da gestão no contrato, reposição R$ 3.000 x indenização R$ 2.000, função Produção (Josué e Matheus), "Sem localização" x "Extraviados" e banco de testes separado.
- 14/12/2026 (noite) — Cenários do PDF de redesenho (cópia da produção, clientes fictícios). Corrigido no ramo `ensaio/primeiro-dia`, aguardando o Jow aprovar a publicação: cilindro separado fica com o pedido (seção 10); sem sinal a tela avisa em português e a nova tentativa não duplica. **A decidir pelo Jow:** a gestão consegue entregar cilindro da Play sem contrato assinado (exceção antiga do código, usada por 17 testes; contradiz a seção 6) e a Alzira está como gestão.
- 14/12/2026 — Ensaio do primeiro dia (cópia da produção, celular de cada função). Pedido do Jow: botões principais maiores e no lugar de cada função. Propostas que aguardam o Jow aprovar a publicação: (1) cilindro sem localização pode voltar de um cliente; (2) troca do motorista sem medir, em transporte até o estoque medir (correção da seção 5); (3) cilindro que voltou da rota aparece na hora para o estoque; (4) mensagem de cobrança com o nome do cliente. A confirmar: função da Alzira (em produção está como Gestão, a seção 5 diz coordenação e cobrança, sem abonar), funções do Josué e do Matheus (montagem e personalização não existem no sistema), contrato com reposição de R$ 3.000 e termo das Configurações com indenização de R$ 2.000, e a pressão de cheio de 200 bar em todos os tamanhos.

- 14/12/2026 — Decisões do Jow: (1) insumos e catálogo inicial da decoração com as fotos do Drive e o custo do Gestor; (2) **sem regra de preço mínimo do hélio** na decoração.
- 14/12/2026 — Decisões do Jow: (1) catálogo do caderno com 64 modelos ilustrados, 51 ativos e 13 desativados até ter o custo dos itens fora do Gestor; (2) vinil a R$ 2,50 por peça até confirmar o custo; (3) publicar a correção que leva o custo novo do insumo aos modelos do catálogo; (4) tudo o que a decoração consome vira insumo, com o custo num lugar só.
- 14/12/2026 — Pedido do Jow: (1) contrato a 1 toque; (2) fluxo começa sempre pela Nova OS, 1 OS por pedido; (3) Kanban do dia para a logística (Preparar · Pronto p/ sair · Na rua · Entregue); (4) rota em turnos com corte automático: manhã pronta até 10:00 e entregue até 12:00, senão vai para a tarde, e um pedido não trava o outro (seção 10); (5) decoração volta ao escopo como catálogo com fotos, separação e números (seção 11), revertendo o item (3) de 07/12/2026. Valores padrão a confirmar: tarde 14:00/18:00, coleta sem nota, tipos de decoração.
- 07/12/2026 — Decisão do Jow: (1) cadastro inicial de cilindro permite qualquer situação real (cheio — ex.: recém-chegado da White Martins —, vazio, parcial, no fornecedor, em manutenção ou bloqueado) tanto para Estoque quanto Gestão, sem exigir motivo obrigatório nem bloquear cheio; (2) modal de Novo Contrato lê prazo e valor da diária dinamicamente dos parâmetros salvos; (3) remover o módulo Orçamentos do menu lateral mantendo o sistema enxuto e focado em Cilindros, Rotas/OS, Clientes/Contratos e Gestão; (4) fluxo de criação explícito (`+ Nova OS`, `+ Novo cilindro`, `+ Novo cliente`, `+ Novo contrato`, `Encher cilindro`).
- 07/12/2026 — Regime de Troca Livre vs Comodato: clientes podem operar em `comodato` (padrão, 5 dias livres + diária), `troca_livre` (somente a gestão pode liberar; exige contrato assinado e pedido no Gestor, mantém custódia completa, sem cobrança automática de diária) ou `casco_cliente` (cilindro próprio do cliente trazido para enchimento).
- 06/12/2026 — Decisão do Jow: cadastro e edição de cliente exigem endereço completo obrigatório (**rua, número, CEP, bairro, cidade, estado e país**).
- 06/12/2026 — Decisões do Jow: (1) nenhuma migração altera a diária salva; (2) prazo termina em `recolhido_em` (dia da recolha); (3) ERP é o Gestor, nº do pedido obrigatório em entrega/troca (máx. 40 chars); (4) OS sequencial (`OS-00001`) para todo atendimento; (5) medir TMA e SLA de entrega/retirada em horas úteis (24h/48h); (6) criar Caça-cilindros; (7) tela inicial inteligente "Hoje" em 3 níveis com dono por item; (8) diária em conta corrente (`diarias_lancamentos`) e ambiente preview isolado (`DB_DEMO`).
- Dez/2026 — Gestão do sistema detalhada em GESTAO.md (10 níveis).
- Dez/2026 — Só cilindros e gás, sem decoração e sem Olist. 5 dias livres, R$ 30/dia, fim de semana passa para segunda. Gás medido no manômetro (bar). O gás que sobra é da Play. Tamanhos oficiais confirmados (0,5 · 1 · 1,5 · 2,2 · 2,8 · 5,3 · 7,8). Prorrogação, abono, data passada e encerramento com cilindro no cliente: só o Jow.
