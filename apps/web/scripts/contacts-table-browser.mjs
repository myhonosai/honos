/**
 * Disposable local browser proof for the Contacts table (owner audit 2026-12-03): full page width, select many, bulk Add tag,
 * tags on the card, and the plan shown for a membership that has only a plan code. Synthetic fixtures only: every /api
 * request is answered in the browser by this script. No database, provider, payment or production backend. Needs `pnpm build`.
 *
 *   HON_CONTACTS_BROWSER_LOCAL=1 HON_CONTACTS_BROWSER_RESULTS=<dir> node apps/web/scripts/contacts-table-browser.mjs
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { issueSession, HON_SESSION_COOKIE } from '@hon/auth';

if (process.env.HON_CONTACTS_BROWSER_LOCAL !== '1') throw new Error('Opt in with HON_CONTACTS_BROWSER_LOCAL=1.');
for (const key of ['DATABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'STRIPE_SECRET_KEY']) {
  if (process.env[key]) throw new Error('Browser verification refuses inherited database/provider credentials.');
}
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const results = process.env.HON_CONTACTS_BROWSER_RESULTS;
assert(results, 'HON_CONTACTS_BROWSER_RESULTS is required.');
const { chromium } = createRequire(import.meta.url)(process.env.HON_SHELL_PLAYWRIGHT ?? 'playwright');
const design = await import('@hon/design-system');
await mkdir(results, { recursive: true });

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const school = { organizationId: id(1), schoolId: id(2) }, prefix = `/api/v1/organizations/${school.organizationId}/schools/${school.schoolId}`;
const report = { syntheticFixturesOnly: true, databaseAccess: false, providerCalls: false, checks: [], failures: [], screenshots: [], pageErrors: [], commands: [] };
const future = (days) => new Date(Date.now() + days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, '.000Z');
const NAMES = [['Chris', 'Bennett', 'DEMO_KIDS_KARATE', 'Kids Karate', 9, 'Yellow', '#facc15'], ['Mina', 'Park', 'DEMO_LITTLE_DRAGONS', 'Little Dragons', 5, 'White', '#ffffff'],
  ['Leo', 'Santos', 'DEMO_TEENS_ADULTS', 'Teens and Adults', 16, 'Green', '#22c55e'], ['Ava', 'Kim', 'DEMO_KIDS_KARATE', 'Kids Karate', 8, 'Orange', '#fb923c'],
  ['Noah', 'Lee', null, null, 34, null, null], ['Sofia', 'Garcia', 'DEMO_TEENS_ADULTS', 'Teens and Adults', 41, 'Blue', '#3b82f6'],
  ['Ethan', 'Cho', null, null, 7, null, null], ['Olivia', 'Brown', 'DEMO_LITTLE_DRAGONS', 'Little Dragons', 4, 'White', '#ffffff']];
let state;
function reset() {
  state = { seen: new Map(), work: new Map([[id(101), { notes: [
      { noteId: id(901), version: 1, body: 'Prefers evening calls. Mom (Dana) handles payments.', pinned: true, authorName: 'Kim Park', mine: false, createdAt: '2026-11-30T18:05:00.000Z' },
      { noteId: id(902), version: 1, body: 'Wants to try sparring after the yellow belt test.', pinned: false, authorName: 'Synthetic Staff', mine: true, createdAt: '2026-12-02T16:40:00.000Z' }],
    tasks: [{ taskId: id(911), version: 1, title: 'Book the yellow belt test', priority: 'HIGH', status: 'OPEN', dueAt: future(3), createdByName: 'Kim Park', createdAt: '2026-12-01T10:00:00.000Z', closedAt: null }] }]]),
    tags: new Map([[id(101), ['VIP']], [id(106), ['Belt test']]]),
    rows: NAMES.map(([g, f, code, program, age, belt, color], i) => ({ personId: id(101 + i), version: 1, givenName: g, familyName: f,
      email: `${g.toLowerCase()}@example.invalid`, phoneE164: `+1555555${String(100 + i).padStart(4, '0')}`,
      segment: code ? 'STUDENT' : i === 4 ? 'PROSPECT' : 'TRIAL', planName: i === 5 ? 'Adult monthly' : null, planCode: code, programName: code ? program : null,
      membershipEndsAt: code ? future(i === 0 ? 12 : 60 + i * 20) : null, membershipState: code ? (i === 3 ? 'PAUSED' : 'ACTIVE') : null, age,
      ranks: belt ? [{ rank: belt, color }] : [] })) };
}
const counts = () => { const c = { ALL: state.rows.length, STUDENT: 0, TRIAL: 0, PROSPECT: 0, INACTIVE: 0, ARCHIVED: 0 }; for (const r of state.rows) c[r.segment]++; return c; };
const card = (row) => ({ generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, '.000Z'),
  person: { personId: row.personId, version: 1, givenName: row.givenName, familyName: row.familyName, email: row.email, phoneE164: row.phoneE164, createdAt: '2026-09-01T10:00:00.000Z' },
  overview: { segment: row.segment, planName: row.planName, programName: row.programName, membershipEndsAt: row.membershipEndsAt,
    ranks: row.ranks.map((r) => ({ curriculum: 'Karate', rank: r.rank, color: r.color })), openLead: false },
  family: { allowed: true, families: [] }, appointments: { allowed: true, items: [] }, tasks: { allowed: true, items: [] },
  membership: { allowed: true, items: row.planCode ? [{ membershipId: id(300), state: 'ACTIVE', planCode: row.planCode, planName: row.planName, startedAt: '2026-09-19T07:00:00.000Z', endsAt: row.membershipEndsAt }] : [] },
  billing: { allowed: true, open: [], invoices: [] }, messages: { allowed: true, direct: 0, family: null },
  timeline: row.planCode ? [{ kind: 'MEMBERSHIP_STARTED', at: '2026-09-19T07:00:00.000Z', detail: null }] : [] });
const personTags = (personId) => ({ personId, tags: (state.tags.get(personId) ?? []).map((tag) => ({ tag, tagKey: tag.toLowerCase(), addedSource: 'HUMAN_UI', addedAt: '2026-12-03T05:00:00.000Z' })) });
let theme = 'modern';
const meta = { requestId: id(5), correlationId: id(5) };
const workOf = (personId) => { const w = state.work.get(personId) ?? { notes: [], tasks: [] };
  const notes = [...w.notes].sort((x, y) => Number(y.pinned) - Number(x.pinned) || y.createdAt.localeCompare(x.createdAt));
  const tasks = [...w.tasks].sort((x, y) => Number(y.status === 'OPEN') - Number(x.status === 'OPEN') || (x.dueAt ?? '9').localeCompare(y.dueAt ?? '9'));
  return { personId, canEdit: true, notes, tasks }; };
const json = (route, status, body) => route.fulfill({ status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }, body: JSON.stringify(body) });
const ok = (route, data) => json(route, 200, { data, meta });

const snapshot = () => ({
  ...school, generatedAt: '2026-11-06T09:00:00.000Z', from: '2026-10-07T09:00:00.000Z', to: '2026-11-06T09:00:00.000Z',
  studentProfiles: { total: 0 }, leads: { byStatus: { OPEN: 0, WON: 0, LOST: 0, ARCHIVED: 0 } }, classSessions: { inRange: { scheduled: 0, completed: 0, cancelled: 0 } },
  attendance: { inRangeByStatus: { PRESENT: 0, LATE: 0, EXCUSED_ABSENCE: 0, UNEXCUSED_ABSENCE: 0, MAKEUP: 0 } },
  memberships: { byState: { DRAFT: 0, ACTIVE: 0, FROZEN: 0, CANCELLATION_PENDING: 0, CANCELLED: 0, EXPIRED: 0 } },
  invoices: { inRangeByStatus: { DRAFT: 0, ISSUED: 0, PAID: 0, VOID: 0, UNCOLLECTIBLE: 0 } },
  paymentAttempts: { inRangeByState: { PENDING: 0, PROCESSING: 0, SUCCEEDED: 0, FAILED: 0, REQUIRES_ACTION: 0, UNKNOWN: 0, REFUNDED: 0 } },
});

const seenPaths = [];
function api(route) {
  const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method();
  seenPaths.push(`${method} ${path}`);
  if (path === '/api/identity/me') return json(route, 200, { data: { externalSubject: 'contacts-synthetic-staff', displayName: 'Synthetic Staff' } });
  if (path === '/api/v1/staff/current-reporting-school') return json(route, 200, { data: { state: 'RESOLVED', ...school } });
  if (path === '/api/v1/staff/reporting-schools') return json(route, 200, { data: { state: 'MANUAL_ENTRY_REQUIRED' } });
  if (path.endsWith('/reports/operations')) return json(route, 200, { data: { operationalSnapshot: snapshot() }, meta: {} });
  if (path.endsWith('/interface-theme')) return json(route, 200, { data: { interfaceTheme: theme, selectedVia: 'SETTINGS', updatedAt: new Date().toISOString() }, meta: {} });
  if (method === 'GET' && path === `${prefix}/contacts`) {
    const options = url.searchParams.get('options') === 'true' ? { ranks: [], programs: [], plans: [], tags: [...new Set([...state.tags.values()].flat())].sort() } : null;
    return ok(route, { generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, '.000Z'), segment: 'ALL', counts: counts(), rows: state.rows, hasMore: false, options, nextCursor: null });
  }
  const one = path.match(new RegExp(`^${prefix}/contacts/([0-9a-f-]{36})$`));
  if (method === 'GET' && one) { const row = state.rows.find((r) => r.personId === one[1]); return row ? ok(route, card(row)) : json(route, 404, { code: 'SCHOOL_CONTACT_NOT_FOUND' }); }
  if (method === 'POST' && path === `${prefix}/contact-tags/lookup`) {
    report.commands.push({ command: request.headers()['x-hon-human-command'], key: Boolean(request.headers()['idempotency-key']) });
    const { personIds } = JSON.parse(request.postData());
    return ok(route, { people: personIds.map((p) => ({ personId: p, tags: state.tags.get(p) ?? [] })) });
  }
  const tag = path.match(new RegExp(`^${prefix}/people/([0-9a-f-]{36})/tags(/remove)?$`));
  if (tag && method === 'GET') return ok(route, personTags(tag[1]));
  if (tag && method === 'POST') {
    const headers = request.headers(), key = headers['idempotency-key'];
    report.commands.push({ command: headers['x-hon-human-command'], key: Boolean(key) });
    if (state.seen.has(key)) return ok(route, state.seen.get(key));
    const name = JSON.parse(request.postData()).tag, list = state.tags.get(tag[1]) ?? [];
    const has = list.some((t) => t.toLowerCase() === name.toLowerCase());
    const next = tag[2] ? list.filter((t) => t.toLowerCase() !== name.toLowerCase()) : has ? list : [...list, name];
    state.tags.set(tag[1], next);
    const data = { ...personTags(tag[1]), changed: tag[2] ? has : !has };
    state.seen.set(key, data);
    return ok(route, data);
  }
  // 0730 notes and tasks (synthetic): read, and changes replayed by key.
  const workRead = path.match(new RegExp(`^/api/v1/school/schools/${school.schoolId}/people/([0-9a-f-]{36})/work$`));
  if (method === 'GET' && workRead) return json(route, 200, { data: workOf(workRead[1]) }); // the person-record routes answer { data } only
  if (method === 'POST' && (path === '/api/v1/school/people/notes' || path === '/api/v1/school/people/tasks')) {
    const headers = request.headers(), key = headers['idempotency-key'], body = JSON.parse(request.postData());
    report.commands.push({ command: headers['x-hon-human-command'], key: Boolean(key), path });
    if (state.seen.has(key)) return json(route, 200, { data: state.seen.get(key) });
    const w = state.work.get(body.personId) ?? { notes: [], tasks: [] }; state.work.set(body.personId, w);
    const at = new Date().toISOString().replace(/\.\d{3}Z$/, '.000Z');
    let data;
    if (path.endsWith('/notes')) {
      if (body.action === 'ADD') { const n = { noteId: randomUUID(), version: 1, body: body.body, pinned: false, authorName: 'Synthetic Staff', mine: true, createdAt: at }; w.notes.push(n); data = { noteId: n.noteId }; }
      else { const n = w.notes.find((x) => x.noteId === body.noteId); if (!n || n.version !== body.expectedVersion) return json(route, 409, { code: 'PERSON_VERSION_CONFLICT' });
        n.version += 1; if (body.action === 'REMOVE') w.notes = w.notes.filter((x) => x !== n); else n.pinned = body.action === 'PIN'; data = { noteId: n.noteId }; }
    } else if (body.action === 'ADD') { const t = { taskId: randomUUID(), version: 1, title: body.title, priority: body.priority, status: 'OPEN', dueAt: body.dueAt, createdByName: 'Synthetic Staff', createdAt: at, closedAt: null }; w.tasks.push(t); data = { taskId: t.taskId }; }
    else { const t = w.tasks.find((x) => x.taskId === body.taskId); if (!t || t.version !== body.expectedVersion) return json(route, 409, { code: 'PERSON_VERSION_CONFLICT' });
      t.version += 1; t.status = body.action === 'DONE' ? 'DONE' : body.action === 'CANCEL' ? 'CANCELLED' : 'OPEN'; t.closedAt = t.status === 'OPEN' ? null : at; data = { taskId: t.taskId }; }
    data = { ...data, work: workOf(body.personId) }; state.seen.set(key, data);
    return json(route, 200, { data });
  }
  return json(route, 403, { code: 'FORBIDDEN' });
}

const probe = createServer(); await new Promise((done) => probe.listen(0, '127.0.0.1', done)); const port = probe.address().port; await new Promise((done) => probe.close(done));
const origin = `http://127.0.0.1:${port}`;
const session = { mode: 'OIDC', audience: 'contacts-browser-synthetic', secret: randomBytes(32).toString('hex') };
const server = spawn(join(webRoot, 'node_modules/.bin/next'), ['start', '--port', String(port), '--hostname', '127.0.0.1'], { cwd: webRoot, env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8',
  NODE_ENV: 'production', HON_DEPLOYMENT_ENVIRONMENT: 'preview', NEXT_TELEMETRY_DISABLED: '1', HON_API_BASE_URL: 'http://127.0.0.1:9', HON_AUTH_MODE: session.mode,
  HON_SESSION_AUDIENCE: session.audience, HON_SESSION_JWT_SECRET: session.secret }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = ''; server.stdout.on('data', (d) => { serverLog += d; }); server.stderr.on('data', (d) => { serverLog += d; });
for (let i = 0; i < 240; i += 1) { try { const r = await fetch(`${origin}/auth/login`); if (r.status < 500) break; } catch { /* starting */ } await new Promise((done) => setTimeout(done, 500)); }
const browser = await chromium.launch();
let current = null;
async function open(viewport, { language = 'en', mode = 'modern', scale = 1 } = {}) {
  theme = mode;
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: scale, reducedMotion: 'reduce' });
  await ctx.addCookies([{ name: HON_SESSION_COOKIE, value: issueSession({ externalSubject: 'contacts-synthetic-staff' }, session), url: origin, httpOnly: true, sameSite: 'Lax' }]);
  const localeScope = createHmac('sha256', session.secret).update(JSON.stringify(['hon-local-presentation-v1', session.mode, session.audience, 'contacts-synthetic-staff'])).digest('hex');
  await ctx.addCookies([{ name: design.localeCookieName(localeScope), value: encodeURIComponent(JSON.stringify({ ...design.DEFAULT_LOCALE, language })), url: origin, sameSite: 'Lax' }]);
  await ctx.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/')) return api(route);
    return route.continue();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (error) => report.pageErrors.push(String(error)));
  await page.goto(`${origin}/staff/people`);
  current = page;
  await page.getByTestId('contacts-table').waitFor();
  return { ctx, page };
}
async function check(name, work) { try { await work(); report.checks.push(name); } catch (error) { if (current) await current.screenshot({ path: join(results, `failure-${report.failures.length}.png`), fullPage: true }).catch(() => {}); report.failures.push(`${name}: ${error?.stack ?? error}`); } }
async function shot(page, name, fullPage = false) { await page.waitForTimeout(200); await page.screenshot({ path: join(results, `${name}.png`), fullPage }); report.screenshots.push(`${name}.png`); }

