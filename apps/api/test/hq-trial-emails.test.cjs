const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { request: httpRequest } = require('node:http');
require('reflect-metadata');
const { Test } = require('@nestjs/testing');
const { json } = require('express');
const { HqTrialEmailsController } = require('../dist/hq-communications/hq-trial-emails.controller.js');
const { HqTrialEmailsService } = require('../dist/hq-communications/hq-trial-emails.service.js');
const { HqMessageDispatcher } = require('../dist/hq-communications/hq-message-dispatcher.js');
const { SaasBillingService } = require('../dist/saas-billing/saas-billing.service.js');
const { SaasCommandGuard, SaasReadGuard } = require('../dist/saas-billing/saas-billing.guards.js');
const { HonIdentityGuard } = require('../dist/foundation/hon-identity.guard.js');
const { RuntimeDatabaseService } = require('../dist/foundation/runtime-database.service.js');
const contracts = require('@hon/contracts');

// TE1 (0744) trial emails: closed switch input and closed responses; the routes forward only the verified subject and the
// validated body; the HQ dispatcher queues due trial emails before it claims, never lets that stop a run, and sends a
// trial email (no blast) with its subject; HQ messages carry trialEmailStep with a consistent shape.
const U = () => randomUUID(), T = '2026-12-05T00:00:00.000Z';
const settings = (patch = {}) => ({ enabled: false, version: 1, updatedAt: T, updatedBy: null, ...patch });
const previews = () => contracts.HQ_TRIAL_EMAIL_LANGUAGES.flatMap((language) => contracts.HQ_TRIAL_EMAIL_STEPS.map((step) =>
  ({ step, language, subject: `Subject ${step}`, body: `Hi,\n\nSample Martial Arts ${step}.` })));
const rec = (patch = {}) => ({ schoolId: U(), schoolName: 'Alpha Dojo', step: 'DAY0', status: 'QUEUED', skipReason: null, language: 'en',
  recipientCount: 1, dueAt: T, createdAt: T, ...patch });
const view = (patch = {}) => ({ settings: settings(), canChange: true, previews: previews(), recent: [rec()], ...patch });

test('contracts: the switch command value, a closed set input and closed views', () => {
  assert.equal(contracts.SAAS_COMMANDS.setHqTrialEmails, 'hq-trial-emails-set');
  assert.deepEqual(contracts.validateHqTrialEmailsSetInput({ enabled: true, expectedVersion: 3 }), { enabled: true, expectedVersion: 3 });
  for (const bad of [{ enabled: 'true', expectedVersion: 1 }, { enabled: true, expectedVersion: 0 }, { enabled: true }, { enabled: true, expectedVersion: 1, extra: 1 }, [], null])
    assert.throws(() => contracts.validateHqTrialEmailsSetInput(bad), JSON.stringify(bad));
  assert.equal(contracts.verifyHqTrialEmailsView(view()).previews.length, 15);
  for (const bad of [view({ previews: previews().slice(1) }), view({ previews: [...previews().slice(1), previews()[1]] }),
    view({ recent: [rec({ status: 'SKIPPED' })] }), view({ recent: [rec({ status: 'SKIPPED', skipReason: 'LATE', recipientCount: 1 })] }),
    view({ recent: [rec({ recipientCount: 0 })] }), view({ recent: [rec({ step: 'DAY1' })] }), view({ settings: settings({ enabled: true }) }),
    view({ recent: [{ ...rec(), facts: {} }] }), { ...view(), extra: 1 }])
    assert.throws(() => contracts.verifyHqTrialEmailsView(bad));
  assert.equal(contracts.verifyHqTrialEmailsView(view({ recent: [rec({ status: 'SKIPPED', skipReason: 'PAID', recipientCount: 0 })] })).recent[0].skipReason, 'PAID');
  const on = settings({ enabled: true, version: 2, updatedBy: 'Dana HQ' });
  assert.equal(contracts.verifyHqTrialEmailsReceipt({ settings: on, replayed: false }, { enabled: true }).settings.enabled, true);
  assert.throws(() => contracts.verifyHqTrialEmailsReceipt({ settings: on, replayed: false }, { enabled: false }), 'a switch that did not go the asked way is drift');
});

