import React from 'react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
const harness=vi.hoisted(()=>({slots:[] as any[],cursor:0,effects:[] as (()=>void)[],listeners:new Map<string,()=>void>()}));
vi.mock('react',async importOriginal=>{
 const actual=await importOriginal<typeof import('react')>();
 const same=(a:any[],b:any[])=>a.length===b.length&&a.every((value,i)=>value===b[i]);
 const hooks={
  useState(initial:any){const i=harness.cursor++;if(!(i in harness.slots))harness.slots[i]=typeof initial==='function'?initial():initial;return[harness.slots[i],(value:any)=>{harness.slots[i]=typeof value==='function'?value(harness.slots[i]):value;}];},
  useRef(initial:any){const i=harness.cursor++;return harness.slots[i]??(harness.slots[i]={current:initial});},
  useCallback(callback:any,deps:any[]){const i=harness.cursor++;if(!harness.slots[i]||!same(harness.slots[i].deps,deps))harness.slots[i]={callback,deps};return harness.slots[i].callback;},
  useEffect(effect:()=>void,deps:any[]){const i=harness.cursor++;if(!harness.slots[i]||!same(harness.slots[i].deps,deps)){harness.slots[i]={deps};harness.effects.push(effect);}},
 };return{...actual,...hooks,default:{...actual,...hooks}};
});
const shell=vi.hoisted(()=>({scope:{organizationId:'11111111-1111-4111-8111-111111111111',schoolId:'22222222-2222-4222-8222-222222222222'},loaded:false}));
vi.mock('../src/components/school-shell/page-school',()=>({useShellSchool:()=>shell.scope,useShellAutoLoad:(_o:string,_s:string,load:()=>void)=>{if(!shell.loaded){shell.loaded=true;load();}}}));
import { PlannedAbsenceReviewWorkbench, absenceDays } from '../src/components/planned-absence-review-workbench';
const id='11111111-1111-4111-8111-111111111111',schoolId='22222222-2222-4222-8222-222222222222',studentProfileId='33333333-3333-4333-8333-333333333333';
const item={id,studentProfileId,startsAt:'2026-10-18T16:00:00.000Z',endsAt:'2026-10-19T16:00:00.000Z',reason:'Family trip',version:1,submittedAt:'2026-10-17T00:00:00.000Z'};
const queue={organizationId:id,schoolId,items:[item]},receipt={id,status:'APPROVED',version:2,reviewedAt:'2026-10-17T01:00:00.000Z'};
const envelope=(data:unknown,command=false)=>Response.json({data,meta:{requestId:id,correlationId:id,...(command?{replayed:false}:{})}});
const render=()=>{harness.cursor=0;return PlannedAbsenceReviewWorkbench();};
const nodes=(tree:any,type:string):any[]=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(value=>nodes(value,type)):[...(tree.type===type?[tree]:[]),...nodes(tree.props?.children,type)];
const button=(text:string)=>nodes(render(),'button').find(node=>[node.props.children].flat().join('')===text);
const flush=async()=>{for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve));};
beforeEach(()=>{
 harness.slots=[];harness.cursor=0;harness.effects=[];harness.listeners.clear();shell.loaded=false;
 const events={addEventListener:(key:string,fn:()=>void)=>harness.listeners.set(key,fn),removeEventListener:vi.fn()};
 vi.stubGlobal('document',{...events,visibilityState:'visible'});vi.stubGlobal('window',events);
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('planned absences inside the school shell',()=>{
 it('opens the waiting requests by itself with student names and plain dates, and approves with a note in two clicks',async()=>{
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(path:any,init?:any)=>{
   const url=String(path);
   if(url.includes('/search/results/STUDENT/'))return url.endsWith(studentProfileId)?envelope({result:{kind:'STUDENT',entityId:studentProfileId,title:'Ava Lee',subtitle:'Student · ACTIVE'}}):new Response('{}',{status:403});
   if(init?.method==='POST')return envelope(receipt,true);
   return envelope(queue);
  });
  render();harness.effects.splice(0).forEach(fn=>fn());await flush();
  render();harness.effects.splice(0).forEach(fn=>fn());await flush();
  let html=renderToStaticMarkup(render());
  expect(html).toContain('Ava Lee');
  expect(html).toContain('Waiting for you (1)');expect(html).toContain('Family trip');
  for(const gone of [studentProfileId,'UTC','version','human','Load current submitted requests'])expect(html).not.toContain(gone);
  expect(html).toContain(absenceDays(item.startsAt,item.endsAt));
  button('Review').props.onClick();
  expect(button('Approve').props.disabled).toBe(true);
  nodes(render(),'textarea')[0].props.onChange({target:{value:'Have a good trip'}});
  button('Approve').props.onClick();await flush();
  const post=fetcher.mock.calls.find(([,init])=>(init as any)?.method==='POST')!;
  expect(JSON.parse((post[1] as any).body)).toEqual({decision:'APPROVED',reviewNote:'Have a good trip',expectedVersion:1});
  html=renderToStaticMarkup(render());
  expect(html).toContain('Approved Ava Lee’s request.');
  // The list reloads after the decision, so the answered request leaves it.
  expect(fetcher.mock.calls.filter(([path,init])=>(init as any)?.method!=='POST'&&!String(path).includes('/search/')).length).toBe(2);
 });
 it('asks only for the queued students, and links the record when a name cannot be read (any school size)',async()=>{
  const other='44444444-4444-4444-8444-444444444444';
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(path:any)=>{
   const url=String(path);
   if(url.includes('/search/results/STUDENT/'))return new Response('{}',{status:403});
   return envelope({...queue,items:[{...item,studentProfileId:other}]});
  });
  render();harness.effects.splice(0).forEach(fn=>fn());await flush();
  render();harness.effects.splice(0).forEach(fn=>fn());await flush();
  const html=renderToStaticMarkup(render());
  const lookups=fetcher.mock.calls.map(([path])=>String(path)).filter(url=>url.includes('/search/'));
  expect(lookups).toEqual([`/api/v1/organizations/${id}/schools/${schoolId}/search/results/STUDENT/${other}`]);
  expect(html).toContain(`href="/staff/search/${id}/${schoolId}/STUDENT/${other}"`);expect(html).toContain('Open student record');expect(html).not.toContain('A student');
 });
 it('names a single day once and a range as first to last day',()=>{
  expect(absenceDays('2026-10-18T16:00:00.000Z','2026-10-18T18:00:00.000Z')).not.toContain('–');
  expect(absenceDays('2026-10-18T16:00:00.000Z','2026-10-21T16:00:00.000Z')).toContain('–');
 });
});
