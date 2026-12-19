'use client';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { SaasLivePaymentProgramView } from '@hon/contracts';
import { HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import styles from '../hq-founder-billing/hq-founder-billing.module.css';
import { LIVE_SWITCH_PHRASE, LivePaymentsError, keepForRetry, livePaymentsApi, type LivePaymentsApi, type LivePaymentsErrorKind, type LiveSwitchAction } from './http';

export type LivePaymentsRead = { state: 'LOADING' } | { state: 'READY'; view: SaasLivePaymentProgramView } | { state: LivePaymentsErrorKind };
const utc = (iso: string) => `${new Date(iso).toLocaleString('en-US', { timeZone: 'UTC' })} UTC`;
const NOTICE: Record<Exclude<LivePaymentsRead['state'], 'READY'>, string> = {
  LOADING: 'Loading the payment switches…', SESSION: 'Your session ended. Sign in again to see the payment switches.',
  DENIED: 'The payment switches are visible only to the HQ owner and billing operators.',
  UNAVAILABLE: 'The payment switches are unavailable right now. Nothing is assumed.',
  INVALID: 'The payment switches could not be verified. Nothing is shown.',
  CHANGED: 'The payment switches changed. Refresh to see the current state.',
  NOT_CONFIGURED: 'The payment switches are unavailable right now. Nothing is assumed.',
  NEEDS_LIVE: 'The payment switches are unavailable right now. Nothing is assumed.',
  UNKNOWN: 'The payment switches are unavailable right now. Nothing is assumed.',
};
const COMMAND_ERROR: Record<LivePaymentsErrorKind, string> = {
  SESSION: 'Your session ended. Nothing was changed by this page.',
  DENIED: 'Only the HQ owner can change a payment switch. Nothing changed.',
  INVALID: 'That request was not accepted as sent. Check the typed words and try again. Nothing changed.',
  CHANGED: 'The switch changed since this page loaded. Nothing changed; refresh and try again.',
  NOT_CONFIGURED: 'This server does not have the live Stripe keys for this switch yet, so nothing changed. Add them on the server first.',
  NEEDS_LIVE: 'Paid access can be turned on only while HON OS plans take real payments. Nothing changed.',
  UNAVAILABLE: 'The outcome is not known. Send the same request again; it will not be applied twice.',
  UNKNOWN: 'The outcome is not known. Send the same request again; it will not be applied twice.',
};
const SERVER: Record<SaasLivePaymentProgramView['apiMode'], string> = {
  OFF: 'This server has no Stripe keys for this yet.',
  TEST: 'This server runs with Stripe test keys. Add the live keys on the server before turning this on.',
  LIVE: 'This server runs with the live Stripe keys.',
};
const newKey = () => crypto.randomUUID();

type SwitchProps = { action: LiveSwitchAction; version: number; title: string; explain: string; button: string; danger: boolean;
  blocked: string | null; api: LivePaymentsApi; onChanged: () => void };
/** One HQ owner step. The database decides authority again; this page only sends the request. */
export function LiveSwitchForm({ action, version, title, explain, button, danger, blocked, api, onChanged }: SwitchProps): React.ReactElement {
  const id = useId();
  const phrase = LIVE_SWITCH_PHRASE[action];
  const [note, setNote] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const retry = useRef<string | null>(null);
  const owned = useRef(true);
  useEffect(() => () => { owned.current = false; }, []);
  const ready = blocked === null && typed.trim() === phrase && note.trim().length >= 1 && note.trim().length <= 200;
  const submit = async () => {
    const key = retry.current ?? newKey(); retry.current = key;
    setBusy(true); setMessage(null);
    try { await api.set(action, version, note, typed, key, new AbortController().signal, () => owned.current); retry.current = null; if (owned.current) onChanged(); }
    catch (error) {
      if (!keepForRetry(error)) retry.current = null;
      if (owned.current) setMessage(COMMAND_ERROR[error instanceof LivePaymentsError ? error.kind : 'UNKNOWN']);
    } finally { if (owned.current) setBusy(false); }
  };
  const edit = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => { set(e.target.value); retry.current = null; };
  return <form className={`${styles.form} ${danger ? styles.danger : ''}`} data-switch={action} onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void submit(); }}>
    <h3>{title}</h3>
    <p className={styles.meta}>{explain}</p>
    {blocked && <p className={styles.warnText} role="note">{blocked}</p>}
    <label className={styles.field} htmlFor={`${id}-note`}>Your note for the record (for example who approved it and when)
      <input id={`${id}-note`} maxLength={200} value={note} disabled={busy || blocked !== null} onChange={edit(setNote)} autoComplete="off"/></label>
    <label className={styles.field} htmlFor={`${id}-typed`}>Type <code>{phrase}</code> to confirm
      <input id={`${id}-typed`} maxLength={40} value={typed} disabled={busy || blocked !== null} onChange={edit(setTyped)} autoComplete="off" spellCheck={false}/></label>
    <button type="submit" className={styles.primary} disabled={busy || !ready}>{busy ? 'Saving…' : retry.current ? 'Send the same request again' : button}</button>
    {message && <p className={styles.error} role="status">{message}</p>}
  </form>;
}

