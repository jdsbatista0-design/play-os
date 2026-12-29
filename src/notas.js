// Notas assinadas (28/12/2026): a "pastinha" do Álvaro dentro do sistema.
// O motorista colhe a assinatura na entrega e a nota se arquiva sozinha. Só a entrega que voltou sem prova
// vai para a coordenação. O estoque vê o que venceu e decide: renovar (pedido para a gestão) ou retirar (OS).
import { Erro, params, limparCacheParams } from './util.js';
import { registrar, pode } from './acesso.js';
import { hojeBR, num, diasEntre, somarDias, prazoComodato, contaCorrenteDiaria } from './regras.js';

const limpo = (v) => { const s = String(v ?? '').trim(); return s || null; };
const ehMotorista = (u) => !u?.gestao && ['motorista', 'entrega'].includes(u?.funcao);
const podeVer = (u) => !!(u?.gestao || pode(u, 'contratos') || pode(u, 'cobranca_diarias') || pode(u, 'operacoes'));

// Depois de falar com o cliente, o caso sai da lista e volta sozinho no dia certo.
function proximoUtil(data, n = 1) {
  let d = data;
  for (let i = 0; i < n; i++) {
    do { d = somarDias(d, 1); } while ([0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay()));
  }
  return d;
}
export function voltaEm(tentativa) {
  if (!tentativa?.em) return null;
  const n = { sem_resposta: 1, vai_devolver: 2 }[tentativa.resultado];
  return n ? proximoUtil(hojeBR(Date.parse(`${String(tentativa.em).replace(' ', 'T')}Z`)), n) : null;
}
export const estoqueLancaAntiga = (p) => String(p.notas_antigas_estoque ?? '1') === '1';

export function validarImagem(v, nome, maximo) {
  const s = limpo(v);
  if (!s) return null;
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(s)) throw new Erro(400, `${nome} inválida. Tente de novo.`);
  if (s.length > maximo) throw new Erro(400, `${nome} muito grande. Tente de novo.`);
  return s;
}

// Lê e confere a prova ANTES de mexer no cilindro: erro aqui não pode deixar a entrega pela metade.
export function lerProva(b) {
  return {
    recebedor: limpo(b.recebedor)?.slice(0, 120) || null,
    assinatura: validarImagem(b.assinatura, 'Assinatura', 150000),
    motivo: limpo(b.sem_assinatura_motivo)?.slice(0, 300) || null,
  };
}

// O que a pessoa declara ao assinar a entrega. É a mesma frase que aparece na tela dela.
async function declaracaoEntrega(env, { sai, volta }, contratoId, regulador) {
  const ver = (id) => (id ? env.DB.prepare(`SELECT c.codigo, t.m3 FROM cilindros c JOIN cilindro_tipos t ON t.codigo = c.tipo WHERE c.id = ?`).bind(id).first() : null);
  const [s, v, ct] = [await ver(sai), await ver(volta), contratoId ? await env.DB.prepare(`SELECT codigo FROM contratos WHERE id = ?`).bind(contratoId).first('codigo') : null];
  const nome = (c) => `${c.codigo} de ${String(c.m3).replace('.', ',')} m³`;
  return [
    s && `Recebi o cilindro ${nome(s)}${Number(regulador ?? 1) ? ' com regulador' : ''}, funcionando, com a entrega técnica${ct ? `, conforme o contrato ${ct}` : ''}.`,
    v && `Devolvi o cilindro ${nome(v)}.`,
  ].filter(Boolean).join(' ') || null;
}

