'use client';

import React, { useEffect, useRef, useState } from 'react';
import { schoolEntryApi } from '../school-entry/http';
import { loadHqSchoolDirectory } from '../hq-school-directory-http';
import { HqSchoolVisitError, enterSchoolAsHq } from '../hq-school-visit/http';
import { hqSchoolVisitText } from '../hq-school-visit/copy';
import type { StaffReportingSchoolChoice } from '../staff-reporting-schools-http';
import { SCHOOL_SHELL_NAV, schoolShellHref } from '../school-shell/catalog';
import styles from './switcher.module.css';

/**
 * Account switcher under the logo (owner, 2026-11-24; like HighLevel's sub-account switcher). Navigation only:
 * it lists HON HQ for HQ people (with a link to go inside any school from the HQ schools list) and the schools this
 * person already has access to, including schools HQ is inside right now. Every school page and API
 * still verifies the school itself; the list grants nothing.
 */
const copy = {
  en: { label: 'Switch account', hq: 'HON HQ', hqSub: 'Company control plane', search: 'Find a school', none: 'No other schools', current: 'Current', goInside: 'Go inside another school…', goInsideSub: 'Pick from all HON schools', org: 'Organization CRM', orgSub: 'Manage every location together', inside: 'Go inside a location', insideSub: 'Opens that location\'s School CRM' , hqList: 'Go inside a school', entering: 'Opening…', enterFailed: 'Could not open that school. Try again.', allSchools: 'All schools…', allSchoolsSub: 'Open the HQ schools list' },
  ko: { label: '계정 전환', hq: 'HON HQ', hqSub: '회사 관리', search: '도장 찾기', none: '다른 도장이 없습니다', current: '현재', goInside: '다른 도장에 들어가기…', goInsideSub: 'HON의 모든 도장에서 고르기', org: '조직 CRM', orgSub: '모든 지점을 함께 관리', inside: '지점 안으로 들어가기', insideSub: '그 지점의 스쿨 CRM을 엽니다' , hqList: '도장 안으로 들어가기', entering: '여는 중…', enterFailed: '그 도장을 열 수 없습니다. 다시 시도하세요.', allSchools: '모든 도장…', allSchoolsSub: 'HQ 도장 목록 열기' },
  es: { label: 'Cambiar de cuenta', hq: 'HON HQ', hqSub: 'Panel de la empresa', search: 'Buscar escuela', none: 'No hay otras escuelas', current: 'Actual', goInside: 'Entrar en otra escuela…', goInsideSub: 'Elige entre todas las escuelas de HON', org: 'CRM de la organización', orgSub: 'Gestiona todas las sedes juntas', inside: 'Entrar en una sede', insideSub: 'Abre el CRM escolar de esa sede' , hqList: 'Entrar en una escuela', entering: 'Abriendo…', enterFailed: 'No se pudo abrir esa escuela. Inténtalo de nuevo.', allSchools: 'Todas las escuelas…', allSchoolsSub: 'Abrir la lista de escuelas de HQ' },
} as const;
const text = (language: string) => language === 'ko' ? copy.ko : language === 'es' ? copy.es : copy.en;

/** `organization`: on an Organization CRM page, opened through `schoolId`, one of the group's locations (owner 2026-12-10:
 *  "Organization should have school picker like hq" - the group first, then the locations to go inside). */
export type SwitcherCurrent = { kind: 'hq' } | { kind: 'school'; schoolId: string; schoolName: string | null } | { kind: 'organization'; schoolId: string };
export const schoolHomeHref = (choice: Pick<StaffReportingSchoolChoice, 'organizationId' | 'schoolId'>) =>
  schoolShellHref(SCHOOL_SHELL_NAV[0]!.routes[0]!, { organizationId: choice.organizationId, schoolId: choice.schoolId });

/** Close an open menu on a click or tap outside it, or on Escape (owner preference for every menu). Returns the unbind. */
export function bindSwitcherDismiss(menu: HTMLDetailsElement, doc: Document): () => void {
  const close = () => { if (menu.open) menu.open = false; };
  const pointer = (event: Event) => { if (menu.open && !menu.contains(event.target as Node)) close(); };
  const key = (event: KeyboardEvent) => { if (menu.open && event.key === 'Escape') { close(); menu.querySelector('summary')?.focus(); } };
  doc.addEventListener('pointerdown', pointer); doc.addEventListener('keydown', key);
  return () => { doc.removeEventListener('pointerdown', pointer); doc.removeEventListener('keydown', key); };
}

