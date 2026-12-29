# Pendências reais

O que falta, o que depende de decisão e o que ficou de propósito para depois. Nada aqui está escondido como pronto.

## Dependem do Jow
1. **Publicar** (deploy do Worker + migração v38). Ver `ATUALIZACAO_E_REVERSAO.md`.
2. **Custo interno da hora de mão de obra** (`hora_mao_obra_custo`): está R$ 35 como valor provisório. O valor comercial (R$ 80) é outro parâmetro e não mudou.
3. **Alçada de desconto** (`desconto_livre_pct`): hoje 0%, ou seja, todo desconto vai para aprovação. Se a vendedora ou a coordenação tiver alçada, precisa do percentual.
4. **Tabelas de preço** além de Final e Especial (decorador, lojista, revenda, contrato, corporativo): a estrutura aceita, mas faltam os preços e as regras de quem pode usar cada uma. Nada foi inventado.
5. **Limite de perda** (`perda_limite_reais` = R$ 50) e parâmetros de recompra (3 dias, 1,5×, 90 dias): confirmar.
6. **Usuário admin "kayano"** em produção: não se sabe quem é e já entrou. Confirmar ou desativar.
7. **Token antigo do Olist** guardado em parâmetros: remover na publicação.
8. **Avisar a equipe** da regra da diária (coordenação marca cobrado, financeiro marca pago).

## Depois de publicar (operação)
9. Gestão roda "Criar a partir do catálogo" no Estoque e o Álvaro faz a primeira contagem: o saldo local começa em zero e só fica real depois disso.
10. Equipe passa a abrir pedido pela **Nova Venda**. A Nova OS e a esteira antiga continuam para o que já está aberto; sair do menu quando zerar.

## Parcial (funciona, mas não tudo o que o briefing descreve)
11. **Central logística (17):** a rota de sempre recebe os pedidos novos; não há ainda visão por calendário, região, veículo ou sugestão de roteiro.
12. **Catálogo modo cliente × interno (11):** o catálogo e o simulador foram preservados; a separação formal em dois modos e "duplicar modelo para o pedido" não foram feitas.
13. **Ficha técnica (12):** o pedido congela a ficha do modelo; revisão identificada de orçamento aprovado e margem por decoração na central ainda não.
14. **Inventário (13.3):** contagem cega por categoria, local ou itens; listas diárias por curva ABC e histórico de divergência ainda não.
15. **Gás (15.2):** central mostra disponível, valor, cobertura e vendido; recuperado, uso interno e perdas por período continuam no Balanço de Gás antigo, ainda não juntos na central.
16. **Segmentação (8.2):** a coluna de classificação existe; falta a tela para escolher o segmento e filtrar a carteira.
17. **Foto final da montagem e foto da personalização:** a tarefa tem campo de foto no servidor; o botão de anexar ainda não está na tela.
18. **Indicadores de produtividade e logística (19.2, 19.4)** além dos da central: tempo médio por etapa entra; retrabalho, entregas frustradas por período e tempo médio de entrega ainda não.

## Fora desta etapa por decisão do briefing
- Integração com ERP, Gestor, Olist, Tray, Agendor, HubSpot, emissor fiscal: nada foi ligado. Ver `INTEGRACAO_ERP.md`.
- Contabilidade, conciliação bancária e emissão de nota.
