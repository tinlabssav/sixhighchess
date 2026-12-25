// Withdrawing puzzles (PUZZLES.md, "Withdrawing a puzzle"): the id stays known for ever, the puzzle is no longer served.
//
//   node scripts/puzzles-withdraw.mjs --ids <id>,<id> --reason "why"       (by hand, for a fault a player reports)
//
// Then: npm run daily:schedule -- --replace-withdrawn, node build.mjs, npm test, npm run puzzles:verify, commit.
// Used by scripts/puzzles-audit.mjs --apply and scripts/puzzles-defend-curate.mjs --apply too.
import fs from 'node:fs';
import { isMain } from './is-main.mjs';
import { PUZZLE_FILE, BLOCKLIST_FILE, blocklistText } from './puzzles-build.mjs';
import { VERIFIED_FILE, readVerified } from './puzzle-verified.mjs';
import { BEGINNER_FILE } from './puzzles-verify.mjs';

/** The text of puzzles/classic.json: one puzzle per line. */
export function classicText(file) {
  const { v, solver, mode, built, count, puzzles, ...rest } = file;
  return JSON.stringify({ v, solver, mode, built, count, ...rest, puzzles }, null, 0).replace(/\},\{"id"/g, '},\n{"id"') + '\n';
}

/** The text of puzzles/beginner.json (as scripts/warmup-mine.mjs writes it). */
export const beginnerText = (file) => JSON.stringify(file).replace('"puzzles":[{', '"puzzles":[\n{').replace(/\},\{"id"/g, '},\n{"id"').replace(/\]\}$/, '\n]}') + '\n';

const closeRanks = (puzzles) => {
  for (const band of new Set(puzzles.map((p) => p.band))) puzzles.filter((p) => p.band === band).sort((a, b) => a.rank - b.rank).forEach((p, i) => (p.rank = i));
};

/**
 * Takes puzzles out of the served files and puts them on the blocklist: `ids`, `reasons` (id -> why), `withdrawn` (id ->
 * the UTC day) and the whole puzzle (`defendRemoved` for a defence, `removed` for others), so nothing is lost. The order
 * within a band stays, the ranks close up. `failed`: Map of id -> reason. Writes the files; returns the puzzles left.
 */
export function withdrawPuzzles(failed, { classicFile, beginnerFile, blockFile, day }) {
  blockFile.reasons ||= {};
  blockFile.withdrawn ||= {};
  blockFile.removed ||= [];
  blockFile.defendRemoved ||= [];
  for (const file of [classicFile, beginnerFile]) {
    const out = file.puzzles.filter((p) => failed.has(p.id));
    if (!out.length) continue;
    for (const p of out) {
      if (!blockFile.ids.includes(p.id)) blockFile.ids.push(p.id);
      blockFile.reasons[p.id] = failed.get(p.id);
      blockFile.withdrawn[p.id] = day;
      (p.type === 'defend' ? blockFile.defendRemoved : blockFile.removed).push(p);
    }
    file.puzzles = file.puzzles.filter((p) => !failed.has(p.id));
    file.count = file.puzzles.length;
    closeRanks(file.puzzles);
    if (file === classicFile) fs.writeFileSync(PUZZLE_FILE, classicText(file));
    else fs.writeFileSync(BEGINNER_FILE, beginnerText(file));
  }
  fs.writeFileSync(BLOCKLIST_FILE, blocklistText(blockFile));
  return classicFile.puzzles.concat(beginnerFile.puzzles);
}

if (isMain(import.meta.url)) {
  const arg = (name) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : null;
  };
  const ids = (arg('ids') || '').split(',').filter(Boolean);
  const reason = arg('reason');
  if (!ids.length || !reason) throw new Error('usage: --ids <id>,<id> --reason "why"');
  const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const classicFile = readJson(PUZZLE_FILE);
  const beginnerFile = readJson(BEGINNER_FILE);
  const known = new Set(classicFile.puzzles.concat(beginnerFile.puzzles).map((p) => p.id));
  for (const id of ids) if (!known.has(id)) throw new Error(`${id} is not a served puzzle`);
  withdrawPuzzles(new Map(ids.map((id) => [id, reason])), { classicFile, beginnerFile, blockFile: readJson(BLOCKLIST_FILE), day: new Date().toISOString().slice(0, 10) });
  const record = readVerified();
  if (record) {
    const text = fs.readFileSync(VERIFIED_FILE, 'utf8').split('\n').filter((l) => !ids.some((id) => l.startsWith(`  "${id}"`))).join('\n').replace(/,\n \}/, '\n }');
    fs.writeFileSync(VERIFIED_FILE, text);
  }
  console.log(`${ids.length} withdrawn; next: npm run daily:schedule -- --replace-withdrawn, node build.mjs, npm test, npm run puzzles:verify`);
}