test('contracts: an HQ message is a trial email only as an ONBOARDING email with a subject and no blast', () => {
  const person = { principalId: U(), displayName: 'HQ Owner' };
  const message = (patch = {}) => ({ messageId: U(), organizationId: U(), organizationDisplayName: 'Alpha LLC', schoolId: U(), schoolDisplayName: 'Alpha Dojo',
    purpose: 'ONBOARDING', channel: 'EMAIL', content: 'Hi,\n\nWelcome.', supportCaseId: null, status: 'QUEUED', recipientCount: 1, createdBy: person,
    createdAt: T, queuedAt: T, cancelledAt: null, updatedAt: T, version: 1, subject: 'Welcome to HON OS, Alpha Dojo', blastId: null, trialEmailStep: 'DAY0',
    deliverySummary: { pending: 1, accepted: 0, delivered: 0, suppressed: 0, failed: 0, unknown: 0 }, ...patch });
  const list = (m) => contracts.validateHqCommunicationsView({ senders: { EMAIL: null, SMS: null }, messages: [m], limit: 50, nextCursor: null,
    viewer: { ...person, purposes: ['ONBOARDING'], canManageSenders: true }, asOf: T });
  assert.equal(list(message()).messages[0].trialEmailStep, 'DAY0');
  for (const bad of [message({ purpose: 'SUPPORT' }), message({ subject: null }), message({ blastId: U() }), message({ trialEmailStep: 'DAY3' }),
    message({ trialEmailStep: null })])
    assert.throws(() => list(bad), JSON.stringify(bad).slice(0, 60));
});

const send = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = httpRequest(url, { method, headers }, (r) => { const chunks = []; r.on('data', (c) => chunks.push(c)); r.on('end', () => resolve({ status: r.statusCode, body: Buffer.concat(chunks).toString() })); });
  req.on('error', reject); req.end(body);
});
async function appWith(callSaasBilling) {
  const module = await Test.createTestingModule({ controllers: [HqTrialEmailsController],
    providers: [HqTrialEmailsService, SaasBillingService, SaasReadGuard, SaasCommandGuard, { provide: RuntimeDatabaseService, useValue: { callSaasBilling } }] })
    .overrideGuard(HonIdentityGuard).useValue({ canActivate(context) { context.switchToHttp().getRequest().honIdentity = { externalSubject: 'verified-human' }; return true; } }).compile();
  const app = module.createNestApplication({ bodyParser: false });
  app.use(json({ strict: true })); app.setGlobalPrefix('v1'); await app.listen(0, '127.0.0.1');
  return { app, base: `http://127.0.0.1:${app.getHttpServer().address().port}/v1` };
}
const command = (marker, key = U()) => ({ origin: 'https://hon.example', 'x-hon-human-command': marker, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin',
  'sec-fetch-dest': 'empty', 'content-type': 'application/json', 'idempotency-key': key });

