// Connect your own AI assistant (0768) integrity proof, TEST MODE, disposable Champions Club database only.
// Owner (David, 2026-12-08): Claude/ChatGPT sign in with a consent page, Grok uses a secret address; read-only unless allowed;
// 60 calls a minute and 2,000 a day; recent activity per assistant; group owners tick locations.
import { CHAMPIONS_OWNER_ROLE, CHAMPIONS_RUNTIME_ROLE, championsProofTargets, verifyChampionsProofConnection } from './champions-proof-target.mjs';
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID as K, randomBytes, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
await import('./test-champions-proof-target.mjs');
const targets=championsProofTargets(process.env);
if(Object.keys(process.env).some(key=>/^(?:OPENAI|ANTHROPIC|OPENROUTER|DIRECT_LLM_API|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS|HEYGEN|HIGGSFIELD|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER))(?:_|$)/i.test(key)))throw new Error('Provider credentials/execution switches are forbidden.');
const admin=new pg.Client(targets.owner),rt=new pg.Client(targets.runtime);
const q=async(sql,args=[])=>(await admin.query(sql,args)).rows;
const call=async(sql,args)=>(await rt.query(sql,args)).rows[0].r;
const deny=(p,code,msg)=>assert.rejects(p,e=>{assert.equal(e.code,code,e.stack);if(msg)assert.match(e.message,msg);return true;});
const hex=()=>randomBytes(32).toString('hex');
const b64=b=>b.toString('base64url');
let groups=0;const pass=n=>console.log(`PASS OUTSIDE AI ASSISTANTS ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`oaa-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:oaa:${n}:${K()}`,email:`oaa-${n}-${tag}@example.invalid`});
const g1=person('group'),solo=person('solo'),outsider=person('outsider');
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'OAA synthetic','OAA synthetic','OAA main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`oaa-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'OAA '+slug,schoolSlug:`oaa-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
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
const page=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_assistant_connections($1) r',[who.subject]));
const link=(who,org,school,input,hash=hex(),key=K())=>as(who,org,school,req=>call('SELECT hon.create_assistant_secret_link($1,$2::jsonb,$3,$4,$5,$6) r',[who.subject,JSON.stringify(input),hash,key,req,K()]));
const manage=(who,org,school,input,key=K())=>as(who,org,school,req=>call('SELECT hon.manage_assistant_connection($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,req,K()]));
const consentRead=(who,org,school,input)=>as(who,org,school,()=>call('SELECT hon.read_assistant_consent($1,$2::jsonb) r',[who.subject,JSON.stringify(input)]));
const approve=(who,org,school,input,code=hex(),key=K())=>as(who,org,school,req=>call('SELECT hon.approve_assistant_consent($1,$2::jsonb,$3,$4,$5,$6) r',[who.subject,JSON.stringify(input),code,key,req,K()]));
const tool=(kind,hash,name,args={})=>call('SELECT hon.assistant_tool_call($1,$2,$3,$4::jsonb) r',[kind,hash,name,JSON.stringify(args)]);
const session=(kind,hash)=>call('SELECT hon.read_assistant_session($1,$2) r',[kind,hash]);
const register=(input,hosts=['claude.ai','chatgpt.com'])=>call('SELECT hon.register_assistant_oauth_client($1::jsonb,$2::text[]) r',[JSON.stringify(input),hosts]);
const exchange=input=>call('SELECT hon.exchange_assistant_oauth_code($1::jsonb) r',[JSON.stringify(input)]);
const refresh=input=>call('SELECT hon.refresh_assistant_oauth_token($1::jsonb) r',[JSON.stringify(input)]);
const pkce=()=>{const verifier=b64(randomBytes(32));return {verifier,challenge:b64(createHash('sha256').update(verifier).digest())};};
const activity=async c=>(await q('SELECT tool,outcome,detail,school_id FROM hon.assistant_activity WHERE connection_id=$1 ORDER BY id',[c]));

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 const entry=['read_assistant_connections(text)','create_assistant_secret_link(text,jsonb,text,uuid,uuid,uuid)','manage_assistant_connection(text,jsonb,uuid,uuid,uuid)',
  'read_assistant_consent(text,jsonb)','approve_assistant_consent(text,jsonb,text,uuid,uuid,uuid)','register_assistant_oauth_client(jsonb,text[])',
  'exchange_assistant_oauth_code(jsonb)','refresh_assistant_oauth_token(jsonb)','read_assistant_session(text,text)','assistant_tool_call(text,text,text,jsonb)'];
 for(const f of entry)assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 for(const f of ['guard_assistant_connection_requests()','assistant_owner_at(uuid,uuid,uuid)','assistant_owner_human(text)','assistant_owner_locations(uuid,uuid)',
  'assistant_checked_schools(uuid,uuid,jsonb)','assistant_connection_json(uuid)','assistant_disconnect(uuid,text,uuid)','assistant_request_replay(uuid,uuid,uuid,uuid,text)',
  'assistant_client_for(text,text)','assistant_redirect_ok(text,text[])','assistant_connection_for(text,text)','assistant_live_locations(uuid)','assistant_page(jsonb)',
  'assistant_date(jsonb,text,date)','assistant_local(timestamptz,text)','assistant_tool_read(text,uuid,uuid,text,jsonb)','assistant_not_seen(uuid,uuid,integer)',
  'assistant_log(uuid,uuid,uuid,text,text,text)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,false,f);
 for(const t of ['assistant_oauth_clients','assistant_connections','assistant_connection_schools','assistant_secret_links','assistant_oauth_codes','assistant_oauth_tokens',
  'assistant_call_windows','assistant_activity','assistant_connection_requests'])
  assert.equal((await q("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+t]))[0].ok,false,t);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const a='-- Outside AI assistants exact verification (0768)',b='-- End outside AI assistants exact verification.';
 const section=canonical.slice(canonical.indexOf(a),canonical.indexOf(b));assert(section.length>200,a);await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('ten runtime entry points (owner page, secret address, manage, consent read and allow, OAuth register/exchange/refresh, call session, tool call); every helper private; no table privilege; the canonical 011 section passes');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OAA synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OAA synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 const B=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[B.organizationId]);
 const ob=await invite(B.schoolId,outsider);await accept(ob,outsider);outsider.principal=await principalOf(outsider);
 const staffer=async(label,perms)=>{
  const who=person(label),user=K();who.principal=K();
  await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OAA staff')",[user,who.subject,who.email]);
  await q("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'OAA staff')",[who.principal,user]);
  const roleId=(await q("INSERT INTO hon.roles(organization_id,code,name,is_system_role) VALUES($1,$2,$2,false) RETURNING id",[org,`OAA_${label.toUpperCase()}_${tag}`]))[0].id;
  for(const p of perms)await q('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3)',[roleId,org,p]);
  await q("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 day')",[org,down,who.principal,roleId]);
  return who;};
 const manager=await staffer('manager',['reporting.view','people.read','planning.revenue.manage','billing.membership.read']);
 // A few people at down and one at west, a task, a class.
 const ppl=[];for(const [g,f,e,ph] of [['Ana','Rivera','ana@example.invalid','+15555550101'],['Ben','Cho','ben@example.invalid','+15555550102'],['Cara','Diaz',null,'+15555550103']])
  ppl.push((await q('INSERT INTO hon.people(organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[org,down,g,f,e,ph]))[0].id);
 await q('INSERT INTO hon.people(organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,$4)',[org,west,'Wes','Tern']);
 await q("INSERT INTO hon.contact_tasks(organization_id,school_id,person_id,title,priority,status,created_by_principal_id,version) VALUES($1,$2,$3,'Call about trial','HIGH','OPEN',$4,1)",[org,down,ppl[0],g1.principal]);
 pass('a group of three locations (group owner of all, a per-location owner at north), a manager without the owner role, another organization; people and a task');

 // ---------- owner page and secret address ----------
 const L=(o={})=>({label:'Grok',schoolIds:[down,west],allowTasks:false,...o});
 for(const bad of [L({label:''}),L({label:' x'}),L({label:'a<b'}),L({schoolIds:[]}),L({schoolIds:[down,down]}),L({schoolIds:['nope']}),{...L(),extra:1},L({allowTasks:'no'})])
  await deny(link(g1,org,down,bad),'22023');
 await deny(link(g1,org,down,L(),'short'),'22023');
 await deny(link(manager,org,down,L({schoolIds:[down]})),'42501');
 await deny(page(manager,org,down),'42501');
 await deny(link(solo,org,north,L({schoolIds:[north,down]})),'42501'); // solo owns north only
 await deny(link(g1,org,down,L({schoolIds:[B.schoolId]})),'42501');
 const secret=hex(),key=K();
 const made=await link(g1,org,down,L(),secret,key);
 assert.deepEqual([made.replayed,made.secretShown],[false,true]);
 const again=await link(g1,org,down,L(),hex(),key);
 assert.deepEqual([again.connectionId,again.replayed,again.secretShown],[made.connectionId,true,false]);
 await deny(link(g1,org,down,L({label:'Other'}),hex(),key),'23505');
 const soloLink=hex(),soloMade=await link(solo,org,north,L({label:'North bot',schoolIds:[north]}),soloLink);
 const pg1=await page(g1,org,down);
 assert.deepEqual(pg1.ownerLocations.map(l=>l.schoolId).sort(),[down,west,north].sort());
 assert.deepEqual(pg1.connections.map(c=>c.connectionId).sort(),[made.connectionId,soloMade.connectionId].sort());
 const pgSolo=await page(solo,org,north);
 assert.deepEqual(pgSolo.connections.map(c=>c.connectionId),[soloMade.connectionId]); // the group link holds no north location
 assert.equal((await q("SELECT count(*)::int c FROM hon.audit_events WHERE organization_id=$1 AND action_code='assistant.connection.secret_link'",[org]))[0].c,2);
 assert.equal((await q('SELECT count(*)::int c FROM hon.assistant_secret_links WHERE token_hash=$1',[secret]))[0].c,1);
 pass('only a live owner of every named location makes a secret address (manager, outsider location, another owner\'s location refused); bad input refused; a replay returns the same connection without a secret; key reuse refused; the page lists the owner locations and connections holding at least one of them; audited; only the hash is stored');

 // ---------- calls ----------
 assert.equal((await tool('SECRET_LINK',hex(),'list_locations')).error,'UNAUTHORIZED');
 assert.equal((await tool('BEARER',secret,'list_locations')).error,'UNAUTHORIZED'); // a secret address is not a bearer token
 const ses=await session('SECRET_LINK',secret);
 assert.deepEqual([ses.ok,ses.allowTasks,ses.locations.length],[true,false,2]);
 const locs=await tool('SECRET_LINK',secret,'list_locations');
 assert.deepEqual(locs.result.locations.map(l=>l.location).sort(),[down,west].sort());
 assert.equal((await tool('SECRET_LINK',secret,'school_overview')).error,'LOCATION_REQUIRED');
 assert.equal((await tool('SECRET_LINK',secret,'school_overview',{location:north})).error,'LOCATION_NOT_ALLOWED');
 assert.equal((await tool('SECRET_LINK',secret,'school_overview',{location:B.schoolId})).error,'LOCATION_NOT_ALLOWED');
 assert.equal((await tool('SECRET_LINK',secret,'drop_tables')).error,'TOOL_UNKNOWN');
 assert.equal((await tool('SECRET_LINK',secret,'create_task',{location:down})).error,'TOOL_UNKNOWN');
 assert.equal((await tool('SECRET_LINK',secret,'school_overview',{location:down,sql:'x'})).error,'ARGUMENTS_INVALID');
 const ov=await tool('SECRET_LINK',secret,'school_overview',{location:down});
 assert.equal(ov.ok,true);assert.equal(ov.location.location,down);
 for(const k of ['activeStudents','newStudents','appointments','leadsWon','leadsLost','income','openLeads','newLeadsThisMonth','classesNext7Days','attendanceLast30Days','openTasks','membersNotSeen14Days'])
  assert(k in ov.result,k);
 assert.equal(ov.result.openTasks,1);
 const all=await tool('SECRET_LINK',secret,'search_contacts',{location:down});
 assert.deepEqual(all.result.contacts.map(c=>c.name),['Ben Cho','Cara Diaz','Ana Rivera']);
 assert.equal(all.result.total,3);
 assert.deepEqual(Object.keys(all.result.contacts[0]).sort(),['email','kind','membershipEndsAt','membershipPlan','name','personId','phone','program','sample'].sort());
 assert.deepEqual((await tool('SECRET_LINK',secret,'search_contacts',{location:down,query:'rIV'})).result.contacts.map(c=>c.name),['Ana Rivera']);
 assert.deepEqual((await tool('SECRET_LINK',secret,'search_contacts',{location:down,query:'555-0103'})).result.contacts.map(c=>c.name),['Cara Diaz']);
 assert.deepEqual((await tool('SECRET_LINK',secret,'search_contacts',{location:down,query:'%'})).result.contacts,[]);
 const pg2=await tool('SECRET_LINK',secret,'search_contacts',{location:down,limit:2});
 assert.equal(pg2.result.nextCursor,'2');
 assert.deepEqual((await tool('SECRET_LINK',secret,'search_contacts',{location:down,limit:2,cursor:'2'})).result.contacts.map(c=>c.name),['Ana Rivera']);
 assert.deepEqual((await tool('SECRET_LINK',secret,'search_contacts',{location:west})).result.contacts.map(c=>c.name),['Wes Tern']);
 assert.equal((await tool('SECRET_LINK',secret,'search_contacts',{location:down,limit:51})).error,'ARGUMENTS_INVALID');
 assert.equal((await tool('SECRET_LINK',secret,'list_classes',{location:down,from:'2026-01-01',to:'2026-03-01'})).error,'ARGUMENTS_INVALID');
 assert.equal((await tool('SECRET_LINK',secret,'list_classes',{location:down,from:'2026-02-30'})).error,'ARGUMENTS_INVALID');
 for(const [t,k] of [['list_memberships','memberships'],['list_membership_plans','plans'],['list_classes','classes'],['list_attendance','attendance'],['members_not_seen','members'],['list_invoices','invoices'],['list_tasks','tasks']]){
  const r=await tool('SECRET_LINK',secret,t,{location:down});assert.equal(r.ok,true,t);assert(Array.isArray(r.result[k]),t);}
 assert.deepEqual((await tool('SECRET_LINK',secret,'list_tasks',{location:down})).result.tasks.map(t=>[t.title,t.contact]),[['Call about trial','Ana Rivera']]);
 assert.equal((await tool('SECRET_LINK',secret,'members_not_seen',{location:down,days:3})).error,'ARGUMENTS_INVALID');
 const log=await activity(made.connectionId);
 assert(log.every(r=>['ALLOWED','REFUSED'].includes(r.outcome)));
 assert.deepEqual(log.slice(0,4).map(r=>[r.tool,r.outcome,r.detail]),[['list_locations','ALLOWED',null],['school_overview','REFUSED','LOCATION_REQUIRED'],['school_overview','REFUSED','LOCATION_NOT_ALLOWED'],['school_overview','REFUSED','LOCATION_NOT_ALLOWED']]);
 const callsNow=(await q("SELECT calls FROM hon.assistant_call_windows WHERE connection_id=$1 AND window_kind='DAY'",[made.connectionId]))[0].calls;
 assert.equal(callsNow,log.length);
 pass('a wrong secret or the wrong credential kind is unauthorized (not logged); the session lists two locations; a location is required with several and must be one of the connection\'s; unknown tools (including task changes) and unknown or bad arguments refused; overview, contacts (search by name, email and phone digits, LIKE wildcards literal, paging), memberships, plans, classes (at most 31 days), attendance, members not seen, invoices and tasks answer at each location; every proved call logged and counted');

 // ---------- limits ----------
 await q("UPDATE hon.assistant_call_windows SET calls=60 WHERE connection_id=$1 AND window_kind='MINUTE'",[made.connectionId]);
 let lim=await tool('SECRET_LINK',secret,'list_locations');
 assert.deepEqual([lim.error,lim.retryAfterSeconds>0&&lim.retryAfterSeconds<=60],['RATE_LIMITED',true]);
 await q("UPDATE hon.assistant_call_windows SET calls=0 WHERE connection_id=$1 AND window_kind='MINUTE'",[made.connectionId]);
 await q("UPDATE hon.assistant_call_windows SET calls=2000 WHERE connection_id=$1 AND window_kind='DAY'",[made.connectionId]);
 lim=await tool('SECRET_LINK',secret,'list_locations');
 assert.equal(lim.error,'RATE_LIMITED');assert(lim.retryAfterSeconds<=86400);
 assert.deepEqual((await activity(made.connectionId)).slice(-2).map(r=>[r.outcome,r.detail]),[['LIMITED','MINUTE_LIMIT'],['LIMITED','DAY_LIMIT']]);
 assert.equal((await q("SELECT calls FROM hon.assistant_call_windows WHERE connection_id=$1 AND window_kind='DAY'",[made.connectionId]))[0].calls,2000);
 await q("UPDATE hon.assistant_call_windows SET calls=1 WHERE connection_id=$1",[made.connectionId]);
 // A read that fails for any other reason is still counted and logged, never free to retry.
 await q('ALTER FUNCTION hon.school_dashboard_kpis(uuid,uuid,text,timestamptz,timestamptz) RENAME TO oaa_kpis_away');
 let failed;
 try { failed=await tool('SECRET_LINK',secret,'school_overview',{location:down}); }
 finally { await q('ALTER FUNCTION hon.oaa_kpis_away(uuid,uuid,text,timestamptz,timestamptz) RENAME TO school_dashboard_kpis'); }
 assert.equal(failed.error,'READ_FAILED');
 assert.deepEqual((await activity(made.connectionId)).slice(-1).map(r=>[r.outcome,r.detail]),[['REFUSED','READ_FAILED']]);
 assert.equal((await q("SELECT calls FROM hon.assistant_call_windows WHERE connection_id=$1 AND window_kind='MINUTE'",[made.connectionId]))[0].calls,2);
 assert.equal((await tool('SECRET_LINK',secret,'school_overview',{location:down})).ok,true);
 await q("UPDATE hon.assistant_call_windows SET calls=1 WHERE connection_id=$1",[made.connectionId]);
 pass('60 calls a minute and 2,000 a day: a call over either limit is refused with a retry time, logged LIMITED and not counted; a read that fails is still counted and logged');

 // ---------- owner access ends ----------
 const ownerGrant=(await q("SELECT g.id FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id WHERE g.principal_id=$1 AND g.school_id=$2 AND r.code='OWNER' AND g.revoked_at IS NULL",[g1.principal,west]))[0].id;
 await q('UPDATE hon.principal_role_grants SET effective_until=clock_timestamp() WHERE id=$1',[ownerGrant]);
 assert.deepEqual((await tool('SECRET_LINK',secret,'list_locations')).result.locations.map(l=>l.location),[down]);
 assert.equal((await tool('SECRET_LINK',secret,'search_contacts',{location:west})).error,'LOCATION_NOT_ALLOWED');
 assert.equal((await tool('SECRET_LINK',secret,'search_contacts')).ok,true); // one live location left: no location needed
 await q("UPDATE hon.schools SET status='SUSPENDED' WHERE id=$1",[down]).catch(async()=>q("UPDATE hon.schools SET status='INACTIVE' WHERE id=$1",[down]));
 assert.equal((await tool('SECRET_LINK',secret,'school_overview')).error,'NO_LOCATION');
 await q("UPDATE hon.schools SET status='ACTIVE' WHERE id=$1",[down]);
 await q('UPDATE hon.principal_role_grants SET effective_until=NULL WHERE id=$1',[ownerGrant]);
 // A suspended organization (or one outside its entitlement window) has no location an assistant can read.
 assert.equal((await tool('SECRET_LINK',secret,'school_overview',{location:down})).ok,true);
 const ent=(await q('SELECT status FROM hon.organization_entitlements WHERE organization_id=$1',[org]))[0];
 await q("UPDATE hon.organization_entitlements SET status='SUSPENDED' WHERE organization_id=$1",[org]);
 let susp;
 try { susp=await tool('SECRET_LINK',secret,'school_overview'); }
 finally { await q('UPDATE hon.organization_entitlements SET status=$2 WHERE organization_id=$1',[org,ent.status]); }
 assert.equal(susp.error,'NO_LOCATION');
 assert.equal((await session('SECRET_LINK',secret)).locations.length>0,true);
 pass('the connecting owner losing the owner role at a location, the location no longer ACTIVE, or the organization suspended stops that location at the next call');

 // ---------- manage ----------
 const M=(o={})=>({connectionId:made.connectionId,action:'ALLOW_TASKS',expectedVersion:1,...o});
 await deny(manage(g1,org,down,M({expectedVersion:2})),'40001');
 await deny(manage(g1,org,down,M({action:'READ_ONLY'})),'22023');
 await deny(manage(solo,org,north,M()),'42501');
 await deny(manage(outsider,B.organizationId,B.schoolId,M()),'P0002');
 const allowed=await manage(g1,org,down,M());
 assert.deepEqual([allowed.connection.allowTasks,allowed.connection.version],[true,2]);
 assert.equal((await session('SECRET_LINK',secret)).allowTasks,true);
 await deny(manage(g1,org,down,M({action:'SET_LOCATIONS',expectedVersion:2,schoolIds:[down,west]})),'22023');
 await deny(manage(solo,org,north,{...M({action:'SET_LOCATIONS',expectedVersion:2,schoolIds:[north]}),connectionId:made.connectionId}),'42501');
 const moved=await manage(g1,org,down,M({action:'SET_LOCATIONS',expectedVersion:2,schoolIds:[down,north]}));
 assert.deepEqual(moved.connection.locations.map(l=>l.schoolId).sort(),[down,north].sort());
 // solo owns north (one of its locations now): may disconnect, not change.
 await deny(manage(solo,org,north,M({action:'READ_ONLY',expectedVersion:3})),'42501');
 const gone=await manage(solo,org,north,M({action:'DISCONNECT',expectedVersion:3}));
 assert.deepEqual([gone.connection.status,gone.connection.disconnectReason],['DISCONNECTED','OWNER']);
 assert.equal((await tool('SECRET_LINK',secret,'list_locations')).error,'UNAUTHORIZED');
 assert.equal((await session('SECRET_LINK',secret)).ok,false);
 await deny(manage(g1,org,down,M({action:'ALLOW_TASKS',expectedVersion:4})),'55000');
 assert.equal((await q("SELECT count(*)::int c FROM hon.audit_events WHERE organization_id=$1 AND action_code LIKE 'assistant.connection.%'",[org]))[0].c,5);
 pass('allow task changes / read-only and new locations need a live owner of every old and new location and the current version; no change refused; any owner of one location may disconnect, which stops the address at once; audited');

 // ---------- OAuth: register ----------
 const R=(o={})=>({kind:'DCR',clientId:null,clientName:'Claude',clientUri:'https://claude.ai',redirectUris:['https://claude.ai/api/mcp/auth_callback'],...o});
 for(const bad of [R({redirectUris:['https://evil.example/cb']}),R({redirectUris:['http://claude.ai/cb']}),R({redirectUris:['https://claude.ai/cb#x']}),R({redirectUris:[]}),
   R({clientName:''}),R({clientName:'<b>'}),R({clientUri:'http://x'}),R({clientId:'hon_x'}),R({kind:'CIMD',clientId:'https://evil.example/meta.json'}),{...R(),extra:1},
   R({redirectUris:['https://claude.ai.evil.example/cb']})])
  assert.equal((await register(bad)).error,'invalid_client_metadata',JSON.stringify(bad));
 assert.equal((await register(R(),['Bad Host'])).error,'invalid_client_metadata');
 const dcr=await register(R({redirectUris:['https://claude.ai/api/mcp/auth_callback','http://localhost:6274/cb']}));
 assert.equal(dcr.ok,true);assert.match(dcr.clientId,/^hon_[0-9a-f]{36}$/);
 const cimd=await register(R({kind:'CIMD',clientId:'https://chatgpt.com/oauth/client.json',clientName:'ChatGPT',clientUri:'https://chatgpt.com',redirectUris:['https://chatgpt.com/connector_platform_oauth_redirect']}));
 assert.equal(cimd.clientId,'https://chatgpt.com/oauth/client.json');
 assert.equal((await register(R({kind:'CIMD',clientId:'https://chatgpt.com/oauth/client.json',clientName:'ChatGPT 2',clientUri:'https://chatgpt.com',redirectUris:['https://chatgpt.com/connector_platform_oauth_redirect']}))).clientName,'ChatGPT 2');
 pass('dynamic registration gives a new client id; return addresses must be https on an allowed host (exact) or http localhost; no fragments; a client metadata document address must be https on an allowed host and a newer one replaces the name; bad metadata refused');

 // ---------- OAuth: consent, code, tokens ----------
 const redirect='https://claude.ai/api/mcp/auth_callback';
 await deny(consentRead(g1,org,down,{clientId:dcr.clientId,redirectUri:'https://claude.ai/other'}),'P0002');
 await deny(consentRead(manager,org,down,{clientId:dcr.clientId,redirectUri:redirect}),'42501');
 const cr=await consentRead(g1,org,down,{clientId:dcr.clientId,redirectUri:redirect});
 assert.deepEqual([cr.client.name,cr.client.redirectHost,cr.locations.length],['Claude','claude.ai',3]);
 const P=pkce(),C=(o={})=>({clientId:dcr.clientId,redirectUri:redirect,codeChallenge:P.challenge,schoolIds:[down,north],allowTasks:false,...o});
 await deny(approve(g1,org,down,C({codeChallenge:'short'})),'22023');
 await deny(approve(solo,org,north,C()),'42501');
 const code1=hex(),ap=await approve(g1,org,down,C(),code1);
 assert.equal((await q('SELECT status FROM hon.assistant_connections WHERE id=$1',[ap.connectionId]))[0].status,'PENDING');
 const E=(o={})=>({codeHash:code1,clientId:dcr.clientId,redirectUri:redirect,verifierChallenge:P.challenge,accessHash:hex(),refreshHash:hex(),...o});
 assert.equal((await exchange(E({verifierChallenge:pkce().challenge}))).error,'invalid_grant'); // wrong verifier burns the code
 assert.equal((await exchange(E())).error,'invalid_grant'); // reuse: disconnects
 assert.equal((await q('SELECT disconnect_reason FROM hon.assistant_connections WHERE id=$1',[ap.connectionId]))[0].disconnect_reason,'CODE_REUSED');
 const P2=pkce(),code2=hex(),ap2=await approve(g1,org,down,C({codeChallenge:P2.challenge}),code2);
 assert.equal((await exchange(E({codeHash:code2,verifierChallenge:P2.challenge,clientId:cimd.clientId}))).error,'invalid_grant'); // wrong client burns it
 const P3=pkce(),code3=hex(),ap3=await approve(g1,org,down,C({codeChallenge:P3.challenge}),code3);
 const access=hex(),ref=hex();
 const tok=await exchange(E({codeHash:code3,verifierChallenge:P3.challenge,accessHash:access,refreshHash:ref}));
 assert.deepEqual([tok.ok,tok.connectionId,tok.expiresIn,tok.scope],[true,ap3.connectionId,3600,'school.read']);
 assert.deepEqual((await tool('BEARER',access,'list_locations')).result.locations.map(l=>l.location).sort(),[down,north].sort());
 assert.equal((await tool('SECRET_LINK',access,'list_locations')).error,'UNAUTHORIZED');
 assert.equal((await refresh({refreshHash:access,clientId:dcr.clientId,accessHash:hex(),newRefreshHash:hex()})).error,'invalid_grant'); // an access token is not a refresh token
 assert.equal((await refresh({refreshHash:ref,clientId:cimd.clientId,accessHash:hex(),newRefreshHash:hex()})).error,'invalid_grant');
 const access2=hex(),ref2=hex();
 assert.equal((await refresh({refreshHash:ref,clientId:dcr.clientId,accessHash:access2,newRefreshHash:ref2})).ok,true);
 assert.equal((await tool('BEARER',access,'list_locations')).error,'UNAUTHORIZED'); // old access revoked
 assert.equal((await tool('BEARER',access2,'list_locations')).ok,true);
 await q("UPDATE hon.assistant_oauth_tokens SET expires_at=clock_timestamp()-interval '1 second' WHERE token_hash=$1",[access2]);
 assert.equal((await tool('BEARER',access2,'list_locations')).error,'UNAUTHORIZED');
 assert.equal((await refresh({refreshHash:ref,clientId:dcr.clientId,accessHash:hex(),newRefreshHash:hex()})).error,'invalid_grant'); // reuse of a rotated refresh: disconnects
 assert.equal((await q('SELECT disconnect_reason FROM hon.assistant_connections WHERE id=$1',[ap3.connectionId]))[0].disconnect_reason,'REFRESH_REUSED');
 assert.equal((await refresh({refreshHash:ref2,clientId:dcr.clientId,accessHash:hex(),newRefreshHash:hex()})).error,'invalid_grant');
 // expired code
 const P4=pkce(),code4=hex(),ap4=await approve(g1,org,down,C({codeChallenge:P4.challenge,allowTasks:true}),code4);
 await q("UPDATE hon.assistant_oauth_codes SET expires_at=clock_timestamp()-interval '1 second' WHERE code_hash=$1",[code4]);
 assert.equal((await exchange(E({codeHash:code4,verifierChallenge:P4.challenge}))).error,'invalid_grant');
 const P5=pkce(),code5=hex(),ap5=await approve(g1,org,down,C({codeChallenge:P5.challenge,allowTasks:true,schoolIds:[north]}),code5);
 const t5=await exchange(E({codeHash:code5,verifierChallenge:P5.challenge}));
 assert.equal(t5.scope,'school.read tasks.write');
 const view=await page(g1,org,down);
 assert.equal(view.connections.find(c=>c.connectionId===ap4.connectionId).status,'PENDING'); // a fresh unfinished sign-in shows as waiting
 assert.equal(view.connections.find(c=>c.connectionId===ap5.connectionId).status,'ACTIVE');
 assert.equal(view.connections.find(c=>c.connectionId===ap5.connectionId).clientHost,'claude.ai');
 assert.equal((await page(solo,org,north)).connections.some(c=>c.connectionId===ap5.connectionId),true);
 assert.equal((await q('SELECT count(*)::int c FROM hon.assistant_oauth_tokens WHERE token_hash IN ($1,$2)',[access,ref]))[0].c,2);
 // A sign-in still waiting for its code can be disconnected, which makes the code useless; nothing else can change it.
 const P6=pkce(),code6=hex(),ap6=await approve(g1,org,down,C({codeChallenge:P6.challenge}),code6);
 const v6=(await page(g1,org,down)).connections.find(c=>c.connectionId===ap6.connectionId);
 assert.equal(v6.status,'PENDING');
 await deny(manage(g1,org,down,{connectionId:ap6.connectionId,action:'ALLOW_TASKS',expectedVersion:v6.version}),'P0002');
 assert.equal((await manage(g1,org,down,{connectionId:ap6.connectionId,action:'DISCONNECT',expectedVersion:v6.version})).connection.status,'DISCONNECTED');
 assert.equal((await exchange(E({codeHash:code6,verifierChallenge:P6.challenge}))).error,'invalid_grant');
 // Abandoned sign-ins (waiting more than 10 minutes) never count toward the 50 connections, for secret addresses as for sign-ins.
 const live=(await q("SELECT count(*)::int c FROM hon.assistant_connections WHERE organization_id=$1 AND (status='ACTIVE' OR (status='PENDING' AND created_at>clock_timestamp()-interval '10 minutes'))",[org]))[0].c;
 const owner=(await q('SELECT owner_principal_id o, oauth_client_id k FROM hon.assistant_connections WHERE id=$1',[ap4.connectionId]))[0];
 await q("INSERT INTO hon.assistant_connections(organization_id,owner_principal_id,method,oauth_client_id,label,status,created_at) SELECT $1,$2,'OAUTH',$3,'Abandoned','PENDING',clock_timestamp()-interval '1 hour' FROM generate_series(1,$4::int)",[org,owner.o,owner.k,50-live]);
 const lateLink=await link(g1,org,down,{label:'After abandoned',schoolIds:[down],allowTasks:false});
 assert.equal(lateLink.secretShown,true);
 await q("UPDATE hon.assistant_connections SET created_at=clock_timestamp() WHERE organization_id=$1 AND label='Abandoned'",[org]);
 await deny(link(g1,org,down,{label:'Over the cap',schoolIds:[down],allowTasks:false}),'54000');
 await q("DELETE FROM hon.assistant_connections WHERE organization_id=$1 AND label='Abandoned'",[org]);
 pass('consent: only a live owner of every ticked location allows; a 5-minute PKCE S256 code is single use (a wrong verifier or client burns it; reuse disconnects); tokens are bearer-only; refresh rotates and revokes the old pair; a reused refresh disconnects; an expired access token or code is refused; task permission shows in the scope; the page shows sign-in connections with the client host; a waiting sign-in can only be disconnected, which voids its code; abandoned sign-ins never count toward the 50 connections');
}finally{
 await Promise.allSettled([admin.end(),rt.end()]);
}
console.log(`PASS OUTSIDE AI ASSISTANTS: ${groups} groups`);
