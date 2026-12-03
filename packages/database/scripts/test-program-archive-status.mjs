import { championsProofTargets } from './champions-proof-target.mjs';
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { RuntimeDatabaseService } from '../../../apps/api/dist/foundation/runtime-database.service.js';
import { ProgramManagementService } from '../../../apps/api/dist/programs/program-management.service.js';
// 0728 program archive status: archive (Calendar settings > Programs) records the status it replaced and restore puts it
// back, so a SCHEDULED program stays eligible for walk-in ClassPass (0117 needs SCHEDULED). Runs the exact archive/restore
// statements the API uses, as the restricted runtime role inside a tenant-scoped transaction (forced RLS).
// DISPOSABLE DATABASE ONLY. Synthetic rows, rolled back or removed. No network, provider or payment.
await import('./test-champions-proof-target.mjs');
const targets = championsProofTargets(process.env);
const admin = new pg.Client(targets.owner), runtime = new pg.Client(targets.runtime);
const ARCHIVE = `UPDATE hon.programs SET archived_from_status = status, status = 'CANCELLED', version = version + 1, updated_at = now()
  WHERE organization_id = $1 AND school_id = $2 AND id = $3::uuid AND version = $4 AND status <> 'CANCELLED' RETURNING status::text, archived_from_status::text, version`;
const RESTORE = `UPDATE hon.programs SET status = coalesce(archived_from_status, 'DRAFT'), archived_from_status = NULL, version = version + 1,
  updated_at = now() WHERE organization_id = $1 AND school_id = $2 AND id = $3::uuid AND version = $4 AND status = 'CANCELLED'
  RETURNING status::text, archived_from_status::text, version`;
