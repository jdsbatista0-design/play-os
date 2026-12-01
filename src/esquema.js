import CATALOGO from './catalogo.json' with { type: 'json' };
import { conteudoNoNome } from './olist.js';
import { Erro } from './util.js';

// Esquema do banco D1 do Play Balão OS (v17: Plataforma Especialista em Gestão de Cilindros de Gás Hélio).
const VERSAO = '17';

const TABELAS_V1 = [
  'arquivos', 'cilindro_movimentos', 'cilindro_tipos', 'cilindros', 'clientes', 'composicoes',
  'contrato_modelos', 'contratos', 'deco_modelos', 'envases', 'eventos', 'pedido_itens', 'pedidos',
  'produtos', 'regras', 'sessoes', 'sync_fila', 'sync_log', 'tarefas', 'tentativas', 'trava', 'usuarios',
];

const TABELAS_V2 = [
  'parametros', 'usuarios', 'sessoes', 'tentativas', 'clientes', 'cilindro_tipos', 'cilindros', 'comodatos',
  'prorrogacoes', 'diarias_lancamentos', 'movimentos', 'materiais', 'entregas', 'fichas', 'ficha_itens', 'auditoria',
];

const TABELAS_NEGOCIO = [
  'arquivos', 'cilindro_movimentos', 'cilindros', 'clientes', 'composicoes', 'contratos', 'deco_modelos', 'envases',
  'pedido_itens', 'pedidos', 'produtos', 'tarefas', 'usuarios', 'comodatos', 'movimentos', 'fichas',
];

