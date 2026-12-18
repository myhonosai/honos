import React, { useEffect, useState, type ReactNode } from 'react';
import { honInterfaceView, type HonInterfaceTheme } from '@hon/design-system';
import type { EntryPhase } from '../school-entry/controller';
import type { StaffReportingSchoolChoice } from '../staff-reporting-schools-http';
import type { OperationalSchoolScope } from '../operational-navigation';
import { schoolShellActiveItem, schoolShellActiveRoute, schoolShellFooterItems, schoolShellHref,
  schoolShellListed, schoolShellSectionItems, shellNavSet, SCHOOL_SHELL_NAV, type SchoolShellItem } from './catalog';
import { shellText, type ShellKey } from './copy';
import { ShellIcon } from './icons';
import { HonOrb } from '../hon-command/hon-orb';
import { ShellHonCorner } from './hon-corner';
import { SchoolHelpDot } from '../school-support/help-dot';
import { SCHOOL_TOUR_STEPS, SchoolTourDialog } from './tour';
import { tourCopy } from './tour-copy';
import { SignOutButton } from '../auth/sign-out-button';
import { DEMO_STALE_DAYS, demoAgeDays, demoCopy } from '../school-demo-data/copy';
import { PlanLockMark, PlanLockedPage } from './plan-features';
import styles from './shell.module.css';
import { organizationChoices } from '../school-entry/organizations';

export type ShellViewState = 'LOCAL' | 'SAVING' | 'SAVED' | 'ERROR';
export type SchoolShellFrameProps = {
  path: string; language: string; phase: EntryPhase; selection: OperationalSchoolScope | null; schoolName: string | null;
  choices: readonly StaffReportingSchoolChoice[]; mode: HonInterfaceTheme; viewState: ShellViewState; menuOpen: boolean;
  onMode: (mode: HonInterfaceTheme) => void; onMenu: (open: boolean) => void; onSwitch: () => void; onChoose: (schoolId: string) => void; onRestore: () => void;
  /** Owner 2026-12-09: the chooser also offers each group's Organization CRM first, opened through one of its locations. */
  onOrganization?: (schoolId: string) => void;
  utility?: ReactNode; children?: ReactNode;
  /** The top-bar phone (0556), mounted by the container for the verified school only. */
  phone?: ReactNode;
  /** Guided tour step, or null when closed. */
  tourStep?: number | null; onTour?: (step: number | null) => void;
  /** Screensaver over the whole app (away or idle). The page behind it stays mounted and inert. */
  asleep?: boolean; onWake?: () => void;
  /** 0459: this school has demo data loaded (read for the verified school only). Presentation only. */
  demoLoaded?: boolean;
  /** 0729: when the loaded demo set was loaded; a week or more on, the banner suggests refreshing its dates. */
  demoLoadedAt?: string | null;
  /** The top-bar search (field + pop-up). Without it the bar links to the Search page. */
  search?: ReactNode;
  /** Account switcher under the logo (HQ and multi-school people). Navigation only. */
  switcher?: ReactNode;
  /** 0699: menu pages this school's plan leaves out (display only). They show a lock; opening one shows an Upgrade card. */
  lockedPages?: ReadonlySet<SchoolShellItem['key']>; planName?: string | null;
};
/** Short labels for the phone bottom bar, so every slot fits on one line. */
const MOBILE_BAR_LABEL: Partial<Record<string, ShellKey>> = { home: 'barHome', students: 'barStudents', crm: 'barCrm', classes: 'barClasses' };
// Classic was retired (owner, 2026-12-03): two views, and a saved Classic shows as Modern.
const MODES: readonly HonInterfaceTheme[] = ['big-button', 'modern'];
const VIEW_STATE: Record<ShellViewState, ShellKey> = { LOCAL: 'viewLocal', SAVING: 'viewSaving', SAVED: 'viewSaved', ERROR: 'viewError' };

