import { CHAMPIONS_OWNER_ROLE, CHAMPIONS_RUNTIME_ROLE, championsProofTargets, verifyChampionsProofConnection } from './champions-proof-target.mjs';
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
// 0718 HQ Creative Studio on real providers: HQ provider jobs, the shared platform daily provider limit, worker lease /
// poll / stored result, deadline UNKNOWN, requester gone, private storage reads and delete for HQ only, human approval.
// Real database, restricted runtime role, the real API service with a SYNTHETIC async provider injected by this proof (no
// network, no provider, no payment). DISPOSABLE DATABASE ONLY. Each check runs on its own so one failure never hides another.
await import('./test-champions-proof-target.mjs');
const targets=championsProofTargets(process.env);
if(Object.keys(process.env).some(key=>/^(?:OPENAI|ANTHROPIC|OPENROUTER|DIRECT_LLM_API|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS|HEYGEN|HIGGSFIELD|ZERNIO|META|GOOGLE|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER))(?:_|$)/i.test(key)))throw new Error('Provider credentials/execution switches are forbidden.');
process.env.HON_PUBLIC_ORIGIN='https://hon.example';
const {RuntimeDatabaseService}=await import('../../../apps/api/dist/foundation/runtime-database.service.js');
const {SaasBillingService}=await import('../../../apps/api/dist/saas-billing/saas-billing.service.js');
const {HqCreativeService}=await import('../../../apps/api/dist/hq-creative/hq-creative.service.js');
const {SyntheticAsyncCreativeProviderRuntime}=await import('../../../apps/api/dist/creative-studio/creative-provider-runtime.js');
const database=new RuntimeDatabaseService(),billing=new SaasBillingService(database);
const asyncRuntime=new SyntheticAsyncCreativeProviderRuntime(),creative=new HqCreativeService(billing,asyncRuntime);
const admin=new pg.Client(targets.owner),restricted=new pg.Client(targets.runtime);
const K=()=>randomUUID();
const humans=Object.fromEntries(['owner','marketer','marketer2','reader','stranger','leaver'].map(k=>[k,{id:randomUUID(),user:randomUUID(),subject:`hqpj-${k}-${randomUUID()}`,name:`Fixture ${k}`}]));
const H=k=>humans[k].subject,P=k=>humans[k].id;
const hqTables=['hq_creative_asset_reviews','hq_creative_stored_objects','hq_creative_provider_jobs','hq_creative_requests','hq_creative_generation_assets','hq_creative_generations','hq_creative_budget_changes','hq_creative_budget_periods'];
let createdRates=null;const createdProviders=[];let createdLimits=[];
const row=async(sql,params)=>(await admin.query(sql,params)).rows[0];
const rt=async(sql,params)=>(await restricted.query(sql,params)).rows[0].r;
const code=c=>e=>{assert.ok(String(e.message).includes(c)||e.code===c||e?.getResponse?.().code===c,`${c} expected, got ${e.code} ${e.message}`);return true;};
const refuse=(p,c)=>assert.rejects(p,code(c));
const results=[];
async function check(id,title,fn){try{await fn();results.push([id,'PASS']);console.log(`PASS ${id}: ${title}`);}catch(e){results.push([id,'FAIL']);console.error(`FAIL ${id}: ${title}\n`,e);}}

