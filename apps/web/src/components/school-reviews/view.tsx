import React from 'react';
import { REVIEW_FILTERS, REVIEW_LIMITS, type GoogleReview, type ReviewFilter, type ReviewList } from '@hon/contracts';
import styles from '../school-social/social.module.css';
import { reviewsText, type ReviewsKey } from './copy';
import type { ReviewsErrorKind } from './http';

type T = (key: ReviewsKey, vars?: Record<string, string>) => string;
export type ReviewsReadState = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; list: ReviewList; older: readonly GoogleReview[]; more: boolean };
/** The one reply box open on the page: what this person typed, and the note for Marcus. */
export type ReplyBox = Readonly<{ reviewId: string; text: string; note: string; fromMarcus: boolean }>;
export type ReviewsAction = 'sync' | 'reply' | 'resolve' | 'draft' | 'older';
export type ReviewsOutcome = null | Readonly<{ kind: 'SENDING' | 'DONE' | ReviewsErrorKind; action: ReviewsAction; message?: ReviewsKey; vars?: Record<string, string>; warn?: boolean }>;

export type ReviewsViewProps = Readonly<{
  language: string; locale: string; waiting: boolean; concealed: boolean; hasSchool: boolean;
  read: ReviewsReadState; filter: ReviewFilter; box: ReplyBox | null; outcome: ReviewsOutcome; locked: boolean; canRetry: boolean;
  onRefresh?: (() => void) | undefined; onFilter?: ((filter: ReviewFilter) => void) | undefined; onSync?: (() => void) | undefined; onOlder?: (() => void) | undefined;
  onBox?: ((box: ReplyBox | null) => void) | undefined; onSend?: ((review: GoogleReview) => void) | undefined; onMarcus?: ((review: GoogleReview) => void) | undefined;
  onResolve?: ((review: GoogleReview, outcome: 'SENT' | 'NOT_SENT') => void) | undefined; onTryAgain?: (() => void) | undefined;
}>;

const when = (locale: string, iso: string) => { try { return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso)); } catch { return iso; } };
const whenTime = (locale: string, iso: string) => { try { return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)); } catch { return iso; } };
const starLine = (n: number) => '★'.repeat(n) + '☆'.repeat(5 - n);
/** A review has its answer once Google shows a reply or a reply from HON was sent. */
export const answered = (r: GoogleReview) => r.googleReply !== null || r.lastReply?.status === 'SENT';

function Summary({ list, t, locale }: { list: ReviewList; t: T; locale: string }): React.ReactElement {
  const s = list.summary;
  return <div className={styles.card} data-reviews-summary>
    <div className={styles.grid}>
      <div><p className={styles.meta}>{t('average')}</p><p style={{ fontSize: 22, fontWeight: 800 }} data-reviews-average>{s.average === null ? '–' : `${s.average.toFixed(1)} ★`}</p></div>
      <div><p className={styles.meta}>{t('count')}</p><p style={{ fontSize: 22, fontWeight: 800 }}>{s.count}</p></div>
      <div><p className={styles.meta}>{t('needsReply')}</p><p style={{ fontSize: 22, fontWeight: 800 }} data-reviews-needs-reply>{s.needsReply}</p></div>
    </div>
    <ul className={styles.chips} style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {[5, 4, 3, 2, 1].map((n) => <li key={n} className={styles.chip}>{n === 1 ? t('starOne', { count: String(s.stars[0]) }) : t('starsRow', { n: String(n), count: String(s.stars[n - 1]) })}</li>)}
    </ul>
    <p className={styles.meta}>{list.lastCheckedAt ? t('lastChecked', { time: whenTime(locale, list.lastCheckedAt) }) : t('neverChecked')}</p>
  </div>;
}

