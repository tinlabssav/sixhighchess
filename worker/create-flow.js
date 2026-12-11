/**
 * The steps of POST /api/games after the body is read and checked (worker/index.js), with the other objects passed
 * in, so test/lobby-host.test.js can run them with fakes.
 *
 *   addr        the keyed hash of the client's address (CreateLimiter.hash): never the address itself
 *   limiter     { checkKey(addr) => {ok, retryAfterMs} }        the hourly creation limit
 *   lobby       { seekRefusal(owner, addr), openSeek(seek) }     public games only
 *   create      async (options) => id | null                    a new GameRoomDO under a fresh id
 *   cancelOpen  async (id)                                      aborts a game that could not be listed
 * @returns {{status, body, retryAfterMs?}}
 */
export async function createGameFlow(parsed, addr, { limiter, lobby, create, cancelOpen }) {
  // a public game: the lobby's limits first (1 open game per browser, 3 per address, not while in Play now)
  if (parsed.lobby) {
    const refusal = await lobby.seekRefusal(parsed.lobby.owner, addr);
    if (refusal) return { status: 409, body: { error: refusal } };
  }
  // at most 20 games an hour per client address
  const limit = await limiter.checkKey(addr);
  if (!limit.ok) return { status: 429, body: { error: 'TOO_MANY_GAMES' }, retryAfterMs: limit.retryAfterMs };
  const id = await create(parsed.options);
  if (!id) return { status: 503, body: { error: 'TRY_AGAIN' } };
  if (parsed.lobby) {
    const { owner, name, color } = parsed.lobby;
    const { config, timeControl } = parsed.options;
    const seek = await lobby.openSeek({ gameId: id, owner, addr, name, config, timeControl, color });
    if (!seek.ok) {
      // another request from this browser got in first: this game is not listed and nobody will open it
      await cancelOpen(id);
      return { status: 409, body: { error: seek.code } };
    }
  }
  return { status: 201, body: { id } };
}
