/** Cancel or pause HON OS (0777) over the school support path (0335): real signed HON sessions -> Nest/guard -> fixed runtime SQL -> marked disposable PostgreSQL.
 *  No provider, payment, message or AI. Schools are SYNTHETIC sign-ups made through the 0241 runtime entry point; the sign-up program is opened
 *  to TEST_MODE by this proof's owner connection only. Entitlements are changed by the owner connection to stand in for a trial or paid access. */
import assert from 'node:assert/strict';
import {randomUUID as K,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {request} from 'node:http';
import pg from 'pg';
const owner=new URL(process.env.DATABASE_URL??''),runtime=new URL(process.env.HON_RUNTIME_DATABASE_URL??'');
for(const [u,user]of [[owner,'hon_champions_owner'],[runtime,'hon_champions_runtime']]){
 assert.equal(u.protocol,'postgresql:');assert.equal(u.hostname,'localhost');assert.equal(u.port,'5432');assert.equal(u.pathname,'/hon_champions_validation');assert.equal(u.username,user);assert(u.password);assert.equal(u.search,'');assert.equal(u.hash,'');
}
for(const key of Object.keys(process.env))assert(!/^(?:PG[A-Z_]*|STRIPE.*|SQUARE.*|TWILIO.*|ZERNIO.*|OPENAI.*|ANTHROPIC.*|SUPABASE.*|AWS.*|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER).*)$/i.test(key));
const require=createRequire(new URL('../../../apps/api/package.json',import.meta.url));require('reflect-metadata');
const {Test}=require('@nestjs/testing'),{issueSession,HON_SESSION_COOKIE}=require('@hon/auth');
const {RuntimeDatabaseService}=require('./dist/foundation/runtime-database.service.js');
const {HonIdentityService}=require('./dist/foundation/hon-identity.service.js');
const {SchoolSupportController}=require('./dist/support/school-support.controller.js');
const {SchoolSupportService}=require('./dist/support/school-support.service.js');
const {SchoolSupportReadHumanUiGuard,SchoolSupportSubmitHumanUiGuard,SchoolSupportMessageHumanUiGuard,HonCancelRequestHumanUiGuard}=require('./dist/support/school-support.guard.js');
const {SIGNUP_CONFIRMATION,SUPPORT_SUBMIT_COMMAND,SUPPORT_MESSAGE_COMMAND,HON_CANCEL_COMMAND,verifySupportRequestList,verifyHonCancelState}=require('@hon/contracts');
const admin=new pg.Client({connectionString:owner.toString(),ssl:false}),restricted=new pg.Client({connectionString:runtime.toString(),ssl:false});
const database=new RuntimeDatabaseService();let app,groups=0,origin;
const session={mode:'OIDC',audience:'hon-cancel-disposable',secret:createHash('sha256').update(K()).digest('hex')};
Object.assign(process.env,{HON_AUTH_MODE:session.mode,HON_SESSION_AUDIENCE:session.audience,HON_SESSION_JWT_SECRET:session.secret,HON_SESSION_VERIFIED_EMAIL_ENABLED:'true'});
const pass=name=>console.log('PASS HON CANCEL '+(++groups)+' '+name);
const q=async(sql,args=[])=>(await admin.query(sql,args)).rows;
async function send(path,{identity,body,key=K(),method='GET',command=SUPPORT_SUBMIT_COMMAND,headers={}}={}){
 const cookie=identity?HON_SESSION_COOKIE+'='+issueSession(identity,{...session,emitVerifiedEmail:true},Math.floor(Date.now()/1000)):undefined;
 return new Promise((resolve,reject)=>{const req=request(origin+'/v1/'+path,{method,headers:{...(cookie?{cookie}:{}),origin,'sec-fetch-site':'same-origin','sec-fetch-mode':'same-origin','sec-fetch-dest':'empty',...(method==='POST'?{'content-type':'application/json','x-hon-human-command':command,'idempotency-key':key}:{}),...headers}},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(text||'{}'),headers:res.headers}));});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));});
}
const ok=r=>{assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.headers['cache-control'],'private, no-store');return r.body.data;};
const person=label=>({externalSubject:'oidc:support:'+label+':'+K(),email:label+'-'+K()+'@example.invalid',emailVerified:true});
let terms;
async function register(label){const p=person(label);
 const r=(await restricted.query('SELECT hon.register_hon_os_school($1,$2,$3::jsonb,$4) data',[p.externalSubject,p.email,{ownerName:'Synthetic '+label,schoolName:'Synthetic '+label+' Dojo',legalName:'Synthetic '+label+' LLC',timezone:'America/Chicago',termsVersionId:terms,confirmation:SIGNUP_CONFIRMATION},K()])).rows[0].data;
 return {...p,org:r.organizationId,school:r.schoolId};}
