/**
 * GET /api/games/<id> (milestone 7): the replay of a finished game, for anyone who has the link. Pure (the game's
 * Durable Object is reached through the injected `record(id)`), so test/replay-route.test.js runs it under Node.
 *
 *   200 {status: 'finished', game: {config, timeControl, names, moves, result, endedAt}}
 *   200 {status: 'live'}                 the game is still running: the page connects to it as before
 *   404 {error: 'NO_SUCH_GAME'}          never created, deleted after its retention period, or not a game id
 *   405 {error: 'METHOD_NOT_ALLOWED'}    anything but GET or HEAD
 *
 * Only the fields above leave the server: never seat tokens, presence, connections or anything else stored with
 * the game (the record is rebuilt field by field here, so a field added to the room later cannot leak by accident).
 */
import { GAME_ID_PATTERN } from '../server/create.js';

export async function gameRecordResponse(method, id, record) {
  if (method !== 'GET' && method !== 'HEAD') return { status: 405, body: { error: 'METHOD_NOT_ALLOWED' } };
  if (typeof id !== 'string' || !GAME_ID_PATTERN.test(id)) return { status: 404, body: { error: 'NO_SUCH_GAME' } };
  const res = await record(id);
  if (!res || res.status === 'none') return { status: 404, body: { error: 'NO_SUCH_GAME' } };
  if (res.status === 'live') return { status: 200, body: { status: 'live' } };
  const g = res.game;
  const game = {
    config: {
      size: g.config.size,
      disks: g.config.disks,
      mode: g.config.mode,
      winPoints: g.config.winPoints,
      drawOnThreefold: g.config.drawOnThreefold,
      firstPlayer: g.config.firstPlayer,
    },
    timeControl: g.timeControl ? { baseMs: g.timeControl.baseMs, incMs: g.timeControl.incMs } : null,
    names: { r: g.names.r ?? null, w: g.names.w ?? null },
    moves: g.moves.slice(),
    result: { ...g.result },
    endedAt: g.endedAt ?? null,
  };
  return { status: 200, body: { status: 'finished', game } };
}
