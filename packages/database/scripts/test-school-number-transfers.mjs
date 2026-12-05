// 0743 school number transfers (docs/architecture/SCHOOL_NUMBER_TRANSFER.md): an owner with communication.sender.manage
// at an entitled school asks to bring the number it has on its own Twilio account; an HQ owner approves or rejects; the
// worker records the school's subaccount (WAITING), checks until the number arrives and makes it a DISABLED sender
// (CONNECTED); the owner and HQ record that they filed with Twilio Support; HQ can give up; no runtime table access.
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const { Client } = pg;
for (const key of ['DATABASE_URL', 'HON_RUNTIME_DATABASE_URL', 'HON_COMMUNICATION_WORKER_DATABASE_URL']) {
  if (!process.env[key]) throw new Error(`${key} is required for the school number transfer proof.`);
}
const local = (url) => {
  const parsed = new URL(url);
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || parsed.port !== '5432') throw new Error('Disposable localhost:5432 target required.');
  return { connectionString: url, ssl: false };
};
const admin = new Client(local(process.env.DATABASE_URL));
const runtime = new Client(local(process.env.HON_RUNTIME_DATABASE_URL));
const worker = new Client(local(process.env.HON_COMMUNICATION_WORKER_DATABASE_URL));

let passed = 0;
function check(condition, message) { if (!condition) throw new Error(`FAIL: ${message}`); passed += 1; }
async function expectError(code, work, message) {
  try { await work(); } catch (error) {
    if (error?.code === code) { passed += 1; return; }
    throw new Error(`FAIL: ${message} (got ${error?.code ?? error?.message})`);
  }
  throw new Error(`FAIL: ${message} (no error)`);
}

const ids = Object.fromEntries(['org', 'org2', 'schoolA', 'schoolB', 'ownerUser', 'ownerPrincipal', 'staffUser', 'staffPrincipal', 'hqUser', 'hqPrincipal',
  'ownerRole', 'staffRole', 'ownerRole2', 'hqSender'].map((key) => [key, randomUUID()]));
const subject = { owner: `transfer-owner-${ids.ownerUser}`, staff: `transfer-staff-${ids.staffUser}`, hq: `transfer-hq-${ids.hqUser}` };
const acct = (c) => `AC${c.repeat(32)}`;
const pn = (c) => `PN${c.repeat(32)}`;
const mg = (c) => `MG${c.repeat(32)}`;

async function asStaff(who, principal, org, school, sql, args) {
  await runtime.query('BEGIN');
  try {
    for (const [k, v] of [['app.hon_external_subject', who], ['app.hon_principal_type', 'HUMAN_USER'], ['app.hon_source', 'HUMAN_UI'],
      ['app.hon_principal_id', principal], ['app.hon_organization_id', org], ['app.hon_school_id', school]]) {
      await runtime.query('SELECT set_config($1, $2, true)', [k, v]);
    }
    const rows = (await runtime.query(sql, args)).rows;
    await runtime.query('COMMIT');
    return rows[0]?.data;
  } catch (error) { await runtime.query('ROLLBACK'); throw error; }
}
const owner = (sql, args, school = ids.schoolA, org = ids.org) => asStaff(subject.owner, ids.ownerPrincipal, org, school, sql, args);
const request = (input, key = `key-${randomUUID()}`, school, org) => owner('SELECT hon.request_school_number_transfer($1,$2::jsonb,$3) AS data', [subject.owner, JSON.stringify(input), key], school, org);
const cancel = (id, version, school, org) => owner('SELECT hon.cancel_school_number_transfer($1,$2,$3) AS data', [subject.owner, id, version], school, org);
const filed = (id, version, school, org) => owner('SELECT hon.mark_school_number_transfer_filed($1,$2,$3) AS data', [subject.owner, id, version], school, org);
const decide = async (id, decision, version, note = null, who = subject.hq) =>
  (await runtime.query('SELECT hon.decide_school_number_transfer_from_hq($1,$2,$3,$4,$5) AS data', [who, id, decision, note, version])).rows[0].data;
