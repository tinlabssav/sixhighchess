// The front page (src/front-page.js) and its game windows (src/new-game.js): fields per window, time presets,
// remembered values, the first values from old settings, and the rule for the first-visit "Your name" window.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NEW_GAME_KINDS, NEW_GAME_FIELDS, NEW_GAME_ONLINE, TIME_PRESETS, TIME_CUSTOM, newGameDefaults, cleanNewGame, newGameTime,
  newGameConfig, newGameFromLegacy, newGameSettings, timePresetId,
} from '../src/new-game.js';
import { HOME_BOXES, NAME_POPUP_FIRST_VISIT_ONLY, namePopupWanted } from '../src/front-page.js';
import { clockConfig } from '../src/clock.js';

test('the front page has five boxes in the agreed order; the two online ones need the server', () => {
  assert.deepEqual(HOME_BOXES.map((b) => b.id), ['daily', 'classic', 'marathon', 'puzzles', 'rush', 'computer', 'local']);
  assert.deepEqual(HOME_BOXES.filter((b) => b.online).map((b) => b.id), ['classic', 'marathon']);
  assert.deepEqual(NEW_GAME_KINDS, ['classic', 'marathon', 'computer', 'local']);
});

test('each window shows only what is relevant to it', () => {
  assert.deepEqual(NEW_GAME_FIELDS.classic, ['time', 'size', 'who', 'color']);
  assert.deepEqual(NEW_GAME_FIELDS.marathon, ['points', 'time', 'size', 'who', 'color']);
  assert.deepEqual(NEW_GAME_FIELDS.computer, ['mode', 'points', 'level', 'color', 'time', 'size']);
  assert.deepEqual(NEW_GAME_FIELDS.local, ['mode', 'points', 'time', 'size', 'load']);
  for (const kind of NEW_GAME_KINDS) {
    // rarely used options stay in Settings, Game settings
    for (const f of ['first', 'threefold', 'arrows', 'repetition']) assert.ok(!NEW_GAME_FIELDS[kind].includes(f), `${kind}: ${f}`);
    assert.equal(NEW_GAME_FIELDS[kind].includes('who'), NEW_GAME_ONLINE[kind]);
  }
});

test('time presets: Unlimited, 1+0, 3+2, 5+3, 10+0, 15+10, then Custom; each is a valid clock', () => {
  assert.deepEqual(TIME_PRESETS.map((p) => p.id), ['unlimited', '1+0', '3+2', '5+3', '10+0', '15+10']);
  assert.equal(TIME_CUSTOM, 'custom');
  for (const p of TIME_PRESETS.slice(1)) {
    const tc = newGameTime({ time: p.id });
    assert.deepEqual(tc, { baseMin: p.baseMin, incSec: p.incSec });
    assert.ok(clockConfig(tc.baseMin, tc.incSec), p.id);
  }
  assert.equal(newGameTime({ time: 'unlimited' }), null);
  assert.deepEqual(newGameTime({ time: 'custom', baseMin: 0.5, incSec: 7 }), { baseMin: 0.5, incSec: 7 });
  assert.equal(timePresetId(3, 2), '3+2');
  assert.equal(timePresetId(4, 2), 'custom');
  assert.equal(timePresetId(3, 2, true), 'unlimited');
});

test('defaults: colour random, link only, unlimited, 5x5; Classic and Marathon have a fixed mode', () => {
  for (const kind of NEW_GAME_KINDS) {
    const d = newGameDefaults(kind);
    assert.equal(d.color, 'random');
    assert.equal(d.who, 'link');
    assert.equal(d.time, 'unlimited');
    assert.equal(d.size, 5);
    assert.equal(d.winPoints, 6);
  }
  assert.equal(cleanNewGame('classic', { mode: 'sixth' }).mode, 'basic');
  assert.equal(cleanNewGame('marathon', { mode: 'basic' }).mode, 'sixth');
  assert.equal(cleanNewGame('local', { mode: 'sixth' }).mode, 'sixth');
});

test('remembered values are cleaned when read', () => {
  const v = cleanNewGame('computer', { mode: 'x', winPoints: 99, size: 3, time: '2+1', baseMin: 0, incSec: 0, color: 'blue', who: 'all', level: 'grandmaster' });
  assert.deepEqual(v, { ...newGameDefaults('computer'), winPoints: 12, baseMin: 0, incSec: 1 });
  assert.deepEqual(cleanNewGame('local', { winPoints: '0', baseMin: 4.4, incSec: 22 }), { ...newGameDefaults('local'), winPoints: 1, baseMin: 4, incSec: 20 });
  assert.deepEqual(cleanNewGame('classic', null), newGameDefaults('classic'));
});

test('the engine config: online games leave the first move to the server (red), local games take it from Settings', () => {
  const v = { ...newGameDefaults('marathon'), winPoints: 4, size: 4 };
  assert.deepEqual(newGameConfig('marathon', v, { firstPlayer: 'w', drawOnThreefold: false }), { mode: 'sixth', size: 4, winPoints: 4, drawOnThreefold: false });
  assert.deepEqual(newGameConfig('local', { ...newGameDefaults('local'), mode: 'sixth' }, { firstPlayer: 'w', drawOnThreefold: true }), {
    mode: 'sixth', size: 5, winPoints: 6, drawOnThreefold: true, firstPlayer: 'w',
  });
  assert.equal(newGameConfig('classic', { ...newGameDefaults('classic'), mode: 'sixth' }).mode, 'basic');
});

test('settings saved before the windows existed give each window its first values; saved values win after that', () => {
  const old = { mode: 'sixth', winPoints: 8, size: 4, unlimited: false, baseMin: 10, incSec: 0, onlineColor: 'w', botLevel: 'hard', botColor: 'r' };
  const all = newGameSettings(old);
  assert.deepEqual(Object.keys(all), NEW_GAME_KINDS);
  assert.equal(all.local.mode, 'sixth');
  assert.equal(all.local.time, '10+0');
  assert.equal(all.computer.level, 'hard');
  assert.equal(all.computer.color, 'r');
  assert.equal(all.classic.color, 'w');
  assert.equal(all.classic.mode, 'basic');
  assert.equal(all.marathon.winPoints, 8);
  assert.equal(all.marathon.size, 4);
  assert.equal(newGameFromLegacy('local', { unlimited: false, baseMin: 7, incSec: 3 }).time, 'custom');
  assert.equal(newGameFromLegacy('local', {}).time, 'unlimited');
  const later = newGameSettings({ ...old, newGame: { local: { mode: 'basic', time: '3+2' } } });
  assert.equal(later.local.mode, 'basic');
  assert.equal(later.local.time, '3+2');
  assert.equal(later.computer.level, 'hard'); // a window not saved yet still starts from the old settings
});

test('the "Your name" window: first visit only, never through a link or during a game', () => {
  assert.equal(NAME_POPUP_FIRST_VISIT_ONLY, true);
  assert.equal(namePopupWanted({ nameSeen: false }), true);
  assert.equal(namePopupWanted({ nameSeen: true }), false);
  assert.equal(namePopupWanted({ nameSeen: false, deepLink: true }), false);
  assert.equal(namePopupWanted({ nameSeen: false, gameInProgress: true }), false);
});
