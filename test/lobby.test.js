// Milestone 6: the lobby (server/lobby.js) with simulated clients and fake time: the list and its live updates,
// claiming a game (the race, a claimant who never arrives), seeks leaving the list, cancel, the limits, Play now
// pairing and its 2-minute question, storage, and that no token or address key is ever sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../server/lobby.js';
import { LOBBY_LIMITS, LOBBY_PRESETS, lobbyPreset, parseLobbyMessage } from '../src/lobby-protocol.js';
import { GameRoom } from '../server/room.js';
import { makeLobbyNet, LOBBY_TOKENS as L, GAME_TOKENS as G, CONFIG } from './helpers/lobby-net.js';

const SEC = 1000;
const MIN = 60 * SEC;
const queue = (c, preset, gameToken, name) => c.send({ type: 'queue', preset, gameToken, ...(name === undefined ? {} : { name }) });

// ---------- the list ---------------------------------------------------------------------------------------

test('listing: a public game appears in everyone\'s list at once, with only what the list needs', () => {
  const net = makeLobbyNet();
  const b = net.connect('B', L.b);
  assert.deepEqual(b.list().games, []);
  const res = net.open('game00000001', L.a, { name: 'Bálint', color: 'w', timeControl: { baseMs: 180000, incMs: 2000 }, config: { ...CONFIG, mode: 'sixth', winPoints: 8 } });
  assert.equal(res.ok, true);
  assert.deepEqual(b.list().games, [
    { seek: res.seek, name: 'Bálint', mode: 'sixth', winPoints: 8, timeControl: { baseMs: 180000, incMs: 2000 }, color: 'w', at: 1000 },
  ]);
  assert.deepEqual(b.list().mine, []);
  // the game id is not in the list: it is told only to the player who claims the game
  assert.ok(!JSON.stringify(b.list()).includes('game00000001'));
  // a later game comes first; one that joins later gets the whole list on hello
  net.advance(SEC);
  const res2 = net.open('game00000002', L.c, { color: 'random' });
  assert.deepEqual(b.seekIds(), [res2.seek, res.seek]);
  assert.equal(b.list().games[0].color, 'random');
  const d = net.connect('D', L.d);
  assert.deepEqual(d.seekIds(), [res2.seek, res.seek]);
  // nothing is sent before hello
  const e = net.connect('E');
  net.open('game00000003', L.e);
  assert.deepEqual(e.inbox, []);
});

test('listing: the owner\'s game is marked as theirs (in every tab with their browser token)', () => {
  const net = makeLobbyNet();
  const a1 = net.connect('A1', L.a);
  const a2 = net.connect('A2', L.a);
  const b = net.connect('B', L.b);
  const { seek } = net.open('game00000001', L.a);
  assert.deepEqual(a1.list().mine, [seek]);
  assert.deepEqual(a2.list().mine, [seek]);
  assert.deepEqual(b.list().mine, []);
});

test('listing: at most 50 games, newest first; the owner always sees their own', () => {
  const net = makeLobbyNet({ limits: { perAddress: 100 } });
  const tokens = Array.from({ length: 60 }, (_, i) => `lobby-player-${String(i).padStart(8, '0')}`);
  const seeks = [];
  for (const [i, tok] of tokens.entries()) {
    seeks.push(net.open(`g${String(i).padStart(11, '0')}`, tok).seek);
    net.advance(100);
  }
  const b = net.connect('B', L.b);
  assert.equal(b.list().games.length, LOBBY_LIMITS.shown);
  assert.deepEqual(b.seekIds(), seeks.slice(10).reverse());
  const first = net.connect('F', tokens[0]); // the oldest game is not among the 50 shown, but it is its owner's
  assert.equal(first.list().games.length, 51);
  assert.equal(first.list().games[0].seek, seeks[0]);
  assert.deepEqual(first.list().mine, [seeks[0]]);
});