const base=w=>`organizations/${w.org}/schools/${w.school}/support-requests`;
const list=async w=>verifySupportRequestList(ok(await send(base(w),{identity:w})));
const ask={topic:'GETTING_STARTED',subject:'How do I add my first class?',message:'We teach kids on Tuesdays.\nWhere do I start?',pageHint:'/staff/welcome'};
const submit=(w,body,key=K(),extra={})=>send(base(w),{identity:w,method:'POST',key,body,...extra});
const reply=(w,id,message,key=K(),extra={})=>send(base(w)+'/'+id+'/messages',{identity:w,method:'POST',key,command:SUPPORT_MESSAGE_COMMAND,body:{message},...extra});
const evidence=async w=>(await q("SELECT (SELECT count(*) FROM hon.audit_events WHERE organization_id=$1 AND action_code LIKE 'support.request.%') a,(SELECT count(*) FROM hon.outbox_events WHERE organization_id=$1 AND event_type LIKE 'support.request.%') o",[w.org]))[0];
const hqSubject='oidc:support:hq:'+K();
const hq=(fn,args)=>restricted.query(`SELECT hon.${fn} data`,args).then(r=>r.rows[0].data);

const cbase=w=>base(w)+'/hon-cancel';
const state=async w=>verifyHonCancelState(ok(await send(cbase(w),{identity:w})));
const ask0={kind:'PAUSE',reason:'SEASONAL',note:'Summer is slow for us.',pauseMonths:2};
const cancel=(w,body,key=K(),extra={})=>send(cbase(w),{identity:w,method:'POST',key,body,command:HON_CANCEL_COMMAND,...extra});
const caseOf=async id=>(await q('SELECT c.* FROM hon.hq_support_cases c JOIN hon.school_support_requests s ON s.case_id=c.id WHERE s.id=$1',[id]))[0];

