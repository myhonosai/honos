const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { FamilyMemberChangeService, translateFamilyChangeError, familyChangeContext } = require('../dist/families/family-member-change.service.js');
const { FamilyMemberChangeController, FamilyMemberChangeHumanUiGuard } = require('../dist/families/family-member-change.controller.js');

// Family edits on the contact card (0787, David 2026-12-15: "family adding ... should also be able to edit or add from here").
const scope = { organizationId: randomUUID(), schoolId: randomUUID(), principalId: randomUUID() };
const familyId = randomUUID(), personId = randomUUID(), memberId = randomUUID();
const context = (over = {}) => ({ ...scope, principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'signed-subject', requestId: randomUUID(),
  correlationId: randomUUID(), idempotencyKey: randomUUID(), ...over });
const answer = (over = {}) => ({ operation: 'SET_ROLE', familyId, personId, memberId, role: 'OTHER', billingContact: false, replayed: false, ...over });

function fakeDatabase({ tier = 'CORE', data = answer(), error = null } = {}) {
  const calls = [];
  const client = { query: async (sql, args) => {
    calls.push({ sql, args });
    if (sql.includes('read_current_organization_entitlement')) return { rows: tier ? [{ tier }] : [] };
    if (sql.includes('change_school_family_member')) { if (error) throw error; return { rows: [{ data }] }; }
    return { rows: [{}] };
  } };
  return { calls, withTenantTransaction: async (_c, fn) => fn(client),
    resolveAuthorizedScope: async (_s, school, permission) => (calls.push({ permission }), { ...scope, schoolId: school }) };
}

test('the service sets the human settings and limits, checks the plan, calls the one definer, and verifies the answer', async () => {
  const db = fakeDatabase();
  const input = { operation: 'SET_ROLE', familyId, personId, role: 'OTHER' };
  const c = context();
  assert.deepEqual(await new FamilyMemberChangeService(db).change(c, input), answer());
  const sqls = db.calls.map(x => x.sql);
  assert.match(sqls[0], /statement_timeout='15s'.*lock_timeout='5s'.*log_parameter_max_length_on_error=0/s);
  assert.match(sqls[1], /app\.hon_source','HUMAN_UI'.*app\.hon_external_subject'.*app\.hon_action_request_id','',.*app\.hon_delegated_by_principal_id',''/s);
  assert.deepEqual(db.calls[1].args, ['signed-subject']);
  const call = db.calls.find(x => x.sql.includes('change_school_family_member'));
  assert.deepEqual(call.args, ['signed-subject', JSON.stringify(input), c.idempotencyKey, c.requestId, c.correlationId]);
  // An answer about another change is not trusted.
  await assert.rejects(new FamilyMemberChangeService(fakeDatabase({ data: answer({ personId: randomUUID() }) })).change(context(), input), e => e.getStatus() === 503);
  // No plan with families: refused before the definer runs.
  const noPlan = fakeDatabase({ tier: null });
  await assert.rejects(new FamilyMemberChangeService(noPlan).change(context(), input), e => e.getStatus() === 403 && e.getResponse().code === 'TIER_ENTITLEMENT_REQUIRED');
  assert.ok(!noPlan.calls.some(x => x.sql.includes('change_school_family_member')));
  // Only a signed-in human from the school app.
  for (const over of [{ principalType: 'AI_AGENT' }, { source: 'AI_AGENT' }, { externalSubject: '' }, { externalSubject: ' x' }]) {
    await assert.rejects(new FamilyMemberChangeService(fakeDatabase()).change(context(over), input), e => e.getStatus() === 403);
  }
});

