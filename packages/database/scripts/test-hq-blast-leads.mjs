// HQ blasts to leads (0722), TEST MODE, disposable database only (the 0243 communication delivery fixture).
// It proves: a lead audience is its 0715 stages and nothing else; only open prospects in those stages, reached only on an
// address they have with that very address's MARKETING opt-in (texts also need a +1 number); RECENTLY_SENT; sending writes
// one lead row per matched lead and one delivery per reachable one, names filled, never an address in HQ reads; the worker
// claims lead deliveries with first name filled and re-checks the blast, the lead, the address, the opt-in and the sender;
// send results, receipts (through the 0281 receipt entry point), opens/clicks (through the 0712 entry point) and replays;
// an unsubscribe and STOP record the lead's own opt-out, START its text opt-in; cancel before hand-over; append-only
// evidence; the runtime runs no lead worker function and reads no lead table.
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const { Client } = pg;
for (const key of ['DATABASE_URL', 'HON_RUNTIME_DATABASE_URL', 'HON_COMMUNICATION_WORKER_DATABASE_URL']) {
  if (!process.env[key]) throw new Error(`${key} is required for HQ lead blast tests.`);
}
if (Object.keys(process.env).some((key) => /^(?:OPENAI|ANTHROPIC|OPENROUTER|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS)(?:_|$)/i.test(key))) {
  throw new Error('Provider credentials are forbidden.');
}
const local = (url) => {
  const parsed = new URL(url);
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || parsed.port !== '5432') throw new Error('Disposable localhost:5432 target required.');
  return { connectionString: url, ssl: false };
};
const admin = new Client(local(process.env.DATABASE_URL));
const runtime = new Client(local(process.env.HON_RUNTIME_DATABASE_URL));
const worker = new Client(local(process.env.HON_COMMUNICATION_WORKER_DATABASE_URL));

let passed = 0;
const eq = (actual, expected, message) => { assert.deepEqual(actual, expected, message); passed += 1; };
const ok = (condition, message) => { assert.ok(condition, message); passed += 1; };
async function refuse(code, work, message) {
  try { await work(); } catch (error) { assert.equal(error?.code, code, `${message}: ${error?.message}`); passed += 1; return; }
  assert.fail(`${message}: expected ${code}`);
}
const K = () => randomUUID();
const humans = Object.fromEntries(['hqOwner', 'marketingOp']
  .map((k) => [k, { id: randomUUID(), user: randomUUID(), subject: `hqlead-${k}-${randomUUID()}`, email: `${k}-${randomUUID().slice(0, 8)}@example.test` }]));
const H = (k) => humans[k].subject, P = (k) => humans[k].id;
const SID = 'MG' + '0123456789abcdef'.repeat(2);
const tag = randomUUID().slice(0, 8);
const mail = (k) => `${k}-${tag}@example.test`;

const one = async (client, sql, params) => (await client.query(sql, params)).rows[0];
const call = async (fn, args, types) => (await one(runtime, `SELECT hon.${fn}(${args.map((_, i) => `$${i + 1}${types?.[i] ?? ''}`).join(',')}) AS d`, args)).d;
const CMD = ['', '::jsonb', '::uuid', '::uuid', '::uuid'];
const save = (who, input, key = K()) => call('save_hq_blast', [H(who), JSON.stringify(input), key, K(), K()], CMD);
const send = (who, input, key = K()) => call('send_hq_blast', [H(who), JSON.stringify(input), key, K(), K()], CMD);
const cancel = (who, input, key = K()) => call('cancel_hq_blast', [H(who), JSON.stringify(input), key, K(), K()], CMD);
const audience = (who, id) => call('read_hq_blast_audience', [H(who), id], ['', '::uuid']);
const draft = (over = {}) => ({ blastId: null, expectedVersion: 0, name: 'Lead news', channel: 'EMAIL', purpose: 'ANNOUNCEMENT',
  subject: 'Hi {{first_name}}', body: 'Hi {{first_name}}, HON OS can run {{school_name}}. From {{hq_name}}.', audience: {}, ...over });

const prospectIds = [];
const leadTables = ['hq_blast_lead_engagements', 'hq_blast_leads', 'hq_prospect_delivery_transitions', 'hq_prospect_delivery_events', 'hq_prospect_deliveries'];
const blastTables = ['hq_blast_engagements', 'hq_blast_outbox', 'hq_blast_events', 'hq_blast_requests', 'hq_blast_schools', 'hq_message_delivery_events',
  'hq_message_deliveries', 'hq_messages', 'hq_blasts', 'hq_inbound_replies', 'hq_inbound_texts', 'hq_communication_requests', 'hq_communication_senders'];
