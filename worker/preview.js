/**
 * Link previews (Open Graph and Twitter cards): what Discord, WhatsApp, Facebook, Slack and others show when the site
 * link is pasted. Their crawlers run no JavaScript and never see the part after #, so the tags must be in the HTML the
 * server sends. Pure: no DOM, no Workers API; build.mjs and the Worker both use it.
 *
 * dist/index.html carries one block of tags between PREVIEW_START and PREVIEW_END (English, relative image address,
 * written by build.mjs). The Worker answers "/" and "/daily" itself and replaces the block (previewPage): absolute
 * addresses on the site's own origin, the language from Accept-Language, and for /daily the daily title and number.
 * Game pages (/g/<id>) get the block removed, so they stay as before: no preview card, still noindex.
 * The picture is one static file, /og/turrifex-1200x630.png (scripts/og-image.mjs; served from the site itself).
 */
import { t, detectLanguage } from '../src/i18n.js';

export const PREVIEW_START = '<!--preview-->';
export const PREVIEW_END = '<!--/preview-->';
export const PREVIEW_IMAGE = Object.freeze({ path: '/og/turrifex-1200x630.png', width: 1200, height: 630, type: 'image/png' });

const OG_LOCALES = { en: 'en_US', hu: 'hu_HU', de: 'de_DE', fr: 'fr_FR', ru: 'ru_RU', es: 'es_ES' };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** "home" for the front page, "daily" for /daily, null for anything else (no preview tags). */
export function previewKind(path) {
  if (path === '/' || path === '/index.html') return 'home';
  if (/^\/daily\/?$/.test(path)) return 'daily';
  return null;
}

/** The first supported language in an Accept-Language header (by its q weights), else English. */
export function previewLanguage(header) {
  const tags = String(header || '')
    .split(',')
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(';');
      const q = params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)).find(Boolean);
      return { tag: tag.trim(), q: q ? Number(q[1]) : 1, i };
    })
    .filter((x) => x.tag && x.tag !== '*' && x.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const x of tags) {
    const lang = detectLanguage(x.tag);
    if (lang === x.tag.toLowerCase().split('-')[0]) return lang;
  }
  return 'en';
}

/**
 * The preview tags. `origin` is the site's origin ("https://example.org"), or '' for the file (relative addresses,
 * which crawlers do not accept; the Worker writes absolute ones). `number` is today's daily number (for "daily").
 */
export function previewTags({ kind = 'home', origin = '', lang = 'en', number = 0 } = {}) {
  const daily = kind === 'daily';
  const title = daily ? (number >= 1 ? t('og.dailyTitle', { num: number }, lang) : t('og.dailyTitleSoon', {}, lang)) : t('app.name', {}, lang);
  const desc = t(daily ? 'og.dailyDesc' : 'og.desc', {}, lang);
  const url = origin + (daily ? '/daily' : '/');
  const image = origin + PREVIEW_IMAGE.path;
  const alt = t('og.imageAlt', {}, lang);
  const tags = [
    ['property', 'og:type', 'website'],
    ['property', 'og:site_name', 'Turrifex'],
    ['property', 'og:title', title],
    ['property', 'og:description', desc],
    ['property', 'og:url', url],
    ['property', 'og:locale', OG_LOCALES[lang] || OG_LOCALES.en],
    ['property', 'og:image', image],
    ['property', 'og:image:type', PREVIEW_IMAGE.type],
    ['property', 'og:image:width', String(PREVIEW_IMAGE.width)],
    ['property', 'og:image:height', String(PREVIEW_IMAGE.height)],
    ['property', 'og:image:alt', alt],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:title', title],
    ['name', 'twitter:description', desc],
    ['name', 'twitter:image', image],
    ['name', 'twitter:image:alt', alt],
  ];
  return tags.map(([attr, key, value]) => `<meta ${attr}="${key}" content="${esc(value)}">`).join('\n');
}

/** The preview block as build.mjs writes it into dist/index.html. */
export function previewBlock(opts) {
  return `${PREVIEW_START}\n${previewTags(opts)}\n${PREVIEW_END}`;
}

/**
 * The page's HTML with its preview block replaced: the tags for `kind` ("home" or "daily"), or none at all (null:
 * game pages, the admin page). The page's <title> stays "Turrifex" (the page sets its own title when it runs).
 */
export function previewPage(html, { kind, origin, lang, number }) {
  const a = html.indexOf(PREVIEW_START);
  const b = html.indexOf(PREVIEW_END, a);
  if (a < 0 || b < 0) return html;
  if (!kind) return html.slice(0, a) + html.slice(b + PREVIEW_END.length).replace(/^\r?\n/, ''); // exactly the page as before
  return html.slice(0, a) + previewBlock({ kind, origin, lang, number }) + html.slice(b + PREVIEW_END.length);
}
