'use client';
import React, { useEffect, useRef, useState } from 'react';
import type { OrganizationLeadHit, OrganizationPeopleSearch, OrganizationPersonHit } from '@hon/contracts';
import { organizationPeopleApi, type OrganizationGroupScope, type OrganizationPeopleApi } from './http';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';
import table from '../school-reports/school-reports.module.css';

/**
 * Organization CRM (0772): find any student, parent or lead at any location from one box. Read only; each row opens the
 * person or the lead pipeline at its own location, where that School CRM checks access again.
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
export type PeopleRead = { state: 'LOADING' } | { state: 'UNAVAILABLE' } | { state: 'READY'; search: OrganizationPeopleSearch };
export type PeopleTab = 'PEOPLE' | 'LEADS';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const at = (organizationId: string, schoolId: string, extra: Record<string, string> = {}) => {
  if (!UUID.test(organizationId) || !UUID.test(schoolId)) return null;
  return new URLSearchParams({ organizationId: organizationId.toLowerCase(), schoolId: schoolId.toLowerCase(), ...extra }).toString();
};
/** The contact card at the person's own location. */
export function personHref(organizationId: string, hit: Pick<OrganizationPersonHit, 'schoolId' | 'personId'>): string | null {
  if (!UUID.test(hit.personId)) return null;
  const q = at(organizationId, hit.schoolId, { person: hit.personId.toLowerCase() });
  return q ? `/staff/people?${q}` : null;
}
/** The lead pipeline at the lead's own location. */
export function leadHref(organizationId: string, hit: Pick<OrganizationLeadHit, 'schoolId'>): string | null {
  const q = at(organizationId, hit.schoolId);
  return q ? `/staff/crm?${q}` : null;
}
const roles = (t: T, p: OrganizationPersonHit) => [p.student ? t('peopleStudent') : null, p.guardian ? t('peopleGuardian') : null, p.lead ? t('peopleLead') : null].filter(Boolean).join(' · ');
const contact = (x: { email: string | null; phoneE164: string | null }) => [x.email, x.phoneE164].filter(Boolean).join(' · ');

export function OrganizationPeopleView({ t, organizationId, read, text, tab, language, onText, onTab, onRetry }: {
  t: T; organizationId: string; read: PeopleRead; text: string; tab: PeopleTab; language: string;
  onText?: (text: string) => void; onTab?: (tab: PeopleTab) => void; onRetry?: () => void;
}): React.ReactElement {
  const when = (iso: string | null) => iso ? new Date(iso).toLocaleDateString(language, { month: 'short', day: 'numeric' }) : t('peopleNoFollowUp');
  return <div className={styles.settingsSection} data-testid="organization-people">
    <h2>{t('peopleTitle')}</h2>
    <p className={styles.intro}>{t('peopleIntro')}</p>
    <label className={styles.field}>{t('peopleSearch')}
      <input type="search" value={text} maxLength={80} autoComplete="off" onChange={(e) => onText?.(e.currentTarget.value)} data-testid="organization-people-search"/></label>
    <div role="tablist" aria-label={t('peopleTitle')} className={styles.tabRow}>
      {(['PEOPLE', 'LEADS'] as const).map((x) => <button key={x} type="button" role="tab" aria-selected={tab === x} className={tab === x ? styles.primary : styles.secondary}
        onClick={() => onTab?.(x)}>{t(x === 'PEOPLE' ? 'peopleTabPeople' : 'peopleTabLeads')}</button>)}
    </div>
    {read.state === 'LOADING' ? <p className={styles.notice} role="status">{t('loading')}</p>
      : read.state === 'UNAVAILABLE' ? <div className={styles.notice} role="alert"><p>{t('peopleUnavailable')}</p><button type="button" className={styles.secondary} onClick={onRetry}>{t('retry')}</button></div>
        : tab === 'PEOPLE' ? (read.search.people.length ? <div className={table.scroll}><table className={table.table} data-testid="organization-people-results">
          <thead><tr>{(['peopleName', 'peopleLocation', 'peopleIs', 'peopleContact'] as OrganizationCrmKey[]).map((c) => <th scope="col" key={c}>{t(c)}</th>)}</tr></thead>
          <tbody data-shell-private="">{read.search.people.map((p) => { const href = personHref(organizationId, p);
            return <tr key={p.personId}><th scope="row">{href ? <a href={href}>{p.givenName} {p.familyName}</a> : `${p.givenName} ${p.familyName}`}</th>
              <td>{p.schoolName}</td><td>{roles(t, p) || '—'}</td><td>{contact(p) || '—'}</td></tr>; })}</tbody></table></div>
          : <p className={styles.notice}>{t('peopleNone')}</p>)
          : <>
            <ul className={styles.meta} data-testid="organization-lead-counts">{read.search.leadCounts.map((c) => <li key={c.schoolId}>{t('peopleLeadCount', { location: c.schoolName, count: c.open })}</li>)}</ul>
            {read.search.leads.length ? <div className={table.scroll}><table className={table.table} data-testid="organization-lead-results">
              <thead><tr>{(['peopleName', 'peopleLocation', 'peopleFollowUp', 'peopleContact'] as OrganizationCrmKey[]).map((c) => <th scope="col" key={c}>{t(c)}</th>)}</tr></thead>
              <tbody data-shell-private="">{read.search.leads.map((l) => { const href = leadHref(organizationId, l);
                return <tr key={l.leadId}><th scope="row">{href ? <a href={href}>{l.givenName} {l.familyName}</a> : `${l.givenName} ${l.familyName}`}</th>
                  <td>{l.schoolName}</td><td>{when(l.nextFollowUpAt)}</td><td>{contact(l) || '—'}</td></tr>; })}</tbody></table></div>
              : <p className={styles.notice}>{t('peopleLeadsNone')}</p>}
          </>}
  </div>;
}

/** Searches as the owner types (300 ms after the last key); only the newest answer is shown. */
export function OrganizationPeopleSection({ t, scope, privacy, language, initialTab = 'PEOPLE', api = organizationPeopleApi }: {
  t: T; scope: OrganizationGroupScope; privacy: number; language: string; initialTab?: PeopleTab; api?: OrganizationPeopleApi;
}): React.ReactElement {
  const [text, setText] = useState(''), [tab, setTab] = useState<PeopleTab>(initialTab);
  const [read, setRead] = useState<PeopleRead>({ state: 'LOADING' }), [retry, setRetry] = useState(0);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const abort = new AbortController(), owned = () => mounted.current && !abort.signal.aborted;
    setRead({ state: 'LOADING' });
    const timer = setTimeout(() => {
      api.search(scope, text, AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]), owned)
        .then((search) => { if (owned()) setRead({ state: 'READY', search }); }, () => { if (owned()) setRead({ state: 'UNAVAILABLE' }); });
    }, text ? 300 : 0);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [api, scope.organizationId, scope.schoolId, text, retry, privacy]); // eslint-disable-line react-hooks/exhaustive-deps
  return <OrganizationPeopleView t={t} organizationId={scope.organizationId} read={read} text={text} tab={tab} language={language}
    onText={setText} onTab={setTab} onRetry={() => setRetry((n) => n + 1)}/>;
}