async function cleanup(){
 await admin.query('ROLLBACK').catch(()=>{});
 await admin.query('BEGIN');try{
  for(const t of [...hqTables,'saas_creative_rates','saas_creative_rate_versions','creative_provider_daily_limits'])await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
  const ps=Object.values(humans).map(h=>h.id),us=Object.values(humans).map(h=>h.user);
  const gs=(await admin.query('SELECT id FROM hon.hq_creative_generations WHERE requested_by=ANY($1::uuid[])',[ps])).rows.map(r=>r.id);
  const as=(await admin.query('SELECT id FROM hon.hq_creative_generation_assets WHERE generation_id=ANY($1::uuid[])',[gs])).rows.map(r=>r.id);
  const js=(await admin.query('SELECT id FROM hon.hq_creative_provider_jobs WHERE generation_id=ANY($1::uuid[])',[gs])).rows.map(r=>r.id);
  await admin.query('DELETE FROM hon.hq_creative_asset_reviews WHERE asset_id=ANY($1::uuid[])',[as]);
  await admin.query('DELETE FROM hon.hq_creative_stored_objects WHERE job_id=ANY($1::uuid[])',[js]);
  await admin.query('DELETE FROM hon.hq_creative_provider_jobs WHERE id=ANY($1::uuid[])',[js]);
  await admin.query('DELETE FROM hon.hq_creative_requests WHERE actor_principal_id=ANY($1::uuid[])',[ps]);
  await admin.query('DELETE FROM hon.hq_creative_generation_assets WHERE generation_id=ANY($1::uuid[])',[gs]);
  await admin.query('DELETE FROM hon.hq_creative_generations WHERE id=ANY($1::uuid[])',[gs]);
  await admin.query('DELETE FROM hon.hq_creative_budget_changes WHERE actor_principal_id=ANY($1::uuid[])',[ps]);
  await admin.query('DELETE FROM hon.hq_creative_budget_periods WHERE set_by=ANY($1::uuid[])',[ps]);
  for(const p of createdLimits)await admin.query('DELETE FROM hon.creative_provider_daily_limits WHERE provider_id=$1',[p]);
  if(createdRates){await admin.query('DELETE FROM hon.saas_creative_rates WHERE rate_version_id=$1',[createdRates]);await admin.query('DELETE FROM hon.saas_creative_rate_versions WHERE id=$1',[createdRates]);}
  for(const t of [...hqTables,'saas_creative_rates','saas_creative_rate_versions','creative_provider_daily_limits'])await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);
  for(const p of createdProviders)await admin.query('DELETE FROM hon.hq_ai_provider_connections WHERE provider_id=$1',[p]);
  await admin.query('DELETE FROM hon.hq_operator_grants WHERE principal_id=ANY($1::uuid[])',[ps]);
  await admin.query('DELETE FROM hon.principals WHERE id=ANY($1::uuid[])',[ps]);
  await admin.query('DELETE FROM hon.users WHERE id=ANY($1::uuid[])',[us]);
  await admin.query('COMMIT');
 }catch(e){await admin.query('ROLLBACK');throw e;}
}
// Direct edits a disposable fixture needs (ageing a request, a job's deadline): triggers off for that one statement.
async function forced(table,sql,params){
 await admin.query('BEGIN');try{await admin.query(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);await admin.query(sql,params);
  await admin.query(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);await admin.query('COMMIT');}catch(e){await admin.query('ROLLBACK');throw e;}
}
const ask=(patch={})=>({operationCode:'image.generate',units:2,format:'SQUARE',prompt:'Founder 50 poster: dojo owner at a calm front desk.',campaignId:null,...patch});
// Reserve through the real database function with a REAL (non-synthetic) model code, as the API does for a real provider.
const reserve=async(who='marketer',patch={})=>(await billing.call('createHqCreativeGeneration',[H(who),JSON.stringify(ask(patch)),JSON.stringify({providerId:'HIGGSFIELD',modelCode:'hf-image-soul-1'}),K()],v=>v)).generation;
const begin=(who,id)=>rt('SELECT hon.begin_hq_creative_provider_submission($1,$2) r',[H(who),id]);
const submitted=(who,id,jid)=>rt('SELECT hon.record_hq_creative_provider_submission($1,$2,$3) r',[H(who),id,jid]);
const record=(who,id,p)=>rt('SELECT hon.record_hq_creative_generation_result($1,$2,$3::jsonb) r',[H(who),id,JSON.stringify(p)]);
const job=id=>row('SELECT * FROM hon.hq_creative_provider_jobs WHERE generation_id=$1',[id]);
const gen=id=>row('SELECT * FROM hon.hq_creative_generations WHERE id=$1',[id]);
const due=id=>forced('hq_creative_provider_jobs','UPDATE hon.hq_creative_provider_jobs SET next_poll_at=clock_timestamp()-interval \'1 second\' WHERE id=$1',[id]);
// The fixture has no worker login: the worker functions run over the owner connection, exactly as the worker calls them.
const claim=async(n=10,l=60)=>(await admin.query('SELECT * FROM hon.claim_hq_creative_provider_jobs($1,$2)',[n,l])).rows;
const stored=(j,l,p,o)=>admin.query('SELECT hon.record_hq_creative_provider_job_stored_result($1,$2,$3::jsonb,$4::jsonb) r',[j,l,JSON.stringify(p),JSON.stringify(o)]).then(r=>r.rows[0].r);
const success=(n=2)=>({outcome:'SUCCEEDED',finalUnits:n,providerCostMicrounits:32000,providerCostBasis:'HON_ESTIMATE',failureReason:null,
 assets:Array.from({length:n},(_,i)=>({mediaType:'image/png',width:1024,height:1024,durationSeconds:null,providerAssetReference:`hf/asset-${i+1}`}))});
