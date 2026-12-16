// Regras da rota em turnos (pedido do Jow, 14/12/2026). Funções puras, sem banco.
//
// O dia tem duas rotas: MANHÃ e TARDE. Cada uma tem:
//   - CORTE: hora limite para o pedido estar pronto (separado e contrato assinado; a nota só se a gestão ligar
//     "Entrega precisa de nota?" — desligada por padrão desde 16/12/2026 20:32, pedido do Jow);
//   - FIM: hora até a qual o motorista entrega.
// No corte, o pedido que não está pronto passa sozinho para a próxima rota, com o motivo registrado.
// A rota sai com o que está pronto: um pedido não segura o outro.
// Domingo não tem rota. Sábado só se a gestão ligar a rota de sábado (padrão: sem rota, "no sábado a Play não atende").
import { somarDias } from './regras.js';

export const TURNOS = ['manha', 'tarde'];
export const NOME_TURNO = { manha: 'Manhã', tarde: 'Tarde' };
export const NOME_FALTA = { nota: 'nota', separacao: 'separação', contrato: 'contrato assinado' };

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function horaValida(v) {
  return HHMM.test(String(v ?? '').trim());
}

function hora(v, padrao) {
  const s = String(v ?? '').trim();
  return HHMM.test(s) ? s : padrao;
}

export function minutosDoDia(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

export function regrasRota(p = {}) {
  return {
    manha: { corte: hora(p.rota_manha_corte, '10:00'), fim: hora(p.rota_manha_fim, '12:00') },
    tarde: { corte: hora(p.rota_tarde_corte, '14:00'), fim: hora(p.rota_tarde_fim, '18:00') },
    sabado: String(p.rota_sabado || 'nao') === 'manha' ? 'manha' : 'nao',
    nota_retirada: String(p.nota_exige_retirada ?? '0') === '1',
    nota_entrega: String(p.nota_exige_entrega ?? '0') === '1',
  };
}

// Confere a coerência dos horários antes de salvar (corte antes do fim; manhã antes da tarde).
export function validarRegrasRota(r) {
  const m = r.manha;
  const t = r.tarde;
  if (minutosDoDia(m.corte) >= minutosDoDia(m.fim)) return 'O corte da manhã precisa ser antes do fim das entregas da manhã.';
  if (minutosDoDia(t.corte) >= minutosDoDia(t.fim)) return 'O corte da tarde precisa ser antes do fim das entregas da tarde.';
  if (minutosDoDia(m.corte) >= minutosDoDia(t.corte)) return 'O corte da manhã precisa ser antes do corte da tarde.';
  return null;
}

// Agora no horário de Curitiba (UTC-3, sem horário de verão): { data: 'AAAA-MM-DD', hora: 'HH:MM' }.
export function agoraLocal(ms = Date.now()) {
  const iso = new Date(ms - 3 * 3600 * 1000).toISOString();
  return { data: iso.slice(0, 10), hora: iso.slice(11, 16) };
}

// Converte timestamp UTC do banco ('AAAA-MM-DD HH:MM:SS') para { data, hora } em Curitiba.
export function localDeUtc(ts) {
  const s = String(ts || '').trim();
  if (!s) return null;
  const ms = Date.parse(s.includes('T') ? s : s.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(ms)) return null;
  return agoraLocal(ms);
}

export function diaSemana(data) {
  const [a, m, d] = String(data).split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d)).getUTCDay();
}

export function turnosDoDia(data, regras) {
  const dow = diaSemana(data);
  if (dow === 0) return [];
  if (dow === 6) return regras.sabado === 'manha' ? ['manha'] : [];
  return ['manha', 'tarde'];
}

// 'aberta' (antes do corte), 'fechada' (corte passou, rota ainda entregando) ou 'encerrada' (passou do fim).
export function situacaoJanela(data, turno, agora, regras) {
  if (data > agora.data) return 'aberta';
  if (data < agora.data) return 'encerrada';
  const j = regras[turno] || regras.manha;
  const h = minutosDoDia(agora.hora);
  if (h < minutosDoDia(j.corte)) return 'aberta';
  if (h < minutosDoDia(j.fim)) return 'fechada';
  return 'encerrada';
}

function depoisDe(data, turno, ref) {
  if (!ref) return true;
  if (data !== ref.data) return data > ref.data;
  return TURNOS.indexOf(turno) > TURNOS.indexOf(ref.turno || 'manha');
}

// Primeira rota que ainda aceita pedido (o corte não passou). Com `aPartirDe`, só rotas depois dela.
export function proximaJanela(agora, regras, aPartirDe = null) {
  let data = agora.data;
  for (let i = 0; i < 21; i++) {
    for (const t of turnosDoDia(data, regras)) {
      if (!depoisDe(data, t, aPartirDe)) continue;
      if (situacaoJanela(data, t, agora, regras) === 'aberta') return { data, turno: t };
    }
    data = somarDias(data, 1);
  }
  return { data: somarDias(agora.data, 1), turno: 'manha' };
}

export function dataBR(d) {
  return String(d || '').slice(0, 10).split('-').reverse().join('/');
}

