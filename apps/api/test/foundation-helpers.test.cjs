const { test } = require('node:test');
const assert = require('node:assert/strict');
const { boundedJson } = require('../dist/foundation/bounded-json.js');
const { definedFields, asIso } = require('../dist/foundation/fields.js');

test('boundedJson reads JSON up to the limit and refuses more or bad UTF-8', async () => {
  assert.deepEqual(await boundedJson(new Response('{"a":1}'), 7), { a: 1 });
  await assert.rejects(boundedJson(new Response('{"a":12}'), 7), /RESPONSE_TOO_LARGE/);
  await assert.rejects(boundedJson(new Response(new Uint8Array([0x22, 0xff, 0x22])), 100));
  await assert.rejects(boundedJson(new Response(null), 100), /MISSING_BODY/);
});

test('definedFields drops only undefined; asIso keeps text and converts dates', () => {
  assert.deepEqual(definedFields({ a: 1, b: undefined, c: null, d: '' }), { a: 1, c: null, d: '' });
  assert.equal(asIso(new Date('2026-12-20T07:00:00Z')), '2026-12-20T07:00:00.000Z');
  assert.equal(asIso('2026-12-20T07:00:00Z'), '2026-12-20T07:00:00Z');
});

test('withTenantTransaction keeps the original error when ROLLBACK also fails', async () => {
  const { withTenantTransaction } = require('@hon/database');
  const client = { query: async (sql) => { if (sql === 'ROLLBACK') throw new Error('connection terminated'); return { rows: [] }; } };
  const context = { organizationId: 'o', schoolId: 's', principalId: 'p', principalType: 'HUMAN', requestId: 'r' };
  await assert.rejects(withTenantTransaction(client, context, async () => { throw new Error('work failed'); }), /work failed/);
});
