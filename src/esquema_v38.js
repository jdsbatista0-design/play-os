// Esquema v38 (reestruturação 29/12/2026): pedido único, tarefas por setor, aprovações,
// estoque local de materiais, CRM operacional e preparação para integração futura com ERP.
// Regras: migração só ADITIVA (CREATE TABLE IF NOT EXISTS / ADD COLUMN). Nada é apagado nem reescrito.
// A tabela legada `pedidos` (origem Olist) continua existindo na produção e não é usada: o pedido do
// Play OS mora em `vendas` (o nome na tela é "Pedido").

export const SQL_V38 = `
CREATE TABLE IF NOT EXISTS numeracao (
  serie TEXT NOT NULL,
  ano INTEGER NOT NULL,
  ultimo INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (serie, ano)
);

CREATE TABLE IF NOT EXISTS vendas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  numero TEXT NOT NULL UNIQUE,
  orcamento_numero TEXT,
  chave_idempotencia TEXT UNIQUE,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  vendedor_id INTEGER REFERENCES usuarios(id),
  tabela_preco TEXT NOT NULL DEFAULT 'final',
  canal TEXT NOT NULL DEFAULT 'balcao',
  status_comercial TEXT NOT NULL DEFAULT 'rascunho' CHECK (status_comercial IN ('rascunho','orcamento','enviado','aprovado','confirmado','cancelado','perdido')),
  status_financeiro TEXT NOT NULL DEFAULT 'pendente' CHECK (status_financeiro IN ('pendente','parcial','confirmado','faturado_prazo','vencido','estornado')),
  status_fiscal TEXT NOT NULL DEFAULT 'pendente' CHECK (status_fiscal IN ('nao_aplicavel','pendente','aguardando_externo','emitido','cancelado')),
  status_producao TEXT NOT NULL DEFAULT 'nao_necessaria' CHECK (status_producao IN ('nao_necessaria','aguardando_separacao','em_separacao','personalizacao','montagem','conferencia','pronto')),
  status_logistico TEXT NOT NULL DEFAULT 'nao_necessaria' CHECK (status_logistico IN ('nao_necessaria','aguardando','agendado','liberado','em_rota','entregue','retirado','ocorrencia')),
  entrega_modo TEXT NOT NULL DEFAULT 'retirada_imediata' CHECK (entrega_modo IN ('retirada_imediata','retirada_agendada','entrega_play','entrega_app','montagem_local')),
  entrega_data TEXT,
  entrega_hora TEXT,
  entrega_janela TEXT,
  entrega_endereco TEXT,
  entrega_recebedor TEXT,
  subtotal_tabela REAL NOT NULL DEFAULT 0,
  desconto_total REAL NOT NULL DEFAULT 0,
  taxa_entrega REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  custo_previsto REAL NOT NULL DEFAULT 0,
  custo_realizado REAL,
  valor_confirmado REAL NOT NULL DEFAULT 0,
  pagamento_condicao TEXT,
  validade_orcamento TEXT,
  obs TEXT,
  motivo_perda TEXT,
  motivo_cancelamento TEXT,
  pedido_gestor TEXT,
  pedido_olist TEXT,
  origem_sistema TEXT NOT NULL DEFAULT 'play_os',
  id_externo TEXT,
  referencia_fiscal_externa TEXT,
  sincronizado_em TEXT,
  sinc_status TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  confirmado_em TEXT,
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS venda_itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venda_id INTEGER NOT NULL REFERENCES vendas(id),
  ordem INTEGER NOT NULL DEFAULT 0,
  tipo TEXT NOT NULL CHECK (tipo IN ('gas','produto','balao_cheio','personalizacao','decoracao','entrega','montagem','servico')),
  referencia TEXT,
  descricao TEXT NOT NULL,
  quantidade REAL NOT NULL CHECK (quantidade > 0),
  unidade TEXT NOT NULL DEFAULT 'un',
  fator_unidades REAL NOT NULL DEFAULT 1,
  enchimento TEXT,
  modalidade_gas TEXT,
  capacidade TEXT,
  config_json TEXT NOT NULL DEFAULT '{}',
  ficha_json TEXT,
  preco_tabela_unit REAL NOT NULL DEFAULT 0,
  preco_unit REAL NOT NULL DEFAULT 0,
  desconto REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  custo_unit_previsto REAL NOT NULL DEFAULT 0,
  custo_previsto REAL NOT NULL DEFAULT 0,
  natureza TEXT,
  status TEXT NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo','cancelado')),
  id_externo TEXT
);

CREATE TABLE IF NOT EXISTS venda_pagamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venda_id INTEGER NOT NULL REFERENCES vendas(id),
  forma TEXT NOT NULL CHECK (forma IN ('pix','dinheiro','cartao_credito','cartao_debito','boleto','faturado','outro')),
  tipo TEXT NOT NULL DEFAULT 'integral' CHECK (tipo IN ('integral','sinal','parcial','saldo')),
  valor REAL NOT NULL CHECK (valor > 0),
  vencimento TEXT,
  status TEXT NOT NULL DEFAULT 'previsto' CHECK (status IN ('previsto','confirmado','estornado','cancelado')),
  confirmado_por INTEGER REFERENCES usuarios(id),
  confirmado_em TEXT,
  comprovante TEXT,
  obs TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  id_externo TEXT
);

CREATE TABLE IF NOT EXISTS venda_eventos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venda_id INTEGER NOT NULL REFERENCES vendas(id),
  dimensao TEXT NOT NULL DEFAULT 'geral',
  acao TEXT NOT NULL,
  de TEXT,
  para TEXT,
  detalhe TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tarefas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venda_id INTEGER REFERENCES vendas(id),
  venda_item_id INTEGER REFERENCES venda_itens(id),
  os_id INTEGER REFERENCES ordens_servico(id),
  setor TEXT NOT NULL CHECK (setor IN ('separacao','personalizacao','montagem','conferencia','expedicao','contrato','financeiro','comercial','estoque','coordenacao')),
  titulo TEXT NOT NULL,
  detalhe_json TEXT NOT NULL DEFAULT '{}',
  responsavel_funcao TEXT,
  responsavel_id INTEGER REFERENCES usuarios(id),
  prazo TEXT,
  prioridade INTEGER NOT NULL DEFAULT 2,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('bloqueada','pendente','em_andamento','pausada','aguardando','concluida','cancelada')),
  depende_de TEXT NOT NULL DEFAULT '[]',
  aguardando_motivo TEXT,
  iniciada_em TEXT,
  concluida_em TEXT,
  concluida_por INTEGER REFERENCES usuarios(id),
  minutos_gastos INTEGER,
  foto TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS aprovacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL CHECK (tipo IN ('desconto','preco','substituicao','prorrogacao','abono_diaria','ajuste_estoque','cancelamento','alteracao_pedido','liberacao_excepcional','divergencia_inventario','perda_acima_limite')),
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','aprovada','recusada','esclarecimento','cancelada')),
  venda_id INTEGER REFERENCES vendas(id),
  alvo_tabela TEXT,
  alvo_id INTEGER,
  original_json TEXT,
  solicitado_json TEXT,
  impacto_valor REAL,
  motivo TEXT NOT NULL,
  prazo TEXT,
  solicitante_id INTEGER REFERENCES usuarios(id),
  solicitado_em TEXT NOT NULL DEFAULT (datetime('now')),
  decisor_id INTEGER REFERENCES usuarios(id),
  decidido_em TEXT,
  decisao_obs TEXT
);

CREATE TABLE IF NOT EXISTS estoque_itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku TEXT NOT NULL UNIQUE,
  codigo_barras TEXT,
  descricao TEXT NOT NULL,
  categoria TEXT,
  marca TEXT,
  cor TEXT,
  tamanho TEXT,
  unidade_compra TEXT NOT NULL DEFAULT 'pct',
  unidade_consumo TEXT NOT NULL DEFAULT 'un',
  qtd_por_embalagem REAL NOT NULL DEFAULT 1,
  localizacao TEXT,
  estoque_minimo REAL NOT NULL DEFAULT 0,
  saldo_unidades REAL NOT NULL DEFAULT 0,
  pacotes_fechados REAL NOT NULL DEFAULT 0,
  reservado_unidades REAL NOT NULL DEFAULT 0,
  custo_unit REAL NOT NULL DEFAULT 0,
  curva_abc TEXT,
  ativo INTEGER NOT NULL DEFAULT 1,
  id_externo TEXT,
  sistema_origem TEXT,
  sincronizado_em TEXT,
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS estoque_movimentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES estoque_itens(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('entrada','reserva','liberacao_reserva','separacao','transferencia_producao','consumo','perda','devolucao_interna','reposicao','ajuste','cancelamento','estorno')),
  unidades REAL NOT NULL,
  pacotes REAL NOT NULL DEFAULT 0,
  origem TEXT,
  destino TEXT,
  motivo TEXT,
  venda_id INTEGER REFERENCES vendas(id),
  tarefa_id INTEGER REFERENCES tarefas(id),
  os_id INTEGER REFERENCES ordens_servico(id),
  aprovacao_id INTEGER REFERENCES aprovacoes(id),
  estorno_de INTEGER REFERENCES estoque_movimentos(id),
  custo_unit REAL,
  chave_idempotencia TEXT UNIQUE,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS inventario_materiais (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filtro_json TEXT NOT NULL DEFAULT '{}',
  cega INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto','contado','aprovado','cancelado')),
  responsavel_id INTEGER REFERENCES usuarios(id),
  aprovacao_id INTEGER REFERENCES aprovacoes(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  fechado_em TEXT
);

CREATE TABLE IF NOT EXISTS inventario_materiais_itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inventario_id INTEGER NOT NULL REFERENCES inventario_materiais(id),
  item_id INTEGER NOT NULL REFERENCES estoque_itens(id),
  saldo_sistema REAL NOT NULL,
  contado REAL,
  contado_em TEXT,
  UNIQUE (inventario_id, item_id)
);

CREATE TABLE IF NOT EXISTS crm_oportunidades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER REFERENCES clientes(id),
  lead_nome TEXT,
  lead_telefone TEXT,
  lead_origem TEXT,
  vendedor_id INTEGER REFERENCES usuarios(id),
  etapa TEXT NOT NULL DEFAULT 'novo_lead' CHECK (etapa IN ('novo_lead','tentativa_contato','contato_realizado','qualificado','orcamento_enviado','negociacao','ganha','perdida')),
  valor_estimado REAL,
  proxima_acao TEXT,
  proxima_acao_em TEXT,
  aguardando_motivo TEXT,
  motivo_perda TEXT CHECK (motivo_perda IS NULL OR motivo_perda IN ('preco','prazo','concorrencia','falta_produto','sem_retorno','desistencia','outros')),
  venda_id INTEGER REFERENCES vendas(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS crm_atividades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER REFERENCES clientes(id),
  oportunidade_id INTEGER REFERENCES crm_oportunidades(id),
  canal TEXT NOT NULL CHECK (canal IN ('ligacao','whatsapp','visita','email','balcao','outro')),
  resultado TEXT,
  obs TEXT,
  retorno_em TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS metas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mes TEXT NOT NULL,
  usuario_id INTEGER REFERENCES usuarios(id),
  categoria TEXT NOT NULL DEFAULT 'total',
  valor REAL NOT NULL,
  UNIQUE (mes, usuario_id, categoria)
);

CREATE TABLE IF NOT EXISTS gestor_itens (codigo TEXT PRIMARY KEY, nome TEXT, unidade TEXT, custo REAL, preco REAL, saldo REAL, minimo REAL, maximo REAL, localizacao TEXT, ncm TEXT, cest TEXT, origem TEXT, gtin TEXT, peso REAL, altura REAL, largura REAL, comprimento REAL, marca TEXT, fornecedor TEXT, descricao_cpl TEXT, obs TEXT);
CREATE TABLE IF NOT EXISTS reajustes_preco (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  motivo TEXT NOT NULL,
  regra_json TEXT NOT NULL,
  itens_json TEXT NOT NULL,
  quantidade INTEGER NOT NULL,
  usuario_id INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  desfeito_em TEXT,
  desfeito_por INTEGER REFERENCES usuarios(id)
);
CREATE TABLE IF NOT EXISTS flex_movimentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vendedor_id INTEGER NOT NULL REFERENCES usuarios(id),
  venda_id INTEGER REFERENCES vendas(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('venda','ajuste')),
  valor REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'liberado' CHECK (status IN ('pendente','liberado','cancelado')),
  data TEXT NOT NULL,
  expira_em TEXT,
  detalhe TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_flex_venda ON flex_movimentos(venda_id) WHERE tipo = 'venda';
CREATE INDEX IF NOT EXISTS idx_flex_vendedor ON flex_movimentos(vendedor_id, data);

CREATE INDEX IF NOT EXISTS idx_vendas_cliente ON vendas(cliente_id, criado_em);
CREATE INDEX IF NOT EXISTS idx_vendas_status ON vendas(status_comercial, criado_em);
CREATE INDEX IF NOT EXISTS idx_vendas_vendedor ON vendas(vendedor_id, criado_em);
CREATE INDEX IF NOT EXISTS idx_venda_itens_v ON venda_itens(venda_id, ordem);
CREATE INDEX IF NOT EXISTS idx_venda_pag_v ON venda_pagamentos(venda_id);
CREATE INDEX IF NOT EXISTS idx_venda_ev_v ON venda_eventos(venda_id, id);
CREATE INDEX IF NOT EXISTS idx_tarefas_fila ON tarefas(setor, status, prazo);
CREATE INDEX IF NOT EXISTS idx_tarefas_venda ON tarefas(venda_id);
CREATE INDEX IF NOT EXISTS idx_tarefas_resp ON tarefas(responsavel_id, status);
CREATE INDEX IF NOT EXISTS idx_aprov_status ON aprovacoes(status, tipo);
CREATE INDEX IF NOT EXISTS idx_aprov_alvo ON aprovacoes(alvo_tabela, alvo_id);
CREATE INDEX IF NOT EXISTS idx_est_itens_busca ON estoque_itens(ativo, categoria, descricao);
CREATE INDEX IF NOT EXISTS idx_est_mov_item ON estoque_movimentos(item_id, id);
CREATE INDEX IF NOT EXISTS idx_est_mov_venda ON estoque_movimentos(venda_id);
CREATE INDEX IF NOT EXISTS idx_crm_op_vend ON crm_oportunidades(vendedor_id, etapa);
CREATE INDEX IF NOT EXISTS idx_crm_at_cli ON crm_atividades(cliente_id, em);
CREATE INDEX IF NOT EXISTS idx_clientes_tel ON clientes(telefone);
CREATE INDEX IF NOT EXISTS idx_vendas_entrega ON vendas(entrega_data, status_logistico);
CREATE INDEX IF NOT EXISTS idx_vendas_numero_orc ON vendas(orcamento_numero);
CREATE INDEX IF NOT EXISTS idx_tarefas_status ON tarefas(status, setor);
CREATE INDEX IF NOT EXISTS idx_est_mov_tipo ON estoque_movimentos(tipo, em);
CREATE INDEX IF NOT EXISTS idx_venda_pag_status ON venda_pagamentos(status, confirmado_em);
CREATE INDEX IF NOT EXISTS idx_clientes_doc ON clientes(documento_limpo);
CREATE TRIGGER IF NOT EXISTS est_mov_imutavel_upd BEFORE UPDATE ON estoque_movimentos BEGIN SELECT RAISE(ABORT, 'Movimentos de estoque não podem ser alterados; use estorno'); END;
CREATE TRIGGER IF NOT EXISTS est_mov_imutavel_del BEFORE DELETE ON estoque_movimentos BEGIN SELECT RAISE(ABORT, 'Movimentos de estoque não podem ser apagados'); END;
CREATE TRIGGER IF NOT EXISTS venda_ev_imutavel_upd BEFORE UPDATE ON venda_eventos BEGIN SELECT RAISE(ABORT, 'Histórico do pedido é imutável'); END;
CREATE TRIGGER IF NOT EXISTS venda_ev_imutavel_del BEFORE DELETE ON venda_eventos BEGIN SELECT RAISE(ABORT, 'Histórico do pedido é imutável'); END;
`;

