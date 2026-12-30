import { KING_HEIGHT, squareIndex, squareName, pieceName, legalMoves, applyMove } from './engine.js';
import { LocalSession } from './session.js';
import { BotSession } from './bot-session.js';
import { chooseMove, moveBudget, botLevel } from './bot.js';
import { RemoteSession } from './remote-session.js';
import { GAME_PATH, OnlineConnection, onlineAvailable, newToken, tokenFor, rememberToken, createOnlineGame, gameUrl, hasToken, fetchGame, reportGame, deleteGame } from './online.js';
import { ReplaySession } from './replay-session.js';
import { AnalysisSession } from './analysis-session.js';
import { analysisAllowed, analysisPositionKey } from './analysis-tree.js';
import { AnalysisCache, ANALYSIS_LIMITS, analysisAccept } from './analysis-engine.js';
import { AnalysisSmoother, ANALYSIS_STABLE, analysisScreen, analysisCarry } from './analysis-display.js';
import { ANALYSIS_REVIEW } from './analysis-review-constants.js';
import { analysisClassifyReview, analysisReviewCounts, analysisReviewStep, analysisReviewProven } from './analysis-review.js';
import { exportGameText, parseGameText, gameRecordFrom, gameRecordOfSession, gameRecordDate, gameTextFileName, GAME_TEXT_MAX_LENGTH } from './game-record.js';
import { BASE_MINUTES, INCREMENT_SECONDS, clockConfig, formatBase, formatControl, nearestIndex, parseNumber } from './clock.js';
import { t, setLanguage, getLanguage, detectLanguage, isSupportedLanguage, errorKey } from './i18n.js';
import { isAborted } from './protocol.js';
import { readStoredSettings, writeStoredSettings, upgradeSettings, SETTINGS_VERSION, analysisSettings } from './storage.js';
import { NEW_GAME_KINDS, NEW_GAME_FIELDS, NEW_GAME_ONLINE, TIME_CUSTOM, cleanNewGame, newGameTime, newGameConfig, newGameSettings } from './new-game.js';
import { HOME_BOXES, namePopupWanted } from './front-page.js';
import { checkName, guestName } from './names.js';
import { LOBBY_PRESETS, lobbyPreset } from './lobby-protocol.js';
import { LobbyConnection, lobbyToken } from './lobby-client.js';
import { isAdminPath, startAdmin, adminRefreshText } from './admin.js';
import { legalBlocks, legalIsDraft } from './legal.js';
import { PuzzleSession } from './puzzle-session.js';
import { LEADERBOARD_POINTS, puzzleResultCounts } from './puzzle-results.js';
import { RushRun, RUSH_BANDS, RUSH_SURVIVAL_BANDS, rushModePool, rushSeed, rushClockText, rushElapsedText, rushRecord, rushKeepBest, rushKeepLast, rushEndedRun, rushIsFrom, rushSearch, rushPercent, rushShareText, rushSavedRun, rushAverageMs, RUSH_MODES, RUSH_SURVIVAL_KEY, RUSH_STORAGE_KEY, RUSH_STORAGE_KEY_V1 } from './rush.js';
import { RESULT_DELAY_MS, resultDelayWanted, resultPerspective } from './result-view.js';
import { watchViewport } from './viewport.js';
import { towerBadgeMode, towerBadgeInner, towerBadgePiece } from './tower-badge.js';
import { RUSH_BOARD_LIMITS, RUSH_BOARD_START_WAIT_MS, rushBoardAnswers, rushBoardCountdown, rushBoardSequence, rushBoardStartUsable } from './rush-board.js';
import { puzzleSocialPost, puzzleSocialRenderStats, puzzleSocialRenderBoard, puzzleSocialRenderDaily, puzzleSocialRenderRush } from './puzzle-social.js';
import {
  DailyClock, DailyStopwatch, dailyProgress, dailyRecord, dailyFinished, dailyAdopt, dailyAddTime, dailySpoil, dailyShown, dailySolved, dailyStatus,
  dailyNumber, dailyFallbackId, dailyIsDay, dailyTimeText, dailyCountdownText, dailyStreak, dailyKeepBest, dailyShareText, DAILY_STORAGE_KEY,
} from './daily.js';
import { puzzleProgress, recordPuzzleHints, puzzleRefutation, puzzleConfig, puzzleMoves, puzzleStartBand, PUZZLE_HINT_STEPS, PUZZLE_STORAGE_KEY, PUZZLE_BANDS, PUZZLE_MENU_BANDS, PUZZLE_BEGINNER, PUZZLE_FILE_VERSION, puzzleAnyWin, puzzleReplacement, puzzleWithdrawn } from './puzzles.js';

// Browser UI. Talks only to a session object (see session.js), the pure engine and the translation layer.
// Online games use a RemoteSession (same interface) fed by an OnlineConnection (online.js); `online` is set then.
// Player names (milestone 5) come from other people: they are only ever put into the page with textContent, never
// as HTML. Markup that shows a name has an empty <bdi class="pname" data-c="r|w"> that fillNames() fills as text.
// The lobby (milestone 6) builds its list of open games with createElement and textContent only (renderSeeks).
// Computer opponent (milestone 8): a BotSession (bot-session.js); the move is chosen by src/bot.js in a Web Worker
// (bot-worker.js, started from inline code in dist/index.html), see "Computer opponent" below.
// Replays (milestone 7): a finished online game at /g/<id> is shown from its record (GET /api/games/<id>) in a
// ReplaySession, read-only, to everyone who did not play in it; its players get it over the socket as before (with
// the rematch). "Load game" opens an exported text the same way; `replayView` is set while a ReplaySession is shown.

const CELL = 100;
const DISK = {
  r: { top: '#dc4a55', side: '#a52c37', edge: '#6f1b25' },
  w: { top: '#f8f5ee', side: '#c9c2af', edge: '#8c8571' },
};
// language, name: chosen in "Settings"; firstPlayer, drawOnThreefold, arrowUpMore: in "Settings, Game settings".
// newGame: what each game window of the front page remembers (new-game.js: mode, target score, board size, time control,
// colour, who can join, level). firstPlayer is for local games only: online, red always moves first.
// name: the player's name for online games (a guest name such as Guest4821 until one is chosen); nameSeen: the browser
// has a confirmed name (saved, or the "Your name" window dismissed), so that window does not open again.
const DEFAULT_SETTINGS = { firstPlayer: 'r', drawOnThreefold: true, language: null, arrowUpMore: false, name: null, nameSeen: false, newGame: null, towerBadge: 'number', settingsVersion: SETTINGS_VERSION };
const OVERLAYS = ['newgame', 'namepop', 'withdrawn', 'leavegame', 'settings', 'gamesettings', 'rules', 'lobby', 'loadgame', 'playon', 'report', 'delgame', 'legal', 'leaderboard', 'rushboard'];
const LIFT = 26; // how far selected disks rise above the tower

let settings = { ...DEFAULT_SETTINGS };
let session = null;
let selection = null; // { from: 'c3', count: 2 } - the top `count` disks of the tower on `from`
let legalNow = [];
let targetInfo = new Map(); // destination square -> { move, king, top }
let koTargets = new Set(); // destinations of the selection that only the Ko rule forbids (shown, refused with a note)
let pulsePly = -1;
let dismissedBannerPly = -1;
let hoverSquare = null;
let noticeText = '';
let noticeTimer = 0;
let resignOpen = false;
let abortOpen = false;
let claimShown = ''; // what the claim-victory part of the status bar shows: '', 'wait' or 'now'
let lastShownIndex = -1;
let online = null; // { id, conn, status } while an online game is open
let lastPosition = ''; // online: selection is cleared only when the shown position changes
let lobby = null; // while the "Play online" window is open: see openLobby()
let replayView = null; // milestone 7: { id: game id or null, imported } while a ReplaySession is shown
let analysisView = null; // the analysis board is shown: { source, prev } (see "Analysis board")
let homeView = false; // the front page is shown: the board in its starting position (decoration) and the five boxes
let openTicket = 0; // grows whenever another game is opened, so a late answer from the server is ignored
let movesSheet = false; // phones: the Moves sheet (the whole move list and every action) is open
let lastPointer = 'mouse'; // the kind of pointer of the last press on the board: 'touch' taps ignore the disk tapped
let resultLive = null; // the session last drawn without a result (a game whose end is seen happening, see resultHoldSync)
let resultHold = null; // the pause before the result card: { session, plies, timer, done } (src/result-view.js)

const byId = (id) => document.getElementById(id);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const disksText = (n) => t('disks', { n });
const colourName = (c) => t('color.' + c);
const pieceLabel = (h) => t('piece.' + pieceName(h));
/** A tower badge's label: the piece and the number of disks, "Queen, 5 disks" (whichever the badge shows). */
const badgeLabel = (h) => t('badge.label', { piece: pieceLabel(h).replace(/^./, (c) => c.toLocaleUpperCase(getLanguage())), disks: disksText(h) });
const showNotation = (n) => n.replace('#', '♚︎');
const otherColor = (c) => (c === 'r' ? 'w' : 'r');
/** Translated text for an error code; codes without their own text get a generic one that names the code. */
const errText = (code) => {
  const key = errorKey(code);
  return key ? t(key) : t('err.generic', { code }); // the generic text only for a code this page does not know
};
const escapeAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** A touch screen is the main pointer ((pointer: coarse)): the texts then say "tap" and explain the stepper, not keys. */
const touchFirst = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

// ------------------------------------------------------------------------------------------------
// Settings (kept in localStorage when available)
// ------------------------------------------------------------------------------------------------

// Reading window.localStorage throws when the browser blocks storage; the storage functions treat null as unavailable.
function browserStorage() {
  try {
    return window.localStorage;
  } catch (e) {
    return null;
  }
}

function loadSettings() {
  let s = { ...DEFAULT_SETTINGS };
  // Reads turrifex.settings.v1; the first time, moves settings saved under the old sixmaking.settings.v1 key.
  // Settings saved by an older page are upgraded once (storage.js, SETTINGS_VERSION) and saved again.
  const raw = readStoredSettings(browserStorage());
  const stored = upgradeSettings(raw);
  if (stored) s = { ...s, ...stored };
  if (raw && stored.settingsVersion !== raw.settingsVersion) writeStoredSettings(browserStorage(), stored);
  if (!isSupportedLanguage(s.language)) s.language = detectLanguage(typeof navigator !== 'undefined' ? navigator.language : 'en');
  if (s.firstPlayer !== 'r' && s.firstPlayer !== 'w') s.firstPlayer = 'r';
  s.drawOnThreefold = s.drawOnThreefold !== false; // default: three-fold repetition is a draw
  s.arrowUpMore = s.arrowUpMore === true; // default (settings version 2): Up selects fewer disks, Down more
  s.towerBadge = towerBadgeMode(s); // Settings, Tower badge: 'number' (default) or 'piece' (src/tower-badge.js)
  // each game window's remembered values; the first time, from the old single New game window's settings
  s.newGame = newGameSettings(s);
  s.nameSeen = s.nameSeen === true;
  s.puzzleNames = s.puzzleNames !== false; // milestone 14: "Show my name in puzzle lists", on by default
  const name = checkName(s.name);
  s.name = name.ok ? name.name : null; // a stored name that is no longer valid is replaced by a new guest name when needed
  return s;
}

/** A number in [0, 1) from crypto.getRandomValues (for guest names). */
const randomUnit = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

/** The name to play online under; the first time, a guest name (Guest and 4 digits) is made and saved. */
function myName() {
  if (!settings.name) {
    settings.name = guestName(randomUnit);
    saveSettings();
    const input = byId('playerName');
    if (input && document.activeElement !== input) input.value = settings.name;
  }
  return settings.name;
}

/**
 * Settings, "Your name": saves the typed name if it is valid (cleaned: spaces trimmed and collapsed), or shows why
 * not and keeps the saved one. The same rule as the server's (src/names.js). An empty field changes nothing.
 */
function commitName() {
  const input = byId('playerName');
  const msg = byId('nameMsg');
  if (input.value.trim() === '' || input.value === settings.name) return;
  const r = checkName(input.value);
  msg.classList.toggle('bad', !r.ok);
  if (!r.ok) {
    msg.textContent = errText(r.code);
    return;
  }
  input.value = r.name;
  if (r.name !== settings.name || !settings.nameSeen) {
    settings.name = r.name;
    settings.nameSeen = true; // a confirmed name: the first-visit "Your name" window does not open
    saveSettings();
  }
  msg.textContent = t('set.nameSaved');
}

/** Online games, replays and games against the computer show the players' names; local games show the colours. */
const showsNames = () => Boolean(online || replayView || vsBot() || (analysisView && session.names && (session.names.r || session.names.w)));
/** A game against the computer is on screen (milestone 8). */
const vsBot = () => Boolean(session && session.vsBot && !online && !replayView);
/** "Computer (Medium)", in the page's language. */
const botName = (level) => t('bot.name', { level: t('bot.level.' + level) });
/** A player's name as the server sent it, or the colour when there is none (local games, older online games). */
const playerName = (c) => {
  if (vsBot()) return c === session.bot ? botName(session.level) : colourName(c);
  return (showsNames() && session && session.names && session.names[c]) || colourName(c);
};
/**
 * Who made the moves of colour c, when the page knows it: 'you' or 'computer' in a game against the computer (and on the
 * analysis board opened from one), otherwise null (the colour says it).
 */
function moverWho(c) {
  const bot = vsBot() ? session : analysisView && analysisView.prev && analysisView.prev.session.vsBot ? analysisView.prev.session : null;
  if (!bot) return null;
  return c === bot.bot ? 'computer' : 'you';
}
/** A move's label for tooltips and screen readers: "Red, move 3", or "You, move 3" / "Computer, move 3". */
const moveTitle = (c, n) => {
  const who = moverWho(c);
  return who ? t('mv.title.' + who, { n }) : t('mv.title.' + c, { n });
};
/** The mover's colour as a small disk before a move (move list, Moves strip, analysis tree). */
const moverDisc = (c) => `<span class="mdisc ${c === 'w' ? 'w' : 'r'}" aria-hidden="true"></span>`;
/** Placeholder for a player's name in HTML that is built as a string; fillNames() puts the name in as text. */
const nameSlot = (c) => `<bdi class="pname" data-c="${c === 'w' ? 'w' : 'r'}"></bdi>`;
/** Fills every name placeholder under `root` with the name, as text (never HTML). */
function fillNames(root = document) {
  for (const el of root.querySelectorAll('.pname')) el.textContent = playerName(el.dataset.c);
}

function saveSettings() {
  writeStoredSettings(browserStorage(), settings);
}

const checkedValue = (name) => {
  const el = document.querySelector(`input[name="${name}"]:checked`);
  return el ? el.value : null;
};

function writeForms() {
  const set = (name, value) => {
    const el = document.querySelector(`input[name="${name}"][value="${value}"]`);
    if (el) el.checked = true;
  };
  set('lang', settings.language);
  set('first', settings.firstPlayer);
  set('arrows', settings.arrowUpMore ? 'more' : 'fewer');
  set('towerBadge', settings.towerBadge);
  byId('threefold').checked = settings.drawOnThreefold;
  byId('playerName').value = settings.name || '';
  byId('nameMsg').textContent = '';
  byId('puzzleNames').checked = settings.puzzleNames;
}

// ------------------------------------------------------------------------------------------------
// The game windows of the front page (new-game.js): Play Classic and Play Marathon (online), Play against Computer,
// Play Local Game. One window element shows the rows of the chosen kind, in its order; each kind remembers its values.
// ------------------------------------------------------------------------------------------------

let ngKind = 'local'; // the window that is open (or was open last)
let ngForm = cleanNewGame('local', null); // its values while it is open; saved for its kind on Start

const checkRadio = (name, value) => {
  const el = document.querySelector(`input[name="${name}"][value="${value}"]`);
  if (el) el.checked = true;
};

/** Opens the window of `kind` with its remembered values, changed by `overrides` (the lobby's Create game: "Anyone"). */
function openNewGame(kind, overrides = {}) {
  ngKind = NEW_GAME_KINDS.includes(kind) ? kind : 'local';
  ngForm = cleanNewGame(ngKind, { ...settings.newGame[ngKind], ...overrides });
  const body = byId('ngbody');
  const fields = NEW_GAME_FIELDS[ngKind];
  for (const row of body.querySelectorAll('.ngrow')) row.hidden = !fields.includes(row.dataset.field);
  for (const f of fields) {
    const row = body.querySelector(`.ngrow[data-field="${f}"]`);
    if (row) body.append(row); // the rows in this window's order
  }
  byId('btn-loadgame').hidden = !fields.includes('load');
  checkRadio('mode', ngForm.mode);
  checkRadio('size', ngForm.size);
  checkRadio('who', ngForm.who);
  checkRadio('color', ngForm.color);
  checkRadio('botLevel', ngForm.level);
  checkRadio('tpreset', ngForm.time);
  byId('winPoints').value = ngForm.winPoints;
  byId('ng-error').textContent = '';
  writeTimeFields();
  updateNewGameForm();
  showOverlay('newgame');
}

/** The parts of the window that follow its values: title, target score (Marathon only), custom time, notes, button. */
function updateNewGameForm() {
  const fields = NEW_GAME_FIELDS[ngKind];
  byId('newgame-title').textContent = t('home.' + ngKind);
  byId('ngbody').querySelector('.ngrow[data-field="points"]').hidden = !(fields.includes('points') && ngForm.mode === 'sixth');
  byId('customTime').hidden = ngForm.time !== TIME_CUSTOM;
  const isOnline = NEW_GAME_ONLINE[ngKind];
  byId('colorNote').textContent = isOnline ? t('ng.color.note') : t('ng.color.botNote', { first: colourName(settings.firstPlayer) });
  const btn = byId('btn-start');
  if (!btn.disabled) btn.textContent = t(isOnline ? (ngForm.who === 'public' ? 'btn.createPublic' : 'btn.createOnline') : 'btn.start');
}

/** A choice in the window (radio buttons) changed. */
function onNewGameChange(e) {
  const el = e.target;
  if (el.name === 'mode') ngForm.mode = el.value === 'sixth' ? 'sixth' : 'basic';
  else if (el.name === 'size') ngForm.size = Number(el.value) === 4 ? 4 : 5;
  else if (el.name === 'who') ngForm.who = el.value;
  else if (el.name === 'color') ngForm.color = el.value;
  else if (el.name === 'botLevel') ngForm.level = el.value;
  else if (el.name === 'tpreset') ngForm.time = el.value;
  else return;
  updateNewGameForm();
}

/** The custom time control's sliders and fields (shown when "Custom" is chosen). */
function writeTimeFields() {
  byId('baseRange').value = nearestIndex(BASE_MINUTES, ngForm.baseMin);
  byId('incRange').value = nearestIndex(INCREMENT_SECONDS, ngForm.incSec);
  byId('baseText').value = formatBase(ngForm.baseMin);
  byId('incText').value = String(ngForm.incSec);
}

// 0 + 0 is not allowed: the value that was not just changed gives way.
function setTime(baseMin, incSec, changed) {
  if (baseMin === 0 && incSec === 0) {
    if (changed === 'base') incSec = 1;
    else baseMin = 0.25;
  }
  ngForm.baseMin = baseMin;
  ngForm.incSec = incSec;
  writeTimeFields();
}

/** Start game / Create: remembers the window's values for its kind, then starts the game (or creates it online). */
function startNewGame() {
  const kind = ngKind;
  const v = cleanNewGame(kind, { ...ngForm, winPoints: byId('winPoints').value });
  settings.newGame[kind] = v;
  saveSettings();
  const cfg = newGameConfig(kind, v, settings);
  const tc = newGameTime(v);
  const clock = tc ? clockConfig(tc.baseMin, tc.incSec) : null;
  if (NEW_GAME_ONLINE[kind]) {
    createAndOpen(cfg, clock, v);
    return;
  }
  if (kind === 'computer') {
    const human = v.color === 'random' ? (randomUnit() < 0.5 ? 'r' : 'w') : v.color;
    startGame(cfg, null, clock, { human, level: v.level });
  } else startGame(cfg, null, clock);
  closeOverlays();
}

/** A plain local game for placeholders (behind a puzzle that is loading, after leaving a game in some cases). */
const plainConfig = () => ({ mode: 'basic', size: 5, firstPlayer: settings.firstPlayer, winPoints: 6, drawOnThreefold: settings.drawOnThreefold });

// ------------------------------------------------------------------------------------------------
// Language
// ------------------------------------------------------------------------------------------------

function applyStaticText() {
  document.documentElement.lang = getLanguage();
  document.title = t('app.name');
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
    el.setAttribute('aria-label', el.title);
  });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => el.setAttribute('aria-label', t(el.dataset.i18nAria)));
  updateNewGameForm();
  renderRules();
}

function renderRules() {
  // the heights 1..5 and 6+ with the engine's piece names (src/tower-badge.js) and the badge's chess-piece icon
  const rows = [1, 2, 3, 4, 5, KING_HEIGHT]
    .map((h) => {
      const p = towerBadgePiece(h);
      const icon = `<svg class="rpiece" viewBox="0 0 20 20" aria-hidden="true">${towerBadgeInner(h, 10, 10, 'piece', { size: 20 })}</svg>`;
      return `<tr><td>${h === KING_HEIGHT ? `${h}+` : h}</td><td>${icon}${cap(t('piece.' + p))}</td><td>${t('rules.land.' + p)}</td></tr>`;
    })
    .join('');
  byId('rules-body').innerHTML =
    `<p>${t('rules.goal')}</p><p>${t('rules.turn')}</p>` +
    `<h3>${t('rules.h.pieces')}</h3>` +
    `<table class="pieces"><tr><th>${t('rules.th.height')}</th><th>${t('rules.th.moves')}</th><th>${t('rules.th.where')}</th></tr>${rows}</table>` +
    `<p>${t('rules.split')}</p><p>${t('rules.ko')}</p>` +
    `<h3>${t('rules.h.marathon')}</h3><p>${t('rules.marathon')}</p>` +
    `<h3>${t('rules.h.controls')}</h3><p class="keys">${t(touchFirst() ? 'rules.controlsTouch' : 'rules.controls')}</p><p>${t('rules.draw')}</p>` +
    `<p class="credit">${t('rules.credit')}</p>`;
}

// ------------------------------------------------------------------------------------------------
// Privacy Policy, Terms of Use and Credits (milestone 9): our own texts, shown as plain text
// ------------------------------------------------------------------------------------------------

let legalShown = null;

function renderLegal() {
  if (!legalShown) return;
  byId('legal-title').textContent = t('legal.' + legalShown + '.title');
  const draft = byId('legal-draft');
  draft.hidden = !legalIsDraft(legalShown);
  draft.textContent = t('legal.draft');
  const nodes = [];
  for (const [type, content] of legalBlocks(legalShown, getLanguage())) {
    if (type === 'licence') {
      if (!onlineAvailable()) continue; // the licence file is on the site, not next to the offline page
      const p = document.createElement('p');
      const a = document.createElement('a');
      a.href = '/fonts/OFL.txt';
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = t('legal.licence');
      p.append(a);
      nodes.push(p);
      continue;
    }
    const el = document.createElement(type === 'h' ? 'h3' : type);
    if (type === 'ul') {
      for (const item of content) {
        const li = document.createElement('li');
        li.textContent = item;
        el.append(li);
      }
    } else {
      el.textContent = content;
    }
    nodes.push(el);
  }
  byId('legal-body').replaceChildren(...nodes);
}

let legalReturn = null; // the window the text was opened from (the lobby), shown again on Close

function openLegal(page) {
  legalReturn = OVERLAYS.find((o) => o !== 'legal' && !byId(o).hidden) || null;
  legalShown = page;
  renderLegal();
  showOverlay('legal');
  byId('legal-body').scrollTop = 0;
}

function changeLanguage(code) {
  settings.language = setLanguage(code);
  saveSettings();
  applyStaticText();
  adminRefreshText();
  renderLegal();
  if (session) render();
  renderLobby();
}

// ------------------------------------------------------------------------------------------------
// Game lifecycle
// ------------------------------------------------------------------------------------------------

/**
 * A local game; `clock` (default: the chosen time control) is null for "Play on from here", which is untimed.
 * `bot` ({human, level}) makes it a game against the computer (milestone 8); `from` ({before, moves}, see LocalSession)
 * starts it at a position reached by those moves.
 */
function startGame(config, restore, clock = null, bot = null, from = {}) {
  leaveOnline();
  session = bot ? new BotSession(config, { ...from, clock, human: bot.human, level: bot.level }) : new LocalSession(config, { ...from, clock });
  if (restore && Array.isArray(restore.moves)) {
    for (const m of restore.moves) session.submit(m);
    if (Number.isInteger(restore.index)) session.index = Math.max(0, Math.min(session.states.length - 1, restore.index));
  }
  session.subscribe(() => {
    selection = null;
    render();
  });
  selection = null;
  pulsePly = session.state.plies;
  dismissedBannerPly = -1;
  setNotice('');
  resignOpen = false;
  abortOpen = false;
  render();
  navGo();
}

/** Opens online game `id` (its address /g/<id> becomes a history entry, or replaces the current one). */
function startOnline(id) {
  leaveOnline();
  const remote = new RemoteSession({ send: (m) => (online ? online.conn.send(m) : false), onEvent: onServerEvent });
  online = { id, status: 'connecting', conn: null };
  online.conn = new OnlineConnection({
    gameId: id,
    token: tokenFor(id),
    name: myName(),
    session: remote,
    onStatus: (status) => {
      if (!online || online.conn.session !== remote) return;
      const was = online.status;
      online.status = status;
      if (status === 'finished' && was !== 'finished') replayAfterSocket(id); // not a player of this finished game
      render();
    },
  });
  session = remote;
  lastPosition = '';
  session.subscribe(() => {
    const pos = `${session.index}:${session.moves.length}:${session.state && session.state.result ? 1 : 0}`;
    if (pos !== lastPosition) selection = null;
    lastPosition = pos;
    render();
  });
  selection = null;
  pulsePly = -1;
  dismissedBannerPly = -1;
  setNotice('');
  resignOpen = false;
  abortOpen = false;
  claimShown = '';
  online.conn.start();
  render();
  navGo();
}

/** Moves to another online game (a rematch): this browser keeps its seat token for it. */
function goToGame(id, keepToken) {
  if (keepToken && online) rememberToken(id, tokenFor(online.id));
  startOnline(id);
}

/**
 * Closes the online game or replay, if one is open, the puzzle screen and the front page. The address is changed by
 * the caller (navGo, navHome). An online game's seat stays this browser's (its token is kept), so its link leads back.
 */
function leaveOnline() {
  openTicket++;
  homeView = false;
  leavePuzzles();
  leaveRush();
  if (online) online.conn.stop();
  online = null;
  replayView = null;
  leaveAnalysis();
  playOnFrom = null;
}

// ------------------------------------------------------------------------------------------------
// Browser history: the Back button (the browser's, or Android's) returns to the previous screen. Each history entry
// of this page carries {s, back, overlay?}: s is its screen ('home', 'local' (a local or computer game, or an imported
// replay), 'game' (online game or replay, /g/<id>), 'puzzle' (#puzzle/<id>)), back the screen of the entry below it
// (if that one is this page's too), overlay a window opened over the screen. A new screen pushes an entry; the same
// kind of screen again (Next puzzle, a rematch, New game) replaces it; a window replaces its own entry when the next
// screen opens from it. Back to the front page from a screen right above it goes back in history (navHome), so the
// history does not grow with every visit. Closing a window by X, Esc or a click outside goes back too, which is
// asynchronous: navPending runs when its popstate arrives, and navigation asked for meanwhile waits for it (navRun).
// Leaving a local or computer game in progress by Back puts the game's entry back and asks first ("Leave this game?").
// ------------------------------------------------------------------------------------------------

let navPending = null; // what to do when the popstate of our own history.back() arrives
let navBooting = true; // boot sets the first entry itself
let navLeaveBack = false; // "Leave this game?" was opened by Back
let navForce = false; // Back once more after "Leave" was confirmed there: do not ask again
// windows Back closes (the confirmations "Leave this game?" and "Your name" are not entries of their own)
const NAV_OVERLAYS = new Set(['newgame', 'settings', 'gamesettings', 'rules', 'lobby', 'loadgame', 'playon', 'report', 'delgame', 'legal', 'leaderboard', 'rushboard']);
const navOk = () => typeof history !== 'undefined' && typeof location !== 'undefined' && !isAdminPath(location.pathname);

/** The screen shown now. */
function screenKind() {
  if (homeView) return 'home';
  if (analysisView) return 'analysis';
  if (puzzleView) return 'puzzle';
  if (rushView) return 'rush';
  if (online || (replayView && replayView.id)) return 'game';
  return 'local';
}

/** The screen of a history entry (an entry the page did not write, such as the first one, by its address). */
function entryKind(st) {
  if (st && st.s) return st.s;
  if (GAME_PATH.test(location.pathname) && onlineAvailable()) return 'game';
  if (PUZZLE_HASH.test(location.hash) || location.hash === '#puzzles' || dailyAddress()) return 'puzzle';
  if (rushAddress()) return 'rush';
  return 'home';
}

/** The address of the front page and of local games: this page without a game path, a #puzzle part or the from=rush mark. */
const navBase = () => (GAME_PATH.test(location.pathname) || DAILY_PATH.test(location.pathname) ? '/' : location.pathname + rushSearch(location.search, false));

function navUrl() {
  const k = screenKind();
  if (k === 'puzzle' && puzzleView.daily) return onlineAvailable() ? '/daily' : `${navBase()}${DAILY_HASH}`;
  if (k === 'puzzle' && puzzleView.fromRush) return `${location.pathname}${rushSearch(location.search, true)}#puzzle/${session.puzzle.id}`;
  if (k === 'puzzle') return `${navBase()}#puzzle/${session.puzzle.id}`;
  if (k === 'rush') return `${navBase()}${rushView.result ? RUSH_RESULTS_HASH : rushChoosing() ? RUSH_HASH : RUSH_RUN_HASH[rushView.run.mode]}`;
  if (k === 'game') return `/g/${online ? online.id : replayView.id}`;
  return navBase();
}

/** Runs fn now, or after the popstate of a history.back() still on its way. A refused history call changes nothing. */
function navRun(fn) {
  if (!navOk()) return;
  const safe = () => {
    try {
      fn();
    } catch (e) {
      navPending = null; // e.g. a sandboxed frame without history: the page works on, without Back support
    }
  };
  if (navPending) {
    const before = navPending;
    navPending = () => {
      before();
      safe();
    };
  } else safe();
}

/** Goes back one entry (ours); then runs fn. */
function navBack(fn = () => {}) {
  navPending = fn;
  history.back();
}

/** The screen shown now gets its history entry: a new one if its kind changed, else the current one is replaced. */
function navGo() {
  if (navBooting) return;
  navRun(() => {
    const now = history.state || {};
    const kind = screenKind();
    const url = navUrl();
    const was = entryKind(now);
    if (now.overlay && kind === was) navBack(() => history.replaceState({ s: kind, back: (history.state || {}).back }, '', url));
    else if (now.overlay) history.replaceState({ s: kind, back: was }, '', url);
    else if (kind === was) history.replaceState({ s: kind, back: now.back }, '', url);
    else history.pushState({ s: kind, back: was }, '', url);
  });
}

/** After showHome() from the title, Home or N: back in history if the front page is the entry below, else a new one. */
function navHome() {
  navRun(() => {
    const now = history.state || {};
    if (!now.overlay && now.back === 'home' && entryKind(now) !== 'home') navBack();
    else navGo();
  });
}

/** A window that Back closes was opened: it gets an entry (or takes over the entry of the window it replaces). */
function navOverlay(id) {
  if (navBooting || !NAV_OVERLAYS.has(id)) return;
  navRun(() => {
    const now = history.state || {};
    const st = { s: entryKind(now), back: now.back, overlay: id };
    if (now.overlay) history.replaceState(st, '');
    else history.pushState(st, '');
  });
}

/** A window was closed by the page (X, Esc, a click outside, or before the next screen): its entry goes. */
function navOverlayClosed() {
  navRun(() => {
    if ((history.state || {}).overlay) navBack(navRushEnded);
  });
}

/**
 * The rush on screen has ended: its history entry gets the end screen's address (#rush/results) instead of the run's,
 * which would start a new rush after a reload. While a window is open over it, this waits until the window is closed.
 */
function navRushEnded() {
  const now = history.state || {};
  if (rushView && rushView.result && entryKind(now) === 'rush' && !now.overlay) history.replaceState({ s: 'rush', back: now.back }, '', navUrl());
}

/** The first entry, at the end of boot: its screen by the address (a reload forgets an open window). */
function navStart(restoring) {
  navBooting = false;
  navRun(() => navFirstEntry(restoring));
}

function navFirstEntry(restoring) {
  const now = history.state || {};
  const kind = restoring ? 'local' : entryKind({});
  // a screen already open (#puzzles became #puzzle/<id>) gets its address now; one still loading does it itself
  if (screenKind() === kind) history.replaceState({ s: kind, back: now.back }, '', navUrl());
  else history.replaceState({ s: kind, back: now.back }, '');
}

/** Back or Forward. */
function onPopState() {
  if (navPending) {
    const fn = navPending;
    navPending = null;
    fn();
    return;
  }
  if (!navOk()) return;
  const st = history.state || {};
  const kind = entryKind(st);
  if (st.overlay) history.replaceState({ s: kind, back: st.back }, ''); // Forward into a closed window: not reopened
  const toAnalysis = kind === 'analysis' && screenKind() === 'local' && Boolean(playOnFrom); // nothing is lost: Forward returns to the game
  const ask = screenKind() === 'local' && kind !== 'local' && localGameInProgress() && !navForce && !toAnalysis;
  navForce = false;
  if (ask) {
    history.pushState({ s: 'local', back: kind }, '', navBase()); // the game's entry again; Leave goes back for real
    showOverlay('leavegame');
    navLeaveBack = true;
    return;
  }
  if (anyOverlayOpen()) hideOverlays();
  if (kind === 'game') {
    const id = GAME_PATH.exec(location.pathname)[1];
    if ((!online || online.id !== id) && !(replayView && replayView.id === id)) openGame(id);
  } else if (kind === 'puzzle') {
    const m = PUZZLE_HASH.exec(location.hash);
    const from = analysisView && analysisView.prev && analysisView.prev.kind === 'puzzle' ? analysisView.prev : null;
    const daily = dailyAddress();
    if (from && (daily ? from.view.daily : !m || m[1] === from.session.puzzle.id)) analysisBackToPuzzle(); // Back from "Analyze this position"
    else if (daily) {
      if (!puzzleView || !puzzleView.daily) openDaily();
    } else if (!puzzleView || puzzleView.daily || (m && session.puzzle.id !== m[1])) openPuzzles(m ? m[1] : null, { fromRush: puzzleFromRushAddress() });
  } else if (kind === 'rush') {
    const at = rushAddress();
    if (at === 'results') {
      if (!rushView || !rushView.result) openRushResults(); // Back to the results of a rush: the stored last run
    } else if (at === 'start') {
      if (!rushChoosing()) openRushStart(); // Back to the start screen, or #rush typed
    } else if (rushView && rushView.result && st.s) navRushEnded(); // Back closed a window the rush had ended under
    else if (!rushView || rushView.result || rushChoosing() || rushView.run.mode !== at) openRush(at); // Forward to a rush that is gone, or its address typed
  } else if (toAnalysis) playOnBack(); // Back from a game played on from the analysis board
  else if (kind === 'local' && analysisView && analysisView.played && st.play === analysisView.played.playId) playOnResume(); // and Forward to it
  else if (kind === 'local' && analysisView && analysisView.prev && analysisView.prev.kind === 'local') {
    analysisBackToGame(); // Back from the analysis board to the finished local or computer game it came from
  } else if (kind === 'local' || kind === 'analysis') {
    if (screenKind() !== kind) {
      // Forward to a game that is gone (left, or lost by a reload): the front page instead
      showHome();
      history.replaceState({ s: 'home', back: st.back }, '', navBase()); // the analysis board too: its tree is gone
    }
  } else if (!homeView) showHome();
}

// ------------------------------------------------------------------------------------------------
// Replays, export and import (milestone 7)
// ------------------------------------------------------------------------------------------------

/**
 * Opens /g/<id> (the address is already there). A browser with a seat token for the game connects as before: a
 * player sees the finished game with the rematch, anyone else is told GAME_FINISHED and gets the replay. Without a
 * token, the record is asked for first: a finished game opens as a replay without any socket, a running one connects.
 */
async function openGame(id) {
  if (hasToken(id)) return startOnline(id);
  const ticket = ++openTicket;
  if (!session) byId('status').innerHTML = `<strong>${t('replay.loading')}</strong>`;
  let info = null;
  try {
    info = await fetchGame(id);
  } catch (e) {
    info = null; // no answer: the socket will tell
  }
  if (ticket !== openTicket) return; // something else was opened meanwhile
  if (info && info.status === 'finished') {
    if (!startReplay(info.game, { id })) showGameMessage(id, 'replayfailed');
    return;
  }
  startOnline(id); // running, deleted (the socket says so) or no answer
}

/**
 * Shows a replay: `data` is a record from the server (GET /api/games/<id>), or a record read by parseGameText
 * (imported: true). Returns false if its moves do not replay (then nothing changes).
 */
function startReplay(data, { id = null, imported = false } = {}) {
  let next;
  try {
    next = new ReplaySession(imported ? data : gameRecordFrom(data));
  } catch (e) {
    return false;
  }
  leaveOnline();
  replayView = { id, imported };
  session = next;
  session.subscribe(() => {
    selection = null;
    render();
  });
  selection = null;
  pulsePly = session.state.plies;
  dismissedBannerPly = -1;
  setNotice('');
  resignOpen = false;
  abortOpen = false;
  claimShown = '';
  render();
  if (imported) navGo(); // an imported game is not at a game's address
  return true;
}

/** A game page that has nothing to show but a message (status: as OnlineConnection's, or 'replayfailed'). */
function showGameMessage(id, status) {
  leaveOnline();
  online = { id, status, conn: { stop() {}, send: () => false, reconnect() {} } };
  session = new RemoteSession({ send: () => false });
  render();
}

/** The socket said the game is over and this browser did not play in it: load the replay instead. */
async function replayAfterSocket(id) {
  const ticket = openTicket;
  let info = null;
  try {
    info = await fetchGame(id);
  } catch (e) {
    info = null;
  }
  if (ticket !== openTicket || !online || online.id !== id) return;
  if (info && info.status === 'finished' && startReplay(info.game, { id })) return;
  online.status = info && info.status === 'none' ? 'notfound' : 'replayfailed';
  render();
}

const today = () => gameRecordDate(Date.now());

/** The record of the game on screen: its moves as they stand (after take-backs), its result, and for online games the names. */
function currentRecord() {
  if (replayView || analysisView) return session.record; // the analysis board saves the game as loaded, never variations
  if (online) return gameRecordOfSession(session, { names: session.names, date: gameRecordDate(session.endedAt) || today() });
  if (vsBot()) return gameRecordOfSession(session, { names: { [session.bot]: botName(session.level), [session.human]: null }, date: today() });
  return gameRecordOfSession(session, { date: today() });
}

/** Export is offered for local games, replays and finished online games (not while an online game runs). */
const canExport = () => Boolean(session && session.state && (!online || session.finalState.result) && !analysisFromPuzzle() && !gameFromPuzzle());

/** A game played on from a puzzle's position: the moves before it are kept in the session, never shown or shared. */
const gameFromPuzzle = () => Boolean(session && session.before && session.before.length);

/** The analysis board opened from a puzzle: its root is the puzzle position, and the puzzle's game is not shown or shared. */
const analysisFromPuzzle = () => Boolean(analysisView && analysisView.source === 'puzzle');

