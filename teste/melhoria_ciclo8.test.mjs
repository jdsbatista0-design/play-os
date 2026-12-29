import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { garantirEsquema } from '../src/esquema.js';
import * as Cil from '../src/cilindros.js';
import * as Cli from '../src/clientes_custodia.js';
import { Ctr } from './apoio/contrato.mjs';
import { Ops } from './apoio/contrato.mjs';
import * as Intel from '../src/inteligencia.js';
import * as OS from '../src/os.js';

function criarEnvMemoria() {
  const raw = new DatabaseSync(':memory:');
  const wrap = (sql, binds = []) => ({
    _isQuery: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql),
    bind(...args) { return wrap(sql, args); },
    async first(col) { const r = raw.prepare(sql).get(...binds); if (!r) return null; return col ? r[col] : r; },
    async all() { return { results: raw.prepare(sql).all(...binds) }; },
    async run() { const i = raw.prepare(sql).run(...binds); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; },
  });
  return {
    DB: {
      prepare(sql) { return wrap(sql, []); },
      async batch(stmts) { const out = []; for (const s of stmts) out.push(s._isQuery ? await s.all() : await s.run()); return out; },
    },
  };
}

test('Ciclo 8: foto comprovante na baixa da rota (salva, valida, não incha listagens e carrega sob demanda)', async () => {
  const env = criarEnvMemoria();
  await garantirEsquema(env);
  await env.DB.prepare(`UPDATE cilindro_tipos SET bar_cheio = 200`).run();
  await env.DB.prepare(`INSERT INTO usuarios (id, nome, email, senha_hash, sal, perfil, funcao, ativo) VALUES (1,'Gestor','g@play.test','x','y','gestao','gestao',1)`).run();
  const u = { id: 1, nome: 'Gestor', email: 'g@play.test', perfil: 'gestao', funcao: 'gestao', gestao: true, permissoes: ['*'] };

  const cli = await Cli.salvarClienteCustodia(env, u, null, {
    nome: 'Buffet Rota Foto', documento: '52998224725', whatsapp: '41999997777',
    rua: 'Av. Batel', numero: '1500', cep: '80420-090', bairro: 'Batel', cidade: 'Curitiba', estado: 'PR', pais: 'Brasil',
  });
  await Cil.criar(env, u, { codigo: 'PB-0001', tipo: 'T', condicao_op: 'cheio', motivo: 'Carga inicial' });
  const codCil = (await env.DB.prepare(`SELECT codigo FROM cilindros LIMIT 1`).first('codigo'));
  const ctr = await Ctr.criar(env, u, { tipo: 'cilindro', cliente_id: cli.id });
  await Ctr.aceitarPublico(env, ctr.contrato.token, { nome: 'Buffet Rota Foto', documento: '52998224725', aceito: true, aceite_entrega_tecnica: true }, '127.0.0.1');

  const parada = await Ops.criarParada(env, u, {
    tipo: 'entrega',
    cliente_id: cli.id,
    cilindro_entrega: codCil,
    pedido_gestor: 'PED-8001',
    data_programada: '2026-12-08',
  });

  // Rejeita foto inválida
  await assert.rejects(
    () => Ops.concluirParada(env, u, parada.id, { cilindro_entrega: codCil, pedido_gestor: 'PED-8001', foto_comprovante: 'javascript:alert(1)' }),
    /Foto comprovante inválida/i,
  );

  // Rejeita foto acima do limite
  const fotoGigante = 'data:image/jpeg;base64,' + 'A'.repeat(460000);
  await assert.rejects(
    () => Ops.concluirParada(env, u, parada.id, { cilindro_entrega: codCil, pedido_gestor: 'PED-8001', foto_comprovante: fotoGigante }),
    /muito grande/i,
  );

  // Aceita foto válida compactada
  const fotoOk = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
  const res = await Ops.concluirParada(env, u, parada.id, {
    cilindro_entrega: codCil,
    pedido_gestor: 'PED-8001',
    evidencia: 'Recebido por Portaria',
    foto_comprovante: fotoOk,
  });
  assert.equal(res.tem_foto_comprovante, true);

  // gestaoVista inclui campos de endereço para Maps/Waze e tem_foto_comprovante=1 SEM carregar o base64 na listagem
  const gv = await Intel.gestaoVista(env, u, new URLSearchParams());
  const pGv = gv.paradas.find((x) => x.id === parada.id);
  assert.ok(pGv, 'Parada concluída deve constar em gestaoVista');
  assert.equal(pGv.tem_foto_comprovante, 1);
  assert.equal(pGv.foto_comprovante, undefined, 'Listagem de rotas não deve trafegar base64 bruto da foto');
  assert.equal(pGv.cliente_rua, 'Av. Batel');
  assert.equal(pGv.cliente_numero, '1500');
  assert.equal(pGv.cliente_estado, 'PR');

  // listarOS também expõe tem_foto_comprovante=1
  const osRes = await OS.listarOS(env, u, new URLSearchParams('status=concluidas'));
  const osItem = osRes.itens.find((x) => x.parada_id === parada.id);
  assert.ok(osItem, 'OS concluída deve aparecer em listarOS');
  assert.equal(osItem.tem_foto_comprovante, 1);

  // Endpoint sob demanda retorna a foto completa
  const fotoRow = await Ops.obterFotoParada(env, parada.id);
  assert.equal(fotoRow.foto_comprovante, fotoOk);
  assert.equal(fotoRow.evidencia, 'Recebido por Portaria');
  assert.equal(fotoRow.cliente_nome, 'Buffet Rota Foto');
});

test('Ciclo 8: UI possui auto-liberação de assinatura, links Maps/Waze e captura/visualização de foto na rota', () => {
  const html = fs.readFileSync(new URL('../src/pagina.html', import.meta.url), 'utf8');

  // 1) Auto-liberação de assinatura
  assert.ok(html.includes('function iniciarPollAssinatura('), 'Deve existir polling automático de assinatura');
  assert.ok(html.includes('function pararPollAssinatura('), 'Deve limpar timer ao fechar modal');
  assert.ok(html.includes('assinou. Saída liberada.'), 'A tela do contrato deve avisar quando o cliente assina');

  // 4) Links Maps e Waze
  assert.ok(html.includes('function montarEnderecoRota('), 'Deve montar endereço completo da parada');
  assert.ok(html.includes('https://www.google.com/maps/dir/?api=1&destination='), 'Deve gerar link de rota para Google Maps');
  assert.ok(html.includes('https://waze.com/ul?q='), 'Deve gerar link para Waze');

  // 6) Foto comprovante na baixa da rota
  assert.ok(html.includes('function comprimirFotoComprovante('), 'Deve compactar foto no navegador antes de enviar');
  assert.ok(html.includes('capture="environment"'), 'Deve abrir câmera traseira no celular');
  assert.ok(html.includes('function verFotoParada('), 'Deve permitir abrir foto comprovante salva');
});
