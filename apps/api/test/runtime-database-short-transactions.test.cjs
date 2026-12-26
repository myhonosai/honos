const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
require('reflect-metadata');
// The pool is replaced below; the URL only has to be present for the service to use it.
process.env.HON_RUNTIME_DATABASE_URL = 'postgresql://fixture-only@localhost/none';
const { RuntimeDatabaseService } = require('../dist/foundation/runtime-database.service.js');

// Characterization (golden master) of every short, context-free transaction in RuntimeDatabaseService: the exact
// statements and values sent on one pooled client, in order, the release, and what the caller gets back, for a good
// answer, an empty answer, a database failure and a refused (22023) answer. Expected values were recorded from the code
// before its transaction handling was shared; they pin today's behavior, not a spec. Re-record only on purpose:
//   HON_UPDATE_GOLDEN=1 node --test test/runtime-database-short-transactions.test.cjs
const GOLDEN = join(__dirname, 'fixtures', 'runtime-database-short-transactions.golden.json');
const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222', U3 = '33333333-3333-4333-8333-333333333333';
const SCHOOLS = [
  { organizationId: U1, schoolId: U2, organizationName: 'Fixture Org', schoolName: 'North' },
  { organizationId: U1, schoolId: U3, organizationName: 'Fixture Org', schoolName: 'South' },
];

