-- Esquema do banco D1 de produção do Play OS (v39), copiado em 29/12/2026 às 17:40 só por leitura: só a estrutura, sem dados. Usado por teste/com_esquema_producao.mjs (npm run test:producao).

CREATE TABLE auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER,
  acao TEXT NOT NULL,
  alvo TEXT,
  detalhe TEXT,
  em TEXT NOT NULL DEFAULT (datetime('now'))
, estado_antes TEXT, estado_depois TEXT, motivo TEXT, ip TEXT);

CREATE TABLE caca_tentativas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cliente_id INTEGER REFERENCES clientes(id),
        comodato_id INTEGER REFERENCES comodatos(id),
        cilindro_id INTEGER REFERENCES cilindros(id),
        canal TEXT NOT NULL CHECK (canal IN ('whatsapp','ligacao','visita','outro')),
        resultado TEXT NOT NULL CHECK (resultado IN ('sem_resposta','vai_devolver','retirada_agendada','pediu_prazo','nao_esta_com_cliente','recusou','encontrado','outro')),
        obs TEXT,
        usuario_id INTEGER REFERENCES usuarios(id),
        em TEXT NOT NULL DEFAULT (datetime('now'))
      );

CREATE TABLE catalogo_fontes (
  numero INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  estilo TEXT NOT NULL DEFAULT 'cursiva',
  foto_folha TEXT,
  ativo INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE catalogo_modelos (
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
  esgotado INTEGER NOT NULL DEFAULT 0,
  ativo INTEGER NOT NULL DEFAULT 1,
  pagina_caderno TEXT,
  obs TEXT,
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
, altura_m REAL, largura_m REAL);

CREATE TABLE catalogo_produtos (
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

CREATE TABLE catalogo_selecoes (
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

CREATE TABLE chaves (chave TEXT PRIMARY KEY, em TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE cilindro_inspecoes (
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

CREATE TABLE cilindro_operacoes (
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
, categoria_mov TEXT NOT NULL DEFAULT 'fisica', destino_uso TEXT, nota TEXT, fornecedor TEXT, os_id INTEGER, pedido_gestor TEXT);

CREATE TABLE cilindro_tipos (
  codigo TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  m3 REAL NOT NULL,
  ordem INTEGER NOT NULL
, preco_final REAL, preco_especial REAL, pressao_cheio REAL NOT NULL DEFAULT 200, ativo INTEGER NOT NULL DEFAULT 1, bar_cheio REAL);

CREATE TABLE cilindros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE,
  tipo TEXT NOT NULL REFERENCES cilindro_tipos(codigo),
  propriedade TEXT NOT NULL DEFAULT 'play' CHECK (propriedade IN ('play','cliente','terceiro')),
  dono_cliente_id INTEGER REFERENCES clientes(id),
  numero_gravado TEXT,
  validade_teste TEXT,
  local TEXT NOT NULL DEFAULT 'loja' CHECK (local IN ('conferir','loja','cliente','manutencao','baixado')),
  gas TEXT NOT NULL DEFAULT 'vazio' CHECK (gas IN ('cheio','parcial','vazio')),
  cliente_id INTEGER REFERENCES clientes(id),
  obs TEXT,
  gestor_codigo TEXT,
  gestor_info TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')), localizacao TEXT NOT NULL DEFAULT 'na_play', condicao_op TEXT NOT NULL DEFAULT 'vazio', situacao_com TEXT NOT NULL DEFAULT 'disponivel', contrato_ativo_id INTEGER, fabricante TEXT, data_aquisicao TEXT, valor_aquisicao REAL, foto TEXT, ultima_inspecao TEXT, condicao_fisica TEXT DEFAULT 'boa', ultima_mov_em TEXT, gas_m3 REAL, gas_aferido_em TEXT, ultima_localizacao TEXT,
  CHECK ((local = 'cliente') = (cliente_id IS NOT NULL))
);

CREATE TABLE cilindros_provisorios (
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
      );

CREATE TABLE clientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  documento TEXT,
  telefone TEXT,
  tipo TEXT NOT NULL DEFAULT 'consumidor' CHECK (tipo IN ('decoradora','consumidor','revenda','empresa')),
  olist_id TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
, tabela TEXT NOT NULL DEFAULT 'final', endereco TEXT, bairro TEXT, cidade TEXT, email TEXT, obs TEXT, bloqueado INTEGER NOT NULL DEFAULT 0, atualizado_em TEXT, nome_fantasia TEXT, documento_limpo TEXT, whatsapp TEXT, regiao TEXT, rota TEXT, lat REAL, lng REAL, segmento TEXT, responsavel_compras TEXT, vendedor_id INTEGER, rua TEXT, numero TEXT, complemento TEXT, cep TEXT, estado TEXT, pais TEXT DEFAULT 'Brasil', regime_cilindros TEXT NOT NULL DEFAULT 'comodato');

CREATE TABLE comodatos (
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
  diarias_lancadas REAL NOT NULL DEFAULT 0,
  troca_de INTEGER REFERENCES comodatos(id),
  entregue_por INTEGER REFERENCES usuarios(id),
  recebido_por INTEGER REFERENCES usuarios(id),
  obs TEXT
, termo_texto TEXT, diaria_status TEXT NOT NULL DEFAULT 'aberta', diaria_cobrada_em TEXT, diaria_paga_em TEXT, diaria_abonada_em TEXT, diaria_abonada_por INTEGER, diaria_abono_motivo TEXT, diaria_valor_pago REAL NOT NULL DEFAULT 0, recolhido_em TEXT, diaria_abonada_valor REAL NOT NULL DEFAULT 0, regime TEXT NOT NULL DEFAULT 'comodato');

CREATE TABLE contrato_assinaturas (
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
    , evidencias TEXT);

CREATE TABLE contrato_cilindros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contrato_id INTEGER NOT NULL REFERENCES contratos(id) ON DELETE CASCADE,
  cilindro_id INTEGER NOT NULL REFERENCES cilindros(id),
  papel TEXT NOT NULL DEFAULT 'ativo',
  vinculado_em TEXT NOT NULL DEFAULT (datetime('now')),
  devolvido_em TEXT,
  substituido_por INTEGER REFERENCES cilindros(id),
  obs TEXT
);

CREATE TABLE contrato_eventos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contrato_id INTEGER NOT NULL REFERENCES contratos(id) ON DELETE CASCADE,
  acao TEXT NOT NULL,
  detalhe TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE contrato_modelos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL,
  versao INTEGER NOT NULL DEFAULT 1,
  titulo TEXT NOT NULL,
  texto TEXT NOT NULL,
  validado_juridico INTEGER NOT NULL DEFAULT 0,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
, validado_por INTEGER, validado_em TEXT);

CREATE TABLE contratos (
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
  assinatura_img TEXT,
  conferencia_devolucao TEXT,
  conferencia_obs TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  arquivado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
, arquivado_em TEXT, arquivado_motivo TEXT, contrato_mae INTEGER NOT NULL DEFAULT 0, aceite_entrega_tecnica INTEGER NOT NULL DEFAULT 0, assinado_hash TEXT, aberto_em TEXT);

CREATE TABLE cotacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  data_evento TEXT,
  observacoes TEXT,
  desconto REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta','lancada','cancelada')),
  pedido_id INTEGER,
  pedido_olist TEXT,
  link TEXT UNIQUE,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_por INTEGER,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE decor_cotacao_itens (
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

CREATE TABLE decor_cotacoes (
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
, modelo_id INTEGER, tipo TEXT, quantidade INTEGER NOT NULL DEFAULT 1, os_id INTEGER, separado_em TEXT, separado_por INTEGER, vendido_em TEXT);

CREATE TABLE decor_insumos (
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

CREATE TABLE decor_modelo_itens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        modelo_id INTEGER NOT NULL REFERENCES decor_modelos(id) ON DELETE CASCADE,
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

CREATE TABLE decor_modelos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        tipo TEXT NOT NULL DEFAULT 'outro',
        descricao TEXT,
        foto TEXT,
        foto_mini TEXT,
        minutos_mao_obra INTEGER NOT NULL DEFAULT 0,
        valor_entrega REAL NOT NULL DEFAULT 0,
        ativo INTEGER NOT NULL DEFAULT 1,
        criado_por INTEGER REFERENCES usuarios(id),
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );

CREATE TABLE diarias_lancamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  comodato_id INTEGER NOT NULL REFERENCES comodatos(id),
  valor REAL NOT NULL,
  pedido_olist TEXT NOT NULL,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
, tipo TEXT NOT NULL DEFAULT 'pagamento', motivo TEXT, pedido_gestor TEXT);

CREATE TABLE entregas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  preco REAL NOT NULL DEFAULT 0,
  ativo INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE envases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    data TEXT NOT NULL,
    m3_fontes REAL NOT NULL DEFAULT 0,
    m3_cheios REAL NOT NULL DEFAULT 0,
    cilindros INTEGER NOT NULL DEFAULT 0,
    obs TEXT,
    usuario_id INTEGER,
    em TEXT NOT NULL);

