// Organization CRM belt chart (0749) integrity proof, TEST MODE, disposable Champions Club database only. Owner (David,
// 2026-12-05): a live group owner writes a program's belt chart once and sends it to locations, LOCKED by default.
// Through the restricted runtime role it proves: the two new runtime entry points, private helpers and private tables; bad content
// is refused; CREATE makes the program at each location, links one of the same name (LOCKED makes it match, keeping the belts it
// can match by name) and skips a program already sent by another item; School CRM (0622 commands and direct runtime writes)
// cannot change a LOCKED program or its belts while requirements stay editable; a group update renames, moves, adds and removes
// belts while each kept belt keeps its row (so its students); a removed belt that something depends on skips the location as
// RANK_IN_USE with nothing changed; STARTING_POINT keeps the location's belts, marks local changes and offers Take update; STOP
// detaches; a location added later gets the chart; a replay writes nothing; the canonical 011 section passes.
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
let groups=0;const pass=n=>console.log(`PASS ORGANIZATION CRM RANK CHART ${++groups}: ${n}`);

const tag=K().slice(0,8);
const hq={subject:`ocrmr-hq-${tag}`,user:K(),principal:K()};
const person=n=>({subject:`oidc:ocrmr:${n}:${K()}`,email:`ocrmr-${n}-${tag}@example.invalid`});
const g1=person('group'),solo=person('solo');
let n=0;
const provision=async()=>(await q("SELECT organization_id \"organizationId\",school_id \"schoolId\" FROM hon.provision_school_from_hq($1,'OCRMR synthetic','OCRMR synthetic','OCRMR main',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,`ocrmr-${tag}-${++n}`,K(),K()]))[0];
const add=(org,slug)=>call('SELECT hon.add_school_location_from_hq_human($1,$2,$3,$4::jsonb,$5,$6,$7) r',[hq.subject,hq.principal,org,JSON.stringify({schoolName:'OCRMR '+slug,schoolSlug:`ocrmr-${tag}-${slug}`,timezone:'America/Los_Angeles'}),K(),K(),K()]);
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
const manage=(who,org,school,input,key=K())=>as(who,org,school,()=>call('SELECT hon.manage_organization_crm_item($1,$2::jsonb,$3,$4,$5) r',[who.subject,JSON.stringify(input),key,K(),K()]));
const read=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_organization_crm($1) r',[who.subject]));
const schoolCharts=(who,org,school)=>as(who,org,school,()=>call('SELECT hon.read_school_organization_rank_charts($1) r',[who.subject]));
const take=(who,org,school,curriculum)=>as(who,org,school,()=>call('SELECT hon.take_organization_rank_chart_update($1,$2,$3,$4) r',[who.subject,curriculum,K(),K()]));
// School CRM's own 0622 rank setup commands.
const rank=(who,org,school,op,curriculum,target,input)=>as(who,org,school,req=>call('SELECT hon.mutate_rank_setup($1,$2,$3,$4,$5::jsonb,$6,$7,$8) r',[who.subject,op,curriculum,target,JSON.stringify(input),K(),req,K()]));
const program=async(school,name)=>(await q("SELECT id,name,version FROM hon.curricula WHERE school_id=$1 AND lower(name)=lower($2)",[school,name]))[0];
const belts=async curriculum=>(await q(`SELECT id,name,display_color color,progression_order o,version,(hon.organization_crm_rank_rule(promotion_requirement))[1] classes,
  (hon.organization_crm_rank_rule(promotion_requirement))[2] days FROM hon.curriculum_ranks WHERE curriculum_id=$1 ORDER BY progression_order`,[curriculum]));
const keys={white:K(),yellow:K(),green:K(),blue:K(),black:K()};
const belt=(k,name,color=null,classes=0,days=0)=>({key:keys[k],name,color,classes,days});
const chart=(name,ranks)=>({name,ranks});

await Promise.all([admin.connect(),rt.connect()]);
await verifyChampionsProofConnection(admin,CHAMPIONS_OWNER_ROLE);
await verifyChampionsProofConnection(rt,CHAMPIONS_RUNTIME_ROLE);
try{
 // ---------- posture ----------
 for(const f of ['read_school_organization_rank_charts(text)','take_organization_rank_chart_update(text,uuid,uuid,uuid)','manage_organization_crm_item(text,jsonb,uuid,uuid,uuid)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,true,f);
 for(const f of ['organization_crm_curriculum_manager(text)','organization_crm_rank_chart_content(jsonb)','organization_crm_rank_rule(jsonb)',
  'organization_crm_curriculum_chart(uuid)','organization_crm_chart_shape(jsonb)','organization_crm_sync_rank_chart(uuid,uuid,jsonb,boolean)',
  'organization_crm_deliver_rank_chart(uuid,uuid,uuid,uuid,uuid,boolean)','guard_organization_crm_curriculum()','guard_organization_crm_rank()',
  'organization_crm_checked_content(text,jsonb,uuid,uuid,text)','organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean)'])
  assert.equal((await q("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+f]))[0].ok,false,f);
 for(const t of ['organization_crm_rank_links','organization_crm_sync_marks'])
  assert.equal((await q("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') ok",[CHAMPIONS_RUNTIME_ROLE,'hon.'+t]))[0].ok,false,t);
 const canonical=readFileSync(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql',import.meta.url),'utf8');
 const section=canonical.slice(canonical.indexOf('-- Organization CRM exact verification (0746'),canonical.indexOf('-- End Organization CRM exact verification.'));
 assert(section.includes('guard_organization_crm_rank'));await admin.query(section.replaceAll('hon_runtime',CHAMPIONS_RUNTIME_ROLE));
 pass('two new runtime entry points, every belt chart helper and both new tables private; the canonical 011 section passes');

 // ---------- setup ----------
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'OCRMR synthetic HQ')",[hq.user,hq.subject,hq.user+'@example.invalid']);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name) VALUES($1,$2,'HUMAN_USER','OCRMR synthetic HQ')",[hq.principal,hq.user]);
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')",[hq.principal]);
 const A=await provision();
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[A.organizationId]);
 const org=A.organizationId,down=A.schoolId,west=(await add(org,'west')).schoolId,north=(await add(org,'north')).schoolId;
 const s1=await invite(north,solo);await accept(s1,solo);solo.principal=await principalOf(solo);
 const grp=await invite(down,g1,{scope:'GROUP'});await accept(grp,g1);g1.principal=await principalOf(g1);
 // West already has "kids karate" with White and a local Orange belt; Orange has a requirement, so it cannot be deleted.
 const wk=await rank(g1,org,west,'PROGRAM_SETUP',null,null,{name:'kids karate',ranks:[{name:'white',color:null,classes:0,days:0},{name:'Orange',color:'#ff8800',classes:5,days:0}]});
 const westProgram=(await program(west,'Kids Karate')).id;
 const [westWhite,westOrange]=(await belts(westProgram)).map(b=>b.id);
 await q("INSERT INTO hon.curriculum_requirements(organization_id,school_id,curriculum_rank_id,requirement_code,requirement_kind,definition) VALUES($1,$2,$3,'KATA-1','TECHNIQUE','{\"label\":\"Kata one\"}')",[org,west,westOrange]);
 assert(wk);

 // ---------- content ----------
 const base={operation:'CREATE',kind:'RANK_CHART',mode:'LOCKED',sendToNewLocations:true,schoolIds:'ALL'};
 const good=chart('Kids Karate',[belt('white','White','#ffffff'),belt('yellow','Yellow','#FFD700',20,30)]);
 for(const bad of [chart('',good.ranks),chart('Kids <b>',good.ranks),chart('Kids Karate',[]),{...good,extra:1},
   chart('Kids Karate',[belt('white','White'),belt('yellow','white')]),chart('Kids Karate',[belt('white','White'),{...belt('yellow','Yellow'),key:keys.white}]),
   chart('Kids Karate',[{...belt('white','White'),color:'red'}]),chart('Kids Karate',[{...belt('white','White'),classes:2001}]),
   chart('Kids Karate',[{...belt('white','White'),days:-1}]),chart('Kids Karate',[{...belt('white','White'),key:'nope'}]),
   chart('Kids Karate',[{...belt('white','White'),more:1}]),chart('Kids Karate',Array.from({length:61},(_,i)=>({...belt('white','B'+i),key:K()})))])
  await deny(manage(g1,org,down,{...base,content:bad}),'22023',/INPUT_INVALID/);
 await deny(manage(solo,org,north,{...base,content:good}),'42501');
 pass('bad charts (name, no belts, 61 belts, duplicate belt names or keys, color, classes, days, key, extra keys) and a non-group owner are refused');

 // ---------- CREATE ----------
 const lock=await manage(g1,org,down,{...base,content:good});
 const byS=Object.fromEntries(lock.locations.map(l=>[l.schoolId,l]));
 // West has a belt with a requirement the chart does not have.
 assert.deepEqual([byS[down].result,byS[north].result,byS[west].result,byS[west].reason],['CREATED','CREATED','SKIPPED','RANK_IN_USE']);
 assert.deepEqual((await belts(byS[down].curriculumId)).map(b=>[b.name,b.color,b.classes,b.days,b.o]),[['White','#FFFFFF',0,0,1],['Yellow','#FFD700',20,30,2]]);
 assert.equal((await program(west,'kids karate')).name,'kids karate','skipped location unchanged');
 assert.deepEqual((await belts(westProgram)).map(b=>b.id),[westWhite,westOrange]);
 await deny(manage(g1,org,down,{...base,content:chart('KIDS karate',good.ranks)}),'23505',/NAME_EXISTS/);
 // The group adds Orange to the chart, so West links and keeps Orange's row.
 const withOrange=chart('Kids Karate',[belt('white','White','#ffffff'),{...belt('green','Orange','#FF8800',5,0)},belt('yellow','Yellow','#FFD700',20,30)]);
 const u0=await manage(g1,org,down,{operation:'UPDATE',itemId:lock.item.itemId,expectedRevision:1,content:withOrange});
 assert.deepEqual(u0.locations.map(l=>l.result).sort(),['UPDATED','UPDATED']);
 const sent=await manage(g1,org,down,{operation:'SEND',itemId:lock.item.itemId,expectedRevision:2,schoolIds:[west]});
 assert.equal(sent.locations[0].result,'LINKED');
 const wb=await belts(westProgram);
 assert.deepEqual(wb.map(b=>[b.name,b.o]),[['White',1],['Orange',2],['Yellow',3]]);
 assert.deepEqual([wb[0].id,wb[1].id],[westWhite,westOrange],'linked belts keep their rows');
 assert.equal((await program(west,'Kids Karate')).name,'Kids Karate');
 pass('CREATE makes the program at each location; a location whose belt with a requirement is not in the chart is skipped unchanged (RANK_IN_USE); same name is refused; once the chart has that belt the location links and keeps its rows');

 // ---------- LOCKED at the location ----------
 const downProgram=byS[down].curriculumId,[dWhite,dOrange,dYellow]=(await belts(downProgram)).map(b=>b.id);
 await deny(rank(g1,org,down,'RANK_UPDATE',downProgram,dWhite,{name:'Snow',color:null,classes:0,days:0,expectedVersion:(await belts(downProgram))[0].version}),'42501',/ORGANIZATION_LOCKED/);
 await deny(rank(g1,org,down,'RANK_ADD',downProgram,null,{name:'Red',color:null,classes:0,days:0}),'42501',/ORGANIZATION_LOCKED/);
 await deny(rank(g1,org,down,'RANK_MOVE',downProgram,dYellow,{direction:'UP',expectedVersion:(await belts(downProgram))[2].version}),'42501',/ORGANIZATION_LOCKED/);
 await deny(rank(g1,org,down,'RANK_REMOVE',downProgram,dYellow,{expectedVersion:(await belts(downProgram))[2].version}),'42501',/ORGANIZATION_LOCKED/);
 await deny(rank(g1,org,down,'PROGRAM_RENAME',downProgram,null,{name:'Little Dragons',expectedVersion:(await program(down,'Kids Karate')).version}),'42501',/ORGANIZATION_LOCKED/);
 // A direct table write (production hon_runtime holds table INSERT/UPDATE on these tables; the owner stands in for it here) has no
 // sync mark, so the guard refuses it too.
 await deny(q("UPDATE hon.curriculum_ranks SET name='Hacked' WHERE id=$1",[dWhite]),'42501',/ORGANIZATION_LOCKED/);
 await deny(q("UPDATE hon.curricula SET lifecycle='ARCHIVED' WHERE id=$1",[downProgram]),'42501',/ORGANIZATION_LOCKED/);
 await deny(q("DELETE FROM hon.curriculum_ranks WHERE id=$1",[dYellow]),'42501',/ORGANIZATION_LOCKED/);
 // Requirements stay the location's.
 await q("INSERT INTO hon.curriculum_requirements(organization_id,school_id,curriculum_rank_id,requirement_code,requirement_kind) VALUES($1,$2,$3,'FORM-1','TECHNIQUE')",[org,down,dYellow]);
 // Group update: rename White to Snow, move Yellow before Orange, add Blue; every kept belt keeps its row.
 const v3=chart('Kids Karate',[belt('white','Snow','#ffffff'),belt('yellow','Yellow','#FFD700',25,30),{...belt('green','Orange','#FF8800',5,0)},belt('blue','Blue','#0000FF',40,60)]);
 const u1=await manage(g1,org,down,{operation:'UPDATE',itemId:lock.item.itemId,expectedRevision:3,content:v3});
 assert.deepEqual(u1.locations.map(l=>l.result).sort(),['UPDATED','UPDATED','UPDATED']);
 const db=await belts(downProgram);
 assert.deepEqual(db.map(b=>[b.name,b.o,b.classes]),[['Snow',1,0],['Yellow',2,25],['Orange',3,5],['Blue',4,40]]);
 assert.deepEqual(db.slice(0,3).map(b=>b.id),[dWhite,dYellow,dOrange],'renamed and moved belts keep their rows (and students)');
 assert.equal((await q("SELECT count(*)::int c FROM hon.curriculum_requirements WHERE curriculum_rank_id=$1",[dYellow]))[0].c,1);
 // Dropping Yellow (it has a requirement at Downtown) skips Downtown with nothing changed; North drops it.
 const v4=chart('Kids Karate',[belt('white','Snow','#ffffff'),{...belt('green','Orange','#FF8800',5,0)},belt('blue','Blue','#0000FF',40,60)]);
 const u2=await manage(g1,org,down,{operation:'UPDATE',itemId:lock.item.itemId,expectedRevision:4,content:v4});
 const r2=Object.fromEntries(u2.locations.map(l=>[l.schoolId,l]));
 assert.deepEqual([r2[down].reason,r2[north].result],['RANK_IN_USE','UPDATED']);
 assert.deepEqual((await belts(downProgram)).map(b=>b.name),['Snow','Yellow','Orange','Blue'],'skipped location unchanged');
 assert.deepEqual((await belts(byS[north].curriculumId)).map(b=>b.name),['Snow','Orange','Blue']);
 const st=(await read(g1,org,down)).items.find(i=>i.itemId===lock.item.itemId).deliveries.find(d=>d.schoolId===down);
 assert.deepEqual([st.state,st.deliveredVersion,st.curriculumId],['NEWER_VERSION_WAITING',3,downProgram]);
 const rd=(await schoolCharts(solo,org,north)).rankCharts;
 assert.deepEqual(rd.map(c=>[c.curriculumId,c.mode,c.localChanged,c.newerVersion,c.deliveredVersion]),[[byS[north].curriculumId,'LOCKED',false,false,4]]);
 await deny(take(solo,org,north,byS[north].curriculumId),'P0002');
 // A chained rename (Blue takes Snow's name and is listed first, Snow takes Orange's) and then a straight swap must not trip
 // UNIQUE (curriculum_id, name): North is UPDATED and every belt keeps its row.
 const nProgram=byS[north].curriculumId,[nSnow,nOrange,nBlue]=(await belts(nProgram)).map(b=>b.id);
 const v5=chart('Kids Karate',[belt('blue','Snow','#0000FF',40,60),belt('white','Orange','#ffffff'),{...belt('green','Purple','#FF8800',5,0)}]);
 const u5=await manage(g1,org,down,{operation:'UPDATE',itemId:lock.item.itemId,expectedRevision:5,content:v5});
 assert.equal(Object.fromEntries(u5.locations.map(l=>[l.schoolId,l.result]))[north],'UPDATED');
 let nk=await belts(nProgram);
 assert.deepEqual(nk.map(b=>[b.id,b.name,b.o]),[[nBlue,'Snow',1],[nSnow,'Orange',2],[nOrange,'Purple',3]]);
 const blueV=nk[0].version;
 const v6=chart('Kids Karate',[belt('blue','Snow','#0000FF',40,60),belt('white','Purple','#ffffff'),{...belt('green','Orange','#FF8800',5,0)}]);
 const u6=await manage(g1,org,down,{operation:'UPDATE',itemId:lock.item.itemId,expectedRevision:6,content:v6});
 assert.equal(Object.fromEntries(u6.locations.map(l=>[l.schoolId,l.result]))[north],'UPDATED');
 nk=await belts(nProgram);
 assert.deepEqual(nk.map(b=>[b.id,b.name,b.o]),[[nBlue,'Snow',1],[nSnow,'Purple',2],[nOrange,'Orange',3]]);
 assert.equal(nk[0].version,blueV,'an unchanged belt keeps its version through the parking');
 pass('School CRM (rank setup commands and direct writes) cannot change a LOCKED program or its belts; requirements stay editable; a group update renames, moves and adds belts keeping each row; chained renames and name swaps keep every row; a dropped belt in use skips that location unchanged');

 // ---------- STARTING_POINT, new location, stop ----------
 // North has its own "Adult BJJ" program with White and Blue.
 await rank(solo,org,north,'PROGRAM_SETUP',null,null,{name:'Adult BJJ',ranks:[{name:'White',color:null,classes:0,days:0},{name:'Blue',color:null,classes:0,days:0}]});
 const nb=(await program(north,'Adult BJJ')).id,nbBelts=(await belts(nb)).map(b=>b.id);
 const bjj=chart('Adult BJJ',[belt('white','White',null,0,0),belt('blue','Blue','#0000FF',100,365),belt('black','Purple','#800080',150,365)]);
 const spKey=K();
 const sp=await manage(g1,org,down,{...base,mode:'STARTING_POINT',content:bjj},spKey);
 const sByS=Object.fromEntries(sp.locations.map(l=>[l.schoolId,l]));
 assert.deepEqual([sByS[north].result,sByS[north].curriculumId,sByS[down].result],['LINKED',nb,'CREATED']);
 assert.deepEqual((await belts(nb)).map(b=>[b.id,b.name]),[[nbBelts[0],'White'],[nbBelts[1],'Blue']],'STARTING_POINT keeps the location belts');
 assert.equal((await schoolCharts(solo,org,north)).rankCharts.find(c=>c.curriculumId===nb).localChanged,true);
 const replay=await manage(g1,org,down,{...base,mode:'STARTING_POINT',content:bjj},spKey);
 assert.equal(replay.replayed,true);
 // A local change at Downtown marks it changed; a group update then waits; Take update applies it keeping belt rows.
 const dbjj=sByS[down].curriculumId,[dbWhite]=(await belts(dbjj)).map(b=>b.id);
 await rank(g1,org,down,'RANK_UPDATE',dbjj,dbWhite,{name:'White',color:'#EEEEEE',classes:0,days:0,expectedVersion:(await belts(dbjj))[0].version});
 const bjj2=chart('Adult BJJ',[belt('white','White',null,0,0),belt('blue','Blue','#0000FF',120,365),belt('black','Purple','#800080',150,365),belt('green','Brown','#8B4513',200,365)]);
 const u3=await manage(g1,org,down,{operation:'UPDATE',itemId:sp.item.itemId,expectedRevision:1,content:bjj2});
 assert.deepEqual(u3.locations.map(l=>l.result).sort(),['NEWER_VERSION_WAITING','NEWER_VERSION_WAITING','UPDATED']);
 const sd=(await schoolCharts(g1,org,down)).rankCharts.find(c=>c.curriculumId===dbjj);
 assert.deepEqual([sd.mode,sd.localChanged,sd.newerVersion],['STARTING_POINT',true,true]);
 const tk=await take(g1,org,down,dbjj);
 assert.equal(tk.result,'UPDATED');
 assert.deepEqual((await belts(dbjj)).map(b=>[b.name,b.color,b.classes]),[['White',null,0],['Blue','#0000FF',120],['Purple','#800080',150],['Brown','#8B4513',200]]);
 assert.equal((await belts(dbjj))[0].id,dbWhite);
 const tn=await take(solo,org,north,nb);
 assert.deepEqual((await belts(nb)).map(b=>b.name),['White','Blue','Purple','Brown']);
 assert.deepEqual((await belts(nb)).slice(0,2).map(b=>b.id),nbBelts,'Take update keeps the location belt rows');
 assert.equal(tn.result,'UPDATED');
 // A location added later gets both charts; STOP detaches and School CRM edits are free again.
 const east=(await add(org,'east')).schoolId;
 assert.deepEqual((await belts((await program(east,'Adult BJJ')).id)).map(b=>b.name),['White','Blue','Purple','Brown']);
 assert.deepEqual((await belts((await program(east,'Kids Karate')).id)).map(b=>b.name),['Snow','Purple','Orange']);
 const rev=(await read(g1,org,down)).items.find(i=>i.itemId===lock.item.itemId).revision;
 const stop=await manage(g1,org,down,{operation:'STOP',itemId:lock.item.itemId,expectedRevision:rev});
 assert(stop.item.deliveries.every(d=>d.state==='DETACHED'));
 await rank(g1,org,down,'PROGRAM_RENAME',downProgram,null,{name:'Little Dragons',expectedVersion:(await program(down,'Kids Karate')).version});
 assert.equal((await q("SELECT count(*)::int c FROM hon.organization_crm_sync_marks"))[0].c,0,'no sync mark outlives its transaction');
 pass('STARTING_POINT keeps location belts, marks local changes, waits as a newer version the location takes keeping belt rows; a new location gets every chart; STOP detaches; a replay writes nothing');
}finally{await Promise.allSettled([admin.end(),rt.end()]);}
console.log(`Organization CRM rank chart proof passed: ${groups} groups.`);
