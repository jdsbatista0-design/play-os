import { migrarV38 } from './esquema_v38.js';
// Esquema do banco D1 do Play OS — v20 (Gestão à Vista, Controle Real de Gás e Blindagem de Custódia).
// 100% independente de ERP/Olist · Migrações estritamente aditivas (nunca apaga tabelas ou dados existentes).

// v40 = prazo do comodato por cilindro (main). v41 = v40 + migração aditiva da reestruturação (esquema_v38.js).
const VERSAO = '41';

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
  rua TEXT,
  numero TEXT,
  complemento TEXT,
  cep TEXT,
  bairro TEXT,
  cidade TEXT DEFAULT 'Curitiba',
  estado TEXT,
  pais TEXT DEFAULT 'Brasil',
  regiao TEXT,
  rota TEXT,
  lat REAL,
  lng REAL,
  segmento TEXT,
  responsavel_compras TEXT,
  vendedor_id INTEGER,
  tipo TEXT NOT NULL DEFAULT 'consumidor' CHECK (tipo IN ('decoradora','consumidor','revenda','empresa')),
  regime_cilindros TEXT NOT NULL DEFAULT 'comodato',
  tabela TEXT NOT NULL DEFAULT 'final',
  obs TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS clientes_doc_unico ON clientes(documento_limpo) WHERE documento_limpo IS NOT NULL AND documento_limpo != '';

