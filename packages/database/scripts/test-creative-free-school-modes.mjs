import { CHAMPIONS_OWNER_ROLE, CHAMPIONS_RUNTIME_ROLE, championsProofTargets, verifyChampionsProofConnection } from './champions-proof-target.mjs';
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
// 0726 Creative Studio on free-access schools: the HQ owner sets OFF / HQ_CREDITS / HON_OWN per exception school.
// Real database, restricted runtime role for the ACL and the HQ command/read; every spend path runs inside a rolled-back
// owner transaction (program switched on, synthetic rates and provider row only there). No provider, payment or AI call.
// DISPOSABLE DATABASE ONLY. Each check runs on its own so one failure never hides another.
await import('./test-champions-proof-target.mjs');
const targets=championsProofTargets(process.env);
if(Object.keys(process.env).some(key=>/^(?:OPENAI|ANTHROPIC|OPENROUTER|DIRECT_LLM_API|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS|HEYGEN|HIGGSFIELD|ZERNIO|META|GOOGLE|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER))(?:_|$)/i.test(key)))throw new Error('Provider credentials/execution switches are forbidden.');
const admin=new pg.Client(targets.owner),restricted=new pg.Client(targets.runtime);
const K=()=>randomUUID();
const humans=Object.fromEntries(['owner','billing','staff','staff2'].map(k=>[k,{id:randomUUID(),user:randomUUID(),subject:`cfs-${k}-${randomUUID()}`}]));
const H=k=>humans[k].subject,P=k=>humans[k].id;
// Org A: one school on a live HQ access exception and a second school (A2) without one. Org B: a school with no exception.
const S={orgA:randomUUID(),A:randomUUID(),A2:randomUUID(),orgB:randomUUID(),B:randomUUID(),exception:randomUUID(),roleA:randomUUID(),roleB:randomUUID()};
const row=async(sql,params)=>(await admin.query(sql,params)).rows[0];
// Inside a rolled-back owner transaction: each call under its own savepoint, so an expected refusal never aborts the rest.
const one=async(sql,params)=>{await admin.query('SAVEPOINT q');try{const r=(await admin.query(sql,params)).rows[0].r;await admin.query('RELEASE SAVEPOINT q');return r;}
 catch(e){await admin.query('ROLLBACK TO SAVEPOINT q');throw e;}};
const rt=async(sql,params)=>(await restricted.query(sql,params)).rows[0].r;
const code=c=>e=>{assert.ok(String(e.message).includes(c)||e.code===c,`${c} expected, got ${e.code} ${e.message}`);return true;};
const refuse=(p,c)=>assert.rejects(p,code(c));
const results=[];
async function check(id,title,fn){try{await fn();results.push([id,'PASS']);console.log(`PASS ${id}: ${title}`);}catch(e){results.push([id,'FAIL']);console.error(`FAIL ${id}: ${title}\n`,e);}}
const evidence=['saas_creative_free_school_commands','saas_creative_free_schools'];

async function cleanup(){
 await admin.query('ROLLBACK').catch(()=>{});
 await admin.query('BEGIN');try{
  for(const t of [...evidence,'saas_access_exceptions'])await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
  for(const t of evidence)await admin.query(`DELETE FROM hon.${t} WHERE organization_id=ANY($1::uuid[])`,[[S.orgA,S.orgB]]);
  await admin.query('DELETE FROM hon.saas_access_exceptions WHERE organization_id=ANY($1::uuid[])',[[S.orgA,S.orgB]]);
  for(const t of [...evidence,'saas_access_exceptions'])await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);
  for(const t of ['principal_role_grants','role_permissions','roles','organization_entitlements','schools'])await admin.query(`DELETE FROM hon.${t} WHERE organization_id=ANY($1::uuid[])`,[[S.orgA,S.orgB]]);
  await admin.query('DELETE FROM hon.organizations WHERE id=ANY($1::uuid[])',[[S.orgA,S.orgB]]);
  const ps=Object.values(humans).map(h=>h.id);
  await admin.query('DELETE FROM hon.hq_operator_grants WHERE principal_id=ANY($1::uuid[])',[ps]);
  await admin.query('DELETE FROM hon.principals WHERE id=ANY($1::uuid[])',[ps]);
  await admin.query('DELETE FROM hon.users WHERE id=ANY($1::uuid[])',[Object.values(humans).map(h=>h.user)]);
  await admin.query('COMMIT');
 }catch(e){await admin.query('ROLLBACK');throw e;}
}

