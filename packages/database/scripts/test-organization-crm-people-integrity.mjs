// Organization CRM people and leads across every location (0772) integrity proof, TEST MODE, disposable Champions Club database only.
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
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM PEOPLE ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`ocrmp-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:ocrmp:${n}:${K()}`,email:`ocrmp-${n}-${tag}@example.invalid`});
const g1=person('group'),solo=person('solo');
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'OCRMP synthetic','OCRMP synthetic','OCRMP main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`ocrmp-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'OCRMP '+slug,schoolSlug:`ocrmp-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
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
const search=(who,org,school,input)=>as(who,org,school,()=>call('SELECT hon.read_organization_crm_people($1,$2::jsonb) r',[who.subject,JSON.stringify(input)]));
const revoke=inv=>call("SELECT hon.manage_school_owner_invitation($1,'REVOKE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({invitationId:inv.invitationId}),K()]);

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 assert.equal((await q("SELECT has_function_privilege($1,'hon.read_organization_crm_people(text,jsonb)'::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE]))[0].ok,true);
 assert.equal((await q("SELECT provolatile v, prosecdef d FROM pg_proc WHERE oid='hon.read_organization_crm_people(text,jsonb)'::regprocedure"))[0].v,'s');
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const [a,b]=['-- Organization CRM people and leads search exact verification (0772)','-- End Organization CRM people and leads search exact verification.'];
 const section=canonical.slice(canonical.indexOf(a),canonical.indexOf(b));assert(section.length>200);await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('one stable read-only runtime entry point; the canonical 011 section passes');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRMP synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRMP synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 const B=await provision();
 const P=async(o,school,given,family,email,phone)=>(await q("INSERT INTO hon.people(organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",[o,school,given,family,email,phone]))[0].id;
 const mom=await P(org,down,'Rosa','Lopez',`rosa-${tag}@example.invalid`,null),kid=await P(org,down,'Mia','Lopez',null,null);
 const fam=(await q("INSERT INTO hon.families(organization_id,school_id,display_name) VALUES($1,$2,'Lopez family') RETURNING id",[org,down]))[0].id;
 await q("INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role,is_billing_contact) VALUES($1,$2,$3,$4,'GUARDIAN',true),($1,$2,$3,$5,'STUDENT',false)",[org,down,fam,mom,kid]);
 await q("INSERT INTO hon.student_profiles(organization_id,school_id,person_id,primary_family_id,birth_date) VALUES($1,$2,$3,$4,'2016-04-02')",[org,down,kid,fam]);
 const pipe=async school=>{const p=K(),st=K();await q("INSERT INTO hon.crm_pipelines(id,organization_id,school_id,name) VALUES($1,$2,$3,'OCRMP pipeline')",[p,org,school]);
  await q("INSERT INTO hon.crm_pipeline_stages(id,organization_id,school_id,pipeline_id,name,position) VALUES($1,$2,$3,$4,'New',1)",[st,org,school,p]);return {p,st};};
 const lead=async(school,pl,person,status,follow)=>(await q("INSERT INTO hon.crm_leads(organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,status,source_code,next_follow_up_at) VALUES($1,$2,$3,$4,$5,$6,'OCRMP',$7) RETURNING id",[org,school,person,pl.p,pl.st,status,follow]))[0].id;
 const wp=await pipe(west),np=await pipe(north);
 const ana=await P(org,west,'Ana','Kim',null,'+15555550101'),old=await P(org,west,'Ben','Miro',null,null),nor=await P(org,north,'Mio','Park',null,null);
 const lAna=await lead(west,wp,ana,'OPEN',new Date(Date.now()+86400000).toISOString()),lOld=await lead(west,wp,old,'WON',null),lNor=await lead(north,np,nor,'OPEN',null);
 // Another organization and an archived location are never searched.
 await P(B.organizationId,B.schoolId,'Mia','Outsider',null,null);
 const gone=(await add(org,'gone')).schoolId;await P(org,gone,'Mia','Gone',null,null);
 await q("UPDATE hon.schools SET status='SUSPENDED' WHERE id=$1",[gone]);

 // ---------- search ----------
 const r=await search(g1,org,down,{text:'mi'});
 assert.deepEqual(r.people.map(x=>`${x.givenName} ${x.familyName}`),['Mia Lopez','Ben Miro','Mio Park']);
 const mia=r.people.find(x=>x.personId===kid);
 assert.deepEqual([mia.schoolId,mia.student,mia.guardian,mia.lead],[down,true,false,false]);
 assert.equal(r.people.find(x=>x.personId===nor).lead,true);
 assert.equal(r.people.find(x=>x.personId===old).lead,false,'a WON lead is not open');
 assert.deepEqual(r.leads.map(x=>x.leadId),[lNor]);
 const all=await search(g1,org,down,{text:''});
 assert.deepEqual(all.leads.map(x=>x.leadId),[lAna,lNor],'open leads only, the next follow-up first');
 assert.equal(all.leads[0].schoolName,'OCRMP west');
 assert.deepEqual(Object.fromEntries(all.leadCounts.map(x=>[x.schoolId,x.open])),{[down]:0,[west]:1,[north]:1});
 assert(!all.people.some(x=>/Outsider|Gone/.test(x.familyName)));
 assert.equal((await search(g1,org,west,{text:'ROSA-'+tag})).people[0].guardian,true,'email, any case');
 assert.equal((await search(g1,org,north,{text:'5555550101'})).people[0].personId,ana,'phone');
 for(const x of [...all.people,...all.leads]) for(const k of ['birthDate','notes','address']) assert(!(k in x));
 pass('a group owner finds people (student, guardian and open-lead flags) and open leads at every active location by name, email or phone; never another organization or an inactive location');

 // ---------- limits ----------
 for(let i=0;i<55;i++) await P(org,north,'Zed',`Zulu${String(i).padStart(2,'0')}`,null,null);
 const many=await search(g1,org,down,{text:'zed'});
 assert.equal(many.people.length,50);assert.equal(many.people[0].familyName,'Zulu00');
 pass('at most 50 people, in name order');

 // ---------- refused ----------
 for(const bad of [{},{text:1},{text:'x'.repeat(81)},{text:'a',schoolId:down},null,[]]) await deny(search(g1,org,down,bad),'22023',/PEOPLE_INVALID/);
 await deny(search(solo,org,north,{text:''}),'42501');
 // A suspended group (no paid access in effect) is refused, like its School CRM; restoring access restores the read.
 await q("UPDATE hon.organization_entitlements SET status='SUSPENDED' WHERE organization_id=$1",[org]);
 await deny(search(g1,org,down,{text:''}),'42501',/ORGANIZATION_CRM_FORBIDDEN/);
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_until=clock_timestamp()-interval '1 second' WHERE organization_id=$1",[org]);
 await deny(search(g1,org,down,{text:''}),'42501',/ORGANIZATION_CRM_FORBIDDEN/);
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_until=NULL WHERE organization_id=$1",[org]);
 assert.equal((await search(g1,org,down,{text:''})).leads.length,2);
 await revoke(grp);
 await deny(search(g1,org,down,{text:''}),'42501');
 pass('bad input refused; a location owner who is not the group owner, a group without paid access in effect and an ended group owner are refused');
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
console.log(`Organization CRM people proof passed: ${groups} groups.`);
