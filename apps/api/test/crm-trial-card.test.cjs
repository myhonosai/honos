const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Test } = require('@nestjs/testing');
const { ValidationPipe } = require('@nestjs/common');
const { TrialAppointmentRescheduleService } = require('../dist/crm/trial-appointment-reschedule.service.js');
const { TrialAppointmentService } = require('../dist/crm/trial-appointment.service.js');
const { TrialAppointmentRescheduleController, TrialAppointmentPersonController } = require('../dist/crm/trial-appointment-card.controller.js');
const { TrialAppointmentHumanUiGuard, TrialAppointmentReadGuard } = require('../dist/crm/trial-appointment-human-ui.guard.js');
const { HonIdentityGuard } = require('../dist/foundation/hon-identity.guard.js');
const { RuntimeDatabaseService } = require('../dist/foundation/runtime-database.service.js');

// Contact card (David, 2026-12-15: "appointments should also be able to edit or add from here"): move a scheduled trial and
// read one person's appointments with ids and versions. No migration: the runtime role already has UPDATE (0044).
const scope = { organizationId: randomUUID(), schoolId: randomUUID(), principalId: randomUUID() };
const context = (over = {}) => ({ ...scope, principalType: 'HUMAN_USER', source: 'HUMAN_UI', requestId: randomUUID(), correlationId: randomUUID(), idempotencyKey: randomUUID(), ...over });
const leadId = randomUUID(), appointmentId = randomUUID(), personId = randomUUID();
const hour = 3_600_000;
const oldStart = new Date(Date.now() + 24 * hour), oldEnd = new Date(oldStart.getTime() + hour);
const newStart = new Date(Date.now() + 72 * hour), newEnd = new Date(newStart.getTime() + hour);
const authority = { externalSubject: 'signed-subject' };
const row = (over = {}) => ({ id: appointmentId, crmLeadId: leadId, appointmentType: 'TRIAL', status: 'SCHEDULED', startsAt: oldStart, endsAt: oldEnd,
  location: 'Main mat', notes: null, createdByPrincipalId: scope.principalId, version: 3, createdAt: oldStart, updatedAt: oldStart, ...over });
const input = (over = {}) => ({ startsAt: newStart.toISOString(), endsAt: newEnd.toISOString(), expectedVersion: 3, ...over });

function fakeDatabase({ current = row(), replay = null, other = null, missing = false, inClass = false } = {}) {
  const calls = [], writes = []; let fingerprint;
  const client = { query: async (sql, args) => {
    calls.push(sql);
    if (sql.includes('crm_trial_booked_in_class')) return { rows: [{ booked: inClass }] };
    if (sql.includes('hold_crm_trial_authority') || sql.includes('set_config')) return { rows: [{}] };
    if (sql.includes('resolve_authorized_scope')) return { rows: [{ principal_id: scope.principalId, organization_id: scope.organizationId, school_id: scope.schoolId }] };
    if (sql.includes('read_current_organization_entitlement')) return { rows: [{ tier: 'CORE' }] };
    if (sql.startsWith('SELECT crm_lead_id')) return missing ? { rows: [] } : { rows: [{ crmLeadId: leadId }] };
    if (sql.includes('FOR UPDATE') && sql.includes('crm_appointments')) return { rows: missing ? [] : [current] };
    if (sql.includes('INSERT INTO hon.idempotency_records')) { fingerprint = args[4]; return replay ? { rows: [], rowCount: 0 } : { rows: [{ id: randomUUID() }], rowCount: 1 }; }
    if (sql.includes('SELECT request_fingerprint')) return { rows: [{ request_fingerprint: replay === 'other' ? 'x' : fingerprint, status: 'COMPLETED', response_body: { id: appointmentId, replayed: true } }] };
    if (sql.includes('id <> $2::uuid')) return { rows: other ? [other] : [] };
    if (sql.includes('UPDATE hon.crm_appointments')) { writes.push(args); return { rows: [row({ startsAt: new Date(args[1]), endsAt: new Date(args[2]), version: args[3] + 1 })] }; }
    if (sql.includes('INSERT INTO hon.audit_events') || sql.includes('INSERT INTO hon.outbox_events')) { writes.push(sql.includes('audit') ? ['audit', args] : ['outbox', args]); return { rows: [] }; }
    return { rows: [], rowCount: 1 };
  } };
  return { calls, writes, database: { withTenantTransaction: async (_c, work) => work(client) } };
}
const label = (sql) => sql.startsWith('SELECT crm_lead_id') ? 'target'
  : sql.includes('pg_advisory_xact_lock') ? 'lead-lock'
    : sql.includes('FOR UPDATE') && sql.includes('crm_appointments') ? 'row-lock'
      : sql.includes('hold_crm_trial_authority') ? 'hold'
        : sql.includes('resolve_authorized_scope') ? 'auth'
          : sql.includes('INSERT INTO hon.idempotency_records') ? 'reserve'
            : sql.includes('UPDATE hon.crm_appointments') ? 'move'
              : sql.includes('UPDATE hon.idempotency_records') ? 'complete' : null;
