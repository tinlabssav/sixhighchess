// Milestone 9: reports, the admin routes, takedown and deleting a finished game, through the real game objects
// (GameHost), the real lobby (LobbyHost) and the reports object (ReportsHost), with fake storage and a fake clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeCloud, FakeStorage } from './helpers/cloud.js';
import { ReportsHost } from '../worker/reports-host.js';
import { reportResponse, deleteResponse, adminResponse } from '../worker/moderation.js';
import { REPORT_LIMITS, REPORT_REASONS, REPORT_ERROR_CODES, DELETE_ERROR_CODES, parseReportRequest, cleanReportText } from '../server/reports.js';
import { ADMIN_FAILURES, constantTimeEqual, tokenMatches, bearerToken, adminConfigured } from '../server/admin-auth.js';
import { RETENTION } from '../src/retention.js';
import { gameRecordResponse } from '../worker/game-record-route.js';

const T = { a: 'AAAAAAAAAAAAAAAAAAAAAAAA', b: 'BBBBBBBBBBBBBBBBBBBBBBBB', c: 'CCCCCCCCCCCCCCCCCCCCCCCC', d: 'DDDDDDDDDDDDDDDDDDDDDDDD' };
const SECRET = 'a-long-admin-secret-for-tests-0123456789';
const ADDR = '0123456789abcdef0123456789abcdef';
const ADDR2 = 'fedcba9876543210fedcba9876543210';
const JSON_TYPE = 'application/json';

