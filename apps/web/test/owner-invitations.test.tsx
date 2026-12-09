import React,{type ReactElement} from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {SchoolOwnerInvitations} from '../src/components/owner-invitations/workbench';
import {validateOwnerInvitationInput} from '@hon/contracts';
import {accountRequest} from '../src/components/owner-invitations/http';
const hooks=vi.hoisted(()=>({values:[] as any[],cursor:0,effects:[] as (()=>void)[]}));
vi.mock('react',async()=>{const a=await vi.importActual<typeof import('react')>('react');return {...a,useState:(initial:unknown)=>{const i=hooks.cursor++;if(!(i in hooks.values))hooks.values[i]=initial;return [hooks.values[i],(v:unknown)=>hooks.values[i]=v];},useRef:(initial:unknown)=>{const i=hooks.cursor++;if(!(i in hooks.values))hooks.values[i]={current:initial};return hooks.values[i];},useEffect:(effect:()=>void|(()=>void))=>{const i=hooks.cursor++;if(!(i in hooks.values)){hooks.values[i]={};hooks.effects.push(()=>{hooks.values[i].cleanup=effect();});}}};});
type El=ReactElement<Record<string,any>>;
function nodes(v:unknown):El[]{return Array.isArray(v)?v.flatMap(nodes):React.isValidElement(v)?[v as El,...nodes((v as El).props.children)]:[];}
function text(v:unknown):string{return Array.isArray(v)?v.map(text).join(''):React.isValidElement(v)?text((v as El).props.children):typeof v==='string'?v:'';}
let hqMode=false,orgMode:{schoolId:string;organizationName:string}|undefined;
function render(){hooks.cursor=0;const t=SchoolOwnerInvitations({hq:hqMode,...(orgMode?{organization:orgMode}:{})}) as El;hooks.effects.splice(0).forEach(f=>f());return t;}
const button=(label:string)=>nodes(render()).find(e=>e.type==='button'&&text(e)===label)!;
const click=(label:string)=>button(label).props.onClick();
const settle=async()=>{for(let i=0;i<50;i++)await Promise.resolve();};
const response=(data:unknown,status=200)=>new Response(JSON.stringify({data}),{status,headers:{'Content-Type':'application/json'}});
const id='00000000-0000-4000-8000-000000000001';
function fill(){for(const e of nodes(render()).filter(e=>e.type==='input')){if(e.props.type==='checkbox')e.props.onChange({target:{checked:true}});else e.props.onChange({target:{value:e.props.type==='password'?'A'.repeat(43):id}});}}
beforeEach(()=>{hqMode=false;orgMode=undefined;hooks.values=[];hooks.cursor=0;hooks.effects=[];vi.stubGlobal('window',Object.assign(new EventTarget(),{confirm:()=>true}));vi.stubGlobal('document',new EventTarget());});
afterEach(()=>{for(const v of hooks.values)v?.cleanup?.();vi.unstubAllGlobals();vi.restoreAllMocks();});
it('no automatic reads/commands; empty blur causes no unnecessary shield',()=>{const f=vi.spyOn(globalThis,'fetch');render();window.dispatchEvent(new Event('blur'));expect(text(render())).not.toContain('is concealed');expect(f).not.toHaveBeenCalled();});
it.each(['pagehide','hon:session-invalidated','hon:school-context-changed'])('conceals immediately on %s and ignores late reads',async signal=>{
 let yes!:(r:Response)=>void;const f=vi.spyOn(globalThis,'fetch').mockImplementation(()=>new Promise(r=>yes=r));click('Verify access');window.dispatchEvent(new Event(signal));yes(response({externalSubject:'canary'}));await settle();expect(text(render())).toContain('is concealed');expect(nodes(render()).some(e=>e.type==='input')).toBe(false);expect(f).toHaveBeenCalledTimes(1);
});
it('command settles behind shield; restoration requires explicit fresh auth; exact retry key/body survive; duplicate click blocked',async()=>{
 let finish!:(r:Response)=>void;const f=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(response({externalSubject:'oidc:fixture:owner'}));click('Verify access');await settle();fill();
 f.mockImplementationOnce(()=>new Promise(r=>finish=r));click('Accept invitation');click('Accept invitation');expect(f).toHaveBeenCalledTimes(2);
 window.dispatchEvent(new Event('pagehide'));expect(button('Verify access').props.disabled).toBe(true);
 finish(response({invitationId:id,organizationId:id,schoolId:id,accountStatus:'OWNER_BOUND',accessGranted:false,billingActivated:false,aiCreditsGranted:false}));await settle();expect(button('Verify access').props.disabled).toBe(false);expect(text(render())).not.toContain('account bound');
 f.mockResolvedValueOnce(response({externalSubject:'oidc:fixture:owner'}));click('Verify access');await settle();expect(f).toHaveBeenCalledTimes(3);expect(text(render())).toContain('exact request remains');
 f.mockResolvedValueOnce(response({invitationId:id,organizationId:id,schoolId:id,accountStatus:'OWNER_BOUND',accessGranted:false,billingActivated:false,aiCreditsGranted:false}));click('Retry exact request');await settle();expect(f.mock.calls[1]![1]!.body).toBe(f.mock.calls[3]![1]!.body);expect(f.mock.calls[1]![1]!.headers).toEqual(f.mock.calls[3]![1]!.headers);expect(text(render())).toContain('account bound');
});
it('401 broadcasts shared invalidation; 403 remains local and neither automatically retries',async()=>{let invalidations=0;window.addEventListener('hon:session-invalidated',()=>invalidations++);for(const status of [403,401]){const f=vi.spyOn(globalThis,'fetch').mockResolvedValue(response({},status));await expect(accountRequest('hq/session',new AbortController().signal)).rejects.toMatchObject({status});expect(f).toHaveBeenCalledTimes(1);f.mockRestore();expect(invalidations).toBe(status===401?1:0);}});
it('different signed identity cannot recover or reveal the original capsule',async()=>{
 const f=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(response({externalSubject:'first'}));click('Verify access');await settle();fill();window.dispatchEvent(new Event('pagehide'));f.mockResolvedValueOnce(response({externalSubject:'second'}));click('Verify access');await settle();expect(text(render())).toContain('ACCOUNT_CHANGED_RESTART_REQUIRED');expect(nodes(render()).some(e=>e.type==='input')).toBe(false);
});

