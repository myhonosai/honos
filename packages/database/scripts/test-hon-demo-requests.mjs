// Book-a-demo form and founder spots (0775), disposable database only (the 0243 communication delivery fixture). It proves:
// the runtime runs exactly the three entry points and has no table access; a demo request is re-validated here (exact keys,
// shapes, lengths, boxes) and becomes a WEBSITE_DEMO prospect in the first visible stage with EMAIL SERVICE consent and,
// only when ticked, EMAIL MARKETING and SMS SERVICE (with the disclosure version shown); a known email or phone gets the
// request on its prospect, an archived one reopens; a phone of another prospect stays on the request only; idempotency
// replays and refuses a changed body; the same email within 24 hours writes nothing; 5 per IP per hour and 100 per hour;
// evidence rows are immutable; the founder spots read gives capacity and remaining only; HQ marketing readers alone read a
// prospect's requests.
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const { Client } = pg;
for (const key of ['DATABASE_URL', 'HON_RUNTIME_DATABASE_URL']) if (!process.env[key]) throw new Error(`${key} is required for demo request tests.`);
if (Object.keys(process.env).some((key) => /^(?:OPENAI|ANTHROPIC|OPENROUTER|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS)(?:_|$)/i.test(key))) throw new Error('Provider credentials are forbidden.');
const local = (url) => {
  const parsed = new URL(url);
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || parsed.port !== '5432') throw new Error('Disposable localhost:5432 target required.');
  return { connectionString: url, ssl: false };
};
const admin = new Client(local(process.env.DATABASE_URL));
const runtime = new Client(local(process.env.HON_RUNTIME_DATABASE_URL));
let passed = 0;
const eq = (a, e, m) => { assert.deepEqual(a, e, m); passed += 1; };
const ok = (c, m) => { assert.ok(c, m); passed += 1; };
const K = () => randomUUID();
const one = async (client, sql, params) => (await client.query(sql, params)).rows[0];
const RUN = K().slice(0, 8);
const mail = (n) => `demo-${RUN}-${n}@example.test`;
const base = (n, over = {}) => ({ fullName: `Demo Person ${n}`, schoolName: `Demo Dojo ${n}`, email: mail(n), phone: null, studentsBand: 'FROM_50_TO_150',
  currentSoftware: 'Spark', note: 'Please call after 5pm', language: 'en', emailOptIn: false, textOptIn: false, disclosureVersion: 'demo-2026-12', ...over });
const submit = async (input, key = K(), ip = '203.0.113.7', ua = 'Fixture browser') =>
  (await one(runtime, 'SELECT hon.submit_hon_demo_request($1::jsonb,$2,$3,$4) r', [JSON.stringify(input), key, ip, ua])).r;
const prospectOf = (email) => one(admin, 'SELECT * FROM hon.hq_prospects WHERE email=$1', [email]);
const consents = async (id) => (await admin.query('SELECT channel, purpose, status, source, address, disclosure_version FROM hon.hq_prospect_consents WHERE prospect_id=$1 ORDER BY channel, purpose', [id])).rows;
const humans = Object.fromEntries(['hqOwner', 'stranger'].map((k) => [k, { id: K(), user: K(), subject: `demo-${k}-${K()}`, email: `${k}-${RUN}@example.test` }]));

