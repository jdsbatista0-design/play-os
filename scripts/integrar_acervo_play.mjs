// Integra o acervo real auditado 1-a-1 (ZERO Butterfly, ZERO fachada antiga, ZERO composição quebrada)
// dentro de src/catalogo_dados.js e sincroniza FOTOS_DECOR_STUDIO em src/catalogo.js.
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

// Fotos banidas na auditoria visual 1-a-1 das 291 imagens:
// - Fachada/TV/cubo/uniforme Butterfly Festas
// - Pessoas segurando tiara ou sabre de luz
// - Qualquer selinho Butterfly remanescente ou borrão de inpainting
// - Duplicatas visuais ou fotos sem decoração visível
const FOTOS_DECOR_BANIDAS = new Set([
  'REALD-015.jpg', 'REALD-023.jpg', 'REALD-032.jpg', 'REALD-046.jpg', 'REALD-047.jpg',
  'REALD-056.jpg', 'REALD-070.jpg', 'REALD-084.jpg', 'REALD-087.jpg', 'REALD-096.jpg',
  'REALD-106.jpg', 'REALD-112.jpg', 'REALD-114.jpg', 'REALD-115.jpg', 'REALD-122.jpg',
  'REALD-124.jpg', 'REALD-125.jpg', 'REALD-126.jpg', 'REALD-127.jpg', 'REALD-128.jpg',
  'REALD-129.jpg', 'REALD-134.jpg', 'REALD-139.jpg', 'REALD-150.jpg', 'REALD-153.jpg',
  'REALD-155.jpg', 'REALD-161.jpg', 'REALD-165.jpg', 'REALD-168.jpg', 'REALD-184.jpg',
  'REALD-197.jpg', 'REALD-210.jpg', 'REALD-211.jpg', 'REALD-227.jpg', 'REALD-230.jpg',
  'REALD-231.jpg', 'REALD-254.jpg', 'REALD-255.jpg', 'REALD-259.jpg', 'REALD-266.jpg',
  'REALD-285.jpg', 'REALD-288.jpg',
]);

// Remove fisicamente os arquivos banidos de public/catalogo/decoracoes/
const decorDir = path.resolve('public/catalogo/decoracoes');
let removidosDisco = 0;
for (const fn of FOTOS_DECOR_BANIDAS) {
  const fp = path.join(decorDir, fn);
  if (fs.existsSync(fp)) {
    fs.unlinkSync(fp);
    removidosDisco++;
  }
}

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

const produtosBase = PRODUTOS_INICIAL.filter((p) => !String(p.codigo).startsWith('REALP-')).map((p) => {
  const g = gestorPorCod.get(String(p.codigo).trim());
  let marca = p.marca || 'Play Balão';
  if (/butterfly/i.test(marca)) marca = g?.marca || 'Play Balão';
  const novo = { ...p, marca };
  if (g && g.preco > 0 && novo.preco_vazio_override == null) {
    novo.preco_vazio_override = Math.round(g.preco * 100) / 100;
  }
  return novo;
});

const manifesto = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
const itensProdFoto = manifesto.filter((m) => m.tipo === 'produto');
const itensDecorFoto = manifesto.filter((m) => m.tipo === 'decoracao' && !FOTOS_DECOR_BANIDAS.has(m.outName));

