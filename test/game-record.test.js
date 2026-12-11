// Milestone 7: game records, their text form (FORMAT.md), import checks and replays from the saved record alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeNet, TOKENS, playOut } from './helpers/net.js';
import { LocalSession } from '../src/session.js';
import { ReplaySession } from '../src/replay-session.js';
import { newGame, applyMove, positionKey } from '../src/engine.js';
import {
  exportGameText, parseGameText, gameRecordFrom, gameRecordOfSession, gameRecordReplay, gameTextFileName,
  GAME_TEXT_ERRORS, GAME_TEXT_MAX_LENGTH, GAME_TEXT_MAX_MOVES, GAME_TEXT_VERSION,
} from '../src/game-record.js';
import { gameRecordResponse } from '../worker/game-record-route.js';
import { STRINGS } from '../src/i18n.js';

const MIN = 60000;

/** A two-player online game in memory (room + two RemoteSession clients). */
function online(options = {}, t0 = 0) {
  const net = makeNet({ hostToken: TOKENS.a, ...options }, t0);
  const r = net.connect('A', TOKENS.a, 'Anna');
  const w = net.connect('B', TOKENS.b, 'Béla');
  return { net, r, w, room: net.room };
}

/** What the page gets for a finished game: through the HTTP route and JSON, as over the network. */
async function served(room) {
  const res = await gameRecordResponse('GET', 'abcdefghjkmn', async () => ({ status: 'finished', game: room.publicRecord() }));
  assert.equal(res.status, 200);
  return JSON.parse(JSON.stringify(res.body)).game;
}

const play = (game, moves) => {
  for (const m of moves) {
    const c = game.room.state.turn === 'r' ? game.r : game.w;
    assert.equal(c.session.submit(m).ok, true, m);
  }
};

const REPETITION = ['+a1', '+a2', '+b1', 'a2-a1', '+d5', '+d4', '+e5', 'd4-d5', '1a1-b1', '1d5-e5', '1b1-a1', '1e5-d5', '1a1-b1', '1d5-e5', '1b1-a1', '1e5-d5'];

/** One finished game for every way a game can end, each as the server saved it. */
async function savedGames() {
  const games = [];
  const add = (label, g) => games.push({ label, room: g.room });
  { const g = online({ config: { mode: 'basic' } }); playOut(g.net, { r: g.r, w: g.w }, { msPerMove: 1000 }); add('king', g); }
  { const g = online({ config: { mode: 'sixth', winPoints: 3 } }); playOut(g.net, { r: g.r, w: g.w }, { msPerMove: 1000 }); add('points', g); }
  { const g = online({ config: { mode: 'sixth', winPoints: 6 } }); playOut(g.net, { r: g.r, w: g.w }, { msPerMove: 1000 }); add('marathon to 6', g); }
  { const g = online(); play(g, REPETITION); add('repetition', g); }
  {
    const g = online({ timeControl: { baseMs: MIN, incMs: 0 } });
    play(g, ['+a1', '+b1', '+c1']);
    g.net.advance(MIN);
    g.net.tick();
    add('timeout', g);
  }
  { const g = online(); play(g, ['+a1', '+b1', '+c1']); g.r.session.resign('r'); add('resignation', g); }
  {
    const g = online();
    play(g, ['+a1', '+b1']);
    g.w.close();
    g.net.advance(2 * MIN);
    g.r.session.claimVictory();
    add('left', g);
  }
  {
    const g = online();
    play(g, ['+a1', '+b1', '+c1']);
    g.r.close();
    g.w.close();
    g.net.advance(30 * MIN);
    g.net.tick();
    add('abandoned', g);
  }
  { const g = online(); play(g, ['+a1']); g.r.session.abort(); add('aborted', g); }
  { const net = makeNet({ hostToken: TOKENS.a }, 0); net.connect('A', TOKENS.a); net.advance(60 * MIN); net.tick(); games.push({ label: 'notStarted', room: net.room }); }
  {
    const g = online({ timeControl: { baseMs: 5 * MIN, incMs: 0 } });
    play(g, ['+a1', '+b1', '+c1']);
    g.r.session.undo(); // take-back of +c1
    g.w.session.answerTakeback(true);
    play(g, ['+d1', '+e1']);
    g.w.session.resign('w');
    add('take-back then resignation', g);
  }
  return games;
}

