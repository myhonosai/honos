import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HON_SESSION_COOKIE, issueSession, sessionConfig } from '@hon/auth';
vi.mock('server-only', () => ({}));
import { SCHOOL_SHELL_NAV, schoolShellActiveRoute } from '../src/components/school-shell/catalog';
import { AssistantError, assistantErrorFor, assistantsApi, cancelRedirect, keepForRetry } from '../src/components/school-assistants/http';
import { ASSISTANT_COPY } from '../src/components/school-assistants/copy';
import { AssistantSettingsView, type AssistantSettingsViewProps } from '../src/components/school-assistants/view';
import { AssistantConsentView, type AssistantConsentViewProps } from '../src/components/school-assistants/consent';
import { ASSISTANT_AUTHORIZE_COOKIE, ASSISTANT_CONSENT_PATH, assistantAuthorizeQuery, decodeAssistantAuthorize, encodeAssistantAuthorize } from '../src/server/assistant-authorize';
import { DELETE as authorizeDelete, GET as authorize } from '../src/app/oauth/authorize/route';
import { id } from './account-status-fixtures';

// 0768: Settings > AI assistants, the /oauth/authorize entry and the consent page.
const savedEnv = { ...process.env };
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); process.env = { ...savedEnv }; });

const org = id(1), school = id(2), second = id(3), key = id(77), conn = id(9);
const scope = { organizationId: org, schoolId: school };
const meta = { requestId: id(5), correlationId: id(5) };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (response: Response) => { const f = vi.fn(async () => response); vi.stubGlobal('fetch', f); return f; };
const signal = () => new AbortController().signal;
const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as AssistantError; } throw new Error('expected a failure'); };
const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const secret = 'hons_' + 'a'.repeat(43);
const connection = (over: Record<string, unknown> = {}) => ({ connectionId: conn, label: 'Grok', method: 'SECRET_LINK', status: 'ACTIVE', allowTasks: false, version: 1,
  clientHost: null, createdAt: '2026-12-08T10:00:00Z', lastUsedAt: '2026-12-08T11:00:00Z', disconnectedAt: null, disconnectReason: null, callsToday: 12,
  locations: [{ schoolId: school, name: 'Synthetic North' }],
  recentActivity: [{ at: '2026-12-08T11:00:00Z', tool: 'school_overview', schoolId: school, outcome: 'ALLOWED', detail: null },
    { at: '2026-12-08T10:59:00Z', tool: 'list_invoices', schoolId: null, outcome: 'LIMITED', detail: 'minute' }], ...over });
const page = (over: Record<string, unknown> = {}) => ({ enabled: true, connectorUrl: 'https://hon.example/mcp',
  ownerLocations: [{ schoolId: school, name: 'Synthetic North' }, { schoolId: second, name: 'Synthetic South' }],
  limits: { perMinute: 60, perDay: 2000 }, connections: [connection()], ...over });
const query = { response_type: 'code', client_id: 'hon_' + 'a'.repeat(36), redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: challenge,
  code_challenge_method: 'S256', state: 'xyz', resource: 'https://hon.example/mcp' };

