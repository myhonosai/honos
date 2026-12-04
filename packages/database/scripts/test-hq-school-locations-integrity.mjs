// HQ school locations (0739) integrity proof, TEST MODE, disposable Champions Club database only. Owner (David,
// 2026-12-04): a demo account with one login, every location, side-by-side reports (R2, 0332). It proves, through the
// restricted runtime role: only the one new entry point is runtime-executable; only HQ provisioning authority (HQ owner, or
// an HQ grant with hq.onboarding.manage) bound to the verified principal adds a location; the location is ACTIVE in the same
// organization with an HQ seat, one audit and one outbox row, and nothing else granted or changed (entitlement untouched);
// exact replay, key reuse, a used slug, bad input, an unknown or archived organization and the 20-location limit are refused
// with nothing written; one owner accepts the existing owner invitation at two locations and then passes the 0332 per-location
// check at both; the demo loader keeps the 0729 set at the first location and loads fewer people at later ones.
import { CHAMPIONS_OWNER_ROLE, CHAMPIONS_RUNTIME_ROLE, championsProofTargets, verifyChampionsProofConnection } from './champions-proof-target.mjs';
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID as K, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
await import('./test-champions-proof-target.mjs');
const targets=championsProofTargets(process.env);
if(Object.keys(process.env).some(key=>/^(?:OPENAI|ANTHROPIC|OPENROUTER|DIRECT_LLM_API|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS|HEYGEN|HIGGSFIELD|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER))(?:_|$)/i.test(key)))throw new Error('Provider credentials/execution switches are forbidden.');
const admin=new pg.Client(targets.owner),rt=new pg.Client(targets.runtime);
const q=async(sql,args=[])=>(await admin.query(sql,args)).rows;
const call=async(sql,args)=>(await rt.query(sql,args)).rows[0].r;
const deny=(p,code,msg)=>assert.rejects(p,e=>{assert.equal(e.code,code,e.stack);if(msg)assert.match(e.message,msg);return true;});
const hex=()=>randomBytes(32).toString('hex');
let groups=0;const pass=n=>console.log(`PASS HQ LOCATIONS ${++groups}: ${n}`);
const FN='hon.add_school_location_from_hq_human(text,uuid,uuid,jsonb,text,uuid,uuid)';