function copyGame() {
  if (!canExport()) return;
  const text = exportGameText(currentRecord());
  const fail = () => setNotice(t('game.copyFailed'));
  if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => setNotice(t('game.copied'), true), fail);
  else fail();
}

/** Downloads the game as a .txt file (works offline too: the file is made in the page). */
function downloadGame() {
  if (!canExport()) return;
  const record = currentRecord();
  const url = URL.createObjectURL(new Blob([exportGameText(record)], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = gameTextFileName(record, (replayView && replayView.id) || (online && online.id) || null);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** The translated reason an import was refused (never any of the imported text itself). */
function importErrorText(res) {
  if (res.code === 'IMPORT_ILLEGAL_MOVE') return t('imp.err.IMPORT_ILLEGAL_MOVE', { n: Math.ceil(res.ply / 2), color: colourName(res.color) });
  return t('imp.err.' + res.code);
}

/** Load game: reads the text; a refused one shows why and changes nothing. */
function loadGameText(text) {
  const res = parseGameText(text);
  const msg = byId('load-error');
  if (!res.ok || !openAnalysis(res.record, { source: 'imported', at: 0 })) {
    msg.textContent = importErrorText(res.ok ? { code: 'IMPORT_RESULT' } : res);
    return;
  }
  msg.textContent = '';
  closeOverlays();
  setNotice(t('load.loaded'), true);
}

async function loadGameFile(file) {
  const msg = byId('load-error');
  if (file.size > GAME_TEXT_MAX_LENGTH * 4) {
    msg.textContent = t('imp.err.IMPORT_TOO_BIG'); // not even read
    return;
  }
  let text;
  try {
    text = await file.text();
  } catch (e) {
    msg.textContent = t('imp.err.IMPORT_NOT_A_GAME');
    return;
  }
  byId('loadText').value = text.length <= GAME_TEXT_MAX_LENGTH ? text : '';
  loadGameText(text);
}

// "Play on from here" on the analysis board (and in a loaded replay): a game without a clock from the position shown, in the
// game or in a variation. Classic opens a small window: against the computer, with a colour and a level, or (not from a
// puzzle) two players on this screen; Marathon starts the two-player game at once. The game keeps every move before it,
// a puzzle's hidden ones too, so Ko and repetition see them. "Back to analysis" returns to the board as it was left.

let playOnFrom = null; // the analysis board the game on screen was played on from (playOnStash), or null
let playOnSeq = 0;

const canPlayOn = () => Boolean(((replayView && replayView.imported) || analysisView) && !session.state.result && !session.noMoves);

/** The button; on the Classic analysis board it is always there, disabled where the position shown is the end of a game. */
function playOnButton() {
  const classic = analysisView && session.config.mode === 'basic';
  if (!classic && !(canPlayOn() && !analysisFromPuzzle())) return '';
  return `<button type="button" class="playon${classic ? ' primary' : ''}" id="btn-playon"${canPlayOn() ? '' : ' disabled'}>${t('btn.playOn')}</button>`;
}

function playOn() {
  if (!canPlayOn()) return;
  if (!analysisView || session.config.mode !== 'basic') return startPlayOn(null);
  if (movesSheet) setMovesSheet(false);
  checkRadio('playonColor', session.state.turn);
  checkRadio('playonLevel', settings.newGame.computer.level);
  byId('playon-turn').textContent = t('status.toMove.' + session.state.turn);
  byId('btn-playon-two').hidden = analysisFromPuzzle(); // a puzzle's position is played on against the computer only
  showOverlay('playon');
}

/** The analysis board as it is, to come back to: its tree and position, its finished review and its drawings. */
const playOnStash = () => ({
  session,
  view: analysisView,
  review: analysisReview && analysisReview.status === 'done' ? analysisReview : null,
  drawings: [...drawings],
});

/** Starts the game from the position shown: `bot` {human, level}, or null for two players on this screen. */
function startPlayOn(bot) {
  if (!canPlayOn()) return;
  const c = session.config;
  const before = analysisView ? session.hiddenMoves : [];
  const moves = session.moves.slice(0, session.index).map((m) => m.notation);
  const from = analysisView ? playOnStash() : null;
  startGame({ mode: c.mode, size: c.size, firstPlayer: c.firstPlayer, winPoints: c.winPoints, drawOnThreefold: c.drawOnThreefold }, null, null, bot, { before, moves });
  playOnFrom = from;
  const id = (session.playId = ++playOnSeq);
  navRun(() => history.replaceState({ ...history.state, play: id }, '')); // Forward finds this game by it
  render(); // with Back to analysis
  if (!byId('playon').hidden) closeOverlays();
  setNotice(t(bot ? 'playon.startedBot' : 'playon.started', bot ? { name: botName(bot.level) } : {}), true);
}

/** From a game back to the analysis board it was played on from, as it was left; the game is kept for Forward. */
function playOnBack() {
  const from = playOnFrom;
  const played = session;
  leaveOnline();
  session = from.session; // its own subscription (openAnalysis) still redraws the page
  analysisView = from.view;
  analysisView.played = played;
  analysisReview = from.review;
  drawings.clear();
  for (const [key, d] of from.drawings) drawings.set(key, d);
  drawSession = session;
  drawPly = '';
  drawMode = false;
  selection = null;
  resignOpen = false;
  lastShownIndex = -1;
  setNotice('');
  render();
}

/** Forward from the analysis board to the game that was played on from it. */
function playOnResume() {
  const from = playOnStash();
  const played = analysisView.played;
  leaveOnline();
  session = played;
  playOnFrom = from;
  selection = null;
  lastShownIndex = -1;
  setNotice('');
  render();
}

/** The Back to analysis button: back in history when the board is the entry below, so Back and Forward stay right. */
function playOnToAnalysis() {
  if (!playOnFrom) return;
  const st = typeof history !== 'undefined' && navOk() ? history.state || {} : {};
  if (st.s === 'local' && st.back === 'analysis' && !st.overlay) {
    history.back(); // onPopState restores the board
    return;
  }
  playOnBack();
  navGo();
}

const backToAnalysisButton = (id) => (playOnFrom ? `<button type="button" class="toanalysis" id="${id}">${t('btn.backToAnalysis')}</button>` : '');

/** "Classic · 10+5 · 2026-12-11": what the replay's status line says about the game (our own texts only). */
function gameInfoText(cfg, timeControl, date) {
  return [modeLabel(cfg.mode, cfg.winPoints), timeLabel(timeControl), date].filter(Boolean).join(' · ');
}

// ------------------------------------------------------------------------------------------------
// Analysis board (ANALYSIS.md): a finished or loaded game in an AnalysisSession (src/analysis-session.js), whose
// variation tree takes any legal move. Opened from Analyze (result card and move panel of a finished game, a replay),
// from Load game (an imported game opens here directly), and from a finished puzzle ("Analyze this position").
// Fair-play guard: analysisAllowed (src/analysis-tree.js) decides when the buttons exist; never during a live online
// game (as player or spectator), a local or computer game in progress, or an unsolved puzzle. Nothing is sent anywhere.
// ------------------------------------------------------------------------------------------------

/** What is on screen, for the fair-play guard. */
function analysisContext() {
  if (analysisView) return { kind: 'analysis' };
  if (homeView || !session || !session.state) return { kind: 'home' };
  if (rushView) return { kind: 'puzzle', phase: 'play' }; // Puzzle Rush: never an Analyze button
  if (puzzleView) return { kind: 'puzzle', phase: session.revealMore ? 'play' : session.phase };
  if (replayView) return { kind: replayView.imported ? 'imported' : 'replay' };
  if (online) return { kind: 'online', over: Boolean(session.finalState && session.finalState.result) };
  return { kind: vsBot() ? 'computer' : 'local', over: Boolean(session.finalState && session.finalState.result) };
}

/** May an Analyze button be shown now? (Not on the analysis board itself.) */
const canAnalyze = () => !analysisView && analysisAllowed(analysisContext());

/**
 * Opens the analysis board with `record` (a game record whose moves replay through the engine), showing the position
 * `at` moves into it (default: the end; finished and loaded games pass 0, a puzzle's root is its end). Returns false, changing nothing, if the record does not replay.
 */
function openAnalysis(record, { at = null, source = 'imported', prev = null, hidden = 0 } = {}) {
  let next;
  try {
    next = new AnalysisSession(record, { at, source, hidden });
  } catch (e) {
    return false;
  }
  leaveOnline();
  session = next;
  analysisView = { source, prev };
  analysisReview = null;
  analysisReviewArrow = null;
  analysisReviewLegend = false;
  analysisReviewSheet = false;
  session.subscribe(() => {
    selection = null;
    render();
  });
  selection = null;
  pulsePly = session.state.plies;
  dismissedBannerPly = -1;
  setNotice('');
  resignOpen = false;
  abortOpen = false;
  claimShown = '';
  closeOverlays();
  render();
  navGo();
  return true;
}

/** Analyze: the game on screen (finished) goes to the analysis board, at its start (move 0). */
function analyzeCurrent() {
  if (!canAnalyze()) return;
  const ctx = analysisContext();
  if (ctx.kind === 'puzzle') return analyzePuzzle();
  // a finished local or computer game can be returned to with Back (its session is kept)
  const prev = ctx.kind === 'local' || ctx.kind === 'computer' ? { session, kind: 'local', playOnFrom } : null;
  let record = currentRecord();
  const hidden = gameFromPuzzle() ? session.before.length : 0;
  if (hidden) record = { ...record, moves: [...session.before, ...record.moves] }; // the puzzle's game stays history only
  // at the start of the game; the last button goes to the end
  openAnalysis(record, { at: 0, source: hidden ? 'puzzle' : ctx.kind, prev, hidden });
}

/**
 * "Analyze this position" after a puzzle: the puzzle position is the root of the analysis tree, with nothing after it
 * (no solution, nothing of the game it came from). The game up to it is history only (Ko and repetition need it):
 * never listed, stepped to or exported.
 */
function analyzePuzzle() {
  const p = session.puzzle;
  const before = puzzleMoves(p);
  const record = gameRecordFrom({ config: { ...puzzleConfig(p), winPoints: 6 }, moves: before, result: null });
  // the puzzle screen is kept (its session and state: result bar, progress), so Back to puzzles returns to it as it was
  const prev = { kind: 'puzzle', session, view: puzzleView };
  openAnalysis(record, { source: 'puzzle', hidden: before.length, prev });
}

/** Back from the analysis board to the puzzle screen it was opened from, as it was (no opening animation). */
function analysisBackToPuzzle() {
  const prev = analysisView.prev;
  leaveOnline();
  session = prev.session; // its own subscription (startPuzzle) still redraws the page
  puzzleView = prev.view;
  puzzleView.timer = 0;
  if (puzzleOver(session)) puzzleView.card = 'closed'; // the card was seen: the compact result bar keeps its actions
  selection = null;
  lastShownIndex = -1;
  setNotice('');
  render();
}

/** The Back to puzzles button: back in history when the puzzle is the entry below, so Back and Forward stay right. */
function analysisToPuzzles() {
  const prev = analysisView && analysisView.prev;
  if (!prev || prev.kind !== 'puzzle') return;
  const st = typeof history !== 'undefined' && navOk() ? history.state || {} : {};
  if (st.s === 'analysis' && st.back === 'puzzle' && !st.overlay) {
    history.back(); // onPopState restores the puzzle screen
    return;
  }
  analysisBackToPuzzle();
  navGo();
}

/** Leaves the analysis board (its variations go). */
function leaveAnalysis() {
  if (!analysisView) return;
  analysisView = null;
  analysisEngineStop(true); // also ends a review in the worker
  analysisStoppedKey = null;
  analysisExpanded = false;
  analysisReview = null;
  analysisReviewArrow = null;
  analysisReviewLegend = false;
  analysisReviewSheet = false;
}

/** Back from the analysis board to the finished local or computer game it was opened from. */
function analysisBackToGame() {
  const prev = analysisView.prev;
  leaveOnline();
  session = prev.session; // its own subscription (startGame) still redraws the page
  playOnFrom = prev.playOnFrom || null;
  selection = null;
  dismissedBannerPly = -1;
  render();
}

/** Move number text of a node: "3." for the first mover's move, "3…" for the second's when it starts a group. */
function analysisMoveNumber(item, forceDots) {
  const first = item.ply % 2 === 1;
  const n = Math.ceil(item.ply / 2);
  if (first) return `${n}.`;
  return forceDots ? `${n}…` : '';
}

/** The move list of the analysis board: the main line, variations in parentheses on their own indented lines. */
function renderAnalysisMoves() {
  const el = byId('moves');
  const tree = session.tree;
  const items = tree.listItems();
  let html = '<div class="atree">';
  if (analysisFromPuzzle()) {
    // the root: the puzzle position (the game before it is not shown)
    html += `<button type="button" class="mv amv aroot${tree.current === 0 ? ' cur' : ''}" data-node="0">${t('an.puzzleRoot')}</button>`;
  }
  let fresh = true; // the next move starts a line or follows a variation: it shows its number
  for (const it of items) {
    if (it.type === 'open') {
      html += '<div class="avar"><span class="apar">(</span>';
      fresh = true;
    } else if (it.type === 'close') {
      html += '<span class="apar">)</span></div>';
      fresh = true;
    } else {
      const num = analysisMoveNumber(it, fresh);
      fresh = false;
      const cls = ['mv', 'amv', 'by-' + it.player];
      if (it.id === tree.current) cls.push('cur');
      if (!it.game) cls.push('var');
      html +=
        (num ? `<span class="anum">${num}</span>` : '') +
        analysisMoveButton(it, cls);
    }
  }
  html += '</div>';
  if (!items.length) html = (analysisFromPuzzle() ? html : '') + `<p class="muted small anote">${t('an.empty')}</p>`;
  el.innerHTML = html + (analysisFromPuzzle() ? '' : `<p class="muted small anote">${t('an.noExport')}</p>`);
  if (session.index !== lastShownIndex || tree.version !== analysisView.shownVersion) {
    lastShownIndex = session.index;
    analysisView.shownVersion = tree.version;
    const cur = el.querySelector('.cur');
    if (cur) {
      const top = cur.offsetTop - el.offsetTop;
      if (top < el.scrollTop || top + cur.offsetHeight > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, top - el.clientHeight / 2);
    } else el.scrollTop = 0;
  }
}

/** The actions of the analysis board: promote, delete, back to the game line, Play on from here, export. */
function renderAnalysisActions(el) {
  const tree = session.tree;
  const cur = tree.current;
  const onGame = tree.isOnGameLine(cur);
  el.innerHTML =
    playOnButton() +
    `<button type="button" class="anact" id="btn-anpromote"${tree.isOnMainLine(cur) ? ' disabled' : ''}>${t('an.promote')}</button>` +
    `<button type="button" class="anact" id="btn-andelete"${tree.canDelete(cur) ? '' : ' disabled'}>${t('an.delete')}</button>` +
    (analysisFromPuzzle()
      ? analysisView.prev && analysisView.prev.kind === 'puzzle'
        ? `<button type="button" class="anact primary" id="btn-anpuzzles">${t('an.backToPuzzles')}</button>`
        : ''
      : `<button type="button" class="anact" id="btn-angame"${onGame ? ' disabled' : ''}>${t('an.backToGame')}</button>`) +
    exportButtons();
}

/**
 * May the game on screen be reviewed straight from its result card? A finished Classic game with moves (never a
 * puzzle: its analysis board starts at the puzzle position), where Analyze is offered and a worker can run.
 */
const canReviewCurrent = () =>
  canAnalyze() && !puzzleView && session.config.mode === 'basic' && !gameFromPuzzle() && session.finalState.plies > 0 && !botNoWorker;

/** "Review game" on the result card: the analysis board, at the start of the game, with the review already running. */
function reviewCurrent() {
  if (!canReviewCurrent()) return;
  analyzeCurrent();
  if (analysisView) analysisReviewStart();
}

/** The Analyze button for the move panel (icon) or the result card (text; with Review game next to it where possible). */
function analyzeButton(where) {
  if (!canAnalyze()) return '';
  if (where === 'banner')
    return (
      `<button type="button" id="bn-analyze">${t(puzzleView ? 'an.puzzle' : 'an.analyze')}</button>` +
      (canReviewCurrent() ? `<button type="button" id="bn-review">${t('rv.run')}</button>` : '')
    );
  return `<button type="button" id="btn-analyze" title="${t('an.analyze')}" aria-label="${t('an.analyze')}">${ICON_ANALYZE}</button>`;
}

// ------------------------------------------------------------------------------------------------
// Analysis board, engine (ANALYSIS.md): AnalysisJob runs in the computer player's worker (src/bot-worker.js), in time
// slices, until the user stops it, a proof is found, the search finishes, or the safety limit (60 s on a desktop,
// 30 s on a touch device; paused while the tab is hidden). A new position stops the old job; results are kept per
// position (AnalysisCache) for the session. Classic games only. Nothing leaves the browser.
// ------------------------------------------------------------------------------------------------

const analysisCache = new AnalysisCache(400);
let analysisSeq = 0;
let analysisRun = null; // the job in the worker: { id, key, posKey, lines }
let analysisStoppedKey = null; // the user pressed Stop on this position (its key): not restarted until Analyse
let analysisExpanded = false; // phones: the engine strip shows all lines and options

/** The engine settings for this device: {engine, lines, arrows} (settings.analysis keeps only the user's choices). */
const analysisPrefs = () => analysisSettings(settings, { touch: touchFirst() });

function setAnalysisPref(name, value) {
  settings.analysis = { ...(settings.analysis && typeof settings.analysis === 'object' ? settings.analysis : {}), [name]: value };
  saveSettings();
}

/** Why the engine cannot run in the position shown (a translation key), or null if it can. */
function analysisEngineBlock() {
  if (!analysisView) return 'none';
  if (session.config.mode !== 'basic') return 'an.classicOnly';
  if (botNoWorker) return 'an.noWorker';
  if (session.state.result) return 'an.overHere';
  if (session.noMoves) return 'an.noMoves';
  if (analysisReview && analysisReview.status === 'running') return 'an.reviewBusy';
  if (!analysisPrefs().engine) return 'an.engineOff';
  return null;
}

/** The cached analysis of the position shown, or null. */
function analysisShown() {
  return analysisView ? analysisCache.get(analysisPositionKey(session.state)) : null;
}

// What is shown of an analysis waits until it has settled (src/analysis-display.js): one AnalysisSmoother per position
// and number of lines, fed with the cache's snapshot. Kept for the session like the cache, so a position seen before
// shows its analysis again at once.
const analysisSmoothers = new Map();

/** The first result after playing a move of a line that was on the screen (analysisCarry), or null. */
function analysisCarriedOver() {
  const { nodes, current } = session.tree;
  const parent = nodes[nodes[current].parent];
  const before = parent && analysisSmoothers.get(`${analysisPositionKey(parent.state)}#${analysisPrefs().lines}`);
  const posKey = analysisPositionKey(session.state);
  const carried = before ? analysisCarry(before.shown, session.state.last.notation, { posKey }) : null;
  return carried && analysisCache.put(posKey, carried);
}

/** The analysis to show for the position on screen: {live (the newest snapshot), shown (settled, or null)}. */
function analysisDisplayed() {
  const live = analysisShown() || analysisCarriedOver();
  const key = `${analysisPositionKey(session.state)}#${analysisPrefs().lines}`;
  let sm = analysisSmoothers.get(key);
  if (!sm) {
    sm = new AnalysisSmoother(touchFirst() ? ANALYSIS_STABLE.touch : ANALYSIS_STABLE.desktop);
    analysisSmoothers.set(key, sm);
    while (analysisSmoothers.size > 400) analysisSmoothers.delete(analysisSmoothers.keys().next().value);
  }
  if (live && sm.last !== live) sm.update(live);
  return { live, shown: sm.shown };
}

// What a position allows, for the Lines choice: the number of legal moves and the moves that build a King for the
// side to move at once (then only those are shown). Worked out once per position.
const analysisFacts = new Map();
function analysisPositionFacts(state) {
  const key = analysisPositionKey(state);
  let f = analysisFacts.get(key);
  if (!f) {
    const moves = state.result ? [] : legalMoves(state);
    const kingMoves = [];
    for (const m of moves) {
      const next = applyMove(state, m);
      if (next.result && next.result.reason === 'king' && next.result.winner === state.turn) kingMoves.push(next.last.notation);
    }
    f = { legal: moves.length, kingMoves };
    analysisFacts.set(key, f);
    while (analysisFacts.size > 400) analysisFacts.delete(analysisFacts.keys().next().value);
  }
  return f;
}

/** Starts, keeps or stops the engine so that it matches the position shown. Called after every render. */
function analysisEngineSync() {
  const block = analysisEngineBlock();
  const lines = analysisPrefs().lines;
  const posKey = analysisView && session.state ? analysisPositionKey(session.state) : null;
  const key = posKey ? `${posKey}#${lines}` : null;
  const want = !block && key !== analysisStoppedKey && !analysisCache.isFinal(posKey, lines);
  if (analysisRun && (!want || analysisRun.key !== key)) analysisEngineStop(false);
  if (!want || analysisRun) return;
  const worker = botWorkerOrNull();
  if (!worker) return;
  const lim = touchFirst() ? ANALYSIS_LIMITS.touch : ANALYSIS_LIMITS.desktop;
  analysisRun = { id: ++analysisSeq, key, posKey, lines };
  worker.postMessage({
    type: 'analyse',
    id: analysisRun.id,
    posKey,
    state: session.state,
    lines,
    timeMs: lim.timeMs,
    ttMax: lim.ttMax,
    proofNodes: lim.proofNodes,
    proofTableMax: lim.proofTableMax,
  });
  if (typeof document !== 'undefined' && document.hidden) worker.postMessage({ type: 'analysisPause' });
}

/** Stops the job in the worker; `free` also drops its table (the analysis board is left). */
function analysisEngineStop(free) {
  analysisRun = null;
  if (botWorker) botWorker.postMessage({ type: 'analysisStop', free: Boolean(free) });
}

/** A message of the worker about the analysis. */
function onAnalysisAnswer(msg) {
  const run = analysisRun;
  if (!analysisAccept(run, msg)) return; // an old search's last report, or one about another position
  if (msg.type === 'analysisError') {
    analysisRun = null;
    return;
  }
  const data = { ...msg.data, linesAsked: run.lines };
  analysisCache.put(run.posKey, data);
  if (data.stopped) analysisRun = null;
  // a forced King for the side to move here refutes the move that led here: the result kept for the position before
  // learns it, so stepping back never shows that move as good again
  const node = analysisView && data.proof && data.proof.kind === 'win' ? session.tree.nodes[session.tree.current] : null;
  if (node && node.parent >= 0 && analysisPositionKey(node.state) === run.posKey) {
    const move = node.state.last.notation;
    analysisCache.refute(analysisPositionKey(session.tree.nodes[node.parent].state), move, data.proof.n, [move].concat(data.proof.line));
  }
  if (analysisView) renderEngine();
}

/** The tab was hidden or shown: the engine pauses (its time limit counts only searching time). */
function analysisVisibility() {
  if ((analysisRun || (analysisReview && analysisReview.status === 'running')) && botWorker) botWorker.postMessage({ type: document.hidden ? 'analysisPause' : 'analysisResume' });
}

/** A chance (0..1) as a whole percentage, "64". */
const analysisPct = (p) => `${Math.round(p * 100)}`;

/** The text of a line's evaluation (analysisScreen's `ev`): "Red: King in 3", else the side to move's chance. */
const analysisEvalText = (ev) => (ev.kind === 'king' ? t('an.kingFor.' + ev.side, { n: ev.n }) : `${analysisPct(ev.p)} %`);

/** Draws the engine panel, the estimate bar and the arrows. */
function renderEngine() {
  const panel = byId('enginepanel');
  const bar = byId('evalbar');
  const arrows = byId('anarrows');
  if (!analysisView) {
    panel.hidden = true;
    bar.hidden = true;
    analysisSyncArrows(arrows, null, 0);
    return;
  }
  const st = session.state;
  const prefs = analysisPrefs();
  const block = analysisEngineBlock();
  const disp = block ? { live: null, shown: null } : analysisDisplayed();
  const data = disp.shown; // the settled analysis (null while it settles: "Thinking…")
  const live = disp.live; // the newest snapshot (depth and speed in the head)
  const running = Boolean(analysisRun) && analysisRun.posKey === analysisPositionKey(st);
  // the lines (src/analysis-display.js): as many as chosen, different moves, best first, never more than the legal moves;
  // `max` is what the Lines choice can offer here, `pending` the lines still being searched
  const facts = block ? { legal: 0, kingMoves: [] } : analysisPositionFacts(st);
  const pick = analysisScreen(data, { turn: st.turn, wanted: prefs.lines, legal: facts.legal, kingMoves: facts.kingMoves, running, posKey: analysisPositionKey(st) });
  const shownLines = pick.lines;
  const red = pick.red;
  const volatile = !block && red !== null && pick.volatile;
  if (!volatile || analysisVolatileOpen !== analysisPositionKey(st)) analysisVolatileOpen = null;

  // the estimate bar beside the board (desktop) and in the strip (phones): Red from below, as on the board
  const chanceText = pick.label
    ? t((pick.label.kind === 'win' ? 'an.forceWin.' : 'an.allLose.') + pick.label.side, { n: pick.label.n })
    : red !== null ? t('an.chanceAria', { r: analysisPct(red), w: analysisPct(1 - red) }) : '';
  bar.hidden = red === null;
  bar.classList.toggle('proved', Boolean(pick.label)); // a proof is there at once, without the slow slide
  if (red !== null) {
    bar.firstChild.style.height = `${(red * 100).toFixed(1)}%`;
    bar.title = chanceText;
  }

  // Fixed rows (no layout shift, tester feedback): the head (switch, statistics, Analyse/Stop, expand), one status row
  // (the estimate, a proof, "Thinking…" or why the engine is not running), the lines (room for the most lines, each
  // one row, cut off at the end) and the options. The panel's height is set by CSS and never follows its content.
  const stats = !block && live ? t('an.stats', { d: live.depth, k: Math.round(live.nps / 1000) }) : '';
  const note = block ? '' : running ? t('an.searching') : live && live.stopped === 'limit' ? t('an.limitNote') : live && !live.stopped && !live.proof ? t('an.stoppedNote') : '';
  let html = `<div class="enghead"><label class="engtoggle"><input type="checkbox" id="an-engine"${prefs.engine ? ' checked' : ''}${block === 'an.classicOnly' || block === 'an.noWorker' ? ' disabled' : ''}> <span>${t('an.engine')}</span></label>`;
  html += `<span class="engstats muted small">${[stats, note].filter(Boolean).join(' · ')}</span>`;
  if (!block) html += `<button type="button" id="an-run" class="engrun">${running ? t('an.stop') : t('an.start')}</button>`;
  if (!block) html += `<button type="button" id="an-expand" class="engexpand" aria-expanded="${analysisExpanded}" title="${t('an.expand')}" aria-label="${t('an.expand')}">${analysisExpanded ? '▴' : '▾'}</button>`;
  html += '</div><div class="engrow">';
  if (block) html += `<p class="engmsg" id="an-block">${t(block)}</p>`;
  else if (red !== null) {
    // a proof says "Forced win in N" where an estimate says "estimate"
    const word = pick.label ? `<small class="engproof" id="an-proof">${t('an.forcedWin', { n: pick.label.n })}</small>` : `<small class="muted">${t('an.estimate')}</small>`;
    html +=
      `<div class="engest${pick.label ? ' proved' : ''}" role="img" aria-label="${escapeAttr(chanceText)}"${pick.label ? ` title="${escapeAttr(chanceText)}"` : ''}>` +
      `<span class="pr">${analysisPct(red)} %</span><span class="hbar"><i style="width:${(red * 100).toFixed(1)}%"></i></span><span class="pw">${analysisPct(1 - red)} %</span>${word}</div>`;
    // beside the row, not in it: the row is one picture for a screen reader, the marker is a button of its own
    if (volatile) html += `<button type="button" id="an-volatile" class="engvol" title="${escapeAttr(t('an.volatileTitle'))}" aria-expanded="${Boolean(analysisVolatileOpen)}">${t('an.volatile')}</button>`;
  } else if (running) {
    html += `<p class="engmsg thinking" id="an-thinking">${t('an.thinking')}</p>`;
  }
  html += `</div><ol class="englines" title="${t('an.lineTitle')}">`;
  if (!block) {
    shownLines.forEach((l, i) => {
      const why = l.ev.refuted ? t('an.lineLost.' + l.ev.side, { n: l.ev.n }) : '';
      html += `<li class="eline l${i + 1}${why ? ' lost' : ''}"${why ? ` title="${escapeAttr(why)}" aria-label="${escapeAttr(why)}"` : ''}><span class="eev ${l.ev.side}">${analysisEvalText(l.ev)}</span>`;
      l.pv.slice(0, ANALYSIS_LIMITS.pvMoves).forEach((m, j) => {
        html += `<button type="button" class="pvm" data-line="${i}" data-i="${j}">${showNotation(m)}</button>`;
      });
      html += '</li>';
    });
    // a line still being searched keeps its row (same height), so nothing moves when it is filled in
    for (let i = 0; i < pick.pending; i++) html += `<li class="epend muted l${shownLines.length + i + 1}" aria-hidden="true">…</li>`;
    // a single legal move: said in the second line's row, which is free (the rows are there anyway)
    if (facts.legal === 1) html += `<li class="enote muted" id="an-nolines">${t('an.noOtherLines')}</li>`;
  }
  html += '</ol><div class="engopts">';
  if (!block) {
    // engine options only while the engine can run (its row keeps its height, so nothing moves). Lines: up to the number
    // of legal moves; the person's choice is kept and comes back where there are enough.
    const on = Math.min(prefs.lines, pick.max);
    html += `<span class="lab">${t('an.lines')}</span>`;
    for (const n of [1, 2, 3]) {
      const why = facts.legal === 1 && n > 1 ? ` title="${escapeAttr(t('an.noOtherLines'))}"` : '';
      html += `<button type="button" class="engn${n === on ? ' on' : ''}" data-lines="${n}" aria-pressed="${n === on}"${n > pick.max ? ' disabled' : ''}${why}>${n}</button>`;
    }
    html += `<label class="engtoggle"><input type="checkbox" id="an-arrows"${prefs.arrows ? ' checked' : ''}> <span>${t('an.arrows')}</span></label>`;
  }
  html += '</div>';
  // the marker's explanation (a tooltip does not exist on a touch screen): over the lines, so nothing moves
  if (analysisVolatileOpen) html += `<p class="engvolnote" id="an-volnote" role="note">${t('an.volatileTitle')}</p>`;
  panel.innerHTML = html;
  panel.hidden = false;
  panel.classList.toggle('open', analysisExpanded);
  analysisLinesShown = shownLines.map((l) => l.pv.slice(0, ANALYSIS_LIMITS.pvMoves));
  // "Show better move" (game review): that move alone, in the engine's arrow colour, in the position it was asked for
  const better = analysisReviewArrow && analysisReviewArrow.posKey === analysisPositionKey(st) && !selection ? analysisReviewArrow.move : null;
  analysisSyncArrows(arrows, better ? [better] : prefs.arrows && !block && !selection ? pick.arrows : null, st.config.size);
}

let analysisVolatileOpen = null; // the position whose "volatile" explanation is open, or null
let analysisLinesShown = []; // the lines in the panel (notation), for a click on one of their moves

/**
 * The board overlay: an arrow for each line's first move (the first line strongest), "+" on a placement square. Arrows
 * fade in and out (CSS) instead of snapping: a kept move keeps its element, a new one starts transparent, a dropped one
 * fades out and is then removed. `firstMoves` null clears the overlay at once (arrows switched off, a tower selected).
 */
function analysisSyncArrows(layer, firstMoves, n) {
  if (!firstMoves) {
    layer.innerHTML = '';
    return;
  }
  let svg = layer.querySelector('svg');
  if (!svg || svg.dataset.n !== String(n)) {
    const S = n * CELL;
    layer.innerHTML = `<svg viewBox="0 0 ${S} ${S}" data-n="${n}"><defs><marker id="anhead" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="3.2" markerHeight="3.2" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" style="fill: var(--mk-arrow); stroke: none"/></marker>` +
      // the head's halo: the same head on the (wider) halo line, a little larger, so it frames the bright head
      `<marker id="anheadh" viewBox="-2 -2 14 14" refX="5" refY="5" markerWidth="3.06" markerHeight="3.06" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" style="fill: var(--mk-halo); stroke: var(--mk-halo); stroke-width: 2.4; stroke-linejoin: round"/></marker></defs></svg>`;
    svg = layer.querySelector('svg');
  }
  const want = new Map();
  firstMoves.forEach((text, i) => {
    if (text && !want.has(text)) want.set(text, i);
  });
  const fade = !reducedMotion();
  for (const g of [...svg.querySelectorAll('g.anarrow')]) {
    const i = want.get(g.dataset.move);
    if (i === undefined) {
      if (!g.classList.contains('gone')) {
        g.classList.add('gone');
        if (fade) g._gone = setTimeout(() => g.remove(), 400);
        else g.remove();
      }
      continue;
    }
    want.delete(g.dataset.move);
    if (g._gone) clearTimeout(g._gone);
    g._gone = 0;
    g.setAttribute('class', `anarrow a${i + 1}`);
  }
  for (const [text, i] of want) {
    const html = analysisArrowSvg(text, i, n);
    if (!html) continue;
    svg.insertAdjacentHTML('beforeend', html);
    const g = svg.lastElementChild;
    if (fade) {
      g.classList.add('enter');
      g.getBoundingClientRect(); // the transparent start is drawn first, so the change to visible is animated
      requestAnimationFrame(() => g.classList.remove('enter'));
    }
  }
}

/** One engine arrow (SVG text) for the move `text`, the line `i` (0 = best). */
function analysisArrowSvg(text, i, n) {
  const centre = (sq) => {
    const k = squareIndex(sq, n);
    return { x: (k % n) * CELL + CELL / 2, y: (n - 1 - Math.floor(k / n)) * CELL + CELL / 2 };
  };
  const cls = `anarrow a${i + 1}`;
  const place = /^\+([a-h][1-8])$/.exec(text);
  if (place) {
    const c = centre(place[1]);
    const plus = `M${c.x - 13} ${c.y}h26M${c.x} ${c.y - 13}v26`;
    return `<g class="${cls}" data-move="${text}"><circle class="ahalo" cx="${c.x}" cy="${c.y}" r="24"/><path class="ahalo" d="${plus}"/><circle cx="${c.x}" cy="${c.y}" r="24"/><path d="${plus}"/></g>`;
  }
  const m = /^(\d+)?([a-h][1-8])-([a-h][1-8])/.exec(text);
  if (!m) return '';
  const a = centre(m[2]);
  const b = centre(m[3]);
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  // from the tower's edge to just short of the target's centre, so the head does not hide the target tower
  const ends = `x1="${a.x + ux * 18}" y1="${a.y + uy * 18}" x2="${b.x - ux * 22}" y2="${b.y - uy * 22}"`;
  let svg = `<g class="${cls}" data-move="${text}"><line class="ahalo" ${ends} marker-end="url(#anheadh)"/><line ${ends} marker-end="url(#anhead)"/>`;
  if (m[1]) {
    // only the top disks move: how many, in a badge at the start of the arrow
    svg += `<g class="ancount"><circle cx="${a.x}" cy="${a.y}" r="14"/><text x="${a.x}" y="${a.y + 0.5}">${m[1]}</text></g>`;
  }
  return svg + '</g>';
}

// ------------------------------------------------------------------------------------------------
// The person's own drawings (tester feedback): arrows and circles on every board (games, puzzles, analysis, replays; not
// the front page and not Puzzle Rush), in colours of their own (violet, with Shift or Alt cyan), over the engine's gold
// arrows. Mouse: drag with the right button from one square to another for an arrow, right click a square for a circle;
// the same again removes it. Touch: the pencil above the board turns drawing on (moves are off meanwhile): drag for an
// arrow, tap for a circle. A left click or a tap on the board (pencil off) and "Clear drawings" remove those shown.
// Drawings belong to the position they were made on. A move in a game or a puzzle drops them all; on the analysis board
// they stay with their position while the board is open. They live in this variable only: never stored, exported or sent.
// ------------------------------------------------------------------------------------------------

const drawings = new Map(); // position key -> {arrows: Map 'c3>d4' -> colour, circles: Map 'c3' -> colour}; colour 1 or 2
let drawMode = false; // the pencil is on
let drawStart = null; // {sq, id, colour}: a drawing gesture started on this square (pointer id)
let drawSession = null; // the session the drawings belong to
let drawPly = ''; // its newest move, when it is not the analysis board: another one drops the drawings

/** A board that can be drawn on is shown. */
const drawBoard = () => Boolean(session && session.state && !homeView && !rushView);
/** The drawings of the position shown, or undefined. */
const drawingsShown = () => (drawBoard() ? drawings.get(analysisPositionKey(session.state)) : undefined);

/** Called on every render: another game, or a move in a game or puzzle (by anyone, also a take-back), drops the drawings. */
function drawingsSync() {
  const n = session.moves ? session.moves.length : 0;
  const ply = analysisView ? '' : `${n}:${n ? session.moves[n - 1].notation : ''}`;
  if (session !== drawSession) drawMode = false;
  else if (ply === drawPly) return;
  drawSession = session;
  drawPly = ply;
  drawStart = null;
  drawings.clear();
}

/** Removes the drawings of the position shown. True if there were any. */
function clearDrawings() {
  if (!drawingsShown()) return false;
  drawings.delete(analysisPositionKey(session.state));
  renderDrawings();
  return true;
}

/** The pencil: drawing on or off. */
function toggleDrawMode() {
  drawMode = !drawMode && drawBoard();
  drawStart = null;
  if (drawMode) selection = null;
  render();
}

/** The board square under a point of the screen, or null. */
function drawSquareAt(x, y) {
  const el = document.elementFromPoint(x, y);
  const cell = el && el.closest ? el.closest('#board .cell') : null;
  return cell ? cell.dataset.sq : null;
}

/** pointerdown on the board and pointerup anywhere: a drawing gesture (right button, or the pencil). */
function onDrawPointer(e) {
  if (!drawBoard() || puzzleIntroPlaying()) return;
  if (e.type === 'pointerdown') {
    const pen = drawMode && e.button === 0;
    if (e.button !== 2 && !pen) return;
    const sq = drawSquareAt(e.clientX, e.clientY);
    if (!sq) return;
    drawStart = { sq, id: e.pointerId, colour: e.shiftKey || e.altKey ? 2 : 1 };
    if (pen) e.preventDefault();
    return;
  }
  const start = drawStart;
  if (!start || e.pointerId !== start.id) return;
  drawStart = null;
  const sq = drawSquareAt(e.clientX, e.clientY);
  if (sq) toggleDrawing(start.sq, sq, start.colour);
}

/** Draws an arrow from `from` to `to` (a circle when they are the same square), or removes it if it is there in this colour. */
function toggleDrawing(from, to, colour = 1) {
  const key = analysisPositionKey(session.state);
  const d = drawings.get(key) || { arrows: new Map(), circles: new Map() };
  const set = from === to ? d.circles : d.arrows;
  const item = from === to ? from : `${from}>${to}`;
  if (set.get(item) === colour) set.delete(item);
  else set.set(item, colour);
  if (d.arrows.size || d.circles.size) drawings.set(key, d);
  else drawings.delete(key);
  renderDrawings();
}

/** The drawings of the position shown (#andraw, over the board, takes no clicks), and the pencil and Clear buttons. */
function renderDrawings() {
  const layer = byId('andraw');
  const can = drawBoard();
  const d = drawingsShown();
  byId('board').classList.toggle('drawing', can && drawMode);
  byId('drawtools').hidden = !can;
  byId('btn-anpen').classList.toggle('on', drawMode);
  byId('btn-anpen').setAttribute('aria-pressed', String(drawMode));
  byId('btn-anclear').disabled = !d;
  if (!d) {
    layer.innerHTML = '';
    return;
  }
  const n = session.state.config.size;
  const S = n * CELL;
  const centre = (sq) => {
    const k = squareIndex(sq, n);
    return { x: (k % n) * CELL + CELL / 2, y: (n - 1 - Math.floor(k / n)) * CELL + CELL / 2 };
  };
  const head = (c) =>
    `<marker id="anuhead${c}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="3" markerHeight="3" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" style="fill: var(--mk-draw${c === 2 ? '-2' : ''})"/></marker>`;
  let svg =
    `<svg viewBox="0 0 ${S} ${S}"><defs>${head(1)}${head(2)}` +
    `<marker id="anuheadh" viewBox="-2 -2 14 14" refX="5" refY="5" markerWidth="2.8" markerHeight="2.8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" style="fill: var(--mk-halo); stroke: var(--mk-halo); stroke-width: 2.4; stroke-linejoin: round"/></marker></defs>`;
  for (const [sq, colour] of d.circles) {
    const c = centre(sq);
    svg += `<circle class="uhalo" cx="${c.x}" cy="${c.y}" r="${CELL * 0.43}"/><circle class="ucircle c${colour}" data-sq="${sq}" cx="${c.x}" cy="${c.y}" r="${CELL * 0.43}"/>`;
  }
  for (const [item, colour] of d.arrows) {
    const [from, to] = item.split('>');
    const a = centre(from);
    const b = centre(to);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    const ends = `x1="${a.x + ux * 14}" y1="${a.y + uy * 14}" x2="${b.x - ux * 26}" y2="${b.y - uy * 26}"`;
    svg += `<line class="uhalo" ${ends} marker-end="url(#anuheadh)"/><line class="uarrow c${colour}" data-move="${item}" ${ends} marker-end="url(#anuhead${colour})"/>`;
  }
  layer.innerHTML = svg + '</svg>';
}

/** A click in the engine panel. */
function onEngineClick(e) {
  const b = e.target.closest('button, input');
  if (!b || !analysisView) return;
  if (b.id === 'an-volatile') {
    analysisVolatileOpen = analysisVolatileOpen ? null : analysisPositionKey(session.state);
    renderEngine();
    byId('an-volatile')?.focus();
  } else if (b.id === 'an-run') {
    const lines = analysisPrefs().lines;
    const key = `${analysisPositionKey(session.state)}#${lines}`;
    if (analysisRun) {
      analysisStoppedKey = key;
      analysisEngineStop(false);
    } else {
      analysisStoppedKey = null;
      // a finished or stopped analysis of this position starts again from the beginning (deeper with the kept table)
      if (analysisCache.isFinal(analysisPositionKey(session.state), lines)) analysisCache.map.delete(analysisPositionKey(session.state));
    }
    render();
  } else if (b.id === 'an-expand') {
    analysisExpanded = !analysisExpanded;
    render();
  } else if (b.dataset.lines) {
    setAnalysisPref('lines', Number(b.dataset.lines));
    render();
  } else if (b.classList.contains('pvm')) {
    const line = analysisLinesShown[Number(b.dataset.line)];
    if (line) session.playLine(line.slice(0, Number(b.dataset.i) + 1));
  }
}

function onEngineChange(e) {
  if (e.target.id === 'an-engine') {
    setAnalysisPref('engine', e.target.checked);
    if (!e.target.checked) analysisExpanded = false; // nothing more to show
    analysisStoppedKey = null;
    render();
  } else if (e.target.id === 'an-arrows') {
    setAnalysisPref('arrows', e.target.checked);
    render();
  }
}

// ------------------------------------------------------------------------------------------------
// Analysis board, game review (ANALYSIS.md, "Game review"): the engine goes over every position of the game line in
// the worker (src/analysis-review.js AnalysisReviewJob, the same search at depth 5 as the estimate curve was fitted
// at, and the solver for forced Kings within 3 moves); analysisClassifyReview marks the moves. Classic games, finished
// or loaded; not from a puzzle. The live engine is paused while it runs. Nothing is stored or sent anywhere, and the
// marks are not exported.
// ------------------------------------------------------------------------------------------------

let analysisReview = null; // {id, status: 'running' | 'done', total, got, positions, marks, chances, counts, byNode, ms}
let analysisReviewSeq = 0;
let analysisReviewArrow = null; // "Show better move": {posKey, move}, drawn in the engine's arrow colour there
let analysisReviewLegend = false; // the legend ("?") is open
let analysisReviewSheet = false; // below 1100 px: the review panel is open as a bottom sheet (from the review strip)

/**
 * Why this analysis board cannot be reviewed (a translation key), or null if it can: Classic only, not opened from a
 * puzzle (its root is the puzzle position), a game line with moves, a worker available. A live game never gets here:
 * the analysis board is not reachable during one ("Fair-play rules").
 */
function analysisReviewBlock() {
  if (!analysisView || !session || !session.tree) return 'none';
  if (analysisFromPuzzle()) return 'rv.na.puzzle';
  if (session.config.mode !== 'basic') return 'rv.na.classic';
  if (session.tree.gameLine.length <= 1) return 'rv.na.noMoves';
  if (botNoWorker) return 'rv.na.noWorker';
  return null;
}

/** May this board be reviewed? Classic, a game line with moves, not opened from a puzzle, a worker available. */
function analysisReviewAllowed() {
  return analysisReviewBlock() === null;
}

/** "Review game": the positions of the game line go to the worker; the live engine stops until the review is over. */
function analysisReviewStart() {
  if (!analysisReviewAllowed() || (analysisReview && analysisReview.status === 'running')) return;
  const worker = botWorkerOrNull();
  if (!worker) return;
  analysisEngineStop(false);
  const tree = session.tree;
  const states = tree.gameLine.map((id) => tree.nodes[id].state);
  const touch = touchFirst();
  analysisReview = { id: ++analysisReviewSeq, status: 'running', total: states.length, got: 0, positions: [], marks: [], chances: [], counts: null, byNode: new Map(), ms: 0 };
  analysisReviewArrow = null;
  worker.postMessage({
    type: 'review',
    id: analysisReview.id,
    states,
    proofNodes: touch ? ANALYSIS_REVIEW.proofNodes.touch : ANALYSIS_REVIEW.proofNodes.desktop,
    ttMax: touch ? ANALYSIS_REVIEW.ttMax.touch : ANALYSIS_REVIEW.ttMax.desktop,
    positionMs: touch ? ANALYSIS_REVIEW.positionMs.touch : ANALYSIS_REVIEW.positionMs.desktop,
  });
  if (typeof document !== 'undefined' && document.hidden) worker.postMessage({ type: 'analysisPause' });
  render();
}

/** Cancel: the review stops and its partial results go; the live engine comes back. */
function analysisReviewCancel() {
  if (!analysisReview) return;
  if (botWorker) botWorker.postMessage({ type: 'reviewStop' });
  analysisReview = null;
  analysisReviewArrow = null;
  render();
}

/** The marks from the positions received so far (they arrive in order, so the marks fill in from the start). */
function analysisReviewClassify() {
  const r = analysisReview;
  const tree = session.tree;
  const positions = r.positions.slice(0, r.got);
  const moves = tree.gameLine.slice(1, r.got).map((id) => ({ notation: tree.nodes[id].state.last.notation, player: tree.nodes[id].state.last.player }));
  const out = analysisClassifyReview(positions, moves);
  r.marks = out.marks;
  r.chances = out.chances;
  r.counts = analysisReviewCounts(out.marks);
  r.byNode = new Map();
  out.marks.forEach((m, i) => r.byNode.set(tree.gameLine[i + 1], m));
}

/** A message of the worker about the review. */
function onReviewAnswer(msg) {
  const r = analysisReview;
  if (!r || msg.id !== r.id || !analysisView) return;
  if (msg.type === 'reviewError') {
    analysisReview = null;
    setNotice(t('rv.failed'));
  } else if (msg.type === 'reviewPosition') {
    r.positions[msg.i] = msg.pos;
    while (r.got < r.total && r.positions[r.got]) r.got++;
    analysisReviewClassify();
  } else if (msg.type === 'reviewDone') {
    r.status = 'done';
    r.ms = msg.ms;
    r.got = r.total;
    analysisReviewClassify();
  }
  render();
}

/** The review's mark of a node of the game line, or null. */
function analysisReviewMark(nodeId) {
  if (!analysisReview || !analysisReview.byNode) return null;
  const m = analysisReview.byNode.get(nodeId);
  return m && m.kind ? m : null;
}

/**
 * Draws the review panel and the review strip. Fixed rows in both, so nothing moves when the results arrive. From
 * 1100 px the panel is a column of its own left of the board, there on every analysis board (with the reason when this
 * one cannot be reviewed), so the board never shifts. Narrower, the strip under the board holds Review game, the
 * progress and then the counts with Previous / Next mistake, and the panel opens from it as a bottom sheet.
 */
function renderReview() {
  const panel = byId('reviewpanel');
  if (!analysisView || !session || !session.tree) {
    analysisReviewSheet = false;
    panel.hidden = true;
    panel.innerHTML = '';
    panel.classList.remove('open');
    renderReviewStrip();
    return;
  }
  panel.hidden = false;
  panel.classList.toggle('open', analysisReviewSheet);
  const block = analysisReviewBlock();
  const r = block ? null : analysisReview;
  const help = block ? '' : `<button type="button" id="rv-help" class="rvicon rvhelp" aria-expanded="${analysisReviewLegend}" title="${escapeAttr(t('rv.legend'))}" aria-label="${escapeAttr(t('rv.legend'))}">?</button>`;
  const close = `<button type="button" id="rv-close" class="rvicon rvclose" title="${escapeAttr(t('btn.close'))}" aria-label="${escapeAttr(t('btn.close'))}">×</button>`;
  let html = `<div class="rvtitle"><h2>${t('rv.aria')}</h2>${help}${close}</div>`;
  let head;
  if (block) head = `<button type="button" id="rv-run" class="rvrun rvgo" disabled aria-describedby="rv-why">${t('rv.run')}</button>`;
  else if (!r) head = `<button type="button" id="rv-run" class="rvrun rvgo">${t('rv.run')}</button>`;
  else if (r.status === 'running') {
    const pct = Math.round((100 * r.got) / Math.max(1, r.total));
    head =
      `<span class="rvprog" role="progressbar" aria-valuemin="0" aria-valuemax="${r.total}" aria-valuenow="${r.got}" aria-label="${escapeAttr(t('rv.progress', { done: r.got, total: r.total }))}"><i style="width:${pct}%"></i></span>` +
      `<span class="rvpct muted small">${escapeAttr(t('rv.progress', { done: r.got, total: r.total }))}</span>` +
      `<button type="button" id="rv-cancel" class="rvrun">${t('rv.cancel')}</button>`;
  } else head = analysisReviewSummary(r);
  html += `<div class="rvhead">${head}</div>`;
  if (block) html += `<div class="rvbody"><p class="rvintro rvwhy muted small" id="rv-why">${t(block)}</p></div>`;
  else if (!r) html += `<div class="rvbody"><p class="rvintro muted small">${t('rv.intro')} ${t('rv.privacy')}</p></div>`;
  else {
    // the move shown: its mark in words (or the better move drawn here), and what can be shown of it
    const tree = session.tree;
    const mark = analysisReviewMark(tree.current);
    const here = analysisReviewArrow && analysisReviewArrow.posKey === analysisPositionKey(session.state) ? analysisReviewArrow.move : null;
    let line = '';
    if (mark) line = `${analysisReviewSymbol(mark)}<span>${escapeAttr(analysisReviewWords(mark))}</span>`;
    else if (here) line = `<span>${escapeAttr(t('rv.betterHere', { m: showNotation(here) }))}</span>`;
    html +=
      `<div class="rvbody">${analysisReviewGraph()}` +
      `<p class="rvmark" id="rv-mark">${line}</p>` +
      `<div class="rvacts">${analysisReviewJump(-1)}<button type="button" id="rv-better" class="rvrun rvact"${mark && mark.better ? '' : ' disabled'}>${t('rv.better')}</button>` +
      `<button type="button" id="rv-line" class="rvrun rvact"${mark && mark.line && mark.line.length ? '' : ' disabled'}>${t('rv.line')}</button>${analysisReviewJump(1)}</div></div>`;
  }
  if (analysisReviewLegend && !block) html += analysisReviewLegendHtml();
  panel.innerHTML = html;
  renderReviewStrip();
}

/**
 * The review strip (below 1100 px, under the board): one row of fixed height. Before the review: Review game and the
 * details button; while it runs: the progress and Cancel; after it: the counts for each side (a button that opens the
 * details sheet) and Previous / Next mistake. Where the board cannot be reviewed: the button disabled, with the reason.
 */
function renderReviewStrip() {
  const strip = byId('reviewstrip');
  if (!analysisView || !session || !session.tree) {
    strip.hidden = true;
    strip.innerHTML = '';
    return;
  }
  strip.hidden = false;
  const block = analysisReviewBlock();
  const r = block ? null : analysisReview;
  const more = (label) =>
    `<button type="button" id="rs-more" class="rvicon rsmore" aria-expanded="${analysisReviewSheet}" aria-controls="reviewpanel" title="${escapeAttr(label)}" aria-label="${escapeAttr(label)}">` +
    `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 10.5 8 5.5l5 5"/></svg></button>`;
  let html;
  if (block) html = `<button type="button" id="rs-run" class="rvrun rvgo" disabled aria-describedby="rs-why">${t('rv.run')}</button><span class="rswhy muted small" id="rs-why">${t(block)}</span>`;
  else if (!r) html = `<button type="button" id="rs-run" class="rvrun rvgo">${t('rv.run')}</button><span class="rswhy muted small">${t('rv.short')}</span>${more(t('rv.details'))}`;
  else if (r.status === 'running') {
    const pct = Math.round((100 * r.got) / Math.max(1, r.total));
    const words = t('rv.progress', { done: r.got, total: r.total });
    html =
      `<span class="rvprog" role="progressbar" aria-valuemin="0" aria-valuemax="${r.total}" aria-valuenow="${r.got}" aria-label="${escapeAttr(words)}"><i style="width:${pct}%"></i></span>` +
      `<span class="rvpct muted small">${r.got} / ${r.total}</span>` +
      `<button type="button" id="rs-cancel" class="rvrun">${t('rv.cancel')}</button>`;
  } else {
    html =
      `<button type="button" id="rs-sum" class="rssum" aria-expanded="${analysisReviewSheet}" aria-controls="reviewpanel" title="${escapeAttr(t('rv.details'))}">${analysisReviewSummary(r, 'rs')}` +
      `<svg class="rschev" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 10.5 8 5.5l5 5"/></svg><span class="vh">${t('rv.details')}</span></button>` +
      analysisReviewJump(-1, 'rs') +
      analysisReviewJump(1, 'rs');
  }
  strip.innerHTML = html;
  strip.classList.toggle('done', Boolean(r && r.status === 'done'));
}

/** Opens or closes the review details as a bottom sheet (below 1100 px); focus goes into it and back. */
function setReviewSheet(open) {
  if (open && !(analysisView && session && session.tree)) return;
  analysisReviewSheet = open;
  if (open) setMovesSheet(false);
  renderReview();
  renderMovesSheet(); // the backdrop is shared with the Moves sheet
  const focus = byId(open ? 'rv-close' : analysisReview && analysisReview.status === 'done' ? 'rs-sum' : 'rs-more');
  if (focus && focus.offsetParent !== null) focus.focus({ preventScroll: true });
}

/**
 * The graph of the review: Red's estimated chance after every move of the game (Red from below, as the estimate bar),
 * the marked moves on it (symbol and colour), the move shown as a line. Fixed height; a click goes to that move.
 */
function analysisReviewGraph() {
  const r = analysisReview;
  const tree = session.tree;
  const last = r.total - 1; // positions 0..last
  const W = Math.max(1, last);
  const ys = [];
  let prev = 0.5;
  for (let i = 0; i < r.got && i < r.chances.length; i++) {
    const c = typeof r.chances[i] === 'number' ? r.chances[i] : prev;
    prev = c;
    ys.push(100 - 100 * c);
  }
  let svg = `<svg viewBox="0 0 ${W} 100" preserveAspectRatio="none" aria-hidden="true"><rect class="rvgw" x="0" y="0" width="${W}" height="100"/>`;
  if (ys.length) {
    const pts = ys.map((y, i) => `${i} ${y.toFixed(2)}`).join(' L');
    svg += `<path class="rvgr" d="M0 100 L${pts} L${ys.length - 1} 100 Z"/><path class="rvgl" d="M${pts}"/>`;
  }
  svg += `<line class="rvgmid" x1="0" y1="50" x2="${W}" y2="50"/>`;
  const at = tree.gameLine.indexOf(tree.gameLineAncestor ? tree.gameLineAncestor(tree.current) : tree.current);
  if (at >= 0) svg += `<line class="rvgcur" x1="${at}" y1="0" x2="${at}" y2="100"/>`;
  svg += '</svg>';
  let marks = '';
  for (const m of r.marks) {
    if (!m.kind || m.ply >= ys.length) continue;
    const words = `${moveTitle(m.player, m.ply)}, ${m.notation}: ${analysisReviewWords(m)}`;
    marks +=
      `<button type="button" class="rvgm" data-ply="${m.ply}" style="left:${((100 * m.ply) / W).toFixed(2)}%;top:${Math.min(86, Math.max(14, ys[m.ply])).toFixed(2)}%" ` +
      `title="${escapeAttr(words)}" aria-label="${escapeAttr(words)}" data-rvtip="${escapeAttr(words)}">${analysisReviewSymbol(m)}</button>`;
  }
  return `<div class="rvgraph" id="rv-graph" role="group" aria-label="${escapeAttr(t('rv.graphAria'))}">${svg}${marks}<span class="rvgtip" id="rv-gtip" hidden></span></div>`;
}

/** The summary: for each side the number of each mark (symbol and number; the words in the title and label). */
function analysisReviewSummary(r, where = 'rv') {
  const kinds = [
    ['inaccuracy', 'inaccuracy'],
    ['mistake', 'mistake'],
    ['blunder', 'blunder'],
    ['king', 'allowed'],
  ];
  const side = (c) =>
    `<span class="rvside" role="group" aria-label="${escapeAttr(t('rv.sumSide.' + c))}">${moverDisc(c)}` +
    kinds
      .map(([k, kind]) => {
        const words = `${t('rv.sumSide.' + c)}: ${t('rv.kind.' + k)} ${r.counts[c][k]}`;
        return `<span class="rvcount${r.counts[c][k] ? '' : ' zero'}" title="${escapeAttr(words)}" aria-label="${escapeAttr(words)}" data-rvtip="${escapeAttr(words)}">${analysisReviewSymbol({ kind })}<b>${r.counts[c][k]}</b></span>`;
      })
      .join('') +
    '</span>';
  if (where === 'rs') return `<span class="rvsum">${side('r')}${side('w')}</span>`; // inside the strip's button (its title says what it opens)
  return `<span class="rvsum" id="rv-sum" title="${escapeAttr(t('rv.doneIn', { s: Math.max(1, Math.round(r.ms / 1000)) }))}">${side('r')}${side('w')}</span>`;
}

/** The game line's position of the move shown (a variation counts as the game move it branches from). */
function analysisReviewAt() {
  const tree = session.tree;
  return tree.depth(tree.gameLineAncestor(tree.current));
}

/** "Previous mistake" (dir -1) / "Next mistake" (+1): to the marked move before or after the move shown. */
function analysisReviewJump(dir, where = 'rv') {
  const target = analysisReview ? analysisReviewStep(analysisReview.marks, analysisReviewAt(), dir) : null;
  const label = t(dir < 0 ? 'rv.prev' : 'rv.next');
  const icon = dir < 0 ? '<path d="M11 2v12L3 8z"/>' : '<path d="M5 2v12l8-6z"/>';
  return `<button type="button" class="rvicon rvjump" id="${where}-${dir < 0 ? 'prev' : 'next'}" data-ply="${target === null ? '' : target}" title="${escapeAttr(label)}" aria-label="${escapeAttr(label)}"${target === null ? ' disabled' : ''}><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">${icon}</svg></button>`;
}

/** The game-line position under a pointer on the graph (0 = the start), or null. */
function analysisReviewGraphIndex(e) {
  const g = byId('rv-graph');
  if (!g || !analysisReview) return null;
  const box = g.getBoundingClientRect();
  const W = Math.max(1, analysisReview.total - 1);
  const i = Math.round(((e.clientX - box.left) / Math.max(1, box.width)) * W);
  return Math.max(0, Math.min(analysisReview.got - 1, i));
}

/** Hover on the graph: the move and the estimate there, in a label inside the graph's box (nothing moves). */
function analysisReviewGraphHover(e) {
  const tip = byId('rv-gtip');
  if (!tip) return;
  const i = e.type === 'pointerleave' ? null : analysisReviewGraphIndex(e);
  const c = i === null ? null : analysisReview.chances[i];
  if (i === null || typeof c !== 'number') {
    tip.hidden = true;
    return;
  }
  const st = session.tree.nodes[session.tree.gameLine[i]].state;
  const move = i > 0 && st.last ? `${moveTitle(st.last.player, i)}, ${st.last.notation}` : t('nav.first');
  tip.textContent = `${move} · ${t('an.chanceAria', { r: analysisPct(c), w: analysisPct(1 - c) })}`;
  tip.hidden = false;
}

/** "Show better move": back to the position before the marked move, with the engine's preferred move as an arrow. */
function analysisReviewShowBetter() {
  const tree = session.tree;
  const mark = analysisReviewMark(tree.current);
  if (!mark || !mark.better) return;
  const parent = tree.nodes[tree.current].parent;
  analysisReviewArrow = { posKey: analysisPositionKey(tree.nodes[parent].state), move: mark.better };
  session.gotoNode(parent);
}

/**
 * "Show the line" (proven marks): the solver's line becomes a variation in the tree (from the position after the move
 * for "allowed", before it for "missed"), and the board shows its first move; the right arrow steps along it.
 */
function analysisReviewShowLine() {
  const tree = session.tree;
  const mark = analysisReviewMark(tree.current);
  if (!mark || !mark.line || !mark.line.length) return;
  const from = mark.lineFrom === 'before' ? tree.nodes[tree.current].parent : tree.current;
  if (from !== tree.current) tree.goto(from);
  const depth = tree.depth(from);
  if (!session.playLine(mark.line)) {
    render();
    return;
  }
  session.gotoNode(tree.path()[depth + 1]);
}

/** The badge on the board: the symbol of the move shown, on its destination square (game review). */
function renderReviewBadge() {
  const layer = byId('anreview');
  const mark = analysisView && session.state && session.tree ? analysisReviewMark(session.tree.current) : null;
  const last = session && session.state && session.state.last;
  if (!mark || !last || !last.move || !last.move.to) {
    layer.innerHTML = '';
    return;
  }
  const n = session.state.config.size;
  const k = squareIndex(last.move.to, n);
  const x = (k % n) * CELL + 25;
  const y = (n - 1 - Math.floor(k / n)) * CELL + CELL - 25;
  const proven = analysisReviewProven(mark.kind);
  const inner = proven
    ? `<path transform="translate(${x - 12} ${y - 12}) scale(1.5)" d="M1.5 4.5l3.6 3L8 2.5l2.9 5 3.6-3-1.3 8.2H2.8z M2.8 13.2h10.4v1.6H2.8z"/>`
    : `<text x="${x}" y="${y + 1}">${ANALYSIS_REVIEW_SYMBOLS[mark.kind]}</text>`;
  layer.innerHTML = `<svg viewBox="0 0 ${n * CELL} ${n * CELL}"><g class="rvbadge ${analysisReviewClass(mark.kind)}" data-kind="${mark.kind}"><title>${escapeAttr(analysisReviewWords(mark))}</title><circle cx="${x}" cy="${y}" r="20"/>${inner}</g></svg>`;
}

/** A move of the analysis tree as a button; a reviewed move of the game line carries its mark (symbol and words). */
function analysisMoveButton(it, cls) {
  const mark = it.game ? analysisReviewMark(it.id) : null;
  let title = moveTitle(it.player, it.ply);
  if (mark) {
    cls.push('rvmarked');
    title += ` · ${analysisReviewWords(mark)}`;
  }
  const tip = mark ? ` data-rvtip="${escapeAttr(analysisReviewWords(mark))}" aria-label="${escapeAttr(`${title}: ${it.notation}`)}"` : '';
  return `<button type="button" class="${cls.join(' ')}" data-node="${it.id}" title="${escapeAttr(title)}"${tip}>${moverDisc(it.player)}${showNotation(it.notation)}${mark ? analysisReviewSymbol(mark) : ''}</button>`;
}

/** The text symbol of a percentage label; the proven marks have the crown. */
const ANALYSIS_REVIEW_SYMBOLS = { inaccuracy: '?!', mistake: '?', blunder: '??' };
const ICON_CROWN = '<svg class="rvcrown" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 4.5l3.6 3L8 2.5l2.9 5 3.6-3-1.3 8.2H2.8z"/><rect x="2.8" y="13.2" width="10.4" height="1.6"/></svg>';

/** The CSS class of a mark's colour (always shown together with its symbol). */
const analysisReviewClass = (kind) => (analysisReviewProven(kind) ? 'rv-king' : `rv-${kind}`);

/** A mark's symbol as HTML (colour and symbol together; the words are in the title or label around it). */
function analysisReviewSymbol(mark, extra = '') {
  const inner = analysisReviewProven(mark.kind) ? ICON_CROWN : ANALYSIS_REVIEW_SYMBOLS[mark.kind];
  return `<span class="rvsym ${analysisReviewClass(mark.kind)}${extra}" aria-hidden="true">${inner}</span>`;
}

/** A mark in words: "Blunder: the estimated chance fell 38 points", "Allowed a forced King in 2 moves". */
function analysisReviewWords(mark) {
  if (mark.kind === 'allowed') return t('rv.allowed', { n: mark.n });
  if (mark.kind === 'missed') return t('rv.missed', { n: mark.n }) + (mark.alsoAllowed ? `, ${t('rv.alsoAllowed', { n: mark.alsoAllowed })}` : '');
  return t('rv.drop', { kind: t('rv.kind.' + mark.kind), n: Math.round(mark.drop) });
}

/** The legend (the "?" button): every symbol in words, with the thresholds and the solver's limit. */
function analysisReviewLegendHtml() {
  const th = ANALYSIS_REVIEW.thresholds;
  const row = (kind, text) => `<li>${analysisReviewSymbol({ kind })}<b>${t('rv.kind.' + kind)}</b><span>${text}</span></li>`;
  return (
    `<div class="rvlegend" id="rv-legend" role="dialog" aria-label="${escapeAttr(t('rv.legend'))}"><div class="rvleghead"><b>${t('rv.legend')}</b>` +
    `<button type="button" id="rv-legclose" class="rvicon" title="${escapeAttr(t('rv.legendClose'))}" aria-label="${escapeAttr(t('rv.legendClose'))}">×</button></div><ul>` +
    row('inaccuracy', t('rv.leg.range', { a: th.inaccuracy, b: th.mistake - 1 })) +
    row('mistake', t('rv.leg.range', { a: th.mistake, b: th.blunder - 1 })) +
    row('blunder', t('rv.leg.more', { a: th.blunder })) +
    row('allowed', t('rv.leg.allowed')) +
    row('missed', t('rv.leg.missed')) +
    `</ul><p class="muted small">${t('rv.leg.note', { n: ANALYSIS_REVIEW.proofMaxN })}` +
    (analysisReview && analysisReview.status === 'done' ? ` ${t('rv.doneIn', { s: Math.max(1, Math.round(analysisReview.ms / 1000)) })}.` : '') +
    `</p></div>`
  );
}

// Long press on a touch screen (a title is never shown there): a marked move, a symbol or a graph mark says its mark
// in words in the notice line, and the press does not also count as a tap.
let analysisReviewPress = null; // {el, timer, fired}
function analysisReviewPressStart(e) {
  if (e.pointerType !== 'touch') return;
  const el = e.target.closest && e.target.closest('[data-rvtip]');
  if (!el) return;
  analysisReviewPressEnd();
  const press = { el, fired: false, timer: 0, x: e.clientX, y: e.clientY };
  press.timer = setTimeout(() => {
    press.fired = true;
    setNotice(el.dataset.rvtip, true);
  }, 500);
  analysisReviewPress = press;
}
function analysisReviewPressEnd() {
  if (analysisReviewPress && !analysisReviewPress.fired) {
    clearTimeout(analysisReviewPress.timer);
    analysisReviewPress = null;
  }
}
function analysisReviewPressClick(e) {
  const p = analysisReviewPress;
  if (p && p.fired) {
    analysisReviewPress = null;
    if (p.el.contains(e.target)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }
}

/** A click in the review panel. */
function onReviewClick(e) {
  const b = e.target.closest('button');
  if (!analysisView) return;
  if (!b || b.classList.contains('rvgm')) {
    // the graph: a mark, or any point, goes to that move of the game
    const ply = b ? Number(b.dataset.ply) : e.target.closest('#rv-graph') ? analysisReviewGraphIndex(e) : null;
    if (ply !== null && analysisReview) session.gotoNode(session.tree.gameLine[ply]);
    return;
  }
  if (b.id === 'rv-run') analysisReviewStart();
  else if (b.id === 'rv-close') setReviewSheet(false);
  else if (b.id === 'rv-cancel') analysisReviewCancel();
  else if (b.classList.contains('rvjump') && b.dataset.ply) session.gotoNode(session.tree.gameLine[Number(b.dataset.ply)]);
  else if (b.id === 'rv-better') analysisReviewShowBetter();
  else if (b.id === 'rv-line') analysisReviewShowLine();
  else if (b.id === 'rv-help' || b.id === 'rv-legclose') {
    analysisReviewLegend = !analysisReviewLegend;
    renderReview();
    const focus = byId(analysisReviewLegend ? 'rv-legclose' : 'rv-help');
    if (focus) focus.focus();
  }
}

/** A click in the review strip (below 1100 px). */
function onReviewStripClick(e) {
  const b = e.target.closest('button');
  if (!b || !analysisView) return;
  if (b.id === 'rs-run') analysisReviewStart();
  else if (b.id === 'rs-cancel') analysisReviewCancel();
  else if (b.id === 'rs-more' || b.id === 'rs-sum') setReviewSheet(!analysisReviewSheet);
  else if (b.classList.contains('rvjump') && b.dataset.ply) session.gotoNode(session.tree.gameLine[Number(b.dataset.ply)]);
}

function onServerEvent(msg) {
  const me = session.localPlayer;
  const player = me === 'r' || me === 'w';
  if (msg.type === 'error' && msg.about === 'join' && /^NAME_/.test(msg.code) && player) {
    // the server did not accept our name and seated us under a guest name; the snapshot with it came first
    setNotice(`${errText(msg.code)} ${t('name.usedGuest', { name: session.names[me] || '' })}`);
  } else if (msg.type === 'error' && msg.code !== 'NO_SUCH_GAME' && msg.code !== 'ROOM_FULL') setNotice(errText(msg.code));
  else if (msg.type === 'takebackDeclined' && msg.by === me) setNotice(t('tb.declined'));
  else if (msg.type === 'takeback') setNotice(t('tb.done'), true);
  else if (msg.type === 'rematchOffered' && msg.by !== me) dismissedBannerPly = -1; // show the offer
  else if (msg.type === 'rematchDeclined' && msg.by === me) {
    const opp = session.names[otherColor(me)]; // the notice is shown with textContent
    setNotice(opp ? t('rm.declinedName', { name: opp }) : t('rm.declined'));
  }
  else if (msg.type === 'rematchExpired' && player && session.rematch) setNotice(t('rm.expired'));
  else if (msg.type === 'rematch' && player) {
    // both players go to the new game; the session handles the message first
    const id = msg.id;
    setTimeout(() => {
      if (!online || session.next !== id) return;
      goToGame(id, true);
      setNotice(t('rm.started'), true);
    }, 0);
  } else if (msg.type === 'result') {
    resignOpen = false;
    abortOpen = false;
  }
}

/**
 * Creates an online game from the Play Classic or Play Marathon window (link-only: copies its link; public: listed in
 * the lobby) and opens it. cfg: the engine config, clock: the time control or null, v: the window's values.
 */
async function createAndOpen(cfg, clock, v) {
  const btn = byId('btn-start');
  btn.disabled = true;
  btn.textContent = t('online.creating');
  byId('ng-error').textContent = '';
  const isPublic = v.who === 'public';
  try {
    const id = await createOnline(
      { config: { mode: cfg.mode, winPoints: cfg.winPoints, size: cfg.size, drawOnThreefold: cfg.drawOnThreefold }, timeControl: clock, color: v.color },
      isPublic,
    );
    closeOverlays();
    startOnline(id);
    if (!isPublic && (await copyQuietly(gameUrl(id)))) setNotice(t('online.copied'), true);
  } catch (e) {
    byId('ng-error').textContent = e && e.code ? errText(e.code) : t('online.createFailed');
  } finally {
    btn.disabled = false;
    updateNewGameForm();
  }
}

/**
 * Asks the server for a game (body: config, timeControl, color) with a fresh seat token, remembers the token and moves
 * the address to /g/<id>. A public game also carries the browser's lobby token and the player's name.
 */
async function createOnline(body, isPublic) {
  const token = newToken();
  const extra = isPublic ? { public: true, lobbyToken: lobbyToken(), name: myName() } : {};
  const id = await createOnlineGame({ ...body, token, ...extra });
  rememberToken(id, token);
  return id;
}

async function copyQuietly(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    return false; // the waiting screen has a copy button
  }
}

// ------------------------------------------------------------------------------------------------
// Lobby (milestone 6): the "Play online" window. Its socket is open only while the window is.
// ------------------------------------------------------------------------------------------------

/** "Classic" or "Marathon, 6 points". */
const modeLabel = (mode, winPoints) => (mode === 'sixth' ? t('lobby.marathon', { n: winPoints }) : t('mode.classic'));
/** "3+2" or "Unlimited". */
const timeLabel = (tc) => (tc ? formatControl(tc.baseMs / 60000, tc.incMs / 1000) : t('lobby.unlimited'));
const presetLabel = (p) => `${modeLabel(p.mode, p.winPoints)} · ${timeLabel(p.timeControl)}`;

function openLobby() {
  if (lobby) return;
  // queued: { preset, gameToken, asked } while waiting in Play now; claims: seek -> the seat token sent with the claim
  lobby = { conn: null, status: 'connecting', list: null, queued: null, claims: new Map(), joining: null, instead: null, msg: '' };
  const conn = new LobbyConnection({
    token: lobbyToken(),
    onMessage: (msg) => {
      if (lobby && lobby.conn === conn) onLobbyMessage(msg);
    },
    onStatus: (status) => {
      if (!lobby || lobby.conn !== conn) return;
      lobby.status = status;
      lobby.joining = null;
      // a new socket after a reconnect: the old queue entry went with the old socket, so queue again
      if (status === 'open' && lobby.queued) conn.send({ type: 'queue', preset: lobby.queued.preset, gameToken: lobby.queued.gameToken, name: myName() });
      renderLobby();
    },
  });
  lobby.conn = conn;
  conn.start();
  renderLobby();
}

/** Closing the window closes the socket, which also leaves the Play now queue. */
function closeLobby() {
  if (!lobby) return;
  lobby.conn.stop();
  lobby = null;
}

/** Opens or closes the lobby connection to match the window. */
function syncLobby() {
  if (byId('lobby').hidden) closeLobby();
  else {
    openLobby();
    renderLobby();
  }
}

function onLobbyMessage(msg) {
  switch (msg.type) {
    case 'list':
      lobby.list = msg;
      break;
    case 'unqueued':
      if (msg.reason !== 'failed') lobby.queued = null;
      if (msg.reason === 'replaced') lobby.msg = '';
      if (lobby.instead) createInstead();
      break;
    case 'waitLong':
      if (lobby.queued) lobby.queued.asked = true;
      break;
    case 'paired':
      if (lobby.queued) return enterLobbyGame(msg.game, lobby.queued.gameToken);
      break;
    case 'claimed': {
      const token = lobby.claims.get(msg.seek);
      if (token) return enterLobbyGame(msg.game, token);
      break;
    }
    case 'error':
      lobby.msg = errText(msg.code);
      if (msg.about === 'claim') lobby.joining = null;
      if (msg.about === 'queue') lobby.queued = null;
      break;
    default:
      return;
  }
  renderLobby();
}

/** Paired or claimed: open the game with the seat token this page sent for it. */
function enterLobbyGame(id, token) {
  if (typeof id !== 'string' || !GAME_PATH.test(`/g/${id}`)) return;
  rememberToken(id, token);
  closeOverlays();
  startOnline(id);
}

function lobbySend(msg) {
  lobby.msg = '';
  if (!lobby.conn.send(msg)) lobby.msg = t('lobby.reconnecting');
  renderLobby();
}

function lobbyQueue(presetId) {
  const gameToken = newToken();
  lobby.queued = { preset: presetId, gameToken, asked: false };
  lobbySend({ type: 'queue', preset: presetId, gameToken, name: myName() });
}

function lobbyClaim(seek) {
  const gameToken = newToken();
  lobby.claims.set(seek, gameToken);
  lobby.joining = seek;
  lobbySend({ type: 'claim', seek, gameToken });
}

/** After 2 minutes in Play now: leave the queue, then create a public game with the same settings. */
function lobbyCreateInstead() {
  if (!lobby.queued) return;
  lobby.instead = lobby.queued.preset;
  if (!lobby.conn.send({ type: 'unqueue' })) createInstead(); // no socket: nothing to leave
}

async function createInstead() {
  const p = lobbyPreset(lobby && lobby.instead);
  if (!p) return;
  lobby.instead = null;
  lobby.queued = null;
  try {
    const id = await createOnline({ config: { mode: p.mode, winPoints: p.winPoints, size: 5, drawOnThreefold: true }, timeControl: p.timeControl, color: 'random' }, true);
    closeOverlays();
    startOnline(id);
  } catch (e) {
    if (!lobby) return;
    lobby.msg = e && e.code ? errText(e.code) : t('online.createFailed');
    renderLobby();
  }
}

/** The lobby's Create game button: the Play Classic window with "Anyone (listed in the lobby)" chosen. */
function lobbyCreate() {
  openNewGame('classic', { who: 'public' });
}

function renderLobby() {
  if (!lobby || byId('lobby').hidden) return;
  const st = lobby.status;
  byId('lobby-status').textContent =
    st === 'connecting' ? t('lobby.connecting') : st === 'reconnecting' ? t('lobby.reconnecting') : st === 'full' ? t('err.LOBBY_FULL') : '';
  byId('lobby-msg').textContent = lobby.msg;
  renderQuick();
  renderSeeks();
  const waiting = lobby.list ? Object.values(lobby.list.waiting || {}).reduce((a, b) => a + (Number(b) || 0), 0) : 0;
  byId('lobby-waiting').textContent = lobby.list ? t('lobby.waitingTotal', { n: waiting }) : '';
}

/** Play now: the eight presets, or the waiting state. Only our own texts go in here (no names). */
function renderQuick() {
  const el = byId('quick');
  const q = lobby.queued;
  const ready = lobby.status === 'open' && lobby.list;
  if (q) {
    const p = lobbyPreset(q.preset);
    el.innerHTML =
      `<div class="searching"><p><strong>${t('lobby.searching', { game: presetLabel(p) })}</strong></p>` +
      (q.asked
        ? `<p>${t('lobby.waitLong')}</p><div class="qbtns"><button type="button" class="primary" data-q="keep">${t('btn.keepWaiting')}</button>` +
          `<button type="button" data-q="instead">${t('btn.createInstead')}</button><button type="button" data-q="cancel">${t('btn.cancel')}</button></div>`
        : `<p class="muted small">${t('lobby.keepOpen')}</p><div class="qbtns"><button type="button" data-q="cancel">${t('btn.cancel')}</button></div>`) +
      `</div>`;
    return;
  }
  const waiting = (lobby.list && lobby.list.waiting) || {};
  const rows = ['basic', 'sixth'].map((mode) => {
    const presets = LOBBY_PRESETS.filter((p) => p.mode === mode);
    const cells = presets
      .map((p) => {
        const n = Number(waiting[p.id]) || 0;
        return `<button type="button" data-preset="${p.id}"${ready ? '' : ' disabled'}>${timeLabel(p.timeControl)}${n ? `<small>${t('lobby.waitingN', { n })}</small>` : ''}</button>`;
      })
      .join('');
    return `<div class="qrow"><span class="qmode">${modeLabel(mode, presets[0].winPoints)}</span>${cells}</div>`;
  });
  el.innerHTML = rows.join('') + `<p class="muted small">${t('lobby.playNowNote')}</p>`;
}

/**
 * The open games. Names come from other people: this list is built with createElement and textContent only, never
 * as HTML (test/names-page.test.js checks this function).
 */
function renderSeeks() {
  const el = byId('seeks');
  el.replaceChildren();
  if (!lobby.list) return;
  const games = Array.isArray(lobby.list.games) ? lobby.list.games : [];
  const mine = new Set(Array.isArray(lobby.list.mine) ? lobby.list.mine : []);
  if (!games.length) {
    // milestone 8: nobody to play? Then the computer is one click away
    const box = document.createElement('div');
    box.className = 'none';
    const p = document.createElement('p');
    p.textContent = t('lobby.none');
    const b = document.createElement('button');
    b.type = 'button';
    b.id = 'lobby-bot';
    b.dataset.bot = '1';
    b.textContent = t('lobby.playComputer');
    box.append(p, b);
    el.append(box);
    return;
  }
  const table = document.createElement('table');
  const cell = (row, tag, text, cls) => {
    const c = document.createElement(tag);
    if (cls) c.className = cls;
    if (text !== null) c.textContent = text;
    row.append(c);
    return c;
  };
  const head = document.createElement('tr');
  head.className = 'head';
  cell(head, 'th', t('lobby.th.player'));
  cell(head, 'th', t('lobby.th.game'));
  cell(head, 'th', t('lobby.th.time'), 'time');
  cell(head, 'th', t('lobby.th.color'));
  cell(head, 'th', '');
  table.append(head);
  for (const g of games) {
    if (!g || typeof g.seek !== 'string') continue;
    const own = mine.has(g.seek);
    const row = document.createElement('tr');
    if (own) row.className = 'mine';
    const who = cell(row, 'td', null, 'who');
    const name = document.createElement('bdi');
    name.textContent = String(g.name);
    who.append(name);
    if (own) {
      const tag = document.createElement('span');
      tag.className = 'minetag';
      tag.textContent = t('lobby.mine');
      who.append(tag);
    }
    cell(row, 'td', modeLabel(g.mode, Number(g.winPoints)), 'mode');
    cell(row, 'td', timeLabel(g.timeControl && { baseMs: Number(g.timeControl.baseMs), incMs: Number(g.timeControl.incMs) }), 'time');
    // on phones the rows are cards without the header row: the colour cell carries its column's name (CSS ::before)
    cell(row, 'td', g.color === 'r' || g.color === 'w' ? colourName(g.color) : t('lobby.colorRandom'), 'color').dataset.label = t('lobby.th.color');
    const act = cell(row, 'td', null, 'act');
    const b = document.createElement('button');
    b.type = 'button';
    if (own) {
      b.textContent = t('btn.cancel');
      b.dataset.cancel = g.seek;
    } else {
      b.textContent = lobby.joining === g.seek ? t('lobby.joining') : t('btn.join');
      b.dataset.join = g.seek;
      b.disabled = lobby.joining !== null || lobby.status !== 'open';
      if (!lobby.joining) b.className = 'primary';
    }
    act.append(b);
    table.append(row);
  }
  el.append(table);
}

/** The waiting screen's Share link (Web Share API, where the browser offers it): the phone's own share menu. */
function shareLink() {
  if (!online || !navigator.share) return;
  navigator.share({ title: t('app.name'), text: t('online.shareText'), url: gameUrl(online.id) }).catch(() => {
    /* cancelled, or not allowed: the Copy link button is next to it */
  });
}

function copyLink() {
  if (!online) return;
  const input = byId('gamelink');
  const done = () => setNotice(t('online.copied'), true);
  const fail = () => {
    if (input) input.select();
    setNotice(t('online.copyFailed'));
  };
  if (navigator.clipboard) navigator.clipboard.writeText(gameUrl(online.id)).then(done, fail);
  else fail();
}

// ------------------------------------------------------------------------------------------------
// Computer opponent (milestone 8)
//   When a BotSession waits for the computer (botToMove), botSync() sends the newest position to the bot's Web Worker.
//   Its answer is played after at least BOT_MIN_DELAY_MS from the request (botDeliver), never while a window is open.
//   A new game, a take-back or a resignation changes the position: the job is dropped, and a worker that is still
//   searching is stopped (terminated) so the next search starts at once. Without Web Workers the bot runs on the
//   page itself with a short time budget (BOT_FALLBACK_MS).
// ------------------------------------------------------------------------------------------------

const BOT_MIN_DELAY_MS = 400;
const BOT_FALLBACK_MS = 300;
let botWorker = null; // the Web Worker, made on first use
let botWorkerUrl = null; // Blob URL of its code (kept: a stopped worker is made again from it)
let botNoWorker = false; // workers are unavailable (or failed): think on the page
let botJob = null; // { id, session, plies, startedAt, minDelay, move, failed }
let botSeq = 0;
let botTableFor = null; // the session the worker's transposition table belongs to

function botWorkerOrNull() {
  if (botWorker || botNoWorker) return botWorker;
  try {
    if (typeof Worker === 'undefined' || typeof BOT_WORKER_SOURCE !== 'string') throw new Error('no worker');
    if (!botWorkerUrl) botWorkerUrl = URL.createObjectURL(new Blob([BOT_WORKER_SOURCE], { type: 'text/javascript' }));
    botWorker = new Worker(botWorkerUrl);
    botWorker.onmessage = (ev) => {
      const type = ev.data && ev.data.type;
      if (type === 'analysis' || type === 'analysisError') onAnalysisAnswer(ev.data);
      else if (type === 'reviewPosition' || type === 'reviewDone' || type === 'reviewError') onReviewAnswer(ev.data);
      else if (type === 'refutation') onRefuteAnswer(ev.data);
      else onBotAnswer(ev.data);
    };
    botWorker.onerror = (ev) => {
      if (ev && ev.preventDefault) ev.preventDefault();
      // the worker could not run: from now on the page thinks itself, starting with this position again
      stopBotWorker();
      botNoWorker = true;
      botJob = null;
      analysisRun = null;
      if (refuteJob) setTimeout(() => puzzleRefuteOnPage(refuteJob), 0); // the puzzle answer too
      if (session) render();
    };
  } catch (e) {
    botNoWorker = true;
    botWorker = null;
  }
  return botWorker;
}

function stopBotWorker() {
  if (botWorker) botWorker.terminate();
  botWorker = null;
  botTableFor = null;
  analysisRun = null; // an analysis in it ends too (the next render starts it again where wanted)
  if (analysisReview && analysisReview.status === 'running') analysisReview = null; // and a review (it can be started again)
}

/** Starts or drops the computer's search so that it matches the session on screen. Called after every render. */
function botSync() {
  const s = session;
  const want = Boolean(s && s.vsBot && !online && !replayView && s.botToMove);
  if (botJob && (!want || botJob.session !== s || botJob.plies !== s.liveState.plies)) cancelBot();
  if (want && !botJob) startBotThinking(s);
}

function cancelBot() {
  if (botJob && !botJob.move && !botJob.failed) stopBotWorker(); // still searching: stop it
  botJob = null;
}

function startBotThinking(s) {
  const id = ++botSeq;
  const state = s.liveState;
  const clock = s.timed ? { remainingMs: s.timeLeft(s.bot), incMs: s.clock.config.incMs } : null;
  // the short pause before a move is skipped when the computer's own clock is low
  const minDelay = clock && clock.remainingMs < 10000 ? 0 : BOT_MIN_DELAY_MS;
  botJob = { id, session: s, plies: state.plies, startedAt: performance.now(), minDelay, move: null, failed: false };
  const seed = Math.floor(randomUnit() * 2 ** 31);
  const worker = botWorkerOrNull();
  if (worker) {
    const newGame = botTableFor !== s;
    botTableFor = s;
    worker.postMessage({ type: 'think', id, state, level: s.level, clock, seed, newGame });
    return;
  }
  setTimeout(() => {
    if (!botJob || botJob.id !== id) return;
    try {
      const budgetMs = Math.min(BOT_FALLBACK_MS, moveBudget(botLevel(s.level), clock));
      const r = chooseMove(state, { level: s.level, clock, seed, budgetMs, now: () => performance.now() });
      onBotAnswer({ type: 'move', id, move: r.move });
    } catch (e) {
      onBotAnswer({ type: 'error', id });
    }
  }, 0);
}

function onBotAnswer(msg) {
  if (!msg || !botJob || msg.id !== botJob.id) return; // an answer for a position that is gone
  if (msg.type !== 'move') {
    botJob.failed = true; // kept (not retried) until the position changes
    setNotice(t('bot.error'));
    return;
  }
  botJob.move = msg.move;
  botDeliver();
}

/** Plays the computer's answer once the minimum delay has passed and no window is open. */
function botDeliver() {
  const job = botJob;
  if (!job || !job.move || job.session !== session) return;
  const wait = job.startedAt + job.minDelay - performance.now();
  if (wait > 0) {
    setTimeout(botDeliver, wait);
    return;
  }
  if (anyOverlayOpen()) return; // the 100 ms timer tries again
  botJob = null;
  const res = job.session.submitBot(job.move);
  if (!res.ok) setNotice(t('bot.error'));
}

/** "Play against the computer" in an empty lobby: the Play against Computer window. */
function openComputerChoice() {
  openNewGame('computer');
}

// ------------------------------------------------------------------------------------------------
// Puzzles (Classic): puzzles mined from bot games and proved by the shared solver (PUZZLES.md). A PuzzleSession is on
// the board; `puzzleView` is set while the puzzle screen is shown. Progress stays in this browser only
// (PUZZLE_STORAGE_KEY). The single-file page carries the easiest puzzles (PUZZLES_EMBEDDED, written by build.mjs); the
// site loads each band's file from PUZZLES_BAND_URLS when that band (or an unknown #puzzle/<id>) is first needed (a
// version query, so an update is never hidden by a cached old file); PUZZLES_URL, the whole set, is the fallback.
// Addresses: #puzzles opens the screen, #puzzle/<id> one puzzle; ?review adds the review tools (PUZZLES.md).
// ------------------------------------------------------------------------------------------------

const PUZZLE_REPLY_MS = 450; // the defender's reply comes after this pause, so the player sees it
// Opening animation (PuzzleSession.startIntro): the position one move earlier for PUZZLE_INTRO_WAIT_MS, then the
// opponent's last move with the usual move animation (the drop-in, 0.28 s in style.css), then input. A tap or a key
// skips it; prefers-reduced-motion leaves it out. Try again never plays it.
const PUZZLE_INTRO_WAIT_MS = 700;
const PUZZLE_INTRO_MOVE_MS = 320;
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
// A wrong move stays on the board and the opponent's answer (puzzles.js puzzleRefutation) is worked out in the bot's
// worker, so the page never freezes: a waiting sign after PUZZLE_REFUTE_WAIT_MS, and after PUZZLE_REFUTE_MS the worker
// is stopped and only Try again is offered. Without workers it runs on the page with a small node budget.
const PUZZLE_REFUTE_WAIT_MS = 500;
const PUZZLE_REFUTE_MS = 3000;
const PUZZLE_REFUTE_PAGE_NODES = 200000;
let refuteJob = null; // { id, session, startedAt, why, waitTimer, limitTimer }
const PUZZLE_HASH = /^#puzzle\/([0-9a-f]{10})$/;
let puzzleView = null; // { review, resetAsk, note, timer }
let puzzleList = null; // every puzzle known to the page (embedded, then the full file)
let puzzleFull = false; // the full file was loaded
let puzzleLoading = null;
let puzzleProgressState = null;

/** The address is a puzzle opened from a rush's results box (?from=rush#puzzle/<id>). */
const puzzleFromRushAddress = () => PUZZLE_HASH.test(location.hash) && rushIsFrom(location.search);
const puzzleReviewMode = () => typeof location !== 'undefined' && new URLSearchParams(location.search).has('review');

function puzzleProgressGet() {
  if (puzzleProgressState) return puzzleProgressState;
  let raw = null;
  try {
    const st = browserStorage();
    raw = st ? JSON.parse(st.getItem(PUZZLE_STORAGE_KEY) || 'null') : null;
  } catch (e) {
    raw = null;
  }
  puzzleProgressState = puzzleProgress(raw);
  return puzzleProgressState;
}

function puzzleProgressSave() {
  try {
    const st = browserStorage();
    if (st) st.setItem(PUZZLE_STORAGE_KEY, JSON.stringify(puzzleProgressState));
  } catch (e) {
    /* storage full or blocked: progress lasts for this visit only */
  }
}

function puzzleEmbedded() {
  const classic = typeof PUZZLES_EMBEDDED !== 'undefined' && PUZZLES_EMBEDDED && Array.isArray(PUZZLES_EMBEDDED.puzzles) ? PUZZLES_EMBEDDED.puzzles : [];
  return classic.concat(puzzleBeginnerEmbedded());
}

/** The Beginner band (build.mjs, puzzles/beginner.json): embedded whole, also offline; no file of its own to load. */
function puzzleBeginnerEmbedded() {
  return typeof BEGINNER_PUZZLES !== 'undefined' && BEGINNER_PUZZLES && Array.isArray(BEGINNER_PUZZLES.puzzles) ? BEGINNER_PUZZLES.puzzles : [];
}

const puzzleBandsLoaded = new Set(); // bands whose file (PUZZLES_BAND_URLS) was loaded
const puzzleBandLoading = {}; // band -> promise while its file loads

/**
 * Loads one band's puzzle file from the site (once; PUZZLES.md, "The page"), so a phone fetches only the band it plays.
 * Its puzzles replace the embedded ones of that band. Returns a promise while loading, else null (loaded, offline, or
 * an older build without band files: then the whole file is loaded instead).
 */
function puzzleLoadBand(band) {
  if (band === PUZZLE_BEGINNER) return null; // embedded whole
  if (typeof PUZZLES_BAND_URLS === 'undefined' || !PUZZLES_BAND_URLS || !PUZZLES_BAND_URLS[band]) return puzzleLoadFull();
  if (puzzleFull || puzzleBandsLoaded.has(band) || !(location.protocol === 'https:' || location.protocol === 'http:')) return null;
  if (puzzleBandLoading[band]) return puzzleBandLoading[band];
  puzzleBandLoading[band] = fetch(PUZZLES_BAND_URLS[band])
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data && data.v === PUZZLE_FILE_VERSION && Array.isArray(data.puzzles)) {
        puzzleList = puzzlesKnown().filter((p) => p.band !== band).concat(data.puzzles.filter((p) => p.band === band));
        puzzleBandsLoaded.add(band);
      }
    })
    .catch(() => {})
    .finally(() => {
      delete puzzleBandLoading[band];
    });
  return puzzleBandLoading[band];
}

