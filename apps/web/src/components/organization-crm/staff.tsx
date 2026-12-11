'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ORGANIZATION_REGION_NAME_MAX, validateOrganizationRegionName, type OrganizationCrmStaff, type OrganizationCrmStaffCommand, type OrganizationRegion } from '@hon/contracts';
import { OrganizationCrmError, organizationStaffApi, type OrganizationGroupScope, type OrganizationStaffApi } from './http';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * Organization CRM staff and regions (0750). A group owner sees everyone on staff at each location, adds someone already on
 * staff to another location with a role that location offers, ends a role at one location, and keeps regions whose regional
 * managers can run each location of the region (no owner rights, no Organization CRM). The server re-proves every rule.
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
export type StaffRead = { state: 'LOADING' } | { state: 'UNAVAILABLE' } | { state: 'READY'; staff: OrganizationCrmStaff };
type Run = (input: OrganizationCrmStaffCommand) => Promise<boolean>;
export interface RegionForm { regionId: string | null; version: number; name: string; schoolIds: readonly string[] }

/** The region command for the form, or null while it is not acceptable. */
export function regionCommand(form: RegionForm): OrganizationCrmStaffCommand | null {
  let name: string;
  try { name = validateOrganizationRegionName(form.name.trim()); } catch { return null; }
  if (!form.schoolIds.length) return null;
  const schoolIds = [...new Set(form.schoolIds)].sort();
  return form.regionId ? { operation: 'REGION_UPDATE', regionId: form.regionId, expectedVersion: form.version, name, schoolIds }
    : { operation: 'REGION_CREATE', name, schoolIds };
}
/** Roles offered at a location that this person does not hold there yet. */
export function assignableRoles(staff: OrganizationCrmStaff, principalId: string, schoolId: string) {
  const held = new Set(staff.people.find((p) => p.principalId === principalId)?.grants.filter((g) => g.schoolId === schoolId).map((g) => g.roleId) ?? []);
  return staff.roles.filter((r) => r.schoolId === schoolId && !held.has(r.roleId));
}
export const regionFormFor = (r: OrganizationRegion | null): RegionForm => r ? { regionId: r.regionId, version: r.version, name: r.name, schoolIds: r.schoolIds } : { regionId: null, version: 1, name: '', schoolIds: [] };

