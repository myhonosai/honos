'use client';
import React, { useEffect, useId, useRef, useState } from 'react';
import type { ClassSessionRosterEntry, CurrentSchoolClassSession } from '@hon/contracts';
import { AttendanceWorkbenchUiError, loadRosterAttendance, saveRosterAttendance } from '../attendance-workbench-http';
import { RosterError, rosterApi, rosterCategory, type Owned, type RosterApi, type RosterScope } from '../class-roster/http';
import { localDateOf } from '../school-calendar/range';
import { StudentPicker } from '../school-pickers/pickers';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';
import { useClassByTime } from './class-by-time';
import styles from './check-in.module.css';
import { checkInText, type CheckInKey } from './copy';

/**
 * Front-desk check-in by the class schedule (owner, 2026-11-17): staff choose the class (or let the time of day choose
 * it) and check in any active student by name. A booking is never required; when the student is booked, the booking's
 * kind sets the attendance category, as on the roster. The one write is the existing attendance command, re-checked by
 * the server (attendance.record) on every check-in.
 */
export const MAX_PAGES = 10;
export type TodaysClasses = Readonly<{ items: readonly CurrentSchoolClassSession[]; timeZone: string; localToday: string }>;
const PRESENT_LIKE = ['PRESENT', 'LATE', 'MAKEUP'];

/** Today's classes (school day, school zone), not cancelled, in start order. */
export async function loadTodaysClasses(api: Pick<RosterApi, 'sessions'>, scope: RosterScope, signal: AbortSignal, owned: Owned): Promise<TodaysClasses> {
  const items: CurrentSchoolClassSession[] = [];
  let cursor: string | null = null, timeZone = '', localToday = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const read = await api.sessions(scope, null, cursor, signal, owned);
    if (!localToday) { localToday = read.localToday; timeZone = read.schoolTimezone; }
    for (const s of read.items) {
      const day = localDateOf(s.startsAt, timeZone);
      if (day > localToday) return { items, timeZone, localToday };
      if (day === localToday && s.status !== 'CANCELLED') items.push(s);
    }
    if (read.nextCursor === null) break;
    cursor = read.nextCursor;
  }
  return { items, timeZone, localToday };
}

/** Everyone booked on or recorded for one class, up to ten pages. */
export async function loadRosterEntries(api: Pick<RosterApi, 'roster'>, scope: RosterScope, sessionId: string, signal: AbortSignal, owned: Owned): Promise<ClassSessionRosterEntry[]> {
  const entries: ClassSessionRosterEntry[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const read = await api.roster(scope, sessionId, cursor, signal, owned);
    entries.push(...read.entries);
    if (read.nextCursor === null) break;
    cursor = read.nextCursor;
  }
  return entries;
}

export type CheckInResult = 'CHECKED_IN' | 'ALREADY';
export type CheckInErrorKind = 'SESSION' | 'DENIED' | 'CHANGED' | 'REJECTED' | 'UNKNOWN';
export class CheckInError extends Error { constructor(readonly kind: CheckInErrorKind) { super(kind); } }

/**
 * Check one student in as Present. An existing Present, Late or make-up record is left as it is; an existing absence is
 * changed to Present with its own category, note and version. A new record takes the booking's category, or a regular
 * participant's when there is no booking.
 */
export async function checkInStudent(scope: RosterScope, sessionId: string, studentProfileId: string, booking: Pick<ClassSessionRosterEntry, 'booking' | 'attendance'> | null, key: string): Promise<CheckInResult> {
  const target = { organizationId: scope.organizationId.toLowerCase(), schoolId: scope.schoolId.toLowerCase(), sessionId: sessionId.toLowerCase(), studentProfileId: studentProfileId.toLowerCase() };
  try {
    const current = await loadRosterAttendance(target);
    if (current && PRESENT_LIKE.includes(current.status)) return 'ALREADY';
    const category = current?.category ?? rosterCategory(booking ?? { booking: null, attendance: null });
    await saveRosterAttendance(target, { studentProfileId: target.studentProfileId, status: 'PRESENT', category, note: current?.note ?? '', ...(current ? { expectedVersion: current.version } : {}) }, key);
    return 'CHECKED_IN';
  } catch (error) {
    const status = error instanceof AttendanceWorkbenchUiError ? error.status : 0;
    if (status === 401) { reportConfirmedSessionInvalidation(); throw new CheckInError('SESSION'); }
    throw new CheckInError(status === 403 ? 'DENIED' : status === 409 ? 'CHANGED' : status === 400 || status === 404 || status === 422 ? 'REJECTED' : 'UNKNOWN');
  }
}

