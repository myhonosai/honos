const { test } = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { CanvaVault, HttpCanvaAdapter, CanvaProviderError, canvaAppFromEnvironment, canvaSetupProblems, canvaAuthorizeUrl, canvaChallenge, canvaStateHash, CANVA_API } = require('../dist/creative-studio/canva/canva-adapter.js');
const { canvaSendTransport, canvaTitle, CanvaSendGuard } = require('../dist/creative-studio/canva/canva.controller.js');
const { CanvaService } = require('../dist/creative-studio/canva/canva.service.js');
const { CANVA_COMMANDS, CANVA_LIMITS, verifyCanvaStatus, verifyCanvaLink, verifyCanvaExport, verifyCanvaConnectStart, validateCanvaFinish, canvaEditUrlOk, canvaDownloadUrlOk } = require('@hon/contracts');

const id = '11111111-1111-4111-8111-111111111111', other = '22222222-2222-4222-8222-222222222222';
const key = () => randomBytes(32);
const pair = { accessToken: 'access-token-value', refreshToken: 'refresh-token-value', accessExpiresAt: '2030-01-01T00:00:00.000Z' };
const env = (patch = {}) => ({ HON_CANVA_APPROVED: 'true', HON_CANVA_CLIENT_ID: 'OC-unitOnlyClient', HON_CANVA_CLIENT_SECRET: 'unit-only-not-a-secret-value',
  HON_CANVA_VAULT_KEY: randomBytes(32).toString('base64'), HON_CANVA_VAULT_KEY_ID: 'canva-1', HON_PUBLIC_ORIGIN: 'https://app.example.test', ...patch });
// Change one fully significant character of the tag. Overwriting the last two with a fixed 'AA' sometimes left the
// bytes unchanged (the tag already ended that way, or the last character's spare bits hide the edit): about 1 run in 275.
const tamperTag = (sealed) => sealed.slice(0, -2) + (sealed.at(-2) === 'A' ? 'B' : 'A') + sealed.at(-1);
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });

test('the vault seals a token pair to one connection and one Canva user, and never opens it anywhere else', () => {
  const k = key(), vault = new CanvaVault(k, 'canva-1'), binding = { connectionId: id, canvaUserId: 'UAuser1' };
  const sealed = vault.seal(binding, pair);
  assert.match(sealed, /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/); assert(!sealed.includes('access-token'));
  assert.deepEqual(vault.open(binding, 'canva-1', sealed), pair);
  assert.notEqual(vault.seal(binding, pair), sealed, 'a fresh IV each time');
  for (const [b, kid, s] of [[{ ...binding, connectionId: other }, 'canva-1', sealed], [{ ...binding, canvaUserId: 'UAuser2' }, 'canva-1', sealed], [binding, 'canva-2', sealed],
    [binding, 'canva-1', tamperTag(sealed)], [binding, 'canva-1', 'v2' + sealed.slice(2)]]) assert.throws(() => vault.open(b, kid, s), /CANVA_VAULT_REFUSED/);
  assert.throws(() => new CanvaVault(k, 'canva-1').open(binding, 'canva-1', new CanvaVault(key(), 'canva-1').seal(binding, pair)), /CANVA_VAULT_REFUSED/);
  for (const bad of [{ ...pair, accessToken: 'has space' }, { ...pair, accessExpiresAt: '2030-01-01' }, { ...pair, extra: 1 }]) assert.throws(() => vault.seal(binding, bad), /CANVA_VAULT_REFUSED/);
  assert.throws(() => new CanvaVault(randomBytes(16), 'canva-1')); assert.throws(() => new CanvaVault(k, 'Bad Id'));
});

