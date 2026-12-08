const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const c=require('@hon/contracts');
const {SchoolMonthlyGoalsService,translateSchoolMonthlyGoalsError}=require('../dist/planning/school-monthly-goals.service.js');
const {SchoolMonthlyGoalsController,SchoolMonthlyGoalsReadHumanUiGuard,SchoolMonthlyGoalsSaveHumanUiGuard}=require('../dist/planning/school-monthly-goals.controller.js');
const school=randomUUID();
const revenue={metric:'REVENUE',target:5000000,currency:'USD',version:2,source:'SCHOOL',mode:null,organizationTarget:null,done:1250000,expectedByNow:1290323,
 difference:-40323,remaining:3750000,perWeek:1250000,status:'BEHIND'};
const appts={metric:'APPOINTMENTS',target:40,currency:null,version:1,source:'ORGANIZATION',mode:'LOCKED',organizationTarget:40,done:12,expectedByNow:10,
 difference:2,remaining:28,perWeek:10,status:'ON_PACE'};
const page={schemaVersion:'SCHOOL_MONTHLY_GOALS_V1',schoolId:school,timezone:'America/Los_Angeles',month:'2026-12',currentMonth:'2026-12',
 generatedAt:'2026-12-08T10:00:00.000Z',daysInMonth:31,dayOfMonth:8,daysLeft:24,weeksLeft:4,canEdit:true,organizationName:'Demo Group',
 done:{revenue:[{currency:'USD',collectedMinor:1250000}],appointments:12,renewals:3,upgrades:1},suggestedRevenue:[{currency:'USD',monthlyMinor:4200000}],
 goals:[revenue,appts]};

test('save inputs are closed shapes with limits; a removal needs the version',()=>{
 const set={month:'2026-12',metric:'REVENUE',target:5000000,currency:'USD',expectedVersion:null};
 assert.deepEqual(c.validateSaveSchoolMonthlyGoal(set),set);
 assert.deepEqual(c.validateSaveSchoolMonthlyGoal({month:'2026-12',metric:'RENEWALS',target:null,currency:null,expectedVersion:3}).target,null);
 for(const bad of [{...set,currency:null},{...set,currency:'usd'},{...set,target:0},{...set,target:1.5},{...set,target:10_000_000_001},
   {...set,metric:'RENEWALS',target:100_001,currency:null},{...set,metric:'UPGRADES',target:5,currency:'USD'},{...set,month:'2026-13'},{...set,month:'26-12'},
   {...set,metric:'LEADS'},{...set,extra:1},{...set,target:null,currency:null},{...set,expectedVersion:0}])
  assert.throws(()=>c.validateSaveSchoolMonthlyGoal(bad),JSON.stringify(bad));
 assert.deepEqual(c.validateSchoolMonthlyGoalsQuery({}),{});
 assert.deepEqual(c.validateSchoolMonthlyGoalsQuery({month:'2027-01'}),{month:'2027-01'});
 for(const bad of [{month:'2027-1'},{month:['2027-01']},{other:'1'}]) assert.throws(()=>c.validateSchoolMonthlyGoalsQuery(bad));
});

