const {test}=require('node:test');const assert=require('node:assert/strict');
const {ProgramManagementService,managedProgram}=require('../dist/programs/program-management.service.js');
const {ProgramUpdateGuard,ProgramArchiveGuard}=require('../dist/programs/program-human-ui.guard.js');
const {validateUpdateProgramInput,validateProgramVersionInput,verifyProgramList}=require('@hon/contracts');
const {ACTION_CATALOG}=require('@hon/config');
const org='11111111-1111-4111-8111-111111111111',school='22222222-2222-4222-8222-222222222222',pid='33333333-3333-4333-8333-333333333333',key='44444444-4444-4444-8444-444444444444';
const ctx={organizationId:org,schoolId:school,principalId:'55555555-5555-4555-8555-555555555555',principalType:'HUMAN_USER',requestId:key,correlationId:key,idempotencyKey:key,source:'HUMAN_UI'};
const row=(o={})=>({programId:pid,name:'Little Dragons',description:null,minimumAgeMonths:48,maximumAgeMonths:84,status:'DRAFT',version:3,...o});
function fakeDb(handler){const sql=[];const client={query:async(q,p)=>{sql.push({q,p});return handler(q,p,sql)}};return {sql,db:{withTenantTransaction:async(c,work)=>{assert.equal(c,ctx);return work(client);}}};}
function standard(prior,after){return (q)=>{
  if(/INSERT INTO hon.idempotency_records/.test(q))return {rowCount:1,rows:[{id:'x'}]};
  if(/SELECT .* FROM hon.programs .*FOR UPDATE/s.test(q))return {rows:prior?[prior]:[]};
  if(/^\s*UPDATE hon.programs/.test(q))return {rows:after?[after]:[]};
  return {rowCount:1,rows:[]};};}

test('contracts: update input is closed, trimmed, and checks ages; version input is closed',()=>{
  assert.deepEqual(validateUpdateProgramInput({expectedVersion:2,name:'  Adult Karate ',description:' ',minimumAgeMonths:null,maximumAgeMonths:null}),
    {expectedVersion:2,name:'Adult Karate',description:null,minimumAgeMonths:null,maximumAgeMonths:null});
  const ok={expectedVersion:1,name:'A',description:null,minimumAgeMonths:60,maximumAgeMonths:120};
  for(const bad of [{...ok,schoolId:org},{...ok,name:''},{...ok,name:'a'.repeat(141)},{...ok,name:'a\nb'},{...ok,minimumAgeMonths:121},{...ok,minimumAgeMonths:-1},
    {...ok,maximumAgeMonths:1.5},{...ok,expectedVersion:0},{...ok,description:'x'.repeat(2001)},(({name,...r})=>r)(ok)])assert.throws(()=>validateUpdateProgramInput(bad));
  assert.throws(()=>validateUpdateProgramInput({...ok,minimumAgeMonths:120,maximumAgeMonths:60}));
  assert.deepEqual(validateProgramVersionInput({expectedVersion:4}),{expectedVersion:4});
  assert.throws(()=>validateProgramVersionInput({expectedVersion:4,status:'ACTIVE'}));
  assert.throws(()=>verifyProgramList({programs:[managedProgram(row()),managedProgram(row())]}));
  assert.equal(verifyProgramList({programs:[managedProgram(row({status:'CANCELLED'}))]}).programs[0].status,'ARCHIVED');
});

test('program update/archive/restore are catalogued under program.manage',()=>{
  for(const code of ['program.update','program.archive','program.restore'])assert.equal(ACTION_CATALOG.find(a=>a.code===code)?.requiredPermission,'program.manage');
});

test('update writes the new details at the expected version, audits, emits an outbox event and completes the key',async()=>{
  const {sql,db}=fakeDb(standard(row(),row({name:'Tigers',version:4})));
  const r=await new ProgramManagementService(db).update(ctx,pid,{expectedVersion:3,name:'Tigers',description:null,minimumAgeMonths:48,maximumAgeMonths:84});
  assert.equal(r.replayed,false);assert.deepEqual(r.program,{programId:pid,name:'Tigers',description:null,minimumAgeMonths:48,maximumAgeMonths:84,status:'ACTIVE',version:4});
  const upd=sql.find(s=>/^\s*UPDATE hon.programs/.test(s.q));assert.match(upd.q,/version = \$8 AND status <> 'CANCELLED'/);assert.deepEqual(upd.p.slice(0,3),[org,school,pid]);
  assert(sql.some(s=>/audit_events/.test(s.q)&&s.p[4]==='program.update'));assert(sql.some(s=>/outbox_events/.test(s.q)&&s.p[3]==='program.updated'));
  assert(sql.some(s=>/SET status = 'COMPLETED'/.test(s.q)));
});

test('a stale version, a missing program, or the wrong state is refused before any write',async()=>{
  const input={expectedVersion:2,name:'X',description:null,minimumAgeMonths:null,maximumAgeMonths:null};
  for(const [prior,run,code,status] of [[row(),s=>s.update(ctx,pid,input),'VERSION_CONFLICT',409],[null,s=>s.archive(ctx,pid,{expectedVersion:3}),'PROGRAM_NOT_FOUND',404],
    [row({status:'CANCELLED'}),s=>s.archive(ctx,pid,{expectedVersion:3}),'VERSION_CONFLICT',409],[row(),s=>s.restore(ctx,pid,{expectedVersion:3}),'VERSION_CONFLICT',409],
    [row({status:'CANCELLED'}),s=>s.update(ctx,pid,{...input,expectedVersion:3}),'VERSION_CONFLICT',409]]){
    const {sql,db}=fakeDb(standard(prior,row()));
    await assert.rejects(run(new ProgramManagementService(db)),e=>e.getStatus()===status&&e.getResponse().code===code);
    assert(!sql.some(s=>/^\s*UPDATE hon.programs|audit_events|outbox_events/.test(s.q)));
  }
});

