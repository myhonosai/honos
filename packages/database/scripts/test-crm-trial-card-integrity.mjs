import pg from 'pg';
import { randomUUID } from 'node:crypto';

// Contact card appointments (David, 2026-12-15: "appointments should also be able to edit or add from here"):
// one person's appointments with ids and versions, the lead a new trial is booked on, and moving a scheduled
// trial, through the real API services against the runtime role. No migration: the runtime role already
// holds SELECT/INSERT/UPDATE on hon.crm_appointments (0044) and nothing here adds a grant.
const { Client } = pg;
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for CRM trial card integrity tests.');
if (!process.env.HON_RUNTIME_DATABASE_URL) throw new Error('HON_RUNTIME_DATABASE_URL is required for CRM trial card integrity tests.');
const connectionOptions = (connectionString) => ({ connectionString, ssl: connectionString.includes('localhost') ? false : { rejectUnauthorized: false } });

const { TrialAppointmentService } = await import('../../../apps/api/dist/crm/trial-appointment.service.js');
const { TrialAppointmentOutcomeService } = await import('../../../apps/api/dist/crm/trial-appointment-outcome.service.js');
const { TrialAppointmentRescheduleService } = await import('../../../apps/api/dist/crm/trial-appointment-reschedule.service.js');
const { TrialAppointmentRescheduleController, TrialAppointmentPersonController } = await import('../../../apps/api/dist/crm/trial-appointment-card.controller.js');
const { TrialAppointmentOutcomeController } = await import('../../../apps/api/dist/crm/trial-appointment-outcome.controller.js');
const { TrialAppointmentController } = await import('../../../apps/api/dist/crm/trial-appointment.controller.js');
const { RuntimeDatabaseService } = await import('../../../apps/api/dist/foundation/runtime-database.service.js');

const ids = Object.fromEntries([
  'organization', 'schoolA', 'schoolB', 'user', 'principal', 'ownerRole', 'staffUser', 'staffPrincipal', 'staffRole',
  'person', 'personLost', 'personNone', 'personForeign', 'pipelineA', 'pipelineB', 'stageA', 'stageB',
  'leadOld', 'leadOpen', 'leadLost', 'leadForeign', 'trial', 'pastTrial', 'consultation', 'foreignTrial',
].map((key) => [key, randomUUID()]));
const ownerSubject = `crm-trial-card-${randomUUID()}`;
const staffSubject = `crm-trial-card-staff-${randomUUID()}`;
const administrator = new Client(connectionOptions(process.env.DATABASE_URL));
let checks = 0;
function assert(condition, message) { if (!condition) throw new Error(message); checks += 1; }
async function expectStatus(status, operation, message, code) {
  try { await operation(); } catch (error) {
    if (typeof error?.getStatus !== 'function' || error.getStatus() !== status) throw error;
    if (code && error.getResponse()?.code !== code) throw new Error(`${message} (code ${error.getResponse()?.code})`);
    checks += 1; return error.getResponse();
  }
  throw new Error(message);
}

const HOUR = 3_600_000;
const at = (hours) => new Date(Date.now() + hours * HOUR).toISOString();

