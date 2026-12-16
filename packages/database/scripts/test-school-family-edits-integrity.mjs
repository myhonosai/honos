import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CRM_CLOSE_RUNTIME_ROLE } from './crm-close-proof-target.mjs';

// Family edits on the contact card (0787, David 2026-12-15: "family adding ... should also be able to edit or add from here"),
// through the real API service and the runtime role: add (including an existing student with no family), change role, billing
// contact, remove, with the student's primary family kept right and parent app access protected.
const { Client } = pg;
if (!process.env.DATABASE_URL || !process.env.HON_RUNTIME_DATABASE_URL) throw new Error('DATABASE_URL and HON_RUNTIME_DATABASE_URL are required.');
const connectionOptions = (connectionString) => ({ connectionString, ssl: connectionString.includes('localhost') ? false : { rejectUnauthorized: false } });
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const { FamilyMemberChangeService } = await import('../../../apps/api/dist/families/family-member-change.service.js');
const { RuntimeDatabaseService } = await import('../../../apps/api/dist/foundation/runtime-database.service.js');

const ids = Object.fromEntries(['organization', 'schoolA', 'schoolB', 'ownerUser', 'owner', 'ownerRole', 'deskUser', 'desk', 'deskRole',
  'ann', 'paul', 'sam', 'olivia', 'bo', 'foreignPerson', 'beckers', 'others', 'foreignFamily'].map((k) => [k, randomUUID()]));
const subjects = { owner: `family-edits-owner-${randomUUID()}`, desk: `family-edits-desk-${randomUUID()}` };
const admin = new Client(connectionOptions(process.env.DATABASE_URL));
const runtime = new Client(connectionOptions(process.env.HON_RUNTIME_DATABASE_URL));
let checks = 0;
const ok = (condition, message) => { if (!condition) throw new Error(message); checks += 1; };
async function refused(status, code, operation, message) {
  try { await operation(); } catch (error) {
    if (typeof error?.getStatus !== 'function' || error.getStatus() !== status) throw error;
    if (code && error.getResponse()?.code !== code) throw new Error(`${message} (code ${error.getResponse()?.code})`);
    checks += 1; return;
  }
  throw new Error(message);
}
const q = (sql, args) => admin.query(sql, args);

async function cleanup() {
  await q('BEGIN');
  try {
    for (const t of ['outbox_events', 'audit_events', 'school_family_change_requests', 'family_access_grants']) await q(`DELETE FROM hon.${t} WHERE organization_id = $1`, [ids.organization]);
    await q('DELETE FROM hon.student_profiles WHERE organization_id = $1', [ids.organization]);
    await q('DELETE FROM hon.family_members WHERE organization_id = $1', [ids.organization]);
    await q('DELETE FROM hon.families WHERE organization_id = $1', [ids.organization]);
    await q('DELETE FROM hon.principal_role_grants WHERE organization_id = $1', [ids.organization]);
    await q('DELETE FROM hon.role_permissions WHERE organization_id = $1', [ids.organization]);
    await q('DELETE FROM hon.roles WHERE organization_id = $1', [ids.organization]);
    await q('DELETE FROM hon.principals WHERE id IN ($1, $2)', [ids.owner, ids.desk]);
    await q('DELETE FROM hon.users WHERE id IN ($1, $2)', [ids.ownerUser, ids.deskUser]);
    await q('DELETE FROM hon.people WHERE organization_id = $1', [ids.organization]);
    await q('DELETE FROM hon.schools WHERE organization_id = $1', [ids.organization]);
    await q('DELETE FROM hon.organization_entitlements WHERE organization_id = $1', [ids.organization]);
    await q('DELETE FROM hon.organizations WHERE id = $1', [ids.organization]);
    await q('COMMIT');
  } catch (error) { await q('ROLLBACK'); throw error; }
}

await admin.connect();
await runtime.connect();
const database = new RuntimeDatabaseService();
const service = new FamilyMemberChangeService(database);
const context = (who, key = randomUUID()) => {
  const requestId = randomUUID();
  return { organizationId: ids.organization, schoolId: ids.schoolA, principalId: ids[who], principalType: 'HUMAN_USER', requestId, correlationId: requestId,
    idempotencyKey: key, source: 'HUMAN_UI', externalSubject: subjects[who] };
};
const change = (input, who = 'owner', key) => service.change(context(who, key), input);
const link = async (family, person) => (await q('SELECT member_role::text AS role, is_billing_contact AS billing FROM hon.family_members WHERE family_id = $1 AND person_id = $2', [family, person])).rows[0] ?? null;
const primary = async (person) => (await q('SELECT primary_family_id AS f FROM hon.student_profiles WHERE person_id = $1', [person])).rows[0];

