// Milestone 9: the admin page at /admin (not linked from anywhere; the Worker serves it only when the ADMIN_TOKEN secret
// is set, with X-Robots-Tag: noindex). The person who runs Turrifex reads reports newest first, opens the reported
// game, marks a report handled and takes a game down.
// The token is typed into the form, kept in sessionStorage only (forgotten when the tab closes), sent in the
// Authorization header and never put in a URL. Report texts are untrusted: they are shown with textContent only.
import { t } from './i18n.js';
import { GAME_PATH } from './online.js';
import { REPORT_REASONS, PUZZLE_NAME_REPORT_REASON } from './protocol.js';

const ADMIN_TOKEN_KEY = 'turrifex.admin';
const ADMIN_PATH = /^\/admin\/?$/;
const admin = { token: null, reports: [], showHandled: false, confirming: null, busy: false };

export const isAdminPath = (path) => ADMIN_PATH.test(path);

function adminSession() {
  try {
    return window.sessionStorage;
  } catch (e) {
    return null;
  }
}

function adminRemember(token) {
  admin.token = token;
  try {
    const st = adminSession();
    if (st) token ? st.setItem(ADMIN_TOKEN_KEY, token) : st.removeItem(ADMIN_TOKEN_KEY);
  } catch (e) {
    /* storage blocked: the token lasts as long as this page */
  }
}