CREATE TABLE estoque_baixas (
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

CREATE TABLE eventos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cilindro_id INTEGER NOT NULL REFERENCES frota(id),
    tipo TEXT NOT NULL,
    onde_antes TEXT, onde_depois TEXT,
    pressao_antes REAL, pressao_depois REAL,
    m3_antes REAL, m3_depois REAL,
    saida_id INTEGER, envase_id INTEGER, recebimento_id INTEGER, remessa_id INTEGER,
    cliente_id INTEGER,
    usuario_id INTEGER,
    obs TEXT,
    em TEXT NOT NULL);

CREATE TABLE ficha_itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ficha_id INTEGER NOT NULL REFERENCES fichas(id) ON DELETE CASCADE,
  material_id INTEGER NOT NULL REFERENCES materiais(id),
  quantidade REAL NOT NULL,
  cor TEXT,
  ordem INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE fichas (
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
  origem_id INTEGER REFERENCES fichas(id),
  criado_por INTEGER REFERENCES usuarios(id),
  ativo INTEGER NOT NULL DEFAULT 1,
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
, producao TEXT NOT NULL DEFAULT '', producao_por INTEGER, producao_em TEXT, pedido_id INTEGER, aprovacao TEXT NOT NULL DEFAULT '', aprovacao_por INTEGER, aprovacao_preco REAL, personalizar TEXT, pers_status TEXT NOT NULL DEFAULT '', pers_por INTEGER, pers_em TEXT, ideia_id INTEGER, foto TEXT, cotacao_id INTEGER);

