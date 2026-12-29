# Estrutura do banco (D1) — versão 40

Migração **só aditiva**: `CREATE TABLE IF NOT EXISTS` e `ADD COLUMN`. Nenhuma tabela é apagada, nenhum dado é reescrito. Roda sozinha no primeiro acesso depois do deploy (`src/esquema.js` → `migrarV38` em `src/esquema_v38.js`) e marca `meta.versao = 40`. A produção está na 39 (publicada em 29/12 com notas assinadas e contrato por cilindro); a 40 é a 39 mais as tabelas da reestruturação.

## Tabelas que já existiam (v39, preservadas)

meta, parametros, usuarios, sessoes, tentativas, clientes, cilindro_tipos, cilindros, comodatos, prorrogacoes, movimentos, cilindro_operacoes, cilindro_inspecoes, rotas_paradas, inventario_sessoes, inventario_itens, contratos, contrato_cilindros, contrato_eventos, contrato_modelos, auditoria, decor_insumos, decor_cotacoes, decor_cotacao_itens, pricing_itens, catalogo_produtos, catalogo_modelos, catalogo_fontes, catalogo_selecoes, os_producao, diarias_lancamentos, ordens_servico, caca_tentativas, cilindros_provisorios, prorrogacao_pedidos, notas_assinadas, contrato_assinaturas e as demais da v39. A tabela `pedidos` do Olist que existe em produção também fica como está.

## Tabelas novas

| Tabela | Para que serve | Campos principais |
|---|---|---|
| numeracao | Sequência atômica por série e ano | serie (PED, ORC, OS), ano, ultimo |
| vendas | O pedido único | numero, cliente_id, vendedor_id, tabela_preco, 5 status, entrega_*, subtotal, desconto, total, custo_previsto, custo_realizado, valor_confirmado, pedido_gestor, pedido_olist, id_externo, sincronizado_em, chave_idempotencia |
| venda_itens | Cada item com preço congelado | tipo, referencia, quantidade, unidade, fator_unidades, enchimento, modalidade_gas, capacidade, preco_tabela_unit, preco_unit, desconto, total, custo_previsto, ficha_json, config_json, natureza, status, id_externo |
| venda_pagamentos | Previsto × confirmado | forma, tipo (sinal, saldo…), valor, vencimento, status, confirmado_por, confirmado_em, comprovante, id_externo |
| venda_eventos | Linha do tempo imutável (gatilhos bloqueiam UPDATE e DELETE) | dimensao, acao, de, para, detalhe, usuario_id |
| tarefas | Trabalho por setor | setor, status, depende_de, responsavel_funcao, responsavel_id, prazo, prioridade, aguardando_motivo, minutos_gastos, detalhe_json |
| aprovacoes | Exceções da gestão | tipo, status, original_json, solicitado_json, impacto_valor, motivo, prazo, solicitante_id, decisor_id |
| estoque_itens | Material local | sku, codigo_barras, descricao, categoria, marca, cor, tamanho, unidades de compra e consumo, qtd_por_embalagem, localizacao, minimo, saldo_unidades, pacotes_fechados, reservado_unidades, custo_unit, curva_abc, id_externo, sistema_origem, sincronizado_em |
| estoque_movimentos | Todo movimento, nunca apagado (gatilho) | item_id, tipo, unidades, pacotes, origem, destino, motivo, venda_id, tarefa_id, os_id, aprovacao_id, estorno_de, custo_unit, chave_idempotencia, usuario_id, em |
| inventario_materiais / _itens | Inventário cego de materiais (separado do de cilindros) | filtro_json, cega, status, responsavel_id, aprovacao_id; por item: saldo_sistema, contado, contado_em |
| crm_oportunidades | Funil | cliente_id ou lead_nome/telefone/origem, vendedor_id, etapa, proxima_acao, proxima_acao_em, motivo_perda, venda_id |
| crm_atividades | Contatos | cliente_id, oportunidade_id, canal, resultado, obs, retorno_em, usuario_id |
| metas | Metas mensais | mes, usuario_id (vazio = empresa), categoria, valor |

## Colunas novas em tabelas existentes

- usuarios: `funcoes_extra`
- clientes: `origem`, `classificacao`, `id_externo`, `sistema_origem`, `bloqueado`
- ordens_servico, os_producao, decor_cotacoes, catalogo_selecoes, contratos, comodatos: `venda_id`
- rotas_paradas: `venda_id`, `tarefa_id`

## Parâmetros novos (gestão ajusta em Configurações)

| Chave | Valor inicial | Observação |
|---|---|---|
| hora_mao_obra_custo | 35 | **Provisório.** Custo interno da hora, separado do valor comercial (R$ 80). Precisa do número real. |
| perda_limite_reais | 50 | Perda acima disso vai para aprovação |
| recompra_antecedencia_dias | 3 | Avisar antes do ciclo |
| recompra_esfriando_fator | 1.5 | Passou 1,5× o intervalo habitual |
| recompra_inativo_dias | 90 | Sem compra há 90 dias |

## Índices novos

vendas (cliente, status, vendedor, entrega, orçamento), venda_itens, venda_pagamentos (venda e status), venda_eventos, tarefas (fila, status, venda, responsável), aprovações (status e alvo), estoque (busca, movimentos por item, venda e tipo), crm (vendedora, cliente), clientes (telefone, documento).
