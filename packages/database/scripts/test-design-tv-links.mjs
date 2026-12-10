/** Lobby TV links (0779, slide show S2): real signed HON sessions -> Nest/guards -> the four runtime entry points, and the
 *  public TV read with no session, on the marked disposable communication delivery database. Schools are SYNTHETIC sign-ups
 *  made through the 0241 runtime entry point. A TV link only shows a saved deck: nothing is sent, published, charged or called
 *  outside the link table, its audit and outbox. */
import assert from 'node:assert/strict';
import {randomUUID as K,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {request} from 'node:http';
import zlib from 'node:zlib';
import pg from 'pg';
import {readFile} from 'node:fs/promises';
const owner=new URL(process.env.DATABASE_URL??''),runtime=new URL(process.env.HON_RUNTIME_DATABASE_URL??''),workerUrl=new URL(process.env.HON_COMMUNICATION_WORKER_DATABASE_URL??'');
for(const [u,user]of [[owner,'hon_comm_delivery_owner'],[runtime,'hon_comm_delivery_runtime'],[workerUrl,'hon_comm_delivery_worker']]){
 assert.equal(u.protocol,'postgresql:');assert.equal(u.hostname,'localhost');assert.equal(u.port,'5432');assert.equal(u.pathname,'/hon_comm_delivery_validation');assert.equal(u.username,user);assert(u.password);assert.equal(u.search,'');assert.equal(u.hash,'');
}
for(const key of Object.keys(process.env))assert(!/^(?:PG[A-Z_]*|STRIPE.*|SQUARE.*|TWILIO.*|SENDGRID.*|ZERNIO.*|OPENAI.*|OPENROUTER.*|ANTHROPIC.*|SUPABASE.*|AWS.*|HIGGSFIELD.*|HEYGEN.*|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|ZERNIO|EMAIL|CREATIVE).*)$/i.test(key),key);
const require=createRequire(new URL('../../../apps/api/package.json',import.meta.url));require('reflect-metadata');
const {Test}=require('@nestjs/testing'),{issueSession,HON_SESSION_COOKIE}=require('@hon/auth');
const {ValidationPipe}=require('@nestjs/common');
const {json}=require('express');
const {RuntimeDatabaseService}=require('./dist/foundation/runtime-database.service.js');
const {HonIdentityService}=require('./dist/foundation/hon-identity.service.js');
const DC=require('./dist/creative-studio/creative-designs.controller.js');
const {publicDesignTvTransport}=require('./dist/creative-studio/design-tv-transport.js');
const {CreativeDesignsService}=require('./dist/creative-studio/creative-designs.service.js');
const C=require('@hon/contracts');
const admin=new pg.Client({connectionString:owner.toString(),ssl:false}),restricted=new pg.Client({connectionString:runtime.toString(),ssl:false}),worker=new pg.Client({connectionString:workerUrl.toString(),ssl:false});
const database=new RuntimeDatabaseService();let app,groups=0,origin;
const session={mode:'OIDC',audience:'design-tv-disposable',secret:createHash('sha256').update(K()).digest('hex')};
Object.assign(process.env,{HON_AUTH_MODE:session.mode,HON_SESSION_AUDIENCE:session.audience,HON_SESSION_JWT_SECRET:session.secret,HON_SESSION_VERIFIED_EMAIL_ENABLED:'true'});
const pass=name=>console.log('PASS DESIGN TV '+(++groups)+' '+name);
const q=async(sql,args=[])=>(await admin.query(sql,args)).rows;
async function send(path,{identity,method='GET',body,command,key,headers={}}={}){
 const cookie=identity?HON_SESSION_COOKIE+'='+issueSession(identity,{...session,emitVerifiedEmail:true},Math.floor(Date.now()/1000)):undefined;
 const text=body===undefined?undefined:JSON.stringify(body);
 command??=method==='GET'?C.CREATIVE_DESIGNS_READ_COMMAND:path.endsWith('/tv')?C.DESIGN_TV_COMMAND:path.endsWith('/status')?C.CREATIVE_DESIGN_STATUS_COMMAND:path.endsWith('/photos')?C.CREATIVE_DESIGN_PHOTO_COMMAND:C.CREATIVE_DESIGN_SAVE_COMMAND;
 return new Promise((resolve,reject)=>{const req=request(origin+'/v1/'+path,{method,headers:{...(cookie?{cookie}:{}),origin,'sec-fetch-site':'same-origin','sec-fetch-mode':'same-origin','sec-fetch-dest':'empty',
  'x-hon-human-command':command,...(text?{'content-type':'application/json','content-length':Buffer.byteLength(text)}:{}),...(key?{'idempotency-key':key}:{}),...headers}},res=>{let t='';res.on('data',c=>t+=c);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(t||'{}'),headers:res.headers}));});req.on('error',reject);if(text)req.write(text);req.end();});
}
const ok=(r,status=200)=>{assert.equal(r.status,status,JSON.stringify(r.body).slice(0,400));assert.equal(r.headers['cache-control'],'private, no-store');return r.body;};
const human=label=>({externalSubject:'oidc:designtv:'+label+':'+K(),email:label+'-'+K()+'@example.invalid',emailVerified:true});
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
 const grant=K();await q("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')",[grant,x.org,x.school,principal,role]);
 return {...p,org:x.org,school:x.school,principal,grant,role};}
