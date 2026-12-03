// Esquema do banco (D1). Nada aqui apaga ou altera as tabelas do sistema antigo
// (decoração, Olist, Gestor): elas ficam guardadas e este sistema simplesmente não as usa.
// Os cilindros antigos são COPIADOS uma vez para a tabela nova `frota`.

export const VERSAO = 3;

const TIPOS_PADRAO = [
  ['K50', 'Kit 50', 0.5, 1], ['G', 'G', 1, 2], ['PC', 'PC', 1.5, 3], ['PP', 'PP', 2.2, 4],
  ['Q', 'Q', 2.8, 5], ['R', 'R', 5.3, 6], ['T', 'T', 7.8, 7],
];

export const PARAMETROS_PADRAO = {
  dias_livres: '5',
  diaria: '100',
  fim_de_semana_segunda: 'sim',
  renovacoes_operador: '2',
  dias_perda: '30',
  indenizacao: '2000',
  aviso_teste_dias: '90',
  prefixo_cilindro: 'PB',
  gas_minimo_m3: '0',
  pix_chave: '',
  whatsapp_loja: '',
  fornecedores: '',
  termo_texto: `TERMO DE RESPONSABILIDADE DE CILINDROS/EQUIPAMENTOS

Proprietária: Fly Balão Gás Hélio Ltda.

Cliente: {cliente}
CPF/CNPJ: {documento}
Pedido: {pedido}

O objeto do presente consiste no empréstimo gratuito por parte da proprietária ao cliente do(s) cilindro(s) {codigo} ({tipo}), em perfeito estado de conservação e funcionamento, entregue(s) em {entregue_em}.

1. O(s) cilindro(s) deve(m) ser devolvido(s) até {limite} ({dias_livres} dias contados da data da entrega).
2. Após o prazo do item 1, será cobrada do cliente a diária de R$ {diaria} por cilindro, até a efetiva devolução.
3. Caso o cliente danifique o(s) cilindro(s) ou não o(s) devolva até 30 dias da entrega, pagará à proprietária R$ {indenizacao} por cilindro, a título de indenização.

E, por estar de acordo, o cliente aceita o presente termo, registrando nome, documento, data, hora e endereço de acesso.`,
};