type ScreenProps = { read: LivePaymentsRead; onRefresh: () => void; renderSwitch?: (props: Omit<SwitchProps, 'api' | 'onChanged'>) => React.ReactNode };
export function LivePaymentsScreen({ read, onRefresh, renderSwitch }: ScreenProps): React.ReactElement {
  const head = <div className={styles.head}>
    <div><h1>Payments</h1><p className={styles.intro}>Turn real money on or off. HON OS plans (schools paying HON) and tuition (families paying their school) are separate switches. Both start off, and only the HQ owner can change them.</p></div>
    <button type="button" className={styles.secondary} onClick={onRefresh} disabled={read.state === 'LOADING'}>Refresh</button>
  </div>;
  if (read.state !== 'READY') return <main className={styles.page} data-hq-live-payments={read.state}>{head}<p className={styles.notice} role="status">{NOTICE[read.state]}</p></main>;
  const { program: p, apiMode, tuitionApiMode } = read.view;
  const plansLive = p.status === 'LIVE', tuitionLive = p.tuitionStatus === 'LIVE', paidOn = p.paidAccessStatus === 'ON';
  const chip = (live: boolean) => <span className={styles.chip} data-kind={live ? 'warn' : 'ok'}>{live ? 'Real money' : 'Off'}</span>;
  return <main className={styles.page} data-hq-live-payments="READY">
    {head}
    <p className={styles.meta}>Last changed {utc(p.changedAt)}{p.authorizationReference ? ` · note: ${p.authorizationReference}` : ''}. Card details are never stored by HON.</p>
    <section className={styles.card} data-live-plans={p.status}>
      <div className={styles.cardHead}><h2>HON OS plans</h2>{chip(plansLive)}</div>
      <p className={styles.meta}>{SERVER[apiMode]}</p>
      <dl className={styles.grid}><div><dt>Open live sign-ups</dt><dd>{p.openLiveBindings}</dd></div></dl>
      {renderSwitch?.(plansLive
        ? { action: 'TURN_OFF', version: p.version, danger: false, blocked: null, title: 'Stop new live sign-ups', button: 'Stop new live sign-ups',
          explain: 'New schools go back to test checkout. Schools already paying keep their plan and their renewals keep being charged.' }
        : { action: 'TURN_ON_LIVE', version: p.version, danger: true, blocked: apiMode === 'LIVE' ? null : SERVER[apiMode], title: 'Take real payments', button: 'Take real payments',
          explain: 'From now on a school that subscribes pays real money with a real card on Stripe. Test sign-ups already open stay test.' })}
    </section>
    <section className={styles.card} data-paid-access={p.paidAccessStatus}>
      <div className={styles.cardHead}><h2>Paid access</h2><span className={styles.chip} data-kind={paidOn ? 'warn' : 'ok'}>{paidOn ? 'On' : 'Off'}</span></div>
      <p className={styles.meta}>{paidOn
        ? 'A verified live payment turns the school’s plan on until its paid period ends, plus 7 days. Each renewal extends it, and it ends by itself if the school stops paying.'
        : 'A payment is recorded but does not turn a school’s plan on yet.'}</p>
      <dl className={styles.grid}>
        <div><dt>Schools on a paid plan</dt><dd>{p.paidAccessSchools}</dd></div>
        <div><dt>Paid plans waiting for review</dt><dd>{p.accessReviewsOpen}</dd></div>
      </dl>
      {renderSwitch?.(paidOn
        ? { action: 'TURN_OFF_PAID_ACCESS', version: p.version, danger: true, blocked: null, title: 'Stop paid access', button: 'Stop paid access',
          explain: 'Emergency stop. Payments still settle, but none turns a plan on or extends one; those wait for review. Schools keep the time they already paid for.' }
        : { action: 'TURN_ON_PAID_ACCESS', version: p.version, danger: true,
          blocked: !plansLive ? 'Turn on real payments for HON OS plans first.' : apiMode === 'LIVE' ? null : SERVER[apiMode],
          title: 'Turn plans on when paid', button: 'Turn on paid access',
          explain: 'From now on a verified live payment turns the school’s plan on, and existing schools that subscribe move onto their paid plan. Test payments never turn a plan on.' })}
    </section>
    <section className={styles.card} data-live-tuition={p.tuitionStatus}>
      <div className={styles.cardHead}><h2>Tuition</h2>{chip(tuitionLive)}</div>
      <p className={styles.meta}>{SERVER[tuitionApiMode]}</p>
      <dl className={styles.grid}><div><dt>Live school connections</dt><dd>{p.liveTuitionConnections}</dd></div></dl>
      {renderSwitch?.(tuitionLive
        ? { action: 'TURN_OFF_TUITION', version: p.version, danger: true, blocked: null, title: 'Stop all live tuition', button: 'Stop all live tuition',
          explain: 'Emergency stop. No new live tuition charge starts until this is turned on again, autopay included. Payments already in progress still finish, and schools stay connected.' }
        : { action: 'TURN_ON_LIVE_TUITION', version: p.version, danger: true, blocked: tuitionApiMode === 'LIVE' ? null : SERVER[tuitionApiMode], title: 'Take real tuition', button: 'Take real tuition',
          explain: 'Schools connect their own Stripe account again in live mode, then families pay real money to the school. HON takes no fee. Test connections stop charging.' })}
    </section>
  </main>;
}

