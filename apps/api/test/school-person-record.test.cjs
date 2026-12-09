const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {SchoolPersonRecordService}=require('../dist/people/school-person-record.service.js');
const {SchoolPersonRecordHumanGuard}=require('../dist/people/school-person-record.controller.js');
const c=require('@hon/contracts');
const ids={schoolId:randomUUID(),personId:randomUUID()};
const record={...ids,givenName:'Ana',familyName:'Rivera',email:'ana@example.invalid',phoneE164:'+15555550100',version:2,updatedAt:new Date().toISOString(),
 student:{birthDate:'2015-04-02',status:'ACTIVE',version:1},consents:{EMAIL:'OPTED_IN',SMS:'NOT_RECORDED'},canEdit:true};
const input={...ids,expectedVersion:1,givenName:'Ana',familyName:'Rivera',email:'ana@example.invalid',phoneE164:null};
test('closed person update body: no organization, principal, consent, birth date or family can be supplied; values normalized',()=>{
 assert.deepEqual(c.validatePersonRecordUpdateInput({...input,givenName:'  Ana ',email:' ANA@Example.invalid ',phoneE164:' +15555550100 '}),{...input,email:'ana@example.invalid',phoneE164:'+15555550100'});
 for(const patch of [{organizationId:randomUUID()},{principalId:randomUUID()},{birthDate:'2015-01-01'},{consents:{}},{familyId:randomUUID()},{expectedVersion:0},{expectedVersion:1.5},{expectedVersion:'1'},
   {givenName:''},{givenName:'   '},{givenName:'x'.repeat(121)},{familyName:'A\u0000B'},{email:'no-at'},{email:5},{phoneE164:'5551234'},{phoneE164:'+0123'},{schoolId:'x'}])
  assert.throws(()=>c.validatePersonRecordUpdateInput({...input,...patch}),/PERSON_INPUT_INVALID/);
 const {email,...missing}=input;assert.throws(()=>c.validatePersonRecordUpdateInput(missing));
});
test('closed person record and update result responses',()=>{
 assert.deepEqual(c.validatePersonRecord(record),record);
 assert.deepEqual(c.validatePersonRecord({...record,student:null,email:null,phoneE164:null}),{...record,student:null,email:null,phoneE164:null});
 for(const patch of [{organizationId:randomUUID()},{canEdit:'yes'},{version:0},{updatedAt:'soon'},{consents:{EMAIL:'YES',SMS:'NOT_RECORDED'}},{consents:{EMAIL:'OPTED_IN'}},
   {student:{birthDate:'2015/04/02',status:'ACTIVE',version:1}},{student:{status:'ACTIVE',version:1}},{student:{birthDate:null,status:'ACTIVE'}},{student:{birthDate:null,status:'ACTIVE',version:0}},{givenName:''},{email:''},{phoneE164:''},{phoneE164:'+1'.repeat(20)}])
  assert.throws(()=>c.validatePersonRecord({...record,...patch}),/PERSON_RESPONSE_INVALID/);
 assert.deepEqual(c.validatePersonRecord({...record,email:'Mia.Chen@Example.invalid',givenName:' legacy '}).email,'Mia.Chen@Example.invalid');
 assert.deepEqual(c.validatePersonRecordUpdateResult({person:record,changedFields:['familyName']}),{person:record,changedFields:['familyName']});
 for(const changedFields of [[],['birthDate'],['email','email'],'email'])assert.throws(()=>c.validatePersonRecordUpdateResult({person:record,changedFields}));
 // A receipt saved by 0217 (student without version) is accepted as saved on an exact-key replay, nothing invented;
 // a fresh read still requires the version, and a historical student object stays closed.
 const legacy={...record,student:{birthDate:'2015-04-02',status:'ACTIVE'}};
 const replayed=c.validatePersonRecordUpdateResult({person:legacy,changedFields:['givenName']});
 assert.deepEqual(replayed,{person:legacy,changedFields:['givenName']});assert.equal(Object.hasOwn(replayed.person.student,'version'),false);
 assert.throws(()=>c.validatePersonRecord(legacy),/PERSON_RESPONSE_INVALID/);
 for(const student of [{birthDate:'2015-04-02',status:'ACTIVE',extra:1},{birthDate:'2015-04-02',status:'ACTIVE',version:0},{status:'ACTIVE'}])
  assert.throws(()=>c.validatePersonRecordUpdateResult({person:{...record,student},changedFields:['givenName']}),/PERSON_RESPONSE_INVALID/);
 assert.throws(()=>c.validateStudentBirthDateUpdateResult({person:legacy,changedFields:['birthDate'],enrollmentCorrected:false}),/PERSON_RESPONSE_INVALID/);
});
test('subject only from the session; body re-validated before SQL; response validated',async()=>{
 const calls=[];const svc=new SchoolPersonRecordService({callSchoolPersonRecord:async(op,args)=>{calls.push([op,args]);return op==='read'?record:{person:record,changedFields:['givenName']};}});
 const req={honIdentity:{externalSubject:'oidc:fixture:editor'}},key=randomUUID();
 await svc.update(req,{...input,givenName:' Ana '},key);
 assert.equal(calls[0][0],'update');assert.equal(calls[0][1][0],'oidc:fixture:editor');assert.deepEqual(JSON.parse(calls[0][1][1]),input);assert.equal(calls[0][1][2],key);
 for(const [b,k] of [[{...input,organizationId:randomUUID()},key],[input,'not-a-uuid'],[input,undefined]])await assert.rejects(()=>svc.update(req,b,k),e=>e.status===400&&e.response.code==='PERSON_INPUT_INVALID');
 assert.equal(calls.length,1);
 assert.deepEqual(await svc.read(req,ids.schoolId,ids.personId),record);assert.deepEqual(calls[1],['read',['oidc:fixture:editor',ids.schoolId,ids.personId]]);
 await assert.rejects(()=>svc.read(req,'x',ids.personId),e=>e.status===400);assert.equal(calls.length,2);
 const bad=new SchoolPersonRecordService({callSchoolPersonRecord:async()=>({...record,tokenHash:'x'})});await assert.rejects(()=>bad.read(req,ids.schoolId,ids.personId),/PERSON_RESPONSE_INVALID/);
});
test('database denials map to closed codes and never leak SQL',async()=>{
 for(const [code,message,status,closedCode] of [['42501','PERSON_FORBIDDEN',403,'PERSON_FORBIDDEN'],['P0002','x',404,'PERSON_UNAVAILABLE'],['40001','x',409,'PERSON_VERSION_CONFLICT'],
   ['23514','x',409,'PERSON_CONTACT_CONSENT_REVIEW_REQUIRED'],['23505','x',409,'PERSON_IDEMPOTENCY_CONFLICT'],['55P03','x',503,'PERSON_BUSY'],['22023','PERSON_UNCHANGED',400,'PERSON_UNCHANGED'],
   ['22023','SECRET SQL',400,'PERSON_INPUT_INVALID'],['XX000','SECRET SQL',503,'PERSON_UNAVAILABLE']]){
  const svc=new SchoolPersonRecordService({callSchoolPersonRecord:async()=>{throw Object.assign(new Error(message),{code});}});
  await assert.rejects(()=>svc.update({honIdentity:{externalSubject:'s'}},input,randomUUID()),e=>e.status===status&&e.response.code===closedCode&&!JSON.stringify(e.response).includes('SECRET'));
 }
});
test('person human guard: own command header for the edit, same-origin, no authority headers or query selectors',()=>{
 const saved={...process.env};process.env.HON_PUBLIC_ORIGIN='https://hon.example';
 const guard=new SchoolPersonRecordHumanGuard(),headers={origin:'https://hon.example','sec-fetch-site':'same-origin','sec-fetch-mode':'same-origin','sec-fetch-dest':'empty','content-type':'application/json','x-hon-human-command':c.PERSON_RECORD_HUMAN_COMMAND};
 const check=patch=>{const set={};const r={method:'POST',headers:{...headers},query:{},originalUrl:'/v1/school/people/update',...patch};assert.equal(guard.canActivate({switchToHttp:()=>({getRequest:()=>r,getResponse:()=>({setHeader:(k,v)=>set[k]=v})})}),true);assert.equal(set['Cache-Control'],'private, no-store');};
 try{check({});check({method:'GET',headers:{'sec-fetch-site':'same-origin'},originalUrl:'/v1/school/schools/x/people/y'});
  for(const patch of [{headers:{...headers,origin:'https://evil.invalid'}},{headers:{...headers,'x-hon-human-command':c.FAMILY_ACCOUNT_HUMAN_COMMAND}},{headers:{...headers,'x-hon-school-id':ids.schoolId}},
    {headers:{...headers,authorization:'Bearer x'}},{originalUrl:'/v1/school/people/update?schoolId=x'},{method:'PUT'},{method:'GET',headers:{'sec-fetch-site':'cross-site'}}])assert.throws(()=>check(patch));
 }finally{process.env=saved;}
});
test('consent writer serializes on the canonical uuid text, so an uppercase selector takes the same lock as the person edit',async()=>{
 const {CommunicationConsentService,COMMUNICATION_CONSENT_ADVISORY_LOCK_SQL:lock}=require('../dist/communication/communication-consent.service.js');
 assert.match(lock,/hashtextextended\(\$1::uuid::text \|\| ':' \|\| \$2::text, 0\)/);
 const seen=[];const client={query:async(sql,args)=>{seen.push([sql,args]);if(/^SELECT id FROM hon\.people/.test(sql))return{rowCount:1,rows:[{id:args[0].toLowerCase()}]};
  if(/INSERT INTO hon\.idempotency_records/.test(sql))return{rowCount:1,rows:[{id:randomUUID()}]};if(sql===lock)throw Object.assign(new Error('stop'),{stop:true});return{rowCount:0,rows:[]};}};
 const svc=new CommunicationConsentService({withTenantTransaction:async(_c,work)=>work(client)});const upper=randomUUID().toUpperCase();
 await assert.rejects(svc.record({organizationId:randomUUID(),schoolId:randomUUID(),principalId:randomUUID(),principalType:'HUMAN_USER',requestId:randomUUID(),correlationId:randomUUID(),idempotencyKey:'k-'+randomUUID(),source:'HUMAN_UI'},
  upper,'EMAIL',{status:'OPTED_IN',source:'STAFF',capturedAt:new Date().toISOString()}),e=>e.stop===true);
 assert.deepEqual(seen.find(([sql])=>sql===lock)[1],[upper,'EMAIL']);
});
test('B-CRM-1b closed birth date body: calendar date, reason required, no organization or enrollment selector; result shape',async()=>{
 const b={schoolId:randomUUID(),personId:randomUUID(),expectedVersion:2,birthDate:'2014-02-28',reason:' Parent supplied the passport date '};
 assert.deepEqual(c.validateStudentBirthDateUpdateInput(b),{...b,reason:'Parent supplied the passport date'});
 for(const patch of [{birthDate:'2014-02-30'},{birthDate:'2014-2-28'},{birthDate:'1899-12-31'},{birthDate:null},{birthDate:20140228},{reason:''},{reason:'   '},{reason:'x'.repeat(301)},
   {reason:'a\u0007b'},{reason:null},{expectedVersion:0},{expectedVersion:'2'},{organizationId:randomUUID()},{studentProfileId:randomUUID()},{personId:'nope'}])
  assert.throws(()=>c.validateStudentBirthDateUpdateInput({...b,...patch}),/PERSON_INPUT_INVALID/);
 const {reason,...noReason}=b;assert.throws(()=>c.validateStudentBirthDateUpdateInput(noReason));
 const result={person:record,changedFields:['birthDate'],enrollmentCorrected:true};
 assert.deepEqual(c.validateStudentBirthDateUpdateResult(result),result);
 for(const bad of [{...result,changedFields:['givenName']},{...result,enrollmentCorrected:'yes'},{...result,person:{...record,student:null}},{person:record,changedFields:['birthDate']}])
  assert.throws(()=>c.validateStudentBirthDateUpdateResult(bad),/PERSON_RESPONSE_INVALID/);
 const calls=[];const svc=new SchoolPersonRecordService({callSchoolPersonRecord:async(op,args)=>{calls.push([op,args]);return result;}});
 const key=randomUUID();await svc.updateBirthDate({honIdentity:{externalSubject:'oidc:fixture:owner'}},b,key);
 assert.equal(calls[0][0],'birthDate');assert.deepEqual(JSON.parse(calls[0][1][1]),{...b,reason:'Parent supplied the passport date'});assert.equal(calls[0][1][2],key);
 await assert.rejects(svc.updateBirthDate({honIdentity:{externalSubject:'s'}},{...b,birthDate:'2014-13-01'},key),e=>e.getResponse().code==='PERSON_INPUT_INVALID');assert.equal(calls.length,1);
 const failing=code=>new SchoolPersonRecordService({callSchoolPersonRecord:async()=>{throw Object.assign(new Error(code[1]),{code:code[0]});}});
 for(const [sqlstate,message,status,expected] of [['42501','PERSON_BIRTH_DATE_OWNER_REQUIRED',403,'PERSON_BIRTH_DATE_OWNER_REQUIRED'],['42501','PERSON_FORBIDDEN',403,'PERSON_FORBIDDEN'],
   ['22023','PERSON_UNCHANGED',400,'PERSON_UNCHANGED'],['40001','PERSON_VERSION_CONFLICT',409,'PERSON_VERSION_CONFLICT'],['P0002','x',404,'PERSON_UNAVAILABLE']])
  await assert.rejects(failing([sqlstate,message]).updateBirthDate({honIdentity:{externalSubject:'s'}},b,key),e=>e.getStatus()===status&&e.getResponse().code===expected&&!JSON.stringify(e.getResponse()).includes(message==='x'?'x"':'SELECT'));
});
test('0730 contact notes and tasks: closed bodies, exact actions, subject from the session, closed responses',async()=>{
 const s=randomUUID(),p=randomUUID(),n=randomUUID(),t=randomUUID(),a=randomUUID(),now='2026-12-03T10:00:00.000Z';
 const add={schoolId:s,personId:p,action:'ADD',noteId:null,expectedVersion:null,body:'  Prefers evening calls\nAsk about sparring '};
 assert.deepEqual(c.validateContactNoteChangeInput(add),{...add,body:'Prefers evening calls\nAsk about sparring'});
 assert.deepEqual(c.validateContactNoteChangeInput({...add,action:'PIN',noteId:n,expectedVersion:2,body:null}).action,'PIN');
 for(const patch of [{body:''},{body:'   '},{body:'x'.repeat(2001)},{body:'a\u0007b'},{noteId:n},{expectedVersion:1},{action:'EDIT'},{organizationId:randomUUID()},{schoolId:'x'},
   {action:'REMOVE',noteId:n,expectedVersion:1},{action:'REMOVE',noteId:null,expectedVersion:1,body:null},{action:'PIN',noteId:n,expectedVersion:0,body:null},{action:'PIN',noteId:n,expectedVersion:'1',body:null}])
  assert.throws(()=>c.validateContactNoteChangeInput({...add,...patch}),/PERSON_INPUT_INVALID/);
 const task={schoolId:s,personId:p,action:'ADD',taskId:null,expectedVersion:null,title:' Call about the trial ',dueAt:now,priority:'HIGH'};
 assert.deepEqual(c.validateContactTaskChangeInput(task),{...task,title:'Call about the trial'});
 assert.deepEqual(c.validateContactTaskChangeInput({...task,action:'DONE',taskId:t,expectedVersion:3,title:null,dueAt:null,priority:null}).action,'DONE');
 assert.equal(c.validateContactTaskChangeInput({...task,dueAt:null}).dueAt,null);
 for(const patch of [{title:''},{title:'x'.repeat(121)},{title:'a\nb'},{priority:'URGENT'},{priority:null},{dueAt:'2026-12-03'},{dueAt:'2026-12-03T10:00:00Z'},{dueAt:'2026-02-30T10:00:00.000Z'},
   {dueAt:'1999-12-31T23:59:59.999Z'},{dueAt:'2100-01-01T00:00:00.000Z'},{taskId:t},{action:'DONE',taskId:t,expectedVersion:1},{action:'EDIT',taskId:null,expectedVersion:null},{assigneeId:randomUUID()}])
  assert.throws(()=>c.validateContactTaskChangeInput({...task,...patch}),/PERSON_INPUT_INVALID/);
 const work={personId:p,canEdit:true,notes:[{noteId:n,version:1,body:'Prefers evening calls',pinned:true,authorName:'Sam Lee',mine:true,createdAt:now}],
  tasks:[{taskId:t,version:2,title:'Call about the trial',priority:'NORMAL',status:'DONE',dueAt:null,createdByName:'Sam Lee',createdAt:now,closedAt:now,assigneeId:null,assigneeName:null}],
  assignees:[{assigneeId:a,name:'Kim Park'}]};
 assert.deepEqual(c.validateContactWork(work,p),work);
 const held={...work,tasks:[{...work.tasks[0],assigneeId:a,assigneeName:'Kim Park'}]};
 assert.deepEqual(c.validateContactWork(held,p),held);
 for(const bad of [{...work,personId:randomUUID()},{...work,canEdit:'yes'},{...work,notes:[{...work.notes[0],removedAt:now}]},{...work,notes:[work.notes[0],work.notes[0]]},
   {...work,tasks:[{...work.tasks[0],closedAt:null}]},{...work,tasks:[{...work.tasks[0],status:'OPEN'}]},{...work,notes:[{...work.notes[0],body:' x'}]},{...work,tasks:[{...work.tasks[0],dueAt:'soon'}]},
   // 0769 assignee shape: closed keys, a name only with an id, the picker only for editors, no duplicates.
   {...work,tasks:[{...work.tasks[0],assigneeName:'Kim Park'}]},{...work,tasks:[{...work.tasks[0],assigneeId:'x',assigneeName:'K'}]},
   {...work,assignees:undefined},{...work,canEdit:false},{...work,assignees:[work.assignees[0],work.assignees[0]]},{...work,assignees:[{assigneeId:a,name:''}]},
   (({assignees,...rest})=>rest)(work)])
  assert.throws(()=>c.validateContactWork(bad,p),/PERSON_RESPONSE_INVALID/);
 const assignIn={schoolId:s,personId:p,taskId:t,expectedVersion:2,assigneeId:a};
 assert.deepEqual(c.validateContactTaskAssignInput(assignIn),assignIn);
 assert.equal(c.validateContactTaskAssignInput({...assignIn,assigneeId:null}).assigneeId,null);
 for(const patch of [{assigneeId:'x'},{expectedVersion:0},{taskId:null},{extra:1}])assert.throws(()=>c.validateContactTaskAssignInput({...assignIn,...patch}),/PERSON_INPUT_INVALID/);
 assert.throws(()=>c.validateContactTaskAssignInput((({assigneeId,...rest})=>rest)(assignIn)),/PERSON_INPUT_INVALID/);
 const calls=[];const svc=new SchoolPersonRecordService({callSchoolPersonRecord:async(op,args)=>{calls.push([op,args]);return op==='workRead'?work:op==='note'?{noteId:n,work}:{taskId:t,work};}});
 const req={honIdentity:{externalSubject:'oidc:fixture:staff'}},key=randomUUID();
 assert.deepEqual(await svc.readWork(req,s,p),work);assert.deepEqual(calls[0],['workRead',['oidc:fixture:staff',s,p]]);
 await svc.changeNote(req,add,key);assert.equal(calls[1][0],'note');assert.equal(JSON.parse(calls[1][1][1]).body,'Prefers evening calls\nAsk about sparring');assert.equal(calls[1][1][2],key);
 await svc.changeTask(req,task,key);assert.equal(calls[2][0],'task');assert.equal(JSON.parse(calls[2][1][1]).title,'Call about the trial');
 for(const [fn,b,k] of [['changeNote',add,'nope'],['changeNote',{...add,body:''},key],['changeTask',{...task,priority:'X'},key],['changeTask',task,undefined]])
  await assert.rejects(()=>svc[fn](req,b,k),e=>e.status===400&&e.response.code==='PERSON_INPUT_INVALID');
 await assert.rejects(()=>svc.readWork(req,s,'x'),e=>e.status===400);assert.equal(calls.length,3);
 await svc.assignTask(req,assignIn,key);assert.deepEqual([calls[3][0],JSON.parse(calls[3][1][1]),calls[3][1][2]],['assign',assignIn,key]);
 await assert.rejects(()=>svc.assignTask(req,{...assignIn,assigneeId:'nope'},key),e=>e.status===400&&e.response.code==='PERSON_INPUT_INVALID');
 assert.equal(calls.length,4);
 const other=new SchoolPersonRecordService({callSchoolPersonRecord:async()=>({noteId:n,work:{...work,personId:randomUUID()}})});
 await assert.rejects(()=>other.changeNote(req,add,key),/PERSON_RESPONSE_INVALID/);
 for(const [code,message,status,closedCode] of [['P0002','CONTACT_NOTE_UNAVAILABLE',404,'CONTACT_NOTE_UNAVAILABLE'],['P0002','CONTACT_TASK_UNAVAILABLE',404,'CONTACT_TASK_UNAVAILABLE'],
   ['P0002','PERSON_UNAVAILABLE',404,'PERSON_UNAVAILABLE'],['40001','x',409,'PERSON_VERSION_CONFLICT'],['22023','PERSON_UNCHANGED',400,'PERSON_UNCHANGED'],['42501','x',403,'PERSON_FORBIDDEN'],
   ['22023','CONTACT_TASK_ASSIGNEE_INVALID',400,'CONTACT_TASK_ASSIGNEE_INVALID']]){
  const failing=new SchoolPersonRecordService({callSchoolPersonRecord:async()=>{throw Object.assign(new Error(message),{code});}});
  await assert.rejects(()=>failing.changeTask(req,task,key),e=>e.status===status&&e.response.code===closedCode);
  await assert.rejects(()=>failing.assignTask(req,assignIn,key),e=>e.status===status&&e.response.code===closedCode);
 }
});
