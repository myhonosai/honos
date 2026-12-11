const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const c=require('@hon/contracts');
const {OrganizationCrmService,translateOrganizationCrmError,organizationCrmContext}=require('../dist/organization-crm/organization-crm.service.js');
const {OrganizationAgreementTakeUpdateHumanUiGuard,SchoolOrganizationAgreementController,OrganizationCrmCommandHumanUiGuard,OrganizationProgramTakeUpdateHumanUiGuard,OrganizationPlanTakeUpdateHumanUiGuard,OrganizationCrmController,SchoolOrganizationProgramsController,SchoolOrganizationMembershipPlansController,OrganizationRankChartTakeUpdateHumanUiGuard,SchoolOrganizationRankChartsController}=require('../dist/organization-crm/organization-crm.controller.js');
const org=randomUUID(),school=randomUUID(),item=randomUUID(),program=randomUUID();
const content={name:'Little Tigers',description:'Ages 4-6',minimumAgeMonths:48,maximumAgeMonths:83};
const itemRow={itemId:item,kind:'PROGRAM',mode:'STARTING_POINT',status:'ACTIVE',name:'Little Tigers',contentVersion:1,revision:1,sendToNewLocations:true,content,
 deliveries:[{schoolId:school,programId:program,membershipPlanId:null,agreementVersionId:null,curriculumId:null,sopId:null,brandingSchoolId:null,messageTemplateId:null,announcementId:null,socialPostId:null,creativeDesignId:null,aiTrainingItemId:null,aiSettingsSchoolId:null,leadFormId:null,monthlyGoalSchoolId:null,deliveredVersion:1,localChanged:false,status:'ACTIVE',state:'CURRENT'}]};

test('commands are closed shapes: PROGRAM or MEMBERSHIP_PLAN, two modes, ALL or a list of locations; program limits apply',()=>{
 const create={operation:'CREATE',kind:'PROGRAM',mode:'LOCKED',sendToNewLocations:false,content,schoolIds:'ALL'};
 assert.deepEqual(c.validateOrganizationCrmCommand(create),create);
 assert.deepEqual(c.validateOrganizationCrmCommand({...create,schoolIds:[school.toUpperCase()]}).schoolIds,[school]);
 for(const bad of [{...create,kind:'PLAN'},{...create,mode:'OPEN'},{...create,extra:1},{...create,schoolIds:[school,school]},{...create,schoolIds:'SOME'},
   {...create,content:{...content,name:''}},{...create,content:{...content,maximumAgeMonths:10}},{...create,content:{name:'x'}},{...create,sendToNewLocations:1},
   {operation:'UPDATE',itemId:item,expectedRevision:0,content},{operation:'STOP',itemId:'x',expectedRevision:1},{operation:'DELETE',itemId:item,expectedRevision:1}])
  assert.throws(()=>c.validateOrganizationCrmCommand(bad));
 assert.deepEqual(c.validateOrganizationCrmCommand({operation:'STOP',itemId:item,expectedRevision:2}),{operation:'STOP',itemId:item,expectedRevision:2});
});

test('database answers are verified: wrong organization, unknown state or extra keys are refused',()=>{
 const home={organizationId:org,organizationName:'Demo Group',locations:[{schoolId:school,name:'Downtown',timezone:'America/Los_Angeles'}],items:[itemRow]};
 assert.equal(c.verifyOrganizationCrm(home,org).items[0].deliveries[0].state,'CURRENT');
 assert.throws(()=>c.verifyOrganizationCrm(home,randomUUID()));
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...itemRow,deliveries:[{...itemRow.deliveries[0],state:'GONE'}]}]},org));
 assert.throws(()=>c.verifyOrganizationCrm({...home,secret:1},org));
 const result={operation:'CREATE',item:itemRow,locations:[{schoolId:school,result:'CREATED',programId:program},{schoolId:randomUUID(),result:'SKIPPED',reason:'PROGRAM_NAME_EXISTS'}],replayed:false};
 assert.equal(c.verifyOrganizationCrmCommandResult(result,'CREATE').locations.length,2);
 assert.throws(()=>c.verifyOrganizationCrmCommandResult(result,'UPDATE'));
 assert.throws(()=>c.verifySchoolOrganizationPrograms({programs:[{programId:program,itemId:item,mode:'LOCKED',deliveredVersion:1,latestVersion:1,localChanged:false}]}));
});

test('refusals map to fixed codes and never echo SQL; Locked program edits say ORGANIZATION_LOCKED',()=>{
 const code=(message,sql)=>{try{translateOrganizationCrmError(Object.assign(new Error(message),{code:sql}));}catch(e){return [e.status,e.response.code,JSON.stringify(e.response).includes('SECRET')];}};
 assert.deepEqual(code('ORGANIZATION_CRM_FORBIDDEN','42501'),[403,'ORGANIZATION_CRM_FORBIDDEN',false]);
 assert.deepEqual(code('ORGANIZATION_LOCKED','42501'),[403,'ORGANIZATION_LOCKED',false]);
 assert.deepEqual(code('ORGANIZATION_CRM_VERSION_CONFLICT','40001'),[409,'VERSION_CONFLICT',false]);
 assert.deepEqual(code('ORGANIZATION_CRM_KEY_REUSED','23505'),[409,'IDEMPOTENCY_KEY_REUSED',false]);
 assert.deepEqual(code('ORGANIZATION_CRM_ITEM_NOT_FOUND','P0002'),[404,'ORGANIZATION_CRM_ITEM_NOT_FOUND',false]);
 assert.deepEqual(code('SECRET SQL','22023'),[400,'INVALID_ORGANIZATION_CRM_INPUT',false]);
 assert.deepEqual(code('SECRET SQL','XX000'),[503,'ORGANIZATION_CRM_UNAVAILABLE',false]);
});

test('the route school must be the authorized school; the command goes to one definer call with the key and request ids',async()=>{
 const scope={organizationId:org,schoolId:school,principalId:randomUUID()};
 const db={resolveAuthorizedScope:async(subject,s,perm)=>{assert.equal(perm,'program.manage');return s===school?scope:null;}};
 await assert.rejects(()=>organizationCrmContext(db,'subj',org,randomUUID(),''),e=>e.status===403);
 await assert.rejects(()=>organizationCrmContext(db,'subj',randomUUID(),school,''),e=>e.status===403);
 await assert.rejects(()=>organizationCrmContext(db,undefined,org,school,''),e=>e.status===403);
 const key=randomUUID(),context=await organizationCrmContext(db,'subj',org,school,key);
 const sql=[];const client={query:async(text,args)=>{sql.push([text,args]);return {rows:/manage_organization_crm_item/.test(text)?[{data:{operation:'STOP',item:{...itemRow,status:'STOPPED'},locations:[],replayed:false}}]:[]};}};
 const service=new OrganizationCrmService({withTenantTransaction:async(ctx,work)=>{assert.equal(ctx.schoolId,school);return work(client);},withTenantReadOnlyTransaction:async()=>{throw new Error('write must not be read-only');}});
 const out=await service.command(context,{operation:'STOP',itemId:item,expectedRevision:1});
 assert.equal(out.item.status,'STOPPED');
 const call=sql.find(([t])=>/manage_organization_crm_item/.test(t));assert.equal(call[1][0],'subj');assert.equal(call[1][2],key);assert.equal(call[1][3],context.requestId);
 assert(sql.some(([t,a])=>/app.hon_external_subject/.test(t)&&a[0]==='subj'));
});

test('browser commands need their own marker, same origin and JSON; GET reads need no marker',()=>{
 const saved={...process.env};process.env.HON_PUBLIC_ORIGIN='https://hon.example';
 const run=(guard,patch)=>{const r={method:'POST',headers:{origin:'https://hon.example','sec-fetch-site':'same-origin','content-type':'application/json','x-hon-human-command':c.ORGANIZATION_CRM_COMMAND},...patch};return guard.canActivate({switchToHttp:()=>({getRequest:()=>r,getResponse:()=>({setHeader(){}})})});};
 try{
  const g=new OrganizationCrmCommandHumanUiGuard();assert.equal(run(g,{}),true);
  for(const patch of [{headers:{origin:'https://evil.invalid','content-type':'application/json','x-hon-human-command':c.ORGANIZATION_CRM_COMMAND}},
    {headers:{origin:'https://hon.example','content-type':'application/json','x-hon-human-command':'other'}},
    {headers:{origin:'https://hon.example','content-type':'application/json','x-hon-human-command':c.ORGANIZATION_CRM_COMMAND,'x-hon-action-request-id':randomUUID()}}])assert.throws(()=>run(g,patch));
  assert.throws(()=>run(new OrganizationProgramTakeUpdateHumanUiGuard(),{}));
  assert.throws(()=>run(new OrganizationPlanTakeUpdateHumanUiGuard(),{}));
  assert.equal(run(g,{method:'GET',headers:{}}),true);
 }finally{process.env=saved;}
 assert.ok(OrganizationCrmController&&SchoolOrganizationProgramsController&&SchoolOrganizationMembershipPlansController);
});

const planId=randomUUID(),programItem=randomUUID();
const option=(label,priceMinor,billingFrequency='MONTHLY',more={})=>({label,priceMinor,billingFrequency,checkoutEnabled:true,...more});
const planInput={planCode:'KIDS-UNLIMITED',displayName:'Kids Unlimited',description:null,programItemId:programItem,availability:'AVAILABLE',currency:'USD',
 classesPerWeek:2,features:['Uniform'],paymentOptions:[option('Monthly',15900),option('Paid in full',159000,'PAID_IN_FULL',{termMonths:12})]};
const stored={...planInput,paymentOptions:[{optionNo:1,label:'Monthly',priceMinor:15900,billingFrequency:'MONTHLY',payments:null,termMonths:null,downPaymentMinor:null,checkoutEnabled:true},
 {optionNo:2,label:'Paid in full',priceMinor:159000,billingFrequency:'PAID_IN_FULL',payments:null,termMonths:12,downPaymentMinor:null,checkoutEnabled:true}]};
