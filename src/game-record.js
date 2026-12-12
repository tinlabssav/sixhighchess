/**
 * Game records (milestone 7): one finished or unfinished game as plain data, its text form (export and import, see
 * FORMAT.md) and its replay through the engine. Pure: no DOM, no clock, no network. Used by the page (replay of a
 * finished online game, export, import) and by the tests. The page puts every source file into one scope, so every
 * top-level name here starts with `gameRecord`, `GAME_RECORD`, `gameText` or `GAME_TEXT`.
 *
 * A record is
 *   { config: {mode, winPoints, size, firstPlayer, drawOnThreefold}, timeControl: {baseMs, incMs} | null,
 *     names: {r, w} (a name or null), moves: [notation, ...], result: {winner, reason} | null, date: 'YYYY-MM-DD' | null }
 * `result` null means the game had not ended. Nothing else is ever part of a record: no tokens, addresses or
 * connection data.
 */
import { newGame, applyMove, finish, normalizeConfig, IllegalMoveError } from './engine.js';
import { BASE_MINUTES, INCREMENT_SECONDS, formatBase, parseNumber } from './clock.js';
import { checkName } from './names.js';

/** Version of the text format written by exportGameText; parseGameText reads this version only (so far). */
export const GAME_TEXT_VERSION = 1;
/** Longest text accepted by parseGameText, in characters (a long Marathon game is under 20 000). */
export const GAME_TEXT_MAX_LENGTH = 100000;
/** Most moves accepted in an imported game. */
export const GAME_TEXT_MAX_MOVES = 3000;

/** Error codes of parseGameText / gameRecordReplay (each has a translated message, key 'imp.err.<code>'). */
export const GAME_TEXT_ERRORS = Object.freeze([
  'IMPORT_EMPTY', // nothing to read
  'IMPORT_TOO_BIG', // longer than GAME_TEXT_MAX_LENGTH, or more than GAME_TEXT_MAX_MOVES moves
  'IMPORT_NOT_A_GAME', // the first line is not "Turrifex game record"
  'IMPORT_VERSION', // a format version this page does not know (a newer page wrote it)
  'IMPORT_BAD_HEADER', // a header line is missing, repeated, unknown or has a value that is not allowed
  'IMPORT_BAD_MOVES', // the move list is not numbered lines of moves
  'IMPORT_ILLEGAL_MOVE', // a move is not legal (the error says which); nothing is loaded
  'IMPORT_RESULT', // the moves do not lead to the result in the header (a file cut off, or edited)
]);

/** Result reasons that come from the board (the engine decides them); the others are decided off the board. */
const GAME_RECORD_BOARD_REASONS = ['king', 'points', 'repetition'];
/** Off-board reasons: the winner they need (true: a colour, false: none) and the moves they need. */
const GAME_RECORD_OFF_BOARD = {
  timeout: { winner: true },
  resignation: { winner: true },
  left: { winner: true, started: true },
  abandoned: { winner: false, started: true },
  aborted: { winner: false, notStarted: true },
  notStarted: { winner: false, notStarted: true },
};

class GameRecordError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = 'GameRecordError';
    this.code = code;
    Object.assign(this, details);
  }
}

/** The five config fields a record keeps (disks follow from the size). */
function gameRecordConfig(config) {
  const c = normalizeConfig(config);
  return { mode: c.mode, winPoints: c.winPoints, size: c.size, firstPlayer: c.firstPlayer, drawOnThreefold: c.drawOnThreefold };
}

