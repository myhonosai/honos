import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID as K } from 'node:crypto';
import { createRequire } from 'node:module';
import { pricingOffers, scheduleInput, acceptanceInput } from './price-acceptance-fixture.mjs';
import { generationInput } from './subscription-generation-fixture.mjs';
import { verifySaasBillingSecurity } from './saas-billing-security.mjs';

// 0809 (B2): paid access. A third HQ-owner setting on the live payment program (0783/0784), starting OFF: while ON a verified
// LIVE plan payment turns the school's plan on (to the paid period's end plus the 7-day grace) and a renewal extends it; a
// lapse ends it by the clock; test-mode payments never turn a plan on; existing schools with no access state are activated too.
// Fixed disposable local fixture only: synthetic organizations, an in-process stub that answers with Stripe-shaped references,
// no network, no Stripe call, no charge, no refund sent, no checkout and no deployment. "LIVE" here is a label in a throwaway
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
const row=async(q,p)=>(await admin.query(q,p)).rows[0];let groups=0;const passed=s=>console.log('PASS 0809 '+(++groups)+': '+s);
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
    for(const t of ['hon_os_school_registrations']){await admin.query('ALTER TABLE hon.'+t+' DISABLE TRIGGER USER');await admin.query('DELETE FROM hon.'+t+' WHERE organization_id=ANY($1::uuid[])',[orgs.map(o=>o.id)]);await admin.query('ALTER TABLE hon.'+t+' ENABLE TRIGGER USER');}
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

const lp=async()=>row('SELECT status,tuition_status t,paid_access_status pa,version FROM hon.saas_live_payment_program WHERE program_id=1');
const PHRASE={TURN_ON_LIVE:c.SAAS_LIVE_PAYMENTS_ON_CONFIRMATION,TURN_OFF:c.SAAS_LIVE_PAYMENTS_OFF_CONFIRMATION,
  TURN_ON_PAID_ACCESS:c.SAAS_PAID_ACCESS_ON_CONFIRMATION,TURN_OFF_PAID_ACCESS:c.SAAS_PAID_ACCESS_OFF_CONFIRMATION};
