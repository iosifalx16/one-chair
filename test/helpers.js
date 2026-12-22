import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../app.js';

export async function open(options = {}) {
  const dataDir = options.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'chair-'));
  const app = createApp({ protectMs: 150, cooldownMs: 200, graceMs: 100, ...options, dataDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  return { ...app, dataDir, base: `http://127.0.0.1:${app.server.address().port}` };
}
export function visitor(base, cookie) {
  return new Promise((resolve, reject) => {
    const v = { cookie, state: null, updates: 0 };
    const req = http.get(base + '/events', { headers: cookie ? { cookie } : {}, agent: false }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('status ' + res.statusCode)); }
      v.cookie = res.headers['set-cookie'][0].split(';')[0];
      let buf = '';
      res.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const m = buf.slice(0, i); buf = buf.slice(i + 2);
          if (m.startsWith('data: ')) { v.state = JSON.parse(m.slice(6)); v.updates++; resolve(v); }
        }
      });
      res.on('error', () => {});
    });
    req.on('error', reject);
    v.close = () => req.destroy();
    v.post = async (p) => {
      const r = await fetch(base + p, { method: 'POST', headers: { cookie: v.cookie } });
      const sc = r.headers.get('set-cookie');
      if (sc) v.cookie = sc.split(';')[0];
      return { status: r.status, ...(await r.json()) };
    };
    v.sit = () => v.post('/api/sit');
  });
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
