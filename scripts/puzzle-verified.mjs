// The record of which served puzzles were checked by the current rules: puzzles/verified.json (PUZZLES.md, "Audit").
// Written by npm run puzzles:audit -- --apply (and by puzzles:build for new puzzles once they are audited); read by npm
// run puzzles:verify, which fails when a served puzzle is missing, was changed since, or was checked by older rules.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './game-store.mjs';
import { SOLVER_VERSION } from '../src/solver.js';
import { PUZZLE_MAX_K, PUZZLE_MAX_N } from '../src/puzzles.js';
import { DEFEND_RULES_VERSION, DEFEND_PROOF_KINGS, DEFEND_EVAL_DEPTH, WIN_CAP_DEFEND } from './puzzle-defend-rules.mjs';

export const VERIFIED_FILE = path.join(ROOT, 'puzzles', 'verified.json');
/** Version of the audit's own checks (scripts/puzzles-verify.mjs, puzzle-judge.mjs, puzzle-reference.mjs). Raise it when a check changes. */
export const AUDIT_VERSION = 1;

/** The rules in one line: every number a verdict depends on. Results of other rules do not count. */
export const auditRules = () =>
  `audit ${AUDIT_VERSION}, solver ${SOLVER_VERSION}, N ${PUZZLE_MAX_N}, K ${PUZZLE_MAX_K}, defend ${DEFEND_RULES_VERSION}: King ${DEFEND_PROOF_KINGS}, cap ${WIN_CAP_DEFEND} at depth ${DEFEND_EVAL_DEPTH}`;

/** 10 hex digits over everything about a puzzle that a check looks at (its place in the band is not). */
export function puzzleHash(p) {
  const { id, type, side, n, m, line, band, anyWin, config, moves, source, mSteps } = p;
  return crypto.createHash('sha256').update(JSON.stringify([id, type, side, n, m, line, band, anyWin, config, moves, source, ...(mSteps ? [mSteps] : [])])).digest('hex').slice(0, 10);
}

/** The file's text: one puzzle per line. */
export function verifiedText(puzzles, date) {
  const rows = puzzles.map((p) => `  ${JSON.stringify(p.id)}: ${JSON.stringify(puzzleHash(p))}`).sort();
  return `{\n "about": "Served puzzles that passed the full audit: id -> hash of the puzzle data. Written by npm run puzzles:audit -- --apply; see PUZZLES.md, Audit.",\n "date": ${JSON.stringify(date)},\n "rules": ${JSON.stringify(auditRules())},\n "passed": {\n${rows.join(',\n')}\n }\n}\n`;
}

export const readVerified = () => (fs.existsSync(VERIFIED_FILE) ? JSON.parse(fs.readFileSync(VERIFIED_FILE, 'utf8')) : null);

/** The served puzzles that the record does not cover: [{id, why}]. */
export function unverified(puzzles, record) {
  if (!record) return [{ id: 'verified.json', why: 'the audit record puzzles/verified.json is missing' }];
  if (record.rules !== auditRules()) return [{ id: 'verified.json', why: `the audit record is of other rules (${record.rules}); now ${auditRules()}: run npm run puzzles:audit` }];
  const out = [];
  for (const p of puzzles) {
    const h = record.passed[p.id];
    if (!h) out.push({ id: p.id, why: 'served, but not in the audit record (puzzles/verified.json)' });
    else if (h !== puzzleHash(p)) out.push({ id: p.id, why: 'changed since the audit (puzzles/verified.json)' });
  }
  return out;
}