async function cleanup() {
  await admin.query('BEGIN');
  try {
    for (const t of ['hon_demo_requests', 'hq_prospect_consents', 'hq_prospects']) await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
    const ids = (await admin.query("SELECT id FROM hon.hq_prospects WHERE email LIKE $1 OR phone_e164 LIKE '+1555%'", [`demo-${RUN}-%`])).rows.map((r) => r.id);
    await admin.query('DELETE FROM hon.hon_demo_requests WHERE prospect_id = ANY($1::uuid[]) OR email LIKE $2', [ids, `demo-${RUN}-%`]);
    await admin.query('DELETE FROM hon.hq_prospect_consents WHERE prospect_id = ANY($1::uuid[])', [ids]);
    await admin.query('DELETE FROM hon.hq_prospects WHERE id = ANY($1::uuid[])', [ids]);
    for (const t of ['hon_demo_requests', 'hq_prospect_consents', 'hq_prospects']) await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);
    const ps = Object.values(humans).map((h) => h.id), us = Object.values(humans).map((h) => h.user);
    await admin.query('DELETE FROM hon.hq_operator_grants WHERE principal_id=ANY($1::uuid[])', [ps]);
    await admin.query('DELETE FROM hon.principals WHERE id=ANY($1::uuid[])', [ps]);
    await admin.query('DELETE FROM hon.users WHERE id=ANY($1::uuid[])', [us]);
    await admin.query('COMMIT');
  } catch (error) { await admin.query('ROLLBACK'); throw error; }
}

