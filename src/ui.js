import { KING_HEIGHT, squareIndex, squareName, pieceName } from './engine.js';
import { LocalSession } from './session.js';
import { BASE_MINUTES, INCREMENT_SECONDS, clockConfig, formatBase, formatControl, nearestIndex, parseNumber } from './clock.js';
import { t, setLanguage, getLanguage, detectLanguage, isSupportedLanguage } from './i18n.js';
import { readStoredSettings, writeStoredSettings } from './storage.js';

// Browser UI. Talks only to a session object (see session.js), the pure engine and the translation layer.

const CELL = 100;
const DISK = {
  r: { top: '#dc4a55', side: '#a52c37', edge: '#6f1b25' },
  w: { top: '#f8f5ee', side: '#c9c2af', edge: '#8c8571' },
};
// mode, winPoints: chosen in "New game". size, firstPlayer, drawOnThreefold, language: chosen in "Settings".
const DEFAULT_SETTINGS = { mode: 'basic', winPoints: 6, size: 5, firstPlayer: 'r', drawOnThreefold: true, language: null, unlimited: true, baseMin: 5, incSec: 3, arrowUpMore: true };
const OVERLAYS = ['newgame', 'settings', 'gamesettings', 'rules'];
const LIFT = 26; // how far selected disks rise above the tower

let settings = { ...DEFAULT_SETTINGS };
let session = null;
let selection = null; // { from: 'c3', count: 2 } - the top `count` disks of the tower on `from`
let legalNow = [];
let targetInfo = new Map(); // destination square -> { move, king, top }
let pulsePly = -1;
let dismissedBannerPly = -1;
let hoverSquare = null;
let noticeText = '';
let noticeTimer = 0;
let resignOpen = false;
let lastShownIndex = -1;

const byId = (id) => document.getElementById(id);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const disksText = (n) => t('disks', { n });
const colourName = (c) => t('color.' + c);
const pieceLabel = (h) => t('piece.' + pieceName(h));
const showNotation = (n) => n.replace('#', '♚︎');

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
  const stored = readStoredSettings(browserStorage());
  if (stored) s = { ...s, ...stored };
  if (!isSupportedLanguage(s.language)) s.language = detectLanguage(typeof navigator !== 'undefined' ? navigator.language : 'en');
  if (s.mode !== 'basic' && s.mode !== 'sixth') s.mode = 'basic';
  if (s.size !== 4 && s.size !== 5) s.size = 5;
  if (s.firstPlayer !== 'r' && s.firstPlayer !== 'w') s.firstPlayer = 'r';
  s.winPoints = Math.max(1, Math.min(12, parseInt(s.winPoints, 10) || 6));
  s.drawOnThreefold = s.drawOnThreefold !== false; // default: three-fold repetition is a draw
  s.arrowUpMore = s.arrowUpMore !== false; // default: Up selects more disks
  s.unlimited = s.unlimited !== false; // default: no clocks
  s.baseMin = BASE_MINUTES[nearestIndex(BASE_MINUTES, Number(s.baseMin))];
  s.incSec = INCREMENT_SECONDS[nearestIndex(INCREMENT_SECONDS, Number(s.incSec))];
  if (s.baseMin === 0 && s.incSec === 0) s.incSec = 1;
  return s;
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
  set('size', settings.size);
  set('first', settings.firstPlayer);
  set('mode', settings.mode);
  set('arrows', settings.arrowUpMore ? 'more' : 'fewer');
  byId('threefold').checked = settings.drawOnThreefold;
  byId('winPoints').value = settings.winPoints;
  byId('pointsRow').hidden = settings.mode !== 'sixth';
  byId('unlimited').checked = settings.unlimited;
  writeTimeFields();
}

function writeTimeFields() {
  byId('baseRange').value = nearestIndex(BASE_MINUTES, settings.baseMin);
  byId('incRange').value = nearestIndex(INCREMENT_SECONDS, settings.incSec);
  byId('baseText').value = formatBase(settings.baseMin);
  byId('incText').value = String(settings.incSec);
  for (const id of ['baseRange', 'incRange', 'baseText', 'incText']) byId(id).disabled = settings.unlimited;
  byId('timeSet').classList.toggle('off', settings.unlimited);
}

// 0 + 0 is not allowed: the value that was not just changed gives way.
function setTime(baseMin, incSec, changed) {
  if (baseMin === 0 && incSec === 0) {
    if (changed === 'base') incSec = 1;
    else baseMin = 0.25;
  }
  settings.baseMin = baseMin;
  settings.incSec = incSec;
  saveSettings();
  writeTimeFields();
}

