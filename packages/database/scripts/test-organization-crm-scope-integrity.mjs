// Organization CRM as its own layer (0785) integrity proof, TEST MODE, disposable Champions Club database only.
// Owner (David, 2026-12-10): "Organization should like hq to school. Full separate layer."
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
const hex=()=>randomBytes(32).toString('hex');
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM SCOPE ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`ocrms-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:ocrms:${n}:${K()}`,email:`ocrms-${n}-${tag}@example.invalid`});
const g1=person('group'),solo=person('solo'),gone=person('ended');
let n=0;
const provision=async(name)=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,$2,$2,$3,$4,'America/Los_Angeles','COMPLETE',$5,$5,$6,$6)",[hq.subject,name,name+' main',`ocrms-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'OCRMS '+slug,schoolSlug:`ocrms-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
const invite=async(school,who,extra={})=>{const tokenHash=hex();const x=await call("SELECT hon.manage_school_owner_invitation($1,'INVITE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({schoolId:school,email:who.email,tokenHash,ttlHours:24,...extra}),K()]);return {...x,tokenHash};};
const accept=(inv,who)=>call('SELECT hon.accept_school_owner_invitation($1,$2,$3::jsonb,$4) r',[who.subject,who.email,JSON.stringify({invitationId:inv.invitationId,tokenHash:inv.tokenHash,confirmation:'ACCEPT_SCHOOL_OWNER_INVITATION'}),K()]);
const revoke=inv=>call("SELECT hon.manage_school_owner_invitation($1,'REVOKE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({invitationId:inv.invitationId}),K()]);
const principalOf=async who=>(await q('SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject=$1',[who.subject]))[0].id;
const scope=async(subject,org,permission='program.manage')=>(await rt.query('SELECT principal_id "principalId", organization_id "organizationId", school_id "schoolId" FROM hon.resolve_organization_crm_scope($1,$2,$3)',[subject,org,permission])).rows;
const mine=subject=>call('SELECT hon.read_my_organizations($1) r',[subject]);

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const f of ['hon.resolve_organization_crm_scope(text,uuid,text)','hon.read_my_organizations(text)']){
   assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,f]))[0].ok,true,f);
   const [x]=await q("SELECT provolatile v, prosecdef d FROM pg_proc WHERE oid=$1::regprocedure",[f]);assert.equal(x.v,'s');assert.equal(x.d,true);
 }
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const [a,b]=['-- Organization CRM scope exact verification (0785)','-- End Organization CRM scope exact verification.'];
 const section=canonical.slice(canonical.indexOf(a),canonical.indexOf(b));assert(section.length>200);await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('two stable pre-tenant runtime entry points; the canonical 011 section passes');

 // ---------- setup: group A (3 locations, one suspended later), group B ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRMS synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRMS synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision(`OCRMS Zeta ${tag}`);const org=A.organizationId,down=A.schoolId;
 const west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 await q("UPDATE hon.schools SET created_at=clock_timestamp()-interval '3 days' WHERE id=$1",[down]);
 await q("UPDATE hon.schools SET created_at=clock_timestamp()-interval '2 days' WHERE id=$1",[west]);
 const B=await provision(`OCRMS Alpha ${tag}`);
 // B's own owner (from HQ provisioning) is not a group owner: never listed or scoped for g1.
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const e1=await invite(west,gone,{scope:'GROUP'});await accept(e1,gone);await revoke(e1);

 // ---------- scope ----------
 assert.deepEqual(await scope(g1.subject,org),[{principalId:g1.principal,organizationId:org,schoolId:down}]);
 assert.deepEqual(await scope(g1.subject,org.toUpperCase()),[{principalId:g1.principal,organizationId:org,schoolId:down}]);
 assert.deepEqual(await scope(g1.subject,B.organizationId),[]);
 pass('a live group owner gets the oldest active location of their own organization where their own grants carry the permission, never another organization');
 await q("UPDATE hon.schools SET status='SUSPENDED' WHERE id=$1",[down]);
 assert.deepEqual((await scope(g1.subject,org)).map(r=>r.schoolId),[west]);
 await q("UPDATE hon.schools SET status='ACTIVE' WHERE id=$1",[down]);
 assert.deepEqual(await scope(g1.subject,org,'no.such.permission'),[]);
 pass('a suspended location is skipped; a permission the grants do not carry gives no scope');
 assert.deepEqual(await scope(solo.subject,org),[]);
 assert.deepEqual(await scope(gone.subject,org),[]);
 assert.deepEqual(await scope(hq.subject,org),[]);
 assert.deepEqual(await scope(`oidc:ocrms:nobody:${K()}`,org),[]);
 assert.deepEqual(await scope(g1.subject,K()),[]);
 assert.deepEqual(await scope('',org),[]);
 assert.deepEqual(await scope(null,org),[]);
 pass('a location-only owner, an ended group owner, HQ, an unknown or empty subject and an unknown organization get no scope');
 await q("UPDATE hon.organizations SET status='SUSPENDED' WHERE id=$1",[org]);
 assert.deepEqual(await scope(g1.subject,org),[]);
 assert.deepEqual(await mine(g1.subject),{organizations:[]});
 await q("UPDATE hon.organizations SET status='ACTIVE' WHERE id=$1",[org]);
 pass('a suspended organization gives no scope and is not listed');

 // ---------- my organizations ----------
 await q("UPDATE hon.schools SET status='SUSPENDED' WHERE id=$1",[north]);
 const list=await mine(g1.subject);
 assert.deepEqual(Object.keys(list),['organizations']);
 assert.deepEqual(list.organizations.map(o=>o.organizationId),[org]);
 const zeta=list.organizations[0];
 assert.deepEqual(Object.keys(zeta).sort(),['locations','name','organizationId']);
 assert.equal(zeta.name,`OCRMS Zeta ${tag}`);
 assert.deepEqual(zeta.locations.map(l=>l.schoolId),[down,west]);
 assert.deepEqual(zeta.locations.map(l=>Object.keys(l).sort()),[['name','schoolId'],['name','schoolId']]);
 await q("UPDATE hon.schools SET status='ACTIVE' WHERE id=$1",[north]);
 pass('my organizations lists each organization the person runs as a live group owner by name, with its active locations by name');
 for(const s of [solo.subject,gone.subject,hq.subject,`oidc:ocrms:nobody:${K()}`,'',null,'x'.repeat(201)])
   assert.deepEqual(await mine(s),{organizations:[]});
 pass('everyone else (location-only owner, ended group owner, HQ, unknown, empty or oversized subject) gets an empty list');
 console.log(`ORGANIZATION CRM SCOPE PROOF PASSED (${groups} groups)`);
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