it('read is a same-origin GET with its own command and no key; answers of the wrong shape are refused', async () => {
  const f = stub(json({ data: page(), meta }));
  const read = await assistantsApi.read({ organizationId: org.toUpperCase(), schoolId: school }, signal(), () => true);
  expect(read.connections[0]!.recentActivity).toHaveLength(2);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/assistants/connections`);
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    headers: { 'X-HON-Human-Command': 'assistants.connections.read' } });
  expect(Object.keys(init.headers as object).some(k => /idempotency/i.test(k))).toBe(false);
  for (const bad of [page({ connectorUrl: 'http://hon.example/mcp' }), page({ connectorUrl: 'https://hon.example/mcp?x=1' }), page({ enabled: 'yes' }),
    page({ connections: [connection({ status: 'GONE' })] }), page({ connections: [connection({ callsToday: -1 })] }),
    page({ connections: [connection({ recentActivity: [{ at: 'x', tool: 't', schoolId: 'nope', outcome: 'ALLOWED', detail: null }] })] })]) {
    stub(json({ data: bad, meta }));
    expect((await fails(assistantsApi.read(scope, signal(), () => true))).kind).toBe('UNKNOWN');
  }
});

it('secret address: posts the checked input with a key; the address must be HON\'s secret form, and only on first answer', async () => {
  const f = stub(json({ data: { connectionId: conn, replayed: false, secretShown: true, secretUrl: `https://hon.example/mcp/s/${secret}` }, meta }));
  const made = await assistantsApi.createSecretLink(scope, { label: 'Grok', schoolIds: [school], allowTasks: false }, key, signal(), () => true);
  expect(made.secretUrl).toBe(`https://hon.example/mcp/s/${secret}`);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/assistants/secret-links`);
  expect(init).toMatchObject({ method: 'POST', headers: { 'X-HON-Human-Command': 'assistants.secret-link.create', 'Idempotency-Key': key } });
  expect(JSON.parse(String(init.body))).toEqual({ label: 'Grok', schoolIds: [school], allowTasks: false });
  stub(json({ data: { connectionId: conn, replayed: true, secretShown: false, secretUrl: null }, meta }));
  expect((await assistantsApi.createSecretLink(scope, { label: 'Grok', schoolIds: [school], allowTasks: false }, key, signal(), () => true)).secretUrl).toBeNull();
  for (const bad of [{ secretShown: true, secretUrl: 'https://evil.example/x' }, { secretShown: false, secretUrl: `https://hon.example/mcp/s/${secret}` }]) {
    stub(json({ data: { connectionId: conn, replayed: false, ...bad }, meta }));
    expect((await fails(assistantsApi.createSecretLink(scope, { label: 'Grok', schoolIds: [school], allowTasks: false }, key, signal(), () => true))).kind).toBe('UNKNOWN');
  }
  const none = stub(json({}));
  expect((await fails(assistantsApi.createSecretLink(scope, { label: '<b>', schoolIds: [school], allowTasks: false }, key, signal(), () => true))).kind).toBe('INVALID');
  expect((await fails(assistantsApi.createSecretLink(scope, { label: 'Grok', schoolIds: [], allowTasks: false }, key, signal(), () => true))).kind).toBe('INVALID');
  expect((await fails(assistantsApi.createSecretLink(scope, { label: 'Grok', schoolIds: [school], allowTasks: false }, 'not-a-key', signal(), () => true))).kind).toBe('INVALID');
  expect(none).not.toHaveBeenCalled();
});

