// Carga única do catálogo do caderno de decoração (decisão do Jow em 14/12/2026).
// Tudo o que a decoração consome entra como insumo; o modelo só aponta para insumos,
// então o custo novo de um insumo chega sozinho a todos os modelos que o usam.
// Roda uma vez, só em banco que já existia (atualização de versão) e que tem os insumos de base.
import DADOS from './semente_caderno_dados.js';

export const CHAVE_SEMENTE_CADERNO = 'semente_caderno_20261214';
const VINIL = 'Personalização em Vinil (Adesivo)';

export async function semearCaderno(db, versaoAnterior) {
  if (!versaoAnterior) return { feito: false, motivo: 'banco novo' };
  const ja = await db.prepare(`SELECT valor FROM meta WHERE chave = ?`).bind(CHAVE_SEMENTE_CADERNO).first('valor');
  if (ja) return { feito: false, motivo: 'já carregado' };
  const nomes = DADOS.base.map((b) => b.nome);
  const tem = await db.prepare(`SELECT count(DISTINCT nome) n FROM decor_insumos WHERE ativo = 1 AND nome IN (${nomes.map(() => '?').join(',')})`)
    .bind(...nomes).first('n');
  if (Number(tem) !== nomes.length) return { feito: false, motivo: 'faltam insumos de base' };

  const insumos = JSON.stringify(DADOS.insumos);
  const modelos = JSON.stringify(DADOS.modelos.map((m) => ({ ...m, foto: `/catalogo/${m.slug}.jpg`, mini: `/catalogo/mini/${m.slug}.jpg` })));
  const itens = JSON.stringify(DADOS.itens.map((i) => ({ ...i, f: `/catalogo/${i.f}.jpg` })));
  const j = (campo) => `json_extract(j.value, '$.${campo}')`;
  await db.batch([
    // vinil provisório a R$ 2,50 por peça, só se ainda estiver no valor de exemplo
    db.prepare(`UPDATE decor_modelo_itens SET pacote_preco = 2.5, pacote_qtd = 1
      WHERE insumo_id IN (SELECT id FROM decor_insumos WHERE nome = ? AND pacote_preco = 15)`).bind(VINIL),
    db.prepare(`UPDATE decor_insumos SET pacote_preco = 2.5, atualizado_em = datetime('now') WHERE nome = ? AND pacote_preco = 15`).bind(VINIL),
    db.prepare(`INSERT INTO decor_insumos (nome, categoria, unidade, pacote_qtd, pacote_preco, gas_litros_un, aplica_perda, ativo)
      SELECT ${j('nome')}, ${j('categoria')}, ${j('unidade')}, ${j('pacote_qtd')}, ${j('pacote_preco')}, ${j('gas_litros_un')}, ${j('aplica_perda')}, 1
      FROM json_each(?) j
      WHERE NOT EXISTS (SELECT 1 FROM decor_insumos d WHERE d.nome = ${j('nome')} AND d.ativo = 1)`).bind(insumos),
    db.prepare(`INSERT INTO decor_modelos (nome, tipo, descricao, foto, foto_mini, minutos_mao_obra, valor_entrega, ativo)
      SELECT ${j('nome')}, ${j('tipo')}, ${j('descricao')}, ${j('foto')}, ${j('mini')}, ${j('minutos')}, 0, ${j('ativo')}
      FROM json_each(?) j
      WHERE NOT EXISTS (SELECT 1 FROM decor_modelos d WHERE d.foto = ${j('foto')})`).bind(modelos),
    db.prepare(`INSERT INTO decor_modelo_itens (modelo_id, insumo_id, descricao, categoria, quantidade, usa_gas, gas_litros_un, pacote_qtd, pacote_preco, aplica_perda, cor, ordem)
      SELECT m.id, i.id, i.nome, i.categoria, ${j('q')}, ${j('g')}, i.gas_litros_un, i.pacote_qtd, i.pacote_preco, i.aplica_perda, ${j('c')}, ${j('o')}
      FROM json_each(?) j
      JOIN decor_modelos m ON m.foto = ${j('f')}
      JOIN decor_insumos i ON i.id = (SELECT min(id) FROM decor_insumos x WHERE x.nome = ${j('n')} AND x.ativo = 1)
      WHERE NOT EXISTS (SELECT 1 FROM decor_modelo_itens y WHERE y.modelo_id = m.id AND y.ordem = ${j('o')})`).bind(itens),
    db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES (?, datetime('now'))`).bind(CHAVE_SEMENTE_CADERNO),
  ]);
  return { feito: true };
}
