/** Google Ads lead forms (0764): real signed HON sessions -> Nest/guard -> fixed runtime SQL connect a school's Google lead form
 *  webhook; the intake function is driven from this proof's owner connection exactly as the communication worker login calls it
 *  (its grant is proven by name). SYNTHETIC schools and leads only; Google is never called and nothing is paid. */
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
const {SchoolGoogleLeadsController}=require('./dist/marketing/social/school-google-leads.controller.js');
const {SchoolGoogleLeadsService,googleLeadKeyHash}=require('./dist/marketing/social/school-google-leads.service.js');
const guards=require('./dist/marketing/social/school-social.guard.js');
const C=require('@hon/contracts');
const admin=new pg.Client({connectionString:owner.toString(),ssl:false}),restricted=new pg.Client({connectionString:runtime.toString(),ssl:false});
const database=new RuntimeDatabaseService();let app,groups=0,origin;
const session={mode:'OIDC',audience:'google-lead-forms-disposable',secret:createHash('sha256').update(K()).digest('hex')};
Object.assign(process.env,{HON_AUTH_MODE:session.mode,HON_SESSION_AUDIENCE:session.audience,HON_SESSION_JWT_SECRET:session.secret,HON_SESSION_VERIFIED_EMAIL_ENABLED:'true'});
const INTAKE='00000000-0000-4000-8000-00000000c764';
const pass=name=>console.log('PASS GOOGLE LEAD FORMS '+(++groups)+' '+name);
const q=async(sql,args=[])=>(await admin.query(sql,args)).rows;
async function send(path,{identity,body,key=K(),method='GET',command,headers={}}={}){
 const cookie=identity?HON_SESSION_COOKIE+'='+issueSession(identity,{...session,emitVerifiedEmail:true},Math.floor(Date.now()/1000)):undefined;
 return new Promise((resolve,reject)=>{const req=request(origin+'/v1/'+path,{method,headers:{...(cookie?{cookie}:{}),origin,'sec-fetch-site':'same-origin','sec-fetch-mode':'same-origin','sec-fetch-dest':'empty',...(method==='POST'?{'content-type':'application/json','x-hon-human-command':command,...(key===null?{}:{'idempotency-key':key})}:{}),...headers}},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(text||'{}'),headers:res.headers}));});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));});
}
const ok=r=>{assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.headers['cache-control'],'private, no-store');return r.body.data;};
const identity=label=>({externalSubject:'oidc:google-lead-forms:'+label+':'+K(),email:label+'-'+K()+'@example.invalid',emailVerified:true});
let terms;
async function register(label){const p=identity(label);
 const r=(await restricted.query('SELECT hon.register_hon_os_school($1,$2,$3::jsonb,$4) data',[p.externalSubject,p.email,{ownerName:'Synthetic '+label,schoolName:'Synthetic '+label+' Dojo',legalName:'Synthetic '+label+' LLC',timezone:'America/Chicago',termsVersionId:terms,confirmation:C.SIGNUP_CONFIRMATION},K()])).rows[0].data;
 const w={...p,org:r.organizationId,school:r.schoolId,label};
 await q("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'COMPLETE','ACTIVE',clock_timestamp()-interval '1 day') ON CONFLICT(organization_id) DO UPDATE SET tier='COMPLETE',status='ACTIVE',effective_from=excluded.effective_from,effective_until=NULL",[w.org]);
 return w;}
const base=w=>`organizations/${w.org}/schools/${w.school}/marketing/google-lead-forms`;
const read=w=>send(base(w),{identity:w});
const save=(w,body,key=K())=>send(base(w),{identity:w,method:'POST',key,body,command:C.GOOGLE_LEADS_SET_COMMAND});
async function pipeline(w){w.pipeline=K();w.stage=K();w.won=K();
 await q("INSERT INTO hon.crm_pipelines(id,organization_id,school_id,name) VALUES($1,$2,$3,'Synthetic pipeline')",[w.pipeline,w.org,w.school]);
 await q("INSERT INTO hon.crm_pipeline_stages(id,organization_id,school_id,pipeline_id,name,position) VALUES($1,$2,$3,$4,'New',1)",[w.stage,w.org,w.school,w.pipeline]);}