CREATE TABLE frota (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    codigo TEXT NOT NULL UNIQUE,
    tipo TEXT NOT NULL,
    dono TEXT NOT NULL DEFAULT 'play' CHECK (dono IN ('play','fornecedor','cliente')),
    dono_nome TEXT,
    dono_cliente_id INTEGER,
    numero_gravado TEXT,
    validade_teste TEXT,
    onde TEXT NOT NULL DEFAULT 'conferir' CHECK (onde IN ('conferir','play','cliente','fornecedor','manutencao','fora')),
    motivo_fora TEXT,
    pressao REAL,
    gas_m3 REAL NOT NULL DEFAULT 0,
    medido_em TEXT,
    saida_id INTEGER,
    cliente_id INTEGER,
    legado TEXT,
    obs TEXT,
    criado_em TEXT NOT NULL,
    atualizado_em TEXT NOT NULL,
    CHECK ((onde = 'cliente') = (cliente_id IS NOT NULL)));

CREATE TABLE "gas_produtos" (olist_produto_id TEXT PRIMARY KEY, cilindro_tipo TEXT, preco_lista REAL, preco_em TEXT);

CREATE TABLE gestor_itens (codigo TEXT PRIMARY KEY, nome TEXT, unidade TEXT, custo REAL, preco REAL, saldo REAL, minimo REAL, maximo REAL, localizacao TEXT, ncm TEXT, cest TEXT, origem TEXT, gtin TEXT, peso REAL, altura REAL, largura REAL, comprimento REAL, marca TEXT, fornecedor TEXT, descricao_cpl TEXT, obs TEXT);

