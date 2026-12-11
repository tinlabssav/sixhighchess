// Milestone 7, server side: retention of finished, aborted and unfinished games (fake time), the replay record
// (GET /api/games/<id>), refusing non-players on finished games, old stored records, and waking up from storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GameHost, STORAGE_KEY } from '../worker/game-host.js';
import { gameRecordResponse } from '../worker/game-record-route.js';
import { GameRoom, DATA_VERSION } from '../server/room.js';
import { RETENTION } from '../src/retention.js';
import { TIMERS } from '../src/protocol.js';
import { FakeStorage, FakeSocket } from './helpers/cloud.js';
import { makeNet, TOKENS, playOut } from './helpers/net.js';

const DAY = 24 * 60 * 60 * 1000;
const OPTIONS = { config: { mode: 'basic' }, timeControl: null, hostColor: 'r', hostToken: TOKENS.a };

function makeObject() {
  const obj = { storage: new FakeStorage(), sockets: [], n: 0 };
  obj.host = () => new GameHost({ storage: obj.storage, sockets: () => obj.sockets.filter((s) => !s.closed), makeId: () => `c${++obj.n}`, random: () => 0.5 });
  obj.current = obj.host();
  obj.unload = () => {
    obj.current = obj.host();
  };
  obj.open = async (now) => {
    const ws = new FakeSocket();
    obj.sockets.push(ws);
    await obj.current.accept(ws, now);
    return ws;
  };
  obj.send = (ws, msg, now) => obj.current.message(ws, JSON.stringify(msg), now);
  obj.join = async (token, now, name) => {
    const ws = await obj.open(now);
    await obj.send(ws, name ? { type: 'join', token, name } : { type: 'join', token }, now);
    return ws;
  };
  return obj;
}

/** Both players in, two moves made (started), at time t0. */
async function started(t0 = 0, options = OPTIONS) {
  const obj = makeObject();
  await obj.current.create(options, t0);
  const a = await obj.join(TOKENS.a, t0, 'Anna');
  const b = await obj.join(TOKENS.b, t0, 'Béla');
  await obj.send(a, { type: 'move', notation: '+a1', ply: 1 }, t0);
  await obj.send(b, { type: 'move', notation: '+b1', ply: 2 }, t0);
  return { obj, a, b };
}

test('retention: all periods come from src/retention.js', () => {
  assert.equal(RETENTION.unfinishedGameMs, 7 * DAY);
  assert.equal(RETENTION.finishedGameMs, 365 * DAY);
  assert.equal(RETENTION.abortedGameMs, DAY);
  assert.ok(Object.isFrozen(RETENTION));
});

test('retention, finished: kept 365 days after it ended, whatever happens afterwards', async () => {
  const { obj, a, b } = await started(1000);
  await obj.send(a, { type: 'resign' }, 5000);
  assert.equal(obj.storage.alarm, 5000 + RETENTION.finishedGameMs);
  // later visits by the players and rematch messages do not move the deletion
  await obj.send(b, { type: 'rematchOffer' }, 10 * DAY);
  await obj.send(a, { type: 'rematchAnswer', accept: false }, 10 * DAY + 1);
  const again = await obj.join(TOKENS.a, 100 * DAY);
  assert.equal(again.last('snapshot').you, 'r');
  assert.equal(obj.storage.alarm, 5000 + RETENTION.finishedGameMs);
  obj.unload();
  await obj.current.alarm(5000 + RETENTION.finishedGameMs - 1); // a moment early: still there
  assert.equal((await obj.current.record(5000 + RETENTION.finishedGameMs - 1)).status, 'finished');
  await obj.current.alarm(5000 + RETENTION.finishedGameMs);
  assert.equal(obj.storage.data.size, 0);
  assert.equal(obj.storage.alarm, null);
  assert.deepEqual(await obj.current.record(5000 + RETENTION.finishedGameMs), { status: 'none' });
});

