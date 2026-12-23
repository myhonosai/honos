// Lead score (0821), disposable database only (the 0243 communication delivery fixture).
// It proves: hon.crm_lead_score is internal (no role, not even the runtime, may run it; the board read calls it), every rule
// adds its points (source, phone, email, replied after the lead came in, upcoming trial, attended trial, missed last trial with
// nothing booked since, age, text opt-out), the total is held between 0 and 100, reasons come with their points (largest first),
// data of another school never counts, a missing lead scores null, the board card carries the score for OPEN leads only, and the
// canonical 011 block passes and refuses a grant or a changed body.
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const { Client } = pg;
for (const key of ['DATABASE_URL', 'HON_RUNTIME_DATABASE_URL']) if (!process.env[key]) throw new Error(`${key} is required for lead score tests.`);
if (Object.keys(process.env).some((key) => /^(?:OPENAI|ANTHROPIC|OPENROUTER|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS)(?:_|$)/i.test(key))) throw new Error('Provider credentials are forbidden.');
const local = (url) => {
  const parsed = new URL(url);
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || parsed.port !== '5432') throw new Error('Disposable localhost:5432 target required.');
  return { connectionString: url, ssl: false };
};
const admin = new Client(local(process.env.DATABASE_URL));
const runtime = new Client(local(process.env.HON_RUNTIME_DATABASE_URL));
let passed = 0;
const eq = (actual, expected, message) => { assert.deepEqual(actual, expected, message); passed += 1; };
const one = async (client, sql, params) => (await client.query(sql, params)).rows[0];