it('manage sends the action with the read version; the answer must be the same action', async () => {
  const { recentActivity: _drop, ...plain } = connection({ status: 'DISCONNECTED', disconnectedAt: '2026-12-08T12:00:00Z', disconnectReason: 'OWNER', version: 2 });
  const f = stub(json({ data: { action: 'DISCONNECT', connection: plain, replayed: false }, meta }));
  expect((await assistantsApi.manage(scope, { connectionId: conn, action: 'DISCONNECT', expectedVersion: 1 }, key, signal(), () => true)).status).toBe('DISCONNECTED');
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/assistants/connections/manage`);
  expect(init).toMatchObject({ headers: { 'X-HON-Human-Command': 'assistants.connection.manage', 'Idempotency-Key': key } });
  stub(json({ data: { action: 'READ_ONLY', connection: plain, replayed: false }, meta }));
  expect((await fails(assistantsApi.manage(scope, { connectionId: conn, action: 'DISCONNECT', expectedVersion: 1 }, key, signal(), () => true))).kind).toBe('UNKNOWN');
});

it('consent read sends the OAuth query as the body; approve must answer a return address carrying a HON code', async () => {
  const consent = { client: { name: 'Claude', uri: 'https://claude.ai', registration: 'DCR', redirectHost: 'claude.ai' }, sessionSchoolId: school,
    locations: [{ schoolId: school, name: 'Synthetic North' }, { schoolId: second, name: 'Synthetic South' }], issuer: 'https://hon.example' };
  let f = stub(json({ data: consent, meta }));
  expect((await assistantsApi.consent(scope, query, signal(), () => true)).client.name).toBe('Claude');
  for (const issuer of ['http://hon.example', 'https://hon.example/x', undefined]) {
    stub(json({ data: { ...consent, issuer }, meta }));
    expect((await fails(assistantsApi.consent(scope, query, signal(), () => true))).kind).toBe('UNKNOWN');
  }
  let [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/assistants/consent/read`);
  expect(init).toMatchObject({ method: 'POST', headers: { 'X-HON-Human-Command': 'assistants.consent.read' } });
  expect(Object.keys(init.headers as object).some(k => /idempotency/i.test(k))).toBe(false);
  expect(JSON.parse(String(init.body))).toEqual(query);
  const request = { clientId: query.client_id, redirectUri: query.redirect_uri, codeChallenge: challenge, state: 'xyz', scope: null, resource: query.resource };
  const back = `https://claude.ai/api/mcp/auth_callback?code=honc_${'b'.repeat(43)}&state=xyz&iss=https%3A%2F%2Fhon.example`;
  const g = stub(json({ data: { connectionId: conn, redirectTo: back }, meta }));
  expect((await assistantsApi.approve(scope, { request, schoolIds: [school, second], allowTasks: false }, key, signal(), () => true)).redirectTo).toBe(back);
  [path, init] = g.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/assistants/consent/approve`);
  expect(init).toMatchObject({ headers: { 'X-HON-Human-Command': 'assistants.consent.approve', 'Idempotency-Key': key } });
  for (const bad of ['javascript:alert(1)', 'https://claude.ai/cb?state=xyz', 'https://claude.ai/cb?code=other']) {
    stub(json({ data: { connectionId: conn, redirectTo: bad }, meta }));
    expect((await fails(assistantsApi.approve(scope, { request, schoolIds: [school], allowTasks: false }, key, signal(), () => true))).kind).toBe('UNKNOWN');
  }
});

it('maps only exact refusals, reports a session end, and keeps the same key only when the outcome is unknown', async () => {
  expect(assistantErrorFor(403, { code: 'ASSISTANT_OWNER_REQUIRED' }).kind).toBe('DENIED');
  expect(assistantErrorFor(409, { code: 'VERSION_CONFLICT' }).kind).toBe('CHANGED');
  expect(assistantErrorFor(409, { code: 'ALREADY_DISCONNECTED' }).kind).toBe('CHANGED');
  expect(assistantErrorFor(409, { code: 'START_AGAIN' }).kind).toBe('START_AGAIN');
  expect(assistantErrorFor(409, { code: 'CONNECTION_LIMIT' }).kind).toBe('LIMIT');
  expect(assistantErrorFor(404, { code: 'CLIENT_UNKNOWN' }).kind).toBe('CLIENT');
  expect(assistantErrorFor(503, { code: 'ASSISTANTS_NOT_ENABLED' }).kind).toBe('NOT_ENABLED');
  expect(assistantErrorFor(503, { code: 'ASSISTANTS_UNAVAILABLE' }).kind).toBe('UNKNOWN');
  expect(assistantErrorFor(409, { code: 'ASSISTANT_BUSY' }).kind).toBe('UNKNOWN');
  expect(keepForRetry(new AssistantError('UNKNOWN'))).toBe(true);
  expect(keepForRetry(new AssistantError('RATE'))).toBe(true);
  expect(keepForRetry(new AssistantError('CHANGED'))).toBe(false);
  const ended = vi.fn(); window.addEventListener('hon:session-invalidated', ended);
  stub(new Response('{}', { status: 401, headers: { 'Content-Type': 'application/json' } }));
  expect((await fails(assistantsApi.read(scope, signal(), () => true))).kind).toBe('SESSION');
});

it('cancel goes back to the checked return address with access_denied, state and issuer; never to a script or plain-http address', () => {
  const back = new URL(cancelRedirect('https://claude.ai/api/mcp/auth_callback?x=1', 'xyz', 'https://hon.example')!);
  expect(back.origin + back.pathname).toBe('https://claude.ai/api/mcp/auth_callback');
  expect(Object.fromEntries(back.searchParams)).toEqual({ x: '1', error: 'access_denied', state: 'xyz', iss: 'https://hon.example' });
  expect(cancelRedirect('http://localhost:6274/cb', null, 'https://hon.example')).toContain('error=access_denied');
  for (const bad of ['javascript:alert(1)', 'http://evil.example/cb', 'not a url']) expect(cancelRedirect(bad, 'x', 'https://hon.example')).toBeNull();
});

const props = (over: Partial<AssistantSettingsViewProps> = {}): AssistantSettingsViewProps => ({ language: 'en', waiting: false, concealed: false, hasSchool: true,
  read: { state: 'READY', read: page() as never }, outcome: null, locked: false, canRetry: false, secret: null, copied: null, confirming: null, editing: null, ...over });

it('settings page: connector address, secret form, connections with recent activity; a confirm step before disconnect; plain states', () => {
  const html = renderToStaticMarkup(<AssistantSettingsView {...props()} />);
  expect(html).toContain('value="https://hon.example/mcp"');
  expect(html).toContain('data-assistant-action="copy-connector"');
  expect(html).toContain('data-assistant-action="create-secret"');
  expect(html).toContain(`data-assistant-location="new:${second}"`);
  expect(html).toContain('12 of 2,000 requests today');
  expect(html).toContain('School overview · Synthetic North · Allowed');
  expect(html).toContain('Over the limit (minute)');
  expect(html).toContain('data-assistant-action="disconnect"');
  expect(html).toContain('data-assistant-action="edit-locations"');
  const confirm = renderToStaticMarkup(<AssistantSettingsView {...props({ confirming: conn })} />);
  expect(confirm).toContain('data-assistant-action="confirm-disconnect"');
  expect(confirm).not.toContain('data-assistant-action="disconnect"');
  const editing = renderToStaticMarkup(<AssistantSettingsView {...props({ editing: conn })} />);
  expect(editing).toContain(`data-assistant-location="${conn}:${second}"`);
  const shown = renderToStaticMarkup(<AssistantSettingsView {...props({ secret: { connectionId: conn, replayed: false, secretShown: true, secretUrl: `https://hon.example/mcp/s/${secret}` }, copied: 'SECRET' })} />);
  expect(shown).toContain(`value="https://hon.example/mcp/s/${secret}"`);
  expect(shown).toContain('HON shows it only once');
  expect(shown).toContain('>Copied<');
  expect(shown).not.toContain('data-assistant-action="create-secret"');
  const replay = renderToStaticMarkup(<AssistantSettingsView {...props({ secret: { connectionId: conn, replayed: true, secretShown: false, secretUrl: null } })} />);
  expect(replay).toContain('already shown once');
  const off = renderToStaticMarkup(<AssistantSettingsView {...props({ read: { state: 'READY', read: page({ enabled: false, connectorUrl: null, connections: [] }) as never } })} />);
  expect(off).toContain('Coming soon');
  expect(off).not.toContain('data-assistant-action="create-secret"');
  expect(off).toContain('No assistant is connected yet.');
  const gone = renderToStaticMarkup(<AssistantSettingsView {...props({ read: { state: 'READY', read: page({ connections: [connection({ status: 'DISCONNECTED', disconnectedAt: '2026-12-08T12:00:00Z', disconnectReason: 'REFRESH_REUSED' })] }) as never } })} />);
  expect(gone).toContain('Disconnected (1)');
  expect(gone).toContain('because an old sign-in was reused');
  expect(gone).not.toContain('data-assistant-action="disconnect"');
  expect(renderToStaticMarkup(<AssistantSettingsView {...props({ read: { state: 'DENIED' } })} />)).toContain('Only a school owner');
  expect(renderToStaticMarkup(<AssistantSettingsView {...props({ concealed: true })} />)).not.toContain('hon.example');
  expect(renderToStaticMarkup(<AssistantSettingsView {...props({ outcome: { kind: 'UNKNOWN' }, canRetry: true })} />)).toContain('Try again');
  expect(renderToStaticMarkup(<AssistantSettingsView {...props({ locked: true })} />)).toMatch(/disabled=""[^>]*data-assistant-action="disconnect"/);
  const single = renderToStaticMarkup(<AssistantSettingsView {...props({ read: { state: 'READY', read: page({ ownerLocations: [{ schoolId: school, name: 'Synthetic North' }] }) as never } })} />);
  expect(single).not.toContain('data-assistant-location="new:');
  expect(single).not.toContain('data-assistant-action="edit-locations"');
  for (const language of ['ko', 'es']) expect(renderToStaticMarkup(<AssistantSettingsView {...props({ language })} />)).toContain(ASSISTANT_COPY[language as 'ko'].listTitle);
});