it('a throttled retry retains the exact unknown request and never retries automatically',async()=>{
 const f=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(response({externalSubject:'oidc:fixture:owner'}));click('Verify access');await settle();fill();
 f.mockRejectedValueOnce(new Error('synthetic lost response'));click('Accept invitation');await settle();expect(f).toHaveBeenCalledTimes(2);
 f.mockResolvedValueOnce(new Response(JSON.stringify({code:'ACCOUNT_RATE_LIMITED',outcome:'NOT_SUBMITTED'}),{status:429}));click('Retry exact request');await settle();
 expect(text(render())).toContain('earlier unknown outcome remains unresolved');expect(text(render())).toContain('exact request remains');expect(f).toHaveBeenCalledTimes(3);
 f.mockResolvedValueOnce(response({invitationId:id,organizationId:id,schoolId:id,accountStatus:'OWNER_BOUND',accessGranted:false,billingActivated:false,aiCreditsGranted:false}));click('Retry exact request');await settle();
 expect(f).toHaveBeenCalledTimes(4);for(const index of [2,3]){expect(f.mock.calls[index]![1]!.body).toBe(f.mock.calls[1]![1]!.body);expect(f.mock.calls[index]![1]!.headers).toEqual(f.mock.calls[1]![1]!.headers);}
 expect(text(render())).toContain('account bound');
});