await check('table: full width, plan from the plan code, tags column; select three, Add tag, the tags show; Export CSV downloads', async () => {
  reset();
  const { ctx, page } = await open({ width: 1600, height: 1000 }, { mode: 'big-button', scale: 2 });
  const width = await page.locator('[data-hon-page-width="full"]').first().evaluate((el) => el.getBoundingClientRect().width);
  assert.ok(width > 1150, `Contacts is only ${width}px wide at 1600px`);
  const chris = page.getByTestId('contact-row').filter({ hasText: 'Chris Bennett' });
  await chris.getByText('Kids Karate', { exact: true }).waitFor();
  assert.equal(await page.getByText('No plan on file').count(), 0);
  await chris.getByText('VIP').waitFor();
  await shot(page, 'contacts-table-wide-en');
  for (const name of ['Chris Bennett', 'Mina Park', 'Ava Kim']) await page.getByLabel(`Select ${name}`).check();
  await page.getByTestId('contacts-bulk').getByText('3 selected').waitFor();
  await page.getByTestId('contacts-bulk').getByLabel('Tag').fill('Belt test');
  await shot(page, 'contacts-bulk-bar-en');
  await page.getByTestId('bulk-add-tag').click();
  await page.getByTestId('bulk-result').getByText('Added “Belt test”: 3 changed, 0 already set, 0 not changed.').waitFor();
  await page.getByTestId('contact-row').filter({ hasText: 'Mina Park' }).getByText('Belt test').waitFor();
  assert.deepEqual(state.tags.get(id(101)), ['VIP', 'Belt test']);
  await shot(page, 'contacts-bulk-tagged-en');
  const download = page.waitForEvent('download');
  await page.getByTestId('bulk-export').click();
  assert.equal((await download).suggestedFilename(), 'contacts.csv');
  const tagCommands = report.commands.filter((c) => c.command === 'contact.tag.add');
  assert.equal(tagCommands.length, 3); assert.ok(tagCommands.every((c) => c.key), 'each tag change carries its own key');
  assert.ok(report.commands.filter((c) => c.command === 'contact.tag.lookup').every((c) => !c.key), 'the lookup carries no key');
  await ctx.close();
});

