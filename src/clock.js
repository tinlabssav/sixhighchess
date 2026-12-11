/**
 * Chess-style clocks. No DOM and no real timers: every method takes the current time in milliseconds, so the
 * logic is deterministic and a future server can run exactly the same code.
 *
 * Rules (as on Lichess):
 *  - a player's clock does not run until BOTH players have made their first move;
 *  - a player's first move is free: nothing is deducted and no increment is added;
 *  - every later move deducts the time used and then adds the increment;
 *  - with base time 0 each player starts with the increment as their time (0 + 0 is not allowed).
 */

/** Allowed base times in minutes (0, 1/4, 1/2, 3/4, 1..20, 25..60 by 5, 75..180 by 15). */
export const BASE_MINUTES = [
  0, 0.25, 0.5, 0.75, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
  25, 30, 35, 40, 45, 50, 55, 60, 75, 90, 105, 120, 135, 150, 165, 180,
];

/** Allowed increments in seconds. */
export const INCREMENT_SECONDS = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
  25, 30, 35, 40, 45, 50, 55, 60, 90, 120, 150, 180,
];

/** Index of the allowed value nearest to `value`. */
export function nearestIndex(list, value) {
  let best = 0;
  for (let i = 1; i < list.length; i++) if (Math.abs(list[i] - value) < Math.abs(list[best] - value)) best = i;
  return best;
}

const FRACTIONS = { 0.25: '¼', 0.5: '½', 0.75: '¾' };

/** 0.25 -> "¼", 5 -> "5". */
export function formatBase(minutes) {
  return FRACTIONS[minutes] || String(minutes);
}

/** Reads "5", "0.25", "1/4", "¼", "1,5" into a number of minutes; NaN if it is not a number. */
export function parseNumber(text) {
  let s = String(text).trim().replace(',', '.');
  for (const [v, ch] of Object.entries(FRACTIONS)) s = s.replace(ch, ' ' + v);
  const frac = s.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (frac) return Number(frac[2]) ? Number(frac[1]) / Number(frac[2]) : NaN;
  return s.trim() === '' ? NaN : Number(s.trim().split(/\s+/).reduce((a, b) => a + Number(b), 0));
}

/** Label such as "5+3" or "¼+0". */
export function formatControl(baseMinutes, incSeconds) {
  return `${formatBase(baseMinutes)}+${incSeconds}`;
}

/** Builds a clock config from the chosen values; returns null when 0 + 0 is chosen (not allowed). */
export function clockConfig(baseMinutes, incSeconds) {
  if (baseMinutes === 0 && incSeconds === 0) return null;
  return { baseMs: baseMinutes * 60000, incMs: incSeconds * 1000 };
}

const opposite = (c) => (c === 'r' ? 'w' : 'r');

export class Clock {
  constructor(config, now = 0) {
    this.config = config;
    const start = config.baseMs > 0 ? config.baseMs : config.incMs;
    this.left = { r: start, w: start };
    this.moved = { r: false, w: false };
    this.running = null; // colour whose time is counting down, or null
    this.since = now;
    this.paused = false;
    this.stopped = false;
  }

  /** Milliseconds left for `color` at time `now`. */
  timeLeft(color, now) {
    const used = this.running === color && !this.paused && !this.stopped ? now - this.since : 0;
    return Math.max(0, this.left[color] - used);
  }

  /** The colour whose time has run out, or null. */
  flagged(now) {
    return this.running && this.timeLeft(this.running, now) <= 0 ? this.running : null;
  }

  /** `player` has just moved. */
  onMove(player, now) {
    if (this.stopped) return;
    if (this.running === player) {
      this.left[player] = Math.max(0, this.timeLeft(player, now)) + this.config.incMs;
    }
    this.moved[player] = true;
    this.running = this.moved.r && this.moved.w ? opposite(player) : null;
    this.since = now;
  }

  pause(now) {
    if (this.paused || this.stopped) return;
    if (this.running) this.left[this.running] = this.timeLeft(this.running, now);
    this.paused = true;
  }

  resume(now) {
    if (!this.paused) return;
    this.paused = false;
    this.since = now;
  }

  /** The game is over: freeze both clocks. */
  stop(now) {
    if (this.stopped) return;
    if (this.running) this.left[this.running] = this.timeLeft(this.running, now);
    this.stopped = true;
  }

  snapshot(now) {
    return { left: { r: this.timeLeft('r', now), w: this.timeLeft('w', now) }, moved: { ...this.moved }, running: this.running };
  }

  /** Puts the clock back to a snapshot (used by "take back"). Counting resumes from `now`. */
  restore(snap, now) {
    this.left = { ...snap.left };
    this.moved = { ...snap.moved };
    this.running = snap.running;
    this.since = now;
    this.stopped = false;
  }
}
