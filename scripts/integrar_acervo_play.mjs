// Integra todo o acervo real (410+ fotos com Butterfly->Play Balão + 6.460 SKUs dos CSVs do Gestor)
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

function normStr(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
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

// 2) Atualiza todos os produtos existentes: ZERO Butterfly + marca real do Gestor + preço vazio real do Gestor!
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

// 3) Lê manifesto das fotos reais processadas
const manifesto = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
const itensProdFoto = manifesto.filter((m) => m.tipo === 'produto');
const itensDecorFoto = manifesto.filter((m) => m.tipo === 'decoracao');

const codUsados = new Set(produtosBase.map((p) => String(p.codigo)));
function nomeLimpoArquivo(fname) {
  let b = path.basename(fname, path.extname(fname));
  b = b.replace(/^Cópia de\s+/i, '').replace(/\(\d+\)$/, '').trim();
  if (/^(\d{8}_\d{6}|WhatsApp|IMG[-_]|Design sem nome|[0-9a-f]{8}-[0-9a-f]{4}|[A-Za-z0-9]{5}$)/i.test(b)) return '';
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
  } else if (pasta.startsWith('DECORADOS BLACK FRIDAY')) {
    const sub = pasta.split('/')[1] || 'Sortido';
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
    };
    categoria = 'latex_estampado';
    marca = 'Play Balão';
    linhaTipo = 'Látex Estampado';
    tamanho = '11"';
    tema = temaMap[sub] || titleCase(sub);
    nome = `Balão Estampado ${tema} #${seq}`;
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
    obs: `Importado do acervo real (${pasta})`,
  });
}

// 5) Organiza e classifica TODAS as fotos reais de Decorações & Arranjos!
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
  'Dia de São Patricio': { tema: 'São Patrício', cat: 'arranjo', lbl: 'Decoração St. Patrick\'s Day' },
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

// Preserva as 11 fotos estúdio já geradas (DEC-001..DEC-006, DEC-008..DEC-012)
const STUDIO_FIXED = new Set([
  'DEC-001', 'DEC-002', 'DEC-003', 'DEC-004', 'DEC-005', 'DEC-006',
  'DEC-008', 'DEC-009', 'DEC-010', 'DEC-011', 'DEC-012',
]);

// Extrai preço explícito do nome do arquivo (ex: "R$214,00.jpg" -> 214)
function extrairPrecoNome(fname) {
  const m = String(fname || '').match(/R\$\s*(\d+(?:[.,]\d{1,2})?)/i);
  if (!m) return null;
  const v = parseFloat(m[1].replace(',', '.'));
  return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
}