function ReplyArea({ review, box, t, p, aiAvailable }: { review: GoogleReview; box: ReplyBox; t: T; p: ReviewsViewProps; aiAvailable: boolean }): React.ReactElement {
  const length = [...box.text].length, ready = box.text.trim().length > 0 && length <= REVIEW_LIMITS.replyText;
  const busy = (action: ReviewsAction) => p.locked && p.outcome?.kind === 'SENDING' && p.outcome.action === action;
  const replyEnabled = p.read.state === 'READY' && p.read.list.replyEnabled;
  return <div className={styles.form} data-reviews-box={review.reviewId}>
    {box.fromMarcus && <p className={styles.meta} data-reviews-from-marcus>{t('marcusDraft')}</p>}
    <label className={styles.field}><span>{t('replyLabel')}</span>
      <textarea value={box.text} rows={5} maxLength={REVIEW_LIMITS.replyText} disabled={p.locked} onChange={(e) => p.onBox?.({ ...box, text: e.target.value })} data-reviews-reply-text />
      <span className={styles.meta}>{t('replyHelp', { count: String(length), max: String(REVIEW_LIMITS.replyText) })}</span></label>
    {aiAvailable ? <div className={styles.form}>
      <label className={styles.field}><span>{t('marcusNote')}</span>
        <input value={box.note} maxLength={REVIEW_LIMITS.note} disabled={p.locked} onChange={(e) => p.onBox?.({ ...box, note: e.target.value })} data-reviews-note /></label>
      <p className={styles.meta}>{t('marcusNoteHelp')}</p>
      <div className={styles.row}><button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onMarcus?.(review)} data-reviews-marcus>
        {busy('draft') ? t('marcusWriting') : t('marcus')}</button></div>
    </div> : <p className={styles.meta} data-reviews-marcus-off>{t('marcusOff')}</p>}
    <div className={styles.row}>
      <button type="button" className={styles.primary} disabled={p.locked || !ready || !replyEnabled} onClick={() => p.onSend?.(review)} data-reviews-send>{busy('reply') ? t('sending') : t('send')}</button>
      <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onBox?.(null)}>{t('close')}</button>
    </div>
  </div>;
}

function ReviewCard({ review, t, p, aiAvailable }: { review: GoogleReview; t: T; p: ReviewsViewProps; aiAvailable: boolean }): React.ReactElement {
  const box = p.box?.reviewId === review.reviewId ? p.box : null, last = review.lastReply;
  const canReply = review.replyOn && !answered(review) && last?.status !== 'SENDING' && last?.status !== 'UNKNOWN';
  return <li className={styles.step} data-review={review.reviewId} data-rating={review.rating}>
    <div className={styles.stepMain}>
      <p><span aria-label={t('stars', { n: String(review.rating) })} className={review.rating <= 3 ? styles.warnText : ''} data-reviews-stars>{starLine(review.rating)}</span>{' '}
        <strong>{review.reviewerName}</strong>{' '}<span className={styles.meta}>{t('reviewed', { time: when(p.locale, review.reviewedAt) })} · {t('on', { account: review.accountName })}</span></p>
      {review.text ? <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{review.text}</p> : <p className={styles.meta}>{t('noText')}</p>}
      {review.googleReply && <div className={styles.notice} data-reviews-google-reply><p className={styles.meta}>{t('googleReply')}</p>
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{review.googleReply}</p></div>}
      {last && !(review.googleReply && last.status === 'SENT') && <div data-reviews-last-reply={last.status}>
        <p><span className={styles.chip}>{t(`r_${last.status}`)}</span>{last.resolvedByPerson && <span className={styles.meta}> {t('resolved')}</span>}</p>
        {!review.googleReply && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{last.text}</p>}
        {last.status === 'FAILED' && !last.resolvedByPerson && <p className={styles.meta}>{t('failedHelp')}</p>}
        {last.status === 'UNKNOWN' && <div className={styles.row}><p className={styles.warnText}>{t('unknownHelp')}</p>
          <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onResolve?.(review, 'SENT')} data-reviews-resolve="SENT">{t('wasSent')}</button>
          <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onResolve?.(review, 'NOT_SENT')} data-reviews-resolve="NOT_SENT">{t('notSent')}</button></div>}
      </div>}
      {!review.replyOn && !answered(review) && <p className={styles.meta}>{t('turnedOff')}</p>}
      {box && <ReplyArea review={review} box={box} t={t} p={p} aiAvailable={aiAvailable} />}
    </div>
    {canReply && !box && <div className={styles.row}>
      <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onBox?.({ reviewId: review.reviewId, text: last?.status === 'FAILED' ? last.text : '', note: '', fromMarcus: false })}
        data-reviews-open>{t('writeReply')}</button></div>}
  </li>;
}

