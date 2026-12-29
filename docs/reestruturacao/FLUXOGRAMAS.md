# Fluxogramas

Diagramas em Mermaid (o GitHub desenha direto na página).

## 1. Operacional — do pedido à entrega

```mermaid
flowchart TD
  V[Vendedora finaliza a Nova Venda] --> N[Número PED-AAAA-000001<br/>preços congelados]
  N --> R{Itens do pedido}
  R -->|produto ou balão| S[Separação · Álvaro]
  R -->|personalização| P[Personalização · Matheus]
  R -->|balão cheio, arranjo, decoração| M[Montagem · Josué]
  R -->|gás em comodato sem contrato| C[Contrato · vendedora]
  R -->|entrega ou retirada| E[Expedição]
  S --> P
  S --> M
  P --> M
  S --> E
  M --> E
  C --> E
  E -->|retirada na loja| B[Estoque entrega no balcão<br/>registra a saída do cilindro]
  E -->|entrega Play| RT[Parada na rota do Wagner]
  RT --> ER[Em rota]
  ER -->|cliente ausente| F[Frustrado · tarefa aguardando]
  F -->|reagendar| RG[Nova data vai para o pedido]
  RG --> ER
  ER -->|entregue com foto/evidência| OK[Pedido entregue]
  B --> OK
  M -.->|faltou, estourou| SM[Solicitar material]
  P -.->|faltou, estragou| SM
  SM --> AL[Tarefa de reposição na fila do Álvaro]
  AL -->|entregue| M
```

Tarefas sem dependência andam em paralelo. A expedição só abre quando tudo de que ela depende está concluído.

## 2. Comercial

```mermaid
flowchart TD
  L[Novo lead<br/>nome, telefone, origem] --> PA{Tem próxima ação e data?}
  PA -->|não| X[Sistema não salva]
  PA -->|sim| F1[Tentativa de contato]
  F1 --> F2[Contato realizado] --> F3[Qualificado] --> F4[Orçamento enviado] --> F5[Negociação]
  F5 -->|ganhou| G[Venda ganha]
  F5 -->|perdeu| PR[Perdida · motivo obrigatório]
  F3 -->|cadastrar como cliente| CL[Cliente único<br/>sem redigitar]
  CL --> NV[Nova Venda]
  NV --> G
  H[Histórico de compras] --> RC{Recompra pela frequência real}
  RC -->|perto do ciclo| ROT[Rotina da vendedora · Hoje]
  RC -->|passou do ciclo| ESF[Esfriando]
  RC -->|90 dias| INA[Inativo]
  ROT --> NV
  CT[Contratos a vencer ou sem assinatura] --> ROT
  META[Meta do mês · gestão define] --> ROT
```

## 3. Estoque de materiais

```mermaid
flowchart TD
  EN[Entrada em pacotes<br/>10 pct × 50 = 500 un] --> SAL[(Saldo local<br/>não sincronizado com ERP)]
  PED[Pedido confirmado] -->|reserva| RES[Reservado]
  RES -->|separação concluída| BX[Baixa do saldo<br/>custo realizado do pedido]
  RES -->|cancelado antes| LIB[Libera a reserva]
  BX -->|cancelado depois| DEV[Tarefa Devolver ao estoque<br/>volta ao saldo uma vez]
  PROD[Produção] -->|perda| PE[Perda registrada uma vez]
  PE -->|acima de R$ 50| AP[Aprovação da gestão]
  PROD -->|reposição entregue| TR[Transferência para produção<br/>entra no custo]
  PROD -->|sobra utilizável| DS[Devolução interna<br/>sai do custo]
  INV[Inventário cego · Álvaro conta] --> DIV{Diferença?}
  DIV -->|não| FIM[Fecha]
  DIV -->|sim| AP2[Aprovação da gestão] -->|aprovada| AJ[Ajuste com motivo]
```

Nenhum movimento é apagado: correção é estorno. Dois pedidos ao mesmo tempo não deixam o saldo negativo.

## 4. Cilindros

```mermaid
flowchart TD
  VEN[Vendedora vende a capacidade<br/>G, PC, PP, Q, R, T] --> SEP[Álvaro escolhe o cilindro físico<br/>da Play, na loja, cheio, disponível]
  SEP --> MOD{Modalidade}
  MOD -->|comodato| CT{Contrato assinado?}
  CT -->|não| ASS[Tarefa de contrato<br/>saída espera a assinatura]
  ASS --> CT
  CT -->|sim| SAI[Saída: balcão ou rota]
  MOD -->|troca livre / traz e enche| SAI
  SAI --> CLI[Com o cliente<br/>5 dias livres, depois R$ 100/dia]
  CLI -->|prorrogação| APR[Só a gestão aprova<br/>fim de semana vai para segunda]
  CLI -->|recolhimento na rota| VOL[Volta para a Play]
  VOL --> LEI{Leitura do manômetro}
  LEI -->|bar medido| RESID[Residual em m³ fica com a Play]
  LEI -->|zero| VAZ[Vazio medido]
  LEI -->|não medi + motivo| NM[Sem número · pendência da gestão]
  RESID --> ENC[Encher / transferir]
  VAZ --> ENC
  ENC --> SEP
```
