// Milestone 6: the lobby object (worker/lobby-host.js) together with real game objects (worker/game-host.js) and the
// create request (worker/create-flow.js), wired as in the Worker: the room -> lobby interface (second player
// joined, game ended, creator presence), the seat hold behind a claim, Play now games, the limits on the create
// request, hibernation, and token privacy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCloud } from './helpers/cloud.js';
import { LOBBY_STORAGE_KEY } from '../worker/lobby-host.js';
import { LOBBY_TOKENS as L, GAME_TOKENS as G } from './helpers/lobby-net.js';

const SEC = 1000;

/** A creates a public game and opens it; B and C have the lobby open. */
async function listed(cloud = makeCloud()) {
  const res = await cloud.createPublic(G.a, L.a, 'home');
  assert.equal(res.status, 201);
  const id = res.body.id;
  const a = await cloud.gameSocket(id, G.a, 'Bálint');
  const b = await cloud.lobbySocket('B', L.b);
  const c = await cloud.lobbySocket('C', L.c);
  assert.equal(b.games().length, 1);
  return { cloud, id, a, b, c, seek: b.games()[0].seek };
}

test('a public game is created, listed with the creator\'s name, and fixed to that name in the game', async () => {
  const { cloud, id, a, b } = await listed();
  assert.deepEqual(b.games(), [{ seek: 'seek1', name: 'Bálint', mode: 'basic', winPoints: 6, timeControl: null, color: 'random', at: 1000 }]);
  const room = cloud.room(id);
  assert.equal(room.listed, true);
  assert.equal(room.id, id);
  assert.equal(room.names[room.hostColor], 'Bálint');
  assert.equal(a.last('snapshot').names[room.hostColor], 'Bálint');
  // a link-only game is not listed
  const res = await cloud.post({ config: { mode: 'basic' }, timeControl: null, color: 'r', token: G.d }, 'home');
  assert.equal(res.status, 201);
  assert.equal(cloud.room(res.body.id).listed, false);
  assert.equal(b.games().length, 1);
});

test('claim race through the objects: one claimant gets the seat, the other is told; the list empties when the winner arrives', async () => {
  const { cloud, id, a, b, c, seek } = await listed();
  // both messages are in flight together: the second arrives while the lobby waits for the game's answer to the first
  await Promise.all([b.say({ type: 'claim', seek, gameToken: G.b }), c.say({ type: 'claim', seek, gameToken: G.c })]);
  assert.deepEqual(b.last('claimed'), { type: 'claimed', seek, game: id });
  assert.deepEqual(c.errors(), ['NOT_AVAILABLE']);
  assert.equal(c.last('claimed'), undefined);
  assert.deepEqual(c.games(), []);
  // someone who has the link and opens the game during the hold only watches: the seat waits for the claimant
  const x = await cloud.gameSocket(id, G.e);
  assert.equal(x.last('snapshot').you, 'spectator');
  // the claimant arrives and takes the seat; the game reports it and the lobby drops the game
  const bg = await cloud.gameSocket(id, G.b, 'Ελένη');
  assert.equal(bg.last('snapshot').you, cloud.room(id).hostColor === 'r' ? 'w' : 'r');
  assert.deepEqual(a.last('presence').seats, { r: 'connected', w: 'connected' });
  assert.deepEqual(c.games(), []);
  assert.equal(cloud.lobby.lobby.seeks.size, 0);
});

test('the claimant never arrives: 30 s later the game is listed again, and the next claimant gets the seat', async () => {
  const { cloud, id, b, c, seek } = await listed();
  await b.say({ type: 'claim', seek, gameToken: G.b });
  assert.equal(b.last('claimed').game, id);
  assert.deepEqual(c.games(), []);
  assert.equal(cloud.lobbyObj.storage.alarm, 1000 + 30 * SEC);
  cloud.advance(30 * SEC);
  await cloud.lobbyAlarm();
  assert.deepEqual(c.games().map((g) => g.seek), [seek]);
  await c.say({ type: 'claim', seek, gameToken: G.c });
  assert.equal(c.last('claimed').game, id);
  const late = await cloud.gameSocket(id, G.b); // the first claimant turns up after all: too late, a spectator
  assert.equal(late.last('snapshot').you, 'spectator');
  const cg = await cloud.gameSocket(id, G.c);
  assert.notEqual(cg.last('snapshot').you, 'spectator');
});

test('creator presence: the game reports it; 60 s without the creator removes the game from the list', async () => {
  const { cloud, a, b } = await listed();
  await a.hangUp(); // the creator's game page closed
  cloud.advance(59 * SEC);
  await cloud.lobbyAlarm();
  assert.equal(b.games().length, 1);
  cloud.advance(1 * SEC);
  await cloud.lobbyAlarm();
  assert.deepEqual(b.games(), []);
});

