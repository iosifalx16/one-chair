import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const PUBLIC = new URL('./public/', import.meta.url);
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', png: 'image/png' };
const FILES = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css', '/icon.svg': 'icon.svg', '/og.png': 'og.png' };

export function createApp(options = {}) {
  const cfg = {
    dataDir: './data',
    publicUrl: '',
    contract: '',
    xUrl: '',
    clientIpHeader: '',    // header the host sets with the visitor's address, e.g. x-real-ip
    protectMs: 10_000,     // nobody can take the chair this soon after you sit
    cooldownMs: 5_000,     // wait after losing the chair before sitting again
    graceMs: 6_000,        // a dropped connection keeps the chair this long
    sitsPerMinute: 12,     // per network address
    maxPerIp: 60,          // open pages per network address
    maxOpen: 5_000,        // open pages in total
    ...options,
  };
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const stateFile = path.join(cfg.dataDir, 'state.json');

  // ---------- saved state ----------
  let db = { secret: crypto.randomBytes(32).toString('hex'), nextNum: 1, total: 0, removed: 0, records: [], recent: [], sits: {} };
  if (fs.existsSync(stateFile)) db = { ...db, ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) };
  let dirty = false;
  function save() {
    fs.writeFileSync(stateFile + '.tmp', JSON.stringify(db), { mode: 0o600 });
    fs.renameSync(stateFile + '.tmp', stateFile);
    dirty = false;
  }
  save();

  // ---------- the chair ----------
  let sitter = null;               // { id, uid, num, since }
  let graceTimer = null;
  const cooldown = new Map();      // uid -> time they may sit again
  const buckets = new Map();       // ip -> { tokens, at }
  const streams = new Set();       // { res, uid, ip }
  const perIp = new Map();
  const connected = (uid) => [...streams].some((s) => s.uid === uid);

  function endSit(reason, by = null) {
    const s = sitter;
    const end = Date.now();
    clearTimeout(graceTimer);
    graceTimer = null;
    sitter = null;
    const done = { id: s.id, num: s.num, ms: end - s.since, end, reason, by };
    db.total++;
    if (reason === 'taken') db.removed++;
    db.sits[done.id] = done;
    db.recent = [done, ...db.recent].slice(0, 20);
    db.records = [...db.records, done].sort((a, b) => b.ms - a.ms).slice(0, 10);
    const ids = Object.keys(db.sits);
    if (ids.length > 20_000) {
      const keep = new Set(db.records.map((r) => r.id));
      for (const id of ids.slice(0, 2_000)) if (!keep.has(id)) delete db.sits[id];
    }
    cooldown.set(s.uid, end + cfg.cooldownMs);
    dirty = true;
    return done;
  }

  function snapshot() {
    return {
      now: Date.now(),
      protectMs: cfg.protectMs,
      sitter: sitter && { id: sitter.id, num: sitter.num, since: sitter.since },
      online: streams.size,
      total: db.total,
      removed: db.removed,
      records: db.records,
      recent: db.recent,
    };
  }
  function broadcast() {
    const msg = `data: ${JSON.stringify(snapshot())}\n\n`;
    for (const s of streams) {
      if (s.res.writableLength > 256_000) s.res.destroy(); // too slow to keep up
      else s.res.write(msg);
    }
  }

  // ---------- identity: signed anonymous cookie, no accounts ----------
  const sign = (v) => crypto.createHmac('sha256', db.secret).update(v).digest('base64url');
  function readId(req) {
    const m = /(?:^|;\s*)sitter=([\w-]+)\.(\d+)\.([\w-]+)/.exec(req.headers.cookie || '');
    if (!m) return null;
    const want = Buffer.from(sign(`${m[1]}.${m[2]}`));
    const got = Buffer.from(m[3]);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
    return { uid: m[1], num: Number(m[2]) };
  }
  function cookie(id) {
    const v = `${id.uid}.${id.num}`;
    const secure = cfg.publicUrl.startsWith('https:') ? '; Secure' : '';
    return `sitter=${v}.${sign(v)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`;
  }
  function ipOf(req) {
    let ip = req.socket.remoteAddress || '';
    // Only use a header the host itself overwrites, otherwise visitors can fake it.
    const given = cfg.clientIpHeader && req.headers[cfg.clientIpHeader.toLowerCase()];
    if (given) ip = String(given).trim();
    ip = ip.replace(/^::ffff:/, '');
    return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip; // one IPv6 home = one address
  }
  function takeToken(ip) {
    const now = Date.now();
    const b = buckets.get(ip) || { tokens: cfg.sitsPerMinute, at: now };
    b.tokens = Math.min(cfg.sitsPerMinute, b.tokens + ((now - b.at) / 60_000) * cfg.sitsPerMinute);
    b.at = now;
    buckets.set(ip, b);
    if (b.tokens < 1) return false;
    b.tokens--;
    return true;
  }

  // ---------- http ----------
  const json = (res, code, body, headers = {}) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };

  function sit(req, res) {
    const id = readId(req);
    if (!id || !connected(id.uid)) return json(res, 403, { error: 'Open the page first, then sit.' });
    const now = Date.now();
    if (sitter?.uid === id.uid) return json(res, 200, { num: sitter.num, id: sitter.id });
    if (sitter && now < sitter.since + cfg.protectMs) return json(res, 409, { error: 'They just sat down. Give them a moment.', retryMs: sitter.since + cfg.protectMs - now });
    const wait = (cooldown.get(id.uid) || 0) - now;
    if (wait > 0) return json(res, 429, { error: 'You were just in it. Catch your breath.', retryMs: wait });
    if (!takeToken(ipOf(req))) return json(res, 429, { error: 'Too many sits from your network. Try again in a minute.', retryMs: 10_000 });
    if (!id.num) { id.num = db.nextNum++; dirty = true; }
    if (sitter) endSit('taken', id.num);
    sitter = { id: crypto.randomBytes(6).toString('base64url'), uid: id.uid, num: id.num, since: Date.now() };
    json(res, 200, { num: id.num, id: sitter.id }, { 'Set-Cookie': cookie(id) });
    broadcast();
  }

  function events(req, res) {
    const ip = ipOf(req);
    const open = perIp.get(ip) || 0;
    if (open >= cfg.maxPerIp || streams.size >= cfg.maxOpen) return json(res, 503, { error: 'The room is full.' });
    const id = readId(req) || { uid: crypto.randomBytes(12).toString('base64url'), num: 0 };
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
      'Set-Cookie': cookie(id),
    });
    const s = { res, uid: id.uid, ip };
    streams.add(s);
    perIp.set(ip, open + 1);
    if (sitter?.uid === id.uid) { clearTimeout(graceTimer); graceTimer = null; }
    const mine = sitter?.uid === id.uid ? sitter.id : null;
    res.write(`retry: 1500\nevent: hello\ndata: ${JSON.stringify({ num: id.num, mine, contract: cfg.contract, xUrl: cfg.xUrl })}\n\n`);
    res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
    res.on('error', () => {});
    res.on('close', () => {
      streams.delete(s);
      const left = (perIp.get(ip) || 1) - 1;
      if (left) perIp.set(ip, left); else perIp.delete(ip);
      if (sitter?.uid === id.uid && !connected(id.uid) && !graceTimer) {
        graceTimer = setTimeout(() => {
          graceTimer = null;
          if (sitter?.uid === id.uid && !connected(id.uid)) { endSit('vanished'); broadcast(); }
        }, cfg.graceMs);
      }
    });
  }

  function file(req, res, name) {
    let body;
    try { body = fs.readFileSync(new URL(name, PUBLIC)); } catch { return json(res, 404, { error: 'Not found' }); }
    if (name === 'index.html') body = body.toString().replaceAll('{{ORIGIN}}', cfg.publicUrl.replace(/\/$/, ''));
    res.writeHead(200, {
      'Content-Type': TYPES[name.split('.').pop()],
      'Cache-Control': name.endsWith('.png') ? 'public, max-age=3600' : 'no-cache',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  const server = http.createServer((req, res) => {
    const p = req.url.split('?')[0];
    if (req.method === 'POST') {
      req.resume();
      if (p === '/api/sit') return sit(req, res);
      if (p === '/api/leave') {
        const id = readId(req);
        if (!id || sitter?.uid !== id.uid) return json(res, 409, { error: 'You are not in the chair.' });
        const done = endSit('left');
        json(res, 200, done);
        return broadcast();
      }
      return json(res, 404, { error: 'Not found' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed' });
    if (p === '/healthz') return json(res, 200, { ok: true, online: streams.size, yourAddress: ipOf(req) });
    if (p === '/events' && req.method === 'GET') return events(req, res);
    if (p.startsWith('/api/sit/')) {
      const id = p.slice(9);
      return Object.hasOwn(db.sits, id) ? json(res, 200, db.sits[id]) : json(res, 404, { error: 'No such sitting.' });
    }
    if (Object.hasOwn(FILES, p)) return file(req, res, FILES[p]);
    json(res, 404, { error: 'Not found' });
  });

  // ---------- housekeeping ----------
  let lastOnline = -1;
  const timers = [
    setInterval(() => { if (streams.size !== lastOnline) { lastOnline = streams.size; broadcast(); } }, 2_000),
    setInterval(() => { for (const s of streams) s.res.write(': ping\n\n'); }, 20_000),
    setInterval(() => { if (dirty) save(); }, 3_000),
    setInterval(() => {
      const now = Date.now();
      for (const [k, t] of cooldown) if (t < now) cooldown.delete(k);
      for (const [k, b] of buckets) if (now - b.at > 120_000) buckets.delete(k);
    }, 60_000),
  ];
  function close() {
    timers.forEach(clearInterval);
    if (sitter) endSit('closed');
    save();
    for (const s of streams) s.res.destroy();
    return new Promise((r) => { server.close(r); server.closeAllConnections(); });
  }
  return { server, close };
}
