import React, { type ReactNode } from 'react';
import type { HonInterfaceTheme } from '@hon/design-system';
import type { OperationalSchoolScope } from '../operational-navigation';
import { SCHOOL_SHELL_SECTIONS, schoolShellHref, schoolShellListed, schoolShellSectionItems } from '../school-shell/catalog';
import { shellText } from '../school-shell/copy';
import { HON_ART_STYLES, defaultArtStyle, type HonArtStyle } from '../hon-command/roster';
import { ShellIcon } from '../school-shell/icons';
import { HonOrb } from '../hon-command/hon-orb';
import { homeText, type HomeKey } from './copy';
import { homeAiTeam, honLine, homeKpis, leadOutcomes, membershipMix, myTasks, recentLeads, todaySessions, sessionSnapshotSaturated, type AgentCard, type Bar, type HomeSources, type Kpi, type Panel } from './model';
import styles from './home.module.css';

export type SchoolHomeViewProps = Readonly<{
  language: string; mode: HonInterfaceTheme; schoolName: string | null; selection: OperationalSchoolScope | null;
  sources: HomeSources; now: Date; timeZone?: string; waiting?: boolean; concealed?: boolean;
  /** The viewer's AI team art style; defaults to the mode's original pairing. */
  artStyle?: HonArtStyle; onArtStyle?: (style: HonArtStyle) => void;
  /** The live Team chat (owner ask 2026-11-17), shown right under the AI team; absent in pure renders. */
  teamChat?: ReactNode;
  /** Ask HON in place from the orb card (owner 2026-11-27); absent in pure renders, which keep the plain link. */
  honAsk?: ReactNode;
  /** Monthly goals card (owner 2026-12-08, 0767), right under the KPI tiles; absent in pure renders. */
  goals?: ReactNode;
  /** Money at a glance (gap list item 12, owner 2026-12-15): small cards right under the AI team; absent in pure renders. */
  money?: ReactNode;
  /** Find money and Power hour (0810, owner 2026-12-19): right under Money at a glance; absent in pure renders. */
  findMoney?: ReactNode;
  /** Reads every panel again; absent in pure renders. */
  onRetry?: (() => void) | undefined;
}>;

const LOCALES: Record<string, string> = { en: 'en-US', ko: 'ko-KR', es: 'es-US' };
const scoped = (href: string, selection: OperationalSchoolScope | null) => schoolShellHref({ href, titleKey: 'routeOverview', scoped: true }, selection);

function greetingKey(now: Date, timeZone?: string): HomeKey {
  const hour = timeZone ? Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone }).format(now)) : now.getHours();
  return hour < 12 ? 'greetingMorning' : hour < 18 ? 'greetingAfternoon' : 'greetingEvening';
}

/**
 * The school Home. Pure presentation of already verified reads: each panel shows its own
 * loading, denied or unverified state, and nothing is estimated or filled with samples.
 */
