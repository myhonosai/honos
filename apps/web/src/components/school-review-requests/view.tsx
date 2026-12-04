import React from 'react';
import {
  REVIEW_REQUEST_CHANNELS, REVIEW_REQUEST_CLASS_COUNTS, REVIEW_REQUEST_LIMITS, fillReviewRequest, reviewRequestLinkOk, reviewRequestSubjectOk, reviewRequestTemplateOk,
  type ReadyStudent, type ReviewRequestSettingsInput, type ReviewRequestView,
} from '@hon/contracts';
import styles from '../school-social/social.module.css';
import { requestsText, type RequestsKey } from './copy';
import type { RequestsErrorKind } from './http';

type T = (key: RequestsKey, vars?: Record<string, string>) => string;
export type RequestsReadState = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; view: ReviewRequestView };
/** The settings form as this person is editing it (never sent until Save). */
export type SettingsDraft = Omit<ReviewRequestSettingsInput, 'reviewLink' | 'expectedVersion'> & Readonly<{ reviewLink: string }>;
export type RequestsAction = 'save' | 'send' | 'skip';
export type RequestsOutcome = null | Readonly<{ kind: 'SENDING' | 'DONE' | RequestsErrorKind; action: RequestsAction; message?: RequestsKey; vars?: Record<string, string>; warn?: boolean }>;

export type RequestsViewProps = Readonly<{
  language: string; locale: string; read: RequestsReadState; draft: SettingsDraft | null; selected: readonly string[]; outcome: RequestsOutcome; locked: boolean; canRetry: boolean;
  onRefresh?: (() => void) | undefined; onDraft?: ((draft: SettingsDraft) => void) | undefined; onSave?: (() => void) | undefined;
  onSelect?: ((studentId: string, on: boolean) => void) | undefined; onSend?: (() => void) | undefined; onSkip?: ((student: ReadyStudent) => void) | undefined;
  onTryAgain?: (() => void) | undefined;
}>;

const when = (locale: string, iso: string) => { try { return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso)); } catch { return iso; } };
const chars = (v: string) => [...v].length;
/** The form as the server would take it: a blank link is "not set". */
export function settingsInput(draft: SettingsDraft, version: number): ReviewRequestSettingsInput {
  const link = draft.reviewLink.trim();
  return { ...draft, reviewLink: link === '' ? null : link, smsText: draft.smsText.trim(), emailSubject: draft.emailSubject.trim(), emailBody: draft.emailBody.trim(), expectedVersion: version };
}
export function settingsValid(draft: SettingsDraft): boolean {
  const input = settingsInput(draft, 0);
  return (input.reviewLink === null || reviewRequestLinkOk(input.reviewLink)) && reviewRequestTemplateOk(input.smsText, REVIEW_REQUEST_LIMITS.smsText)
    && reviewRequestSubjectOk(input.emailSubject) && reviewRequestTemplateOk(input.emailBody, REVIEW_REQUEST_LIMITS.emailBody);
}
/** Only ready students with a channel can be asked. */
export const askable = (r: ReadyStudent) => r.channel !== null;