const order = (calls) => calls.map(label).filter(Boolean);
const conflict = (code) => (error) => error.getStatus() === 409 && error.getResponse().code === code;

test('moving a trial: lead lock (shared with booking), row lock (shared with outcomes), authority hold, then the write, audit and an inert event', async () => {
  const { calls, writes, database } = fakeDatabase();
  const result = await new TrialAppointmentRescheduleService(database).reschedule(context(), appointmentId, input(), authority);
  assert.equal(result.replayed, false);
  assert.deepEqual(order(calls), ['target', 'lead-lock', 'row-lock', 'hold', 'auth', 'reserve', 'move', 'complete', 'auth']);
  assert.ok(calls.find((sql) => sql.includes('resolve_authorized_scope')) !== undefined);
  const move = writes.find((w) => Array.isArray(w) && w[0] === appointmentId);
  assert.deepEqual(move, [appointmentId, newStart.toISOString(), newEnd.toISOString(), 3]);
  assert.equal(result.appointment.version, 4);
  assert.equal(result.appointment.startsAt, newStart.toISOString());
  assert.equal(result.appointment.location, 'Main mat');
  const outbox = writes.find((w) => w[0] === 'outbox')[1];
  assert.equal(JSON.parse(outbox[7]).startsAt, newStart.toISOString());
  assert.ok(calls.some((sql) => sql.includes("'crm.trial.rescheduled'")));
  assert.ok(calls.some((sql) => sql.includes("'crm.trial.reschedule'")));
  // Only the times and version change: no lead, status, type, location or notes column is written.
  const update = calls.find((sql) => sql.includes('UPDATE hon.crm_appointments'));
  assert.match(update, /SET starts_at = \$2::timestamptz,\s+ends_at = \$3::timestamptz,\s+version = version \+ 1,\s+updated_at = now\(\)\s+WHERE/);
});

test('moving a trial is refused when it is not a scheduled trial, the version moved on, the time is past or too far, or the lead already has another active trial', async () => {
  const svc = (opts) => new TrialAppointmentRescheduleService(fakeDatabase(opts).database);
  await assert.rejects(() => svc({ current: row({ status: 'COMPLETED' }) }).reschedule(context(), appointmentId, input(), authority), conflict('CRM_APPOINTMENT_NOT_SCHEDULED'));
  await assert.rejects(() => svc({ current: row({ appointmentType: 'CONSULTATION' }) }).reschedule(context(), appointmentId, input(), authority), conflict('CRM_APPOINTMENT_NOT_TRIAL'));
  await assert.rejects(() => svc().reschedule(context(), appointmentId, input({ expectedVersion: 2 }), authority), conflict('VERSION_CONFLICT'));
  const past = new Date(Date.now() - hour);
  await assert.rejects(() => svc().reschedule(context(), appointmentId, input({ startsAt: past.toISOString(), endsAt: new Date(past.getTime() + hour / 2).toISOString() }), authority),
    (error) => error.getStatus() === 400);
  const far = new Date(Date.now() + 91 * 24 * hour);
  await assert.rejects(() => svc().reschedule(context(), appointmentId, input({ startsAt: far.toISOString(), endsAt: new Date(far.getTime() + hour).toISOString() }), authority),
    (error) => error.getStatus() === 400);
  await assert.rejects(() => svc().reschedule(context(), appointmentId, input({ endsAt: newStart.toISOString() }), authority), (error) => error.getStatus() === 400);
  await assert.rejects(() => svc({ other: row({ id: randomUUID(), version: 1 }) }).reschedule(context(), appointmentId, input(), authority), conflict('TRIAL_ALREADY_SCHEDULED'));
  await assert.rejects(() => svc({ missing: true }).reschedule(context(), appointmentId, input(), authority), (error) => error.getStatus() === 404);
  await assert.rejects(() => svc().reschedule(context(), 'not-a-uuid', input(), authority), (error) => error.getStatus() === 400);
  await assert.rejects(() => svc().reschedule(context(), appointmentId, input({ expectedVersion: 0 }), authority), (error) => error.getStatus() === 400);
  // Staff human UI only: not AI, automation, delegation or another source.
  for (const over of [{ source: 'AI_ACTION' }, { principalType: 'AI_AGENT' }, { actionRequestId: randomUUID() }, { delegatedByPrincipalId: randomUUID() }]) {
    await assert.rejects(() => svc().reschedule(context(over), appointmentId, input(), authority), (error) => error.getStatus() === 403);
  }
});