async function cleanup() {
  await admin.query('ROLLBACK').catch(() => {});
  await admin.query('BEGIN');
  try {
    for (const t of [...leadTables, ...blastTables]) {
      await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
      await admin.query(`DELETE FROM hon.${t}`);
      await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);
    }
    for (const t of ['hq_prospect_requests', 'hq_prospect_board_requests', 'hq_prospect_consents', 'hq_prospects']) {
      await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
      await admin.query(`DELETE FROM hon.${t} WHERE ${t === 'hq_prospects' ? 'id' : 'prospect_id'}=ANY($1::uuid[])`, [prospectIds]);
      await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);
    }
    const ps = Object.values(humans).map((h) => h.id), us = Object.values(humans).map((h) => h.user);
    await admin.query('DELETE FROM hon.hq_operator_grants WHERE principal_id=ANY($1::uuid[])', [ps]);
    await admin.query('DELETE FROM hon.principals WHERE id=ANY($1::uuid[])', [ps]);
    await admin.query('DELETE FROM hon.users WHERE id=ANY($1::uuid[])', [us]);
    await admin.query('COMMIT');
  } catch (error) { await admin.query('ROLLBACK'); throw error; }
}
// One prospect, inserted as the fixture owner (HQ would create it through 0283), and its consents.
async function lead(name, school, stage, { email = null, phone = null, consents = [], archived = false } = {}) {
  const id = randomUUID(); prospectIds.push(id);
  await admin.query(`INSERT INTO hon.hq_prospects(id,full_name,school_name,email,phone_e164,source,status,created_by,created_at,updated_at,stage_id)
    VALUES($1,$2,$3,$4,$5,'HQ_ENTERED','ACTIVE',$6,date_trunc('milliseconds', clock_timestamp()),clock_timestamp(),$7)`,
  [id, name, school, email, phone, P('hqOwner'), stage]);
  for (const [channel, purpose, status, address, source = 'SIGN_UP_FORM'] of consents) {
    await admin.query(`INSERT INTO hon.hq_prospect_consents(prospect_id,channel,purpose,status,source,address,disclosure_version,note,recorded_by,captured_at,recorded_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp(),clock_timestamp())`,
    [id, channel, purpose, status, source, address, source === 'SIGN_UP_FORM' ? 'signup-v1' : null,
      source === 'HQ_RECORDED' ? 'Asked us to stop.' : null, source === 'HQ_RECORDED' ? P('hqOwner') : null]);
  }
  if (archived) await admin.query("UPDATE hon.hq_prospects SET status='ARCHIVED', stage_id=NULL, version=version+1, updated_at=clock_timestamp() WHERE id=$1", [id]);
  return id;
}

