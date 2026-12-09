'use client';
import React, { useEffect, useRef, useState } from 'react';
import { OWNER_INVITATION_CONFIRMATION, accountClosed, validateOwnerInvitation, validateOwnerAccountReceipt, type OwnerInvitation, type HqSchoolDirectoryEntry } from '@hon/contracts';
import { HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT, reportConfirmedSessionInvalidation } from '../session-invalidation';
import { accountRequest, AccountError } from './http';
import { dropOwnerInvite, readOwnerInvite } from '../owner-invite/store';
import { validateOwnerInvitationEmailReceipt } from '@hon/contracts';
import styles from './workbench.module.css';
import { verifyHqSchoolDirectorySnapshot } from '../hq-school-directory-http';
type School=HqSchoolDirectoryEntry;
type Command=Readonly<{path:string;body:Readonly<Record<string,unknown>>;key:string;identity:string;kind:'invite'|'revoke'|'accept'}>;
/** `organization`: HQ invite fixed to one organization (via one of its locations), always for the whole group. */
export function SchoolOwnerInvitations({hq=false,organization}:{hq?:boolean;organization?:Readonly<{schoolId:string;organizationName:string}>}) {
  const [hidden,setHidden]=useState(false),[verified,setVerified]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[schools,setSchools]=useState<School[]>([]),[school,setSchool]=useState(''),[items,setItems]=useState<OwnerInvitation[]>([]),[email,setEmail]=useState(''),[token,setToken]=useState(''),[invitation,setInvitation]=useState(''),[confirmed,setConfirmed]=useState(false),[retry,setRetry]=useState(false),[receipt,setReceipt]=useState(''),[shared,setShared]=useState<Readonly<{invitationId:string;token:string;schoolId:string}>|null>(null),[group,setGroup]=useState(false),[mail,setMail]=useState(''),[mailing,setMailing]=useState(false);
  const life=useRef({mounted:false,concealed:false,busy:false,epoch:0,identity:'',sensitive:false,mountId:0});
  const pending=useRef<Command|null>(null),read=useRef<AbortController|null>(null),kept=useRef(false);
  const fixed=hq&&organization?organization:null,target=fixed?fixed.schoolId:school,whole=fixed?true:group;
  const conceal=()=>{ const s=life.current; if(!s.sensitive&&!s.identity&&!pending.current&&!s.busy)return; s.concealed=true;s.epoch++;read.current?.abort();setHidden(true);setVerified(false);setSchools([]);setItems([]);setReceipt('');setShared(null);setMail('');setMessage('');setToken('');setEmail('');setInvitation('');setConfirmed(false); };
  useEffect(()=>{
    life.current.mounted=true;life.current.mountId++;
    // Focus loss (window blur, tab hidden) deliberately does NOT conceal: it fires for window.confirm,
    // copying the token into another app and ordinary tab switches, and wiping the form there lost
    // owner work and silently dropped commands. Concealment stays on leaving the page, session
    // invalidation and school-context change. HQ does not hide on leaving the page either (owner, 2026-11-26).
    const events=[...(hq?[]:[['pagehide',conceal]] as const),[HON_SESSION_INVALIDATED_EVENT,conceal],[HON_SCHOOL_CONTEXT_CHANGED_EVENT,conceal]] as const;
    for(const [e,h] of events)window.addEventListener(e,h);
    return ()=>{life.current.mounted=false;life.current.epoch++;read.current?.abort();pending.current=null;for(const[e,h]of events)window.removeEventListener(e,h);};
  },[hq]);
  // An invitation opened from its email button is kept for this tab; fill it in once (acceptance only).
  useEffect(()=>{ if(hq||kept.current)return; kept.current=true; const k=readOwnerInvite(); if(k){setInvitation(k.invitationId);setToken(k.token);} },[hq]);
  /** HQ: HON emails the recorded invitation's link to the address the invitation holds. The ID and token stay below as a fallback. */
  async function emailInvitation(target:Readonly<{invitationId:string;token:string;schoolId:string}>){
    if(life.current.concealed||!life.current.mounted)return;
    setMailing(true);setMail('Emailing the invitation…');
    try{const r=validateOwnerInvitationEmailReceipt(await accountRequest('hq/school-owner-invitations/email',new AbortController().signal,{body:{schoolId:target.schoolId,invitationId:target.invitationId,token:target.token},key:crypto.randomUUID()}));
      if(!life.current.mounted)return;
      setMail(r.delivery==='SENT'?`Invitation emailed to ${r.email}. They press the button in the email, sign in with that address and accept.`
        :r.delivery==='NOT_SENT'?'The email could not be sent. Try again, or share the ID and token below.':'We could not confirm the email was sent. Check with the owner before sending again, or share the ID and token below.');
    }catch(e){if(!life.current.mounted)return;
      setMail(e instanceof AccountError&&e.code==='ACCOUNT_EMAIL_OFF'?'Email sending is off, so nothing was emailed. Share the ID and token below.'
        :e instanceof AccountError&&e.status===429?'Please wait up to 60 seconds, then email it again.':'The invitation could not be emailed. Share the ID and token below, or try again.');}
    finally{if(life.current.mounted)setMailing(false);}
  }
  async function verify() {
    if(life.current.busy)return;
    const s=life.current,instance=s.mountId,epoch=++s.epoch,controller=new AbortController(); read.current?.abort();read.current=controller;s.sensitive=true;s.busy=true;setBusy(true);
    try {
      const me=await fetch('/api/identity/me',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal});
      if(me.status===401)reportConfirmedSessionInvalidation(); if(!me.ok)throw new AccountError(me.status,'SIGN_IN_REQUIRED');
      const identity=(await me.json()).data?.externalSubject;
      if(typeof identity!=='string')throw new AccountError(401,'SIGN_IN_REQUIRED');
      if(s.identity&&s.identity!==identity) { pending.current=null;throw new AccountError(403,'ACCOUNT_CHANGED_RESTART_REQUIRED'); }
      if(hq){ const scope=await accountRequest('hq/session',controller.signal) as {hqRole?:string}; if(scope.hqRole!=='HON_HQ_OWNER')throw new AccountError(403,'HQ_OWNER_REQUIRED'); }
      if(!s.mounted||s.epoch!==epoch)return;
      s.identity=identity;s.concealed=false;setHidden(false);setVerified(true);setRetry(!!pending.current);setMessage('Access verified. Choose an explicit action; no command was repeated.');
    } catch(e){ if(s.mounted&&s.epoch===epoch){s.concealed=true;setHidden(true);setVerified(false);setMessage(e instanceof AccountError?e.code:'Access could not be verified.');} }
    finally{if(s.mounted&&s.mountId===instance){s.busy=false;setBusy(false);}}
  }
  async function load(path:string,apply:(v:unknown)=>void){
    const s=life.current;if(s.busy||s.concealed||!verified)return;const instance=s.mountId,epoch=++s.epoch,c=new AbortController();read.current?.abort();read.current=c;s.busy=true;s.sensitive=true;setBusy(true);setMessage('Loading authorized records…');
    try{const v=await accountRequest(path,c.signal);if(s.mounted&&s.epoch===epoch&&!s.concealed){apply(v);setMessage('Authorized records loaded.');}}
    catch(e){if(s.mounted&&s.epoch===epoch&&!s.concealed){if(e instanceof AccountError&&e.status===403)conceal();setSchools([]);setItems([]);setMessage(e instanceof AccountError?e.code:'Read unavailable.');}}
    finally{if(s.mounted&&s.mountId===instance){s.busy=false;setBusy(false);}}
  }
  async function execute(command:Command){
    const s=life.current;if(s.busy)return;
    if(s.concealed||!verified||command.identity!==s.identity){setMessage('Not submitted. Access must be verified again before this action can run. Select Verify access, then try again.');return;}
    const instance=s.mountId;pending.current=command;s.busy=true;s.sensitive=true;setBusy(true);setRetry(true);setMessage('Command in progress. Do not discard this view.');
    // Command lifetime is independent of read epochs/focus loss; never abort an unsettled consequential request.
    try{const result=await accountRequest(command.path,new AbortController().signal,{body:command.body,key:command.key});
      if(!s.mounted||s.mountId!==instance||s.concealed)return;
      if(command.kind==='accept'){validateOwnerAccountReceipt(result);dropOwnerInvite();setReceipt('School-owner account bound. Operating access depends on separate authorized entitlements. No payment or AI credits were activated.');}
      else{const i=validateOwnerInvitation(result);setItems([i]);
        if(command.kind==='invite'){const sent=Object.freeze({invitationId:i.invitationId,token:String(command.body.token),schoolId:i.schoolId});setShared(sent);setReceipt('Invitation recorded.');void emailInvitation(sent);}
        else{setShared(null);setReceipt('Invitation and its own owner grant revoked. Other authority is unchanged.');}}
      pending.current=null;setRetry(false);setMessage('Verified command receipt received.');
    }catch(e){if(!s.mounted||s.mountId!==instance||s.concealed)return;
      setMessage(e instanceof AccountError&&command.kind==='accept'&&e.code==='ACCOUNT_REVIEW_REQUIRED'?'This login cannot become a school owner because it already has HQ access or a role at another school. Ask HQ to invite a different email address, then sign in with that one.':e instanceof AccountError?(e.status===429?'Please wait up to 60 seconds, then explicitly retry the exact request. This attempt was not submitted; any earlier unknown outcome remains unresolved.':e.code):'Outcome unknown. Retry the exact request explicitly after checking access.');
      if(e instanceof AccountError&&e.status>=400&&e.status<500&&e.status!==429){pending.current=null;setRetry(false);if(e.status===403)conceal();}
    }finally{if(s.mounted&&s.mountId===instance){s.busy=false;setBusy(false);}}
  }
  const start=(kind:Command['kind'],body:Record<string,unknown>)=>{
    if(pending.current||life.current.busy)return;
    void execute(Object.freeze({kind,path:kind==='accept'?'account/school-owner-invitations/accept':kind==='revoke'?'hq/school-owner-invitations/revoke':'hq/school-owner-invitations',body:Object.freeze({...body}),key:crypto.randomUUID(),identity:life.current.identity}));
  };
  async function copy(value:string,what:string){
    try{if(!navigator.clipboard?.writeText)throw new Error('clipboard unavailable');await navigator.clipboard.writeText(value);if(life.current.mounted)setMessage(what+' copied. Paste it only into your approved secure channel.');}
    catch{if(life.current.mounted)setMessage('Copy failed. Select the '+what.toLowerCase()+' text and copy it by hand.');}
  }
  const selectAll=(e:{target:{select:()=>void}})=>e.target.select();
  return <section className={styles.page} aria-label={fixed?'Invite the organization owner':hq?'School-owner invitations':'Accept school-owner invitation'} data-owner-invite-organization={fixed?'':undefined}>
    {fixed?<h2>Invite the organization owner</h2>:<h1>{hq?'School-owner invitations':'Welcome to HON OS'}</h1>}
    <p>{fixed?`One invitation makes this person the owner of every location in ${fixed.organizationName}, including locations added later. Roles and authority are assigned by the server.`:hq?'Invite an owner to an existing HQ-approved school. Roles and school authority are assigned by the server.':'Sign in using the verified email named in your invitation, then accept it explicitly.'}</p>
    <p>Account creation does not activate paid access, billing, trials or AI credits. Password and MFA recovery use your configured identity provider. A changed identity requires HQ review.</p>
    <p role="status" aria-live="polite" aria-atomic="true">{message||'No protected records loaded.'}</p>
    <a href="/auth/login">Sign in / recover identity-provider account</a>
    {(!verified||hidden)&&<div><p>{hidden?'Private account information is concealed. Verify access to continue.':'Verify your account before continuing.'}</p><button disabled={busy} onClick={()=>void verify()}>Verify access</button></div>}
    {verified&&!hidden&&<>
      {receipt&&<p className={styles.notice}>{receipt}</p>}
      {hq&&shared&&mail&&<p className={styles.notice} role="status" data-owner-invite-email="">{mail}</p>}
      {hq&&shared&&<button type="button" disabled={mailing} onClick={()=>void emailInvitation(shared)}>Email the invitation again</button>}
      {hq&&shared&&<aside aria-label="Recorded invitation to share">
        <label>Invitation ID<input value={shared.invitationId} readOnly autoComplete="off" onFocus={selectAll}/></label>
        <button type="button" onClick={()=>void copy(shared.invitationId,'Invitation ID')}>Copy invitation ID</button>
        <label>Recorded invitation token<input value={shared.token} readOnly autoComplete="off" spellCheck={false} onFocus={selectAll}/></label>
        <button type="button" onClick={()=>void copy(shared.token,'Recorded token')}>Copy recorded token</button>
        <p>This is the exact token recorded for this invitation. It stays here until you leave this page.</p>
      </aside>}
      {retry&&<aside><p>The exact request remains in private memory. Retry requires your action. Abandoning local recovery cannot reverse a server action; a full page reload loses this request.</p><button disabled={busy} onClick={()=>pending.current&&void execute(pending.current)}>Retry exact request</button><button disabled={busy} onClick={()=>{if(window.confirm('Abandon local recovery? This cannot reverse an action already committed by HON.')){pending.current=null;setRetry(false);}}}>Abandon local recovery</button></aside>}
      <fieldset disabled={busy||retry}>
        {hq?<>
          {!fixed&&<><button type="button" onClick={()=>void load('hq/schools',v=>{const d=accountClosed(v,['directory']);setSchools(verifyHqSchoolDirectorySnapshot(d.directory).schools);})}>Load approved schools</button>
          <label>Approved school<select value={school} onChange={e=>{setSchool(e.target.value);setItems([]);setReceipt('');}}><option value="">Select a school</option>{schools.map(s=><option value={s.schoolId} key={s.schoolId}>{s.organizationDisplayName} — {s.schoolDisplayName}</option>)}</select></label></>}
          <button type="button" disabled={!target} onClick={()=>void load('hq/schools/'+target+'/owner-invitations',v=>{if(!Array.isArray(v))throw new Error();setItems(v.map(validateOwnerInvitation));})}>Review invitations (latest 50)</button>
          <label>Owner email<input type="email" value={email} onChange={e=>setEmail(e.target.value.toLowerCase())}/></label>
          {fixed?<p>Whole organization: owner of every location, including locations added later.</p>:<label><input type="checkbox" name="groupOwner" checked={group} onChange={e=>setGroup(e.target.checked)}/>Whole group: owner of every location in this school's organization, including locations added later</label>}
          <label>Private invitation token<input value={token} readOnly autoComplete="off" spellCheck={false} onFocus={selectAll}/></label>
          <button type="button" disabled={!token} onClick={()=>void copy(token,'Token')}>Copy token</button>
          <button type="button" onClick={()=>{const b=crypto.getRandomValues(new Uint8Array(32));setToken(btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''));}}>Generate private token</button>
          <p>Keep this token out of URLs, logs and browser storage. Send the ID and token through your approved secure channel. Expires in 24 hours.</p>
          <button type="button" disabled={!target||!email||!token} onClick={()=>{const s=fixed?{schoolId:fixed.schoolId}:schools.find(x=>x.schoolId===school);if(s&&window.confirm(whole?'Invite this email as owner of every location in this organization?':'Invite this email as owner of the selected school?'))start('invite',whole?{schoolId:s.schoolId,email,token,ttlHours:24,scope:'GROUP'}:{schoolId:s.schoolId,email,token,ttlHours:24});}}>Record owner invitation</button>
          <ul>{items.map(i=><li key={i.invitationId}><p>{i.email} — {i.status}</p><p>Invitation ID: {i.invitationId}</p><p>Expires: {i.expiresAt}</p>{i.status!=='REVOKED'&&<button type="button" onClick={()=>{if(window.confirm('Revoke this invitation and the owner access it created (for a whole-group invitation, at every location)?'))start('revoke',{invitationId:i.invitationId});}}>Revoke invitation / bound grant</button>}</li>)}</ul>
        </>:<>
          <label>Invitation ID<input value={invitation} onChange={e=>setInvitation(e.target.value)} autoComplete="off"/></label>
          <label>Private invitation token<input type="password" value={token} onChange={e=>setToken(e.target.value)} autoComplete="off"/></label>
          <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>I am the invited school owner and explicitly accept this account invitation.</label>
          <button type="button" disabled={!confirmed||!invitation||!token} onClick={()=>start('accept',{invitationId:invitation,token,confirmation:OWNER_INVITATION_CONFIRMATION})}>Accept invitation</button>
          {receipt&&<a href="/staff/entry">Open staff workspace</a>}
        </>}
      </fieldset>
    </>}
  </section>;
}