// ---------- claiming --------------------------------------------------------------------------------------

test('claim race: two players claim the same game at once; one wins, the other is told and gets a fresh list', () => {
  const net = makeLobbyNet();
  const a = net.connect('A', L.a);
  const b = net.connect('B', L.b);
  const c = net.connect('C', L.c);
  const { seek } = net.open('game00000001', L.a);
  // both clicked Join on the same list; the messages arrive one after the other
  b.send({ type: 'claim', seek, gameToken: G.b });
  c.send({ type: 'claim', seek, gameToken: G.c });
  assert.equal(net.holds.length, 1, 'only one hold is asked of the game');
  assert.deepEqual(net.holds[0], { seek, game: 'game00000001', token: G.b, until: 1000 + 30 * SEC });
  assert.deepEqual(c.errors(), ['NOT_AVAILABLE']);
  assert.deepEqual(c.last('error'), { type: 'error', code: 'NOT_AVAILABLE', about: 'claim' });
  assert.deepEqual(c.list().games, [], 'the loser\'s list is refreshed without the game');
  assert.deepEqual(b.list().games, [], 'a held game is not listed for others');
  assert.deepEqual(a.list().mine, [seek], 'the owner still sees it');
  // the game agrees to hold the seat: the winner is sent there
  net.holdResult(net.holds[0], true);
  assert.deepEqual(b.last('claimed'), { type: 'claimed', seek, game: 'game00000001' });
  assert.equal(c.last('claimed'), undefined);
  // the winner arrives: the game reports that it is no longer open
  net.room('game00000001', false);
  assert.equal(net.lobby.seeks.size, 0);
  assert.deepEqual(a.list().games, []);
  // a claim after that, from a stale list
  const d = net.connect('D', L.d);
  d.send({ type: 'claim', seek, gameToken: G.d });
  assert.deepEqual(d.errors(), ['NOT_AVAILABLE']);
});

test('claim: the game itself refuses the hold (it filled up through its link meanwhile): the claimant is told', () => {
  const net = makeLobbyNet();
  const b = net.connect('B', L.b);
  const { seek } = net.open('game00000001', L.a);
  b.send({ type: 'claim', seek, gameToken: G.b });
  net.holdResult(net.holds[0], false);
  assert.deepEqual(b.errors(), ['NOT_AVAILABLE']);
  assert.equal(b.last('claimed'), undefined);
  assert.equal(net.lobby.seeks.size, 0);
});

test('claim: your own game, unknown games, a double click', () => {
  const net = makeLobbyNet();
  const a = net.connect('A', L.a);
  const b = net.connect('B', L.b);
  const { seek } = net.open('game00000001', L.a);
  a.send({ type: 'claim', seek, gameToken: G.a });
  assert.deepEqual(a.errors(), ['OWN_GAME']);
  b.send({ type: 'claim', seek: 'nosuchseek', gameToken: G.b });
  assert.deepEqual(b.errors(), ['NOT_AVAILABLE']);
  b.send({ type: 'claim', seek, gameToken: G.b });
  b.send({ type: 'claim', seek, gameToken: G.b });
  assert.equal(net.holds.length, 1);
  assert.deepEqual(b.errors(), ['NOT_AVAILABLE']); // only the unknown one
});

test('claimant never arrives: after 30 seconds the game is listed again and can be claimed by someone else', () => {
  const net = makeLobbyNet();
  const b = net.connect('B', L.b);
  const c = net.connect('C', L.c);
  const { seek } = net.open('game00000001', L.a);
  net.room('game00000001', true, true);
  b.send({ type: 'claim', seek, gameToken: G.b });
  net.holdResult(net.holds[0], true);
  assert.equal(net.lobby.wakeAt(), 1000 + 30 * SEC);
  net.advance(30 * SEC - 1);
  net.tick();
  assert.deepEqual(c.seekIds(), []);
  net.advance(1);
  net.tick();
  assert.deepEqual(c.seekIds(), [seek], 'listed again, live');
  c.send({ type: 'claim', seek, gameToken: G.c });
  assert.equal(net.holds.length, 2);
  assert.equal(net.holds[1].token, G.c);
});

