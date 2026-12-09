'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { HON_CANCEL_NOTE_MAX, HON_CANCEL_REASONS, validateHonCancelInput, type HonCancelInput, type HonCancelKind, type HonCancelReason,
  type HonCancelRequest, type HonCancelState } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { SupportError, keepForRetry, supportApi, type SupportApi, type SupportScope } from './http';
import { cancelText, type CancelKey } from './cancel-copy';
import styles from './support.module.css';

/**
 * 0777 Cancel or pause HON OS (owner decision 2026-12-09: paid pause, $29 a month, up to 3 months). Three short steps; the
 * owner's choice goes to HQ as a BILLING support case. Nothing is charged, paused or cancelled by this page.
 */
export type CancelDraft = Readonly<{ reason: HonCancelReason | ''; note: string; kind: HonCancelKind | ''; months: 1 | 2 | 3 }>;
export const EMPTY_CANCEL: CancelDraft = { reason: '', note: '', kind: '', months: 1 };
export type CancelStep = 'WHY' | 'OFFER' | 'CONFIRM';
export type CancelReadState = { state: 'LOADING' } | { state: 'DENIED' } | { state: 'UNAVAILABLE' } | { state: 'READY'; read: HonCancelState };
export type CancelOutcome = null | { kind: 'SENDING' } | { kind: 'DONE'; request: HonCancelRequest } | { kind: 'ERROR'; error: 'DENIED' | 'INVALID' | 'OPEN' | 'LIMIT' | 'UNKNOWN' };

/** The exact request for the draft, or null while a choice is missing. */
export function cancelInputFrom(d: CancelDraft): HonCancelInput | null {
  if (d.reason === '' || d.kind === '') return null;
  const note = d.note.trim();
  try {
    return validateHonCancelInput({ kind: d.kind, reason: d.reason, note: note === '' ? null : note, pauseMonths: d.kind === 'PAUSE' ? d.months : null });
  } catch { return null; }
}

export type CancelViewProps = Readonly<{ language: string; formattingLocale: string; read: CancelReadState; step: CancelStep; draft: CancelDraft;
  outcome: CancelOutcome; locked: boolean; onDraft?: (d: CancelDraft) => void; onStep?: (s: CancelStep) => void; onSend?: () => void }>;

export function HonCancelView(p: CancelViewProps): React.ReactElement {
  const t = (k: CancelKey, vars?: Record<string, string>) => cancelText(p.language, k, vars);
  const shell = (body: React.ReactNode) => <main className={styles.page} data-hon-cancel><h1>{t('title')}</h1>{body}</main>;
  if (p.read.state !== 'READY') {
    const key: CancelKey = p.read.state === 'LOADING' ? 'loading' : p.read.state === 'DENIED' ? 'denied' : 'unavailable';
    return shell(<p role={p.read.state === 'LOADING' ? 'status' : 'alert'} data-cancel-state={p.read.state}>{t(key)}</p>);
  }
  const r = p.read.read, price = String(r.pauseMonthlyUsd), d = p.draft, set = (x: Partial<CancelDraft>) => p.onDraft?.({ ...d, ...x });
  const date = (iso: string) => new Intl.DateTimeFormat(p.formattingLocale, { dateStyle: 'medium' }).format(new Date(iso));
  const helpLink = <p><a href="/staff/help">{t('help')}</a></p>;
  if (p.outcome?.kind === 'DONE') return shell(<><p role="status" data-cancel-sent>{t('sent')}</p>{helpLink}</>);
  if (r.open) return shell(<section data-cancel-open><h2>{t('openTitle')}</h2>
    <p>{t('openLine', { kind: t(r.open.kind), date: date(r.open.createdAt), status: t(r.open.status) })}</p><p>{t('openHelp')}</p>{helpLink}</section>);
  if (!r.canRequest) return shell(<><p data-cancel-owner-only>{t('ownerOnly')}</p>{helpLink}</>);
  const error = p.outcome?.kind === 'ERROR' ? <p role="alert" data-cancel-error={p.outcome.error}>{t(p.outcome.error === 'DENIED' ? 'errorDenied'
    : p.outcome.error === 'INVALID' ? 'errorInvalid' : p.outcome.error === 'OPEN' ? 'errorOpen' : p.outcome.error === 'LIMIT' ? 'errorLimit' : 'errorUnknown')}</p> : null;
  const input = cancelInputFrom(d);
  if (p.step === 'WHY') return shell(<form onSubmit={(e) => { e.preventDefault(); if (d.reason) p.onStep?.('OFFER'); }} data-cancel-step="WHY">
    <fieldset><legend>{t('whyTitle')}</legend><p>{t('whyHelp')}</p>
      {HON_CANCEL_REASONS.map((reason) => <label key={reason}><input type="radio" name="reason" value={reason} checked={d.reason === reason}
        onChange={() => set({ reason })}/>{t(reason)}</label>)}
    </fieldset>
    <label>{t('note')}<textarea maxLength={HON_CANCEL_NOTE_MAX} rows={3} value={d.note} onChange={(e) => set({ note: e.target.value })}/></label>
    <button type="submit" disabled={!d.reason}>{t('next')}</button></form>);
  if (p.step === 'OFFER') return shell(<form onSubmit={(e) => { e.preventDefault(); if (d.kind) p.onStep?.('CONFIRM'); }} data-cancel-step="OFFER">
    <fieldset><legend>{t('offerTitle')}</legend>
      <label data-cancel-choice="PAUSE"><input type="radio" name="kind" value="PAUSE" checked={d.kind === 'PAUSE'} onChange={() => set({ kind: 'PAUSE' })}/>
        <strong>{t('pauseTitle')}</strong> {t('pauseBody', { price })}</label>
      {d.kind === 'PAUSE' && <label>{t('months')}<select value={d.months} onChange={(e) => set({ months: Number(e.target.value) as 1 | 2 | 3 })}>
        <option value={1}>{t('month1')}</option><option value={2}>{t('month2')}</option><option value={3}>{t('month3')}</option></select></label>}
      <label data-cancel-choice="TALK"><input type="radio" name="kind" value="TALK" checked={d.kind === 'TALK'} onChange={() => set({ kind: 'TALK' })}/>
        <strong>{t('talkTitle')}</strong> {t('talkBody')}</label>
      <label data-cancel-choice="CANCEL"><input type="radio" name="kind" value="CANCEL" checked={d.kind === 'CANCEL'} onChange={() => set({ kind: 'CANCEL' })}/>
        <strong>{t('cancelTitle')}</strong> {t('cancelBody')}</label>
    </fieldset>
    <button type="button" onClick={() => p.onStep?.('WHY')}>{t('back')}</button> <button type="submit" disabled={!d.kind}>{t('next')}</button></form>);
  const kind = d.kind || 'TALK', months = t(d.months === 1 ? 'month1' : d.months === 2 ? 'month2' : 'month3');
  return shell(<section data-cancel-step="CONFIRM"><h2>{t('confirmTitle')}</h2>
    <p>{t(`confirm${kind}` as CancelKey, { months, price })}</p>{d.reason && <p>{t('reasonLine', { reason: t(d.reason) })}</p>}
    <p>{t('notYet')}</p>{error}
    <button type="button" disabled={p.locked} onClick={() => p.onStep?.('OFFER')}>{t('back')}</button>{' '}
    <button type="button" disabled={p.locked || !input} onClick={() => p.onSend?.()} data-cancel-send>
      {p.outcome?.kind === 'SENDING' ? t('sending') : p.outcome?.kind === 'ERROR' && p.outcome.error === 'UNKNOWN' ? t('tryAgain') : t(`send${kind}` as CancelKey)}</button>
  </section>);
}

