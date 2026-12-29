# Instruções de atualização e plano de reversão

Nada disto foi executado. A publicação depende do sim do Jow.

## O que muda na produção
- Código do Worker `play-os` (ramo `reestruturacao/v6`).
- Banco D1 `2e86d975-12ce-4ae7-a5c2-908fa860778b`: versão 39 → 40. Só cria tabelas, colunas, índices e gatilhos novos. Não apaga nem reescreve nada.

## Antes de publicar
1. Rodar `npm test` no ramo: as duas rodadas precisam dar 0 falhas (hoje 177/177 nas duas).
2. Anotar a hora exata (UTC) e marcar um ponto de restauração do D1:
   `wrangler d1 time-travel info play-os` (guarda o bookmark atual).
3. Anotar a versão atual do Worker: `wrangler deployments list` (a publicada em 29/12/2026).
4. Fazer fora do horário de movimento (manhã cedo ou domingo).

## Publicar
1. Juntar o ramo ao `main` (merge) ou publicar direto do ramo: `wrangler deploy`.
2. Abrir o sistema uma vez logado como gestão: o primeiro acesso roda a migração v38 sozinho (`meta.versao` passa a 40).
3. Conferir em leitura: `SELECT valor FROM meta WHERE chave='versao'` → 40; `SELECT COUNT(*) FROM vendas` → 0; contagens de clientes, cilindros e contratos iguais às de antes.
4. Remover o token antigo do Olist dos parâmetros e decidir sobre o usuário "kayano".
5. Gestão: Estoque › "Criar a partir do catálogo"; Comercial › Metas do mês; conferir parâmetros novos (ver `PENDENCIAS.md`).
6. Teste de fumaça com um pedido real pequeno (um pacote, retirada na loja) do começo ao fim.

## Reverter

**Caso 1 — problema na tela ou no código, dados íntegros (o mais provável):**
`wrangler rollback` para a versão publicada em 29/12/2026. O banco v40 é compatível com o código antigo porque as mudanças são só adições: o código antigo ignora tabelas e colunas novas. Ao subir, o código antigo roda a própria migração (também só aditiva) e marca a versão 39; publicar de novo o ramo novo volta para 40 sem perder nada. Pedidos feitos na Nova Venda ficam guardados nas tabelas novas, mas não aparecem nas telas antigas enquanto o código antigo estiver no ar.

**Caso 2 — dado errado gravado pelo código novo:**
Não apagar nada. Corrigir com estorno (estoque) ou cancelamento com motivo (pedido). Toda alteração tem auditoria e linha do tempo.

**Caso 3 — banco corrompido (último recurso):**
`wrangler d1 time-travel restore play-os --bookmark=<bookmark anotado>` volta o banco ao ponto antes da publicação. **Perde tudo o que foi lançado depois** (vendas, operações de cilindro, rotas). Só com o sim do Jow e depois de exportar o que entrou no período.
