// The game Durable Object's logic (worker/game-host.js) with a fake storage and fake hibernatable sockets:
// creation, joining, storage after every change, wake-up from storage, alarms for flag fall and expiry, token privacy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GameHost, STORAGE_KEY, MAX_SOCKETS, JOIN_WITHIN_MS } from '../worker/game-host.js';
import { GameRoom, EXPIRY_MS } from '../server/room.js';
import { RETENTION } from '../src/retention.js';
import { TIMERS } from '../src/protocol.js';
import { TOKENS } from './helpers/net.js';

class FakeStorage {
  constructor() {
    this.data = new Map();
    this.alarm = null;
    this.puts = 0;
  }
  async get(k) {
    return this.data.has(k) ? structuredClone(this.data.get(k)) : undefined;
  }
  async put(k, v) {
    this.puts++;
    this.data.set(k, structuredClone(v));
  }
  async deleteAll() {
    this.data.clear();
  }
  async setAlarm(t) {
    this.alarm = t;
  }
  async deleteAlarm() {
    this.alarm = null;
  }
}

class FakeSocket {
  constructor() {
    this.sent = [];
    this.closed = null;
    this.att = null;
  }
  send(text) {
    if (this.closed) throw new Error('closed');
    this.sent.push(text);
  }
  close(code, reason) {
    this.closed = { code, reason };
  }
  serializeAttachment(v) {
    this.att = structuredClone(v);
  }
  deserializeAttachment() {
    return structuredClone(this.att);
  }
  msgs(type) {
    return this.sent.map((s) => JSON.parse(s)).filter((m) => !type || m.type === type);
  }
  last(type) {
    return this.msgs(type).at(-1);
  }
}

/** One Durable Object: storage and sockets survive an unload; the host (memory) does not. */
function makeObject() {
  const obj = { storage: new FakeStorage(), sockets: [], n: 0 };
  obj.host = () =>
    new GameHost({ storage: obj.storage, sockets: () => obj.sockets.filter((s) => !s.closed), makeId: () => `c${++obj.n}` });
  obj.current = obj.host();
  obj.unload = () => {
    obj.current = obj.host(); // the object was evicted from memory and wakes up fresh
  };
  obj.open = async (now) => {
    const ws = new FakeSocket();
    obj.sockets.push(ws);
    await obj.current.accept(ws, now);
    return ws;
  };
  obj.send = (ws, msg, now) => obj.current.message(ws, JSON.stringify(msg), now);
  return obj;
}

const OPTIONS = { config: { mode: 'basic', firstPlayer: 'r' }, timeControl: { baseMs: 60000, incMs: 0 }, hostColor: 'r', hostToken: TOKENS.a };

async function startedGame(t0 = 1000, options = OPTIONS) {
  const obj = makeObject();
  assert.deepEqual(await obj.current.create(options, t0), { ok: true });
  const a = await obj.open(t0);
  await obj.send(a, { type: 'join', token: TOKENS.a }, t0);
  const b = await obj.open(t0);
  await obj.send(b, { type: 'join', token: TOKENS.b }, t0);
  return { obj, a, b };
}

test('create stores the room and sets the alarm (the 1-hour limit for the opponent); a second create is refused', async () => {
  const obj = makeObject();
  assert.deepEqual(await obj.current.create(OPTIONS, 5000), { ok: true });
  const stored = obj.storage.data.get(STORAGE_KEY);
  assert.equal(stored.seats.r, TOKENS.a);
  assert.equal(obj.storage.alarm, 5000 + TIMERS.noOpponentMs);
  assert.deepEqual(await obj.current.create(OPTIONS, 6000), { ok: false, code: 'EXISTS' });
  obj.unload();
  assert.deepEqual(await obj.current.create(OPTIONS, 6000), { ok: false, code: 'EXISTS' });
});

