// Roda os testes num banco igual ao da produção (v37, copiado em 29/12/2026).
// O banco da produção nasceu de versões antigas do código e guarda regras (CHECK, NOT NULL, gatilhos) que o
// esquema do código não tem: o cadastro de cliente com CPF dava "Erro interno" só na produção.
// Com este arquivo carregado (npm run test:producao), todo banco ':memory:' dos testes nasce com o esquema da
// produção (teste/esquema_producao.sql) e o garantirEsquema roda por cima, como roda lá.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const sqlite = require('node:sqlite');
const DDL = fs.readFileSync(new URL('./esquema_producao.sql', import.meta.url), 'utf8');
const Original = sqlite.DatabaseSync;
sqlite.DatabaseSync = class extends Original {
  constructor(caminho, ...resto) {
    super(caminho, ...resto);
    if (caminho === ':memory:' || (process.env.DEMO_DB && String(caminho).endsWith(process.env.DEMO_DB.split('/').pop()) && !this.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get())) this.exec(DDL);
  }
};
syncBuiltinESMExports();
