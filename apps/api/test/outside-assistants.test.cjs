const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID,createHash}=require('node:crypto');
const express=require('express');
const c=require('@hon/contracts');
const {assistantTransport,MCP_PROTOCOL_VERSIONS}=require('../dist/assistants/assistant-transport.js');
const {assistantConfig,assistantSecretHash,newAssistantSecret,pkceChallenge}=require('../dist/assistants/assistant-config.js');
const {AssistantOwnerService,translateAssistantOwnerError}=require('../dist/assistants/assistant-owner.service.js');
const {AssistantConnectionsReadHumanUiGuard,AssistantConsentApproveHumanUiGuard}=require('../dist/assistants/assistant-owner.controller.js');

const ON={HON_ASSISTANT_CONNECT_APPROVED:'true',HON_PUBLIC_ORIGIN:'https://app.myhonos.com'};
function serve(answers,env=ON,busy={}){
 const calls=[];const db={async runAssistantCall(statement,values){calls.push({statement,values});const a=answers(statement,values);if(a instanceof Error)throw a;return a;}};
 const admitted=[];const limit={admit:(action)=>{admitted.push(action);return busy[action]??0;}};
 const app=express();app.use(assistantTransport(db,env,limit));app.use((req,res)=>res.status(418).end());
 return new Promise(resolve=>{const server=app.listen(0,()=>resolve({calls,admitted,server,url:`http://127.0.0.1:${server.address().port}`}));});
}
const post=(url,body,headers={})=>fetch(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:typeof body==='string'?body:JSON.stringify(body)});
const rpc=(method,params,id=1)=>({jsonrpc:'2.0',id,method,...(params?{params}:{})});

test('settings: off unless approved with an https origin; allowed hosts; secrets and hashes are domain separated; PKCE S256',()=>{
 assert.equal(assistantConfig({}).approved,false);
 assert.equal(assistantConfig({HON_ASSISTANT_CONNECT_APPROVED:'true'}).approved,false);
 assert.equal(assistantConfig({HON_ASSISTANT_CONNECT_APPROVED:'true',HON_PUBLIC_ORIGIN:'http://app.myhonos.com'}).approved,false);
 assert.equal(assistantConfig({HON_ASSISTANT_CONNECT_APPROVED:'true',HON_PUBLIC_ORIGIN:'https://app.myhonos.com/x'}).approved,false);
 assert.equal(assistantConfig({HON_ASSISTANT_CONNECT_APPROVED:'true',HON_PUBLIC_ORIGIN:'http://localhost:3000',NODE_ENV:'production'}).approved,false);
 const on=assistantConfig(ON);assert.deepEqual([on.approved,on.origin],[true,'https://app.myhonos.com']);
 assert.deepEqual(on.redirectHosts,['claude.ai','claude.com','chatgpt.com','chat.openai.com']);
 assert.deepEqual(assistantConfig({...ON,HON_ASSISTANT_REDIRECT_HOSTS:'claude.ai, grok.com'}).redirectHosts,['claude.ai','grok.com']);
 assert.deepEqual(assistantConfig({...ON,HON_ASSISTANT_REDIRECT_HOSTS:'bad host'}).redirectHosts.length,4);
 const s=newAssistantSecret('secret');assert.match(s,/^hons_[A-Za-z0-9_-]{43}$/);
 assert.match(assistantSecretHash('secret',s),/^[0-9a-f]{64}$/);
 assert.equal(assistantSecretHash('access',s),null,'a secret address is not an access token');
 assert.equal(assistantSecretHash('secret','hons_short'),null);
 assert.notEqual(assistantSecretHash('access',newAssistantSecret('access')),assistantSecretHash('access',newAssistantSecret('access')));
 const v='dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
 assert.equal(pkceChallenge(v),'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'); // RFC 7636 appendix B
 assert.equal(pkceChallenge('short'),null);assert.equal(pkceChallenge(v+'!'),null);
});

