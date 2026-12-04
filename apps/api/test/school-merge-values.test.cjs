const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SchoolMergeValuesController, SchoolMergeValuesService } = require('../dist/people/school-merge-values.controller.js');
const { verifySchoolContactMergeRead } = require('@hon/contracts');

// MT2 (0732): the one-person merge values read. Closed answer, scope from the session only, no key or query, error mapping.
const ORG = '11111111-1111-4111-8111-111111111111';
const SCHOOL = '22222222-2222-4222-8222-222222222222';
const PERSON = '55555555-5555-4555-8555-555555555555';
const request = { honIdentity: { externalSubject: 'staff-subject' } };
const values = { child_name: 'Mia and Leo', belt: 'Yellow', next_class: 'Little Tigers, Tue Dec 9 at 5:30 PM', plan_name: '' };

function database(answer) {
  const calls = [];
  return { calls,
    resolveAuthorizedScope: async (subject, school, permission) => { calls.push(['scope', subject, school, permission]); return { organizationId: ORG, schoolId: SCHOOL, principalId: PERSON }; },
    withTenantReadOnlyTransaction: async (_context, run) => run({ query: async (sql, params) => {
      calls.push([sql, params]);
      if (String(sql).includes('read_school_contact_merge_values')) { if (answer instanceof Error) throw answer; return { rows: [{ data: answer }] }; }
      return { rows: [] };
    } }),
  };
}
const controller = (db) => new SchoolMergeValuesController(db, new SchoolMergeValuesService(db));

test('answers the four values for the asked contact, re-checked by the database with people.read', async () => {
  const db = database({ personId: PERSON, values });
  const result = await controller(db).read(ORG, SCHOOL, PERSON, undefined, {}, request);
  assert.deepEqual(result.data, { personId: PERSON, values });
  assert.deepEqual(db.calls[0], ['scope', 'staff-subject', SCHOOL, 'people.read']);
  const call = db.calls.find(c => String(c[0]).includes('read_school_contact_merge_values'));
  assert.deepEqual(call[1], ['staff-subject', JSON.stringify({ personId: PERSON })]);
});

test('refuses a key, a query, another scope and an answer for another contact', async () => {
  await assert.rejects(controller(database({})).read(ORG, SCHOOL, PERSON, 'k', {}, request), e => e.response.code === 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  await assert.rejects(controller(database({})).read(ORG, SCHOOL, PERSON, undefined, { x: '1' }, request), e => e.response.code === 'VALIDATION_FAILED');
  await assert.rejects(controller(database({})).read('99999999-9999-4999-8999-999999999999', SCHOOL, PERSON, undefined, {}, request), e => e.response.code === 'SCHOOL_CONTACTS_FORBIDDEN');
  const other = '66666666-6666-4666-8666-666666666666';
  await assert.rejects(controller(database({ personId: other, values })).read(ORG, SCHOOL, PERSON, undefined, {}, request), e => e.response.code === 'SCHOOL_CONTACTS_UNAVAILABLE');
});

test('maps database refusals', async () => {
  const fail = (code, message) => Object.assign(new Error(message), { code });
  await assert.rejects(controller(database(fail('42501', 'SCHOOL_CONTACTS_FORBIDDEN'))).read(ORG, SCHOOL, PERSON, undefined, {}, request), e => e.response.code === 'SCHOOL_CONTACTS_FORBIDDEN');
  await assert.rejects(controller(database(fail('P0002', 'SCHOOL_CONTACT_NOT_FOUND'))).read(ORG, SCHOOL, PERSON, undefined, {}, request), e => e.response.code === 'SCHOOL_CONTACT_NOT_FOUND');
  await assert.rejects(controller(database(fail('22023', 'VALIDATION_FAILED'))).read(ORG, SCHOOL, PERSON, undefined, {}, request), e => e.response.code === 'VALIDATION_FAILED');
  await assert.rejects(controller(database(fail('XX000', 'boom'))).read(ORG, SCHOOL, PERSON, undefined, {}, request), e => e.response.code === 'SCHOOL_CONTACTS_UNAVAILABLE');
});

test('the contract checks the answer exactly', () => {
  assert.deepEqual(verifySchoolContactMergeRead({ personId: PERSON.toUpperCase(), values }).personId, PERSON);
  for (const bad of [{ personId: PERSON, values: { ...values, extra: '' } }, { personId: PERSON, values: { ...values, belt: ' Yellow' } },
    { personId: PERSON, values: { ...values, belt: 'x'.repeat(81) } }, { personId: PERSON, values: { ...values, belt: 'a{{b' } },
    { personId: PERSON, values: { ...values, belt: 'a\nb' } }, { personId: 'x', values }, { personId: PERSON, values, more: 1 }]) {
    assert.throws(() => verifySchoolContactMergeRead(bad));
  }
});