test('the replay of every saved game ends in the position and result the server recorded', async () => {
  const games = await savedGames();
  const reasons = new Set();
  for (const { label, room } of games) {
    assert.ok(room.result, `${label}: the game must be over`);
    reasons.add(room.result.reason);
    const replay = new ReplaySession(gameRecordFrom(await served(room)));
    assert.deepEqual(replay.finalState, room.state, label);
    assert.deepEqual(replay.finalState.result, room.result, label);
    assert.deepEqual(replay.moves.map((m) => m.notation), room.moves, label);
    // every position on the way is the engine's too
    assert.equal(replay.states.length, room.states.length, label);
    replay.states.forEach((s, i) => assert.equal(positionKey(s), positionKey(room.states[i]), `${label}, ply ${i}`));
  }
  for (const reason of ['king', 'points', 'repetition', 'timeout', 'resignation', 'left', 'abandoned', 'aborted', 'notStarted']) {
    assert.ok(reasons.has(reason), `no saved game ended by ${reason}`);
  }
});

test('round trip: a full Classic and a full Marathon game, exported and imported, give the same game', async () => {
  for (const config of [{ mode: 'basic' }, { mode: 'sixth', winPoints: 6 }]) {
    const g = online({ config, timeControl: { baseMs: 10 * MIN, incMs: 5000 } });
    playOut(g.net, { r: g.r, w: g.w }, { msPerMove: 1000 });
    const record = gameRecordFrom(await served(g.room));
    const text = exportGameText(record);
    const back = parseGameText(text);
    assert.equal(back.ok, true, JSON.stringify(back));
    assert.deepEqual(back.final, g.room.state, config.mode);
    assert.deepEqual(back.final.result, g.room.result);
    assert.deepEqual(back.record.moves, g.room.moves);
    assert.deepEqual(back.record, record);
    assert.equal(exportGameText(back.record), text); // stable
    assert.ok(g.room.moves.length > 10);
  }
  // and a local (hot-seat) game, from the session the page uses
  const local = new LocalSession({ mode: 'sixth', winPoints: 2, firstPlayer: 'w', size: 4 });
  let guard = 0;
  while (!local.state.result && guard++ < 500) local.submit(local.legalMoves()[guard % local.legalMoves().length]);
  const rec = gameRecordOfSession(local, { date: '2026-12-11' });
  const back = parseGameText(exportGameText(rec));
  assert.equal(back.ok, true);
  assert.deepEqual(back.final, local.state);
  assert.deepEqual(back.record, rec);
});

test('an export of a game with a take-back is the final move list, not the history', async () => {
  // online: the take-back removes +c1 from the server's list
  const g = online({ timeControl: { baseMs: 5 * MIN, incMs: 0 } });
  play(g, ['+a1', '+b1', '+c1']);
  g.r.session.undo();
  g.w.session.answerTakeback(true);
  play(g, ['+d1']);
  g.r.session.resign('r');
  const text = exportGameText(gameRecordFrom(await served(g.room)));
  assert.match(text, /\n1\. \+a1 \+b1\n2\. \+d1\n$/);
  assert.doesNotMatch(text, /c1/);
  // the player's own page exports the same moves
  assert.equal(exportGameText(gameRecordOfSession(g.r.session, { names: g.r.session.names, date: gameRecordFrom(await served(g.room)).date })), text);
  // local timed game: undo is a take-back there too
  const local = new LocalSession({}, { clock: { baseMs: MIN, incMs: 0 }, now: () => 0 });
  for (const m of ['+a1', '+b1', '+c1']) local.submit(m);
  local.undo();
  local.submit('+e5');
  assert.deepEqual(gameRecordOfSession(local).moves, ['+a1', '+b1', '+e5']);
});

test('the text form: header, numbered moves, and nothing but what the page shows', async () => {
  const g = online({ config: { mode: 'sixth', winPoints: 4 }, timeControl: { baseMs: 15000, incMs: 2000 } }, Date.UTC(2026, 11, 11, 10));
  play(g, ['+a1', '+b1', '+c1']);
  g.w.session.resign('w');
  const text = exportGameText(gameRecordFrom(await served(g.room)));
  assert.equal(
    text,
    [
      'Turrifex game record',
      'Format: 1',
      'Mode: Marathon',
      'Win points: 4',
      'Board: 5x5',
      'First move: Red',
      'Repetition draw: yes',
      'Time control: ¼+2',
      'Red: Anna',
      'White: Béla',
      'Result: Red wins',
      'Reason: resignation',
      'Date: 2026-12-11',
      '',
      '1. +a1 +b1',
      '2. +c1',
      '',
    ].join('\n'),
  );
  for (const secret of [TOKENS.a, TOKENS.b, 'token']) assert.ok(!text.includes(secret), secret);
  assert.equal(gameTextFileName({ date: '2026-12-11' }, 'abcdefghjkmn'), 'turrifex-2026-12-11-abcdefghjkmn.txt');
  assert.equal(gameTextFileName({ date: null }), 'turrifex-game.txt');
});