const intake=async(hook,key,lead)=>(await q('SELECT * FROM hon.record_google_lead($1::uuid,$2,$3::jsonb)',[hook,googleLeadKeyHash(key),JSON.stringify(lead)]))[0];
let n=0;
const lead=(over={})=>({leadId:'gl-'+(++n)+'-'+K().slice(0,8),formId:'40000000000',campaignId:'12345678901',adgroupId:'20000000000',creativeId:'30000000000',
 gclid:'TeStGcLiD',isTest:false,fullName:'Ada Lovelace',firstName:null,lastName:null,email:'ada-'+K().slice(0,6)+'@example.invalid',phone:'+15555550101',...over});

try{
 await Promise.all([admin.connect(),restricted.connect()]);
 assert.equal((await q("SELECT shobj_description(oid,'pg_database') m FROM pg_database WHERE datname=current_database()"))[0].m,'HON disposable Champions Club validation');

 // 1. Custody: two forced deny-all tables; the runtime has the read and the save only; intake is the communication worker's.
 for(const t of ['google_lead_hooks','google_lead_receipts']){
  const c=(await q('SELECT relrowsecurity rls,relforcerowsecurity forced FROM pg_class WHERE oid=$1::regclass',['hon.'+t]))[0];assert(c.rls&&c.forced,t);
  assert.equal((await q("SELECT count(*) n FROM pg_policies WHERE schemaname='hon' AND tablename=$1",[t]))[0].n,'0');
  for(const p of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'])assert.equal((await q('SELECT has_table_privilege($1,$2,$3) ok',[runtime.username,'hon.'+t,p]))[0].ok,false,t+' '+p);
 }
 for(const [f,want] of [['hon.read_school_google_lead_hook(text)',true],['hon.set_school_google_lead_hook(text,jsonb,text,uuid,uuid)',true],['hon.record_google_lead(uuid,text,jsonb)',false],
  ['hon.google_lead_hook_json(hon.google_lead_hooks)',false],['hon.guard_google_leads()',false]])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[runtime.username,f]))[0].ok,want,f);
 const worker=(await q("SELECT rolname FROM pg_roles WHERE rolname='hon_communication_worker'"))[0];
 if(worker)assert.equal((await q("SELECT has_function_privilege('hon_communication_worker','hon.record_google_lead(uuid,text,jsonb)'::regprocedure,'EXECUTE') ok"))[0].ok,true);
 await assert.rejects(restricted.query("SELECT * FROM hon.record_google_lead('00000000-0000-4000-8000-000000000001',repeat('a',64),'{}')"),/permission denied/);
 pass('forced deny-all RLS on hooks and receipts; the runtime reads and saves the school webhook only; intake is never runtime-callable');

 const module=await Test.createTestingModule({controllers:[SchoolGoogleLeadsController],providers:[SchoolGoogleLeadsService,...Object.values(guards).filter(g=>typeof g==='function'),HonIdentityService,{provide:RuntimeDatabaseService,useValue:database}]}).compile();
 app=module.createNestApplication({logger:false});app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');origin=await app.getUrl();process.env.HON_PUBLIC_ORIGIN=origin;
 await q("UPDATE hon.hon_os_signup_program SET status='TEST_MODE',recorded_at=clock_timestamp() WHERE program_id=1");
 terms=(await q('SELECT id FROM hon.hon_os_signup_terms_versions ORDER BY version DESC LIMIT 1'))[0].id;
 // Earlier proofs on this shared fixture register schools too and can use up the global hourly signup limit. Give this
 // proof (and the later ones on the fixture) signup headroom with a fixture-only limit version, as test-school-voice-apps does.
 {const l=(await q('SELECT version v,signups_per_hour sh,signups_per_day sd,trials_per_hour h,trials_per_day d FROM hon.hon_os_admission_limit_versions ORDER BY version DESC LIMIT 1'))[0];
  const used=(await q("SELECT count(*) FILTER (WHERE registered_at>clock_timestamp()-interval '1 hour') hr,count(*) FILTER (WHERE registered_at>clock_timestamp()-interval '1 day') dy FROM hon.hon_os_school_registrations"))[0];
  const sh=Math.max(l.sh,Number(used.hr)+20),sd=Math.max(l.sd,Number(used.dy)+20,sh);
  if(sh>l.sh||sd>l.sd)await q('INSERT INTO hon.hon_os_admission_limit_versions(version,signups_per_hour,signups_per_day,trials_per_hour,trials_per_day) VALUES($1,$2,$3,$4,$5)',[l.v+1,sh,sd,l.h,l.d]);}
 const a=await register('alpha'),b=await register('beta');await pipeline(a);await pipeline(b);

 // 2. Connecting: no hook yet; the first save makes the hook with a key shown once (only its SHA-256 stored); a replay gives
 // no key; a stale or missing version, another school's stage, a closed stage, the wrong browser command and bad input are refused.
 let r=ok(await read(a));assert.deepEqual(r,{hook:null,webhookUrl:null});
 const k1=K();
 let s=await save(a,{expectedVersion:null,pipelineStageId:a.stage,status:'ACTIVE',newKey:true},k1);const first=ok(s);
 assert.match(first.key,C.GOOGLE_LEAD_KEY);assert.equal(first.hook.status,'ACTIVE');assert.equal(first.hook.version,1);assert.equal(first.hook.pipelineStageId,a.stage);
 const row=(await q('SELECT * FROM hon.google_lead_hooks WHERE id=$1',[first.hook.hookId]))[0];
 assert.equal(row.key_sha256,googleLeadKeyHash(first.key));assert.equal(JSON.stringify(row).includes(first.key),false);
 const replay=ok(await save(a,{expectedVersion:null,pipelineStageId:a.stage,status:'ACTIVE',newKey:true},k1));assert.equal(replay.key,null);
 assert.equal((await save(a,{expectedVersion:null,pipelineStageId:a.stage,status:'ACTIVE',newKey:true})).status,409);
 assert.equal((await save(a,{expectedVersion:9,pipelineStageId:a.stage,status:'ACTIVE',newKey:false})).status,409);
 assert.equal((await save(a,{expectedVersion:1,pipelineStageId:b.stage,status:'ACTIVE',newKey:false})).status,404);
 assert.equal((await save(a,{expectedVersion:1,pipelineStageId:a.stage,status:'ON',newKey:false})).status,400);
 assert.equal((await send(base(a),{identity:a,method:'POST',body:{expectedVersion:1,pipelineStageId:a.stage,status:'ACTIVE',newKey:false},command:'marketing.social.read'})).status,403);
 assert.equal((await save(b,{expectedVersion:1,pipelineStageId:a.stage,status:'ACTIVE',newKey:false})).status,404);
 assert.equal((await send(`organizations/${a.org}/schools/${a.school}/marketing/google-lead-forms`,{identity:b})).status,403);
 r=ok(await read(a));assert.equal(r.hook.hookId,first.hook.hookId);assert.equal(JSON.stringify(r).includes('key_sha256'),false);
 assert.equal((await q("SELECT count(*) n FROM hon.audit_events WHERE entity_id=$1 AND action_code='marketing.google_leads.set'",[first.hook.hookId]))[0].n,'1');
 pass('a school connects its own Google lead form webhook: key shown once and stored only as SHA-256; replay without key; stale versions, other schools and wrong commands refused');

 // 3. Intake: the right key creates a person and a CRM lead in the chosen stage with source GOOGLE_ADS and ad ids only,
 // an audit row as the intake principal and crm.lead.created; redelivery is REPLAYED; a wrong key or unknown hook stores nothing.
 const hook=first.hook.hookId,key=first.key;
 const l1=lead();let res=await intake(hook,key,l1);assert.equal(res.outcome,'CREATED');
 const created=(await q('SELECT l.*,p.given_name,p.family_name,p.email,p.phone_e164 FROM hon.crm_leads l JOIN hon.people p ON p.id=l.primary_person_id WHERE l.id=$1',[res.lead_id]))[0];
 assert.deepEqual([created.organization_id,created.school_id,created.pipeline_stage_id,created.source_code,created.given_name,created.family_name,created.email,created.phone_e164],
  [a.org,a.school,a.stage,'GOOGLE_ADS','Ada','Lovelace',l1.email,'+15555550101']);
 assert.deepEqual(created.attribution,{source:'GOOGLE_ADS',google:{hookId:hook,leadId:l1.leadId,formId:'40000000000',campaignId:'12345678901',adgroupId:'20000000000',creativeId:'30000000000',gclid:'TeStGcLiD'}});
 assert.equal((await q("SELECT count(*) n FROM hon.outbox_events WHERE aggregate_id=$1 AND event_type='crm.lead.created'",[res.lead_id]))[0].n,'1');
 assert.equal((await q("SELECT actor_principal_id a FROM hon.audit_events WHERE entity_id=$1 AND action_code='crm.lead.create'",[res.lead_id]))[0].a,INTAKE);
 assert.deepEqual(await intake(hook,key,l1),{outcome:'REPLAYED',lead_id:res.lead_id});
 const receipts=async()=>Number((await q('SELECT count(*) n FROM hon.google_lead_receipts WHERE hook_id=$1',[hook]))[0].n);
 const before=await receipts();
 assert.equal((await intake(hook,'wrong-key',lead())).outcome,'NOT_FOUND');
 assert.equal((await intake(K(),key,lead())).outcome,'NOT_FOUND');
 assert.equal(await receipts(),before);
 pass('the right key makes one GOOGLE_ADS lead in the chosen stage with ad ids only, an intake-principal audit row and crm.lead.created; redelivery replays; a wrong key or unknown hook stores nothing');

 // 4. Test data and incomplete answers: Google's test lead is a TEST receipt with no lead; a lead without a name or without any
 // email or phone is INVALID_CONTACT; a 10-digit US phone becomes +1; bad shapes are refused.
 res=await intake(hook,key,lead({isTest:true}));assert.deepEqual(res,{outcome:'TEST',lead_id:null});
 assert.equal((await intake(hook,key,lead({fullName:null,email:'x@example.invalid'}))).outcome,'INVALID_CONTACT');
 assert.equal((await intake(hook,key,lead({email:'not-an-email',phone:'12'}))).outcome,'INVALID_CONTACT');
 res=await intake(hook,key,lead({fullName:null,firstName:'Grace',lastName:'Hopper',email:null,phone:'(555) 555-0102'}));assert.equal(res.outcome,'CREATED');
 assert.deepEqual(Object.values((await q('SELECT p.given_name,p.family_name,p.phone_e164 FROM hon.crm_leads l JOIN hon.people p ON p.id=l.primary_person_id WHERE l.id=$1',[res.lead_id]))[0]),['Grace','Hopper','+15555550102']);
 for(const bad of [{...lead(),extra:1},{...lead(),leadId:'a b'},{...lead(),isTest:'no'},{...lead(),formId:'../x'},{...lead(),email:'x'.repeat(400)}])
  await assert.rejects(intake(hook,key,bad),/GOOGLE_LEADS_INVALID/);
 r=ok(await read(a));assert.equal(r.hook.leads30Days,2);assert.equal(r.hook.skipped30Days,2);assert(r.hook.lastTestAt&&r.hook.lastLeadAt);
 pass('a Google test lead is receipted TEST with no lead; leads without a name or contact are INVALID_CONTACT; first/last names and US phones are read; the counts show on the school read');

 // 5. Switching off and a new key: a turned-off hook stores nothing; a new key stops the old one at once; ended access is
 // SCHOOL_INACTIVE; at most 300 deliveries an hour per hook.
 let v=r.hook.version;
 ok(await save(a,{expectedVersion:v,pipelineStageId:a.stage,status:'DISABLED',newKey:false}));v++;
 const off=await receipts();assert.equal((await intake(hook,key,lead())).outcome,'DISABLED');assert.equal(await receipts(),off);
 const turned=ok(await save(a,{expectedVersion:v,pipelineStageId:a.stage,status:'ACTIVE',newKey:true}));v++;
 assert.notEqual(turned.key,key);assert.equal(turned.hook.hookId,hook);
 assert.equal((await intake(hook,key,lead())).outcome,'NOT_FOUND');
 assert.equal((await intake(hook,turned.key,lead())).outcome,'CREATED');
 await q("UPDATE hon.organization_entitlements SET status='SUSPENDED' WHERE organization_id=$1",[a.org]);
 try{assert.equal((await intake(hook,turned.key,lead())).outcome,'SCHOOL_INACTIVE');}
 finally{await q("UPDATE hon.organization_entitlements SET status='ACTIVE' WHERE organization_id=$1",[a.org]);}
 const sb=ok(await save(b,{expectedVersion:null,pipelineStageId:b.stage,status:'ACTIVE',newKey:true}));
 await q(`INSERT INTO hon.google_lead_receipts(organization_id,school_id,hook_id,google_lead_id,outcome,received_at) SELECT $1,$2,$3,'bulk-'||g,'TEST',clock_timestamp() FROM generate_series(1,300) g`,[b.org,b.school,sb.hook.hookId]);
 assert.equal((await intake(sb.hook.hookId,sb.key,lead())).outcome,'RATE_LIMITED');
 assert.equal((await q('SELECT count(*) n FROM hon.crm_leads WHERE school_id=$1',[b.school]))[0].n,'0');
 pass('a turned-off hook stores nothing; a new key replaces the old one at once; ended access is SCHOOL_INACTIVE; 300 an hour per hook');

 // 6. History never changes.
 await assert.rejects(q('UPDATE hon.google_lead_receipts SET outcome=$2 WHERE hook_id=$1',[hook,'TEST']),/GOOGLE_LEADS_IMMUTABLE/);
 await assert.rejects(q('DELETE FROM hon.google_lead_receipts WHERE hook_id=$1',[hook]),/GOOGLE_LEADS_IMMUTABLE/);
 await assert.rejects(q('DELETE FROM hon.google_lead_hooks WHERE id=$1',[hook]),/GOOGLE_LEADS_IMMUTABLE/);
 await assert.rejects(q('UPDATE hon.google_lead_hooks SET school_id=$2,version=version+1 WHERE id=$1',[hook,b.school]),/GOOGLE_LEADS_IMMUTABLE|violates/);
 await assert.rejects(q('TRUNCATE hon.google_lead_receipts'),/GOOGLE_LEADS_IMMUTABLE/);
 pass('receipts never change; hooks are never deleted and never move school');

 // 7. The canonical 011 exact verification for 0764 passes and refuses drift.
 const verify=await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const section=(begin,end)=>{const x=verify.split(begin)[1]?.split(end)[0];assert(x,begin);return x.replace(/^[^\n]*\n/,'').replaceAll('hon_runtime',runtime.username);};
 const s764=section('-- Google Ads lead forms exact verification (0764)','-- End Google Ads lead forms exact verification.');
 await admin.query(s764);
 for(const [drift,pattern] of [
  [`GRANT EXECUTE ON FUNCTION hon.record_google_lead(uuid,text,jsonb) TO ${runtime.username}`,/Unsafe Google lead form function/],
  [`GRANT SELECT ON hon.google_lead_hooks TO ${runtime.username}`,/Unsafe Google lead form table/],
  ['ALTER TABLE hon.google_lead_receipts NO FORCE ROW LEVEL SECURITY',/Unsafe Google lead form table/],
  ['ALTER TABLE hon.google_lead_receipts DISABLE TRIGGER guarded',/Unsafe Google lead form table/]]){
  await admin.query('BEGIN');try{await admin.query(drift);await assert.rejects(admin.query(s764),pattern);}finally{await admin.query('ROLLBACK');}
  await admin.query(s764);
 }
 pass('the canonical 011 exact verification for 0764 passes and refuses a runtime intake grant, a table grant, unforced RLS and a disabled guard');
 console.log('PASS: Google Ads lead forms (0764), '+groups+' groups');
}finally{
 await q("UPDATE hon.hon_os_signup_program SET status='CLOSED',recorded_at=clock_timestamp() WHERE program_id=1").catch(()=>{});await app?.close();await Promise.allSettled([admin.end(),restricted.end()]);}
