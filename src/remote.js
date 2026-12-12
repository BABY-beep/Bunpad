// Phone remote: a tiny web server on your Wi-Fi. The phone opens http://<pc-ip>:<port>/r/<token>/
// Only devices that know the secret link can use it; it only runs while the switch is on.
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const QRCode = require('qrcode');

let server = null, port = 0, token = '', handlers = null, status = { playing: '', fx: [], hotkeysOn: true };

function lanIps() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/vEthernet|VirtualBox|VMware|WSL|Hyper-V|Loopback|ZeroTier|Tailscale|Docker/i.test(name)) continue;
      out.push(a.address);
    }
  }
  // home routers first
  return out.sort((a, b) => (b.startsWith('192.168.') - a.startsWith('192.168.')) || (b.startsWith('10.') - a.startsWith('10.')));
}

function newToken() { return crypto.randomBytes(9).toString('base64url'); }

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    let d = ''; req.on('data', c => { d += c; if (d.length > 10000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
  });
}

async function onRequest(req, res) {
  const url = new URL(req.url, 'http://x');
  const parts = url.pathname.split('/').filter(Boolean);   // ['r', token, ...rest]
  if (parts[0] !== 'r' || parts[1] !== token) return send(res, 404, 'Not found', 'text/plain');
  const rest = parts.slice(2).join('/');
  try {
    if (req.method === 'GET' && (rest === '' || rest === 'index.html')) return send(res, 200, PAGE, 'text/html');
    if (req.method === 'GET' && rest === 'api/board') return send(res, 200, handlers.board());
    if (req.method === 'GET' && rest === 'api/status') return send(res, 200, status);
    if (req.method === 'POST' && rest.startsWith('api/')) {
      const body = await readBody(req);
      const action = rest.slice(4);
      if (!['play', 'stop', 'fx', 'clearfx', 'hotkeys', 'speed'].includes(action)) return send(res, 400, { error: 'bad action' });
      handlers.action(action, body);
      return send(res, 200, { ok: true });
    }
  } catch (e) { return send(res, 500, { error: String(e.message || e) }); }
  return send(res, 404, 'Not found', 'text/plain');
}

async function start(opts) {
  handlers = opts.handlers;
  token = opts.token || newToken();
  if (server) await stop();
  server = http.createServer(onRequest);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port || 0, '0.0.0.0', resolve);
  }).catch(async (e) => {
    if (opts.port) { // port taken: let the OS pick one
      server = http.createServer(onRequest);
      await new Promise((r, j) => { server.once('error', j); server.listen(0, '0.0.0.0', r); });
    } else throw e;
  });
  port = server.address().port;
  return info();
}

async function stop() {
  if (!server) return;
  await new Promise(r => server.close(() => r()));
  server = null; port = 0;
}

async function info() {
  if (!server) return { running: false };
  const ips = lanIps();
  const url = ips.length ? `http://${ips[0]}:${port}/r/${token}/` : '';
  return { running: true, port, token, url, ips, qr: url ? await QRCode.toDataURL(url, { margin: 1, width: 320, color: { dark: '#2a1b38', light: '#ffffff' } }) : '' };
}

function setStatus(s) { status = { ...status, ...s }; }