function clockOption() {
  return settings.unlimited ? null : clockConfig(settings.baseMin, settings.incSec);
}

function gameConfig() {
  return {
    mode: settings.mode,
    size: settings.size,
    firstPlayer: settings.firstPlayer,
    winPoints: settings.winPoints,
    drawOnThreefold: settings.drawOnThreefold,
  };
}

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
  renderRules();
}

function renderRules() {
  const pieces = ['pawn', 'rook', 'knight', 'bishop', 'queen', 'king'];
  const rows = pieces
    .map((p, i) => `<tr><td>${i + 1 === 6 ? '6+' : i + 1}</td><td>${cap(t('piece.' + p))}</td><td>${t('rules.land.' + p)}</td></tr>`)
    .join('');
  byId('rules-body').innerHTML =
    `<p>${t('rules.goal')}</p><p>${t('rules.turn')}</p>` +
    `<h3>${t('rules.h.pieces')}</h3>` +
    `<table class="pieces"><tr><th>${t('rules.th.height')}</th><th>${t('rules.th.moves')}</th><th>${t('rules.th.where')}</th></tr>${rows}</table>` +
    `<p>${t('rules.split')}</p><p>${t('rules.ko')}</p>` +
    `<h3>${t('rules.h.marathon')}</h3><p>${t('rules.marathon')}</p>` +
    `<h3>${t('rules.h.controls')}</h3><p class="keys">${t('rules.controls')}</p>` +
    `<p class="credit">${t('rules.credit')}</p>`;
}

function changeLanguage(code) {
  settings.language = setLanguage(code);
  saveSettings();
  applyStaticText();
  if (session) render();
}

// ------------------------------------------------------------------------------------------------
// Game lifecycle
// ------------------------------------------------------------------------------------------------

function startGame(config, restore) {
  session = new LocalSession(config, { clock: clockOption() });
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
  render();
}

// ------------------------------------------------------------------------------------------------
// Rendering
// ------------------------------------------------------------------------------------------------

function render() {
  computeDerived();
  renderBoard();
  renderPlayers();
  renderStatus();
  renderMoves();
  renderActions();
  renderNav();
  renderBanner();
  renderHint();
}

