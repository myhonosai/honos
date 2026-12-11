'use client';
import React, { useEffect, useRef, useState } from 'react';
import type { MembershipPlanCatalog, MembershipPlanListing, MembershipPlanSetup, MembershipPlanVersionSummary, SchoolOrganizationMembershipPlan } from '@hon/contracts';
import { schoolOrganizationPlansApi } from '../organization-crm/http';
import { useLocale } from '../localization/provider';
import { loadCurrentStaffReportingSchool } from '../current-staff-reporting-school-http';
import { loadStaffReportingSchools, type StaffReportingSchoolChoice } from '../staff-reporting-schools-http';
import { StaffDashboardAccessError } from '../staff-dashboard-http';
import { PlanAccessError, PlanRejectedError, PlanUnknownError, readPlanCatalog, readPlanSetups, sendPlanRequest, type PlanRequest, type PlanScope } from './http';
import { OPTION_FREQUENCY_LABELS, optionSummary } from './presentation';
import { MembershipPlanEditor } from './editor';
import { MembershipPlanTerms } from './terms';
import styles from './plans.module.css';

export function SchoolMembershipCatalog(): React.ReactElement {
  const { money } = useLocale();
  const [scope, setScope] = useState<PlanScope | null>(null), [choices, setChoices] = useState<StaffReportingSchoolChoice[]>([]), [choice, setChoice] = useState('');
  const [catalog, setCatalog] = useState<MembershipPlanCatalog | null>(null), [setups, setSetups] = useState<Record<string, MembershipPlanSetup>>({}), [editing, setEditing] = useState<{ plan: MembershipPlanListing | null; copy?: MembershipPlanListing } | null>(null);
  const [receipt, setReceipt] = useState<MembershipPlanVersionSummary | null>(null), [pending, setPending] = useState<PlanRequest | null>(null);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('');
  // 0747: plans this location got from its organization (Organization CRM). Without an answer every plan shows as the school's own;
  // the server still refuses a new version of a Locked plan.
  const [fromOrg, setFromOrg] = useState<ReadonlyMap<string, SchoolOrganizationMembershipPlan>>(new Map());
  const active = useRef(false), epoch = useRef(0), abort = useRef<AbortController | null>(null), feedback = useRef<HTMLParagraphElement | null>(null);
  function clear(): void { epoch.current++; abort.current?.abort(); active.current = false; setBusy(false); setScope(null); setFromOrg(new Map()); setChoices([]); setChoice(''); setCatalog(null); setSetups({}); setEditing(null); setReceipt(null); setPending(null); setMessage(''); setError(''); }
  function denied(): void { clear(); setError('Your session or plan-management access is unavailable. Sign in again or choose an authorized school.'); }
  // QA 2026-12-10: the plans open by themselves (no "Load my school plans" click). Leaving the window still clears them;
  // coming back loads them again from the server.
  const left = useRef(false);
  useEffect(() => {
    const leave = (): void => { left.current = true; clear(); }, hidden = (): void => { if (document.visibilityState === 'hidden') leave(); };
    const back = (): void => { if (left.current && document.visibilityState !== 'hidden') { left.current = false; void load(true); } };
    window.addEventListener('pagehide', leave); window.addEventListener('blur', leave); document.addEventListener('visibilitychange', hidden);
    window.addEventListener('focus', back); document.addEventListener('visibilitychange', back);
    void load(true);
    return () => { epoch.current++; abort.current?.abort(); window.removeEventListener('pagehide', leave); window.removeEventListener('blur', leave); document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (message || error) feedback.current?.focus(); }, [message, error]);
  async function load(resolveSchool: boolean): Promise<void> {
    if (active.current || pending || editing) return;
    const generation = ++epoch.current, controller = new AbortController(); abort.current?.abort(); abort.current = controller; active.current = true;
    setBusy(true); setCatalog(null); setReceipt(null); setError(''); setMessage('Loading school membership plans…');
    try {
      let target = scope;
      if (resolveSchool) {
        setScope(null); setChoices([]); setChoice('');
        const current = await loadCurrentStaffReportingSchool(); if (generation !== epoch.current) return;
        if (current.state === 'RESOLVED') target = { organizationId: current.organizationId, schoolId: current.schoolId };
        else {
          const selection = await loadStaffReportingSchools(); if (generation !== epoch.current) return;
          if (selection.state !== 'SELECTION_REQUIRED') throw new Error('A school could not be selected. Open your school workspace and try again.');
          setChoices(selection.schools); setMessage('Choose an authorized school to load its membership plans.'); return;
        }
      } else if (!target) {
        const selected = choices.find(c => c.schoolId === choice); if (!selected) throw new Error('Choose an authorized school.');
        target = { organizationId: selected.organizationId, schoolId: selected.schoolId };
      }
      if (!target) throw new Error('Choose an authorized school.');
      const data = await readPlanCatalog(target, controller.signal); if (generation !== epoch.current) return;
      const options = await readPlanSetups(target, controller.signal); if (generation !== epoch.current) return;
      // Only setups of the exact listed version are shown; anything else waits for a reload.
      setSetups(Object.fromEntries(options.setups.filter(x => data.plans.some(p => p.planId === x.planId && p.version === x.version)).map(x => [x.planId, x])));
      setScope(target); setCatalog(data); setMessage(data.plans.length ? 'Current published plans loaded.' : 'This school has no published membership plans yet.');
      schoolOrganizationPlansApi.read(target, controller.signal, () => generation === epoch.current)
        .then(o => { if (generation === epoch.current) setFromOrg(new Map(o.plans.map(x => [x.planId, x]))); }, () => { if (generation === epoch.current) setFromOrg(new Map()); });
    } catch (e) {
      if (generation !== epoch.current) return;
      if (e instanceof PlanAccessError || e instanceof StaffDashboardAccessError && [401, 403].includes(e.status)) denied();
      else { setCatalog(null); setMessage(''); setError(e instanceof Error ? e.message : 'The catalog is unavailable.'); }
    } finally { if (generation === epoch.current) { active.current = false; setBusy(false); } }
  }
  async function publish(request: PlanRequest): Promise<void> {
    if (active.current || !scope || request.kind === 'draft' || pending && pending !== request) return;
    const generation = epoch.current, controller = new AbortController(); abort.current = controller; active.current = true;
    setBusy(true); setError(''); setMessage('Publishing reviewed terms…');
    try {
      const result = await sendPlanRequest(request, controller.signal); if (generation !== epoch.current) return;
      if (result.kind === 'draft') throw new Error('Unexpected result.');
      setPending(null); setCatalog(null); setSetups({}); setEditing(null); setReceipt(result.plan);
      setMessage(`${result.replayed ? 'Previously recorded' : 'Recorded'} plan version ${result.plan.version}. Existing memberships keep their original terms. Reload the catalog to verify its current contents.`);
    } catch (e) {
      if (generation !== epoch.current) return;
      setMessage('');
      if (e instanceof PlanAccessError) denied();
      else {
        if (e instanceof PlanUnknownError) setPending(request);
        else { setPending(null); if (e instanceof PlanRejectedError && (e.status === 404 || ['MEMBERSHIP_PLAN_VERSION_STALE','IDEMPOTENCY_KEY_REUSED'].includes(e.code))) { setCatalog(null); setEditing(null); } }
        setError(e instanceof Error ? e.message : 'Publishing could not be verified.');
      }
    } finally { if (generation === epoch.current) { active.current = false; setBusy(false); } }
  }
  async function takeUpdate(plan: MembershipPlanListing): Promise<void> {
    if (active.current || !scope) return;
    const generation = epoch.current, controller = new AbortController(); abort.current = controller; active.current = true;
    setBusy(true); setError(''); setMessage('Taking your organization\u2019s newest version…');
    try {
      await schoolOrganizationPlansApi.takeUpdate(scope, plan.planId, crypto.randomUUID(), controller.signal, () => generation === epoch.current);
      if (generation !== epoch.current) return;
      setCatalog(null); setSetups({}); setFromOrg(new Map());
      setMessage(`${plan.displayName} now has your organization\u2019s newest terms as a new version. People already on it keep theirs. Reload the catalog to see it.`);
    } catch {
      if (generation !== epoch.current) return;
      setMessage(''); setError('The update could not be confirmed. Reload the catalog before trying again.');
    } finally { if (generation === epoch.current) { active.current = false; setBusy(false); } }
  }
  const selectedName = scope ? choices.find(c => c.schoolId === scope.schoolId)?.schoolName : null;
  return <main className={styles.page}>
    <nav aria-label="Membership navigation"><a href="/staff/crm/leads">CRM leads and enrollment</a><a href="/staff/launch">School setup</a><a href="/staff/command-center">School Command Center</a><a href="/staff/billing/membership-changes">Pause and cancel rules</a></nav>
    <header><p className={styles.kicker}>SCHOOL MEMBERSHIPS</p><h1>Membership plans</h1><p>Each plan is one membership type with the ways families can pay for it.</p></header>
    <aside className={styles.intro}><strong>Plans and payment options</strong><p>Add a plan, then add its payment options: monthly, a set number of payments, paid in full, with or without a down payment. Each student’s memberships are on their contact card. Changing a plan saves a new version; people already on it keep theirs. Nothing here charges anyone.</p></aside>
    <section className={styles.panel} aria-labelledby="catalog-school"><h2 id="catalog-school">{scope ? selectedName ?? 'Your school' : busy ? 'Loading your plans…' : 'Choose your school'}</h2>
      {!scope && !choices.length && <p>Load plans using your signed-in school access. Publishing and revisions require plan-management permission.</p>}
      {choices.length > 0 && !scope && <label>School location<select aria-label="School location" disabled={busy} value={choice} onChange={e => setChoice(e.target.value)}><option value="">Choose a school</option>{choices.map(c => <option key={c.schoolId} value={c.schoolId}>{c.schoolName} · {c.organizationName}</option>)}</select></label>}
      <div className={styles.actions}><button type="button" disabled={busy || pending !== null || editing !== null || choices.length > 0 && !scope && !choice} onClick={() => void load(!scope && !choices.length)}>{scope ? 'Reload catalog' : choices.length ? 'Load selected school plans' : 'Load my school plans'}</button>
        {scope && <button type="button" disabled={busy || pending !== null} onClick={clear}>Change school</button>}
        {catalog && <button type="button" disabled={busy || pending !== null || editing !== null} onClick={() => { setEditing({ plan: null }); setReceipt(null); setMessage(''); setError(''); }}>New plan</button>}</div>
    </section>
    {(message || error) && <p ref={feedback} tabIndex={-1} role={error ? 'alert' : 'status'} className={error ? styles.error : styles.notice}>{error || message}</p>}
    {pending && <section className={styles.review} aria-label="Unverified plan action"><p>An action may already have completed. This saved retry uses exactly the original terms and request key.</p><div className={styles.actions}>
      <button type="button" disabled={busy} onClick={() => void publish(pending)}>Retry exact plan request</button>
      <button type="button" disabled={busy} onClick={() => { setPending(null); setCatalog(null); setEditing(null); setError(''); setMessage('Local retry discarded. This does not undo any recorded action. Reload the catalog before starting again.'); }}>Discard local retry</button></div></section>}
    {editing && scope && catalog && <MembershipPlanEditor key={`${scope.schoolId}:${editing.plan?.planId ?? (editing.copy ? `copy-${editing.copy.planId}` : 'new')}:${editing.plan?.version ?? 0}`} scope={scope} selected={editing.plan} copyOf={editing.copy ?? null} setup={editing.plan ? setups[editing.plan.planId] ?? null : editing.copy ? setups[editing.copy.planId] ?? null : null} programs={catalog.programs} disabled={busy || pending !== null} onPublish={request => void publish(request)} onCancel={() => { setEditing(null); setError(''); }} />}
    {receipt && <section className={styles.panel} aria-labelledby="plan-receipt"><h2 id="plan-receipt">Recorded publication: {receipt.displayName}</h2><p>Historical publication receipt. Reload the catalog for the current version.</p><MembershipPlanTerms plan={receipt}/></section>}
    {catalog && <section aria-labelledby="catalog-plans"><h2 id="catalog-plans">Plans</h2>{!catalog.plans.length ? <p>No plans yet. Add the first plan for this school.</p> : <div className={styles.grid}>{catalog.plans.map(plan => {
      const setup = setups[plan.planId], org = fromOrg.get(plan.planId), locked = org?.mode === 'LOCKED';
      return <article key={plan.planId} className={styles.card} data-organization={org?.mode}>
        <p className={styles.kicker}>{plan.availability === 'AVAILABLE' ? 'OFFERED' : 'HIDDEN FROM NEW STUDENTS'}</p><h3>{plan.displayName}</h3>
        {org && <p data-testid="plan-organization">{locked ? 'Set by your organization. Only Organization CRM can change it.' : 'From your organization. You can change it here.'}</p>}
        {org?.newerVersion && <p>Your organization has a newer version.{' '}
          <button type="button" disabled={busy || pending !== null || editing !== null} onClick={() => void takeUpdate(plan)}>Take update for {plan.displayName}</button></p>}
        <p>{plan.programName ?? 'No program'}{setup?.classesPerWeek ? ` · ${setup.classesPerWeek} classes a week` : ''}</p>
        {setup ? <ul className={styles.options} aria-label={`${plan.displayName} payment options`}>{setup.paymentOptions.map(o => <li key={o.optionNo}>
          <strong>{o.label ?? OPTION_FREQUENCY_LABELS[o.billingFrequency]}</strong><br/>{optionSummary(o, plan.currency, money)}{o.checkoutEnabled ? '' : ' · not on checkout pages'}</li>)}</ul>
          : <MembershipPlanTerms plan={plan} programName={plan.programName}/>}
        {!!setup?.features.length && <ul className={styles.features}>{setup.features.map(f => <li key={f}>{f}</li>)}</ul>}
        {plan.description && <p>{plan.description}</p>}
        {!locked && <button type="button" disabled={busy || pending !== null || editing !== null} onClick={() => { setEditing({ plan }); setReceipt(null); setMessage(''); setError(''); }}>Edit {plan.displayName}</button>}
        <button type="button" disabled={busy || pending !== null || editing !== null} aria-label={`Duplicate ${plan.displayName}`} onClick={() => { setEditing({ plan: null, copy: plan }); setReceipt(null); setMessage(''); setError(''); }}>Duplicate</button>
      </article>; })}</div>}</section>}
  </main>;
}