try {
  await q('BEGIN');
  try {
    await q('INSERT INTO hon.organizations (id, legal_name, display_name) VALUES ($1, $2, $2)', [ids.organization, 'Family Edits Integrity Test']);
    await q("INSERT INTO hon.organization_entitlements (organization_id, tier, effective_from) VALUES ($1, 'CORE', clock_timestamp() - interval '1 day')", [ids.organization]);
    await q(`INSERT INTO hon.schools (id, organization_id, name, slug) VALUES ($1, $2, 'Family A', $3), ($4, $2, 'Family B', $5)`,
      [ids.schoolA, ids.organization, `fam-a-${ids.schoolA.slice(0, 8)}`, ids.schoolB, `fam-b-${ids.schoolB.slice(0, 8)}`]);
    await q('INSERT INTO hon.users (id, external_subject, email, display_name) VALUES ($1, $2, $3, $4), ($5, $6, $7, $8)',
      [ids.ownerUser, subjects.owner, `fo-${ids.ownerUser}@example.test`, 'Owner', ids.deskUser, subjects.desk, `fd-${ids.deskUser}@example.test`, 'Desk']);
    await q(`INSERT INTO hon.principals (id, principal_type, user_id, display_name) VALUES ($1, 'HUMAN_USER', $2, 'Owner'), ($3, 'HUMAN_USER', $4, 'Desk')`,
      [ids.owner, ids.ownerUser, ids.desk, ids.deskUser]);
    await q(`INSERT INTO hon.roles (id, organization_id, code, name, is_system_role) VALUES ($1, $2, 'OWNER', 'Owner', true), ($3, $2, 'DESK', 'Front desk', false)`,
      [ids.ownerRole, ids.organization, ids.deskRole]);
    await q(`INSERT INTO hon.role_permissions (role_id, organization_id, permission_code) VALUES ($1, $2, 'family.member.manage'), ($1, $2, 'student.profile.manage'),
      ($3, $2, 'family.member.manage')`, [ids.ownerRole, ids.organization, ids.deskRole]);
    await q(`INSERT INTO hon.principal_role_grants (organization_id, school_id, principal_id, role_id, granted_by_principal_id) VALUES ($1, $2, $3, $4, $3), ($1, $2, $5, $6, $3)`,
      [ids.organization, ids.schoolA, ids.owner, ids.ownerRole, ids.desk, ids.deskRole]);
    await q(`INSERT INTO hon.people (id, organization_id, school_id, given_name, family_name) VALUES ($1, $2, $3, 'Ann', 'Becker'), ($4, $2, $3, 'Paul', 'Becker'),
      ($5, $2, $3, 'Sam', 'Becker'), ($6, $2, $3, 'Olivia', 'Other'), ($7, $2, $3, 'Bo', 'Becker'), ($8, $2, $9, 'Fay', 'Foreign')`,
      [ids.ann, ids.organization, ids.schoolA, ids.paul, ids.sam, ids.olivia, ids.bo, ids.foreignPerson, ids.schoolB]);
    await q(`INSERT INTO hon.families (id, organization_id, school_id, display_name) VALUES ($1, $2, $3, 'Becker family'), ($4, $2, $3, 'Other family'), ($5, $2, $6, 'Foreign')`,
      [ids.beckers, ids.organization, ids.schoolA, ids.others, ids.foreignFamily, ids.schoolB]);
    await q(`INSERT INTO hon.family_members (organization_id, school_id, family_id, person_id, member_role, is_billing_contact) VALUES
      ($1, $2, $3, $4, 'GUARDIAN', false), ($1, $2, $5, $6, 'STUDENT', false)`, [ids.organization, ids.schoolA, ids.beckers, ids.ann, ids.others, ids.olivia]);
    // Paul is an existing student with no family (made before families, or imported); Olivia is a student of another family.
    await q(`INSERT INTO hon.student_profiles (organization_id, school_id, person_id, primary_family_id) VALUES ($1, $2, $3, NULL), ($1, $2, $4, $5)`,
      [ids.organization, ids.schoolA, ids.paul, ids.olivia, ids.others]);
    await q('COMMIT');
  } catch (error) { await q('ROLLBACK'); throw error; }

  // F2: an existing student with no family joins; the family becomes their primary family. Exact replay; key reuse refused.
  const key = randomUUID();
  const added = await change({ operation: 'ADD', familyId: ids.beckers, personId: ids.paul, role: 'STUDENT', billingContact: false }, 'owner', key);
  ok(!added.replayed && added.role === 'STUDENT', 'An existing student with no family is added as a student.');
  ok((await primary(ids.paul)).f === ids.beckers, 'The family becomes their primary family.');
  const replay = await change({ operation: 'ADD', familyId: ids.beckers, personId: ids.paul, role: 'STUDENT', billingContact: false }, 'owner', key);
  ok(replay.replayed && replay.memberId === added.memberId, 'An exact retry replays.');
  await refused(409, 'IDEMPOTENCY_KEY_REUSED', () => change({ operation: 'ADD', familyId: ids.beckers, personId: ids.sam, role: 'OTHER', billingContact: false }, 'owner', key),
    'A reused key with another change is refused.');
  await refused(409, 'FAMILY_MEMBER_EXISTS', () => change({ operation: 'ADD', familyId: ids.beckers, personId: ids.ann, role: 'GUARDIAN', billingContact: true }),
    'A person already in the family is refused.');
  await refused(409, 'STUDENT_FAMILY_CONFLICT', () => change({ operation: 'ADD', familyId: ids.beckers, personId: ids.olivia, role: 'STUDENT', billingContact: false }),
    'A student of another family is refused.');
  await refused(409, 'FAMILY_BILLING_GUARDIAN_ONLY', () => change({ operation: 'ADD', familyId: ids.beckers, personId: ids.sam, role: 'OTHER', billingContact: true }),
    'Billing contact is for parents and guardians only.');
  // F1: a role without student.profile.manage cannot make a student, but can add other roles.
  await refused(403, 'FAMILY_CHANGE_FORBIDDEN', () => change({ operation: 'ADD', familyId: ids.beckers, personId: ids.sam, role: 'STUDENT', billingContact: false }, 'desk'),
    'Front desk without student.profile.manage cannot make a student.');
  const sam = await change({ operation: 'ADD', familyId: ids.beckers, personId: ids.sam, role: 'DEPENDENT', billingContact: false }, 'desk');
  ok(sam.role === 'DEPENDENT' && !(await primary(ids.sam)), 'Front desk adds a child; no student record is made.');

  // F4: billing contact on for a guardian only.
  const billed = await change({ operation: 'SET_BILLING', familyId: ids.beckers, personId: ids.ann, billingContact: true }, 'desk');
  ok(billed.billingContact && (await link(ids.beckers, ids.ann)).billing, 'A guardian becomes billing contact.');
  await refused(409, 'FAMILY_BILLING_GUARDIAN_ONLY', () => change({ operation: 'SET_BILLING', familyId: ids.beckers, personId: ids.sam, billingContact: true }),
    'A child cannot be billing contact.');

  // F3: role changes; leaving GUARDIAN clears billing; a student stays a student; to STUDENT makes the record.
  const other = await change({ operation: 'SET_ROLE', familyId: ids.beckers, personId: ids.ann, role: 'OTHER' }, 'desk');
  ok(other.role === 'OTHER' && !other.billingContact && !(await link(ids.beckers, ids.ann)).billing, 'Leaving guardian clears billing contact.');
  await change({ operation: 'SET_ROLE', familyId: ids.beckers, personId: ids.ann, role: 'GUARDIAN' }, 'desk');
  await refused(409, 'STUDENT_ROLE_LOCKED', () => change({ operation: 'SET_ROLE', familyId: ids.beckers, personId: ids.paul, role: 'GUARDIAN' }),
    'A student stays a student.');
  await refused(403, 'FAMILY_CHANGE_FORBIDDEN', () => change({ operation: 'SET_ROLE', familyId: ids.beckers, personId: ids.sam, role: 'STUDENT' }, 'desk'),
    'Front desk cannot turn a child into a student.');
  const samStudent = await change({ operation: 'SET_ROLE', familyId: ids.beckers, personId: ids.sam, role: 'STUDENT' });
  ok(samStudent.role === 'STUDENT' && (await primary(ids.sam)).f === ids.beckers, 'To STUDENT makes the student record in this family.');

  // F5: a guardian cannot leave while the family has parent app access in effect.
  await q(`INSERT INTO hon.family_access_grants (organization_id, school_id, family_id, principal_id, access_level, granted_by_principal_id, effective_from)
    VALUES ($1, $2, $3, $4, 'PRIMARY_GUARDIAN', $4, now() - interval '1 day')`, [ids.organization, ids.schoolA, ids.beckers, ids.owner]);
  await refused(409, 'FAMILY_ACCESS_ACTIVE', () => change({ operation: 'REMOVE', familyId: ids.beckers, personId: ids.ann }), 'A guardian with parent app access in effect stays.');
  await refused(409, 'FAMILY_ACCESS_ACTIVE', () => change({ operation: 'SET_ROLE', familyId: ids.beckers, personId: ids.ann, role: 'OTHER' }),
    'A guardian cannot be demoted while the family has parent app access (no demote-then-remove).');
  await q(`UPDATE hon.family_access_grants SET effective_until = now() WHERE family_id = $1`, [ids.beckers]);
  const gone = await change({ operation: 'REMOVE', familyId: ids.beckers, personId: ids.ann }, 'desk');
  ok(gone.role === null && !(await link(ids.beckers, ids.ann)), 'With access ended, the guardian leaves the family.');

  // F5: removing a student moves their primary family to another family where they are a student, else to none.
  await q(`INSERT INTO hon.family_members (organization_id, school_id, family_id, person_id, member_role) VALUES ($1, $2, $3, $4, 'STUDENT')`,
    [ids.organization, ids.schoolA, ids.others, ids.paul]);
  await refused(403, 'FAMILY_CHANGE_FORBIDDEN', () => change({ operation: 'REMOVE', familyId: ids.beckers, personId: ids.paul }, 'desk'), 'Front desk cannot remove a student.');
  await change({ operation: 'REMOVE', familyId: ids.beckers, personId: ids.paul });
  ok((await primary(ids.paul)).f === ids.others, 'The primary family moves to their other family.');
  await change({ operation: 'REMOVE', familyId: ids.others, personId: ids.paul });
  ok((await primary(ids.paul)).f === null, 'With no other family, the student keeps their record without a family.');
  ok((await q('SELECT count(*)::int AS n FROM hon.student_profiles WHERE person_id = $1', [ids.paul])).rows[0].n === 1, 'The student record itself stays.');

  // A suspended plan changes nothing, even for the owner.
  const access = (await q('SELECT status FROM hon.organization_entitlements WHERE organization_id = $1', [ids.organization])).rows[0]?.status;
  await q("UPDATE hon.organization_entitlements SET status = 'SUSPENDED', updated_at = clock_timestamp() WHERE organization_id = $1", [ids.organization]);
  try {
    await refused(403, null, () => change({ operation: 'ADD', familyId: ids.beckers, personId: ids.bo, role: 'OTHER', billingContact: false }),
      'A suspended plan changes nothing through the API.');
    // The database refuses on its own too (not only the API's tier check).
    await runtime.query('BEGIN');
    try {
      await runtime.query(`SELECT set_config('app.hon_organization_id',$1,true), set_config('app.hon_school_id',$2,true), set_config('app.hon_principal_id',$3,true),
        set_config('app.hon_principal_type','HUMAN_USER',true), set_config('app.hon_source','HUMAN_UI',true), set_config('app.hon_external_subject',$4,true),
        set_config('app.hon_action_request_id','',true), set_config('app.hon_delegated_by_principal_id','',true)`, [ids.organization, ids.schoolA, ids.owner, subjects.owner]);
      await runtime.query('SELECT hon.change_school_family_member($1,$2::jsonb,$3,$4,$5)', [subjects.owner,
        JSON.stringify({ operation: 'ADD', familyId: ids.beckers, personId: ids.bo, role: 'OTHER', billingContact: false }), randomUUID(), randomUUID(), randomUUID()]);
      throw new Error('A suspended plan must be refused by the database.');
    } catch (error) { if (error?.code !== '42501') throw error; checks += 1; } finally { await runtime.query('ROLLBACK'); }
  } finally { await q('UPDATE hon.organization_entitlements SET status = $2, updated_at = clock_timestamp() WHERE organization_id = $1', [ids.organization, access]); }

  // Not found and foreign.
  await refused(404, 'FAMILY_NOT_FOUND', () => change({ operation: 'ADD', familyId: ids.foreignFamily, personId: ids.bo, role: 'OTHER', billingContact: false }), 'Another school\'s family is not found.');
  await refused(404, 'FAMILY_PERSON_NOT_FOUND', () => change({ operation: 'ADD', familyId: ids.beckers, personId: ids.foreignPerson, role: 'OTHER', billingContact: false }), 'Another school\'s person is not found.');
  await refused(404, 'FAMILY_MEMBER_NOT_FOUND', () => change({ operation: 'REMOVE', familyId: ids.beckers, personId: ids.bo }), 'A person not in the family is not found.');
  await refused(400, 'INVALID_FAMILY_CHANGE', () => change({ operation: 'REMOVE', familyId: ids.beckers, personId: ids.bo, extra: true }), 'Unknown fields are refused.');

  // Evidence: one audit row and one inert event per change; nothing else.
  const audits = (await q("SELECT count(*)::int AS n FROM hon.audit_events WHERE organization_id = $1 AND action_code = 'family.member.change'", [ids.organization])).rows[0].n;
  const events = (await q("SELECT count(*)::int AS n FROM hon.outbox_events WHERE organization_id = $1 AND event_type = 'family.member.changed'", [ids.organization])).rows[0].n;
  ok(audits === 9 && events === 9, `One audit row and one event per change (${audits}/${events}).`);
  const otherEvents = (await q("SELECT count(*)::int AS n FROM hon.outbox_events WHERE organization_id = $1 AND event_type <> 'family.member.changed'", [ids.organization])).rows[0].n;
  ok(otherEvents === 0, 'No other event (no message, charge or AI) is queued.');

  // The runtime role: only the entry point; no UPDATE/DELETE on the family tables; no access to the request table; the subject must be the session's.
  const posture = (await runtime.query(`SELECT has_table_privilege(current_user,'hon.family_members','UPDATE') OR has_table_privilege(current_user,'hon.family_members','DELETE')
    OR has_table_privilege(current_user,'hon.student_profiles','UPDATE') AS write, has_table_privilege(current_user,'hon.school_family_change_requests','SELECT') AS req`)).rows[0];
  ok(!posture.write && !posture.req, 'The runtime role cannot write the family tables or read the request table directly.');
  await runtime.query('BEGIN');
  try {
    await runtime.query(`SELECT set_config('app.hon_organization_id',$1,true), set_config('app.hon_school_id',$2,true), set_config('app.hon_principal_id',$3,true),
      set_config('app.hon_principal_type','HUMAN_USER',true), set_config('app.hon_source','HUMAN_UI',true), set_config('app.hon_external_subject',$4,true),
      set_config('app.hon_action_request_id','',true), set_config('app.hon_delegated_by_principal_id','',true)`, [ids.organization, ids.schoolA, ids.desk, subjects.desk]);
    await runtime.query('SELECT hon.change_school_family_member($1,$2::jsonb,$3,$4,$5)', [subjects.owner,
      JSON.stringify({ operation: 'REMOVE', familyId: ids.beckers, personId: ids.sam }), randomUUID(), randomUUID(), randomUUID()]);
    throw new Error('Another person\'s subject must be refused.');
  } catch (error) { if (error?.code !== '42501') throw error; checks += 1; } finally { await runtime.query('ROLLBACK'); }

  // The 0787 section of 011, with this fixture's runtime role.
  const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
  const section = verify.split('-- Family edits on the contact card exact verification (0787)')[1]?.split('-- End family edits exact verification.')[0];
  ok(section, '0787 verification section present');
  await q(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1;

  console.log(`PASS (${checks} checks): family edits (0787): an existing student with no family joins and gets a primary family, replay and key reuse, existing member, student of another family and non-guardian billing refused, student steps need student.profile.manage, billing contact on/off, leaving guardian clears billing, a student stays a student, to STUDENT makes the record, a guardian with parent app access in effect stays (no remove, no demotion), a suspended plan changes nothing, removing a student moves their primary family (else none, record kept), other schools not found, one audit row and one inert event per change, runtime has only the entry point, another subject refused, and the 011 section.`);
} finally {
  await cleanup();
  await runtime.end();
  await admin.end();
  await database.onModuleDestroy?.();
}