/** Loads every band (a link to a puzzle that is not known yet), or the given ones. Returns a promise, or null if nothing is to load. */
function puzzleLoadAll(bands = PUZZLE_BANDS) {
  const waits = bands.map(puzzleLoadBand).filter(Boolean);
  return waits.length ? Promise.all(waits) : null;
}

/** Loads the full puzzle file from the site (once); the embedded puzzles are used until then, and offline. */
function puzzleLoadFull() {
  if (puzzleFull || puzzleLoading) return puzzleLoading;
  if (typeof PUZZLES_URL === 'undefined' || !(location.protocol === 'https:' || location.protocol === 'http:')) return null;
  puzzleLoading = fetch(PUZZLES_URL)
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data && data.v === PUZZLE_FILE_VERSION && Array.isArray(data.puzzles) && data.puzzles.length) {
        puzzleList = data.puzzles.filter((p) => p.band !== PUZZLE_BEGINNER).concat(puzzleBeginnerEmbedded());
        puzzleFull = true;
      }
    })
    .catch(() => {})
    .finally(() => {
      puzzleLoading = null;
    });
  return puzzleLoading;
}

function puzzlesKnown() {
  if (!puzzleList) puzzleList = puzzleEmbedded();
  return puzzleList;
}

/**
 * Opens the puzzle screen: puzzle `id` if given (and known), else the next one of the chosen band. daily: {day, number,
 * id} opens it as the daily puzzle (a missing puzzle then gets the fallback pick among the known ones). note: a line to
 * show in the puzzle panel. fromRush: the page was opened from a rush's results box (it gets "Back to rush results").
 */
