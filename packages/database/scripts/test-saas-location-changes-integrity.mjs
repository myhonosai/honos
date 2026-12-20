import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID as K } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pricingOffers, scheduleInput, acceptanceInput } from './price-acceptance-fixture.mjs';
import { generationInput } from './subscription-generation-fixture.mjs';
import { verifySaasBillingSecurity } from './saas-billing-security.mjs';

// 0812: the school's owner adds or closes a location after subscribing; the next renewal must be the new total. Fixed disposable local fixture only: synthetic organizations, the deterministic fake schedule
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
const orgs=[];const people=[];const principals=()=>[hq.id,...orgs.map(o=>o.principal),...people.map(x=>x.principal)];
const tables=['saas_schedule_location_changes','saas_lifetime_switches','saas_schedule_credit_uses','saas_schedule_welcome_credits','saas_lifetime_sales','saas_founder_allocations','saas_paid_review_resolutions','saas_access_transitions','saas_access_states','saas_schedule_reconciliations','saas_schedule_paid_periods','saas_schedule_provider_events','saas_schedule_bindings','saas_subscription_generations','saas_price_acceptances','saas_price_schedules'];
const creativeTables=['saas_creative_ledger','saas_creative_reservations','saas_creative_lots','saas_creative_wallets'];
const row=async(q,p)=>(await admin.query(q,p)).rows[0];let groups=0;const passed=s=>console.log('PASS 0812 '+(++groups)+': '+s);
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
  ?"UPDATE hon.saas_creative_program SET status='ACTIVE',version=2,authorization_reference='ST 0812 PROOF',changed_by_principal_id=$1,changed_at=clock_timestamp()"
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
    await admin.query('ALTER TABLE hon.school_primary_owners DISABLE TRIGGER USER');
    await admin.query('DELETE FROM hon.school_primary_owners WHERE organization_id=ANY($1::uuid[])',[orgs.map(o=>o.id)]);
    await admin.query('ALTER TABLE hon.school_primary_owners ENABLE TRIGGER USER');
    for(const t of ['organization_group_owner_grants','organization_group_owners','school_owner_invitations']){await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
      await admin.query(`DELETE FROM hon.${t} WHERE organization_id=ANY($1::uuid[])`,[orgs.map(o=>o.id)]);await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);}
    await admin.query('DELETE FROM hon.principal_role_grants WHERE principal_id=ANY($1::uuid[])',[principals()]);
    await admin.query('DELETE FROM hon.hq_operator_grants WHERE principal_id=$1',[hq.id]);
    await admin.query('DELETE FROM hon.role_permissions WHERE organization_id=ANY($1::uuid[])',[orgs.map(o=>o.id)]);
    await admin.query('DELETE FROM hon.roles WHERE organization_id=ANY($1::uuid[])',[orgs.map(o=>o.id)]);
    await admin.query('DELETE FROM hon.organization_entitlements WHERE organization_id=ANY($1::uuid[])',[orgs.map(o=>o.id)]);
    for(const t of ['outbox_events','audit_events']){await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
      await admin.query(`DELETE FROM hon.${t} WHERE organization_id=ANY($1::uuid[])`,[orgs.map(o=>o.id)]);await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);}
    await admin.query('DELETE FROM hon.schools WHERE organization_id=ANY($1::uuid[])',[orgs.map(o=>o.id)]);
    await admin.query('DELETE FROM hon.organizations WHERE id=ANY($1::uuid[])',[orgs.map(o=>o.id)]);
    await admin.query('DELETE FROM hon.principals WHERE id=ANY($1::uuid[])',[principals()]);
    // Only this proof's own users: other proofs on the shared fixture use the same 'st-' subject prefix.
    await admin.query('DELETE FROM hon.users WHERE id=ANY($1::uuid[])',[[hq.user,...orgs.map(o=>o.user),...people.map(x=>x.user)]]);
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
// One more person in an organization with the owner role at the given schools (purchaser there).
async function makePerson(o,schools){
  const x={principal:K(),user:K(),subject:'st-'+K(),school:schools[0]};people.push(x);
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'ST SYNTHETIC')",[x.user,x.subject,x.user+'@example.test']);
  await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER','ST SYNTHETIC',true)",[x.principal,x.user]);
  await grant(o,x.principal,schools);return x;
}
const grant=async(o,principal,schools)=>{for(const s of schools)await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 day')",[o.id,s,principal,o.role]);};
// A live group owner (0745) of the organization; the invitation row is only the membership's required evidence.
async function makeGroupOwner(o,principal){
  const inv=K();
  await admin.query("INSERT INTO hon.school_owner_invitations(id,organization_id,school_id,email,token_hash,created_by,created_at,expires_at,status,scope) VALUES($1,$2,$3,$4,$5,$6,clock_timestamp(),clock_timestamp()+interval '1 day','PENDING','GROUP')",
    [inv,o.id,o.school,inv+'@example.test',(K()+K()).replaceAll('-','').slice(0,64),hq.id]);
  await admin.query("INSERT INTO hon.organization_group_owners(organization_id,principal_id,invitation_id,started_at) VALUES($1,$2,$3,clock_timestamp())",[o.id,principal,inv]);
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

await Promise.all([admin,restricted].map(x=>x.connect()));
try {
  assert.equal((await row("SELECT shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()")).marker,'HON disposable Champions Club validation');
  assert.deepEqual(await row("SELECT status,mutations_enabled FROM hon.saas_access_program"),{status:'INACTIVE',mutations_enabled:false});
  for(const t of tables)assert.equal((await row('SELECT count(*)::int n FROM hon.'+t)).n,0,'dedicated empty fixture required: '+t);
  await verifySaasBillingSecurity(admin,'hon_champions_runtime');

  // ---------- setup ----------
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'ST SYNTHETIC')",[hq.user,hq.subject,hq.user+'@example.test']);
  await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER','ST SYNTHETIC',true)",[hq.id,hq.user]);
  await admin.query("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '1 hour')",[hq.id]);
  await admin.query('COMMIT');
  await payments.setPaymentProgram(hq.subject,{action:'ENABLE_TEST_MODE',expectedVersion:1,provider:'STRIPE_SIMULATED',testTaxReference:'ST 0812 TAX',authorizationReference:'ST 0812 AUTHORIZATION'},K());
  const d=await billing.createOfferSetDraft(hq.subject,{basedOnSetId:null,termsReference:'SYNTHETIC_ST_TERMS_V1',founderTotalLimit:50,offers:[...pricingOffers(),lifetimeOffer('LIFETIME',357600,20)]},K());
  const set=(await billing.publishOfferSet(hq.subject,d.set.setId,{expectedRevision:d.set.revision,previewDigest:d.preview.previewDigest,approval:c.SAAS_HON_OS_OFFER_PUBLISH_APPROVAL},K())).set;
  const byKind=Object.fromEntries(set.offers.map(o=>[o.offerKind,o])),S={};
  for(const kind of ['REGULAR_MONTHLY','REGULAR_ANNUAL','FOUNDER_MONTHLY','FOUNDER_ANNUAL','LIFETIME'])S[kind]=(await pricing.record(hq.subject,scheduleInput(byKind[kind],byKind[kind],0),K())).schedule;

  const R=(q,p)=>restricted.query(q,p).then(r=>r.rows[0]);
  const ask=(o,input,key=K(),school=o.school)=>R('SELECT hon.request_saas_location_change($1,$2,$3::jsonb,$4,$5,$6) r',[o.subject,school,JSON.stringify(input),key,K(),K()]).then(x=>x.r);
  const done=(o,change,outcome,school=o.school)=>R('SELECT hon.complete_saas_location_change($1,$2,$3,$4::jsonb,$5,$6) r',
    [o.subject,school,change,JSON.stringify(outcome.status==='APPLIED'&&!('changedAt' in outcome)?{changedAt:null,...outcome}:outcome),K(),K()]).then(x=>x.r);
  const resume=(o,change,school=o.school)=>R('SELECT hon.resume_saas_location_change($1,$2,$3) r',[o.subject,school,change]).then(x=>x.r);
  const look=o=>R('SELECT hon.read_saas_location_changes($1,$2) r',[o.subject,o.school]).then(x=>x.r);
  const add=(name,total)=>({kind:'ADD',schoolName:name,schoolSlug:'st-'+K().slice(0,8),timezone:'America/Los_Angeles',expectedRecurringTotalMinor:total});
  const close=(id,total)=>({kind:'CLOSE',schoolId:id,expectedRecurringTotalMinor:total});
  const count=async o=>(await row("SELECT count(*)::int n FROM hon.schools WHERE organization_id=$1 AND status='ACTIVE'",[o.id])).n;
  const inEffect=o=>admin.query("UPDATE hon.organization_entitlements SET status='ACTIVE' WHERE organization_id=$1",[o.id]);
  const P2=[plusMonths(base,1),plusMonths(base,2)];
  const renewal=(b,amountMinor)=>({...paid(b,amountMinor),coveredPeriod:{startsAt:P2[0],endsAt:P2[1]}});
  const pay=async(o,kind,total)=>{const b=await start(o,await generate(o,S[kind]),total);await setAccessProgram(true);
    try{assert.equal((await ingest(paid(b))).outcome,'APPLIED');}finally{await setAccessProgram(false);}return b;};

  // ---------- 1. an organization that is not billed yet ----------
  const free=await makeOrg('free');
  await sqlDeny(ask(free,add('Second',null)),'23514');
  await inEffect(free);
  await sqlDeny(ask(free,add('Second',44600)),'23514');
  const f1=await ask(free,add('Second',null));
  assert.deepEqual([f1.change.status,f1.change.billed,f1.change.toCount,f1.provider,await count(free)],['APPLIED',false,2,null,2]);
  assert.equal((await row('SELECT count(*)::int n FROM hon.principal_role_grants WHERE school_id=$1 AND principal_id=$2',[f1.change.schoolId,free.principal])).n,1,'the owner owns the new location');
  const f2=await ask(free,close(f1.change.schoolId,null));
  assert.deepEqual([f2.change.status,await count(free)],['APPLIED',1]);
  assert.equal((await row('SELECT status FROM hon.schools WHERE id=$1',[f1.change.schoolId])).status,'ARCHIVED');
  await sqlDeny(ask(free,close(free.school,null)),'23514');
  passed('an organization without a paying plan adds or closes a location at once (owner owns it; nothing billed; a lapsed one is refused; a total is refused; the last location cannot be closed)');

  // ---------- 2. a paying school adds a location: confirmed total, one change at a time ----------
  const one=await makeOrg('one'),bOne=await pay(one,'REGULAR_MONTHLY',undefined);
  const view=await look(one);
  assert.deepEqual(view.billing,{billingInterval:'MONTHLY',recurringTotalMinor:24900,extraLocationPriceMinor:19700,totalAfterAddMinor:44600,totalAfterCloseMinor:5200});
  assert.equal(view.canChange,true);
  for(const t of [24900,64300,null])await sqlDeny(ask(one,add('Westside',t)),'23514');
  const key=K(),west=add('Westside',44600),a1=await ask(one,west,key);
  assert.deepEqual([a1.change.status,a1.change.recurringTotalMinor,a1.provider.extraCountBefore,a1.provider.extraCountAfter,a1.provider.prorate,a1.provider.basePriceMinor,a1.provider.extraLocationPriceMinor],
    ['PENDING_PROVIDER',44600,0,1,true,24900,19700]);
  assert.equal(a1.provider.scheduleReference,bOne.providerScheduleReference);
  assert.equal((await ask(one,west,key)).change.changeId,a1.change.changeId,'exact replay');
  await sqlDeny(ask(one,add('Eastside',44600),key),'23505');
  await sqlDeny(ask(one,add('Eastside',44600)),'40001');
  assert.equal(await count(one),1,'nothing is created before the provider answers');
  assert.equal((await look(one)).canChange,false);
  const inv='in_'+K().replaceAll('-','').slice(0,20);
  const a2=await done(one,a1.change.changeId,{status:'APPLIED',invoiceReference:inv,proratedAmountMinor:9850});
  assert.deepEqual([a2.change.status,a2.change.proratedAmountMinor,await count(one)],['APPLIED',9850,2]);
  assert.equal((await done(one,a1.change.changeId,{status:'APPLIED',invoiceReference:inv,proratedAmountMinor:9850})).replayed,true);
  await sqlDeny(done(one,a1.change.changeId,{status:'FAILED',failureReason:'PROVIDER_REJECTED'}),'40001');
  assert.equal((await R('SELECT hon.saas_location_change_invoice_known($1,$2) k',[bOne.bindingId,inv])).k,true);
  assert.equal((await R('SELECT hon.saas_location_change_invoice_known($1,$2) k',[bOne.bindingId,'in_other'])).k,false);
  assert.equal((await look(one)).billing.recurringTotalMinor,44600);
  passed('a paying school adds a location only with the confirmed new total ($249 + $197 = $446); the change waits for the provider (nothing created, one at a time), then the location is created and the proration invoice is known');

  // ---------- 3. renewals after the change ----------
  const two=await makeOrg('two'),bTwo=await pay(two,'REGULAR_MONTHLY',undefined);
  const t1=await ask(two,add('North',44600));await done(two,t1.change.changeId,{status:'APPLIED',invoiceReference:null,proratedAmountMinor:null});
  assert.equal((await row('SELECT hon.saas_schedule_effective_locked_price($1,$2::timestamptz) p',[bTwo.bindingId,P.MONTHLY[0]])).p,24900,'the period already paid keeps its price');
  assert.equal((await ingest(renewal(bTwo,44600))).outcome,'APPLIED');
  assert.equal((await ingest(renewal(bOne,24900))).outcome,'NEEDS_REVIEW');
  assert.equal((await row('SELECT status_reason FROM hon.saas_schedule_bindings WHERE id=$1',[bOne.bindingId])).status_reason,'AMOUNT_MISMATCH');
  passed('the next renewal must be the new total ($446 applied); the old single-location amount goes to review (AMOUNT_MISMATCH); the period already paid keeps its price');

  // ---------- 4. closing a location ----------
  const grp=await makeOrg('group',2),bGrp=await pay(grp,'REGULAR_MONTHLY',64300);
  // Review P2-1: a purchaser at one location only cannot close another, add one, read or check again.
  await sqlDeny(ask(grp,close(grp.schools[2],44600)),'42501');await sqlDeny(ask(grp,add('Annex',84000)),'42501');await sqlDeny(look(grp),'42501');
  assert.equal(await count(grp),3);
  await grant(grp,grp.principal,grp.schools.slice(1));
  await sqlDeny(ask(grp,close(grp.school,44600)),'23514');
  const c1=await ask(grp,close(grp.schools[2],44600));
  assert.deepEqual([c1.provider.prorate,c1.provider.extraCountBefore,c1.provider.extraCountAfter,c1.provider.basePriceMinor],[false,2,1,24900]);
  await sqlDeny(done(grp,c1.change.changeId,{status:'APPLIED',invoiceReference:'in_x1',proratedAmountMinor:100}),'22023');
  await done(grp,c1.change.changeId,{status:'APPLIED',invoiceReference:null,proratedAmountMinor:null});
  assert.equal((await row('SELECT status FROM hon.schools WHERE id=$1',[grp.schools[2]])).status,'ARCHIVED');
  assert.equal((await ingest(renewal(bGrp,44600))).outcome,'APPLIED');
  passed('only a purchaser at every location may change them (one location only: refused for close, add and read); closing a location (never the purchasing school) archives it once the provider answers and the next renewal is the lower total ($643 -> $446), no proration invoice');

  // ---------- 5. a failed provider change creates nothing; only the requester completes ----------
  const fl=await makeOrg('failed'),bFl=await pay(fl,'FOUNDER_MONTHLY',undefined);
  const x1=await ask(fl,add('South',19920+15760));
  await sqlDeny(done(one,x1.change.changeId,{status:'FAILED',failureReason:'PAYMENT_FAILED'},one.school),'P0002');
  const x2=await done(fl,x1.change.changeId,{status:'FAILED',failureReason:'PAYMENT_FAILED'});
  assert.deepEqual([x2.change.status,x2.change.failureReason,await count(fl)],['FAILED','PAYMENT_FAILED',1]);
  assert.equal((await ask(fl,add('South',35680))).change.status,'PENDING_PROVIDER','a new request may follow');
  assert.equal((await row('SELECT hon.saas_schedule_effective_locked_price($1,$2::timestamptz) p',[bFl.bindingId,'infinity'])).p,19920);
  passed('a failed provider change creates nothing and changes no price (founder extra $157.60 offered); another organization cannot complete it; a new request may follow');

  // ---------- 6. plans that cannot change ----------
  const rv=await makeOrg('review'),bRv=await start(rv,await generate(rv,S.REGULAR_MONTHLY));await inEffect(rv);
  await sqlDeny(ask(rv,add('X',null)),'23514');
  assert.equal((await ingest(paid(bRv,100))).outcome,'NEEDS_REVIEW');
  await sqlDeny(ask(rv,add('X',44600)),'23514');assert.equal((await look(rv)).canChange,false);
  passed('a checkout in progress or a plan in review keeps its location count');

  // ---------- 7. review P2-1/P2-2: group owner, Check again by another person, count drift, provider time ----------
  const go=await makeOrg('group-owner',1),bGo=await pay(go,'REGULAR_MONTHLY',44600);
  await sqlDeny(look(go),'42501');
  await makeGroupOwner(go,go.principal);
  assert.equal((await look(go)).canChange,true,'a live group owner may change locations without a grant at each one');
  assert.deepEqual((await look(go)).locations.map(l=>[l.activeMembershipCount,l.openAutopayCount]),[[0,0],[0,0]]);
  const g1=await ask(go,add('Harbor',64300));assert.equal(g1.change.status,'PENDING_PROVIDER');
  // The browser lost its key: a second purchaser (owner at every location) checks again by change id from another location.
  const mate=await makePerson(go,go.schools);
  const r1=await resume(mate,g1.change.changeId,go.schools[1]);
  assert.deepEqual([r1.change.changeId,r1.provider.changeKey,r1.provider.extraCountBefore,r1.provider.extraCountAfter],[g1.change.changeId,g1.change.changeId,1,2]);
  const onlyHere=await makePerson(go,[go.school]);
  await sqlDeny(resume(onlyHere,g1.change.changeId),'42501');
  await sqlDeny(resume(one,g1.change.changeId),'P0002');
  const at=(await row('SELECT requested_at FROM hon.saas_schedule_location_changes WHERE id=$1',[g1.change.changeId])).requested_at;
  const changedAt=new Date(at.getTime()+1).toISOString();
  const g2=await done(mate,g1.change.changeId,{status:'APPLIED',changedAt,invoiceReference:null,proratedAmountMinor:null},go.schools[1]);
  assert.deepEqual([g2.change.status,await count(go)],['APPLIED',3]);
  assert.equal((await row('SELECT applied_at FROM hon.saas_schedule_location_changes WHERE id=$1',[g1.change.changeId])).applied_at.toISOString(),changedAt,'applied at the provider time');
  assert.equal((await resume(mate,g1.change.changeId,go.schools[1])).provider,null,'nothing left to send');
  await sqlDeny(done(mate,K(),{status:'APPLIED',changedAt:'not-a-time',invoiceReference:null,proratedAmountMinor:null},go.schools[1]),'22023');
  assert.equal((await ingest(renewal(bGo,64300))).outcome,'APPLIED');
  // HQ adds a location outside this path: billed 1, active 2 -> refused with a reason, never sent to the provider.
  const dr=await makeOrg('drift'),bDr=await pay(dr,'REGULAR_MONTHLY',undefined);const hqAdded=await addLocation(dr);
  await sqlDeny(ask(dr,add('Lake',44600)),'42501');await grant(dr,dr.principal,[hqAdded]);
  await assert.rejects(ask(dr,add('Lake',64300)),e=>e.code==='23514'&&e.message==='SAAS_LOCATION_COUNT_MISMATCH');
  assert.deepEqual([(await look(dr)).countMismatch,(await look(dr)).canChange],[true,false]);
  await admin.query("UPDATE hon.schools SET status='ARCHIVED' WHERE id=$1",[hqAdded]);
  assert.deepEqual([(await look(dr)).countMismatch,(await look(dr)).canChange],[false,true]);
  // The provider's count was changed by someone else: recorded FAILED, nothing created, the organization is free again.
  const d1=await ask(dr,add('Lake',44600));
  const d2=await done(dr,d1.change.changeId,{status:'FAILED',failureReason:'CHANGED_BEFORE_PROVIDER'});
  assert.deepEqual([d2.change.status,d2.change.failureReason,await count(dr),(await look(dr)).canChange],['FAILED','CHANGED_BEFORE_PROVIDER',1,true]);
  assert.equal((await row('SELECT hon.saas_schedule_effective_locked_price($1,$2::timestamptz) p',[bDr.bindingId,'infinity'])).p,24900);
  passed('a live group owner may change locations; Check again by a second purchaser (from another location) finishes a waiting change, a one-location person and another organization cannot; applied_at is the provider time; a count HQ changed is refused (SAAS_LOCATION_COUNT_MISMATCH) until settled; a count changed at the provider records FAILED CHANGED_BEFORE_PROVIDER');

  // ---------- 8. evidence is fixed; the runtime has no table path ----------
  for(const q of ["UPDATE hon.saas_schedule_location_changes SET to_count=to_count","DELETE FROM hon.saas_schedule_location_changes","TRUNCATE hon.saas_schedule_location_changes"])
    await sqlDeny(admin.query(q),'55000');
  for(const q of ['SELECT * FROM hon.saas_schedule_location_changes',"SELECT hon.saas_schedule_effective_locked_price(gen_random_uuid(),now())"])
    await sqlDeny(restricted.query(q),'42501');
  const verify=await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
  const section=verify.split('-- Location change exact verification (0812)')[1]?.split('-- End location change exact verification.')[0];
  assert(section);await admin.query(section.replace(/^[^\n]*\n[^\n]*\n[^\n]*\n/,'').replaceAll('hon_runtime','hon_champions_runtime'));
  await verifySaasBillingSecurity(admin,'hon_champions_runtime');
  passed('change records never change after their outcome and are never deleted; the runtime has no table path; the 0812 exact 011 section and the SaaS security verifier pass');
  console.log(`PASS 0812 location changes: ${groups} groups`);
} finally {
  await cleanup().catch(e=>console.error('cleanup failed',e));
  await Promise.all([admin,restricted].map(x=>x.end()));
  await database.onModuleDestroy?.();
}
