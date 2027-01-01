'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SaasPlanChange, SaasPlanChangesView } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { fill } from '../location-changes/copy';
import styles from '../location-changes/location-changes.module.css';
import { formatUsd } from '../money';
import { planChangesCopy, type PlanChangesCopy } from './copy';
import { PlanChangeError, planChangesApi, type PlanChangesApi } from './http';

/**
 * 0828 (owner, David 2027-01-01): a Done With You school can move back to HON OS "any time, effective at the next bill, no
 * partial refund" (a founder to the founder price). Shown on the subscription page only to a paying school that has a
 * smaller plan to move to, or a change to show. The confirmed total is sent so the server refuses if it changed meanwhile;
 * a retry after an unknown answer reuses the same key, and a change left waiting is finished with "Check again".
 */
type Read = { state: 'LOADING' } | { state: 'READY'; view: SaasPlanChangesView } | { state: 'HIDDEN' };
type Option = SaasPlanChangesView['options'][number];

const locale = (language: string) => language === 'ko' ? 'ko-KR' : language === 'es' ? 'es-US' : 'en-US';
const money = (minor: number, language: string) => formatUsd(minor, locale(language));

export function PlanChangesView(p: {
  c: PlanChangesCopy; language: string; view: SaasPlanChangesView; chosen: Option | null; busy: boolean; message: { text: string; error: boolean } | null;
  onChoose(option: Option): void; onCancel(): void; onConfirm(): void; onResume(changeId: string): void;
}): React.ReactElement | null {
  const { c, view: v, chosen } = p;
  if (!v.plan) return null;
  const plan = v.plan, per = (minor: number) => fill(plan.billingInterval === 'ANNUAL' ? c.perYear : c.perMonth, { amount: money(minor, p.language) });
  const pending = v.changes.some((x) => x.status === 'PENDING_PROVIDER'), up = !!chosen && chosen.basePriceMinor > plan.basePriceMinor;
  return <section className={styles.section} data-testid="plan-changes">
    <h2>{c.title}</h2>
    <p className={styles.total} data-testid="plan-changes-current">{fill(c.current, { plan: plan.planName, total: per(plan.recurringTotalMinor) })}</p>
    {plan.nextBillAt ? <p className={styles.meta}>{fill(c.nextBill, { date: new Date(plan.nextBillAt).toLocaleDateString(locale(p.language), { dateStyle: 'long' }) })}</p> : null}
    {p.message ? <p className={styles.notice} role={p.message.error ? 'alert' : 'status'} data-testid="plan-changes-message">{p.message.text}</p> : null}
    {pending ? <p className={styles.notice} role="status">{c.pending}</p> : null}
    {v.options.length ? <p className={styles.meta}>{c.intro}</p> : null}
    {!chosen && v.options.length ? <ul className={styles.list}>{v.options.map((o) => <li key={o.offerId} className={styles.row}>
      <span><strong>{fill(c.option, { plan: o.planName, total: per(o.recurringTotalMinor) })}</strong><br/>
        <small className={styles.meta}>{fill(c.credits, { credits: o.monthlyPremiumCredits.toLocaleString(locale(p.language)) })}</small></span>
      <button type="button" className={styles.secondary} disabled={!v.canChange || p.busy} data-testid="plan-choose" onClick={() => p.onChoose(o)}>{fill(c.choose, { plan: o.planName })}</button></li>)}</ul> : null}
    {chosen ? <div className={styles.form} data-testid="plan-confirm-form">
      <p className={styles.total}>{fill(up ? c.upConfirmTitle : c.confirmTitle, { plan: chosen.planName })}</p>
      <p className={styles.meta} data-testid="plan-confirm-body">{fill(up ? c.upConfirmBody : c.confirmBody, { total: per(chosen.recurringTotalMinor), current: plan.planName })}</p>
      <div className={styles.actions}><button type="button" className={styles.primary} disabled={p.busy} onClick={p.onConfirm} data-testid="plan-confirm">{p.busy ? c.busy : up ? c.upConfirm : c.confirm}</button>
        <button type="button" className={styles.secondary} disabled={p.busy} onClick={p.onCancel}>{c.cancel}</button></div>
    </div> : null}
    {v.changes.length ? <><h3>{c.history}</h3><ul className={styles.list}>{v.changes.map((x) => <li key={x.changeId} className={styles.row}>
      <span>{fill(c.kind, { from: x.fromPlanName, to: x.toPlanName })}</span>
      <small className={styles.meta}>{x.status === 'APPLIED' ? c.statusApplied : x.status === 'PENDING_PROVIDER' ? c.statusPending : c.statusFailed}</small>
      {x.status === 'PENDING_PROVIDER' ? <button type="button" className={styles.secondary} disabled={p.busy} data-testid="plan-check-again" onClick={() => p.onResume(x.changeId)}>{p.busy ? c.busy : c.checkAgain}</button> : null}</li>)}</ul></> : null}
  </section>;
}

