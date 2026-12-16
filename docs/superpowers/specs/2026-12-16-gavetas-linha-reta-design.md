# Gavetas e linha reta — desenho (16/12/2026)

## Por quê
O Jow testou o Play OS antes de liberar para a equipe e achou: muito botão, muita informação, fluxo travado sem saber por onde seguir. O funcionário precisa seguir uma linha reta, com cada assunto numa gaveta separada. A equipe ainda não usa o sistema (o Jow só libera quando terminarmos).

Medido na cópia (16/12): a janela Nova OS mostra 54 a 75 botões e campos e cerca de 600 palavras numa tela só; o mesmo assunto tem cinco portas; listas vazias não dizem o que fazer (casco da Aline, retirada sem dono).

## Decisões do Jow (16/12/2026 09:48)
- **Balcão: os dois.** Quem estiver livre (vendedora ou Álvaro) entrega o cilindro na mão do cliente e registra. A vendedora ganha permissão de balcão (entregar, trocar, receber devolução); encher, carga e inventário continuam com o estoque.
- **Produção:** Josué e Matheus ganham uma gaveta só com a decoração (separar material).
- **Alzira:** passa para Coordenação / Cobrança (feito em produção em 16/12, com auditoria).
- **Aparelho:** computador da loja. Desenho para tela de computador (1366×768), botões grandes, leitor de código como teclado (bipar = digitar + Enter); o celular continua funcionando.

## Metas
- Cada função entra e vê só as suas gavetas; em cima, uma próxima tarefa com um botão.
- Dentro da gaveta, uma pergunta por tela, no máximo 6 opções grandes, botão principal sempre no mesmo lugar, "passo X de Y".
- Nenhuma tela sem saída: lista vazia explica e oferece o próximo passo (cadastrar agora, bipar o código, cilindro sem etiqueta).
- O bloqueio aparece no passo certo com o caminho para resolver (contrato: enviar o link).

## Fora do escopo (agora)
- Mudar regras do servidor além das permissões acima. Contrato, nota, corte, reserva e idempotência ficam como estão e os testes continuam valendo.
- Trabalho offline, nova tela de motorista (a rota já tem botões grandes), números da gestão.

## Anti-metas
- Esconder um bloqueio até o fim do fluxo.
- Duas portas para o mesmo assunto na tela do funcionário.
- Perder o que a pessoa digitou ao voltar um passo.

## Gavetas por função
| Função | Gavetas |
|---|---|
| Vendas (Karen, Dani) | Balcão · Pedido para entrega · Pedidos · Contratos |
| Estoque (Álvaro) | Balcão · Separar · Receber · Encher |
| Motorista (Wagner) | Minha rota |
| Coordenação (Alzira) | Cobrar · Contratos · Prazos |
| Produção (Josué, Matheus) | Decoração |
| Gestão (Jow, Bruno) | todas as gavetas + as telas completas de hoje (Rotas, Cilindros, Clientes, Contratos, Gestão, Decoração) |

## Abordagens
1. **Camada nova de telas passo a passo por cima da mesma API (escolhida).** Rápida, mantém regras e testes do servidor, permite deixar as telas completas só para a gestão durante a virada.
2. Reescrever o front inteiro como páginas por gaveta: mais limpo, mas joga fora telas que funcionam e atrasa a liberação.
3. Simplificar a janela atual escondendo campos: continua sendo uma tela com muitas decisões; não é linha reta.

## Linhas retas da fase 1
- **Balcão** (cliente aqui agora): cliente → o que ele quer (levar cheio · trocar o vazio · devolver · casco dele) → cilindros (bipar/digitar, lista do cliente, sem etiqueta) → leitura do manômetro na volta (ou "não medi" com motivo) → contrato (enviar link; não conclui sem assinatura) → nº do pedido no Gestor → conferir → registrar (`POST /api/operacoes/lote`).
- **Pedido para entrega** (rota): cliente → o que ele quer (entregar · trocar · buscar de volta · casco dele) → tamanhos/cilindro que volta → quando (só janelas válidas) → nº do pedido → contrato (pode enviar; o pedido nasce e só não sai sem assinatura) → conferir → criar (`POST /api/os/rota`).
- **Separar** (estoque): fila de pedidos a separar → para cada item, bipar o cilindro do tamanho pedido → concluir (`POST /api/os/:id/separacao`).
- **Receber** (estoque): o que voltou da rota → leitura do manômetro → registrar; carga do fornecedor abre a tela que já existe.
- **Encher** (estoque): lista dos vazios e residuais, um botão por cilindro (tela de encher que já existe).
- Gavetas que reaproveitam telas: Pedidos, Contratos, Cobrar, Prazos, Minha rota, Decoração.

## Deixado para quem constrói
Textos exatos das perguntas, ícones, ordem fina dos passos quando a pergunta já foi respondida (ex.: cliente vindo de um atalho pula o passo 1).
