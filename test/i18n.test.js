import test from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS, LANGUAGES, t, detectLanguage, setLanguage, getLanguage, errorKey } from '../src/i18n.js';
import { ERROR_CODES } from '../src/protocol.js';
import { LOBBY_ERROR_CODES, LOBBY_SHARED_CODES } from '../src/lobby-protocol.js';

const placeholders = (v) => {
  const text = typeof v === 'object' ? Object.values(v).join(' ') : v;
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
};

test('every language has exactly the same keys as English', () => {
  const ref = Object.keys(STRINGS.en).sort();
  for (const { code } of LANGUAGES) {
    assert.ok(STRINGS[code], `missing dictionary for ${code}`);
    assert.deepEqual(Object.keys(STRINGS[code]).sort(), ref, `key mismatch in ${code}`);
  }
});

test('placeholders match English in every language and no value is empty', () => {
  for (const { code } of LANGUAGES) {
    for (const [key, ref] of Object.entries(STRINGS.en)) {
      const v = STRINGS[code][key];
      if (typeof v === 'object') {
        assert.ok(v.other, `${code}/${key} needs an "other" form`);
        for (const form of Object.values(v)) assert.ok(form.trim());
      } else {
        assert.ok(v.trim(), `${code}/${key} is empty`);
      }
      assert.deepEqual(placeholders(v), placeholders(ref), `placeholders differ in ${code}/${key}`);
    }
  }
});

test('HTML tags in translations are balanced and limited to b and code', () => {
  for (const { code } of LANGUAGES) {
    for (const [key, v] of Object.entries(STRINGS[code])) {
      if (typeof v !== 'string') continue;
      const tags = [...v.matchAll(/<\/?(\w+)>/g)].map((m) => m[0]);
      for (const tag of tags) assert.match(tag, /^<\/?(b|code)>$/, `${code}/${key}: unexpected tag ${tag}`);
      assert.equal(v.split('<b>').length, v.split('</b>').length, `${code}/${key}: unbalanced <b>`);
      assert.equal(v.split('<code>').length, v.split('</code>').length, `${code}/${key}: unbalanced <code>`);
    }
  }
});

test('plural forms follow each language', () => {
  const n = (lang, k) => t('disks', { n: k }, lang);
  assert.equal(n('en', 1), '1 disk');
  assert.equal(n('en', 5), '5 disks');
  assert.equal(n('ru', 1), '1 диск');
  assert.equal(n('ru', 2), '2 диска');
  assert.equal(n('ru', 5), '5 дисков');
  assert.equal(n('ru', 21), '21 диск');
  assert.equal(n('hu', 1), '1 korong');
  assert.equal(n('hu', 7), '7 korong');
  assert.equal(n('de', 1), '1 Scheibe');
  assert.equal(n('fr', 0), '0 disque');
  assert.equal(n('fr', 3), '3 disques');
  assert.equal(n('es', 2), '2 discos');
});

test('t() substitutes parameters and falls back to English or the key', () => {
  assert.equal(t('lbl.point.w', {}, 'de'), '+1 Weiß');
  assert.equal(t('evt.king', { sq: 'c4', n: 6 }, 'hu'), 'Király épült: c4 (6 korong).');
  assert.equal(t('no.such.key'), 'no.such.key');
  assert.equal(t('btn.new', {}, 'xx'), 'New game');
});

test('language detection and selection', () => {
  assert.equal(detectLanguage('hu-HU'), 'hu');
  assert.equal(detectLanguage('de'), 'de');
  assert.equal(detectLanguage('pt-BR'), 'en');
  assert.equal(detectLanguage(undefined), 'en');
  assert.equal(setLanguage('fr'), 'fr');
  assert.equal(getLanguage(), 'fr');
  assert.equal(setLanguage('zz'), 'en');
});

test('every error code a player can get has its own translated message (not the generic one)', () => {
  const engine = ['GAME_OVER', 'MALFORMED', 'SQUARE_OCCUPIED', 'NO_DISKS', 'EMPTY_SOURCE', 'BAD_COUNT', 'UNREACHABLE', 'KO'];
  const client = ['OFFLINE', 'PENDING', 'NOT_READY', 'VIEWING']; // from RemoteSession and the page
  const http = ['TOO_MANY_GAMES']; // from creating a game
  for (const code of [...ERROR_CODES, ...engine, ...client, ...http, ...LOBBY_ERROR_CODES, ...LOBBY_SHARED_CODES]) {
    const key = errorKey(code);
    assert.ok(key, `no message for ${code}`);
    for (const { code: lang } of LANGUAGES) assert.ok(STRINGS[lang][key], `${lang}: ${key}`);
  }
  assert.equal(errorKey('SOMETHING_NEW'), null);
});