CREATE TABLE IF NOT EXISTS cilindro_tipos (
  codigo TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  m3 REAL NOT NULL,
  ordem INTEGER NOT NULL DEFAULT 0,
  preco_final REAL,
  preco_especial REAL,
  ativo INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS cilindros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE,
  tipo TEXT NOT NULL REFERENCES cilindro_tipos(codigo),
  numero_gravado TEXT,
  propriedade TEXT NOT NULL DEFAULT 'play' CHECK (propriedade IN ('play','cliente','terceiro')),
  dono_cliente_id INTEGER REFERENCES clientes(id),
  local TEXT NOT NULL DEFAULT 'loja' CHECK (local IN ('loja','cliente','manutencao','conferir','baixado')),
  gas TEXT NOT NULL DEFAULT 'vazio' CHECK (gas IN ('cheio','parcial','vazio')),
  gas_m3 REAL,
  localizacao TEXT NOT NULL DEFAULT 'na_play',
  condicao_op TEXT NOT NULL DEFAULT 'vazio',
  situacao_com TEXT NOT NULL DEFAULT 'disponivel',
  cliente_id INTEGER REFERENCES clientes(id),
  contrato_ativo_id INTEGER,
  fabricante TEXT,
  data_aquisicao TEXT,
  valor_aquisicao REAL,
  foto TEXT,
  validade_teste TEXT,
  ultima_inspecao TEXT,
  condicao_fisica TEXT DEFAULT 'boa',
  ultima_mov_em TEXT,
  obs TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS cilindros_serie_unico ON cilindros(upper(trim(numero_gravado))) WHERE numero_gravado IS NOT NULL AND trim(numero_gravado) != '';
CREATE INDEX IF NOT EXISTS cilindros_local ON cilindros(local, gas, tipo);
CREATE INDEX IF NOT EXISTS cilindros_3d ON cilindros(localizacao, condicao_op, situacao_com);
CREATE INDEX IF NOT EXISTS cilindros_cliente ON cilindros(cliente_id);

CREATE TABLE IF NOT EXISTS comodatos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cilindro_id INTEGER NOT NULL REFERENCES cilindros(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  entregue_em TEXT NOT NULL,
  dias_livres INTEGER NOT NULL,
  diaria REAL NOT NULL,
  prorrogacao_dias INTEGER NOT NULL DEFAULT 0,
  devolvido_em TEXT,
  status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto','encerrado')),
  termo_token TEXT UNIQUE,
  termo_texto TEXT,
  termo_aceite_em TEXT,
  termo_aceite_nome TEXT,
  termo_aceite_doc TEXT,
  termo_aceite_ip TEXT,
  troca_de INTEGER REFERENCES comodatos(id),
  entregue_por INTEGER REFERENCES usuarios(id),
  recebido_por INTEGER REFERENCES usuarios(id),
  obs TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS comodato_ativo_por_cilindro ON comodatos(cilindro_id) WHERE status = 'aberto';
CREATE INDEX IF NOT EXISTS comodatos_status ON comodatos(status, cliente_id);

CREATE TABLE IF NOT EXISTS prorrogacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  comodato_id INTEGER NOT NULL REFERENCES comodatos(id),
  dias INTEGER NOT NULL,
  motivo TEXT NOT NULL,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS movimentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cilindro_id INTEGER NOT NULL REFERENCES cilindros(id),
  tipo TEXT NOT NULL,
  local_antes TEXT,
  local_depois TEXT,
  gas_antes TEXT,
  gas_depois TEXT,
  cliente_id INTEGER REFERENCES clientes(id),
  comodato_id INTEGER REFERENCES comodatos(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  obs TEXT,
  em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS movimentos_cilindro ON movimentos(cilindro_id, id);

CREATE TABLE IF NOT EXISTS cilindro_operacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idempotency_key TEXT UNIQUE,
  tipo TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'concluido',
  cliente_id INTEGER REFERENCES clientes(id),
  contrato_id INTEGER,
  comodato_id INTEGER,
  cilindro_saida_id INTEGER REFERENCES cilindros(id),
  cilindro_retorno_id INTEGER REFERENCES cilindros(id),
  cilindro_origem_id INTEGER REFERENCES cilindros(id),
  cilindro_destino_id INTEGER REFERENCES cilindros(id),
  capacidade_solicitada TEXT,
  volume_antes REAL,
  volume_transferido REAL,
  volume_depois REAL,
  volume_comercializado REAL,
  perda_m3 REAL DEFAULT 0,
  tipo_medicao TEXT DEFAULT 'nominal',
  receita REAL DEFAULT 0,
  preco_m3 REAL,
  estorno_de INTEGER REFERENCES cilindro_operacoes(id),
  obs TEXT,
  evidencia TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS cil_ops_em ON cilindro_operacoes(em, tipo);
CREATE INDEX IF NOT EXISTS cil_ops_cli ON cilindro_operacoes(cliente_id, em);

CREATE TABLE IF NOT EXISTS cilindro_inspecoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cilindro_id INTEGER NOT NULL REFERENCES cilindros(id),
  tipo TEXT NOT NULL,
  data_realizacao TEXT NOT NULL,
  validade_nova TEXT,
  fornecedor TEXT,
  custo REAL DEFAULT 0,
  resultado TEXT NOT NULL DEFAULT 'aprovado',
  obs TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS cil_insp_cil ON cilindro_inspecoes(cilindro_id, data_realizacao);

CREATE TABLE IF NOT EXISTS rotas_paradas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente',
  prioridade TEXT NOT NULL DEFAULT 'normal',
  data_programada TEXT,
  regiao TEXT,
  municipio TEXT,
  bairro TEXT,
  endereco TEXT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  motorista_id INTEGER REFERENCES usuarios(id),
  capacidade_solicitada TEXT,
  cilindro_entrega_id INTEGER REFERENCES cilindros(id),
  cilindro_recolha_id INTEGER REFERENCES cilindros(id),
  contrato_id INTEGER,
  operacao_id INTEGER REFERENCES cilindro_operacoes(id),
  receita_prevista REAL DEFAULT 0,
  obs TEXT,
  ocorrencia TEXT,
  evidencia TEXT,
  foto_comprovante TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  concluido_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  concluido_em TEXT
);
CREATE INDEX IF NOT EXISTS rotas_status ON rotas_paradas(status, data_programada, motorista_id);

CREATE TABLE IF NOT EXISTS inventario_sessoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  localizacao TEXT NOT NULL DEFAULT 'na_play',
  status TEXT NOT NULL DEFAULT 'aberta',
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
  esperado INTEGER NOT NULL DEFAULT 1,
  encontrado INTEGER NOT NULL DEFAULT 0,
  localizacao_registrada TEXT,
  condicao_encontrada TEXT,
  divergencia TEXT,
  justificativa TEXT,
  aprovado_por INTEGER REFERENCES usuarios(id),
  aprovado_em TEXT,
  escaneado_em TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_itens_un ON inventario_itens(sessao_id, cilindro_id);

CREATE TABLE IF NOT EXISTS contratos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL UNIQUE,
  tipo TEXT NOT NULL,
  titulo TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'aguardando_assinatura' CHECK (status IN ('rascunho','aguardando_assinatura','ativo','devolvido','arquivado','cancelado')),
  cliente_id INTEGER REFERENCES clientes(id),
  cliente_nome TEXT NOT NULL,
  cliente_doc TEXT,
  cliente_telefone TEXT,
  cliente_endereco TEXT,
  endereco_evento TEXT,
  cotacao_id INTEGER,
  comodato_id INTEGER REFERENCES comodatos(id),
  cilindro_id INTEGER REFERENCES cilindros(id),
  pedido_olist TEXT,
  data_retirada TEXT NOT NULL,
  data_devolucao TEXT NOT NULL,
  data_devolucao_original TEXT,
  devolvido_em TEXT,
  renovacoes INTEGER NOT NULL DEFAULT 0,
  valor_locacao REAL NOT NULL DEFAULT 0,
  valor_caucao REAL NOT NULL DEFAULT 0,
  diaria_atraso REAL NOT NULL DEFAULT 100,
  valor_reposicao REAL NOT NULL DEFAULT 0,
  itens_json TEXT NOT NULL DEFAULT '[]',
  texto TEXT NOT NULL,
  obs TEXT,
  enviado_em TEXT,
  enviado_via TEXT,
  assinado_em TEXT,
  assinado_nome TEXT,
  assinado_doc TEXT,
  assinado_ip TEXT,
  assinado_ua TEXT,
  assinado_hash TEXT,
  assinatura_img TEXT,
  conferencia_devolucao TEXT,
  conferencia_obs TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  arquivado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS contratos_status ON contratos(status, data_devolucao);
CREATE INDEX IF NOT EXISTS contratos_cliente ON contratos(cliente_id);

CREATE TABLE IF NOT EXISTS contrato_cilindros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contrato_id INTEGER NOT NULL REFERENCES contratos(id) ON DELETE CASCADE,
  cilindro_id INTEGER NOT NULL REFERENCES cilindros(id),
  papel TEXT NOT NULL DEFAULT 'ativo',
  vinculado_em TEXT NOT NULL DEFAULT (datetime('now')),
  devolvido_em TEXT,
  substituido_por INTEGER REFERENCES cilindros(id),
  obs TEXT
);
CREATE INDEX IF NOT EXISTS ctr_cil_ctr ON contrato_cilindros(contrato_id, papel);
CREATE INDEX IF NOT EXISTS ctr_cil_cil ON contrato_cilindros(cilindro_id, papel);

CREATE TABLE IF NOT EXISTS contrato_eventos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contrato_id INTEGER NOT NULL REFERENCES contratos(id) ON DELETE CASCADE,
  acao TEXT NOT NULL,
  detalhe TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS contrato_eventos_c ON contrato_eventos(contrato_id, id);

CREATE TABLE IF NOT EXISTS contrato_modelos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL,
  versao INTEGER NOT NULL DEFAULT 1,
  titulo TEXT NOT NULL,
  texto TEXT NOT NULL,
  validado_juridico INTEGER NOT NULL DEFAULT 0,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ctr_mod_un ON contrato_modelos(tipo, versao);

CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER REFERENCES usuarios(id),
  acao TEXT NOT NULL,
  alvo TEXT,
  detalhe TEXT,
  estado_antes TEXT,
  estado_depois TEXT,
  motivo TEXT,
  em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS decor_insumos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  categoria TEXT NOT NULL DEFAULT 'latex' CHECK (categoria IN ('latex','bubble','foil','acessorio','estrutura','personalizacao','outro')),
  unidade TEXT NOT NULL DEFAULT 'un',
  pacote_qtd REAL NOT NULL DEFAULT 1,
  pacote_preco REAL NOT NULL DEFAULT 0,
  gas_litros_un REAL NOT NULL DEFAULT 0,
  aplica_perda INTEGER NOT NULL DEFAULT 0,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_decor_insumos_cat ON decor_insumos(ativo, categoria, nome);

CREATE TABLE IF NOT EXISTS decor_cotacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT UNIQUE NOT NULL,
  titulo TEXT NOT NULL,
  cliente_id INTEGER REFERENCES clientes(id),
  cliente_nome TEXT,
  cliente_telefone TEXT,
  data_evento TEXT,
  local_evento TEXT,
  minutos_mao_obra INTEGER NOT NULL DEFAULT 0,
  valor_entrega REAL NOT NULL DEFAULT 0,
  gas_extra_m3 REAL NOT NULL DEFAULT 0,
  desconto REAL NOT NULL DEFAULT 0,
  valor_manual REAL,
  custo_materiais REAL NOT NULL DEFAULT 0,
  custo_perda REAL NOT NULL DEFAULT 0,
  gas_m3_total REAL NOT NULL DEFAULT 0,
  custo_gas REAL NOT NULL DEFAULT 0,
  custo_mao_obra REAL NOT NULL DEFAULT 0,
  custo_base REAL NOT NULL DEFAULT 0,
  margem_pct REAL NOT NULL DEFAULT 0,
  preco_calculado REAL NOT NULL DEFAULT 0,
  preco_final REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho','enviada','aprovada','perdida','cancelada')),
  validade TEXT,
  observacoes TEXT,
  observacoes_internas TEXT,
  token TEXT UNIQUE NOT NULL,
  aprovado_em TEXT,
  aprovado_nome TEXT,
  aprovado_tel TEXT,
  aprovado_ip TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_decor_cot_status ON decor_cotacoes(status, atualizado_em);
CREATE INDEX IF NOT EXISTS idx_decor_cot_cli ON decor_cotacoes(cliente_id);

CREATE TABLE IF NOT EXISTS decor_cotacao_itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cotacao_id INTEGER NOT NULL REFERENCES decor_cotacoes(id) ON DELETE CASCADE,
  insumo_id INTEGER REFERENCES decor_insumos(id),
  descricao TEXT NOT NULL,
  categoria TEXT NOT NULL DEFAULT 'latex',
  quantidade REAL NOT NULL DEFAULT 1,
  usa_gas INTEGER NOT NULL DEFAULT 0,
  gas_litros_un REAL NOT NULL DEFAULT 0,
  pacote_qtd REAL NOT NULL DEFAULT 1,
  pacote_preco REAL NOT NULL DEFAULT 0,
  aplica_perda INTEGER NOT NULL DEFAULT 0,
  cor TEXT,
  ordem INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_decor_it_cot ON decor_cotacao_itens(cotacao_id, ordem);

CREATE TABLE IF NOT EXISTS pricing_itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE,
  grupo TEXT NOT NULL,
  subgrupo TEXT,
  marca TEXT,
  linha_tipo TEXT,
  tamanho TEXT,
  nome TEXT NOT NULL,
  unidade TEXT NOT NULL DEFAULT 'un',
  qtd_pacote INTEGER NOT NULL DEFAULT 1,
  custo_pacote REAL,
  custo_unit REAL,
  gas_litros_un REAL NOT NULL DEFAULT 0,
  preco_ar REAL,
  preco_gas REAL,
  preco_vazio REAL,
  tempo_sustentacao TEXT,
  obs TEXT,
  ativo INTEGER NOT NULL DEFAULT 1,
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pricing_grupo ON pricing_itens(ativo, grupo, codigo);

CREATE TABLE IF NOT EXISTS catalogo_produtos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  categoria TEXT NOT NULL DEFAULT 'metalizado',
  marca TEXT NOT NULL DEFAULT 'Play Balão',
  linha_tipo TEXT NOT NULL DEFAULT 'Metalizado',
  temas_json TEXT NOT NULL DEFAULT '[]',
  cor TEXT,
  tamanho TEXT,
  pacote_qtd TEXT,
  pricing_codigo TEXT,
  preco_ar_override REAL,
  preco_gas_override REAL,
  preco_vazio_override REAL,
  tempo_sustentacao TEXT,
  foto_url TEXT,
  cartela_url TEXT,
  esgotado INTEGER NOT NULL DEFAULT 0,
  ativo INTEGER NOT NULL DEFAULT 1,
  obs TEXT,
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cat_prod_filtros ON catalogo_produtos(ativo, esgotado, marca, categoria);

CREATE TABLE IF NOT EXISTS catalogo_modelos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  categoria TEXT NOT NULL DEFAULT 'arranjo',
  tema TEXT,
  descricao TEXT,
  itens_json TEXT NOT NULL DEFAULT '[]',
  personalizacao_valor REAL NOT NULL DEFAULT 0,
  minutos_montagem INTEGER NOT NULL DEFAULT 15,
  preco_modo TEXT NOT NULL DEFAULT 'composicao' CHECK (preco_modo IN ('composicao','tabela')),
  preco_tabela REAL,
  foto_real TEXT,
  altura_m REAL,
  largura_m REAL,
  esgotado INTEGER NOT NULL DEFAULT 0,
  ativo INTEGER NOT NULL DEFAULT 1,
  pagina_caderno TEXT,
  obs TEXT,
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cat_mod_filtros ON catalogo_modelos(ativo, esgotado, categoria);

CREATE TABLE IF NOT EXISTS catalogo_fontes (
  numero INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  estilo TEXT NOT NULL DEFAULT 'cursiva',
  foto_folha TEXT,
  ativo INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS catalogo_selecoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL UNIQUE,
  titulo TEXT NOT NULL,
  cliente_id INTEGER REFERENCES clientes(id),
  cliente_nome TEXT,
  cliente_telefone TEXT,
  itens_json TEXT NOT NULL DEFAULT '[]',
  fonte_numero INTEGER,
  texto_personalizacao TEXT,
  cor_personalizacao TEXT,
  imagem_ia TEXT,
  valor_total REAL NOT NULL DEFAULT 0,
  obs TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cat_sel_cod ON catalogo_selecoes(codigo, id);

CREATE TABLE IF NOT EXISTS os_producao (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  os_id INTEGER NOT NULL REFERENCES ordens_servico(id) ON DELETE CASCADE,
  modelo_codigo TEXT,
  selecao_codigo TEXT,
  titulo TEXT NOT NULL,
  foto_referencia TEXT,
  itens_separacao_json TEXT NOT NULL DEFAULT '[]',
  precisa_personalizacao INTEGER NOT NULL DEFAULT 0,
  fonte_numero INTEGER,
  fonte_nome TEXT,
  texto_personalizacao TEXT,
  cor_personalizacao TEXT,
  leva_baloes_vazios INTEGER NOT NULL DEFAULT 0,
  descricao_vazios TEXT,
  instrucoes_montagem TEXT,
  data_entrega TEXT,
  hora_entrega TEXT,
  status_separacao TEXT NOT NULL DEFAULT 'pendente' CHECK (status_separacao IN ('pendente','em_andamento','concluido')),
  separado_por INTEGER REFERENCES usuarios(id),
  separado_em TEXT,
  status_personalizacao TEXT NOT NULL DEFAULT 'nao_aplica' CHECK (status_personalizacao IN ('nao_aplica','pendente','em_andamento','concluido')),
  personalizado_por INTEGER REFERENCES usuarios(id),
  personalizado_em TEXT,
  status_montagem TEXT NOT NULL DEFAULT 'pendente' CHECK (status_montagem IN ('pendente','em_andamento','concluido')),
  montado_por INTEGER REFERENCES usuarios(id),
  montado_em TEXT,
  pendencia_motivo TEXT,
  pendencia_por INTEGER REFERENCES usuarios(id),
  pendencia_em TEXT,
  bloqueio_expedicao TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_os_prod_os ON os_producao(os_id);
CREATE INDEX IF NOT EXISTS idx_os_prod_status ON os_producao(status_separacao, status_personalizacao, status_montagem);
`;

const TERMO_COMODATO_PADRAO = `CONTRATO DE COMODATO DE CILINDRO DE GÁS E REGULADOR

COMODANTE: FLY BALÃO GÁS HÉLIO LTDA (Play Balão).
COMODATÁRIO: {cliente} ({documento}) · Telefone: {telefone}.
Endereço: {endereco}.

OBJETO (PATRIMÔNIO EM CUSTÓDIA):
{itens}

1. PRAZO E DEVOLUÇÃO: O comodatário recebe o(s) cilindro(s) acima em perfeito estado de uso e conservação em {data_retirada}, comprometendo-se a devolvê-lo(s) até {data_devolucao}.
2. CUSTÓDIA E RESPONSABILIDADE: O cilindro é patrimônio inalienável da Comodante, sendo proibida a cessão, empréstimo a terceiros, adulteração de válvula, pintura ou recarga por terceiros sem autorização.
3. ATRASO, AVARIA OU EXTRAVIO: A permanência após o prazo poderá gerar cobrança de diária de R$ {diaria}/dia ou recolhimento imediato. Em caso de extravio ou dano irreparável, o comodatário responde pela reposição integral do equipamento.`;

const TERMO_LOCACAO_PADRAO = `CONTRATO DE LOCAÇÃO DE CILINDRO DE GÁS

LOCADORA: FLY BALÃO GÁS HÉLIO LTDA (Play Balão).
LOCATÁRIO: {cliente} ({documento}) · Telefone: {telefone}.
Endereço: {endereco}.

OBJETO (CILINDROS LOCADOS):
{itens}

1. PRAZO: Vigência de {data_retirada} até {data_devolucao}, podendo ser renovado mediante aditivo.
2. CUSTÓDIA: O locatário é fiel depositário do(s) cilindro(s) listado(s), responsabilizando-se pela integridade física, guarda segura e devolução na data acordada.
3. EXTRAVIO OU AVARIA: Em caso de perda, extravio ou dano físico irreparável, aplica-se a reposição patrimonial prevista neste termo.`;

const TERMO_CUSTODIA_PADRAO = `TERMO DE CUSTÓDIA DE CILINDRO DE CLIENTE / TERCEIRO

A FLY BALÃO GÁS HÉLIO LTDA (Play Balão) registra a entrada em custódia do(s) cilindro(s) pertencente(s) a {cliente} ({documento}):
{itens}

Entrada em: {data_retirada} · Previsão de devolução/retirada: {data_devolucao}.
Endereço/Contato: {endereco} · {telefone}.`;

const TITULO_MINUTA_COMODATO = 'Comodato de Cilindro (minuta para o advogado)';
const MINUTA_COMODATO = `CONTRATO DE COMODATO DE CILINDRO DE GÁS HÉLIO Nº {codigo}

COMODANTE: FLY BALÃO GÁS HÉLIO LTDA (Play Balão), CNPJ 02.328.782/0001-18, Rua Tenente Francisco Ferreira de Souza, 1539, Hauer, Curitiba/PR.
COMODATÁRIO(A): {cliente}, CPF/CNPJ {documento}, telefone {telefone}, endereço {endereco}.
Pedido: {pedido}.

1. OBJETO. A Comodante empresta gratuitamente ao(à) Comodatário(a), para uso do gás hélio adquirido no pedido acima, os seguintes equipamentos, que continuam sendo propriedade da Comodante:
{itens}

2. ENTREGA. A entrega é provada pelo comprovante assinado por quem receber o equipamento, que identifica o cilindro pelo código e passa a fazer parte deste contrato.

3. PRAZO. O empréstimo é gratuito por {dias_livres} dias contados da entrega, com devolução prevista para {data_devolucao}. Prazo que terminar em sábado ou domingo passa para a segunda-feira. A prorrogação só vale se confirmada pela Comodante por escrito.

4. ATRASO. Vencido o prazo sem devolução, o(a) Comodatário(a) pagará aluguel de R$ {diaria} por dia e por cilindro até a efetiva devolução (Código Civil, art. 582), sem prejuízo do direito da Comodante de retomar o equipamento.

5. GUARDA E USO. O(A) Comodatário(a) deve conservar o equipamento como se fosse seu, mantê-lo em pé, preso, ventilado, longe de calor e fora do alcance de crianças, e não pode ceder, emprestar, recarregar com terceiros, pintar ou alterar a válvula.

6. SEGURANÇA. O gás hélio não deve ser inalado: há risco de asfixia e morte. O(A) Comodatário(a) declara ter lido as orientações de uso seguro que acompanham este contrato.

7. PERDA, EXTRAVIO OU DANO. Se o equipamento não for devolvido em até 30 dias após o prazo, ou voltar com dano irreparável, o(a) Comodatário(a) pagará o valor de reposição indicado no item 1, sem prejuízo das diárias vencidas até essa data.

8. GÁS RESTANTE. O gás que sobrar no cilindro devolvido fica com a Comodante, sem crédito ou reembolso.

9. DADOS PESSOAIS. Os dados deste contrato são usados para executá-lo, cobrar e cumprir obrigações legais, conforme a Lei 13.709/2018.

10. ASSINATURA ELETRÔNICA. As partes aceitam a assinatura eletrônica como válida (MP 2.200-2/2001, art. 10, § 2º). Ficam registrados nome, CPF/CNPJ, data, hora, endereço IP, aparelho e a assinatura desenhada.

11. FORO. Fica eleito o foro de Curitiba/PR, ressalvado o direito do consumidor de escolher o foro do seu domicílio.`;

const PARAMETROS_PADRAO = {
  dias_livres: '5',
  prazo_longo_dias: '30',
  diaria: '100', // decisão do Jow em 28/12/2026 (antes R$ 30); a gestão ajusta no Pricing
  custo_m3: '165',
  aviso_teste_dias: '90',
  sla_entrega_horas: '24',
  sla_retirada_horas: '48',
  prefixo_cilindro: 'PB',
  termo_texto: TERMO_COMODATO_PADRAO,
  empresa_whatsapp: '',
  reposicao_cilindro: '2500',
  reposicao_regulador: '500',
  decor_perda_pct: '10',
  decor_valor_hora: '80',
  decor_bloco_min: '15',
  decor_margem_pct: '50',
  decor_arredondar: '5',
  decor_validade_dias: '7',
};

// As 7 capacidades oficiais da Play Balão (m³)
const TIPOS = [
  ['K50', 'Kit 50', 0.50, 1],
  ['G', 'G', 1.00, 2],
  ['PC', 'PC', 1.50, 3],
  ['PP', 'PP', 2.20, 4],
  ['Q', 'Q', 2.80, 5],
  ['R', 'R', 5.30, 6],
  ['T', 'T', 7.80, 7],
];

const _esquemaProntoPorDb = new WeakSet();

export async function garantirEsquema(env) {
  const db = env.DB;
  if (_esquemaProntoPorDb.has(db)) return;

  let versao = null;
  try { versao = await db.prepare(`SELECT valor FROM meta WHERE chave = 'versao'`).first('valor'); } catch {}

  if (versao === VERSAO) { _esquemaProntoPorDb.add(db); return; }

  const addCols = async (tabela, lista) => {
    const tem = new Set((await db.prepare(`PRAGMA table_info(${tabela})`).all()).results.map((c) => c.name));
    for (const [col, def] of lista) {
      if (!tem.has(col)) await db.prepare(`ALTER TABLE ${tabela} ADD COLUMN ${col} ${def}`).run();
    }
  };

  // Cria todas as tabelas patrimoniais faltantes sem jamais apagar tabelas/dados existentes
  for (const sql of dividir(SQL)) {
    try { await db.prepare(sql).run(); } catch {}
  }

  // Migrações aditivas (v14–v27). Regra 06/12/2026: nenhuma migração altera a diária já salva.
  await addCols('clientes', [
    ['rua', 'TEXT'],
    ['numero', 'TEXT'],
    ['complemento', 'TEXT'],
    ['cep', 'TEXT'],
    ['estado', 'TEXT'],
    ['pais', "TEXT DEFAULT 'Brasil'"],
    ['regime_cilindros', "TEXT NOT NULL DEFAULT 'comodato'"],
  ]);
  await addCols('cilindro_tipos', [['ativo', 'INTEGER NOT NULL DEFAULT 1'], ['bar_cheio', 'REAL']]);
  await addCols('cilindros', [
    ['gas_m3', 'REAL'],
    ['gas_aferido_em', 'TEXT'],
    ['ultima_localizacao', 'TEXT'],
    ['localizacao', "TEXT NOT NULL DEFAULT 'na_play'"],
    ['condicao_op', "TEXT NOT NULL DEFAULT 'vazio'"],
    ['situacao_com', "TEXT NOT NULL DEFAULT 'disponivel'"],
    ['contrato_ativo_id', 'INTEGER'],
    ['fabricante', 'TEXT'],
    ['data_aquisicao', 'TEXT'],
    ['valor_aquisicao', 'REAL'],
    ['foto', 'TEXT'],
    ['ultima_inspecao', 'TEXT'],
    ['condicao_fisica', "TEXT DEFAULT 'boa'"],
    ['ultima_mov_em', 'TEXT'],
  ]);
  await addCols('contratos', [
    ['endereco_evento', 'TEXT'],
    ['arquivado_em', 'TEXT'],
    ['arquivado_motivo', 'TEXT'],
    ['contrato_mae', 'INTEGER NOT NULL DEFAULT 0'],
    ['aceite_entrega_tecnica', 'INTEGER NOT NULL DEFAULT 0'],
    ['assinado_ua', 'TEXT'],
    ['assinado_hash', 'TEXT'],
  ]);
  await addCols('contrato_modelos', [
    ['validado_por', 'INTEGER'],
    ['validado_em', 'TEXT'],
  ]);
  await addCols('comodatos', [
    ['termo_texto', 'TEXT'],
    ['recolhido_em', 'TEXT'],
    ['regime', "TEXT NOT NULL DEFAULT 'comodato'"],
    ['diarias_lancadas', 'REAL NOT NULL DEFAULT 0'],
    ['diaria_status', "TEXT NOT NULL DEFAULT 'aberta'"],
    ['diaria_cobrada_em', 'TEXT'],
    ['diaria_paga_em', 'TEXT'],
    ['diaria_abonada_em', 'TEXT'],
    ['diaria_abonada_por', 'INTEGER'],
    ['diaria_abono_motivo', 'TEXT'],
    ['diaria_valor_pago', 'REAL NOT NULL DEFAULT 0'],
    ['diaria_abonada_valor', 'REAL NOT NULL DEFAULT 0'],
  ]);
  try {
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS diarias_lancamentos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        comodato_id INTEGER NOT NULL REFERENCES comodatos(id),
        tipo TEXT NOT NULL DEFAULT 'pagamento' CHECK (tipo IN ('pagamento','abono')),
        valor REAL NOT NULL,
        motivo TEXT,
        pedido_gestor TEXT,
        pedido_olist TEXT,
        usuario_id INTEGER REFERENCES usuarios(id),
        em TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `).run();
  } catch {}
  await addCols('diarias_lancamentos', [
    ['tipo', "TEXT NOT NULL DEFAULT 'pagamento'"],
    ['motivo', 'TEXT'],
    ['pedido_gestor', 'TEXT'],
  ]);
  await addCols('cilindro_operacoes', [
    ['nota', 'TEXT'],
    ['fornecedor', 'TEXT'],
    ['categoria_mov', "TEXT NOT NULL DEFAULT 'fisica'"],
    ['destino_uso', 'TEXT'],
    ['os_id', 'INTEGER'],
    ['pedido_gestor', 'TEXT'],
  ]);
  await addCols('rotas_paradas', [
    ['os_id', 'INTEGER'],
    ['pedido_gestor', 'TEXT'],
    ['saiu_em', 'TEXT'],
    ['foto_comprovante', 'TEXT'],
    ['modalidade', "TEXT NOT NULL DEFAULT 'entrega_play'"],
    ['taxa_entrega', 'REAL DEFAULT 0'],
    ['entregador_app', 'TEXT'],
    ['hora_programada', 'TEXT'],
    ['ordem_rota', 'INTEGER NOT NULL DEFAULT 0'],
    ['regulador', 'INTEGER NOT NULL DEFAULT 1'],
    // Prazo do comodato combinado para ESTE cilindro: padrao, longo ou livre (vazio = OS antiga, vale a regra do cliente)
    ['prazo', 'TEXT'],
    ['prazo_dias', 'INTEGER'],
  ]);
  try {
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS ordens_servico (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        numero TEXT NOT NULL UNIQUE,
        tipo TEXT NOT NULL CHECK (tipo IN ('entrega','troca','retirada')),
        canal TEXT NOT NULL DEFAULT 'balcao' CHECK (canal IN ('balcao','rota')),
        status TEXT NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta','em_rota','concluida','cancelada')),
        cliente_id INTEGER REFERENCES clientes(id),
        pedido_gestor TEXT,
        parada_id INTEGER REFERENCES rotas_paradas(id),
        aberta_em TEXT NOT NULL DEFAULT (datetime('now')),
        saiu_em TEXT,
        concluida_em TEXT,
        cancelada_em TEXT,
        motivo_cancelamento TEXT,
        aberta_por INTEGER REFERENCES usuarios(id),
        concluida_por INTEGER REFERENCES usuarios(id),
        obs TEXT
      )
    `).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS os_status_idx ON ordens_servico(status, aberta_em)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS os_cliente_idx ON ordens_servico(cliente_id, id)`).run();
  } catch {}
  await addCols('ordens_servico', [
    ['escopo', "TEXT NOT NULL DEFAULT 'gas'"],
    ['decoracao_codigo', 'TEXT'],
    ['decoracao_resumo', 'TEXT'],
    ['leva_baloes_vazios', 'INTEGER NOT NULL DEFAULT 0'],
    ['data_entrega_prevista', 'TEXT'],
    ['hora_entrega_prevista', 'TEXT'],
    ['modalidade_expedicao', "TEXT NOT NULL DEFAULT 'entrega_play'"],
    ['taxa_entrega', 'REAL DEFAULT 0'],
  ]);
  try {
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS caca_tentativas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cliente_id INTEGER REFERENCES clientes(id),
        comodato_id INTEGER REFERENCES comodatos(id),
        cilindro_id INTEGER REFERENCES cilindros(id),
        canal TEXT NOT NULL CHECK (canal IN ('whatsapp','ligacao','visita','outro')),
        resultado TEXT NOT NULL CHECK (resultado IN ('sem_resposta','vai_devolver','retirada_agendada','pediu_prazo','nao_esta_com_cliente','recusou','encontrado','outro')),
        obs TEXT,
        usuario_id INTEGER REFERENCES usuarios(id),
        em TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS caca_tent_cli ON caca_tentativas(cliente_id, id)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS caca_tent_com ON caca_tentativas(comodato_id, id)`).run();
  } catch {}
  // Notas assinadas (28/12/2026): a pasta do estoque dentro do sistema. Só acrescenta tabela.
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS notas_assinadas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      parada_id INTEGER UNIQUE REFERENCES rotas_paradas(id),
      os_id INTEGER REFERENCES ordens_servico(id),
      comodato_id INTEGER REFERENCES comodatos(id),
      cliente_id INTEGER REFERENCES clientes(id),
      recebedor TEXT,
      assinatura TEXT,
      foto TEXT,
      status TEXT NOT NULL DEFAULT 'arquivada' CHECK (status IN ('arquivada','pendente')),
      pendencia TEXT,
      resolucao TEXT,
      declaracao TEXT,
      registrado_por INTEGER REFERENCES usuarios(id),
      registrado_em TEXT NOT NULL DEFAULT (datetime('now')),
      resolvido_por INTEGER REFERENCES usuarios(id),
      resolvido_em TEXT
    )
  `).run();
  // Cada assinatura do cliente fica guardada com o texto exato que ele leu. Não se altera nem se apaga.
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS contrato_assinaturas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contrato_id INTEGER NOT NULL,
      texto TEXT NOT NULL,
      nome TEXT NOT NULL,
      documento TEXT NOT NULL,
      ip TEXT,
      dispositivo TEXT,
      assinatura_img TEXT NOT NULL,
      hash TEXT NOT NULL,
      assinado_em TEXT NOT NULL
    )
  `).run();
  // Provas de quem assinou: entram no código de integridade; a localização só a gestão vê.
  await addCols('contrato_assinaturas', [['evidencias', 'TEXT']]);
  await addCols('contratos', [['aberto_em', 'TEXT']]);
  await db.prepare(`CREATE INDEX IF NOT EXISTS ctr_ass_ctr ON contrato_assinaturas(contrato_id)`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS ctr_ass_imut_upd BEFORE UPDATE ON contrato_assinaturas BEGIN SELECT RAISE(ABORT, 'Assinatura de contrato e imutavel'); END`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS ctr_ass_imut_del BEFORE DELETE ON contrato_assinaturas BEGIN SELECT RAISE(ABORT, 'Assinatura de contrato e imutavel'); END`).run();
  await db.prepare(`CREATE INDEX IF NOT EXISTS notas_comodato ON notas_assinadas(comodato_id)`).run();
  await db.prepare(`CREATE INDEX IF NOT EXISTS notas_status ON notas_assinadas(status)`).run();
  // Histórico imutável de movimentos (impede UPDATE e DELETE no banco)
  try {
    await db.prepare(`CREATE TRIGGER IF NOT EXISTS movimentos_imutavel_upd BEFORE UPDATE ON movimentos BEGIN SELECT RAISE(ABORT, 'Historico de movimentos e imutavel'); END`).run();
    await db.prepare(`CREATE TRIGGER IF NOT EXISTS movimentos_imutavel_del BEFORE DELETE ON movimentos BEGIN SELECT RAISE(ABORT, 'Historico de movimentos e imutavel'); END`).run();
  } catch {}
  await addCols('movimentos', [
    ['categoria_mov', "TEXT NOT NULL DEFAULT 'fisica'"],
    ['gas_m3_antes', 'REAL'],
    ['gas_m3_depois', 'REAL'],
  ]);
  try {
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS cilindros_provisorios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        codigo_temp TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'aguardando_identificacao' CHECK (status IN ('aguardando_identificacao','vinculado','novo_patrimonio','terceiro','divergencia')),
        tipo_estimado TEXT,
        numero_serie_informado TEXT,
        cliente_id INTEGER REFERENCES clientes(id),
        cliente_nome TEXT,
        condicao_fisica TEXT DEFAULT 'boa',
        gas_situacao TEXT DEFAULT 'nao_aferido',
        gas_m3_aferido REAL,
        foto TEXT,
        operacao_origem_id INTEGER,
        cilindro_vinculado_id INTEGER REFERENCES cilindros(id),
        recebido_por INTEGER REFERENCES usuarios(id),
        regularizado_por INTEGER REFERENCES usuarios(id),
        regularizado_em TEXT,
        obs TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `).run();
  } catch {}
  await addCols('clientes', [
    ['nome_fantasia', 'TEXT'],
    ['documento_limpo', 'TEXT'],
    ['whatsapp', 'TEXT'],
    ['endereco', 'TEXT'],
    ['bairro', 'TEXT'],
    ['cidade', "TEXT DEFAULT 'Curitiba'"],
    ['regiao', 'TEXT'],
    ['rota', 'TEXT'],
    ['lat', 'REAL'],
    ['lng', 'REAL'],
    ['segmento', 'TEXT'],
    ['responsavel_compras', 'TEXT'],
    ['vendedor_id', 'INTEGER'],
    ['obs', 'TEXT'],
  ]);
  await addCols('auditoria', [
    ['estado_antes', 'TEXT'],
    ['estado_depois', 'TEXT'],
    ['motivo', 'TEXT'],
    ['ip', 'TEXT'],
  ]);
  await addCols('usuarios', [
    ['permissoes_json', 'TEXT'],
  ]);
  await addCols('inventario_sessoes', [
    ['tipo', "TEXT NOT NULL DEFAULT 'completo'"],
    ['saldo_gas_medido_m3', 'REAL'],
    ['editado', 'INTEGER NOT NULL DEFAULT 0'],
    ['editado_por', 'INTEGER'],
    ['editado_em', 'TEXT'],
    ['editado_motivo', 'TEXT'],
    ['edicoes_qtd', 'INTEGER NOT NULL DEFAULT 0'],
    ['excluido', 'INTEGER NOT NULL DEFAULT 0'],
    ['excluido_por', 'INTEGER'],
    ['excluido_em', 'TEXT'],
    ['excluido_motivo', 'TEXT'],
  ]);
  await addCols('inventario_itens', [
    ['bar_lido', 'REAL'],
    ['gas_m3_medido', 'REAL'],
    ['editado', 'INTEGER NOT NULL DEFAULT 0'],
    ['editado_por', 'INTEGER'],
    ['editado_em', 'TEXT'],
    ['editado_motivo', 'TEXT'],
    ['excluido', 'INTEGER NOT NULL DEFAULT 0'],
    ['excluido_por', 'INTEGER'],
    ['excluido_em', 'TEXT'],
    ['excluido_motivo', 'TEXT'],
  ]);
  await addCols('pricing_itens', [
    ['qtd_pacote', 'INTEGER NOT NULL DEFAULT 1'],
    ['custo_pacote', 'REAL'],
  ]);
  await addCols('catalogo_modelos', [
    ['altura_m', 'REAL'],
    ['largura_m', 'REAL'],
  ]);
  await addCols('os_producao', [
    ['pendencia_motivo', 'TEXT'],
    ['pendencia_por', 'INTEGER'],
    ['pendencia_em', 'TEXT'],
    ['bloqueio_expedicao', 'TEXT'],
  ]);
  try {
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS prorrogacao_pedidos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contrato_id INTEGER REFERENCES contratos(id),
        comodato_id INTEGER REFERENCES comodatos(id),
        cliente_id INTEGER REFERENCES clientes(id),
        dias INTEGER NOT NULL,
        motivo TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','aprovado','recusado')),
        solicitado_por INTEGER REFERENCES usuarios(id),
        solicitado_em TEXT NOT NULL DEFAULT (datetime('now')),
        decidido_por INTEGER REFERENCES usuarios(id),
        decidido_em TEXT,
        decisao_motivo TEXT
      )
    `).run();
  } catch {}

  // Normaliza 3D e documentos limpos sem sobrescrever estados já migrados (tolerante a dados legados)
  for (const sqlNorm of [
    `UPDATE clientes SET whatsapp = COALESCE(whatsapp, telefone) WHERE whatsapp IS NULL AND telefone IS NOT NULL`,
    `UPDATE clientes SET documento_limpo = replace(replace(replace(replace(documento,'.',''),'-',''),'/',''),' ','') WHERE documento IS NOT NULL AND (documento_limpo IS NULL OR documento_limpo = '')`,
    `UPDATE cilindros SET localizacao = CASE local WHEN 'cliente' THEN 'no_cliente' WHEN 'manutencao' THEN 'em_manutencao' WHEN 'conferir' THEN 'desconhecida' ELSE 'na_play' END WHERE localizacao = 'na_play' AND local != 'loja'`,
    `UPDATE cilindros SET condicao_op = CASE WHEN local = 'baixado' THEN 'baixado' WHEN local = 'manutencao' THEN 'em_manutencao' WHEN gas = 'cheio' THEN 'cheio' WHEN gas = 'parcial' THEN 'parcial' ELSE 'vazio' END WHERE condicao_op = 'vazio' AND (local IN ('baixado','manutencao') OR gas IN ('cheio','parcial'))`,
    `UPDATE cilindros SET situacao_com = CASE WHEN local = 'cliente' THEN 'em_comodato' WHEN local IN ('manutencao','baixado','conferir') THEN 'sem_vinculo' ELSE 'disponivel' END WHERE situacao_com = 'disponivel' AND local != 'loja'`,
  ]) {
    try { await db.prepare(sqlNorm).run(); } catch {}
  }

  // Índices de performance v26 (evita full scans em queries quentes do painel Hoje, Caça, OS e Balanço)
  for (const idxSql of [
    `CREATE INDEX IF NOT EXISTS idx_ops_saida ON cilindro_operacoes(cilindro_saida_id, id)`,
    `CREATE INDEX IF NOT EXISTS idx_ops_retorno ON cilindro_operacoes(cilindro_retorno_id, id)`,
    `CREATE INDEX IF NOT EXISTS idx_ops_origem ON cilindro_operacoes(cilindro_origem_id)`,
    `CREATE INDEX IF NOT EXISTS idx_ops_destino ON cilindro_operacoes(cilindro_destino_id)`,
    `CREATE INDEX IF NOT EXISTS idx_ops_os ON cilindro_operacoes(os_id)`,
    `CREATE INDEX IF NOT EXISTS idx_com_cil_id ON comodatos(cilindro_id, id)`,
    `CREATE INDEX IF NOT EXISTS idx_com_rec ON comodatos(recolhido_em)`,
    `CREATE INDEX IF NOT EXISTS idx_com_dev ON comodatos(devolvido_em)`,
    `CREATE INDEX IF NOT EXISTS idx_aud_acao_em ON auditoria(acao, em)`,
    `CREATE INDEX IF NOT EXISTS idx_prorr_ped_status ON prorrogacao_pedidos(status)`,
    `CREATE INDEX IF NOT EXISTS idx_prov_status ON cilindros_provisorios(status)`,
    `CREATE INDEX IF NOT EXISTS idx_diarias_lanc_com ON diarias_lancamentos(comodato_id)`,
    `CREATE INDEX IF NOT EXISTS idx_cil_ctr_ativo ON cilindros(contrato_ativo_id)`,
    `CREATE INDEX IF NOT EXISTS idx_rotas_os ON rotas_paradas(os_id)`,
    `CREATE INDEX IF NOT EXISTS idx_rotas_cils ON rotas_paradas(cilindro_recolha_id, cilindro_entrega_id)`,
    `CREATE INDEX IF NOT EXISTS idx_caca_cil_id ON caca_tentativas(cilindro_id, id)`,
    `CREATE INDEX IF NOT EXISTS idx_sessoes_usr ON sessoes(usuario_id)`,
    `CREATE INDEX IF NOT EXISTS idx_inv_it_div ON inventario_itens(divergencia, aprovado_em)`,
  ]) {
    try { await db.prepare(idxSql).run(); } catch {}
  }

  // v38 (29/12/2026): pedido único, tarefas, aprovações, estoque local, CRM — só aditivo.
  await migrarV38(db, addCols);

  await semear(db);
  await db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('versao', ?)`).bind(VERSAO).run();
  _esquemaProntoPorDb.add(db);
}