const codUsados = new Set(produtosBase.map((p) => String(p.codigo)));
function nomeLimpoArquivo(fname) {
  let b = path.basename(fname, path.extname(fname));
  b = b.replace(/^Cópia de\s+/i, '').replace(/\(\d+\)$/, '').replace(/butterfly\s*festas?/gi, '').replace(/butterfly/gi, '').trim();
  if (/^(\d{8}_\d{6}|WhatsApp|IMG[-_]|Design sem nome|MODELOS DE POST|image_\d+|[0-9a-f]{8}-[0-9a-f]{4}|[A-Za-z0-9]{5}$|\d+$)/i.test(b)) return '';
  return b.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function titleCase(s) {
  return s.split(' ').map((w) => w.length > 2 ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase()).join(' ');
}

const contProdPasta = {};
const novosProdutos = [];
for (const it of itensProdFoto) {
  const pasta = it.pasta || '';
  const nmArq = nomeLimpoArquivo(it.arquivo);
  contProdPasta[pasta] = (contProdPasta[pasta] || 0) + 1;
  const seq = contProdPasta[pasta];
  const cod = it.outName.replace(/\.jpg$/i, '');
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

// 11 modelos studio Play Balão (auditados visualmente 1 a 1 — foto, nome, categoria e descrição 100% alinhados!)
const STUDIO_OFICIAIS = [
  { codigo: 'DEC-001', nome: 'Painel Unicórnio Happy Birthday', categoria: 'painel', tema: 'Contos de Fadas / Fantasia', minutos: 60, desc: 'Painel com arco orgânico lilás/roxo (2,3 m), unicórnio metalizado (1,35 m) e letreiro Happy Birthday. Cores e frase personalizáveis.' },
  { codigo: 'DEC-002', nome: 'Arranjo de Mesa Doces · Happy Birthday', categoria: 'centro_mesa', tema: 'Aniversário / Geral', minutos: 25, desc: 'Arranjo de mesa (0,75 m) com base de balões e balão redondo Happy Birthday na vareta. Personalizável nas cores da festa.' },
  { codigo: 'DEC-003', nome: 'Arco Desconstruído com Número', categoria: 'arco', tema: 'Aniversário / Geral', minutos: 120, desc: 'Arco orgânico desconstruído (2,6 m) em tons verde sálvia, rosa e marsala com número metalizado (1,20 m). Cores e número sob escolha.' },
  { codigo: 'DEC-004', nome: 'Arranjo Dia das Mães · Bubble e Corações', categoria: 'arranjo', tema: 'Dia das Mães', minutos: 30, desc: 'Arranjo estruturado (1,90 m) com base de balões, Bubble personalizado "Feliz Dia das Mães" e 2 corações metalizados flutuantes.' },
  { codigo: 'DEC-005', nome: 'Buquê Flutuante 7 Corações Rose Gold', categoria: 'buque', tema: 'Romântico / Love', minutos: 20, desc: 'Buquê flutuante (1,30 m) com 7 corações metalizados rose gold cheios com gás hélio, laço de cetim e peso decorativo.' },
  { codigo: 'DEC-006', nome: 'Arranjo de Mesa Coração Floral · Happy Mothers Day', categoria: 'centro_mesa', tema: 'Dia das Mães', minutos: 25, desc: 'Arranjo de mesa (0,70 m) com coração metalizado rosa floral "Happy Mothers Day" sobre base de balões pêssego e branco.' },
  { codigo: 'DEC-008', nome: 'Arranjo Coração Rosa · Happy Mothers com Laço', categoria: 'arranjo', tema: 'Dia das Mães', minutos: 25, desc: 'Arranjo estruturado (0,80 m) com coração metalizado pink "Happy Mothers", laço rosa e base de balões vermelho, rosa e branco.' },
  { codigo: 'DEC-009', nome: 'Arranjo de Mesa Bolha · Feliz Dia das Mães', categoria: 'centro_mesa', tema: 'Dia das Mães', minutos: 25, desc: 'Arranjo de mesa (0,85 m) com bolha transparente recheada de balões rosa e frase "Feliz dia das Mães" sobre base rosa, branco e rose gold.' },
  { codigo: 'DEC-010', nome: 'Arranjo de Mesa Bubble · Love You Mom com Corações', categoria: 'centro_mesa', tema: 'Dia das Mães', minutos: 25, desc: 'Arranjo de mesa (0,90 m) com Bubble transparente "Love You MOM", laço, 2 corações metalizados (rosa e dourado) e base de balões.' },
  { codigo: 'DEC-011', nome: 'Painel Ripado Duplo com Guirlanda Orgânica', categoria: 'painel', tema: 'Aniversário / Geral', minutos: 90, desc: 'Painel ripado duplo em madeira (2,30 m) decorado com guirlanda orgânica de balões em verde sálvia, rosa antigo e creme.' },
  { codigo: 'DEC-012', nome: 'Kit Decoração de Páscoa · Coelhinho com 3 Cubos', categoria: 'arranjo', tema: 'Páscoa', minutos: 40, desc: 'Kit temático de Páscoa (1,45 m) com 3 cubos transparentes recheados de balões pastel e coelhinho metalizado com cenoura no topo.' },
].map((s) => ({
  codigo: s.codigo,
  nome: s.nome,
  categoria: s.categoria,
  tema: s.tema,
  descricao: s.desc,
  itens: [],
  personalizacao_valor: 0,
  minutos_montagem: s.minutos,
  preco_modo: 'composicao',
  preco_tabela: null,
  foto_real: `/catalogo/decoracoes/${s.codigo}.jpg`,
  esgotado: 0,
  pagina_caderno: null,
  obs: 'Catálogo estúdio oficial Play Balão',
}));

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
  'DECORAÇÃO EMMA': { tema: 'Aniversário / Geral', cat: 'painel', lbl: 'Decoração Completa com Painel' },
  'DIA DAS MÃES': { tema: 'Dia das Mães', cat: 'arranjo', lbl: 'Arranjo Dia das Mães' },
  'DIA DAS MULHERES': { tema: 'Dia das Mulheres', cat: 'arranjo', lbl: 'Arranjo Dia das Mulheres' },
  'Dia de São Patricio': { tema: 'São Patrício', cat: 'arranjo', lbl: 'Decoração St. Patricks Day' },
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

function extrairPrecoNome(fname) {
  const m = String(fname || '').match(/R\$\s*(\d+(?:[.,]\d{1,2})?)/i);
  if (!m) return null;
  const v = parseFloat(m[1].replace(',', '.'));
  return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
}

// Cria portfólio 100% fiel e auditado visualmente (DEC-013 em diante) — SEM composições quebradas!
let nextDecNum = 13;
const contDecorPasta = {};
const portfolioModelos = [];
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

  portfolioModelos.push({
    codigo,
    nome,
    categoria: meta.cat,
    tema: meta.tema,
    descricao: `Foto real do portfólio Play Balão (${meta.tema}). Personalizável em cores, número e frase — use "Montar Orçamento →" para escolher os balões reais do estoque.`,
    itens: [],
    personalizacao_valor: 0,
    minutos_montagem: meta.cat === 'arco' ? 90 : meta.cat === 'painel' ? 60 : 25,
    preco_modo: precoArq ? 'tabela' : 'composicao',
    preco_tabela: precoArq || null,
    foto_real: f.url,
    esgotado: 0,
    pagina_caderno: null,
    obs: `Portfólio real auditado Play Balão (${String(f.rel || '').replace(/butterfly/gi, 'play')})`,
  });
}

const todosProdutos = [...produtosBase, ...novosProdutos];
const todosModelos = [...STUDIO_OFICIAIS, ...portfolioModelos];

const outDados = `// Gerado automaticamente do acervo oficial auditado Play Balão (Catálogos + CSVs Gestor + Portfólio Real)
// Total: ${PRICING_INICIAL.length} linhas de pricing | ${FONTES_INICIAL.length} fontes | ${todosProdutos.length} produtos | ${todosModelos.length} decorações (100% com foto real auditada)

export const PRICING_INICIAL = ${JSON.stringify(PRICING_INICIAL)};

export const FONTES_INICIAL = ${JSON.stringify(FONTES_INICIAL)};

export const SUSTENTACAO_TABELAS = ${JSON.stringify(SUSTENTACAO_TABELAS)};

export const PRODUTOS_INICIAL = ${JSON.stringify(todosProdutos)};

export const MODELOS_INICIAL = ${JSON.stringify(todosModelos)};
`;
fs.writeFileSync(path.resolve('src/catalogo_dados.js'), outDados, 'utf8');

const mapFotos = {};
for (const m of todosModelos) {
  if (m.foto_real) mapFotos[m.codigo] = m.foto_real;
}
const catJsPath = path.resolve('src/catalogo.js');
let catJs = fs.readFileSync(catJsPath, 'utf8');
const novoMapaStr = `const FOTOS_DECOR_STUDIO = ${JSON.stringify(mapFotos)};`;
catJs = catJs.replace(/const FOTOS_DECOR_STUDIO = [\s\S]*?;\n/, `${novoMapaStr}\n`);
fs.writeFileSync(catJsPath, catJs, 'utf8');

console.log({
  produtosTotal: todosProdutos.length,
  decoracoesTotalAuditadas: todosModelos.length,
  studioOficiais: STUDIO_OFICIAIS.length,
  portfolioRealAuditado: portfolioModelos.length,
  fotosBanidasRemovidasDisco: removidosDisco,
});