const consentProps = (over: Partial<AssistantConsentViewProps> = {}): AssistantConsentViewProps => ({ language: 'en', waiting: false, step: null, canRetry: false, pickOne: false,
  read: { state: 'READY', consent: { client: { name: 'Claude', uri: 'https://claude.ai', registration: 'DCR', redirectHost: 'claude.ai' }, sessionSchoolId: school,
    locations: [{ schoolId: school, name: 'Synthetic North' }, { schoolId: second, name: 'Synthetic South' }], issuer: 'https://hon.example' } }, ...over });

it('consent page: who asks and where it returns, the owner\'s locations with this school ticked, read-only, Allow and Cancel', () => {
  const html = renderToStaticMarkup(<AssistantConsentView {...consentProps()} />);
  expect(html).toContain('Claude wants to read your school data in HON.');
  expect(html).toContain('HON sends you back to claude.ai');
  expect(html).toContain('what the assistant told HON');
  expect(html).toMatch(new RegExp(`checked="" value="${school}"`));
  expect(html).not.toMatch(new RegExp(`checked="" value="${second}"`));
  expect(html).toContain('Read-only');
  expect(html).toContain('data-consent-action="allow"');
  expect(html).toContain('data-consent-action="cancel"');
  const one = renderToStaticMarkup(<AssistantConsentView {...consentProps({ read: { state: 'READY', consent: { client: { name: 'Claude', uri: null, registration: 'CIMD', redirectHost: 'claude.ai' },
    sessionSchoolId: school, locations: [{ schoolId: school, name: 'Synthetic North' }], issuer: 'https://hon.example' } } })} />);
  expect(one).toContain('data-testid="consent-single"');
  expect(one).not.toContain('name="schoolId"');
  expect(renderToStaticMarkup(<AssistantConsentView {...consentProps({ read: { state: 'MISSING' } })} />)).toContain('Start again from your assistant');
  expect(renderToStaticMarkup(<AssistantConsentView {...consentProps({ read: { state: 'REFUSED', kind: 'DENIED' } })} />)).toContain('Only a school owner');
  expect(renderToStaticMarkup(<AssistantConsentView {...consentProps({ read: { state: 'REFUSED', kind: 'CLIENT' } })} />)).toContain('does not accept this assistant');
  expect(renderToStaticMarkup(<AssistantConsentView {...consentProps({ pickOne: true })} />)).toContain('Tick at least one location');
  expect(renderToStaticMarkup(<AssistantConsentView {...consentProps({ step: 'SENDING' })} />)).toMatch(/disabled=""[^>]*data-consent-action="allow"/);
  expect(renderToStaticMarkup(<AssistantConsentView {...consentProps({ step: { kind: 'START_AGAIN' } })} />)).toContain('already used or expired');
  expect(renderToStaticMarkup(<AssistantConsentView {...consentProps({ step: { kind: 'UNKNOWN' }, canRetry: true })} />)).toContain('Try again');
});

