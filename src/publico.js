// Páginas abertas sem login: termo de responsabilidade (cliente aceita pelo link) e convite de acesso.
import { html, esc } from './util.js';
import { FUNCOES, conviteValido } from './acesso.js';
import { termoPublico } from './saidas.js';
import { docFormatado } from './regras.js';

const CSS = `*{box-sizing:border-box}body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f2f5f8;color:#14212b}
main{max-width:680px;margin:0 auto;padding:16px 16px 40px}
header{display:flex;gap:14px;align-items:center;margin-bottom:14px;background:#0E4C64;color:#fff;padding:14px 16px;border-radius:16px}
header img{height:54px;background:#fff;border-radius:10px;padding:4px}h1{font-size:18px;margin:0}.sub{opacity:.85;font-size:13px;margin-top:2px}
h2{font-size:17px;color:#0E4C64;margin:0 0 6px}
.resumo{display:grid;grid-template-columns:1fr 1fr;gap:10px;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:14px;margin-bottom:12px;font-size:15px}
.resumo b{display:block;font-size:12px;color:#64748b;font-weight:600}
pre{white-space:pre-wrap;font-family:inherit;font-size:15px;line-height:1.55;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:16px;margin:0}
form{background:#fff;border:2px solid #F58220;border-radius:16px;padding:16px;margin-top:14px}
label{display:block;margin:12px 0;font-weight:600;font-size:14px}
input:not([type=checkbox]){display:block;width:100%;margin-top:6px;padding:12px;font-size:16px;border:1px solid #cbd5e1;border-radius:10px}
.chk{display:flex;gap:10px;align-items:flex-start;font-weight:500}.chk input{width:24px;height:24px;flex:none;accent-color:#0E4C64}
button{width:100%;padding:15px;font-size:16px;font-weight:700;border:0;border-radius:12px;background:#0E4C64;color:#fff;cursor:pointer}
button:disabled{opacity:.6}button.sec{background:#fff;color:#0E4C64;border:1px solid #0E4C64;margin-top:12px}
.ok{background:#e6f6ee;border:1px solid #9ad7b3;padding:14px;border-radius:12px;color:#065f3b;margin-top:12px;line-height:1.5}
.aviso{background:#fef3e2;border:1px solid #f5c98a;padding:14px;border-radius:12px;color:#7a3e05;margin-top:12px}#msg{color:#b42318;min-height:20px}
@media print{body{background:#fff}header{background:#fff;color:#000;border:1px solid #ccc}button,form{display:none}pre,.resumo{border:0;padding:0}}`;

