// Consistency check of the game review (ANALYSIS.md, "Game review", "Consistency check"): the review's classifier on
// self-play games, compared with the rates of the threshold study ("Game review thresholds"). Not part of npm test.
//
//   node scripts/analysis-review-check.mjs --scores scores-depth5-heldout4000.jsonl.gz --games 200 [--threads 4]
//        [--out result.json] <folders or .jsonl.gz files of the self-play runs>
//
// Games: the first --games held-out games in the study's order (scripts/analysis-review-data.mjs: seed divisible by 5,
// ended with a King or by repetition, SHA-256 of the seed), of the equal-strength pairings the study used (strong and
// noisy; the mixed games are left out there too). Moves counted as in the study: after the random opening, not the
// move that ends the game. Three ways, to tell the causes of a difference apart:
//   A  the study's own rule on its stored scores (depth 5, proofs within 3 moves): independent percentage labels,
//      proven events counted apart. Should give the study's numbers for these games.
//   B  the review's classifier (src/analysis-review.js) on the same stored scores: proven marks first, the
//      already-lost rule, no labels for moves that keep a proven win; no top lines (the stored data has none).
//   C  the review itself (AnalysisReviewJob, exactly as the page runs it: a fresh table kept from position to
//      position, three lines, the solver within 3 moves): what a player sees.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import os from 'node:os';
import crypto from 'node:crypto';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const other = (c) => (c === 'r' ? 'w' : 'r');

async function reviewGame(line) {
  const { storedStates } = await import('./game-store.mjs');
  const { AnalysisReviewJob } = await import('../src/analysis-review.js');
  const states = storedStates(line);
  const job = new AnalysisReviewJob(states, {});
  const t0 = performance.now();
  while (!job.done) job.run(() => performance.now(), 1000);
  return { seed: line.seed, positions: job.results, ms: performance.now() - t0, moves: states.slice(1).map((s) => ({ notation: s.last.notation, player: s.last.player })) };
}