CREATE TABLE gestor_sync (
      codigo TEXT PRIMARY KEY, olist_id TEXT, nome_olist TEXT,
      estado TEXT NOT NULL DEFAULT 'ler',
      cadastro TEXT, saldo_olist REAL, saldo_novo REAL, estoque TEXT,
      backup TEXT, ausentes TEXT, tentativas INTEGER NOT NULL DEFAULT 0, erro TEXT, feito_em TEXT,
      atualizado_em TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE ideias (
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

CREATE TABLE inventario_itens (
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
, bar_lido REAL, gas_m3_medido REAL, editado INTEGER NOT NULL DEFAULT 0, editado_por INTEGER, editado_em TEXT, editado_motivo TEXT, excluido INTEGER NOT NULL DEFAULT 0, excluido_por INTEGER, excluido_em TEXT, excluido_motivo TEXT);

CREATE TABLE inventario_sessoes (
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
, tipo TEXT NOT NULL DEFAULT 'completo', saldo_gas_medido_m3 REAL, editado INTEGER NOT NULL DEFAULT 0, editado_por INTEGER, editado_em TEXT, editado_motivo TEXT, edicoes_qtd INTEGER NOT NULL DEFAULT 0, excluido INTEGER NOT NULL DEFAULT 0, excluido_por INTEGER, excluido_em TEXT, excluido_motivo TEXT);

CREATE TABLE lancamentos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    saida_id INTEGER NOT NULL REFERENCES saidas(id),
    tipo TEXT NOT NULL CHECK (tipo IN ('pagamento','desconto','indenizacao','renovacao')),
    valor REAL NOT NULL CHECK (valor > 0),
    forma TEXT,
    motivo TEXT,
    usuario_id INTEGER,
    em TEXT NOT NULL);

CREATE TABLE materiais (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  categoria TEXT NOT NULL CHECK (categoria IN ('latex','foil','bubble','gas','acessorio','estrutura','personalizacao','outro')),
  unidade TEXT NOT NULL DEFAULT 'un',
  pacote_qtd REAL NOT NULL DEFAULT 1,
  pacote_preco REAL NOT NULL DEFAULT 0,
  aplica_perda INTEGER NOT NULL DEFAULT 0,
  olist_sku TEXT,
  ativo INTEGER NOT NULL DEFAULT 1,
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
, olist_id TEXT, pacote_confirmado INTEGER NOT NULL DEFAULT 0);

CREATE TABLE meta (chave TEXT PRIMARY KEY, valor TEXT);

CREATE TABLE movimentos (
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
, categoria_mov TEXT NOT NULL DEFAULT 'fisica', gas_m3_antes REAL, gas_m3_depois REAL);

CREATE TABLE notas_assinadas (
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
    );

CREATE TABLE olist_produtos (
      olist_id TEXT PRIMARY KEY, codigo TEXT, nome TEXT, preco REAL, custo REAL, unidade TEXT, situacao TEXT, tipo_variacao TEXT);

CREATE TABLE olist_vistos (olist_id TEXT PRIMARY KEY, numero TEXT, situacao TEXT, relevante INTEGER NOT NULL DEFAULT 0, visto_em TEXT NOT NULL DEFAULT (datetime('now')), motivo TEXT);

CREATE TABLE ordens_servico (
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
      , fluxo INTEGER NOT NULL DEFAULT 0, data_prevista TEXT, turno TEXT, nota_status TEXT NOT NULL DEFAULT 'pendente', nota_numero TEXT, nota_em TEXT, nota_por INTEGER, separado_em TEXT, separado_por INTEGER, cortes_perdidos INTEGER NOT NULL DEFAULT 0, ultimo_corte_em TEXT, ultimo_corte_motivo TEXT, excecao_janela TEXT, excecao_motivo TEXT, excecao_por INTEGER, itens_texto TEXT, motorista_id INTEGER, recebedor TEXT, foto_comprovante TEXT, escopo TEXT NOT NULL DEFAULT 'gas', decoracao_codigo TEXT, decoracao_resumo TEXT, leva_baloes_vazios INTEGER NOT NULL DEFAULT 0, data_entrega_prevista TEXT, hora_entrega_prevista TEXT, modalidade_expedicao TEXT NOT NULL DEFAULT 'entrega_play', taxa_entrega REAL DEFAULT 0);

CREATE TABLE os_eventos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        os_id INTEGER NOT NULL REFERENCES ordens_servico(id),
        acao TEXT NOT NULL,
        detalhe TEXT,
        usuario_id INTEGER REFERENCES usuarios(id),
        em TEXT NOT NULL DEFAULT (datetime('now'))
      );

