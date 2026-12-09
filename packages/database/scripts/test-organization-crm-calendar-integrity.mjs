// Organization CRM calendar across every location (0773) integrity proof, TEST MODE, disposable Champions Club database only.
// Owner (David, 2026-12-09): "we were supposed to have full CRM for organization".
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
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM CALENDAR ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`ocrmc-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:ocrmc:${n}:${K()}`,email:`ocrmc-${n}-${tag}@example.invalid`});
const g1=person('group'),solo=person('solo');
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'OCRMC synthetic','OCRMC synthetic','OCRMC main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`ocrmc-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'OCRMC '+slug,schoolSlug:`ocrmc-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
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
const cal=(who,org,school,input)=>as(who,org,school,()=>call('SELECT hon.read_organization_crm_calendar($1,$2::jsonb) r',[who.subject,JSON.stringify(input)]));
const revoke=inv=>call("SELECT hon.manage_school_owner_invitation($1,'REVOKE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({invitationId:inv.invitationId}),K()]);

const raw=async(table,text,args)=>{await q(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);try{return await q(text,args);}finally{await q(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);}};

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 assert.equal((await q("SELECT has_function_privilege($1,'hon.read_organization_crm_calendar(text,jsonb)'::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE]))[0].ok,true);
 assert.equal((await q("SELECT has_function_privilege('public','hon.read_organization_crm_calendar(text,jsonb)'::regprocedure,'EXECUTE') ok"))[0].ok,false);
 assert.equal((await q("SELECT provolatile v FROM pg_proc WHERE oid='hon.read_organization_crm_calendar(text,jsonb)'::regprocedure"))[0].v,'s');
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const [a,b]=['-- Organization CRM calendar exact verification (0773)','-- End Organization CRM calendar exact verification.'];
 const section=canonical.slice(canonical.indexOf(a),canonical.indexOf(b));assert(section.length>200);await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('one stable read-only runtime entry point; the canonical 011 section passes');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRMC synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRMC synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 await q("UPDATE hon.schools SET timezone='America/New_York' WHERE id=$1",[north]);
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 const B=await provision();
 const program=async(o,school,name)=>(await q("INSERT INTO hon.programs(organization_id,school_id,name) VALUES($1,$2,$3) RETURNING id",[o,school,name]))[0].id;
 const session=async(o,school,prog,name,starts,mins=45,extra={})=>(await raw('class_sessions',
   "INSERT INTO hon.class_sessions(organization_id,school_id,program_id,name,room_name,starts_at,ends_at,capacity,booking_policy,session_kind,status,cancellation_reason) VALUES($1,$2,$3,$4,$5,$6::timestamptz,$6::timestamptz+make_interval(mins=>$7),20,'OPTIONAL_BOOKING',$8,$9,$10) RETURNING id",
   [o,school,prog,name,extra.room??null,starts,mins,extra.kind??'CLASS',extra.status??'SCHEDULED',extra.status==='CANCELLED'?'Snow':null]))[0].id;
 const pd=await program(org,down,'Kids Karate'),pw=await program(org,west,'Adult BJJ'),pn=await program(org,north,'Little Tigers'),pb=await program(B.organizationId,B.schoolId,'Outsider');
 // Week of Mon 2026-12-07 .. Sun 2026-12-13. Downtown and Westside are Los Angeles (UTC-8); Northside is New York (UTC-5).
 const d1=await session(org,down,pd,'Kids Karate','2026-12-08T01:00:00Z',45,{room:'Mat 1'});        // Mon 17:00 LA
 const d0=await session(org,down,pd,'Before window','2026-12-07T07:30:00Z');                         // Sun 23:30 LA, outside
 const d9=await session(org,down,pd,'Sunday late','2026-12-14T07:30:00Z');                           // Sun 12-13 23:30 LA, inside
 const dx=await session(org,down,pd,'After window','2026-12-14T08:00:00Z');                          // Mon 12-14 00:00 LA, outside
 const w1=await session(org,west,pw,'Private with Sam','2026-12-09T18:00:00Z',60,{kind:'PRIVATE_LESSON'});
 const w2=await session(org,west,pw,'Snow day','2026-12-10T02:00:00Z',60,{status:'CANCELLED'});
 const n1=await session(org,north,pn,'Little Tigers','2026-12-07T05:30:00Z');                        // Mon 00:30 NY, inside for NY
 await session(B.organizationId,B.schoolId,pb,'Outsider class','2026-12-08T01:00:00Z');
 const gone=(await add(org,'gone')).schoolId;const pg2=await program(org,gone,'Gone');await session(org,gone,pg2,'Gone class','2026-12-08T01:00:00Z');
 await q("UPDATE hon.schools SET status='SUSPENDED' WHERE id=$1",[gone]);
 // Instructors: a lead and an assistant; the lead is named.
 const staff=async name=>{const u=K(),p=K();await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)",[u,'ocrmc-'+u,u+'@example.invalid',name]);
   await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER',$3)",[p,u,name]);return p;};
 const sam=await staff('Sam Lee'),amy=await staff('Amy Cho');
 await raw('class_session_instructors',"INSERT INTO hon.class_session_instructors(organization_id,school_id,class_session_id,principal_id,assignment_role,created_at) VALUES($1,$2,$3,$4,'ASSISTANT',now()-interval '1 hour'),($1,$2,$3,$5,'LEAD',now())",[org,down,d1,amy,sam]);
 // Two bookings (one cancelled) and one attendance record on the Downtown class.
 const kid=async given=>{const p=(await q("INSERT INTO hon.people(organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,'Secret') RETURNING id",[org,down,given]))[0].id;
   return (await q("INSERT INTO hon.student_profiles(organization_id,school_id,person_id,birth_date) VALUES($1,$2,$3,'2016-01-01') RETURNING id",[org,down,p]))[0].id;};
 const k1=await kid('Mia'),k2=await kid('Leo');
 await raw('class_bookings',"INSERT INTO hon.class_bookings(organization_id,school_id,class_session_id,student_profile_id,booking_kind,status,source,cancelled_at) VALUES($1,$2,$3,$4,'REGULAR','BOOKED','STAFF',NULL),($1,$2,$3,$5,'REGULAR','CANCELLED','STAFF',now())",[org,down,d1,k1,k2]);
 await raw('attendance_records',"INSERT INTO hon.attendance_records(organization_id,school_id,class_session_id,student_profile_id,status,recorded_by_principal_id,recorded_at,progression_enabled,progression_weight_milli,progression_credit_milli) VALUES($1,$2,$3,$4,'PRESENT',$5,now(),false,0,0)",[org,down,d1,k1,sam]);

 // ---------- read ----------
 const week={from:'2026-12-07',to:'2026-12-13'};
 const r=await cal(g1,org,west,week);
 assert.deepEqual([r.from,r.to],[week.from,week.to]);
 assert.deepEqual(r.locations.map(l=>l.schoolId),[down,north,west],'every active location of the group, by name; never another organization or an inactive location');
 const L=Object.fromEntries(r.locations.map(l=>[l.schoolId,l]));
 assert.deepEqual(L[down].sessions.map(s=>s.sessionId),[d1,d9],'each location reads the days in its own time zone');
 assert.deepEqual(L[north].sessions.map(s=>s.sessionId),[n1]);
 assert.equal(L[north].timezone,'America/New_York');
 assert.deepEqual(L[west].sessions.map(s=>[s.sessionId,s.kind,s.status]),[[w1,'PRIVATE_LESSON','SCHEDULED'],[w2,'CLASS','CANCELLED']]);
 const k=L[down].sessions[0];
 assert.deepEqual([k.name,k.programName,k.room,k.startsAt,k.endsAt,k.instructor,k.booked,k.attended],['Kids Karate','Kids Karate','Mat 1','2026-12-08T01:00:00.000Z','2026-12-08T01:45:00.000Z','Sam Lee',1,1]);
 assert.equal(L[down].truncated,false);assert.match(L[down].localToday,/^\d{4}-\d{2}-\d{2}$/);
 assert(!JSON.stringify(r).includes('Secret')&&!JSON.stringify(r).includes('Mia'),'no student names');
 assert(![d0,dx].some(id=>JSON.stringify(r).includes(id)));
 const one=await cal(g1,org,down,{from:'2026-12-08',to:'2026-12-08'});
 assert.deepEqual(one.locations.find(l=>l.schoolId===west).sessions,[],'an empty location still shows');
 pass('a group owner sees every active location side by side, each in its own time zone, with program, room, lead instructor and counts only');

 // ---------- limits ----------
 for(let i=0;i<302;i++) await session(org,north,pn,'Busy '+i,`2026-12-08T${String(10+Math.floor(i/60)).padStart(2,'0')}:${String(i%60).padStart(2,'0')}:00Z`,30);
 const busy=(await cal(g1,org,down,week)).locations.find(l=>l.schoolId===north);
 assert.equal(busy.sessions.length,300);assert.equal(busy.truncated,true);assert.equal(busy.sessions[0].sessionId,n1);
 pass('at most 300 sessions a location, in time order, and truncated says so');

 // ---------- refused ----------
 for(const bad of [{},{from:'2026-12-07'},{from:'2026-12-08',to:'2026-12-07'},{from:'2026-12-07',to:'2026-12-21'},{from:'2026-02-30',to:'2026-03-01'},
   {from:'2026-12-7',to:'2026-12-08'},{from:'2026-12-07',to:'2026-12-08',schoolId:down},{from:7,to:8},null,[]]) await deny(cal(g1,org,down,bad),'22023',/CALENDAR_INVALID/);
 assert.equal((await cal(g1,org,down,{from:'2026-12-07',to:'2026-12-20'})).to,'2026-12-20','fourteen days is the most');
 await deny(cal(solo,org,north,week),'42501');
 await q("UPDATE hon.organization_entitlements SET status='SUSPENDED' WHERE organization_id=$1",[org]);
 await deny(cal(g1,org,down,week),'42501',/ORGANIZATION_CRM_FORBIDDEN/);
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE' WHERE organization_id=$1",[org]);
 assert.equal((await cal(g1,org,down,week)).locations.length,3);
 await revoke(grp);
 await deny(cal(g1,org,down,week),'42501');
 pass('bad input refused; a location owner who is not the group owner, a group without paid access in effect and an ended group owner are refused');
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
console.log(`Organization CRM calendar proof passed: ${groups} groups.`);