test('the PKCE verifier is derived from the state (never stored), and the sign-in link asks only for the four scopes', () => {
  const vault = new CanvaVault(key(), 'canva-1'), state = randomBytes(32).toString('base64url');
  const verifier = vault.verifier(state);
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/); assert.equal(vault.verifier(state), verifier); assert.notEqual(vault.verifier(state + 'x'), verifier);
  assert.match(canvaStateHash(state), /^[0-9a-f]{64}$/);
  const url = new URL(canvaAuthorizeUrl({ clientId: 'OC-unitOnlyClient', redirectUri: 'https://app.example.test/canva-callback', state, challenge: canvaChallenge(verifier) }));
  assert.equal(url.origin + url.pathname, 'https://www.canva.com/api/oauth/authorize');
  assert.deepEqual(Object.fromEntries(url.searchParams), { response_type: 'code', client_id: 'OC-unitOnlyClient', redirect_uri: 'https://app.example.test/canva-callback',
    scope: 'design:content:read design:content:write design:meta:read profile:read', state, code_challenge: canvaChallenge(verifier), code_challenge_method: 's256' });
  assert.doesNotThrow(() => verifyCanvaConnectStart({ authorizeUrl: url.toString(), expiresAt: '2030-01-01T00:00:00.000Z' }));
});

test('Canva is offered only with the approval switch, a full Canva app, a vault key and the public origin', () => {
  const app = canvaAppFromEnvironment(env(), async () => { throw new Error('no network'); });
  assert(app); assert.equal(app.redirectUri, 'https://app.example.test/canva-callback'); assert.equal(app.vault.keyId, 'canva-1');
  for (const patch of [{ HON_CANVA_APPROVED: undefined }, { HON_CANVA_APPROVED: 'TRUE' }, { HON_CANVA_CLIENT_ID: '' }, { HON_CANVA_CLIENT_SECRET: 'short' },
    { HON_CANVA_VAULT_KEY: 'not-base64' }, { HON_CANVA_VAULT_KEY: randomBytes(16).toString('base64') }, { HON_CANVA_VAULT_KEY_ID: '' }, { HON_PUBLIC_ORIGIN: undefined }]) {
    assert.equal(canvaAppFromEnvironment(env(patch)), null, JSON.stringify(Object.keys(patch)));
  }
  assert.equal(new CanvaService({}, null).available(), false);
});

test('a Canva setting the server cannot use is named in the log (never its value), and URL-safe or unpadded vault keys work', () => {
  const raw = randomBytes(32);
  for (const k of [raw.toString('base64url'), raw.toString('base64').replace(/=$/, ''), ` ${raw.toString('base64')} `]) {
    const app = canvaAppFromEnvironment(env({ HON_CANVA_VAULT_KEY: k }), async () => { throw new Error('no network'); });
    assert(app, k.length + ' chars');
  }
  assert.deepEqual(canvaSetupProblems(env()), []);
  assert.deepEqual(canvaSetupProblems(env({ HON_CANVA_APPROVED: 'false' })), ['HON_CANVA_APPROVED']);
  const secretKey = randomBytes(16).toString('base64');
  assert.deepEqual(canvaSetupProblems(env({ HON_CANVA_VAULT_KEY: secretKey, HON_CANVA_VAULT_KEY_ID: '' })), ['HON_CANVA_VAULT_KEY', 'HON_CANVA_VAULT_KEY_ID']);
  const lines = [];
  assert.equal(canvaAppFromEnvironment(env({ HON_CANVA_VAULT_KEY: secretKey, HON_PUBLIC_ORIGIN: undefined }), undefined, l => lines.push(l)), null);
  assert.deepEqual(lines, ['Canva is off: these settings are missing or not in the expected shape: HON_PUBLIC_ORIGIN, HON_CANVA_VAULT_KEY']);
  assert(!lines[0].includes(secretKey));
  const off = [];
  assert.equal(canvaAppFromEnvironment(env({ HON_CANVA_APPROVED: undefined }), undefined, l => off.push(l)), null);
  assert.deepEqual(off, []);
  const on = [];
  assert(canvaAppFromEnvironment(env(), async () => { throw new Error('no network'); }, l => on.push(l)));
  assert.deepEqual(on, ['Canva is on.']);
});

