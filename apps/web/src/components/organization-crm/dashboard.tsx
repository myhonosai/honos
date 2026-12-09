'use client';

import React from 'react';
import type { OrganizationCrm, OrganizationCrmKind, OrganizationSopProgress, SchoolReportLocations, SchoolReportPeriod } from '@hon/contracts';
import { money, monthLabel } from '../school-reports/view';
import { schoolShellHref, SCHOOL_SHELL_NAV } from '../school-shell/catalog';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';
import table from '../school-reports/school-reports.module.css';

type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
export type OrganizationArea = 'dashboard' | 'calendar' | 'locations' | 'people' | 'leads' | 'staff' | 'programs' | 'policies' | 'marketing' | 'ai' | 'settings';
export const ORGANIZATION_AREA_PATH: Record<OrganizationArea, string> = {
  dashboard: '/staff/organization', calendar: '/staff/organization/calendar', locations: '/staff/organization/locations', people: '/staff/organization/people', leads: '/staff/organization/leads', staff: '/staff/organization/staff',
  programs: '/staff/organization/programs', policies: '/staff/organization/policies', marketing: '/staff/organization/marketing', ai: '/staff/organization/ai-team',
  settings: '/staff/organization/settings',
};
/** Where each kind of group item is managed. */
export const KIND_AREA: Record<OrganizationCrmKind, OrganizationArea> = {
  PROGRAM: 'programs', MEMBERSHIP_PLAN: 'programs', RANK_CHART: 'programs', MEMBERSHIP_AGREEMENT: 'policies', SOP: 'policies',
  BRAND_KIT: 'marketing', MESSAGE_TEMPLATE: 'marketing', ANNOUNCEMENT: 'marketing', SOCIAL_POST: 'marketing', CREATIVE_DESIGN: 'marketing', LEAD_FORM: 'marketing',
  AI_TRAINING: 'ai', AI_REPLY_SETTINGS: 'ai', MONTHLY_GOALS: 'dashboard',
};

export type OrganizationTodo = Readonly<{ key: string; text: string; href: string }>;
/** What needs attention across locations: a location behind on a group item, a location that changed one on its own, staff who have not read an SOP. */
export function organizationTodos(t: T, crm: OrganizationCrm, sops: OrganizationSopProgress | null): OrganizationTodo[] {
  const names = new Map(crm.locations.map((l) => [l.schoolId, l.name]));
  const out: OrganizationTodo[] = [];
  for (const item of crm.items) {
    if (item.status !== 'ACTIVE') continue;
    for (const d of item.deliveries) {
      const location = names.get(d.schoolId);
      if (!location || d.status !== 'ACTIVE') continue;
      const href = ORGANIZATION_AREA_PATH[KIND_AREA[item.kind]];
      if (d.state === 'NEWER_VERSION_WAITING') out.push({ key: `w:${item.itemId}:${d.schoolId}`, text: t('todoWaiting', { location, name: item.name }), href });
      else if (d.state === 'CHANGED_LOCALLY') out.push({ key: `c:${item.itemId}:${d.schoolId}`, text: t('todoChanged', { location, name: item.name }), href });
    }
  }
  for (const sop of sops?.sops ?? []) for (const l of sop.locations) {
    if (l.notAcknowledged.length > 0) out.push({ key: `s:${sop.itemId}:${l.schoolId}`, text: t('todoSop', { count: l.notAcknowledged.length, location: l.schoolName, name: sop.name }), href: ORGANIZATION_AREA_PATH.policies });
  }
  return out;
}

export type DashboardReport = Readonly<{ state: 'LOADING' } | { state: 'READY'; read: SchoolReportLocations } | { state: 'DENIED' } | { state: 'UNAVAILABLE' }>;
const net = (p: SchoolReportPeriod) => {
  const byCurrency = new Map<string, number>();
  for (const line of p.revenue) byCurrency.set(line.currency, (byCurrency.get(line.currency) ?? 0) + line.recordedPaymentsMinor + line.onlinePaymentsMinor - line.refundsMinor);
  return byCurrency;
};
const moneyCell = (language: string, byCurrency: Map<string, number>, none: string) =>
  byCurrency.size ? [...byCurrency].map(([currency, minor]) => money(language, currency, minor)).join(' · ') : none;
