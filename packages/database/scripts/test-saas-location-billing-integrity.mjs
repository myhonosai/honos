import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID as K } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pricingOffers, scheduleInput, acceptanceInput } from './price-acceptance-fixture.mjs';
import { generationInput } from './subscription-generation-fixture.mjs';
import { verifySaasBillingSecurity } from './saas-billing-security.mjs';

// 0811: every extra location of a multi-location (group) school is billed, and every location gets its own monthly
// creative credits. Fixed disposable local fixture only: synthetic organizations, the deterministic fake schedule
// provider, no network, no Stripe call, no charge and no deployment.
const owner=new URL(process.env.DATABASE_URL??''),runtime=new URL(process.env.HON_RUNTIME_DATABASE_URL??'');
for(const u of [owner,runtime])assert(u.protocol==='postgresql:'&&u.hostname==='localhost'&&u.port==='5432'&&u.pathname==='/hon_champions_validation'&&u.search===''&&u.hash===''&&u.password);
assert(owner.username==='hon_champions_owner'&&runtime.username==='hon_champions_runtime');
assert(!Object.keys(process.env).some(k=>/^PG[A-Z_]*$|^(?:STRIPE|SQUARE|OPENAI|ANTHROPIC|OPENROUTER|TWILIO|SENDGRID|SUPABASE|AWS|HEYGEN|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER))(?:_|$)/i.test(k)));
const {RuntimeDatabaseService}=await import('../../../apps/api/dist/foundation/runtime-database.service.js');
const {SaasBillingService}=await import('../../../apps/api/dist/saas-billing/saas-billing.service.js');
const {SaasPriceAcceptanceService}=await import('../../../apps/api/dist/saas-pricing/saas-price-acceptance.service.js');
const {SaasSubscriptionGenerationService}=await import('../../../apps/api/dist/saas-pricing/saas-subscription-generation.service.js');
const {SaasScheduleBillingService}=await import('../../../apps/api/dist/saas-pricing/saas-schedule-billing.service.js');
const {SaasPaymentsService}=await import('../../../apps/api/dist/payments/saas-payments.service.js');
const apiRequire=createRequire(new URL('../../../apps/api/package.json',import.meta.url));
const c=apiRequire('@hon/contracts');
const {DeterministicScheduleProvider}=apiRequire('./test/fixtures/subscription-schedule-provider.cjs');
const database=new RuntimeDatabaseService(),billing=new SaasBillingService(database),pricing=new SaasPriceAcceptanceService(billing);
const generations=new SaasSubscriptionGenerationService(billing),schedules=new SaasScheduleBillingService(billing,new DeterministicScheduleProvider());
const payments=new SaasPaymentsService(billing,database,{});
const client=u=>new pg.Client({connectionString:u.toString(),ssl:false}),admin=client(owner),restricted=client(runtime);
const hq={id:K(),user:K(),subject:'st-'+K()};
const orgs=[];const principals=()=>[hq.id,...orgs.map(o=>o.principal)];
const tables=['saas_lifetime_switches','saas_schedule_credit_uses','saas_schedule_welcome_credits','saas_lifetime_sales','saas_founder_allocations','saas_paid_review_resolutions','saas_access_transitions','saas_access_states','saas_schedule_reconciliations','saas_schedule_paid_periods','saas_schedule_provider_events','saas_schedule_bindings','saas_subscription_generations','saas_price_acceptances','saas_price_schedules'];
const creativeTables=['saas_creative_ledger','saas_creative_reservations','saas_creative_lots','saas_creative_wallets'];
const row=async(q,p)=>(await admin.query(q,p)).rows[0];let groups=0;const passed=s=>console.log('PASS 0811 '+(++groups)+': '+s);
const deny=(work,status,code)=>assert.rejects(Promise.resolve().then(work),e=>{assert.equal(e.getStatus?.(),status,e.stack);if(code)assert.equal(e.getResponse().code,code);return true;});
const sqlDeny=(work,code)=>assert.rejects(work,e=>{assert.equal(e.code,code,e.stack);return true;});
const digest=async v=>(await row('SELECT hon.saas_hon_os_digest($1::jsonb) d',[v])).d;
async function withTriggersOff(table,work){await admin.query('BEGIN');try{await admin.query(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);await work();await admin.query(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);await admin.query('COMMIT');}catch(e){await admin.query('ROLLBACK');throw e;}}
async function setAccessProgram(active){
  await admin.query('BEGIN');
  try {
    await admin.query('ALTER TABLE hon.saas_access_program DISABLE TRIGGER USER');
    if(active){
      await admin.query('ALTER TABLE hon.saas_access_program DROP CONSTRAINT IF EXISTS saas_access_program_status_check');
      await admin.query("UPDATE hon.saas_access_program SET status='ACTIVE'");
    } else {
      await admin.query("UPDATE hon.saas_access_program SET status='INACTIVE'");
      if(!(await admin.query("SELECT 1 FROM pg_constraint WHERE conname='saas_access_program_status_check' AND conrelid='hon.saas_access_program'::regclass")).rowCount)
        await admin.query("ALTER TABLE hon.saas_access_program ADD CONSTRAINT saas_access_program_status_check CHECK (status = 'INACTIVE')");
    }
    await admin.query('ALTER TABLE hon.saas_access_program ENABLE TRIGGER USER');
    await admin.query('COMMIT');
  } catch(e) { await admin.query('ROLLBACK'); throw e; }
}
const setCreativeProgram=active=>withTriggersOff('saas_creative_program',()=>admin.query(active
  ?"UPDATE hon.saas_creative_program SET status='ACTIVE',version=2,authorization_reference='ST 0811 PROOF',changed_by_principal_id=$1,changed_at=clock_timestamp()"
  :"UPDATE hon.saas_creative_program SET status='INACTIVE',version=1,authorization_reference=NULL,changed_by_principal_id=NULL,changed_at=clock_timestamp()",active?[hq.id]:[]));