// Colunas aditivas em tabelas existentes.
export const COLUNAS_V38 = [
  ['venda_pagamentos', [['parcelas', 'INTEGER NOT NULL DEFAULT 1'], ['parcela', 'TEXT']]],
  ['vendas', [['recolher_json', 'TEXT'], ['nota_numero', 'TEXT'], ['nota_em', 'TEXT']]],
  ['gestor_itens', [['preco_especial', 'REAL']]],
  ['usuarios', [['funcoes_extra', 'TEXT']]],
  ['clientes', [['origem', 'TEXT'], ['classificacao', 'TEXT'], ['id_externo', 'TEXT'], ['sistema_origem', 'TEXT'], ['bloqueado', 'INTEGER NOT NULL DEFAULT 0'], ['credito_limite', 'REAL'], ['credito_dias', 'INTEGER'], ['tabela_validade', 'TEXT'], ['tabela_aprovada_em', 'TEXT']]],
  ['venda_itens', [['flex_categoria', 'TEXT'], ['flex_ref_unit', 'REAL'], ['flex_min_unit', 'REAL'], ['prazo_comodato', 'TEXT']]],
  ['ordens_servico', [['venda_id', 'INTEGER']]],
  ['rotas_paradas', [['venda_id', 'INTEGER'], ['tarefa_id', 'INTEGER']]],
  ['os_producao', [['venda_id', 'INTEGER']]],
  ['decor_cotacoes', [['venda_id', 'INTEGER']]],
  ['catalogo_selecoes', [['venda_id', 'INTEGER']]],
  ['contratos', [['venda_id', 'INTEGER']]],
  ['comodatos', [['venda_id', 'INTEGER']]],
];

