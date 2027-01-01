'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { AiAdChannel, AiAdPlanView, DesignDraftLanguage } from '@hon/contracts';
import styles from '../school-social/social.module.css';
import { toCents, type AdsScope } from './http';
import type { Boostable } from './meta-ads';
import { marcusText, type MarcusKey } from './marcus-copy';
import { MarcusAdsError, keepMarcusForRetry, marcusAdsApi, type MarcusAdsApi, type MarcusAdsRead, type MarcusLaunchResult, type MarcusSwitchResult } from './marcus-http';

type ReadState = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; read: MarcusAdsRead };
type Outcome = null | { kind: 'SENDING' } | { kind: 'DONE'; text: string } | { kind: 'ERROR'; error: MarcusAdsError['kind'] };
type Pending = Readonly<{ key: string; run: (api: MarcusAdsApi, key: string, signal: AbortSignal, owned: () => boolean) => Promise<unknown> }>;
export type MarcusAccount = Readonly<{ accountId: string; displayName: string }>;
export type MarcusAdsProps = Readonly<{ scope: AdsScope; language: string; locale: string; boostable: readonly Boostable[]; googleAccounts: readonly MarcusAccount[]; api?: MarcusAdsApi;
  /** After a change that may have created, turned on or paused an ad: the page reads its ads again and remounts this card,
   * handing the result back as notice so it is still shown. */
  onChanged?: (notice: string) => void; notice?: string | null }>;
const WORKING = ['PENDING', 'CONFIGURATION_REQUIRED', 'BLOCKED', 'SENDING'];
const LANGUAGES = ['en', 'ko', 'es'];

/**
 * Marketing > Ads: "Let Marcus run ads" (0829). The owner's switch and cap, the ask form and Marcus's recent plans. The parent
 * remounts this on a school change, blur or session end, so nothing here outlives the page that showed it. The server decides
 * every permission, the caps and what is launched; this card only asks and shows the verified answers.
 */
