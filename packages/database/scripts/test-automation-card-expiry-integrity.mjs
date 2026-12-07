/** Card-expiry notices (0763): real signed HON sessions -> Nest/guard -> fixed runtime SQL turn a CARD_EXPIRING workflow on; the
 *  date scan and step runner are driven from this proof's owner connection exactly as the dedicated worker login calls them.
 *  Payers, saved cards and connections are SYNTHETIC rows in SYNTHETIC schools (cards are fixture rows, no provider is called).
 *  Messages are only QUEUED; no provider, payment or AI is called. */
import assert from 'node:assert/strict';
import {randomUUID as K,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {request} from 'node:http';
import pg from 'pg';
import {readFile} from 'node:fs/promises';
const owner=new URL(process.env.DATABASE_URL??''),runtime=new URL(process.env.HON_RUNTIME_DATABASE_URL??'');
for(const [u,user]of [[owner,'hon_champions_owner'],[runtime,'hon_champions_runtime']]){
 assert.equal(u.protocol,'postgresql:');assert.equal(u.hostname,'localhost');assert.equal(u.port,'5432');assert.equal(u.pathname,'/hon_champions_validation');assert.equal(u.username,user);assert(u.password);assert.equal(u.search,'');assert.equal(u.hash,'');
}
for(const key of Object.keys(process.env))assert(!/^(?:PG[A-Z_]*|STRIPE.*|SQUARE.*|TWILIO.*|ZERNIO.*|SENDGRID.*|OPENAI.*|OPENROUTER.*|ANTHROPIC.*|SUPABASE.*|AWS.*|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER|AUTOMATION|COMMUNICATION).*)$/i.test(key));
const require=createRequire(new URL('../../../apps/api/package.json',import.meta.url));require('reflect-metadata');
const {Test}=require('@nestjs/testing'),{issueSession,HON_SESSION_COOKIE}=require('@hon/auth');
const {RuntimeDatabaseService}=require('./dist/foundation/runtime-database.service.js');
const {HonIdentityService}=require('./dist/foundation/hon-identity.service.js');
const {AutomationWorkflowController,ContactTagController}=require('./dist/automations/automation.controller.js');
const {AutomationService}=require('./dist/automations/automation.service.js');
const guards=require('./dist/automations/automation.guard.js');
const C=require('@hon/contracts');
const admin=new pg.Client({connectionString:owner.toString(),ssl:false}),restricted=new pg.Client({connectionString:runtime.toString(),ssl:false});
const database=new RuntimeDatabaseService();let app,groups=0,origin;
const session={mode:'OIDC',audience:'automation-card-expiry-disposable',secret:createHash('sha256').update(K()).digest('hex')};
Object.assign(process.env,{HON_AUTH_MODE:session.mode,HON_SESSION_AUDIENCE:session.audience,HON_SESSION_JWT_SECRET:session.secret,HON_SESSION_VERIFIED_EMAIL_ENABLED:'true'});
const AUTOMATION='00000000-0000-4000-8000-000000000368';
const pass=name=>console.log('PASS AUTOMATION CARD EXPIRY '+(++groups)+' '+name);
const q=async(sql,args=[])=>(await admin.query(sql,args)).rows;
async function send(path,{identity,body,key=K(),method='GET',command,headers={}}={}){
 const cookie=identity?HON_SESSION_COOKIE+'='+issueSession(identity,{...session,emitVerifiedEmail:true},Math.floor(Date.now()/1000)):undefined;
 return new Promise((resolve,reject)=>{const req=request(origin+'/v1/'+path,{method,headers:{...(cookie?{cookie}:{}),origin,'sec-fetch-site':'same-origin','sec-fetch-mode':'same-origin','sec-fetch-dest':'empty',...(method==='POST'?{'content-type':'application/json','x-hon-human-command':command,...(key===null?{}:{'idempotency-key':key})}:{}),...headers}},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(text||'{}'),headers:res.headers}));});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));});
}
const ok=r=>{assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.headers['cache-control'],'private, no-store');return r.body.data;};
const identity=label=>({externalSubject:'oidc:automation-card-expiry:'+label+':'+K(),email:label+'-'+K()+'@example.invalid',emailVerified:true});
let terms;
async function register(label){const p=identity(label);
 const r=(await restricted.query('SELECT hon.register_hon_os_school($1,$2,$3::jsonb,$4) data',[p.externalSubject,p.email,{ownerName:'Synthetic '+label,schoolName:'Synthetic '+label+' Dojo',legalName:'Synthetic '+label+' LLC',timezone:'America/Chicago',termsVersionId:terms,confirmation:C.SIGNUP_CONFIRMATION},K()])).rows[0].data;
 const w={...p,org:r.organizationId,school:r.schoolId,label};
 await q("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'COMPLETE','ACTIVE',clock_timestamp()-interval '1 day') ON CONFLICT(organization_id) DO UPDATE SET tier='COMPLETE',status='ACTIVE',effective_from=excluded.effective_from,effective_until=NULL",[w.org]);
 return w;}
