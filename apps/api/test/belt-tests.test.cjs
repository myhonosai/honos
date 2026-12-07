const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const c=require('@hon/contracts');
const {BeltTestsService,translateBeltTestError}=require('../dist/belt-tests/belt-tests.service.js');
const {BeltTestsController,BeltTestReadHumanUiGuard,BeltTestCommandHumanUiGuard}=require('../dist/belt-tests/belt-tests.controller.js');
const test0=randomUUID(),cur=randomUUID(),en=randomUUID(),rank=randomUUID(),dec=randomUUID();
const fields={name:'Dec 2026',kind:'REGULAR',feeCents:10000,paymentItem:'Color / Stripe Test',location:'Main Dojo',dates:['2026-12-19T10:00:00Z']};
const summary={testId:test0,name:'Dec 2026',status:'OPEN',curriculumId:cur,curriculumName:'Taekwondo',startsAt:'2026-12-19T10:00:00Z',dates:['2026-12-19T10:00:00Z'],
 kind:'REGULAR',feeCents:10000,paymentItem:'Color / Stripe Test',location:'Main Dojo',revision:1};
const student={enrollmentId:en,givenName:'Ana',familyName:'Lee',active:true,currentRankId:null,currentRankName:null,candidateId:null,candidateVersion:null,
 result:null,testing:false,testDate:null,paid:false,beltSize:null,nextRankId:rank,decision:null};
const page={canPromote:true,curricula:[{curriculumId:cur,name:'Taekwondo'}],tests:[summary],
 test:{...summary,ranks:[{rankId:rank,name:'White',order:1,color:null}],students:[student],summary:{eligible:1,registered:0,paid:0,unpaidCents:0}}};

test('belt test commands are closed shapes with limits',()=>{
 const create={operation:'CREATE_TEST',curriculumId:cur,...fields};
 assert.deepEqual(c.validateBeltTestCommand(create),create);
 assert.equal(c.validateBeltTestCommand({...create,paymentItem:'  '}).paymentItem,null,'blank payment item = none');
 assert.deepEqual(c.validateBeltTestCommand({operation:'SET_ENTRY',testId:test0,enrollmentId:en,testDate:null,nextRankId:rank,beltSize:' 3 '}).beltSize,'3');
 for(const bad of [{...create,kind:'GOLD'},{...create,feeCents:-1},{...create,feeCents:1.5},{...create,feeCents:10_000_001},{...create,dates:[]},
   {...create,dates:['2026-12-19T10:00:00Z','2026-12-19T10:00:30Z']},{...create,dates:['soon']},{...create,name:''},{...create,extra:1},
   {...create,location:'x'.repeat(121)},{operation:'UPDATE_TEST',testId:test0,expectedRevision:-1,...fields},{operation:'ADD_ALL',testId:'x'},
   {operation:'SET_TESTING',testId:test0,enrollmentId:en,testing:'yes',nextRankId:null},{operation:'SET_PAID',testId:test0,enrollmentId:en},
   {operation:'SET_ENTRY',testId:test0,enrollmentId:en,testDate:null,nextRankId:null,beltSize:'x'.repeat(13)},{operation:'PROMOTE',testId:test0},{operation:'DELETE',testId:test0}])
  assert.throws(()=>c.validateBeltTestCommand(bad),JSON.stringify(bad));
});