await check('export: Export opens a column picker; Download reads the list and saves only the chosen columns', async () => {
  reset();
  const { ctx, page } = await open({ width: 1600, height: 1000 }, { scale: 2 });
  await page.getByTestId('contacts-export-open').click();
  const panel = page.getByTestId('contacts-export');
  await panel.getByText('Export contacts').waitFor();
  await panel.locator('[data-column="age"]').check();
  await panel.locator('[data-column="plan"]').uncheck();
  await shot(page, 'contacts-export-picker-en');
  const download = page.waitForEvent('download');
  await page.getByTestId('contacts-export-download').click();
  const file = await download;
  assert.match(file.suggestedFilename(), /^contacts-\d{4}-\d{2}-\d{2}\.csv$/);
  const text = (await (await import('node:fs/promises')).readFile(await file.path(), 'utf8')).replace(/^\uFEFF/, '');
  const [head, ...lines] = text.split('\r\n');
  assert.equal(head, '"Name","Type","Belt","Membership ends","Age","Tags","Email","Phone"');
  assert.equal(lines.length, NAMES.length);
  assert.ok(lines.some((l) => l.startsWith('"Chris Bennett","Student","Yellow"') && l.includes('"VIP"')), lines.join('\n'));
  await panel.getByTestId('contacts-export-result').getByText(`Downloaded ${NAMES.length} contacts.`).waitFor();
  await shot(page, 'contacts-export-done-en');
  assert.equal(report.commands.filter((c) => c.key).length, 0, 'export changes nothing (only keyless tag lookups)');
  await ctx.close();
});

