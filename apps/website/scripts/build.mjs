// Builds the static HON OS marketing site: copies src/ to dist/ and fills in the build-time values.
//   HON_WEBSITE_APP_URL   origin of the HON OS app (default http://localhost:3000)
//   HON_WEBSITE_ORIGIN    public origin of this site, for canonical and share links (default https://myhonos.com)
//   HON_WEBSITE_INDEXABLE set to 1 only when the site is approved to go live; otherwise pages are noindex.
//   HON_WEBSITE_SIGNUP_OPEN set to 1 at launch; until then the sign-up buttons say "See founder pricing" (scripts/signup.mjs).
//   HON_WEBSITE_CF_BEACON_TOKEN, HON_WEBSITE_GOOGLE_VERIFICATION: visitor counting + Search Console (scripts/analytics.mjs).
import { cpSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { localize, markLanguage } from './i18n.mjs';
import { loadPosts, blogPages } from './blog.mjs';
import { legalPages } from './legal.mjs';
import { liveDemoPages } from './live-demo.mjs';
import { siteOrigin, seoHead, urlPath, robotsTxt, sitemapXml } from './seo.mjs';
import { pageGraph, llmsTxt } from './structured.mjs';
import { STRINGS } from './blog.mjs';
import { signupOpen, signupButtons } from './signup.mjs';
import { analyticsSettings, addAnalytics, privacyWording } from './analytics.mjs';

export const LANGUAGES = ['ko', 'es'];

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Accepts only a bare http(s) origin (optional trailing slash) and returns it without the slash. */
export function appOrigin(value) {
  const raw = value === undefined || value === '' ? 'http://localhost:3000' : String(value);
  let url;
  try { url = new URL(raw); } catch { throw new Error(`HON_WEBSITE_APP_URL is not a URL: ${raw}`); }
  const okShape = /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?\/?$/.test(raw);
  if (!['http:', 'https:'].includes(url.protocol) || !okShape || url.username || url.password) {
    throw new Error(`HON_WEBSITE_APP_URL must be a plain http(s) origin such as https://app.example.com, got: ${raw}`);
  }
  return url.origin;
}

/** First 10 hex characters of the file's SHA-256: changes whenever the file changes. */
function contentVersion(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 10);
}

/**
 * Adds ?v=<content hash> to the font URLs in the built CSS and to the CSS, script and font URLs in a page,
 * so the host can tell browsers to keep these files for a year and a new deploy still reaches everyone.
 */
function versionCss(out) {
  const cssPath = join(out, 'styles.css');
  const css = readFileSync(cssPath, 'utf8').replace(/url\("\/(fonts\/[^"?]+)"\)/g,
    (_, font) => `url("/${font}?v=${contentVersion(join(out, font))}")`);
  writeFileSync(cssPath, css);
}

function versionPage(html, out) {
  return html.replace(/(href|src)="\/((?:fonts\/[^"?]+\.woff2)|styles\.css|story\.css|boot\.js|loader\.js|story\.js|site\.js|calc\.js|locations\.js)"/g,
    (_, attr, file) => `${attr}="/${file}?v=${contentVersion(join(out, file))}"`);
}

