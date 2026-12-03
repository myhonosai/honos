/**
 * Lead form text opt-in to A2P 10DLC standard (TX1, 0727) on the guarded disposable CRM-close fixture only.
 *   - the published form returns the versioned wording of two separate boxes (service, marketing) naming the school,
 *     with privacy and terms links (the school's published website, else HON's page for the form);
 *   - each tick counts only with a mobile and the current wording version; ticks are booleans;
 *   - either tick records SMS consent with text_marketing, the exact text of each ticked box, the links, IP and browser;
 *     the lead, receipt, audit and outbox never hold the IP or browser;
 *   - an earlier opt-out still wins; the IC1 textOptIn from an old page still works;
 *   - SMS blasts skip service-only contacts; email blasts and other text agreements are unchanged;
 *   - one new runtime entry point; new helpers are migration-owner only.
 * Synthetic names, example.test contacts and documentation IP addresses only; nothing is sent.
 */
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CRM_CLOSE_OWNER_ROLE, CRM_CLOSE_RUNTIME_ROLE, crmCloseProofTargets, verifyCrmCloseProofConnection } from './crm-close-proof-target.mjs';

await import('./test-crm-close-proof-target.mjs');
const targets = crmCloseProofTargets(process.env);
const admin = new pg.Client(targets.owner); await admin.connect(); await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime); await runtime.connect(); await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);
const sql = (text, values = []) => admin.query(text, values);
let checks = 0;
const ok = (condition, message) => { checks += 1; assert.ok(condition, message); };
const ids = Object.fromEntries(['org', 'schoolA', 'schoolB', 'pipeA', 'stageA', 'pipeB', 'stageB', 'formA', 'formB'].map((k) => [k, randomUUID()]));
const orgs = [ids.org];
const FORM_SVC = '00000000-0000-4000-8000-000000000075';
const VERSION = 'TX1-2026-12-03';
const SERVICE = (s) => `I agree to receive text messages from ${s} about my enquiry, trial class bookings, class reminders and account updates at the number provided. Message frequency varies. Message & data rates may apply. Reply HELP for help, STOP to opt out. Consent is not a condition of purchase.`;
const MARKETING = (s) => `I agree to receive marketing text messages from ${s} about special offers, promotions, events and new classes at the number provided. Message frequency varies. Message & data rates may apply. Reply HELP for help, STOP to opt out. Consent is not a condition of purchase.`;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) SyntheticBrowser/1.0';

async function cleanup() {
  await sql('BEGIN'); await sql('SET CONSTRAINTS ALL IMMEDIATE');
  try {
    for (let pass = 0; pass < 10; pass += 1) {
      let failed = 0;
      for (const table of ['public_lead_form_versions', 'communication_consent_captures', 'communication_consents', 'outbox_events', 'audit_events',
        'public_lead_form_receipts', 'public_lead_forms', 'school_websites', 'crm_lead_attributions', 'crm_leads', 'people', 'crm_pipeline_stages', 'crm_pipelines',
        'organization_entitlements', 'schools']) {
        await sql('SAVEPOINT t');
        try {
          if (table === 'public_lead_forms') await sql('DELETE FROM hon.public_lead_form_rates WHERE form_id IN (SELECT id FROM hon.public_lead_forms WHERE organization_id = ANY($1::uuid[]))', [orgs]);
          await sql(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);
          await sql(`DELETE FROM hon.${table} WHERE organization_id = ANY($1::uuid[])`, [orgs]);
          await sql(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);
          await sql('RELEASE SAVEPOINT t');
        } catch (error) { failed += 1; if (pass === 9) console.error('cleanup', table, error.message); await sql('ROLLBACK TO SAVEPOINT t'); }
      }
      if (!failed) break;
    }
    await sql('DELETE FROM hon.organizations WHERE id = ANY($1::uuid[])', [orgs]);
    await sql('COMMIT');
  } catch (error) { await sql('ROLLBACK'); throw error; }
}