test('exports and served records never contain tokens, presence or connection data', async () => {
  for (const { label, room } of await savedGames()) {
    const body = await served(room);
    const json = JSON.stringify(body);
    for (const tok of Object.values(TOKENS)) assert.ok(!json.includes(tok), `${label}: token in the record`);
    assert.deepEqual(Object.keys(body).sort(), ['config', 'endedAt', 'moves', 'names', 'result', 'timeControl']);
    for (const key of ['seats', 'away', 'awaySince', 'spectators', 'conns', 'reserved', 'listed', 'next', 'rematch']) {
      assert.ok(!json.includes(`"${key}"`), `${label}: ${key}`);
    }
    const text = exportGameText(gameRecordFrom(body));
    for (const tok of Object.values(TOKENS)) assert.ok(!text.includes(tok), label);
  }
});

// ---------- import: everything that must be refused --------------------------------------------

const GOOD = exportGameText({
  config: { mode: 'basic', winPoints: 6, size: 5, firstPlayer: 'r', drawOnThreefold: true },
  timeControl: null,
  names: { r: 'Anna', w: null },
  moves: ['+a1', '+b1', '+c1', '+d1'],
  result: { winner: 'w', reason: 'resignation' },
  date: '2026-12-11',
});

const refuse = (text, code, extra = {}) => {
  const res = parseGameText(text);
  assert.equal(res.ok, false, `accepted: ${String(text).slice(0, 80)}`);
  assert.equal(res.code, code, String(text).slice(0, 200));
  for (const [k, v] of Object.entries(extra)) assert.equal(res[k], v, k);
  return res;
};

test('import: a good file loads; spacing, Windows line ends and a byte-order mark do not matter', () => {
  const res = parseGameText(GOOD);
  assert.equal(res.ok, true);
  assert.deepEqual(res.record.names, { r: 'Anna', w: null });
  assert.deepEqual(res.final.result, { winner: 'w', reason: 'resignation' });
  const messy = '﻿\n  ' + GOOD.replace(/\n/g, '  \r\n').replace('Mode: Classic', 'mode:   classic');
  assert.equal(parseGameText(messy).ok, true);
});

test('import: bad header lines are refused', () => {
  refuse('', 'IMPORT_EMPTY');
  refuse('\n\n  \n', 'IMPORT_EMPTY');
  refuse(GOOD.replace('Turrifex game record', 'Chess game'), 'IMPORT_NOT_A_GAME');
  refuse(GOOD.replace('Mode: Classic', 'Mode: Blitz'), 'IMPORT_BAD_HEADER', { line: 3 });
  refuse(GOOD.replace('Win points: 6', 'Win points: 13'), 'IMPORT_BAD_HEADER');
  refuse(GOOD.replace('Board: 5x5', 'Board: 8x8'), 'IMPORT_BAD_HEADER');
  refuse(GOOD.replace('Time control: none', 'Time control: 7+0.5'), 'IMPORT_BAD_HEADER');
  refuse(GOOD.replace('Time control: none', 'Time control: 0+0'), 'IMPORT_BAD_HEADER');
  refuse(GOOD.replace('Date: 2026-12-11', 'Date: yesterday'), 'IMPORT_BAD_HEADER');
  refuse(GOOD.replace('Reason: resignation', 'Reason: magic'), 'IMPORT_BAD_HEADER');
  refuse(GOOD.replace('Result: White wins', 'Result: Draw'), 'IMPORT_BAD_HEADER');
  refuse(GOOD.replace('Result: White wins', 'Result: Unfinished'), 'IMPORT_BAD_HEADER');
  refuse(GOOD.replace('Red: Anna', 'Red: admin'), 'IMPORT_BAD_HEADER'); // a reserved name
  refuse(GOOD.replace('Red: Anna', 'Colour: red'), 'IMPORT_BAD_HEADER'); // unknown line
  refuse(GOOD.replace('Red: Anna\n', ''), 'IMPORT_BAD_HEADER'); // missing line
  refuse(GOOD.replace('Red: Anna', 'Red: Anna\nRed: Anna'), 'IMPORT_BAD_HEADER'); // twice
  refuse(GOOD.replace('Format: 1\n', ''), 'IMPORT_BAD_HEADER');
});

