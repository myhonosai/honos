import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID as K } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pricingOffers, scheduleInput, acceptanceInput } from './price-acceptance-fixture.mjs';
import { generationInput } from './subscription-generation-fixture.mjs';
import { verifySaasBillingSecurity } from './saas-billing-security.mjs';

// 0828: a Done With You school moves back to HON OS at the next bill (no partial refund; a founder to the founder HON OS price;
// the extra creative credits stop with the period already paid). Fixed disposable local fixture only: synthetic organizations, the deterministic fake schedule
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
const tables=['saas_schedule_plan_changes','saas_schedule_location_changes','saas_lifetime_switches','saas_schedule_credit_uses','saas_schedule_welcome_credits','saas_lifetime_sales','saas_founder_allocations','saas_paid_review_resolutions','saas_access_transitions','saas_access_states','saas_schedule_reconciliations','saas_schedule_paid_periods','saas_schedule_provider_events','saas_schedule_bindings','saas_subscription_generations','saas_price_acceptances','saas_price_schedules'];
const creativeTables=['saas_creative_ledger','saas_creative_reservations','saas_creative_lots','saas_creative_wallets'];
const row=async(q,p)=>(await admin.query(q,p)).rows[0];let groups=0;const passed=s=>console.log('PASS 0828 '+(++groups)+': '+s);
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
  ?"UPDATE hon.saas_creative_program SET status='ACTIVE',version=2,authorization_reference='ST 0828 PROOF',changed_by_principal_id=$1,changed_at=clock_timestamp()"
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
const KINDS=['REGULAR_MONTHLY','REGULAR_ANNUAL','FOUNDER_MONTHLY','FOUNDER_ANNUAL'];
// Owner-approved Done With You prices (David 2027-01-01): $497 / $4,186; founder $397.60 / $2,982; 24,000 planned credits.
const DWY={REGULAR_MONTHLY:49700,REGULAR_ANNUAL:418600,FOUNDER_MONTHLY:39760,FOUNDER_ANNUAL:298200};
const dwyOffer=kind=>({...pricingOffers()[['REGULAR_MONTHLY','REGULAR_ANNUAL','FOUNDER_MONTHLY','FOUNDER_ANNUAL'].indexOf(kind)],offerCode:'DWY_'+kind,displayName:'HON OS Done With You',priceMinor:DWY[kind],plannedMonthlyPremiumCredits:24000});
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
  await payments.setPaymentProgram(hq.subject,{action:'ENABLE_TEST_MODE',expectedVersion:1,provider:'STRIPE_SIMULATED',testTaxReference:'ST 0828 TAX',authorizationReference:'ST 0828 AUTHORIZATION'},K());
  const d=await billing.createOfferSetDraft(hq.subject,{basedOnSetId:null,termsReference:'SYNTHETIC_ST_TERMS_V1',founderTotalLimit:50,offers:[...pricingOffers(Object.fromEntries(KINDS.map(k=>[k,{displayName:'HON OS'}]))),
    ...KINDS.map(k=>dwyOffer(k))]},K());
  const set=(await billing.publishOfferSet(hq.subject,d.set.setId,{expectedRevision:d.set.revision,previewDigest:d.preview.previewDigest,approval:c.SAAS_HON_OS_OFFER_PUBLISH_APPROVAL},K())).set;
  const offer=(kind,dwy)=>set.offers.find(o=>o.offerKind===kind&&(o.displayName==='HON OS Done With You')===dwy),S={},D={};
  for(const kind of KINDS){S[kind]=(await pricing.record(hq.subject,scheduleInput(offer(kind,false),offer(kind,false),0),K())).schedule;
    D[kind]=(await pricing.record(hq.subject,scheduleInput(offer(kind,true),offer(kind,true),0),K())).schedule;}


  const R=(q,p)=>restricted.query(q,p).then(r=>r.rows[0]);
  const ask=(o,input,key=K(),school=o.school)=>R('SELECT hon.request_saas_plan_change($1,$2,$3::jsonb,$4,$5,$6) r',[o.subject,school,JSON.stringify(input),key,K(),K()]).then(x=>x.r);
  const done=(o,change,outcome,school=o.school)=>R('SELECT hon.complete_saas_plan_change($1,$2,$3,$4::jsonb,$5,$6) r',
    [o.subject,school,change,JSON.stringify(outcome.status==='APPLIED'?{changedAt:null,invoiceReference:null,proratedAmountMinor:null,...outcome}:outcome),K(),K()]).then(x=>x.r);
  const resume=(o,change,school=o.school)=>R('SELECT hon.resume_saas_plan_change($1,$2,$3) r',[o.subject,school,change]).then(x=>x.r);
  const look=o=>R('SELECT hon.read_saas_plan_changes($1,$2) r',[o.subject,o.school]).then(x=>x.r);
  const askLocation=(o,input)=>R('SELECT hon.request_saas_location_change($1,$2,$3::jsonb,$4,$5,$6) r',[o.subject,o.school,JSON.stringify(input),K(),K(),K()]).then(x=>x.r);
  const doneLocation=(o,change)=>R('SELECT hon.complete_saas_location_change($1,$2,$3,$4::jsonb,$5,$6) r',
    [o.subject,o.school,change,JSON.stringify({status:'APPLIED',changedAt:null,invoiceReference:null,proratedAmountMinor:null}),K(),K()]).then(x=>x.r);
  const to=(offerId,total)=>({toOfferId:offerId,expectedRecurringTotalMinor:total});
  const price=async(b,at)=>(await row('SELECT hon.saas_schedule_effective_locked_price($1,$2::timestamptz) p',[b.bindingId,at])).p;
  const offerAt=async(b,at)=>(await row('SELECT hon.saas_binding_offer_at($1,$2::timestamptz) o',[b.bindingId,at])).o;
  const credits=async(b,at)=>(await row('SELECT hon.saas_binding_plan_credits($1,$2::timestamptz) n',[b.bindingId,at])).n;
  const P2=[plusMonths(base,1),plusMonths(base,2)];
  const renewal=(b,amountMinor)=>({...paid(b,amountMinor),coveredPeriod:{startsAt:P2[0],endsAt:P2[1]}});
  const inEffect=o=>admin.query("UPDATE hon.organization_entitlements SET status='ACTIVE' WHERE organization_id=$1",[o.id]);
  const pay=async(o,schedule,total)=>{const b=await start(o,await generate(o,schedule),total);await setAccessProgram(true);
    try{assert.equal((await ingest(paid(b))).outcome,'APPLIED');}finally{await setAccessProgram(false);}return b;};
  const now=new Date().toISOString();

  // ---------- 1. Done With You monthly -> HON OS at the next bill ----------
  const one=await makeOrg('dwy'),bOne=await pay(one,D.REGULAR_MONTHLY,undefined);
  const hon=offer('REGULAR_MONTHLY',false),dwy=offer('REGULAR_MONTHLY',true);
  const v1=await look(one);
  assert.deepEqual([v1.plan.planName,v1.plan.offerId,v1.plan.basePriceMinor,v1.plan.recurringTotalMinor,v1.plan.billingInterval,v1.plan.nextBillAt,v1.canChange],
    ['HON OS Done With You',dwy.offerId,49700,49700,'MONTHLY',P.MONTHLY[1],true]);
  assert.deepEqual(v1.options,[{offerId:hon.offerId,planName:'HON OS',basePriceMinor:24900,recurringTotalMinor:24900,monthlyPremiumCredits:12000}]);
  assert.equal((await row('SELECT hon.school_plan_features($1,$2)->>$3 n',[one.id,one.school,'planName'])).n,'HON OS Done With You');
  for(const t of [49700,24800,null])await sqlDeny(ask(one,to(hon.offerId,t)),t===null?'22023':'23514');
  await sqlDeny(ask(one,{...to(hon.offerId,24900),extra:1}),'22023');
  const key=K(),a1=await ask(one,to(hon.offerId,24900),key);
  assert.deepEqual([a1.change.status,a1.change.fromPlanName,a1.change.toPlanName,a1.change.recurringTotalMinor,a1.provider.fromBasePriceMinor,a1.provider.toBasePriceMinor,a1.provider.billingInterval,a1.provider.scheduleReference],
    ['PENDING_PROVIDER','HON OS Done With You','HON OS',24900,49700,24900,'MONTHLY',bOne.providerScheduleReference]);
  assert.equal((await ask(one,to(hon.offerId,24900),key)).change.changeId,a1.change.changeId,'exact replay');
  await sqlDeny(ask(one,to(hon.offerId,24900)),'40001');
  await assert.rejects(askLocation(one,{kind:'ADD',schoolName:'West',schoolSlug:'st-'+K().slice(0,8),timezone:'UTC',expectedRecurringTotalMinor:69400}),
    e=>e.code==='40001'&&e.message==='SAAS_LOCATION_CHANGE_IN_PROGRESS');
  assert.equal((await look(one)).canChange,false);
  assert.equal(await price(bOne,'infinity'),49700,'nothing changes before the provider answers');
  const at=(await row('SELECT requested_at FROM hon.saas_schedule_plan_changes WHERE id=$1',[a1.change.changeId])).requested_at;
  const changedAt=new Date(at.getTime()+1).toISOString();
  const a2=await done(one,a1.change.changeId,{status:'APPLIED',changedAt});
  assert.equal(a2.change.status,'APPLIED');
  assert.equal((await row('SELECT applied_at FROM hon.saas_schedule_plan_changes WHERE id=$1',[a1.change.changeId])).applied_at.toISOString(),changedAt);
  assert.equal((await done(one,a1.change.changeId,{status:'APPLIED',changedAt})).replayed,true);
  await sqlDeny(done(one,a1.change.changeId,{status:'FAILED',failureReason:'PROVIDER_REJECTED'}),'40001');
  assert.equal((await resume(one,a1.change.changeId)).provider,null,'nothing left to send');
  // The period already paid keeps Done With You (price, plan, 24,000 credits); the next one is HON OS.
  assert.deepEqual([await price(bOne,P.MONTHLY[0]),await offerAt(bOne,now),await credits(bOne,now)],[49700,dwy.offerId,24000]);
  assert.equal((await row('SELECT hon.school_plan_features($1,$2)->>$3 n',[one.id,one.school,'planName'])).n,'HON OS Done With You');
  assert.deepEqual([await price(bOne,P2[0]),await price(bOne,'infinity')],[24900,24900]);
  const v2=await look(one);
  assert.deepEqual([v2.plan.planName,v2.plan.recurringTotalMinor,v2.options,v2.canChange,v2.changes.length],['HON OS',24900,[],true,1],
    'no move back up while the period is still paid at Done With You (it would be charged twice)');
  await sqlDeny(ask(one,to(dwy.offerId,49700)),'23514');
  assert.equal((await ingest(renewal(bOne,24900))).outcome,'APPLIED');
  assert.deepEqual([await offerAt(bOne,P2[0]),await credits(bOne,P2[0]),await offerAt(bOne,now),await credits(bOne,now)],[hon.offerId,12000,dwy.offerId,24000]);
  passed('a Done With You school ($497) moves to HON OS only with the confirmed total ($249); the change waits for the provider (one at a time, no location change meanwhile); the period already paid keeps $497, the plan and 24,000 credits; the next bill is $249 with 12,000 credits');

  // ---------- 2. founder and yearly plans ----------
  const fd=await makeOrg('founder'),bFd=await pay(fd,D.FOUNDER_MONTHLY,undefined);
  const fv=await look(fd);
  assert.deepEqual(fv.options.map(x=>[x.planName,x.basePriceMinor,x.recurringTotalMinor]),[['HON OS',19920,19920]],'a founder goes back to $199.20');
  await sqlDeny(ask(fd,to(hon.offerId,24900)),'23514');
  const f1=await ask(fd,to(offer('FOUNDER_MONTHLY',false).offerId,19920));
  await done(fd,f1.change.changeId,{status:'APPLIED'});
  assert.equal((await ingest(renewal(bFd,39760))).outcome,'NEEDS_REVIEW','the old founder price after the change is reviewed');
  assert.equal((await row('SELECT status_reason FROM hon.saas_schedule_bindings WHERE id=$1',[bFd.bindingId])).status_reason,'AMOUNT_MISMATCH');
  const yr=await makeOrg('yearly'),bYr=await pay(yr,D.FOUNDER_ANNUAL,undefined);
  assert.deepEqual((await look(yr)).options.map(x=>[x.planName,x.recurringTotalMinor]),[['HON OS',149400]],'a founder yearly goes back to $1,494');
  const y1=await ask(yr,to(offer('FOUNDER_ANNUAL',false).offerId,149400));
  assert.deepEqual([y1.provider.billingInterval,y1.provider.fromBasePriceMinor,y1.provider.toBasePriceMinor],['ANNUAL',298200,149400]);
  await done(yr,y1.change.changeId,{status:'APPLIED'});
  const later=plusMonths(base,6);
  assert.deepEqual([await offerAt(bYr,later),await credits(bYr,later),await price(bYr,P.ANNUAL[0])],[offer('FOUNDER_ANNUAL',true).offerId,24000,298200],
    'a yearly plan paid at Done With You keeps 24,000 a month to the end of the paid year');
  passed('a founder Done With You ($397.60) goes back only to the founder HON OS price ($199.20), never the regular one; the old price after the change is reviewed (AMOUNT_MISMATCH); a founder yearly ($2,982 -> $1,494) keeps 24,000 credits a month until the paid year ends');

  // ---------- 3. a failed change changes nothing; HON OS has nowhere to go ----------
  const fl=await makeOrg('failed'),bFl=await pay(fl,D.REGULAR_ANNUAL,undefined);
  const x1=await ask(fl,to(offer('REGULAR_ANNUAL',false).offerId,209700));
  await sqlDeny(done(one,x1.change.changeId,{status:'FAILED',failureReason:'PROVIDER_REJECTED'}),'P0002');
  await sqlDeny(done(fl,x1.change.changeId,{status:'FAILED',failureReason:'PAYMENT_FAILED'}),'22023');
  const x2=await done(fl,x1.change.changeId,{status:'FAILED',failureReason:'CHANGED_BEFORE_PROVIDER'});
  assert.deepEqual([x2.change.status,await price(bFl,'infinity'),await offerAt(bFl,'infinity')],['FAILED',418600,offer('REGULAR_ANNUAL',true).offerId]);
  assert.equal((await ask(fl,to(offer('REGULAR_ANNUAL',false).offerId,209700))).change.status,'PENDING_PROVIDER','a new request may follow');
  passed('a failed provider change changes no price or plan and another organization cannot complete it; a new request may follow');

  // ---------- 3b. HON OS -> Done With You now, paying the prorated difference; this month's credits topped up ----------
  await setCreativeProgram(true);
  try {
    const plain=await makeOrg('hon-os',1),bPlain=await pay(plain,S.REGULAR_MONTHLY,24900+19700);await grant(plain,plain.principal,plain.schools.slice(1));
    const pv=await look(plain);
    assert.deepEqual([pv.plan.planName,pv.options.map(x=>[x.offerId,x.recurringTotalMinor,x.monthlyPremiumCredits])],['HON OS',[[dwy.offerId,49700+19700,24000]]]);
    await sqlDeny(ask(plain,to(K(),100)),'23514');
    await sqlDeny(ask(plain,to(offer('FOUNDER_MONTHLY',true).offerId,39760+19700)),'23514');
    for(const s of plain.schools)await admin.query('SELECT hon.saas_creative_lock_wallet($1,clock_timestamp()),hon.saas_creative_open_window($1,$2,clock_timestamp())',[s,plain.principal]);
    const u1=await ask(plain,to(dwy.offerId,49700+19700));
    assert.deepEqual([u1.provider.fromBasePriceMinor,u1.provider.toBasePriceMinor,u1.provider.prorate],[24900,49700,true]);
    for(const bad of [{},{invoiceReference:'in_ST0828',proratedAmountMinor:24801},{invoiceReference:'in_ST0828',proratedAmountMinor:null}])
      await sqlDeny(done(plain,u1.change.changeId,{status:'APPLIED',...bad}),'22023');
    const known=async id=>(await row('SELECT hon.saas_location_change_invoice_known($1,$2) k',[bPlain.bindingId,id])).k;
    assert.equal(await known('in_ST0828'),false,'the webhook waits until the change records its invoice');
    const u2=await done(plain,u1.change.changeId,{status:'APPLIED',invoiceReference:'in_ST0828',proratedAmountMinor:12000});
    assert.deepEqual([u2.change.status,u2.change.proratedAmountMinor,await known('in_ST0828')],['APPLIED',12000,true]);
    const n=new Date().toISOString();
    assert.deepEqual([await offerAt(bPlain,n),await credits(bPlain,n),await price(bPlain,n),await price(bPlain,P.MONTHLY[0]),await price(bPlain,P2[0])],
      [dwy.offerId,24000,49700+19700,24900+19700,49700+19700],'Done With You starts now; the renewal is $694');
    assert.equal((await row('SELECT hon.school_plan_features($1,$2)->>$3 n',[plain.id,plain.school,'planName'])).n,'HON OS Done With You');
    const lots=await admin.query("SELECT school_id,credits,plan_change_id IS NOT NULL topup,window_index,expires_at FROM hon.saas_creative_lots WHERE organization_id=$1 AND lot_kind='INCLUDED_MONTHLY' ORDER BY school_id,topup",[plain.id]);
    assert.deepEqual(lots.rows.map(r=>[r.credits,r.topup]),[[12000,false],[12000,true],[12000,false],[12000,true]],'each location gets 12,000 more this month');
    for(const s of plain.schools){const [own,top]=lots.rows.filter(r=>r.school_id===s);assert.deepEqual([top.window_index,top.expires_at.getTime()],[own.window_index,own.expires_at.getTime()],'the top-up ends with the month');}
    await admin.query('SELECT hon.saas_plan_upgrade_credits(c,$2,clock_timestamp()) FROM hon.saas_schedule_plan_changes c WHERE id=$1',[u1.change.changeId,plain.principal]);
    assert.equal((await row("SELECT count(*)::int n FROM hon.saas_creative_lots WHERE organization_id=$1",[plain.id])).n,4,'never granted twice');
    assert.equal((await done(plain,u1.change.changeId,{status:'APPLIED',invoiceReference:'in_ST0828',proratedAmountMinor:12000})).replayed,true);
    assert.equal((await ingest(renewal(bPlain,49700+19700))).outcome,'APPLIED','the next bill is the Done With You total');
    // Moving back down keeps Done With You to the end of the period already paid.
    const dn=await ask(plain,to(hon.offerId,24900+19700));assert.equal(dn.provider.prorate,false);
    await sqlDeny(done(plain,dn.change.changeId,{status:'APPLIED',invoiceReference:'in_ST0828B',proratedAmountMinor:0}),'22023');
    await done(plain,dn.change.changeId,{status:'APPLIED'});
    assert.deepEqual([await offerAt(bPlain,new Date().toISOString()),await credits(bPlain,new Date().toISOString())],[dwy.offerId,24000]);
  } finally { await setCreativeProgram(false); }
  passed('a HON OS school ($446 with a second location) moves up to Done With You now with the confirmed total ($694); the provider charges the prorated difference and the change cites that paid invoice (at most the price difference), which the webhook then acknowledges; the plan, its 24,000 credits and the $694 renewal start now; each location gets one 12,000 top-up ending with this month, never twice; moving back down waits for the next bill');

  // ---------- 4. a group plan keeps its extra locations; location changes use the new base ----------
  const grp=await makeOrg('group',1),bGrp=await pay(grp,D.REGULAR_MONTHLY,49700+19700);
  await sqlDeny(look(grp),'42501');await grant(grp,grp.principal,grp.schools.slice(1));
  assert.deepEqual((await look(grp)).options.map(x=>x.recurringTotalMinor),[24900+19700]);
  const l1=await askLocation(grp,{kind:'ADD',schoolName:'East',schoolSlug:'st-'+K().slice(0,8),timezone:'UTC',expectedRecurringTotalMinor:49700+2*19700});
  await sqlDeny(ask(grp,to(hon.offerId,24900+19700)),'40001');
  assert.equal((await look(grp)).canChange,false,'a location change in flight');
  await doneLocation(grp,l1.change.changeId);
  const g1=await ask(grp,to(hon.offerId,24900+2*19700));
  assert.deepEqual([g1.provider.fromBasePriceMinor,g1.provider.toBasePriceMinor],[49700,24900]);
  await done(grp,g1.change.changeId,{status:'APPLIED'});
  const l2=await askLocation(grp,{kind:'CLOSE',schoolId:grp.schools[1],expectedRecurringTotalMinor:24900+19700});
  assert.deepEqual([l2.provider.basePriceMinor,l2.provider.extraCountBefore,l2.provider.extraCountAfter],[24900,2,1],'the provider finds the new base line');
  passed('a group plan keeps its extra locations ($694 -> $446, then $643 with a third); a plan change waits for a location change and the other way round; a location change after the plan change sends the new base price ($249)');

  // ---------- 5. who may ask; unpaid and unsettled plans ----------
  const un=await makeOrg('unpaid');
  await sqlDeny(ask(un,to(hon.offerId,24900)),'23514');await inEffect(un);
  assert.deepEqual([(await look(un)).plan,(await look(un)).options,(await look(un)).canChange],[null,[],false]);
  await sqlDeny(ask(un,to(hon.offerId,24900)),'23514');
  const rv=await makeOrg('review'),bRv=await start(rv,await generate(rv,D.REGULAR_MONTHLY));await inEffect(rv);
  assert.equal((await ingest(paid(bRv,100))).outcome,'NEEDS_REVIEW');
  await sqlDeny(ask(rv,to(hon.offerId,24900)),'23514');
  const go=await makeOrg('group-owner',1),bGo=await pay(go,D.REGULAR_MONTHLY,69400);
  const onlyHere=await makePerson(go,[go.school]);
  await sqlDeny(ask(onlyHere,to(hon.offerId,44600)),'42501');await sqlDeny(look(onlyHere),'42501');
  await makeGroupOwner(go,go.principal);
  const h1=await ask(go,to(hon.offerId,44600));
  const mate=await makePerson(go,go.schools);
  assert.equal((await resume(mate,h1.change.changeId,go.schools[1])).provider.changeKey,h1.change.changeId,'Check again by a second purchaser');
  await sqlDeny(resume(onlyHere,h1.change.changeId),'42501');await sqlDeny(resume(one,h1.change.changeId),'P0002');
  await done(mate,h1.change.changeId,{status:'APPLIED'},go.schools[1]);
  assert.equal(await price(bGo,'infinity'),44600);
  passed('an organization without a paying plan, a lapsed one and a plan in review cannot change; only a group owner or a purchaser at every location may ask, read or check again (a second purchaser finishes a waiting change, another organization cannot)');

  // ---------- 5b. 0830: a school on an earlier price list (no Done With You) may move up to the one published now ----------
  const publishSet=async(basedOnSetId,offers)=>{const dr=await billing.createOfferSetDraft(hq.subject,{basedOnSetId,termsReference:'SYNTHETIC_ST_TERMS_V1',founderTotalLimit:50,offers},K());
    return (await billing.publishOfferSet(hq.subject,dr.set.setId,{expectedRevision:dr.set.revision,previewDigest:dr.preview.previewDigest,approval:c.SAAS_HON_OS_OFFER_PUBLISH_APPROVAL},K())).set;};
  const honOnly=KINDS.map(k=>({...pricingOffers()[KINDS.indexOf(k)],displayName:'HON OS'}));
  const setB=await publishSet(set.setId,honOnly);
  const bOffer=setB.offers.find(o=>o.offerKind==='REGULAR_MONTHLY');
  const early=await makeOrg('early'),bEarly=await pay(early,(await pricing.record(hq.subject,scheduleInput(bOffer,bOffer,0),K())).schedule,undefined);
  assert.deepEqual((await look(early)).options,[],'nothing to move up to while the published list has no Done With You');
  const setC=await publishSet(setB.setId,[...honOnly,...KINDS.map(k=>dwyOffer(k))]);
  const cDwy=setC.offers.find(o=>o.offerKind==='REGULAR_MONTHLY'&&o.displayName==='HON OS Done With You');
  assert.deepEqual((await look(early)).options.map(x=>[x.offerId,x.recurringTotalMinor,x.monthlyPremiumCredits]),[[cDwy.offerId,49700,24000]],
    'the Done With You plan published now, not a cheaper or other-kind plan');
  await billing.stopOfferSales(hq.subject,cDwy.offerId,{reasonCode:'OWNER_DISABLED'},K());
  assert.deepEqual((await look(early)).options,[],'not while HQ has stopped its sales');
  await sqlDeny(ask(early,to(cDwy.offerId,49700)),'23514');
  const setN=await publishSet(setC.setId,[...honOnly,...KINDS.map(k=>({...dwyOffer(k),eligibility:'NEW_ORGANIZATIONS_ONLY'}))]);
  assert.deepEqual((await look(early)).options,[],'never an offer HQ sells to new organizations only');
  await sqlDeny(ask(early,to(setN.offers.find(o=>o.offerKind==='REGULAR_MONTHLY'&&o.displayName==='HON OS Done With You').offerId,49700)),'23514');
  // The new list also reprices HON OS: a school that moves up and back down returns to the price it bought at.
  const setD=await publishSet(setN.setId,[...honOnly.map(o=>o.offerKind==='REGULAR_MONTHLY'?{...o,priceMinor:29900}:o),...KINDS.map(k=>dwyOffer(k))]);
  const dDwy=setD.offers.find(o=>o.offerKind==='REGULAR_MONTHLY'&&o.displayName==='HON OS Done With You');
  const e1=await ask(early,to(dDwy.offerId,49700));
  assert.deepEqual([e1.provider.prorate,e1.provider.fromBasePriceMinor,e1.provider.toBasePriceMinor],[true,24900,49700]);
  await done(early,e1.change.changeId,{status:'APPLIED',invoiceReference:'in_ST0830',proratedAmountMinor:12000});
  const n2=new Date().toISOString();
  assert.deepEqual([await offerAt(bEarly,n2),await credits(bEarly,n2),await price(bEarly,'infinity')],[dDwy.offerId,24000,49700]);
  assert.deepEqual((await look(early)).options.map(x=>[x.offerId,x.recurringTotalMinor]),[[bOffer.offerId,24900]],
    'it may move back down (from the next bill) to the HON OS price it bought at ($249), not the new list\'s $299');
  passed('0830: a school that bought HON OS before Done With You was published moves up to the Done With You plan published now (same kind, on sale to any organization, never one HQ stopped), pays the prorated difference and gets 24,000 credits now; moving back down returns to the HON OS price it bought at');

  // ---------- 6. evidence is fixed; the runtime has no table or helper path ----------
  for(const q of ["UPDATE hon.saas_schedule_plan_changes SET to_base_minor=to_base_minor","DELETE FROM hon.saas_schedule_plan_changes"])
    await sqlDeny(admin.query(q),'55000');
  await assert.rejects(admin.query('TRUNCATE hon.saas_schedule_plan_changes'),e=>['55000','0A000'].includes(e.code),'never truncated (guard, or the lots citing it)');
  for(const q of ['SELECT * FROM hon.saas_schedule_plan_changes',"SELECT hon.saas_binding_offer_at(gen_random_uuid(),now())","SELECT hon.saas_binding_base_price(gen_random_uuid())",
      "SELECT * FROM hon.saas_plan_change_targets(gen_random_uuid())"])
    await sqlDeny(restricted.query(q),'42501');
  const verify=await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
  for(const [start,end] of [['-- Plan change exact verification (0828)','-- End plan change exact verification.'],['-- Location change exact verification (0812)','-- End location change exact verification.']]){
    const section=verify.split(start)[1]?.split(end)[0];
    assert(section);await admin.query(section.replace(/^[^\n]*\n[^\n]*\n[^\n]*\n/,'').replaceAll('hon_runtime','hon_champions_runtime'));
  }
  await verifySaasBillingSecurity(admin,'hon_champions_runtime');
  passed('change records never change after their outcome and are never deleted; the runtime has no table or helper path; the 0828 and 0812 exact 011 sections and the SaaS security verifier pass');
  console.log(`PASS 0828 plan changes: ${groups} groups`);
} finally {
  await cleanup().catch(e=>console.error('cleanup failed',e));
  await Promise.all([admin,restricted].map(x=>x.end()));
  await database.onModuleDestroy?.();
}