/** "YYYY-MM-DD" (UTC) of a time in ms, or null. */
export function gameRecordDate(ms) {
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Replays a record through the engine and checks that the moves lead to its result.
 * @returns {{states: object[], final: object}} every engine state from the start (states[0]) to the last move, and
 *          the final state: the last one, or the last one ended off the board (timeout, resignation, ...)
 * @throws {GameRecordError} IMPORT_ILLEGAL_MOVE (with `ply`, 1-based) or IMPORT_RESULT
 */
export function gameRecordReplay(record) {
  let s = newGame(record.config);
  const states = [s];
  record.moves.forEach((m, i) => {
    try {
      s = applyMove(s, m);
    } catch (e) {
      if (e instanceof IllegalMoveError) throw new GameRecordError('IMPORT_ILLEGAL_MOVE', { ply: i + 1, color: s.turn, engineCode: e.code });
      throw e;
    }
    states.push(s);
  });
  const r = record.result;
  if (s.result) {
    // the board ended the game: the record must say the same
    if (!r || r.reason !== s.result.reason || r.winner !== s.result.winner) throw new GameRecordError('IMPORT_RESULT');
    return { states, final: s };
  }
  if (!r) return { states, final: s };
  const rule = GAME_RECORD_OFF_BOARD[r.reason];
  // a board reason the moves do not reach: the move list was cut off
  if (!rule) throw new GameRecordError('IMPORT_RESULT');
  const plies = record.moves.length;
  const winnerOk = rule.winner ? r.winner === 'r' || r.winner === 'w' : r.winner === null;
  if (!winnerOk || (rule.started && plies < 2) || (rule.notStarted && plies >= 2)) throw new GameRecordError('IMPORT_RESULT');
  if (r.reason === 'timeout' && !record.timeControl) throw new GameRecordError('IMPORT_RESULT');
  return { states, final: finish(s, r.winner, r.reason) };
}

/**
 * Builds a record from the data the server sends for a finished game (GET /api/games/<id>) or from a session.
 * Only the listed fields are taken.
 */
/**
 * A player name in a record: a name allowed by the name rule (src/names.js), or (milestone 8) the computer's name as
 * the page writes it, "<name> (<level>)", where both parts follow the name rule, e.g. "Computer (Medium)".
 * Returns the cleaned name, or null when it is not allowed.
 */
export function recordName(text) {
  if (typeof text !== 'string') return null;
  const plain = checkName(text);
  if (plain.ok) return plain.name;
  const m = /^(.+?) ?\((.+)\)$/.exec(text.trim());
  if (!m) return null;
  const a = checkName(m[1]);
  const b = checkName(m[2]);
  return a.ok && b.ok ? `${a.name} (${b.name})` : null;
}

export function gameRecordFrom({ config, timeControl = null, names = null, moves, result = null, endedAt = null, date = null }) {
  const name = (n) => recordName(n);
  return {
    config: gameRecordConfig(config),
    timeControl: timeControl ? { baseMs: timeControl.baseMs, incMs: timeControl.incMs } : null,
    names: { r: name(names && names.r), w: name(names && names.w) },
    moves: moves.map((m) => (typeof m === 'string' ? m : m.notation)),
    result: result ? { winner: result.winner ?? null, reason: result.reason } : null,
    date: date || gameRecordDate(endedAt),
  };
}

/**
 * The record of what a session shows (LocalSession, RemoteSession or ReplaySession): its whole move list (after any
 * take-backs: the moves as they stand, not the history) and the game's result. `names` for online games and games
 * against the computer.
 */
export function gameRecordOfSession(session, { names = null, date = null } = {}) {
  const final = session.finalState;
  return gameRecordFrom({ config: session.config, timeControl: session.timeControl, names, moves: session.moves, result: final.result, date });
}

// ------------------------------------------------------------------------------------------------
// Text form (FORMAT.md)
// ------------------------------------------------------------------------------------------------

const GAME_TEXT_TITLE = 'Turrifex game record';
const GAME_TEXT_KEYS = ['format', 'mode', 'win points', 'board', 'first move', 'repetition draw', 'time control', 'red', 'white', 'result', 'reason', 'date'];
const GAME_TEXT_RESULTS = { 'red wins': 'r', 'white wins': 'w', draw: 'draw', 'no result': 'none', unfinished: 'unfinished' };

/** "5+3" (minutes + seconds), "¼+2" for a quarter of a minute; "none" for an untimed game. */
function gameTextControl(tc) {
  if (!tc) return 'none';
  return `${formatBase(tc.baseMs / 60000)}+${tc.incMs / 1000}`;
}

function gameTextResult(result) {
  if (!result) return 'unfinished';
  if (result.winner === 'r') return 'red wins';
  if (result.winner === 'w') return 'white wins';
  return result.reason === 'repetition' ? 'draw' : 'no result';
}

/** The move list as the page shows it: "1. +c3 +b2", two moves a line, numbered from 1. */
function gameTextMoves(moves) {
  const lines = [];
  for (let i = 0; i < moves.length; i += 2) lines.push(`${i / 2 + 1}. ${moves.slice(i, i + 2).join(' ')}`);
  return lines;
}

/**
 * The text form of a record (FORMAT.md): header lines, an empty line, the numbered moves. Only what the page shows:
 * settings, names, result, date and moves.
 */
export function exportGameText(record) {
  const c = record.config;
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const lines = [
    GAME_TEXT_TITLE,
    `Format: ${GAME_TEXT_VERSION}`,
    `Mode: ${c.mode === 'sixth' ? 'Marathon' : 'Classic'}`,
    `Win points: ${c.winPoints}`,
    `Board: ${c.size}x${c.size}`,
    `First move: ${c.firstPlayer === 'w' ? 'White' : 'Red'}`,
    `Repetition draw: ${c.drawOnThreefold ? 'yes' : 'no'}`,
    `Time control: ${gameTextControl(record.timeControl)}`,
    `Red: ${record.names && record.names.r ? record.names.r : '-'}`,
    `White: ${record.names && record.names.w ? record.names.w : '-'}`,
    `Result: ${cap(gameTextResult(record.result))}`,
    `Reason: ${record.result ? record.result.reason : '-'}`,
    `Date: ${record.date || '-'}`,
    '',
    ...gameTextMoves(record.moves),
  ];
  return lines.join('\n') + '\n';
}

/** A file name for a download: turrifex-2026-12-11-<id>.txt (the id only for online games). */
export function gameTextFileName(record, id = null) {
  return `turrifex-${record.date || 'game'}${id ? '-' + id : ''}.txt`;
}

const gameTextFail = (code, details) => ({ ok: false, code, ...details });

/** Reads one header value; returns undefined when it is not allowed. */
function gameTextValue(key, v) {
  switch (key) {
    case 'format':
      return /^\d{1,6}$/.test(v) ? Number(v) : undefined;
    case 'mode':
      return { classic: 'basic', marathon: 'sixth' }[v.toLowerCase()];
    case 'win points': {
      const n = /^\d{1,2}$/.test(v) ? Number(v) : NaN;
      return n >= 1 && n <= 12 ? n : undefined;
    }
    case 'board':
      return { '4x4': 4, '5x5': 5, 4: 4, 5: 5 }[v.toLowerCase()];
    case 'first move':
      return { red: 'r', white: 'w' }[v.toLowerCase()];
    case 'repetition draw':
      return { yes: true, no: false }[v.toLowerCase()];
    case 'time control': {
      if (v.toLowerCase() === 'none') return null;
      const m = /^([0-9¼½¾.,/]{1,6})\+(\d{1,3})$/.exec(v);
      if (!m) return undefined;
      const base = parseNumber(m[1]);
      const inc = Number(m[2]);
      if (!BASE_MINUTES.includes(base) || !INCREMENT_SECONDS.includes(inc) || base + inc === 0) return undefined;
      return { baseMs: base * 60000, incMs: inc * 1000 };
    }
    case 'red':
    case 'white': {
      if (v === '-') return null;
      const n = recordName(v);
      return n === null ? undefined : n;
    }
    case 'result':
      return GAME_TEXT_RESULTS[v.toLowerCase()];
    case 'reason':
      return v === '-' || GAME_RECORD_BOARD_REASONS.includes(v) || Object.prototype.hasOwnProperty.call(GAME_RECORD_OFF_BOARD, v) ? v : undefined;
    case 'date':
      return v === '-' ? null : /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) ? v : undefined;
    default:
      return undefined;
  }
}