it('authorize query: only the OAuth names HON reads, each once, PKCE S256 with a code response; the cookie copy is checked again', () => {
  expect(assistantAuthorizeQuery(new URLSearchParams({ ...query, extra: 'ignored' }))).toEqual(query);
  for (const bad of [`${new URLSearchParams(query)}&state=again`, new URLSearchParams({ ...query, code_challenge_method: 'plain' }).toString(),
    new URLSearchParams({ ...query, response_type: 'token' }).toString(), new URLSearchParams({ ...query, code_challenge: 'short' }).toString(),
    new URLSearchParams({ ...query, client_id: '' }).toString()]) expect(assistantAuthorizeQuery(new URLSearchParams(bad))).toBeNull();
  expect(decodeAssistantAuthorize(encodeAssistantAuthorize(query))).toEqual(query);
  for (const bad of [undefined, '', 'not base64!', Buffer.from('[]').toString('base64url'), Buffer.from(JSON.stringify({ ...query, code_challenge_method: 'plain' })).toString('base64url')]) {
    expect(decodeAssistantAuthorize(bad)).toBeNull();
  }
});

const authEnv = { NODE_ENV: 'production', HON_AUTH_MODE: 'OIDC', HON_SESSION_JWT_SECRET: 'TEST_ONLY_HON_KEY_123456789012345678901234', HON_SESSION_AUDIENCE: 'hon-web-test',
  HON_PUBLIC_ORIGIN: 'https://hon.example', HON_OIDC_ISSUER: 'https://provider.example/issuer', HON_OIDC_AUTHORIZATION_ENDPOINT: 'https://provider.example/authorize',
  HON_OIDC_TOKEN_ENDPOINT: 'https://provider.example/token', HON_OIDC_JWKS_URI: 'https://provider.example/jwks', HON_OIDC_CLIENT_ID: 'hon-web-client',
  HON_OIDC_SCOPES: 'openid profile email', HON_OIDC_REDIRECT_URI: 'https://hon.example/auth/callback', HON_OIDC_TOKEN_ENDPOINT_AUTH_METHOD: 'none' };
