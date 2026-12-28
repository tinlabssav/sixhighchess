// Milestone 14: the page side of puzzle results and the leaderboard. Requests to /api/puzzles/* and /api/leaderboard,
// and the two views that show other players' names: the "who else solved it" box after a puzzle is finished and the
// leaderboard window. Names come from other people: they are put in with textContent only, never as HTML
// (test/names-page.test.js checks this file). Every top-level name starts with puzzleSocial / PUZZLE_SOCIAL, because
// the page puts every source file into one scope. Nothing here runs in the offline single file (no server).
import { t } from './i18n.js';

/** POSTs JSON to one of the puzzle routes: {status, data}; status 0 when the server could not be reached. options: more for fetch. */
export async function puzzleSocialPost(path, body, options = {}) {
  try {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), cache: 'no-store', ...options });
    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      data = null;
    }
    return { status: res.status, data };
  } catch (e) {
    return { status: 0, data: null };
  }
}

function puzzleSocialEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = String(text);
  return el;
}

/**
 * A "Report" link for one shown name; `report()` resolves to true when the report went through (or was already sent).
 * `done`: this browser already reported the name (shown as "Reported").
 */
function puzzleSocialReportButton(report, done = false) {
  const b = puzzleSocialEl('button', 'linkbtn quiet pzreport', t(done ? 'ps.reported' : 'ps.report'));
  b.type = 'button';
  b.disabled = done;
  b.addEventListener('click', async () => {
    b.disabled = true;
    const done = await report();
    b.textContent = t(done ? 'ps.reported' : 'ps.reportFailed');
    b.disabled = done;
  });
  return b;
}

/**
 * The box shown after finishing a puzzle (solved or solution shown), from the server's stats:
 * "You and N others solved this puzzle", the most recent solvers by name (only those who show their name), the share
 * solved without hints, and how many gave up (a number only, never names).
 * opts: { report(entry) -> Promise<boolean>, reported(entry) -> boolean, openLeaderboard() }
 */
export function puzzleSocialRenderStats(container, stats, opts) {
  container.replaceChildren();
  if (!stats) return;
  const iSolved = stats.me && stats.me.outcome === 'solved';
  const head = iSolved
    ? (stats.solvedOthers > 0 ? t('ps.youAndOthers', { n: stats.solvedOthers }) : t('ps.firstSolver'))
    : t('ps.othersSolved', { n: stats.solvedOthers });
  container.appendChild(puzzleSocialEl('p', 'pzstathead', head));
  if (stats.names && stats.names.length) {
    const p = puzzleSocialEl('p', 'pznames small');
    p.appendChild(puzzleSocialEl('span', 'muted', t('ps.alsoSolved') + ' '));
    stats.names.forEach((n, i) => {
      const item = puzzleSocialEl('span', 'pzname');
      item.appendChild(puzzleSocialEl('bdi', 'pname', n.name));
      item.appendChild(puzzleSocialReportButton(() => opts.report(n.entry), opts.reported(n.entry)));
      p.appendChild(item);
      if (i < stats.names.length - 1 || stats.more > 0) p.appendChild(document.createTextNode(', '));
    });
    if (stats.more > 0) p.appendChild(document.createTextNode(t('ps.andMore', { n: stats.more })));
    container.appendChild(p);
  }
  if (stats.solved > 0) container.appendChild(puzzleSocialEl('p', 'small muted', t('ps.cleanShare', { pct: Math.round(stats.cleanShare * 100) })));
  if (stats.gaveUp > 0) container.appendChild(puzzleSocialEl('p', 'small muted', t('ps.gaveUp', { n: stats.gaveUp })));
  const link = puzzleSocialEl('button', 'linkbtn', t('btn.leaderboard'));
  link.type = 'button';
  link.dataset.leaderboard = 'open';
  link.addEventListener('click', () => opts.openLeaderboard());
  container.appendChild(link);
}

/**
 * The leaderboard table: rank, name, points, puzzles solved, for the top 50 who show their name, and the browser's own
 * row (also outside the top 50, or with its name hidden: only it sees that).
 * opts: { report(entry) -> Promise<boolean>, reported(entry) -> boolean }
 */