const TABELAS = [
  // --- tabelas compartilhadas com o sistema antigo (mesma definição; no banco de produção já existem)
  `CREATE TABLE IF NOT EXISTS meta (chave TEXT PRIMARY KEY, valor TEXT)`,
  `CREATE TABLE IF NOT EXISTS parametros (chave TEXT PRIMARY KEY, valor TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS usuarios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    senha_hash TEXT NOT NULL,
    sal TEXT NOT NULL,
    perfil TEXT NOT NULL CHECK (perfil IN ('gestao','vendas','operacao')),
    ativo INTEGER NOT NULL DEFAULT 1,
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    funcao TEXT NOT NULL DEFAULT 'gestao', convite TEXT, convite_expira TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS usuarios_convite ON usuarios(convite)`,
  `CREATE TABLE IF NOT EXISTS sessoes (token TEXT PRIMARY KEY, usuario_id INTEGER NOT NULL REFERENCES usuarios(id), expira TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS tentativas (email TEXT NOT NULL, quando TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS auditoria (
    id INTEGER PRIMARY KEY AUTOINCREMENT, usuario_id INTEGER, acao TEXT NOT NULL, alvo TEXT, detalhe TEXT,
    em TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS clientes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    documento TEXT,
    telefone TEXT,
    tipo TEXT NOT NULL DEFAULT 'consumidor' CHECK (tipo IN ('decoradora','consumidor','revenda','empresa')),
    olist_id TEXT,
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    tabela TEXT NOT NULL DEFAULT 'final')`,
  `CREATE TABLE IF NOT EXISTS cilindro_tipos (
    codigo TEXT PRIMARY KEY, nome TEXT NOT NULL, m3 REAL NOT NULL, ordem INTEGER NOT NULL,
    preco_final REAL, preco_especial REAL)`,

  // --- tabelas novas do sistema de cilindros e gás
  `CREATE TABLE IF NOT EXISTS chaves (chave TEXT PRIMARY KEY, em TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS frota (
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
    CHECK ((onde = 'cliente') = (cliente_id IS NOT NULL)))`,
  `CREATE INDEX IF NOT EXISTS frota_onde ON frota(onde, tipo)`,
  `CREATE INDEX IF NOT EXISTS frota_saida ON frota(saida_id)`,
  `CREATE INDEX IF NOT EXISTS frota_numero ON frota(numero_gravado)`,
  `CREATE TABLE IF NOT EXISTS eventos (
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
    em TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS eventos_cilindro ON eventos(cilindro_id, id)`,
  `CREATE INDEX IF NOT EXISTS eventos_tipo_em ON eventos(tipo, em)`,
  `CREATE TABLE IF NOT EXISTS saidas (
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
    atualizado_em TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS saidas_status ON saidas(status, data_prevista)`,
  `CREATE INDEX IF NOT EXISTS saidas_cliente ON saidas(cliente_id)`,
  `CREATE TABLE IF NOT EXISTS saida_itens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    saida_id INTEGER NOT NULL REFERENCES saidas(id),
    tipo TEXT NOT NULL,
    cilindro_id INTEGER REFERENCES frota(id),
    situacao TEXT NOT NULL DEFAULT 'pedido' CHECK (situacao IN ('pedido','separado','na_rua','devolvido','perdido','cancelado')),
    pressao_saida REAL, m3_saida REAL,
    devolvido_em TEXT, pressao_volta REAL, m3_volta REAL, recebido_por INTEGER,
    perdido_em TEXT,
    obs TEXT)`,
  `CREATE INDEX IF NOT EXISTS saida_itens_saida ON saida_itens(saida_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS saida_itens_cilindro_ativo ON saida_itens(cilindro_id) WHERE situacao IN ('separado','na_rua')`,
  `CREATE TABLE IF NOT EXISTS renovacoes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    saida_id INTEGER NOT NULL REFERENCES saidas(id),
    data TEXT NOT NULL,
    dias INTEGER NOT NULL,
    limite_antes TEXT,
    novo_limite TEXT NOT NULL,
    valor REAL NOT NULL DEFAULT 0,
    motivo TEXT,
    usuario_id INTEGER,
    em TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS renovacoes_saida ON renovacoes(saida_id)`,
  `CREATE TABLE IF NOT EXISTS lancamentos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    saida_id INTEGER NOT NULL REFERENCES saidas(id),
    tipo TEXT NOT NULL CHECK (tipo IN ('pagamento','desconto','indenizacao','renovacao')),
    valor REAL NOT NULL CHECK (valor > 0),
    forma TEXT,
    motivo TEXT,
    usuario_id INTEGER,
    em TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS lancamentos_saida ON lancamentos(saida_id)`,
  `CREATE INDEX IF NOT EXISTS lancamentos_em ON lancamentos(tipo, em)`,
  `CREATE TABLE IF NOT EXISTS recebimentos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    data TEXT NOT NULL,
    fornecedor TEXT,
    nota TEXT,
    cilindros INTEGER NOT NULL DEFAULT 0,
    m3 REAL NOT NULL DEFAULT 0,
    custo REAL,
    obs TEXT,
    usuario_id INTEGER,
    em TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS envases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    data TEXT NOT NULL,
    m3_fontes REAL NOT NULL DEFAULT 0,
    m3_cheios REAL NOT NULL DEFAULT 0,
    cilindros INTEGER NOT NULL DEFAULT 0,
    obs TEXT,
    usuario_id INTEGER,
    em TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS remessas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    data TEXT NOT NULL,
    fornecedor TEXT,
    nota TEXT,
    cilindros INTEGER NOT NULL DEFAULT 0,
    m3_residuo REAL NOT NULL DEFAULT 0,
    obs TEXT,
    usuario_id INTEGER,
    em TEXT NOT NULL)`,
];