/** Inside the caller's owner transaction: creative program ACTIVE, image rate 10 credits/image, provider row present. */
async function switchOn(){
 await admin.query('ALTER TABLE hon.saas_creative_program DISABLE TRIGGER USER');
 await admin.query("UPDATE hon.saas_creative_program SET status='ACTIVE',authorization_reference='Fixture only, rolled back',changed_by_principal_id=$1 WHERE program_id=1",[P('owner')]);
 await admin.query('ALTER TABLE hon.saas_creative_program ENABLE TRIGGER USER');
 await admin.query("INSERT INTO hon.hq_ai_provider_connections(provider_id,display_name,state) VALUES('HIGGSFIELD','Fixture provider','DISABLED') ON CONFLICT DO NOTHING");
 if(!(await row("SELECT 1 x FROM hon.saas_creative_rates r JOIN hon.saas_creative_rate_versions v ON v.id=r.rate_version_id WHERE v.status='PUBLISHED' AND r.operation_code='image.generate'"))){
  await admin.query('ALTER TABLE hon.saas_creative_rate_versions DISABLE TRIGGER USER');
  await admin.query("UPDATE hon.saas_creative_rate_versions SET status='RETIRED',retired_at=clock_timestamp() WHERE status='PUBLISHED'");
  await admin.query('ALTER TABLE hon.saas_creative_rate_versions ENABLE TRIGGER USER');
  const v=await row("INSERT INTO hon.saas_creative_rate_versions(rate_version,status,terms_reference,published_by_principal_id,published_at) VALUES((SELECT coalesce(max(rate_version),0)+1 FROM hon.saas_creative_rate_versions),'PUBLISHED','Fixture rates, rolled back',$1,clock_timestamp()) RETURNING id",[P('owner')]);
  await admin.query("INSERT INTO hon.saas_creative_rates(rate_version_id,operation_code,media_kind,display_name,billing_unit,credits_per_unit,max_units_per_request,rate_basis) VALUES($1,'image.generate','IMAGE','AI image','IMAGE',10,8,'PROVISIONAL')",[v.id]);
 }
}
async function rolledBack(fn){await admin.query('BEGIN');try{await switchOn();await fn();}finally{await admin.query('ROLLBACK');}}
// Owner-transaction calls (the SQL entry points decide authority from the subject exactly as for the runtime).
const setMode=(who,school,mode,expectedVersion,key=K(),reason='Fixture free school creative mode')=>one('SELECT hon.command_saas_creative_free_school($1,$2::jsonb,$3) r',[H(who),JSON.stringify({schoolId:school,mode,reason,expectedVersion}),key]);
const reserve=(who,school,units=2)=>one('SELECT hon.reserve_saas_creative_credits($1,$2,$3::jsonb,$4,$5,$6) r',[H(who),school,JSON.stringify({modelCode:'synthetic-image-1',operationCode:'image.generate',providerId:'HIGGSFIELD',units}),K(),K(),K()]);
const grant=(school,credits)=>one('SELECT hon.grant_saas_creative_credits_from_hq($1,$2,$3::jsonb,$4,$5,$6) r',[H('owner'),school,JSON.stringify({kind:'PROMOTIONAL',credits,reasonCode:'PROMOTION',note:'Free school creative credits (fixture)'}),K(),K(),K()]);
const spend=(school,org=S.orgA)=>one("SELECT hon.ai_spend_allowed($1,$2,clock_timestamp(),'CREATIVE_MEDIA') r",[org,school]);
const spendNoSchool=(org=S.orgA)=>one("SELECT hon.ai_spend_allowed($1,clock_timestamp(),'CREATIVE_MEDIA') r",[org]);
const elig=school=>one('SELECT hon.saas_creative_eligibility($1,clock_timestamp()) r',[school]);
const balance=school=>one('SELECT hon.saas_creative_balance_json($1,clock_timestamp()) r',[school]);