async function openPuzzles(id = null, { daily = null, note = '', fromRush = false } = {}) {
  const band = puzzleOpenBand();
  // a puzzle that is now a part of a longer one: the longer one opens
  if (!daily && typeof PUZZLES_REPLACED !== 'undefined') id = puzzleReplacement(id, PUZZLES_REPLACED);
  // an old link, or a box of an old rush: the puzzle was withdrawn. The Puzzles screen opens as without an id, under a
  // window that says so; however it is closed, the player is at the puzzles.
  if (id && !daily && !puzzlesKnown().some((p) => p.id === id) && typeof PUZZLES_WITHDRAWN !== 'undefined' && puzzleWithdrawn(id, PUZZLES_WITHDRAWN)) {
    await openPuzzles();
    if (puzzleView) showOverlay('withdrawn');
    return;
  }
  const unknownId = id && !puzzlesKnown().some((p) => p.id === id);
  if (unknownId || !puzzlesKnown().some((p) => p.band === band)) {
    const wait = unknownId ? puzzleLoadAll() : puzzleLoadBand(band);
    if (wait) {
      if (homeView) setNotice(t('pz.loading'), true); // the front page has no status line
      else byId('status').innerHTML = `<strong>${t('pz.loading')}</strong>`;
      await wait;
    }
  } else puzzleLoadBand(id ? puzzlesKnown().find((p) => p.id === id).band : band);
  const list = puzzlesKnown();
  if (!list.length) {
    setNotice(t('pz.none'));
    return;
  }
  let p = id ? list.find((x) => x.id === id) : null;
  if (daily && !p) {
    const alt = dailyFallbackId(daily.day, list);
    p = list.find((x) => x.id === alt);
    daily = { ...daily, id: alt };
  }
  if (id && !p) note = t('pz.notFound');
  if (!p) p = puzzlePick(band, null);
  startPuzzle(p, note, { daily, fromRush: fromRush && p.id === id });
}

/**
 * The band the Puzzles screen opens in (src/puzzles.js puzzleStartBand): the player's own choice, else Beginner on a
 * first visit and Easy after PUZZLE_BEGINNER_GRADUATE Beginner solves. Next stays in the band on screen.
 */
function puzzleOpenBand() {
  return puzzleStartBand(puzzleProgressGet(), puzzleBeginnerEmbedded().map((p) => p.id));
}

/** The next puzzle of a band after `current` (easiest first), skipping solved ones while there are unsolved ones. */
function puzzlePick(band, current) {
  const pr = puzzleProgressGet();
  const list = puzzlesKnown().filter((p) => p.band === band).sort((a, b) => a.rank - b.rank);
  if (!list.length) return puzzlesKnown()[0];
  const at = current ? list.findIndex((p) => p.id === current.id) : -1;
  for (let k = 1; k <= list.length; k++) {
    const p = list[(at + k + list.length) % list.length];
    if (!pr.solved[p.id] && (!current || p.id !== current.id)) return p;
  }
  puzzleView && (puzzleView.allSolved = true);
  return list[(at + 1) % list.length];
}

/**
 * Opens puzzle p. intro: play the opening animation (not for Try again). The "puzzle opened" time the server keeps for
 * the leaderboard is sent when the player can move, so after the animation.
 */
function startPuzzle(p, note = '', { intro = true, daily = null, fromRush = false, again = false } = {}) {
  const review = puzzleReviewMode();
  // the day's puzzle was finished before (solved, or its solution seen): its finished state, or with `again` practice
  const record = daily ? dailyProgressGet().days[daily.day] : null;
  const done = dailyFinished(record);
  dailyWatchFlush(); // the daily puzzle's time so far, if it was on screen
  leaveOnline();
  clearTimeout(puzzleView && puzzleView.timer);
  cancelRefute();
  session = new PuzzleSession(p);
  const finished = done && !again && session.showFinished({ solved: record.solved, firstTry: record.firstTry });
  // card: the result card's state once the puzzle is over: 'auto' (shown once, when it ends), 'closed' (View board: the
  // compact result bar under the board instead, also while stepping through the moves), 'open' (reopened from the bar)
  // line: the lasting status line in the puzzle panel: null, 'ok' (right so far) or 'bad' (after a wrong move)
  // daily: {day, number, id} when this is the daily puzzle (PUZZLES.md, "Daily puzzle"), else null
  // fromRush: opened from a rush's results box (the address says so): "Back to rush results"; Next leads to a normal puzzle
  // practice: the day was finished before this attempt: nothing of it is recorded for the day or sent as its result
  puzzleView = { review, fromRush, resetAsk: false, note: note || (done && !finished ? t('dl.practice') : ''), timer: 0, allSolved: false, stats: null, card: finished ? 'closed' : 'auto', line: null, daily, dailyStats: null, dailyNote: null, practice: done };
  const animate = !finished && intro && !reducedMotion() && session.startIntro(); // before subscribe: no render yet
  if (animate) puzzleView.timer = setTimeout(puzzleIntroMove, PUZZLE_INTRO_WAIT_MS);
  else if (!finished) puzzleResultOpened(p);
  if (finished) dailyStatsLoad(daily.day);
  const pr = puzzleProgressGet();
  if (pr.band !== p.band && !daily) {
    pr.band = p.band;
    puzzleProgressSave();
  }
  session.subscribe(() => {
    selection = null;
    render();
  });
  selection = null;
  pulsePly = session.state.plies;
  dismissedBannerPly = -1;
  setNotice('');
  resignOpen = false;
  abortOpen = false;
  closeOverlays();
  render();
  navGo();
}

/** The opening animation's second step: the opponent's last move (the board's drop-in), then input. */
function puzzleIntroMove() {
  const s = session;
  if (!puzzleView || !(s instanceof PuzzleSession) || !s.introMove()) return;
  puzzleView.timer = setTimeout(() => {
    if (session === s) puzzleIntroEnd();
  }, PUZZLE_INTRO_MOVE_MS);
}

/** The end of the opening animation (also after a skip): the player may move; the "opened" time starts now. */
function puzzleIntroEnd() {
  const s = session;
  if (!puzzleView || !(s instanceof PuzzleSession) || s.intro === null) return false;
  clearTimeout(puzzleView.timer);
  pulsePly = s.states[0].plies; // a skip shows the puzzle position at once, without the drop-in
  s.endIntro();
  puzzleResultOpened(s.puzzle);
  return true;
}

const puzzleIntroPlaying = () => Boolean(puzzleView && session instanceof PuzzleSession && session.intro !== null);

/** Leaves the puzzle screen (another game was opened); the address loses its #puzzle part. */
function leavePuzzles() {
  if (!puzzleView) return;
  dailyWatchFlush();
  clearTimeout(puzzleView.timer);
  cancelRefute();
  puzzleView = null;
}

/** After the player's move on the puzzle board. */
function puzzleAfterMove(res) {
  const s = session;
  const id = s.puzzle.id;
  const pr = puzzleProgressGet();
  if (!res.right) {
    pr.attempts[id] = (pr.attempts[id] || 0) + 1;
    puzzleProgressSave();
    dailyChange(dailySpoil); // the daily puzzle: no longer on the first try
    setNotice('');
    puzzleView.line = 'bad';
    render(); // the session drew the move before this was known
    puzzleRefuteStart(s, res.why);
    return;
  }
  if (s.solved) return puzzleSolved();
  puzzleView.line = 'ok'; // stays until the next move (no message that fades away)
  setNotice('');
  render();
  puzzleView.timer = setTimeout(() => {
    if (session !== s) return;
    s.playReply();
  }, PUZZLE_REPLY_MS);
}

/** Asks the worker for the opponent's answer to the wrong move on the board (session phase 'wrong'). */
function puzzleRefuteStart(s, why) {
  cancelRefute();
  const job = { id: ++botSeq, session: s, startedAt: performance.now(), why, waitTimer: 0, limitTimer: 0 };
  refuteJob = job;
  job.waitTimer = setTimeout(() => {
    if (refuteJob !== job || !puzzleView) return;
    puzzleView.waiting = true;
    render();
  }, PUZZLE_REFUTE_WAIT_MS);
  job.limitTimer = setTimeout(() => {
    if (refuteJob !== job) return;
    stopBotWorker(); // still searching: stop it (the next search makes a new worker)
    puzzleRefuteDone(job, { kind: 'none', timeout: true });
  }, PUZZLE_REFUTE_MS);
  const worker = botWorkerOrNull();
  if (worker) worker.postMessage({ type: 'refute', id: job.id, puzzle: s.puzzle, played: s.wrongMove.played, move: s.wrongMove.move });
  else setTimeout(() => puzzleRefuteOnPage(job), 0);
}

/** Without a worker: the answer on the page itself, with a node budget small enough not to freeze it. */
function puzzleRefuteOnPage(job) {
  if (refuteJob !== job) return;
  const t0 = performance.now();
  let result;
  try {
    result = puzzleRefutation(job.session.puzzle, job.session.wrongMove.played, job.session.wrongMove.move, { maxNodes: PUZZLE_REFUTE_PAGE_NODES });
  } catch (e) {
    result = { kind: 'none' };
  }
  onRefuteAnswer({ type: 'refutation', id: job.id, result, ms: Math.round(performance.now() - t0) });
}

function onRefuteAnswer(msg) {
  if (!msg || !refuteJob || msg.id !== refuteJob.id) return; // an answer for a position that is gone
  byId('board').dataset.refuteMs = String(msg.ms); // the time the search took (read by the browser test)
  puzzleRefuteDone(refuteJob, msg.result);
}

/** Plays the answer (or none), at least PUZZLE_REPLY_MS after the wrong move so that the move is seen first. */
function puzzleRefuteDone(job, result) {
  clearTimeout(job.waitTimer);
  clearTimeout(job.limitTimer);
  if (refuteJob === job) refuteJob = null;
  const s = job.session;
  if (session !== s || !puzzleView) return;
  const r = result && result.kind === 'none' && job.why === 'unknown' ? { ...result, unknown: true } : result;
  const wait = Math.max(0, job.startedAt + PUZZLE_REPLY_MS - performance.now());
  clearTimeout(puzzleView.timer);
  puzzleView.timer = setTimeout(() => {
    if (session !== s || !puzzleView) return;
    puzzleView.waiting = false;
    s.refute(r);
  }, wait);
}

/** Drops the search for an answer (Try again, another puzzle, Show solution); a search still running is stopped. */
function cancelRefute() {
  if (!refuteJob) return;
  clearTimeout(refuteJob.waitTimer);
  clearTimeout(refuteJob.limitTimer);
  refuteJob = null;
  if (!botNoWorker) stopBotWorker();
  if (puzzleView) puzzleView.waiting = false;
}

/** Try again after a wrong move: the puzzle from its starting position (wrong moves and hints still count). */
function puzzleTryAgain() {
  cancelRefute();
  clearTimeout(puzzleView.timer);
  puzzleView.card = 'auto';
  puzzleView.line = null;
  setNotice('');
  pulsePly = -1;
  session.restart();
}

/** True when "Try this move again" keeps something: a wrong move after at least one right move. */
const puzzleCanRetryMove = (s) => (s.phase === 'refuted' || s.phase === 'wrong') && s.rightMoves > 0;

/**
 * "Try this move again" after a wrong move: back to the position before it, with the right moves before it kept. The
 * wrong move still counts (attempts, "Solved at the first try", the leaderboard rules are unchanged).
 */
function puzzleRetryMove() {
  if (!puzzleCanRetryMove(session)) return;
  cancelRefute();
  clearTimeout(puzzleView.timer);
  setNotice('');
  pulsePly = -1;
  puzzleView.line = 'ok';
  session.backToPlay();
}

function puzzleSolved() {
  const pr = puzzleProgressGet();
  if (puzzleView.daily && puzzleView.practice) dailyStatsLoad(puzzleView.daily.day);
  else if (puzzleView.daily && !session.revealed) {
    dailyChange((dp, day) => {
      dailySolved(dp, day, { firstTry: session.firstTry });
      dailyKeepBest(dp, dailyClock.today());
    });
    dailyResultSend(session, puzzleView.daily);
  }
  if (!session.revealed) {
    pr.solved[session.puzzle.id] = true;
    recordPuzzleHints(pr, session.puzzle.id, session.hintSteps);
    puzzleProgressSave();
    puzzleResultSend(session, 'solved');
  }
  setNotice('');
  puzzleView.line = null;
  render();
}

function puzzleNext() {
  const cur = session.puzzle;
  startPuzzle(puzzlePick(puzzleProgressGet().band, cur)); // from the daily puzzle: the normal puzzles of the chosen band
}

async function puzzleSetBand(band) {
  if (!PUZZLE_MENU_BANDS.includes(band)) return;
  const pr = puzzleProgressGet();
  pr.band = band;
  pr.chosen = true; // the player's own choice: the screen opens in it from now on
  puzzleProgressSave();
  // the band's file: wait for it only if no puzzle of the band is known yet (else it loads in the background)
  const wait = puzzleLoadBand(band);
  if (wait && !puzzlesKnown().some((p) => p.band === band)) {
    byId('status').innerHTML = `<strong>${t('pz.loading')}</strong>`;
    await wait;
    if (!puzzleView || puzzleProgressGet().band !== band) return; // the player went elsewhere meanwhile
  }
  startPuzzle(puzzlePick(band, null));
}

/** Show solution: plays the solution through, one move after another. */
function puzzleShowSolution() {
  const s = session;
  clearTimeout(puzzleView.timer);
  cancelRefute();
  puzzleView.line = null;
  if (s.phase !== 'solved' && s.phase !== 'shown') {
    puzzleResultSend(s, 'gaveUp'); // the moves before the solution is shown
    dailyChange(dailyShown); // the daily puzzle stays unsolved today
    if (puzzleView.daily) dailyStatsLoad(puzzleView.daily.day);
  }
  recordPuzzleHints(puzzleProgressGet(), s.puzzle.id, PUZZLE_HINT_STEPS.solution);
  puzzleProgressSave();
  const step = () => {
    if (session !== s) return;
    if (s.revealStep() !== null && s.revealMore) puzzleView.timer = setTimeout(step, PUZZLE_REPLY_MS + 250);
  };
  step();
}

/** Keeps the hint steps used on the puzzle on screen in the progress (puzzles.js PUZZLE_HINT_STEPS). */
function puzzleRecordHints() {
  recordPuzzleHints(puzzleProgressGet(), session.puzzle.id, session.hintSteps);
  puzzleProgressSave();
}

/** Hint: the first press shows the goal (status line and panel), the second ("Second hint") the tower to move. */
function puzzleHint() {
  const h = session.hint();
  if (!h) return;
  if (puzzleView.line === 'bad' && session.phase === 'play') puzzleView.line = session.rightMoves > 0 ? 'ok' : null; // back before the wrong move
  puzzleRecordHints();
  if (session.hintLevel >= 2) dailyChange(dailySpoil); // the second hint: not on the first try
  if (h.goal) return;
  if (h.place) setNotice(t('pz.hintPlace'), true);
  else setNotice(t('pz.hintTower', { sq: h.from }), true);
}

function puzzleRetry() {
  startPuzzle(session.puzzle, '', { intro: false, again: true, daily: puzzleView.daily, fromRush: puzzleView.fromRush }); // "Try again" after solving: no opening animation either
}

function puzzleResetProgress() {
  const band = puzzleProgressGet().band;
  const old = puzzleProgressGet();
  // the token and the list of results sent stay, so that "Delete my puzzle results" still finds them
  puzzleProgressState = puzzleProgress({ band, chosen: old.chosen, bad: old.bad, token: old.token, sent: old.sent });
  puzzleProgressSave();
  puzzleView.resetAsk = false;
  startPuzzle(puzzlePick(band, null));
}

function puzzleToggleBad() {
  const pr = puzzleProgressGet();
  const id = session.puzzle.id;
  if (pr.bad[id]) delete pr.bad[id];
  else pr.bad[id] = true;
  puzzleProgressSave();
  render();
}

/** Review mode: the marked ids, as the JSON list puzzles/blocklist.json takes; copied and downloaded. */
function puzzleExportMarks() {
  const ids = Object.keys(puzzleProgressGet().bad).sort();
  const text = JSON.stringify({ ids }, null, 2) + '\n';
  copyQuietly(text);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = 'turrifex-puzzle-marks.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  setNotice(t('pz.review.exported', { n: ids.length }), true);
}

function puzzleTaskText(p) {
  if (puzzleAnyWin(p)) return t('pz.task.any.' + p.side); // Beginner: build a King in one move, any King counts
  return p.type === 'win' ? t('pz.task.win.' + p.side, { n: p.n }) : t('pz.task.defend.' + p.side);
}

/** Until the first hint only whose turn it is ("Red to move"); then the goal. Review mode always shows the goal. */
function puzzleHeadline(p) {
  if (session.intro === 'before') return t('status.toMove.' + session.state.turn); // the opponent's move is coming
  // the Beginner band has one goal only, shown at once (it has no hints: PUZZLES.md "Beginner puzzles")
  return session.goalShown || puzzleView.review || puzzleAnyWin(p) ? puzzleTaskText(p) : t('status.toMove.' + p.side);
}

/** The puzzle panel (top of the right column): task, difficulty, progress; review details below in review mode. */
function renderPuzzlePanel() {
  const top = byId('side-top');
  const bottom = byId('side-bottom');
  const p = session.puzzle;
  const pr = puzzleProgressGet();
  const list = puzzlesKnown();
  const inBand = list.filter((x) => x.band === pr.band);
  const solvedInBand = inBand.filter((x) => pr.solved[x.id]).length;
  const bands = PUZZLE_MENU_BANDS.map(
    (b) => `<label><input type="radio" name="pzband" value="${b}"${b === pr.band ? ' checked' : ''}><span>${t('pz.band.' + b)}</span></label>`,
  ).join('');
  // which side the player plays: the panel is tinted in that colour with a stripe, and says it in words ("You play Red");
  // the player's own row of disks in hand matches. The side is not a hint: the status line says whose turn it is anyway.
  const you = `<p class="pzyou ${p.side}"><span class="disc"></span><b>${t('pz.youPlay.' + p.side)}</b></p>` + puzzleLineHtml();
  top.className = `pside puzzlepanel side-${p.side} ${session.intro === 'before' ? session.state.turn : p.side}`;
  const daily = puzzleView.daily;
  // the daily puzzle: its label instead of the difficulty choice and the progress; else the way to it
  // opened from a rush's results box: the way back to them (not when this browser has no run, e.g. a link somebody sent)
  const rushBack = puzzleView.fromRush && rushRecordGet().last ? `<div class="pzdailyrow pzrushback"><button type="button" data-rush="results"><span aria-hidden="true">\u2190 </span>${t('rush.back')}</button></div>` : '';
  const dailyRow = daily
    ? `<div class="pzdaily"><span class="dltag">${t('dl.tag', { num: daily.number })}</span><span class="muted small" id="pz-dlstate">${escapeAttr(dailyStateText(daily.day))}</span>` +
      `<button type="button" class="linkbtn" data-pz="all">${t('dl.allPuzzles')}</button></div>`
    : `<div class="pzdailyrow"><button type="button" data-pz="daily">${t('dl.open', { num: dailyToday().number })}</button>` +
      `<span class="muted small">${escapeAttr(dailyStateText(dailyToday().day))}</span></div>` +
      // Puzzle Rush: the way to it from the Puzzles screen, with the personal best, and the last run's results (on phones
      // below the board, so the board stays where it is). On a page opened from the results, the way back instead.
      (rushBack || `<div class="pzdailyrow pzrushrow"><button type="button" data-rush="open">${t('rush.open')}</button>` +
      `<span class="muted small">${escapeAttr(rushBestLine())}</span></div>` +
      (rushRecordGet().last ? `<div class="pzlastrun"><button type="button" class="linkbtn" data-rush="results">${t('rush.last', { n: rushRecordGet().last.score, mode: rushModeName(rushRecordGet().last.mode) })}</button></div>` : ''));
  top.innerHTML =
    `<div class="nameline"><span class="disc"></span><b>${puzzleHeadline(p)}</b></div>` + you + dailyRow +
    (daily ? '' : `<div class="seg pzbands" role="radiogroup" aria-label="${escapeAttr(t('pz.band'))}">${bands}</div>`) +
    (daily ? '<div class="pzprog muted small">' : `<div class="pzprog muted small"><span>${t('pz.progress', { solved: solvedInBand, total: inBand.length })}</span>`) +
    // a band worth no points (Beginner) says so: it counts in the progress, never in the points
    (!daily && !LEADERBOARD_POINTS[pr.band] ? `<span class="pznopts">${t('pz.noPoints')}</span>` : '') +
    (daily
      ? ''
      : puzzleView.resetAsk
      ? `<span class="ask">${t('pz.resetAsk')}</span><button type="button" class="linkbtn" data-pz="reset-yes">${t('btn.resetProgress')}</button>` +
        `<button type="button" class="linkbtn quiet" data-pz="reset-no">${t('btn.cancel')}</button>`
      : `<button type="button" class="linkbtn quiet" data-pz="reset">${t('btn.resetProgress')}</button>`) +
    (onlineAvailable() ? `<button type="button" class="linkbtn" data-pz="leaderboard">${t('btn.leaderboard')}</button>` : '') +
    `</div>` +
    (puzzleView.note ? `<p class="pznote small">${puzzleView.note}</p>` : '') +
    (puzzleView.allSolved ? `<p class="pznote small">${t('pz.allSolved')}</p>` : '');
  // the disks in hand of both colours (whether a disk can be placed matters), the puzzle's side first
  const hands = [p.side, otherColor(p.side)]
    .map((c) => `<div class="pzhand ${c}${c === p.side ? ' mine' : ''}"><span class="disc"></span><b>${colourName(c)}</b>${c === p.side ? `<small class="stag you">${t('pz.you')}</small>` : ''}${reserveHtml(c)}</div>`)
    .join('');
  if (!puzzleView.review) {
    bottom.className = `pside pzhands side-${p.side}`;
    // the daily puzzle: the day's solvers and fastest times instead of the puzzle's own list
    bottom.innerHTML = you + hands + (daily ? '<div class="pzstats dlstats" id="dlstats" aria-live="polite"></div>' : '<div class="pzstats" id="pzstats" aria-live="polite"></div>');
    if (daily) renderDailyStats();
    else renderPuzzleStats();
    return;
  }
  const bad = Boolean(pr.bad[p.id]);
  const nBad = Object.keys(pr.bad).length;
  const kind = p.type === 'win' ? `win ${p.n}` : `defend ${p.m}`;
  bottom.className = `pside pzhands side-${p.side}`;
  bottom.innerHTML = you + hands +
    `<div class="pzreview"><div class="nameline"><b>${t('pz.review')}</b><small class="stag">${escapeAttr(p.id)}</small></div>` +
    `<p class="small">${t('pz.review.solution')} <code>${p.line.map((m) => escapeAttr(showNotation(m))).join(' ')}</code></p>` +
    `<p class="small muted">${escapeAttr(kind)} · ${t('pz.band.' + p.band)} · level ${p.level === null || p.level === undefined ? '-' : p.level} · ${escapeAttr(p.source || '')}</p>` +
    `<div class="row"><button type="button" data-pz="bad"${bad ? ' class="primary"' : ''}>${t(bad ? 'pz.review.marked' : 'pz.review.mark')}</button>` +
    `<button type="button" data-pz="export">${t('pz.review.export', { n: nBad })}</button></div></div>` +
    '<div class="pzstats" id="pzstats" aria-live="polite"></div>';
  renderPuzzleStats();
}