test('database refusals become exact answers and nothing else leaks', () => {
  const status = (error) => { try { translateFamilyChangeError(error); } catch (e) { return [e.getStatus(), e.getResponse().code]; } };
  const pg = (code, message = 'x') => Object.assign(new Error(message), { code });
  assert.deepEqual(status(pg('42501')), [403, 'FAMILY_CHANGE_FORBIDDEN']);
  assert.deepEqual(status(pg('55P03')), [409, 'FAMILY_CHANGE_BUSY']);
  assert.deepEqual(status(pg('40P01')), [409, 'FAMILY_CHANGE_BUSY']);
  assert.deepEqual(status(pg('23505', 'FAMILY_CHANGE_KEY_REUSED')), [409, 'IDEMPOTENCY_KEY_REUSED']);
  assert.deepEqual(status(pg('23505', 'duplicate key value violates unique constraint "student_profiles_person_key"')), [409, 'FAMILY_CHANGE_BUSY']);
  for (const code of ['FAMILY_MEMBER_EXISTS', 'STUDENT_FAMILY_CONFLICT', 'STUDENT_ROLE_LOCKED', 'FAMILY_BILLING_GUARDIAN_ONLY', 'FAMILY_ACCESS_ACTIVE']) {
    assert.deepEqual(status(pg('P0001', code)), [409, code]);
  }
  for (const code of ['FAMILY_NOT_FOUND', 'FAMILY_PERSON_NOT_FOUND', 'FAMILY_MEMBER_NOT_FOUND']) assert.deepEqual(status(pg('P0002', code)), [404, code]);
  assert.deepEqual(status(pg('23503', 'violates foreign key constraint "receipts_member_fk" on secret_table')), [409, 'FAMILY_MEMBER_IN_USE']);
  assert.deepEqual(status(pg('22023', 'FAMILY_CHANGE_INVALID')), [400, 'INVALID_FAMILY_CHANGE']);
  const other = status(pg('XX000', 'relation hon.secret does not exist'));
  assert.deepEqual(other, [503, 'FAMILY_CHANGE_UNAVAILABLE']);
});

test('the context needs family.member.manage at this exact school; a scope for another org is refused', async () => {
  const db = fakeDatabase(), key = randomUUID();
  const c = await familyChangeContext(db, 'signed-subject', scope.organizationId, scope.schoolId, key);
  assert.equal(db.calls[0].permission, 'family.member.manage');
  assert.equal(c.idempotencyKey, key); assert.equal(c.source, 'HUMAN_UI'); assert.equal(c.principalType, 'HUMAN_USER');
  await assert.rejects(familyChangeContext(db, 'signed-subject', randomUUID(), scope.schoolId, key), e => e.getStatus() === 403);
  await assert.rejects(familyChangeContext(db, undefined, scope.organizationId, scope.schoolId, key), e => e.getStatus() === 403);
});

test('the controller needs its own browser marker, an idempotency key, no query selectors and an exact body', async () => {
  assert.equal(new FamilyMemberChangeHumanUiGuard().command, 'family-member-change');
  const guards = Reflect.getMetadata('__guards__', FamilyMemberChangeController.prototype.change);
  assert.ok(guards.includes(FamilyMemberChangeHumanUiGuard));
  assert.equal(Reflect.getMetadata('path', FamilyMemberChangeController), 'organizations/:organizationId/schools/:schoolId/families/member-changes');
  const db = fakeDatabase();
  let sent = null;
  const controller = new FamilyMemberChangeController(db, { change: async (c, input) => (sent = { c, input }, answer()) });
  const request = (over = {}) => ({ honIdentity: { externalSubject: 'signed-subject' }, query: {}, originalUrl: '/x', ...over });
  const body = { operation: 'SET_ROLE', familyId: familyId.toUpperCase(), personId, role: 'OTHER' };
  const key = randomUUID();
  const out = await controller.change(scope.organizationId, scope.schoolId, key.toUpperCase(), body, request());
  assert.deepEqual(out.data, answer());
  assert.equal(sent.input.familyId, familyId); assert.equal(sent.c.idempotencyKey, key);
  const code = async (args) => { try { await controller.change(...args); } catch (e) { return [e.getStatus(), e.getResponse().code]; } };
  assert.deepEqual(await code([scope.organizationId, scope.schoolId, key, body, request({ query: { schoolId: randomUUID() } })]), [400, 'SELECTORS_NOT_ACCEPTED']);
  assert.deepEqual(await code([scope.organizationId, scope.schoolId, undefined, body, request()]), [409, 'IDEMPOTENCY_KEY_REQUIRED']);
  assert.deepEqual(await code([scope.organizationId, scope.schoolId, 'abc', body, request()]), [409, 'IDEMPOTENCY_KEY_REQUIRED']);
  for (const bad of [{ ...body, extra: 1 }, { ...body, role: 'OWNER' }, { operation: 'ADD', familyId, personId, role: 'STUDENT', billingContact: true },
    { operation: 'REMOVE', familyId, personId, role: 'OTHER' }, { operation: 'DELETE_FAMILY', familyId }, null, []]) {
    assert.deepEqual(await code([scope.organizationId, scope.schoolId, key, bad, request()]), [400, 'INVALID_FAMILY_CHANGE']);
  }
});