const SQL = `
CREATE TABLE IF NOT EXISTS meta (chave TEXT PRIMARY KEY, valor TEXT);

CREATE TABLE IF NOT EXISTS parametros (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  senha_hash TEXT NOT NULL,
  sal TEXT NOT NULL,
  perfil TEXT NOT NULL CHECK (perfil IN ('gestao','vendas','operacao')),
  funcao TEXT NOT NULL DEFAULT 'gestao',
  convite TEXT UNIQUE,
  convite_expira TEXT,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessoes (
  token TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  expira TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tentativas (email TEXT NOT NULL, quando TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  nome_fantasia TEXT,
  documento TEXT,
  documento_limpo TEXT,
  telefone TEXT,
  whatsapp TEXT,
  endereco TEXT,
  bairro TEXT,
  cidade TEXT DEFAULT 'Curitiba',
  regiao TEXT,
  rota TEXT,
  lat REAL,
  lng REAL,
  segmento TEXT,
  responsavel_compras TEXT,
  vendedor_id INTEGER REFERENCES usuarios(id),
  obs TEXT,
  preco_m3 REAL,
  precos_json TEXT,
  etapa_funil TEXT NOT NULL DEFAULT 'recorrente',
  situacao_comercial TEXT NOT NULL DEFAULT 'ativo',
  potencial_m3_mes REAL,
  capacidade_preferida TEXT,
  qtd_cilindros_est INTEGER,
  freq_recarga_dias INTEGER,
  fornecedor_atual TEXT,
  preco_concorrente REAL,
  preco_proposto REAL,
  potencial_reais_mes REAL,
  proximo_contato TEXT,
  proxima_acao TEXT,
  motivo_perda TEXT,
  tipo TEXT NOT NULL DEFAULT 'consumidor' CHECK (tipo IN ('decoradora','consumidor','revenda','empresa')),
  tabela TEXT NOT NULL DEFAULT 'final',
  olist_id TEXT UNIQUE,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS clientes_doc_unico ON clientes(documento_limpo) WHERE documento_limpo IS NOT NULL AND documento_limpo != '';

CREATE TABLE IF NOT EXISTS cilindro_tipos (
  codigo TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  m3 REAL NOT NULL,
  ordem INTEGER NOT NULL,
  preco_final REAL,
  preco_especial REAL,
  ativo INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS cilindros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE,
  tipo TEXT NOT NULL REFERENCES cilindro_tipos(codigo),
  propriedade TEXT NOT NULL DEFAULT 'play' CHECK (propriedade IN ('play','cliente','terceiro')),
  dono_cliente_id INTEGER REFERENCES clientes(id),
  numero_gravado TEXT,
  fabricante TEXT,
  data_aquisicao TEXT,
  valor_aquisicao REAL,
  foto TEXT,
  condicao_fisica TEXT NOT NULL DEFAULT 'boa',
  validade_teste TEXT,
  ultima_inspecao TEXT,
  local TEXT NOT NULL DEFAULT 'loja' CHECK (local IN ('conferir','loja','cliente','manutencao','baixado')),
  gas TEXT NOT NULL DEFAULT 'vazio' CHECK (gas IN ('cheio','parcial','vazio')),
  gas_m3 REAL,
  localizacao TEXT NOT NULL DEFAULT 'na_play',
  condicao_op TEXT NOT NULL DEFAULT 'vazio',
  situacao_com TEXT NOT NULL DEFAULT 'disponivel',
  cliente_id INTEGER REFERENCES clientes(id),
  contrato_ativo_id INTEGER,
  ultima_mov_em TEXT,
  obs TEXT,
  gestor_codigo TEXT,
  gestor_info TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((local = 'cliente') = (cliente_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS cilindros_serie_unico ON cilindros(upper(trim(numero_gravado))) WHERE numero_gravado IS NOT NULL AND trim(numero_gravado) != '';

CREATE TABLE IF NOT EXISTS comodatos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cilindro_id INTEGER NOT NULL REFERENCES cilindros(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  pedido_olist TEXT,
  entregue_em TEXT NOT NULL,
  dias_livres INTEGER NOT NULL,
  diaria REAL NOT NULL,
  prorrogacao_dias INTEGER NOT NULL DEFAULT 0,
  devolvido_em TEXT,
  status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto','encerrado')),
  termo_token TEXT NOT NULL UNIQUE,
  termo_aceite_em TEXT,
  termo_aceite_nome TEXT,
  termo_aceite_doc TEXT,
  termo_aceite_ip TEXT,
  termo_texto TEXT,
  diarias_lancadas REAL NOT NULL DEFAULT 0,
  troca_de INTEGER REFERENCES comodatos(id),
  entregue_por INTEGER REFERENCES usuarios(id),
  recebido_por INTEGER REFERENCES usuarios(id),
  obs TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS comodato_um_aberto ON comodatos(cilindro_id) WHERE status = 'aberto';

CREATE TABLE IF NOT EXISTS prorrogacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  comodato_id INTEGER NOT NULL REFERENCES comodatos(id),
  dias INTEGER NOT NULL,
  motivo TEXT NOT NULL,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS diarias_lancamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  comodato_id INTEGER NOT NULL REFERENCES comodatos(id),
  valor REAL NOT NULL,
  pedido_olist TEXT NOT NULL,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS movimentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cilindro_id INTEGER NOT NULL REFERENCES cilindros(id),
  tipo TEXT NOT NULL,
  local_antes TEXT, local_depois TEXT,
  gas_antes TEXT, gas_depois TEXT,
  cliente_id INTEGER REFERENCES clientes(id),
  comodato_id INTEGER REFERENCES comodatos(id),
  pedido_olist TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  obs TEXT,
  em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS movimentos_cilindro ON movimentos(cilindro_id, id);
CREATE TRIGGER IF NOT EXISTS movimentos_sem_update BEFORE UPDATE ON movimentos
  BEGIN SELECT RAISE(ABORT, 'movimentos não podem ser alterados'); END;
CREATE TRIGGER IF NOT EXISTS movimentos_sem_delete BEFORE DELETE ON movimentos
  BEGIN SELECT RAISE(ABORT, 'movimentos não podem ser apagados'); END;

CREATE TABLE IF NOT EXISTS materiais (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  categoria TEXT NOT NULL CHECK (categoria IN ('latex','foil','bubble','gas','acessorio','estrutura','personalizacao','outro')),
  unidade TEXT NOT NULL DEFAULT 'un',
  pacote_qtd REAL NOT NULL DEFAULT 1,
  pacote_confirmado INTEGER NOT NULL DEFAULT 0,
  pacote_preco REAL NOT NULL DEFAULT 0,
  aplica_perda INTEGER NOT NULL DEFAULT 0,
  olist_sku TEXT,
  olist_id TEXT UNIQUE,
  ativo INTEGER NOT NULL DEFAULT 1,
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS entregas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  preco REAL NOT NULL DEFAULT 0,
  ativo INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS fichas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  natureza TEXT NOT NULL DEFAULT 'modelo' CHECK (natureza IN ('modelo','orcamento')),
  tipo TEXT NOT NULL DEFAULT 'arranjo' CHECK (tipo IN ('arranjo','arco','coluna','buque','pegue_monte','painel','outro')),
  descricao TEXT,
  medidas TEXT,
  minutos INTEGER NOT NULL DEFAULT 0,
  entrega_id INTEGER REFERENCES entregas(id),
  olist_sku TEXT,
  preco_olist REAL,
  cliente_id INTEGER REFERENCES clientes(id),
  data_evento TEXT,
  status TEXT NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho','enviado','aprovado','lancado','cancelado')),
  valor_final REAL,
  pedido_olist TEXT,
  producao TEXT NOT NULL DEFAULT '',
  pedido_id INTEGER REFERENCES pedidos(id),
  aprovacao TEXT NOT NULL DEFAULT '',
  aprovacao_por INTEGER REFERENCES usuarios(id),
  aprovacao_preco REAL,
  producao_por INTEGER REFERENCES usuarios(id),
  producao_em TEXT,
  personalizar TEXT,
  pers_status TEXT NOT NULL DEFAULT '',
  pers_por INTEGER REFERENCES usuarios(id),
  pers_em TEXT,
  ideia_id INTEGER,
  foto TEXT,
  foto_ref TEXT,
  cotacao_id INTEGER,
  origem_id INTEGER REFERENCES fichas(id),
  criado_por INTEGER REFERENCES usuarios(id),
  ativo INTEGER NOT NULL DEFAULT 1,
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ideias (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chave TEXT UNIQUE,
  nome TEXT NOT NULL,
  tema TEXT,
  preco REAL,
  descricao TEXT,
  composicao TEXT,
  foto TEXT,
  fonte TEXT,
  ano INTEGER,
  personalizado INTEGER NOT NULL DEFAULT 0,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS estoque_baixas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ficha_id INTEGER NOT NULL REFERENCES fichas(id),
  pedido_id INTEGER NOT NULL DEFAULT 0,
  material_id INTEGER NOT NULL REFERENCES materiais(id),
  olist_id TEXT,
  nome TEXT,
  tipo TEXT NOT NULL CHECK (tipo IN ('S','E')),
  unidades REAL NOT NULL,
  pacotes REAL NOT NULL,
  estado TEXT NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente','feita','erro','sem_olist','cancelada')),
  tentativas INTEGER NOT NULL DEFAULT 0,
  erro TEXT,
  saldo REAL,
  olist_lancamento TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  feito_em TEXT,
  UNIQUE (ficha_id, pedido_id, material_id, tipo)
);
CREATE INDEX IF NOT EXISTS estoque_baixas_estado ON estoque_baixas(estado);

CREATE TABLE IF NOT EXISTS cotacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  data_evento TEXT,
  observacoes TEXT,
  desconto REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta','lancada','cancelada')),
  pedido_id INTEGER,
  pedido_olist TEXT,
  link TEXT UNIQUE,
  proposta_token TEXT UNIQUE,
  proposta_validade TEXT,
  aprovado_em TEXT,
  aprovado_nome TEXT,
  aprovado_tel TEXT,
  aprovado_ip TEXT,
  cliente_id INTEGER REFERENCES clientes(id),
  cliente_nome TEXT,
  cliente_telefone TEXT,
  tem_locacao INTEGER NOT NULL DEFAULT 0,
  itens_locacao TEXT,
  data_devolucao TEXT,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_por INTEGER,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS cotacoes_status ON cotacoes(status, ativo);
CREATE INDEX IF NOT EXISTS fichas_cotacao ON fichas(cotacao_id);

CREATE TABLE IF NOT EXISTS ficha_itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ficha_id INTEGER NOT NULL REFERENCES fichas(id) ON DELETE CASCADE,
  material_id INTEGER NOT NULL REFERENCES materiais(id),
  quantidade REAL NOT NULL,
  cor TEXT,
  ordem INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ficha_itens_ficha ON ficha_itens(ficha_id, ordem);

CREATE TABLE IF NOT EXISTS pedidos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  olist_id TEXT UNIQUE,
  numero TEXT,
  cliente_id INTEGER REFERENCES clientes(id),
  vendedor_id INTEGER REFERENCES usuarios(id),
  vendedor_olist TEXT,
  status TEXT NOT NULL DEFAULT 'rascunho',
  saida TEXT NOT NULL DEFAULT 'retirada',
  data_saida TEXT,
  hora_saida TEXT,
  endereco TEXT,
  obs TEXT,
  total_olist REAL,
  situacao_olist TEXT,
  data_pedido TEXT,
  enviado_em TEXT, pronto_em TEXT, saiu_em TEXT, entregue_em TEXT,
  origem TEXT NOT NULL DEFAULT 'olist',
  canal TEXT, origem_cliente TEXT,
  aprovacao TEXT NOT NULL DEFAULT '', aprovacao_por INTEGER, aprovacao_em TEXT, aprovacao_chave TEXT,
  termo_token TEXT UNIQUE, termo_aceite_em TEXT, termo_aceite_nome TEXT, termo_aceite_doc TEXT, termo_aceite_ip TEXT, termo_texto TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS pedido_itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pedido_id INTEGER NOT NULL REFERENCES pedidos(id),
  olist_produto_id TEXT,
  codigo TEXT,
  descricao TEXT NOT NULL,
  unidade TEXT,
  quantidade REAL NOT NULL,
  valor_unitario REAL,
  tipo TEXT NOT NULL DEFAULT 'produto',
  cilindro_tipo TEXT,
  modo_gas TEXT,
  fator REAL NOT NULL DEFAULT 1,
  preco_tabela REAL,
  unidade_venda TEXT,
  separado INTEGER NOT NULL DEFAULT 0,
  ordem INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS pedido_itens_pedido ON pedido_itens(pedido_id);

CREATE TABLE IF NOT EXISTS pedido_cilindros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pedido_id INTEGER NOT NULL REFERENCES pedidos(id),
  item_id INTEGER NOT NULL REFERENCES pedido_itens(id),
  seq INTEGER NOT NULL,
  modo TEXT NOT NULL,
  cilindro_id INTEGER REFERENCES cilindros(id),
  volta_cilindro_id INTEGER REFERENCES cilindros(id),
  comodato_id INTEGER REFERENCES comodatos(id),
  separado_por INTEGER REFERENCES usuarios(id),
  separado_em TEXT,
  entregue_em TEXT
);
CREATE INDEX IF NOT EXISTS pedido_cilindros_pedido ON pedido_cilindros(pedido_id);
CREATE UNIQUE INDEX IF NOT EXISTS pedido_cilindros_reserva ON pedido_cilindros(cilindro_id) WHERE cilindro_id IS NOT NULL AND entregue_em IS NULL;

CREATE TABLE IF NOT EXISTS gas_produtos (
  olist_produto_id TEXT PRIMARY KEY,
  cilindro_tipo TEXT,
  nome TEXT,
  modo TEXT NOT NULL DEFAULT 'cilindro',
  preco_lista REAL,
  preco_em TEXT,
  saldo_olist REAL,
  saldo_em TEXT
);

CREATE TABLE IF NOT EXISTS gas_conciliacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  acao TEXT NOT NULL,
  m3_fisico REAL NOT NULL DEFAULT 0,
  m3_reservado REAL NOT NULL DEFAULT 0,
  m3_disponivel REAL NOT NULL DEFAULT 0,
  m3_olist REAL NOT NULL DEFAULT 0,
  diferenca_m3 REAL NOT NULL DEFAULT 0,
  detalhe TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS olist_vistos (
  olist_id TEXT PRIMARY KEY,
  numero TEXT,
  situacao TEXT,
  relevante INTEGER NOT NULL DEFAULT 0,
  motivo TEXT,
  visto_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS contratos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE,
  tipo TEXT NOT NULL CHECK (tipo IN ('cilindro','pegue_monte','cubo_acrilico','tubo_biruta','caixa_revelacao','equipamento','estrutura','decoracao')),
  status TEXT NOT NULL DEFAULT 'aguardando_assinatura' CHECK (status IN ('rascunho','aguardando_assinatura','ativo','atrasado','arquivado','cancelado')),
  cliente_id INTEGER REFERENCES clientes(id),
  cliente_nome TEXT NOT NULL,
  cliente_doc TEXT,
  cliente_telefone TEXT,
  cotacao_id INTEGER REFERENCES cotacoes(id),
  comodato_id INTEGER REFERENCES comodatos(id),
  cilindro_id INTEGER REFERENCES cilindros(id),
  pedido_olist TEXT,
  titulo TEXT NOT NULL,
  itens_json TEXT NOT NULL DEFAULT '[]',
  endereco_evento TEXT,
  data_retirada TEXT NOT NULL,
  data_devolucao TEXT NOT NULL,
  devolvido_em TEXT,
  valor_locacao REAL NOT NULL DEFAULT 0,
  valor_caucao REAL NOT NULL DEFAULT 0,
  diaria_atraso REAL NOT NULL DEFAULT 50,
  valor_reposicao REAL NOT NULL DEFAULT 0,
  renovacoes INTEGER NOT NULL DEFAULT 0,
  texto TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  enviado_em TEXT,
  enviado_canal TEXT,
  envio_auto_status TEXT,
  envio_auto_erro TEXT,
  assinado_em TEXT,
  assinado_nome TEXT,
  assinado_doc TEXT,
  assinado_ip TEXT,
  assinatura_img TEXT,
  arquivado_em TEXT,
  arquivado_motivo TEXT,
  conferencia_devolucao TEXT,
  obs TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS contratos_status ON contratos(status, data_devolucao);
CREATE INDEX IF NOT EXISTS contratos_comodato ON contratos(comodato_id);
CREATE INDEX IF NOT EXISTS contratos_cotacao ON contratos(cotacao_id);

CREATE TABLE IF NOT EXISTS contrato_eventos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contrato_id INTEGER NOT NULL REFERENCES contratos(id) ON DELETE CASCADE,
  acao TEXT NOT NULL,
  detalhe TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS contrato_eventos_c ON contrato_eventos(contrato_id, id);

CREATE TABLE IF NOT EXISTS contrato_cilindros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contrato_id INTEGER NOT NULL REFERENCES contratos(id) ON DELETE CASCADE,
  cilindro_id INTEGER NOT NULL REFERENCES cilindros(id),
  papel TEXT NOT NULL DEFAULT 'ativo' CHECK (papel IN ('ativo','substituido','devolvido')),
  vinculado_em TEXT NOT NULL DEFAULT (datetime('now')),
  devolvido_em TEXT,
  substituido_por INTEGER REFERENCES cilindros(id),
  obs TEXT
);
CREATE INDEX IF NOT EXISTS contrato_cilindros_ctr ON contrato_cilindros(contrato_id);
CREATE INDEX IF NOT EXISTS contrato_cilindros_cil ON contrato_cilindros(cilindro_id);

CREATE TABLE IF NOT EXISTS contrato_modelos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL,
  versao INTEGER NOT NULL DEFAULT 1,
  titulo TEXT NOT NULL,
  texto TEXT NOT NULL,
  validado_juridico INTEGER NOT NULL DEFAULT 0,
  validado_por INTEGER REFERENCES usuarios(id),
  validado_em TEXT,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS contrato_modelos_tv ON contrato_modelos(tipo, versao);

CREATE TABLE IF NOT EXISTS cilindro_operacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idempotency_key TEXT UNIQUE,
  tipo TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'concluido',
  cliente_id INTEGER REFERENCES clientes(id),
  contrato_id INTEGER REFERENCES contratos(id),
  comodato_id INTEGER REFERENCES comodatos(id),
  cilindro_saida_id INTEGER REFERENCES cilindros(id),
  cilindro_retorno_id INTEGER REFERENCES cilindros(id),
  cilindro_origem_id INTEGER REFERENCES cilindros(id),
  cilindro_destino_id INTEGER REFERENCES cilindros(id),
  capacidade_solicitada TEXT,
  volume_antes REAL,
  volume_transferido REAL,
  volume_depois REAL,
  volume_comercializado REAL DEFAULT 0,
  perda_m3 REAL DEFAULT 0,
  tipo_medicao TEXT DEFAULT 'nominal',
  receita REAL NOT NULL DEFAULT 0,
  preco_m3 REAL,
  estorno_de INTEGER REFERENCES cilindro_operacoes(id),
  obs TEXT,
  evidencia TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS cilindro_operacoes_em ON cilindro_operacoes(em);
CREATE INDEX IF NOT EXISTS cilindro_operacoes_cli ON cilindro_operacoes(cliente_id, em);
CREATE INDEX IF NOT EXISTS cilindro_operacoes_saida ON cilindro_operacoes(cilindro_saida_id);
CREATE INDEX IF NOT EXISTS cilindro_operacoes_ret ON cilindro_operacoes(cilindro_retorno_id);

CREATE TABLE IF NOT EXISTS cilindro_inspecoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cilindro_id INTEGER NOT NULL REFERENCES cilindros(id),
  tipo TEXT NOT NULL DEFAULT 'hidrostatico',
  data_realizacao TEXT NOT NULL,
  validade_nova TEXT,
  fornecedor TEXT,
  custo REAL DEFAULT 0,
  resultado TEXT NOT NULL DEFAULT 'aprovado',
  obs TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS cilindro_inspecoes_cil ON cilindro_inspecoes(cilindro_id, id);

CREATE TABLE IF NOT EXISTS inventario_sessoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  localizacao TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta','fechada','cancelada')),
  esperados_qtd INTEGER NOT NULL DEFAULT 0,
  escaneados_qtd INTEGER NOT NULL DEFAULT 0,
  divergencias_qtd INTEGER NOT NULL DEFAULT 0,
  obs TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  fechado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  fechado_em TEXT
);

CREATE TABLE IF NOT EXISTS inventario_itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sessao_id INTEGER NOT NULL REFERENCES inventario_sessoes(id) ON DELETE CASCADE,
  cilindro_id INTEGER NOT NULL REFERENCES cilindros(id),
  codigo TEXT NOT NULL,
  esperado INTEGER NOT NULL DEFAULT 0,
  encontrado INTEGER NOT NULL DEFAULT 0,
  localizacao_registrada TEXT,
  condicao_encontrada TEXT,
  divergencia TEXT,
  aprovado_em TEXT,
  aprovado_por INTEGER REFERENCES usuarios(id),
  justificativa TEXT,
  escaneado_em TEXT,
  UNIQUE(sessao_id, cilindro_id)
);

CREATE TABLE IF NOT EXISTS rotas_paradas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL CHECK (tipo IN ('entrega','troca','retirada','visita')),
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','programado','em_rota','concluido','frustrado','reagendado','cancelado')),
  prioridade TEXT NOT NULL DEFAULT 'normal' CHECK (prioridade IN ('baixa','normal','alta','urgente')),
  data_programada TEXT,
  regiao TEXT,
  municipio TEXT DEFAULT 'Curitiba',
  bairro TEXT,
  endereco TEXT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  motorista_id INTEGER REFERENCES usuarios(id),
  capacidade_solicitada TEXT,
  cilindro_entrega_id INTEGER REFERENCES cilindros(id),
  cilindro_recolha_id INTEGER REFERENCES cilindros(id),
  contrato_id INTEGER REFERENCES contratos(id),
  operacao_id INTEGER REFERENCES cilindro_operacoes(id),
  receita_prevista REAL DEFAULT 0,
  obs TEXT,
  ocorrencia TEXT,
  evidencia TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  concluido_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  concluido_em TEXT
);
CREATE INDEX IF NOT EXISTS rotas_paradas_st ON rotas_paradas(status, data_programada);

CREATE TABLE IF NOT EXISTS atividades_comerciais (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL DEFAULT 'contato',
  resumo TEXT NOT NULL,
  proximo_contato TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS atividades_comerciais_cli ON atividades_comerciais(cliente_id, id);

CREATE TABLE IF NOT EXISTS metas_helio (
  chave TEXT PRIMARY KEY,
  meta_receita REAL NOT NULL DEFAULT 200000,
  preco_medio_m3 REAL NOT NULL DEFAULT 340,
  custo_medio_m3 REAL NOT NULL DEFAULT 145,
  tributacao_pct REAL NOT NULL DEFAULT 10,
  despesas_variaveis_pct REAL NOT NULL DEFAULT 6,
  custos_fixos REAL NOT NULL DEFAULT 38000,
  volume_medio_cliente REAL NOT NULL DEFAULT 7.8,
  ciclo_medio_dias INTEGER NOT NULL DEFAULT 15,
  atualizado_por INTEGER REFERENCES usuarios(id),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER,
  acao TEXT NOT NULL,
  alvo TEXT,
  detalhe TEXT,
  estado_antes TEXT,
  estado_depois TEXT,
  motivo TEXT,
  em TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

export const PARAMETROS_PADRAO = {
  dias_livres: '5',
  diaria: '100',
  dias_locacao: '3',
  diaria_locacao: '50',
  aviso_teste_dias: '90',
  perda_pct: '8',
  valor_hora: '80',
  bloco_minutos: '15',
  margem_pct: '15',
  arredondar_para: '1',
  prefixo_cilindro: 'PB',
  desconto_livre_pct: '10',
  desconto_gas_pct: '5',
  gas_sync_modo: 'manual',
  gas_contar_reservado: 'sim',
  empresa_whatsapp: '5541998848899',
  contrato_envio_auto: 'nao',
  contrato_webhook_url: '',
  contrato_webhook_token: '',
  olist_situacoes: 'aprovado,preparando envio,faturado,pronto para envio',
  modelo_contrato_pegue_monte: [
    'CONTRATO PARTICULAR DE LOCAÇÃO DE MATERIAIS PARA FESTAS – PEGUE E MONTE',
    '',
    'LOCADORA: Fly Balão Gás Hélio Ltda. (Play Balão), pessoa jurídica de direito privado, inscrita no CNPJ nº 02.328.782/0001-18, com sede à Rua Tenente Francisco Ferreira de Souza, nº 1539-C, CEP 81.630-010, Bairro Hauer, Curitiba/PR.',
    'LOCATÁRIO(A): {cliente}, CPF/CNPJ nº {documento}, telefone {telefone}.',
    'Contrato: {codigo} · Pedido Olist: {pedido}',
    'Local / Entrega: {endereco}',
    '',
    'As partes celebram o presente Contrato Particular de Locação de Materiais para Festas, regido pelos artigos 565 a 578 do Código Civil Brasileiro e pelas cláusulas seguintes:',
    '',
    'CLÁUSULA PRIMEIRA – DO OBJETO',
    'O presente contrato tem por objeto a locação dos materiais descritos no Checklist de Saída e Retorno abaixo, entregues em perfeito estado de conservação, limpeza e funcionamento:',
    '{itens}',
    '',
    'CLÁUSULA SEGUNDA – DO PRAZO',
    'A locação inicia-se em {data_retirada} e encerra-se na data de devolução estipulada em {data_devolucao}.',
    'Valor da locação: {valor_locacao} · Caução: {valor_caucao}.',
    'Em caso de atraso na devolução, será cobrada multa de R$ {diaria} por dia, além do valor da locação correspondente ao período excedente, até a efetiva devolução.',
    '',
    'CLÁUSULA TERCEIRA – DA ENTREGA E RETIRADA',
    'O LOCATÁRIO poderá retirar e devolver na loja da LOCADORA ou contratar entrega e recolhimento mediante taxa correspondente. Após a entrega, a responsabilidade pela guarda e conservação é integralmente do LOCATÁRIO até sua devolução.',
    '',
    'CLÁUSULA QUARTA – DAS OBRIGAÇÕES DO LOCATÁRIO',
    'I – utilizar os materiais apenas para a finalidade contratada; II – conservar os itens em perfeito estado; III – não emprestar, ceder ou sublocar; IV – devolver todos os itens limpos, completos e na data acordada; V – comunicar imediatamente qualquer dano, perda, furto ou extravio.',
    '',
    'CLÁUSULA QUINTA – DANOS, PERDAS E EXTRAVIOS',
    'Em caso de dano, quebra, perda, furto ou impossibilidade de reutilização, o LOCATÁRIO indenizará a LOCADORA pelo valor de reposição vigente, sem prejuízo da multa por atraso.',
    '',
    'CLÁUSULA SEXTA – DISPOSIÇÕES GERAIS E FORO',
    'O presente contrato constitui título executivo extrajudicial (art. 784, III, CPC). Fica eleito o Foro Central da Comarca da Região Metropolitana de Curitiba/PR.',
  ].join('\n'),
  modelo_contrato_cubo_acrilico: [
    'CONTRATO DE LOCAÇÃO DO KIT CUBOS DE ACRÍLICO',
    '',
    'Proprietária: Fly Balão Gás Hélio Ltda. (Play Balão), Rua Tenente Francisco Ferreira de Souza, 1539-C, Hauer, Curitiba/PR, CNPJ 02.328.782/0001-18.',
    'Cliente: {cliente} · CPF/CNPJ: {documento} · Tel: {telefone}',
    'Contrato: {codigo} · Pedido Olist: {pedido}',
    'Endereço de entrega/recolhimento: {endereco}',
    '',
    'ITENS LOCADOS:',
    '{itens}',
    '',
    '1. O objeto consiste no aluguel de 03 (três) cubos de acrílico transparente (40cm, 60cm e 80cm) em perfeito estado de conservação, para uso exclusivo como peças decorativas em festas.',
    '2. Retirada/Entrega em {data_retirada} e devolução/recolhimento até {data_devolucao} (prazo padrão 48 horas). Valor: {valor_locacao} · Caução (na retirada): {valor_caucao}.',
    '3. Havendo obstáculo ou atraso na devolução, o cliente pagará multa diária de R$ {diaria}, acrescida de juros de 1% ao mês e correção monetária até a efetiva devolução.',
    '4. Caso o cliente danifique o Kit Cubos de Acrílico ou não o devolva em até 05 (cinco) dias contados da entrega, pagará à proprietária o valor de R$ 1.650,00 (um mil, seiscentos e cinquenta reais) a título de indenização.',
    '5. Fica eleito o Foro da Comarca de Curitiba/PR, com honorários advocatícios de 20% em caso de cobrança judicial.',
  ].join('\n'),
  modelo_contrato_tubo_biruta: [
    'TERMO DE RESPONSABILIDADE PARA TUBO BIRUTA',
    '',
    'Proprietária: Fly Balão Gás Hélio Ltda. (Play Balão), Rua Tenente Francisco Ferreira de Souza, 1539-C, Hauer, Curitiba/PR, CNPJ 02.328.782/0001-18.',
    'Cliente: {cliente} · CPF/CNPJ: {documento} · Tel: {telefone}',
    'Contrato: {codigo} · Pedido Olist: {pedido}',
    'Local da instalação: {endereco}',
    '',
    'EQUIPAMENTO LOCADO:',
    '{itens}',
    '',
    '1. O objeto consiste no aluguel de Tubo(s) Biruta composto(s) de motor elétrico e capa de náilon em perfeito estado de conservação e funcionamento.',
    '2. Entrega em {data_retirada} e recolhimento/devolução até {data_devolucao} (prazo padrão 24 horas), devendo permanecer em perfeito estado à disposição no endereço informado.',
    '3. Havendo atraso ou obstáculo na devolução, incidirá multa diária de R$ {diaria}, acrescida de juros de 1% ao mês e correção monetária.',
    '4. Caso o cliente danifique o equipamento ou não o devolva em até 05 (cinco) dias, pagará a indenização de R$ 3.180,00 (três mil, cento e oitenta reais) por unidade, acrescida de juros e correção monetária.',
    '5. Atenção à voltagem do local (110V / 220V) conforme indicado nos itens acima. Foro eleito: Comarca de Curitiba/PR (honorários de 20%).',
  ].join('\n'),
  modelo_contrato_caixa_revelacao: [
    'TERMO DE RESPONSABILIDADE PARA CAIXA DE REVELAÇÃO',
    '',
    'Proprietária: Fly Balão Gás Hélio Ltda. (Play Balão), Rua Tenente Francisco Ferreira de Souza, 1539-C, Hauer, Curitiba/PR, CNPJ 02.328.782/0001-18.',
    'Cliente: {cliente} · CPF/CNPJ: {documento} · Tel: {telefone}',
    'Contrato: {codigo} · Pedido Olist: {pedido}',
    '',
    'OBJETO:',
    '{itens}',
    '',
    '1. Locação de Caixa de Revelação revestida em TNT e decorada, em perfeito estado de conservação. Retirada: {data_retirada} · Devolução até: {data_devolucao}.',
    '2. Valor da locação: {valor_locacao}, mais caução de {valor_caucao}. Retornando em perfeito estado, o caução é integralmente devolvido ao cliente.',
    '3. Em caso de extravio, dano ou não devolução da caixa de revelação, o valor do caução / indenização (R$ 50,00) será retido/cobrado pela proprietária.',
  ].join('\n'),
  modelo_contrato_equipamento: [
    'TERMO DE RESPONSABILIDADE — EQUIPAMENTOS (COMPRESSOR / INFLADOR / MÁQUINA DE FUMAÇA)',
    '',
    'Proprietária: Fly Balão Gás Hélio Ltda. (Play Balão), Rua Tenente Francisco Ferreira de Souza, 1539-C, Hauer, Curitiba/PR, CNPJ 02.328.782/0001-18.',
    'Cliente: {cliente} · CPF/CNPJ: {documento} · Tel: {telefone}',
    'Contrato: {codigo} · Pedido Olist: {pedido}',
    'Endereço: {endereco}',
    '',
    'EQUIPAMENTO(S) LOCADO(S):',
    '{itens}',
    '',
    '1. Entrega/Retirada em {data_retirada}, com devolução/recolhimento no prazo mínimo de 24h e máximo até {data_devolucao} (padrão 3 dias úteis), em perfeito estado de funcionamento.',
    '2. Em caso de atraso na devolução sem renovação prévia, aplica-se multa diária de R$ {diaria} até a efetiva restituição.',
    '3. Em caso de dano (inclusive ligação em voltagem incorreta) ou não devolução em até 30 (trinta) dias, o cliente pagará indenização no valor de reposição especificado acima (R$ 1.500,00 compressor / R$ 1.000,00 máquina de fumaça), acrescida de juros de 1% ao mês e correção monetária.',
    '4. Foro eleito: Comarca de Curitiba/PR, com honorários advocatícios de 20%.',
  ].join('\n'),
  modelo_contrato_estrutura: [
    'CONTRATO DE LOCAÇÃO DE ESTRUTURAS E EQUIPAMENTOS',
    '(Arcos, Birutas, Torres de Balão, Painéis, Bases e Suportes)',
    '',
    'Locadora: Fly Balão Gás Hélio Ltda. (Play Balão), Rua Tenente Francisco Ferreira de Souza, 1539, Curitiba/PR, CNPJ 02.328.782/0001-18.',
    'Locatário(a): {cliente} · CPF/CNPJ: {documento} · Tel: {telefone}',
    'Contrato: {codigo} · Pedido Olist: {pedido}',
    'Local do evento/entrega: {endereco}',
    '',
    'ESTRUTURAS / EQUIPAMENTOS LOCADOS:',
    '{itens}',
    '',
    'Data de entrega/retirada: {data_retirada}',
    'Data limite de devolução/recolhimento: {data_devolucao}',
    'Valor da locação: {valor_locacao} · Diária após prazo: R$ {diaria}',
    '',
    '1. As estruturas metálicas, bases, hastes, suportes de arco, birutas, torres, painéis e demais acessórios pertencem exclusivamente à Play Balão e são cedidos por prazo determinado.',
    '2. O locatário responsabiliza-se pela guarda, integridade e conservação das estruturas durante todo o período de permanência no local do evento, devendo disponibilizá-las desmontáveis/acessíveis na data combinada para devolução ou recolhimento.',
    '3. Havendo retenção além do prazo sem renovação formal, incidirá diária de R$ {diaria} por dia de atraso até a efetiva devolução.',
    '4. Em caso de dano estrutural, extravio ou não devolução em até 15 (quinze) dias após o vencimento, o locatário pagará o valor integral de reposição dos equipamentos.',
    '5. Fica eleito o Foro da Comarca de Curitiba/PR.',
  ].join('\n'),
  modelo_contrato_decoracao: [
    'CONTRATO DE PRESTAÇÃO DE SERVIÇO DE DECORAÇÃO E LOCAÇÃO DE PEÇAS',
    '',
    'Contratada: Fly Balão Gás Hélio Ltda. (Play Balão), Curitiba/PR, CNPJ 02.328.782/0001-18.',
    'Contratante: {cliente} · CPF/CNPJ: {documento} · Tel: {telefone}',
    'Contrato: {codigo} · Pedido Olist: {pedido}',
    'Local do evento: {endereco}',
    '',
    'ITENS E ESTRUTURAS DO EVENTO:',
    '{itens}',
    '',
    'Data do evento/montagem: {data_retirada}',
    'Data de devolução/recolhimento das estruturas: {data_devolucao}',
    'Valor acordado: {valor_locacao}',
    '',
    '1. Os balões e itens descartáveis integram a decoração contratada; já estruturas, painéis, suportes, bases, ursos e peças de acervo permanecem de propriedade da Play Balão e devem retornar íntegros na data acordada.',
    '2. Após a data de devolução/recolhimento, sem renovação formalizada, aplica-se diária de R$ {diaria} até a devolução.',
    '3. Danos ou extravios das peças locadas serão cobrados pelo valor de reposição vigente.',
    '4. Fica eleito o Foro da Comarca de Curitiba/PR.',
  ].join('\n'),
  termo_texto: [
    'CONTRATO PARTICULAR DE COMODATO (EMPRÉSTIMO GRATUITO) DE CILINDROS/EQUIPAMENTOS',
    '',
    'COMODANTE: Fly Balão Gás Hélio Ltda. (Play Balão), CNPJ/MF nº 02.328.782/0001-18, Rua Tenente Francisco Ferreira de Souza, nº 1539-C, CEP 81.630-010, Hauer, Curitiba/PR.',
    'COMODATÁRIO(A): {cliente} · CPF/CNPJ: {documento} · Tel: {telefone}',
    'Contrato: {codigo} · Pedido Olist: {pedido}',
    '',
    'CLÁUSULA PRIMEIRA – OBJETO DO CONTRATO',
    'A COMODANTE cede em comodato (empréstimo gratuito) ao COMODATÁRIO o(s) equipamento(s) em perfeito estado de funcionamento:',
    '{itens}',
    '',
    'CLÁUSULA SEGUNDA – PRAZO DE VIGÊNCIA',
    'Entregue em {entregue_em}, com vigência de {dias_livres} dia(s), devendo ser restituído até {limite}, sob pena de responder por aluguel diário de R$ {diaria} até a efetiva restituição.',
    'Parágrafo único: O não pagamento de nota fiscal/boleto rescinde o comodato de pleno direito com obrigação de restituição imediata.',
    '',
    'CLÁUSULA TERCEIRA – OBRIGAÇÕES DO COMODATÁRIO',
    'Utilizar exclusivamente para enchimento de balões para eventos/festividades, vedada a cessão a terceiros, manter longe do alcance de crianças e restituir em perfeitas condições no prazo (art. 394 e 397 CC).',
    '',
    'CLÁUSULA QUARTA – CONDIÇÕES GERAIS E INDENIZAÇÃO',
    'Regido pelos artigos 579 a 585 do Código Civil Brasileiro. Em caso de dano, perda, furto ou roubo, o COMODATÁRIO indenizará pelos valores especificados (Cilindro R$ 2.500,00 / Regulador R$ 500,00), sem prejuízo do aluguel diário.',
    'Constitui título executivo extrajudicial (art. 784, III, CPC). Foro eleito: Comarca da Região Metropolitana de Curitiba/PR, com honorários advocatícios de 20%.',
  ].join('\n'),
};

const TIPOS = [
  ['K50', 'Kit 50', 0.5, 1], ['G', 'G', 1.0, 2], ['PC', 'PC', 1.5, 3], ['PP', 'PP', 2.2, 4],
  ['Q', 'Q', 2.8, 5], ['R', 'R', 5.3, 6], ['T', 'T', 7.8, 7],
];
// Tabela oficial Gás Hélio Maio/2025: [Cliente Final, Tabela Especial Decorador/Revenda]
const PRECOS_GAS = {
  K50: [303.20, 261.80],
  G: [551.87, 456.20],
  PC: [689.86, 620.90],
  PP: [801.80, 747.80],
  Q: [1020.59, 950.57],
  R: [1875.77, 1415.60],
  T: [2759.39, 2083.40],
};

// Kits oficiais de Pegue e Monte & Locação (extraídos dos PDFs oficiais em E:\jow\PEGUE E MONTE - PREÇOS)
const KITS_LOCACAO_OFICIAIS = [
  ['pegue_monte|Mesa Sophia Pocket Table', 'Mesa Sophia (Pocket Table + Painel + Guirlanda)', 'Pegue e Monte e Locação', 530.00, 'Inclui entrega, recolhimento e instalação: 01 Mesa pocket table branca, conjunto de tecidos floral azul/branco, placa MDF com imãs + personalização, vaso vidro azul, buquê flores permanentes, guirlanda de balões, prato bolo azul petróleo e 4 bandejas.', '01 Mesa pocket table branca\n01 Conjunto tecidos floral azul/branco\n01 Placa MDF personalizada\n01 Vaso vidro azul + buquê\n01 Prato pedestal azul petróleo 22cm\n04 Bandejas (branca, azul petróleo, azul gris)', null, 'PEGUE E MONTE - PREÇOS', 2026, 1],
  ['pegue_monte|Mesa Pedro Pocket Table', 'Mesa Pedro Fazendinha (Pocket Table + 3 Metalizados)', 'Pegue e Monte e Locação', 530.00, 'Inclui entrega, recolhimento e instalação: 01 Mesa pocket table creme, tecidos xadrez/madeira, placa MDF + idade personalizada, leiteira vaquinha, flores amarelas, guirlanda, 3 metalizados 14" (vaquinha, porquinho, ovelhinha) e 5 bandejas/pedestais verde menta.', '01 Mesa pocket table creme\n01 Leiteira cerâmica vaquinha (810005)\n01 Prato pedestal bolo verde menta 22cm (599645)\n01 Prato pedestal doces verde menta 22cm (599650)\n01 Bandeja sextavada verde menta 18cm (599629)\n01 Tampo pedestal flower verde menta 23cm (599666)\n01 Bandeja retangular verde menta 30cm (599625)', null, 'PEGUE E MONTE - PREÇOS', 2026, 1],
  ['pegue_monte|Decoração Manu com Mesa', 'Decoração Manu com Mesa + Arco Romano + Guirlanda 3m', 'Pegue e Monte e Locação', 790.00, 'Inclui entrega, recolhimento e instalação: Mesa pocket table branca, placa MDF personalizada, painel romano 1m×2m cinza, guirlanda orgânica 3m, balão número 40" com base e 5 bandejas/pedestais terracota/rosé.', '01 Mesa pocket table branca\n01 Painel romano 1m x 2m + tecido malha cinza\n01 Prato pedestal bolo terracota 32cm (599649)\n01 Prato pedestal doces rose 22cm (599638)\n02 Bandejas sextavadas terracota 18cm/15cm (599635/599634)\n01 Bandeja retangular rose 30cm (599623)', null, 'PEGUE E MONTE - PREÇOS', 2026, 1],
  ['pegue_monte|Decoração Manu com Cubos Acrílico', 'Decoração Manu com 3 Cubos de Acrílico + Arco Romano', 'Pegue e Monte e Locação', 849.00, 'Inclui entrega, recolhimento e instalação: 03 Cubos de acrílico transparente (80/60/40cm), painel romano 1m×2m cinza, guirlanda orgânica 3m, balão número 40" com base e 5 bandejas/pedestais terracota/rosé.', '03 Cubos de acrílico transparente (80cm, 60cm, 40cm)\n01 Painel romano 1m x 2m + tecido cinza\n05 Bandejas/pedestais terracota e rosé', null, 'PEGUE E MONTE - PREÇOS', 2026, 1],
  ['pegue_monte|Mesa Daniel Mickey Mouse', 'Mesa Daniel Mickey Mouse (Pocket Table + Hélio)', 'Pegue e Monte e Locação', 490.00, 'Inclui entrega, recolhimento e instalação em Curitiba: Mesa pocket table branca, 5 bandejas/pedestais amarelo/clear, arranjo mesa Mickey 14", arranjo mouse preto personalizado c/ 3 balões hélio e guirlanda de chão.', '01 Mesa pocket table branca\n01 Tampo pedestal bolo amarelo 21cm (599620)\n01 Bandeja orgânica amarelo butter 25cm (599617)\n03 Bandejas premium clear (599658/599659/599626)', null, 'PEGUE E MONTE - PREÇOS', 2026, 1],
  ['pegue_monte|Mesa Ana Paula Turma da Mônica', 'Mesa Ana Paula Turma da Mônica (Pocket Table)', 'Pegue e Monte e Locação', 455.00, 'Inclui entrega, recolhimento e instalação em Curitiba: Mesa pocket table creme, 5 bandejas/pedestais terracota/mostarda, personalização, arranjo Melancia 10" + nº 14", guirlanda painel 1m e guirlanda de chão.', '01 Mesa pocket table creme\n02 Tampos pedestal terracota/mostarda (599649)\n03 Bandejas terracota/mostarda (599614/599635/599634)', null, 'PEGUE E MONTE - PREÇOS', 2026, 1],
  ['pegue_monte|Kit 3 Cubos de Acrílico', 'Locação Kit 3 Cubos de Acrílico (40cm, 60cm e 80cm)', 'Pegue e Monte e Locação', 135.00, 'Kit com 3 cubos transparentes (40/60/80cm) por R$ 135,00 (ou R$ 50,00/un). Caução R$ 50,00 na retirada. Opcional: balões para decorar os 3 cubos +R$ 89,00.', '03 Cubos de acrílico transparente (40cm, 60cm, 80cm)', null, 'LOCAÇÃO ACRILICO.pdf', 2026, 0],
  ['pegue_monte|Caixa de Revelação Decorada', 'Locação Caixa de Revelação Decorada (Grande/Pequena)', 'Pegue e Monte e Locação', 65.60, 'Caixa revestida em TNT e decorada. Locação R$ 65,60 + Caução R$ 50,00 (devolvido no retorno em perfeito estado).', '01 Caixa de revelação revestida em TNT e decorada', null, 'TERMO CAIXA REVELAÇÃO', 2026, 0],
];

const MATERIAIS = [
  ['Hélio — por m³ (regra Kit 50)', 'gas', 'm³', 1, 567, 0],
  ['Gás para látex 9"', 'gas', 'un', 1, 4.5, 0],
  ['Gás para látex 11"/12"', 'gas', 'un', 1, 5.9, 0],
  ['Gás para látex 16"', 'gas', 'un', 1, 24.6, 0],
  ['Gás para foil 18"–20"', 'gas', 'un', 1, 8.5, 0],
  ['Gás para foil letra/número 38"–40"', 'gas', 'un', 1, 29.1, 0],
  ['Gás para deco bubble 24"', 'gas', 'un', 1, 19.3, 0],
];

const ENTREGAS = [];

let pronto = false;

export async function garantirEsquema(env) {
  if (pronto) return;
  const db = env.DB;
  const versao = await db.prepare(`SELECT valor FROM meta WHERE chave='versao'`).first('valor').catch(() => null);
  const addCols = async (tabela, cols) => {
    const tem = (await db.prepare(`PRAGMA table_info(${tabela})`).all()).results.map((c) => c.name);
    for (const [c, t] of cols) if (!tem.includes(c)) await db.prepare(`ALTER TABLE ${tabela} ADD COLUMN ${c} ${t}`).run();
  };

  if (versao === '16') {
    // v16 → v17: Plataforma Especialista em Gestão de Cilindros de Gás Hélio (100% compatível e sem apagar nenhum dado existente!)
    await addCols('cilindro_tipos', [['ativo', 'INTEGER NOT NULL DEFAULT 1']]);
    await addCols('clientes', [
      ['nome_fantasia', 'TEXT'], ['documento_limpo', 'TEXT'], ['whatsapp', 'TEXT'],
      ['endereco', 'TEXT'], ['bairro', 'TEXT'], ['cidade', "TEXT DEFAULT 'Curitiba'"],
      ['regiao', 'TEXT'], ['rota', 'TEXT'], ['lat', 'REAL'], ['lng', 'REAL'],
      ['segmento', 'TEXT'], ['responsavel_compras', 'TEXT'], ['vendedor_id', 'INTEGER'], ['obs', 'TEXT'],
      ['preco_m3', 'REAL'], ['precos_json', 'TEXT'],
      ['etapa_funil', "TEXT NOT NULL DEFAULT 'recorrente'"],
      ['situacao_comercial', "TEXT NOT NULL DEFAULT 'ativo'"],
      ['potencial_m3_mes', 'REAL'], ['capacidade_preferida', 'TEXT'], ['qtd_cilindros_est', 'INTEGER'],
      ['freq_recarga_dias', 'INTEGER'], ['fornecedor_atual', 'TEXT'], ['preco_concorrente', 'REAL'],
      ['preco_proposto', 'REAL'], ['potencial_reais_mes', 'REAL'],
      ['proximo_contato', 'TEXT'], ['proxima_acao', 'TEXT'], ['motivo_perda', 'TEXT'],
    ]);
    await addCols('cilindros', [
      ['fabricante', 'TEXT'], ['data_aquisicao', 'TEXT'], ['valor_aquisicao', 'REAL'],
      ['foto', 'TEXT'], ['condicao_fisica', "TEXT NOT NULL DEFAULT 'boa'"], ['ultima_inspecao', 'TEXT'],
      ['localizacao', "TEXT NOT NULL DEFAULT 'na_play'"],
      ['condicao_op', "TEXT NOT NULL DEFAULT 'vazio'"],
      ['situacao_com', "TEXT NOT NULL DEFAULT 'disponivel'"],
      ['contrato_ativo_id', 'INTEGER'], ['ultima_mov_em', 'TEXT'],
    ]);
    await addCols('auditoria', [
      ['estado_antes', 'TEXT'], ['estado_depois', 'TEXT'], ['motivo', 'TEXT'],
    ]);
    const novasTabs = /^(CREATE (TABLE|UNIQUE INDEX|INDEX) IF NOT EXISTS (contrato_cilindros|contrato_modelos|cilindro_operacoes|cilindro_inspecoes|inventario_sessoes|inventario_itens|rotas_paradas|atividades_comerciais|metas_helio|clientes_doc_unico|cilindros_serie_unico))/;
    for (const sql of dividir(SQL)) {
      if (novasTabs.test(sql)) {
        try { await db.prepare(sql).run(); } catch (e) { console.error('v17 sql', e?.message || e); }
      }
    }
    // Preenche dimensões 3D dos cilindros já existentes sem perder nada
    await db.batch([
      db.prepare(`UPDATE cilindros SET
        localizacao = CASE local WHEN 'cliente' THEN 'no_cliente' WHEN 'manutencao' THEN 'em_manutencao' WHEN 'conferir' THEN 'desconhecida' ELSE 'na_play' END,
        condicao_op = CASE local WHEN 'manutencao' THEN 'em_manutencao' WHEN 'baixado' THEN 'baixado' ELSE gas END,
        situacao_com = CASE
          WHEN local = 'cliente' AND propriedade = 'play' THEN 'em_comodato'
          WHEN local = 'cliente' THEN 'sem_vinculo'
          WHEN local IN ('manutencao','baixado','conferir') THEN 'sem_vinculo'
          ELSE 'disponivel'
        END,
        ultima_mov_em = COALESCE((SELECT max(em) FROM movimentos m WHERE m.cilindro_id = cilindros.id), criado_em)`),
      db.prepare(`UPDATE clientes SET whatsapp = COALESCE(whatsapp, telefone) WHERE telefone IS NOT NULL`),
      db.prepare(`INSERT OR IGNORE INTO metas_helio (chave) VALUES ('padrao')`),
      db.prepare(`INSERT OR IGNORE INTO contrato_cilindros (contrato_id, cilindro_id, papel, vinculado_em, devolvido_em)
        SELECT id, cilindro_id, CASE WHEN status IN ('arquivado','cancelado') THEN 'devolvido' ELSE 'ativo' END, criado_em, devolvido_em
        FROM contratos WHERE cilindro_id IS NOT NULL`),
      db.prepare(`UPDATE cilindros SET contrato_ativo_id = (
        SELECT id FROM contratos ct WHERE ct.cilindro_id = cilindros.id AND ct.status NOT IN ('arquivado','cancelado') ORDER BY ct.id DESC LIMIT 1
      ) WHERE localizacao = 'no_cliente'`),
      db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', ?)`).bind(VERSAO),
    ]);
    await semearModelosContrato(db);
    pronto = true;
    return;
  }

  if (versao === '15') {
    // v15 → v16: amplia tipos oficiais de contratos (cubo_acrilico, tubo_biruta, caixa_revelacao, equipamento),
    // atualiza modelos jurídicos oficiais e semeia os 8 kits reais de Pegue e Monte & Locação.
    const sqlCtr = await db.prepare(`SELECT sql FROM sqlite_master WHERE name = 'contratos'`).first('sql');
    if (sqlCtr && !sqlCtr.includes("'cubo_acrilico'")) {
      const cols = (await db.prepare(`PRAGMA table_info(contratos)`).all()).results.map((c) => c.name);
      const criarCtr = dividir(SQL).filter((c) => /^CREATE (TABLE|INDEX) IF NOT EXISTS (contratos|contratos_status|contratos_comodato|contratos_cotacao)\b/.test(c));
      const ops = [
        db.prepare('PRAGMA defer_foreign_keys = ON'),
        db.prepare(`DROP TABLE IF EXISTS _bk_contratos`),
        db.prepare(`CREATE TABLE _bk_contratos AS SELECT * FROM contratos`),
        db.prepare(`DROP TABLE contratos`),
        ...criarCtr.map((s) => db.prepare(s)),
        db.prepare(`INSERT INTO contratos (${cols.join(', ')}) SELECT ${cols.join(', ')} FROM _bk_contratos`),
        db.prepare(`DROP TABLE _bk_contratos`),
      ];
      await db.batch(ops);
    }
    const chavesModelos = ['termo_texto', 'modelo_contrato_pegue_monte', 'modelo_contrato_cubo_acrilico', 'modelo_contrato_tubo_biruta', 'modelo_contrato_caixa_revelacao', 'modelo_contrato_equipamento'];
    const opsM = chavesModelos.map((k) => db.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, PARAMETROS_PADRAO[k]));
    opsM.push(db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', ?)`).bind(VERSAO));
    await db.batch(opsM);
    await semearKitsLocacao(db);
    await db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '16')`).run();
    return garantirEsquema(env);
  }

  if (versao === '14') {
    // v14 → v15: Central de Contratos unificada (cilindros + pegue e monte + estruturas/arcos/birutas/torres)
    // e campos de cliente/locação nos orçamentos.
    await addCols('cotacoes', [
      ['cliente_id', 'INTEGER'],
      ['cliente_nome', 'TEXT'],
      ['cliente_telefone', 'TEXT'],
      ['tem_locacao', 'INTEGER NOT NULL DEFAULT 0'],
      ['itens_locacao', 'TEXT'],
      ['data_devolucao', 'TEXT'],
    ]);
    for (const sql of dividir(SQL)) {
      if (/^CREATE (TABLE|INDEX) IF NOT EXISTS (contratos|contratos_status|contratos_comodato|contratos_cotacao|contrato_eventos|contrato_eventos_c)\b/.test(sql)) {
        await db.prepare(sql).run();
      }
    }
    const paramNovos = ['dias_locacao', 'diaria_locacao', 'empresa_whatsapp', 'contrato_envio_auto', 'contrato_webhook_url', 'contrato_webhook_token', 'modelo_contrato_pegue_monte', 'modelo_contrato_cubo_acrilico', 'modelo_contrato_tubo_biruta', 'modelo_contrato_caixa_revelacao', 'modelo_contrato_equipamento', 'modelo_contrato_estrutura', 'modelo_contrato_decoracao'];
    const ops = paramNovos.map((k) => db.prepare(`INSERT OR IGNORE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, PARAMETROS_PADRAO[k]));
    ops.push(db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '15')`));
    await db.batch(ops);
    // Importa comodatos existentes para a Central de Contratos sem duplicar
    const koms = (await db.prepare(`
      SELECT k.*, c.codigo cil_cod, t.nome tipo_nome, cl.nome cl_nome, cl.documento cl_doc, cl.telefone cl_tel
      FROM comodatos k
      JOIN cilindros c ON c.id = k.cilindro_id
      JOIN cilindro_tipos t ON t.codigo = c.tipo
      JOIN clientes cl ON cl.id = k.cliente_id
      WHERE NOT EXISTS (SELECT 1 FROM contratos ct WHERE ct.comodato_id = k.id)
    `).all()).results;
    for (let idx = 0; idx < koms.length; idx++) {
      const k = koms[idx];
      const diasTotal = (Number(k.dias_livres) || 5) + (Number(k.prorrogacao_dias) || 0);
      const [a, m, d] = String(k.entregue_em).slice(0, 10).split('-').map(Number);
      const limite = new Date(Date.UTC(a, m - 1, d + diasTotal)).toISOString().slice(0, 10);
      const st = k.status === 'encerrado' ? 'arquivado' : (k.termo_aceite_em ? 'ativo' : 'aguardando_assinatura');
      const cod = `CTR-${String(k.entregue_em).slice(0, 4)}-C${String(k.id).padStart(4, '0')}`;
      const itens = JSON.stringify([
        { codigo: k.cil_cod, nome: `Cilindro ${k.cil_cod} (${k.tipo_nome})`, qtd: 1, valor_locacao: 0, valor_reposicao: 2500 },
        { codigo: 'REG', nome: 'Regulador de Pressão para Gás Hélio', qtd: 1, valor_locacao: 0, valor_reposicao: 500 },
      ]);
      await db.prepare(`
        INSERT OR IGNORE INTO contratos (
          codigo, tipo, status, cliente_id, cliente_nome, cliente_doc, cliente_telefone,
          comodato_id, cilindro_id, pedido_olist, titulo, itens_json,
          data_retirada, data_devolucao, devolvido_em, diaria_atraso, valor_reposicao,
          texto, token, assinado_em, assinado_nome, assinado_doc, assinado_ip,
          arquivado_em, arquivado_motivo, criado_por
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).bind(
        cod, 'cilindro', st, k.cliente_id, k.cl_nome, k.cl_doc, k.cl_tel,
        k.id, k.cilindro_id, k.pedido_olist, `Comodato Cilindro ${k.cil_cod} (${k.tipo_nome}) + Regulador`, itens,
        k.entregue_em, limite, k.devolvido_em, k.diaria, 3000,
        k.termo_texto || PARAMETROS_PADRAO.termo_texto, k.termo_token,
        k.termo_aceite_em, k.termo_aceite_nome, k.termo_aceite_doc, k.termo_aceite_ip,
        k.devolvido_em ? `${k.devolvido_em} 12:00:00` : null, k.devolvido_em ? 'Cilindro devolvido' : null, k.entregue_por
      ).run();
    }
    return garantirEsquema(env);
  }

  if (versao === '13') {
    // v13 → v14: conciliação de gás m³ (cilindros × Olist), proposta comercial para cliente, foto de referência e índice de performance.
    await addCols('cilindros', [['gas_m3', 'REAL']]);
    await addCols('gas_produtos', [['nome', 'TEXT'], ['modo', "TEXT NOT NULL DEFAULT 'cilindro'"], ['saldo_olist', 'REAL'], ['saldo_em', 'TEXT']]);
    await addCols('fichas', [['foto_ref', 'TEXT']]);
    await addCols('cotacoes', [
      ['proposta_token', 'TEXT'], ['proposta_validade', 'TEXT'],
      ['aprovado_em', 'TEXT'], ['aprovado_nome', 'TEXT'], ['aprovado_tel', 'TEXT'], ['aprovado_ip', 'TEXT'],
    ]);
    for (const sql of dividir(SQL)) {
      if (/^CREATE (TABLE|INDEX) IF NOT EXISTS (gas_conciliacoes|ficha_itens_ficha)\b/.test(sql)) await db.prepare(sql).run();
    }
    await db.batch([
      db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS cotacoes_proposta ON cotacoes(proposta_token)`),
      db.prepare(`UPDATE cilindros SET gas_m3 = CASE gas WHEN 'cheio' THEN (SELECT m3 FROM cilindro_tipos t WHERE t.codigo = cilindros.tipo) WHEN 'vazio' THEN 0 ELSE ROUND((SELECT m3 FROM cilindro_tipos t WHERE t.codigo = cilindros.tipo) * 0.5, 2) END WHERE gas_m3 IS NULL`),
      db.prepare(`UPDATE cotacoes SET proposta_token = lower(hex(randomblob(16))) WHERE proposta_token IS NULL`),
      db.prepare(`INSERT OR IGNORE INTO parametros (chave, valor) VALUES ('gas_sync_modo', 'manual')`),
      db.prepare(`INSERT OR IGNORE INTO parametros (chave, valor) VALUES ('gas_contar_reservado', 'sim')`),
      db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '14')`),
    ]);
    return garantirEsquema(env);
  }
  if (versao === '12') {
    for (const sql of dividir(SQL)) if (/^CREATE (TABLE|INDEX) IF NOT EXISTS cotacoes/.test(sql)) await db.prepare(sql).run();
    await addCols('fichas', [['cotacao_id', 'INTEGER']]);
    await db.prepare(`CREATE INDEX IF NOT EXISTS fichas_cotacao ON fichas(cotacao_id)`).run();
    const orcs = (await db.prepare(`SELECT id, nome, data_evento, criado_por, status, pedido_id, pedido_olist, COALESCE(atualizado_em, datetime('now')) criado_em FROM fichas WHERE natureza = 'orcamento' AND ativo = 1 AND cotacao_id IS NULL`).all()).results;
    for (const f of orcs) {
      const st = f.status === 'cancelado' ? 'cancelada' : f.pedido_id || f.status === 'lancado' ? 'lancada' : 'aberta';
      const r = await db.prepare(`INSERT INTO cotacoes (nome, data_evento, status, pedido_id, pedido_olist, link, criado_por, criado_em, atualizado_em) VALUES (?,?,?,?,?, lower(hex(randomblob(16))), ?, ?, ?)`)
        .bind(f.nome, f.data_evento, st, f.pedido_id, f.pedido_olist, f.criado_por, f.criado_em, f.criado_em).run();
      await db.prepare(`UPDATE fichas SET cotacao_id = ? WHERE id = ?`).bind(r.meta.last_row_id, f.id).run();
    }
    await db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '13')`).run();
    return garantirEsquema(env);
  }
  if (versao === '11') {
    await semearCatalogo(db);
    const ops = CATALOGO.map((x) => db.prepare(`UPDATE ideias SET foto = ?, tema = ?, nome = ? WHERE chave = ?`).bind(x.foto, x.tema, x.nome, x.chave));
    for (let i = 0; i < ops.length; i += 50) await db.batch(ops.slice(i, i + 50));
    const ms = (await db.prepare(`SELECT id, nome FROM materiais WHERE olist_id IS NOT NULL AND COALESCE(pacote_confirmado, 0) = 0 AND pacote_qtd = 1`).all()).results;
    for (const m of ms) {
      const c = conteudoNoNome(m.nome);
      if (c) await db.prepare(`UPDATE materiais SET pacote_qtd = ?, unidade = ? WHERE id = ?`).bind(c.qtd, c.unidade, m.id).run();
    }
    await db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '12')`).run();
    return garantirEsquema(env);
  }
  if (versao === '10') {
    for (const sql of dividir(SQL)) if (/^CREATE (TABLE|INDEX) IF NOT EXISTS estoque_baixas/.test(sql)) await db.prepare(sql).run();
    await db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '11')`).run();
    return garantirEsquema(env);
  }
  if (versao === '9') {
    await addCols('usuarios', [['convite', 'TEXT'], ['convite_expira', 'TEXT']]);
    await addCols('olist_vistos', [['motivo', 'TEXT']]);
    await db.batch([
      db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS usuarios_convite ON usuarios(convite)`),
      db.prepare(`DELETE FROM olist_vistos WHERE relevante = 0`),
      db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '10')`),
    ]);
    return garantirEsquema(env);
  }
  if (versao === '8') {
    await addCols('fichas', [['ideia_id', 'INTEGER'], ['foto', 'TEXT']]);
    for (const sql of dividir(SQL)) if (/^CREATE TABLE IF NOT EXISTS ideias\b/.test(sql)) await db.prepare(sql).run();
    await semearCatalogo(db);
    await db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '9')`).run();
    return garantirEsquema(env);
  }
  if (versao === '7') {
    await addCols('pedidos', [['termo_texto', 'TEXT']]);
    await addCols('comodatos', [['termo_texto', 'TEXT']]);
    await addCols('fichas', [['personalizar', 'TEXT'], ['pers_status', "TEXT NOT NULL DEFAULT ''"], ['pers_por', 'INTEGER'], ['pers_em', 'TEXT']]);
    await db.batch([
      db.prepare(`UPDATE pedido_cilindros SET cilindro_id = NULL, separado_por = NULL, separado_em = NULL WHERE cilindro_id IS NOT NULL AND entregue_em IS NULL
        AND id NOT IN (SELECT min(id) FROM pedido_cilindros WHERE cilindro_id IS NOT NULL AND entregue_em IS NULL GROUP BY cilindro_id)`),
      db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS pedido_cilindros_reserva ON pedido_cilindros(cilindro_id) WHERE cilindro_id IS NOT NULL AND entregue_em IS NULL`),
      db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '8')`),
    ]);
    return garantirEsquema(env);
  }
  if (versao === '6') {
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS olist_vistos (olist_id TEXT PRIMARY KEY, numero TEXT, situacao TEXT, relevante INTEGER NOT NULL DEFAULT 0, visto_em TEXT NOT NULL DEFAULT (datetime('now')))`),
      db.prepare(`CREATE TABLE gas_produtos_v7 (olist_produto_id TEXT PRIMARY KEY, cilindro_tipo TEXT, preco_lista REAL, preco_em TEXT)`),
      db.prepare(`INSERT INTO gas_produtos_v7 (olist_produto_id, cilindro_tipo) SELECT olist_produto_id, cilindro_tipo FROM gas_produtos`),
      db.prepare(`DROP TABLE gas_produtos`),
      db.prepare(`ALTER TABLE gas_produtos_v7 RENAME TO gas_produtos`),
      db.prepare(`INSERT OR IGNORE INTO parametros (chave, valor) VALUES ('olist_situacoes', 'aprovado,preparando envio,faturado,pronto para envio')`),
      db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '7')`),
    ]);
    return garantirEsquema(env);
  }
  if (versao === '5') {
    await addCols('cilindro_tipos', [['preco_final', 'REAL'], ['preco_especial', 'REAL']]);
    await addCols('clientes', [['tabela', "TEXT NOT NULL DEFAULT 'final'"]]);
    await addCols('pedidos', [['canal', 'TEXT'], ['origem_cliente', 'TEXT'], ['aprovacao', "TEXT NOT NULL DEFAULT ''"], ['aprovacao_por', 'INTEGER'], ['aprovacao_em', 'TEXT'], ['aprovacao_chave', 'TEXT']]);
    await addCols('pedido_itens', [['preco_tabela', 'REAL']]);
    await db.prepare(`UPDATE clientes SET tabela = 'especial' WHERE tipo IN ('decoradora','revenda')`).run();
    await db.prepare(`UPDATE pedidos SET origem = 'os' WHERE olist_id IS NULL AND origem = 'olist'`).run();
    await semear(db);
    await db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '6')`).run();
    return garantirEsquema(env);
  }
  if (versao === '4') {
    await addCols('pedidos', [['origem', "TEXT NOT NULL DEFAULT 'olist'"], ['termo_token', 'TEXT'], ['termo_aceite_em', 'TEXT'], ['termo_aceite_nome', 'TEXT'], ['termo_aceite_doc', 'TEXT'], ['termo_aceite_ip', 'TEXT']]);
    await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS pedidos_termo ON pedidos(termo_token)`).run();
    await addCols('pedido_itens', [['fator', 'REAL NOT NULL DEFAULT 1'], ['unidade_venda', 'TEXT']]);
    await addCols('materiais', [['pacote_confirmado', 'INTEGER NOT NULL DEFAULT 0']]);
    await db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '5')`).run();
    return garantirEsquema(env);
  }
  if (versao === '3') {
    for (const sql of dividir(SQL)) if (/^CREATE (TABLE|INDEX|UNIQUE INDEX) IF NOT EXISTS (pedidos|pedido_itens|pedido_cilindros|gas_produtos|olist_vistos|pedido_itens_pedido|pedido_cilindros_pedido)\b/.test(sql)) await db.prepare(sql).run();
    await addCols('fichas', [['pedido_id', 'INTEGER'], ['aprovacao', "TEXT NOT NULL DEFAULT ''"], ['aprovacao_por', 'INTEGER'], ['aprovacao_preco', 'REAL']]);
    await semear(db);
    await db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '4')`).run();
    return garantirEsquema(env);
  }
  if (versao === '2' && await v2Vazio(db)) {
    const ordem = ['ficha_itens', 'fichas', 'prorrogacoes', 'diarias_lancamentos', 'movimentos', 'comodatos', 'cilindros', 'materiais', 'entregas', 'clientes'];
    await db.batch([db.prepare('PRAGMA defer_foreign_keys = ON'), ...ordem.map((t) => db.prepare(`DROP TABLE IF EXISTS "${t}"`))]);
    for (const sql of dividir(SQL)) await db.prepare(sql).run();
    await addCols('usuarios', [['funcao', "TEXT NOT NULL DEFAULT 'gestao'"]]);
    await db.prepare(`UPDATE usuarios SET funcao = CASE perfil WHEN 'vendas' THEN 'vendas' WHEN 'operacao' THEN 'estoque' ELSE 'gestao' END WHERE funcao = 'gestao' AND perfil != 'gestao'`).run();
    await semear(db);
    await db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '3')`).run();
    return garantirEsquema(env);
  } else if (versao === '2') {
    await addCols('materiais', [['olist_id', 'TEXT']]);
    await addCols('usuarios', [['funcao', "TEXT NOT NULL DEFAULT 'gestao'"]]);
    await reconstruirCilindros(db);
    await addCols('fichas', [['producao', "TEXT NOT NULL DEFAULT ''"], ['producao_por', 'INTEGER'], ['producao_em', 'TEXT']]);
    await db.batch([
      db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS materiais_olist ON materiais(olist_id)`),
      db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS clientes_olist ON clientes(olist_id)`),
      db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', '3')`),
    ]);
    return garantirEsquema(env);
  } else if (versao !== VERSAO) {
    await removerV1(db);
    for (const sql of dividir(SQL)) await db.prepare(sql).run();
    await semear(db);
    await semearCatalogo(db);
    await db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', ?)`).bind(VERSAO).run();
  }
  pronto = true;
}