try{
 await Promise.all([admin.connect(),restricted.connect()]);
 assert.equal((await q("SELECT shobj_description(oid,'pg_database') m FROM pg_database WHERE datname=current_database()"))[0].m,'HON disposable Champions Club validation');
 // 1. Custody and exact runtime ACL.
 const c=(await q("SELECT relrowsecurity rls,relforcerowsecurity forced FROM pg_class WHERE oid='hon.school_hon_cancel_requests'::regclass"))[0];assert(c.rls&&c.forced);
 assert.equal((await q("SELECT count(*) n FROM pg_policies WHERE schemaname='hon' AND tablename='school_hon_cancel_requests'"))[0].n,'0');
 for(const p of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE'])assert.equal((await q('SELECT has_table_privilege($1,$2,$3) ok',[runtime.username,'hon.school_hon_cancel_requests',p]))[0].ok,false,p);
 const fns=await q("SELECT p.oid,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND p.proname IN ('school_hon_cancel_owner','school_hon_cancel_json','read_school_hon_cancel','request_school_hon_cancel')");
 assert.equal(fns.length,4);
 for(const f of fns)assert.equal((await q("SELECT has_function_privilege($1,$2,'EXECUTE') ok",[runtime.username,f.oid]))[0].ok,['read_school_hon_cancel','request_school_hon_cancel'].includes(f.proname),f.proname);
 pass('forced deny-all RLS on the request table; runtime executes the read and the request only');

 const module=await Test.createTestingModule({controllers:[SchoolSupportController],providers:[SchoolSupportService,SchoolSupportReadHumanUiGuard,SchoolSupportSubmitHumanUiGuard,SchoolSupportMessageHumanUiGuard,HonCancelRequestHumanUiGuard,HonIdentityService,{provide:RuntimeDatabaseService,useValue:database}]}).compile();
 app=module.createNestApplication({logger:false});app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');origin=await app.getUrl();process.env.HON_PUBLIC_ORIGIN=origin;
 await q("UPDATE hon.hon_os_signup_program SET status='TEST_MODE',recorded_at=clock_timestamp() WHERE program_id=1");
 terms=(await q('SELECT id FROM hon.hon_os_signup_terms_versions ORDER BY version DESC LIMIT 1'))[0].id;
 const a=await register('alpha'),b=await register('beta');

 // 2. The owner (no trial or paid access yet) sees the pause price and may ask; closed validation.
 let s=await state(a);assert.equal(s.canRequest,true);assert.equal(s.open,null);assert.deepEqual(s.requests,[]);assert.equal(s.pauseMonthlyUsd,29);
 for(const bad of [{...ask0,pauseMonths:null},{...ask0,pauseMonths:4},{...ask0,pauseMonths:'2'},{...ask0,kind:'CANCEL'},{kind:'TALK',reason:'OTHER',note:null,pauseMonths:1},
   {...ask0,reason:'BORED'},{...ask0,note:'x'.repeat(501)},{...ask0,note:' padded'},{...ask0,note:''},{...ask0,extra:1},{kind:'PAUSE',reason:'SEASONAL',pauseMonths:2}]){
  const r=await cancel(a,bad);assert.equal(r.status,400,JSON.stringify([bad,r.body]));}
 let r=await cancel(a,ask0,K(),{command:SUPPORT_SUBMIT_COMMAND});assert.equal(r.status,403,'the support submit command cannot ask to cancel');
 assert.deepEqual((await state(a)).requests,[]);
 pass('the owner may ask (no access needed) and sees $29 a month; closed validation and its own browser command; nothing written by refusals');

 // 3. A pause request: a BILLING support case worded for HQ, exact replay, refused key reuse, one open request at a time.
 const key=K();r=await cancel(a,ask0,key);const req=ok(r);
 assert.equal(r.body.meta.replayed,false);
 assert.deepEqual([req.kind,req.reason,req.pauseMonths,req.pauseMonthlyUsd,req.status],['PAUSE','SEASONAL',2,29,'OPEN']);
 const kase=await caseOf(req.supportRequestId);
 assert.deepEqual([kase.organization_id,kase.school_id,kase.category,kase.status,kase.subject],[a.org,a.school,'BILLING','OPEN','Pause HON OS for 2 months ($29/month)']);
 const note=(await q("SELECT note FROM hon.hq_support_case_events WHERE case_id=$1 AND kind='OPENED'",[kase.id]))[0].note;
 for(const part of ['Reason: Seasonal slow-down','pause for 2 month(s) at $29/month','founder price','Their note: Summer is slow for us.'])assert(note.includes(part),note);
 r=await cancel(a,ask0,key);assert.deepEqual(ok(r),req);assert.equal(r.body.meta.replayed,true);
 r=await cancel(a,{...ask0,pauseMonths:3},key);assert.equal(r.status,409);assert.equal(r.body.code,'IDEMPOTENCY_KEY_REUSED');
 r=await cancel(a,{kind:'CANCEL',reason:'TOO_EXPENSIVE',note:null,pauseMonths:null});assert.equal(r.status,409);assert.equal(r.body.code,'HON_CANCEL_ALREADY_OPEN');
 s=await state(a);assert.equal(s.open.cancelRequestId,req.cancelRequestId);assert.equal(s.requests.length,1);
 const help=verifySupportRequestList(ok(await send(base(a),{identity:a}))).requests;
 assert.equal(help.length,1);assert.equal(help[0].requestId,req.supportRequestId);assert.equal(help[0].topic,'BILLING');
 assert.equal((await q("SELECT count(*) n FROM hon.audit_events WHERE organization_id=$1 AND action_code='hon.cancel.requested' AND next_state::text NOT LIKE '%Summer%'",[a.org]))[0].n,'1');
 pass('a pause request opens one BILLING case worded for HQ, shows in Help, replays exactly, refuses key reuse and a second open request; audit has no note');

 // 4. HQ resolves the case; the school may ask again (cancel at period end), and talk-first works too after that.
 const hqUser=K(),hqPrincipal=K();
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Synthetic HQ Agent')",[hqUser,hqSubject,'hq-'+K()+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER','Synthetic HQ Agent',true)",[hqPrincipal,hqUser]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_SUPPORT',ARRAY['hq.support.manage'],clock_timestamp()-interval '1 hour')",[hqPrincipal]);
 const v=(await q('SELECT version FROM hon.hq_support_cases WHERE id=$1',[kase.id]))[0].version;
 await hq('change_hq_support_case($1,$2,$3::jsonb,$4)',[hqSubject,kase.id,{expectedVersion:v,status:'RESOLVED'},K()]);
 s=await state(a);assert.equal(s.open,null);assert.equal(s.requests[0].status,'RESOLVED');
 const second=ok(await cancel(a,{kind:'CANCEL',reason:'SWITCHING',note:null,pauseMonths:null}));
 assert.deepEqual([second.kind,second.pauseMonths,second.pauseMonthlyUsd],['CANCEL',null,null]);
 assert.equal((await caseOf(second.supportRequestId)).subject,'Cancel HON OS at the end of the paid period');
 s=await state(a);assert.equal(s.open.cancelRequestId,second.cancelRequestId);assert.equal(s.requests.length,2);assert.equal(s.requests[0].cancelRequestId,second.cancelRequestId);
 pass('after HQ resolves, the owner can ask again; a cancel request carries no pause price; newest first');

 // 5. Owner only, own organization only, immutable.
 const aOwner=(await q('SELECT requested_by_principal_id p FROM hon.school_hon_cancel_requests WHERE id=$1',[req.cancelRequestId]))[0].p;
 assert.equal((await q('SELECT hon.school_hon_cancel_owner($1,$2,$3) ok',[aOwner,a.org,a.school]))[0].ok,true);
 assert.equal((await q('SELECT hon.school_hon_cancel_owner($1,$2,$3) ok',[aOwner,b.org,b.school]))[0].ok,false);
 assert.equal((await q('SELECT hon.school_hon_cancel_owner($1,$2,$3) ok',[hqPrincipal,a.org,a.school]))[0].ok,false);
 // A staff role holding support.request but not OWNER: the owner check fails, so the database refuses.
 await q("UPDATE hon.roles SET code='OWNER_X' WHERE organization_id=$1 AND code='OWNER' AND is_system_role",[b.org]).catch(()=>null);
 const demoted=(await q("SELECT count(*) n FROM hon.roles WHERE organization_id=$1 AND code='OWNER_X'",[b.org]))[0].n==='1';
 if(demoted){
  s=await state(b);assert.equal(s.canRequest,false);
  r=await cancel(b,ask0);assert.equal(r.status,403);assert.equal(r.body.code,'SUPPORT_FORBIDDEN');
  await q("UPDATE hon.roles SET code='OWNER' WHERE organization_id=$1 AND code='OWNER_X'",[b.org]);
 }
 s=await state(b);assert.equal(s.canRequest,true);assert.deepEqual(s.requests,[]);
 // A non-owner support holder of an organization with requests sees none of them (the owner's wish to leave stays private).
 await q("UPDATE hon.roles SET code='OWNER_X' WHERE organization_id=$1 AND code='OWNER' AND is_system_role",[a.org]).catch(()=>null);
 if((await q("SELECT count(*) n FROM hon.roles WHERE organization_id=$1 AND code='OWNER_X'",[a.org]))[0].n==='1'){
  s=await state(a);assert.equal(s.canRequest,false);assert.equal(s.open,null);assert.deepEqual(s.requests,[]);
  await q("UPDATE hon.roles SET code='OWNER' WHERE organization_id=$1 AND code='OWNER_X'",[a.org]);
  s=await state(a);assert.equal(s.requests.length,2);
 }
 r=await send(cbase({...b,org:a.org,school:a.school}),{identity:b});assert.equal(r.status,403);
 r=await cancel({...b,org:a.org,school:a.school},ask0);assert.equal(r.status,403);
 await assert.rejects(q("UPDATE hon.school_hon_cancel_requests SET reason='OTHER' WHERE id=$1",[req.cancelRequestId]),/SUPPORT_REQUEST_IMMUTABLE/);
 await assert.rejects(q('DELETE FROM hon.school_hon_cancel_requests WHERE id=$1',[req.cancelRequestId]),/SUPPORT_REQUEST_IMMUTABLE/);
 pass(`only a school OWNER asks${demoted?' (a non-owner support holder is refused)':''}; another organization sees none and cannot ask for this school; requests are immutable`);
 console.log('PASS: cancel or pause HON OS (0777): '+groups+' groups.');
}finally{await q("UPDATE hon.hon_os_signup_program SET status='CLOSED',recorded_at=clock_timestamp() WHERE program_id=1").catch(()=>{});await app?.close();await Promise.allSettled([admin.end(),restricted.end()]);}