CREATE TABLE os_producao (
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
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
, pendencia_motivo TEXT, pendencia_por INTEGER, pendencia_em TEXT, bloqueio_expedicao TEXT);

CREATE TABLE parametros (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);

CREATE TABLE pedido_cilindros (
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

CREATE TABLE pedido_itens (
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
  separado INTEGER NOT NULL DEFAULT 0,
  ordem INTEGER NOT NULL DEFAULT 0
, fator REAL NOT NULL DEFAULT 1, unidade_venda TEXT, preco_tabela REAL);

CREATE TABLE pedidos (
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
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
, origem TEXT NOT NULL DEFAULT 'olist', termo_token TEXT, termo_aceite_em TEXT, termo_aceite_nome TEXT, termo_aceite_doc TEXT, termo_aceite_ip TEXT, canal TEXT, origem_cliente TEXT, aprovacao TEXT NOT NULL DEFAULT '', aprovacao_por INTEGER, aprovacao_em TEXT, aprovacao_chave TEXT, termo_texto TEXT);

CREATE TABLE pricing_itens (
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

CREATE TABLE prorrogacao_pedidos (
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
      );

CREATE TABLE prorrogacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  comodato_id INTEGER NOT NULL REFERENCES comodatos(id),
  dias INTEGER NOT NULL,
  motivo TEXT NOT NULL,
  usuario_id INTEGER REFERENCES usuarios(id),
  em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE recebimentos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    data TEXT NOT NULL,
    fornecedor TEXT,
    nota TEXT,
    cilindros INTEGER NOT NULL DEFAULT 0,
    m3 REAL NOT NULL DEFAULT 0,
    custo REAL,
    obs TEXT,
    usuario_id INTEGER,
    em TEXT NOT NULL);

CREATE TABLE remessas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    data TEXT NOT NULL,
    fornecedor TEXT,
    nota TEXT,
    cilindros INTEGER NOT NULL DEFAULT 0,
    m3_residuo REAL NOT NULL DEFAULT 0,
    obs TEXT,
    usuario_id INTEGER,
    em TEXT NOT NULL);

CREATE TABLE renovacoes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    saida_id INTEGER NOT NULL REFERENCES saidas(id),
    data TEXT NOT NULL,
    dias INTEGER NOT NULL,
    limite_antes TEXT,
    novo_limite TEXT NOT NULL,
    valor REAL NOT NULL DEFAULT 0,
    motivo TEXT,
    usuario_id INTEGER,
    em TEXT NOT NULL);

