import test from 'node:test';
import assert from 'node:assert/strict';
import { open, visitor, sleep } from './helpers.js';

async function room(t, o) { const a = await open(o); t.after(() => a.close()); return a; }

test('sit, protected, then taken; both sides see it', async (t) => {
  const { base } = await room(t);
  const [a, b] = [await visitor(base), await visitor(base)];
  const s = await a.sit();
  assert.equal(s.status, 200);
  assert.equal((await b.sit()).status, 409);
  await sleep(170);
  assert.equal((await b.sit()).status, 200);
  await sleep(30);
  assert.equal(a.state.sitter.num, 2);
  assert.equal(a.state.recent[0].id, s.id);
  assert.equal(a.state.recent[0].by, 2);
  assert.equal((await a.sit()).status, 409);
  const cert = await (await fetch(base + '/api/sit/' + s.id)).json();
  assert.ok(cert.ms >= 150 && cert.ms < 1000);
});
test('sitting twice does not reset the timer', async (t) => {
  const { base } = await room(t);
  const a = await visitor(base);
  const one = await a.sit(); await sleep(170); const two = await a.sit();
  assert.equal(one.id, two.id);
});
test('standing up works, then a cooldown applies', async (t) => {
  const { base } = await room(t);
  const a = await visitor(base);
  await a.sit();
  assert.equal((await a.post('/api/leave')).reason, 'left');
  assert.equal((await a.sit()).status, 429);
  await sleep(220);
  assert.equal((await a.sit()).num, 1);
});
test('closing the page frees the chair; a quick reconnect keeps it', async (t) => {
  const { base } = await room(t);
  const [a, w] = [await visitor(base), await visitor(base)];
  await a.sit(); a.close(); await sleep(40);
  const again = await visitor(base, a.cookie);
  await sleep(150);
  assert.ok(w.state.sitter);
  again.close(); await sleep(180);
  assert.equal(w.state.sitter, null);
  assert.equal(w.state.recent[0].reason, 'vanished');
});
test('no page open, no cookie or a forged cookie cannot sit', async (t) => {
  const { base } = await room(t);
  const post = (cookie) => fetch(base + '/api/sit', { method: 'POST', headers: cookie ? { cookie } : {} }).then((r) => r.status);
  assert.equal(await post(), 403);
  const a = await visitor(base);
  assert.equal(await post(a.cookie.replace('.0.', '.7.')), 403);
  a.close(); await sleep(30);
  assert.equal(await post(a.cookie), 403);
});
test('one network is limited, and a faked forwarded address does not help', async (t) => {
  const { base } = await room(t, { sitsPerMinute: 2, protectMs: 0, maxPerIp: 4 });
  const v = await Promise.all([1, 2, 3].map(() => visitor(base)));
  assert.deepEqual([(await v[0].sit()).status, (await v[1].sit()).status, (await v[2].sit()).status], [200, 200, 429]);
  const r = await fetch(base + '/api/sit', { method: 'POST', headers: { cookie: v[2].cookie, 'x-forwarded-for': '9.9.9.9' } });
  assert.equal(r.status, 429);
  await visitor(base);
  await assert.rejects(visitor(base), /503/);
});
test('the host address header separates visitors, but only when configured', async (t) => {
  const { base } = await room(t, { clientIpHeader: 'X-Real-IP' });
  const seen = (h) => fetch(base + '/healthz', { headers: h }).then((r) => r.json()).then((r) => r.yourAddress);
  assert.equal(await seen({ 'x-real-ip': '203.0.113.7' }), '203.0.113.7');
  assert.equal(await seen({ 'x-real-ip': '2001:db8:1:2:3:4:5:6' }), '2001:db8:1:2');
  assert.equal(await seen({ 'x-forwarded-for': '203.0.113.7' }), '127.0.0.1');
  const plain = await room(t);
  const r = await (await fetch(plain.base + '/healthz', { headers: { 'x-real-ip': '203.0.113.7' } })).json();
  assert.equal(r.yourAddress, '127.0.0.1');
});
test('simultaneous grabs give exactly one winner', async (t) => {
  const { base } = await room(t, { sitsPerMinute: 1000 });
  const v = await Promise.all(Array.from({ length: 20 }, () => visitor(base)));
  const r = await Promise.all(v.map((x) => x.sit()));
  assert.equal(r.filter((x) => x.status === 200).length, 1);
});
test('records and identity survive a restart', async (t) => {
  const first = await open();
  const a = await visitor(first.base);
  await a.sit(); await a.post('/api/leave'); await first.close();
  const { base } = await room(t, { dataDir: first.dataDir });
  const b = await visitor(base, a.cookie);
  assert.equal(b.state.total, 1);
  assert.equal((await b.sit()).num, 1);
});
test('odd urls are safe', async (t) => {
  const { base } = await room(t);
  for (const p of ['/api/sit/__proto__', '/api/sit/constructor', '/data/state.json', '/..%2fapp.js', '/constructor', '/nope'])
    assert.equal((await fetch(base + p)).status, 404, p);
});