const objects=n=>Array.from({length:n},(_,i)=>({byteSize:1000+i,sha256:String(i).repeat(64).slice(0,64).replace(/[^0-9a-f]/g,'a')}));
const setLimit=async micros=>{await forced('creative_provider_daily_limits',`INSERT INTO hon.creative_provider_daily_limits(provider_id,daily_limit_micros,reason,version,updated_by_principal_id)
  VALUES('HIGGSFIELD',$1,'Fixture HQ provider limit',1,$2) ON CONFLICT (provider_id) DO UPDATE SET daily_limit_micros=EXCLUDED.daily_limit_micros`,[micros,P('owner')]);
 if(!createdLimits.includes('HIGGSFIELD'))createdLimits.push('HIGGSFIELD');};
// Close every open HQ job of this fixture so the next check starts with nothing in progress (3-in-progress HQ cap).
const settleOpen=async()=>{for(const g of (await admin.query("SELECT id FROM hon.hq_creative_generations WHERE status='GENERATING' AND requested_by=ANY($1::uuid[])",[Object.values(humans).map(h=>h.id)])).rows){
 const j=await job(g.id);if(!j)await forced('hq_creative_generations',"UPDATE hon.hq_creative_generations SET status='FAILED',failure_reason='INVALID_REQUEST',cost_status='RECORDED',provider_cost_microunits=0,completed_at=greatest(clock_timestamp(),created_at) WHERE id=$1",[g.id]);
 else{await forced('hq_creative_provider_jobs',"UPDATE hon.hq_creative_provider_jobs SET status='RESOLVED_ELSEWHERE',lease_token=NULL,lease_expires_at=NULL,closed_at=clock_timestamp(),closed_by='WORKER' WHERE id=$1",[j.id]);
  await forced('hq_creative_generations',"UPDATE hon.hq_creative_generations SET status='FAILED',failure_reason='PROVIDER_REJECTED',cost_status='RECORDED',provider_cost_microunits=0,completed_at=greatest(clock_timestamp(),created_at) WHERE id=$1",[g.id]);}}};

