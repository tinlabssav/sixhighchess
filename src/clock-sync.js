/**
 * ClockSync: estimates the difference between the server's clock and this computer's (offset = server - local, ms)
 * and the round-trip time, from the `serverTime` stamps in the server's messages. Pure: times are passed in.
 *
 *   sample(sent, serverTime, at)  a ping sent at local time `sent` was answered (stamped serverTime) and arrived at `at`.
 *                                 The answer was stamped between sending and arrival, so
 *                                 serverTime - at <= offset <= serverTime - sent, and the middle of that range is
 *                                 off by at most half the round trip. The fastest recent round trip is the best one.
 *   observe(serverTime, at)       any other stamped message: it was stamped before it arrived, so offset >= serverTime - at.
 *
 * Used only to show the clocks (and countdowns) as the server sees them. The server's decision stays final; it
 * does not compensate for network delay.
 */
const KEEP = 8; // recent pings to choose the fastest from
const KEEP_BOUNDS = 32; // recent bounds kept (older ones are dropped, so a slowly drifting clock is followed)

export class ClockSync {
  constructor() {
    this.samples = []; // { rtt, mid, upper }
    this.lowers = []; // serverTime - arrival of recent messages
  }

  sample(sent, serverTime, at) {
    if (!(at >= sent)) return;
    push(this.samples, { rtt: at - sent, mid: serverTime - (sent + at) / 2, upper: serverTime - sent }, KEEP);
    push(this.lowers, serverTime - at, KEEP_BOUNDS);
  }

  observe(serverTime, at) {
    if (Number.isFinite(serverTime) && Number.isFinite(at)) push(this.lowers, serverTime - at, KEEP_BOUNDS);
  }

  /** Round trip of the best recent ping (ms), or null. */
  get rtt() {
    const best = this._best();
    return best ? best.rtt : null;
  }

  /** Best estimate of server time minus local time (ms), or null before any stamped message arrived. */
  get offset() {
    const lower = this.lowers.length ? Math.max(...this.lowers) : null;
    const best = this._best();
    if (!best) return lower;
    const upper = Math.min(...this.samples.map((s) => s.upper));
    let est = Math.min(best.mid, upper);
    if (lower !== null) est = Math.max(est, lower); // a message proves the offset is at least this
    return est;
  }

  /** The server's time now, estimated from local time `local`. */
  serverNow(local) {
    return local + (this.offset ?? 0);
  }

  _best() {
    let best = null;
    for (const s of this.samples) if (!best || s.rtt < best.rtt) best = s;
    return best;
  }
}

function push(list, v, keep) {
  list.push(v);
  if (list.length > keep) list.shift();
}
