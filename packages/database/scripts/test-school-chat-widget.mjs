/** Chat bubble on a school's own website (0781, ranked backlog #4 part B): staff settings through real signed HON sessions,
 *  public visitor calls through the real transport -> Nest -> fixed runtime SQL, on the marked disposable communication
 *  delivery database. Schools are SYNTHETIC sign-ups made through the 0241 runtime entry point. Nothing is sent anywhere.
 *  Synthetic names only. */
import assert from 'node:assert/strict';
import {randomUUID as K,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {request} from 'node:http';
import pg from 'pg';
import {readFile} from 'node:fs/promises';
const owner=new URL(process.env.DATABASE_URL??''),runtime=new URL(process.env.HON_RUNTIME_DATABASE_URL??''),workerUrl=new URL(process.env.HON_COMMUNICATION_WORKER_DATABASE_URL??'');
for(const [u,user]of [[owner,'hon_comm_delivery_owner'],[runtime,'hon_comm_delivery_runtime'],[workerUrl,'hon_comm_delivery_worker']]){
 assert.equal(u.protocol,'postgresql:');assert.equal(u.hostname,'localhost');assert.equal(u.port,'5432');assert.equal(u.pathname,'/hon_comm_delivery_validation');assert.equal(u.username,user);assert(u.password);assert.equal(u.search,'');assert.equal(u.hash,'');
}
for(const key of Object.keys(process.env))assert(!/^(?:PG[A-Z_]*|STRIPE.*|SQUARE.*|TWILIO.*|SENDGRID.*|ZERNIO.*|OPENAI.*|OPENROUTER.*|ANTHROPIC.*|SUPABASE.*|AWS.*|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|ZERNIO).*)$/i.test(key),key);
const require=createRequire(new URL('../../../apps/api/package.json',import.meta.url));require('reflect-metadata');
const {Test}=require('@nestjs/testing'),{issueSession,HON_SESSION_COOKIE}=require('@hon/auth');
const {RuntimeDatabaseService}=require('./dist/foundation/runtime-database.service.js');
const {HonIdentityService}=require('./dist/foundation/hon-identity.service.js');
const CC=require('./dist/conversations/school-conversations.controller.js');
const {SchoolConversationsService}=require('./dist/conversations/school-conversations.service.js');
const {PublicSiteChatController,PublicChatWidgetController,PublicSiteChatService,publicSiteChatTransport}=require('./dist/website/public-site-chat.js');
const W=require('./dist/website/chat-widget-settings.controller.js');
const C=require('@hon/contracts');
const admin=new pg.Client({connectionString:owner.toString(),ssl:false}),restricted=new pg.Client({connectionString:runtime.toString(),ssl:false});
const database=new RuntimeDatabaseService();let app,groups=0,origin;
const session={mode:'OIDC',audience:'chat-widget-disposable',secret:createHash('sha256').update(K()).digest('hex')};
Object.assign(process.env,{HON_AUTH_MODE:session.mode,HON_SESSION_AUDIENCE:session.audience,HON_SESSION_JWT_SECRET:session.secret,HON_SESSION_VERIFIED_EMAIL_ENABLED:'true'});
const pass=name=>console.log('PASS CHAT BUBBLE '+(++groups)+' '+name);
const q=async(sql,args=[])=>(await admin.query(sql,args)).rows;
function http(path,{method='GET',headers={},body,raw}={}){
 return new Promise((resolve,reject)=>{const req=request(origin+path,{method,headers},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>{let parsed;try{parsed=JSON.parse(text||'{}');}catch{parsed={text};}resolve({status:res.statusCode,body:parsed,headers:res.headers});});});
  req.on('error',reject);req.end(raw!==undefined?raw:body===undefined?undefined:JSON.stringify(body));});
}
const json={'content-type':'application/json'};
const start=(slug,body,headers={})=>http('/v1/public/site-chat/'+slug+'/start',{method:'POST',headers:{...json,...headers},body});
const sendChat=(slug,token,body)=>http('/v1/public/site-chat/'+slug+'/messages',{method:'POST',headers:{...json,'x-hon-chat-token':token},body});
const readChat=(slug,token)=>http('/v1/public/site-chat/'+slug+'/messages',{headers:{'x-hon-chat-token':token}});
const startBody=(patch={})=>({name:'Sam',email:'sam-'+K().slice(0,8)+'@example.invalid',message:'Do you have kids classes on Saturday?',clientMessageId:K(),...patch});
async function staffSend(path,{identity,body,key=K(),method='GET',command=C.CONVERSATION_READ_COMMAND}={}){
 const cookie=HON_SESSION_COOKIE+'='+issueSession(identity,{...session,emitVerifiedEmail:true},Math.floor(Date.now()/1000));
 return http('/v1/'+path,{method,headers:{cookie,origin,'sec-fetch-site':'same-origin','sec-fetch-mode':'same-origin','sec-fetch-dest':'empty','x-hon-human-command':command,...(method==='POST'?{...json,'idempotency-key':key}:{})},body});
}
const ok=(r,status=200)=>{assert.equal(r.status,status,JSON.stringify(r.body));return r.body.data;};
const human=label=>({externalSubject:'oidc:bubble:'+label+':'+K(),email:label+'-'+K()+'@example.invalid',emailVerified:true});
let terms;
async function register(label){const p=human(label);
 const r=(await restricted.query('SELECT hon.register_hon_os_school($1,$2,$3::jsonb,$4) data',[p.externalSubject,p.email,{ownerName:'Synthetic '+label,schoolName:'Synthetic '+label+' Dojo',legalName:'Synthetic '+label+' LLC',timezone:'America/Chicago',termsVersionId:terms,confirmation:C.SIGNUP_CONFIRMATION},K()])).rows[0].data;
 const principal=(await q('SELECT p.id FROM hon.users u JOIN hon.principals p ON p.user_id=u.id WHERE u.external_subject=$1',[p.externalSubject]))[0].id;
 return {...p,org:r.organizationId,school:r.schoolId,principal};}