// the phone page (self-contained)
const PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<meta name="theme-color" content="#16131d"><title>BunPad remote</title>
<style>
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#16131d;color:#f4effa;padding-bottom:84px}
header{position:sticky;top:0;z-index:2;background:#16131dee;backdrop-filter:blur(10px);padding:12px 14px 8px;border-bottom:1px solid #2e2840}
.top{display:flex;align-items:center;gap:10px}
.logo{font-weight:900;font-size:19px;background:linear-gradient(135deg,#ffb3d9,#c3a8ff);-webkit-background-clip:text;color:transparent}
.np{flex:1;font-size:12.5px;color:#c9c0d8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right}
input{width:100%;margin-top:10px;padding:10px 12px;border-radius:12px;border:1px solid #2e2840;background:#1e1a28;color:#f4effa;font-size:15px}
.cats,.fx{display:flex;gap:6px;overflow-x:auto;padding:8px 0 2px;scrollbar-width:none}
.cats::-webkit-scrollbar,.fx::-webkit-scrollbar{display:none}
.chip{flex:none;border:1px solid #2e2840;background:#1e1a28;color:#c9c0d8;border-radius:99px;padding:6px 12px;font-size:13px;font-weight:700}
.chip.on{background:linear-gradient(135deg,#ffb3d9,#c3a8ff);color:#2a1b38;border:0}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:9px;padding:12px}
.pad{position:relative;min-height:96px;border-radius:16px;padding:10px;border:1px solid #2e2840;background:linear-gradient(160deg,var(--c) -60%,#262133 70%);display:flex;flex-direction:column;gap:6px;font-weight:800;font-size:13px;color:#f4effa;text-align:left;word-break:break-word}
.pad:active{transform:scale(.95)}
.pad .i{width:34px;height:34px;border-radius:11px;background:var(--c);color:#2a1b38;display:grid;place-items:center;font-size:18px}
.pad.hit{box-shadow:0 0 0 2px var(--c),0 0 20px var(--c)}
.bar{position:fixed;left:0;right:0;bottom:0;display:flex;gap:8px;padding:12px;background:#16131dee;backdrop-filter:blur(10px);border-top:1px solid #2e2840}
.bar button{flex:1;border:0;border-radius:14px;padding:14px;font-size:15px;font-weight:900;color:#2a1b38;background:linear-gradient(135deg,#ffb3d9,#c3a8ff)}
.bar .sec{background:#262133;color:#f4effa;border:1px solid #2e2840}
.err{padding:30px;text-align:center;color:#ffb3d9}
</style></head><body>
<header><div class="top"><span class="logo">🐰 BunPad</span><span class="np" id="np">…</span></div>
<input id="q" placeholder="Find a sound…" autocomplete="off"><div class="cats" id="cats"></div><div class="fx" id="fx"></div></header>
<div class="grid" id="grid"></div>
<div class="bar"><button class="sec" id="hk">⌨ Hotkeys</button><button id="stop">■ Stop</button></div>
<script>
const base=location.pathname.replace(/\\/$/,'')+'/';
let board={sounds:[],categories:[],fx:[]},cat='',q='';
const post=(a,b)=>fetch(base+'api/'+a,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})});
function esc(s){return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))}
function render(){
  const cats=document.getElementById('cats');
  cats.innerHTML='<button class="chip'+(cat===''?' on':'')+'" data-c="">All</button><button class="chip'+(cat==='_fav'?' on':'')+'" data-c="_fav">⭐</button>'+board.categories.map(c=>'<button class="chip'+(cat===c.id?' on':'')+'" data-c="'+c.id+'">'+esc(c.name)+'</button>').join('');
  let list=board.sounds;
  if(cat==='_fav')list=list.filter(s=>s.fav);else if(cat){const c=board.categories.find(x=>x.id===cat);const ids=new Set(c?c.ids:[]);list=list.filter(s=>ids.has(s.id));}
  if(q)list=board.sounds.filter(s=>s.title.toLowerCase().includes(q));
  document.getElementById('grid').innerHTML=list.map(s=>'<button class="pad" style="--c:'+s.color+'" data-id="'+s.id+'"><span class="i">'+esc(s.emoji||s.title.charAt(0).toUpperCase())+'</span>'+esc(s.title)+'</button>').join('')||'<div class="err">No sounds here</div>';
}
function renderFx(active){document.getElementById('fx').innerHTML=board.fx.map(f=>'<button class="chip'+(active.includes(f.id)?' on':'')+'" data-f="'+f.id+'">'+f.icon+' '+esc(f.label)+'</button>').join('');}
document.getElementById('cats').onclick=e=>{const b=e.target.closest('[data-c]');if(b){cat=b.dataset.c;render();}};
document.getElementById('grid').onclick=e=>{const b=e.target.closest('[data-id]');if(!b)return;post('play',{id:b.dataset.id});b.classList.add('hit');setTimeout(()=>b.classList.remove('hit'),300);if(navigator.vibrate)navigator.vibrate(15);};
document.getElementById('fx').onclick=e=>{const b=e.target.closest('[data-f]');if(b){post('fx',{id:b.dataset.f});b.classList.toggle('on');}};
document.getElementById('stop').onclick=()=>post('stop');
document.getElementById('hk').onclick=()=>post('hotkeys');
document.getElementById('q').oninput=e=>{q=e.target.value.trim().toLowerCase();render();};
async function load(){try{board=await (await fetch(base+'api/board')).json();render();renderFx([]);}catch(e){document.getElementById('grid').innerHTML='<div class="err">Can\\'t reach BunPad. Is it still open on your PC?</div>';}}
async function poll(){try{const s=await (await fetch(base+'api/status')).json();document.getElementById('np').textContent=s.playing?('♪ '+s.playing):'';renderFx(s.fx||[]);document.getElementById('hk').textContent=s.hotkeysOn?'⌨ Hotkeys on':'⌨ Hotkeys off';}catch(e){}setTimeout(poll,1500);}
load();poll();setInterval(load,30000);
</script></body></html>`;

module.exports = { start, stop, info, setStatus, newToken, lanIps };