test('a duplicate name is PROGRAM_NAME_EXISTS; archive records the status it replaced and restore puts it back',async()=>{
  const dup=fakeDb((q,p,sql)=>{if(/^\s*UPDATE hon.programs/.test(q)){const e=new Error('dup');e.code='23505';throw e;}return standard(row(),null)(q);});
  await assert.rejects(new ProgramManagementService(dup.db).update(ctx,pid,{expectedVersion:3,name:'Dup',description:null,minimumAgeMonths:null,maximumAgeMonths:null}),e=>e.getResponse().code==='PROGRAM_NAME_EXISTS');
  const a=fakeDb(standard(row(),row({status:'CANCELLED',version:4})));const ar=await new ProgramManagementService(a.db).archive(ctx,pid,{expectedVersion:3});
  assert.equal(ar.program.status,'ARCHIVED');assert.match(a.sql.find(s=>/^\s*UPDATE hon.programs/.test(s.q)).q,/archived_from_status = status, status = 'CANCELLED'/);
  assert(a.sql.some(s=>/outbox_events/.test(s.q)&&s.p[3]==='program.archived'));
  const r=fakeDb(standard(row({status:'CANCELLED'}),row({version:4})));const rr=await new ProgramManagementService(r.db).restore(ctx,pid,{expectedVersion:3});
  assert.equal(rr.program.status,'ACTIVE');assert.match(r.sql.find(s=>/^\s*UPDATE hon.programs/.test(s.q)).q,/status = coalesce\(archived_from_status, 'DRAFT'\), archived_from_status = NULL/);
});

test('the same key replays the stored answer; a different body under the same key is refused',async()=>{
  const stored=managedProgram(row({version:4}));
  const replay=(fp)=>fakeDb(q=>/INSERT INTO hon.idempotency_records/.test(q)?{rowCount:0,rows:[]}:/FROM hon.idempotency_records/.test(q)?{rows:[{request_fingerprint:fp,status:'COMPLETED',response_body:stored}]}:{rows:[]});
  const first=fakeDb(standard(row(),row({version:4})));await new ProgramManagementService(first.db).archive(ctx,pid,{expectedVersion:3});
  const fp=first.sql[0].p[4];
  const again=replay(fp);const r=await new ProgramManagementService(again.db).archive(ctx,pid,{expectedVersion:3});
  assert.equal(r.replayed,true);assert.deepEqual(r.program,stored);assert(!again.sql.some(s=>/^\s*UPDATE hon.programs/.test(s.q)));
  await assert.rejects(new ProgramManagementService(replay('other').db).archive(ctx,pid,{expectedVersion:3}),e=>e.getResponse().code==='IDEMPOTENCY_KEY_REUSED');
});

test('list reads only this school, active first, and maps CANCELLED to ARCHIVED',async()=>{
  const {sql,db}=fakeDb(()=>({rows:[row(),row({programId:'66666666-6666-4666-8666-666666666666',status:'CANCELLED'})]}));
  const r=await new ProgramManagementService(db).list(ctx);
  assert.deepEqual(r.programs.map(p=>p.status),['ACTIVE','ARCHIVED']);assert.deepEqual(sql[0].p,[org,school]);assert.match(sql[0].q,/ORDER BY \(status = 'CANCELLED'\)/);
});

test('command guards require the fixed human command, a UUID key, no query, and a closed body',()=>{
  const prev=process.env.HON_PUBLIC_ORIGIN;process.env.HON_PUBLIC_ORIGIN='https://app.example.test';
  const http=(req)=>({switchToHttp:()=>({getRequest:()=>req,getResponse:()=>({setHeader(){}})})});
  const req=(o={})=>({method:'POST',query:{},originalUrl:'/x',body:{expectedVersion:1},headers:{origin:'https://app.example.test','x-hon-human-command':'program.archive','content-type':'application/json','idempotency-key':key,cookie:'s=1'},...o});
  try{
    assert.equal(new ProgramArchiveGuard().canActivate(http(req())),true);
    assert.throws(()=>new ProgramUpdateGuard().canActivate(http(req())),e=>e.getStatus()===403);
    assert.throws(()=>new ProgramArchiveGuard().canActivate(http(req({query:{schoolId:org},originalUrl:'/x?schoolId=1'}))),e=>e.getStatus()===400);
    assert.throws(()=>new ProgramArchiveGuard().canActivate(http(req({body:{expectedVersion:1,status:'ACTIVE'}}))),e=>e.getStatus()===400);
    const r=req();r.headers['idempotency-key']='nope';assert.throws(()=>new ProgramArchiveGuard().canActivate(http(r)),e=>e.getStatus()===409);
    const o=req();o.headers.origin='https://evil.example';assert.throws(()=>new ProgramArchiveGuard().canActivate(http(o)),e=>e.getStatus()===403);
  }finally{if(prev===undefined)delete process.env.HON_PUBLIC_ORIGIN;else process.env.HON_PUBLIC_ORIGIN=prev;}
});