await Promise.all([admin.connect(),restricted.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(restricted,CHAMPIONS_RUNTIME_ROLE);
try{
 assert.equal((await admin.query("SELECT shobj_description(oid,'pg_database') m FROM pg_database WHERE datname=current_database()")).rows[0].m,'HON disposable Champions Club validation');
 await cleanup();
 // ---------- fixture ----------
 await admin.query('BEGIN');
 for(const h of Object.values(humans)){await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)",[h.user,h.subject,`${h.user}@example.test`,h.name]);await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER',$3,true)",[h.id,h.user,h.name]);}
 for(const[who,role,perms]of [['owner','HON_HQ_OWNER',[]],['marketer','HON_HQ_OPERATOR',['hq.marketing.manage']],['marketer2','HON_HQ_OPERATOR',['hq.marketing.manage']],
  ['reader','HON_HQ_OPERATOR',['hq.marketing.read']],['leaver','HON_HQ_OPERATOR',['hq.marketing.manage']]])
  await admin.query("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,$2,$3,clock_timestamp()-interval '1 hour')",[P(who),role,perms]);
 for(const p of ['HIGGSFIELD','HEYGEN'])if((await admin.query("INSERT INTO hon.hq_ai_provider_connections(provider_id,display_name,state) VALUES($1,'Fixture provider','DISABLED') ON CONFLICT DO NOTHING RETURNING provider_id",[p])).rowCount)createdProviders.push(p);
 assert.equal((await admin.query("SELECT 1 FROM hon.saas_creative_rate_versions WHERE status='PUBLISHED'")).rowCount,0,'no other published rates in the disposable database');
 createdRates=(await admin.query("INSERT INTO hon.saas_creative_rate_versions(rate_version,status,terms_reference,published_by_principal_id,published_at) VALUES((SELECT coalesce(max(rate_version),0)+1 FROM hon.saas_creative_rate_versions),'PUBLISHED','Fixture provisional creative rates (not final prices)',$1,clock_timestamp()) RETURNING id",[P('owner')])).rows[0].id;
 await admin.query("INSERT INTO hon.saas_creative_rates(rate_version_id,operation_code,media_kind,display_name,billing_unit,credits_per_unit,max_units_per_request,rate_basis) VALUES($1,'image.generate','IMAGE','Image','IMAGE',10,4,'PROVISIONAL')",[createdRates]);
 await admin.query('COMMIT');
 const schoolJobsBefore=(await row('SELECT count(*)::int n FROM hon.creative_provider_jobs')).n;

 await check('HJ1','ACL: the runtime executes only the seven HQ entry points; worker functions and helpers are not granted to it; the three new tables are deny-all with forced RLS',async()=>{
  const can=sig=>restricted.query("SELECT has_function_privilege(current_user,$1,'EXECUTE') a",[sig]).then(r=>r.rows[0].a);
  for(const s of ['hon.begin_hq_creative_provider_submission(text,uuid)','hon.record_hq_creative_provider_submission(text,uuid,text)','hon.record_hq_creative_generation_result(text,uuid,jsonb)',
   'hon.authorize_hq_creative_asset_read(text,uuid)','hon.delete_hq_creative_asset(text,uuid)','hon.confirm_hq_creative_asset_removed(text,uuid)','hon.review_hq_creative_asset(text,uuid,text)'])assert.equal(await can(s),true,s);
  for(const s of ['hon.claim_hq_creative_provider_jobs(integer,integer)','hon.record_hq_creative_provider_job_poll(uuid,uuid)','hon.record_hq_creative_provider_job_result(uuid,uuid,jsonb)',
   'hon.record_hq_creative_provider_job_stored_result(uuid,uuid,jsonb,jsonb)','hon.hq_creative_record_result(text,uuid,jsonb,text)','hon.hq_creative_close_provider_job(hon.hq_creative_provider_jobs,jsonb,text)',
   'hon.hq_creative_leased_job(uuid,uuid)','hon.hq_creative_object(uuid,boolean)','hon.hq_creative_asset_review(uuid)','hon.creative_provider_committed_micros(text,timestamptz)'])assert.equal(await can(s),false,s);
  for(const t of ['hq_creative_provider_jobs','hq_creative_stored_objects','hq_creative_asset_reviews']){
   for(const p of ['SELECT','INSERT','UPDATE','DELETE'])assert.equal((await restricted.query('SELECT has_table_privilege(current_user,$1,$2) a',['hon.'+t,p])).rows[0].a,false,`${t} ${p}`);
   assert.deepEqual(await row('SELECT relrowsecurity r,relforcerowsecurity f FROM pg_class WHERE oid=$1::regclass',['hon.'+t]),{r:true,f:true},t);
  }
  if((await row("SELECT count(*)::int n FROM pg_roles WHERE rolname='hon_communication_worker'")).n)
   assert.equal((await row("SELECT has_function_privilege('hon_communication_worker','hon.claim_hq_creative_provider_jobs(integer,integer)','EXECUTE') a")).a,true);
 });

 await check('HJ2','no real submission without a platform daily provider limit; a real model cannot record success without a job',async()=>{
  const g=await reserve();
  await refuse(begin('marketer',g.generationId),'CREATIVE_PROVIDER_LIMIT_NOT_SET');
  await refuse(record('marketer',g.generationId,success()),'CREATIVE_PROVIDER_PERMIT_REQUIRED');
  assert.equal(await job(g.generationId),undefined);
  await settleOpen();
 });

 await check('HJ3','a permit is decided again at the live clock: only the requester, an HQ marketing manager now, a fresh request, no platform pause; replay returns the same job',async()=>{
  await setLimit(10_000_000);
  const g=await reserve();
  await refuse(begin('marketer2',g.generationId),'SAAS_FORBIDDEN');
  await refuse(begin('reader',g.generationId),'SAAS_FORBIDDEN');
  const a=await begin('marketer',g.generationId);
  assert.deepEqual([a.status,a.submitted,a.replayed],['PERMITTED',false,false]);
  assert.equal((await begin('marketer',g.generationId)).replayed,true);
  const j=await job(g.generationId);assert.equal(Number(j.worst_case_micros),20*10000,'worst case = reserved credits x $0.01');
  // stale
  const old=await reserve();
  await forced('hq_creative_generations',"UPDATE hon.hq_creative_generations SET created_at=created_at-interval '5 minutes' WHERE id=$1",[old.generationId]);
  await refuse(begin('marketer',old.generationId),'CREATIVE_GENERATION_STALE');
  await settleOpen();
 });

 await check('HJ4','one daily limit for school and HQ together: HQ jobs count at worst case under the same provider lock, and a request over the limit is refused',async()=>{
  await settleOpen();
  const committed=Number((await row("SELECT hon.creative_provider_committed_micros('HIGGSFIELD',clock_timestamp()) m")).m);
  await setLimit(committed+200_000+100_000);
  const a=await reserve();await begin('marketer',a.generationId);
  assert.equal(Number((await row("SELECT hon.creative_provider_committed_micros('HIGGSFIELD',clock_timestamp()) m")).m),committed+200_000,'the HQ job counts toward the provider limit');
  const b=await reserve();
  await refuse(begin('marketer',b.generationId),'CREATIVE_PROVIDER_DAILY_LIMIT');
  assert.equal(await job(b.generationId),undefined);
  await setLimit(10_000_000);await settleOpen();
 });

 await check('HJ5','submission id set once; another id or an id another job holds is refused; once SUBMITTED only the worker records',async()=>{
  const g=await reserve();await begin('marketer',g.generationId);
  const s=await submitted('marketer',g.generationId,'hf-job-hj5');assert.deepEqual([s.status,s.submitted],['SUBMITTED',true]);
  assert.equal((await submitted('marketer',g.generationId,'hf-job-hj5')).replayed,true);
  await refuse(submitted('marketer',g.generationId,'hf-job-other'),'CREATIVE_PROVIDER_JOB_MISMATCH');
  const g2=await reserve();await begin('marketer',g2.generationId);
  await refuse(submitted('marketer',g2.generationId,'hf-job-hj5'),'CREATIVE_PROVIDER_JOB_MISMATCH');
  await refuse(record('marketer',g.generationId,{outcome:'FAILED',finalUnits:null,providerCostMicrounits:null,failureReason:'PROVIDER_REJECTED',assets:null}),'CREATIVE_GENERATION_HAS_PROVIDER_JOB');
  // While PERMITTED the requester may record NOT_SENT (the submit never left), never SUCCEEDED.
  await refuse(record('marketer',g2.generationId,success()),'CREATIVE_GENERATION_HAS_PROVIDER_JOB');
  const ns=await record('marketer',g2.generationId,{outcome:'NOT_SENT',finalUnits:null,providerCostMicrounits:null,failureReason:'PROVIDER_NOT_CONNECTED',assets:null});
  assert.equal(ns.generation.status,'FAILED');
  assert.deepEqual([(await job(g2.generationId)).status,(await job(g2.generationId)).closed_by],['RECORDED','REQUESTER']);
  await settleOpen();
 });

 let storedAsset=null;
 await check('HJ6','the worker leases due HQ jobs (never the prompt or requester), polls with backoff, and records a success only with stored files under hq-creative/<job>/<n>; assets PROVIDER, stored, PENDING review',async()=>{
  const g=await reserve();await begin('marketer',g.generationId);await submitted('marketer',g.generationId,'hf-job-hj6');
  const j=await job(g.generationId);
  assert.equal((await claim()).filter(c=>c.job_id===j.id).length,0,'not due yet');
  await due(j.id);
  let c=(await claim()).find(x=>x.job_id===j.id);assert.ok(c);assert.ok(!('prompt' in c)&&!('requested_by' in c));
  assert.deepEqual([c.provider_job_id,c.model_code,c.operation_code,c.units],['hf-job-hj6','hf-image-soul-1','image.generate',2]);
  const p=(await admin.query('SELECT hon.record_hq_creative_provider_job_poll($1,$2) r',[j.id,c.lease_token])).rows[0].r;assert.equal(p.status,'SUBMITTED');
  await refuse(admin.query('SELECT hon.record_hq_creative_provider_job_poll($1,$2)',[j.id,c.lease_token]),'CREATIVE_JOB_LEASE_LOST');
  await due(j.id);c=(await claim()).find(x=>x.job_id===j.id);
  await refuse(admin.query('SELECT hon.record_hq_creative_provider_job_result($1,$2,$3::jsonb)',[j.id,c.lease_token,JSON.stringify(success())]),'INVALID_SAAS_INPUT');
  assert.deepEqual(await stored(j.id,c.lease_token,success(),objects(2)),{status:'RECORDED'});
  const after=await gen(g.generationId);assert.deepEqual([after.status,after.charged_credits,after.cost_status],['SUCCEEDED',20,'RECORDED']);
  const done=await job(g.generationId);assert.deepEqual([done.status,done.closed_by,done.poll_count],['RECORDED','WORKER',1]);
  const objs=(await admin.query('SELECT storage_key,asset_id FROM hon.hq_creative_stored_objects WHERE job_id=$1 ORDER BY ordinal',[j.id])).rows;
  assert.deepEqual(objs.map(o=>o.storage_key),[`hq-creative/${j.id}/1`,`hq-creative/${j.id}/2`]);assert.ok(objs.every(o=>o.asset_id));
  const view=await creative.read(H('reader'),g.generationId);
  assert.deepEqual(view.assets.map(a=>[a.origin,a.stored,a.review]),[['PROVIDER',true,'PENDING'],['PROVIDER',true,'PENDING']]);
  storedAsset={id:view.assets[0].assetId,other:view.assets[1].assetId,key:objs[0].storage_key};
 });

 await check('HJ7','stored files: HQ marketing readers get the storage key of a stored, undeleted asset; others are refused; delete (managers only) stops reads at once and the removal is confirmed once',async()=>{
  assert.ok(storedAsset,'HJ6 stored an asset');
  const r=await rt('SELECT hon.authorize_hq_creative_asset_read($1,$2) r',[H('reader'),storedAsset.id]);assert.equal(r.storageKey,storedAsset.key);
  await refuse(rt('SELECT hon.authorize_hq_creative_asset_read($1,$2) r',[H('stranger'),storedAsset.id]),'SAAS_FORBIDDEN');
  await refuse(rt('SELECT hon.delete_hq_creative_asset($1,$2) r',[H('reader'),storedAsset.other]),'SAAS_FORBIDDEN');
  const d=await rt('SELECT hon.delete_hq_creative_asset($1,$2) r',[H('marketer'),storedAsset.other]);assert.deepEqual([d.fileRemoved],[false]);
  await refuse(rt('SELECT hon.authorize_hq_creative_asset_read($1,$2) r',[H('reader'),storedAsset.other]),'CREATIVE_ASSET_DELETED');
  assert.equal((await rt('SELECT hon.confirm_hq_creative_asset_removed($1,$2) r',[H('marketer'),storedAsset.other])).fileRemoved,true);
  assert.equal((await rt('SELECT hon.delete_hq_creative_asset($1,$2) r',[H('marketer'),storedAsset.other])).fileRemoved,true,'delete again is harmless');
  await refuse(rt('SELECT hon.confirm_hq_creative_asset_removed($1,$2) r',[H('marketer'),storedAsset.id]),'SAAS_TRANSITION_NOT_ALLOWED');
  await refuse(admin.query("UPDATE hon.hq_creative_stored_objects SET sha256=repeat('b',64) WHERE asset_id=$1",[storedAsset.id]),'SAAS_TRANSITION_NOT_ALLOWED');
  await refuse(admin.query('DELETE FROM hon.hq_creative_stored_objects WHERE asset_id=$1',[storedAsset.id]),'SAAS_TRANSITION_NOT_ALLOWED');
 });

 await check('HJ8','approval: an HQ marketing manager approves or rejects a provider asset once (self-approval allowed); readers cannot; a deleted asset cannot be reviewed; reviews never change',async()=>{
  assert.ok(storedAsset,'HJ6 stored an asset');
  await refuse(rt('SELECT hon.review_hq_creative_asset($1,$2,$3) r',[H('reader'),storedAsset.id,'APPROVED']),'SAAS_FORBIDDEN');
  const a=await rt('SELECT hon.review_hq_creative_asset($1,$2,$3) r',[H('marketer'),storedAsset.id,'APPROVED']);assert.deepEqual([a.review,a.replayed],['APPROVED',false]);
  assert.equal((await rt('SELECT hon.review_hq_creative_asset($1,$2,$3) r',[H('marketer'),storedAsset.id,'APPROVED'])).replayed,true);
  await refuse(rt('SELECT hon.review_hq_creative_asset($1,$2,$3) r',[H('marketer2'),storedAsset.id,'REJECTED']),'SAAS_TRANSITION_NOT_ALLOWED');
  await refuse(rt('SELECT hon.review_hq_creative_asset($1,$2,$3) r',[H('marketer'),storedAsset.other,'APPROVED']),'CREATIVE_ASSET_DELETED');
  await refuse(admin.query("UPDATE hon.hq_creative_asset_reviews SET decision='REJECTED' WHERE asset_id=$1",[storedAsset.id]),'CREATIVE_LIMIT_COMMAND_IMMUTABLE');
  const gid=(await row('SELECT generation_id FROM hon.hq_creative_generation_assets WHERE id=$1',[storedAsset.id])).generation_id;
  const view=await creative.read(H('reader'),gid);
  assert.deepEqual(view.assets.map(x=>[x.stored,x.review]),[[true,'APPROVED'],[false,'PENDING']]);
 });

 await check('HJ9','a job past its 30-minute deadline is recorded UNKNOWN by the deadline sweep (held for the HQ owner, worst-case cost still counted) and never resent',async()=>{
  const g=await reserve();await begin('marketer',g.generationId);await submitted('marketer',g.generationId,'hf-job-hj9');
  const j=await job(g.generationId);
  await forced('hq_creative_provider_jobs',"UPDATE hon.hq_creative_provider_jobs SET permitted_at=permitted_at-interval '31 minutes',deadline_at=deadline_at-interval '31 minutes' WHERE id=$1",[j.id]);
  assert.equal((await claim()).filter(c=>c.job_id===j.id).length,0);
  const t=await job(g.generationId);assert.deepEqual([t.status,t.closed_by],['TIMED_OUT','DEADLINE']);
  const after=await gen(g.generationId);assert.deepEqual([after.status,after.failure_reason,after.cost_status],['UNDER_REVIEW','PROVIDER_UNKNOWN','PENDING']);
 });

 await check('HJ10','a requester who is gone (or a generation the HQ owner already resolved) closes the job without recording and keeps the provider answer as evidence',async()=>{
  const g=await reserve('leaver');await begin('leaver',g.generationId);await submitted('leaver',g.generationId,'hf-job-hj10');
  const j=await job(g.generationId);
  await admin.query('UPDATE hon.principals SET is_active=false WHERE id=$1',[P('leaver')]);
  await due(j.id);const c=(await claim()).find(x=>x.job_id===j.id);
  assert.deepEqual(await stored(j.id,c.lease_token,success(1),objects(1)),{status:'REQUESTER_UNAVAILABLE'});
  const closed=await job(g.generationId);assert.equal(closed.provider_result.outcome,'SUCCEEDED');
  assert.equal((await gen(g.generationId)).status,'GENERATING','left for the HQ owner to resolve');
  assert.equal((await row('SELECT count(*)::int n FROM hon.hq_creative_stored_objects WHERE job_id=$1 AND asset_id IS NULL',[j.id])).n,1,'the file is kept as evidence');
  await settleOpen();
 });

 await check('HJ11','API: with an async provider, HQ create permits, submits once and leaves the request GENERATING for the worker; a replay never submits again; no school job is written',async()=>{
  asyncRuntime.submits.length=0;
  const key=K();
  const out=await creative.create(H('marketer'),ask({units:1,prompt:'HQ async poster via API'}),key);
  assert.deepEqual([out.replayed,out.generation.status],[false,'GENERATING']);
  assert.equal(asyncRuntime.submits.length,1);
  const j=await job(out.generation.generationId);assert.equal(j.status,'SUBMITTED');
  const again=await creative.create(H('marketer'),ask({units:1,prompt:'HQ async poster via API'}),key);
  assert.deepEqual([again.replayed,asyncRuntime.submits.length],[true,1]);
  assert.equal((await creative.studio(H('reader'))).provider,'CONNECTED');
  assert.equal((await row('SELECT count(*)::int n FROM hon.creative_provider_jobs')).n,schoolJobsBefore,'no school provider job');
  await settleOpen();
 });

 const failed=results.filter(r=>r[1]!=='PASS');
 console.log(`${failed.length?'FAIL':'PASS'}: 0718 HQ creative provider jobs ${results.length-failed.length}/${results.length} (${results.map(r=>r.join(' ')).join(', ')})`);
 if(failed.length)process.exitCode=1;
}finally{
 await cleanup().catch(e=>console.error('cleanup failed',e));
 await Promise.all([admin.end(),restricted.end(),database.onModuleDestroy?.()]);
}