const planRow={...itemRow,kind:'MEMBERSHIP_PLAN',name:'Kids Unlimited',content:stored,deliveries:[{schoolId:school,programId:null,membershipPlanId:planId,agreementVersionId:null,curriculumId:null,sopId:null,brandingSchoolId:null,messageTemplateId:null,announcementId:null,socialPostId:null,creativeDesignId:null,aiTrainingItemId:null,aiSettingsSchoolId:null,leadFormId:null,monthlyGoalSchoolId:null,deliveredVersion:1,localChanged:false,status:'ACTIVE',state:'CURRENT'}]};

test('0747 membership plan items: the School CRM plan rules apply, with a group program item instead of a program',()=>{
 const create={operation:'CREATE',kind:'MEMBERSHIP_PLAN',mode:'STARTING_POINT',sendToNewLocations:true,content:planInput,schoolIds:'ALL'};
 const ok=c.validateOrganizationCrmCommand(create);
 assert.equal(ok.content.programItemId,programItem);assert.equal(ok.content.paymentOptions.length,2);
 assert.equal(c.validateOrganizationCrmCommand({operation:'UPDATE',itemId:item,expectedRevision:1,content:planInput}).content.planCode,'KIDS-UNLIMITED');
 for(const bad of [{...planInput,planCode:'bad code'},{...planInput,programId:program},{...planInput,paymentOptions:[]},{...planInput,currency:'usd'},
   {...planInput,paymentOptions:[option('Q',100,'QUARTERLY')]},{...planInput,programItemId:'x'},{...planInput,paymentOptions:[option('A',1),option('a',2)]}])
  assert.throws(()=>c.validateOrganizationCrmCommand({...create,content:bad}),undefined,JSON.stringify(bad).slice(0,60));
 const home={organizationId:org,organizationName:'Demo Group',locations:[],items:[itemRow,planRow]};
 const read=c.verifyOrganizationCrm(home,org);
 assert.equal(read.items[1].kind,'MEMBERSHIP_PLAN');assert.equal(read.items[1].content.paymentOptions[1].termMonths,12);
 assert.equal(read.items[1].deliveries[0].membershipPlanId,planId);
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...planRow,deliveries:[{...planRow.deliveries[0],programId:program}]}]},org));
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...planRow,content:{...stored,paymentOptions:[{...stored.paymentOptions[0],optionNo:2}]}}]},org));
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...planRow,content:{...stored,secret:1}}]},org));
 const plans=c.verifySchoolOrganizationMembershipPlans({plans:[{planId,itemId:item,mode:'LOCKED',deliveredVersion:1,latestVersion:2,localChanged:false,newerVersion:false}]});
 assert.equal(plans.plans[0].planId,planId);
 assert.throws(()=>c.verifySchoolOrganizationMembershipPlans({plans:[{planId,itemId:item,mode:'LOCKED'}]}));
});

test('0747 School CRM plan routes use the plan permission and one definer call each',async()=>{
 const scope={organizationId:org,schoolId:school,principalId:randomUUID()};
 const db={resolveAuthorizedScope:async(subject,s,perm)=>{assert.equal(perm,'billing.membership_plan.manage');return scope;}};
 const context=await organizationCrmContext(db,'subj',org,school,randomUUID(),'billing.membership_plan.manage');
 const sql=[];const client={query:async(text,args)=>{sql.push([text,args]);
  if(/read_school_organization_membership_plans/.test(text))return {rows:[{data:{plans:[]}}]};
  if(/take_organization_membership_plan_update/.test(text))return {rows:[{data:{schoolId:school,result:'UPDATED',membershipPlanId:planId}}]};return {rows:[]};}};
 const service=new OrganizationCrmService({withTenantTransaction:async(ctx,work)=>work(client),withTenantReadOnlyTransaction:async(ctx,work)=>work(client)});
 assert.deepEqual(await service.schoolPlans(context),{plans:[]});
 assert.equal((await service.takePlanUpdate(context,planId)).membershipPlanId,planId);
 const call=sql.find(([t])=>/take_organization_membership_plan_update/.test(t));assert.deepEqual(call[1].slice(0,2),['subj',planId]);
 const code=(message,sql)=>{try{translateOrganizationCrmError(Object.assign(new Error(message),{code:sql}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('ORGANIZATION_CRM_PLAN_UNAVAILABLE','22023'),[409,'ORGANIZATION_CRM_PLAN_UNAVAILABLE']);
});

const versionId=randomUUID();
const agreement={texts:{en:{title:'Membership agreement',body:'Line one.\nLine two.'},es:{title:'Acuerdo',body:'Texto.'}}};
const agreementRow={...itemRow,kind:'MEMBERSHIP_AGREEMENT',mode:'LOCKED',name:'Membership agreement',content:agreement,
 deliveries:[{schoolId:school,programId:null,membershipPlanId:null,agreementVersionId:versionId,curriculumId:null,sopId:null,brandingSchoolId:null,messageTemplateId:null,announcementId:null,socialPostId:null,creativeDesignId:null,aiTrainingItemId:null,aiSettingsSchoolId:null,leadFormId:null,monthlyGoalSchoolId:null,deliveredVersion:1,localChanged:false,status:'ACTIVE',state:'CURRENT'}]};

test('0748 agreement items: English required, the 0463 title and body limits, Korean and Spanish optional',()=>{
 const create={operation:'CREATE',kind:'MEMBERSHIP_AGREEMENT',mode:'LOCKED',sendToNewLocations:true,content:agreement,schoolIds:'ALL'};
 assert.deepEqual(c.validateOrganizationCrmCommand(create),create);
 assert.deepEqual(c.validateOrganizationCrmCommand({operation:'UPDATE',itemId:item,expectedRevision:1,content:agreement}).content,agreement);
 for(const bad of [{texts:{es:agreement.texts.es}},{texts:{en:{title:'',body:'x'}}},{texts:{en:{title:'<b>',body:'x'}}},{texts:{en:{title:' a',body:'x'}}},
   {texts:{en:{title:'a',body:'x\u0001'}}},{texts:{en:{title:'a',body:''}}},{texts:{en:{title:'a',body:'x'},fr:{title:'a',body:'x'}}},
   {texts:{en:{title:'a',body:'x',extra:1}}},{...agreement,extra:1},{texts:{en:{title:'a'.repeat(201),body:'x'}}},{texts:{en:{title:'a',body:'x'.repeat(50001)}}}])
  assert.throws(()=>c.validateOrganizationCrmCommand({...create,content:bad}),undefined,JSON.stringify(bad).slice(0,60));
 const home={organizationId:org,organizationName:'Demo Group',locations:[],items:[itemRow,agreementRow]};
 const read=c.verifyOrganizationCrm(home,org);
 assert.equal(read.items[1].kind,'MEMBERSHIP_AGREEMENT');assert.equal(read.items[1].deliveries[0].agreementVersionId,versionId);
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...agreementRow,deliveries:[{...agreementRow.deliveries[0],programId:program}]}]},org));
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...agreementRow,content:{texts:{}}}]},org));
 const r=c.verifySchoolOrganizationAgreement({agreement:{itemId:item,mode:'STARTING_POINT',agreementVersionId:versionId,deliveredVersion:1,latestVersion:2,localChanged:true,newerVersion:true}});
 assert.equal(r.agreement.newerVersion,true);
 assert.deepEqual(c.verifySchoolOrganizationAgreement({agreement:null}),{agreement:null});
 assert.throws(()=>c.verifySchoolOrganizationAgreement({agreement:{itemId:item}}));
});