test('moving a trial: an exact replay answers the first result (even if the new time has since passed); a reused key with other times is refused', async () => {
  const replayed = fakeDatabase({ replay: 'same', current: row({ version: 4 }) });
  const result = await new TrialAppointmentRescheduleService(replayed.database).reschedule(context(), appointmentId, input(), authority);
  assert.equal(result.replayed, true);
  assert.deepEqual(order(replayed.calls), ['target', 'lead-lock', 'row-lock', 'hold', 'auth', 'reserve', 'auth']);
  await assert.rejects(() => new TrialAppointmentRescheduleService(fakeDatabase({ replay: 'other' }).database).reschedule(context(), appointmentId, input(), authority),
    conflict('IDEMPOTENCY_KEY_REUSED'));
});

test('a trial the walk-in kiosk booked into a class is never moved (it holds that class seat): cancel and book again', async () => {
  const kiosk = fakeDatabase({ inClass: true });
  await assert.rejects(() => new TrialAppointmentRescheduleService(kiosk.database).reschedule(context(), appointmentId, input(), authority),
    conflict('CRM_TRIAL_BOOKED_IN_CLASS'));
  assert.equal(kiosk.writes.length, 0);
  assert.ok(kiosk.calls.some((sql) => sql.includes('hon.crm_trial_booked_in_class($1::uuid)')));
});

test("a person's appointments: every lead they are the main person of, newest first, with the lead a new trial is booked on", async () => {
  const calls = [];
  const appointment = row();
  const client = { query: async (sql) => {
    calls.push(sql);
    if (sql.includes('resolve_authorized_scope')) return { rows: [{ principal_id: scope.principalId, organization_id: scope.organizationId, school_id: scope.schoolId }] };
    if (sql.includes('read_current_organization_entitlement')) return { rows: [{ tier: 'CORE' }] };
    if (sql.includes('FROM hon.people')) return { rows: [{ id: personId }], rowCount: 1 };
    if (sql.includes('FROM hon.crm_leads WHERE primary_person_id') && sql.includes('LIMIT 1')) return { rows: [{ id: leadId }] };
    if (sql.includes('crm_trial_booked_in_class')) return { rows: [{ id: appointmentId }] };
    if (sql.includes('FROM hon.crm_appointments')) return { rows: [appointment] };
    return { rows: [] };
  } };
  const svc = new TrialAppointmentService({ withTenantTransaction: async (_c, work) => work(client) });
  const { result, access } = await svc.listForPerson(context(), personId, authority);
  assert.deepEqual(access, { mode: 'FULL' });
  assert.equal(result.bookingLeadId, leadId);
  assert.equal(result.appointments.length, 1);
  assert.equal(result.appointments[0].version, 3);
  // Trials the walk-in kiosk booked into a class are named, from the 0787 predicate (the runtime cannot read walk-in visits).
  assert.deepEqual(result.inClassAppointmentIds, [appointmentId]);
  assert.match(calls.find((sql) => sql.includes('LIMIT 1') && sql.includes('crm_leads')), /ORDER BY \(status = 'OPEN'::hon\.lead_status\) DESC, created_at DESC, id DESC LIMIT 1/);
  assert.match(calls.find((sql) => sql.includes('FROM hon.crm_appointments')), /ORDER BY starts_at DESC, id DESC\s+LIMIT 50/);
  // Never a write.
  assert.ok(!calls.some((sql) => /INSERT|UPDATE|DELETE/.test(sql)));

  const scopeRow = { principal_id: scope.principalId, organization_id: scope.organizationId, school_id: scope.schoolId };
  const empty = { query: async (sql) => sql.includes('resolve_authorized_scope') ? { rows: [scopeRow] } : sql.includes('entitlement') ? { rows: [{ tier: 'CORE' }] }
    : sql.includes('FROM hon.people') ? { rows: [{ id: personId }], rowCount: 1 } : { rows: [] } };
  const none = await new TrialAppointmentService({ withTenantTransaction: async (_c, work) => work(empty) }).listForPerson(context(), personId, authority);
  assert.deepEqual(none.result, { bookingLeadId: null, appointments: [], inClassAppointmentIds: [] });
  const gone = { query: async (sql) => sql.includes('resolve_authorized_scope') ? { rows: [scopeRow] } : sql.includes('entitlement') ? { rows: [{ tier: 'CORE' }] } : { rows: [], rowCount: 0 } };
  await assert.rejects(() => new TrialAppointmentService({ withTenantTransaction: async (_c, work) => work(gone) }).listForPerson(context(), personId, authority),
    (error) => error.getStatus() === 404);
  await assert.rejects(() => svc.listForPerson(context({ source: 'AI_ACTION' }), personId, authority), (error) => error.getStatus() === 403);
});