function Settings({ t, p }: { t: T; p: RequestsViewProps }): React.ReactElement | null {
  const d = p.draft; if (!d) return null;
  const set = (patch: Partial<SettingsDraft>) => p.onDraft?.({ ...d, ...patch });
  const valid = settingsValid(d), busy = p.locked && p.outcome?.kind === 'SENDING' && p.outcome.action === 'save';
  return <div className={styles.card} data-requests-settings>
    <h3 style={{ margin: 0 }}>{t('settingsTitle')}</h3>
    <label className={styles.field}><span>{t('link')}</span>
      <input type="url" inputMode="url" value={d.reviewLink} maxLength={REVIEW_REQUEST_LIMITS.link} disabled={p.locked} onChange={(e) => set({ reviewLink: e.target.value })} data-requests-link />
      <span className={styles.meta}>{t('linkHelp')}</span></label>
    <label className={styles.field}><span>{t('smsText')}</span>
      <textarea rows={3} value={d.smsText} maxLength={REVIEW_REQUEST_LIMITS.smsText} disabled={p.locked} onChange={(e) => set({ smsText: e.target.value })} data-requests-sms />
      <span className={styles.meta}>{t('textHelp', { count: String(chars(d.smsText)), max: String(REVIEW_REQUEST_LIMITS.smsText) })}</span></label>
    <label className={styles.field}><span>{t('emailSubject')}</span>
      <input value={d.emailSubject} maxLength={REVIEW_REQUEST_LIMITS.emailSubject} disabled={p.locked} onChange={(e) => set({ emailSubject: e.target.value })} data-requests-subject />
      <span className={styles.meta}>{t('subjectHelp')}</span></label>
    <label className={styles.field}><span>{t('emailBody')}</span>
      <textarea rows={6} value={d.emailBody} maxLength={REVIEW_REQUEST_LIMITS.emailBody} disabled={p.locked} onChange={(e) => set({ emailBody: e.target.value })} data-requests-body />
      <span className={styles.meta}>{t('textHelp', { count: String(chars(d.emailBody)), max: String(REVIEW_REQUEST_LIMITS.emailBody) })}</span></label>
    <label className={styles.check}><input type="checkbox" checked={d.afterPromotion} disabled={p.locked} onChange={(e) => set({ afterPromotion: e.target.checked })} data-requests-after-promotion />
      <span>{t('afterPromotion')}</span></label>
    <div className={styles.grid}>
      <label className={styles.field}><span>{t('afterClasses')}</span>
        <select value={d.afterClasses === null ? '' : String(d.afterClasses)} disabled={p.locked} data-requests-after-classes
          onChange={(e) => set({ afterClasses: e.target.value === '' ? null : Number(e.target.value) as SettingsDraft['afterClasses'] })}>
          <option value="">{t('classesOff')}</option>
          {REVIEW_REQUEST_CLASS_COUNTS.map((n) => <option key={n} value={String(n)}>{t('classes', { n: String(n) })}</option>)}
        </select></label>
      <label className={styles.field}><span>{t('channel')}</span>
        <select value={d.channel} disabled={p.locked} onChange={(e) => set({ channel: e.target.value as SettingsDraft['channel'] })} data-requests-channel>
          {REVIEW_REQUEST_CHANNELS.map((c) => <option key={c} value={c}>{t(`ch_${c}`)}</option>)}
        </select></label>
    </div>
    {!valid && <p className={styles.warnText} data-requests-invalid>{t('settingsInvalid')}</p>}
    <div className={styles.row}><button type="button" className={styles.primary} disabled={p.locked || !valid} onClick={p.onSave} data-requests-save>{busy ? t('saving') : t('save')}</button></div>
    <p className={styles.meta}>{t('manageOnly')}</p>
  </div>;
}

function Ready({ t, p, view }: { t: T; p: RequestsViewProps; view: ReviewRequestView }): React.ReactElement {
  const link = view.settings.reviewLink, canSend = view.sendEnabled && link !== null;
  const busy = p.locked && p.outcome?.kind === 'SENDING' && p.outcome.action === 'send';
  return <div className={styles.card} data-requests-ready>
    <div className={styles.cardHead}><h3 style={{ margin: 0 }}>{t('readyTitle')}</h3>
      <button type="button" className={styles.primary} disabled={p.locked || !canSend || p.selected.length === 0} onClick={p.onSend} data-requests-send>
        {busy ? t('asking') : t('ask', { count: String(p.selected.length) })}</button></div>
    {view.ready.length === 0 ? <p className={styles.meta}>{t('readyNone')}</p>
      : <ol className={styles.steps}>{view.ready.map((r) => {
        const first = r.recipientName.split(' ')[0] ?? r.recipientName;
        const text = link && r.channel ? fillReviewRequest(r.channel === 'SMS' ? view.settings.smsText : view.settings.emailBody, first, link) : null;
        return <li key={r.studentId} className={styles.step} data-ready={r.studentId} data-channel={r.channel ?? 'NONE'}>
          <div className={styles.stepMain}>
            <label className={styles.check}><input type="checkbox" checked={p.selected.includes(r.studentId)} disabled={p.locked || !askable(r) || !canSend}
              aria-label={t('select', { name: r.studentName })} onChange={(e) => p.onSelect?.(r.studentId, e.target.checked)} data-requests-select={r.studentId} />
              <strong>{r.studentName}</strong></label>
            <p className={styles.meta}>{t(`why_${r.reason}`, { time: when(p.locale, r.reasonAt) })} · {t(r.recipientIsStudent ? 'to' : 'toParent', { name: r.recipientName })}
              {r.channel ? ` · ${t(`via_${r.channel}`)}` : ''}</p>
            {!r.channel && <p className={styles.warnText} data-requests-unreachable>{t('unreachable')}</p>}
            {text && <p className={styles.meta} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} data-requests-preview>{t('preview', { text })}</p>}
          </div>
          <div className={styles.row}><button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onSkip?.(r)} title={t('skipHelp')} data-requests-skip={r.studentId}>
            {t('skip')}</button></div>
        </li>;
      })}</ol>}
  </div>;
}

