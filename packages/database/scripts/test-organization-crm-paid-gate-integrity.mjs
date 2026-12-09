// Organization CRM paid-access gate (0774) integrity proof, TEST MODE, disposable Champions Club database only.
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
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM PAID ACCESS ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`ocrmg-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:ocrmg:${n}:${K()}`,email:`ocrmg-${n}-${tag}@example.invalid`});
const g1=person('group'),solo=person('solo');
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'OCRMG synthetic','OCRMG synthetic','OCRMG main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`ocrmg-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'OCRMG '+slug,schoolSlug:`ocrmg-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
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
const READS=[['read_organization_crm(text)','SELECT hon.read_organization_crm($1) r',null],['read_organization_crm_staff(text)','SELECT hon.read_organization_crm_staff($1) r',null],
 ['read_organization_crm_sops(text)','SELECT hon.read_organization_crm_sops($1) r',null],['read_organization_crm_transfers(text)','SELECT hon.read_organization_crm_transfers($1) r',null],
 ['read_organization_crm_students(text,jsonb)','SELECT hon.read_organization_crm_students($1,$2::jsonb) r',{schoolId:'SCHOOL',text:''}],['read_organization_crm_people(text,jsonb)','SELECT hon.read_organization_crm_people($1,$2::jsonb) r',{text:''}],
 ['read_organization_crm_calendar(text,jsonb)','SELECT hon.read_organization_crm_calendar($1,$2::jsonb) r',{from:'2026-12-07',to:'2026-12-13'}]];
const read=(who,org,school,[,sql,input])=>as(who,org,school,()=>call(sql,input===null?[who.subject]:[who.subject,JSON.stringify(input).replace('"SCHOOL"',JSON.stringify(school))]));
// A program create through the 0746 command: refused before anything is written when access is off.
const create=(who,org,school,name)=>as(who,org,school,req=>call('SELECT hon.manage_organization_crm_item($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify({operation:'CREATE',kind:'PROGRAM',mode:'STARTING_POINT',sendToNewLocations:false,content:{name,description:null,minimumAgeMonths:null,maximumAgeMonths:null},schoolIds:'ALL'}),K(),req,K()]));
const revoke=inv=>call("SELECT hon.manage_school_owner_invitation($1,'REVOKE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({invitationId:inv.invitationId}),K()]);


await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 assert.equal((await q("SELECT has_function_privilege('public','hon.require_organization_crm_actor(text)'::regprocedure,'EXECUTE') ok"))[0].ok,false);
 assert.equal((await q("SELECT has_function_privilege($1,'hon.require_organization_crm_actor(text)'::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE]))[0].ok,false);
 assert.match((await q("SELECT prosrc FROM pg_proc WHERE oid='hon.require_organization_crm_actor(text)'::regprocedure"))[0].prosrc,/saas_entitlement_json/);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 assert(canonical.includes("('hon.require_organization_crm_actor(text)','224c158fb0cad7df5bdf8a64e2015bef'"),'011 pins the 0774 body');
 for(const [sig] of READS) assert.match((await q(`SELECT prosrc FROM pg_proc WHERE oid='hon.${sig}'::regprocedure`))[0].prosrc,/require_organization_crm_actor/,sig);
 pass('the shared group-owner check carries the paid-access rule, stays private, and every group read goes through it');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRMG synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRMG synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId;await add(org,'west');
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 const items=async()=>Number((await q('SELECT count(*) n FROM hon.organization_crm_items WHERE organization_id=$1',[org]))[0].n);

 // ---------- in effect ----------
 for(const r of READS) assert.ok(await read(g1,org,down,r),r[0]);
 await create(g1,org,down,'OCRMG Kids');assert.equal(await items(),1);
 pass('with paid access in effect the group owner reads every area and can send');

 // ---------- not in effect ----------
 const states=[["status='SUSPENDED'",'suspended'],["status='ACTIVE',effective_until=clock_timestamp()-interval '1 second'",'expired'],["status='ACTIVE',effective_from=clock_timestamp()+interval '1 day',effective_until=NULL",'not started']];
 for(const [set,label] of states){
  await q(`UPDATE hon.organization_entitlements SET ${set} WHERE organization_id=$1`,[org]);
  for(const r of READS) await deny(read(g1,org,down,r),'42501',/ORGANIZATION_CRM_FORBIDDEN/);
  await deny(create(g1,org,down,'OCRMG '+label),'42501',/ORGANIZATION_CRM_FORBIDDEN/);
  assert.equal(await items(),1,label+': nothing written');
 }
 pass('suspended, expired or not-yet-started access refuses every read and every command; nothing is written');

 // ---------- restored ----------
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[org]);
 for(const r of READS) assert.ok(await read(g1,org,down,r),r[0]);
 await create(g1,org,down,'OCRMG Teens');assert.equal(await items(),2);
 pass('restoring paid access (or an HQ access exception) restores the group owner');
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
console.log(`Organization CRM paid-access gate proof passed: ${groups} groups.`);