function pagina(titulo, corpo) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(titulo)} — Play Balão</title><link rel="icon" href="/logo.png"><style>${CSS}</style></head>
<body><main>${corpo}</main></body></html>`;
}

export async function paginaTermo(env, token) {
  const s = await termoPublico(env, token);
  if (!s) return html(pagina('Termo', '<p>Termo não encontrado.</p>'), 404);
  const itens = (await env.DB.prepare(`SELECT i.tipo, f.codigo FROM saida_itens i LEFT JOIN frota f ON f.id = i.cilindro_id
    WHERE i.saida_id = ? AND i.situacao IN ('separado','na_rua','devolvido','perdido') ORDER BY i.id`).bind(s.id).all()).results;
  const topo = `<header><img src="/logo.png" alt="Play Balão"><div><h1>Termo de responsabilidade de cilindro</h1><div class="sub">Fly Balão Gás Hélio Ltda. · Play Balão</div></div></header>
  <div class="resumo"><div><b>Cliente</b>${esc(s.cliente_nome)}</div><div><b>Pedido</b>S-${s.id}</div>
  <div style="grid-column:1/-1"><b>Cilindro(s)</b>${esc(itens.map((i) => `${i.codigo || '?'} (${i.tipo})`).join(', ') || '—')}</div></div>`;
  if (['cancelada'].includes(s.status)) return html(pagina('Termo', `${topo}<div class="aviso">Este pedido foi cancelado. O termo não vale mais.</div>`));
  if (!s.termo_texto) return html(pagina('Termo', `${topo}<div class="aviso">O termo deste pedido foi atualizado. Peça o link novo para a Play Balão.</div>`));
  let fim;
  if (s.aceite_em) {
    const modo = s.aceite_modo === 'papel' ? 'assinado no papel' : 'aceito eletronicamente';
    fim = `<div class="ok"><b>Termo ${modo}</b> por ${esc(s.aceite_nome)}${s.aceite_doc ? ` (${esc(s.aceite_doc)})` : ''} em ${esc(String(s.aceite_em).slice(8, 10))}/${esc(String(s.aceite_em).slice(5, 7))}/${esc(String(s.aceite_em).slice(0, 4))} às ${esc(String(s.aceite_em).slice(11, 16))} (horário de Brasília)${s.aceite_ip ? `, endereço de acesso ${esc(s.aceite_ip)}` : ''}.</div>
    <button class="sec" onclick="print()">Salvar em PDF / imprimir</button>`;
  } else if (s.status === 'encerrada') {
    fim = '<div class="aviso">Este pedido já foi encerrado.</div>';
  } else {
    const doc = s.cliente_documento ? docFormatado(s.cliente_documento) : '';
    fim = `<form id="f"><h2>Aceite</h2>
      <label>Nome completo<input name="nome" required minlength="5" autocomplete="name"></label>
      <label>CPF ou CNPJ<input name="documento" required inputmode="numeric" value="${esc(doc)}"></label>
      <label class="chk"><input type="checkbox" name="aceito" required> <span>Li e concordo com o termo de responsabilidade acima.</span></label>
      <button>Aceitar o termo</button><p id="msg"></p></form>
      <script>
      document.getElementById('f').onsubmit=async(e)=>{e.preventDefault();const f=e.target,bt=f.querySelector('button');bt.disabled=true;document.getElementById('msg').textContent='';
      try{const r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json','X-PB':'1'},body:JSON.stringify({nome:f.nome.value,documento:f.documento.value,aceito:f.aceito.checked})});
      const j=await r.json();if(r.ok){location.reload()}else{bt.disabled=false;document.getElementById('msg').textContent=j.erro||'Não foi possível registrar.'}}
      catch(x){bt.disabled=false;document.getElementById('msg').textContent='Sem conexão. Tente de novo.'}};
      </script>`;
  }
  return html(pagina(`Termo S-${s.id}`, `${topo}<pre>${esc(s.termo_texto)}</pre>${fim}`));
}

export async function paginaConvite(env, token) {
  const c = await conviteValido(env, token);
  const corpo = c
    ? `<header><img src="/logo.png" alt="Play Balão"><div><h1>Acesso ao sistema de cilindros</h1><div class="sub">Play Balão</div></div></header>
      <p>Olá, <b>${esc(c.nome)}</b>! Crie seu acesso (${esc((FUNCOES[c.funcao] || {}).nome || c.funcao)}).</p>
      <form id="f" style="border-color:#0E4C64"><label>Seu e-mail<input name="email" type="email" required autocomplete="email"></label>
      <label>Crie uma senha<input name="senha" type="password" required minlength="6" autocomplete="new-password"></label>
      <label>Repita a senha<input name="senha2" type="password" required minlength="6" autocomplete="new-password"></label>
      <button>Criar meu acesso</button><p id="msg"></p></form>
      <script>document.getElementById('f').onsubmit=async(e)=>{e.preventDefault();const f=e.target;const b=Object.fromEntries(new FormData(f));
      const r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json','X-PB':'1'},body:JSON.stringify(b)});const j=await r.json();
      if(r.ok){location.href='/'}else{document.getElementById('msg').textContent=j.erro||'Não foi possível criar.'}};</script>`
    : '<header><img src="/logo.png" alt="Play Balão"><div><h1>Convite</h1></div></header><div class="aviso">Este convite não vale mais. Peça um novo para a gestão.</div>';
  return html(pagina('Acesso', corpo));
}
