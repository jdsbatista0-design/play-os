// Ajustes da gestão: regras do prazo, termo, tamanhos de cilindro e pessoas.
import { Erro, params, limparCacheParams, limpo } from './util.js';
import { exigir, stmtAuditoria } from './acesso.js';
import { num, round3, agoraBR, m3DaPressao } from './regras.js';
import { tipos } from './comum.js';

// Só estas chaves podem ser vistas e alteradas pela tela.
const CHAVES = {
  dias_livres: { tipo: 'inteiro', min: 0, max: 60 },
  diaria: { tipo: 'numero', min: 0, max: 10000 },
  fim_de_semana_segunda: { tipo: 'simnao' },
  renovacoes_operador: { tipo: 'inteiro', min: 0, max: 20 },
  dias_perda: { tipo: 'inteiro', min: 1, max: 365 },
  indenizacao: { tipo: 'numero', min: 0, max: 100000 },
  aviso_teste_dias: { tipo: 'inteiro', min: 0, max: 365 },
  prefixo_cilindro: { tipo: 'texto', max: 6 },
  gas_minimo_m3: { tipo: 'numero', min: 0, max: 100000 },
  pix_chave: { tipo: 'texto', max: 120 },
  whatsapp_loja: { tipo: 'texto', max: 30 },
  fornecedores: { tipo: 'texto', max: 500 },
  termo_texto: { tipo: 'texto', max: 20000 },
};

export async function lerParametros(env, u) {
  exigir(u, 'ver');
  const p = await params(env);
  return Object.fromEntries(Object.keys(CHAVES).map((k) => [k, p[k] ?? '']));
}

export async function salvarParametros(env, u, b) {
  exigir(u, 'ajustes');
  const stmts = [];
  for (const [k, def] of Object.entries(CHAVES)) {
    if (b[k] === undefined) continue;
    let v = b[k];
    if (def.tipo === 'inteiro' || def.tipo === 'numero') {
      const n = def.tipo === 'inteiro' ? Math.floor(num(v)) : num(v);
      if (String(v).trim() === '' || n < def.min || n > def.max) throw new Erro(400, `Valor inválido em "${k}" (de ${def.min} a ${def.max}).`);
      v = String(n);
    } else if (def.tipo === 'simnao') {
      v = v === true || v === 'sim' ? 'sim' : 'nao';
    } else {
      v = String(v ?? '').slice(0, def.max);
      if (k === 'prefixo_cilindro') { v = v.toUpperCase().replace(/[^A-Z0-9]/g, ''); if (!v) throw new Erro(400, 'Prefixo inválido.'); }
      if (k === 'termo_texto' && v.trim().length < 50) throw new Erro(400, 'O texto do termo está curto demais.');
    }
    stmts.push(env.DB.prepare('INSERT OR REPLACE INTO parametros (chave, valor) VALUES (?, ?)').bind(k, v));
  }
  if (!stmts.length) return { ok: true };
  stmts.push(stmtAuditoria(env, u.id, 'parametros', null, Object.keys(b).join(', ')));
  await env.DB.batch(stmts);
  limparCacheParams();
  return { ok: true };
}

export async function listarTipos(env, u) {
  exigir(u, 'ver');
  return tipos(env);
}

export async function salvarTipo(env, u, b) {
  exigir(u, 'ajustes');
  const codigo = String(b.codigo || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!codigo || codigo.length > 8) throw new Erro(400, 'Código do tamanho inválido (até 8 letras/números).');
  const nome = limpo(b.nome, 40) || codigo;
  const m3 = num(b.m3);
  if (m3 <= 0 || m3 > 100) throw new Erro(400, 'Informe os m³ de gás do cilindro cheio.');
  const pc = num(b.pressao_cheio);
  if (pc < 10 || pc > 400) throw new Erro(400, 'Informe a pressão do cilindro cheio (bar).');
  const ativo = b.ativo === false || b.ativo === 0 ? 0 : 1;
  const atual = await env.DB.prepare('SELECT codigo FROM cilindro_tipos WHERE codigo = ?').bind(codigo).first();
  if (atual) {
    await env.DB.batch([
      env.DB.prepare('UPDATE cilindro_tipos SET nome = ?, m3 = ?, pressao_cheio = ?, ativo = ? WHERE codigo = ?').bind(nome, m3, pc, ativo, codigo),
      stmtAuditoria(env, u.id, 'tamanho_alterado', codigo, `${m3} m³ a ${pc} bar`),
    ]);
    await recalcular(env, codigo, m3, pc);
  } else {
    const ordem = num(await env.DB.prepare('SELECT COALESCE(max(ordem), 0) + 1 o FROM cilindro_tipos').first('o'));
    await env.DB.batch([
      env.DB.prepare('INSERT INTO cilindro_tipos (codigo, nome, m3, ordem, pressao_cheio, ativo) VALUES (?,?,?,?,?,?)').bind(codigo, nome, m3, ordem, pc, ativo),
      stmtAuditoria(env, u.id, 'tamanho_criado', codigo, `${m3} m³ a ${pc} bar`),
    ]);
  }
  return { codigo };
}

// Recalcula o gás dos cilindros desse tamanho a partir da última pressão lida (com evento, para o balanço fechar).
async function recalcular(env, codigo, m3, pc) {
  const r = await env.DB.prepare(`SELECT id, pressao, gas_m3 FROM frota WHERE tipo = ? AND pressao IS NOT NULL AND onde = 'play'`).bind(codigo).all();
  const agora = agoraBR();
  const stmts = [];
  for (const c of r.results) {
    const novo = m3DaPressao(c.pressao, m3, pc);
    if (Math.abs(novo - num(c.gas_m3)) < 0.0005) continue;
    stmts.push(env.DB.prepare('UPDATE frota SET gas_m3 = ? WHERE id = ?').bind(novo, c.id));
    stmts.push(env.DB.prepare(`INSERT INTO eventos (cilindro_id, tipo, onde_antes, onde_depois, pressao_antes, pressao_depois, m3_antes, m3_depois, obs, em)
      VALUES (?, 'ajuste', 'play', 'play', ?, ?, ?, ?, 'tamanho reconfigurado na gestão', ?)`).bind(c.id, c.pressao, c.pressao, round3(num(c.gas_m3)), novo, agora));
  }
  for (let i = 0; i < stmts.length; i += 200) await env.DB.batch(stmts.slice(i, i + 200));
}