test('the HTTP adapter exchanges and refreshes with Basic auth and reads closed answers', async () => {
  const sent = [];
  const adapter = new HttpCanvaAdapter('OC-unitOnlyClient', 'unit-only-not-a-secret-value', async (url, o) => {
    sent.push({ url, o });
    assert.equal(o.redirect, 'error');
    if (url.endsWith('/oauth/token')) return json({ access_token: 'acc-1', refresh_token: 'ref-1', expires_in: 14400, scope: 'profile:read design:meta:read', token_type: 'Bearer' });
    if (url.endsWith('/users/me')) return json({ team_user: { user_id: 'UAuser1', team_id: 'BAteam1' } });
    if (url.endsWith('/users/me/profile')) return json({ profile: { display_name: ' Synthetic\u0007 Owner ' } });
    throw new Error('unexpected ' + url);
  }, async () => {}, () => Date.parse('2030-01-01T00:00:00.000Z'));
  const t = await adapter.exchange('code-1', 'v'.repeat(43), 'https://app.example.test/canva-callback');
  assert.deepEqual(t, { accessToken: 'acc-1', refreshToken: 'ref-1', accessExpiresAt: '2030-01-01T03:59:30.000Z', scopes: 'design:meta:read profile:read' });
  assert.equal(sent[0].url, `${CANVA_API}/oauth/token`);
  assert.equal(sent[0].o.headers.Authorization, 'Basic ' + Buffer.from('OC-unitOnlyClient:unit-only-not-a-secret-value').toString('base64'));
  assert.deepEqual(Object.fromEntries(new URLSearchParams(sent[0].o.body)), { grant_type: 'authorization_code', code: 'code-1', code_verifier: 'v'.repeat(43), redirect_uri: 'https://app.example.test/canva-callback' });
  await adapter.refresh('ref-0');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(sent[1].o.body)), { grant_type: 'refresh_token', refresh_token: 'ref-0' });
  assert.deepEqual(await adapter.me('acc-1'), { userId: 'UAuser1', teamId: 'BAteam1', displayName: 'Synthetic  Owner' });
  assert.equal(sent[2].o.headers.Authorization, 'Bearer acc-1');
});

test('the HTTP adapter maps Canva refusals and refuses unexpected answers', async () => {
  const one = (response) => new HttpCanvaAdapter('OC-unitOnlyClient', 'unit-only-not-a-secret-value', async () => response(), async () => {});
  const failure = (f) => (e) => e instanceof CanvaProviderError && e.failure === f;
  await assert.rejects(one(() => json({ error: 'invalid_grant' }, 400)).refresh('r'), failure('TOKEN_REVOKED'));
  await assert.rejects(one(() => json({}, 401)).me('a'), failure('TOKEN_REVOKED'));
  await assert.rejects(one(() => json({}, 429)).me('a'), failure('RATE_LIMITED'));
  await assert.rejects(one(() => json({}, 503)).me('a'), failure('UNAVAILABLE'));
  await assert.rejects(one(() => json({}, 403)).me('a'), failure('REFUSED'));
  await assert.rejects(one(() => { throw new TypeError('down'); }).me('a'), failure('UNAVAILABLE'));
  for (const answer of [{ access_token: 'a', refresh_token: 'r', expires_in: 10 }, { access_token: 'a b', refresh_token: 'r', expires_in: 3600 }, { refresh_token: 'r', expires_in: 3600 }, []]) {
    await assert.rejects(one(() => json(answer)).exchange('c', 'v', 'https://x.test/canva-callback'), failure('INVALID_RESPONSE'));
  }
  await assert.rejects(one(() => json({ team_user: { user_id: 'bad id' } })).me('a'), failure('INVALID_RESPONSE'));
  await assert.rejects(one(() => new Response('not json', { status: 200 })).me('a'), failure('INVALID_RESPONSE'));
});

