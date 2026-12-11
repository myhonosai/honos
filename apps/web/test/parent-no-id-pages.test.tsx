import React from 'react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
const harness=vi.hoisted(()=>({slots:[] as any[],cursor:0,effects:[] as (()=>void|(()=>void))[]}));
vi.mock('react',async importOriginal=>{
 const actual=await importOriginal<typeof import('react')>();
 const same=(a:any[],b:any[])=>a.length===b.length&&a.every((value,i)=>value===b[i]);
 const hooks={
  useState(initial:any){const i=harness.cursor++;if(!(i in harness.slots))harness.slots[i]=typeof initial==='function'?initial():initial;return[harness.slots[i],(value:any)=>{harness.slots[i]=typeof value==='function'?value(harness.slots[i]):value;}];},
  useRef(initial:any){const i=harness.cursor++;return harness.slots[i]??(harness.slots[i]={current:initial});},
  useEffect(effect:()=>void,deps:any[]){const i=harness.cursor++;if(!harness.slots[i]||!same(harness.slots[i].deps,deps)){harness.slots[i]={deps};harness.effects.push(effect);}},
 };return{...actual,...hooks,default:{...actual,...hooks}};
});
import { ParentAchievements, awardDay } from '../src/components/parent-achievements';
import { DocumentAcknowledgementDesk } from '../src/components/document-workbench';