await check('card: opens beside the table; Overview shows the plan and the Tags fold; add and remove a tag', async () => {
  reset();
  const { ctx, page } = await open({ width: 1600, height: 1000 }, { scale: 2 });
  await page.getByRole('button', { name: 'Chris Bennett' }).click();
  const panel = page.getByTestId('contact-panel');
  await panel.getByTestId('card-tags').getByText('VIP').waitFor();
  await panel.getByText('Kids Karate', { exact: true }).waitFor();
  assert.equal(await panel.getByText('No plan on file').count(), 0);
  await panel.getByTestId('card-tags').getByRole('textbox', { name: 'Tag' }).fill('Parent volunteer');
  await panel.getByTestId('card-tags').getByRole('button', { name: 'Add' }).click();
  await panel.getByTestId('card-tags').getByText('Parent volunteer').waitFor();
  await shot(page, 'contacts-card-tags-en');
  await panel.getByRole('button', { name: 'Remove tag VIP' }).click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="card-tags"]')?.textContent?.includes('VIP'));
  assert.deepEqual(state.tags.get(id(101)), ['Parent volunteer']);
  await ctx.close();
});

await check('card: Notes tab (add, pin, remove with a confirm), tasks above lead follow-ups (add, done), Overview shows the pinned note and next task', async () => {
  reset();
  const { ctx, page } = await open({ width: 1600, height: 1000 }, { scale: 2 });
  await page.getByRole('button', { name: 'Chris Bennett' }).click();
  const panel = page.getByTestId('contact-panel');
  await panel.getByTestId('card-work-summary').getByText('Prefers evening calls.', { exact: false }).waitFor();
  await panel.getByTestId('card-work-summary').getByText('Book the yellow belt test').waitFor();
  await shot(page, 'contacts-card-overview-work-en');
  await panel.locator('[data-tab="notes"]').click();
  const notes = panel.getByTestId('card-notes');
  await notes.getByRole('textbox', { name: 'New note' }).fill('Asked about the family discount for a second child.');
  await notes.getByRole('button', { name: 'Add note' }).click();
  await notes.getByText('Asked about the family discount for a second child.').waitFor();
  assert.equal(await notes.getByRole('textbox', { name: 'New note' }).inputValue(), '', 'the add box clears after saving');
  await notes.getByTestId('card-note').filter({ hasText: 'family discount' }).getByRole('button', { name: 'Pin to top' }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="card-note"][data-pinned="true"]').length === 2);
  await shot(page, 'contacts-card-notes-en');
  await notes.getByTestId('card-note').filter({ hasText: 'sparring' }).getByRole('button', { name: 'Remove' }).click();
  await notes.getByText('Remove this note?', { exact: false }).waitFor();
  await notes.getByRole('button', { name: 'Yes, remove' }).click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="card-notes"]')?.textContent?.includes('sparring'));
  await panel.locator('[data-tab="tasks"]').click();
  const tasks = panel.getByTestId('card-work-tasks');
  await tasks.getByRole('textbox', { name: 'Task' }).fill('Call Dana about the summer camp');
  await tasks.getByLabel('Priority').selectOption('LOW');
  await tasks.getByRole('button', { name: 'Add task' }).click();
  await tasks.getByText('Call Dana about the summer camp').waitFor();
  await tasks.getByTestId('card-task').filter({ hasText: 'Book the yellow belt test' }).getByRole('button', { name: 'Done' }).click();
  await tasks.getByTestId('card-task').filter({ hasText: 'Book the yellow belt test' }).getByRole('button', { name: 'Reopen' }).waitFor();
  await shot(page, 'contacts-card-tasks-en');
  const work = report.commands.filter((c) => c.path);
  assert.equal(work.length, 5); assert.ok(work.every((c) => c.key && c.command === 'school-person-record'), 'each change carries its own key and the person-record marker');
  await ctx.close();
});