function Recent({ t, p, view }: { t: T; p: RequestsViewProps; view: ReviewRequestView }): React.ReactElement {
  return <div className={styles.card} data-requests-recent>
    <h3 style={{ margin: 0 }}>{t('recentTitle')}</h3>
    {view.recent.length === 0 ? <p className={styles.meta}>{t('recentNone')}</p>
      : <ul className={styles.list}>{view.recent.map((r) => <li key={r.requestId} data-recent={r.requestId}>
        <strong>{r.studentName}</strong> <span className={styles.meta}>{t(`o_${r.outcome}`, { time: when(p.locale, r.createdAt) })}{r.channel ? ` · ${t(`via_${r.channel}`)}` : ''}</span>{' '}
        {r.delivery && <span className={styles.chip} data-recent-delivery={r.delivery}>{t(`d_${r.delivery}`)}</span>}</li>)}</ul>}
  </div>;
}

/** Pure view: what is shown is the server's verified view, or this person's unsaved settings and selection. */
export function RequestsView(p: RequestsViewProps): React.ReactElement {
  const t: T = (key, vars) => requestsText(p.language, key, vars);
  const head = <div className={styles.head}><div><h2 style={{ margin: 0 }}>{t('title')}</h2><p className={styles.intro}>{t('intro')}</p></div>
    {p.read.state !== 'LOADING' && <button type="button" className={styles.secondary} disabled={p.locked} onClick={p.onRefresh}>{t('refresh')}</button>}</div>;
  if (p.read.state !== 'READY') return <section className={styles.page} data-requests-state={p.read.state}>{head}
    {p.read.state === 'LOADING' ? <p className={styles.meta} role="status">{t('loading')}</p>
      : <div className={styles.notice} role="alert"><p>{t(p.read.state === 'DENIED' ? 'denied' : 'unavailable')}</p></div>}</section>;
  const { view } = p.read, o = p.outcome;
  return <section className={styles.page} data-requests>
    {head}
    {!view.sendEnabled && <p className={`${styles.notice} ${styles.warn}`} data-requests-send-off>{t('sendOff')}</p>}
    {view.sendEnabled && view.settings.reviewLink === null && <p className={`${styles.notice} ${styles.warn}`} data-requests-no-link>{t('noLink')}</p>}
    {o && o.kind !== 'SENDING' && <div className={`${styles.notice} ${o.kind === 'DONE' && !o.warn ? '' : styles.warn}`} role={o.kind === 'DONE' && !o.warn ? 'status' : 'alert'}
      data-requests-outcome={o.kind} data-requests-message={o.message ?? ''}>
      <p>{o.kind === 'DONE' && o.message ? t(o.message, o.vars) : t(`e_${o.kind === 'DONE' ? 'UNKNOWN' : o.kind}`)}</p>
      {p.canRetry && <button type="button" className={styles.primary} onClick={p.onTryAgain}>{t('tryAgain')}</button>}</div>}
    <Ready t={t} p={p} view={view} />
    <Settings t={t} p={p} />
    <Recent t={t} p={p} view={view} />
  </section>;
}