const CALLS = [
  ['submitKioskHandoff', ['terminal', 'claim']],
  ['redeemMobileHandoff', ['family', 'jti-1', new Date('2026-01-01T00:00:00.000Z')]],
  ['readStaffReportingSchools', ['subject']],
  ['startSchoolWebChat', ['slug', { a: 1 }, Buffer.from('hash')]],
  ['sendSchoolWebChat', ['slug', Buffer.from('hash'), { a: 1 }]],
  ['readSchoolWebChat', ['slug', Buffer.from('hash')]],
  ['readChatWidgetFace', ['key']],
  ['startChatWidgetChat', ['key', { a: 1 }, Buffer.from('hash')]],
  ['sendChatWidgetChat', ['key', Buffer.from('hash'), { a: 1 }]],
  ['readChatWidgetChat', ['key', Buffer.from('hash')]],
  ['signMembershipAgreementLink', ['token', { a: 1 }, U3]],
  ...['read', 'target', 'start', 'setup', 'finish', 'credential', 'rotate_credential'].map((s) => ['callSchoolPayCardLink', [s, ['v1', 'v2']]]),
  ['submitHonDemoRequest', [{ a: 1 }, 'key', { ip: '192.0.2.1', userAgent: 'ua' }]],
  ['readHonFounderSpots', []],
  ['submitPublishedLeadForm', ['public-id', { a: 1 }, 'key']],
  ['submitPublishedLeadForm', ['public-id', { a: 1 }, 'key', { ip: '192.0.2.1', userAgent: 'ua' }]],
  ...["SELECT hon.read_public_school_event($1) AS data","SELECT hon.book_public_school_event($1,$2::jsonb,$3) AS data","SELECT hon.cancel_public_school_event_booking($1,$2::jsonb) AS data","SELECT hon.read_public_school_booking_type($1) AS data","SELECT hon.book_public_school_booking_type($1,$2::jsonb,$3) AS data","SELECT hon.cancel_public_school_booking_type_booking($1,$2::jsonb) AS data","SELECT hon.read_public_school_booking_type_booking($1,$2::jsonb) AS data","SELECT hon.reschedule_public_school_booking_type_booking($1,$2::jsonb) AS data","SELECT hon.read_walkin_kiosk_terminal($1) AS data","SELECT hon.submit_walkin_visit($1,$2::jsonb,$3) AS data","SELECT hon.read_walkin_card_provider($1) AS data","SELECT hon.open_walkin_card_payment($1,$2) AS data","SELECT hon.settle_walkin_card_payment($1,$2) AS data","SELECT hon.read_public_share_calendar($1) AS data","SELECT hon.read_public_referral($1) AS data","SELECT hon.submit_family_referral($1,$2::jsonb,$3) AS data","SELECT hon.read_public_school_checkout($1) AS data","SELECT hon.open_public_checkout_order($1,$2::jsonb,$3,$4::boolean) AS data","SELECT hon.read_public_checkout_order($1,$2) AS data","SELECT hon.read_public_school_checkout_contact($1,$2) AS data","SELECT hon.open_public_checkout_order_contact($1,$2::jsonb,$3,$4::boolean,$5) AS data","SELECT hon.resolve_school_media_link($1) AS data","SELECT hon.resolve_school_video_poster($1) AS data","SELECT hon.resolve_school_video_page($1) AS data","SELECT hon.resolve_design_tv($1) AS data","SELECT hon.resolve_design_tv_photo($1,$2::uuid) AS data"].map((s) => ["runPublicEventCall", [s, ["v1", "v2"]]]),
  ["runPublicEventCall", ["SELECT 1", []]],
  ...["SELECT hon.read_assistant_session($1,$2) AS data","SELECT hon.assistant_tool_call($1,$2,$3,$4::jsonb) AS data","SELECT hon.register_assistant_oauth_client($1::jsonb,$2::text[]) AS data","SELECT hon.exchange_assistant_oauth_code($1::jsonb) AS data","SELECT hon.refresh_assistant_oauth_token($1::jsonb) AS data"].map((s) => ["runAssistantCall", [s, ["v1", "v2"]]]),
  ["runAssistantCall", ["SELECT 1", []]],
  ...["SELECT hon.claim_school_video_copy() AS data","SELECT hon.finish_school_video_copy($1::uuid,$2::uuid,$3::jsonb) AS data","SELECT hon.fail_school_video_copy($1::uuid,$2::uuid,$3) AS data"].map((s) => ["runSchoolVideoCopyCall", [s, ["v1", "v2"]]]),
  ["runSchoolVideoCopyCall", ["SELECT 1", []]],
  ...["SELECT hon.read_school_pay_once($1::uuid) AS data","SELECT hon.start_school_pay_once($1::uuid,$2::jsonb) AS data","SELECT hon.record_school_pay_once($1::uuid,$2::jsonb) AS data","SELECT hon.list_due_school_pay_once($1::integer) AS data","SELECT hon.read_school_pay_once_credential($1::uuid) AS data","SELECT hon.rotate_school_pay_once_credential($1::uuid,$2::jsonb) AS data"].map((s) => ["runSchoolPayOnceCall", [s, ["v1", "v2"]]]),
  ["runSchoolPayOnceCall", ["SELECT 1", []]],
  ...["SELECT hon.read_parent_invoice_payments($1::text) AS data","SELECT hon.read_parent_invoice_payment($1::text,$2::uuid) AS data","SELECT hon.open_parent_invoice_payment($1::text,$2::uuid) AS data"].map((s) => ["runParentInvoicePayCall", [s, ["v1", "v2"]]]),
  ["runParentInvoicePayCall", ["SELECT 1", []]],
  ...["SELECT hon.read_parent_checkout_pages($1::text) AS data","SELECT hon.open_parent_checkout_order($1::text,$2::jsonb,$3::text) AS data","SELECT hon.read_parent_checkout_order($1::text,$2::uuid) AS data"].map((s) => ["runParentCheckoutCall", [s, ["v1", "v2"]]]),
  ["runParentCheckoutCall", ["SELECT 1", []]],
  ['readStaffSearch', ['subject', U1, U2, 'q', ['contact']]],
  ['readStaffSearch', ['subject', U1, U2, 'q', ['contact'], U3]],
  ['readHqPlatformOverview', ['subject']],
  ['readHqSchoolDirectory', ['subject']],
  ['transitionSchoolLifecycleFromHq', ['subject', U2, { action: 'ARCHIVE', expectedStatus: 'ACTIVE' }, 'key', U1, U3]],
  ['transitionSchoolLifecycleFromHq', ['subject', U2, { action: 'ARCHIVE', expectedStatus: 'ACTIVE', confirmName: 'North' }, 'key', U1, U3]],
  ['readHqSchoolArchiveDates', ['subject']],
  ['enterSchoolAsHq', ['subject', U2, 'why', 'key', U1, U3]],
  ['leaveSchoolAsHq', ['subject', U2, 'key', U1, U3]],
  ['readMyHqSchoolVisits', ['subject']],
  ['readParentPlannedAbsenceRequestContext', ['subject']],
  ['readParentFamilyChoices', ['subject']],
  ['selectParentFamily', ['subject', { schoolId: U2, familyId: U3 }, U1]],
  ['readParentTestingStatus', ['subject']],
  ['readParentPlannedAbsenceHistory', ['subject']],
  ['readParentMessageHistory', ['subject']],
  ['readParentBillingView', ['subject']],
  ['readParentClassPassView', ['subject']],
  ['addSchoolLocationFromHq', [{ externalSubject: 'subject', expectedPrincipalId: U1, organizationId: U2,
    input: { schoolName: 'East', schoolSlug: 'east', timezone: 'America/Los_Angeles' }, idempotencyKey: 'key', requestId: U3, correlationId: U1 }]],
  ['transitionOrganizationEntitlementFromHq', ['subject', U2, { targetTier: 'CORE', expectedVersion: 3 }, 'key', 'fingerprint', U1, U3]],
  ['callSchoolPayRunnerSchools', ['{}']],
  ['callShopify', ['read', ['subject', U2]]],
  ['callShopify', ['start', ['subject', '{}', 'x']]],
];