CREATE TABLE rotas_paradas (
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
  criado_por INTEGER REFERENCES usuarios(id),
  concluido_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  concluido_em TEXT
, os_id INTEGER, pedido_gestor TEXT, saiu_em TEXT, foto_comprovante TEXT, modalidade TEXT NOT NULL DEFAULT 'entrega_play', taxa_entrega REAL DEFAULT 0, entregador_app TEXT, hora_programada TEXT, ordem_rota INTEGER NOT NULL DEFAULT 0, regulador INTEGER NOT NULL DEFAULT 1);

CREATE TABLE saida_itens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    saida_id INTEGER NOT NULL REFERENCES saidas(id),
    tipo TEXT NOT NULL,
    cilindro_id INTEGER REFERENCES frota(id),
    situacao TEXT NOT NULL DEFAULT 'pedido' CHECK (situacao IN ('pedido','separado','na_rua','devolvido','perdido','cancelado')),
    pressao_saida REAL, m3_saida REAL,
    devolvido_em TEXT, pressao_volta REAL, m3_volta REAL, recebido_por INTEGER,
    perdido_em TEXT,
    obs TEXT);

CREATE TABLE saidas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cliente_id INTEGER NOT NULL REFERENCES clientes(id),
    modo TEXT NOT NULL DEFAULT 'retirada' CHECK (modo IN ('retirada','entrega')),
    data_prevista TEXT,
    hora_prevista TEXT,
    endereco TEXT,
    status TEXT NOT NULL DEFAULT 'pedido' CHECK (status IN ('pedido','separada','na_rua','encerrada','cancelada')),
    dias_livres INTEGER NOT NULL,
    diaria REAL NOT NULL,
    fim_de_semana INTEGER NOT NULL DEFAULT 1,
    renovacoes INTEGER NOT NULL DEFAULT 0,
    entregue_em TEXT,
    entregue_por INTEGER,
    entrega_tecnica INTEGER NOT NULL DEFAULT 0,
    termo_token TEXT UNIQUE,
    termo_texto TEXT,
    limite_termo TEXT,
    aceite_em TEXT, aceite_nome TEXT, aceite_doc TEXT, aceite_ip TEXT, aceite_modo TEXT,
    encerrada_em TEXT,
    cancelada_motivo TEXT,
    obs TEXT,
    criado_por INTEGER,
    criado_em TEXT NOT NULL,
    atualizado_em TEXT NOT NULL);

CREATE TABLE sessoes (
  token TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  expira TEXT NOT NULL
);

CREATE TABLE tentativas (email TEXT NOT NULL, quando TEXT NOT NULL);

CREATE TABLE usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  senha_hash TEXT NOT NULL,
  sal TEXT NOT NULL,
  perfil TEXT NOT NULL CHECK (perfil IN ('gestao','vendas','operacao')),
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
, funcao TEXT NOT NULL DEFAULT 'gestao', convite TEXT, convite_expira TEXT, permissoes_json TEXT);

CREATE INDEX caca_tent_cli ON caca_tentativas(cliente_id, id);

CREATE INDEX caca_tent_com ON caca_tentativas(comodato_id, id);

CREATE INDEX cil_insp_cil ON cilindro_inspecoes(cilindro_id, data_realizacao);

CREATE INDEX cil_ops_cli ON cilindro_operacoes(cliente_id, em);

CREATE INDEX cil_ops_em ON cilindro_operacoes(em, tipo);

CREATE INDEX cilindros_3d ON cilindros(localizacao, condicao_op, situacao_com);

CREATE INDEX cilindros_cliente ON cilindros(cliente_id);

CREATE INDEX cilindros_local ON cilindros(local, gas, tipo);

CREATE UNIQUE INDEX clientes_doc_unico ON clientes(documento_limpo) WHERE documento_limpo IS NOT NULL AND documento_limpo != '';

CREATE UNIQUE INDEX clientes_olist ON clientes(olist_id);

CREATE UNIQUE INDEX comodato_ativo_por_cilindro ON comodatos(cilindro_id) WHERE status = 'aberto';

CREATE UNIQUE INDEX comodato_um_aberto ON comodatos(cilindro_id) WHERE status = 'aberto';

