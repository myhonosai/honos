'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SaasAccessOverviewCursor, SaasAccessOverviewOrganization } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { AccessOverviewError, accessApi } from '../hq-access/http';
import { hqSchoolStatus } from '../hq-school-management-copy';
import { organizationsText, type OrganizationsKey } from './copy';
import styles from '../hq-access/hq-access.module.css';

export type OrganizationsApi = Pick<typeof accessApi, 'overview'>;
export type OrganizationsState =
  | { state: 'LOADING' }
  | { state: 'READY'; items: readonly SaasAccessOverviewOrganization[]; next: SaasAccessOverviewCursor | null; loadingMore: boolean; moreFailed: boolean }
  | { state: 'DENIED' } | { state: 'SESSION' } | { state: 'UNAVAILABLE' };

/** The organization page link: opened through one of its locations, which the page checks belongs to it. */
export function organizationHref(o: Pick<SaasAccessOverviewOrganization, 'organizationId' | 'schools'>): string | null {
  const first = o.schools.find(s => s.schoolStatus === 'ACTIVE') ?? o.schools[0];
  return first ? `/hq/schools/organizations/${encodeURIComponent(o.organizationId)}?location=${encodeURIComponent(first.schoolId)}` : null;
}

export type OrganizationsListViewProps = Readonly<{ language: string; state: OrganizationsState; query: string;
  onQuery: (q: string) => void; onMore: () => void; onRetry: () => void }>;

/** Presentation only: what the verified access overview says, grouped by organization. */
export function OrganizationsListView(p: OrganizationsListViewProps): React.ReactElement {
  const t = (key: OrganizationsKey, vars?: Record<string, string>) => organizationsText(p.language, key, vars);
  const { state } = p;
  const q = p.query.trim().toLowerCase();
  const items = state.state === 'READY' ? state.items.filter(o => !q || o.organizationDisplayName.toLowerCase().includes(q)
    || o.schools.some(s => s.schoolDisplayName.toLowerCase().includes(q))) : [];
  return <section className={styles.access} aria-labelledby="hq-orgs-title" data-hq-organizations={state.state.toLowerCase()}>
    <div className={styles.head}><div><h1 id="hq-orgs-title">{t('title')}</h1><p className={styles.intro}>{t('intro')}</p></div></div>
    {state.state === 'LOADING' && <p className={styles.meta} role="status">{t('loading')}</p>}
    {(state.state === 'DENIED' || state.state === 'SESSION' || state.state === 'UNAVAILABLE') && <div className={styles.notice} role="alert">
      <p>{t(state.state === 'DENIED' ? 'denied' : state.state === 'SESSION' ? 'session' : 'unavailable')}</p>
      {state.state === 'UNAVAILABLE' && <button type="button" className={styles.secondary} onClick={p.onRetry}>{t('retry')}</button>}
    </div>}
    {state.state === 'READY' && <>
      <div className={styles.form}><label>{t('search')}<input type="search" value={p.query} maxLength={120} onChange={e => p.onQuery(e.target.value)}/></label></div>
      {state.items.length === 0 ? <p className={styles.meta}>{t('empty')}</p> : items.length === 0 ? <p className={styles.meta}>{t('noMatch')}</p> : null}
      <ul className={styles.list} data-hq-organizations-list="">{items.map(o => {
        const href = organizationHref(o), extra = o.schoolCount - o.schools.length;
        return <li key={o.organizationId} className={styles.card} data-organization-id={o.organizationId}>
          <div className={styles.cardHead}><h2>{href ? <a href={href}>{o.organizationDisplayName}</a> : o.organizationDisplayName}</h2>
            <span className={styles.status} data-tone={o.organizationStatus === 'ACTIVE' ? 'ready' : 'blocked'}>{hqSchoolStatus(p.language, o.organizationStatus)}</span></div>
          <p className={styles.meta}>{o.schoolCount === 1 ? t('location') : t('locations', { n: String(o.schoolCount) })}
            {' · '}{t('owner', { status: t(`o_${o.ownerOnboarding.status}` as OrganizationsKey) })}</p>
          <p className={styles.meta}>{o.schools.map((s, i) => <React.Fragment key={s.schoolId}>{i > 0 && ', '}<a href={`/hq/schools/${encodeURIComponent(s.schoolId)}`}>{s.schoolDisplayName}</a></React.Fragment>)}
            {extra > 0 && ` ${t('andMore', { n: String(extra) })}`}</p>
          {href && <div className={styles.actions}><a className={styles.secondary} href={href}>{t('open')}</a></div>}
        </li>;
      })}</ul>
      {state.moreFailed && <p className={styles.meta} role="alert">{t('unavailable')}</p>}
      {state.next && <div className={styles.actions}><button type="button" className={styles.secondary} disabled={state.loadingMore} onClick={p.onMore}>{t(state.loadingMore ? 'loadingMore' : 'more')}</button></div>}
    </>}
  </section>;
}

/**
 * HQ > Schools > Organizations. Reads the HQ access overview (HQ owner, or an HQ operator with hq.billing.manage), which already
 * lists every organization with its locations. Read only; the server decides who may read on every page.
 */
export function HqOrganizations({ api = accessApi }: { api?: OrganizationsApi }): React.ReactElement {
  const { preferences } = useLocale();
  const [state, setState] = useState<OrganizationsState>({ state: 'LOADING' });
  const [query, setQuery] = useState('');
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0), mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);
  useEffect(() => {
    const conceal = () => { generation.current++; setState({ state: 'SESSION' }); };
    window.addEventListener(HON_SESSION_INVALIDATED_EVENT, conceal);
    return () => window.removeEventListener(HON_SESSION_INVALIDATED_EVENT, conceal);
  }, []);
  const fail = (error: unknown): OrganizationsState => {
    const kind = error instanceof AccessOverviewError ? error.kind : 'UNKNOWN';
    return { state: kind === 'DENIED' ? 'DENIED' : kind === 'SESSION' ? 'SESSION' : 'UNAVAILABLE' };
  };
  useEffect(() => {
    const current = ++generation.current, owned = () => mounted.current && current === generation.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    setState({ state: 'LOADING' });
    api.overview({ status: null, cursor: null }, signal, owned).then(
      view => { if (owned()) setState({ state: 'READY', items: view.organizations, next: view.nextCursor, loadingMore: false, moreFailed: false }); },
      error => { if (owned() && !abort.signal.aborted) setState(fail(error)); });
    return () => abort.abort();
  }, [api, refresh]);
  const onMore = useCallback(() => {
    if (state.state !== 'READY' || !state.next || state.loadingMore) return;
    const current = generation.current, owned = () => mounted.current && current === generation.current;
    const cursor = state.next;
    setState({ ...state, loadingMore: true, moreFailed: false });
    api.overview({ status: null, cursor }, AbortSignal.timeout(15000), owned).then(
      view => { if (owned()) setState(s => s.state !== 'READY' ? s : { state: 'READY', loadingMore: false, moreFailed: false, next: view.nextCursor,
        items: [...s.items, ...view.organizations.filter(o => !s.items.some(x => x.organizationId === o.organizationId))] }); },
      error => { if (!owned()) return; const f = fail(error); setState(s => f.state === 'UNAVAILABLE' && s.state === 'READY' ? { ...s, loadingMore: false, moreFailed: true } : f); });
  }, [api, state]);
  return <OrganizationsListView language={preferences.language} state={state} query={query} onQuery={setQuery} onMore={onMore} onRetry={() => setRefresh(n => n + 1)}/>;
}