await Promise.all([admin.connect(), runtime.connect()]);
try {
  // ---------- 0. posture ----------
  const has = async (sig) => (await one(runtime, "SELECT has_function_privilege(current_user,$1,'EXECUTE') a", ['hon.' + sig])).a;
  for (const sig of ['submit_hon_demo_request(jsonb,text,text,text)', 'read_hon_founder_spots()', 'read_hq_prospect_demo_requests(text,uuid)']) eq(await has(sig), true, `runtime runs ${sig}`);
  eq(await has('hon_demo_text(jsonb,integer)'), false, 'runtime cannot run the text helper');
  for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) eq((await one(runtime, 'SELECT has_table_privilege(current_user,$1,$2) a', ['hon.hon_demo_requests', priv])).a, false, `runtime ${priv}`);
  eq(await one(admin, "SELECT relrowsecurity r, relforcerowsecurity f FROM pg_class WHERE oid='hon.hon_demo_requests'::regclass"), { r: true, f: true }, 'forced RLS');
  for (const fn of ['submit_hon_demo_request', 'read_hon_founder_spots', 'read_hq_prospect_demo_requests'])
    eq((await one(admin, "SELECT prosecdef s FROM pg_proc WHERE oid=('hon.'||$1)::regproc", [fn])).s, true, `${fn} is SECURITY DEFINER`);
  await cleanup();

  // ---------- 1. founder spots ----------
  const spots = (await one(runtime, 'SELECT hon.read_hon_founder_spots() s')).s;
  const pool = (await one(admin, 'SELECT hon.saas_founder_pool_json() j')).j;
  eq(Object.keys(spots).sort(), ['capacity', 'remaining'], 'only capacity and remaining');
  eq(spots, { capacity: pool.capacity, remaining: pool.remaining }, 'the 0279 pool numbers');
  eq(spots.capacity, 50, '50 founder spots');

  // ---------- 2. validation ----------
  for (const [label, input] of [
    ['extra key', { ...base(0), extra: 1 }], ['no name', base(0, { fullName: '  ' })], ['angle bracket', base(0, { schoolName: 'Dojo <b>' })],
    ['bad email', base(0, { email: 'not-an-email' })], ['bad phone', base(0, { phone: '5551234' })], ['text box without phone', base(0, { textOptIn: true })],
    ['bad band', base(0, { studentsBand: 'LOTS' })], ['bad language', base(0, { language: 'fr' })], ['box not boolean', base(0, { emailOptIn: 'yes' })],
    ['long note', base(0, { note: 'x'.repeat(501) })], ['bad disclosure', base(0, { disclosureVersion: 'Demo 1' })], ['not an object', []]])
    eq(await submit(input), 'invalid', `refused: ${label}`);
  eq(await submit(base(0), 'short'), 'invalid', 'refused: short key');
  eq((await one(admin, 'SELECT count(*)::int n FROM hon.hon_demo_requests WHERE email LIKE $1', [`demo-${RUN}-%`])).n, 0, 'nothing written by refusals');

  // ---------- 3. a new prospect ----------
  const firstStage = (await one(admin, 'SELECT id FROM hon.hq_prospect_stages WHERE NOT hidden ORDER BY position LIMIT 1')).id;
  const key1 = K();
  eq(await submit(base(1, { email: `  Demo-${RUN}-1@Example.TEST `, phone: '+15550000001', emailOptIn: true, textOptIn: true }), key1), 'accepted', 'accepted');
  let p1 = await prospectOf(mail(1));
  eq([p1.source, p1.status, p1.stage_id, p1.full_name, p1.school_name, p1.phone_e164], ['WEBSITE_DEMO', 'ACTIVE', firstStage, 'Demo Person 1', 'Demo Dojo 1', '+15550000001'], 'a WEBSITE_DEMO prospect in the first stage, email lower-cased');
  eq((await consents(p1.id)).map((c) => [c.channel, c.purpose, c.status, c.source, c.disclosure_version]),
    [['EMAIL', 'MARKETING', 'OPTED_IN', 'SIGN_UP_FORM', 'demo-2026-12'], ['EMAIL', 'SERVICE', 'OPTED_IN', 'SIGN_UP_FORM', 'demo-2026-12'], ['SMS', 'SERVICE', 'OPTED_IN', 'SIGN_UP_FORM', 'demo-2026-12']],
    'email service, email marketing and text service consent with the disclosure version');
  const r1 = await one(admin, 'SELECT * FROM hon.hon_demo_requests WHERE prospect_id=$1', [p1.id]);
  eq([r1.students_band, r1.current_software, r1.note, r1.language, r1.client_ip, r1.user_agent], ['FROM_50_TO_150', 'Spark', 'Please call after 5pm', 'en', '203.0.113.7', 'Fixture browser'], 'request details and consent proof');
  eq(await submit(base(1, { email: `  Demo-${RUN}-1@Example.TEST `, phone: '+15550000001', emailOptIn: true, textOptIn: true }), key1), 'accepted', 'same key and body replays');
  eq(await submit(base(1, { note: 'changed' }), key1), 'invalid', 'same key with another body is refused');
  eq(await submit(base(1, { note: 'Second ask' })), 'accepted', 'same email within 24 hours is accepted');
  eq((await one(admin, 'SELECT count(*)::int n FROM hon.hon_demo_requests WHERE prospect_id=$1', [p1.id])).n, 1, '...and writes nothing');

  // Boxes unticked: email service only.
  eq(await submit(base(2)), 'accepted', 'second person');
  const p2 = await prospectOf(mail(2));
  eq((await consents(p2.id)).map((c) => [c.channel, c.purpose]), [['EMAIL', 'SERVICE']], 'unticked boxes record email service only');

  // ---------- 4. known prospects ----------
  // A known phone with a new email: the request joins that prospect; no consent is recorded for an email it does not hold.
  eq(await submit(base(3, { phone: '+15550000001', textOptIn: true }), K(), '203.0.113.8'), 'accepted', 'known phone');
  eq((await one(admin, 'SELECT count(*)::int n FROM hon.hon_demo_requests WHERE prospect_id=$1', [p1.id])).n, 2, 'joined the phone owner');
  eq(await prospectOf(mail(3)), undefined, 'no second prospect for that phone');
  eq((await consents(p1.id)).filter((c) => c.address === mail(3)).length, 0, 'no consent for an email the prospect does not hold');
  // An archived prospect that asks again after the 24-hour window is reopened in the first stage. Its email wins over a phone
  // that belongs to another prospect; that phone stays on the request row only and earns no text consent.
  await admin.query('BEGIN');
  for (const t of ['hq_prospects', 'hon_demo_requests']) await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
  await admin.query("UPDATE hon.hq_prospects SET status='ARCHIVED', closed_outcome='LOST', stage_id=NULL, version=version+1 WHERE id=$1", [p2.id]);
  await admin.query("UPDATE hon.hon_demo_requests SET created_at = created_at - interval '2 days' WHERE prospect_id=$1", [p2.id]);
  for (const t of ['hq_prospects', 'hon_demo_requests']) await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);
  await admin.query('COMMIT');
  const archived = await prospectOf(mail(2));
  eq(await submit(base(2, { phone: '+15550000001', textOptIn: true, note: 'Back again' }), K(), '203.0.113.9'), 'accepted', 'archived prospect asks again later');
  const p2b = await prospectOf(mail(2));
  eq([p2b.status, p2b.closed_outcome, p2b.stage_id, p2b.version, p2b.phone_e164], ['ACTIVE', null, firstStage, archived.version + 1, null], 'reopened in the first stage, phone not taken from the other prospect');
  eq((await one(admin, "SELECT phone_e164 FROM hon.hon_demo_requests WHERE prospect_id=$1 AND note='Back again'", [p2.id])).phone_e164, '+15550000001', 'the phone stays on the request');
  eq((await consents(p2.id)).filter((c) => c.channel === 'SMS').length, 0, 'no text consent for a phone the prospect does not hold');
  eq((await one(admin, 'SELECT count(*)::int n FROM hon.hon_demo_requests WHERE prospect_id=$1', [p1.id])).n, 2, 'the phone owner got nothing new');

  // ---------- 4b. a form tick never reverses an opt-out ----------
  // p1 texted STOP (any SMS opt-out stops every text) and unsubscribed from email news; someone typing the same email and phone
  // two days later with both boxes ticked is accepted, the ticks stay on the request row, and both answers stay OPTED_OUT.
  const latest = async (id, channel, purpose) => (await one(admin, `SELECT status FROM hon.hq_prospect_consents WHERE prospect_id=$1 AND channel=$2 AND purpose=$3
    ORDER BY captured_at DESC, recorded_at DESC, id DESC LIMIT 1`, [id, channel, purpose]))?.status;
  await admin.query(`INSERT INTO hon.hq_prospect_consents (prospect_id, channel, purpose, status, source, address, captured_at, recorded_at) VALUES
    ($1,'SMS','MARKETING','OPTED_OUT','RECIPIENT','+15550000001',clock_timestamp(),clock_timestamp()),
    ($1,'EMAIL','MARKETING','OPTED_OUT','RECIPIENT',$2,clock_timestamp(),clock_timestamp())`, [p1.id, mail(1)]);
  await admin.query('BEGIN');
  await admin.query('ALTER TABLE hon.hon_demo_requests DISABLE TRIGGER USER');
  await admin.query("UPDATE hon.hon_demo_requests SET created_at = created_at - interval '2 days' WHERE prospect_id=$1", [p1.id]);
  await admin.query('ALTER TABLE hon.hon_demo_requests ENABLE TRIGGER USER');
  await admin.query('COMMIT');
  const before = (await consents(p1.id)).length;
  eq(await submit(base(1, { phone: '+15550000001', emailOptIn: true, textOptIn: true, note: 'Opted out before' }), K(), '203.0.113.10'), 'accepted', 'opted-out prospect asks again with both boxes ticked');
  eq([await latest(p1.id, 'SMS', 'SERVICE'), await latest(p1.id, 'SMS', 'MARKETING'), await latest(p1.id, 'EMAIL', 'MARKETING')],
    ['OPTED_IN', 'OPTED_OUT', 'OPTED_OUT'], 'STOP and unsubscribe stand (no new SMS or email-marketing opt-in)');
  eq((await consents(p1.id)).length, before + 1, 'only the email service answer was added');
  eq(await one(admin, "SELECT email_opt_in e, text_opt_in t FROM hon.hon_demo_requests WHERE prospect_id=$1 AND note='Opted out before'", [p1.id]), { e: true, t: true }, 'the ticks stay on the request row');

  // ---------- 5. limits ----------
  for (let i = 0; i < 5; i += 1) eq(await submit(base(100 + i), K(), '198.51.100.20'), 'accepted', `ip ${i + 1} of 5`);
  eq(await submit(base(106), K(), '198.51.100.20'), 'rate-limited', 'sixth from one IP in an hour');
  eq(await submit(base(106), K(), '198.51.100.21'), 'accepted', 'another IP still accepted');
  const inHour = (await one(admin, "SELECT count(*)::int n FROM hon.hon_demo_requests WHERE created_at > clock_timestamp() - interval '1 hour'")).n;
  await admin.query('BEGIN');
  try {
    await admin.query('ALTER TABLE hon.hon_demo_requests DISABLE TRIGGER USER');
    for (let i = inHour; i < 100; i += 1) {
      const pid = (await one(admin, "INSERT INTO hon.hq_prospects(full_name,email,source,status,created_at,updated_at) VALUES('Bulk',$1,'WEBSITE_DEMO','ACTIVE',date_trunc('milliseconds',clock_timestamp()),date_trunc('milliseconds',clock_timestamp())) RETURNING id", [`demo-${RUN}-bulk${i}@example.test`])).id;
      await admin.query("INSERT INTO hon.hon_demo_requests(prospect_id,full_name,school_name,email,language,email_opt_in,text_opt_in,disclosure_version,idempotency_key,fingerprint) VALUES($1,'Bulk','Bulk',$2,'en',false,false,'demo-2026-12',$3,repeat('a',64))",
        [pid, `demo-${RUN}-bulk${i}@example.test`, K()]);
    }
    const r = (await one(admin, 'SELECT hon.submit_hon_demo_request($1::jsonb,$2,$3,$4) r', [JSON.stringify(base(200)), K(), '198.51.100.99', null])).r;
    eq(r, 'rate-limited', '100 per hour overall');
  } finally { await admin.query('ROLLBACK'); }

  // ---------- 6. evidence is immutable ----------
  await assert.rejects(admin.query('UPDATE hon.hon_demo_requests SET note=$2 WHERE prospect_id=$1', [p1.id, 'x'])); ok(true, 'requests cannot be changed');
  await assert.rejects(admin.query('DELETE FROM hon.hon_demo_requests WHERE prospect_id=$1', [p1.id])); ok(true, 'requests cannot be deleted');

  // ---------- 7. HQ read ----------
  await admin.query('BEGIN');
  for (const h of Object.values(humans)) {
    await admin.query('INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)', [h.user, h.subject, h.email, 'Fixture person']);
    await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER','Fixture person',true)", [h.id, h.user]);
  }
  await admin.query("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '1 hour')", [humans.hqOwner.id]);
  await admin.query('COMMIT');
  const read = async (who, id) => (await one(runtime, 'SELECT hon.read_hq_prospect_demo_requests($1,$2::uuid) d', [humans[who].subject, id])).d;
  const mine = await read('hqOwner', p1.id);
  eq(mine.requests.length, 3, 'HQ owner reads all three requests on the prospect');
  eq(Object.keys(mine.requests[0]).sort(), ['createdAt', 'currentSoftware', 'email', 'emailOptIn', 'fullName', 'language', 'note', 'phone', 'schoolName', 'studentsBand', 'textOptIn'], 'no ip or user agent in the HQ read');
  await assert.rejects(read('stranger', p1.id), (e) => e.code === '42501'); ok(true, 'non-HQ refused');
  await assert.rejects(read('hqOwner', K()), (e) => e.code === 'P0002'); ok(true, 'unknown prospect');

  await cleanup();
  console.log(`PASS: book-a-demo requests and founder spots (0775): ${passed} checks.`);
} catch (error) {
  await cleanup().catch(() => {});
  throw error;
} finally {
  await Promise.allSettled([admin.end(), runtime.end()]);
}