const hqUpdate = async (id, action, value, version, who = subject.hq) =>
  (await runtime.query('SELECT hon.update_school_number_transfer_from_hq($1,$2,$3,$4,$5) AS data', [who, id, action, value, version])).rows[0].data;
const claim = async (limit = 5, lease = 60) => (await worker.query('SELECT * FROM hon.claim_school_number_transfers($1,$2)', [limit, lease])).rows;
const record = async (row, outcome, extra = {}) => (await worker.query('SELECT hon.record_school_number_transfer($1,$2,$3,$4,$5,$6,$7,$8) AS data',
  [row.transfer_id, row.lease_token, outcome, extra.account ?? null, extra.number ?? null, extra.service ?? null, extra.failure ?? null,
    extra.wait ?? (['WAITING', 'RETRY'].includes(outcome) ? 60 : null)])).rows[0].data;
const transfer = async (id) => (await admin.query('SELECT * FROM hon.school_number_transfers WHERE id = $1', [id])).rows[0];
const due = (id) => admin.query("UPDATE hon.school_number_transfers SET next_check_at = now() - interval '1 second', version = version + 1 WHERE id = $1", [id]);
const ideal = { phoneE164: '+18055550101', losingAccountSid: acct('1'), confirmed: true };

async function cleanup() {
  await admin.query('BEGIN');
  for (const t of ['school_number_transfers', 'school_number_orders', 'school_twilio_accounts']) await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER guarded`); // the guards forbid deletes; the disposable fixture's owner lifts them for cleanup only
  try {
    for (const org of [ids.org, ids.org2]) {
      await admin.query('DELETE FROM hon.audit_events WHERE organization_id = $1', [org]);
      await admin.query('DELETE FROM hon.school_text_senders WHERE organization_id = $1', [org]);
      await admin.query('DELETE FROM hon.school_number_transfers WHERE organization_id = $1', [org]);
      await admin.query('DELETE FROM hon.school_number_orders WHERE organization_id = $1', [org]);
      await admin.query('DELETE FROM hon.school_twilio_accounts WHERE organization_id = $1', [org]);
      await admin.query('DELETE FROM hon.organization_entitlements WHERE organization_id = $1', [org]);
      await admin.query('DELETE FROM hon.principal_role_grants WHERE organization_id = $1', [org]);
      await admin.query('DELETE FROM hon.role_permissions WHERE organization_id = $1', [org]);
      await admin.query('DELETE FROM hon.roles WHERE organization_id = $1', [org]);
    }
    await admin.query('ALTER TABLE hon.hq_communication_senders DISABLE TRIGGER guarded');
    await admin.query('DELETE FROM hon.hq_communication_senders WHERE id = $1', [ids.hqSender]);
    await admin.query('ALTER TABLE hon.hq_communication_senders ENABLE TRIGGER guarded');
    await admin.query('DELETE FROM hon.hq_operator_grants WHERE principal_id = $1', [ids.hqPrincipal]);
    await admin.query('DELETE FROM hon.principals WHERE id = ANY($1::uuid[])', [[ids.ownerPrincipal, ids.staffPrincipal, ids.hqPrincipal]]);
    await admin.query('DELETE FROM hon.users WHERE id = ANY($1::uuid[])', [[ids.ownerUser, ids.staffUser, ids.hqUser]]);
    await admin.query('DELETE FROM hon.schools WHERE organization_id = ANY($1::uuid[])', [[ids.org, ids.org2]]);
    await admin.query('DELETE FROM hon.organizations WHERE id = ANY($1::uuid[])', [[ids.org, ids.org2]]);
    for (const t of ['school_number_transfers', 'school_number_orders', 'school_twilio_accounts']) await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER guarded`);
    await admin.query('COMMIT');
  } catch (error) { await admin.query('ROLLBACK'); throw error; }
}