// ---------- seeks leaving the list ------------------------------------------------------------------------

test('seek lifetime: the creator has 60 s to connect; leaving the game for 60 s removes it; coming back in time keeps it', () => {
  const net = makeLobbyNet();
  const b = net.connect('B', L.b);
  net.open('game00000001', L.a); // the creator never opens the game
  const { seek } = net.open('game00000002', L.c);
  net.room('game00000002', true, true); // this creator connects
  net.advance(60 * SEC);
  net.tick();
  assert.deepEqual(b.seekIds(), [seek]);
  net.room('game00000002', true, false); // the creator's game socket closed
  net.advance(59 * SEC);
  net.room('game00000002', true, true); // back in time (a reload)
  net.advance(10 * SEC);
  net.tick();
  assert.deepEqual(b.seekIds(), [seek]);
  net.room('game00000002', true, false);
  assert.equal(net.lobby.wakeAt(), net.now + 60 * SEC);
  net.advance(60 * SEC);
  net.tick();
  assert.deepEqual(b.seekIds(), []);
});

test('seek lifetime: gone when the second player joins, when the game ends, and after 1 hour', () => {
  const net = makeLobbyNet();
  const b = net.connect('B', L.b);
  net.open('game00000001', L.a);
  net.open('game00000002', L.c);
  const { seek } = net.open('game00000003', L.d);
  for (const g of ['game00000001', 'game00000002', 'game00000003']) net.room(g, true, true);
  net.room('game00000001', false, true); // someone joined by the link
  net.room('game00000002', false, false); // aborted
  assert.deepEqual(b.seekIds(), [seek]);
  net.room('unknowngame1', false, true); // reports about other games change nothing
  net.advance(60 * MIN - 1);
  net.tick();
  assert.deepEqual(b.seekIds(), [seek]);
  net.advance(1);
  net.tick();
  assert.deepEqual(b.seekIds(), []);
  assert.equal(net.lobby.wakeAt(), null);
});

test('cancel: only the owner can; the game is asked to abort; a claimant under way is told', () => {
  const net = makeLobbyNet();
  const a = net.connect('A', L.a);
  const b = net.connect('B', L.b);
  const c = net.connect('C', L.c);
  const { seek } = net.open('game00000001', L.a);
  c.send({ type: 'cancel', seek });
  assert.deepEqual(c.errors(), ['NOT_AVAILABLE']);
  b.send({ type: 'claim', seek, gameToken: G.b });
  a.send({ type: 'cancel', seek });
  assert.deepEqual(net.cancels, ['game00000001']);
  assert.deepEqual(b.errors(), ['NOT_AVAILABLE']);
  assert.deepEqual(a.list().games, []);
  assert.deepEqual(a.list().mine, []);
  net.holdResult(net.holds[0], true); // the hold answer comes back after the cancel: nothing more happens
  assert.equal(b.last('claimed'), undefined);
});

// ---------- limits ------------------------------------------------------------------------------------------

