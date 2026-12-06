// Organization CRM SOPs (0751) integrity proof, TEST MODE, disposable Champions Club database only.
// Owner (David, 2026-12-05, standing approval): a location writes SOPs its staff read and acknowledge; a group owner sends LOCKED SOPs
// to locations and sees who has not acknowledged them.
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
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM SOP ${++groups}: ${n}`);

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

// A synthetic staff member with one custom role grant at a school (the owner stands in for the 0204 invite path).
const staffer=async(org,school,name,grantedBy)=>{
  const u=K(),p=K();
  await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)",[u,`oidc:ocrmp:${name}:${K()}`,`ocrmp-${name.toLowerCase().replace(/ /g,"-")}-${tag}@example.invalid`,name]);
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

const sopCmd=(who,org,school,input,key=K())=>as(who,org,school,()=>call('SELECT hon.manage_school_sop($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,K(),K()]));
const sops=(who,org,school,id=null)=>as(who,org,school,()=>call('SELECT hon.read_school_sops($1,$2) r',[who.subject,id]));
const ack=(who,org,school,id,version)=>as(who,org,school,()=>call('SELECT hon.acknowledge_school_sop($1,$2,$3,$4,$5) r',[who.subject,id,version,K(),K()]));
const item=(who,org,school,input,key=K())=>as(who,org,school,()=>call('SELECT hon.manage_organization_crm_item($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,K(),K()]));
const progress=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_organization_crm_sops($1) r',[who.subject]));
const subjectOf=async p=>(await q('SELECT u.external_subject s FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE p.id=$1',[p]))[0].s;
const asPerson=async p=>({principal:p,subject:await subjectOf(p)});

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const f of ['read_school_sops(text,uuid)','manage_school_sop(text,jsonb,uuid,uuid,uuid)','acknowledge_school_sop(text,uuid,integer,uuid,uuid)','read_organization_crm_sops(text)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 for(const f of ['guard_organization_crm_sop_mode()','school_sop_content(jsonb,text)','school_sop_write(uuid,uuid,uuid,jsonb,uuid,integer)','school_sop_current(uuid)',
  'school_sop_staff(uuid,uuid)','school_sop_can_manage(uuid)','school_sop_json(uuid,uuid,uuid[],boolean)','organization_crm_deliver_sop(uuid,uuid,uuid,uuid,uuid,boolean)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,false,f);
 for(const t of ['school_sops','school_sop_versions','school_sop_acknowledgements','school_sop_requests'])
  assert.equal((await q("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+t]))[0].ok,false,t);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const section=canonical.slice(canonical.indexOf('-- Organization CRM SOP exact verification (0751)'),canonical.indexOf('-- End Organization CRM SOP exact verification.'));
 assert(section.includes('manage_school_sop'));await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('four new runtime entry points, every SOP helper and all four new tables private; the canonical 011 section passes');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRMP synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRMP synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 const ana=await asPerson(await staffer(org,down,'Ana Synthetic',g1.principal)), cal=await asPerson(await staffer(org,west,'Cal Synthetic',g1.principal));
 const B=await provision(), out=await asPerson(await staffer(B.organizationId,B.schoolId,'Out Synthetic',g1.principal));
 assert.equal((await q("SELECT count(*)::int c FROM hon.role_permissions rp JOIN hon.roles r ON r.id=rp.role_id WHERE r.organization_id=$1 AND r.code='OWNER' AND rp.permission_code='sop.manage'",[org]))[0].c,1);

 // ---------- School CRM SOPs ----------
 const c1=await sopCmd(g1,org,down,{operation:'CREATE',title:'Closing checklist',category:'Front desk',body:'Lock the doors.\nTurn off the mats heater.'});
 const sop=c1.sop;assert.equal(sop.version,1);assert.equal(sop.status,'ACTIVE');assert.equal(sop.organization,null);
 const list=await sops(ana,org,down);
 assert.equal(list.canManage,false);assert.deepEqual(list.sops.map(x=>x.title),['Closing checklist']);
 assert.equal(list.sops[0].body,undefined,'the list has no text');assert.equal(list.sops[0].staffCount,undefined,'staff do not see counts');
 const one=await sops(ana,org,down,sop.sopId);
 assert.equal(one.sop.body,'Lock the doors.\nTurn off the mats heater.');assert.equal(one.sop.staff,undefined);assert.equal(one.sop.acknowledgedAt,null);
 await deny(sopCmd(ana,org,down,{operation:'CREATE',title:'Mine',category:'X',body:'y'}),'42501');
 const k1=await ack(ana,org,down,sop.sopId,1);assert.equal(k1.replayed,false);
 const k2=await ack(ana,org,down,sop.sopId,1);assert.equal(k2.replayed,true);assert.equal(k2.acknowledgedAt,k1.acknowledgedAt);
 await deny(ack(solo,org,down,sop.sopId,1),'42501'); // no live grant at this location: not one of its staff
 const mgr=await sops(g1,org,down,sop.sopId);
 assert.equal(mgr.canManage,true);
 assert.deepEqual(mgr.sop.staff.filter(x=>x.principalId===ana.principal).map(x=>Boolean(x.acknowledgedAt)),[true]);
 assert(mgr.sop.staff.some(x=>x.principalId===g1.principal&&x.acknowledgedAt===null));
 assert.equal(mgr.sop.acknowledgedCount,1);assert.equal(mgr.sop.staffCount,mgr.sop.staff.length);
 assert(!mgr.sop.staff.some(x=>x.principalId===cal.principal),'West staff are not Downtown staff');
 for(const bad of [{title:'',category:'X',body:'y'},{title:'T',category:'',body:'y'},{title:'T',category:'X',body:'  '},{title:'T\u0007',category:'X',body:'y'},
   {title:'x'.repeat(201),category:'X',body:'y'},{title:'T',category:'X',body:'y',extra:1},{title:'T',category:'X'}])
  await deny(sopCmd(g1,org,down,{operation:'CREATE',...bad}),'22023',/SOP_INVALID/);
 await deny(sopCmd(g1,org,down,{operation:'CREATE',title:'closing CHECKLIST',category:'X',body:'y'}),'23505',/SOP_TITLE_EXISTS/);
 const u1=await sopCmd(g1,org,down,{operation:'UPDATE',sopId:sop.sopId,expectedRevision:1,title:'Closing checklist',category:'Front desk',body:'Lock the doors.\nTurn off the heater.\nSet the alarm.'});
 assert.equal(u1.sop.version,2);assert.equal(u1.sop.revision,2);
 assert.equal((await sops(ana,org,down,sop.sopId)).sop.acknowledgedAt,null,'an edit asks everyone again');
 await deny(ack(ana,org,down,sop.sopId,1),'40001',/SOP_NOT_CURRENT/);
 await deny(sopCmd(g1,org,down,{operation:'UPDATE',sopId:sop.sopId,expectedRevision:1,title:'Closing checklist',category:'Front desk',body:'z'}),'40001');
 await deny(sopCmd(g1,org,down,{operation:'UPDATE',sopId:sop.sopId,expectedRevision:2,title:'Closing checklist',category:'Front desk',body:'Lock the doors.\nTurn off the heater.\nSet the alarm.'}),'22023',/SOP_NO_CHANGE/);
 const key=K(),ar=await sopCmd(g1,org,down,{operation:'ARCHIVE',sopId:sop.sopId,expectedRevision:2},key);
 const again=await sopCmd(g1,org,down,{operation:'ARCHIVE',sopId:sop.sopId,expectedRevision:2},key);
 assert.equal(again.replayed,true);assert.equal(again.sop.revision,ar.sop.revision);
 await deny(sopCmd(g1,org,down,{operation:'RESTORE',sopId:sop.sopId,expectedRevision:3},key),'23505',/SOP_KEY_REUSED/);
 assert.deepEqual((await sops(ana,org,down)).sops,[],'staff do not see archived SOPs');
 await deny(sops(ana,org,down,sop.sopId),'P0002');await deny(ack(ana,org,down,sop.sopId,2),'P0002');
 assert.equal((await sops(g1,org,down)).sops[0].status,'ARCHIVED');
 await sopCmd(g1,org,down,{operation:'RESTORE',sopId:sop.sopId,expectedRevision:3});
 await ack(ana,org,down,sop.sopId,2);
 await deny(sops(out,B.organizationId,B.schoolId,sop.sopId),'P0002');
 await deny(sops(g1,org,west,sop.sopId),'P0002'); // a SOP belongs to its location
 assert.equal((await q('SELECT count(*)::int c FROM hon.audit_events WHERE entity_id=$1',[sop.sopId]))[0].c>=6,true);
 pass('a location manager writes, edits (a new version everyone acknowledges again), archives and restores SOPs; staff read the list, the text and acknowledge the current version once; managers see who has; bad input, title clashes, stale revisions, no-change edits, reused keys and other locations are refused; replays write nothing');

 // ---------- group SOPs ----------
 const own=await sopCmd(g1,org,west,{operation:'CREATE',title:'Safety rules',category:'Mat',body:'Old west rules.'});
 await deny(item(g1,org,down,{operation:'CREATE',kind:'SOP',mode:'STARTING_POINT',sendToNewLocations:false,schoolIds:[down],content:{title:'Safety rules',category:'Mat',body:'x'}}),'22023');
 await deny(item(g1,org,down,{operation:'CREATE',kind:'SOP',mode:'LOCKED',sendToNewLocations:false,schoolIds:[down],content:{title:'Safety rules',category:'Mat'}}),'22023');
 await deny(item(solo,org,north,{operation:'CREATE',kind:'SOP',mode:'LOCKED',sendToNewLocations:false,schoolIds:[north],content:{title:'S',category:'M',body:'x'}}),'42501');
 const gi=await item(g1,org,down,{operation:'CREATE',kind:'SOP',mode:'LOCKED',sendToNewLocations:true,schoolIds:[down,west],content:{title:'Safety rules',category:'Mat',body:'Bow in. Check the mats.'}});
 const byId=Object.fromEntries(gi.locations.map(l=>[l.schoolId,l]));
 assert.equal(byId[down].result,'CREATED');assert.equal(byId[west].result,'LINKED');assert.equal(byId[west].sopId,own.sop.sopId);
 assert.deepEqual(gi.item.deliveries.map(d=>d.sopId).sort(),[byId[down].sopId,own.sop.sopId].sort());
 const westSop=(await sops(cal,org,west,own.sop.sopId)).sop;
 assert.equal(westSop.version,2);assert.equal(westSop.body,'Bow in. Check the mats.');assert.equal(westSop.organization.itemId,gi.item.itemId);assert.equal(westSop.organization.mode,'LOCKED');
 await deny(sopCmd(g1,org,west,{operation:'UPDATE',sopId:own.sop.sopId,expectedRevision:2,title:'Safety rules',category:'Mat',body:'mine'}),'42501',/ORGANIZATION_LOCKED/);
 await deny(sopCmd(g1,org,west,{operation:'ARCHIVE',sopId:own.sop.sopId,expectedRevision:2}),'42501',/ORGANIZATION_LOCKED/);
 await deny(item(g1,org,down,{operation:'CREATE',kind:'SOP',mode:'LOCKED',sendToNewLocations:false,schoolIds:[down],content:{title:'SAFETY RULES',category:'Mat',body:'x'}}),'23505');
 await ack(cal,org,west,own.sop.sopId,2);
 let pr=(await progress(g1,org,down)).sops.find(x=>x.itemId===gi.item.itemId);
 const pw=pr.locations.find(l=>l.schoolId===west),pd=pr.locations.find(l=>l.schoolId===down);
 assert.equal(pw.acknowledgedCount,1);assert(!pw.notAcknowledged.some(x=>x.principalId===cal.principal));assert.equal(pw.staffCount,pw.acknowledgedCount+pw.notAcknowledged.length);
 assert(pd.notAcknowledged.some(x=>x.name==='Ana Synthetic'));assert.equal(pr.locations.some(l=>l.schoolId===north),false);
 await deny(progress(solo,org,north),'42501');await deny(progress(ana,org,down),'42501');
 const gu=await item(g1,org,down,{operation:'UPDATE',itemId:gi.item.itemId,expectedRevision:gi.item.revision,content:{title:'Safety rules',category:'Mat',body:'Bow in. Check the mats. No jewelry.'}});
 assert.deepEqual(gu.locations.map(l=>l.result).sort(),['UPDATED','UPDATED']);
 assert.equal((await sops(cal,org,west,own.sop.sopId)).sop.version,3);
 pr=(await progress(g1,org,down)).sops.find(x=>x.itemId===gi.item.itemId);
 assert.equal(pr.locations.find(l=>l.schoolId===west).acknowledgedCount,0,'a group update asks everyone again');
 // A group rename onto a title another ACTIVE SOP already has at one location skips that location only (the version waits).
 await sopCmd(g1,org,west,{operation:'CREATE',title:'Mat rules',category:'Mat',body:'West own mat rules.'});
 const rn=await item(g1,org,down,{operation:'UPDATE',itemId:gi.item.itemId,expectedRevision:gu.item.revision,content:{title:'MAT RULES',category:'Mat',body:'Bow in. Check the mats. No jewelry.'}});
 const rnBy=Object.fromEntries(rn.locations.map(l=>[l.schoolId,l]));
 assert.equal(rnBy[down].result,'UPDATED');assert.equal(rnBy[west].result,'SKIPPED');assert.equal(rnBy[west].reason,'SOP_TITLE_EXISTS');
 assert.equal((await sops(cal,org,west,own.sop.sopId)).sop.title,'Safety rules');
 assert.equal(rn.item.deliveries.find(d=>d.schoolId===west).state,'NEWER_VERSION_WAITING');
 const back=await item(g1,org,down,{operation:'UPDATE',itemId:gi.item.itemId,expectedRevision:rn.item.revision,content:{title:'Safety rules',category:'Mat',body:'Bow in. Check the mats. No jewelry.'}});
 assert.deepEqual(back.locations.map(l=>l.result).sort(),['UPDATED','UPDATED']);
 assert.equal((await sops(cal,org,west,own.sop.sopId)).sop.version,3,'same text as the location already has: no new version');
 pass('a group owner writes a SOP once (always LOCKED) and sends it: created where missing, linked to a location SOP of the same title; School CRM cannot change or archive it; the group sees each location\'s current version, counts and who has not acknowledged; a group update is a new version everywhere; single-location owners and staff cannot use the group read');

 // ---------- new location, stop, isolation ----------
 const east=(await add(org,'east')).schoolId;
 const eastList=await sops(g1,org,east);
 assert.deepEqual(eastList.sops.map(x=>[x.title,x.version,x.organization?.itemId]),[['Safety rules',1,gi.item.itemId]]);
 const items=(await as(g1,org,down,()=>call('SELECT hon.read_organization_crm($1) r',[g1.subject]))).items;
 const cur=items.find(x=>x.itemId===gi.item.itemId);
 await item(g1,org,down,{operation:'STOP',itemId:cur.itemId,expectedRevision:cur.revision});
 const freed=await sopCmd(g1,org,west,{operation:'UPDATE',sopId:own.sop.sopId,expectedRevision:3,title:'Safety rules',category:'Mat',body:'West rules again.'});
 assert.equal(freed.sop.version,4);assert.equal(freed.sop.organization,null);
 assert.equal((await progress(g1,org,down)).sops.some(x=>x.itemId===gi.item.itemId),false);
 await deny(sops(out,B.organizationId,B.schoolId).then(r=>{if(r.sops.length)throw new Error('leak');throw Object.assign(new Error('empty'),{code:'OK'});}),'OK');
 await deny(q("UPDATE hon.school_sop_versions SET body='x' WHERE sop_id=$1",[own.sop.sopId]),'42501');
 await deny(q("DELETE FROM hon.school_sop_acknowledgements WHERE sop_id=$1",[own.sop.sopId]),'42501');
 pass('a new location gets the group SOPs marked for new locations; stopping a group SOP leaves each location its own editable copy; another organization sees none; versions and acknowledgements cannot be changed');
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
console.log(`Organization CRM SOP proof passed: ${groups} groups.`);
