/** School website chat acceptance (0734): Chromium -> production Next -> the real Nest API (dist/main.js) -> the guarded
 *  disposable communication delivery PostgreSQL fixture. A SYNTHETIC school's published website has a Chat section; a
 *  visitor opens the bubble, starts a chat, a staff member answers from the inbox API, the answer appears in the bubble,
 *  and the chat carries on after a reload, on computer and phone. Nothing is sent anywhere. Local only:
 *  HON_WEB_CHAT_BROWSER_LOCAL=1, built apps/api and apps/web, and Chromium. Screenshots go to HON_WEB_CHAT_SHOTS. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

assert.equal(process.env.HON_WEB_CHAT_BROWSER_LOCAL, '1');
const owner = new URL(process.env.DATABASE_URL ?? ''), runtime = new URL(process.env.HON_RUNTIME_DATABASE_URL ?? '');
for (const [u, user] of [[owner, 'hon_comm_delivery_owner'], [runtime, 'hon_comm_delivery_runtime']]) {
  assert.equal(u.hostname, 'localhost'); assert.equal(u.pathname, '/hon_comm_delivery_validation'); assert.equal(u.username, user);
}
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const req = createRequire(join(repo, 'apps/api/package.json'));
const { issueSession, HON_SESSION_COOKIE } = req('@hon/auth');
const { SIGNUP_CONFIRMATION } = req('@hon/contracts');
const { chromium } = createRequire(process.env.HON_BROWSER_TOOLS ? join(process.env.HON_BROWSER_TOOLS, 'package.json') : join(repo, 'package.json'))('playwright');
const shots = process.env.HON_WEB_CHAT_SHOTS ?? join(repo, '.web-chat-shots'); mkdirSync(shots, { recursive: true });
const WEB = 'http://127.0.0.1:3000', API = 'http://127.0.0.1:3001';
const session = { mode: 'OIDC', audience: 'web-chat-browser', secret: randomBytes(32).toString('hex') };
const common = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8', HON_AUTH_MODE: 'OIDC', HON_SESSION_AUDIENCE: session.audience, HON_SESSION_JWT_SECRET: session.secret,
  HON_SESSION_VERIFIED_EMAIL_ENABLED: 'true', HON_PUBLIC_ORIGIN: WEB, HON_DEPLOYMENT_ENVIRONMENT: 'preview' };
const admin = new pg.Client({ connectionString: owner.toString(), ssl: false }), restricted = new pg.Client({ connectionString: runtime.toString(), ssl: false });
const q = async (sql, args = []) => (await admin.query(sql, args)).rows;
const children = [];
const start = (cmd, args, cwd, env, ready) => new Promise((ok, fail) => {
  const c = spawn(cmd, args, { cwd, env: { ...common, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(c);
  let log = ''; const t = setTimeout(() => fail(new Error('start timeout: ' + log.slice(-2000))), 60000);
  const on = d => { log += d; if (ready.test(log)) { clearTimeout(t); ok(c); } };
  c.stdout.on('data', on); c.stderr.on('data', on); c.on('exit', code => { clearTimeout(t); fail(new Error(`${cmd} exited ${code}: ${log.slice(-2000)}`)); });
});
const step = name => console.log('PASS WEB CHAT BROWSER ' + name);
const palette = { primary: '#14213d', accent: '#fca311', background: '#ffffff', surface: '#f1f1f1', text: '#111111' };
const doc = { schemaVersion: 1, theme: { template: 'BOLD_POWERFUL', font: 'BOLD', logoUrl: '', palette }, pages: [
  { slug: 'home', kind: 'HOME', title: 'Home', inNav: true, seo: { title: 'Synthetic Tiger Dojo', description: '' }, campaignId: null, sections: [
    { id: 'hero', type: 'HERO', props: { heading: 'Confidence for every kid', subheading: 'Karate classes for ages 4 to adult.', ctaLabel: 'Book a free class', ctaHref: '/contact', imageUrl: '', layout: 'CENTER' } },
    { id: 'faq', type: 'FAQ', props: { heading: 'Questions', items: [{ question: 'What should my child wear?', answer: 'Comfortable clothes. We lend a uniform.' }] } }] },
  { slug: 'contact', kind: 'CUSTOM', title: 'Contact', inNav: true, seo: { title: 'Contact', description: '' }, campaignId: null, sections: [
    { id: 'chat', type: 'CHAT', props: { heading: 'Chat with Tiger Dojo', body: 'Hi! Ask us about classes, times or a free trial.' } }] }] };

try {
  await Promise.all([admin.connect(), restricted.connect()]);
  await q("UPDATE hon.hon_os_signup_program SET status='TEST_MODE',recorded_at=clock_timestamp() WHERE program_id=1");
  const terms = (await q('SELECT id FROM hon.hon_os_signup_terms_versions ORDER BY version DESC LIMIT 1'))[0].id;
  const subject = 'oidc:web-chat-browser:' + randomUUID(), email = `owner-${randomUUID()}@example.invalid`;
  const school = (await restricted.query('SELECT hon.register_hon_os_school($1,$2,$3::jsonb,$4) data', [subject, email,
    { ownerName: 'Synthetic Owner', schoolName: 'Synthetic Tiger Dojo', legalName: 'Synthetic Tiger LLC', timezone: 'America/Chicago', termsVersionId: terms, confirmation: SIGNUP_CONFIRMATION }, randomUUID()])).rows[0].data;
  await q("UPDATE hon.organization_entitlements SET tier='COMPLETE',status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL,updated_at=clock_timestamp() WHERE organization_id=$1", [school.organizationId]);
  const principal = (await q('SELECT p.id FROM hon.users u JOIN hon.principals p ON p.user_id=u.id WHERE u.external_subject=$1', [subject]))[0].id;
  const slug = 'tiger-' + randomUUID().slice(0, 8);
  // The owner's publish, stood in by the owner connection (the builder itself is proven by test-school-website-browser.mjs).
  const w = (await q("INSERT INTO hon.school_websites(organization_id,school_id,public_slug,name,draft_document,created_by_principal_id) VALUES($1,$2,$3,'Synthetic site',$4,$5) RETURNING id",
    [school.organizationId, school.schoolId, slug, doc, principal]))[0];
  await q("INSERT INTO hon.school_website_versions(website_id,organization_id,school_id,version,source,document,note,actor_principal_id,request_id) VALUES($1,$2,$3,1,'PUBLISH',$4,'',$5,$6)",
    [w.id, school.organizationId, school.schoolId, doc, principal, randomUUID()]);
  await q("UPDATE hon.school_websites SET status='PUBLISHED',published_version=1,draft_revision=draft_revision+1 WHERE id=$1", [w.id]);

  await start('node', ['dist/main.js'], join(repo, 'apps/api'), { HON_RUNTIME_DATABASE_URL: runtime.toString(), HON_API_PORT: '3001' }, /startup\.listening/);
  await start('node', ['node_modules/next/dist/bin/next', 'start', '-p', '3000', '-H', '127.0.0.1'], join(repo, 'apps/web'), { HON_API_BASE_URL: API, NODE_ENV: 'production' }, /Ready in|started server/i);
  const cookie = issueSession({ externalSubject: subject, email, emailVerified: true }, { ...session, emitVerifiedEmail: true }, Math.floor(Date.now() / 1000));
  const staff = async (path, init = {}) => {
    const r = await fetch(WEB + '/api/v1/organizations/' + school.organizationId + '/schools/' + school.schoolId + '/conversations' + path, { ...init,
      headers: { cookie: `${HON_SESSION_COOKIE}=${cookie}`, origin: WEB, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin', 'sec-fetch-dest': 'empty', ...(init.headers ?? {}) } });
    const text = await r.text(); assert(r.status === 200 || r.status === 201, r.status + ' ' + text); return JSON.parse(text).data;
  };
  step('synthetic school with a published website holding a Chat section; real API and production web up');

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${WEB}/sites/${slug}`);
  const bubble = page.getByRole('button', { name: 'Chat with Tiger Dojo' });
  await bubble.waitFor();
  await page.screenshot({ path: join(shots, 'desktop-1-bubble.png') });
  await bubble.click();
  const panel = page.getByRole('dialog', { name: 'Chat with Tiger Dojo' });
  await panel.getByText('Hi! Ask us about classes, times or a free trial.').waitFor();
  await panel.getByLabel('First name').fill('Sam');
  await panel.getByLabel('Email').fill('sam.visitor@example.invalid');
  await panel.getByLabel('Message').fill('Do you have kids classes on Saturday mornings?');
  await page.screenshot({ path: join(shots, 'desktop-2-start-form.png') });
  await panel.getByRole('button', { name: 'Start chat' }).click();
  await panel.getByText('Do you have kids classes on Saturday mornings?').waitFor();
  await panel.getByLabel('Your message').waitFor();
  step('a visitor opens the bubble on the home page and starts a chat with a name, an email and a message');

  const list = await staff('');
  const row = list.conversations.find(c => c.channel === 'WEB_CHAT');
  assert(row); assert.equal(row.contactName, 'Sam');
  await staff('/' + row.conversationId + '/replies', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-hon-human-command': 'conversation.reply' },
    body: JSON.stringify({ expectedVersion: row.version, body: 'Yes! Little Tigers meets Saturdays at 10am. Want to try a free class this week?' }) });
  await panel.getByText('Little Tigers meets Saturdays at 10am').waitFor({ timeout: 15000 });
  await page.screenshot({ path: join(shots, 'desktop-3-reply.png') });
  step('the chat is in the inbox under the visitor name; the staff reply shows in the bubble within one poll');

  await panel.getByLabel('Your message').fill('Great, Thursday works for us.');
  await panel.getByLabel('Your message').press('Enter');
  await panel.getByText('Great, Thursday works for us.').waitFor();
  await page.goto(`${WEB}/sites/${slug}/contact`);
  await page.getByRole('button', { name: 'Chat with Tiger Dojo' }).click();
  await page.getByRole('dialog').getByText('Great, Thursday works for us.').waitFor();
  step('Enter sends; after moving to another page the same chat carries on');

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const mobile = await phone.newPage(); mobile.on('pageerror', e => errors.push(e.message));
  await mobile.goto(`${WEB}/sites/${slug}`);
  await mobile.getByRole('button', { name: 'Chat with Tiger Dojo' }).waitFor();
  await mobile.screenshot({ path: join(shots, 'phone-1-bubble.png') });
  const box = await mobile.getByRole('button', { name: 'Chat with Tiger Dojo' }).boundingBox();
  assert(box && box.x + box.width <= 390 && box.y + box.height <= 844 - 70, 'the bubble sits above the phone action bar');
  await mobile.getByRole('button', { name: 'Chat with Tiger Dojo' }).click();
  await mobile.getByRole('dialog').getByLabel('First name').waitFor();
  const panelBox = await mobile.getByRole('dialog').boundingBox();
  assert(panelBox && panelBox.x >= 0 && panelBox.x + panelBox.width <= 390, 'the panel fits the phone width');
  await mobile.screenshot({ path: join(shots, 'phone-2-panel.png') });
  step('on a phone the bubble sits above the action bar and the panel fits the screen');
  assert.deepEqual(errors, []);
  await browser.close();
  console.log('School website chat browser acceptance passed; screenshots in ' + shots);
} finally {
  for (const c of children) c.kill('SIGTERM');
  await Promise.allSettled([admin.end(), restricted.end()]);
}
