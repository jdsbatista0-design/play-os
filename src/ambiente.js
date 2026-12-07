// Seleção segura de banco por host:
// - Previews do Workers Builds (<algo>-play-os.<conta>.workers.dev) usam exclusivamente env.DB_DEMO
//   (e retornam HTTP 503 se DB_DEMO não estiver vinculado — nunca gravam em produção).
// - Produção (play-os.<conta>.workers.dev), domínio próprio e localhost usam env.DB.
import { Erro } from './util.js';

export function ehHostPreview(hostname) {
  const h = String(hostname || '').toLowerCase().trim();
  // Preview do Workers Builds: "<branch-ou-hash>-play-os.<subdominio>.workers.dev"
  return /^[a-z0-9-]+-play-os\.[a-z0-9-]+\.workers\.dev$/.test(h);
}

export function escolherAmbiente(req, env) {
  let hostname = '';
  try {
    hostname = new URL(req.url).hostname;
  } catch {
    hostname = '';
  }
  if (ehHostPreview(hostname)) {
    if (!env?.DB_DEMO) {
      throw new Erro(503, 'Ambiente de pré-visualização sem banco DB_DEMO configurado (produção protegida).');
    }
    return { ...env, DB: env.DB_DEMO, _ambiente: 'preview' };
  }
  return { ...env, _ambiente: 'producao' };
}
