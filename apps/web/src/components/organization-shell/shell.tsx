'use client';
import React, { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { defaultArtStyle } from '../hon-command/roster';
import { useLocale } from '../localization/provider';
import { LocaleUtility } from '../localization/utility';
import { SchoolShellFrame } from '../school-shell/frame';
import { SchoolShellProvider, type SchoolShellState } from '../school-shell/context';
import { SchoolSwitcher } from '../school-switcher/switcher';
import { subjectMark } from '../school-entry/organizations';
import { myOrganizationsApi, OrganizationCrmError } from '../organization-crm/http';
import type { StaffReportingSchoolChoice } from '../staff-reporting-schools-http';
import type { MyOrganization } from '@hon/contracts';
import { OrganizationLayerProvider, type OrganizationLayer } from './context';
import { organizationShellText } from './copy';
import styles from './shell.module.css';

/**
 * Organization CRM as its own layer (/org, owner 2026-12-10: "like hq to school. Full separate layer").
 * The shell lists the person's own groups (0785 read) and keeps the open group for the tab; it never opens a School CRM.
 * Presentation and navigation only: every Organization CRM API call re-proves the live group owner.
 */
export const ORGANIZATION_SHELL_STORAGE_KEY = 'hon.org-shell.organization';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tabStorage = (): Storage | null => { try { return window.sessionStorage; } catch { return null; } };

export function readRememberedOrganization(storage: Pick<Storage, 'getItem'> | null, subject: string): string | null {
  try {
    const v = JSON.parse(storage?.getItem(ORGANIZATION_SHELL_STORAGE_KEY) ?? 'null') as unknown;
    if (!v || typeof v !== 'object') return null;
    const { organizationId, who } = v as { organizationId?: unknown; who?: unknown };
    return typeof organizationId === 'string' && UUID.test(organizationId) && who === subjectMark(subject) ? organizationId.toLowerCase() : null;
  } catch { return null; }
}
export function linkedOrganization(search: string): string | null {
  const id = new URLSearchParams(search).get('organizationId');
  return id && UUID.test(id) ? id.toLowerCase() : null;
}

/** Which group to open: the link's, else this tab's remembered one, else the only one. null = the person chooses. */
export function pickOrganization(groups: readonly MyOrganization[], linked: string | null, remembered: string | null): MyOrganization | null {
  const find = (id: string | null) => id ? groups.find(g => g.organizationId.toLowerCase() === id) ?? null : null;
  return find(linked) ?? find(remembered) ?? (groups.length === 1 ? groups[0]! : null);
}
export const organizationChoicesOf = (group: MyOrganization): StaffReportingSchoolChoice[] => group.locations.map(l => ({
  organizationId: group.organizationId, schoolId: l.schoolId, organizationName: group.name, schoolName: l.name }));

export type OrganizationShellPhase = 'LOADING' | 'READY' | 'CHOOSE' | 'NONE' | 'UNAVAILABLE' | 'SESSION';

export function OrganizationShell({ sessionSubject, children }: { sessionSubject: string; children?: ReactNode }): React.ReactElement {
  const path = usePathname() ?? '/org';
  const { preferences } = useLocale();
  const language = preferences.language;
  const [groups, setGroups] = useState<readonly MyOrganization[]>([]);
  const [open, setOpen] = useState<MyOrganization | null>(null);
  const [phase, setPhase] = useState<OrganizationShellPhase>('LOADING');
  const [attempt, setAttempt] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [linkMissing, setLinkMissing] = useState(false);

  useEffect(() => {
    const abort = new AbortController(), owned = () => !abort.signal.aborted;
    setPhase('LOADING');
    myOrganizationsApi.read(AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]), owned).then(result => {
      if (!owned()) return;
      // A group with no open location has nothing to manage here yet.
      const usable = result.organizations.filter(g => g.locations.length > 0);
      setGroups(usable);
      const linked = linkedOrganization(window.location.search);
      const chosen = pickOrganization(usable, linked, readRememberedOrganization(tabStorage(), sessionSubject));
      // Review P3: a link to a group this person does not run says so instead of quietly opening another group.
      setLinkMissing(!!linked && !usable.some(g => g.organizationId.toLowerCase() === linked));
      setOpen(chosen);
      setPhase(usable.length === 0 ? 'NONE' : chosen ? 'READY' : 'CHOOSE');
    }, error => { if (owned()) setPhase(error instanceof OrganizationCrmError && error.kind === 'SESSION' ? 'SESSION' : 'UNAVAILABLE'); });
    return () => abort.abort();
  }, [attempt, sessionSubject]);

  useEffect(() => {
    if (!open) return;
    try { tabStorage()?.setItem(ORGANIZATION_SHELL_STORAGE_KEY, JSON.stringify({ organizationId: open.organizationId, who: subjectMark(sessionSubject) })); } catch { /* storage unavailable */ }
  }, [open?.organizationId, sessionSubject]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = useCallback((group: MyOrganization) => { setOpen(group); setPhase('READY'); }, []);
  const anchor = open?.locations[0] ?? null;
  const selection = open && anchor ? { organizationId: open.organizationId, schoolId: anchor.schoolId } : null;
  const choices = useMemo(() => open ? organizationChoicesOf(open) : [], [open]);
  const layer = useMemo<OrganizationLayer | null>(() => open ? { organizationId: open.organizationId, organizationName: open.name,
    locations: open.locations.map(l => ({ schoolId: l.schoolId, name: l.name })) } : null, [open]);
  const shared = useMemo<SchoolShellState>(() => ({ phase: selection ? 'READY' : 'LOADING', selection, schoolName: open?.name ?? null, mode: 'modern',
    artStyle: defaultArtStyle('modern'), onArtStyle: () => {}, onMode: async () => false }), [open?.organizationId, anchor?.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps

  const notReady = phase !== 'READY' || !selection ? <OrganizationShellNotice language={language} phase={phase === 'READY' ? 'LOADING' : phase} groups={groups}
    onChoose={choose} onRetry={() => setAttempt(n => n + 1)} /> : null;

  return <SchoolShellFrame path={path} language={language} phase="READY" selection={selection} schoolName={open?.name ?? null}
    choices={choices} mode="modern" viewState="LOCAL" menuOpen={menuOpen} utility={<LocaleUtility inShell />} search={<></>}
    switcher={selection ? <SchoolSwitcher language={language} current={{ kind: 'organization', schoolId: selection.schoolId }} schools={choices} /> : undefined}
    onMode={() => {}} onMenu={setMenuOpen} onSwitch={() => setPhase(groups.length > 1 ? 'CHOOSE' : phase)} onChoose={() => {}} onRestore={() => setAttempt(n => n + 1)}>
    {linkMissing ? <p className={styles.missing} role="status" data-org-link-missing="">{organizationShellText(language).linkMissing}</p> : null}
    {notReady ?? <SchoolShellProvider value={shared}><OrganizationLayerProvider value={layer}>{children}</OrganizationLayerProvider></SchoolShellProvider>}
  </SchoolShellFrame>;
}

/** What the /org frame shows until a group is open: loading, sign in, try again, no group, or the person's groups to choose. */
export function OrganizationShellNotice({ language, phase, groups, onChoose, onRetry }: { language: string; phase: Exclude<OrganizationShellPhase, 'READY'>;
  groups: readonly MyOrganization[]; onChoose: (group: MyOrganization) => void; onRetry: () => void }): React.ReactElement {
  const c = organizationShellText(language);
  return <section className={styles.state} data-org-shell={phase.toLowerCase()} aria-live="polite">
    {phase === 'LOADING' && <p>{c.loading}</p>}
    {phase === 'SESSION' && <><p>{c.session}</p><a className={styles.action} href="/auth/login">{c.signIn}</a></>}
    {phase === 'UNAVAILABLE' && <><p>{c.unavailable}</p><button type="button" className={styles.action} onClick={onRetry}>{c.retry}</button></>}
    {phase === 'NONE' && <><p>{c.none}</p><a className={styles.action} href="/staff/dashboard">{c.toSchool}</a></>}
    {phase === 'CHOOSE' && <><h1>{c.choose}</h1><ul className={styles.groups}>
      {groups.map(g => <li key={g.organizationId}><button type="button" data-org-choice={g.organizationId} onClick={() => onChoose(g)}>
        <strong>{g.name}</strong><small>{c.locations(g.locations.length)}</small></button></li>)}</ul></>}
  </section>;
}