test('everything answers 404 while switched off',async()=>{
 const {server,url,calls}=await serve(()=>({}),{});
 try{
  for(const [m,p] of [['GET','/v1/assistant/oauth/authorization-server'],['POST','/v1/assistant/mcp'],['POST','/v1/assistant/oauth/token']])
   assert.equal((await fetch(url+p,{method:m})).status,404);
  assert.equal(calls.length,0);
  assert.equal((await fetch(url+'/v1/other')).status,418,'other paths pass through');
 }finally{server.close();}
});

test('metadata: protected resource and authorization server name HON\'s origin, PKCE S256 only, public clients, metadata documents',async()=>{
 const {server,url}=await serve(()=>({}));
 try{
  const pr=await (await fetch(url+'/v1/assistant/oauth/protected-resource')).json();
  assert.deepEqual([pr.resource,pr.authorization_servers],['https://app.myhonos.com/mcp',['https://app.myhonos.com']]);
  const as=await (await fetch(url+'/v1/assistant/oauth/authorization-server')).json();
  assert.equal(as.issuer,'https://app.myhonos.com');
  assert.equal(as.authorization_endpoint,'https://app.myhonos.com/oauth/authorize');
  assert.deepEqual(as.code_challenge_methods_supported,['S256']);
  assert.deepEqual(as.token_endpoint_auth_methods_supported,['none']);
  assert.equal(as.client_id_metadata_document_supported,true);
 }finally{server.close();}
});