// ok: one row; empty: no row; fail: the call raises; refused: the call raises 22023; lost: the call raises and so does
// the ROLLBACK (a dropped connection); posture: the runtime role check fails; noclient: the pool hands out no client.
// Other frame statements always succeed.
const FRAME = /^(BEGIN|COMMIT|ROLLBACK|SET LOCAL|SET TRANSACTION)/;
function answer(mode, sql) {
  if (mode === 'lost' && sql === 'ROLLBACK') throw Object.assign(new Error('connection lost'), { code: '08006' });
  if (FRAME.test(sql)) return { rows: [] };
  if (/current_setting\('log_parameter_max_length'\)|current_user = 'hon_runtime'/.test(sql)) return { rows: [{ safe: true }] };
  if (/set_config\(/.test(sql)) return { rows: [{}] };
  if (mode === 'fail' || mode === 'lost') throw Object.assign(new Error('database said no'), { code: 'XX000' });
  if (mode === 'refused') throw Object.assign(new Error('database refused'), { code: '22023' });
  if (mode === 'empty') return { rows: [] };
  if (/read_staff_reporting_schools/.test(sql)) return { rows: SCHOOLS.map((s) => ({ ...s })) };
  return { rows: [{ data: { answer: 'data' }, result: 'RESULT', spots: { left: 3 }, fresh: true }] };
}
function serviceFor(mode, log) {
  const db = new RuntimeDatabaseService();
  db.postureCheck = mode === 'posture' ? Promise.reject(new Error('runtime role unsafe')) : Promise.resolve();
  db.postureCheck.catch(() => undefined);
  db.pool = {
    query: async (sql, values) => { log.push(['pool.query', sql, values ?? null]); return answer(mode, sql); },
    connect: async () => { log.push(['connect']); if (mode === 'noclient') throw new Error('pool exhausted'); return {
      query: async (sql, values) => { log.push(['query', sql, values ?? null]); return answer(mode, sql); },
      release: () => { log.push(['release']); },
    }; },
  };
  return db;
}
const plain = (value) => JSON.parse(JSON.stringify(value ?? null));
async function record() {
  const out = [];
  for (const [method, args] of CALLS) {
    for (const mode of ['ok', 'empty', 'fail', 'refused', 'lost', 'posture', 'noclient']) {
      const log = [];
      let outcome;
      try { outcome = { value: await serviceFor(mode, log)[method](...args) }; }
      catch (error) { outcome = { error: { name: error.constructor.name, message: error.message, response: typeof error.getResponse === 'function' ? error.getResponse() : undefined } }; }
      out.push(plain({ method, args, mode, log, outcome }));
    }
  }
  return out;
}

test('every short context-free transaction sends the same statements, releases once and answers the same', async () => {
  const actual = await record();
  if (process.env.HON_UPDATE_GOLDEN === '1') writeFileSync(GOLDEN, '[\n' + actual.map((entry) => JSON.stringify(entry)).join(',\n') + '\n]\n');
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
  assert.equal(actual.length, golden.length);
  for (let i = 0; i < golden.length; i++) assert.deepEqual(actual[i], golden[i], `${golden[i].method} (${golden[i].mode}) #${i}`);
});

test('a client is always released exactly once, also when the call fails', async () => {
  for (const entry of await record()) {
    const connects = entry.mode === 'noclient' ? 0 : entry.log.filter(([k]) => k === 'connect').length, releases = entry.log.filter(([k]) => k === 'release').length;
    assert.equal(releases, connects, `${entry.method} (${entry.mode})`);
  }
});
