const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SchoolReportsController } = require('../dist/reports/school-reports.controller.js');
const { SchoolReportsService } = require('../dist/reports/school-reports.service.js');

// R1 (0331) and R2 (0332): the controller's closed query and the service's error mapping, without a database.
const ORG = '11111111-1111-4111-8111-111111111111';
const SCHOOL = '22222222-2222-4222-8222-222222222222';
const request = { honIdentity: { externalSubject: 'staff-subject' } };
const scopeDatabase = (scope = { organizationId: ORG, schoolId: SCHOOL, principalId: '33333333-3333-4333-8333-333333333333' }) => ({
  calls: [],
  async resolveAuthorizedScope(subject, schoolId, permission) { this.calls.push([subject, schoolId, permission]); return scope; },
});
const recordingReports = () => ({
  inputs: [],
  async read(context, input) { this.inputs.push(['read', context, input]); return { ok: true }; },
  async readLocations(context, input) { this.inputs.push(['locations', context, input]); return { ok: true }; },
});
const status = async (promise) => { try { await promise; return 200; } catch (error) { return error.getStatus(); } };
const code = async (promise) => { try { await promise; return null; } catch (error) { return error.getResponse().code; } };

test('school reports controller: only ?months passes, as a string, to the service; reporting.view is resolved from the session', async () => {
  for (const method of ['read', 'locations']) {
    const database = scopeDatabase(), reports = recordingReports();
    const controller = new SchoolReportsController(database, reports);
    await controller[method](ORG, SCHOOL, undefined, {}, request);
    await controller[method](ORG, SCHOOL, undefined, { months: '12' }, request);
    assert.deepEqual(reports.inputs.map((entry) => entry[2]), [{}, { months: '12' }]);
    assert.deepEqual(database.calls[0], ['staff-subject', SCHOOL, 'reporting.view']);
    const context = reports.inputs[0][1];
    assert.equal(context.source, 'HUMAN_UI'); assert.equal(context.principalType, 'HUMAN_USER'); assert.equal(context.externalSubject, 'staff-subject');

    for (const query of [{ months: '6', school: SCHOOL }, { from: '2026-01' }, { months: ['3', '4'] }]) {
      assert.equal(await code(controller[method](ORG, SCHOOL, undefined, query, request)), 'VALIDATION_FAILED', JSON.stringify(query));
    }
    assert.equal(await status(controller[method](ORG, SCHOOL, 'key-1', {}, request)), 409);
    assert.equal(await code(controller[method](ORG, SCHOOL, 'key-1', {}, request)), 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
    assert.equal(await status(controller[method](ORG, SCHOOL, undefined, {}, {})), 403);
    // A route organization or school that is not the resolved session scope is refused before any read.
    const other = new SchoolReportsController(scopeDatabase({ organizationId: '44444444-4444-4444-8444-444444444444', schoolId: SCHOOL, principalId: 'p' }), recordingReports());
    assert.equal(await code(other[method](ORG, SCHOOL, undefined, {}, request)), 'SCHOOL_REPORTS_FORBIDDEN');
    const none = new SchoolReportsController({ async resolveAuthorizedScope() { return undefined; } }, recordingReports());
    assert.equal(await code(none[method](ORG, SCHOOL, undefined, {}, request)), 'SCHOOL_REPORTS_FORBIDDEN');
  }
});

const context = { organizationId: ORG, schoolId: SCHOOL, principalId: 'p', principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'staff-subject',
  requestId: 'r', correlationId: 'r', idempotencyKey: '' };
const failingDatabase = (error) => ({
  async withTenantReadOnlyTransaction(_context, work) {
    return work({ async query(text) { if (/read_school_reports|read_attendance_report|read_school_campaign_revenue|read_lead_funnel_report/.test(text)) throw error; return { rows: [] }; } });
  },
});
const pgError = (sqlState, message) => Object.assign(new Error(message), { code: sqlState });

test('school reports service: database errors map to fixed codes and statuses, never a database message', async () => {
  const cases = [
    [pgError('22023', 'SCHOOL_TIMEZONE_INVALID'), 409, 'SCHOOL_TIMEZONE_INVALID'],
    [pgError('42501', 'SCHOOL_REPORTS_FORBIDDEN'), 403, 'SCHOOL_REPORTS_FORBIDDEN'],
    [pgError('22023', 'VALIDATION_FAILED'), 400, 'VALIDATION_FAILED'],
    [pgError('22P02', 'invalid input syntax'), 400, 'VALIDATION_FAILED'],
    [pgError('57014', 'canceling statement due to statement timeout'), 503, 'SCHOOL_REPORTS_UNAVAILABLE'],
    [new Error('connection lost'), 503, 'SCHOOL_REPORTS_UNAVAILABLE'],
  ];
  for (const method of ['read', 'readLocations']) {
    for (const [error, expectedStatus, expectedCode] of cases) {
      const service = new SchoolReportsService(failingDatabase(error));
      try { await service[method](context, { months: '3' }); assert.fail('expected a refusal'); } catch (refusal) {
        assert.equal(refusal.getStatus(), expectedStatus, `${method} ${error.message}`);
        assert.equal(refusal.getResponse().code, expectedCode);
        assert.doesNotMatch(JSON.stringify(refusal.getResponse()), /canceling|connection|syntax/);
      }
    }
  }
  const tooMany = new SchoolReportsService(failingDatabase(pgError('22023', 'SCHOOL_REPORTS_TOO_MANY_LOCATIONS')));
  await assert.rejects(tooMany.readLocations(context, {}), (error) => error.getStatus() === 422 && error.getResponse().code === 'SCHOOL_REPORTS_TOO_MANY_LOCATIONS');
});

test('school reports service: months outside 3..12 and unknown keys are refused before the database', async () => {
  let touched = false;
  const service = new SchoolReportsService({ async withTenantReadOnlyTransaction() { touched = true; } });
  for (const value of [{ months: '2' }, { months: '13' }, { months: '6.5' }, { months: '06' }, { other: '1' }]) {
    await assert.rejects(service.read(context, value), (error) => error.getStatus() === 400, JSON.stringify(value));
  }
  const nonHuman = { ...context, source: 'AI_AGENT' };
  await assert.rejects(service.read(nonHuman, {}), (error) => error.getStatus() === 403);
  assert.equal(touched, false);
});

const { SchoolReportsDashboardController } = require('../dist/reports/school-reports.controller.js');
test('school reports dashboard controller (0520): only ?range passes, as a string; reporting.view is resolved from the session', async () => {
  const database = scopeDatabase();
  const reports = { inputs: [], async readDashboard(context, input) { this.inputs.push([context, input]); return { ok: true }; } };
  const controller = new SchoolReportsDashboardController(database, reports);
  await controller.read(ORG, SCHOOL, undefined, {}, request);
  await controller.read(ORG, SCHOOL, undefined, { range: 'M12' }, request);
  assert.deepEqual(reports.inputs.map((entry) => entry[1]), [{}, { range: 'M12' }]);
  assert.deepEqual(database.calls[0], ['staff-subject', SCHOOL, 'reporting.view']);
  assert.equal(reports.inputs[0][0].source, 'HUMAN_UI');
  for (const query of [{ range: 'ALL', months: '3' }, { months: '3' }, { range: ['ALL', 'M12'] }]) {
    assert.equal(await code(controller.read(ORG, SCHOOL, undefined, query, request)), 'VALIDATION_FAILED', JSON.stringify(query));
  }
  assert.equal(await code(controller.read(ORG, SCHOOL, 'key-1', {}, request)), 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  const other = new SchoolReportsDashboardController(scopeDatabase({ organizationId: '44444444-4444-4444-8444-444444444444', schoolId: SCHOOL, principalId: 'p' }), reports);
  assert.equal(await code(other.read(ORG, SCHOOL, undefined, {}, request)), 'SCHOOL_REPORTS_FORBIDDEN');
});

test('school reports dashboard service (0520): ranges are closed before the database; errors map like the monthly reports', async () => {
  let touched = false;
  const service = new SchoolReportsService({ async withTenantReadOnlyTransaction() { touched = true; } });
  for (const value of [{ range: 'last_month' }, { range: 'D7' }, { range: '' }, { months: '3' }]) {
    await assert.rejects(service.readDashboard(context, value), (error) => error.getStatus() === 400, JSON.stringify(value));
  }
  await assert.rejects(service.readDashboard({ ...context, source: 'AI_AGENT' }, {}), (error) => error.getStatus() === 403);
  assert.equal(touched, false);
  for (const [error, expectedStatus] of [[pgError('42501', 'SCHOOL_REPORTS_FORBIDDEN'), 403], [pgError('22023', 'SCHOOL_TIMEZONE_INVALID'), 409], [new Error('lost'), 503]]) {
    await assert.rejects(new SchoolReportsService(failingDatabase(error)).readDashboard(context, { range: 'ALL' }), (refusal) => refusal.getStatus() === expectedStatus);
  }
});

const { AttendanceReportController } = require('../dist/reports/school-reports.controller.js');
test('attendance report controller (0633): only ?week and ?month pass, as strings; reporting.view is resolved from the session', async () => {
  const database = scopeDatabase();
  const reports = { inputs: [], async readAttendance(context, input) { this.inputs.push([context, input]); return { ok: true }; } };
  const controller = new AttendanceReportController(database, reports);
  await controller.read(ORG, SCHOOL, undefined, {}, request);
  await controller.read(ORG, SCHOOL, undefined, { week: '2026-11-18', month: 'ALL' }, request);
  assert.deepEqual(reports.inputs.map((entry) => entry[1]), [{}, { week: '2026-11-18', month: 'ALL' }]);
  assert.deepEqual(database.calls[0], ['staff-subject', SCHOOL, 'reporting.view']);
  assert.equal(reports.inputs[0][0].source, 'HUMAN_UI');
  for (const query of [{ month: 'ALL', range: 'D30' }, { months: '3' }, { week: ['2026-11-18', '2026-11-19'] }]) {
    assert.equal(await code(controller.read(ORG, SCHOOL, undefined, query, request)), 'VALIDATION_FAILED', JSON.stringify(query));
  }
  assert.equal(await code(controller.read(ORG, SCHOOL, 'key-1', {}, request)), 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  const other = new AttendanceReportController(scopeDatabase({ organizationId: '44444444-4444-4444-8444-444444444444', schoolId: SCHOOL, principalId: 'p' }), reports);
  assert.equal(await code(other.read(ORG, SCHOOL, undefined, {}, request)), 'SCHOOL_REPORTS_FORBIDDEN');
});

test('attendance report service (0633): week and month are closed before the database; errors map like the other reports', async () => {
  let touched = false;
  const service = new SchoolReportsService({ async withTenantReadOnlyTransaction() { touched = true; } });
  for (const value of [{ week: '2026-02-30' }, { week: '11/18/2026' }, { month: 'all' }, { month: '2026-13' }, { range: 'D30' }]) {
    await assert.rejects(service.readAttendance(context, value), (error) => error.getStatus() === 400, JSON.stringify(value));
  }
  await assert.rejects(service.readAttendance({ ...context, source: 'AI_AGENT' }, {}), (error) => error.getStatus() === 403);
  assert.equal(touched, false);
  for (const [error, expectedStatus] of [[pgError('42501', 'SCHOOL_REPORTS_FORBIDDEN'), 403], [pgError('22023', 'SCHOOL_TIMEZONE_INVALID'), 409], [pgError('22023', 'VALIDATION_FAILED'), 400], [new Error('lost'), 503]]) {
    await assert.rejects(new SchoolReportsService(failingDatabase(error)).readAttendance(context, { month: 'ALL' }), (refusal) => refusal.getStatus() === expectedStatus);
  }
});

const { CampaignRevenueReportController } = require('../dist/reports/school-reports.controller.js');
test('campaign revenue controller (0765): only ?days passes, as a string; reporting.view is resolved from the session', async () => {
  const database = scopeDatabase();
  const reports = { inputs: [], async readCampaignRevenue(context, input) { this.inputs.push([context, input]); return { ok: true }; } };
  const controller = new CampaignRevenueReportController(database, reports);
  await controller.read(ORG, SCHOOL, undefined, {}, request);
  await controller.read(ORG, SCHOOL, undefined, { days: '365' }, request);
  assert.deepEqual(reports.inputs.map((entry) => entry[1]), [{}, { days: '365' }]);
  assert.deepEqual(database.calls[0], ['staff-subject', SCHOOL, 'reporting.view']);
  assert.equal(reports.inputs[0][0].source, 'HUMAN_UI');
  for (const query of [{ days: '90', school: SCHOOL }, { months: '3' }, { days: ['30', '90'] }]) {
    assert.equal(await code(controller.read(ORG, SCHOOL, undefined, query, request)), 'VALIDATION_FAILED', JSON.stringify(query));
  }
  assert.equal(await code(controller.read(ORG, SCHOOL, 'key-1', {}, request)), 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  const other = new CampaignRevenueReportController(scopeDatabase({ organizationId: '44444444-4444-4444-8444-444444444444', schoolId: SCHOOL, principalId: 'p' }), reports);
  assert.equal(await code(other.read(ORG, SCHOOL, undefined, {}, request)), 'SCHOOL_REPORTS_FORBIDDEN');
});

test('campaign revenue service (0765): days is closed before the database; the answer is verified; errors map like the other reports', async () => {
  let touched = false;
  const service = new SchoolReportsService({ async withTenantReadOnlyTransaction() { touched = true; } });
  for (const value of [{ days: '60' }, { days: '7' }, { days: 'ALL' }, { months: '3' }]) {
    await assert.rejects(service.readCampaignRevenue(context, value), (error) => error.getStatus() === 400, JSON.stringify(value));
  }
  await assert.rejects(service.readCampaignRevenue({ ...context, source: 'AI_AGENT' }, {}), (error) => error.getStatus() === 403);
  assert.equal(touched, false);
  const sent = [];
  const answer = { schoolId: SCHOOL, schoolName: 'Dojo', days: 30, from: '2026-11-06T00:00:00.000Z', generatedAt: '2026-12-06T00:00:00.000Z', truncated: false,
    rows: [{ kind: 'SOURCE', campaignId: null, campaignName: null, campaignStatus: null, plannedBudgetMinor: null, budgetCurrency: null, sourceCode: 'GOOGLE_ADS',
      adCampaignId: '123', leads: 2, won: 1, newMemberships: 1, collected: [{ currency: 'USD', amountMinor: 15000 }] }],
    totals: { leads: 2, won: 1, newMemberships: 1, collected: [{ currency: 'USD', amountMinor: 15000 }] } };
  const ok = new SchoolReportsService({ async withTenantReadOnlyTransaction(_c, work) { return work({ async query(text, values) { sent.push([text, values]); return /read_school_campaign_revenue/.test(text) ? { rows: [{ data: answer }] } : { rows: [] }; } }); } });
  assert.equal((await ok.readCampaignRevenue(context, { days: '30' })).rows[0].adCampaignId, '123');
  assert.deepEqual(sent.find(([text]) => /campaign_revenue/.test(text))[1], ['staff-subject', '{"days":30}']);
  const wrong = new SchoolReportsService({ async withTenantReadOnlyTransaction(_c, work) { return work({ async query(text) { return /campaign_revenue/.test(text) ? { rows: [{ data: { ...answer, days: 90 } }] } : { rows: [] }; } }); } });
  await assert.rejects(wrong.readCampaignRevenue(context, { days: '30' }), (refusal) => refusal.getStatus() === 503);
  for (const [error, expectedStatus] of [[pgError('42501', 'SCHOOL_REPORTS_FORBIDDEN'), 403], [pgError('22023', 'VALIDATION_FAILED'), 400], [new Error('lost'), 503]]) {
    await assert.rejects(new SchoolReportsService(failingDatabase(error)).readCampaignRevenue(context, {}), (refusal) => refusal.getStatus() === expectedStatus);
  }
});

const { LeadFunnelReportController } = require('../dist/reports/school-reports.controller.js');
test('lead funnel controller (0822): only ?days passes; reporting.view from the session; other scope refused', async () => {
  const database = scopeDatabase();
  const reports = { inputs: [], async readLeadFunnel(ctx, input) { this.inputs.push([ctx, input]); return { ok: true }; } };
  const controller = new LeadFunnelReportController(database, reports);
  await controller.read(ORG, SCHOOL, undefined, { days: '30' }, request);
  assert.deepEqual(reports.inputs[0][1], { days: '30' });
  assert.deepEqual(database.calls[0], ['staff-subject', SCHOOL, 'reporting.view']);
  assert.equal(await code(controller.read(ORG, SCHOOL, undefined, { months: '3' }, request)), 'VALIDATION_FAILED');
  assert.equal(await code(controller.read(ORG, SCHOOL, 'key-1', {}, request)), 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  const other = new LeadFunnelReportController(scopeDatabase({ organizationId: '44444444-4444-4444-8444-444444444444', schoolId: SCHOOL, principalId: 'p' }), reports);
  assert.equal(await code(other.read(ORG, SCHOOL, undefined, {}, request)), 'SCHOOL_REPORTS_FORBIDDEN');
});

test('lead funnel service (0822): days closed before the database; answer verified; a growing funnel is refused', async () => {
  let touched = false;
  const service = new SchoolReportsService({ async withTenantReadOnlyTransaction() { touched = true; } });
  for (const value of [{ days: '60' }, { days: 'ALL' }, { months: '3' }]) {
    await assert.rejects(service.readLeadFunnel(context, value), (error) => error.getStatus() === 400, JSON.stringify(value));
  }
  assert.equal(touched, false);
  const answer = { schoolId: SCHOOL, schoolName: 'Dojo', days: 30, from: '2026-11-06T00:00:00.000Z', generatedAt: '2026-12-06T00:00:00.000Z',
    totals: { leads: 3, intro: 2, trial: 1, member: 1 }, sources: [{ sourceCode: 'GOOGLE_ADS', leads: 3, intro: 2, trial: 1, member: 1 }], sourcesTruncated: false,
    staff: [{ principalId: '55555555-5555-4555-8555-555555555555', name: 'Sam', intro: 1, trial: 1, member: 1 }, { principalId: null, name: null, intro: 1, trial: 0, member: 0 }], staffTruncated: false };
  const sent = [];
  const db = (data) => ({ async withTenantReadOnlyTransaction(_c, work) { return work({ async query(text, values) { sent.push([text, values]); return /read_lead_funnel_report/.test(text) ? { rows: [{ data }] } : { rows: [] }; } }); } });
  assert.equal((await new SchoolReportsService(db(answer)).readLeadFunnel(context, { days: '30' })).staff[0].name, 'Sam');
  assert.deepEqual(sent.find(([text]) => /lead_funnel/.test(text))[1], ['staff-subject', '{"days":30}']);
  for (const bad of [{ ...answer, days: 90 }, { ...answer, totals: { ...answer.totals, trial: 3 } }, { ...answer, extra: 1 },
    { ...answer, sources: [{ ...answer.sources[0], leads: 2 }] }, { ...answer, staff: [{ ...answer.staff[1], name: 'x' }] }]) {
    await assert.rejects(new SchoolReportsService(db(bad)).readLeadFunnel(context, { days: '30' }), (refusal) => refusal.getStatus() === 503);
  }
});
