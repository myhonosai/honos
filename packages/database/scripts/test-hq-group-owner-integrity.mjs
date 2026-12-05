// HQ group owner (0745) integrity proof, TEST MODE, disposable Champions Club database only. Owner (David, 2026-12-05):
// one invitation makes an owner of every location, and locations added later include that owner. Through the restricted
// runtime role it proves: no new runtime entry point and the two new tables are private with FORCE RLS; a GROUP invitation
// accepted once gives OWNER grants at every active location (each passes the 0332 per-location report check) and keeps a
// membership; a location added later includes the group owner (primary there); revoking the group invitation ends every
// group grant but keeps a separate per-school grant; a second pending GROUP invitation and a bad scope are refused; a
// per-school invitation without scope works exactly as before and never makes a group owner; the canonical 011 section passes.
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
const deny=(p,code)=>assert.rejects(p,e=>{assert.equal(e.code,code,e.stack);return true;});
const hex=()=>randomBytes(32).toString('hex');
let groups=0;const pass=n=>console.log(`PASS HQ GROUP OWNER ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`grp-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:grp:${n}:${K()}`,email:`grp-${n}-${tag}@example.invalid`});
const g1=person('one'),solo=person('solo');
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'Group synthetic','Group synthetic','Group main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`grp-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'Group '+slug,schoolSlug:`grp-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
const invite=async(school,who,extra={})=>{const tokenHash=hex();const x=await call("SELECT hon.manage_school_owner_invitation($1,'INVITE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({schoolId:school,email:who.email,tokenHash,ttlHours:24,...extra}),K()]);return {...x,tokenHash};};
const accept=(inv,who)=>call('SELECT hon.accept_school_owner_invitation($1,$2,$3::jsonb,$4) r',[who.subject,who.email,JSON.stringify({invitationId:inv.invitationId,tokenHash:inv.tokenHash,confirmation:'ACCEPT_SCHOOL_OWNER_INVITATION'}),K()]);
const revoke=inv=>call("SELECT hon.manage_school_owner_invitation($1,'REVOKE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({invitationId:inv.invitationId}),K()]);
const principalOf=async who=>(await q('SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject=$1',[who.subject]))[0].id;
const liveOwnerAt=async(principal,school)=>(await q(`SELECT count(*)::int n FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.code='OWNER'
  WHERE g.principal_id=$1 AND g.school_id=$2 AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())`,[principal,school]))[0].n;
const reports=async(principal,org,school)=>(await q('SELECT hon.school_reports_location_allowed($1,$2,$3) ok',[principal,org,school]))[0].ok;

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const t of ['organization_group_owners','organization_group_owner_grants']){
  const r=(await q(`SELECT c.relrowsecurity rls,c.relforcerowsecurity f,has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE') any FROM pg_class c WHERE c.oid=$2::regclass`,[CHAMPIONS_RUNTIME_ROLE,'hon.'+t]))[0];
  assert.deepEqual(r,{rls:true,f:true,any:false},t);
 }
 assert.equal((await q("SELECT has_function_privilege($1,'hon.guard_organization_group_owner()','EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE]))[0].ok,false);
 for(const f of ['manage_school_owner_invitation(text,text,jsonb,uuid)','accept_school_owner_invitation(text,text,jsonb,uuid)','add_school_location_from_hq_human(text,uuid,uuid,jsonb,text,uuid,uuid)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const section=canonical.slice(canonical.indexOf('-- HQ school locations exact verification (0737)'),canonical.indexOf('-- End HQ school locations exact verification.'));
 assert(section.length>500);await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('two private FORCE RLS tables and a guard no API role can reach; the same three runtime entry points; the canonical 011 section passes');

 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Group synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','Group synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const west=await add(A.organizationId,'west'),north=await add(A.organizationId,'north');
 const schools=[A.schoolId,west.schoolId,north.schoolId];

 // ---------- input ----------
 await deny(invite(A.schoolId,g1,{scope:'SCHOOL'}),'22023');
 await deny(invite(A.schoolId,g1,{scope:'ORG'}),'22023');
 await deny(invite(A.schoolId,g1,{scope:7}),'22023');
 const before=(await q('SELECT count(*)::int n FROM hon.school_owner_invitations WHERE organization_id=$1',[A.organizationId]))[0].n;
 assert.equal(before,0);
 // An existing owner at North (per-school) must be told about a group invitation made at West (H-5).
 const s1=await invite(north.schoolId,solo);await accept(s1,solo);const ps=await principalOf(solo);
 const grp=await invite(west.schoolId,g1,{scope:'GROUP'});
 assert.equal((await q("SELECT count(*)::int n FROM hon.school_ownership_notices WHERE school_id=$1 AND kind='OWNER_INVITED' AND invitation_id=$2",[north.schoolId,grp.invitationId]))[0].n,1,'North owner told of the group invitation');
 assert.equal((await q("SELECT count(*)::int n FROM hon.school_ownership_notices WHERE school_id=$1 AND kind='OWNER_INVITED' AND invitation_id=$2",[A.schoolId,grp.invitationId]))[0].n,0,'no owner at Downtown, no notice');
 await deny(invite(north.schoolId,g1,{scope:'GROUP'}),'23505');
 assert.equal((await q('SELECT scope FROM hon.school_owner_invitations WHERE id=$1',[grp.invitationId]))[0].scope,'GROUP');
 pass('scope is optional and only GROUP is accepted; one live pending group invitation per organization and email; owners already at other locations are told when the group invitation is made');

 // ---------- accept ----------
 const receipt=await accept(grp,g1);
 assert.deepEqual(Object.keys(receipt).sort(),['accessGranted','accountStatus','aiCreditsGranted','billingActivated','invitationId','organizationId','schoolId']);
 assert.equal(receipt.schoolId,west.schoolId);
 const p1=await principalOf(g1);
 for(const s of schools){assert.equal(await liveOwnerAt(p1,s),1,s);assert.equal(await reports(p1,A.organizationId,s),true,s);}
 const member=(await q('SELECT id,ended_at FROM hon.organization_group_owners WHERE invitation_id=$1',[grp.invitationId]))[0];
 assert.equal(member.ended_at,null);
 assert.equal((await q('SELECT count(*)::int n FROM hon.organization_group_owner_grants WHERE group_owner_id=$1',[member.id]))[0].n,3);
 for(const s of schools)assert.notEqual((await q('SELECT hon.school_live_primary_grant($1,clock_timestamp()) g',[s]))[0].g,null,'primary at '+s);
 await deny(admin.query('UPDATE hon.organization_group_owner_grants SET school_id=school_id'),'42501');
 await deny(admin.query('DELETE FROM hon.organization_group_owners'),'42501');
 pass('one accepted group invitation: OWNER at all three locations, each passes the 0332 report check and has a primary owner; membership evidence is immutable');

 // ---------- later location ----------
 const south=await add(A.organizationId,'south');
 assert.deepEqual(Object.keys(south).sort(),['actorPrincipalId','locationCount','organizationId','replayed','schoolId','schoolName']);
 assert.equal(await liveOwnerAt(p1,south.schoolId),1);assert.equal(await reports(p1,A.organizationId,south.schoolId),true);
 const prim=(await q('SELECT g.principal_id p FROM hon.principal_role_grants g WHERE g.id=hon.school_live_primary_grant($1,clock_timestamp())',[south.schoolId]))[0].p;
 assert.equal(prim,p1);
 pass('a location HQ adds later includes the group owner, who is its primary owner; the location receipt is unchanged');

 // ---------- per-school path unchanged ----------
 assert.equal((await q('SELECT scope FROM hon.school_owner_invitations WHERE id=$1',[s1.invitationId]))[0].scope,'SCHOOL');
 assert.equal(await liveOwnerAt(ps,north.schoolId),1);assert.equal(await liveOwnerAt(ps,A.schoolId),0);
 assert.equal((await q('SELECT count(*)::int n FROM hon.organization_group_owners WHERE principal_id=$1',[ps]))[0].n,0);
 assert.equal((await q("SELECT count(*)::int n FROM hon.school_ownership_notices WHERE school_id=$1 AND kind='OWNER_ADDED'",[north.schoolId]))[0].n,1);
 pass('a per-school invitation without scope works as before: one location, no group membership, existing owners notified');

 // ---------- revoke ----------
 const own=await invite(A.schoolId,g1);await deny(accept(own,g1),'23514'); // already owner there via the group
 await revoke(own);
 await revoke(grp);
 for(const s of [...schools,south.schoolId]){assert.equal(await liveOwnerAt(p1,s),0,s);assert.equal(await reports(p1,A.organizationId,s),false,s);}
 assert.notEqual((await q('SELECT ended_at FROM hon.organization_group_owners WHERE id=$1',[member.id]))[0].ended_at,null);
 assert.equal(await liveOwnerAt(ps,north.schoolId),1,'separate per-school owner kept');
 const later=await add(A.organizationId,'east');assert.equal(await liveOwnerAt(p1,later.schoolId),0);
 pass('revoking the group invitation ends every group grant and the membership; a separate per-school owner is kept; new locations no longer include them');
 console.log(`HQ group owner proof passed: ${groups} groups.`);
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
