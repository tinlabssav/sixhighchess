// Browser side of online play: the real WebSocket, reconnecting, the seat token and creating a game.
// RemoteSession (remote-session.js) stays free of WebSocket and DOM; this file connects the two.

/** Path of an online game page: /g/<id> (id as made by server/create.js). */
export const GAME_PATH = /^\/g\/([a-km-np-z2-9]{12})\/?$/;

const TOKEN_KEY = (id) => `turrifex.token.${id}`;
const RETRY_MS = [500, 1000, 2000, 4000, 8000, 15000];
const PING_EVERY_MS = 20000; // keep-alive; the server answers without waking the game
const SILENCE_MS = 45000; // nothing heard for this long: treat the connection as dead and reconnect
const MEASURE_AT_MS = [300, 1300, 2300]; // after connecting: pings that measure the round trip and the server clock
const MEASURE_EVERY_MS = 60000; // and one a minute while the game is running
const WAKE_STALE_MS = 25000; // page shown again: a socket silent this long (a missed keep-alive) is replaced at once
const WAKE_PROBE_MS = 3000; // otherwise a ping must be answered within this time

/** True when the page is served by our Worker (not opened as a file), so online games are possible. */
export function onlineAvailable() {
  return typeof location !== 'undefined' && (location.protocol === 'http:' || location.protocol === 'https:') && typeof WebSocket !== 'undefined';
}

/** A new random seat token: 24 characters of A-Z a-z 0-9 _ - from crypto.getRandomValues (144 bits). */
export function newToken() {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let s = '';
  for (const b of bytes) s += abc[b & 63];
  return s;
}

function storage() {
  try {
    return window.localStorage;
  } catch (e) {
    return null;
  }
}

/**
 * Milestone 7: true if this browser already has a seat token for game `id` (it played or watched the game here).
 * Unlike tokenFor, never makes one: a replay needs no token.
 */
export function hasToken(id) {
  try {
    const st = storage();
    const tok = st && st.getItem(TOKEN_KEY(id));
    return Boolean(tok && /^[A-Za-z0-9_-]{16,64}$/.test(tok));
  } catch (e) {
    return false;
  }
}

/**
 * Milestone 7: GET /api/games/<id>. Resolves to {status: 'finished', game} (the replay record), {status: 'live'} or
 * {status: 'none'} (no such game, or deleted). Rejects when the server cannot be reached or answers oddly.
 */
export async function fetchGame(id) {
  const res = await fetch(`/api/games/${encodeURIComponent(id)}`, { headers: { Accept: 'application/json' }, cache: 'no-store' });
  if (res.status === 404) return { status: 'none' };
  if (res.status !== 200) throw new Error(`game record: ${res.status}`);
  const data = await res.json();
  if (data && data.status === 'live') return { status: 'live' };
  if (data && data.status === 'finished' && data.game && typeof data.game === 'object') return { status: 'finished', game: data.game };
  throw new Error('game record: bad answer');
}

/** The token this browser uses for game `id`; made and stored the first time. Never put in a URL. */
export function tokenFor(id) {
  const st = storage();
  let tok = null;
  try {
    tok = st && st.getItem(TOKEN_KEY(id));
  } catch (e) {
    tok = null;
  }
  if (tok && /^[A-Za-z0-9_-]{16,64}$/.test(tok)) return tok;
  tok = newToken();
  rememberToken(id, tok);
  return tok;
}

export function rememberToken(id, tok) {
  try {
    const st = storage();
    if (st) st.setItem(TOKEN_KEY(id), tok);
  } catch (e) {
    /* storage blocked: the seat lasts as long as this page */
  }
}

/**
 * Asks the server for a new game. body = { config, timeControl, color, token } and, for a public game (milestone 6),
 * public: true, lobbyToken, name. Resolves to the game id. Rejects with an error whose `code` is TOO_MANY_GAMES when
 * this client has created too many games recently, or the lobby's refusal code for a public game.
 */