export function SchoolHomeView({ language, mode, schoolName, selection, sources, now, waiting = false, concealed = false, artStyle, onArtStyle, teamChat, honAsk, goals, money, findMoney, onRetry, timeZone: givenZone }: SchoolHomeViewProps): React.ReactElement {
  const timeZone = givenZone ?? (sources.zone?.state === 'READY' ? sources.zone.value : undefined);
  const t = (key: HomeKey, values?: Record<string, string | number>) => homeText(language, key, values);
  const locale = LOCALES[language] ?? 'en-US';
  const number = (value: number) => new Intl.NumberFormat(locale).format(value);
  const time = (value: string) => new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) }).format(new Date(value));
  const day = (value: string) => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', ...(timeZone ? { timeZone } : {}) }).format(new Date(value));

  if (!selection) return <main className={styles.home} data-hon-native data-home="no-school"><p className={styles.empty} role="status">{t(concealed ? 'concealed' : waiting ? 'loading' : 'noSchool')}</p></main>;

  const style = artStyle ?? defaultArtStyle(mode);
  const team = homeAiTeam(sources.readiness, style);
  const hon = honLine(sources.hon);
  const kpis = homeKpis(sources);
  const half = Math.ceil(team.length / 2);
  const states = new Set(team.map(agent => agent.status));
  const shared = team.length > 1 && states.size === 1 && !states.has('READY') ? team[0]!.status : null;
  const today = new Intl.DateTimeFormat(locale, { weekday: 'long', month: 'short', day: 'numeric', ...(timeZone ? { timeZone } : {}) }).format(now);
  const quick: readonly [string, HomeKey][] = [[scoped('/staff/crm/leads', selection), 'quickLeads'], ['/staff/schedule/sessions', 'quickClasses'],
    ['/staff/action-center/approvals', 'quickApprovals'], ['/staff/work', 'quickTasks'], [scoped('/staff/operations', selection), 'quickReport']];

  return <main className={styles.home} data-hon-native data-home="ready" data-mode={mode} data-art={style}>
    <header className={styles.top}>
      <h1 id="home-greeting" className={styles.greeting}>{t(greetingKey(now, timeZone))}, <span>{schoolName ?? t('yourSchool')}</span></h1>
      <p className={styles.today}><time dateTime={now.toISOString()}>{today}</time></p>
      <p className={styles.topActions}><a className={styles.primary} href="/staff/attendance"><ShellIcon name="attendance" /><span>{t('checkIn')}</span></a><a className={styles.secondary} href={honAsk ? '#home-hon' : '/staff/hon'}><ShellIcon name="hon" /><span>{t('askHon')}</span></a></p>
    </header>

    <div className={styles.grid} data-home-row="today">
      <Card title={t('scheduleTitle')} panel={sources.sessions} t={t} onRetry={onRetry} footer={<><a href="/staff/attendance">{t('checkIn')} →</a> <a href="/staff/schedule/sessions">{t('scheduleOpen')} →</a></>}>
        {sessions => { const today = todaySessions(sessions, now, timeZone), partial = sessionSnapshotSaturated(sessions);
          return <>{today.length ? <ol className={styles.list}>{today.map(session => <li key={session.sessionId}>
            <time dateTime={session.startsAt}>{time(session.startsAt)}</time>
            <span><strong>{session.name}</strong><small>{[session.roomName, t('capacity', { count: number(session.capacity) })].filter(Boolean).join(' · ')}</small></span>
          </li>)}</ol> : !partial ? <p className={styles.empty}>{t('scheduleEmpty')}</p> : null}
          {partial && <p className={styles.empty} data-schedule="partial">{t('schedulePartial')}</p>}</>; }}
      </Card>
      <Card title={t('tasksTitle')} panel={sources.work} t={t} onRetry={onRetry} footer={<a href="/staff/work">{t('tasksOpen')} →</a>}>
        {items => { const tasks = myTasks(items); return tasks.length ? <ol className={styles.list}>{tasks.map(task => <li key={task.workItemId} data-priority={task.priority}>
          <span className={styles.priority}>{t(`priority${task.priority}` as HomeKey)}</span>
          <span><strong>{task.title}</strong><small>{task.dueAt ? `${t('due')} ${day(task.dueAt)}` : t('noDue')}</small></span>
        </li>)}</ol> : <p className={styles.empty}>{t('tasksEmpty')}</p>; }}
      </Card>
      <Card title={t('recentTitle')} panel={sources.leads} t={t} onRetry={onRetry} footer={<a href={scoped('/staff/crm/leads', selection)}>{t('recentOpen')} →</a>}>
        {leads => { const recent = recentLeads(leads); return recent.length ? <ol className={styles.list}>{recent.map(lead => <li key={lead.id}>
          <time dateTime={lead.createdAt}>{day(lead.createdAt)}</time>
          <span><strong>{lead.givenName} {lead.familyName}</strong>{lead.nextFollowUpAt && <small>{t('followUp')} {day(lead.nextFollowUpAt)}</small>}</span>
        </li>)}</ol> : <p className={styles.empty}>{t('recentEmpty')}</p>; }}
      </Card>
    </div>

    <nav className={styles.help} aria-labelledby="home-help">
      <a className={styles.helpAsk} href="/staff/hon"><span className={styles.helpMic} aria-hidden="true"><ShellIcon name="hon" /></span><strong id="home-help">{t('helpTitle')}</strong></a>
      <ul aria-label={t('quickTitle')}>{quick.map(([href, key]) => <li key={key}><a href={href}>{t(key)}</a></li>)}</ul>
    </nav>

    {mode === 'big-button' && <section className={styles.areas} aria-labelledby="home-areas">
      <header className={styles.sectionHead}><h2 id="home-areas">{t('areasTitle')}</h2><p>{t('areasLead')}</p></header>
      {/* Owner menu (2026-11-16): the same headings as the menu, each with its page cards. */}
      {SCHOOL_SHELL_SECTIONS.map(section => { const items = schoolShellSectionItems(section.key).filter(item => item.key !== 'home');
        return items.length > 0 && <section key={section.key} className={styles.areaGroup} data-area-section={section.key} aria-labelledby={`home-area-${section.key}`}>
          <h3 id={`home-area-${section.key}`}>{shellText(language, section.titleKey)}</h3>
          <ul>{items.map(item => <li key={item.key} data-area={item.key}>
            <a href={schoolShellHref(item.routes[0]!, selection)}><span className={styles.areaIcon} aria-hidden="true"><ShellIcon name={item.key} size={30} /></span>
              <strong>{shellText(language, item.titleKey)}</strong><small>{schoolShellListed(item).slice(0, 2).map(route => shellText(language, route.titleKey)).join(' · ')}</small></a>
          </li>)}</ul>
        </section>; })}
    </section>}

    <section aria-labelledby="home-kpis">
      <h2 id="home-kpis" className={styles.visuallyHidden}>{t('kpiTitle')}</h2>
      <ul className={styles.kpis}>{kpis.filter(kpi => kpi.state !== 'NOT_CONNECTED').map(kpi => <KpiTile key={kpi.key} kpi={kpi} t={t} number={number} />)}</ul>
    </section>

    {goals}

    {money}

    {findMoney}

    <div className={styles.grid} data-home-row="trends">
      <Card title={t('leadsTitle')} lead={t('leadsLead')} panel={sources.operations} t={t} onRetry={onRetry} footer={<a href={scoped('/staff/crm/leads', selection)}>{t('recentOpen')} →</a>}>
        {snapshot => <Bars bars={leadOutcomes(snapshot)} t={t} number={number} />}
      </Card>
      <Card title={t('membersTitle')} lead={t('membersLead')} panel={sources.operations} t={t} onRetry={onRetry} footer={<a href="/staff/memberships">{t('kpiActiveMemberships')} →</a>}>
        {snapshot => <Bars bars={membershipMix(snapshot)} t={t} number={number} />}
      </Card>
    </div>

    <section className={styles.hero} aria-labelledby="home-team">
      <h2 id="home-team" className={styles.sectionTitle}>{t('teamTitle')}</h2>
      {/* When every teammate shares one state that is not ready, say it once under the stage instead of eight times. */}
      <div className={styles.stage}>
        <ul className={styles.agents} aria-label={t('teamTitle')}>{team.slice(0, half).map(agent => <Agent key={agent.id} agent={agent} t={t} quiet={shared !== null} />)}</ul>
        <article className={styles.honCore} aria-labelledby="home-hon">
          <HonOrb className={styles.orb} />
          <h2 id="home-hon">{t('honTitle')}</h2>
          <p className={styles.honRole}>{t('honCore')}</p>
          {hon && <p className={styles.honStatus} data-status={hon.status}>{t(hon.key)}</p>}
          {honAsk ?? <a className={styles.primary} href="/staff/hon"><ShellIcon name="hon" /><span>{t('askHon')}</span></a>}
          {teamChat ? <a className={styles.teamChatLink} href="#team-chat">{t('teamChat')}</a> : null}
        </article>
        <ul className={styles.agents} aria-label={t('teamTitle')}>{team.slice(half).map(agent => <Agent key={agent.id} agent={agent} t={t} quiet={shared !== null} />)}</ul>
      </div>
      <footer className={styles.teamFoot}>
        {shared ? <p className={styles.teamStatus} data-status={shared}><i aria-hidden="true" />{t(`status${shared}` as HomeKey)}</p> : <p>{t('teamLead')}</p>}
        <div className={styles.artStyle} role="group" aria-label={t('artStyle')}>
          <span aria-hidden="true">{t('artStyle')}</span>
          {HON_ART_STYLES.map(value => <button type="button" key={value} aria-pressed={style === value} disabled={!onArtStyle} onClick={() => onArtStyle?.(value)}>{t(`art${value}` as HomeKey)}</button>)}
        </div>
      </footer>
    </section>

    {teamChat}

    <p className={styles.more}><a href={scoped('/staff/operations', selection)}>{t('operationsReport')} →</a></p>
  </main>;
}

