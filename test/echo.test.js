// Milestone 1: echo room helpers (worker/echo.js) and the texts of the echo test page (src/echo.html).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseEchoPath, echoReply, MAX_MESSAGE_LENGTH } from '../worker/echo.js';
import { LANGUAGES } from '../src/i18n.js';

test('parseEchoPath accepts room paths and rejects everything else', () => {
  assert.equal(parseEchoPath('/ws/echo/test'), 'test');
  assert.equal(parseEchoPath('/ws/echo/a-B_9/'), 'a-B_9');
  assert.equal(parseEchoPath('/ws/echo/' + 'x'.repeat(64)), 'x'.repeat(64));
  for (const bad of ['/ws/echo/', '/ws/echo', '/ws/echo/a/b', '/ws/echo/a%20b', '/ws/echo/' + 'x'.repeat(65), '/echo.html', '/']) {
    assert.equal(parseEchoPath(bad), null, bad);
  }
});

test('echoReply echoes text with the server time and connection count', () => {
  assert.deepEqual(echoReply('hello', 1234, 2), { type: 'echo', text: 'hello', serverTime: 1234, connections: 2 });
  assert.deepEqual(echoReply('', 5, 1), { type: 'echo', text: '', serverTime: 5, connections: 1 });
});

test('echoReply answers with error codes, never text', () => {
  assert.deepEqual(echoReply(new ArrayBuffer(3), 7, 1), { type: 'error', code: 'binary_not_supported', serverTime: 7 });
  assert.deepEqual(echoReply('x'.repeat(MAX_MESSAGE_LENGTH + 1), 7, 1), { type: 'error', code: 'message_too_long', serverTime: 7 });
  assert.equal(echoReply('x'.repeat(MAX_MESSAGE_LENGTH), 7, 1).type, 'echo');
});

test('echo page has every text in all six languages', () => {
  const html = fs.readFileSync(new URL('../src/echo.html', import.meta.url), 'utf8');
  const json = /<script type="application\/json" id="strings">([\s\S]*?)<\/script>/.exec(html)[1];
  const strings = JSON.parse(json);
  const codes = LANGUAGES.map((l) => l.code);
  assert.deepEqual(Object.keys(strings).sort(), [...codes].sort());
  const keys = Object.keys(strings.en).sort();
  const placeholders = (s) => (s.match(/\{\w+\}/g) || []).sort();
  for (const code of codes) {
    assert.deepEqual(Object.keys(strings[code]).sort(), keys, code);
    for (const k of keys) {
      assert.ok(strings[code][k].trim(), `${code}.${k} empty`);
      assert.deepEqual(placeholders(strings[code][k]), placeholders(strings.en[k]), `${code}.${k} placeholders`);
    }
  }
  for (const key of html.matchAll(/data-i18n="([^"]+)"/g)) assert.ok(keys.includes(key[1]), `missing key ${key[1]}`);
});