test('HTTP: the read and the switch forward only the verified subject and the validated body', async () => {
  const prior = process.env.HON_PUBLIC_ORIGIN; process.env.HON_PUBLIC_ORIGIN = 'https://hon.example';
  const calls = []; let reply = () => view();
  const { app, base } = await appWith(async (operation, params) => { calls.push([operation, params]); return reply(); });
  try {
    const r = await send(`${base}/hq/communications/trial-emails`);
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(calls.at(-1), ['readHqTrialEmails', ['verified-human']]);
    const n = calls.length;
    assert.equal((await send(`${base}/hq/communications/trial-emails?all=1`)).status, 400);
    assert.equal(calls.length, n, 'a refused read never reaches the database');

    const key = U(); reply = () => ({ settings: settings({ enabled: true, version: 2, updatedBy: 'Dana HQ' }), replayed: false });
    const on = await send(`${base}/hq/communications/trial-emails`, { method: 'POST', headers: command('hq-trial-emails-set', key), body: JSON.stringify({ enabled: true, expectedVersion: 1 }) });
    assert.equal(on.status, 200, on.body);
    const [op, params] = calls.at(-1);
    assert.deepEqual([op, params.slice(0, 3)], ['setHqTrialEmails', ['verified-human', JSON.stringify({ enabled: true, expectedVersion: 1 }), key]]);
    const k = calls.length;
    assert.equal((await send(`${base}/hq/communications/trial-emails`, { method: 'POST', headers: command('hq-blast-save'), body: JSON.stringify({ enabled: true, expectedVersion: 1 }) })).status, 403, 'wrong marker');
    assert.equal((await send(`${base}/hq/communications/trial-emails`, { method: 'POST', headers: command('hq-trial-emails-set'), body: JSON.stringify({ enabled: 1, expectedVersion: 1 }) })).status, 400);
    assert.equal((await send(`${base}/hq/communications/trial-emails`, { method: 'POST', headers: { ...command('hq-trial-emails-set'), 'idempotency-key': 'nope' }, body: JSON.stringify({ enabled: true, expectedVersion: 1 }) })).status, 400);
    assert.equal(calls.length, k, 'refused commands never reach the database');
    reply = () => ({ settings: settings(), replayed: false });
    assert.equal((await send(`${base}/hq/communications/trial-emails`, { method: 'POST', headers: command('hq-trial-emails-set'), body: JSON.stringify({ enabled: true, expectedVersion: 1 }) })).status, 503,
      'a switch that stayed off is never shown as on');
    for (const [code, message, status, answer] of [['42501', 'SAAS_FORBIDDEN', 403, 'SAAS_FORBIDDEN'], ['40001', 'SAAS_VERSION_CONFLICT', 409, 'SAAS_VERSION_CONFLICT'],
      ['23505', 'SAAS_KEY_REUSED', 409, 'IDEMPOTENCY_KEY_REUSED']]) {
      reply = () => { const e = new Error(message); e.code = code; throw e; };
      const x = await send(`${base}/hq/communications/trial-emails`, { method: 'POST', headers: command('hq-trial-emails-set'), body: JSON.stringify({ enabled: false, expectedVersion: 2 }) });
      assert.deepEqual([x.status, JSON.parse(x.body).code], [status, answer], message);
    }
  } finally { await app.close(); if (prior === undefined) delete process.env.HON_PUBLIC_ORIGIN; else process.env.HON_PUBLIC_ORIGIN = prior; }
});

const lease = (over = {}) => ({ deliveryId: U(), leaseToken: U(), organizationId: U(), schoolId: U(), messageId: U(), channel: 'EMAIL',
  recipientAddress: 'owner@example.test', content: 'Hi,\n\nWelcome.', senderRef: 'hello@hon.example', senderName: 'HON OS', attempt: 1,
  purpose: 'ONBOARDING', subject: 'Welcome to HON OS, Alpha Dojo', blastId: null, ...over });
const spy = (seen) => ({ provider: 'SENDGRID', hqSender: true, channel: 'EMAIL', readiness: () => 'READY',
  send: async (r) => { seen.push(r); return { providerMessageId: `p-${seen.length}`, sentAs: 'EMAIL' }; } });

test('HQ dispatcher: due trial emails are queued before the claim, a queue failure never stops the run, and a trial email keeps its subject', async () => {
  const order = [], seen = [];
  const store = { isConfigured: () => true,
    queueTrialEmails: async (limit) => { order.push(['queue', limit]); return { queued: 1, skipped: 0 }; },
    claim: async () => { order.push(['claim']); return [lease()]; },
    recordResult: async () => ({ status: 'ACCEPTED', accepted: true }) };
  const summary = await new HqMessageDispatcher(store, [spy(seen)]).runOnce();
  assert.deepEqual(order, [['queue', 50], ['claim']]);
  assert.equal(summary.accepted, 1);
  assert.deepEqual([seen[0].subject, seen[0].hqBlast, seen[0].hqPurpose], ['Welcome to HON OS, Alpha Dojo', undefined, 'ONBOARDING']);

  const failing = { ...store, queueTrialEmails: async () => { throw new Error('db down'); }, claim: async () => [lease()] };
  assert.equal((await new HqMessageDispatcher(failing, [spy([])]).runOnce()).accepted, 1, 'the run still sends');
  let queued = 0;
  const idle = { isConfigured: () => true, queueTrialEmails: async () => { queued += 1; return { queued: 0, skipped: 0 }; }, claim: async () => [], recordResult: async () => ({}) };
  await new HqMessageDispatcher(idle, []).runOnce();
  assert.equal(queued, 1, 'due steps are queued even while no channel is ready (they wait like any HQ message)');
  const off = { isConfigured: () => false, queueTrialEmails: async () => { queued += 1; return { queued: 0, skipped: 0 }; }, claim: async () => [], recordResult: async () => ({}) };
  await new HqMessageDispatcher(off, [spy([])]).runOnce();
  assert.equal(queued, 1, 'nothing runs without the worker database');
});