/** Pure view, so it can be rendered and tested without a network. */
/** A school HQ can go inside (HQ directory, active only). */
export type HqSwitcherSchool = Readonly<{ schoolId: string; schoolName: string; organizationName: string }>;
export function SchoolSwitcherView({ language, current, isHq, schools, query = '', onQuery = () => {}, onOpen, hqSchools = null, entering = null, enterFailed = false, onEnter }: {
  language: string; current: SwitcherCurrent; isHq: boolean; schools: readonly StaffReportingSchoolChoice[]; query?: string; onQuery?: (q: string) => void; onOpen?: () => void;
  /** Owner 2026-12-10 ("act just like GHL"): the HQ list right in the dropdown; one click goes inside (logged HQ visit). null = not loaded. */
  hqSchools?: readonly HqSwitcherSchool[] | null; entering?: string | null; enterFailed?: boolean | string; onEnter?: (schoolId: string) => void;
}): React.ReactElement | null {
  const c = text(language);
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => menu.current ? bindSwitcherDismiss(menu.current, document) : undefined);
  // Shown to HQ people everywhere, and to anyone with more than one school (multi-location organizations).
  if (!isHq && schools.length < 2) return null;
  const q = query.trim().toLocaleLowerCase();
  const shown = schools.filter(s => !q || s.schoolName.toLocaleLowerCase().includes(q) || s.organizationName.toLocaleLowerCase().includes(q));
  const own = new Set(schools.map(s => s.schoolId));
  const hqShown = hqSchools?.filter(s => !own.has(s.schoolId) && (!q || s.schoolName.toLocaleLowerCase().includes(q) || s.organizationName.toLocaleLowerCase().includes(q))) ?? null;
  // Organization CRM entry: when this school's organization has two or more locations this person can open.
  // Navigation only; the page and API check live group ownership.
  const via = current.kind === 'hq' ? undefined : schools.find(s => s.schoolId === current.schoolId);
  const currentOrg = via?.organizationId;
  const showOrganization = !!via && schools.filter(s => s.organizationId === currentOrg).length >= 2;
  const inOrganization = current.kind === 'organization';
  const currentLabel = current.kind === 'hq' ? c.hq : current.kind === 'organization' ? via?.organizationName ?? c.org
    : current.schoolName ?? via?.schoolName ?? c.label;
  // The group's pages always carry the location they are opened through, so they never wait for a school choice.
  const organizationHref = via ? schoolShellHref({ href: '/staff/organization', titleKey: 'orgCrm', scoped: true }, via) : '/staff/organization';
  return <details ref={menu} className={styles.switcher} data-account-switcher="" onToggle={e => { if ((e.currentTarget as HTMLDetailsElement).open) onOpen?.(); }}>
    <summary aria-label={`${c.label}: ${currentLabel}`}><span className={styles.current}>{currentLabel}</span><span aria-hidden="true" className={styles.caret}>▾</span></summary>
    <div className={styles.panel} role="menu" aria-label={c.label}>
      {(schools.length > 6 || (hqSchools?.length ?? 0) > 6) && <input type="search" className={styles.search} aria-label={c.search} placeholder={c.search} value={query} onChange={e => onQuery(e.target.value)} />}
      {isHq && <a role="menuitem" href="/hq" data-switch-to="hq" aria-current={current.kind === 'hq' ? 'true' : undefined}><strong>{c.hq}</strong><small>{c.hqSub}</small></a>}
      {isHq && hqSchools === null && <a role="menuitem" href="/hq/schools" data-switch-to="hq-schools"><strong>{c.goInside}</strong><small>{c.goInsideSub}</small></a>}
      {showOrganization && <a role="menuitem" href={organizationHref} data-switch-to="organization-crm" aria-current={inOrganization ? 'true' : undefined}><strong>{c.org}</strong><small>{via?.organizationName ?? c.orgSub}</small></a>}
      {inOrganization && <p className={styles.none} data-switch-heading="inside"><strong>{c.inside}</strong><br/>{c.insideSub}</p>}
      {shown.map(s => <a key={s.schoolId} role="menuitem" href={schoolHomeHref(s)} data-switch-to={s.schoolId}
        aria-current={current.kind === 'school' && current.schoolId === s.schoolId ? 'true' : undefined}>{/* in the group, no location is current */}<strong>{s.schoolName}</strong><small>{s.organizationName}</small></a>)}
      {shown.length === 0 && !hqShown?.length && <p className={styles.none}>{c.none}</p>}
      {isHq && hqShown && <>
        {hqShown.length > 0 && <p className={styles.none} data-switch-heading="hq-list"><strong>{c.hqList}</strong></p>}
        {enterFailed && <p className={styles.none} role="alert">{typeof enterFailed === 'string' ? enterFailed : c.enterFailed}</p>}
        {hqShown.map(s => <button key={s.schoolId} type="button" role="menuitem" data-switch-to={`hq:${s.schoolId}`} disabled={entering !== null}
          aria-busy={entering === s.schoolId || undefined} onClick={() => onEnter?.(s.schoolId)}>
          <strong>{s.schoolName}</strong><small>{entering === s.schoolId ? c.entering : s.organizationName}</small></button>)}
        <a role="menuitem" href="/hq/schools" data-switch-to="hq-schools"><strong>{c.allSchools}</strong><small>{c.allSchoolsSub}</small></a>
      </>}
    </div>
  </details>;
}

