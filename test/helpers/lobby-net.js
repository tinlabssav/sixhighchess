// Test harness for the lobby (server/lobby.js): a Lobby plus simulated lobby clients, wired in memory with a fake
// clock. Every message goes through JSON, as over a WebSocket. The host's effects (hold, cancelGame, pair) are
// collected for the test to answer.
import { Lobby } from '../../server/lobby.js';
import { fakeRandom } from './net.js';

export const LOBBY_TOKENS = {
  a: 'lobby-alice-00000000',
  b: 'lobby-bob-0000000000',
  c: 'lobby-carol-00000000',
  d: 'lobby-dave-000000000',
  e: 'lobby-erin-000000000',
};
export const GAME_TOKENS = {
  a: 'game-alice-000000000',
  b: 'game-bob-00000000000',
  c: 'game-carol-000000000',
  d: 'game-dave-0000000000',
  e: 'game-erin-0000000000',
};
export const CONFIG = { mode: 'basic', winPoints: 6, size: 5, drawOnThreefold: true, firstPlayer: 'r' };

export function makeLobbyNet({ limits, t0 = 1000, random = fakeRandom() } = {}) {
  let n = 0;
  const net = {
    now: t0,
    lobby: new Lobby({ makeId: () => `s${++n}`, random, limits }),
    clients: new Map(),
    holds: [],
    cancels: [],
    pairs: [],
    log: [], // every message sent, as JSON text: for the token-leak checks
  };

  net.deliver = (out) => {
    for (const item of out) {
      if (item.hold) net.holds.push(item.hold);
      else if (item.cancelGame) net.cancels.push(item.cancelGame);
      else if (item.pair) net.pairs.push(item.pair);
      else if (item.msg) {
        const text = JSON.stringify(item.msg);
        net.log.push(text);
        const c = net.clients.get(item.to);
        if (c) c.inbox.push(JSON.parse(text));
      }
    }
    return out;
  };

  /** A lobby socket; with `token`, it says hello. `addr` is the address key the Worker would pass in. */
  net.connect = (id, token, addr = 'addr-' + id) => {
    const c = { id, inbox: [] };
    c.send = (msg) => net.deliver(net.lobby.receive(id, typeof msg === 'string' ? msg : JSON.stringify(msg), net.now));
    c.last = (type) => [...c.inbox].reverse().find((m) => !type || m.type === type);
    c.all = (type) => c.inbox.filter((m) => m.type === type);
    c.errors = () => c.inbox.filter((m) => m.type === 'error').map((m) => m.code);
    c.list = () => c.last('list');
    c.seekIds = () => c.list().games.map((g) => g.seek);
    c.close = () => {
      net.clients.delete(id);
      return net.deliver(net.lobby.leave(id, net.now));
    };
    net.clients.set(id, c);
    net.deliver(net.lobby.connect(id, addr));
    if (token) c.send({ type: 'hello', token });
    return c;
  };

  /** What the Worker does after creating a public game. */
  net.open = (gameId, owner, { addr = 'addr-' + owner, name = 'Bálint', color = 'random', timeControl = null, config = CONFIG } = {}) => {
    const res = net.lobby.openSeek({ gameId, owner, addr, name, config, timeControl, color }, net.now);
    net.deliver(res.out);
    return res;
  };

  net.room = (gameId, open, hostConnected = true) => net.deliver(net.lobby.roomUpdate(gameId, { open, hostConnected }, net.now));
  net.holdResult = (hold, ok) => net.deliver(net.lobby.holdResult(hold.seek, ok, net.now));
  net.advance = (ms) => {
    net.now += ms;
  };
  net.tick = () => net.deliver(net.lobby.tick(net.now));
  return net;
}