function Agent({ agent, t, quiet = false }: { agent: AgentCard; t: (key: HomeKey) => string; quiet?: boolean }): React.ReactElement {
  // One rule with the AI team page: link only an agent that is ready to use now.
  const live = agent.href !== null && agent.status === 'READY';
  return <li className={styles.agent} data-agent={agent.id} data-status={agent.status} style={{ '--agent': agent.color } as React.CSSProperties}>
    <span className={styles.portrait}><img src={agent.portrait} alt="" width={280} height={350} loading="lazy" /></span>
    <span className={styles.agentText}>
      <strong>{agent.name}</strong>
      <span className={styles.agentTitle} title={t(agent.title)}>{t(agent.purpose)}</span>
      {quiet ? null : <span className={styles.agentStatus}><i aria-hidden="true" />{t(`status${agent.status}` as HomeKey)}</span>}
    </span>
    {live && <a className={styles.agentLink} href={agent.href!} aria-label={`${t('openWorkspace')}: ${agent.name}`}>{t('openWorkspace')}</a>}
  </li>;
}

function KpiTile({ kpi, t, number }: { kpi: Kpi; t: (key: HomeKey, values?: Record<string, string | number>) => string; number: (value: number) => string }): React.ReactElement {
  return <li className={styles.kpi} data-kpi={kpi.key} data-state={kpi.state} data-tone={kpi.tone}>
    <span className={styles.kpiLabel}>{t(kpi.label)}</span>
    <strong className={styles.kpiValue}>{kpi.state === 'VALUE' ? number(kpi.value) : kpi.state === 'NOT_CONNECTED' ? t('notConnected') : kpi.state === 'LOADING' ? '…' : '—'}</strong>
    <small>{kpi.state === 'VALUE' ? t(kpi.detail, { days: kpi.days ?? '' }) : kpi.state === 'NOT_CONNECTED' ? t(kpi.detail) : t(kpi.detail)}</small>
  </li>;
}

