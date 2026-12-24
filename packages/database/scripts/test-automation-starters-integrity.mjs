/** Starter automations on by default (0823): schools made through the 0241 sign-up entry point are queued once; the start
 *  function (driven from this proof's owner connection exactly as the dedicated worker login calls it) turns on the no-show
 *  and new-lead starters in the owner's name only once the owner passes the engine's activator test; the engine then runs
 *  them. Synthetic sign-ups and contacts on the disposable Champions Club fixture; messages are only QUEUED. */
import assert from 'node:assert/strict';
import {randomUUID as K} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
const owner=new URL(process.env.DATABASE_URL??''),runtime=new URL(process.env.HON_RUNTIME_DATABASE_URL??'');
for(const [u,user]of [[owner,'hon_champions_owner'],[runtime,'hon_champions_runtime']]){
 assert.equal(u.protocol,'postgresql:');assert.equal(u.hostname,'localhost');assert.equal(u.port,'5432');assert.equal(u.pathname,'/hon_champions_validation');assert.equal(u.username,user);assert(u.password);assert.equal(u.search,'');assert.equal(u.hash,'');
}
for(const key of Object.keys(process.env))assert(!/^(?:PG[A-Z_]*|STRIPE.*|SQUARE.*|TWILIO.*|ZERNIO.*|SENDGRID.*|OPENAI.*|OPENROUTER.*|ANTHROPIC.*|SUPABASE.*|AWS.*|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER|AUTOMATION|COMMUNICATION).*)$/i.test(key));
const require=createRequire(new URL('../../../apps/api/package.json',import.meta.url));
const C=require('@hon/contracts');
const admin=new pg.Client({connectionString:owner.toString(),ssl:false}),restricted=new pg.Client({connectionString:runtime.toString(),ssl:false});
let checks=0;const ok=(c,m)=>{checks++;assert.ok(c,m);};
const q=async(sql,args=[])=>(await admin.query(sql,args)).rows;
const start=async(n=500)=>(await q('SELECT hon.start_school_starter_automations($1) d',[n]))[0].d;
const row=async w=>(await q('SELECT * FROM hon.automation_starter_schools WHERE school_id=$1',[w.school]))[0];
const flows=w=>q("SELECT w.*,v.definition,v.source,v.author_principal_id FROM hon.automation_workflows w JOIN hon.automation_workflow_versions v ON v.workflow_id=w.id AND v.version=1 WHERE w.school_id=$1 ORDER BY w.trigger_kind",[w.school]);
const raw=async(table,sql,args)=>{await q(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);try{return await q(sql,args);}finally{await q(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);}};
let terms;
async function register(label){
 const p={externalSubject:'oidc:automation-starters:'+label+':'+K(),email:label+'-'+K()+'@example.invalid'};
 const r=(await restricted.query('SELECT hon.register_hon_os_school($1,$2,$3::jsonb,$4) data',[p.externalSubject,p.email,{ownerName:'Synthetic '+label,schoolName:'Synthetic '+label+' Dojo',legalName:'Synthetic '+label+' LLC',timezone:'America/Chicago',termsVersionId:terms,confirmation:C.SIGNUP_CONFIRMATION},K()])).rows[0].data;
 const w={...p,org:r.organizationId,school:r.schoolId,label};
 w.principal=(await q('SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject=$1',[p.externalSubject]))[0].id;
 return w;}
const complete=w=>q("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'COMPLETE','ACTIVE',clock_timestamp()-interval '1 day') ON CONFLICT(organization_id) DO UPDATE SET tier='COMPLETE',status='ACTIVE',effective_from=excluded.effective_from,effective_until=NULL",[w.org]);
const j=JSON.stringify;