test('0748 School CRM agreement routes use the agreement permission, their own command marker and one definer call each',async()=>{
 const scope={organizationId:org,schoolId:school,principalId:randomUUID()};
 const db={resolveAuthorizedScope:async(subject,s,perm)=>{assert.equal(perm,'membership.agreement.manage');return scope;}};
 const context=await organizationCrmContext(db,'subj',org,school,randomUUID(),'membership.agreement.manage');
 const sql=[];const client={query:async(text,args)=>{sql.push([text,args]);
  if(/read_school_organization_agreement/.test(text))return {rows:[{data:{agreement:null}}]};
  if(/take_organization_agreement_update/.test(text))return {rows:[{data:{schoolId:school,result:'UPDATED',agreementVersionId:versionId}}]};return {rows:[]};}};
 const service=new OrganizationCrmService({withTenantTransaction:async(ctx,work)=>work(client),withTenantReadOnlyTransaction:async(ctx,work)=>work(client)});
 assert.deepEqual(await service.schoolAgreement(context),{agreement:null});
 assert.equal((await service.takeAgreementUpdate(context,item)).agreementVersionId,versionId);
 const call=sql.find(([t])=>/take_organization_agreement_update/.test(t));assert.deepEqual(call[1].slice(0,2),['subj',item]);
 const code=(message,sql)=>{try{translateOrganizationCrmError(Object.assign(new Error(message),{code:sql}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('ORGANIZATION_CRM_AGREEMENT_UNAVAILABLE','22023'),[409,'ORGANIZATION_CRM_AGREEMENT_UNAVAILABLE']);
 const saved={...process.env};process.env.HON_WEB_ORIGIN='https://hon.example';
 try{
  const g=new OrganizationAgreementTakeUpdateHumanUiGuard();
  const ctx=h=>({switchToHttp:()=>({getRequest:()=>({method:'POST',...h})})});
  assert.throws(()=>g.canActivate(ctx({headers:{origin:'https://hon.example','content-type':'application/json','x-hon-human-command':c.ORGANIZATION_PLAN_TAKE_UPDATE_COMMAND}})));
 }finally{process.env=saved;}
 assert.ok(SchoolOrganizationAgreementController);
});

const curriculum=randomUUID(),k1=randomUUID(),k2=randomUUID();
const chart={name:'Kids Karate',ranks:[{key:k1,name:'White',color:null,classes:0,days:0},{key:k2,name:'Yellow',color:'#FFD700',classes:20,days:30}]};
const chartRow={...itemRow,kind:'RANK_CHART',mode:'LOCKED',name:'Kids Karate',content:chart,
 deliveries:[{schoolId:school,programId:null,membershipPlanId:null,agreementVersionId:null,curriculumId:curriculum,sopId:null,brandingSchoolId:null,messageTemplateId:null,announcementId:null,socialPostId:null,creativeDesignId:null,aiTrainingItemId:null,aiSettingsSchoolId:null,leadFormId:null,monthlyGoalSchoolId:null,deliveredVersion:1,localChanged:false,status:'ACTIVE',state:'CURRENT'}]};

test('0749 belt chart items: the 0622 rank setup limits, stable belt keys, unique belt names and keys',()=>{
 const create={operation:'CREATE',kind:'RANK_CHART',mode:'LOCKED',sendToNewLocations:true,content:chart,schoolIds:'ALL'};
 assert.deepEqual(c.validateOrganizationCrmCommand(create).content,chart);
 assert.equal(c.validateOrganizationCrmCommand({...create,content:{...chart,ranks:[{...chart.ranks[0],color:'#ffd700'}]}}).content.ranks[0].color,'#FFD700');
 assert.deepEqual(c.validateOrganizationCrmCommand({operation:'UPDATE',itemId:item,expectedRevision:1,content:chart}).content,chart);
 const belt=chart.ranks[0];
 for(const bad of [{...chart,name:''},{...chart,name:'a'.repeat(121)},{...chart,name:'<b>'},{...chart,ranks:[]},{...chart,extra:1},
   {...chart,ranks:Array.from({length:61},(_,i)=>({...belt,key:randomUUID(),name:'B'+i}))},{...chart,ranks:[belt,{...chart.ranks[1],name:'WHITE'}]},
   {...chart,ranks:[belt,{...chart.ranks[1],key:k1}]},{...chart,ranks:[{...belt,color:'red'}]},{...chart,ranks:[{...belt,classes:2001}]},
   {...chart,ranks:[{...belt,days:3651}]},{...chart,ranks:[{...belt,days:1.5}]},{...chart,ranks:[{...belt,key:'x'}]},{...chart,ranks:[{...belt,extra:1}]}])
  assert.throws(()=>c.validateOrganizationCrmCommand({...create,content:bad}),undefined,JSON.stringify(bad).slice(0,80));
 const home={organizationId:org,organizationName:'Demo Group',locations:[],items:[itemRow,chartRow]};
 const read=c.verifyOrganizationCrm(home,org);
 assert.equal(read.items[1].kind,'RANK_CHART');assert.equal(read.items[1].deliveries[0].curriculumId,curriculum);
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...chartRow,deliveries:[{...chartRow.deliveries[0],programId:program}]}]},org));
 assert.equal(c.verifyOrganizationCrmCommandResult({operation:'CREATE',item:chartRow,locations:[{schoolId:school,result:'SKIPPED',reason:'RANK_IN_USE'},{schoolId:school,result:'CREATED',curriculumId:curriculum}],replayed:false},'CREATE').locations[1].curriculumId,curriculum);
 const r=c.verifySchoolOrganizationRankCharts({rankCharts:[{curriculumId:curriculum,itemId:item,mode:'STARTING_POINT',deliveredVersion:1,latestVersion:2,localChanged:true,newerVersion:true}]});
 assert.equal(r.rankCharts[0].newerVersion,true);
 assert.throws(()=>c.verifySchoolOrganizationRankCharts({rankCharts:[{curriculumId:curriculum}]}));
});

