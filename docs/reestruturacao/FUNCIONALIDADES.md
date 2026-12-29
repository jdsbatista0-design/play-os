# Funcionalidades — preservadas, implementadas e consolidadas

Ramo `reestruturacao/v6`. Base: código publicado em 27/12/2026 (commit 626887f). Nada foi apagado do banco nem do código que já funcionava.

## 1. Preservadas (continuam como estavam)

- Cilindros: cadastro individual, QR Code, propriedade, custódia, localização, condição, leitura de manômetro (bar → m³), inspeções e validade de teste, inventário de cilindros, caça-cilindros, provisórios, histórico.
- Operações de cilindro: entrega, troca, devolução, recolhimento, enchimento e transferência de gás, carga do fornecedor com nota, uso interno, extravio e localização.
- Contratos e comodatos: contrato-mãe, assinatura pública, renovação, prorrogação, diárias, alertas de vencimento, cobrança pela coordenação.
- Rota e motorista: paradas, em rota, frustrado, reagendado, conclusão com foto e evidência, entregas por aplicativo.
- Catálogo digital, 260 decorações, 88 fontes, Estúdio IA, simulador, seleções enviadas ao cliente, Central de Pricing.
- Ordens de serviço antigas e esteira de produção antiga (para os pedidos abertos antes da troca).
- Hoje (centralHoje), Saúde & Balanço, Operação & Prazos, auditoria, usuários e permissões.

## 2. Implementadas (novas)

| Área | O que entrou | Onde |
|---|---|---|
| Pedido único | Nova Venda em 7 etapas, qualquer mistura de itens num pedido, numeração própria PED/ORC/OS por ano, finalização segura contra clique duplo, preço sempre calculado no servidor | `src/vendas.js`, menu Vendas |
| Status | 5 dimensões separadas (comercial, financeiro, fiscal, produção, logística) e linha do tempo imutável | `vendas`, `venda_eventos` |
| Pagamento | Previsto × confirmado; só financeiro/gestão confirma | `venda_pagamentos` |
| Tarefas | Pedido vira tarefas por setor com dependências; Minha fila com iniciar, pausar, aguardar, concluir; distribuição pela coordenação | `src/tarefas.js`, Produção › Minha fila |
| Separação | Estoque escolhe o cilindro físico pela capacidade vendida | `tarefas.js` |
| Solicitar material | Falta, perda ou defeito; tarefa espera e volta sozinha; perda acima do limite vai para aprovação; reposição entregue entra no custo | `tarefas.js`, `estoque.js` |
| Devolver sobra | Produção devolve material não usado; volta ao saldo e sai do custo | `tarefas.js` |
| Expedição | Liga o pedido à rota existente; reagendamento atualiza a data do pedido | `tarefas.js`, `operacoes.js` |
| Estoque local | Itens com SKU, pacote × unidade, reserva, separação, consumo, perda, devolução, estorno, idempotência e trava de concorrência; aviso "saldo local, não sincronizado" | `src/estoque.js`, menu Estoque |
| Inventário cego | Quem conta não vê o saldo; diferença vira aprovação da gestão | `estoque.js` |
| Custo realizado | Materiais que saíram + perdas + reposições − devoluções + custo previsto de gás e serviços | `estoque.js` |
| Comercial | Carteira por vendedora, recompra pela frequência real, funil com próxima ação obrigatória, motivos de perda, rotina diária, metas, lead vira cliente sem redigitar | `src/crm.js`, menu Comercial |
| Aprovações | Uma fila para todos os tipos, incluindo prorrogação de contrato; aprovar, recusar, pedir explicação; funciona no celular | Vendas › Aprovações |
| Central executiva | As 10 perguntas do dono, com período e origem de cada número; venda registrada × recebida × nota | `src/gestao.js`, Gestão › Central executiva |
| Navegação | 11 módulos na ordem do briefing, cada perfil vê só os seus | `src/pagina.html` |
| Busca global | Cliente por nome, telefone ou CPF/CNPJ; pedido; orçamento; OS; produto/SKU; cilindro; contrato; cada grupo conforme a permissão | `/api/buscar` |
| Hoje | Passa a mostrar pedido atrasado ou do dia, tarefa parada, decisões da gestão e retornos do comercial | `src/os.js` |
| Segurança | Custos e margens removidos das respostas da API para quem não é gestão; montagem, personalização e motorista não leem clientes nem contratos; funções acumuláveis com autorização | `src/index.js`, `src/acesso.js` |

## 3. Consolidadas (o que era duplicado ou desencontrado virou um só)

- Número do Gestor deixou de ser obrigatório em toda parte (Nova OS, rota, Enviar p/ Álvaro). Vira referência opcional.
- Prorrogação de contrato e de comodato usam a mesma conta de prazo (fim de semana empurra para segunda nos dois).
- Diária: uma regra só (R$ 100, 5 dias livres, editável no Pricing); contrato assinado guarda o valor dele.
- Aprovações: os pedidos de prorrogação antigos aparecem na mesma fila das aprovações novas, sem tela paralela.
- Hoje: um só painel para tudo o que é urgente, em vez de cada tela nova ter o seu.
- Menu: Clientes foi para dentro de Comercial; Contratos virou módulo próprio; Equipe e Preços foram para Configurações; Minha fila e a esteira antiga ficam juntas em Produção.

## 4. Convivência temporária

A Nova OS e a esteira antiga continuam funcionando para pedidos já abertos. A proposta é a equipe passar a usar só a Nova Venda depois da publicação; a esteira antiga sai do menu quando não houver mais OS aberta nela.
