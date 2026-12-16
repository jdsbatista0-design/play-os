# Gavetas e linha reta — plano de implementação

> Execução: nativa, nesta sessão, tarefa por tarefa, teste antes do código, um commit por mudança, ramo `gavetas/linha-reta`.

**Goal:** cada função entra no Play OS, vê só as suas gavetas e faz cada tarefa numa linha reta, uma pergunta por tela.

**Architecture:** camada nova em `src/pagina.html` (gavetas, início por função e um motor de passo a passo) que chama a mesma API de hoje. No servidor muda só permissão: balcão para vendas e função Produção. As telas completas continuam para a gestão.

**Tech Stack:** Worker Cloudflare + D1 (JS puro), página única `src/pagina.html`, testes `node --test` (servidor com SQLite em memória; tela em `vm`, como em `teste/cenarios_pdf_p0.test.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-16-gavetas-linha-reta-design.md`

## Global Constraints
- Não alterar `teste/regras_negocio*`; `npm test` inteiro verde em cada commit.
- Regras do servidor (contrato, nota, corte, reserva, idempotência) não mudam; só permissões de balcão e Produção.
- Tela de computador primeiro (1366×768); leitor de código = teclado (Enter confirma); celular continua funcionando.
- Uma pergunta por tela, no máximo 6 opções grandes, botão principal no rodapé, "passo X de Y".
- Sem nome fixo de pessoa na interface (teste 4.3).

## Review Focus
1. Cliente sem contrato assinado no Balcão com cilindro da Play: o passo Contrato mostra o motivo e o botão de enviar o link; "Registrar" não aparece até assinar.
2. Lista vazia (cliente sem cilindro registrado, casco que nunca entrou): a tela oferece bipar/digitar o código, "sem etiqueta" e cadastrar agora.
3. Voltar um passo não apaga o que foi digitado; sair pede confirmação só se já houver dado.
4. Erro do servidor no fim (ex.: cilindro separado para outro pedido) volta ao passo do cilindro com a mensagem, sem perder o resto.
5. Leitor de código: o campo de código já vem focado e Enter adiciona o cilindro.

---

### Task 1: Permissões — balcão para vendas e função Produção
**Files:** `src/acesso.js`, `src/operacoes.js`, `src/decoracao.js`; Test: `teste/gavetas_permissoes.test.mjs`
**Produces:** permissão `balcao` (vendas); funções `producao` (+ `montagem`, `personalizacao` como apelidos) com permissão `producao_decor`.
- [ ] Testes: `vendas troca no balcão com contrato assinado` (lote troca → 200, volta na Play, saída no cliente); `vendas não enche cilindro` (preparacao → 403); `produção vê e marca a separação da decoração`; `produção não cria pedido nem movimenta cilindro` (os/rota → 403, lote → 403).
- [ ] Ver falhar; implementar `balcao` em `registrarOperacaoLote` e em `registrarOperacao` (entrega/troca/retirada/devolucao) e `producao_decor` em `podeSepararDecor`; ver passar; commit.

### Task 2: Gavetas e início por função
**Files:** `src/pagina.html`; Test: `teste/gavetas_tela.test.mjs`
**Produces:** `gavetasDoUsuario(eu) -> string[]`, `GAVETAS[id] = { titulo, sub, ic, contagem() }`, aba `gaveta` com `S.gaveta`, `telaInicioGavetas()`.
- [ ] Testes: vendas → `['balcao','pedido','pedidos','contratos']`; estoque → `['balcao','separar','receber','encher']`; motorista → `['rota']`; coordenação → `['cobrar','contratos','prazos']`; produção → `['decoracao']`; gestão → todas.
- [ ] Menu do funcionário = Início + gavetas; gestão = gavetas + telas completas. Início do funcionário = próxima tarefa (primeiro item do Hoje dele) + gavetas com contagem, sem números da gestão.
- [ ] Ver falhar, implementar, ver passar, commit.

### Task 3: Motor da linha reta + Balcão
**Files:** `src/pagina.html`; Test: `teste/gavetas_tela.test.mjs`
**Produces:** `S.lr = { fluxo, passo, d, salvando, erro }`; `LR_FLUXOS.balcao = { titulo, passos(d), payload(d) }`; `abrirLinha(fluxo, d)`, `lrSet(campo, valor, avancar)`, `lrContinuar()`, `lrVoltar()`, `lrSair()`, `telaLinha()`.
- [ ] Testes: passos de cada assunto (levar, trocar, devolver, casco); `payload` da troca = `{modo:'troca', cliente_id, entradas:[{codigo, bar}], saidas:[{codigo}], pedido_gestor, idempotency_key}`; sem contrato e com cilindro da Play o passo `contrato` tem falta "Contrato assinado"; o passo do cilindro sem itens tem falta e mostra as saídas (bipar, sem etiqueta).
- [ ] Ver falhar, implementar, ver passar, commit.

### Task 4: Pedido para entrega
**Files:** `src/pagina.html`; Test: `teste/gavetas_tela.test.mjs`
- [ ] Testes: `payload` = corpo de `POST /api/os/rota` com `itens` por tamanho, troca com `cilindro_recolha`, retirada; passo `quando` só oferece janelas válidas (`proximaJanelaFx`).
- [ ] Ver falhar, implementar, ver passar, commit.

### Task 5: Separar, Receber e Encher
**Files:** `src/pagina.html`; Test: `teste/gavetas_tela.test.mjs`
- [ ] Testes: `LR_FLUXOS.separar.payload` = `{cilindros:{[itemId]:codigo}, concluir:true}`; `LR_FLUXOS.receber.payload` = lote `retirada` com a leitura.
- [ ] Filas: Separar (pedidos abertos com separação pendente), Receber (voltou da rota + carga do fornecedor), Encher (vazios e residuais, um botão por cilindro).
- [ ] Ver falhar, implementar, ver passar, commit.

### Task 6: Gavetas que reaproveitam telas
**Files:** `src/pagina.html`
- [ ] Pedidos (quadro do dia), Contratos, Cobrar (diárias), Prazos, Minha rota, Decoração (separação), cada uma abrindo a tela existente no estado certo; teste de que cada gaveta renderiza sem erro.
- [ ] Commit.

### Task 7: Simulação na cópia e ajustes
- [ ] Cópia da produção (clientes fictícios), 1366×768: Karen no balcão (troca, levar cheio sem contrato), Karen pedido para entrega, Álvaro separa e recebe, Alzira cobra, Josué decoração; fotos de cada tela; corrigir o que travar.

### Task 8: Documentos
- [ ] REGRAS.md (decisões de 16/12 com data), MELHORIA_CONTINUA.md, guia do primeiro dia.