// Agrupa fotos reais por tema/kw para casar com as receitas existentes DEC-007, DEC-013..DEC-178
const fotosDisponiveisDecor = itensDecorFoto.map((x, idx) => ({ ...x, _idx: idx, usada: false }));
function buscarFotoTemaParaModelo(m) {
  const hay = normStr(`${m.nome} ${m.tema} ${m.categoria} ${m.descricao}`);
  const regras = [
    [/pascoa|coelho|ovos/, (p) => normStr(p.pasta).includes('pascoa')],
    [/natal|papai noel|rena|arvore|christmas/, (p) => normStr(p.pasta).includes('natal')],
    [/ano novo|reveillon|202\d/, (p) => normStr(p.pasta).includes('ano novo')],
    [/mae|mothers|mom/, (p) => normStr(p.pasta).includes('maes')],
    [/namorad|love|coracao|romantic|polaroid/, (p) => normStr(p.pasta).includes('namorados')],
    [/revelacao|menino ou menina/, (p) => normStr(p.pasta).includes('revelacao')],
    [/bebe|maternidade|cha de bebe|baby|nuvem/, (p) => normStr(p.pasta).includes('bebe')],
    [/astronauta|espaco|planeta|foguete/, (p) => normStr(p.pasta).includes('astronauta')],
    [/fundo do mar|baleia|sereia|tubarao|peixe|mar/, (p) => normStr(p.pasta).includes('baleia')],
    [/unicornio|arco-iris|arco iris|jardim|borboleta|fada/, (p) => normStr(p.pasta).includes('unicornio') || normStr(p.arquivo).includes('borboleta')],
    [/formatura|abc|capelo/, (p) => normStr(p.pasta).includes('formatura')],
    [/halloween|abobora|bruxa|fantasma/, (p) => normStr(p.pasta).includes('halloween')],
    [/carnaval/, (p) => normStr(p.pasta).includes('carnaval')],
    [/disney|mickey|minnie|stitch|pooh|patinhas|princesa/, (p) => normStr(p.pasta).includes('disney')],
    [/star wars|darth|vader/, (p) => normStr(p.pasta).includes('star wars')],
    [/batizado|religios|anjinho|comunhao|terco/, (p) => normStr(p.pasta).includes('religiosos')],
    [/pet|cachorro|gato|patrulha/, (p) => normStr(p.pasta).includes('pets')],
    [/tropical|verao|flamingo|abacaxi/, (p) => normStr(p.pasta).includes('tropical')],
    [/presente|caixa/, (p) => normStr(p.pasta).includes('balao presente')],
    [/mesa|vareta|centro/, (p) => normStr(p.pasta).includes('arranjos de mesa') || normStr(p.pasta).includes('vareta')],
    [/arco|coluna|guirlanda|painel/, (p) => normStr(p.pasta).includes('arcos') || normStr(p.pasta).includes('empresariais') || normStr(p.pasta).includes('pegue e monte')],
    [/escultura|lapis/, (p) => normStr(p.pasta).includes('esculturas')],
    [/buque|numero|idade|bubble|bolha|personaliz/, (p) => normStr(p.pasta).includes('maxi buque') || normStr(p.pasta).includes('personalizados') || normStr(p.pasta) === 'aniversario'],
  ];
  for (const [rx, pred] of regras) {
    if (rx.test(hay)) {
      const f = fotosDisponiveisDecor.find((x) => !x.usada && !extrairPrecoNome(x.arquivo) && pred(x));
      if (f) { f.usada = true; return f.url; }
    }
  }
  // Fallback: pega uma foto real ainda não usada da pasta Aniversário ou Personalizados
  const fb = fotosDisponiveisDecor.find((x) => !x.usada && !extrairPrecoNome(x.arquivo) && ['Aniversário', 'PERSONALIZADOS', 'Arranjos de mesa', 'MAXI BUQUÊ'].includes(x.pasta));
  if (fb) { fb.usada = true; return fb.url; }
  return null;
}

const modelosBase = MODELOS_INICIAL.filter((m) => Number(String(m.codigo).replace('DEC-', '')) <= 178).map((m) => {
  if (STUDIO_FIXED.has(m.codigo)) {
    return { ...m, foto_real: `/catalogo/decoracoes/${m.codigo}.jpg` };
  }
  const ft = buscarFotoTemaParaModelo(m);
  return { ...m, foto_real: ft || m.foto_real || null };
});

