// Organization CRM (0746) integrity proof, TEST MODE, disposable Champions Club database only. Owner (David, 2026-12-05):
// School CRM runs one location, Organization CRM sits over a group's locations, HON HQ is HON's. A live group owner (0745)
// keeps a library of programs and sends them to locations as LOCKED or STARTING_POINT. Through the restricted runtime role it
// proves: four private FORCE RLS tables and exactly four runtime entry points; only a live group owner reaches Organization
// CRM; CREATE sends to every location, links a same-name program instead of duplicating it; a LOCKED program cannot be
// changed or archived at the location (its order can) and group updates reach every location; a location's change to a
// STARTING_POINT program keeps its copy and shows a newer version it can take; a location added later gets items marked for
// new locations; STOP detaches every location; replay, key reuse, stale revision and bad input are refused without effects;
// an ended group owner is refused; the canonical 011 section passes.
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
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`ocrm-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:ocrm:${n}:${K()}`,email:`ocrm-${n}-${tag}@example.invalid`});
const g1=person('group'),solo=person('solo');
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'OCRM synthetic','OCRM synthetic','OCRM main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`ocrm-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'OCRM '+slug,schoolSlug:`ocrm-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
const invite=async(school,who,extra={})=>{const tokenHash=hex();const x=await call("SELECT hon.manage_school_owner_invitation($1,'INVITE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({schoolId:school,email:who.email,tokenHash,ttlHours:24,...extra}),K()]);return {...x,tokenHash};};
const accept=(inv,who)=>call('SELECT hon.accept_school_owner_invitation($1,$2,$3::jsonb,$4) r',[who.subject,who.email,JSON.stringify({invitationId:inv.invitationId,tokenHash:inv.tokenHash,confirmation:'ACCEPT_SCHOOL_OWNER_INVITATION'}),K()]);
const revoke=inv=>call("SELECT hon.manage_school_owner_invitation($1,'REVOKE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({invitationId:inv.invitationId}),K()]);
const principalOf=async who=>(await q('SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject=$1',[who.subject]))[0].id;

// Run work as a signed-in human at one school, through the runtime role; commits unless the work throws.
const as=async(who,org,school,work)=>{
  await rt.query('BEGIN');
  try{
    await rt.query(`SELECT set_config('app.hon_organization_id',$1,true),set_config('app.hon_school_id',$2,true),set_config('app.hon_principal_id',$3,true),
      set_config('app.hon_principal_type','HUMAN_USER',true),set_config('app.hon_request_id',$4,true),set_config('app.hon_source','HUMAN_UI',true),
      set_config('app.hon_external_subject',$5,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)`,
      [org,school,who.principal,K(),who.subject]);
    const out=await work();await rt.query('COMMIT');return out;
  }catch(e){await rt.query('ROLLBACK');throw e;}
};
const read=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_organization_crm($1) r',[who.subject]));
const manage=(who,org,school,input,key=K())=>as(who,org,school,()=>call('SELECT hon.manage_organization_crm_item($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,K(),K()]));
const schoolPrograms=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_school_organization_programs($1) r',[who.subject]));
const take=(who,org,school,program)=>as(who,org,school,()=>call('SELECT hon.take_organization_program_update($1,$2,$3,$4) r',[who.subject,program,K(),K()]));
const program=async(school,name)=>(await q('SELECT id,name,description,minimum_age_months min,maximum_age_months max,status::text status,version FROM hon.programs WHERE school_id=$1 AND name=$2',[school,name]))[0];
const content=(name,description,min=null,max=null)=>({name,description,minimumAgeMonths:min,maximumAgeMonths:max});

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const t of ['organization_crm_items','organization_crm_item_versions','organization_crm_deliveries','organization_crm_requests']){
  const r=(await q(`SELECT c.relrowsecurity rls,c.relforcerowsecurity f,has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE') any FROM pg_class c WHERE c.oid=$2::regclass`,[CHAMPIONS_RUNTIME_ROLE,'hon.'+t]))[0];
  assert.deepEqual(r,{rls:true,f:true,any:false},t);
 }
 const entry=['read_organization_crm(text)','manage_organization_crm_item(text,jsonb,uuid,uuid,uuid)','read_school_organization_programs(text)','take_organization_program_update(text,uuid,uuid,uuid)'];
 const helpers=['guard_organization_crm_history()','organization_crm_human(text)','require_organization_crm_actor(text)','organization_crm_program_manager(text)',
  'organization_crm_program_content(jsonb)','organization_crm_deliver_program(uuid,uuid,uuid,uuid,uuid,boolean)','organization_crm_item_json(uuid)',
  'guard_organization_crm_program()','organization_crm_new_location()'];
 for(const f of entry)assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 for(const f of helpers)assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,false,f);
 assert.equal((await q("SELECT has_column_privilege($1,'hon.programs','organization_sync_seq','UPDATE') ok",[CHAMPIONS_RUNTIME_ROLE]))[0].ok,false);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const section=canonical.slice(canonical.indexOf('-- Organization CRM exact verification (0746)'),canonical.indexOf('-- End Organization CRM exact verification.'));
 assert(section.length>500);await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('four private FORCE RLS tables; exactly four runtime entry points, every helper private; the sync column is not runtime-writable; the canonical 011 section passes');

 // ---------- setup: one organization with three locations, a group owner and a per-school owner ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRM synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRM synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision(),B=await provision();
 for(const o of [A,B])await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[o.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 await q("INSERT INTO hon.programs(organization_id,school_id,name,description) VALUES($1,$2,'Adult BJJ','West local text')",[org,west]);

 // ---------- access ----------
 const home=await read(g1,org,west);
 assert.deepEqual(Object.keys(home).sort(),['items','locations','organizationId','organizationName']);
 assert.deepEqual(home.locations.map(l=>l.schoolId).sort(),[down,west,north].sort());
 assert.deepEqual(home.items,[]);
 await deny(read(solo,org,north),'42501',/ORGANIZATION_CRM_FORBIDDEN/);
 await deny(read(g1,B.organizationId,B.schoolId),'42501');
 await deny(read({...g1,subject:g1.subject+'x'},org,west),'42501');
 await deny(as(g1,org,west,()=>call('SELECT hon.read_organization_crm($1) r',[solo.subject])),'42501');
 pass('only a live group owner reaches Organization CRM: a per-school owner, another organization and a mismatched subject are refused');

 // ---------- create + send ----------
 const tigers=await manage(g1,org,down,{operation:'CREATE',kind:'PROGRAM',mode:'STARTING_POINT',sendToNewLocations:true,content:content('Little Tigers','Ages 4-6',48,83),schoolIds:'ALL'});
 assert.equal(tigers.replayed,false);
 assert.deepEqual(tigers.locations.map(l=>l.result),['CREATED','CREATED','CREATED']);
 for(const s of [down,west,north]){const p=await program(s,'Little Tigers');assert.deepEqual([p.description,p.min,p.max,p.status],['Ages 4-6',48,83,'DRAFT'],s);}
 const bjjKey=K();const bjjInput={operation:'CREATE',kind:'PROGRAM',mode:'LOCKED',sendToNewLocations:false,content:content('Adult BJJ','Group standard',192,null),schoolIds:[down,west.toUpperCase()]};
 const bjj=await manage(g1,org,down,bjjInput,bjjKey);
 const byLoc=Object.fromEntries(bjj.locations.map(l=>[l.schoolId,l.result]));
 assert.deepEqual(byLoc,{[down]:'CREATED',[west]:'LINKED'});
 assert.equal((await program(west,'Adult BJJ')).description,'Group standard','LOCKED link overwrites the local copy');
 assert.equal((await q("SELECT count(*)::int n FROM hon.programs WHERE school_id=$1 AND name='Adult BJJ'",[west]))[0].n,1,'linked, not duplicated');
 assert.equal(await program(north,'Adult BJJ'),undefined);
 pass('CREATE sends to all or chosen locations; a same-name program is linked (LOCKED overwrites it), never duplicated; unchosen locations untouched');

 // ---------- replay, key reuse, conflicts, input ----------
 const again=await manage(g1,org,down,bjjInput,bjjKey);
 assert.equal(again.replayed,true);assert.equal(again.item.itemId,bjj.item.itemId);
 assert.equal((await q('SELECT count(*)::int n FROM hon.organization_crm_items WHERE organization_id=$1',[org]))[0].n,2);
 await deny(manage(g1,org,down,{...bjjInput,mode:'STARTING_POINT'},bjjKey),'23505',/KEY_REUSED/);
 await deny(manage(g1,org,down,{...bjjInput,schoolIds:[]}),'23505',/NAME_EXISTS/);
 await deny(manage(g1,org,down,{...bjjInput,content:content('X','y'),schoolIds:[B.schoolId]}),'22023',/LOCATION_NOT_FOUND/);
 for(const bad of [{...bjjInput,kind:'PLAN'},{...bjjInput,mode:'OPEN'},{...bjjInput,extra:1},{...bjjInput,content:content('','x')},
   {...bjjInput,content:content('Ok','x',100,50)},{...bjjInput,content:{name:'Ok'}},{...bjjInput,sendToNewLocations:'yes'},{...bjjInput,schoolIds:['nope']}])
  await deny(manage(g1,org,down,bad),'22023');
 await deny(manage(g1,org,down,{operation:'UPDATE',itemId:bjj.item.itemId,expectedRevision:9,content:content('Adult BJJ','v2',192,null)}),'40001');
 await deny(manage(solo,org,north,{operation:'STOP',itemId:bjj.item.itemId,expectedRevision:1}),'42501');
 pass('exact replay returns the first answer with no new rows; key reuse, duplicate name, foreign location, bad input, stale revision and a non-group owner are refused');

 // ---------- LOCKED at the location ----------
 const wb=await program(west,'Adult BJJ');
 await deny(as(solo,org,north,()=>rt.query("UPDATE hon.programs SET name='Hack' WHERE id=$1",[wb.id])).then(r=>{if(r.rowCount===0)throw Object.assign(new Error('rls'),{code:'42501'});}),'42501');
 const p1=g1;
 await deny(as(p1,org,west,()=>rt.query("UPDATE hon.programs SET description='local' , version=version+1 WHERE id=$1",[wb.id])),'42501',/ORGANIZATION_LOCKED/);
 await deny(as(p1,org,west,()=>rt.query("UPDATE hon.programs SET status='CANCELLED', archived_from_status=status WHERE id=$1",[wb.id])),'42501',/ORGANIZATION_LOCKED/);
 await as(p1,org,west,()=>rt.query('UPDATE hon.programs SET display_order=display_order+1, version=version+1 WHERE id=$1',[wb.id]));
 await deny(as(p1,org,west,()=>rt.query('UPDATE hon.programs SET organization_sync_seq=organization_sync_seq+1 WHERE id=$1',[wb.id])),'42501');
 const u1=await manage(g1,org,down,{operation:'UPDATE',itemId:bjj.item.itemId,expectedRevision:1,content:content('Adult BJJ','Group standard v2',192,null)});
 assert.deepEqual(u1.locations.map(l=>l.result),['UPDATED','UPDATED']);
 for(const s of [down,west])assert.equal((await program(s,'Adult BJJ')).description,'Group standard v2');
 assert.equal(u1.item.contentVersion,2);
 pass('a LOCKED program cannot be edited or archived at the location (its order can, the sync number cannot); a group update reaches every location at once');

 // ---------- STARTING_POINT ----------
 const nt=await program(north,'Little Tigers');
 await as(solo,org,north,()=>rt.query("UPDATE hon.programs SET description='North ages 5-7', version=version+1 WHERE id=$1",[nt.id]));
 const u2=await manage(g1,org,down,{operation:'UPDATE',itemId:tigers.item.itemId,expectedRevision:1,content:content('Little Tigers','Ages 4-7',48,95)});
 const r2=Object.fromEntries(u2.locations.map(l=>[l.schoolId,l.result]));
 assert.deepEqual(r2,{[down]:'UPDATED',[west]:'UPDATED',[north]:'NEWER_VERSION_WAITING'});
 assert.equal((await program(north,'Little Tigers')).description,'North ages 5-7','the location keeps its change');
 const atNorth=(await schoolPrograms(solo,org,north)).programs.find(p=>p.programId===nt.id);
 assert.deepEqual([atNorth.mode,atNorth.localChanged,atNorth.newerVersion,atNorth.latestVersion],['STARTING_POINT',true,true,2]);
 await deny(take(solo,org,north,(await program(west,'Adult BJJ')).id),'P0002');
 const taken=await take(solo,org,north,nt.id);
 assert.equal(taken.result,'UPDATED');
 assert.deepEqual([(await program(north,'Little Tigers')).description,(await program(north,'Little Tigers')).max],['Ages 4-7',95]);
 const after=(await schoolPrograms(solo,org,north)).programs.find(p=>p.programId===nt.id);
 assert.deepEqual([after.localChanged,after.newerVersion],[false,false]);
 const st=(await read(g1,org,down)).items.find(i=>i.itemId===tigers.item.itemId).deliveries.map(d=>d.state);
 assert.deepEqual(st,['CURRENT','CURRENT','CURRENT']);
 pass('a location change to a STARTING_POINT program is kept and marks it changed; the group update waits there as a newer version the location can take');

 // ---------- new location ----------
 const east=(await add(org,'east')).schoolId;
 assert.equal((await program(east,'Little Tigers')).description,'Ages 4-7');
 assert.equal(await program(east,'Adult BJJ'),undefined,'not marked for new locations');
 pass('a location added later gets every item marked for new locations, at the newest version, and nothing else');

 // ---------- stop ----------
 const rev=(await read(g1,org,down)).items.find(i=>i.itemId===bjj.item.itemId).revision;
 const stop=await manage(g1,org,down,{operation:'STOP',itemId:bjj.item.itemId,expectedRevision:rev});
 assert.equal(stop.item.status,'STOPPED');assert(stop.item.deliveries.every(d=>d.state==='DETACHED'));
 await as(p1,org,west,()=>rt.query("UPDATE hon.programs SET description='West own now', version=version+1 WHERE id=$1",[wb.id]));
 assert.equal((await program(west,'Adult BJJ')).description,'West own now');
 await deny(manage(g1,org,down,{operation:'SEND',itemId:bjj.item.itemId,expectedRevision:stop.item.revision,schoolIds:[north]}),'22023',/STOPPED/);
 pass('STOP detaches every location: each keeps its program as its own and can change it; a stopped item cannot be sent again');

 // ---------- history and ended group owner ----------
 await deny(admin.query('UPDATE hon.organization_crm_item_versions SET content=content'),'42501');
 await deny(admin.query('DELETE FROM hon.organization_crm_requests'),'42501');
 await revoke(grp);
 await deny(read(g1,org,down),'42501');
 pass('content versions and request receipts are immutable; once the group invitation is revoked Organization CRM is refused');
 console.log(`Organization CRM proof passed: ${groups} groups.`);
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
