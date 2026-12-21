// Link previews (worker/preview.js): Open Graph and Twitter tags in the HTML, without JavaScript.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PREVIEW_END, PREVIEW_IMAGE, PREVIEW_START, previewBlock, previewKind, previewLanguage, previewPage, previewTags } from '../worker/preview.js';
import { CONTENT_SECURITY_POLICY, isNoindexPath } from '../worker/headers.js';
import { LANGUAGES, t } from '../src/i18n.js';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url));
const dist = () => read('../dist/index.html').toString('utf8');
const metas = (html) => Object.fromEntries([...html.matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]*)">/g)].map((m) => [m[1], m[2]]));
const langs = LANGUAGES.map((l) => (typeof l === 'string' ? l : l.code));

test('which paths get preview tags: the front page and /daily; game pages, admin and the rest none', () => {
  for (const p of ['/', '/index.html']) assert.equal(previewKind(p), 'home', p);
  for (const p of ['/daily', '/daily/']) assert.equal(previewKind(p), 'daily', p);
  for (const p of ['/g/abcdefghjkmn', '/admin', '/api/daily', '/dailyx', '/daily/1', '/puzzles/classic.json']) assert.equal(previewKind(p), null, p);
});

test('the language comes from Accept-Language (weights respected), English otherwise', () => {
  assert.equal(previewLanguage(undefined), 'en');
  assert.equal(previewLanguage(''), 'en');
  assert.equal(previewLanguage('hu-HU,hu;q=0.9,en-US;q=0.8'), 'hu');
  assert.equal(previewLanguage('nl-NL, de;q=0.7, en;q=0.5'), 'de');
  assert.equal(previewLanguage('en;q=0.2, ru;q=0.9'), 'ru');
  assert.equal(previewLanguage('ja, *;q=0.1'), 'en');
  assert.equal(previewLanguage('fr;q=0, es'), 'es');
});

test('the tags: title, description with the credit line, absolute addresses, the large-picture card', () => {
  const home = metas(previewTags({ kind: 'home', origin: 'https://example.org', lang: 'en' }));
  assert.equal(home['og:title'], 'Turrifex');
  assert.match(home['og:description'], /Six MaKING by József Dorsonczky/);
  assert.equal(home['og:url'], 'https://example.org/');
  assert.equal(home['og:image'], 'https://example.org/og/turrifex-1200x630.png');
  assert.equal(home['twitter:image'], home['og:image']);
  assert.equal(home['twitter:card'], 'summary_large_image');
  assert.equal(home['og:image:width'], '1200');
  assert.equal(home['og:image:height'], '630');
  const daily = metas(previewTags({ kind: 'daily', origin: 'https://example.org', lang: 'en', number: 42 }));
  assert.equal(daily['og:title'], 'Turrifex Daily puzzle #42');
  assert.equal(daily['og:url'], 'https://example.org/daily');
  assert.equal(metas(previewTags({ kind: 'daily', number: 0 }))['og:title'], 'Turrifex Daily puzzle');
});

test('every language has its own texts, quotes and < are escaped, and the credit line is in every description', () => {
  assert.equal(langs.length, 6);
  for (const lang of langs) {
    for (const kind of ['home', 'daily']) {
      const html = previewTags({ kind, origin: 'https://example.org', lang, number: 3 });
      const m = metas(html);
      assert.equal(Object.keys(m).length, 16, `${lang} ${kind}`);
      assert.match(m['og:description'], /Six MaKING/, `${lang} ${kind}`);
      assert.match(m['og:description'], /Dorsonczky/, `${lang} ${kind}`);
      assert.match(m['og:title'], /^Turrifex/, `${lang} ${kind}`);
      assert.ok(!/[{}]/.test(html), `${lang} ${kind}: a placeholder left`);
      if (lang !== 'en') assert.notEqual(m['og:description'], metas(previewTags({ kind, lang: 'en' }))['og:description'], `${lang} ${kind}: not translated`);
    }
  }
  const esc = previewTags({ origin: 'https://x.org/"><script>' });
  assert.ok(!esc.includes('"><script>') && esc.includes('&quot;&gt;&lt;script&gt;'));
});

test('dist/index.html carries the English block (crawlers that reach the file still get the tags, without JavaScript)', () => {
  const html = dist();
  const head = html.slice(0, html.indexOf('<script>'));
  assert.ok(head.includes(previewBlock({ kind: 'home', origin: '', lang: 'en' })));
  assert.equal(html.split(PREVIEW_START).length, 2);
  assert.equal(html.split(PREVIEW_END).length, 2);
});

test('the Worker rewrite: "/" and "/daily" get absolute tags; game pages get the page exactly as before (no tags)', () => {
  const html = dist();
  const home = previewPage(html, { kind: 'home', origin: 'https://example.org', lang: 'de', number: 9 });
  assert.equal(metas(home)['og:image'], 'https://example.org/og/turrifex-1200x630.png');
  assert.equal(metas(home)['og:locale'], 'de_DE');
  const daily = previewPage(html, { kind: 'daily', origin: 'https://example.org', lang: 'en', number: 9 });
  assert.equal(metas(daily)['og:title'], 'Turrifex Daily puzzle #9');
  const game = previewPage(html, { kind: null });
  assert.ok(!game.includes('og:') && !game.includes(PREVIEW_START));
  assert.equal(game, html.replace(/<!--preview-->[\s\S]*?<!--\/preview-->\n/, ''));
  assert.ok(isNoindexPath('/g/abcdefghjkmn'));
  assert.ok(!isNoindexPath('/daily') && !isNoindexPath('/'));
  assert.equal(previewPage('<p>no block</p>', { kind: 'home', origin: '' }), '<p>no block</p>');
});

test('the picture: a committed 1200 x 630 PNG, copied to dist/og, served from the site itself (CSP: no other host)', () => {
  for (const p of ['../static/og/turrifex-1200x630.png', '../dist/og/turrifex-1200x630.png']) {
    const png = read(p);
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG', p);
    assert.equal(png.readUInt32BE(16), PREVIEW_IMAGE.width, p);
    assert.equal(png.readUInt32BE(20), PREVIEW_IMAGE.height, p);
    assert.ok(png.length < 600 * 1024, `${p}: ${png.length} bytes (WhatsApp skips large pictures)`);
  }
  assert.ok(read('../static/og/turrifex-1200x630.png').equals(read('../dist/og/turrifex-1200x630.png')));
  assert.ok(PREVIEW_IMAGE.path.startsWith('/'));
  assert.match(CONTENT_SECURITY_POLICY, /img-src 'self' data:/);
  const wrangler = read('../wrangler.jsonc').toString('utf8');
  const first = JSON.parse(/"run_worker_first": (\[[^\]]*\])/.exec(wrangler)[1]);
  for (const p of ['/', '/daily', '/daily/', '/g/*']) assert.ok(first.includes(p), p);
  assert.ok(!first.some((p) => p.startsWith('/og')), 'the picture is a static file');
});

test('texts exist in all six languages', () => {
  for (const lang of langs) for (const k of ['og.desc', 'og.dailyTitle', 'og.dailyTitleSoon', 'og.dailyDesc', 'og.imageAlt']) assert.notEqual(t(k, { num: 1 }, lang), k, `${lang} ${k}`);
});
