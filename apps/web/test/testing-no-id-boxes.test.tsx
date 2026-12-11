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
const scope=vi.hoisted(()=>({value:{organizationId:'11111111-1111-4111-8111-111111111111',schoolId:'22222222-2222-4222-8222-222222222222'} as any}));
vi.mock('../src/components/school-shell/page-school',()=>({useShellSchool:()=>scope.value,useShellSchoolInto:()=>scope.value,ManualSchoolFields:({children}:any)=>children}));
const reads=vi.hoisted(()=>({calls:[] as (string|null)[]}));
vi.mock('../src/components/belt-tests/http',()=>({beltTestApi:{read:async(_s:any,testId:string|null)=>{reads.calls.push(testId);return testId?{canPromote:true,curricula:[],tests:[],test:detail}:{canPromote:true,curricula:[],tests:[summary],test:null};},command:async()=>{throw new Error('no commands');}}}));
const id=(n:number)=>`${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const testId=id(3),candidateId=id(4),rankId=id(5);
const {summary,detail}=vi.hoisted(()=>({summary:{} as any,detail:{} as any}));
Object.assign(summary,{testId,name:'Winter belt test',startsAt:'2026-12-20T17:00:00.000Z',status:'OPEN',curriculumId:id(6),curriculumName:'Kids',revision:1,kind:'IN_PERSON',feeCents:0,paymentItem:null,location:null,dates:[]});
Object.assign(detail,{...summary,ranks:[],summary:{eligible:2,registered:1,paid:0,unpaidCents:0},students:[
 {enrollmentId:id(7),givenName:'Ava',familyName:'Lee',active:true,currentRankId:null,currentRankName:null,candidateId,candidateVersion:2,result:'PASSED',testing:true,testDate:null,paid:true,beltSize:null,nextRankId:rankId,decision:'PROMOTED'},
 {enrollmentId:id(8),givenName:'Ben',familyName:'Ng',active:true,currentRankId:null,currentRankName:null,candidateId:null,candidateVersion:null,result:null,testing:false,testDate:null,paid:false,beltSize:null,nextRankId:null,decision:null}]});
import { TestingCertificateWorkbench, plainCertificateError } from '../src/components/testing-certificate-workbench';
import { TestingScorecardWorkbench } from '../src/components/testing-scorecard-workbench';
import { BeltTestCandidatePicker } from '../src/components/belt-tests/candidate-picker';

const response=(data:unknown)=>Response.json({data,meta:{requestId:id(9),correlationId:id(9)}});
const text=(tree:any):string=>tree==null||typeof tree==='boolean'?'':typeof tree==='string'||typeof tree==='number'?String(tree):Array.isArray(tree)?tree.map(text).join(''):text(tree.props?.children);
// Expands function components (the picker) so its selects are in the tree, the way React would render them.
const expand=(tree:any):any=>!tree||typeof tree!=='object'?tree:Array.isArray(tree)?tree.map(expand):typeof tree.type==='function'&&tree.type===BeltTestCandidatePicker?expand(tree.type(tree.props)):{...tree,props:{...tree.props,children:expand(tree.props?.children)}};
const nodes=(tree:any,type:string):any[]=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(value=>nodes(value,type)):[...(tree.type===type?[tree]:[]),...nodes(tree.props?.children,type)];
const flush=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};
const settle=async(render:()=>any)=>{for(let i=0;i<4;i++){render();harness.effects.splice(0).forEach(fn=>fn());await flush();}return render();};
beforeEach(()=>{harness.slots=[];harness.cursor=0;harness.effects=[];reads.calls=[];});
afterEach(()=>{vi.restoreAllMocks();});

describe('certificate records in the school shell',()=>{
 const render=()=>{harness.cursor=0;return expand(TestingCertificateWorkbench());};
 it('picks the belt test and the student by name, opens the record by itself, and shows no ID boxes',async()=>{
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>response({certificate:{testingCandidateId:candidateId,targetRankId:rankId,candidateVersion:2,status:'ELIGIBLE_TO_ISSUE',certificate:null}}));
  let page=await settle(render);
  expect(text(page)).toContain('Certificate records');expect(text(page)).not.toMatch(/UUID|record ID|Action Engine/);expect(nodes(page,'input')).toHaveLength(0);
  expect(nodes(page,'option').map(text)).toContain('Winter belt test · '+new Date('2026-12-20T17:00:00.000Z').toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'}));
  nodes(page,'select')[0].props.onChange({target:{value:testId}});page=await settle(render);
  expect(reads.calls).toEqual([null,testId]);
  const students=nodes(page,'select')[1];expect(nodes(students,'option').map(text)).toEqual(['Choose a student','Ava Lee · Passed']);
  students.props.onChange({target:{value:candidateId}});await flush();page=render();
  expect(fetcher).toHaveBeenCalledWith(expect.stringContaining(candidateId),expect.anything());
  expect(text(page)).toContain('Ava Lee');expect(text(page)).toContain('Record certificate');expect(text(page)).not.toMatch(/Known target rank ID|candidate version/i);
 });
 it('explains in plain words why a student cannot get a certificate yet',()=>{
  expect(plainCertificateError('That known candidate is not eligible or available in your current school.')).toContain('need a Passed result and a Promoted decision');
  expect(plainCertificateError('anything else')).toBe('We couldn’t confirm that. Try again.');
 });
});

describe('scorecards in the school shell',()=>{
 const render=()=>{harness.cursor=0;return expand(TestingScorecardWorkbench());};
 it('opens a student from the picker and records a note with plain labels',async()=>{
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>response({scorecard:{testingCandidateId:candidateId,testingEventId:testId,candidateVersion:2,testingEventVersion:1,scorecardId:null,scorecardVersion:0,evaluations:[],evaluationsLimited:false}}));
  let page=await settle(render);
  expect(text(page)).toContain('Scorecards');expect(nodes(page,'input')).toHaveLength(0);expect(text(page)).not.toMatch(/UUID|Action Engine/);
  nodes(page,'select')[0].props.onChange({target:{value:testId}});page=await settle(render);
  nodes(page,'select')[1].props.onChange({target:{value:candidateId}});await flush();page=render();
  expect(fetcher.mock.calls[0]![0]).toContain(`testingCandidateId=${candidateId}`);expect(fetcher.mock.calls[0]![0]).toContain(`testingEventId=${testId}`);
  expect(text(page)).toContain('Ava Lee · Winter belt test');expect(text(page)).toContain('No notes yet');expect(text(page)).toContain('Save note');
 });
 it('falls back to the typed fields outside the school shell',async()=>{
  scope.value=null;try{harness.cursor=0;const page=TestingScorecardWorkbench();expect(text(page)).toContain('Testing candidate UUID');}finally{scope.value={organizationId:'11111111-1111-4111-8111-111111111111',schoolId:'22222222-2222-4222-8222-222222222222'};}
 });
});
