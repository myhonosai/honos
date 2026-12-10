import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSite } from '../scripts/build.mjs';
import { cfBeaconToken, googleVerification, PRIVACY_OFF, PRIVACY_ON, PROVIDER_ON, CF_SCRIPT_HOST, CF_REPORT_HOST } from '../scripts/analytics.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = '0123456789abcdef0123456789abcdef';
const GOOGLE = 'AbC_def-1234567890xyzXYZ';
const dirs = [];
process.on('exit', () => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function build(extra) {
  const out = mkdtempSync(join(tmpdir(), 'hon-website-analytics-'));
  dirs.push(out);
  buildSite({ outDir: out, env: { HON_WEBSITE_APP_URL: 'https://app.example.test', ...extra } });
  return out;
}
function htmlFiles(dir, base = dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? htmlFiles(p, base) : name.endsWith('.html') ? [p.slice(base.length + 1)] : [];
  });
}

const off = build({});
const on = build({ HON_WEBSITE_CF_BEACON_TOKEN: TOKEN.toUpperCase(), HON_WEBSITE_GOOGLE_VERIFICATION: GOOGLE });

test('with no token, no page loads anything from Cloudflare or carries a Search Console tag, and the policy says no analytics', () => {
  for (const file of htmlFiles(off)) {
    const html = readFileSync(join(off, file), 'utf8');
    assert.doesNotMatch(html, /cloudflareinsights|data-cf-beacon/, file);
    assert.doesNotMatch(html, /google-site-verification/, file);
  }
  const privacy = readFileSync(join(off, 'privacy/index.html'), 'utf8');
  assert.ok(privacy.includes(PRIVACY_OFF));
  assert.ok(!privacy.includes('Cloudflare'), 'no Cloudflare mention anywhere in the policy');
});

test('with a token, every page (home in 3 languages, blog, legal) loads the beacon once, after the content', () => {
  const files = htmlFiles(on);
  for (const must of ['index.html', 'ko/index.html', 'es/index.html', 'blog/index.html', 'privacy/index.html', 'terms/index.html']) assert.ok(files.includes(must), must);
  for (const file of files) {
    const html = readFileSync(join(on, file), 'utf8');
    const tags = html.match(/<script[^>]*data-cf-beacon[^>]*><\/script>/g) ?? [];
    assert.equal(tags.length, 1, `${file} has one beacon`);
    assert.equal(tags[0], `<script defer src="${CF_SCRIPT_HOST}/beacon.min.js" data-cf-beacon='{"token": "${TOKEN}"}'></script>`, file);
    assert.ok(html.includes(`${tags[0]}\n</body>`), `${file} beacon sits just before </body>`);
    assert.equal((html.match(/<meta name="google-site-verification" content="([^"]+)">/g) ?? []).length, 1, `${file} has one Search Console tag`);
    assert.ok(html.indexOf('google-site-verification') < html.indexOf('</head>'), `${file} tag is in head`);
  }
});

test('with a token, the privacy policy names Cloudflare Web Analytics instead of saying no analytics', () => {
  const privacy = readFileSync(join(on, 'privacy/index.html'), 'utf8');
  assert.ok(privacy.includes(PRIVACY_ON));
  assert.ok(!privacy.includes(PRIVACY_OFF));
  assert.equal(privacy.split(PROVIDER_ON).length, 2, 'Cloudflare listed once among service providers');
  assert.match(PRIVACY_ON, /sets no cookies/);
});

test('bad values stop the build instead of shipping a broken tag', () => {
  for (const bad of ['abc', `${TOKEN}0`, 'zz23456789abcdef0123456789abcdef', `"${TOKEN}`, `${TOKEN}'><script>`]) {
    assert.throws(() => cfBeaconToken(bad), /HON_WEBSITE_CF_BEACON_TOKEN/, bad);
  }
  for (const bad of ['short', 'has space in it 123456789', '"><script>alert(1)</script>xx', 'a'.repeat(101)]) {
    assert.throws(() => googleVerification(bad), /HON_WEBSITE_GOOGLE_VERIFICATION/, bad);
  }
  assert.equal(cfBeaconToken(''), null);
  assert.equal(cfBeaconToken(` ${TOKEN} `), TOKEN);
  assert.equal(googleVerification(undefined), null);
  assert.throws(() => build({ HON_WEBSITE_CF_BEACON_TOKEN: 'nope' }), /HON_WEBSITE_CF_BEACON_TOKEN/);
});

test('the documented Content-Security-Policy allows exactly the beacon script host and report host', () => {
  const hosting = readFileSync(join(root, 'HOSTING.md'), 'utf8');
  const csp = hosting.match(/name: Content-Security-Policy\n\s+value: "([^"]+)"/)[1];
  const dir = (name) => csp.split(';').map((s) => s.trim()).find((s) => s.startsWith(`${name} `)).split(/\s+/).slice(1);
  assert.deepEqual(dir('script-src'), ["'self'", CF_SCRIPT_HOST]);
  assert.ok(dir('connect-src').includes(CF_REPORT_HOST));
  assert.ok(!csp.includes("'unsafe-eval'") && !/script-src[^;]*'unsafe-inline'/.test(csp));
  assert.match(hosting, /HON_WEBSITE_CF_BEACON_TOKEN/);
  assert.match(hosting, /HON_WEBSITE_GOOGLE_VERIFICATION/);
});