/** Pure presentation. Never reads, commands or derives authority; the selection only becomes the closed URL prefill. */
export function SchoolShellFrame(props: SchoolShellFrameProps): React.ReactElement {
  const { path, language, phase, menuOpen, onMenu, children } = props;
  const mode = honInterfaceView(props.mode);
  const tourStep = props.tourStep ?? null, onTour = props.onTour ?? (() => {});
  const tourArea = tourStep === null ? null : (s => s?.kind === 'area' ? s.area.key : null)(SCHOOL_TOUR_STEPS[tourStep]);
  const t = (key: ShellKey) => shellText(language, key);
  const verified = phase === 'READY' ? props.selection : null;
  const active = schoolShellActiveItem(path), activeRoute = schoolShellActiveRoute(path);
  // Organization CRM pages carry their own menu (owner 2026-12-09); every other page keeps the school menu.
  const navSet = shellNavSet(path), { sections: SECTIONS, nav: NAV, mobile: MOBILE, everyday: EVERYDAY } = navSet;
  const orgName = navSet.organization && verified ? props.choices.find(c => c.schoolId === verified.schoolId && c.organizationId === verified.organizationId)?.organizationName ?? null : null;
  const lockedPages = verified && !navSet.organization ? props.lockedPages ?? new Set<SchoolShellItem['key']>() : new Set<SchoolShellItem['key']>();
  const locked = (item: SchoolShellItem) => lockedPages.has(item.key);
  const ended = phase === 'SESSION' || phase === 'IDENTITY';
  // Two levels only (owner, 2026-11-16): the menu lists pages; the tab row shows the current page's tabs.
  const tabRoutes = active ? schoolShellListed(active) : [];
  // Phone "where am I": when the current area is not one of the four bottom shortcuts, the last slot names it.
  const offBar = active && !MOBILE.includes(active.key) ? active : null;
  // Modern: a top navigation bar with a Menu panel. Big Button: large cards. Presentation only; every link is the same
  // closed catalog. (Classic's left sidebar was retired with Classic, owner 2026-12-03.)
  // HON waits in the corner on every page except where it is already the main content; it opens as a pop-up over the page.
  const honHere = path === '/staff/dashboard' || path === '/staff/hon' || path.startsWith('/staff/hon/');

  // The Menu panel is modal: everything behind it is inert, so keyboard focus stays inside it.
  const asleep = props.asleep ?? false, onWake = props.onWake ?? (() => {});
  const modal = menuOpen || tourStep !== null || asleep;

  // Owner 2026-12-03 (light tidy): once the school is verified it sits in the top bar above the page title instead of
  // its own bar. The bar stays while the school loads, needs choosing, is refused or the session ended: it carries those actions.
  const schoolLine = <section className={styles.schoolLine} aria-label={t('schoolRegion')} data-phase={phase}>
    <strong data-shell-private="">{navSet.organization ? orgName ?? t('orgCrm') : props.schoolName ?? t('READY')}</strong>
    {/* One switcher, not two: hidden by CSS while the account switcher is on screen (Modern view). */}
    <button type="button" className={styles.schoolSwap} data-school-switch="" onClick={props.onSwitch} aria-label={t('switchSchool')} title={t('switchSchool')}><ShellIcon name="swap" /></button>
  </section>;
  const school = <section className={styles.school} aria-label={t('schoolRegion')} data-phase={phase}>
    <span className={styles.schoolMark} aria-hidden="true"><ShellIcon name="school" /></span>
    <div className={styles.schoolText}>
      {phase === 'READY' ? <strong key="school-name" data-shell-private="">{props.schoolName ?? t('READY')}</strong> : <strong key="school-phase">{t(phase)}</strong>}
      <small>{t('schoolLabel')}</small>
    </div>
    {ended ? <a className={styles.schoolAction} href="/auth/login">{t('signIn')}</a>
      : phase === 'CONCEALED' ? <button type="button" className={styles.schoolAction} onClick={props.onRestore}>{t('showSchool')}</button>
        : phase === 'DENIED' || phase === 'UNAVAILABLE' ? <button type="button" className={styles.schoolAction} onClick={props.onSwitch}>{t('recheck')}</button>
          : phase === 'READY' ? <button type="button" className={styles.schoolAction} onClick={props.onSwitch} aria-label={t('switchSchool')}><ShellIcon name="swap" /><span>{t('switchSchool')}</span></button>
            : null}
    {phase === 'CHOICE' && props.choices.length > 0 && <ul className={styles.choices} aria-label={t('chooseSchool')} data-shell-private="">
      {props.onOrganization ? organizationChoices(props.choices).map(o => <li key={`org:${o.organizationId}`}><button type="button" data-choice="organization"
        onClick={() => props.onOrganization?.(o.schoolId)}><strong>{t('orgCrm')}</strong><small>{o.organizationName}</small></button></li>) : null}
      {props.choices.map(choice => <li key={choice.schoolId}><button type="button" onClick={() => props.onChoose(choice.schoolId)}>
        <strong>{choice.schoolName}</strong><small>{choice.organizationName}</small></button></li>)}
    </ul>}
  </section>;

  const navLink = (item: SchoolShellItem) => <a key={item.key} data-nav={item.key} data-everyday={EVERYDAY.includes(item.key) ? 'true' : 'false'}
    href={schoolShellHref(item.routes[0]!, verified)} aria-current={active?.key === item.key ? 'page' : undefined}
    data-tour-current={tourArea !== null && tourArea === (item.section ?? 'settings') ? 'true' : undefined} data-plan-locked={locked(item) ? 'true' : undefined} onClick={() => onMenu(false)}><ShellIcon name={item.key} /><span>{t(item.titleKey)}</span>
    {locked(item) && <PlanLockMark language={language} />}</a>;
  const menuCard = (item: SchoolShellItem) => <li key={item.key} data-menu={item.key} data-plan-locked={locked(item) ? 'true' : undefined} aria-current={active?.key === item.key ? 'true' : undefined}>
    <a href={schoolShellHref(item.routes[0]!, verified)} onClick={() => onMenu(false)}><span className={styles.menuIcon} aria-hidden="true"><ShellIcon name={item.key} size={24} /></span><strong>{t(item.titleKey)}</strong>
      {locked(item) && <PlanLockMark language={language} />}</a>
  </li>;

  const rail = <>
    <a className={styles.brand} href={schoolShellHref(NAV[0]!.routes[0]!, verified)}>
      <img className={styles.brandMark} src="/brand/hon-os-mark-dark.svg" alt="" width={36} height={36} /><span><strong>{t('brand')}</strong><small>{t('brandTagline')}</small></span>
    </a>
    {props.switcher}
    <nav className={styles.nav} aria-label={t('primaryNav')}>
      {SECTIONS.map(section => <div key={section.key} className={styles.navSection} role="group" aria-labelledby={`hon-nav-${section.key}`} data-nav-section={section.key}>
        <p className={styles.navHeading} id={`hon-nav-${section.key}`}>{t(section.titleKey)}</p>
        {schoolShellSectionItems(section.key, NAV).map(navLink)}
      </div>)}
      <div className={styles.navSection} data-nav-section="footer">{schoolShellFooterItems(NAV).map(navLink)}
        {navSet.organization ? <a data-nav="open-location" data-everyday="false" href={schoolShellHref(SCHOOL_SHELL_NAV[0]!.routes[0]!, verified)} onClick={() => onMenu(false)}>
          <ShellIcon name="school" /><span>{t('openLocation')}</span></a> : null}</div>
    </nav>
    {/* Top bar only: the areas that do not fit stay one click away in the Menu instead of silently disappearing. */}
    {mode === 'modern' && <button type="button" className={styles.navMore} data-nav-more="" aria-expanded={menuOpen} onClick={() => onMenu(true)}>
      <ShellIcon name="more" /><span>{t('more')}</span></button>}
    <footer className={styles.railFoot}>
      <a href="/staff/settings/language-region">{t('account')}</a>
      <a href="/hq">{t('hq')}</a>
      <SignOutButton label={t('signOut')} className={styles.signOut} />
    </footer>
  </>;

  return <div className={styles.shell} data-hon-ui="school" data-hon-mode={mode} data-hon-layout={mode === 'modern' ? 'topnav' : 'cards'}>
    <a className={styles.skip} href="#hon-main" inert={modal}>{t('skip')}</a>
    <aside className={styles.rail} data-drawer={menuOpen ? 'open' : 'closed'} inert={modal}>
      <button type="button" className={styles.closeMenu} aria-label={t('closeMenu')} onClick={() => onMenu(false)}><ShellIcon name="close" /></button>
      {rail}
    </aside>
    {/* A click anywhere outside the Menu box closes it (owner, 2026-11-21); on wide screens too, not only for the phone drawer. */}
    {menuOpen && <div className={styles.scrim} aria-hidden="true" data-menu-scrim={tourStep === null ? 'panel' : 'drawer'} onClick={() => onMenu(false)} />}
    {asleep && <SchoolScreensaver language={language} schoolName={phase === 'READY' ? props.schoolName ?? t('READY') : t('brand')} onWake={onWake} />}
    {tourStep !== null && <div inert={asleep} style={{ display: 'contents' }}><div className={styles.tourScrim} aria-hidden="true" onClick={() => onTour(null)} />
      <SchoolTourDialog language={language} step={tourStep} verified={verified} onStep={onTour} onClose={() => onTour(null)} /></div>}
    {menuOpen && tourStep === null && <div className={styles.menuPanel} role="dialog" aria-modal="true" aria-label={t('menuTitle')} inert={asleep}>
      <header><strong>{t('menuTitle')}</strong><small>{t(navSet.organization ? 'menuLeadOrg' : 'menuLead')}</small>
        <button type="button" className={styles.closeMenu} aria-label={t('closeMenu')} onClick={() => onMenu(false)} autoFocus><ShellIcon name="close" /></button></header>
      {SECTIONS.map(section => <section key={section.key} className={styles.menuSection} aria-labelledby={`hon-menu-${section.key}`} data-menu-section={section.key}>
        <h2 id={`hon-menu-${section.key}`}>{t(section.titleKey)}</h2>
        <ul className={styles.menuGrid}>{schoolShellSectionItems(section.key, NAV).map(menuCard)}</ul>
      </section>)}
      <ul className={styles.menuGrid} data-menu-section="footer">{schoolShellFooterItems(NAV).map(menuCard)}
        {navSet.organization ? <li data-menu="open-location"><a href={schoolShellHref(SCHOOL_SHELL_NAV[0]!.routes[0]!, verified)} onClick={() => onMenu(false)}>
          <span className={styles.menuIcon} aria-hidden="true"><ShellIcon name="school" size={24} /></span><strong>{t('openLocation')}</strong></a></li> : null}</ul>
      <footer className={styles.menuFoot}>
        <button type="button" className={styles.tourStart} data-tour-start="" onClick={() => { onMenu(false); onTour(0); }}>{tourCopy(language).start}</button>
        <SignOutButton label={t('signOut')} className={styles.signOut} /></footer>
    </div>}
    <div className={styles.workspace} inert={modal}>
      <header className={styles.topbar}>
        <button type="button" className={styles.menuButton} aria-label={t('openMenu')} aria-expanded={menuOpen} onClick={() => onMenu(true)}><ShellIcon name="menu" /></button>
        <div className={styles.titleBlock}>
          {phase === 'READY' ? <div className={styles.eyebrowRow}>{schoolLine}<p className={styles.eyebrow}>{active ? t(active.titleKey) : t('brand')}</p></div>
            : <p className={styles.eyebrow}>{active ? t(active.titleKey) : t('brand')}</p>}
          <p className={styles.pageTitle}>{activeRoute ? t(activeRoute.titleKey) : t('brand')}</p>
        </div>
        <div className={styles.views} role="group" aria-label={t('view')} title={t('viewHelp')}>
          {MODES.map(value => <button type="button" key={value} aria-pressed={mode === value} aria-label={`${t('view')}: ${t(value)}`} onClick={() => props.onMode(value)}>{t(value)}</button>)}
          {/* Read out, not printed (it overlapped the next row); a failed save stays visible. */}
          <small role="status" data-view-state={props.viewState}>{t(VIEW_STATE[props.viewState])}</small>
        </div>
        {props.utility && <div className={styles.locale}>{props.utility}</div>}
        {verified && props.phone}
        {props.search ?? <a className={styles.iconButton} href="/staff/search" aria-label={t('search')} title={t('search')}><ShellIcon name="search" /></a>}
        {/* Owner 2026-11-28: help is one tap from every page; the page it came from rides in the fragment only. */}
        {verified && path !== '/staff/help' ? <a className={styles.iconButton} href={path.startsWith('/staff/') ? `/staff/help#${path}` : '/staff/help'} aria-label={t('helpButton')}
          title={t('helpButtonTitle')} data-shell-help="" style={{ position: 'relative' }}><span aria-hidden="true" className={styles.helpMark}>?</span>
          <SchoolHelpDot label={t('helpAnswered')} /></a> : null}
        {/* Owner 2026-12-18: Sign out sits in the top bar on every page, not only in the Menu. Hidden once the session ended ("Sign in again" shows). */}
        {ended ? null : <SignOutButton label={t('signOut')} className={styles.topSignOut} marker="shell-sign-out" icon={<ShellIcon name="signOut" />} />}
      </header>
      {phase !== 'READY' && <div className={styles.schoolStrip}>{school}</div>}
      {active?.steps && <nav className={styles.steps} aria-label={t('stepsNav')} data-shell-steps=""><ol>
        {tabRoutes.map((route, index) => <li key={route.href}><a href={schoolShellHref(route, verified)} aria-current={activeRoute?.href === route.href ? 'step' : undefined}><span data-step-number="">{index + 1}</span>{t(route.titleKey)}</a></li>)}
      </ol></nav>}
      {active && !active.steps && tabRoutes.length > 1 && <nav className={styles.tabs} aria-label={t('sectionNav')} data-wrap={active.key === 'settings' ? 'true' : undefined} data-shell-tabs="">
        {tabRoutes.map(route => <a key={route.href} href={schoolShellHref(route, verified)} aria-current={activeRoute?.href === route.href ? 'page' : undefined}>{t(route.titleKey)}</a>)}
      </nav>}
      {verified && props.demoLoaded ? <DemoBanner language={language} path={path} loadedAt={props.demoLoadedAt ?? null} /> : null}
      <div id="hon-main" tabIndex={-1} className={styles.main}>{active && locked(active)
        ? <PlanLockedPage language={language} page={t(active.titleKey)} planName={props.planName ?? null} /> : children}</div>
    </div>
    {!honHere && <ShellHonCorner inert={modal} asleep={asleep} path={path} label={t('askHon')} title={t('honLauncher')} />}
    <nav className={styles.mobileNav} aria-label={t('mobileNav')} inert={modal}>
      {/* One short single-line label per slot (owner 2026-11-22: labels must line up); the full name stays as the link's name. */}
      {MOBILE.map(key => { const item = NAV.find(candidate => candidate.key === key)!;
        const short = t((navSet.organization ? undefined : MOBILE_BAR_LABEL[key]) ?? item.titleKey), full = t(item.titleKey);
        return <a key={key} href={schoolShellHref(item.routes[0]!, verified)} aria-current={active?.key === key ? 'page' : undefined}
          aria-label={short === full ? undefined : full}><ShellIcon name={key} /><span>{short}</span></a>; })}
      {offBar ? <button type="button" aria-expanded={menuOpen} aria-current="true" aria-label={`${t('more')}: ${t('currentArea')} ${t(offBar.titleKey)}`} data-mobile-current="" onClick={() => onMenu(true)}>
        <ShellIcon name={offBar.key} /><span>{t(offBar.titleKey)}</span></button>
        : <button type="button" aria-expanded={menuOpen} onClick={() => onMenu(true)}><ShellIcon name="more" /><span>{t('more')}</span></button>}
    </nav>
  </div>;
}

