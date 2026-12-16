import pg from 'pg';
import { randomUUID } from 'node:crypto';

const { Client } = pg;
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for communication send-later integrity tests.');
if (!process.env.HON_RUNTIME_DATABASE_URL) throw new Error('HON_RUNTIME_DATABASE_URL is required for communication send-later integrity tests.');

const connectionOptions = (connectionString) => ({
  connectionString,
  ssl: connectionString.includes('localhost') ? false : { rejectUnauthorized: false },
});

const { CommunicationMessageController } = await import('../../../apps/api/dist/communication/communication-message.controller.js');
const { CommunicationMessageService } = await import('../../../apps/api/dist/communication/communication-message.service.js');
const { RuntimeDatabaseService } = await import('../../../apps/api/dist/foundation/runtime-database.service.js');

const ids = Object.fromEntries([
  'organization', 'schoolA', 'schoolB', 'user', 'principal', 'ownerRole', 'personA', 'personB', 'foreignMessage', 'personC',
].map((key) => [key, randomUUID()]));
const externalSubject = `communication-send-later-${randomUUID()}`;
const administrator = new Client(connectionOptions(process.env.DATABASE_URL));
const runtime = new Client(connectionOptions(process.env.HON_RUNTIME_DATABASE_URL));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function responseCapture() {
  return {
    statusCode: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
  };
}

function messageInput(overrides = {}) {
  return {
    recipientPersonId: ids.personA,
    channel: 'SMS',
    content: 'Your class is scheduled for tomorrow.',
    ...overrides,
  };
}

async function expectStatus(expectedStatus, operation, message) {
  try {
    await operation();
    throw new Error(message);
  } catch (error) {
    if (error instanceof Error && error.message === message) throw error;
    if (typeof error?.getStatus !== 'function' || error.getStatus() !== expectedStatus) throw error;
  }
}

async function expectDatabaseError(expectedCode, operation, message) {
  try {
    await operation();
    throw new Error(message);
  } catch (error) {
    if (error instanceof Error && error.message === message) throw error;
    if (error?.code !== expectedCode) throw error;
  }
}

async function cleanupFixtures() {
  await administrator.query('BEGIN');
  try {
    await administrator.query('DELETE FROM hon.outbox_delivery_attempts WHERE organization_id = $1', [ids.organization]);
    await administrator.query('DELETE FROM hon.outbox_events WHERE organization_id = $1', [ids.organization]);
    await administrator.query('DELETE FROM hon.audit_events WHERE organization_id = $1', [ids.organization]);
    await administrator.query('DELETE FROM hon.idempotency_records WHERE organization_id = $1', [ids.organization]);
    await administrator.query('DELETE FROM hon.communication_messages WHERE organization_id = $1', [ids.organization]);
    await administrator.query('DELETE FROM hon.communication_consents WHERE organization_id = $1', [ids.organization]);
    await administrator.query('DELETE FROM hon.principal_role_grants WHERE principal_id = $1', [ids.principal]);
    await administrator.query('DELETE FROM hon.role_permissions WHERE role_id = $1', [ids.ownerRole]);
    await administrator.query('DELETE FROM hon.roles WHERE id = $1', [ids.ownerRole]);
    await administrator.query('DELETE FROM hon.principals WHERE id = $1', [ids.principal]);
    await administrator.query('DELETE FROM hon.users WHERE id = $1', [ids.user]);
    await administrator.query('DELETE FROM hon.people WHERE organization_id = $1', [ids.organization]);
    await administrator.query('DELETE FROM hon.schools WHERE id IN ($1, $2)', [ids.schoolA, ids.schoolB]);
    await administrator.query('DELETE FROM hon.organizations WHERE id = $1', [ids.organization]);
    await administrator.query('COMMIT');
  } catch (error) {
    await administrator.query('ROLLBACK');
    throw error;
  }
}

await administrator.connect();
await runtime.connect();
const database = new RuntimeDatabaseService();
const service = new CommunicationMessageService(database);
const controller = new CommunicationMessageController(database, service);

