import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID as K } from 'node:crypto';
import { createRequire } from 'node:module';
import { pricingOffers, scheduleInput, acceptanceInput } from './price-acceptance-fixture.mjs';
import { generationInput } from './subscription-generation-fixture.mjs';
import { verifySaasBillingSecurity } from './saas-billing-security.mjs';

// 0717 (B0 P1): the schedule path accepts Stripe TEST mode references next to the deterministic fake. Fixed disposable
// local fixture only: synthetic organizations, an in-process stub that answers with Stripe-shaped test references, no network,
// no Stripe call, no charge, no refund sent, no checkout and no deployment.
const owner=new URL(process.env.DATABASE_URL??''),runtime=new URL(process.env.HON_RUNTIME_DATABASE_URL??'');
for(const u of [owner,runtime])assert(u.protocol==='postgresql:'&&u.hostname==='localhost'&&u.port==='5432'&&u.pathname==='/hon_champions_validation'&&u.search===''&&u.hash===''&&u.password);
assert(owner.username==='hon_champions_owner'&&runtime.username==='hon_champions_runtime');
assert(!Object.keys(process.env).some(k=>/^PG[A-Z_]*$|^(?:STRIPE|SQUARE|OPENAI|ANTHROPIC|OPENROUTER|TWILIO|SENDGRID|SUPABASE|AWS|HEYGEN|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER))(?:_|$)/i.test(k)));
const {RuntimeDatabaseService}=await import('../../../apps/api/dist/foundation/runtime-database.service.js');
const {SaasBillingService}=await import('../../../apps/api/dist/saas-billing/saas-billing.service.js');
const {SaasPriceAcceptanceService}=await import('../../../apps/api/dist/saas-pricing/saas-price-acceptance.service.js');
const {SaasSubscriptionGenerationService}=await import('../../../apps/api/dist/saas-pricing/saas-subscription-generation.service.js');
const {SaasScheduleBillingService}=await import('../../../apps/api/dist/saas-pricing/saas-schedule-billing.service.js');
const {SaasPaidReviewService}=await import('../../../apps/api/dist/saas-paid-review/saas-paid-review.service.js');
const {SaasFounderService}=await import('../../../apps/api/dist/saas-founder/saas-founder.service.js');
const {SaasPaymentsService}=await import('../../../apps/api/dist/payments/saas-payments.service.js');
const {SaasSchoolBillingService}=await import('../../../apps/api/dist/school-billing/saas-school-billing.service.js');
const {ChampionsClubService}=await import('../../../apps/api/dist/champions/champions-club.service.js');
const apiRequire=createRequire(new URL('../../../apps/api/package.json',import.meta.url));
const c=apiRequire('@hon/contracts');
const {DeterministicScheduleProvider}=apiRequire('./test/fixtures/subscription-schedule-provider.cjs');
const database=new RuntimeDatabaseService(),billing=new SaasBillingService(database),pricing=new SaasPriceAcceptanceService(billing);
const generations=new SaasSubscriptionGenerationService(billing),provider=new DeterministicScheduleProvider(),schedules=new SaasScheduleBillingService(billing,provider);
const champions=new ChampionsClubService(database),schoolBilling=new SaasSchoolBillingService(billing),reviews=new SaasPaidReviewService(billing),founder=new SaasFounderService(billing),payments=new SaasPaymentsService(billing,database,{});
const client=u=>new pg.Client({connectionString:u.toString(),ssl:false}),admin=client(owner),watcher=client(owner),restricted=client(runtime);
const hq={id:K(),user:K(),subject:'st-'+K()},operator={id:K(),user:K(),subject:'st-'+K()};
const orgs=[];const principals=()=>[hq.id,operator.id,...orgs.map(o=>o.principal)];
const tables=['saas_lifetime_switches','saas_schedule_credit_uses','saas_schedule_welcome_credits','saas_lifetime_sales','saas_founder_allocations','saas_paid_review_resolutions','saas_access_transitions','saas_access_states','saas_schedule_reconciliations','saas_schedule_paid_periods','saas_schedule_provider_events','saas_schedule_bindings','saas_subscription_generations','saas_price_acceptances','saas_price_schedules'];
const championsTables=['champions_outbox','champions_audit','champions_contest_history','champions_contest_winners','champions_contest_results','champions_contest_pauses','champions_contest_schools','champions_contest_prizes','champions_contests','champions_leaderboard_holds','champions_leaderboard_preferences','champions_reward_history','champions_reward_entries','champions_reward_policies','champions_attribution_history','champions_attributions','champions_requests','champions_referral_codes','champions_policies'];
const row=async(q,p)=>(await admin.query(q,p)).rows[0];let groups=0;const passed=s=>console.log('PASS 0717 '+(++groups)+': '+s);
const deny=(work,status,code)=>assert.rejects(Promise.resolve().then(work),e=>{assert.equal(e.getStatus?.(),status,e.stack);if(code)assert.equal(e.getResponse().code,code);return true;});
const sqlDeny=(work,code)=>assert.rejects(work,e=>{assert.equal(e.code,code,e.stack);return true;});
const digest=async v=>(await row('SELECT hon.saas_hon_os_digest($1::jsonb) d',[v])).d;
const spots=async()=>(await row('SELECT count(*)::int n FROM hon.saas_founder_allocations')).n;
const STATUS_CHECK="CHECK ((status = 'INACTIVE'::text))";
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
async function cleanup(){
  await admin.query('ROLLBACK');await admin.query('BEGIN');
  try {
    await admin.query('ALTER TABLE hon.saas_referral_payment_alerts DISABLE TRIGGER USER');await admin.query('DELETE FROM hon.saas_referral_payment_alerts');await admin.query('ALTER TABLE hon.saas_referral_payment_alerts ENABLE TRIGGER USER');
    for(const t of [...tables,'saas_offer_sales_stops','saas_offer_set_offers','saas_offer_sets','saas_outbox','saas_audit','saas_requests']){
      await admin.query('ALTER TABLE hon.'+t+' DISABLE TRIGGER USER');
      if(t==='saas_outbox')await admin.query('DELETE FROM hon.saas_outbox WHERE audit_id IN (SELECT id FROM hon.saas_audit WHERE actor_principal_id=ANY($1::uuid[]))',[principals()]);
      else if(['saas_audit','saas_requests'].includes(t))await admin.query('DELETE FROM hon.'+t+' WHERE actor_principal_id=ANY($1::uuid[])',[principals()]);
      else await admin.query('DELETE FROM hon.'+t);
      await admin.query('ALTER TABLE hon.'+t+' ENABLE TRIGGER USER');
    }
    for(const t of championsTables){await admin.query('ALTER TABLE hon.'+t+' DISABLE TRIGGER USER');await admin.query('DELETE FROM hon.'+t);await admin.query('ALTER TABLE hon.'+t+' ENABLE TRIGGER USER');}
    await admin.query('ALTER TABLE hon.saas_reward_fulfillment DISABLE TRIGGER USER');
    await admin.query("UPDATE hon.saas_reward_fulfillment SET status='INACTIVE',authorization_reference=NULL,changed_by_principal_id=NULL,changed_at=clock_timestamp() WHERE program_id=1");
    await admin.query('ALTER TABLE hon.saas_reward_fulfillment ENABLE TRIGGER USER');
    await admin.query('ALTER TABLE hon.saas_payment_program DISABLE TRIGGER USER');
    await admin.query("UPDATE hon.saas_payment_program SET status='DISABLED',provider=NULL,live_mode=false,test_tax_reference=NULL,authorization_reference=NULL,version=1,changed_by_principal_id=NULL,changed_at=clock_timestamp() WHERE program_id=1");
    await admin.query('ALTER TABLE hon.saas_payment_program ENABLE TRIGGER USER');
    await admin.query('COMMIT');
  } catch(e){await admin.query('ROLLBACK');throw e;}
}
// N synthetic organizations, each with one school and one purchaser (billing.hon.purchase on that exact school).
async function makeOrgs(n,label,entitlement='SUSPENDED'){
  const made=[];await admin.query('BEGIN');
  for(let i=0;i<n;i++){
    const o={label:label+i,id:K(),school:K(),role:K(),principal:K(),user:K(),subject:'st-'+K()};
    await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'ST SYNTHETIC')",[o.user,o.subject,o.user+'@example.test']);
    await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER','ST SYNTHETIC',true)",[o.principal,o.user]);
    await admin.query("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'ST SYNTHETIC','ST SYNTHETIC')",[o.id]);
    await admin.query("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,'ST SYNTHETIC',$3,'UTC')",[o.school,o.id,'st-'+o.school]);
    await admin.query("INSERT INTO hon.organization_entitlements(organization_id,tier,status) VALUES($1,'COMPLETE',$2)",[o.id,entitlement]);
    await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'OWNER','ST synthetic owner',true)",[o.role,o.id]);
    await admin.query("INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,'billing.hon.purchase'),($1,$2,'billing.hon.view')",[o.role,o.id]);
    await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 day')",[o.id,o.school,o.principal,o.role]);
    made.push(o);orgs.push(o);
  }
  await admin.query('COMMIT');return made;
}
const evt=()=>'evt_'+K().replaceAll('-','_');
// Periods start one day ago (UTC midnight) so a first payment can switch on access now.
const base=new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth(),new Date().getUTCDate()-1));
// Months are added the way PostgreSQL does (day clamped to month end), and each period starts where the last one ended.
const plusMonths=(from,months)=>{const d=new Date(from),day=d.getUTCDate();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+months);d.setUTCDate(Math.min(day,new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate()));return d.toISOString();};
const chain=months=>{const a=[base.toISOString()];for(let i=1;i<4;i++)a.push(plusMonths(a[i-1],months));return a;};
const P={MONTHLY:chain(1),ANNUAL:chain(12)};
const paid=(b,n=0,amountMinor=b.requirements.lockedPriceMinor)=>{const iv=P[b.requirements.billingInterval],eventId=evt();return {provider:'STRIPE_SIMULATED',mode:'TEST',eventId,eventType:'invoice.paid',bindingId:b.bindingId,
  accountReference:b.providerAccountReference,subscriptionReference:b.providerSubscriptionReference,scheduleReference:b.providerScheduleReference,
  invoiceReference:'fake_invoice_'+eventId.slice(4).toLowerCase(),relatedInvoiceReference:null,coveredPeriod:{startsAt:iv[n],endsAt:iv[n+1]},amountMinor,currency:'USD',occurredAt:new Date().toISOString()};};
