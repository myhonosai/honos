'use client';
import React, { useEffect, useRef, useState } from 'react';
import type { OrganizationCalendar, OrganizationCalendarLocation, OrganizationCalendarSession } from '@hon/contracts';
import { OrganizationCrmError, organizationCalendarApi, type OrganizationCalendarApi, type OrganizationGroupScope } from './http';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';
import table from '../school-reports/school-reports.module.css';

/**
 * Organization CRM (0773): every active location's week side by side, one column a location, each session shown in its
 * location's own time zone. Read only; a location's header opens its School CRM calendar, which checks access again.
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
export type CalendarRead = { state: 'LOADING' } | { state: 'UNAVAILABLE' } | { state: 'TOO_MANY' } | { state: 'READY'; calendar: OrganizationCalendar };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;

/** YYYY-MM-DD plus n days (calendar arithmetic, no time zone). */
export function addDays(day: string, n: number): string { return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10); }
/** The Monday on or before a day. */
export function mondayOf(day: string): string { const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); return addDays(day, -((dow + 6) % 7)); }
/** Today on this device, as YYYY-MM-DD. */
export function deviceToday(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
/** The day a session starts on at its location (the location's time zone, not the viewer's). */
export function localDay(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}
/** The location's School CRM calendar. */
export function locationCalendarHref(organizationId: string, schoolId: string): string | null {
  if (!UUID.test(organizationId) || !UUID.test(schoolId)) return null;
  return `/staff/schedule?${new URLSearchParams({ organizationId: organizationId.toLowerCase(), schoolId: schoolId.toLowerCase() }).toString()}`;
}

function SessionCard({ t, s, timeZone, language }: { t: T; s: OrganizationCalendarSession; timeZone: string; language: string }): React.ReactElement {
  const time = new Date(s.startsAt).toLocaleTimeString(language, { timeZone, hour: 'numeric', minute: '2-digit' });
  const kind = s.kind === 'PRIVATE_LESSON' ? t('calPrivate') : s.kind === 'TRIAL' ? t('calTrial') : s.kind === 'EVENT' ? t('calEvent') : null;
  const cancelled = s.status === 'CANCELLED';
  return <li data-testid="organization-calendar-session" data-status={s.status}>
    <strong>{time}</strong> {cancelled ? <s>{s.name}</s> : s.name}
    {kind ? <> · {kind}</> : null}{cancelled ? <> · {t('calCancelled')}</> : null}
    <br/><span className={styles.meta}>{[s.instructor, s.room, s.attended > 0 ? t('calAttended', { count: s.attended }) : t('calBooked', { count: s.booked })].filter(Boolean).join(' · ')}</span>
  </li>;
}

export function OrganizationCalendarView({ t, organizationId, read, from, language, onWeek, onRetry }: {
  t: T; organizationId: string; read: CalendarRead; from: string; language: string; onWeek?: (from: string) => void; onRetry?: () => void;
}): React.ReactElement {
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(language, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  const byDay = (l: OrganizationCalendarLocation) => {
    const out = new Map<string, OrganizationCalendarSession[]>();
    for (const s of l.sessions) { const d = localDay(s.startsAt, l.timezone); out.set(d, [...(out.get(d) ?? []), s]); }
    return out;
  };
  return <div className={styles.settingsSection} data-testid="organization-calendar">
    <h2>{t('calWeekOf', { date: dayLabel(from) })}</h2>
    <p className={styles.intro}>{t('calIntro')}</p>
    <div>
      <button type="button" className={styles.secondary} onClick={() => onWeek?.(addDays(from, -7))}>{t('calPrev')}</button>{' '}
      <button type="button" className={styles.secondary} onClick={() => onWeek?.(mondayOf(deviceToday()))}>{t('calThisWeek')}</button>{' '}
      <button type="button" className={styles.secondary} onClick={() => onWeek?.(addDays(from, 7))}>{t('calNext')}</button>
    </div>
    {read.state === 'LOADING' ? <p className={styles.notice} role="status">{t('loading')}</p>
      : read.state === 'TOO_MANY' ? <p className={styles.notice} role="alert">{t('calTooMany')}</p>
      : read.state === 'UNAVAILABLE' ? <div className={styles.notice} role="alert"><p>{t('calUnavailable')}</p><button type="button" className={styles.secondary} onClick={onRetry}>{t('retry')}</button></div>
      : !read.calendar.locations.length ? <p className={styles.notice}>{t('calNoLocations')}</p>
      : (() => {
        const locations = read.calendar.locations, grouped = locations.map(byDay);
        return <>
          {locations.filter((l) => l.truncated).map((l) => <p key={l.schoolId} className={styles.notice} role="status">{t('calTruncated', { location: l.schoolName })}</p>)}
          <div className={table.scroll}><table className={table.table} data-testid="organization-calendar-grid">
            <thead><tr><th scope="col">{t('calDay')}</th>{locations.map((l) => { const href = locationCalendarHref(organizationId, l.schoolId);
              return <th scope="col" key={l.schoolId}>{href ? <a href={href} aria-label={t('calOpen', { location: l.schoolName })}>{l.schoolName}</a> : l.schoolName}</th>; })}</tr></thead>
            <tbody>{days.map((day) => <tr key={day} data-day={day}><th scope="row">{dayLabel(day)}</th>
              {locations.map((l, i) => { const list = grouped[i]?.get(day) ?? [];
                return <td key={l.schoolId} aria-current={l.localToday === day ? 'date' : undefined}>
                  {list.length ? <ul className={styles.settingsList}>{list.map((s) => <SessionCard key={s.sessionId} t={t} s={s} timeZone={l.timezone} language={language}/>)}</ul>
                    : <span className={styles.meta}>{t('calNone')}</span>}</td>; })}</tr>)}</tbody>
          </table></div>
        </>;
      })()}
  </div>;
}

/** Reads one Monday-to-Sunday week; only the newest answer is shown. */
export function OrganizationCalendarSection({ t, scope, privacy, language, initialFrom, api = organizationCalendarApi }: {
  t: T; scope: OrganizationGroupScope; privacy: number; language: string; initialFrom?: string; api?: OrganizationCalendarApi;
}): React.ReactElement {
  const [from, setFrom] = useState(() => initialFrom ?? mondayOf(deviceToday()));
  const [read, setRead] = useState<CalendarRead>({ state: 'LOADING' }), [retry, setRetry] = useState(0);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const abort = new AbortController(), owned = () => mounted.current && !abort.signal.aborted;
    setRead({ state: 'LOADING' });
    api.read(scope, { from, to: addDays(from, 6) }, AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]), owned)
      .then((calendar) => { if (owned()) setRead({ state: 'READY', calendar }); },
        (error: unknown) => { if (owned()) setRead({ state: error instanceof OrganizationCrmError && error.kind === 'TOO_MANY' ? 'TOO_MANY' : 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, scope.organizationId, scope.schoolId, from, retry, privacy]); // eslint-disable-line react-hooks/exhaustive-deps
  return <OrganizationCalendarView t={t} organizationId={scope.organizationId} read={read} from={from} language={language}
    onWeek={setFrom} onRetry={() => setRetry((n) => n + 1)}/>;
}