test('creator presence: a creator who never opens the game is removed after 60 s; one who reconnects in time stays', async () => {
  const cloud = makeCloud();
  await cloud.createPublic(G.a, L.a, 'home'); // never opened
  const res = await cloud.createPublic(G.c, L.c, 'office');
  const c = await cloud.gameSocket(res.body.id, G.c);
  const b = await cloud.lobbySocket('B', L.b);
  assert.equal(b.games().length, 2);
  cloud.advance(40 * SEC);
  await c.hangUp();
  cloud.advance(20 * SEC);
  await cloud.lobbyAlarm();
  assert.equal(b.games().length, 1, 'the never-opened one is gone');
  await cloud.gameSocket(res.body.id, G.c); // a reload: back within 60 s
  cloud.advance(60 * SEC);
  await cloud.lobbyAlarm();
  assert.equal(b.games().length, 1);
});

test('the game ends without a second player (abort, the 1-hour limit): it leaves the list', async () => {
  const { cloud, id, a, b } = await listed();
  await cloud.games.get(id).current.message(a, JSON.stringify({ type: 'abort' }), cloud.now);
  assert.equal(a.last('result').result.reason, 'aborted');
  assert.deepEqual(b.games(), []);
  // the 1-hour limit: the game's own alarm aborts it, which reports to the lobby
  const res = await cloud.createPublic(G.c, L.c, 'office');
  const cg = await cloud.gameSocket(res.body.id, G.c);
  assert.equal(b.games().length, 1);
  cloud.advance(60 * 60 * SEC);
  await cloud.games.get(res.body.id).current.alarm(cloud.now);
  assert.equal(cg.last('result').result.reason, 'notStarted');
  assert.deepEqual(b.games(), []);
});

test('cancel in the lobby: the listing goes and the waiting game is aborted', async () => {
  const { cloud, a, b, seek } = await listed();
  const mine = await cloud.lobbySocket('A', L.a);
  assert.deepEqual(mine.last('list').mine, [seek]);
  await b.say({ type: 'cancel', seek });
  assert.deepEqual(b.errors(), ['NOT_AVAILABLE']);
  await mine.say({ type: 'cancel', seek });
  assert.deepEqual(b.games(), []);
  assert.equal(a.last('result').result.reason, 'aborted');
});

test('limits on the create request: 1 open game per browser, 3 per address, not while in Play now, and the hourly limit', async () => {
  const cloud = makeCloud({ limit: 5 });
  assert.equal((await cloud.createPublic(G.a, L.a, 'home')).status, 201);
  assert.deepEqual(await cloud.createPublic(G.b, L.a, 'elsewhere'), { status: 409, body: { error: 'HAS_OPEN_GAME' } });
  assert.equal((await cloud.createPublic(G.b, L.b, 'home')).status, 201);
  assert.equal((await cloud.createPublic(G.c, L.c, 'home')).status, 201);
  assert.deepEqual(await cloud.createPublic(G.d, L.d, 'home'), { status: 409, body: { error: 'TOO_MANY_OPEN_GAMES' } });
  assert.equal(cloud.games.size, 3, 'refused requests create no game');
  const q = await cloud.lobbySocket('Q', L.e, 'cafe');
  await q.say({ type: 'queue', preset: 'classic-3+2', gameToken: G.e });
  assert.deepEqual(await cloud.createPublic(G.d, L.e, 'cafe'), { status: 409, body: { error: 'IN_QUEUE' } });
  // the hourly limit counts listed games like any other: 3 counted from 'home', 2 more allowed, then 429
  assert.equal((await cloud.post({ config: { mode: 'basic' }, timeControl: null, color: 'r', token: G.d }, 'home')).status, 201);
  assert.equal((await cloud.post({ config: { mode: 'basic' }, timeControl: null, color: 'r', token: G.d }, 'home')).status, 201);
  const over = await cloud.post({ config: { mode: 'basic' }, timeControl: null, color: 'r', token: G.d }, 'home');
  assert.equal(over.status, 429);
  // a public game needs a browser token and a valid name
  assert.equal((await cloud.createPublic(G.d, 'short', 'x')).status, 400);
  assert.equal((await cloud.createPublic(G.d, L.d, 'x', { name: '<b>' })).status, 400);
  assert.equal((await cloud.post({ config: { mode: 'basic' }, color: 'r', token: G.d, name: 'Bálint' }, 'x')).status, 400);
});

