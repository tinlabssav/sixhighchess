/**
 * Milestone 9: security headers, in one place. The Worker adds them to every response it makes
 * (withSecurityHeaders); build.mjs writes the same into dist/_headers, which Cloudflare applies to static files.
 *
 * Content-Security-Policy: the page needs only itself. Its script and style are inline (dist/index.html is one file),
 * the computer opponent's Web Worker starts from a blob: URL, fonts come from /fonts/ (or are embedded as data: in
 * the offline file), and the only connections are fetch and WebSocket to the same site. No other host is allowed.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  'worker-src blob:',
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "manifest-src 'self'",
].join('; ');

export const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
});

/** Paths that search engines must not index: game pages, the admin page, sockets and the API. */
export const NOINDEX_PATTERNS = Object.freeze(['/g/*', '/admin', '/admin/*', '/ws/*', '/api/*']);
export const NOINDEX_VALUE = 'noindex, nofollow';

export function isNoindexPath(path) {
  return path === '/admin' || /^\/(g|admin|ws|api)\//.test(path);
}

/** The response with the security headers (and X-Robots-Tag where needed). WebSocket upgrades are left as they are. */
export function withSecurityHeaders(res, path) {
  if (res.status === 101 || res.webSocket) return res;
  const out = new Response(res.body, res); // responses from fetch() have read-only headers
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if (isNoindexPath(path)) out.headers.set('X-Robots-Tag', NOINDEX_VALUE);
  return out;
}

/** The text of dist/_headers (Cloudflare's static-file headers). */
export function headersFile() {
  const lines = ['# Written by build.mjs from worker/headers.js: do not edit.', '/*'];
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) lines.push(`  ${k}: ${v}`);
  for (const p of NOINDEX_PATTERNS) lines.push(p, `  X-Robots-Tag: ${NOINDEX_VALUE}`);
  return lines.join('\n') + '\n';
}

/** The text of dist/robots.txt: the home page may be indexed; game pages, admin, sockets and the API may not. */
export function robotsFile() {
  return ['User-agent: *', 'Disallow: /g/', 'Disallow: /admin', 'Disallow: /ws/', 'Disallow: /api/', ''].join('\n');
}
