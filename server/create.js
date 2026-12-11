/**
 * Creating an online game: checking the request and making the game id. Pure: randomness is passed in
 * (the Worker uses crypto.getRandomValues), so this is tested under plain Node.
 */
import { BASE_MINUTES, INCREMENT_SECONDS } from '../src/clock.js';
import { TOKEN_PATTERN } from '../src/protocol.js';
import { checkName } from '../src/names.js';

/** 32 letters and digits without look-alikes (no 0, 1, l, o), so byte & 31 picks one without bias. */
export const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
export const ID_LENGTH = 12; // 60 random bits
export const GAME_ID_PATTERN = /^[a-km-np-z2-9]{12}$/;

/** Game id from ID_LENGTH random bytes. */
export function makeGameId(bytes) {
  if (!bytes || bytes.length < ID_LENGTH) throw new RangeError(`Need ${ID_LENGTH} random bytes.`);
  let id = '';
  for (let i = 0; i < ID_LENGTH; i++) id += ID_ALPHABET[bytes[i] & 31];
  return id;
}

/** Largest accepted request body, in characters. */
export const MAX_CREATE_LENGTH = 1024;

const ALLOWED_BASE_MS = new Set(BASE_MINUTES.map((m) => m * 60000));
const ALLOWED_INC_MS = new Set(INCREMENT_SECONDS.map((s) => s * 1000));
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (o, keys) => Object.keys(o).every((k) => keys.includes(k));

/**
 * Checks a create request: { config: {mode, winPoints, size, drawOnThreefold}, timeControl: {baseMs, incMs} | null,
 * color: 'r' | 'w' | 'random', token, public?, lobbyToken?, name? }. Red always moves first online (firstPlayer 'r');
 * the colour choice decides who that is. Values must be ones the game offers (the time lists in clock.js, 1-12 points,
 * 4 or 5 squares).
 * Milestone 6: `public: true` lists the game in the lobby. It then needs `lobbyToken` (the browser's lobby token, for
 * the per-browser limit and to mark the game as the creator's own) and `name` (the creator's name, shown in the list
 * and fixed for the creator's seat). Without `public` (or with false) the game is link-only, as before.
 * @param body        parsed JSON
 * @param randomByte  a random number 0-255, used when color is 'random'
 * @returns {{ok:true, options:{config, timeControl, hostColor, hostToken, listed?, names?}, lobby: null | {owner, name, color}}
 *          | {ok:false, code:'BAD_REQUEST'}}
 */
export function parseCreateRequest(body, randomByte) {
  const bad = { ok: false, code: 'BAD_REQUEST' };
  if (!isPlainObject(body) || !onlyKeys(body, ['config', 'timeControl', 'color', 'token', 'public', 'lobbyToken', 'name'])) return bad;
  const { config, timeControl, color, token } = body;
  if (!isPlainObject(config) || !onlyKeys(config, ['mode', 'winPoints', 'size', 'drawOnThreefold'])) return bad;
  const { mode, winPoints = 6, size = 5, drawOnThreefold = true } = config;
  if (mode !== 'basic' && mode !== 'sixth') return bad;
  if (!Number.isInteger(winPoints) || winPoints < 1 || winPoints > 12) return bad;
  if (size !== 4 && size !== 5) return bad;
  if (typeof drawOnThreefold !== 'boolean') return bad;
  let tc = null;
  if (timeControl !== null && timeControl !== undefined) {
    if (!isPlainObject(timeControl) || !onlyKeys(timeControl, ['baseMs', 'incMs'])) return bad;
    const { baseMs, incMs } = timeControl;
    if (!ALLOWED_BASE_MS.has(baseMs) || !ALLOWED_INC_MS.has(incMs) || baseMs + incMs === 0) return bad;
    tc = { baseMs, incMs };
  }
  if (color !== 'r' && color !== 'w' && color !== 'random') return bad;
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return bad;
  if (body.public !== undefined && typeof body.public !== 'boolean') return bad;
  const listed = body.public === true;
  let lobby = null;
  if (listed) {
    const name = checkName(body.name);
    if (typeof body.lobbyToken !== 'string' || !TOKEN_PATTERN.test(body.lobbyToken) || body.lobbyToken === token || !name.ok) return bad;
    lobby = { owner: body.lobbyToken, name: name.name, color };
  } else if (body.lobbyToken !== undefined || body.name !== undefined) return bad;
  const hostColor = color === 'random' ? (randomByte & 1 ? 'w' : 'r') : color;
  const options = { config: { mode, winPoints, size, drawOnThreefold, firstPlayer: 'r' }, timeControl: tc, hostColor, hostToken: token };
  if (listed) {
    options.listed = true;
    options.names = { r: null, w: null, [hostColor]: lobby.name };
  }
  return { ok: true, options, lobby };
}
