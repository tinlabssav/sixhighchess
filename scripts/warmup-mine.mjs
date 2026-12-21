// Beginner puzzles (PUZZLES.md, "Beginner puzzles"; formerly the Puzzle Rush warm-ups): mines easy "King in one"
// positions from stored Classic self-play games and writes puzzles/beginner.json, a file of its own (never part of
// puzzles/classic.json, the daily schedule or the puzzle statistics). The rule for "obvious" is src/warmup.js
// (WARMUP_RULES); the order within the band is warmupRank (most obvious first). Not part of npm test.
//
//   git fetch origin data/selfplay-cloud-1 && mkdir -p /tmp/sp && git archive FETCH_HEAD data/selfplay-cloud-1 | tar -x -C /tmp/sp
//   node scripts/warmup-mine.mjs --dirs /tmp/sp/data/selfplay-cloud-1 --target 240 --share 0.1
//
// Writes the report (funnel, counts by side, area, pattern) to docs/puzzles/warmup-build.json too.
//
//   node scripts/warmup-mine.mjs --rerank
// rewrites puzzles/beginner.json in place without mining: the same positions, the format of today (band, rank, anyWin)
// and the order by warmupRank. Ids never change.
// Options: --dirs a,b (folders of stored games, DATA.md), --target N (positions to keep, default 240), --window W (the
// last W positions of each game are looked at, default 30), --share S (at most this share of the pool with the same
// pattern, default 0.1), --games G (stop after G games), --stats (report only, write nothing), --out FILE.
// Deterministic: the same games give the same file.
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { readStore, storedStates, engineVersion, ROOT } from './game-store.mjs';
import { parseGameText } from '../src/game-record.js';
import { puzzleId, puzzleState } from '../src/puzzles.js';
import { warmupObvious, warmupMirrorKey, warmupPattern, warmupArea, warmupRank, WARMUP_RULES, WARMUP_FILE_VERSION, WARMUP_BAND } from '../src/warmup.js';

const DEFAULT_OUT = path.join(ROOT, 'puzzles', 'beginner.json');