export function nomeJanela(data, turno, agora = null) {
  const nome = (NOME_TURNO[turno] || turno).toLowerCase();
  if (agora && data === agora.data) return `${nome} de hoje`;
  if (agora && data === somarDias(agora.data, 1)) return `${nome} de amanhã`;
  return `${nome} de ${dataBR(data)}`;
}

// Pode agendar nesta rota agora? (a gestão pode encaixar numa rota que já fechou, com motivo)
export function validarJanela(data, turno, agora, regras) {
  if (!TURNOS.includes(turno)) return { ok: false, erro: 'Escolha o turno da rota: manhã ou tarde.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(data || ''))) return { ok: false, erro: 'Informe a data da rota.' };
  if (!turnosDoDia(data, regras).includes(turno)) {
    const dow = diaSemana(data);
    const dia = dow === 0 ? 'domingo' : dow === 6 ? 'sábado' : 'este dia';
    return { ok: false, erro: dow === 6 && turno === 'tarde' && regras.sabado === 'manha'
      ? 'No sábado só tem rota de manhã.'
      : `Não tem rota no ${dia}.`, sem_rota: true };
  }
  const sit = situacaoJanela(data, turno, agora, regras);
  if (sit !== 'aberta') {
    const prox = proximaJanela(agora, regras);
    return {
      ok: false,
      fechada: true,
      erro: `A rota da ${nomeJanela(data, turno, agora)} fechou às ${regras[turno].corte}. Próxima rota: ${nomeJanela(prox.data, prox.turno, agora)}.`,
      proxima: prox,
    };
  }
  return { ok: true };
}

export function minutosParaCorte(data, turno, agora, regras) {
  if (data !== agora.data) return null;
  return minutosDoDia((regras[turno] || regras.manha).corte) - minutosDoDia(agora.hora);
}

// Conferência do pedido antes de sair. `os` resumida:
// { tipos: ['entrega'|'troca'|'retirada'...], tem_extras, exige_contrato, contrato_ok, nota_status, separado_em }
export function checklistOS(os, regras) {
  const tipos = os.tipos || [];
  const levaAlgo = tipos.some((t) => t === 'entrega' || t === 'troca') || !!os.tem_extras;
  const notaExigida = (levaAlgo && !!regras.nota_entrega) || (tipos.includes('retirada') && !!regras.nota_retirada);
  const contrato = os.exige_contrato ? (os.contrato_ok ? 'ok' : 'pendente') : 'nao_se_aplica';
  const nota = notaExigida ? (['emitida', 'dispensada'].includes(os.nota_status) ? 'ok' : 'pendente') : 'nao_se_aplica';
  const separacao = levaAlgo ? (os.separado_em ? 'ok' : 'pendente') : 'nao_se_aplica';
  const faltando = [];
  if (nota === 'pendente') faltando.push('nota');
  if (separacao === 'pendente') faltando.push('separacao');
  if (contrato === 'pendente') faltando.push('contrato');
  return { contrato, nota, separacao, faltando, pronto: faltando.length === 0 };
}

export function textoFaltando(faltando = []) {
  const nomes = faltando.map((f) => NOME_FALTA[f] || f);
  if (!nomes.length) return '';
  if (nomes.length === 1) return `faltou ${nomes[0]}`;
  return `faltou ${nomes.slice(0, -1).join(', ')} e ${nomes[nomes.length - 1]}`;
}

export function etapaOS(status, chk) {
  if (status === 'cancelada') return 'cancelada';
  if (status === 'concluida') return 'entregue';
  if (status === 'em_rota') return 'na_rua';
  return chk?.pronto ? 'pronto' : 'preparar';
}

// O que o relógio faz com um pedido aberto da rota. Retorna null (fica onde está)
// ou { data, turno, tipo: 'corte' | 'nao_saiu' | 'atrasado', motivo }.
//  - corte: o corte passou e o pedido não estava pronto;
//  - nao_saiu: estava pronto, mas a rota terminou e ele não saiu;
//  - atrasado: era de um dia que já passou.
export function decidirCorte(os, chk, agora, regras) {
  if (!os || os.status !== 'aberta' || !os.data_prevista) return null;
  const turno = TURNOS.includes(os.turno) ? os.turno : 'manha';
  const data = os.data_prevista;
  const sit = situacaoJanela(data, turno, agora, regras);
  if (sit === 'aberta') return null;
  const chave = `${data}|${turno}`;
  if (sit === 'fechada' && (chk.pronto || os.excecao_janela === chave)) return null;
  const destino = proximaJanela(agora, regras, { data, turno });
  let tipo;
  let motivo;
  if (data < agora.data) {
    tipo = 'atrasado';
    motivo = chk.pronto ? 'ficou de um dia anterior' : `ficou de um dia anterior (${textoFaltando(chk.faltando)})`;
  } else if (chk.pronto) {
    tipo = 'nao_saiu';
    motivo = 'estava pronto e não saiu na rota';
  } else {
    tipo = 'corte';
    motivo = textoFaltando(chk.faltando);
  }
  return { ...destino, tipo, motivo, faltando: chk.faltando };
}
