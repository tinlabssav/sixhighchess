// Tempo fights and the odd/even effect on the analysis board (ANALYSIS.md, "Tempo fights"). Not part of npm test.
//   node scripts/analysis-tempo.mjs [--positions 240] [--depth 5] [--nodes 3000000] [--threads 4] [--json out.json | --reuse out.json]
// Positions of the stored Classic self-play games (one per game, chosen by a hash, so every run takes the same ones).
// For each position ("parent") and the position after its best move ("child"), both searched to the SAME depth, it
// measures how far the displayed chance jumps, with several searches:
//   plain    the search as it is (the bot's evaluation)
//   lost     plain, and a leaf whose side to move cannot stop a King is a lost position, not a penalty of 160 / 450
//   extend   plain, and a leaf whose side to move faces a King threat is searched one ply further (every answer)
// "kept" runs do what a person does on the board: the position before, the parent, the child, one table for all three,
// all to --depth and compared one ply below it: with the bot's table rule (as before December 2026) and
// with a stricter one. The page now starts every position with an empty table: that is "Mean of two depths", fresh.
// The experiments live here only: neither the page nor the computer player uses them.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { applyMove, parseMove, searchMoves, searchApply, reachTargets, KING_HEIGHT } from '../src/engine.js';
import { Searcher, evaluate, defaultWeights, MATE, MATE_NEAR } from '../src/bot.js';
import { AnalysisSearch, analysisWinChance, ANALYSIS_LOGISTIC_K } from '../src/analysis-engine.js';
import { storeFiles, readStore, storedStates } from './game-store.mjs';

const other = (c) => (c === 'r' ? 'w' : 'r');

/** What each colour's towers can do: King moves, moves to a tower one short of a King, and all landing places. */
export function lineCounts(cells, size, skip = -1) {
  const n = { r: { king: 0, near: 0, reach: 0 }, w: { king: 0, near: 0, reach: 0 } };
  cells.forEach((src, i) => {
    if (!src.length || i === skip) return;
    const o = n[src[src.length - 1]];
    for (const t of reachTargets(cells, size, i)) {
      const sum = src.length + cells[t].length;
      if (sum >= KING_HEIGHT) o.king++;
      else if (sum === KING_HEIGHT - 1) o.near++;
      if (t !== skip) o.reach++;
    }
  });
  return n;
}

/**
 * Harmless placements of `colour`: a disk from the hand on an empty square that blocks no line between the towers on the
 * board and changes no King move and no near-King move of either colour. That is as close to a pass as the game allows.
 */
export function harmlessPlacements(state, colour) {
  if (!state.reserve[colour]) return 0;
  const { size } = state.config;
  const before = JSON.stringify(lineCounts(state.cells, size));
  let n = 0;
  state.cells.forEach((c, i) => {
    if (c.length) return;
    const cells = state.cells.slice();
    cells[i] = typeof c === 'string' ? colour : [colour];
    if (JSON.stringify(lineCounts(cells, size, i)) === before) n++;
  });
  return n;
}

/** Tempo-rich: BOTH sides have at least this many harmless placements and disks in hand (so they can keep passing). */
export const TEMPO_RICH = 8;
export const tempoCount = (state) => Math.min(...['r', 'w'].map((c) => Math.min(harmlessPlacements(state, c), state.reserve[c])));

const phaseOf = (s) => (s.reserve.r + s.reserve.w >= 24 ? 'opening' : s.reserve.r + s.reserve.w >= 15 ? 'middlegame' : 'endgame');

/** King moves of each side at a leaf (as evaluate counts them). */
function kings(node) {
  const n = lineCounts(node.cells, node.config.size);
  return { me: n[node.turn].king, opp: n[other(node.turn)].king };
}

/** 'lost': a leaf where every answer still leaves the opponent a King move is lost in two plies. */
class LostLeafSearcher extends Searcher {
  search(node, depth, alpha, beta, ply) {
    if (depth <= 0 && !node.result) {
      const v = super.search(node, depth, alpha, beta, ply);
      if (v > MATE_NEAR || kings(node).opp === 0) return v;
      for (const m of searchMoves(node)) {
        const c = searchApply(node, m);
        this.nodes++;
        if (c.result ? c.result.winner !== c.turn : kings(c).me === 0) return v; // this answer holds
      }
      return -(MATE - (ply + 2));
    }
    return super.search(node, depth, alpha, beta, ply);
  }
}