const results = [];
async function check(id, title, fn) { try { await fn(); results.push([id, 'PASS']); console.log(`PASS ${id}: ${title}`); } catch (e) { results.push([id, 'FAIL']); console.error(`FAIL ${id}: ${title}\n`, e); } }
await admin.connect(); await runtime.connect();
const made = [], created = [];
try {
  const org = randomUUID(), sid = randomUUID();
  await admin.query("INSERT INTO hon.organizations(id, legal_name, display_name) VALUES($1, 'PAS Synthetic Organization', 'PAS Synthetic Organization')", [org]);
  await admin.query("INSERT INTO hon.schools(id, organization_id, name, slug) VALUES($1, $2, 'PAS Synthetic Dojo', $3)", [sid, org, `pas-${sid}`]);
  created.push([org, sid]);
  const program = async (status) => {
    const id = randomUUID(); made.push(id);
    await admin.query('INSERT INTO hon.programs (id, organization_id, school_id, name, status) VALUES ($1, $2, $3, $4, $5::hon.schedule_item_status)', [id, org, sid, `PAS proof ${id}`, status]);
    return id;
  };
  // Tenant context the way withTenantTransaction sets it (forced RLS reads these settings).
  const tenant = async (work) => {
    await runtime.query('BEGIN');
    try {
      await runtime.query("SELECT set_config('app.hon_organization_id', $1, true), set_config('app.hon_school_id', $2, true)", [org, sid]);
      const r = await work(); await runtime.query('COMMIT'); return r;
    } catch (e) { await runtime.query('ROLLBACK'); throw e; }
  };
  await check('PAS1', 'column and constraint exist; the runtime role may update only the program detail, status and version columns', async () => {
    const c = (await admin.query("SELECT data_type, udt_name FROM information_schema.columns WHERE table_schema='hon' AND table_name='programs' AND column_name='archived_from_status'")).rows[0];
    assert.equal(c?.udt_name, 'schedule_item_status');
    const p = (await runtime.query(`SELECT has_column_privilege(current_user, 'hon.programs', 'archived_from_status', 'UPDATE') AS archive,
      has_column_privilege(current_user, 'hon.programs', 'name', 'UPDATE') AS details, has_column_privilege(current_user, 'hon.programs', 'school_id', 'UPDATE') AS school,
      has_column_privilege(current_user, 'hon.programs', 'organization_id', 'UPDATE') AS org, has_column_privilege(current_user, 'hon.programs', 'id', 'UPDATE') AS id,
      has_table_privilege(current_user, 'hon.programs', 'DELETE') AS del`)).rows[0];
    assert.deepEqual(p, { archive: true, details: true, school: false, org: false, id: false, del: false });
  });
  await check('PAS2', 'a SCHEDULED program archives with its status recorded and restores to SCHEDULED', async () => {
    const id = await program('SCHEDULED');
    const a = await tenant(async () => (await runtime.query(ARCHIVE, [org, sid, id, 1])).rows[0]);
    assert.deepEqual(a, { status: 'CANCELLED', archived_from_status: 'SCHEDULED', version: 2 });
    const r = await tenant(async () => (await runtime.query(RESTORE, [org, sid, id, 2])).rows[0]);
    assert.deepEqual(r, { status: 'SCHEDULED', archived_from_status: null, version: 3 });
  });
  await check('PAS3', 'a DRAFT program restores to DRAFT; one archived before 0728 (no record) restores to DRAFT', async () => {
    const id = await program('DRAFT');
    await tenant(() => runtime.query(ARCHIVE, [org, sid, id, 1]));
    assert.equal((await tenant(async () => (await runtime.query(RESTORE, [org, sid, id, 2])).rows[0])).status, 'DRAFT');
    const old = await program('CANCELLED');
    assert.deepEqual(await tenant(async () => (await runtime.query(RESTORE, [org, sid, old, 1])).rows[0]), { status: 'DRAFT', archived_from_status: null, version: 2 });
  });
  await check('PAS4', 'the constraint refuses a recorded status on a program that is not archived, and CANCELLED as the recorded status', async () => {
    const id = await program('DRAFT');
    await assert.rejects(admin.query("UPDATE hon.programs SET archived_from_status = 'SCHEDULED' WHERE id = $1", [id]), (e) => e.code === '23514');
    await assert.rejects(admin.query("UPDATE hon.programs SET status = 'CANCELLED', archived_from_status = 'CANCELLED' WHERE id = $1", [id]), (e) => e.code === '23514');
  });
  await check('PAS5', 'another school context cannot archive or restore the program (forced RLS)', async () => {
    const id = await program('SCHEDULED');
    await runtime.query('BEGIN');
    try {
      await runtime.query("SELECT set_config('app.hon_organization_id', $1, true), set_config('app.hon_school_id', $2, true)", [randomUUID(), randomUUID()]);
      assert.equal((await runtime.query(ARCHIVE, [org, sid, id, 1])).rowCount, 0);
    } finally { await runtime.query('ROLLBACK'); }
    assert.equal((await admin.query('SELECT status::text FROM hon.programs WHERE id = $1', [id])).rows[0].status, 'SCHEDULED');
  });
  await check('PAS6', 'the real API service lists, updates, archives and restores through the runtime role, with audit, outbox and key replay', async () => {
    const user = randomUUID(), principal = randomUUID();
    await admin.query("INSERT INTO hon.users(id, external_subject, email, display_name) VALUES($1, $2, $3, 'PAS Synthetic Owner')", [user, `pas-${user}`, `${user}@example.test`]);
    await admin.query("INSERT INTO hon.principals(id, user_id, principal_type, display_name) VALUES($1, $2, 'HUMAN_USER', 'PAS Synthetic Owner')", [principal, user]);
    const svc = new ProgramManagementService(new RuntimeDatabaseService());
    const ctx = (key = randomUUID()) => ({ organizationId: org, schoolId: sid, principalId: principal, principalType: 'HUMAN_USER', requestId: randomUUID(),
      correlationId: randomUUID(), idempotencyKey: key, source: 'HUMAN_UI' });
    const id = await program('SCHEDULED');
    assert.ok((await svc.list(ctx())).programs.some((g) => g.programId === id && g.status === 'ACTIVE'));
    const key = randomUUID();
    const u = await svc.update(ctx(key), id, { expectedVersion: 1, name: `PAS renamed ${id}`, description: 'Kids', minimumAgeMonths: 48, maximumAgeMonths: 144 });
    assert.deepEqual([u.replayed, u.program.name, u.program.version], [false, `PAS renamed ${id}`, 2]);
    const again = await svc.update(ctx(key), id, { expectedVersion: 1, name: `PAS renamed ${id}`, description: 'Kids', minimumAgeMonths: 48, maximumAgeMonths: 144 });
    assert.deepEqual([again.replayed, again.program.version], [true, 2]);
    await assert.rejects(svc.archive(ctx(), id, { expectedVersion: 1 }), (e) => e.getResponse?.().code === 'VERSION_CONFLICT');
    assert.equal((await svc.archive(ctx(), id, { expectedVersion: 2 })).program.status, 'ARCHIVED');
    const r = await svc.restore(ctx(), id, { expectedVersion: 3 });
    assert.deepEqual([r.program.status, r.program.version], ['ACTIVE', 4]);
    assert.equal((await admin.query('SELECT status::text FROM hon.programs WHERE id = $1', [id])).rows[0].status, 'SCHEDULED');
    const audit = (await admin.query("SELECT action_code FROM hon.audit_events WHERE entity_id = $1 ORDER BY occurred_at, id", [id])).rows.map((x) => x.action_code);
    assert.deepEqual(audit.sort(), ['program.archive', 'program.restore', 'program.update']);
    const events = (await admin.query("SELECT event_type FROM hon.outbox_events WHERE aggregate_id = $1", [id])).rows.map((x) => x.event_type).sort();
    assert.deepEqual(events, ['program.archived', 'program.restored', 'program.updated']);
  });
} finally {
  if (made.length) await admin.query('DELETE FROM hon.programs WHERE id = ANY($1::uuid[])', [made]).catch(() => undefined);
  for (const [org, sid] of created) {
    // Append-only audit rows (PAS6) keep the synthetic school; the fixture database is disposable.
    await admin.query('DELETE FROM hon.schools WHERE id = $1', [sid]).catch(() => undefined);
    await admin.query('DELETE FROM hon.organizations WHERE id = $1', [org]).catch(() => undefined);
  }
  await admin.end(); await runtime.end();
}
const failed = results.filter(([, r]) => r === 'FAIL');
console.log(`Program archive status proof: ${results.length - failed.length}/${results.length} passed.`);
if (failed.length) process.exit(1);