test('retention, every way of finishing counts as finished; aborted games go after 24 hours', async () => {
  const end = async (how) => {
    const net = makeNet({ hostToken: TOKENS.a, timeControl: how === 'timeout' ? { baseMs: 60000, incMs: 0 } : null }, 0);
    const r = net.connect('A', TOKENS.a);
    const w = net.connect('B', TOKENS.b);
    if (how === 'aborted') {
      r.session.abort();
      return net.room;
    }
    r.session.submit('+a1');
    w.session.submit('+b1');
    net.advance(1000);
    if (how === 'resignation') w.session.resign('w');
    if (how === 'timeout') {
      net.advance(60000);
      net.tick();
    }
    if (how === 'left') {
      w.close();
      net.advance(TIMERS.claimAfterMs);
      r.session.claimVictory();
    }
    if (how === 'abandoned') {
      r.close();
      w.close();
      net.advance(TIMERS.abandonAfterMs);
      net.tick();
    }
    return net.room;
  };
  for (const how of ['resignation', 'timeout', 'left', 'abandoned']) {
    const room = await end(how);
    assert.equal(room.result.reason, how);
    assert.equal(room.expiresAt(), room.endedAt + RETENTION.finishedGameMs, how);
  }
  const aborted = await end('aborted');
  assert.equal(aborted.expiresAt(), aborted.endedAt + RETENTION.abortedGameMs);
  // notStarted (nobody came) is aborted too
  const obj = makeObject();
  await obj.current.create(OPTIONS, 0);
  await obj.join(TOKENS.a, 0);
  await obj.current.alarm(TIMERS.noOpponentMs);
  assert.equal(obj.storage.alarm, TIMERS.noOpponentMs + RETENTION.abortedGameMs);
  assert.equal((await obj.current.record(TIMERS.noOpponentMs + DAY - 1)).status, 'finished'); // a replay until then
  await obj.current.alarm(TIMERS.noOpponentMs + DAY);
  assert.equal(obj.storage.data.size, 0);
  // a draw by repetition is finished
  const net = makeNet({ hostToken: TOKENS.a }, 0);
  const r = net.connect('A', TOKENS.a);
  const w = net.connect('B', TOKENS.b);
  for (const m of ['+a1', '+a2', '+b1', 'a2-a1', '+d5', '+d4', '+e5', 'd4-d5', '1a1-b1', '1d5-e5', '1b1-a1', '1e5-d5', '1a1-b1', '1d5-e5', '1b1-a1', '1e5-d5']) {
    (net.room.state.turn === 'r' ? r : w).session.submit(m);
  }
  assert.equal(net.room.result.reason, 'repetition');
  assert.equal(net.room.expiresAt(), net.room.endedAt + RETENTION.finishedGameMs);
});

test('retention, unfinished: 7 days after the last activity; a move pushes it back', async () => {
  const { obj, a } = await started(0);
  assert.equal(obj.storage.alarm, RETENTION.unfinishedGameMs);
  await obj.send(a, { type: 'move', notation: '+c1', ply: 3 }, 3 * DAY);
  assert.equal(obj.storage.alarm, 3 * DAY + RETENTION.unfinishedGameMs);
  assert.deepEqual(await obj.current.record(3 * DAY + 1), { status: 'live' });
  obj.unload();
  await obj.current.alarm(3 * DAY + RETENTION.unfinishedGameMs);
  assert.equal(obj.storage.data.size, 0);
  assert.deepEqual(await obj.current.record(3 * DAY + RETENTION.unfinishedGameMs), { status: 'none' });
});

test('the record of a finished game: settings, names, moves, result and end time only', async () => {
  const { obj, a } = await started(0);
  await obj.send(a, { type: 'resign' }, 7000);
  const res = await obj.current.record(8000);
  assert.deepEqual(res, {
    status: 'finished',
    game: {
      config: { size: 5, disks: 16, mode: 'basic', winPoints: 6, drawOnThreefold: true, firstPlayer: 'r' },
      timeControl: null,
      names: { r: 'Anna', w: 'Béla' },
      moves: ['+a1', '+b1'],
      result: { winner: 'w', reason: 'resignation' },
      endedAt: 7000,
    },
  });
  const http = await gameRecordResponse('GET', 'abcdefghjkmn', () => obj.current.record(8000));
  assert.equal(http.status, 200);
  assert.deepEqual(http.body, res);
  for (const tok of Object.values(TOKENS)) assert.ok(!JSON.stringify(http.body).includes(tok));
  // reading changes and stores nothing
  const puts = obj.storage.puts;
  await obj.current.record(9000);
  assert.equal(obj.storage.puts, puts);
});