if (!isMainThread) {
  parentPort.on('message', async (msg) => parentPort.postMessage(await reviewGame(msg)));
} else if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { analysisClassifyReview } = await import('../src/analysis-review.js');
  const { analysisWinChance } = await import('../src/analysis-engine.js');
  const { ANALYSIS_REVIEW } = await import('../src/analysis-review-constants.js');
  const argv = process.argv.slice(2);
  const named = {};
  const inputs = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) named[argv[i].slice(2)] = argv[++i];
    else inputs.push(argv[i]);
  }
  const want = Number(named.games || 200);
  const readLines = (f) => zlib.gunzipSync(fs.readFileSync(f)).toString('utf8').split('\n').filter(Boolean).map((t) => JSON.parse(t));
  // the study's scores, in its order; equal-strength pairings only
  const scored = readLines(named.scores).filter((g) => g.pairing === 'strong' || g.pairing === 'noisy').slice(0, want);
  const seeds = new Set(scored.map((g) => g.seed));
  const files = inputs.flatMap((p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).filter((f) => f.endsWith('.jsonl.gz')).sort().map((f) => path.join(p, f)) : [p]));
  const games = new Map();
  for (const f of files) for (const g of readLines(f)) if (seeds.has(g.seed) && g.mode === 'basic') games.set(g.seed, g);
  const missing = scored.filter((g) => !games.has(g.seed)).length;
  if (missing) throw new Error(`${missing} games of the scores file not found in the self-play files`);

  // C: the review itself, in worker threads
  const threads = Number(named.threads || Math.min(4, os.cpus().length));
  const queue = scored.map((g) => games.get(g.seed));
  const reviewed = new Map();
  const t0 = Date.now();
  await new Promise((resolve) => {
    let alive = threads;
    let next = 0;
    for (let k = 0; k < threads; k++) {
      const w = new Worker(fileURLToPath(import.meta.url));
      const feed = () => {
        if (next < queue.length) w.postMessage(queue[next++]);
        else {
          w.terminate();
          if (--alive === 0) resolve();
        }
      };
      w.on('message', (r) => {
        reviewed.set(r.seed, r);
        if (reviewed.size % 25 === 0) console.log(`${reviewed.size}/${queue.length} games reviewed (${Math.round((Date.now() - t0) / 1000)} s)`);
        feed();
      });
      feed();
    }
  });

  // the stored study scores as review records
  const fromStored = (g, plies) => {
    const out = new Array(plies + 1).fill(null);
    for (const p of g.pos) {
      let proof = null;
      let provedNone = 0;
      if (p.p[0] === 'W') proof = { kind: 'win', n: Number(p.p.slice(1)), side: p.t, line: [] };
      else if (p.p[0] === 'L') proof = { kind: 'loss', n: Number(p.p.slice(1)), side: other(p.t), line: [] };
      if (proof) provedNone = proof.n - 1;
      else if (p.p === '-') provedNone = ANALYSIS_REVIEW.proofMaxN;
      out[p.i] = { turn: p.t, terminal: null, score: p.s, depth: 5, lines: [], proof, provedNone, noMoves: false };
    }
    return out;
  };
  const th = ANALYSIS_REVIEW.thresholds;
  const label = (d) => (d >= th.blunder ? 'blunder' : d >= th.mistake ? 'mistake' : d >= th.inaccuracy ? 'inaccuracy' : null);
  const zero = () => ({ games: 0, moves: 0, inaccuracy: 0, mistake: 0, blunder: 0, allowed: 0, missed: 0, ms: 0, plies: 0 });
  const tally = { A: {}, B: {}, C: {} };
  const add = (way, pairing, kind) => {
    for (const k of [pairing, 'all']) {
      tally[way][k] = tally[way][k] || zero();
      if (kind) tally[way][k][kind]++;
    }
  };
  const count = (way, pairing, f) => {
    for (const k of [pairing, 'all']) {
      tally[way][k] = tally[way][k] || zero();
      f(tally[way][k]);
    }
  };
  const differences = [];
  for (const g of scored) {
    const r = reviewed.get(g.seed);
    const plies = r.moves.length;
    const counted = (i) => i >= g.opening && i + 1 < plies; // after the random opening, not the move that ends the game
    const stored = fromStored(g, plies);
    // A: the study's rule
    for (let i = g.opening; i + 1 < plies; i++) {
      const a = stored[i];
      const b = stored[i + 1];
      if (!a || !b) continue;
      const drop = 100 * (analysisWinChance(a.score) - (1 - analysisWinChance(b.score)));
      add('A', g.pairing, label(drop));
      if (b.proof && b.proof.kind === 'win' && !(a.proof && a.proof.kind === 'loss')) add('A', g.pairing, 'allowed');
      if (a.proof && a.proof.kind === 'win' && !(b.proof && b.proof.kind === 'loss')) add('A', g.pairing, 'missed');
    }
    // B: the review's classifier on the stored scores; C: the review
    const B = analysisClassifyReview(stored.map((p, i) => p || { turn: i % 2 ? 'w' : 'r', terminal: null, score: null, lines: [], proof: null, provedNone: 0 }), r.moves).marks;
    const C = analysisClassifyReview(r.positions, r.moves).marks;
    for (let i = 0; i < plies; i++) {
      if (!counted(i)) continue;
      add('B', g.pairing, B[i].kind);
      add('C', g.pairing, C[i].kind);
      if ((B[i].kind || null) !== (C[i].kind || null)) {
        const j = r.positions[i].lines.findIndex((l) => l.move === r.moves[i].notation);
        const why = C[i].kind === null && B[i].kind && j >= 0 ? (j === 0 ? 'best move' : 'close top line') : 'scores';
        differences.push({ seed: g.seed, pairing: g.pairing, ply: i + 1, stored: B[i].kind, review: C[i].kind, why, dropStored: B[i].drop, dropReview: C[i].drop });
      }
    }
    for (const way of ['A', 'B', 'C']) {
      count(way, g.pairing, (t) => {
        t.games++;
        t.moves += Math.max(0, plies - 1 - g.opening);
      });
    }
    count('C', g.pairing, (t) => {
      t.ms += r.ms;
      t.plies += plies + 1;
    });
  }
  const summary = {};
  for (const way of ['A', 'B', 'C']) {
    summary[way] = {};
    for (const [k, t] of Object.entries(tally[way])) {
      const labels = t.inaccuracy + t.mistake + t.blunder;
      summary[way][k] = {
        games: t.games,
        moves: t.moves,
        perGame: { inaccuracy: t.inaccuracy / t.games, mistake: t.mistake / t.games, blunder: t.blunder / t.games, labels: labels / t.games, allowed: t.allowed / t.games, missed: t.missed / t.games, marked: (labels + t.allowed + t.missed) / t.games },
        per100: { inaccuracy: (100 * t.inaccuracy) / t.moves, mistake: (100 * t.mistake) / t.moves, blunder: (100 * t.blunder) / t.moves, allowed: (100 * t.allowed) / t.moves, missed: (100 * t.missed) / t.moves },
        ...(way === 'C' ? { msPerGame: t.ms / t.games, msPerPosition: t.ms / t.plies } : {}),
      };
    }
  }
  const whyCount = differences.reduce((o, d) => ((o[`${d.pairing} ${d.why}`] = (o[`${d.pairing} ${d.why}`] || 0) + 1), o), {});
  const out = { games: scored.length, seconds: Math.round((Date.now() - t0) / 1000), threads, summary, differences: { count: differences.length, why: whyCount, first: differences.slice(0, 40) } };
  if (named.out) fs.writeFileSync(named.out, JSON.stringify(out, null, 1));
  const f = (x) => x.toFixed(2);
  for (const way of ['A', 'B', 'C']) {
    for (const k of ['all', 'strong', 'noisy']) {
      const s = summary[way][k];
      if (!s) continue;
      const p = s.perGame;
      console.log(`${way} ${k.padEnd(6)} games ${s.games} moves ${s.moves}: per game ?! ${f(p.inaccuracy)} ? ${f(p.mistake)} ?? ${f(p.blunder)} = ${f(p.labels)} labels; allowed ${f(p.allowed)} missed ${f(p.missed)}; marked moves ${f(p.marked)}${s.msPerGame ? `; ${Math.round(s.msPerGame)} ms per game, ${Math.round(s.msPerPosition)} ms per position` : ''}`);
    }
  }
  console.log(`B vs C: ${differences.length} moves marked differently`, whyCount);
}