export function puzzleSocialRenderBoard(container, board, opts) {
  container.replaceChildren();
  const table = puzzleSocialEl('table', 'lbtable');
  const head = puzzleSocialEl('tr');
  for (const k of ['lb.rank', 'lb.name', 'lb.points', 'lb.solved']) head.appendChild(puzzleSocialEl('th', '', t(k)));
  head.appendChild(puzzleSocialEl('th', ''));
  table.appendChild(puzzleSocialEl('thead')).appendChild(head);
  const body = table.appendChild(puzzleSocialEl('tbody'));
  const mineEntry = board.me && board.me.shown ? board.me.entry : null;
  for (const r of board.top) {
    const tr = puzzleSocialEl('tr', r.entry === mineEntry ? 'me' : '');
    tr.appendChild(puzzleSocialEl('td', 'num', r.rank));
    tr.appendChild(puzzleSocialEl('td', 'lbname')).appendChild(puzzleSocialEl('bdi', 'pname', r.name));
    tr.appendChild(puzzleSocialEl('td', 'num', r.points));
    tr.appendChild(puzzleSocialEl('td', 'num', r.solved));
    const act = tr.appendChild(puzzleSocialEl('td'));
    if (r.entry !== mineEntry) act.appendChild(puzzleSocialReportButton(() => opts.report(r.entry), opts.reported(r.entry)));
    body.appendChild(tr);
  }
  if (board.me && !board.top.some((r) => r.entry === mineEntry && mineEntry)) {
    const tr = puzzleSocialEl('tr', 'me');
    tr.appendChild(puzzleSocialEl('td', 'num', board.me.rank));
    tr.appendChild(puzzleSocialEl('td', 'lbname', t('lb.you')));
    tr.appendChild(puzzleSocialEl('td', 'num', board.me.points));
    tr.appendChild(puzzleSocialEl('td', 'num', board.me.solved));
    tr.appendChild(puzzleSocialEl('td'));
    body.appendChild(tr);
  }
  if (!board.top.length && !board.me) container.appendChild(puzzleSocialEl('p', 'muted', t('lb.empty')));
  else container.appendChild(table);
  if (board.me && !board.me.shown) container.appendChild(puzzleSocialEl('p', 'small muted', t('lb.hiddenNote')));
}

/**
 * The daily puzzle's box (after finishing it, on the site): how many solved the day's puzzle and how many on the first
 * try, the fastest first-try solvers who show their name (name as text, time, Report), and the browser's own place.
 * `timeText(ms)` writes a time. opts: { report(entry) -> Promise<boolean>, reported(entry) -> boolean, timeText(ms) }
 */
export function puzzleSocialRenderDaily(container, stats, opts) {
  container.replaceChildren();
  if (!stats) return;
  container.appendChild(puzzleSocialEl('p', 'pzstathead', t('dls.solvers', { n: stats.solvers }) + ' · ' + t('dls.firstTry', { n: stats.firstTry })));
  if (stats.top && stats.top.length) {
    container.appendChild(puzzleSocialEl('p', 'small muted', t('dls.fastest')));
    const list = puzzleSocialEl('ol', 'dltop small');
    for (const r of stats.top) {
      const li = puzzleSocialEl('li', r.me ? 'me' : '');
      li.appendChild(puzzleSocialEl('bdi', 'pname', r.name));
      li.appendChild(puzzleSocialEl('span', 'dltime', opts.timeText(r.ms)));
      if (r.me) li.appendChild(puzzleSocialEl('span', 'muted', ' (' + t('dls.you') + ')'));
      else li.appendChild(puzzleSocialReportButton(() => opts.report(r.entry), opts.reported(r.entry)));
      list.appendChild(li);
    }
    container.appendChild(list);
  }
  if (stats.me && stats.me.rank) container.appendChild(puzzleSocialEl('p', 'small', t('dls.rank', { rank: stats.me.rank })));
}

/**
 * A Rush leaderboard (/api/rush/board): rank, name and score, the browser's own row marked. In a group of tied players only
 * the first row shows the rank; for screen readers every row has it ("Rank 2, tied").
 */
export function puzzleSocialRenderRush(container, board) {
  if (!board.top.length) {
    container.replaceChildren(puzzleSocialEl('p', 'muted', t('rb.empty')));
    return;
  }
  const table = puzzleSocialEl('table', 'rktable');
  const head = puzzleSocialEl('tr');
  for (const [k, cls] of [['lb.rank', 'rkrank'], ['lb.name', ''], ['rush.score', 'rkscore']]) {
    const th = puzzleSocialEl('th', cls, t(k));
    th.scope = 'col';
    head.appendChild(th);
  }
  table.appendChild(puzzleSocialEl('thead')).appendChild(head);
  const body = table.appendChild(puzzleSocialEl('tbody'));
  let before = 0;
  for (const r of board.top) {
    const tr = body.appendChild(puzzleSocialEl('tr', r.me ? 'me' : ''));
    const rank = tr.appendChild(puzzleSocialEl('td', 'rkrank'));
    if (r.rank !== before) rank.appendChild(puzzleSocialEl('span', '', r.rank)).setAttribute('aria-hidden', 'true');
    rank.appendChild(puzzleSocialEl('span', 'sr', t(r.tied ? 'rb.rankTiedSr' : 'rb.rankSr', { rank: r.rank })));
    before = r.rank;
    const name = tr.appendChild(puzzleSocialEl('td', 'rkname'));
    if (r.me) name.appendChild(puzzleSocialEl('span', 'rkyou', t('lb.you') + ' · '));
    name.appendChild(puzzleSocialEl('bdi', r.name ? 'pname' : 'rkhidden', r.name || t('rb.noName')));
    tr.appendChild(puzzleSocialEl('td', 'rkscore', r.score));
  }
  container.replaceChildren(table);
}
