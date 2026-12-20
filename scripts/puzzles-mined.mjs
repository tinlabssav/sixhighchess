// Readers of the puzzle miner's per-shard output (scripts/puzzles-mine-shards.mjs), shared with the build
// (scripts/puzzles-build.mjs). A separate module, so that the build does not import the miner.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/** The complete lines of a file of appended gzip members (a cut-off last member is skipped). */
export function readMembers(file) {
  if (!fs.existsSync(file)) return [];
  const buf = fs.readFileSync(file);
  let text;
  try {
    text = zlib.gunzipSync(buf).toString('utf8');
  } catch {
    text = zlib.gunzipSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('utf8');
  }
  const lines = text.split('\n');
  lines.pop(); // the part after the last newline: empty, or a cut-off line
  const out = [];
  for (const l of lines) {
    try {
      out.push(JSON.parse(l));
    } catch {
      break; // a damaged member: stop at the last good line
    }
  }
  // only games whose done line was read count; candidates after the last done line belong to an unfinished batch
  let lastDone = -1;
  for (let i = 0; i < out.length; i++) if (out[i].game) lastDone = i;
  return out.slice(0, lastDone + 1);
}

/** Every mined shard file under `out`: [{folder, shard, file}]. */
export function minedFiles(out) {
  const res = [];
  if (!fs.existsSync(out)) return res;
  for (const folder of fs.readdirSync(out).sort()) {
    const dir = path.join(out, folder);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).sort()) {
      if (f.endsWith('.mined.jsonl.gz')) res.push({ folder, shard: f.slice(0, -'.mined.jsonl.gz'.length), file: path.join(dir, f) });
    }
  }
  return res;
}

/** All candidates and the funnel counts of a mining output folder. */
export function readMined(out) {
  const candidates = [];
  const funnel = {};
  const seenGames = new Set();
  for (const { folder, file } of minedFiles(out)) {
    const f = (funnel[folder] = funnel[folder] || { games: 0, candidates: 0, win: 0, defend: 0 });
    const pending = [];
    for (const l of readMembers(file)) {
      if (l.game) {
        if (seenGames.has(l.game)) {
          pending.length = 0; // a game mined twice (a batch written, then the run restarted before noting it): once
          continue;
        }
        seenGames.add(l.game);
        f.games++;
        for (const [k, v] of Object.entries(l.stats)) f[k] = (f[k] || 0) + v;
        for (const c of pending) {
          candidates.push(c);
          f.candidates++;
        }
        pending.length = 0;
      } else pending.push(l);
    }
  }
  return { candidates, funnel };
}

