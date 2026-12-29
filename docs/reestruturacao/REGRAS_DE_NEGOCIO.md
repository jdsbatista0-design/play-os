# Regras de negócio da reestruturação

Complementa `REGRAS.md`, `GESTAO.md` e `MELHORIA_CONTINUA.md` da raiz, que continuam valendo. Cada regra abaixo está no servidor e tem teste.

## Pedido único
1. Toda venda é um pedido com número próprio: `PED-AAAA-000001` (pedido), `ORC-AAAA-000001` (orçamento), `OS-AAAA-000001`. A numeração é atômica e não repete.
2. Número do Gestor e do Olist são só referência opcional. Nenhuma tela exige.
3. O preço vem sempre do servidor (Pricing, catálogo, tabela de gás Final ou Especial). Preço enviado pelo navegador é ignorado e fica registrado na auditoria.
4. Desconto: a vendedora tem alçada `desconto_livre_pct` (hoje 0, ou seja, todo desconto pede aprovação). Acima da alçada vira aprovação com valor original, pedido, justificativa e solicitante.
5. O pedido guarda o preço do dia do fechamento. Mudar a tabela depois não muda pedido antigo.
6. Finalizar duas vezes (clique duplo, internet caindo) não cria dois pedidos: a chave de idempotência devolve o mesmo.
7. Cinco status separados: comercial, financeiro, fiscal, produção e logística. Nota fiscal nunca aparece como emitida sem referência.
8. Pagamento escolhido é **previsto**. Só o financeiro ou a gestão confirma. Sinal e saldo são pagamentos separados.
9. Orçamento vira pedido sem redigitar. Repetir pedido traz os itens com o preço de hoje.
10. Cancelar: antes da separação é direto; depois que a separação ou a produção começou, a vendedora só pede e a gestão aprova. Material separado volta ao estoque por uma tarefa do Álvaro. Pagamento já confirmado gera tarefa de devolução ou estorno para o financeiro. Pedido entregue não se cancela: registra-se devolução.

## Operação
11. O pedido vira tarefas só dos setores necessários: separação, personalização, montagem, contrato, expedição. Tarefas independentes andam juntas; uma tarefa bloqueada abre sozinha quando o que ela espera termina.
12. Cada tarefa tem setor, responsável (função ou pessoa), prazo, prioridade e status: bloqueada, pendente, em andamento, pausada, aguardando, concluída, cancelada. Tempo gasto é registrado.
13. Na separação de gás, o Álvaro escolhe o cilindro físico: precisa ser da capacidade vendida, da Play, na loja, cheio e disponível. A vendedora vende só a capacidade.
14. Gás em comodato sem contrato assinado gera tarefa de contrato; a saída espera a assinatura.
15. Expedição de rua cria a parada na rota de sempre. A tarefa acompanha a rota: em rota, frustrado (aguardando), reagendado (nova data vai para o pedido), concluído (pedido entregue). Só a rota conclui a entrega; a gestão pode forçar.
16. Solicitar material: falta, perda ou defeito. A tarefa espera e volta sozinha quando o estoque entrega. Clique duplo não pede duas vezes. Perda é registrada uma vez; acima de `perda_limite_reais` (R$ 50) vai para aprovação. Não gera cobrança ao cliente.
17. Reposição entregue sai do estoque e entra no custo realizado do pedido. Sobra utilizável devolvida volta ao saldo e sai do custo.

## Estoque local de materiais
18. O saldo é **local do Play OS e não está sincronizado com ERP**; a tela diz isso.
19. Saldo em unidades; pacotes fechados contados à parte. 50 unidades avulsas não viram um pacote para revenda.
20. Pedido confirmado reserva; separação baixa; cancelamento antes libera a reserva. Cada passo tem chave única e não baixa duas vezes.
21. Ninguém edita saldo direto. Ajuste só por inventário aprovado; correção só por estorno. Movimento nunca é apagado.
22. Dois movimentos ao mesmo tempo sobre o mesmo saldo: um passa, o outro recebe "Outra pessoa movimentou este material agora". O saldo nunca fica negativo por concorrência.
23. Inventário cego: quem conta não vê o saldo do sistema. Diferença vai para a gestão; o estoque não aprova o próprio ajuste.
24. Custo do material e importação do catálogo são só da gestão.

## Comercial
25. Cada cliente tem uma vendedora. Cliente sem dono pode ser assumido; tirar de outra vendedora é só com a gestão.
26. Toda oportunidade aberta precisa de próxima ação e data. Perder pede motivo (preço, prazo, concorrência, falta de produto, sem retorno, desistência, outros). Telefone repetido em lead é barrado.
27. Lead vira cliente sem redigitar (nome, telefone, origem e vendedora vêm junto). O cadastro único continua exigindo endereço e barrando CPF/CNPJ repetido.
28. Recompra pela mediana dos intervalos reais de compra: hora de recomprar (antecedência de 3 dias), esfriando (1,5× o intervalo), inativo (90 dias sem compra).
29. Metas: só a gestão define, por mês, por empresa ou vendedora e por categoria. O realizado vem dos pedidos confirmados.

## Cilindros e contratos (regras já existentes, mantidas)
30. Capacidades: 0,5 · G 1,0 · PC 1,5 · PP 2,2 · Q 2,8 · R 5,3 · T 7,8 m³.
31. Cilindro que volta exige leitura do manômetro. Com leitura, o residual em m³ fica registrado para a Play (sem crédito ao cliente). Zero medido é zero. "Não medi" exige motivo, fica sem número e vira pendência da gestão.
32. Diária: 5 dias livres, depois R$ 100/dia, editáveis no Pricing; contrato assinado guarda o valor dele. Coordenação marca cobrado; só financeiro ou gestão marca pago.
33. Prorrogação e abono só pela gestão, com motivo. Prazo que cai no fim de semana vai para segunda, igual no contrato e no comodato.

## Gestão
34. Central executiva só para a gestão. Cada número diz de onde vem. Venda registrada, recebimento confirmado e nota emitida aparecem separados. Gás disponível é estimativa pela leitura, não pesagem, e está escrito assim.
35. Uma fila de aprovações para tudo, incluindo os pedidos de prorrogação de contrato. Aprovar, recusar ou pedir explicação.
36. Custos e margens são removidos das respostas da API para quem não é gestão, não só escondidos na tela.
