// True when the module with this import.meta.url was started directly (`node scripts/x.mjs`), not imported.
// Compares file paths, not URL pathnames: on Windows a URL pathname is /C:/dir/x.mjs while process.argv[1] is
// C:\dir\x.mjs, so the naive check never matched and the scripts exited silently.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function isMain(metaUrl, argv1 = process.argv[1], platform = process.platform) {
  if (!argv1) return false;
  const p = platform === 'win32' ? path.win32 : path;
  const norm = (f) => {
    const r = p.resolve(f);
    return platform === 'win32' ? r.toLowerCase() : r;
  };
  return norm(fileURLToPath(metaUrl, { windows: platform === 'win32' })) === norm(argv1);
}
