/**
 * Milestone 9: the only place the Worker and its Durable Objects write logs (Cloudflare Workers Logs, see
 * wrangler.jsonc). One JSON line per event, with a fixed set of fields whose values are checked here, so a log line
 * can never contain a seat token, a player's name, a game id, game contents (moves, report texts) or an address.
 * test/logging.test.js checks that no other file calls console.*, and that anything else passed in is dropped.
 *
 *   logEvent('error', { where: 'worker.fetch', route: 'report', code: 'UNHANDLED', status: 500 })
 */
export const LOG_ROUTES = Object.freeze(['create', 'record', 'report', 'delete', 'admin-api', 'admin-page', 'puzzle-api', 'daily-api', 'leaderboard', 'rush-api', 'game-socket', 'lobby-socket', 'game-page', 'page', 'other']);

const FIELDS = {
  where: (v) => typeof v === 'string' && /^[a-z][a-zA-Z]{0,30}(\.[a-zA-Z]{1,30}){0,3}$/.test(v), // a code location
  route: (v) => LOG_ROUTES.includes(v),
  code: (v) => typeof v === 'string' && /^[A-Z][A-Z_]{1,40}$/.test(v), // an error code, no digits (unlike tokens)
  status: (v) => Number.isInteger(v) && v >= 100 && v <= 599,
  count: (v) => Number.isInteger(v) && v >= 0 && v < 1e9,
};

/** The fields that may be logged; everything else is dropped. */
export function logFields(fields) {
  const out = {};
  if (!fields || typeof fields !== 'object') return out;
  for (const [k, check] of Object.entries(FIELDS)) if (Object.prototype.hasOwnProperty.call(fields, k) && check(fields[k])) out[k] = fields[k];
  return out;
}

/** Writes one structured log line. level: 'error' | 'warn' | 'info'. */
export function logEvent(level, fields) {
  const lvl = level === 'error' || level === 'warn' ? level : 'info';
  const line = JSON.stringify({ level: lvl, ...logFields(fields) });
  if (lvl === 'error') console.error(line);
  else if (lvl === 'warn') console.warn(line);
  else console.log(line);
}
