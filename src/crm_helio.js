// Clientes de Hélio (Ficha 360° Operacional + Comercial), CRM Exclusivo de Gás Hélio,
// Importação de Planilhas com Deduplicação por CNPJ/Nome/Telefone e Gestão Preditiva de Recargas.

import { Erro } from './util.js';
import { registrar, pode } from './acesso.js';
import { hojeBR, num, round2, semAcento } from './regras.js';
import { calcularPrevisaoRecarga, derivarEstado3D } from './regras_cilindros.js';

export const ETAPAS_FUNIL = ['prospect', 'qualificado', 'proposta', 'primeira_compra', 'recorrente'];
export const SITUACOES_COMERCIAIS = ['ativo', 'inativo', 'em_recuperacao', 'perdido', 'concorrente', 'aguardando_recarga'];

const limpo = (v) => { const s = String(v ?? '').trim(); return s || null; };
const soDigitos = (v) => String(v || '').replace(/\D+/g, '') || null;

// Carrega dados consolidados dos clientes em 1 batch (ZERO N+1!)
async function carregarBaseClientes(env) {
  const [cls, cils, ops, koms, ctrs, vendas] = await env.DB.batch([
    env.DB.prepare(`SELECT cl.*, us.nome vendedor_nome FROM clientes cl LEFT JOIN usuarios us ON us.id = cl.vendedor_id ORDER BY cl.nome`),
    env.DB.prepare(`SELECT c.id, c.codigo, c.tipo, c.cliente_id, c.localizacao, c.condicao_op, c.situacao_com, c.gas_m3, c.ultima_mov_em, t.m3, t.nome tipo_nome
      FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE c.cliente_id IS NOT NULL AND c.condicao_op != 'baixado'`),
    env.DB.prepare(`SELECT id, tipo, status, cliente_id, cilindro_saida_id, volume_comercializado, receita, substr(em,1,10) data, em
      FROM cilindro_operacoes WHERE cliente_id IS NOT NULL AND status != 'cancelado' AND tipo IN ('entrega','troca') ORDER BY em ASC`),
    env.DB.prepare(`SELECT k.id, k.cliente_id, k.entregue_em data, t.m3 volume_m3
      FROM comodatos k JOIN cilindros c ON c.id = k.cilindro_id JOIN cilindro_tipos t ON t.codigo = c.tipo ORDER BY k.entregue_em ASC`),
    env.DB.prepare(`SELECT id, cliente_id, codigo, tipo, status, data_retirada, data_devolucao, assinado_em FROM contratos WHERE cliente_id IS NOT NULL AND status NOT IN ('arquivado','cancelado')`),
    env.DB.prepare(`SELECT id, nome, funcao FROM usuarios WHERE ativo = 1 ORDER BY nome`),
  ]);

  const cilsPorCli = new Map();
  for (const c of cils.results) {
    const arr = cilsPorCli.get(c.cliente_id) || []; arr.push(c); cilsPorCli.set(c.cliente_id, arr);
  }
  const opsPorCli = new Map();
  for (const o of ops.results) {
    const arr = opsPorCli.get(o.cliente_id) || [];
    arr.push({ data: o.data, volume_m3: num(o.volume_comercializado), receita: num(o.receita), tipo: o.tipo });
    opsPorCli.set(o.cliente_id, arr);
  }
  // Complementa histórico com comodatos legados que ainda não têm linha em cilindro_operacoes
  for (const k of koms.results) {
    const arr = opsPorCli.get(k.cliente_id) || [];
    if (!arr.some((x) => x.data === k.data)) {
      arr.push({ data: k.data, volume_m3: num(k.volume_m3), receita: 0, tipo: 'comodato' });
      opsPorCli.set(k.cliente_id, arr);
    }
  }
  const ctrsPorCli = new Map();
  for (const ct of ctrs.results) {
    const arr = ctrsPorCli.get(ct.cliente_id) || []; arr.push(ct); ctrsPorCli.set(ct.cliente_id, arr);
  }
  const hoje = hojeBR();
  const clientes = cls.results.map((cl) => {
    const meusCils = cilsPorCli.get(cl.id) || [];
    const minhasCompras = opsPorCli.get(cl.id) || [];
    const meusCtrs = ctrsPorCli.get(cl.id) || [];
    const prev = calcularPrevisaoRecarga(cl, minhasCompras, hoje);
    const capTotal = round2(meusCils.reduce((s, c) => s + num(c.m3), 0));
    const receitaTotal = round2(minhasCompras.reduce((s, o) => s + num(o.receita), 0));
    const ctrsVencidos = meusCtrs.filter((ct) => ct.data_devolucao && ct.data_devolucao < hoje).length;
    const potM3 = num(cl.potencial_m3_mes);
    const sharePlay = potM3 > 0 ? Math.min(100, round2((prev.consumo_medio_mensal_m3 / potM3) * 100)) : null;
    const volConquistavel = potM3 > 0 ? round2(Math.max(0, potM3 - prev.consumo_medio_mensal_m3)) : 0;
    return {
      ...cl,
      cilindros_posse: meusCils.length,
      cilindros_lista: meusCils,
      capacidade_posse_m3: capTotal,
      contratos_ativos: meusCtrs.length,
      contratos_vencidos: ctrsVencidos,
      receita_total: receitaTotal,
      share_play_pct: sharePlay,
      volume_conquistavel_m3: volConquistavel,
      previsao: prev,
    };
  });
  return { clientes, vendedores: vendas.results, hoje };
}

