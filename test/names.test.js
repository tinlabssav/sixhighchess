import test from 'node:test';
import assert from 'node:assert/strict';
import { checkName, cleanName, nameKey, graphemes, guestName, isValidName, NAME_ERROR_CODES, RESERVED_NAMES, BLOCKED_WORDS } from '../src/names.js';

const ok = (raw, expected = raw) => {
  const r = checkName(raw);
  assert.deepEqual(r, { ok: true, name: expected }, `expected ${JSON.stringify(raw)} to be accepted`);
};
const bad = (raw, code) => {
  const r = checkName(raw);
  assert.equal(r.ok, false, `expected ${JSON.stringify(raw)} to be refused`);
  assert.equal(r.code, code, `${JSON.stringify(raw)}`);
  assert.ok(NAME_ERROR_CODES.includes(r.code));
};

test('names: letters of several scripts, digits and _ - . are accepted', () => {
  for (const n of ['Bálint', 'Vass Bálint', 'Иван', 'Ελένη', '李小龍', 'さくら', '김민준', 'محمد', 'דוד', 'नमस\u094Dत\u0947', 'สว\u0E31สด\u0E35', 'Ōkami', 'Łukasz', 'Guest4821', 'a_b-c.d', 'R2D2', 'Zoë 77']) ok(n);
});

test('names: spaces are trimmed and runs of spaces collapsed; NFC is applied', () => {
  ok('  Vass   Bálint  ', 'Vass Bálint');
  ok('e\u0301mile', 'émile'); // e + combining acute becomes é
  assert.equal(cleanName('  a  b '), 'a b');
  assert.equal(cleanName(42), '');
});

test('names: length counts visible characters (grapheme clusters), 2 to 20', () => {
  bad('', 'NAME_TOO_SHORT');
  bad('   ', 'NAME_TOO_SHORT');
  bad('a', 'NAME_TOO_SHORT');
  bad('é', 'NAME_TOO_SHORT');
  ok('ab');
  ok('x'.repeat(20));
  bad('x'.repeat(21), 'NAME_TOO_LONG');
  // Devanagari: 20 visible characters made of letters plus marks are more than 20 code points, still fine
  const hindi = 'न\u093F'.repeat(10);
  assert.equal(graphemes(hindi).length, 10);
  assert.ok(Array.from(hindi).length > 10);
  ok(hindi);
  ok('ñ'.normalize('NFD').repeat(20), 'ñ'.repeat(20)); // 40 code points, 20 visible characters
  bad('x'.repeat(10000), 'NAME_TOO_LONG');
});

test('names: combining marks only as accents on letters, and only a few', () => {
  ok('Za\u0301\u0302b', 'Za\u0301\u0302b'.normalize('NFC')); // two accents on one letter
  bad('Zx\u0300\u0301\u0302\u0303b', 'NAME_BAD_CHARACTERS'); // "Zalgo": four marks on one letter
  bad('\u0301ab', 'NAME_BAD_CHARACTERS'); // a mark with nothing to sit on
  bad('ab \u0301cd', 'NAME_BAD_CHARACTERS'); // a mark on a space
  bad('ab.\u0301', 'NAME_BAD_CHARACTERS');
  bad('a\u20DDb', 'NAME_BAD_CHARACTERS'); // enclosing circle
});

test('names: emoji, control, zero-width and text-direction characters are refused', () => {
  for (const n of [
    '😀abc', 'ab😀', 'ab👍🏽', '1\uFE0F\u20E3ab', 'ab❤\uFE0F', // emoji
    'ab\u0000c', 'ab\tc', 'ab\nc', 'ab\u007Fc', 'ab\u0085c', // control characters
    'a\u200Bb', 'a\u200Cb', 'a\u200Db', '\uFEFFab', 'ab\u2060', 'a\u00ADb', // zero-width and invisible format characters
    '\u202EAdmin', 'ab\u202Ecd', 'ab\u202Dcd', 'ab\u2066cd', 'ab\u2067', 'ab\u200Fcd', 'ab\u200Ecd', 'ab\u061Ccd', // bidi
    '\u3164\u3164', 'ab\u3164', 'a\uFE0Fb', 'ab\u034F', // invisible letters and selectors
    'ab\u00A0cd', 'ab\u3000cd', // other spaces
    'a,b', 'a!b', 'a@b', "o'neil", 'a/b', 'a+b', 'a=b', 'a#b', 'a&b', 'a"b', // other symbols
    '<img src=x onerror=alert(1)>', '<b>bold</b>', 'a<b', 'a>b',
  ]) bad(n, 'NAME_BAD_CHARACTERS');
});

test('names: only digits or only punctuation are refused', () => {
  bad('1234', 'NAME_NEEDS_LETTER');
  bad('٣٤٥', 'NAME_NEEDS_LETTER'); // Arabic-Indic digits
  bad('..--', 'NAME_NEEDS_LETTER');
  bad('_ _', 'NAME_NEEDS_LETTER');
  bad('12 - 34', 'NAME_NEEDS_LETTER');
  ok('12a');
});

test('names: reserved names, ignoring case, accents, spaces and punctuation', () => {
  for (const r of ['turrifex', 'admin', 'moderator', 'mod', 'support', 'staff', 'system', 'server', 'anonymous', 'guest']) {
    assert.ok(RESERVED_NAMES.includes(r));
    bad(r, 'NAME_RESERVED');
  }
  for (const n of ['ADMIN', 'Ad Min', 'a.d.m.i.n', 'A-d_m i.N', 'Ádmín', 'TURRIFEX', 'Guest', 'g u e s t', 'MoD']) bad(n, 'NAME_RESERVED');
  assert.equal(nameKey(' Á.d m-í_n '), 'admin');
  // only the bare word is reserved: a guest name with digits, or a longer name, is fine
  ok('Guest4821');
  ok('Admiral');
  ok('Modest');
});

test('names: the blocked-word list exists and is empty for now', () => {
  assert.deepEqual([...BLOCKED_WORDS], []);
  assert.ok(NAME_ERROR_CODES.includes('NAME_NOT_ALLOWED'));
});

test('names: anything that is not a string is refused without throwing', () => {
  for (const v of [undefined, null, 5, {}, [], true]) assert.equal(checkName(v).ok, false);
  assert.equal(isValidName('Bálint'), true);
  assert.equal(isValidName('admin'), false);
});

test('guest names: Guest and 4 digits, always valid', () => {
  assert.equal(guestName(() => 0), 'Guest0000');
  assert.equal(guestName(() => 0.4821), 'Guest4821');
  assert.equal(guestName(() => 0.99999), 'Guest9999');
  for (let i = 0; i < 200; i++) {
    const g = guestName(Math.random);
    assert.match(g, /^Guest\d{4}$/);
    assert.ok(isValidName(g));
  }
});
