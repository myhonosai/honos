import { CHAMPIONS_OWNER_ROLE, CHAMPIONS_RUNTIME_ROLE, championsProofTargets, verifyChampionsProofConnection } from './champions-proof-target.mjs';
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
// HQ California sales tax (0726) proof, TEST MODE, disposable database only. It proves: only an HQ owner or an HQ operator
// with hq.billing.manage reads the report, and only the HQ owner adds rates (replay, key reuse, duplicate rate, bad input);
// the runtime holds the two entry points and no table access; the statewide base rate is seeded; tables are append-only;
// payments and provider refunds land in their Pacific month; the address version in force at the sale decides the place;
// the taxable share starts 2027-01-01 Pacific (straddling annual payments prorated by time, lifetime by payment date);
// postal code beats city beats statewide and a rate applies only from its effective date; both tax amounts are exact per
// line and totals are sums of lines; other states, outside-US and missing addresses carry no California tax; billed schools
// without an address are listed; disputes are counted, not subtracted; the read writes nothing.
await import('./test-champions-proof-target.mjs');
const targets=championsProofTargets(process.env);
if(Object.keys(process.env).some(key=>/^(?:OPENAI|ANTHROPIC|OPENROUTER|DIRECT_LLM_API|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS|HEYGEN|HIGGSFIELD|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER))(?:_|$)/i.test(key)))throw new Error('Provider credentials/execution switches are forbidden.');
process.env.HON_PUBLIC_ORIGIN='https://hon.example';
const {RuntimeDatabaseService}=await import('../../../apps/api/dist/foundation/runtime-database.service.js');
const {SaasBillingService}=await import('../../../apps/api/dist/saas-billing/saas-billing.service.js');
const {SaasSchoolBillingService}=await import('../../../apps/api/dist/school-billing/saas-school-billing.service.js');
const {validateHqCaSalesTaxReport}=await import('../../contracts/dist/index.js');
const database=new RuntimeDatabaseService(),reads=new SaasSchoolBillingService(new SaasBillingService(database));
const admin=new pg.Client(targets.owner),restricted=new pg.Client(targets.runtime);
const http=(n,code)=>e=>{assert.equal(e.getStatus?.(),n,e.stack);if(code)assert.equal(e.getResponse().code,code);return true;};
const deny=(p,n,code)=>assert.rejects(p,http(n,code));
const humans=Object.fromEntries(['owner','exowner','billingOp','supportAgent','stranger']
 .map(k=>[k,{id:randomUUID(),user:randomUUID(),subject:`hqcatax-${k}-${randomUUID()}`,name:`Fixture ${k}`}]));
const H=k=>humans[k].subject,P=k=>humans[k].id;
const TABLES=['saas_schedule_bindings','saas_schedule_paid_periods','saas_schedule_provider_events','saas_lifetime_sales','school_locations',
 'school_location_versions','schools','hq_ca_tax_rates'];
async function cleanup(){
 await admin.query('ROLLBACK').catch(()=>{});
 const ps=Object.values(humans).map(h=>h.id),us=Object.values(humans).map(h=>h.user);
 await admin.query('DELETE FROM hon.hq_operator_grants WHERE principal_id=ANY($1::uuid[])',[ps]);
 // The owner's rate rows are append-only evidence and keep their principal; the others are removed.
 await admin.query('DELETE FROM hon.principals p WHERE id=ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM hon.hq_ca_tax_rates r WHERE r.recorded_by_principal_id=p.id)',[ps]);
 await admin.query('DELETE FROM hon.users u WHERE id=ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM hon.principals p WHERE p.user_id=u.id)',[us]);
}
const rowCounts=async()=>(await admin.query(`SELECT ${TABLES.map(t=>`(SELECT count(*) FROM hon.${t})::int ${t}`).join(',')}`)).rows[0];
const read=async(from,months)=>validateHqCaSalesTaxReport((await admin.query('SELECT hon.read_hq_ca_sales_tax($1,$2,$3) d',[H('owner'),from,months])).rows[0].d);
const rateKey=()=>`20${70+Math.floor(Math.random()*29)}-0${1+Math.floor(Math.random()*9)}-1${Math.floor(Math.random()*9)}`;

