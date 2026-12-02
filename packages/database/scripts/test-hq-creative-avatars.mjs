import { CHAMPIONS_OWNER_ROLE, CHAMPIONS_RUNTIME_ROLE, championsProofTargets, verifyChampionsProofConnection } from './champions-proof-target.mjs';
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
// 0723 HQ Creative Studio avatars: HQ avatar looks and talking videos paid from the HQ creative budget, through the
// unchanged HQ generation path. Real database, restricted runtime role, synthetic model codes only (no network, no provider,
// no payment). DISPOSABLE DATABASE ONLY. Each check runs on its own so one failure never hides another.
await import('./test-champions-proof-target.mjs');
const targets=championsProofTargets(process.env);
if(Object.keys(process.env).some(key=>/^(?:OPENAI|ANTHROPIC|OPENROUTER|DIRECT_LLM_API|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS|HEYGEN|HIGGSFIELD|ZERNIO|META|GOOGLE|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER))(?:_|$)/i.test(key)))throw new Error('Provider credentials/execution switches are forbidden.');
const admin=new pg.Client(targets.owner),restricted=new pg.Client(targets.runtime);
const K=()=>randomUUID();
const humans=Object.fromEntries(['owner','marketer','marketer2','reader','stranger'].map(k=>[k,{id:randomUUID(),user:randomUUID(),subject:`hqav-${k}-${randomUUID()}`,name:`Fixture ${k}`}]));
const H=k=>humans[k].subject,P=k=>humans[k].id;
const tables=['hq_creative_avatar_videos','hq_creative_avatars','hq_creative_asset_reviews','hq_creative_stored_objects','hq_creative_provider_jobs','hq_creative_requests','hq_creative_generation_assets','hq_creative_generations','hq_creative_budget_changes','hq_creative_budget_periods'];
let createdRates=null;const createdProviders=[];
const row=async(sql,params)=>(await admin.query(sql,params)).rows[0];
const rt=async(sql,params)=>(await restricted.query(sql,params)).rows[0].r;
const code=c=>e=>{assert.ok(String(e.message).includes(c)||e.code===c,`${c} expected, got ${e.code} ${e.message}`);return true;};
const refuse=(p,c)=>assert.rejects(p,code(c));
const results=[];
async function check(id,title,fn){try{await fn();results.push([id,'PASS']);console.log(`PASS ${id}: ${title}`);}catch(e){results.push([id,'FAIL']);console.error(`FAIL ${id}: ${title}\n`,e);}}

async function cleanup(){
 await admin.query('ROLLBACK').catch(()=>{});
 await admin.query('BEGIN');try{
  for(const t of [...tables,'saas_creative_rates','saas_creative_rate_versions'])await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
  const ps=Object.values(humans).map(h=>h.id),us=Object.values(humans).map(h=>h.user);
  const gs=(await admin.query('SELECT id FROM hon.hq_creative_generations WHERE requested_by=ANY($1::uuid[])',[ps])).rows.map(r=>r.id);
  await admin.query('DELETE FROM hon.hq_creative_avatar_videos WHERE created_by=ANY($1::uuid[])',[ps]);
  await admin.query('DELETE FROM hon.hq_creative_avatars WHERE created_by=ANY($1::uuid[])',[ps]);
  await admin.query('DELETE FROM hon.hq_creative_generation_assets WHERE generation_id=ANY($1::uuid[])',[gs]);
  await admin.query('DELETE FROM hon.hq_creative_generations WHERE id=ANY($1::uuid[])',[gs]);
  await admin.query('DELETE FROM hon.hq_creative_budget_changes WHERE actor_principal_id=ANY($1::uuid[])',[ps]);
  await admin.query('DELETE FROM hon.hq_creative_budget_periods WHERE set_by=ANY($1::uuid[])',[ps]);
  if(createdRates){await admin.query('DELETE FROM hon.saas_creative_rates WHERE rate_version_id=$1',[createdRates]);await admin.query('DELETE FROM hon.saas_creative_rate_versions WHERE id=$1',[createdRates]);}
  for(const t of [...tables,'saas_creative_rates','saas_creative_rate_versions'])await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);
  for(const p of createdProviders)await admin.query('DELETE FROM hon.hq_ai_provider_connections WHERE provider_id=$1',[p]);
  await admin.query('DELETE FROM hon.hq_operator_grants WHERE principal_id=ANY($1::uuid[])',[ps]);
  await admin.query('DELETE FROM hon.principals WHERE id=ANY($1::uuid[])',[ps]);
  await admin.query('DELETE FROM hon.users WHERE id=ANY($1::uuid[])',[us]);
  await admin.query('COMMIT');
 }catch(e){await admin.query('ROLLBACK');throw e;}
}
async function forced(table,sql,params){
 await admin.query('BEGIN');try{await admin.query(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);await admin.query(sql,params);
  await admin.query(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);await admin.query('COMMIT');}catch(e){await admin.query('ROLLBACK');throw e;}
}
const synth=m=>JSON.stringify({providerId:'HIGGSFIELD',modelCode:m});
const look=(patch={})=>({name:'Coach Kai',style:'REALISTIC',description:'Friendly martial arts coach in a navy HON polo, studio light.',...patch});
const createAvatar=(who,p,key=K(),model='synthetic-image-1')=>rt('SELECT hon.create_hq_creative_avatar($1,$2::jsonb,$3::jsonb,$4) r',[H(who),JSON.stringify(p),synth(model),key]);
const clip=(avatarId,patch={})=>({avatarId,script:'Welcome to HON OS. Here is how your school grows.',seconds:10,format:'PORTRAIT',...patch});
const createVideo=(who,p,key=K(),model='synthetic-video-1')=>rt('SELECT hon.create_hq_creative_avatar_video($1,$2::jsonb,$3::jsonb,$4) r',[H(who),JSON.stringify(p),synth(model),key]);
const record=(who,id,p)=>rt('SELECT hon.record_hq_creative_generation_result($1,$2,$3::jsonb) r',[H(who),id,JSON.stringify(p)]);
const portrait={outcome:'SUCCEEDED',finalUnits:1,providerCostMicrounits:900,providerCostBasis:'HON_ESTIMATE',failureReason:null,
 assets:[{mediaType:'image/png',width:768,height:1024,durationSeconds:null,providerAssetReference:'synthetic:avatar:1'}]};
