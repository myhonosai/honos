/** School website chat (0733, CA4): public visitor calls through the real transport -> Nest -> fixed runtime SQL, and real
 *  signed HON staff sessions for the inbox side, on the marked disposable communication delivery database. Schools are
 *  SYNTHETIC sign-ups made through the 0241 runtime entry point; websites are stood in by the owner connection. Nothing is
 *  sent anywhere: a web chat reply is only stored for the visitor's panel. Synthetic names only. */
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
const {PublicSiteChatController,PublicSiteChatService,publicSiteChatTransport}=require('./dist/website/public-site-chat.js');
const C=require('@hon/contracts');
const admin=new pg.Client({connectionString:owner.toString(),ssl:false}),restricted=new pg.Client({connectionString:runtime.toString(),ssl:false});
const database=new RuntimeDatabaseService();let app,groups=0,origin;
const session={mode:'OIDC',audience:'web-chat-disposable',secret:createHash('sha256').update(K()).digest('hex')};
Object.assign(process.env,{HON_AUTH_MODE:session.mode,HON_SESSION_AUDIENCE:session.audience,HON_SESSION_JWT_SECRET:session.secret,HON_SESSION_VERIFIED_EMAIL_ENABLED:'true'});
const pass=name=>console.log('PASS WEB CHAT '+(++groups)+' '+name);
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
const human=label=>({externalSubject:'oidc:chat:'+label+':'+K(),email:label+'-'+K()+'@example.invalid',emailVerified:true});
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