/** Clock shown on the screensaver; device time, minutes only. */
function ScreensaverClock({ language }: { language: string }): React.ReactElement {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = window.setInterval(() => setNow(new Date()), 15_000); return () => window.clearInterval(timer); }, []);
  let time: string;
  try { time = now.toLocaleTimeString(language, { hour: 'numeric', minute: '2-digit' }); } catch { time = now.toLocaleTimeString(); }
  return <time className={styles.screensaverClock} dateTime={now.toISOString()} suppressHydrationWarning>{time}</time>;
}

/**
 * The screensaver (owner request 2026-11-16, replaces "School hidden while away"). Shows only the
 * HON mark, the school name the shell already shows, and the time: never page content. Any tap,
 * click or key lifts it; the same page and school are underneath.
 */
export function SchoolScreensaver({ language, schoolName, onWake }: { language: string; schoolName: string; onWake: () => void }): React.ReactElement {
  const t = (key: ShellKey) => shellText(language, key);
  // Focus goes back to where the viewer was once the screensaver lifts.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => { if (before?.isConnected) before.focus({ preventScroll: true }); };
  }, []);
  return <div className={styles.screensaver} role="dialog" aria-modal="true" aria-label={t('screensaverLabel')} data-screensaver=""
    onClick={onWake} onKeyDown={onWake}>
    <span className={styles.screensaverGlow} aria-hidden="true" />
    <HonOrb className={styles.screensaverMark} />
    <ScreensaverClock language={language} />
    <p className={styles.screensaverSchool}>{schoolName}</p>
    <button type="button" className={styles.screensaverTap} autoFocus onClick={onWake}>{t('screensaverTap')}</button>
    <small className={styles.screensaverHint}>{t('screensaverHint')}</small>
  </div>;
}

/** 0459 demo banner; from 0729 it says how old the demo is once it is a week old, and links to Refresh dates. */
function DemoBanner({ language, path, loadedAt }: { language: string; path: string; loadedAt: string | null }): React.ReactElement {
  const c = demoCopy(language), days = loadedAt ? demoAgeDays(loadedAt) : 0, stale = days >= DEMO_STALE_DAYS;
  return <p className={styles.demoBanner} role="status" data-demo-banner={stale ? 'stale' : ''}>
    <span>{stale ? c.staleBanner(days) : c.banner}</span>
    {path === '/staff/settings/demo-data' ? null : <a href="/staff/settings/demo-data">{stale ? c.staleBannerLink : c.bannerLink}</a>}</p>;
}