test('GET /api/games/<id>: a running game says only that; unknown, deleted and malformed ids are 404', async () => {
  const live = await gameRecordResponse('GET', 'abcdefghjkmn', async () => ({ status: 'live' }));
  assert.deepEqual(live, { status: 200, body: { status: 'live' } });
  const none = makeObject(); // never created
  assert.deepEqual(await gameRecordResponse('GET', 'abcdefghjkmn', () => none.current.record(0)), { status: 404, body: { error: 'NO_SUCH_GAME' } });
  let asked = false;
  const spy = async () => {
    asked = true;
    return { status: 'live' };
  };
  for (const bad of ['short', 'ABCDEFGHJKMN', 'abcdefghjkml', '../../etc', '', 'abcdefghjkmn0']) {
    assert.equal((await gameRecordResponse('GET', bad, spy)).status, 404, bad);
  }
  assert.equal(asked, false); // a malformed id never reaches a game object
  assert.equal((await gameRecordResponse('POST', 'abcdefghjkmn', spy)).status, 405);
  assert.equal((await gameRecordResponse('HEAD', 'abcdefghjkmn', spy)).status, 200);
});

test('finished game: someone who did not play gets GAME_FINISHED (close 4010), never a snapshot or presence', async () => {
  const { obj, a, b } = await started(0);
  const watcher = await obj.join(TOKENS.c, 0); // watching while it runs
  assert.equal(watcher.last('snapshot').you, 'spectator');
  await obj.send(a, { type: 'resign' }, 1000);
  assert.equal(watcher.last('result').result.reason, 'resignation'); // a live spectator sees the end
  const late = await obj.join(TOKENS.d, 2000, 'Dora');
  assert.deepEqual(late.msgs().map((m) => m.type), ['error']);
  assert.equal(late.last('error').code, 'GAME_FINISHED');
  assert.deepEqual(late.closed, { code: 4010, reason: 'GAME_FINISHED' });
  // the players were not told about the visitor
  assert.ok(!a.msgs('presence').some((m) => m.spectators > 1));
  // a former spectator reconnecting is a visitor now too
  const back = await obj.join(TOKENS.c, 3000);
  assert.equal(back.last('error').code, 'GAME_FINISHED');
  // players come back to their game (for the rematch)
  const a2 = await obj.join(TOKENS.a, 4000);
  assert.equal(a2.last('snapshot').you, 'r');
  assert.equal(a2.last('snapshot').endedAt, 1000);
  assert.equal(b.closed, null);
});

test('an aborted game with an empty seat: a newcomer does not take the seat', async () => {
  const obj = makeObject();
  await obj.current.create(OPTIONS, 0);
  const a = await obj.join(TOKENS.a, 0);
  await obj.send(a, { type: 'abort' }, 1000);
  const b = await obj.join(TOKENS.b, 2000);
  assert.equal(b.last('error').code, 'GAME_FINISHED');
  const data = obj.storage.data.get(STORAGE_KEY);
  assert.equal(data.seats.w, null);
});

test('wake-up: the end time is stored and survives an unload; the alarm stays at the deletion', async () => {
  const { obj, a } = await started(0);
  await obj.send(a, { type: 'resign' }, 4242);
  const stored = obj.storage.data.get(STORAGE_KEY);
  assert.equal(stored.v, DATA_VERSION);
  assert.equal(stored.endedAt, 4242);
  const before = await obj.current.record(5000);
  obj.unload();
  assert.deepEqual(await obj.current.record(6000), before);
  await obj.current.alarm(7000); // an early alarm (e.g. one set by an older version) is set again correctly
  assert.equal(obj.storage.alarm, 4242 + RETENTION.finishedGameMs);
  // a game ended by the engine stores its end too
  const net = makeNet({ hostToken: TOKENS.a, config: { mode: 'basic' } }, 0);
  const r = net.connect('A', TOKENS.a);
  const w = net.connect('B', TOKENS.b);
  playOut(net, { r, w }, { msPerMove: 1000 });
  assert.equal(net.room.result.reason, 'king');
  assert.equal(net.room.endedAt, net.now);
  net.advance(500);
  const room = GameRoom.fromJSON(JSON.parse(JSON.stringify(net.room.toJSON())));
  assert.equal(room.endedAt, net.room.endedAt);
});

