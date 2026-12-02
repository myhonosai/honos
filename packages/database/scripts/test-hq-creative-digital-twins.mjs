import { CHAMPIONS_OWNER_ROLE, CHAMPIONS_RUNTIME_ROLE, championsProofTargets, verifyChampionsProofConnection } from './champions-proof-target.mjs';
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
// 0725 HQ Creative Studio digital twins piece 1: own-likeness and own-voice consent, stored photo + voice, read back and
// delete. Real database, restricted runtime role, synthetic bytes only (no network, no provider, no payment).
// DISPOSABLE DATABASE ONLY. Each check runs on its own so one failure never hides another.
await import('./test-champions-proof-target.mjs');
const targets=championsProofTargets(process.env);
if(Object.keys(process.env).some(key=>/^(?:OPENAI|ANTHROPIC|OPENROUTER|DIRECT_LLM_API|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS|HEYGEN|HIGGSFIELD|ZERNIO|META|GOOGLE|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER))(?:_|$)/i.test(key)))throw new Error('Provider credentials/execution switches are forbidden.');
const admin=new pg.Client(targets.owner),restricted=new pg.Client(targets.runtime);
const K=()=>randomUUID();
const humans=Object.fromEntries(['marketer','marketer2','reader','stranger','leaver'].map(k=>[k,{id:randomUUID(),user:randomUUID(),subject:`hqtw-${k}-${randomUUID()}`,name:`Fixture ${k}`}]));
const H=k=>humans[k].subject,P=k=>humans[k].id;
const row=async(sql,params)=>(await admin.query(sql,params)).rows[0];
const rt=async(sql,params)=>(await restricted.query(sql,params)).rows[0].r;
const code=c=>e=>{assert.ok(String(e.message).includes(c)||e.code===c,`${c} expected, got ${e.code} ${e.message}`);return true;};
const refuse=(p,c)=>assert.rejects(p,code(c));
const results=[];
async function check(id,title,fn){try{await fn();results.push([id,'PASS']);console.log(`PASS ${id}: ${title}`);}catch(e){results.push([id,'FAIL']);console.error(`FAIL ${id}: ${title}\n`,e);}}
const tables=['hq_creative_twin_withdrawals','hq_creative_twin_media','hq_creative_twin_consents'];
async function cleanup(){
 await admin.query('ROLLBACK').catch(()=>{});
 await admin.query('BEGIN');try{
  for(const t of tables)await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
  const ps=Object.values(humans).map(h=>h.id),us=Object.values(humans).map(h=>h.user);
  const cs=(await admin.query('SELECT id FROM hon.hq_creative_twin_consents WHERE subject_principal_id=ANY($1::uuid[])',[ps])).rows.map(r=>r.id);
  for(const t of tables)await admin.query(`DELETE FROM hon.${t} WHERE ${t==='hq_creative_twin_consents'?'id':'consent_id'}=ANY($1::uuid[])`,[cs]);
  for(const t of tables)await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);
  await admin.query('DELETE FROM hon.hq_operator_grants WHERE principal_id=ANY($1::uuid[])',[ps]);
  await admin.query('DELETE FROM hon.principals WHERE id=ANY($1::uuid[])',[ps]);
  await admin.query('DELETE FROM hon.users WHERE id=ANY($1::uuid[])',[us]);
  await admin.query('COMMIT');
 }catch(e){await admin.query('ROLLBACK');throw e;}
}
// Synthetic media: a PNG header + padding, and a RIFF/WAVE header + silence.
const png=(n=200)=>Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(n,1)]);
const wav=(n=20000)=>{const b=Buffer.alloc(n);b.write('RIFF',0,'ascii');b.writeUInt32LE(n-8,4);b.write('WAVE',8,'ascii');return b;};
const consent=(patch={})=>({consentVersion:'HON-LIKENESS-VOICE-2026-12',ownLikeness:true,ownVoice:true,adult:true,marketingUse:true,
 signatureName:'Fixture Marketer',name:'Coach Me',photoContentType:'image/png',voiceTranscript:'Hi, I am the coach. Welcome to our school.',...patch});
