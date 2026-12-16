// Cadastro Independente de Clientes e Controle de Custódia de Cilindros.
// 100% independente de ERP/Olist · Foco exclusivo em custódia, prazos, contratos e histórico de movimentações.

import { Erro } from './util.js';
import { registrar, pode } from './acesso.js';
import { hojeBR, num, round2, semAcento, diasEntre, validarCpfCnpj, validarEnderecoCliente } from './regras.js';

const limpo = (v) => { const s = String(v ?? '').trim(); return s || null; };
const soDigitos = (v) => String(v || '').replace(/\D+/g, '') || null;

// Carrega base de clientes e custódia em 1 batch (ZERO N+1)
async function carregarCustodia(env) {
  const [cls, cils, ops, ctrs] = await env.DB.batch([
    env.DB.prepare(`SELECT id, nome, nome_fantasia, documento, documento_limpo, telefone, whatsapp, endereco, rua, numero, complemento, cep, bairro, cidade, estado, pais, regiao, rota, segmento, responsavel_compras, regime_cilindros, obs, criado_em FROM clientes ORDER BY nome`),
    env.DB.prepare(`
      SELECT c.id, c.codigo, c.tipo, c.numero_gravado, c.cliente_id, c.localizacao, c.condicao_op, c.situacao_com,
        c.ultima_mov_em, c.contrato_ativo_id, t.m3, t.nome tipo_nome, ct.data_devolucao contrato_devolucao
      FROM cilindros c
      JOIN cilindro_tipos t ON t.codigo = c.tipo
      LEFT JOIN contratos ct ON ct.id = c.contrato_ativo_id
      WHERE c.cliente_id IS NOT NULL AND c.localizacao = 'no_cliente' AND c.condicao_op != 'baixado'
    `),
    env.DB.prepare(`
      SELECT cliente_id, count(*) total_movs, max(substr(em,1,10)) ultima_mov
      FROM cilindro_operacoes
      WHERE cliente_id IS NOT NULL AND status != 'cancelado'
      GROUP BY cliente_id
    `),
    env.DB.prepare(`
      SELECT id, cliente_id, codigo, tipo, status, data_retirada, data_devolucao, assinado_em
      FROM contratos
      WHERE cliente_id IS NOT NULL AND status NOT IN ('arquivado','cancelado')
    `),
  ]);

  const hoje = hojeBR();
  const cilsPorCli = new Map();
  for (const c of cils.results) {
    const arr = cilsPorCli.get(c.cliente_id) || [];
    const diasPosse = c.ultima_mov_em ? Math.max(0, diasEntre(String(c.ultima_mov_em).slice(0, 10), hoje)) : 0;
    const vencido = !!(c.contrato_devolucao && c.contrato_devolucao < hoje);
    arr.push({ ...c, dias_posse: diasPosse, vencido });
    cilsPorCli.set(c.cliente_id, arr);
  }
  const opsPorCli = new Map(ops.results.map((o) => [o.cliente_id, o]));
  const ctrsPorCli = new Map();
  for (const ct of ctrs.results) {
    const arr = ctrsPorCli.get(ct.cliente_id) || []; arr.push(ct); ctrsPorCli.set(ct.cliente_id, arr);
  }

  const clientes = cls.results.map((cl) => {
    const meusCils = cilsPorCli.get(cl.id) || [];
    const meusCtrs = ctrsPorCli.get(cl.id) || [];
    const mov = opsPorCli.get(cl.id);
    const capTotal = round2(meusCils.reduce((s, c) => s + num(c.m3), 0));
    const ctrsVencidos = meusCtrs.filter((ct) => ct.data_devolucao && ct.data_devolucao < hoje).length;
    const cilsVencidos = meusCils.filter((c) => c.vencido).length;
    const maxDiasPosse = meusCils.reduce((m, c) => Math.max(m, c.dias_posse || 0), 0);
    return {
      ...cl,
      representante: cl.responsavel_compras || null,
      cilindros_posse: meusCils.length,
      cilindros_lista: meusCils,
      capacidade_posse_m3: capTotal,
      contratos_ativos: meusCtrs.length,
      contratos_sem_assinatura: meusCtrs.filter((ct) => !ct.assinado_em).length,
      contratos_vencidos: Math.max(ctrsVencidos, cilsVencidos),
      devolucoes_abertas: meusCils.length,
      max_dias_posse: maxDiasPosse,
      total_movimentacoes: mov?.total_movs || 0,
      ultima_movimentacao: mov?.ultima_mov || null,
    };
  });
  return { clientes, hoje };
}