test('limits: one open public game per browser token, three per address, none while waiting in Play now', () => {
  const net = makeLobbyNet();
  assert.equal(net.open('game00000001', L.a, { addr: 'home' }).ok, true);
  assert.deepEqual(net.open('game00000002', L.a, { addr: 'elsewhere' }), { ok: false, code: 'HAS_OPEN_GAME', out: [] });
  assert.equal(net.open('game00000003', L.b, { addr: 'home' }).ok, true);
  assert.equal(net.open('game00000004', L.c, { addr: 'home' }).ok, true);
  assert.equal(net.open('game00000005', L.d, { addr: 'home' }).code, 'TOO_MANY_OPEN_GAMES');
  assert.equal(net.lobby.seekRefusal(L.d, 'home'), 'TOO_MANY_OPEN_GAMES');
  assert.equal(net.lobby.seekRefusal(L.d, 'office'), null);
  // when one of them leaves the list, there is room again
  net.room('game00000003', false);
  assert.equal(net.open('game00000005', L.d, { addr: 'home' }).ok, true);
  // waiting in Play now: no public game (and the other way round)
  const e = net.connect('E', L.e);
  queue(e, 'classic-3+2', G.e);
  assert.equal(net.open('game00000006', L.e).code, 'IN_QUEUE');
  const a = net.connect('A', L.a);
  queue(a, 'classic-3+2', G.a);
  assert.deepEqual(a.errors(), ['HAS_OPEN_GAME']);
  assert.equal(a.last('queued'), undefined);
  assert.equal(net.pairs.length, 0);
});

test('limits: the lobby holds at most maxSeeks open games', () => {
  const net = makeLobbyNet({ limits: { maxSeeks: 2 } });
  net.open('game00000001', L.a);
  net.open('game00000002', L.b);
  assert.equal(net.open('game00000003', L.c).code, 'LOBBY_FULL');
});

// ---------- Play now ------------------------------------------------------------------------------------

test('Play now: two players in the same preset are paired with random colours; both are sent to the game', () => {
  const net = makeLobbyNet();
  const watcher = net.connect('W', L.e);
  const a = net.connect('A', L.a);
  const b = net.connect('B', L.b);
  queue(a, 'classic-3+2', G.a, 'Bálint');
  assert.deepEqual(a.last('queued'), { type: 'queued', preset: 'classic-3+2', serverTime: 1000 });
  assert.deepEqual(watcher.list().waiting, { 'classic-3+2': 1 });
  net.advance(5 * SEC);
  queue(b, 'classic-3+2', G.b, 'Ελένη');
  assert.equal(net.pairs.length, 1);
  const pair = net.pairs[0];
  // fakeRandom gives 0.1234 first: the player who waited longer (Bálint) plays red
  assert.deepEqual(pair.options, {
    config: { mode: 'basic', winPoints: 6, size: 5, drawOnThreefold: true, firstPlayer: 'r' },
    timeControl: { baseMs: 180000, incMs: 2000 },
    tokens: { r: G.a, w: G.b },
    names: { r: 'Bálint', w: 'Ελένη' },
  });
  assert.deepEqual(pair.addrs, ['addr-A', 'addr-B']);
  new GameRoom(pair.options); // the room accepts these options
  assert.deepEqual(watcher.list().waiting, {}, 'players being paired no longer count as waiting');
  net.deliver(net.lobby.paired(pair.id, 'game00000009', net.now));
  assert.deepEqual(a.last('paired'), { type: 'paired', game: 'game00000009', preset: 'classic-3+2' });
  assert.deepEqual(b.last('paired'), { type: 'paired', game: 'game00000009', preset: 'classic-3+2' });
  assert.equal(net.lobby.conns.get('A').queue, null);
  // the other colour order
  const net2 = makeLobbyNet({ random: () => 0.9 });
  const x = net2.connect('X', L.a);
  const y = net2.connect('Y', L.b);
  queue(x, 'marathon-unlimited', G.a, 'Xavér');
  queue(y, 'marathon-unlimited', G.b, 'Yvette');
  assert.deepEqual(net2.pairs[0].options.tokens, { r: G.b, w: G.a });
  assert.deepEqual(net2.pairs[0].options.config, { mode: 'sixth', winPoints: 6, size: 5, drawOnThreefold: true, firstPlayer: 'r' });
  assert.equal(net2.pairs[0].options.timeControl, null);
});