/** 'extend': a leaf under a King threat is searched one ply further, up to `extra` plies beyond the horizon. */
class ExtendSearcher extends Searcher {
  constructor(...a) {
    super(...a);
    this.extra = 4;
    this.over = 0;
  }
  search(node, depth, alpha, beta, ply) {
    if (depth <= 0 && !node.result && this.over < this.extra) {
      const k = kings(node);
      if (k.me === 0 && k.opp > 0) {
        this.over++;
        try {
          return super.search(node, 1, alpha, beta, ply);
        } finally {
          this.over--;
        }
      }
    }
    return super.search(node, depth, alpha, beta, ply);
  }
}

/**
 * The bot's search, but a stored score counts only if it is deeper by an even number of plies, or is a King. Tried
 * against the jumps of a kept table; the board now starts every position with an empty table instead, which is simpler.
 */
class EvenTableSearcher extends Searcher {
  constructor(table, now, deadline, weights, ttMax) {
    super(table, now, deadline, weights, ttMax);
    this.asked = 0; // the depth of the node being looked up (search() reads the table before it goes deeper)
    this.tt = {
      get: (key) => {
        const e = table.get(key);
        if (!e || e.depth <= this.asked || (e.depth - this.asked) % 2 === 0 || Math.abs(e.score) > MATE_NEAR) return e;
        return { depth: -1, score: 0, flag: e.flag, move: e.move };
      },
      set: (key, e) => table.set(key, e),
      clear: () => table.clear(),
      get size() {
        return table.size;
      },
    };
  }

  search(node, depth, alpha, beta, ply) {
    this.asked = depth;
    return super.search(node, depth, alpha, beta, ply);
  }
}

const SEARCHERS = { plain: Searcher, lost: LostLeafSearcher, extend: ExtendSearcher };

/** Searches to `depth`; the best score of every depth (side to move), or null if the node limit came first. */
function run(state, depth, maxNodes, { kind = 'plain', table = new Map(), keptTable = false } = {}) {
  const s = new AnalysisSearch(state, { lines: 1, ttMax: 300000, table });
  if (keptTable) s.searcher = new EvenTableSearcher(table, () => 0, Infinity, defaultWeights('basic'), 300000);
  if (kind !== 'plain') s.searcher = new SEARCHERS[kind](table, () => 0, Infinity, defaultWeights('basic'), 300000);
  const scores = [null];
  const t0 = performance.now();
  // the clock is the number of positions searched
  while (!s.done && s.depth < depth) {
    if (s.step(() => s.nodes, maxNodes, s.depth + 1)) scores[s.depth] = s.lines[0].score;
    if (s.nodes >= maxNodes) return null;
  }
  if (!s.lines.length) return null;
  while (scores.length <= depth) scores.push(scores[scores.length - 1]); // a King was found earlier: it stays
  return { scores, best: s.lines[0].notation, nodes: s.nodes, ms: performance.now() - t0 };
}

const meanScore = (a, b) => (Math.abs(a) > MATE_NEAR || Math.abs(b) > MATE_NEAR ? a : (a + b) / 2);
/** The score behind the displayed chance at depth d: `raw` one depth, or the mean of d and d - 1. */
const used = (sc, d, raw) => (raw ? sc[d] : meanScore(sc[d], sc[d - 1]));

function measure(pos, o) {
  const { prev, state } = pos;
  const D = o.depth;
  const out = { id: pos.id, phase: phaseOf(state), tempo: tempoCount(state), y: pos.y, sc: {}, cost: {} };
  const skip = (why) => ({ id: pos.id, phase: out.phase, tempo: out.tempo, skipped: why });
  /** The parent's and the child's scores at every depth; false if the node limit came first. */
  const pair = (name, opts) => {
    const p = run(state, D, o.nodes, opts);
    if (!p) return false;
    const child = applyMove(state, parseMove(state, p.best));
    const c = child.result ? null : run(child, D, o.nodes, opts);
    if (!child.result && !c) return false;
    out.sc[name] = { p: p.scores, c: c && c.scores };
    out.cost[name] = { nodes: p.nodes, ms: p.ms };
    return true;
  };
  for (const kind of ['plain', 'lost', 'extend']) {
    if (!pair(kind, { kind })) return skip('nodes');
    if (kind === 'plain' && Math.abs(out.sc.plain.p[D]) > MATE_NEAR) return skip('king');
  }
  for (const [name, keptTable] of [['kept, old rule', false], ['kept, new rule', true]]) {
    const table = new Map();
    if (!run(prev, D, o.nodes, { table, keptTable }) || !pair(name, { table, keptTable })) return skip('nodes');
  }
  return out;
}