test('connector: credentials, origins, content type; initialize, tools/list, tools/call and refusals; notifications',async()=>{
 const access=newAssistantSecret('access'),secret=newAssistantSecret('secret'),tasker=newAssistantSecret('access');
 const good=new Set([assistantSecretHash('access',access),assistantSecretHash('secret',secret),assistantSecretHash('access',tasker)]);
 const {server,url,calls}=await serve((statement,values)=>{
  if(statement.includes('read_assistant_session'))return good.has(values[1])?{ok:true,label:'Claude',allowTasks:values[1]===assistantSecretHash('access',tasker),locations:[]}:{ok:false,error:'UNAUTHORIZED'};
  if(!good.has(values[1]))return {ok:false,error:'UNAUTHORIZED'};
  if(values[2]==='school_overview')return {ok:true,location:{location:'x',name:'Main',timezone:'America/Los_Angeles'},result:{activeStudents:12}};
  if(values[2]==='list_tasks')return {ok:false,error:'RATE_LIMITED',message:'Limit: 60 calls a minute.',retryAfterSeconds:12};
  return {ok:false,error:'TOOL_UNKNOWN'};
 });
 const auth={authorization:`Bearer ${access}`};
 try{
  let r=await post(url+'/v1/assistant/mcp',rpc('initialize',{protocolVersion:'2025-06-18'}));
  assert.equal(r.status,401);assert.match(r.headers.get('www-authenticate'),/resource_metadata="https:\/\/app\.myhonos\.com\/\.well-known\/oauth-protected-resource\/mcp"/);
  r=await post(url+'/v1/assistant/mcp',rpc('initialize',{}),{authorization:`Bearer ${newAssistantSecret('access')}`});
  assert.equal(r.status,401,'a well-formed but unknown token');
  r=await post(url+'/v1/assistant/mcp',rpc('initialize',{}),{authorization:`Bearer ${secret}`});
  assert.equal(r.status,401,'a secret address is not a bearer token');
  assert.equal((await post(url+'/v1/assistant/mcp',rpc('initialize',{}),{...auth,origin:'https://evil.example'})).status,403);
  assert.equal((await post(url+'/v1/assistant/mcp',rpc('initialize',{}),{...auth,origin:'https://claude.ai'})).status,200);
  assert.equal((await post(url+'/v1/assistant/mcp','x',{...auth,'content-type':'text/plain'})).status,415);
  assert.equal((await fetch(url+'/v1/assistant/mcp',{headers:auth})).status,405);
  r=await (await post(url+'/v1/assistant/mcp',rpc('initialize',{protocolVersion:'2025-06-18'}),auth)).json();
  assert.equal(r.result.protocolVersion,'2025-06-18');assert.equal(r.result.serverInfo.name,'hon-os');assert.deepEqual(r.result.capabilities,{tools:{listChanged:false}});
  r=await (await post(url+'/v1/assistant/mcp',rpc('initialize',{protocolVersion:'1999-01-01'}),auth)).json();
  assert.equal(r.result.protocolVersion,MCP_PROTOCOL_VERSIONS[0]);
  assert.equal((await post(url+'/v1/assistant/mcp',{jsonrpc:'2.0',method:'notifications/initialized'},auth)).status,202);
  r=await (await post(url+'/v1/assistant/mcp',rpc('tools/list'),auth)).json();
  assert.deepEqual(r.result.tools.map(t=>t.name),c.ASSISTANT_READ_TOOLS.map(t=>t.name));
  assert(r.result.tools.every(t=>t.annotations.readOnlyHint===true&&t.inputSchema.type==='object'&&t.inputSchema.additionalProperties===false));
  // 0769: a connection the owner allowed to manage tasks also lists the three task tools, marked as writes.
  r=await (await post(url+'/v1/assistant/mcp',rpc('tools/list'),{authorization:`Bearer ${tasker}`})).json();
  assert.deepEqual(r.result.tools.map(t=>t.name),[...c.ASSISTANT_READ_TOOLS,...c.ASSISTANT_TASK_TOOLS].map(t=>t.name));
  const tasks=r.result.tools.filter(t=>c.ASSISTANT_TASK_TOOLS.some(x=>x.name===t.name));
  // 0770: list_staff (staff names) comes only with task changes; it is the one read among them.
  assert.deepEqual(tasks.map(t=>t.name),['list_staff','create_task','update_task','assign_task']);
  assert(!c.ASSISTANT_READ_TOOLS.some(t=>t.name==='list_staff'));
  assert(tasks.every(t=>t.annotations.readOnlyHint===(t.name==='list_staff')&&t.inputSchema.additionalProperties===false));
  r=await (await post(url+'/v1/assistant/mcp',rpc('tools/call',{name:'school_overview',arguments:{}}),auth)).json();
  assert.equal(r.result.isError,false);assert.equal(r.result.structuredContent.activeStudents,12);assert.equal(JSON.parse(r.result.content[0].text).location.name,'Main');
  r=await (await post(url+'/v1/assistant/mcp',rpc('tools/call',{name:'list_tasks'}),auth)).json();
  assert.equal(r.result.isError,true);assert.match(r.result.content[0].text,/RATE_LIMITED.*Try again in 12 seconds/);
  r=await (await post(url+'/v1/assistant/mcp',rpc('tools/call',{name:'drop'}),auth)).json();
  assert.equal(r.error.code,-32602);
  r=await (await post(url+'/v1/assistant/mcp',rpc('tools/call',{name:'school_overview',arguments:[1]}),auth)).json();
  assert.equal(r.error.code,-32602);
  r=await (await post(url+'/v1/assistant/mcp',rpc('resources/list'),auth)).json();
  assert.equal(r.error.code,-32601);
  assert.equal((await post(url+'/v1/assistant/mcp','{bad',auth)).status,400);
  const viaSecret=await (await post(url+`/v1/assistant/mcp/s/${secret}`,rpc('tools/call',{name:'school_overview'}))).json();
  assert.equal(viaSecret.result.isError,false);
  assert.equal((await post(url+`/v1/assistant/mcp/s/${secret}`,rpc('tools/list'),auth)).status,401,'no bearer header on a secret address');
  assert.equal((await post(url+`/v1/assistant/mcp/s/${newAssistantSecret('secret')}`,rpc('tools/list'))).status,401);
  const toolCalls=calls.filter(x=>x.statement.includes('assistant_tool_call'));
  assert(toolCalls.every(x=>/^[0-9a-f]{64}$/.test(x.values[1])&&!x.values.includes(access)&&!x.values.includes(secret)),'only hashes reach the database');
  assert.deepEqual(toolCalls[0].values.slice(0,1),['BEARER']);
  assert.equal(toolCalls.at(-1).values[0],'SECRET_LINK');
 }finally{server.close();}
});