const productionRow={schoolId:id,organizationDisplayName:'Verified Organization',schoolDisplayName:'Verified School',organizationOperationalStatus:'ACTIVE',schoolOperationalStatus:'ACTIVE',entitlementTier:null,createdAt:'2026-10-28T00:00:00.000Z'};
it('HQ uses the exact minimized production directory and submits school-only input; organization comes only from the authorized server receipt',async()=>{
 hqMode=true;const f=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(response({externalSubject:'hq-owner'})).mockResolvedValueOnce(response({hqRole:'HON_HQ_OWNER'}));
 click('Verify access');await settle();f.mockResolvedValueOnce(response({directory:{schools:[productionRow]}}));click('Load approved schools');await settle();
 nodes(render()).find(e=>e.type==='select')!.props.onChange({target:{value:id}});
 const emailField=nodes(render()).find(e=>e.type==='input'&&e.props.type==='email')!;emailField.props.onChange({target:{value:'owner@example.invalid'}});click('Generate private token');
 f.mockResolvedValueOnce(response({invitationId:id,schoolId:id,organizationId:'00000000-0000-4000-8000-000000000002',email:'owner@example.invalid',expiresAt:'2026-11-01T00:00:00.000Z',status:'PENDING'}));
 expect(button('Record owner invitation').props.disabled).toBe(false);click('Record owner invitation');click('Record owner invitation');await settle();expect(f).toHaveBeenCalledTimes(5);
 const submitted=JSON.parse(f.mock.calls[3]![1]!.body as string);expect(Object.keys(submitted).sort()).toEqual(['email','schoolId','token','ttlHours']);expect(validateOwnerInvitationInput(submitted).schoolId).toBe(id);expect(submitted).not.toHaveProperty('organizationId');
 expect(text(render())).toContain('Invitation recorded.');
});
it.each([{organizationId:id},{invitationId:id},{createdAt:undefined}])('rejects enhanced or malformed directory rows without enabling an invitation: %s',async patch=>{
 hqMode=true;const f=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(response({externalSubject:'hq-owner'})).mockResolvedValueOnce(response({hqRole:'HON_HQ_OWNER'}));click('Verify access');await settle();
 f.mockResolvedValueOnce(response({directory:{schools:[{...productionRow,...patch}]}}));click('Load approved schools');await settle();
 expect(nodes(render()).filter(e=>e.type==='option')).toHaveLength(1);expect(button('Record owner invitation').props.disabled).toBe(true);expect(f).toHaveBeenCalledTimes(3);expect(f.mock.calls.every(([,options])=>options?.method!=='POST')).toBe(true);
});