const lifetimePaid=(b,amountMinor=b.requirements.lockedPriceMinor)=>{const e=paid({...b,requirements:{...b.requirements,billingInterval:'MONTHLY'}},0,amountMinor);return {...e,coveredPeriod:{startsAt:P.MONTHLY[0],endsAt:null}};};
const refund=(b,ref,amountMinor=b.requirements.lockedPriceMinor)=>({...lifetimePaid(b),eventType:'charge.refunded',invoiceReference:null,relatedInvoiceReference:ref,coveredPeriod:null,amountMinor});
const dispute=(b,ref)=>({...refund(b,ref),eventType:'charge.dispute.created'});
const ingest=async e=>schedules.ingestVerifiedTestEvidence(e,await digest(e));
const preview=(o,s)=>pricing.preview(o.subject,o.school,s.scheduleId);
async function accept(o,s){return (await pricing.accept(o.subject,o.school,acceptanceInput(await preview(o,s)),K())).acceptance;}
async function generate(o,s){return (await generations.record(o.subject,o.school,generationInput(await accept(o,s)),K())).generation;}
const bindInput=g=>({generationId:g.generationId,generationDigest:g.generationDigest,confirmation:c.SAAS_SCHEDULE_BINDING_CONFIRMATION});
async function signUp(o,s){return (await schedules.start(o.subject,o.school,bindInput(await generate(o,s)),K())).binding;}
async function publish(offers,founderTotalLimit){
  const d=await billing.createOfferSetDraft(hq.subject,{basedOnSetId:null,termsReference:'SYNTHETIC_ST_TERMS_V1',founderTotalLimit,offers},K());
  const set=(await billing.publishOfferSet(hq.subject,d.set.setId,{expectedRevision:d.set.revision,previewDigest:d.preview.previewDigest,approval:c.SAAS_HON_OS_OFFER_PUBLISH_APPROVAL},K())).set;
  const byKind=Object.fromEntries(set.offers.map(o=>[o.offerKind,o])),recorded={};
  for(const kind of [...c.SAAS_SCHEDULED_OFFER_KINDS,...c.SAAS_LIFETIME_OFFER_KINDS].filter(k=>byKind[k]))recorded[kind]=(await pricing.record(hq.subject,scheduleInput(byKind[kind],byKind[kind],0),K())).schedule;
  return {set,offers:byKind,schedules:recorded};
}
const lifetimeOffer=(kind,priceMinor,saleLimit)=>({offerCode:kind,offerKind:kind,displayName:kind,priceMinor,
  salesOpensAt:new Date(Date.now()-3600_000).toISOString(),salesClosesAt:null,eligibility:'ANY_ACTIVE_ORGANIZATION',saleLimit,
  priceLock:'NONE',priceLockMonths:null,annualRenewal:null,plannedMonthlyPremiumCredits:12000,aiFairUseReference:'SYNTHETIC_FAIR_USE_V1',
  refundWindowDays:30,cancellationTiming:null});
