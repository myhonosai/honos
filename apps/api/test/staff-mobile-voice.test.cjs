// HON Staff app voice chat (docs/architecture/STAFF_MOBILE_VOICE.md): a staff bearer session reaches exactly the 0652
// agent speech routes of the agents the app can ask (status GET, one clip POST). Kai, Marcus, Chad and Maya speech, any
// other method and look-alike paths stay refused. The speech guards admit a native staff request without loosening
// the browser rule.
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { issueMobileSession, issueStaffMobileSession, sessionConfig } = require('@hon/auth');
const { HonIdentityService } = require('../dist/foundation/hon-identity.service.js');
const { AgentSpeechReadHumanUiGuard, AgentSpeechSpeakHumanUiGuard } = require('../dist/agent-speech/agent-speech.controller.js');

const env = { HON_AUTH_MODE: 'OIDC', HON_SESSION_JWT_SECRET: 'TEST_ONLY_HON_KEY_123456789012345678901234', HON_SESSION_AUDIENCE: 'hon-test-app', HON_PUBLIC_ORIGIN: 'https://hon.example' };
Object.assign(process.env, env);
const config = sessionConfig(env);
const identity = { externalSubject: 'oidc:iss:staff-1', displayName: 'Test Instructor' };
const staff = issueStaffMobileSession(identity, config);
const family = issueMobileSession(identity, config);
const service = new HonIdentityService();
const O = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';
const SCHOOL = `/v1/organizations/${O}/schools/${S}`;
const req = (token, url, method = 'GET', headers = {}) => ({ headers: { authorization: `Bearer ${token}`, ...headers }, originalUrl: url, method });
const status = (fn) => { try { fn(); return 200; } catch (e) { return e.getStatus?.() ?? 'throw'; } };
const code = (fn) => { try { fn(); return null; } catch (e) { return e.getResponse?.().code ?? null; } };

const ASKABLE = ['hon', 'claire', 'alex', 'jordan', 'lena'];
const ALLOWED = ASKABLE.flatMap(agent => [['GET', `${SCHOOL}/agents/${agent}/speech`], ['POST', `${SCHOOL}/agents/${agent}/speech`]]);

test('a staff session reaches exactly the speech routes of the askable agents, marked STAFF', () => {
  for (const [method, url] of ALLOWED) {
    const r = req(staff, url, method);
    assert.equal(service.authenticate(r).externalSubject, identity.externalSubject, `${method} ${url}`);
    assert.equal(r.honMobileApp, 'STAFF');
  }
});

test('other agents, other methods and look-alike paths stay refused for the staff app', () => {
  const refused = [
    ...['kai', 'marcus', 'chad', 'maya', 'HON', 'eian', 'x'].map(agent => ['POST', `${SCHOOL}/agents/${agent}/speech`]),
    ['PUT', `${SCHOOL}/agents/hon/speech`], ['DELETE', `${SCHOOL}/agents/hon/speech`], ['GET', `${SCHOOL}/agents/hon/speech/x`],
    ['GET', `${SCHOOL}/agents/hon`], ['GET', `${SCHOOL}/agents/hon/speechx`], ['GET', `${SCHOOL}/agents//speech`],
    ['GET', `/v1/organizations/${O}/schools/not-a-uuid/agents/hon/speech`], ['POST', `/v1/organizations/${O}/agents/hon/speech`],
  ];
  for (const [method, url] of refused) {
    assert.equal(status(() => service.authenticate(req(staff, url, method))), 403, `${method} ${url}`);
    assert.equal(code(() => service.authenticate(req(staff, url, method))), 'MOBILE_SESSION_SCOPE', `${method} ${url}`);
  }
});

test('the family app never reaches the agent speech routes', () => {
  for (const [method, url] of ALLOWED) assert.equal(status(() => service.authenticate(req(family, url, method))), 403, `${method} ${url}`);
});

const ctx = (request) => ({ switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({ setHeader() {} }) }) });
const nativePost = (patch = {}) => ({ method: 'POST', honChannel: 'MOBILE', honMobileApp: 'STAFF', body: { text: 'Hello.' },
  headers: { authorization: `Bearer ${staff}`, 'content-type': 'application/json', 'x-hon-human-command': 'agent.speech.speak', ...patch } });

test('speech: the native rule needs the exact command, JSON and no browser metadata; the web rule is unchanged', () => {
  const read = new AgentSpeechReadHumanUiGuard();
  const speak = new AgentSpeechSpeakHumanUiGuard();
  assert.equal(read.canActivate(ctx({ method: 'GET', honChannel: 'MOBILE', honMobileApp: 'STAFF', headers: { authorization: `Bearer ${staff}` } })), true);
  assert.equal(speak.canActivate(ctx(nativePost())), true);
  for (const patch of [{ origin: 'https://hon.example' }, { 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'cross-site' }, { 'x-hon-human-command': 'agent.speech.read' },
    { 'x-hon-human-command': undefined }, { 'content-type': 'text/plain' }, { 'x-hon-source': 'AI_AGENT' }]) {
    const request = nativePost(patch);
    for (const k of Object.keys(request.headers)) if (request.headers[k] === undefined) delete request.headers[k];
    assert.throws(() => speak.canActivate(ctx(request)), /Forbidden/, JSON.stringify(patch));
  }
  // A GET carrying a body or a delegation header is refused even for the read guard.
  assert.throws(() => read.canActivate(ctx({ method: 'GET', honChannel: 'MOBILE', body: { a: 1 }, headers: { authorization: `Bearer ${staff}` } })), /Forbidden/);
  // Browser: same-origin POST with the command is admitted; a cross-site one is not.
  const web = { method: 'POST', honChannel: 'WEB', body: { text: 'Hello.' }, headers: { cookie: 'hon_session=x', origin: 'https://hon.example', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'x-hon-human-command': 'agent.speech.speak' } };
  assert.equal(speak.canActivate(ctx(web)), true);
  assert.throws(() => speak.canActivate(ctx({ ...web, headers: { ...web.headers, 'sec-fetch-site': 'cross-site' } })), /Forbidden/);
});
