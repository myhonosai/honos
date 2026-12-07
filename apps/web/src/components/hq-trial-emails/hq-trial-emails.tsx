'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { HQ_TRIAL_EMAIL_LANGUAGES, HQ_TRIAL_EMAIL_STEPS, type HqTrialEmailLanguage, type HqTrialEmailRecord, type HqTrialEmailsReceipt,
  type HqTrialEmailsView } from '@hon/contracts';
import s from '../comms-kit/comms.module.css';
import x from './hq-trial-emails.module.css';
import { useLocale } from '../localization/provider';
import { CommsError } from '../hq-communications/http';
import { useCommsCommand, useConcealment, type CommsOutcome } from '../hq-communications/model';
import { hqTrialEmailText, type HqTrialEmailKey } from './copy';
import { hqTrialEmailApi, type HqTrialEmailApi } from './http';

export type TrialEmailsRead = { state: 'LOADING' } | { state: 'DENIED' } | { state: 'UNAVAILABLE' } | { state: 'READY'; view: HqTrialEmailsView };

/** The footer the sender adds to every trial email (sendgrid-email-provider.ts, when HON_MAILING_ADDRESS is not set). */
export const HQ_TRIAL_EMAIL_FOOTER = 'You get this because your school is trying or using HON OS. HON OS, 546 W. Las Tunas Dr. San Gabriel CA 91776';

/** The preview language to open with: the viewer's own when it is one the emails are written in, otherwise English. */
export function hqTrialEmailPreviewLanguage(language: string): HqTrialEmailLanguage {
  const l = language.slice(0, 2);
  return (HQ_TRIAL_EMAIL_LANGUAGES as readonly string[]).includes(l) ? l as HqTrialEmailLanguage : 'en';
}
/** One plain line for what happened to a step. */
export function hqTrialEmailResult(language: string, r: HqTrialEmailRecord): string {
  if (r.status === 'SKIPPED') return hqTrialEmailText(language, r.skipReason ?? 'INVALID');
  return r.recipientCount === 1 ? hqTrialEmailText(language, 'sentToOne') : hqTrialEmailText(language, 'sentTo', { n: String(r.recipientCount) });
}

/**
 * HQ > Texts and email > Trial emails (TE3, 0744). Shows whether the five automatic trial emails are on, lets the HQ owner turn
 * them on or off after a confirm step, shows every email in English, Korean and Spanish with sample numbers, and the last 100
 * steps with a plain reason for each skip. A session end hides everything and drops any kept command. The database decides
 * who may read (onboarding) and switch (HQ owner) every time.
 */
