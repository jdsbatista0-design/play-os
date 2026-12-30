# Robô de cliques: entra como cada função, abre cada tela e clica em tudo, até dentro das janelas.
# Anota toda recusa do servidor, erro de tela e botão que não faz nada. O banco volta ao início depois de cada ação.
# Uso: python3 teste/robo/robo.py <porta> <funcao> [saida.json]   (servidor: ROBO=1 PORT=<porta> node scripts/demo_servidor.mjs --regen)
import sys, json, os, re, time, urllib.request
from playwright.sync_api import sync_playwright
PORTA, QUEM = sys.argv[1], sys.argv[2]; SAIDA = sys.argv[3] if len(sys.argv) > 3 else f'/tmp/robo_{QUEM}.json'
B = f'http://127.0.0.1:{PORTA}'
get = lambda p: urllib.request.build_opener(urllib.request.ProxyHandler({})).open(B + p).read()
TELAS = {
 'hoje': "ir('inicio')", 'hoje_equipe': "ir('inicio');S.centralDono='';carregar('inicio')", 'producao': "ir('producao','esteira')", 'producao_cil': "ir('producao','esteira');setTimeout(()=>{[...document.querySelectorAll('button')].find(b=>/Esteira Cilindros/.test(b.innerText))?.click()},500)",
 'expedicao': "S.modoMotorista=false;ir('rotas','dia')", 'motorista': "S.modoMotorista=true;ir('rotas','dia')", 'os': "S.osStatus='todas';ir('rotas','os')", 'notas': "S.notasFiltro='todas';S.modoMotorista=false;ir('rotas','notas')",
 'andamento': "abrirAndamento()", 'cilindros': "S.gvModo='lista';ir('cilindros','frota')", 'caca': "ir('cilindros','caca')", 'clientes': "ir('clientes','clientes')", 'contratos': "S.ctrSit='abertos';ir('clientes','contratos')", 'vencidos': "S.ctrSit='atrasado';ir('clientes','contratos')",
}
TELAS.update({
 'v_nova': "nvNovo();ir('vendas','nova')", 'v_lista': "ir('vendas','pedidos')", 'v_aprov': "ir('vendas','aprovacoes')", 'v_rotina': "S.crmSub='rotina';ir('comercial')", 'v_resultado': "S.crmSub='resultado';ir('comercial')",
 'v_indicadores': "S.crmSub='indicadores';ir('comercial')", 'v_carteira': "S.crmSub='carteira';ir('comercial')", 'v_funil': "S.crmSub='funil';ir('comercial')", 'v_metas': "S.crmSub='metas';ir('comercial')",
 'v_estoque': "S.estSub='saldos';ir('estoque')", 'v_contagem': "S.estSub='inventario';ir('estoque')", 'v_giro': "S.estSub='analise';ir('estoque')", 'v_fila': "ir('fila')", 'v_regras': "ir('pricing');setTimeout(modalRegrasComerciais,900)", 'v_reajuste': "ir('pricing');setTimeout(modalReajusteProdutos,900)"})
if QUEM == 'wagner': TELAS = {'motorista': TELAS['motorista']}
if QUEM == 'karen': [TELAS.pop(k) for k in ('expedicao', 'motorista', 'os', 'notas', 'cilindros', 'caca', 'hoje_equipe')]
if QUEM in ('alvaro', 'alzira'): TELAS.pop('hoje_equipe')
if len(sys.argv) > 4: TELAS = {k: v for k, v in TELAS.items() if k in sys.argv[4].split(',')}
IGNORA = re.compile(r'^(sair|imprimir|csv|exportar|ler qr|bipar|identificar|fechar|cancelar|voltar|✕.*|↻.*|.*maps.*|waze|📷.*)$', re.I)
LISTA = r"""(raiz)=>{const r=raiz?['confirm-root','submodal-root','modal-root'].map(i=>document.getElementById(i)).find(e=>e&&e.innerHTML.trim()):document.getElementById('root');if(!r)return [];
 const vis=e=>{const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&getComputedStyle(e).visibility!=='hidden'};
 return [...r.querySelectorAll('button,[onclick]')].filter(e=>vis(e)&&!e.disabled&&!e.closest('aside,nav,header')&&!e.classList.contains('backdrop')&&!/^event\.stop/.test(e.getAttribute('onclick')||'')).map((e,i)=>{
  let s='',p=e;while(p&&p!==r){const m=(p.innerText||'').match(/S\d\d [^\n·]+/g);if(m){s=new Set(m).size===1?m[0]:'';break}p=p.parentElement}
  return {k:(e.getAttribute('onclick')||'')+'|'+(e.id||'')+'|'+(e.innerText||e.getAttribute('aria-label')||'').trim().slice(0,60),t:(e.innerText||e.getAttribute('aria-label')||'').replace(/\s+/g,' ').trim().slice(0,60),s:s.trim()}})}"""