test('import: an unknown format version is refused, as is a file cut off', async () => {
  refuse(GOOD.replace('Format: 1', 'Format: 2'), 'IMPORT_VERSION');
  refuse(GOOD.replace('Format: 1', 'Format: one'), 'IMPORT_BAD_HEADER');
  assert.equal(GAME_TEXT_VERSION, 1);
  // cut in the header
  refuse(GOOD.slice(0, GOOD.indexOf('Result:')), 'IMPORT_BAD_HEADER');
  refuse(GOOD.slice(0, GOOD.indexOf('White:') + 4), 'IMPORT_BAD_HEADER');
  // cut in the moves of a game the board decided: the result is not reached
  const g = online({ config: { mode: 'basic' } });
  playOut(g.net, { r: g.r, w: g.w }, { msPerMove: 1000 });
  assert.equal(g.room.result.reason, 'king');
  const king = parseGameText(exportGameText(gameRecordFrom(await served(g.room))));
  assert.equal(king.ok, true);
  const text = exportGameText(king.record);
  refuse(text.slice(0, text.lastIndexOf('\n', text.length - 2) + 1), 'IMPORT_RESULT');
  // cut in the middle of a move: that move does not exist
  const cut = text.slice(0, text.length - 3);
  assert.equal(parseGameText(cut).ok, false);
});

test('import: an illegal move is refused with its move number, and nothing else is read', () => {
  // move 3 (red's second): a1 is taken
  const res = refuse(GOOD.replace('2. +c1 +d1', '2. +a1 +d1'), 'IMPORT_ILLEGAL_MOVE', { ply: 3, color: 'r' });
  assert.equal(res.record, undefined);
  refuse(GOOD.replace('2. +c1 +d1', '2. +c1 zz9'), 'IMPORT_ILLEGAL_MOVE', { ply: 4, color: 'w' });
});

test('import: badly numbered move lines are refused', () => {
  refuse(GOOD.replace('2. +c1 +d1', '3. +c1 +d1'), 'IMPORT_BAD_MOVES');
  refuse(GOOD.replace('1. +a1 +b1', '1. +a1\n2. +b1'), 'IMPORT_BAD_MOVES'); // a short line before the last
  refuse(GOOD.replace('2. +c1 +d1', '2. +c1 +d1 +e1'), 'IMPORT_BAD_MOVES');
  refuse(GOOD + 'hello\n', 'IMPORT_BAD_MOVES');
});

test('import: huge files and text that looks like HTML are refused without being read as a game', () => {
  refuse('x'.repeat(GAME_TEXT_MAX_LENGTH + 1), 'IMPORT_TOO_BIG');
  refuse(GOOD + '\n'.repeat(GAME_TEXT_MAX_LENGTH), 'IMPORT_TOO_BIG');
  // more moves than allowed (a back-and-forth with repetition draws switched off)
  const many = [];
  const cycle = ['1a1-b1', '1d5-e5', '1b1-a1', '1e5-d5'];
  const opening = ['+a1', '+a2', '+b1', 'a2-a1', '+d5', '+d4', '+e5', 'd4-d5'];
  for (let i = 0; many.length < GAME_TEXT_MAX_MOVES + 2; i++) many.push(i < opening.length ? opening[i] : cycle[(i - opening.length) % 4]);
  const long = GOOD.replace('Repetition draw: yes', 'Repetition draw: no').replace('Result: White wins', 'Result: Unfinished').replace('Reason: resignation', 'Reason: -');
  const head = long.slice(0, long.indexOf('\n\n') + 2);
  const lines = [];
  for (let i = 0; i < many.length; i += 2) lines.push(`${i / 2 + 1}. ${many.slice(i, i + 2).join(' ')}`);
  refuse(head + lines.join('\n'), 'IMPORT_TOO_BIG');
  // exactly at the limit it loads (and fast enough)
  const ok = head + lines.slice(0, GAME_TEXT_MAX_MOVES / 2).join('\n');
  const t0 = Date.now();
  assert.equal(parseGameText(ok).ok, true);
  assert.ok(Date.now() - t0 < 5000, 'a game at the move limit takes too long to load');
  // HTML
  refuse('<!DOCTYPE html><html><body><script>alert(1)</script></body></html>', 'IMPORT_NOT_A_GAME');
  refuse(GOOD.replace('Red: Anna', 'Red: <img src=x onerror=alert(1)>'), 'IMPORT_BAD_HEADER');
  refuse(GOOD.replace('Red: Anna', 'Red: <b>Anna</b>'), 'IMPORT_BAD_HEADER');
  refuse(GOOD.replace('1. +a1 +b1', '1. <script> +b1'), 'IMPORT_ILLEGAL_MOVE');
  refuse(GOOD.replace('Result: White wins', 'Result: <i>x</i>'), 'IMPORT_BAD_HEADER');
  assert.equal(parseGameText(null).ok, false);
  assert.equal(parseGameText({}).ok, false);
});

