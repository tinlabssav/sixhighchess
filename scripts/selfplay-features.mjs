// Extracts the evaluation features of every quiet position of stored Classic games into one CSV file, for the
// learning-curve and weight fits of CALIBRATION.md ("Round 7"). Not part of npm test.
//
//   node scripts/selfplay-features.mjs --out features.csv.gz <folder or .jsonl.gz file> ...
//
// Same positions as scripts/bot-fit.mjs (collectPositions): Classic games that ended with a King or by repetition,
// after the random opening, quiet positions only (isQuiet). One row per position:
//   game      the game id (run/n)
//   seed      the game's seed (the fit / held-out split is by seed)
//   pairing   bot:games pairing (strong, noisy, mixed) or '-'
//   ply       plies played before this position; plies: the game's length
//   y         result for the side to move (1 win, 0.5 draw, 0 loss)
//   h1..h5    own-topped minus opponent-topped towers of height 1..5
//   mobility, near, reserve (difference), rme, ropp (disks in hand), kopp (opponent's King moves ready)
// Files are read in parallel by worker threads (--threads, default 4).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import os from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

export const COLUMNS = ['game', 'seed', 'pairing', 'ply', 'plies', 'y', 'h1', 'h2', 'h3', 'h4', 'h5', 'mobility', 'near', 'reserve', 'rme', 'ropp', 'kopp'];

async function rowsOfFile(file) {
  const { applyMove, newGame, searchRoot } = await import('../src/engine.js');
  const { parseGameText } = await import('../src/game-record.js');
  const { evalFeatures } = await import('./bot-selfplay.mjs');
  const { isQuiet } = await import('./bot-fit.mjs');
  const out = [];
  let games = 0;
  for (const text of zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').split('\n')) {
    if (!text) continue;
    const line = JSON.parse(text);
    if (line.mode !== 'basic' || !['r', 'w', 'draw'].includes(line.result)) continue;
    games++;
    const parsed = parseGameText(line.record);
    let s = newGame(parsed.record.config);
    const moves = parsed.record.moves;
    const pairing = (line.experiment && line.experiment.pairing) || '-';
    for (let i = 0; i < moves.length; i++) {
      if (s.plies >= line.opening.plies) {
        const node = searchRoot(s);
        const f = evalFeatures(node);
        if (isQuiet(node, f)) {
          const y = line.result === 'draw' ? 0.5 : line.result === s.turn ? 1 : 0;
          out.push([line.id, line.seed, pairing, s.plies, moves.length, y, ...f.towers.slice(1), f.mobility, f.near, f.reserve, f.reserveMe, f.reserveOpp, f.kingsOpp].join(','));
        }
      }
      s = applyMove(s, moves[i]);
    }
  }
  return { rows: out, games };
}

if (!isMainThread) {
  rowsOfFile(workerData.file).then((r) => parentPort.postMessage(r));
} else if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const argv = process.argv.slice(2);
  const outAt = argv.indexOf('--out');
  const out = argv[outAt + 1];
  const thAt = argv.indexOf('--threads');
  const threads = thAt >= 0 ? Number(argv[thAt + 1]) : Math.min(4, os.cpus().length);
  const inputs = argv.filter((a, i) => !a.startsWith('--') && i !== outAt + 1 && i !== thAt + 1);
  const files = inputs.flatMap((p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).filter((f) => f.endsWith('.jsonl.gz')).sort().map((f) => path.join(p, f)) : [p]));
  const gz = zlib.createGzip();
  const sink = fs.createWriteStream(out);
  gz.pipe(sink);
  gz.write(COLUMNS.join(',') + '\n');
  let next = 0;
  let games = 0;
  let rows = 0;
  const t0 = Date.now();
  await new Promise((resolve) => {
    let running = 0;
    const launch = () => {
      if (next >= files.length) {
        if (running === 0) resolve();
        return;
      }
      const file = files[next++];
      running++;
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { file } });
      w.once('message', (r) => {
        w.terminate();
        for (const row of r.rows) gz.write(row + '\n');
        games += r.games;
        rows += r.rows.length;
        console.log(`${path.basename(file)}: ${r.games} games, ${r.rows.length} positions (${Math.round((Date.now() - t0) / 1000)} s)`);
        running--;
        launch();
      });
    };
    for (let i = 0; i < threads; i++) launch();
  });
  await new Promise((resolve) => {
    sink.on('finish', resolve);
    gz.end();
  });
  console.log(`${games} games, ${rows} quiet positions from ${files.length} files`);
}