await Promise.all([admin.connect(), runtime.connect()]);
try {
  // ---------- posture ----------
  const sig = 'hon.crm_lead_score(uuid)';
  eq((await one(runtime, "SELECT has_function_privilege(current_user,$1,'EXECUTE') a", [sig])).a, false, 'runtime cannot run the score helper');
  eq((await one(admin, "SELECT has_function_privilege('public',$1,'EXECUTE') a", [sig])).a, false, 'PUBLIC cannot run the score helper');
  eq((await one(runtime, "SELECT has_function_privilege(current_user,'hon.read_crm_pipeline_board(text,uuid,text)','EXECUTE') a")).a, true, 'runtime still reads the board');
  const board = (await one(admin, "SELECT prosrc FROM pg_proc WHERE oid='hon.read_crm_pipeline_board(text,uuid,text)'::regprocedure")).prosrc;
  eq(board.includes("'score',CASE WHEN l.status='OPEN' THEN hon.crm_lead_score(l.id) END"), true, 'board card carries the score for OPEN leads only');
  const canonical = await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
  const block = canonical.split('-- Lead score exact verification (0821)')[1]?.split('-- End lead score exact verification.')[0]?.replace(/^[^\n]*\n/, '');
  if (!block) throw new Error('Missing canonical 0821 verification.');
  await admin.query(block); eq(true, true, 'canonical 011 block passes');
  const runtimeRole = (await one(runtime, 'SELECT current_user r')).r;
  for (const bad of [`GRANT EXECUTE ON FUNCTION ${sig} TO ${runtimeRole}`,
    "CREATE OR REPLACE FUNCTION hon.crm_lead_score(p_lead uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, hon AS $$ SELECT jsonb_build_object('score',100,'reasons','[]'::jsonb) $$"]) {
    await admin.query('BEGIN');
    try { await admin.query(bad); await assert.rejects(admin.query(block), /Lead score/, bad); eq(true, true, `canonical block refuses: ${bad.slice(0, 50)}`); }
    finally { await admin.query('ROLLBACK'); }
  }

  // ---------- rules (one admin transaction, rolled back) ----------
  await admin.query('BEGIN');
  for (const t of ['crm_leads', 'people', 'crm_appointments', 'school_conversations', 'communication_consents']) {
    for (const { conname } of (await admin.query("SELECT conname FROM pg_constraint WHERE conrelid=('hon.'||$1)::regclass AND contype IN ('f','c')", [t])).rows)
      await admin.query(`ALTER TABLE hon.${t} DROP CONSTRAINT ${conname}`);
    for (const { tgname } of (await admin.query("SELECT tgname FROM pg_trigger WHERE tgrelid=('hon.'||$1)::regclass AND NOT tgisinternal", [t])).rows)
      await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER "${tgname}"`);
  }
  const org = randomUUID(), school = randomUUID(), otherSchool = randomUUID();
  const lead = async ({ source = 'IMPORT', phone = null, email = null, age = '10 days', at = school, attribution = {} } = {}) => {
    const id = randomUUID(), person = randomUUID();
    await admin.query('INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,phone_e164,email) VALUES($1,$2,$3,$4,$5,$6,$7)', [person, org, at, 'Synthetic', 'Lead', phone, email]);
    await admin.query(`INSERT INTO hon.crm_leads(id,organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,source_code,attribution,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$9::jsonb,now()-$8::interval)`, [id, org, at, person, randomUUID(), randomUUID(), source, age, JSON.stringify(attribution)]);
    return { id, person };
  };
  const trial = (l, status, when, at = school) => admin.query(`INSERT INTO hon.crm_appointments(organization_id,school_id,crm_lead_id,appointment_type,status,starts_at,ends_at,created_by_principal_id)
    VALUES($1,$2,$3,'TRIAL',$4::hon.crm_appointment_status,now()+$5::interval,now()+$5::interval+interval '1 hour',$6)`, [org, at, l.id, status, when, randomUUID()]);
  const inbound = (l, when, at = school) => admin.query(`INSERT INTO hon.school_conversations(organization_id,school_id,channel,contact_address,person_id,last_inbound_at,last_message_at)
    VALUES($1,$2,'SMS',$3,$4,date_trunc('milliseconds',now()+$5::interval),date_trunc('milliseconds',now()+$5::interval))`, [org, at, `+1310555${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`, l.person, when]);
  const score = async (l) => (await one(admin, 'SELECT hon.crm_lead_score($1) s', [l.id])).s;
  const points = (s) => Object.fromEntries(s.reasons.map((r) => [r.code, r.points]));

  // An imported lead with nothing else, 10 days old: no points at all.
  eq(await score(await lead()), { score: 0, reasons: [] }, 'import, no contact, 10 days: 0 with no reasons');
  // A CSV import keeps the file's free-text source but is marked attribution.migration: still no source points.
  for (const source of ['Referral', null]) eq(await score(await lead({ source, attribution: { migration: { batchId: randomUUID() } } })), { score: 0, reasons: [] }, `csv import with source ${source}: 0`);
  // Each source.
  for (const [source, code, pts] of [['WALK_IN_KIOSK', 'SOURCE_STRONG', 20], ['FAMILY_APP', 'SOURCE_STRONG', 20], ['FAMILY_REFERRAL', 'SOURCE_STRONG', 20],
    ['PUBLIC_API', 'SOURCE_DIRECT', 12], ['WEB_CHAT', 'SOURCE_DIRECT', 12], ['MISSED_CALL', 'SOURCE_DIRECT', 12], ['CONVERSATION_SMS', 'SOURCE_DIRECT', 12],
    ['GOOGLE_ADS', 'SOURCE_AD', 8], ['ZERNIO_META', 'SOURCE_AD', 8], ['facebook', 'SOURCE_OTHER', 5], [null, 'SOURCE_OTHER', 5]])
    eq(await score(await lead({ source })), { score: pts, reasons: [{ code, points: pts }] }, `source ${source}`);
  // Contact and age.
  eq(points(await score(await lead({ phone: '+13105550100', email: 'a@example.test' }))), { HAS_PHONE: 10, HAS_EMAIL: 5 }, 'phone +10, email +5');
  eq((await score(await lead({ age: '1 hour' }))).score, 15, 'added in the last 2 days +15');
  eq((await score(await lead({ age: '5 days' }))).score, 8, 'added in the last 7 days +8');
  eq(points(await score(await lead({ source: 'PUBLIC_API', age: '40 days' }))), { SOURCE_DIRECT: 12, OLD: -10 }, 'over 30 days -10');
  // Replied: only after the lead came in, and only at this school.
  const replied = await lead(); await inbound(replied, '-1 day');
  eq(points(await score(replied)), { REPLIED: 20 }, 'a text from the person after the lead came in +20');
  const before = await lead(); await inbound(before, '-20 days');
  eq((await score(before)).score, 0, 'a text from before the lead does not count');
  const elsewhere = await lead(); await inbound(elsewhere, '-1 day', otherSchool);
  eq((await score(elsewhere)).score, 0, 'a text to another school does not count');
  // Trials.
  const booked = await lead(); await trial(booked, 'SCHEDULED', '2 days');
  eq(points(await score(booked)), { TRIAL_BOOKED: 20 }, 'upcoming trial +20');
  const attended = await lead(); await trial(attended, 'COMPLETED', '-2 days');
  eq(points(await score(attended)), { TRIAL_ATTENDED: 30 }, 'attended a trial +30');
  const missed = await lead({ source: 'PUBLIC_API', phone: '+13105550101' }); await trial(missed, 'NO_SHOW', '-1 day');
  eq(await score(missed), { score: 7, reasons: [{ code: 'SOURCE_DIRECT', points: 12 }, { code: 'HAS_PHONE', points: 10 }, { code: 'TRIAL_MISSED', points: -15 }] },
    'missed the last trial -15, reasons largest first');
  const rebooked = await lead(); await trial(rebooked, 'NO_SHOW', '-3 days'); await trial(rebooked, 'SCHEDULED', '1 day');
  eq(points(await score(rebooked)), { TRIAL_BOOKED: 20 }, 'a missed trial with a new one booked is not counted');
  const cancelledAfter = await lead(); await trial(cancelledAfter, 'NO_SHOW', '-3 days'); await trial(cancelledAfter, 'CANCELLED', '-1 day');
  eq(points(await score(cancelledAfter)), { TRIAL_MISSED: -15 }, 'a cancelled trial after the miss does not hide it');
  const showedAfter = await lead(); await trial(showedAfter, 'NO_SHOW', '-3 days'); await trial(showedAfter, 'COMPLETED', '-1 day');
  eq(points(await score(showedAfter)), { TRIAL_ATTENDED: 30 }, 'an attended trial after the miss replaces it');
  const otherTrial = await lead(); await trial(otherTrial, 'COMPLETED', '-1 day', otherSchool);
  eq((await score(otherTrial)).score, 0, 'a trial recorded at another school does not count');
  // Opt-out and the floor / ceiling.
  const optedOut = await lead({ phone: '+13105550102' });
  await admin.query(`INSERT INTO hon.communication_consents(organization_id,school_id,person_id,channel,status,source,captured_at,updated_by_principal_id)
    VALUES($1,$2,$3,'SMS','OPTED_OUT','STAFF',now(),$4)`, [org, school, optedOut.person, randomUUID()]);
  eq(await score(optedOut), { score: 0, reasons: [{ code: 'HAS_PHONE', points: 10 }, { code: 'TEXT_OPTED_OUT', points: -15 }] }, 'opted out -15, never below 0');
  const hot = await lead({ source: 'WALK_IN_KIOSK', phone: '+13105550103', email: 'hot@example.test', age: '1 hour' });
  await inbound(hot, '-10 minutes'); await trial(hot, 'COMPLETED', '-30 minutes'); await trial(hot, 'SCHEDULED', '3 days');
  const h = await score(hot);
  eq(h.score, 100, 'never above 100');
  eq(h.reasons.reduce((n, r) => n + r.points, 0), 120, 'reasons still show every point');
  eq((await one(admin, 'SELECT hon.crm_lead_score($1) s', [randomUUID()])).s, null, 'a missing lead scores null');
  await admin.query('ROLLBACK');
  console.log(`PASS: lead score (0821) - ${passed} assertions`);
} finally {
  await Promise.allSettled([admin.end(), runtime.end()]);
}