export function HqTrialEmails({ api = hqTrialEmailApi }: { api?: HqTrialEmailApi }): React.ReactElement {
  const { preferences, formattingLocale } = useLocale();
  const language = preferences.language, timeZone = preferences.timeZone;
  const [read, setRead] = useState<TrialEmailsRead>({ state: 'LOADING' });
  const [refresh, setRefresh] = useState(0);
  const [ask, setAsk] = useState(false);
  const [previewLanguage, setPreviewLanguage] = useState<HqTrialEmailLanguage>(() => hqTrialEmailPreviewLanguage(language));
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const forget = useCallback(() => { setRead({ state: 'LOADING' }); setAsk(false); }, []);
  const { concealed, privacy, reveal } = useConcealment(() => { command.drop(); forget(); });

  const after = useCallback((outcome: CommsOutcome<HqTrialEmailsReceipt>) => {
    setAsk(false);
    if (outcome?.kind === 'DONE') {
      const settings = outcome.receipt.settings;
      setRead(r => r.state === 'READY' ? { state: 'READY', view: { ...r.view, settings } } : r);
    }
    setRefresh(n => n + 1);
  }, []);
  const command = useCommsCommand<HqTrialEmailsReceipt>(privacy, after);

  useEffect(() => {
    if (concealed) return;
    const p = privacy.current, owned = () => mounted.current && p === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.read(signal, owned).then(view => { if (owned()) setRead({ state: 'READY', view }); },
      e => { if (owned() && !abort.signal.aborted) setRead(e instanceof CommsError && e.kind === 'DENIED' ? { state: 'DENIED' } : { state: 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, refresh, concealed, privacy]);

  const formatTime = useCallback((iso: string) => new Intl.DateTimeFormat(formattingLocale, { dateStyle: 'medium', timeStyle: 'short', ...(timeZone ? { timeZone } : {}) })
    .format(new Date(iso)), [formattingLocale, timeZone]);
  const confirm = useCallback(() => {
    if (read.state !== 'READY' || !read.view.canChange) return;
    const input = { enabled: !read.view.settings.enabled, expectedVersion: read.view.settings.version };
    command.start((key, signal, owned) => api.set(input, key, signal, owned));
  }, [api, command, read]);

  return <HqTrialEmailsView language={language} formatTime={formatTime} concealed={concealed} read={read} ask={ask} previewLanguage={previewLanguage}
    outcome={command.outcome} locked={command.locked} canRetry={command.canRetry} onRefresh={() => setRefresh(n => n + 1)} onReveal={reveal}
    onAsk={setAsk} onConfirm={confirm} onPreviewLanguage={setPreviewLanguage} onTryAgain={command.tryAgain} onDismiss={command.drop}/>;
}

export type HqTrialEmailsViewProps = Readonly<{
  language: string; formatTime: (iso: string) => string; concealed: boolean; read: TrialEmailsRead; ask: boolean; previewLanguage: HqTrialEmailLanguage;
  outcome: CommsOutcome<HqTrialEmailsReceipt>; locked: boolean; canRetry: boolean;
  onRefresh: () => void; onReveal: () => void; onAsk: (ask: boolean) => void; onConfirm: () => void; onPreviewLanguage: (l: HqTrialEmailLanguage) => void;
  onTryAgain: () => void; onDismiss: () => void;
}>;
type T = (k: HqTrialEmailKey, v?: Record<string, string>) => string;

/** Presentation only. The switch state, previews and records all come from the verified server answer. */
export function HqTrialEmailsView(p: HqTrialEmailsViewProps): React.ReactElement {
  const t: T = (k, v) => hqTrialEmailText(p.language, k, v);
  const head = <header className={s.head}><div><h1>{t('title')}</h1><p>{t('intro')}</p>
    <p className={s.actions}><a className={s.ghost} href="/hq/communications">{t('inbox')}</a></p></div>
    {!p.concealed && <p className={s.actions}><button type="button" className={s.ghost} onClick={p.onRefresh}>{t('refresh')}</button></p>}</header>;
  if (p.concealed) return <main className={s.page} data-hq-trial-emails="concealed">{head}
    <p className={s.actions} role="status"><span className={s.muted}>{t('concealed')}</span> <button type="button" className={s.button} onClick={p.onReveal}>{t('reveal')}</button></p></main>;
  if (p.read.state !== 'READY') return <main className={s.page} data-hq-trial-emails={p.read.state.toLowerCase()} aria-busy={p.read.state === 'LOADING'}>{head}
    <p className={s.muted} role="status">{t(p.read.state === 'LOADING' ? 'loading' : p.read.state === 'DENIED' ? 'denied' : 'unavailable')}</p></main>;
  const v = p.read.view;
  return <main className={s.page} data-hq-trial-emails="ready">{head}
    <div className={x.layout}>
      <Switch {...p} t={t} view={v}/>
      <Previews {...p} t={t} view={v}/>
      <Recent {...p} t={t} view={v}/>
    </div></main>;
}

function Switch(p: HqTrialEmailsViewProps & { t: T; view: HqTrialEmailsView }): React.ReactElement {
  const { t, view } = p, on = view.settings.enabled;
  const changed = view.settings.version > 1
    ? view.settings.updatedBy ? t('changedBy', { time: p.formatTime(view.settings.updatedAt), name: view.settings.updatedBy }) : t('changedAt', { time: p.formatTime(view.settings.updatedAt) })
    : null;
  return <section className={s.panel} aria-labelledby="trial-switch" data-hq-trial-switch={on ? 'on' : 'off'}>
    <div className={x.switchRow}>
      <h2 id="trial-switch" className={x.state} data-on={on}>{t(on ? 'on' : 'off')}</h2>
      {view.canChange && !p.ask && <button type="button" className={`${s.button} ${on ? '' : s.primary}`} disabled={p.locked} onClick={() => p.onAsk(true)}
        data-hq-trial-toggle="true">{t(on ? 'turnOff' : 'turnOn')}</button>}
    </div>
    <p className={s.muted}>{t(on ? 'onHint' : 'offHint')}</p>
    {changed && <p className={s.muted}>{changed}</p>}
    {!view.canChange && <p className={s.muted} data-hq-trial-owner-only="true">{t('ownerOnly')}</p>}
    {view.canChange && p.ask && <div className={x.ask} role="group" aria-label={t(on ? 'turnOff' : 'turnOn')} data-hq-trial-ask="true">
      <p style={{ margin: 0 }}>{t(on ? 'askOff' : 'askOn')}</p>
      <p className={s.actions}><button type="button" className={`${s.button} ${s.primary}`} disabled={p.locked} onClick={p.onConfirm} data-hq-trial-confirm="true">{t(on ? 'yesOff' : 'yesOn')}</button>
        <button type="button" className={s.ghost} disabled={p.locked} onClick={() => p.onAsk(false)}>{t('notYet')}</button></p></div>}
    <Outcome {...p} t={t}/>
  </section>;
}

function Outcome({ t, outcome, canRetry, onTryAgain, onDismiss }: HqTrialEmailsViewProps & { t: T }): React.ReactElement | null {
  if (!outcome) return null;
  if (outcome.kind === 'SENDING') return <p className={s.flash} role="status">{t('working')}</p>;
  if (outcome.kind === 'DONE') return <p className={s.flash} data-tone="ok" role="status">{t(outcome.receipt.settings.enabled ? 'nowOn' : 'nowOff')}{' '}
    <button type="button" className={s.ghost} onClick={onDismiss}>{t('dismiss')}</button></p>;
  return <p className={s.flash} data-tone="bad" role="alert" data-hq-trial-outcome={outcome.kind}>{t(outcome.kind)}{' '}
    {canRetry && <button type="button" className={s.ghost} onClick={onTryAgain}>{t('tryAgain')}</button>}
    <button type="button" className={s.ghost} onClick={onDismiss}>{t('dismiss')}</button></p>;
}

function Previews(p: HqTrialEmailsViewProps & { t: T; view: HqTrialEmailsView }): React.ReactElement {
  const { t, view } = p;
  return <section className={s.panel} aria-labelledby="trial-read">
    <h2 id="trial-read">{t('read')}</h2>
    <p className={s.muted}>{t('readHint')}</p>
    <fieldset style={{ border: 0, margin: '12px 0 0', padding: 0 }}><legend className={s.muted}>{t('languages')}</legend>
      <ul className={s.chips}>{HQ_TRIAL_EMAIL_LANGUAGES.map(l => <li key={l}><button type="button" className={s.chip} aria-pressed={p.previewLanguage === l}
        onClick={() => p.onPreviewLanguage(l)} data-hq-trial-language={l}>{t(`lang_${l}`)}</button></li>)}</ul></fieldset>
    <ol className={x.steps}>{HQ_TRIAL_EMAIL_STEPS.map(step => {
      const e = view.previews.find(y => y.step === step && y.language === p.previewLanguage);
      return <li key={step} className={x.step} data-hq-trial-preview={step}>
        <h3>{t(step)}</h3><p className={x.when}>{t(`${step}_when`)}</p>
        {e && <><p className={x.subject} lang={e.language}><span className={s.muted}>{t('subject')}: </span>{e.subject}</p><p className={x.body} lang={e.language}>{e.body}</p>
          <p className={s.muted} data-hq-trial-footer>{t('footer')} {HQ_TRIAL_EMAIL_FOOTER}</p></>}
      </li>;
    })}</ol>
  </section>;
}

function Recent(p: HqTrialEmailsViewProps & { t: T; view: HqTrialEmailsView }): React.ReactElement {
  const { t, view } = p;
  return <section className={s.panel} aria-labelledby="trial-recent">
    <h2 id="trial-recent">{t('recent')}</h2>
    <p className={s.muted}>{t('recentHint')}</p>
    {view.recent.length === 0 ? <p className={s.muted} data-hq-trial-recent="empty">{t('none')}</p>
      : <div className={x.tableWrap}><table className={x.table}><thead><tr><th scope="col">{t('col_school')}</th><th scope="col">{t('col_email')}</th>
        <th scope="col">{t('col_result')}</th><th scope="col">{t('col_due')}</th><th scope="col">{t('col_language')}</th></tr></thead>
        <tbody>{view.recent.map(r => <tr key={`${r.schoolId}:${r.step}:${r.createdAt}`} data-hq-trial-record={r.step}>
          <td>{r.schoolName}</td><td>{t(r.step)}</td><td data-status={r.status}>{hqTrialEmailResult(p.language, r)}</td>
          <td><time dateTime={r.dueAt}>{p.formatTime(r.dueAt)}</time></td><td>{t(`lang_${r.language}`)}</td></tr>)}</tbody></table></div>}
  </section>;
}