/** A link-only game between Anna (red, token a) and Béla (white, token b); finished by resignation if asked. */
async function game({ finish = false } = {}) {
  const cloud = makeCloud();
  const res = await cloud.post({ config: { mode: 'basic' }, timeControl: null, color: 'r', token: T.a }, 'home');
  const id = res.body.id;
  const a = await cloud.gameSocket(id, T.a, 'Anna');
  const b = await cloud.gameSocket(id, T.b, 'Béla');
  const obj = cloud.games.get(id);
  const send = (ws, msg) => obj.current.message(ws, JSON.stringify(msg), cloud.now);
  await send(a, { type: 'move', notation: '+a1', ply: 1 });
  await send(b, { type: 'move', notation: '+b1', ply: 2 });
  if (finish) await send(a, { type: 'resign' });
  const reportsStorage = new FakeStorage();
  let n = 0;
  const reports = new ReportsHost({ storage: reportsStorage, makeId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` });
  const deps = () => ({ playerStatus: (gid, token) => cloud.games.get(gid)?.current.playerStatus(token, cloud.now) ?? { status: 'none' }, reports, now: cloud.now });
  const report = (body, addr = ADDR, gid = id) =>
    reportResponse({ method: 'POST', gameId: gid, contentType: JSON_TYPE, text: JSON.stringify(body), addr }, deps());
  const admin = (method, path, { token = SECRET, body, addr = ADDR, secret = SECRET } = {}) =>
    adminResponse(
      { method, path, authorization: token === null ? null : `Bearer ${token}`, contentType: JSON_TYPE, text: body ? JSON.stringify(body) : '', addr },
      {
        secret,
        reports,
        takedown: async (gid) => (cloud.games.get(gid) ? cloud.games.get(gid).current.takedown(cloud.now) : false),
        removeFromLobby: (gid) => cloud.lobby.roomUpdate(gid, { open: false, hostConnected: false }, cloud.now),
        now: cloud.now,
      },
    );
  const del = (token, gid = id) =>
    deleteResponse({ method: 'POST', gameId: gid, contentType: JSON_TYPE, text: JSON.stringify({ token }) }, {
      deleteByPlayer: async (g, t) => (cloud.games.get(g) ? cloud.games.get(g).current.deleteByPlayer(t, cloud.now) : { ok: false, code: 'NO_SUCH_GAME' }),
    });
  const record = (gid = id) => gameRecordResponse('GET', gid, async (g) => (cloud.games.get(g) ? cloud.games.get(g).current.record(cloud.now) : { status: 'none' }));
  return { cloud, id, a, b, obj, send, reports, reportsStorage, report, admin, del, record };
}

const storedText = (storage) => JSON.stringify([...storage.data.entries()]);

// ---------- the request rules --------------------------------------------------------------------

test('report requests: reason codes, optional text up to 500 characters, cleaned', () => {
  assert.deepEqual(REPORT_REASONS, ['offensiveName', 'abuse', 'cheating', 'other']);
  assert.equal(parseReportRequest({ token: T.a, reason: 'abuse' }).ok, true);
  assert.equal(parseReportRequest({ token: T.a, reason: 'abuse', text: '' }).text, '');
  assert.equal(parseReportRequest({ token: T.a, reason: 'spam' }).code, 'BAD_REASON');
  assert.equal(parseReportRequest({ token: 'short', reason: 'abuse' }).code, 'BAD_TOKEN');
  assert.equal(parseReportRequest({ token: T.a, reason: 'abuse', text: 5 }).code, 'BAD_REQUEST');
  assert.equal(parseReportRequest({ token: T.a, reason: 'abuse', extra: 1 }).code, 'BAD_REQUEST');
  assert.equal(parseReportRequest({ token: T.a, reason: 'other', text: 'é'.repeat(500) }).ok, true);
  assert.equal(parseReportRequest({ token: T.a, reason: 'other', text: 'é'.repeat(501) }).code, 'TEXT_TOO_LONG');
  assert.equal(parseReportRequest({ token: T.a, reason: 'other', text: '😀'.repeat(500) }).ok, true); // characters, not UTF-16 units
  assert.equal(cleanReportText('  hi‮there\u0007\r\nok  '), 'hithere\nok');
});

// ---------- reports through the objects ----------------------------------------------------------

test('a player can report the game once; the report keeps no token, address or name', async () => {
  const g = await game();
  const res = await g.report({ token: T.a, reason: 'abuse', text: 'Rude <b>words</b> in the name' });
  assert.deepEqual(res, { status: 200, body: { ok: true } });
  assert.deepEqual((await g.report({ token: T.a, reason: 'cheating' })).body, { error: 'ALREADY_REPORTED' });
  assert.equal((await g.report({ token: T.a, reason: 'cheating' })).status, 409);
  // the other player may report too, once
  assert.equal((await g.report({ token: T.b, reason: 'offensiveName' })).status, 200);
  const list = await g.reports.list();
  assert.equal(list.length, 2);
  assert.deepEqual(Object.keys(list[0]).sort(), ['at', 'gameId', 'handled', 'id', 'reason', 'text']);
  assert.equal(list[1].text, 'Rude <b>words</b> in the name'); // kept as text; the admin page shows it as text only
  const stored = storedText(g.reportsStorage);
  // (the address hash ADDR is kept an hour for the rate limit: see the retention test)
  for (const secret of [T.a, T.b, 'Anna', 'Béla', 'home']) assert.ok(!stored.includes(secret), `${secret} is stored`);
});

test('only a player of the game may report it; unknown games and bad requests are refused', async () => {
  const g = await game();
  const spectator = await g.cloud.gameSocket(g.id, T.c, 'Cili');
  assert.ok(spectator);
  assert.deepEqual(await g.report({ token: T.c, reason: 'abuse' }), { status: 403, body: { error: 'NOT_A_PLAYER' } });
  assert.deepEqual(await g.report({ token: T.d, reason: 'abuse' }), { status: 403, body: { error: 'NOT_A_PLAYER' } });
  assert.equal((await g.report({ token: T.a, reason: 'abuse' }, ADDR, 'nosuchgame2x')).status, 404);
  assert.equal((await g.report({ token: T.a, reason: 'abuse' }, ADDR, 'bad id')).body.error, 'NO_SUCH_GAME');
  assert.equal((await g.report({ token: T.a, reason: 'nope' })).body.error, 'BAD_REASON');
  assert.equal((await g.report({ token: T.a, reason: 'other', text: 'x'.repeat(501) })).body.error, 'TEXT_TOO_LONG');
  const notJson = await reportResponse({ method: 'POST', gameId: g.id, contentType: 'text/plain', text: '{}', addr: ADDR }, { reports: g.reports, playerStatus: async () => ({ status: 'player' }), now: 0 });
  assert.equal(notJson.body.error, 'BAD_REQUEST');
  const get = await reportResponse({ method: 'GET', gameId: g.id, contentType: JSON_TYPE, text: '', addr: ADDR }, { reports: g.reports, playerStatus: async () => ({ status: 'player' }), now: 0 });
  assert.equal(get.status, 405);
  assert.equal((await g.reports.list()).length, 0);
  for (const code of ['BAD_REASON', 'TEXT_TOO_LONG', 'NOT_A_PLAYER', 'ALREADY_REPORTED', 'TOO_MANY_REPORTS']) assert.ok(REPORT_ERROR_CODES.includes(code));
});

test('report rate limits: per address an hour, and for everyone together', async () => {
  const storage = new FakeStorage();
  const limits = { ...REPORT_LIMITS, perAddress: { max: 3, windowMs: 3600000 }, global: { max: 5, windowMs: 3600000 } };
  let n = 0;
  const host = new ReportsHost({ storage, limits, makeId: () => `id-${++n}` });
  const add = (i, addr, now = 1000) => host.add({ gameId: `game${String(i).padStart(8, '0')}`, token: T.a, reason: 'other', text: '', addr }, now);
  for (let i = 0; i < 3; i++) assert.equal((await add(i, ADDR)).ok, true);
  assert.deepEqual(await add(3, ADDR), { ok: false, code: 'TOO_MANY_REPORTS' });
  assert.equal((await add(4, ADDR2)).ok, true);
  assert.equal((await add(5, ADDR2)).ok, true);
  assert.deepEqual(await add(6, 'ffffffffffffffffffffffffffffffff'), { ok: false, code: 'TOO_MANY_REPORTS' }); // 5 an hour in all
  assert.equal((await add(7, ADDR, 1000 + 3600000)).ok, true); // an hour later
  // the store has a ceiling too
  const full = new ReportsHost({ storage: new FakeStorage(), limits: { ...REPORT_LIMITS, maxStored: 2 }, makeId: () => `id-${++n}` });
  for (const gameId of ['gameXXXXXXX1', 'gameXXXXXXX2']) assert.equal((await full.add({ gameId, token: T.a, reason: 'other', text: '', addr: ADDR }, 1)).ok, true);
  assert.equal((await full.add({ gameId: 'gameZZZZZZZZ', token: T.a, reason: 'other', text: '', addr: ADDR2 }, 1)).code, 'TOO_MANY_REPORTS');
});

test('reports are deleted 90 days after they were made, with their dedup entries and counts (fake time)', async () => {
  const storage = new FakeStorage();
  const host = new ReportsHost({ storage, makeId: () => crypto.randomUUID() });
  const t0 = 5000;
  await host.add({ gameId: 'gameaaaaaaaa', token: T.a, reason: 'abuse', text: 'one', addr: ADDR }, t0);
  assert.equal(storage.alarm, t0 + 3600000);
  await host.cleanup(t0 + 3600000); // an hour later: the address counts go, the report stays
  assert.equal([...storage.data.keys()].filter((k) => k.startsWith('a:') || k === 'global').length, 0);
  assert.equal((await host.list()).length, 1);
  await host.add({ gameId: 'gamebbbbbbbb', token: T.a, reason: 'abuse', text: 'two', addr: ADDR }, t0 + 10 * 86400000);
  await host.cleanup(t0 + 10 * 86400000 + 3600000);
  assert.equal((await host.list()).length, 2);
  await host.cleanup(t0 + RETENTION.reportMs - 1);
  assert.equal((await host.list()).length, 2);
  await host.cleanup(t0 + RETENTION.reportMs);
  assert.deepEqual((await host.list()).map((r) => r.text), ['two']);
  // the first game may be reported again (its dedup entry went with it); the salt stays while entries are left
  assert.ok(storage.data.has('salt'));
  await host.cleanup(t0 + 10 * 86400000 + RETENTION.reportMs);
  assert.equal((await host.list()).length, 0);
  assert.equal(storage.data.size, 0, 'nothing is left, not even the salt');
  assert.equal(RETENTION.reportMs, 90 * 86400000);
});

// ---------- admin ---------------------------------------------------------------------------------

test('admin: without ADMIN_TOKEN every admin route is 404; a short token counts as not set', async () => {
  const g = await game();
  for (const secret of [null, '', 'short']) {
    const res = await g.admin('GET', '/api/admin/reports', { secret });
    assert.equal(res.status, 404);
  }
  assert.equal(adminConfigured(SECRET), true);
  // the Worker also answers 404 for the page itself when no token is set
  const src = fs.readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
  assert.match(src, /if \(!adminConfigured\(env\.ADMIN_TOKEN\)\) return new Response\('Not found', \{ status: 404 \}\)/);
  assert.match(src, /if \(!adminConfigured\(env\.ADMIN_TOKEN\)\) return json\(\{ error: 'NOT_FOUND' \}, 404\)/);
});

test('admin: the right token works, a wrong one is 401, and repeated failures lock the client out (429)', async () => {
  const g = await game();
  await g.report({ token: T.a, reason: 'abuse', text: 'one' });
  g.cloud.advance(1000);
  await g.report({ token: T.b, reason: 'cheating' });
  const ok = await g.admin('GET', '/api/admin/reports');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.reports.map((r) => r.reason), ['cheating', 'abuse']); // newest first
  assert.equal((await g.admin('GET', '/api/admin/check')).status, 200);
  assert.equal((await g.admin('GET', '/api/admin/reports', { token: null })).status, 401);
  for (let i = 2; i < ADMIN_FAILURES.max; i++) assert.equal((await g.admin('GET', '/api/admin/reports', { token: 'wrong' })).status, 401);
  assert.equal((await g.admin('GET', '/api/admin/reports', { token: 'wrong' })).status, 401); // the last one counted
  const locked = await g.admin('GET', '/api/admin/reports'); // even the right token, from that client
  assert.equal(locked.status, 429);
  assert.ok(locked.retryAfterMs > 0);
  assert.equal((await g.admin('GET', '/api/admin/reports', { addr: ADDR2 })).status, 200); // another client is not locked
  g.cloud.advance(ADMIN_FAILURES.windowMs);
  assert.equal((await g.admin('GET', '/api/admin/reports')).status, 200);
  // no token or address in what the reports object stores for this
  const stored = storedText(g.reportsStorage);
  assert.ok(!stored.includes(SECRET) && !stored.includes('wrong'));
});

test('admin: tokens are compared in constant time (hashed, no early exit)', async () => {
  assert.equal(await tokenMatches(SECRET, SECRET), true);
  assert.equal(await tokenMatches(SECRET + 'x', SECRET), false);
  assert.equal(await tokenMatches(SECRET.slice(0, -1), SECRET), false);
  assert.equal(await tokenMatches(null, SECRET), false);
  assert.equal(await tokenMatches(SECRET, undefined), false);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])), true);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])), false);
  assert.equal(bearerToken(`Bearer ${SECRET}`), SECRET);
  assert.equal(bearerToken(SECRET), null);
  const src = fs.readFileSync(new URL('../server/admin-auth.js', import.meta.url), 'utf8');
  const fn = /export async function tokenMatches[\s\S]*?\n}/.exec(src)[0];
  assert.match(fn, /constantTimeEqual\(await sha256\(given\), await sha256\(secret\)\)/);
  assert.doesNotMatch(fn, /given\s*[!=]==?\s*secret|secret\s*[!=]==?\s*given|indexOf|startsWith|localeCompare/); // never a plain comparison
  const cte = /export function constantTimeEqual[\s\S]*?\n}/.exec(src)[0];
  assert.doesNotMatch(cte, /return false;\s*\n\s*}\s*\n\s*return/); // no early return inside the loop
  assert.match(cte, /diff \|= a\[i\] \^ b\[i\]/);
});

test('admin: mark a report handled, and take a game down (record gone, sockets told, lobby entry removed)', async () => {
  const g = await game();
  await g.report({ token: T.a, reason: 'abuse' });
  const [r] = (await g.admin('GET', '/api/admin/reports')).body.reports;
  assert.equal((await g.admin('POST', `/api/admin/reports/${r.id}/handled`, { body: { handled: true } })).status, 200);
  assert.equal((await g.admin('GET', '/api/admin/reports')).body.reports[0].handled, true);
  assert.equal((await g.admin('POST', `/api/admin/reports/00000000-0000-4000-8000-999999999999/handled`)).status, 404);
  // take the game down while both players are connected
  const res = await g.admin('POST', `/api/admin/games/${g.id}/takedown`);
  assert.deepEqual(res.body, { ok: true, existed: true });
  assert.equal(g.a.closed.code, 4004);
  assert.equal(g.b.closed.code, 4004);
  assert.equal(g.obj.storage.data.size, 0);
  assert.equal(g.obj.storage.alarm, null);
  assert.equal((await g.record()).status, 404); // the link says the game no longer exists
  const late = await g.cloud.gameSocket(g.id, T.a, 'Anna');
  assert.equal(late.closed.code, 4004);
  assert.deepEqual(late.errors(), ['NO_SUCH_GAME']);
  // the reports about it stay (the admin decides about them)
  assert.equal((await g.reports.list()).length, 1);
  assert.equal((await g.admin('POST', '/api/admin/games/bad id/takedown')).status, 404);
  assert.equal((await g.admin('GET', `/api/admin/games/${g.id}/takedown`)).status, 405);
});

test('admin takedown of a listed public game removes it from the lobby', async () => {
  const cloud = makeCloud();
  const watcher = await cloud.lobbySocket('w', T.d);
  const res = await cloud.createPublic(T.a, 'LOBBYTOKENAAAAAAAAAAAAA1', 'home');
  const id = res.body.id;
  await cloud.gameSocket(id, T.a, 'Anna');
  assert.equal(watcher.games().length, 1);
  const reports = new ReportsHost({ storage: new FakeStorage() });
  const out = await adminResponse(
    { method: 'POST', path: `/api/admin/games/${id}/takedown`, authorization: `Bearer ${SECRET}`, contentType: JSON_TYPE, text: '', addr: ADDR },
    {
      secret: SECRET,
      reports,
      takedown: (gid) => cloud.games.get(gid).current.takedown(cloud.now),
      removeFromLobby: (gid) => cloud.lobby.roomUpdate(gid, { open: false, hostConnected: false }, cloud.now),
      now: cloud.now,
    },
  );
  assert.equal(out.status, 200);
  assert.equal(watcher.games().length, 0);
  assert.equal(cloud.games.get(id).storage.data.size, 0);
});

// ---------- players delete a finished game ----------------------------------------------------------

test('a player deletes a finished game: gone for everyone; others and running games are refused', async () => {
  const running = await game();
  assert.deepEqual(await running.del(T.a), { status: 409, body: { error: 'GAME_NOT_FINISHED' } });
  const g = await game({ finish: true });
  assert.equal((await g.record()).status, 200);
  assert.deepEqual(await g.del(T.c), { status: 403, body: { error: 'NOT_A_PLAYER' } });
  assert.deepEqual(await g.del('short'), { status: 400, body: { error: 'BAD_TOKEN' } });
  assert.deepEqual(await g.del(T.b), { status: 200, body: { ok: true } }); // either player may
  assert.equal(g.obj.storage.data.size, 0);
  assert.equal(g.a.closed.code, 4004);
  assert.equal((await g.record()).status, 404);
  assert.deepEqual(await g.del(T.a), { status: 404, body: { error: 'NO_SUCH_GAME' } });
  for (const code of ['NOT_A_PLAYER', 'GAME_NOT_FINISHED', 'NO_SUCH_GAME']) assert.ok(DELETE_ERROR_CODES.includes(code));
});

test('PROTOCOL.md describes the report, delete and admin routes and every code', () => {
  const doc = fs.readFileSync(new URL('../PROTOCOL.md', import.meta.url), 'utf8');
  for (const s of ['/api/games/<id>/report', '/api/games/<id>/delete', '/api/admin/reports', '/api/admin/games/<id>/takedown', 'TOO_MANY_ATTEMPTS', 'UNAUTHORIZED', ...REPORT_REASONS, ...REPORT_ERROR_CODES, ...DELETE_ERROR_CODES]) {
    assert.ok(doc.includes(s), `PROTOCOL.md does not mention ${s}`);
  }
});
