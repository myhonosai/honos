/**
 * Open in Canva (0721, C1a) through the real API service and the restricted runtime role on the marked disposable
 * communication delivery database. Canva is a counted in-process fake: fetch is refused, nothing leaves the machine.
 * Synthetic names only.
 */
import assert from 'node:assert/strict';
import { randomUUID as K, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import pg from 'pg';
import { readFile } from 'node:fs/promises';

const owner = new URL(process.env.DATABASE_URL ?? ''), runtime = new URL(process.env.HON_RUNTIME_DATABASE_URL ?? '');
for (const [u, user] of [[owner, 'hon_comm_delivery_owner'], [runtime, 'hon_comm_delivery_runtime']]) {
  assert.equal(u.protocol, 'postgresql:'); assert.equal(u.hostname, 'localhost'); assert.equal(u.port, '5432'); assert.equal(u.pathname, '/hon_comm_delivery_validation'); assert.equal(u.username, user);
}
for (const key of Object.keys(process.env)) assert(!/^(?:PG[A-Z_]*|STRIPE.*|TWILIO.*|OPENAI.*|OPENROUTER.*|ANTHROPIC.*|SUPABASE.*|AWS.*|HON_CANVA.*|CANVA.*)$/i.test(key), `refusing ${key}`);
let networkCalls = 0;
globalThis.fetch = async () => { networkCalls += 1; throw new Error('EXTERNAL_NETWORK_FORBIDDEN'); };
const require = createRequire(new URL('../../../apps/api/package.json', import.meta.url)); require('reflect-metadata');
const { RuntimeDatabaseService } = require('./dist/foundation/runtime-database.service.js');
const { CanvaService } = require('./dist/creative-studio/canva/canva.service.js');
const { CanvaVault, FakeCanva, canvaStateHash } = require('./dist/creative-studio/canva/canva-adapter.js');
const { CreativeDesignsService } = require('./dist/creative-studio/creative-designs.service.js');

const admin = new pg.Client({ connectionString: owner.toString(), ssl: false }), restricted = new pg.Client({ connectionString: runtime.toString(), ssl: false });
const q = async (sql, args = []) => (await admin.query(sql, args)).rows;
const row = async (sql, args = []) => (await q(sql, args))[0];
let groups = 0; const pass = name => console.log(`PASS CANVA ${++groups} ${name}`);
const settle = p => p.then(value => ({ value }), error => ({ error }));
const code = r => r.error?.getResponse?.().code;

const db = new RuntimeDatabaseService();
const fake = new FakeCanva(), vault = new CanvaVault(randomBytes(32), 'canva-proof');
const app = { clientId: 'OC-proofClient', redirectUri: 'https://app.example.test/canva-callback', vault, adapter: fake };
const canva = new CanvaService(db, app), off = new CanvaService(db, null), designs = new CreativeDesignsService(db);
const ctx = o => { const id = K(); return { organizationId: o.org, schoolId: o.school, principalId: o.principal, externalSubject: o.subject, principalType: 'HUMAN_USER', source: 'HUMAN_UI', requestId: id, correlationId: id, idempotencyKey: '' }; };

async function makeSchool(label) {
  const o = { org: K(), school: K() };
  await q("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'CV synthetic organization','CV synthetic organization')", [o.org]);
  await q("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1::uuid,$2,'Synthetic Dojo',$1::uuid::text,'UTC')", [o.school, o.org]);
  await q("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'COMPLETE','ACTIVE',clock_timestamp()-interval '1 day')", [o.org]);
  return addStaff(o, label, ['creative.design.read', 'creative.design.manage']);
}
async function addStaff(o, label, permissions) {
  const s = { org: o.org, school: o.school, user: K(), principal: K(), role: K(), subject: `cv-${label}-${K()}` };
  await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','CV synthetic staff')", [s.user, s.subject]);
  await q("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'CV synthetic staff')", [s.principal, s.user]);
  await q("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,$3,'CV synthetic staff',false)", [s.role, o.org, 'CV_' + label.toUpperCase() + '_' + K().slice(0, 8).toUpperCase()]);
  await q('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) SELECT $1,$2,unnest($3::text[])', [s.role, o.org, permissions]);
  await q("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 day')", [o.org, o.school, s.principal, s.role]);
  return s;
}
const el = { x: 36, y: 40, w: 300, h: 60, rotation: 0, opacity: 1, locked: false };
const doc = { v: 1, pages: [{ background: '#FFFFFF', elements: [{ id: 'title', kind: 'text', ...el, text: 'Summer camp', font: 'DISPLAY', size: 48, bold: true, italic: false, color: '#C8102E', align: 'center', lineHeight: 1.1 }] }] };
const saveDesign = async (s, name) => (await designs.save({ ...ctx(s), idempotencyKey: K() }, { designId: null, expectedVersion: 0, name, sizeCode: 'FLYER_LETTER', document: doc })).design;
/** Connect s to the fake Canva: the sign-in link, then the callback with the state from that link. */
async function connect(s) {
  const started = await canva.start(ctx(s));
  const state = new URL(started.authorizeUrl).searchParams.get('state');
  return { state, connection: await canva.finish(ctx(s), { code: 'code-' + K(), state }) };
}
const pdf = Buffer.from('%PDF-1.7 synthetic design');

try {
  await admin.connect(); await restricted.connect();
  // 1. ACLs: nine runtime entry points, every helper closed, forced RLS, no table privilege.
  const fns = await q("SELECT p.oid::regprocedure::text sig, has_function_privilege('hon_comm_delivery_runtime',p.oid,'EXECUTE') run FROM pg_proc p WHERE p.pronamespace='hon'::regnamespace AND p.proname ~ 'canva' ORDER BY 1");
  assert.deepEqual(fns.filter(f => f.run).map(f => f.sig), ['hon.begin_canva_export(text,uuid,uuid)', 'hon.claim_canva_connect(text,text)', 'hon.disconnect_canva(text,uuid)',
    'hon.read_canva(text,jsonb)', 'hon.read_canva_credential(text)', 'hon.record_canva_connection(text,jsonb,uuid)', 'hon.record_canva_send(text,jsonb,uuid)',
    'hon.rotate_canva_credential(text,jsonb,uuid)', 'hon.start_canva_connect(text,text)']);
  assert.equal(fns.length, 15);
  for (const t of ['canva_connect_intents', 'canva_connections', 'canva_credentials', 'canva_design_links']) {
    const r = await row("SELECT c.relrowsecurity rls, c.relforcerowsecurity f, has_table_privilege('hon_comm_delivery_runtime',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') any FROM pg_class c WHERE c.oid=('hon.'||$1)::regclass", [t]);
    assert.deepEqual(r, { rls: true, f: true, any: false }, t);
    await assert.rejects(restricted.query(`SELECT 1 FROM hon.${t}`), /permission denied/);
  }
  {
    const verify = await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
    const start = verify.indexOf('-- Open in Canva exact verification'); assert(start >= 0, 'the 011 section exists');
    const section = verify.slice(start, verify.indexOf('-- End Open in Canva exact verification', start)).replaceAll('hon_runtime', runtime.username);
    await admin.query(section);
    for (const [change, why] of [
      [`GRANT EXECUTE ON FUNCTION hon.canva_actor(text) TO ${runtime.username}`, /Unsafe Canva function/],
      [`GRANT SELECT ON hon.canva_credentials TO ${runtime.username}`, /Unsafe Canva table/],
      ['ALTER TABLE hon.canva_credentials NO FORCE ROW LEVEL SECURITY', /Unsafe Canva table/],
      ["CREATE OR REPLACE FUNCTION hon.canva_text_ok(v jsonb,pattern text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$ SELECT true $$", /Unsafe Canva function/],
      ['DROP TRIGGER no_truncate ON hon.canva_design_links', /Canva guard trigger missing/],
      ['DROP TRIGGER canva_credential_check ON hon.canva_credentials', /Canva credential check trigger missing/]]) {
      await admin.query('BEGIN');
      try { await admin.query(change); await assert.rejects(admin.query(section), why, change); } finally { await admin.query('ROLLBACK'); }
    }
  }
  pass('nine runtime entry points, six closed helpers, forced RLS and no table privilege on the four tables; the 011 section passes and catches a leaked grant, lost forced RLS, a changed body and a dropped trigger');

  const a = await makeSchool('owner'), b = await addStaff(a, 'staff', ['creative.design.read', 'creative.design.manage']), reader = await addStaff(a, 'reader', ['creative.design.read']);
  const z = await makeSchool('other');
  const flyer = await saveDesign(a, 'Summer camp flyer'), elsewhere = await saveDesign(z, 'Other school flyer');

  // 2. Switched off: the status says so, every Canva command refuses, nothing is written or called.
  assert.deepEqual(await off.status(ctx(a), null), { available: false, connection: null, links: [] });
  assert.equal(code(await settle(off.start(ctx(a)))), 'CANVA_NOT_AVAILABLE');
  assert.equal(code(await settle(off.send(ctx(a), { designId: flyer.designId, designVersion: 1, type: 'application/pdf', file: pdf, title: 't' }))), 'CANVA_NOT_AVAILABLE');
  assert.equal((await row('SELECT count(*)::int n FROM hon.canva_connect_intents')).n, 0);
  pass('without the approved Canva app nothing is offered, written or called');

  // 3. Connect: a single-use 10-minute attempt holding only the state hash; the tokens are sealed; one live connection.
  const started = await canva.start(ctx(a)), url = new URL(started.authorizeUrl), state = url.searchParams.get('state');
  assert.equal(url.searchParams.get('code_challenge_method'), 's256'); assert.equal(url.searchParams.get('redirect_uri'), app.redirectUri);
  const intent = await row('SELECT * FROM hon.canva_connect_intents WHERE principal_id=$1', [a.principal]);
  assert.equal(intent.state_hash, canvaStateHash(state)); assert.equal(intent.expires_at - intent.created_at, 600000);
  assert.equal(JSON.stringify(intent).includes(state), false, 'the state itself is never stored');
  assert.equal(code(await settle(canva.finish(ctx(b), { code: 'x', state }))), 'CANVA_CONNECT_EXPIRED', 'another person cannot finish it');
  const connected = await canva.finish(ctx(a), { code: 'code-1', state });
  assert.equal(connected.status, 'CONNECTED'); assert.equal(connected.displayName, 'Synthetic Canva User');
  assert.equal(fake.issued.get('verifier'), vault.verifier(state)); assert.equal(fake.issued.get('redirect'), app.redirectUri);
  assert.equal(code(await settle(canva.finish(ctx(a), { code: 'code-1', state }))), 'CANVA_CONNECT_EXPIRED', 'used once');
  const cred = await row('SELECT * FROM hon.canva_credentials WHERE connection_id=$1', [connected.connectionId]);
  assert.equal(cred.generation, 1); assert.equal(cred.key_id, 'canva-proof'); assert(!/fake-(access|refresh)/.test(cred.sealed));
  assert(!(await q("SELECT 1 FROM hon.audit_events WHERE action_code LIKE 'canva.%' AND (coalesce(next_state::text,'') ~ 'fake-|canva\\.com|Synthetic')")).length, 'audit carries ids and statuses only');
  const st = await canva.status(ctx(a), flyer.designId);
  assert.equal(st.available, true); assert.equal(st.connection.connectionId, connected.connectionId); assert.deepEqual(st.links, []);
  assert.equal((await canva.status(ctx(b), null)).connection, null, 'another person sees no connection');
  pass('a single-use attempt by state hash, PKCE verifier from the state, sealed tokens only, one live connection per person');

  // 4. Send and bring back: exactly the saved version of this school's active design; links only for the sender.
  const link = await canva.send(ctx(a), { designId: flyer.designId, designVersion: flyer.version, type: 'application/pdf', file: pdf, title: 'Summer camp flyer' });
  assert.match(link.editUrl, /^https:\/\/www\.canva\.com\/design\//); assert.equal(link.designVersion, flyer.version);
  assert.equal(code(await settle(canva.send(ctx(a), { designId: flyer.designId, designVersion: flyer.version + 1, type: 'application/pdf', file: pdf, title: 't' }))), 'CREATIVE_DESIGN_VERSION_CONFLICT');
  assert.equal(code(await settle(canva.send(ctx(a), { designId: elsewhere.designId, designVersion: 1, type: 'application/pdf', file: pdf, title: 't' }))), 'CREATIVE_DESIGN_NOT_FOUND');
  assert.equal(code(await settle(canva.send(ctx(b), { designId: flyer.designId, designVersion: 1, type: 'application/pdf', file: pdf, title: 't' }))), 'CANVA_NOT_CONNECTED');
  assert.deepEqual((await canva.status(ctx(a), flyer.designId)).links.map(l => l.linkId), [link.linkId]);
  assert.deepEqual((await canva.status(ctx(b), flyer.designId)).links, []);
  const exported = await canva.export(ctx(a), link.linkId, 'pdf');
  assert.equal(exported.urls.length, 1); assert.equal((await row('SELECT export_count FROM hon.canva_design_links WHERE id=$1', [link.linkId])).export_count, 1);
  assert.equal(code(await settle(canva.export(ctx(b), link.linkId, 'pdf'))), 'CANVA_NOT_CONNECTED');
  assert.equal(code(await settle(canva.status(ctx(reader), null))), 'CANVA_FORBIDDEN', 'design read alone is not enough');
  assert.equal(code(await settle(canva.start(ctx({ ...a, school: z.school, org: z.org })))), 'CANVA_FORBIDDEN', 'not at another school');
  pass('send records the exact saved version; other versions, schools, people and read-only staff are refused; export counted');

  // 5. Refresh: an access token about to run out is refreshed once and stored by generation.
  const binding = { connectionId: connected.connectionId, canvaUserId: fake.userId };
  const soon = new Date(Date.now() + 60_000).toISOString();
  await q('UPDATE hon.canva_credentials SET sealed=$2,access_expires_at=$3,generation=generation+1 WHERE connection_id=$1',
    [connected.connectionId, vault.seal(binding, { accessToken: 'fake-access-old', refreshToken: 'fake-refresh-old', accessExpiresAt: soon }), soon]);
  const before = fake.calls.filter(c => c === 'refresh').length;
  await canva.export(ctx(a), link.linkId, 'png');
  assert.equal(fake.calls.filter(c => c === 'refresh').length, before + 1);
  assert.equal((await row('SELECT generation FROM hon.canva_credentials WHERE connection_id=$1', [connected.connectionId])).generation, 3);
  pass('a token about to expire is refreshed once and the new pair stored by exact generation');

  // 6. Canva signs the person out: the pair is destroyed and the connection needs reconnecting.
  fake.mode = 'REVOKED';
  assert.equal(code(await settle(canva.export(ctx(a), link.linkId, 'pdf'))), 'CANVA_RECONNECT_NEEDED');
  assert.equal((await canva.status(ctx(a), null)).connection.status, 'NEEDS_RECONNECT');
  assert.equal((await row('SELECT sealed FROM hon.canva_credentials WHERE connection_id=$1', [connected.connectionId])).sealed, null);
  fake.mode = 'OK';
  const again = await connect(a);
  assert.notEqual(again.connection.connectionId, connected.connectionId);
  assert.equal((await row('SELECT status FROM hon.canva_connections WHERE id=$1', [connected.connectionId])).status, 'DISCONNECTED');
  assert.equal((await row("SELECT count(*)::int n FROM hon.canva_connections WHERE principal_id=$1 AND status<>'DISCONNECTED'", [a.principal])).n, 1);
  pass('a revoked token destroys the pair (NEEDS_RECONNECT); reconnecting ends the old connection');

  // 7. Disconnect destroys the credential; nothing is ever deleted; CONNECTED always has a credential.
  assert.deepEqual(await canva.disconnect(ctx(a)), { status: 'DISCONNECTED' });
  assert.deepEqual(await canva.disconnect(ctx(a)), { status: 'DISCONNECTED' }, 'already disconnected');
  assert.equal((await row('SELECT count(*)::int n FROM hon.canva_credentials WHERE sealed IS NOT NULL AND connection_id IN (SELECT id FROM hon.canva_connections WHERE principal_id=$1)', [a.principal])).n, 0);
  for (const t of ['canva_connect_intents', 'canva_connections', 'canva_credentials', 'canva_design_links']) {
    await assert.rejects(admin.query(`DELETE FROM hon.${t}`), /CANVA_IMMUTABLE/); await assert.rejects(admin.query(`TRUNCATE hon.${t} CASCADE`), /CANVA_IMMUTABLE/);
  }
  await assert.rejects(admin.query("UPDATE hon.canva_connections SET status='CONNECTED',ended_at=NULL WHERE id=$1", [connected.connectionId]), /CANVA_IMMUTABLE/);
  const live = await connect(b);
  await admin.query('BEGIN');
  await admin.query('UPDATE hon.canva_credentials SET sealed=NULL,access_expires_at=NULL,generation=generation+1 WHERE connection_id=$1', [live.connection.connectionId]);
  await assert.rejects(admin.query('COMMIT'), /CANVA_CREDENTIAL_STATE/);
  await assert.rejects(admin.query('UPDATE hon.canva_credentials SET generation=generation+5 WHERE connection_id=$1', [live.connection.connectionId]), /CANVA_IMMUTABLE/);
  pass('disconnect destroys the pair; no delete or truncate; an ended connection never returns; CONNECTED needs a credential at commit');

  // 8. At most 10 connect attempts a person an hour.
  for (let i = 0; i < 9; i += 1) await canva.start(ctx(b));
  assert.equal(code(await settle(canva.start(ctx(b)))), 'CANVA_RATE_LIMITED');
  assert.equal(networkCalls, 0);
  pass('ten connect attempts a person an hour; no network call was made');
  console.log(`PASSED ${groups} Canva connection groups`);
} finally {
  await admin.end().catch(() => {}); await restricted.end().catch(() => {});
  await db.onModuleDestroy?.();
}
