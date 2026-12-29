# Play OS — Diagnóstico inicial (29/12/2026)

Auditoria completa antes de qualquer mudança. Os relatórios detalhados, com arquivo:linha, estão em `auditoria/`:
A (backend, rotas, permissões, esquema), B (venda, OS, produção, catálogo, pricing), C (cilindros, contratos, diárias, indicadores, documentação), D (telas), E (ramo main × publicado).

## 1. Qual é a versão mais atual

- O que está no ar (Worker publicado em 27/12) **não está no GitHub**. É o ramo `melhoria/catalogo-pricing-os` (24/12) mais alterações locais feitas numa máquina Windows em 8 arquivos. Foi extraído do próprio Worker e gravado como base do ramo `reestruturacao/v6` (commit 626887f). Nada se perdeu.
- O ramo `main` do GitHub (16/12) é **outra linha**, que se separou em 08/12. Tem 78 commits (gavetas, linha reta, menu por OS, regras de rota manhã/tarde, caderno de 64 modelos, correções de produção) que **não estão no ar**.
- Banco D1 de produção: esquema v37, quase sem uso real (6 clientes, 6 OS, 3 contratos, 465 cilindros, 10 usuários; só Jonathas e Dani entraram). Isso reduz muito o risco de migração.
- Testes: publicado passa 92/97 no esquema do código e só 50/92 no esquema de produção. `main` passa 175/175 nos dois.

**Decisão de base:** evoluir a versão publicada (é a que o briefing descreve: catalogo.js, Central de Pricing, produção por setor) e trazer de `main` só o que vale: as correções de bugs de produção, o teste no esquema de produção e as regras de rota.

## 2. O problema raiz

O sistema foi construído em torno da **OS de cilindro**, com o pedido de verdade vivendo no Gestor. Não existe entidade Pedido nem valor de venda no Play OS. A venda fica espalhada entre `ordens_servico`, `rotas_paradas`, `os_producao`, `cilindro_operacoes` e dois orçamentos, ligada pelo texto livre `pedido_gestor`. Por isso:
- não dá para vender gás + balões + decoração num pedido só (uma OS = um cilindro + uma decoração, sem valor);
- não existe faturamento, ticket, margem realizada nem meta calculada da operação;
- o sistema não opera sem o número do Gestor (6 pontos obrigatórios).

## 3. Funcionalidades completas e boas (preservar)

- Controle patrimonial de cilindros: estado novo (localização × condição × situação comercial) com transições protegidas, histórico imutável, operações idempotentes, leitura em bar com "não medi" justificado, enchimento só a partir de cilindro de origem, QR, inventário por QR, cilindros provisórios.
- Contrato eletrônico com hash, IP, aceite de entrega técnica; prazo com regra de fim de semana; conta corrente da diária; pedido e aprovação de prorrogação; alçadas com registro de tentativas negadas.
- Central de Pricing (ar/gás/vazio por SKU), catálogo com 1.573 produtos e 260 modelos, fontes, recálculo de preço no servidor na seleção do catálogo, semáforo de margem.
- Esteira `os_producao` (separação → personalização → montagem), roteirizador, modo motorista com Maps/WhatsApp/foto, busca global, Hoje por dono.

## 4. Incompletas, quebradas, duplicadas, desconectadas

**Quebradas (confirmadas):**
1. Gás + decoração com retirada na loja e cilindro escolhido: erro 400 sempre (assinatura errada de `registrarOperacaoLote`).
2. Aprovação do orçamento pelo cliente: 403 sempre (cabeçalho diferente).
3. Enviar contrato grava coluna que não existe.
4. Excluir contrato: rota DELETE não existe.
5. Cliente com CPF grava tipo que a produção recusa ("Erro interno"); marcar diária paga sem `pedido_olist` falha em produção.
6. Vendedora não chega à Produção (a navegação devolve ao Catálogo).
7. Prorrogação quando o prazo caiu no fim de semana: contrato e cobrança divergem até 2 dias.

**Duplicadas:** 3 mecanismos de orçamento (códigos ORC- colidem), 4 bases de preço/custo, comodato × contrato (dois prazos), `movimentos` × `cilindro_operacoes`, dois modelos de estado do cilindro, OS mostradas em 6 lugares, cilindros em 7, contratos em 6, `centralHoje` × `filaDoDia`. Tabelas legadas sem uso: frota, saidas, saida_itens, eventos, envases, recebimentos, remessas, renovacoes, lancamentos.

**Desconectadas:** cotação de decoração aprovada nunca vira OS; montagem e personalização não recebem nada no Hoje; motorista e vendas não têm Hoje; preço de gás (tabelas Final/Especial) não é usado em lugar nenhum.

## 5. Riscos de controle (o que o briefing proíbe e hoje acontece)

- Vendedora define preço livre: `valor_manual` e `desconto` sem limite nem aprovação, mesmo abaixo do custo; taxa de entrega manual; texto e valores do contrato editáveis; marca orçamento como "aprovado" sem o cliente.
- Estoque altera preço de venda do catálogo, contornando o Pricing.
- Custo vaza para quem não é gestão (`custo_pacote` na API, auditoria com custos para o financeiro).
- Estoque, vendas e coordenação conseguem lançar "pago" de qualquer valor e zerar diária (abono disfarçado).
- Montagem, personalização e motorista leem CPF/CNPJ, endereços e contratos completos.
- Sem proteção real contra clique duplo em OS, orçamento e seleção.
- Permissões amarradas ao nome da função; ninguém acumula funções.

## 6. Divergências entre documentação e código

- Diária: código, REGRAS.md e teste usam R$ 30; a decisão de 28/12 é R$ 100, editável no Pricing. Contratos têm R$ 30 fixo no texto.
- REGRAS.md diz "sem decoração"; a decoração voltou sem registro de decisão. GESTAO.md marca como inexistentes coisas que já existem e cita três tabelas de gás (são duas). MELHORIA_CONTINUA.md parou no esquema v28.

## 7. Estoque de materiais

Não existe. Só cilindro e gás têm controle. Balões: só a marcação manual de esgotado e um texto congelado do Gestor. Sem reserva, baixa, perda ou inventário.

## 8. Desempenho e manutenção

Página única de 785 KB (92% JS montando HTML em texto, 1.429 estilos inline, ~46 KB de código morto), 854 KB de dados do catálogo dentro do Worker, catálogo inteiro lido a cada filtro, toda navegação carrega duas vezes (30 requisições por clique na Gestão), 40 fontes Google bloqueando a abertura para todos.
