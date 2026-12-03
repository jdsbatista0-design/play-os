// Peças usadas por vários módulos: tamanhos, busca de cilindro, eventos e situação de cada cilindro.
import { Erro } from './util.js';
import { agoraBR, hojeBR, m3DaPressao, nivelGas, pctGas, situacaoTeste, num, round3 } from './regras.js';

export async function tipos(env, { todos = true } = {}) {
  const r = await env.DB.prepare(`SELECT codigo, nome, m3, ordem, COALESCE(pressao_cheio, 200) pressao_cheio, COALESCE(ativo, 1) ativo
    FROM cilindro_tipos ${todos ? '' : 'WHERE COALESCE(ativo,1) = 1'} ORDER BY ordem, codigo`).all();
  return r.results;
}
export function mapaTipos(lista) {
  return Object.fromEntries(lista.map((t) => [t.codigo, t]));
}

// Aceita o código (PB-0001), o número gravado de fábrica ou o link da etiqueta (…/c/PB-0001).
export function normalizarCodigo(v) {
  let s = String(v ?? '').trim();
  const m = s.match(/\/c\/([A-Za-z0-9._-]+)\s*$/);
  if (m) s = m[1];
  return s.toUpperCase();
}

export async function acharCilindro(env, codigo, { obrigatorio = true } = {}) {
  const s = normalizarCodigo(codigo);
  if (!s) { if (obrigatorio) throw new Erro(400, 'Informe o código do cilindro.'); return null; }
  const r = await env.DB.prepare(`SELECT f.*, t.nome tipo_nome, t.m3 tipo_m3, COALESCE(t.pressao_cheio, 200) pressao_cheio
    FROM frota f LEFT JOIN cilindro_tipos t ON t.codigo = f.tipo
    WHERE upper(f.codigo) = ? OR upper(trim(COALESCE(f.numero_gravado, ''))) = ?
    ORDER BY CASE WHEN upper(f.codigo) = ? THEN 0 ELSE 1 END LIMIT 2`).bind(s, s, s).all();
  if (!r.results.length) { if (obrigatorio) throw new Erro(404, `Cilindro "${s}" não encontrado.`); return null; }
  if (r.results.length > 1 && String(r.results[0].codigo).toUpperCase() !== s) {
    throw new Erro(409, `O número ${s} está gravado em mais de um cilindro (${r.results.map((x) => x.codigo).join(', ')}). Use o código da etiqueta.`);
  }
  return r.results[0];
}