async function cleanup(){
  await admin.query('ROLLBACK');await setAccessProgram(false);await admin.query('BEGIN');
  try {
    await admin.query('SET CONSTRAINTS ALL IMMEDIATE');
    await admin.query('ALTER TABLE hon.saas_referral_payment_alerts DISABLE TRIGGER USER');await admin.query('DELETE FROM hon.saas_referral_payment_alerts');await admin.query('ALTER TABLE hon.saas_referral_payment_alerts ENABLE TRIGGER USER');
    for(const t of [...creativeTables,...tables,'saas_offer_sales_stops','saas_offer_set_offers','saas_offer_sets','saas_outbox','saas_audit','saas_requests']){
      await admin.query('ALTER TABLE hon.'+t+' DISABLE TRIGGER USER');
      if(t==='saas_outbox')await admin.query('DELETE FROM hon.saas_outbox WHERE audit_id IN (SELECT id FROM hon.saas_audit WHERE actor_principal_id=ANY($1::uuid[]) OR organization_id=ANY($2::uuid[]))',[principals(),orgs.map(o=>o.id)]);
      else if(t==='saas_audit')await admin.query('DELETE FROM hon.saas_audit WHERE actor_principal_id=ANY($1::uuid[]) OR organization_id=ANY($2::uuid[])',[principals(),orgs.map(o=>o.id)]);
      else if(t==='saas_requests')await admin.query('DELETE FROM hon.saas_requests WHERE actor_principal_id=ANY($1::uuid[])',[principals()]);
      else if(creativeTables.includes(t))await admin.query('DELETE FROM hon.'+t+' WHERE organization_id=ANY($1::uuid[])',[orgs.map(o=>o.id)]);
      else await admin.query('DELETE FROM hon.'+t);
      await admin.query('ALTER TABLE hon.'+t+' ENABLE TRIGGER USER');
    }
    await admin.query('ALTER TABLE hon.saas_creative_program DISABLE TRIGGER USER');
    await admin.query("UPDATE hon.saas_creative_program SET status='INACTIVE',version=1,authorization_reference=NULL,changed_by_principal_id=NULL,changed_at=clock_timestamp()");
    await admin.query('ALTER TABLE hon.saas_creative_program ENABLE TRIGGER USER');
    await admin.query('ALTER TABLE hon.saas_payment_program DISABLE TRIGGER USER');
    await admin.query("UPDATE hon.saas_payment_program SET status='DISABLED',provider=NULL,live_mode=false,test_tax_reference=NULL,authorization_reference=NULL,version=1,changed_by_principal_id=NULL,changed_at=clock_timestamp() WHERE program_id=1");
    await admin.query('ALTER TABLE hon.saas_payment_program ENABLE TRIGGER USER');
    await admin.query('COMMIT');
  } catch(e){await admin.query('ROLLBACK');throw e;}
  await admin.query('BEGIN');
  try {
    await admin.query('SET CONSTRAINTS ALL IMMEDIATE');
    await admin.query('DELETE FROM hon.principal_role_grants WHERE principal_id=ANY($1::uuid[])',[principals()]);
    await admin.query('DELETE FROM hon.hq_operator_grants WHERE principal_id=$1',[hq.id]);
    await admin.query('DELETE FROM hon.role_permissions WHERE organization_id=ANY($1::uuid[])',[orgs.map(o=>o.id)]);
    await admin.query('DELETE FROM hon.roles WHERE organization_id=ANY($1::uuid[])',[orgs.map(o=>o.id)]);
    await admin.query('DELETE FROM hon.organization_entitlements WHERE organization_id=ANY($1::uuid[])',[orgs.map(o=>o.id)]);
    await admin.query('DELETE FROM hon.schools WHERE organization_id=ANY($1::uuid[])',[orgs.map(o=>o.id)]);
    await admin.query('DELETE FROM hon.organizations WHERE id=ANY($1::uuid[])',[orgs.map(o=>o.id)]);
    await admin.query('DELETE FROM hon.principals WHERE id=ANY($1::uuid[])',[principals()]);
    // Only this proof's own users: other proofs on the shared fixture use the same 'st-' subject prefix.
    await admin.query('DELETE FROM hon.users WHERE id=ANY($1::uuid[])',[[hq.user,...orgs.map(o=>o.user)]]);
    await admin.query('COMMIT');
  } catch(e){await admin.query('ROLLBACK');console.error('identity cleanup skipped:',e.message);}
}
// Synthetic organizations: one purchaser on the first school, plus `extra` more schools (locations) of the same organization.
async function makeOrg(label,extra=0,extraStatus='ACTIVE'){
  const o={label,id:K(),school:K(),role:K(),principal:K(),user:K(),subject:'st-'+K(),schools:[]};
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'ST SYNTHETIC')",[o.user,o.subject,o.user+'@example.test']);
  await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER','ST SYNTHETIC',true)",[o.principal,o.user]);
  await admin.query("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'ST SYNTHETIC','ST SYNTHETIC')",[o.id]);
  for(const id of [o.school,...Array.from({length:extra},()=>K())]){
    await admin.query("INSERT INTO hon.schools(id,organization_id,name,slug,timezone,status) VALUES($1,$2,'ST SYNTHETIC',$3,'UTC',$4)",[id,o.id,'st-'+id,id===o.school?'ACTIVE':extraStatus]);
    o.schools.push(id);
  }
  await admin.query("INSERT INTO hon.organization_entitlements(organization_id,tier,status) VALUES($1,'COMPLETE','SUSPENDED')",[o.id]);
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'OWNER','ST synthetic owner',true)",[o.role,o.id]);
  await admin.query("INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,'billing.hon.purchase'),($1,$2,'billing.hon.view')",[o.role,o.id]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 day')",[o.id,o.school,o.principal,o.role]);
  await admin.query("INSERT INTO hon.saas_access_states(organization_id,state,reason,version,changed_by_principal_id,created_at,updated_at) VALUES($1,'AWAITING_FIRST_PAYMENT','AWAITING_INITIAL_PAYMENT',1,$2,clock_timestamp(),clock_timestamp())",[o.id,hq.id]);
  await admin.query('COMMIT');orgs.push(o);return o;
}
const addLocation=async o=>{const id=K();await admin.query("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,'ST SYNTHETIC',$3,'UTC')",[id,o.id,'st-'+id]);o.schools.push(id);return id;};
const evt=()=>'evt_'+K().replaceAll('-','_');
const base=new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth(),new Date().getUTCDate()-1));
const plusMonths=(from,months)=>{const d=new Date(from),day=d.getUTCDate();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+months);d.setUTCDate(Math.min(day,new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate()));return d.toISOString();};
const P={MONTHLY:[base.toISOString(),plusMonths(base,1)],ANNUAL:[base.toISOString(),plusMonths(base,12)]};
const paid=(b,amountMinor=b.requirements.lockedPriceMinor)=>{const iv=P[b.requirements.billingInterval],eventId=evt();return {provider:'STRIPE_SIMULATED',mode:'TEST',eventId,eventType:'invoice.paid',bindingId:b.bindingId,
  accountReference:b.providerAccountReference,subscriptionReference:b.providerSubscriptionReference,scheduleReference:b.providerScheduleReference,
  invoiceReference:'fake_invoice_'+eventId.slice(4).toLowerCase(),relatedInvoiceReference:null,coveredPeriod:{startsAt:iv[0],endsAt:iv[1]},amountMinor,currency:'USD',occurredAt:new Date().toISOString()};};
