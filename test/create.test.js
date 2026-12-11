// Creating an online game: request checks and game ids (server/create.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeGameId, parseCreateRequest, GAME_ID_PATTERN, ID_ALPHABET } from '../server/create.js';
import { GameRoom } from '../server/room.js';

const TOKEN = 'abcdefghij0123456789_-';
const ok = (extra = {}) => ({ config: { mode: 'basic' }, timeControl: null, color: 'r', token: TOKEN, ...extra });

test('game ids: 12 characters from a 32-letter alphabet without look-alikes', () => {
  assert.equal(ID_ALPHABET.length, 32);
  assert.equal(new Set(ID_ALPHABET).size, 32);
  for (const ch of '01lo') assert.ok(!ID_ALPHABET.includes(ch));
  const id = makeGameId(Uint8Array.from({ length: 12 }, (_, i) => i * 37));
  assert.match(id, GAME_ID_PATTERN);
  assert.equal(makeGameId(new Uint8Array(12)), 'aaaaaaaaaaaa');
  assert.equal(makeGameId(new Uint8Array(12).fill(255)), '999999999999');
  for (let b = 0; b < 256; b++) assert.match(makeGameId(new Uint8Array(12).fill(b)), GAME_ID_PATTERN);
  assert.throws(() => makeGameId(new Uint8Array(5)), RangeError);
  for (const bad of ['aaaaaaaaaaa', 'aaaaaaaaaaaaa', 'aaaaaaaaaaa0', 'AAAAAAAAAAAA', '../../etc/pw']) assert.doesNotMatch(bad, GAME_ID_PATTERN);
});

test('a valid request becomes room options; red always moves first', () => {
  const r = parseCreateRequest(
    { config: { mode: 'sixth', winPoints: 4, size: 4, drawOnThreefold: false }, timeControl: { baseMs: 300000, incMs: 3000 }, color: 'w', token: TOKEN },
    0,
  );
  assert.deepEqual(r, {
    ok: true,
    options: {
      config: { mode: 'sixth', winPoints: 4, size: 4, drawOnThreefold: false, firstPlayer: 'r' },
      timeControl: { baseMs: 300000, incMs: 3000 },
      hostColor: 'w',
      hostToken: TOKEN,
    },
    lobby: null,
  });
  const room = new GameRoom(r.options); // the options are accepted by the room
  assert.equal(room.state.turn, 'r');
  assert.equal(room.seats.w, TOKEN);
  // defaults: 6 points, 5x5, threefold draw on, untimed
  assert.deepEqual(parseCreateRequest(ok(), 0).options.config, { mode: 'basic', winPoints: 6, size: 5, drawOnThreefold: true, firstPlayer: 'r' });
  assert.equal(parseCreateRequest(ok({ timeControl: undefined }), 0).options.timeControl, null);
});

test('random colour uses the random byte', () => {
  assert.equal(parseCreateRequest(ok({ color: 'random' }), 0).options.hostColor, 'r');
  assert.equal(parseCreateRequest(ok({ color: 'random' }), 1).options.hostColor, 'w');
  assert.equal(parseCreateRequest(ok({ color: 'random' }), 254).options.hostColor, 'r');
});

test('bad requests are refused', () => {
  const bad = [
    null, [], 'x', {},
    ok({ extra: 1 }),
    ok({ config: { mode: 'chess' } }),
    ok({ config: { mode: 'basic', firstPlayer: 'w' } }), // not an online option
    ok({ config: { mode: 'sixth', winPoints: 0 } }),
    ok({ config: { mode: 'sixth', winPoints: 13 } }),
    ok({ config: { mode: 'sixth', winPoints: 2.5 } }),
    ok({ config: { mode: 'basic', size: 6 } }),
    ok({ config: { mode: 'basic', drawOnThreefold: 'yes' } }),
    ok({ timeControl: { baseMs: 0, incMs: 0 } }),
    ok({ timeControl: { baseMs: 123456, incMs: 0 } }), // not one of the offered times
    ok({ timeControl: { baseMs: 300000 } }),
    ok({ timeControl: { baseMs: 300000, incMs: 3000, x: 1 } }),
    ok({ color: 'blue' }),
    ok({ color: undefined }),
    ok({ token: 'short' }),
    ok({ token: undefined }),
  ];
  for (const b of bad) assert.deepEqual(parseCreateRequest(b, 0), { ok: false, code: 'BAD_REQUEST' }, JSON.stringify(b));
});
