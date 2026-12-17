'use client';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { CrmAppointmentSummary, CrmPersonAppointments, CrmTrialOutcomeStatus } from '@hon/contracts';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { formatInSchool, instantToSchoolLocal, readSchoolClock, schoolLocalToInstant, type SchoolClockRead } from '../school-time';
import { Fold } from './fold';
import { CardAppointmentError, cardAppointmentsApi, type CardAppointmentErrorKind, type CardAppointmentsApi, type CardAppointmentsScope } from './card-appointments-http';
import { appointmentText, type AppointmentKey } from './card-appointments-copy';
import styles from './people.module.css';

/**
 * Appointments tab tools (David, 2026-12-15: "appointments should also be able to edit or add from here"). Book a trial on
 * the person's lead, move a scheduled trial, or mark it Came / Didn't come / Cancelled, in the school's own time zone.
 * The Manus CRM card only lists appointments; here every change is a checked, versioned command that is safe to retry.
 * Nothing is sent to the contact.
 */
export const LENGTHS = [30, 45, 60, 90] as const;
export type Read = Readonly<{ state: 'LOADING' }> | Readonly<{ state: 'DENIED' }> | Readonly<{ state: 'FAILED' }> | Readonly<{ state: 'READY'; data: CrmPersonAppointments }>;
export type Draft = Readonly<{ when: string; minutes: number; place: string }>;
export type Busy = null | 'book' | `move:${string}` | `close:${string}`;
export type ViewProps = Readonly<{
  language: string; name: string; read: Read; zone: string | null; busy: Busy; notice: { tone: 'ok' | 'blocked'; text: string } | null;
  book: Draft; moving: Readonly<{ id: string; draft: Draft }> | null; fallback?: React.ReactNode;
  onBook?: ((d: Draft) => void) | undefined; onSubmitBook?: (() => void) | undefined; onStartMove?: ((a: CrmAppointmentSummary) => void) | undefined;
  onMove?: ((d: Draft) => void) | undefined; onSubmitMove?: (() => void) | undefined; onStopMove?: (() => void) | undefined;
  onClose?: ((a: CrmAppointmentSummary, status: CrmTrialOutcomeStatus) => void) | undefined; onReload?: (() => void) | undefined;
}>;

/** The draft's school wall time as an instant pair, or why it cannot be sent. */
export function draftTimes(d: Draft, zone: string): { startsAt: string; endsAt: string } | 'INVALID' | 'NONEXISTENT' {
  if (!d.when || !LENGTHS.includes(d.minutes as typeof LENGTHS[number])) return 'INVALID';
  const r = schoolLocalToInstant(d.when, zone);
  if (r.state !== 'OK') return r.state;
  return { startsAt: r.instant, endsAt: new Date(Date.parse(r.instant) + d.minutes * 60_000).toISOString() };
}
const lengthOf = (a: CrmAppointmentSummary) => {
  const m = Math.round((Date.parse(a.endsAt) - Date.parse(a.startsAt)) / 60_000);
  return LENGTHS.includes(m as typeof LENGTHS[number]) ? m : 60;
};
const canChange = (a: CrmAppointmentSummary) => a.appointmentType === 'TRIAL' && a.status === 'SCHEDULED';