const COLUNAS = [
  ['clientes', 'endereco', 'TEXT'],
  ['clientes', 'bairro', 'TEXT'],
  ['clientes', 'cidade', 'TEXT'],
  ['clientes', 'email', 'TEXT'],
  ['clientes', 'obs', 'TEXT'],
  ['clientes', 'bloqueado', 'INTEGER NOT NULL DEFAULT 0'],
  ['clientes', 'atualizado_em', 'TEXT'],
  ['cilindro_tipos', 'pressao_cheio', 'REAL NOT NULL DEFAULT 200'],
  ['cilindro_tipos', 'ativo', 'INTEGER NOT NULL DEFAULT 1'],
];

let pronto = false;

export async function garantirEsquema(env) {
  if (pronto) return;
  const db = env.DB;
  let versao = null;
  try { versao = await db.prepare(`SELECT valor FROM meta WHERE chave = 'gas_versao'`).first('valor'); } catch { versao = null; }
  if (String(versao) === String(VERSAO)) { pronto = true; return; }

  await db.batch(TABELAS.map((s) => db.prepare(s)));

  // colunas novas nas tabelas compartilhadas
  for (const tabela of [...new Set(COLUNAS.map((c) => c[0]))]) {
    const cols = new Set((await db.prepare(`PRAGMA table_info(${tabela})`).all()).results.map((c) => c.name));
    const faltam = COLUNAS.filter((c) => c[0] === tabela && !cols.has(c[1]));
    for (const [, nome, tipo] of faltam) await db.prepare(`ALTER TABLE ${tabela} ADD COLUMN ${nome} ${tipo}`).run();
  }

  const extra = [];
  // tamanhos padrão só se a tabela estiver vazia (banco novo)
  const nTipos = await db.prepare('SELECT count(*) n FROM cilindro_tipos').first('n');
  if (!nTipos) {
    for (const [codigo, nome, m3, ordem] of TIPOS_PADRAO) {
      extra.push(db.prepare('INSERT INTO cilindro_tipos (codigo, nome, m3, ordem, pressao_cheio, ativo) VALUES (?,?,?,?,200,1)').bind(codigo, nome, m3, ordem));
    }
  }
  for (const [k, v] of Object.entries(PARAMETROS_PADRAO)) {
    extra.push(db.prepare('INSERT OR IGNORE INTO parametros (chave, valor) VALUES (?, ?)').bind(k, v));
  }

  // cópia única dos cilindros do sistema antigo (tabela `cilindros`)
  const temAntiga = await db.prepare(`SELECT count(*) n FROM sqlite_master WHERE type = 'table' AND name = 'cilindros'`).first('n');
  if (temAntiga) {
    const agora = new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
    extra.push(db.prepare(`INSERT INTO frota (codigo, tipo, dono, dono_nome, dono_cliente_id, numero_gravado, validade_teste, onde, motivo_fora, gas_m3, legado, obs, criado_em, atualizado_em)
      SELECT c.codigo, c.tipo,
        CASE c.propriedade WHEN 'cliente' THEN 'cliente' WHEN 'terceiro' THEN 'fornecedor' ELSE 'play' END,
        NULL, c.dono_cliente_id, c.numero_gravado, c.validade_teste,
        CASE c.local WHEN 'loja' THEN 'play' WHEN 'manutencao' THEN 'manutencao' WHEN 'baixado' THEN 'fora' ELSE 'conferir' END,
        CASE c.local WHEN 'baixado' THEN 'baixado no sistema antigo' END,
        0, c.gestor_info, c.obs, ?, ?
      FROM cilindros c
      WHERE NOT EXISTS (SELECT 1 FROM frota f WHERE f.codigo = c.codigo)`).bind(agora, agora));
  }
  extra.push(db.prepare(`INSERT OR REPLACE INTO meta (chave, valor) VALUES ('gas_versao', ?)`).bind(String(VERSAO)));
  await db.batch(extra);
  pronto = true;
}

// só para testes
export function _reiniciar() { pronto = false; }
