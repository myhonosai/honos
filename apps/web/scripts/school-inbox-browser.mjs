/**
 * Disposable local browser proof for the combined Inbox (IN1, docs/architecture/SCHOOL_UNIFIED_INBOX.md): texts (0364) and
 * Facebook/Instagram (0435) in one live list. Synthetic fixtures only: every /api request is answered in the browser by
 * this script and every other origin is blocked, so no database, Zernio, Meta or production backend is reached.
 * Requires `pnpm build` first.
 *
 *   HON_INBOX_BROWSER_LOCAL=1 HON_INBOX_BROWSER_RESULTS=<dir> node apps/web/scripts/school-inbox-browser.mjs
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { issueSession, HON_SESSION_COOKIE } from '@hon/auth';

if (process.env.HON_INBOX_BROWSER_LOCAL !== '1') throw new Error('Opt in with HON_INBOX_BROWSER_LOCAL=1.');
for (const key of ['DATABASE_URL', 'ZERNIO_API_KEY', 'HON_ZERNIO_INBOX_APPROVED', 'TWILIO_AUTH_TOKEN']) {
  if (process.env[key]) throw new Error('Browser verification refuses inherited database/provider credentials.');
}
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const results = process.env.HON_INBOX_BROWSER_RESULTS;
assert(results, 'HON_INBOX_BROWSER_RESULTS is required.');
const { chromium } = createRequire(import.meta.url)(process.env.HON_SHELL_PLAYWRIGHT ?? 'playwright');
await mkdir(results, { recursive: true });

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const school = { organizationId: id(1), schoolId: id(2) };
const prefix = `/api/v1/organizations/${school.organizationId}/schools/${school.schoolId}`;
const report = { syntheticFixturesOnly: true, databaseAccess: false, providerCalls: false, checks: [], failures: [], screenshots: [], pageErrors: [], apiRequests: [], blocked: [] };
const now = Date.now(), at = (minutes) => new Date(now - minutes * 60_000).toISOString();

const sms = (n, name, phone, minutes, preview, patch = {}) => ({ conversationId: id(100 + n), channel: 'SMS', contactAddress: phone, contactName: name, personId: id(400 + n), leadId: null,
  leadStatus: null, leadStage: null, status: 'OPEN', unread: 0, tags: [], assignedTo: null, lastMessage: { direction: 'INBOUND', preview, mediaCount: 0, at: at(minutes) },
  lastMessageAt: at(minutes), lastInboundAt: at(minutes), version: 2, ...patch });
const texts = [
  sms(1, 'Maria Lopez', '+15125550142', 4, 'Can Leo try the Saturday kids class?', { unread: 1 }),
  sms(2, 'Jordan Kim', '+15125550188', 95, 'Thanks, see you Thursday!'),
  sms(3, 'Priya Shah', '+15125550123', 60 * 26, 'Is the belt test still on the 14th?'),
];
const social = (n, platform, kind, name, minutes, preview, patch = {}) => ({ conversationId: id(200 + n), accountId: id(300 + (platform === 'FACEBOOK' ? 1 : 2)), platform,
  accountName: platform === 'FACEBOOK' ? 'Sunrise Martial Arts' : '@sunrisemartialarts', kind, participantName: name, lastInboundAt: at(minutes), lastMessageAt: at(minutes),
  unread: 0, assignedPrincipalId: null, linkedLeadId: null, linkedPersonId: null, commentHidden: false, inboxOn: true, replyWindowOpen: minutes < 60 * 24, preview, version: 3, ...patch });
let socialRows = [
  social(1, 'FACEBOOK', 'DM', 'Dana Whitfield', 12, 'Hi! How much are classes for adults?', { unread: 2 }),
  social(2, 'INSTAGRAM', 'COMMENT', 'kaylee.trains', 48, 'My son loved the summer camp 🥋'),
  social(3, 'INSTAGRAM', 'DM', 'Marcus Bell', 60 * 30, 'Do you do private lessons?'),
];
const socialMessages = {
  [id(201)]: [
    { messageId: id(601), direction: 'INBOUND', text: 'Hi! I saw your post about the adult kickboxing class.', status: 'RECEIVED', sentByPerson: false, resolvedByPerson: false, occurredAt: at(14), version: 1 },
    { messageId: id(602), direction: 'INBOUND', text: 'How much are classes for adults?', status: 'RECEIVED', sentByPerson: false, resolvedByPerson: false, occurredAt: at(12), version: 1 },
  ],
  [id(202)]: [{ messageId: id(611), direction: 'INBOUND', text: 'My son loved the summer camp 🥋', status: 'RECEIVED', sentByPerson: false, resolvedByPerson: false, occurredAt: at(48), version: 1 }],
  [id(203)]: [{ messageId: id(621), direction: 'INBOUND', text: 'Do you do private lessons?', status: 'RECEIVED', sentByPerson: false, resolvedByPerson: false, occurredAt: at(60 * 30), version: 1 }],
};
let inboxEnabled = true;
const smsDetail = (row) => ({ conversation: row, contact: { person: { personId: row.personId, givenName: row.contactName.split(' ')[0], familyName: row.contactName.split(' ')[1],
  phone: row.contactAddress, email: null, smsConsent: 'OPTED_IN' }, lead: null, nextAppointment: null, peopleWithNumber: 1, schoolCanText: true },
  messages: [{ messageId: id(700 + Number(row.conversationId.slice(-3))), direction: 'INBOUND', author: 'CONTACT', staffName: null, body: row.lastMessage.preview, mediaCount: 0, at: row.lastMessageAt, delivery: null }],
  hasOlder: false, canManage: true });
const json = (route, status, body) => route.fulfill({ status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }, body: JSON.stringify(body) });
function api(route) {
  const url = new URL(route.request().url()), path = url.pathname, method = route.request().method(), headers = route.request().headers();
  report.apiRequests.push(`${method} ${path}${url.search}`);
  if (path === '/api/identity/me') return json(route, 200, { data: { externalSubject: 'inbox-synthetic-owner', displayName: 'Synthetic Owner' } });
  if (path === '/api/v1/staff/current-reporting-school') return json(route, 200, { data: { state: 'RESOLVED', ...school } });
  if (path === '/api/v1/staff/reporting-schools') return json(route, 200, { data: { state: 'MANUAL_ENTRY_REQUIRED' } });
  if (path === `${prefix}/interface-theme`) return json(route, 200, { data: { interfaceTheme: 'modern', selectedVia: 'SETTINGS', updatedAt: at(0) }, meta: {} });
  if (path === `${prefix}/reports/operations`) return json(route, 200, { data: { operationalSnapshot: { organizationId: school.organizationId, schoolId: school.schoolId,
    generatedAt: at(0), from: at(43_200), to: at(0), studentProfiles: { total: 148 }, leads: { byStatus: { OPEN: 23, WON: 9, LOST: 4, ARCHIVED: 2 } },
    classSessions: { inRange: { scheduled: 64, completed: 58, cancelled: 2 } }, attendance: { inRangeByStatus: { PRESENT: 812, LATE: 31, EXCUSED_ABSENCE: 22, UNEXCUSED_ABSENCE: 15, MAKEUP: 6 } },
    memberships: { byState: { DRAFT: 3, ACTIVE: 131, FROZEN: 4, CANCELLATION_PENDING: 2, CANCELLED: 7, EXPIRED: 5 } }, invoices: { inRangeByStatus: { DRAFT: 2, ISSUED: 6, PAID: 118, VOID: 1, UNCOLLECTIBLE: 0 } },
    paymentAttempts: { inRangeByState: { PENDING: 0, PROCESSING: 1, SUCCEEDED: 118, FAILED: 3, REQUIRES_ACTION: 0, UNKNOWN: 0, REFUNDED: 1 } } } }, meta: {} });
  if (path === `${prefix}/conversations` && method === 'GET') {
    const rows = url.searchParams.get('unreadOnly') === 'true' ? texts.filter(r => r.unread) : texts;
    return json(route, 200, { data: { conversations: rows, nextCursor: null, unreadConversations: texts.filter(r => r.unread).length, canManage: true }, meta: {} });
  }
  const smsMatch = path.match(/\/conversations\/([0-9a-f-]{36})$/);
  if (smsMatch && method === 'GET' && !path.includes('/social/')) return json(route, 200, { data: smsDetail(texts.find(r => r.conversationId === smsMatch[1])), meta: {} });
  if (path === `${prefix}/marketing/social/inbox` && method === 'GET') {
    assert.equal(headers['idempotency-key'], undefined, 'social reads carry no key');
    const rows = url.searchParams.get('view') === 'UNREAD' ? socialRows.filter(r => r.unread) : socialRows;
    return json(route, 200, { data: { conversations: rows, inboxEnabled, checkedAt: at(0) }, meta: {} });
  }
  const socialMatch = path.match(/\/marketing\/social\/inbox\/conversations\/([0-9a-f-]{36})(\/reply)?$/);
  if (socialMatch && method === 'GET') {
    const row = socialRows.find(r => r.conversationId === socialMatch[1]);
    return json(route, 200, { data: { conversation: row, messages: socialMessages[row.conversationId], inboxEnabled, checkedAt: at(0) }, meta: {} });
  }
  if (socialMatch && socialMatch[2] && method === 'POST') {
    assert.equal(headers['x-hon-human-command'], 'marketing.social.inbox.reply'); assert(headers['idempotency-key'], 'a reply carries a key');
    const row = socialRows.find(r => r.conversationId === socialMatch[1]);
    const message = { messageId: id(690), direction: 'OUTBOUND', text: JSON.parse(route.request().postData()).text, status: 'SENT', sentByPerson: true, resolvedByPerson: false, occurredAt: new Date().toISOString(), version: 1 };
    socialMessages[row.conversationId].push(message);
    Object.assign(row, { unread: 0, version: row.version + 1, lastMessageAt: message.occurredAt, preview: message.text });
    return json(route, 200, { data: { conversation: row, message }, meta: { replayed: false } });
  }
  return json(route, 403, { code: 'FORBIDDEN' });
}

const probe = createServer(); await new Promise((done) => probe.listen(0, '127.0.0.1', done)); const port = probe.address().port; await new Promise((done) => probe.close(done));
const origin = `http://127.0.0.1:${port}`;
const session = { mode: 'OIDC', audience: 'school-inbox-browser-synthetic', secret: randomBytes(32).toString('hex') };
const server = spawn(join(webRoot, 'node_modules/.bin/next'), ['start', '--port', String(port), '--hostname', '127.0.0.1'], { cwd: webRoot, env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8', NODE_ENV: 'production', HON_DEPLOYMENT_ENVIRONMENT: 'preview', NEXT_TELEMETRY_DISABLED: '1', HON_API_BASE_URL: 'http://127.0.0.1:9', HON_AUTH_MODE: session.mode, HON_SESSION_AUDIENCE: session.audience, HON_SESSION_JWT_SECRET: session.secret }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = ''; server.stdout.on('data', (d) => { serverLog += d; }); server.stderr.on('data', (d) => { serverLog += d; });
for (let i = 0; i < 240; i += 1) { try { const r = await fetch(`${origin}/auth/login`); if (r.status < 500) break; } catch { /* starting */ } await new Promise((done) => setTimeout(done, 500)); }

