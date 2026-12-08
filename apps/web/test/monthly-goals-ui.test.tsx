import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrganizationCrm, OrganizationCrmItem, OrganizationCrmMonthlyGoalsItem, SchoolMonthlyGoal, SchoolMonthlyGoals } from '@hon/contracts';
import { OrganizationCrmView } from '../src/components/organization-crm/organization-crm';
import { goalsContent, goalsForm } from '../src/components/organization-crm/goals';
import { organizationCrmText } from '../src/components/organization-crm/copy';
import { MonthlyGoalsView, parseGoal, shiftMonth, type MonthlyGoalsViewProps } from '../src/components/monthly-goals/monthly-goals-card';
import { MonthlyGoalsError, monthlyGoalsApi, monthlyGoalsErrorKind } from '../src/components/monthly-goals/http';
import { SchoolHomeView } from '../src/components/home/view';
import { id, scope } from './account-status-fixtures';
import { NOW, ready } from './school-home-fixtures';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const signal = () => new AbortController().signal;
const revenue = (over: Partial<SchoolMonthlyGoal> = {}): SchoolMonthlyGoal => ({ metric: 'REVENUE', target: 5_000_000, currency: 'USD', version: 2, source: 'SCHOOL',
  mode: null, organizationTarget: null, done: 1_250_000, expectedByNow: 1_290_323, difference: -40_323, remaining: 3_750_000, perWeek: 937_500, status: 'BEHIND', ...over });
const renewals = (over: Partial<SchoolMonthlyGoal> = {}): SchoolMonthlyGoal => ({ metric: 'RENEWALS', target: 8, currency: null, version: 1, source: 'ORGANIZATION',
  mode: 'LOCKED', organizationTarget: 8, done: 3, expectedByNow: 2, difference: 1, remaining: 5, perWeek: 2, status: 'ON_PACE', ...over });
const goals = (over: Partial<SchoolMonthlyGoals> = {}): SchoolMonthlyGoals => ({ schemaVersion: 'SCHOOL_MONTHLY_GOALS_V1', schoolId: scope.schoolId,
  timezone: 'America/Los_Angeles', month: '2026-12', currentMonth: '2026-12', generatedAt: '2026-12-08T10:00:00.000Z', daysInMonth: 31, dayOfMonth: 8,
  daysLeft: 24, weeksLeft: 4, canEdit: true, organizationName: 'Demo Martial Arts Group',
  done: { revenue: [{ currency: 'USD', collectedMinor: 1_250_000 }], appointments: 12, renewals: 3, upgrades: 0 },
  suggestedRevenue: [{ currency: 'USD', monthlyMinor: 4_200_000 }], goals: [revenue(), renewals()], ...over });
const noop = () => undefined;
const props = (over: Partial<MonthlyGoalsViewProps> = {}): MonthlyGoalsViewProps => ({ language: 'en', load: { state: 'READY', value: goals() }, editing: null,
  draft: '', busy: false, notice: null, onMonth: noop, onEdit: noop, onDraft: noop, onCancel: noop, onRetry: noop, onInvalid: noop, onSave: noop, ...over });