export function samplePositions(n) {
  const h = (s) => crypto.createHash('sha256').update(s).digest();
  const games = [];
  for (const file of storeFiles()) {
    for (const line of readStore(file)) {
      if (line.mode === 'basic' && ['r', 'w'].includes(line.result)) games.push({ line, h: h(line.id).toString('hex') });
    }
  }
  games.sort((a, b) => (a.h < b.h ? -1 : 1));
  const want = { opening: Math.round(n / 6), middlegame: Math.round(n / 2), endgame: Math.round(n / 3) };
  const out = [];
  for (const { line } of games) {
    if (!Object.values(want).some((x) => x > 0)) break;
    const st = storedStates(line);
    const from = (line.opening ? line.opening.plies : 4) + 1;
    const at = st.map((s, i) => i).filter((i) => i >= from && i < st.length - 2 && want[phaseOf(st[i])] > 0);
    if (!at.length) continue;
    const i = at[h(`${line.id}#`).readUInt32BE(0) % at.length];
    want[phaseOf(st[i])]--;
    out.push({ id: `${line.id}@${i}`, prev: st[i - 1], state: st[i], y: line.result === st[i].turn ? 1 : 0 });
  }
  return out;
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const se = (a) => Math.sqrt(mean(a.map((x) => (x - mean(a)) ** 2)) / Math.max(1, a.length - 1));
const pct = (x) => `${(100 * x).toFixed(0)} %`;

/** Steepness of the curve that fits the results of the games best, for scores xs = [[score, 1 or 0], ...]. */
function fitK(xs) {
  let best = [9, 0];
  for (let k = 0.001; k < 0.2; k *= 1.02) {
    const l = mean(xs.map(([s, y]) => -Math.log(y ? analysisWinChance(s, k) : 1 - analysisWinChance(s, k))));
    if (l < best[0]) best = [l, k];
  }
  return { loss: best[0], k: best[1] };
}

function spearman(xy) {
  const rank = (v) => {
    const o = v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]);
    const r = [];
    for (let i = 0; i < o.length; ) {
      let j = i;
      while (j < o.length && o[j][0] === o[i][0]) j++;
      for (let k = i; k < j; k++) r[o[k][1]] = (i + j - 1) / 2;
      i = j;
    }
    return r;
  };
  const [a, b] = [0, 1].map((i) => rank(xy.map((p) => p[i])));
  const [ma, mb] = [mean(a), mean(b)];
  return mean(a.map((x, i) => (x - ma) * (b[i] - mb))) / Math.sqrt(mean(a.map((x) => (x - ma) ** 2)) * mean(b.map((x) => (x - mb) ** 2)));
}

