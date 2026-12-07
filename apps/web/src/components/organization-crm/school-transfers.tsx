'use client';
import React, { useEffect, useRef, useState } from 'react';
import type { SchoolStudentTransfers } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { schoolStudentTransfersApi, type SchoolStudentTransfersApi } from './http';
import { organizationCrmText, type OrganizationCrmKey } from './copy';
import { TransferList } from './transfers';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * School CRM (0755): students the organization moved into or out of this location, with what moved with them. Read-only; the
 * server answers staff who can read people here.
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
export type MovedRead = { state: 'LOADING' } | { state: 'NO_SCHOOL' } | { state: 'UNAVAILABLE' } | { state: 'READY'; moved: SchoolStudentTransfers };

export function SchoolStudentTransfersView({ t, read, onRetry }: { t: T; read: MovedRead; onRetry?: () => void }): React.ReactElement {
  const where = (schoolId: string) => read.state === 'READY' ? read.moved.locations.find((l) => l.schoolId === schoolId)?.name ?? '' : '';
  return <section className={styles.settingsSection} data-testid="school-student-transfers">
    <h1>{t('movedTitle')}</h1>
    <p className={styles.intro}>{t('movedIntro')}</p>
    {read.state === 'LOADING' || read.state === 'NO_SCHOOL' ? <p className={styles.meta}>…</p>
      : read.state === 'UNAVAILABLE' ? <p className={styles.notice} role="alert">{t('transfersUnavailable')} <button type="button" className={styles.secondary} onClick={onRetry}>{t('retry')}</button></p>
      : <TransferList t={t} transfers={read.moved.transfers} where={where}/>}
  </section>;
}

export function SchoolStudentTransfersPage({ api = schoolStudentTransfersApi }: { api?: SchoolStudentTransfersApi }): React.ReactElement {
  const { preferences } = useLocale();
  const t: T = (key, vars) => organizationCrmText(preferences.language, key, vars);
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [read, setRead] = useState<MovedRead>({ state: 'LOADING' });
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(false), privacy = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; }; }, []);
  useEffect(() => onShellPrivacyEvent(() => { privacy.current++; setRead({ state: 'LOADING' }); setRefresh((n) => n + 1); },
    [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);
  useEffect(() => {
    if (shell.phase !== 'READY') { setRead({ state: 'LOADING' }); return; }
    if (!orgId || !schoolId) { setRead({ state: 'NO_SCHOOL' }); return; }
    const shown = privacy.current, abort = new AbortController();
    const owned = () => mounted.current && shown === privacy.current && !abort.signal.aborted;
    api.read({ organizationId: orgId, schoolId }, AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]), owned)
      .then((moved) => { if (owned()) setRead({ state: 'READY', moved }); }, () => { if (owned()) setRead({ state: 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, orgId, schoolId, refresh, shell.phase]);
  return <SchoolStudentTransfersView t={t} read={read} onRetry={() => setRefresh((n) => n + 1)}/>;
}