// Com nome e assinatura (ou foto da nota) arquiva sozinha. Sem prova vira pendência, mas nunca trava o motorista na rua.
export async function arquivarNota(env, u, { parada, os, comodatoId, prova, foto, cilindros = {}, contratoId = null }) {
  const uber = parada.modalidade === 'uber_app';
  const informou = prova.recebedor || prova.assinatura || prova.motivo || foto;
  // Cilindro da Play com cliente sempre deixa rastro: sem prova, vira pendência.
  if (!informou && !ehMotorista(u) && !comodatoId) return null;
  if (uber && !comodatoId) return null;
  const falta = [];
  if (uber) falta.push('confirmação de quem recebeu do Uber');
  else if (!prova.assinatura && !foto) falta.push('assinatura');
  if (!uber && !prova.recebedor) falta.push('nome de quem recebeu');
  const status = falta.length ? 'pendente' : 'arquivada';
  const pendencia = falta.length ? `Falta ${falta.join(' e ')}${prova.motivo ? `: ${prova.motivo}` : ''}` : null;
  await env.DB.prepare(`
    INSERT INTO notas_assinadas (parada_id, os_id, comodato_id, cliente_id, recebedor, assinatura, status, pendencia, declaracao, registrado_por)
    VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(parada_id) DO NOTHING
  `).bind(parada.id, os.id, comodatoId || null, parada.cliente_id, prova.recebedor, prova.assinatura, status, pendencia, await declaracaoEntrega(env, cilindros, contratoId, parada.regulador), u.id).run();
  await registrar(env, u.id, status === 'arquivada' ? 'nota_arquivada' : 'nota_pendente', os.numero, pendencia || `Recebido por ${prova.recebedor}`);
  return status;
}