function report(rows, o) {
  const ok = rows.filter((r) => !r.skipped);
  const D = o.depth;
  const L = (s) => console.log(s);
  const jump = (r, n, raw, d = D, k = ANALYSIS_LOGISTIC_K) => {
    const { p, c } = r.sc[n];
    return c ? Math.abs(analysisWinChance(used(p, d, raw), k) - (1 - analysisWinChance(used(c, d, raw), k))) : 0;
  };
  const share = (rs, f) => {
    const p = mean(rs.map((r) => +f(r)));
    return rs.length ? `${pct(p)} ± ${(196 * Math.sqrt((p * (1 - p)) / rs.length)).toFixed(0)}` : '-';
  };
  const skipped = (why) => ['opening', 'middlegame', 'endgame'].map((ph) => `${ph} ${rows.filter((r) => r.skipped === why && r.phase === ph).length}`).join(', ');
  L(`${rows.length} positions, ${ok.length} measured. Left out: King found by the search (${skipped('king')}); more than ${o.nodes} positions searched (${skipped('nodes')})`);
  const counts = (ph) => rows.filter((r) => r.phase === ph).map((r) => r.tempo).sort((a, b) => a - b);
  for (const ph of ['opening', 'middlegame', 'endgame']) L(`  tempo count, ${ph}: quartiles ${[0.25, 0.5, 0.75].map((q) => counts(ph)[Math.floor(q * counts(ph).length)]).join(' / ')}`);
  const classes = [];
  for (const ph of ['all', 'opening', 'middlegame', 'endgame'])
    for (const [cl, f] of [['tempo-rich', (r) => r.tempo >= TEMPO_RICH], ['other', (r) => r.tempo < TEMPO_RICH]])
      classes.push([ph, cl, ok.filter((r) => (ph === 'all' || r.phase === ph) && f(r))]);
  L(`\nJump of more than 15 points between parent and child at the same depth (${D}; kept table ${D - 1}), ± 95 %`);
  L('| Phase | Class | Positions | One depth | Mean of two depths | Kept table, old rule (mean) | Kept table, new rule (mean) |\n|---|---|---|---|---|---|---|');
  for (const [ph, cl, rs] of [['all', 'all', ok], ...classes])
    L(`| ${ph} | ${cl} | ${rs.length} | ${share(rs, (r) => jump(r, 'plain', true) > 0.15)} | ${share(rs, (r) => jump(r, 'plain', false) > 0.15)} | ${share(rs, (r) => jump(r, 'kept, old rule', false, D - 1) > 0.15)} | ${share(rs, (r) => jump(r, 'kept, new rule', false, D - 1) > 0.15)} |`);
  L('\nTempo count within one phase (rank correlation; a tempo effect would show as a positive number)');
  for (const ph of ['opening', 'middlegame', 'endgame']) {
    const rs = ok.filter((r) => r.phase === ph);
    const step = (r) => Math.abs(r.sc.plain.p[D] - r.sc.plain.p[D - 1]);
    const med = rs.map((r) => r.tempo).sort((a, b) => a - b)[Math.floor(rs.length / 2)];
    const [hi, lo] = [rs.filter((r) => r.tempo >= med), rs.filter((r) => r.tempo < med)];
    L(`  ${ph}: with the size of the last step ${spearman(rs.map((r) => [r.tempo, step(r)])).toFixed(2)}; jumps > 15 at one depth: count >= ${med}: ${share(hi, (r) => jump(r, 'plain', true) > 0.15)} (${hi.length}), below: ${share(lo, (r) => jump(r, 'plain', true) > 0.15)} (${lo.length})`);
  }
  const same = (n) => pct(mean(ok.map((r) => +(r.sc[n].p[D - 1] === r.sc[n].p[D - 2]))));
  const kr = (f) => (ok.reduce((a, r) => a + r.cost['kept, new rule'][f], 0) / ok.reduce((a, r) => a + r.cost['kept, old rule'][f], 0)).toFixed(2);
  L(`Kept table: the two depths averaged had the very same score in ${same('kept, old rule')} (old rule), ${same('kept, new rule')} (new rule), ${same('plain')} (fresh table) of the positions; the new rule searched x${kr('nodes')} positions in x${kr('ms')} time`);

  const ds = Array.from({ length: D - 1 }, (_, i) => i + 2);
  for (const n of ['plain', 'extend']) {
    L(`\n${n}: mean change of the score from depth d - 1 to d (side to move, points ± standard error)`);
    L(`| Phase | Class (positions without a King) | ${ds.map((d) => `to ${d}`).join(' | ')} | mean size, last step | up to odd, down to even every time |\n|---|---|${ds.map(() => '---|').join('')}---|---|`);
    for (const [ph, cl, rs] of [['all', 'all', ok], ...classes]) {
      const q = rs.map((r) => r.sc[n].p).filter((p) => p.slice(1).every((x) => Math.abs(x) <= MATE_NEAR));
      if (!q.length) continue;
      const ch = (d) => q.map((p) => p[d] - p[d - 1]);
      const alt = mean(q.map((p) => +ds.every((d) => (p[d] - p[d - 1]) * (d % 2 ? 1 : -1) > 0)));
      L(`| ${ph} | ${cl} (${q.length}) | ${ds.map((d) => `${mean(ch(d)).toFixed(0)} ± ${se(ch(d)).toFixed(0)}`).join(' | ')} | ${mean(ch(D).map(Math.abs)).toFixed(0)} | ${pct(alt)} |`);
    }
  }

  L('\nEvaluation experiments (fresh table). Each search has its own curve: today\'s k times (its best k / the best k of plain, same display), so that a search with smaller scores does not look calm only because of the curve');
  L('| Search | Display | Jumps > 15 | Jumps > 25 | Mean jump | Log-loss of the result (best k) | Positions searched | Time |\n|---|---|---|---|---|---|---|---|');
  const typical = (n, f) => Math.exp(mean(ok.map((r) => Math.log(r.cost[n][f] / r.cost.plain[f])))).toFixed(2);
  const total = (n, f) => (ok.reduce((a, r) => a + r.cost[n][f], 0) / ok.reduce((a, r) => a + r.cost.plain[f], 0)).toFixed(2);
  const ks = {};
  for (const raw of [true, false])
    for (const n of ['plain', 'lost', 'extend']) {
      const f = fitK(ok.map((r) => [used(r.sc[n].p, D, raw), r.y]));
      ks[`${n}${raw}`] = f.k;
      const k = (ANALYSIS_LOGISTIC_K * f.k) / ks[`plain${raw}`];
      L(`| ${n} | ${raw ? 'one depth' : 'mean of two'} | ${share(ok, (r) => jump(r, n, raw, D, k) > 0.15)} | ${share(ok, (r) => jump(r, n, raw, D, k) > 0.25)} | ${(100 * mean(ok.map((r) => jump(r, n, raw, D, k)))).toFixed(1)} | ${f.loss.toFixed(4)} (${f.k.toFixed(4)}) | x${typical(n, 'nodes')} typical, x${total(n, 'nodes')} in all | x${typical(n, 'ms')} typical, x${total(n, 'ms')} in all |`);
    }

  // the same positions compared one by one
  const paired = (label, f, g) => {
    const gone = ok.filter((r) => f(r) && !g(r)).length;
    const fresh = ok.filter((r) => !f(r) && g(r)).length;
    const n = gone + fresh;
    let tail = 0;
    for (let i = 0, c = 0.5 ** n; i <= Math.min(gone, fresh); c = (c * (n - i)) / (i + 1), i++) tail += c;
    L(`  ${label}: ${gone} jumps gone, ${fresh} new (sign test p = ${Math.min(1, 2 * tail).toFixed(3)})`);
  };
  L('\nPaired, jumps > 15, mean of two depths');
  paired('kept table, new rule against old rule', (r) => jump(r, 'kept, old rule', false, D - 1) > 0.15, (r) => jump(r, 'kept, new rule', false, D - 1) > 0.15);
  for (const n of ['lost', 'extend']) {
    const k = (ANALYSIS_LOGISTIC_K * ks[`${n}false`]) / ks.plainfalse;
    paired(`${n} against plain`, (r) => jump(r, 'plain', false) > 0.15, (r) => jump(r, n, false, D, k) > 0.15);
    const loss = (r, m) => {
      const c = analysisWinChance(used(r.sc[m].p, D, false), ks[`${m}false`]);
      return -Math.log(r.y ? c : 1 - c);
    };
    const diff = ok.map((r) => loss(r, n) - loss(r, 'plain'));
    L(`  ${n} against plain, log-loss of the result: ${mean(diff).toFixed(4)} ± ${(1.96 * se(diff)).toFixed(4)} (95 %; negative is better)`);
  }

  L('\nShare of positions where the last two depths differ by more than a threshold (points of chance): the "volatile" marker');
  L('| Threshold | All | Tempo-rich | Other | Opening | Middlegame | Endgame |\n|---|---|---|---|---|---|---|');
  for (const t of [0.1, 0.15, 0.2, 0.25, 0.3, 0.4]) {
    const f = (rs) => pct(mean(rs.map((r) => +(Math.abs(analysisWinChance(r.sc.plain.p[D]) - analysisWinChance(r.sc.plain.p[D - 1])) > t))));
    L(`| ${(100 * t).toFixed(0)} | ${[ok, classes[0][2], classes[1][2], ...['opening', 'middlegame', 'endgame'].map((ph) => ok.filter((r) => r.phase === ph))].map(f).join(' | ')} |`);
  }
}

