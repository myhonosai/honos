'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from '../localization/provider';
import { HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { SchoolDetailError, schoolDetailApi, schoolDetailId, type SchoolDetailApi } from './http';
import { HqSchoolDetailView, type SchoolDetailState } from './view';
import { HqSchoolHealthCard } from '../hq-school-health/parts';
import { healthApi as defaultHealthApi, type HealthApi } from '../hq-school-health/http';
import { HqSchoolPlanCard } from '../hq-school-plan/plan-card';
import { schoolPlanApi as defaultPlanApi, type SchoolPlanApi } from '../hq-school-plan/http';
import { HqSchoolLocationsCard } from '../hq-school-locations/locations-card';
import { locationApi as defaultLocationApi, type LocationApi } from '../hq-school-locations/http';

/**
 * HQ school detail (C-HQ-3). Read only. A session end hides every fact
 * and retires the read; "Show again" reads fresh. The server decides who may read, on every read.
 */
export function HqSchoolDetail({ schoolId, api = schoolDetailApi, healthApi = defaultHealthApi, planApi = defaultPlanApi, locationApi = defaultLocationApi }:
  { schoolId: string; api?: SchoolDetailApi; healthApi?: HealthApi; planApi?: SchoolPlanApi; locationApi?: LocationApi }): React.ReactElement {
  const { preferences, formattingLocale } = useLocale();
  const valid = schoolDetailId(schoolId) !== null;
  const [state, setState] = useState<SchoolDetailState>(valid ? { state: 'LOADING' } : { state: 'INVALID' });
  const [concealed, setConcealed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0), mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);

  useEffect(() => {
    const conceal = () => { generation.current++; setConcealed(true); setBusy(false); setState(valid ? { state: 'LOADING' } : { state: 'INVALID' }); };
    window.addEventListener(HON_SESSION_INVALIDATED_EVENT, conceal);
    return () => { window.removeEventListener(HON_SESSION_INVALIDATED_EVENT, conceal); };
  }, [valid]);

  useEffect(() => {
    if (concealed || !valid) return;
    const current = ++generation.current, owned = () => mounted.current && current === generation.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    setState({ state: 'LOADING' }); setBusy(true);
    api.read(schoolId, signal, owned).then(
      (view) => { if (owned()) setState({ state: 'READY', view }); },
      (error) => {
        if (!owned() || abort.signal.aborted) return;
        const kind = error instanceof SchoolDetailError ? error.kind : 'UNKNOWN';
        setState({ state: kind === 'DENIED' ? 'DENIED' : kind === 'GONE' ? 'GONE' : kind === 'INVALID' ? 'INVALID' : 'UNAVAILABLE' });
      }).finally(() => { if (owned()) setBusy(false); });
    return () => { abort.abort(); };
  }, [api, schoolId, valid, refresh, concealed]);

  const onRefresh = useCallback(() => setRefresh((n) => n + 1), []);
  const onReveal = useCallback(() => setConcealed(false), []);
  return <HqSchoolDetailView language={preferences.language} formattingLocale={formattingLocale} concealed={concealed} state={state} busy={busy}
    onRefresh={onRefresh} onReveal={onReveal}
    // Shown only with a ready detail; a refresh or concealment unmounts it, so each showing reads fresh.
    plan={state.state === 'READY' && !concealed ? <HqSchoolPlanCard key={refresh} schoolId={schoolId} language={preferences.language} formattingLocale={formattingLocale} api={planApi}/> : null}
    // 0737: HQ owner only, for an active organization and school; the server decides authority again.
    locations={(v) => v.viewer.canManageOwnership && v.organization.organizationStatus === 'ACTIVE' && v.school.schoolStatus === 'ACTIVE'
      ? <HqSchoolLocationsCard key={`${refresh}-${v.organization.organizationId}`} organizationId={v.organization.organizationId}
        organizationName={v.organization.organizationDisplayName}
        schools={v.organization.schools} currentSchoolId={v.school.schoolId} timezone={v.school.timezone} language={preferences.language} api={locationApi}/> : null}
    health={state.state === 'READY' && !concealed ? <HqSchoolHealthCard key={refresh} schoolId={schoolId} language={preferences.language} formattingLocale={formattingLocale} api={healthApi}/> : null}/>;
}