/** Pure view: what is shown is the server's verified reviews, or this person's unsent reply. */
export function ReviewsView(p: ReviewsViewProps): React.ReactElement {
  const t: T = (key, vars) => reviewsText(p.language, key, vars);
  const ready = p.read.state === 'READY' ? p.read : null;
  const head = <div className={styles.head}><div><h1>{t('title')}</h1><p className={styles.intro}>{t('intro')}</p></div>
    {ready && <div className={styles.row}>
      {ready.list.syncEnabled && ready.list.profilesWithReviewsOn > 0 && <button type="button" className={styles.primary} disabled={p.locked} onClick={p.onSync} data-reviews-sync>
        {p.locked && p.outcome?.kind === 'SENDING' && p.outcome.action === 'sync' ? t('checking') : t('check')}</button>}
      <button type="button" className={styles.secondary} disabled={p.locked} onClick={p.onRefresh}>{t('refresh')}</button></div>}</div>;
  if (p.waiting) return <section className={styles.page}>{head}<p className={styles.meta} role="status">{t('waiting')}</p></section>;
  if (p.concealed) return <section className={styles.page}>{head}<p className={styles.notice}>{t('concealed')}</p></section>;
  if (!p.hasSchool) return <section className={styles.page}>{head}<p className={styles.notice}>{t('noSchool')}</p></section>;
  if (!ready) return <section className={styles.page}>{head}
    {p.read.state === 'LOADING' ? <p className={styles.meta} role="status">{t('loading')}</p>
      : <div className={styles.notice} role="alert"><p>{t(p.read.state === 'DENIED' ? 'denied' : 'unavailable')}</p>
        {p.read.state === 'UNAVAILABLE' && <button type="button" className={styles.secondary} onClick={p.onRefresh}>{t('refresh')}</button>}</div>}
  </section>;
  const o = p.outcome, { list } = ready, reviews = [...list.reviews, ...ready.older];
  return <section className={styles.page} data-reviews>
    {head}
    {list.profiles === 0 ? <div className={styles.notice} data-reviews-no-profile><p>{t('noProfile')}</p><a className={styles.secondary} href="/staff/marketing/social">{t('toAccounts')}</a></div>
      : list.profilesWithReviewsOn === 0 ? <div className={`${styles.notice} ${styles.warn}`} data-reviews-off><p>{t('reviewsOff')}</p><a className={styles.secondary} href="/staff/marketing/social">{t('toAccounts')}</a></div>
        : null}
    {!list.syncEnabled && <p className={`${styles.notice} ${styles.warn}`} data-reviews-sync-off>{t('syncOff')}</p>}
    {!list.replyEnabled && <p className={`${styles.notice} ${styles.warn}`} data-reviews-reply-off>{t('replyOff')}</p>}
    {o && o.kind !== 'SENDING' && <div className={`${styles.notice} ${o.kind === 'DONE' && !o.warn ? '' : styles.warn}`} role={o.kind === 'DONE' && !o.warn ? 'status' : 'alert'} data-reviews-outcome={o.kind}
      data-reviews-message={o.message ?? ''}>
      <p>{o.kind === 'DONE' && o.message ? t(o.message, o.vars) : t(`e_${o.kind === 'DONE' ? 'UNKNOWN' : o.kind}`)}</p>
      {p.canRetry && <button type="button" className={styles.primary} onClick={p.onTryAgain}>{t('tryAgain')}</button>}</div>}
    <Summary list={list} t={t} locale={p.locale} />
    <div className={styles.card} data-reviews-list>
      <div className={styles.tabs} role="group">
        {REVIEW_FILTERS.map((f) => <button key={f} type="button" className={styles.tab} aria-pressed={p.filter === f} disabled={p.locked} onClick={() => p.onFilter?.(f)} data-reviews-filter={f}>{t(`f_${f}`)}</button>)}
      </div>
      {reviews.length === 0 ? <p className={styles.meta}>{t('none')}</p>
        : <ol className={styles.steps}>{reviews.map((review) => <ReviewCard key={review.reviewId} review={review} t={t} p={p} aiAvailable={list.aiAvailable} />)}</ol>}
      {ready.more && <div className={styles.row}><button type="button" className={styles.secondary} disabled={p.locked} onClick={p.onOlder} data-reviews-older>{t('older')}</button></div>}
    </div>
  </section>;
}