await Promise.all([admin.connect(), runtime.connect(), worker.connect()]);
try {
  await admin.query("INSERT INTO hon.organizations (id, legal_name, display_name) VALUES ($1, 'Transfer Org', 'Transfer Org'), ($2, 'Other Org', 'Other Org')", [ids.org, ids.org2]);
  await admin.query("INSERT INTO hon.schools (id, organization_id, name, slug, timezone) VALUES ($1,$2,'Ventura Dojo',$3,'America/Los_Angeles'), ($4,$5,'Other Dojo',$6,'UTC')",
    [ids.schoolA, ids.org, `ventura-${ids.schoolA.slice(0, 8)}`, ids.schoolB, ids.org2, `other-${ids.schoolB.slice(0, 8)}`]);
  for (const [user, principal, who, name] of [[ids.ownerUser, ids.ownerPrincipal, subject.owner, 'Owner'], [ids.staffUser, ids.staffPrincipal, subject.staff, 'Staff'],
    [ids.hqUser, ids.hqPrincipal, subject.hq, 'HQ']]) {
    await admin.query('INSERT INTO hon.users (id, external_subject, email, display_name) VALUES ($1, $2, $3, $4)', [user, who, `${who}@example.test`, name]);
    await admin.query("INSERT INTO hon.principals (id, principal_type, user_id, display_name) VALUES ($1, 'HUMAN_USER', $2, $3)", [principal, user, name]);
  }
  await admin.query("INSERT INTO hon.hq_operator_grants (principal_id, hq_role) VALUES ($1, 'HON_HQ_OWNER')", [ids.hqPrincipal]);
  await admin.query("INSERT INTO hon.roles (id, organization_id, code, name, is_system_role) VALUES ($1,$2,'OWNER','Owner',true), ($3,$2,'FRONT_DESK','Front desk',false), ($4,$5,'OWNER','Owner',true)",
    [ids.ownerRole, ids.org, ids.staffRole, ids.ownerRole2, ids.org2]);
  await admin.query("INSERT INTO hon.role_permissions (role_id, organization_id, permission_code) VALUES ($1,$2,'communication.sender.manage'), ($3,$2,'communication.message.read'), ($4,$5,'communication.sender.manage')",
    [ids.ownerRole, ids.org, ids.staffRole, ids.ownerRole2, ids.org2]);
  await admin.query(`INSERT INTO hon.principal_role_grants (organization_id, school_id, principal_id, role_id, granted_by_principal_id, effective_from)
    VALUES ($1,$2,$3,$4,$3, clock_timestamp() - interval '1 hour'), ($1,$2,$5,$6,$3, clock_timestamp() - interval '1 hour'), ($7,$8,$3,$9,$3, clock_timestamp() - interval '1 hour')`,
    [ids.org, ids.schoolA, ids.ownerPrincipal, ids.ownerRole, ids.staffPrincipal, ids.staffRole, ids.org2, ids.schoolB, ids.ownerRole2]);

  // 1. Role boundaries.
  await expectError('42501', () => runtime.query('SELECT count(*) FROM hon.school_number_transfers'), 'runtime cannot read transfers directly');
  await expectError('42501', () => runtime.query('SELECT * FROM hon.claim_school_number_transfers(1, 60)'), 'runtime cannot claim transfers');
  await expectError('42501', () => worker.query('SELECT count(*) FROM hon.school_number_transfers'), 'worker cannot read transfers directly');
  await expectError('42501', () => worker.query('SELECT hon.read_hq_school_number_transfers($1, NULL)', [subject.hq]), 'worker cannot run HQ reads');
  await expectError('42501', () => worker.query('SELECT hon.request_school_number_transfer($1,$2::jsonb,$3)', [subject.owner, JSON.stringify(ideal), 'key-worker1']), 'worker cannot request');

  // 2. Entitlement, permission, session.
  await expectError('42501', () => request(ideal), 'no entitlement in effect: no request');
  await admin.query("INSERT INTO hon.organization_entitlements (organization_id, tier, status, effective_from) VALUES ($1, 'CORE', 'ACTIVE', now() - interval '1 day'), ($2, 'CORE', 'ACTIVE', now() - interval '1 day')", [ids.org, ids.org2]);
  await expectError('42501', () => asStaff(subject.staff, ids.staffPrincipal, ids.org, ids.schoolA, 'SELECT hon.request_school_number_transfer($1,$2::jsonb,$3) AS data',
    [subject.staff, JSON.stringify(ideal), `key-${randomUUID()}`]), 'staff without communication.sender.manage cannot request');
  await expectError('42501', () => runtime.query('SELECT hon.request_school_number_transfer($1,$2::jsonb,$3) AS data', [subject.owner, JSON.stringify(ideal), 'key-nosession']),
    'without a HON session nothing is requested');

  // 3. Validation and one open transfer.
  for (const bad of [{ ...ideal, phoneE164: '8055550101' }, { ...ideal, phoneE164: '+448055550101' }, { ...ideal, losingAccountSid: 'AC123' },
    { ...ideal, losingAccountSid: acct('A') }, { ...ideal, confirmed: false }, { phoneE164: ideal.phoneE164, losingAccountSid: ideal.losingAccountSid },
    { ...ideal, extra: 1 }, { ...ideal, confirmed: 'true' }]) {
    await expectError('22023', () => request(bad), `invalid transfer refused: ${JSON.stringify(bad)}`);
  }
  await expectError('22023', () => request(ideal, 'short'), 'a malformed key is refused');
  const key = `key-${randomUUID()}`;
  const first = await request(ideal, key);
  check(first.status === 'REQUESTED' && first.version === 1 && first.gainingAccountSid === null && first.numberArrived === false, 'the transfer is REQUESTED');
  check((await request(ideal, key)).transferId === first.transferId, 'the same key replays the same transfer');
  await expectError('22023', () => request({ ...ideal, phoneE164: '+18055550102' }, key), 'a reused key with another number is refused');
  await expectError('55000', () => request({ ...ideal, phoneE164: '+18055550102' }), 'a second open transfer for the school is refused');
  await expectError('55000', () => request(ideal, `key-${randomUUID()}`, ids.schoolB, ids.org2), 'the same number cannot be claimed by another school');
  check((await owner('SELECT hon.read_school_number_transfers($1) AS data', [subject.owner])).transfers.length === 1, 'the owner reads the one transfer');
  check((await owner('SELECT hon.read_school_number_transfers($1) AS data', [subject.owner], ids.schoolB, ids.org2)).transfers.length === 0, 'another school sees none of it');
  // Reviewer P3: HON HQ's own texting number is never a school's to move.
  await admin.query(`INSERT INTO hon.hq_communication_senders (id, channel, status, sms_service_sid, sms_reply_number, a2p_state, mms_converter_confirmed, created_by, created_at, retired_by, retired_at)
    VALUES ($1,'SMS','RETIRED',$2,'+16265550147','NOT_REGISTERED',true,$3,now(),$3,now())`, [ids.hqSender, mg('7'), ids.hqPrincipal]);
  await expectError('55000', () => request({ ...ideal, phoneE164: '+16265550147' }, `key-${randomUUID()}`, ids.schoolB, ids.org2), "HQ's own texting number cannot be brought by a school");
  check((await admin.query("SELECT count(*)::int n FROM hon.audit_events WHERE entity_id = $1 AND action_code = 'communication.number_transfer.requested'", [first.transferId])).rows[0].n === 1, 'the request is audited');

  // 4. HQ decides; only an HQ owner; versioned.
  check((await claim()).length === 0, 'a REQUESTED transfer is not claimable');
  await expectError('42501', () => decide(first.transferId, 'APPROVE', 1, null, subject.owner), 'a school owner cannot approve');
  await expectError('40001', () => decide(first.transferId, 'APPROVE', 9), 'a stale version is refused');
  await expectError('22023', () => decide(first.transferId, 'MAYBE', 1), 'an unknown decision is refused');
  await expectError('22023', () => decide(first.transferId, 'REJECT', 1), 'a rejection needs a reason');
  const hqList = (await runtime.query("SELECT hon.read_hq_school_number_transfers($1, 'REQUESTED') AS data", [subject.hq])).rows[0].data;
  check(hqList.transfers.some((t) => t.transferId === first.transferId && t.schoolName === 'Ventura Dojo'), 'HQ sees the request with the school name');
  await expectError('22023', () => runtime.query("SELECT hon.read_hq_school_number_transfers($1, 'NOPE') AS data", [subject.hq]), 'an unknown status filter is refused');
  await expectError('55000', () => filed(first.transferId, 1), 'the owner cannot mark filed before the subaccount exists');
  const approved = await decide(first.transferId, 'APPROVE', 1);
  check(approved.status === 'APPROVED' && approved.version === 2 && approved.schoolName === 'Ventura Dojo', 'HQ approves');
  await expectError('55000', () => decide(first.transferId, 'REJECT', 2, 'no'), 'a decided transfer cannot be decided again');

  // 5. Worker: RETRY before a subaccount, then WAITING with the school's own subaccount.
  let [c1] = await claim();
  check(c1?.transfer_id === first.transferId && c1.attempt === 1 && c1.gaining_account_sid === null && c1.phone_e164 === ideal.phoneE164, 'the approved transfer is claimed');
  check((await claim()).length === 0, 'a leased transfer is not claimed twice');
  await expectError('40001', () => record({ ...c1, lease_token: randomUUID() }, 'RETRY'), 'a wrong lease is refused');
  await expectError('22023', () => record(c1, 'WAITING', { wait: 60 }), 'WAITING needs the subaccount');
  await expectError('22023', () => record(c1, 'RETRY', { wait: 5 }), 'a wait under a minute is refused');
  await expectError('22023', () => record(c1, 'FAILED'), 'FAILED needs a code');
  check((await record(c1, 'RETRY', { failure: 'PROVISIONING_OFF' })).status === 'APPROVED', 'RETRY with no subaccount yet returns to APPROVED');
  await due(first.transferId);
  [c1] = await claim();
  await expectError('42501', () => record(c1, 'WAITING', { account: acct('a') }), 'WAITING needs the school\'s own ACTIVE subaccount');
  await admin.query("INSERT INTO hon.school_twilio_accounts (organization_id, school_id, account_sid, status, sealed_auth_token, vault_key_id) VALUES ($1,$2,$3,'ACTIVE',$4,'staging-1'), ($5,$6,$7,'ACTIVE',$4,'staging-1')",
    [ids.org, ids.schoolA, acct('a'), `v1.${'A'.repeat(16)}.${'B'.repeat(12)}.${'C'.repeat(22)}`, ids.org2, ids.schoolB, acct('b')]);
  await expectError('42501', () => record(c1, 'WAITING', { account: acct('b') }), "another school's subaccount is refused");
  check((await record(c1, 'WAITING', { account: acct('a'), wait: 10800 })).status === 'WAITING', 'the subaccount is recorded and the transfer waits');
  const w1 = await transfer(first.transferId);
  check(w1.gaining_account_sid === acct('a') && w1.attempts === 0 && w1.next_check_at > new Date(Date.now() + 10000 * 1000), 'the gaining account is set, attempts reset, next check in three hours');
  check((await claim()).length === 0, 'a WAITING transfer is not claimed before its check time');
  check((await admin.query("SELECT count(*)::int n FROM hon.audit_events WHERE entity_id = $1 AND action_code = 'communication.number_transfer.ready'", [first.transferId])).rows[0].n === 1, 'the ready step is audited once');

  // 6. Owner and HQ record that they filed with Twilio Support.
  const shown = (await owner('SELECT hon.read_school_number_transfers($1) AS data', [subject.owner])).transfers[0];
  check(shown.gainingAccountSid === acct('a') && shown.status === 'WAITING', 'the owner sees the HON account to name in the support request');
  await expectError('40001', () => filed(first.transferId, 1), 'filing checks the version');
  const of = await filed(first.transferId, w1.version);
  check(of.ownerFiledAt && of.version === w1.version + 1, 'the owner marks they sent it');
  check((await filed(first.transferId, of.version)).version === of.version, 'marking twice changes nothing');
  await expectError('42501', () => hqUpdate(first.transferId, 'FILED', 'TW-12345', of.version, subject.owner), 'a school owner cannot record HQ filing');
  await expectError('22023', () => hqUpdate(first.transferId, 'FILED', 'bad ticket!', of.version), 'a malformed ticket is refused');
  await expectError('22023', () => hqUpdate(first.transferId, 'SOMETHING', 'x', of.version), 'an unknown HQ action is refused');
  const hf = await hqUpdate(first.transferId, 'FILED', 'TW-12345', of.version);
  check(hf.hqFiledAt && hf.hqTicket === 'TW-12345' && hf.status === 'WAITING', 'HQ records its ticket');

  // 7. A check with the number not there yet, then CONNECTED.
  await due(first.transferId);
  [c1] = await claim();
  check(c1.gaining_account_sid === acct('a') && c1.attempt === 1, 'the due check is claimed with the recorded subaccount');
  await expectError('42501', () => record(c1, 'WAITING', { account: acct('b') }), 'the gaining account never changes');
  check((await record(c1, 'WAITING', { account: acct('a'), wait: 10800 })).status === 'WAITING', 'not arrived: still waiting');
  check((await admin.query("SELECT count(*)::int n FROM hon.audit_events WHERE entity_id = $1 AND action_code = 'communication.number_transfer.ready'", [first.transferId])).rows[0].n === 1, 'a repeat check is not audited again');
  await due(first.transferId);
  [c1] = await claim();
  check((await record(c1, 'RETRY', { failure: 'PROVIDER_UNREACHABLE', wait: 600 })).status === 'WAITING', 'RETRY after a subaccount returns to WAITING');
  await due(first.transferId);
  [c1] = await claim();
  check((await record(c1, 'UNKNOWN')).status === 'WORKING', 'UNKNOWN keeps the lease for a re-read');
  const [c2] = await claim();
  check(c2?.transfer_id === first.transferId && c2.outcome_unknown === true, 'the next claim re-reads Twilio');
  await expectError('22023', () => record(c2, 'CONNECTED', { account: acct('a'), number: 'PN1', service: mg('1') }), 'a malformed number SID is refused');
  await expectError('22023', () => record(c2, 'WAITING', { account: acct('a'), number: pn('1') }), 'only CONNECTED carries a number');
  check((await record(c2, 'CONNECTED', { account: acct('a'), number: pn('1'), service: mg('1') })).status === 'CONNECTED', 'the arrived number is connected');
  const sender = (await admin.query('SELECT * FROM hon.school_text_senders WHERE school_id = $1', [ids.schoolA])).rows[0];
  check(sender.phone_e164 === ideal.phoneE164 && sender.messaging_service_sid === mg('1') && sender.twilio_account_sid === acct('a')
    && sender.status === 'DISABLED' && sender.mms_converter_confirmed === true, 'the moved number is the school\'s sender on its subaccount, off until A2P');
  const done = await transfer(first.transferId);
  check(done.provider_number_sid === pn('1') && done.outcome_unknown === false, 'the transfer keeps the number SID');
  await expectError('40001', () => record(c2, 'FAILED', { failure: 'X_LATE' }), 'a finished transfer takes no more results');
  await expectError('55000', () => cancel(first.transferId, done.version), 'a connected transfer cannot be cancelled');
  check((await admin.query("SELECT count(*)::int n FROM hon.audit_events WHERE entity_id = $1 AND action_code = 'communication.number_transfer.connected'", [first.transferId])).rows[0].n === 1, 'the connection is audited');
  await expectError('55000', () => request({ ...ideal, phoneE164: '+18055550109', losingAccountSid: acct('2') }), 'a school with a HON number cannot bring another');
  await expectError('55000', () => request({ ...ideal, losingAccountSid: acct('3') }, `key-${randomUUID()}`, ids.schoolB, ids.org2), 'a number already in HON cannot be brought again');
  await expectError('55000', () => request({ ...ideal, phoneE164: '+12065550100', losingAccountSid: acct('a') }, `key-${randomUUID()}`, ids.schoolB, ids.org2), 'a HON subaccount cannot be a losing account');

  // 8. School B: reject, cancel, give up, a number that lands after another HON number, exhaustion, lapsed plan.
  const b1 = await request({ ...ideal, phoneE164: '+12065550101', losingAccountSid: acct('4') }, `key-${randomUUID()}`, ids.schoolB, ids.org2);
  check((await decide(b1.transferId, 'REJECT', 1, 'Use the number you bought')).status === 'REJECTED', 'HQ rejects with a reason');
  const b2 = await request({ ...ideal, phoneE164: '+12065550102', losingAccountSid: acct('4') }, `key-${randomUUID()}`, ids.schoolB, ids.org2);
  await expectError('P0002', () => cancel(b2.transferId, 1), "school A's session cannot cancel school B's transfer");
  check((await cancel(b2.transferId, 1, ids.schoolB, ids.org2)).status === 'CANCELLED', 'the owner cancels');
  const b3 = await request({ ...ideal, phoneE164: '+12065550103', losingAccountSid: acct('4') }, `key-${randomUUID()}`, ids.schoolB, ids.org2);
  await decide(b3.transferId, 'APPROVE', 1);
  await admin.query("UPDATE hon.organization_entitlements SET effective_until = now() - interval '1 minute' WHERE organization_id = $1", [ids.org2]);
  check((await claim()).length === 0, 'a school whose plan lapsed is not worked on');
  await admin.query('UPDATE hon.organization_entitlements SET effective_until = NULL WHERE organization_id = $1', [ids.org2]);
  { const [c] = await claim(); await record(c, 'WAITING', { account: acct('b') }); }
  const w3 = await transfer(b3.transferId);
  await expectError('22023', () => hqUpdate(b3.transferId, 'GIVE_UP', '   ', w3.version), 'giving up needs a reason');
  const gaveUp = await hqUpdate(b3.transferId, 'GIVE_UP', 'Twilio Support declined: number is on a toll-free plan', w3.version);
  check(gaveUp.status === 'FAILED' && gaveUp.failureCode === 'TRANSFER_GIVEN_UP' && gaveUp.decisionNote.startsWith('Twilio'), 'HQ gives up with a reason the owner sees');
  const b4 = await request({ ...ideal, phoneE164: '+12065550104', losingAccountSid: acct('4') }, `key-${randomUUID()}`, ids.schoolB, ids.org2);
  await decide(b4.transferId, 'APPROVE', 1);
  { const [c] = await claim(); await record(c, 'WAITING', { account: acct('b') }); }
  // Meanwhile the school's sender got a HON number another way (an HQ fixture insert stands in for it).
  await admin.query("INSERT INTO hon.school_text_senders (organization_id, school_id, phone_e164, messaging_service_sid, status, mms_converter_confirmed, set_by_principal_id, twilio_account_sid) VALUES ($1,$2,'+12065550188',$3,'DISABLED',true,$4,$5)",
    [ids.org2, ids.schoolB, mg('8'), ids.hqPrincipal, acct('b')]);
  await due(b4.transferId);
  { const [c] = await claim(); check((await record(c, 'CONNECTED', { account: acct('b'), number: pn('4'), service: mg('4') })).status === 'FAILED', 'an arrival never overwrites another HON number'); }
  const f4 = await transfer(b4.transferId);
  check(f4.failure_code === 'SCHOOL_NUMBER_EXISTS' && f4.provider_number_sid === pn('4'), 'it fails SCHOOL_NUMBER_EXISTS, keeping the number SID for HQ');
  check((await admin.query('SELECT phone_e164 FROM hon.school_text_senders WHERE school_id = $1', [ids.schoolB])).rows[0].phone_e164 === '+12065550188', 'the existing sender is untouched');
  await admin.query('ALTER TABLE hon.school_text_senders DISABLE TRIGGER USER');
  await admin.query('DELETE FROM hon.school_text_senders WHERE school_id = $1', [ids.schoolB]);
  await admin.query('ALTER TABLE hon.school_text_senders ENABLE TRIGGER USER');
  const b5 = await request({ ...ideal, phoneE164: '+12065550105', losingAccountSid: acct('4') }, `key-${randomUUID()}`, ids.schoolB, ids.org2);
  await decide(b5.transferId, 'APPROVE', 1);
  for (let i = 0; i < 6; i += 1) { await due(b5.transferId); const [c] = await claim(); await record(c, 'RETRY', { failure: 'SUBACCOUNT_BUSY' }); }
  await due(b5.transferId);
  check((await claim()).length === 0, 'the seventh claim does not work on it');
  check((await transfer(b5.transferId)).failure_code === 'ATTEMPTS_EXHAUSTED', 'six plain retries end ATTEMPTS_EXHAUSTED');
  const b6 = await request({ ...ideal, phoneE164: '+12065550106', losingAccountSid: acct('4') }, `key-${randomUUID()}`, ids.schoolB, ids.org2);
  await decide(b6.transferId, 'APPROVE', 1);
  { const [c] = await claim(); check((await record(c, 'FAILED', { failure: 'NUMBER_ON_SUBACCOUNT_ELSEWHERE' })).status === 'FAILED', 'the worker can fail a transfer with a code'); }
  const b7 = await request({ ...ideal, phoneE164: '+12065550107', losingAccountSid: acct('4') }, `key-${randomUUID()}`, ids.schoolB, ids.org2);
  await decide(b7.transferId, 'APPROVE', 1);
  { const [c] = await claim(); await record(c, 'WAITING', { account: acct('b') }); }
  const w7 = await transfer(b7.transferId);
  check((await cancel(b7.transferId, w7.version, ids.schoolB, ids.org2)).status === 'CANCELLED', 'a WAITING transfer can be cancelled');
  check((await runtime.query('SELECT hon.read_hq_school_number_transfers($1, NULL) AS data', [subject.hq])).rows[0].data.transfers.length >= 8, 'HQ sees every transfer');

  // 9. Guard: even the table owner cannot rewrite or reopen a transfer.
  await expectError('42501', () => admin.query("UPDATE hon.school_number_transfers SET phone_e164 = '+15125550177', version = version + 1 WHERE id = $1", [b2.transferId]), "a transfer's number never changes");
  await expectError('42501', () => admin.query("UPDATE hon.school_number_transfers SET status = 'APPROVED', version = version + 1 WHERE id = $1", [b2.transferId]), 'a cancelled transfer never reopens');
  await expectError('42501', () => admin.query("UPDATE hon.school_number_transfers SET hq_ticket = 'X1', version = version + 1 WHERE id = $1", [first.transferId]), 'a connected transfer never changes');
  await expectError('42501', () => admin.query("UPDATE hon.school_number_transfers SET status = 'CONNECTED', version = version + 1 WHERE id = $1", [b1.transferId]), 'a rejected transfer never connects');
  await expectError('42501', () => admin.query('UPDATE hon.school_number_transfers SET losing_account_sid = $2, version = version + 1 WHERE id = $1', [b7.transferId, acct('5')]), 'the losing account never changes');
  await expectError('42501', () => admin.query('DELETE FROM hon.school_number_transfers WHERE id = $1', [b1.transferId]), 'a transfer is never deleted');
  await expectError('42501', () => admin.query('TRUNCATE hon.school_number_transfers'), 'transfers are never truncated');

  // 10. The deployment verifier's 0743 section (infra/postgres/011) passes here with this database's runtime role.
  {
    const verify = await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
    const start = verify.indexOf('-- School number transfers exact verification');
    const section = verify.slice(start, verify.indexOf('-- End school number transfers exact verification', start));
    const role = (await runtime.query('SELECT current_user AS r')).rows[0].r;
    check(start >= 0 && section.includes('DO $$'), 'the 011 section exists');
    await admin.query(section.replaceAll('hon_runtime', role));
    passed += 1;
  }

  console.log(`PASS: school number transfers (${passed} checks).`);
} finally {
  await cleanup();
  await Promise.all([admin.end(), runtime.end(), worker.end()]);
}
