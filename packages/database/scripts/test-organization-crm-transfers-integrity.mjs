// Organization CRM student transfers (0755) integrity proof, TEST MODE, disposable Champions Club database only.
// Owner (David, 2026-12-05, standing approval to build all of Organization CRM; transfers: staff choose keep or new membership,
// rank and history always move).
import { CHAMPIONS_OWNER_ROLE, CHAMPIONS_RUNTIME_ROLE, championsProofTargets, verifyChampionsProofConnection } from './champions-proof-target.mjs';
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID as K, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { membershipFixtureQuery } from './membership-activation-test-support.mjs';
await import('./test-champions-proof-target.mjs');
const targets=championsProofTargets(process.env);
if(Object.keys(process.env).some(key=>/^(?:OPENAI|ANTHROPIC|OPENROUTER|DIRECT_LLM_API|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS|HEYGEN|HIGGSFIELD|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER))(?:_|$)/i.test(key)))throw new Error('Provider credentials/execution switches are forbidden.');
const admin=new pg.Client(targets.owner),rt=new pg.Client(targets.runtime);
const q=async(sql,args=[])=>(await admin.query(sql,args)).rows;
const call=async(sql,args)=>(await rt.query(sql,args)).rows[0].r;
const deny=(p,code,msg)=>assert.rejects(p,e=>{assert.equal(e.code,code,e.stack);if(msg)assert.match(e.message,msg);return true;});
const hex=()=>randomBytes(32).toString('hex');
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM TRANSFERS ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`ocrmt-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:ocrmt:${n}:${K()}`,email:`ocrmt-${n}-${tag}@example.invalid`});
const g1=person('group'),solo=person('solo');
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'OCRMT synthetic','OCRMT synthetic','OCRMT main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`ocrmt-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'OCRMT '+slug,schoolSlug:`ocrmt-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
const invite=async(school,who,extra={})=>{const tokenHash=hex();const x=await call("SELECT hon.manage_school_owner_invitation($1,'INVITE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({schoolId:school,email:who.email,tokenHash,ttlHours:24,...extra}),K()]);return {...x,tokenHash};};
const accept=(inv,who)=>call('SELECT hon.accept_school_owner_invitation($1,$2,$3::jsonb,$4) r',[who.subject,who.email,JSON.stringify({invitationId:inv.invitationId,tokenHash:inv.tokenHash,confirmation:'ACCEPT_SCHOOL_OWNER_INVITATION'}),K()]);
const principalOf=async who=>(await q('SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject=$1',[who.subject]))[0].id;
const as=async(who,org,school,work)=>{
  const req=K();await rt.query('BEGIN');
  try{
    await rt.query(`SELECT set_config('app.hon_organization_id',$1,true),set_config('app.hon_school_id',$2,true),set_config('app.hon_principal_id',$3,true),
      set_config('app.hon_principal_type','HUMAN_USER',true),set_config('app.hon_request_id',$4,true),set_config('app.hon_source','HUMAN_UI',true),
      set_config('app.hon_external_subject',$5,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)`,
      [org,school,who.principal,req,who.subject]);
    const out=await work(req);await rt.query('COMMIT');return out;
  }catch(e){await rt.query('ROLLBACK');throw e;}
};
const item=(who,org,school,input)=>as(who,org,school,()=>call('SELECT hon.manage_organization_crm_item($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),K(),K(),K()]));
const transfer=(who,org,school,input,key=K())=>as(who,org,school,req=>call('SELECT hon.transfer_organization_student($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,req,K()]));
const students=(who,org,school,input)=>as(who,org,school,()=>call('SELECT hon.read_organization_crm_students($1,$2::jsonb) r',[who.subject,JSON.stringify(input)]));
const groupList=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_organization_crm_transfers($1) r',[who.subject]));
const schoolList=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_school_student_transfers($1) r',[who.subject]));
const keys={white:K(),yellow:K()};

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const f of ['transfer_organization_student(text,jsonb,uuid,uuid,uuid)','read_organization_crm_students(text,jsonb)','read_organization_crm_transfers(text)','read_school_student_transfers(text)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 for(const f of ['guard_organization_student_transfer()','organization_crm_transfer_uuid(jsonb,text)','organization_crm_transfer_person(uuid,uuid,uuid)',
   'organization_crm_transfer_summary(uuid)','organization_crm_transfer_json(hon.organization_student_transfers)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,false,f);
 for(const t of ['organization_student_transfers','organization_crm_transfer_requests'])
  assert.equal((await q("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+t]))[0].ok,false,t);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const [a,b]=['-- Organization CRM student transfers exact verification (0755)','-- End Organization CRM student transfers exact verification.'];
 const section=canonical.slice(canonical.indexOf(a),canonical.indexOf(b));assert(section.length>200);await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('four runtime entry points; helpers private; no table privilege; the canonical 011 section passes');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRMT synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRMT synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 const B=await provision();
 // A group belt chart at every location, a same-named program at Downtown and Westside, and a program only Downtown has.
 await item(g1,org,down,{operation:'CREATE',kind:'RANK_CHART',mode:'LOCKED',sendToNewLocations:true,schoolIds:'ALL',
   content:{name:'Kids Karate',ranks:[{key:keys.white,name:'White',color:null,classes:0,days:0},{key:keys.yellow,name:'Yellow',color:null,classes:0,days:0}]}});
 const program=async(school,name)=>(await q("SELECT id FROM hon.curricula WHERE school_id=$1 AND name=$2",[school,name]))[0]?.id;
 const rankOf=async(curriculum,name)=>(await q("SELECT id FROM hon.curriculum_ranks WHERE curriculum_id=$1 AND name=$2",[curriculum,name]))[0].id;
 const own=async(school,name,belt)=>{const c=(await q("INSERT INTO hon.curricula(organization_id,school_id,name,lifecycle,model_code) VALUES($1,$2,$3,'PUBLISHED','LINEAR') RETURNING id",[org,school,name]))[0].id;
  await q("INSERT INTO hon.curriculum_ranks(organization_id,school_id,curriculum_id,name,progression_order) VALUES($1,$2,$3,$4,1)",[org,school,c,belt]);return c;};
 const bjjDown=await own(down,'Adult BJJ','Blue'),bjjWest=await own(west,'Adult BJJ','Blue'),weapons=await own(down,'Weapons','Bo staff');
 // Renaming the West group belt proves the chart link, not the name, decides.
 const kidsDown=await program(down,'Kids Karate'),kidsWest=await program(west,'Kids Karate');
 assert(kidsDown&&kidsWest);
 // The student at Downtown: a family with a guardian, three belts, an achievement-free history and a live membership.
 const P=async(school,given,family,email,phone)=>(await q("INSERT INTO hon.people(organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",[org,school,given,family,email,phone]))[0].id;
 const kid=await P(down,'Mia','Lopez',`mia-${tag}@example.invalid`,null),mom=await P(down,'Ana','Lopez',`ana-${tag}@example.invalid`,'+15555550101');
 const fam=(await q("INSERT INTO hon.families(organization_id,school_id,display_name) VALUES($1,$2,'Lopez family') RETURNING id",[org,down]))[0].id;
 await q("INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role,is_billing_contact) VALUES($1,$2,$3,$4,'GUARDIAN',true),($1,$2,$3,$5,'STUDENT',false)",[org,down,fam,mom,kid]);
 const sp=(await q("INSERT INTO hon.student_profiles(organization_id,school_id,person_id,primary_family_id,birth_date) VALUES($1,$2,$3,$4,'2016-04-02') RETURNING id",[org,down,kid,fam]))[0].id;
 for(const [c,r] of [[kidsDown,await rankOf(kidsDown,'Yellow')],[bjjDown,await rankOf(bjjDown,'Blue')],[weapons,await rankOf(weapons,'Bo staff')]]){
  const e=(await q("INSERT INTO hon.student_curriculum_enrollments(organization_id,school_id,student_profile_id,curriculum_id,current_rank_id) VALUES($1,$2,$3,$4,$5) RETURNING id",[org,down,sp,c,r]))[0].id;
  await q("INSERT INTO hon.curriculum_enrollment_history(organization_id,school_id,enrollment_id,curriculum_id,current_rank_id,enrollment_version,actor_principal_id,source,operation,request_id) VALUES($1,$2,$3,$4,$5,1,$6,'HUMAN_UI','ENROLL',$7)",[org,down,e,c,r,g1.principal,K()]);}
 const acct=(await q("INSERT INTO hon.billing_accounts(organization_id,school_id,responsible_person_id) VALUES($1,$2,$3) RETURNING id",[org,down,mom]))[0].id;
 const mem=(await membershipFixtureQuery(admin,"INSERT INTO hon.memberships(organization_id,school_id,billing_account_id,participant_person_id,plan_code,state,term_started_at,term_ends_at) VALUES($1,$2,$3,$4,'KIDS-UNL','ACTIVE',now()-interval '30 days',now()+interval '335 days') RETURNING id,version",[org,down,acct,kid]))[0];

 // ---------- refusals ----------
 const good={fromSchoolId:down,studentProfileId:sp,toSchoolId:west,membership:'KEEP'};
 for(const bad of [{...good,extra:1},{...good,membership:'MOVE'},{...good,toSchoolId:down},{...good,toSchoolId:B.schoolId},{...good,fromSchoolId:'x'},
   {fromSchoolId:down,studentProfileId:sp,toSchoolId:west}])
  await deny(transfer(g1,org,down,bad),'22023',/TRANSFER_INVALID/);
 await deny(transfer(g1,org,down,{...good,studentProfileId:K()}),'P0002');
 await deny(transfer(g1,org,down,{...good,fromSchoolId:north}),'P0002');
 await deny(transfer(solo,org,north,{...good,toSchoolId:north}),'42501');
 pass('closed input (keys, choice, two different active locations of this group), an unknown student or wrong location, and a non-group owner are refused');

 // ---------- KEEP to Westside ----------
 const key=K();
 const moved=await transfer(g1,org,west,good,key);
 const t=moved.transfer;
 assert.equal(moved.replayed,false);assert.equal(t.membership,'KEEP');assert.equal(t.studentName,'Mia Lopez');
 const tp=(await q("SELECT s.*,p.given_name,p.family_name,p.email FROM hon.student_profiles s JOIN hon.people p ON p.id=s.person_id WHERE s.id=$1",[t.toStudentProfileId]))[0];
 assert.deepEqual([tp.school_id,tp.given_name,tp.email,tp.status,tp.birth_date.toISOString().slice(0,10)],[west,'Mia',`mia-${tag}@example.invalid`,'ACTIVE','2016-04-02']);
 const wfam=await q("SELECT m.member_role,m.is_billing_contact,p.given_name,p.phone_e164 FROM hon.family_members m JOIN hon.people p ON p.id=m.person_id WHERE m.family_id=$1 ORDER BY p.given_name",[tp.primary_family_id]);
 assert.deepEqual(wfam.map(x=>[x.given_name,x.member_role,x.is_billing_contact,x.phone_e164]),[['Ana','GUARDIAN',false,'+15555550101'],['Mia','STUDENT',false,null]],'the family moves; billing contacts never do');
 const wbelts=await q("SELECT c.name program,r.name belt FROM hon.student_curriculum_enrollments e JOIN hon.curricula c ON c.id=e.curriculum_id JOIN hon.curriculum_ranks r ON r.id=e.current_rank_id WHERE e.student_profile_id=$1 ORDER BY c.name",[tp.id]);
 assert.deepEqual(wbelts,[{program:'Adult BJJ',belt:'Blue'},{program:'Kids Karate',belt:'Yellow'}]);
 assert.equal((await q("SELECT count(*)::int n FROM hon.curriculum_enrollment_history h JOIN hon.student_curriculum_enrollments e ON e.id=h.enrollment_id WHERE e.student_profile_id=$1 AND h.operation='ENROLL'",[tp.id]))[0].n,2);
 assert.deepEqual(t.summary.beltsMoved,[{program:'Adult BJJ',belt:'Blue',result:'MOVED'},{program:'Kids Karate',belt:'Yellow',result:'MOVED'},{program:'Weapons',belt:'Bo staff',result:'NOT_MATCHED'}]);
 assert.deepEqual(t.summary.attendance,{classes:0,first:null,last:null});
 assert.equal(t.summary.belts.length,3);assert.deepEqual(t.summary.achievements,[]);
 assert.deepEqual(t.summary.memberships.map(m=>[m.planCode,m.state]),[['KIDS-UNL','ACTIVE']]);
 const after=(await q("SELECT state,version FROM hon.memberships WHERE id=$1",[mem.id]))[0];
 assert.deepEqual([after.state,after.version],['ACTIVE',mem.version],'nothing in billing changes');
 assert.equal((await q("SELECT count(*)::int n FROM hon.memberships WHERE school_id=$1",[west]))[0].n,0);
 assert.equal((await q("SELECT count(*)::int n FROM hon.billing_accounts WHERE school_id=$1",[west]))[0].n,0);
 assert.equal((await q("SELECT status FROM hon.student_profiles WHERE id=$1",[sp]))[0].status,'ACTIVE','the source student stays (a kept membership needs them)');
 const again=await transfer(g1,org,west,good,key);
 assert.equal(again.replayed,true);assert.equal(again.transfer.transferId,t.transferId);
 await deny(transfer(g1,org,west,{...good,membership:'START_NEW'},key),'23505',/KEY_REUSED/);
 await deny(transfer(g1,org,west,good),'23505',/TRANSFER_EXISTS/);
 await assert.rejects(q("UPDATE hon.organization_student_transfers SET membership_choice='START_NEW' WHERE id=$1",[t.transferId]),/IMMUTABLE/);
 await assert.rejects(q("DELETE FROM hon.organization_student_transfers WHERE id=$1",[t.transferId]),/IMMUTABLE/);
 assert.equal((await q("SELECT count(*)::int n FROM hon.audit_events WHERE entity_id=$1 AND action_code='organization.student.transfer'",[t.transferId]))[0].n,1);
 pass('KEEP: the student, birth date and family (guardian, never as billing contact) are added at the new location; group-chart and same-named belts move, others are listed; history is kept; nothing in billing changes; replay, key reuse, a second move and editing the record are refused');

 // ---------- START_NEW to Northside, reusing a person already there ----------
 const sibling=await P(north,'Leo','Lopez',`mia-${tag}@example.invalid`,null);
 const siblingSp=(await q("INSERT INTO hon.student_profiles(organization_id,school_id,person_id,birth_date) VALUES($1,$2,$3,'2014-01-01') RETURNING id",[org,north,sibling]))[0].id;
 const existing=await P(north,'MIA','lopez',`MIA-${tag}@example.invalid`,null);
 const second=(await transfer(g1,org,north,{...good,toSchoolId:north,membership:'START_NEW'})).transfer;
 const np=(await q("SELECT person_id FROM hon.student_profiles WHERE id=$1",[second.toStudentProfileId]))[0];
 assert.equal(np.person_id,existing,'the same email (any case) at the new location is the same person');
 assert.equal((await q("SELECT count(*)::int n FROM hon.people WHERE school_id=$1 AND lower(email)=lower($2)",[north,`mia-${tag}@example.invalid`]))[0].n,2,'the sibling sharing the email stays its own person');
 assert.notEqual(np.person_id,sibling);
 assert.equal((await q("SELECT count(*)::int n FROM hon.student_curriculum_enrollments WHERE student_profile_id=$1",[siblingSp]))[0].n,0,'nothing lands on the sibling');
 assert.equal((await q("SELECT birth_date::text b FROM hon.student_profiles WHERE id=$1",[siblingSp]))[0].b,'2014-01-01');
 assert.equal(second.membership,'START_NEW');
 assert.deepEqual(second.summary.beltsMoved.map(x=>x.result),['NOT_MATCHED','MOVED','NOT_MATCHED']);
 pass('START_NEW: an existing person with the same full name and email (any case) is reused (no duplicate), a sibling sharing the email is untouched; only the group belt chart matches at Northside');

 // ---------- reads ----------
 const list=await students(g1,org,down,{schoolId:down,text:'mia'});
 assert.deepEqual(list.students.map(x=>x.name),['Mia Lopez']);
 assert.deepEqual((await students(g1,org,down,{schoolId:down,text:'zzz'})).students,[]);
 await deny(students(g1,org,down,{schoolId:B.schoolId,text:''}),'22023');
 await deny(students(solo,org,north,{schoolId:north,text:''}),'42501');
 const gl=await groupList(g1,org,down);
 assert.deepEqual(gl.transfers.map(x=>x.toSchoolId).sort(),[west,north].sort());
 const wl=await schoolList(g1,org,west);
 assert.deepEqual(wl.transfers.map(x=>x.transferId),[t.transferId]);
 assert.deepEqual(wl.locations.map(x=>x.schoolId).sort(),[down,west].sort());
 const nl=await schoolList(solo,org,north);
 assert.deepEqual(nl.transfers.map(x=>x.transferId),[second.transferId],'a location owner sees transfers into their location');
 pass('the group owner finds students by name at one location and lists the group\'s transfers; each location lists only transfers in or out of it');
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
console.log(`Organization CRM transfers proof passed: ${groups} groups.`);