try{
 await Promise.all([admin.connect(),restricted.connect()]);
 assert.equal((await q("SELECT shobj_description(oid,'pg_database') m FROM pg_database WHERE datname=current_database()"))[0].m,'HON disposable Champions Club validation');
 // 1. Custody: a forced deny-all queue; nothing is runtime-callable; the batch is bounded.
 const t=(await q("SELECT relrowsecurity r,relforcerowsecurity f FROM pg_class WHERE oid='hon.automation_starter_schools'::regclass"))[0];ok(t.r&&t.f,'forced RLS');
 ok((await q("SELECT count(*)::int n FROM pg_policies WHERE schemaname='hon' AND tablename='automation_starter_schools'"))[0].n===0,'no policies');
 ok(!(await q("SELECT has_table_privilege($1,'hon.automation_starter_schools','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') x",[runtime.username]))[0].x,'runtime: no table privilege');
 for(const f of ['start_school_starter_automations(integer)','starter_automation(text)','queue_school_starter_automations()','guard_automation_starter_school()'])
  ok(!(await q("SELECT has_function_privilege($1,('hon.'||$2)::regprocedure,'EXECUTE') x",[runtime.username,f]))[0].x,'runtime cannot run '+f);
 await assert.rejects(restricted.query('SELECT hon.start_school_starter_automations(10)'),/permission denied/);checks++;
 for(const n of [0,501,null]){await assert.rejects(q('SELECT hon.start_school_starter_automations($1)',[n]),/VALIDATION_FAILED/);checks++;}

 await q("UPDATE hon.hon_os_signup_program SET status='TEST_MODE',recorded_at=clock_timestamp() WHERE program_id=1");
 terms=(await q('SELECT id FROM hon.hon_os_signup_terms_versions ORDER BY version DESC LIMIT 1'))[0].id;
 const a=await register('alpha'),b=await register('beta'),c=await register('gamma');
 // 2. A new school is queued once; with its trial not started (no active COMPLETE access) the owner may not turn on automations yet.
 const qa=await row(a);ok(qa&&qa.status==='PENDING'&&qa.organization_id===a.org&&qa.settled_at===null&&qa.checked_at===null,'a new school is queued');
 // A school still waiting goes to the back: two runs of one each check alpha, then beta, never alpha twice.
 // Schools other proofs left queued in this shared fixture count as checked just now, so alpha and beta lead.
 await q("UPDATE hon.automation_starter_schools SET checked_at=clock_timestamp() WHERE status='PENDING' AND school_id<>ALL($1::uuid[])",[[a.school,b.school,c.school]]);
 await start(1);const a1=await row(a);ok(a1.checked_at&&(await row(b)).checked_at===null,'the first run checks the oldest unchecked school');
 await start(1);ok(j((await row(a)).checked_at)===j(a1.checked_at)&&(await row(b)).checked_at,'the next run checks the next school, not alpha again');
 await start();
 ok((await row(a)).status==='PENDING'&&(await flows(a)).length===0,'nothing starts before the owner may turn automations on');
 // 3. Once the owner may, both starters go on in the owner's name, exactly the Automations page starters.
 await complete(a);
 const s1=await start();ok(s1.started>=1&&s1.workflows>=2,j(s1));
 const ra=await row(a);ok(ra.status==='STARTED'&&ra.started_by_principal_id===a.principal&&ra.started_workflows===2&&ra.settled_at,j(ra));
 const fa=await flows(a);
 ok(j(fa.map(x=>[x.trigger_kind,x.name,x.status,x.active_version,x.latest_version,x.revision])) === j([['LEAD_CREATED','New lead nurture','ACTIVE',1,1,1],['TRIAL_NO_SHOW','Trial no-show follow-up','ACTIVE',1,1,1]]),j(fa.map(x=>x.name)));
 ok(fa.every(x=>x.activated_by_principal_id===a.principal&&x.created_by_principal_id===a.principal&&x.author_principal_id===a.principal&&x.source==='HON_ASSIST'),'in the owner\'s name, recorded as HON_ASSIST');
 for(const x of fa){const d=C.validateAutomationDefinition(x.definition);ok(d.trigger.kind===x.trigger_kind,'definition passes the contract validator');}
 const nurture=C.validateAutomationDefinition(fa[0].definition),noShow=C.validateAutomationDefinition(fa[1].definition);
 ok(nurture.entry.reentry==='ONCE_EVER'&&j(nurture.exitWhen)===j(['TRIAL_BOOKED','ENROLLED','LEAD_CLOSED'])&&nurture.steps.filter(s=>s.type.startsWith('SEND_')).length===4,'nurture: once, 4 sends, stops on booked/enrolled/closed');
 ok(noShow.entry.reentry==='EVERY_TIME'&&noShow.steps[0].type==='WAIT'&&noShow.steps[0].minutes===120&&noShow.steps.at(-1).type==='CREATE_TASK','no-show: text after 2 hours, email, then a call task');
 ok((await q("SELECT count(*)::int n FROM hon.audit_events WHERE school_id=$1 AND action_code='automation.workflow.started_by_default' AND source='AUTOMATION' AND actor_principal_id=$2",[a.school,a.principal]))[0].n===2,'one audit row per starter');
 // 4. Never twice: a settled school is not picked again.
 await start();ok((await flows(a)).length===2,'no second set');
 // 5. A school that already made its own automation for a trigger keeps it; only the other starter is added.
 await complete(b);
 const own=K();
 await q("INSERT INTO hon.automation_workflows(id,organization_id,school_id,name,status,trigger_kind,latest_version,created_by_principal_id) VALUES($1,$2,$3,'Our own welcome','DRAFT','LEAD_CREATED',1,$4)",[own,b.org,b.school,b.principal]);
 await start();
 const fb=await flows(b);const rb=await row(b);
 ok(rb.status==='STARTED'&&rb.started_workflows===1&&j(fb.map(x=>x.trigger_kind))===j(['TRIAL_NO_SHOW']),`own LEAD_CREATED kept ${j(fb.map(x=>x.name))}`);
 // 6. A school whose owner never may within 30 days expires and is never started.
 await raw('automation_starter_schools',"UPDATE hon.automation_starter_schools SET created_at=created_at-interval '31 days' WHERE school_id=$1",[c.school]);
 await start();const rc=await row(c);ok(rc.status==='EXPIRED'&&rc.settled_at&&(await flows(c)).length===0,'expired after 30 days');
 await complete(c);await start();ok((await flows(c)).length===0,'an expired school never starts later');
 // 7. The queue is forward-only.
 await assert.rejects(q("UPDATE hon.automation_starter_schools SET status='PENDING',settled_at=NULL,started_by_principal_id=NULL,started_workflows=0 WHERE school_id=$1",[a.school]),/AUTOMATION_STARTER_IMMUTABLE/);checks++;
 await assert.rejects(q('TRUNCATE hon.automation_starter_schools'),/AUTOMATION_STARTER_IMMUTABLE/);checks++;
 // 8. The engine runs the starter: a new lead at alpha starts one nurture run whose first text is queued with merge fields filled.
 const pipeline=K(),stage=K(),person=K(),lead=K();
 await q("INSERT INTO hon.crm_pipelines(id,organization_id,school_id,name) VALUES($1,$2,$3,'Synthetic pipeline')",[pipeline,a.org,a.school]);
 await q("INSERT INTO hon.crm_pipeline_stages(id,organization_id,school_id,pipeline_id,name,position) VALUES($1,$2,$3,$4,'New',1)",[stage,a.org,a.school,pipeline]);
 await q("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,'Pat','Synthetic',$4,'+15555550123')",[person,a.org,a.school,'pat-'+K().slice(0,8)+'@example.invalid']);
 for(const ch of ['SMS','EMAIL'])await q("INSERT INTO hon.communication_consents(organization_id,school_id,person_id,channel,status,source,captured_at,updated_by_principal_id) VALUES($1,$2,$3,$4,'OPTED_IN','IMPORT',now(),'00000000-0000-4000-8000-000000000368')",[a.org,a.school,person,ch]);
 await q("INSERT INTO hon.crm_leads(id,organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,status,source_code) VALUES($1,$2,$3,$4,$5,$6,'OPEN','STARTER')",[lead,a.org,a.school,person,pipeline,stage]);
 await q("INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,payload) VALUES($1,$2,'crm.lead.created',1,'crm_lead',$3,1,$4,'{}'::jsonb)",[a.org,a.school,lead,K()]);
 await q('SELECT hon.consume_automation_events(100)');
 const runs=await q('SELECT r.* FROM hon.automation_runs r WHERE r.workflow_id=$1',[fa[0].id]);
 ok(runs.length===1&&runs[0].person_id===person,'one nurture run for the new lead');
 for(let i=0;i<3;i++)await q('SELECT hon.run_due_automation_steps(100)');
 const sent=(await q("SELECT m.* FROM hon.automation_run_steps s JOIN hon.communication_messages m ON m.id=s.message_id WHERE s.run_id=$1 ORDER BY s.created_at",[runs[0].id]))[0];
 ok(sent&&sent.channel==='SMS'&&sent.lifecycle==='QUEUED'&&sent.origin_kind==='AUTOMATION'&&sent.content==='Hi Pat, thanks for your interest in Synthetic alpha Dojo! When would you like to try a free class? Reply here and we will set it up.',`first text queued ${j(sent&&{c:sent.content,l:sent.lifecycle})}`);
 // 9. The 011 section passes on this database.
 const verify=await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const section=verify.split('-- Starter automations exact verification (0823)')[1]?.split('-- End starter automations exact verification.')[0];
 ok(section,'011 section present');
 await q(section.replace(/^[^\n]*\n/,'').replaceAll("'hon_runtime'",`'${runtime.username}'`));checks++;
 console.log(`PASS: starter automations on by default (0823): ${checks} checks.`);
}finally{await q("UPDATE hon.hon_os_signup_program SET status='CLOSED',recorded_at=clock_timestamp() WHERE program_id=1").catch(()=>{});await Promise.allSettled([admin.end(),restricted.end()]);}