export async function createOnlineGame(body) {
  const res = await fetch('/api/games', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.status === 429) throw Object.assign(new Error('too many games'), { code: 'TOO_MANY_GAMES' });
  if (res.status === 409) {
    // a public game the lobby refused (milestone 6): HAS_OPEN_GAME, IN_QUEUE, TOO_MANY_OPEN_GAMES, LOBBY_FULL
    let code = 'LOBBY_FULL';
    try {
      const data = await res.json();
      if (data && typeof data.error === 'string' && /^[A-Z_]{3,40}$/.test(data.error)) code = data.error;
    } catch (e) {
      /* keep the generic code */
    }
    throw Object.assign(new Error('refused by the lobby'), { code });
  }
  if (res.status !== 201) throw new Error(`create failed: ${res.status}`);
  const data = await res.json();
  if (!data || typeof data.id !== 'string') throw new Error('create failed: bad answer');
  return data.id;
}

export const gameUrl = (id) => `${location.origin}/g/${id}`;

/** Milestone 9: POSTs JSON to one of the game's routes; resolves to {ok: true} or {ok: false, code}. Never throws. */
async function postGameAction(id, action, body) {
  try {
    const res = await fetch(`/api/games/${encodeURIComponent(id)}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    if (res.status === 200) return { ok: true };
    let code = 'NETWORK';
    try {
      const data = await res.json();
      if (data && typeof data.error === 'string' && /^[A-Z_]{3,40}$/.test(data.error)) code = data.error;
    } catch (e) {
      /* keep the generic code */
    }
    return { ok: false, code };
  } catch (e) {
    return { ok: false, code: 'NETWORK' };
  }
}

/**
 * Milestone 9: reports game `id` (reason: offensiveName | abuse | cheating | other; text optional, at most 500
 * characters). Only a player of the game can, once: the seat token proves it and is sent in the body, never in a URL.
 */
export function reportGame(id, reason, text) {
  if (!hasToken(id)) return Promise.resolve({ ok: false, code: 'NOT_A_PLAYER' });
  const body = { token: tokenFor(id), reason };
  if (text) body.text = text;
  return postGameAction(id, 'report', body);
}

/** Milestone 9: a player deletes finished game `id` for everyone. */
export function deleteGame(id) {
  if (!hasToken(id)) return Promise.resolve({ ok: false, code: 'NOT_A_PLAYER' });
  return postGameAction(id, 'delete', { token: tokenFor(id) });
}

/**
 * Keeps one WebSocket to the game open and feeds RemoteSession.
 * status: 'connecting' | 'open' | 'reconnecting' | 'replaced' (another tab took the seat) | 'notfound' |
 *         'full' (no room for another spectator) | 'finished' (milestone 7: the game is over and this browser did not
 *         play in it; show the replay) | 'stopped'
 */
export class OnlineConnection {
  constructor({ gameId, token, name, session, onStatus }) {
    this.gameId = gameId;
    this.token = token;
    this.name = name || null; // the player's name, sent with every join; the server keeps the first one per seat
    this.session = session;
    this.onStatus = onStatus || (() => {});
    this.status = 'stopped';
    this.ws = null;
    this.attempt = 0;
    this.retryTimer = 0;
    this.pingTimer = 0;
    this.measureTimers = [];
    this.lastHeard = 0;
    this.probeTimer = 0;
    // A phone that slept, or whose network came back: the page is shown again or the browser is online again.
    // Reconnect at once instead of waiting for the back-off timer; an open socket that may have died silently while
    // asleep is replaced if nothing was heard for a while, or else probed with a ping and replaced if no answer comes.
    // Every new connection joins again and the server's snapshot brings the game and clocks up to date.
    this._wake = (e) => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (this.status === 'reconnecting') {
        this.attempt = 0;
        this._connectNow();
      } else if (this.status === 'open') {
        if (Date.now() - this.lastHeard > WAKE_STALE_MS || (e && e.type === 'online')) this._reopen();
        else this._probe();
      }
    };
  }

  start() {
    window.addEventListener('online', this._wake);
    document.addEventListener('visibilitychange', this._wake);
    this.attempt = 0;
    this._setStatus('connecting');
    this._open();
  }

  stop() {
    window.removeEventListener('online', this._wake);
    document.removeEventListener('visibilitychange', this._wake);
    this._setStatus('stopped');
    this._drop();
  }

  /** Called by RemoteSession through its send function. */
  send(msg) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  _setStatus(s) {
    this.status = s;
    this.onStatus(s);
  }

  _open() {
    clearTimeout(this.retryTimer);
    const url = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/g/${this.gameId}`;
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      this._closed(1006);
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.lastHeard = Date.now();
      this._setStatus('open');
      this.session.setConnected(true);
      this.session.join(this.token, this.name);
      this._startPing();
    };
    ws.onmessage = (e) => {
      this.lastHeard = Date.now();
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch (err) {
        return;
      }
      if (msg.type === 'error' && msg.code === 'NO_SUCH_GAME') this._setStatus('notfound');
      if (msg.type === 'error' && msg.code === 'ROOM_FULL') this._setStatus('full');
      if (msg.type === 'error' && msg.code === 'GAME_FINISHED') this._setStatus('finished');
      this.session.onMessage(msg);
    };
    ws.onclose = (e) => {
      if (this.ws === ws) this._closed(e.code);
    };
  }

  _closed(code) {
    this._drop();
    this.session.setConnected(false);
    if (this.status === 'stopped') return;
    if (code === 4000) return this._setStatus('replaced');
    if (code === 4004 || this.status === 'notfound') return this._setStatus('notfound');
    if (code === 4029 || this.status === 'full') return this._setStatus('full');
    if (code === 4010 || this.status === 'finished') return this._setStatus('finished');
    this._setStatus('reconnecting');
    const delay = RETRY_MS[Math.min(this.attempt, RETRY_MS.length - 1)] * (0.8 + Math.random() * 0.4);
    this.attempt++;
    this.retryTimer = setTimeout(() => this._open(), delay);
  }

  /** Drops the socket and opens a new one at once (status 'reconnecting' until it is open). */
  _reopen() {
    this._drop();
    this.session.setConnected(false);
    this.attempt = 0;
    this._setStatus('reconnecting');
    this._open();
  }

  /** Sends a ping; if nothing at all is heard within WAKE_PROBE_MS, the socket is taken as dead and replaced. */
  _probe() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return this._reopen();
    const sent = Date.now();
    clearTimeout(this.probeTimer);
    this.ws.send('{"type":"ping"}');
    this.probeTimer = setTimeout(() => {
      if (this.status === 'open' && this.lastHeard < sent) this._reopen();
    }, WAKE_PROBE_MS);
  }

  _connectNow() {
    clearTimeout(this.retryTimer);
    if (!this.ws) this._open();
  }

  /** Reconnect by hand (after another tab took over). */
  reconnect() {
    this._drop();
    this.attempt = 0;
    this._setStatus('connecting');
    this._open();
  }

  _startPing() {
    this._clearMeasure();
    for (const ms of MEASURE_AT_MS) this.measureTimers.push(setTimeout(() => this._measure(), ms));
    this.measureTimers.push(
      setInterval(() => {
        const st = this.session.state;
        if (st && !st.result) this._measure();
      }, MEASURE_EVERY_MS),
    );
    clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (Date.now() - this.lastHeard > SILENCE_MS) {
        const ws = this.ws;
        this._closed(1006); // dead connection: stop waiting for its close event
        try {
          ws.close();
        } catch (e) {
          /* ignore */
        }
        return;
      }
      if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send('{"type":"ping"}');
    }, PING_EVERY_MS);
  }

  _measure() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.session.measure();
  }

  _clearMeasure() {
    for (const t of this.measureTimers) {
      clearTimeout(t);
      clearInterval(t);
    }
    this.measureTimers = [];
  }

  _drop() {
    this._clearMeasure();
    clearTimeout(this.probeTimer);
    clearInterval(this.pingTimer);
    clearTimeout(this.retryTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close(1000);
        } catch (e) {
          /* ignore */
        }
      }
    }
  }
}
