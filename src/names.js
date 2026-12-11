/**
 * Player names (milestone 5): the one rule for what a name may be, shared by the server (server/room.js decides) and
 * the page (src/ui.js checks the same rule to give a friendly message before sending). Pure: no DOM, no storage.
 * Randomness for guest names is passed in.
 *
 * A name, after cleaning (Unicode NFC, trimmed, runs of spaces collapsed to one):
 *  - is 2-20 visible characters (grapheme clusters: "é" written as e + accent counts as one);
 *  - contains only letters of any script (with their combining marks), digits, single spaces and _ - .
 *    So no control characters, zero-width characters, text-direction controls (such as U+202E), emoji, or
 *    invisible letters (Hangul fillers, variation selectors);
 *  - contains at least one letter (not only digits or punctuation);
 *  - is not a reserved name (compared without case, accents, spaces or punctuation);
 *  - is not on the blocked-word list (empty for now; see BLOCKED_WORDS).
 */

export const NAME_MIN = 2;
export const NAME_MAX = 20;
/** A combining mark may not stand alone, and a visible character may carry at most this many (against "Zalgo" text). */
export const MAX_MARKS_PER_CHARACTER = 3;

/** Error codes for a name that is not accepted. The server sends them; the page translates them. */
export const NAME_ERROR_CODES = Object.freeze([
  'NAME_TOO_SHORT', // fewer than 2 visible characters (also: no name, or not text)
  'NAME_TOO_LONG', // more than 20 visible characters
  'NAME_BAD_CHARACTERS', // something other than letters, digits, single spaces and _ - .
  'NAME_NEEDS_LETTER', // only digits and punctuation
  'NAME_RESERVED', // a reserved name such as "admin"
  'NAME_NOT_ALLOWED', // on the blocked-word list
]);

/** Reserved names, as keys (see nameKey): lower case letters and digits only. "guest" alone; "Guest4821" is fine. */
export const RESERVED_NAMES = Object.freeze([
  'turrifex', 'admin', 'administrator', 'moderator', 'mod', 'support', 'staff', 'system', 'server',
  'anonymous', 'guest', 'official', 'root',
]);

/**
 * Words a name may not contain, as keys (lower case letters and digits, no accents). Empty on purpose: the list is
 * decided separately. A name is refused with NAME_NOT_ALLOWED when its key contains one of these.
 */
export const BLOCKED_WORDS = Object.freeze([]);

const ALLOWED_CHAR = /^[\p{L}\p{Mn}\p{Mc}\p{Nd} _.\-]$/u;
const MARK = /^\p{M}$/u;
// letters and marks that show nothing: Hangul fillers, variation selectors, the combining grapheme joiner
const INVISIBLE = /[\u115F\u1160\u3164\uFFA0\u034F\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;
const LETTER = /\p{L}/u;

/** Splits text into visible characters (grapheme clusters); falls back to code points plus following marks. */
export function graphemes(text) {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (s) => s.segment);
  }
  const out = [];
  for (const ch of text) {
    if (MARK.test(ch) && out.length) out[out.length - 1] += ch;
    else out.push(ch);
  }
  return out;
}

/**
 * The cleaned form of a name: NFC, ordinary spaces trimmed and runs of them collapsed to one. Only U+0020 counts as a
 * space here: other white space (tabs, no-break and zero-width spaces) is not cleaned away but refused by checkName.
 */
export function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.normalize('NFC').replace(/ {2,}/g, ' ').replace(/^ | $/g, '');
}

/** The comparison key of a name: without case, accents, spaces or punctuation ("A.d m-í_n" -> "admin"). */
export function nameKey(name) {
  return cleanName(name).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{Nd}]/gu, '');
}

/**
 * Checks a name. Returns { ok: true, name } with the cleaned name to store and show, or { ok: false, code } with one
 * of NAME_ERROR_CODES. Never throws, whatever `raw` is.
 */
export function checkName(raw) {
  // a very long string is refused before any work is done on it
  if (typeof raw !== 'string') return { ok: false, code: 'NAME_TOO_SHORT' };
  if (raw.length > NAME_MAX * 16) return { ok: false, code: 'NAME_TOO_LONG' };
  const name = cleanName(raw);
  const chars = graphemes(name);
  for (const g of chars) {
    const cps = Array.from(g);
    // every visible character starts with a letter, digit, space or symbol and carries at most a few marks
    if (MARK.test(cps[0]) || cps.length > 1 + MAX_MARKS_PER_CHARACTER) return { ok: false, code: 'NAME_BAD_CHARACTERS' };
    for (const cp of cps) if (!ALLOWED_CHAR.test(cp) || INVISIBLE.test(cp)) return { ok: false, code: 'NAME_BAD_CHARACTERS' };
    // a mark on a space or symbol (e.g. " \u0301") is not a letter's accent
    if (cps.length > 1 && !LETTER.test(cps[0])) return { ok: false, code: 'NAME_BAD_CHARACTERS' };
  }
  if (chars.length < NAME_MIN) return { ok: false, code: 'NAME_TOO_SHORT' };
  if (chars.length > NAME_MAX) return { ok: false, code: 'NAME_TOO_LONG' };
  if (!LETTER.test(name)) return { ok: false, code: 'NAME_NEEDS_LETTER' };
  const key = nameKey(name);
  if (RESERVED_NAMES.includes(key)) return { ok: false, code: 'NAME_RESERVED' };
  if (BLOCKED_WORDS.some((w) => key.includes(w))) return { ok: false, code: 'NAME_NOT_ALLOWED' };
  return { ok: true, name };
}

/** True if `raw` is an acceptable name. */
export const isValidName = (raw) => checkName(raw).ok;

/**
 * A guest name: "Guest" and 4 digits, e.g. Guest4821. `random` returns a number in [0, 1)
 * (the page and the server pass a crypto-based one).
 */
export function guestName(random) {
  const n = Math.floor(random() * 10000) % 10000;
  return 'Guest' + String(n).padStart(4, '0');
}
