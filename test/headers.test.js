// Milestone 9: security headers and noindex rules (worker/headers.js, written to dist/_headers by build.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { SECURITY_HEADERS, CONTENT_SECURITY_POLICY, withSecurityHeaders, isNoindexPath, headersFile } from '../worker/headers.js';

test('the content security policy allows only this site', () => {
  const p = Object.fromEntries(CONTENT_SECURITY_POLICY.split('; ').map((d) => { const [k, ...v] = d.split(' '); return [k, v]; }));
  assert.deepEqual(p['default-src'], ["'none'"]);
  assert.deepEqual(p['connect-src'], ["'self'"], 'fetch and WebSocket only to the same site');
  assert.deepEqual(p['worker-src'], ['blob:'], 'the computer opponent runs in a blob: worker');
  assert.deepEqual(p['frame-ancestors'], ["'none'"]);
  for (const v of Object.values(p).flat()) assert.doesNotMatch(v, /^https?:|\*|googleapis|gstatic/, `no other host: ${v}`);
});

test('noindex covers game pages, admin, sockets and the API, but not the home page', () => {
  for (const p of ['/g/abcdefghjkmn', '/admin', '/admin/', '/ws/lobby', '/ws/g/abcdefghjkmn', '/api/games']) assert.ok(isNoindexPath(p), p);
  for (const p of ['/', '/index.html', '/robots.txt', '/fonts/x.woff2', '/administrator', '/gallery']) assert.ok(!isNoindexPath(p), p);
});

test('withSecurityHeaders adds the headers, also to read-only responses, and leaves WebSocket upgrades alone', async () => {
  const frozen = await fetch('data:text/plain,hi'); // headers of a fetch() response cannot be changed in place
  const out = withSecurityHeaders(frozen, '/g/abcdefghjkmn');
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) assert.equal(out.headers.get(k), v);
  assert.equal(out.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  assert.equal(await out.text(), 'hi');
  assert.equal(withSecurityHeaders(new Response('x'), '/').headers.get('X-Robots-Tag'), null);
  const upgrade = { status: 101, webSocket: {} };
  assert.equal(withSecurityHeaders(upgrade, '/ws/lobby'), upgrade);
});

test('the _headers file carries the same headers', () => {
  const text = headersFile();
  assert.match(text, /^\/\*$/m);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) assert.ok(text.includes(`  ${k}: ${v}`), k);
  assert.match(text, /^\/g\/\*\n {2}X-Robots-Tag: noindex, nofollow$/m);
});
