import { championsProofTargets } from './champions-proof-target.mjs';
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { RuntimeDatabaseService } from '../../../apps/api/dist/foundation/runtime-database.service.js';
import { ProgramManagementService } from '../../../apps/api/dist/programs/program-management.service.js';
// 0736 program display order: a school arranges its programs in Calendar settings > Programs and every program list and
// picker follows. Runs the real API service as the restricted runtime role inside a tenant-scoped transaction (forced RLS).
// DISPOSABLE DATABASE ONLY. Synthetic rows, rolled back or removed. No network, provider or payment.
await import('./test-champions-proof-target.mjs');
const targets = championsProofTargets(process.env);
const admin = new pg.Client(targets.owner), runtime = new pg.Client(targets.runtime);
const PICKERS = ['read_calendar_settings', 'read_school_calendar_cards', 'read_school_class_series', 'read_school_contact_list',
  'read_school_membership_plan_catalog', 'read_walkin_kiosk_settings'];
const results = [];
async function check(id, title, fn) { try { await fn(); results.push([id, 'PASS']); console.log(`PASS ${id}: ${title}`); } catch (e) { results.push([id, 'FAIL']); console.error(`FAIL ${id}: ${title}\n`, e); } }
await admin.connect(); await runtime.connect();
const created = [];
try {
  const school = async () => {
    const org = randomUUID(), sid = randomUUID();
    await admin.query("INSERT INTO hon.organizations(id, legal_name, display_name) VALUES($1, 'PDO Synthetic Organization', 'PDO Synthetic Organization')", [org]);
    await admin.query("INSERT INTO hon.schools(id, organization_id, name, slug) VALUES($1, $2, 'PDO Synthetic Dojo', $3)", [sid, org, `pdo-${sid}`]);
    created.push([org, sid]); return [org, sid];
  };
  const program = async (org, sid, name, status = 'SCHEDULED') => {
    const id = randomUUID();
    await admin.query('INSERT INTO hon.programs (id, organization_id, school_id, name, status) VALUES ($1, $2, $3, $4, $5::hon.schedule_item_status)', [id, org, sid, name, status]);
    return id;
  };
  const places = async (sid) => (await admin.query('SELECT id, display_order FROM hon.programs WHERE school_id = $1 ORDER BY display_order, name, id', [sid])).rows;

  await check('PDO1', 'display_order is positive; the runtime role may update it but never the program id, organization or school', async () => {
    const [org, sid] = await school(); const id = await program(org, sid, 'PDO check');
    assert.equal((await places(sid))[0].display_order, 1);
    await assert.rejects(admin.query('UPDATE hon.programs SET display_order = 0 WHERE id = $1', [id]), (e) => e.code === '23514');
    const p = (await runtime.query(`SELECT has_column_privilege(current_user, 'hon.programs', 'display_order', 'UPDATE') AS ord,
      has_column_privilege(current_user, 'hon.programs', 'school_id', 'UPDATE') AS school, has_column_privilege(current_user, 'hon.programs', 'organization_id', 'UPDATE') AS org,
      has_column_privilege(current_user, 'hon.programs', 'id', 'UPDATE') AS id, has_table_privilege(current_user, 'hon.programs', 'DELETE') AS del`)).rows[0];
    assert.deepEqual(p, { ord: true, school: false, org: false, id: false, del: false });
  });

  await check('PDO2', 'a new program goes to the end of its own school, whatever its name; other schools do not affect it', async () => {
    const [org, sid] = await school(), [org2, sid2] = await school();
    await program(org2, sid2, 'PDO other 1'); await program(org2, sid2, 'PDO other 2'); await program(org2, sid2, 'PDO other 3');
    const z = await program(org, sid, 'Zeta'), a = await program(org, sid, 'Alpha');
    assert.deepEqual(await places(sid), [{ id: z, display_order: 1 }, { id: a, display_order: 2 }]);
  });

  await check('PDO3', 'the real API service reorders active programs, keeps archived ones after them, bumps only moved rows, audits and replays', async () => {
    const [org, sid] = await school();
    const user = randomUUID(), principal = randomUUID();
    await admin.query("INSERT INTO hon.users(id, external_subject, email, display_name) VALUES($1, $2, $3, 'PDO Synthetic Owner')", [user, `pdo-${user}`, `${user}@example.test`]);
    await admin.query("INSERT INTO hon.principals(id, user_id, principal_type, display_name) VALUES($1, $2, 'HUMAN_USER', 'PDO Synthetic Owner')", [principal, user]);
    const svc = new ProgramManagementService(new RuntimeDatabaseService());
    const ctx = (key = randomUUID()) => ({ organizationId: org, schoolId: sid, principalId: principal, principalType: 'HUMAN_USER', requestId: randomUUID(),
      correlationId: randomUUID(), idempotencyKey: key, source: 'HUMAN_UI' });
    const a = await program(org, sid, 'Adults'), k = await program(org, sid, 'Kids'), t = await program(org, sid, 'Tots'), x = await program(org, sid, 'Old');
    await svc.archive(ctx(), x, { expectedVersion: 1 });
    assert.deepEqual((await svc.list(ctx())).programs.map((p) => p.programId), [a, k, t, x]);
    const key = randomUUID(), input = { programs: [{ programId: t, expectedVersion: 1 }, { programId: a, expectedVersion: 1 }, { programId: k, expectedVersion: 1 }] };
    const r = await svc.reorder(ctx(key), input);
    assert.deepEqual([r.replayed, r.list.programs.map((p) => p.programId)], [false, [t, a, k, x]]);
    assert.deepEqual((await places(sid)).map((p) => [p.id, p.display_order]), [[t, 1], [a, 2], [k, 3], [x, 4]]);
    const versions = Object.fromEntries(r.list.programs.map((p) => [p.programId, p.version]));
    assert.deepEqual([versions[t], versions[a], versions[k], versions[x]], [2, 2, 2, 2]);
    assert.equal((await svc.reorder(ctx(key), input)).replayed, true);
    // Same order again: nothing moves, no version changes.
    const same = await svc.reorder(ctx(), { programs: [{ programId: t, expectedVersion: 2 }, { programId: a, expectedVersion: 2 }, { programId: k, expectedVersion: 2 }] });
    assert.deepEqual(same.list.programs.map((p) => p.version), [2, 2, 2, 2]);
    await assert.rejects(svc.reorder(ctx(), input), (e) => e.getResponse?.().code === 'VERSION_CONFLICT');
    await assert.rejects(svc.reorder(ctx(), { programs: [{ programId: t, expectedVersion: 2 }, { programId: a, expectedVersion: 2 }] }), (e) => e.getResponse?.().code === 'VERSION_CONFLICT');
    const restored = await svc.restore(ctx(), x, { expectedVersion: 2 });
    assert.equal(restored.program.status, 'ACTIVE');
    assert.deepEqual((await svc.list(ctx())).programs.map((p) => p.programId), [t, a, k, x]);
    const audit = (await admin.query("SELECT entity_type, entity_id FROM hon.audit_events WHERE action_code = 'program.reorder' AND school_id = $1", [sid])).rows;
    assert.deepEqual(audit, [{ entity_type: 'PROGRAM_ORDER', entity_id: sid }, { entity_type: 'PROGRAM_ORDER', entity_id: sid }]);
    assert.equal((await admin.query("SELECT count(*) FROM hon.outbox_events WHERE event_type = 'program.reordered' AND school_id = $1", [sid])).rows[0].count, '2');
  });

  await check('PDO4', 'another school context cannot move the programs (forced RLS)', async () => {
    const [org, sid] = await school(); const a = await program(org, sid, 'A'), b = await program(org, sid, 'B');
    await runtime.query('BEGIN');
    try {
      await runtime.query("SELECT set_config('app.hon_organization_id', $1, true), set_config('app.hon_school_id', $2, true)", [randomUUID(), randomUUID()]);
      assert.equal((await runtime.query('UPDATE hon.programs SET display_order = 9 WHERE id = ANY($1::uuid[])', [[a, b]])).rowCount, 0);
    } finally { await runtime.query('ROLLBACK'); }
    assert.deepEqual((await places(sid)).map((p) => p.display_order), [1, 2]);
  });

  await check('PDO6', 'a program written with user triggers paused (fixtures only) has no place, lists last, and the next reorder gives it one', async () => {
    const [org, sid] = await school();
    const user = randomUUID(), principal = randomUUID();
    await admin.query("INSERT INTO hon.users(id, external_subject, email, display_name) VALUES($1, $2, $3, 'PDO Synthetic Owner')", [user, `pdo-${user}`, `${user}@example.test`]);
    await admin.query("INSERT INTO hon.principals(id, user_id, principal_type, display_name) VALUES($1, $2, 'HUMAN_USER', 'PDO Synthetic Owner')", [principal, user]);
    const svc = new ProgramManagementService(new RuntimeDatabaseService());
    const ctx = () => ({ organizationId: org, schoolId: sid, principalId: principal, principalType: 'HUMAN_USER', requestId: randomUUID(),
      correlationId: randomUUID(), idempotencyKey: randomUUID(), source: 'HUMAN_UI' });
    const b = await program(org, sid, 'Beta');
    const a = randomUUID();
    await admin.query('ALTER TABLE hon.programs DISABLE TRIGGER programs_display_order_default');
    try { await admin.query("INSERT INTO hon.programs (id, organization_id, school_id, name, status) VALUES ($1, $2, $3, 'Alpha', 'SCHEDULED')", [a, org, sid]); }
    finally { await admin.query('ALTER TABLE hon.programs ENABLE TRIGGER programs_display_order_default'); }
    assert.deepEqual((await svc.list(ctx())).programs.map((p) => p.programId), [b, a]);
    await svc.reorder(ctx(), { programs: [{ programId: a, expectedVersion: 1 }, { programId: b, expectedVersion: 1 }] });
    assert.deepEqual((await places(sid)).map((p) => [p.id, p.display_order]), [[a, 1], [b, 2]]);
  });

  await check('PDO5', 'every program picker read sorts programs by the school order first', async () => {
    for (const name of PICKERS) {
      const def = (await admin.query("SELECT pg_get_functiondef(p.oid) AS d FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'hon' AND p.proname = $1", [name])).rows;
      assert.equal(def.length, 1, name);
      const programs = def[0].d.split('\n').filter((l) => /hon\.programs|'programs'/.test(l) || /ORDER BY [gzy]\./.test(l)).join('\n');
      assert.match(programs, /ORDER BY [gzy]\.display_order/, name);
      assert.doesNotMatch(programs, /ORDER BY (?:[gzy]\.name|btrim\(g\.name\))/, name);
    }
  });
} finally {
  for (const [org, sid] of created) {
    // Append-only audit rows (PDO3) keep that synthetic school; the fixture database is disposable.
    await admin.query('DELETE FROM hon.programs WHERE school_id = $1', [sid]).catch(() => undefined);
    await admin.query('DELETE FROM hon.schools WHERE id = $1', [sid]).catch(() => undefined);
    await admin.query('DELETE FROM hon.organizations WHERE id = $1', [org]).catch(() => undefined);
  }
  await admin.end(); await runtime.end();
}
const failed = results.filter(([, r]) => r === 'FAIL');
console.log(`Program display order proof: ${results.length - failed.length}/${results.length} passed.`);
if (failed.length) process.exit(1);