export function HqLivePayments({ api = livePaymentsApi }: { api?: LivePaymentsApi }): React.ReactElement {
  const [read, setRead] = useState<LivePaymentsRead>({ state: 'LOADING' });
  const [revision, setRevision] = useState(0);
  const owned = useRef(true);
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => {
    const end = () => { owned.current = false; inFlight.current?.abort(); setRead({ state: 'SESSION' }); };
    window.addEventListener(HON_SESSION_INVALIDATED_EVENT, end);
    return () => window.removeEventListener(HON_SESSION_INVALIDATED_EVENT, end);
  }, []);
  useEffect(() => {
    const controller = new AbortController(); inFlight.current = controller; owned.current = true;
    setRead({ state: 'LOADING' });
    api.load(controller.signal, () => owned.current).then((view) => { if (!controller.signal.aborted) setRead({ state: 'READY', view }); },
      (error: unknown) => { if (!controller.signal.aborted) setRead({ state: error instanceof LivePaymentsError ? error.kind : 'UNAVAILABLE' }); });
    return () => { owned.current = false; controller.abort(); };
  }, [api, revision]);
  const refresh = useCallback(() => setRevision((r) => r + 1), []);
  return <LivePaymentsScreen read={read} onRefresh={refresh}
    renderSwitch={(props) => <LiveSwitchForm key={`${props.action}:${props.version}`} {...props} api={api} onChanged={refresh}/>}/>;
}