await Promise.all([admin.connect(),restricted.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(restricted,CHAMPIONS_RUNTIME_ROLE);
try{
 assert.equal((await row("SELECT shobj_description(oid,'pg_database') m FROM pg_database WHERE datname=current_database()")).m,'HON disposable Champions Club validation');
 assert.equal((await row('SELECT status FROM hon.saas_creative_program WHERE program_id=1')).status,'INACTIVE','shipped-INACTIVE program');
 await cleanup();
 await admin.query('BEGIN');
 for(const h of Object.values(humans)){await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'PRIVATE_DIRECTORY')",[h.user,h.subject,`${h.user}@example.test`]);await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER','PRIVATE_DIRECTORY',true)",[h.id,h.user]);}
 await admin.query("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '1 hour')",[P('owner')]);
 await admin.query("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OPERATOR',ARRAY['hq.billing.manage'],clock_timestamp()-interval '1 hour')",[P('billing')]);
 for(const [org,school,role,staff,name] of [[S.orgA,S.A,S.roleA,'staff','A'],[S.orgB,S.B,S.roleB,'staff2','B']]){
  await admin.query("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,$2,$2)",[org,`CFS Fixture ${name} LLC`]);
  await admin.query("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,'America/Chicago')",[school,org,`CFS Dojo ${name}`,`cfs-${school}`]);
  await admin.query("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from,version) VALUES($1,'COMPLETE',clock_timestamp()-interval '1 day',2)",[org]);
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'CFS_STAFF','Fixture staff',false)",[role,org]);
  await admin.query("INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,'ai.premium.request')",[role,org]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 hour')",[org,school,P(staff),role]);
 }
 await admin.query("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,'CFS Dojo A2',$3,'America/Chicago')",[S.A2,S.orgA,`cfs-${S.A2}`]);
 // A live HQ access exception for school A only (inserted directly; its own authority path is proven by 0185/0186).
 await admin.query('ALTER TABLE hon.saas_access_exceptions DISABLE TRIGGER USER');
 await admin.query(`INSERT INTO hon.saas_access_exceptions(id,organization_id,school_id,purpose,reason,scope_tier,starts_at,expires_at,policy_version,max_days,prior_entitlement,granted_entitlement,granted_entitlement_version,granted_by_principal_id,granted_at,status)
   VALUES($1,$2,$3,'APPROVED_PILOT','Fixture free access for creative proof','COMPLETE',clock_timestamp()-interval '1 hour',clock_timestamp()+interval '30 days',1,90,'{}','{}',2,$4,clock_timestamp()-interval '1 hour','GRANTED')`,[S.exception,S.orgA,S.A,P('owner')]);
 await admin.query('ALTER TABLE hon.saas_access_exceptions ENABLE TRIGGER USER');
 await admin.query('COMMIT');

 await check('F0','ACL: the runtime runs only the HQ command and read; helpers and replaced decisions are not granted; both tables deny-all with forced RLS',async()=>{
  const can=sig=>restricted.query("SELECT has_function_privilege(current_user,$1,'EXECUTE') a",[sig]).then(r=>r.rows[0].a);
  for(const s of ['hon.command_saas_creative_free_school(text,jsonb,uuid)','hon.read_saas_creative_free_schools_from_hq(text)'])assert.equal(await can(s),true,s);
  for(const s of ['hon.saas_creative_free_mode(uuid)','hon.saas_creative_free_exception(uuid)','hon.ai_org_spend_allowed_for_school(uuid,uuid,timestamptz,text)',
   'hon.saas_creative_lot_available(hon.saas_creative_lots,timestamptz)','hon.saas_creative_balance_json(uuid,timestamptz)','hon.saas_creative_eligibility(uuid,timestamptz)'])assert.equal(await can(s),false,s);
  for(const t of evidence){
   for(const p of ['SELECT','INSERT','UPDATE','DELETE'])assert.equal((await restricted.query('SELECT has_table_privilege(current_user,$1,$2) a',['hon.'+t,p])).rows[0].a,false,`${t} ${p}`);
   assert.deepEqual(await row('SELECT relrowsecurity r,relforcerowsecurity f FROM pg_class WHERE oid=$1::regclass',['hon.'+t]),{r:true,f:true},t);
   assert.equal((await row('SELECT count(*)::int n FROM pg_policy WHERE polrelid=$1::regclass',['hon.'+t])).n,0,t);
  }
  const e=await row("SELECT prosecdef d FROM pg_proc WHERE oid='hon.saas_creative_eligibility(uuid,timestamp with time zone)'::regprocedure");
  assert.equal(e.d,false,'eligibility stays invoker (0209 posture)');
 });

 await check('F1','by default an exception school stays refused for images and video (AI_EXCEPTION_NO_AI, PAID_ACCESS_REQUIRED), exactly as before',async()=>{
  await rolledBack(async()=>{
   assert.equal(await spend(S.A),'AI_EXCEPTION_NO_AI');assert.equal(await spendNoSchool(),'AI_EXCEPTION_NO_AI');
   assert.deepEqual(await elig(S.A),{eligible:false,reason:'PAID_ACCESS_REQUIRED',subscriptionId:null,window:null});
   await refuse(reserve('staff',S.A),'SAAS_CREATIVE_AI_EXCEPTION_NO_AI');
  });
 });

 await check('F2','only the HQ owner sets a mode (runtime role): versioned, replayed by key, key reuse refused, needs a live exception, OFF needs a prior mode; HQ billing reads it',async()=>{
  const cmd=(who,input,key=K())=>rt('SELECT hon.command_saas_creative_free_school($1,$2::jsonb,$3) r',[H(who),JSON.stringify(input),key]);
  const input={schoolId:S.A,mode:'HQ_CREDITS',reason:'Free pilot school, HQ gives credits',expectedVersion:0};
  await refuse(cmd('billing',input),'SAAS_FORBIDDEN');await refuse(cmd('staff',input),'SAAS_FORBIDDEN');
  await refuse(cmd('owner',{...input,mode:'OFF'}),'CREATIVE_FREE_SCHOOL_NOT_SET');
  await refuse(cmd('owner',{...input,schoolId:S.B}),'AI_EXCEPTION_NOT_LIVE');
  await refuse(cmd('owner',{...input,mode:'UNLIMITED'}),'INVALID_SAAS_INPUT');await refuse(cmd('owner',{...input,reason:'short'}),'INVALID_SAAS_INPUT');
  await refuse(cmd('owner',{...input,extra:1}),'INVALID_SAAS_INPUT');
  const key=K(),a=await cmd('owner',input,key);
  assert.deepEqual([a.mode,a.version,a.replayed,a.schoolId,a.organizationId],['HQ_CREDITS',1,false,S.A,S.orgA]);
  assert.equal((await cmd('owner',input,key)).replayed,true);
  await refuse(cmd('owner',{...input,mode:'HON_OWN'},key),'SAAS_KEY_REUSED');
  await refuse(cmd('owner',input),'SAAS_VERSION_CONFLICT');
  const list=await rt('SELECT hon.read_saas_creative_free_schools_from_hq($1) r',[H('billing')]);
  const mine=list.schools.find(s=>s.schoolId===S.A);
  assert.deepEqual([mine.mode,mine.modeLive,mine.version,mine.reason,mine.programActive,mine.grantedCreditsAvailable,mine.exceptionId],['HQ_CREDITS',true,1,input.reason,false,0,S.exception]);
  assert.equal(list.schools.some(s=>s.schoolId===S.B),false,'only exception schools are listed');
  await refuse(rt('SELECT hon.read_saas_creative_free_schools_from_hq($1) r',[H('staff')]),'SAAS_FORBIDDEN');
  const log=(await admin.query('SELECT prior_mode,mode,exception_id,actor_principal_id FROM hon.saas_creative_free_school_commands WHERE school_id=$1',[S.A])).rows;
  assert.deepEqual(log,[{prior_mode:'OFF',mode:'HQ_CREDITS',exception_id:S.exception,actor_principal_id:P('owner')}]);
 });

 await check('F3','HQ_CREDITS: eligible for the exception window and spends only credits HQ granted; stops at zero; the other organization stays refused',async()=>{
  await rolledBack(async()=>{
   assert.equal(await spend(S.A),null);assert.equal(await spendNoSchool(),null,'the session-less three-argument decision passes for the exception organization');
   assert.equal(await spend(S.B,S.orgB),null,'org B has no exception: its own (legacy) decision is unchanged');
   const e=await elig(S.A);assert.deepEqual([e.eligible,e.reason,e.subscriptionId,e.window.index],[true,null,null,0]);
   assert.deepEqual((await elig(S.B)).reason,'PAID_ACCESS_REQUIRED');
   await refuse(reserve('staff',S.A),'SAAS_CREDITS_EXHAUSTED');
   await grant(S.A,30);
   const r=await reserve('staff',S.A,2);assert.equal(r.reservation.reservedCredits,20);assert.equal(r.balance.availableCredits,10);
   await refuse(reserve('staff',S.A,2),'SAAS_CREDITS_EXHAUSTED');
   assert.equal((await reserve('staff',S.A,1)).balance.availableCredits,0);
   assert.deepEqual((await balance(S.A)).byKind.map(k=>k.kind),['INCLUDED_MONTHLY','ADJUSTMENT','PROMOTIONAL','PURCHASED_TOPUP'],'no HON_OWN kind for this school');
   await refuse(reserve('staff2',S.A),'SAAS_FORBIDDEN');
  });
 });

 await check('F4','HON_OWN: one never-expiring HON_OWN lot opens once and is spent last; OFF makes it unspendable at once and the school refused; turning it on again reuses the same lot',async()=>{
  await rolledBack(async()=>{
   await grant(S.A,10);
   const v=(await row('SELECT version FROM hon.saas_creative_free_schools WHERE school_id=$1',[S.A])).version;
   assert.equal((await setMode('owner',S.A,'HON_OWN',v)).mode,'HON_OWN');
   const lots=(await admin.query("SELECT id,credits,expires_at FROM hon.saas_creative_lots WHERE school_id=$1 AND lot_kind='HON_OWN'",[S.A])).rows;
   assert.deepEqual([lots.length,lots[0].credits,lots[0].expires_at],[1,1000000000,null]);
   const r=await reserve('staff',S.A,8);
   assert.deepEqual(r.reservation.lots.map(l=>l.reservedCredits),[10,70],'granted credits are used before HON_OWN');
   assert.equal((await reserve('staff',S.A,8)).reservation.lots[0].lotId,lots[0].id);
   const b=await balance(S.A);assert.equal(b.byKind.at(-1).kind,'HON_OWN');assert.equal(b.byKind.length,5);
   assert.equal(b.byKind.at(-1).availableCredits,1000000000-150);
   await setMode('owner',S.A,'OFF',v+1);
   assert.equal(await spend(S.A),'AI_EXCEPTION_NO_AI');assert.equal((await elig(S.A)).eligible,false);
   assert.equal((await balance(S.A)).byKind.at(-1).availableCredits,0,'an HON_OWN lot is spendable only in HON_OWN mode');
   await setMode('owner',S.A,'HQ_CREDITS',v+2);
   assert.equal((await balance(S.A)).byKind.at(-1).availableCredits,0,'HQ_CREDITS never spends the HON_OWN lot');
   await refuse(reserve('staff',S.A,1),'SAAS_CREDITS_EXHAUSTED');
   await setMode('owner',S.A,'HON_OWN',v+3);
   assert.equal((await row("SELECT count(*)::int n FROM hon.saas_creative_lots WHERE school_id=$1 AND lot_kind='HON_OWN'",[S.A])).n,1);
   assert.equal((await row("SELECT count(*)::int n FROM hon.saas_creative_ledger l JOIN hon.saas_creative_lots x ON x.id=l.lot_id WHERE x.school_id=$1 AND x.lot_kind='HON_OWN' AND l.entry_kind='GRANT'",[S.A])).n,1);
   assert.ok((await reserve('staff',S.A,8)).reservation.reservedCredits===80);
  });
 });

 await check('F5','ending the exception stops Creative Studio at once in either mode; the program switched off refuses it too',async()=>{
  await rolledBack(async()=>{
   const v=(await row('SELECT version FROM hon.saas_creative_free_schools WHERE school_id=$1',[S.A])).version;
   await setMode('owner',S.A,'HON_OWN',v);
   assert.equal((await elig(S.A)).eligible,true);
   await admin.query('ALTER TABLE hon.saas_access_exceptions DISABLE TRIGGER USER');
   await admin.query("UPDATE hon.saas_access_exceptions SET status='ENDED',end_reason='EXPIRED',end_entitlement='{}',ended_by_principal_id=$2,ended_at=clock_timestamp() WHERE id=$1",[S.exception,P('owner')]);
   await admin.query('ALTER TABLE hon.saas_access_exceptions ENABLE TRIGGER USER');
   assert.equal(await one('SELECT hon.saas_creative_free_mode($1) r',[S.A]),null);
   assert.equal((await elig(S.A)).eligible,false);
   assert.equal((await balance(S.A)).byKind.at(-1).availableCredits,0);
   await refuse(setMode('owner',S.A,'HQ_CREDITS',v+1),'AI_EXCEPTION_NOT_LIVE');
   assert.equal((await setMode('owner',S.A,'OFF',v+1)).mode,'OFF','turning off is always allowed');
  });
  await rolledBack(async()=>{
   await admin.query('ALTER TABLE hon.saas_creative_program DISABLE TRIGGER USER');
   await admin.query("UPDATE hon.saas_creative_program SET status='INACTIVE'");
   await admin.query('ALTER TABLE hon.saas_creative_program ENABLE TRIGGER USER');
   assert.equal((await elig(S.A)).reason,'PROGRAM_INACTIVE');
  });
 });

 await check('F6','the mode record and its command log are evidence: no delete, no truncate, no update outside the command',async()=>{
  await refuse(admin.query('UPDATE hon.saas_creative_free_school_commands SET reason=reason WHERE school_id=$1',[S.A]),'CREATIVE_FREE_SCHOOL_COMMAND_IMMUTABLE');
  await refuse(admin.query('DELETE FROM hon.saas_creative_free_schools WHERE school_id=$1',[S.A]),'CREATIVE_FREE_SCHOOL_IMMUTABLE');
  await refuse(admin.query('UPDATE hon.saas_creative_free_schools SET mode=$2 WHERE school_id=$1',[S.A,'HON_OWN']),'CREATIVE_FREE_SCHOOL_IMMUTABLE');
  await refuse(admin.query('TRUNCATE hon.saas_creative_free_school_commands'),'CREATIVE_FREE_SCHOOL_COMMAND_IMMUTABLE');
 });

 await check('F7','a second school of the same organization with no exception or mode stays refused: the session-less decision passes for the organization, but eligibility and the school decision refuse the other school (NULL-school coupling pinned)',async()=>{
  await rolledBack(async()=>{
   const v=(await row('SELECT version FROM hon.saas_creative_free_schools WHERE school_id=$1',[S.A]))?.version??0;
   await setMode('owner',S.A,'HQ_CREDITS',v);
   assert.equal(await spendNoSchool(),null,'three-argument decision (no school) passes because one school of the organization has a live mode');
   assert.equal(await spend(S.A),null);
   assert.notEqual(await spend(S.A2),null,'the school-explicit decision for A2 is unchanged');
   const e=await elig(S.A2);assert.equal(e.eligible,false);assert.equal(e.reason,'PAID_ACCESS_REQUIRED');
   await grant(S.A2,30);
   assert.equal((await elig(S.A2)).eligible,false,'HQ credits alone do not make a school without a mode eligible');
   for(const fn of ['hon.read_school_website_ai_price(text)','hon.read_design_draft_price(text)']){
    const src=(await row('SELECT prosrc FROM pg_proc WHERE oid=$1::regprocedure',[fn])).prosrc;
    assert.ok(src.includes('0)::bigint FROM hon.saas_creative_lots')&&!src.includes('0)::integer FROM hon.saas_creative_lots'),`${fn} sums available credits as bigint`);
   }
  });
 });

 const bad=results.filter(r=>r[1]==='FAIL');
 console.log(`${bad.length?'FAIL':'PASS'}: 0726 creative free-school modes ${results.length-bad.length}/${results.length} (${results.map(r=>r.join(' ')).join(', ')})`);
 if(bad.length)process.exitCode=1;
}finally{
 await cleanup().catch(e=>console.error('cleanup failed',e));
 await Promise.all([admin.end(),restricted.end()]);
}
