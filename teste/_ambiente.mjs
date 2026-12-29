// Ambiente de teste compartilhado pelas suítes da reestruturação (29/12/2026).
// Banco SQLite em memória com o mesmo adaptador D1 usado nas outras suítes; em `npm run test:producao`
// o banco nasce com o esquema real da produção (teste/esquema_producao.sql).
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import { permissoesEfetivas } from '../src/acesso.js';

export function criarEnvMemoria(extra = {}) {
  const raw = new DatabaseSync(':memory:');
  const wrap = (sql, binds = []) => ({
    _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    _sql: sql,
    _binds: binds,
    bind(...args) { return wrap(sql, args); },
    async first(col) { const r = raw.prepare(sql).get(...binds); if (!r) return null; return col ? r[col] : r; },
    async all() { return { results: raw.prepare(sql).all(...binds) }; },
    async run() { const i = raw.prepare(sql).run(...binds); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; },
  });
  return {
    ...extra,
    _raw: raw,
    DB: {
      prepare(sql) { return wrap(sql, []); },
      // D1 executa o batch numa transação: se um comando falha, nada é gravado.
      // Executa tudo de forma síncrona, como o D1 (um batch não se intercala com outro).
      async batch(stmts) {
        raw.exec('BEGIN');
        try {
          const out = stmts.map((s) => {
            const st = raw.prepare(s._sql);
            if (s._isQuery) return { results: st.all(...s._binds) };
            const i = st.run(...s._binds);
            return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } };
          });
          raw.exec('COMMIT');
          return out;
        } catch (e) { raw.exec('ROLLBACK'); throw e; }
      },
    },
  };
}

export async function prepararEquipe(extraEnv = {}) {
  const env = criarEnvMemoria(extraEnv);
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  const equipe = [
    ['jow', 'Jow', 'gestao', 'gestao'],
    ['karen', 'Karen', 'operacao', 'vendas'],
    ['dani', 'Dani', 'operacao', 'vendas'],
    ['alvaro', 'Álvaro', 'operacao', 'estoque'],
    ['matheus', 'Matheus', 'operacao', 'personalizacao'],
    ['josue', 'Josué', 'operacao', 'montagem'],
    ['wagner', 'Wagner', 'operacao', 'motorista'],
    ['alzira', 'Alzira', 'operacao', 'coordenacao'],
    ['fin', 'Financeiro', 'operacao', 'financeiro'],
  ];
  const U = { env };
  for (const [chave, nome, perfil, funcao] of equipe) {
    const r = await env.DB.prepare(`INSERT INTO usuarios (nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (?,?,?,?,?,?,1)`)
      .bind(nome, `${chave}@play.test`, 'x', 'y', perfil, funcao).run();
    U[chave] = {
      id: r.meta.last_row_id, nome, email: `${chave}@play.test`, perfil, funcao, funcoes: [funcao],
      gestao: perfil === 'gestao', permissoes_efetivas: permissoesEfetivas(funcao, perfil, null),
    };
  }
  return U;
}

export const ENDERECO = { rua: 'Rua Teste', numero: '100', cep: '80000-000', bairro: 'Centro', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil' };

// Permite importar src/index.js no Node (o wrangler empacota .html/.txt como texto e .png como bytes).
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
let _hooks = false;
export async function importarWorker() {
  if (!_hooks) {
    registerHooks({
      load(url, context, nextLoad) {
        if (url.endsWith('.html') || url.endsWith('.txt')) {
          return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(fs.readFileSync(fileURLToPath(url), 'utf8'))};` };
        }
        if (url.endsWith('.png')) {
          const b64 = fs.readFileSync(fileURLToPath(url)).toString('base64');
          return { format: 'module', shortCircuit: true, source: `const b = Buffer.from(${JSON.stringify(b64)}, 'base64'); export default b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);` };
        }
        return nextLoad(url, context);
      },
    });
    _hooks = true;
  }
  return import('../src/index.js');
}
