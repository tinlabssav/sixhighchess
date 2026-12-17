// Storage of bot games (calibration, scans, bot:games): one JSON line per game, gzip-compressed, one file per run in
// data/selfplay/. See DATA.md for the format. Not part of the page or the server.
//
// A file is a series of gzip members, each holding a batch of complete lines: a batch is appended as soon as it is
// full (and at the end of the run), so a run that is stopped loses at most the games of one unwritten batch, and every
// member that was written stays readable. `gunzip` and zlib read such files as one stream.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { newGame, applyMove, legalMoves } from '../src/engine.js';
import { gameRecordFrom, exportGameText, parseGameText } from '../src/game-record.js';

/** Version of the line format (DATA.md). A reader refuses versions it does not know. */
export const STORE_VERSION = 1;
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.join(ROOT, 'data', 'selfplay');

/** A short, stable hash of a weight set (12 hex digits of SHA-256 over its JSON with sorted keys). */
export function weightsHash(weights) {
  const sorted = Object.fromEntries(Object.keys(weights).sort().map((k) => [k, weights[k]]));
  return crypto.createHash('sha256').update(JSON.stringify(sorted)).digest('hex').slice(0, 12);
}

/** The engine version: the git commit, with "+dirty" when src/ has uncommitted changes. */
export function engineVersion() {
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain', '--', 'src'], { cwd: ROOT, encoding: 'utf8' }).trim();
    return dirty ? `${head}+dirty` : head;
  } catch {
    return 'unknown';
  }
}

/** A run name: the given label plus the date and time (UTC), safe as a file name. */
export function runName(label) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  return `${stamp}-${String(label).replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 60)}`;
}

/**
 * The stored line of one game.
 * game: {mode, moves (notation), winner ('r'|'w'|null), reason, plies, stuck?, seed, opening: {plies, seed}}
 * players: {r: player, w: player}; player: {name, weights (a full set), level?, depth?, nodes?, timeMs?, noise, temperature}
 */
export function gameLine({ run, index, game, players, engine, date = new Date().toISOString().slice(0, 10), extra = {} }) {
  const ended = game.reason === 'king' || game.reason === 'points' || game.reason === 'repetition';
  const record = gameRecordFrom({
    config: { mode: game.mode, winPoints: game.winPoints ?? 6 },
    moves: game.moves,
    result: ended ? { winner: game.winner, reason: game.reason } : null,
    date,
  });
  const weights = {};
  const side = (p) => {
    const hash = weightsHash(p.weights);
    weights[hash] = p.weights;
    const out = { name: p.name, weights: hash };
    if (p.level) out.level = p.level;
    if (p.depth) out.depth = p.depth;
    if (p.nodes) out.nodes = p.nodes;
    if (p.timeMs) out.timeMs = p.timeMs; // real time per move (bot:ladder only; not repeatable)
    out.noise = p.noise ?? 0;
    out.temperature = p.temperature ?? 0;
    return out;
  };
  const result = ended ? (game.winner === 'r' || game.winner === 'w' ? game.winner : 'draw') : game.reason; // 'no-moves' | 'limit'
  return {
    v: STORE_VERSION,
    id: `${run}/${index}`,
    date,
    engine,
    mode: game.mode,
    result,
    reason: game.reason,
    plies: game.plies,
    red: side(players.r),
    white: side(players.w),
    weights,
    seed: game.seed,
    opening: game.opening,
    ...(game.stuck ? { stuck: game.stuck } : {}),
    ...extra,
    record: exportGameText(record),
  };
}

/** Appends games to data/selfplay/<run>.jsonl.gz in gzip members of `batch` lines. */
export class GameStore {
  constructor(run, { dir = DATA_DIR, batch = 50 } = {}) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, `${run}.jsonl.gz`);
    this.batch = batch;
    this.pending = [];
    this.count = 0;
    this.bytes = 0;
  }

  add(line) {
    this.pending.push(JSON.stringify(line));
    this.count++;
    if (this.pending.length >= this.batch) this.flush();
  }

  flush() {
    if (!this.pending.length) return;
    const gz = zlib.gzipSync(this.pending.join('\n') + '\n', { level: 9 });
    fs.appendFileSync(this.file, gz);
    this.bytes += gz.length;
    this.pending = [];
  }

  close() {
    this.flush();
    return { file: this.file, games: this.count, bytes: this.bytes };
  }
}

/** Every line of a stored file (a truncated last member is skipped with a warning). */
export function readStore(file) {
  const buf = fs.readFileSync(file);
  let text;
  try {
    text = zlib.gunzipSync(buf).toString('utf8');
  } catch {
    // a run stopped while writing: keep the complete lines that can be read
    text = zlib.gunzipSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('utf8');
    text = text.slice(0, text.lastIndexOf('\n') + 1);
    process.stderr.write(`warning: ${file} ends in an incomplete batch; read the complete games only\n`);
  }
  return text.split('\n').filter(Boolean).map((l) => {
    const o = JSON.parse(l);
    if (o.v !== STORE_VERSION) throw new Error(`unknown stored-game version ${o.v}`);
    return o;
  });
}

/** All stored files (data/selfplay/*.jsonl.gz, sorted by name). */
export function storeFiles(dir = DATA_DIR) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl.gz')).sort().map((f) => path.join(dir, f));
}

/**
 * Replays a stored game through the engine and checks it: the record must parse (FORMAT.md), every move must be legal,
 * and the final state must give the stored result. For 'no-moves' the side to move must have no legal move; for
 * 'limit' the game must not have ended. Returns the engine states from the start; throws on any mismatch.
 */
export function verifyStoredGame(line) {
  const parsed = parseGameText(line.record);
  if (!parsed.ok) throw new Error(`${line.id}: the record does not read back (${parsed.code}${parsed.ply ? ` at ply ${parsed.ply}` : ''})`);
  const { record, states, final } = parsed;
  if (record.config.mode !== line.mode) throw new Error(`${line.id}: mode differs`);
  if (record.moves.length !== line.plies) throw new Error(`${line.id}: ${record.moves.length} moves, stored ${line.plies}`);
  if (line.result === 'no-moves' || line.result === 'limit') {
    if (final.result) throw new Error(`${line.id}: the game ended on the board, stored ${line.result}`);
    if (line.result === 'no-moves' && legalMoves(final).length !== 0) throw new Error(`${line.id}: stored no-moves, but moves exist`);
  } else {
    const winner = final.result ? final.result.winner ?? null : undefined;
    const expected = line.result === 'draw' ? null : line.result;
    if (!final.result || winner !== expected || final.result.reason !== line.reason) throw new Error(`${line.id}: result differs`);
  }
  for (const side of [line.red, line.white]) {
    if (weightsHash(line.weights[side.weights]) !== side.weights) throw new Error(`${line.id}: weight hash differs`);
  }
  return states;
}


/** The engine state after each move of a stored game (from the record, without checks). */
export function storedStates(line) {
  const { record } = parseGameText(line.record);
  let s = newGame(record.config);
  const out = [s];
  for (const m of record.moves) out.push((s = applyMove(s, m)));
  return out;
}