async function publishForm(form, school, pipe, stage) {
  await sql('BEGIN'); await sql('ALTER TABLE hon.public_lead_forms DISABLE TRIGGER USER');
  await sql("INSERT INTO hon.public_lead_forms(id,organization_id,school_id,status,title,description,optional_fields,pipeline_id,pipeline_stage_id) VALUES($1,$2,$3,'PUBLISHED','Free class','Ask us','[]'::jsonb,$4,$5)",
    [form, ids.org, school, pipe, stage]);
  const request = randomUUID();
  await sql("SELECT set_config('app.hon_principal_id',$1,true),set_config('app.hon_request_id',$2,true),set_config('app.hon_organization_id',$3,true),set_config('app.hon_school_id',$4,true)", [FORM_SVC, request, ids.org, school]);
  await sql("INSERT INTO hon.public_lead_form_versions(form_id,organization_id,school_id,version,actor_principal_id,request_id,snapshot) SELECT $1,$2,$3,1,$4,$5,hon.public_form_staff_summary($1)-'acceptedCount'",
    [form, ids.org, school, FORM_SVC, request]);
  await sql('ALTER TABLE hon.public_lead_forms ENABLE TRIGGER USER'); await sql('COMMIT');
  return (await sql('SELECT public_id FROM hon.public_lead_forms WHERE id=$1', [form])).rows[0].public_id;
}

const read = async (publicId) => (await runtime.query('SELECT hon.read_published_form($1) f', [publicId])).rows[0].f;
const submit = async (publicId, input, client = { ip: '203.0.113.7', userAgent: UA }, key = `key-${randomUUID()}`) =>
  (await runtime.query('SELECT hon.submit_public_form_with_client($1,$2::jsonb,$3,$4::jsonb) r', [publicId, JSON.stringify({ website: '', acknowledged: true, ...input }), key, JSON.stringify(client)])).rows[0].r;
const person = async (email) => (await sql("SELECT l.id lead, l.primary_person_id p, l.attribution a FROM hon.crm_leads l JOIN hon.people x ON x.id=l.primary_person_id WHERE l.organization_id=$1 AND x.email=$2", [ids.org, email])).rows[0];
const sms = async (p) => (await sql(`SELECT c.status::text status, k.method, k.text_marketing m, k.evidence e FROM hon.communication_consents c
  JOIN hon.communication_consent_captures k ON k.consent_id=c.id WHERE c.person_id=$1 AND c.channel='SMS'`, [p])).rows;
const both = { textConsentVersion: VERSION };