export function MarcusAds({ scope, language, locale, boostable, googleAccounts, api = marcusAdsApi, onChanged, notice = null }: MarcusAdsProps): React.ReactElement {
  const t = (key: MarcusKey, values?: Record<string, string | number>) => marcusText(language, key, values);
  const [read, setRead] = useState<ReadState>({ state: 'LOADING' });
  const [refresh, setRefresh] = useState(0);
  const [outcome, setOutcome] = useState<Outcome>(notice ? { kind: 'DONE', text: notice } : null);
  const [kept, setKept] = useState(false);
  const [form, setForm] = useState({ enabled: false, amount: '', pauseRunning: false, loaded: false });
  const [ask, setAsk] = useState({ goal: '', channel: (boostable.length || !googleAccounts.length ? 'META_BOOST' : 'GOOGLE_SEARCH') as AiAdChannel,
    targetId: '', accountId: googleAccounts.length === 1 ? googleAccounts[0]!.accountId : '', finalUrl: '' });
  const mounted = useRef(false), sending = useRef(false), pending = useRef<Pending | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; pending.current = null; }; }, []);

  const { organizationId, schoolId } = scope;
  useEffect(() => {
    const abort = new AbortController(), owned = () => mounted.current && !abort.signal.aborted;
    setRead({ state: 'LOADING' });
    api.read({ organizationId, schoolId }, AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]), owned).then(
      (r) => {
        if (!owned()) return;
        setRead({ state: 'READY', read: r });
        setForm((f) => f.loaded ? f : { enabled: r.switch.enabled, amount: r.switch.monthlyCapCents ? (r.switch.monthlyCapCents / 100).toFixed(2) : '', pauseRunning: false, loaded: true });
      },
      (error) => { if (owned()) setRead({ state: error instanceof MarcusAdsError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, organizationId, schoolId, refresh]);

  const send = useCallback(async (done: (value: unknown) => string) => {
    const request = pending.current;
    if (!request || sending.current) return;
    sending.current = true; setOutcome({ kind: 'SENDING' });
    let next: Outcome, keep = false;
    try {
      const value = await request.run(api, request.key, AbortSignal.timeout(90000), () => mounted.current && pending.current?.key === request.key);
      next = { kind: 'DONE', text: done(value) };
    } catch (error) {
      keep = keepMarcusForRetry(error);
      next = { kind: 'ERROR', error: error instanceof MarcusAdsError && error.kind !== 'SESSION' ? error.kind : 'UNKNOWN' };
    } finally { sending.current = false; }
    if (!mounted.current) return;
    if (pending.current?.key === request.key && !keep) pending.current = null;
    setKept(!!pending.current); setOutcome(next); setRefresh((n) => n + 1);
    if (next.kind === 'DONE' && changes.current) onChanged?.(next.text);
  }, [api, onChanged]);
  const lastDone = useRef<(value: unknown) => string>(() => t('done_switch')), changes = useRef(false);
  const start = (run: Pending['run'], done: (value: unknown) => string, changesAds = true) => {
    if (pending.current || sending.current) return;
    pending.current = { key: globalThis.crypto.randomUUID(), run }; lastDone.current = done; changes.current = changesAds;
    void send(done);
  };
  const locked = outcome?.kind === 'SENDING' || kept;
  const money = (cents: number, currency: string | null) => {
    try { return new Intl.NumberFormat(locale, { style: 'currency', currency: currency ?? 'USD' }).format(cents / 100); } catch { return (cents / 100).toFixed(2); }
  };
  const launchText = (value: unknown) => { const r = value as MarcusLaunchResult; return r.stopped ? t('stopped') : r.plan.launch ? (r.plan.launch.auto ? t('launched') : t('held')) : t(statusKey(r.plan)); };

  if (read.state !== 'READY') return <div className={styles.card} data-ads-marcus={read.state}>
    <h2>{t('title')}</h2>
    {read.state === 'LOADING' ? <p className={styles.meta} role="status">{t('loading')}</p>
      : <div className={styles.notice} role="alert"><p>{t(read.state === 'DENIED' ? 'denied' : 'unavailable')}</p>
        {read.state === 'UNAVAILABLE' && <button type="button" className={styles.secondary} onClick={() => setRefresh((n) => n + 1)}>{t('refresh')}</button>}</div>}
  </div>;

  const sw = read.read.switch, currency = sw.currency;
  const onSave = () => {
    const cents = form.amount.trim() === '' ? 0 : toCents(form.amount);
    if (cents === null || (form.enabled && cents === 0)) { setOutcome({ kind: 'ERROR', error: 'INVALID' }); return; }
    const input = { enabled: form.enabled, monthlyCapCents: cents, expectedVersion: sw.version, pauseRunning: !form.enabled && form.pauseRunning };
    start((a, key, signal, owned) => a.setSwitch(scope, input, key, signal, owned), (value) => {
      const r = value as MarcusSwitchResult;
      return [t('done_switch'), r.paused ? t('done_paused', { n: r.paused }) : '', r.pauseFailed ? t('done_pauseFailed', { n: r.pauseFailed }) : ''].filter(Boolean).join(' ');
    });
  };
  const onAsk = () => {
    const goal = ask.goal.trim(), meta = ask.channel === 'META_BOOST';
    const input = { goal, language: (LANGUAGES.includes(language) ? language : 'en') as DesignDraftLanguage, channel: ask.channel,
      targetId: meta ? ask.targetId : null, accountId: meta ? null : ask.accountId, finalUrl: meta ? null : ask.finalUrl.trim() };
    if (!goal || (meta ? !ask.targetId : !ask.accountId || !ask.finalUrl.trim())) { setOutcome({ kind: 'ERROR', error: 'INVALID' }); return; }
    start((a, key, signal, owned) => a.ask(scope, input, key, signal, owned), (value) => { setAsk((f) => ({ ...f, goal: '' })); return launchText(value); });
  };
  const onLaunch = (plan: AiAdPlanView) => start((a, key, signal, owned) => a.launch(scope, plan.id, key, signal, owned), launchText);
  const onDismiss = (plan: AiAdPlanView) => start((a, key, signal, owned) => a.dismiss(scope, plan.id, key, signal, owned), () => t('s_DISMISSED'), false);

  return <div className={styles.card} data-ads-marcus="READY">
    <div className={styles.cardHead}><h2>{t('title')}</h2><span className={styles.chip} data-state={sw.enabled ? 'ACTIVE' : undefined} data-ads-marcus-switch={sw.enabled ? 'ON' : 'OFF'}>{t(sw.enabled ? 'on' : 'off')}</span></div>
    <p className={styles.meta}>{t('help')}</p>
    {sw.schoolMonthlyCapCents === null ? <p className={styles.notice}>{t('noSchoolCap')}</p>
      : <p className={styles.meta}>{t('capLine', { cap: money(sw.monthlyCapCents, currency), used: money(sw.committedThisMonthCents, currency), school: money(sw.schoolMonthlyCapCents, currency) })}</p>}
    {sw.changedBy && <p className={styles.meta}>{t('changedBy', { name: sw.changedBy })}</p>}
    {sw.canChange ? <div className={styles.form} data-ads-marcus-owner>
      <label><input type="checkbox" checked={form.enabled} disabled={locked} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> {t('switchLabel')}</label>
      <label>{t('capLabel')}<input inputMode="decimal" value={form.amount} disabled={locked} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
      {!form.enabled && sw.enabled && <label><input type="checkbox" checked={form.pauseRunning} disabled={locked} onChange={(e) => setForm({ ...form, pauseRunning: e.target.checked })} /> {t('pauseLabel')}</label>}
      <div className={styles.row}><button type="button" className={styles.primary} disabled={locked} onClick={onSave}>{t('save')}</button></div>
    </div> : <p className={styles.meta}>{t('ownerOnly')}</p>}
    {outcome && outcome.kind !== 'SENDING' && <div className={`${styles.notice} ${outcome.kind === 'ERROR' ? styles.warn : ''}`} role={outcome.kind === 'ERROR' ? 'alert' : 'status'}
      data-ads-marcus-outcome={outcome.kind === 'ERROR' ? outcome.error : 'DONE'}>
      <p>{outcome.kind === 'ERROR' ? t(`e_${outcome.error}` as MarcusKey) : outcome.text}</p>
      {kept && <button type="button" className={styles.secondary} onClick={() => { void send(lastDone.current); }}>{t('tryAgain')}</button>}</div>}
    {outcome?.kind === 'SENDING' && <p className={styles.meta} role="status">{t('sending')}</p>}

    <h3>{t('askTitle')}</h3>
    {!read.read.askEnabled ? <p className={styles.notice}>{t('askOff')}</p> : <div className={styles.form} data-ads-marcus-ask>
      <label>{t('goalLabel')}<textarea maxLength={600} value={ask.goal} disabled={locked} onChange={(e) => setAsk({ ...ask, goal: e.target.value })} /></label>
      <p className={styles.meta}>{t('goalHint')}</p>
      <label>{t('channelLabel')}<select value={ask.channel} disabled={locked} onChange={(e) => setAsk({ ...ask, channel: e.target.value as AiAdChannel })}>
        <option value="META_BOOST">{t('channel_META_BOOST')}</option><option value="GOOGLE_SEARCH">{t('channel_GOOGLE_SEARCH')}</option></select></label>
      {ask.channel === 'META_BOOST'
        ? (boostable.length === 0 ? <p className={styles.meta}>{t('noPosts')}</p>
          : <label>{t('postLabel')}<select value={ask.targetId} disabled={locked} onChange={(e) => setAsk({ ...ask, targetId: e.target.value })}>
            <option value="">{t('pickPost')}</option>{boostable.map(b => <option key={b.targetId} value={b.targetId}>{b.pageName}: {b.excerpt}</option>)}</select></label>)
        : (googleAccounts.length === 0 ? <p className={styles.meta}>{t('noGoogle')}</p> : <>
          <label>{t('accountLabel')}<select value={ask.accountId} disabled={locked} onChange={(e) => setAsk({ ...ask, accountId: e.target.value })}>
            <option value="">{t('pickAccount')}</option>{googleAccounts.map(a => <option key={a.accountId} value={a.accountId}>{a.displayName}</option>)}</select></label>
          <label>{t('urlLabel')}<input type="url" value={ask.finalUrl} disabled={locked} onChange={(e) => setAsk({ ...ask, finalUrl: e.target.value })} /></label></>)}
      <div className={styles.row}><button type="button" className={styles.primary} disabled={locked} data-ads-marcus-ask-send onClick={onAsk}>{t('ask')}</button></div>
    </div>}

    <h3>{t('plansTitle')}</h3>
    {read.read.plans.length === 0 ? <p className={styles.meta}>{t('noPlans')}</p> : <ul className={styles.list}>{read.read.plans.map(plan => <li key={plan.id} data-ads-marcus-plan={plan.status}>
      <strong>{plan.ask.goal}</strong>
      <span className={styles.chip} data-state={plan.launch?.auto ? 'ACTIVE' : undefined} data-ads-marcus-launch={plan.launch ? (plan.launch.auto ? 'AUTO' : plan.launch.heldReason) : undefined}>
        {plan.launch ? t(plan.launch.auto ? 'launched' : 'held') : t(statusKey(plan))}</span>
      {plan.plan && <span className={styles.meta}>{t('planLine', { budget: money(plan.plan.budgetCents, currency), days: plan.plan.days })} {plan.plan.reason}</span>}
      {plan.launch && !plan.launch.auto && plan.launch.heldReason && <span className={styles.meta}>{t(`h_${plan.launch.heldReason}` as MarcusKey)} {t('reviewBelow')}</span>}
      {plan.status === 'RESULT_RECORDED' && plan.mine && <span className={styles.row}>
        <button type="button" className={styles.primary} disabled={locked} onClick={() => onLaunch(plan)}>{t('launch')}</button>
        <button type="button" className={styles.secondary} disabled={locked} onClick={() => onDismiss(plan)}>{t('dismiss')}</button></span>}
    </li>)}</ul>}
  </div>;
}

function statusKey(plan: AiAdPlanView): MarcusKey {
  if (WORKING.includes(plan.status)) return 's_working';
  return (['FAILED', 'RESULT_REJECTED', 'RESULT_RECORDED', 'DISMISSED', 'UNKNOWN'].includes(plan.status) ? `s_${plan.status}` : 's_working') as MarcusKey;
}