try {
  const permissions = await administrator.query(
    `SELECT code FROM hon.permissions
     WHERE code IN ('communication.message.create', 'communication.message.queue', 'communication.message.read')
     ORDER BY code`,
  );
  assert(permissions.rowCount === 3, 'Communication message create/queue/read permissions were not seeded.');

  const posture = await administrator.query(`
    SELECT relrowsecurity, relforcerowsecurity
    FROM pg_class WHERE oid = 'hon.communication_messages'::regclass
  `);
  assert(posture.rows[0]?.relrowsecurity && posture.rows[0]?.relforcerowsecurity,
    'communication_messages must enable and force row-level security.');

  const grants = (await runtime.query(`
    SELECT
      has_table_privilege(current_user, 'hon.communication_messages', 'SELECT') AS can_select,
      has_table_privilege(current_user, 'hon.communication_messages', 'INSERT') AS can_insert,
      has_table_privilege(current_user, 'hon.communication_messages', 'UPDATE') AS can_update,
      has_table_privilege(current_user, 'hon.communication_messages', 'DELETE') AS can_delete,
      has_type_privilege(current_user, 'hon.communication_message_channel', 'USAGE') AS channel_usage,
      has_type_privilege(current_user, 'hon.communication_message_lifecycle', 'USAGE') AS lifecycle_usage
  `)).rows[0];
  assert(grants?.can_select && grants?.can_insert && grants?.can_update && !grants?.can_delete,
    'hon_runtime communication message grants are not exact SELECT/INSERT/UPDATE and no-DELETE.');
  assert(grants?.channel_usage && grants?.lifecycle_usage,
    'hon_runtime lacks explicit communication message enum usage grants.');

  await administrator.query('BEGIN');
  try {
    await administrator.query(
      'INSERT INTO hon.organizations (id, legal_name, display_name) VALUES ($1, $2, $2)',
      [ids.organization, 'Communication Send Later Integrity Test'],
    );
    await administrator.query(
      `INSERT INTO hon.schools (id, organization_id, name, slug) VALUES
       ($1, $2, 'Message School A', $3),
       ($4, $2, 'Message School B', $5)`,
      [
        ids.schoolA, ids.organization, `message-a-${ids.schoolA.slice(0, 8)}`,
        ids.schoolB, `message-b-${ids.schoolB.slice(0, 8)}`,
      ],
    );
    await administrator.query(
      'INSERT INTO hon.users (id, external_subject, email, display_name) VALUES ($1, $2, $3, $4)',
      [ids.user, externalSubject, `message-${ids.user}@example.test`, 'Message Staff'],
    );
    await administrator.query(
      `INSERT INTO hon.principals (id, principal_type, user_id, display_name)
       VALUES ($1, 'HUMAN_USER', $2, 'Message Staff')`,
      [ids.principal, ids.user],
    );
    await administrator.query(
      `INSERT INTO hon.roles (id, organization_id, code, name, is_system_role)
       VALUES ($1, $2, 'OWNER', 'School Owner', true)`,
      [ids.ownerRole, ids.organization],
    );
    await administrator.query(
      `INSERT INTO hon.role_permissions (role_id, organization_id, permission_code) VALUES
       ($1, $2, 'communication.message.create'),
       ($1, $2, 'communication.message.queue'),
       ($1, $2, 'communication.message.read')`,
      [ids.ownerRole, ids.organization],
    );
    await administrator.query(
      `INSERT INTO hon.principal_role_grants (
         organization_id, school_id, principal_id, role_id, granted_by_principal_id
       ) VALUES ($1, $2, $3, $4, $3)`,
      [ids.organization, ids.schoolA, ids.principal, ids.ownerRole],
    );
    await administrator.query(
      `INSERT INTO hon.people (id, organization_id, school_id, given_name, family_name) VALUES
       ($1, $2, $3, 'Avery', 'Local'),
       ($4, $2, $5, 'Bailey', 'Foreign'),
       ($6, $2, $3, 'Casey', 'Local')`,
      [ids.personA, ids.organization, ids.schoolA, ids.personB, ids.schoolB, ids.personC],
    );
    await administrator.query(
      `INSERT INTO hon.communication_messages (
         id, organization_id, school_id, recipient_person_id, channel, content, created_by_principal_id, lifecycle, scheduled_at, queued_by_principal_id, version
       ) VALUES ($1, $2, $3, $4, 'SMS', 'Foreign-school message', $5, 'QUEUED', now() + interval '2 hours', $5, 2)`,
      [ids.foreignMessage, ids.organization, ids.schoolB, ids.personB, ids.principal],
    );
    await administrator.query('COMMIT');
  } catch (error) {
    await administrator.query('ROLLBACK');
    throw error;
  }


  const request = { honIdentity: { externalSubject } };
  let checks = 0;
  const check = (condition, message) => { assert(condition, message); checks += 1; };
  const inMinutes = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
  for (const person of [ids.personA, ids.personC]) {
    await administrator.query(
      `INSERT INTO hon.communication_consents (
         organization_id, school_id, person_id, channel, status, source, captured_at, updated_by_principal_id
       ) VALUES ($1, $2, $3, 'SMS', 'OPTED_IN', 'STAFF', now(), $4)`,
      [ids.organization, ids.schoolA, person, ids.principal],
    );
  }
  async function scheduled(person, at, content = 'See you on Saturday.') {
    const draft = await controller.create(ids.organization, ids.schoolA, `later-create-${randomUUID()}`,
      messageInput({ recipientPersonId: person, content, ...(at ? { scheduledAt: at } : {}) }), request, responseCapture());
    const queued = await controller.queue(ids.organization, ids.schoolA, draft.data.id, `later-queue-${randomUUID()}`, { expectedVersion: 1 }, request);
    return queued.data;
  }
  const waitingList = async (over = {}) => (await controller.list(ids.organization, ids.schoolA,
    { recipientPersonId: ids.personA, channel: 'SMS', scheduled: 'WAITING', ...over }, request)).data;

  // 1. The waiting list: only queued messages whose time is ahead, for this person, soonest first.
  const later = await scheduled(ids.personA, inMinutes(180));
  const sooner = await scheduled(ids.personA, inMinutes(90), 'Reminder: belt test.');
  const now = await scheduled(ids.personA, null, 'Sent right away.');
  const other = await scheduled(ids.personC, inMinutes(120), 'For Casey.');
  const draftOnly = await controller.create(ids.organization, ids.schoolA, `later-draft-${randomUUID()}`, messageInput({ scheduledAt: inMinutes(100) }), request, responseCapture());
  check(later.lifecycle === 'QUEUED' && typeof later.scheduledAt === 'string', 'A scheduled message did not queue with its time.');
  let list = await waitingList();
  check(list.map((m) => m.id).join() === [sooner.id, later.id].join(), 'The waiting list is not exactly this person\'s scheduled queued messages, soonest first.');
  check(!list.some((m) => m.id === now.id || m.id === other.id || m.id === draftOnly.data.id), 'The waiting list showed a sent-now, draft, or other person\'s message.');
  check((await waitingList({ recipientPersonId: ids.personC })).map((m) => m.id).join() === other.id, 'The waiting list for another person is wrong.');
  check((await waitingList({ recipientPersonId: undefined })).every((m) => m.id !== ids.foreignMessage), 'The waiting list exposed another school\'s message.');
  await expectStatus(400, () => service.list({ organizationId: ids.organization, schoolId: ids.schoolA, principalId: ids.principal, principalType: 'HUMAN_USER', requestId: randomUUID() },
    { scheduled: 'ALL' }), 'The list accepted an unknown scheduled filter.');
  checks += 1;
  const plain = (await controller.list(ids.organization, ids.schoolA, { recipientPersonId: ids.personA }, request)).data;
  check(plain.length === 4 && plain[0].id === draftOnly.data.id, 'The plain list (no filter) changed its order or contents.');

  // 2. Change the time: inside the window, at the shown version, idempotent.
  const newTime = inMinutes(240);
  const moveKey = `later-move-${randomUUID()}`;
  const moved = await controller.reschedule(ids.organization, ids.schoolA, later.id, moveKey, { expectedVersion: later.version, scheduledAt: newTime }, request);
  check(!moved.meta.replayed && moved.data.version === later.version + 1 && Date.parse(moved.data.scheduledAt) === Date.parse(newTime) && moved.data.lifecycle === 'QUEUED',
    'Reschedule did not move the time at a new version.');
  const movedAgain = await controller.reschedule(ids.organization, ids.schoolA, later.id, moveKey, { expectedVersion: later.version, scheduledAt: newTime }, request);
  check(movedAgain.meta.replayed && movedAgain.data.version === moved.data.version, 'A repeated reschedule with the same key did not replay.');
  await expectStatus(409, () => controller.reschedule(ids.organization, ids.schoolA, later.id, moveKey, { expectedVersion: later.version, scheduledAt: inMinutes(300) }, request),
    'A reused reschedule key accepted a different time.'); checks += 1;
  await expectStatus(409, () => controller.reschedule(ids.organization, ids.schoolA, later.id, `later-${randomUUID()}`, { expectedVersion: later.version, scheduledAt: inMinutes(300) }, request),
    'Reschedule accepted a stale version.'); checks += 1;
  await expectStatus(400, () => controller.reschedule(ids.organization, ids.schoolA, later.id, `later-${randomUUID()}`, { expectedVersion: moved.data.version, scheduledAt: inMinutes(0.5) }, request),
    'Reschedule accepted a time less than a minute ahead.'); checks += 1;
  await expectStatus(400, () => controller.reschedule(ids.organization, ids.schoolA, later.id, `later-${randomUUID()}`, { expectedVersion: moved.data.version, scheduledAt: inMinutes(61 * 24 * 60) }, request),
    'Reschedule accepted a time more than 60 days ahead.'); checks += 1;
  await expectStatus(400, () => controller.cancel(ids.organization, ids.schoolA, later.id, `later-${randomUUID()}`, { expectedVersion: moved.data.version, scheduledAt: newTime }, request),
    'Cancel accepted a time.'); checks += 1;
  list = await waitingList();
  check(list.map((m) => m.id).join() === [sooner.id, later.id].join() && list[1].version === moved.data.version, 'The waiting list did not show the moved time.');

  // 3. What can no longer change: sent-now, a draft, another school, a message about to go, a message with a delivery row.
  await expectStatus(409, () => controller.cancel(ids.organization, ids.schoolA, now.id, `later-${randomUUID()}`, { expectedVersion: now.version }, request),
    'Cancel accepted a message with no scheduled time.'); checks += 1;
  await expectStatus(409, () => controller.cancel(ids.organization, ids.schoolA, draftOnly.data.id, `later-${randomUUID()}`, { expectedVersion: 1 }, request),
    'Cancel accepted a draft.'); checks += 1;
  await expectStatus(404, () => controller.cancel(ids.organization, ids.schoolA, ids.foreignMessage, `later-${randomUUID()}`, { expectedVersion: 2 }, request),
    'Cancel reached a message in another school.'); checks += 1;
  await administrator.query(`UPDATE hon.communication_messages SET scheduled_at = now() + interval '30 seconds' WHERE id = $1`, [other.id]);
  await expectStatus(409, () => controller.cancel(ids.organization, ids.schoolA, other.id, `later-${randomUUID()}`, { expectedVersion: other.version }, request),
    'Cancel accepted a message less than a minute from sending.'); checks += 1;
  check((await waitingList({ recipientPersonId: ids.personC })).length === 1, 'A message 30 seconds out should still show as waiting until its time.');
  await administrator.query(`UPDATE hon.communication_messages SET scheduled_at = now() - interval '1 minute' WHERE id = $1`, [other.id]);
  check((await waitingList({ recipientPersonId: ids.personC })).length === 0, 'A message whose time passed still shows as waiting.');

  // 3b. Only a staff one-person message: a scheduled blast (CAMPAIGN), automation or agreement-link message is never
  // listed and cannot be moved or cancelled here (that would get around marketing.blast.send and the automation owner).
  for (const kind of ['CAMPAIGN', 'AUTOMATION', 'MEMBERSHIP_AGREEMENT']) {
    const id = randomUUID();
    await administrator.query(
      `INSERT INTO hon.communication_messages (
         id, organization_id, school_id, recipient_person_id, channel, content, created_by_principal_id, lifecycle, scheduled_at, queued_by_principal_id, version,
         origin_kind, origin_id
       ) VALUES ($1, $2, $3, $4, 'SMS', 'Not a staff message', $5, 'QUEUED', now() + interval '2 hours', $5, 2, $6, $7)`,
      [id, ids.organization, ids.schoolA, ids.personA, ids.principal, kind, randomUUID()],
    );
    check(!(await waitingList()).some((m) => m.id === id), `The waiting list showed a ${kind} message.`);
    for (const change of [
      () => controller.cancel(ids.organization, ids.schoolA, id, `later-${randomUUID()}`, { expectedVersion: 2 }, request),
      () => controller.reschedule(ids.organization, ids.schoolA, id, `later-${randomUUID()}`, { expectedVersion: 2, scheduledAt: inMinutes(300) }, request),
    ]) {
      let code = null;
      try { await change(); } catch (error) { code = error?.getStatus?.() === 409 ? error.getResponse()?.code : `status ${error?.getStatus?.()}`; }
      check(code === 'MESSAGE_NOT_SCHEDULED', `A ${kind} message could be moved or cancelled here (${code}).`);
    }
  }

  // 4. Cancel: nothing is sent, the list drops it, and a second cancel is refused.
  const cancelKey = `later-cancel-${randomUUID()}`;
  const cancelled = await controller.cancel(ids.organization, ids.schoolA, sooner.id, cancelKey, { expectedVersion: sooner.version }, request);
  check(cancelled.data.lifecycle === 'CANCELLED' && cancelled.data.version === sooner.version + 1, 'Cancel did not set CANCELLED at a new version.');
  check((await controller.cancel(ids.organization, ids.schoolA, sooner.id, cancelKey, { expectedVersion: sooner.version }, request)).meta.replayed, 'A repeated cancel did not replay.');
  await expectStatus(409, () => controller.cancel(ids.organization, ids.schoolA, sooner.id, `later-${randomUUID()}`, { expectedVersion: cancelled.data.version }, request),
    'A cancelled message was cancelled again.'); checks += 1;
  await expectStatus(409, () => controller.reschedule(ids.organization, ids.schoolA, sooner.id, `later-${randomUUID()}`, { expectedVersion: cancelled.data.version, scheduledAt: inMinutes(120) }, request),
    'A cancelled message was moved back into the queue.'); checks += 1;
  list = await waitingList();
  check(list.map((m) => m.id).join() === later.id, 'The waiting list still shows a cancelled message.');

  // 5. Evidence: one audit and one v1 outbox event per change, ids and times only; no delivery attempt.
  const evidence = (await administrator.query(`
    SELECT
      (SELECT count(*)::integer FROM hon.audit_events WHERE organization_id = $1 AND action_code = 'communication.message.reschedule') AS move_audits,
      (SELECT count(*)::integer FROM hon.audit_events WHERE organization_id = $1 AND action_code = 'communication.message.cancel') AS cancel_audits,
      (SELECT count(*)::integer FROM hon.outbox_events WHERE organization_id = $1 AND event_type = 'communication.message.rescheduled' AND schema_version = 1) AS move_events,
      (SELECT count(*)::integer FROM hon.outbox_events WHERE organization_id = $1 AND event_type = 'communication.message.cancelled' AND schema_version = 1) AS cancel_events,
      (SELECT count(*)::integer FROM hon.outbox_events WHERE organization_id = $1 AND event_type IN ('communication.message.rescheduled', 'communication.message.cancelled')
         AND payload::text LIKE '%See you on Saturday%') AS content_leaks,
      (SELECT count(*)::integer FROM hon.outbox_delivery_attempts WHERE organization_id = $1) AS delivery_attempts
  `, [ids.organization])).rows[0];
  check(evidence.move_audits === 1 && evidence.cancel_audits === 1 && evidence.move_events === 1 && evidence.cancel_events === 1,
    `Schedule changes did not write exactly one audit and outbox event each: ${JSON.stringify(evidence)}`);
  check(evidence.content_leaks === 0 && evidence.delivery_attempts === 0, 'Schedule change events carried message text or caused a delivery attempt.');

  console.log(`PASS ${checks} checks: send later waiting list (this person, channel, school; soonest first), reschedule inside 1 minute..60 days at the shown version with idempotent replay, cancel to CANCELLED, refusal for sent-now/draft/about-to-send/cancelled/other-school messages, audit + v1 outbox per change with no message text, no delivery side effect.`);
} finally {
  try {
    await database.onModuleDestroy();
  } finally {
    try {
      await cleanupFixtures();
    } finally {
      await Promise.all([administrator.end(), runtime.end()]);
    }
  }
}