const setAccess=(x,status)=>q("UPDATE hon.organization_entitlements SET status=$2,effective_from=clock_timestamp()-interval '1 day',effective_until=NULL,updated_at=clock_timestamp() WHERE organization_id=$1",[x.org,status]);
const base=x=>`organizations/${x.org}/schools/${x.school}/creative-studio/designs`;
const list=async(x,params={})=>C.verifyCreativeDesignList(ok(await send(base(x)+(Object.keys(params).length?'?'+new URLSearchParams(params):''),{identity:x})).data,params);
const el={x:36,y:40,w:300,h:60,rotation:0,opacity:1,locked:false};
const title=(o={})=>({id:'title',kind:'text',...el,text:'Summer camp\nAges 6-12 · July',font:'DISPLAY',size:48,bold:true,italic:false,color:'#C8102E',align:'center',lineHeight:1.1,...o});
const doc=(elements=[title()],pages=1)=>({v:1,pages:Array.from({length:pages},(_,i)=>({background:'#FFFFFF',elements:i?[]:elements}))});
const draft=(o={})=>({designId:null,expectedVersion:0,name:'Summer camp flyer',sizeCode:'FLYER_LETTER',document:doc(),...o});
const save=(x,body,key=K())=>send(base(x),{identity:x,method:'POST',body,key});
const setStatus=(x,id,body,key=K())=>send(base(x)+'/'+id+'/status',{identity:x,method:'POST',body,key});
const addPhoto=(x,body,key=K())=>send(base(x)+'/photos',{identity:x,method:'POST',body,key});
const chunk=(type,data)=>{const t=Buffer.from(type,'latin1'),len=Buffer.alloc(4),crc=Buffer.alloc(4);len.writeUInt32BE(data.length);crc.writeUInt32BE(zlib.crc32(Buffer.concat([t,data]))>>>0);return Buffer.concat([len,t,data,crc]);};
const png=(extra=[],shade=0)=>Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',Buffer.from('00000001000000010806000000','hex')),...extra,
 chunk('IDAT',zlib.deflateSync(Buffer.from([0,shade,0,0,255]))),chunk('IEND',Buffer.alloc(0))]);

const pub=path=>new Promise((resolve,reject)=>{const req=request(origin+'/v1/public/design-tv/'+path,{method:'GET'},res=>{let t='';res.on('data',c=>t+=c);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(t||'{}'),headers:res.headers}));});req.on('error',reject);req.end();});
const tvRead=async(x,id)=>C.verifyDesignTvState(ok(await send(base(x)+'/'+id+'/tv',{identity:x})).data,id);
const tvSet=(x,id,body,key=K())=>send(base(x)+'/'+id+'/tv',{identity:x,method:'POST',body,key});
const tvCounts=async()=>(await q("SELECT (SELECT count(*) FROM hon.school_design_tv_links)::int l,(SELECT count(*) FROM hon.audit_events WHERE action_code LIKE 'creative_design.tv_%')::int a,(SELECT count(*) FROM hon.outbox_events WHERE event_type='creative_design.tv_link_changed')::int o,(SELECT count(*) FROM hon.communication_messages)::int m"))[0];
const ENTRY=['read_school_design_tv_link','set_school_design_tv_link','resolve_design_tv','resolve_design_tv_photo'];
const HELPERS=['guard_school_design_tv_link','school_design_tv_link_json','design_tv_live_link'];

