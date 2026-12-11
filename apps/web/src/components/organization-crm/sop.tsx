'use client';
import React, { useEffect, useRef, useState } from 'react';
import {
  SOP_BODY_MAX, SOP_CATEGORY_MAX, SOP_TITLE_MAX, validateSopContent, type OrganizationCrm, type OrganizationCrmCommand, type OrganizationCrmSopItem,
  type OrganizationSopProgress, type SopContent,
} from '@hon/contracts';
import { organizationSopApi, type OrganizationGroupScope, type OrganizationSopApi } from './http';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * Organization CRM staff SOPs (0751): the group writes a SOP once and sends it to locations, always Locked (owner decision
 * 2026-12-05), and sees at each location who has not read the current version. Locations keep their own SOPs too.
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;

/** The SOP for the command, or null while it is not acceptable. */
export function sopContent(form: SopContent): SopContent | null {
  try { return validateSopContent(form); } catch { return null; }
}

export function SopSummary({ item }: { item: OrganizationCrmSopItem }): React.ReactElement {
  return <p className={styles.meta} data-testid="organization-sop-category">{item.content.category}</p>;
}

export function SopEditorPanel({ t, crm, item, busy, onCommand, onDone }: {
  t: T; crm: OrganizationCrm; item: OrganizationCrmSopItem | null; busy: boolean;
  onCommand?: ((input: OrganizationCrmCommand, label: string) => Promise<boolean>) | undefined; onDone: () => void;
}): React.ReactElement {
  const [form, setForm] = useState<SopContent>(() => item ? { ...item.content } : { title: '', category: '', body: '' });
  const [later, setLater] = useState(true);
  const [schoolIds, setSchoolIds] = useState<readonly string[]>(crm.locations.map((l) => l.schoolId));
  const [invalid, setInvalid] = useState(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = sopContent(form);
    if (!content || (!item && !schoolIds.length)) { setInvalid(true); return; }
    setInvalid(false);
    const input: OrganizationCrmCommand = item
      ? { operation: 'UPDATE', itemId: item.itemId, expectedRevision: item.revision, content }
      : { operation: 'CREATE', kind: 'SOP', mode: 'LOCKED', sendToNewLocations: later, content, schoolIds: schoolIds.length === crm.locations.length ? 'ALL' : [...schoolIds] };
    void onCommand?.(input, content.title).then((ok) => { if (ok) onDone(); });
  };
  return <form className={styles.settingsForm} onSubmit={submit} data-testid="organization-sop-form" aria-label={item ? `${t('edit')}: ${item.name}` : t('addSop')}>
    <label className={styles.field} data-wide="true">{t('sopTitle')}<input name="sop-title" value={form.title} maxLength={SOP_TITLE_MAX} required disabled={busy}
      onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}/></label>
    <label className={styles.field} data-wide="true">{t('sopCategory')}<input name="sop-category" value={form.category} maxLength={SOP_CATEGORY_MAX} required disabled={busy}
      onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}/></label>
    <label className={styles.field} data-wide="true">{t('sopBody')}<textarea name="sop-body" value={form.body} maxLength={SOP_BODY_MAX} rows={12} required disabled={busy}
      onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}/></label>
    {item ? <p className={styles.meta}>{t('sopUpdateNote')}</p> : <fieldset className={styles.field} data-wide="true"><legend>{t('sendTo')}</legend>
      {crm.locations.map((l) => <label key={l.schoolId}><input type="checkbox" checked={schoolIds.includes(l.schoolId)} disabled={busy}
        onChange={() => setSchoolIds((s) => s.includes(l.schoolId) ? s.filter((x) => x !== l.schoolId) : [...s, l.schoolId])}/> {l.name}</label>)}
      <label><input type="checkbox" name="sopSendToNewLocations" checked={later} disabled={busy} onChange={(e) => setLater(e.target.checked)}/> {t('newLocations')}</label>
    </fieldset>}
    {invalid ? <p className={styles.meta} role="alert">{t('sopCheck')}</p> : null}
    <div className={styles.actions} data-wide="true">
      <button type="submit" className={styles.primary} disabled={busy}>{busy ? t('saving') : t('save')}</button>
      <button type="button" className={styles.secondary} disabled={busy} onClick={onDone}>{t('cancel')}</button>
    </div>
  </form>;
}

export type SopProgressRead = { state: 'LOADING' } | { state: 'UNAVAILABLE' } | { state: 'READY'; progress: OrganizationSopProgress };

export function OrganizationSopProgressView({ t, read, onRetry }: { t: T; read: SopProgressRead; onRetry?: () => void }): React.ReactElement {
  return <div className={styles.settingsSection} data-testid="organization-sop-progress">
    <h2>{t('sopProgress')}</h2>
    {read.state === 'LOADING' ? <p className={styles.meta}>…</p>
      : read.state === 'UNAVAILABLE' ? <p className={styles.notice} role="alert">{t('sopProgressUnavailable')} <button type="button" className={styles.secondary} onClick={onRetry}>{t('retry')}</button></p>
      : !read.progress.sops.length ? <p className={styles.notice}>{t('sopsNone')}</p>
      : <ul className={styles.settingsList}>{read.progress.sops.map((s) => <li key={s.itemId} className={styles.settingsRow} data-testid="organization-sop-progress-item">
        <div><strong>{s.name}</strong> <span className={styles.meta}>· {t('version', { n: s.contentVersion })}</span>
          <ul>{s.locations.map((l) => <li key={l.schoolId} data-testid="organization-sop-progress-location" data-missing={l.notAcknowledged.length}>
            {t('sopLocationCounts', { location: l.schoolName, read: l.acknowledgedCount, staff: l.staffCount })}
            {l.notAcknowledged.length ? <span className={styles.meta}> · {t('sopNotYet', { names: l.notAcknowledged.map((n) => n.name).join(', ') })}</span> : null}
          </li>)}</ul></div>
      </li>)}</ul>}
  </div>;
}

/** Loads the group's acknowledgement view once the group read proved a live group owner; reloads when the library changes. */
export function OrganizationSopProgressSection({ t, scope, privacy, version, api = organizationSopApi }: {
  t: T; scope: OrganizationGroupScope; privacy: number; version: number; api?: OrganizationSopApi;
}): React.ReactElement {
  const [read, setRead] = useState<SopProgressRead>({ state: 'LOADING' });
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const abort = new AbortController(), owned = () => mounted.current && !abort.signal.aborted;
    api.progress(scope, AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]), owned).then((progress) => { if (owned()) setRead({ state: 'READY', progress }); },
      () => { if (owned()) setRead({ state: 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, scope.organizationId, scope.schoolId, privacy, version, refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  return <OrganizationSopProgressView t={t} read={read} onRetry={() => setRefresh((n) => n + 1)}/>;
}
