// Browser side of the lobby (milestone 6): one WebSocket to /ws/lobby while the "Play online" window is open.
// Reconnects by itself; says hello with the browser's lobby token. The page (ui.js) keeps what it shows.
import { newToken } from './online.js';

const LOBBY_TOKEN_KEY = 'turrifex.lobby';
const LOBBY_RETRY_MS = [500, 1000, 2000, 4000, 8000, 15000];
const LOBBY_PING_MS = 20000;
const LOBBY_SILENCE_MS = 45000;
const LOBBY_WAKE_STALE_MS = 25000; // page shown again or back online: a socket silent this long is replaced at once

/**
 * This browser's lobby token: made once, kept in localStorage, sent only in `hello` and when creating a public game.
 * It marks the browser's own games in the list and counts its open games (one at a time). Never put in a URL.
 */
export function lobbyToken() {
  let st = null;
  try {
    st = window.localStorage;
  } catch (e) {
    st = null;
  }
  let tok = null;
  try {
    tok = st && st.getItem(LOBBY_TOKEN_KEY);
  } catch (e) {
    tok = null;
  }
  if (tok && /^[A-Za-z0-9_-]{16,64}$/.test(tok)) return tok;
  tok = newToken();
  try {
    if (st) st.setItem(LOBBY_TOKEN_KEY, tok);
  } catch (e) {
    /* storage blocked: a new token per page */
  }
  return tok;
}

/**
 * status: 'connecting' | 'open' | 'reconnecting' | 'full' | 'stopped'.
 * onMessage(msg) gets every server message; onStatus(status) every change.
 */
export class LobbyConnection {
  constructor({ token, onMessage, onStatus }) {
    this.token = token;
    this.onMessage = onMessage || (() => {});
    this.onStatus = onStatus || (() => {});
    this.status = 'stopped';
    this.ws = null;
    this.attempt = 0;
    this.retryTimer = 0;
    this.pingTimer = 0;
    this.lastHeard = 0;
    // a phone that slept with the lobby open: reconnect at once rather than after the back-off or the silence timer
    this._wake = (e) => {
      if (document.visibilityState === 'hidden') return;
      const stale = this.status === 'open' && (Date.now() - this.lastHeard > LOBBY_WAKE_STALE_MS || (e && e.type === 'online'));
      if (this.status !== 'reconnecting' && !stale) return;
      this._drop();
      this.attempt = 0;
      this._set('reconnecting');
      this._open();
    };
  }

  start() {
    window.addEventListener('online', this._wake);
    document.addEventListener('visibilitychange', this._wake);
    this.attempt = 0;
    this._set('connecting');
    this._open();
  }

  stop() {
    window.removeEventListener('online', this._wake);
    document.removeEventListener('visibilitychange', this._wake);
    this._set('stopped');
    this._drop();
  }

  send(msg) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  _set(s) {
    this.status = s;
    this.onStatus(s);
  }

  _open() {
    clearTimeout(this.retryTimer);
    let ws;
    try {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/lobby`);
    } catch (e) {
      this._closed(1006);
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.lastHeard = Date.now();
      ws.send(JSON.stringify({ type: 'hello', token: this.token }));
      this._set('open');
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (Date.now() - this.lastHeard > LOBBY_SILENCE_MS) {
          const old = this.ws;
          this._closed(1006);
          try {
            old.close();
          } catch (e) {
            /* ignore */
          }
          return;
        }
        if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send('{"type":"ping"}');
      }, LOBBY_PING_MS);
    };
    ws.onmessage = (e) => {
      this.lastHeard = Date.now();
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch (err) {
        return;
      }
      if (msg && typeof msg === 'object') this.onMessage(msg);
    };
    ws.onclose = (e) => {
      if (this.ws === ws) this._closed(e.code);
    };
  }

  _closed(code) {
    this._drop();
    if (this.status === 'stopped') return;
    if (code === 4029) return this._set('full');
    this._set('reconnecting');
    const delay = LOBBY_RETRY_MS[Math.min(this.attempt, LOBBY_RETRY_MS.length - 1)] * (0.8 + Math.random() * 0.4);
    this.attempt++;
    this.retryTimer = setTimeout(() => this._open(), delay);
  }

  _drop() {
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