export function OrganizationStaffView({ t, read, busy, message, onRun, onRetry, initialRegion }: {
  t: T; read: StaffRead; busy: boolean; message?: { text: string; error?: boolean } | null; onRun?: Run; onRetry?: () => void;
  initialRegion?: RegionForm | null;
}): React.ReactElement {
  const [adding, setAdding] = useState<{ principalId: string; schoolId: string; roleId: string } | null>(null);
  const [ending, setEnding] = useState<{ grantId: string; role: string; location: string } | null>(null);
  const [region, setRegion] = useState<RegionForm | null>(initialRegion ?? null);
  const [regionInvalid, setRegionInvalid] = useState(false);
  const [manager, setManager] = useState<{ regionId: string; principalId: string } | null>(null);
  const run = (input: OrganizationCrmStaffCommand, done: () => void) => void onRun?.(input).then((ok) => { if (ok) done(); });
  if (read.state !== 'READY') return <div className={styles.settingsSection} data-testid="organization-staff">
    <h2>{t('staff')}</h2>
    {read.state === 'LOADING' ? <p className={styles.meta}>…</p>
      : <p className={styles.notice} role="alert">{t('staffUnavailable')} <button type="button" className={styles.secondary} onClick={onRetry}>{t('retry')}</button></p>}
  </div>;
  const staff = read.staff;
  const where = (id: string) => staff.locations.find((l) => l.schoolId === id)?.name ?? '';
  const nameOf = (id: string) => staff.people.find((p) => p.principalId === id)?.name ?? '';
  const candidates = staff.people.filter((p) => !p.grants.some((g) => g.owner));
  return <>
    <div className={styles.settingsSection} data-testid="organization-staff">
      <h2>{t('staff')}</h2>
      <p className={styles.intro}>{t('staffIntro')}</p>
      {message ? <p className={styles.meta} role={message.error ? 'alert' : 'status'}>{message.text}</p> : null}
      {staff.people.length ? <ul className={styles.settingsList}>{staff.people.map((p) => <li key={p.principalId} data-testid="organization-staff-person">
        <strong>{p.name}</strong> <span className={styles.meta}>{p.email}</span>
        <ul>{p.grants.map((g) => <li key={g.grantId} data-testid="organization-staff-grant">
          {where(g.schoolId)}: {g.owner ? t('staffOwner') : g.regional ? t('staffRegional') : g.roleName}
          {g.owner || g.regional ? null : <>{' '}<button type="button" className={styles.secondary} disabled={busy} aria-label={`${t('staffEnd')}: ${p.name}, ${where(g.schoolId)}`}
            onClick={() => setEnding({ grantId: g.grantId, role: g.roleName, location: where(g.schoolId) })}>{t('staffEnd')}</button></>}
          {ending?.grantId === g.grantId ? <>{' '}<button type="button" className={styles.primary} disabled={busy}
            onClick={() => run({ operation: 'END_GRANT', grantId: g.grantId }, () => setEnding(null))}>{t('staffEndYes', { role: ending.role, location: ending.location })}</button>
            <button type="button" className={styles.secondary} disabled={busy} onClick={() => setEnding(null)}>{t('cancel')}</button></> : null}
        </li>)}</ul>
        {p.grants.some((g) => g.owner) ? null : adding?.principalId === p.principalId
          ? <div data-testid="organization-staff-add">
            <label>{t('staffLocation')} <select value={adding.schoolId} disabled={busy} onChange={(e) => setAdding({ ...adding, schoolId: e.target.value, roleId: '' })}>
              <option value="">—</option>{staff.locations.map((l) => <option key={l.schoolId} value={l.schoolId}>{l.name}</option>)}</select></label>
            {adding.schoolId ? (assignableRoles(staff, p.principalId, adding.schoolId).length
              ? <>{' '}<label>{t('staffRole')} <select value={adding.roleId} disabled={busy} onChange={(e) => setAdding({ ...adding, roleId: e.target.value })}>
                <option value="">—</option>{assignableRoles(staff, p.principalId, adding.schoolId).map((r) => <option key={r.roleId} value={r.roleId}>{r.roleName}</option>)}</select></label></>
              : <p className={styles.meta}>{t('staffNoRoles')}</p>) : null}
            {' '}<button type="button" className={styles.primary} disabled={busy || !adding.schoolId || !adding.roleId}
              onClick={() => run({ operation: 'ASSIGN', principalId: p.principalId, schoolId: adding.schoolId, roleId: adding.roleId }, () => setAdding(null))}>{t('staffAdd')}</button>
            <button type="button" className={styles.secondary} disabled={busy} onClick={() => setAdding(null)}>{t('cancel')}</button>
          </div>
          : <div><button type="button" className={styles.secondary} disabled={busy} onClick={() => setAdding({ principalId: p.principalId, schoolId: '', roleId: '' })}>{t('staffAddTo')}</button></div>}
      </li>)}</ul> : <p className={styles.notice}>{t('staffNone')}</p>}
      <p className={styles.meta}>{t('staffInviteNote')}</p>
    </div>
    <div className={styles.settingsSection} data-testid="organization-regions">
      <h2>{t('regions')}</h2>
      <p className={styles.intro}>{t('regionsIntro')}</p>
      {staff.regions.length ? <ul className={styles.settingsList}>{staff.regions.map((r) => <li key={r.regionId} data-testid="organization-region">
        <strong>{r.name}</strong> <span className={styles.meta}>{r.schoolIds.map(where).join(', ')}</span>
        <p className={styles.meta}>{t('regionManagers')}: {r.managers.length ? r.managers.map((m) => <span key={m.managerId}>{nameOf(m.principalId)}{' '}
          <button type="button" className={styles.secondary} disabled={busy} aria-label={`${t('regionEndManager')}: ${nameOf(m.principalId)}`}
            onClick={() => run({ operation: 'MANAGER_END', managerId: m.managerId }, () => undefined)}>{t('regionEndManager')}</button>{' '}</span>) : '—'}</p>
        {manager?.regionId === r.regionId ? <div>
          <label>{t('regionPick')} <select value={manager.principalId} disabled={busy} onChange={(e) => setManager({ ...manager, principalId: e.target.value })}>
            <option value="">—</option>{candidates.filter((c) => !r.managers.some((m) => m.principalId === c.principalId))
              .map((c) => <option key={c.principalId} value={c.principalId}>{c.name}</option>)}</select></label>
          {' '}<button type="button" className={styles.primary} disabled={busy || !manager.principalId}
            onClick={() => run({ operation: 'MANAGER_ADD', regionId: r.regionId, principalId: manager.principalId }, () => setManager(null))}>{t('regionAddManager')}</button>
          <button type="button" className={styles.secondary} disabled={busy} onClick={() => setManager(null)}>{t('cancel')}</button>
        </div> : <div className={styles.actions}>
          <button type="button" className={styles.secondary} disabled={busy} onClick={() => setManager({ regionId: r.regionId, principalId: '' })}>{t('regionAddManager')}</button>
          <button type="button" className={styles.secondary} disabled={busy} onClick={() => { setRegion(regionFormFor(r)); setRegionInvalid(false); }}>{t('regionEdit')}</button>
          <button type="button" className={styles.secondary} disabled={busy}
            onClick={() => run({ operation: 'REGION_END', regionId: r.regionId, expectedVersion: r.version }, () => undefined)}>{t('regionEnd')}</button>
        </div>}
      </li>)}</ul> : <p className={styles.notice}>{t('regionsNone')}</p>}
      {region ? <form className={styles.settingsForm} data-testid="organization-region-form" onSubmit={(e) => {
          e.preventDefault(); const input = regionCommand(region);
          if (!input) { setRegionInvalid(true); return; }
          setRegionInvalid(false); run(input, () => setRegion(null)); }}>
        <label className={styles.field} data-wide="true">{t('regionName')}<input name="region-name" value={region.name} maxLength={ORGANIZATION_REGION_NAME_MAX} required disabled={busy}
          onChange={(e) => setRegion({ ...region, name: e.target.value })}/></label>
        <fieldset className={styles.field} data-wide="true"><legend>{t('regionLocations')}</legend>
          {staff.locations.map((l) => <label key={l.schoolId}><input type="checkbox" checked={region.schoolIds.includes(l.schoolId)} disabled={busy}
            onChange={() => setRegion({ ...region, schoolIds: region.schoolIds.includes(l.schoolId) ? region.schoolIds.filter((x) => x !== l.schoolId) : [...region.schoolIds, l.schoolId] })}/> {l.name}</label>)}
        </fieldset>
        {regionInvalid ? <p className={styles.meta} role="alert">{t('regionCheck')}</p> : null}
        <div className={styles.actions} data-wide="true">
          <button type="submit" className={styles.primary} disabled={busy}>{busy ? t('saving') : t('save')}</button>
          <button type="button" className={styles.secondary} disabled={busy} onClick={() => setRegion(null)}>{t('cancel')}</button>
        </div>
      </form> : <div><button type="button" className={styles.primary} disabled={busy} onClick={() => { setRegion(regionFormFor(null)); setRegionInvalid(false); }}>{t('addRegion')}</button></div>}
    </div>
  </>;
}