try {
  await cleanup();
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'TX1 Org','TX1 Org')", orgs);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day')", orgs);
  for (const [school, name] of [[ids.schoolA, 'TX1 Dojo'], [ids.schoolB, 'TX1 Karate']]) {
    await sql("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,'America/Los_Angeles')", [school, ids.org, name, `tx1-${school.slice(0, 8)}`]);
  }
  for (const [pipe, stage, school] of [[ids.pipeA, ids.stageA, ids.schoolA], [ids.pipeB, ids.stageB, ids.schoolB]]) {
    await sql("INSERT INTO hon.crm_pipelines(id,organization_id,school_id,name) VALUES($1,$2,$3,'New leads')", [pipe, ids.org, school]);
    await sql("INSERT INTO hon.crm_pipeline_stages(id,organization_id,school_id,pipeline_id,name,position) VALUES($1,$2,$3,$4,'New',1)", [stage, ids.org, school, pipe]);
  }
  const publicA = await publishForm(ids.formA, ids.schoolA, ids.pipeA, ids.stageA);
  const publicB = await publishForm(ids.formB, ids.schoolB, ids.pipeB, ids.stageB);
  // School B has a published website; school A does not.
  const slug = `tx1-${ids.schoolB.slice(0, 8)}`;
  await sql('BEGIN'); await sql('ALTER TABLE hon.school_websites DISABLE TRIGGER USER');
  await sql(`INSERT INTO hon.school_websites(organization_id,school_id,public_slug,name,status,draft_document,published_version,created_by_principal_id)
    VALUES($1,$2,$3,'TX1 Karate','PUBLISHED',$4::jsonb,1,$5)`, [ids.org, ids.schoolB, slug, JSON.stringify({ schemaVersion: 1,
    theme: { template: 'FAMILY_FRIENDLY', font: 'FRIENDLY', logoUrl: '', palette: { primary: '#1f3a8a', accent: '#f59e0b', background: '#ffffff', surface: '#f3f4f6', text: '#111827' } },
    pages: [{ slug: 'home', kind: 'HOME', title: 'Home', inNav: true, seo: { title: 'TX1 Karate', description: '' }, campaignId: null,
      sections: [{ id: 'hero', type: 'HERO', props: { heading: 'TX1 Karate', subheading: '', ctaLabel: 'Book', ctaHref: '#trial', imageUrl: '', layout: 'CENTER' } }] }] }), FORM_SVC]);
  await sql('ALTER TABLE hon.school_websites ENABLE TRIGGER USER'); await sql('COMMIT');

  // 1. The published form carries the wording and the links.
  const fa = await read(publicA), fb = await read(publicB);
  ok(fa.textConsent.version === VERSION && fa.textConsent.service === SERVICE('TX1 Dojo') && fa.textConsent.marketing === MARKETING('TX1 Dojo'), 'form A: both boxes, exact versioned wording naming the school');
  ok(fa.textConsent.privacyUrl === `/forms/${publicA}/privacy` && fa.textConsent.termsUrl === `/forms/${publicA}/terms`, 'no published website: HON policy pages for the form');
  ok(fb.textConsent.privacyUrl === `/sites/${slug}/privacy` && fb.textConsent.termsUrl === `/sites/${slug}/terms` && fb.textConsent.service.includes('TX1 Karate'), 'published website: its own privacy and terms pages');
  for (const text of [fa.textConsent.service, fa.textConsent.marketing]) {
    ok(['Message frequency varies.', 'Message & data rates may apply.', 'Reply HELP for help, STOP to opt out.', 'Consent is not a condition of purchase.', 'TX1 Dojo'].every((part) => text.includes(part)), 'every box has the carrier disclosures');
  }
  ok(!fa.textConsent.service.includes('offers') && fa.textConsent.marketing.includes('marketing'), 'the service box never mentions offers; the marketing box says marketing');
  ok(Object.keys(fa).sort().join() === 'description,optionalFields,publicId,schoolName,textConsent,title', 'public read is still a closed projection');

  // 2. Tick combinations.
  ok(await submit(publicA, { name: 'None', email: 'none@example.test', mobile: '+15555550201', ...both }) === 'ACCEPTED', 'no tick accepted');
  ok((await sms((await person('none@example.test')).p)).length === 0, 'no tick: no text consent');
  ok(await submit(publicA, { name: 'Svc', email: 'svc@example.test', mobile: '+15555550202', textServiceOptIn: true, ...both }) === 'ACCEPTED', 'service tick accepted');
  const svc = await person('svc@example.test');
  let rows = await sms(svc.p);
  ok(rows.length === 1 && rows[0].status === 'OPTED_IN' && rows[0].method === 'LEAD_FORM' && rows[0].m === false, 'service only: text agreed, marketing false');
  let e = rows[0].e;
  ok(e.wording === VERSION && e.textService === true && e.textMarketing === false && e.shown.service === SERVICE('TX1 Dojo') && !('marketing' in e.shown), 'evidence: version, choices and the exact text of the ticked box only');
  ok(e.privacyUrl === `/forms/${publicA}/privacy` && e.termsUrl === `/forms/${publicA}/terms` && e.formId === ids.formA && e.formVersion === 1 && e.leadId === svc.lead, 'evidence: links, form and lead');
  ok(e.ip === '203.0.113.7' && e.userAgent === UA, 'evidence: IP address and browser (owner decision 2026-12-03)');
  ok(await submit(publicA, { name: 'Mkt', email: 'mkt@example.test', mobile: '+15555550203', textMarketingOptIn: true, ...both }) === 'ACCEPTED', 'marketing tick accepted');
  rows = await sms((await person('mkt@example.test')).p);
  ok(rows.length === 1 && rows[0].m === true && rows[0].e.shown.marketing === MARKETING('TX1 Dojo') && !('service' in rows[0].e.shown), 'marketing only: text agreed, marketing true');
  ok(await submit(publicB, { name: 'Both', email: 'both@example.test', mobile: '+15555550204', textServiceOptIn: true, textMarketingOptIn: true, ...both }, { ip: '2001:db8::1', userAgent: null }) === 'ACCEPTED', 'both ticks accepted');
  const bothP = await person('both@example.test');
  rows = await sms(bothP.p);
  ok(rows.length === 1 && rows[0].m === true && rows[0].e.shown.service === SERVICE('TX1 Karate') && rows[0].e.shown.marketing === MARKETING('TX1 Karate')
    && rows[0].e.privacyUrl === `/sites/${slug}/privacy` && rows[0].e.ip === '2001:db8::1' && !('userAgent' in rows[0].e), 'both: one agreement, both texts, website links, IPv6, no browser when none was sent');
  ok((await sql("SELECT count(*)::int n FROM hon.communication_consents WHERE person_id=$1 AND channel='EMAIL' AND status='OPTED_IN'", [bothP.p])).rows[0].n === 1, 'email still automatic');

  // 3. Ticks that do not count.
  ok(await submit(publicA, { name: 'Old', email: 'old@example.test', mobile: '+15555550205', textServiceOptIn: true, textMarketingOptIn: true, textConsentVersion: 'TX0-old' }) === 'ACCEPTED', 'other wording version accepted as an enquiry');
  ok((await sms((await person('old@example.test')).p)).length === 0, 'other wording version: ticks dropped, no text consent');
  ok(await submit(publicA, { name: 'NoVer', email: 'nover@example.test', mobile: '+15555550206', textMarketingOptIn: true }) === 'ACCEPTED', 'no version accepted');
  ok((await sms((await person('nover@example.test')).p)).length === 0, 'no version: tick dropped');
  ok(await submit(publicA, { name: 'NoMob', email: 'nomob@example.test', textServiceOptIn: true, textMarketingOptIn: true, ...both }) === 'ACCEPTED', 'no mobile accepted');
  const nomob = await person('nomob@example.test');
  ok((await sms(nomob.p)).length === 0 && !('textService' in nomob.a.optionalAnswers) && !('textMarketing' in nomob.a.optionalAnswers), 'no mobile: ticks dropped from the answers');
  for (const bad of [{ textServiceOptIn: 'yes' }, { textMarketingOptIn: 1 }, { textMarketingOptIn: null }, { textConsentVersion: 7 }, { textConsentVersion: '' }, { textConsentVersion: 'x'.repeat(41) }, { textMarketing: true }]) {
    ok(await submit(publicA, { name: 'Bad', email: 'bad@example.test', mobile: '+15555550207', ...bad }) === 'INVALID', `malformed consent input refused (${JSON.stringify(bad)})`);
  }
  for (const client of [{ ip: '203.0.113.9' }, { ip: 1, userAgent: null }, { ip: null, userAgent: null, extra: 'x' }, []]) {
    ok(await submit(publicA, { name: 'BadClient', email: 'badclient@example.test', mobile: '+15555550208', ...both }, client) === 'INVALID', `malformed client facts refused (${JSON.stringify(client)})`);
  }
  ok(await submit(publicA, { name: 'Junk', email: 'junk@example.test', mobile: '+15555550209', textServiceOptIn: true, ...both }, { ip: 'not-an-ip', userAgent: `A\u0007B${'c'.repeat(600)}` }) === 'ACCEPTED', 'unreadable IP and long browser accepted');
  e = (await sms((await person('junk@example.test')).p))[0].e;
  ok(!('ip' in e) && e.userAgent.length === 400 && !e.userAgent.includes("\u0007"), 'an unreadable IP is dropped; the browser is cleaned and capped');

  // 4. IC1 page opened before this change; an earlier opt-out still wins.
  ok(await submit(publicA, { name: 'Legacy', email: 'legacy@example.test', mobile: '+15555550210', textOptIn: true }) === 'ACCEPTED', 'IC1 tick accepted');
  rows = await sms((await person('legacy@example.test')).p);
  ok(rows.length === 1 && rows[0].e.textOptIn === true && rows[0].e.wording === 'IC1-2026-11-19' && rows[0].m === null, 'IC1 tick: recorded as before (wording IC1, marketing not asked)');
  ok((await runtime.query('SELECT hon.submit_public_form($1,$2::jsonb,$3) r', [publicA, JSON.stringify({ website: '', acknowledged: true, name: 'ThreeArg', email: 'threearg@example.test', mobile: '+15555550211', textServiceOptIn: true, ...both }), `key-${randomUUID()}`])).rows[0].r === 'ACCEPTED', 'the old entry point still works');
  rows = await sms((await person('threearg@example.test')).p);
  ok(rows.length === 1 && rows[0].m === false && !('ip' in rows[0].e) && !('userAgent' in rows[0].e), 'old entry point: consent recorded without client facts');
  await sql("SELECT hon.communication_record_recipient_opt_out($1,$2,$3,'SMS',clock_timestamp())", [ids.org, ids.schoolA, svc.p]);
  ok(await submit(publicA, { name: 'Svc Again', email: 'svc2@example.test', mobile: '+15555550202', textServiceOptIn: true, textMarketingOptIn: true, ...both }) === 'ACCEPTED', 'opted-out phone submits again');
  rows = await sms((await person('svc2@example.test')).p);
  ok(rows.length === 1 && rows[0].status === 'OPTED_OUT' && rows[0].method === 'PRIOR_OPT_OUT' && rows[0].m === null && rows[0].e.wording === VERSION, 'an earlier opt-out of the same phone wins');

  // 5. Where the IP and browser are not kept.
  const leak = (await sql(`SELECT
      (SELECT count(*)::int FROM hon.crm_leads WHERE organization_id=$1 AND (attribution::text LIKE '%203.0.113%' OR attribution::text LIKE '%SyntheticBrowser%')) leads,
      (SELECT count(*)::int FROM hon.public_lead_form_receipts WHERE organization_id=$1 AND (attribution::text LIKE '%203.0.113%' OR attribution::text LIKE '%SyntheticBrowser%')) receipts,
      (SELECT count(*)::int FROM hon.audit_events WHERE organization_id=$1 AND (coalesce(next_state::text,'') LIKE '%203.0.113%' OR coalesce(next_state::text,'') LIKE '%SyntheticBrowser%')) audits,
      (SELECT count(*)::int FROM hon.outbox_events WHERE organization_id=$1 AND (payload::text LIKE '%203.0.113%' OR payload::text LIKE '%SyntheticBrowser%')) outbox`, [ids.org])).rows[0];
  ok(leak.leads === 0 && leak.receipts === 0 && leak.audits === 0 && leak.outbox === 0, 'IP and browser only on the text consent capture');
  ok((await sql("SELECT count(*)::int n FROM hon.communication_consent_captures WHERE organization_id=$1 AND channel='EMAIL' AND (evidence ? 'ip' OR evidence ? 'userAgent' OR text_marketing IS NOT NULL)", [ids.org])).rows[0].n === 0, 'email captures carry no client facts and no marketing flag');
  await assert.rejects(sql("UPDATE hon.communication_consent_captures SET text_marketing=true WHERE channel='EMAIL' AND organization_id=$1", [ids.org]), (error) => error.code === '23514'); checks += 1;

  // 6. SMS blasts skip service-only contacts; email blasts unchanged.
  const resolve = async (school, chan) => Object.fromEntries((await sql('SELECT person_id::text p, outcome FROM hon.school_blast_resolve($1,$2,$3,$4::jsonb)', [ids.org, school, chan, JSON.stringify({ groups: ['ALL_CONTACTS'], tags: [] })])).rows.map((r) => [r.p, r.outcome]));
  const smsA = await resolve(ids.schoolA, 'SMS'), emailA = await resolve(ids.schoolA, 'EMAIL');
  const p = async (email) => (await person(email)).p;
  ok(smsA[await p('mkt@example.test')] === 'QUEUED', 'SMS blast reaches a marketing opt-in');
  ok(smsA[await p('junk@example.test')] === 'NO_CONSENT' && smsA[await p('threearg@example.test')] === 'NO_CONSENT', 'SMS blast skips service-only contacts');
  ok(smsA[await p('legacy@example.test')] === 'QUEUED', 'an IC1 text agreement keeps its blast behaviour');
  ok(emailA[await p('junk@example.test')] === 'QUEUED', 'email blast still reaches a service-only texter by email');
  const smsB = await resolve(ids.schoolB, 'SMS');
  ok(smsB[bothP.p] === 'QUEUED', 'both ticks: SMS blast reaches them');

  // 7. Exact ACL: one new runtime entry point; helpers private.
  const can = async (f) => (await sql("SELECT has_function_privilege($2,$1::regprocedure,'EXECUTE') x", [f, CRM_CLOSE_RUNTIME_ROLE])).rows[0].x;
  ok(await can('hon.submit_public_form_with_client(text,jsonb,text,jsonb)'), 'runtime may submit with client facts');
  for (const f of ['hon.lead_form_text_wording(text,text)', 'hon.lead_form_policy_base(uuid,uuid,text)', 'hon.lead_form_text_consent(uuid,uuid,text,text)',
    'hon.record_intake_consent(uuid,text,text,jsonb,uuid,boolean)', 'hon.intake_consent_after_lead()', 'hon.school_blast_resolve(uuid,uuid,text,jsonb)', 'hon.validate_public_form_submission(jsonb,jsonb)']) {
    ok(!(await can(f)), `runtime cannot run ${f}`);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      const exists = (await sql('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount;
      if (exists) ok(!(await sql("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') x", [role, f])).rows[0].x, `${role} cannot run ${f}`);
    }
  }
  await assert.rejects(runtime.query("SELECT hon.lead_form_text_consent(gen_random_uuid(),gen_random_uuid(),'x','y')"), /permission denied/); checks += 1;
  await assert.rejects(runtime.query("UPDATE hon.communication_consent_captures SET text_marketing=true"), /permission denied/); checks += 1;
  // A runtime transaction that sets the client facts itself only affects its own submission and still needs a real form.
  ok(await submit('f'.repeat(48), { name: 'Nobody', email: 'nobody@example.test', mobile: '+15555550212', textServiceOptIn: true, ...both }) === 'INVALID', 'unknown form refused');

  console.log(`PASS: lead form text opt-in (TX1 0727): ${checks} checks.`);
} finally {
  await cleanup().catch((error) => console.error('cleanup failed', error.message));
  await admin.end(); await runtime.end();
}