test('Play now: no pairing across presets, nor with yourself; the longest-waiting player is paired first', () => {
  const net = makeLobbyNet();
  const a = net.connect('A', L.a);
  const b = net.connect('B', L.b);
  const a2 = net.connect('A2', L.a); // the same browser in another tab
  queue(a, 'classic-3+2', G.a);
  queue(b, 'classic-10+0', G.b);
  assert.equal(net.pairs.length, 0);
  queue(a2, 'classic-3+2', G.c); // replaces the first tab's entry; does not pair with it
  assert.equal(net.pairs.length, 0);
  assert.deepEqual(a.last('unqueued'), { type: 'unqueued', reason: 'replaced' });
  const w = net.connect('W', L.e);
  assert.deepEqual(w.list().waiting, { 'classic-3+2': 1, 'classic-10+0': 1 });
  const c = net.connect('C', L.c);
  net.advance(SEC);
  const d = net.connect('D', L.d);
  queue(d, 'classic-10+0', G.d);
  assert.equal(net.pairs.length, 1);
  assert.deepEqual(net.pairs[0].addrs, ['addr-B', 'addr-D']);
  queue(c, 'classic-3+2', G.c);
  assert.deepEqual(net.pairs[1].addrs, ['addr-A2', 'addr-C']);
  assert.equal(LOBBY_PRESETS.length, 8);
  assert.ok(lobbyPreset('marathon-15+10'));
  c.send({ type: 'queue', preset: 'classic-1+0', gameToken: G.c });
  assert.deepEqual(c.errors(), ['MALFORMED_MESSAGE']);
});

test('Play now: cancel, closing the page, and the 2-minute question (keep waiting)', () => {
  const net = makeLobbyNet();
  const w = net.connect('W', L.e);
  const a = net.connect('A', L.a);
  queue(a, 'classic-15+10', G.a);
  a.send({ type: 'unqueue' });
  assert.deepEqual(a.last('unqueued'), { type: 'unqueued', reason: 'cancelled' });
  assert.deepEqual(w.list().waiting, {});
  const b = net.connect('B', L.b);
  queue(b, 'classic-15+10', G.b);
  assert.equal(net.pairs.length, 0, 'a cancelled entry is not paired');
  b.close();
  assert.deepEqual(w.list().waiting, {}, 'closing the page leaves the queue');
  // 2 minutes
  const c = net.connect('C', L.c);
  queue(c, 'marathon-3+2', G.c);
  assert.equal(net.lobby.wakeAt(), net.now + 2 * MIN);
  net.advance(2 * MIN - 1);
  net.tick();
  assert.equal(c.last('waitLong'), undefined);
  net.advance(1);
  net.tick();
  assert.deepEqual(c.last('waitLong'), { type: 'waitLong', preset: 'marathon-3+2' });
  net.advance(MIN);
  net.tick();
  assert.equal(c.all('waitLong').length, 1, 'asked once');
  c.send({ type: 'keepWaiting' });
  net.advance(2 * MIN);
  net.tick();
  assert.equal(c.all('waitLong').length, 2, 'asked again 2 minutes after "Keep waiting"');
  // still in the queue all along: someone else arrives and they are paired
  const d = net.connect('D', L.d);
  queue(d, 'marathon-3+2', G.d);
  assert.equal(net.pairs.length, 1);
});

test('Play now: the hourly creation limit refuses one player; the other waits on and is paired with the next', () => {
  const net = makeLobbyNet();
  const a = net.connect('A', L.a);
  const b = net.connect('B', L.b);
  queue(a, 'classic-3+2', G.a);
  queue(b, 'classic-3+2', G.b);
  net.deliver(net.lobby.pairFailed(net.pairs[0].id, ['addr-A'], 'TOO_MANY_GAMES', net.now));
  assert.deepEqual(a.errors(), ['TOO_MANY_GAMES']);
  assert.deepEqual(a.last('unqueued'), { type: 'unqueued', reason: 'failed' });
  assert.equal(b.last('unqueued'), undefined);
  const c = net.connect('C', L.c);
  queue(c, 'classic-3+2', G.c);
  assert.deepEqual(net.pairs[1].addrs, ['addr-B', 'addr-C']);
  // the game could not be created at all: both leave the queue
  net.deliver(net.lobby.pairFailed(net.pairs[1].id, null, 'PAIRING_FAILED', net.now));
  assert.deepEqual(b.errors(), ['PAIRING_FAILED']);
  assert.deepEqual(c.errors(), ['PAIRING_FAILED']);
});