test('card routes: the move is a same-origin human-UI command needing trial scheduling; the person read is GET-only with trial permission', async () => {
  const old = process.env.HON_PUBLIC_ORIGIN; process.env.HON_PUBLIC_ORIGIN = 'https://hon.test';
  const asked = []; let moves = 0, reads = 0; const granted = new Set(['crm.trial.schedule']);
  const db = { resolveAuthorizedScope: async (_s, _school, permission) => { asked.push(permission); return granted.has(permission) ? scope : null; } };
  const module = await Test.createTestingModule({
    controllers: [TrialAppointmentRescheduleController, TrialAppointmentPersonController],
    providers: [TrialAppointmentHumanUiGuard, TrialAppointmentReadGuard, { provide: RuntimeDatabaseService, useValue: db },
      { provide: TrialAppointmentRescheduleService, useValue: { reschedule: async (c) => { moves++; assert.equal(c.source, 'HUMAN_UI'); return { appointment: { id: appointmentId }, replayed: false }; } } },
      { provide: TrialAppointmentService, useValue: { listForPerson: async (_c, id) => { reads++; return { result: { bookingLeadId: null, appointments: [], id }, access: { mode: 'FULL' } }; } } }],
  }).overrideGuard(HonIdentityGuard).useValue({ canActivate(c) { c.switchToHttp().getRequest().honIdentity = { externalSubject: 'trusted' }; return true; } }).compile();
  const app = module.createNestApplication(); app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  const root = `http://127.0.0.1:${app.getHttpServer().address().port}/v1/organizations/${scope.organizationId}/schools/${scope.schoolId}/crm`;
  const movePath = `${root}/appointments/${appointmentId}/reschedule`, readPath = `${root}/people/${personId}/trials`;
  const headers = (patch = {}) => ({ Origin: 'https://hon.test', 'Content-Type': 'application/json', 'X-HON-Human-Command': 'crm-trial-appointment', 'Idempotency-Key': randomUUID(), 'Sec-Fetch-Site': 'same-origin', ...patch });
  const post = (body, patch) => fetch(movePath, { method: 'POST', headers: headers(patch), body: JSON.stringify(body) });
  try {
    const ok = await post(input());
    assert.equal(ok.status, 200); assert.equal(ok.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(asked, ['crm.trial.schedule']);
    for (const patch of [{ Origin: 'https://bad.test' }, { 'X-HON-Human-Command': 'crm-lead-close' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'X-HON-Source': 'HUMAN_UI' }]) {
      assert.equal((await post(input(), patch)).status, 403, JSON.stringify(patch));
    }
    assert.equal((await post({ ...input(), status: 'CANCELLED' })).status, 400, 'no extra fields');
    assert.equal((await post({ ...input(), location: 'Elsewhere' })).status, 400, 'location is not movable here');
    assert.equal((await post({ startsAt: input().startsAt, endsAt: input().endsAt })).status, 400, 'version required');
    assert.equal((await post(input(), { 'Idempotency-Key': '' })).status, 409);
    granted.clear(); granted.add('crm.trial.manage');
    assert.equal((await post(input())).status, 403, 'outcome-only permission cannot move a trial');
    assert.equal(moves, 1);

    const read = await fetch(readPath, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
    assert.equal(read.status, 200); assert.equal(read.headers.get('cache-control'), 'private, no-store');
    assert.equal((await read.json()).data.id, personId);
    assert.equal((await fetch(`${readPath}?leadId=${leadId}`)).status, 400);
    assert.equal((await fetch(readPath, { headers: { 'X-HON-Source': 'HUMAN_UI' } })).status, 403);
    assert.equal((await fetch(`${root}/people/not-a-uuid/trials`)).status, 400);
    granted.clear();
    assert.equal((await fetch(readPath)).status, 403);
    assert.equal(reads, 1);
  } finally {
    await app.close();
    if (old === undefined) delete process.env.HON_PUBLIC_ORIGIN; else process.env.HON_PUBLIC_ORIGIN = old;
  }
});