async function cleanup() {
  await administrator.query('BEGIN');
  try {
    // Walk-in visits and devices guard themselves; the proof's own rows are removed with their user triggers off.
    for (const table of ['walkin_visits', 'walkin_kiosk_devices']) {
      await administrator.query(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);
      await administrator.query(`DELETE FROM hon.${table} WHERE organization_id = $1`, [ids.organization]);
      await administrator.query(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);
    }
    await administrator.query('DELETE FROM hon.class_sessions WHERE organization_id = $1', [ids.organization]);
    await administrator.query('DELETE FROM hon.programs WHERE organization_id = $1', [ids.organization]);
    for (const table of ['outbox_events', 'audit_events', 'idempotency_records', 'crm_appointments']) {
      await administrator.query(`DELETE FROM hon.${table} WHERE organization_id = $1`, [ids.organization]);
    }
    await administrator.query('DELETE FROM hon.principal_role_grants WHERE principal_id IN ($1, $2)', [ids.principal, ids.staffPrincipal]);
    await administrator.query('DELETE FROM hon.roles WHERE id IN ($1, $2)', [ids.ownerRole, ids.staffRole]);
    await administrator.query('ALTER TABLE hon.crm_lead_attributions DISABLE TRIGGER USER');
    await administrator.query('DELETE FROM hon.crm_lead_attributions WHERE organization_id = $1', [ids.organization]);
    await administrator.query('ALTER TABLE hon.crm_lead_attributions ENABLE TRIGGER USER');
    await administrator.query('DELETE FROM hon.crm_leads WHERE organization_id = $1', [ids.organization]);
    await administrator.query('DELETE FROM hon.crm_pipeline_stages WHERE organization_id = $1', [ids.organization]);
    await administrator.query('DELETE FROM hon.crm_pipelines WHERE organization_id = $1', [ids.organization]);
    await administrator.query('DELETE FROM hon.principals WHERE id IN ($1, $2)', [ids.principal, ids.staffPrincipal]);
    await administrator.query('DELETE FROM hon.users WHERE id IN ($1, $2)', [ids.user, ids.staffUser]);
    await administrator.query('DELETE FROM hon.people WHERE organization_id = $1', [ids.organization]);
    await administrator.query('DELETE FROM hon.schools WHERE id IN ($1, $2)', [ids.schoolA, ids.schoolB]);
    await administrator.query('DELETE FROM hon.organization_entitlements WHERE organization_id = $1', [ids.organization]);
    await administrator.query('DELETE FROM hon.organizations WHERE id = $1', [ids.organization]);
    await administrator.query('COMMIT');
  } catch (error) { await administrator.query('ROLLBACK'); throw error; }
}

await administrator.connect();
const database = new RuntimeDatabaseService();
const trials = new TrialAppointmentService(database);
const moves = new TrialAppointmentRescheduleController(database, new TrialAppointmentRescheduleService(database));
const reads = new TrialAppointmentPersonController(database, trials);
const outcomes = new TrialAppointmentOutcomeController(database, new TrialAppointmentOutcomeService(database));
const booking = new TrialAppointmentController(database, trials);
const owner = { honIdentity: { externalSubject: ownerSubject } };
const staff = { honIdentity: { externalSubject: staffSubject } };
const capture = () => ({ statusCode: undefined, status(code) { this.statusCode = code; return this; } });
const move = (appointmentId, input, key = randomUUID(), request = owner) => moves.reschedule(ids.organization, ids.schoolA, appointmentId, key, input, request);
const read = (personId, request = owner) => reads.listForPerson(ids.organization, ids.schoolA, personId, request);
const auditCount = async (action, entity) => Number((await administrator.query(
  'SELECT count(*) FROM hon.audit_events WHERE organization_id = $1 AND action_code = $2 AND entity_id = $3', [ids.organization, action, entity])).rows[0].count);
const eventCount = async (type, entity) => Number((await administrator.query(
  'SELECT count(*) FROM hon.outbox_events WHERE organization_id = $1 AND event_type = $2 AND aggregate_id = $3', [ids.organization, type, entity])).rows[0].count);

