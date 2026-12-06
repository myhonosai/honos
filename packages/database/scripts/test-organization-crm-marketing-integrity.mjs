// Organization CRM brand kit, message templates and announcements (0752) integrity proof, TEST MODE, disposable Champions Club
// database only. Owner (David, 2026-12-05, standing approval; plan defaults: brand kit Locked, templates Starting point).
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
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM MARKETING ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`ocrmm-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:ocrmm:${n}:${K()}`,email:`ocrmm-${n}-${tag}@example.invalid`});
const g1=person('group'),solo=person('solo');
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'OCRMM synthetic','OCRMM synthetic','OCRMM main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`ocrmm-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'OCRMM '+slug,schoolSlug:`ocrmm-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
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
const LOGO='https://cdn.example.invalid/group-logo.png',COVER='https://cdn.example.invalid/group-cover.jpg';

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const f of ['read_school_organization_marketing(text)','take_organization_template_update(text,uuid,uuid,uuid)','manage_organization_crm_item(text,jsonb,uuid,uuid,uuid)','read_organization_crm(text)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 for(const f of ['guard_organization_crm_marketing_mode()','organization_crm_brand_content(jsonb)','organization_crm_template_content(jsonb)','organization_crm_announcement_content(jsonb)',
  'organization_crm_deliver_brand_kit(uuid,uuid,uuid,uuid,uuid,boolean)','organization_crm_deliver_template(uuid,uuid,uuid,uuid,uuid,boolean)',
  'organization_crm_deliver_announcement(uuid,uuid,uuid,uuid,uuid,boolean)','organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean)',
  'organization_crm_checked_content(text,jsonb,uuid,uuid,text)','guard_organization_crm_branding()','guard_organization_crm_template()'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,false,f);
 for(const t of ['school_page_branding','school_message_templates','school_announcements','organization_crm_deliveries'])
  assert.equal((await q("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+t]))[0].ok,false,t);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const section=canonical.slice(canonical.indexOf('-- Organization CRM marketing exact verification (0752)'),canonical.indexOf('-- End Organization CRM marketing exact verification.'));
 assert(section.includes('take_organization_template_update'));await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('two new runtime entry points; every delivery helper and guard private; no table privilege; the canonical 011 section passes');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRMM synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRMM synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 const B=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[B.organizationId]);

 // ---------- brand kit ----------
 await saveBranding(g1,org,west,{logoUrl:null,coverUrl:null,accentColor:'#112233',contactLine:'West: 1 Main St, (555) 010-0001'},0);
 for(const bad of [{logoUrl:'http://x.example.invalid/a.png',coverUrl:null,accentColor:null},{logoUrl:null,coverUrl:null,accentColor:'#ABCDEF'},
   {logoUrl:null,coverUrl:null,accentColor:null},{logoUrl:LOGO,coverUrl:null},{logoUrl:LOGO,coverUrl:null,accentColor:null,contactLine:null}])
  await deny(item(g1,org,down,{operation:'CREATE',kind:'BRAND_KIT',mode:'LOCKED',sendToNewLocations:true,schoolIds:'ALL',content:bad}),'22023');
 await deny(item(g1,org,down,{operation:'CREATE',kind:'BRAND_KIT',mode:'STARTING_POINT',sendToNewLocations:true,schoolIds:'ALL',content:{logoUrl:LOGO,coverUrl:null,accentColor:null}}),'22023');
 await deny(item(solo,org,north,{operation:'CREATE',kind:'BRAND_KIT',mode:'LOCKED',sendToNewLocations:true,schoolIds:[north],content:{logoUrl:LOGO,coverUrl:null,accentColor:null}}),'42501');
 const bk=await item(g1,org,down,{operation:'CREATE',kind:'BRAND_KIT',mode:'LOCKED',sendToNewLocations:true,schoolIds:[down,west],content:{logoUrl:LOGO,coverUrl:COVER,accentColor:'#aa0000'}});
 let bkBy=byId(bk);
 assert.equal(bkBy[down].result,'CREATED');assert.equal(bkBy[west].result,'LINKED');assert.equal(bkBy[west].brandingSchoolId,west);
 assert.equal(bk.item.name,'Brand kit');
 await deny(item(g1,org,down,{operation:'CREATE',kind:'BRAND_KIT',mode:'LOCKED',sendToNewLocations:false,schoolIds:[north],content:{logoUrl:LOGO,coverUrl:null,accentColor:null}}),'23505');
 const wb=await branding(g1,org,west);
 assert.equal(wb.logoUrl,LOGO);assert.equal(wb.coverUrl,COVER);assert.equal(wb.accentColor,'#aa0000');assert.equal(wb.contactLine,'West: 1 Main St, (555) 010-0001');assert.equal(wb.version,2);
 assert.equal((await branding(g1,org,down)).version,1);
 assert.deepEqual((await q("SELECT branding FROM hon.school_page_branding_versions WHERE school_id=$1 AND version=2",[west]))[0].branding,
   {logoUrl:LOGO,coverUrl:COVER,accentColor:'#aa0000',contactLine:'West: 1 Main St, (555) 010-0001'});
 assert.deepEqual((await badges(g1,org,west)).branding,{itemId:bk.item.itemId,mode:'LOCKED'});
 assert.equal((await badges(solo,org,north)).branding,null);
 const contact=await saveBranding(g1,org,west,{logoUrl:LOGO,coverUrl:COVER,accentColor:'#aa0000',contactLine:'West: 2 Main St'},2);
 assert.equal(contact.receipt.branding.contactLine,'West: 2 Main St');
 await deny(saveBranding(g1,org,west,{logoUrl:LOGO,coverUrl:COVER,accentColor:'#000000',contactLine:'West: 2 Main St'},3),'42501',/ORGANIZATION_LOCKED/);
 await deny(saveBranding(g1,org,west,{logoUrl:null,coverUrl:COVER,accentColor:'#aa0000',contactLine:'West: 2 Main St'},3),'42501',/ORGANIZATION_LOCKED/);
 const bu=await item(g1,org,down,{operation:'UPDATE',itemId:bk.item.itemId,expectedRevision:bk.item.revision,content:{logoUrl:LOGO,coverUrl:null,accentColor:'#00aa00'}});
 assert.deepEqual(bu.locations.map(l=>l.result).sort(),['UPDATED','UPDATED']);
 const wb2=await branding(g1,org,west);
 assert.equal(wb2.coverUrl,null);assert.equal(wb2.accentColor,'#00aa00');assert.equal(wb2.contactLine,'West: 2 Main St','the group never touches a location\'s contact line');
 const bs=await item(g1,org,down,{operation:'SEND',itemId:bk.item.itemId,expectedRevision:bu.item.revision,schoolIds:[north]});
 assert.equal(byId(bs)[north].result,'CREATED');assert.equal((await branding(solo,org,north)).accentColor,'#00aa00');
 assert.equal((await q("SELECT count(*)::int c FROM hon.outbox_events WHERE aggregate_id=$1 AND event_type='school_branding.saved'",[west]))[0].c,4);
 pass('a group brand kit (always LOCKED, one per organization, 0285 rules) is created or linked at each location and keeps each location\'s contact line; School CRM can still change its contact line but not the logo, cover or colour; group updates and later sends reach every location with a new branding version, audit and outbox');

 // ---------- message templates ----------
 const own=(await saveTemplate(g1,org,west,{templateId:null,channel:'SMS',name:'Class reminder',subject:null,body:'West reminder for {{first_name}}',expectedVersion:0})).template;
 const T=(mode,c,schools=[down,west])=>item(g1,org,down,{operation:'CREATE',kind:'MESSAGE_TEMPLATE',mode,sendToNewLocations:true,schoolIds:schools,content:c});
 for(const bad of [{channel:'SMS',name:'X',emailSubject:'S',body:'b'},{channel:'EMAIL',name:'X',emailSubject:null,body:'b'},{channel:'SMS',name:'X',emailSubject:null,body:'Hi {{nickname}}'},
   {channel:'SMS',name:'',emailSubject:null,body:'b'},{channel:'SMS',name:'X',emailSubject:null,body:'x'.repeat(1001)},{channel:'FAX',name:'X',emailSubject:null,body:'b'},{channel:'SMS',name:'X',body:'b'}])
  await deny(T('LOCKED',bad),'22023');
 const sp=await T('STARTING_POINT',{channel:'SMS',name:'class REMINDER',emailSubject:null,body:'Hi {{first_name}}, see you in class at {{school_name}}!'});
 let spBy=byId(sp);
 assert.equal(spBy[down].result,'CREATED');assert.equal(spBy[west].result,'LINKED');assert.equal(spBy[west].messageTemplateId,own.templateId);
 assert.equal((await templates(g1,org,west)).find(t=>t.templateId===own.templateId).body,'West reminder for {{first_name}}','a STARTING_POINT link keeps the location\'s text');
 let wbad=(await badges(g1,org,west)).templates.find(t=>t.templateId===own.templateId);
 assert.equal(wbad.mode,'STARTING_POINT');assert.equal(wbad.localChanged,true);assert.equal(wbad.newerVersion,false);
 assert.equal(sp.item.deliveries.find(d=>d.schoolId===west).state,'CHANGED_LOCALLY');
 const downT=spBy[down].messageTemplateId,downRow=(await templates(g1,org,down)).find(t=>t.templateId===downT);
 assert.equal(downRow.name,'class REMINDER');assert.equal(downRow.channel,'SMS');
 const ed=await saveTemplate(g1,org,down,{templateId:downT,channel:'SMS',name:'class REMINDER',subject:null,body:'Downtown: see you, {{first_name}}',expectedVersion:1});
 assert.equal(ed.template.version,2);
 assert.equal((await badges(g1,org,down)).templates.find(t=>t.templateId===downT).localChanged,true);
 const spu=await item(g1,org,down,{operation:'UPDATE',itemId:sp.item.itemId,expectedRevision:sp.item.revision,content:{channel:'SMS',name:'class REMINDER',emailSubject:null,body:'Hi {{first_name}}, class is tonight!'}});
 assert.deepEqual(spu.locations.map(l=>l.result).sort(),['NEWER_VERSION_WAITING','NEWER_VERSION_WAITING']);
 assert.equal((await templates(g1,org,down)).find(t=>t.templateId===downT).body,'Downtown: see you, {{first_name}}');
 wbad=(await badges(g1,org,down)).templates.find(t=>t.templateId===downT);assert.equal(wbad.newerVersion,true);assert.equal(wbad.latestVersion,2);
 await deny(item(g1,org,down,{operation:'UPDATE',itemId:sp.item.itemId,expectedRevision:spu.item.revision,content:{channel:'EMAIL',name:'class REMINDER',emailSubject:'S',body:'b'}}),'22023');
 const took=await takeUpdate(g1,org,down,downT);assert.equal(took.result,'UPDATED');
 assert.equal((await templates(g1,org,down)).find(t=>t.templateId===downT).body,'Hi {{first_name}}, class is tonight!');
 wbad=(await badges(g1,org,down)).templates.find(t=>t.templateId===downT);assert.equal(wbad.localChanged,false);assert.equal(wbad.newerVersion,false);
 await deny(takeUpdate(solo,org,north,downT),'P0002');await deny(takeUpdate(g1,org,down,K()),'P0002');
 // A group rename onto another ACTIVE template's name at one location skips it there.
 await saveTemplate(g1,org,west,{templateId:null,channel:'SMS',name:'Tonight',subject:null,body:'West own',expectedVersion:0});
 await takeUpdate(g1,org,west,own.templateId);
 const rn=await item(g1,org,down,{operation:'UPDATE',itemId:sp.item.itemId,expectedRevision:spu.item.revision,content:{channel:'SMS',name:'TONIGHT',emailSubject:null,body:'Hi {{first_name}}, class is tonight!'}});
 const rnBy=byId(rn);assert.equal(rnBy[down].result,'UPDATED');assert.equal(rnBy[west].result,'SKIPPED');assert.equal(rnBy[west].reason,'TEMPLATE_NAME_EXISTS');
 assert.equal((await templates(g1,org,west)).find(t=>t.templateId===own.templateId).name,'class REMINDER');
 // LOCKED email template.
 const lk=await T('LOCKED',{channel:'EMAIL',name:'Welcome',emailSubject:'Welcome to {{school_name}}',body:'Hello {{first_name}}'},[down,west,north]);
 assert.deepEqual(lk.locations.map(l=>l.result),['CREATED','CREATED','CREATED']);
 const lw=byId(lk)[west].messageTemplateId;
 await deny(saveTemplate(g1,org,west,{templateId:lw,channel:'EMAIL',name:'Welcome',subject:'Mine',body:'Hello {{first_name}}',expectedVersion:1}),'42501',/ORGANIZATION_LOCKED/);
 await deny(templateStatus(g1,org,west,{templateId:lw,expectedVersion:1,status:'ARCHIVED'}),'42501',/ORGANIZATION_LOCKED/);
 await deny(takeUpdate(g1,org,west,lw),'P0002');
 await deny(T('STARTING_POINT',{channel:'EMAIL',name:'WELCOME',emailSubject:'S',body:'b'}),'23505');
 const sms=await T('STARTING_POINT',{channel:'SMS',name:'Welcome',emailSubject:null,body:'Welcome {{first_name}}'},[west]);
 assert.equal(byId(sms)[west].result,'CREATED','same name on another channel is its own template');
 const lku=await item(g1,org,down,{operation:'UPDATE',itemId:lk.item.itemId,expectedRevision:lk.item.revision,content:{channel:'EMAIL',name:'Welcome',emailSubject:'Welcome to {{school_name}}!',body:'Hello {{first_name}}, glad you are here.'}});
 assert.deepEqual(lku.locations.map(l=>l.result),['UPDATED','UPDATED','UPDATED']);
 assert.equal((await templates(solo,org,north)).find(t=>t.name==='Welcome').subject,'Welcome to {{school_name}}!');
 const stopped=await item(g1,org,down,{operation:'STOP',itemId:sms.item.itemId,expectedRevision:sms.item.revision});
 assert.equal(stopped.item.status,'STOPPED');
 pass('group templates (0586 rules, one per channel and name) are created or linked by channel and name; STARTING_POINT keeps location text and changes, shows the newer version and Take update applies it; a rename onto another template\'s name skips that location; LOCKED overwrites and School CRM cannot change or archive it; the channel never changes');

 // ---------- announcements ----------
 await deny(item(g1,org,down,{operation:'CREATE',kind:'ANNOUNCEMENT',mode:'STARTING_POINT',sendToNewLocations:false,schoolIds:[down],content:{title:'T',body:'B',phoneAlert:false}}),'22023');
 await deny(item(g1,org,down,{operation:'CREATE',kind:'ANNOUNCEMENT',mode:'LOCKED',sendToNewLocations:true,schoolIds:[down],content:{title:'T',body:'B',phoneAlert:false}}),'22023');
 await deny(item(g1,org,down,{operation:'CREATE',kind:'ANNOUNCEMENT',mode:'LOCKED',sendToNewLocations:false,schoolIds:[down],content:{title:'T',body:'B'}}),'22023');
 const an=await item(g1,org,down,{operation:'CREATE',kind:'ANNOUNCEMENT',mode:'LOCKED',sendToNewLocations:false,schoolIds:[down,west],content:{title:'Closed Monday',body:'All locations are closed Monday for the holiday.',phoneAlert:true}});
 assert.deepEqual(an.locations.map(l=>l.result),['CREATED','CREATED']);
 const aw=byId(an)[west].announcementId;
 const wl=await announcements(g1,org,west);assert.equal(wl[0].announcementId,aw);assert.equal(wl[0].title,'Closed Monday');assert.equal(wl[0].status,'PUBLISHED');
 assert.equal((await q("SELECT author_principal_id a FROM hon.school_announcements WHERE id=$1",[aw]))[0].a,g1.principal);
 assert.equal((await q("SELECT count(*)::int c FROM hon.parent_push_requests WHERE announcement_id=ANY($1)",[an.locations.map(l=>l.announcementId)]))[0].c,2);
 assert.equal((await q("SELECT count(*)::int c FROM hon.outbox_events WHERE aggregate_id=ANY($1) AND event_type='school_announcement.published'",[an.locations.map(l=>l.announcementId)]))[0].c,2);
 assert.deepEqual((await badges(g1,org,west)).announcements.map(a=>a.announcementId),[aw]);
 await deny(item(g1,org,down,{operation:'UPDATE',itemId:an.item.itemId,expectedRevision:an.item.revision,content:{title:'Closed Tuesday',body:'x',phoneAlert:false}}),'22023');
 const quiet=await item(g1,org,down,{operation:'CREATE',kind:'ANNOUNCEMENT',mode:'LOCKED',sendToNewLocations:false,schoolIds:[down],content:{title:'Belt test',body:'Belt test Saturday.',phoneAlert:false}});
 assert.equal((await q("SELECT count(*)::int c FROM hon.parent_push_requests WHERE announcement_id=$1",[quiet.locations[0].announcementId]))[0].c,0);
 // North is at its daily limit of 20: the group send skips it; the others are unchanged by a resend.
 for(let x=0;x<20;x++)await publish(solo,org,north,{title:`North ${x}`,body:'Local news.'});
 const an2=await item(g1,org,down,{operation:'SEND',itemId:an.item.itemId,expectedRevision:an.item.revision,schoolIds:[down,west,north]});
 const an2By=byId(an2);assert.equal(an2By[north].result,'SKIPPED');assert.equal(an2By[north].reason,'ANNOUNCEMENT_LIMIT');assert.equal(an2By[west].result,'CURRENT');
 assert.equal((await q("SELECT count(*)::int c FROM hon.school_announcements WHERE school_id=$1 AND title='Closed Monday'",[west]))[0].c,1,'never published twice');
 const wd=await withdraw(g1,org,west,{announcementId:aw,expectedVersion:1});assert.equal(wd.receipt.announcement.status,'WITHDRAWN');
 pass('a group announcement (always LOCKED, never to new locations, never changed) is published once at each chosen location by the group owner with audit, outbox and a phone alert request only when asked; the location\'s 20-a-day limit skips it there; location staff can still take it down');

 // ---------- new location, stop, isolation ----------
 const east=(await add(org,'east')).schoolId;
 const eb=await badges(g1,org,east);
 assert.equal(eb.branding.itemId,bk.item.itemId);assert.equal((await branding(g1,org,east)).accentColor,'#00aa00');
 assert.deepEqual(eb.templates.map(t=>t.itemId).sort(),[sp.item.itemId,lk.item.itemId].sort());
 assert.deepEqual(eb.announcements,[],'announcements are news of their day: not sent to new locations');
 assert.equal((await announcements(g1,org,east)).length,0);
 await deny(q("UPDATE hon.school_page_branding SET accent_color='#ffffff', version=version+1 WHERE school_id=$1",[north]),'42501',/ORGANIZATION_LOCKED/);
 const cur=(await items(g1,org,down)).find(x=>x.itemId===bk.item.itemId);
 await item(g1,org,down,{operation:'STOP',itemId:cur.itemId,expectedRevision:cur.revision});
 const freed=await saveBranding(g1,org,west,{logoUrl:null,coverUrl:null,accentColor:'#123456',contactLine:'West: 2 Main St'},(await branding(g1,org,west)).version);
 assert.equal(freed.receipt.branding.accentColor,'#123456');assert.equal((await badges(g1,org,west)).branding,null);
 const lcur=(await items(g1,org,down)).find(x=>x.itemId===lk.item.itemId);
 await item(g1,org,down,{operation:'STOP',itemId:lcur.itemId,expectedRevision:lcur.revision});
 const lt=(await templates(g1,org,west)).find(t=>t.templateId===lw);
 await saveTemplate(g1,org,west,{templateId:lw,channel:'EMAIL',name:'Welcome',subject:'West welcome',body:'Hello',expectedVersion:lt.version});
 const bb=await badges(g1,B.organizationId,B.schoolId).catch(e=>e);
 assert(bb instanceof Error||(bb.branding===null&&bb.templates.length===0&&bb.announcements.length===0),'another organization sees nothing');
 pass('a new location gets the brand kit and templates marked for new locations but no announcement; stopping leaves each location its brand and templates to edit again; another organization sees nothing; even a direct write cannot change a locked brand');
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
console.log(`Organization CRM marketing proof passed: ${groups} groups.`);
