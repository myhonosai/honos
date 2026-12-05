const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const c=require('@hon/contracts');
const {OrganizationCrmService,translateOrganizationCrmError,organizationCrmContext}=require('../dist/organization-crm/organization-crm.service.js');
const {OrganizationCrmCommandHumanUiGuard,OrganizationProgramTakeUpdateHumanUiGuard,OrganizationCrmController,SchoolOrganizationProgramsController}=require('../dist/organization-crm/organization-crm.controller.js');
const org=randomUUID(),school=randomUUID(),item=randomUUID(),program=randomUUID();
const content={name:'Little Tigers',description:'Ages 4-6',minimumAgeMonths:48,maximumAgeMonths:83};
const itemRow={itemId:item,kind:'PROGRAM',mode:'STARTING_POINT',status:'ACTIVE',name:'Little Tigers',contentVersion:1,revision:1,sendToNewLocations:true,content,
 deliveries:[{schoolId:school,programId:program,deliveredVersion:1,localChanged:false,status:'ACTIVE',state:'CURRENT'}]};

test('commands are closed shapes: only PROGRAM, two modes, ALL or a list of locations; program limits apply',()=>{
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
  assert.equal(run(g,{method:'GET',headers:{}}),true);
 }finally{process.env=saved;}
 assert.ok(OrganizationCrmController&&SchoolOrganizationProgramsController);
});