/** A request to the admin API: resolves to {status, data}; status 0 when the server could not be reached. */
async function adminFetch(path, body) {
  const init = { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${admin.token}`, Accept: 'application/json' }, cache: 'no-store' };
  if (body) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  try {
    const res = await fetch(path, init);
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

const adminEl = (id) => document.getElementById(id);

function adminMessage(text, ok = false) {
  const el = adminEl('admin-msg');
  el.textContent = text;
  el.classList.toggle('ok', ok);
}

/** Handles the answers every admin request can get. Returns true if the caller should go on. */
function adminCheckAnswer(res) {
  if (res.status === 401) {
    adminRemember(null);
    adminShowLogin(t('admin.wrongToken'));
    return false;
  }
  if (res.status === 429) {
    const n = Math.max(1, Math.ceil(((res.data && res.data.retryAfterMs) || 60000) / 60000));
    adminRemember(null);
    adminShowLogin(t('admin.locked', { n }));
    return false;
  }
  if (res.status !== 200) {
    adminMessage(t('admin.failed'));
    return false;
  }
  return true;
}

function adminShowLogin(message = '') {
  adminEl('admin-login').hidden = false;
  adminEl('admin-main').hidden = true;
  adminEl('admin-login-msg').textContent = message;
  adminEl('adminToken').value = '';
  adminEl('adminToken').focus();
}

async function adminSignIn(token) {
  if (admin.busy) return;
  adminRemember(token);
  admin.busy = true;
  const res = await adminFetch('/api/admin/check');
  admin.busy = false;
  if (res.status === 0) {
    adminShowLogin(t('admin.failed'));
    return;
  }
  if (res.status !== 200 && res.status !== 401 && res.status !== 429) {
    adminRemember(null);
    adminShowLogin(t('admin.failed'));
    return;
  }
  if (!adminCheckAnswer(res)) return;
  adminEl('admin-login').hidden = true;
  adminEl('admin-main').hidden = false;
  adminRushRender();
  adminEl('admin-login-msg').textContent = '';
  await adminLoad();
}

async function adminLoad() {
  adminMessage('');
  const res = await adminFetch('/api/admin/reports');
  if (!adminCheckAnswer(res)) return;
  admin.reports = Array.isArray(res.data && res.data.reports) ? res.data.reports : [];
  admin.confirming = null;
  adminRender();
}

/** One report as DOM nodes; every value from the server goes in as text. */
function adminReportItem(r) {
  const li = document.createElement('li');
  li.className = 'areport' + (r.handled ? ' handled' : '');
  const head = document.createElement('div');
  head.className = 'ahead';
  const when = document.createElement('time');
  const at = Number(r.at);
  when.textContent = Number.isFinite(at) ? new Date(at).toLocaleString() : '';
  if (Number.isFinite(at)) when.dateTime = new Date(at).toISOString();
  const reason = document.createElement('b');
  const nameReport = r.reason === PUZZLE_NAME_REPORT_REASON;
  reason.textContent = REPORT_REASONS.includes(r.reason) || nameReport ? t('report.reason.' + r.reason) : String(r.reason);
  head.append(when, reason);
  const gameId = String(r.gameId || '');
  if (nameReport) {
    // milestone 14: a name in a puzzle list or on the leaderboard (the puzzle id is 10 hex digits: shown as text); the
    // daily puzzle's lists carry the day instead
    const where = document.createElement('code');
    where.textContent =
      r.kind === 'puzzle' ? t('admin.where.puzzle', { id: String(r.puzzleId) }) : r.kind === 'daily' ? t('admin.where.daily', { day: String(r.puzzleId) }) : t('admin.where.leaderboard');
    head.append(where);
  } else if (GAME_PATH.test('/g/' + gameId)) {
    const link = document.createElement('a');
    link.href = '/g/' + gameId;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = `${t('admin.openGame')} (${gameId})`;
    head.append(link);
  } else {
    const code = document.createElement('code');
    code.textContent = gameId;
    head.append(code);
  }
  if (r.handled) {
    const chip = document.createElement('span');
    chip.className = 'achip';
    chip.textContent = t('admin.handled');
    head.append(chip);
  }
  const text = document.createElement('p');
  text.className = 'atext';
  text.dir = 'auto';
  text.textContent = r.text ? String(r.text) : t('admin.noText');
  if (!r.text) text.classList.add('muted');
  if (nameReport) {
    text.textContent = t('admin.reportedName') + ' ';
    text.classList.remove('muted');
    const name = document.createElement('bdi');
    name.textContent = String(r.name || '');
    text.append(name);
    if (r.removed) {
      const chip = document.createElement('span');
      chip.className = 'achip';
      chip.textContent = t('admin.entryRemoved');
      head.append(chip);
    }
  }
  const row = document.createElement('div');
  row.className = 'arow';
  const button = (label, action, cls) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset.action = action;
    b.dataset.id = String(r.id);
    if (cls) b.className = cls;
    return b;
  };
  if (admin.confirming === r.id) {
    const ask = document.createElement('span');
    ask.className = 'ask';
    ask.textContent = t('admin.takedownConfirm');
    row.append(ask, button(t('admin.takedown'), 'takedown-yes', 'danger'), button(t('btn.cancel'), 'takedown-no'));
  } else {
    row.append(button(t(r.handled ? 'admin.markOpen' : 'admin.markHandled'), r.handled ? 'reopen' : 'handled'));
    if (GAME_PATH.test('/g/' + gameId)) row.append(button(t('admin.takedown'), 'takedown'));
    if (nameReport && !r.removed) row.append(button(t('admin.removeEntry'), 'remove-entry', 'danger'));
  }
  li.append(head, text, row);
  return li;
}

function adminRender() {
  const list = adminEl('admin-reports');
  const shown = admin.reports.filter((r) => admin.showHandled || !r.handled);
  list.replaceChildren(...shown.map(adminReportItem));
  const open = admin.reports.filter((r) => !r.handled).length;
  adminEl('admin-count').textContent = t('admin.count', { n: open });
  adminEl('admin-empty').textContent = shown.length ? '' : t(admin.reports.length ? 'admin.noneOpen' : 'admin.none');
}

async function adminAction(action, id) {
  const r = admin.reports.find((x) => String(x.id) === id);
  if (!r || admin.busy) return;
  if (action === 'takedown' || action === 'takedown-no') {
    admin.confirming = action === 'takedown' ? r.id : null;
    adminRender();
    return;
  }
  admin.busy = true;
  if (action === 'handled' || action === 'reopen') {
    const res = await adminFetch(`/api/admin/reports/${encodeURIComponent(r.id)}/handled`, { handled: action === 'handled' });
    admin.busy = false;
    if (!adminCheckAnswer(res)) return;
    r.handled = action === 'handled';
    adminRender();
    return;
  }
  if (action === 'remove-entry') {
    const res = await adminFetch('/api/admin/puzzle-entries/remove', r.kind === 'puzzle' || r.kind === 'daily' ? { kind: r.kind, puzzleId: r.puzzleId, entry: r.entry } : { kind: 'leaderboard', entry: r.entry });
    admin.busy = false;
    if (!adminCheckAnswer(res)) return;
    for (const x of admin.reports) {
      if (x.reason === r.reason && x.kind === r.kind && x.puzzleId === r.puzzleId && x.entry === r.entry) Object.assign(x, { removed: true, handled: true });
    }
    adminRender();
    adminMessage(t(res.data && res.data.existed ? 'admin.entryRemoved' : 'admin.entryGone'), true);
    return;
  }
  if (action === 'takedown-yes') {
    const res = await adminFetch(`/api/admin/games/${encodeURIComponent(r.gameId)}/takedown`, {});
    admin.busy = false;
    admin.confirming = null;
    if (!adminCheckAnswer(res)) return;
    adminRender();
    adminMessage(t(res.data && res.data.existed ? 'admin.takenDown' : 'admin.alreadyGone'), true);
    return;
  }
  admin.busy = false;
}

// The Puzzle Rush leaderboards: any board that is kept, whole, with a button to remove one entry or all of a player.
const adminRush = { mode: 'time', period: 'week', weeks: [], entries: null, confirming: null };

function adminRushOptions(id, options, value) {
  adminEl(id).replaceChildren(...options.map(([v, text]) => {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = text;
    o.selected = v === value;
    return o;
  }));
}

function adminRushRender() {
  adminRushOptions('admin-rush-mode', ['time', 'survival'].map((m) => [m, t('rush.mode.' + m)]), adminRush.mode);
  const weeks = [...new Set(adminRush.weeks.concat(['week', 'all'].includes(adminRush.period) ? [] : adminRush.period))];
  adminRushOptions('admin-rush-period', [['week', t('lb.week')], ['all', t('lb.all')], ...weeks.map((w) => [w, t('admin.rush.week', { day: w })])], adminRush.period);
  adminEl('admin-rush-list').replaceChildren(...(adminRush.entries || []).map((e) => {
    const li = document.createElement('li');
    li.className = 'areport';
    const text = document.createElement('p');
    text.className = 'atext';
    const name = document.createElement('bdi');
    name.textContent = e.name ? String(e.name) : t('rb.noName');
    text.append(`${e.rank}. `, name, ` · ${t('rush.score')}: ${e.score} · ${new Date(Number(e.at)).toLocaleString()} · ${t('admin.rush.player', { id: String(e.player).slice(0, 8) })}`);
    const row = document.createElement('div');
    row.className = 'arow';
    const button = (label, action, cls) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.dataset.rushAction = action;
      b.dataset.player = String(e.player);
      if (cls) b.className = cls;
      return b;
    };
    if (adminRush.confirming === e.player) {
      const ask = document.createElement('span');
      ask.className = 'ask';
      ask.textContent = t('admin.rush.removeAllAsk');
      row.append(ask, button(t('admin.rush.removeAll'), 'all-yes', 'danger'), button(t('btn.cancel'), 'all-no'));
    } else row.append(button(t('admin.removeEntry'), 'remove', 'danger'), button(t('admin.rush.removeAll'), 'all'));
    li.append(text, row);
    return li;
  }));
}

async function adminRushLoad(message = '') {
  adminRush.confirming = null;
  const res = await adminFetch('/api/admin/rush/list', { mode: adminRush.mode, period: adminRush.period });
  if (!adminCheckAnswer(res)) return;
  adminRush.weeks = Array.isArray(res.data.weeks) ? res.data.weeks : [];
  adminRush.entries = Array.isArray(res.data.entries) ? res.data.entries : [];
  adminRushRender();
  adminEl('admin-rush-msg').textContent = message || (adminRush.entries.length ? '' : t('admin.rush.empty'));
}

async function adminRushAction(action, player) {
  if (admin.busy) return;
  if (action === 'all' || action === 'all-no') {
    adminRush.confirming = action === 'all' ? player : null;
    adminRushRender();
    return;
  }
  admin.busy = true;
  const res = action === 'remove'
    ? await adminFetch('/api/admin/rush/remove', { mode: adminRush.mode, period: adminRush.period, player })
    : await adminFetch('/api/admin/rush/remove-player', { player });
  admin.busy = false;
  if (!adminCheckAnswer(res)) return;
  await adminRushLoad(t('admin.rush.removed', { n: action === 'remove' ? Number(Boolean(res.data.existed)) : Number(res.data.removed) || 0 }));
}

/** Shows the admin view instead of the game. Called by ui.js at /admin. */
export function startAdmin() {
  document.querySelector('.app').hidden = true;
  adminEl('admin').hidden = false;
  const robots = document.createElement('meta');
  robots.name = 'robots';
  robots.content = 'noindex, nofollow';
  document.head.append(robots);
  document.title = `${t('admin.title')} · ${t('app.name')}`;
  adminEl('admin-login').addEventListener('submit', (e) => {
    e.preventDefault();
    const token = adminEl('adminToken').value.trim();
    adminEl('adminToken').value = '';
    if (token) adminSignIn(token);
  });
  adminEl('admin-refresh').addEventListener('click', adminLoad);
  adminEl('admin-signout').addEventListener('click', () => {
    adminRemember(null);
    admin.reports = [];
    adminRender();
    adminRush.entries = null;
    adminRushRender();
    adminShowLogin('');
  });
  adminEl('admin-showHandled').addEventListener('change', (e) => {
    admin.showHandled = e.target.checked;
    adminRender();
  });
  adminEl('admin-reports').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-action]');
    if (b) adminAction(b.dataset.action, b.dataset.id);
  });
  for (const [id, key] of [['admin-rush-mode', 'mode'], ['admin-rush-period', 'period']]) {
    adminEl(id).addEventListener('change', (e) => {
      adminRush[key] = e.target.value;
      adminRushLoad();
    });
  }
  adminEl('admin-rush-show').addEventListener('click', () => adminRushLoad());
  adminEl('admin-rush-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-rush-action]');
    if (b) adminRushAction(b.dataset.rushAction, b.dataset.player);
  });
  let saved = null;
  try {
    const st = adminSession();
    saved = st && st.getItem(ADMIN_TOKEN_KEY);
  } catch (e) {
    saved = null;
  }
  if (saved) adminSignIn(saved);
  else adminShowLogin('');
}

/** The admin view's texts again after a language change. */
export function adminRefreshText() {
  if (!adminEl('admin').hidden && !adminEl('admin-main').hidden) {
    adminRender();
    adminRushRender();
  }
}
