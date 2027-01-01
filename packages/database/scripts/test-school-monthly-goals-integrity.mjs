// Monthly goals on the school dashboard (0767) integrity proof, TEST MODE, disposable Champions Club database only.
// Owner (David, 2026-12-08): revenue, appointments, renewals and upgrades goals on the school Home; Organization CRM sends goals.
import { CHAMPIONS_OWNER_ROLE, CHAMPIONS_RUNTIME_ROLE, championsProofTargets, verifyChampionsProofConnection } from './champions-proof-target.mjs';
import { membershipFixtureQuery } from './membership-activation-test-support.mjs';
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
let groups=0;const pass=n=>console.log(`PASS SCHOOL MONTHLY GOALS ${++groups}: ${n}`);
const raw=async(table,text,values)=>{await q(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);try{return await q(text,values);}finally{await q(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);}};

const tag=K().slice(0,8);
const hq={subject:`smg-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:smg:${n}:${K()}`,email:`smg-${n}-${tag}@example.invalid`});
const g1=person('group'),solo=person('solo'),outsider=person('outsider');
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'SMG synthetic','SMG synthetic','SMG main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`smg-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'SMG '+slug,schoolSlug:`smg-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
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
const read=(who,org,school,input={})=>as(who,org,school,()=>call('SELECT hon.read_school_monthly_goals($1,$2::jsonb) r',[who.subject,JSON.stringify(input)]));
const save=(who,org,school,input,key=K())=>as(who,org,school,req=>call('SELECT hon.save_school_monthly_goal($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,req,K()]));
const item=(who,org,school,input,key=K())=>as(who,org,school,()=>call('SELECT hon.manage_organization_crm_item($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,K(),K()]));
const byId=r=>Object.fromEntries(r.locations.map(l=>[l.schoolId,l]));
const goal=(r,metric)=>r.goals.find(g=>g.metric===metric);
const rows=async school=>Object.fromEntries((await q('SELECT metric,target,currency,version,organization_item_id FROM hon.school_monthly_goals WHERE school_id=$1 ORDER BY metric',[school])).map(r=>[r.metric,r]));

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const f of ['read_school_monthly_goals(text,jsonb)','save_school_monthly_goal(text,jsonb,uuid,uuid,uuid)','manage_organization_crm_item(text,jsonb,uuid,uuid,uuid)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 for(const f of ['guard_school_monthly_goal_requests()','school_goal_permission(uuid,uuid,uuid)','school_goal_monthly_value(integer,text,integer)','school_goal_owner(uuid,uuid)',
  'organization_crm_monthly_goals_content(jsonb)','organization_crm_deliver_monthly_goals(uuid,uuid,uuid,uuid,uuid,boolean)','organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean)',
  'organization_crm_checked_content(text,jsonb,uuid,uuid,text)','organization_crm_item_json(uuid)','school_renewals_due(uuid,uuid,timestamptz,timestamptz,timestamptz)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,false,f);
 for(const t of ['school_monthly_goals','school_monthly_goal_requests','organization_crm_deliveries'])
  assert.equal((await q("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+t]))[0].ok,false,t);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 for(const [a,b] of [['-- School monthly goals exact verification (0767)','-- End school monthly goals exact verification.'],
   ['-- Organization CRM exact verification (0746','-- End Organization CRM exact verification.']]){
  const section=canonical.slice(canonical.indexOf(a),canonical.indexOf(b));assert(section.length>200,a);await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));}
 pass('two new runtime entry points (read the month, save one goal); delivery, ownership, permission and value helpers private; no table privilege; the canonical 011 sections (0767 and the re-pinned Organization CRM engine) pass');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'SMG synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','SMG synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 const B=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[B.organizationId]);
 const ob=await invite(B.schoolId,outsider);await accept(ob,outsider);outsider.principal=await principalOf(outsider);
 // A reporter (reporting.view only) and a front desk (no reporting.view) at down.
 const staffer=async(label,perms)=>{
  const who=person(label),user=K();who.principal=K();
  await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'SMG staff')",[user,who.subject,who.email]);
  await q("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'SMG staff')",[who.principal,user]);
  const roleId=(await q("INSERT INTO hon.roles(organization_id,code,name,is_system_role) VALUES($1,$2,$2,false) RETURNING id",[org,`SMG_${label.toUpperCase()}_${tag}`]))[0].id;
  for(const p of perms)await q('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3)',[roleId,org,p]);
  await q("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 day')",[org,down,who.principal,roleId]);
  return who;};
 const reporter=await staffer('reporter',['reporting.view']),desk=await staffer('desk',['people.read','planning.revenue.manage']);
 // far is 13 months past the later of the school's month and the UTC month: Organization CRM goals check the UTC month, so on the 1st before 08:00 UTC the school month (Los Angeles) is one behind.
 const {cur,next,prev,far,day,days}=(await q(`SELECT to_char(m,'YYYY-MM') cur,to_char(m+interval '1 month','YYYY-MM') next,to_char(m-interval '2 months','YYYY-MM') prev,
   to_char(greatest(m,date_trunc('month',now() AT TIME ZONE 'UTC'))+interval '13 months','YYYY-MM') far,extract(day FROM now() AT TIME ZONE 'America/Los_Angeles')::int AS day,
   extract(day FROM m+interval '1 month'-interval '1 day')::int AS days FROM (SELECT date_trunc('month',now() AT TIME ZONE 'America/Los_Angeles') m) x`))[0];
 pass('a group of three locations (group owner, a per-location owner at north), a reporter and a front desk at down, and another organization');

 // ---------- school goals ----------
 const R=(o={})=>({month:cur,metric:'REVENUE',target:2300000,currency:'USD',expectedVersion:null,...o});
 for(const bad of [R({currency:null}),R({metric:'APPOINTMENTS',target:5}),R({target:0}),R({target:1.5}),R({metric:'RENEWALS',target:100001,currency:null}),
   R({month:far}),R({month:prev}),R({month:'2026-13'}),R({metric:'LEADS'}),{...R(),extra:1},{month:cur,metric:'REVENUE',target:5,currency:'USD'},R({currency:'usd'}),R({expectedVersion:0})])
  await deny(save(g1,org,down,bad),'22023');
 await deny(save(reporter,org,down,R()),'42501');
 await deny(save(desk,org,down,R()),'42501'); // planning.revenue.manage alone is not enough without reporting.view
 await deny(read(desk,org,down),'42501');
 const key=K();
 const first=await save(g1,org,down,R(),key);
 assert.deepEqual([first.action,first.goal,first.replayed],['CREATED',{target:2300000,currency:'USD',version:1},false]);
 assert.equal((await save(g1,org,down,R(),key)).replayed,true);
 await deny(save(g1,org,down,R({target:2400000}),key),'23505');
 await deny(save(g1,org,down,R({target:2400000})),'40001'); // a new-goal save over an existing goal
 await deny(save(g1,org,down,R({target:2400000,expectedVersion:2})),'40001');
 await deny(save(g1,org,down,R({expectedVersion:1})),'22023'); // no change
 assert.equal((await save(g1,org,down,R({target:2400000,expectedVersion:1}))).goal.version,2);
 for(const [metric,target] of [['APPOINTMENTS',40],['RENEWALS',3],['UPGRADES',2]])
  assert.equal((await save(g1,org,down,{month:cur,metric,target,currency:null,expectedVersion:null})).action,'CREATED');
 assert.equal((await save(g1,org,down,{month:cur,metric:'UPGRADES',target:null,currency:null,expectedVersion:1})).action,'REMOVED');
 await deny(save(g1,org,down,{month:cur,metric:'UPGRADES',target:null,currency:null,expectedVersion:null}),'22023');
 assert.equal((await save(g1,org,down,{month:next,metric:'UPGRADES',target:4,currency:null,expectedVersion:null})).action,'CREATED');
 const audits=(await q("SELECT count(*)::int c FROM hon.audit_events WHERE school_id=$1 AND action_code='school.monthly_goal.save'",[down]))[0].c;
 assert.equal(audits,7);
 pass('an owner sets, changes and removes each goal type for this or a coming month (revenue in cents with its currency, counts up to 100000); exact replay, key reuse, stale or missing versions, no change and bad input refused; a reporter or a person without reporting.view cannot save; every write audited');

 // ---------- done counts and pace ----------
 const P=async given=>(await q("INSERT INTO hon.people(organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,'Goals') RETURNING id",[org,down,given]))[0].id;
 const acct=(await q("INSERT INTO hon.billing_accounts(organization_id,school_id,responsible_person_id) VALUES($1,$2,$3) RETURNING id",[org,down,await P('Payer')]))[0].id;
 for(const amount of [500000,201890]){
  const inv=(await raw('invoices',"INSERT INTO hon.invoices(organization_id,school_id,billing_account_id,status,currency,subtotal_minor,total_minor) VALUES($1,$2,$3,'ISSUED','USD',$4,$4) RETURNING id",[org,down,acct,amount]))[0].id;
  await raw('invoice_payment_records',"INSERT INTO hon.invoice_payment_records(organization_id,school_id,invoice_id,amount_minor,currency,received_on,method,actor_principal_id) VALUES($1,$2,$3,$4,'USD',(now() AT TIME ZONE 'America/Los_Angeles')::date,'CASH',$5)",[org,down,inv,amount,g1.principal]);
 }
 const pipe=(await q("INSERT INTO hon.crm_pipelines(organization_id,school_id,name) VALUES($1,$2,'Leads') RETURNING id",[org,down]))[0].id;
 const stage=(await q("INSERT INTO hon.crm_pipeline_stages(organization_id,school_id,pipeline_id,name,position) VALUES($1,$2,$3,'New',1) RETURNING id",[org,down,pipe]))[0].id;
 for(const status of ['SCHEDULED','SCHEDULED','COMPLETED','CANCELLED']){
  const lead=(await raw('crm_leads',"INSERT INTO hon.crm_leads(organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,status) VALUES($1,$2,$3,$4,$5,'OPEN') RETURNING id",[org,down,await P('Lead'),pipe,stage]))[0].id;
  await raw('crm_appointments',"INSERT INTO hon.crm_appointments(organization_id,school_id,crm_lead_id,appointment_type,status,starts_at,ends_at,created_by_principal_id,created_at) VALUES($1,$2,$3,'TRIAL',$4,now()+interval '1 day',now()+interval '25 hours',$5,now()-interval '1 second')",[org,down,lead,status,g1.principal]);
 }
 const program=(await q("INSERT INTO hon.programs(organization_id,school_id,name,status) VALUES($1,$2,'Karate SMG','SCHEDULED') RETURNING id",[org,down]))[0].id;
 const plan=async(code,price,freq='MONTHLY')=>{const id=(await raw('membership_plans',"INSERT INTO hon.membership_plans(organization_id,school_id,plan_code,current_version,created_by_principal_id) VALUES($1,$2,$3,1,$4) RETURNING id",[org,down,code,g1.principal]))[0].id;
  await raw('membership_plan_versions',"INSERT INTO hon.membership_plan_versions(plan_id,version,organization_id,school_id,display_name,program_id,availability,currency,price_minor,billing_frequency,term_kind,term_months,actor_principal_id) VALUES($1,1,$2,$3,$4,$5,'AVAILABLE','USD',$6,$7,'FIXED_MONTHS',12,$8)",[id,org,down,'Plan '+code,program,price,freq,g1.principal]);return id;};
 const member=async(who,planId,start,end)=>{const id=(await membershipFixtureQuery(admin,"INSERT INTO hon.memberships(organization_id,school_id,billing_account_id,participant_person_id,plan_code,state,term_started_at,term_ends_at) VALUES($1,$2,$3,$4,'SMG','ACTIVE',$5,$6) RETURNING id",[org,down,acct,who,start,end]))[0].id;
  await raw('membership_plan_selections','INSERT INTO hon.membership_plan_selections(membership_id,organization_id,school_id,plan_id,plan_version,actor_principal_id) VALUES($1,$2,$3,$4,1,$5)',[id,org,down,planId,g1.principal]);return id;};
 const basic=await plan('BASIC',10000),black=await plan('BLACK',15000),yearly=await plan('YEARLY',96000,'ANNUAL');
 const [ann,ben,cat]=[await P('Ann'),await P('Ben'),await P('Cat')];
 // Ann renews from Basic into the Black belt club (an upgrade); Ben renews into a yearly plan worth less a month (a renewal only);
 // Cat only starts Basic (neither).
 const ago=d=>`now()-interval '${d}'`;
 await member(ann,basic,(await q(`SELECT ${ago('11 months')} t`))[0].t,(await q(`SELECT now()+interval '5 days' t`))[0].t);
 await member(ann,black,(await q(`SELECT ${ago('1 second')} t`))[0].t,(await q(`SELECT now()+interval '1 year' t`))[0].t);
 await member(ben,basic,(await q(`SELECT ${ago('11 months')} t`))[0].t,(await q(`SELECT now()+interval '10 days' t`))[0].t);
 await member(ben,yearly,(await q(`SELECT ${ago('1 second')} t`))[0].t,(await q(`SELECT now()+interval '1 year' t`))[0].t);
 await member(cat,basic,(await q(`SELECT ${ago('1 second')} t`))[0].t,null);
 const r=await read(g1,org,down);
 assert.deepEqual([r.schemaVersion,r.month,r.currentMonth,r.dayOfMonth,r.daysInMonth,r.canEdit,r.organizationName],['SCHOOL_MONTHLY_GOALS_V1',cur,cur,day,days,true,'SMG synthetic']);
 assert.equal(r.daysLeft,days-day+1);assert.equal(r.weeksLeft,Math.ceil((days-day+1)/7));
 assert.deepEqual(r.done,{revenue:[{currency:'USD',collectedMinor:701890}],appointments:3,renewals:2,upgrades:1});
 const rev=goal(r,'REVENUE'),exp=Math.round(2400000*day/days);
 assert.deepEqual([rev.target,rev.done,rev.expectedByNow,rev.difference,rev.remaining,rev.perWeek,rev.source,rev.mode],
  [2400000,701890,exp,701890-exp,2400000-701890,Math.round((2400000-701890)/r.weeksLeft),'SCHOOL',null]);
 assert.equal(rev.status,701890>=exp?'ON_PACE':'BEHIND');
 const ap=goal(r,'APPOINTMENTS');assert.deepEqual([ap.done,ap.remaining,ap.perWeek],[3,37,Math.ceil(37/r.weeksLeft)]);
 assert.deepEqual(r.goals.map(g=>g.metric),['REVENUE','APPOINTMENTS','RENEWALS']);
 const later=await read(g1,org,down,{month:next});
 assert.deepEqual([later.goals.length,later.goals[0].status,later.goals[0].done,later.dayOfMonth,later.done.revenue],[1,'NOT_STARTED',0,0,[]]);
 const rr=await read(reporter,org,down);assert.equal(rr.canEdit,false);assert.equal(rr.goals.length,3);
 assert(!JSON.stringify(r).match(/Ann|Ben|Cat|Payer|Goals/),'no names leave the read');
 await deny(read(g1,org,down,{month:far}),'22023');await deny(read(g1,org,down,{month:cur,x:1}),'22023');
 const other=await read(outsider,B.organizationId,B.schoolId);assert.deepEqual([other.goals,other.done.appointments],[[],0]);
 pass('the read gives collected money per currency, appointments booked and not cancelled, renewals done this month and upgrades (a higher monthly value than the same student\'s earlier membership), and per goal: today\'s target (goal x day/days), difference, still needed, per remaining week and pace; a coming month is not started; reporters read without edit; no names; another organization sees only its own');

 // ---------- Organization CRM goals ----------
 const G=(o={})=>({name:'December goals',month:cur,currency:'USD',revenueMinor:3000000,appointments:45,renewals:null,upgrades:5,...o});
 const C=(mode,content,schools,o={})=>item(g1,org,down,{operation:'CREATE',kind:'MONTHLY_GOALS',mode,sendToNewLocations:false,schoolIds:schools,content,...o});
 for(const bad of [G({currency:null}),G({revenueMinor:null}),G({revenueMinor:null,currency:null,appointments:null,upgrades:null}),G({appointments:0}),G({upgrades:100001}),
   G({month:far}),G({name:''}),G({name:' x'}),G({name:'=SUM(A1)'}),{...G(),leads:3},G({currency:'usd'})])
  await deny(C('LOCKED',bad,[down]),'22023');
 await deny(item(solo,org,north,{operation:'CREATE',kind:'MONTHLY_GOALS',mode:'LOCKED',sendToNewLocations:false,schoolIds:[north],content:G()}),'42501');
 const locked=await C('LOCKED',G(),[down,west]);
 const lb=byId(locked);
 assert.deepEqual([lb[down].result,lb[west].result,lb[west].monthlyGoalSchoolId],['LINKED','CREATED',west]);
 assert.deepEqual(locked.item.deliveries.map(d=>d.monthlyGoalSchoolId).sort(),[down,west].sort());
 let dg=await rows(down);
 assert.deepEqual([dg.REVENUE.target,dg.REVENUE.version,dg.APPOINTMENTS.target,dg.UPGRADES.target,dg.RENEWALS.target,dg.RENEWALS.organization_item_id],
  ['3000000',3,'45','5','3',null],'LOCKED overwrites the types it has; the location\'s own renewals goal stays its own');
 const dr=await read(g1,org,down);
 assert.deepEqual([goal(dr,'REVENUE').source,goal(dr,'REVENUE').mode,goal(dr,'REVENUE').organizationTarget,goal(dr,'RENEWALS').source],['ORGANIZATION','LOCKED',3000000,'SCHOOL']);
 await deny(save(g1,org,down,R({target:100,expectedVersion:3})),'42501',/ORGANIZATION_LOCKED/);
 await deny(save(g1,org,down,{month:cur,metric:'UPGRADES',target:null,currency:null,expectedVersion:1}),'42501',/ORGANIZATION_LOCKED/);
 assert.equal((await save(g1,org,down,{month:cur,metric:'RENEWALS',target:4,currency:null,expectedVersion:1})).goal.target,4);
 await deny(C('STARTING_POINT',G({name:'DECEMBER GOALS'}),[north]),'23505');
 const lu=await item(g1,org,down,{operation:'UPDATE',itemId:locked.item.itemId,expectedRevision:locked.item.revision,content:G({appointments:50,upgrades:null})});
 assert.deepEqual([byId(lu)[west].result,byId(lu)[down].result],['UPDATED','UPDATED']);
 const wg=await rows(west);assert.deepEqual([wg.APPOINTMENTS.target,wg.APPOINTMENTS.version,wg.UPGRADES],['50',2,undefined],'a type the item dropped goes away');
 await deny(item(g1,org,down,{operation:'UPDATE',itemId:locked.item.itemId,expectedRevision:lu.item.revision,content:G({month:next})}),'22023');
 pass('a group owner sends a named month of goals LOCKED to chosen locations: each type becomes the location\'s goal for that month (an own goal of that type is taken over, other types stay the location\'s); the location cannot change or remove them; updates reach every location and a dropped type goes away; the month never changes; only a group owner; closed content; one active name');

 // Starting point at west (owned by the locked item -> skipped) and north.
 const sp=await C('STARTING_POINT',G({name:'Stretch goals',revenueMinor:2000000,appointments:30,upgrades:null}),[west,north]);
 assert.deepEqual([byId(sp)[west].result,byId(sp)[west].reason,byId(sp)[north].result],['SKIPPED','GOALS_BELONG_TO_ANOTHER_ITEM','CREATED']);
 const ng=await rows(north);
 assert.equal((await save(solo,org,north,R({target:2500000,expectedVersion:ng.REVENUE.version}))).goal.target,2500000,'a starting point can be changed');
 const nr=await read(solo,org,north);
 assert.deepEqual([goal(nr,'REVENUE').target,goal(nr,'REVENUE').organizationTarget,goal(nr,'REVENUE').mode],[2500000,2000000,'STARTING_POINT']);
 const spu=await item(g1,org,down,{operation:'UPDATE',itemId:sp.item.itemId,expectedRevision:sp.item.revision,content:G({name:'Stretch goals',revenueMinor:2200000,appointments:30,upgrades:null})});
 assert.equal(byId(spu)[north].result,'NEWER_VERSION_WAITING');
 assert.equal((await rows(north)).REVENUE.target,'2500000','the location\'s own number stays');
 pass('a STARTING_POINT month of goals a location already changed keeps the location\'s numbers (the organization\'s number is still shown) and a newer version waits; a location whose goals of that month belong to another active group item is skipped');

 // Stop frees; new locations; isolation.
 const now=(await q('SELECT revision FROM hon.organization_crm_items WHERE id=$1',[locked.item.itemId]))[0].revision;
 await item(g1,org,down,{operation:'STOP',itemId:locked.item.itemId,expectedRevision:now});
 dg=await rows(down);
 assert.equal((await save(g1,org,down,R({target:2600000,expectedVersion:dg.REVENUE.version}))).goal.target,2600000,'stopped: the goals are the location\'s own');
 assert.equal(goal(await read(g1,org,down),'REVENUE').source,'SCHOOL');
 const auto=await item(g1,org,down,{operation:'CREATE',kind:'MONTHLY_GOALS',mode:'LOCKED',sendToNewLocations:true,schoolIds:[],content:G({name:'Next month',month:next,revenueMinor:null,currency:null,appointments:20,upgrades:null})});
 assert.deepEqual(auto.locations,[]);
 const east=(await add(org,'east')).schoolId;
 const eg=await rows(east);assert.deepEqual([eg.APPOINTMENTS.target,eg.APPOINTMENTS.organization_item_id],['20',auto.item.itemId]);
 await deny(item(outsider,B.organizationId,B.schoolId,{operation:'SEND',itemId:auto.item.itemId,expectedRevision:auto.item.revision,schoolIds:[B.schoolId]}),'42501');
 const delivered=(await q("SELECT count(*)::int c FROM hon.audit_events WHERE organization_id=$1 AND action_code='organization.monthly_goals.deliver'",[org]))[0].c;
 assert(delivered>=6,'every delivery audited');
 pass('stopping a group item leaves each location its goals as its own; items marked for new locations reach a location added later; another organization cannot touch the group\'s items; deliveries audited');
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
console.log(`School monthly goals proof passed: ${groups} groups.`);
