// HON Staff app Kai (docs/architecture/STAFF_MOBILE_KAI.md): a staff bearer session reaches exactly the Kai lesson-draft
// routes (curricula, ask, read one, retry, save after approval) with exact methods. 'mine' and every other teaching or
// curriculum route stay web-only. The existing teaching-assistant guard admits a native staff POST without loosening
// the browser rule.
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { issueMobileSession, issueStaffMobileSession, sessionConfig } = require('@hon/auth');
const { HonIdentityService } = require('../dist/foundation/hon-identity.service.js');
const { TeachingAssistantHumanUiGuard } = require('../dist/teaching-assistant/teaching-assistant.controller.js');

const env = { HON_AUTH_MODE: 'OIDC', HON_SESSION_JWT_SECRET: 'TEST_ONLY_HON_KEY_123456789012345678901234', HON_SESSION_AUDIENCE: 'hon-test-app', HON_PUBLIC_ORIGIN: 'https://hon.example' };
Object.assign(process.env, env);
const config = sessionConfig(env);
const identity = { externalSubject: 'oidc:iss:staff-1', displayName: 'Test Instructor' };
const staff = issueStaffMobileSession(identity, config);
const family = issueMobileSession(identity, config);
const service = new HonIdentityService();
const I = '33333333-3333-4333-8333-333333333333';
const KAI = '/v1/staff/teaching-assistant';
const req = (token, url, method = 'GET', headers = {}) => ({ headers: { authorization: `Bearer ${token}`, ...headers }, originalUrl: url, method });
const status = (fn) => { try { fn(); return 200; } catch (e) { return e.getStatus?.() ?? 'throw'; } };
const code = (fn) => { try { fn(); return null; } catch (e) { return e.getResponse?.().code ?? null; } };

const ALLOWED = [['GET', `${KAI}/curricula`], ['POST', KAI], ['GET', `${KAI}/${I}`], ['POST', `${KAI}/${I}/retry`], ['POST', `${KAI}/${I}/save-approved`]];

test('a staff session reaches exactly the Kai lesson-draft routes with their methods, marked STAFF', () => {
  for (const [method, url] of ALLOWED) {
    const r = req(staff, url, method);
    assert.equal(service.authenticate(r).externalSubject, identity.externalSubject, `${method} ${url}`);
    assert.equal(r.honMobileApp, 'STAFF');
  }
});

test('other methods, my-drafts list, teaching studio, journal and look-alike paths stay refused for the staff app', () => {
  const refused = [
    ['GET', KAI], ['POST', `${KAI}/curricula`], ['GET', `${KAI}/mine`], ['POST', `${KAI}/${I}`], ['GET', `${KAI}/${I}/retry`], ['GET', `${KAI}/${I}/save-approved`],
    ['POST', `${KAI}/${I}/approve`], ['PUT', KAI], ['DELETE', `${KAI}/${I}`], ['GET', `${KAI}/not-a-uuid`], ['POST', `${KAI}/not-a-uuid/retry`],
    ['GET', `${KAI}x/curricula`], ['GET', `${KAI}/curricula/x`], ['POST', `${KAI}/${I}/retry/x`], ['GET', `${KAI}//curricula`],
    ['GET', '/v1/staff/teaching-studio'], ['POST', '/v1/staff/teaching-studio'], ['GET', '/v1/staff/action-requests'],
  ];
  for (const [method, url] of refused) {
    assert.equal(status(() => service.authenticate(req(staff, url, method))), 403, `${method} ${url}`);
    assert.equal(code(() => service.authenticate(req(staff, url, method))), 'MOBILE_SESSION_SCOPE', `${method} ${url}`);
  }
});

test('the family app never reaches the Kai routes', () => {
  for (const [method, url] of ALLOWED) assert.equal(status(() => service.authenticate(req(family, url, method))), 403, `${method} ${url}`);
});

const ctx = (request) => ({ switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({ setHeader() {} }) }) });
const nativePost = (patch = {}) => ({ method: 'POST', honChannel: 'MOBILE', honMobileApp: 'STAFF', body: {},
  headers: { authorization: `Bearer ${staff}`, 'content-type': 'application/json', 'x-hon-human-command': 'teaching-assistant', ...patch } });

test('Kai commands: the native rule needs the exact command, JSON and no browser metadata; the web rule is unchanged', () => {
  const guard = new TeachingAssistantHumanUiGuard();
  assert.equal(guard.canActivate(ctx({ method: 'GET', honChannel: 'MOBILE', honMobileApp: 'STAFF', headers: { authorization: `Bearer ${staff}` } })), true);
  assert.equal(guard.canActivate(ctx(nativePost())), true);
  for (const patch of [{ origin: 'https://hon.example' }, { 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'cross-site' }, { 'x-hon-human-command': 'teaching-studio' },
    { 'x-hon-human-command': undefined }, { 'content-type': 'text/plain' }]) {
    assert.equal(status(() => guard.canActivate(ctx(nativePost(patch)))), 403, JSON.stringify(patch));
  }
  const web = (patch = {}) => ({ method: 'POST', honChannel: 'WEB', body: {}, headers: { cookie: 'hon_session=x', origin: 'https://hon.example', 'sec-fetch-site': 'same-origin',
    'content-type': 'application/json', 'x-hon-human-command': 'teaching-assistant', ...patch } });
  assert.equal(guard.canActivate(ctx(web())), true);
  for (const patch of [{ origin: undefined }, { origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }]) {
    assert.equal(status(() => guard.canActivate(ctx(web(patch)))), 403, `web ${JSON.stringify(patch)}`);
  }
});