test('import sends the file with its metadata header and waits for the job; export returns the download links', async () => {
  const sent = []; let polls = 0;
  const adapter = new HttpCanvaAdapter('OC-unitOnlyClient', 'unit-only-not-a-secret-value', async (url, o) => {
    sent.push({ url, o });
    if (url === `${CANVA_API}/imports`) return json({ job: { id: 'job1', status: 'in_progress' } });
    if (url === `${CANVA_API}/imports/job1`) return json(++polls < 2 ? { job: { id: 'job1', status: 'in_progress' } }
      : { job: { id: 'job1', status: 'success', result: { designs: [{ id: 'DAF123', title: 'x', urls: { edit_url: 'https://www.canva.com/design/DAF123/edit', view_url: 'https://www.canva.com/design/DAF123/view' } }] } } });
    if (url === `${CANVA_API}/exports`) return json({ job: { id: 'exp1', status: 'in_progress' } });
    if (url === `${CANVA_API}/exports/exp1`) return json({ job: { id: 'exp1', status: 'success', urls: ['https://export-download.canva.com/a/1.pdf'] } });
    throw new Error('unexpected ' + url);
  }, async () => {});
  const file = Buffer.from('%PDF-1.7 synthetic');
  assert.deepEqual(await adapter.importDesign('acc', file, 'application/pdf', 'Summer Camp Flyer'), { canvaDesignId: 'DAF123', editUrl: 'https://www.canva.com/design/DAF123/edit' });
  assert.equal(sent[0].o.method, 'POST'); assert.equal(sent[0].o.headers['Content-Type'], 'application/octet-stream');
  assert.deepEqual(JSON.parse(sent[0].o.headers['Import-Metadata']), { title_base64: Buffer.from('Summer Camp Flyer').toString('base64'), mime_type: 'application/pdf' });
  assert.deepEqual(Buffer.from(sent[0].o.body), file);
  assert.deepEqual(await adapter.exportDesign('acc', 'DAF123', 'pdf'), ['https://export-download.canva.com/a/1.pdf']);
  assert.deepEqual(JSON.parse(sent.at(-2).o.body), { design_id: 'DAF123', format: { type: 'pdf' } });
  const failing = (job) => new HttpCanvaAdapter('c', 's', async () => json({ job }), async () => {});
  await assert.rejects(failing({ id: 'j', status: 'failed', error: { code: 'invalid_file' } }).importDesign('a', file, 'application/pdf', 't'), e => e.failure === 'IMPORT_FAILED');
  await assert.rejects(failing({ id: 'j', status: 'success', result: { designs: [{ id: 'D1', urls: { edit_url: 'https://evil.example/edit' } }] } }).importDesign('a', file, 'application/pdf', 't'), e => e.failure === 'INVALID_RESPONSE');
  await assert.rejects(failing({ id: 'j', status: 'success', urls: ['http://insecure.example/x'] }).exportDesign('a', 'D1', 'pdf'), e => e.failure === 'INVALID_RESPONSE');
  await assert.rejects(failing({ id: 'j', status: 'in_progress' }).exportDesign('a', 'D1', 'pdf'), e => e.failure === 'TIMED_OUT');
  await assert.rejects(adapter.importDesign('a', Buffer.alloc(CANVA_LIMITS.fileBytes + 1), 'application/pdf', 't'), e => e.failure === 'REFUSED');
});

test('the send transport takes only a PDF or PowerPoint of at most 20 MB from HON itself', async () => {
  const transport = canvaSendTransport({ HON_PUBLIC_ORIGIN: 'https://app.example.test' });
  const path = `/v1/organizations/${id}/schools/${other}/creative-studio/canva/designs/${id}/send`;
  const run = (patch = {}, headers = {}) => new Promise(resolve => {
    const res = { headers: {}, statusCode: 0, setHeader(k, v) { this.headers[k] = v; }, on() {}, status(s) { this.statusCode = s; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); } };
    const req = { method: 'POST', path, originalUrl: path, headers: { 'content-type': 'application/pdf', 'content-length': '10', origin: 'https://app.example.test',
      'x-hon-human-command': CANVA_COMMANDS.send, cookie: 'a=b', ...headers }, ...patch };
    transport(req, res, () => resolve({ status: 'next' }));
  });
  assert.equal((await run({ path: '/v1/other' })).status, 'next');
  assert.equal((await run({ method: 'GET' })).status, 400);
  assert.equal((await run({ originalUrl: path + '?x=1' })).status, 400);
  assert.equal((await run({}, { 'content-type': 'application/json' })).status, 400);
  assert.equal((await run({}, { 'content-encoding': 'gzip' })).status, 400);
  assert.equal((await run({}, { 'content-length': String(CANVA_LIMITS.fileBytes + 1) })).status, 413);
  assert.equal((await run({}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await run({}, { 'x-hon-human-command': 'design-draft' })).status, 403);
  assert.equal((await run({}, { cookie: undefined })).status, 403);
  const guard = new CanvaSendGuard(); const prior = process.env.HON_PUBLIC_ORIGIN; process.env.HON_PUBLIC_ORIGIN = 'https://app.example.test';
  try {
    const ctx = (headers) => ({ switchToHttp: () => ({ getRequest: () => ({ method: 'POST', headers: { origin: 'https://app.example.test', 'x-hon-human-command': CANVA_COMMANDS.send, cookie: 'a=b', 'content-type': 'application/pdf', ...headers } }) }) });
    assert.equal(guard.canActivate(ctx({})), true);
    assert.equal(guard.canActivate(ctx({ 'content-type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation' })), true);
    for (const h of [{ 'x-hon-source': 'AI' }, { 'sec-fetch-site': 'cross-site' }, { 'content-type': 'image/png' }, { origin: 'https://evil.example' }]) assert.throws(() => guard.canActivate(ctx(h)));
  } finally { if (prior === undefined) delete process.env.HON_PUBLIC_ORIGIN; else process.env.HON_PUBLIC_ORIGIN = prior; }
});