export async function listarClientesSimples(env, q) {
  const raw = String(q?.get('q') || '').trim();
  const termo = semAcento(raw);
  const dig = raw.replace(/\D+/g, '');
  const lim = Math.min(5000, Math.max(20, parseInt(q?.get('limit') || '5000', 10)));

  const rows = (await env.DB.prepare(`
    SELECT c.id, c.nome, c.nome_fantasia, c.documento, c.documento_limpo, c.telefone, c.whatsapp,
      c.endereco, c.rua, c.numero, c.complemento, c.cep, c.bairro, c.cidade, c.estado, c.pais,
      COALESCE(c.regime_cilindros, 'comodato') regime_cilindros,
      (SELECT count(*) FROM cilindros x WHERE x.cliente_id = c.id AND x.localizacao = 'no_cliente' AND x.condicao_op != 'baixado') cilindros_posse,
      (SELECT max(op.em) FROM cilindro_operacoes op WHERE op.cliente_id = c.id AND op.status != 'cancelado') ultima_mov
    FROM clientes c
    ORDER BY (ultima_mov IS NULL) ASC, ultima_mov DESC, c.nome ASC
  `).all()).results;

  if (!termo) return rows.slice(0, lim);
  return rows.filter((c) => {
    const docLimpo = c.documento_limpo || String(c.documento || '').replace(/\D+/g, '');
    const telLimpo = `${c.whatsapp || ''} ${c.telefone || ''}`.replace(/\D+/g, '');
    const cepLimpo = String(c.cep || '').replace(/\D+/g, '');
    if (dig.length >= 3 && (docLimpo.includes(dig) || telLimpo.includes(dig) || cepLimpo.includes(dig))) return true;
    return semAcento(`${c.nome} ${c.nome_fantasia || ''} ${c.documento || ''} ${c.rua || ''} ${c.bairro || ''} ${c.cidade || ''} ${c.estado || ''} ${c.cep || ''}`).includes(termo);
  }).slice(0, lim);
}

export async function listarClientesCustodia(env, u, q) {
  const { clientes } = await carregarCustodia(env);
  const filtro = q?.get('filtro') || '';
  const termo = semAcento(q?.get('q') || '');

  const filtrados = clientes.filter((c) => {
    if (filtro === 'com_cilindros' && c.cilindros_posse <= 0) return false;
    if (filtro === 'vencidos' && c.contratos_vencidos <= 0) return false;
    if (filtro === 'parados' && !(c.cilindros_posse > 0 && c.max_dias_posse >= 30)) return false;
    if (termo) {
      const dig = String(q?.get('q') || '').replace(/\D+/g, '');
      const docLimpo = c.documento_limpo || String(c.documento || '').replace(/\D+/g, '');
      const telLimpo = `${c.whatsapp || ''} ${c.telefone || ''}`.replace(/\D+/g, '');
      if (dig.length >= 3 && (docLimpo.includes(dig) || telLimpo.includes(dig))) return true;
      if (!semAcento(`${c.nome} ${c.nome_fantasia || ''} ${c.documento || ''} ${c.telefone || ''} ${c.whatsapp || ''} ${c.bairro || ''} ${c.cidade || ''}`).includes(termo)) return false;
    }
    return true;
  });

  const resumo = {
    total_clientes: clientes.length,
    clientes_com_cilindros: clientes.filter((c) => c.cilindros_posse > 0).length,
    clientes_com_prazo_vencido: clientes.filter((c) => c.contratos_vencidos > 0).length,
    cilindros_sob_custodia: clientes.reduce((s, c) => s + c.cilindros_posse, 0),
    capacidade_sob_custodia_m3: round2(clientes.reduce((s, c) => s + c.capacidade_posse_m3, 0)),
  };

  return { clientes: filtrados, resumo };
}