const render = (over: Partial<MonthlyGoalsViewProps> = {}) => renderToStaticMarkup(<MonthlyGoalsView {...props(over)} />);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Monthly goals card on School Home (0767), like the Manus revenue goal card', () => {
  it('shows the goal, collected of goal, still needed per remaining week, pace and the completed-payments source', () => {
    const page = text(render());
    expect(page).toContain('Monthly revenue goal');
    expect(page).toContain('December 2026');
    expect(page).toContain('Goal $50,000');
    expect(page).toContain('Collected this month $12,500 of $50,000');
    expect(page).toContain('Still needed $37,500 $9,375 per remaining week');
    expect(page).toContain('$403 behind today’s target');
    expect(page).toContain('Completed payments');
    expect(render()).toContain('role="progressbar"');
    expect(render()).toContain('aria-valuenow="25"');
  });

  it('a goal ahead of today says how far ahead; a met goal says so', () => {
    expect(text(render({ load: { state: 'READY', value: goals({ goals: [revenue({ status: 'ON_PACE', difference: 150_000 })] }) } }))).toContain('On pace, $1,500 ahead of today’s target');
    expect(text(render({ load: { state: 'READY', value: goals({ goals: [revenue({ status: 'MET', remaining: 0, perWeek: 0 })] }) } }))).toContain('Goal met');
  });

  it('appointments, renewals and upgrades are optional goals; ones from the organization show who set them and lock editing', () => {
    const page = text(render());
    expect(page).toContain('Renewals');
    expect(page).toContain('3 of 8');
    expect(page).toContain('Set by Demo Martial Arts Group · Locked');
    expect(page).toContain('only the organization can change it');
    expect(page).toContain('+ Appointments');
    expect(page).toContain('+ Upgrades');
    expect(page).not.toContain('+ Renewals');
    const locked = render({ load: { state: 'READY', value: goals({ goals: [renewals()] }) } });
    expect(locked.match(/>Change</g)).toBeNull();
    const starting = text(render({ load: { state: 'READY', value: goals({ goals: [renewals({ mode: 'STARTING_POINT', target: 10, organizationTarget: 8 })] }) } }));
    expect(starting).toContain('Starting point');
    expect(starting).toContain('Your organization suggested 8');
    expect(starting).toContain('Change');
  });

  it('with no revenue goal yet the owner gets an input and the active-membership suggestion; people without planning access only read', () => {
    const empty = goals({ goals: [] });
    const editable = text(render({ load: { state: 'READY', value: empty } }));
    expect(editable).toContain('No revenue goal for this month yet.');
    expect(editable).toContain('Use $42,000');
    expect(render({ load: { state: 'READY', value: empty } })).toContain('aria-label="Monthly revenue goal in USD"');
    const readOnly = render({ load: { state: 'READY', value: { ...empty, canEdit: false } } });
    expect(readOnly).not.toContain('<input');
    expect(text(readOnly)).toContain('Only people who manage revenue planning can change goals.');
    expect(text(readOnly)).toContain('Collected this month $12,500');
  });

  it('is hidden without reports access, and says so plainly while loading or when the read fails', () => {
    expect(render({ load: { state: 'DENIED' } })).toBe('');
    expect(text(render({ load: { state: 'LOADING' } }))).toContain('Loading goals…');
    expect(text(render({ load: { state: 'UNAVAILABLE' } }))).toContain('Goals could not be loaded. Try again');
  });

  it('typed goals become cents or counts; months move inside the allowed range', () => {
    expect(parseGoal('50,000', 'REVENUE', 'USD')).toBe(5_000_000);
    expect(parseGoal('$8,500.50', 'REVENUE', 'USD')).toBe(850_050);
    expect(parseGoal('120000', 'REVENUE', 'KRW')).toBe(120_000);
    expect(parseGoal('12', 'APPOINTMENTS', 'USD')).toBe(12);
    for (const bad of ['', '0', '-5', 'ten', '1e5']) expect(parseGoal(bad, 'RENEWALS', 'USD')).toBeNull();
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
    const html = render({ load: { state: 'READY', value: goals({ month: '2026-11' }) } });
    expect(html).toMatch(/aria-label="Previous month" disabled=""/);
  });

  it('the Korean and Spanish cards are translated', () => {
    expect(text(render({ language: 'ko' }))).toContain('월 매출 목표');
    expect(text(render({ language: 'es' }))).toContain('Meta mensual de ingresos');
  });

  it('School Home shows the card right under the KPI tiles, and the live Home mounts it for the selected school', () => {
    const html = renderToStaticMarkup(<SchoolHomeView language="en" mode="modern" schoolName="Demo" selection={scope}
      sources={ready()} now={NOW} goals={<p id="goal-slot">goals</p>} />);
    expect(html.indexOf('home-kpis')).toBeGreaterThan(-1);
    expect(html.indexOf('goal-slot')).toBeGreaterThan(html.indexOf('home-kpis'));
    const home = readFileSync(new URL('../src/components/home/home.tsx', import.meta.url), 'utf8');
    expect(home).toContain('<MonthlyGoalsCard key={`${selection.organizationId}:${selection.schoolId}`}');
  });
});