export async function listarClientesHelio(env, u, q) {
  const { clientes, vendedores } = await carregarBaseClientes(env);
  const etapa = q?.get('etapa') || '';
  const sit = q?.get('situacao') || '';
  const seg = q?.get('segmento') || '';
  const reg = q?.get('regiao') || '';
  const termo = semAcento(q?.get('q') || '');

  const filtrados = clientes.filter((c) => {
    if (etapa && c.etapa_funil !== etapa) return false;
    if (sit && c.situacao_comercial !== sit) return false;
    if (seg && semAcento(c.segmento || '') !== semAcento(seg)) return false;
    if (reg && !semAcento(`${c.regiao || ''} ${c.bairro || ''} ${c.cidade || ''}`).includes(semAcento(reg))) return false;
    if (termo && !semAcento(`${c.nome} ${c.nome_fantasia || ''} ${c.documento || ''} ${c.telefone || ''} ${c.whatsapp || ''} ${c.bairro || ''} ${c.cidade || ''} ${c.segmento || ''}`).includes(termo)) return false;
    return true;
  });

  // Indicadores do CRM (Seção 9: indicador principal = volume de gás do mercado que ainda podemos conquistar!)
  const funil = {};
  for (const e of ETAPAS_FUNIL) funil[e] = { qtd: 0, potencial_m3: 0, potencial_reais: 0 };
  let volumeConquistavelTotal = 0;
  let potencialFunilReais = 0;
  for (const c of clientes) {
    const f = funil[c.etapa_funil] || funil.prospect;
    f.qtd++;
    f.potencial_m3 = round2(f.potencial_m3 + num(c.potencial_m3_mes));
    f.potencial_reais = round2(f.potencial_reais + num(c.potencial_reais_mes));
    if (c.situacao_comercial !== 'perdido') {
      volumeConquistavelTotal = round2(volumeConquistavelTotal + num(c.volume_conquistavel_m3));
      if (['prospect', 'qualificado', 'proposta'].includes(c.etapa_funil)) {
        potencialFunilReais = round2(potencialFunilReais + num(c.potencial_reais_mes));
      }
    }
  }

  return {
    clientes: filtrados.map((c) => u.precos ? c : { ...c, receita_total: undefined, preco_m3: undefined, preco_proposto: undefined, preco_concorrente: undefined, potencial_reais_mes: undefined }),
    vendedores,
    crm: {
      funil,
      volume_conquistavel_m3: volumeConquistavelTotal,
      potencial_funil_reais: u.precos ? potencialFunilReais : undefined,
      total_clientes: clientes.length,
    },
  };
}

export async function detalheClienteHelio(env, u, id) {
  const { clientes } = await carregarBaseClientes(env);
  const cliente = clientes.find((c) => c.id === Number(id));
  if (!cliente) throw new Erro(404, 'Cliente não encontrado.');
  const [ops, ctrs, ativs] = await env.DB.batch([
    env.DB.prepare(`SELECT op.*, cs.codigo cil_saida_codigo, cr.codigo cil_retorno_codigo, us.nome usuario_nome
      FROM cilindro_operacoes op
      LEFT JOIN cilindros cs ON cs.id = op.cilindro_saida_id
      LEFT JOIN cilindros cr ON cr.id = op.cilindro_retorno_id
      LEFT JOIN usuarios us ON us.id = op.usuario_id
      WHERE op.cliente_id = ? ORDER BY op.id DESC LIMIT 80`).bind(cliente.id),
    env.DB.prepare(`SELECT * FROM contratos WHERE cliente_id = ? ORDER BY id DESC LIMIT 40`).bind(cliente.id),
    env.DB.prepare(`SELECT a.*, us.nome usuario_nome FROM atividades_comerciais a LEFT JOIN usuarios us ON us.id = a.usuario_id WHERE a.cliente_id = ? ORDER BY a.id DESC LIMIT 40`).bind(cliente.id),
  ]);
  return {
    cliente: u.precos ? cliente : { ...cliente, receita_total: undefined, preco_m3: undefined, preco_proposto: undefined, preco_concorrente: undefined, potencial_reais_mes: undefined },
    operacoes: ops.results.map((x) => u.precos ? x : { ...x, receita: undefined, preco_m3: undefined }),
    contratos: ctrs.results,
    atividades: ativs.results,
  };
}