export const PARAMETROS_V38 = {
  hora_mao_obra_custo: '35', // custo interno da hora (diferente do valor comercial `decor_valor_hora`); a gestão ajusta
  recompra_antecedencia_dias: '3',
  recompra_esfriando_fator: '1.5',
  recompra_inativo_dias: '90',
  perda_limite_reais: '50',
};

export function dividirSql(sql) {
  // Divide por ';' fora de BEGIN...END (gatilhos).
  const out = [];
  let atual = '';
  let emBloco = false;
  for (const linha of sql.split('\n')) {
    const t = linha.trim();
    if (!t || t.startsWith('--')) continue;
    atual += linha + '\n';
    if (/\bBEGIN\b/i.test(t)) emBloco = true;
    if (emBloco ? /\bEND;\s*$/i.test(t) : t.endsWith(';')) {
      out.push(atual.trim().replace(/;\s*$/, ''));
      atual = '';
      emBloco = false;
    }
  }
  if (atual.trim()) out.push(atual.trim());
  return out;
}

export async function migrarV38(db, addCols) {
  for (const sql of dividirSql(SQL_V38)) await db.prepare(sql).run();
  for (const [tabela, cols] of COLUNAS_V38) await addCols(tabela, cols);
  for (const [k, v] of Object.entries(PARAMETROS_V38)) {
    await db.prepare(`INSERT OR IGNORE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, v).run();
  }
}