const add = (into: Map<string, number>, from: Map<string, number>) => { for (const [c, v] of from) into.set(c, (into.get(c) ?? 0) + v); };

/** Every location side by side for this month so far, with a total row; each name opens that location's School CRM. */
export function LocationsSideBySide({ t, report, language }: { t: T; report: DashboardReport; language: string }): React.ReactElement {
  if (report.state !== 'READY') return <p className={styles.notice} role={report.state === 'LOADING' ? 'status' : 'alert'} data-testid="organization-side-by-side-state">
    {t(report.state === 'LOADING' ? 'loading' : report.state === 'DENIED' ? 'sideBySideDenied' : 'sideBySideUnavailable')}</p>;
  const rows = report.read.locations.map((l) => ({ l, now: l.periods.at(-1), before: l.periods.at(-2) }));
  const month = rows[0]?.now?.month;
  const total = { active: 0, leads: 0, joined: 0, checkIns: 0, now: new Map<string, number>(), before: new Map<string, number>() };
  for (const { now, before } of rows) {
    if (now) { total.active += now.retention.activeAtEnd; total.leads += now.enrollment.newLeads; total.joined += now.enrollment.newMemberships; total.checkIns += now.attendance.checkIns; add(total.now, net(now)); }
    if (before) add(total.before, net(before));
  }
  const n = (v: number) => v.toLocaleString(language);
  return <div data-testid="organization-side-by-side">
    {month ? <p className={styles.meta}>{t('sideBySideMonth', { month: monthLabel(language, month) })}</p> : null}
    <div className={table.scroll}><table className={table.table}>
      <thead><tr>{(['sbsLocation', 'sbsActive', 'sbsLeads', 'sbsJoined', 'sbsCheckIns', 'sbsRevenue', 'sbsLastMonth'] as OrganizationCrmKey[]).map((c) => <th scope="col" key={c}>{t(c)}</th>)}</tr></thead>
      <tbody>{rows.map(({ l, now, before }) => <tr key={l.schoolId}>
        <th scope="row"><a href={schoolShellHref(SCHOOL_SHELL_NAV[0]!.routes[0]!, { organizationId: report.read.organizationId, schoolId: l.schoolId })}>{l.schoolName}</a></th>
        <td>{now ? n(now.retention.activeAtEnd) : '—'}</td><td>{now ? n(now.enrollment.newLeads) : '—'}</td><td>{now ? n(now.enrollment.newMemberships) : '—'}</td>
        <td>{now ? n(now.attendance.checkIns) : '—'}</td><td>{now ? moneyCell(language, net(now), '—') : '—'}</td><td>{before ? moneyCell(language, net(before), '—') : '—'}</td>
      </tr>)}</tbody>
      {rows.length > 1 ? <tfoot><tr><th scope="row">{t('sbsTotal')}</th><td>{n(total.active)}</td><td>{n(total.leads)}</td><td>{n(total.joined)}</td><td>{n(total.checkIns)}</td>
        <td>{moneyCell(language, total.now, '—')}</td><td>{moneyCell(language, total.before, '—')}</td></tr></tfoot> : null}
    </table></div>
  </div>;
}

export function OrganizationTodoList({ t, todos }: { t: T; todos: readonly OrganizationTodo[] }): React.ReactElement {
  if (!todos.length) return <p className={styles.notice} data-testid="organization-todos-none">{t('todosNone')}</p>;
  return <ul className={styles.settingsList} data-testid="organization-todos">
    {todos.map((todo) => <li key={todo.key} className={styles.settingsRow}><a href={todo.href}>{todo.text}</a></li>)}
  </ul>;
}