export async function salvarClienteHelio(env, u, id, b) {
  if (!pode(u, 'clientes') && !u.gestao) throw new Erro(403, 'Sem permissão para cadastrar/editar clientes.');
  const nome = String(b.nome || '').trim();
  if (!nome) throw new Erro(400, 'Informe o nome ou razão social do cliente.');

  const doc = limpo(b.documento);
  const docLimpo = soDigitos(doc);
  if (docLimpo) {
    const dup = await env.DB.prepare(`SELECT id, nome FROM clientes WHERE documento_limpo = ? AND id != ?`).bind(docLimpo, id ? Number(id) : 0).first();
    if (dup) throw new Erro(409, `Já existe um cliente cadastrado com este CPF/CNPJ: ${dup.nome} (#${dup.id}).`);
  }

  // Detecta possíveis duplicidades por nome ou telefone (retorna aviso se não confirmado, ou permite com forcar: true)
  const telDig = soDigitos(b.whatsapp || b.telefone);
  let possiveisDuplicidades = [];
  if (!id) {
    const cand = (await env.DB.prepare(`SELECT id, nome, telefone, whatsapp, documento FROM clientes WHERE lower(nome) LIKE ? OR (? IS NOT NULL AND (replace(replace(replace(replace(COALESCE(telefone,''),'-',''),' ',''),'(',''),')','') LIKE ? OR replace(replace(replace(replace(COALESCE(whatsapp,''),'-',''),' ',''),'(',''),')','') LIKE ?)) LIMIT 5`)
      .bind(`%${nome.toLowerCase()}%`, telDig, telDig ? `%${telDig.slice(-8)}%` : '', telDig ? `%${telDig.slice(-8)}%` : '').all()).results;
    possiveisDuplicidades = cand;
    if (cand.length && !b.ignorar_duplicidade) {
      throw new Erro(409, `Possível cliente duplicado encontrado: ${cand.map((x) => `${x.nome} (${x.telefone || x.documento || '#' + x.id})`).join(', ')}. Confirme se deseja cadastrar mesmo assim.`);
    }
  }

  const tipo = ['decoradora', 'consumidor', 'revenda', 'empresa'].includes(b.tipo) ? b.tipo : 'empresa';
  const tabela = b.tabela === 'especial' || ['decoradora', 'revenda'].includes(tipo) ? 'especial' : 'final';
  const etapa = ETAPAS_FUNIL.includes(b.etapa_funil) ? b.etapa_funil : 'prospect';
  const sitCom = SITUACOES_COMERCIAIS.includes(b.situacao_comercial) ? b.situacao_comercial : 'ativo';
  const potM3 = b.potencial_m3_mes !== '' && b.potencial_m3_mes != null ? round2(num(b.potencial_m3_mes)) : null;
  const precoProp = b.preco_proposto !== '' && b.preco_proposto != null ? round2(num(b.preco_proposto)) : null;
  const potReais = b.potencial_reais_mes !== '' && b.potencial_reais_mes != null
    ? round2(num(b.potencial_reais_mes))
    : (potM3 && precoProp ? round2(potM3 * precoProp) : null);

  const vals = [
    nome, limpo(b.nome_fantasia), doc, docLimpo, limpo(b.telefone), limpo(b.whatsapp) || limpo(b.telefone),
    limpo(b.endereco), limpo(b.bairro), limpo(b.cidade) || 'Curitiba', limpo(b.regiao), limpo(b.rota),
    b.lat !== '' && b.lat != null ? num(b.lat) : null, b.lng !== '' && b.lng != null ? num(b.lng) : null,
    limpo(b.segmento), limpo(b.responsavel_compras), b.vendedor_id ? Number(b.vendedor_id) : u.id, limpo(b.obs),
    b.preco_m3 !== '' && b.preco_m3 != null ? round2(num(b.preco_m3)) : null,
    b.precos_json ? (typeof b.precos_json === 'string' ? b.precos_json : JSON.stringify(b.precos_json)) : null,
    etapa, sitCom, potM3, limpo(b.capacidade_preferida),
    b.qtd_cilindros_est ? parseInt(b.qtd_cilindros_est, 10) : null,
    b.freq_recarga_dias ? parseInt(b.freq_recarga_dias, 10) : null,
    limpo(b.fornecedor_atual),
    b.preco_concorrente !== '' && b.preco_concorrente != null ? round2(num(b.preco_concorrente)) : null,
    precoProp, potReais, limpo(b.proximo_contato), limpo(b.proxima_acao), limpo(b.motivo_perda),
    tipo, tabela,
  ];

  if (id) {
    await env.DB.prepare(`
      UPDATE clientes SET
        nome=?, nome_fantasia=?, documento=?, documento_limpo=?, telefone=?, whatsapp=?,
        endereco=?, bairro=?, cidade=?, regiao=?, rota=?, lat=?, lng=?,
        segmento=?, responsavel_compras=?, vendedor_id=?, obs=?,
        preco_m3=?, precos_json=?,
        etapa_funil=?, situacao_comercial=?, potencial_m3_mes=?, capacidade_preferida=?, qtd_cilindros_est=?, freq_recarga_dias=?,
        fornecedor_atual=?, preco_concorrente=?, preco_proposto=?, potencial_reais_mes=?, proximo_contato=?, proxima_acao=?, motivo_perda=?,
        tipo=?, tabela=?
      WHERE id = ?
    `).bind(...vals, Number(id)).run();
    await registrar(env, u.id, 'cliente_atualizado', `cliente #${id}`, `${nome} · ${etapa}/${sitCom}`);
    return { id: Number(id) };
  }
  const r = await env.DB.prepare(`
    INSERT INTO clientes (
      nome, nome_fantasia, documento, documento_limpo, telefone, whatsapp,
      endereco, bairro, cidade, regiao, rota, lat, lng,
      segmento, responsavel_compras, vendedor_id, obs,
      preco_m3, precos_json,
      etapa_funil, situacao_comercial, potencial_m3_mes, capacidade_preferida, qtd_cilindros_est, freq_recarga_dias,
      fornecedor_atual, preco_concorrente, preco_proposto, potencial_reais_mes, proximo_contato, proxima_acao, motivo_perda,
      tipo, tabela
    ) VALUES (${vals.map(() => '?').join(',')})
  `).bind(...vals).run();
  await registrar(env, u.id, 'cliente_criado', `cliente #${r.meta.last_row_id}`, `${nome} · ${etapa}`);
  return { id: r.meta.last_row_id, possiveis_duplicidades: possiveisDuplicidades };
}

