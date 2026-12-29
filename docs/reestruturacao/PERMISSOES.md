# Matriz de permissões

As regras valem no servidor (`src/acesso.js` e `src/index.js`), não só na tela. Funções podem ser somadas por pessoa, com autorização da gestão (registrada na auditoria). Nenhuma regra usa o nome do funcionário.

Legenda: ● pode · ○ consulta · — não vê

| Ação | Vendas | Estoque | Personalização | Montagem | Motorista | Coordenação | Financeiro | Gestão |
|---|---|---|---|---|---|---|---|---|
| Nova venda e orçamento | ● | — | — | — | — | — | — | ● |
| Consultar pedidos | ● | ○ | — | — | — | ○ | ○ | ● |
| Desconto acima da alçada | pede | — | — | — | — | — | — | ● aprova |
| Mudar preço de tabela, custo ou margem | — | — | — | — | — | — | — | ● |
| Ver custo e margem (tela e API) | — | — | — | — | — | — | — | ● |
| Carteira, funil, recompra | ● (própria) | — | — | — | — | — | — | ● (todas) |
| Assumir cliente sem dono | ● | — | — | — | — | — | — | ● |
| Reatribuir cliente de outra vendedora | — | — | — | — | — | — | — | ● |
| Metas | ○ | — | — | — | — | — | — | ● define |
| Clientes e contratos (ler e cadastrar) | ● | ● | — | — | — | ● | ● | ● |
| Minha fila (agir nas próprias tarefas) | — | ● separação, reposição | ● personalização | ● montagem | ● expedição de rua | ● vê todas | ● tarefas financeiras | ● |
| Distribuir tarefas | — | — | — | — | — | ● | — | ● |
| Solicitar material / devolver sobra | — | ● | ● | ● | — | — | — | ● |
| Movimentar estoque local | — | ● | — | — | — | — | — | ● |
| Definir custo do material, importar do catálogo | — | — | — | — | — | — | — | ● |
| Contar inventário (cego) | — | ● | — | — | — | — | — | ● |
| Aprovar divergência de inventário | — | — (não aprova a própria) | — | — | — | — | — | ● |
| Rota e paradas | pede | ● | — | — | ● | pede | — | ● |
| Operações de cilindro | — | ● | — | — | ● na rua | — | — | ● |
| Cobrar diária | — | — | — | — | — | ● marca cobrado | ● | ● |
| Confirmar pagamento / diária paga | — | — | — | — | — | — | ● | ● |
| Prorrogar contrato, abonar diária | pede | pede | — | — | — | pede | — | ● |
| Aprovações (todas) | vê as próprias | vê as próprias | vê as próprias | vê as próprias | — | vê as próprias | — | ● decide |
| Central executiva | — | — | — | — | — | — | — | ● |
| Busca global | tudo menos custos | tudo menos custos | produtos | produtos | só cilindros | clientes, contratos, pedidos | clientes, contratos, pedidos | tudo |
| Usuários, funções, parâmetros, Pricing | — | — | — | — | — | — | — | ● |
| Auditoria | — | — | — | — | — | — | ○ | ● |

Toda tentativa negada pelo servidor fica registrada na auditoria como `acesso_negado`.
