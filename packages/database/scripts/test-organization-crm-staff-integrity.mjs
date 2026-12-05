// Organization CRM group staff and regional managers (0750) integrity proof, TEST MODE, disposable Champions Club database only.
// Owner (David, 2026-12-05, standing approval): a live group owner sees staff across locations, assigns a staff member to another
// location, ends staff grants, and keeps regions whose managers hold REGIONAL_MANAGER at each of the region's locations.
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
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM STAFF ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`ocrms-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:ocrms:${n}:${K()}`,email:`ocrms-${n}-${tag}@example.invalid`});
const g1=person('group'),solo=person('solo');
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'OCRMS synthetic','OCRMS synthetic','OCRMS main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`ocrms-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'OCRMS '+slug,schoolSlug:`ocrms-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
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
const manage=(who,org,school,input,key=K())=>as(who,org,school,()=>call('SELECT hon.manage_organization_crm_staff($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,K(),K()]));
const read=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_organization_crm_staff($1) r',[who.subject]));

// A synthetic staff member with one custom role grant at a school (the owner stands in for the 0204 invite path).
const staffer=async(org,school,name,grantedBy)=>{
  const u=K(),p=K();
  await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)",[u,`oidc:ocrms:${name}:${K()}`,`ocrms-${name.toLowerCase().replace(/ /g,"-")}-${tag}@example.invalid`,name]);
  await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER',$3)",[p,u,name]);
  await q("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id) VALUES($1,$2,$3,$4,$5)",[org,school,p,await deskRole(org,school),grantedBy]);
  return p;
};
const roles={};
const deskRole=async(org,school)=>{
  if(roles[school])return roles[school];
  const r=(await q("INSERT INTO hon.roles(organization_id,management_school_id,code,name) VALUES($1,$2,$3,'Front desk') RETURNING id",[org,school,'DESK_'+school.slice(0,8)]))[0].id;
  await q("INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,'school.view'),($1,$2,'people.read')",[r,org]);
  return roles[school]=r;
};
const can=async(p,org,school,perm='school.view')=>(await q('SELECT hon.principal_has_school_permission($1,$2,$3,$4) ok',[p,org,school,perm]))[0].ok;
const live=async(p,school)=>(await q("SELECT g.id,r.code FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id WHERE g.principal_id=$1 AND g.school_id=$2 AND g.revoked_at IS NULL AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp()) ORDER BY r.code",[p,school]));

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const f of ['read_organization_crm_staff(text)','manage_organization_crm_staff(text,jsonb,uuid,uuid,uuid)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 for(const f of ['organization_staff_member(uuid,uuid)','organization_regional_manager_role(uuid)','organization_regional_grant(uuid,uuid,uuid)',
  'organization_regional_end_grants(uuid,uuid,uuid)','organization_crm_staff_json(uuid,uuid)','organization_crm_staff_uuid(jsonb,text)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,false,f);
 for(const t of ['organization_regions','organization_region_locations','organization_regional_managers','organization_regional_manager_grants','organization_crm_staff_requests'])
  assert.equal((await q("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+t]))[0].ok,false,t);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const section=canonical.slice(canonical.indexOf('-- Organization CRM staff exact verification (0750)'),canonical.indexOf('-- End Organization CRM staff exact verification.'));
 assert(section.includes('manage_organization_crm_staff'));await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('two new runtime entry points, every staff and region helper and all five new tables private; the canonical 011 section passes');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRMS synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRMS synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 const ana=await staffer(org,down,'Ana Synthetic',g1.principal), ben=await staffer(org,west,'Ben Synthetic',g1.principal);
 const B=await provision(), outsider=await staffer(B.organizationId,B.schoolId,'Out Synthetic',g1.principal);
 const westDesk=await deskRole(org,west), northDesk=await deskRole(org,north);
 const ownerRole=(await q("SELECT id FROM hon.roles WHERE organization_id=$1 AND code='OWNER'",[org]))[0].id;

 // ---------- read + who may ----------
 const r0=await read(g1,org,down);
 assert.deepEqual(r0.locations.map(l=>l.schoolId).sort(),[down,west,north].sort());
 const anaRow=r0.people.find(p=>p.principalId===ana);
 assert.equal(anaRow.email,`ocrms-ana-synthetic-${tag}@example.invalid`);
 assert.deepEqual(anaRow.grants.map(x=>[x.schoolId,x.roleName,x.owner,x.regional]),[[down,'Front desk',false,false]]);
 assert(r0.people.find(p=>p.principalId===g1.principal).grants.every(x=>x.owner));
 assert(!r0.people.some(p=>p.principalId===outsider));
 assert(r0.roles.some(x=>x.schoolId===west&&x.roleId===westDesk));
 assert(!r0.roles.some(x=>x.roleId===ownerRole),'OWNER is never offered');
 await deny(read(solo,org,north),'42501');
 await deny(manage(solo,org,north,{operation:'ASSIGN',principalId:ana,schoolId:north,roleId:northDesk}),'42501');
 pass('a group owner reads every location, every staff member with each location role (owners flagged) and the roles each location offers; other organizations stay out; a single-location owner is refused');

 // ---------- assign + end ----------
 assert.equal(await can(ana,org,west),false);
 const a1=await manage(g1,org,down,{operation:'ASSIGN',principalId:ana,schoolId:west,roleId:westDesk});
 assert.equal(await can(ana,org,west),true,'Ana now works at West');
 assert.deepEqual(a1.staff.people.find(p=>p.principalId===ana).grants.map(x=>x.schoolId).sort(),[down,west].sort());
 await deny(manage(g1,org,down,{operation:'ASSIGN',principalId:ana,schoolId:west,roleId:westDesk}),'23505',/STAFF_EXISTS/);
 for(const bad of [{principalId:ana,schoolId:west,roleId:ownerRole},{principalId:ana,schoolId:west,roleId:northDesk},{principalId:outsider,schoolId:west,roleId:westDesk},
   {principalId:g1.principal,schoolId:west,roleId:westDesk},{principalId:hq.principal,schoolId:west,roleId:westDesk},{principalId:ana,schoolId:B.schoolId,roleId:westDesk},
   {principalId:'nope',schoolId:west,roleId:westDesk}])
  await deny(manage(g1,org,down,{operation:'ASSIGN',...bad}),'22023',/STAFF_INVALID/);
 await deny(manage(g1,org,down,{operation:'ASSIGN',principalId:ana,schoolId:west,roleId:westDesk,extra:1}),'22023');
 // A replay returns the first result and writes nothing.
 const key=K(),first=await manage(g1,org,down,{operation:'ASSIGN',principalId:ben,schoolId:north,roleId:northDesk},key);
 const count=async()=>(await q('SELECT count(*)::int c FROM hon.principal_role_grants WHERE organization_id=$1',[org]))[0].c, before=await count();
 const again=await manage(g1,org,down,{operation:'ASSIGN',principalId:ben,schoolId:north,roleId:northDesk},key);
 assert.equal(again.replayed,true);assert.equal(again.entityId,first.entityId);assert.equal(await count(),before);
 await deny(manage(g1,org,down,{operation:'END_GRANT',grantId:first.entityId},key),'23505',/KEY_REUSED/);
 await manage(g1,org,down,{operation:'END_GRANT',grantId:first.entityId});
 assert.equal(await can(ben,org,north),false);
 await deny(manage(g1,org,down,{operation:'END_GRANT',grantId:first.entityId}),'P0002');
 const ownerGrant=(await live(solo.principal,north))[0].id;
 await deny(manage(g1,org,down,{operation:'END_GRANT',grantId:ownerGrant}),'22023',/STAFF_INVALID/);
 // An owner END or role command in flight holds the IAM locks (0191/0745): the command is refused at once (55P03), never granted on it.
 await admin.query('BEGIN');
 try{
  await admin.query('LOCK TABLE hon.principal_role_grants, hon.organization_group_owners IN SHARE ROW EXCLUSIVE MODE');
  await deny(manage(g1,org,down,{operation:'ASSIGN',principalId:ben,schoolId:north,roleId:northDesk}),'55P03');
 }finally{await admin.query('ROLLBACK');}
 pass('ASSIGN gives an organization staff member a role another location offers (and so access there); duplicates, OWNER, a role of another location, outsiders, HQ, the owner themselves, another organization and bad input are refused; a replay writes nothing; END_GRANT ends a staff grant but never an owner grant; a command meeting an IAM change in flight is refused (55P03)');

 // ---------- regions + regional manager ----------
 const rc=await manage(g1,org,down,{operation:'REGION_CREATE',name:'South Bay',schoolIds:[down,west]});
 const region=rc.staff.regions.find(x=>x.name==='South Bay');
 assert.deepEqual(region.schoolIds,[down,west].sort());
 await deny(manage(g1,org,down,{operation:'REGION_CREATE',name:'south bay',schoolIds:[north]}),'23505');
 await deny(manage(g1,org,down,{operation:'REGION_CREATE',name:'Bad <b>',schoolIds:[north]}),'22023');
 await deny(manage(g1,org,down,{operation:'REGION_CREATE',name:'Elsewhere',schoolIds:[B.schoolId]}),'22023');
 const mk=await manage(g1,org,down,{operation:'MANAGER_ADD',regionId:region.regionId,principalId:ben});
 for(const s of [down,west]) assert(( await live(ben,s)).some(x=>x.code==='REGIONAL_MANAGER'),'regional grant at '+s);
 assert.equal((await live(ben,north)).length,0);
 assert.equal(await can(ben,org,down,'reporting.view'),true);
 assert.equal(await can(ben,org,down,'iam.staff_role.grant'),true);
 const rmPerms=(await q("SELECT permission_code FROM hon.role_permissions rp JOIN hon.roles r ON r.id=rp.role_id WHERE r.organization_id=$1 AND r.code='REGIONAL_MANAGER'",[org])).map(x=>x.permission_code);
 assert(rmPerms.length>10 && !rmPerms.some(c=>/^(hq|platform|system)\./.test(c)));
 assert.equal((await q("SELECT count(*)::int c FROM hon.role_permissions rp JOIN hon.permissions d ON d.code=rp.permission_code JOIN hon.roles r ON r.id=rp.role_id WHERE r.organization_id=$1 AND r.code='REGIONAL_MANAGER' AND NOT d.is_staff_assignable",[org]))[0].c,0,'nothing owner-only');
 await deny(manage(g1,org,down,{operation:'MANAGER_ADD',regionId:region.regionId,principalId:ben}),'23505');
 // The regional grant cannot be ended one by one, and School CRM cannot hand out the role.
 const rg=(await live(ben,down)).find(x=>x.code==='REGIONAL_MANAGER').id;
 await deny(manage(g1,org,down,{operation:'END_GRANT',grantId:rg}),'22023');
 const rmRole=(await q("SELECT id FROM hon.roles WHERE organization_id=$1 AND code='REGIONAL_MANAGER'",[org]))[0].id;
 for(const s of [down,west,north]) assert.equal((await q('SELECT hon.school_staff_role_grantable($1,$2,$3,$4) ok',[g1.principal,org,s,rmRole]))[0].ok,false);
 assert(!(await read(g1,org,down)).roles.some(x=>x.roleId===rmRole));
 // Moving the region: West leaves (its grant ends), North joins (granted); Down untouched.
 const v1=(await read(g1,org,down)).regions.find(x=>x.regionId===region.regionId).version;
 await deny(manage(g1,org,down,{operation:'REGION_UPDATE',regionId:region.regionId,expectedVersion:v1+1,name:'South Bay',schoolIds:[down,north]}),'40001');
 await deny(manage(g1,org,down,{operation:'REGION_UPDATE',regionId:region.regionId,expectedVersion:v1,name:'South Bay',schoolIds:[west,down]}),'22023',/NO_CHANGE/);
 await manage(g1,org,down,{operation:'REGION_UPDATE',regionId:region.regionId,expectedVersion:v1,name:'Bay Area',schoolIds:[down,north]});
 assert(!(await live(ben,west)).some(x=>x.code==='REGIONAL_MANAGER'),'West left the region');
 assert(( await live(ben,north)).some(x=>x.code==='REGIONAL_MANAGER'));
 assert.equal((await live(ben,down)).find(x=>x.code==='REGIONAL_MANAGER').id,rg,'kept location keeps its grant');
 assert.equal(await can(ben,org,west),true,'his own West grant stays');
 // Ending the manager ends every regional grant; a second region and ordinary grants stay.
 const r2=await manage(g1,org,down,{operation:'REGION_CREATE',name:'North County',schoolIds:[north]});
 const region2=r2.staff.regions.find(x=>x.name==='North County');
 await manage(g1,org,down,{operation:'MANAGER_ADD',regionId:region2.regionId,principalId:ben});
 await manage(g1,org,down,{operation:'MANAGER_END',managerId:mk.entityId});
 assert.deepEqual((await live(ben,down)).map(x=>x.code),[]);
 assert.deepEqual((await live(ben,north)).map(x=>x.code),['REGIONAL_MANAGER'],'the other region keeps its grant');
 await deny(manage(g1,org,down,{operation:'MANAGER_END',managerId:mk.entityId}),'P0002');
 const v2=(await read(g1,org,down)).regions.find(x=>x.regionId===region2.regionId).version;
 await manage(g1,org,down,{operation:'REGION_END',regionId:region2.regionId,expectedVersion:v2});
 assert.deepEqual((await live(ben,north)).map(x=>x.code),[]);
 assert.equal(await can(ben,org,west),true);
 assert.equal((await read(g1,org,down)).regions.some(x=>x.regionId===region2.regionId),false);
 pass('a region of two locations makes its manager REGIONAL_MANAGER at both (staff-assignable permissions only, never grantable from School CRM nor ended one by one); moving the region ends and grants by location; ending the manager or the region ends only that region\'s grants and keeps ordinary grants');
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
console.log(`Organization CRM staff proof passed: ${groups} groups.`);
