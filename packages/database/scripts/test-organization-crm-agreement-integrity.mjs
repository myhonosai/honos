// Organization CRM membership agreement (0748) integrity proof, TEST MODE, disposable Champions Club database only. Owner (David,
// 2026-12-05): a live group owner writes the 0463 membership agreement (waiver) once and sends it to locations, LOCKED by default.
// Through the restricted runtime role it proves: the two new runtime entry points and private helpers; CREATE publishes the
// agreement as a new 0463 version at each location (drafts set to the same text) and identical text publishes nothing; one
// agreement per organization; School CRM cannot publish over a LOCKED agreement; a group update is a new version everywhere while
// earlier versions stay; STARTING_POINT keeps the location text, marks local publishes and offers Take update; STOP detaches; a
// location added later gets it; a replay writes nothing; bad content is refused; the canonical 011 section passes.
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
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM AGREEMENT ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`ocrma-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:ocrma:${n}:${K()}`,email:`ocrma-${n}-${tag}@example.invalid`});
const g1=person('group'),solo=person('solo');
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'OCRMA synthetic','OCRMA synthetic','OCRMA main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`ocrma-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'OCRMA '+slug,schoolSlug:`ocrma-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
const invite=async(school,who,extra={})=>{const tokenHash=hex();const x=await call("SELECT hon.manage_school_owner_invitation($1,'INVITE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({schoolId:school,email:who.email,tokenHash,ttlHours:24,...extra}),K()]);return {...x,tokenHash};};
const accept=(inv,who)=>call('SELECT hon.accept_school_owner_invitation($1,$2,$3::jsonb,$4) r',[who.subject,who.email,JSON.stringify({invitationId:inv.invitationId,tokenHash:inv.tokenHash,confirmation:'ACCEPT_SCHOOL_OWNER_INVITATION'}),K()]);
const principalOf=async who=>(await q('SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject=$1',[who.subject]))[0].id;

// Run work as a signed-in human at one school through the runtime role; work gets the request id. Commits unless it throws.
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
const manage=(who,org,school,input,key=K())=>as(who,org,school,()=>call('SELECT hon.manage_organization_crm_item($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,K(),K()]));
const read=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_organization_crm($1) r',[who.subject]));
const schoolAgreement=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_school_organization_agreement($1) r',[who.subject]));
const take=(who,org,school,item)=>as(who,org,school,()=>call('SELECT hon.take_organization_agreement_update($1,$2,$3,$4) r',[who.subject,item,K(),K()]));
// School CRM's own 0463 path: save the English draft, then publish it.
const localPublish=(who,org,school,title,body)=>as(who,org,school,async req=>{
  const dv=(await q("SELECT version FROM hon.membership_agreement_drafts WHERE school_id=$1 AND language='en'",[school]))[0]?.version??0;
  const d=await call('SELECT hon.save_membership_agreement_draft($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify({language:'en',title,body,expectedVersion:dv}),K(),req,K()]);
  const cur=(await q('SELECT coalesce(max(number),0)::int n FROM hon.membership_agreement_versions WHERE school_id=$1',[school]))[0].n;
  return call('SELECT hon.publish_membership_agreement($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify({expectedNumber:cur,drafts:[{language:'en',version:d.record.version}],schoolResponsible:true}),K(),req,K()]);
});
const current=async school=>(await q(`SELECT v.id,v.number,v.organization_item_version oiv,(SELECT title FROM hon.membership_agreement_texts t WHERE t.version_id=v.id AND t.language='en') title,
  (SELECT array_agg(language ORDER BY language) FROM hon.membership_agreement_texts t WHERE t.version_id=v.id) langs
  FROM hon.membership_agreement_versions v WHERE v.school_id=$1 ORDER BY v.number DESC LIMIT 1`,[school]))[0];
const draft=async school=>(await q("SELECT title FROM hon.membership_agreement_drafts WHERE school_id=$1 AND language='en'",[school]))[0]?.title;
const texts=(title,more={})=>({texts:{en:{title,body:'Synthetic agreement text for '+title+'.\nSecond line.'},...more}});

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const f of ['read_school_organization_agreement(text)','take_organization_agreement_update(text,uuid,uuid,uuid)','manage_organization_crm_item(text,jsonb,uuid,uuid,uuid)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 for(const f of ['organization_crm_agreement_manager(text)','organization_crm_agreement_content(jsonb)','organization_crm_checked_content(text,jsonb,uuid,uuid,text)',
  'organization_crm_publish_agreement(uuid,jsonb,uuid,integer,uuid,uuid)','organization_crm_deliver_agreement(uuid,uuid,uuid,uuid,uuid,boolean)',
  'organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean)','guard_organization_crm_agreement()','organization_crm_kind_ok(text)',
  'organization_crm_content_name(text,jsonb)','organization_crm_agreement_digests(uuid)','organization_crm_content_digests(jsonb)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,false,f);
 assert.equal((await q("SELECT has_table_privilege($1,'hon.membership_agreement_versions','INSERT,UPDATE') ok",[CHAMPIONS_RUNTIME_ROLE]))[0].ok,false);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const section=canonical.slice(canonical.indexOf('-- Organization CRM exact verification (0746'),canonical.indexOf('-- End Organization CRM exact verification.'));
 assert(section.includes('guard_organization_crm_agreement'));await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('two new runtime entry points, every agreement helper private, agreement versions not writable by the runtime; the canonical 011 section passes');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRMA synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRMA synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 // West already has its own agreement (version 1); North already has exactly the group text.
 await localPublish(g1,org,west,'West waiver','West text');
 const groupText=texts('Group waiver');
 await localPublish(g1,org,north,'Group waiver',groupText.texts.en.body);
 const westV1=await current(west),northV1=await current(north);

 // ---------- input ----------
 const base={operation:'CREATE',kind:'MEMBERSHIP_AGREEMENT',mode:'LOCKED',sendToNewLocations:true,schoolIds:'ALL'};
 for(const bad of [{texts:{ko:{title:'x',body:'y'}}},{texts:{en:{title:'',body:'y'}}},{texts:{en:{title:'<b>',body:'y'}}},{texts:{en:{title:'a',body:'y\u0001'}}},
   {texts:{en:{title:'a',body:'y'},fr:{title:'a',body:'y'}}},{texts:{en:{title:'a',body:'y',extra:1}}},{...texts('a'),extra:1},{texts:{en:{title:' a',body:'y'}}}])
  await deny(manage(g1,org,down,{...base,content:bad}),'22023');
 await deny(manage(solo,org,north,{...base,content:groupText}),'42501');
 pass('bad agreement content (English missing, empty or unsafe title, control characters, unknown language or keys) and a non-group owner are refused');

 // ---------- create + send (LOCKED) ----------
 const lock=await manage(g1,org,down,{...base,content:groupText});
 const res=Object.fromEntries(lock.locations.map(l=>[l.schoolId,l.result]));
 assert.deepEqual(res,{[down]:'CREATED',[west]:'LINKED',[north]:'LINKED'});
 const dv=await current(down),wv=await current(west),nv=await current(north);
 assert.deepEqual([dv.number,dv.title,dv.oiv,await draft(down)],[1,'Group waiver',1,'Group waiver']);
 assert.deepEqual([wv.number,wv.title,wv.oiv,await draft(west)],[2,'Group waiver',1,'Group waiver'],'LOCKED link publishes the group text as the next version');
 assert.equal((await q("SELECT title FROM hon.membership_agreement_texts WHERE version_id=$1",[westV1.id]))[0].title,'West waiver','earlier version kept');
 assert.deepEqual([nv.id,nv.number,nv.oiv],[northV1.id,1,null],'identical text publishes nothing, so families need not sign again');
 await deny(manage(g1,org,down,{...base,content:texts('Second')}),'23505',/NAME_EXISTS/);
 pass('CREATE publishes the agreement at each location (drafts too), links one with different text as a new version and one with the same text without a new version; one agreement per organization');

 // ---------- LOCKED at the location ----------
 await deny(localPublish(g1,org,west,'West change','x'),'42501',/ORGANIZATION_LOCKED/);
 assert.equal((await current(west)).number,2);
 // A full-length Spanish text (50000 characters, about 100 KB) fits in a group content version.
 const v2=texts('Group waiver 2026',{es:{title:'Exención',body:'Texto sintético.\n'+'é'.repeat(49983)}});
 assert.equal(v2.texts.es.body.length,50000);
 const u1=await manage(g1,org,down,{operation:'UPDATE',itemId:lock.item.itemId,expectedRevision:1,content:v2});
 assert.deepEqual(u1.locations.map(l=>l.result).sort(),['UPDATED','UPDATED','UPDATED']);
 for(const [s,n] of [[down,2],[west,3],[north,2]]){const c=await current(s);assert.deepEqual([c.number,c.title,c.oiv,c.langs],[n,'Group waiver 2026',2,['en','es']],s);}
 await deny(manage(g1,org,down,{operation:'UPDATE',itemId:lock.item.itemId,expectedRevision:2,content:v2}),'22023',/NO_CHANGE/);
 const rd=(await schoolAgreement(solo,org,north)).agreement;
 assert.deepEqual([rd.mode,rd.localChanged,rd.newerVersion,rd.deliveredVersion],['LOCKED',false,false,2]);
 await deny(take(solo,org,north,lock.item.itemId),'P0002');
 pass('School CRM cannot publish over a LOCKED agreement; a group update is a new agreement version at every location; Take update is only for Starting point');

 // ---------- STARTING_POINT, new location, stop ----------
 const rev=(await read(g1,org,down)).items.find(i=>i.itemId===lock.item.itemId).revision;
 const stop=await manage(g1,org,down,{operation:'STOP',itemId:lock.item.itemId,expectedRevision:rev});
 assert(stop.item.deliveries.every(d=>d.state==='DETACHED'));
 await localPublish(g1,org,west,'West own','West own text');
 assert.equal((await current(west)).title,'West own','after STOP the location publishes its own agreement again');
 const sp=await manage(g1,org,down,{...base,mode:'STARTING_POINT',sendToNewLocations:true,content:texts('Starter waiver')});
 assert.deepEqual(Object.fromEntries(sp.locations.map(l=>[l.schoolId,l.result])),{[down]:'LINKED',[west]:'LINKED',[north]:'LINKED'});
 assert.equal((await current(west)).title,'West own','STARTING_POINT link keeps the location text');
 const atWest=(await schoolAgreement(g1,org,west)).agreement;
 assert.deepEqual([atWest.mode,atWest.localChanged],['STARTING_POINT',true]);
 await localPublish(g1,org,north,'North own','North text');
 const u2=await manage(g1,org,down,{operation:'UPDATE',itemId:sp.item.itemId,expectedRevision:1,content:texts('Starter waiver v2')});
 const r2=Object.fromEntries(u2.locations.map(l=>[l.schoolId,l.result]));
 assert.deepEqual(r2,{[down]:'NEWER_VERSION_WAITING',[west]:'NEWER_VERSION_WAITING',[north]:'NEWER_VERSION_WAITING'});
 const atNorth=(await schoolAgreement(solo,org,north)).agreement;
 assert.deepEqual([atNorth.localChanged,atNorth.newerVersion,atNorth.latestVersion],[true,true,2]);
 const t=await take(solo,org,north,sp.item.itemId);
 assert.equal(t.result,'UPDATED');
 assert.deepEqual([(await current(north)).title,(await current(north)).oiv],['Starter waiver v2',2]);
 const after=(await schoolAgreement(solo,org,north)).agreement;
 assert.deepEqual([after.localChanged,after.newerVersion],[false,false]);
 const east=(await add(org,'east')).schoolId;
 assert.deepEqual([(await current(east)).title,(await current(east)).number],['Starter waiver v2',1],'a location added later gets the agreement');
 // A key replay returns the stored answer and writes nothing more.
 const key=K(),cmd={operation:'SEND',itemId:sp.item.itemId,expectedRevision:(await read(g1,org,down)).items.find(i=>i.itemId===sp.item.itemId).revision,schoolIds:[east]};
 const first=await manage(g1,org,down,cmd,key),again=await manage(g1,org,down,cmd,key);
 assert.deepEqual([first.replayed,again.replayed,again.locations[0].result],[false,true,'CURRENT']);
 pass('a STARTING_POINT agreement keeps location text, marks local publishes, waits as a newer version the location takes; STOP detaches; a new location gets it; replay writes nothing');
 console.log(`Organization CRM agreement proof passed: ${groups} groups.`);
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
