// Connect your own AI assistant (0768, 0769) integrity proof, TEST MODE, disposable Champions Club database only.
// Owner (David, 2026-12-08): Claude/ChatGPT sign in with a consent page, Grok uses a secret address; read-only unless allowed;
// 60 calls a minute and 2,000 a day; recent activity per assistant; group owners tick locations. 0769: contact-task assignee and
// task email queue, assistant task tools (only when allowed), and the pre-switch-on hardening.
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
 assert.equal((await tool('SECRET_LINK',secret,'create_task',{location:down})).error,'TASKS_NOT_ALLOWED'); // read-only connection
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
 pass('a wrong secret or the wrong credential kind is unauthorized (not logged); the session lists two locations; a location is required with several and must be one of the connection\'s; unknown tools, task changes on a read-only connection and unknown or bad arguments refused; overview, contacts (search by name, email and phone digits, LIKE wildcards literal, paging), memberships, plans, classes (at most 31 days), attendance, members not seen, invoices and tasks answer at each location; every proved call logged and counted');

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
 // 0769: the database keeps its own host list; a caller can narrow it, never widen it.
 assert.equal((await register(R({redirectUris:['https://evil.example/cb']}),['claude.ai','evil.example'])).error,'invalid_client_metadata');
 assert.equal((await register(R(),['chatgpt.com'])).error,'invalid_client_metadata');
 assert.equal((await register(R({kind:'CIMD',clientId:'https://evil.example/meta.json'}),['evil.example'])).error,'invalid_client_metadata');
 // 0769: dynamic clients that never got a connection are removed after 24 hours, on the next registration.
 const stale=(await q("INSERT INTO hon.assistant_oauth_clients(client_id,registration_kind,client_name,redirect_uris,created_at) VALUES('hon_stale_'||$1,'DCR','Stale',ARRAY['https://claude.ai/cb'],clock_timestamp()-interval '25 hours') RETURNING id",[tag]))[0].id;
 const fresh=(await q("INSERT INTO hon.assistant_oauth_clients(client_id,registration_kind,client_name,redirect_uris,created_at) VALUES('hon_fresh_'||$1,'DCR','Fresh',ARRAY['https://claude.ai/cb'],clock_timestamp()-interval '23 hours') RETURNING id",[tag]))[0].id;
 const dcr=await register(R({redirectUris:['https://claude.ai/api/mcp/auth_callback','http://localhost:6274/cb']}));
 assert.equal(dcr.ok,true);assert.match(dcr.clientId,/^hon_[0-9a-f]{36}$/);
 assert.deepEqual((await q('SELECT id FROM hon.assistant_oauth_clients WHERE id IN ($1,$2)',[stale,fresh])).map(r=>r.id),[fresh]);
 const cimd=await register(R({kind:'CIMD',clientId:'https://chatgpt.com/oauth/client.json',clientName:'ChatGPT',clientUri:'https://chatgpt.com',redirectUris:['https://chatgpt.com/connector_platform_oauth_redirect']}));
 assert.equal(cimd.clientId,'https://chatgpt.com/oauth/client.json');
 assert.equal((await register(R({kind:'CIMD',clientId:'https://chatgpt.com/oauth/client.json',clientName:'ChatGPT 2',clientUri:'https://chatgpt.com',redirectUris:['https://chatgpt.com/connector_platform_oauth_redirect']}))).clientName,'ChatGPT 2');
 pass('dynamic registration gives a new client id; return addresses must be https on an allowed host (exact) or http localhost; no fragments; a client metadata document address must be https on an allowed host and a newer one replaces the name; bad metadata refused; the database\'s own host list wins over the caller\'s (narrow only); unused dynamic clients go after 24 hours');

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
 // 0769 retry grace: the refresh just rotated (a lost answer) is refused without disconnecting.
 assert.equal((await refresh({refreshHash:ref,clientId:dcr.clientId,accessHash:hex(),newRefreshHash:hex()})).error,'invalid_grant');
 assert.equal((await q('SELECT status FROM hon.assistant_connections WHERE id=$1',[ap3.connectionId]))[0].status,'ACTIVE');
 await q("UPDATE hon.assistant_oauth_tokens SET revoked_at=revoked_at-interval '31 seconds' WHERE token_hash=$1",[ref]);
 assert.equal((await refresh({refreshHash:ref,clientId:dcr.clientId,accessHash:hex(),newRefreshHash:hex()})).error,'invalid_grant'); // older reuse of a rotated refresh: disconnects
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
 pass('consent: only a live owner of every ticked location allows; a 5-minute PKCE S256 code is single use (a wrong verifier or client burns it; reuse disconnects); tokens are bearer-only; refresh rotates and revokes the old pair; a refresh reused within 30 seconds is refused without disconnecting, later reuse disconnects; an expired access token or code is refused; task permission shows in the scope; the page shows sign-in connections with the client host; a waiting sign-in can only be disconnected, which voids its code; abandoned sign-ins never count toward the 50 connections');

 // ---------- 0769: staff assignee and the task email queue ----------
 for(const [f,ok] of [['assign_school_contact_task(text,jsonb,uuid)',true],['claim_contact_task_emails(integer,integer)',false],
   ['record_contact_task_email_result(uuid,uuid,text,text)',false],['contact_task_assignee_ok(uuid,uuid,uuid)',false],['contact_task_assignees_json(uuid,uuid)',false],
   ['contact_task_email_queue(uuid,uuid,text)',false],['contact_task_set_assignee(uuid,uuid,uuid,uuid,integer,uuid,uuid,text)',false],
   ['assistant_task_tool(text,uuid,uuid,uuid,text,uuid,text,jsonb)',false],['assistant_allowed_hosts()',false],['guard_contact_task_email()',false]])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,ok,f);
 assert.equal((await q("SELECT has_table_privilege($1,'hon.contact_task_emails','SELECT,INSERT,UPDATE,DELETE') ok",[CHAMPIONS_RUNTIME_ROLE]))[0].ok,false);
 assert.equal((await q("SELECT c.relforcerowsecurity f FROM pg_class c WHERE c.oid='hon.contact_task_emails'::regclass"))[0].f,true);
 const a69='-- Contact task assignee and task email exact verification (0769)',b69='-- End contact task assignee and task email exact verification.';
 const sec69=canonical.slice(canonical.indexOf(a69),canonical.indexOf(b69));assert(sec69.length>200,a69);await admin.query(sec69.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 const work=(who,school,personId)=>as(who,org,school,()=>call('SELECT hon.read_school_contact_work($1,$2,$3) r',[who.subject,school,personId]));
 const assign=(who,input,key=K())=>as(who,org,down,()=>call('SELECT hon.assign_school_contact_task($1,$2::jsonb,$3) r',[who.subject,JSON.stringify(input),key]));
 const task0=(await q('SELECT id,version FROM hon.contact_tasks WHERE person_id=$1',[ppl[0]]))[0];
 const w0=await work(g1,down,ppl[0]);
 assert.deepEqual([w0.tasks[0].assigneeId,w0.tasks[0].assigneeName],[null,null]);
 assert.deepEqual(w0.assignees.map(a=>a.assigneeId).sort(),[g1.principal,manager.principal].sort());
 assert.deepEqual((await work(manager,down,ppl[0])).assignees,[]); // a reader who cannot edit gets no picker
 const A0=(o={})=>({schoolId:down,personId:ppl[0],taskId:task0.id,expectedVersion:task0.version,assigneeId:manager.principal,...o});
 for(const bad of [{...A0(),extra:1},A0({assigneeId:'x'}),A0({expectedVersion:0}),A0({taskId:null})])await deny(assign(g1,bad),'22023');
 await deny(assign(manager,A0()),'42501',/PERSON_FORBIDDEN/);
 await deny(assign(g1,A0({expectedVersion:task0.version+1})),'40001');
 await deny(assign(g1,A0({assigneeId:outsider.principal})),'22023',/CONTACT_TASK_ASSIGNEE_INVALID/);
 await deny(assign(g1,A0({personId:ppl[1]})),'P0002');
 const akey=K(),a1=await assign(g1,A0(),akey);
 assert.deepEqual([a1.work.tasks[0].assigneeId,a1.work.tasks[0].assigneeName,a1.work.tasks[0].version],[manager.principal,'OAA staff',task0.version+1]);
 assert.deepEqual(await assign(g1,A0(),akey),a1); // replay
 await deny(assign(g1,A0({assigneeId:null}),akey),'23505'); // key reuse
 await deny(assign(g1,A0({expectedVersion:task0.version+1})),'22023',/PERSON_UNCHANGED/); // same assignee
 let mail=await q("SELECT id,status,assignee_principal_id a,assigned_by_principal_id b,assistant_label l FROM hon.contact_task_emails WHERE task_id=$1",[task0.id]);
 assert.deepEqual(mail.map(m=>[m.status,m.a,m.b,m.l]),[['QUEUED',manager.principal,g1.principal,null]]);
 assert.equal((await q("SELECT count(*)::int c FROM hon.audit_events WHERE entity_id=$1 AND action_code='people.task.assign' AND source='HUMAN_UI'",[task0.id]))[0].c,1);
 // The worker claims it: one plain-text email to the assignee's own sign-in address, built from the task as it is now.
 const claim=()=>q('SELECT * FROM hon.claim_contact_task_emails(10,60)');
 const record=(id,lease,outcome,msg=null)=>q('SELECT * FROM hon.record_contact_task_email_result($1,$2,$3,$4)',[id,lease,outcome,msg]);
 let got=await claim();
 assert.equal(got.length,1);
 assert.deepEqual([got[0].recipient_address,got[0].subject,got[0].task_title,got[0].contact_name,got[0].priority,got[0].assigned_by_name,got[0].assistant_label,got[0].attempt],
  [manager.email,'New task: Call about trial','Call about trial','Ana Rivera','HIGH',(await q('SELECT display_name d FROM hon.principals WHERE id=$1',[g1.principal]))[0].d,null,1]);
 assert.match(got[0].body,/Contact: Ana Rivera/);assert.match(got[0].body,/Due: No due time/);
 assert.deepEqual(await claim(),[]); // leased
 assert.deepEqual((await record(got[0].email_id,K(),'ACCEPTED','m-1'))[0],{status:'SENDING',accepted:false}); // not its lease
 assert.deepEqual((await record(got[0].email_id,got[0].lease_token,'RETRYABLE'))[0],{status:'QUEUED',accepted:true});
 await q("ALTER TABLE hon.contact_task_emails DISABLE TRIGGER guarded");
 await q("UPDATE hon.contact_task_emails SET next_attempt_at=now() WHERE id=$1",[got[0].email_id]);
 await q("ALTER TABLE hon.contact_task_emails ENABLE TRIGGER guarded");
 got=await claim();assert.equal(got[0].attempt,2);
 assert.deepEqual((await record(got[0].email_id,got[0].lease_token,'ACCEPTED','sg-123'))[0],{status:'SENT',accepted:true});
 await assert.rejects(q("UPDATE hon.contact_task_emails SET status='QUEUED' WHERE id=$1",[got[0].email_id]),/CONTACT_TASK_EMAIL_IMMUTABLE/);
 // Assigning to yourself sends nothing; clearing works; a closed task or a new assignee skips a waiting email.
 let v=a1.work.tasks[0].version;
 const a2=await assign(g1,A0({expectedVersion:v,assigneeId:g1.principal}));v=a2.work.tasks[0].version;
 assert.equal((await q("SELECT count(*)::int c FROM hon.contact_task_emails WHERE task_id=$1",[task0.id]))[0].c,1);
 const a3=await assign(g1,A0({expectedVersion:v,assigneeId:null}));v=a3.work.tasks[0].version;
 assert.equal(a3.work.tasks[0].assigneeId,null);
 const a4=await assign(g1,A0({expectedVersion:v}));v=a4.work.tasks[0].version;
 const a5=await assign(g1,A0({expectedVersion:v,assigneeId:g1.principal}));v=a5.work.tasks[0].version;
 got=await claim();assert.deepEqual(got,[]);
 mail=await q("SELECT status,skip_reason FROM hon.contact_task_emails WHERE task_id=$1 ORDER BY created_at",[task0.id]);
 assert.deepEqual(mail.map(m=>[m.status,m.skip_reason]),[['SENT',null],['SKIPPED','REASSIGNED']]);
 const a6=await assign(g1,A0({expectedVersion:v,assigneeId:manager.principal}));v=a6.work.tasks[0].version;
 await as(g1,org,down,()=>call('SELECT hon.change_school_contact_task($1,$2::jsonb,$3) r',[g1.subject,JSON.stringify({schoolId:down,personId:ppl[0],action:'DONE',taskId:task0.id,expectedVersion:v,title:null,dueAt:null,priority:null}),K()]));
 await deny(assign(g1,A0({expectedVersion:v+1,assigneeId:null})),'22023',/PERSON_UNCHANGED/); // closed tasks keep their assignee
 assert.deepEqual(await claim(),[]);
 assert.equal((await q("SELECT skip_reason r FROM hon.contact_task_emails WHERE task_id=$1 ORDER BY created_at DESC LIMIT 1",[task0.id]))[0].r,'NOT_OPEN');
 // Late (over 24 hours) and lost leases.
 const t2=(await q("INSERT INTO hon.contact_tasks(organization_id,school_id,person_id,title,priority,status,created_by_principal_id,version,assigned_to_principal_id,assigned_by_principal_id,assigned_at) VALUES($1,$2,$3,'Old one','LOW','OPEN',$4,1,$5,$4,now()) RETURNING id",[org,down,ppl[2],g1.principal,manager.principal]))[0].id;
 await q("INSERT INTO hon.contact_task_emails(organization_id,school_id,task_id,assignee_principal_id,assigned_by_principal_id,status,created_at) VALUES($1,$2,$3,$4,$5,'QUEUED',now()-interval '25 hours'),($1,$2,$3,$4,$5,'QUEUED',now())",[org,down,t2,manager.principal,g1.principal]);
 got=await claim();assert.equal(got.length,1);
 assert.equal((await q("SELECT count(*)::int c FROM hon.contact_task_emails WHERE task_id=$1 AND skip_reason='LATE'",[t2]))[0].c,1);
 await q("ALTER TABLE hon.contact_task_emails DISABLE TRIGGER guarded");
 await q("UPDATE hon.contact_task_emails SET lease_expires_at=now()-interval '1 second' WHERE id=$1",[got[0].email_id]);
 await q("ALTER TABLE hon.contact_task_emails ENABLE TRIGGER guarded");
 assert.deepEqual(await claim(),[]);
 assert.equal((await q("SELECT status FROM hon.contact_task_emails WHERE id=$1",[got[0].email_id]))[0].status,'UNKNOWN'); // never resent
 assert.deepEqual((await record(got[0].email_id,got[0].lease_token,'ACCEPTED','late'))[0],{status:'UNKNOWN',accepted:false});
 await assert.rejects(q("SELECT * FROM hon.record_contact_task_email_result($1,$2,'ACCEPTED',NULL)",[got[0].email_id,K()]),/INVALID_SAAS_INPUT/);
 pass('0769 staff assignee (the canonical 011 section passes): only an editor assigns an open task to a staff member of that school who can read people (outsiders, readers, wrong version, wrong person, same assignee refused); replay and key reuse; audited; the card shows the assignee and editors get the picker; a new assignee other than the actor queues one email; the worker builds it from the task as it is now, leases it, retries, settles SENT, and skips reassigned, closed and late ones; a lost lease is UNKNOWN and never resent; settled rows never change');

 // ---------- 0769: assistant task tools ----------
 const tsec=hex();await link(g1,org,down,{label:'Grok tasks',schoolIds:[down],allowTasks:true},tsec);
 const T=(name,args)=>tool('SECRET_LINK',tsec,name,args);
 const staff=await T('list_staff');
 assert.deepEqual(staff.result.staff.map(x=>x.staffId).sort(),[g1.principal,manager.principal].sort());
 const req=K(),D=(o={})=>({personId:ppl[1],title:'Call Ben about the belt test',dueAt:'2026-12-31T17:00:00.000Z',priority:'HIGH',assigneeId:manager.principal,requestId:req,...o});
 for(const bad of [D({title:'<b>hi</b>'}),D({title:''}),D({title:'x'.repeat(121)}),D({dueAt:'2026-12-31'}),D({priority:'URGENT'}),D({assigneeId:'nope'}),D({personId:null}),D({requestId:'x'})])
  assert.equal((await T('create_task',bad)).error,'ARGUMENTS_INVALID',JSON.stringify(bad));
 assert.equal((await T('create_task',{...D(),notes:'x'})).error,'ARGUMENTS_INVALID');
 assert.equal((await T('create_task',D({assigneeId:outsider.principal,requestId:K()}))).error,'ASSIGNEE_INVALID');
 assert.equal((await T('create_task',D({personId:(await q('SELECT id FROM hon.people WHERE school_id=$1',[west]))[0].id,requestId:K()}))).error,'NOT_FOUND');
 const c1=await T('create_task',D());
 assert.equal(c1.ok,true);
 const tk=c1.result.task;
 assert.deepEqual([tk.title,tk.personId,tk.priority,tk.status,tk.version,tk.assigneeId,tk.assignee,tk.dueAt],['Call Ben about the belt test',ppl[1],'HIGH','OPEN',1,manager.principal,'OAA staff','2026-12-31T09:00']);
 const row=(await q('SELECT created_by_principal_id c FROM hon.contact_tasks WHERE id=$1',[tk.taskId]))[0];assert.equal(row.c,g1.principal);
 assert.deepEqual((await T('create_task',D())).result,{...c1.result,replayed:true});
 assert.equal((await T('create_task',D({title:'Something else'}))).error,'REQUEST_REUSED');
 assert.equal((await q('SELECT count(*)::int c FROM hon.contact_tasks WHERE person_id=$1',[ppl[1]]))[0].c,1);
 assert.deepEqual((await q('SELECT assistant_label l,status FROM hon.contact_task_emails WHERE task_id=$1',[tk.taskId])).map(r=>[r.l,r.status]),[['Grok tasks','QUEUED']]);
 const au=(await q("SELECT source,action_code,next_state FROM hon.audit_events WHERE entity_id=$1",[tk.taskId]))[0];
 assert.deepEqual([au.source,au.action_code,au.next_state.assistantConnectionId!=null],['INTEGRATION','people.task.add',true]);
 assert.equal((await T('update_task',{taskId:tk.taskId,expectedVersion:2,status:'DONE'})).error,'VERSION_CONFLICT');
 assert.equal((await T('update_task',{taskId:tk.taskId,expectedVersion:1})).error,'UNCHANGED');
 const u1=await T('update_task',{taskId:tk.taskId,expectedVersion:1,title:'Call Ben today',status:'DONE'});
 assert.deepEqual([u1.result.task.title,u1.result.task.status,u1.result.task.version],['Call Ben today','DONE',2]);
 assert.equal((await T('update_task',{taskId:tk.taskId,expectedVersion:2,title:'Nope'})).error,'UNCHANGED'); // closed: only reopen
 const u2=await T('update_task',{taskId:tk.taskId,expectedVersion:2,status:'OPEN'});
 assert.deepEqual([u2.result.task.status,u2.result.task.version],['OPEN',3]);
 assert.equal((await T('assign_task',{taskId:tk.taskId,expectedVersion:3})).error,'ARGUMENTS_INVALID');
 const as1=await T('assign_task',{taskId:tk.taskId,expectedVersion:3,assigneeId:null});
 assert.equal(as1.result.task.assigneeId,null);
 assert.equal((await T('assign_task',{taskId:tk.taskId,expectedVersion:4,assigneeId:null})).error,'UNCHANGED');
 assert.equal((await T('assign_task',{taskId:tk.taskId,expectedVersion:4,assigneeId:g1.principal})).ok,true); // the owner: no email to themselves
 assert.equal((await q('SELECT count(*)::int c FROM hon.contact_task_emails WHERE task_id=$1',[tk.taskId]))[0].c,1);
 const lt=(await T('list_tasks',{})).result.tasks.find(x=>x.taskId===tk.taskId);
 assert.deepEqual([lt.assigneeId,lt.version],[g1.principal,5]);
 assert.deepEqual((await q("SELECT action_code FROM hon.audit_events WHERE entity_id=$1 ORDER BY occurred_at,id",[tk.taskId])).map(r=>r.action_code),
  ['people.task.add','people.task.done','people.task.reopen','people.task.assign','people.task.assign']);
 // 0770: reassigning A -> B -> A -> B keeps one waiting email (to the current assignee); the earlier ones are SKIPPED REASSIGNED.
 assert.equal((await q("SELECT status,skip_reason FROM hon.contact_task_emails WHERE task_id=$1",[tk.taskId])).map(r=>r.status+':'+r.skip_reason).join(),'SKIPPED:REASSIGNED');
 for(const [v,who] of [[5,manager.principal],[6,g1.principal],[7,manager.principal]]) assert.equal((await T('assign_task',{taskId:tk.taskId,expectedVersion:v,assigneeId:who})).ok,true);
 const waiting=await q("SELECT assignee_principal_id a FROM hon.contact_task_emails WHERE task_id=$1 AND status='QUEUED'",[tk.taskId]);
 assert.deepEqual(waiting.map(r=>r.a),[manager.principal]);
 assert.equal((await q("SELECT count(*)::int c FROM hon.contact_task_emails WHERE task_id=$1 AND status='SKIPPED' AND skip_reason='REASSIGNED'",[tk.taskId]))[0].c,2);
 // A change that fails is rolled back but still counted and logged; nothing is half written.
 await q('ALTER FUNCTION hon.contact_task_email_queue(uuid,uuid,text) RENAME TO oaa_queue_away');
 let wf;
 try { wf=await T('create_task',D({requestId:K(),title:'Should not exist'})); }
 finally { await q('ALTER FUNCTION hon.oaa_queue_away(uuid,uuid,text) RENAME TO contact_task_email_queue'); }
 assert.equal(wf.error,'WRITE_FAILED');
 assert.equal((await q("SELECT count(*)::int c FROM hon.contact_tasks WHERE title='Should not exist'"))[0].c,0);
 const tlog=await q('SELECT a.tool,a.outcome,a.detail FROM hon.assistant_activity a JOIN hon.assistant_secret_links l ON l.connection_id=a.connection_id WHERE l.token_hash=$1 ORDER BY a.id',[tsec]);
 assert.deepEqual(tlog.slice(-1).map(r=>[r.tool,r.outcome,r.detail]),[['create_task','REFUSED','WRITE_FAILED']]);
 assert(tlog.every(r=>r.detail===null||/^[A-Z_]+$/.test(r.detail))); // never the title
 // Read-only again: changes stop at once.
 const tconn=(await q('SELECT c.id,c.version FROM hon.assistant_connections c JOIN hon.assistant_secret_links l ON l.connection_id=c.id WHERE l.token_hash=$1',[tsec]))[0];
 await manage(g1,org,down,{connectionId:tconn.id,action:'READ_ONLY',expectedVersion:tconn.version});
 assert.equal((await T('assign_task',{taskId:tk.taskId,expectedVersion:8,assigneeId:null})).error,'TASKS_NOT_ALLOWED');
 assert.equal((await T('list_staff')).error,'TASKS_NOT_ALLOWED'); // 0770: staff names only with task changes allowed
 pass('0769 assistant task tools: list_staff; create_task (plain-text 1-120 titles, UTC due time, priority, a staff assignee of that location, replay-safe requestId), update_task (versioned; closed tasks only reopen) and assign_task act as the connecting owner, audited INTEGRATION with the connection; a new assignee other than the owner gets the email with the assistant named; list_tasks shows the assignee; a failed change is rolled back, counted and logged; read-only connections cannot change tasks or list staff; 0770: reassigning keeps one waiting email, earlier ones SKIPPED REASSIGNED');
 // ---------- 0776: periodic purge, also for disconnected connections ----------
 {
  const fn='hon.purge_assistant_activity(integer)';
  const a76='-- Assistant activity purge exact verification (0776)',b76='-- End assistant activity purge exact verification.';
  const sec76=canonical.slice(canonical.indexOf(a76),canonical.indexOf(b76));assert(sec76.length>200,a76);await admin.query(sec76.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,fn]))[0].ok,false,'runtime cannot purge');
  assert.equal((await q("SELECT has_function_privilege('public',$1::regprocedure,'EXECUTE') ok",[fn]))[0].ok,false,'public cannot purge');
  if((await q("SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker'")).length)
   assert.equal((await q("SELECT has_function_privilege('hon_communication_worker',$1::regprocedure,'EXECUTE') ok",[fn]))[0].ok,true,'worker can purge');
  const [c]=await q("SELECT id,organization_id FROM hon.assistant_connections WHERE status='DISCONNECTED' ORDER BY created_at LIMIT 1");assert(c,'a disconnected connection');
  await q("DELETE FROM hon.assistant_activity WHERE at<clock_timestamp()-interval '90 days'");
  await q("DELETE FROM hon.assistant_call_windows WHERE window_start<clock_timestamp()-interval '2 days'");
  await q(`INSERT INTO hon.assistant_activity(connection_id,organization_id,tool,outcome,at) VALUES
   ($1,$2,'school_overview','ALLOWED',clock_timestamp()-interval '200 days'),($1,$2,'school_overview','ALLOWED',clock_timestamp()-interval '91 days'),
   ($1,$2,'school_overview','ALLOWED',clock_timestamp()-interval '89 days')`,[c.id,c.organization_id]);
  await q("INSERT INTO hon.assistant_call_windows(connection_id,window_kind,window_start,calls) VALUES($1,'DAY',date_trunc('day',clock_timestamp())-interval '5 days',3)",[c.id]);
  const old=async()=>Number((await q("SELECT count(*) n FROM hon.assistant_activity WHERE connection_id=$1 AND at<clock_timestamp()-interval '90 days'",[c.id]))[0].n);
  assert.deepEqual((await q('SELECT hon.purge_assistant_activity(1) r'))[0].r,{activity:1,windows:1});
  assert.equal(await old(),1,'one old row left after a limit of 1');
  assert.equal(Number((await q("SELECT count(*) n FROM hon.assistant_activity WHERE connection_id=$1 AND at<clock_timestamp()-interval '150 days'",[c.id]))[0].n),0,'oldest goes first');
  assert.deepEqual((await q('SELECT hon.purge_assistant_activity(50000) r'))[0].r,{activity:1,windows:0});
  assert.equal(await old(),0);
  assert.equal(Number((await q("SELECT count(*) n FROM hon.assistant_activity WHERE connection_id=$1 AND at>clock_timestamp()-interval '90 days' AND at<clock_timestamp()-interval '88 days'",[c.id]))[0].n),1,'89-day row kept');
  { const other=new pg.Client(targets.owner);await other.connect();
    try{await other.query("BEGIN");await other.query("SELECT pg_advisory_xact_lock(hashtext('hon.purge_assistant_activity'))");
      assert.deepEqual((await q('SELECT hon.purge_assistant_activity(10) r'))[0].r,{activity:0,windows:0,skipped:true},'a second caller skips, never waits');
      await other.query('ROLLBACK');}finally{await other.end();} }
  for(const bad of [0,50001])await assert.rejects(q('SELECT hon.purge_assistant_activity($1)',[bad]),/INVALID_LIMIT/);
  pass('0776 purge: the communication worker (not runtime or public) (the canonical 011 section passes) removes activity older than 90 days and call windows older than 2 days for every connection, disconnected ones included, oldest first, up to the limit; newer rows stay; a second caller at the same moment skips');
 }
}finally{
 await Promise.allSettled([admin.end(),rt.end()]);
}
console.log(`PASS OUTSIDE AI ASSISTANTS: ${groups} groups`);