export async function detalheClienteCustodia(env, u, id) {
  const cliId = Number(id);
  const hoje = hojeBR();
  const [clRes, cilsRes, opsRes, ctrsRes, movAggRes] = await env.DB.batch([
    env.DB.prepare(`
      SELECT id, nome, nome_fantasia, documento, documento_limpo, telefone, whatsapp,
        endereco, rua, numero, complemento, cep, bairro, cidade, estado, pais,
        regiao, rota, segmento, responsavel_compras, COALESCE(regime_cilindros, 'comodato') regime_cilindros, obs, criado_em
      FROM clientes WHERE id = ?
    `).bind(cliId),
    env.DB.prepare(`
      SELECT c.id, c.codigo, c.tipo, c.numero_gravado, c.cliente_id, c.localizacao, c.condicao_op, c.situacao_com,
        c.ultima_mov_em, c.contrato_ativo_id, t.m3, t.nome tipo_nome, ct.data_devolucao contrato_devolucao
      FROM cilindros c
      JOIN cilindro_tipos t ON t.codigo = c.tipo
      LEFT JOIN contratos ct ON ct.id = c.contrato_ativo_id
      WHERE c.cliente_id = ? AND c.localizacao = 'no_cliente' AND c.condicao_op != 'baixado'
    `).bind(cliId),
    env.DB.prepare(`
      SELECT op.id, op.tipo, op.status, op.obs, op.evidencia, op.em,
        cs.codigo cil_saida_codigo, cr.codigo cil_retorno_codigo, us.nome usuario_nome
      FROM cilindro_operacoes op
      LEFT JOIN cilindros cs ON cs.id = op.cilindro_saida_id
      LEFT JOIN cilindros cr ON cr.id = op.cilindro_retorno_id
      LEFT JOIN usuarios us ON us.id = op.usuario_id
      WHERE op.cliente_id = ? ORDER BY op.id DESC LIMIT 80
    `).bind(cliId),
    env.DB.prepare(`SELECT id, codigo, tipo, titulo, status, data_retirada, data_devolucao, assinado_em, token FROM contratos WHERE cliente_id = ? ORDER BY id DESC LIMIT 40`).bind(cliId),
    env.DB.prepare(`SELECT count(*) total_movs, max(substr(em,1,10)) ultima_mov FROM cilindro_operacoes WHERE cliente_id = ? AND status != 'cancelado'`).bind(cliId),
  ]);
  const cl = clRes.results?.[0];
  if (!cl) throw new Erro(404, 'Cliente não encontrado.');
  const meusCils = (cilsRes.results || []).map((c) => ({
    ...c,
    dias_posse: c.ultima_mov_em ? Math.max(0, diasEntre(String(c.ultima_mov_em).slice(0, 10), hoje)) : 0,
    vencido: !!(c.contrato_devolucao && c.contrato_devolucao < hoje),
  }));
  const ctrsAbertos = (ctrsRes.results || []).filter((ct) => !['arquivado', 'cancelado'].includes(ct.status));
  const ctrsVencidos = ctrsAbertos.filter((ct) => ct.data_devolucao && ct.data_devolucao < hoje).length;
  const cilsVencidos = meusCils.filter((c) => c.vencido).length;
  const mov = movAggRes.results?.[0];
  const cliente = {
    ...cl,
    representante: cl.responsavel_compras || null,
    cilindros_posse: meusCils.length,
    cilindros_lista: meusCils,
    capacidade_posse_m3: round2(meusCils.reduce((s, c) => s + num(c.m3), 0)),
    contratos_ativos: ctrsAbertos.length,
    contratos_sem_assinatura: ctrsAbertos.filter((ct) => !ct.assinado_em).length,
    contratos_vencidos: Math.max(ctrsVencidos, cilsVencidos),
    devolucoes_abertas: meusCils.length,
    max_dias_posse: meusCils.reduce((m, c) => Math.max(m, c.dias_posse || 0), 0),
    total_movimentacoes: mov?.total_movs || 0,
    ultima_movimentacao: mov?.ultima_mov || null,
  };
  return {
    cliente,
    movimentacoes: opsRes.results || [],
    contratos: ctrsRes.results || [],
  };
}

// Tipos de cliente que o banco da produção aceita (regra CHECK da tabela clientes). O código gravava
// "pessoa_fisica" para CPF e a produção recusava com "Erro interno" (Jow, 16/12/2026 16:23).
const TIPOS_CLIENTE = new Set(['decoradora', 'consumidor', 'revenda', 'empresa']);
function tipoDoCliente(informado, docLimpo, atual) {
  const t = String(informado || '').trim();
  if (t) {
    if (!TIPOS_CLIENTE.has(t)) throw new Erro(400, 'Tipo de cliente inválido. Use decoradora, consumidor, revenda ou empresa.');
    return t;
  }
  if (atual && TIPOS_CLIENTE.has(atual)) return atual; // editar o cadastro não troca o tipo que o cliente já tem
  return docLimpo?.length === 14 ? 'empresa' : 'consumidor';
}