// Importação em lote (CSV / Excel convertido no cliente) com deduplicação por CNPJ e alerta por nome/telefone
export async function importarClientesLote(env, u, b) {
  if (!pode(u, 'clientes') && !u.gestao) throw new Erro(403, 'Sem permissão para importar clientes.');
  const linhas = Array.isArray(b.linhas) ? b.linhas : [];
  if (!linhas.length) throw new Erro(400, 'Envie ao menos uma linha para importar.');
  const existentes = (await env.DB.prepare(`SELECT id, nome, documento_limpo, telefone, whatsapp FROM clientes`).all()).results;
  const docsSet = new Set(existentes.map((x) => x.documento_limpo).filter(Boolean));
  const nomesMap = new Map(existentes.map((x) => [semAcento(x.nome), x]));
  const telsMap = new Map();
  for (const x of existentes) {
    const t = soDigitos(x.whatsapp || x.telefone);
    if (t && t.length >= 8) telsMap.set(t.slice(-8), x);
  }

  let importados = 0, ignoradosCnpj = 0;
  const alertasDuplicidade = [];
  for (const raw of linhas.slice(0, 500)) {
    const nome = String(raw.nome || raw.razao_social || raw.empresa || '').trim();
    if (!nome) continue;
    const doc = limpo(raw.documento || raw.cnpj || raw.cpf);
    const docLimpo = soDigitos(doc);
    if (docLimpo && docsSet.has(docLimpo)) {
      ignoradosCnpj++;
      continue;
    }
    const tel = limpo(raw.whatsapp || raw.telefone);
    const tel8 = soDigitos(tel)?.slice(-8);
    const dupNome = nomesMap.get(semAcento(nome));
    const dupTel = tel8 ? telsMap.get(tel8) : null;
    if (dupNome || dupTel) {
      alertasDuplicidade.push({ nome, motivo: dupNome ? `Nome parecido com "${dupNome.nome}"` : `Telefone parecido com "${dupTel.nome}"` });
      if (!b.permitir_nome_parecido) continue;
    }
    const potM3 = raw.potencial_m3_mes ? round2(num(raw.potencial_m3_mes)) : null;
    const etapa = ETAPAS_FUNIL.includes(raw.etapa_funil) ? raw.etapa_funil : (b.etapa_padrao || 'prospect');
    await env.DB.prepare(`
      INSERT INTO clientes (nome, nome_fantasia, documento, documento_limpo, telefone, whatsapp, endereco, bairro, cidade, regiao, segmento, responsavel_compras, fornecedor_atual, potencial_m3_mes, etapa_funil, situacao_comercial, vendedor_id, tipo, obs)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'ativo',?,'empresa',?)
    `).bind(
      nome, limpo(raw.nome_fantasia), doc, docLimpo, tel, tel,
      limpo(raw.endereco), limpo(raw.bairro), limpo(raw.cidade) || 'Curitiba', limpo(raw.regiao),
      limpo(raw.segmento), limpo(raw.responsavel_compras), limpo(raw.fornecedor_atual),
      potM3, etapa, u.id, limpo(raw.obs)
    ).run();
    if (docLimpo) docsSet.add(docLimpo);
    nomesMap.set(semAcento(nome), { nome });
    if (tel8) telsMap.set(tel8, { nome });
    importados++;
  }
  await registrar(env, u.id, 'clientes_importados', 'importacao_lote', `${importados} importados, ${ignoradosCnpj} duplicados CNPJ, ${alertasDuplicidade.length} alertas`);
  return { importados, ignorados_cnpj: ignoradosCnpj, alertas_duplicidade: alertasDuplicidade };
}