test('registration: public clients only, metadata cleaned, errors mapped',async()=>{
 const {server,url,calls,admitted}=await serve((s,v)=>{const input=JSON.parse(v[0]);
  if(input.redirectUris?.[0]==='https://evil.example/cb')return {ok:false,error:'invalid_client_metadata'};
  return {ok:true,clientId:'hon_abc',clientName:input.clientName,redirectUris:input.redirectUris,issuedAt:1};});
 try{
  let r=await post(url+'/v1/assistant/oauth/register',{client_name:'Claude <x>',redirect_uris:['https://claude.ai/api/mcp/auth_callback'],token_endpoint_auth_method:'none',extra:1});
  assert.equal(r.status,201);r=await r.json();
  assert.deepEqual([r.client_id,r.client_name,r.token_endpoint_auth_method],['hon_abc','Claude x','none']);
  const sent=JSON.parse(calls[0].values[0]);assert.deepEqual(Object.keys(sent).sort(),['clientId','clientName','clientUri','kind','redirectUris']);
  assert.deepEqual(calls[0].values[1],['claude.ai','claude.com','chatgpt.com','chat.openai.com']);
  r=await post(url+'/v1/assistant/oauth/register',{redirect_uris:['https://evil.example/cb']});
  assert.equal(r.status,400);assert.equal((await r.json()).error,'invalid_client_metadata');
  assert.equal((await post(url+'/v1/assistant/oauth/register','[1]')).status,400);
  r=await post(url+'/v1/assistant/oauth/register',{client_name:' <> ',redirect_uris:['https://claude.ai/cb']});
  assert.equal(JSON.parse(calls.at(-1).values[0]).clientName,'AI assistant','a name that is empty once cleaned falls back');
  // Registration and tokens have their own server-to-server buckets, apart from the public booking ones.
  // 0769: plus an hourly bucket for registration, and a per-address bucket on /mcp itself.
  assert.deepEqual([...new Set(admitted)],['assistant_register','assistant_register_hour']);
  const {PUBLIC_CLIENT_LIMITS}=require('../dist/schedule/public-client-limit.js');
  assert.deepEqual([PUBLIC_CLIENT_LIMITS.assistant_register,PUBLIC_CLIENT_LIMITS.assistant_token,PUBLIC_CLIENT_LIMITS.assistant_register_hour,PUBLIC_CLIENT_LIMITS.assistant_mcp],
   [{ms:60000,max:60},{ms:60000,max:600},{ms:3600000,max:300},{ms:60000,max:600}]);
 }finally{server.close();}
});