test('old stored records (before milestone 7) still load: a finished one is kept 365 days after its last activity', () => {
  // version 4, as milestone 6 stored a resigned game: no endedAt
  const net = makeNet({ hostToken: TOKENS.a }, 0);
  const r = net.connect('A', TOKENS.a, 'Anna');
  const w = net.connect('B', TOKENS.b, 'Béla');
  r.session.submit('+a1');
  w.session.submit('+b1');
  net.advance(9000);
  r.session.resign('r');
  const v4 = JSON.parse(JSON.stringify(net.room.toJSON()));
  v4.v = 4;
  delete v4.endedAt;
  const room = GameRoom.fromJSON(v4);
  assert.equal(room.endedAt, v4.lastActivity);
  assert.equal(room.expiresAt(), v4.lastActivity + RETENTION.finishedGameMs);
  assert.deepEqual(room.publicRecord().moves, ['+a1', '+b1']);
  assert.deepEqual(room.publicRecord().names, { r: 'Anna', w: 'Béla' });
  assert.equal(room.toJSON().v, DATA_VERSION);
  // version 4 aborted game: 24 hours
  const ab = JSON.parse(JSON.stringify(v4));
  ab.moves = ['+a1'];
  ab.snaps = [];
  ab.ended = { winner: null, reason: 'aborted' };
  assert.equal(GameRoom.fromJSON(ab).expiresAt(), v4.lastActivity + RETENTION.abortedGameMs);
  // version 3 (no listing fields) unfinished: 7 days as before
  const v3 = JSON.parse(JSON.stringify(v4));
  v3.v = 3;
  v3.ended = null;
  delete v3.id;
  delete v3.listed;
  delete v3.reserved;
  const old = GameRoom.fromJSON(v3);
  assert.equal(old.endedAt, null);
  assert.equal(old.publicRecord(), null);
  assert.equal(old.expiresAt(), v3.lastActivity + RETENTION.unfinishedGameMs);
  // version 1 (milestone 3): finished, no names
  const v1 = { v: 1, config: { mode: 'basic' }, timeControl: null, hostColor: 'r', moves: ['+a1'], ended: { winner: 'w', reason: 'resignation' }, clock: null, snaps: [], seats: { r: TOKENS.a, w: TOKENS.b }, takebackBy: null, createdAt: 0, lastActivity: 777 };
  const first = GameRoom.fromJSON(v1);
  assert.deepEqual(first.publicRecord(), { config: first.config, timeControl: null, names: { r: null, w: null }, moves: ['+a1'], result: { winner: 'w', reason: 'resignation' }, endedAt: 777 });
});

test('nothing about finished games reaches the lobby', async () => {
  const reports = [];
  const obj = makeObject();
  obj.host = () => new GameHost({ storage: obj.storage, sockets: () => obj.sockets.filter((s) => !s.closed), makeId: () => `c${++obj.n}`, notifyLobby: async (id, st) => reports.push(st) });
  obj.current = obj.host();
  await obj.current.create({ ...OPTIONS, id: 'abcdefghjkmn', listed: true }, 0);
  const a = await obj.join(TOKENS.a, 0);
  const b = await obj.join(TOKENS.b, 0);
  await obj.send(a, { type: 'move', notation: '+a1', ply: 1 }, 0);
  await obj.send(b, { type: 'move', notation: '+b1', ply: 2 }, 0);
  await obj.send(a, { type: 'resign' }, 0);
  const n = reports.length;
  await obj.join(TOKENS.c, 1000); // a visitor of the replay
  await obj.current.record(2000);
  assert.equal(reports.length, n);
  assert.ok(reports.every((s) => s.open === false || s.open === true));
  assert.equal(reports.at(-1).open, false);
});