const at = (path: string, cookie?: string, method = 'GET') => new NextRequest(`https://hon.example${path}`, { method, headers: { host: 'hon.example', ...(cookie ? { cookie } : {}) } });

it('/oauth/authorize: a bad request is answered here and never sent back; a good one is kept for the consent page, through sign-in if needed', async () => {
  for (const key of Object.keys(process.env)) if (/^(MANUS_|HON_AUTH_|HON_SESSION_|HON_OIDC_|HON_PUBLIC_ORIGIN$)/.test(key)) delete process.env[key];
  Object.assign(process.env, authEnv);
  const bad = await authorize(at(`/oauth/authorize?${new URLSearchParams({ ...query, code_challenge_method: 'plain' })}`));
  expect(bad.status).toBe(400);
  expect(bad.headers.get('location')).toBeNull();
  expect(bad.cookies.get(ASSISTANT_AUTHORIZE_COOKIE)).toBeUndefined();

  const out = await authorize(at(`/oauth/authorize?${new URLSearchParams(query)}`));
  expect(out.status).toBe(303);
  expect(out.headers.get('location')).toBe('/auth/login?for=assistant');
  expect(decodeAssistantAuthorize(out.cookies.get(ASSISTANT_AUTHORIZE_COOKIE)?.value)).toEqual(query);
  const header = out.headers.get('set-cookie')!;
  expect(header).toMatch(new RegExp(`Path=${ASSISTANT_CONSENT_PATH.replace(/\//g, '\\/')}`));
  expect(header).toMatch(/HttpOnly/);
  expect(header).toMatch(/Secure/);
  expect(header).toMatch(/SameSite=lax/i);
  expect(header).toMatch(/Max-Age=600/);

  const token = issueSession({ externalSubject: 'owner-a', displayName: 'Owner', email: 'owner@example.invalid' }, sessionConfig());
  const signedIn = await authorize(at(`/oauth/authorize?${new URLSearchParams(query)}`, `${HON_SESSION_COOKIE}=${token}`));
  expect(signedIn.headers.get('location')).toBe(ASSISTANT_CONSENT_PATH);

  const cleared = await authorizeDelete(at('/oauth/authorize', undefined, 'DELETE'));
  expect(cleared.status).toBe(204);
  expect(cleared.cookies.get(ASSISTANT_AUTHORIZE_COOKIE)?.value).toBe('');
});