async function staff(x,label,permissions){const p=human(label);const user=K(),principal=K(),role=K();
 await q('INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)',[user,p.externalSubject,p.email,'Coach '+label]);
 await q("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,$3)",[principal,user,'Coach '+label]);
 await q('INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,$3,$3,false)',[role,x.org,'STAFF_'+role.slice(0,8)]);
 for(const code of permissions)await q('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3)',[role,x.org,code]);
 await q("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')",[K(),x.org,x.school,principal,role]);
 return {...p,org:x.org,school:x.school,principal};}
const setAccess=(x,status)=>q("UPDATE hon.organization_entitlements SET status=$2,effective_from=clock_timestamp()-interval '1 day',effective_until=NULL,updated_at=clock_timestamp() WHERE organization_id=$1",[x.org,status]);
const palette={primary:'#1f3a8a',accent:'#f59e0b',background:'#ffffff',surface:'#f3f4f6',text:'#111827'};
const chatSection={id:'chat',type:'CHAT',props:{heading:'Chat with us',body:'Ask us anything.'}};
const doc=(chat)=>({schemaVersion:1,theme:{template:'FAMILY_FRIENDLY',font:'FRIENDLY',logoUrl:'',palette},pages:[
 {slug:'home',kind:'HOME',title:'Home',inNav:true,seo:{title:'Synthetic Dojo',description:'Martial arts for families.'},campaignId:null,sections:[
  {id:'hero',type:'HERO',props:{heading:'Synthetic Dojo',subheading:'Classes for ages 4 to adult.',ctaLabel:'Book a free class',ctaHref:'#faq',imageUrl:'',layout:'CENTER'}},
  {id:'faq',type:'FAQ',props:{heading:'Questions',items:[{question:'What should my child wear?',answer:'Comfortable clothes.'}]}}]},
 {slug:'contact',kind:'CUSTOM',title:'Contact',inNav:true,seo:{title:'Contact',description:''},campaignId:null,sections:chat?[chatSection]:[
  {id:'faq2',type:'FAQ',props:{heading:'More',items:[{question:'Parking?',answer:'Yes.'}]}}]}]});