test('the Canva title is plain text of at most 50 characters', () => {
  assert.equal(canvaTitle(encodeURIComponent('Summer Camp 🥋 Flyer')), 'Summer Camp 🥋 Flyer');
  assert.equal(canvaTitle(undefined), 'HON design'); assert.equal(canvaTitle('%E0%A4%A'), 'HON design'); assert.equal(canvaTitle(encodeURIComponent('\u0000 \n ')), 'HON design');
  assert.equal([...canvaTitle(encodeURIComponent('x'.repeat(80)))].length, 50);
});

test('the Canva contracts are closed', () => {
  const link = { linkId: id, canvaDesignId: 'DAF123', editUrl: 'https://www.canva.com/design/DAF123/edit', designVersion: 3, sentAt: '2030-01-01T00:00:00.000Z', lastExportAt: null };
  assert.deepEqual(verifyCanvaLink(link), link);
  for (const bad of [{ ...link, editUrl: 'https://canva.com.evil.example/x/edit/123456' }, { ...link, editUrl: 'http://www.canva.com/design/DAF123/edit' }, { ...link, designVersion: 0 }, { ...link, extra: 1 }]) assert.throws(() => verifyCanvaLink(bad));
  const connection = { connectionId: id, status: 'CONNECTED', displayName: 'Synthetic', connectedAt: '2030-01-01T00:00:00.000Z' };
  assert.deepEqual(verifyCanvaStatus({ available: false, connection, links: [link] }).connection, connection);
  assert.throws(() => verifyCanvaStatus({ available: true, connection: { ...connection, status: 'DISCONNECTED' }, links: [] }));
  assert.throws(() => verifyCanvaStatus({ available: true, connection: null, links: Array(6).fill(link) }));
  assert.deepEqual(verifyCanvaExport({ linkId: id, format: 'png', urls: ['https://export-download.canva.com/x/1.png'] }).urls.length, 1);
  for (const urls of [[], ['https://user:pw@x.test/a'], ['https://x.test:8443/a'], ['javascript:alert(1)']]) assert.throws(() => verifyCanvaExport({ linkId: id, format: 'pdf', urls }));
  assert.deepEqual(validateCanvaFinish({ code: 'abc.DEF-123', state: 'a'.repeat(43) }), { code: 'abc.DEF-123', state: 'a'.repeat(43) });
  for (const bad of [{ code: 'x', state: 'short' }, { code: 'has space', state: 'a'.repeat(43) }, { code: 'x', state: 'a'.repeat(43), extra: 1 }]) assert.throws(() => validateCanvaFinish(bad));
  assert(canvaEditUrlOk('https://www.canva.com/design/DAF123/edit')); assert(!canvaDownloadUrlOk('https://x.test/a b'));
});

test('nothing in the Canva code reads a token from the request or logs one', () => {
  const dir = path.join(__dirname, '../src/creative-studio/canva');
  for (const f of fs.readdirSync(dir)) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert(!/console\.|Logger/.test(src), f); assert(!/accessToken[^\n]*json\(/.test(src), f);
  }
});