// Go-live regressions (2026-11-14): focus loss wiped the form, the confirm dialog's own blur
// hid the form so "Record" silently did nothing, and the HQ token could not be copied back.
const fieldValue=(type:string)=>nodes(render()).find(e=>e.type==='input'&&e.props.type===type)?.props.value;
async function hqReady(){
 hqMode=true;const f=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(response({externalSubject:'hq-owner'})).mockResolvedValueOnce(response({hqRole:'HON_HQ_OWNER'}));
 click('Verify access');await settle();f.mockResolvedValueOnce(response({directory:{schools:[productionRow]}}));click('Load approved schools');await settle();
 nodes(render()).find(e=>e.type==='select')!.props.onChange({target:{value:id}});
 nodes(render()).find(e=>e.type==='input'&&e.props.type==='email')!.props.onChange({target:{value:'owner@example.invalid'}});click('Generate private token');
 return f;
}
const labelled=(label:string)=>nodes(nodes(render()).find(e=>e.type==='label'&&text(e)===label)!.props.children).find(e=>e.type==='input')!;
const tokenField=()=>labelled('Private invitation token');
const invitationReceipt={invitationId:id,schoolId:id,organizationId:'00000000-0000-4000-8000-000000000002',email:'owner@example.invalid',expiresAt:'2026-11-01T00:00:00.000Z',status:'PENDING'};
it.each(['blur','visibilitychange'])('switching windows (%s) keeps the HQ form and its token intact',async signal=>{
 await hqReady();const token=tokenField().props.value;expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
 Object.assign(document,{visibilityState:'hidden'});(signal==='blur'?window:document).dispatchEvent(new Event(signal));
 expect(text(render())).not.toContain('is concealed');expect(tokenField().props.value).toBe(token);expect(fieldValue('email')).toBe('owner@example.invalid');
 expect(button('Record owner invitation').props.disabled).toBe(false);
});
it('switching windows keeps the owner acceptance form intact',async()=>{
 vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(response({externalSubject:'oidc:fixture:owner'}));click('Verify access');await settle();fill();
 window.dispatchEvent(new Event('blur'));Object.assign(document,{visibilityState:'hidden'});document.dispatchEvent(new Event('visibilitychange'));
 expect(text(render())).not.toContain('is concealed');expect(fieldValue('password')).toBe('A'.repeat(43));expect(button('Accept invitation').props.disabled).toBe(false);
});
it('the confirm dialog taking focus does not stop Record from submitting',async()=>{
 const f=await hqReady();window.confirm=()=>{window.dispatchEvent(new Event('blur'));return true;};
 f.mockResolvedValueOnce(response(invitationReceipt));click('Record owner invitation');await settle();
 expect(f).toHaveBeenCalledTimes(5);expect(f.mock.calls[3]![1]!.method).toBe('POST');expect(text(render())).toContain('Invitation recorded.');
});
it('a command blocked by concealment says so instead of failing silently',async()=>{
 const f=await hqReady();window.confirm=()=>{window.dispatchEvent(new Event('hon:school-context-changed'));return true;};
 click('Record owner invitation');await settle();
 expect(f).toHaveBeenCalledTimes(3);expect(text(render())).toContain('Not submitted');
});
it('HQ can copy the token, and the receipt keeps the exact recorded ID and token after a new token is generated',async()=>{
 const writeText=vi.fn(async()=>{});vi.stubGlobal('navigator',{clipboard:{writeText}});
 const f=await hqReady();const token=tokenField().props.value;
 click('Copy token');await settle();expect(writeText).toHaveBeenCalledWith(token);expect(text(render())).toContain('Token copied');
 f.mockResolvedValueOnce(response(invitationReceipt));click('Record owner invitation');await settle();
 expect(JSON.parse(f.mock.calls[3]![1]!.body as string).token).toBe(token);
 click('Generate private token');expect(tokenField().props.value).not.toBe(token);
 expect(labelled('Invitation ID').props.value).toBe(id);expect(labelled('Recorded invitation token').props.value).toBe(token);
 click('Copy invitation ID');click('Copy recorded token');await settle();expect(writeText).toHaveBeenNthCalledWith(2,id);expect(writeText).toHaveBeenNthCalledWith(3,token);
});
it('a failed copy tells HQ to copy by hand and the token field selects itself on focus',async()=>{
 vi.stubGlobal('navigator',{clipboard:{writeText:vi.fn(async()=>{throw new Error('denied');})}});
 await hqReady();click('Copy token');await settle();expect(text(render())).toContain('Copy failed');
 const select=vi.fn();tokenField().props.onFocus({target:{select}});expect(select).toHaveBeenCalled();
});
it('HQ invitations do not hide on pagehide; school owners still do; both hide on a session end',()=>{
 const listened=()=>{const spy=vi.spyOn(window,'addEventListener');render();const events=spy.mock.calls.map(c=>c[0]);spy.mockRestore();return events;};
 hqMode=true;const hq=listened();expect(hq).not.toContain('pagehide');expect(hq).not.toContain('blur');expect(hq).toContain('hon:session-invalidated');
 for(const v of hooks.values)v?.cleanup?.();hooks.values=[];hooks.effects=[];hqMode=false;
 const school=listened();expect(school).toContain('pagehide');expect(school).toContain('hon:session-invalidated');
});
it('0745 the whole-group choice sends scope GROUP; leaving it off sends the per-school input',async()=>{
 hqMode=true;const f=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(response({externalSubject:'hq-owner'})).mockResolvedValueOnce(response({hqRole:'HON_HQ_OWNER'}));
 click('Verify access');await settle();f.mockResolvedValueOnce(response({directory:{schools:[productionRow]}}));click('Load approved schools');await settle();
 nodes(render()).find(e=>e.type==='select')!.props.onChange({target:{value:id}});
 nodes(render()).find(e=>e.type==='input'&&e.props.type==='email')!.props.onChange({target:{value:'owner@example.invalid'}});click('Generate private token');
 const box=nodes(render()).find(e=>e.type==='input'&&e.props.name==='groupOwner')!;expect(box.props.checked).toBe(false);box.props.onChange({target:{checked:true}});
 expect(text(render())).toContain('Whole group: owner of every location');
 f.mockResolvedValueOnce(response({invitationId:id,schoolId:id,organizationId:'00000000-0000-4000-8000-000000000002',email:'owner@example.invalid',expiresAt:'2026-11-01T00:00:00.000Z',status:'PENDING'}));
 click('Record owner invitation');await settle();
 const submitted=JSON.parse(f.mock.calls[3]![1]!.body as string);expect(Object.keys(submitted).sort()).toEqual(['email','schoolId','scope','token','ttlHours']);
 expect(validateOwnerInvitationInput(submitted).scope).toBe('GROUP');
});
it('organization page: one whole-group invite for the fixed organization, no school picker',async()=>{
 hqMode=true;orgMode={schoolId:id,organizationName:'Synthetic Group'};const f=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(response({externalSubject:'hq-owner'})).mockResolvedValueOnce(response({hqRole:'HON_HQ_OWNER'}));
 click('Verify access');await settle();
 expect(nodes(render()).some(e=>e.type==='button'&&text(e)==='Load approved schools')).toBe(false);expect(nodes(render()).some(e=>e.type==='select')).toBe(false);
 expect(nodes(render()).some(e=>e.type==='input'&&e.props.type==='checkbox')).toBe(false);expect(text(render())).toContain('every location in Synthetic Group');
 nodes(render()).find(e=>e.type==='input'&&e.props.type==='email')!.props.onChange({target:{value:'owner@example.invalid'}});click('Generate private token');
 f.mockResolvedValueOnce(response({invitationId:id,schoolId:id,organizationId:'00000000-0000-4000-8000-000000000002',email:'owner@example.invalid',expiresAt:'2026-11-01T00:00:00.000Z',status:'PENDING'}));
 click('Record owner invitation');await settle();expect(f).toHaveBeenCalledTimes(4);
 // Right after recording, HON is asked to email it: the invitation and token only, never an address.
 const [mailPath,mailInit]=f.mock.calls[3]!;expect(mailPath).toBe('/api/v1/hq/school-owner-invitations/email');
 const mailBody=JSON.parse(mailInit!.body as string);expect(Object.keys(mailBody).sort()).toEqual(['invitationId','schoolId','token']);expect(mailBody.invitationId).toBe(id);
 const [path,init]=f.mock.calls[2]!;expect(path).toBe('/api/v1/hq/school-owner-invitations');
 const submitted=JSON.parse(init!.body as string);expect(submitted).toMatchObject({schoolId:id,scope:'GROUP',ttlHours:24});expect(validateOwnerInvitationInput(submitted).schoolId).toBe(id);
 expect(text(render())).toContain('Invitation recorded.');
});
it('organization mode is HQ only: without hq the acceptance form shows as before',()=>{orgMode={schoolId:id,organizationName:'Synthetic Group'};expect(text(render())).toContain('Welcome to HON OS');});
it('HQ says the invitation was emailed when HON sends it, and says to share by hand when email is off',async()=>{
 hqMode=true;orgMode={schoolId:id,organizationName:'Synthetic Group'};const f=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(response({externalSubject:'hq-owner'})).mockResolvedValueOnce(response({hqRole:'HON_HQ_OWNER'}));
 click('Verify access');await settle();
 nodes(render()).find(e=>e.type==='input'&&e.props.type==='email')!.props.onChange({target:{value:'owner@example.invalid'}});click('Generate private token');
 f.mockResolvedValueOnce(response({invitationId:id,schoolId:id,organizationId:'00000000-0000-4000-8000-000000000002',email:'owner@example.invalid',expiresAt:'2026-11-01T00:00:00.000Z',status:'PENDING'}))
  .mockResolvedValueOnce(response({invitationId:id,email:'owner@example.invalid',delivery:'SENT'}));
 click('Record owner invitation');await settle();expect(text(render())).toContain('Invitation emailed to owner@example.invalid');
 f.mockResolvedValueOnce(new Response(JSON.stringify({code:'ACCOUNT_EMAIL_OFF'}),{status:503,headers:{'Content-Type':'application/json'}}));
 click('Email the invitation again');await settle();expect(text(render())).toContain('Email sending is off');
});
