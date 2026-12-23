// Fair-play guard of the analysis board (ANALYSIS.md), in the page code: the analysis board and its engine can only be
// reached through the Analyze buttons, and those exist only when analysisAllowed says so (tested in
// analysis-tree.test.js). A static check of src/ui.js, so a later change cannot add a way round the guard unnoticed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');

/** The body of a top-level function of ui.js. */
function body(name) {
  const start = ui.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, `function ${name} exists`);
  const end = ui.indexOf('\n}\n', start);
  return ui.slice(start, end);
}

test('the analysis board opens only from Load game, Analyze and "Analyze this position"', () => {
  const calls = [...ui.matchAll(/openAnalysis\(/g)].length;
  assert.equal(calls, 4, 'the definition and three callers');
  assert.match(body('loadGameText'), /openAnalysis\(res\.record, \{ source: 'imported', at: 0 \}\)/);
  assert.match(body('analyzeCurrent'), /^\nfunction analyzeCurrent\(\) \{\n  if \(!canAnalyze\(\)\) return;/);
  assert.match(body('analyzeCurrent'), /analyzePuzzle\(\)/);
  assert.equal([...ui.matchAll(/analyzePuzzle\(\)/g)].length, 2, 'analyzePuzzle is called only from analyzeCurrent (after its guard)');
  assert.match(ui, /const canAnalyze = \(\) => !analysisView && analysisAllowed\(analysisContext\(\)\);/);
});

test('every Analyze button is drawn only when canAnalyze() allows it', () => {
  assert.match(body('analyzeButton'), /^\nfunction analyzeButton\(where\) \{\n  if \(!canAnalyze\(\)\) return '';/);
  const ids = [...ui.matchAll(/id="(bn|btn)-analyze"/g)];
  assert.equal(ids.length, 2, 'both Analyze button ids are made in analyzeButton only');
  for (const m of ids) assert.ok(body('analyzeButton').includes(m[0]));
  // the puzzle screen's "Analyze this position" buttons sit in a canAnalyze() condition
  const pz = [...ui.matchAll(/data-pz="analyze"/g)];
  assert.equal(pz.length, 2);
  for (const m of pz) {
    const before = ui.slice(Math.max(0, m.index - 120), m.index);
    assert.match(before, /canAnalyze\(\)/, 'guarded');
  }
});

test('the analysis context: a live online game, a game in progress and an unsolved puzzle are reported as such', () => {
  const ctx = body('analysisContext');
  assert.match(ctx, /kind: 'online', over: Boolean\(session\.finalState && session\.finalState\.result\)/);
  assert.match(ctx, /kind: vsBot\(\) \? 'computer' : 'local', over: Boolean\(session\.finalState && session\.finalState\.result\)/);
  assert.match(ctx, /kind: 'puzzle', phase: session\.revealMore \? 'play' : session\.phase/);
});

test('the engine runs only on the analysis board, and a running online game cannot be exported', () => {
  assert.match(body('analysisEngineBlock'), /^\nfunction analysisEngineBlock\(\) \{\n  if \(!analysisView\) return 'none';/);
  const posts = [...ui.matchAll(/type: 'analyse'/g)];
  assert.equal(posts.length, 1);
  assert.ok(body('analysisEngineSync').includes("type: 'analyse'"), 'posted only by analysisEngineSync');
  assert.match(body('analysisEngineSync'), /const want = !block &&/);
  assert.match(ui, /const canExport = \(\) => Boolean\(session && session\.state && \(!online \|\| session\.finalState\.result\) && !analysisFromPuzzle\(\) && !gameFromPuzzle\(\)\);/);
  // the analysis board opened from a puzzle never exports (the puzzle's game is not shared this way)
  assert.match(ui, /const analysisFromPuzzle = \(\) => Boolean\(analysisView && analysisView\.source === 'puzzle'\);/);
  assert.match(body('renderEngine'), /if \(!analysisView\) \{\n    panel\.hidden = true;/);
});

test('the game review runs only on the analysis board, for Classic, never from a puzzle', () => {
  // analysisReviewAllowed is "no reason against it"; the reasons are in analysisReviewBlock, checked first to last
  assert.match(body('analysisReviewAllowed'), /^\nfunction analysisReviewAllowed\(\) \{\n  return analysisReviewBlock\(\) === null;$/);
  const block = body('analysisReviewBlock');
  for (const part of ["if (!analysisView || !session || !session.tree) return 'none';", "if (analysisFromPuzzle()) return 'rv.na.puzzle';", "if (session.config.mode !== 'basic') return 'rv.na.classic';"])
    assert.ok(block.includes(part), `analysisReviewBlock checks ${part}`);
  // the result card's Review game goes through the same start (and only for a finished game that Analyze may open)
  assert.match(body('reviewCurrent'), /if \(!canReviewCurrent\(\)\) return;\n  analyzeCurrent\(\);\n  if \(analysisView\) analysisReviewStart\(\);/);
  assert.match(ui, /const canReviewCurrent = \(\) =>\n  canAnalyze\(\) && !puzzleView && session\.config\.mode === 'basic'/);
  assert.match(body('analysisReviewStart'), /^\nfunction analysisReviewStart\(\) \{\n  if \(!analysisReviewAllowed\(\)/);
  assert.equal([...ui.matchAll(/type: 'review',/g)].length, 1, 'the review is sent to the worker only from analysisReviewStart');
  assert.ok(body('analysisReviewStart').includes("type: 'review',"));
  assert.match(body('renderReview'), /if \(!analysisView \|\| !session \|\| !session\.tree\) \{\n    analysisReviewSheet = false;\n    panel\.hidden = true;/);
  // where the board cannot be reviewed, the panel and the strip show the reason and a disabled button, never a review
  assert.match(body('renderReview'), /const r = block \? null : analysisReview;/);
  assert.match(body('renderReviewStrip'), /const r = block \? null : analysisReview;/);
  // the marks are never exported: the export takes the record as loaded on the analysis board
  assert.ok(!/analysisReview/.test(body('currentRecord')), 'the export does not read the review');
});

test('the drawings (own arrows and circles) stay in the page: no code that sends, stores or exports knows them', () => {
  const src = new URL('../src/', import.meta.url);
  // only the page and its CSS and texts know them at all: not the session, online, protocol or record code
  for (const f of fs.readdirSync(src).filter((x) => x.endsWith('.js') && x !== 'ui.js' && x !== 'i18n.js')) {
    assert.ok(!/drawings|drawMode|toggleDrawing/.test(fs.readFileSync(new URL(f, src), 'utf8')), `${f} knows the drawings`);
  }
  const block = ui.slice(ui.indexOf('const drawings = new Map()'), ui.indexOf('/** A click in the engine panel. */'));
  assert.ok(block.length > 2000);
  assert.ok(!/fetch\(|\.send\(|postMessage|setItem|Post\(|submit\(/.test(block), 'the drawing code sends or stores nothing');
});