function computeDerived() {
  const st = session.state;
  const n = st.config.size;
  legalNow = session.legalMoves();
  targetInfo = new Map();
  if (!selection) return;
  const fromStack = st.cells[squareIndex(selection.from, n)];
  const top = fromStack[fromStack.length - 1];
  for (const m of legalNow) {
    if (m.type !== 'move' || m.from !== selection.from || m.count !== selection.count) continue;
    const king = st.cells[squareIndex(m.to, n)].length + m.count >= KING_HEIGHT;
    targetInfo.set(m.to, { move: m, king, top });
  }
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

function renderBoard() {
  const st = session.state;
  const n = st.config.size;
  const S = n * CELL;
  const sixth = st.config.mode === 'sixth';
  const canAct = !st.result && session.canMove(st.turn);
  const canPlace = canAct && st.reserve[st.turn] > 0;
  const movable = new Set(legalNow.filter((m) => m.type === 'move').map((m) => m.from));
  const pulse = st.plies !== pulsePly;
  pulsePly = st.plies;
  const last = st.last;
  const lastSquares = new Set(last ? (last.move.type === 'place' ? [last.move.to] : [last.move.from, last.move.to]) : []);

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
      svg += `<g class="${cls.join(' ')}" data-sq="${sq}">`;
      svg += `<rect class="sq" x="${x}" y="${y}" width="${CELL}" height="${CELL}"/>`;
      if (lastSquares.has(sq)) svg += `<rect class="lastring" x="${x + 2}" y="${y + 2}" width="${CELL - 4}" height="${CELL - 4}" rx="1"/>`;
      if (f === 0) svg += `<text class="coord ${tone}" x="${x + 6}" y="${y + 15}">${r + 1}</text>`;
      if (r === 0) svg += `<text class="coord ${tone}" x="${x + CELL - 7}" y="${y + CELL - 7}" text-anchor="end">${'abcdefgh'[f]}</text>`;
      if (isSel) svg += `<rect class="selring" x="${x + 3}" y="${y + 3}" width="${CELL - 6}" height="${CELL - 6}" rx="1"/>`;

      if (stack) {
        const liftFrom = isSel ? stack.length - selection.count : null;
        svg += `<g class="stack"><ellipse class="shadow" cx="${x + CELL / 2}" cy="${y + CELL - 17}" rx="38" ry="12" filter="url(#softShadow)"/>${stackSvg(stack, x + CELL / 2, y + CELL - 30, liftFrom)}</g>`;
        const h = stack.length;
        svg += `<g class="badge"><circle cx="${x + CELL - 16}" cy="${y + 17}" r="11"/><text x="${x + CELL - 16}" y="${y + 17.5}">${h >= KING_HEIGHT ? '♚︎' : h}</text></g>`;
        svg += `<title>${towerText(sq, stack)}</title>`;
      } else if (canPlace && !selection) {
        const c = DISK[st.turn];
        svg += `<g class="ghost"><path d="M${x + CELL / 2 - 34} ${y + CELL - 30}v10a34 12 0 0 0 68 0v-10z" fill="${c.side}" stroke="${c.edge}"/><ellipse cx="${x + CELL / 2}" cy="${y + CELL - 30}" rx="34" ry="12" fill="${c.top}" stroke="${c.edge}"/></g>`;
      }

      if (tgt) {
        svg += `<rect class="tgt${tgt.king ? ' king' : ''}" x="${x + 3}" y="${y + 3}" width="${CELL - 6}" height="${CELL - 6}" rx="1"/>`;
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
  byId('board').innerHTML = svg;
}

function sideHtml(c, top) {
  const st = session.state;
  const cfg = st.config;
  let dots = '';
  for (let i = 0; i < cfg.disks; i++) dots += `<i class="${i < st.reserve[c] ? 'on' : ''}"></i>`;
  let pts = '';
  if (cfg.mode === 'sixth') {
    pts = `<span class="rpts">${t('players.points', { s: st.score[c], w: cfg.winPoints })}</span>`;
  }
  const reserve = `<div class="rrow"><span class="dots" aria-hidden="true">${dots}</span><span class="rnum">${t('players.reserveHtml', { n: st.reserve[c] })}</span>${pts}</div>`;
  const clock = session.timed ? `<div class="clock" data-c="${c}"><span class="cd"></span><small class="ct"></small></div>` : '';
  const name = `<div class="nameline"><span class="disc"></span><b>${colourName(c)}</b></div>`;
  return top ? reserve + clock + name : name + clock + reserve;
}

function renderPlayers() {
  const st = session.state;
  const set = (id, c, top) => {
    const el = byId(id);
    el.className = `pside ${c}${!st.result && st.turn === c ? ' active' : ''}`;
    el.innerHTML = sideHtml(c, top);
  };
  set('side-top', 'w', true);
  set('side-bottom', 'r', false);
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

function resultText(st) {
  const r = st.result;
  if (r.reason === 'repetition') return { title: t('res.draw'), sub: t('res.drawSub') };
  const title = t('res.win.' + r.winner);
  if (r.reason === 'timeout') return { title, sub: t('res.timeSub.' + r.winner) };
  if (r.reason === 'resignation') return { title, sub: t('res.resignSub.' + r.winner) };
  if (r.reason === 'king') return { title, sub: t('res.kingSub.' + r.winner, { n: r.stack.length, sq: r.square }) };
  return { title, sub: t('res.pointsSub.' + r.winner, { n: st.config.winPoints }) };
}

function renderStatus() {
  const st = session.state;
  let html;
  if (st.result) {
    const r = resultText(st);
    html = `<span class="chip ${st.result.winner || 'none'}"></span><strong>${r.title}</strong><span class="evt">${r.sub}</span>`;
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
  const el = byId('moves');
  const moves = session.moves;
  const cell = (i) =>
    `<button type="button" class="mv${session.index === i + 1 ? ' cur' : ''}" data-i="${i + 1}" title="${t('mv.title.' + moves[i].player, { n: i + 1 })}">${showNotation(moves[i].notation)}</button>`;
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

const ICON_TAKEBACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>';
const ICON_FLAG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4"/><path d="M5 4h12l-2 4 2 4H5"/></svg>';

function renderActions() {
  const el = byId('mactions');
  const over = Boolean(session.state.result);
  if (resignOpen && !over) {
    el.innerHTML =
      `<span class="ask">${t('resign.who')}</span>` +
      `<button type="button" data-resign="r">${colourName('r')}</button><button type="button" data-resign="w">${colourName('w')}</button>` +
      `<button type="button" data-resign="no" aria-label="${t('btn.cancel')}" title="${t('btn.cancel')}">\u2715</button>`;
    return;
  }
  el.innerHTML =
    `<button type="button" id="btn-takeback" title="${t('btn.takeBack')} (U)" aria-label="${t('btn.takeBack')}"${session.canUndo ? '' : ' disabled'}>${ICON_TAKEBACK}</button>` +
    `<button type="button" id="btn-resign" title="${t('btn.resign')}" aria-label="${t('btn.resign')}"${over ? ' disabled' : ''}>${ICON_FLAG}</button>`;
}

function renderNav() {
  const last = session.moves.length;
  byId('nav-first').disabled = session.index === 0;
  byId('nav-prev').disabled = session.index === 0;
  byId('nav-next').disabled = session.index === last;
  byId('nav-last').disabled = session.index === last;
}

function renderBanner() {
  const el = byId('banner');
  const st = session.state;
  if (!st.result || dismissedBannerPly === st.plies) {
    el.hidden = true;
    return;
  }
  const r = resultText(st);
  el.hidden = false;
  el.innerHTML =
    `<div class="bcard ${st.result.winner || 'draw'}"><h2>${r.title}</h2><p>${r.sub}</p>` +
    `<div class="brow"><button type="button" class="primary" id="bn-new">${t('btn.new')}</button>` +
    `<button type="button" id="bn-undo">${t('btn.takeBack')}</button><button type="button" id="bn-view">${t('btn.view')}</button></div></div>`;
}

function defaultHint() {
  const st = session.state;
  if (st.result) return t('hint.over');
  if (session.timed && session.viewing) return t('hint.viewing');
  if (selection) return t('hint.selected');
  if (st.reserve[st.turn] === 0) return t('hint.noDisks.' + st.turn);
  return t('hint.default');
}

function towerText(sq, stack) {
  const h = stack.length;
  const order = stack.split('').map((c) => t('color.initial.' + c)).join(' ');
  return t('hover.tower.' + stack[h - 1], { sq, piece: pieceLabel(h), disks: disksText(h), order });
}

function hintFor(sq) {
  const st = session.state;
  const stack = st.cells[squareIndex(sq, st.config.size)];
  return stack ? towerText(sq, stack) : t('hover.empty', { sq });
}

function renderHint() {
  byId('hint').textContent = hoverSquare ? hintFor(hoverSquare) : defaultHint();
  byId('notice').textContent = noticeText;
}

function setNotice(text) {
  noticeText = text;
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
  const res = session.submit(move);
  if (!res.ok) {
    setNotice(t('err.' + res.code));
    selection = null;
    render();
  }
}

function onBoardClick(e) {
  const cellEl = e.target.closest('.cell');
  if (!cellEl || !session) return;
  const st = session.state;
  if (st.result) return;
  if (session.timed && session.viewing) {
    setNotice(t('err.VIEWING'));
    return;
  }
  if (!session.canMove(st.turn)) return;
  const sq = cellEl.dataset.sq;
  const diskEl = e.target.closest('.disk');
  const level = diskEl ? Number(diskEl.dataset.level) : null;
  const stack = st.cells[squareIndex(sq, st.config.size)];
  setNotice('');

  if (selection && targetInfo.has(sq)) {
    submitMove(targetInfo.get(sq).move);
    return;
  }
  if (stack) {
    const h = stack.length;
    const count = level === null ? h : h - level;
    if (selection && selection.from === sq) {
      selection = selection.count === count ? null : { from: sq, count };
      render();
      return;
    }
    if (!legalNow.some((m) => m.type === 'move' && m.from === sq)) {
      setNotice(t('notice.noMoves', { sq }));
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
  submitMove({ type: 'place', to: sq });
}

function onBoardHover(e) {
  const cellEl = e.target.closest('.cell');
  const sq = cellEl ? cellEl.dataset.sq : null;
  if (sq === hoverSquare) return;
  hoverSquare = sq;
  if (session) byId('hint').textContent = hoverSquare ? hintFor(hoverSquare) : defaultHint();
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
  for (const o of OVERLAYS) byId(o).hidden = !(visible && o === id);
  if (session) {
    if (visible) session.pause();
    else session.resume();
  }
  if (visible) {
    const focusable = byId(id).querySelector('button.primary') || byId(id).querySelector('button');
    if (focusable) focusable.focus();
  }
}

const anyOverlayOpen = () => OVERLAYS.some((o) => !byId(o).hidden);
const closeOverlays = () => {
  OVERLAYS.forEach((o) => (byId(o).hidden = true));
  if (session) session.resume();
};

function onKeyDown(e) {
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' && e.target.type === 'number') return;
  if (anyOverlayOpen()) {
    if (e.key === 'Escape') closeOverlays();
    return;
  }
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
  if (k === 'Escape') {
    if (selection) {
      selection = null;
      render();
    }
  } else if (k === 'u' || k === 'U') session.undo();
  else if (k === 'r' || k === 'R') session.redo();
  else if (k === 'n' || k === 'N') showOverlay('newgame');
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

function bindEvents() {
  const board = byId('board');
  board.addEventListener('click', onBoardClick);
  board.addEventListener('mouseover', onBoardHover);
  board.addEventListener('mouseleave', () => {
    hoverSquare = null;
    if (session) byId('hint').textContent = defaultHint();
  });

  byId('btn-new').addEventListener('click', () => showOverlay('newgame'));
  byId('btn-settings').addEventListener('click', () => showOverlay('settings'));
  byId('btn-rules').addEventListener('click', () => showOverlay('rules'));
  byId('nav-first').addEventListener('click', () => session.goto(0));
  byId('nav-prev').addEventListener('click', () => session.goto(session.index - 1));
  byId('nav-next').addEventListener('click', () => session.goto(session.index + 1));
  byId('nav-last').addEventListener('click', () => session.goto(session.moves.length));
  byId('mactions').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'btn-takeback') session.undo();
    else if (b.id === 'btn-resign') {
      resignOpen = true;
      renderActions();
    } else if (b.dataset.resign) {
      resignOpen = false;
      if (b.dataset.resign === 'no') renderActions();
      else session.resign(b.dataset.resign);
    }
  });
  byId('newgame-close').addEventListener('click', closeOverlays);
  byId('settings-close').addEventListener('click', closeOverlays);
  byId('rules-close').addEventListener('click', closeOverlays);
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
    if (b) session.goto(Number(b.dataset.i));
  });

  byId('banner').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'bn-new') showOverlay('newgame');
    else if (b.id === 'bn-undo') session.undo();
    else if (b.id === 'bn-view') {
      dismissedBannerPly = session.state.plies;
      renderBanner();
    }
  });

  // Settings: take effect immediately (language) or from the next new game (the rest) and are remembered.
  document.querySelectorAll('input[name="lang"]').forEach((el) => el.addEventListener('change', () => changeLanguage(el.value)));
  document.querySelectorAll('input[name="size"]').forEach((el) =>
    el.addEventListener('change', () => {
      settings.size = Number(el.value);
      saveSettings();
        }),
  );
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

  // Time control.
  byId('unlimited').addEventListener('change', (e) => {
    settings.unlimited = e.target.checked;
    saveSettings();
    writeTimeFields();
    });
  byId('baseRange').addEventListener('input', (e) => setTime(BASE_MINUTES[Number(e.target.value)], settings.incSec, 'base'));
  byId('incRange').addEventListener('input', (e) => setTime(settings.baseMin, INCREMENT_SECONDS[Number(e.target.value)], 'inc'));
  byId('baseText').addEventListener('change', (e) => {
    const v = parseNumber(e.target.value);
    setTime(Number.isNaN(v) ? settings.baseMin : BASE_MINUTES[nearestIndex(BASE_MINUTES, v)], settings.incSec, 'base');
  });
  byId('incText').addEventListener('change', (e) => {
    const v = parseNumber(e.target.value);
    setTime(settings.baseMin, Number.isNaN(v) ? settings.incSec : INCREMENT_SECONDS[nearestIndex(INCREMENT_SECONDS, v)], 'inc');
  });

  // New game: mode and target score.
  document.querySelectorAll('input[name="mode"]').forEach((el) =>
    el.addEventListener('change', () => {
      settings.mode = el.value;
      byId('pointsRow').hidden = settings.mode !== 'sixth';
    }),
  );
  byId('btn-start').addEventListener('click', () => {
    settings.mode = checkedValue('mode') || 'basic';
    settings.winPoints = Math.max(1, Math.min(12, parseInt(byId('winPoints').value, 10) || 6));
    saveSettings();
    startGame(gameConfig());
    closeOverlays();
  });

  document.querySelectorAll('.overlay').forEach((ov) =>
    ov.addEventListener('mousedown', (e) => {
      if (e.target === ov && ov.id !== 'newgame') closeOverlays();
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
  setInterval(() => {
    if (!session || !session.timed) return;
    if (!session.tick()) updateClocks();
  }, 100);
  writeForms();
  applyStaticText();
  if (data && data.config && Array.isArray(data.moves)) {
    startGame(data.config, data);
  } else {
    startGame(gameConfig());
    showOverlay('newgame');
  }
}

const hot = typeof window !== 'undefined' && window.claude && window.claude.hot;
if (hot && hot.snapshot) {
  hot.snapshot(() =>
    session ? { config: session.config, moves: session.moves.map((m) => m.notation), index: session.index } : {},
  );
}
if (hot && hot.ready) hot.ready(boot);
else boot((hot && hot.data) || {});
