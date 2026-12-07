// Belt test page (0757) integrity proof, TEST MODE, disposable Champions Club database only.
// Owner request (David, 2026-12-06): one belt test page like his Manus CRM (test picker, totals, roster with Testing / Won't test,
// paid, next belt and size, promote). Nothing here sends, charges, or calls an outside service.
import { CHAMPIONS_OWNER_ROLE, CHAMPIONS_RUNTIME_ROLE, championsProofTargets, verifyChampionsProofConnection } from './champions-proof-target.mjs';
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID as K, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
await import('./test-champions-proof-target.mjs');
const targets=championsProofTargets(process.env);
if(Object.keys(process.env).some(key=>/^(?:OPENAI|ANTHROPIC|OPENROUTER|DIRECT_LLM_API|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS|HEYGEN|HIGGSFIELD|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER))(?:_|$)/i.test(key)))throw new Error('Provider credentials must not be present in the belt test proof environment.');
const admin=new pg.Client(targets.owner),rt=new pg.Client(targets.runtime);
const q=async(sql,args=[])=>(await admin.query(sql,args)).rows;
const call=async(sql,args)=>(await rt.query(sql,args)).rows[0].r;
const deny=(p,code,msg)=>assert.rejects(p,e=>{assert.equal(e.code,code,e.stack);if(msg)assert.match(e.message,msg);return true;});
const hex=()=>randomBytes(32).toString('hex');
let groups=0;const pass=n=>console.log(`PASS BELT TEST WORKSPACE ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`btw-hq-${tag}`,user:K(),principal:K()};
const owner={subject:`oidc:btw:owner:${K()}`,email:`btw-owner-${tag}@example.invalid`};
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'BTW synthetic','BTW synthetic','BTW main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`btw-${tag}-${++n}`,K(),K()]))[0];
const invite=async(school,who)=>{const tokenHash=hex();const x=await call("SELECT hon.manage_school_owner_invitation($1,'INVITE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({schoolId:school,email:who.email,tokenHash,ttlHours:24}),K()]);return {...x,tokenHash};};
const accept=(inv,who)=>call('SELECT hon.accept_school_owner_invitation($1,$2,$3::jsonb,$4) r',[who.subject,who.email,JSON.stringify({invitationId:inv.invitationId,tokenHash:inv.tokenHash,confirmation:'ACCEPT_SCHOOL_OWNER_INVITATION'}),K()]);
const principalOf=async who=>(await q('SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject=$1',[who.subject]))[0].id;

const as=async(who,org,school,work,extra={})=>{
  const req=K();await rt.query('BEGIN');
  try{
    await rt.query(`SELECT set_config('app.hon_organization_id',$1,true),set_config('app.hon_school_id',$2,true),set_config('app.hon_principal_id',$3,true),
      set_config('app.hon_principal_type','HUMAN_USER',true),set_config('app.hon_request_id',$4,true),set_config('app.hon_source',$6,true),
      set_config('app.hon_external_subject',$5,true),set_config('app.hon_action_request_id',$7,true),set_config('app.hon_delegated_by_principal_id','',true)`,
      [org,school,who.principal,req,who.subject,extra.source??'HUMAN_UI',extra.action??'']);
    const out=await work(req);await rt.query('COMMIT');return out;
  }catch(e){await rt.query('ROLLBACK');throw e;}
};
const read=(who,org,school,test=null,extra)=>as(who,org,school,()=>call('SELECT hon.read_belt_tests($1,$2) r',[who.subject,test]),extra);
const cmd=(who,org,school,input,key=K(),extra)=>as(who,org,school,()=>call('SELECT hon.manage_belt_test($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,K(),K()]),extra);

// A synthetic staff member with one custom role at a school.
const staffer=async(org,school,name,grantedBy,perms)=>{
  const u=K(),p=K(),subject=`oidc:btw:${name}:${K()}`;
  await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)",[u,subject,`btw-${name}-${tag}@example.invalid`,name]);
  await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER',$3)",[p,u,name]);
  const r=(await q("INSERT INTO hon.roles(organization_id,management_school_id,code,name) VALUES($1,$2,$3,$4) RETURNING id",[org,school,'BTW_'+name.toUpperCase()+'_'+tag,name]))[0].id;
  for(const perm of perms)await q("INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3)",[r,org,perm]);
  await q("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id) VALUES($1,$2,$3,$4,$5)",[org,school,p,r,grantedBy]);
  return {principal:p,subject};
};
// A belt system with belts and active students.
const beltSystem=async(org,school,name,belts)=>{
  const c=K();await q("INSERT INTO hon.curricula(id,organization_id,school_id,name,model_code) VALUES($1,$2,$3,$4,'LINEAR')",[c,org,school,name]);
  const ranks=[];for(const [i,b] of belts.entries()){const r=K();ranks.push(r);await q("INSERT INTO hon.curriculum_ranks(id,organization_id,school_id,curriculum_id,name,progression_order) VALUES($1,$2,$3,$4,$5,$6)",[r,org,school,c,b,i+1]);}
  return {curriculum:c,ranks};
};
const student=async(org,school,curriculum,given,family,rank,status='ACTIVE')=>{
  const person=K(),enrollment=K();
  await q("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,$4,$5)",[person,org,school,given,family]);
  await q("INSERT INTO hon.student_profiles(id,organization_id,school_id,person_id,status) VALUES($1,$2,$3,$1,$4)",[person,org,school,status]);
  await q("INSERT INTO hon.student_curriculum_enrollments(id,organization_id,school_id,student_profile_id,curriculum_id,current_rank_id) VALUES($1,$2,$3,$4,$5,$6)",[enrollment,org,school,person,curriculum,rank]);
  return enrollment;
};
const row=(test,enrollment)=>test.students.find(s=>s.enrollmentId===enrollment);
const counts=async()=>(await q(`SELECT (SELECT count(*)::int FROM hon.testing_candidates) k,(SELECT count(*)::int FROM hon.promotion_decisions) d,
  (SELECT count(*)::int FROM hon.audit_events WHERE action_code LIKE 'testing.%') a,(SELECT count(*)::int FROM hon.outbox_events WHERE event_type LIKE 'testing.%') o`))[0];

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const f of ['read_belt_tests(text,uuid)','manage_belt_test(text,jsonb,uuid,uuid,uuid)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 for(const f of ['belt_test_actor(text,text)','belt_test_next_rank(uuid,uuid)','belt_test_summary(uuid)','belt_test_roster(uuid)','belt_test_fields(jsonb)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,false,f);
 for(const t of ['belt_test_details','belt_test_dates','belt_test_entries','belt_test_requests'])
  assert.equal((await q("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+t]))[0].ok,false,t);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const section=canonical.slice(canonical.indexOf('-- Belt test workspace exact verification (0757)'),canonical.indexOf('-- End belt test workspace exact verification.'));
 assert(section.includes('manage_belt_test'));await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('two runtime entry points; helpers and the four new tables private; the canonical 011 section passes');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'BTW synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','BTW synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision(),org=A.organizationId,school=A.schoolId;
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[org]);
 await accept(await invite(school,owner),owner);owner.principal=await principalOf(owner);
 const desk=await staffer(org,school,'desk',owner.principal,['school.view','testing.manage']);
 const viewer=await staffer(org,school,'viewer',owner.principal,['school.view']);
 const B=await provision(),other=await staffer(B.organizationId,B.schoolId,'other',owner.principal,['school.view','testing.manage','testing.promotion.decide']);
 const tkd=await beltSystem(org,school,'Taekwondo',['White','Yellow','Green','Black']);
 const [white,yellow,green,black]=tkd.ranks;
 const ana=await student(org,school,tkd.curriculum,'Ana','Lee',white), ben=await student(org,school,tkd.curriculum,'Ben','Park',green);
 const cy=await student(org,school,tkd.curriculum,'Cy','Kim',null), top=await student(org,school,tkd.curriculum,'Dee','Moon',black);
 const gone=await student(org,school,tkd.curriculum,'Eve','Gone',white,'ARCHIVED');
 const bTkd=await beltSystem(B.organizationId,B.schoolId,'Other school',['White','Yellow']);
 await student(B.organizationId,B.schoolId,bTkd.curriculum,'Zed','Other',bTkd.ranks[0]);

 // ---------- who may read and write ----------
 const empty=await read(owner,org,school);
 assert.deepEqual(empty.tests,[]);assert.equal(empty.test,null);assert.equal(empty.canPromote,true);
 assert.deepEqual(empty.curricula.map(c=>c.name),['Taekwondo'],'only this school\'s belt systems');
 assert.equal((await read(desk,org,school)).canPromote,false);
 await deny(read(viewer,org,school),'42501',/BELT_TEST_FORBIDDEN/);
 await deny(read(owner,org,school,null,{source:'AI_AGENT'}),'42501',/BELT_TEST_FORBIDDEN/);
 await deny(read(owner,org,school,null,{action:K()}),'42501',/BELT_TEST_FORBIDDEN/);
 await deny(as(owner,org,school,()=>call('SELECT hon.read_belt_tests($1,NULL) r',['someone-else'])),'42501');
 await deny(read(other,org,school),'42501',/BELT_TEST_FORBIDDEN/,'a person from another school is refused here');
 pass('testing.manage at the exact session school, HUMAN_UI only, no AI action; promote shown only with testing.promotion.decide');

 // ---------- create and edit a test ----------
 const input={operation:'CREATE_TEST',curriculumId:tkd.curriculum,name:'Dec 2026',kind:'REGULAR',feeCents:5000,paymentItem:'Color / Stripe Test',location:'Main Dojo',
   dates:['2026-12-20T17:00:00-08:00','2026-12-19T10:00:00Z']};
 const key=K();
 const made=await cmd(owner,org,school,input,key);assert.equal(made.replayed,false);
 const again=await cmd(owner,org,school,input,key);assert.equal(again.replayed,true);assert.equal(again.testId,made.testId);
 await deny(cmd(owner,org,school,{...input,name:'Other'},key),'23505',/BELT_TEST_KEY_REUSED/);
 await deny(cmd(viewer,org,school,input),'42501');
 await deny(cmd(owner,org,school,{...input,curriculumId:bTkd.curriculum}),'P0002',/BELT_TEST_CURRICULUM_NOT_FOUND/);
 for(const bad of [{...input,kind:'GOLD'},{...input,feeCents:-1},{...input,feeCents:1.5},{...input,dates:[]},{...input,dates:['2026-12-19T10:00:00Z','2026-12-19T10:00:00Z']},
   {...input,dates:['tomorrow']},{...input,name:' '},{...input,extra:1},{...input,location:'x'.repeat(121)}])
  await deny(cmd(owner,org,school,bad),'22023',/BELT_TEST_INVALID/);
 const T=made.testId;
 let page=await read(owner,org,school,T);
 assert.equal(page.tests.length,1);
 assert.deepEqual({kind:page.test.kind,fee:page.test.feeCents,item:page.test.paymentItem,loc:page.test.location,dates:page.test.dates,starts:page.test.startsAt,rev:page.test.revision},
   {kind:'REGULAR',fee:5000,item:'Color / Stripe Test',loc:'Main Dojo',dates:['2026-12-19T10:00:00Z','2026-12-21T01:00:00Z'],starts:'2026-12-19T10:00:00Z',rev:1});
 assert.deepEqual(page.test.ranks.map(r=>r.name),['White','Yellow','Green','Black']);
 assert.deepEqual(page.test.students.map(s=>s.givenName),['Cy','Ana','Dee','Ben'],'active students only, by family name');
 assert.equal(row(page.test,ana).nextRankId,yellow);assert.equal(row(page.test,cy).nextRankId,white,'no belt yet: the first belt');
 assert.equal(row(page.test,top).nextRankId,null,'top belt: no next belt');assert.equal(row(page.test,ana).testing,false);
 assert.deepEqual(page.test.summary,{eligible:4,registered:0,paid:0,unpaidCents:0});
 assert.equal(JSON.stringify(page).includes('Zed'),false,'nothing from the other school');
 await deny(read(owner,org,school,K()),'P0002',/BELT_TEST_NOT_FOUND/);
 await deny(cmd(owner,org,school,{...input,operation:'UPDATE_TEST',testId:T,expectedRevision:1}),'22023',/BELT_TEST_INVALID/,'the belt system of a test cannot change');
 const upd={operation:'UPDATE_TEST',testId:T,expectedRevision:1,name:'Dec 2026 test',kind:'BLACK_BELT',feeCents:55000,paymentItem:null,location:null,dates:['2026-12-19T10:00:00Z']};
 await deny(cmd(owner,org,school,{...upd,expectedRevision:0}),'40001',/BELT_TEST_VERSION_CONFLICT/);
 await cmd(owner,org,school,upd);
 assert.equal((await q("SELECT count(*)::int c FROM hon.outbox_events WHERE event_type='testing.event.updated' AND aggregate_id=$1",[T]))[0].c,1,'an edit writes an outbox event');
 page=await read(owner,org,school,T);
 assert.deepEqual([page.test.name,page.test.kind,page.test.feeCents,page.test.paymentItem,page.test.location,page.test.revision,page.test.dates],
   ['Dec 2026 test','BLACK_BELT',55000,null,null,2,['2026-12-19T10:00:00Z']]);
 // A test made on the old pages has no details yet: regular, no fee, revision 0; editing it creates them.
 const old=K();await q("INSERT INTO hon.testing_events(id,organization_id,school_id,curriculum_id,name,starts_at,status) VALUES($1,$2,$3,$4,'Old page test','2026-11-06T18:00:00Z','OPEN')",[old,org,school,tkd.curriculum]);
 const oldPage=await read(desk,org,school,old);
 assert.deepEqual([oldPage.test.kind,oldPage.test.feeCents,oldPage.test.revision,oldPage.test.dates],['REGULAR',0,0,['2026-11-06T18:00:00Z']]);
 assert.deepEqual(oldPage.tests.map(t=>t.name),['Dec 2026 test','Old page test'],'newest first');
 await cmd(desk,org,school,{...upd,testId:old,expectedRevision:0,name:'Old page test',kind:'REGULAR',feeCents:2000,dates:['2026-11-06T18:00:00Z']});
 assert.equal((await read(desk,org,school,old)).test.revision,1);
 await q("UPDATE hon.testing_events SET status='COMPLETED' WHERE id=$1",[old]);
 await deny(cmd(desk,org,school,{...upd,testId:old,expectedRevision:1,name:'Old page test',kind:'REGULAR',feeCents:2000,dates:['2026-11-06T18:00:00Z']}),'22023',/BELT_TEST_CLOSED/,'a closed test cannot be edited');
 pass('create (OPEN testing event + details + dates), idempotent replay, key reuse refused, strict fields, edit with revision, old tests editable');

 // ---------- roster ----------
 const before=await counts();
 await cmd(desk,org,school,{operation:'SET_TESTING',testId:T,enrollmentId:ana,testing:true,nextRankId:null});
 page=await read(desk,org,school,T);
 let a=row(page.test,ana);assert.deepEqual([a.testing,a.result,a.nextRankId,a.paid],[true,'PENDING',yellow,false]);
 assert.deepEqual(page.test.summary,{eligible:4,registered:1,paid:0,unpaidCents:55000});
 const again2=await cmd(desk,org,school,{operation:'SET_TESTING',testId:T,enrollmentId:ana,testing:true,nextRankId:null});
 assert.equal(again2.changed,false,'already testing: nothing changes');
 await deny(cmd(desk,org,school,{operation:'SET_TESTING',testId:T,enrollmentId:top,testing:true,nextRankId:null}),'22023',/BELT_TEST_NEXT_RANK_REQUIRED/);
 await deny(cmd(desk,org,school,{operation:'SET_TESTING',testId:T,enrollmentId:ana,testing:true,nextRankId:bTkd.ranks[1]}),'P0002',/BELT_TEST_RANK_NOT_FOUND/);
 await deny(cmd(desk,org,school,{operation:'SET_TESTING',testId:T,enrollmentId:gone,testing:true,nextRankId:null}),'P0002',/BELT_TEST_STUDENT_NOT_FOUND/);
 await deny(cmd(desk,org,school,{operation:'SET_PAID',testId:T,enrollmentId:ben,paid:true}),'22023',/BELT_TEST_NOT_TESTING/);
 await cmd(desk,org,school,{operation:'SET_PAID',testId:T,enrollmentId:ana,paid:true});
 await cmd(desk,org,school,{operation:'SET_ENTRY',testId:T,enrollmentId:ana,testDate:'2026-12-19T10:00:00Z',nextRankId:green,beltSize:' 3 '});
 await deny(cmd(desk,org,school,{operation:'SET_ENTRY',testId:T,enrollmentId:ana,testDate:'2026-12-25T10:00:00Z',nextRankId:null,beltSize:null}),'22023',/BELT_TEST_DATE_NOT_FOUND/);
 page=await read(desk,org,school,T);a=row(page.test,ana);
 assert.deepEqual([a.paid,a.testDate,a.nextRankId,a.beltSize],[true,'2026-12-19T10:00:00Z',green,'3']);
 assert.deepEqual(page.test.summary,{eligible:4,registered:1,paid:1,unpaidCents:0});
 // Won't test, then back.
 await cmd(desk,org,school,{operation:'SET_TESTING',testId:T,enrollmentId:ana,testing:false,nextRankId:null});
 page=await read(desk,org,school,T);a=row(page.test,ana);
 assert.deepEqual([a.testing,a.result],[false,'WITHDRAWN']);assert.deepEqual(page.test.summary,{eligible:4,registered:0,paid:0,unpaidCents:0});
 await cmd(desk,org,school,{operation:'SET_TESTING',testId:T,enrollmentId:ana,testing:true,nextRankId:null});
 a=row((await read(desk,org,school,T)).test,ana);assert.deepEqual([a.testing,a.result,a.nextRankId,a.paid],[true,'PENDING',green,true],'back to testing keeps the chosen belt and paid mark');
 // Add all active students: Ben and Cy (Dee is at the top belt, Eve is inactive, Ana is already on it).
 const all=await cmd(desk,org,school,{operation:'ADD_ALL',testId:T});assert.equal(all.added,2);
 assert.equal((await cmd(desk,org,school,{operation:'ADD_ALL',testId:T})).added,0);
 page=await read(desk,org,school,T);
 assert.deepEqual(page.test.summary,{eligible:4,registered:3,paid:1,unpaidCents:110000});
 assert.equal(row(page.test,ben).nextRankId,black);assert.equal(row(page.test,top).testing,false);
 const after=await counts();assert.equal(after.k-before.k,3);assert.equal(after.d,before.d,'no promotion yet');
 pass('Testing / Won\'t test (WITHDRAWN and back), paid, date, next belt and size, add all active students, totals and unpaid fees');

 // ---------- promote ----------
 await deny(cmd(desk,org,school,{operation:'PROMOTE',testId:T,enrollmentId:ana}),'42501',/BELT_TEST_FORBIDDEN/,'promote needs testing.promotion.decide');
 await deny(cmd(owner,org,school,{operation:'PROMOTE',testId:T,enrollmentId:top}),'22023',/BELT_TEST_NOT_TESTING/);
 const pk=K();const pr=await cmd(owner,org,school,{operation:'PROMOTE',testId:T,enrollmentId:ana},pk);
 assert.equal((await cmd(owner,org,school,{operation:'PROMOTE',testId:T,enrollmentId:ana},pk)).replayed,true);
 const dec=(await q('SELECT d.status::text s,d.prior_rank_id p,d.target_rank_id t,d.instructor_principal_id i,k.result::text r,e.current_rank_id c FROM hon.promotion_decisions d JOIN hon.testing_candidates k ON k.id=d.testing_candidate_id JOIN hon.student_curriculum_enrollments e ON e.id=d.student_curriculum_enrollment_id WHERE d.id=$1',[pr.promotionDecisionId]))[0];
 assert.deepEqual(dec,{s:'PROMOTED',p:white,t:green,i:owner.principal,r:'PASSED',c:green});
 assert.equal((await q("SELECT count(*)::int c FROM hon.outbox_events WHERE event_type='testing.promotion.decided' AND aggregate_id=$1",[pr.promotionDecisionId]))[0].c,1);
 assert.equal((await q("SELECT count(*)::int c FROM hon.audit_events WHERE action_code='testing.promotion.decide' AND entity_id=$1 AND actor_principal_id=$2",[pr.promotionDecisionId,owner.principal]))[0].c,1);
 page=await read(owner,org,school,T);a=row(page.test,ana);
 assert.deepEqual([a.decision,a.currentRankName,a.result],['PROMOTED','Green','PASSED']);
 await deny(cmd(owner,org,school,{operation:'PROMOTE',testId:T,enrollmentId:ana}),'22023',/BELT_TEST_ALREADY_DECIDED/);
 await deny(cmd(desk,org,school,{operation:'SET_TESTING',testId:T,enrollmentId:ana,testing:false,nextRankId:null}),'22023',/BELT_TEST_ALREADY_GRADED/);
 await deny(cmd(desk,org,school,{operation:'SET_ENTRY',testId:T,enrollmentId:ana,testDate:null,nextRankId:black,beltSize:null}),'22023',/BELT_TEST_ALREADY_GRADED/);
 await cmd(desk,org,school,{operation:'SET_ENTRY',testId:T,enrollmentId:ana,testDate:null,nextRankId:green,beltSize:'4'});
 // The certificate list (0741) sees the promotion: PASSED with a PROMOTED decision for the same belt.
 assert.equal((await q("SELECT count(*)::int c FROM hon.testing_candidates k JOIN hon.promotion_decisions d ON d.testing_candidate_id=k.id AND d.status='PROMOTED' AND d.target_rank_id=k.target_rank_id WHERE k.testing_event_id=$1 AND k.result='PASSED'",[T]))[0].c,1);
 // A graded candidate on the old pages is also locked here.
 await q("UPDATE hon.testing_candidates SET result='NOT_PASSED' WHERE testing_event_id=$1 AND student_curriculum_enrollment_id=$2",[T,ben]);
 await deny(cmd(owner,org,school,{operation:'PROMOTE',testId:T,enrollmentId:ben}),'22023',/BELT_TEST_NOT_TESTING/);
 await deny(cmd(desk,org,school,{operation:'SET_TESTING',testId:T,enrollmentId:ben,testing:false,nextRankId:null}),'22023',/BELT_TEST_ALREADY_GRADED/);
 // Never down: a target at or below the student's belt is refused; a cancelled test promotes nobody.
 const benK=(await q("UPDATE hon.testing_candidates SET result='PENDING',target_rank_id=$3 WHERE testing_event_id=$1 AND student_curriculum_enrollment_id=$2 RETURNING id",[T,ben,white]))[0].id;
 await deny(cmd(owner,org,school,{operation:'PROMOTE',testId:T,enrollmentId:ben}),'22023',/BELT_TEST_NEXT_RANK_REQUIRED/,'never moves a student down (Green to White)');
 await q('UPDATE hon.testing_candidates SET target_rank_id=$2 WHERE id=$1',[benK,black]);
 await q("UPDATE hon.testing_events SET status='CANCELLED' WHERE id=$1",[T]);
 await deny(cmd(owner,org,school,{operation:'PROMOTE',testId:T,enrollmentId:ben}),'22023',/BELT_TEST_CLOSED/,'a cancelled test promotes nobody');
 await q("UPDATE hon.testing_events SET status='OPEN' WHERE id=$1",[T]);
 await q("UPDATE hon.testing_candidates SET result='NOT_PASSED' WHERE id=$1",[benK]);
 pass('promote = PASSED + one PROMOTED decision by the person + belt moved + audit and outbox; replay safe; decided and graded students locked');

 // ---------- isolation ----------
 await deny(cmd(other,B.organizationId,B.schoolId,{operation:'ADD_ALL',testId:T}),'P0002',/BELT_TEST_NOT_FOUND/);
 await deny(read(other,B.organizationId,B.schoolId,T),'P0002',/BELT_TEST_NOT_FOUND/);
 await deny(cmd(owner,org,school,{operation:'SET_TESTING',testId:T,enrollmentId:K(),testing:true,nextRankId:null}),'P0002',/BELT_TEST_STUDENT_NOT_FOUND/);
 assert.deepEqual((await read(other,B.organizationId,B.schoolId)).tests,[]);
 pass('another school sees none of these tests or students');
}finally{await Promise.all([admin.end(),rt.end()]);}
console.log(`PASS: belt test workspace (0757), ${groups} groups`);