const signalFor = (abort: AbortController) => AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]);

/** Loads and changes staff for the Organization CRM page; hidden until the person is known to be a group owner. */
export function OrganizationStaffSection({ t, scope, privacy, api = organizationStaffApi }: {
  t: T; scope: OrganizationGroupScope; privacy: number; api?: OrganizationStaffApi;
}): React.ReactElement {
  const [read, setRead] = useState<StaffRead>({ state: 'LOADING' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const abort = new AbortController(), owned = () => mounted.current && !abort.signal.aborted;
    api.read(scope, signalFor(abort), owned).then((staff) => { if (owned()) setRead({ state: 'READY', staff }); }, () => { if (owned()) setRead({ state: 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, scope.organizationId, scope.schoolId, privacy, refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  const onRun = useCallback((input: OrganizationCrmStaffCommand) => {
    if (busy) return Promise.resolve(false);
    const abort = new AbortController(), owned = () => mounted.current;
    setBusy(true); setMessage(null);
    return api.command(scope, input, crypto.randomUUID(), signalFor(abort), owned).then((result) => {
      if (!owned()) return false;
      setBusy(false); setRead({ state: 'READY', staff: result.staff }); setMessage({ text: t('staffDone') }); return true;
    }, (error) => {
      if (!owned()) return false;
      const kind = error instanceof OrganizationCrmError ? error.kind : 'UNKNOWN';
      const key = (['EXISTS', 'GONE', 'CHANGED', 'INVALID'].includes(kind) ? `staffErr${kind}` : 'staffErrOTHER') as OrganizationCrmKey;
      setBusy(false); setMessage({ text: t(key), error: true });
      if (kind !== 'INVALID') setRefresh((n) => n + 1);
      return false;
    });
  }, [busy, api, scope, t]);
  return <OrganizationStaffView t={t} read={read} busy={busy} message={message} onRun={onRun} onRetry={() => setRefresh((n) => n + 1)}/>;
}
