// Milestone 5: names typed by other people must only ever reach the page as text. src/ui.js builds most of its HTML
// as strings, so names go in through empty <bdi class="pname"> placeholders that fillNames() fills with textContent,
// and through setNotice(), which uses textContent. This test reads the source and the built page to keep it that way.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');

test('the page never puts a player name into HTML: no name inside a ${...} of a template string', () => {
  // the expressions that hold a name typed by a person
  const NAME_EXPR = /names\s*\[|names\.(r|w)\b|playerName\(|myName\(|settings\.name|\.dataset\.name/;
  for (const [i, line] of ui.split('\n').entries()) {
    if (/^\s*setNotice\(/.test(line)) continue; // notices are shown with textContent (checked below)
    for (const m of line.matchAll(/\$\{([^}]*)\}/g)) {
      // t(key, { name: nameSlot(c) }) puts in the placeholder, not the name: allowed
      const expr = m[1].replace(/nameSlot\([^)]*\)/g, '');
      assert.ok(!NAME_EXPR.test(expr), `src/ui.js:${i + 1} puts a name into a template string: ${m[0]}`);
    }
  }
});

test('names are filled in with textContent, and notices are shown with textContent', () => {
  const fill = /function fillNames[\s\S]*?\n}/.exec(ui);
  assert.ok(fill, 'fillNames is missing');
  assert.match(fill[0], /\.textContent = playerName\(/);
  assert.doesNotMatch(fill[0], /innerHTML|insertAdjacentHTML|outerHTML/);
  assert.match(ui, /byId\('notice'\)\.textContent = noticeText/);
  assert.doesNotMatch(ui, /byId\('notice'\)\.innerHTML/);
  // the name placeholder takes nothing from outside but the colour
  assert.match(ui, /const nameSlot = \(c\) => `<bdi class="pname" data-c="\$\{c === 'w' \? 'w' : 'r'\}"><\/bdi>`;/);
});

test('the lobby list (milestone 6) is built with createElement and textContent, never as HTML', () => {
  const fn = /function renderSeeks[\s\S]*?\n}/.exec(ui);
  assert.ok(fn, 'renderSeeks is missing');
  assert.doesNotMatch(fn[0], /innerHTML|insertAdjacentHTML|outerHTML|`/);
  assert.match(fn[0], /name\.textContent = String\(g\.name\)/);
  // the other lobby renderers use HTML strings, but only with our own texts: never anything from the list
  for (const other of ['renderQuick', 'renderLobby']) {
    const body = new RegExp(`function ${other}[\\s\\S]*?\\n}`).exec(ui)[0];
    assert.doesNotMatch(body, /\.games|g\.name|\.name\b/, other);
  }
});

test('the built page contains the shared name rule', () => {
  const html = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('function checkName('));
  assert.ok(html.indexOf('const NAME_ERROR_CODES') < html.indexOf('const ERROR_CODES'), 'names.js must come before protocol.js');
});

test('milestone 14: names in puzzle lists and on the leaderboard are put in with textContent only', () => {
  const social = fs.readFileSync(new URL('../src/puzzle-social.js', import.meta.url), 'utf8');
  assert.doesNotMatch(social, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
  // the name goes in as an element's text (puzzleSocialEl sets textContent)
  assert.match(social, /puzzleSocialEl\('bdi', 'pname', n\.name\)/);
  assert.match(social, /puzzleSocialEl\('bdi', 'pname', r\.name\)/);
  assert.match(/function puzzleSocialEl[\s\S]*?\n}/.exec(social)[0], /el\.textContent = String\(text\)/);
  // ui.js never touches the names of the stats or the board itself
  for (const m of ui.matchAll(/stats\.names|board\.top|data\.top\[/g)) assert.fail(`src/ui.js handles names itself: ${m[0]}`);
  // the admin page shows a reported name as text
  const admin = fs.readFileSync(new URL('../src/admin.js', import.meta.url), 'utf8');
  assert.match(admin, /name\.textContent = String\(r\.name \|\| ''\)/);
  assert.doesNotMatch(admin, /innerHTML/);
});

test('milestone 14: nothing of the puzzle results runs in the offline single file', () => {
  for (const fn of ['puzzleResultOpened', 'puzzleResultSend', 'openLeaderboard']) {
    const body = new RegExp(`function ${fn}[\\s\\S]*?\\n}`).exec(ui)[0];
    assert.match(body, /if \(!onlineAvailable\(\)( \|\| [^\n]*)?\) return;/, fn);
  }
  assert.match(ui, /byId\('puzzlesettings'\)\.hidden = !can;/);
});