try {
  await administrator.query('BEGIN');
  try {
    const q = (sql, args) => administrator.query(sql, args);
    await q('INSERT INTO hon.organizations (id, legal_name, display_name) VALUES ($1, $2, $2)', [ids.organization, 'CRM Trial Card Integrity Test']);
    await q("INSERT INTO hon.organization_entitlements (organization_id, tier, effective_from) VALUES ($1, 'CORE', clock_timestamp() - interval '1 day')", [ids.organization]);
    await q(`INSERT INTO hon.schools (id, organization_id, name, slug) VALUES ($1, $2, 'Card School A', $3), ($4, $2, 'Card School B', $5)`,
      [ids.schoolA, ids.organization, `card-a-${ids.schoolA.slice(0, 8)}`, ids.schoolB, `card-b-${ids.schoolB.slice(0, 8)}`]);
    await q('INSERT INTO hon.users (id, external_subject, email, display_name) VALUES ($1, $2, $3, $4), ($5, $6, $7, $8)',
      [ids.user, ownerSubject, `card-${ids.user}@example.test`, 'Card Owner', ids.staffUser, staffSubject, `card-${ids.staffUser}@example.test`, 'Card Staff']);
    await q(`INSERT INTO hon.principals (id, principal_type, user_id, display_name) VALUES ($1, 'HUMAN_USER', $2, 'Card Owner'), ($3, 'HUMAN_USER', $4, 'Card Staff')`,
      [ids.principal, ids.user, ids.staffPrincipal, ids.staffUser]);
    await q(`INSERT INTO hon.roles (id, organization_id, code, name, is_system_role) VALUES ($1, $2, 'OWNER', 'School Owner', true), ($3, $2, 'OUTCOMES', 'Outcomes only', false)`,
      [ids.ownerRole, ids.organization, ids.staffRole]);
    await q(`INSERT INTO hon.role_permissions (role_id, organization_id, permission_code) VALUES ($1, $2, 'crm.trial.schedule'), ($1, $2, 'crm.trial.manage'), ($3, $2, 'crm.trial.manage')`,
      [ids.ownerRole, ids.organization, ids.staffRole]);
    await q(`INSERT INTO hon.principal_role_grants (organization_id, school_id, principal_id, role_id, granted_by_principal_id) VALUES ($1, $2, $3, $4, $3), ($1, $2, $5, $6, $3)`,
      [ids.organization, ids.schoolA, ids.principal, ids.ownerRole, ids.staffPrincipal, ids.staffRole]);
    await q(`INSERT INTO hon.people (id, organization_id, school_id, given_name, family_name) VALUES
      ($1, $2, $3, 'Paul', 'Becker'), ($4, $2, $3, 'Lou', 'Lost'), ($5, $2, $3, 'Nia', 'None'), ($6, $2, $7, 'Fay', 'Foreign')`,
      [ids.person, ids.organization, ids.schoolA, ids.personLost, ids.personNone, ids.personForeign, ids.schoolB]);
    await q(`INSERT INTO hon.crm_pipelines (id, organization_id, school_id, name) VALUES ($1, $2, $3, 'A'), ($4, $2, $5, 'B')`,
      [ids.pipelineA, ids.organization, ids.schoolA, ids.pipelineB, ids.schoolB]);
    await q(`INSERT INTO hon.crm_pipeline_stages (id, organization_id, school_id, pipeline_id, name, position) VALUES ($1, $2, $3, $4, 'New', 1), ($5, $2, $6, $7, 'New', 1)`,
      [ids.stageA, ids.organization, ids.schoolA, ids.pipelineA, ids.stageB, ids.schoolB, ids.pipelineB]);
    // Paul has an older closed lead and a newer open one; Lou only a lost lead; Nia none; Fay is in school B.
    await q(`INSERT INTO hon.crm_leads (id, organization_id, school_id, primary_person_id, pipeline_id, pipeline_stage_id, status, created_at) VALUES
      ($1, $2, $3, $4, $5, $6, 'LOST', now() - interval '30 days'),
      ($7, $2, $3, $4, $5, $6, 'OPEN', now() - interval '2 days'),
      ($8, $2, $3, $9, $5, $6, 'LOST', now() - interval '5 days'),
      ($10, $2, $11, $12, $13, $14, 'OPEN', now())`,
      [ids.leadOld, ids.organization, ids.schoolA, ids.person, ids.pipelineA, ids.stageA, ids.leadOpen, ids.leadLost, ids.personLost,
        ids.leadForeign, ids.schoolB, ids.personForeign, ids.pipelineB, ids.stageB]);
    await q(`INSERT INTO hon.crm_appointments (id, organization_id, school_id, crm_lead_id, appointment_type, status, starts_at, ends_at, location, notes, created_by_principal_id) VALUES
      ($1, $2, $3, $4, 'TRIAL', 'SCHEDULED', $5, $6, 'Main mat', 'Bring water', $7),
      ($8, $2, $3, $4, 'TRIAL', 'SCHEDULED', now() - interval '3 days', now() - interval '3 days' + interval '1 hour', NULL, NULL, $7),
      ($9, $2, $3, $10, 'CONSULTATION', 'SCHEDULED', $11, $12, NULL, NULL, $7),
      ($13, $2, $14, $15, 'TRIAL', 'SCHEDULED', $5, $6, NULL, NULL, $7)`,
      [ids.trial, ids.organization, ids.schoolA, ids.leadOpen, at(24), at(25), ids.principal, ids.pastTrial, ids.consultation, ids.leadOld, at(48), at(49),
        ids.foreignTrial, ids.schoolB, ids.leadForeign]);
    await q('COMMIT');
  } catch (error) { await administrator.query('ROLLBACK'); throw error; }

  // 1. The person read: every lead Paul is the main person of, newest start first, with ids and versions.
  const first = await read(ids.person);
  assert(first.data.bookingLeadId === ids.leadOpen, 'A new trial is booked on the newest OPEN lead.');
  assert(JSON.stringify(first.data.appointments.map((a) => a.id)) === JSON.stringify([ids.consultation, ids.trial, ids.pastTrial]), 'Appointments come newest start first across both leads.');
  assert(first.data.appointments.every((a) => a.version === 1 && a.createdByPrincipalId === ids.principal), 'Each appointment carries its version for a later command.');
  assert(!first.meta.crmAccess, 'Full access adds no read-only marker.');
  const lost = await read(ids.personLost);
  assert(lost.data.bookingLeadId === ids.leadLost && lost.data.appointments.length === 0, 'With no open lead, the newest lead is used.');
  const none = await read(ids.personNone);
  assert(none.data.bookingLeadId === null && none.data.appointments.length === 0, 'A person with no lead has nothing to book on.');
  await expectStatus(404, () => read(ids.personForeign), 'A person in another school is not found.');
  const staffRead = await read(ids.person, staff);
  assert(staffRead.data.appointments.length === 3, 'Outcome-only staff can read appointments.');
  await expectStatus(403, () => reads.listForPerson(ids.organization, ids.schoolB, ids.personForeign, owner), 'A school without a grant is refused.');

  // 2. Move the trial: times and version change; lead, type, status, location and notes do not.
  const key = randomUUID();
  const input = { startsAt: at(72), endsAt: at(73), expectedVersion: 1 };
  const moved = await move(ids.trial, input, key);
  assert(!moved.meta.replayed && moved.data.version === 2, 'A move bumps the version once.');
  assert(moved.data.startsAt === input.startsAt && moved.data.endsAt === input.endsAt, 'A move stores the new times.');
  const stored = (await administrator.query('SELECT crm_lead_id, appointment_type::text, status::text, location, notes, version, starts_at FROM hon.crm_appointments WHERE id = $1', [ids.trial])).rows[0];
  assert(stored.crm_lead_id === ids.leadOpen && stored.appointment_type === 'TRIAL' && stored.status === 'SCHEDULED' && stored.location === 'Main mat'
    && stored.notes === 'Bring water' && stored.version === 2 && stored.starts_at.toISOString() === input.startsAt, 'Only times and version changed in the row.');
  assert(await auditCount('crm.trial.reschedule', ids.trial) === 1, 'One audit row for the move.');
  assert(await eventCount('crm.trial.rescheduled', ids.trial) === 1, 'One outbox event for the move.');
  const audit = (await administrator.query("SELECT prior_state, next_state, source::text FROM hon.audit_events WHERE action_code = 'crm.trial.reschedule' AND entity_id = $1", [ids.trial])).rows[0];
  assert(audit.prior_state.version === 1 && audit.next_state.version === 2 && audit.source === 'HUMAN_UI', 'The audit row records the old and new version from the human UI.');

  // Exact replay answers the first result without a second write; a reused key with other times is refused.
  const replay = await move(ids.trial, input, key);
  assert(replay.meta.replayed && replay.data.version === 2, 'An exact retry replays the move.');
  assert(await auditCount('crm.trial.reschedule', ids.trial) === 1, 'A replay writes no second audit row.');
  await expectStatus(409, () => move(ids.trial, { ...input, startsAt: at(80), endsAt: at(81) }, key), 'A reused key with other times is refused.', 'IDEMPOTENCY_KEY_REUSED');
  await expectStatus(409, () => move(ids.trial, { startsAt: at(90), endsAt: at(91), expectedVersion: 1 }), 'A stale version is refused.', 'VERSION_CONFLICT');
  await expectStatus(400, () => move(ids.trial, { startsAt: at(-1), endsAt: at(1), expectedVersion: 2 }), 'A start in the past is refused.');
  await expectStatus(400, () => move(ids.trial, { startsAt: at(24 * 91), endsAt: at(24 * 91 + 1), expectedVersion: 2 }), 'More than 90 days ahead is refused.');
  await expectStatus(409, () => move(ids.consultation, { startsAt: at(30), endsAt: at(31), expectedVersion: 1 }), 'A consultation is not moved here.', 'CRM_APPOINTMENT_NOT_TRIAL');
  await expectStatus(404, () => move(ids.foreignTrial, { startsAt: at(30), endsAt: at(31), expectedVersion: 1 }), 'A trial in another school is not found.');
  await expectStatus(409, () => move(ids.pastTrial, { startsAt: at(30), endsAt: at(31), expectedVersion: 1 }),
    'A past, still-scheduled trial cannot become a second active trial for the lead.', 'TRIAL_ALREADY_SCHEDULED');
  await expectStatus(403, () => move(ids.trial, { startsAt: at(30), endsAt: at(31), expectedVersion: 2 }, randomUUID(), staff), 'Outcome-only staff cannot move a trial.');
  await expectStatus(409, () => moves.reschedule(ids.organization, ids.schoolA, ids.trial, undefined, { startsAt: at(30), endsAt: at(31), expectedVersion: 2 }, owner),
    'A move needs an Idempotency-Key.', 'IDEMPOTENCY_KEY_REQUIRED');

  // Two moves racing on the same version: exactly one wins.
  const race = await Promise.allSettled([move(ids.trial, { startsAt: at(100), endsAt: at(101), expectedVersion: 2 }), move(ids.trial, { startsAt: at(110), endsAt: at(111), expectedVersion: 2 })]);
  assert(race.filter((r) => r.status === 'fulfilled').length === 1, 'Exactly one of two racing moves wins.');
  const loser = race.find((r) => r.status === 'rejected');
  assert(loser.reason.getStatus?.() === 409 && loser.reason.getResponse().code === 'VERSION_CONFLICT', 'The racing loser gets a version conflict.');

  // A move and a new booking for the same lead are serialized on the lead's trial lock: after the past trial is closed
  // the active one stays the only one, and booking another is still refused.
  await expectStatus(409, () => booking.schedule(ids.organization, ids.schoolA, ids.leadOpen, randomUUID(), { startsAt: at(200), endsAt: at(201) }, owner, capture()),
    'Booking while the moved trial is active is refused.', 'TRIAL_ALREADY_SCHEDULED');

  // Closing it from the card uses the existing outcome command; a closed trial cannot be moved.
  const current = (await read(ids.person)).data.appointments.find((a) => a.id === ids.trial);
  assert(current.version === 3, 'The card read sees the winning version.');
  const done = await outcomes.record(ids.organization, ids.schoolA, ids.trial, randomUUID(), { status: 'COMPLETED', expectedVersion: 3 }, owner, capture());
  assert(done.data.status === 'COMPLETED' && done.data.version === 4, 'The trial is marked completed.');
  await expectStatus(409, () => move(ids.trial, { startsAt: at(30), endsAt: at(31), expectedVersion: 4 }), 'A completed trial cannot be moved.', 'CRM_APPOINTMENT_NOT_SCHEDULED');

  // With the active trial closed, the past trial can now be moved forward.
  const revived = await move(ids.pastTrial, { startsAt: at(30), endsAt: at(31), expectedVersion: 1 });
  assert(revived.data.status === 'SCHEDULED' && revived.data.version === 2, 'A past, unclosed trial can be moved forward once no other trial is active.');

  // A trial the walk-in kiosk booked into a class (0537) holds that class seat: it is named on the read and never moved.
  const visit = randomUUID(), kioskSession = randomUUID(), kioskProgram = randomUUID(), device = randomUUID();
  await administrator.query('BEGIN');
  try {
    await administrator.query('INSERT INTO hon.programs(id,organization_id,school_id,name,status) VALUES($1,$2,$3,$4,$5)', [kioskProgram, ids.organization, ids.schoolA, 'Kiosk trial class', 'SCHEDULED']);
    await administrator.query(`INSERT INTO hon.class_sessions(id,organization_id,school_id,program_id,name,starts_at,ends_at,capacity,booking_policy,status)
      VALUES($1,$2,$3,$4,'Little Dragons',clock_timestamp()+interval '2 days',clock_timestamp()+interval '2 days 1 hour',10,'OPTIONAL_BOOKING','SCHEDULED')`,
      [kioskSession, ids.organization, ids.schoolA, kioskProgram]);
    // The proof stands in for the kiosk: its guards are off only inside this transaction.
    for (const table of ['walkin_kiosk_devices', 'walkin_visits']) await administrator.query(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);
    await administrator.query(`INSERT INTO hon.walkin_kiosk_devices(id,organization_id,school_id,label,token_digest,started_by,ends_at)
      VALUES($1,$2,$3,'Front desk',$4,$5,clock_timestamp()+interval '1 hour')`, [device, ids.organization, ids.schoolA, 'b'.repeat(64), ids.principal]);
    await administrator.query(`INSERT INTO hon.walkin_visits(id,organization_id,school_id,device_id,lead_id,contact_person_id,language,settings_version,offer_key,offer_kind,offer_name,
      price_minor,currency,emergency_name,emergency_phone,heard_from,marketing_opt_in,local_date,payment_state,key_hash,payload_hash,trial_session_id,trial_appointment_id)
      VALUES($1,$2,$3,$4,$5,$6,'en',1,'trial','TRIAL','Free trial',0,'USD','','','',false,current_date,'FREE',$7,$7,$8,$9)`,
      [visit, ids.organization, ids.schoolA, device, ids.leadOld, ids.person, 'a'.repeat(64), kioskSession, ids.pastTrial]);
    for (const table of ['walkin_kiosk_devices', 'walkin_visits']) await administrator.query(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);
    await administrator.query('COMMIT');
  } catch (error) { await administrator.query('ROLLBACK'); throw error; }
  const kioskRead = await read(ids.person);
  assert(JSON.stringify(kioskRead.data.inClassAppointmentIds) === JSON.stringify([ids.pastTrial]), 'The read names the trial the kiosk booked into a class, and only it.');
  await expectStatus(409, () => move(ids.pastTrial, { startsAt: at(40), endsAt: at(41), expectedVersion: 2 }),
    'A trial booked into a class at the walk-in kiosk is not moved (cancel and book again).', 'CRM_TRIAL_BOOKED_IN_CLASS');
  const kept = (await administrator.query('SELECT version, starts_at FROM hon.crm_appointments WHERE id = $1', [ids.pastTrial])).rows[0];
  assert(kept.version === 2 && kept.starts_at.toISOString() === revived.data.startsAt, 'The refused move changed nothing.');
  assert(JSON.stringify((await read(ids.person, staff)).data.inClassAppointmentIds) === JSON.stringify([ids.pastTrial]), 'Outcome-only staff see the same mark.');
  // The predicate only answers for the session school.
  const otherSchool = await administrator.query(`SELECT set_config('app.hon_organization_id',$1,false), set_config('app.hon_school_id',$2,false)`, [ids.organization, ids.schoolB])
    .then(() => administrator.query('SELECT hon.crm_trial_booked_in_class($1) AS b', [ids.pastTrial]));
  assert(otherSchool.rows[0].b === false, 'From another school the predicate says no.');
  await administrator.query(`SELECT set_config('app.hon_organization_id','',false), set_config('app.hon_school_id','',false)`);

  // The runtime role still has no DELETE and nothing outside crm_appointments was written by a move.
  const runtime = new Client(connectionOptions(process.env.HON_RUNTIME_DATABASE_URL));
  await runtime.connect();
  const runtimeGrants = (await runtime.query(`SELECT has_table_privilege(current_user, 'hon.crm_appointments', 'DELETE') AS d,
    has_table_privilege(current_user, 'hon.crm_appointments', 'UPDATE') AS u`)).rows[0];
  await runtime.end();
  assert(!runtimeGrants.d && runtimeGrants.u, 'Runtime grants on crm_appointments are unchanged (UPDATE, no DELETE).');
  const leads = (await administrator.query('SELECT status::text, version FROM hon.crm_leads WHERE id = $1', [ids.leadOpen])).rows[0];
  assert(leads.status === 'OPEN' && leads.version === 1, 'A move never touches the lead.');

  console.log(`PASS (${checks} checks): contact card appointments: one person's appointments across their leads (newest first, ids and versions), the lead a trial is booked on (newest open, else newest, else none), other schools not found; moving a scheduled trial changes only its times and version with audit and an inert event, exact replay, key reuse, stale version, past or >90 days, consultation, foreign, second active trial for the lead, outcome-only staff and missing key refused, two racing moves leave one winner, booking still refused while active, a closed trial cannot move, a trial the walk-in kiosk booked into a class is marked on the read and never moved (0787 predicate, session school only), and runtime grants unchanged.`);
} finally {
  await cleanup();
  await administrator.end();
  await database.onModuleDestroy?.();
}