export function stmtEvento(env, ev) {
  return env.DB.prepare(`INSERT INTO eventos (cilindro_id, tipo, onde_antes, onde_depois, pressao_antes, pressao_depois, m3_antes, m3_depois,
      saida_id, envase_id, recebimento_id, remessa_id, cliente_id, usuario_id, obs, em)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    ev.cilindro_id, ev.tipo, ev.onde_antes ?? null, ev.onde_depois ?? null,
    ev.pressao_antes ?? null, ev.pressao_depois ?? null, ev.m3_antes ?? null, ev.m3_depois ?? null,
    ev.saida_id ?? null, ev.envase_id ?? null, ev.recebimento_id ?? null, ev.remessa_id ?? null,
    ev.cliente_id ?? null, ev.usuario_id ?? null, ev.obs ?? null, ev.em || agoraBR(),
  );
}

export function medir(cil, pressao) {
  return m3DaPressao(pressao, cil.tipo_m3 ?? cil.m3, cil.pressao_cheio);
}

// Situação de um cilindro para a tela.
export function situacaoCilindro(c, avisoTeste = 90, hoje = hojeBR()) {
  const cap = num(c.tipo_m3 ?? c.m3);
  const nivel = nivelGas(c.gas_m3, cap);
  const teste = situacaoTeste(c.validade_teste, hoje, avisoTeste);
  let rotulo;
  let cor;
  if (c.onde === 'conferir') { rotulo = 'A conferir'; cor = 'cinza'; }
  else if (c.onde === 'cliente') { rotulo = 'Com cliente'; cor = 'azul'; }
  else if (c.onde === 'fornecedor') { rotulo = 'No fornecedor'; cor = 'roxo'; }
  else if (c.onde === 'manutencao') { rotulo = 'Manutenção'; cor = 'laranja'; }
  else if (c.onde === 'fora') { rotulo = c.motivo_fora ? `Fora (${c.motivo_fora})` : 'Fora'; cor = 'cinza'; }
  else if (c.saida_id) { rotulo = 'Separado'; cor = 'azul'; }
  else if (teste === 'vencido') { rotulo = 'Teste vencido'; cor = 'vermelho'; }
  else if (nivel === 'cheio') { rotulo = 'Pronto (cheio)'; cor = 'verde'; }
  else if (nivel === 'parcial') { rotulo = 'Parcial'; cor = 'amarelo'; }
  else { rotulo = 'Vazio'; cor = 'cinza'; }
  return { nivel, pct: pctGas(c.gas_m3, cap), teste, rotulo, cor };
}

export function enriquecer(c, avisoTeste = 90, hoje = hojeBR()) {
  return { ...c, gas_m3: round3(num(c.gas_m3)), ...situacaoCilindro(c, avisoTeste, hoje) };
}

// Próximos códigos livres: PB-0460, PB-0461…
export async function proximosCodigos(env, prefixo, n) {
  const p = String(prefixo || 'PB').toUpperCase();
  const r = await env.DB.prepare(`SELECT codigo FROM frota WHERE codigo LIKE ?`).bind(`${p}-%`).all();
  let max = 0;
  for (const { codigo } of r.results) {
    const m = String(codigo).match(/-(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return Array.from({ length: n }, (_, i) => `${p}-${String(max + 1 + i).padStart(4, '0')}`);
}

// Variação do estoque de gás da Play causada por um evento (só conta gás da Play, dentro da Play).
export function deltaEstoque(ev, dono) {
  if (dono === 'cliente') return 0;
  const entrou = ev.onde_depois === 'play' ? num(ev.m3_depois) : 0;
  const saiu = ev.onde_antes === 'play' ? num(ev.m3_antes) : 0;
  return entrou - saiu;
}

// Busca vários cilindros numa ida só ao banco (o plano gratuito do D1 aceita 50 consultas por requisição).
// Devolve Map(código digitado normalizado → cilindro) e lança erro para o que não existir, se obrigatorio.
export async function acharVarios(env, codigos, { obrigatorio = true } = {}) {
  const lista = [...new Set(codigos.map(normalizarCodigo).filter(Boolean))];
  const mapa = new Map();
  if (!lista.length) return mapa;
  const stmts = [];
  for (let i = 0; i < lista.length; i += 40) {
    const parte = lista.slice(i, i + 40);
    const marcas = parte.map(() => '?').join(',');
    stmts.push(env.DB.prepare(`SELECT f.*, t.nome tipo_nome, t.m3 tipo_m3, COALESCE(t.pressao_cheio, 200) pressao_cheio
      FROM frota f LEFT JOIN cilindro_tipos t ON t.codigo = f.tipo
      WHERE upper(f.codigo) IN (${marcas}) OR upper(trim(COALESCE(f.numero_gravado, ''))) IN (${marcas})`).bind(...parte, ...parte));
  }
  const res = await env.DB.batch(stmts);
  const linhas = res.flatMap((r) => r.results);
  for (const cod of lista) {
    let c = linhas.find((x) => String(x.codigo).toUpperCase() === cod);
    if (!c) {
      const porNumero = linhas.filter((x) => String(x.numero_gravado || '').trim().toUpperCase() === cod);
      if (porNumero.length > 1) throw new Erro(409, `O número ${cod} está gravado em mais de um cilindro (${porNumero.map((x) => x.codigo).join(', ')}). Use o código da etiqueta.`);
      c = porNumero[0];
    }
    if (c) mapa.set(cod, c);
    else if (obrigatorio) throw new Erro(404, `Cilindro "${cod}" não encontrado.`);
  }
  return mapa;
}
