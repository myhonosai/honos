// Organization CRM membership plans (0747) integrity proof, TEST MODE, disposable Champions Club database only. Owner (David,
// 2026-12-05): a live group owner keeps membership plans in the Organization CRM library and sends them to locations as LOCKED or
// STARTING_POINT. Through the restricted runtime role it proves: the two new runtime entry points and private helpers; a plan
// needs its program at the location (skipped otherwise); CREATE makes a 0175 plan with 0642 options at each location and links a
// same-code plan instead of duplicating it; a LOCKED plan cannot get a new version from School CRM; a group update publishes a
// NEW version everywhere while earlier versions stay exactly as they were; a location's own version of a STARTING_POINT plan
// keeps its terms and shows a newer version it can take; a location added later gets the program and then the plan; STOP
// detaches; bad content and an unknown program item are refused; the canonical 011 section passes.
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
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM PLANS ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`ocrmp-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:ocrmp:${n}:${K()}`,email:`ocrmp-${n}-${tag}@example.invalid`});
const g1=person('group'),solo=person('solo');
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'OCRMP synthetic','OCRMP synthetic','OCRMP main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`ocrmp-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'OCRMP '+slug,schoolSlug:`ocrmp-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
const invite=async(school,who,extra={})=>{const tokenHash=hex();const x=await call("SELECT hon.manage_school_owner_invitation($1,'INVITE',$2::jsonb,$3) r",[hq.subject,JSON.stringify({schoolId:school,email:who.email,tokenHash,ttlHours:24,...extra}),K()]);return {...x,tokenHash};};
const accept=(inv,who)=>call('SELECT hon.accept_school_owner_invitation($1,$2,$3::jsonb,$4) r',[who.subject,who.email,JSON.stringify({invitationId:inv.invitationId,tokenHash:inv.tokenHash,confirmation:'ACCEPT_SCHOOL_OWNER_INVITATION'}),K()]);
const principalOf=async who=>(await q('SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject=$1',[who.subject]))[0].id;