try{
 await Promise.all([admin.connect(),restricted.connect(),worker.connect()]);
 assert.equal((await q("SELECT shobj_description(oid,'pg_database') m FROM pg_database WHERE datname=current_database()"))[0].m,'HON disposable communication delivery validation');
 // 1. Custody.
 {const fns=await q("SELECT p.oid,p.proname,p.prosecdef FROM pg_proc p WHERE p.pronamespace='hon'::regnamespace AND p.proname=ANY($1)",[[...ENTRY,...HELPERS]]);
  assert.equal(fns.length,7,fns.map(f=>f.proname).join());
  for(const f of fns){
   assert.equal((await q("SELECT has_function_privilege($1,$2,'EXECUTE') ok",[runtime.username,f.oid]))[0].ok,ENTRY.includes(f.proname),'runtime '+f.proname);
   assert.equal((await q("SELECT has_function_privilege($1,$2,'EXECUTE') ok",[workerUrl.username,f.oid]))[0].ok,false,'worker '+f.proname);
   assert.equal((await q("SELECT has_function_privilege('public',$1,'EXECUTE') ok",[f.oid]))[0].ok,false,'public '+f.proname);
  }
  for(const priv of ['SELECT','INSERT','UPDATE','DELETE'])for(const role of [runtime.username,workerUrl.username])
   assert.equal((await q("SELECT has_table_privilege($1,'hon.school_design_tv_links',$2) ok",[role,priv]))[0].ok,false,role+' '+priv);
  assert.deepEqual((await q("SELECT relrowsecurity r,relforcerowsecurity f FROM pg_class WHERE oid='hon.school_design_tv_links'::regclass"))[0],{r:true,f:true});
  await assert.rejects(restricted.query("SELECT hon.design_tv_live_link('x')"),/permission denied/);
  await assert.rejects(worker.query("SELECT hon.resolve_design_tv('x')"),/permission denied/);
  const verify=await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
  const start=verify.indexOf('-- Lobby TV links exact verification');assert(start>=0,'the 011 section exists');
  const section=verify.slice(start,verify.indexOf('-- End lobby TV links exact verification',start));
  await admin.query(section.replaceAll('hon_runtime',runtime.username));
  for(const [drift,why] of [[`GRANT EXECUTE ON FUNCTION hon.design_tv_live_link(text) TO ${runtime.username}`,/drift/],[`GRANT SELECT ON hon.school_design_tv_links TO ${runtime.username}`,/Unsafe design TV link table posture/],
    ['ALTER TABLE hon.school_design_tv_links DISABLE TRIGGER immutable',/./],['ALTER FUNCTION hon.resolve_design_tv(text) SECURITY INVOKER',/drift/],['ALTER FUNCTION hon.design_tv_live_link(text) RESET search_path',/drift/]]){
   await admin.query('BEGIN');
   try{await admin.query(drift);await assert.rejects(admin.query(section.replaceAll('hon_runtime',runtime.username)),why,drift);}finally{await admin.query('ROLLBACK');}}}
 pass('the runtime executes exactly the read, the set and the two public TV reads; the guard, JSON helper and live-link lookup are private; the table has forced RLS and no grants; the 011 section passes and catches a leaked helper or table grant, a disabled guard and a public read whose definer or search path changed');

 const module=await Test.createTestingModule({controllers:[DC.CreativeDesignsController,DC.PublicDesignTvController],providers:[CreativeDesignsService,DC.CreativeDesignsReadGuard,DC.CreativeDesignSaveGuard,DC.CreativeDesignStatusGuard,DC.CreativeDesignPhotoGuard,DC.CreativeDesignTvGuard,HonIdentityService,{provide:RuntimeDatabaseService,useValue:database}]}).compile();
 app=module.createNestApplication({logger:false,bodyParser:false});app.use(publicDesignTvTransport({admit:()=>0}));app.use(json({limit:'2mb',strict:true}));app.setGlobalPrefix('v1');app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true}));await app.listen(0,'127.0.0.1');origin=await app.getUrl();process.env.HON_PUBLIC_ORIGIN=origin;
 await q("UPDATE hon.hon_os_signup_program SET status='TEST_MODE',recorded_at=clock_timestamp() WHERE program_id=1");
 terms=(await q('SELECT id FROM hon.hon_os_signup_terms_versions ORDER BY version DESC LIMIT 1'))[0].id;
 const a=await register('alpha'),b=await register('beta');
 for(const x of [a,b])await setAccess(x,'ACTIVE');

 // 2. A deck with a photo; a flyer that is not a deck.
 const before=await tvCounts();
 const placed=C.verifyCreativeDesignPhotoReceipt({photo:ok(await addPhoto(a,{mediaType:'image/png',data:png([],7).toString('base64')})).data,replayed:false},{mediaType:'image/png'}).photo;
 const loose=ok(await addPhoto(a,{mediaType:'image/png',data:png([],8).toString('base64')})).data;
 const pic={id:'pic',kind:'image',x:0,y:0,w:960,h:540,rotation:0,opacity:1,locked:false,imageId:placed.photoId,fit:'cover'};
 const deckDoc={v:1,pages:[{background:'#0B1F3A',elements:[title({w:1600,x:160,y:400})]},{background:'#FFFFFF',elements:[pic]}]};
 const deck=ok(await save(a,draft({name:'Lobby loop',sizeCode:'SLIDES_16_9',document:deckDoc}))).data;
 const flyer=ok(await save(a,draft())).data;
 assert.deepEqual(await tvRead(a,deck.designId),{designId:deck.designId,link:null},'no link yet');
 let r=await tvSet(a,flyer.designId,{action:'NEW',secondsPerSlide:10});
 assert.deepEqual([r.status,r.body.code],[409,'DESIGN_TV_NOT_A_DECK'],'a flyer cannot play on a TV');
 r=await tvSet(a,deck.designId,{action:'SECONDS',secondsPerSlide:10});
 assert.deepEqual([r.status,r.body.code],[404,'DESIGN_TV_LINK_NOT_FOUND'],'no link to change yet');
 for(const bad of [{action:'NEW',secondsPerSlide:4},{action:'NEW',secondsPerSlide:61},{action:'OFF',secondsPerSlide:10},{action:'NEW'},{action:'NEW',secondsPerSlide:10,token:'x'.repeat(43)}])
  assert.equal((await tvSet(a,deck.designId,bad)).status,400,JSON.stringify(bad));
 assert.deepEqual(await tvCounts(),before,'refusals write nothing');
 pass('a deck starts with no link; a flyer is refused, a missing link cannot be changed, and out-of-range seconds or extra fields are refused, all without writing');

 // 3. NEW makes one unguessable link; exact replay; the public read shows only the deck.
 const newKey=K();
 r=ok(await tvSet(a,deck.designId,{action:'NEW',secondsPerSlide:8},newKey));
 const first=C.verifyDesignTvReceipt({result:r.data,replayed:r.meta.replayed},{designId:deck.designId,action:'NEW',secondsPerSlide:8}).state.link;
 assert.match(first.token,/^[A-Za-z0-9_-]{43}$/);
 r=ok(await tvSet(a,deck.designId,{action:'NEW',secondsPerSlide:8},newKey));
 assert.deepEqual([r.data.link.token,r.meta.replayed],[first.token,true],'exact replay returns the same link');
 assert.equal((await tvSet(a,deck.designId,{action:'NEW',secondsPerSlide:9},newKey)).body.code,'IDEMPOTENCY_KEY_REUSED');
 assert.deepEqual(await tvRead(a,deck.designId),{designId:deck.designId,link:first});
 let shown=await pub(first.token);
 assert.equal(shown.status,200);assert.equal(shown.headers['cache-control'],'no-store');assert.equal(shown.headers['referrer-policy'],'no-referrer');
 const show=C.verifyDesignTvShow(shown.body.data);
 assert.deepEqual([show.schoolName,show.name,show.version,show.secondsPerSlide,show.document],['Synthetic alpha Dojo','Lobby loop',1,8,deckDoc]);
 assert.deepEqual(Object.keys(shown.body.data).sort(),['document','name','schoolName','secondsPerSlide','version'],'nothing else about the school');
 const photoRes=await pub(first.token+'/photos/'+placed.photoId);assert.equal(photoRes.status,200);const photo=C.verifyDesignTvPhoto(photoRes.body.data);
 assert.equal(Buffer.from(photo.data,'base64').equals((await q('SELECT content FROM hon.school_creative_design_photos WHERE id=$1',[placed.photoId]))[0].content),true);
 assert.equal((await pub(first.token+'/photos/'+loose.photoId)).status,404,'a school photo that is not in the deck is not served');
 assert.equal((await pub('A'.repeat(43))).status,404,'an unknown token shows nothing');
 assert.equal((await pub('short')).status,400,'a malformed token is refused at the door');
 pass('NEW makes a 43-character link with exact replay and key-reuse refusal; the public read is no-store, no-referrer and shows only the school name, deck name, version, seconds and slides; only photos placed in the deck are served');

 // 4. SECONDS keeps the token; NEW replaces it (old goes dark); OFF ends it.
 r=ok(await tvSet(a,deck.designId,{action:'SECONDS',secondsPerSlide:20}));
 assert.deepEqual([r.data.link.token,r.data.link.secondsPerSlide],[first.token,20]);
 assert.equal(C.verifyDesignTvShow((await pub(first.token)).body.data).secondsPerSlide,20);
 r=ok(await tvSet(a,deck.designId,{action:'NEW',secondsPerSlide:12}));
 const second=r.data.link;assert.notEqual(second.token,first.token);
 assert.equal((await pub(first.token)).status,404,'the replaced link stops at once');
 assert.equal((await pub(second.token)).status,200);
 // An edit to the deck shows on the TV at its next read.
 ok(await save(a,draft({designId:deck.designId,expectedVersion:1,name:'Lobby loop',sizeCode:'SLIDES_16_9',document:{v:1,pages:[deckDoc.pages[0]]}})));
 assert.deepEqual([C.verifyDesignTvShow((await pub(second.token)).body.data).version,(await pub(second.token)).body.data.document.pages.length],[2,1]);
 assert.equal((await pub(second.token+'/photos/'+placed.photoId)).status,404,'a photo taken off the deck is no longer served');
 r=ok(await tvSet(a,deck.designId,{action:'OFF',secondsPerSlide:null}));
 assert.equal(r.data.link,null);
 assert.equal((await pub(second.token)).status,404,'a turned-off link shows nothing');
 assert.equal((await tvSet(a,deck.designId,{action:'OFF',secondsPerSlide:null})).body.code,'DESIGN_TV_LINK_NOT_FOUND');
 assert.equal((await q('SELECT count(*)::int n FROM hon.school_design_tv_links WHERE design_id=$1 AND revoked_at IS NULL',[deck.designId]))[0].n,0);
 const after=await tvCounts();
 assert.deepEqual([after.l-before.l,after.a-before.a,after.o-before.o,after.m-before.m],[2,4,4,0],'two links, four audited and outboxed commands, no message sent');
 pass('SECONDS keeps the token, NEW replaces it and the old one goes dark at once, deck edits show at the next read, OFF ends the link; each command is audited and outboxed; nothing is sent');

 // 5. Authority: another school, read-only staff, and no-permission staff.
 r=ok(await tvSet(a,deck.designId,{action:'NEW',secondsPerSlide:10}));const live=r.data.link;
 assert.equal((await send(base(b)+'/'+deck.designId+'/tv',{identity:b})).body.code,'CREATIVE_DESIGN_NOT_FOUND','another school cannot see the link');
 assert.equal((await tvSet(b,deck.designId,{action:'OFF',secondsPerSlide:null})).body.code,'CREATIVE_DESIGN_NOT_FOUND','or turn it off');
 const reader=await staff(a,'reader',['creative.design.read']),none=await staff(a,'none',[]);
 assert.deepEqual(await tvRead(reader,deck.designId),{designId:deck.designId,link:live},'read permission reads the link');
 assert.equal((await tvSet(reader,deck.designId,{action:'OFF',secondsPerSlide:null})).status,403,'but cannot change it');
 assert.equal((await send(base(none)+'/'+deck.designId+'/tv',{identity:none})).status,403,'no permission, no read');
 assert.equal((await send(base(a)+'/'+deck.designId+'/tv',{identity:a,method:'POST',body:{action:'OFF',secondsPerSlide:null},key:K(),command:C.CREATIVE_DESIGN_SAVE_COMMAND})).status,403,'another command header is refused');
 assert.equal((await send(base(a)+'/'+deck.designId+'/tv',{identity:a,method:'POST',body:{action:'OFF',secondsPerSlide:null}})).body.code,'IDEMPOTENCY_KEY_REQUIRED');
 assert.equal((await pub(live.token)).status,200,'refusals left the link live');
 pass('another school can neither read nor turn off the link; read-only staff read it but cannot change it; staff without permission read nothing; a wrong command header or missing key is refused');

 // 6. The public read stops when the deck is archived, the school or organization is not active, or the plan is not in effect.
 ok(await setStatus(a,deck.designId,{expectedVersion:2,status:'ARCHIVED'}));
 assert.equal((await pub(live.token)).status,404,'an archived deck shows nothing');
 assert.equal((await tvSet(a,deck.designId,{action:'NEW',secondsPerSlide:10})).body.code,'DESIGN_TV_NOT_A_DECK','and cannot get a new link');
 ok(await setStatus(a,deck.designId,{expectedVersion:3,status:'ACTIVE'}));
 assert.equal((await pub(live.token)).status,200,'restored, the same link plays again');
 await setAccess(a,'SUSPENDED');
 assert.equal((await pub(live.token)).status,404,'a suspended plan shows nothing');
 await setAccess(a,'ACTIVE');
 for(const table of ['hon.schools','hon.organizations']){
  const id=table==='hon.schools'?a.school:a.org;
  await admin.query('BEGIN');
  try{await admin.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);await admin.query(`UPDATE ${table} SET status='SUSPENDED' WHERE id=$1`,[id]);
   assert.equal((await admin.query('SELECT hon.resolve_design_tv($1) d',[live.token])).rows[0].d,null,table+' not active');}
  finally{await admin.query('ROLLBACK');}}
 assert.equal((await pub(live.token)).status,200);
 pass('the public read goes dark while the deck is archived (and no new link can be made), while the plan is suspended, and while the school or organization is not active; it comes back when they are restored');

 // 7. Links are never deleted; token, deck and creator never change; a revoked link stays revoked.
 const link=(await q('SELECT * FROM hon.school_design_tv_links WHERE token=$1',[live.token]))[0];
 const revoked=(await q('SELECT * FROM hon.school_design_tv_links WHERE token=$1',[first.token]))[0];
 for(const [sql,args] of [['UPDATE hon.school_design_tv_links SET token=$2 WHERE id=$1',[link.id,'B'.repeat(43)]],['UPDATE hon.school_design_tv_links SET design_id=$2 WHERE id=$1',[link.id,flyer.designId]],
   ['DELETE FROM hon.school_design_tv_links WHERE id=$1',[link.id]],['UPDATE hon.school_design_tv_links SET revoked_at=NULL,revoked_by_principal_id=NULL WHERE id=$1',[revoked.id]],
   ['UPDATE hon.school_design_tv_links SET seconds_per_slide=30 WHERE id=$1',[revoked.id]],['TRUNCATE hon.school_design_tv_links',[]]]){
  await admin.query('BEGIN');try{await assert.rejects(admin.query(sql,args),/DESIGN_TV_LINK_IMMUTABLE|violates/,sql);}finally{await admin.query('ROLLBACK');}}
 await admin.query('BEGIN');try{await assert.rejects(admin.query('INSERT INTO hon.school_design_tv_links(organization_id,school_id,design_id,token,seconds_per_slide,created_by_principal_id) VALUES($1,$2,$3,$4,10,$5)',[a.org,a.school,deck.designId,'C'.repeat(43),a.principal]),/duplicate key|unique/,'one live link per deck');}finally{await admin.query('ROLLBACK');}
 pass('links cannot be deleted or truncated, their token, deck and creator never change, a revoked link cannot come back or change, and a deck has at most one live link');
}finally{await app?.close();await Promise.allSettled([admin.end(),restricted.end(),worker.end(),database.onModuleDestroy?.()]);}