test('import: an unfinished game loads, and the result must match the moves', () => {
  const unfinished = GOOD.replace('Result: White wins', 'Result: Unfinished').replace('Reason: resignation', 'Reason: -');
  const res = parseGameText(unfinished);
  assert.equal(res.ok, true);
  assert.equal(res.final.result, null);
  refuse(GOOD.replace('Reason: resignation', 'Reason: king'), 'IMPORT_RESULT'); // no King was built
  refuse(GOOD.replace('Result: White wins', 'Result: No result').replace('Reason: resignation', 'Reason: aborted'), 'IMPORT_RESULT'); // 4 moves: too late to abort
  refuse(GOOD.replace('Reason: resignation', 'Reason: timeout'), 'IMPORT_RESULT'); // untimed
  refuse(GOOD.replace('Result: White wins', 'Result: No result').replace('Reason: resignation', 'Reason: timeout'), 'IMPORT_RESULT'); // no winner
  assert.equal(parseGameText(GOOD.replace('Result: White wins', 'Result: No result').replace('Reason: resignation', 'Reason: abandoned')).ok, true);
});

test('every import error has a message in every language', () => {
  for (const lang of Object.keys(STRINGS)) {
    for (const code of GAME_TEXT_ERRORS) assert.ok(STRINGS[lang]['imp.err.' + code], `${lang}: imp.err.${code}`);
  }
});

test('gameRecordReplay refuses a record whose moves end the game before the last move', () => {
  assert.throws(() => gameRecordReplay({ config: {}, timeControl: null, names: {}, moves: ['+a1', '+a1'], result: null }), (e) => e.code === 'IMPORT_ILLEGAL_MOVE' && e.ply === 2);
});

test('FORMAT.md documents the format version, every header line and every import error', () => {
  const doc = fs.readFileSync(new URL('../FORMAT.md', import.meta.url), 'utf8');
  for (const word of ['Turrifex game record', 'Format:', 'Mode:', 'Win points:', 'Board:', 'First move:', 'Repetition draw:', 'Time control:', 'Red:', 'White:', 'Result:', 'Reason:', 'Date:', ...GAME_TEXT_ERRORS]) {
    assert.ok(doc.includes(word), `FORMAT.md does not mention ${word}`);
  }
  assert.ok(doc.includes(String(GAME_TEXT_MAX_MOVES)) && doc.includes(String(GAME_TEXT_MAX_LENGTH).replace(/\B(?=(\d{3})+$)/g, ' ')));
});

test('the page has the replay and import code (it works offline), shows import errors as text and no server code', () => {
  const html = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  for (const part of ['class ReplaySession', 'function parseGameText(', 'function exportGameText(', 'const RETENTION']) assert.ok(html.includes(part), part);
  for (const serverOnly of ['gameRecordResponse', 'publicRecord()']) assert.ok(!html.includes(serverOnly), serverOnly);
  const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  // the import error and the loaded text only ever go in as text
  assert.doesNotMatch(ui, /load-error'\)\.innerHTML|loadText'\)\.innerHTML/);
  assert.match(ui, /byId\('load-error'\)\.textContent = ''/);
  const fn = /function importErrorText[\s\S]*?\n}/.exec(ui)[0];
  assert.doesNotMatch(fn, /res\.(record|text|line)/); // only the code, the move number and the colour
});
