# Play Balão · Cilindros e Gás

Sistema de um setor só: quem recebe o gás, enche os cilindros, separa, faz o termo, entrega,
cobra ou renova o prazo e recebe de volta medindo o gás que sobrou.
Não fala com o Olist, não tem decoração e não roda nada sozinho (sem agendador).

Endereço: https://play-os.jdsbatista0.workers.dev (mesmo Worker e mesmo banco D1 `play-os` de antes).

## O que cada pessoa vê

| Função | Faz |
|---|---|
| Gestão | tudo, mais ajustes (prazo, diária, termo, tamanhos, pessoas), desconto, baixa, cilindro não devolvido e a 3ª renovação em diante |
| Cilindros e gás (Álvaro) | recebe gás, enche, separa, termo, entrega, retorno, renovação (até 2), pagamento das diárias, conferência, cadastro, indicadores |
| Entrega (Wagner) | o que tem para entregar e recolher, termo no papel, entrega e retorno |
| Vendas (consulta) | vê o estoque por tamanho e os clientes, pede cilindro (cria a saída) e cadastra cliente |

Montagem e personalização não entram mais: este sistema não tem decoração.

## Regras

- **Prazo:** 5 dias livres contados da entrega. Se o último dia cair no sábado ou domingo, passa para segunda.
- **Diária:** R$ 100 por cilindro por dia de atraso, contada cilindro a cilindro até o dia em que cada um voltou.
- **Renovação:** conta do limite (ou de hoje, se já venceu). O atraso que já venceu continua devido: renovar não apaga diária.
  O operador renova até 2 vezes; da 3ª em diante, só a gestão. Pode cobrar um valor pela renovação.
- **Termo:** sem termo aceito (link no WhatsApp, no celular do operador ou assinado no papel) o cilindro não sai.
  A entrega exige marcar que foi feita a entrega técnica e entregue o manual.
- **Não devolvido:** a gestão lança a indenização do termo (R$ 2.000 por cilindro, ajustável) e o cilindro sai da frota.
- **Gás que volta:** fica com a Play (o termo diz que o cliente não tem direito ao gás que sobrar). Volta para o estoque.
- **Teste hidrostático vencido:** o cilindro não enche nem sai.
- **Clique duplo:** cada formulário manda uma chave; a mesma chave nunca grava duas vezes.

Todos os valores ficam em Ajustes.

## Gás em m³ pelo manômetro

O operador anota a pressão (bar) e o sistema converte em m³ pelo tamanho do cilindro, com a correção do hélio
(o hélio comprime menos que um gás ideal: a 100 de 200 bar sobram ~52%, não 50%).

- **Chegou gás:** cilindros cheios do fornecedor (dele, com ou sem código, ou nossos que foram encher). Com o valor da nota, sai o custo do m³.
- **Encher:** de uma ou mais fontes para os cilindros menores. Antes e depois de cada um; a diferença é a perda do envase.
  Se os cilindros receberem mais gás do que a fonte perdeu, o sistema recusa: alguma leitura está errada.
- **Para o fornecedor:** vazio dele volta; nosso vai encher. O gás que ainda está dentro é resíduo: foi pago e não vendido.
- **Retorno:** mede o que sobrou no cilindro que voltou do cliente.

O balanço do gás em Indicadores sempre fecha: estoque no início + compras − o que saiu com clientes + o que voltou
− perdas (envase, resíduo, leituras que caíram, esvaziados) + entradas de inventário = estoque no fim.

**Antes de usar de verdade:** confira em Ajustes a pressão de cheio de cada tamanho (veio 200 bar para todos)
e cadastre o tamanho dos cilindros do fornecedor (ex.: F9, 9 m³). É dessa pressão que sai toda a conta de m³.

## Dados

- As tabelas novas são `frota`, `eventos`, `saidas`, `saida_itens`, `renovacoes`, `lancamentos`, `recebimentos`,
  `envases`, `remessas` e `chaves`. Ganham colunas novas `clientes` e `cilindro_tipos`.
- Os 459 cilindros do sistema antigo são **copiados** uma vez para `frota`, como "a conferir". A informação do Gestor
  vai junto (campo "no sistema antigo").
- Nada do sistema antigo é apagado: decoração, Olist, Gestor, pedidos e comodatos antigos ficam no banco, só não aparecem.
- Usuários e senhas são os mesmos.

## Primeira semana

1. Gestão: conferir a pressão de cheio de cada tamanho e cadastrar o tamanho do cilindro do fornecedor.
2. Gestão: mandar o convite do Álvaro, do Wagner e da Alzira (Ajustes → Pessoas → Gerar link de convite).
3. Imprimir as etiquetas com QR (Cilindros → Etiquetas). O QR abre a ficha direto pela câmera do celular.
4. Conferência: cada cilindro na prateleira com pressão e validade do teste. Os que estão com cliente entram em
   "Está com cliente": viram uma saída com prazo contando do dia da conferência e o cliente recebe o termo.

## Publicar

O Worker `play-os` precisa estar ligado a este repositório na Cloudflare:
Workers e Pages → `play-os` → Configurações → Compilação (Builds) → Conectar → GitHub → `jdsbatista0-design/play-os`,
ramo de produção `main`, comando de implantação `npx wrangler deploy`. Depois disso, cada mudança no `main` publica sozinha.
Se o Worker estiver ligado a outro repositório (`bj7operacao`), desligue antes.

O `wrangler.jsonc` leva `"triggers": { "crons": [] }` para desligar o agendador antigo, que rodava de minuto em minuto.

## Testes

```
npm install
npm test
```

`teste/regras.test.mjs` cobre prazo, fim de semana, diárias, renovação, manômetro → m³ e textos.
`teste/jornada.test.mjs` roda o servidor de verdade sobre SQLite, a partir do banco como está hoje em produção:
migração, acesso por função, conferência, chegada de gás, envase, pedido, separação, termo, entrega, atraso, renovação,
retorno, pagamento, desconto, não devolvido, remessa e o balanço do gás. Também garante que nenhuma requisição passe de
45 consultas ao banco (o plano gratuito do D1 aceita 50).

Para ver a tela no computador: `npx wrangler dev` com um `.dev.vars` (veja `.dev.vars.example`).