CLICA = LISTA.replace(".map((e,i)=>{", ".some((e)=>{").replace("(raiz)=>{", "([raiz,k])=>{").replace("return [];", "return false;")
CLICA = CLICA[:CLICA.index("  let s=''")] + "const q=(e.getAttribute('onclick')||'')+'|'+(e.id||'')+'|'+(e.innerText||e.getAttribute('aria-label')||'').trim().slice(0,60);if(q!==k)return false;e.click();return true})}"
PREENCHE = r"""()=>{const r=['confirm-root','submodal-root','modal-root'].map(i=>document.getElementById(i)).find(e=>e&&e.innerHTML.trim());if(!r)return;
 for(const e of r.querySelectorAll('input,select,textarea')){if(e.disabled||e.value&&e.type!=='number'||['checkbox','radio','file','hidden'].includes(e.type))continue;const b=e.getBoundingClientRect();if(!b.width)continue;
  if(/buscar|cliente, os|código do cilindro/i.test(e.placeholder||''))continue;
  if(e.tagName==='SELECT'){const o=[...e.options].find(o=>o.value);if(o)e.value=o.value}else if(e.type==='number'){if(!e.value)e.value=Math.min(Number(e.max)||20,Math.max(Number(e.min)||0,20))}else if(e.type==='date')e.value=new Date().toISOString().slice(0,10);else if(e.type==='time')e.value='10:00';else e.value=/nome|recebeu|retirou/i.test((e.name||'')+(e.placeholder||''))?'Maria Robô':/pedido/i.test((e.name||'')+(e.placeholder||''))?'R999':'Teste do robô';
  e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))}
 const c=r.querySelector('canvas#cpar-ass');if(c&&!c._r){c._r=1;const b=c.getBoundingClientRect(),ev=(t,x,y)=>c.dispatchEvent(new PointerEvent(t,{bubbles:true,clientX:b.left+x,clientY:b.top+y,pointerId:1}));const mv=(t,x,y)=>c.dispatchEvent(new MouseEvent(t,{bubbles:true,clientX:b.left+x,clientY:b.top+y}));ev('pointerdown',20,30);mv('mousedown',20,30);for(let i=0;i<14;i++){ev('pointermove',20+i*10,30+(i%3)*20);mv('mousemove',20+i*10,30+(i%3)*20)}ev('pointerup',160,40);window.dispatchEvent(new MouseEvent('mouseup'))}}"""
