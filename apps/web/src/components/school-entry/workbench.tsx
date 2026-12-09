'use client';
import React, { useEffect, useRef, useState } from 'react';
import { useLocale } from '../localization/provider';
import { HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT } from '../session-invalidation';
import { SchoolEntryController, schoolWorkflowLinks } from './controller';
import { entryText } from './copy';
import styles from './workbench.module.css';
import { organizationCrmApi } from '../organization-crm/http';

export const ORGANIZATION_CRM_PATH = '/staff/organization';
/** One Organization CRM choice per organization where this person can open two or more locations; listed first. */
export function organizationChoices(choices: readonly { schoolId: string; organizationId: string; organizationName: string }[]): { organizationId: string; organizationName: string; schoolId: string }[] {
  const seen = new Map<string, { organizationId: string; organizationName: string; schoolId: string; n: number }>();
  for (const c of choices) { const o = seen.get(c.organizationId); if (o) o.n++; else seen.set(c.organizationId, { organizationId: c.organizationId, organizationName: c.organizationName, schoolId: c.schoolId, n: 1 }); }
  return [...seen.values()].filter(o => o.n >= 2).map(({ n: _n, ...o }) => o);
}

/** Sign-in lands a group owner straight in Organization CRM (owner 2026-12-09): only when this person's choices hold exactly
 *  one organization with two or more locations; anyone with several groups, or none, still chooses here. */
export function singleOrganization(choices: readonly { schoolId: string; organizationId: string; organizationName: string }[]): { organizationId: string; organizationName: string; schoolId: string } | null {
  const orgs = organizationChoices(choices);
  return orgs.length === 1 ? orgs[0]! : null;
}
/** Once per signed-in person per browser tab, so coming back to this page (Change school) never bounces straight out again;
 *  a different sign-in in the same tab lands in Organization CRM again. */
export const ORGANIZATION_AUTO_OPEN_KEY = 'hon.entry.organization-auto-opened';
export function claimOrganizationAutoOpen(storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined, subject: string): boolean {
  if (!subject) return false;
  let h = 5381; for (let i = 0; i < subject.length; i++) h = ((h * 33) ^ subject.charCodeAt(i)) >>> 0; // not the raw sign-in id
  const mark = h.toString(36);
  try { if (!storage || storage.getItem(ORGANIZATION_AUTO_OPEN_KEY) === mark) return false; storage.setItem(ORGANIZATION_AUTO_OPEN_KEY, mark); return true; } catch { return false; }
}

