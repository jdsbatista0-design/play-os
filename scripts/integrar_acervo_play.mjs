// Integra todo o acervo real (fotos tratadas sem Butterfly + CSVs Gestor)
// dentro de src/catalogo_dados.js e sincroniza FOTOS_DECOR_STUDIO em src/catalogo.js.
// REGRAS DE INTEGRIDADE (100% fiel):
// 1) NUNCA chutar/colar foto de FOTOS/ em cima de receita do caderno (DEC-007, DEC-013..DEC-178).
//    Apenas as 11 fotos studio feitas sob medida para DEC-001..006 e DEC-008..012 ficam nesses códigos.
// 2) NUNCA inventar composição/cores/quantidades falsas nas fotos reais de portfólio (DEC-179+).
//    Elas entram com itens: [] (portfólio real -> cliente monta sob medida ou Gestão cadastra ficha).
// 3) ZERO folhas de catálogo A4 em Decorações, ZERO ocorrências de "Butterfly".
import fs from 'node:fs';
import path from 'node:path';
import {
  PRICING_INICIAL,
  FONTES_INICIAL,
  SUSTENTACAO_TABELAS,
  PRODUTOS_INICIAL,
  MODELOS_INICIAL,
} from '../src/catalogo_dados.js';

const csvDir = path.resolve('fotos_reais_catalogo/decoracoes');
const manifestPath = 'C:/Users/IZI/.gemini/antigravity-cli/brain/bc07911e-0be7-4db7-853d-c95bbcb49517/scratch/manifesto_acervo.json';

function parseCsv(file) {
  const full = path.join(csvDir, file);
  if (!fs.existsSync(full)) return [];
  const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/).filter(Boolean);
  const hdr = lines[0].split(';').map((s) => s.trim());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = [];
    let cur = '', inQ = false;
    for (const ch of lines[i]) {
      if (ch === '"') { inQ = !inQ; continue; }
      if (ch === ';' && !inQ) { cols.push(cur); cur = ''; continue; }
      cur += ch;
    }
    cols.push(cur);
    const obj = {};
    hdr.forEach((h, idx) => { obj[h] = cols[idx] ?? ''; });
    rows.push(obj);
  }
  return rows;
}

function normMarca(fabRaw) {
  const f = String(fabRaw || '').trim().toUpperCase();
  if (!f || f === 'NULL' || f === 'SEM_FAB' || f === 'CHINA' || f.includes('BUTTERFLY')) return 'Play Balão';
  if (f.includes('PIONEER') || f.includes('QUALATEX')) return 'Qualatex';
  if (f.includes('GRABO')) return 'Grabo';
  if (f.includes('FLEXMETAL')) return 'Flexmetal';
  if (f.includes('SEMPERTEX')) return 'Sempertex';
  if (f.includes('SÃO ROQUE') || f.includes('SAO ROQUE')) return 'São Roque';
  if (f.includes('ANAGRAM')) return 'Anagram';
  if (f.includes('CTI')) return 'CTI';
  if (f.includes('BELBAL')) return 'Belbal';
  if (f.includes('CELEBRATOON')) return 'Celebratoon';
  if (f.includes('KALISAN')) return 'Kalisan';
  if (f.includes('BETALLIC')) return 'Betallic';
  if (f.includes('NORTH STAR')) return 'North Star';
  if (f.includes('TUFTEX')) return 'Tuftex';
  if (f.includes('PEGUE E MONTE')) return 'Play Balão';
  if (f.includes('WHITE MARTINS')) return 'White Martins';
  return f.charAt(0) + f.slice(1).toLowerCase();
}

// 1) Carrega dados reais do Gestor (CSVs)
const cad = parseCsv('1. Cadastro dos produtos.csv');
const pre = new Map(parseCsv('2. Preços e custos.csv').map((r) => [r.itm_codigo.trim(), r]));
const cat = new Map(parseCsv('7. Categorias e variações.csv').map((r) => [r.itm_codigo.trim(), r]));

const gestorPorCod = new Map();
for (const r of cad) {
  const cod = r.itm_codigo.trim();
  const codSemZero = cod.replace(/^0+/, '');
  const info = {
    codigo: cod,
    descricao: r.itm_descricao.trim(),
    marca: normMarca(cat.get(cod)?.itm_fabricante),
    preco: Number(pre.get(cod)?.itm_preco || 0),
    custo: Number(pre.get(cod)?.itm_custo || 0),
  };
  gestorPorCod.set(cod, info);
  if (codSemZero) gestorPorCod.set(codSemZero, info);
}