describe('Monthly goals from the browser', () => {
  it('reads with its own human-command marker and the month, and refuses an answer for another school', async () => {
    const fetchMock = vi.fn(async () => json({ data: goals({ month: '2027-01' }) }));
    vi.stubGlobal('fetch', fetchMock);
    expect((await monthlyGoalsApi.read(scope, '2027-01', signal(), () => true)).month).toBe('2027-01');
    fetchMock.mockResolvedValueOnce(json({ data: goals() }));
    await expect(monthlyGoalsApi.read(scope, '2027-01', signal(), () => true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe(`/api/v1/organizations/${scope.organizationId}/schools/${scope.schoolId}/planning/monthly-goals?month=2027-01`);
    expect((init.headers as Record<string, string>)['X-HON-Human-Command']).toBe('planning.monthly-goals.read');
    fetchMock.mockResolvedValueOnce(json({ data: goals() }));
    expect((await monthlyGoalsApi.read(scope, null, signal(), () => true)).goals).toHaveLength(2);
    fetchMock.mockResolvedValueOnce(json({ data: { ...goals(), schoolId: id(9) } }));
    await expect(monthlyGoalsApi.read(scope, null, signal(), () => true)).rejects.toBeInstanceOf(MonthlyGoalsError);
  });

  it('saves one goal with an idempotency key and checks the answer echoes it', async () => {
    const key = id(42);
    const fetchMock = vi.fn(async () => json({ data: { action: 'CREATED', month: '2026-12', metric: 'APPOINTMENTS', goal: { target: 40, currency: null, version: 1 }, replayed: false } }));
    vi.stubGlobal('fetch', fetchMock);
    const input = { month: '2026-12', metric: 'APPOINTMENTS' as const, target: 40, currency: null, expectedVersion: null };
    expect((await monthlyGoalsApi.save(scope, input, key, signal(), () => true)).goal?.target).toBe(40);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe(key);
    expect((init.headers as Record<string, string>)['X-HON-Human-Command']).toBe('planning.monthly-goals.save');
    expect(JSON.parse(init.body as string)).toEqual(input);
    await expect(monthlyGoalsApi.save(scope, { ...input, target: 41 }, key, signal(), () => true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
    await expect(monthlyGoalsApi.save(scope, { ...input, target: 0 }, key, signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('maps refusals to plain error kinds', () => {
    expect(monthlyGoalsErrorKind(403, 'ORGANIZATION_LOCKED')).toBe('LOCKED');
    expect(monthlyGoalsErrorKind(403, 'SCHOOL_MONTHLY_GOAL_FORBIDDEN')).toBe('DENIED');
    expect(monthlyGoalsErrorKind(409, 'VERSION_CONFLICT')).toBe('CHANGED');
    expect(monthlyGoalsErrorKind(409, 'NO_CHANGE')).toBe('NO_CHANGE');
    expect(monthlyGoalsErrorKind(409, 'SCHOOL_MONTHLY_GOAL_BUSY')).toBe('BUSY');
    expect(monthlyGoalsErrorKind(400, 'VALIDATION_FAILED')).toBe('INVALID');
    expect(monthlyGoalsErrorKind(503, null)).toBe('UNKNOWN');
  });
});

describe('Organization CRM monthly goals (0767): the group sets a month and sends it to locations', () => {
  const org = id(1), down = id(2), west = id(3), itemId = id(50);
  const t = (k: Parameters<typeof organizationCrmText>[1], v?: Record<string, string | number>) => organizationCrmText('en', k, v);
  const content = { name: 'January push', month: '2027-01', currency: 'USD', revenueMinor: 6_000_000, appointments: 40, renewals: null, upgrades: 5 };
  const delivery = (schoolId: string) => ({ schoolId, programId: null, membershipPlanId: null, agreementVersionId: null, curriculumId: null, sopId: null, brandingSchoolId: null,
    messageTemplateId: null, announcementId: null, socialPostId: null, creativeDesignId: null, aiTrainingItemId: null, aiSettingsSchoolId: null, leadFormId: null,
    monthlyGoalSchoolId: schoolId, deliveredVersion: 1, localChanged: false, status: 'ACTIVE' as const, state: 'CURRENT' as const });
  const goalsItem: OrganizationCrmMonthlyGoalsItem = { itemId, kind: 'MONTHLY_GOALS', mode: 'LOCKED', status: 'ACTIVE', name: 'January push', contentVersion: 1, revision: 1,
    sendToNewLocations: true, content, deliveries: [delivery(down)] };
  const crm = (items: OrganizationCrmItem[] = []): OrganizationCrm => ({ organizationId: org, organizationName: 'Demo Martial Arts Group',
    locations: [{ schoolId: down, name: 'Downtown', timezone: 'America/Los_Angeles' }, { schoolId: west, name: 'Westside', timezone: 'America/Los_Angeles' }], items });

  it('typed goals become the command content; blanks are not set; bad numbers or no goal are refused', () => {
    const form = { name: ' January push ', month: '2027-01', currency: 'usd', revenue: '60,000', appointments: '40', renewals: '', upgrades: '5' };
    expect(goalsContent(form)).toEqual(content);
    expect(goalsContent({ ...form, revenue: '' })).toEqual({ ...content, currency: null, revenueMinor: null });
    expect(goalsContent({ ...form, appointments: '4.5' })).toBeNull();
    expect(goalsContent({ ...form, upgrades: 'lots' })).toBeNull();
    expect(goalsContent({ ...form, revenue: '', appointments: '', upgrades: '' })).toBeNull();
    expect(goalsContent({ ...form, name: '' })).toBeNull();
    expect(goalsContent({ ...form, currency: 'US' })).toBeNull();
    expect(goalsForm(goalsItem)).toMatchObject({ month: '2027-01', revenue: '60000', appointments: '40', renewals: '', upgrades: '5' });
    expect(goalsForm(null, new Date(2026, 11, 8)).month).toBe('2027-01');
  });

  it('the page lists goal sets with their month and numbers, and each location’s state', () => {
    const html = renderToStaticMarkup(<OrganizationCrmView t={t} read={{ state: 'READY', crm: crm([goalsItem]) }} busy={false} />);
    const plain = text(html);
    expect(html).toContain('data-testid="organization-monthly-goals"');
    expect(plain).toContain('Monthly goals');
    expect(plain).toContain('January 2027 · Revenue goal $60,000 · Appointments 40 · Upgrades 5');
    expect(plain).toContain('Downtown: ');
    expect(plain).toContain('Westside: Not sent');
    expect(html).toContain('aria-label="Edit: January push"');
  });

  it('the new goals form offers Locked (default) or Starting point, locations and later locations; editing keeps the month', () => {
    const fresh = renderToStaticMarkup(<OrganizationCrmView t={t} read={{ state: 'READY', crm: crm() }} busy={false} initialGoalsEdit={{ item: null }} />);
    expect(fresh).toContain('data-testid="organization-goals-form"');
    expect(fresh).toMatch(/name="goals-mode" checked="" value="LOCKED"/);
    expect(fresh).toContain('name="goalsSendToNewLocations"');
    expect(text(fresh)).toContain('Downtown');
    const edit = renderToStaticMarkup(<OrganizationCrmView t={t} read={{ state: 'READY', crm: crm([goalsItem]) }} busy={false} initialGoalsEdit={{ item: goalsItem }} />);
    expect(edit).toMatch(/name="goals-month"[^>]*disabled=""/);
    expect(text(edit)).toContain('The month stays the same after sending.');
    expect(edit).not.toContain('name="goals-mode"');
  });

  it('a skipped location explains that its month already follows another goal set', () => {
    expect(organizationCrmText('en', 'reasonGOALS_BELONG_TO_ANOTHER_ITEM')).toContain('another group goal set');
    expect(organizationCrmText('ko', 'monthlyGoals')).toBe('월간 목표');
    expect(organizationCrmText('es', 'addGoals')).toBe('Definir metas de un mes');
  });
});
