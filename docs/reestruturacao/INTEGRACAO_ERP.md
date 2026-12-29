# Preparação para integração futura com ERP

**Nenhuma integração foi implementada.** Não há chamada externa, token, credencial ou resposta simulada. O Play OS funciona sozinho com os dados locais.

## O que já está pronto para receber um ERP

| Onde | Campos | Para quê |
|---|---|---|
| vendas | `id_externo`, `sincronizado_em`, `pedido_gestor`, `pedido_olist`, `status_fiscal` (pendente, aguardando_externo, emitido, cancelado) | Referência do pedido no ERP e situação fiscal com comprovação |
| venda_itens | `id_externo`, `natureza` | Item no ERP; natureza (produto ou serviço) separada para a classificação fiscal futura |
| venda_pagamentos | `id_externo`, `comprovante` | Título financeiro no ERP |
| estoque_itens | `id_externo`, `sistema_origem`, `sincronizado_em`, `codigo_barras`, `sku` | Produto no ERP; quando o ERP for o dono do saldo, o local passa a espelho |
| estoque_movimentos | `chave_idempotencia`, `estorno_de` | Cada movimento tem chave única: reenviar não duplica |
| clientes | `id_externo`, `sistema_origem`, `documento_limpo` | Cliente no ERP; casamento por CPF/CNPJ |
| todas as tabelas novas | `chave_idempotencia` ou chave única por operação | Processar a mesma mensagem duas vezes não gera efeito duplo |

## Onde o adaptador vai entrar

As regras ficam em módulos separados por assunto. O adaptador de um ERP entra **atrás** deles, sem mudar telas:

- `src/vendas.js` — pedido, itens, pagamentos, status. Ponto de envio: depois de `confirmarVenda` e de `confirmarPagamento`.
- `src/estoque.js` — saldo e movimentos. Ponto de leitura: `listarItens` (saldo oficial); ponto de envio: `movimentar`.
- `src/clientes_custodia.js` — cadastro único.
- `src/tarefas.js`, `src/crm.js`, `src/gestao.js` — não dependem do ERP.

Sugestão de forma, quando chegar a hora: uma tabela `integracao_fila` (evento, chave, carga, tentativas, situação, erro) gravada no mesmo lote da operação local, e um processo agendado do Worker que envia e marca `sincronizado_em`. Assim a venda nunca espera o ERP responder.

## Regras para quando integrar
1. Um só saldo oficial. Quando o ERP assumir o estoque, o saldo local vira espelho de leitura e a tela troca o aviso "local".
2. Status fiscal só vira "emitido" com a referência da nota vinda do emissor.
3. Pagamento só vira "confirmado" com confirmação real (financeiro ou retorno do banco/ERP).
4. Falha de integração não bloqueia venda nem operação; fica na fila com o erro visível para a gestão.
5. Credenciais só em segredos do Cloudflare (`wrangler secret put`), nunca no código ou em parâmetros.