/** Pending command kept only while its outcome is unknown, so Try again replays the identical request and key. */
type Pending = Readonly<{ key: string; scope: SupportScope; body: HonCancelInput; fingerprint: string }>;

export function HonCancel({ api = supportApi }: { api?: SupportApi }): React.ReactElement {
  const { preferences, formattingLocale } = useLocale();
  const shell = useSchoolShell(), selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [read, setRead] = useState<CancelReadState>({ state: 'LOADING' });
  const [step, setStep] = useState<CancelStep>('WHY'), [draft, setDraft] = useState<CancelDraft>(EMPTY_CANCEL), [outcome, setOutcome] = useState<CancelOutcome>(null);
  const [refresh, setRefresh] = useState(0);
  const gen = useRef(0), privacy = useRef(0), mounted = useRef(false), sending = useRef(false), pending = useRef<Pending | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; gen.current++; privacy.current++; pending.current = null; }; }, []);
  useEffect(() => onShellPrivacyEvent(() => {
    concealShellPrivateNow(); gen.current++; privacy.current++; pending.current = null;
    setRead({ state: 'LOADING' }); setStep('WHY'); setDraft(EMPTY_CANCEL); setOutcome(null);
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);
  useEffect(() => {
    const current = ++gen.current, shown = privacy.current;
    if (!orgId || !schoolId) return;
    const owned = () => mounted.current && current === gen.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.cancelState({ organizationId: orgId, schoolId }, signal, owned).then((r) => { if (owned()) setRead({ state: 'READY', read: r }); },
      (e) => { if (owned() && !abort.signal.aborted) setRead({ state: e instanceof SupportError && e.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, orgId, schoolId, refresh]);

  const onSend = useCallback(async () => {
    const body = cancelInputFrom(draft);
    if (!body || !orgId || !schoolId || sending.current) return;
    const fingerprint = JSON.stringify(body);
    if (pending.current?.fingerprint !== fingerprint) pending.current = { key: globalThis.crypto.randomUUID(), scope: { organizationId: orgId, schoolId }, body, fingerprint };
    const request = pending.current, shown = privacy.current;
    sending.current = true; setOutcome({ kind: 'SENDING' });
    try {
      const done = await api.requestCancel(request.scope, request.body, request.key, AbortSignal.timeout(30000), () => mounted.current && shown === privacy.current);
      pending.current = null;
      if (mounted.current && shown === privacy.current) { setOutcome({ kind: 'DONE', request: done }); setRefresh((n) => n + 1); }
    } catch (error) {
      if (!keepForRetry(error)) pending.current = null;
      const kind = error instanceof SupportError ? error.kind : 'UNKNOWN';
      const mapped = kind === 'DENIED' ? 'DENIED' : kind === 'INVALID' ? 'INVALID' : kind === 'CLOSED' ? 'OPEN' : kind === 'LIMIT' ? 'LIMIT' : 'UNKNOWN';
      if (mounted.current && shown === privacy.current) setOutcome({ kind: 'ERROR', error: mapped });
    } finally { sending.current = false; }
  }, [api, draft, orgId, schoolId]);

  return <HonCancelView language={preferences.language} formattingLocale={formattingLocale} read={read} step={step} draft={draft} outcome={outcome}
    locked={outcome?.kind === 'SENDING'} onDraft={(d) => { setDraft(d); if (outcome?.kind === 'ERROR' && outcome.error !== 'UNKNOWN') setOutcome(null); }}
    onStep={setStep} onSend={() => { void onSend(); }}/>;
}