test('Play now: a claim takes you out of the queue; unqueue while the game is being made is too late', () => {
  const net = makeLobbyNet();
  const b = net.connect('B', L.b);
  queue(b, 'classic-3+2', G.b);
  const { seek } = net.open('game00000001', L.a);
  b.send({ type: 'claim', seek, gameToken: G.c });
  assert.deepEqual(b.last('unqueued'), { type: 'unqueued', reason: 'cancelled' });
  assert.equal(net.holds.length, 1);
  const c = net.connect('C', L.c);
  const d = net.connect('D', L.d);
  queue(c, 'classic-3+2', G.c);
  queue(d, 'classic-3+2', G.d);
  c.send({ type: 'unqueue' });
  assert.equal(c.last('unqueued'), undefined);
  net.deliver(net.lobby.paired(net.pairs[0].id, 'game00000002', net.now));
  assert.equal(c.last('paired').game, 'game00000002');
});

// ---------- messages, names, privacy ----------------------------------------------------------------------

test('messages are checked: shape, size, hello first, once, rate limit, ping', () => {
  const net = makeLobbyNet();
  const a = net.connect('A');
  a.send({ type: 'queue', preset: 'classic-3+2', gameToken: G.a });
  assert.deepEqual(a.last(), { type: 'error', code: 'NOT_JOINED', about: 'queue' });
  a.send({ type: 'hello', token: 'short' });
  assert.deepEqual(a.last(), { type: 'error', code: 'BAD_TOKEN', about: 'hello' });
  a.send({ type: 'hello', token: L.a, extra: 1 });
  assert.equal(a.last().code, 'MALFORMED_MESSAGE');
  a.send({ type: 'hello', token: L.a });
  a.send({ type: 'hello', token: L.b });
  assert.deepEqual(a.last(), { type: 'error', code: 'ALREADY_JOINED', about: 'hello' });
  a.send({ type: 'move' });
  assert.equal(a.last().code, 'UNKNOWN_TYPE');
  a.send('{nope');
  assert.equal(a.last().code, 'MALFORMED_MESSAGE');
  a.send(JSON.stringify({ type: 'ping', id: 'x'.repeat(600) }));
  assert.equal(a.last().code, 'MESSAGE_TOO_LONG');
  a.send({ type: 'ping', id: 7 });
  assert.deepEqual(a.last(), { type: 'pong', id: 7, serverTime: 1000 });
  for (let i = 0; i < 25; i++) a.send({ type: 'ping' });
  assert.equal(a.last().code, 'RATE_LIMITED');
  assert.equal(parseLobbyMessage({}).code, 'MALFORMED_MESSAGE');
});

test('names: the list carries names as checked text; a refused name becomes a guest name', () => {
  const net = makeLobbyNet();
  const b = net.connect('B', L.b);
  net.open('game00000001', L.a, { name: '<img src=x onerror=alert(1)>' });
  assert.match(b.list().games[0].name, /^Guest\d{4}$/);
  const c = net.connect('C', L.c);
  const d = net.connect('D', L.d);
  queue(c, 'classic-3+2', G.c, '<b>bold</b>');
  queue(d, 'classic-3+2', G.d, '  Ana  María ');
  const names = Object.values(net.pairs[0].options.names);
  assert.ok(names.includes('Ana María'));
  assert.ok(names.some((n) => /^Guest\d{4}$/.test(n)));
});

