// Milestone 4: the limit on creating games (worker/create-limiter.js, server/limits.js) and the size limit of the
// create request (worker/read-body.js). Fake storage, fake time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CREATE_LIMIT, clientKey } from '../server/limits.js';
import { CreateLimiterHost } from '../worker/create-limiter.js';
import { readLimited } from '../worker/read-body.js';

class FakeStorage {
  constructor() {
    this.data = new Map();
    this.alarm = null;
  }
  async get(k) {
    return this.data.has(k) ? structuredClone(this.data.get(k)) : undefined;
  }
  async put(k, v) {
    this.data.set(k, structuredClone(v));
  }
  async delete(k) {
    return this.data.delete(k);
  }
  async list({ prefix }) {
    return new Map([...this.data].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)]));
  }
  async getAlarm() {
    return this.alarm;
  }
  async setAlarm(t) {
    this.alarm = t;
  }
}

const HOUR = CREATE_LIMIT.windowMs;

test('client keys: IPv4 as it is, IPv6 cut to its /64, anything else shared', () => {
  assert.equal(clientKey('203.0.113.7'), '203.0.113.7');
  assert.equal(clientKey('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(clientKey('2001:0DB8:0001:0002::ffff'), '2001:db8:1:2::/64');
  assert.equal(clientKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(clientKey('::1'), '0:0:0:0::/64');
  assert.equal(clientKey('::ffff:192.0.2.1'), '0:0:0:0::/64');
  assert.equal(clientKey('2001:db8:1:2:3:4:5:6'), clientKey('2001:db8:1:2:ffff:4:5:6')); // same network, same client
  for (const bad of [undefined, null, '', 'localhost', '1:2:3', '1::2::3', 'g::1', 'x'.repeat(100)]) assert.equal(clientKey(bad), 'unknown', String(bad));
});

test('20 games an hour per client; the 21st is refused with the time to wait; other clients are not affected', async () => {
  const storage = new FakeStorage();
  const lim = new CreateLimiterHost({ storage });
  for (let i = 0; i < CREATE_LIMIT.max; i++) assert.deepEqual(await lim.check('198.51.100.1', 1000 + i * 1000), { ok: true });
  assert.deepEqual(await lim.check('198.51.100.1', 30000), { ok: false, retryAfterMs: 1000 + HOUR - 30000 });
  assert.deepEqual(await lim.check('198.51.100.2', 30000), { ok: true });
  assert.deepEqual(await lim.check('2001:db8:1:2::1', 30000), { ok: true });
  // a fresh object (after an unload) still knows the counts
  const again = new CreateLimiterHost({ storage });
  assert.equal((await again.check('198.51.100.1', 40000)).ok, false);
  // an hour after the first one, one more is allowed
  assert.deepEqual(await again.check('198.51.100.1', 1000 + HOUR), { ok: true });
  assert.equal((await again.check('198.51.100.1', 1000 + HOUR)).ok, false);
});

test('the address is never stored: only a keyed hash and times; entries and the key are removed after an hour', async () => {
  const storage = new FakeStorage();
  const lim = new CreateLimiterHost({ storage });
  await lim.check('192.0.2.55', 0);
  await lim.check('2001:db8:aaaa:bbbb::1', 10);
  const dump = JSON.stringify([...storage.data]);
  for (const s of ['192.0.2', '2001:db8', 'aaaa:bbbb']) assert.ok(!dump.includes(s), s); // (a hex hash cannot contain . or :)
  assert.equal([...storage.data.keys()].filter((k) => k.startsWith('k:')).length, 2);
  assert.equal(storage.alarm, HOUR);
  await lim.check('192.0.2.56', HOUR - 10);
  await lim.cleanup(HOUR + 10);
  assert.equal([...storage.data.keys()].filter((k) => k.startsWith('k:')).length, 1); // the newest one stays
  assert.ok(storage.data.has('salt'));
  assert.equal(storage.alarm, 2 * HOUR + 10);
  await lim.cleanup(2 * HOUR + 10);
  assert.deepEqual([...storage.data.keys()], []); // nothing left, not even the key
});

test('the create request body is read only up to its limit', async () => {
  const req = (body, headers = {}) => new Request('http://x/api/games', { method: 'POST', body, headers, duplex: 'half' });
  assert.deepEqual(await readLimited(req('{"a":1}'), 16), { ok: true, text: '{"a":1}' });
  assert.deepEqual(await readLimited(req('x'.repeat(17)), 16), { ok: false });
  assert.deepEqual(await readLimited(req('x', { 'Content-Length': '5000' }), 16), { ok: false });
  // a body that never ends is cut off after the limit, not read to the end
  let pulled = 0;
  const endless = new ReadableStream({
    pull(c) {
      pulled++;
      c.enqueue(new Uint8Array(10));
    },
  });
  assert.deepEqual(await readLimited(req(endless), 100), { ok: false });
  assert.ok(pulled < 20);
  assert.deepEqual(await readLimited(req(''), 16), { ok: true, text: '' });
});