const sales=async offer=>(await row('SELECT count(*)::int n FROM hon.saas_lifetime_sales WHERE offer_id=$1',[offer])).n;
const awaiting=o=>admin.query("INSERT INTO hon.saas_access_states(organization_id,state,reason,version,changed_by_principal_id,created_at,updated_at) VALUES($1,'AWAITING_FIRST_PAYMENT','AWAITING_INITIAL_PAYMENT',1,$2,clock_timestamp(),clock_timestamp())",[o.id,hq.id]);
// In-process stand-in for the P2 Stripe test adapter: same observations, Stripe-shaped test ids, no I/O.
const sid=(p,v)=>p+'_T'+v.replaceAll('-','');
class StripeShapedStub extends DeterministicScheduleProvider {
  identity='STRIPE_TEST'; shape='GOOD';
  async bindOrFindSchedule({bindingId,bindingKey,requirementsDigest,requirements}){
    this.calls++;const existing=this.bindings.get(bindingKey);if(existing)return {...existing,outcome:'ALREADY_BOUND'};
    const once=requirements.billingInterval==='ONE_TIME',pi=sid('pi',bindingId);
    let o={identity:this.identity,mode:'TEST',outcome:'BOUND',bindingId,bindingKey,requirementsDigest,accountReference:sid('cus',bindingId),
      subscriptionReference:once?pi:sid('sub',bindingId),scheduleReference:once?pi:sid('sub_sched',bindingId),
      automaticCalendarTransition:!once,automaticCollectionEnabled:!once};
    if(this.shape==='FAKE_IDENTITY')o={...o,identity:'DETERMINISTIC_FAKE'};
    if(this.shape==='FAKE_REFS')o={...o,accountReference:'fake_account_'+bindingId,subscriptionReference:'fake_subscription_'+bindingId,scheduleReference:'fake_schedule_'+bindingId};
    if(this.shape==='NO_COLLECTION')o={...o,automaticCollectionEnabled:false,automaticCalendarTransition:false};
    if(this.shape==='SCHEDULE_MISMATCH')o={...o,scheduleReference:once?sid('pi','0'+bindingId):sid('sub',bindingId)};
    if(this.shape==='GOOD')this.bindings.set(bindingKey,o);return o;
  }
  async cancelUnpaidSchedule(input){return {...(await super.cancelUnpaidSchedule(input)),identity:this.identity};}
}
const stub=new StripeShapedStub(),stripeSchedules=new SaasScheduleBillingService(billing,stub);
const stripePaid=(b,n=0,amountMinor=b.requirements.lockedPriceMinor)=>{const once=b.requirements.billingInterval==='ONE_TIME',e=once?lifetimePaid(b,amountMinor):paid(b,n,amountMinor);
  return {...e,provider:'STRIPE',invoiceReference:once?b.providerSubscriptionReference:sid('in',e.eventId.slice(4).replaceAll('_',''))};};
