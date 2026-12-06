'use client';
import React, { useEffect, useRef, useState } from 'react';
import { CAMPAIGN_REVENUE_DAYS_DEFAULT, type CampaignRevenueDays } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { ReportsError, schoolReportsApi, type SchoolReportsApi } from '../school-reports/http';
import { CampaignRevenueView, type CampaignRevenueReadState } from './view';

/**
 * Campaign revenue page (CR1, 0765). Reads the selected school's report; a school change, a session end or the shell's
 * privacy events hide the page at once and retire any read in flight. Nothing here writes, sends or charges.
 */
export function CampaignRevenuePage({ api = schoolReportsApi }: { api?: Pick<SchoolReportsApi, 'campaignRevenue'> }): React.ReactElement {
  const { preferences } = useLocale();
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [days, setDays] = useState<CampaignRevenueDays>(CAMPAIGN_REVENUE_DAYS_DEFAULT);
  const [refresh, setRefresh] = useState(0);
  const [report, setReport] = useState<CampaignRevenueReadState>({ state: 'LOADING' });
  const [busy, setBusy] = useState(false);
  const gen = useRef(0), privacy = useRef(0), mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; gen.current++; }; }, []);
  useEffect(() => onShellPrivacyEvent(() => {
    concealShellPrivateNow(); gen.current++; privacy.current++; setReport({ state: 'LOADING' }); setBusy(false);
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);
  useEffect(() => { setReport({ state: 'LOADING' }); }, [orgId, schoolId]);

  useEffect(() => {
    const current = ++gen.current, shown = privacy.current;
    if (!orgId || !schoolId || shell.phase !== 'READY') { setReport({ state: 'LOADING' }); setBusy(false); return; }
    const owned = () => mounted.current && current === gen.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]);
    setBusy(true);
    api.campaignRevenue({ organizationId: orgId, schoolId }, days, signal, owned).then(
      (read) => { if (owned()) { setReport({ state: 'READY', read }); setBusy(false); } },
      (error) => {
        if (!owned() || abort.signal.aborted) return;
        setReport({ state: error instanceof ReportsError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); setBusy(false);
      });
    return () => { abort.abort(); };
  }, [api, orgId, schoolId, days, refresh, shell.phase]);

  return <CampaignRevenueView language={preferences.language} waiting={shell.phase === 'IDLE' || shell.phase === 'LOADING'} concealed={shell.phase === 'CONCEALED'}
    hasSchool={Boolean(orgId && schoolId)} report={report} days={days} busy={busy} onDays={setDays} onRefresh={() => setRefresh((x) => x + 1)}/>;
}