test('0749 School CRM belt chart routes use curriculum.manage, their own command marker and one definer call each; Locked rank setup edits say ORGANIZATION_LOCKED',async()=>{
 const scope={organizationId:org,schoolId:school,principalId:randomUUID()};
 const db={resolveAuthorizedScope:async(subject,s,perm)=>{assert.equal(perm,'curriculum.manage');return scope;}};
 const context=await organizationCrmContext(db,'subj',org,school,randomUUID(),'curriculum.manage');
 const sql=[];const client={query:async(text,args)=>{sql.push([text,args]);
  if(/read_school_organization_rank_charts/.test(text))return {rows:[{data:{rankCharts:[]}}]};
  if(/take_organization_rank_chart_update/.test(text))return {rows:[{data:{schoolId:school,result:'UPDATED',curriculumId:curriculum}}]};return {rows:[]};}};
 const service=new OrganizationCrmService({withTenantTransaction:async(ctx,work)=>work(client),withTenantReadOnlyTransaction:async(ctx,work)=>work(client)});
 assert.deepEqual(await service.schoolRankCharts(context),{rankCharts:[]});
 assert.equal((await service.takeRankChartUpdate(context,curriculum)).curriculumId,curriculum);
 const call=sql.find(([t])=>/take_organization_rank_chart_update/.test(t));assert.deepEqual(call[1].slice(0,2),['subj',curriculum]);
 const code=(message,sql)=>{try{translateOrganizationCrmError(Object.assign(new Error(message),{code:sql}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('ORGANIZATION_CRM_RANK_IN_USE','55000'),[409,'ORGANIZATION_CRM_RANK_IN_USE']);
 assert.deepEqual(code('ORGANIZATION_CRM_RANK_CHART_UNAVAILABLE','22023'),[409,'ORGANIZATION_CRM_RANK_CHART_UNAVAILABLE']);
 const {rankSetupDatabaseError}=require('../dist/curriculum/rank-setup.service.js');
 const rs=(message,sql)=>{try{rankSetupDatabaseError(Object.assign(new Error(message),{code:sql}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(rs('ORGANIZATION_LOCKED','42501'),[409,'ORGANIZATION_LOCKED']);
 assert.deepEqual(rs('CURRICULUM_FORBIDDEN','42501'),[403,'RANK_SETUP_FORBIDDEN']);
 const saved={...process.env};process.env.HON_WEB_ORIGIN='https://hon.example';
 try{
  const g=new OrganizationRankChartTakeUpdateHumanUiGuard();
  const ctx=h=>({switchToHttp:()=>({getRequest:()=>({method:'POST',...h})})});
  assert.throws(()=>g.canActivate(ctx({headers:{origin:'https://hon.example','content-type':'application/json','x-hon-human-command':c.ORGANIZATION_AGREEMENT_TAKE_UPDATE_COMMAND}})));
 }finally{process.env=saved;}
 assert.ok(SchoolOrganizationRankChartsController);
});

test('0750 group staff commands are closed shapes; staff answers are verified; one definer call each with their own command marker',async()=>{
 const {OrganizationCrmStaffHumanUiGuard}=require('../dist/organization-crm/organization-crm.controller.js');
 const p=randomUUID(),r=randomUUID(),g=randomUUID(),reg=randomUUID();
 assert.deepEqual(c.validateOrganizationCrmStaffCommand({operation:'ASSIGN',principalId:p.toUpperCase(),schoolId:school,roleId:r}),{operation:'ASSIGN',principalId:p,schoolId:school,roleId:r});
 assert.deepEqual(c.validateOrganizationCrmStaffCommand({operation:'REGION_CREATE',name:'South Bay',schoolIds:[school,school]}).schoolIds,[school]);
 for(const bad of [{operation:'ASSIGN',principalId:p,schoolId:school},{operation:'ASSIGN',principalId:p,schoolId:school,roleId:r,extra:1},{operation:'END_GRANT',grantId:'x'},
   {operation:'REGION_CREATE',name:' South',schoolIds:[school]},{operation:'REGION_CREATE',name:'<b>',schoolIds:[school]},{operation:'REGION_CREATE',name:'S',schoolIds:[]},
   {operation:'REGION_UPDATE',regionId:reg,expectedVersion:0,name:'S',schoolIds:[school]},{operation:'MANAGER_ADD',regionId:reg},{operation:'GRANT_OWNER',principalId:p}])
  assert.throws(()=>c.validateOrganizationCrmStaffCommand(bad));
 const staff={locations:[{schoolId:school,name:'Downtown'}],people:[{principalId:p,name:'Ana',email:'ana@example.invalid',grants:[{grantId:g,schoolId:school,roleId:r,roleName:'Front desk',owner:false,regional:false}]}],
  roles:[{schoolId:school,roleId:r,roleName:'Front desk'}],regions:[{regionId:reg,name:'South Bay',version:1,schoolIds:[school],managers:[]}]};
 assert.equal(c.verifyOrganizationCrmStaff(staff).people[0].grants[0].roleName,'Front desk');
 assert.throws(()=>c.verifyOrganizationCrmStaff({...staff,secret:1}));
 assert.throws(()=>c.verifyOrganizationCrmStaff({...staff,people:[{...staff.people[0],grants:[{...staff.people[0].grants[0],owner:'no'}]}]}));
 const scope={organizationId:org,schoolId:school,principalId:randomUUID()};
 const context=await organizationCrmContext({resolveAuthorizedScope:async()=>scope},'subj',org,school,randomUUID());
 const sql=[];const client={query:async(text,args)=>{sql.push([text,args]);
  if(/read_organization_crm_staff/.test(text))return {rows:[{data:staff}]};
  if(/manage_organization_crm_staff/.test(text))return {rows:[{data:{operation:'END_GRANT',entityId:g,staff,replayed:false}}]};return {rows:[]};}};
 const service=new OrganizationCrmService({withTenantTransaction:async(ctx,work)=>work(client),withTenantReadOnlyTransaction:async(ctx,work)=>work(client)});
 assert.equal((await service.staff(context)).regions[0].name,'South Bay');
 assert.equal((await service.staffCommand(context,{operation:'END_GRANT',grantId:g})).entityId,g);
 const call=sql.find(([t])=>/manage_organization_crm_staff/.test(t));assert.deepEqual(JSON.parse(call[1][1]),{operation:'END_GRANT',grantId:g});
 await assert.rejects(service.staffCommand(context,{operation:'ASSIGN',principalId:p,schoolId:school,roleId:r}));
 const code=(message,s)=>{try{translateOrganizationCrmError(Object.assign(new Error(message),{code:s}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('ORGANIZATION_CRM_STAFF_EXISTS','23505'),[409,'ORGANIZATION_CRM_STAFF_EXISTS']);
 assert.deepEqual(code('ORGANIZATION_CRM_STAFF_GONE','P0002'),[404,'ORGANIZATION_CRM_STAFF_GONE']);
 assert.deepEqual(code('ORGANIZATION_CRM_STAFF_INVALID','22023'),[400,'ORGANIZATION_CRM_STAFF_INVALID']);
 assert.deepEqual(code('could not obtain lock on relation','55P03'),[409,'ORGANIZATION_CRM_BUSY']);
 const saved={...process.env};process.env.HON_WEB_ORIGIN='https://hon.example';
 try{
  const guard=new OrganizationCrmStaffHumanUiGuard();
  const ctx=h=>({switchToHttp:()=>({getRequest:()=>({method:'POST',...h})})});
  assert.throws(()=>guard.canActivate(ctx({headers:{origin:'https://hon.example','content-type':'application/json','x-hon-human-command':c.ORGANIZATION_CRM_COMMAND}})));
 }finally{process.env=saved;}
 assert.equal(c.ORGANIZATION_CRM_STAFF_COMMAND,'organization-crm.staff');
});

test('0751 SOPs: School CRM and HON Staff app reads, the SOP command, acknowledging and the group view are verified and mapped', async()=>{
 const sopId=randomUUID(),item=randomUUID(),p=randomUUID(),at='2026-12-05T21:00:00.000Z';
 const summary={sopId,title:'Closing checklist',category:'Front desk',status:'ACTIVE',version:2,revision:2,updatedAt:at,acknowledgedAt:null,organization:{itemId:item,mode:'LOCKED'}};
 assert.equal(c.verifySchoolSopList({canManage:false,sops:[summary]}).sops[0].title,'Closing checklist');
 assert.equal(c.verifySchoolSopList({canManage:true,sops:[{...summary,staffCount:3,acknowledgedCount:1}]}).sops[0].acknowledgedCount,1);
 assert.throws(()=>c.verifySchoolSopList({canManage:false,sops:[{...summary,body:'x'}]}),'the list never carries text');
 assert.throws(()=>c.verifySchoolSopList({canManage:false,sops:[{...summary,status:'GONE'}]}));
 const detail={...summary,body:'Lock the doors.',staffCount:1,acknowledgedCount:0,staff:[{principalId:p,name:'Ana',acknowledgedAt:null}]};
 assert.equal(c.verifySchoolSopRead({canManage:true,sop:detail}).sop.staff[0].name,'Ana');
 assert.throws(()=>c.verifySchoolSopRead({canManage:true,sop:{...detail,staff:[{principalId:p,name:'Ana'}]}}));
 for(const bad of [{operation:'CREATE',title:'',category:'X',body:'y'},{operation:'CREATE',title:'T',category:'X',body:' '},{operation:'CREATE',title:'T\u0007',category:'X',body:'y'},
   {operation:'CREATE',title:'T',category:'X',body:'y',extra:1},{operation:'UPDATE',sopId:'nope',expectedRevision:1,title:'T',category:'X',body:'y'},{operation:'ARCHIVE',sopId,expectedRevision:0},{operation:'DELETE',sopId}])
  assert.throws(()=>c.validateSchoolSopCommand(bad),JSON.stringify(bad));
 assert.deepEqual(c.validateSchoolSopCommand({operation:'CREATE',title:' Closing ',category:'Desk',body:'a\nb'}),{operation:'CREATE',title:'Closing',category:'Desk',body:'a\nb'});
 assert.throws(()=>c.validateOrganizationCrmCommand({operation:'CREATE',kind:'SOP',mode:'STARTING_POINT',sendToNewLocations:false,schoolIds:'ALL',content:{title:'T',category:'C',body:'b'}}),'group SOPs are always locked');
 assert.equal(c.validateOrganizationCrmCommand({operation:'UPDATE',itemId:item,expectedRevision:1,content:{title:'T',category:'C',body:'b'}}).content.category,'C');
 assert.throws(()=>c.validateSchoolSopAcknowledgement({version:0}));
 const scope={organizationId:org,schoolId:school,principalId:randomUUID()};
 let permission;const context=await organizationCrmContext({resolveAuthorizedScope:async(s,sc,perm)=>{permission=perm;return scope;}},'subj',org,school,randomUUID(),'school.view');
 assert.equal(permission,'school.view');
 const progress={sops:[{itemId:item,name:'Safety rules',contentVersion:2,locations:[{schoolId:school,schoolName:'Downtown',sopId,version:2,deliveredVersion:2,staffCount:2,acknowledgedCount:1,notAcknowledged:[{principalId:p,name:'Ana'}]}]}]};
 const sql=[];const client={query:async(text,args)=>{sql.push([text,args]);
  if(/read_school_sops\(\$1,NULL\)/.test(text))return {rows:[{data:{canManage:false,sops:[summary]}}]};
  if(/read_school_sops/.test(text))return {rows:[{data:{canManage:false,sop:{...summary,body:'Lock the doors.'}}}]};
  if(/manage_school_sop/.test(text))return {rows:[{data:{operation:'ARCHIVE',sop:{...summary,status:'ARCHIVED'},replayed:false}}]};
  if(/acknowledge_school_sop/.test(text))return {rows:[{data:{sopId,version:2,acknowledgedAt:at,replayed:false}}]};
  if(/read_organization_crm_sops/.test(text))return {rows:[{data:progress}]};return {rows:[]};}};
 const service=new OrganizationCrmService({withTenantTransaction:async(ctx,work)=>work(client),withTenantReadOnlyTransaction:async(ctx,work)=>work(client)});
 assert.equal((await service.sops(context)).sops.length,1);
 assert.equal((await service.sop(context,sopId)).sop.body,'Lock the doors.');
 assert.equal((await service.sopCommand(context,{operation:'ARCHIVE',sopId,expectedRevision:2})).sop.status,'ARCHIVED');
 await assert.rejects(service.sopCommand(context,{operation:'RESTORE',sopId,expectedRevision:2}),'an answer for another operation is refused');
 assert.equal((await service.acknowledgeSop(context,sopId,2)).acknowledgedAt,at);
 await assert.rejects(service.acknowledgeSop(context,sopId,3),'an answer for another version is refused');
 assert.equal((await service.sopProgress(context)).sops[0].locations[0].notAcknowledged[0].name,'Ana');
 const ackCall=sql.find(([t])=>/acknowledge_school_sop/.test(t));assert.deepEqual(ackCall[1].slice(0,3),['subj',sopId,2]);
 const code=(message,s)=>{try{translateOrganizationCrmError(Object.assign(new Error(message),{code:s}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('SOP_INVALID','22023'),[400,'INVALID_SOP_INPUT']);
 assert.deepEqual(code('SOP_NOT_FOUND','P0002'),[404,'SOP_NOT_FOUND']);
 assert.deepEqual(code('SOP_VERSION_CONFLICT','40001'),[409,'VERSION_CONFLICT']);
 assert.deepEqual(code('SOP_NOT_CURRENT','40001'),[409,'SOP_NOT_CURRENT']);
 assert.deepEqual(code('SOP_TITLE_EXISTS','23505'),[409,'SOP_TITLE_EXISTS']);
 assert.deepEqual(code('SOP_KEY_REUSED','23505'),[409,'IDEMPOTENCY_KEY_REUSED']);
 assert.deepEqual(code('ORGANIZATION_LOCKED','42501'),[403,'ORGANIZATION_LOCKED']);
 assert.equal(c.SCHOOL_SOP_READ_COMMAND,'school.sop.read');assert.equal(c.SCHOOL_SOP_COMMAND,'school.sop');assert.equal(c.SCHOOL_SOP_ACKNOWLEDGE_COMMAND,'school.sop.acknowledge');
});

test('0752 brand kit, templates and announcements: closed content shapes, verified answers, School CRM badges and Take update', async()=>{
 const {OrganizationTemplateTakeUpdateHumanUiGuard,SchoolOrganizationMarketingController}=require('../dist/organization-crm/organization-crm.controller.js');
 const base={operation:'CREATE',sendToNewLocations:true,schoolIds:'ALL'};
 const brand={logoUrl:'https://cdn.example.com/logo.png',coverUrl:null,accentColor:'#aa0000'};
 assert.deepEqual(c.validateOrganizationCrmCommand({...base,kind:'BRAND_KIT',mode:'LOCKED',content:brand}).content,brand);
 for(const bad of [{...brand,accentColor:'#AA0000'},{...brand,logoUrl:'http://cdn.example.com/a.png'},{logoUrl:null,coverUrl:null,accentColor:null},{...brand,contactLine:null}])
  assert.throws(()=>c.validateOrganizationCrmCommand({...base,kind:'BRAND_KIT',mode:'LOCKED',content:bad}),JSON.stringify(bad));
 assert.throws(()=>c.validateOrganizationCrmCommand({...base,kind:'BRAND_KIT',mode:'STARTING_POINT',content:brand}),'brand kits are always locked');
 const sms={channel:'SMS',name:'Class reminder',emailSubject:null,body:'Hi {{first_name}}'};
 assert.equal(c.validateOrganizationCrmCommand({...base,kind:'MESSAGE_TEMPLATE',mode:'STARTING_POINT',content:sms}).mode,'STARTING_POINT');
 for(const bad of [{...sms,emailSubject:'S'},{...sms,channel:'EMAIL'},{...sms,body:'Hi {{nickname}}'},{...sms,body:'x'.repeat(1001)},{...sms,channel:'FAX'},{...sms,name:' x'}])
  assert.throws(()=>c.validateOrganizationCrmCommand({...base,kind:'MESSAGE_TEMPLATE',mode:'LOCKED',content:bad}),JSON.stringify(bad).slice(0,60));
 const news={title:'Closed Monday',body:'All locations closed.',phoneAlert:true};
 assert.equal(c.validateOrganizationCrmCommand({...base,sendToNewLocations:false,kind:'ANNOUNCEMENT',mode:'LOCKED',content:news}).content.phoneAlert,true);
 assert.throws(()=>c.validateOrganizationCrmCommand({...base,kind:'ANNOUNCEMENT',mode:'LOCKED',content:news}),'never to new locations');
 assert.throws(()=>c.validateOrganizationCrmCommand({...base,sendToNewLocations:false,kind:'ANNOUNCEMENT',mode:'LOCKED',content:{title:'T',body:'B'}}));
 assert.throws(()=>c.validateOrganizationCrmCommand({operation:'UPDATE',itemId:item,expectedRevision:1,content:news}),'announcements never change');
 assert.equal(c.validateOrganizationCrmCommand({operation:'UPDATE',itemId:item,expectedRevision:1,content:brand}).content.accentColor,'#aa0000');
 const tpl=randomUUID(),ann=randomUUID();
 const d={schoolId:school,programId:null,membershipPlanId:null,agreementVersionId:null,curriculumId:null,sopId:null,brandingSchoolId:null,messageTemplateId:tpl,announcementId:null,socialPostId:null,creativeDesignId:null,aiTrainingItemId:null,aiSettingsSchoolId:null,leadFormId:null,monthlyGoalSchoolId:null,deliveredVersion:1,localChanged:true,status:'ACTIVE',state:'CHANGED_LOCALLY'};
 const row={itemId:item,kind:'MESSAGE_TEMPLATE',mode:'STARTING_POINT',status:'ACTIVE',name:'Class reminder',contentVersion:1,revision:1,sendToNewLocations:true,content:sms,deliveries:[d]};
 const home={organizationId:org,organizationName:'Demo Group',locations:[],items:[row,{...row,kind:'BRAND_KIT',mode:'LOCKED',name:'Brand kit',content:brand,deliveries:[{...d,messageTemplateId:null,brandingSchoolId:school}]},
  {...row,kind:'ANNOUNCEMENT',mode:'LOCKED',sendToNewLocations:false,name:'Closed Monday',content:news,deliveries:[{...d,messageTemplateId:null,announcementId:ann}]}]};
 assert.deepEqual(c.verifyOrganizationCrm(home,org).items.map(i=>i.kind),['MESSAGE_TEMPLATE','BRAND_KIT','ANNOUNCEMENT']);
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...row,deliveries:[{...d,announcementId:ann}]}]},org),'one target only');
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...home.items[2],sendToNewLocations:true}]},org));
 assert.equal(c.verifyOrganizationCrmCommandResult({operation:'SEND',item:row,locations:[{schoolId:school,result:'SKIPPED',reason:'ANNOUNCEMENT_LIMIT'},{schoolId:school,result:'LINKED',messageTemplateId:tpl}],replayed:false},'SEND').locations[1].messageTemplateId,tpl);
 const marketing={branding:{itemId:item,mode:'LOCKED'},templates:[{templateId:tpl,itemId:item,mode:'STARTING_POINT',deliveredVersion:1,latestVersion:2,localChanged:true,newerVersion:true}],announcements:[{announcementId:ann,itemId:item}],posts:[],designs:[]};
 assert.equal(c.verifySchoolOrganizationMarketing(marketing).templates[0].newerVersion,true);
 assert.throws(()=>c.verifySchoolOrganizationMarketing({...marketing,branding:{itemId:item,mode:'STARTING_POINT'}}));
 assert.throws(()=>c.verifySchoolOrganizationMarketing({...marketing,extra:1}));
 const scope={organizationId:org,schoolId:school,principalId:randomUUID()};
 const perms=[];const db={resolveAuthorizedScope:async(s,sc,perm)=>{perms.push(perm);return scope;}};
 const readCtx=await organizationCrmContext(db,'subj',org,school,'','school.view'),takeCtx=await organizationCrmContext(db,'subj',org,school,randomUUID(),'communication.template.manage');
 assert.deepEqual(perms,['school.view','communication.template.manage']);
 const sql=[];const client={query:async(text,args)=>{sql.push([text,args]);
  if(/read_school_organization_marketing/.test(text))return {rows:[{data:marketing}]};
  if(/take_organization_template_update/.test(text))return {rows:[{data:{schoolId:school,result:'UPDATED',messageTemplateId:tpl}}]};return {rows:[]};}};
 const service=new OrganizationCrmService({withTenantTransaction:async(ctx,work)=>work(client),withTenantReadOnlyTransaction:async(ctx,work)=>work(client)});
 assert.equal((await service.schoolMarketing(readCtx)).branding.mode,'LOCKED');
 assert.equal((await service.takeTemplateUpdate(takeCtx,tpl)).messageTemplateId,tpl);
 const call=sql.find(([t])=>/take_organization_template_update/.test(t));assert.deepEqual(call[1].slice(0,2),['subj',tpl]);
 const code=(message,s)=>{try{translateOrganizationCrmError(Object.assign(new Error(message),{code:s}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('ORGANIZATION_CRM_TEMPLATE_NAME_EXISTS','23505'),[409,'ORGANIZATION_CRM_TEMPLATE_NAME_EXISTS']);
 assert.deepEqual(code('MESSAGE_TEMPLATE_FORBIDDEN','42501'),[403,'ORGANIZATION_CRM_FORBIDDEN']);
 const saved={...process.env};process.env.HON_WEB_ORIGIN='https://hon.example';
 try{
  const g=new OrganizationTemplateTakeUpdateHumanUiGuard();
  const ctx=h=>({switchToHttp:()=>({getRequest:()=>({method:'POST',...h})})});
  assert.throws(()=>g.canActivate(ctx({headers:{origin:'https://hon.example','content-type':'application/json','x-hon-human-command':c.ORGANIZATION_RANK_CHART_TAKE_UPDATE_COMMAND}})));
 }finally{process.env=saved;}
 assert.ok(SchoolOrganizationMarketingController);
 assert.equal(c.ORGANIZATION_TEMPLATE_TAKE_UPDATE_COMMAND,'organization-crm.message-template.take-update');
});

test('0753 social posts and designs: closed shapes, verified answers, School CRM posts/designs and design Take update', async()=>{
 const {OrganizationDesignTakeUpdateHumanUiGuard}=require('../dist/organization-crm/organization-crm.controller.js');
 const base={operation:'CREATE',sendToNewLocations:false,schoolIds:'ALL'};
 const post={text:'Free trial week!',linkUrl:'https://example.com/trial',publish:'NOW',suggestedBoost:{budgetCents:5000,days:7}};
 assert.deepEqual(c.validateOrganizationCrmCommand({...base,kind:'SOCIAL_POST',mode:'STARTING_POINT',content:post}).content,post);
 for(const bad of [{...post,text:''},{...post,text:'x'.repeat(2201)},{...post,text:'a\u0007'},{...post,linkUrl:'http://example.com'},{...post,publish:'LATER'},
   {...post,suggestedBoost:{budgetCents:99,days:1}},{...post,suggestedBoost:{budgetCents:5000,days:32}},{...post,suggestedBoost:{budgetCents:50.5,days:3}},{text:'x',linkUrl:null,publish:'NOW'}])
  assert.throws(()=>c.validateOrganizationCrmCommand({...base,kind:'SOCIAL_POST',mode:'STARTING_POINT',content:bad}),JSON.stringify(bad).slice(0,60));
 assert.throws(()=>c.validateOrganizationCrmCommand({...base,kind:'SOCIAL_POST',mode:'LOCKED',content:post}),'posts are always a starting point');
 assert.throws(()=>c.validateOrganizationCrmCommand({...base,sendToNewLocations:true,kind:'SOCIAL_POST',mode:'STARTING_POINT',content:post}),'never to new locations');
 assert.throws(()=>c.validateOrganizationCrmCommand({operation:'UPDATE',itemId:item,expectedRevision:1,content:post}),'posts never change');
 const src={sourceSchoolId:school,sourceDesignId:randomUUID()};
 assert.deepEqual(c.validateOrganizationCrmCommand({...base,kind:'CREATIVE_DESIGN',mode:'LOCKED',sendToNewLocations:true,content:src}).content,src);
 assert.deepEqual(c.validateOrganizationCrmCommand({operation:'UPDATE',itemId:item,expectedRevision:1,content:src}).content,src);
 assert.throws(()=>c.validateOrganizationCrmCommand({...base,kind:'CREATIVE_DESIGN',mode:'LOCKED',content:{...src,name:'x'}}));
 const postId=randomUUID(),designId=randomUUID();
 const d={schoolId:school,programId:null,membershipPlanId:null,agreementVersionId:null,curriculumId:null,sopId:null,brandingSchoolId:null,messageTemplateId:null,announcementId:null,socialPostId:postId,creativeDesignId:null,aiTrainingItemId:null,aiSettingsSchoolId:null,leadFormId:null,monthlyGoalSchoolId:null,deliveredVersion:1,localChanged:false,status:'ACTIVE',state:'CURRENT'};
 const postRow={itemId:item,kind:'SOCIAL_POST',mode:'STARTING_POINT',status:'ACTIVE',name:'Free trial week!',contentVersion:1,revision:1,sendToNewLocations:false,content:post,deliveries:[d]};
 const designRow={...postRow,kind:'CREATIVE_DESIGN',mode:'LOCKED',sendToNewLocations:true,name:'Open house flyer',content:{...src,name:'Open house flyer',sizeCode:'FLYER_LETTER',photoCount:2},deliveries:[{...d,socialPostId:null,creativeDesignId:designId}]};
 const home={organizationId:org,organizationName:'Demo Group',locations:[],items:[postRow,designRow]};
 assert.deepEqual(c.verifyOrganizationCrm(home,org).items.map(i=>i.kind),['SOCIAL_POST','CREATIVE_DESIGN']);
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...postRow,mode:'LOCKED'}]},org));
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...designRow,content:{...designRow.content,document:{}}}]},org),'the document never comes to Organization CRM');
 assert.equal(c.verifyOrganizationCrmCommandResult({operation:'CREATE',item:postRow,locations:[{schoolId:school,result:'SKIPPED',reason:'NO_SOCIAL_ACCOUNT'},{schoolId:school,result:'CREATED',socialPostId:postId}],replayed:false},'CREATE').locations[1].socialPostId,postId);
 const marketing={branding:null,templates:[],announcements:[],posts:[{postId,itemId:item,publish:'NOW',suggestedBoost:{budgetCents:5000,days:7}}],
  designs:[{designId,itemId:item,mode:'STARTING_POINT',deliveredVersion:1,latestVersion:2,localChanged:true,newerVersion:true}]};
 const m=c.verifySchoolOrganizationMarketing(marketing);assert.equal(m.posts[0].suggestedBoost.days,7);assert.equal(m.designs[0].newerVersion,true);
 assert.throws(()=>c.verifySchoolOrganizationMarketing({...marketing,posts:[{...marketing.posts[0],publish:'LATER'}]}));
 const scope={organizationId:org,schoolId:school,principalId:randomUUID()};
 const perms=[];const db={resolveAuthorizedScope:async(s,sc,perm)=>{perms.push(perm);return scope;}};
 const takeCtx=await organizationCrmContext(db,'subj',org,school,randomUUID(),'creative.design.manage');
 assert.deepEqual(perms,['creative.design.manage']);
 const sql=[];const client={query:async(text,args)=>{sql.push([text,args]);
  if(/take_organization_design_update/.test(text))return {rows:[{data:{schoolId:school,result:'UPDATED',creativeDesignId:designId}}]};return {rows:[]};}};
 const service=new OrganizationCrmService({withTenantTransaction:async(ctx,work)=>work(client),withTenantReadOnlyTransaction:async(ctx,work)=>work(client)});
 assert.equal((await service.takeDesignUpdate(takeCtx,designId)).creativeDesignId,designId);
 assert.deepEqual(sql.find(([t])=>/take_organization_design_update/.test(t))[1].slice(0,2),['subj',designId]);
 const code=(message,s)=>{try{translateOrganizationCrmError(Object.assign(new Error(message),{code:s}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('ORGANIZATION_CRM_DESIGN_UNAVAILABLE','22023'),[409,'ORGANIZATION_CRM_DESIGN_UNAVAILABLE']);
 assert.deepEqual(code('CREATIVE_DESIGN_FORBIDDEN','42501'),[403,'ORGANIZATION_CRM_FORBIDDEN']);
 const saved={...process.env};process.env.HON_WEB_ORIGIN='https://hon.example';
 try{
  const g=new OrganizationDesignTakeUpdateHumanUiGuard();
  const ctx=h=>({switchToHttp:()=>({getRequest:()=>({method:'POST',...h})})});
  assert.throws(()=>g.canActivate(ctx({headers:{origin:'https://hon.example','content-type':'application/json','x-hon-human-command':c.ORGANIZATION_TEMPLATE_TAKE_UPDATE_COMMAND}})));
 }finally{process.env=saved;}
 assert.equal(c.ORGANIZATION_DESIGN_TAKE_UPDATE_COMMAND,'organization-crm.creative-design.take-update');
});

test('0754 AI team and lead forms: closed shapes, verified answers, School CRM read and AI Take update', async()=>{
 const {OrganizationAiTakeUpdateHumanUiGuard,SchoolOrganizationAiController}=require('../dist/organization-crm/organization-crm.controller.js');
 const base={operation:'CREATE',sendToNewLocations:true,schoolIds:'ALL'};
 const card={kind:'FAQ',title:'Trial class',question:'Do you offer a free trial?',body:'Yes, the first class is free.',staffNote:null};
 assert.deepEqual(c.validateOrganizationCrmCommand({...base,kind:'AI_TRAINING',mode:'LOCKED',content:card}).content,card);
 for(const bad of [{...card,question:null},{...card,kind:'INSTRUCTION'},{...card,staffNote:'only coaching'},{...card,title:' x'},{...card,body:'x'.repeat(8001)},{...card,kind:'DOCUMENT'},{...card,extra:1}])
  assert.throws(()=>c.validateOrganizationCrmCommand({...base,kind:'AI_TRAINING',mode:'LOCKED',content:bad}),JSON.stringify(bad).slice(0,60));
 const rules={handoffWords:['human','refund'],afterHoursText:null,smsMaxChars:500,chatMaxChars:900,languages:['en']};
 assert.deepEqual(c.validateOrganizationCrmCommand({...base,kind:'AI_REPLY_SETTINGS',mode:'STARTING_POINT',content:rules}).content,rules);
 for(const bad of [{...rules,handoffWords:['Human']},{...rules,handoffWords:['a','a']},{...rules,smsMaxChars:159},{...rules,chatMaxChars:1601},{...rules,languages:[]},{...rules,languages:['fr']},{...rules,enabled:true},{...rules,modes:{}}])
  assert.throws(()=>c.validateOrganizationCrmCommand({...base,kind:'AI_REPLY_SETTINGS',mode:'STARTING_POINT',content:bad}),JSON.stringify(bad).slice(0,60));
 const form={title:'Free trial sign-up',description:'',optionalFields:['ageBand']};
 assert.deepEqual(c.validateOrganizationCrmCommand({...base,kind:'LEAD_FORM',mode:'STARTING_POINT',content:form}).content,form);
 assert.throws(()=>c.validateOrganizationCrmCommand({...base,kind:'LEAD_FORM',mode:'LOCKED',content:form}),'lead forms are always a starting point');
 assert.throws(()=>c.validateOrganizationCrmCommand({operation:'UPDATE',itemId:item,expectedRevision:1,content:form}),'lead forms never change');
 assert.deepEqual(c.validateOrganizationCrmCommand({operation:'UPDATE',itemId:item,expectedRevision:1,content:rules}).content,rules);
 assert.deepEqual(c.validateOrganizationCrmCommand({operation:'UPDATE',itemId:item,expectedRevision:1,content:card}).content,card);
 const trainingId=randomUUID(),formId=randomUUID();
 const d={schoolId:school,programId:null,membershipPlanId:null,agreementVersionId:null,curriculumId:null,sopId:null,brandingSchoolId:null,messageTemplateId:null,announcementId:null,socialPostId:null,creativeDesignId:null,aiTrainingItemId:trainingId,aiSettingsSchoolId:null,leadFormId:null,monthlyGoalSchoolId:null,deliveredVersion:1,localChanged:false,status:'ACTIVE',state:'CURRENT'};
 const cardRow={itemId:item,kind:'AI_TRAINING',mode:'LOCKED',status:'ACTIVE',name:'Trial class',contentVersion:1,revision:1,sendToNewLocations:true,content:card,deliveries:[d]};
 const rulesRow={...cardRow,kind:'AI_REPLY_SETTINGS',mode:'STARTING_POINT',name:'AI reply rules',content:rules,deliveries:[{...d,aiTrainingItemId:null,aiSettingsSchoolId:school}]};
 const formRow={...cardRow,kind:'LEAD_FORM',mode:'STARTING_POINT',name:'Free trial sign-up',content:form,deliveries:[{...d,aiTrainingItemId:null,leadFormId:formId}]};
 const home={organizationId:org,organizationName:'Demo Group',locations:[],items:[cardRow,rulesRow,formRow]};
 assert.deepEqual(c.verifyOrganizationCrm(home,org).items.map(i=>i.kind),['AI_TRAINING','AI_REPLY_SETTINGS','LEAD_FORM']);
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...formRow,mode:'LOCKED'}]},org));
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...cardRow,deliveries:[{...d,leadFormId:formId}]}]},org),'exactly one target per delivery');
 assert.throws(()=>c.verifyOrganizationCrm({...home,items:[{...cardRow,deliveries:[{...d,aiTrainingItemId:undefined}]}]},org));
 assert.equal(c.verifyOrganizationCrmCommandResult({operation:'CREATE',item:formRow,locations:[{schoolId:school,result:'SKIPPED',reason:'NO_PIPELINE'},{schoolId:school,result:'CREATED',leadFormId:formId}],replayed:false},'CREATE').locations[1].leadFormId,formId);
 const ai={settings:{itemId:item,mode:'LOCKED',localChanged:false,newerVersion:false},
  trainingItems:[{trainingItemId:trainingId,itemId:item,mode:'STARTING_POINT',deliveredVersion:1,latestVersion:2,localChanged:true,newerVersion:true}],leadForms:[{formId,itemId:item}]};
 assert.equal(c.verifySchoolOrganizationAi(ai).trainingItems[0].newerVersion,true);
 assert.equal(c.verifySchoolOrganizationAi({...ai,settings:null}).settings,null);
 assert.throws(()=>c.verifySchoolOrganizationAi({...ai,extra:1}));
 assert.throws(()=>c.verifySchoolOrganizationAi({...ai,leadForms:[{formId:'x',itemId:item}]}));
 const scope={organizationId:org,schoolId:school,principalId:randomUUID()};
 const perms=[];const db={resolveAuthorizedScope:async(s,sc,perm)=>{perms.push(perm);return scope;}};
 const takeCtx=await organizationCrmContext(db,'subj',org,school,randomUUID(),'conversation.ai.configure');
 assert.deepEqual(perms,['conversation.ai.configure']);
 const sql=[];const client={query:async(text,args)=>{sql.push([text,args]);
  if(/take_organization_ai_update/.test(text))return {rows:[{data:{schoolId:school,result:'UPDATED',aiTrainingItemId:trainingId}}]};
  if(/read_school_organization_ai/.test(text))return {rows:[{data:ai}]};return {rows:[]};}};
 const service=new OrganizationCrmService({withTenantTransaction:async(ctx,work)=>work(client),withTenantReadOnlyTransaction:async(ctx,work)=>work(client)});
 assert.equal((await service.takeAiUpdate(takeCtx,item)).aiTrainingItemId,trainingId);
 assert.deepEqual(sql.find(([t])=>/take_organization_ai_update/.test(t))[1].slice(0,2),['subj',item]);
 assert.equal((await service.schoolAi(takeCtx)).leadForms[0].formId,formId);
 const code=(message,s)=>{try{translateOrganizationCrmError(Object.assign(new Error(message),{code:s}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('ORGANIZATION_CRM_AI_UNAVAILABLE','55000'),[409,'ORGANIZATION_CRM_AI_UNAVAILABLE']);
 assert.deepEqual(code('CONVERSATION_AI_FORBIDDEN','42501'),[403,'ORGANIZATION_CRM_FORBIDDEN']);
 assert.ok(SchoolOrganizationAiController);
 const saved={...process.env};process.env.HON_WEB_ORIGIN='https://hon.example';
 try{
  const g=new OrganizationAiTakeUpdateHumanUiGuard();
  const ctx=h=>({switchToHttp:()=>({getRequest:()=>({method:'POST',...h})})});
  assert.throws(()=>g.canActivate(ctx({headers:{origin:'https://hon.example','content-type':'application/json','x-hon-human-command':c.ORGANIZATION_DESIGN_TAKE_UPDATE_COMMAND}})));
 }finally{process.env=saved;}
 assert.equal(c.ORGANIZATION_AI_TAKE_UPDATE_COMMAND,'organization-crm.ai.take-update');
});

test('0755 student transfers: closed input, verified answers, routes and guards', async()=>{
 const ctl=require('../dist/organization-crm/organization-crm.controller.js');
 const west=randomUUID(),sp=randomUUID(),sp2=randomUUID(),tid=randomUUID();
 const input={fromSchoolId:school,studentProfileId:sp,toSchoolId:west,membership:'KEEP'};
 assert.deepEqual(c.validateOrganizationStudentTransfer(input),input);
 for(const bad of [{...input,extra:1},{...input,membership:'MOVE'},{...input,toSchoolId:school},{...input,studentProfileId:'x'},{fromSchoolId:school,studentProfileId:sp,toSchoolId:west}])
  assert.throws(()=>c.validateOrganizationStudentTransfer(bad),JSON.stringify(bad).slice(0,60));
 assert.deepEqual(c.validateOrganizationStudentSearch({schoolId:school,text:'mia'}),{schoolId:school,text:'mia'});
 for(const bad of [{schoolId:school},{schoolId:school,text:'x'.repeat(81)},{schoolId:school,text:'a\u0001'},{schoolId:'x',text:''}]) assert.throws(()=>c.validateOrganizationStudentSearch(bad));
 const summary={attendance:{classes:12,first:'2026-01-05',last:'2026-11-30'},belts:[{program:'Kids Karate',belt:'Yellow',on:'2026-06-01'}],
  achievements:[{name:'Perfect month',on:'2026-03-31'}],memberships:[{planCode:'KIDS-UNL',state:'ACTIVE',endsOn:'2027-11-01'}],
  beltsMoved:[{program:'Kids Karate',belt:'Yellow',result:'MOVED'},{program:'Weapons',belt:'Bo staff',result:'NOT_MATCHED'}]};
 const t={transferId:tid,fromSchoolId:school,toSchoolId:west,fromStudentProfileId:sp,toStudentProfileId:sp2,studentName:'Mia Lopez',membership:'KEEP',summary,createdAt:'2026-12-06T05:00:00.123+00:00'};
 assert.equal(c.verifyOrganizationStudentTransferResult({transfer:t,replayed:false},input).transfer.summary.beltsMoved[1].result,'NOT_MATCHED');
 assert.throws(()=>c.verifyOrganizationStudentTransferResult({transfer:t,replayed:false},{...input,membership:'START_NEW'}),'the answer must be the move asked for');
 assert.throws(()=>c.verifyOrganizationStudentTransferResult({transfer:{...t,summary:{...summary,beltsMoved:[{program:'x',belt:'y',result:'GUESSED'}]}},replayed:false},input));
 assert.throws(()=>c.verifyOrganizationStudentTransferResult({transfer:{...t,summary:{...summary,attendance:{classes:-1,first:null,last:null}}},replayed:false},input));
 assert.throws(()=>c.verifyOrganizationStudentTransfers({transfers:[{...t,extra:1}]}));
 assert.equal(c.verifyOrganizationStudentTransfers({transfers:[t]}).transfers.length,1);
 assert.equal(c.verifyOrganizationStudentSearch({schoolId:school,students:[{studentProfileId:sp,name:'Mia Lopez'}]},school).students[0].name,'Mia Lopez');
 assert.throws(()=>c.verifyOrganizationStudentSearch({schoolId:west,students:[]},school),'the answer is for the location asked about');
 assert.equal(c.verifySchoolStudentTransfers({transfers:[t],locations:[{schoolId:west,name:'Westside'}]}).locations[0].name,'Westside');
 const scope={organizationId:org,schoolId:school,principalId:randomUUID()};
 const perms=[];const db={resolveAuthorizedScope:async(s,sc,perm)=>{perms.push(perm);return scope;}};
 const ctx=await organizationCrmContext(db,'subj',org,school,randomUUID());
 const sql=[];const client={query:async(text,args)=>{sql.push([text,args]);
  if(/transfer_organization_student/.test(text))return {rows:[{data:{transfer:t,replayed:false}}]};
  if(/read_organization_crm_students/.test(text))return {rows:[{data:{schoolId:school,students:[]}}]};
  if(/read_organization_crm_transfers/.test(text))return {rows:[{data:{transfers:[t]}}]};
  if(/read_school_student_transfers/.test(text))return {rows:[{data:{transfers:[],locations:[]}}]};return {rows:[]};}};
 const service=new OrganizationCrmService({withTenantTransaction:async(x,work)=>work(client),withTenantReadOnlyTransaction:async(x,work)=>work(client)});
 assert.equal((await service.transferStudent(ctx,input)).transfer.transferId,tid);
 assert.deepEqual(JSON.parse(sql.find(([s])=>/transfer_organization_student/.test(s))[1][1]),input);
 assert.deepEqual((await service.searchStudents(ctx,{schoolId:school,text:''})).students,[]);
 assert.equal((await service.transfers(ctx)).transfers[0].studentName,'Mia Lopez');
 assert.deepEqual(await service.schoolTransfers(ctx),{transfers:[],locations:[]});
 const sctx=await organizationCrmContext(db,'subj',org,school,'','people.read');
 assert.ok(sctx);assert.equal(perms.at(-1),'people.read');
 const code=(message,s)=>{try{translateOrganizationCrmError(Object.assign(new Error(message),{code:s}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('ORGANIZATION_CRM_TRANSFER_INVALID','22023'),[400,'INVALID_ORGANIZATION_CRM_INPUT']);
 assert.deepEqual(code('ORGANIZATION_CRM_TRANSFER_NOT_FOUND','P0002'),[404,'ORGANIZATION_CRM_TRANSFER_NOT_FOUND']);
 assert.deepEqual(code('ORGANIZATION_CRM_TRANSFER_EXISTS','23505'),[409,'ORGANIZATION_CRM_TRANSFER_EXISTS']);
 assert.deepEqual(code('ORGANIZATION_CRM_TRANSFER_UNAVAILABLE','55000'),[409,'ORGANIZATION_CRM_TRANSFER_UNAVAILABLE']);
 assert.deepEqual(code('SCHOOL_CONTACTS_FORBIDDEN','42501'),[403,'ORGANIZATION_CRM_FORBIDDEN']);
 assert.ok(ctl.SchoolStudentTransfersController);
 assert.equal(c.ORGANIZATION_CRM_TRANSFER_COMMAND,'organization-crm.student.transfer');
 assert.equal(c.ORGANIZATION_CRM_STUDENT_SEARCH_COMMAND,'organization-crm.student.search');
 assert.equal(c.SCHOOL_STUDENT_TRANSFERS_READ_COMMAND,'school.student-transfers.read');
 const saved={...process.env};process.env.HON_WEB_ORIGIN='https://hon.example';
 try{
  const g=new ctl.OrganizationCrmTransferHumanUiGuard();
  const hctx=h=>({switchToHttp:()=>({getRequest:()=>({method:'POST',...h})})});
  assert.throws(()=>g.canActivate(hctx({headers:{origin:'https://hon.example','content-type':'application/json','x-hon-human-command':c.ORGANIZATION_CRM_STUDENT_SEARCH_COMMAND}})),'a search can never be replayed as a transfer');
 }finally{process.env=saved;}
});

test('0772 people and leads across every location: closed input, verified answer, own command',async()=>{
 const ctl=require('../dist/organization-crm/organization-crm.controller.js');
 assert.deepEqual(c.validateOrganizationPeopleSearch({text:'  mia '}),{text:'mia'});
 assert.deepEqual(c.validateOrganizationPeopleSearch({text:''}),{text:''});
 for(const bad of [{},{text:1},{text:'x'.repeat(81)},{text:'a\u0001'},{text:'a',schoolId:school}]) assert.throws(()=>c.validateOrganizationPeopleSearch(bad));
 const west=randomUUID(),person=randomUUID(),lead=randomUUID();
 const hit={personId:person,schoolId:west,schoolName:'Westside',givenName:'Mia',familyName:'Lopez',email:'mia@example.com',phoneE164:null,student:true,guardian:false,lead:false};
 const lhit={leadId:lead,schoolId:school,schoolName:'Downtown',givenName:'Ana',familyName:'Kim',email:null,phoneE164:'+15550100',nextFollowUpAt:null,createdAt:'2026-12-09T03:00:00.000Z'};
 const answer={people:[hit],leads:[lhit],leadCounts:[{schoolId:school,schoolName:'Downtown',open:1}]};
 assert.equal(c.verifyOrganizationPeopleSearch(answer).people[0].schoolName,'Westside');
 for(const bad of [{...answer,extra:1},{...answer,people:[{...hit,birthDate:'2015-01-01'}]},{...answer,people:[hit,hit]},{...answer,leads:[{...lhit,createdAt:'soon'}]},
   {...answer,leadCounts:[{schoolId:school,schoolName:'Downtown',open:-1}]},{...answer,people:Array(51).fill(hit)}]) assert.throws(()=>c.verifyOrganizationPeopleSearch(bad));
 const scope={organizationId:org,schoolId:school,principalId:randomUUID()};
 const db={resolveAuthorizedScope:async()=>scope};
 const ctx=await organizationCrmContext(db,'subj',org,school,'');
 const sql=[];const client={query:async(text,args)=>{sql.push([text,args]);return /read_organization_crm_people/.test(text)?{rows:[{data:answer}]}:{rows:[]};}};
 const service=new OrganizationCrmService({withTenantTransaction:async(x,work)=>work(client),withTenantReadOnlyTransaction:async(x,work)=>work(client)});
 assert.equal((await service.searchPeople(ctx,{text:'mi'})).leads[0].leadId,lead);
 assert.deepEqual(JSON.parse(sql.find(([s])=>/read_organization_crm_people/.test(s))[1][1]),{text:'mi'});
 const code=(message,s)=>{try{translateOrganizationCrmError(Object.assign(new Error(message),{code:s}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('ORGANIZATION_CRM_PEOPLE_INVALID','22023'),[400,'INVALID_ORGANIZATION_CRM_INPUT']);
 assert.deepEqual(code('ORGANIZATION_CRM_FORBIDDEN','42501'),[403,'ORGANIZATION_CRM_FORBIDDEN']);
 assert.equal(c.ORGANIZATION_CRM_PEOPLE_SEARCH_COMMAND,'organization-crm.people.search');
 const saved={...process.env};process.env.HON_WEB_ORIGIN='https://hon.example';
 try{
  const g=new ctl.OrganizationCrmPeopleSearchHumanUiGuard();
  const hctx=h=>({switchToHttp:()=>({getRequest:()=>({method:'POST',...h})})});
  assert.throws(()=>g.canActivate(hctx({headers:{origin:'https://hon.example','content-type':'application/json','x-hon-human-command':c.ORGANIZATION_CRM_STUDENT_SEARCH_COMMAND}})),'another command name is refused');
 }finally{process.env=saved;}
});

test('0773 calendar across every location: closed two-week window, verified answer, own command',async()=>{
 const ctl=require('../dist/organization-crm/organization-crm.controller.js');
 assert.deepEqual(c.validateOrganizationCalendar({from:'2026-12-07',to:'2026-12-13'}),{from:'2026-12-07',to:'2026-12-13'});
 assert.deepEqual(c.validateOrganizationCalendar({from:'2026-12-07',to:'2026-12-20'}),{from:'2026-12-07',to:'2026-12-20'});
 for(const bad of [{},{from:'2026-12-07'},{from:'2026-12-08',to:'2026-12-07'},{from:'2026-12-07',to:'2026-12-21'},{from:'2026-02-30',to:'2026-03-01'},{from:'2026-12-07',to:'2026-12-08',schoolId:school}])
  assert.throws(()=>c.validateOrganizationCalendar(bad));
 const input={from:'2026-12-07',to:'2026-12-13'};
 const s={sessionId:randomUUID(),kind:'CLASS',status:'SCHEDULED',name:'Little Tigers',programName:'Kids',room:null,startsAt:'2026-12-08T01:00:00.000Z',endsAt:'2026-12-08T01:45:00.000Z',instructor:'Sam Lee',booked:8,attended:0};
 const loc={schoolId:school,schoolName:'Downtown',timezone:'America/Los_Angeles',localToday:'2026-12-08',truncated:false,sessions:[s]};
 const answer={...input,locations:[loc]};
 assert.equal(c.verifyOrganizationCalendar(answer,input).locations[0].sessions[0].instructor,'Sam Lee');
 for(const bad of [{...answer,from:'2026-12-06'},{...answer,extra:1},{...answer,locations:[loc,loc]},{...answer,locations:[{...loc,sessions:[{...s,kind:'PARTY'}]}]},
   {...answer,locations:[{...loc,sessions:[{...s,booked:-1}]}]},{...answer,locations:[{...loc,sessions:[{...s,notes:'x'}]}]}]) assert.throws(()=>c.verifyOrganizationCalendar(bad,input));
 const scope={organizationId:org,schoolId:school,principalId:randomUUID()};
 const ctx=await organizationCrmContext({resolveAuthorizedScope:async()=>scope},'subj',org,school,'');
 const sql=[];const client={query:async(text,args)=>{sql.push([text,args]);return /read_organization_crm_calendar/.test(text)?{rows:[{data:answer}]}:{rows:[]};}};
 const service=new OrganizationCrmService({withTenantTransaction:async(x,work)=>work(client),withTenantReadOnlyTransaction:async(x,work)=>work(client)});
 assert.equal((await service.calendar(ctx,input)).locations[0].schoolName,'Downtown');
 assert.deepEqual(JSON.parse(sql.find(([q])=>/read_organization_crm_calendar/.test(q))[1][1]),input);
 const code=(message,st)=>{try{translateOrganizationCrmError(Object.assign(new Error(message),{code:st}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('ORGANIZATION_CRM_CALENDAR_INVALID','22023'),[400,'INVALID_ORGANIZATION_CRM_INPUT']);
 assert.deepEqual(code('ORGANIZATION_CRM_CALENDAR_TOO_MANY_LOCATIONS','22023'),[422,'ORGANIZATION_CRM_CALENDAR_TOO_MANY_LOCATIONS']);
 assert.equal(c.ORGANIZATION_CRM_CALENDAR_COMMAND,'organization-crm.calendar.read');
 const saved={...process.env};process.env.HON_WEB_ORIGIN='https://hon.example';
 try{
  const g=new ctl.OrganizationCrmCalendarHumanUiGuard();
  const hctx=h=>({switchToHttp:()=>({getRequest:()=>({method:'POST',...h})})});
  assert.throws(()=>g.canActivate(hctx({headers:{origin:'https://hon.example','content-type':'application/json','x-hon-human-command':c.ORGANIZATION_CRM_PEOPLE_SEARCH_COMMAND}})),'another command name is refused');
 }finally{process.env=saved;}
});

test('0785: without a school in the route the database picks the group owner location in that organization; anything else is refused',async()=>{
 const scope={organizationId:org,schoolId:school,principalId:randomUUID()};const calls=[];
 const db={resolveAuthorizedScope:async()=>{throw new Error('no school route must not use the school check');},
  resolveOrganizationCrmScope:async(subject,o,perm)=>{calls.push([subject,o,perm]);return o.toLowerCase()===org?scope:undefined;}};
 const context=await organizationCrmContext(db,'subj',org,undefined,'');
 assert.equal(context.schoolId,school);assert.equal(context.organizationId,org);assert.deepEqual(calls[0],['subj',org,'program.manage']);
 await organizationCrmContext(db,'subj',org.toUpperCase(),undefined,'','people.read');assert.deepEqual(calls[1],['subj',org.toUpperCase(),'people.read']);
 await assert.rejects(()=>organizationCrmContext(db,'subj',randomUUID(),undefined,''),e=>e.status===403);
 await assert.rejects(()=>organizationCrmContext(db,undefined,org,undefined,''),e=>e.status===403);
 const other={...db,resolveOrganizationCrmScope:async()=>({...scope,organizationId:randomUUID()})};
 await assert.rejects(()=>organizationCrmContext(other,'subj',org,undefined,''),e=>e.status===403);
});

test('0785: the group routes answer with and without a location; my organizations is its own GET command',()=>{
 const {OrganizationCrmController,MyOrganizationsController,MyOrganizationsHumanUiGuard}=require('../dist/organization-crm/organization-crm.controller.js');
 assert.deepEqual(Reflect.getMetadata('path',OrganizationCrmController),['organizations/:organizationId/schools/:schoolId/organization-crm','organizations/:organizationId/organization-crm']);
 assert.equal(Reflect.getMetadata('path',MyOrganizationsController),'staff/my-organizations');
 assert.equal(new MyOrganizationsHumanUiGuard().command,'organization-crm.my-organizations.read');
});

test('0785: my organizations returns the verified list, refuses keys and selectors, and hides a bad database answer',async()=>{
 const {MyOrganizationsController}=require('../dist/organization-crm/organization-crm.controller.js');
 const good={organizations:[{organizationId:org,name:'Demo Group',locations:[{schoolId:school,name:'Downtown'}]}]};
 let answer=good;const c=new MyOrganizationsController({readMyOrganizations:async s=>{assert.equal(s,'subj');return answer;}});
 const req={honIdentity:{externalSubject:'subj'},query:{},originalUrl:'/v1/staff/my-organizations'};
 assert.deepEqual(await c.read(undefined,req),{data:good});
 await assert.rejects(()=>c.read(randomUUID(),req),e=>e.status===409);
 await assert.rejects(()=>c.read(undefined,{...req,query:{schoolId:school},originalUrl:'/v1/staff/my-organizations?schoolId=x'}),e=>e.status===400);
 await assert.rejects(()=>c.read(undefined,{...req,honIdentity:undefined}),e=>e.status===403);
 answer={organizations:[{...good.organizations[0],extra:1}]};
 await assert.rejects(()=>c.read(undefined,req),e=>e.status===503&&e.getResponse().code==='MY_ORGANIZATIONS_UNAVAILABLE');
});
