// Milestone 9: logs never contain tokens, names, game ids, game contents or addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { logEvent, logFields, LOG_ROUTES } from '../worker/log.js';

function sources(dir) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => path.join(dir, f));
}
const SERVER_SIDE = [...sources('worker'), ...sources('server')];

test('only worker/log.js writes to the console on the server side', () => {
  for (const file of SERVER_SIDE) {
    if (file === path.join('worker', 'log.js')) continue;
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /\bconsole\s*\./, `${file} must log through logEvent`);
  }
});

test('every logEvent call passes only allowed, literal fields', () => {
  const allowed = new Set(['where', 'route', 'code', 'status', 'count']);
  let calls = 0;
  for (const file of SERVER_SIDE) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/logEvent\(\s*'(\w+)'\s*,\s*\{([^}]*)\}/g)) {
      calls++;
      for (const part of m[2].split(',')) {
        const key = part.split(':')[0].trim();
        if (key) assert.ok(allowed.has(key), `${file}: logEvent field "${key}" is not allowed`);
      }
    }
    // A logEvent call must spell out its fields; passing a variable could smuggle anything in.
    assert.doesNotMatch(text.replace(/export function logEvent[^{]*/, ''), /logEvent\(\s*'\w+'\s*,\s*[^{\s]/, `${file}: logEvent with a non-literal argument`);
  }
  assert.ok(calls >= 2, 'the Worker logs its errors');
});

test('logFields drops anything that could identify a person or a game', () => {
  const token = 'AbCdEfGhIjKlMnOpQrStUv12';
  const out = logFields({
    where: 'worker.fetch', route: 'report', code: 'UNHANDLED', status: 500,
    token, name: 'Anna', gameId: 'abcdefghjkmn', ip: '203.0.113.7', text: 'you cheated', moves: ['a1'],
  });
  assert.deepEqual(out, { where: 'worker.fetch', route: 'report', code: 'UNHANDLED', status: 500 });
  // Allowed keys with values that do not fit their shape are dropped too.
  assert.deepEqual(logFields({ where: 'Anna Kovács', route: '/g/abcdefghjkmn', code: token, status: '203.0.113.7' }), {});
  assert.deepEqual(logFields({ code: 'abcdefghjkmn' }), {}, 'a game id is not an error code');
  assert.deepEqual(logFields(null), {});
  assert.ok(LOG_ROUTES.includes('other'));
});

test('logEvent writes one JSON line with only the allowed fields', () => {
  const lines = [];
  const orig = { error: console.error, warn: console.warn, log: console.log };
  console.error = console.warn = console.log = (s) => lines.push(s);
  try {
    logEvent('error', { where: 'worker.fetch', code: 'UNHANDLED', token: 'secret-token-0123456789', addr: '198.51.100.1' });
    logEvent('nonsense', { count: 3 });
  } finally { Object.assign(console, orig); }
  assert.deepEqual(lines.map((l) => JSON.parse(l)), [
    { level: 'error', where: 'worker.fetch', code: 'UNHANDLED' },
    { level: 'info', count: 3 },
  ]);
  assert.doesNotMatch(lines.join('\n'), /secret-token|198\.51/);
});

test('the Worker route names used in logs are all known', () => {
  const text = fs.readFileSync('worker/index.js', 'utf8');
  const body = text.slice(text.indexOf('function routeName'));
  const names = [...body.slice(0, body.indexOf('\n}')).matchAll(/return '([\w-]+)'/g)].map((m) => m[1]);
  assert.ok(names.length >= 8);
  for (const n of names) assert.ok(LOG_ROUTES.includes(n), `unknown route name ${n}`);
});

test('Cloudflare Workers Logs keep only our own log lines (no invocation logs with request details)', () => {
  const text = fs.readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const config = JSON.parse(text);
  assert.equal(config.observability.enabled, true);
  assert.equal(config.observability.logs.invocation_logs, false);
  assert.equal(config.observability.redact_query_string, true);
  assert.equal(config.observability.traces, undefined, 'no traces: they would record request details');
});
