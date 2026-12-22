const $ = (id) => document.getElementById(id);
let state = null, skew = 0, myNum = 0, mine = null, certId = null, blockedUntil = 0, noteUntil = 0, busy = false, online = false;

const pad = (n) => String(n).padStart(2, '0');
function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
function words(ms) {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return [h && `${h}h`, m && `${m}m`, (s % 60 || s === 0) && `${s % 60}s`].filter(Boolean).join(' ');
}
const plural = (n, one, many) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
const now = () => Date.now() + skew;
function say(text, ms = 4000) { $('note').textContent = text; noteUntil = Date.now() + ms; }

// ---------- live connection ----------
const live = new EventSource('/events');
live.addEventListener('hello', (e) => {
  const h = JSON.parse(e.data);
  myNum = h.num || myNum;
  // Still ours after a reconnect? If it ended meanwhile, the next snapshot shows the certificate.
  if (h.mine) mine = h.mine;
  $('ca').textContent = h.contract || 'is not live yet. Any contract you see elsewhere is fake.';
  $('copy').hidden = !h.contract;
  if (/^https:\/\//.test(h.xUrl)) { $('xlink').href = h.xUrl; $('xlink').hidden = false; }
});
live.onmessage = (e) => {
  const next = JSON.parse(e.data);
  const before = state?.sitter?.id;
  skew = next.now - Date.now();
  state = next;
  online = true;
  if (before && next.sitter && before !== next.sitter.id) swap();
  if (mine && next.sitter?.id !== mine) {
    const id = mine;
    mine = null;
    showCert(id);
  }
  lists();
  draw();
};
live.onerror = () => { online = false; draw(); };

function swap() {
  const r = $('room');
  r.classList.add('swap');
  setTimeout(() => { r.classList.remove('swap'); draw(); }, 280);
}

// ---------- drawing ----------
function draw() {
  if (!state) return;
  const s = state.sitter, me = s && s.id === mine;
  const swapping = $('room').classList.contains('swap');
  $('room').classList.toggle('taken', !!s);
  if (s && !swapping) $('bib').textContent = `#${s.num}`;
  $('bib').style.fontSize = s && s.num > 99999 ? '20px' : s && s.num > 999 ? '25px' : '';
  $('online').textContent = online ? `${plural(state.online, 'person', 'people')} in the room` : 'Reconnecting';
  $('who').textContent = !s ? 'The chair is empty.' : me ? 'You are in the chair.' : `Sitter #${s.num} is in the chair.`;
  const t = s ? clock(now() - s.since) : '0:00';
  $('timer').textContent = t;
  $('timer').classList.toggle('long', t.length > 5);

  const safe = s ? s.since + state.protectMs - now() : 0;
  const wait = blockedUntil - Date.now();
  const b = $('sit');
  b.classList.toggle('mine', !!me);
  if (me) { b.textContent = 'Stand up'; b.disabled = busy || !online; }
  else if (wait > 0) { b.textContent = `Wait ${Math.ceil(wait / 1000)}s`; b.disabled = true; }
  else if (safe > 0) { b.textContent = `Safe for ${Math.ceil(safe / 1000)}s`; b.disabled = true; }
  else { b.textContent = s ? 'Take the chair' : 'Sit'; b.disabled = busy || !online; }
  if (Date.now() > noteUntil) $('note').textContent = me ? (safe > 0 ? `Nobody can move you for ${Math.ceil(safe / 1000)}s.` : 'Anyone can take it now.') : '\u00a0';
}
setInterval(draw, 200);

const REASON = { taken: (x) => `removed by #${x.by}`, left: () => 'stood up', vanished: () => 'vanished', closed: () => 'room closed' };
function rows(el, items, empty) {
  el.replaceChildren(...(items.length ? items.map((x) => {
    const li = document.createElement('li'), b = document.createElement('button');
    const l = document.createElement('div'), n = document.createElement('b'), w = document.createElement('span'), t = document.createElement('b');
    n.textContent = `#${x.num}`; w.textContent = ` ${REASON[x.reason](x)}`; t.textContent = words(x.ms);
    l.append(n, w); b.append(l, t); b.onclick = () => showCert(x.id); li.append(b);
    return li;
  }) : [Object.assign(document.createElement('li'), { className: 'empty', textContent: empty })]));
}
let listKey = '';
function lists() {
  const key = state.recent[0]?.id + ':' + state.total;
  if (key === listKey) return;
  listKey = key;
  rows($('records'), state.records, 'No records yet. The bar is on the floor.');
  rows($('recent'), state.recent.slice(0, 10), 'Nobody has left yet.');
  $('totals').textContent = `${plural(state.total, 'sitting', 'sittings')}, ${plural(state.removed, 'removal', 'removals')}, one chair.`;
}

// ---------- sitting ----------
$('sit').onclick = async () => {
  if (busy) return;
  busy = true;
  draw();
  try {
    const leaving = !!mine;
    const r = await fetch(leaving ? '/api/leave' : '/api/sit', { method: 'POST' });
    const d = await r.json();
    if (!r.ok) { say(d.error); if (d.retryMs) blockedUntil = Date.now() + d.retryMs; }
    else if (leaving) { blockedUntil = Date.now() + 5000; }
    else {
      myNum = d.num;
      // The live update may already have arrived, or we may already have been replaced.
      if (state.sitter?.id === d.id || !state.recent.some((x) => x.id === d.id)) mine = d.id;
    }
  } catch { say('The room did not answer. Try again.'); }
  busy = false;
  draw();
};

// ---------- certificate ----------
async function showCert(id) {
  try {
    const r = await fetch('/api/sit/' + encodeURIComponent(id));
    if (!r.ok) return say('That sitting is no longer on file.');
    const c = await r.json();
    certId = c;
    paint(c);
    if (!$('cert').open) $('cert').showModal();
  } catch { say('Could not load the certificate.'); }
}
function paint(c) {
  const x = $('card').getContext('2d'), F = '"Helvetica Neue", Helvetica, Arial, sans-serif';
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.fillStyle = '#f3f0e8'; x.fillRect(0, 0, 1200, 675);
  x.fillStyle = '#e2ddd0'; x.fillRect(0, 560, 1200, 115);
  x.fillStyle = '#141311';
  x.font = `900 34px ${F}`; x.fillText('One Chair', 64, 92);
  x.font = `400 36px ${F}`; x.fillText(`Sitter #${c.num} held the internet's only chair for`, 64, 200);
  let size = 190; const t = words(c.ms);
  do { x.font = `900 ${size}px ${F}`; size -= 6; } while (x.measureText(t).width > 720);
  x.fillText(t, 56, 385);
  const end = { taken: `Removed by sitter #${c.by}.`, left: 'Stood up voluntarily.', vanished: 'Vanished without a word.', closed: 'Outlasted the room.' }[c.reason];
  x.font = `400 36px ${F}`; x.fillText(end, 64, 465);
  x.fillStyle = '#625d52'; x.font = `400 26px ${F}`;
  x.fillText(`${location.host}   ${new Date(c.end).toISOString().slice(0, 16).replace('T', ' ')} UTC   No. ${c.id}`, 64, 628);
  // chair
  x.translate(828, 168); x.scale(0.96, 0.96);
  x.fillStyle = '#d9261c';
  for (const p of document.querySelectorAll('.chairback > path')) x.fill(new Path2D(p.getAttribute('d')));
  x.strokeStyle = '#a81910'; x.lineWidth = 9; x.lineCap = 'round';
  for (const p of document.querySelectorAll('.slots path')) x.stroke(new Path2D(p.getAttribute('d')));
  x.fillStyle = '#e8372c'; x.fill(new Path2D($('seatfront').getAttribute('d')));
}
$('post').onclick = () => {
  const own = certId.num === myNum;
  const text = own ? `I held the internet's only chair for ${words(certId.ms)}.` : `Sitter #${certId.num} held the internet's only chair for ${words(certId.ms)}.`;
  const url = `${location.origin}/?sit=${certId.id}`;
  window.open(`https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`, '_blank', 'noopener');
};
$('save').onclick = () => $('card').toBlob((b) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b);
  a.download = `one-chair-${certId.id}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
$('close').onclick = () => $('cert').close();
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('ca').textContent); $('copy').textContent = 'Copied'; }
  catch { $('copy').textContent = 'Select it to copy'; }
};
const shared = new URLSearchParams(location.search).get('sit');
if (shared) showCert(shared);