const id=(n:number)=>`${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const schoolId=id(1),familyId=id(2),ava=id(3),ben=id(4);
const envelope=(data:unknown)=>Response.json({data,meta:{requestId:id(9),correlationId:id(9)}});
const only=(data:unknown)=>Response.json({data});
const families={choices:[{schoolId,schoolName:'Sunrise',familyId,familyName:'Lee family',accessLevel:'PRIMARY_GUARDIAN',current:true}],needsChoice:false};
const definition=(name:string)=>({id:id(5),version:1,name,description:'Helped a new student warm up.',category:'TEAMWORK',ageBand:'CHILD',visualToken:'STAR',status:'ACTIVE'});
const awards=(student:string,name:string)=>({studentProfileId:student,items:[{id:id(6),awardedOn:'2026-11-02',definition:definition(name)}],nextAfter:null});
const text=(tree:any):string=>tree==null||typeof tree==='boolean'?'':typeof tree==='string'||typeof tree==='number'?String(tree):Array.isArray(tree)?tree.map(text).join(''):text(tree.props?.children);
const nodes=(tree:any,type:string):any[]=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(value=>nodes(value,type)):[...(tree.type===type?[tree]:[]),...nodes(tree.props?.children,type)];
const hrefs=(tree:any):string[]=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(hrefs):[...(typeof tree.props?.href==='string'?[tree.props.href]:[]),...hrefs(tree.props?.children)];
const flush=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};
const run=async(render:()=>any)=>{render();harness.effects.splice(0).forEach(fn=>fn());await flush();return render();};
beforeEach(()=>{harness.slots=[];harness.cursor=0;harness.effects=[];});
afterEach(()=>{vi.restoreAllMocks();});

describe('parent achievements find the family and children by themselves',()=>{
 const render=()=>{harness.cursor=0;return ParentAchievements();};
 it('loads the first child, lets the parent switch child, and never shows an ID box',async()=>{
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(path:any)=>{
   const url=String(path);
   if(url==='/api/v1/parent/families')return only(families);
   if(url==='/api/v1/parent/planned-absences/context')return envelope({children:[{studentProfileId:ava,displayName:'Ava Lee'},{studentProfileId:ben,displayName:'Ben Lee'}]});
   if(url.startsWith(`/api/v1/parent/students/${ava}/achievements`))return envelope(awards(ava,'Great teammate'));
   if(url.startsWith(`/api/v1/parent/students/${ben}/achievements`))return envelope(awards(ben,'Perfect week'));
   return new Response('{}',{status:404});
  });
  let page=await run(render);
  expect(fetcher).toHaveBeenCalledWith(`/api/v1/parent/students/${ava}/achievements?schoolId=${schoolId}&familyId=${familyId}`,expect.anything());
  let words=text(page);
  expect(words).toContain('Ava Lee’s achievements');expect(words).toContain('Great teammate');expect(words).toContain('Teamwork');expect(words).toContain(awardDay('2026-11-02'));
  expect(words).not.toMatch(/UUID|record ID|STAR/);expect(nodes(page,'input')).toHaveLength(0);
  nodes(page,'button').find(b=>text(b)==='Ben Lee').props.onClick();await flush();page=render();words=text(page);
  expect(words).toContain('Ben Lee’s achievements');expect(words).toContain('Perfect week');expect(words).not.toContain('Great teammate');
 });
 it('sends a viewer without the child list to the family page, and asks a parent with several families to choose first',async()=>{
  vi.spyOn(globalThis,'fetch').mockImplementation(async(path:any)=>String(path)==='/api/v1/parent/families'?only(families):new Response('{}',{status:403,headers:{'Content-Type':'application/json'}}));
  let page=await run(render);
  expect(text(page)).toContain('Your family’s achievements are on your family page');
  expect(hrefs(page)).toContain('/parent/journey');
  harness.slots=[];harness.effects=[];vi.restoreAllMocks();
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>only({choices:[{...families.choices[0],current:false},{...families.choices[0],familyId:id(7),current:false}],needsChoice:true}));
  page=await run(render);
  expect(text(page)).toContain('Choose which family to show first');
 });
 it('shows the date the school typed, whatever the time zone',()=>{expect(awardDay('2026-01-01')).toMatch(/2026/);expect(awardDay('2026-01-01')).toMatch(/Jan/);});
});

describe('parent documents list what the school shared',()=>{
 const render=()=>{harness.cursor=0;return DocumentAcknowledgementDesk({parent:true});};
 const doc={id:id(3),templateId:id(4),versionId:id(5),versionNumber:2,audience:'PARENT',title:'Mat safety rules',content:'Bow in.',contentHash:'a'.repeat(64),publishedAt:'2026-11-01T00:00:00.000Z',current:true};
 it('picks the document by title from the parent list, then reads it from the same school',async()=>{
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(path:any)=>{
   const url=String(path);
   if(url==='/api/v1/parent/families')return only(families);
   if(url===`/api/v1/parent/schools/${schoolId}/documents/publications`)return envelope([doc,{...doc,id:id(6),title:'Old rules',current:false}]);
   if(url===`/api/v1/parent/schools/${schoolId}/documents/publications/${doc.id}`)return envelope(doc);
   return new Response('{}',{status:404});
  });
  let page=await run(render);
  const options=nodes(page,'option').map(text);
  expect(options).toEqual(['Choose a document',expect.stringContaining('Mat safety rules')]);
  expect(text(page)).not.toMatch(/UUID|record ID/);expect(nodes(page,'input')).toHaveLength(0);
  nodes(page,'select')[0].props.onChange({target:{value:doc.id}});page=render();
  await nodes(page,'form')[0].props.onSubmit({preventDefault(){}});page=render();
  expect(fetcher).toHaveBeenLastCalledWith(`/api/v1/parent/schools/${schoolId}/documents/publications/${doc.id}`,expect.anything());
  expect(text(page)).toContain('Bow in.');expect(text(page)).toContain('Confirm you have read it');
 });
 it('says so plainly when nothing is shared',async()=>{
  vi.spyOn(globalThis,'fetch').mockImplementation(async(path:any)=>String(path)==='/api/v1/parent/families'?only(families):envelope([]));
  const page=await run(render);
  expect(text(page)).toContain("Your school hasn't shared any documents with you yet.");expect(nodes(page,'form')).toHaveLength(0);
 });
});

describe('document conflicts read plainly',()=>{
 it('tells a parent who already confirmed a version what happened',async()=>{
  const { documentRequest } = await import('../src/components/documents/document-http');
  vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response('{}',{status:409,headers:{'Content-Type':'application/json'}}));
  await expect(documentRequest('/api/v1/parent/schools/x/documents/publications/y/acknowledgements',{},'k')).rejects.toThrow('You already confirmed this version');
 });
});