const browser = await chromium.launch();
async function open(viewport, path) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, reducedMotion: 'reduce', timezoneId: 'America/Chicago' });
  await ctx.addCookies([{ name: HON_SESSION_COOKIE, value: issueSession({ externalSubject: 'inbox-synthetic-owner' }, session), url: origin, httpOnly: true, sameSite: 'Lax' }]);
  await ctx.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { report.blocked.push(url.origin); return route.abort(); }
    if (url.pathname.startsWith('/api/')) return api(route);
    return route.continue();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (error) => report.pageErrors.push(String(error)));
  await page.goto(`${origin}${path}`);
  return { ctx, page };
}
async function check(name, work) { try { await work(); report.checks.push(name); } catch (error) { report.failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`); } }
async function shot(page, name, full = false) { await page.screenshot({ path: join(results, `${name}.png`), fullPage: full }); report.screenshots.push(`${name}.png`); }
const desktop = { width: 1440, height: 900 }, phone = { width: 390, height: 844 };
const rowNames = (page) => page.locator('[aria-label="Inbox"] li button [class*="rowName"]').allInnerTexts();

await check('one list: texts, Facebook and Instagram, newest first, no Refresh button', async () => {
  const { ctx, page } = await open(desktop, '/staff/texts');
  await page.getByRole('heading', { name: 'Inbox', level: 1 }).waitFor();
  await page.getByText('Dana Whitfield').waitFor();
  assert.deepEqual(await rowNames(page), ['Maria Lopez', 'Dana Whitfield', 'kaylee.trains', 'Jordan Kim', 'Priya Shah', 'Marcus Bell']);
  assert.equal(await page.getByRole('button', { name: 'Refresh' }).count(), 0);
  await page.getByText('Live: updates on its own').waitFor();
  await shot(page, 'inbox-all-desktop');
  await page.getByRole('button', { name: 'Facebook', exact: true }).click();
  assert.deepEqual(await rowNames(page), ['Dana Whitfield']);
  await page.getByRole('button', { name: 'Instagram', exact: true }).click();
  assert.deepEqual(await rowNames(page), ['kaylee.trains', 'Marcus Bell']);
  await shot(page, 'inbox-instagram-filter-desktop');
  await page.getByRole('button', { name: 'Texts', exact: true }).click();
  assert.deepEqual(await rowNames(page), ['Maria Lopez', 'Jordan Kim', 'Priya Shah']);
  await page.getByRole('button', { name: 'Closed', exact: true }).waitFor();
  await ctx.close();
});
await check('Facebook message: read and reply from the inbox', async () => {
  const { ctx, page } = await open(desktop, '/staff/texts');
  await page.getByText('Dana Whitfield').click();
  const thread = page.locator('[data-social-thread="FACEBOOK"]');
  await thread.getByText('How much are classes for adults?').waitFor();
  await thread.getByText('Messenger').first().waitFor();
  await page.locator('#social-reply').fill('Adult classes are $129 a month. Want to try a free class this week?');
  await shot(page, 'inbox-facebook-reply-desktop');
  await page.getByRole('button', { name: 'Send reply' }).click();
  await thread.getByText('Reply sent.').waitFor();
  await thread.getByText('Want to try a free class this week?').waitFor();
  assert(report.apiRequests.some(r => r.startsWith('POST') && r.endsWith('/reply')));
  await shot(page, 'inbox-facebook-sent-desktop');
  await ctx.close();
});
await check('Instagram comment and closed reply windows explain themselves', async () => {
  const { ctx, page } = await open(desktop, '/staff/texts');
  await page.getByText('kaylee.trains').click();
  await page.getByRole('button', { name: 'Hide comment' }).waitFor();
  await page.getByText('Your reply shows under their comment.').waitFor();
  await shot(page, 'inbox-instagram-comment-desktop');
  await page.getByText('Marcus Bell').click();
  await page.getByText('Messenger and Instagram only allow a reply within 24 hours').waitFor();
  await shot(page, 'inbox-instagram-window-closed-desktop');
  await ctx.close();
});
await check('a text conversation still opens with its contact panel', async () => {
  const { ctx, page } = await open(desktop, '/staff/texts');
  await page.getByText('Maria Lopez').first().click();
  await page.getByRole('region', { name: 'Conversation with Maria Lopez' }).waitFor();
  await page.getByLabel('Reply to Maria Lopez').waitFor();
  await shot(page, 'inbox-text-open-desktop');
  await ctx.close();
});
await check('live: a new Instagram message appears on its own, without a reload', async () => {
  const { ctx, page } = await open(desktop, '/staff/texts');
  await page.getByText('Dana Whitfield').waitFor();
  const reads = report.apiRequests.filter(r => r.includes('/marketing/social/inbox')).length;
  socialRows = [social(4, 'INSTAGRAM', 'DM', 'Sofia Reyes', 0, 'Are there spots left in the teen class?', { unread: 1, lastMessageAt: new Date().toISOString() }), ...socialRows];
  socialMessages[id(204)] = [{ messageId: id(631), direction: 'INBOUND', text: 'Are there spots left in the teen class?', status: 'RECEIVED', sentByPerson: false, resolvedByPerson: false, occurredAt: at(0), version: 1 }];
  await page.getByText('Sofia Reyes').waitFor({ timeout: 20_000 });
  assert.equal((await rowNames(page))[0], 'Sofia Reyes');
  assert(report.apiRequests.filter(r => r.includes('/marketing/social/inbox')).length > reads);
  await shot(page, 'inbox-live-new-message-desktop');
  await ctx.close();
});
await check('replying off: the box explains and nothing is sent', async () => {
  inboxEnabled = false;
  const { ctx, page } = await open(desktop, '/staff/texts');
  await page.getByText('Dana Whitfield').click();
  await page.getByText('Replying to Facebook and Instagram from HON is not turned on yet.').waitFor();
  assert.equal(await page.locator('#social-reply').count(), 0);
  await shot(page, 'inbox-replying-off-desktop');
  inboxEnabled = true;
  await ctx.close();
});
await check('phone width: one pane at a time, no sideways scroll', async () => {
  const { ctx, page } = await open(phone, '/staff/texts');
  await page.getByText('Dana Whitfield').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);
  await shot(page, 'inbox-phone');
  await page.getByText('Dana Whitfield').click();
  await page.locator('[data-social-thread="FACEBOOK"]').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);
  await shot(page, 'inbox-phone-thread');
  await ctx.close();
});

await browser.close(); server.kill('SIGTERM');
report.blocked = [...new Set(report.blocked)];
await writeFile(join(results, 'report.json'), JSON.stringify(report, null, 2));
if (report.failures.length || report.pageErrors.length) { console.error(JSON.stringify({ failures: report.failures, pageErrors: report.pageErrors }, null, 2)); console.error(serverLog.slice(-2000)); process.exit(1); }
console.log(`school inbox browser: ${report.checks.length} checks passed, ${report.screenshots.length} screenshots, blocked origins: ${report.blocked.join(', ') || 'none'}`);
