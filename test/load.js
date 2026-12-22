// 300 open pages, everyone grabbing whenever they can, for 20 seconds.
import { open, visitor, sleep } from './helpers.js';
const N = Number(process.argv[2] || 300);
const app = await open({ protectMs: 500, cooldownMs: 500, sitsPerMinute: 1e6, maxPerIp: 1e6 });
const people = await Promise.all(Array.from({ length: N }, () => visitor(app.base)));
let ok = 0, refused = 0, bad = 0, run = true; const lat = [];
const jobs = people.map(async (p) => {
  while (run) {
    await sleep(500 + Math.random() * 1500);
    const t = performance.now();
    try { const r = await p.sit(); lat.push(performance.now() - t); if (r.status === 200) ok++; else if ([409, 429].includes(r.status)) refused++; else bad++; } catch { bad++; }
  }
});
await sleep(20_000); run = false; await Promise.all(jobs); await sleep(300);
lat.sort((a, b) => a - b);
const agree = new Set(people.map((p) => p.state.sitter?.id)).size;
console.log({ pages: N, sits: ok, refused, errors: bad, p50ms: +lat[lat.length >> 1].toFixed(1), p99ms: +lat[Math.floor(lat.length * .99)].toFixed(1), everyPageAgrees: agree === 1, totalRecorded: people[0].state.total, memoryMB: Math.round(process.memoryUsage().rss / 1e6) });
people.forEach((p) => p.close()); await app.close();
process.exit(bad || agree !== 1 ? 1 : 0);