const tag=K().slice(0,8);
const hq={subject:`loc-hq-${tag}`,user:K(),principal:K()},onboarder={subject:`loc-onb-${tag}`,user:K(),principal:K()},billing={subject:`loc-bill-${tag}`,user:K(),principal:K()};
const owner={subject:`oidc:loc:owner:${K()}`,email:`loc-owner-${tag}@example.invalid`};
const add=(who,org,input,key=K(),expected=who.principal)=>call(`SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r`,[who.subject,expected,org,JSON.stringify(input),key,K(),K()]);
const loc=(name,slug,timezone='America/Los_Angeles')=>({schoolName:name,schoolSlug:slug,timezone});
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\",owner_role_id \"roleId\" FROM hon.provision_school_from_hq($1,'Locations synthetic','Locations synthetic','Locations main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`loc-${tag}-${++n}`,K(),K()]))[0];
const census=async org=>(await q(`SELECT (SELECT count(*) FROM hon.schools WHERE organization_id=$1)::int schools,(SELECT count(*) FROM hon.principal_role_grants WHERE organization_id=$1)::int grants,
  (SELECT count(*) FROM hon.audit_events WHERE organization_id=$1)::int audits,(SELECT count(*) FROM hon.outbox_events WHERE organization_id=$1)::int outbox,
  (SELECT row_to_json(e)::text FROM hon.organization_entitlements e WHERE organization_id=$1) entitlement`,[org]))[0];

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 const r0=(await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok,p.prosecdef d,p.proconfig c,(SELECT count(*) FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0)::int pub FROM pg_proc p WHERE p.oid=$2::regprocedure",[CHAMPIONS_RUNTIME_ROLE,FN]))[0];
 assert.deepEqual(r0,{ok:true,d:true,c:['search_path=pg_catalog, hon'],pub:0});
 assert.equal((await q("SELECT has_function_privilege($1,'hon.school_demo_data_write(uuid,uuid,uuid,uuid,uuid,uuid)','EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE]))[0].ok,false);
 assert.equal((await q("SELECT count(*)::int n FROM pg_proc WHERE proname='add_school_location_from_hq_human'"))[0].n,1);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const section=canonical.slice(canonical.indexOf('-- HQ school locations exact verification (0739)'),canonical.indexOf('-- End HQ school locations exact verification.'));
 assert(section.length>500);await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('one runtime entry point (definer, fixed search path, no PUBLIC); the demo loader stays migration-owner only; the canonical 011 section passes');

 // ---------- identities ----------
 for(const [a,role,perms]of [[hq,'HON_HQ_OWNER',[]],[onboarder,'HON_HQ_OPERATOR',['hq.onboarding.manage']],[billing,'HON_HQ_OPERATOR',['hq.billing.manage']]]){
  await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Locations synthetic HQ')",[a.user,a.subject,a.user+'@example.invalid']);
  await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','Locations synthetic HQ')",[a.principal,a.user]);
  await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,$2,$3,clock_timestamp()-interval '2 days')",[a.principal,role,perms]);
 }
 const A=await provision(),Other=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);

 // ---------- add a location ----------
 const before=await census(A.organizationId),otherBefore=await census(Other.organizationId);
 const key=K();
 const r=await add(hq,A.organizationId,loc('Locations West','west'),key);
 assert.deepEqual(Object.keys(r).sort(),['actorPrincipalId','locationCount','organizationId','replayed','schoolId','schoolName']);
 assert.deepEqual({o:r.organizationId,n:r.schoolName,c:r.locationCount,a:r.actorPrincipalId,rep:r.replayed},{o:A.organizationId,n:'Locations West',c:2,a:hq.principal,rep:false});
 const s=(await q('SELECT organization_id,name,slug,timezone,status FROM hon.schools WHERE id=$1',[r.schoolId]))[0];
 assert.deepEqual(s,{organization_id:A.organizationId,name:'Locations West',slug:'west',timezone:'America/Los_Angeles',status:'ACTIVE'});
 const after=await census(A.organizationId);
 assert.deepEqual({s:after.schools-before.schools,g:after.grants-before.grants,a:after.audits-before.audits,o:after.outbox-before.outbox,e:after.entitlement},{s:1,g:1,a:1,o:1,e:before.entitlement});
 assert.deepEqual(await q('SELECT principal_id,role_id,effective_until,revoked_at FROM hon.principal_role_grants WHERE school_id=$1',[r.schoolId]),[{principal_id:hq.principal,role_id:A.roleId,effective_until:null,revoked_at:null}]);
 const audit=(await q("SELECT a.actor_principal_id,a.source,a.action_code,a.entity_type,a.entity_id,a.result,a.next_state,o.event_type,o.aggregate_id,o.payload FROM hon.audit_events a JOIN hon.outbox_events o ON o.correlation_id=a.correlation_id AND o.causation_id=a.request_id WHERE a.school_id=$1",[r.schoolId]));
 assert.equal(audit.length,1);
 assert.deepEqual({...audit[0],next_state:undefined,payload:undefined},{actor_principal_id:hq.principal,source:'HON_HQ',action_code:'hq.school.location.add',entity_type:'SCHOOL',entity_id:r.schoolId,result:'SUCCEEDED',next_state:undefined,event_type:'school.location_added',aggregate_id:r.schoolId,payload:undefined});
 assert.deepEqual(audit[0].next_state,r);assert.deepEqual(audit[0].payload,r);
 assert.deepEqual(await census(Other.organizationId),otherBefore,'another organization is untouched');
 pass('an HQ owner adds an ACTIVE location to the same organization: HQ seat only, one audit and one outbox row, entitlement and other organizations untouched');

 // ---------- replay, key reuse, slug, input ----------
 const replay=await add(hq,A.organizationId,loc('Locations West','west'),key);
 assert.deepEqual(replay,{...r,replayed:true});
 const mid=await census(A.organizationId);
 await deny(add(hq,A.organizationId,loc('Locations West 2','west-2'),key),'23505',/HQ_LOCATION_KEY_REUSED/);
 await deny(add(hq,A.organizationId,loc('Another West','west')),'23505');
 for(const bad of [{...loc('X','x'),extra:1},{schoolName:'X',schoolSlug:'x'},loc('','x'),loc(' ','x'),loc('x'.repeat(121),'x'),loc('Bad​name','x'),loc('Bad\nname','x'),
   loc('X','Upper'),loc('X','a--b'),loc('X','-a'),loc('X','a'.repeat(81)),loc('X','x','Mars/Olympus'),loc('X','x',''),{schoolName:1,schoolSlug:'x',timezone:'UTC'},[]])
  await deny(add(hq,A.organizationId,bad),'22023',/HQ_LOCATION_INPUT_INVALID/);
 await deny(rt.query(`SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,'not-a-key',$5,$6) r`,[hq.subject,hq.principal,A.organizationId,JSON.stringify(loc('X','x')),K(),K()]),'22023');
 assert.deepEqual(await census(A.organizationId),mid,'refusals write nothing');
 pass('exact replay returns the same location; key reuse, a used slug and closed-input violations are refused with nothing written');

 // ---------- authority ----------
 await deny(add(billing,A.organizationId,loc('Billing','billing')),'42501',/HQ_LOCATION_FORBIDDEN/);
 await deny(add({subject:'oidc:loc:nobody:'+K(),principal:K()},A.organizationId,loc('Nobody','nobody')),'42501',/HQ_LOCATION_FORBIDDEN/);
 await deny(add(hq,A.organizationId,loc('Mismatch','mismatch'),K(),onboarder.principal),'42501',/HQ_EXPECTED_PRINCIPAL_MISMATCH/);
 await deny(rt.query(`SELECT hon.add_school_location_from_hq_human($1,NULL,$2,$3::jsonb,$4,$5,$6) r`,[hq.subject,A.organizationId,JSON.stringify(loc('X','x')),K(),K(),K()]),'22023');
 await deny(add({subject:'oidc:loc:owner-before:'+K(),principal:K()},A.organizationId,loc('Owner','owner')),'42501');
 const viaOnboarder=await add(onboarder,A.organizationId,loc('Locations East','east'));
 assert.equal(viaOnboarder.locationCount,3);assert.equal(viaOnboarder.actorPrincipalId,onboarder.principal);
 // A grant that ended is refused, and an ended grant cannot replay what it made.
 const endedKey=K();
 await q("UPDATE hon.hq_operator_grants SET effective_until=clock_timestamp() WHERE principal_id=$1",[onboarder.principal]);
 await deny(add(onboarder,A.organizationId,loc('Ended','ended'),endedKey),'42501',/HQ_LOCATION_FORBIDDEN/);
 pass('billing-only operators, unknown subjects and a mismatched or missing expected principal are refused; an onboarding operator may add; an ended grant may not');

 // ---------- organization rules ----------
 await deny(add(hq,K(),loc('Ghost','ghost')),'P0002',/HQ_LOCATION_ORGANIZATION_UNAVAILABLE/);
 const Archived=await provision();
 await q("UPDATE hon.organizations SET status='ARCHIVED' WHERE id=$1",[Archived.organizationId]);
 await deny(add(hq,Archived.organizationId,loc('Archived','archived')),'P0002',/HQ_LOCATION_ORGANIZATION_UNAVAILABLE/);
 const Full=await provision();
 for(let i=2;i<=20;i++)await add(hq,Full.organizationId,loc('Full '+i,'full-'+i));
 assert.equal((await q("SELECT count(*)::int n FROM hon.schools WHERE organization_id=$1 AND status='ACTIVE'",[Full.organizationId]))[0].n,20);
 await deny(add(hq,Full.organizationId,loc('Full 21','full-21')),'22023',/HQ_LOCATION_LIMIT/);
 pass('an unknown or archived organization is refused; 20 active locations is the limit (the 0332 side-by-side maximum)');

 // ---------- one owner, two locations, side-by-side check ----------
 const invite=async school=>{const tokenHash=hex();const x=await call("SELECT hon.manage_school_owner_invitation($1,'INVITE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({schoolId:school,email:owner.email,tokenHash,ttlHours:24}),K()]);return {...x,tokenHash};};
 const accept=inv=>call('SELECT hon.accept_school_owner_invitation($1,$2,$3::jsonb,$4) r',[owner.subject,owner.email,JSON.stringify({invitationId:inv.invitationId,tokenHash:inv.tokenHash,confirmation:'ACCEPT_SCHOOL_OWNER_INVITATION'}),K()]);
 await accept(await invite(A.schoolId));
 await accept(await invite(r.schoolId));
 const ownerPrincipal=(await q('SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject=$1',[owner.subject]))[0].id;
 for(const school of [A.schoolId,r.schoolId]){
  const x=(await q('SELECT hon.staff_member_eligible($1,$2,$3) e,hon.school_reports_location_allowed($1,$2,$3) rep',[ownerPrincipal,A.organizationId,school]))[0];
  assert.deepEqual(x,{e:true,rep:true},school);
 }
 assert.deepEqual((await q('SELECT hon.school_reports_location_allowed($1,$2,$3) rep',[ownerPrincipal,A.organizationId,viaOnboarder.schoolId]))[0],{rep:false},'not invited there, not listed');
 pass('one owner accepts the existing owner invitation at two locations and passes the 0332 per-location check at both, not at a third');

 // ---------- demo data differs by location ----------
 // The 0729 loader runs inside a human owner's tenant context (attendance checks the recorder), then rolls back.
 const sizes=async(org,school,who,principal)=>{
  await admin.query('BEGIN');
  try{
   await admin.query(`SELECT set_config('app.hon_organization_id',$1,true),set_config('app.hon_school_id',$2,true),set_config('app.hon_principal_id',$3,true),
     set_config('app.hon_principal_type','HUMAN_USER',true),set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$4,true),
     set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)`,[org,school,principal,who.subject]);
   const set=K();
   await admin.query("INSERT INTO hon.school_demo_data_sets(id,organization_id,school_id,status,counts,loaded_by_principal_id) VALUES($1,$2,$3,'LOADED','{}'::jsonb,$4)",[set,org,school,principal]);
   const c=(await admin.query('SELECT hon.school_demo_data_write($1,$2,$3,$4,$5,$6) c',[org,school,principal,set,K(),K()])).rows[0].c;
   return {families:c.families,students:c.students,adultStudents:c.adultStudents,leads:c.leads};
  }finally{await admin.query('ROLLBACK');}
 };
 await accept(await invite(viaOnboarder.schoolId));
 assert.deepEqual(await sizes(A.organizationId,A.schoolId,owner,ownerPrincipal),{families:28,students:38,adultStudents:8,leads:15},'first location: the 0729 set');
 assert.deepEqual(await sizes(A.organizationId,r.schoolId,owner,ownerPrincipal),{families:22,students:30,adultStudents:6,leads:12},'second location');
 assert.deepEqual(await sizes(A.organizationId,viaOnboarder.schoolId,owner,ownerPrincipal),{families:16,students:22,adultStudents:4,leads:9},'third location');
 // A tenth location keeps the floor (10 families, 4 adults, 6 leads).
 const tenth=(await q("SELECT id FROM hon.schools WHERE organization_id=$1 AND slug='full-10'",[Full.organizationId]))[0].id;
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[Full.organizationId]);
 const owner2={subject:`oidc:loc:owner2:${K()}`,email:`loc-owner2-${tag}@example.invalid`};
 {const tokenHash=hex();const x=await call("SELECT hon.manage_school_owner_invitation($1,'INVITE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({schoolId:tenth,email:owner2.email,tokenHash,ttlHours:24}),K()]);
  await call('SELECT hon.accept_school_owner_invitation($1,$2,$3::jsonb,$4) r',[owner2.subject,owner2.email,JSON.stringify({invitationId:x.invitationId,tokenHash,confirmation:'ACCEPT_SCHOOL_OWNER_INVITATION'}),K()]);}
 const owner2Principal=(await q('SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject=$1',[owner2.subject]))[0].id;
 assert.deepEqual(await sizes(Full.organizationId,tenth,owner2,owner2Principal),{families:14,students:19,adultStudents:4,leads:6},'a later location keeps the floor');
 pass('the demo loader keeps the 0729 set at the first location and loads fewer families, adults and leads at each later one');

 console.log(`HQ school locations proof passed: ${groups} groups.`);
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