const body=async(action,over={})=>({action,expectedVersion:(await lp()).version,authorizationReference:'ST OWNER OK',confirmation:PHRASE[action],...over});
const sw=async(action,over={},api=liveApi,who=hq)=>api.setLiveProgram(who.subject,await body(action,over),K());
const ent=async o=>row("SELECT status,effective_until u FROM hon.organization_entitlements WHERE organization_id=$1",[o.id]);
const st=async o=>row("SELECT state,activation_source src,binding_id b,paid_through p FROM hon.saas_access_states WHERE organization_id=$1",[o.id]);
const GRACE=7*86400_000;
await Promise.all([admin,watcher,restricted].map(x=>x.connect()));
try {
  assert.equal((await row("SELECT shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()")).marker,'HON disposable Champions Club validation');
  for(const t of tables)assert.equal((await row('SELECT count(*)::int n FROM hon.'+t)).n,0,'dedicated empty fixture required: '+t);
  await verifySaasBillingSecurity(admin,'hon_champions_runtime');
  // The 0170 owner-migration row and its CHECK are untouched; the new setting starts OFF.
  assert.deepEqual(await row("SELECT status,mutations_enabled FROM hon.saas_access_program"),{status:'INACTIVE',mutations_enabled:false});
  assert.equal((await row("SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname='saas_access_program_status_check' AND conrelid='hon.saas_access_program'::regclass")).d,STATUS_CHECK);
  assert.deepEqual(await lp(),{status:'OFF',t:'OFF',pa:'OFF',version:1});
  assert.equal((await row('SELECT hon.saas_access_program_active() a')).a,false);
  for(const q of ['SELECT hon.saas_legacy_access_program_active()',"SELECT hon.saas_paid_access_mode_allowed('LIVE')",'SELECT hon.saas_access_program_active()',
    "UPDATE hon.saas_live_payment_program SET paid_access_status='ON'"])
    await sqlDeny(restricted.query(q),'42501');
  // Even the owner cannot set it ON without an authorization, or change two settings in one version.
  for(const q of ["UPDATE hon.saas_live_payment_program SET paid_access_status='ON',version=version+1",
    "UPDATE hon.saas_live_payment_program SET paid_access_status='ON',status='LIVE',authorization_reference='x',version=version+1"])
    await sqlDeny(admin.query(q),'23514');
  await admin.query('BEGIN');
  try { await admin.query('ALTER TABLE hon.saas_live_payment_program DISABLE TRIGGER USER');
    await sqlDeny(admin.query("UPDATE hon.saas_live_payment_program SET paid_access_status='ON'"),'23514'); } finally { await admin.query('ROLLBACK'); }
  passed('paid access starts OFF on the live program; the 0170 row and CHECK are untouched; the runtime has no path to the setting or helpers; ON needs an authorization and changes alone');

  await admin.query('BEGIN');
  for(const [h,role,perms] of [[hq,'HON_HQ_OWNER',[]],[operator,'HON_HQ_OPERATOR',['hq.billing.manage']]]){
    await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'ST SYNTHETIC')",[h.user,h.subject,h.user+'@example.test']);
    await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER','ST SYNTHETIC',true)",[h.id,h.user]);
    await admin.query("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,$2,$3,clock_timestamp()-interval '1 hour')",[h.id,role,perms]);
  }
  await admin.query('COMMIT');
  // A,B: awaiting first payment. N: existing school, ACTIVE entitlement, no access state. R: self-registered (SUSPENDED, no
  // state). U: SUSPENDED, never registered, no state. T: test-mode plan. X: renewal after the emergency stop.
  const [A,B,X]=await makeOrgs(3,'pa');for(const o of [A,B,X])await awaiting(o);
  const [N]=await makeOrgs(1,'pn','ACTIVE');
  const [R,U]=await makeOrgs(2,'pr','SUSPENDED');
  const [T]=await makeOrgs(1,'pt');await awaiting(T);
  { const g=await row('SELECT id FROM hon.principal_role_grants WHERE principal_id=$1',[R.principal]),subj='oidc:st-'+K(),key=K();
    await admin.query("INSERT INTO hon.school_account_requests(subject,idempotency_key,fingerprint,response) VALUES($1,$2,'st','{}')",[subj,key]);
    // A synthetic registration record only (sign-up stays closed on the fixture), inserted past its stamp triggers.
    await admin.query('BEGIN');await admin.query('ALTER TABLE hon.hon_os_school_registrations DISABLE TRIGGER USER');
    await admin.query(`INSERT INTO hon.hon_os_school_registrations(organization_id,school_id,owner_principal_id,owner_grant_id,subject,verified_email,terms_version_id,
      terms_accepted_at,program_status,idempotency_key,registered_at) SELECT $1,$2,$3,$4,$5,'st@example.test',(hon.hon_os_signup_terms_current()).id,now(),'TEST_MODE',$6,now()`,
      [R.id,R.school,R.principal,g.id,subj,key]);
    await admin.query('ALTER TABLE hon.hon_os_school_registrations ENABLE TRIGGER USER');await admin.query('COMMIT'); }
  await setProvider('STRIPE');
  const s1=await publish(pricingOffers(),50);
  const monthly=s1.schedules.REGULAR_MONTHLY;

  // ---------- the switch ----------
  // Off while plans are off: the database refuses (422), and never through a test-mode API (503); only the HQ owner, exact phrase.
  await deny(()=>sw('TURN_ON_PAID_ACCESS'),422,'SAAS_PAID_ACCESS_NEEDS_LIVE');
  await deny(()=>sw('TURN_ON_PAID_ACCESS',{},stripeSchedules),503,'SAAS_LIVE_PAYMENTS_NOT_CONFIGURED');
  await sw('TURN_ON_LIVE');
  await deny(()=>sw('TURN_ON_PAID_ACCESS',{},liveApi,operator),403);
  await deny(()=>sw('TURN_ON_PAID_ACCESS',{},liveApi,A),403);
  await deny(()=>sw('TURN_ON_PAID_ACCESS',{confirmation:c.SAAS_LIVE_PAYMENTS_ON_CONFIRMATION}),400);
  await deny(()=>sw('TURN_ON_PAID_ACCESS',{expectedVersion:99}),409);
  await deny(()=>sw('TURN_OFF_PAID_ACCESS'),409);
  await deny(()=>sw('TURN_ON_PAID_ACCESS',{},stripeSchedules),503,'SAAS_LIVE_PAYMENTS_NOT_CONFIGURED');
  assert.equal((await lp()).pa,'OFF');
  // Plans LIVE, paid access still OFF: a live payment is recorded, access is held.
  const lsign=async(o,s)=>(await liveSchedules.start(o.subject,o.school,bindInput(await generate(o,s)),K())).binding;
  const bA=await lsign(A,monthly);
  const heldA=await ingest(stripePaid(bA));assert.equal(heldA.outcome,'APPLIED');assert.equal(heldA.access.accessActivation,'NEEDS_REVIEW');assert.equal(heldA.access.reason,'ACCESS_PROGRAM_INACTIVE');
  const onKey=K(),onBody=await body('TURN_ON_PAID_ACCESS');
  const on=await liveApi.setLiveProgram(hq.subject,onBody,onKey);
  assert.deepEqual([on.program.paidAccessStatus,on.program.paidAccessProgram,on.program.status,on.replayed],['ON','ACTIVE','LIVE',false]);
  assert.equal((await liveApi.setLiveProgram(hq.subject,onBody,onKey)).replayed,true);
  assert.equal(on.program.accessReviewsOpen,1);
  assert.equal((await row('SELECT hon.saas_access_program_active() a')).a,true);
  assert.deepEqual(await row("SELECT status,mutations_enabled FROM hon.saas_access_program"),{status:'INACTIVE',mutations_enabled:false});
  const audit=await row("SELECT a.prior_state->>'paidAccessStatus' p,a.next_state->>'paidAccessStatus' n FROM hon.saas_audit a WHERE a.actor_principal_id=$1 AND a.action_code='saas.payments.live_program' ORDER BY a.occurred_at DESC LIMIT 1",[hq.id]);
  assert.deepEqual(audit,{p:'OFF',n:'ON'});
  passed('only a live HQ owner turns paid access on, with PAYMENTS_TURN_PLANS_ON, the current version and an authorization, only while plans take real payments (422 otherwise) and never through a test-mode API (503); replays exactly; audited; the 0170 row stays INACTIVE');

  // ---------- activation ----------
  // The held school: the HQ retry now turns it on.
  const vA=(await row('SELECT version FROM hon.saas_schedule_bindings WHERE id=$1',[bA.bindingId])).version;
  await deny(()=>liveSchedules.retryAccess(operator.subject,bA.bindingId,{expectedBindingVersion:vA},K()),403);
  const retried=await liveSchedules.retryAccess(hq.subject,bA.bindingId,{expectedBindingVersion:vA},K());
  assert.deepEqual([retried.access.accessActivation,retried.access.accessGranted],['APPLIED',true],JSON.stringify(retried));
  assert.equal((await st(A)).state,'PAYMENT_ACTIVE');
  const bB=await lsign(B,monthly),rB=await ingest(stripePaid(bB));
  assert.deepEqual([rB.outcome,rB.access.accessActivation,rB.access.accessGranted],['APPLIED','APPLIED',true]);
  const eB=await ent(B),sB=await st(B);
  assert.equal(eB.status,'ACTIVE');assert.equal(eB.u.getTime(),new Date(P.MONTHLY[1]).getTime()+GRACE);
  assert.deepEqual([sB.state,sB.src,sB.b],['PAYMENT_ACTIVE','SCHEDULE_BINDING',bB.bindingId]);
  // An existing school (ACTIVE entitlement, no access state) moves onto its paid plan.
  assert.equal(await st(N),undefined);
  const bN=await lsign(N,monthly),rN=await ingest(stripePaid(bN));
  assert.deepEqual([rN.access.accessActivation,(await st(N)).state,(await st(N)).src],['APPLIED','PAYMENT_ACTIVE','SCHEDULE_BINDING'],JSON.stringify(rN));
  assert.equal((await ent(N)).u.getTime(),new Date(P.MONTHLY[1]).getTime()+GRACE);
  // A self-registered school (SUSPENDED until it pays) too; a SUSPENDED school that never registered is held for review.
  const bR=await lsign(R,monthly),rR=await ingest(stripePaid(bR));
  assert.deepEqual([rR.access.accessActivation,(await ent(R)).status],['APPLIED','ACTIVE'],JSON.stringify(rR));
  const bU=await lsign(U,monthly),rU=await ingest(stripePaid(bU));
  assert.deepEqual([rU.access.accessActivation,rU.access.reason,(await ent(U)).status],['NEEDS_REVIEW','ACCESS_STATE_NOT_ELIGIBLE','SUSPENDED']);
  assert.equal(await st(U),undefined);
  // A paid-access state for another organization's binding, or with no binding of its own, is still refused by the 0230 guard.
  await admin.query('BEGIN');
  try { await sqlDeny(admin.query("INSERT INTO hon.saas_access_states(organization_id,state,reason,version,activation_source,binding_id,first_paid_period_id,paid_through,changed_by_principal_id,created_at,updated_at) SELECT $1,'PAYMENT_ACTIVE','FIRST_PAYMENT_VERIFIED',1,'SCHEDULE_BINDING',$2,id,covered_ends_at,$3,now(),now() FROM hon.saas_schedule_paid_periods WHERE binding_id=$2 LIMIT 1",[U.id,bB.bindingId,hq.id]),'23514'); }
  finally { await admin.query('ROLLBACK'); }
  await admin.query('BEGIN');
  try { await sqlDeny(admin.query("INSERT INTO hon.saas_access_states(organization_id,state,reason,version,changed_by_principal_id,created_at,updated_at) VALUES($1,'AWAITING_FIRST_PAYMENT','AWAITING_INITIAL_PAYMENT',1,$2,now(),now())",[U.id,hq.id]),'23514'); }
  finally { await admin.query('ROLLBACK'); }
  passed('with paid access on, a verified live payment turns the plan on to the paid period end plus 7 days: a school awaiting its first payment, an existing school with no access state, and a self-registered school; a suspended school that never registered is held; the 0230 guard admits only the school\'s own active binding');

  // ---------- test money never turns a plan on ----------
  await sw('TURN_OFF');
  const bT=(await stripeSchedules.start(T.subject,T.school,bindInput(await generate(T,monthly)),K())).binding;
  assert.equal(bT.mode,'TEST');
  const rT=await ingest(stripePaid(bT));
  assert.deepEqual([rT.outcome,rT.access.accessActivation,rT.access.reason],['APPLIED','NEEDS_REVIEW','TEST_PAYMENT_NO_ACCESS'],JSON.stringify(rT));
  assert.equal((await st(T)).state,'AWAITING_FIRST_PAYMENT');
  // Plans off stops new live sign-ups only: the live plans keep renewing and paid access keeps extending them.
  assert.equal((await lp()).pa,'ON');
  const rB2=await ingest(stripePaid(bB,1));assert.equal(rB2.outcome,'APPLIED',JSON.stringify(rB2));
  assert.equal((await ent(B)).u.getTime(),new Date(P.MONTHLY[2]).getTime()+GRACE);
  assert.equal((await st(B)).p.getTime(),new Date(P.MONTHLY[2]).getTime());
  passed('a test-mode payment never turns a plan on under paid access (TEST_PAYMENT_NO_ACCESS); with plans off a live plan keeps renewing and each renewal extends access to the new period end plus 7 days');

  // ---------- emergency stop ----------
  await sw('TURN_ON_LIVE');
  const bX=await lsign(X,monthly);assert.equal((await ingest(stripePaid(bX))).access.accessActivation,'APPLIED');
  await deny(()=>sw('TURN_OFF_PAID_ACCESS',{confirmation:c.SAAS_PAID_ACCESS_ON_CONFIRMATION}),400);
  await deny(()=>sw('TURN_OFF_PAID_ACCESS',{},liveApi,operator),403);
  const off=await sw('TURN_OFF_PAID_ACCESS');
  assert.deepEqual([off.program.paidAccessStatus,off.program.paidAccessProgram,off.program.status],['OFF','INACTIVE','LIVE']);
  const untilX=(await ent(X)).u.getTime();
  const rX2=await ingest(stripePaid(bX,1));assert.equal(rX2.outcome,'APPLIED',JSON.stringify(rX2));
  assert.equal((await ent(X)).u.getTime(),untilX,'off: the renewal settles but does not extend access');
  assert.equal((await ent(X)).status,'ACTIVE','off: the window already paid for is kept');
  const view=await liveApi.readLiveProgram(operator.subject);
  assert.equal(view.program.paidAccessSchools,5);
  assert.ok(view.program.accessReviewsOpen>=2,JSON.stringify(view.program));
  await deny(()=>liveApi.readLiveProgram(A.subject),403);
  passed('turning paid access off is an emergency stop: renewals still settle but no longer extend access, schools keep the window they paid for; the HQ read counts paid schools and open reviews');

  // ---------- old hosted checkout stays on the 0170 route only ----------
  const body0=(await row("SELECT prosrc FROM pg_proc WHERE oid='hon.saas_apply_first_payment_access(uuid,uuid,uuid,jsonb,timestamptz)'::regprocedure")).prosrc;
  assert.match(body0,/saas_legacy_access_program_active\(\)/);assert.doesNotMatch(body0,/saas_access_program_active\(\)/);
  await sw('TURN_ON_PAID_ACCESS');
  assert.equal((await row('SELECT hon.saas_legacy_access_program_active() l')).l,false);
  assert.equal((await row("SELECT hon.saas_paid_access_mode_allowed('TEST') t")).t,false);
  assert.equal((await row("SELECT hon.saas_paid_access_mode_allowed('LIVE') t")).t,true);
  await sw('TURN_OFF_PAID_ACCESS');
  assert.equal((await row("SELECT live_mode FROM hon.saas_payment_program")).live_mode,false);
  passed('the old hosted checkout activates only under the 0170 owner-migration row (never under the HQ setting); test mode is never allowed by the setting');
  console.log(`PASS: HON OS paid access (0809) ${groups} scenario groups; in-process stub only; no Stripe network, charge, refund sent, checkout or deployment.`);
} finally {
  await Promise.allSettled([admin.query('ROLLBACK'),restricted.query('ROLLBACK')]);
  try {
    await setAccessProgram(false); await cleanup();
    if(orgs.length)await admin.query("UPDATE hon.schools SET status='ARCHIVED' WHERE organization_id=ANY($1::uuid[])",[orgs.map(o=>o.id)]);
  }
  finally { await Promise.allSettled([admin.end(),watcher.end(),restricted.end()]); }
}