CREATE INDEX comodatos_status ON comodatos(status, cliente_id);

CREATE INDEX contrato_eventos_c ON contrato_eventos(contrato_id, id);

CREATE INDEX contratos_cliente ON contratos(cliente_id);

CREATE INDEX contratos_status ON contratos(status, data_devolucao);

CREATE INDEX cotacoes_status ON cotacoes(status, ativo);

CREATE INDEX ctr_ass_ctr ON contrato_assinaturas(contrato_id);

CREATE INDEX ctr_cil_cil ON contrato_cilindros(cilindro_id, papel);

CREATE INDEX ctr_cil_ctr ON contrato_cilindros(contrato_id, papel);

CREATE UNIQUE INDEX ctr_mod_un ON contrato_modelos(tipo, versao);

CREATE INDEX estoque_baixas_estado ON estoque_baixas(estado);

CREATE INDEX eventos_cilindro ON eventos(cilindro_id, id);

CREATE INDEX eventos_tipo_em ON eventos(tipo, em);

CREATE INDEX fichas_cotacao ON fichas(cotacao_id);

CREATE INDEX frota_numero ON frota(numero_gravado);

CREATE INDEX frota_onde ON frota(onde, tipo);

CREATE INDEX frota_saida ON frota(saida_id);

CREATE INDEX gestor_sync_estado ON gestor_sync(estado);

CREATE INDEX gestor_sync_fila ON gestor_sync(estado, codigo);

CREATE INDEX gestor_sync_fila_estoque ON gestor_sync(estoque, codigo);

CREATE INDEX idx_aud_acao_em ON auditoria(acao, em);

CREATE INDEX idx_caca_cil_id ON caca_tentativas(cilindro_id, id);

CREATE INDEX idx_cat_mod_filtros ON catalogo_modelos(ativo, esgotado, categoria);

CREATE INDEX idx_cat_prod_filtros ON catalogo_produtos(ativo, esgotado, marca, categoria);

CREATE INDEX idx_cat_sel_cod ON catalogo_selecoes(codigo, id);

CREATE INDEX idx_cil_ctr_ativo ON cilindros(contrato_ativo_id);

CREATE INDEX idx_com_cil_id ON comodatos(cilindro_id, id);

CREATE INDEX idx_com_dev ON comodatos(devolvido_em);

CREATE INDEX idx_com_rec ON comodatos(recolhido_em);

CREATE INDEX idx_decor_cot_cli ON decor_cotacoes(cliente_id);

CREATE INDEX idx_decor_cot_modelo ON decor_cotacoes(modelo_id, status);

CREATE INDEX idx_decor_cot_os ON decor_cotacoes(os_id);

CREATE INDEX idx_decor_cot_status ON decor_cotacoes(status, atualizado_em);

CREATE INDEX idx_decor_insumos_cat ON decor_insumos(ativo, categoria, nome);

CREATE INDEX idx_decor_it_cot ON decor_cotacao_itens(cotacao_id, ordem);

CREATE INDEX idx_decor_mod_it ON decor_modelo_itens(modelo_id, ordem);

CREATE INDEX idx_diarias_lanc_com ON diarias_lancamentos(comodato_id);

CREATE INDEX idx_inv_it_div ON inventario_itens(divergencia, aprovado_em);

CREATE INDEX idx_ops_destino ON cilindro_operacoes(cilindro_destino_id);

CREATE INDEX idx_ops_origem ON cilindro_operacoes(cilindro_origem_id);

CREATE INDEX idx_ops_os ON cilindro_operacoes(os_id);

CREATE INDEX idx_ops_retorno ON cilindro_operacoes(cilindro_retorno_id, id);

CREATE INDEX idx_ops_saida ON cilindro_operacoes(cilindro_saida_id, id);

CREATE INDEX idx_os_ev ON os_eventos(os_id, id);

CREATE INDEX idx_os_ev_acao ON os_eventos(acao, em);

