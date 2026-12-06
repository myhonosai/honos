// Organization CRM AI team defaults and lead forms (0754) integrity proof, TEST MODE, disposable Champions Club database only.
// Owner (David, 2026-12-05, standing approval to build all of Organization CRM).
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
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM AI FORMS ${++groups}: ${n}`);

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
const item=(who,org,school,input,key=K())=>as(who,org,school,()=>call('SELECT hon.manage_organization_crm_item($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,K(),K()]));
const items=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_organization_crm($1) r',[who.subject])).then(r=>r.items);
const badges=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_school_organization_marketing($1) r',[who.subject]));
const byId=r=>Object.fromEntries(r.locations.map(l=>[l.schoolId,l]));

const aiBadges=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_school_organization_ai($1) r',[who.subject]));
const takeAi=(who,org,school,itemId)=>as(who,org,school,()=>call('SELECT hon.take_organization_ai_update($1,$2,$3,$4) r',[who.subject,itemId,K(),K()]));
const saveCard=(who,org,school,p)=>as(who,org,school,req=>call('SELECT hon.save_school_ai_training_item($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(p),K(),req,K()]));
const cardStatus=(who,org,school,p)=>as(who,org,school,req=>call('SELECT hon.set_school_ai_training_item_status($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(p),K(),req,K()]));
const saveSettings=(who,org,school,p)=>as(who,org,school,req=>call('SELECT hon.set_school_conversation_ai_settings($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(p),K(),req,K()]));
const card=async id=>(await q('SELECT * FROM hon.school_ai_training_items WHERE id=$1',[id]))[0];
const settings=async school=>(await q('SELECT * FROM hon.school_conversation_ai_settings WHERE school_id=$1',[school]))[0];
const pipeline=async(org,school,hidden=false)=>{const p=(await q("INSERT INTO hon.crm_pipelines(organization_id,school_id,name) VALUES($1,$2,'Leads') RETURNING id",[org,school]))[0].id;
 const st=[];for(const [i,name,terminal] of [[1,'New',null],[2,'Trial',null],[3,'Won','WON']])st.push((await q("INSERT INTO hon.crm_pipeline_stages(organization_id,school_id,pipeline_id,name,position,terminal_status,hidden_at) VALUES($1,$2,$3,$4,$5,$6::hon.lead_status,CASE WHEN $7 AND $5=1 THEN clock_timestamp() END) RETURNING id",[org,school,p,name,i,terminal,hidden]))[0].id);
 return {p,st};};
const FAQ=(o={})=>({kind:'FAQ',title:'Parking',question:'Where do we park?',body:'Free parking behind the building.',staffNote:null,...o});
const RULES=(o={})=>({handoffWords:['human','refund'],afterHoursText:'We are closed now; a coach answers in the morning.',smsMaxChars:320,chatMaxChars:600,languages:['en','es'],...o});
const FORM=(o={})=>({title:'Free trial class',description:'Book your first class.',optionalFields:['ageBand'],...o});

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const f of ['read_school_organization_ai(text)','take_organization_ai_update(text,uuid,uuid,uuid)','manage_organization_crm_item(text,jsonb,uuid,uuid,uuid)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 for(const f of ['organization_crm_ai_training_content(jsonb)','organization_crm_ai_settings_content(jsonb)','organization_crm_lead_form_content(jsonb)',
  'organization_crm_deliver_ai_training(uuid,uuid,uuid,uuid,uuid,boolean)','organization_crm_deliver_ai_settings(uuid,uuid,uuid,uuid,uuid,boolean)',
  'organization_crm_deliver_lead_form(uuid,uuid,uuid,uuid,uuid,boolean)','guard_organization_crm_ai_training()','guard_organization_crm_ai_settings()',
  'organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean)','organization_crm_checked_content(text,jsonb,uuid,uuid,text)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,false,f);
 for(const t of ['school_ai_training_items','school_conversation_ai_settings','public_lead_forms','organization_crm_deliveries'])
  assert.equal((await q("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+t]))[0].ok,false,t);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 for(const [a,b] of [['-- Organization CRM AI and forms exact verification (0754)','-- End Organization CRM AI and forms exact verification.'],['-- Organization CRM social exact verification (0753)','-- End Organization CRM social exact verification.']]){
  const section=canonical.slice(canonical.indexOf(a),canonical.indexOf(b));assert(section.length>200,a);await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));}
 pass('two new runtime entry points (School CRM read and Take update); every delivery helper and guard private; no table privilege; the canonical 011 sections (0753 and 0754) pass');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRMA synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRMA synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 const B=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[B.organizationId]);
 const C=(kind,mode,content,schools=[down,west,north],o={})=>item(g1,org,down,{operation:'CREATE',kind,mode,sendToNewLocations:true,schoolIds:schools,content,...o});

 // ---------- AI training cards ----------
 for(const bad of [FAQ({question:null}),FAQ({kind:'INSTRUCTION'}),FAQ({staffNote:'note'}),FAQ({kind:'DOCUMENT'}),FAQ({title:''}),FAQ({body:'x'.repeat(8001)}),
   FAQ({title:' Parking'}),{kind:'FAQ',title:'x',question:'q',body:'b'},{...FAQ(),fileId:K()}])
  await deny(C('AI_TRAINING','LOCKED',bad),'22023');
 await deny(item(solo,org,north,{operation:'CREATE',kind:'AI_TRAINING',mode:'LOCKED',sendToNewLocations:false,schoolIds:[north],content:FAQ()}),'42501');
 const locked=await C('AI_TRAINING','LOCKED',FAQ());
 const lb=byId(locked);
 assert.deepEqual([lb[down].result,lb[west].result,lb[north].result],['CREATED','CREATED','CREATED']);
 const wc=await card(lb[west].aiTrainingItemId);
 assert.deepEqual([wc.kind,wc.title,wc.question,wc.body,wc.status,wc.school_id],['FAQ','Parking','Where do we park?','Free parking behind the building.','ACTIVE',west]);
 await deny(saveCard(g1,org,west,{itemId:wc.id,expectedVersion:wc.version,kind:'FAQ',title:'Parking',question:'Where?',body:'Our own words.'}),'42501',/ORGANIZATION_LOCKED/);
 await deny(cardStatus(g1,org,west,{itemId:wc.id,expectedVersion:wc.version,status:'PAUSED'}),'42501',/ORGANIZATION_LOCKED/);
 await deny(cardStatus(g1,org,west,{itemId:wc.id,expectedVersion:wc.version,status:'DELETED'}),'42501',/ORGANIZATION_LOCKED/);
 await deny(C('AI_TRAINING','STARTING_POINT',FAQ({title:'PARKING'})),'23505');
 const lu=await item(g1,org,down,{operation:'UPDATE',itemId:locked.item.itemId,expectedRevision:locked.item.revision,content:FAQ({body:'Free parking behind the building and on Main St.'})});
 assert.equal(byId(lu)[west].result,'UPDATED');
 const wc2=await card(wc.id);assert.equal(wc2.body,'Free parking behind the building and on Main St.');assert.equal(wc2.version,wc.version+1);
 await deny(item(g1,org,down,{operation:'UPDATE',itemId:locked.item.itemId,expectedRevision:lu.item.revision,content:FAQ({kind:'COACHING',staffNote:'n'})}),'22023');
 // Starting point coaching card: local change marks it; newer waits; Take update replaces it; a deleted one stays deleted.
 const coach=FAQ({kind:'COACHING',title:'Price questions',question:'How much is it?',body:'Invite them to a free trial first.',staffNote:'Never quote prices by text.'});
 const sp=await C('AI_TRAINING','STARTING_POINT',coach,[west,north]);
 const swc=await card(byId(sp)[west].aiTrainingItemId);
 assert.equal(swc.staff_note,'Never quote prices by text.');
 await saveCard(g1,org,west,{itemId:swc.id,expectedVersion:swc.version,kind:'COACHING',title:'Price questions',question:'How much is it?',body:'West answer.',staffNote:'West note.'});
 let wb=(await aiBadges(g1,org,west)).trainingItems.find(x=>x.trainingItemId===swc.id);
 assert.deepEqual([wb.mode,wb.localChanged,wb.newerVersion],['STARTING_POINT',true,false]);
 const nc=await card(byId(sp)[north].aiTrainingItemId);
 await cardStatus(solo,org,north,{itemId:nc.id,expectedVersion:nc.version,status:'DELETED'});
 const spu=await item(g1,org,down,{operation:'UPDATE',itemId:sp.item.itemId,expectedRevision:sp.item.revision,content:{...coach,body:'Invite them to a free trial class first.'}});
 assert.equal(byId(spu)[west].result,'NEWER_VERSION_WAITING');assert.deepEqual([byId(spu)[north].result,byId(spu)[north].reason],['SKIPPED','AI_ITEM_DELETED']);
 assert.equal((await card(swc.id)).body,'West answer.','the location\'s own words stay');
 wb=(await aiBadges(g1,org,west)).trainingItems.find(x=>x.trainingItemId===swc.id);assert.equal(wb.newerVersion,true);
 await deny(takeAi(solo,org,north,locked.item.itemId),'P0002');
 const took=await takeAi(g1,org,west,sp.item.itemId);assert.equal(took.result,'UPDATED');
 assert.equal((await card(swc.id)).body,'Invite them to a free trial class first.');
 wb=(await aiBadges(g1,org,west)).trainingItems.find(x=>x.trainingItemId===swc.id);assert.deepEqual([wb.localChanged,wb.newerVersion],[false,false]);
 await deny(takeAi(g1,org,west,locked.item.itemId),'P0002'); // a LOCKED card has no Take update
 pass('a group AI training card (FAQ, instruction or coaching, the 0420 rules) becomes an ACTIVE card at each location; LOCKED ones cannot be edited, paused or deleted there and follow every group update; a STARTING_POINT card the location changed waits for Take update (conversation.ai.configure); a deleted one stays deleted');

 // ---------- AI reply rules ----------
 for(const bad of [RULES({handoffWords:['Human']}),RULES({languages:['fr']}),RULES({languages:[]}),RULES({smsMaxChars:100}),RULES({chatMaxChars:2000}),
   RULES({afterHoursText:'x'.repeat(321)}),{...RULES(),enabled:true},{...RULES(),modes:{SMS:'AUTOMATIC'}}])
  await deny(C('AI_REPLY_SETTINGS','LOCKED',bad),'22023');
 // West already has its own settings with AI on in ASSIST.
 await saveSettings(g1,org,west,{expectedVersion:0,enabled:true,modes:{SMS:'ASSIST',WEB_CHAT:'OFF',EMAIL:'OFF'},handoffWords:['manager'],afterHoursText:null,smsMaxChars:500,chatMaxChars:900,languages:['en']});
 const rules=await C('AI_REPLY_SETTINGS','LOCKED',RULES());
 const rb=byId(rules);
 assert.deepEqual([rb[down].result,rb[west].result,rb[north].result],['CREATED','LINKED','CREATED']);
 const ds=await settings(down),ws=await settings(west);
 assert.deepEqual([ds.enabled,ds.sms_mode,ds.web_chat_mode,ds.email_mode],[false,'OFF','OFF','OFF'],'new settings start with AI off');
 assert.deepEqual([ds.handoff_words,ds.languages,ds.sms_max_chars,ds.chat_max_chars],[['human','refund'],['en','es'],320,600]);
 assert.deepEqual([ws.enabled,ws.sms_mode,ws.handoff_words],[true,'ASSIST',['human','refund']],'the on switch and the modes stay the location\'s');
 await deny(C('AI_REPLY_SETTINGS','STARTING_POINT',RULES()),'23505');
 await deny(saveSettings(g1,org,west,{expectedVersion:ws.version,enabled:true,modes:{SMS:'ASSIST',WEB_CHAT:'OFF',EMAIL:'OFF'},handoffWords:['manager'],afterHoursText:null,smsMaxChars:320,chatMaxChars:600,languages:['en','es']}),'42501',/ORGANIZATION_LOCKED/);
 const off=await saveSettings(g1,org,west,{expectedVersion:ws.version,enabled:false,modes:{SMS:'OFF',WEB_CHAT:'OFF',EMAIL:'OFF'},handoffWords:['human','refund'],afterHoursText:ws.after_hours_text,smsMaxChars:320,chatMaxChars:600,languages:['en','es']});
 assert.equal(off.receipt.settings.enabled,false,'a location still switches its AI off and on under LOCKED rules');
 assert.equal((await aiBadges(g1,org,west)).settings.mode,'LOCKED');
 const ru=await item(g1,org,down,{operation:'UPDATE',itemId:rules.item.itemId,expectedRevision:rules.item.revision,content:RULES({languages:['en','ko','es']})});
 assert.equal(byId(ru)[north].result,'UPDATED');assert.deepEqual((await settings(north)).languages,['en','ko','es']);
 await deny(q("UPDATE hon.school_conversation_ai_settings SET handoff_words=ARRAY['x'], version=version+1 WHERE school_id=$1",[north]),'42501',/ORGANIZATION_LOCKED/);
 pass('group AI reply rules (one per organization; hand-off words, after-hours text, limits, languages) reach every location: new settings start with AI off, an existing location keeps its on switch and modes; under LOCKED a location cannot change the rules but can still turn its AI on or off; even a direct write is refused');

 // ---------- lead forms ----------
 await pipeline(org,down);const wp=await pipeline(org,west,true);
 for(const bad of [FORM({title:''}),FORM({optionalFields:['ssn']}),FORM({optionalFields:['ageBand','ageBand']}),FORM({description:'=cmd'}),{...FORM(),pipelineId:K()},{title:'x',description:''}])
  await deny(C('LEAD_FORM','STARTING_POINT',bad),'22023');
 await deny(C('LEAD_FORM','LOCKED',FORM()),'22023');
 const lf=await C('LEAD_FORM','STARTING_POINT',FORM());
 const fb=byId(lf);
 assert.deepEqual([fb[down].result,fb[west].result,fb[north].result,fb[north].reason],['CREATED','CREATED','SKIPPED','NO_PIPELINE']);
 const wf=(await q('SELECT * FROM hon.public_lead_forms WHERE id=$1',[fb[west].leadFormId]))[0];
 assert.deepEqual([wf.status,wf.title,wf.pipeline_id,wf.pipeline_stage_id,wf.campaign_id],['DRAFT','Free trial class',wp.p,wp.st[1],null],'the first open, shown stage');
 assert.equal((await q('SELECT count(*)::int c FROM hon.public_lead_form_versions WHERE form_id=$1',[wf.id]))[0].c,1);
 await deny(item(g1,org,down,{operation:'UPDATE',itemId:lf.item.itemId,expectedRevision:lf.item.revision,content:FORM({title:'Changed'})}),'22023');
 const pub=await as(g1,org,west,req=>call("SELECT hon.mutate_public_form($1,'publish',$2,$3::jsonb,$4,$5,$6) r",[g1.subject,wf.id,JSON.stringify({expectedVersion:1}),K(),req,K()]));
 assert.equal(pub.form.status,'PUBLISHED','the location publishes its own form');
 await pipeline(org,north);
 const again=await item(g1,org,down,{operation:'SEND',itemId:lf.item.itemId,expectedRevision:lf.item.revision,schoolIds:[down,west,north]});
 assert.deepEqual(again.locations.map(l=>byId(again)[l.schoolId].result).sort(),['CREATED','CURRENT','CURRENT'],'sent once per location');
 assert.deepEqual((await aiBadges(g1,org,west)).leadForms,[{formId:wf.id,itemId:lf.item.itemId}]);
 pass('a group lead form (0075 rules, always STARTING_POINT, never changed) becomes a DRAFT form at each location on its oldest pipeline\'s first open, shown stage; no pipeline skips; the location publishes it itself; sent once per location');

 // ---------- new location, stop, isolation ----------
 const east=(await add(org,'east')).schoolId;
 const eb=await aiBadges(g1,org,east);
 assert.equal(eb.settings.itemId,rules.item.itemId);
 assert.deepEqual(eb.trainingItems.map(x=>x.itemId).sort(),[locked.item.itemId,sp.item.itemId].sort());
 assert.deepEqual(eb.leadForms,[],'no pipeline at a brand-new location yet');
 assert.equal((await settings(east)).enabled,false);
 const cur=(await items(g1,org,down)).find(x=>x.itemId===locked.item.itemId);
 await item(g1,org,down,{operation:'STOP',itemId:cur.itemId,expectedRevision:cur.revision});
 const freed=await saveCard(g1,org,west,{itemId:wc.id,expectedVersion:(await card(wc.id)).version,kind:'FAQ',title:'Parking',question:'Where?',body:'Ours now.'});
 assert.equal(freed.receipt.item.body,'Ours now.');
 const bb=await aiBadges(g1,B.organizationId,B.schoolId).catch(e=>e);
 assert(bb instanceof Error||(bb.trainingItems.length===0&&bb.settings===null),'another organization sees nothing');
 pass('a new location gets every AI card and the reply rules marked for new locations (AI still off); stopping frees each card to edit; another organization sees nothing');
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
console.log(`Organization CRM AI and forms proof passed: ${groups} groups.`);