/**
 * Put back what a check-in changed, while the front desk can still see it. A student who had a record before (say an
 * absence) gets that status and category back. A booked student with no record before is marked not here, the roster's
 * own "absent" mark. A walk-in with no record before has nothing to go back to (attendance has no delete), so there is
 * no undo for them: the panel says how to correct it instead.
 */
export type UndoPlan = Readonly<{ kind: 'RESTORE'; status: string; category: string }> | Readonly<{ kind: 'NOT_HERE' }> | null;
export function undoPlanFor(entry: Pick<ClassSessionRosterEntry, 'booking' | 'attendance'> | null): UndoPlan {
  if (entry?.attendance && !PRESENT_LIKE.includes(entry.attendance.status)) return { kind: 'RESTORE', status: entry.attendance.status, category: entry.attendance.category };
  if (entry?.booking && entry.booking.status !== 'CANCELLED') return { kind: 'NOT_HERE' };
  return null;
}
export async function undoCheckIn(scope: RosterScope, sessionId: string, studentProfileId: string, plan: Exclude<UndoPlan, null>, booking: Pick<ClassSessionRosterEntry, 'booking' | 'attendance'> | null, key: string): Promise<void> {
  const target = { organizationId: scope.organizationId.toLowerCase(), schoolId: scope.schoolId.toLowerCase(), sessionId: sessionId.toLowerCase(), studentProfileId: studentProfileId.toLowerCase() };
  try {
    const current = await loadRosterAttendance(target);
    if (!current || !PRESENT_LIKE.includes(current.status)) throw new CheckInError('CHANGED'); // someone changed it within the undo time: theirs stands
    const status = (plan.kind === 'RESTORE' ? plan.status : 'UNEXCUSED_ABSENCE') as 'UNEXCUSED_ABSENCE';
    const category = (plan.kind === 'RESTORE' ? plan.category : current.category ?? rosterCategory(booking ?? { booking: null, attendance: null })) as typeof current.category;
    await saveRosterAttendance(target, { studentProfileId: target.studentProfileId, status, category, note: current.note ?? '', expectedVersion: current.version }, key);
  } catch (error) {
    if (error instanceof CheckInError) throw error;
    const status = error instanceof AttendanceWorkbenchUiError ? error.status : 0;
    if (status === 401) { reportConfirmedSessionInvalidation(); throw new CheckInError('SESSION'); }
    throw new CheckInError(status === 403 ? 'DENIED' : status === 409 ? 'CHANGED' : status === 400 || status === 404 || status === 422 ? 'REJECTED' : 'UNKNOWN');
  }
}