export async function semearCatalogo(db) {
  const ops = CATALOGO.map((x) => db.prepare(`INSERT OR IGNORE INTO ideias (chave, nome, tema, preco, descricao, composicao, foto, fonte, ano, personalizado) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .bind(x.chave, x.nome, x.tema, x.preco, x.descricao, x.composicao, x.foto, x.fonte, x.ano, x.personalizado));
  for (let i = 0; i < ops.length; i += 50) await db.batch(ops.slice(i, i + 50));
  await semearKitsLocacao(db);
}

export async function semearKitsLocacao(db) {
  const ops = KITS_LOCACAO_OFICIAIS.map((k) => db.prepare(`INSERT OR IGNORE INTO ideias (chave, nome, tema, preco, descricao, composicao, foto, fonte, ano, personalizado) VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(...k));
  if (ops.length) await db.batch(ops);
}

async function reconstruirCilindros(db) {
  const sqlAtual = await db.prepare(`SELECT sql FROM sqlite_master WHERE name = 'cilindros'`).first('sql');
  if (sqlAtual && sqlAtual.includes("'conferir'")) return;
  const tabelas = ['cilindros', 'comodatos', 'prorrogacoes', 'diarias_lancamentos', 'movimentos'];
  const colunas = {};
  for (const t of tabelas) colunas[t] = (await db.prepare(`PRAGMA table_info(${t})`).all()).results.map((c) => c.name);
  const criar = dividir(SQL).filter((c) => /^CREATE (TABLE|UNIQUE INDEX|INDEX|TRIGGER) IF NOT EXISTS (\w+)/.test(c)
    && (tabelas.includes(c.match(/IF NOT EXISTS (\w+)/)[1]) || /ON (cilindros|comodatos|movimentos)\b/.test(c)));
  const ops = [db.prepare('PRAGMA defer_foreign_keys = ON')];
  for (const t of tabelas) ops.push(db.prepare(`DROP TABLE IF EXISTS _bk_${t}`), db.prepare(`CREATE TABLE _bk_${t} AS SELECT * FROM ${t}`));
  for (const t of [...tabelas].reverse()) ops.push(db.prepare(`DROP TABLE ${t}`));
  for (const c of criar) ops.push(db.prepare(c));
  for (const t of tabelas) ops.push(db.prepare(`INSERT INTO ${t} (${colunas[t].join(', ')}) SELECT ${colunas[t].join(', ')} FROM _bk_${t}`));
  for (const t of tabelas) ops.push(db.prepare(`DROP TABLE _bk_${t}`));
  await db.batch(ops);
}

async function v2Vazio(db) {
  for (const t of ['cilindros', 'comodatos', 'movimentos', 'clientes', 'fichas']) {
    if (await db.prepare(`SELECT count(*) n FROM "${t}"`).first('n')) return false;
  }
  return true;
}

async function removerV1(db) {
  const tabelas = (await db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all()).results.map((r) => r.name);
  if (!tabelas.includes('meta')) return;
  const colunasMeta = (await db.prepare(`PRAGMA table_info(meta)`).all()).results.map((c) => c.name);
  const metaDoV1 = colunasMeta.includes('atualizado_em');
  const soDoV1 = TABELAS_V1.filter((t) => tabelas.includes(t) && !TABELAS_V2.includes(t));
  if (!metaDoV1 && !soDoV1.length) {
    const marca = await db.prepare(`SELECT valor FROM meta WHERE chave='versao'`).first('valor').catch(() => null);
    if (['2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', VERSAO].includes(marca)) return;
  }
  for (const t of TABELAS_NEGOCIO.filter((x) => tabelas.includes(x))) {
    const n = await db.prepare(`SELECT count(*) n FROM "${t}"`).first('n');
    if (n > 0) throw new Erro(503, `A tabela ${t} tem ${n} registros de uma versão anterior. Nada foi apagado; confira antes de migrar.`);
  }
  const ordemV2 = ['ficha_itens', 'fichas', 'entregas', 'materiais', 'movimentos', 'diarias_lancamentos', 'prorrogacoes',
    'comodatos', 'cilindros', 'cilindro_tipos', 'clientes', 'sessoes', 'tentativas', 'auditoria', 'parametros', 'usuarios'];
  const apagar = [...new Set([...ordemV2, ...TABELAS_V1, ...TABELAS_V2, 'meta'])].filter((t) => tabelas.includes(t));
  await db.batch([db.prepare('PRAGMA defer_foreign_keys = ON'), ...apagar.map((t) => db.prepare(`DROP TABLE IF EXISTS "${t}"`))]);
}

async function semear(db) {
  const ops = [];
  for (const [k, v] of Object.entries(PARAMETROS_PADRAO)) {
    ops.push(db.prepare(`INSERT OR IGNORE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, v));
  }
  for (const t of TIPOS) ops.push(db.prepare(`INSERT OR IGNORE INTO cilindro_tipos (codigo, nome, m3, ordem) VALUES (?,?,?,?)`).bind(...t));
  for (const [c, [f, e]] of Object.entries(PRECOS_GAS)) ops.push(db.prepare(`UPDATE cilindro_tipos SET preco_final = ?, preco_especial = ? WHERE codigo = ? AND preco_final IS NULL`).bind(f, e, c));
  ops.push(db.prepare(`INSERT OR IGNORE INTO metas_helio (chave) VALUES ('padrao')`));
  const temMat = await db.prepare(`SELECT count(*) n FROM materiais`).first('n');
  if (!temMat) for (const m of MATERIAIS) ops.push(db.prepare(`INSERT INTO materiais (nome, categoria, unidade, pacote_qtd, pacote_preco, aplica_perda) VALUES (?,?,?,?,?,?)`).bind(...m));
  const temEnt = await db.prepare(`SELECT count(*) n FROM entregas`).first('n');
  if (!temEnt) for (const e of ENTREGAS) ops.push(db.prepare(`INSERT INTO entregas (nome, preco) VALUES (?,?)`).bind(...e));
  await db.batch(ops);
  await semearModelosContrato(db);
}

async function semearModelosContrato(db) {
  const modelos = [
    ['cilindro', 'Comodato de Cilindro de Gás Hélio + Regulador', PARAMETROS_PADRAO.termo_texto],
    ['locacao_cilindro', 'Locação de Cilindro de Gás Hélio', PARAMETROS_PADRAO.termo_texto.replace('COMODATO DE CILINDRO', 'LOCAÇÃO DE CILINDRO')],
    ['custodia', 'Termo de Custódia de Cilindro de Cliente/Terceiro', 'TERMO DE CUSTÓDIA DE CILINDRO — {codigo}\n\nA FLY BALÃO GÁS HÉLIO LTDA (Play Balão) recebe em custódia o(s) cilindro(s) de propriedade de {cliente} ({documento}):\n{itens}\n\nData: {data_retirada} · Previsão de devolução/retirada: {data_devolucao}.\nObservações: {endereco}.'],
    ['pegue_monte', 'Locação Pegue e Monte', PARAMETROS_PADRAO.modelo_contrato_pegue_monte],
    ['cubo_acrilico', 'Locação Kit Cubos de Acrílico', PARAMETROS_PADRAO.modelo_contrato_cubo_acrilico],
    ['tubo_biruta', 'Termo Tubo Biruta', PARAMETROS_PADRAO.modelo_contrato_tubo_biruta],
    ['caixa_revelacao', 'Termo Caixa de Revelação', PARAMETROS_PADRAO.modelo_contrato_caixa_revelacao],
    ['equipamento', 'Locação Compressor / Fumaça', PARAMETROS_PADRAO.modelo_contrato_equipamento],
    ['estrutura', 'Locação de Estruturas (Arco / Torre / Painel)', PARAMETROS_PADRAO.modelo_contrato_estrutura],
  ];
  const ops = modelos.map(([tipo, titulo, texto]) =>
    db.prepare(`INSERT OR IGNORE INTO contrato_modelos (tipo, versao, titulo, texto, validado_juridico) VALUES (?, 1, ?, ?, 1)`).bind(tipo, titulo, texto)
  );
  if (ops.length) await db.batch(ops);
}

function dividir(sql) {
  const sem = sql.replace(/--.*$/gm, '');
  const out = [];
  let atual = '';
  let dentro = false;
  for (const parte of sem.split(';')) {
    atual += parte;
    if (/\bBEGIN\b/i.test(parte) && !/\bEND\s*$/i.test(parte.trim())) dentro = true;
    if (dentro && /\bEND\s*$/i.test(atual.trim())) dentro = false;
    if (dentro) { atual += ';'; continue; }
    if (atual.trim()) out.push(atual.trim());
    atual = '';
  }
  return out;
}
