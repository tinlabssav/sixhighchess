// Milestone 9: the page asks no other site for anything (fonts are our own files), and the static files are in place.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { headersFile, robotsFile } from '../worker/headers.js';

const html = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');

test('the page loads nothing from another site', () => {
  assert.doesNotMatch(html, /googleapis|gstatic|cdn\.|unpkg|jsdelivr/i);
  // no attribute or CSS url() pointing at another host
  assert.doesNotMatch(html, /(src|href)\s*=\s*["']?(https?:)?\/\/(?!\$\{)/i);
  assert.doesNotMatch(html, /url\(\s*["']?(https?:)?\/\//i);
  assert.doesNotMatch(html, /@import/);
});

test('the title font is embedded, the body fonts are self-hosted with their CSS', () => {
  assert.match(html, /font-family: 'Turrifex Title';\s*src: local\('Saira Extra Condensed SemiBold'\), local\('SairaExtraCondensed-SemiBold'\), url\(data:font\/woff2;base64,/);
  const css = fs.readFileSync(new URL('../dist/fonts/fonts.css', import.meta.url), 'utf8');
  for (const [, file] of css.matchAll(/url\(([^)]+)\)/g)) {
    assert.match(file, /^[a-z0-9-]+\.woff2$/, 'a file next to fonts.css');
    assert.ok(fs.existsSync(new URL(`../dist/fonts/${file}`, import.meta.url)), file);
  }
  assert.match(html, /fontCss\.href = '\/fonts\/fonts\.css'/);
  assert.ok(!fs.existsSync(new URL('../dist/fonts/Abolition-Regular.woff2', import.meta.url)), 'never ship Abolition');
});

test('dist/_headers and dist/robots.txt match worker/headers.js', () => {
  assert.equal(fs.readFileSync(new URL('../dist/_headers', import.meta.url), 'utf8'), headersFile());
  assert.equal(fs.readFileSync(new URL('../dist/robots.txt', import.meta.url), 'utf8'), robotsFile());
  for (const p of ['/g/', '/admin', '/ws/', '/api/']) assert.match(robotsFile(), new RegExp(`^Disallow: ${p}$`, 'm'));
});

test('the home page has a language, a title and a description', () => {
  assert.match(html, /^<!DOCTYPE html>\n<html lang="en">/);
  assert.match(html, /<title>Turrifex<\/title>/);
  const d = /<meta name="description" content="([^"]+)">/.exec(html);
  assert.ok(d && d[1].length > 80 && d[1].length < 300);
  assert.match(d[1], /based on Six MaKING by József Dorsonczky/);
});
