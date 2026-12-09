const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AssistantActivityPurge } = require('../dist/communication/delivery/assistant-activity-purge.js');

const store = (configured = true) => { const calls = []; return { calls, isConfigured: () => configured,
  purgeAssistantActivity: async (limit) => { calls.push(limit); return { activity: 3, windows: 1 }; } }; };

test('0776 purge: runs at most once an hour, 5,000 rows of each per run', async () => {
  const s = store(); const purge = new AssistantActivityPurge(s); const t0 = 1_800_000_000_000;
  assert.deepEqual(await purge.runOnce(t0), { ran: true, activity: 3, windows: 1 });
  assert.deepEqual(await purge.runOnce(t0 + 59 * 60_000), { ran: false, activity: 0, windows: 0 });
  assert.equal((await purge.runOnce(t0 + 60 * 60_000)).ran, true);
  assert.deepEqual(s.calls, [5000, 5000]);
});

test('0776 purge: nothing runs without the worker database', async () => {
  const s = store(false);
  assert.equal((await new AssistantActivityPurge(s).runOnce()).ran, false);
  assert.deepEqual(s.calls, []);
});