/** Stands in for the owner's publish: a new version and the website moved to it (owner connection only). */
async function publish(x,chat){
 let w=(await q('SELECT * FROM hon.school_websites WHERE school_id=$1',[x.school]))[0];
 if(!w){w=(await q("INSERT INTO hon.school_websites(organization_id,school_id,public_slug,name,draft_document,created_by_principal_id) VALUES($1,$2,$3,'Synthetic site',$4,$5) RETURNING *",[x.org,x.school,x.slug,doc(chat),x.principal]))[0];}
 const version=Number((await q('SELECT coalesce(max(version),0) v FROM hon.school_website_versions WHERE website_id=$1',[w.id]))[0].v)+1;
 await q("INSERT INTO hon.school_website_versions(website_id,organization_id,school_id,version,source,document,note,actor_principal_id,request_id) VALUES($1,$2,$3,$4,'PUBLISH',$5,'',$6,$7)",[w.id,x.org,x.school,version,doc(chat),x.principal,K()]);
 await q("UPDATE hon.school_websites SET status='PUBLISHED',published_version=$2,draft_document=$3,draft_revision=draft_revision+1 WHERE id=$1",[w.id,version,doc(chat)]);
 return w.id;}
const unpublish=x=>q("UPDATE hon.school_websites SET status='UNPUBLISHED',published_version=NULL,draft_revision=draft_revision+1 WHERE school_id=$1",[x.school]);
const hashOf=token=>createHash('sha256').update(Buffer.from(token,'base64url')).digest();
const counts=async()=>(await q('SELECT (SELECT count(*) FROM hon.school_web_chat_sessions) s,(SELECT count(*) FROM hon.school_conversations) c,(SELECT count(*) FROM hon.school_conversation_messages) m'))[0];
const base=x=>`organizations/${x.org}/schools/${x.school}/conversations`;
const cmd=(x,id,path,command,body)=>staffSend(base(x)+'/'+id+'/'+path,{identity:x,method:'POST',command,body});
const detail=async(x,id)=>C.verifyConversationDetail(ok(await staffSend(base(x)+'/'+id,{identity:x})),id);
const conv=async id=>(await q('SELECT * FROM hon.school_conversations WHERE id=$1',[id]))[0];
const sessionOf=async token=>(await q('SELECT * FROM hon.school_web_chat_sessions WHERE token_hash=$1',[hashOf(token)]))[0];
const wpath=(key,end)=>'/v1/public/chat-widget/'+key+'/'+end;
const face=key=>http(wpath(key,'face'));
const wstart=(key,body)=>http(wpath(key,'start'),{method:'POST',headers:json,body});
const wsend=(key,token,body)=>http(wpath(key,'messages'),{method:'POST',headers:{...json,'x-hon-chat-token':token},body});
const wread=(key,token)=>http(wpath(key,'messages'),{headers:{'x-hon-chat-token':token}});
const settingsPath=x=>`organizations/${x.org}/schools/${x.school}/chat-widget`;
const readSettings=x=>staffSend(settingsPath(x),{identity:x});
const setSettings=(x,body,key=K())=>staffSend(settingsPath(x),{identity:x,method:'POST',command:W.CHAT_WIDGET_COMMAND,body,key});
const ENTRY=['read_chat_widget_face','start_chat_widget_chat','send_chat_widget_chat','read_chat_widget_chat','read_school_chat_widget','set_school_chat_widget'];
const NEW_FNS=[...ENTRY,'guard_school_chat_widget','school_chat_widget_live','school_chat_session_live','school_chat_widget_session_for','school_chat_widget_key_ok','school_chat_widget_settings_view'];