const base=w=>`organizations/${w.org}/schools/${w.school}/automations`;
const post=(w,path,body,command,key=K())=>send(path,{identity:w,method:'POST',key,body,command});
const scan=async(n=100)=>(await q('SELECT hon.scan_automation_schedules($1) d',[n]))[0].d;
const runDue=async(n=100)=>(await q('SELECT hon.run_due_automation_steps($1) d',[n]))[0].d;
const def=(trigger,steps)=>({schemaVersion:1,trigger,entry:{reentry:'EVERY_TIME',reentryDays:null,conditions:[]},exitWhen:[],steps});
const sms=(id,next,text='Hi {{first_name}}, the card {{school_name}} has on file for your tuition expires soon.')=>({id,type:'SEND_SMS',content:{mode:'FIXED',text},next});
async function create(w,name,definition){const r=await post(w,base(w),{name,definition},C.AUTOMATION_CREATE_COMMAND);return C.verifyAutomationWorkflowDetail(ok(r)).workflow;}
const activate=(w,wf,version=wf.latestVersion)=>post(w,base(w)+'/'+wf.workflowId+'/activate',{expectedRevision:wf.revision,version},C.AUTOMATION_ACTIVATE_COMMAND);
async function on(w,name,trigger){const wf=await create(w,name,def(trigger,[sms('hi',null)]));return C.verifyAutomationWorkflowDetail(ok(await activate(w,wf))).workflow;}
const runsOf=id=>q('SELECT * FROM hon.automation_runs WHERE workflow_id=$1 ORDER BY person_id,trigger_key',[id]);
const scansOf=id=>q("SELECT *,to_char(local_date,'YYYY-MM-DD') ld FROM hon.automation_schedule_scans WHERE workflow_id=$1 ORDER BY local_date",[id]);
const candidates=(id,today,zone='UTC')=>q('SELECT c.* FROM hon.automation_workflows w JOIN hon.automation_workflow_versions v ON v.workflow_id=w.id AND v.version=w.active_version, hon.automation_date_candidates(w,v.definition,$2::date,$3) c WHERE w.id=$1 ORDER BY c.person_id,c.trigger_key',[id,today,zone]);
const zoneAt=async(from,to)=>(await q("SELECT name FROM pg_timezone_names WHERE name ~ '^Etc/GMT[+-][0-9]+$' AND (clock_timestamp() AT TIME ZONE name)::time BETWEEN $1::time AND $2::time ORDER BY name LIMIT 1",[from,to]))[0].name;
const md5uuid=s=>{const h=createHash('md5').update(s).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;};
const cardKey=m=>'cexp:'+md5uuid(m.id+':'+m.year+'-'+m.month);
// Fixture rows record the fixed AUTOMATION principal as their (synthetic) actor.
const STAFF=AUTOMATION;
// Fixture-only rows written by the disposable owner with the 0321/0258 guards switched off inside one transaction; the setup
// and save flow itself is proven by the 0321 proof.
async function fixture(run){await admin.query('BEGIN');
 try{for(const t of ['school_pay_connections','school_pay_customers','school_pay_method_setups','school_pay_methods'])await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
  await run();
  for(const t of ['school_pay_connections','school_pay_customers','school_pay_method_setups','school_pay_methods'])await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);
  await admin.query('COMMIT');}catch(e){await admin.query('ROLLBACK');throw e;}}