CREATE INDEX idx_os_prod_os ON os_producao(os_id);

CREATE INDEX idx_os_prod_status ON os_producao(status_separacao, status_personalizacao, status_montagem);

CREATE INDEX idx_os_quadro ON ordens_servico(canal, status, data_prevista);

CREATE INDEX idx_pricing_grupo ON pricing_itens(ativo, grupo, codigo);

CREATE INDEX idx_prorr_ped_status ON prorrogacao_pedidos(status);

CREATE INDEX idx_prov_status ON cilindros_provisorios(status);

CREATE INDEX idx_rotas_cils ON rotas_paradas(cilindro_recolha_id, cilindro_entrega_id);

CREATE INDEX idx_rotas_os ON rotas_paradas(os_id);

CREATE INDEX idx_sessoes_usr ON sessoes(usuario_id);

CREATE UNIQUE INDEX inv_itens_un ON inventario_itens(sessao_id, cilindro_id);

CREATE INDEX lancamentos_em ON lancamentos(tipo, em);

CREATE INDEX lancamentos_saida ON lancamentos(saida_id);

CREATE UNIQUE INDEX materiais_olist ON materiais(olist_id);

CREATE INDEX movimentos_cilindro ON movimentos(cilindro_id, id);

CREATE INDEX notas_comodato ON notas_assinadas(comodato_id);

CREATE INDEX notas_status ON notas_assinadas(status);

CREATE INDEX olist_produtos_codigo ON olist_produtos(codigo);

CREATE INDEX os_cliente_idx ON ordens_servico(cliente_id, id);

CREATE INDEX os_status_idx ON ordens_servico(status, aberta_em);

CREATE INDEX pedido_cilindros_pedido ON pedido_cilindros(pedido_id);

CREATE UNIQUE INDEX pedido_cilindros_reserva ON pedido_cilindros(cilindro_id) WHERE cilindro_id IS NOT NULL AND entregue_em IS NULL;

CREATE INDEX pedido_itens_pedido ON pedido_itens(pedido_id);

CREATE UNIQUE INDEX pedidos_termo ON pedidos(termo_token);

CREATE INDEX renovacoes_saida ON renovacoes(saida_id);

CREATE INDEX rotas_status ON rotas_paradas(status, data_programada, motorista_id);

CREATE UNIQUE INDEX saida_itens_cilindro_ativo ON saida_itens(cilindro_id) WHERE situacao IN ('separado','na_rua');

CREATE INDEX saida_itens_saida ON saida_itens(saida_id);

CREATE INDEX saidas_cliente ON saidas(cliente_id);

CREATE INDEX saidas_status ON saidas(status, data_prevista);

CREATE UNIQUE INDEX usuarios_convite ON usuarios(convite);

CREATE TRIGGER ctr_ass_imut_del BEFORE DELETE ON contrato_assinaturas BEGIN SELECT RAISE(ABORT, 'Assinatura de contrato e imutavel'); END;

CREATE TRIGGER ctr_ass_imut_upd BEFORE UPDATE ON contrato_assinaturas BEGIN SELECT RAISE(ABORT, 'Assinatura de contrato e imutavel'); END;

CREATE TRIGGER movimentos_imutavel_del BEFORE DELETE ON movimentos
  BEGIN SELECT RAISE(ABORT, 'Historico de movimentos e imutavel'); END;

CREATE TRIGGER movimentos_imutavel_upd BEFORE UPDATE ON movimentos BEGIN SELECT RAISE(ABORT, 'Historico de movimentos e imutavel'); END;

CREATE TRIGGER movimentos_sem_delete BEFORE DELETE ON movimentos
  BEGIN SELECT RAISE(ABORT, 'movimentos não podem ser apagados'); END;

CREATE TRIGGER movimentos_sem_update BEFORE UPDATE ON movimentos
  BEGIN SELECT RAISE(ABORT, 'movimentos não podem ser alterados'); END;