test('no token leaks: no browser token, game token or address key is ever sent; game ids only to their players', () => {
  const net = makeLobbyNet();
  const a = net.connect('A', L.a, 'secret-addr-a');
  const b = net.connect('B', L.b, 'secret-addr-b');
  const c = net.connect('C', L.c, 'secret-addr-c');
  const d = net.connect('D', L.d, 'secret-addr-d');
  const { seek } = net.open('game00000001', L.a, { addr: 'secret-addr-a' });
  net.room('game00000001', true, true);
  b.send({ type: 'claim', seek, gameToken: G.b });
  c.send({ type: 'claim', seek, gameToken: G.c });
  net.holdResult(net.holds[0], true);
  queue(c, 'classic-3+2', G.c);
  queue(d, 'classic-3+2', G.d);
  net.deliver(net.lobby.paired(net.pairs[0].id, 'game00000002', net.now));
  net.advance(31 * SEC);
  net.tick();
  a.send({ type: 'cancel', seek });
  const everything = net.log.join('\n');
  for (const tok of [...Object.values(L), ...Object.values(G)]) assert.ok(!everything.includes(tok), tok);
  assert.ok(!everything.includes('secret-addr'));
  assert.ok(!a.inbox.some((m) => JSON.stringify(m).includes('game0000000')), 'the owner\'s lobby never names game ids');
  assert.equal(b.inbox.filter((m) => JSON.stringify(m).includes('game00000001')).length, 1, 'only the claimant learns the game id');
});

// ---------- storage -----------------------------------------------------------------------------------------

test('storage: seeks and holds survive a reload; queue entries come back from the sockets\' saved info', () => {
  const net = makeLobbyNet();
  const b = net.connect('B', L.b);
  const c = net.connect('C', L.c);
  const { seek } = net.open('game00000001', L.a);
  net.open('game00000002', L.d);
  net.room('game00000002', true, false);
  b.send({ type: 'claim', seek, gameToken: G.b });
  queue(c, 'marathon-10+0', G.c, 'Carol');
  // the host keeps toJSON() in storage and connectionInfo() on each socket
  const stored = JSON.parse(JSON.stringify(net.lobby.toJSON()));
  const infos = new Map(['B', 'C'].map((id) => [id, JSON.parse(JSON.stringify(net.lobby.connectionInfo(id)))]));
  assert.deepEqual(new Set(net.lobby.takeDirty()), new Set(['B', 'C']));
  assert.equal(infos.get('C').queue.preset, 'marathon-10+0');
  assert.equal(infos.get('C').addr, 'addr-C');
  const copy = Lobby.fromJSON(stored, { makeId: () => 'z1', random: () => 0.1 });
  for (const [id, info] of infos) copy.restoreConnection(id, info);
  assert.deepEqual(copy.toJSON(), net.lobby.toJSON());
  assert.equal(copy.wakeAt(), net.lobby.wakeAt());
  assert.deepEqual(copy.listFor('C', net.now), net.lobby.listFor('C', net.now));
  // after the reload: the hold still runs out at 30 s, and the queue entry pairs
  const out = copy.tick(net.now + 30 * SEC);
  assert.ok(out.some((o) => o.to === 'C' && o.msg.type === 'list' && o.msg.games.some((g) => g.seek === seek)));
  copy.connect('D', 'addr-D');
  copy.receive('D', JSON.stringify({ type: 'hello', token: L.e }), net.now + 31 * SEC); // (L.d has an open game)
  const paired = copy.receive('D', JSON.stringify({ type: 'queue', preset: 'marathon-10+0', gameToken: G.d }), net.now + 31 * SEC);
  const pair = paired.find((o) => o.pair);
  assert.deepEqual(pair.pair.options.tokens, { r: G.c, w: G.d });
  assert.deepEqual(pair.pair.options.names, { r: 'Carol', w: 'Guest1000' });
  assert.equal(Lobby.fromJSON(null).seeks.size, 0);
});