test('a socket to a game that does not exist gets NO_SUCH_GAME and is closed with 4004', async () => {
  const obj = makeObject();
  const ws = await obj.open(0);
  assert.deepEqual(ws.last(), { type: 'error', code: 'NO_SUCH_GAME', about: null });
  assert.deepEqual(ws.closed, { code: 4004, reason: 'NO_SUCH_GAME' });
});

test('joining: snapshot and presence go to the right sockets; the token is kept on the socket, not sent', async () => {
  const { obj, a, b } = await startedGame();
  assert.equal(a.msgs('snapshot')[0].you, 'r');
  assert.deepEqual(a.msgs('snapshot')[0].seats, { r: 'connected', w: 'empty' });
  assert.equal(b.last('snapshot').you, 'w');
  assert.deepEqual(a.last('presence').seats, { r: 'connected', w: 'connected' });
  assert.deepEqual(a.att, { connId: 'c1', token: TOKENS.a });
  for (const ws of [a, b]) for (const tok of Object.values(TOKENS)) assert.ok(!ws.sent.join('').includes(tok));
  void obj;
});

test('every change is stored; pings and refused messages are not', async () => {
  const { obj, a, b } = await startedGame();
  const puts = obj.storage.puts;
  await obj.send(a, { type: 'ping' }, 2000);
  await obj.send(b, { type: 'move', notation: '+a1', ply: 1 }, 2000); // not white's turn
  assert.equal(obj.storage.puts, puts);
  await obj.send(a, { type: 'move', notation: '+a1', ply: 1 }, 2000);
  assert.equal(obj.storage.puts, puts + 1);
  assert.deepEqual(obj.storage.data.get(STORAGE_KEY).moves, ['+a1']);
});

test('wake-up: after an unload the room comes back from storage with its sockets and plays on', async () => {
  const { obj, a, b } = await startedGame();
  await obj.send(a, { type: 'move', notation: '+a1', ply: 1 }, 2000);
  await obj.send(b, { type: 'move', notation: '+b1', ply: 2 }, 3000);
  await obj.send(a, { type: 'move', notation: '+c1', ply: 3 }, 9000); // red used 6 s
  await obj.send(b, { type: 'takebackRequest' }, 9500); // open request, stored
  const before = GameRoom.fromJSON(obj.storage.data.get(STORAGE_KEY));
  obj.unload();
  // the next event wakes the object: a sync from white
  await obj.send(b, { type: 'sync' }, 12000);
  const snap = b.last('snapshot');
  assert.equal(snap.you, 'w');
  assert.deepEqual(snap.moves, ['+a1', '+b1', '+c1']);
  assert.deepEqual(snap.takeback, { by: 'w' });
  assert.deepEqual(snap.clock, { left: { r: 54000, w: 57000 }, running: 'w' });
  // identical to a room rebuilt directly from the stored data
  before.restoreConnection('c1', TOKENS.a);
  before.restoreConnection('c2', TOKENS.b);
  assert.deepEqual(snap, before.snapshot('c2', 12000));
  // both sockets are still known: red answers the take-back and white gets the result
  await obj.send(a, { type: 'takebackAnswer', accept: true }, 12500);
  assert.equal(b.last().type, 'takeback');
  assert.equal(a.last().type, 'takeback');
  assert.deepEqual(obj.storage.data.get(STORAGE_KEY).moves, ['+a1']);
});

test('reconnect after an unload: the old socket is closed with REPLACED and loses the seat', async () => {
  const { obj, a } = await startedGame();
  obj.unload();
  const a2 = await obj.open(5000);
  await obj.send(a2, { type: 'join', token: TOKENS.a }, 5000);
  assert.deepEqual(a.closed, { code: 4000, reason: 'REPLACED' });
  assert.equal(a.att.token, undefined);
  assert.equal(a2.last('snapshot').you, 'r');
  obj.unload(); // the replaced socket must not come back as a second red connection
  await obj.send(a2, { type: 'sync' }, 6000);
  assert.deepEqual(obj.current.room.connectionIds().sort(), ['c2', 'c3']); // white (c2) and the new red socket (c3), not the old c1
});