// 6) Cria NOVAS decorações oficiais (DEC-179 em diante) para TODAS as fotos reais que sobraram (o que faltava no catálogo!)
let nextDecNum = 179;
const contDecorPasta = {};
const receitaPadraoPorCat = (cat) => {
  if (cat === 'arco') return [
    { qtd: 3, item: 'Metros de arco orgânico desconstruído', modo: 'ar', pricing_codigo: 'ARCO-ORG-M-IMP' },
    { qtd: 1, item: 'Estrutura e acabamento profissional', modo: 'ar', pricing_codigo: 'BASE-11-LISO' },
  ];
  if (cat === 'painel') return [
    { qtd: 2, item: 'Metros de guirlanda orgânica p/ painel', modo: 'ar', pricing_codigo: 'ARCO-ORG-M-IMP' },
    { qtd: 2, item: 'Balões Bolha 10" transparentes', modo: 'ar', pricing_codigo: 'BOLHA-10' },
  ];
  if (cat === 'buque') return [
    { qtd: 1, item: 'Deco Bubble 24" personalizado', modo: 'gas', pricing_codigo: 'BUB-24-DECO' },
    { qtd: 5, item: 'Balões Látex 11" Chrome / Lisos c/ Gás Hélio', modo: 'gas', pricing_codigo: 'LATEX-11-REFLEX' },
    { qtd: 1, item: 'Base decorativa com peso e fitilhos', modo: 'ar', pricing_codigo: 'BASE-05-LISO' },
  ];
  if (cat === 'centro_mesa') return [
    { qtd: 1, item: 'Balão Metalizado 18" / Bolha Personalizada', modo: 'ar', pricing_codigo: 'FOIL-18-20' },
    { qtd: 1, item: 'Base de mesa látex 5" com vareta', modo: 'ar', pricing_codigo: 'BASE-05-LISO' },
  ];
  if (cat === 'caixa_revelacao') return [
    { qtd: 1, item: 'Balão Gigante 36" / Caixa Revelação c/ Gás', modo: 'gas', pricing_codigo: 'LATEX-36-LISO' },
    { qtd: 1, item: 'Personalização em vinil recortado', modo: 'ar', pricing_codigo: 'PERS-36-70' },
  ];
  if (cat === 'escultura') return [
    { qtd: 1, item: 'Escultura / Balão Presente montado', modo: 'ar', pricing_codigo: 'BUB-24-DECO' },
    { qtd: 1, item: 'Base estruturada de látex 5"', modo: 'ar', pricing_codigo: 'BASE-05-LISO' },
  ];
  return [
    { qtd: 1, item: 'Balão principal Metalizado / Bubble', modo: 'gas', pricing_codigo: 'FOIL-18-20' },
    { qtd: 4, item: 'Balões Látex 11" complementares', modo: 'gas', pricing_codigo: 'LATEX-11-LISO' },
    { qtd: 1, item: 'Base de balões 5" com acabamento', modo: 'ar', pricing_codigo: 'BASE-05-LISO' },
  ];
};

const novosModelos = [];
for (const f of fotosDisponiveisDecor) {
  if (f.usada) continue;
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
    descricao: `Foto real do portfólio Play Balão (${f.pasta || 'Acervo Geral'}). Personalizável em cores, número e frase conforme estoque.`,
    itens: receitaPadraoPorCat(meta.cat),
    personalizacao_valor: meta.cat === 'buque' || f.pasta === 'PERSONALIZADOS' ? 31.10 : 0,
    minutos_montagem: meta.cat === 'arco' ? 90 : meta.cat === 'painel' ? 60 : 25,
    preco_modo: precoArq ? 'tabela' : 'composicao',
    preco_tabela: precoArq || null,
    foto_real: f.url,
    esgotado: 0,
    pagina_caderno: null,
    obs: `Acervo real Play Balão (${f.rel})`,
  });
}

const todosProdutos = [...produtosBase, ...novosProdutos];
const todosModelos = [...modelosBase, ...novosModelos];

// 7) Escreve src/catalogo_dados.js atualizado (0 ocorrências de Butterfly!)
const outDados = `// Gerado automaticamente do acervo oficial Play Balão (Catálogos + CSVs Gestor + Portfólio Real)
// Total: ${PRICING_INICIAL.length} linhas de pricing | ${FONTES_INICIAL.length} fontes | ${todosProdutos.length} produtos | ${todosModelos.length} decorações

export const PRICING_INICIAL = ${JSON.stringify(PRICING_INICIAL)};

export const FONTES_INICIAL = ${JSON.stringify(FONTES_INICIAL)};

export const SUSTENTACAO_TABELAS = ${JSON.stringify(SUSTENTACAO_TABELAS)};

export const PRODUTOS_INICIAL = ${JSON.stringify(todosProdutos)};

export const MODELOS_INICIAL = ${JSON.stringify(todosModelos)};
`;
fs.writeFileSync(path.resolve('src/catalogo_dados.js'), outDados, 'utf8');

// 8) Atualiza mapa FOTOS_DECOR_STUDIO em src/catalogo.js para todos os modelos com foto_real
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
  modelosNovosAdicionados: novosModelos.length,
  modelosComFotoReal: comFotoMod,
  modelosSemFotoAinda: todosModelos.length - comFotoMod,
  ocorrenciasButterflyRestantes: bfRestante,
});