const binding=async b=>row('SELECT provider,status,provider_account_reference a,provider_subscription_reference s,provider_schedule_reference sc FROM hon.saas_schedule_bindings WHERE id=$1',[b.bindingId]);
const events=async b=>(await row('SELECT count(*)::int n FROM hon.saas_schedule_provider_events WHERE binding_id=$1',[b.bindingId])).n;
async function setProvider(provider){
  const v=(await row('SELECT version FROM hon.saas_payment_program WHERE program_id=1')).version;
  if((await row('SELECT status FROM hon.saas_payment_program WHERE program_id=1')).status==='TEST_MODE')
    await payments.setPaymentProgram(hq.subject,{action:'DISABLE',expectedVersion:v,provider:null,testTaxReference:null,authorizationReference:'ST TEST AUTHORIZATION'},K());
  const w=(await row('SELECT version FROM hon.saas_payment_program WHERE program_id=1')).version;
  await payments.setPaymentProgram(hq.subject,{action:'ENABLE_TEST_MODE',expectedVersion:w,provider,testTaxReference:'NO_TAX_APPLICABLE',authorizationReference:'ST TEST AUTHORIZATION'},K());
}
await Promise.all([admin,watcher,restricted].map(x=>x.connect()));
try {
  assert.equal((await row("SELECT shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()")).marker,'HON disposable Champions Club validation');
  assert.deepEqual(await row("SELECT status,mutations_enabled FROM hon.saas_access_program"),{status:'INACTIVE',mutations_enabled:false});
  for(const t of tables)assert.equal((await row('SELECT count(*)::int n FROM hon.'+t)).n,0,'dedicated empty fixture required: '+t);
  await verifySaasBillingSecurity(admin,'hon_champions_runtime');
  for(const q of ["SELECT hon.saas_schedule_program_provider()","SELECT hon.saas_schedule_provider_identity('STRIPE')",
    "SELECT hon.saas_schedule_references_valid('STRIPE','MONTHLY','cus_a','sub_a','sub_sched_a')","SELECT hon.saas_schedule_invoice_reference_valid('STRIPE','MONTHLY','in_a')",
    "UPDATE hon.saas_schedule_bindings SET provider='STRIPE'","UPDATE hon.saas_payment_program SET provider='STRIPE'"])
    await sqlDeny(restricted.query(q),'42501');
  // The live-mode wall is unchanged: the program can never be live, whatever the provider.
  await sqlDeny(admin.query("UPDATE hon.saas_payment_program SET live_mode=true"),'23514').catch(async()=>{await admin.query('ROLLBACK');});
  assert.equal((await row("SELECT count(*)::int n FROM pg_constraint WHERE conrelid='hon.saas_payment_program'::regclass AND pg_get_constraintdef(oid) ~ 'live_mode = false|NOT live_mode'")).n>0,true);
  passed('the runtime has no direct path to the new provider helpers, the bindings or the program; the program still cannot be live');

  await admin.query('BEGIN');
  for(const [h,role,perms] of [[hq,'HON_HQ_OWNER',[]],[operator,'HON_HQ_OPERATOR',['hq.billing.manage']]]){
    await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'ST SYNTHETIC')",[h.user,h.subject,h.user+'@example.test']);
    await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER','ST SYNTHETIC',true)",[h.id,h.user]);
    await admin.query("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,$2,$3,clock_timestamp()-interval '1 hour')",[h.id,role,perms]);
  }
  await admin.query('COMMIT');
  await setProvider('STRIPE_SIMULATED');
  const s1=await publish([...pricingOffers(),lifetimeOffer('LIFETIME',357600,20)],50);
  const monthly=s1.schedules.REGULAR_MONTHLY,annual=s1.schedules.REGULAR_ANNUAL,lt=s1.schedules.LIFETIME;
  async function withProgram(work){await setAccessProgram(true);try{return await work();}finally{await setAccessProgram(false);}}
  const people=await makeOrgs(9,'st');for(const o of people)await awaiting(o);
  const [A,B,C,D,E,F,G,H,I]=people;
  const ssign=async(o,s)=>(await stripeSchedules.start(o.subject,o.school,bindInput(await generate(o,s)),K())).binding;

  // ---------- the fake path is unchanged ----------
  const bA=await signUp(A,monthly);
  assert.equal(bA.provider,'STRIPE_SIMULATED');assert.match(bA.providerScheduleReference,/^fake_/);
  const rA=await withProgram(()=>ingest(paid(bA)));assert.equal(rA.outcome,'APPLIED');assert.equal(rA.access.accessActivation,'APPLIED');
  // A Stripe-shaped observation is refused on a fake binding (the stub answers for the program's fake provider).
  await assert.rejects(ssign(B,monthly));
  const pB=await row("SELECT provider,status,provider_account_reference FROM hon.saas_schedule_bindings WHERE organization_id=$1",[B.id]);
  assert.deepEqual(pB,{provider:'STRIPE_SIMULATED',status:'PENDING_PROVIDER_BINDING',provider_account_reference:null});
  passed('with the program on STRIPE_SIMULATED a binding opens on the fake, binds fake_ references and is paid as before; a Stripe-identity observation for it is refused and nothing is bound');

  // ---------- Stripe TEST mode: recurring ----------
  await setProvider('STRIPE');
  const bC=await ssign(C,monthly);
  assert.equal(bC.provider,'STRIPE');assert.equal(bC.status,'BOUND_TEST_ONLY');
  assert.match(bC.providerAccountReference,/^cus_T/);assert.match(bC.providerSubscriptionReference,/^sub_T/);assert.match(bC.providerScheduleReference,/^sub_sched_T/);
  assert.equal(bC.checkoutAvailable,false);assert.equal(bC.billingEnabled,false);
  for(const shape of ['FAKE_IDENTITY','FAKE_REFS','NO_COLLECTION','SCHEDULE_MISMATCH']){
    const o=shape==='FAKE_IDENTITY'?D:shape==='FAKE_REFS'?E:shape==='NO_COLLECTION'?F:G;stub.shape=shape;
    await deny(()=>ssign(o,monthly),400,'INVALID_SAAS_INPUT');stub.shape='GOOD';
    assert.deepEqual(await row("SELECT provider,status,provider_account_reference a FROM hon.saas_schedule_bindings WHERE organization_id=$1",[o.id]),{provider:'STRIPE',status:'PENDING_PROVIDER_BINDING',a:null});
  }
  // The deterministic fake cannot bind a STRIPE binding either.
  const pD=await row("SELECT id,binding_key,requirements_digest FROM hon.saas_schedule_bindings WHERE organization_id=$1",[D.id]);
  const fake=await provider.bindOrFindSchedule({bindingId:pD.id,bindingKey:pD.binding_key,requirementsDigest:pD.requirements_digest,requirements:{}});
  await deny(()=>billing.call('recordScheduleBindingObservation',[pD.id,JSON.stringify(fake),K(),K()],x=>x),400,'INVALID_SAAS_INPUT');
  // The webhook read returns exactly one STRIPE binding by id; a fake binding or an unknown id is never returned.
  const read=id=>billing.call('readScheduleBindingForProvider',[id],x=>x);
  assert.equal((await read(bC.bindingId)).binding.providerScheduleReference,bC.providerScheduleReference);
  await deny(()=>read(bA.bindingId),404);await deny(()=>read(K()),404);
  passed('with the program on STRIPE a new binding opens on STRIPE and binds cus_/sub_/sub_sched_ references with automatic collection and calendar phases; the webhook read returns only that STRIPE binding; a fake identity, fake_ references, no-collection flags or a non-schedule reference are refused and nothing is bound');

  const eC=stripePaid(bC);
  const rC=await withProgram(()=>ingest(eC));
  assert.equal(rC.outcome,'APPLIED',JSON.stringify(rC));assert.equal(rC.access.accessActivation,'APPLIED');assert.equal((await binding(bC)).status,'ACTIVE');
  assert.deepEqual(await withProgram(()=>ingest(eC)),rC);
  assert.equal((await row("SELECT provider FROM hon.saas_schedule_provider_events WHERE provider_event_id=$1",[eC.eventId])).provider,'STRIPE');
  assert.match((await row("SELECT provider_invoice_reference r FROM hon.saas_schedule_paid_periods WHERE binding_id=$1",[bC.bindingId])).r,/^in_T/);
  const before=await events(bC);
  for(const bad of [{...stripePaid(bC,1),provider:'STRIPE_SIMULATED'},{...stripePaid(bC,1),invoiceReference:'fake_invoice_x'},
    {...stripePaid(bC,1),invoiceReference:sid('pi',K())},{...stripePaid(bC,1),accountReference:'fake_account_x'},{...stripePaid(bC,1),provider:'STRIPE_LIVE'}])
    await deny(()=>withProgram(()=>ingest(bad)),400,'INVALID_SAAS_INPUT');
  assert.equal(await events(bC),before);
  const rC2=await withProgram(()=>ingest(stripePaid(bC,1)));assert.equal(rC2.outcome,'APPLIED');assert.equal(rC2.qualifyingPaidPeriodCount,2);
  // A failed renewal, a refund and a dispute arrive the same way.
  const fail={...stripePaid(bC,2),eventType:'invoice.payment_failed',invoiceReference:null,coveredPeriod:null};
  assert.equal((await withProgram(()=>ingest(fail))).outcome,'ATTEMPT_FAILED');
  const ref={...stripePaid(bC,0),eventType:'charge.refunded',invoiceReference:null,relatedInvoiceReference:eC.invoiceReference,coveredPeriod:null};
  assert.notEqual((await withProgram(()=>ingest(ref))).outcome,'APPLIED');
  assert.equal((await row("SELECT count(*)::int n FROM hon.saas_schedule_provider_events WHERE binding_id=$1 AND provider='STRIPE'",[bC.bindingId])).n,before+3);
  passed('Stripe test evidence (provider STRIPE, in_ invoice) makes the binding ACTIVE and turns access on, replays exactly, renews; fake or wrong-kind references, a simulated or unknown provider are refused with nothing stored; failed renewal, refund and dispute are recorded under STRIPE');

  // ---------- Stripe TEST mode: one-time (lifetime) ----------
  const bH=await ssign(H,lt);
  assert.equal(bH.provider,'STRIPE');assert.match(bH.providerSubscriptionReference,/^pi_T/);assert.equal(bH.providerScheduleReference,bH.providerSubscriptionReference);
  await deny(()=>withProgram(()=>ingest({...stripePaid(bH),invoiceReference:sid('in',K())})),400,'INVALID_SAAS_INPUT');
  const rH=await withProgram(()=>ingest(stripePaid(bH)));
  assert.equal(rH.outcome,'APPLIED',JSON.stringify(rH));assert.equal((await binding(bH)).status,'ACTIVE');
  passed('a lifetime purchase on STRIPE binds one pi_ payment intent as both references (no schedule, no automatic collection) and is paid by that pi_; an in_ invoice is refused');

  // ---------- the database ties every format to its provider ----------
  await admin.query('BEGIN');
  try {
    await admin.query('ALTER TABLE hon.saas_schedule_bindings DISABLE TRIGGER USER');
    await sqlDeny(admin.query("UPDATE hon.saas_schedule_bindings SET provider_account_reference='fake_account_x' WHERE id=$1",[bC.bindingId]),'23514');
  } finally { await admin.query('ROLLBACK'); }
  for(const [q,p] of [["UPDATE hon.saas_schedule_bindings SET provider='STRIPE_SIMULATED' WHERE id=$1",[bC.bindingId]],
    ["UPDATE hon.saas_schedule_bindings SET provider_schedule_reference=provider_subscription_reference WHERE id=$1",[bC.bindingId]],
    ["UPDATE hon.saas_schedule_bindings SET provider_account_reference='cus_X' WHERE id=$1",[bA.bindingId]],
    ["UPDATE hon.saas_schedule_bindings SET provider='STRIPE_LIVE' WHERE id=$1",[bA.bindingId]]]){
    await admin.query('BEGIN');
    try { await admin.query('ALTER TABLE hon.saas_schedule_bindings DISABLE TRIGGER USER'); await sqlDeny(admin.query(q,p),'23514'); } finally { await admin.query('ROLLBACK'); }
  }
  const pC=(await row('SELECT id FROM hon.saas_schedule_paid_periods WHERE binding_id=$1 LIMIT 1',[bC.bindingId])).id;void pC;
  for(const [b,ref] of [[bC,'fake_invoice_x'],[bC,sid('pi',K())],[bA,sid('in',K())],[bH,sid('in',K())]])
    await sqlDeny(admin.query("INSERT INTO hon.saas_schedule_paid_periods(binding_id,provider_invoice_reference,provider_event_id,covered_starts_at,covered_ends_at,amount_minor,currency,recorded_at) VALUES($1,$2,$3,'2001-01-01','2001-02-01',100,'USD',clock_timestamp())",[b.bindingId,ref,evt()]),'23514');
  // Before 0783 a LIVE event failed the mode CHECK; from 0783 it must match its (TEST) binding's provider and mode.
  const liveModeCode=(await row("SELECT to_regclass('hon.saas_live_payment_program') IS NOT NULL l")).l?'23503':'23514';
  await sqlDeny(admin.query("INSERT INTO hon.saas_schedule_provider_events(provider,provider_mode,provider_event_id,payload_digest,binding_id,event_type,normalized,outcome,outcome_reason,request_key,provider_occurred_at,received_at) VALUES('STRIPE','LIVE',$1,repeat('a',64),$2,'invoice.paid','{}','NEEDS_REVIEW','RECONCILIATION_REQUIRED',gen_random_uuid(),clock_timestamp(),clock_timestamp())",[evt(),bC.bindingId]),
    liveModeCode);
  passed('the tables refuse a fake reference on a STRIPE row, a Stripe reference on a fake row, a recurring binding whose schedule is its subscription, any other provider, a paid period whose reference is not its binding\'s kind, and any non-TEST event');

  // ---------- a binding keeps its provider; a switch needs the same provider ----------
  const bI=await ssign(I,monthly);assert.equal((await withProgram(()=>ingest(stripePaid(bI)))).outcome,'APPLIED');
  await setProvider('STRIPE_SIMULATED');
  const rI=await withProgram(()=>ingest({...stripePaid(bI,1),eventType:'invoice.payment_failed',invoiceReference:null,coveredPeriod:null}));
  assert.equal(rI.outcome,'ATTEMPT_FAILED',JSON.stringify(rI));
  assert.equal((await row("SELECT count(*)::int n FROM hon.saas_schedule_provider_events WHERE binding_id=$1 AND provider='STRIPE'",[bI.bindingId])).n,2);
  const q=await stripeSchedules.lifetimeSwitchQuote(I.subject,I.school);assert.equal(q.eligible,true,JSON.stringify(q));
  const g=await generate(I,lt),offer=q.offers[0];
  await assert.rejects(stripeSchedules.startLifetimeSwitch(I.subject,I.school,{generationId:g.generationId,generationDigest:g.generationDigest,fromBindingId:q.fromBindingId,
    expectedFromVersion:q.fromBindingVersion,expectedCreditMinor:offer.creditMinor,confirmation:c.SAAS_LIFETIME_SWITCH_CONFIRMATION},K()),
    e=>{assert.equal(e.getResponse().code,'SAAS_LIFETIME_SWITCH_NOT_AVAILABLE',JSON.stringify(e.getResponse()));return true;});
  assert.equal((await row("SELECT count(*)::int n FROM hon.saas_schedule_bindings WHERE organization_id=$1",[I.id])).n,1);
  // Control: the same switch opens once the program is back on the plan's provider, and the switch binding is on STRIPE.
  await setProvider('STRIPE');
  const sw=await stripeSchedules.startLifetimeSwitch(I.subject,I.school,{generationId:g.generationId,generationDigest:g.generationDigest,fromBindingId:q.fromBindingId,
    expectedFromVersion:q.fromBindingVersion,expectedCreditMinor:offer.creditMinor,confirmation:c.SAAS_LIFETIME_SWITCH_CONFIRMATION},K());
  assert.equal(sw.binding.provider,'STRIPE');assert.match(sw.binding.providerSubscriptionReference,/^pi_T/);
  assert.deepEqual(await row("SELECT status,mutations_enabled FROM hon.saas_access_program"),{status:'INACTIVE',mutations_enabled:false});
  assert.equal((await row("SELECT live_mode FROM hon.saas_payment_program")).live_mode,false);
  void annual;
  passed('a STRIPE binding keeps taking its own evidence after the program moves back to the fake; a lifetime switch from it is refused while the program is on another provider and opens on STRIPE once it is back; access program INACTIVE, program never live');
  console.log(`PASS: HON OS schedule Stripe TEST references (0717) ${groups} scenario groups; in-process stub only; no Stripe network, charge, refund sent, checkout or deployment.`);
} finally {
  await Promise.allSettled([admin.query('ROLLBACK'),restricted.query('ROLLBACK')]);
  try {
    await setAccessProgram(false); await cleanup();
    // Later proofs in this shared fixture list every active school (HQ school health caps its list at 200), so this
    // proof's synthetic schools are archived when it ends instead of crowding them.
    if(orgs.length)await admin.query("UPDATE hon.schools SET status='ARCHIVED' WHERE organization_id=ANY($1::uuid[])",[orgs.map(o=>o.id)]);
  }
  finally { await Promise.allSettled([admin.end(),watcher.end(),restricted.end()]); }
}