export const UNDO_MS = 8_000;
export const classTime = (s: CurrentSchoolClassSession, timeZone: string, language = 'en') => `${new Date(s.startsAt).toLocaleTimeString(language, { timeZone, hour: 'numeric', minute: '2-digit' })} ${s.name}`;
const startTime = (s: CurrentSchoolClassSession, timeZone: string, language: string) => new Date(s.startsAt).toLocaleTimeString(language, { timeZone, hour: 'numeric', minute: '2-digit' });
type Classes = Readonly<{ state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' }> | Readonly<{ state: 'READY' } & TodaysClasses>;
type Roster = Readonly<{ sessionId: string; entries: readonly ClassSessionRosterEntry[] }>;
type Message = Readonly<{ kind: 'ok' | 'error'; text: string }> | null;
type Person = Readonly<{ studentProfileId: string; givenName: string; familyName: string }>;
/** The last check-in, kept for its Undo button until UNDO_MS passes or the next check-in replaces it. */
type Last = Readonly<{ sessionId: string; person: Person; plan: UndoPlan; entry: ClassSessionRosterEntry | null }>;
const initials = (p: Person) => `${p.givenName.charAt(0)}${p.familyName.charAt(0)}`.toUpperCase();
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function CheckInPanel({ scope, api = rosterApi, language = 'en' }: { scope: RosterScope; api?: Pick<RosterApi, 'sessions' | 'roster'>; language?: string }): React.ReactElement {
  const t = (key: CheckInKey, vars?: Record<string, string | number>) => checkInText(language, key, vars);
  const ids = { title: useId(), session: useId() };
  const [classes, setClasses] = useState<Classes>({ state: 'LOADING' });
  const [classesTick, setClassesTick] = useState(0);
  const [sessionId, setSessionId] = useState('');
  const [roster, setRoster] = useState<Roster | null>(null);
  const [rosterTick, setRosterTick] = useState(0);
  const [sending, setSending] = useState('');
  const [failed, setFailed] = useState('');
  const [message, setMessage] = useState<Message>(null);
  const [last, setLast] = useState<Last | null>(null);
  const [switched, setSwitched] = useState('');
  const retained = useRef(new Map<string, string>());
  const current = useRef('');
  current.current = sessionId;
  const busy = sending !== '';
  // The clock may move the desk to the next class; when it does, say so and offer the way back (a late arrival for the
  // class that is still on must not be saved to the next one unnoticed).
  const chooseByTime = (next: string) => { if (current.current && !same(current.current, next)) setSwitched(current.current); setSessionId(next); };
  const [auto, setAuto] = useClassByTime(classes.state === 'READY' ? classes.items : null, chooseByTime, busy);
  useEffect(() => {
    let live = true;
    const abort = new AbortController();
    setClasses({ state: 'LOADING' });
    loadTodaysClasses(api, scope, abort.signal, () => live).then(
      (read) => { if (live) setClasses({ state: 'READY', ...read }); },
      (error) => { if (live && !abort.signal.aborted) setClasses({ state: error instanceof RosterError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { live = false; abort.abort(); };
  }, [scope.organizationId, scope.schoolId, classesTick]); // eslint-disable-line react-hooks/exhaustive-deps
  // Who is booked on, or already checked in to, the chosen class: the tap cards, and each booking's category.
  useEffect(() => {
    if (!sessionId) { setRoster(null); return undefined; }
    let live = true;
    const abort = new AbortController();
    loadRosterEntries(api, scope, sessionId, abort.signal, () => live).then(
      (entries) => { if (live) setRoster({ sessionId, entries }); },
      () => { if (live && !abort.signal.aborted) setRoster({ sessionId, entries: [] }); });
    return () => { live = false; abort.abort(); };
  }, [scope.organizationId, scope.schoolId, sessionId, rosterTick]); // eslint-disable-line react-hooks/exhaustive-deps
  // Undo lasts UNDO_MS; the next check-in or a class change replaces it.
  useEffect(() => {
    if (!last) return undefined;
    const timer = setTimeout(() => setLast(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [last]);

  const rosterReady = roster?.sessionId === sessionId;
  const session = classes.state === 'READY' ? classes.items.find((s) => s.sessionId === sessionId) ?? null : null;
  const where = (id: string) => { const s = classes.state === 'READY' ? classes.items.find((c) => c.sessionId === id) : undefined; return s && classes.state === 'READY' ? { class: s.name, time: startTime(s, classes.timeZone, language) } : { class: '', time: '' }; };
  const pick = (next: string) => { setAuto(false); setSessionId(next); setSwitched(''); setMessage(null); setLast(null); };

  async function checkIn(person: Person): Promise<void> {
    if (busy || !sessionId || !rosterReady) return;
    const who = `${person.givenName} ${person.familyName}`, slot = `${sessionId}/${person.studentProfileId.toLowerCase()}`;
    const key = retained.current.get(slot) ?? globalThis.crypto.randomUUID();
    retained.current.set(slot, key);
    const entry = roster!.entries.find((e) => same(e.studentProfileId, person.studentProfileId)) ?? null;
    const at = where(sessionId);
    setSending(person.studentProfileId); setFailed(''); setMessage(null); setLast(null);
    try {
      const result = await checkInStudent(scope, sessionId, person.studentProfileId, entry, key);
      retained.current.delete(slot);
      if (result === 'ALREADY') setMessage({ kind: 'ok', text: t('already', { name: who, class: at.class }) });
      else {
        const plan = undoPlanFor(entry);
        setMessage({ kind: 'ok', text: `${t('done', { name: who, ...at })}${plan ? '' : ` ${t('noUndo')}`}` });
        if (plan) setLast({ sessionId, person, plan, entry });
      }
      setRosterTick((n) => n + 1);
    } catch (error) {
      const kind = error instanceof CheckInError ? error.kind : 'UNKNOWN';
      if (kind !== 'UNKNOWN') retained.current.delete(slot);
      else setFailed(person.studentProfileId);
      setMessage({ kind: 'error', text: t(kind) });
    } finally { setSending(''); }
  }

  async function undo(): Promise<void> {
    if (busy || !last || !last.plan) return;
    const { person, plan, entry } = last, who = `${person.givenName} ${person.familyName}`, at = where(last.sessionId);
    setSending(person.studentProfileId); setLast(null);
    try {
      await undoCheckIn(scope, last.sessionId, person.studentProfileId, plan, entry, globalThis.crypto.randomUUID());
      setMessage({ kind: 'ok', text: t(plan.kind === 'RESTORE' ? 'undone' : 'markedNotHere', { name: who, class: at.class }) });
      setRosterTick((n) => n + 1);
    } catch (error) {
      setMessage({ kind: 'error', text: t(error instanceof CheckInError ? error.kind : 'UNKNOWN') });
    } finally { setSending(''); }
  }

  const entries = rosterReady ? roster!.entries.filter((e) => e.booking?.status !== 'CANCELLED' || e.attendance) : [];
  const isIn = (e: ClassSessionRosterEntry) => Boolean(e.attendance && PRESENT_LIKE.includes(e.attendance.status));
  const inCount = entries.filter(isIn).length;
  const back = switched ? where(switched) : null;

  return <section aria-labelledby={ids.title} data-check-in="" className={styles.panel}>
    <h2 id={ids.title}>{session && classes.state === 'READY' ? t('heading', { class: session.name, time: startTime(session, classes.timeZone, language) }) : t('title')}</h2>
    {session && rosterReady && <p className={styles.count} data-check-in-count="">{t('count', { in: inCount, total: entries.length })}</p>}
    <p className={styles.intro}>{t('intro')}</p>
    {classes.state === 'LOADING' && <div className={styles.cards} aria-busy="true" role="status" aria-label={t('loading')}>{[0, 1, 2, 3].map((n) => <span key={n} className={styles.placeholder} />)}</div>}
    {classes.state === 'DENIED' && <p role="status">{t('denied')}</p>}
    {classes.state === 'UNAVAILABLE' && <p role="alert" className={styles.error}>{t('unavailable')} <button type="button" onClick={() => setClassesTick((n) => n + 1)}>{t('tryAgain')}</button></p>}
    {classes.state === 'READY' && (classes.items.length === 0 ? <p role="status">{t('noClasses')} <a href="/staff/schedule">{t('addClass')}</a></p> : <>
      {back && <p role="status" className={styles.switched} data-check-in-switched="">{t('switched', where(sessionId))} <button type="button" onClick={() => pick(switched)}>{t('goBack', { class: back.class })}</button></p>}
      <div className={styles.classRow}>
        <label htmlFor={ids.session}>{t('classLabel')}</label>
        <select id={ids.session} value={sessionId} disabled={busy} onChange={(e) => pick(e.target.value)}>
          <option value="">{t('chooseClass')}</option>
          {classes.items.map((s) => <option key={s.sessionId} value={s.sessionId}>{classTime(s, classes.timeZone, language)}</option>)}
        </select>
        <label className={styles.auto}><input type="checkbox" checked={auto} onChange={(e) => { setAuto(e.target.checked); if (!e.target.checked) setSwitched(''); }} />{t('byTime')}</label>
      </div>
      {sessionId && !rosterReady && <div className={styles.cards} aria-busy="true" role="status" aria-label={t('rosterLoading')}>{[0, 1, 2, 3].map((n) => <span key={n} className={styles.placeholder} />)}</div>}
      {sessionId && rosterReady && (entries.length === 0 ? <p className={styles.intro}>{t('rosterEmpty')}</p>
        : <ul className={styles.cards} aria-label={t('classLabel')}>{entries.map((e) => {
          const state = sending === e.studentProfileId ? 'sending' : isIn(e) ? 'in' : failed === e.studentProfileId ? 'failed' : 'out';
          return <li key={e.studentProfileId}><button type="button" className={styles.card} data-state={state} aria-pressed={state === 'in'} disabled={busy || state === 'in'} onClick={() => void checkIn(e)}>
            <span className={styles.initials} aria-hidden="true">{state === 'in' ? '✓' : initials(e)}</span>
            <strong>{`${e.givenName} ${e.familyName}`}</strong>
            <small>{state === 'in' ? t('inLabel') : state === 'sending' ? t('sending') : state === 'failed' ? t('tapRetry') : '\u00a0'}</small>
          </button></li>; })}</ul>)}
      {sessionId && <div className={styles.find}>
        <p>{t('findOther')}</p>
        <StudentPicker scope={scope} purpose="attendance" value="" disabled={busy || !rosterReady} onPick={(s) => { if (s) void checkIn(s); }} />
      </div>}
      {message && <p role={message.kind === 'error' ? 'alert' : 'status'} className={message.kind === 'error' ? styles.error : styles.notice}>{message.text}
        {last?.plan && message.kind === 'ok' && <> <button type="button" onClick={() => void undo()}>{t(last.plan.kind === 'RESTORE' ? 'undo' : 'notHere')}</button></>}</p>}
    </>)}
    <nav className={styles.other} aria-label={t('otherWays')}>
      <span>{t('otherWays')}:</span>
      <a href="/staff/attendance/scan">{t('scan')}</a><a href="/staff/attendance/face">{t('face')}</a><a href="/staff/walk-in">{t('kiosk')}</a><a href="/staff/attendance/cards">{t('cards')}</a>
    </nav>
    <p className={styles.intro}>{t('wholeClass')} <a href="/staff/schedule">{t('openSchedule')}</a></p>
  </section>;
}