test('closing a socket: presence goes to the others, the seat stays', async () => {
  const { obj, a, b } = await startedGame();
  b.close(1001, 'gone');
  await obj.current.close(b, 2000);
  assert.deepEqual(a.last('presence').seats, { r: 'connected', w: 'away' });
  obj.unload();
  const b2 = await obj.open(3000);
  await obj.send(b2, { type: 'join', token: TOKENS.b }, 3000);
  assert.equal(b2.last('snapshot').you, 'w');
});

test('the alarm follows the running clock and ends the game on time without any message', async () => {
  const { obj, a, b } = await startedGame(0);
  assert.equal(obj.storage.alarm, TIMERS.noFirstMoveMs); // nobody has moved: red's first-move limit
  await obj.send(a, { type: 'move', notation: '+a1', ply: 1 }, 1000);
  await obj.send(b, { type: 'move', notation: '+b1', ply: 2 }, 2000);
  assert.equal(obj.storage.alarm, 2000 + 60000); // red's clock runs now
  await obj.send(a, { type: 'move', notation: '+c1', ply: 3 }, 12000);
  assert.equal(obj.storage.alarm, 12000 + 60000); // white's flag
  obj.unload(); // everyone is idle; the object is evicted
  await obj.current.alarm(72000);
  for (const ws of [a, b]) assert.deepEqual(ws.last('result').result, { winner: 'r', reason: 'timeout' });
  assert.deepEqual(obj.storage.data.get(STORAGE_KEY).ended, { winner: 'r', reason: 'timeout' });
  assert.equal(obj.storage.alarm, 72000 + RETENTION.finishedGameMs); // game over: next is the cleanup, a year later
});

test('an early alarm changes nothing and is set again', async () => {
  const { obj, a, b } = await startedGame(0);
  await obj.send(a, { type: 'move', notation: '+a1', ply: 1 }, 0);
  await obj.send(b, { type: 'move', notation: '+b1', ply: 2 }, 0);
  const sent = a.sent.length;
  await obj.current.alarm(30000);
  assert.equal(a.sent.length, sent);
  assert.equal(obj.storage.alarm, 60000);
});

test('cleanup: 7 days without activity deletes an unfinished game and closes its sockets', async () => {
  const { obj, a, b } = await startedGame(0, { ...OPTIONS, timeControl: null }); // untimed: no flag fall
  await obj.send(a, { type: 'move', notation: '+a1', ply: 1 }, 500);
  await obj.send(b, { type: 'move', notation: '+b1', ply: 2 }, 1000);
  await obj.send(a, { type: 'ping' }, 2000); // pings do not count as activity
  assert.equal(obj.storage.alarm, 1000 + EXPIRY_MS); // both connected: only the 7-day expiry
  obj.unload();
  await obj.current.alarm(1000 + EXPIRY_MS - 1); // a moment early: nothing happens
  assert.ok(obj.storage.data.size > 0);
  await obj.current.alarm(1000 + EXPIRY_MS);
  assert.equal(obj.storage.data.size, 0);
  assert.equal(obj.storage.alarm, null);
  for (const ws of [a, b]) assert.deepEqual(ws.closed, { code: 4004, reason: 'NO_SUCH_GAME' });
  const late = await obj.open(1000 + EXPIRY_MS + 1);
  assert.equal(late.last().code, 'NO_SUCH_GAME');
});