// ---------- A PASTINHA: tudo que está com cliente, pelo prazo, e as entregas sem prova ----------
export async function listarNotas(env, u, opc = {}) {
  if (!podeVer(u)) throw new Erro(403, 'Sem acesso às notas e prazos.');
  const hoje = opc.hoje || hojeBR();
  const p = await params(env);
  const [comRes, notaRes, opRes, retRes, renRes, penRes, tenRes] = await env.DB.batch([
    env.DB.prepare(`
      SELECT k.*, c.codigo, c.tipo, t.nome tipo_nome, t.m3, cl.nome cliente_nome, cl.bairro cliente_bairro,
        cl.whatsapp cliente_whatsapp, cl.telefone cliente_telefone
      FROM comodatos k JOIN cilindros c ON c.id = k.cilindro_id JOIN cilindro_tipos t ON t.codigo = c.tipo JOIN clientes cl ON cl.id = k.cliente_id
      WHERE k.status = 'aberto' AND k.recolhido_em IS NULL AND c.localizacao = 'no_cliente' AND c.condicao_op != 'baixado'
    `),
    env.DB.prepare(`
      SELECT n.id, n.comodato_id, n.recebedor, n.status, o.numero os_numero, o.pedido_gestor
      FROM notas_assinadas n LEFT JOIN ordens_servico o ON o.id = n.os_id
      WHERE n.comodato_id IN (SELECT id FROM comodatos WHERE status = 'aberto') ORDER BY n.id
    `),
    env.DB.prepare(`
      SELECT op.comodato_id, o.numero os_numero, o.pedido_gestor FROM cilindro_operacoes op JOIN ordens_servico o ON o.id = op.os_id
      WHERE op.comodato_id IN (SELECT id FROM comodatos WHERE status = 'aberto') ORDER BY op.id
    `),
    env.DB.prepare(`
      SELECT r.cilindro_recolha_id, r.id parada_id, r.status, r.tipo, r.data_programada, o.numero os_numero
      FROM rotas_paradas r LEFT JOIN ordens_servico o ON o.id = r.os_id
      WHERE r.cilindro_recolha_id IS NOT NULL AND r.status NOT IN ('concluido','cancelado')
    `),
    env.DB.prepare(`SELECT id, comodato_id, contrato_id, dias, motivo FROM prorrogacao_pedidos WHERE status = 'pendente'`),
    env.DB.prepare(`
      SELECT n.id, n.pendencia, n.recebedor, n.registrado_em, o.numero os_numero, o.pedido_gestor, cl.nome cliente_nome, us.nome registrado_por_nome,
        r.tipo, ce.codigo cil_entrega, cr.codigo cil_recolha
      FROM notas_assinadas n
      LEFT JOIN ordens_servico o ON o.id = n.os_id LEFT JOIN clientes cl ON cl.id = n.cliente_id LEFT JOIN usuarios us ON us.id = n.registrado_por
      LEFT JOIN rotas_paradas r ON r.id = n.parada_id
      LEFT JOIN cilindros ce ON ce.id = r.cilindro_entrega_id LEFT JOIN cilindros cr ON cr.id = r.cilindro_recolha_id
      WHERE n.status = 'pendente' ORDER BY n.id
    `),
    env.DB.prepare(`SELECT comodato_id, resultado, em, obs FROM caca_tentativas WHERE comodato_id IN (SELECT id FROM comodatos WHERE status = 'aberto') ORDER BY id`),
  ]);
  const por = (rows, campo) => new Map((rows.results || []).filter((x) => x[campo]).map((x) => [Number(x[campo]), x]));
  const notas = por(notaRes, 'comodato_id');
  const oss = por(opRes, 'comodato_id');
  const retiradas = por(retRes, 'cilindro_recolha_id');
  const renovacoes = por(renRes, 'comodato_id');
  const contatos = por(tenRes, 'comodato_id');
  const itens = (comRes.results || []).map((k) => {
    const livre = k.regime === 'troca_livre';
    const limite = livre ? null : prazoComodato(k);
    const dias = limite ? diasEntre(hoje, limite) : null;
    const ret = retiradas.get(Number(k.cilindro_id)) || null;
    const ren = renovacoes.get(Number(k.id)) || null;
    const nota = notas.get(Number(k.id)) || null;
    const os = oss.get(Number(k.id)) || null;
    const contato = contatos.get(Number(k.id)) || null;
    const volta = voltaEm(contato);
    const esperando = volta && volta > hoje ? { resultado: contato.resultado, volta } : null;
    const situacao = ret || ren || esperando ? 'encaminhado' : dias == null ? 'no_prazo' : dias <= 0 ? 'resolver' : dias <= 3 ? 'vencendo' : 'no_prazo';
    return {
      comodato_id: k.id, cilindro_id: k.cilindro_id, codigo: k.codigo, tipo_nome: k.tipo_nome, m3: num(k.m3),
      cliente_id: k.cliente_id, cliente_nome: k.cliente_nome, cliente_bairro: k.cliente_bairro || '', whatsapp: k.cliente_whatsapp || k.cliente_telefone || '',
      entregue_em: k.entregue_em, limite, dias, situacao, saldo_diarias: livre ? 0 : contaCorrenteDiaria(k, hoje).saldo,
      nota_id: nota?.id || null, nota_status: nota?.status || null, recebedor: nota?.recebedor || null,
      os_numero: nota?.os_numero || os?.os_numero || null, pedido_gestor: nota?.pedido_gestor || os?.pedido_gestor || null,
      retirada: ret ? { os_numero: ret.os_numero, status: ret.status, data: ret.data_programada, tipo: ret.tipo } : null,
      renovacao: ren ? { id: ren.id, dias: ren.dias } : null, esperando,
    };
  }).sort((a, b) => (a.dias ?? 99999) - (b.dias ?? 99999) || a.cliente_nome.localeCompare(b.cliente_nome));
  const qtd = (s) => itens.filter((i) => i.situacao === s).length;
  const pendentes = penRes.results || [];
  return {
    hoje, itens, pendentes, estoque_lanca_antiga: estoqueLancaAntiga(p),
    resumo: { resolver: qtd('resolver'), vencendo: qtd('vencendo'), encaminhado: qtd('encaminhado'), no_prazo: qtd('no_prazo'), total: itens.length, sem_assinatura: pendentes.length },
  };
}

export async function verNota(env, u, id) {
  const n = await env.DB.prepare(`
    SELECT n.*, COALESCE(n.foto, r.foto_comprovante) foto_final, o.numero os_numero, o.pedido_gestor, cl.nome cliente_nome, us.nome registrado_por_nome, ur.nome resolvido_por_nome
    FROM notas_assinadas n
    LEFT JOIN rotas_paradas r ON r.id = n.parada_id LEFT JOIN ordens_servico o ON o.id = n.os_id
    LEFT JOIN clientes cl ON cl.id = n.cliente_id LEFT JOIN usuarios us ON us.id = n.registrado_por LEFT JOIN usuarios ur ON ur.id = n.resolvido_por
    WHERE n.id = ?
  `).bind(Number(id)).first();
  if (!n) throw new Erro(404, 'Nota não encontrada.');
  if (!podeVer(u) && Number(n.registrado_por) !== Number(u?.id)) throw new Erro(403, 'Sem acesso a esta nota.');
  const { foto, foto_final, ...resto } = n;
  return { ...resto, foto: foto_final || null };
}