async function readIsHq(signal: AbortSignal): Promise<boolean> {
  const response = await fetch('/api/v1/hq/session', { method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', headers: { Accept: 'application/json' }, signal });
  if (!response.ok) return false;
  const body = await response.json() as { data?: { hqRole?: unknown } };
  return typeof body?.data?.hqRole === 'string';
}

/** A display hint only, never authority: it lets a school page show the HQ entry after an HQ visit. Opening the
 * menu re-checks the HQ session, and a refusal removes the entry and the hint. */
const HQ_HINT = 'hon.switcher.hq';
export function rememberHqHint(value: boolean): void { try { if (value) localStorage.setItem(HQ_HINT, '1'); else localStorage.removeItem(HQ_HINT); } catch { /* storage off */ } }
export function readHqHint(): boolean { try { return localStorage.getItem(HQ_HINT) === '1'; } catch { return false; } }

/**
 * No reads on mount (school pages promise no reads until the person asks). Inside HQ the shell already proved
 * HQ access; the school list loads when the menu is first opened. Inside a school the parent passes the school
 * list it already read, and the HQ entry is re-checked when the menu is opened. Failures drop that part.
 */
export function SchoolSwitcher({ language, current, inHq = false, schools: known }: {
  language: string; current: SwitcherCurrent; inHq?: boolean; schools?: readonly StaffReportingSchoolChoice[];
}): React.ReactElement | null {
  const [isHq, setIsHq] = useState(inHq);
  const [loaded, setLoaded] = useState<readonly StaffReportingSchoolChoice[]>([]);
  const [query, setQuery] = useState('');
  const [wanted, setWanted] = useState(false);
  const [hqSchools, setHqSchools] = useState<readonly HqSwitcherSchool[] | null>(null);
  const [entering, setEntering] = useState<string | null>(null);
  const [enterFailed, setEnterFailed] = useState<string | false>(false);
  const retry = useRef<{ schoolId: string; key: string } | null>(null);
  useEffect(() => { if (inHq) rememberHqHint(true); else setIsHq(readHqHint()); }, [inHq]);
  useEffect(() => {
    if (!wanted) return;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]);
    if (!inHq && readHqHint()) readIsHq(signal).then(value => { if (!abort.signal.aborted) { setIsHq(value); if (!value) rememberHqHint(false); } }, () => {});
    // HQ people: every active school, listed in place (the directory API re-checks HQ authority; a refusal keeps the link).
    if (inHq || readHqHint()) loadHqSchoolDirectory(signal).then(d => { if (!abort.signal.aborted) setHqSchools(d.schools
      .filter(s => s.schoolOperationalStatus === 'ACTIVE' && s.organizationOperationalStatus === 'ACTIVE')
      .map(s => ({ schoolId: s.schoolId, schoolName: s.schoolDisplayName, organizationName: s.organizationDisplayName }))); }, () => {});
    if (!known) schoolEntryApi.choices(signal).then(result => { if (!abort.signal.aborted && result.state === 'SELECTION_REQUIRED') setLoaded(result.schools); }, () => {});
    return () => abort.abort();
  }, [wanted, inHq, known]);
  // Going inside is the same logged 4-hour HQ visit as the HQ schools list; an unknown outcome retries with the same key.
  const onEnter = (schoolId: string) => {
    if (entering) return;
    const key = retry.current?.schoolId === schoolId ? retry.current.key : crypto.randomUUID();
    retry.current = { schoolId, key }; setEntering(schoolId); setEnterFailed(false);
    enterSchoolAsHq(schoolId, key).then(receipt => { rememberHqHint(true); retry.current = null; window.location.assign(schoolHomeHref(receipt)); },
      (failure) => {
        // Only an unknown outcome keeps the key (a retry can never open two visits); anything else starts fresh. Same wording as the HQ schools list.
        const reason = failure instanceof HqSchoolVisitError ? failure.reason : 'unavailable';
        if (reason !== 'unknown') retry.current = null;
        setEntering(null); setEnterFailed(hqSchoolVisitText(language, reason === 'signedOut' ? 'failSignedOut' : reason === 'forbidden' ? 'failForbidden' : reason === 'unknown' ? 'failUnknown' : 'failUnavailable'));
      });
  };
  return <SchoolSwitcherView language={language} current={current} isHq={isHq} schools={known ?? loaded} query={query} onQuery={setQuery}
    onOpen={() => setWanted(true)} hqSchools={isHq ? hqSchools : null} entering={entering} enterFailed={enterFailed} onEnter={onEnter} />;
}
