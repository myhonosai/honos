/**
 * Screenshots of Settings > Texts from HON for the public /sms/ page (carrier A2P review). Synthetic fixtures only:
 * every /api request is answered in the browser and every other origin is blocked. Requires `pnpm build` first.
 *   HON_TEXTS_SHOTS=<dir> node apps/web/scripts/texts-from-hon-shots.mjs
 */
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { issueSession, HON_SESSION_COOKIE } from '@hon/auth';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.env.HON_TEXTS_SHOTS; if (!out) throw new Error('HON_TEXTS_SHOTS is required');
await mkdir(out, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.HON_SHELL_PLAYWRIGHT ?? 'playwright');
const now = Date.now(), iso = (ms) => new Date(ms).toISOString();
const hqNumber = { ready: true, a2pState: 'PENDING', number: '+16262487597' };
let c = { status: 'REMOVED', phone: null, codeExpiresAt: null, codeExpired: false, wrongCodes: 0, codesLeftToday: 5, confirmedAt: null, textingOn: false, stoppedByReply: false, version: 1, hqNumber };
const json = (route, status, body) => route.fulfill({ status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }, body: JSON.stringify(body) });
const errors = [];
function api(route) {
  const url = new URL(route.request().url()), path = url.pathname, method = route.request().method();
  if (path === '/api/identity/me') return json(route, 200, { data: { externalSubject: 'texts-synthetic-owner', displayName: 'School Owner' } });
  if (path === '/api/v1/me/hq-contact' && method === 'GET') return json(route, 200, { data: { contact: c, asOf: iso(now) } });
  if (path === '/api/v1/me/hq-contact/phone' && method === 'POST') {
    const body = JSON.parse(route.request().postData() ?? '{}');
    c = { ...c, status: 'PENDING', phone: body.phone, codeExpiresAt: iso(now + 15 * 60_000), codesLeftToday: 4, version: c.version + 1 };
    return json(route, 200, { data: { operation: 'PHONE_START', contact: c, replayed: false, code: '482915' } });
  }
  return json(route, 403, { code: 'FORBIDDEN' });
}
const probe = createServer(); await new Promise((d) => probe.listen(0, '127.0.0.1', d)); const port = probe.address().port; await new Promise((d) => probe.close(d));
const origin = `http://127.0.0.1:${port}`;
const session = { mode: 'OIDC', audience: 'texts-shots-synthetic', secret: randomBytes(32).toString('hex') };
const server = spawn(join(webRoot, 'node_modules/.bin/next'), ['start', '--port', String(port), '--hostname', '127.0.0.1'], { cwd: webRoot, env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8', NODE_ENV: 'production', HON_DEPLOYMENT_ENVIRONMENT: 'preview', NEXT_TELEMETRY_DISABLED: '1', HON_API_BASE_URL: 'http://127.0.0.1:9', HON_AUTH_MODE: session.mode, HON_SESSION_AUDIENCE: session.audience, HON_SESSION_JWT_SECRET: session.secret }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
for (let i = 0; i < 240; i += 1) { try { const r = await fetch(`${origin}/auth/login`); if (r.status < 500) break; } catch { /* starting */ } await new Promise((d) => setTimeout(d, 500)); }
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: 1, reducedMotion: 'reduce', timezoneId: 'America/Los_Angeles' });
  await ctx.addCookies([{ name: HON_SESSION_COOKIE, value: issueSession({ externalSubject: 'texts-synthetic-owner' }, session), url: origin, httpOnly: true, sameSite: 'Lax' }]);
  await ctx.route('**/*', (route) => { const u = new URL(route.request().url()); if (u.origin !== origin) return route.abort(); if (u.pathname.startsWith('/api/')) return api(route); return route.continue(); });
  const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${origin}/settings/texts-from-hon`);
  await page.getByRole('heading', { name: 'Texts from HON', level: 1 }).waitFor();
  await page.getByText(/By turning texts on you agree/).waitFor();
  await page.getByLabel('Mobile number').fill('(626) 555-0142');
  await page.screenshot({ path: join(out, 'texts-from-hon-1-sign-up.png'), fullPage: true });
  await page.getByRole('button', { name: 'Confirm this number' }).click();
  await page.getByText('482915').waitFor();
  await page.screenshot({ path: join(out, 'texts-from-hon-2-code.png'), fullPage: true });
  await ctx.close();
} finally { await browser.close(); server.kill('SIGTERM'); }
if (errors.length) { console.error(errors, log.slice(-1500)); process.exit(1); }
console.log('ok');