test('token endpoint: code + PKCE and refresh grants send only hashes; errors are OAuth errors',async()=>{
 let next={ok:true,connectionId:randomUUID(),expiresIn:3600,scope:'school.read'};
 const {server,url,calls,admitted}=await serve(()=>next);
 const form=(o)=>fetch(url+'/v1/assistant/oauth/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(o).toString()});
 const code=newAssistantSecret('code'),verifier='dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
 try{
  let r=await form({grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:'https://claude.ai/cb',client_id:'hon_abc',resource:'https://app.myhonos.com/mcp'});
  assert.equal(r.status,200);const t=await r.json();
  assert.match(t.access_token,/^hona_/);assert.match(t.refresh_token,/^honr_/);assert.deepEqual([t.token_type,t.expires_in,t.scope],['Bearer',3600,'school.read']);
  const sent=JSON.parse(calls[0].values[0]);
  assert.equal(sent.codeHash,assistantSecretHash('code',code));assert.equal(sent.verifierChallenge,'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  assert.equal(sent.accessHash,assistantSecretHash('access',t.access_token));assert.equal(sent.refreshHash,assistantSecretHash('refresh',t.refresh_token));
  assert(!JSON.stringify(calls).includes(code)&&!JSON.stringify(calls).includes(t.access_token));
  r=await form({grant_type:'refresh_token',refresh_token:t.refresh_token,client_id:'hon_abc'});
  assert.equal(r.status,200);const sent2=JSON.parse(calls[1].values[0]);assert.equal(sent2.refreshHash,assistantSecretHash('refresh',t.refresh_token));
  next={ok:false,error:'invalid_grant'};
  r=await form({grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:'https://claude.ai/cb',client_id:'hon_abc'});
  assert.deepEqual([r.status,(await r.json()).error],[400,'invalid_grant']);
  const before=calls.length;
  for(const [o,err,status] of [[{grant_type:'password',client_id:'x'},'unsupported_grant_type',400],[{grant_type:'authorization_code',code,code_verifier:'short',redirect_uri:'x',client_id:'x'},'invalid_grant',400],
    [{grant_type:'authorization_code',code:'hons_'+'a'.repeat(43),code_verifier:verifier,redirect_uri:'x',client_id:'x'},'invalid_grant',400],
    [{grant_type:'refresh_token',refresh_token:'x',client_id:'x'},'invalid_grant',400],[{grant_type:'refresh_token',refresh_token:t.refresh_token},'invalid_client',401],
    [{grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:'x',client_id:'x',resource:'https://other.example/mcp'},'invalid_target',400]]){
   r=await form(o);assert.deepEqual([r.status,(await r.json()).error],[status,err],JSON.stringify(o));}
  r=await fetch(url+'/v1/assistant/oauth/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'grant_type=refresh_token&grant_type=authorization_code'});
  assert.equal(r.status,400);
  assert.equal(calls.length,before,'refused before the database');
 assert.deepEqual([...new Set(admitted)],['assistant_token']);
 }finally{server.close();}
});

test('owner contracts: closed inputs; the authorize query is PKCE S256 only',()=>{
 const id=randomUUID();
 assert.deepEqual(c.validateCreateAssistantSecretLink({label:'Grok',schoolIds:[id],allowTasks:false}),{label:'Grok',schoolIds:[id],allowTasks:false});
 for(const bad of [{label:'',schoolIds:[id],allowTasks:false},{label:'a<b',schoolIds:[id],allowTasks:false},{label:'G',schoolIds:[],allowTasks:false},
  {label:'G',schoolIds:[id,id],allowTasks:false},{label:'G',schoolIds:[id],allowTasks:'no'},{label:'G',schoolIds:[id],allowTasks:false,x:1}])
  assert.throws(()=>c.validateCreateAssistantSecretLink(bad),JSON.stringify(bad));
 assert.deepEqual(c.validateManageAssistantConnection({connectionId:id,action:'DISCONNECT',expectedVersion:2}),{connectionId:id,action:'DISCONNECT',expectedVersion:2});
 assert.throws(()=>c.validateManageAssistantConnection({connectionId:id,action:'SET_LOCATIONS',expectedVersion:2}));
 assert.throws(()=>c.validateManageAssistantConnection({connectionId:id,action:'DISCONNECT',expectedVersion:2,schoolIds:[id]}));
 assert.throws(()=>c.validateManageAssistantConnection({connectionId:id,action:'DELETE',expectedVersion:2}));
 const q={response_type:'code',client_id:'hon_abc',redirect_uri:'https://claude.ai/cb',code_challenge:'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',code_challenge_method:'S256',state:'xyz',extra:'ignored'};
 assert.deepEqual(c.validateAssistantAuthorizeQuery(q),{clientId:'hon_abc',redirectUri:'https://claude.ai/cb',codeChallenge:q.code_challenge,state:'xyz',scope:null,resource:null});
 for(const bad of [{...q,response_type:'token'},{...q,code_challenge_method:'plain'},{...q,code_challenge:'abc'},{...q,client_id:undefined},{...q,state:'a\nb'}])
  assert.throws(()=>c.validateAssistantAuthorizeQuery(bad),JSON.stringify(bad));
 const req=c.validateAssistantAuthorizeQuery(q);
 assert.equal(c.validateApproveAssistantConsent({request:req,schoolIds:[id],allowTasks:true}).allowTasks,true);
 assert.throws(()=>c.validateApproveAssistantConsent({request:{...req,codeChallenge:'x'},schoolIds:[id],allowTasks:true}));
 assert.equal(new AssistantConnectionsReadHumanUiGuard().command,c.ASSISTANT_CONNECTIONS_READ_COMMAND);
 assert.equal(new AssistantConsentApproveHumanUiGuard().command,c.ASSISTANT_CONSENT_APPROVE_COMMAND);
});

test('owner service: secret address shown once, consent redirect carries code, state and issuer; metadata documents fetched safely; errors mapped',async()=>{
 const queries=[];let answer;
 const database={
  withTenantTransaction:async(ctx,body)=>body({query:async(sql,values)=>{queries.push({sql,values});return {rows:[{data:answer(sql,values)}]};}}),
  withTenantReadOnlyTransaction:async(ctx,body)=>body({query:async(sql,values)=>{queries.push({sql,values});return {rows:[{data:answer(sql,values)}]};}}),
  runAssistantCall:async(sql,values)=>{queries.push({sql,values});return {ok:true};},
 };
 const svc=new AssistantOwnerService(database);svc.env=ON;
 const ctx={organizationId:randomUUID(),schoolId:randomUUID(),principalId:randomUUID(),principalType:'HUMAN_USER',requestId:randomUUID(),correlationId:randomUUID(),
  idempotencyKey:randomUUID(),source:'HUMAN_UI',externalSubject:'oidc:x'};
 answer=()=>({connectionId:'c1',replayed:false,secretShown:true});
 const made=await svc.createSecretLink(ctx,{label:'Grok',schoolIds:[ctx.schoolId],allowTasks:false});
 const secret=made.secretUrl.split('/mcp/s/')[1];
 assert.equal(made.secretUrl.startsWith('https://app.myhonos.com/mcp/s/hons_'),true);
 assert.equal(queries.at(-1).values[2],assistantSecretHash('secret',secret));
 answer=()=>({connectionId:'c1',replayed:true,secretShown:false});
 assert.equal((await svc.createSecretLink(ctx,{label:'Grok',schoolIds:[ctx.schoolId],allowTasks:false})).secretUrl,null);
 const request={clientId:'hon_abc',redirectUri:'https://claude.ai/cb?x=1',codeChallenge:'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',state:'s t',scope:null,resource:null};
 answer=()=>({connectionId:'c2',replayed:false});
 const ok=await svc.approve(ctx,{request,schoolIds:[ctx.schoolId],allowTasks:false});
 const to=new URL(ok.redirectTo);
 assert.deepEqual([to.origin+to.pathname,to.searchParams.get('x'),to.searchParams.get('state'),to.searchParams.get('iss')],['https://claude.ai/cb','1','s t','https://app.myhonos.com']);
 assert.equal(queries.at(-1).values[2],assistantSecretHash('code',to.searchParams.get('code')));
 answer=()=>({connectionId:'c2',replayed:true});
 await assert.rejects(svc.approve(ctx,{request,schoolIds:[ctx.schoolId],allowTasks:false}),e=>e.response.code==='START_AGAIN');
 await assert.rejects(svc.approve(ctx,{request:{...request,resource:'https://other.example/mcp'},schoolIds:[ctx.schoolId],allowTasks:false}),e=>e.response.code==='INVALID_TARGET');
 // metadata documents: fetched only after the database proved the owner and did not know the client or return address
 const fetched=[];let known=false;
 const unknown=(sql)=>{if(!sql.includes('read_assistant_consent')||known)return {client:{name:'ChatGPT'},sessionSchoolId:ctx.schoolId,locations:[]};throw Object.assign(new Error('ASSISTANT_CLIENT_UNKNOWN'),{code:'P0002'});};
 svc.fetchMetadata=async(url,init)=>{fetched.push([url,init.redirect]);return {ok:true,status:200,text:async()=>JSON.stringify({client_id:url,client_name:'<>',redirect_uris:['https://chatgpt.com/cb']})};};
 database.runAssistantCall=async(sql,values)=>{queries.push({sql,values});known=true;return {ok:true};};
 answer=unknown;
 const consent=await svc.consent(ctx,{...request,clientId:'https://chatgpt.com/oauth/client.json'});
 assert.equal(consent.issuer,'https://app.myhonos.com');
 assert.deepEqual(fetched,[['https://chatgpt.com/oauth/client.json','error']]);
 const registered=JSON.parse(queries.find(q=>q.sql.includes('register_assistant_oauth_client')).values[0]);
 assert.deepEqual([registered.kind,registered.clientName],['CIMD','AI assistant'],'a name that is empty once cleaned falls back');
 assert.equal(queries.filter(q=>q.sql.includes('read_assistant_consent')).length,2,'read, register, read again');
 fetched.length=0;
 await svc.consent(ctx,{...request,clientId:'https://chatgpt.com/oauth/client.json'});
 assert.equal(fetched.length,0,'a known client is not fetched again');
 known=false;
 for(const id of ['https://evil.example/c.json','http://chatgpt.com/c.json','https://chatgpt.com:444/c.json','hon_abc']){
  await assert.rejects(svc.consent(ctx,{...request,clientId:id}),e=>e.response.code==='CLIENT_UNKNOWN');
 }
 assert.equal(fetched.length,0,'only https documents on allowed hosts are fetched');
 answer=(sql)=>{if(sql.includes('read_assistant_consent'))throw Object.assign(new Error('ASSISTANT_OWNER_REQUIRED'),{code:'42501'});return {};};
 await assert.rejects(svc.consent(ctx,{...request,clientId:'https://chatgpt.com/oauth/client.json'}),e=>e.response.code==='ASSISTANT_OWNER_REQUIRED');
 assert.equal(fetched.length,0,'nothing is fetched for someone who is not an owner');
 answer=unknown;
 svc.fetchMetadata=async()=>({ok:true,status:200,text:async()=>JSON.stringify({client_id:'https://chatgpt.com/other.json',client_name:'X',redirect_uris:[]})});
 const n=queries.filter(q=>q.sql.includes('register_assistant')).length;
 await assert.rejects(svc.consent(ctx,{...request,clientId:'https://chatgpt.com/oauth/client.json'}),e=>e.response.code==='CLIENT_UNKNOWN');
 assert.equal(queries.filter(q=>q.sql.includes('register_assistant')).length,n,'a document naming another client is ignored');
 svc.fetchMetadata=async(url)=>({ok:true,status:200,text:async()=>JSON.stringify({client_id:url,client_name:'C',redirect_uris:['https://chatgpt.com/cb']})});
 database.runAssistantCall=async()=>{throw Object.assign(new Error('boom'),{code:'XX000'});};
 await assert.rejects(svc.consent(ctx,{...request,clientId:'https://chatgpt.com/oauth/client.json'}),e=>e.response.code==='ASSISTANTS_UNAVAILABLE');
 svc.env={};
 await assert.rejects(svc.createSecretLink(ctx,{label:'Grok',schoolIds:[ctx.schoolId],allowTasks:false}),e=>e.response.code==='ASSISTANTS_NOT_ENABLED');
 answer=()=>({ownerLocations:[],limits:{perMinute:60,perDay:2000},connections:[]});
 assert.deepEqual([(await svc.read(ctx)).enabled,(await svc.read(ctx)).connectorUrl],[false,null]);
 const code=(m,s)=>{try{translateAssistantOwnerError(Object.assign(new Error(m),{code:s}));}catch(e){return [e.status,e.response.code];}};
 assert.deepEqual(code('ASSISTANT_OWNER_REQUIRED','42501'),[403,'ASSISTANT_OWNER_REQUIRED']);
 assert.deepEqual(code('ASSISTANT_VERSION_CONFLICT','40001'),[409,'VERSION_CONFLICT']);
 assert.deepEqual(code('ASSISTANT_SIGN_IN_AGAIN','55000'),[409,'SIGN_IN_AGAIN']);
 assert.deepEqual(code('ASSISTANT_CLIENT_UNKNOWN','P0002'),[404,'CLIENT_UNKNOWN']);
 assert.deepEqual(code('ASSISTANT_INPUT_INVALID','22023'),[400,'VALIDATION_FAILED']);
 assert.deepEqual(code('boom','XX000'),[503,'ASSISTANTS_UNAVAILABLE']);
});

test('0769 connector: a per-address limit on /mcp answers 429 before any credential or database work',async()=>{
 const {server,url,calls,admitted}=await serve(()=>({ok:false,error:'UNAUTHORIZED'}),ON,{assistant_mcp:7});
 try{
  const r=await post(url+'/v1/assistant/mcp',rpc('initialize',{}),{authorization:`Bearer ${newAssistantSecret('access')}`});
  assert.equal(r.status,429);assert.equal(r.headers.get('retry-after'),'7');assert.equal((await r.json()).error.code,-32000);
  assert.deepEqual(admitted,['assistant_mcp']);assert.equal(calls.length,0);
 }finally{server.close();}
});