export async function salvarClienteCustodia(env, u, id, b) {
  if (!pode(u, 'clientes') && !u.gestao) throw new Erro(403, 'Sem permissão para cadastrar/editar clientes.');
  const nome = String(b.nome || '').trim();
  if (!nome) throw new Erro(400, 'Informe o nome ou razão social do cliente.');

  const doc = limpo(b.documento);
  const docLimpo = soDigitos(doc);
  if (doc) {
    if (!validarCpfCnpj(doc)) {
      throw new Erro(400, 'CPF/CNPJ inválido. Confira todos os dígitos informados.');
    }
  }
  if (docLimpo) {
    const dup = await env.DB.prepare(`SELECT id, nome FROM clientes WHERE documento_limpo = ? AND id != ?`).bind(docLimpo, id ? Number(id) : 0).first();
    if (dup) throw new Erro(409, `Já existe um cliente cadastrado com este CPF/CNPJ: ${dup.nome} (#${dup.id}).`);
  }

  const telRaw = String(b.telefone || '').trim().slice(0, 25);
  const waRaw = String(b.whatsapp || '').trim().slice(0, 25);
  const telDigRaw = soDigitos(waRaw || telRaw);
  const telDig = telDigRaw ? telDigRaw.slice(0, 15) : null;
  const tel8 = telDig && telDig.length >= 8 ? telDig.slice(-8) : null;
  const nomeBusca = nome.toLowerCase().slice(0, 80);
  if (!id) {
    const cand = (await env.DB.prepare(`
      SELECT id, nome, telefone, whatsapp, documento FROM clientes
      WHERE instr(lower(nome), ?) > 0
        OR (? IS NOT NULL AND (
          instr(replace(replace(replace(replace(replace(COALESCE(telefone,''),'-',''),' ',''),'(',''),')',''),'+',''), ?) > 0
          OR instr(replace(replace(replace(replace(replace(COALESCE(whatsapp,''),'-',''),' ',''),'(',''),')',''),'+',''), ?) > 0
        ))
      LIMIT 5
    `).bind(nomeBusca, tel8, tel8 || '', tel8 || '').all()).results;
    if (cand.length && !b.ignorar_duplicidade) {
      throw new Erro(409, `Possível cliente duplicado: ${cand.map((x) => `${x.nome} (${x.whatsapp || x.telefone || x.documento || '#' + x.id})`).join(', ')}. Confirme se deseja cadastrar mesmo assim.`);
    }
  }

  const tel = limpo(telRaw) || limpo(waRaw);
  const wa = limpo(waRaw) || limpo(telRaw);
  const end = validarEnderecoCliente(b);
  if (!end.ok) throw new Erro(400, end.erro);

  const REGIMES_VALIDOS = new Set(['comodato', 'troca_livre', 'casco_cliente']);
  let regimeCli = 'comodato';
  if (b.regime_cilindros != null && String(b.regime_cilindros).trim() !== '') {
    const rInf = String(b.regime_cilindros).trim();
    if (!REGIMES_VALIDOS.has(rInf)) throw new Erro(400, 'Regime de cilindros inválido.');
    if (rInf === 'troca_livre' && !u?.gestao) {
      await registrar(env, u?.id, 'acesso_negado', `cliente_troca_livre`, `Tentativa de definir regime troca_livre sem perfil de gestão (${u?.funcao || ''})`);
      throw new Erro(403, 'Somente a gestão pode liberar o regime de Troca Livre (isento de diária).');
    }
    regimeCli = rInf;
  } else if (id) {
    const atualReg = await env.DB.prepare(`SELECT COALESCE(regime_cilindros, 'comodato') reg FROM clientes WHERE id = ?`).bind(Number(id)).first('reg');
    if (atualReg) regimeCli = atualReg;
  }

  const tipoAtual = id ? await env.DB.prepare(`SELECT tipo FROM clientes WHERE id = ?`).bind(Number(id)).first('tipo') : null;
  const tipoCli = tipoDoCliente(b.tipo, docLimpo, tipoAtual);
  const resp = limpo(b.representante) || limpo(b.responsavel_compras);
  const vals = [
    nome, limpo(b.nome_fantasia), doc, docLimpo, tel, wa,
    end.endereco, end.rua, end.numero, end.complemento, end.cep,
    end.bairro, end.cidade, end.estado, end.pais,
    limpo(b.regiao), limpo(b.rota), resp, regimeCli, limpo(b.obs),
  ];

  if (id) {
    await env.DB.prepare(`
      UPDATE clientes SET
        nome=?, nome_fantasia=?, documento=?, documento_limpo=?, telefone=?, whatsapp=?,
        endereco=?, rua=?, numero=?, complemento=?, cep=?, bairro=?, cidade=?, estado=?, pais=?,
        regiao=?, rota=?, responsavel_compras=?, regime_cilindros=?, obs=?, tipo=?
      WHERE id = ?
    `).bind(...vals, tipoCli, Number(id)).run();
    await registrar(env, u.id, 'cliente_atualizado', `cliente #${id}`, `${nome}${regimeCli !== 'comodato' ? ' · ' + regimeCli : ''}`);
    return { id: Number(id) };
  }
  const r = await env.DB.prepare(`
    INSERT INTO clientes (nome, nome_fantasia, documento, documento_limpo, telefone, whatsapp, endereco, rua, numero, complemento, cep, bairro, cidade, estado, pais, regiao, rota, responsavel_compras, regime_cilindros, obs, tipo)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).bind(...vals, tipoCli).run();
  await registrar(env, u.id, 'cliente_criado', `cliente #${r.meta.last_row_id}`, nome);
  return { id: r.meta.last_row_id };
}

export async function importarClientesCustodia(env, u, b) {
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
  // Grava em lote: 500 clientes = 5 idas ao banco (a Cloudflare limita a 50 consultas por requisição no plano gratuito).
  const insercoes = [];
  for (const raw of linhas.slice(0, 500)) {
    const nome = String(raw.nome || raw.razao_social || raw.empresa || '').trim();
    if (!nome) continue;
    const docRaw = limpo(raw.documento || raw.cnpj || raw.cpf);
    const docValido = docRaw && validarCpfCnpj(docRaw);
    const doc = docValido ? docRaw : null;
    const docLimpo = docValido ? soDigitos(docRaw) : null;
    if (docLimpo && docsSet.has(docLimpo)) { ignoradosCnpj++; continue; }
    const tel = limpo(String(raw.whatsapp || raw.telefone || '').slice(0, 25));
    const tel8 = soDigitos(tel)?.slice(-8);
    // U4: se veio CPF/CNPJ válido e diferente dos existentes, NÃO pula homônimo!
    if (!docLimpo) {
      const dupNome = nomesMap.get(semAcento(nome));
      const dupTel = tel8 ? telsMap.get(tel8) : null;
      if (dupNome || dupTel) {
        alertasDuplicidade.push({ nome, motivo: dupNome ? `Nome parecido com "${dupNome.nome}"` : `Telefone parecido com "${dupTel.nome}"` });
        if (!b.permitir_nome_parecido) continue;
      }
    }
    const tipoCli = tipoDoCliente(TIPOS_CLIENTE.has(String(raw.tipo || '').trim()) ? raw.tipo : '', docLimpo);
    const ruaImp = limpo(raw.rua);
    const numImp = limpo(raw.numero);
    const compImp = limpo(raw.complemento);
    const cepImp = limpo(raw.cep);
    const estImp = limpo(raw.estado || raw.uf)?.toUpperCase() || null;
    const paisImp = limpo(raw.pais) || 'Brasil';
    const endImp = limpo(raw.endereco) || (ruaImp && numImp ? `${ruaImp}, ${numImp}${compImp ? ' - ' + compImp : ''}` : ruaImp);
    insercoes.push(env.DB.prepare(`
      INSERT INTO clientes (nome, nome_fantasia, documento, documento_limpo, telefone, whatsapp, endereco, rua, numero, complemento, cep, bairro, cidade, estado, pais, regiao, responsavel_compras, obs, tipo)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(
      nome, limpo(raw.nome_fantasia), doc, docLimpo, tel, tel,
      endImp, ruaImp, numImp, compImp, cepImp,
      limpo(raw.bairro), limpo(raw.cidade) || 'Curitiba', estImp, paisImp,
      limpo(raw.regiao), limpo(raw.responsavel_compras), limpo(raw.obs), tipoCli,
    ));
    if (docLimpo) docsSet.add(docLimpo);
    nomesMap.set(semAcento(nome), { nome });
    if (tel8) telsMap.set(tel8, { nome });
    importados++;
  }
  for (let i = 0; i < insercoes.length; i += 100) await env.DB.batch(insercoes.slice(i, i + 100));
  await registrar(env, u.id, 'clientes_importados', 'importacao_csv', `${importados} importados, ${ignoradosCnpj} duplicados CNPJ`);
  return { importados, ignorados_cnpj: ignoradosCnpj, alertas_duplicidade: alertasDuplicidade };
}
