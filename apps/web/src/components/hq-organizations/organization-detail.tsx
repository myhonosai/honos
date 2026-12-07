'use client';
import React, { useEffect, useRef, useState } from 'react';
import type { HqSchoolDetail } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { SchoolDetailError, schoolDetailApi, schoolDetailId, type SchoolDetailApi } from '../hq-school-detail/http';
import { HqSchoolLocationsCard } from '../hq-school-locations/locations-card';
import { locationApi as defaultLocationApi, type LocationApi } from '../hq-school-locations/http';
import { SchoolOwnerInvitations } from '../owner-invitations/workbench';
import { hqSchoolStatus } from '../hq-school-management-copy';
import { organizationsText, type OrganizationsKey } from './copy';
import styles from '../hq-access/hq-access.module.css';

export type OrganizationDetailState =
  | { state: 'LOADING' } | { state: 'READY'; view: HqSchoolDetail }
  | { state: 'MISSING' } | { state: 'MISMATCH' } | { state: 'GONE' } | { state: 'DENIED' } | { state: 'SESSION' } | { state: 'UNAVAILABLE' };

export type OrganizationDetailViewProps = Readonly<{ language: string; state: OrganizationDetailState;
  locations: (view: HqSchoolDetail) => React.ReactNode; invite: (view: HqSchoolDetail) => React.ReactNode }>;

/** Can HQ add locations and invite here? Only a hint for what to show; every command is decided by the server again. */
export function organizationManageable(view: HqSchoolDetail): boolean {
  return view.viewer.canManageOwnership && view.organization.organizationStatus === 'ACTIVE' && view.organization.schools.some(s => s.schoolStatus === 'ACTIVE');
}

/** The read answer is shown only when the location belongs to the organization in the link. */
export function organizationDetailFor(view: HqSchoolDetail, organizationId: string): OrganizationDetailState {
  return view.organization.organizationId.toLowerCase() === organizationId.toLowerCase() ? { state: 'READY', view } : { state: 'MISMATCH' };
}

/** Presentation only: the organization as the verified school-detail answer describes it. */
export function OrganizationDetailView(p: OrganizationDetailViewProps): React.ReactElement {
  const t = (key: OrganizationsKey, vars?: Record<string, string>) => organizationsText(p.language, key, vars);
  const { state } = p;
  const problem: OrganizationsKey | null = state.state === 'MISSING' ? 'missing' : state.state === 'MISMATCH' ? 'mismatch' : state.state === 'GONE' ? 'gone'
    : state.state === 'DENIED' ? 'denied' : state.state === 'SESSION' ? 'session' : state.state === 'UNAVAILABLE' ? 'unavailable' : null;
  const org = state.state === 'READY' ? state.view.organization : null;
  return <section className={styles.access} aria-labelledby="hq-org-title" data-hq-organization={state.state.toLowerCase()}>
    <p className={styles.meta}><a href="/hq/schools/organizations">{t('back')}</a></p>
    {state.state === 'LOADING' && <p className={styles.meta} role="status">{t('detailLoading')}</p>}
    {problem && <div className={styles.notice} role="alert"><p>{t(problem)}</p></div>}
    {state.state === 'READY' && org && <>
      <div className={styles.head}><div>
        <h1 id="hq-org-title">{org.organizationDisplayName}</h1>
        <p className={styles.meta}>{t('status')}: {hqSchoolStatus(p.language, org.organizationStatus)} · {org.schoolCount === 1 ? t('location') : t('locations', { n: String(org.schoolCount) })}
          {' · '}{t('owner', { status: t(`o_${org.ownerOnboarding.status}` as OrganizationsKey) })}</p>
      </div></div>
      {organizationManageable(state.view) ? <>{p.locations(state.view)}{p.invite(state.view)}</> : <>
        <article className={styles.card} aria-labelledby="hq-org-locations">
          <div className={styles.cardHead}><h2 id="hq-org-locations">{t('locationsTitle')}</h2></div>
          <ul className={styles.list}>{org.schools.map(s => <li key={s.schoolId}><a href={`/hq/schools/${encodeURIComponent(s.schoolId)}`}>{s.schoolDisplayName}</a>
            {' · '}{hqSchoolStatus(p.language, s.schoolStatus)}</li>)}</ul>
        </article>
        <p className={styles.meta}>{t(org.organizationStatus === 'ACTIVE' ? 'readOnly' : 'inactive')}</p>
      </>}
    </>}
  </section>;
}

/**
 * HQ organization page. Opened through one of its locations (`?location=`): one HQ school-detail read, which carries the
 * organization and its locations. The answer must belong to the organization in the link, or nothing is shown.
 */
export function HqOrganizationDetail({ organizationId, locationId, api = schoolDetailApi, locationApi = defaultLocationApi }:
  { organizationId: string; locationId: string | null; api?: SchoolDetailApi; locationApi?: LocationApi }): React.ReactElement {
  const { preferences } = useLocale();
  const orgId = schoolDetailId(organizationId), schoolId = locationId ? schoolDetailId(locationId) : null;
  const initial: OrganizationDetailState = orgId && schoolId ? { state: 'LOADING' } : { state: 'MISSING' };
  const [state, setState] = useState<OrganizationDetailState>(initial);
  const generation = useRef(0), mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);
  useEffect(() => {
    const conceal = () => { generation.current++; setState({ state: 'SESSION' }); };
    window.addEventListener(HON_SESSION_INVALIDATED_EVENT, conceal);
    return () => window.removeEventListener(HON_SESSION_INVALIDATED_EVENT, conceal);
  }, []);
  useEffect(() => {
    if (!orgId || !schoolId) return;
    const current = ++generation.current, owned = () => mounted.current && current === generation.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.read(schoolId, signal, owned).then(
      view => { if (owned()) setState(organizationDetailFor(view, orgId)); },
      error => {
        if (!owned() || abort.signal.aborted) return;
        const kind = error instanceof SchoolDetailError ? error.kind : 'UNKNOWN';
        setState({ state: kind === 'DENIED' ? 'DENIED' : kind === 'GONE' ? 'GONE' : kind === 'SESSION' ? 'SESSION' : kind === 'INVALID' ? 'MISSING' : 'UNAVAILABLE' });
      });
    return () => abort.abort();
  }, [api, orgId, schoolId]);
  const active = (v: HqSchoolDetail) => v.organization.schools.find(s => s.schoolStatus === 'ACTIVE') ?? v.organization.schools[0];
  return <OrganizationDetailView language={preferences.language} state={state}
    locations={v => <HqSchoolLocationsCard organizationId={v.organization.organizationId} organizationName={v.organization.organizationDisplayName}
      schools={v.organization.schools} currentSchoolId="" alwaysList total={v.organization.schoolCount} timezone={v.school.timezone} language={preferences.language} api={locationApi}/>}
    // The invite goes to one active location with scope GROUP; the server makes the owner of every location in this organization.
    invite={v => <SchoolOwnerInvitations hq organization={{ schoolId: active(v)!.schoolId, organizationName: v.organization.organizationDisplayName }}/>}/>;
}