/**
 * The lasting status line of the puzzle panel: "✓ Correct so far" with the number of the player's right moves (never
 * how many the puzzle needs), or "✗ Not the right move"; a mark and words, not colour alone. It stays until the next
 * action changes it (a move, Try this move again, Try again, Show solution, another puzzle).
 */
function puzzleLineHtml() {
  const s = session;
  const line = puzzleView.line;
  if (!line || puzzleOver(s)) return '';
  if (line === 'bad') return `<p class="pzline bad" role="status"><span class="pzmark" aria-hidden="true">\u2717</span><b>${t('pz.line.bad')}</b></p>`;
  return (
    `<p class="pzline ok" role="status"><span class="pzmark" aria-hidden="true">\u2713</span><b>${t('pz.line.ok')}</b>` +
    `<span class="pzcount">${t('pz.line.count', { n: s.rightMoves })}</span></p>`
  );
}

function renderPuzzleActions() {
  const el = byId('mactions');
  const s = session;
  if (puzzleOver(s)) {
    // over: Next, Try again, Analyze and the leaderboard are on the result card or the result bar under the board; the
    // move panel keeps only the step buttons (on phones too: .app.pzover shows them, CSS)
    el.innerHTML = '';
    return;
  }
  const playing = s.phase === 'play' || s.phase === 'wrong' || s.phase === 'reply' || s.phase === 'refuted';
  // one button for both hint steps: "Hint" (the goal), then "Second hint" (the tower to move; after a wrong move it
  // first goes back to the position before it)
  const second = s.hintLevel >= 1;
  // the daily puzzle has unlimited attempts and no Skip (All puzzles in the panel leaves it)
  const skip = puzzleView.daily ? '' : `<button type="button" data-pz="skip">${t('btn.skip')}</button>`;
  const hintOn = second ? s.hintLevel < 2 && (s.phase === 'play' || s.phase === 'refuted') : playing;
  // once the puzzle is over (solved, or its solution shown) the Hint button gives way to "Analyze this position"
  // the Beginner band offers no hints: the goal is shown from the start, and the tower would be the answer itself
  const hintBtn = puzzleAnyWin(s.puzzle) ? '' : `<button type="button" data-pz="hint"${hintOn ? '' : ' disabled'}>${t(second ? 'btn.hint2' : 'btn.hint')}</button>`;
  el.innerHTML =
    (canAnalyze() ? `<button type="button" data-pz="analyze">${t('an.puzzle')}</button>` : hintBtn) +
    `<button type="button" data-pz="solution"${playing ? '' : ' disabled'}>${t('btn.solution')}</button>` +
    (s.solved || s.phase === 'shown'
      ? `<button type="button" data-pz="retry">${t('btn.retry')}</button><button type="button" class="primary" data-pz="next">${t(puzzleView.daily ? 'dl.more' : 'btn.next')}</button>`
      : s.phase === 'refuted'
        ? (puzzleCanRetryMove(s)
            ? `<button type="button" class="primary" data-pz="retrymove">${t('btn.retryMove')}</button><button type="button" data-pz="again">${t('btn.restartPuzzle')}</button>`
            : `<button type="button" class="primary" data-pz="again">${t('btn.retry')}</button>`) +
          skip
        : skip);
}

function renderPuzzleStatus() {
  const s = session;
  const p = s.puzzle;
  let html;
  if (s.solved) html = `<span class="chip ${p.side}"></span><strong>${t('pz.solved')}</strong>`;
  else if (s.phase === 'shown') html = `<span class="chip ${p.side}"></span><strong>${t(s.revealMore ? 'pz.showing' : 'pz.shown')}</strong>`;
  else if (s.phase === 'refuted') html = `<span class="chip ${p.side}"></span><strong class="pzrefuted">${t(puzzleRefutedKey(s.refutation, p))}</strong>`;
  else if (s.phase === 'wrong' && puzzleView.waiting) html = `<span class="spinner" aria-hidden="true"></span><strong>${t('pz.thinking')}</strong>`;
  else html = `<span class="chip ${s.intro === 'before' ? s.state.turn : p.side}"></span><strong>${puzzleHeadline(p)}</strong>`;
  byId('status').innerHTML = html;
}

/** The message after a wrong move; none of them tells the puzzle's goal. */
function puzzleRefutedKey(r, p = null) {
  const kind = r ? r.kind : 'none';
  if (puzzleAnyWin(p)) return kind === 'over' ? 'pz.endsGame' : 'pz.any.wrong'; // Beginner: that move does not build a King
  if (kind === 'reply') return 'pz.refuted';
  if (kind === 'slower') return 'pz.slower';
  if (kind === 'over') return 'pz.endsGame';
  return r && r.unknown ? 'pz.unknown' : 'pz.wrong';
}

/** Solved, or the solution shown to its end: the result card (once) or the result bar. */
const puzzleOver = (s) => Boolean(s.solved || (s.phase === 'shown' && !s.revealMore));

/**
 * The puzzle's result: when the puzzle ends, the result card over the board, once. "View board" closes it for good (for
 * this puzzle, until Try again): the compact result bar under the board then holds the same actions (Next, Try again,
 * Analyze this position, Leaderboard) and "Show result" to reopen the card. Stepping through the moves changes neither.
 */
function renderPuzzleBanner() {
  const el = byId('banner');
  const bar = byId('resultbar');
  const s = session;
  const over = puzzleOver(s);
  document.querySelector('.app').classList.toggle('pzover', over);
  const card = over && puzzleView.card !== 'closed';
  el.hidden = !card;
  bar.hidden = !over || card;
  if (!over) return;
  const daily = puzzleView.daily;
  let title = s.solved ? t('pz.solved') : t('pz.shown');
  // Beginner: the solution shown is one winning move of possibly several
  let sub = s.solved ? t(s.firstTry ? 'pz.solvedFirst' : 'pz.solvedSub') : t(puzzleAnyWin(s.puzzle) ? 'pz.any.shownSub' : 'pz.shownSub');
  if (daily) {
    // the daily puzzle: the day's record (its first finish), whatever this replay did
    const r = dailyProgressGet().days[daily.day];
    if (r && r.solved) {
      title = t('dl.solvedTitle', { num: daily.number });
      sub = t(r.firstTry ? 'dl.sub.first' : 'dl.sub.solved', { time: dailyTimeText(r.ms || 0) }) + ' ' + t('dl.streak', { n: dailyStreak(dailyProgressGet(), daily.day).current });
    } else if (r && r.shown) {
      title = s.solved ? t('pz.solved') : t('pz.shown');
      sub = t(s.solved ? 'dl.sub.after' : 'dl.sub.shown');
    }
  }
  const nextLabel = t(daily ? 'dl.more' : 'btn.next');
  // the daily puzzle, solved (its record, not this replay): "Share result", a spoiler-free line
  const share = daily && dailyShareGet() ? `<button type="button" data-pz="share">${t('dl.share')}</button>` : '';
  const tone = s.solved ? s.puzzle.side : 'draw';
  const next = daily ? `<span class="rbsub dlnext"></span>` : ''; // filled in every second (renderDailyNext)
  const analyze = canAnalyze() ? `<button type="button" data-pz="analyze">${t('an.puzzle')}</button>` : '';
  const board = onlineAvailable() ? `<button type="button" data-pz="leaderboard">${t('btn.leaderboard')}</button>` : '';
  if (card) {
    el.innerHTML =
      `<div class="bcard ${tone}"><h2>${title}</h2><p>${sub}</p>` + (daily ? `<p>${next}</p>` : '') +
      `<div class="brow"><button type="button" class="primary" data-pz="next">${nextLabel}</button>` +
      `<button type="button" data-pz="retry">${t('btn.retry')}</button><button type="button" data-pz="view">${t('btn.view')}</button></div>` +
      (analyze || share ? `<div class="brow">${share}${analyze}</div>` : '') +
      (board ? `<p class="small"><button type="button" class="linkbtn" data-pz="leaderboard">${t('btn.leaderboard')}</button></p>` : '') +
      `</div>`;
    bar.innerHTML = '';
    renderDailyNext();
    return;
  }
  el.innerHTML = '';
  bar.className = `resultbar ${tone}`;
  bar.innerHTML =
    `<p class="rbtext"><span class="chip ${s.solved ? s.puzzle.side : 'none'}"></span><strong>${title}</strong>` +
    (daily ? `<span class="rbsub">${sub}</span>` : s.solved && s.firstTry ? `<span class="rbsub">${t('pz.solvedFirst')}</span>` : !s.solved && puzzleAnyWin(s.puzzle) ? `<span class="rbsub">${t('pz.any.others')}</span>` : '') + next + `</p>` +
    `<div class="rbbtns"><button type="button" class="primary" data-pz="next">${nextLabel}</button>` +
    `<button type="button" data-pz="retry">${t('btn.retry')}</button>${share}${analyze}${board}` +
    `<button type="button" data-pz="card">${t('pz.showResult')}</button></div>`;
  renderDailyNext();
}

/** The countdown to the next daily puzzle in the finished daily's result; once a new day has begun, the way to its puzzle. */
function renderDailyNext() {
  if (!puzzleView || !puzzleView.daily) return;
  const now = dailyToday();
  const fresh = now.day !== puzzleView.daily.day;
  for (const el of document.querySelectorAll('.dlnext')) {
    if (!fresh) el.textContent = t('dl.next', { time: dailyCountdownText(dailyClock.msLeft()) });
    else if (!el.querySelector('button')) el.innerHTML = `<button type="button" class="linkbtn" data-pz="daily">${t('dl.open', { num: now.number })}</button>`;
  }
}

function onPuzzleClick(b) {
  const what = b.dataset.pz;
  if (!puzzleView || !(session instanceof PuzzleSession)) return;
  if (what === 'hint') puzzleHint();
  else if (what === 'solution') puzzleShowSolution();
  else if (what === 'skip' || what === 'next') puzzleNext();
  else if (what === 'retry') puzzleRetry();
  else if (what === 'again') puzzleTryAgain();
  else if (what === 'retrymove') puzzleRetryMove();
  else if (what === 'reset') {
    puzzleView.resetAsk = true;
    render();
  } else if (what === 'reset-no') {
    puzzleView.resetAsk = false;
    render();
  } else if (what === 'reset-yes') puzzleResetProgress();
  else if (what === 'bad') puzzleToggleBad();
  else if (what === 'export') puzzleExportMarks();
  else if (what === 'leaderboard') openLeaderboard();
  else if (what === 'share') dailyShare();
  else if (what === 'daily') openDaily();
  else if (what === 'all') startPuzzle(puzzlePick(puzzleOpenBand(), null));
  else if (what === 'analyze') analyzeCurrent();
  else if (what === 'view' || what === 'card') {
    puzzleView.card = what === 'view' ? 'closed' : 'open';
    renderPuzzleBanner();
    renderActions();
    const next = document.querySelector(what === 'view' ? '#resultbar [data-pz="card"]' : '#banner [data-pz="view"]');
    if (next && document.activeElement && document.activeElement.closest('#banner, #resultbar') === null) next.focus({ preventScroll: true });
  }
}

// ------------------------------------------------------------------------------------------------
// The daily puzzle (PUZZLES.md, "Daily puzzle"): one puzzle per UTC day, the same for everybody, on the normal puzzle
// screen with a "Daily" label. On the site the day and its puzzle come from GET /api/daily (the server's clock: a
// phone with a wrong clock still gets the right puzzle); the offline file uses the device clock and the embedded
// schedule (DAILY_SCHEDULE_DAYS). The record of each day (time spent, solved, first try, solution shown) stays in this
// browser under DAILY_STORAGE_KEY (src/daily.js dailyProgress).
// The solving time: a stopwatch on the monotonic clock (performance.now) runs while the daily puzzle is on screen and
// the player may move (from the end of the opening animation) and the tab is visible; it stops when the tab is hidden,
// another screen opens, or the puzzle is solved or its solution shown. The time of all visits that day adds up (a
// reload or Try again does not start it from zero); the time shown is the total when it was first solved.
// ------------------------------------------------------------------------------------------------

const DAILY_PATH = /^\/daily\/?$/;
const DAILY_HASH = '#daily';
const dailyMono = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const dailyClock = new DailyClock({ wall: () => Date.now(), mono: dailyMono });
const dailyWatch = new DailyStopwatch(dailyMono);
let dailyWatchDay = null; // the day the stopwatch runs for
let dailyServer = null; // {day, number, id}: the last answer of /api/daily
let dailySyncing = null;
let dailyProgressState = null;
let dailyCardDay = null; // the day the front page card shows

/** The address asks for the daily puzzle: /daily on the site, #daily (also offline). */
const dailyAddress = () => typeof location !== 'undefined' && (DAILY_PATH.test(location.pathname) || location.hash === DAILY_HASH);

function dailyProgressGet() {
  if (dailyProgressState) return dailyProgressState;
  let raw = null;
  try {
    const st = browserStorage();
    raw = st ? JSON.parse(st.getItem(DAILY_STORAGE_KEY) || 'null') : null;
  } catch (e) {
    raw = null;
  }
  dailyProgressState = dailyProgress(raw);
  return dailyProgressState;
}

function dailyProgressSave() {
  try {
    const st = browserStorage();
    if (st) st.setItem(DAILY_STORAGE_KEY, JSON.stringify(dailyProgressState));
  } catch (e) {
    // storage full or blocked: the record lives on in this page
  }
}

/** Asks the server for the day and its puzzle (on the site only). Resolves to true when it answered. */
function dailySync() {
  if (!onlineAvailable()) return Promise.resolve(false);
  if (dailySyncing) return dailySyncing;
  const sent = dailyMono();
  dailySyncing = fetch('/api/daily', { cache: 'no-store', headers: { Accept: 'application/json' } })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (!d || !dailyIsDay(d.day) || typeof d.id !== 'string' || !dailyClock.sync(d.now, sent, dailyMono())) return false;
      dailyServer = { day: d.day, number: d.number, id: d.id };
      renderDailyCard();
      return true;
    })
    .catch(() => false)
    .finally(() => {
      dailySyncing = null;
    });
  return dailySyncing;
}

/** Today's daily puzzle: {day, number, id}, from the server's answer, else from the clock and the embedded schedule. */
function dailyToday() {
  const day = dailyClock.today();
  if (dailyServer && dailyServer.day === day) return dailyServer;
  const known = puzzlesKnown();
  const sched = typeof DAILY_SCHEDULE_DAYS !== 'undefined' && DAILY_SCHEDULE_DAYS ? DAILY_SCHEDULE_DAYS : null;
  const scheduled = sched && Object.prototype.hasOwnProperty.call(sched, day) ? sched[day] : null;
  // on the site every puzzle can be loaded; the offline file has only the embedded ones
  const usable = scheduled && (onlineAvailable() || known.some((p) => p.id === scheduled));
  return { day, number: dailyNumber(day), id: usable ? scheduled : dailyFallbackId(day, known) };
}

/** The front page card, the Puzzles screen and #daily or /daily: opens today's puzzle as the daily puzzle. */
async function openDaily() {
  if (onlineAvailable() && !(dailyServer && dailyServer.day === dailyClock.today())) {
    if (homeView) setNotice(t('pz.loading'), true);
    await Promise.race([dailySync(), new Promise((r) => setTimeout(r, 3000))]); // never wait long for the server
  }
  const d = dailyToday();
  await dailyAskServer(d.day);
  await openPuzzles(d.id, { daily: d });
}

const dailyAsked = new Set(); // days the server was asked about (dailyAskServer)

/**
 * This browser has a puzzle token but no finished record of the day (its record was lost): the server may still know the
 * solve. Asked once per day and page, and never waited for long; its answer is used only for this browser's own result.
 */
async function dailyAskServer(day) {
  const token = puzzleProgressGet().token;
  if (!onlineAvailable() || !token || dailyAsked.has(day) || dailyFinished(dailyProgressGet().days[day])) return;
  const ask = puzzleSocialPost('/api/daily/stats', { day, token }).then((res) => {
    if (res.status !== 200 || !res.data || !res.data.stats) return;
    dailyAsked.add(day);
    if (!dailyAdopt(dailyProgressGet(), day, res.data.stats.me)) return;
    dailyKeepBest(dailyProgressGet(), dailyClock.today());
    dailyProgressSave();
  });
  await Promise.race([ask.catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
}

/** The daily puzzle is on screen and its day is `day`: the stopwatch may run (input allowed, tab visible, not finished). */
function dailyWatchWanted() {
  const v = puzzleView;
  if (!v || !v.daily || !(session instanceof PuzzleSession) || session.intro !== null || puzzleOver(session)) return false;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
  return !dailyFinished(dailyProgressGet().days[v.daily.day]);
}

/** The daily puzzle is shown and the player may move: the stopwatch starts. */
function dailyViewStart() {
  if (!dailyWatchWanted()) return;
  dailyRecord(dailyProgressGet(), puzzleView.daily.day);
  dailyProgressSave();
  dailyWatchDay = puzzleView.daily.day;
  dailyWatch.start();
  dailyResultOpened(puzzleView.daily.day);
  const el = byId('pz-dlstate');
  if (el) el.textContent = dailyStateText(puzzleView.daily.day);
}

/** Stops the stopwatch and adds its time to the day it ran for. */
function dailyWatchFlush() {
  const ms = dailyWatch.stop();
  if (dailyWatchDay && ms > 0) {
    dailyAddTime(dailyProgressGet(), dailyWatchDay, ms);
    dailyProgressSave();
  }
  dailyWatchDay = null;
}

/** A change to the record of the daily puzzle on screen: fn(progress, day). The stopwatch's time is added first. */
function dailyChange(fn) {
  if (!puzzleView || !puzzleView.daily) return;
  dailyWatchFlush();
  fn(dailyProgressGet(), puzzleView.daily.day);
  dailyProgressSave();
  if (dailyWatchWanted()) dailyViewStart();
  renderDailyCard();
}

/** The tab was hidden or shown again: the stopwatch stops or goes on; the day is asked for again. */
function dailyVisibility() {
  if (document.visibilityState === 'hidden') dailyWatchFlush();
  else {
    if (dailyWatchWanted()) dailyViewStart();
    if (homeView || (puzzleView && puzzleView.daily)) dailySync();
  }
}

/** The state of a day's record in words: "Not started yet", "Solved on the first try in 0:42", ... */
function dailyStateText(day) {
  const pr = dailyProgressGet();
  const st = dailyStatus(pr, day);
  const r = pr.days[day];
  if (st === 'first' || st === 'solved') return t('dl.state.' + st, { time: dailyTimeText(r.ms || 0) });
  return t('dl.state.' + st);
}

const dailyOpenedSent = new Set(); // days whose "opened" this page has sent

/** "Opened" for the day's puzzle (on the site): the server keeps the first time, to check the solving time. */
function dailyResultOpened(day) {
  if (!onlineAvailable() || dailyOpenedSent.has(day) || dailyFinished(dailyProgressGet().days[day])) return;
  dailyOpenedSent.add(day);
  puzzleSocialPost('/api/daily/open', { token: puzzleToken(), day });
}

/**
 * Sends the day's solve (on the site; once: the server keeps one per browser and day) with the moves, the first-try
 * judgement and the time of the day's record; the answer's stats are shown. A solve the server already has, or
 * refuses, only loads the stats.
 */
/** The share text of the open daily puzzle, or null when its day is not solved. */
function dailyShareGet() {
  const daily = puzzleView && puzzleView.daily;
  if (!daily) return null;
  const pr = dailyProgressGet();
  return dailyShareText(t, {
    number: daily.number,
    record: pr.days[daily.day],
    streak: dailyStreak(pr, daily.day).current,
    // the address that opens the daily puzzle (and shows the link preview); the offline file has none to share
    url: /^https?:$/.test(location.protocol) ? `${location.origin}/daily` : '',
  });
}

/**
 * "Share result": on phones and tablets the system share menu (Web Share API) where the browser offers it, else (and on
 * desktops) the clipboard. The link is part of the text, so apps that drop a separate url field still show it.
 */
async function dailyShare() {
  return shareResultText(dailyShareGet());
}

/** Shares a result text: the system share menu on touch screens (where offered), else the clipboard, with a notice. */
async function shareResultText(text) {
  if (!text) return;
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ text });
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return; // closed the share menu
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    setNotice(t('dl.shareCopied'), true);
  } catch (e) {
    setNotice(t('dl.shareFailed'));
  }
}

async function dailyResultSend(s, daily) {
  if (!onlineAvailable()) return;
  const pr = dailyProgressGet();
  const r = pr.days[daily.day];
  if (!r || !r.solved || r.sent) return dailyStatsLoad(daily.day);
  const body = { token: puzzleToken(), day: daily.day, moves: s.play.played.slice(), firstTry: r.firstTry, ms: r.ms || 0, name: myName(), show: settings.puzzleNames };
  const res = await puzzleSocialPost('/api/daily/result', body);
  if (res.status === 200 || (res.data && res.data.error === 'ALREADY_SUBMITTED')) {
    r.sent = true;
    dailyProgressSave();
  }
  if (res.status === 200 && res.data && res.data.stats) dailyStatsShow(daily.day, res.data.stats);
  else {
    if (res.data && res.data.error === 'TOO_FAST' && puzzleView && puzzleView.daily) puzzleView.dailyNote = 'dls.notCounted';
    dailyStatsLoad(daily.day);
  }
}

/** Loads the day's numbers and fastest list (on the site, once the daily puzzle is finished on the board). */
async function dailyStatsLoad(day) {
  if (!onlineAvailable()) return;
  const req = { day };
  const pr = puzzleProgressGet();
  if (pr.token) req.token = pr.token;
  const res = await puzzleSocialPost('/api/daily/stats', req);
  if (res.status === 200 && res.data && res.data.stats) dailyStatsShow(day, res.data.stats);
}

function dailyStatsShow(day, stats) {
  if (!puzzleView || !puzzleView.daily || puzzleView.daily.day !== day) return;
  puzzleView.dailyStats = stats;
  renderDailyStats();
}

/** Fills the daily box under the board, only once the daily puzzle is finished on the board (no spoilers). */
function renderDailyStats() {
  const el = byId('dlstats');
  if (!el || !puzzleView || !puzzleView.daily) return;
  const s = session;
  const finished = s instanceof PuzzleSession && (s.solved || s.phase === 'shown');
  const day = puzzleView.daily.day;
  puzzleSocialRenderDaily(el, finished ? puzzleView.dailyStats || null : null, {
    report: (entry) => dailyReportName(day, entry),
    reported: (entry) => puzzleReportedEntries.has(`daily:${day}:${entry}`),
    timeText: dailyTimeText,
  });
  if (finished && puzzleView.dailyNote) {
    const note = document.createElement('p');
    note.className = 'small muted';
    note.textContent = t(puzzleView.dailyNote);
    el.appendChild(note);
  }
}

/** Reports a name in a day's list. Resolves to true when it is (or already was) sent. */
async function dailyReportName(day, entry) {
  const res = await puzzleSocialPost('/api/daily/report', { token: puzzleToken(), day, entry });
  const ok = res.status === 200 || (res.data && res.data.error === 'ALREADY_REPORTED');
  if (ok) puzzleReportedEntries.add(`daily:${day}:${entry}`);
  return ok;
}

/** The days this browser may have a daily result for on the server. */
const dailyDaysOfProgress = () => Object.keys(dailyProgressGet().days);

/** Fills the front page card: number, state, countdown. Runs every second while the front page is shown. */
function renderDailyCard() {
  const box = byId('dailybox');
  if (!box || !homeView) return;
  const d = dailyToday();
  if (dailyCardDay && dailyCardDay !== d.day && onlineAvailable()) dailySync(); // midnight UTC passed: ask again
  dailyCardDay = d.day;
  const st = dailyStatus(dailyProgressGet(), d.day);
  box.classList.toggle('done', st === 'first' || st === 'solved');
  byId('dl-num').textContent = '#' + d.number;
  byId('dl-state').textContent = dailyStateText(d.day);
  byId('dl-streak').textContent = t('dl.streak', { n: dailyStreak(dailyProgressGet(), d.day).current });
  byId('dl-next').textContent = t('dl.next', { time: dailyCountdownText(dailyClock.msLeft()) });
}

// ------------------------------------------------------------------------------------------------
// Milestone 14: puzzle results on the server (who else solved a puzzle) and the leaderboard. Only on the site, never in
// the offline single file (onlineAvailable). The browser's random puzzle token is kept in the puzzle progress; the
// server keeps only a keyed hash of it. Nothing about other players is shown before the player has finished the puzzle
// (the server gives stats only to a browser that has sent a result). Names are drawn by src/puzzle-social.js with
// textContent only.
// ------------------------------------------------------------------------------------------------

const puzzleReportedEntries = new Set(); // "kind:entry" reported from this page
let lbPeriod = 'week';
let lbSeq = 0;

/** This browser's puzzle token; made (and saved) the first time it is needed. */
function puzzleToken() {
  const pr = puzzleProgressGet();
  if (!pr.token) {
    pr.token = newToken();
    puzzleProgressSave();
  }
  return pr.token;
}

/** "Puzzle opened": lets the server measure the time to the result. Nothing is shown from it. */
function puzzleResultOpened(p) {
  dailyViewStart();
  if (!onlineAvailable() || !puzzleResultCounts(p)) return; // Beginner: nothing is sent (progress stays in the browser)
  puzzleSocialPost(`/api/puzzles/${p.id}/open`, { token: puzzleToken() });
}

/**
 * Sends a finished puzzle (solved, or gaveUp when the solution is shown) with its moves; the server replays them. The
 * hint steps are the most ever used on this puzzle in this browser (so a solve after seeing the solution earlier never
 * counts as one without hints), at most 2. The answer's stats are shown in the panel.
 */
async function puzzleResultSend(s, outcome) {
  if (!onlineAvailable() || !puzzleResultCounts(s.puzzle)) return; // Beginner: never sent, never on the leaderboard
  const id = s.puzzle.id;
  const pr = puzzleProgressGet();
  const hints = Math.min(2, Math.max(s.hintSteps, pr.hints[id] || 0));
  const body = { token: puzzleToken(), outcome, hints, attempts: s.attempts, moves: s.play.played.slice(), name: myName(), show: settings.puzzleNames };
  const res = await puzzleSocialPost(`/api/puzzles/${id}/result`, body);
  if (res.status !== 200 || !res.data || !res.data.stats) return; // ignored or unreachable: show nothing
  pr.sent[id] = true;
  puzzleProgressSave();
  if (session === s && puzzleView) {
    puzzleView.stats = res.data.stats;
    renderPuzzleStats();
  }
}

/** Fills the "who else solved it" box, only once this puzzle is finished on the board. */
function renderPuzzleStats() {
  const el = byId('pzstats');
  if (!el) return;
  const s = session;
  const finished = s instanceof PuzzleSession && (s.solved || s.phase === 'shown');
  puzzleSocialRenderStats(el, finished && puzzleView && puzzleView.stats, {
    report: (entry) => puzzleReportName('puzzle', entry, s.puzzle.id),
    reported: (entry) => puzzleReportedEntries.has('puzzle:' + entry),
    openLeaderboard,
  });
}

/** Reports a shown name (reason "offensive name in a puzzle list"). Resolves to true when it is (or already was) sent. */
async function puzzleReportName(kind, entry, puzzleId) {
  const body = { token: puzzleToken(), kind, entry };
  if (kind === 'puzzle') body.puzzleId = puzzleId;
  const res = await puzzleSocialPost('/api/puzzles/report', body);
  const ok = res.status === 200 || (res.data && res.data.error === 'ALREADY_REPORTED');
  if (ok) puzzleReportedEntries.add(kind + ':' + entry);
  return ok;
}

function openLeaderboard() {
  if (!onlineAvailable()) return;
  showOverlay('leaderboard');
  loadLeaderboard(lbPeriod);
}

async function loadLeaderboard(period) {
  lbPeriod = period;
  const seq = ++lbSeq;
  document.querySelectorAll('input[name="lbperiod"]').forEach((el) => (el.checked = el.value === period));
  const body = byId('lb-body');
  body.replaceChildren();
  byId('lb-msg').textContent = t('lb.loading');
  const req = { period };
  const pr = puzzleProgressGet();
  if (pr.token) req.token = pr.token;
  const res = await puzzleSocialPost('/api/leaderboard', req);
  if (seq !== lbSeq) return;
  if (res.status !== 200 || !res.data || !Array.isArray(res.data.top)) {
    byId('lb-msg').textContent = t('lb.failed');
    return;
  }
  byId('lb-msg').textContent = '';
  puzzleSocialRenderBoard(body, res.data, {
    report: (entry) => puzzleReportName('leaderboard', entry),
    reported: (entry) => puzzleReportedEntries.has('leaderboard:' + entry),
  });
}

/** The puzzle ids this browser may have results for on the server. */
function puzzleIdsOfProgress() {
  const pr = puzzleProgressGet();
  const beginner = new Set(puzzleBeginnerEmbedded().map((p) => p.id)); // never on the server: not sent here either
  return [...new Set([...Object.keys(pr.sent), ...Object.keys(pr.solved), ...Object.keys(pr.attempts), ...Object.keys(pr.hints)])].filter((id) => !beginner.has(id));
}

/** Settings, "Show my name in puzzle lists": saved, and sent for the results already on the server. */
function setPuzzleNames(on) {
  settings.puzzleNames = on;
  saveSettings();
  const pr = puzzleProgressGet();
  if (!onlineAvailable() || !pr.token) return;
  puzzleSocialPost('/api/puzzles/visibility', { token: pr.token, ids: puzzleIdsOfProgress(), show: on, name: settings.name || null });
  puzzleSocialPost('/api/daily/visibility', { token: pr.token, days: dailyDaysOfProgress(), show: on, name: settings.name || null });
}

/**
 * Settings, "Delete my puzzle results": deletes this browser's results for every puzzle in its progress and its
 * leaderboard entry, then starts a new token (the old one is forgotten). The progress in this browser stays.
 */
async function deletePuzzleResults() {
  const pr = puzzleProgressGet();
  const msg = byId('pzdel-msg');
  byId('pzdel-ask').hidden = true;
  if (!pr.token) {
    msg.textContent = t('set.deleted');
    return;
  }
  msg.textContent = '';
  const res = await puzzleSocialPost('/api/puzzles/delete', { token: pr.token, ids: puzzleIdsOfProgress() });
  const daily = await puzzleSocialPost('/api/daily/delete', { token: pr.token, days: dailyDaysOfProgress() });
  if (res.status !== 200 || daily.status !== 200) {
    msg.textContent = t('set.deleteFailed');
    return;
  }
  pr.token = null;
  pr.sent = {};
  puzzleProgressSave();
  for (const r of Object.values(dailyProgressGet().days)) r.sent = false;
  dailyProgressSave();
  if (puzzleView) puzzleView.stats = null;
  msg.textContent = t('set.deleted');
  if (session) render();
}

// ------------------------------------------------------------------------------------------------
// Puzzle Rush (PUZZLES.md, "Puzzle Rush"): 3 minutes, 3 strikes, quick puzzles only, harder as the score grows. The
// rules, the order of the puzzles and the clock are in src/rush.js (pure, time passed in); this part draws them. The
// puzzle on the board is a normal PuzzleSession (its move check is the shared solver's), with no hint, no skip, no
// pause and no opening animation. The clock is the monotonic clock (performance.now), so it runs on while the tab is
// hidden. #rush is the start screen (the choice of the mode; also offline), #rush/3min and #rush/survival a run, and
// #rush/results the end screen: it shows the last run stored in this browser, so a reload, Back or a link leads to the
// results again. The second mode, Survival, has no time limit and uses every puzzle (PUZZLES.md, "Survival").
// ------------------------------------------------------------------------------------------------

const RUSH_HASH = '#rush';
const RUSH_RESULTS_HASH = '#rush/results';
const RUSH_RUN_HASH = { time: '#rush/3min', survival: '#rush/survival' };
/** What the address says about Puzzle Rush: 'start', 'results', 'time' or 'survival' (a run), or null. */
function rushAddress() {
  if (location.hash === RUSH_HASH) return 'start';
  if (location.hash === RUSH_RESULTS_HASH) return 'results';
  return Object.keys(RUSH_RUN_HASH).find((mode) => location.hash === RUSH_RUN_HASH[mode]) || null;
}
const RUSH_REPLY_MS = 200; // the defender's reply in a win in 2 comes after this pause (a normal puzzle: PUZZLE_REPLY_MS)
const RUSH_NEXT_MS = 250; // after a solve, the next puzzle comes after this pause (the move is seen landing)
const RUSH_TICK_MS = 200; // how often the top bar's clock is brought up to date
const RUSH_SKIP_GUARD_MS = 250; // the second click of a double click does not skip the right move after a strike
const RUSH_SAVE_MS = 5000; // Survival: how often the time played is stored between answers
const rushRealNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
/** The run's time. 3 minutes: the monotonic clock itself (no pause). Survival: only the time the page was in view (rushView.away). */
const rushNow = () => (rushView && rushView.away ? (rushView.away.since === null ? rushRealNow() : rushView.away.since) - rushView.away.ms : rushRealNow());
// rushView: {run (RushRun), timer, tick (interval), line: null | {kind: 'ok' | 'step' | 'bad', move?}, result, away} while
// Puzzle Rush is on screen; result: the run's result once it has ended (the end screen); away (Survival): {ms, since}, the
// time the page was not in view, which does not count; strikeAt: when the right move after a strike appeared
let rushView = null;

/** The start screen is shown (its run is only a placeholder that never starts). */
const rushChoosing = () => Boolean(rushView && rushView.run.phase === 'idle');

/** Opens the start screen (#rush): the choice of the mode, over an empty board. The puzzles start loading meanwhile. */
function openRushStart() {
  puzzleLoadAll();
  leaveOnline(); // also ends a rush still on screen
  closeOverlays();
  rushView = { run: new RushRun({ pool: {}, seed: 0 }), timer: 0, tick: 0, line: null, result: null, best: null };
  setNotice('');
  resignOpen = false;
  abortOpen = false;
  rushShow({ id: '', type: 'defend', side: 'r', m: 2, line: ['+a1'], moves: '', config: { ...plainConfig(), size: 5 } });
  navGo();
}

/** The Survival run in progress stored in this browser (rushSavedRun), or null. */
function rushSurvivalStored() {
  try {
    return rushSavedRun(JSON.parse(browserStorage().getItem(RUSH_SURVIVAL_KEY) || 'null'));
  } catch (e) {
    return null;
  }
}

/** Stores the Survival run on screen (run = null: none any more). rushView.stored: this browser really keeps it. */
function rushSurvivalStore(run) {
  try {
    const st = browserStorage();
    if (!run) st.removeItem(RUSH_SURVIVAL_KEY);
    else st.setItem(RUSH_SURVIVAL_KEY, JSON.stringify(run.save(rushNow())));
    if (rushView) {
      rushView.stored = Boolean(run);
      rushView.savedAt = rushRealNow();
    }
  } catch (e) {
    /* storage full or blocked: the run lasts for this visit only */
  }
}

/** A Survival run is being played on this page (from its first puzzle to its end). */
const rushSurvivalOn = () => Boolean(rushView && rushView.away && !rushView.result);

/**
 * The stored run is no longer the one on screen: another tab played on. That tab's strikes and solves count, so this one
 * takes them over instead of writing its own older run over them.
 */
function rushSurvivalStale() {
  if (!rushSurvivalOn() || !rushView.stored) return false;
  const s = rushSurvivalStored();
  const { run } = rushView;
  return !s || s.seed !== run.seed || s.answers.length !== run.answers.length;
}

/** Goes on with what another tab left: its run, or the end screen or start screen if that tab ended the run. */
function rushSurvivalTakeOver() {
  if (rushSurvivalStored()) openRush('survival');
  else if ((rushRecordGet().last || {}).mode === 'survival') openRushResults();
  else openRushStart();
}

/** The page was hidden or shown again: Survival's time stands still while it is hidden, and the run is stored. */
function rushVisibility() {
  if (!rushSurvivalOn()) return;
  const { away } = rushView;
  if (document.visibilityState === 'hidden') {
    if (away.since === null) away.since = rushRealNow();
    if (!rushSurvivalStale()) rushSurvivalStore(rushView.run);
  } else if (away.since !== null) {
    away.ms += rushRealNow() - away.since;
    away.since = null;
    if (rushSurvivalStale()) rushSurvivalTakeOver();
  }
}

/** Survival: the right move is on the board after a strike, until the next puzzle comes. */
const rushRevealing = () => Boolean(rushView && rushView.away && !rushView.result && rushView.strikeAt);

/** A click, tap or key while the right move is shown: on to the next puzzle at once. */
function rushRevealSkip() {
  if (rushRealNow() - rushView.strikeAt < RUSH_SKIP_GUARD_MS) return;
  clearTimeout(rushView.timer);
  rushNext();
}

let rushAsking = null; // {mode, ticket}: the server is being asked for a run

/** Asks the server for a run: {run, seed, config}, or null (no answer in time, refused, or it has other puzzles than this page). */
async function rushAskServer(mode, pool) {
  const late = new Promise((resolve) => setTimeout(resolve, RUSH_BOARD_START_WAIT_MS, null));
  const res = await Promise.race([puzzleSocialPost('/api/rush/start', { mode }), late]);
  return res && res.status === 200 && rushBoardStartUsable(res.data, mode, rushBoardSequence(mode, pool, rushWarmupEmbedded())) ? res.data : null;
}

/** Will this run count for the leaderboard? (Started by the server; Survival: not longer ago than the server accepts.) */
const rushRanked = (run) => Boolean(run.server) && (run.mode !== 'survival' || Date.now() - run.server.at < RUSH_BOARD_LIMITS.survivalExpiryMs);

/** Starts a run of `mode`: every band it uses is loaded first (a rush ramps through them all), then the 3-2-1 countdown (3 minutes only).
 * A Survival run in progress (a reload, or left for another screen) goes on where it was. */