await check('phone: Notes and tasks fit without sideways scroll', async () => {
  reset();
  const { ctx, page } = await open({ width: 390, height: 844 }, { mode: 'big-button' });
  await page.getByRole('button', { name: 'Chris Bennett' }).click();
  await page.locator('[data-tab="tasks"]').first().click();
  await page.getByTestId('card-work-tasks').getByText('Book the yellow belt test').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'page scrolls sideways at phone width');
  await shot(page, 'contacts-card-tasks-phone-en', true);
  await ctx.close();
});

for (const [mode, language] of [['big-button', 'ko'], ['modern', 'es']]) {
  await check(`${mode} in ${language}`, async () => {
    reset();
    const { ctx, page } = await open({ width: 1440, height: 900 }, { mode, language });
    await shot(page, `contacts-table-${mode}-${language}`);
    await ctx.close();
  });
}

await check('phone: no sideways page scroll; the table keeps name, type and plan', async () => {
  reset();
  const { ctx, page } = await open({ width: 390, height: 844 }, { mode: 'big-button' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'page scrolls sideways at phone width');
  assert.equal(await page.getByRole('columnheader', { name: 'Email' }).isVisible(), false);
  await page.getByLabel('Select Chris Bennett').check();
  await page.getByTestId('contacts-bulk').waitFor();
  await shot(page, 'contacts-table-phone-en', true);
  await ctx.close();
});

await browser.close(); server.kill();
if (report.pageErrors.length) report.failures.push(`page errors: ${report.pageErrors.join(' | ')}`);
await writeFile(join(results, 'contacts-table-browser-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ checks: report.checks, failures: report.failures, screenshots: report.screenshots.length }, null, 2));
if (report.failures.length) { console.error(seenPaths.filter((p) => /work|people\/notes|contacts\/0/.test(p)).join('\n')); console.error(seenPaths.slice(-30).join('\n')); console.error(serverLog.slice(-2000)); process.exit(1); }