test('database answers are verified: school, month, closed shapes, known states, the save echoed back',()=>{
 assert.equal(c.verifySchoolMonthlyGoals(page,school,'2026-12').goals.length,2);
 assert.throws(()=>c.verifySchoolMonthlyGoals(page,randomUUID()),'another school');
 assert.throws(()=>c.verifySchoolMonthlyGoals(page,school,'2027-01'),'another month');
 assert.throws(()=>c.verifySchoolMonthlyGoals({...page,secret:1},school));
 assert.throws(()=>c.verifySchoolMonthlyGoals({...page,goals:[revenue,revenue]},school),'one goal per type');
 assert.throws(()=>c.verifySchoolMonthlyGoals({...page,goals:[{...appts,currency:'USD'}]},school));
 assert.throws(()=>c.verifySchoolMonthlyGoals({...page,goals:[{...revenue,status:'GREAT'}]},school));
 assert.throws(()=>c.verifySchoolMonthlyGoals({...page,goals:[{...revenue,mode:'LOCKED'}]},school),'a school goal has no mode');
 assert.throws(()=>c.verifySchoolMonthlyGoals({...page,weeksLeft:6},school));
 const input={month:'2026-12',metric:'REVENUE',target:5000000,currency:'USD',expectedVersion:1};
 assert.equal(c.verifySaveSchoolMonthlyGoalResult({action:'UPDATED',month:'2026-12',metric:'REVENUE',goal:{target:5000000,currency:'USD',version:2},replayed:false},input).goal.version,2);
 assert.throws(()=>c.verifySaveSchoolMonthlyGoalResult({action:'UPDATED',month:'2026-12',metric:'REVENUE',goal:{target:1,currency:'USD',version:2},replayed:false},input),'another target');
 assert.throws(()=>c.verifySaveSchoolMonthlyGoalResult({action:'REMOVED',month:'2026-12',metric:'REVENUE',goal:{target:5000000,currency:'USD',version:2},replayed:false},input));
 assert.equal(c.verifySaveSchoolMonthlyGoalResult({action:'REMOVED',month:'2026-12',metric:'RENEWALS',goal:null,replayed:true},
  {month:'2026-12',metric:'RENEWALS',target:null,currency:null,expectedVersion:2}).goal,null);
 const code=(message,s)=>{try{translateSchoolMonthlyGoalsError(Object.assign(new Error(message),{code:s}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('SCHOOL_MONTHLY_GOAL_FORBIDDEN','42501'),[403,'SCHOOL_MONTHLY_GOAL_FORBIDDEN']);
 assert.deepEqual(code('ORGANIZATION_LOCKED','42501'),[403,'ORGANIZATION_LOCKED']);
 assert.deepEqual(code('SCHOOL_MONTHLY_GOAL_INVALID','22023'),[400,'VALIDATION_FAILED']);
 assert.deepEqual(code('SCHOOL_MONTHLY_GOAL_VERSION_CONFLICT','40001'),[409,'VERSION_CONFLICT']);
 assert.deepEqual(code('SCHOOL_MONTHLY_GOAL_KEY_REUSED','23505'),[409,'IDEMPOTENCY_KEY_REUSED']);
 assert.deepEqual(code('SCHOOL_MONTHLY_GOAL_NO_CHANGE','22023'),[409,'NO_CHANGE']);
 assert.deepEqual(code('SCHOOL_TIMEZONE_INVALID','22023'),[409,'SCHOOL_TIMEZONE_INVALID']);
 assert.deepEqual(code('x','55P03'),[409,'SCHOOL_MONTHLY_GOAL_BUSY']);
 assert.deepEqual(code('anything','XX000'),[503,'SCHOOL_MONTHLY_GOALS_UNAVAILABLE']);
});

test('pace preview matches the database rule',()=>{
 assert.deepEqual(c.schoolGoalPace(5000000,1250000,8,31,4,true),{expectedByNow:1290323,difference:-40323,remaining:3750000,perWeek:937500});
 assert.deepEqual(c.schoolGoalPace(40,12,8,31,4,false),{expectedByNow:10,difference:2,remaining:28,perWeek:7});
 assert.equal(c.schoolGoalPace(10,12,31,31,0,false).perWeek,null);
});

test('the service runs one function per call as the signed-in human, read-only for reads',async()=>{
 const sql=[];let readOnly=null;
 const client={query:async(text,args)=>{sql.push([text,args]);
  if(/read_school_monthly_goals/.test(text))return {rows:[{data:page}]};
  if(/save_school_monthly_goal/.test(text))return {rows:[{data:{action:'CREATED',month:'2026-12',metric:'RENEWALS',goal:{target:8,currency:null,version:1},replayed:false}}]};
  return {rows:[]};}};
 const db={withTenantReadOnlyTransaction:async(ctx,work)=>{readOnly=true;return work(client);},withTenantTransaction:async(ctx,work)=>{readOnly=false;return work(client);}};
 const service=new SchoolMonthlyGoalsService(db);
 const context={organizationId:randomUUID(),schoolId:school,principalId:randomUUID(),principalType:'HUMAN_USER',requestId:randomUUID(),correlationId:randomUUID(),idempotencyKey:randomUUID(),source:'HUMAN_UI',externalSubject:'subj'};
 assert.equal((await service.read(context,{month:'2026-12'})).month,'2026-12');assert.equal(readOnly,true);
 assert.deepEqual(sql.find(([t])=>/read_school_monthly_goals/.test(t))[1],['subj','{"month":"2026-12"}']);
 assert.equal(sql.some(([t,a])=>/app.hon_external_subject/.test(t)&&a[0]==='subj'),true);
 const input={month:'2026-12',metric:'RENEWALS',target:8,currency:null,expectedVersion:null};
 const r=await service.save(context,input);assert.equal(readOnly,false);assert.equal(r.goal.target,8);
 const call=sql.find(([t])=>/save_school_monthly_goal/.test(t));assert.equal(JSON.parse(call[1][1]).target,8);assert.equal(call[1][2],context.idempotencyKey);
 await assert.rejects(service.save(context,{...input,target:9}),'an answer for another target is refused');
 await assert.rejects(service.read({...context,schoolId:randomUUID()},{}),'an answer for another school is refused');
 await assert.rejects(service.read({...context,source:'AI_AGENT'},{}),e=>e.status===403);
});

test('routes need the identity guard and their own human-command guard',()=>{
 const meta=k=>Reflect.getMetadata('__guards__',SchoolMonthlyGoalsController.prototype[k]).map(g=>g.name);
 assert.deepEqual(meta('read'),['SchoolMonthlyGoalsReadHumanUiGuard']);assert.deepEqual(meta('save'),['SchoolMonthlyGoalsSaveHumanUiGuard']);
 assert.deepEqual(Reflect.getMetadata('__guards__',SchoolMonthlyGoalsController).map(g=>g.name),['HonIdentityGuard']);
 assert.equal(Reflect.getMetadata('path',SchoolMonthlyGoalsController),'organizations/:organizationId/schools/:schoolId/planning/monthly-goals');
 assert.equal(new SchoolMonthlyGoalsReadHumanUiGuard().command,'planning.monthly-goals.read');
 assert.equal(new SchoolMonthlyGoalsSaveHumanUiGuard().command,'planning.monthly-goals.save');
});

test('Organization CRM MONTHLY_GOALS: a closed goal set, currency only with revenue, one target column per delivery',()=>{
 const content={name:'January push',month:'2027-01',currency:'USD',revenueMinor:6000000,appointments:40,renewals:null,upgrades:5};
 assert.deepEqual(c.validateOrganizationMonthlyGoalsContent(content),content);
 for(const bad of [{...content,currency:null},{...content,revenueMinor:null},{...content,revenueMinor:null,currency:null,appointments:null,upgrades:null},
   {...content,appointments:0},{...content,upgrades:100001},{...content,month:'2027-13'},{...content,name:'=SUM(A1)'},{...content,name:' x'},{...content,extra:1}])
  assert.throws(()=>c.validateOrganizationMonthlyGoalsContent(bad),JSON.stringify(bad));
 const create={operation:'CREATE',kind:'MONTHLY_GOALS',mode:'LOCKED',sendToNewLocations:true,content,schoolIds:'ALL'};
 assert.deepEqual(c.validateOrganizationCrmCommand(create),create);
 const update={operation:'UPDATE',itemId:randomUUID(),expectedRevision:2,content:{...content,appointments:45}};
 assert.equal(c.validateOrganizationCrmCommand(update).content.appointments,45);
 const org=randomUUID(),school=randomUUID();
 const delivery={schoolId:school,programId:null,membershipPlanId:null,agreementVersionId:null,curriculumId:null,sopId:null,brandingSchoolId:null,messageTemplateId:null,
  announcementId:null,socialPostId:null,creativeDesignId:null,aiTrainingItemId:null,aiSettingsSchoolId:null,leadFormId:null,monthlyGoalSchoolId:school,deliveredVersion:1,
  localChanged:false,status:'ACTIVE',state:'CURRENT'};
 const crm=items=>({organizationId:org,organizationName:'Demo Group',locations:[{schoolId:school,name:'Downtown',timezone:'America/Los_Angeles'}],items});
 const item={itemId:randomUUID(),kind:'MONTHLY_GOALS',mode:'LOCKED',status:'ACTIVE',name:'January push',contentVersion:1,revision:1,sendToNewLocations:true,content,deliveries:[delivery]};
 assert.equal(c.verifyOrganizationCrm(crm([item]),org).items[0].deliveries[0].monthlyGoalSchoolId,school);
 assert.throws(()=>c.verifyOrganizationCrm(crm([{...item,deliveries:[{...delivery,programId:randomUUID()}]}]),org),'two target columns');
 assert.throws(()=>c.verifyOrganizationCrm(crm([{...item,content:{...content,currency:null}}]),org),'bad content');
});