async function openRush(mode) {
  const bands = mode === 'survival' ? RUSH_SURVIVAL_BANDS : RUSH_BANDS;
  const wait = puzzleLoadAll(bands);
  if (wait) {
    if (homeView) setNotice(t('pz.loading'), true);
    else byId('status').innerHTML = `<strong>${t('pz.loading')}</strong>`;
    const ticket = openTicket;
    await wait;
    if (ticket !== openTicket) return; // another screen was opened meanwhile
  }
  const pool = rushModePool(mode, puzzlesKnown());
  if (!pool.easy.length && !pool.medium.length && !pool.hard.length) {
    setNotice(t('pz.none'));
    return;
  }
  // a new run is started by the server, which gives its seed; without an answer it is a local run, "not ranked"
  let server = null;
  if (onlineAvailable() && !puzzleLoadAll(bands) && !(mode === 'survival' && rushSurvivalStored())) {
    const ticket = openTicket;
    if (rushAsking && rushAsking.mode === mode && rushAsking.ticket === ticket) return; // a double click
    rushAsking = { mode, ticket };
    if (!homeView) byId('status').innerHTML = `<strong>${t('rush.ready')}</strong>`;
    server = await rushAskServer(mode, pool);
    if (ticket !== openTicket) return; // another screen was opened meanwhile
    rushAsking = null;
  }
  leaveOnline(); // also ends a rush still on screen (a Survival run is stored)
  closeOverlays();
  const saved = mode === 'survival' ? rushSurvivalStored() : null;
  // the puzzle files did not load: going on without them would change the run's sequence
  if (saved && puzzleLoadAll()) {
    openRushStart();
    setNotice(t('rush.loadFail'));
    return;
  }
  const now = rushNow();
  const run = saved ? RushRun.restore(saved, { pool, warmup: rushWarmupEmbedded(), now }) : new RushRun({ pool, warmup: rushWarmupEmbedded(), seed: server ? server.seed : rushSeed(), rules: RUSH_MODES[mode], server: server && { id: server.run, at: Date.now() } });
  if (!saved) run.start(now);
  run.tick(now); // without a countdown the run begins at once
  rushView = { run, timer: 0, tick: 0, line: null, result: null, best: null };
  if (mode === 'survival') {
    rushView.away = { ms: 0, since: document.visibilityState === 'hidden' ? now : null };
    if (run.phase !== 'over') rushSurvivalStore(run);
  }
  rushView.tick = setInterval(rushTick, RUSH_TICK_MS);
  setNotice('');
  resignOpen = false;
  abortOpen = false;
  if (run.phase === 'over') {
    // no puzzles, or a reload while the right move of the third strike was shown: the end screen, over the last puzzle
    const last = run.answers.map((a) => puzzlesKnown().find((p) => p.id === a.id)).filter(Boolean).pop();
    if (last) rushShow(last);
    rushFinish();
    return navGo();
  }
  rushShow(run.upcoming || run.current()); // drawn under the countdown's cover; no move until the clock starts
  navGo();
}

/**
 * The end screen of the last run (#rush/results), from the browser's record: the same card as when the run ended. Behind
 * it is the run's last puzzle (the one the time ran out on, if any) that is known without loading anything. Without a stored run: the Puzzles screen.
 */
function openRushResults() {
  const last = rushRecordGet().last;
  if (!last) {
    navRun(() => history.replaceState({ s: 'puzzle', back: (history.state || {}).back }, '', `${navBase()}#puzzles`));
    openPuzzles(null, { note: t('rush.noLast') });
    return;
  }
  leaveOnline();
  closeOverlays();
  rushView = { run: rushEndedRun(last), timer: 0, tick: 0, line: null, result: last, best: { best: last.best }, place: last.run && last.ranked !== false ? '' : 'unranked' };
  setNotice('');
  resignOpen = false;
  abortOpen = false;
  const known = new Map(puzzlesKnown().map((p) => [p.id, p]));
  const shown = last.puzzles.concat(last.unfinished || []).filter((p) => known.has(p.id)).pop();
  rushShow(shown ? { ...known.get(shown.id), band: shown.band } : puzzlesKnown()[0]);
  navGo();
  if (rushView.place === '') rushAskPlace(rushView, last);
}

/** The warm-up puzzles embedded in the page (build.mjs, puzzles/warmup.json): the first of every run. */
function rushWarmupEmbedded() {
  return puzzleBeginnerEmbedded();
}

/**
 * True while a puzzle that accepts any King (the Beginner band, also a Rush warm-up) is on the board: a click on a
 * tower then takes the whole tower (a whole tower one step onto a tower always makes one of its Kings).
 */
function puzzleWholeTowerNow() {
  return Boolean((rushView || puzzleView) && session instanceof PuzzleSession && puzzleAnyWin(session.puzzle));
}

/** Ends Puzzle Rush (another screen was opened). */
function leaveRush() {
  if (!rushView) return;
  if (rushSurvivalOn() && !rushSurvivalStale()) {
    if (rushView.run.phase === 'play') rushSurvivalStore(rushView.run);
    else rushRecordRun(rushView); // left while the right move of the third strike was shown: the run counts
  }
  clearTimeout(rushView.timer);
  clearInterval(rushView.tick);
  rushView = null;
}

/** The player may move: the clock runs and the puzzle on the board is the run's current one. */
const rushPlaying = () => Boolean(rushView && rushView.run.phase === 'play' && rushView.run.current() && session instanceof PuzzleSession && session.puzzle.id === rushView.run.current().id);

/** Puts puzzle p on the board, at once (no opening animation, no drop-in). */
function rushShow(p) {
  session = new PuzzleSession(p);
  session.subscribe(() => {
    selection = null;
    render();
  });
  selection = null;
  pulsePly = session.state.plies;
  dismissedBannerPly = -1;
  render();
  byId('board').dataset.rushPuzzle = p.id; // read by the browser test
}

/** Every RUSH_TICK_MS: the countdown, the clock, and the end when the time is up (whatever is happening). */
function rushTick() {
  const v = rushView;
  if (!v) return;
  const run = v.run;
  const before = run.phase;
  run.tick(rushNow());
  if (run.phase === 'over' && before !== 'over') return rushFinish();
  if (before !== run.phase) render(); // the countdown is over: the cover goes, the puzzle can be played
  else rushBarTime();
  if (rushSurvivalOn() && rushView.away.since === null && rushRealNow() - rushView.savedAt >= RUSH_SAVE_MS && !rushSurvivalStale()) rushSurvivalStore(run);
}

/**
 * After the player's move in a rush (PuzzleSession.submit's result). now: the run's time when the move was made: a solve
 * made before the time ran out counts, however long the page took to check and draw it.
 */
function rushAfterMove(res, now) {
  const v = rushView;
  const s = session;
  if (rushSurvivalStale()) return rushSurvivalTakeOver();
  if (!res.right) {
    // a strike: the right move is shown for at most RUSH_RULES.revealMs, then the next puzzle (or the end screen)
    const r = v.run.answer(now, false, s.wrongMove ? [...s.wrongMove.played, s.wrongMove.move] : null);
    if (!r.ok) return rushFinish(); // the time was already up
    if (rushSurvivalOn()) {
      rushSurvivalStore(v.run); // before the right move is shown: a reload cannot take the strike back
      v.strikeAt = rushRealNow();
    }
    s.backToPlay();
    const right = s.revealStep();
    v.line = { kind: 'bad', move: right };
    render();
    v.timer = setTimeout(rushNext, v.run.rules.revealMs);
    return;
  }
  if (s.solved) {
    const r = v.run.answer(now, true, s.play.played.slice());
    if (!r.ok) return rushFinish();
    if (rushSurvivalOn()) rushSurvivalStore(v.run);
    v.line = { kind: 'ok' };
    render();
    v.timer = setTimeout(rushNext, RUSH_NEXT_MS);
    return;
  }
  // a right move with more to come: the opponent's reply follows quickly, then the player moves again
  v.line = { kind: 'step' };
  render();
  v.timer = setTimeout(() => {
    if (rushView === v && session === s) s.playReply();
  }, RUSH_REPLY_MS);
}

/** The next puzzle of the run, or the end screen. */
function rushNext() {
  const v = rushView;
  if (!v) return;
  v.strikeAt = 0;
  const p = v.run.next(rushNow());
  if (!p) return rushFinish();
  if (rushSurvivalOn()) rushSurvivalStore(v.run);
  rushShow(p);
}

/** The run has ended: its result, the personal best of its mode and the last run are stored. */
function rushRecordRun(v) {
  v.result = v.run.result();
  v.best = rushKeepBest(rushRecordGet(), v.result, new Date().toISOString().slice(0, 10));
  rushKeepLast(rushRecordGet(), v.result, v.best.best); // stored now, at the end of the run, for #rush/results
  const ranked = onlineAvailable() && rushRanked(v.run);
  if (ranked) rushRecordGet().last.run = v.run.server.id;
  rushRecordSave();
  if (v.away) rushSurvivalStore(null);
  v.place = ranked ? 'sending' : 'unranked';
  if (ranked) rushSubmit(v);
}

/**
 * Sends an ended run the server started: its answers with their moves. The server works out the score itself
 * (server/rush-check.js). A few more tries if it cannot be reached; whatever goes wrong, the page says only "Not ranked".
 */
async function rushSubmit(v) {
  const last = rushRecordGet().last;
  const { id } = v.run.server;
  const body = { token: puzzleToken(), run: id, name: settings.puzzleNames ? myName() : null, answers: rushBoardAnswers(v.run.answers) };
  const keepalive = JSON.stringify(body).length < 60_000; // goes on if the page is closed now (browsers allow 64 KB)
  let res = null;
  for (const wait of [0, 700, 1500]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    res = await puzzleSocialPost('/api/rush/finish', body, { keepalive });
    if (res.status && res.status < 500) break;
  }
  // an earlier try may have arrived although its answer did not: then the board knows
  if (res.status === 409) return rushAskPlace(v, last);
  const ok = res.status === 200 && Boolean(res.data);
  rushKeepRanked(id, ok);
  rushSetPlace(v, (ok && res.data.week) || 'unranked');
}

/** Remembers with the last run whether it was put on the leaderboard (unless another run has ended since). */
function rushKeepRanked(id, ranked) {
  const { last } = rushRecordGet();
  if (!last || last.run !== id) return;
  last.ranked = ranked;
  rushRecordSave();
}

/** The end screen's place, from the board of this week: the run was sent earlier, or its answer got lost. */
async function rushAskPlace(v, last) {
  const { token } = puzzleProgressGet();
  const res = token ? await puzzleSocialPost('/api/rush/board', { token, mode: last.mode, period: 'week' }) : null;
  const me = res && res.status === 200 && res.data ? res.data.me : null;
  // no place: a run of an earlier week was ranked then, and nothing is said about it now
  rushSetPlace(v, me && me.score >= last.score ? me : last.ranked ? '' : 'unranked');
}

/** place: 'sending', 'unranked', '' or {rank, tied}. Only the text of the line changes (it has a fixed height). */
function rushSetPlace(v, place) {
  v.place = place;
  if (rushView !== v) return;
  const el = byId('rush-place');
  if (!el) return;
  el.textContent = rushPlaceText(v);
  el.classList.toggle('rushunranked', place === 'unranked');
}

function rushPlaceText(v) {
  if (v.place && v.place.rank) return t(v.place.tied ? 'rb.weekTied' : 'rb.week', { rank: v.place.rank });
  return v.place ? t('rb.' + v.place) : '';
}

/** The run has ended (time, strikes or no puzzle left): the end screen. */
function rushFinish() {
  const v = rushView;
  if (!v || v.result) return;
  clearTimeout(v.timer);
  clearInterval(v.tick);
  rushRecordRun(v);
  selection = null;
  render();
  navRun(navRushEnded);
  const first = document.querySelector('#banner [data-rush="again"]');
  if (first) first.focus({ preventScroll: true });
}

/**
 * Survival: the run so far, one small box per answered puzzle, the newest always in view. A row of fixed height on
 * phones, three rows beside the board on wide screens; it scrolls inside, so nothing moves however long the run is. The
 * boxes become links on the end screen only: during a run a missed puzzle cannot be opened.
 */
function renderRushStrip() {
  const el = byId('rushstrip');
  const on = Boolean(rushView && rushView.run.mode === 'survival');
  document.querySelector('.app').classList.toggle('survival', on); // the board leaves room for the row (CSS)
  el.hidden = !on;
  const list = on ? rushView.run.answers : [];
  const key = on ? `${rushView.run.seed}/${list.length}` : '';
  if (el.dataset.key === key) return; // drawn already; the player's own scrolling stays too
  el.dataset.key = key;
  el.innerHTML = list.map((a, i) => `<span class="rushbox ${a.right ? 'ok' : 'bad'}"><span class="rbn">${i + 1}</span><span>${a.right ? '\u2713' : '\u2717'}</span></span>`).join('');
  el.scrollTop = el.scrollHeight;
  el.scrollLeft = el.scrollWidth;
}

/** The top bar: time left, score and strikes. Fixed widths (CSS), so nothing moves when the clock ticks. */
function renderRushBar() {
  const bar = byId('rushbar');
  bar.hidden = !rushView;
  renderRushStrip();
  byId('rushcover').hidden = !rushView || rushView.run.phase !== 'countdown';
  if (!rushView) return;
  const run = rushView.run;
  const max = run.rules.strikes;
  if (rushChoosing()) {
    bar.innerHTML = `<b>${t('rush.title')}</b>`; // the start screen: the bar keeps its place, so the board does not move when the run starts
    return;
  }
  const up = run.mode === 'survival'; // no time limit: the time played, as information
  const label = t(up ? 'rush.elapsed' : 'rush.time');
  bar.classList.toggle('survival', up);
  let icons = '';
  for (let i = 0; i < max; i++) icons += `<span class="rkx${i < run.strikes ? ' on' : ''}" aria-hidden="true">${i < run.strikes ? '\u2717' : ''}</span>`;
  bar.innerHTML =
    `<span class="rbtime" title="${escapeAttr(label)}"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9.5 2.5h5"/></svg>` +
    `<span class="sr">${label}</span><b id="rush-time" class="rnum"></b></span>` +
    `<span class="rbscore"><span class="rlbl">${t('rush.score')}</span><b class="rnum">${run.score}</b></span>` +
    `<span class="rbstrikes" role="img" aria-label="${escapeAttr(t('rush.strikesAria', { n: run.strikes, max }))}">` +
    `<span class="rlbl" aria-hidden="true">${t('rush.strikes')}</span>${icons}<b class="rnum" aria-hidden="true">${run.strikes}/${max}</b></span>`;
  rushBarTime();
}

/** Only the clock and the countdown's number change on a tick (text only: no layout change). */
function rushBarTime() {
  if (!rushView) return;
  const run = rushView.run;
  const now = rushNow();
  const left = run.timeLeft(now);
  const el = byId('rush-time');
  if (el) {
    const text = run.mode === 'survival' ? rushElapsedText(run.elapsed(now)) : rushClockText(left);
    if (el.textContent !== text) el.textContent = text;
    el.parentElement.classList.toggle('low', run.phase === 'play' && left <= 10_000);
  }
  const n = byId('rush-count');
  const c = String(run.countdownLeft(now) || '');
  if (n && n.textContent !== c) n.textContent = c;
}

/** The rush panel: the goal (a rush has no hints, so the goal is shown at once), the side, the last answer, the band. */
function renderRushPanel() {
  const top = byId('side-top');
  const bottom = byId('side-bottom');
  const v = rushView;
  if (rushChoosing()) {
    top.className = 'pside';
    bottom.className = 'pside';
    top.innerHTML = bottom.innerHTML = '';
    return;
  }
  const p = session.puzzle;
  const counting = v.run.phase === 'countdown';
  const you = counting ? '' : `<p class="pzyou ${p.side}"><span class="disc"></span><b>${t('pz.youPlay.' + p.side)}</b></p>` + rushLineHtml();
  top.className = `pside puzzlepanel rushpanel side-${p.side} ${p.side}`;
  const number = v.run.answers.length + (v.result ? 0 : 1);
  top.innerHTML =
    `<div class="nameline"><span class="disc"></span><b>${counting ? t('rush.ready') : puzzleTaskText(p)}</b></div>` + you +
    `<p class="pzprog muted small"><span>${t('rush.title')} · ${rushModeName(v.run.mode)}${!v.result && !rushRanked(v.run) ? ` · <b class="rushlocal">${t('rb.unranked')}</b>` : ''}</span>` +
    (counting || v.result ? '' : `<span>${t('rush.puzzle', { n: number, band: t('pz.band.' + (p.band === 'warmup' ? PUZZLE_BEGINNER : p.band)) })}</span>`) + `</p>`;
  const hands = counting
    ? ''
    : [p.side, otherColor(p.side)]
        .map((c) => `<div class="pzhand ${c}${c === p.side ? ' mine' : ''}"><span class="disc"></span><b>${colourName(c)}</b>${c === p.side ? `<small class="stag you">${t('pz.you')}</small>` : ''}${reserveHtml(c)}</div>`)
        .join('');
  bottom.className = `pside pzhands rushhands side-${p.side}`;
  bottom.innerHTML = you + hands;
}

/** The last answer: a mark and words, not colour alone ("✓ Correct", "✗ Strike! The right move was c5-c2"). */
function rushLineHtml() {
  const line = rushView.line;
  if (!line) return '<p class="pzline rushline" aria-hidden="true"></p>'; // keeps its height
  if (line.kind === 'bad') {
    const move = line.move ? escapeAttr(showNotation(line.move)) : '';
    return `<p class="pzline bad rushline"><span class="pzmark" aria-hidden="true">\u2717</span><b>${t('rush.bad', { move })}</b></p>`;
  }
  return `<p class="pzline ok rushline"><span class="pzmark" aria-hidden="true">\u2713</span><b>${t(line.kind === 'ok' ? 'rush.ok' : 'rush.step')}</b></p>`;
}

function renderRushStatus() {
  const v = rushView;
  const p = session.puzzle;
  let html;
  if (rushChoosing()) html = `<strong>${t('rush.choose')}</strong>`;
  else if (v.result) html = `<strong>${rushOverText(v.result)}</strong>`;
  else if (v.run.phase === 'countdown') html = `<strong>${t('rush.ready')}</strong>`;
  else if (v.line && v.line.kind === 'bad' && !rushPlaying()) html = `<span class="chip ${p.side}"></span><strong class="pzrefuted">${rushLineText()}</strong>`;
  else html = `<span class="chip ${p.side}"></span><strong>${puzzleTaskText(p)}</strong>`;
  byId('status').innerHTML = html;
}

const rushLineText = () => t('rush.bad', { move: rushView.line.move ? escapeAttr(showNotation(rushView.line.move)) : '' });

const rushModeName = (mode) => t('rush.mode.' + mode);

/** Why the run ended; in Survival "no more puzzles" means that the player has been through every one there is. */
const rushOverText = (r) => t(r.mode === 'survival' && r.reason === 'pool' ? 'rush.over.cleared' : 'rush.over.' + r.reason);

/** The Leaderboard button of the start and end screens (not in the offline file). */
const rushBoardButton = () => (onlineAvailable() ? `<button type="button" data-rush="board">${t('btn.leaderboard')}</button>` : '');

/** The start screen: the two modes, each with its rule and its personal best. */
function rushStartHtml() {
  const rec = rushRecordGet();
  const saved = rushSurvivalStored(); // a Survival run in progress: its button goes on with it
  const right = saved ? saved.answers.filter((a) => a.right).length : 0;
  const drop = saved
    ? `<button type="button" class="linkbtn quiet" data-rush="${rushView.dropAsk ? 'drop-yes' : 'drop'}">${t(rushView.dropAsk ? 'rush.dropAsk' : 'rush.drop', { n: right })}</button>`
    : '';
  const mode = (m) =>
    `<button type="button" class="rushmode" data-rush="run" data-mode="${m}"><b>${rushModeName(m)}</b><small>${m === 'survival' && saved ? t('rush.continue', { n: right, s: saved.answers.length - right }) : t(m === 'survival' ? 'rush.survivalSub' : 'rush.timeSub')}</small>` +
    (rec.best[m] ? `<small class="rushhomebest">${t('rush.bestShort', { n: rec.best[m].score })}</small>` : '') + `</button>`;
  return `<div class="bcard rushcard rushstart"><h2>${t('rush.title')}</h2><p>${t('rush.choose')}</p>${Object.keys(RUSH_MODES).map(mode).join('')}${drop}` +
    `<div class="brow"><button type="button" data-rush="puzzles">${t('rush.allPuzzles')}</button>${rushBoardButton()}</div></div>`;
}

/** The end screen, over the board; before a run, the start screen. */
function renderRushBanner() {
  const el = byId('banner');
  byId('resultbar').hidden = true;
  document.querySelector('.app').classList.remove('pzover');
  const r = rushView.result;
  el.hidden = !r && !rushChoosing();
  if (rushChoosing()) {
    el.innerHTML = rushStartHtml();
    return;
  }
  if (!r) {
    el.innerHTML = '';
    return;
  }
  const rec = rushRecordGet();
  const isNew = rushView.best && rushView.best.best;
  // the best before this run when it was beaten ("New personal best!"), else the best (perhaps this run's own score)
  const best = isNew ? null : rec.best[r.mode] ? rec.best[r.mode].score : r.score;
  const acc = r.answered ? t('rush.accuracyValue', { p: rushPercent(r.accuracy), n: r.score, total: r.answered }) : '–';
  const average = r.mode === 'survival' ? rushAverageMs(r) : null;
  const times = average === null ? '' : `<dt>${t('rush.elapsed')}</dt><dd>${rushElapsedText(r.ms)}</dd><dt>${t('rush.average')}</dt><dd>${rushElapsedText(average)}</dd>`;
  const oldGrid = r.mode === 'survival' && el.querySelector('.rbgrid');
  const scrolled = oldGrid ? oldGrid.scrollTop : null;
  el.innerHTML =
    `<div class="bcard rushcard ${r.mode}"><h2>${rushOverText(r)}</h2><p class="rushmodeline">${rushModeName(r.mode)}</p>` +
    `<p class="rushscore"><b class="rnum">${r.score}</b><span>${t('rush.solved', { n: r.score })}</span></p>` +
    `<p id="rush-place" class="rushplace${rushView.place === 'unranked' ? ' rushunranked' : ''}" role="status">${rushPlaceText(rushView)}</p>` +
    (isNew ? `<p class="rushbest"><span aria-hidden="true">\u2605 </span>${t('rush.newBest')}</p>` : '') +
    `<dl>${best === null ? '' : `<dt>${t('rush.best')}</dt><dd>${best}</dd>`}<dt>${t('rush.accuracy')}</dt><dd>${acc}</dd>${times}</dl>` +
    `<div class="brow"><button type="button" class="primary" data-rush="again">${t('rush.again')}</button>` +
    `<button type="button" data-rush="share">${t('rush.share')}</button></div>` +
    rushBoxesHtml(r.puzzles || [], r.unfinished) +
    `<div class="brow"><button type="button" data-rush="puzzles">${t('rush.allPuzzles')}</button>${rushBoardButton()}</div></div>`;
  // Survival: a long run opens at its newest puzzles (the last strike); drawn anew, it stays where the player scrolled to
  const grid = r.mode === 'survival' && el.querySelector('.rbgrid');
  if (grid) grid.scrollTop = scrolled === null ? grid.scrollHeight : scrolled;
}

/**
 * The results panel of the end screen: one box per puzzle of the run, in order (warm-ups included), solved or missed,
 * each a plain link to that puzzle's normal page (rushPuzzleUrl) that opens a new tab, so the results stay where they
 * are. No click handler touches these links (no data-rush): Ctrl or middle click, a long press and "copy link" are the
 * browser's own. In Survival each box shows the time spent on the puzzle too. unfinished: the puzzle the time ran out
 * on, a last, grey box with its number and no mark (the label says it in words).
 */
function rushBoxesHtml(list, unfinished = null) {
  if (!list.length && !unfinished) return '';
  const box = (p, i, kind, text, mark) => {
    const time = Number.isFinite(p.spent) ? rushElapsedText(p.spent) : '';
    const label = t(text, { n: i + 1 }) + (time && ` (${time})`);
    return `<a class="rushbox ${kind}" href="${escapeAttr(rushPuzzleUrl(p.id))}" target="_blank" rel="noopener" aria-label="${escapeAttr(label)}" title="${escapeAttr(label)}">` +
      `<span class="rbn">${i + 1}</span>${mark && `<span class="rbm" aria-hidden="true">${mark}</span>`}${time && `<small>${time}</small>`}</a>`;
  };
  const boxes =
    list.map((p, i) => (p.right ? box(p, i, 'ok', 'rush.boxOk', '\u2713') : box(p, i, 'bad', 'rush.boxBad', '\u2717'))).join('') +
    (unfinished ? box(unfinished, list.length, 'unfinished', 'rush.boxUnfinished', '') : '');
  return `<div class="rushboxes"><p class="small muted">${t('rush.yourPuzzles')}</p><div class="rbgrid">${boxes}</div></div>`;
}

/**
 * The full address of a puzzle's page opened from the results: this page's own address (the site, or the offline file),
 * the mark ?from=rush (it gives that page "Back to rush results") and #puzzle/<id>.
 */
const rushPuzzleUrl = (id) => new URL(`${location.pathname}${rushSearch('', true)}#puzzle/${id}`, location.href).href;

function onRushClick(b) {
  const what = b.dataset.rush;
  if (what === 'open') openRushStart();
  else if (what === 'run') openRush(b.dataset.mode);
  else if (what === 'drop') {
    rushView.dropAsk = true; // asks once: the button itself becomes the confirmation
    render();
  } else if (what === 'drop-yes') {
    rushSurvivalStore(null);
    openRush('survival');
  }
  else if (what === 'again') openRush(rushView.run.mode);
  else if (what === 'share') shareResultText(rushShareGet());
  else if (what === 'puzzles') openPuzzles();
  else if (what === 'board') openRushBoard(rushView && !rushChoosing() ? rushView.run.mode : rushBoardShown.mode);
  else if (what === 'results') {
    openRushResults();
    window.scrollTo(0, 0); // "Last run" is below the board on phones
  }
}

// The Rush leaderboard window (PUZZLES.md, "Rush leaderboard"): two modes, two periods. skew: the server's clock minus this
// one's; weekEnd: when this week's board starts anew
const rushBoardShown = { mode: 'time', period: 'week', seq: 0, skew: 0, weekEnd: 0, timer: 0 };

function openRushBoard(mode) {
  if (!onlineAvailable()) return;
  rushBoardShown.mode = mode;
  showOverlay('rushboard');
  loadRushBoard();
  clearInterval(rushBoardShown.timer);
  rushBoardShown.timer = setInterval(renderRushBoardReset, 1000);
}

async function loadRushBoard() {
  const b = rushBoardShown;
  const seq = ++b.seq;
  for (const [name, value] of [['rkmode', b.mode], ['rkperiod', b.period]]) document.querySelectorAll(`input[name="${name}"]`).forEach((el) => (el.checked = el.value === value));
  const list = byId('rushboard-list');
  const note = (text) => {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = text;
    list.replaceChildren(p);
  };
  note(t('lb.loading'));
  byId('rushboard-me').textContent = '';
  b.weekEnd = 0;
  renderRushBoardReset();
  const { token } = puzzleProgressGet();
  const res = await puzzleSocialPost('/api/rush/board', { mode: b.mode, period: b.period, ...(token ? { token } : {}) });
  if (seq !== b.seq) return;
  const { data } = res;
  if (res.status !== 200 || !data || !Array.isArray(data.top)) return note(t('lb.failed'));
  b.skew = data.now - Date.now();
  b.weekEnd = data.weekEnd;
  renderRushBoardReset();
  puzzleSocialRenderRush(list, data);
  list.scrollTop = 0;
  byId('rushboard-me').textContent = data.me ? t(data.me.tied ? 'rb.placeTied' : 'rb.place', { rank: data.me.rank, score: data.me.score }) : t('rb.noPlace');
}

/** The countdown to Monday 00:00 UTC; then the new week's board is loaded. */
function renderRushBoardReset() {
  const b = rushBoardShown;
  if (byId('rushboard').hidden) return clearInterval(b.timer);
  const el = byId('rushboard-reset');
  if (b.period === 'all') el.textContent = t('rb.allNote');
  else if (!b.weekEnd) el.textContent = '';
  else {
    const left = b.weekEnd - b.skew - Date.now();
    if (left <= 0) return void loadRushBoard();
    const { days, rest } = rushBoardCountdown(left);
    el.textContent = t('rb.resets', { time: (days ? t('rb.days', { d: days }) + ' ' : '') + dailyCountdownText(rest) });
  }
}

let rushRecordState = null;
let rushRecordText = null; // the stored text rushRecordState was read from

/**
 * The browser's Puzzle Rush record (src/rush.js rushRecord): the personal best, the number of runs and the last run.
 * Read again when the stored text changed: another tab may have played a rush (the results boxes open new tabs). When
 * nothing is stored (storage blocked or full), this visit's own record is kept.
 */
function rushRecordGet() {
  let text = null;
  try {
    const st = browserStorage();
    text = st ? st.getItem(RUSH_STORAGE_KEY) || st.getItem(RUSH_STORAGE_KEY_V1) : null; // version 1: before Survival
  } catch (e) {
    text = null;
  }
  if (rushRecordState && (text === null || text === rushRecordText)) return rushRecordState;
  let raw = null;
  try {
    raw = JSON.parse(text || 'null');
  } catch (e) {
    raw = null;
  }
  rushRecordText = text;
  rushRecordState = rushRecord(raw);
  return rushRecordState;
}

function rushRecordSave() {
  try {
    const st = browserStorage();
    const text = JSON.stringify(rushRecordState);
    if (st) {
      st.setItem(RUSH_STORAGE_KEY, text);
      rushRecordText = text;
    }
  } catch (e) {
    /* storage full or blocked: the best lasts for this visit only */
  }
}

/** The personal best of each mode that has one: "Best: 12 (3 minutes) · 30 (Survival)", or ''. */
function rushBestText() {
  const { best } = rushRecordGet();
  const list = Object.keys(best).filter((m) => best[m]).map((m) => `${best[m].score} (${rushModeName(m)})`);
  return list.length ? t('rush.bestShort', { n: list.join(' · ') }) : '';
}

/** Beside the Puzzle Rush button on the Puzzles screen: the personal bests, or what there is to choose from. */
const rushBestLine = () => rushBestText() || t('rush.openSub');

/** The front page box: the personal bests, if any. */
function renderRushHome() {
  const el = byId('rush-homebest');
  const text = rushBestText();
  if (el.textContent !== text) el.textContent = text;
}

/** The share text of the run that has ended (never a puzzle or a move). */
function rushShareGet() {
  const r = rushView && rushView.result;
  if (!r) return null;
  return rushShareText(t, { mode: r.mode, score: r.score, accuracy: r.accuracy, url: /^https?:$/.test(location.protocol) ? `${location.origin}/${RUSH_HASH}` : '' });
}

// ------------------------------------------------------------------------------------------------
// The front page (front-page.js): the board in its starting position as decoration and five boxes in the right column.
// The title in the header and the key N come back here; a local game or one against the computer asks first.
// ------------------------------------------------------------------------------------------------

/** A local game or one against the computer has moves and no result: leaving it loses it. */
const localGameInProgress = () =>
  Boolean(session && !homeView && !online && !replayView && !puzzleView && !rushView && !analysisView && session.moves.length > (session.base || 0) && !session.finalState.result);

/** Shows the front page at once (an online game is just left: its seat stays this browser's). */
function showHome() {
  leaveOnline();
  session = new LocalSession(plainConfig());
  homeView = true;
  selection = null;
  pulsePly = session.state.plies;
  dismissedBannerPly = -1;
  resignOpen = false;
  abortOpen = false;
  claimShown = '';
  render();
}

/** The title or N: back to the front page, after a confirmation if a local or computer game is in progress. */
function goHome() {
  if (homeView) return;
  if (localGameInProgress()) {
    showOverlay('leavegame');
    navLeaveBack = false;
    return;
  }
  goHomeNow();
}

function goHomeNow() {
  closeOverlays();
  showHome();
  navHome();
}

/** "New game" on a result card: the same kind of window again for a local or computer game, else the front page. */
function newGameAgain() {
  if (online || replayView || puzzleView) goHome();
  else openNewGame(vsBot() ? 'computer' : 'local');
}

/** The front page boxes that need the server are left out of the offline single file, as is the Lobby button. */
function showOnlineButtons() {
  const can = onlineAvailable();
  byId('btn-lobby').hidden = !can;
  byId('puzzlesettings').hidden = !can; // milestone 14: puzzle results need the server
  for (const box of document.querySelectorAll('[data-home]')) {
    const def = HOME_BOXES.find((b) => b.id === box.dataset.home);
    box.hidden = Boolean(def && def.online && !can);
  }
}

function onHomeBox(id) {
  if (id === 'daily') openDaily();
  else if (id === 'puzzles') openPuzzles();
  else if (id === 'rush') openRushStart();
  else openNewGame(id);
}

// "Your name" on the first visit (front-page.js, NAME_POPUP_FIRST_VISIT_ONLY): one field with the saved name, or a new
// guest name. Enter (or Save) checks and saves it; X, Esc or a click outside keep the shown name. Either way the browser
// then has a confirmed name (nameSeen) and the window does not open again; Settings still changes the name.

function openNamePopup() {
  const input = byId('popName');
  input.value = myName(); // the saved name, or a guest name made (and saved) now
  const msg = byId('popNameMsg');
  msg.textContent = '';
  msg.classList.remove('bad');
  showOverlay('namepop');
  input.focus();
  input.select();
}

function markNameSeen() {
  if (settings.nameSeen) return;
  settings.nameSeen = true;
  saveSettings();
}

function saveNamePopup() {
  const msg = byId('popNameMsg');
  const r = checkName(byId('popName').value);
  if (!r.ok) {
    msg.classList.add('bad');
    msg.textContent = errText(r.code);
    return;
  }
  settings.name = r.name;
  settings.nameSeen = true;
  saveSettings();
  byId('playerName').value = r.name;
  closeOverlays();
}

// ------------------------------------------------------------------------------------------------
// Rendering
// ------------------------------------------------------------------------------------------------

function render() {
  const app = document.querySelector('.app');
  app.classList.toggle('home', homeView);
  app.classList.toggle('puzzle', Boolean(puzzleView || rushView)); // phones: the puzzle screen's own order (CSS)
  app.classList.toggle('rush', Boolean(rushView)); // Puzzle Rush: its top bar, quick animations, no control bar on phones (CSS)
  app.classList.toggle('analysis', Boolean(analysisView)); // the analysis board's move tree and engine panel (CSS)
  app.classList.toggle('selecting', Boolean(selection) && !homeView); // phones: the stepper replaces the control bar
  document.documentElement.classList.toggle('ingame', !homeView); // no pull-to-refresh on a game (CSS)
  if (homeView) movesSheet = false;
  renderStepper();
  renderMovesSheet();
  syncWakeLock();
  renderNet();
  analysisEngineSync(); // the analysis board's engine, panel, estimate bar and arrows (hidden on every other screen)
  renderEngine();
  renderReview();
  renderReviewBadge();
  drawingsSync();
  renderDrawings();
  renderRushBar();
  if (!session.state) {
    renderNotReady();
    return;
  }
  resultHoldSync();
  computeDerived();
  renderBoard();
  if (homeView) {
    // the front page: the board is decoration; the status line, the square line and the game panels are hidden (CSS)
    byId('banner').hidden = true;
    byId('resultbar').hidden = true;
    byId('notice').textContent = noticeText;
    renderDailyCard();
    renderRushHome();
    renderTitle();
    return;
  }
  if (puzzleView) renderPuzzlePanel();
  else if (rushView) renderRushPanel();
  else renderPlayers();
  renderStatus();
  renderMoves();
  renderActions();
  renderNav();
  renderBanner();
  renderHint();
  renderTitle();
  fillNames();
  botSync();
}

/**
 * The disk stepper under the board (touch screens and narrower windows, CSS decides where it shows): "−" and "+"
 * change how many disks of the selected tower move, "2 / 4"; "+" is always one more (the arrow-key setting is for the
 * keys only). Put down cancels the selection.
 */
function renderStepper() {
  const bar = byId('stepbar');
  const st = session && session.state;
  const stack = selection && st ? st.cells[squareIndex(selection.from, st.config.size)] : null;
  bar.hidden = !stack || homeView;
  if (bar.hidden) return;
  const h = stack.length;
  byId('step-count').innerHTML = t('step.count', { n: `<b>${selection.count}</b>`, h });
  byId('step-down').disabled = selection.count <= 1;
  byId('step-up').disabled = selection.count >= h;
}

/** Phones: the Moves button (with the move shown) and the Moves sheet. */
function renderMovesSheet() {
  const open = movesSheet && !homeView && Boolean(session && session.state);
  const panel = document.querySelector('.movespanel');
  panel.classList.toggle('open', open);
  const back = byId('sheetback');
  back.hidden = !open && !analysisReviewSheet;
  back.classList.toggle('rvback', !open && analysisReviewSheet); // the review sheet keeps the board visible (no dimming)
  const btn = byId('moves-toggle');
  btn.setAttribute('aria-expanded', String(open));
  const i = session && session.state ? session.index : 0;
  // a puzzle's moves are numbered as in its game; at its start the strip shows the opponent's last move
  const base = (puzzleView || rushView || gameFromPuzzle()) && session.state ? session.states[0].plies : 0;
  const m = i > 0 ? session.moves[i - 1] : session && session.state && !homeView && !(rushView && rushView.run.phase === 'countdown') ? puzzleOpponentMove() : null;
  const ply = base + i;
  // the move shown, with its mover's colour; against the computer the label above it says who: "You" or "Computer"
  const who = m && moverWho(m.player);
  btn.querySelector('.mlabel').textContent = who ? t('mv.' + who) : t('btn.moves');
  btn.classList.toggle('by-r', Boolean(m) && m.player === 'r');
  btn.classList.toggle('by-w', Boolean(m) && m.player === 'w');
  // the analysis board after a review: the move's mark, its symbol after the move and its words in the label
  const mark = analysisView && m && session.tree ? analysisReviewMark(session.tree.current) : null;
  byId('mcur').innerHTML = m ? `${moverDisc(m.player)}${Math.ceil(ply / 2)}. ${escapeAttr(showNotation(m.notation))}${mark ? analysisReviewSymbol(mark) : ''}` : '';
  btn.setAttribute('aria-label', m ? `${t('btn.moves')}: ${moveTitle(m.player, ply)}, ${m.notation}${mark ? `, ${analysisReviewWords(mark)}` : ''}` : t('btn.moves'));
  if (mark) btn.dataset.rvtip = analysisReviewWords(mark);
  else delete btn.dataset.rvtip;
}

