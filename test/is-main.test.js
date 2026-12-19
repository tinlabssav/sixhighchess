import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMain } from '../scripts/is-main.mjs';

test('isMain: matches the started script on Linux and on Windows', () => {
  assert.equal(isMain('file:///home/u/t/scripts/bot-games.mjs', '/home/u/t/scripts/bot-games.mjs', 'linux'), true);
  assert.equal(isMain('file:///home/u/t/scripts/bot-games.mjs', '/home/u/t/scripts/bot-scan.mjs', 'linux'), false);
  assert.equal(isMain('file:///C:/turrifex/scripts/bot-games.mjs', 'C:\\turrifex\\scripts\\bot-games.mjs', 'win32'), true);
  assert.equal(isMain('file:///C:/turrifex/scripts/bot-games.mjs', 'c:\\Turrifex\\scripts\\bot-games.mjs', 'win32'), true);
  assert.equal(isMain('file:///C:/turrifex/scripts/bot-games.mjs', 'C:\\turrifex\\scripts\\bot-scan.mjs', 'win32'), false);
  assert.equal(isMain('file:///home/u/t/scripts/bot-games.mjs', undefined, 'linux'), false);
});