const ingest=async e=>schedules.ingestVerifiedTestEvidence(e,await digest(e));
async function generate(o,s){
  const preview=await pricing.preview(o.subject,o.school,s.scheduleId);
  const acceptance=(await pricing.accept(o.subject,o.school,acceptanceInput(preview),K())).acceptance;
  return (await generations.record(o.subject,o.school,generationInput(acceptance),K())).generation;
}
const bindInput=(g,expected)=>({generationId:g.generationId,generationDigest:g.generationDigest,confirmation:c.SAAS_SCHEDULE_BINDING_CONFIRMATION,
  ...(expected===undefined?{}:{expectedLockedPriceMinor:expected})});
const start=(o,g,expected)=>schedules.start(o.subject,o.school,bindInput(g,expected),K()).then(r=>r.binding);
const bindings=async o=>(await row('SELECT count(*)::int n FROM hon.saas_schedule_bindings WHERE organization_id=$1',[o.id])).n;
const lifetimeOffer=(kind,priceMinor,saleLimit)=>({offerCode:kind,offerKind:kind,displayName:kind,priceMinor,
  salesOpensAt:new Date(Date.now()-3600_000).toISOString(),salesClosesAt:null,eligibility:'ANY_ACTIVE_ORGANIZATION',saleLimit,
  priceLock:'NONE',priceLockMonths:null,annualRenewal:null,plannedMonthlyPremiumCredits:12000,aiFairUseReference:'SYNTHETIC_FAIR_USE_V1',
  refundWindowDays:30,cancellationTiming:null});
