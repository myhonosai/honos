// Organization CRM social posts, suggested boosts and designs (0753) integrity proof, TEST MODE, disposable Champions Club
// database only. Owner (David, 2026-12-05, standing approval; posts, ads, creatives Starting point; the group picks per post: publish now or each location approves).
import { CHAMPIONS_OWNER_ROLE, CHAMPIONS_RUNTIME_ROLE, championsProofTargets, verifyChampionsProofConnection } from './champions-proof-target.mjs';
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID as K, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
await import('./test-champions-proof-target.mjs');
const targets=championsProofTargets(process.env);
if(Object.keys(process.env).some(key=>/^(?:OPENAI|ANTHROPIC|OPENROUTER|DIRECT_LLM_API|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS|HEYGEN|HIGGSFIELD|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER))(?:_|$)/i.test(key)))throw new Error('Provider credentials/execution switches are forbidden.');
const admin=new pg.Client(targets.owner),rt=new pg.Client(targets.runtime);
const q=async(sql,args=[])=>(await admin.query(sql,args)).rows;
const call=async(sql,args)=>(await rt.query(sql,args)).rows[0].r;
const deny=(p,code,msg)=>assert.rejects(p,e=>{assert.equal(e.code,code,e.stack);if(msg)assert.match(e.message,msg);return true;});
const hex=()=>randomBytes(32).toString('hex');
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM SOCIAL ${++groups}: ${n}`);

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
const item=(who,org,school,input,key=K())=>as(who,org,school,()=>call('SELECT hon.manage_organization_crm_item($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,K(),K()]));
const items=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_organization_crm($1) r',[who.subject])).then(r=>r.items);
const badges=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_school_organization_marketing($1) r',[who.subject]));
const takeUpdate=(who,org,school,template)=>as(who,org,school,()=>call('SELECT hon.take_organization_template_update($1,$2,$3,$4) r',[who.subject,template,K(),K()]));
const branding=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_school_page_branding($1) r',[who.subject])).then(r=>r.branding);
const saveBranding=(who,org,school,b,expectedVersion)=>as(who,org,school,req=>call('SELECT hon.save_school_page_branding($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify({branding:b,expectedVersion}),K(),req,K()]));
const templates=(who,org,school,p={})=>as(who,org,school,()=>call('SELECT hon.read_school_message_templates($1,$2::jsonb) r',[who.subject,JSON.stringify(p)])).then(r=>r.templates);
const saveTemplate=(who,org,school,t)=>as(who,org,school,req=>call('SELECT hon.save_school_message_template($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(t),K(),req,K()]));
const templateStatus=(who,org,school,t)=>as(who,org,school,req=>call('SELECT hon.set_school_message_template_status($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(t),K(),req,K()]));
const announcements=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_school_announcements($1) r',[who.subject])).then(r=>r.announcements);
const publish=(who,org,school,p)=>as(who,org,school,req=>call('SELECT hon.publish_school_announcement($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(p),K(),req,K()]));
const withdraw=(who,org,school,p)=>as(who,org,school,req=>call('SELECT hon.withdraw_school_announcement($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(p),K(),req,K()]));
const byId=r=>Object.fromEntries(r.locations.map(l=>[l.schoolId,l]));

const takeDesign=(who,org,school,design)=>as(who,org,school,()=>call('SELECT hon.take_organization_design_update($1,$2,$3,$4) r',[who.subject,design,K(),K()]));
const posts=(who,org,school)=>as(who,org,school,()=>call("SELECT hon.read_school_social_posts($1,now()-interval '1 day',now()+interval '1 day') r",[who.subject])).then(r=>r.posts??r);
const saveDesign=(who,org,school,p)=>as(who,org,school,req=>call('SELECT hon.save_school_creative_design($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(p),K(),req,K()])).then(r=>r.design);
const designStatus=(who,org,school,p)=>as(who,org,school,req=>call('SELECT hon.set_school_creative_design_status($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(p),K(),req,K()])).then(r=>r.design);
const design=async id=>(await q('SELECT * FROM hon.school_creative_designs WHERE id=$1',[id]))[0];
const chunk=(type,data)=>{const b=Buffer.alloc(8+data.length+4);b.writeUInt32BE(data.length,0);b.write(type,4,'latin1');data.copy(b,8);
 const crc=zlib.crc32(Buffer.concat([Buffer.from(type,'latin1'),data]));b.writeUInt32BE(crc>>>0,8+data.length);return b;};
const png=(shade=0)=>Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',Buffer.from('00000001000000010806000000','hex')),
 chunk('IDAT',zlib.deflateSync(Buffer.from([0,shade,0,0,255]))),chunk('IEND',Buffer.alloc(0))]);
const el={x:36,y:40,w:300,h:60,rotation:0,opacity:1,locked:false};
const title=(text='Summer camp')=>({id:'title',kind:'text',...el,text,font:'DISPLAY',size:48,bold:true,italic:false,color:'#C8102E',align:'center',lineHeight:1.1});
const image=(id,imageId)=>({id,kind:'image',...el,y:200,w:540,h:360,imageId,fit:'cover'});
const doc=elements=>({v:1,pages:[{background:'#FFFFFF',elements}]});
const photo=async(org,school,who,shade)=>{const b=png(shade);return (await q("INSERT INTO hon.school_creative_design_photos(organization_id,school_id,media_type,content,checksum,created_by_principal_id) VALUES($1,$2,'image/png',$3,$4,$5) RETURNING id",[org,school,b,createHash('sha256').update(b).digest('hex'),who.principal]))[0].id;};
const connect=async(org,school,who,accounts)=>{
 await q("INSERT INTO hon.school_social_profiles(organization_id,school_id,provider_profile_id,linked_by_principal_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",[org,school,'prof_'+school.slice(0,8),who.principal]);
 const out=[];for(const [platform,status,publish] of accounts)out.push((await q("INSERT INTO hon.school_social_accounts(organization_id,school_id,platform,provider_account_id,display_name,status,publish_enabled,connected_by_principal_id,disconnected_at,connected_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $6='DISCONNECTED' THEN clock_timestamp() END,clock_timestamp()+($9||' seconds')::interval) RETURNING id",
  [org,school,platform,'acct_'+K().slice(0,12),'Synthetic '+platform,status,publish,who.principal,String(out.length)]))[0].id);
 return out;};
const POST=(o={})=>({text:'Free trial week at every location!',linkUrl:'https://example.invalid/trial',publish:'NOW',suggestedBoost:null,...o});

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const f of ['read_school_organization_marketing(text)','take_organization_design_update(text,uuid,uuid,uuid)','take_organization_template_update(text,uuid,uuid,uuid)','manage_organization_crm_item(text,jsonb,uuid,uuid,uuid)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 for(const f of ['organization_crm_social_post_content(jsonb)','organization_crm_design_content(jsonb,uuid)','organization_crm_design_remap(jsonb,jsonb)',
  'organization_crm_deliver_social_post(uuid,uuid,uuid,uuid,uuid,boolean)','organization_crm_deliver_design(uuid,uuid,uuid,uuid,uuid,boolean)',
  'guard_organization_crm_design()','organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean)','organization_crm_checked_content(text,jsonb,uuid,uuid,text)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,false,f);
 for(const t of ['school_social_posts','school_social_post_targets','school_creative_designs','school_creative_design_photos','organization_crm_deliveries'])
  assert.equal((await q("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+t]))[0].ok,false,t);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 for(const [a,b] of [['-- Organization CRM social exact verification (0753)','-- End Organization CRM social exact verification.'],['-- Organization CRM marketing exact verification (0752)','-- End Organization CRM marketing exact verification.']]){
  const section=canonical.slice(canonical.indexOf(a),canonical.indexOf(b));assert(section.length>200,a);await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));}
 pass('one new runtime entry point (design Take update); every delivery helper and guard private; no table privilege; the canonical 011 sections (0752 and 0753) pass');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRMS synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRMS synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 const B=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[B.organizationId]);

 // ---------- social posts ----------
 const [dFb,dGbp]=await connect(org,down,g1,[['FACEBOOK','CONNECTED',true],['GOOGLE_BUSINESS','CONNECTED',true]]);
 const [wFb]=await connect(org,west,g1,[['FACEBOOK','CONNECTED',true],['INSTAGRAM','CONNECTED',true],['FACEBOOK','DISCONNECTED',false],['FACEBOOK','CONNECTED',false]]);
 await connect(org,north,g1,[['INSTAGRAM','CONNECTED',true]]);
 const P=(content,schools=[down,west,north],o={})=>item(g1,org,down,{operation:'CREATE',kind:'SOCIAL_POST',mode:'STARTING_POINT',sendToNewLocations:false,schoolIds:schools,content,...o});
 for(const bad of [POST({text:''}),POST({text:'x'.repeat(2201)}),POST({text:'bad\u0007'}),POST({linkUrl:'http://example.invalid'}),POST({publish:'LATER'}),
   POST({suggestedBoost:{budgetCents:99,days:3}}),POST({suggestedBoost:{budgetCents:5000,days:32}}),POST({suggestedBoost:{budgetCents:5000}}),{text:'x',linkUrl:null,publish:'NOW'}])
  await deny(P(bad),'22023');
 await deny(P(POST(),[down],{mode:'LOCKED'}),'22023');
 await deny(P(POST(),[down],{sendToNewLocations:true}),'22023');
 await deny(item(solo,org,north,{operation:'CREATE',kind:'SOCIAL_POST',mode:'STARTING_POINT',sendToNewLocations:false,schoolIds:[north],content:POST()}),'42501');
 const now=await P(POST({suggestedBoost:{budgetCents:5000,days:7}}));
 const nowBy=byId(now);
 assert.equal(nowBy[down].result,'CREATED');assert.equal(nowBy[west].result,'CREATED');
 assert.deepEqual([nowBy[north].result,nowBy[north].reason],['SKIPPED','NO_SOCIAL_ACCOUNT'],'Instagram needs media; no eligible account');
 assert.equal(now.item.name,'Free trial week at every location!');assert.equal(now.item.mode,'STARTING_POINT');
 const pd=(await q('SELECT * FROM hon.school_social_posts WHERE id=$1',[nowBy[down].socialPostId]))[0];
 assert.equal(pd.status,'APPROVED');assert.equal(pd.approved_by_principal_id,g1.principal);assert.equal(pd.drafted_by_principal_id,g1.principal);
 assert.deepEqual(pd.account_ids.sort(),[dFb,dGbp].sort());assert.equal(pd.link_url,'https://example.invalid/trial');
 const pw=(await q('SELECT * FROM hon.school_social_posts WHERE id=$1',[nowBy[west].socialPostId]))[0];
 assert.deepEqual(pw.account_ids,[wFb],'only connected, publish-enabled Facebook or Google Business accounts');
 assert.deepEqual((await q("SELECT status,count(*)::int c FROM hon.school_social_post_targets WHERE post_id=ANY($1) GROUP BY status",[[pd.id,pw.id]])).map(r=>[r.status,r.c]),[['PENDING',3]]);
 assert.equal((await q("SELECT count(*)::int c FROM hon.audit_events WHERE entity_id=$1 AND action_code='marketing.social.post.approved'",[pd.id]))[0].c,1);
 const wb=await badges(g1,org,west);
 assert.deepEqual(wb.posts,[{postId:pw.id,itemId:now.item.itemId,publish:'NOW',suggestedBoost:{budgetCents:5000,days:7}}]);
 assert.deepEqual(wb.designs,[]);
 await deny(item(g1,org,down,{operation:'UPDATE',itemId:now.item.itemId,expectedRevision:now.item.revision,content:POST({text:'Changed'})}),'22023');
 const again=await item(g1,org,down,{operation:'SEND',itemId:now.item.itemId,expectedRevision:now.item.revision,schoolIds:[down,west]});
 assert.deepEqual(again.locations.map(l=>l.result),['CURRENT','CURRENT'],'a post is sent once per location');
 const longText='y'.repeat(1600);
 const draft=await P(POST({text:longText,publish:'LOCATION_APPROVES',linkUrl:null}),[down]);
 const dd=(await q('SELECT * FROM hon.school_social_posts WHERE id=$1',[byId(draft)[down].socialPostId]))[0];
 assert.equal(dd.status,'DRAFT');assert.equal(dd.approved_at,null);assert.deepEqual(dd.account_ids,[dFb],'Google Business takes at most 1,500 characters');
 assert.equal((await q('SELECT count(*)::int c FROM hon.school_social_post_targets WHERE post_id=$1',[dd.id]))[0].c,0,'a draft sends nothing until the location approves it');
 const edited=await as(g1,org,down,req=>call('SELECT hon.edit_school_social_post($1,$2,$3::jsonb,$4,$5,$6) r',[g1.subject,dd.id,JSON.stringify({text:'Our own words',accountIds:[dFb],linkUrl:null,expectedVersion:1}),K(),req,K()]));
 assert.equal(edited.record.text,'Our own words');
 const approved=await as(g1,org,down,req=>call('SELECT hon.approve_school_social_post($1,$2,$3::jsonb,$4,$5,$6) r',[g1.subject,dd.id,JSON.stringify({expectedVersion:2}),K(),req,K()]));
 assert.equal(approved.record.status,'APPROVED');
 const stopNow=await item(g1,org,down,{operation:'STOP',itemId:now.item.itemId,expectedRevision:again.item.revision});
 assert.equal(stopNow.item.status,'STOPPED');
 assert.equal((await q('SELECT status FROM hon.school_social_posts WHERE id=$1',[pw.id]))[0].status,'APPROVED','stopping never cancels a location\'s post');
 pass('a group social post (always STARTING_POINT, never to new locations, never changed) goes out once per location on its connected, publish-enabled Facebook Pages and Google Business Profiles: NOW approves it for now by the group owner; LOCATION_APPROVES leaves a draft the location edits and approves; no eligible account skips; the suggested boost reaches School CRM as data only');

 // ---------- designs ----------
 const ph1=await photo(org,down,g1,1),ph2=await photo(org,down,g1,2);
 const src=await saveDesign(g1,org,down,{designId:null,expectedVersion:0,name:'Open house flyer',sizeCode:'FLYER_LETTER',document:doc([title(),image('hero',ph1),image('logo',ph2)])});
 const wph=await photo(org,west,g1,2);
 const D=(mode,schools,o={})=>item(g1,org,down,{operation:'CREATE',kind:'CREATIVE_DESIGN',mode,sendToNewLocations:true,schoolIds:schools,content:{sourceSchoolId:down,sourceDesignId:src.designId},...o});
 for(const bad of [{sourceSchoolId:west,sourceDesignId:src.designId},{sourceSchoolId:down,sourceDesignId:K()},{sourceSchoolId:down},{sourceSchoolId:down,sourceDesignId:src.designId,name:'x'}])
  await deny(item(g1,org,down,{operation:'CREATE',kind:'CREATIVE_DESIGN',mode:'LOCKED',sendToNewLocations:true,schoolIds:[west],content:bad}),'22023');
 await saveDesign(g1,org,north,{designId:null,expectedVersion:0,name:'OPEN HOUSE FLYER',sizeCode:'FLYER_LETTER',document:doc([title('North')])});
 const lockedDesign=await D('LOCKED',[west,north]);
 const ldBy=byId(lockedDesign);
 assert.equal(ldBy[west].result,'CREATED');assert.deepEqual([ldBy[north].result,ldBy[north].reason],['SKIPPED','DESIGN_NAME_EXISTS']);
 assert.deepEqual(lockedDesign.item.content,{sourceSchoolId:down,sourceDesignId:src.designId,name:'Open house flyer',sizeCode:'FLYER_LETTER',photoCount:2});
 const wd=await design(ldBy[west].creativeDesignId);
 const placed=wd.document.pages[0].elements.filter(e=>e.kind==='image').map(e=>e.imageId);
 assert.equal(placed[1],wph,'an identical photo already at the location is reused');
 assert.notEqual(placed[0],ph1);
 const copied=(await q('SELECT school_id,checksum FROM hon.school_creative_design_photos WHERE id=$1',[placed[0]]))[0];
 assert.equal(copied.school_id,west);assert.equal(copied.checksum,createHash('sha256').update(png(1)).digest('hex'));
 assert.deepEqual(wd.document.pages[0].elements.map(e=>e.id),['title','hero','logo'],'element order kept');
 await deny(saveDesign(g1,org,west,{designId:wd.id,expectedVersion:wd.version,name:'Mine',sizeCode:'FLYER_LETTER',document:wd.document}),'42501',/ORGANIZATION_LOCKED/);
 await deny(designStatus(g1,org,west,{designId:wd.id,expectedVersion:wd.version,status:'ARCHIVED'}),'42501',/ORGANIZATION_LOCKED/);
 await deny(item(g1,org,down,{operation:'CREATE',kind:'CREATIVE_DESIGN',mode:'STARTING_POINT',sendToNewLocations:false,schoolIds:[west],content:{sourceSchoolId:down,sourceDesignId:src.designId}}),'23505');
 // The source changes; UPDATE snapshots it again and the locked copy follows.
 const src2=await saveDesign(g1,org,down,{designId:src.designId,expectedVersion:src.version,name:'Open house flyer',sizeCode:'FLYER_LETTER',document:doc([title('Open house Saturday'),image('hero',ph1)])});
 const lu=await item(g1,org,down,{operation:'UPDATE',itemId:lockedDesign.item.itemId,expectedRevision:lockedDesign.item.revision,content:{sourceSchoolId:down,sourceDesignId:src2.designId}});
 assert.equal(byId(lu)[west].result,'UPDATED');
 const wd2=await design(wd.id);assert.equal(wd2.document.pages[0].elements[0].text,'Open house Saturday');assert.equal(wd2.version,wd.version+1);
 assert.equal(wd2.document.pages[0].elements[1].imageId,placed[0],'the same photo is reused, not copied twice');
 assert.equal((await q('SELECT count(*)::int c FROM hon.school_creative_design_photos WHERE school_id=$1',[west]))[0].c,2);
 await deny(item(g1,org,down,{operation:'UPDATE',itemId:lockedDesign.item.itemId,expectedRevision:lu.item.revision,content:{sourceSchoolId:down,sourceDesignId:src2.designId}}),'22023',/NO_CHANGE/);
 pass('a group design snapshots a design at one location and copies it into each chosen location\'s design library with its photos (an identical photo is reused, element order kept); a name already used there skips; LOCKED copies cannot be changed or archived at the location; an UPDATE re-snapshots the source and the copies follow');

 // Starting point: local change marks it; Take update replaces it; a newer version waits.
 const sp=await saveDesign(g1,org,down,{designId:null,expectedVersion:0,name:'Belt test poster',sizeCode:'FLYER_LETTER',document:doc([title('Belt test')])});
 const spi=await item(g1,org,down,{operation:'CREATE',kind:'CREATIVE_DESIGN',mode:'STARTING_POINT',sendToNewLocations:false,schoolIds:[west],content:{sourceSchoolId:down,sourceDesignId:sp.designId}});
 const sw=await design(byId(spi)[west].creativeDesignId);
 await saveDesign(g1,org,west,{designId:sw.id,expectedVersion:sw.version,name:'Belt test poster',sizeCode:'FLYER_LETTER',document:doc([title('West belt test')])});
 let sb=(await badges(g1,org,west)).designs.find(x=>x.designId===sw.id);
 assert.deepEqual([sb.mode,sb.localChanged,sb.newerVersion],['STARTING_POINT',true,false]);
 const sp2=await saveDesign(g1,org,down,{designId:sp.designId,expectedVersion:sp.version,name:'Belt test poster',sizeCode:'FLYER_LETTER',document:doc([title('Belt test v2')])});
 const spu=await item(g1,org,down,{operation:'UPDATE',itemId:spi.item.itemId,expectedRevision:spi.item.revision,content:{sourceSchoolId:down,sourceDesignId:sp2.designId}});
 assert.equal(byId(spu)[west].result,'NEWER_VERSION_WAITING');
 assert.equal((await design(sw.id)).document.pages[0].elements[0].text,'West belt test','the location\'s own words stay');
 sb=(await badges(g1,org,west)).designs.find(x=>x.designId===sw.id);assert.equal(sb.newerVersion,true);
 await deny(takeDesign(solo,org,north,sw.id),'P0002');
 const took=await takeDesign(g1,org,west,sw.id);assert.equal(took.result,'UPDATED');
 assert.equal((await design(sw.id)).document.pages[0].elements[0].text,'Belt test v2');
 sb=(await badges(g1,org,west)).designs.find(x=>x.designId===sw.id);assert.deepEqual([sb.localChanged,sb.newerVersion],[false,false]);
 await deny(takeDesign(g1,org,west,wd.id),'P0002'); // a LOCKED design has no Take update
 pass('a STARTING_POINT design: the location\'s own change marks it changed locally and a newer group version waits; Take update (creative.design.manage) replaces it; Locked ones and other locations\' designs cannot be taken');

 // ---------- new location, stop, isolation ----------
 const east=(await add(org,'east')).schoolId;
 const eb=await badges(g1,org,east);
 assert.deepEqual(eb.designs.map(x=>x.itemId),[lockedDesign.item.itemId],'designs marked for new locations reach a new location');
 assert.deepEqual(eb.posts,[],'posts are never sent to new locations');
 await deny(q("UPDATE hon.school_creative_designs SET name='Direct', version=version+1 WHERE id=$1",[wd.id]),'42501',/ORGANIZATION_LOCKED/);
 const cur=(await items(g1,org,down)).find(x=>x.itemId===lockedDesign.item.itemId);
 await item(g1,org,down,{operation:'STOP',itemId:cur.itemId,expectedRevision:cur.revision});
 const freed=await saveDesign(g1,org,west,{designId:wd.id,expectedVersion:(await design(wd.id)).version,name:'Ours now',sizeCode:'FLYER_LETTER',document:wd2.document});
 assert.equal(freed.name,'Ours now');
 const bb=await badges(g1,B.organizationId,B.schoolId).catch(e=>e);
 assert(bb instanceof Error||(bb.posts.length===0&&bb.designs.length===0),'another organization sees nothing');
 await deny(item(g1,org,down,{operation:'CREATE',kind:'CREATIVE_DESIGN',mode:'LOCKED',sendToNewLocations:false,schoolIds:[west],content:{sourceSchoolId:B.schoolId,sourceDesignId:src.designId}}),'22023');
 pass('a new location gets designs marked for new locations but no post; stopping frees each copy to edit; another organization sees nothing and cannot be a design source; even a direct write cannot change a locked design');
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
console.log(`Organization CRM social proof passed: ${groups} groups.`);
