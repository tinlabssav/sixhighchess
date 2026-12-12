// Milestone 9: lists what must still be done to the texts before launch: [PLACEHOLDERS] such as [YOUR NAME] or
// [CONTACT EMAIL], and the DRAFT marker of the Privacy Policy and Terms of Use. Not part of `npm test` or CI.
//   npm run check:launch      (exit code 1 while anything is left)
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Files whose text reaches the public page or describes the operator. */
export const LAUNCH_FILES = ['src/site-config.js', 'src/legal.js', 'src/i18n.js', 'src/index.template.html'];

/**
 * The issues in `files` ({path: text}): [{file, line, what}], one per placeholder and one for a DRAFT marker left on.
 * A placeholder is text in square brackets made of capital letters, digits and spaces, such as [YOUR NAME].
 */
export function findLaunchIssues(files) {
  const issues = [];
  for (const [file, text] of Object.entries(files)) {
    text.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/\[([A-Z][A-Z0-9 ]{2,40})\]/g)) issues.push({ file, line: i + 1, what: `placeholder [${m[1]}]` });
      if (/^\s*legalDraft:\s*true\b/.test(line)) issues.push({ file, line: i + 1, what: 'DRAFT marker is on (legalDraft: true)' });
    });
  }
  return issues;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = new URL('../', import.meta.url);
  const files = Object.fromEntries(LAUNCH_FILES.map((f) => [f, fs.readFileSync(new URL(f, root), 'utf8')]));
  const issues = findLaunchIssues(files);
  if (!issues.length) {
    console.log('Nothing left: no placeholders and no DRAFT markers. Have the texts been reviewed?');
  } else {
    console.log(`${issues.length} thing(s) to do before launch:`);
    for (const { file, line, what } of issues) console.log(`  ${file}:${line}  ${what}`);
  }
  process.exitCode = issues.length ? 1 : 0;
}