/**
 * Reads exported text back (FORMAT.md) and replays it through the engine. Nothing in the text is trusted: every
 * header value must be one the page itself could have written, names must pass the name rule, and every move must be
 * legal where it is played.
 * @returns {{ok: true, record, states, final}} | {ok: false, code, ply?, color?, line?}
 *          code: one of GAME_TEXT_ERRORS; `ply` (1-based) and `color` for IMPORT_ILLEGAL_MOVE; `line` (1-based) where
 *          the text is wrong, when known
 */
export function parseGameText(text) {
  if (typeof text !== 'string') return gameTextFail('IMPORT_NOT_A_GAME');
  if (text.length > GAME_TEXT_MAX_LENGTH) return gameTextFail('IMPORT_TOO_BIG');
  const lines = text.replace(/^﻿/, '').split(/\r\n|\r|\n/).map((l) => l.trim());
  let i = 0;
  while (i < lines.length && lines[i] === '') i++;
  if (i === lines.length) return gameTextFail('IMPORT_EMPTY');
  if (lines[i].toLowerCase() !== GAME_TEXT_TITLE.toLowerCase()) return gameTextFail('IMPORT_NOT_A_GAME', { line: i + 1 });
  i++;
  // header: "Key: value" lines up to the first empty line
  const head = new Map();
  for (; i < lines.length && lines[i] !== ''; i++) {
    const m = /^([A-Za-z ]{1,20}):\s*(.*)$/.exec(lines[i]);
    const key = m ? m[1].trim().toLowerCase() : null;
    if (!m || !GAME_TEXT_KEYS.includes(key) || head.has(key)) return gameTextFail('IMPORT_BAD_HEADER', { line: i + 1 });
    if (key === 'format') {
      const v = gameTextValue(key, m[2]);
      if (v === undefined) return gameTextFail('IMPORT_BAD_HEADER', { line: i + 1 });
      if (v !== GAME_TEXT_VERSION) return gameTextFail('IMPORT_VERSION', { line: i + 1 });
    }
    head.set(key, { value: m[2], line: i + 1 });
  }
  if (!head.has('format')) return gameTextFail('IMPORT_BAD_HEADER');
  const values = {};
  for (const key of GAME_TEXT_KEYS) {
    const h = head.get(key);
    if (!h) return gameTextFail('IMPORT_BAD_HEADER'); // a missing line (also a file cut off in the header)
    const v = gameTextValue(key, h.value);
    if (v === undefined) return gameTextFail('IMPORT_BAD_HEADER', { line: h.line });
    values[key] = v;
  }
  // moves: "1. +c3 +b2" lines, numbered 1, 2, 3 ...; two moves a line, only the last line may have one
  const moves = [];
  let expect = 1;
  let short = false;
  for (; i < lines.length; i++) {
    if (lines[i] === '') continue;
    const m = /^(\d{1,5})\.\s+(\S{1,16})(?:\s+(\S{1,16}))?$/.exec(lines[i]);
    if (!m || Number(m[1]) !== expect || short) return gameTextFail('IMPORT_BAD_MOVES', { line: i + 1 });
    moves.push(m[2]);
    if (m[3]) moves.push(m[3]);
    else short = true;
    expect++;
    if (moves.length > GAME_TEXT_MAX_MOVES) return gameTextFail('IMPORT_TOO_BIG');
  }
  // result and reason must fit together; the replay below checks them against the moves
  const res = values.result;
  const reason = values.reason;
  let result = null;
  if (res === 'unfinished') {
    if (reason !== '-') return gameTextFail('IMPORT_BAD_HEADER', { line: head.get('reason').line });
  } else {
    if (reason === '-') return gameTextFail('IMPORT_BAD_HEADER', { line: head.get('reason').line });
    const winner = res === 'r' || res === 'w' ? res : null;
    // "Draw" is a repetition only; "No result" is a game ended without a winner in another way
    if ((res === 'draw') !== (reason === 'repetition') || (res === 'none' && winner)) {
      return gameTextFail('IMPORT_BAD_HEADER', { line: head.get('result').line });
    }
    result = { winner, reason };
  }
  const record = {
    config: { mode: values.mode, winPoints: values['win points'], size: values.board, firstPlayer: values['first move'], drawOnThreefold: values['repetition draw'] },
    timeControl: values['time control'],
    names: { r: values.red, w: values.white },
    moves,
    result,
    date: values.date,
  };
  try {
    const { states, final } = gameRecordReplay(record);
    // the moves as the engine writes them (the file may say "c3-b2" where the engine writes "c3-b2#")
    record.moves = states.slice(1).map((st) => st.last.notation);
    return { ok: true, record, states, final };
  } catch (e) {
    if (e instanceof GameRecordError) return gameTextFail(e.code, e.ply ? { ply: e.ply, color: e.color } : {});
    throw e;
  }
}
