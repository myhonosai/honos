const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SchoolContactFieldsController } = require('../dist/people/school-contact-fields.controller.js');
const { SchoolContactFieldsService } = require('../dist/people/school-contact-fields.service.js');

// 0793: contact custom fields. The controller's closed requests and permission per call; the service's input checks,
// verified receipts and fixed error codes, without a database.
const ORG = '11111111-1111-4111-8111-111111111111';
const SCHOOL = '22222222-2222-4222-8222-222222222222';
const PERSON = '55555555-5555-4555-8555-555555555555';
const FIELD = '66666666-6666-4666-8666-666666666666';
const request = { honIdentity: { externalSubject: 'staff-subject' } };
const response = () => ({ statusCode: 0, status(code) { this.statusCode = code; return this; } });
const scopeDatabase = () => ({
  calls: [],
  async resolveAuthorizedScope(subject, schoolId, permission) { this.calls.push(permission); return { organizationId: ORG, schoolId: SCHOOL, principalId: 'p' }; },
});
const code = async (promise) => { try { await promise; return null; } catch (error) { return error.getResponse().code; } };
const body = async (promise) => { try { await promise; return null; } catch (error) { return error.getResponse(); } };
const context = { organizationId: ORG, schoolId: SCHOOL, principalId: 'p', principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'staff-subject',
  requestId: '77777777-7777-4777-8777-777777777777', correlationId: '77777777-7777-4777-8777-777777777777', idempotencyKey: 'key-1' };
const db = (data) => {
  const calls = [];
  const client = { async query(text, values) { if (/hon\.(read_school_contact_field|save_school_contact_field|set_school_contact_field)/.test(text)) { calls.push([text, values]); return { rows: [{ data }] }; } return { rows: [] }; } };
  return { calls, async withTenantReadOnlyTransaction(_c, work) { return work(client); }, async withTenantTransaction(_c, work) { return work(client); } };
};
const failing = (error) => ({ async withTenantReadOnlyTransaction() { throw error; }, async withTenantTransaction() { throw error; } });
const pgError = (sqlState, message, hint) => Object.assign(new Error(message), { code: sqlState, hint });
const field = (over = {}) => ({ fieldId: FIELD, key: 'shirt_size', label: 'Shirt size', kind: 'CHOICE', choices: ['S', 'M', 'L'], position: 1, archived: false, version: 1, ...over });
const newField = { fieldId: null, expectedVersion: 0, key: 'shirt_size', label: 'Shirt size', kind: 'CHOICE', choices: ['S', 'M', 'L'], position: 1, archived: false };