achados, contagem = [], {'cliques': 0}
with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    cx = br.new_context(viewport={'width': 1280, 'height': 900}); pg = cx.new_page()
    log = {'http': [], 'js': [], 'post': 0, 'req': 0}
    def resp(r):
        if '/api/' not in r.url: return
        log['req'] += 1
        if r.request.method != 'GET': log['post'] += 1
        if r.status >= 400:
            try: e = r.json().get('erro')
            except Exception: e = '?'
            log['http'].append(f"{r.status} {r.request.method} {r.url.replace(B, '')}: {e}")
    pg.on('response', resp); pg.on('pageerror', lambda e: log['js'].append(str(e)[:200])); pg.on('popup', lambda p: p.close())
    pg.goto(B); pg.fill('input[type=email]', f'{QUEM}@demo.local'); pg.fill('input[type=password]', 'demo1234'); pg.keyboard.press('Enter'); pg.wait_for_timeout(1500)
    get('/__marca')
    def quieto(ms=130):
        for _ in range(40):
            a = log['req']; pg.wait_for_timeout(ms)
            if a == log['req'] and not pg.evaluate("window._pend||0"): return
    cx.add_init_script("window.open=(u)=>{window._abriu=u;return {document:{write(){},close(){}},focus(){},close(){}}};const _f=window.fetch;window._pend=0;window.fetch=async(...a)=>{window._pend++;try{return await _f(...a)}finally{window._pend--}};window.print=()=>{window._abriu='print'};Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{}}});")
    def abre(js):
        pg.goto(B + '/'); quieto(); pg.evaluate(f"()=>{{{js}}}"); quieto(200)
        pg.evaluate("()=>{window._t=[];const o=window.toast;window.toast=(m,t)=>{window._t.push([t||'',m]);return o(m,t)}}")
    def zera(): log['http'], log['js'], log['post'] = [], [], 0
    estado = lambda: pg.evaluate("()=>[location.hash,document.getElementById('modal-root').innerHTML.length,(document.getElementById('submodal-root')||{innerHTML:''}).innerHTML.length,(document.getElementById('confirm-root')||{innerHTML:''}).innerHTML.length,document.getElementById('root').innerHTML.length,window._abriu||''].join('~')")
    tem_janela = lambda: pg.evaluate("()=>['confirm-root','submodal-root','modal-root'].some(i=>(document.getElementById(i)||{innerHTML:''}).innerHTML.trim())")
    def passo(janela, k):
        if janela: pg.evaluate(PREENCHE)
        ok = pg.evaluate(CLICA, [janela, k]); quieto(); contagem['cliques'] += 1; return ok
    def anota(tela, trilha, sit, antes):
        t = pg.evaluate("()=>window._t||[]"); erros = [m for (c, m) in t if c == 'err']
        depois = estado(); d = {'tela': tela, 'sit': sit, 'trilha': trilha}
        if log['http']: achados.append({**d, 'tipo': 'recusa', 'msg': log['http'][-1]})
        elif log['js']: achados.append({**d, 'tipo': 'js', 'msg': log['js'][0]})
        elif erros: achados.append({**d, 'tipo': 'aviso', 'msg': erros[-1]})
        elif antes == depois and not log['post'] and not t: achados.append({**d, 'tipo': 'nada', 'msg': 'sem efeito'})
    vistos_janela = set()
    norm = lambda k: re.sub(r"PB-\d+|OS-\d+|CTR-[\d-]+|\d+", '#', re.sub(r"'S\d\d [^']*'", "'C'", k))
    t0 = time.time()
    for tela, js in TELAS.items():
        abre(js); raiz_janela = tela == 'andamento'
        itens = pg.evaluate(LISTA, raiz_janela); vistos, fila = set(), []
        for it in itens:
            c = (norm(it['k']), it['s'])
            if IGNORA.match(it['t']) or c in vistos: continue
            vistos.add(c); fila.append(it)
        sujo = False
        for it in fila:
            try:
                abre(js) if sujo or True else None
                zera(); a = estado()
                if not passo(raiz_janela, it['k']): continue
                anota(tela, [it['t']], it['s'], a); post = log['post']
                if post: get('/__volta')
                if post or not tem_janela(): continue
                sub = pg.evaluate(LISTA, True); vs = set()
                for s in sub:
                    c = (norm(s['k']), it['s'], pg.evaluate("()=>document.querySelector('#modal-root h3')?.innerText.replace(/\\d+/g,'#')||''") if False else norm(it['k']))
                    if IGNORA.match(s['t']) or c in vistos_janela: continue
                    vistos_janela.add(c)
                    abre(js)
                    if not passo(raiz_janela, it['k']): break
                    zera(); a = estado()
                    if not passo(True, s['k']): continue
                    tr = [it['t'], s['t']]
                    # confirmação ou janela seguinte: preenche e segue pelo botão principal
                    for _ in range(3):
                        if log['post'] or log['http'] or not tem_janela() or estado() == a: break
                        pr = pg.evaluate("()=>{const r=['confirm-root','submodal-root','modal-root'].map(i=>document.getElementById(i)).find(e=>e&&e.innerHTML.trim());const b=r&&[...r.querySelectorAll('.df button,button.lg')].filter(e=>!e.disabled&&/pri|ok|danger-solid/.test(e.className)).pop();return b?(b.getAttribute('onclick')||'')+'|'+(b.id||'')+'|'+b.innerText.trim().slice(0,60):null}")
                        if not pr or IGNORA.match(pr.split('|')[-1]): break
                        b4 = estado(); passo(True, pr); tr.append(pr.split('|')[-1])
                        if estado() == b4: break
                    anota(tela, tr, it['s'] or s['s'], a)
                    if log['post']: get('/__volta')
            except Exception as e:
                achados.append({'tela': tela, 'sit': it['s'], 'trilha': [it['t']], 'tipo': 'robo', 'msg': str(e)[:160]}); get('/__volta')
        print(QUEM, tela, len(fila), 'botões', contagem['cliques'], 'cliques', int(time.time() - t0), 's', len(achados), 'achados', flush=True)
        json.dump(achados, open(SAIDA, 'w'), ensure_ascii=False, indent=1)