test('Play now through the objects: a game with both seats reserved, random colours and both names', async () => {
  const cloud = makeCloud();
  const x = await cloud.lobbySocket('X', L.a);
  const y = await cloud.lobbySocket('Y', L.b);
  await x.say({ type: 'queue', preset: 'marathon-10+0', gameToken: G.a, name: 'Xavér' });
  await y.say({ type: 'queue', preset: 'marathon-10+0', gameToken: G.b, name: 'Yvette' });
  const id = x.last('paired').game;
  assert.equal(y.last('paired').game, id);
  const room = cloud.room(id);
  assert.equal(room.listed, false);
  assert.deepEqual(room.timeControl, { baseMs: 600000, incMs: 0 });
  assert.equal(room.config.mode, 'sixth');
  const xg = await cloud.gameSocket(id, G.a);
  const yg = await cloud.gameSocket(id, G.b);
  assert.deepEqual([xg.last('snapshot').you, yg.last('snapshot').you].sort(), ['r', 'w']);
  assert.deepEqual(Object.values(yg.last('presence').names).sort(), ['Xavér', 'Yvette']);
  assert.deepEqual(cloud.limiterCounts.get('addr-X'), 1, 'counted against both players\' hourly creation limit');
  assert.deepEqual(cloud.limiterCounts.get('addr-Y'), 1);
});

test('Play now: a player over the hourly creation limit is told; the other keeps waiting', async () => {
  const cloud = makeCloud({ limit: 0 });
  cloud.limiterCounts.set('addr-Y', -5); // Y still has room
  const x = await cloud.lobbySocket('X', L.a);
  const y = await cloud.lobbySocket('Y', L.b);
  await x.say({ type: 'queue', preset: 'classic-3+2', gameToken: G.a });
  await y.say({ type: 'queue', preset: 'classic-3+2', gameToken: G.b });
  assert.deepEqual(x.errors(), ['TOO_MANY_GAMES']);
  assert.equal(x.last('unqueued').reason, 'failed');
  assert.equal(y.last('unqueued'), undefined);
  assert.equal(cloud.games.size, 0);
});

test('hibernation: the lobby object is unloaded; seeks, holds and the queue come back from storage and sockets', async () => {
  const { cloud, id, b, c, seek } = await listed();
  await b.say({ type: 'claim', seek, gameToken: G.b });
  const q = await cloud.lobbySocket('Q', L.d);
  await q.say({ type: 'queue', preset: 'classic-unlimited', gameToken: G.d, name: 'Dóra' });
  assert.ok(cloud.lobbyObj.storage.data.get(LOBBY_STORAGE_KEY).seeks.length === 1);
  assert.equal(q.att.info.queue.preset, 'classic-unlimited');
  cloud.unloadLobby();
  // a new player arrives in the same preset after the wake-up: paired with the restored entry
  const r = await cloud.lobbySocket('R', L.e);
  assert.deepEqual(r.last('list').waiting, { 'classic-unlimited': 1 });
  assert.deepEqual(r.games(), [], 'the game is still held for its claimant');
  await r.say({ type: 'queue', preset: 'classic-unlimited', gameToken: G.e });
  const game = q.last('paired').game;
  assert.equal(r.last('paired').game, game);
  assert.deepEqual(Object.values(cloud.room(game).names).sort(), ['Dóra', 'Guest1234'].sort());
  // the hold still runs out at 30 s after another unload; the alarm was kept
  cloud.unloadLobby();
  cloud.advance(30 * SEC);
  await cloud.lobbyAlarm();
  assert.deepEqual(c.games().map((g) => g.seek), [seek]);
  // the game object, unloaded too, still holds the seat for a later claim
  await c.say({ type: 'claim', seek, gameToken: G.c });
  cloud.games.get(id).unload();
  const other = await cloud.gameSocket(id, 'game-stranger-0000000');
  assert.equal(other.last('snapshot').you, 'spectator');
});

test('hibernation: a socket that closes while the lobby is unloaded takes its queue entry with it', async () => {
  const cloud = makeCloud();
  const q = await cloud.lobbySocket('Q', L.a);
  await q.say({ type: 'queue', preset: 'classic-3+2', gameToken: G.a });
  cloud.unloadLobby();
  await q.hangUp(); // the close event wakes the object
  const r = await cloud.lobbySocket('R', L.b);
  assert.deepEqual(r.last('list').waiting, {});
  await r.say({ type: 'queue', preset: 'classic-3+2', gameToken: G.b });
  assert.equal(r.last('paired'), undefined);
});

test('no token leaks: nothing any socket received contains a token or an address key', async () => {
  const { cloud, id, b, c, seek } = await listed();
  await Promise.all([b.say({ type: 'claim', seek, gameToken: G.b }), c.say({ type: 'claim', seek, gameToken: G.c })]);
  await cloud.gameSocket(id, G.b);
  const x = await cloud.lobbySocket('X', L.d, 'secret-key-x');
  const y = await cloud.lobbySocket('Y', L.e, 'secret-key-y');
  await x.say({ type: 'queue', preset: 'classic-3+2', gameToken: G.d });
  await y.say({ type: 'queue', preset: 'classic-3+2', gameToken: G.e });
  await cloud.gameSocket(x.last('paired').game, G.d);
  const everything = cloud.allSockets.flatMap((s) => s.sent).join('\n');
  for (const tok of [...Object.values(L), ...Object.values(G)]) assert.ok(!everything.includes(tok), tok);
  assert.ok(!everything.includes('secret-key') && !everything.includes('home'));
});