await Promise.all([admin.connect(), runtime.connect(), worker.connect()]);
try {
  await cleanup();
  // ---------- 0. posture ----------
  const has = async (client, sig) => (await one(client, "SELECT has_function_privilege(current_user,$1,'EXECUTE') a", ['hon.' + sig])).a;
  for (const sig of ['claim_hq_prospect_deliveries(text[],integer,integer)', 'record_hq_prospect_send_result(uuid,uuid,text,text,text,text,integer,text,text,integer)']) {
    eq(await has(worker, sig), true, `worker runs ${sig}`);
    eq(await has(runtime, sig), false, `runtime cannot run ${sig}`);
    eq((await one(admin, "SELECT has_function_privilege('public',$1,'EXECUTE') a", ['hon.' + sig])).a, false, `PUBLIC cannot run ${sig}`);
  }
  for (const sig of ['hq_blast_lead_resolve(jsonb,text)', 'hq_blast_queue_leads(hon.hq_blasts,uuid,timestamptz,text,timestamptz)',
    'hq_prospect_provider_event(text,text,text,uuid,text,timestamptz,bigint)', 'hq_prospect_recipient_consent(uuid,text,text,text,text,timestamptz)',
    'reconcile_expired_hq_prospect_leases(integer)', 'hq_prospect_delivery_evidence(hon.hq_prospect_deliveries,text,text)']) {
    eq(await has(runtime, sig), false, `runtime cannot run ${sig}`);
    eq(await has(worker, sig), false, `worker cannot run internal ${sig}`);
  }
  eq(await has(worker, 'record_hq_message_provider_event(text,text,text,uuid,text,timestamptz,bigint)'), true, 'worker still records receipts');
  eq(await has(worker, 'record_hq_inbound_text(text,text,text,text,text,timestamptz)'), true, 'worker still records inbound texts');
  for (const t of leadTables) {
    for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      eq((await one(runtime, 'SELECT has_table_privilege(current_user,$1,$2) a', ['hon.' + t, priv])).a, false, `runtime ${t} ${priv}`);
      eq((await one(worker, 'SELECT has_table_privilege(current_user,$1,$2) a', ['hon.' + t, priv])).a, false, `worker ${t} ${priv}`);
    }
    eq(await one(admin, 'SELECT relrowsecurity r, relforcerowsecurity f FROM pg_class WHERE oid=$1::regclass', ['hon.' + t]), { r: true, f: true }, `${t} forced RLS`);
  }

  // ---------- fixture ----------
  await admin.query('BEGIN');
  for (const [k, h] of Object.entries(humans)) {
    await admin.query('INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)', [h.user, h.subject, h.email, k === 'hqOwner' ? 'Dana HQ' : 'Fixture person']);
    await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER','Fixture person',true)", [h.id, h.user]);
  }
  const grant = "INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,$2,$3,clock_timestamp()-interval '1 hour')";
  await admin.query(grant, [P('hqOwner'), 'HON_HQ_OWNER', '{}']);
  await admin.query(grant, [P('marketingOp'), 'HON_HQ_OPERATOR', '{hq.marketing.manage}']);
  await admin.query('COMMIT');
  const stage = Object.fromEntries((await admin.query('SELECT id, lower(name) n FROM hon.hq_prospect_stages')).rows.map((r) => [r.n, r.id]));
  ok(stage.lead && stage.contacted && stage['demo booked'], 'seeded stages are there');
  const L = {
    ana: await lead('Ana Lee', 'Lee Karate', stage.lead, { email: mail('ana'), consents: [['EMAIL', 'MARKETING', 'OPTED_IN', mail('ana')]] }),
    ben: await lead('Ben Ortiz', null, stage.lead, { email: mail('ben') }),
    cara: await lead('Cara Diaz', 'Diaz Dojo', stage.contacted, { email: mail('cara'), phone: '+15550130001',
      consents: [['EMAIL', 'MARKETING', 'OPTED_IN', mail('cara')], ['SMS', 'MARKETING', 'OPTED_IN', '+15550130001']] }),
    dan: await lead('Dan Archived', null, stage.lead, { email: mail('dan'), consents: [['EMAIL', 'MARKETING', 'OPTED_IN', mail('dan')]], archived: true }),
    eve: await lead('Eve Stopped', null, stage.lead, { email: mail('eve'), consents: [['EMAIL', 'MARKETING', 'OPTED_IN', mail('eve')]] }),
    fay: await lead('Fay Abroad', null, stage.lead, { phone: '+447700900123', consents: [['SMS', 'MARKETING', 'OPTED_IN', '+447700900123']] }),
    gus: await lead('Gus Moved', null, stage['demo booked'], { email: mail('gus-new'), consents: [['EMAIL', 'MARKETING', 'OPTED_IN', mail('gus-old')]] }),
    hal: await lead('Hal Service', null, stage['demo booked'], { email: mail('hal'), consents: [['EMAIL', 'SERVICE', 'OPTED_IN', mail('hal')]] }),
  };
  // Eve opted out later (HQ recorded it from her email).
  await admin.query(`INSERT INTO hon.hq_prospect_consents(prospect_id,channel,purpose,status,source,address,note,recorded_by,captured_at,recorded_at)
    VALUES($1,'EMAIL','MARKETING','OPTED_OUT','HQ_RECORDED',$2,'Asked us to stop.',$3,clock_timestamp()+interval '1 second',clock_timestamp()+interval '1 second')`,
  [L.eve, mail('eve'), P('hqOwner')]);

  // ---------- 1. shape ----------
  const leadsOnly = { leadStages: [stage.lead] };
  eq((await one(admin, 'SELECT hon.hq_blast_audience_ok($1) a', [JSON.stringify(leadsOnly)])).a, true, 'stages alone are a lead audience');
  for (const [bad, why] of [[{ leadStages: [stage.lead], statuses: ['ACTIVE'] }, 'a lead audience takes no school filter'],
    [{ leadStages: [] }, 'at least one stage'], [{ leadStages: ['not-a-uuid'] }, 'stage ids are uuids'],
    [{ leadStages: [stage.lead, stage.lead] }, 'stages are distinct'], [{ leadStages: Array.from({ length: 21 }, () => randomUUID()) }, 'at most 20 stages'],
    [{ leadStages: [stage.lead], picksOnly: true }, 'no picks with leads']]) {
    await refuse('22023', () => save('hqOwner', draft({ audience: bad })), why);
  }
  await refuse('42501', () => save('marketingOp', draft({ audience: leadsOnly })), 'an HQ marketing operator cannot blast leads');
  const opts = await call('read_hq_blast_options', [H('hqOwner'), null], ['', '::text']);
  eq(opts.leadStages.map((s) => s.name), ['Lead', 'Contacted', 'Demo booked'], 'options list the lead stages in order');
  eq(opts.leadStages.find((s) => s.stageId === stage.lead).openCount >= 4, true, 'with their open counts');

  // ---------- 2. who is reached ----------
  const all3 = { leadStages: [stage.lead, stage.contacted, stage['demo booked']] };
  const e1 = await save('hqOwner', draft({ audience: all3 }));
  const v1 = await audience('hqOwner', e1.blast.blastId);
  const out = (view) => Object.fromEntries(view.leads.filter((l) => prospectIds.includes(l.prospectId))
    .map((l) => [Object.keys(L).find((k) => L[k] === l.prospectId), l.outcome]));
  eq(out(v1), { ana: 'QUEUED', ben: 'NOT_REACHABLE', cara: 'QUEUED', eve: 'NOT_REACHABLE', fay: 'NOT_REACHABLE', gus: 'NOT_REACHABLE', hal: 'NOT_REACHABLE' },
    'email: only open leads with a MARKETING email opt-in for their current address (archived never listed)');
  eq([v1.kind, v1.leadsReached, v1.tooLarge], ['LEADS', 2, false], 'counts');
  ok(!JSON.stringify(v1).includes('@example.test'), 'no address in the count');
  ok(/^Hi Alex, HON OS can run (Lee Karate|Diaz Dojo)\. From Dana HQ\.$/.test(v1.sample.body), 'sample fills school and HQ names');
  const s1 = await save('hqOwner', draft({ channel: 'SMS', subject: null, body: 'Hi {{first_name}}, HON OS news. {{hq_name}}', audience: all3 }));
  eq(out(await audience('hqOwner', s1.blast.blastId)),
    { ana: 'NOT_REACHABLE', ben: 'NOT_REACHABLE', cara: 'QUEUED', eve: 'NOT_REACHABLE', fay: 'NOT_REACHABLE', gus: 'NOT_REACHABLE', hal: 'NOT_REACHABLE' },
    'texts: only a +1 number with its own MARKETING text opt-in');

  // ---------- 3. send ----------
  const sent = await send('hqOwner', { blastId: e1.blast.blastId, expectedVersion: 1, sendAt: null });
  eq([sent.blast.status, sent.blast.schoolCount, sent.blast.recipientCount], ['QUEUED', null, 2], 'a lead blast counts people, not schools');
  eq(sent.results.leads, { queued: 2, notReachable: 5, recentlySent: 0 }, 'lead outcomes kept');
  eq(sent.results.deliveries.pending, 2, 'two deliveries due now');
  const read1 = await call('read_hq_blast', [H('hqOwner'), e1.blast.blastId], ['', '::uuid']);
  eq(read1.leads.filter((l) => l.outcome === 'QUEUED').map((l) => [l.fullName, l.schoolName, l.stageName, l.deliveryStatus]),
    [['Ana Lee', 'Lee Karate', 'Lead', 'PENDING'], ['Cara Diaz', 'Diaz Dojo', 'Contacted', 'PENDING']], 'HQ sees names, stage and status');
  ok(!JSON.stringify(read1).includes('@example.test') && !JSON.stringify(read1).includes('+1555'), 'never an address in HQ reads');
  const stored = (await admin.query('SELECT prospect_id, content, subject FROM hon.hq_prospect_deliveries WHERE blast_id=$1 ORDER BY content', [e1.blast.blastId])).rows;
  eq(stored.map((r) => [r.content, r.subject]), [['Hi {{first_name}}, HON OS can run Diaz Dojo. From Dana HQ.', 'Hi {{first_name}}'],
    ['Hi {{first_name}}, HON OS can run Lee Karate. From Dana HQ.', 'Hi {{first_name}}']], 'school and HQ names filled at send, first name left for the claim');

  // ---------- 4. claim and send results ----------
  eq((await worker.query("SELECT * FROM hon.claim_hq_prospect_deliveries('{EMAIL}',100,60)")).rows.length, 0, 'no email sender yet: nothing claimed');
  eq((await admin.query("SELECT DISTINCT hold_reason FROM hon.hq_prospect_deliveries WHERE blast_id=$1", [e1.blast.blastId])).rows.map((r) => r.hold_reason), ['NO_SENDER'], 'held for a sender');
  await admin.query("UPDATE hon.hq_prospect_deliveries SET next_attempt_at=clock_timestamp() WHERE blast_id=$1", [e1.blast.blastId]);
  await call('set_hq_communication_sender', [H('hqOwner'), JSON.stringify({ channel: 'EMAIL', emailFrom: 'hq@example.test', emailDisplayName: 'HON OS',
    smsServiceSid: null, smsReplyNumber: null, a2pState: null, mmsConverterConfirmed: null }), K()], ['', '::jsonb', '::uuid']);
  const claimed = (await worker.query("SELECT * FROM hon.claim_hq_prospect_deliveries('{EMAIL}',100,60)")).rows.sort((a, b) => a.recipient_address.localeCompare(b.recipient_address));
  eq(claimed.map((r) => [r.recipient_address, r.subject, r.content, r.purpose, r.sender_ref, r.blast_id]),
    [[mail('ana'), 'Hi Ana', 'Hi Ana, HON OS can run Lee Karate. From Dana HQ.', 'ANNOUNCEMENT', 'hq@example.test', e1.blast.blastId],
      [mail('cara'), 'Hi Cara', 'Hi Cara, HON OS can run Diaz Dojo. From Dana HQ.', 'ANNOUNCEMENT', 'hq@example.test', e1.blast.blastId]], 'claim fills the first name');
  const [cA, cC] = claimed;
  const result = (c, outcome, id) => one(worker, 'SELECT * FROM hon.record_hq_prospect_send_result($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [c.delivery_id, c.lease_token, outcome, 'FAKE', id, id ? 'EMAIL' : null, null, null, outcome === 'FAILED' ? 'INVALID_ADDRESS' : null, null]);
  eq(await result(cA, 'ACCEPTED', 'fake-lead-a'), { status: 'ACCEPTED', accepted: true }, 'accepted');
  eq(await result(cA, 'ACCEPTED', 'fake-lead-a'), { status: 'ACCEPTED', accepted: false }, 'a second answer on a spent lease changes nothing');
  eq(await result(cC, 'ACCEPTED', 'fake-lead-c'), { status: 'ACCEPTED', accepted: true }, 'accepted too');
  await refuse('22023', () => worker.query("SELECT * FROM hon.record_hq_prospect_send_result($1,$2,'ACCEPTED','FAKE',NULL,NULL,NULL,NULL,NULL,NULL)",
    [cA.delivery_id, cA.lease_token]), 'accepted needs a provider id');

  // ---------- 5. receipts and opens through the shared entry points ----------
  const receipt = (ev, msg, del, type) => one(worker, 'SELECT * FROM hon.record_hq_message_provider_event($1,$2,$3,$4,$5,$6,$7)',
    ['FAKE', ev, msg, del, type, new Date().toISOString(), null]);
  eq(await receipt('lead-ev-1', 'fake-lead-a', cA.delivery_id, 'DELIVERED'), { outcome: 'RECORDED', delivery_status: 'DELIVERED' }, 'a lead receipt falls through and is recorded');
  eq(await receipt('lead-ev-1', 'fake-lead-a', cA.delivery_id, 'DELIVERED'), { outcome: 'REPLAYED', delivery_status: 'DELIVERED' }, 'replayed once per event');
  eq(await receipt('lead-ev-2', 'fake-nobody', null, 'DELIVERED'), { outcome: 'UNMATCHED', delivery_status: null }, 'nothing matches: unmatched');
  eq(await receipt('lead-ev-3', 'fake-lead-c', randomUUID(), 'DELIVERED'), { outcome: 'UNMATCHED', delivery_status: null }, 'a wrong delivery id never matches');
  const engage = (ev, msg, del, kind) => one(worker, 'SELECT * FROM hon.record_hq_blast_engagement($1,$2,$3,$4,$5,$6)', ['FAKE', ev, msg, del, kind, new Date().toISOString()]);
  eq(await engage('lead-open-1', 'fake-lead-a', cA.delivery_id, 'OPENED'), { outcome: 'RECORDED' }, 'a lead open is kept');
  eq(await engage('lead-open-2', 'fake-lead-a', cA.delivery_id, 'OPENED'), { outcome: 'REPLAYED' }, 'only the first open');
  eq(await engage('lead-click-1', 'fake-lead-c', cC.delivery_id, 'CLICKED'), { outcome: 'RECORDED' }, 'a lead click is kept');
  eq(await engage('lead-open-3', 'fake-lead-c', cA.delivery_id, 'OPENED'), { outcome: 'IGNORED' }, 'a mismatched message id is ignored');
  const after = await call('read_hq_blast', [H('hqOwner'), e1.blast.blastId], ['', '::uuid']);
  eq([after.results.deliveries.delivered, after.results.deliveries.accepted, after.results.engagement], [1, 1, { opened: 1, clicked: 1 }], 'results count lead deliveries and opens');
  // Ana unsubscribes after HQ changed her email: the opt-out is for the address the blast went to, as her own answer.
  eq((await one(admin, 'SELECT sent_address a FROM hon.hq_prospect_deliveries WHERE id=$1', [cA.delivery_id])).a, mail('ana'), 'the claim keeps the address it handed over');
  await admin.query('UPDATE hon.hq_prospects SET email=$2, version=version+1, updated_at=clock_timestamp() WHERE id=$1', [L.ana, mail('ana-new')]);
  eq((await receipt('lead-ev-4', 'fake-lead-a', cA.delivery_id, 'UNSUBSCRIBED')).outcome, 'RECORDED', 'unsubscribe recorded');
  eq((await one(admin, "SELECT address FROM hon.hq_prospect_consents WHERE prospect_id=$1 AND source='RECIPIENT' ORDER BY recorded_at DESC LIMIT 1", [L.ana])).address,
    mail('ana'), 'opt-out recorded for the address the email went to, not the new one');
  await admin.query('UPDATE hon.hq_prospects SET email=$2, version=version+1, updated_at=clock_timestamp() WHERE id=$1', [L.ana, mail('ana')]);
  eq((await one(admin, "SELECT hon.hq_prospect_consent_now(p,'EMAIL','MARKETING') c FROM hon.hq_prospects p WHERE id=$1", [L.ana])).c.status, 'OPTED_OUT', 'Ana is opted out');
  eq((await one(admin, "SELECT source FROM hon.hq_prospect_consents WHERE prospect_id=$1 ORDER BY recorded_at DESC LIMIT 1", [L.ana])).source, 'RECIPIENT', 'as her own answer');

  // ---------- 6. recently sent, and the opt-out holds ----------
  const e2 = await save('hqOwner', draft({ audience: all3 }));
  const v2 = await audience('hqOwner', e2.blast.blastId);
  eq([out(v2).ana, out(v2).cara], ['NOT_REACHABLE', 'RECENTLY_SENT'], 'Ana opted out, Cara got one today');
  await refuse('23514', () => send('hqOwner', { blastId: e2.blast.blastId, expectedVersion: 1, sendAt: null }), 'nobody left to reach');

  // ---------- 7. texts: STOP and START from a lead's phone ----------
  await call('set_hq_communication_sender', [H('hqOwner'), JSON.stringify({ channel: 'SMS', emailFrom: null, emailDisplayName: null, smsServiceSid: SID,
    smsReplyNumber: '+15555550198', a2pState: 'REGISTERED_SERVICE', mmsConverterConfirmed: true }), K()], ['', '::jsonb', '::uuid']);
  const t1 = await send('hqOwner', { blastId: s1.blast.blastId, expectedVersion: 1, sendAt: null });
  eq(t1.results.leads.queued, 1, 'Cara queued for a text');
  const inbound = (ev, body) => one(worker, 'SELECT * FROM hon.record_hq_inbound_text($1,$2,$3,$4,$5,$6)', ['FAKE', ev, '+15550130001', SID, body, new Date().toISOString()]);
  eq((await inbound(`lead-in-1-${tag}`, 'STOP')).outcome, 'OPTED_OUT', 'STOP from a lead phone is that lead\'s opt-out');
  const smsNow = async (purpose) => (await one(admin, "SELECT hon.hq_prospect_consent_now(p,'SMS',$2) c FROM hon.hq_prospects p WHERE id=$1", [L.cara, purpose])).c?.status;
  eq([await smsNow('MARKETING'), await smsNow('SERVICE')], ['OPTED_OUT', 'OPTED_OUT'], 'STOP ends both kinds of texts');
  eq((await inbound(`lead-in-1-${tag}`, 'STOP')).replayed, true, 'once per provider event');
  const t1claim = (await worker.query("SELECT * FROM hon.claim_hq_prospect_deliveries('{SMS}',100,60)")).rows;
  eq(t1claim.length, 0, 'nothing claimed after STOP');
  eq(await one(admin, 'SELECT status::text s, failure_code f FROM hon.hq_prospect_deliveries WHERE blast_id=$1', [s1.blast.blastId]), { s: 'SUPPRESSED', f: 'CONSENT_MISSING' }, 'the claim re-checks the opt-in');
  eq((await inbound(`lead-in-2-${tag}`, 'START')).outcome, 'OPTED_IN', 'START turns marketing texts back on');
  eq([await smsNow('MARKETING'), await smsNow('SERVICE')], ['OPTED_IN', 'OPTED_OUT'], 'START is marketing only');
  eq((await one(worker, 'SELECT * FROM hon.record_hq_inbound_text($1,$2,$3,$4,$5,$6)', ['FAKE', `lead-in-3-${tag}`, '+15550139999', SID, 'STOP', new Date().toISOString()])).outcome,
    'NO_MATCH', 'an unknown number changes nothing');

  // ---------- 7b. text windows by area code ----------
  const zone = async (phone) => (await one(admin, 'SELECT hon.hq_lead_text_zone($1) z', [phone])).z;
  eq([await zone('+15550130001'), await zone('+18085550101'), await zone('+19075550101'), await zone('+16715550101'), await zone('+16705550101'),
    await zone('+16845550101'), await zone('+447700900123')], ['America/New_York', 'Pacific/Honolulu', 'America/Anchorage', null, null, null, null], 'text zone by area code');
  const wake = async (phone, at) => (await one(admin, "SELECT to_char(hon.hq_lead_text_wake($1,$2::timestamptz) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI') w", [phone, at])).w;
  // 2026-12-02 is winter: Eastern = UTC-5, Hawaii = UTC-10, Alaska = UTC-9.
  eq(await wake('+15550130001', '2026-12-02T18:00:00Z'), null, '13:00 Eastern: send');
  eq(await wake('+15550130001', '2026-12-02T12:00:00Z'), '2026-12-02T17:00', '07:00 Eastern: wait for noon Eastern');
  eq(await wake('+15550130001', '2026-12-03T02:00:00Z'), '2026-12-03T17:00', '21:00 Eastern: wait for noon tomorrow');
  eq(await wake('+18085550101', '2026-12-02T17:00:00Z'), '2026-12-02T19:00', '07:00 in Hawaii (noon Eastern): wait for 9:00 Hawaii');
  eq(await wake('+18085550101', '2026-12-02T20:00:00Z'), null, '10:00 in Hawaii: send');
  eq(await wake('+19075550101', '2026-12-02T17:00:00Z'), '2026-12-02T18:00', '08:00 in Alaska: wait for 9:00 Alaska');
  const kai = await lead('Kai Guam', null, stage.contacted, { phone: '+16715550101', consents: [['SMS', 'MARKETING', 'OPTED_IN', '+16715550101']] });
  const sG = await save('hqOwner', draft({ name: 'Guam text', channel: 'SMS', subject: null, body: 'Hi {{first_name}}', audience: { leadStages: [stage.contacted] } }));
  eq((await audience('hqOwner', sG.blast.blastId)).leads.find((l) => l.prospectId === kai)?.outcome, 'NOT_REACHABLE', 'a Pacific territory number is never texted');
  await admin.query("UPDATE hon.hq_prospects SET status='ARCHIVED', stage_id=NULL, version=version+1, updated_at=clock_timestamp() WHERE id=$1", [kai]);

  // ---------- 8. cancel, and re-checks at claim ----------
  const ivy = await lead('Ivy Later', 'Ivy Kicks', stage.lead, { email: mail('ivy'), consents: [['EMAIL', 'MARKETING', 'OPTED_IN', mail('ivy')]] });
  const jon = await lead('Jon Gone', null, stage.contacted, { email: mail('jon'), consents: [['EMAIL', 'MARKETING', 'OPTED_IN', mail('jon')]] });
  const e3 = await save('hqOwner', draft({ audience: { leadStages: [stage.lead] } }));
  const later = new Date(Date.now() + 3_600_000).toISOString().replace(/\.\d{3}Z$/, '.000Z');
  const q3 = await send('hqOwner', { blastId: e3.blast.blastId, expectedVersion: 1, sendAt: later });
  eq(q3.results.leads.queued, 1, 'only Ivy (Ana opted out)');
  const c3 = await cancel('hqOwner', { blastId: e3.blast.blastId, expectedVersion: 2 });
  eq([c3.blast.status, c3.results.deliveries.suppressed], ['CANCELLED', 1], 'cancelled before hand-over: the lead delivery is suppressed');
  eq((await one(admin, 'SELECT failure_code f FROM hon.hq_prospect_deliveries WHERE prospect_id=$1', [ivy])).f, 'CANCELLED', 'as CANCELLED');
  const e4 = await save('hqOwner', draft({ audience: { leadStages: [stage.contacted] } }));
  await send('hqOwner', { blastId: e4.blast.blastId, expectedVersion: 1, sendAt: null });
  await admin.query("UPDATE hon.hq_prospects SET status='ARCHIVED', stage_id=NULL, closed_outcome='LOST', version=version+1, updated_at=clock_timestamp() WHERE id=$1", [jon]);
  eq((await worker.query("SELECT * FROM hon.claim_hq_prospect_deliveries('{EMAIL}',100,60)")).rows.length, 0, 'a lead closed after send is not claimed');
  eq((await one(admin, 'SELECT status::text s, failure_code f FROM hon.hq_prospect_deliveries WHERE prospect_id=$1', [jon])), { s: 'SUPPRESSED', f: 'RECIPIENT_REMOVED' }, 'suppressed as removed');
  // A cancelled blast cannot be cancelled once a lead delivery left PENDING.
  await refuse('23514', () => cancel('hqOwner', { blastId: e1.blast.blastId, expectedVersion: 2 }), 'a handed-over lead blast cannot be cancelled');

  // ---------- 9. append-only ----------
  await refuse('42501', () => admin.query('UPDATE hon.hq_blast_leads SET outcome=outcome WHERE blast_id=$1', [e1.blast.blastId]), 'lead outcomes are append-only');
  await refuse('42501', () => admin.query('DELETE FROM hon.hq_prospect_deliveries WHERE blast_id=$1', [e1.blast.blastId]), 'lead deliveries are never deleted');
  await refuse('42501', () => admin.query("UPDATE hon.hq_prospect_deliveries SET content='x' WHERE blast_id=$1", [e1.blast.blastId]), 'what a lead delivery says never changes');
  await refuse('42501', () => admin.query('DELETE FROM hon.hq_prospect_delivery_transitions'), 'transitions are append-only');
  await refuse('42501', () => admin.query('TRUNCATE hon.hq_blast_lead_engagements'), 'no truncate');
  const steps = (await admin.query('SELECT action FROM hon.hq_prospect_delivery_transitions WHERE delivery_id=$1 ORDER BY recorded_at, id', [cA.delivery_id])).rows.map((r) => r.action);
  eq(steps, ['hq.lead.delivery.created', 'hq.lead.delivery.held', 'hq.lead.delivery.leased', 'hq.lead.delivery.accepted', 'hq.lead.delivery.receipt'], 'every step kept');
  ok(!JSON.stringify((await admin.query('SELECT * FROM hon.hq_prospect_delivery_transitions')).rows).includes('@example.test'), 'no address in transitions');

  console.log(`PASS: HQ blasts to leads (0722) integrity (${passed} checks).`);
} finally {
  await cleanup().catch((error) => console.error('cleanup failed', error.message));
  await Promise.all([admin.end(), runtime.end(), worker.end()]);
}