/** Pure view. */
export function CardAppointmentsView(p: ViewProps): React.ReactElement {
  const t = (k: AppointmentKey, v?: Readonly<Record<string, string | number>>) => appointmentText(p.language, k, { name: p.name, zone: p.zone ?? '', ...v });
  const ids = { when: useId(), length: useId(), place: useId(), moveWhen: useId(), moveLength: useId() };
  const r = p.read, moving = p.moving;
  if (r.state === 'DENIED') return <>{p.fallback ?? null}</>;
  if (r.state === 'LOADING') return <p className={styles.meta} role="status">{t('loading')}</p>;
  if (r.state === 'FAILED') return <>{p.fallback ?? null}<div className={styles.row}><p className={styles.meta} role="alert">{t('failed')}</p>
    <button type="button" className={styles.secondary} onClick={p.onReload}>{t('retry')}</button></div></>;
  const { bookingLeadId, appointments } = r.data;
  // A trial the walk-in kiosk booked into a class holds that class's seat: it can be closed, never moved.
  const inClass = new Set(r.data.inClassAppointmentIds.map(x => x.toLowerCase()));
  const at = (v: string) => p.zone ? formatInSchool(v, p.zone, p.language) : new Date(v).toLocaleString(p.language);
  const any = p.busy !== null;
  const lengthSelect = (id: string, d: Draft, on?: (d: Draft) => void) => <label htmlFor={id}>{t('length')}
    <select id={id} value={d.minutes} disabled={any} onChange={e => on?.({ ...d, minutes: Number(e.target.value) })}>
      {LENGTHS.map(n => <option key={n} value={n}>{t('minutes', { n })}</option>)}</select></label>;
  const notice = p.notice ? <p className={styles.outcome} data-tone={p.notice.tone} role={p.notice.tone === 'blocked' ? 'alert' : 'status'} data-testid="appointments-notice">{p.notice.text}</p> : null;
  const book = !bookingLeadId ? <p className={styles.meta} role="note" data-testid="appointments-no-lead">{t('noLead')}</p>
    : !p.zone ? <p className={styles.meta} role="note">{t('noClock')}</p>
      : <section className={styles.subsection} data-testid="appointments-book" aria-label={t('bookTitle')}>
        <p className={styles.meta}>{t('bookLead')}</p>
        <div className={styles.form}>
          <label htmlFor={ids.when}>{t('when')}<input id={ids.when} type="datetime-local" value={p.book.when} disabled={any} data-testid="appointments-when"
            onChange={e => p.onBook?.({ ...p.book, when: e.currentTarget.value })}/></label>
          {lengthSelect(ids.length, p.book, p.onBook)}
          <label htmlFor={ids.place}>{t('place')}<input id={ids.place} value={p.book.place} maxLength={160} disabled={any} onChange={e => p.onBook?.({ ...p.book, place: e.currentTarget.value })}/></label>
        </div>
        <div className={styles.row}><button type="button" className={styles.primary} data-testid="appointments-book-button" disabled={any || !p.book.when} onClick={p.onSubmitBook}>
          {p.busy === 'book' ? t('saving') : t('book')}</button></div>
        <p className={styles.meta}>{t('nothingSent')}</p>
      </section>;
  return <>
    <Fold id="appointments" title={t('title')} count={appointments.length}>{appointments.length ? <ul className={styles.plain} data-testid="appointments-list">{appointments.map(a => {
      const editing = moving && moving.id === a.id ? moving.draft : null;
      return <li key={a.id} data-testid="appointment" data-status={a.status}>
        <strong>{at(a.startsAt)}</strong> · {t(`type_${a.appointmentType}` as AppointmentKey)} · {t(`status_${a.status}` as AppointmentKey)}{a.location ? ` · ${a.location}` : ''}
        {inClass.has(a.id.toLowerCase()) && canChange(a) ? <p className={styles.meta} data-testid="appointment-in-class">{t('inClass')}</p> : null}
        {canChange(a) && p.zone && !editing ? <div className={styles.row}>
          {inClass.has(a.id.toLowerCase()) ? null
            : <button type="button" className={styles.secondary} disabled={any} data-testid="appointment-move" onClick={() => p.onStartMove?.(a)}>{t('move')}</button>}
          <button type="button" className={styles.secondary} disabled={any} data-testid="appointment-came" onClick={() => p.onClose?.(a, 'COMPLETED')}>{t('came')}</button>
          <button type="button" className={styles.secondary} disabled={any} data-testid="appointment-no-show" onClick={() => p.onClose?.(a, 'NO_SHOW')}>{t('noShow')}</button>
          <button type="button" className={styles.secondary} disabled={any} data-testid="appointment-cancel" onClick={() => p.onClose?.(a, 'CANCELLED')}>{t('cancel')}</button>
          {p.busy === `close:${a.id}` ? <span className={styles.meta} role="status">{t('saving')}</span> : null}</div> : null}
        {editing ? <div className={styles.form} data-testid="appointment-move-form" aria-label={t('moveTitle')}>
          <label htmlFor={ids.moveWhen}>{t('when')}<input id={ids.moveWhen} type="datetime-local" value={editing.when} disabled={any}
            onChange={e => p.onMove?.({ ...editing, when: e.currentTarget.value })}/></label>
          {lengthSelect(ids.moveLength, editing, p.onMove)}
          <div className={styles.row}><button type="button" className={styles.primary} disabled={any || !editing.when} data-testid="appointment-move-save" onClick={p.onSubmitMove}>
            {p.busy === `move:${a.id}` ? t('saving') : t('save')}</button>
            <button type="button" className={styles.secondary} disabled={any} onClick={p.onStopMove}>{t('cancelEdit')}</button></div>
        </div> : null}
      </li>;
    })}</ul> : <p className={styles.meta}>{t('none')}</p>}</Fold>
    {notice}
    <Fold id="appointments-book" title={t('bookTitle')}>{book}</Fold>
  </>;
}

type Held = { fingerprint: string; key: string };
const EMPTY: Draft = { when: '', minutes: 60, place: '' };