const failed={outcome:'FAILED',finalUnits:null,providerCostMicrounits:0,providerCostBasis:'HON_ESTIMATE',failureReason:'PROVIDER_REJECTED',assets:null};
const settleOpen=async()=>{for(const g of (await admin.query("SELECT id FROM hon.hq_creative_generations WHERE status='GENERATING' AND requested_by=ANY($1::uuid[])",[Object.values(humans).map(h=>h.id)])).rows)
 await forced('hq_creative_generations',"UPDATE hon.hq_creative_generations SET status='FAILED',failure_reason='INVALID_REQUEST',cost_status='RECORDED',provider_cost_microunits=0,completed_at=greatest(clock_timestamp(),created_at) WHERE id=$1",[g.id]);};

await Promise.all([admin.connect(),restricted.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(restricted,CHAMPIONS_RUNTIME_ROLE);
try{
 assert.equal((await admin.query("SELECT shobj_description(oid,'pg_database') m FROM pg_database WHERE datname=current_database()")).rows[0].m,'HON disposable Champions Club validation');
 await cleanup();
 await admin.query('BEGIN');
 for(const h of Object.values(humans)){await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)",[h.user,h.subject,`${h.user}@example.test`,h.name]);await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER',$3,true)",[h.id,h.user,h.name]);}
 for(const[who,role,perms]of [['owner','HON_HQ_OWNER',[]],['marketer','HON_HQ_OPERATOR',['hq.marketing.manage']],['marketer2','HON_HQ_OPERATOR',['hq.marketing.manage']],['reader','HON_HQ_OPERATOR',['hq.marketing.read']]])
  await admin.query("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,$2,$3,clock_timestamp()-interval '1 hour')",[P(who),role,perms]);
 if((await admin.query("INSERT INTO hon.hq_ai_provider_connections(provider_id,display_name,state) VALUES('HIGGSFIELD','Fixture provider','DISABLED') ON CONFLICT DO NOTHING RETURNING provider_id")).rowCount)createdProviders.push('HIGGSFIELD');
 assert.equal((await admin.query("SELECT 1 FROM hon.saas_creative_rate_versions WHERE status='PUBLISHED'")).rowCount,0,'no other published rates in the disposable database');
 createdRates=(await admin.query("INSERT INTO hon.saas_creative_rate_versions(rate_version,status,terms_reference,published_by_principal_id,published_at) VALUES((SELECT coalesce(max(rate_version),0)+1 FROM hon.saas_creative_rate_versions),'PUBLISHED','Fixture provisional creative rates (not final prices)',$1,clock_timestamp()) RETURNING id",[P('owner')])).rows[0].id;
 for(const[op,kind,unit,cr,max]of [['image.generate','IMAGE','IMAGE',10,4],['avatar.create','IMAGE','IMAGE',10,1],['avatar.video','VIDEO','VIDEO_SECOND',15,60]])
  await admin.query("INSERT INTO hon.saas_creative_rates(rate_version_id,operation_code,media_kind,display_name,billing_unit,credits_per_unit,max_units_per_request,rate_basis) VALUES($1,$2,$3,$2,$4,$5,$6,'PROVISIONAL')",[createdRates,op,kind,unit,cr,max]);
 await admin.query('COMMIT');

 await check('HA0','ACL: the runtime runs exactly the four avatar entry points; helpers and the guard are not granted; both tables are deny-all with forced RLS',async()=>{
  const can=sig=>restricted.query("SELECT has_function_privilege(current_user,$1,'EXECUTE') a",[sig]).then(r=>r.rows[0].a);
  for(const s of ['hon.create_hq_creative_avatar(text,jsonb,jsonb,uuid)','hon.create_hq_creative_avatar_video(text,jsonb,jsonb,uuid)','hon.read_hq_creative_avatars(text)','hon.read_hq_creative_avatar(text,uuid)'])assert.equal(await can(s),true,s);
  for(const s of ['hon.guard_hq_creative_avatar_generation()','hon.hq_creative_avatar_status(text)','hon.hq_creative_avatar_json(hon.hq_creative_avatars)','hon.hq_creative_avatar_video_json(hon.hq_creative_avatar_videos)'])assert.equal(await can(s),false,s);
  for(const t of ['hq_creative_avatars','hq_creative_avatar_videos']){
   for(const p of ['SELECT','INSERT','UPDATE','DELETE'])assert.equal((await restricted.query('SELECT has_table_privilege(current_user,$1,$2) a',['hon.'+t,p])).rows[0].a,false,`${t} ${p}`);
   assert.deepEqual(await row('SELECT relrowsecurity r,relforcerowsecurity f FROM pg_class WHERE oid=$1::regclass',['hon.'+t]),{r:true,f:true},t);
   assert.equal((await row('SELECT count(*)::int n FROM pg_policy WHERE polrelid=$1::regclass',['hon.'+t])).n,0,t);
  }
 });

 await check('HA1','an HQ marketing manager creates an avatar through one HQ avatar.create generation (1 image, PORTRAIT, published rate); replay returns it; same key + other body refused; readers and strangers cannot create',async()=>{
  const key=K();
  const a=await createAvatar('marketer',look(),key);
  assert.deepEqual([a.replayed,a.avatar.status,a.avatar.name,a.avatar.style],[false,'CREATING','Coach Kai','REALISTIC']);
  const g=a.avatar.generation;
  assert.deepEqual([g.operationCode,g.mediaKind,g.units,g.format,g.reservedCredits,g.status],['avatar.create','IMAGE',1,'PORTRAIT',10,'GENERATING']);
  const again=await createAvatar('marketer',look(),key);
  assert.deepEqual([again.replayed,again.avatar.avatarId],[true,a.avatar.avatarId]);
  await refuse(createAvatar('marketer',look({name:'Other'}),key),'SAAS_KEY_REUSED');
  await refuse(createAvatar('reader',look()),'SAAS_FORBIDDEN');
  await refuse(createAvatar('stranger',look()),'SAAS_FORBIDDEN');
  await refuse(createAvatar('marketer',look({style:'ANIME'})),'INVALID_SAAS_INPUT');
  await refuse(createAvatar('marketer',{...look(),extra:1}),'INVALID_SAAS_INPUT');
  assert.equal((await row('SELECT count(*)::int n FROM hon.hq_creative_avatars WHERE created_by=$1',[P('marketer')])).n,1);
  await settleOpen();
 });

 await check('HA2','the generic HQ entry point can never create an avatar.* charge (no orphan avatar generation)',async()=>{
  for(const op of ['avatar.create','avatar.video'])
   await refuse(rt('SELECT hon.create_hq_creative_generation($1,$2::jsonb,$3::jsonb,$4) r',[H('marketer'),JSON.stringify({operationCode:op,units:1,format:'PORTRAIT',prompt:'Orphan avatar attempt',campaignId:null}),synth('synthetic-image-1'),K()]),'CREATIVE_AVATAR_REQUIRED');
  assert.equal((await row("SELECT count(*)::int n FROM hon.hq_creative_generations WHERE requested_by=$1 AND operation_code LIKE 'avatar.%' AND id NOT IN (SELECT generation_id FROM hon.hq_creative_avatars)",[P('marketer')])).n,0);
 });

 await check('HA3','a video needs a READY HQ avatar: refused while CREATING and after a failed look; after the look is recorded the video reserves avatar.video per second; replay and key reuse',async()=>{
  const a=(await createAvatar('marketer',look({name:'Coach Lena'}))).avatar;
  await refuse(createVideo('marketer',clip(a.avatarId)),'CREATIVE_AVATAR_NOT_READY');
  const done=await record('marketer',a.generation.generationId,portrait);
  assert.equal(done.generation.status,'SUCCEEDED');
  const read=await rt('SELECT hon.read_hq_creative_avatar($1,$2) r',[H('reader'),a.avatarId]);
  assert.equal(read.status,'READY');assert.equal(read.generation.assets.length,1);
  const key=K();
  const v=await createVideo('marketer2',clip(a.avatarId),key);
  assert.deepEqual([v.replayed,v.video.status,v.video.seconds,v.video.generation.operationCode,v.video.generation.mediaKind,v.video.generation.units,v.video.generation.reservedCredits],[false,'CREATING',10,'avatar.video','VIDEO',10,150]);
  assert.equal((await createVideo('marketer2',clip(a.avatarId),key)).replayed,true);
  await refuse(createVideo('marketer2',clip(a.avatarId,{seconds:12}),key),'SAAS_KEY_REUSED');
  for(const bad of [{seconds:4},{seconds:61},{format:'WIDE'},{script:''}])await refuse(createVideo('marketer',clip(a.avatarId,bad)),'INVALID_SAAS_INPUT');
  await refuse(createVideo('marketer',clip(K())),'SAAS_UNAVAILABLE');
  await refuse(createVideo('reader',clip(a.avatarId)),'SAAS_FORBIDDEN');
  await settleOpen();
  const b=(await createAvatar('marketer',look({name:'Coach Max'}))).avatar;
  await record('marketer',b.generation.generationId,failed);
  await refuse(createVideo('marketer',clip(b.avatarId)),'CREATIVE_AVATAR_NOT_READY');
 });

 await check('HA4','fair use: at most 12 HQ avatars that are not failed or resolved not charged',async()=>{
  const live=async()=>(await row("SELECT count(*)::int n FROM hon.hq_creative_avatars a JOIN hon.hq_creative_generations g ON g.id=a.generation_id WHERE g.status NOT IN ('FAILED','RESOLVED_NOT_CHARGED')")).n;
  while(await live()<12){const a=(await createAvatar('marketer',look({name:`Coach ${await live()}`}))).avatar;await record('marketer',a.generation.generationId,portrait);}
  await refuse(createAvatar('marketer',look({name:'One too many'})),'CREATIVE_AVATAR_LIMIT_REACHED');
 });

 await check('HA5','reads: HQ marketing readers see avatars and videos with their generations; strangers cannot; records are immutable',async()=>{
  const list=await rt('SELECT hon.read_hq_creative_avatars($1) r',[H('reader')]);
  assert.ok(list.avatars.length>=12);assert.ok(list.videos.length>=1);assert.equal(list.limit,50);
  assert.ok(!/synthetic|HIGGSFIELD|providerCost/.test(JSON.stringify(list)),'no provider, model or cost in the view');
  await refuse(rt('SELECT hon.read_hq_creative_avatars($1) r',[H('stranger')]),'SAAS_FORBIDDEN');
  const id=list.avatars[0].avatarId;
  await refuse(admin.query("UPDATE hon.hq_creative_avatars SET name='Changed' WHERE id=$1",[id]),'');
  await refuse(admin.query('DELETE FROM hon.hq_creative_avatar_videos WHERE id=$1',[list.videos[0].videoId]),'');
 });

 const bad=results.filter(r=>r[1]!=='PASS');
 console.log(`${bad.length?'FAIL':'PASS'}: 0723 HQ creative avatars ${results.length-bad.length}/${results.length} (${results.map(r=>r.join(' ')).join(', ')})`);
 if(bad.length)process.exitCode=1;
}finally{
 await cleanup().catch(e=>console.error('cleanup failed',e));
 await Promise.all([admin.end(),restricted.end()]);
}