try{
 await Promise.all([admin.connect(),restricted.connect()]);
 assert.equal((await q("SELECT shobj_description(oid,'pg_database') m FROM pg_database WHERE datname=current_database()"))[0].m,'HON disposable communication delivery validation');
 // 1. Custody.
 {const c=(await q("SELECT relrowsecurity rls,relforcerowsecurity forced FROM pg_class WHERE oid='hon.school_chat_widgets'::regclass"))[0];assert(c.rls&&c.forced);
  assert.equal((await q("SELECT count(*) n FROM pg_policies WHERE schemaname='hon' AND tablename='school_chat_widgets'"))[0].n,'0');
  for(const role of [runtime.username,workerUrl.username])for(const p of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'])
   assert.equal((await q("SELECT has_table_privilege($1,'hon.school_chat_widgets',$2) ok",[role,p]))[0].ok,false,role+':'+p);
  const fns=await q("SELECT p.oid,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND p.proname = ANY($1)",[NEW_FNS]);
  assert.equal(fns.length,NEW_FNS.length,fns.map(f=>f.proname).join());
  for(const f of fns){
   assert.equal((await q("SELECT has_function_privilege($1,$2,'EXECUTE') ok",[runtime.username,f.oid]))[0].ok,ENTRY.includes(f.proname),'runtime '+f.proname);
   assert.equal((await q("SELECT has_function_privilege($1,$2,'EXECUTE') ok",[workerUrl.username,f.oid]))[0].ok,false,'worker '+f.proname);
  }
  await assert.rejects(restricted.query('SELECT hon.school_chat_widget_live($1)',[K()]),/permission denied/);}
 pass('forced deny-all RLS on the bubble table with no client privilege; the runtime executes exactly the four public and two staff entry points, the worker none');

 const module=await Test.createTestingModule({controllers:[CC.SchoolConversationsController,PublicSiteChatController,PublicChatWidgetController,W.ChatWidgetSettingsController],
  providers:[SchoolConversationsService,PublicSiteChatService,W.ChatWidgetSettingsService,W.ChatWidgetHumanUiGuard,CC.ConversationReadGuard,CC.ConversationReplyGuard,CC.ConversationUpdateGuard,CC.ConversationMarkReadGuard,CC.ConversationLinkGuard,CC.ConversationCreateLeadGuard,HonIdentityService,{provide:RuntimeDatabaseService,useValue:database}]}).compile();
 app=module.createNestApplication({logger:false,bodyParser:false});app.use(publicSiteChatTransport());app.use(require('express').json());app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');origin=await app.getUrl();process.env.HON_PUBLIC_ORIGIN=origin;
 await q("UPDATE hon.hon_os_signup_program SET status='TEST_MODE',recorded_at=clock_timestamp() WHERE program_id=1");
 terms=(await q('SELECT id FROM hon.hon_os_signup_terms_versions ORDER BY version DESC LIMIT 1'))[0].id;
 {const l=(await q('SELECT version v,signups_per_hour sh,signups_per_day sd,trials_per_hour h,trials_per_day d FROM hon.hon_os_admission_limit_versions ORDER BY version DESC LIMIT 1'))[0];
  const used=(await q("SELECT count(*) FILTER (WHERE registered_at>clock_timestamp()-interval '1 hour') hr,count(*) FILTER (WHERE registered_at>clock_timestamp()-interval '1 day') dy FROM hon.hon_os_school_registrations"))[0];
  const sh=Math.max(l.sh,Number(used.hr)+20),sd=Math.max(l.sd,Number(used.dy)+20,sh);
  if(sh>l.sh||sd>l.sd)await q('INSERT INTO hon.hon_os_admission_limit_versions(version,signups_per_hour,signups_per_day,trials_per_hour,trials_per_day) VALUES($1,$2,$3,$4,$5)',[l.v+1,sh,sd,l.h,l.d]);}
 const a=await register('alpha'),b=await register('beta');a.slug='alpha-'+K().slice(0,8);b.slug='beta-'+K().slice(0,8);
 for(const x of [a,b])await setAccess(x,'ACTIVE');
 const reader=await staff(a,'reader',['conversation.read']);

 // 2. Staff settings: read with conversation.read, change only with conversation.manage; first save makes the code.
 let keyA,version;
 {let s=C.validateChatWidgetSettings(ok(await readSettings(reader)));
  assert.deepEqual(s,{enabled:false,heading:'',greeting:'',publicKey:null,version:0,live:false,canManage:false});
  assert.equal((await setSettings(reader,{enabled:true,heading:'Chat',greeting:'Hi',newCode:false,expectedVersion:0})).status,403);
  assert.equal((await staffSend(settingsPath(b),{identity:a})).status,403,'another school is refused');
  for(const bad of [{enabled:true,heading:'x'.repeat(81),greeting:'',newCode:false,expectedVersion:0},{enabled:true,heading:'',greeting:'',newCode:false},
   {enabled:'yes',heading:'',greeting:'',newCode:false,expectedVersion:0},{enabled:true,heading:'a\u0007',greeting:'',newCode:false,expectedVersion:0}])
   assert.equal((await setSettings(a,bad)).status,400,JSON.stringify(bad));
  const key=K();
  const r=C.validateChatWidgetReceipt(ok(await setSettings(a,{enabled:true,heading:' Chat with Alpha ',greeting:'Ask us anything.',newCode:false,expectedVersion:0},key)));
  assert.equal(r.replayed,false);assert.match(r.record.publicKey,/^[0-9a-f]{48}$/);assert.deepEqual([r.record.enabled,r.record.heading,r.record.version,r.record.live,r.record.canManage],[true,'Chat with Alpha',1,true,true]);
  keyA=r.record.publicKey;version=1;
  const again=C.validateChatWidgetReceipt(ok(await setSettings(a,{enabled:true,heading:' Chat with Alpha ',greeting:'Ask us anything.',newCode:false,expectedVersion:0},key)));
  assert.equal(again.replayed,true);assert.equal(again.record.publicKey,keyA);
  assert.equal((await setSettings(a,{enabled:false,heading:'',greeting:'',newCode:false,expectedVersion:0},key)).status,409,'a key reused with another body');
  const stale=await setSettings(a,{enabled:true,heading:'x',greeting:'',newCode:false,expectedVersion:0});assert.equal(stale.status,409);assert.equal(stale.body.code,'CHAT_WIDGET_STALE');
  s=C.validateChatWidgetSettings(ok(await readSettings(reader)));assert.equal(s.publicKey,keyA);assert.equal(s.canManage,false);
  const au=await q("SELECT next_state FROM hon.audit_events WHERE action_code='conversation.chat_widget.set' AND school_id=$1",[a.school]);
  assert.equal(au.length,1);assert(!JSON.stringify(au).includes('Alpha'),'audit keeps switches and versions, not the words');}
 pass('staff with conversation.read see the bubble and its code; only conversation.manage changes it; the first save makes a 48-hex code; replays, reused keys and stale versions are handled; audit has no words');

 // 3. What the bubble shows; strict transport; off, lapsed or unknown is 404 with nothing written.
 {let r=await face(keyA);assert.equal(r.status,200);assert.deepEqual(C.verifyChatWidgetFace(r.body),{result:'ok',schoolName:'Synthetic alpha Dojo',heading:'Chat with Alpha',greeting:'Ask us anything.'});
  assert.equal((await face('f'.repeat(48))).status,404);
  for(const p of [wpath(keyA,'face')+'?x=1',wpath(keyA.toUpperCase(),'face'),wpath(keyA.slice(1),'face'),'/v1/public/chat-widget/'+keyA+'/other'])assert.equal((await http(p)).status,400,p);
  assert.equal((await http(wpath(keyA,'face'),{method:'POST',headers:json,body:{}})).status,400);
  const before=await counts();
  await setAccess(a,'SUSPENDED');assert.equal((await face(keyA)).status,404);assert.equal((await wstart(keyA,startBody())).status,404);await setAccess(a,'ACTIVE');
  const off=C.validateChatWidgetReceipt(ok(await setSettings(a,{enabled:false,heading:'Chat with Alpha',greeting:'Ask us anything.',newCode:false,expectedVersion:version})));version++;
  assert.equal(off.record.live,false);assert.equal((await face(keyA)).status,404);assert.equal((await wstart(keyA,startBody())).status,404);
  assert.deepEqual(await counts(),before);
  ok(await setSettings(a,{enabled:true,heading:'Chat with Alpha',greeting:'Ask us anything.',newCode:false,expectedVersion:version}));version++;
  for(const bad of [startBody({email:undefined}),startBody({message:''}),startBody({website:'http://spam.example.invalid'}),{...startBody(),extra:1}]){
   for(const k of Object.keys(bad))if(bad[k]===undefined)delete bad[k];
   assert.equal((await wstart(keyA,bad)).status,400,JSON.stringify(bad));}
  assert.deepEqual(await counts(),before);}
 pass('the bubble shows the school name, heading and greeting only while on and the school is live and entitled; strict paths, no query, GET-only face; otherwise 404 and nothing written');

 // 4. A bubble chat is a 0733 chat tied to the bubble, not a website; tokens never cross between a bubble and a HON site.
 let tokenA,cA;
 {const first=await wstart(keyA,startBody({name:'Robin',email:'robin@example.invalid',message:'Hello from your WordPress site'}));
  assert.equal(first.status,201,JSON.stringify(first.body));tokenA=first.body.token;
  const s=await sessionOf(tokenA);assert.equal(s.website_id,null);assert(s.widget_id);
  cA=await conv(s.conversation_id);assert.equal(cA.channel,'WEB_CHAT');assert.equal(cA.person_id,null);
  let r=await wsend(keyA,tokenA,{message:'Second',clientMessageId:K()});assert.equal(r.status,200);
  r=await wread(keyA,tokenA);assert.deepEqual(r.body.chat.messages.map(m=>m.body),['Hello from your WordPress site','Second']);
  await publish(a,true);
  assert.equal((await readChat(a.slug,tokenA)).status,410,'a bubble token does not open on the HON site');
  const siteChat=await start(a.slug,startBody());assert.equal(siteChat.status,201);
  assert.equal((await wread(keyA,siteChat.body.token)).status,410,'a site token does not open on the bubble');
  ok(await setSettings(b,{enabled:true,heading:'',greeting:'',newCode:false,expectedVersion:0}));
  const keyB=C.validateChatWidgetSettings(ok(await readSettings(b))).publicKey;
  assert.equal((await wread(keyB,tokenA)).status,410,'another school\'s bubble never reads this chat');
  await assert.rejects(q("INSERT INTO hon.school_web_chat_sessions(id,organization_id,school_id,conversation_id,token_hash,visitor_name,visitor_email,last_visitor_at) VALUES($1,$2,$3,$4,$5,'X','x@example.invalid',now())",
   [K(),a.org,a.school,cA.id,createHash('sha256').update(K()).digest()]),/one_place|violates/);}
 pass('a bubble chat is one WEB_CHAT conversation tied to the bubble (no website); its token never opens on the HON site or another school, and a site token never opens on the bubble; every session has exactly one place');

 // 5. The 0733 limits count every chat of the school, wherever it started.
 {const email='shared-'+K().slice(0,6)+'@example.invalid';
  assert.equal((await start(a.slug,startBody({email}))).status,201);assert.equal((await wstart(keyA,startBody({email}))).status,201);
  assert.equal((await wstart(keyA,startBody({email}))).status,201);assert.equal((await wstart(keyA,startBody({email}))).status,429);
  let limited=0;for(let i=0;i<8;i++){const r=await wsend(keyA,tokenA,{message:'n'+i,clientMessageId:K()});if(r.status===429)limited++;}
  assert.equal(limited,2,'8 per chat a minute (two already sent)');}
 pass('3 new chats per address an hour count site and bubble chats together; 8 messages per chat a minute');

 // 6. Staff: the inbox shows the bubble chat; replies reach the visitor; turning the bubble off stops both sides.
 {let d=await detail(a,cA.id);assert.equal(d.contact.visitor.name,'Robin');assert.equal(d.contact.visitor.chatOn,true);
  const replied=ok(await cmd(a,cA.id,'replies',C.CONVERSATION_REPLY_COMMAND,{expectedVersion:d.conversation.version,body:'Come in Saturday!'}),201);
  assert.equal(replied.message.delivery,'ACCEPTED');
  let r=await wread(keyA,tokenA);assert.equal(r.body.chat.messages.at(-1).body,'Come in Saturday!');assert.equal(r.body.chat.messages.at(-1).from,'SCHOOL');
  assert.equal((await detail(a,cA.id)).messages.at(-1).delivery,'DELIVERED');
  ok(await setSettings(a,{enabled:false,heading:'Chat with Alpha',greeting:'Ask us anything.',newCode:false,expectedVersion:version}));version++;
  assert.equal((await wread(keyA,tokenA)).status,404);
  d=await detail(a,cA.id);assert.equal(d.contact.visitor.chatOn,false);
  const off=await cmd(a,cA.id,'replies',C.CONVERSATION_REPLY_COMMAND,{expectedVersion:d.conversation.version,body:'Still there?'});
  assert.equal(off.status,422);assert.equal(off.body.code,'CONVERSATION_CHAT_OFF');
  ok(await setSettings(a,{enabled:true,heading:'Chat with Alpha',greeting:'Ask us anything.',newCode:false,expectedVersion:version}));version++;
  assert.equal((await wread(keyA,tokenA)).status,200);}
 pass('staff see the bubble chat with what the visitor typed, reply into the visitor panel (DELIVERED once fetched); with the bubble off visitors get 404 and replies CONVERSATION_CHAT_OFF');

 // 7. A new code: the old line stops at once; open chats continue under the new code.
 {const r=C.validateChatWidgetReceipt(ok(await setSettings(a,{enabled:true,heading:'Chat with Alpha',greeting:'Ask us anything.',newCode:true,expectedVersion:version})));version++;
  assert.notEqual(r.record.publicKey,keyA);assert.equal((await face(keyA)).status,404);assert.equal((await wstart(keyA,startBody())).status,404);
  assert.equal((await face(r.record.publicKey)).status,200);assert.equal((await wread(r.record.publicKey,tokenA)).status,200);keyA=r.record.publicKey;}
 pass('making a new code retires the old line at once; a visitor already chatting keeps the same chat under the new code');

 // 8. Evidence: a bubble is never removed, keeps its school and moves one version at a time; sessions keep their place.
 {const w=(await q('SELECT * FROM hon.school_chat_widgets WHERE school_id=$1',[a.school]))[0];
  await assert.rejects(q('DELETE FROM hon.school_chat_widgets WHERE id=$1',[w.id]),/never removed/);
  await assert.rejects(q('TRUNCATE hon.school_chat_widgets CASCADE'));
  await assert.rejects(q('UPDATE hon.school_chat_widgets SET school_id=$2 WHERE id=$1',[w.id,b.school]));
  await assert.rejects(q('UPDATE hon.school_chat_widgets SET enabled=false WHERE id=$1',[w.id]),/one version at a time/);
  const s=await sessionOf(tokenA);
  await assert.rejects(q('UPDATE hon.school_web_chat_sessions SET widget_id=NULL,website_id=$2 WHERE id=$1',[s.id,(await q('SELECT id FROM hon.school_websites WHERE school_id=$1',[a.school]))[0].id]),/keeps who it is/);}
 pass('a bubble is never deleted or truncated, keeps its school and moves one version at a time; a session never moves between a bubble and a website');

 // 9. The canonical 011 sections pass with the fixture's roles and catch an extra grant.
 {const verify=await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
  for(const [startMark,endMark,msg,fn] of [['-- School chat bubble exact verification (0781)','-- End school chat bubble exact verification.',/Unsafe school chat bubble function: hon.school_chat_widget_live/,'hon.school_chat_widget_live(uuid)'],
   ['-- School conversations exact verification (0364)','-- End school conversations exact verification.',/Unsafe school conversation function: hon.conversation_lock/,'hon.conversation_lock(uuid,integer)']]){
   const section=verify.split(startMark)[1]?.split(endMark)[0];assert(section,'011 section');
   const body=section.replace(/^[^\n]*\n[^\n]*\n/,'').replaceAll('hon_communication_worker',workerUrl.username).replaceAll('hon_runtime',runtime.username);
   await q(body);
   await q(`GRANT EXECUTE ON FUNCTION ${fn} TO ${runtime.username}`);await assert.rejects(q(body),msg);await q(`REVOKE EXECUTE ON FUNCTION ${fn} FROM ${runtime.username}`);
   await q(body);}}
 pass('the canonical 011 verification of 0781 and of the replaced 0364/0733 staff functions passes and refuses an extra runtime grant');
 console.log(`Chat bubble on own website (0781): ${groups} proof groups passed.`);
}finally{
 if(app)await app.close().catch(()=>{});else await database.onModuleDestroy?.()?.catch?.(()=>{});
 await Promise.allSettled([admin.end(),restricted.end()]);
}