// Coordenação resolve a entrega que voltou sem prova: foto da nota de papel assinada, ou motivo por escrito.
export async function resolverNota(env, u, id, b = {}) {
  if (!podeVer(u)) throw new Erro(403, 'Sem acesso para resolver esta nota.');
  const n = await env.DB.prepare(`SELECT id, status, os_id, recebedor FROM notas_assinadas WHERE id = ?`).bind(Number(id)).first();
  if (!n) throw new Erro(404, 'Nota não encontrada.');
  if (n.status !== 'pendente') throw new Erro(409, 'Esta nota já foi resolvida.');
  const foto = validarImagem(b.foto, 'Foto da nota', 450000);
  const motivo = limpo(b.motivo)?.slice(0, 300) || null;
  if (!foto && (!motivo || motivo.length < 4)) throw new Erro(400, 'Anexe a foto da nota assinada ou explique por que ela fica sem assinatura.');
  await env.DB.prepare(`UPDATE notas_assinadas SET status = 'arquivada', foto = COALESCE(?, foto), recebedor = COALESCE(?, recebedor), resolucao = ?, resolvido_por = ?, resolvido_em = datetime('now') WHERE id = ? AND status = 'pendente'`)
    .bind(foto, limpo(b.recebedor), motivo || 'Foto da nota assinada anexada', u.id, n.id).run();
  await registrar(env, u.id, 'nota_resolvida', `nota #${n.id}`, motivo || 'Foto da nota assinada anexada');
  return { ok: true };
}

// Cilindro que já está com cliente mas sem nota no sistema (balcão, por exemplo): anexa a foto da nota assinada.
export async function anexarNota(env, u, comodatoId, b = {}) {
  if (!podeVer(u)) throw new Erro(403, 'Sem acesso para anexar a nota.');
  const k = await env.DB.prepare(`SELECT id, cliente_id FROM comodatos WHERE id = ?`).bind(Number(comodatoId)).first();
  if (!k) throw new Erro(404, 'Cilindro com cliente não encontrado.');
  const foto = validarImagem(b.foto, 'Foto da nota', 450000);
  if (!foto) throw new Erro(400, 'Tire a foto da nota assinada.');
  const osId = await env.DB.prepare(`SELECT os_id FROM cilindro_operacoes WHERE comodato_id = ? AND os_id IS NOT NULL ORDER BY id DESC LIMIT 1`).bind(k.id).first('os_id');
  const r = await env.DB.prepare(`INSERT INTO notas_assinadas (os_id, comodato_id, cliente_id, recebedor, foto, status, registrado_por) VALUES (?,?,?,?,?,'arquivada',?)`)
    .bind(osId || null, k.id, k.cliente_id, limpo(b.recebedor), foto, u.id).run();
  await registrar(env, u.id, 'nota_arquivada', `comodato #${k.id}`, 'Foto da nota assinada anexada');
  return { ok: true, id: r.meta.last_row_id };
}

