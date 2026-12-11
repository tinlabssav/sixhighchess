// Test harness: a GameRoom plus simulated clients (RemoteSession) wired together in memory, with a fake clock.
// Every message goes through JSON.stringify / JSON.parse, as it would over a WebSocket.
import { GameRoom } from '../../server/room.js';
import { RemoteSession } from '../../src/remote-session.js';
import { legalMoves, applyMove } from '../../src/engine.js';

export const TOKENS = { a: 'token-alice-000000', b: 'token-bob-00000000', c: 'token-carol-000000', d: 'token-dave-0000000' };

/** Predictable "random" numbers for guest names: Guest1234, then Guest5678, then Guest9012, then again. */
export function fakeRandom() {
  const seq = [0.1234, 0.5678, 0.9012];
  let i = 0;
  return () => seq[i++ % seq.length];
}

export function makeNet(options = {}, t0 = 1000) {
  const net = { now: t0, room: new GameRoom({ random: fakeRandom(), ...options }, t0), clients: new Map(), closed: [], log: [], created: [] };

  net.deliver = (out) => {
    for (const item of out) {
      if (item.create) {
        net.created.push(item.create); // for the host: a rematch game to create (never sent to a client)
        continue;
      }
      if (item.close) {
        net.closed.push(item);
        const c = net.clients.get(item.to);
        if (c) c.open = false;
        continue;
      }
      const ids = item.to === 'all' ? net.room.connectionIds() : [item.to];
      for (const id of ids) {
        const msg = JSON.parse(JSON.stringify(item.msg));
        net.log.push({ to: id, msg });
        const c = net.clients.get(id);
        if (!c) continue;
        c.inbox.push(msg);
        c.session.onMessage(msg, net.now);
      }
    }
    return out;
  };

  /** Opens a connection; `token` given = also join (with `name`, if given). */
  net.connect = (id, token, name) => {
    const c = { id, open: true, inbox: [] };
    c.raw = (data) => net.deliver(net.room.receive(id, typeof data === 'string' ? data : JSON.stringify(data), net.now));
    c.session = new RemoteSession({ send: (msg) => c.raw(msg), now: () => net.now });
    c.last = (type) => [...c.inbox].reverse().find((m) => !type || m.type === type);
    c.errors = () => c.inbox.filter((m) => m.type === 'error').map((m) => m.code);
    c.close = () => {
      c.open = false;
      net.clients.delete(id);
      return net.deliver(net.room.leave(id, net.now));
    };
    net.clients.set(id, c);
    if (token) c.session.join(token, name);
    return c;
  };

  net.at = (t) => {
    net.now = t;
  };
  net.advance = (ms) => {
    net.now += ms;
  };
  net.tick = () => net.deliver(net.room.tick(net.now));
  return net;
}

/** Deterministic simple player: builds a King if it can, else makes the tallest tower; first such move wins ties. */
export function greedyMove(state) {
  let best = null;
  let bestScore = -1;
  for (const m of legalMoves(state)) {
    const n = applyMove(state, m);
    const score = n.last.king ? 100 + (n.last.king.top === state.turn ? 1 : 0) : Math.max(...n.cells.map((c) => c.length));
    if (score > bestScore) {
      bestScore = score;
      best = n.last.notation;
    }
  }
  return best;
}

/** Plays until the game ends: each turn, the client whose colour is to move submits greedyMove. */
export function playOut(net, players, { msPerMove = 0, maxPlies = 1000 } = {}) {
  for (let i = 0; i < maxPlies; i++) {
    const st = players.r.session.state;
    if (st.result) return;
    net.advance(msPerMove);
    const mover = players[st.turn];
    const res = mover.session.submit(greedyMove(st));
    if (!res.ok) throw new Error(`move refused: ${res.code}`);
  }
  throw new Error('game did not end');
}