it('the pages are in the school shell under Settings and in the route manifest, and keep nothing on the device', () => {
  expect(schoolShellActiveRoute('/staff/settings/ai-assistants')).toBeTruthy();
  expect(JSON.stringify(SCHOOL_SHELL_NAV)).toContain('/staff/settings/ai-assistants');
  const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8'));
  for (const path of ['/staff/settings/ai-assistants', '/staff/settings/ai-assistants/connect']) expect(manifest.routes.filter((r: { path: string }) => r.path === path)).toHaveLength(1);
  for (const file of ['view.tsx', 'school-assistants.tsx', 'consent.tsx', 'http.ts']) {
    expect(readFileSync(`src/components/school-assistants/${file}`, 'utf8')).not.toMatch(/localStorage|sessionStorage|indexedDB/);
  }
  // Reached from Settings, the Organization CRM (a group owner sees every location there) and the last step of setup.
  for (const file of ['src/components/school-settings/summary.tsx', 'src/components/organization-crm/organization-crm.tsx', 'src/components/school-onboarding/view.tsx']) {
    expect(readFileSync(file, 'utf8')).toContain('"/staff/settings/ai-assistants"');
  }
  // /oauth/authorize is served by the web app; the API endpoints are rewritten to the private API.
  const config = readFileSync('next.config.ts', 'utf8');
  expect(config).not.toMatch(/source:\s*'\/oauth\/authorize',\s*destination/);
  for (const path of ['/mcp', '/oauth/register', '/oauth/token']) expect(config).toContain(`'${path}'`);
});

// 0769: the owner chooses whether the assistant may manage tasks (off unless ticked), the consent page warns against links
// someone else sent, the secret-address form prefers sign-in, and the consent page cannot be framed.
it('0769 consent and secret form: task choice off by default, phishing warning, frame headers', async () => {
  const html = renderToStaticMarkup(<AssistantConsentView {...consentProps()} />);
  expect(html).toContain('data-testid="consent-phishing"');
  expect(html).toContain('If someone sent you this link, press Cancel.');
  const box = /<input type="checkbox"[^>]*data-consent-tasks=""[^>]*\/>/.exec(html)?.[0] ?? '';
  expect(box).toContain('name="allowTasks"'); expect(box).toContain('value="yes"'); expect(box).not.toContain('checked');
  expect(html).toContain('Read-only unless you tick the box below.');
  for (const language of ['ko', 'es']) expect(renderToStaticMarkup(<AssistantConsentView {...consentProps({ language })} />)).toContain('data-consent-tasks');
  const settings = renderToStaticMarkup(<AssistantSettingsView {...props()} />);
  expect(settings).toContain('data-testid="assistant-secret-prefer"');
  const secretBox = /<input type="checkbox"[^>]*data-assistant-tasks=""[^>]*\/>/.exec(settings)?.[0] ?? '';
  expect(secretBox).toContain('name="allowTasks"'); expect(secretBox).not.toContain('checked');
  const { ASSISTANT_CONSENT_FRAME_HEADERS, nextConfig } = await import('../next.config');
  expect(ASSISTANT_CONSENT_FRAME_HEADERS).toEqual([{ key: 'Content-Security-Policy', value: "frame-ancestors 'none'" }, { key: 'X-Frame-Options', value: 'DENY' }]);
  const { EMBED_FRAME_HEADERS, SAME_ORIGIN_FRAME_HEADERS, NOT_EMBED_SOURCE } = await import('../next.config');
  // Backlog #4: the consent rules come last, so they win over the general same-origin rule on those two paths.
  expect(await nextConfig.headers!()).toEqual([
    { source: NOT_EMBED_SOURCE, headers: SAME_ORIGIN_FRAME_HEADERS },
    { source: '/embed/:path*', headers: EMBED_FRAME_HEADERS },
    { source: '/calendars/:path*', headers: EMBED_FRAME_HEADERS },
    { source: '/staff/settings/ai-assistants/connect', headers: ASSISTANT_CONSENT_FRAME_HEADERS },
    { source: '/oauth/authorize', headers: ASSISTANT_CONSENT_FRAME_HEADERS }]);
});

it('the task box uses the exact words the Privacy Policy quotes', () => {
  expect(ASSISTANT_COPY.en.tasksChoice.startsWith('Let it create and assign tasks.')).toBe(true);
});