async function semear(db) {
  const ops = [];
  for (const [k, v] of Object.entries(PARAMETROS_PADRAO)) {
    ops.push(db.prepare(`INSERT OR IGNORE INTO parametros (chave, valor) VALUES (?, ?)`).bind(k, v));
  }
  for (const t of TIPOS) {
    ops.push(db.prepare(`INSERT OR IGNORE INTO cilindro_tipos (codigo, nome, m3, ordem) VALUES (?,?,?,?)`).bind(...t));
  }
  const modelos = [
    ['cilindro', 'Comodato de Cilindro + Regulador', TERMO_COMODATO_PADRAO],
    ['locacao_cilindro', 'Locação de Cilindro de Gás', TERMO_LOCACAO_PADRAO],
    ['custodia', 'Termo de Custódia de Cilindro', TERMO_CUSTODIA_PADRAO],
  ];
  for (const [tipo, titulo, texto] of modelos) {
    ops.push(db.prepare(`INSERT OR IGNORE INTO contrato_modelos (tipo, versao, titulo, texto, validado_juridico) VALUES (?, 1, ?, ?, 1)`).bind(tipo, titulo, texto));
  }
  // Minuta mais completa, só para o advogado revisar: fica sem efeito até a gestão validar em Modelos.
  ops.push(db.prepare(`INSERT INTO contrato_modelos (tipo, versao, titulo, texto, validado_juridico)
    SELECT 'cilindro', (SELECT COALESCE(max(versao),0)+1 FROM contrato_modelos WHERE tipo = 'cilindro'), ?, ?, 0
    WHERE NOT EXISTS (SELECT 1 FROM contrato_modelos WHERE titulo = ?)`).bind(TITULO_MINUTA_COMODATO, MINUTA_COMODATO, TITULO_MINUTA_COMODATO));
  await db.batch(ops);

  // Seed inicial do catálogo de insumos de decoração com balões (só se a tabela estiver vazia)
  try {
    const qtdIns = await db.prepare(`SELECT count(*) n FROM decor_insumos`).first('n');
    if (!qtdIns) {
      const insumosBase = [
        // [nome, categoria, unidade, pacote_qtd, pacote_preco, gas_litros_un, aplica_perda]
        ['Balão Látex 5"', 'latex', 'un', 50, 14, 0, 1],
        ['Balão Látex 9"', 'latex', 'un', 50, 24, 9, 1],
        ['Balão Látex 11"', 'latex', 'un', 50, 38, 14, 1],
        ['Balão Látex 16"', 'latex', 'un', 25, 48, 42, 1],
        ['Balão Látex Big 24"', 'latex', 'un', 10, 85, 115, 1],
        ['Balão Bubble 18"', 'bubble', 'un', 1, 9.5, 28, 0],
        ['Balão Bubble 24"', 'bubble', 'un', 1, 16, 65, 0],
        ['Balão Metalizado 18" (Estrela/Coração)', 'foil', 'un', 1, 5.5, 14, 0],
        ['Número Metalizado 40"', 'foil', 'un', 1, 14, 55, 0],
        ['Fitilho + Peso de Mesa', 'acessorio', 'un', 1, 4, 0, 0],
        ['Personalização em Vinil (Adesivo)', 'personalizacao', 'un', 1, 15, 0, 0],
        ['Estrutura / Suporte de Arco (Locação)', 'estrutura', 'un', 1, 45, 0, 0],
      ];
      await db.batch(insumosBase.map((r) => db.prepare(`
        INSERT INTO decor_insumos (nome, categoria, unidade, pacote_qtd, pacote_preco, gas_litros_un, aplica_perda)
        VALUES (?,?,?,?,?,?,?)
      `).bind(...r)));
    }
  } catch {}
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