test('no socket, player or spectator, ever receives a token', async () => {
  const { obj, a, b } = await startedGame(0);
  const s = await obj.open(0);
  await obj.send(s, { type: 'join', token: TOKENS.c }, 0);
  await obj.send(a, { type: 'move', notation: '+a1', ply: 1 }, 100);
  await obj.send(b, { type: 'move', notation: '+b1', ply: 2 }, 200);
  await obj.send(a, { type: 'takebackRequest' }, 300);
  await obj.send(b, { type: 'takebackAnswer', accept: true }, 400);
  await obj.send(s, { type: 'sync' }, 500);
  obj.unload();
  const a2 = await obj.open(600);
  await obj.send(a2, { type: 'join', token: TOKENS.a }, 600);
  await obj.current.alarm(700000);
  const everything = [a, b, s, a2].map((ws) => ws.sent.join('\n') + JSON.stringify(ws.closed)).join('\n');
  assert.ok(everything.length > 1000);
  for (const tok of Object.values(TOKENS)) assert.ok(!everything.includes(tok), `token ${tok} leaked`);
});

// ---------- milestone 4 -----------------------------------------------------------------------------

test('rematch: the host creates the new game through createGame and tells everyone its id', async () => {
  const objects = new Map();
  const createGame = async (options) => {
    const o = makeObject();
    const id = `game${objects.size + 1}xxxxxxx`.slice(0, 12);
    objects.set(id, o);
    return (await o.current.create(options, 9000)).ok ? id : null;
  };
  const obj = makeObject();
  obj.host = () => new GameHost({ storage: obj.storage, sockets: () => obj.sockets.filter((s) => !s.closed), makeId: () => `c${++obj.n}`, createGame });
  obj.current = obj.host();
  await obj.current.create(OPTIONS, 0);
  const a = await obj.open(0);
  await obj.send(a, { type: 'join', token: TOKENS.a }, 0);
  const b = await obj.open(0);
  await obj.send(b, { type: 'join', token: TOKENS.b }, 0);
  await obj.send(a, { type: 'resign' }, 1000);
  await obj.send(a, { type: 'rematchOffer' }, 2000);
  obj.unload(); // the offer is stored
  await obj.send(b, { type: 'rematchAnswer', accept: true }, 3000);
  const id = 'game1xxxxxxx';
  for (const ws of [a, b]) assert.deepEqual(ws.last(), { type: 'rematch', id });
  assert.equal(obj.storage.data.get(STORAGE_KEY).next, id);
  // the new game: both seats reserved, colours swapped
  const stored = objects.get(id).storage.data.get(STORAGE_KEY);
  assert.deepEqual(stored.seats, { r: TOKENS.b, w: TOKENS.a });
  assert.deepEqual(stored.timeControl, OPTIONS.timeControl);
  for (const ws of [a, b]) for (const tok of Object.values(TOKENS)) assert.ok(!ws.sent.join('').includes(tok));
});

test('rematch: if the new game cannot be created, the players get REMATCH_FAILED', async () => {
  const obj = makeObject();
  obj.host = () => new GameHost({ storage: obj.storage, sockets: () => obj.sockets.filter((s) => !s.closed), makeId: () => `c${++obj.n}`, createGame: async () => { throw new Error('down'); } });
  obj.current = obj.host();
  await obj.current.create(OPTIONS, 0);
  const a = await obj.open(0);
  await obj.send(a, { type: 'join', token: TOKENS.a }, 0);
  const b = await obj.open(0);
  await obj.send(b, { type: 'join', token: TOKENS.b }, 0);
  await obj.send(a, { type: 'resign' }, 1000);
  await obj.send(a, { type: 'rematchOffer' }, 2000);
  await obj.send(b, { type: 'rematchAnswer', accept: true }, 3000);
  for (const ws of [a, b]) assert.deepEqual(ws.last(), { type: 'error', code: 'REMATCH_FAILED', about: 'rematchAnswer' });
  assert.equal(obj.storage.data.get(STORAGE_KEY).rematch, null);
});