export function SchoolEntry({ sessionSubject, organizationApi = organizationCrmApi }: { sessionSubject: string; organizationApi?: Pick<typeof organizationCrmApi, 'read'> }): React.ReactElement {
  const locale = useLocale(), t = (key: Parameters<typeof entryText>[1]) => entryText(locale.preferences.language, key);
  const controller = useRef<SchoolEntryController | null>(null);
  if (!controller.current) controller.current = new SchoolEntryController(sessionSubject);
  const entry = controller.current;
  const [snapshot, setSnapshot] = useState(entry.snapshot());
  const [mode, setMode] = useState<'modern' | 'classic' | 'big'>('modern');
  const privateArea = useRef<HTMLDivElement | null>(null);
  const hideImmediately = () => {
    if (privateArea.current) {
      privateArea.current.hidden = true; privateArea.current.inert = true;
      // Also retire detached/native anchors retained before React commits concealment.
      for (const link of privateArea.current.querySelectorAll('a')) link.removeAttribute('href');
    }
  };
  useEffect(() => {
    entry.activate();
    const unsubscribe = entry.subscribe(next => { if (!['READY', 'CHOICE'].includes(next.phase)) hideImmediately(); setSnapshot(next); });
    const hide = (event: Event) => { hideImmediately(); entry.conceal(event.type === HON_SESSION_INVALIDATED_EVENT ? 'SESSION' : 'CONCEALED'); };
    const visibility = () => { if (document.visibilityState !== 'visible') hide(new Event('visibilitychange')); };
    const events = ['blur', 'pagehide', HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT];
    for (const event of events) window.addEventListener(event, hide);
    document.addEventListener('visibilitychange', visibility);
    if (document.visibilityState === 'visible') void entry.load(); else entry.conceal();
    return () => {
      hideImmediately(); unsubscribe(); entry.dispose();
      for (const event of events) window.removeEventListener(event, hide);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [entry]);
  // Organization CRM: opened through one of the organization's locations (the page and API prove live group ownership).
  const openOrganization = async (schoolId: string, revision: number) => {
    await entry.choose(schoolId, revision);
    const now = entry.snapshot();
    if (now.selection?.schoolId === schoolId && entry.canNavigate(now.revision, now.selection)) globalThis.location?.assign(ORGANIZATION_CRM_PATH);
  };
  // A live group owner goes straight to Organization CRM: the group read proves it first (a staff member who merely works at
  // two locations is refused there and simply chooses below). Nothing is selected until the read succeeds.
  const [opening, setOpening] = useState(false);
  const autoTried = useRef(false);
  useEffect(() => {
    if (snapshot.phase !== 'CHOICE' || autoTried.current) return;
    const org = singleOrganization(snapshot.choices);
    if (!org) return;
    autoTried.current = true;
    let storage: Storage | null = null; try { storage = globalThis.sessionStorage ?? null; } catch { storage = null; }
    if (!claimOrganizationAutoOpen(storage, sessionSubject)) return;
    const revision = snapshot.revision, abort = new AbortController();
    const owned = () => !abort.signal.aborted && entry.snapshot().revision === revision && entry.snapshot().phase === 'CHOICE';
    setOpening(true);
    organizationApi.read({ organizationId: org.organizationId, schoolId: org.schoolId }, AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]), owned)
      .then(() => { if (owned()) return openOrganization(org.schoolId, revision); }, () => undefined)
      .finally(() => setOpening(false));
    return () => abort.abort();
  }, [snapshot.phase, snapshot.revision]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = snapshot.revision === entry.snapshot().revision;
  const privateVisible = current && (snapshot.phase === 'READY' || snapshot.phase === 'CHOICE');
  const links = snapshot.selection ? schoolWorkflowLinks(snapshot.selection) : [];
  const locked = snapshot.phase === 'LOADING' || snapshot.phase === 'SESSION' || snapshot.phase === 'IDENTITY';
  return <main className={`${styles.page} ${styles[mode]}`} data-testid="school-entry" data-interface-theme={mode}>
    <header><p>HON OS</p><h1>{t('title')}</h1><p>{t('intro')}</p></header>
    <fieldset className={styles.modes}><legend>{t('mode')}</legend>{(['modern', 'big'] as const).map(value => <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)}>{t(value)}</button>)}</fieldset>
    <p className={styles.help}>{t('modeHelp')}</p>
    <p className={styles.status} role="status" aria-live="polite" aria-atomic="true" data-testid="entry-status">{opening ? t('orgOpening') : t(snapshot.phase)}</p>
    <div className={styles.actions}>
      <button type="button" data-testid="verify-entry" disabled={locked} onClick={() => void entry.load()}>{t(snapshot.phase === 'CONCEALED' ? 'restore' : snapshot.phase === 'READY' ? 'change' : 'verify')}</button>
      <a href="/auth/login">{t('signIn')}</a>
    </div>
    <div key={snapshot.revision} ref={privateArea} hidden={!privateVisible} inert={!privateVisible} data-testid="entry-private">
      {privateVisible && snapshot.phase === 'CHOICE' && <section aria-labelledby="entry-school-choice"><h2 id="entry-school-choice">{t('school')}</h2>
        {organizationChoices(snapshot.choices).length > 0 && <ul className={styles.choices} data-testid="organization-choices">{organizationChoices(snapshot.choices).map(org => <li key={org.organizationId}>
          <button type="button" data-testid={`organization-choice-${org.organizationId}`} onClick={() => void openOrganization(org.schoolId, snapshot.revision)}>
            <strong>{org.organizationName} — {t('orgCrm')}</strong><span>{t('orgCrmHelp').replace('{org}', org.organizationName)}</span></button></li>)}</ul>}
        <ul className={styles.choices}>{snapshot.choices.map(choice => <li key={choice.schoolId}><button type="button" data-testid={`school-choice-${choice.schoolId}`} onClick={() => void entry.choose(choice.schoolId, snapshot.revision)}>{choice.schoolName} — {choice.organizationName}<span>{t('choose')}</span></button></li>)}</ul>
      </section>}
      {privateVisible && snapshot.selection && <>
        <h2>{t('selected')}</h2>
        <details><summary>{t('scope')}</summary><p><code>{snapshot.selection.organizationId}</code><br/><code>{snapshot.selection.schoolId}</code></p></details>
        <nav aria-label={t('operations')} className={styles.workflows}>{links.map(link => <a key={link.key} href={link.href} data-testid={`entry-${link.key}`} onClick={event => { if (!snapshot.selection || !entry.canNavigate(snapshot.revision, snapshot.selection)) event.preventDefault(); }}><strong>{t(link.key)}</strong><span>{t(`${link.key}Help`)}</span></a>)}</nav>
        <p className={styles.help}>{t('boundary')}</p>
      </>}
    </div>
    <aside className={styles.unavailable}><h2>{t('unavailable')}</h2><p>{t('unavailableHelp')}</p></aside>
    <nav aria-label={t('nav')}><a href="/hq">{t('hq')}</a> <a href="/staff/account-status">{t('account')}</a></nav>
  </main>;
}