test('database answers are verified: closed shapes, known states, the command echoed back',()=>{
 assert.equal(c.verifyBeltTestPage(page).test.students[0].givenName,'Ana');
 assert.equal(c.verifyBeltTestPage({...page,test:null}).test,null);
 assert.throws(()=>c.verifyBeltTestPage({...page,secret:1}));
 assert.throws(()=>c.verifyBeltTestPage({...page,test:{...page.test,students:[{...student,result:'GONE'}]}}));
 assert.throws(()=>c.verifyBeltTestPage({...page,test:{...page.test,summary:{eligible:-1,registered:0,paid:0,unpaidCents:0}}}));
 assert.throws(()=>c.verifyBeltTestPage({...page,tests:[{...summary,kind:'GOLD'}]}));
 const promote={operation:'PROMOTE',testId:test0,enrollmentId:en};
 assert.equal(c.verifyBeltTestCommandResult({operation:'PROMOTE',testId:test0,enrollmentId:en,promotionDecisionId:dec,replayed:false},promote).promotionDecisionId,dec);
 assert.throws(()=>c.verifyBeltTestCommandResult({operation:'PROMOTE',testId:test0,enrollmentId:randomUUID(),promotionDecisionId:dec,replayed:false},promote),'another student');
 assert.throws(()=>c.verifyBeltTestCommandResult({operation:'ADD_ALL',testId:test0,added:1,replayed:false},promote),'another operation');
 assert.equal(c.verifyBeltTestCommandResult({operation:'ADD_ALL',testId:test0,added:3,replayed:true},{operation:'ADD_ALL',testId:test0}).added,3);
 const code=(message,s)=>{try{translateBeltTestError(Object.assign(new Error(message),{code:s}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('BELT_TEST_FORBIDDEN','42501'),[403,'BELT_TEST_FORBIDDEN']);
 assert.deepEqual(code('BELT_TEST_INVALID','22023'),[400,'INVALID_BELT_TEST_INPUT']);
 assert.deepEqual(code('BELT_TEST_NOT_FOUND','P0002'),[404,'BELT_TEST_NOT_FOUND']);
 assert.deepEqual(code('BELT_TEST_VERSION_CONFLICT','40001'),[409,'VERSION_CONFLICT']);
 assert.deepEqual(code('BELT_TEST_KEY_REUSED','23505'),[409,'IDEMPOTENCY_KEY_REUSED']);
 assert.deepEqual(code('BELT_TEST_ALREADY_GRADED','22023'),[409,'BELT_TEST_ALREADY_GRADED']);
 assert.deepEqual(code('anything','XX000'),[503,'BELT_TEST_UNAVAILABLE']);
 assert.equal(c.BELT_TEST_READ_COMMAND,'belt-test.read');assert.equal(c.BELT_TEST_COMMAND,'belt-test');
});

test('the service runs one function per call as the signed-in human, read-only for reads',async()=>{
 const sql=[];let readOnly=null;
 const client={query:async(text,args)=>{sql.push([text,args]);
  if(/read_belt_tests/.test(text))return {rows:[{data:page}]};
  if(/manage_belt_test/.test(text))return {rows:[{data:{operation:'SET_PAID',testId:test0,enrollmentId:en,replayed:false}}]};return {rows:[]};}};
 const db={withTenantReadOnlyTransaction:async(ctx,work)=>{readOnly=true;return work(client);},withTenantTransaction:async(ctx,work)=>{readOnly=false;return work(client);}};
 const service=new BeltTestsService(db);
 const context={organizationId:randomUUID(),schoolId:randomUUID(),principalId:randomUUID(),principalType:'HUMAN_USER',requestId:randomUUID(),correlationId:randomUUID(),idempotencyKey:randomUUID(),source:'HUMAN_UI',externalSubject:'subj'};
 assert.equal((await service.read(context,test0)).test.testId,test0);assert.equal(readOnly,true);
 assert.deepEqual(sql.find(([t])=>/read_belt_tests/.test(t))[1],['subj',test0]);
 assert.equal(sql.some(([t,a])=>/app.hon_external_subject/.test(t)&&a[0]==='subj'),true);
 const r=await service.command(context,{operation:'SET_PAID',testId:test0,enrollmentId:en,paid:true});assert.equal(readOnly,false);assert.equal(r.enrollmentId,en);
 const call=sql.find(([t])=>/manage_belt_test/.test(t));assert.equal(JSON.parse(call[1][1]).paid,true);assert.equal(call[1][2],context.idempotencyKey);
 await assert.rejects(service.command(context,{operation:'SET_PAID',testId:randomUUID(),enrollmentId:en,paid:true}),'an answer for another test is refused');
 await assert.rejects(service.read({...context,source:'AI_AGENT'},null),e=>e.status===403);
});

test('routes need the identity guard and their own human-command guard',()=>{
 const meta=k=>Reflect.getMetadata('__guards__',BeltTestsController.prototype[k]).map(g=>g.name);
 assert.deepEqual(meta('list'),['BeltTestReadHumanUiGuard']);assert.deepEqual(meta('read'),['BeltTestReadHumanUiGuard']);assert.deepEqual(meta('command'),['BeltTestCommandHumanUiGuard']);
 assert.deepEqual(Reflect.getMetadata('__guards__',BeltTestsController).map(g=>g.name),['HonIdentityGuard']);
 assert.equal(Reflect.getMetadata('path',BeltTestsController),'organizations/:organizationId/schools/:schoolId/belt-tests');
 assert.equal(new BeltTestReadHumanUiGuard().command,'belt-test.read');assert.equal(new BeltTestCommandHumanUiGuard().command,'belt-test');
});