function Bars({ bars, t, number }: { bars: Bar[]; t: (key: HomeKey) => string; number: (value: number) => string }): React.ReactElement {
  const max = Math.max(1, ...bars.map(bar => bar.value));
  return <dl className={styles.bars}>{bars.map(bar => <div key={bar.key} data-bar={bar.key}>
    <dt>{t(bar.label)}</dt><dd><span className={styles.track}><span style={{ width: `${Math.round(bar.value / max * 100)}%` }} /></span><b>{number(bar.value)}</b></dd>
  </div>)}</dl>;
}

function Card<T>({ title, lead, panel, t, footer, children, onRetry }: { title: string; lead?: string; panel: Panel<T>; t: (key: HomeKey) => string; footer?: ReactNode; children: (value: T) => ReactNode; onRetry?: (() => void) | undefined }): React.ReactElement {
  return <article className={styles.card} data-panel={panel.state}>
    <header><h3>{title}</h3>{lead && <p>{lead}</p>}</header>
    {/* Placeholder rows while reading, a short error with Try again when a read failed (UX review 2026-12-26). */}
    {panel.state === 'READY' ? children(panel.value)
      : panel.state === 'LOADING' ? <div className={styles.skeleton} role="status" aria-busy="true"><span className={styles.visuallyHidden}>{t('loading')}</span><i /><i /><i /></div>
      : <p className={styles.empty} role={panel.state === 'UNAVAILABLE' ? 'alert' : undefined}>{t(panel.state === 'DENIED' ? 'panelDenied' : 'panelUnavailable')}
        {panel.state === 'UNAVAILABLE' && onRetry ? <> <button type="button" className={styles.retry} onClick={onRetry}>{t('tryAgain')}</button></> : null}</p>}
    {footer && <footer>{footer}</footer>}
  </article>;
}