// Passa a pasta de papel para o sistema: cilindro sem localização + cliente + data da nota.
// Data passada é da gestão; o estoque lança enquanto a gestão deixar liberado (Jow, 28/12/2026).
// Entra SEM diária: cobrar o passado é decisão da gestão.
export async function lancarNotaAntiga(env, u, b = {}) {
  const p = await params(env);
  if (!u?.gestao && !(['estoque', 'operacao'].includes(u?.funcao) && estoqueLancaAntiga(p))) {
    await registrar(env, u?.id, 'acesso_negado', 'nota_antiga', 'Tentativa de lançar nota antiga sem liberação');
    throw new Erro(403, 'O lançamento de notas antigas não está liberado para você.');
  }
  const hoje = hojeBR();
  const data = String(b.data || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || Number.isNaN(Date.parse(data)) || somarDias(data, 0) !== data) throw new Erro(400, 'Informe a data que está na nota.');
  if (data > hoje) throw new Erro(400, 'A data da nota não pode ser no futuro.');
  const cl = await env.DB.prepare(`SELECT id, nome FROM clientes WHERE id = ?`).bind(Number(b.cliente_id || 0)).first();
  if (!cl) throw new Erro(400, 'Selecione o cliente.');
  const cod = limpo(b.codigo);
  if (!cod) throw new Erro(400, 'Informe o cilindro.');
  const cil = await env.DB.prepare(`SELECT id, codigo, propriedade, localizacao, condicao_op FROM cilindros WHERE upper(codigo) = upper(?) OR upper(trim(COALESCE(numero_gravado,''))) = upper(?)`).bind(cod, cod).first();
  if (!cil) throw new Erro(404, `Cilindro "${cod}" não encontrado.`);
  if (cil.propriedade !== 'play') throw new Erro(400, `O cilindro ${cil.codigo} não é da Play.`);
  if (cil.localizacao !== 'desconhecida' || cil.condicao_op === 'baixado') throw new Erro(409, `O cilindro ${cil.codigo} já tem lugar no sistema. Nota antiga é só para cilindro sem localização.`);
  const foto = validarImagem(b.foto, 'Foto da nota', 450000);
  const dias = num(p.dias_livres) || 5;
  const token = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const [upd, ins] = await env.DB.batch([
    env.DB.prepare(`UPDATE cilindros SET local = 'cliente', gas = 'cheio', localizacao = 'no_cliente', condicao_op = 'cheio', situacao_com = 'em_comodato', cliente_id = ?, ultima_mov_em = datetime('now') WHERE id = ? AND localizacao = 'desconhecida'`).bind(cl.id, cil.id),
    env.DB.prepare(`INSERT INTO comodatos (cilindro_id, cliente_id, entregue_em, dias_livres, diaria, regime, termo_token, entregue_por, obs)
      SELECT ?,?,?,?,0,'comodato',?,?,? WHERE NOT EXISTS (SELECT 1 FROM comodatos WHERE cilindro_id = ? AND status = 'aberto')`)
      .bind(cil.id, cl.id, data, dias, token, u.id, `Nota antiga da pasta${limpo(b.numero_nota) ? ` · nota ${limpo(b.numero_nota)}` : ''} · sem diária`, cil.id),
  ]);
  if (!upd.meta.changes || !ins.meta.changes) throw new Erro(409, `O cilindro ${cil.codigo} mudou de situação. Atualize a tela e tente de novo.`);
  const comodatoId = ins.meta.last_row_id;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO movimentos (cilindro_id, tipo, local_antes, local_depois, cliente_id, comodato_id, usuario_id, obs) VALUES (?,'entrega','conferir','cliente',?,?,?,?)`)
      .bind(cil.id, cl.id, comodatoId, u.id, `Nota antiga de ${data} passada da pasta para o sistema`),
    env.DB.prepare(`INSERT INTO notas_assinadas (comodato_id, cliente_id, foto, status, registrado_por, resolucao) VALUES (?,?,?,'arquivada',?,?)`)
      .bind(comodatoId, cl.id, foto, u.id, `Nota antiga da pasta${limpo(b.numero_nota) ? ` · nota ${limpo(b.numero_nota)}` : ''}`),
  ]);
  await registrar(env, u.id, 'nota_antiga_lancada', cil.codigo, `${cl.nome} · nota de ${data} · sem diária`);
  return { ok: true, comodato_id: comodatoId, codigo: cil.codigo };
}

export async function liberarNotaAntiga(env, u, b = {}) {
  if (!u?.gestao) throw new Erro(403, 'Só a gestão libera.');
  await env.DB.prepare(`INSERT OR REPLACE INTO parametros (chave, valor) VALUES ('notas_antigas_estoque', ?)`).bind(b.liberado ? '1' : '0').run();
  limparCacheParams(env);
  await registrar(env, u.id, 'nota_antiga_liberacao', 'estoque', b.liberado ? 'Liberado' : 'Bloqueado');
  return { ok: true, liberado: !!b.liberado };
}
