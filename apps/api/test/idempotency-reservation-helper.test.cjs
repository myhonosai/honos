// The shared reservation's own rules, beside the golden master that pins every caller.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reserveIdempotencyKey } = require('../dist/foundation/idempotency-reservation.js');

const context = { organizationId: 'org', schoolId: 'school', principalId: 'principal', idempotencyKey: 'key' };
const messages = { missing: 'record missing', reused: 'used for another request', inProgress: 'still running' };

function client(existing, log = []) {
  return {
    log,
    async query(sql, values) {
      log.push(sql.trim().split(/\s+/)[0]);
      if (sql.includes('INSERT INTO hon.idempotency_records')) return existing === 'free' ? { rowCount: 1, rows: [{ id: 'new' }] } : { rowCount: 0, rows: [] };
      return existing ? { rowCount: 1, rows: [existing] } : { rowCount: 0, rows: [] };
    },
  };
}
const conflict = (code, detail) => (error) => error.getStatus() === 409 && error.getResponse().code === code && error.getResponse().detail === detail;

test('a free key is claimed with the request fingerprint and the caller goes ahead', async () => {
  const values = [];
  const db = { async query(sql, v) { values.push(v); return { rowCount: 1, rows: [{ id: 'new' }] }; } };
  assert.equal(await reserveIdempotencyKey(db, context, 'fp-1', messages), null);
  assert.deepEqual(values, [['org', 'school', 'principal', 'key', 'fp-1']]);
});

test('a completed same request replays its stored answer; an older fingerprint replays only when listed', async () => {
  const done = { request_fingerprint: 'fp-old', status: 'COMPLETED', response_body: { id: 'a1' } };
  assert.deepEqual(await reserveIdempotencyKey(client(done), context, 'fp-old', messages), { id: 'a1' });
  assert.deepEqual(await reserveIdempotencyKey(client(done), context, 'fp-new', messages, { alsoMatches: new Set(['fp-new', 'fp-old']) }), { id: 'a1' });
  await assert.rejects(reserveIdempotencyKey(client(done), context, 'fp-new', messages), conflict('IDEMPOTENCY_KEY_REUSED', messages.reused));
});

test('unfinished, answerless and missing records', async () => {
  await assert.rejects(reserveIdempotencyKey(client({ request_fingerprint: 'fp', status: 'IN_PROGRESS', response_body: null }), context, 'fp', messages),
    conflict('IDEMPOTENCY_IN_PROGRESS', messages.inProgress));
  await assert.rejects(reserveIdempotencyKey(client({ request_fingerprint: 'fp', status: 'COMPLETED', response_body: null }), context, 'fp', messages),
    conflict('IDEMPOTENCY_IN_PROGRESS', messages.inProgress));
  await assert.rejects(reserveIdempotencyKey(client(null), context, 'fp', messages), (error) => !error.getStatus && error.message === 'record missing');
  await assert.rejects(reserveIdempotencyKey(client(null), context, 'fp', { reused: 'reused', inProgress: 'busy' }), conflict('IDEMPOTENCY_KEY_REUSED', 'reused'));
});

test('afterRecordLocked runs after the record is read and before it is judged, never for a free key or a missing record', async () => {
  const order = [];
  const reused = client({ request_fingerprint: 'other', status: 'COMPLETED', response_body: {} }, order);
  await assert.rejects(reserveIdempotencyKey(reused, context, 'fp', messages, { afterRecordLocked: async () => { order.push('lock'); } }));
  assert.deepEqual(order, ['INSERT', 'SELECT', 'lock']);
  let calls = 0;
  const count = { afterRecordLocked: async () => { calls += 1; } };
  await reserveIdempotencyKey(client('free'), context, 'fp', messages, count);
  await assert.rejects(reserveIdempotencyKey(client(null), context, 'fp', messages, count));
  assert.equal(calls, 0);
});