if (isMainThread && process.argv[1] && process.argv[1].endsWith('analysis-tempo.mjs')) {
  const arg = (n, d) => {
    const i = process.argv.indexOf(`--${n}`);
    return i < 0 ? d : typeof d === 'number' ? Number(process.argv[i + 1]) : process.argv[i + 1];
  };
  const o = { positions: arg('positions', 240), depth: arg('depth', 5), nodes: arg('nodes', 3000000), threads: arg('threads', 4) };
  const file = arg('json', '');
  const t0 = Date.now();
  if (arg('reuse', '')) {
    report(JSON.parse(fs.readFileSync(arg('reuse', ''), 'utf8')), o); // only the tables, from an earlier --json
    process.exit(0);
  }
  const list = samplePositions(o.positions);
  const rows = new Array(list.length);
  let next = 0;
  await Promise.all(
    Array.from(
      { length: o.threads },
      () =>
        new Promise((resolve, reject) => {
          const w = new Worker(new URL(import.meta.url), { workerData: { tempo: o } });
          const give = () => (next < list.length ? w.postMessage({ i: next, pos: list[next++] }) : w.terminate().then(resolve));
          w.on('message', ({ i, r }) => {
            rows[i] = r;
            give();
          });
          w.on('error', reject);
          give();
        }),
    ),
  );
  if (file) fs.writeFileSync(file, JSON.stringify(rows));
  report(rows, o);
  console.log(`\n${Math.round((Date.now() - t0) / 1000)} s on ${o.threads} threads`);
} else if (!isMainThread && workerData && workerData.tempo) {
  parentPort.on('message', ({ i, pos }) => parentPort.postMessage({ i, r: measure(pos, workerData.tempo) }));
}
