import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID as K } from 'node:crypto';
import { createRequire } from 'node:module';
import { pricingOffers, scheduleInput, acceptanceInput } from './price-acceptance-fixture.mjs';
import { generationInput } from './subscription-generation-fixture.mjs';
import { verifySaasBillingSecurity } from './saas-billing-security.mjs';

// 0783 (B1): LIVE mode on the HON OS schedule path behind the HQ owner's live payment program, which starts OFF. Fixed
// disposable local fixture only: synthetic organizations, an in-process stub that answers with Stripe-shaped references, no
// network, no Stripe call, no charge, no refund sent, no checkout and no deployment. "LIVE" here is a label in a throwaway
// database; nothing is ever sent to Stripe.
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
const row=async(q,p)=>(await admin.query(q,p)).rows[0];let groups=0;const passed=s=>console.log('PASS 0783 '+(++groups)+': '+s);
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
    await admin.query('ALTER TABLE hon.saas_live_payment_program DISABLE TRIGGER USER');
    await admin.query("UPDATE hon.saas_live_payment_program SET status='OFF',tuition_status='OFF',paid_access_status='OFF',authorization_reference=NULL,version=1,changed_by_principal_id=NULL,changed_at=clock_timestamp() WHERE program_id=1");
    await admin.query('ALTER TABLE hon.saas_live_payment_program ENABLE TRIGGER USER');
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
  constructor(live=false){super();if(live){this.identity='STRIPE_LIVE';this.mode='LIVE';}}
  async bindOrFindSchedule({bindingId,bindingKey,requirementsDigest,requirements}){
    this.calls++;const existing=this.bindings.get(bindingKey);if(existing)return {...existing,outcome:'ALREADY_BOUND'};
    const once=requirements.billingInterval==='ONE_TIME',pi=sid('pi',bindingId);
    let o={identity:this.identity,mode:this.mode,outcome:'BOUND',bindingId,bindingKey,requirementsDigest,accountReference:sid('cus',bindingId),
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
const liveStub=new StripeShapedStub(true),liveSchedules=new SaasScheduleBillingService(billing,liveStub);
const stripePaid=(b,n=0,amountMinor=b.requirements.lockedPriceMinor)=>{const once=b.requirements.billingInterval==='ONE_TIME',e=once?lifetimePaid(b,amountMinor):paid(b,n,amountMinor);
  return {...e,provider:'STRIPE',mode:b.mode,invoiceReference:once?b.providerSubscriptionReference:sid('in',e.eventId.slice(4).replaceAll('_',''))};};
const binding=async b=>row('SELECT provider,status,provider_account_reference a,provider_subscription_reference s,provider_schedule_reference sc FROM hon.saas_schedule_bindings WHERE id=$1',[b.bindingId]);
const events=async b=>(await row('SELECT count(*)::int n FROM hon.saas_schedule_provider_events WHERE binding_id=$1',[b.bindingId])).n;
async function setProvider(provider){
  const v=(await row('SELECT version FROM hon.saas_payment_program WHERE program_id=1')).version;
  if((await row('SELECT status FROM hon.saas_payment_program WHERE program_id=1')).status==='TEST_MODE')
    await payments.setPaymentProgram(hq.subject,{action:'DISABLE',expectedVersion:v,provider:null,testTaxReference:null,authorizationReference:'ST TEST AUTHORIZATION'},K());
  const w=(await row('SELECT version FROM hon.saas_payment_program WHERE program_id=1')).version;
  await payments.setPaymentProgram(hq.subject,{action:'ENABLE_TEST_MODE',expectedVersion:w,provider,testTaxReference:'NO_TAX_APPLICABLE',authorizationReference:'ST TEST AUTHORIZATION'},K());
}
const liveProgram=async()=>row('SELECT status,version,authorization_reference a FROM hon.saas_live_payment_program WHERE program_id=1');
// The proof drives the owner switch through the live-mode service (its API guard needs a live adapter); the in-process stub
// never makes a network call.
const liveApi=liveSchedules;
const turnLive=async(action,over={})=>liveApi.setLiveProgram(hq.subject,{action,expectedVersion:(await liveProgram()).version,authorizationReference:'ST OWNER OK',
  confirmation:action==='TURN_ON_LIVE'?c.SAAS_LIVE_PAYMENTS_ON_CONFIRMATION:c.SAAS_LIVE_PAYMENTS_OFF_CONFIRMATION,...over},K());
await Promise.all([admin,watcher,restricted].map(x=>x.connect()));
try {
  assert.equal((await row("SELECT shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()")).marker,'HON disposable Champions Club validation');
  assert.deepEqual(await row("SELECT status,mutations_enabled FROM hon.saas_access_program"),{status:'INACTIVE',mutations_enabled:false});
  for(const t of tables)assert.equal((await row('SELECT count(*)::int n FROM hon.'+t)).n,0,'dedicated empty fixture required: '+t);
  await verifySaasBillingSecurity(admin,'hon_champions_runtime');
  assert.deepEqual(await liveProgram(),{status:'OFF',version:1,a:null});
  for(const q of ["SELECT * FROM hon.saas_live_payment_program","UPDATE hon.saas_live_payment_program SET status='LIVE'",
    "INSERT INTO hon.saas_live_payment_program(program_id,status,version,changed_at) VALUES(2,'LIVE',1,now())","DELETE FROM hon.saas_live_payment_program",
    "SELECT hon.saas_live_program_on()","SELECT hon.saas_schedule_program_mode()","SELECT hon.saas_schedule_provider_identity('STRIPE','LIVE')","SELECT hon.saas_live_payment_program_json()"])
    await sqlDeny(restricted.query(q),'42501');
  // Even the table owner cannot skip the version, keep the status, delete or truncate the row.
  for(const q of ["UPDATE hon.saas_live_payment_program SET status='LIVE',authorization_reference='x',changed_by_principal_id=NULL","UPDATE hon.saas_live_payment_program SET version=version+1",
    "DELETE FROM hon.saas_live_payment_program","TRUNCATE hon.saas_live_payment_program"])
    await sqlDeny(admin.query(q),'23514');
  // A LIVE row on the fake provider, or a LIVE row without an owner and authorization, is impossible.
  await admin.query('BEGIN');
  try { await admin.query('ALTER TABLE hon.saas_live_payment_program DISABLE TRIGGER USER');
    await sqlDeny(admin.query("UPDATE hon.saas_live_payment_program SET status='LIVE',version=2"),'23514'); } finally { await admin.query('ROLLBACK'); }
  passed('the live program starts OFF; the runtime has no direct path to it or to the mode helpers; the row cannot be skipped, deleted or set LIVE without an owner and authorization');

  await admin.query('BEGIN');
  for(const [h,role,perms] of [[hq,'HON_HQ_OWNER',[]],[operator,'HON_HQ_OPERATOR',['hq.billing.manage']]]){
    await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'ST SYNTHETIC')",[h.user,h.subject,h.user+'@example.test']);
    await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER','ST SYNTHETIC',true)",[h.id,h.user]);
    await admin.query("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,$2,$3,clock_timestamp()-interval '1 hour')",[h.id,role,perms]);
  }
  await admin.query('COMMIT');
  const people=await makeOrgs(6,'lv');for(const o of people)await awaiting(o);
  const [A,B,C,D,E,F]=people;
  // Nothing is open: the school sees OFF and a sign-up is refused before any provider call.
  assert.equal((await liveApi.readCheckoutMode(A.subject,A.school)).mode,'OFF');
  await setProvider('STRIPE');
  const s1=await publish([...pricingOffers(),lifetimeOffer('LIFETIME',357600,20)],50);
  const monthly=s1.schedules.REGULAR_MONTHLY,lt=s1.schedules.LIFETIME;
  async function withProgram(work){await setAccessProgram(true);try{return await work();}finally{await setAccessProgram(false);}}
  assert.equal((await stripeSchedules.readCheckoutMode(A.subject,A.school)).mode,'TEST');
  // The HQ read is open to the owner and the billing operator; the school purchaser cannot read it.
  const view=await liveApi.readLiveProgram(operator.subject);
  assert.deepEqual([view.program.status,view.program.paidAccessProgram,view.program.cardDataStored,view.apiMode],['OFF','INACTIVE',false,'LIVE']);
  await deny(()=>liveApi.readLiveProgram(A.subject),403);
  // Only the HQ owner turns it on, with the exact phrase and the current version.
  await deny(()=>liveApi.setLiveProgram(operator.subject,{action:'TURN_ON_LIVE',expectedVersion:1,authorizationReference:'ST OWNER OK',confirmation:c.SAAS_LIVE_PAYMENTS_ON_CONFIRMATION},K()),403);
  await deny(()=>liveApi.setLiveProgram(A.subject,{action:'TURN_ON_LIVE',expectedVersion:1,authorizationReference:'ST OWNER OK',confirmation:c.SAAS_LIVE_PAYMENTS_ON_CONFIRMATION},K()),403);
  await deny(()=>liveApi.setLiveProgram(hq.subject,{action:'TURN_ON_LIVE',expectedVersion:1,authorizationReference:'ST OWNER OK',confirmation:'TAKE_REAL_PAYMENTS'},K()),400);
  await deny(()=>liveApi.setLiveProgram(hq.subject,{action:'TURN_ON_LIVE',expectedVersion:7,authorizationReference:'ST OWNER OK',confirmation:c.SAAS_LIVE_PAYMENTS_ON_CONFIRMATION},K()),409);
  await deny(()=>liveApi.setLiveProgram(hq.subject,{action:'TURN_OFF',expectedVersion:1,authorizationReference:'ST OWNER OK',confirmation:c.SAAS_LIVE_PAYMENTS_OFF_CONFIRMATION},K()),409);
  // And never through a test-mode API, whatever the database would allow.
  await deny(()=>stripeSchedules.setLiveProgram(hq.subject,{action:'TURN_ON_LIVE',expectedVersion:1,authorizationReference:'ST OWNER OK',confirmation:c.SAAS_LIVE_PAYMENTS_ON_CONFIRMATION},K()),503,'SAAS_LIVE_PAYMENTS_NOT_CONFIGURED');
  assert.deepEqual(await liveProgram(),{status:'OFF',version:1,a:null});
  const onKey=K(),onBody={action:'TURN_ON_LIVE',expectedVersion:1,authorizationReference:'ST OWNER OK',confirmation:c.SAAS_LIVE_PAYMENTS_ON_CONFIRMATION};
  const on=await liveApi.setLiveProgram(hq.subject,onBody,onKey);
  assert.deepEqual([on.program.status,on.program.version,on.replayed],['LIVE',2,false]);
  assert.equal((await liveApi.setLiveProgram(hq.subject,onBody,onKey)).replayed,true);
  assert.deepEqual(await liveProgram(),{status:'LIVE',version:2,a:'ST OWNER OK'});
  const audit=await row("SELECT a.action_code,o.event_type FROM hon.saas_audit a JOIN hon.saas_outbox o ON o.audit_id=a.id WHERE a.actor_principal_id=$1 AND a.action_code='saas.payments.live_program'",[hq.id]);
  assert.deepEqual(audit,{action_code:'saas.payments.live_program',event_type:'saas.payments.live_program_changed'});
  passed('only a live HQ owner turns real payments on, with TAKE_REAL_PAYMENTS_LIVE, the current version and an authorization; never through a test-mode API; replays exactly; audited with an outbox event');

  // ---------- LIVE sign-ups ----------
  assert.equal((await liveApi.readCheckoutMode(A.subject,A.school)).mode,'LIVE');
  assert.equal((await stripeSchedules.readCheckoutMode(A.subject,A.school)).mode,'OFF');
  // A test-mode API never serves the new live binding: nothing reaches its provider and the binding stays pending.
  const calls0=stub.calls;
  await deny(async()=>stripeSchedules.start(A.subject,A.school,bindInput(await generate(A,monthly)),K()),503,'SAAS_SCHEDULE_PROVIDER_MODE_MISMATCH');
  assert.equal(stub.calls,calls0);
  assert.deepEqual(await row("SELECT provider,provider_mode,status FROM hon.saas_schedule_bindings WHERE organization_id=$1",[A.id]),{provider:'STRIPE',provider_mode:'LIVE',status:'PENDING_PROVIDER_BINDING'});
  const lsign=async(o,s)=>(await liveSchedules.start(o.subject,o.school,bindInput(await generate(o,s)),K())).binding;
  const bB=await lsign(B,monthly);
  assert.deepEqual([bB.provider,bB.mode,bB.status],['STRIPE','LIVE','BOUND_TEST_ONLY']);
  // A test identity, or a test-mode observation, can never bind a live binding.
  const pA=await row("SELECT id,binding_key,requirements_digest FROM hon.saas_schedule_bindings WHERE organization_id=$1",[A.id]);
  const req={bindingId:pA.id,bindingKey:pA.binding_key,requirementsDigest:pA.requirements_digest,requirements:{billingInterval:'MONTHLY'}};
  const tObs=await stub.bindOrFindSchedule(req),lObs=await liveStub.bindOrFindSchedule(req);
  for(const o of [tObs,{...lObs,mode:'TEST'},{...lObs,identity:'STRIPE_TEST'},{...tObs,mode:'LIVE'}])
    await deny(()=>billing.call('recordScheduleBindingObservation',[pA.id,JSON.stringify(o),K(),K()],x=>x),400,'INVALID_SAAS_INPUT');
  assert.equal((await row("SELECT status FROM hon.saas_schedule_bindings WHERE id=$1",[pA.id])).status,'PENDING_PROVIDER_BINDING');
  passed('while live is on a new binding opens on STRIPE in LIVE mode and binds only from a STRIPE_LIVE observation; a test-mode API never serves it; test identities or modes are refused and nothing is bound');

  // ---------- LIVE evidence ----------
  const evB=stripePaid(bB);assert.equal(evB.mode,'LIVE');
  // Access is still gated by the separate paid-access program: with it INACTIVE the live payment is recorded, access is not granted.
  const held=await ingest(evB);assert.equal(held.outcome,'APPLIED',JSON.stringify(held));assert.notEqual(held.access.accessGranted,true);
  const bC=await lsign(C,monthly),n=await events(bC);
  // Test-mode evidence on a live binding is refused with nothing stored.
  await deny(()=>ingest({...stripePaid(bC),mode:'TEST'}),400,'INVALID_SAAS_INPUT');
  await deny(()=>ingest({...stripePaid(bC),provider:'STRIPE_SIMULATED'}),400,'INVALID_SAAS_INPUT');
  assert.equal(await events(bC),n);
  const rC=await withProgram(()=>ingest(stripePaid(bC)));
  assert.deepEqual([rC.outcome,rC.billingStatus,rC.access.accessActivation],['APPLIED','ACTIVE','APPLIED']);
  assert.equal((await row("SELECT provider_mode FROM hon.saas_schedule_provider_events WHERE binding_id=$1",[bC.bindingId])).provider_mode,'LIVE');
  passed('verified live evidence makes a live binding ACTIVE and turns access on only while the paid-access program is ACTIVE (held otherwise); test-mode or fake-provider evidence on it is refused with nothing stored');

  // ---------- turning live off ----------
  const bE=await lsign(E,monthly);assert.equal((await withProgram(()=>ingest(stripePaid(bE)))).outcome,'APPLIED');
  await deny(()=>turnLive('TURN_OFF',{confirmation:c.SAAS_LIVE_PAYMENTS_ON_CONFIRMATION}),400);
  const off=await turnLive('TURN_OFF');assert.equal(off.program.status,'OFF');
  assert.equal((await stripeSchedules.readCheckoutMode(D.subject,D.school)).mode,'TEST');
  assert.equal((await liveApi.readCheckoutMode(D.subject,D.school)).mode,'OFF');
  const bD=(await stripeSchedules.start(D.subject,D.school,bindInput(await generate(D,monthly)),K())).binding;
  assert.deepEqual([bD.provider,bD.mode],['STRIPE','TEST']);
  // A live plan already paid keeps taking its own live renewals; a live event on a test binding is refused.
  const rC2=await withProgram(()=>ingest(stripePaid(bC,1)));assert.equal(rC2.outcome,'APPLIED',JSON.stringify(rC2));
  assert.equal((await withProgram(()=>ingest(stripePaid(bD)))).outcome,'APPLIED');
  await deny(()=>ingest({...stripePaid(bD,1),mode:'LIVE'}),400,'INVALID_SAAS_INPUT');
  // Review P1: production keeps the old 0158 test program DISABLED. With live OFF and that program disabled, a live plan still
  // takes its renewal (it settles in its own mode); only test bindings need the test program.
  { const v=(await row('SELECT version FROM hon.saas_payment_program WHERE program_id=1')).version;
    await payments.setPaymentProgram(hq.subject,{action:'DISABLE',expectedVersion:v,provider:null,testTaxReference:null,authorizationReference:'ST TEST AUTHORIZATION'},K());
    assert.equal((await row('SELECT status FROM hon.saas_payment_program WHERE program_id=1')).status,'DISABLED');
    const renewed=await withProgram(()=>ingest(stripePaid(bC,2)));assert.equal(renewed.outcome,'APPLIED',JSON.stringify(renewed));
    await assert.rejects(withProgram(()=>ingest(stripePaid(bD,1))),e=>{assert.equal(e.getResponse?.().code,'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE',e.stack);return true;});
    await setProvider('STRIPE'); }
  // A lifetime switch never crosses modes: from the live plan while new sign-ups are TEST, it is refused.
  const q=await stripeSchedules.lifetimeSwitchQuote(E.subject,E.school);assert.equal(q.eligible,true,JSON.stringify(q));
  const g=await generate(E,lt),offer=q.offers[0];
  const switchBody={generationId:g.generationId,generationDigest:g.generationDigest,fromBindingId:q.fromBindingId,expectedFromVersion:q.fromBindingVersion,
    expectedCreditMinor:offer.creditMinor,confirmation:c.SAAS_LIFETIME_SWITCH_CONFIRMATION};
  await assert.rejects(stripeSchedules.startLifetimeSwitch(E.subject,E.school,switchBody,K()),e=>{assert.equal(e.getResponse().code,'SAAS_LIFETIME_SWITCH_NOT_AVAILABLE',JSON.stringify(e.getResponse()));return true;});
  // Control: back on LIVE, the same switch opens in LIVE mode.
  await turnLive('TURN_ON_LIVE');
  const sw=await liveSchedules.startLifetimeSwitch(E.subject,E.school,switchBody,K());
  assert.deepEqual([sw.binding.provider,sw.binding.mode],['STRIPE','LIVE']);
  await turnLive('TURN_OFF');
  passed('turning live off stops new live sign-ups only: new bindings open in TEST again, a paid live plan keeps taking its live renewals (even with the old test program disabled, as in production), a live event never lands on a test binding, and a lifetime switch never crosses modes');

  // ---------- tables ----------
  for(const [q,p,code] of [
    ["INSERT INTO hon.saas_schedule_provider_events(provider,provider_mode,provider_event_id,payload_digest,binding_id,event_type,normalized,outcome,outcome_reason,request_key,provider_occurred_at,received_at) VALUES('STRIPE','LIVE',$1,repeat('a',64),$2,'invoice.paid','{}','NEEDS_REVIEW','RECONCILIATION_REQUIRED',gen_random_uuid(),clock_timestamp(),clock_timestamp())",[evt(),bD.bindingId],'23503'],
    ["INSERT INTO hon.saas_schedule_provider_events(provider,provider_mode,provider_event_id,payload_digest,binding_id,event_type,normalized,outcome,outcome_reason,request_key,provider_occurred_at,received_at) VALUES('STRIPE','TEST',$1,repeat('a',64),$2,'invoice.paid','{}','NEEDS_REVIEW','RECONCILIATION_REQUIRED',gen_random_uuid(),clock_timestamp(),clock_timestamp())",[evt(),bC.bindingId],'23503'],
    ["INSERT INTO hon.saas_schedule_provider_events(provider,provider_mode,provider_event_id,payload_digest,binding_id,event_type,normalized,outcome,outcome_reason,request_key,provider_occurred_at,received_at) VALUES('STRIPE_SIMULATED','LIVE',$1,repeat('a',64),$2,'invoice.paid','{}','NEEDS_REVIEW','RECONCILIATION_REQUIRED',gen_random_uuid(),clock_timestamp(),clock_timestamp())",[evt(),bC.bindingId],'23514'],
  ]) await sqlDeny(admin.query(q,p),code);
  for(const q of ["UPDATE hon.saas_schedule_bindings SET provider_mode='TEST' WHERE id=$1","UPDATE hon.saas_schedule_bindings SET provider='STRIPE_SIMULATED' WHERE id=$1"]){
    await admin.query('BEGIN');
    try { await admin.query('ALTER TABLE hon.saas_schedule_bindings DISABLE TRIGGER USER'); await sqlDeny(admin.query(q,[bC.bindingId]),q.includes('SIMULATED')?'23514':'23503'); } finally { await admin.query('ROLLBACK'); }
  }
  void F;
  assert.deepEqual(await row("SELECT status,mutations_enabled FROM hon.saas_access_program"),{status:'INACTIVE',mutations_enabled:false});
  assert.equal((await row("SELECT live_mode FROM hon.saas_payment_program")).live_mode,false);
  passed('the tables tie every event to its binding\'s provider and mode, refuse LIVE on the fake provider, and a live binding with events cannot be relabelled; paid-access program still INACTIVE; the old test checkout program still never live');

  // ---------- 0784: the tuition setting on the same program ----------
  const tuitionApi=new SaasScheduleBillingService(billing,liveStub,new Map([['STRIPE_CONNECT',{mode:'LIVE',readiness:()=>'READY'}]]));
  const testTuitionApi=new SaasScheduleBillingService(billing,liveStub,new Map([['STRIPE_CONNECT',{mode:'TEST',readiness:()=>'READY'}]]));
  const tuitionBody=async(action,over={})=>({action,expectedVersion:(await liveProgram()).version,authorizationReference:'ST OWNER OK',
    confirmation:action==='TURN_ON_LIVE_TUITION'?c.SAAS_LIVE_TUITION_ON_CONFIRMATION:c.SAAS_LIVE_TUITION_OFF_CONFIRMATION,...over});
  assert.equal((await row('SELECT tuition_status t FROM hon.saas_live_payment_program')).t,'OFF');
  await sqlDeny(restricted.query('SELECT hon.school_pay_program_mode()'),'42501');
  // Only a live HQ owner, the exact phrase, the current version, and an API that runs live tuition.
  await deny(async()=>tuitionApi.setLiveProgram(operator.subject,await tuitionBody('TURN_ON_LIVE_TUITION'),K()),403);
  await deny(async()=>tuitionApi.setLiveProgram(hq.subject,await tuitionBody('TURN_ON_LIVE_TUITION',{confirmation:c.SAAS_LIVE_PAYMENTS_ON_CONFIRMATION}),K()),400);
  await deny(async()=>tuitionApi.setLiveProgram(hq.subject,await tuitionBody('TURN_ON_LIVE_TUITION',{expectedVersion:99}),K()),409);
  await deny(async()=>tuitionApi.setLiveProgram(hq.subject,await tuitionBody('TURN_OFF_TUITION'),K()),409);
  for(const api of [liveSchedules,testTuitionApi])
    await deny(async()=>api.setLiveProgram(hq.subject,await tuitionBody('TURN_ON_LIVE_TUITION'),K()),503,'SAAS_LIVE_TUITION_NOT_CONFIGURED');
  const plansBefore=(await liveProgram()).status;
  const tOn=await tuitionApi.setLiveProgram(hq.subject,await tuitionBody('TURN_ON_LIVE_TUITION'),K());
  assert.deepEqual([tOn.program.tuitionStatus,tOn.program.status],['LIVE',plansBefore]);
  assert.equal((await row('SELECT hon.school_pay_program_mode() m')).m,'LIVE');
  assert.equal((await tuitionApi.readLiveProgram(hq.subject)).tuitionApiMode,'LIVE');
  const tOff=await tuitionApi.setLiveProgram(hq.subject,await tuitionBody('TURN_OFF_TUITION'),K());
  assert.deepEqual([tOff.program.tuitionStatus,tOff.program.status],['OFF',plansBefore]);
  assert.equal((await row('SELECT hon.school_pay_program_mode() m')).m,'TEST');
  passed('live tuition is a separate setting on the same program: only a live HQ owner turns it on with TAKE_REAL_TUITION_LIVE, the current version and an API that runs live tuition; plans are untouched; turning it off returns tuition to TEST');
  console.log(`PASS: HON OS schedule LIVE mode behind the HQ owner switch (0783) ${groups} scenario groups; in-process stub only; no Stripe network, charge, refund sent, checkout or deployment.`);
} finally {
  await Promise.allSettled([admin.query('ROLLBACK'),restricted.query('ROLLBACK')]);
  try {
    await setAccessProgram(false); await cleanup();
    if(orgs.length)await admin.query("UPDATE hon.schools SET status='ARCHIVED' WHERE organization_id=ANY($1::uuid[])",[orgs.map(o=>o.id)]);
  }
  finally { await Promise.allSettled([admin.end(),watcher.end(),restricted.end()]); }
}