function resultText(c: PlanChangesCopy, change: SaasPlanChange, language: string): { text: string; error: boolean } {
  if (change.status === 'APPLIED') return { text: change.toBasePriceMinor > change.fromBasePriceMinor
    ? fill(c.upDone, { plan: change.toPlanName, amount: money(change.proratedAmountMinor ?? 0, language) })
    : fill(c.done, { plan: change.toPlanName }), error: false };
  if (change.status === 'PENDING_PROVIDER') return { text: c.pending, error: false };
  return { text: c.failed[change.failureReason ?? 'PROVIDER_REJECTED'], error: true };
}

export function PlanChanges({ schoolId, api = planChangesApi }: { schoolId: string | null; api?: PlanChangesApi }): React.ReactElement | null {
  const { preferences } = useLocale();
  const c = planChangesCopy(preferences.language);
  const [read, setRead] = useState<Read>({ state: 'LOADING' });
  const [refresh, setRefresh] = useState(0);
  const [chosen, setChosen] = useState<Option | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const pendingKey = useRef<{ key: string; body: string } | null>(null);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!schoolId) return;
    let live = true;
    // Someone who may not change the plan, or a read that fails, simply does not see this section.
    api.read(schoolId).then((view) => { if (live) setRead({ state: 'READY', view }); }, () => { if (live) setRead({ state: 'HIDDEN' }); });
    return () => { live = false; };
  }, [api, schoolId, refresh]);
  const finish = useCallback((r: { change: SaasPlanChange }) => {
    if (!mounted.current) return;
    pendingKey.current = null; setBusy(false); setChosen(null); setMessage(resultText(c, r.change, preferences.language)); setRefresh((n) => n + 1);
  }, [c]);
  const onConfirm = useCallback(() => {
    if (!schoolId || !chosen || busy) return;
    const input = { toOfferId: chosen.offerId, expectedRecurringTotalMinor: chosen.recurringTotalMinor }, body = JSON.stringify(input);
    if (pendingKey.current?.body !== body) pendingKey.current = { key: crypto.randomUUID(), body };
    setBusy(true); setMessage(null);
    api.change(schoolId, input, pendingKey.current.key).then(finish, (e) => {
      if (!mounted.current) return;
      const code = e instanceof PlanChangeError ? e.code : 'UNKNOWN', uncertain = e instanceof PlanChangeError ? e.uncertain : true;
      if (!uncertain && code !== 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE') pendingKey.current = null;
      setBusy(false);
      setMessage({ text: c.errors[code] ?? (uncertain || code === 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE' ? c.errors.UNKNOWN! : c.errors.OTHER!), error: true });
      if (code === 'SAAS_PLAN_PRICE_CONFIRMATION_REQUIRED' || code === 'SAAS_PLAN_CHANGE_IN_PROGRESS') { setChosen(null); setRefresh((n) => n + 1); }
    });
  }, [schoolId, chosen, busy, api, c, finish]);
  const onResume = useCallback((changeId: string) => {
    if (!schoolId || busy) return;
    setBusy(true); setMessage(null);
    api.resume(schoolId, changeId).then(finish, (e) => {
      if (!mounted.current) return;
      const code = e instanceof PlanChangeError ? e.code : 'UNKNOWN';
      setBusy(false); setMessage({ text: c.errors[code] ?? c.errors.UNKNOWN!, error: true }); setRefresh((n) => n + 1);
    });
  }, [schoolId, busy, api, c, finish]);
  if (!schoolId || read.state !== 'READY' || !read.view.plan || (!read.view.options.length && !read.view.changes.length)) return null;
  return <PlanChangesView c={c} language={preferences.language} view={read.view} chosen={chosen} busy={busy} message={message}
    onChoose={(o) => { setMessage(null); setChosen(o); }} onCancel={() => { if (!busy) { setChosen(null); pendingKey.current = null; } }}
    onConfirm={onConfirm} onResume={onResume}/>;
}