export function buildSite({ outDir = join(root, 'dist'), env = process.env } = {}) {
  const app = appOrigin(env.HON_WEBSITE_APP_URL);
  const origin = siteOrigin(env.HON_WEBSITE_ORIGIN);
  const indexable = env.HON_WEBSITE_INDEXABLE === '1';
  const robots = indexable ? 'index, follow' : 'noindex, nofollow';
  const open = signupOpen(env);
  const analytics = analyticsSettings(env);
  const out = resolve(outDir);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(join(root, 'src'), out, { recursive: true });
  rmSync(join(out, 'i18n'), { recursive: true, force: true });
  rmSync(join(out, 'blog'), { recursive: true, force: true });
  rmSync(join(out, 'legal'), { recursive: true, force: true });
  versionCss(out);
  const fill = (html, name) => {
    const done = versionPage(html.replaceAll('{{APP_URL}}', app).replaceAll('{{ROBOTS}}', robots), out);
    if (/\{\{[A-Z_]+\}\}/.test(done)) throw new Error(`${name} still has an unfilled {{PLACEHOLDER}}`);
    return done;
  };
  const english = signupButtons(readFileSync(join(root, 'src', 'index.html'), 'utf8'), open);
  const homes = { en: fill(markLanguage(english, 'en'), 'index.html') };
  for (const lang of LANGUAGES) {
    const dict = JSON.parse(readFileSync(join(root, 'src', 'i18n', `${lang}.json`), 'utf8'));
    // Site paths outside the home page (the blog) live under the language folder too.
    homes[lang] = fill(localize(english, dict, lang), `${lang}/index.html`).replaceAll('href="/blog/"', `href="/${lang}/blog/"`)
      // The book-a-demo page opens in the visitor's language.
      .replaceAll(`${app}/demo?lang=en"`, `${app}/demo?lang=${lang}"`)
      // The live demo has a page in every language.
      .replaceAll('href="/live-demo/" hreflang="en"', `href="/${lang}/live-demo/"`);
  }
  const pages = [];
  for (const [lang, html] of Object.entries(homes)) pages.push({ file: lang === 'en' ? 'index.html' : `${lang}/index.html`, html, kind: 'home' });
  const posts = loadPosts(join(root, 'src', 'blog', 'posts'));
  for (const p of blogPages({ posts, homes, app, open })) pages.push(p);
  const legal = legalPages({ dir: join(root, 'src', 'legal'), home: homes.en });
  for (const { file, html } of legal) pages.push({ file, html: file.startsWith('privacy/') ? privacyWording(html, analytics) : html, kind: 'legal' });
  for (const p of liveDemoPages({ homes, srcDir: join(root, 'src'), app })) pages.push(p);
  const sitemap = [];
  for (const { file, html, kind, post } of pages) {
    const path = urlPath(file);
    const lang = html.match(/<html lang="([a-z]+)">/)?.[1] ?? 'en';
    const alternates = Object.fromEntries([...html.matchAll(/<link rel="alternate" hreflang="([a-z]{2})" href="([^"]+)">/g)].map((m) => [m[1], m[2]]));
    sitemap.push({ path, lastmod: post?.date, alternates: Object.keys(alternates).length > 1 ? alternates : undefined });
    mkdirSync(dirname(join(out, file)), { recursive: true });
    const graph = pageGraph({ kind, origin, path, lang, html, post, homeName: 'HON OS', blogName: STRINGS[lang]?.blog ?? 'Blog' });
    writeFileSync(join(out, file), addAnalytics(seoHead(html, { origin, path, lang, graph }), analytics));
  }
  writeFileSync(join(out, 'robots.txt'), robotsTxt({ origin, indexable }));
  writeFileSync(join(out, 'sitemap.xml'), sitemapXml({ origin, pages: sitemap }));
  const legalDocs = legal.map(({ file, html }) => ({
    slug: file.split('/')[0],
    title: html.match(/<h1>([^<]+)<\/h1>/)[1],
    description: html.match(/<meta name="description" content="([^"]*)"/)[1],
  }));
  writeFileSync(join(out, 'llms.txt'), llmsTxt({ origin, app, open, homeHtml: homes.en, posts: posts.map((p) => ({ slug: p.slug, ...p.byLang.en })), legal: legalDocs }));
  return { outDir: out, app, origin, robots, open, analytics: { cf: Boolean(analytics.cf), google: Boolean(analytics.google) }, posts: posts.map((p) => p.slug) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { outDir, app, robots } = buildSite();
  console.log(`HON OS website built to ${outDir} (app ${app}, robots "${robots}")`);
}