function args(argv) {
  const o = { dirs: [], target: 240, window: 30, share: 0.1, games: Infinity, stats: false, rerank: false, out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dirs') o.dirs = argv[++i].split(',').filter(Boolean);
    else if (a === '--target') o.target = Number(argv[++i]);
    else if (a === '--window') o.window = Number(argv[++i]);
    else if (a === '--share') o.share = Number(argv[++i]);
    else if (a === '--games') o.games = Number(argv[++i]);
    else if (a === '--stats') o.stats = true;
    else if (a === '--rerank') o.rerank = true;
    else if (a === '--out') o.out = argv[++i];
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

/** A small stable hash (for a deterministic order that does not follow the source order). */
function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** The warm-up candidates of one stored game (Classic only): every position of its last `window` that passes the rule. */
export function warmupCandidates(line, { window = 30 } = {}) {
  const stats = { positions: 0, none: 0, towers: 0, trap: 0, hidden: 0, ok: 0 };
  const out = [];
  if (line.mode !== 'basic') return { candidates: out, stats };
  const { record } = parseGameText(line.record);
  const c = record.config;
  if (c.size !== 5) return { candidates: out, stats };
  const states = storedStates(line);
  const last = states.length - 1;
  for (let i = Math.max(0, last - window); i <= last; i++) {
    const s = states[i];
    if (s.result) continue;
    stats.positions++;
    const r = warmupObvious(s);
    if (!r.ok) {
      stats[r.why]++;
      continue;
    }
    stats.ok++;
    const moves = record.moves.slice(0, i);
    const config = { size: c.size, firstPlayer: c.firstPlayer, drawOnThreefold: c.drawOnThreefold };
    out.push({
      id: puzzleId(config, moves),
      type: 'win',
      n: 1,
      band: WARMUP_BAND,
      anyWin: true,
      side: s.turn,
      line: [r.move],
      wins: r.wins.length,
      pattern: warmupPattern(s, r.move),
      area: warmupArea(/([a-f]\d)#?$/.exec(r.move)[1], c.size),
      towers: s.cells.filter((x) => x !== '').length,
      config,
      moves: moves.join(' '),
      source: `${line.id}@${i}`,
      key: warmupMirrorKey(s),
    });
  }
  return { candidates: out, stats };
}

/**
 * Chooses the pool: at most one position per game (the one nearest the end), mirror duplicates removed, then the
 * candidates in groups (side to move x pattern) taken in turn, so both colours, every height, direction and area
 * come up; at most `share` of the pool with the same pattern.
 */
export function warmupChoose(candidates, { target = 240, share = 0.1 } = {}) {
  const perGame = new Map();
  for (const c of candidates) {
    const game = c.source.split('@')[0];
    const ply = Number(c.source.split('@')[1]);
    const had = perGame.get(game);
    if (!had || ply > Number(had.source.split('@')[1])) perGame.set(game, c);
  }
  const seenKey = new Set();
  const unique = [];
  for (const c of [...perGame.values()].sort((a, b) => hash(a.id) - hash(b.id) || (a.id < b.id ? -1 : 1))) {
    if (seenKey.has(c.key)) continue;
    seenKey.add(c.key);
    unique.push(c);
  }
  const cap = Math.max(1, Math.floor(target * share));
  const groups = new Map();
  for (const c of unique) {
    const g = `${c.side}|${c.pattern}`;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(c);
  }
  const lists = [...groups.keys()].sort().map((g) => groups.get(g));
  const perPattern = new Map();
  const chosen = [];
  for (let k = 0; chosen.length < target && lists.some((l) => k < l.length); k++) {
    for (const l of lists) {
      if (chosen.length >= target || k >= l.length) continue;
      const c = l[k];
      const n = perPattern.get(c.pattern) || 0;
      if (n >= cap) continue;
      perPattern.set(c.pattern, n + 1);
      chosen.push(c);
    }
  }
  return { chosen: chosen.sort((a, b) => (a.id < b.id ? -1 : 1)), unique: unique.length, cap };
}

/** The stored form of the band: the format of today, ordered by warmupRank (rank 0 first). */
export function warmupFile(puzzles, { built, share }) {
  const clean = puzzles.map(({ id, type, n, side, line, wins, pattern, config, moves, source, engine }) => ({
    id, type, n, band: WARMUP_BAND, rank: 0, anyWin: true, side, line, wins, pattern, config, moves, source, engine,
  }));
  const ranked = warmupRank(clean, puzzleState);
  return { v: WARMUP_FILE_VERSION, kind: 'beginner', built, rule: WARMUP_RULES, share, count: ranked.length, puzzles: ranked };
}

function writeFile(file, out) {
  const text = JSON.stringify(file).replace('"puzzles":[{', '"puzzles":[\n{').replace(/\},\{"id"/g, '},\n{"id"').replace(/\]\}$/, '\n]}') + '\n';
  fs.writeFileSync(out, text);
  return text;
}

function main() {
  const o = args(process.argv.slice(2));
  if (o.rerank) {
    const old = JSON.parse(fs.readFileSync(o.out, 'utf8'));
    const text = writeFile(warmupFile(old.puzzles, { built: old.built, share: old.share }), o.out);
    console.log(`${o.out} rewritten (${old.puzzles.length} positions, ${(text.length / 1024).toFixed(1)} KB)`);
    return;
  }
  if (!o.dirs.length) throw new Error('--dirs is required (folders of stored games)');
  const files = o.dirs.flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith('.jsonl.gz')).sort().map((f) => path.join(d, f)));
  const total = { games: 0, positions: 0, none: 0, towers: 0, trap: 0, hidden: 0, ok: 0 };
  const candidates = [];
  const t0 = Date.now();
  outer: for (const f of files) {
    for (const line of readStore(f)) {
      if (total.games >= o.games) break outer;
      total.games++;
      const r = warmupCandidates(line, { window: o.window });
      for (const k of Object.keys(r.stats)) total[k] += r.stats[k];
      candidates.push(...r.candidates);
    }
  }
  const { chosen, unique, cap } = warmupChoose(candidates, { target: o.target, share: o.share });
  const count = (key) => chosen.reduce((m, c) => ((m[c[key]] = (m[c[key]] || 0) + 1), m), {});
  const report = {
    rule: WARMUP_RULES,
    games: total.games,
    positions: total.positions,
    rejected: { noKingInOne: total.none, tooManyTowers: total.towers, trap: total.trap, noShortWholeTowerMove: total.hidden },
    candidates: total.ok,
    gamesWithCandidate: new Set(candidates.map((c) => c.source.split('@')[0])).size,
    afterMirrorAndPerGame: unique,
    patternCap: cap,
    chosen: chosen.length,
    bySide: count('side'),
    byArea: count('area'),
    byPattern: count('pattern'),
    byWins: count('wins'),
    byTowers: count('towers'),
    seconds: Math.round((Date.now() - t0) / 1000),
  };
  console.log(JSON.stringify(report, null, 2));
  if (o.stats) return;
  if (chosen.length < o.target) console.log(`only ${chosen.length} positions pass (target ${o.target})`);
  const puzzles = chosen.map(({ key, area, towers, ...p }) => ({ ...p, engine: engineVersion().slice(0, 12) }));
  const file = warmupFile(puzzles, { built: new Date().toISOString().slice(0, 10), share: o.share });
  const text = writeFile(file, o.out);
  fs.writeFileSync(path.join(ROOT, 'docs', 'puzzles', 'warmup-build.json'), JSON.stringify({ ...report, seconds: undefined, dirs: o.dirs.map((d) => path.basename(d)), target: o.target, share: o.share }, null, 2) + '\n');
  console.log(`${o.out} written (${puzzles.length} positions, ${(text.length / 1024).toFixed(1)} KB)`);
}

if (isMain(import.meta.url)) main();