test('contact fields controller: reads need people.read, writes people.update; keys and queries are closed', async () => {
  const scope = scopeDatabase();
  const fields = { calls: [], async list(...a) { this.calls.push(['list', ...a]); return {}; }, async values(...a) { this.calls.push(['values', ...a]); return {}; },
    async save(...a) { this.calls.push(['save', ...a]); return { receipt: {}, replayed: false }; }, async setValues(...a) { this.calls.push(['set', ...a]); return { receipt: {}, replayed: true }; } };
  const controller = new SchoolContactFieldsController(scope, fields);
  await controller.list(ORG, SCHOOL, undefined, {}, request);
  const r = response();
  await controller.save(ORG, SCHOOL, 'key-1', {}, newField, request, r);
  assert.equal(r.statusCode, 201);
  await controller.values(ORG, SCHOOL, PERSON.toUpperCase(), undefined, {}, request);
  assert.equal(fields.calls[2][2], PERSON);
  const s = response();
  await controller.setValues(ORG, SCHOOL, PERSON, 'key-2', {}, { version: 1, values: {} }, request, s);
  assert.equal(s.statusCode, 200);
  assert.deepEqual(scope.calls, ['people.read', 'people.update', 'people.read', 'people.update']);
  assert.equal(await code(controller.save(ORG, SCHOOL, undefined, {}, newField, request, response())), 'IDEMPOTENCY_KEY_REQUIRED');
  assert.equal(await code(controller.list(ORG, SCHOOL, 'key', {}, request)), 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  assert.equal(await code(controller.values(ORG, SCHOOL, PERSON, undefined, { a: '1' }, request)), 'VALIDATION_FAILED');
  assert.equal(await code(controller.setValues(ORG, SCHOOL, PERSON, 'k', { a: '1' }, {}, request, response())), 'VALIDATION_FAILED');
  const other = { async resolveAuthorizedScope() { return { organizationId: '99999999-9999-4999-8999-999999999999', schoolId: SCHOOL }; } };
  assert.equal(await code(new SchoolContactFieldsController(other, fields).list(ORG, SCHOOL, undefined, {}, request)), 'SCHOOL_CONTACTS_FORBIDDEN');
});

test('contact fields service: closed bodies before the database', async () => {
  const touched = db(null);
  const service = new SchoolContactFieldsService(touched);
  for (const value of [{}, { ...newField, extra: 1 }, { ...newField, key: 'Shirt' }, { ...newField, kind: 'TEXT' }, { ...newField, choices: ['S', 's'] },
    { ...newField, archived: true }, { ...newField, expectedVersion: 1 }, { ...newField, label: 'a{b}' }, { ...newField, label: ' x' }, { ...newField, position: 31 }]) {
    assert.equal(await code(service.save(context, value)), 'VALIDATION_FAILED', JSON.stringify(value));
  }
  for (const value of [{}, { version: 1, values: {} }, { version: 0, values: { a: 'x' } }, { version: 1, values: { A: 'x' } }, { version: 1, values: { a: 1 } },
    { version: 1, values: { a: 'x' }, personId: PERSON }, { version: 1, values: [] }]) {
    assert.equal(await code(service.setValues(context, PERSON, value)), 'VALIDATION_FAILED', JSON.stringify(value));
  }
  assert.equal(await code(service.values(context, 'nope')), 'VALIDATION_FAILED');
  assert.equal(await code(service.list({ ...context, source: 'AI_AGENT' })), 'HUMAN_COMMAND_REQUIRED');
  assert.equal(await code(service.list({ ...context, delegatedByPrincipalId: 'x' })), 'HUMAN_COMMAND_REQUIRED');
  assert.equal(touched.calls.length, 0);
});

test('contact fields service: verified reads and receipts', async () => {
  const list = db({ fields: [field(), field({ fieldId: '88888888-8888-4888-8888-888888888888', key: 'notes', label: 'Notes', kind: 'TEXT', choices: [], position: 2 })], canEdit: true });
  const read = await new SchoolContactFieldsService(list).list(context);
  assert.equal(read.fields.length, 2);
  assert.deepEqual(list.calls[0][1], ['staff-subject']);
  assert.equal(await code(new SchoolContactFieldsService(db({ fields: [field({ kind: 'TEXT' })], canEdit: true })).list(context)), 'SCHOOL_CONTACTS_UNAVAILABLE', 'a TEXT field has no choices');
  assert.equal(await code(new SchoolContactFieldsService(db({ fields: [], canEdit: true, extra: 1 })).list(context)), 'SCHOOL_CONTACTS_UNAVAILABLE');

  const values = db({ personId: PERSON, version: 3, values: [{ fieldId: FIELD, key: 'shirt_size', value: 'M' }] });
  assert.equal((await new SchoolContactFieldsService(values).values(context, PERSON)).values[0].value, 'M');
  assert.deepEqual(JSON.parse(values.calls[0][1][1]), { personId: PERSON });
  assert.equal(await code(new SchoolContactFieldsService(db({ personId: FIELD, version: 3, values: [] })).values(context, PERSON)), 'SCHOOL_CONTACTS_UNAVAILABLE');

  const saved = db({ receipt: field(), replayed: false });
  assert.deepEqual((await new SchoolContactFieldsService(saved).save(context, newField)).receipt.key, 'shirt_size');
  assert.deepEqual(JSON.parse(saved.calls[0][1][1]), newField);
  assert.equal(saved.calls[0][1][2], 'key-1');
  assert.equal(await code(new SchoolContactFieldsService(db({ receipt: field({ key: 'other' }), replayed: false })).save(context, newField)), 'SCHOOL_CONTACTS_UNAVAILABLE');
  assert.equal(await code(new SchoolContactFieldsService(db({ receipt: field(), replayed: 'no' })).save(context, newField)), 'SCHOOL_CONTACTS_UNAVAILABLE');

  const set = db({ receipt: { personId: PERSON, version: 4, changed: ['shirt_size', 'notes'] }, replayed: false });
  const result = await new SchoolContactFieldsService(set).setValues(context, PERSON, { version: 3, values: { shirt_size: 'M', notes: null } });
  assert.equal(result.receipt.version, 4);
  assert.deepEqual(JSON.parse(set.calls[0][1][1]), { personId: PERSON, version: 3, values: { shirt_size: 'M', notes: null } });
  assert.equal(await code(new SchoolContactFieldsService(db({ receipt: { personId: PERSON, version: 5, changed: ['shirt_size'] }, replayed: false }))
    .setValues(context, PERSON, { version: 3, values: { shirt_size: 'M' } })), 'SCHOOL_CONTACTS_UNAVAILABLE', 'version must go up by one');
  assert.equal(await code(new SchoolContactFieldsService(db({ receipt: { personId: PERSON, version: 4, changed: ['constructor'] }, replayed: false }))
    .setValues(context, PERSON, { version: 3, values: { shirt_size: 'M' } })), 'SCHOOL_CONTACTS_UNAVAILABLE', 'only keys that were sent');
});

test('contact fields service: fixed error codes', async () => {
  for (const [error, expected] of [[pgError('42501', 'SCHOOL_CONTACTS_FORBIDDEN'), 'SCHOOL_CONTACTS_FORBIDDEN'], [pgError('P0002', 'SCHOOL_CONTACT_NOT_FOUND'), 'SCHOOL_CONTACT_NOT_FOUND'],
    [pgError('P0002', 'CONTACT_FIELD_NOT_FOUND'), 'CONTACT_FIELD_NOT_FOUND'], [pgError('23505', 'CONTACT_FIELD_KEY_TAKEN'), 'CONTACT_FIELD_KEY_TAKEN'],
    [pgError('23505', 'duplicate key value violates unique constraint "school_contact_fields_label_idx"'), 'CONTACT_FIELD_LABEL_TAKEN'],
    [pgError('40001', 'CONTACT_FIELD_VERSION_CONFLICT'), 'CONTACT_FIELD_VERSION_CONFLICT'], [pgError('40001', 'SCHOOL_CONTACT_VERSION_CONFLICT'), 'SCHOOL_CONTACT_VERSION_CONFLICT'],
    [pgError('55000', 'CONTACT_FIELD_CHOICE_IN_USE'), 'CONTACT_FIELD_CHOICE_IN_USE'], [pgError('55000', 'CONTACT_FIELDS_FULL'), 'CONTACT_FIELDS_FULL'],
    [pgError('23505', 'IDEMPOTENCY_KEY_REUSED'), 'IDEMPOTENCY_KEY_REUSED'], [pgError('40001', 'IDEMPOTENCY_IN_PROGRESS'), 'SCHOOL_CONTACT_CONFLICT'],
    [pgError('22023', 'VALIDATION_FAILED'), 'VALIDATION_FAILED'], [pgError('57014', 'timeout'), 'SCHOOL_CONTACTS_UNAVAILABLE']]) {
    assert.equal(await code(new SchoolContactFieldsService(failing(error)).save(context, newField)), expected, error.message);
  }
  assert.deepEqual(await body(new SchoolContactFieldsService(failing(pgError('22023', 'CONTACT_FIELD_VALUE_INVALID', 'shirt_size'))).setValues(context, PERSON, { version: 1, values: { shirt_size: 'XL' } })),
    { code: 'CONTACT_FIELD_VALUE_INVALID', key: 'shirt_size' });
  assert.deepEqual(await body(new SchoolContactFieldsService(failing(pgError('22023', 'CONTACT_FIELD_VALUE_INVALID', '<b>'))).setValues(context, PERSON, { version: 1, values: { shirt_size: 'XL' } })),
    { code: 'CONTACT_FIELD_VALUE_INVALID' });
});