// Run work as a signed-in human at one school through the runtime role; work gets the request id. Commits unless it throws.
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
const manage=(who,org,school,input,key=K())=>as(who,org,school,()=>call('SELECT hon.manage_organization_crm_item($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,K(),K()]));
const read=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_organization_crm($1) r',[who.subject]));
const schoolPlans=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_school_organization_membership_plans($1) r',[who.subject]));
const take=(who,org,school,plan)=>as(who,org,school,()=>call('SELECT hon.take_organization_membership_plan_update($1,$2,$3,$4) r',[who.subject,plan,K(),K()]));
// School CRM's own 0642 revision of a plan (the path a location uses).
const localRevise=(who,org,school,plan,expectedVersion,terms)=>as(who,org,school,req=>call('SELECT hon.revise_school_membership_plan_with_options($1,$2,$3::jsonb,$4,$5,$6) r',
  [who.subject,plan,JSON.stringify({expectedVersion,confirmation:'I_CONFIRM_DIRECT_HUMAN_MEMBERSHIP_PLAN_CHANGE',...terms}),K(),req,K()]));
const localCreate=(who,org,school,terms)=>as(who,org,school,req=>call('SELECT hon.create_school_membership_plan_with_options($1,$2::jsonb,$3,$4,$5) r',
  [who.subject,JSON.stringify({confirmation:'I_CONFIRM_DIRECT_HUMAN_MEMBERSHIP_PLAN_CHANGE',...terms}),K(),req,K()]));
const plan=async(school,code)=>(await q(`SELECT h.id,h.current_version v,x.display_name name,x.price_minor price,x.billing_frequency freq,x.term_months months,x.program_id program,
  x.organization_item_version oiv,(SELECT count(*)::int FROM hon.membership_plan_payment_options o WHERE o.plan_id=h.id AND o.version=h.current_version) options
  FROM hon.membership_plans h JOIN hon.membership_plan_versions x ON x.plan_id=h.id AND x.version=h.current_version WHERE h.school_id=$1 AND h.plan_code=$2`,[school,code]))[0];
const option=(label,priceMinor,billingFrequency='MONTHLY',more={})=>({label,priceMinor,billingFrequency,checkoutEnabled:true,...more});
const planContent=(price,more={})=>({planCode:'KIDS-UNLIMITED',displayName:'Kids Unlimited',description:'Two classes a week',programItemId:null,availability:'AVAILABLE',
  currency:'USD',classesPerWeek:2,features:['Uniform included'],paymentOptions:[option('Monthly',price),option('Paid in full',price*10,'PAID_IN_FULL',{termMonths:12})],...more});
const localTerms=(name,price)=>({displayName:name,availability:'AVAILABLE',currency:'USD',paymentOptions:[option('Monthly',price)]});

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const f of ['read_school_organization_membership_plans(text)','take_organization_membership_plan_update(text,uuid,uuid,uuid)','manage_organization_crm_item(text,jsonb,uuid,uuid,uuid)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 for(const f of ['organization_crm_plan_manager(text)','organization_crm_plan_content(jsonb)','organization_crm_publish_plan_version(uuid,uuid,jsonb,uuid,uuid,integer,uuid,uuid)',
  'organization_crm_deliver_membership_plan(uuid,uuid,uuid,uuid,uuid,boolean)','organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean)','guard_organization_crm_membership_plan()'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,false,f);
 assert.equal((await q("SELECT has_table_privilege($1,'hon.membership_plan_versions','INSERT,UPDATE') ok",[CHAMPIONS_RUNTIME_ROLE]))[0].ok,false);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const section=canonical.slice(canonical.indexOf('-- Organization CRM exact verification (0746'),canonical.indexOf('-- End Organization CRM exact verification.'));
 assert(section.includes('guard_organization_crm_membership_plan'));await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('two new runtime entry points, every plan helper private, plan versions not writable by the runtime; the canonical 011 section passes');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRMP synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRMP synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 // West already sells its own plan with the same code.
 const westOwn=await localCreate(g1,org,west,{planCode:'KIDS-UNLIMITED',...localTerms('West kids',14900)});
 // West already has the program under another letter case; it is linked, not duplicated (0746 review follow-up).
 await q("INSERT INTO hon.programs(organization_id,school_id,name) VALUES($1,$2,'kids karate')",[org,west]);
 // A group program sent to Downtown and West only.
 const kids=await manage(g1,org,down,{operation:'CREATE',kind:'PROGRAM',mode:'STARTING_POINT',sendToNewLocations:true,
   content:{name:'Kids Karate',description:null,minimumAgeMonths:60,maximumAgeMonths:155},schoolIds:[down,west]});

 assert.deepEqual(kids.locations.map(l=>l.result).sort(),['CREATED','LINKED']);
 assert.equal((await q("SELECT count(*)::int n FROM hon.programs WHERE school_id=$1 AND lower(name)='kids karate'",[west]))[0].n,1);

 // ---------- input ----------
 const base={operation:'CREATE',kind:'MEMBERSHIP_PLAN',mode:'LOCKED',sendToNewLocations:true,schoolIds:'ALL'};
 for(const bad of [planContent(15900,{planCode:'bad code'}),planContent(15900,{paymentOptions:[]}),planContent(15900,{currency:'usd'}),
   planContent(15900,{extra:1}),planContent(15900,{paymentOptions:[option('Q',100,'QUARTERLY')]}),planContent(15900,{programItemId:'x'}),
   planContent(15900,{programItemId:K()})])
  await deny(manage(g1,org,down,{...base,content:bad}),'22023');
 await deny(manage(solo,org,north,{...base,content:planContent(15900)}),'42501');
 pass('bad plan content (code, options, currency, extra keys, quarterly first option, unknown program item) and a non-group owner are refused');

 // ---------- create + send ----------
 const lock=await manage(g1,org,down,{...base,content:planContent(15900,{programItemId:kids.item.itemId})});
 const res=Object.fromEntries(lock.locations.map(l=>[l.schoolId,[l.result,l.reason??null]]));
 assert.deepEqual(res,{[down]:['CREATED',null],[west]:['LINKED',null],[north]:['SKIPPED','PROGRAM_NOT_AT_LOCATION']});
 const dp=await plan(down,'KIDS-UNLIMITED'),wp=await plan(west,'KIDS-UNLIMITED');
 assert.deepEqual([dp.v,dp.name,dp.price,dp.freq,dp.options,dp.oiv],[1,'Kids Unlimited',15900,'MONTHLY',2,1]);
 assert.equal(dp.program,kids.locations.find(l=>l.schoolId===down).programId,'the plan names the location program');
 assert.deepEqual([wp.id,wp.v,wp.name,wp.price],[westOwn.plan.planId,2,'Kids Unlimited',15900],'LOCKED link publishes the group terms as the next version');
 assert.equal((await q("SELECT count(*)::int n FROM hon.membership_plans WHERE school_id=$1 AND plan_code='KIDS-UNLIMITED'",[west]))[0].n,1,'linked, not duplicated');
 assert.equal((await q("SELECT price_minor p FROM hon.membership_plan_versions WHERE plan_id=$1 AND version=1",[wp.id]))[0].p,14900,'earlier version kept');
 assert.equal(await plan(north,'KIDS-UNLIMITED'),undefined);
 pass('CREATE makes the plan with its payment options at each location that has its program, links a same-code plan (LOCKED publishes a new version, the old one is kept) and skips a location without the program');

 // ---------- LOCKED at the location ----------
 await deny(localRevise(g1,org,west,wp.id,2,localTerms('West change',9900)),'42501',/ORGANIZATION_LOCKED/);
 assert.equal((await plan(west,'KIDS-UNLIMITED')).v,2);
 const u1=await manage(g1,org,down,{operation:'UPDATE',itemId:lock.item.itemId,expectedRevision:1,content:planContent(16900,{programItemId:kids.item.itemId})});
 assert.deepEqual(u1.locations.map(l=>l.result).sort(),['UPDATED','UPDATED']);
 assert.deepEqual([(await plan(down,'KIDS-UNLIMITED')).v,(await plan(down,'KIDS-UNLIMITED')).price,(await plan(west,'KIDS-UNLIMITED')).v],[2,16900,3]);
 assert.equal((await q("SELECT price_minor p FROM hon.membership_plan_versions WHERE plan_id=$1 AND version=1",[dp.id]))[0].p,15900,'members on version 1 keep it');
 await deny(manage(g1,org,down,{operation:'UPDATE',itemId:lock.item.itemId,expectedRevision:2,content:planContent(16900,{programItemId:kids.item.itemId,planCode:'OTHER'})}),'22023');
 await deny(manage(g1,org,down,{operation:'UPDATE',itemId:lock.item.itemId,expectedRevision:2,content:planContent(16900,{programItemId:kids.item.itemId})}),'22023',/NO_CHANGE/);
 pass('School CRM cannot publish a version of a LOCKED plan; a group update is a new version at every location and earlier versions stay as they were; the plan code cannot change');

 // ---------- STARTING_POINT ----------
 await localCreate(g1,org,north,{planCode:'ADULT-BASIC',...localTerms('North adult',9900)});
 const adult=await manage(g1,org,down,{...base,mode:'STARTING_POINT',sendToNewLocations:false,content:planContent(12900,{planCode:'ADULT-BASIC',displayName:'Adult Basic'})});
 const ra=Object.fromEntries(adult.locations.map(l=>[l.schoolId,l.result]));
 assert.deepEqual(ra,{[down]:'CREATED',[west]:'CREATED',[north]:'LINKED'});
 const np=await plan(north,'ADULT-BASIC');
 assert.deepEqual([np.v,np.name],[1,'North adult'],'STARTING_POINT link keeps the location terms');
 const dAdult=await plan(down,'ADULT-BASIC');
 await localRevise(g1,org,down,dAdult.id,1,localTerms('Downtown adult',11900));
 const u2=await manage(g1,org,down,{operation:'UPDATE',itemId:adult.item.itemId,expectedRevision:1,content:planContent(13900,{planCode:'ADULT-BASIC',displayName:'Adult Basic'})});
 const r2=Object.fromEntries(u2.locations.map(l=>[l.schoolId,l.result]));
 assert.deepEqual(r2,{[down]:'NEWER_VERSION_WAITING',[west]:'UPDATED',[north]:'NEWER_VERSION_WAITING'});
 assert.equal((await plan(down,'ADULT-BASIC')).name,'Downtown adult');
 const atNorth=(await schoolPlans(solo,org,north)).plans.find(p=>p.planId===np.id);
 assert.deepEqual([atNorth.mode,atNorth.localChanged,atNorth.newerVersion,atNorth.latestVersion],['STARTING_POINT',true,true,2]);
 await deny(take(solo,org,north,K()),'P0002');
 assert.equal((await take(solo,org,north,np.id)).result,'UPDATED');
 assert.deepEqual([(await plan(north,'ADULT-BASIC')).v,(await plan(north,'ADULT-BASIC')).price,(await plan(north,'ADULT-BASIC')).name],[2,13900,'Adult Basic']);
 assert.equal((await q("SELECT display_name d FROM hon.membership_plan_versions WHERE plan_id=$1 AND version=1",[np.id]))[0].d,'North adult');
 const after=(await schoolPlans(solo,org,north)).plans.find(p=>p.planId===np.id);
 assert.deepEqual([after.localChanged,after.newerVersion],[false,false]);
 assert.equal((await as(solo,org,north,()=>call('SELECT hon.read_school_organization_programs($1) r',[solo.subject]))).programs.some(p=>p.programId===null),false);
 pass('a STARTING_POINT plan keeps the location terms and its own versions; the group update waits as a newer version the location takes as a new version');

 // ---------- new location, stop ----------
 const east=(await add(org,'east')).schoolId;
 const ep=await plan(east,'KIDS-UNLIMITED');
 assert.deepEqual([ep.price,ep.v],[16900,1]);
 assert.equal(ep.program,(await q("SELECT id FROM hon.programs WHERE school_id=$1 AND name='Kids Karate'",[east]))[0].id,'program delivered first');
 assert.equal(await plan(east,'ADULT-BASIC'),undefined,'not marked for new locations');
 const rev=(await read(g1,org,down)).items.find(i=>i.itemId===lock.item.itemId).revision;
 const stop=await manage(g1,org,down,{operation:'STOP',itemId:lock.item.itemId,expectedRevision:rev});
 assert(stop.item.deliveries.every(d=>d.state==='DETACHED'));
 await localRevise(g1,org,west,wp.id,3,localTerms('West own again',10900));
 assert.equal((await plan(west,'KIDS-UNLIMITED')).name,'West own again');
 pass('a location added later gets the program, then the plan that names it; STOP detaches and the location can change its plan again');
 console.log(`Organization CRM plans proof passed: ${groups} groups.`);
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