try{
 await Promise.all([admin.connect(),restricted.connect()]);
 assert.equal((await q("SELECT shobj_description(oid,'pg_database') m FROM pg_database WHERE datname=current_database()"))[0].m,'HON disposable communication delivery validation');
 // 1. Custody.
 {const c=(await q("SELECT relrowsecurity rls,relforcerowsecurity forced FROM pg_class WHERE oid='hon.school_web_chat_sessions'::regclass"))[0];assert(c.rls&&c.forced);
  assert.equal((await q("SELECT count(*) n FROM pg_policies WHERE schemaname='hon' AND tablename='school_web_chat_sessions'"))[0].n,'0');
  for(const role of [runtime.username,workerUrl.username])for(const p of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'])
   assert.equal((await q("SELECT has_table_privilege($1,'hon.school_web_chat_sessions',$2) ok",[role,p]))[0].ok,false,role+':'+p);
  const entry=['start_school_web_chat','send_school_web_chat','read_school_web_chat'];
  const fns=await q("SELECT p.oid,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND p.proname LIKE '%web_chat%'");
  assert.equal(fns.length,11,fns.map(f=>f.proname).join());
  for(const f of fns){
   assert.equal((await q("SELECT has_function_privilege($1,$2,'EXECUTE') ok",[runtime.username,f.oid]))[0].ok,entry.includes(f.proname),'runtime '+f.proname);
   assert.equal((await q("SELECT has_function_privilege($1,$2,'EXECUTE') ok",[workerUrl.username,f.oid]))[0].ok,false,'worker '+f.proname);
  }
  await assert.rejects(restricted.query('SELECT hon.school_web_chat_live($1)',[K()]),/permission denied/);
  await assert.rejects(restricted.query('SELECT hon.school_web_chat_possible_match(NULL::hon.school_conversations,NULL::hon.school_web_chat_sessions)'),/permission denied/);}
 pass('forced deny-all RLS on the session table with no client privilege; the runtime executes exactly the three public entry points and the worker none');

 const module=await Test.createTestingModule({controllers:[CC.SchoolConversationsController,PublicSiteChatController],providers:[SchoolConversationsService,PublicSiteChatService,CC.ConversationReadGuard,CC.ConversationReplyGuard,CC.ConversationUpdateGuard,CC.ConversationMarkReadGuard,CC.ConversationLinkGuard,CC.ConversationCreateLeadGuard,HonIdentityService,{provide:RuntimeDatabaseService,useValue:database}]}).compile();
 app=module.createNestApplication({logger:false,bodyParser:false});app.use(publicSiteChatTransport());app.use(require('express').json());app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');origin=await app.getUrl();process.env.HON_PUBLIC_ORIGIN=origin;
 await q("UPDATE hon.hon_os_signup_program SET status='TEST_MODE',recorded_at=clock_timestamp() WHERE program_id=1");
 terms=(await q('SELECT id FROM hon.hon_os_signup_terms_versions ORDER BY version DESC LIMIT 1'))[0].id;
 // Earlier proofs on this shared fixture register schools too and can use up the global hourly signup limit. Give this
 // proof (and the later ones on the fixture) signup headroom with a fixture-only limit version, as test-school-voice-apps does.
 {const l=(await q('SELECT version v,signups_per_hour sh,signups_per_day sd,trials_per_hour h,trials_per_day d FROM hon.hon_os_admission_limit_versions ORDER BY version DESC LIMIT 1'))[0];
  const used=(await q("SELECT count(*) FILTER (WHERE registered_at>clock_timestamp()-interval '1 hour') hr,count(*) FILTER (WHERE registered_at>clock_timestamp()-interval '1 day') dy FROM hon.hon_os_school_registrations"))[0];
  const sh=Math.max(l.sh,Number(used.hr)+20),sd=Math.max(l.sd,Number(used.dy)+20,sh);
  if(sh>l.sh||sd>l.sd)await q('INSERT INTO hon.hon_os_admission_limit_versions(version,signups_per_hour,signups_per_day,trials_per_hour,trials_per_day) VALUES($1,$2,$3,$4,$5)',[l.v+1,sh,sd,l.h,l.d]);}
 const a=await register('alpha'),b=await register('beta');a.slug='alpha-'+K().slice(0,8);b.slug='beta-'+K().slice(0,8);
 for(const x of [a,b])await setAccess(x,'ACTIVE');

 // 2. The switch: no site, unpublished, no CHAT section, lapsed school: UNAVAILABLE (404) with nothing written; bad input 400.
 {const before=await counts();
  assert.equal((await start(a.slug,startBody())).status,404);
  await publish(a,false);
  let r=await start(a.slug,startBody());assert.equal(r.status,404);assert.deepEqual(r.body,{result:'unavailable'});
  await publish(a,true);await unpublish(a);
  assert.equal((await start(a.slug,startBody())).status,404);
  await publish(a,true);await setAccess(a,'SUSPENDED');
  assert.equal((await start(a.slug,startBody())).status,404);await setAccess(a,'ACTIVE');
  await q("UPDATE hon.schools SET status='SUSPENDED' WHERE id=$1",[a.school]);assert.equal((await start(a.slug,startBody())).status,404);
  await q("UPDATE hon.schools SET status='ACTIVE' WHERE id=$1",[a.school]);
  for(const bad of [startBody({email:undefined}),startBody({email:'not-an-email'}),startBody({mobile:'5551234'}),startBody({name:' '}),startBody({message:'  '}),
   startBody({message:'x'.repeat(1001)}),startBody({clientMessageId:'x'}),{...startBody(),extra:1},startBody({website:'http://spam.example.invalid'})]){
   for(const k of Object.keys(bad))if(bad[k]===undefined)delete bad[k];
   r=await start(a.slug,bad);assert.equal(r.status,400,JSON.stringify(bad));assert.deepEqual(r.body,{result:'invalid'});}
  assert.equal((await http('/v1/public/site-chat/'+a.slug+'/start?x=1',{method:'POST',headers:json,body:startBody()})).status,400);
  assert.equal((await http('/v1/public/site-chat/'+a.slug.toUpperCase()+'/start',{method:'POST',headers:json,body:startBody()})).status,400);
  assert.equal((await http('/v1/public/site-chat/'+a.slug+'/start',{method:'POST',headers:{'content-type':'text/plain'},body:startBody()})).status,400);
  assert.equal((await http('/v1/public/site-chat/'+a.slug+'/start',{method:'POST',headers:json,raw:'{"name":"a","name":"b"}'})).status,400);
  assert.equal((await http('/v1/public/site-chat/'+a.slug+'/start',{method:'POST',headers:json,raw:'{"x":"'+'y'.repeat(5000)+'"}'})).status,400);
  assert.equal((await http('/v1/public/site-chat/'+a.slug+'/start',{method:'PUT',headers:json,body:startBody()})).status,400);
  assert.deepEqual(await counts(),before);}
 pass('the chat is on only for a PUBLISHED site whose published copy has a CHAT section and a live, entitled school; otherwise 404 unavailable and nothing written; strict transport and input');

 // 3. Start: one session, one WEB_CHAT conversation, one message; only the token hash is stored; ids-only audit and outbox.
 const pipeline=K(),stage=K();
 await q("INSERT INTO hon.crm_pipelines(id,organization_id,school_id,name) VALUES($1,$2,$3,'Inquiries')",[pipeline,a.org,a.school]);
 await q("INSERT INTO hon.crm_pipeline_stages(id,organization_id,school_id,pipeline_id,name,position) VALUES($1,$2,$3,$4,'New',1)",[stage,a.org,a.school,pipeline]);
 const first=await start(a.slug,startBody({name:' Sam ',email:'Sam.Visitor@Example.Invalid',message:'Hi\u0007 there\n'}));
 assert.equal(first.status,201,JSON.stringify(first.body));C.verifyWebsiteChatResult(first.body);
 const tokenA=first.body.token;assert.match(tokenA,/^[A-Za-z0-9_-]{43}$/);
 assert.deepEqual(first.body.chat.messages.map(m=>[m.from,m.body]),[['VISITOR','Hi there']]);assert.equal(first.body.chat.visitorName,'Sam');
 const sA=await sessionOf(tokenA);assert(sA);assert.equal(sA.visitor_email,'sam.visitor@example.invalid');
 assert.equal((await q("SELECT count(*) n FROM hon.school_web_chat_sessions WHERE token_hash=$1 OR encode(token_hash,'escape') LIKE '%'||$2||'%'",[Buffer.from(tokenA),tokenA]))[0].n,'0');
 const cA=await conv(sA.conversation_id);assert.equal(cA.channel,'WEB_CHAT');assert.equal(cA.contact_address,'web:'+sA.id);assert.equal(cA.unread,1);assert.equal(cA.person_id,null);
 {const m=(await q('SELECT * FROM hon.school_conversation_messages WHERE conversation_id=$1',[cA.id]));assert.equal(m.length,1);assert.match(m[0].provider_message_id,/^WC[0-9a-f]{32}$/);assert.equal(m[0].communication_message_id,null);
  const ev=(await q("SELECT payload FROM hon.outbox_events WHERE aggregate_id=$1 AND event_type='conversation.message.received'",[cA.id]));assert.equal(ev.length,1);
  assert.deepEqual(Object.keys(ev[0].payload).sort(),['channel','conversationId','leadId','messageId','newConversation','personId']);assert.equal(ev[0].payload.channel,'WEB_CHAT');
  const au=(await q("SELECT next_state FROM hon.audit_events WHERE entity_id=$1 AND action_code='conversation.message.receive'",[cA.id]));assert.equal(au.length,1);assert(!JSON.stringify(au[0]).includes('Hi there'));}
 pass('starting stores one session (token kept only as its SHA-256), one WEB_CHAT conversation and the cleaned first message with a WC id and no 0047 message; ids-only audit and outbox');

 // 4. Never linked automatically: the visitor's email and mobile are typed, not verified. Staff see one possible match
 //    (one person with the email, else one with the mobile; two people or another school: none) and link it themselves.
 {const ada=K(),lead=K(),twin1=K(),twin2=K();
  await q("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,'Ada','Parent','ada@example.invalid','+15125552001'),($4,$2,$3,'Twin','One','twin@example.invalid','+15125552002'),($5,$2,$3,'Twin','Two','twin@example.invalid','+15125552003')",[ada,a.org,a.school,twin1,twin2]);
  await q("INSERT INTO hon.crm_leads(id,organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,status) VALUES($1,$2,$3,$4,$5,$6,'OPEN')",[lead,a.org,a.school,ada,pipeline,stage]);
  await q("INSERT INTO hon.people(organization_id,school_id,given_name,family_name,email) VALUES($1,$2,'Other','School','other@example.invalid')",[b.org,b.school]);
  const idOf=async r=>(await sessionOf(r.body.token)).conversation_id;
  const byEmail=await start(a.slug,{name:'Mallory',email:'ADA@example.invalid',message:'Hi, it is Ada',clientMessageId:K()});const id1=await idOf(byEmail);
  const c1=await conv(id1);assert.deepEqual([c1.person_id,c1.lead_id],[null,null],'a typed email never links');
  const ev=await q("SELECT payload FROM hon.outbox_events WHERE aggregate_id=$1 AND event_type='conversation.message.received'",[id1]);assert.deepEqual([ev[0].payload.personId,ev[0].payload.leadId],[null,null]);
  const row=C.verifyConversationList(ok(await staffSend(base(a),{identity:a}))).conversations.find(c=>c.conversationId===id1);
  assert.equal(row.contactName,'Mallory','the list shows what the visitor typed, not the family record');assert.equal(row.personId,null);
  let d=await detail(a,id1);assert.equal(d.contact.person,null);assert.deepEqual(d.contact.visitor.possibleMatch,{personId:ada,name:'Ada Parent',matchedBy:'EMAIL',leadId:lead});
  const read=await readChat(a.slug,byEmail.body.token);assert(!JSON.stringify(read.body).includes('Parent'),'the visitor never sees the match');
  const byPhone=await start(a.slug,{name:'Ada',mobile:'+15125552001',message:'Hello',clientMessageId:K()});const id2=await idOf(byPhone);
  assert.equal((await conv(id2)).person_id,null);assert.deepEqual((await detail(a,id2)).contact.visitor.possibleMatch,{personId:ada,name:'Ada Parent',matchedBy:'MOBILE',leadId:lead});
  const twins=await start(a.slug,startBody({email:'twin@example.invalid'}));assert.equal((await detail(a,await idOf(twins))).contact.visitor.possibleMatch,null);
  const twinsPhone=await start(a.slug,startBody({email:'twin@example.invalid',mobile:'+15125552002'}));
  assert.deepEqual((await detail(a,await idOf(twinsPhone))).contact.visitor.possibleMatch,{personId:twin1,name:'Twin One',matchedBy:'MOBILE',leadId:null},'email ambiguous, mobile unique');
  const other=await start(a.slug,startBody({email:'other@example.invalid'}));assert.equal((await detail(a,await idOf(other))).contact.visitor.possibleMatch,null);
  // Staff confirm the match with the 0364 link command; the panel then shows the person and no longer a possible match.
  const linked=ok(await cmd(a,id2,'link',C.CONVERSATION_LINK_COMMAND,{expectedVersion:(await detail(a,id2)).conversation.version,personId:ada,leadId:lead}),200);
  assert.deepEqual([linked.conversation.personId,linked.conversation.leadId],[ada,lead]);
  d=await detail(a,id2);assert.equal(d.contact.person.personId,ada);assert.equal(d.contact.visitor.possibleMatch,null);}
 pass('a chat never links itself from a typed email or mobile; staff see one possible match (email first, then mobile; none for two people or another school), the visitor never does, and staff link it with the link command');

 // 5. A token reaches only its own chat on its own site; sends replay by client id; an expired chat is gone.
 await publish(b,true);
 {const otherChat=await start(b.slug,startBody({message:'Beta question'}));assert.equal(otherChat.status,201);
  let r=await readChat(a.slug,tokenA);assert.equal(r.status,200);assert.deepEqual(r.body.chat.messages.map(m=>m.body),['Hi there']);
  r=await readChat(b.slug,tokenA);assert.equal(r.status,410);assert.deepEqual(r.body,{result:'gone'});
  r=await readChat(a.slug,otherChat.body.token);assert.equal(r.status,410);
  r=await readChat(a.slug,'A'.repeat(43));assert.equal(r.status,410);
  for(const t of ['short','A'.repeat(44),'A'.repeat(42)+'=',''])assert.equal((await readChat(a.slug,t)).status,400,t);
  assert.equal((await http('/v1/public/site-chat/'+a.slug+'/messages')).status,400);
  const id=K();
  r=await sendChat(a.slug,tokenA,{message:'Second question',clientMessageId:id});assert.equal(r.status,200,JSON.stringify(r.body));
  r=await sendChat(a.slug,tokenA,{message:'Second question',clientMessageId:id});assert.equal(r.status,200);
  assert.deepEqual(r.body.chat.messages.map(m=>m.body),['Hi there','Second question']);
  assert.equal((await conv(cA.id)).unread,2);
  r=await sendChat(b.slug,tokenA,{message:'x',clientMessageId:K()});assert.equal(r.status,410);
  for(const bad of [{message:'',clientMessageId:K()},{message:'x'},{message:'x',clientMessageId:K(),more:1}])assert.equal((await sendChat(a.slug,tokenA,bad)).status,400);
  await q('ALTER TABLE hon.school_web_chat_sessions DISABLE TRIGGER school_web_chat_sessions_guard');
  await q("UPDATE hon.school_web_chat_sessions SET last_visitor_at=clock_timestamp()-interval '31 days' WHERE token_hash=$1",[hashOf(otherChat.body.token)]);
  await q('ALTER TABLE hon.school_web_chat_sessions ENABLE TRIGGER school_web_chat_sessions_guard');
  assert.equal((await readChat(b.slug,otherChat.body.token)).status,410);
  assert.equal((await sendChat(b.slug,otherChat.body.token,{message:'late',clientMessageId:K()})).status,410);}
 pass('a token reads and writes only its own chat on its own site; unknown, other-site and malformed tokens are refused; a repeated client id is stored once; 30 days after the last message the chat is gone');

 // 6. Limits: 8 per chat a minute, 3 new chats per address an hour, 30 new chats per school an hour.
 {let limited=0;const s=await start(b.slug,startBody());
  for(let i=0;i<9;i++){const r=await sendChat(b.slug,s.body.token,{message:'n'+i,clientMessageId:K()});if(r.status===429){limited++;assert.equal(r.headers['retry-after'],'60');}}
  assert.equal(limited,2,'8 per chat a minute (the first message counts)');
  const email='repeat-'+K().slice(0,6)+'@example.invalid';
  const outcomes=[];for(let i=0;i<4;i++)outcomes.push((await start(b.slug,startBody({email}))).status);
  assert.deepEqual(outcomes,[201,201,201,429]);
  const made=Number((await q('SELECT count(*) n FROM hon.school_web_chat_sessions WHERE school_id=$1',[b.school]))[0].n);
  const results=[];for(let i=made;i<31;i++)results.push((await start(b.slug,startBody())).status);
  assert.equal(results.at(-1),429);assert(results.slice(0,-1).every(s=>s===201));
  assert.equal((await q('SELECT count(*) n FROM hon.school_web_chat_sessions WHERE school_id=$1',[b.school]))[0].n,'30');}
 pass('8 visitor messages per chat a minute, 3 new chats per email or mobile an hour and 30 new chats per school an hour; the rest 429 with nothing stored');

 // 7. Staff: the chat is in the inbox with the visitor's name; the reply shows in the visitor's panel without a staff name.
 const reader=await staff(a,'reader',['conversation.read']);
 {const list=C.verifyConversationList(ok(await staffSend(base(a),{identity:a})));
  const row=list.conversations.find(c=>c.conversationId===cA.id);assert(row);assert.equal(row.channel,'WEB_CHAT');assert.equal(row.contactName,'Sam');
  let d=await detail(a,cA.id);assert.deepEqual(d.contact.visitor&&{...d.contact.visitor,lastVisitorAt:'x'},{name:'Sam',email:'sam.visitor@example.invalid',phone:null,chatOn:true,lastVisitorAt:'x',possibleMatch:null});
  assert.equal(d.contact.peopleWithNumber,0);
  const r=await cmd(reader,cA.id,'replies',C.CONVERSATION_REPLY_COMMAND,{expectedVersion:d.conversation.version,body:'Yes, at 10am!'});assert.equal(r.status,403);
  const replied=ok(await cmd(a,cA.id,'replies',C.CONVERSATION_REPLY_COMMAND,{expectedVersion:d.conversation.version,body:'Yes, at 10am!'}),201);
  assert.equal(replied.message.delivery,'ACCEPTED');assert.equal(replied.conversation.unread,0);
  assert.equal((await q("SELECT count(*) n FROM hon.communication_messages WHERE school_id=$1",[a.school]))[0].n,'0','no text or email queued');
  const seen=await readChat(a.slug,tokenA);assert.equal(seen.status,200);
  assert.deepEqual(seen.body.chat.messages.at(-1),{...seen.body.chat.messages.at(-1),from:'SCHOOL',body:'Yes, at 10am!'});
  assert(!JSON.stringify(seen.body).includes('Synthetic alpha'),'no staff name in the visitor view');
  d=await detail(a,cA.id);assert.equal(d.messages.at(-1).delivery,'DELIVERED');
  const ev=await q("SELECT payload FROM hon.outbox_events WHERE aggregate_id=$1 AND event_type='conversation.reply.posted'",[cA.id]);assert.equal(ev.length,1);assert.equal(ev[0].payload.channel,'WEB_CHAT');
  // The owner removes the Chat section: visitors see the chat as unavailable and staff replies are refused.
  await publish(a,false);
  assert.equal((await readChat(a.slug,tokenA)).status,404);assert.equal((await sendChat(a.slug,tokenA,{message:'hello?',clientMessageId:K()})).status,404);
  d=await detail(a,cA.id);assert.equal(d.contact.visitor.chatOn,false);
  const off=await cmd(a,cA.id,'replies',C.CONVERSATION_REPLY_COMMAND,{expectedVersion:d.conversation.version,body:'Still there?'});
  assert.equal(off.status,422);assert.equal(off.body.code,'CONVERSATION_CHAT_OFF');
  await publish(a,true);assert.equal((await readChat(a.slug,tokenA)).status,200);}
 pass('staff see the chat under the visitor name with what they typed; replies need conversation.manage, queue nothing, show in the visitor panel without staff names and turn DELIVERED once fetched; with the Chat section removed visitors get 404 and replies CONVERSATION_CHAT_OFF');

 // 8. Create lead from a chat: the visitor's email and mobile, source WEBSITE_CHAT, no automatic consent.
 {const s=await start(a.slug,{name:'Lee',email:'lee-'+K().slice(0,6)+'@example.invalid',mobile:'+15125553003',message:'Price?',clientMessageId:K()});
  const id=(await sessionOf(s.body.token)).conversation_id;const d=await detail(a,id);
  const lead={receipt:ok(await cmd(a,id,'lead',C.CONVERSATION_CREATE_LEAD_COMMAND,{expectedVersion:d.conversation.version,givenName:'Lee',familyName:'Visitor',pipelineId:pipeline,stageId:stage}),201)};
  const pe=(await q('SELECT * FROM hon.people WHERE id=$1',[lead.receipt.conversation.personId]))[0];
  assert.deepEqual([pe.email,pe.phone_e164],[(await sessionOf(s.body.token)).visitor_email,'+15125553003']);
  assert.equal((await q('SELECT source_code FROM hon.crm_leads WHERE id=$1',[lead.receipt.conversation.leadId]))[0].source_code,'WEBSITE_CHAT');
  assert.equal((await q('SELECT count(*) n FROM hon.communication_consents WHERE person_id=$1',[pe.id]))[0].n,'0');}
 pass('create lead from a chat makes the person with the visitor email and mobile and an OPEN WEBSITE_CHAT lead, with no automatic consent');

 // 9. Evidence: messages append-only; sessions keep who they are and their times only move forward; channel shapes enforced.
 {await assert.rejects(q("UPDATE hon.school_web_chat_sessions SET visitor_name='Other' WHERE id=$1",[sA.id]),/keeps who it is/);
  await assert.rejects(q("UPDATE hon.school_web_chat_sessions SET last_visitor_at=last_visitor_at-interval '1 day' WHERE id=$1",[sA.id]),/only move forward/);
  await assert.rejects(q('DELETE FROM hon.school_web_chat_sessions WHERE id=$1',[sA.id]),/never deleted/);
  await assert.rejects(q('TRUNCATE hon.school_web_chat_sessions CASCADE'));
  await assert.rejects(q("UPDATE hon.school_conversation_messages SET body='x' WHERE conversation_id=$1",[cA.id]));
  await assert.rejects(q("INSERT INTO hon.school_conversation_messages(conversation_id,organization_id,school_id,direction,author_kind,body,provider_message_id,occurred_at) VALUES($1,$2,$3,'INBOUND','CONTACT','x',$4,now())",[cA.id,a.org,a.school,'SM'+createHash('md5').update(K()).digest('hex')]),/WC id/);
  const sms=(await q("INSERT INTO hon.school_conversations(organization_id,school_id,channel,contact_address,last_message_at) VALUES($1,$2,'SMS','+15125554004',now()) RETURNING id",[a.org,a.school]))[0].id;
  await assert.rejects(q("INSERT INTO hon.school_conversation_messages(conversation_id,organization_id,school_id,direction,author_kind,body,author_principal_id,occurred_at) VALUES($1,$2,$3,'OUTBOUND','STAFF','x',$4,now())",[sms,a.org,a.school,a.principal]),/0364 shape/);
  await assert.rejects(q("INSERT INTO hon.school_conversation_messages(conversation_id,organization_id,school_id,direction,author_kind,body,provider_message_id,occurred_at) VALUES($1,$2,$3,'INBOUND','CONTACT','x',$4,now())",[sms,a.org,a.school,'WC'+createHash('md5').update(K()).digest('hex')]),/0364 shape/);}
 pass('sessions are never deleted or truncated and keep who they are with forward-only times; messages stay append-only; SMS and web chat messages keep their own shapes');

 // 10. The canonical 011 section passes with the fixture's roles and catches an extra grant.
 {const verify=await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
  for(const [startMark,endMark,msg,fn] of [['-- School website chat exact verification (0733)','-- End school website chat exact verification.',/Unsafe school website chat function: hon.school_web_chat_live/,'hon.school_web_chat_live(uuid)'],
   ['-- School conversations exact verification (0364)','-- End school conversations exact verification.',/Unsafe school conversation function: hon.conversation_lock/,'hon.conversation_lock(uuid,integer)']]){
   const section=verify.split(startMark)[1]?.split(endMark)[0];assert(section,'011 section');
   const body=section.replace(/^[^\n]*\n[^\n]*\n/,'').replaceAll('hon_communication_worker',workerUrl.username).replaceAll('hon_runtime',runtime.username);
   await q(body);
   await q(`GRANT EXECUTE ON FUNCTION ${fn} TO ${runtime.username}`);await assert.rejects(q(body),msg);await q(`REVOKE EXECUTE ON FUNCTION ${fn} FROM ${runtime.username}`);
   await q(body);}}
 pass('the canonical 011 verification of 0733 and of the extended 0364 functions passes and refuses an extra runtime grant');
 console.log(`School website chat (0733): ${groups} proof groups passed.`);
}finally{
 if(app)await app.close().catch(()=>{});else await database.onModuleDestroy?.()?.catch?.(()=>{});
 await Promise.allSettled([admin.end(),restricted.end()]);
}