/** The stateful tools: its own read (ids and versions), the school clock, and the three commands. */
export function CardAppointments({ language, scope, personId, name, onChanged, fallback, api = cardAppointmentsApi, clock = readSchoolClock,
  newKey = () => globalThis.crypto.randomUUID() }: {
  language: string; scope: CardAppointmentsScope; personId: string; name: string; onChanged?: (() => void) | undefined; fallback?: React.ReactNode;
  api?: CardAppointmentsApi; clock?: (scope: CardAppointmentsScope, signal: AbortSignal) => Promise<SchoolClockRead>; newKey?: () => string;
}): React.ReactElement {
  const [read, setRead] = useState<Read>({ state: 'LOADING' });
  const [reads, setReads] = useState(0);
  const [zone, setZone] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<ViewProps['notice']>(null);
  const [book, setBook] = useState<Draft>(EMPTY);
  const [moving, setMoving] = useState<{ id: string; draft: Draft } | null>(null);
  // An unknown outcome keeps its key for the same command, so Try again never books, moves or closes twice.
  const held = useRef<Held | null>(null), alive = useRef(true);
  useEffect(() => { alive.current = true; const off = onShellPrivacyEvent(() => { held.current = null; });
    return () => { alive.current = false; off(); }; }, []);
  const { organizationId, schoolId } = scope;
  useEffect(() => {
    const abort = new AbortController();
    api.read({ organizationId, schoolId }, personId, abort.signal).then(data => { if (!abort.signal.aborted) setRead({ state: 'READY', data }); },
      error => { if (!abort.signal.aborted) setRead({ state: error instanceof CardAppointmentError && (error.kind === 'DENIED' || error.kind === 'SESSION') ? 'DENIED' : 'FAILED' }); });
    return () => { abort.abort(); };
  }, [api, organizationId, schoolId, personId, reads]);
  useEffect(() => {
    const abort = new AbortController();
    clock({ organizationId, schoolId }, abort.signal).then(r => { if (!abort.signal.aborted) setZone(r.state === 'READY' ? r.clock.schoolTimezone : null); }, () => undefined);
    return () => { abort.abort(); };
  }, [clock, organizationId, schoolId]);

  const run = useCallback(async (what: Exclude<Busy, null>, fingerprint: string, work: (key: string) => Promise<unknown>, ok: string, reset: () => void) => {
    const h = held.current?.fingerprint === fingerprint ? held.current : { fingerprint, key: newKey() };
    held.current = h; setBusy(what); setNotice(null);
    try {
      await work(h.key);
      held.current = null;
      if (!alive.current) return;
      reset(); setNotice({ tone: 'ok', text: ok }); setReads(n => n + 1); onChanged?.();
    } catch (error) {
      const kind: CardAppointmentErrorKind = error instanceof CardAppointmentError ? error.kind : 'UNKNOWN';
      if (kind !== 'UNKNOWN') held.current = null;
      if (!alive.current) return;
      setNotice({ tone: 'blocked', text: appointmentText(language, `e_${kind}`, { name }) });
      if (kind === 'GONE' || kind === 'STALE' || kind === 'ACTIVE' || kind === 'IN_CLASS') { setMoving(null); setReads(n => n + 1); }
    } finally { if (alive.current) setBusy(null); }
  }, [newKey, onChanged, language, name]);

  const fail = (text: AppointmentKey) => setNotice({ tone: 'blocked', text: appointmentText(language, text, { name }) });
  const onSubmitBook = () => {
    const leadId = read.state === 'READY' ? read.data.bookingLeadId : null;
    if (!leadId || !zone || busy) return;
    const times = draftTimes(book, zone);
    if (typeof times === 'string') { fail(times === 'NONEXISTENT' ? 'e_NONEXISTENT' : 'e_INVALID'); return; }
    void run('book', JSON.stringify(['book', leadId, times, book.place.trim()]), key => api.book(scope, leadId, times, book.place, key),
      appointmentText(language, 'booked'), () => setBook(EMPTY));
  };
  const onSubmitMove = () => {
    const a = moving && read.state === 'READY' ? read.data.appointments.find(x => x.id === moving.id) : undefined;
    if (!a || !moving || !zone || busy) return;
    const times = draftTimes(moving.draft, zone);
    if (typeof times === 'string') { fail(times === 'NONEXISTENT' ? 'e_NONEXISTENT' : 'e_INVALID'); return; }
    void run(`move:${a.id}`, JSON.stringify(['move', a.id, a.version, times]), key => api.move(scope, a, times, key), appointmentText(language, 'moved'), () => setMoving(null));
  };
  const onClose = (a: CrmAppointmentSummary, status: CrmTrialOutcomeStatus) => {
    if (busy) return;
    void run(`close:${a.id}`, JSON.stringify(['close', a.id, a.version, status]), key => api.close(scope, a, status, key),
      appointmentText(language, 'closed', { status: appointmentText(language, `status_${status}`) }), () => undefined);
  };
  const onStartMove = (a: CrmAppointmentSummary) => {
    if (!zone) return;
    setNotice(null);
    setMoving({ id: a.id, draft: { when: instantToSchoolLocal(a.startsAt, zone), minutes: lengthOf(a), place: '' } });
  };
  return <div data-testid="card-appointments"><CardAppointmentsView language={language} name={name} read={read} zone={zone} busy={busy} notice={notice} book={book}
    moving={moving} fallback={fallback} onBook={d => { setBook(d); setNotice(null); }} onSubmitBook={onSubmitBook} onStartMove={onStartMove}
    onMove={d => setMoving(m => m ? { ...m, draft: d } : m)} onSubmitMove={onSubmitMove} onStopMove={() => setMoving(null)} onClose={onClose}
    onReload={() => { setRead({ state: 'LOADING' }); setReads(n => n + 1); }}/></div>;
}
