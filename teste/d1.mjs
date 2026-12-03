// D1 de mentira sobre SQLite real (node:sqlite), com o batch atômico como no D1
// e contador de consultas para provar que cada requisição fica abaixo de 50 (plano gratuito).
import { DatabaseSync } from 'node:sqlite';

export function criarD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  let consultas = 0;
  const executar = (sql, params) => {
    const st = sqlite.prepare(sql);
    if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql) && !/^\s*WITH[\s\S]*\b(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
      return { results: st.all(...params), meta: { changes: 0 } };
    }
    const info = st.run(...params);
    return { results: [], meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
  };
  function stmt(sql, params = []) {
    return {
      sql, params,
      bind(...a) { return stmt(sql, a.map((x) => (x === undefined ? null : typeof x === 'boolean' ? Number(x) : x))); },
      async first(col) { consultas++; const r = sqlite.prepare(sql).get(...params); if (!r) return null; return col ? r[col] : { ...r }; },
      async all() { consultas++; return { results: sqlite.prepare(sql).all(...params).map((r) => ({ ...r })) }; },
      async run() { consultas++; return executar(sql, params); },
    };
  }
  return {
    sqlite,
    prepare(sql) { return stmt(sql); },
    async batch(lista) {
      consultas++;
      sqlite.exec('BEGIN');
      try {
        const out = lista.map((s) => executar(s.sql, s.params));
        sqlite.exec('COMMIT');
        return out.map((r) => ({ ...r, results: r.results.map((x) => ({ ...x })) }));
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
    get consultas() { return consultas; },
    zerar() { consultas = 0; },
  };
}