const save=(who,p=consent(),photo=png(),voice=wav(),key=K())=>rt('SELECT hon.save_hq_creative_twin($1,$2::jsonb,$3,$4,$5) r',
 [H(who),JSON.stringify(p),Buffer.isBuffer(photo)?photo.toString('base64'):photo,Buffer.isBuffer(voice)?voice.toString('base64'):voice,key]);
const list=who=>rt('SELECT hon.read_hq_creative_twins($1) r',[H(who)]);
const media=(who,id,kind)=>rt('SELECT hon.read_hq_creative_twin_media($1,$2,$3) r',[H(who),id,kind]);
const del=(who,id)=>rt('SELECT hon.delete_hq_creative_twin($1,$2) r',[H(who),id]);

await Promise.all([admin.connect(),restricted.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(restricted,CHAMPIONS_RUNTIME_ROLE);
try{
 assert.equal((await admin.query("SELECT shobj_description(oid,'pg_database') m FROM pg_database WHERE datname=current_database()")).rows[0].m,'HON disposable Champions Club validation');
 await cleanup();
 await admin.query('BEGIN');
 for(const h of Object.values(humans)){await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)",[h.user,h.subject,`${h.user}@example.test`,h.name]);await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER',$3,true)",[h.id,h.user,h.name]);}
 for(const[who,perms]of [['marketer',['hq.marketing.manage']],['marketer2',['hq.marketing.manage']],['reader',['hq.marketing.read']],['leaver',['hq.marketing.manage']]])
  await admin.query("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OPERATOR',$2,clock_timestamp()-interval '1 hour')",[P(who),perms]);
 await admin.query('COMMIT');

 await check('DT0','ACL: the runtime runs exactly the four twin entry points; helpers are not granted; the three tables are deny-all with forced RLS',async()=>{
  const can=sig=>restricted.query("SELECT has_function_privilege(current_user,$1,'EXECUTE') a",[sig]).then(r=>r.rows[0].a);
  for(const s of ['hon.save_hq_creative_twin(text,jsonb,text,text,uuid)','hon.read_hq_creative_twins(text)','hon.read_hq_creative_twin_media(text,uuid,text)','hon.delete_hq_creative_twin(text,uuid)'])assert.equal(await can(s),true,s);
  for(const s of ['hon.hq_creative_twin_voice_ok(bytea)','hon.guard_hq_creative_twin_media()','hon.hq_creative_twin_live(uuid)','hon.hq_creative_twin_json(hon.hq_creative_twin_consents,uuid)'])assert.equal(await can(s),false,s);
  for(const t of tables){
   for(const p of ['SELECT','INSERT','UPDATE','DELETE'])assert.equal((await restricted.query('SELECT has_table_privilege(current_user,$1,$2) a',['hon.'+t,p])).rows[0].a,false,`${t} ${p}`);
   assert.deepEqual(await row('SELECT relrowsecurity r,relforcerowsecurity f FROM pg_class WHERE oid=$1::regclass',['hon.'+t]),{r:true,f:true},t);
   assert.equal((await row('SELECT count(*)::int n FROM pg_policy WHERE polrelid=$1::regclass',['hon.'+t])).n,0,t);
  }
 });

 await check('DT1','an HQ marketing manager saves their own twin with signed consent; replay returns it; same key + other content refused; readers and strangers cannot save',async()=>{
  const key=K();
  const a=await save('marketer',consent(),png(),wav(),key);
  assert.deepEqual([a.replayed,a.twin.status,a.twin.mine,a.twin.name,a.twin.photoByteSize,a.twin.voiceByteSize],[false,'ACTIVE',true,'Coach Me',208,20000]);
  assert.equal((await save('marketer',consent(),png(),wav(),key)).replayed,true);
  await refuse(save('marketer',consent(),png(),wav(20004),key),'SAAS_KEY_REUSED');
  await refuse(save('marketer',consent({name:'Other'}),png(),wav(),key),'SAAS_KEY_REUSED');
  await refuse(save('reader'),'SAAS_FORBIDDEN');
  await refuse(save('stranger'),'SAAS_FORBIDDEN');
  const c=await row('SELECT * FROM hon.hq_creative_twin_consents WHERE id=$1',[a.twin.twinId]);
  assert.equal(c.subject_principal_id,P('marketer'));
  assert.equal(c.voice_sha256,createHash('sha256').update(wav()).digest('hex'));
  assert.deepEqual([c.attests_own_likeness,c.attests_own_voice,c.attests_adult,c.attests_marketing_use,c.consent_version],[true,true,true,true,'HON-LIKENESS-VOICE-2026-12']);
 });

 await check('DT2','every attestation, the wording version and the media are checked: no missing consent, no other version, no fake WAV, no oversize, no extra fields',async()=>{
  for(const k of ['ownLikeness','ownVoice','adult','marketingUse'])await refuse(save('marketer2',consent({[k]:false})),'INVALID_SAAS_INPUT');
  await refuse(save('marketer2',consent({consentVersion:'HON-LIKENESS-2026-11-12'})),'INVALID_SAAS_INPUT');
  await refuse(save('marketer2',{...consent(),subjectPrincipalId:P('marketer')}),'INVALID_SAAS_INPUT');
  await refuse(save('marketer2',consent({signatureName:' x'})),'INVALID_SAAS_INPUT');
  await refuse(save('marketer2',consent({voiceTranscript:''})),'INVALID_SAAS_INPUT');
  const notWav=Buffer.alloc(20000,7);await refuse(save('marketer2',consent(),png(),notWav),'CREATIVE_TWIN_VOICE_INVALID');
  await refuse(save('marketer2',consent(),png(),wav(1000)),'CREATIVE_TWIN_VOICE_INVALID');
  await refuse(save('marketer2',consent(),png(),wav(921600+4)),'INVALID_SAAS_INPUT');
  await refuse(save('marketer2',consent(),png(600000)),'INVALID_SAAS_INPUT');
  await refuse(save('marketer2',consent({photoContentType:'image/jpeg'})),'CREATIVE_AVATAR_PHOTO_INVALID');
  await refuse(save('marketer2',consent(),'not base64!'),'INVALID_SAAS_INPUT');
  assert.equal((await row('SELECT count(*)::int n FROM hon.hq_creative_twin_consents WHERE subject_principal_id=$1',[P('marketer2')])).n,0);
 });

 await check('DT3','only the person reads their own photo and voice back; HQ readers see the list (never the bytes); strangers are refused',async()=>{
  const t=(await list('marketer')).twins.find(x=>x.mine);
  const ph=await media('marketer',t.twinId,'PHOTO'),vo=await media('marketer',t.twinId,'VOICE');
  assert.equal(Buffer.from(ph.data,'base64').equals(png()),true);assert.equal(vo.contentType,'audio/wav');assert.equal(Buffer.from(vo.data,'base64').equals(wav()),true);
  await refuse(media('marketer2',t.twinId,'PHOTO'),'SAAS_UNAVAILABLE');
  await refuse(media('reader',t.twinId,'VOICE'),'SAAS_UNAVAILABLE');
  await refuse(media('marketer',t.twinId,'VIDEO'),'INVALID_SAAS_INPUT');
  const r=await list('reader');
  assert.ok(r.twins.some(x=>x.twinId===t.twinId&&!x.mine));assert.equal(r.canManage,false);
  assert.ok(!/"data"|"photo"|"voice"|sha256/i.test(JSON.stringify(r)),'no bytes or hashes in the list');
  await refuse(list('stranger'),'SAAS_FORBIDDEN');
 });

 await check('DT4','saving again replaces and erases the previous twin (REPLACED); records are immutable and media cannot be changed',async()=>{
  const first=(await list('marketer')).twins.find(x=>x.mine&&x.status==='ACTIVE');
  const next=(await save('marketer',consent({name:'Coach Me Two'}))).twin;
  const after=(await list('marketer')).twins;
  assert.equal(after.find(x=>x.twinId===first.twinId).status,'WITHDRAWN');assert.equal(after.find(x=>x.twinId===first.twinId).withdrawnReason,'REPLACED');
  assert.equal(after.find(x=>x.twinId===next.twinId).status,'ACTIVE');
  assert.equal((await row('SELECT count(*)::int n FROM hon.hq_creative_twin_media WHERE subject_principal_id=$1',[P('marketer')])).n,1);
  await refuse(media('marketer',first.twinId,'PHOTO'),'SAAS_UNAVAILABLE');
  await refuse(admin.query("UPDATE hon.hq_creative_twin_consents SET name='Changed' WHERE id=$1",[next.twinId]),'HQ_CREATIVE_RECORD_IMMUTABLE');
  await refuse(admin.query("UPDATE hon.hq_creative_twin_media SET photo_content_type='image/png' WHERE consent_id=$1",[next.twinId]),'CREATIVE_TWIN_MEDIA_IMMUTABLE');
  await refuse(admin.query('DELETE FROM hon.hq_creative_twin_withdrawals WHERE consent_id=$1',[first.twinId]),'HQ_CREATIVE_RECORD_IMMUTABLE');
 });

 await check('DT5','delete erases the bytes and keeps the consent as proof; the person or an HQ manager may delete, a reader may not; leaving HQ marketing makes a twin INACTIVE, and its person can still delete it',async()=>{
  const mine=(await list('marketer')).twins.find(x=>x.mine&&x.status==='ACTIVE');
  await refuse(del('reader',mine.twinId),'SAAS_UNAVAILABLE');
  await refuse(del('stranger',mine.twinId),'SAAS_UNAVAILABLE');
  const d=await del('marketer',mine.twinId);
  assert.deepEqual([d.twin.status,d.twin.withdrawnReason],['WITHDRAWN','DELETED_BY_SUBJECT']);
  assert.equal((await row('SELECT count(*)::int n FROM hon.hq_creative_twin_media WHERE consent_id=$1',[mine.twinId])).n,0);
  assert.equal((await row('SELECT count(*)::int n FROM hon.hq_creative_twin_consents WHERE id=$1',[mine.twinId])).n,1);
  assert.equal((await del('marketer',mine.twinId)).twin.status,'WITHDRAWN');
  const other=(await save('marketer2',consent({signatureName:'Fixture Two'}))).twin;
  const byHq=await del('marketer',other.twinId);assert.equal(byHq.twin.withdrawnReason,'DELETED_BY_HQ');
  const leaver=(await save('leaver',consent({signatureName:'Fixture Leaver'}))).twin;
  assert.equal(await row('SELECT hon.hq_creative_twin_live($1) l',[leaver.twinId]).then(r=>r.l),true);
  await admin.query("UPDATE hon.hq_operator_grants SET effective_until=clock_timestamp() WHERE principal_id=$1",[P('leaver')]);
  assert.equal(await row('SELECT hon.hq_creative_twin_live($1) l',[leaver.twinId]).then(r=>r.l),false);
  assert.equal((await list('reader')).twins.find(x=>x.twinId===leaver.twinId).status,'INACTIVE');
  const own=await list('leaver');assert.equal(own.twins.length,1);assert.equal(own.canManage,false);
  assert.equal((await del('leaver',leaver.twinId)).twin.withdrawnReason,'DELETED_BY_SUBJECT');
 });

 const bad=results.filter(r=>r[1]!=='PASS');
 console.log(`${bad.length?'FAIL':'PASS'}: 0725 HQ creative digital twins ${results.length-bad.length}/${results.length} (${results.map(r=>r.join(' ')).join(', ')})`);
 if(bad.length)process.exitCode=1;
}finally{
 await cleanup().catch(e=>console.error('cleanup failed',e));
 await Promise.all([admin.end(),restricted.end()]);
}