// 0827: the owner's Done With You plan (David 2027-01-01): a second REGULAR_MONTHLY offer of its own plan with 24,000 credits.
// The other offers share the plan name 'HON OS' (0697/0707), so each plan's terms are found by its own name.
const dwyOffer={...pricingOffers()[0],offerCode:'DWY_MONTHLY',displayName:'HON OS Done With You',priceMinor:49700,plannedMonthlyPremiumCredits:24000};

await Promise.all([admin,restricted].map(x=>x.connect()));
try {
  assert.equal((await row("SELECT shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()")).marker,'HON disposable Champions Club validation');
  assert.deepEqual(await row("SELECT status,mutations_enabled FROM hon.saas_access_program"),{status:'INACTIVE',mutations_enabled:false});
  for(const t of tables)assert.equal((await row('SELECT count(*)::int n FROM hon.'+t)).n,0,'dedicated empty fixture required: '+t);
  await verifySaasBillingSecurity(admin,'hon_champions_runtime');

  // ---------- 1. the owner's prices, private and never changed ----------
  assert.deepEqual((await admin.query('SELECT offer_kind,price_minor FROM hon.saas_extra_location_prices ORDER BY offer_kind')).rows,
    [{offer_kind:'FOUNDER_ANNUAL',price_minor:118200},{offer_kind:'FOUNDER_MONTHLY',price_minor:15760},{offer_kind:'REGULAR_ANNUAL',price_minor:165900},{offer_kind:'REGULAR_MONTHLY',price_minor:19700}]);
  for(const q of ["UPDATE hon.saas_extra_location_prices SET price_minor=100","DELETE FROM hon.saas_extra_location_prices","TRUNCATE hon.saas_extra_location_prices"])
    await sqlDeny(admin.query(q),'42501');
  await sqlDeny(admin.query("INSERT INTO hon.saas_extra_location_prices(offer_kind,effective_from,price_minor,decision_reference,recorded_at) VALUES('LIFETIME',now(),100,'x x',now())"),'23514');
  for(const q of ['SELECT * FROM hon.saas_extra_location_prices',"SELECT hon.saas_extra_location_price('REGULAR_MONTHLY',now())",'SELECT hon.saas_location_count(gen_random_uuid())',
    'SELECT * FROM hon.saas_creative_schedule_window(gen_random_uuid(),now())',"SELECT hon.saas_creative_window_unopened(gen_random_uuid(),'{}'::jsonb,now())"])
    await sqlDeny(restricted.query(q),'42501');
  passed('the four recurring extra-location prices are seeded exactly ($197/$1,659; founder $157.60/$1,182), never change, take no lifetime kind, and the runtime cannot read them or run the helpers');

  // ---------- setup ----------
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'ST SYNTHETIC')",[hq.user,hq.subject,hq.user+'@example.test']);
  await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER','ST SYNTHETIC',true)",[hq.id,hq.user]);
  await admin.query("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '1 hour')",[hq.id]);
  await admin.query('COMMIT');
  await payments.setPaymentProgram(hq.subject,{action:'ENABLE_TEST_MODE',expectedVersion:1,provider:'STRIPE_SIMULATED',testTaxReference:'ST 0811 TAX',authorizationReference:'ST 0811 AUTHORIZATION'},K());
  const d=await billing.createOfferSetDraft(hq.subject,{basedOnSetId:null,termsReference:'SYNTHETIC_ST_TERMS_V1',founderTotalLimit:50,offers:[...pricingOffers(Object.fromEntries(['REGULAR_MONTHLY','REGULAR_ANNUAL','FOUNDER_MONTHLY','FOUNDER_ANNUAL'].map(k=>[k,{displayName:'HON OS'}]))),{...lifetimeOffer('LIFETIME',357600,20),displayName:'HON OS'},dwyOffer]},K());
  const set=(await billing.publishOfferSet(hq.subject,d.set.setId,{expectedRevision:d.set.revision,previewDigest:d.preview.previewDigest,approval:c.SAAS_HON_OS_OFFER_PUBLISH_APPROVAL},K())).set;
  const byKind=Object.fromEntries(set.offers.filter(o=>o.offerCode===o.offerKind).map(o=>[o.offerKind,o])),S={};
  for(const kind of ['REGULAR_MONTHLY','REGULAR_ANNUAL','FOUNDER_MONTHLY','FOUNDER_ANNUAL','LIFETIME'])S[kind]=(await pricing.record(hq.subject,scheduleInput(byKind[kind],byKind[kind],0),K())).schedule;
  const dwy=set.offers.find(o=>o.offerCode==='DWY_MONTHLY');S.DWY=(await pricing.record(hq.subject,scheduleInput(dwy,dwy,0),K())).schedule;

  // ---------- 2. the purchaser's read ----------
  const single=await makeOrg('single'),group=await makeOrg('group',2),archived=await makeOrg('archived',1,'ARCHIVED');
  const read=o=>schedules.readLocationPricing(o.subject,o.school);
  const gr=await read(group);
  assert.deepEqual([gr.schoolId,gr.locationCount,gr.extraLocationCount],[group.school,3,2]);
  assert.deepEqual(gr.extraLocationPrices,[{offerKind:'REGULAR_MONTHLY',priceMinor:19700},{offerKind:'REGULAR_ANNUAL',priceMinor:165900},{offerKind:'FOUNDER_MONTHLY',priceMinor:15760},{offerKind:'FOUNDER_ANNUAL',priceMinor:118200}]);
  assert.equal(c.saasLocationTotalMinor(gr,'REGULAR_MONTHLY',24900),64300);assert.equal(c.saasLocationTotalMinor(gr,'LIFETIME',357600),null);
  assert.deepEqual([(await read(single)).locationCount,(await read(single)).extraLocationCount],[1,0]);
  assert.deepEqual([(await read(archived)).locationCount,(await read(archived)).extraLocationCount],[1,0]);
  await deny(()=>schedules.readLocationPricing(single.subject,group.school),403);
  await deny(()=>schedules.readLocationPricing(single.subject,'not-a-uuid'),400);
  passed('the school purchaser reads the active location count and each extra-location price; an archived location is not counted; another organization is refused');

  // ---------- 3. one location: exactly as before ----------
  const bS=await start(single,await generate(single,S.REGULAR_MONTHLY));
  assert.equal(bS.requirements.lockedPriceMinor,24900);assert.equal('locations' in bS.requirements,false);
  const stored=await row('SELECT requirements r,requirements_digest d FROM hon.saas_schedule_bindings WHERE id=$1',[bS.bindingId]);
  assert.equal(stored.d,await digest(stored.r));assert.equal(Object.keys(stored.r).length,24);
  // A single school may confirm its price, but only the right one.
  const one=await makeOrg('one');
  const gOne=await generate(one,S.REGULAR_MONTHLY);
  await deny(()=>start(one,gOne,19700),422,'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED');
  assert.equal(await bindings(one),0);
  assert.equal((await start(one,gOne,24900)).requirements.lockedPriceMinor,24900);
  const bA=await start(archived,await generate(archived,S.REGULAR_MONTHLY));assert.equal(bA.requirements.lockedPriceMinor,24900);
  passed('a one-location school binds with the same requirement keys, digest and price as before 0811; a confirmed price must be its own');

  // ---------- 4. a group is bound only at the total it was shown ----------
  const gG=await generate(group,S.REGULAR_MONTHLY);
  await deny(()=>start(group,gG),422,'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED');
  await deny(()=>start(group,gG,24900),422,'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED');
  await deny(()=>start(group,gG,64301),422,'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED');
  await deny(()=>schedules.start(group.subject,group.school,{...bindInput(gG,64300),expectedLockedPriceMinor:'64300'},K()),400,'INVALID_SAAS_INPUT');
  assert.equal(await bindings(group),0);
  assert.equal((await row("SELECT count(*)::int n FROM hon.saas_requests WHERE actor_principal_id=$1 AND operation='saas.schedule_binding.start'",[group.principal])).n,0);
  const bG=await start(group,gG,64300);
  assert.equal(bG.requirements.lockedPriceMinor,64300);
  assert.deepEqual(bG.requirements.locations,{count:3,extraCount:2,basePriceMinor:24900,extraLocationPriceMinor:19700});
  const sg=await row('SELECT requirements r,requirements_digest d FROM hon.saas_schedule_bindings WHERE id=$1',[bG.bindingId]);
  assert.equal(sg.d,await digest(sg.r));assert.deepEqual(c.validateSaasScheduleRequirements(sg.r).locations,bG.requirements.locations);
  // Exact replay returns the same binding.
  passed('a group binding needs expectedLockedPriceMinor equal to first location + each extra ($249 + 2 x $197 = $643); missing, short, over or mistyped totals record nothing (no request claim)');

  // ---------- 5. founder discount on every location; yearly prices ----------
  const fm=await makeOrg('founder-monthly',1),fy=await makeOrg('founder-annual',1),ry=await makeOrg('regular-annual',3);
  const bFm=await start(fm,await generate(fm,S.FOUNDER_MONTHLY),19920+15760);
  assert.deepEqual([bFm.requirements.lockedPriceMinor,bFm.requirements.locations.extraLocationPriceMinor],[35680,15760]);
  const bFy=await start(fy,await generate(fy,S.FOUNDER_ANNUAL),149400+118200);
  assert.deepEqual([bFy.requirements.lockedPriceMinor,bFy.requirements.billingInterval],[267600,'ANNUAL']);
  const bRy=await start(ry,await generate(ry,S.REGULAR_ANNUAL),209700+3*165900);
  assert.deepEqual(bRy.requirements.locations,{count:4,extraCount:3,basePriceMinor:209700,extraLocationPriceMinor:165900});
  passed('founder plans charge the founder price for every location ($199.20 + $157.60 a month; $1,494 + $1,182 a year); a regular yearly group pays $2,097 + $1,659 per extra location');

  // ---------- 6. lifetime groups and late-added locations are refused ----------
  const lt=await makeOrg('lifetime',1);
  const gLt=await generate(lt,S.LIFETIME);
  await deny(()=>start(lt,gLt,357600),422,'SAAS_LOCATION_PRICE_UNAVAILABLE');
  await deny(()=>start(lt,gLt),422,'SAAS_LOCATION_PRICE_UNAVAILABLE');
  assert.equal(await bindings(lt),0);
  // A location added after the purchaser read one location: the shown total no longer matches, nothing is bound.
  const late=await makeOrg('late');assert.equal((await read(late)).extraLocationCount,0);
  const gL=await generate(late,S.REGULAR_MONTHLY);await addLocation(late);
  await deny(()=>start(late,gL,24900),422,'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED');assert.equal(await bindings(late),0);
  assert.equal((await start(late,gL,44600)).requirements.lockedPriceMinor,44600);
  passed('a lifetime purchase for a group is refused (no lifetime extra-location price yet); a location added after the price was read is refused until the new total is confirmed');

  // ---------- 7. every payment must be the group total ----------
  const short=await makeOrg('short',1),bShort=await start(short,await generate(short,S.REGULAR_MONTHLY),44600);
  const r1=await ingest(paid(bShort,24900));
  assert.deepEqual([r1.outcome,(await row('SELECT status,status_reason FROM hon.saas_schedule_bindings WHERE id=$1',[bShort.bindingId]))],['NEEDS_REVIEW',{status:'NEEDS_REVIEW',status_reason:'AMOUNT_MISMATCH'}]);
  await setAccessProgram(true);
  let rG,rS,rFy,rH,rD;const dwyOrg=await makeOrg('done-with-you'),bD=await start(dwyOrg,await generate(dwyOrg,S.DWY));assert.equal(bD.requirements.lockedPriceMinor,49700);
  try { rG=await ingest(paid(bG));rS=await ingest(paid(bS));rFy=await ingest(paid(bFy));rD=await ingest(paid(bD)); } finally { await setAccessProgram(false); }
  assert.equal(rD.outcome,'APPLIED');
  assert.deepEqual([rG.outcome,rG.billingStatus,rG.access.accessActivation],['APPLIED','ACTIVE','APPLIED'],JSON.stringify(rG));
  assert.deepEqual([rS.outcome,rS.access.accessActivation,rFy.outcome],['APPLIED','APPLIED','APPLIED']);
  assert.equal((await row('SELECT amount_minor FROM hon.saas_schedule_paid_periods WHERE binding_id=$1',[bG.bindingId])).amount_minor,64300);
  // A paid group with paid access held off (program INACTIVE) records the payment but gets no access.
  const held=await makeOrg('held',1),bH=await start(held,await generate(held,S.REGULAR_MONTHLY),44600);rH=await ingest(paid(bH));
  assert.equal(rH.outcome,'APPLIED');assert.notEqual(rH.access.accessActivation,'APPLIED');
  passed('a payment of one location on a group plan goes to review (AMOUNT_MISMATCH); the group total is applied and turns paid access on only with the paid-access program');

  // ---------- 8. each location gets its own monthly creative credits ----------
  const open=async(school,o)=>{await admin.query('BEGIN');try{await admin.query('SELECT hon.saas_creative_lock_wallet($1,clock_timestamp())',[school]);
    const l=(await admin.query('SELECT hon.saas_creative_open_window($1,$2,clock_timestamp()) l',[school,o.principal])).rows[0].l;await admin.query('COMMIT');return l;}catch(e){await admin.query('ROLLBACK');throw e;}};
  const lot=id=>row('SELECT school_id,lot_kind,credits,binding_id,subscription_id,window_index,window_start,window_end,expires_at FROM hon.saas_creative_lots WHERE id=$1',[id]);
  assert.equal(await open(group.schools[0],group),null,'program off: nothing');
  await setCreativeProgram(true);
  const lots=[];
  for(const school of group.schools){
    const e=(await row('SELECT hon.saas_creative_eligibility($1,clock_timestamp()) e',[school])).e;
    assert.deepEqual([e.eligible,e.subscriptionId,e.window.startsAt],[true,null,P.MONTHLY[0]]);
    assert.equal((await row('SELECT hon.saas_creative_window_unopened($1,hon.saas_creative_eligibility($1,clock_timestamp()),clock_timestamp()) u',[school])).u,true);
    const id=await open(school,group);lots.push(id);
    const l=await lot(id);
    assert.deepEqual([l.school_id,l.lot_kind,l.credits,l.binding_id,l.subscription_id,l.window_index,l.window_start.toISOString(),l.window_end.toISOString()],
      [school,'INCLUDED_MONTHLY',12000,bG.bindingId,null,0,P.MONTHLY[0],P.MONTHLY[1]]);
    assert.equal(await open(school,group),id,'one grant per window');
    assert.equal((await row('SELECT hon.saas_creative_window_unopened($1,hon.saas_creative_eligibility($1,clock_timestamp()),clock_timestamp()) u',[school])).u,false);
    assert.equal((await row("SELECT sum(credits)::int n FROM hon.saas_creative_ledger WHERE lot_id=$1 AND entry_kind='GRANT'",[id])).n,12000);
  }
  assert.equal(new Set(lots).size,3);
  // A location added later gets its own credits too (its billing change is piece 2).
  const added=await addLocation(group);const la=await lot(await open(added,group));assert.deepEqual([la.credits,la.binding_id],[12000,bG.bindingId]);
  // A yearly plan gets one month at a time; a single school gets its own; unpaid, held or reviewed plans get none.
  const ly=await lot(await open(fy.school,fy));
  assert.deepEqual([ly.credits,ly.window_start.toISOString(),ly.window_end.toISOString()],[12000,P.ANNUAL[0],P.MONTHLY[1]]);
  assert.equal((await lot(await open(single.school,single))).credits,12000);
  // 0827: a Done With You school gets its plan's 24,000 (and sees them due before the lot exists); the others keep 12,000.
  const due=school=>row('SELECT hon.saas_creative_included_credits($1,hon.saas_creative_eligibility($1,clock_timestamp()),clock_timestamp()) n',[school]).then(r=>r.n);
  assert.equal(await due(dwyOrg.school),24000);assert.equal(await due(single.school),12000);
  const ld=await lot(await open(dwyOrg.school,dwyOrg));assert.deepEqual([ld.credits,ld.binding_id],[24000,bD.bindingId]);
  assert.equal((await row("SELECT sum(credits)::int n FROM hon.saas_creative_ledger WHERE lot_id=(SELECT id FROM hon.saas_creative_lots WHERE binding_id=$1) AND entry_kind='GRANT'",[bD.bindingId])).n,24000);
  assert.equal(await due(dwyOrg.school),24000,'the amount stays the plan amount after the grant');
  assert.equal((await row('SELECT hon.saas_binding_plan_credits($1,clock_timestamp()) n',[bG.bindingId])).n,12000,'a 12,000 plan never drops below the program');
  for(const q of ['SELECT hon.saas_binding_plan_credits(gen_random_uuid(),now())',"SELECT hon.saas_creative_included_credits(gen_random_uuid(),'{}'::jsonb,now())"])await sqlDeny(restricted.query(q),'42501');
  for(const [o,why] of [[held,'paid access off'],[short,'plan in review'],[fm,'not paid yet']]){
    assert.equal(await open(o.school,o),null,why);
    assert.equal((await row('SELECT hon.saas_creative_eligibility($1,clock_timestamp()) e',[o.school])).e.eligible,false,why);
  }
  // The lot shape is enforced: an included lot cites exactly one of a subscription or a binding.
  await sqlDeny(admin.query("INSERT INTO hon.saas_creative_lots(school_id,organization_id,lot_kind,credits,binding_id,subscription_id,window_index,window_start,window_end,expires_at,granted_by_principal_id,granted_at) SELECT school_id,organization_id,lot_kind,credits,binding_id,gen_random_uuid(),9,window_start,window_end,expires_at,granted_by_principal_id,granted_at FROM hon.saas_creative_lots WHERE id=$1",[lots[0]]),'23514');
  await sqlDeny(admin.query("INSERT INTO hon.saas_creative_lots(school_id,organization_id,lot_kind,credits,binding_id,window_index,window_start,window_end,expires_at,granted_by_principal_id,granted_at) SELECT school_id,organization_id,lot_kind,credits,binding_id,window_index,window_start,window_end,expires_at,granted_by_principal_id,granted_at FROM hon.saas_creative_lots WHERE id=$1",[lots[0]]),'23505');
  await setCreativeProgram(false);
  passed('every active location of a paid group plan gets its own 12,000 included creative credits for the month (one grant per location and window, a later location too); yearly plans get monthly windows; held, reviewed or unpaid plans get none; a lot cites one subscription or one binding; 0827 a Done With You plan ($497, 24,000 planned credits) gets 24,000 a month, shown due before the grant, and the runtime cannot run the helpers');

  // ---------- 9. exact 011 section with this fixture's runtime role ----------
  const verify=await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
  const section=verify.split('-- Extra-location billing exact verification (0811)')[1]?.split('-- End extra-location billing exact verification.')[0];
  assert(section);await admin.query(section.replace(/^[^\n]*\n[^\n]*\n/,'').replaceAll('hon_runtime','hon_champions_runtime'));
  await verifySaasBillingSecurity(admin,'hon_champions_runtime');
  passed('the 0811 exact 011 section and the SaaS security verifier pass');
  console.log(`PASS 0811 location billing: ${groups} groups`);
} finally {
  await cleanup().catch(e=>console.error('cleanup failed',e));
  await Promise.all([admin,restricted].map(x=>x.end()));
  await database.onModuleDestroy?.();
}
