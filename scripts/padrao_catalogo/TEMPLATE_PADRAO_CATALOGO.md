# Template Reutilizável — Padrão Oficial do Catálogo Play Balão

Este diretório contém todos os ativos e scripts necessários para que qualquer nova decoração ou atualização de medidas siga automaticamente o padrão visual oficial da Play Balão.

## Arquivos do Template

| Arquivo | Função |
|---|---|
| `referencia_oficial.jpg` | Referência visual oficial (cenário azul-marinho escuro, bokeh dourado lateral e modelo de 1,75 m). |
| `compositor_padrao_play.ps1` | Compositor determinístico em alta resolução (`1200×900`, 4:3) que estampa a meia-lua branca + **logo oficial PNG** (`src/d6b0bbb8c3bf3018877f56d4aa5cfdbc05009cde-logo.png`) e as **linhas de dimensionamento vetoriais**. |
| `padronizar_catalogo.mjs` | CLI reutilizável para aplicar o template em novas fotos ou importar medidas preenchidas no CSV. |
| `dimensoes_catalogo.json` | Cadastro estruturado de medidas reais por código (`DEC-XXX`). |
| `planilha_dimensoes_pendentes.csv` | Planilha de auditoria com os 249 itens sem dimensões cadastradas e os 11 sem largura, pronta para preenchimento futuro. |

---

## Regras Oficiais do Padrão

1. **Enquadramento único:** paisagem `4:3` (`1200×900` px).
2. **Cenário único:** fundo azul-marinho escuro profundo (`#14293D`) 100% contínuo integrado ao piso fosco (sem bordas de backdrop, tripés ou piso diferente), iluminação de estúdio e pontos de luz bokeh dourados desfocados nas laterais.
3. **Identidade visual:** meia-lua branca centralizada no topo com a logo oficial PNG da Play Balão aplicada vetorialmente (nunca gerada por IA).
4. **Fidelidade ao produto:** preservar integralmente cores, formatos, escrita, acessórios e quantidade de balões originais.
5. **Regra rigorosa de dimensões (nunca inventar medidas):**
   - **Com dimensões cadastradas:** incluir a pessoa de referência oficial de **1,75 m** (mesma aparência, cabelo castanho escuro ondulado, vestido midi bege claro de mangas curtas e scarpin nude de `referencia_oficial.jpg`) à direita, na escala dimensional real, e estampar as linhas de dimensionamento (altura e/ou largura reais) via compositor.
   - **Sem dimensões cadastradas:** **não incluir pessoa de referência nem linhas de medida** — centralizar a decoração em destaque no estúdio azul-marinho com bokeh lateral e logo oficial no topo.

---

## Como Padronizar uma Nova Decoração

### Passo 1 — Gerar a foto base de estúdio (sem logo e sem cotas)

**Modo A — Produto COM medidas reais cadastradas:**
> Fotografia profissional de estúdio paisagem 4:3 preservando 100% fielmente o produto da foto original `[CAMINHO_ORIGINAL]` (mesmas cores, formatos, escrita e quantidade de balões; remover fundo original, mãos ou selos antigos). Fundo azul-marinho escuro profundo contínuo integrado perfeitamente ao piso fosco, sem bordas de backdrop, com pontos de luz bokeh dourados suaves apenas nas laterais. À direita, posicionar exatamente a mesma mulher de referência de `scripts/padrao_catalogo/referencia_oficial.jpg` (1,75 m, cabelo castanho escuro ondulado, vestido midi bege claro de mangas curtas e scarpin nude), mantendo a proporção dimensional exata para a altura real de `[ALTURA_M] m` (e largura `[LARGURA_M] m`, se houver). Deixar os 12% superiores centrais livres de elementos, SEM logo, SEM arco branco e SEM linhas ou textos de medida.

**Modo B — Produto SEM medidas cadastradas:**
> Fotografia profissional de estúdio paisagem 4:3 preservando 100% fielmente o produto da foto original `[CAMINHO_ORIGINAL]` (mesmas cores, formatos, escrita e quantidade de balões; remover fundo original, mãos ou selos antigos). Centralizar a decoração em destaque sobre o piso fosco (ou mesa branca lisa elegante caso seja arranjo de mesa). Fundo azul-marinho escuro profundo contínuo integrado perfeitamente ao piso fosco, sem bordas de backdrop, com pontos de luz bokeh dourados suaves apenas nas laterais. NÃO incluir nenhuma pessoa na imagem, NÃO incluir logo, arco branco, linhas ou textos de medida. Deixar os 12% superiores centrais livres de elementos.

### Passo 2 — Aplicar Logo Oficial + Cotas Reais via Template Reutilizável

```powershell
# Sem medidas cadastradas (aplica enquadramento 1200x900 + meia-lua branca + logo oficial PNG):
node scripts/padrao_catalogo/padronizar_catalogo.mjs --in foto_base.jpg --out public/catalogo/decoracoes/DEC-262.jpg

# Com medidas reais cadastradas:
node scripts/padrao_catalogo/padronizar_catalogo.mjs --in foto_base.jpg --out public/catalogo/decoracoes/DEC-262.jpg --altura 1.80 --largura 1.20
```

### Quando as medidas pendentes forem cadastradas no CSV

```powershell
node scripts/padrao_catalogo/padronizar_catalogo.mjs --importar-csv scripts/padrao_catalogo/planilha_dimensoes_pendentes.csv
```
