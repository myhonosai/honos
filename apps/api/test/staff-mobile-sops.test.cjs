// HON Staff app SOPs (docs/architecture/STAFF_MOBILE_SOPS.md): a staff bearer session reaches exactly the 0751 SOP
// library read, one SOP, and acknowledging it. Writing SOPs (POST .../sops), any other method, the group's SOP routes and
// look-alike paths stay refused. The SOP guards admit a native staff request without loosening the browser rule.
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { issueMobileSession, issueStaffMobileSession, sessionConfig } = require('@hon/auth');
const { HonIdentityService } = require('../dist/foundation/hon-identity.service.js');
const { SchoolSopReadHumanUiGuard, SchoolSopAcknowledgeHumanUiGuard } = require('../dist/organization-crm/organization-crm.controller.js');

const env = { HON_AUTH_MODE: 'OIDC', HON_SESSION_JWT_SECRET: 'TEST_ONLY_HON_KEY_123456789012345678901234', HON_SESSION_AUDIENCE: 'hon-test-app', HON_PUBLIC_ORIGIN: 'https://hon.example' };
Object.assign(process.env, env);
const config = sessionConfig(env);
const identity = { externalSubject: 'oidc:iss:staff-1', displayName: 'Test Instructor' };
const staff = issueStaffMobileSession(identity, config);
const family = issueMobileSession(identity, config);
const service = new HonIdentityService();
const O = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';
const P = '33333333-3333-4333-8333-333333333333';
const SCHOOL = `/v1/organizations/${O}/schools/${S}`;
const req = (token, url, method = 'GET', headers = {}) => ({ headers: { authorization: `Bearer ${token}`, ...headers }, originalUrl: url, method });
const status = (fn) => { try { fn(); return 200; } catch (e) { return e.getStatus?.() ?? 'throw'; } };
const code = (fn) => { try { fn(); return null; } catch (e) { return e.getResponse?.().code ?? null; } };

const ALLOWED = [['GET', `${SCHOOL}/sops`], ['GET', `${SCHOOL}/sops/${P}`], ['POST', `${SCHOOL}/sops/${P}/acknowledge`]];

test('a staff session reaches exactly the SOP read and acknowledge routes, marked STAFF', () => {
  for (const [method, url] of ALLOWED) {
    const r = req(staff, url, method);
    assert.equal(service.authenticate(r).externalSubject, identity.externalSubject, `${method} ${url}`);
    assert.equal(r.honMobileApp, 'STAFF');
  }
});

test('writing SOPs, other methods, group SOP routes and look-alike paths stay refused for the staff app', () => {
  const refused = [
    ['POST', `${SCHOOL}/sops`], ['PUT', `${SCHOOL}/sops/${P}`], ['DELETE', `${SCHOOL}/sops/${P}`], ['POST', `${SCHOOL}/sops/${P}`],
    ['GET', `${SCHOOL}/sops/${P}/acknowledge`], ['POST', `${SCHOOL}/sops/${P}/acknowledge/x`], ['GET', `${SCHOOL}/sops/not-a-uuid`],
    ['GET', `${SCHOOL}/sopsx`], ['GET', `${SCHOOL}/sops/`], ['GET', `/v1/organizations/${O}/sops`], ['GET', `/v1/organizations/${O}/crm/sops`],
    ['GET', `${SCHOOL}/sops/${P}/staff`],
  ];
  for (const [method, url] of refused) {
    assert.equal(status(() => service.authenticate(req(staff, url, method))), 403, `${method} ${url}`);
    assert.equal(code(() => service.authenticate(req(staff, url, method))), 'MOBILE_SESSION_SCOPE', `${method} ${url}`);
  }
});

test('the family app never reaches the SOP routes', () => {
  for (const [method, url] of ALLOWED) assert.equal(status(() => service.authenticate(req(family, url, method))), 403, `${method} ${url}`);
});

const ctx = (request) => ({ switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({ setHeader() {} }) }) });
const nativePost = (patch = {}) => ({ method: 'POST', honChannel: 'MOBILE', honMobileApp: 'STAFF', body: { version: 2 },
  headers: { authorization: `Bearer ${staff}`, 'content-type': 'application/json', 'x-hon-human-command': 'school.sop.acknowledge', ...patch } });

test('SOP guards: a native read and an exact-command JSON acknowledge pass; browser metadata and wrong commands do not', () => {
  const read = new SchoolSopReadHumanUiGuard();
  const acknowledge = new SchoolSopAcknowledgeHumanUiGuard();
  assert.equal(read.canActivate(ctx({ method: 'GET', honChannel: 'MOBILE', honMobileApp: 'STAFF', headers: { authorization: `Bearer ${staff}` } })), true);
  assert.equal(acknowledge.canActivate(ctx(nativePost())), true);
  for (const patch of [{ origin: 'https://hon.example' }, { 'sec-fetch-site': 'cross-site' }, { 'x-hon-human-command': 'school.sop' },
    { 'x-hon-human-command': 'school.sop.read' }, { 'x-hon-human-command': undefined }, { 'content-type': 'text/plain' }, { 'x-hon-source': 'AI_AGENT' }]) {
    const request = nativePost(patch);
    for (const k of Object.keys(request.headers)) if (request.headers[k] === undefined) delete request.headers[k];
    assert.throws(() => acknowledge.canActivate(ctx(request)), /Forbidden/, JSON.stringify(patch));
  }
  assert.throws(() => read.canActivate(ctx({ method: 'GET', honChannel: 'MOBILE', body: { a: 1 }, headers: { authorization: `Bearer ${staff}` } })), /Forbidden/);
  const web = { method: 'POST', honChannel: 'WEB', body: { version: 2 }, headers: { cookie: 'hon_session=x', origin: 'https://hon.example', 'sec-fetch-site': 'same-origin',
    'content-type': 'application/json', 'x-hon-human-command': 'school.sop.acknowledge' } };
  assert.equal(acknowledge.canActivate(ctx(web)), true);
  assert.throws(() => acknowledge.canActivate(ctx({ ...web, headers: { ...web.headers, 'sec-fetch-site': 'cross-site' } })), /Forbidden/);
});