await Promise.all([admin.connect(),restricted.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(restricted,CHAMPIONS_RUNTIME_ROLE);
try{
 assert.equal((await admin.query("SELECT shobj_description(oid,'pg_database') m FROM pg_database WHERE datname=current_database()")).rows[0].m,'HON disposable Champions Club validation');
 // ---------- 0. posture ----------
 for(const[sig,allowed]of [['read_hq_ca_sales_tax(text,text,integer)',true],['add_hq_ca_tax_rate(text,jsonb,uuid)',true],['hq_ca_tax_start()',false],
  ['hq_ca_tax_postal(text)',false],['hq_ca_tax_city(text)',false],['hq_ca_tax_rate_for(text,text,date)',false],
  ['hq_ca_tax_rate_json(hon.hq_ca_tax_rates)',false],['hq_ca_tax_lines(timestamptz,timestamptz)',false]])
  assert.equal((await restricted.query("SELECT has_function_privilege(current_user,$1,'EXECUTE') a",['hon.'+sig])).rows[0].a,allowed,sig);
 for(const t of ['hq_ca_tax_rates','hq_ca_tax_rate_requests']){
  assert.equal((await restricted.query("SELECT has_table_privilege(current_user,$1,'SELECT,INSERT,UPDATE,DELETE') a",['hon.'+t])).rows[0].a,false,t);
  assert.deepEqual((await admin.query("SELECT relrowsecurity r,relforcerowsecurity f FROM pg_class WHERE oid=('hon.'||$1)::regclass",[t])).rows[0],{r:true,f:true});
 }
 const seed=(await admin.query("SELECT match_kind,match_value,rate_ppm,effective_from::text e,recorded_by_principal_id p FROM hon.hq_ca_tax_rates WHERE match_kind='STATEWIDE'")).rows;
 assert.deepEqual(seed,[{match_kind:'STATEWIDE',match_value:'CA',rate_ppm:72500,e:'2027-01-01',p:null}],'statewide base 7.25% seeded once');
 await assert.rejects(admin.query("UPDATE hon.hq_ca_tax_rates SET rate_ppm=1"),e=>e.code==='42501');
 await assert.rejects(admin.query("DELETE FROM hon.hq_ca_tax_rates"),e=>e.code==='42501');
 await cleanup();
 await admin.query('BEGIN');
 for(const h of Object.values(humans)){await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)",[h.user,h.subject,`${h.user}@example.test`,h.name]);await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER',$3,true)",[h.id,h.user,h.name]);}
 for(const[who,role,perms,until]of [['owner','HON_HQ_OWNER',[],null],['exowner','HON_HQ_OWNER',[],'1 minute'],['billingOp','HON_HQ_OPERATOR',['hq.billing.manage'],null],
  ['supportAgent','HON_HQ_SUPPORT',['hq.support.manage'],null]])
  await admin.query(`INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from,effective_until) VALUES($1,$2,$3,clock_timestamp()-interval '1 hour',${until?`clock_timestamp()-interval '${until}'`:'NULL'})`,[P(who),role,perms]);
 await admin.query('COMMIT');

 // ---------- 1. authority and input ----------
 for(const who of ['owner','billingOp']){
  const v=await reads.readHqCaSalesTax(H(who),{from:'2027-01',months:'3'});
  assert.equal(v.range.from,'2027-01'); assert.equal(v.months.length,3); assert.equal(v.chargesEnabled,false);
  assert.equal(v.range.startsAt,'2027-01-01T08:00:00.000Z'); assert.equal(v.range.endsAt,'2027-04-01T07:00:00.000Z','Pacific months (DST)');
 }
 const dflt=await reads.readHqCaSalesTax(H('owner'),{}); assert.equal(dflt.months.length,3); assert.match(dflt.range.from,/^20\d\d-(01|04|07|10)$/);
 for(const who of ['exowner','supportAgent','stranger'])await deny(reads.readHqCaSalesTax(H(who),{}),403,'SAAS_FORBIDDEN');
 for(const bad of [{months:'0'},{months:'13'},{from:'2027-13'},{from:'27-01'},{schoolId:randomUUID()}])await deny(reads.readHqCaSalesTax(H('owner'),bad),400,'INVALID_SAAS_INPUT');
 for(const[f,m]of [['2027-01',0],['2027-01',13],['2027-1',3],[null,3]])await assert.rejects(restricted.query('SELECT hon.read_hq_ca_sales_tax($1,$2,$3)',[H('owner'),f,m]),e=>e.code==='22023');

 const eff=rateKey(),input={matchKind:'CITY',matchValue:'Proof City '+randomBytes(3).toString('hex'),label:'Proof City district',ratePpm:91250,effectiveFrom:eff,sourceNote:'CDTFA rate list (proof)'};
 const key=randomUUID(),added=await reads.addHqCaTaxRate(H('owner'),input,key);
 assert.equal(added.replayed,false); assert.equal(added.rate.matchValue,input.matchValue.toLowerCase()); assert.equal(added.rate.seeded,false);
 assert.deepEqual(await reads.addHqCaTaxRate(H('owner'),input,key),{...added,replayed:true},'exact replay');
 await deny(reads.addHqCaTaxRate(H('owner'),{...input,ratePpm:91000},key),409,'IDEMPOTENCY_KEY_REUSED');
 await deny(reads.addHqCaTaxRate(H('owner'),{...input,matchValue:input.matchValue.toUpperCase()},randomUUID()),409,'CA_TAX_RATE_EXISTS');
 await deny(reads.addHqCaTaxRate(H('billingOp'),{...input,effectiveFrom:rateKey()},randomUUID()),403,'SAAS_FORBIDDEN');
 for(const bad of [{...input,ratePpm:0},{...input,ratePpm:200001},{...input,effectiveFrom:'2026-12-31'},{...input,effectiveFrom:'2027-02-30'},
  {...input,matchKind:'POSTAL_CODE',matchValue:'12345'},{...input,matchKind:'STATEWIDE',matchValue:'NV'},{...input,label:'<b>'},{...input,extra:1}])
  await deny(reads.addHqCaTaxRate(H('owner'),bad,randomUUID()),400,'INVALID_SAAS_INPUT');
 await deny(reads.addHqCaTaxRate(H('owner'),input,'not-a-key'),400,'INVALID_SAAS_INPUT');
 assert.equal((await admin.query('SELECT count(*)::int n FROM hon.hq_ca_tax_rate_requests WHERE actor_principal_id=$1',[P('owner')])).rows[0].n,1);

 // ---------- 2. the report math ----------
 // Records go straight into the source tables in one transaction that is rolled back; foreign keys and user triggers are
 // lifted inside it only (the write paths are proven elsewhere); every CHECK constraint still holds.
 const before=await rowCounts();
 await admin.query('BEGIN');
 for(const t of TABLES.filter(t=>t!=='hq_ca_tax_rates'&&t!=='schools')){
  for(const {conname} of (await admin.query("SELECT conname FROM pg_constraint WHERE conrelid=('hon.'||$1)::regclass AND contype='f'",[t])).rows)
   await admin.query(`ALTER TABLE hon.${t} DROP CONSTRAINT ${conname}`);
  await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
 }
 const S={},O={};
 for(const k of 'ABCDEFGN'.split('')){
  S[k]=randomUUID();O[k]=randomUUID();
  await admin.query("INSERT INTO hon.organizations(id,legal_name,display_name,status) VALUES($1,$2,$2,'ACTIVE')",[O[k],`CA tax fixture ${k}`]);
  await admin.query("INSERT INTO hon.schools(id,organization_id,name,slug) VALUES($1,$2,$3,$4)",[S[k],O[k],k==='N'?'Dojo Unaddressed':`Dojo ${k} ${randomBytes(2).toString('hex')}`,`catax-${k.toLowerCase()}-${randomBytes(4).toString('hex')}`]);
 }
 const orgOf=school=>O[Object.keys(S).find(k=>S[k]===school)];
 const loc=(country,region,city,postalCode)=>({country,region,city,postalCode,addressLine1:null,addressLine2:null});
 async function place(school,versions){
  for(const[i,[l,at]]of versions.entries())
   await admin.query("INSERT INTO hon.school_location_versions(school_id,version,organization_id,location,profile_code,source,actor_principal_id,recorded_at) VALUES($1,$2,$3,$4,'NOT_REVIEWED','SETTINGS',$5,$6)",[school,i+1,orgOf(school),l,P('owner'),at]);
  const [l]=versions.at(-1);
  await admin.query("INSERT INTO hon.school_locations(school_id,organization_id,country_code,region_code,city,postal_code,version,created_by_principal_id,updated_by_principal_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8)",
   [school,orgOf(school),l.country,l.region,l.city,l.postalCode,versions.length,P('owner')]);
 }
 await place(S.A,[[loc('US','CA','San Jose','95112'),'2026-10-01T00:00:00Z']]);
 await place(S.B,[[loc('US','CA','Fresno','93721-1234'),'2026-10-01T00:00:00Z']]);
 await place(S.C,[[loc('US','TX','Austin','78701'),'2026-10-01T00:00:00Z']]);
 // D: no address. E: address added after its sale. F: Nevada at the sale, moved to California later.
 await place(S.E,[[loc('US','CA','san JOSE','95002'),'2027-03-01T00:00:00Z']]);
 await place(S.F,[[loc('US','NV','Reno','89501'),'2026-11-01T00:00:00Z'],[loc('US','CA','San Jose','95112'),'2027-02-15T00:00:00Z']]);
 await place(S.G,[[loc('CA','ON','Toronto','M5V 2T6'),'2026-10-01T00:00:00Z']]);
 // Rates: San Jose city 9.375%, Fresno postal 93721 8.35% only from March 2027.
 for(const[kind,value,ppm,from]of [['CITY','san jose',93750,'2027-01-01'],['POSTAL_CODE','93721',83500,'2027-03-01']])
  await admin.query("INSERT INTO hon.hq_ca_tax_rates(match_kind,match_value,label,rate_ppm,effective_from,source_note,recorded_by_principal_id,recorded_at) VALUES($1,$2,$3,$4,$5,'proof',$6,clock_timestamp())",[kind,value,`${value} rate`,ppm,from,P('owner')]);
 const fake=()=>'fake_'+randomBytes(8).toString('hex'),evt=()=>'evt_'+randomBytes(8).toString('hex');
 const B={};
 async function binding(k,interval,status='ACTIVE'){
  B[k]=randomUUID();
  await admin.query(`INSERT INTO hon.saas_schedule_bindings(id,binding_key,generation_id,organization_id,school_id,requirements,requirements_digest,provider,provider_mode,status,status_reason,
   provider_account_reference,provider_subscription_reference,provider_schedule_reference,actor_principal_id,idempotency_key,observed_by_principal_id,observation_key,created_at,bound_at,activated_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,'STRIPE_SIMULATED','TEST',$8,$15,$9,$10,$11,$12,$13,$12,$14,'2026-10-01','2026-10-01','2026-10-02')`,
   [B[k],randomUUID(),randomUUID(),O[k],S[k],{billingInterval:interval,lockedPriceMinor:24900},randomBytes(32).toString('hex'),status,fake(),fake(),fake(),P('owner'),randomUUID(),randomUUID(),status==='ACTIVE'?'FIRST_PAYMENT_VERIFIED':'AMOUNT_MISMATCH']);
 }
 const periods={};
 async function paid(k,amount,paidAt,cs,ce,{event=true,name}={}){
  const id=randomUUID(),inv=fake(),ev=evt();
  await admin.query("INSERT INTO hon.saas_schedule_paid_periods(id,binding_id,provider_invoice_reference,provider_event_id,covered_starts_at,covered_ends_at,amount_minor,currency,recorded_at) VALUES($1,$2,$3,$4,$5,$6,$7,'USD',$8::timestamptz+interval '1 minute')",
   [id,B[k],inv,ev,cs,ce,amount,paidAt]);
  if(event)await providerEvent(k,ev,'invoice.paid',{invoiceReference:inv,amountMinor:amount},paidAt);
  periods[name??k]={id,inv}; return id;
 }
 async function providerEvent(k,ev,type,normalized,at){
  await admin.query("INSERT INTO hon.saas_schedule_provider_events(provider,provider_mode,provider_event_id,payload_digest,binding_id,event_type,normalized,outcome,outcome_reason,request_key,provider_occurred_at,received_at) VALUES('STRIPE_SIMULATED','TEST',$1,$2,$3,$4,$5,$6,$7,$8,$9,$9)",
   [ev,randomBytes(32).toString('hex'),B[k],type,normalized,type==='invoice.paid'?'APPLIED':'NEEDS_REVIEW',type==='invoice.paid'?'FIRST_PAYMENT_VERIFIED':'REVERSAL_REVIEW_REQUIRED',randomUUID(),at]);
 }
 // A: San Jose monthly, paid in January (Pacific; 07:59Z on Feb 1 is still January 31 in California), refunded in February.
 await binding('A','MONTHLY');
 await paid('A',24900,'2027-02-01T07:59:00Z','2027-02-01T07:59:00Z','2027-03-01T07:59:00Z',{name:'A1'});
 await providerEvent('A',evt(),'charge.refunded',{relatedInvoiceReference:periods.A1.inv,amountMinor:24900},'2027-02-10T18:00:00Z');
 await paid('A',24900,'2027-05-05T18:00:00Z','2027-05-05T18:00:00Z','2027-06-05T18:00:00Z',{name:'A2'}); // outside Q1
 // B: Fresno annual paid 2026-12-15, covering into 2027: prorated, statewide rate (the postal rate starts in March), no event row.
 await binding('B','ANNUAL');
 const bStart='2026-12-15T18:00:00Z',bEnd='2027-12-15T18:00:00Z';
 await paid('B',209700,bStart,bStart,bEnd,{event:false});
 // C: Texas monthly + a dispute. D: no address. F: Nevada at the sale. G: outside the US.
 await binding('C','MONTHLY'); await paid('C',24900,'2027-01-10T18:00:00Z','2027-01-10T18:00:00Z','2027-02-10T18:00:00Z');
 await providerEvent('C',evt(),'charge.dispute.created',{relatedInvoiceReference:periods.C.inv,amountMinor:24900},'2027-01-15T18:00:00Z');
 await binding('D','MONTHLY'); await paid('D',24900,'2027-01-20T18:00:00Z','2027-01-20T18:00:00Z','2027-02-20T18:00:00Z');
 await binding('F','MONTHLY'); await paid('F',24900,'2027-01-25T18:00:00Z','2027-01-25T18:00:00Z','2027-02-25T18:00:00Z');
 await binding('G','MONTHLY'); await paid('G',24900,'2027-03-03T18:00:00Z','2027-03-03T18:00:00Z','2027-04-03T18:00:00Z');
 // E: lifetime, paid in February, address added in March (city spelled loosely still matches San Jose).
 await binding('E','ONE_TIME');
 const eAt='2027-02-02T18:00:00Z',ePeriod=await paid('E',189600,eAt,eAt,'2127-02-02T18:00:00Z');
 await admin.query("INSERT INTO hon.saas_lifetime_sales(offer_id,offer_set_id,offer_kind,sale_number,organization_id,school_id,binding_id,paid_period_id,provider_event_id,price_minor,sold_at) VALUES($1,$2,'LIFETIME',1,$3,$4,$5,$6,$7,189600,$8)",
  [randomUUID(),randomUUID(),O.E,S.E,B.E,ePeriod,evt(),eAt]);
 // A school with a binding in play and no address, and none paid: still listed for HQ to ask.
 await binding('N','MONTHLY','NEEDS_REVIEW');

 const mid=await rowCounts();
 const q1=await read('2027-01',3);
 assert.deepEqual(await rowCounts(),mid,'the read writes nothing');
 const mine=q1.lines.filter(l=>Object.values(S).includes(l.schoolId));
 const sj=93750,base=72500,top=(t,p)=>Math.round(t*p/1e6),inc=(t,p)=>t-Math.round(t*1e6/(1e6+p));
 const by=(k,kind='PAYMENT')=>mine.find(l=>l.schoolId===S[k]&&l.kind===kind);
 assert.deepEqual(mine.map(l=>[Object.keys(S).find(k=>S[k]===l.schoolId),l.kind,l.month]),
  [['C','PAYMENT','2027-01'],['D','PAYMENT','2027-01'],['F','PAYMENT','2027-01'],['A','PAYMENT','2027-01'],['E','PAYMENT','2027-02'],['A','REFUND','2027-02'],['G','PAYMENT','2027-03']],
  'ordered by time, Pacific months, May payment and December payment outside');
 assert.deepEqual(by('A'),{...by('A'),locationStatus:'CA',state:'CA',city:'San Jose',taxableMinor:24900,ratePpm:sj,rateSource:'CITY',taxOnTopMinor:2334,taxIncludedMinor:2134,flags:[],providerMode:'TEST',billingInterval:'MONTHLY'});
 assert.deepEqual(by('A','REFUND'),{...by('A','REFUND'),amountMinor:-24900,taxableMinor:-24900,taxOnTopMinor:-2334,taxIncludedMinor:-2134});
 assert.deepEqual(by('E'),{...by('E'),locationStatus:'CA',taxableMinor:189600,ratePpm:sj,rateSource:'CITY',taxOnTopMinor:top(189600,sj),taxIncludedMinor:inc(189600,sj),
  coveredFrom:null,coveredTo:null,flags:['LIFETIME_REVIEW','LOCATION_ADDED_AFTER_SALE'],billingInterval:'ONE_TIME'});
 assert.deepEqual(by('F'),{...by('F'),locationStatus:'OTHER_US_STATE',state:'NV',taxableMinor:0,ratePpm:null,rateSource:null,taxOnTopMinor:0,taxIncludedMinor:0,flags:[]});
 assert.deepEqual(by('C'),{...by('C'),locationStatus:'OTHER_US_STATE',state:'TX',taxableMinor:0});
 assert.deepEqual(by('D'),{...by('D'),locationStatus:'MISSING',country:null,state:null,taxableMinor:0,flags:['LOCATION_MISSING']});
 assert.deepEqual(by('G'),{...by('G'),locationStatus:'OUTSIDE_US',country:'CA',state:'ON',taxableMinor:0});
 assert.equal(by('A').at,'2027-02-01T07:59:00.000Z','payment time is the provider event time, not the recorded time');
 const sum=(ls,f)=>ls.reduce((a,l)=>a+l[f],0),ca=mine.filter(l=>l.locationStatus==='CA');
 const delta=(a,b)=>Object.fromEntries(Object.entries(a).filter(([k])=>typeof a[k]==='number').map(([k,v])=>[k,v-b[k]]));
 const empty=await (async()=>{await admin.query('SAVEPOINT s');await admin.query('DELETE FROM hon.saas_schedule_paid_periods WHERE binding_id=ANY($1::uuid[])',[Object.values(B)]);await admin.query('DELETE FROM hon.saas_schedule_provider_events WHERE binding_id=ANY($1::uuid[])',[Object.values(B)]);const r=await read('2027-01',3);await admin.query('ROLLBACK TO SAVEPOINT s');return r;})();
 assert.deepEqual(q1.months.map((m,i)=>delta(m,empty.months[i])),[
  {caGrossMinor:24900,caRefundsMinor:0,caTaxableMinor:24900,taxOnTopMinor:2334,taxIncludedMinor:2134,caLineCount:1,locationMissingNetMinor:24900},
  {caGrossMinor:189600,caRefundsMinor:-24900,caTaxableMinor:189600-24900,taxOnTopMinor:top(189600,sj)-2334,taxIncludedMinor:inc(189600,sj)-2134,caLineCount:2,locationMissingNetMinor:0},
  {caGrossMinor:0,caRefundsMinor:0,caTaxableMinor:0,taxOnTopMinor:0,taxIncludedMinor:0,caLineCount:0,locationMissingNetMinor:0}]);
 assert.deepEqual(q1.quarters.map(q=>q.quarter),['2027-Q1']); assert.equal(q1.quarters[0].complete,true);
 assert.equal(q1.quarters[0].taxOnTopMinor-empty.quarters[0].taxOnTopMinor,sum(ca,'taxOnTopMinor'),'quarter = sum of lines');
 assert.equal(q1.quarters[0].caTaxableMinor-empty.quarters[0].caTaxableMinor,sum(ca,'taxableMinor'));
 const placeOf=(r,p)=>r.byPlace.find(x=>x.place===p)??{schools:0,grossMinor:0,refundsMinor:0};
 assert.deepEqual(['CA','TX','NV','MISSING','OUTSIDE_US'].map(p=>[p,placeOf(q1,p).grossMinor-placeOf(empty,p).grossMinor]),
  [['CA',24900+189600],['TX',24900],['NV',24900],['MISSING',24900],['OUTSIDE_US',24900]]);
 assert.equal(placeOf(q1,'CA').refundsMinor-placeOf(empty,'CA').refundsMinor,-24900);
 assert.equal(q1.disputesInRange-empty.disputesInRange,1,'disputes counted, not subtracted');
 assert.deepEqual(q1.missingLocations.filter(s=>Object.values(S).includes(s.schoolId)).map(s=>s.schoolId).sort(),[S.D,S.N].sort());
 // B: the December annual payment straddles the start: prorated by time, statewide rate (postal rate effective later).
 const dec=await read('2026-12',4),b=dec.lines.find(l=>l.schoolId===S.B);
 const share=(Date.parse(bEnd)-Date.parse('2027-01-01T08:00:00Z'))/(Date.parse(bEnd)-Date.parse(bStart)),bt=Math.round(209700*share);
 assert.equal(b.at,'2026-12-15T18:01:00.000Z','no event row: recorded time');
 assert.deepEqual(b,{...b,month:'2026-12',postalCode:'93721-1234',taxableMinor:bt,ratePpm:base,rateSource:'STATEWIDE',taxOnTopMinor:top(bt,base),taxIncludedMinor:inc(bt,base),
  flags:['STRADDLES_START','BASE_RATE_ONLY']});
 assert.deepEqual(dec.quarters.map(q=>[q.quarter,q.complete]),[['2026-Q4',false],['2027-Q1',true]]);
 // Refund amounts are cumulative per invoice: each line is only the increase, a repeated amount adds nothing, never past the payment.
 for(const[amount,at]of [[5000,'2027-05-10T18:00:00Z'],[5000,'2027-05-11T18:00:00Z'],[10000,'2027-05-12T18:00:00Z'],[30000,'2027-05-13T18:00:00Z'],[24900,'2027-05-14T18:00:00Z']])
  await providerEvent('A',evt(),'charge.refunded',{relatedInvoiceReference:periods.A2.inv,amountMinor:amount},at);
 const may=await read('2027-05',1),mayA=may.lines.filter(l=>l.schoolId===S.A&&l.kind==='REFUND');
 assert.deepEqual(mayA.map(l=>[l.at,l.amountMinor,l.taxableMinor]),[['2027-05-10T18:00:00.000Z',-5000,-5000],['2027-05-12T18:00:00.000Z',-5000,-5000],['2027-05-13T18:00:00.000Z',-14900,-14900]]);
 assert.equal(sum(mayA,'amountMinor'),-24900,'two partials and a full refund never exceed the payment');
 // A payment entirely before the start is not taxable.
 await paid('A',24900,'2026-11-05T18:00:00Z','2026-11-05T18:00:00Z','2026-12-05T18:00:00Z',{name:'A0'});
 const nov=(await read('2026-11',1)).lines.find(l=>l.schoolId===S.A);
 assert.deepEqual(nov,{...nov,taxableMinor:0,taxOnTopMinor:0,taxIncludedMinor:0,flags:[]});
 // A postal-code rate beats the city rate; a school in another postal code keeps the city rate.
 await admin.query("INSERT INTO hon.hq_ca_tax_rates(match_kind,match_value,label,rate_ppm,effective_from,source_note,recorded_by_principal_id,recorded_at) VALUES('POSTAL_CODE','95112','95112 rate',102500,'2027-01-01','proof',$1,clock_timestamp())",[P('owner')]);
 const q1b=await read('2027-01',3),a2=q1b.lines.find(l=>l.schoolId===S.A&&l.kind==='PAYMENT'),e2=q1b.lines.find(l=>l.schoolId===S.E);
 assert.deepEqual([a2.rateSource,a2.ratePpm,a2.taxOnTopMinor],['POSTAL_CODE',102500,top(24900,102500)]);
 assert.deepEqual([e2.rateSource,e2.ratePpm],['CITY',sj]);
 assert(!JSON.stringify(q1).match(/fake_|evt_|example\.test|oidc:/),'no provider or person reference');
 await admin.query('ROLLBACK');
 assert.deepEqual(await rowCounts(),before,'everything added is rolled back');

 // ---------- 3. a reader revoked meanwhile gets nothing ----------
 await admin.query("UPDATE hon.hq_operator_grants SET effective_until=clock_timestamp() WHERE principal_id=$1",[P('billingOp')]);
 await deny(reads.readHqCaSalesTax(H('billingOp'),{}),403,'SAAS_FORBIDDEN');
 console.log('HQ California sales tax proof passed (posture, seeded base rate, append-only rates, authority, owner-only rate add with replay/key reuse/duplicate/bad input, Pacific months, address at sale, taxable share from 2027-01-01, lifetime by payment date, postal > city > statewide with effective dates, both tax amounts per line, totals = sums, refunds, disputes, places, missing addresses, read-only, revocation).');
}finally{
 try{await cleanup();}finally{await Promise.allSettled([admin.end(),restricted.end(),database.onModuleDestroy?.()]);}
}