async function connect(w){w.connection=K();await fixture(()=>q(`INSERT INTO hon.school_pay_connections(id,organization_id,school_id,provider_code,state,provider_account_ref,charges_enabled,payouts_enabled,capabilities,is_default,started_by_principal_id)
  VALUES($1,$2,$3,'STRIPE_CONNECT','CONNECTED_ACTIVE',$4,true,true,'{"oneTimeCard":true,"storedCard":true,"bankDebit":false,"offSessionRecurring":true,"refunds":true}'::jsonb,true,$5)`,[w.connection,w.org,w.school,'acct_sim'+K().slice(0,8),STAFF]));}
// A synthetic payer (person with SMS consent + billing account) at a school.
async function payer(w,given){const person=K(),account=K();
 await q("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,$4,'Synthetic',$5,'+15555550123')",[person,w.org,w.school,given,given.toLowerCase()+'-'+K().slice(0,8)+'@example.invalid']);
 await q("INSERT INTO hon.communication_consents(organization_id,school_id,person_id,channel,status,source,captured_at,updated_by_principal_id) VALUES($1,$2,$3,'SMS','OPTED_IN','IMPORT',now(),$4)",[w.org,w.school,person,AUTOMATION]);
 await q('INSERT INTO hon.billing_accounts(id,organization_id,school_id,responsible_person_id) VALUES($1,$2,$3,$4)',[account,w.org,w.school,person]);
 const customer=K();
 await fixture(()=>q('INSERT INTO hon.school_pay_customers(id,organization_id,school_id,connection_id,billing_account_id,provider_customer_ref,created_by_principal_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[customer,w.org,w.school,w.connection,account,'cus_sim'+K().slice(0,8),STAFF]));
 return {person,account,customer,w,given};}
// A saved method for a payer; year/month null for a bank account.
async function card(p,year,month,kind='CARD'){const id=K(),setup=K();
 await fixture(async()=>{
  await q(`INSERT INTO hon.school_pay_method_setups(id,organization_id,school_id,connection_id,billing_account_id,customer_id,state,provider_setup_ref,method_kinds,consent_text_version,expires_at,method_id,version,ended_at,ended_by_principal_id,created_by_principal_id)
    VALUES($1,$2,$3,$4,$5,$6,'COMPLETED',$7,ARRAY['CARD','US_BANK_ACCOUNT'],'v1',clock_timestamp()+interval '30 minutes',$8,2,clock_timestamp(),$9,$9)`,[setup,p.w.org,p.w.school,p.w.connection,p.account,p.customer,'seti_sim'+K().slice(0,8),id,STAFF]);
  await q(`INSERT INTO hon.school_pay_methods(id,organization_id,school_id,connection_id,billing_account_id,customer_id,setup_id,provider_method_ref,kind,brand,last4,exp_month,exp_year,consent_text_version,created_by_principal_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'4242',$11,$12,'v1',$13)`,[id,p.w.org,p.w.school,p.w.connection,p.account,p.customer,setup,'pm_sim'+K().slice(0,8),kind,kind==='CARD'?'VISA':'BANK',month,year,STAFF]);
 });
 return {id,year,month,p};}
const remove=m=>fixture(()=>q("UPDATE hon.school_pay_methods SET status='REMOVED',removed_at=clock_timestamp(),removed_by_principal_id=$2,remove_reason='Synthetic removal',version=version+1 WHERE id=$1",[m.id,STAFF]));
const mine=[];

try{
 await Promise.all([admin.connect(),restricted.connect()]);
 assert.equal((await q("SELECT shobj_description(oid,'pg_database') m FROM pg_database WHERE datname=current_database()"))[0].m,'HON disposable Champions Club validation');

 // 1. The definition: CARD_EXPIRING takes daysBefore 7..60 only, in the database and in @hon/contracts alike; it is runnable.
 const trig=async t=>(await q('SELECT hon.automation_trigger_ok($1::jsonb) ok',[JSON.stringify(t)]))[0].ok;
 for(const [config,want] of [[{daysBefore:7},true],[{daysBefore:60},true],[{daysBefore:6},false],[{daysBefore:61},false],[{daysBefore:'21'},false],[{days:21},false],[{daysBefore:21,x:1},false],[{},false]]){
  assert.equal(await trig({kind:'CARD_EXPIRING',config}),want,JSON.stringify(config));
  let contracts=true;try{C.validateAutomationDefinition(def({kind:'CARD_EXPIRING',config},[sms('hi',null)]));}catch{contracts=false;}
  assert.equal(contracts,want,'contracts '+JSON.stringify(config));
 }
 assert.equal((await q('SELECT hon.automation_unavailable($1::jsonb) p',[JSON.stringify(def({kind:'CARD_EXPIRING',config:{daysBefore:21}},[sms('hi',null)]))]))[0].p,null);
 assert.equal((await q("SELECT hon.automation_unavailable(jsonb_build_object('trigger',jsonb_build_object('kind','SCHEDULE'))) p"))[0].p,'trigger SCHEDULE');
 for(const f of ['hon.automation_date_candidates(hon.automation_workflows,jsonb,date,text)','hon.scan_automation_schedules(integer)','hon.automation_trigger_ok(jsonb)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[runtime.username,f]))[0].ok,false,f);
 pass('CARD_EXPIRING accepts daysBefore 7..60 only, in PostgreSQL and @hon/contracts alike, is runnable, and the scan and candidates stay off the runtime');

 const module=await Test.createTestingModule({controllers:[AutomationWorkflowController,ContactTagController],providers:[AutomationService,...Object.values(guards),HonIdentityService,{provide:RuntimeDatabaseService,useValue:database}]}).compile();
 app=module.createNestApplication({logger:false});app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');origin=await app.getUrl();process.env.HON_PUBLIC_ORIGIN=origin;
 await q("UPDATE hon.hon_os_signup_program SET status='TEST_MODE',recorded_at=clock_timestamp() WHERE program_id=1");
 terms=(await q('SELECT id FROM hon.hon_os_signup_terms_versions ORDER BY version DESC LIMIT 1'))[0].id;
 // Earlier proofs on this shared fixture register schools too and can use up the global hourly signup limit. Give this
 // proof (and the later ones on the fixture) signup headroom with a fixture-only limit version, as test-school-voice-apps does.
 {const l=(await q('SELECT version v,signups_per_hour sh,signups_per_day sd,trials_per_hour h,trials_per_day d FROM hon.hon_os_admission_limit_versions ORDER BY version DESC LIMIT 1'))[0];
  const used=(await q("SELECT count(*) FILTER (WHERE registered_at>clock_timestamp()-interval '1 hour') hr,count(*) FILTER (WHERE registered_at>clock_timestamp()-interval '1 day') dy FROM hon.hon_os_school_registrations"))[0];
  const sh=Math.max(l.sh,Number(used.hr)+20),sd=Math.max(l.sd,Number(used.dy)+20,sh);
  if(sh>l.sh||sd>l.sd)await q('INSERT INTO hon.hon_os_admission_limit_versions(version,signups_per_hour,signups_per_day,trials_per_hour,trials_per_day) VALUES($1,$2,$3,$4,$5)',[l.v+1,sh,sd,l.h,l.d]);}
 const a=await register('alpha'),b=await register('beta');
 const after9=await zoneAt('10:00','22:00');
 for(const w of [a,b]){await q('UPDATE hon.schools SET timezone=$2 WHERE id=$1',[w.school,after9]);await connect(w);}

 // 2. Who qualifies, on a fixed day (10 March 2031, 21 days): a card ending March 2031 (21 days ahead) and one that ended
 // February 2031 (10 days ago); not April 2031 (51 days), not January 2031 (38 days ago), not a bank account, not a removed card,
 // not a payer who already has another good method, not another school's card. Two expiring cards of one payer are two subjects.
 const wf21=await on(a,'Card expiring',{kind:'CARD_EXPIRING',config:{daysBefore:21}});mine.push(wf21.workflowId);
 assert.equal(wf21.status,'ACTIVE');
 const pMarch=await payer(a,'March'),pFeb=await payer(a,'February'),pApril=await payer(a,'April'),pJan=await payer(a,'January'),pBank=await payer(a,'Bank'),
  pGone=await payer(a,'Removed'),pNew=await payer(a,'Renewed'),pTwo=await payer(a,'Twice'),pBankToo=await payer(a,'BankToo'),pOther=await payer(b,'Elsewhere');
 const cMarch=await card(pMarch,2031,3),cFeb=await card(pFeb,2031,2);await card(pApril,2031,4);await card(pJan,2031,1);await card(pBank,null,null,'US_BANK_ACCOUNT');
 const cGone=await card(pGone,2031,3);await remove(cGone);
 await card(pNew,2031,3);await card(pNew,2034,8);
 const cTwo1=await card(pTwo,2031,3),cTwo2=await card(pTwo,2031,2);
 await card(pBankToo,2031,3);await card(pBankToo,null,null,'US_BANK_ACCOUNT');
 await card(pOther,2031,3);
 let c=await candidates(wf21.workflowId,'2031-03-10');
 const want=[[pMarch.person,cardKey(cMarch)],[pFeb.person,cardKey(cFeb)],[pTwo.person,cardKey(cTwo1)],[pTwo.person,cardKey(cTwo2)]].sort((x,y)=>(x[0]+x[1]).localeCompare(y[0]+y[1]));
 assert.deepEqual(c.map(r=>[r.person_id,r.trigger_key]).sort((x,y)=>(x[0]+x[1]).localeCompare(y[0]+y[1])),want);
 // The window edges: the card's last day exactly daysBefore ahead counts, one day more does not; 30 days after counts, 31 does not.
 assert(!(await candidates(wf21.workflowId,'2031-03-09')).some(r=>r.person_id===pMarch.person));
 assert((await candidates(wf21.workflowId,'2031-03-10')).some(r=>r.person_id===pMarch.person));
 assert((await candidates(wf21.workflowId,'2031-03-30')).some(r=>r.person_id===pFeb.person));
 assert(!(await candidates(wf21.workflowId,'2031-03-31')).some(r=>r.person_id===pFeb.person));
 // A leap-year February ends on the 29th.
 const pLeap=await payer(a,'Leap');const cLeap=await card(pLeap,2032,2);
 assert((await candidates(wf21.workflowId,'2032-02-08')).some(r=>r.person_id===pLeap.person&&r.trigger_key===cardKey(cLeap)));
 assert(!(await candidates(wf21.workflowId,'2032-02-07')).some(r=>r.person_id===pLeap.person));
 pass('a card is a subject from daysBefore days before the end of its expiry month until 30 days after; banks, removed cards, payers with another good method and other schools never are; one key per card and expiry');

 // 3. The live scan: a payer whose card ends this month (within 60 days today) gets one run as the payer contact, the receipt says
 // CARD_EXPIRING, a second scan the same day starts nothing, and the run queues the SMS as AUTOMATION with no card digits.
 const wf60=await on(a,'Card expiring soon',{kind:'CARD_EXPIRING',config:{daysBefore:60}});mine.push(wf60.workflowId);
 const today=(await q("SELECT extract(year FROM (clock_timestamp() AT TIME ZONE $1))::int y,extract(month FROM (clock_timestamp() AT TIME ZONE $1))::int m,to_char((clock_timestamp() AT TIME ZONE $1)::date,'YYYY-MM-DD') d",[after9]))[0];
 const pNow=await payer(a,'Now');const cNow=await card(pNow,today.y,today.m);
 const pLater=await payer(a,'Later');await card(pLater,today.y+3,today.m);
 const pB=await payer(b,'Bravo');await card(pB,today.y,today.m);
 let d=await scan();assert.equal(d.failed,0,JSON.stringify(d));
 let runs=await runsOf(wf60.workflowId);
 assert.deepEqual(runs.filter(r=>[pNow.person,pLater.person,pB.person].includes(r.person_id)).map(r=>[r.person_id,r.trigger_key]),[[pNow.person,cardKey(cNow)]]);
 assert(runs.every(r=>r.organization_id===a.org&&r.school_id===a.school&&r.trigger_event_id===null));
 const scans=await scansOf(wf60.workflowId);assert.equal(scans.length,1);
 assert.deepEqual([scans[0].trigger_kind,scans[0].failure_code,scans[0].ld],['CARD_EXPIRING',null,today.d]);
 const count=runs.length;d=await scan();assert.equal((await runsOf(wf60.workflowId)).length,count);assert.equal((await scansOf(wf60.workflowId)).length,1);
 await runDue();
 const text=(await q("SELECT m.* FROM hon.communication_messages m JOIN hon.automation_run_steps s ON s.message_id=m.id JOIN hon.automation_runs r ON r.id=s.run_id WHERE r.workflow_id=$1 AND r.person_id=$2",[wf60.workflowId,pNow.person]))[0];
 assert.equal(text.origin_kind,'AUTOMATION');assert.equal(text.channel,'SMS');assert.equal(text.lifecycle,'QUEUED');
 assert.equal(text.content,'Hi Now, the card Synthetic alpha Dojo has on file for your tuition expires soon.');assert.doesNotMatch(text.content,/4242/);
 pass('the worker scan starts one run per expiring card for the payer contact, receipts CARD_EXPIRING once a school day, and the queued text carries no card digits');

 // 4. One notice per card and expiry: after its run ends the same card never starts another; replacing it with a new card or
 // removing it leaves nothing to send.
 assert.equal((await candidates(wf60.workflowId,today.d,after9)).some(r=>r.person_id===pNow.person),false);
 await card(pNow,today.y+4,1);
 const pSwap=await payer(a,'Swap');await card(pSwap,today.y,today.m);
 assert((await candidates(wf60.workflowId,today.d,after9)).some(r=>r.person_id===pSwap.person));
 await card(pSwap,today.y+4,1);
 assert.equal((await candidates(wf60.workflowId,today.d,after9)).some(r=>r.person_id===pSwap.person),false);
 const pDrop=await payer(a,'Drop');const cDrop=await card(pDrop,today.y,today.m);
 assert((await candidates(wf60.workflowId,today.d,after9)).some(r=>r.person_id===pDrop.person));
 await remove(cDrop);
 assert.equal((await candidates(wf60.workflowId,today.d,after9)).some(r=>r.person_id===pDrop.person),false);
 pass('a card already noticed never repeats; a payer who adds a new card or whose card is removed gets nothing');

 // 5. The canonical 011 exact verification (0416, 0423 and 0574 sections, with the 0763 bodies) passes and refuses drift.
 const verify=await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const section=(begin,end)=>{const x=verify.split(begin)[1]?.split(end)[0];assert(x,begin);return x.replace(/^[^\n]*\n/,'').replaceAll('hon_runtime',runtime.username);};
 const s416=section('-- Automation workflows and contact tags exact verification (AU-1 0416)','-- End automation workflows and contact tags exact verification.');
 const s423=section('-- Automation engine exact verification (AU-2 0423)','-- End automation engine exact verification.');
 const s574=section('-- Automation date triggers exact verification (AU-3 0574)','-- End automation date triggers exact verification.');
 await admin.query(s416);await admin.query(s423);await admin.query(s574);
 for(const [drift,sql,pattern] of [
  ["CREATE OR REPLACE FUNCTION hon.automation_date_candidates(w hon.automation_workflows,d jsonb,p_today date,p_zone text) RETURNS TABLE(person_id uuid,trigger_key text) LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $f$ SELECT NULL::uuid,NULL::text WHERE false $f$",s574,/Unsafe automation date trigger function/],
  [`GRANT EXECUTE ON FUNCTION hon.automation_date_candidates(hon.automation_workflows,jsonb,date,text) TO ${runtime.username}`,s574,/Unsafe automation date trigger function/]]){
  await admin.query('BEGIN');try{await admin.query(drift);await assert.rejects(admin.query(sql),pattern);}finally{await admin.query('ROLLBACK');}
  await admin.query(sql);
 }
 pass('the canonical 011 exact verification for 0416, 0423 and 0574 passes with the 0763 bodies and refuses a changed candidate body or a runtime grant');
 console.log('PASS: automation card-expiry notices (0763), '+groups+' groups');
}finally{
 for(const id of mine)await q("SELECT hon.automation_engine_pause($1,'FIXTURE_DONE')",[id]).catch(()=>{});
 await q("UPDATE hon.hon_os_signup_program SET status='CLOSED',recorded_at=clock_timestamp() WHERE program_id=1").catch(()=>{});await app?.close();await Promise.allSettled([admin.end(),restricted.end()]);}