function setMovesSheet(open) {
  movesSheet = open;
  if (open && analysisReviewSheet) {
    analysisReviewSheet = false;
    renderReview();
  }
  renderMovesSheet();
  if (open) {
    const cur = byId('moves').querySelector('.cur');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
}

function setMenu(open) {
  document.querySelector('.top').classList.toggle('menuopen', open);
  byId('btn-menu').setAttribute('aria-expanded', String(open));
}

// ------------------------------------------------------------------------------------------------
// Screen Wake Lock: the screen stays on while an online game or a timed game is in progress (where the browser offers
// it; elsewhere nothing happens). Released when the game ends or is left; the browser drops it when the page is hidden,
// so it is asked for again when the page is shown.
// ------------------------------------------------------------------------------------------------

let wakeLock = null; // the WakeLockSentinel, or a promise of it while it is asked for
function wakeLockWanted() {
  if (rushView && session && document.visibilityState === 'visible') return !rushView.result && !rushChoosing() && !rushView.away; // Puzzle Rush: the screen stays on during a 3-minute run (Survival has no clock)
  if (!session || !session.state || homeView || replayView || puzzleView || document.visibilityState !== 'visible') return false;
  if (session.finalState && session.finalState.result) return false;
  if (online) return session.ready && (session.localPlayer === 'r' || session.localPlayer === 'w');
  return Boolean(session.timed);
}

function syncWakeLock() {
  if (typeof navigator === 'undefined' || !navigator.wakeLock) return;
  const want = wakeLockWanted();
  if (want && !wakeLock) {
    const req = navigator.wakeLock
      .request('screen')
      .then((lock) => {
        if (wakeLock !== req) {
          lock.release().catch(() => {});
          return;
        }
        wakeLock = lock;
        lock.addEventListener('release', () => {
          if (wakeLock === lock) wakeLock = null;
        });
      })
      .catch(() => {
        if (wakeLock === req) wakeLock = null; // refused (for example battery saver): play on without it
      });
    wakeLock = req;
  } else if (!want && wakeLock) {
    const lock = wakeLock;
    wakeLock = null;
    if (typeof lock.release === 'function') lock.release().catch(() => {});
  }
}

/** Online status line: your seat, the connection, the opponent's presence. */
function renderNet() {
  const el = byId('netbar');
  byId('firstSet').hidden = Boolean(online); // red always starts online
  if (analysisView) {
    // the analysis board: what it is, where the game came from, its settings, date and result
    const fin = session.finalState;
    const info = [gameInfoText(session.config, session.timeControl, session.record.date), fin.result ? resultText(fin).title : ''].filter(Boolean).join(' · ');
    el.hidden = false;
    el.innerHTML = `<span class="who">${t('an.title')}</span><span class="info">${t('an.source.' + analysisView.source)} · ${info}</span>`;
    return;
  }
  if (replayView) {
    // a replay: what it is, the game's settings and date. No presence, no connection state.
    el.hidden = false;
    el.innerHTML =
      `<span class="who">${t(replayView.imported ? 'replay.imported' : 'replay.tag')}</span>` +
      `<span class="info">${gameInfoText(session.config, session.timeControl, session.record.date)}</span>`;
    return;
  }
  if (!online) {
    el.hidden = true;
    return;
  }
  const parts = [];
  const role = session.ready ? session.localPlayer : null;
  if (role === 'r' || role === 'w') parts.push(`<span class="who">${t('online.you.' + role)}</span>`);
  else if (role === 'spectator') parts.push(`<span class="who">${t('online.spectator')}</span>`);
  if (session.ready && session.finalState.result) {
    // a finished game: the same details as its replay page
    parts.push(`<span class="info">${gameInfoText(session.config, session.timeControl, gameRecordDate(session.endedAt))}</span>`);
  }
  const st = online.status;
  if (st === 'connecting') parts.push(`<span>${t('online.connecting')}</span>`);
  else if (st === 'finished') parts.push(`<span>${t('replay.loading')}</span>`);
  else if (st === 'replayfailed') parts.push(`<span class="bad">${t('replay.loadFailed')}</span><button type="button" data-net="new">${t('btn.new')}</button>`);
  else if (st === 'reconnecting') parts.push(`<span class="warn">${t('online.reconnecting')}</span>`);
  else if (st === 'replaced') parts.push(`<span class="warn">${t('online.replaced')}</span><button type="button" data-net="reconnect">${t('btn.reconnect')}</button>`);
  else if (st === 'notfound') parts.push(`<span class="bad">${t('online.notFound')}</span><button type="button" data-net="new">${t('btn.new')}</button>`);
  else if (st === 'full') parts.push(`<span class="bad">${t('online.full')}</span><button type="button" data-net="new">${t('btn.new')}</button>`);
  else if (st === 'open' && (role === 'r' || role === 'w') && session.seats[otherColor(role)] === 'away' && !session.finalState.result) {
    const wait = session.claimIn();
    claimShown = wait === null ? '' : wait > 0 ? 'wait' : 'now';
    if (claimShown === 'wait') parts.push(`<span class="warn" id="claimline">${claimText(wait)}</span>`);
    else if (claimShown === 'now') parts.push(`<span class="warn">${t('online.claimNow')}</span><button type="button" class="primary" data-net="claim">${t('btn.claimVictory')}</button>`);
    else {
      const opp = otherColor(role);
      const away = session.names[opp] ? t('online.opponentAwayName', { name: nameSlot(opp) }) : t('online.opponentAway');
      parts.push(`<span class="warn">${away}</span>`);
    }
  }
  // players see how many people are watching (spectators have no names)
  if (st === 'open' && (role === 'r' || role === 'w') && session.spectators > 0) {
    parts.push(`<span class="watchers">${t('online.spectators', { n: session.spectators })}</span>`);
  }
  if (st !== 'open' || !session.ready || session.state.result || (role !== 'r' && role !== 'w')) claimShown = '';
  if (role === 'spectator' && session.next && st === 'open') {
    parts.push(`<span>${t('rm.spectator')}</span><button type="button" data-net="watch">${t('btn.watchRematch')}</button>`);
  }
  if (role === 'spectator' && st !== 'notfound' && st !== 'finished' && st !== 'replayfailed') parts.push(`<button type="button" data-net="leave">${t('btn.leave')}</button>`);
  el.hidden = false;
  el.innerHTML = parts.join('');
  fillNames(el);
}

/** "You can claim victory in 1:23", for `ms` left. */
function claimText(ms) {
  const sec = Math.ceil(ms / 1000);
  return t('online.claimIn', { time: `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` });
}

/** Called often: keeps the claim-victory countdown live, and shows the button when it reaches zero. */
function updateClaim() {
  if (!online || !session.ready || online.status !== 'open') return;
  const wait = session.claimIn();
  const now = wait === null ? '' : wait > 0 ? 'wait' : 'now';
  if (now !== claimShown) return renderNet();
  if (now === 'wait') {
    const el = byId('claimline');
    if (el) el.textContent = claimText(wait);
  }
}

/** Online, before the first snapshot: no board yet. */
function renderNotReady() {
  const st = online && online.status;
  const key = { notfound: 'online.notFound', full: 'online.full', finished: 'replay.loading', replayfailed: 'replay.loadFailed' }[st] || 'online.connecting';
  byId('status').innerHTML = `<strong>${t(key)}</strong>`;
  for (const id of ['board', 'moves', 'mactions', 'side-top', 'side-bottom']) byId(id).innerHTML = '';
  byId('banner').hidden = true;
  byId('hint').textContent = '';
}

/** Online: is this client a player whose opponent has not arrived yet? */
function waitingForOpponent() {
  if (!online || !session.ready) return false;
  const me = session.localPlayer;
  return (me === 'r' || me === 'w') && session.seats[otherColor(me)] === 'empty' && !session.state.result;
}

function computeDerived() {
  const st = session.state;
  const n = st.config.size;
  legalNow = session.legalMoves();
  targetInfo = new Map();
  koTargets = new Set();
  if (!selection) return;
  const fromStack = st.cells[squareIndex(selection.from, n)];
  const top = fromStack[fromStack.length - 1];
  for (const m of legalNow) {
    if (m.type !== 'move' || m.from !== selection.from || m.count !== selection.count) continue;
    const king = st.cells[squareIndex(m.to, n)].length + m.count >= KING_HEIGHT;
    targetInfo.set(m.to, { move: m, king, top });
  }
  for (const sq of koBlocked(st, selection.from, selection.count)) if (!targetInfo.has(sq)) koTargets.add(sq);
}

/**
 * Destinations of the top `count` disks on `from` that only the Ko rule forbids: the moves that would be legal without
 * the Ko information, compared with the legal ones. For the page only (a marker and a note); the rules are unchanged.
 */
function koBlocked(st, from, count) {
  const out = [];
  if (!session.canMove(st.turn) || !st.prevKey) return out;
  const legal = new Set(legalNow.filter((m) => m.type === 'move' && m.from === from && m.count === count).map((m) => m.to));
  for (const m of legalMoves({ ...st, prevKey: null })) {
    if (m.type === 'move' && m.from === from && m.count === count && !legal.has(m.to)) out.push(m.to);
  }
  return out;
}

/** True when some disks of the tower on `sq` could move but for the Ko rule. */
function koOnlyTower(st, sq) {
  if (!session.canMove(st.turn) || !st.prevKey) return false;
  return legalMoves({ ...st, prevKey: null }).some((m) => m.type === 'move' && m.from === sq);
}

function stackSvg(stack, cx, baseCy, liftFrom) {
  const h = stack.length;
  const rx = 34;
  const ry = 12;
  const thick = h > 1 ? Math.min(10, 60 / (h - 1)) : 10;
  let out = '';
  for (let i = 0; i < h; i++) {
    const c = DISK[stack[i]];
    const lifted = liftFrom !== null && i >= liftFrom;
    if (lifted && i === liftFrom) {
      // soft shadow cast by the raised disks onto what is left of the tower
      out += `<ellipse class="liftshadow" cx="${cx}" cy="${baseCy - i * thick + 2}" rx="${rx - 4}" ry="${ry - 2}"/>`;
    }
    const cy = baseCy - i * thick - (lifted ? LIFT : 0);
    const edge = lifted ? '#ffd36a' : c.edge;
    const sw = lifted ? 1.8 : 1;
    out +=
      `<g class="disk${lifted ? ' sel' : ''}" data-level="${i}">` +
      `<path d="M${cx - rx} ${cy}v${thick}a${rx} ${ry} 0 0 0 ${2 * rx} 0v${-thick}z" fill="${c.side}" stroke="${edge}" stroke-width="${sw}"/>` +
      `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${c.top}" stroke="${edge}" stroke-width="${sw}"/>` +
      `<ellipse cx="${cx}" cy="${cy}" rx="${rx - 10}" ry="${ry - 4}" fill="none" stroke="${c.edge}" stroke-opacity=".28"/>` +
      `</g>`;
  }
  return out;
}

// Wood: the grain is generated by SVG noise stretched along the vertical axis, so it needs no image files.
// Few octaves and a narrow value range keep the tiles smooth.
function woodDefs(S) {
  const region = `filterUnits="userSpaceOnUse" x="0" y="0" width="${S}" height="${S}" color-interpolation-filters="sRGB"`;
  return (
    `<defs>` +
    `<filter id="woodDark" ${region}>` +
    `<feTurbulence type="fractalNoise" baseFrequency="0.045 0.0032" numOctaves="2" seed="11" result="n"/>` +
    `<feColorMatrix in="n" type="matrix" values="0.27 0 0 0 0.26  0.18 0 0 0 0.153  0.105 0 0 0 0.092  0 0 0 0 1" result="c"/>` +
    `<feComposite in="c" in2="SourceAlpha" operator="in"/></filter>` +
    `<filter id="woodLight" ${region}>` +
    `<feTurbulence type="fractalNoise" baseFrequency="0.038 0.003" numOctaves="2" seed="4" result="n"/>` +
    `<feColorMatrix in="n" type="matrix" values="0.15 0 0 0 0.772  0.13 0 0 0 0.61  0.10 0 0 0 0.436  0 0 0 0 1" result="c"/>` +
    `<feComposite in="c" in2="SourceAlpha" operator="in"/></filter>` +
    `<filter id="softShadow" x="-20%" y="-60%" width="140%" height="220%"><feGaussianBlur stdDeviation="3"/></filter>` +
    `</defs>`
  );
}

/** A square marker: its dark halo, then the bright core (`cls`), `inset` px inside the square at (x, y). */
function markRing(cls, haloCls, x, y, inset) {
  const r = `x="${x + inset}" y="${y + inset}" width="${CELL - 2 * inset}" height="${CELL - 2 * inset}" rx="1"`;
  return `<rect class="mkh ${haloCls}" ${r}/><rect class="${cls}" ${r}/>`;
}

function renderBoard() {
  const st = session.state;
  const n = st.config.size;
  const S = n * CELL;
  const sixth = st.config.mode === 'sixth';
  const canAct = !homeView && !st.result && session.canMove(st.turn); // the front page's board is decoration
  const canPlace = canAct && st.reserve[st.turn] > 0;
  const movable = new Set(legalNow.filter((m) => m.type === 'move').map((m) => m.from));
  const pulse = st.plies !== pulsePly;
  pulsePly = st.plies;
  const last = st.last;
  const lastSquares = new Set(last ? (last.move.type === 'place' ? [last.move.to] : [last.move.from, last.move.to]) : []);
  // a puzzle's start position has no last-move ring (it confused players); the drop-in of the opening move stays
  const ringSquares = (puzzleView || rushView) && session.index === 0 ? new Set() : lastSquares;
  const hintSq = puzzleView && session.hintSquare && session.hintSquare.from ? session.hintSquare.from : null; // Hint: the tower to move

  let svg = `<svg class="board" viewBox="0 0 ${S} ${S}" role="application" aria-label="${t('aria.board')}">`;
  let darkSquares = '';
  let lightSquares = '';
  for (let r = n - 1; r >= 0; r--) {
    for (let f = 0; f < n; f++) {
      const rect = `<rect x="${f * CELL}" y="${(n - 1 - r) * CELL}" width="${CELL}" height="${CELL}"/>`;
      if ((f + r) % 2 === 0) darkSquares += rect;
      else lightSquares += rect;
    }
  }
  svg += woodDefs(S) + `<g filter="url(#woodDark)">${darkSquares}</g><g filter="url(#woodLight)">${lightSquares}</g>`;

  for (let r = n - 1; r >= 0; r--) {
    for (let f = 0; f < n; f++) {
      const idx = r * n + f;
      const sq = squareName(idx, n);
      const stack = st.cells[idx];
      const x = f * CELL;
      const y = (n - 1 - r) * CELL;
      const isSel = selection && selection.from === sq;
      const tgt = targetInfo.get(sq);
      const actionable = stack ? (selection ? Boolean(tgt) || movable.has(sq) : movable.has(sq) && canAct) : canPlace || Boolean(selection);
      const cls = ['cell', stack ? 'tower' : 'empty'];
      if (actionable && canAct) cls.push('actionable');
      if (pulse && lastSquares.has(sq)) cls.push('pulse');
      const tone = (f + r) % 2 ? 'onlight' : 'ondark';
      // the tower badge in chess-piece mode: a long press on a touch screen says the tower in words, the number included
      const tip = stack && settings.towerBadge === 'piece' ? ` data-rvtip="${escapeAttr(towerText(sq, stack))}"` : '';
      svg += `<g class="${cls.join(' ')}" data-sq="${sq}"${tip}>`;
      svg += `<rect class="sq" x="${x}" y="${y}" width="${CELL}" height="${CELL}"/>`;
      if (ringSquares.has(sq)) svg += markRing('lastring', 'mkh-last', x, y, 4);
      if (f === 0) svg += `<text class="coord ${tone}" x="${x + 6}" y="${y + 15}">${r + 1}</text>`;
      if (r === 0) svg += `<text class="coord ${tone}" x="${x + CELL - 7}" y="${y + CELL - 7}" text-anchor="end">${'abcdefgh'[f]}</text>`;
      if (isSel) svg += markRing('selring', 'mkh-sel', x, y, 5);
      else if (hintSq === sq) svg += markRing('hintring', 'mkh-hint', x, y, 5);

      if (stack) {
        const liftFrom = isSel ? stack.length - selection.count : null;
        svg += `<g class="stack"><ellipse class="shadow" cx="${x + CELL / 2}" cy="${y + CELL - 17}" rx="38" ry="12" filter="url(#softShadow)"/>${stackSvg(stack, x + CELL / 2, y + CELL - 30, liftFrom)}</g>`;
        const h = stack.length;
        // the badge: the number of disks, or the chess piece the tower moves like (Settings, Tower badge); the same size
        // in both modes, and a label with both ("Queen, 5 disks")
        const label = badgeLabel(h);
        svg += `<g class="badge" role="img" aria-label="${escapeAttr(label)}" data-h="${h}"><title>${escapeAttr(label)}</title><circle cx="${x + CELL - 16}" cy="${y + 17}" r="11"/>${towerBadgeInner(h, x + CELL - 16, y + 17, settings.towerBadge, { size: 17 })}</g>`;
        // how many disks are in hand, on the tower itself (the stepper under the board says it too)
        if (isSel && lastPointer === 'touch') {
          svg += `<g class="selcount" aria-hidden="true"><rect x="${x + CELL / 2 - 27}" y="${y + CELL - 27}" width="54" height="24" rx="12"/><text x="${x + CELL / 2}" y="${y + CELL - 15}">${selection.count} / ${stack.length}</text></g>`;
        }
        svg += `<title>${towerText(sq, stack)}</title>`;
      } else if (canPlace && !selection) {
        const c = DISK[st.turn];
        svg += `<g class="ghost"><path d="M${x + CELL / 2 - 34} ${y + CELL - 30}v10a34 12 0 0 0 68 0v-10z" fill="${c.side}" stroke="${c.edge}"/><ellipse cx="${x + CELL / 2}" cy="${y + CELL - 30}" rx="34" ry="12" fill="${c.top}" stroke="${c.edge}"/></g>`;
      }

      if (koTargets.has(sq)) {
        // only the Ko rule forbids this destination: a dashed frame and a "no entry" sign (a tap tells why)
        const cx = x + CELL / 2;
        svg +=
          `<g class="kotgt">${markRing('', 'mkh-ko', x, y, 5).replace('<rect class=""', '<rect')}` +
          `<circle class="mkh mkh-ko" cx="${cx}" cy="${y + 24}" r="15"/>` +
          `<circle cx="${cx}" cy="${y + 24}" r="15"/><path class="mkh mkh-ko" d="M${cx - 10} ${y + 34}L${cx + 10} ${y + 14}"/>` +
          `<path d="M${cx - 10} ${y + 34}L${cx + 10} ${y + 14}"/></g>`;
      }
      if (tgt) {
        svg += markRing(`tgt${tgt.king ? ' king' : ''}`, 'mkh-tgt', x, y, 5);
        if (tgt.king) {
          const label = sixth ? t('lbl.point.' + tgt.top) : t('res.win.' + tgt.top);
          svg += `<g class="kinglabel"><rect x="${x + 4}" y="${y + CELL - 24}" width="${CELL - 8}" height="17" rx="2"/><text x="${x + CELL / 2}" y="${y + CELL - 12.5}">♚︎ ${label}</text></g>`;
        }
      }
      if (pulse && last && last.king && sixth && last.king.square === sq) {
        svg += `<text class="burst" x="${x + CELL / 2}" y="${y + CELL / 2 + 18}">♚︎</text>`;
      }
      svg += `</g>`;
    }
  }
  svg += `</svg>`;
  const boardEl = byId('board');
  boardEl.innerHTML = svg;
  boardEl.dataset.intro = puzzleView && session.intro ? session.intro : ''; // read by the browser test
}

/** The disks in hand of colour c (dots and a number), and the score in Marathon. */
function reserveHtml(c) {
  const st = session.state;
  const cfg = st.config;
  let dots = '';
  for (let i = 0; i < cfg.disks; i++) dots += `<i class="${i < st.reserve[c] ? 'on' : ''}"></i>`;
  let pts = '';
  if (cfg.mode === 'sixth') {
    pts = `<span class="rpts">${t('players.points', { s: st.score[c], w: cfg.winPoints })}</span>`;
  }
  return `<div class="rrow"><span class="dots" aria-hidden="true">${dots}</span><span class="rnum">${t('players.reserveHtml', { n: st.reserve[c] })}</span>${pts}</div>`;
}

function sideHtml(c, top) {
  const st = session.state;
  const reserve = reserveHtml(c);
  const clock = session.timed ? `<div class="clock" data-c="${c}"><span class="cd"></span><small class="ct"></small></div>` : '';
  let tags = '';
  if (vsBot() && session.human === c) tags += `<small class="stag you">${t('players.you')}</small>`;
  if (online) {
    if (session.localPlayer === c) tags += `<small class="stag you">${t('players.you')}</small>`;
    if (session.seats[c] === 'away') tags += `<small class="stag">${t('players.away')}</small>`;
    else if (session.seats[c] === 'empty') tags += `<small class="stag">${t('players.waiting')}</small>`;
  }
  // online and replays: the player's name (filled in as text by fillNames); the colour dot tells the two apart
  const label = showsNames() ? `<b title="${escapeAttr(colourName(c))}">${nameSlot(c)}</b>` : `<b>${colourName(c)}</b>`;
  const name = `<div class="nameline"><span class="disc"></span>${label}${tags}</div>`;
  return top ? reserve + clock + name : name + clock + reserve;
}

function renderPlayers() {
  const st = session.state;
  const set = (id, c, top) => {
    const el = byId(id);
    el.className = `pside prow ${c}${!st.result && st.turn === c ? ' active' : ''}`;
    el.innerHTML = sideHtml(c, top);
  };
  // you are at the bottom, whichever colour you play (the board itself is never turned: a1 stays bottom-left)
  const me = (online || vsBot()) && (session.localPlayer === 'r' || session.localPlayer === 'w') ? session.localPlayer : 'r';
  set('side-top', otherColor(me), true);
  set('side-bottom', me, false);
  updateClocks();
}

function formatClock(ms) {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const two = (n) => String(n).padStart(2, '0');
  return { text: h ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`, tenth: ms < 10000 ? '.' + (Math.floor(ms / 100) % 10) : '' };
}

function updateClocks() {
  if (!session || !session.timed) return;
  const c = session.clock;
  for (const color of ['r', 'w']) {
    const el = document.querySelector(`.clock[data-c="${color}"]`);
    if (!el) continue;
    const ms = session.timeLeft(color);
    const running = c.running === color && !c.paused && !c.stopped;
    const f = formatClock(ms);
    el.querySelector('.cd').textContent = f.text;
    el.querySelector('.ct').textContent = f.tenth;
    el.classList.toggle('running', running);
    el.classList.toggle('low', ms < 10000 && (running || ms === 0));
  }
}

// ------------------------------------------------------------------------------------------------
// The pause before the result (src/result-view.js, RESULT_DELAY_MS): when a move ends a game against an opponent
// (online, as a player or a spectator, or against the computer), the final position stays on screen with the last move
// highlighted and the result card comes RESULT_DELAY_MS later. Local games, replays, imports, the analysis board,
// puzzles, a finished game that is opened or reloaded, and endings without a move (resignation, time, abandonment,
// abort) show the result at once. The board is locked anyway (the game is over) and the clocks are stopped by the
// session. A click, tap, Enter or Esc ends the pause (bindEvents).
// ------------------------------------------------------------------------------------------------

/** The kind of game on screen, for resultDelayWanted. */
function resultViewKind() {
  if (homeView || puzzleView || analysisView || replayView) return 'other';
  if (online) return 'online';
  return vsBot() ? 'computer' : 'local';
}

/** Called on every render: starts the pause when the game on screen has just been ended by a move. */
function resultHoldSync() {
  const s = session;
  const fin = s && (s.finalState || s.state);
  if (!fin) return;
  if (!fin.result) {
    resultLive = s; // seen while still being played
    if (resultHold && resultHold.session === s) resultHoldClear(); // a take-back
    return;
  }
  if (resultHold && resultHold.session === s && resultHold.plies === fin.plies) return;
  const wanted = resultDelayWanted({ kind: resultViewKind(), sawLive: resultLive === s, result: fin.result });
  if (resultLive === s) resultLive = null; // decided once per ending
  resultHoldClear();
  if (!wanted) return;
  const hold = { session: s, plies: fin.plies, timer: 0, done: false };
  hold.timer = setTimeout(() => {
    if (resultHold === hold) resultHoldEnd();
  }, RESULT_DELAY_MS);
  resultHold = hold;
}

function resultHoldClear() {
  if (resultHold) clearTimeout(resultHold.timer);
  resultHold = null;
}

/** True while the result waits (the final position is shown without the result). */
const resultHolding = () => Boolean(resultHold && !resultHold.done && resultHold.session === session && session.finalState && session.finalState.result);

/** Ends the pause (timer, or a click, tap, Enter or Esc) and shows the result. False if there was none. */
function resultHoldEnd() {
  if (!resultHolding()) return false;
  clearTimeout(resultHold.timer);
  resultHold.done = true;
  render();
  return true;
}

/** 'won', 'lost' or 'draw' when the person played this game against an opponent (src/result-view.js), else null. */
const resultPov = (result) => resultPerspective({ kind: resultViewKind(), me: session.localPlayer, result });

// Icons of the result from the person's side (the words say it too: colour is never the only sign)
const RESULT_ICONS = {
  won: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10v4a5 5 0 0 1-10 0z"/><path d="M7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3"/><path d="M12 13v4M8 20h8M9.5 17h5"/></svg>',
  lost: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v8.5M8.5 12.5 12 16l3.5-3.5"/></svg>',
  draw: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M8 10h8M8 14h8"/></svg>',
};
const resultIcon = (pov) => `<span class="resicon ${pov}">${RESULT_ICONS[pov]}</span>`;

/** The result's title and reason line; `pov` ('won', 'lost', 'draw' or null) says it from the person's side. */
function resultText(st) {
  const r = st.result;
  const pov = resultPov(r);
  const out = resultTextColour(st);
  if (pov) out.title = t(pov === 'draw' ? 'res.draw' : 'res.you.' + pov);
  out.pov = pov;
  return out;
}

function resultTextColour(st) {
  const r = st.result;
  if (r.reason === 'repetition') return { title: t('res.draw'), sub: t('res.drawSub') };
  if (r.reason === 'abandoned') return { title: t('res.abandoned'), sub: t('res.abandonedSub') };
  if (r.reason === 'aborted') return { title: t('res.aborted'), sub: t('res.abortedSub') };
  if (r.reason === 'notStarted') return { title: t('res.aborted'), sub: t('res.notStartedSub') };
  const title = t('res.win.' + r.winner);
  if (r.reason === 'left') return { title, sub: t('res.leftSub.' + r.winner) };
  if (r.reason === 'timeout') return { title, sub: t('res.timeSub.' + r.winner) };
  if (r.reason === 'resignation') return { title, sub: t('res.resignSub.' + r.winner) };
  if (r.reason === 'king') return { title, sub: t('res.kingSub.' + r.winner, { n: r.stack.length, sq: r.square }) };
  return { title, sub: t('res.pointsSub.' + r.winner, { n: st.config.winPoints }) };
}

function renderStatus() {
  if (puzzleView) return renderPuzzleStatus();
  if (rushView) return renderRushStatus();
  const st = session.state;
  let html;
  if (st.result && resultHolding() && st.last) {
    // the pause before the result: the move that ended the game, by whom
    html = `<span class="chip ${st.last.player}"></span><strong>${t('status.lastMove', { m: escapeAttr(showNotation(st.last.notation)) })}</strong>`;
  } else if (st.result) {
    const r = resultText(st);
    const mark = r.pov ? resultIcon(r.pov) : `<span class="chip ${st.result.winner || 'none'}"></span>`;
    html = `${mark}<strong${r.pov ? ` class="pov ${r.pov}"` : ''}>${r.title}</strong><span class="evt">${r.sub}</span>`;
  } else if (analysisView && session.noMoves) {
    // a position where the side to move has no legal move (a rules question is pending): said, never a crash
    html = `<span class="chip ${st.turn}"></span><strong>${t('status.toMove.' + st.turn)}</strong><span class="evt" id="an-nomoves">${t('an.noMoves')}</span>`;
  } else if (vsBot() && session.botToMove) {
    // milestone 8: shown while the computer thinks (and until its move appears)
    html = `<span class="chip ${session.bot}"></span><strong class="thinking" id="bot-thinking">${t('bot.thinking')}</strong>`;
  } else {
    html = `<span class="chip ${st.turn}"></span><strong>${t('status.toMove.' + st.turn)}</strong>`;
    const k = st.last && st.last.king;
    if (k && st.config.mode === 'sixth') {
      html +=
        `<span class="evt">${t('evt.king', { sq: k.square, n: k.stack.length })} ${t('evt.scores.' + k.top)} ` +
        `${t('evt.returned', { r: k.disks.r, w: k.disks.w })}</span>`;
    }
  }
  byId('status').innerHTML = html;
}

function renderMoves() {
  if (analysisView) return renderAnalysisMoves();
  if (rushView && rushView.run.phase === 'countdown') {
    byId('moves').innerHTML = ''; // nothing of the first puzzle before the clock starts
    return;
  }
  if (puzzleView || rushView || gameFromPuzzle()) return renderPuzzleMoves();
  const el = byId('moves');
  const moves = session.moves;
  const cell = (i) => {
    const title = escapeAttr(moveTitle(moves[i].player, i + 1));
    return `<button type="button" class="mv by-${moves[i].player}${session.index === i + 1 ? ' cur' : ''}" data-i="${i + 1}" title="${title}" aria-label="${title}: ${escapeAttr(moves[i].notation)}">${moverDisc(moves[i].player)}${showNotation(moves[i].notation)}</button>`;
  };
  let html = '';
  for (let i = 0; i < moves.length; i += 2) {
    html += `<div class="mrow"><span class="n">${i / 2 + 1}</span>${cell(i)}${i + 1 < moves.length ? cell(i + 1) : '<span></span>'}</div>`;
  }
  el.innerHTML = html;
  if (session.index !== lastShownIndex) {
    lastShownIndex = session.index;
    const cur = el.querySelector('.cur');
    if (!cur) el.scrollTop = 0;
    else if (cur.offsetTop < el.scrollTop) el.scrollTop = cur.offsetTop;
    else if (cur.offsetTop + cur.offsetHeight > el.scrollTop + el.clientHeight) el.scrollTop = cur.offsetTop + cur.offsetHeight - el.clientHeight;
  }
}

/** The opponent's move that led to the puzzle position (none while the opening animation shows the earlier position). */
const puzzleOpponentMove = () => ((puzzleView || rushView) && session.intro !== 'before' ? session.states[0].last || null : null);

/**
 * The puzzle's move list: first the opponent's last move, labelled ("Opponent's last move"; selecting it shows the
 * puzzle position), then the moves played in the puzzle, numbered as in the game. Nothing earlier of the source game.
 */
function renderPuzzleMoves() {
  const el = byId('moves');
  const s = session;
  const start = s.states[0];
  const opp = puzzleOpponentMove();
  const moves = s.moves;
  const cell = (i) => {
    const m = moves[i];
    const ply = start.plies + i + 1;
    const title = escapeAttr(moveTitle(m.player, ply));
    return `<button type="button" class="mv by-${m.player}${s.index === i + 1 ? ' cur' : ''}" data-i="${i + 1}" title="${title}" aria-label="${title}: ${escapeAttr(m.notation)}">${moverDisc(m.player)}${showNotation(m.notation)}</button>`;
  };
  let html = '';
  if (opp) {
    const label = t('pz.oppLast');
    html +=
      `<div class="pzlastrow"><span class="pzlastlbl">${label}</span>` +
      `<button type="button" class="mv pzlast by-${opp.player}${s.index === 0 ? ' cur' : ''}" data-i="0" title="${escapeAttr(label)}" aria-label="${escapeAttr(label)}: ${escapeAttr(opp.notation)}">` +
      `<span class="pzlastn">${Math.ceil(start.plies / 2)}${start.plies % 2 ? '.' : '\u2026'}</span>${moverDisc(opp.player)}${showNotation(opp.notation)}</button></div>`;
  }
  for (let i = 0; i < moves.length; ) {
    const ply = start.plies + i + 1;
    const n = Math.ceil(ply / 2);
    if (ply % 2 === 0) {
      html += `<div class="mrow"><span class="n">${n}</span><span class="mgap">\u2026</span>${cell(i)}</div>`; // the second move of a pair
      i += 1;
    } else {
      html += `<div class="mrow"><span class="n">${n}</span>${cell(i)}${i + 1 < moves.length ? cell(i + 1) : '<span></span>'}</div>`;
      i += 2;
    }
  }
  el.innerHTML = html;
  if (s.index !== lastShownIndex) {
    lastShownIndex = s.index;
    const cur = el.querySelector('.cur');
    if (!cur) el.scrollTop = 0;
    else if (cur.offsetTop < el.scrollTop) el.scrollTop = cur.offsetTop;
    else if (cur.offsetTop + cur.offsetHeight > el.scrollTop + el.clientHeight) el.scrollTop = cur.offsetTop + cur.offsetHeight - el.clientHeight;
  }
}

const ICON_TAKEBACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>';
const ICON_FLAG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4"/><path d="M5 4h12l-2 4 2 4H5"/></svg>';
const ICON_ABORT = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="m9 9 6 6M15 9l-6 6"/></svg>';
const ICON_COPY = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="1.5"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/></svg>';
const ICON_DOWNLOAD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>';
const ICON_REPORT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2.5 20h19z"/><path d="M12 10v4.5M12 17v.5"/></svg>';
const ICON_ANALYZE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/><path d="M8 12.5l2-2.5 1.5 1.5L13.5 8"/></svg>';
const ICON_DELETE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg>';

// ------------------------------------------------------------------------------------------------
// Reports and deleting a finished game (milestone 9)
// ------------------------------------------------------------------------------------------------

const reportedGames = new Set(); // games reported from this page (the server also refuses a second report)
let moderationGame = null; // the game the Report or Delete window is about

/** The id of the shown server game if this browser played in it (only players may report it or delete it). */
function myGameId() {
  if (online && online.conn && online.conn.start && (session.localPlayer === 'r' || session.localPlayer === 'w')) return online.id;
  if (replayView && replayView.id && hasToken(replayView.id)) return replayView.id;
  return null;
}
const gameIsOver = () => Boolean(session && (replayView ? session.record : session.finalState && session.finalState.result));
const canReport = () => Boolean(myGameId()) && !reportedGames.has(myGameId());
const canDeleteGame = () => Boolean(myGameId()) && gameIsOver();

/** Report and Delete as icons in the move panel. */
function moderationIcons() {
  return (
    (canReport() ? `<button type="button" id="btn-report" title="${t('btn.report')}" aria-label="${t('btn.report')}">${ICON_REPORT}</button>` : '') +
    (canDeleteGame() ? `<button type="button" id="btn-delgame-open" title="${t('btn.deleteGame')}" aria-label="${t('btn.deleteGame')}">${ICON_DELETE}</button>` : '')
  );
}

/** Report and Delete as quiet text buttons on the result card. */
function moderationRow() {
  const parts = [];
  if (canReport()) parts.push(`<button type="button" class="linkbtn quiet" id="bn-report">${t('btn.report')}</button>`);
  if (canDeleteGame()) parts.push(`<button type="button" class="linkbtn quiet" id="bn-delgame">${t('btn.deleteGame')}</button>`);
  return parts.length ? `<div class="brow mod">${parts.join('')}</div>` : '';
}

/** A refusal code from the report or delete route, as text. */
function moderationErrText(code) {
  const key = 'mod.err.' + code;
  if (t(key) !== key) return t(key);
  return /^BAD_/.test(code) ? t('err.reload') : errText(code); // BAD_REQUEST, BAD_TOKEN, BAD_REASON: an outdated page
}

function updateReportCount() {
  const n = [...byId('reportText').value].length;
  byId('reportCount').textContent = t('report.count', { n, max: 500 });
}

function openReport() {
  moderationGame = myGameId();
  if (!moderationGame) return;
  document.querySelectorAll('input[name="reportReason"]').forEach((el) => (el.checked = false));
  byId('reportText').value = '';
  byId('report-error').textContent = '';
  byId('btn-sendreport').disabled = false;
  updateReportCount();
  showOverlay('report');
}

async function sendReport() {
  const id = moderationGame;
  const reason = checkedValue('reportReason');
  if (!id) return;
  if (!reason) {
    byId('report-error').textContent = t('report.pickReason');
    return;
  }
  const btn = byId('btn-sendreport');
  btn.disabled = true;
  byId('report-error').textContent = '';
  const res = await reportGame(id, reason, byId('reportText').value.trim());
  btn.disabled = false;
  if (!res.ok && res.code !== 'ALREADY_REPORTED') {
    byId('report-error').textContent = moderationErrText(res.code);
    return;
  }
  reportedGames.add(id);
  closeOverlays();
  setNotice(t(res.ok ? 'report.sent' : 'mod.err.ALREADY_REPORTED'), res.ok);
  if (session) render();
}

function openDeleteGame() {
  moderationGame = myGameId();
  if (!moderationGame || !canDeleteGame()) return;
  byId('delgame-error').textContent = '';
  byId('btn-delgame').disabled = false;
  showOverlay('delgame');
}

async function confirmDeleteGame() {
  const id = moderationGame;
  if (!id) return;
  const btn = byId('btn-delgame');
  btn.disabled = true;
  byId('delgame-error').textContent = '';
  const res = await deleteGame(id);
  btn.disabled = false;
  if (!res.ok && res.code !== 'NO_SUCH_GAME') {
    byId('delgame-error').textContent = moderationErrText(res.code);
    return;
  }
  closeOverlays();
  // the link now says the game no longer exists, as it does for everyone else
  if ((online && online.id === id) || (replayView && replayView.id === id)) showGameMessage(id, 'notfound');
  setNotice(t('delete.done'), true);
}

/** Copy game and Download game (milestone 7), as icons in the move panel. */
function exportButtons() {
  if (!canExport()) return '';
  return (
    `<button type="button" id="btn-copygame" title="${t('btn.copyGame')}" aria-label="${t('btn.copyGame')}">${ICON_COPY}</button>` +
    `<button type="button" id="btn-download" title="${t('btn.downloadGame')}" aria-label="${t('btn.downloadGame')}">${ICON_DOWNLOAD}</button>`
  );
}

function renderActions() {
  renderActionsInner();
  // phones: a question with its answers ("Resign?") takes the whole control bar
  byId('mactions').parentElement.classList.toggle('asking', Boolean(byId('mactions').querySelector('.ask')));
}

function renderActionsInner() {
  if (puzzleView) return renderPuzzleActions();
  if (rushView) {
    byId('mactions').innerHTML = ''; // Puzzle Rush: no hint, no skip, no pause
    return;
  }
  const el = byId('mactions');
  if (analysisView) return renderAnalysisActions(el);
  // over: the game's result, not the shown position's, so viewing an earlier move ("View board", stepping back)
  // never brings back an action of a running game (resign, its confirmation)
  const over = Boolean(session.finalState.result);
  if (over) resignOpen = false;
  if (replayView) {
    // read-only: export, and for a loaded game "Play on from here" (untimed, on this screen)
    el.innerHTML = analyzeButton() + exportButtons() + moderationIcons() + playOnButton();
    return;
  }
  if (online) return renderOnlineActions(el, over);
  if (resignOpen && !over && vsBot()) {
    el.innerHTML =
      `<span class="ask">${t('resign.confirm')}</span><button type="button" data-resign="${session.human}">${t('btn.resign')}</button>` +
      `<button type="button" data-resign="no" aria-label="${t('btn.cancel')}" title="${t('btn.cancel')}">\u2715</button>`;
    return;
  }
  if (resignOpen && !over) {
    el.innerHTML =
      `<span class="ask">${t('resign.who')}</span>` +
      `<button type="button" data-resign="r">${colourName('r')}</button><button type="button" data-resign="w">${colourName('w')}</button>` +
      `<button type="button" data-resign="no" aria-label="${t('btn.cancel')}" title="${t('btn.cancel')}">\u2715</button>`;
    return;
  }
  el.innerHTML =
    backToAnalysisButton('btn-toanalysis') +
    `<button type="button" id="btn-takeback" title="${t('btn.takeBack')} (U)" aria-label="${t('btn.takeBack')}"${session.canUndo ? '' : ' disabled'}>${ICON_TAKEBACK}</button>` +
    `<button type="button" id="btn-resign" title="${t('btn.resign')}" aria-label="${t('btn.resign')}"${over ? ' disabled' : ''}>${ICON_FLAG}</button>` +
    analyzeButton() + exportButtons();
}

function renderOnlineActions(el, over) {
  const me = session.localPlayer;
  if (me !== 'r' && me !== 'w') {
    el.innerHTML = analyzeButton() + exportButtons(); // spectators: view only (export and Analyze once the game is over)
    return;
  }
  if (session.finalState.result) {
    resignOpen = false;
    abortOpen = false;
    // with the result banner closed ("View board"), the rematch controls are here
    el.innerHTML = (dismissedBannerPly === session.finalState.plies ? rematchHtml() : '') + analyzeButton() + exportButtons() + moderationIcons();
    return;
  }
  const tb = session.takeback;
  if (tb) {
    el.innerHTML =
      tb.by === me
        ? `<span class="ask">${t('tb.requested')}</span>`
        : `<span class="ask">${t('tb.offered')}</span><button type="button" data-tb="yes"${session.connected ? '' : ' disabled'}>${t('btn.accept')}</button>` +
          `<button type="button" data-tb="no"${session.connected ? '' : ' disabled'}>${t('btn.decline')}</button>`;
    return;
  }
  if (resignOpen) {
    el.innerHTML =
      `<span class="ask">${t('resign.confirm')}</span><button type="button" data-resign="${me}">${t('btn.resign')}</button>` +
      `<button type="button" data-resign="no" aria-label="${t('btn.cancel')}" title="${t('btn.cancel')}">\u2715</button>`;
    return;
  }
  if (abortOpen) {
    el.innerHTML =
      `<span class="ask">${t('abort.confirm')}</span><button type="button" data-abort="yes">${t('btn.abort')}</button>` +
      `<button type="button" data-abort="no" aria-label="${t('btn.cancel')}" title="${t('btn.cancel')}">\u2715</button>`;
    return;
  }
  const takeback = `<button type="button" id="btn-takeback" title="${t('btn.requestTakeBack')} (U)" aria-label="${t('btn.requestTakeBack')}"${session.canUndo ? '' : ' disabled'}>${ICON_TAKEBACK}</button>`;
  if (session.plies < 2) {
    // before both players have moved, the game can be aborted (it does not count) instead of resigned
    el.innerHTML = takeback + `<button type="button" id="btn-abort" title="${t('btn.abort')}" aria-label="${t('btn.abort')}"${session.canAbort ? '' : ' disabled'}>${ICON_ABORT}</button>` + moderationIcons();
    return;
  }
  const canResign = session.connected && !waitingForOpponent();
  el.innerHTML = takeback + `<button type="button" id="btn-resign" title="${t('btn.resign')}" aria-label="${t('btn.resign')}"${canResign ? '' : ' disabled'}>${ICON_FLAG}</button>` + moderationIcons();
}

/** Rematch controls for a player after the game (empty for spectators and after an aborted game). */
function rematchHtml() {
  const me = session.localPlayer;
  if ((me !== 'r' && me !== 'w') || session.aborted || session.next) return '';
  const rm = session.rematch;
  const off = session.connected ? '' : ' disabled';
  if (rm && rm.by !== me) {
    const opp = otherColor(me);
    const offer = session.names[opp] ? t('rm.incomingName', { name: nameSlot(opp) }) : t('rm.incoming');
    return `<span class="ask">${offer}</span><button type="button" class="primary" data-rm="yes"${off}>${t('btn.accept')}</button>` +
      `<button type="button" data-rm="no"${off}>${t('btn.decline')}</button>`;
  }
  if (rm) return `<span class="ask">${t('rm.offered')}</span>`;
  const opp = me === 'r' ? 'w' : 'r';
  const why = session.seats[opp] !== 'connected' ? ` title="${escapeAttr(t('online.opponentAway'))}"` : '';
  return `<button type="button" class="primary" data-rm="offer"${session.canOfferRematch ? '' : ' disabled'}${why}>${t('btn.offerRematch')}</button>`;
}

function renderNav() {
  const last = session.moves.length;
  byId('nav-first').disabled = session.index === 0;
  byId('nav-prev').disabled = session.index === 0;
  byId('nav-next').disabled = session.index === last;
  byId('nav-last').disabled = session.index === last;
}

function renderBanner() {
  if (puzzleView) return renderPuzzleBanner();
  if (rushView) return renderRushBanner();
  byId('resultbar').hidden = true;
  document.querySelector('.app').classList.remove('pzover');
  const el = byId('banner');
  if (analysisView) {
    el.hidden = true; // the analysis board has no result card: the game's result is in the line above the board
    return;
  }
  const st = session.state;
  if (waitingForOpponent()) {
    el.hidden = false;
    el.innerHTML =
      `<div class="bcard wait"><h2>${t('online.waitTitle')}</h2><p>${t(session.listed ? 'online.waitPublic' : 'online.waitText')}</p>` +
      `<div class="linkrow"><input id="gamelink" readonly value="${escapeAttr(gameUrl(online.id))}" aria-label="${escapeAttr(t('btn.copyLink'))}">` +
      `<button type="button" class="primary" id="bn-copy">${t('btn.copyLink')}</button>` +
      (typeof navigator !== 'undefined' && navigator.share ? `<button type="button" id="bn-share">${t('btn.shareLink')}</button>` : '') +
      `</div></div>`;
    return;
  }
  if (!st.result || dismissedBannerPly === st.plies || resultHolding()) {
    el.hidden = true;
    return;
  }
  const r = resultText(st);
  el.hidden = false;
  // milestone 7: export and "Play online" on every result card (online games and replays)
  const exportRow =
    `<div class="brow">${analyzeButton('banner')}<button type="button" id="bn-copygame">${t('btn.copyGame')}</button>` +
    `<button type="button" id="bn-download">${t('btn.downloadGame')}</button><button type="button" id="bn-view">${t('btn.view')}</button></div>`;
  const lobbyBtn = onlineAvailable() ? `<button type="button" id="bn-lobby">${t('btn.playOnline')}</button>` : '';
  if (replayView) {
    const w = st.result.winner;
    const winner = w && session.names[w] ? `<p class="winner"><span class="disc ${w}"></span>${nameSlot(w)}</p>` : '';
    el.innerHTML =
      `<div class="bcard ${st.result.winner || 'draw'}"><h2>${r.title}</h2><p>${r.sub}</p>` + winner +
      `<div class="brow rm"><button type="button" class="primary" id="bn-new">${t('btn.new')}</button>${lobbyBtn}</div>` + exportRow + moderationRow() + `</div>`;
    return;
  }
  if (online) {
    const rematch = rematchHtml();
    const watch = session.next && session.localPlayer === 'spectator'
      ? `<p>${t('rm.spectator')}</p><div class="brow"><button type="button" class="primary" id="bn-watch">${t('btn.watchRematch')}</button></div>`
      : '';
    // the result text stays colour-based; the winner's name is shown below it
    const w = st.result.winner;
    const winner = w && session.names[w] ? `<p class="winner"><span class="disc ${w}"></span>${nameSlot(w)}</p>` : '';
    el.innerHTML =
      `<div class="bcard ${resultCardTone(st, r)}">${r.pov ? resultIcon(r.pov) : ''}<h2>${r.title}</h2><p>${r.sub}</p>` + winner + watch +
      (rematch ? `<div class="brow rm">${rematch}</div>` : '') +
      `<div class="brow rm"><button type="button"${rematch || watch ? '' : ' class="primary"'} id="bn-new">${t('btn.new')}</button>${lobbyBtn}</div>` +
      exportRow + moderationRow() + `</div>`;
    return;
  }
  // against the computer: its name under the result when it won
  const bw = st.result.winner;
  const botWon = vsBot() && bw === session.bot ? `<p class="winner"><span class="disc ${bw}"></span>${nameSlot(bw)}</p>` : '';
  el.innerHTML =
    `<div class="bcard ${resultCardTone(st, r)}">${r.pov ? resultIcon(r.pov) : ''}<h2>${r.title}</h2><p>${r.sub}</p>` + botWon +
    `<div class="brow"><button type="button" class="primary" id="bn-new">${t('btn.new')}</button>` +
    `<button type="button" id="bn-undo"${session.canUndo ? '' : ' disabled'}>${t('btn.takeBack')}</button>` +
    `<button type="button" id="bn-view">${t('btn.view')}</button>${analyzeButton('banner')}</div>` +
    (playOnFrom ? `<div class="brow">${backToAnalysisButton('bn-toanalysis')}</div>` : '') + `</div>`;
}

/** The result card's classes: the winner's colour, or (from the person's side) 'pov won', 'pov lost', 'pov draw'. */
const resultCardTone = (st, r) => (r.pov ? `pov ${r.pov}` : st.result.winner || 'draw');

/** The page title: "You won · Turrifex" (or lost, or a draw) once the result of the person's game is shown. */
function renderTitle() {
  let title = t('app.name');
  const fin = !homeView && session && session.finalState;
  if (fin && fin.result && !resultHolding()) {
    const pov = resultPov(fin.result);
    if (pov) title = `${t(pov === 'draw' ? 'res.draw' : 'res.you.' + pov)} · ${title}`;
  }
  if (document.title !== title) document.title = title;
}

function defaultHint() {
  const st = session.state;
  if (drawMode && drawBoard()) return t('an.drawHint');
  if (rushView) return rushView.result || rushChoosing() ? '' : t('rush.hint');
  if (puzzleView) {
    if (session.viewing) return t('hint.viewing');
    if (session.phase === 'reply' || session.phase === 'wrong') return t('pz.replying');
    if (session.phase === 'refuted') return t(puzzleCanRetryMove(session) ? 'pz.againHintMove' : 'pz.againHint');
    if (session.phase === 'solved' || session.phase === 'shown') return t('pz.hintDone');
  }
  if (replayView) return t('hint.replay');
  if (analysisView && !st.result && !selection) return touchFirst() ? t('an.hintTouch') : `${t('an.hint')} ${t('an.hintDraw')}`;
  if (st.result) return t('hint.over');
  if ((session.timed || online || vsBot()) && session.viewing) return t('hint.viewing');
  if (vsBot() && session.botToMove) return t('hint.opponentTurn');
  if (online && session.localPlayer === 'spectator') return t('hint.spectator');
  if (waitingForOpponent()) return t('online.waitTitle');
  if (online && st.turn !== session.localPlayer) return t('hint.opponentTurn');
  if (selection) return t(touchFirst() ? 'hint.selectedTouch' : 'hint.selected');
  if (st.reserve[st.turn] === 0) return t('hint.noDisks.' + st.turn);
  return t(touchFirst() ? 'hint.defaultTouch' : 'hint.default');
}

function towerText(sq, stack) {
  const h = stack.length;
  const order = stack.split('').map((c) => t('color.initial.' + c)).join(' ');
  return t('hover.tower.' + stack[h - 1], { sq, piece: pieceLabel(h), disks: disksText(h), order });
}

function hintFor(sq) {
  const st = session.state;
  if (selection && koTargets.has(sq)) return t('ko.blocked');
  const stack = st.cells[squareIndex(sq, st.config.size)];
  return stack ? towerText(sq, stack) : t('hover.empty', { sq });
}

/** On a touch screen the "hovered" square is only the last one tapped: with a tower in hand the hint says what to do. */
const hintNow = () => (hoverSquare && !(selection && lastPointer === 'touch') ? hintFor(hoverSquare) : defaultHint());

/** The longest text the hint can have on the analysis board, for its reserved height; elsewhere two rows are enough. */
function hintRest() {
  if (!analysisView) return '';
  const own = touchFirst() ? t('an.hintTouch') : `${t('an.hint')} ${t('an.hintDraw')}`;
  const draw = t('an.drawHint');
  return draw.length > own.length ? draw : own;
}

function renderHint() {
  byId('hintbox').dataset.rest = hintRest();
  byId('hint').textContent = hintNow();
  byId('notice').textContent = noticeText;
}

function setNotice(text, ok = false) {
  noticeText = text;
  byId('notice').classList.toggle('ok', ok);
  clearTimeout(noticeTimer);
  if (text) {
    noticeTimer = setTimeout(() => {
      noticeText = '';
      if (session) byId('notice').textContent = '';
    }, 3500);
  }
  if (session) byId('notice').textContent = noticeText;
}

// ------------------------------------------------------------------------------------------------
// Interaction
// ------------------------------------------------------------------------------------------------

function submitMove(move) {
  if (rushView && !rushPlaying()) return; // the countdown, the pause between puzzles, the end screen
  const at = rushView ? rushNow() : 0; // Puzzle Rush: the moment of the move, before the page checks and draws it
  const res = session.submit(move);
  if (res.ok && puzzleView) puzzleAfterMove(res);
  if (res.ok && rushView) rushAfterMove(res, at);
  if (!res.ok) {
    setNotice(errText(res.code));
    selection = null;
    render();
  }
}

/** A tap on the tower already in hand: 1, 2, ... up to the whole tower, then 1 again (the first tap takes it whole). */
const nextCount = (count, h) => (count >= h ? 1 : count + 1);

function onBoardClick(e) {
  const cellEl = e.target.closest('.cell');
  if (!cellEl || !session || homeView) return;
  if (drawMode && drawBoard()) return; // drawing: taps draw (onDrawPointer), they do not move
  const cleared = clearDrawings(); // a click or tap anywhere on the board removes the person's drawings
  const st = session.state;
  if (st.result) return;
  if ((session.timed || online || vsBot() || puzzleView || rushView) && session.viewing) {
    setNotice(t('err.VIEWING'));
    return;
  }
  if (!session.canMove(st.turn)) {
    if (puzzleView && session.phase === 'refuted') setNotice(t(puzzleCanRetryMove(session) ? 'pz.againHintMove' : 'pz.againHint'));
    if (vsBot()) setNotice(errText('NOT_YOUR_TURN'));
    const me = online && session.localPlayer;
    if (me === 'r' || me === 'w') setNotice(errText(waitingForOpponent() ? 'WAITING_FOR_OPPONENT' : !session.connected ? 'OFFLINE' : session.pending ? 'PENDING' : st.turn !== me ? 'NOT_YOUR_TURN' : 'NOT_READY'));
    return;
  }
  const sq = cellEl.dataset.sq;
  // a tap on a touch screen takes the whole tower, whichever disk it hits: a disk shows about 7 px of its height on a
  // phone, far too thin to tap. More taps on the tower go through the numbers (nextCount), the stepper does the same.
  // In a Beginner puzzle (also a Rush warm-up) a click anywhere on a tower takes it whole: the obvious King is made so.
  const diskEl = lastPointer === 'touch' || puzzleWholeTowerNow() ? null : e.target.closest('.disk');
  const level = diskEl ? Number(diskEl.dataset.level) : null;
  const stack = st.cells[squareIndex(sq, st.config.size)];
  setNotice('');

  if (selection && targetInfo.has(sq)) {
    submitMove(targetInfo.get(sq).move);
    return;
  }
  if (selection && koTargets.has(sq)) {
    setNotice(t('ko.blocked')); // the selection stays
    return;
  }
  if (stack) {
    const h = stack.length;
    const count = level === null ? h : h - level;
    if (selection && selection.from === sq) {
      if (lastPointer === 'touch') selection = h > 1 ? { from: sq, count: nextCount(selection.count, h) } : null;
      else selection = selection.count === count ? null : { from: sq, count };
      render();
      return;
    }
    if (!legalNow.some((m) => m.type === 'move' && m.from === sq)) {
      setNotice(koOnlyTower(st, sq) ? t('ko.blocked') : t('notice.noMoves', { sq }));
      selection = null;
      render();
      return;
    }
    selection = { from: sq, count };
    render();
    return;
  }
  if (selection) {
    selection = null;
    render();
    return;
  }
  // an empty square: with drawings on the board this click only cleared them, so clearing never places a disk by accident
  if (!cleared) submitMove({ type: 'place', to: sq });
}

function onBoardHover(e) {
  if (homeView) return;
  const cellEl = e.target.closest('.cell');
  const sq = cellEl ? cellEl.dataset.sq : null;
  if (sq === hoverSquare) return;
  hoverSquare = sq;
  if (session) byId('hint').textContent = hintNow();
}

function setCount(n) {
  if (!selection) return;
  const st = session.state;
  const h = st.cells[squareIndex(selection.from, st.config.size)].length;
  if (n < 1) {
    selection = null; // one disk fewer than one: put the tower down
    render();
    return;
  }
  if (n > h || n === selection.count) return;
  selection = { from: selection.from, count: n };
  render();
}

function showOverlay(id, visible = true) {
  setMenu(false);
  if (movesSheet) setMovesSheet(false);
  for (const o of OVERLAYS) byId(o).hidden = !(visible && o === id);
  syncLobby();
  if (session) {
    if (visible) session.pause();
    else session.resume();
  }
  if (visible) {
    navOverlay(id);
    const el = byId(id);
    const focusable = el.querySelector('[data-autofocus]') || el.querySelector('button.primary') || el.querySelector('button');
    if (focusable) focusable.focus();
  }
}

const anyOverlayOpen = () => OVERLAYS.some((o) => !byId(o).hidden);
/** Closes the open window without touching the history (Back already did). */
const hideOverlays = () => {
  if (!byId('settings').hidden) commitName(); // a name typed but not yet confirmed (Esc or Close while in the field)
  if (!byId('namepop').hidden) markNameSeen(); // X, Esc or a click outside: the shown (generated) name stays
  OVERLAYS.forEach((o) => (byId(o).hidden = true));
  navLeaveBack = false;
  syncLobby();
  if (session) session.resume();
};
/** Closes the open window; its history entry goes too. */
const closeOverlays = () => {
  hideOverlays();
  navOverlayClosed();
};

function onKeyDown(e) {
  const tag = e.target && e.target.tagName;
  if (anyOverlayOpen()) {
    if (e.key === 'Escape') closeOverlays();
    return;
  }
  if (e.key === 'Escape' && analysisReviewSheet && !analysisReviewLegend) {
    setReviewSheet(false);
    return;
  }
  if (e.key === 'Escape' && (movesSheet || document.querySelector('.top.menuopen'))) {
    setMenu(false);
    setMovesSheet(false);
    return;
  }
  if (tag === 'INPUT' && e.target.type === 'number') return;
  if (!session) return;
  const k = e.key;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && k.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) session.redo();
    else session.undo();
    return;
  }
  if (mod && k.toLowerCase() === 'y') {
    e.preventDefault();
    session.redo();
    return;
  }
  if (mod || e.altKey) return;
  // Try again after a wrong move on the Puzzles screen (unless a button or field has the keyboard focus)
  if (k === 'Enter' && puzzleView && session.phase === 'refuted' && !/^(BUTTON|INPUT|TEXTAREA|SELECT|A)$/.test(tag || '')) {
    e.preventDefault();
    if (puzzleCanRetryMove(session)) puzzleRetryMove();
    else puzzleTryAgain();
    return;
  }
  if (k === 'Escape') {
    if (selection) {
      selection = null;
      render();
    }
  } else if (k === 'u' || k === 'U') session.undo();
  else if (k === 'r' || k === 'R') session.redo();
  else if (k === 'n' || k === 'N') goHome();
  else if (k === '?') showOverlay('rules');
  else if (k === 'ArrowLeft') {
    e.preventDefault();
    session.goto(session.index - 1);
  } else if (k === 'ArrowRight') {
    e.preventDefault();
    session.goto(session.index + 1);
  } else if ((k === 'ArrowUp' || k === 'ArrowDown') && selection) {
    e.preventDefault();
    const more = (k === 'ArrowUp') === settings.arrowUpMore;
    setCount(selection.count + (more ? 1 : -1));
  } else if (k === '0' && selection) {
    setCount(0);
  } else if (/^[1-9]$/.test(k)) setCount(Number(k));
}

function rematchClick(what) {
  if (what === 'offer') session.offerRematch();
  else session.answerRematch(what === 'yes');
}

function bindEvents() {
  const board = byId('board');
  board.addEventListener('pointerdown', (e) => (lastPointer = e.pointerType || 'mouse'));
  board.addEventListener('click', onBoardClick);
  board.addEventListener('pointerdown', onDrawPointer);
  window.addEventListener('pointerup', onDrawPointer);
  window.addEventListener('pointercancel', () => (drawStart = null));
  board.addEventListener('contextmenu', (e) => drawBoard() && e.preventDefault()); // the right button draws there
  byId('btn-anpen').addEventListener('click', toggleDrawMode);
  byId('btn-anclear').addEventListener('click', clearDrawings);
  // phones: the menu button (Lobby, Settings, Rules), the Moves sheet and the disk stepper
  byId('btn-menu').addEventListener('click', (e) => {
    e.stopPropagation();
    setMenu(!document.querySelector('.top.menuopen'));
  });
  document.addEventListener('click', (e) => {
    if (document.querySelector('.top.menuopen') && !e.target.closest('#btn-menu')) setMenu(false);
  });
  byId('moves-toggle').addEventListener('click', () => setMovesSheet(!movesSheet));
  byId('enginepanel').addEventListener('click', onEngineClick);
  byId('enginepanel').addEventListener('change', onEngineChange);
  byId('reviewpanel').addEventListener('click', onReviewClick);
  byId('reviewpanel').addEventListener('pointermove', (e) => e.pointerType !== 'touch' && e.target.closest('#rv-graph') && analysisReviewGraphHover(e));
  byId('reviewpanel').addEventListener('pointerleave', analysisReviewGraphHover);
  byId('reviewpanel').addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && analysisReviewLegend) {
      e.stopPropagation(); // the legend only; the sheet stays open
      analysisReviewLegend = false;
      renderReview();
      byId('rv-help').focus();
    }
  });
  document.addEventListener('pointerdown', analysisReviewPressStart);
  document.addEventListener('pointerup', analysisReviewPressEnd);
  document.addEventListener('pointercancel', analysisReviewPressEnd);
  document.addEventListener('pointermove', (e) => {
    const p = analysisReviewPress;
    if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) analysisReviewPressEnd(); // a scroll, not a press
  });
  document.addEventListener('click', analysisReviewPressClick, true);
  document.addEventListener('contextmenu', (e) => e.target.closest && e.target.closest('[data-rvtip]') && e.preventDefault());
  byId('sheetback').addEventListener('click', () => (analysisReviewSheet ? setReviewSheet(false) : setMovesSheet(false)));
  byId('reviewstrip').addEventListener('click', onReviewStripClick);
  byId('step-down').addEventListener('click', () => selection && setCount(Math.max(1, selection.count - 1)));
  byId('step-up').addEventListener('click', () => selection && setCount(selection.count + 1));
  byId('step-cancel').addEventListener('click', () => setCount(0));
  document.addEventListener('visibilitychange', () => {
    dailyVisibility();
    analysisVisibility();
    rushVisibility();
    if (session) syncWakeLock();
  });
  board.addEventListener('mouseover', onBoardHover);
  board.addEventListener('mouseleave', () => {
    hoverSquare = null;
    if (session) byId('hint').textContent = defaultHint();
  });

  // the title and the Home button: links to the front page ("/", or this file offline), so a middle click or Ctrl+click
  // opens it in a new tab; a plain click changes the page here without loading it
  for (const id of ['btn-home', 'btn-gohome']) {
    const a = byId(id);
    if (!onlineAvailable()) a.href = location.pathname;
    a.addEventListener('click', (e) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      goHome();
    });
  }
  window.addEventListener('pagehide', () => {
    dailyWatchFlush(); // the daily puzzle's time so far is kept
    if (rushSurvivalOn() && !rushSurvivalStale()) rushSurvivalStore(rushView.run); // and a Survival run's
  });
  byId('home').addEventListener('click', (e) => {
    const b = e.target.closest('[data-home]');
    if (b) onHomeBox(b.dataset.home);
  });
  byId('btn-lobby').addEventListener('click', () => showOverlay('lobby'));
  byId('namepop-form').addEventListener('submit', (e) => {
    e.preventDefault();
    saveNamePopup();
  });
  byId('popName').addEventListener('input', () => {
    byId('popNameMsg').classList.remove('bad');
    byId('popNameMsg').textContent = '';
  });
  byId('namepop-close').addEventListener('click', closeOverlays);
  byId('btn-withdrawn').addEventListener('click', closeOverlays);
  byId('leavegame-close').addEventListener('click', closeOverlays);
  byId('leavegame-cancel').addEventListener('click', closeOverlays);
  byId('btn-leavegame').addEventListener('click', () => {
    if (navLeaveBack) {
      // asked because of Back: now go back for real, to whatever screen that was
      hideOverlays();
      navForce = true;
      history.back();
    } else goHomeNow();
  });
  // the puzzle's opening animation: a tap or a key skips it (capture phase, before anything else sees it). A tap on the
  // board only skips; a tap on a button skips and then does what the button does.
  document.addEventListener(
    'click',
    (e) => {
      if (!puzzleIntroPlaying()) return;
      const onBoard = Boolean(e.target.closest && e.target.closest('#board')); // before the board is drawn anew
      // a band button: the skip draws the panel anew, so the radio's own change would be lost; choose the band here
      const bandInput = e.target.closest && e.target.closest('.pzbands label') ? e.target.closest('.pzbands label').querySelector('input[name="pzband"]') : null;
      puzzleIntroEnd();
      if (bandInput) {
        e.stopPropagation();
        e.preventDefault();
        puzzleSetBand(bandInput.value);
        return;
      }
      if (onBoard) {
        e.stopPropagation();
        e.preventDefault();
      }
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if (!puzzleIntroPlaying() || ['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(e.key)) return;
      puzzleIntroEnd();
      if (e.altKey || e.ctrlKey || e.metaKey) return; // a browser shortcut (Alt+Left is Back) still works
      e.stopPropagation();
      e.preventDefault();
    },
    true,
  );
  // Survival, the right move after a strike: a click, tap or key goes on to the next puzzle at once and does nothing else
  // (on the new board it could be a move). A button or link outside the board does what it always does.
  document.addEventListener(
    'click',
    (e) => {
      if (!rushRevealing() || anyOverlayOpen() || (e.target.closest && !e.target.closest('#board') && e.target.closest('a, button, input, label'))) return;
      e.stopPropagation();
      e.preventDefault();
      rushRevealSkip();
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if (!rushRevealing() || anyOverlayOpen() || e.altKey || e.ctrlKey || e.metaKey || ['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(e.key)) return;
      e.stopPropagation();
      e.preventDefault();
      if (!e.repeat) rushRevealSkip();
    },
    true,
  );
  // the pause before the result card: a click or tap anywhere, Enter or Esc shows the result at once. A tap on the board
  // only does that (the game is over anyway); a button still does what it does.
  document.addEventListener(
    'click',
    (e) => {
      if (!resultHolding()) return;
      const onBoard = Boolean(e.target.closest && e.target.closest('#board'));
      resultHoldEnd();
      if (onBoard) {
        e.stopPropagation();
        e.preventDefault();
      }
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if (!resultHolding() || (e.key !== 'Enter' && e.key !== 'Escape') || anyOverlayOpen()) return;
      resultHoldEnd();
      e.stopPropagation();
      e.preventDefault();
    },
    true,
  );
  // puzzle screen: its buttons (panel, actions, banner) and the difficulty choice
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pz]');
    if (b && !b.disabled) onPuzzleClick(b);
    const r = e.target.closest('[data-rush]');
    if (r && !r.disabled) onRushClick(r);
  });
  document.addEventListener('change', (e) => {
    if (e.target && e.target.name === 'pzband' && puzzleView) puzzleSetBand(e.target.value);
  });
  byId('lobby-close').addEventListener('click', closeOverlays);
  byId('lobby-create').addEventListener('click', lobbyCreate);
  byId('quick').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !lobby) return;
    if (b.dataset.preset && lobbyPreset(b.dataset.preset)) lobbyQueue(b.dataset.preset);
    else if (b.dataset.q === 'cancel') lobbySend({ type: 'unqueue' });
    else if (b.dataset.q === 'keep' && lobby.queued) {
      lobby.queued.asked = false;
      lobbySend({ type: 'keepWaiting' });
    } else if (b.dataset.q === 'instead') lobbyCreateInstead();
  });
  byId('seeks').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !lobby) return;
    if (b.dataset.bot) openComputerChoice();
    else if (b.dataset.join) lobbyClaim(b.dataset.join);
    else if (b.dataset.cancel) lobbySend({ type: 'cancel', seek: b.dataset.cancel });
  });
  byId('btn-settings').addEventListener('click', () => showOverlay('settings'));
  byId('btn-rules').addEventListener('click', () => showOverlay('rules'));
  byId('nav-first').addEventListener('click', () => session.goto(0));
  byId('nav-prev').addEventListener('click', () => session.goto(session.index - 1));
  byId('nav-next').addEventListener('click', () => session.goto(session.index + 1));
  byId('nav-last').addEventListener('click', () => session.goto(session.moves.length));
  byId('mactions').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tb) session.answerTakeback(b.dataset.tb === 'yes');
    else if (b.dataset.rm) rematchClick(b.dataset.rm);
    else if (b.id === 'btn-takeback') session.undo();
    else if (b.id === 'btn-copygame') copyGame();
    else if (b.id === 'btn-download') downloadGame();
    else if (b.id === 'btn-playon') playOn();
    else if (b.id === 'btn-toanalysis') playOnToAnalysis();
    else if (b.id === 'btn-analyze') analyzeCurrent();
    else if (b.id === 'btn-anpromote') session.promote();
    else if (b.id === 'btn-andelete') session.deleteVariation();
    else if (b.id === 'btn-angame') session.backToGameLine();
    else if (b.id === 'btn-anpuzzles') analysisToPuzzles();
    else if (b.id === 'btn-report') openReport();
    else if (b.id === 'btn-delgame-open') openDeleteGame();
    else if (b.id === 'btn-abort') {
      abortOpen = true;
      renderActions();
    } else if (b.dataset.abort) {
      abortOpen = false;
      if (b.dataset.abort === 'yes') session.abort();
      renderActions();
    }
    else if (b.id === 'btn-resign') {
      if (session.finalState.result) return; // the button is disabled then; a game that is over cannot be resigned
      resignOpen = true;
      renderActions();
    } else if (b.dataset.resign) {
      resignOpen = false;
      if (b.dataset.resign === 'no' || session.finalState.result) renderActions();
      else session.resign(b.dataset.resign);
    }
  });
  byId('newgame-close').addEventListener('click', closeOverlays);
  // Load game (milestone 7): from the New game window; paste the text or choose a file
  byId('btn-loadgame').addEventListener('click', () => {
    byId('load-error').textContent = '';
    showOverlay('loadgame');
    byId('loadText').focus();
  });
  byId('loadgame-close').addEventListener('click', closeOverlays);
  byId('playon-close').addEventListener('click', closeOverlays);
  byId('btn-playon-start').addEventListener('click', () => startPlayOn({ human: checkedValue('playonColor'), level: checkedValue('playonLevel') }));
  byId('btn-playon-two').addEventListener('click', () => startPlayOn(null));
  byId('btn-load').addEventListener('click', () => loadGameText(byId('loadText').value));
  byId('loadText').addEventListener('input', () => (byId('load-error').textContent = ''));
  byId('loadFile').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) loadGameFile(file);
  });
  byId('settings-close').addEventListener('click', closeOverlays);
  byId('puzzleNames').addEventListener('change', (e) => setPuzzleNames(e.target.checked));
  document.querySelectorAll('input[name="towerBadge"]').forEach((el) =>
    el.addEventListener('change', () => {
      settings.towerBadge = towerBadgeMode({ towerBadge: el.value });
      saveSettings();
      render(); // every board on the page is drawn by renderBoard
    }),
  );
  byId('btn-pzdel').addEventListener('click', () => {
    byId('pzdel-ask').hidden = false;
    byId('pzdel-msg').textContent = '';
  });
  byId('btn-pzdel-no').addEventListener('click', () => (byId('pzdel-ask').hidden = true));
  byId('btn-pzdel-yes').addEventListener('click', deletePuzzleResults);
  byId('lb-close').addEventListener('click', closeOverlays);
  byId('rushboard-close').addEventListener('click', closeOverlays);
  for (const [name, key] of [['rkmode', 'mode'], ['rkperiod', 'period']]) {
    document.querySelectorAll(`input[name="${name}"]`).forEach((el) => el.addEventListener('change', () => {
      rushBoardShown[key] = el.value;
      loadRushBoard();
    }));
  }
  document.querySelectorAll('input[name="lbperiod"]').forEach((el) => el.addEventListener('change', () => loadLeaderboard(el.value)));
  // Your name: checked and saved when the field is left, Enter is pressed or Settings is closed (commitName)
  byId('playerName').addEventListener('input', () => {
    byId('nameMsg').classList.remove('bad');
    byId('nameMsg').textContent = '';
  });
  byId('playerName').addEventListener('change', commitName);
  byId('rules-close').addEventListener('click', closeOverlays);
  byId('report-close').addEventListener('click', closeOverlays);
  byId('legal-close').addEventListener('click', () => (legalReturn ? showOverlay(legalReturn) : closeOverlays()));
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-legal]');
    if (b) openLegal(b.dataset.legal);
  });
  byId('reportText').addEventListener('input', updateReportCount);
  byId('btn-sendreport').addEventListener('click', sendReport);
  byId('delgame-close').addEventListener('click', closeOverlays);
  byId('btn-delgame').addEventListener('click', confirmDeleteGame);
  byId('btn-gamesettings').addEventListener('click', () => showOverlay('gamesettings'));
  byId('gamesettings-back').addEventListener('click', () => showOverlay('settings'));
  document.querySelectorAll('input[name="arrows"]').forEach((el) =>
    el.addEventListener('change', () => {
      settings.arrowUpMore = el.value === 'more';
      saveSettings();
    }),
  );

  byId('moves').addEventListener('click', (e) => {
    const b = e.target.closest('.mv');
    if (b && b.dataset.node !== undefined && analysisView) session.gotoNode(Number(b.dataset.node));
    else if (b) session.goto(Number(b.dataset.i));
  });

  byId('banner').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'bn-copy') copyLink();
    else if (b.id === 'bn-share') shareLink();
    else if (b.dataset.rm) rematchClick(b.dataset.rm);
    else if (b.id === 'bn-watch' && session.next) goToGame(session.next, false);
    else if (b.id === 'bn-new') newGameAgain();
    else if (b.id === 'bn-analyze') analyzeCurrent();
    else if (b.id === 'bn-review') reviewCurrent();
    else if (b.id === 'bn-toanalysis') playOnToAnalysis();
    else if (b.id === 'bn-lobby') showOverlay('lobby');
    else if (b.id === 'bn-copygame') copyGame();
    else if (b.id === 'bn-download') downloadGame();
    else if (b.id === 'bn-undo') session.undo();
    else if (b.id === 'bn-report') openReport();
    else if (b.id === 'bn-delgame') openDeleteGame();
    else if (b.id === 'bn-view') {
      dismissedBannerPly = session.state.plies;
      renderBanner();
      renderActions();
    }
  });

  byId('netbar').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !online) return;
    if (b.dataset.net === 'reconnect') online.conn.reconnect();
    else if (b.dataset.net === 'claim') session.claimVictory();
    else if (b.dataset.net === 'watch' && session.next) goToGame(session.next, false);
    else if (b.dataset.net === 'new' || b.dataset.net === 'leave') goHome();
  });
  byId('newgame').addEventListener('change', onNewGameChange);
  window.addEventListener('popstate', onPopState); // also for a changed #puzzle/<id> part (typed, or a link)

  // Settings: take effect immediately (language) or from the next new game (the rest) and are remembered.
  document.querySelectorAll('input[name="lang"]').forEach((el) => el.addEventListener('change', () => changeLanguage(el.value)));
  document.querySelectorAll('input[name="first"]').forEach((el) =>
    el.addEventListener('change', () => {
      settings.firstPlayer = el.value;
      saveSettings();
        }),
  );
  byId('threefold').addEventListener('change', (e) => {
    settings.drawOnThreefold = e.target.checked;
    saveSettings();
    });

  // The custom time control of a game window.
  byId('baseRange').addEventListener('input', (e) => setTime(BASE_MINUTES[Number(e.target.value)], ngForm.incSec, 'base'));
  byId('incRange').addEventListener('input', (e) => setTime(ngForm.baseMin, INCREMENT_SECONDS[Number(e.target.value)], 'inc'));
  byId('baseText').addEventListener('change', (e) => {
    const v = parseNumber(e.target.value);
    setTime(Number.isNaN(v) ? ngForm.baseMin : BASE_MINUTES[nearestIndex(BASE_MINUTES, v)], ngForm.incSec, 'base');
  });
  byId('incText').addEventListener('change', (e) => {
    const v = parseNumber(e.target.value);
    setTime(ngForm.baseMin, Number.isNaN(v) ? ngForm.incSec : INCREMENT_SECONDS[nearestIndex(INCREMENT_SECONDS, v)], 'inc');
  });

  byId('btn-start').addEventListener('click', startNewGame);

  document.querySelectorAll('.overlay').forEach((ov) =>
    ov.addEventListener('mousedown', (e) => {
      // a click outside closes a window, except Load game (a pasted text would be lost)
      if (e.target === ov && ov.id !== 'loadgame') closeOverlays();
    }),
  );
  document.addEventListener('keydown', onKeyDown);
}

// ------------------------------------------------------------------------------------------------
// Boot (restores the game when the hosting page is republished)
// ------------------------------------------------------------------------------------------------

function boot(data) {
  settings = loadSettings();
  setLanguage(settings.language);
  bindEvents();
  watchViewport(window, document); // --vvh / --vvtop: windows follow the visible part of the screen (keyboard)
  setInterval(() => {
    if (!session) return;
    if (online) updateClaim();
    botDeliver();
    if (!session.timed) return;
    if (!session.tick()) updateClocks();
  }, 100);
  writeForms();
  applyStaticText();
  showOnlineButtons();
  const m = GAME_PATH.exec(location.pathname);
  // opened through a link to something (a game or its replay, a puzzle, the admin page): no "Your name" window
  const deepLink = Boolean((m && onlineAvailable()) || (isAdminPath(location.pathname) && onlineAvailable()) || PUZZLE_HASH.test(location.hash) || location.hash === '#puzzles' || dailyAddress() || rushAddress());
  setInterval(() => (homeView ? renderDailyCard() : renderDailyNext()), 1000); // the countdown on the daily puzzle card
  dailySync(); // the server's day (on the site)
  const restoring = Boolean(data && data.config && Array.isArray(data.moves));
  if (isAdminPath(location.pathname) && onlineAvailable()) {
    startAdmin(); // milestone 9: the admin page (the Worker serves /admin only when ADMIN_TOKEN is set)
  } else if (m && onlineAvailable()) {
    openGame(m[1]);
  } else if (dailyAddress()) {
    startGame(plainConfig());
    openDaily(); // /daily (the link to share) or #daily
  } else if (PUZZLE_HASH.test(location.hash) || location.hash === '#puzzles') {
    startGame(plainConfig());
    const pm = PUZZLE_HASH.exec(location.hash);
    openPuzzles(pm ? pm[1] : null, { fromRush: puzzleFromRushAddress() });
  } else if (rushAddress()) {
    startGame(plainConfig());
    if (rushAddress() === 'start') openRushStart(); // #rush: the choice of the mode
    else if (rushAddress() === 'results') openRushResults(); // #rush/results: the end screen of the last run
    else openRush(rushAddress()); // #rush/3min (its countdown starts at once), #rush/survival
  } else if (restoring) {
    startGame(data.config, data);
  } else {
    showHome(); // the New game window no longer opens by itself
  }
  navStart(restoring);
  if (namePopupWanted({ nameSeen: settings.nameSeen, deepLink, gameInProgress: restoring })) openNamePopup();
}

const hot = typeof window !== 'undefined' && window.claude && window.claude.hot;
if (hot && hot.snapshot) {
  hot.snapshot(() =>
    session && !homeView && !online && !replayView && !puzzleView && !rushView && !analysisView && !session.vsBot ? { config: session.config, moves: session.moves.map((m) => m.notation), index: session.index } : {},
  );
}
// In the computer opponent's Web Worker (milestone 8: it runs this same script) there is no page to start.
if (typeof document !== 'undefined') {
  if (hot && hot.ready) hot.ready(boot);
  else boot((hot && hot.data) || {});
}