test('wake-up: a player whose socket closed while the object was unloaded can be claimed against', async () => {
  const { obj, a, b } = await startedGame(0, { ...OPTIONS, timeControl: null });
  await obj.send(a, { type: 'move', notation: '+a1', ply: 1 }, 100);
  await obj.send(b, { type: 'move', notation: '+b1', ply: 2 }, 200);
  // the server restarted: white's socket is gone without a close event reaching the game
  b.closed = { code: 1006, reason: '' };
  obj.unload();
  await obj.send(a, { type: 'sync' }, 1000);
  assert.deepEqual(a.last('snapshot').away, { r: null, w: 1000 });
  assert.equal(obj.storage.data.get(STORAGE_KEY).awaySince.w, 1000);
  obj.unload();
  await obj.send(a, { type: 'claimVictory' }, 1000 + TIMERS.claimAfterMs - 1);
  assert.equal(a.last().code, 'CLAIM_TOO_EARLY');
  obj.unload();
  await obj.send(a, { type: 'claimVictory' }, 1000 + TIMERS.claimAfterMs);
  assert.deepEqual(a.last('result').result, { winner: 'r', reason: 'left' });
});

test('the alarm aborts a game nobody joins, even while the object was unloaded', async () => {
  const obj = makeObject();
  await obj.current.create(OPTIONS, 0);
  const a = await obj.open(0);
  await obj.send(a, { type: 'join', token: TOKENS.a }, 0);
  assert.equal(obj.storage.alarm, TIMERS.noOpponentMs);
  obj.unload();
  await obj.current.alarm(TIMERS.noOpponentMs);
  assert.deepEqual(a.last('result').result, { winner: null, reason: 'notStarted' });
  assert.equal(obj.storage.alarm, TIMERS.noOpponentMs + RETENTION.abortedGameMs); // aborted: deleted a day later
});

test('connection limit: sockets that never join make room; past the limit new sockets get ROOM_FULL (4029)', async () => {
  const { obj } = await startedGame(0);
  const idle = [];
  for (let i = 0; i < MAX_SOCKETS - 2; i++) idle.push(await obj.open(100)); // never join
  const extra = await obj.open(200);
  assert.deepEqual(extra.last(), { type: 'error', code: 'ROOM_FULL', about: null });
  assert.deepEqual(extra.closed, { code: 4029, reason: 'ROOM_FULL' });
  assert.ok(idle.every((ws) => !ws.closed)); // too young to be closed
  // after JOIN_WITHIN_MS the idle ones are closed to let a newcomer in
  const late = await obj.open(100 + JOIN_WITHIN_MS);
  assert.equal(late.closed, null);
  assert.ok(idle.every((ws) => ws.closed && ws.closed.code === 4029));
  await obj.send(late, { type: 'join', token: TOKENS.c }, 100 + JOIN_WITHIN_MS);
  assert.equal(late.last('snapshot').you, 'spectator');
});

test('names (milestone 5): stored with the seats, back after a wake-up, guest names from the injected random', async () => {
  const obj = makeObject();
  obj.host = () =>
    new GameHost({ storage: obj.storage, sockets: () => obj.sockets.filter((s) => !s.closed), makeId: () => `c${++obj.n}`, random: () => 0.4821 });
  obj.current = obj.host();
  await obj.current.create(OPTIONS, 1000);
  const a = await obj.open(1000);
  await obj.send(a, { type: 'join', token: TOKENS.a, name: 'Bálint' }, 1000);
  const b = await obj.open(1100);
  await obj.send(b, { type: 'join', token: TOKENS.b, name: 'admin' }, 1100);
  assert.deepEqual(b.last('snapshot').names, { r: 'Bálint', w: 'Guest4821' });
  assert.deepEqual(b.last('error'), { type: 'error', code: 'NAME_RESERVED', about: 'join' });
  assert.deepEqual(obj.storage.data.get(STORAGE_KEY).names, { r: 'Bálint', w: 'Guest4821' });
  obj.unload();
  await obj.send(a, { type: 'sync' }, 2000); // wakes the object: the room is rebuilt from storage
  assert.deepEqual(a.last('snapshot').names, { r: 'Bálint', w: 'Guest4821' });
  // no message to anyone ever contains a token
  for (const ws of [a, b]) for (const text of ws.sent) for (const tok of Object.values(TOKENS)) assert.ok(!text.includes(tok));
});