// 2) Atualiza produtos existentes: ZERO Butterfly + marca real do Gestor + preço vazio real do Gestor
const produtosBase = PRODUTOS_INICIAL.filter((p) => !String(p.codigo).startsWith('REALP-')).map((p) => {
  const g = gestorPorCod.get(String(p.codigo).trim());
  let marca = p.marca || 'Play Balão';
  if (/butterfly/i.test(marca)) {
    marca = g?.marca || 'Play Balão';
  }
  const novo = { ...p, marca };
  if (g && g.preco > 0 && novo.preco_vazio_override == null) {
    novo.preco_vazio_override = Math.round(g.preco * 100) / 100;
  }
  return novo;
});

// 3) Lê manifesto das fotos reais processadas (V3)
const manifesto = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
const itensProdFoto = manifesto.filter((m) => m.tipo === 'produto');
const itensDecorFoto = manifesto.filter((m) => m.tipo === 'decoracao');

const codUsados = new Set(produtosBase.map((p) => String(p.codigo)));
function nomeLimpoArquivo(fname) {
  let b = path.basename(fname, path.extname(fname));
  b = b.replace(/^Cópia de\s+/i, '').replace(/\(\d+\)$/, '').trim();
  if (/^(\d{8}_\d{6}|WhatsApp|IMG[-_]|Design sem nome|MODELOS DE POST|image_\d+|[0-9a-f]{8}-[0-9a-f]{4}|[A-Za-z0-9]{5}$|\d+$)/i.test(b)) return '';
  return b.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function titleCase(s) {
  return s.split(' ').map((w) => w.length > 2 ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase()).join(' ');
}

// 4) Adiciona produtos novos com foto real na Vitrine (Kalisan, Celebratoon, Decorados Estampados, Boleiras, Descartáveis...)
const contProdPasta = {};
const novosProdutos = [];
for (const it of itensProdFoto) {
  const pasta = it.pasta || '';
  const nmArq = nomeLimpoArquivo(it.arquivo);
  contProdPasta[pasta] = (contProdPasta[pasta] || 0) + 1;
  const seq = contProdPasta[pasta];
  const cod = it.outName.replace(/\.jpg$/i, ''); // REALP-001..
  if (codUsados.has(cod)) continue;
  codUsados.add(cod);

  let categoria = 'acessorio';
  let marca = 'Play Balão';
  let linhaTipo = 'Especial';
  let nome = nmArq ? titleCase(nmArq) : '';
  let tema = 'Aniversário / Geral';
  let tamanho = '11"';
  let pricingCodigo = 'LATEX-11-LISO';
  let precoVazio = null;
  let precoAr = null;
  let precoGas = null;

  if (pasta.startsWith('KALISAN')) {
    categoria = 'latex_liso';
    marca = 'Kalisan';
    linhaTipo = 'Standard / Retro';
    tamanho = nmArq.toLowerCase().includes('260') ? '260' : '12"';
    nome = nmArq ? `Kalisan ${titleCase(nmArq)}` : `Balão Kalisan Sortido #${seq}`;
    pricingCodigo = tamanho === '260' ? 'LATEX-260-LISO' : 'LATEX-11-LISO';
    precoVazio = 49.90;
  } else if (pasta.startsWith('Celebratoon')) {
    categoria = 'metalizado';
    marca = 'Celebratoon';
    linhaTipo = 'Chrome / Foil 18"';
    tamanho = '18"';
    nome = nmArq ? `Celebratoon 18" ${titleCase(nmArq)}` : `Celebratoon Foil 18" #${seq}`;
    pricingCodigo = 'FOIL-18-20';
    precoVazio = 12.90;
  } else if (pasta.startsWith('DECORADOS BLACK FRIDAY') || /^l[aá]tex borboletas/i.test(it.arquivo)) {
    const sub = pasta.split('/')[1] || 'Borboletas';
    const temaMap = {
      'ANIMAIS': 'Safari / Animais',
      'ANIVERSÁRIO': 'Aniversário / Geral',
      'ASTRONAUTA': 'Espaço / Astronauta',
      'CASSINO': 'Cassino / Jogos',
      'DINOSSAURO': 'Dinossauros',
      'FUNDO DO MAR': 'Fundo do Mar',
      'HALLOWEEN': 'Halloween',
      'MÚSICA': 'Música / Dança',
      'NATAL': 'Natal',
      'NÚMEROS': 'Números / Idades',
      'PERSONAGENS': 'Personagens',
      'POLKA_CHEVRON': 'Poá / Chevron',
      'REVELAÇÃO_CHÁ DE BEBÊ': 'Bebê / Chá Revelação',
      'TROPICAL_JARDIM': 'Tropical / Jardim',
      'UNICÓRNIO': 'Unicórnio / Fantasia',
      'Borboletas': 'Jardim / Borboletas',
    };
    categoria = 'latex_estampado';
    marca = 'Play Balão';
    linhaTipo = 'Látex Estampado';
    tamanho = '11"';
    tema = temaMap[sub] || titleCase(sub);
    nome = /^l[aá]tex borboletas/i.test(it.arquivo) ? 'Balão Látex Estampado Borboletas' : `Balão Estampado ${tema} #${seq}`;
    pricingCodigo = 'LATEX-12-SILK';
    precoVazio = 2.50;
  } else if (pasta.startsWith('Pegue e monte/Boleiras')) {
    categoria = 'acessorio';
    marca = 'Play Balão';
    linhaTipo = 'Pegue e Monte · Boleira';
    tamanho = 'Padrão';
    tema = 'Pegue e Monte';
    nome = nmArq ? `Boleira ${titleCase(nmArq)}` : `Boleira Decorativa Pegue e Monte #${seq}`;
    pricingCodigo = null;
    precoVazio = 25.00;
    precoAr = 25.00;
  } else if (pasta.startsWith('DESCARTÁVEIS')) {
    categoria = 'acessorio';
    marca = 'Play Balão';
    linhaTipo = 'Descartáveis';
    tamanho = 'Pacote';
    tema = 'Mesa & Festa';
    nome = nmArq ? `Kit Descartáveis ${titleCase(nmArq)}` : `Descartáveis Festa #${seq}`;
    pricingCodigo = null;
    precoVazio = 18.90;
    precoAr = 18.90;
  } else if (pasta.startsWith('lança-confete')) {
    categoria = 'acessorio';
    marca = 'Play Balão';
    linhaTipo = 'Lança-Confete';
    tamanho = '30cm';
    tema = 'Aniversário / Geral';
    nome = 'Lança-Confete Profissional Play Balão';
    pricingCodigo = null;
    precoVazio = 19.90;
    precoAr = 19.90;
  } else if (pasta.startsWith('COR NOVA')) {
    categoria = 'latex_liso';
    marca = 'Play Balão';
    linhaTipo = 'Lançamento';
    tamanho = '11"';
    nome = 'Balão Látex 11" Verde Absinto (Cor Nova)';
    pricingCodigo = 'LATEX-11-LISO';
    precoVazio = 1.80;
  } else if (pasta.startsWith('GÁS QUALATEX')) {
    categoria = 'acessorio';
    marca = 'Qualatex';
    linhaTipo = 'Gás Hélio / Kit';
    tamanho = 'Kit';
    nome = `Kit Gás Hélio Qualatex Promocional #${seq}`;
    pricingCodigo = null;
    precoVazio = 189.00;
    precoGas = 189.00;
  }

  novosProdutos.push({
    codigo: cod,
    nome,
    categoria,
    marca,
    linha_tipo: linhaTipo,
    temas: [tema],
    cor: null,
    tamanho,
    pacote_qtd: null,
    pricing_codigo: pricingCodigo,
    preco_ar_override: precoAr,
    preco_gas_override: precoGas,
    preco_vazio_override: precoVazio,
    tempo_sustentacao: categoria === 'metalizado' ? '5 a 10 dias (hélio)' : categoria === 'latex_estampado' ? '12 a 18 horas (hélio)' : null,
    foto_url: it.url,
    esgotado: 0,
    obs: `Importado do acervo real (${pasta || 'FOTOS'})`,
  });
}

// 5) Metadados fiéis de pasta para o portfólio real (DEC-179+)
const PASTA_META = {
  '': { tema: 'Aniversário / Geral', cat: 'arranjo', lbl: 'Arranjo Especial Play Balão' },
  'Aniversário': { tema: 'Aniversário / Geral', cat: 'buque', lbl: 'Buquê de Aniversário' },
  'Aniversário/VARETA': { tema: 'Aniversário / Geral', cat: 'centro_mesa', lbl: 'Arranjo na Vareta · Aniversário' },
  'ANO NOVO': { tema: 'Ano Novo / Réveillon', cat: 'arranjo', lbl: 'Decoração Ano Novo / Réveillon' },
  'ARCOS _ COLUNAS _ DECORAÇÕES': { tema: 'Aniversário / Geral', cat: 'arco', lbl: 'Arco / Coluna de Balões' },
  'Arranjos de mesa': { tema: 'Aniversário / Geral', cat: 'centro_mesa', lbl: 'Arranjo de Mesa Personalizado' },
  'ASTRONAUTA_ESPAÇO': { tema: 'Espaço / Astronauta', cat: 'buque', lbl: 'Arranjo Astronauta / Espaço' },
  'Balão Presente': { tema: 'Presente / Surpresa', cat: 'escultura', lbl: 'Balão Presente Personalizado' },
  'BALEIA': { tema: 'Fundo do Mar', cat: 'arranjo', lbl: 'Decoração Fundo do Mar' },
  'BALÕES DISNEY': { tema: 'Disney / Personagens', cat: 'buque', lbl: 'Arranjo Balões Disney' },
  'BALÕES DISNEY/STITCH': { tema: 'Disney / Personagens', cat: 'arranjo', lbl: 'Arranjo Stitch Disney' },
  'BALÕES DISNEY/Tio Patinhas': { tema: 'Disney / Personagens', cat: 'arranjo', lbl: 'Arranjo Tio Patinhas' },
  'BALÕES DISNEY/Ursinho Pooh': { tema: 'Disney / Personagens', cat: 'arranjo', lbl: 'Arranjo Ursinho Pooh' },
  'Bebê_Maternidade': { tema: 'Bebê / Maternidade', cat: 'arranjo', lbl: 'Arranjo Bebê / Maternidade' },
  'CARNAVAL': { tema: 'Carnaval', cat: 'arranjo', lbl: 'Decoração Carnaval' },
  'COPA DO MUNDO': { tema: 'Copa do Mundo / Futebol', cat: 'arranjo', lbl: 'Decoração Copa do Mundo' },
  'DANÇA _ MÚSICA _ BAILARINA': { tema: 'Dança / Bailarina', cat: 'arranjo', lbl: 'Arranjo Dança / Bailarina' },
  'DECORAÇÃO CARRO': { tema: 'Decoração de Carro', cat: 'arco', lbl: 'Decoração de Carro / Concessionária' },
  'DECORAÇÃO EMMA': { tema: 'Aniversário / Geral', cat: 'painel', lbl: 'Decoração Completa Emma' },
  'DIA DAS MÃES': { tema: 'Dia das Mães', cat: 'arranjo', lbl: 'Arranjo Dia das Mães' },
  'DIA DAS MULHERES': { tema: 'Dia das Mulheres', cat: 'arranjo', lbl: 'Arranjo Dia das Mulheres' },
  'Dia de São Patricio': { tema: 'São Patrício', cat: 'arranjo', lbl: "Decoração St. Patrick's Day" },
  'DIA DOS NAMORADOS': { tema: 'Dia dos Namorados', cat: 'arranjo', lbl: 'Arranjo Dia dos Namorados' },
  'DIA DOS NAMORADOS/PLACA POLAROID': { tema: 'Dia dos Namorados', cat: 'escultura', lbl: 'Arranjo Placa Polaroid · Namorados' },
  'DIA DOS PAIS': { tema: 'Dia dos Pais', cat: 'arranjo', lbl: 'Arranjo Dia dos Pais' },
  'EMPRESARIAIS': { tema: 'Corporativo / Empresarial', cat: 'arco', lbl: 'Decoração Corporativa / Empresarial' },
  'ENFERMAGEM': { tema: 'Profissões / Saúde', cat: 'arranjo', lbl: 'Arranjo Enfermagem / Saúde' },
  'Esculturas': { tema: 'Escultura / Especial', cat: 'escultura', lbl: 'Escultura de Balões' },
  'Formatura': { tema: 'Formatura', cat: 'buque', lbl: 'Arranjo Formatura' },
  'GRATIDÃO': { tema: 'Gratidão / Agradecimento', cat: 'arranjo', lbl: 'Arranjo Gratidão' },
  'Halloween': { tema: 'Halloween', cat: 'arranjo', lbl: 'Decoração Halloween' },
  'MAXI BUQUÊ': { tema: 'Aniversário / Geral', cat: 'buque', lbl: 'Maxi Buquê com Número e Bubble' },
  'NATAL': { tema: 'Natal', cat: 'arranjo', lbl: 'Decoração de Natal' },
  'NOVEMBRO AZUL': { tema: 'Campanhas / Corporativo', cat: 'arco', lbl: 'Decoração Novembro Azul' },
  'OUTUBRO ROSA': { tema: 'Campanhas / Corporativo', cat: 'arco', lbl: 'Decoração Outubro Rosa' },
  'Páscoa': { tema: 'Páscoa', cat: 'arranjo', lbl: 'Arranjo de Páscoa' },
  'Pegue e monte': { tema: 'Pegue e Monte', cat: 'painel', lbl: 'Kit Pegue e Monte Play Balão' },
  'PERSONALIZADOS': { tema: 'Personalizados', cat: 'buque', lbl: 'Bubble / Bolha Personalizado' },
  'PETS - GATO_CACHORRO': { tema: 'Pets / Animais', cat: 'arranjo', lbl: 'Arranjo Pets (Gato / Cachorro)' },
  'Religiosos': { tema: 'Religioso / Batizado', cat: 'arranjo', lbl: 'Arranjo Religioso / Batizado' },
  'REVELAÇÃO': { tema: 'Chá Revelação', cat: 'caixa_revelacao', lbl: 'Balão / Kit Chá Revelação' },
  'SETEMBRO AMARELO': { tema: 'Campanhas / Corporativo', cat: 'arco', lbl: 'Decoração Setembro Amarelo' },
  'Star Wars': { tema: 'Star Wars / Geek', cat: 'buque', lbl: 'Arranjo Star Wars' },
  'TERRA': { tema: 'Corporativo / Temático', cat: 'arranjo', lbl: 'Arranjo Planeta Terra' },
  'Tropical': { tema: 'Tropical / Verão', cat: 'arco', lbl: 'Decoração Tropical' },
  'Unicórnio_Arco-Iris_Jardim': { tema: 'Contos de Fadas / Fantasia', cat: 'arranjo', lbl: 'Arranjo Unicórnio / Jardim' },
};

// Únicas 11 receitas do caderno que possuem foto studio gerada EXATAMENTE para aquela receita!
const STUDIO_FIXED = new Set([
  'DEC-001', 'DEC-002', 'DEC-003', 'DEC-004', 'DEC-005', 'DEC-006',
  'DEC-008', 'DEC-009', 'DEC-010', 'DEC-011', 'DEC-012',
]);

// Correções de temas incorretos que vieram da importação inicial do caderno
const TEMA_CORRIGIDO = {
  'DEC-018': 'Safari / Floresta',
  'DEC-050': 'Personagens / Games',
  'DEC-051': 'Personagens / Games',
  'DEC-052': 'Personagens / Games',
  'DEC-053': 'Personagens / Games',
  'DEC-072': 'Disney / Personagens',
  'DEC-120': 'Safari / Floresta',
  'DEC-134': 'Dinossauros',
};

function extrairPrecoNome(fname) {
  const m = String(fname || '').match(/R\$\s*(\d+(?:[.,]\d{1,2})?)/i);
  if (!m) return null;
  const v = parseFloat(m[1].replace(',', '.'));
  return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
}

// Receitas do caderno (DEC-001..DEC-178): SOMENTE as 11 studio têm foto_real;
// as demais ficam com foto_real: null (NUNCA foto chutada errada!) e mantêm sua composição real do caderno!
const modelosBase = MODELOS_INICIAL.filter((m) => Number(String(m.codigo).replace('DEC-', '')) <= 178).map((m) => ({
  ...m,
  tema: TEMA_CORRIGIDO[m.codigo] || m.tema,
  foto_real: STUDIO_FIXED.has(m.codigo) ? `/catalogo/decoracoes/${m.codigo}.jpg` : null,
}));

// 6) Cria entradas fiéis de portfólio real (DEC-179 em diante) para TODAS as fotos reais de FOTOS/
// SEM inventar composição/cores/quantidades falsas!
let nextDecNum = 179;
const contDecorPasta = {};
const novosModelos = [];
for (const f of itensDecorFoto) {
  const meta = PASTA_META[f.pasta] || { tema: titleCase(f.pasta || 'Aniversário / Geral'), cat: 'arranjo', lbl: `Arranjo ${titleCase(f.pasta || 'Play Balão')}` };
  contDecorPasta[f.pasta] = (contDecorPasta[f.pasta] || 0) + 1;
  const seq = contDecorPasta[f.pasta];
  const precoArq = extrairPrecoNome(f.arquivo);
  const nmArq = nomeLimpoArquivo(f.arquivo).replace(/R\$\s*\d+(?:[.,]\d{1,2})?/i, '').trim();

  const codigo = `DEC-${String(nextDecNum++).padStart(3, '0')}`;
  const nome = nmArq.length >= 3
    ? `${meta.lbl.split('·')[0].trim()} · ${titleCase(nmArq)}`
    : `${meta.lbl} #${seq}`;

  novosModelos.push({
    codigo,
    nome,
    categoria: meta.cat,
    tema: meta.tema,
    descricao: `Foto real do portfólio Play Balão (${f.pasta || 'Acervo Geral'}). Composição sob medida — selecione os balões e cores desejados em "Montar →" ou cadastre a ficha técnica em Editar.`,
    itens: [], // NUNCA inventar balões/cores/quantidades que não correspondem à foto!
    personalizacao_valor: 0,
    minutos_montagem: meta.cat === 'arco' ? 90 : meta.cat === 'painel' ? 60 : 25,
    preco_modo: precoArq ? 'tabela' : 'composicao',
    preco_tabela: precoArq || null,
    foto_real: f.url,
    esgotado: 0,
    pagina_caderno: null,
    obs: `Portfólio real Play Balão (${f.rel})`,
  });
}

const todosProdutos = [...produtosBase, ...novosProdutos];
const todosModelos = [...modelosBase, ...novosModelos];

// 7) Escreve src/catalogo_dados.js atualizado (ZERO Butterfly!)
const outDados = `// Gerado automaticamente do acervo oficial Play Balão (Catálogos + CSVs Gestor + Portfólio Real)
// Total: ${PRICING_INICIAL.length} linhas de pricing | ${FONTES_INICIAL.length} fontes | ${todosProdutos.length} produtos | ${todosModelos.length} decorações

export const PRICING_INICIAL = ${JSON.stringify(PRICING_INICIAL)};

export const FONTES_INICIAL = ${JSON.stringify(FONTES_INICIAL)};

export const SUSTENTACAO_TABELAS = ${JSON.stringify(SUSTENTACAO_TABELAS)};

export const PRODUTOS_INICIAL = ${JSON.stringify(todosProdutos)};

export const MODELOS_INICIAL = ${JSON.stringify(todosModelos)};
`;
fs.writeFileSync(path.resolve('src/catalogo_dados.js'), outDados, 'utf8');

// 8) Atualiza mapa FOTOS_DECOR_STUDIO em src/catalogo.js apenas para modelos que realmente possuem foto_real
const mapFotos = {};
for (const m of todosModelos) {
  if (m.foto_real) mapFotos[m.codigo] = m.foto_real;
}
const catJsPath = path.resolve('src/catalogo.js');
let catJs = fs.readFileSync(catJsPath, 'utf8');
const novoMapaStr = `const FOTOS_DECOR_STUDIO = ${JSON.stringify(mapFotos)};`;
catJs = catJs.replace(/const FOTOS_DECOR_STUDIO = [\s\S]*?;\n/, `${novoMapaStr}\n`);
fs.writeFileSync(catJsPath, catJs, 'utf8');

const comFotoMod = todosModelos.filter((m) => m.foto_real).length;
const bfRestante = (outDados.match(/butterfly/gi) || []).length;
console.log({
  produtosTotal: todosProdutos.length,
  produtosNovosAdicionados: novosProdutos.length,
  modelosTotal: todosModelos.length,
  modelosStudioComReceitaEFoto: 11,
  modelosPortfolioRealComFoto: novosModelos.length,
  modelosCadernoSemFotoAinda: todosModelos.length - comFotoMod,
  ocorrenciasButterflyRestantes: bfRestante,
});