export async function registrarAtividade(env, u, clienteId, b) {
  const resumo = String(b.resumo || '').trim();
  if (!resumo) throw new Erro(400, 'Descreva o contato ou atividade realizada.');
  const ops = [
    env.DB.prepare(`INSERT INTO atividades_comerciais (cliente_id, tipo, resumo, proximo_contato, usuario_id) VALUES (?,?,?,?,?)`)
      .bind(Number(clienteId), b.tipo || 'contato', resumo, limpo(b.proximo_contato), u.id),
  ];
  if (b.proximo_contato || b.proxima_acao) {
    ops.push(env.DB.prepare(`UPDATE clientes SET proximo_contato = COALESCE(?, proximo_contato), proxima_acao = COALESCE(?, proxima_acao) WHERE id = ?`)
      .bind(limpo(b.proximo_contato), limpo(b.proxima_acao), Number(clienteId)));
  }
  await env.DB.batch(ops);
  return { ok: true };
}

// Fila Automática de Gestão Preditiva de Recargas (Seção 10)
export async function filaRecargasPreditivas(env, u) {
  const { clientes } = await carregarBaseClientes(env);
  const grupos = { hoje: [], amanha: [], proximos_7d: [], atrasada: [], queda_consumo: [], inativo: [] };
  let volume7d = 0;
  for (const c of clientes) {
    const cat = c.previsao?.categoria;
    if (cat && grupos[cat]) {
      grupos[cat].push({
        id: c.id,
        nome: c.nome,
        nome_fantasia: c.nome_fantasia,
        whatsapp: c.whatsapp || c.telefone,
        bairro: c.bairro,
        cidade: c.cidade,
        cilindros_posse: c.cilindros_posse,
        capacidade_posse_m3: c.capacidade_posse_m3,
        previsao: c.previsao,
      });
      if (['hoje', 'amanha', 'proximos_7d', 'atrasada'].includes(cat)) {
        volume7d = round2(volume7d + num(c.previsao.volume_estimado_m3));
      }
    }
  }
  return {
    grupos,
    contadores: {
      hoje: grupos.hoje.length,
      amanha: grupos.amanha.length,
      proximos_7d: grupos.proximos_7d.length,
      atrasada: grupos.atrasada.length,
      queda_consumo: grupos.queda_consumo.length,
      inativo: grupos.inativo.length,
      volume_potencial_7d_m3: volume7d,
    },
  };
}
