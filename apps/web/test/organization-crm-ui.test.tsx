import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CalendarSettings, ManagedProgram, OrganizationCrm, OrganizationCrmAgreementItem, OrganizationCrmItem, OrganizationCrmPlanItem, OrganizationCrmProgramItem, OrganizationCrmRankChartItem, OrganizationCrmSopItem, OrganizationSopProgress, OrganizationCrmBrandKitItem, OrganizationCrmTemplateItem, OrganizationCrmAnnouncementItem, OrganizationCrmSocialPostItem, OrganizationCrmDesignItem, OrganizationCrmAiTrainingItem, OrganizationCrmAiSettingsItem, OrganizationCrmLeadFormItem, SchoolOrganizationProgram } from '@hon/contracts';
import { chartContent, chartForm, emptyBelt, moveBelt } from '../src/components/organization-crm/rank-chart';
import { OrganizationStaffView, assignableRoles, regionCommand, regionFormFor } from '../src/components/organization-crm/staff';
import type { OrganizationCrmStaff } from '@hon/contracts';
import { OrganizationCrmView, editProgramForm, newProgramForm, programContent, resultLines } from '../src/components/organization-crm/organization-crm';
import { OrganizationCrmError, organizationCrmApi, organizationCrmErrorKind, schoolOrganizationPlansApi, schoolOrganizationRankChartsApi, organizationStaffApi, organizationSopApi, schoolOrganizationMarketingApi, readOrganizationMarketing, schoolOrganizationAiApi, readOrganizationAi, NO_ORGANIZATION_AI, organizationTransfersApi, schoolStudentTransfersApi } from '../src/components/organization-crm/http';
import { EMPTY_TRANSFER_FORM, OrganizationTransfersView, transferInput, transferLines } from '../src/components/organization-crm/transfers';
import { SchoolStudentTransfersView } from '../src/components/organization-crm/school-transfers';
import { organizationCrmText } from '../src/components/organization-crm/copy';
import { planContentFromRequest, planListing, planSetup } from '../src/components/organization-crm/plans';
import { agreementContent, agreementTexts } from '../src/components/organization-crm/agreement';
import { OrganizationSopProgressView, sopContent } from '../src/components/organization-crm/sop';
import { announcementContent, brandContent, brandForm, templateContent, templateForm } from '../src/components/organization-crm/marketing';
import { emptySocialPostForm, money, socialPostContent } from '../src/components/organization-crm/social';
import { aiSettingsContent, aiSettingsForm, aiTrainingContent, aiTrainingForm, emptyLeadFormForm, leadFormContent } from '../src/components/organization-crm/ai';
import { createPlanWithOptionsRequest } from '../src/components/membership-plans/http';
import { ProgramsView } from '../src/components/school-calendar/programs-manager';
import { programErrorKind } from '../src/components/school-calendar/programs-http';
import { settingsText } from '../src/components/school-calendar/settings-copy';
import { SchoolSwitcherView } from '../src/components/school-switcher/switcher';
import { ORGANIZATION_SHELL_NAV, SCHOOL_SHELL_NAV, schoolShellActiveRoute } from '../src/components/school-shell/catalog';
import { KIND_AREA, LocationsSideBySide, organizationTodos } from '../src/components/organization-crm/dashboard';
import { id } from './account-status-fixtures';

const org = id(1), down = id(2), west = id(3), north = id(4), itemId = id(50), programId = id(60), key = id(77);
const scope = { organizationId: org, schoolId: down };
const item = (over: Partial<OrganizationCrmProgramItem> = {}): OrganizationCrmProgramItem => ({
  itemId, kind: 'PROGRAM', mode: 'LOCKED', status: 'ACTIVE', name: 'Little Dragons', contentVersion: 2, revision: 3, sendToNewLocations: true,
  content: { name: 'Little Dragons', description: 'Ages 4 to 6', minimumAgeMonths: 48, maximumAgeMonths: 72 },
  deliveries: [
    { schoolId: down, programId, membershipPlanId: null, agreementVersionId: null, curriculumId: null, sopId: null, brandingSchoolId: null, messageTemplateId: null, announcementId: null, socialPostId: null, creativeDesignId: null, aiTrainingItemId: null, aiSettingsSchoolId: null, leadFormId: null, monthlyGoalSchoolId: null, deliveredVersion: 2, localChanged: false, status: 'ACTIVE', state: 'CURRENT' },
    { schoolId: west, programId: id(61), membershipPlanId: null, agreementVersionId: null, curriculumId: null, sopId: null, brandingSchoolId: null, messageTemplateId: null, announcementId: null, socialPostId: null, creativeDesignId: null, aiTrainingItemId: null, aiSettingsSchoolId: null, leadFormId: null, monthlyGoalSchoolId: null, deliveredVersion: 1, localChanged: true, status: 'ACTIVE', state: 'CHANGED_LOCALLY' },
  ], ...over });
const crm = (items: OrganizationCrmItem[] = [item()]): OrganizationCrm => ({ organizationId: org, organizationName: 'Demo Martial Arts Group',
  locations: [{ schoolId: down, name: 'Downtown', timezone: 'America/Los_Angeles' }, { schoolId: west, name: 'Westside', timezone: 'America/Los_Angeles' },
    { schoolId: north, name: 'Northside', timezone: 'America/Los_Angeles' }], items });
const t = (k: Parameters<typeof organizationCrmText>[1], v?: Record<string, string | number>) => organizationCrmText('en', k, v);
const view = (over: Partial<React.ComponentProps<typeof OrganizationCrmView>> = {}) =>
  renderToStaticMarkup(<OrganizationCrmView t={t} read={{ state: 'READY', crm: crm() }} busy={false} reportsHref="/staff/reports" {...over}/>);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const signal = () => new AbortController().signal;

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Organization CRM page', () => {
  it('lists every location, links to all-location reports, and shows each program with its mode and state per location', () => {
    const html = view();
    for (const name of ['Downtown', 'Westside', 'Northside', 'Demo Martial Arts Group', 'Little Dragons']) expect(html).toContain(name);
    expect(html).toContain('href="/staff/reports"');
    expect(html).toContain('data-mode="LOCKED"');
    expect(html).toContain('data-state="CURRENT"'); expect(html).toContain('data-state="CHANGED_LOCALLY"'); expect(html).toContain('data-state="NOT_SENT"');
    expect(html).toContain('aria-label="Edit: Little Dragons"'); expect(html).toContain(`aria-label="${t('stop')}: Little Dragons"`);
    expect(html).toContain(`aria-label="${t('sendMore')}: Little Dragons"`);
  });

  it('a stopped program has no actions, and an empty library says so', () => {
    const stopped = view({ read: { state: 'READY', crm: crm([item({ status: 'STOPPED' })]) } });
    expect(stopped).not.toContain('aria-label="Edit: Little Dragons"');
    expect(view({ read: { state: 'READY', crm: crm([]) } })).toContain(t('none'));
  });

  it('shows loading, denied, no school and unavailable states', () => {
    expect(view({ read: { state: 'LOADING' } })).toContain(t('loading'));
    expect(view({ read: { state: 'DENIED' } })).toContain('owner of the whole group');
    expect(view({ read: { state: 'NO_SCHOOL' } })).toContain(t('noSchool'));
    expect(view({ read: { state: 'UNAVAILABLE' } })).toContain(t('retry'));
  });

  it('the add form offers both modes, every location ticked, and "locations added later"; the stop question is in plain words', () => {
    const add = view({ initialForm: newProgramForm(crm()) });
    expect(add).toContain('data-testid="organization-program-form"');
    expect(add).toContain('checked="" value="STARTING_POINT"'); expect(add).toContain('value="LOCKED"');
    expect((add.match(/type="checkbox" checked=""/g) ?? []).length).toBe(3); expect(add).toContain('name="sendToNewLocations" checked=""');
    expect(view({ initialStopping: item() })).toContain(t('stopAsk', { name: 'Little Dragons' }));
  });

  it('turns a form into content: years to months, untouched odd months kept, bad input refused', () => {
    const f = newProgramForm(crm());
    expect(programContent({ ...f, name: ' Teens ', minText: '13', maxText: '17' })).toEqual({ name: 'Teens', description: null, minimumAgeMonths: 156, maximumAgeMonths: 204 });
    expect(programContent({ ...f, name: '' })).toBeNull();
    expect(programContent({ ...f, name: 'X', minText: '10', maxText: '5' })).toBeNull();
    expect(programContent({ ...f, name: 'X', minText: 'abc' })).toBeNull();
    const odd = item({ content: { name: 'Odd', description: null, minimumAgeMonths: 50, maximumAgeMonths: null } });
    const e = editProgramForm(odd);
    expect(programContent(e, odd.content)?.minimumAgeMonths).toBe(50);
  });

  it('says what a command did at each location', () => {
    const lines = resultLines(t, crm(), { operation: 'SEND', item: item(), replayed: false,
      locations: [{ schoolId: north, result: 'LINKED', programId: id(62) }, { schoolId: west, result: 'SKIPPED', reason: 'PROGRAM_NAME_EXISTS' }] });
    expect(lines[0]).toContain('Northside'); expect(lines[1]).toContain('Westside');
    expect(lines.join(' ')).not.toContain('undefined');
  });

  it('copy exists in every language for every key', () => {
    for (const lang of ['en', 'ko', 'es']) for (const k of ['title', 'locked', 'starting', 'stateCURRENT', 'stateNEWER_VERSION_WAITING', 'stateCHANGED_LOCALLY', 'stateDETACHED',
      'resultCREATED', 'resultLINKED', 'resultSKIPPED', 'reasonPROGRAM_NAME_EXISTS'] as const) expect(organizationCrmText(lang, k)).not.toBe(k);
  });
});

describe('Organization CRM http', () => {
  it('reads with GET at the school in use and verifies the organization', async () => {
    const f = vi.fn(async () => json({ data: crm() })); vi.stubGlobal('fetch', f);
    const got = await organizationCrmApi.read(scope, signal(), () => true);
    expect(got.locations).toHaveLength(3);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/organizations/${org}/schools/${down}/organization-crm`); expect(init.method).toBe('GET');
    vi.stubGlobal('fetch', vi.fn(async () => json({ data: { ...crm(), organizationId: id(9) } })));
    await expect(organizationCrmApi.read(scope, signal(), () => true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  });

  it('sends a command with its own marker and key, and maps refusals', async () => {
    const f = vi.fn(async () => json({ data: { operation: 'STOP', item: item({ status: 'STOPPED' }), locations: [], replayed: false } })); vi.stubGlobal('fetch', f);
    const r = await organizationCrmApi.command(scope, { operation: 'STOP', itemId, expectedRevision: 3 }, key, signal(), () => true);
    expect(r.item.status).toBe('STOPPED');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/organization-crm\/items$/);
    expect((init.headers as Record<string, string>)['X-HON-Human-Command']).toBe('organization-crm.item');
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe(key);
    vi.stubGlobal('fetch', vi.fn(async () => json({ code: 'ORGANIZATION_CRM_FORBIDDEN' }, 403)));
    await expect(organizationCrmApi.read(scope, signal(), () => true)).rejects.toBeInstanceOf(OrganizationCrmError);
    expect(organizationCrmErrorKind(409, 'VERSION_CONFLICT')).toBe('CHANGED');
    expect(organizationCrmErrorKind(409, 'ORGANIZATION_CRM_NAME_EXISTS')).toBe('EXISTS');
    expect(organizationCrmErrorKind(409, 'ORGANIZATION_CRM_ITEM_STOPPED')).toBe('STOPPED');
  });
});

describe('School CRM programs from the organization', () => {
  const program = (over: Partial<ManagedProgram> = {}): ManagedProgram => ({ programId, name: 'Little Dragons', description: null,
    minimumAgeMonths: 48, maximumAgeMonths: 72, status: 'ACTIVE', version: 4, ...over });
  const settings: CalendarSettings = { timezone: 'America/Los_Angeles', localToday: '2027-03-01', schoolName: 'Downtown', settings: { address: '', phone: '', version: null },
    programs: [], blockOuts: [], shareCalendars: [] };
  const st = (k: Parameters<typeof settingsText>[1], v?: Record<string, string | number>) => settingsText('en', k, v);
  const from = (over: Partial<SchoolOrganizationProgram> = {}): SchoolOrganizationProgram => ({ programId, itemId, mode: 'LOCKED', deliveredVersion: 2, latestVersion: 2,
    localChanged: false, newerVersion: false, ...over });
  const pv = (o: SchoolOrganizationProgram) => renderToStaticMarkup(<ProgramsView t={st} read={{ state: 'READY', programs: [program()] }} busy={false} settings={settings}
    organization={new Map([[programId, o]])} onTakeUpdate={async () => true}/>);

  it('a Locked program says so and has no Edit or Archive here', () => {
    const html = pv(from());
    expect(html).toContain('data-organization="LOCKED"'); expect(html).toContain(st('progOrgLocked'));
    expect(html).not.toContain('aria-label="Edit: Little Dragons"'); expect(html).not.toContain('aria-label="Archive: Little Dragons"');
  });

  it('a Starting point program can be edited and offers Take update when the group has a newer version', () => {
    const html = pv(from({ mode: 'STARTING_POINT', localChanged: true, newerVersion: true, latestVersion: 3 }));
    expect(html).toContain(st('progOrgStarting')); expect(html).toContain('aria-label="Edit: Little Dragons"');
    expect(html).toContain(st('progOrgTake'));
    expect(pv(from({ mode: 'STARTING_POINT' }))).not.toContain(st('progOrgTake'));
  });

  it('a locked refusal from the server is its own message', () => {
    expect(programErrorKind(409, 'ORGANIZATION_LOCKED')).toBe('ORG_LOCKED');
    expect(st('errORG_LOCKED')).not.toBe('errORG_LOCKED');
  });
});

describe('Getting to Organization CRM', () => {
  const choice = (schoolId: string, organizationId = org, schoolName = 'Downtown') => ({ organizationId, organizationName: 'Demo Martial Arts Group', schoolId, schoolName });
  it('the switcher offers Organization CRM only when this school\'s organization has two or more locations', () => {
    const many = renderToStaticMarkup(<SchoolSwitcherView language="en" current={{ kind: 'school', schoolId: down, schoolName: 'Downtown' }} isHq={false}
      schools={[choice(down), choice(west, org, 'Westside')] as never}/>);
    // The link carries the location it opens through, so the group's pages never wait for a school choice (owner 2026-12-10).
    expect(many).toContain(`href="/staff/organization?organizationId=${org}&amp;schoolId=${down}"`);
    const inside = renderToStaticMarkup(<SchoolSwitcherView language="en" current={{ kind: 'organization', schoolId: down }} isHq={false}
      schools={[choice(down), choice(west, org, 'Westside')] as never}/>);
    expect(inside).toMatch(/data-switch-to="organization-crm" aria-current="true"/);
    expect(inside).toContain('Go inside a location');
    expect(inside).not.toMatch(/data-switch-to="[0-9a-f-]{36}" aria-current="true"/);
    const separate = renderToStaticMarkup(<SchoolSwitcherView language="en" current={{ kind: 'school', schoolId: down, schoolName: 'Downtown' }} isHq={false}
      schools={[choice(down), choice(west, id(9), 'Other')] as never}/>);
    expect(separate).not.toContain('data-switch-to="organization-crm"');
  });

  it('the page is in the school shell and the route manifest, and keeps nothing on the device', () => {
    expect(schoolShellActiveRoute('/staff/organization')).toBeTruthy();
    expect(JSON.stringify(SCHOOL_SHELL_NAV)).not.toContain('/staff/organization');
    const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8'));
    for (const route of ORGANIZATION_SHELL_NAV.flatMap((i) => i.routes))
      expect(manifest.routes.filter((r: { path: string }) => r.path === route.href), route.href).toHaveLength(1);
    for (const file of ['src/components/organization-crm/organization-crm.tsx', 'src/components/organization-crm/http.ts'])
      expect(readFileSync(file, 'utf8')).not.toMatch(/localStorage|sessionStorage|indexedDB/);
  });
});

describe('Organization CRM membership plans (0747)', () => {
  const planItemId = id(80), planAtDown = id(81);
  const plan = (over: Partial<OrganizationCrmPlanItem> = {}): OrganizationCrmPlanItem => ({ itemId: planItemId, kind: 'MEMBERSHIP_PLAN', mode: 'STARTING_POINT', status: 'ACTIVE',
    name: 'Kids Unlimited', contentVersion: 1, revision: 1, sendToNewLocations: true,
    content: { planCode: 'KIDS-UNLIMITED', displayName: 'Kids Unlimited', description: null, programItemId: itemId, availability: 'AVAILABLE', currency: 'USD', classesPerWeek: 2,
      features: ['Uniform'], paymentOptions: [{ optionNo: 1, label: 'Monthly', priceMinor: 15900, billingFrequency: 'MONTHLY', payments: null, termMonths: null, downPaymentMinor: null, checkoutEnabled: true }] },
    deliveries: [{ schoolId: down, programId: null, membershipPlanId: planAtDown, agreementVersionId: null, curriculumId: null, sopId: null, brandingSchoolId: null, messageTemplateId: null, announcementId: null, socialPostId: null, creativeDesignId: null, aiTrainingItemId: null, aiSettingsSchoolId: null, leadFormId: null, monthlyGoalSchoolId: null, deliveredVersion: 1, localChanged: false, status: 'ACTIVE', state: 'CURRENT' }], ...over });
  const withPlan = crm([item(), plan()]);

  it('lists group plans apart from programs, with their payment options and per-location state, and an Add membership plan button', () => {
    const html = view({ read: { state: 'READY', crm: withPlan } });
    expect(html).toContain('data-testid="organization-plans"'); expect(html).toContain(t('plans')); expect(html).toContain(t('addPlan'));
    expect(html).toContain('data-testid="organization-plan"'); expect(html).toContain('data-testid="organization-plan-options"'); expect(html).toContain('Monthly: ');
    expect(html).toContain('Little Dragons · 2×/week');
    expect((html.match(/data-testid="organization-program"/g) ?? []).length).toBe(1);
    expect(view({ read: { state: 'READY', crm: crm([item()]) } })).toContain(t('plansNone'));
  });

  it('a new plan chooses mode and locations and uses the School CRM plan editor with group programs and the group publish note', () => {
    const html = view({ read: { state: 'READY', crm: withPlan }, initialPlanEdit: { item: null } });
    expect(html).toContain('data-testid="organization-plan-editor"'); expect(html).toContain('name="plan-mode"'); expect(html).toContain(t('planProgramNote'));
    expect(html).toContain('New membership plan'); expect(html).toContain('>Little Dragons</option>');
    const edit = view({ read: { state: 'READY', crm: withPlan }, initialPlanEdit: { item: plan() } });
    expect(edit).toContain('Edit Kids Unlimited'); expect(edit).not.toContain('name="plan-mode"');
  });

  it('maps between the editor and group content: the editor program is a group program item; the plan code stays', () => {
    const listing = planListing(plan(), withPlan);
    expect([listing.planId, listing.programId, listing.programName, listing.priceMinor, listing.termKind]).toEqual([planItemId, itemId, 'Little Dragons', 15900, 'OPEN_ENDED']);
    expect(planSetup(plan()).paymentOptions).toHaveLength(1);
    const request = createPlanWithOptionsRequest({ organizationId: org, schoolId: down }, { planCode: 'TEENS', displayName: 'Teens', description: null, programId: itemId,
      availability: 'AVAILABLE', currency: 'USD', classesPerWeek: 3, features: [], paymentOptions: [{ label: 'Monthly', priceMinor: 100, billingFrequency: 'MONTHLY', checkoutEnabled: true }],
      confirmation: 'I_CONFIRM_DIRECT_HUMAN_MEMBERSHIP_PLAN_CHANGE' }, key);
    const content = planContentFromRequest(request);
    expect(content).toMatchObject({ planCode: 'TEENS', programItemId: itemId, classesPerWeek: 3 });
    expect(content).not.toHaveProperty('programId'); expect(content).not.toHaveProperty('confirmation');
    expect(planContentFromRequest(request, 'KIDS-UNLIMITED').planCode).toBe('KIDS-UNLIMITED');
  });

  it('School CRM reads which plans came from the organization and takes an update with its own command marker', async () => {
    const f = vi.fn(async () => json({ data: { plans: [{ planId: planAtDown, itemId: planItemId, mode: 'LOCKED', deliveredVersion: 1, latestVersion: 1, localChanged: false, newerVersion: false }] } }));
    vi.stubGlobal('fetch', f);
    expect((await schoolOrganizationPlansApi.read(scope, signal(), () => true)).plans[0]!.mode).toBe('LOCKED');
    expect(String((f.mock.calls[0] as unknown as [string])[0])).toBe(`/api/v1/organizations/${org}/schools/${down}/billing/membership-plans/organization`);
    const g = vi.fn(async () => json({ data: { schoolId: down, result: 'UPDATED', membershipPlanId: planAtDown } })); vi.stubGlobal('fetch', g);
    await schoolOrganizationPlansApi.takeUpdate(scope, planAtDown, key, signal(), () => true);
    const [, init] = g.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)['X-HON-Human-Command']).toBe('organization-crm.membership-plan.take-update');
  });
});

describe('Organization CRM membership agreement (0748)', () => {
  const agreementItemId = id(90);
  const agreement = (over: Partial<OrganizationCrmAgreementItem> = {}): OrganizationCrmAgreementItem => ({ itemId: agreementItemId, kind: 'MEMBERSHIP_AGREEMENT', mode: 'LOCKED',
    status: 'ACTIVE', name: 'Membership agreement', contentVersion: 1, revision: 1, sendToNewLocations: true,
    content: { texts: { en: { title: 'Membership agreement', body: 'Synthetic text.' }, es: { title: 'Acuerdo', body: 'Texto.' } } },
    deliveries: [{ schoolId: down, programId: null, membershipPlanId: null, agreementVersionId: id(91), curriculumId: null, sopId: null, brandingSchoolId: null, messageTemplateId: null, announcementId: null, socialPostId: null, creativeDesignId: null, aiTrainingItemId: null, aiSettingsSchoolId: null, leadFormId: null, monthlyGoalSchoolId: null, deliveredVersion: 1, localChanged: false, status: 'ACTIVE', state: 'CURRENT' }], ...over });

  it('shows the agreement section with its languages and per-location state; Write only while none is live', () => {
    const html = view({ read: { state: 'READY', crm: crm([item(), agreement()]) } });
    expect(html).toContain('data-testid="organization-agreements"'); expect(html).toContain('data-testid="organization-agreement"');
    expect(html).toContain('EN · ES'); expect(html).not.toContain(t('addAgreement'));
    const none = view({ read: { state: 'READY', crm: crm([item()]) } });
    expect(none).toContain(t('agreementNone')); expect(none).toContain(t('addAgreement'));
    expect(view({ read: { state: 'READY', crm: crm([agreement({ status: 'STOPPED' })]) } })).toContain(t('addAgreement'));
  });

  it('a new agreement defaults to Locked, has English required and two optional languages, and says families will be asked to sign', () => {
    const html = view({ read: { state: 'READY', crm: crm([item()]) }, initialAgreementEdit: { item: null } });
    expect(html).toContain('data-testid="organization-agreement-form"'); expect(html).toContain('name="agreement-mode" checked="" value="LOCKED"');
    expect(html).toContain(t('agreementLanguage_en')); expect(html).toContain(t('agreementLanguage_ko')); expect(html).toContain(t('agreementSignNote'));
    const edit = view({ read: { state: 'READY', crm: crm([agreement()]) }, initialAgreementEdit: { item: agreement() } });
    expect(edit).not.toContain('name="agreement-mode"'); expect(edit).toContain('value="Acuerdo"');
  });

  it('builds content from the form: blank optional languages are left out, bad text is refused', () => {
    const texts = agreementTexts(agreement());
    expect(agreementContent(texts)).toEqual(agreement().content);
    expect(agreementContent({ ...texts, es: { title: '', body: '' } })).toEqual({ texts: { en: agreement().content.texts.en } });
    expect(agreementContent({ ...texts, en: { title: '', body: 'x' } })).toBeNull();
    expect(agreementContent({ ...texts, en: { title: '<b>', body: 'x' } })).toBeNull();
    expect(agreementContent({ ...texts, ko: { title: 'Only a title', body: '' } })).toBeNull();
  });
});

describe('Organization CRM belt chart (0749)', () => {
  const chartId = id(95), white = id(96), yellow = id(97), curriculumId = id(98);
  const chart = (over: Partial<OrganizationCrmRankChartItem> = {}): OrganizationCrmRankChartItem => ({ itemId: chartId, kind: 'RANK_CHART', mode: 'LOCKED',
    status: 'ACTIVE', name: 'Kids Taekwondo', contentVersion: 1, revision: 1, sendToNewLocations: true,
    content: { name: 'Kids Taekwondo', ranks: [{ key: white, name: 'White', color: '#FFFFFF', classes: 0, days: 0 }, { key: yellow, name: 'Yellow', color: null, classes: 24, days: 60 }] },
    deliveries: [{ schoolId: down, programId: null, membershipPlanId: null, agreementVersionId: null, curriculumId, sopId: null, brandingSchoolId: null, messageTemplateId: null, announcementId: null, socialPostId: null, creativeDesignId: null, aiTrainingItemId: null, aiSettingsSchoolId: null, leadFormId: null, monthlyGoalSchoolId: null, deliveredVersion: 1, localChanged: false, status: 'ACTIVE', state: 'CURRENT' }], ...over });

  it('lists belt charts with their belts in order, and offers Add', () => {
    const html = view({ read: { state: 'READY', crm: crm([item(), chart()]) } });
    expect(html).toContain('data-testid="organization-rank-charts"'); expect(html).toContain('data-testid="organization-rank-chart"');
    expect(html.indexOf('>White<')).toBeLessThan(html.indexOf('>Yellow<')); expect(html).toContain(t('addRankChart'));
    expect(view({ read: { state: 'READY', crm: crm([item()]) } })).toContain(t('rankChartsNone'));
  });

  it('a new chart defaults to Locked and every location; editing keeps the belts and hides mode', () => {
    const html = view({ read: { state: 'READY', crm: crm([item()]) }, initialRankChartEdit: { item: null } });
    expect(html).toContain('data-testid="organization-rank-chart-form"'); expect(html).toContain('name="rank-chart-mode" checked="" value="LOCKED"');
    expect(html.match(/data-testid="organization-rank-chart-belt"/g)).toHaveLength(1);
    const edit = view({ read: { state: 'READY', crm: crm([chart()]) }, initialRankChartEdit: { item: chart() } });
    expect(edit).not.toContain('name="rank-chart-mode"'); expect(edit.match(/data-testid="organization-rank-chart-belt"/g)).toHaveLength(2);
    expect(edit).toContain('value="#FFFFFF"'); expect(edit).toContain('value="24"');
  });

  it('builds content from the form, keeping belt keys; refuses bad numbers, colors and duplicate names', () => {
    const form = chartForm(chart());
    expect(chartContent(form)).toEqual(chart().content);
    expect(chartContent({ ...form, belts: form.belts.map((b, i) => i === 1 ? { ...b, color: '#abcdef' } : b) })!.ranks[1]!.color).toBe('#ABCDEF');
    expect(chartContent({ ...form, belts: form.belts.map((b, i) => i === 1 ? { ...b, classes: '2.5' } : b) })).toBeNull();
    expect(chartContent({ ...form, belts: form.belts.map((b, i) => i === 1 ? { ...b, days: '3651' } : b) })).toBeNull();
    expect(chartContent({ ...form, belts: form.belts.map((b, i) => i === 1 ? { ...b, color: 'red' } : b) })).toBeNull();
    expect(chartContent({ ...form, belts: form.belts.map((b, i) => i === 1 ? { ...b, name: 'white' } : b) })).toBeNull();
    expect(chartContent({ ...form, name: '' })).toBeNull();
    expect(chartContent({ name: 'X', belts: [] })).toBeNull();
    const fresh = emptyBelt(); expect(fresh.key).toMatch(/^[0-9a-f-]{36}$/); expect(fresh.key).not.toBe(emptyBelt().key);
  });

  it('moves a belt by one place and never past either end', () => {
    const belts = chartForm(chart()).belts;
    expect(moveBelt(belts, 1, -1).map((b) => b.key)).toEqual([yellow, white]);
    expect(moveBelt(belts, 0, -1).map((b) => b.key)).toEqual([white, yellow]);
    expect(moveBelt(belts, 1, 1).map((b) => b.key)).toEqual([white, yellow]);
  });

  it('reads the school list and takes an update through the School CRM rank setup path; in-use is its own error', async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { calls.push([url, init]);
      return json({ data: { rankCharts: [{ curriculumId, itemId: chartId, mode: 'STARTING_POINT', deliveredVersion: 1, latestVersion: 2, localChanged: true, newerVersion: true }] } }); }));
    const got = await schoolOrganizationRankChartsApi.read(scope, signal(), () => true);
    expect(got.rankCharts[0]!.newerVersion).toBe(true);
    expect(calls[0]![0]).toContain(`/organizations/${org}/schools/${down}/rank-setup/organization`);
    expect(organizationCrmErrorKind(409, 'ORGANIZATION_CRM_RANK_IN_USE')).toBe('IN_USE');
    vi.stubGlobal('fetch', vi.fn(async () => json({ code: 'ORGANIZATION_CRM_RANK_IN_USE' }, 409)));
    await expect(schoolOrganizationRankChartsApi.takeUpdate(scope, curriculumId, id(99), signal(), () => true)).rejects.toMatchObject({ kind: 'IN_USE' });
    vi.stubGlobal('fetch', vi.fn(async () => json({ data: { rankCharts: [{ curriculumId: 'nope' }] } })));
    await expect(schoolOrganizationRankChartsApi.read(scope, signal(), () => true)).rejects.toBeInstanceOf(OrganizationCrmError);
  });
});

describe('Organization CRM staff and regions (0750)', () => {
  const ana = id(120), owner = id(121), desk = id(122), coach = id(123), region = id(124), grant = id(125), mgr = id(126);
  const staff = (over: Partial<OrganizationCrmStaff> = {}): OrganizationCrmStaff => ({
    locations: [{ schoolId: down, name: 'Downtown' }, { schoolId: west, name: 'Westside' }, { schoolId: north, name: 'Northside' }],
    people: [
      { principalId: ana, name: 'Ana Sample', email: 'ana@example.invalid', grants: [{ grantId: grant, schoolId: down, roleId: desk, roleName: 'Front desk', owner: false, regional: false },
        { grantId: id(127), schoolId: west, roleId: id(128), roleName: 'Regional manager', owner: false, regional: true }] },
      { principalId: owner, name: 'Owner Sample', email: 'owner@example.invalid', grants: [{ grantId: id(129), schoolId: down, roleId: id(130), roleName: 'School Owner', owner: true, regional: false }] }],
    roles: [{ schoolId: down, roleId: desk, roleName: 'Front desk' }, { schoolId: west, roleId: coach, roleName: 'Coach' }],
    regions: [{ regionId: region, name: 'South Bay', version: 2, schoolIds: [down, west], managers: [{ managerId: mgr, principalId: ana }] }], ...over });
  const render = (over: Partial<React.ComponentProps<typeof OrganizationStaffView>> = {}) =>
    renderToStaticMarkup(<OrganizationStaffView t={t} read={{ state: 'READY', staff: staff() }} busy={false} {...over}/>);

  it('lists each person with their role at each location; only ordinary roles can be ended; owners cannot be added elsewhere', () => {
    const html = render();
    expect(html.match(/data-testid="organization-staff-person"/g)).toHaveLength(2);
    expect(html).toContain('Downtown: Front desk'); expect(html).toContain('Westside: ' + t('staffRegional')); expect(html).toContain('Downtown: ' + t('staffOwner'));
    expect(html.match(new RegExp(`>${t('staffEnd')}<`, 'g'))).toHaveLength(1);
    expect(html.match(new RegExp(`>${t('staffAddTo')}<`, 'g'))).toHaveLength(1);
    expect(html).toContain(t('staffInviteNote').replace('>', '&gt;'));
    expect(render({ read: { state: 'READY', staff: staff({ people: [] }) } })).toContain(t('staffNone'));
    expect(render({ read: { state: 'UNAVAILABLE' } })).toContain(t('staffUnavailable'));
  });

  it('shows regions with their locations and managers, and the region form with location checkboxes', () => {
    const html = render();
    expect(html).toContain('data-testid="organization-region"'); expect(html).toContain('Downtown, Westside'); expect(html).toContain(`${t('regionEndManager')}: Ana Sample`);
    const form = render({ initialRegion: regionFormFor(staff().regions[0]!) });
    expect(form).toContain('data-testid="organization-region-form"'); expect(form).toContain('value="South Bay"');
    expect(form.match(/type="checkbox" checked=""/g)).toHaveLength(2);
    expect(render({ read: { state: 'READY', staff: staff({ regions: [] }) } })).toContain(t('regionsNone'));
  });

  it('builds region commands and offers only roles a person does not hold there', () => {
    expect(regionCommand({ regionId: null, version: 1, name: ' Bay ', schoolIds: [west, down, west] })).toEqual({ operation: 'REGION_CREATE', name: 'Bay', schoolIds: [down, west].sort() });
    expect(regionCommand(regionFormFor(staff().regions[0]!))).toEqual({ operation: 'REGION_UPDATE', regionId: region, expectedVersion: 2, name: 'South Bay', schoolIds: [down, west].sort() });
    expect(regionCommand({ regionId: null, version: 1, name: '', schoolIds: [down] })).toBeNull();
    expect(regionCommand({ regionId: null, version: 1, name: 'Bay <b>', schoolIds: [down] })).toBeNull();
    expect(regionCommand({ regionId: null, version: 1, name: 'Bay', schoolIds: [] })).toBeNull();
    expect(assignableRoles(staff(), ana, down)).toEqual([]);
    expect(assignableRoles(staff(), ana, west).map((r) => r.roleId)).toEqual([coach]);
  });

  it('reads and commands through the staff route with its own command marker; a duplicate is EXISTS', async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { calls.push([url, init]);
      return init.method === 'POST' ? json({ data: { operation: 'END_GRANT', entityId: grant, staff: staff(), replayed: false } }) : json({ data: staff() }); }));
    expect((await organizationStaffApi.read(scope, signal(), () => true)).regions[0]!.name).toBe('South Bay');
    expect(calls[0]![0]).toBe(`/api/v1/organizations/${org}/schools/${down}/organization-crm/staff`);
    await organizationStaffApi.command(scope, { operation: 'END_GRANT', grantId: grant }, id(131), signal(), () => true);
    expect((calls[1]![1].headers as Record<string, string>)['X-HON-Human-Command']).toBe('organization-crm.staff');
    await expect(organizationStaffApi.command(scope, { operation: 'END_GRANT', grantId: 'nope' }, id(132), signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
    vi.stubGlobal('fetch', vi.fn(async () => json({ code: 'ORGANIZATION_CRM_STAFF_EXISTS' }, 409)));
    await expect(organizationStaffApi.command(scope, { operation: 'ASSIGN', principalId: ana, schoolId: west, roleId: coach }, id(133), signal(), () => true)).rejects.toMatchObject({ kind: 'EXISTS' });
  });
});

describe('Organization CRM staff SOPs (0751)', () => {
  const sopItemId = id(140), sopId = id(141);
  const sopItem = (over: Partial<OrganizationCrmSopItem> = {}): OrganizationCrmSopItem => ({
    itemId: sopItemId, kind: 'SOP', mode: 'LOCKED', status: 'ACTIVE', name: 'Opening the school', contentVersion: 3, revision: 4, sendToNewLocations: true,
    content: { title: 'Opening the school', category: 'Front desk', body: 'Unlock, lights, mats.' },
    deliveries: [{ schoolId: down, programId: null, membershipPlanId: null, agreementVersionId: null, curriculumId: null, sopId, brandingSchoolId: null, messageTemplateId: null, announcementId: null, socialPostId: null, creativeDesignId: null, aiTrainingItemId: null, aiSettingsSchoolId: null, leadFormId: null, monthlyGoalSchoolId: null, deliveredVersion: 3, localChanged: false, status: 'ACTIVE', state: 'CURRENT' }],
    ...over });
  const progress: OrganizationSopProgress = { sops: [{ itemId: sopItemId, name: 'Opening the school', contentVersion: 3, locations: [
    { schoolId: down, schoolName: 'Downtown', sopId, version: 3, deliveredVersion: 3, staffCount: 4, acknowledgedCount: 2,
      notAcknowledged: [{ principalId: id(142), name: 'Ana Sample' }, { principalId: id(143), name: 'Ben Sample' }] },
    { schoolId: west, schoolName: 'Westside', sopId: id(144), version: 3, deliveredVersion: 3, staffCount: 1, acknowledgedCount: 1, notAcknowledged: [] }] }] };

  it('lists SOP items with their category and offers the SOP editor, which is always Locked and sends to chosen locations', () => {
    const html = view({ read: { state: 'READY', crm: crm([sopItem()]) } });
    expect(html).toContain('data-testid="organization-sops"'); expect(html).toContain('data-testid="organization-sop"');
    expect(html).toContain('Front desk');
    const form = view({ read: { state: 'READY', crm: crm([]) }, initialSopEdit: { item: null } });
    expect(form).toContain('data-testid="organization-sop-form"');
    expect(form).not.toContain('STARTING_POINT');
    expect(form.match(/checked=""/g)).toHaveLength(4);
    const edit = view({ read: { state: 'READY', crm: crm([sopItem()]) }, initialSopEdit: { item: sopItem() } });
    expect(edit).toContain('value="Opening the school"'); expect(edit).toContain(t('sopUpdateNote'));
  });

  it('accepts only plain SOP content', () => {
    expect(sopContent({ title: ' Opening ', category: 'Desk', body: 'Text' })).toEqual({ title: 'Opening', category: 'Desk', body: 'Text' });
    expect(sopContent({ title: '', category: 'Desk', body: 'Text' })).toBeNull();
    expect(sopContent({ title: 'Opening', category: 'Desk', body: '' })).toBeNull();
  });

  it('shows who has not read the current version at each location', () => {
    const html = renderToStaticMarkup(<OrganizationSopProgressView t={t} read={{ state: 'READY', progress }}/>);
    expect(html).toContain(t('sopLocationCounts', { location: 'Downtown', read: 2, staff: 4 }));
    expect(html).toContain(t('sopNotYet', { names: 'Ana Sample, Ben Sample' }));
    expect(html).toContain('data-missing="0"');
    expect(renderToStaticMarkup(<OrganizationSopProgressView t={t} read={{ state: 'READY', progress: { sops: [] } }}/>)).toContain(t('sopsNone'));
    expect(renderToStaticMarkup(<OrganizationSopProgressView t={t} read={{ state: 'UNAVAILABLE' }}/>)).toContain(t('sopProgressUnavailable'));
  });

  it('reads group progress from the organization-crm sops route and refuses a bad shape', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push(url); return json({ data: progress }); }));
    expect((await organizationSopApi.progress(scope, signal(), () => true)).sops[0]!.locations[0]!.notAcknowledged).toHaveLength(2);
    expect(calls[0]).toBe(`/api/v1/organizations/${org}/schools/${down}/organization-crm/sops`);
    vi.stubGlobal('fetch', vi.fn(async () => json({ data: { sops: [{ itemId: 'x' }] } })));
    await expect(organizationSopApi.progress(scope, signal(), () => true)).rejects.toBeTruthy();
  });

  it('puts SOPs in the School CRM staff navigation', () => {
    expect(JSON.stringify(SCHOOL_SHELL_NAV)).toContain('"/staff/sops"');
  });
});

describe('Organization CRM brand kit, templates and announcements (0752)', () => {
  const none = { programId: null, membershipPlanId: null, agreementVersionId: null, curriculumId: null, sopId: null, brandingSchoolId: null, messageTemplateId: null, announcementId: null, socialPostId: null, creativeDesignId: null, aiTrainingItemId: null, aiSettingsSchoolId: null, leadFormId: null, monthlyGoalSchoolId: null };
  const brand = (over: Partial<OrganizationCrmBrandKitItem> = {}): OrganizationCrmBrandKitItem => ({ itemId: id(100), kind: 'BRAND_KIT', mode: 'LOCKED', status: 'ACTIVE',
    name: 'Brand kit', contentVersion: 1, revision: 1, sendToNewLocations: true, content: { logoUrl: 'https://example.test/logo.png', coverUrl: null, accentColor: '#c81e1e' },
    deliveries: [{ schoolId: down, ...none, brandingSchoolId: down, deliveredVersion: 1, localChanged: false, status: 'ACTIVE', state: 'CURRENT' }], ...over });
  const tpl = (over: Partial<OrganizationCrmTemplateItem> = {}): OrganizationCrmTemplateItem => ({ itemId: id(101), kind: 'MESSAGE_TEMPLATE', mode: 'STARTING_POINT', status: 'ACTIVE',
    name: 'Class reminder', contentVersion: 2, revision: 2, sendToNewLocations: true, content: { channel: 'SMS', name: 'Class reminder', emailSubject: null, body: 'Hi {{first_name}}, see you tonight.' },
    deliveries: [{ schoolId: down, ...none, messageTemplateId: id(111), deliveredVersion: 1, localChanged: true, status: 'ACTIVE', state: 'CHANGED_LOCALLY' }], ...over });
  const post = (over: Partial<OrganizationCrmAnnouncementItem> = {}): OrganizationCrmAnnouncementItem => ({ itemId: id(102), kind: 'ANNOUNCEMENT', mode: 'LOCKED', status: 'ACTIVE',
    name: 'Holiday hours', contentVersion: 1, revision: 1, sendToNewLocations: false, content: { title: 'Holiday hours', body: 'All locations close Dec 25.', phoneAlert: false },
    deliveries: [{ schoolId: down, ...none, announcementId: id(112), deliveredVersion: 1, localChanged: false, status: 'ACTIVE', state: 'CURRENT' }], ...over });

  it('shows the three sections; Add brand kit only while none is live; announcements have no Edit', () => {
    const html = view({ read: { state: 'READY', crm: crm([brand(), tpl(), post()]) } });
    for (const x of ['organization-brand-kits', 'organization-templates', 'organization-announcements', 'organization-brand-summary', 'organization-template-summary', 'organization-announcement-summary'])
      expect(html).toContain(`data-testid="${x}"`);
    expect(html).not.toContain(t('addBrandKit')); expect(html).toContain(t('addTemplate')); expect(html).toContain(t('addAnnouncement'));
    expect(html).toContain('All locations close Dec 25.');
    const empty = view({ read: { state: 'READY', crm: crm([item()]) } });
    expect(empty).toContain(t('addBrandKit')); expect(empty).toContain(t('brandKitNone'));
    expect(view({ read: { state: 'READY', crm: crm([brand({ status: 'STOPPED' })]) } })).toContain(t('addBrandKit'));
  });

  it('opens each editor: the brand kit and announcement are always Locked, a template chooses its mode', () => {
    const b = view({ read: { state: 'READY', crm: crm([item()]) }, initialBrandEdit: { item: null } });
    expect(b).toContain('data-testid="organization-brand-form"');
    const tp = view({ read: { state: 'READY', crm: crm([item()]) }, initialTemplateEdit: { item: null } });
    expect(tp).toContain('data-testid="organization-template-form"');
    const a = view({ read: { state: 'READY', crm: crm([item()]) }, initialAnnouncementEdit: true });
    expect(a).toContain('data-testid="organization-announcement-form"');
  });

  it('builds content from the forms and refuses what the server would refuse', () => {
    expect(brandContent(brandForm(brand()))).toEqual(brand().content);
    expect(brandContent({ logoUrl: ' ', coverUrl: '', accentColor: '#C81E1E' })).toEqual({ logoUrl: null, coverUrl: null, accentColor: '#c81e1e' });
    expect(brandContent({ logoUrl: '', coverUrl: '', accentColor: '' })).toBeNull();
    expect(brandContent({ logoUrl: 'http://example.test/x.png', coverUrl: '', accentColor: '' })).toBeNull();
    expect(templateContent(templateForm(tpl()))).toEqual(tpl().content);
    expect(templateContent({ ...templateForm(tpl()), channel: 'EMAIL', emailSubject: '' })).toBeNull();
    expect(templateContent({ ...templateForm(tpl()), body: 'x'.repeat(1001) })).toBeNull();
    expect(templateContent({ ...templateForm(tpl()), channel: 'EMAIL', emailSubject: 'Tonight' })?.emailSubject).toBe('Tonight');
    expect(announcementContent({ title: 'Holiday hours', body: 'Closed.', phoneAlert: true })).toEqual({ title: 'Holiday hours', body: 'Closed.', phoneAlert: true });
    expect(announcementContent({ title: '', body: 'Closed.', phoneAlert: false })).toBeNull();
  });

  it('School CRM reads what came from the organization and takes a template update with its own command marker', async () => {
    const f = vi.fn(async () => json({ data: { branding: { itemId: id(100), mode: 'LOCKED' }, announcements: [{ announcementId: id(112), itemId: id(102) }], posts: [], designs: [],
      templates: [{ templateId: id(111), itemId: id(101), mode: 'STARTING_POINT', deliveredVersion: 1, latestVersion: 2, localChanged: true, newerVersion: true }] } }));
    vi.stubGlobal('fetch', f);
    const m = await schoolOrganizationMarketingApi.read(scope, signal(), () => true);
    expect(m.branding?.mode).toBe('LOCKED'); expect(m.templates[0]!.newerVersion).toBe(true); expect(m.announcements).toHaveLength(1);
    expect(String((f.mock.calls[0] as unknown as [string])[0])).toBe(`/api/v1/organizations/${org}/schools/${down}/organization-marketing`);
    const g = vi.fn(async () => json({ data: { schoolId: down, result: 'UPDATED', messageTemplateId: id(111) } })); vi.stubGlobal('fetch', g);
    await schoolOrganizationMarketingApi.takeUpdate(scope, id(111), key, signal(), () => true);
    const [path, init] = g.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe(`/api/v1/organizations/${org}/schools/${down}/organization-marketing/templates/${id(111)}/take-update`);
    expect((init.headers as Record<string, string>)['X-HON-Human-Command']).toBe('organization-crm.message-template.take-update');
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { code: 'FORBIDDEN' } }, 403)));
    expect(await readOrganizationMarketing(scope, signal())).toEqual({ branding: null, templates: [], announcements: [], posts: [], designs: [] });
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { code: 'X' } }, 503)));
    expect(await readOrganizationMarketing(scope, signal())).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => json({ data: { branding: { itemId: id(100), mode: 'STARTING_POINT' }, templates: [], announcements: [], posts: [], designs: [] } })));
    expect(await readOrganizationMarketing(scope, signal())).toBeNull();
  });

  it('the School CRM announcements page marks posts that came from the organization', () => {
    const src = readFileSync('src/components/school-announcements/staff-school-announcements.tsx', 'utf8');
    expect(src).toContain('readOrganizationMarketing'); expect(src).toContain('data-announcement-organization');
  });
});

describe('Organization CRM social posts and designs (0753)', () => {
  const none = { programId: null, membershipPlanId: null, agreementVersionId: null, curriculumId: null, sopId: null, brandingSchoolId: null, messageTemplateId: null, announcementId: null, socialPostId: null, creativeDesignId: null, aiTrainingItemId: null, aiSettingsSchoolId: null, leadFormId: null, monthlyGoalSchoolId: null };
  const social = (over: Partial<OrganizationCrmSocialPostItem> = {}): OrganizationCrmSocialPostItem => ({ itemId: id(120), kind: 'SOCIAL_POST', mode: 'STARTING_POINT', status: 'ACTIVE',
    name: 'Free trial week', contentVersion: 1, revision: 1, sendToNewLocations: false,
    content: { text: 'Free trial week at every location!', linkUrl: 'https://example.test/trial', publish: 'LOCATION_APPROVES', suggestedBoost: { budgetCents: 5000, days: 7 } },
    deliveries: [{ schoolId: down, ...none, socialPostId: id(121), deliveredVersion: 1, localChanged: false, status: 'ACTIVE', state: 'CURRENT' }], ...over });
  const design = (over: Partial<OrganizationCrmDesignItem> = {}): OrganizationCrmDesignItem => ({ itemId: id(130), kind: 'CREATIVE_DESIGN', mode: 'STARTING_POINT', status: 'ACTIVE',
    name: 'Summer camp flyer', contentVersion: 1, revision: 1, sendToNewLocations: true,
    content: { sourceSchoolId: down, sourceDesignId: id(131), name: 'Summer camp flyer', sizeCode: 'FLYER_LETTER', photoCount: 2 },
    deliveries: [{ schoolId: west, ...none, creativeDesignId: id(132), deliveredVersion: 1, localChanged: false, status: 'ACTIVE', state: 'CURRENT' }], ...over });

  it('shows both sections with summaries; a post has no Edit, a design has Copy again', () => {
    const html = view({ read: { state: 'READY', crm: crm([social(), design()]) }, sourceDesigns: [], sourceSchoolId: down });
    for (const x of ['organization-social-posts', 'organization-designs', 'organization-social-post-summary', 'organization-design-summary'])
      expect(html).toContain(`data-testid="${x}"`);
    expect(html).toContain('Free trial week at every location!');
    expect(html).toContain(t('socialBoostSummary', { amount: '$50', days: 7 }));
    expect(html).not.toContain(`aria-label="${t('edit')}: Free trial week"`);
    expect(html).toContain(`aria-label="${t('designRefresh')}: Summer camp flyer"`);
    const empty = view({ read: { state: 'READY', crm: crm([item()]) } });
    expect(empty).toContain(t('socialPostsNone')); expect(empty).toContain(t('designsNone'));
  });

  it('Add design waits for this location\'s designs; the forms open with every other location chosen', () => {
    expect(view({ read: { state: 'READY', crm: crm([item()]) }, sourceDesigns: null, sourceSchoolId: down })).toMatch(new RegExp(`disabled=""[^>]*>${t('addDesign')}`));
    const sp = view({ read: { state: 'READY', crm: crm([item()]) }, initialSocialEdit: true });
    expect(sp).toContain('data-testid="organization-social-post-form"');
    expect(sp).toMatch(/<input[^>]*value="LOCATION_APPROVES"[^>]*checked=""|<input[^>]*checked=""[^>]*value="LOCATION_APPROVES"/);
    const d = view({ read: { state: 'READY', crm: crm([item()]) }, initialDesignEdit: true, sourceSchoolId: down, sourceDesigns: [{ designId: id(131), name: 'Summer camp flyer' }] });
    expect(d).toContain('data-testid="organization-design-form"'); expect(d).toContain('Summer camp flyer');
    const noSources = view({ read: { state: 'READY', crm: crm([item()]) }, initialDesignEdit: true, sourceSchoolId: down, sourceDesigns: [] });
    expect(noSources).toContain(t('designSourceNone'));
  });

  it('builds post content the way the server checks it', () => {
    const f = { ...emptySocialPostForm(), text: 'Open house Saturday', linkUrl: ' https://example.test/open ', boost: true, boostDollars: '25.50', boostDays: '5' };
    expect(socialPostContent(f)).toEqual({ text: 'Open house Saturday', linkUrl: 'https://example.test/open', publish: 'LOCATION_APPROVES', suggestedBoost: { budgetCents: 2550, days: 5 } });
    expect(socialPostContent({ ...f, boost: false, linkUrl: '' })).toEqual({ text: 'Open house Saturday', linkUrl: null, publish: 'LOCATION_APPROVES', suggestedBoost: null });
    expect(socialPostContent({ ...f, boostDollars: 'abc' })).toBeNull();
    expect(socialPostContent({ ...f, boostDays: '40' })).toBeNull();
    expect(socialPostContent({ ...f, text: '' })).toBeNull();
    expect(socialPostContent({ ...f, linkUrl: 'http://example.test' })).toBeNull();
    expect(money(5000)).toBe('$50'); expect(money(2550)).toBe('$25.50');
  });

  it('School CRM marks designs from the organization and offers Take update through the design route', async () => {
    const src = readFileSync('src/components/design-editor/designs.tsx', 'utf8');
    expect(src).toContain('readOrganizationMarketing'); expect(src).toContain('data-testid="design-organization"'); expect(src).toContain("org?.mode === 'LOCKED' ? null");
    const f = vi.fn(async () => json({ data: { schoolId: down, result: 'UPDATED', creativeDesignId: id(132) } }));
    vi.stubGlobal('fetch', f);
    await schoolOrganizationMarketingApi.takeDesignUpdate(scope, id(132), key, signal(), () => true);
    const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe(`/api/v1/organizations/${org}/schools/${down}/organization-marketing/designs/${id(132)}/take-update`);
    expect(new Headers(init.headers).get('X-HON-Human-Command')).toBe('organization-crm.creative-design.take-update');
  });
});

describe('Organization CRM AI team and lead forms (0754)', () => {
  const none = { programId: null, membershipPlanId: null, agreementVersionId: null, curriculumId: null, sopId: null, brandingSchoolId: null, messageTemplateId: null, announcementId: null, socialPostId: null, creativeDesignId: null, aiTrainingItemId: null, aiSettingsSchoolId: null, leadFormId: null, monthlyGoalSchoolId: null };
  const card = (over: Partial<OrganizationCrmAiTrainingItem> = {}): OrganizationCrmAiTrainingItem => ({ itemId: id(140), kind: 'AI_TRAINING', mode: 'LOCKED', status: 'ACTIVE',
    name: 'Trial class', contentVersion: 1, revision: 1, sendToNewLocations: true,
    content: { kind: 'FAQ', title: 'Trial class', question: 'Do you offer a free trial?', body: 'Yes, your first class is free.', staffNote: null },
    deliveries: [{ schoolId: down, ...none, aiTrainingItemId: id(141), deliveredVersion: 1, localChanged: false, status: 'ACTIVE', state: 'CURRENT' }], ...over });
  const rules = (over: Partial<OrganizationCrmAiSettingsItem> = {}): OrganizationCrmAiSettingsItem => ({ itemId: id(150), kind: 'AI_REPLY_SETTINGS', mode: 'STARTING_POINT', status: 'ACTIVE',
    name: 'AI reply rules', contentVersion: 1, revision: 1, sendToNewLocations: true,
    content: { handoffWords: ['human', 'refund'], afterHoursText: 'We reply in the morning.', smsMaxChars: 500, chatMaxChars: 900, languages: ['en', 'es'] },
    deliveries: [{ schoolId: down, ...none, aiSettingsSchoolId: down, deliveredVersion: 1, localChanged: false, status: 'ACTIVE', state: 'CURRENT' }], ...over });
  const leadForm = (over: Partial<OrganizationCrmLeadFormItem> = {}): OrganizationCrmLeadFormItem => ({ itemId: id(160), kind: 'LEAD_FORM', mode: 'STARTING_POINT', status: 'ACTIVE',
    name: 'Free trial sign-up', contentVersion: 1, revision: 1, sendToNewLocations: false,
    content: { title: 'Free trial sign-up', description: 'Book a free class.', optionalFields: ['ageBand'] },
    deliveries: [{ schoolId: down, ...none, leadFormId: id(161), deliveredVersion: 1, localChanged: false, status: 'ACTIVE', state: 'CURRENT' }], ...over });

  it('shows the AI team and lead form sections; cards and rules can be edited, lead forms cannot; one live set of rules hides Add', () => {
    const html = view({ read: { state: 'READY', crm: crm([card(), rules(), leadForm()]) } });
    for (const x of ['organization-ai-team', 'organization-lead-forms', 'organization-ai-training-summary', 'organization-ai-settings-summary', 'organization-lead-form-summary'])
      expect(html).toContain(`data-testid="${x}"`);
    expect(html).toContain('Do you offer a free trial?');
    expect(html).toContain(t('aiSettingsSummary', { words: 'human, refund', sms: 500, chat: 900, languages: 'en, es' }));
    expect(html).toContain(`aria-label="${t('edit')}: Trial class"`);
    expect(html).toContain(`aria-label="${t('edit')}: AI reply rules"`);
    expect(html).not.toContain(`aria-label="${t('edit')}: Free trial sign-up"`);
    expect(html).not.toContain(`>${t('addAiSettings')}<`);
    const empty = view({ read: { state: 'READY', crm: crm([item()]) } });
    for (const k of ['aiTrainingNone', 'aiSettingsNone', 'leadFormsNone', 'addAiSettings', 'addAiTraining', 'addLeadForm'] as const) expect(empty).toContain(t(k));
  });

  it('opens each form: new cards default to Locked, new rules to Starting point, both note that AI stays off', () => {
    const c = view({ read: { state: 'READY', crm: crm([item()]) }, initialAiTrainingEdit: { item: null } });
    expect(c).toContain('data-testid="organization-ai-training-form"');
    expect(c).toMatch(/name="ai-training-mode" checked="" value="LOCKED"/);
    const r = view({ read: { state: 'READY', crm: crm([item()]) }, initialAiSettingsEdit: { item: null } });
    expect(r).toContain('data-testid="organization-ai-settings-form"'); expect(r).toContain(t('aiSettingsNote'));
    expect(r).toMatch(/name="ai-settings-mode" checked="" value="STARTING_POINT"/);
    const editing = view({ read: { state: 'READY', crm: crm([card()]) }, initialAiTrainingEdit: { item: card() } });
    expect(editing).not.toContain('name="ai-training-mode"');
    const l = view({ read: { state: 'READY', crm: crm([item()]) }, initialLeadFormEdit: true });
    expect(l).toContain('data-testid="organization-lead-form-form"'); expect(l).toContain(t('leadFormNote'));
  });

  it('builds card, rules and form content the way the server checks it', () => {
    const f = { ...aiTrainingForm(null), title: ' Parking ', question: 'Where do I park?', body: 'Behind the building.', staffNote: 'ignored' };
    expect(aiTrainingContent(f)).toEqual({ kind: 'FAQ', title: 'Parking', question: 'Where do I park?', body: 'Behind the building.', staffNote: null });
    expect(aiTrainingContent({ ...f, kind: 'INSTRUCTION' })).toEqual({ kind: 'INSTRUCTION', title: 'Parking', question: null, body: 'Behind the building.', staffNote: null });
    expect(aiTrainingContent({ ...f, kind: 'COACHING', staffNote: 'Offer a tour' })?.staffNote).toBe('Offer a tour');
    expect(aiTrainingContent({ ...f, question: '' })).toBeNull();
    expect(aiTrainingContent({ ...f, body: '   ' })).toBeNull();
    expect(aiTrainingForm(card()).question).toBe('Do you offer a free trial?');
    const r = { ...aiSettingsForm(null), handoffWords: 'Human, MANAGER, human', afterHoursText: '  ', languages: ['es', 'en'] };
    expect(aiSettingsContent(r)).toEqual({ handoffWords: ['human', 'manager'], afterHoursText: null, smsMaxChars: 500, chatMaxChars: 900, languages: ['en', 'es'] });
    expect(aiSettingsContent({ ...r, smsMaxChars: '100' })).toBeNull();
    expect(aiSettingsContent({ ...r, chatMaxChars: '2000' })).toBeNull();
    expect(aiSettingsContent({ ...r, languages: [] })).toBeNull();
    expect(aiSettingsContent({ ...r, handoffWords: 'call me!' })).toBeNull();
    expect(aiSettingsForm(rules()).handoffWords).toBe('human, refund');
    const lf = { ...emptyLeadFormForm(), title: ' Trial ', description: ' Free class ', optionalFields: ['preferredTime', 'ageBand'] };
    expect(leadFormContent(lf)).toEqual({ title: 'Trial', description: 'Free class', optionalFields: ['ageBand', 'preferredTime'] });
    expect(leadFormContent({ ...lf, title: '' })).toBeNull();
    expect(leadFormContent({ ...lf, title: '=cmd' })).toBeNull();
  });

  it('names the new skip reasons in every language', () => {
    for (const lang of ['en', 'ko', 'es']) for (const r of ['AI_ITEM_DELETED', 'AI_LIBRARY_FULL', 'AI_SETTINGS_BELONG_TO_ANOTHER_ITEM', 'NO_PIPELINE', 'FORM_LIMIT'])
      expect(organizationCrmText(lang, `reason${r}` as never)).not.toBe(organizationCrmText('en', 'title'));
    expect(resultLines(t, crm([]), { operation: 'CREATE', item: card(), locations: [{ schoolId: down, result: 'SKIPPED', reason: 'NO_PIPELINE' }], replayed: false }))
      .toEqual([`Downtown: ${t('resultSKIPPED')} (${t('reasonNO_PIPELINE')})`]);
  });

  it('School CRM reads what the organization sent and takes an update through the AI route', async () => {
    const data = { settings: { itemId: id(150), mode: 'LOCKED', localChanged: false, newerVersion: false },
      trainingItems: [{ trainingItemId: id(141), itemId: id(140), mode: 'STARTING_POINT', deliveredVersion: 1, latestVersion: 2, localChanged: true, newerVersion: true }],
      leadForms: [{ formId: id(161), itemId: id(160) }] };
    const f = vi.fn(async () => json({ data }));
    vi.stubGlobal('fetch', f);
    expect((await readOrganizationAi(scope, signal()))?.trainingItems[0]?.newerVersion).toBe(true);
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe(`/api/v1/organizations/${org}/schools/${down}/organization-ai`);
    vi.stubGlobal('fetch', vi.fn(async () => json({ code: 'ORGANIZATION_CRM_FORBIDDEN' }, 403)));
    expect(await readOrganizationAi(scope, signal())).toEqual(NO_ORGANIZATION_AI);
    vi.stubGlobal('fetch', vi.fn(async () => json({ data: { ...data, extra: 1 } })));
    expect(await readOrganizationAi(scope, signal())).toBeNull();
    const take = vi.fn(async () => json({ data: { schoolId: down, result: 'UPDATED', aiTrainingItemId: id(141) } }));
    vi.stubGlobal('fetch', take);
    expect((await schoolOrganizationAiApi.takeUpdate(scope, id(140), key, signal(), () => true)).aiTrainingItemId).toBe(id(141));
    const [path, init] = take.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe(`/api/v1/organizations/${org}/schools/${down}/organization-ai/items/${id(140)}/take-update`);
    expect(new Headers(init.headers).get('X-HON-Human-Command')).toBe('organization-crm.ai.take-update');
    const train = readFileSync('src/components/conversation-ai/train-ai.tsx', 'utf8');
    expect(train).toContain('readOrganizationAi'); expect(train).toContain("disabled={locked || fixed}"); expect(train).toContain('{canConfigure && !fixed && <>');
    expect(train).toContain('disabled={rulesLocked}');
    expect(readFileSync('src/components/public-form-workbench.tsx', 'utf8')).toContain("' · From your organization'");
  });
});

describe('Organization CRM move a student (0755)', () => {
  const locations = [{ schoolId: down, name: 'Downtown', timezone: 'America/Los_Angeles' }, { schoolId: west, name: 'Westside', timezone: 'America/Los_Angeles' }];
  const summary = { attendance: { classes: 12, first: '2026-01-05', last: '2026-11-30' }, belts: [{ program: 'Kids Karate', belt: 'Yellow', on: '2026-06-01' }],
    achievements: [{ name: 'Perfect month', on: '2026-03-31' }], memberships: [{ planCode: 'KIDS-UNL', state: 'ACTIVE', endsOn: '2027-11-01' }],
    beltsMoved: [{ program: 'Kids Karate', belt: 'Yellow', result: 'MOVED' as const }, { program: 'Weapons', belt: 'Bo staff', result: 'NOT_MATCHED' as const }] };
  const moved = { transferId: id(201), fromSchoolId: down, toSchoolId: west, fromStudentProfileId: id(202), toStudentProfileId: id(203), studentName: 'Mia Lopez',
    membership: 'KEEP' as const, summary, createdAt: '2026-12-06T05:00:00.123+00:00' };
  const input = { fromSchoolId: down, studentProfileId: id(202), toSchoolId: west, membership: 'KEEP' as const };
  const view = (over: Partial<React.ComponentProps<typeof OrganizationTransfersView>> = {}) => renderToStaticMarkup(<OrganizationTransfersView t={t} locations={locations}
    read={{ state: 'READY', transfers: [moved] }} students={{ state: 'IDLE' }} busy={false} {...over}/>);

  it('builds the move only when both locations differ and a student and membership choice are picked', () => {
    expect(transferInput(EMPTY_TRANSFER_FORM)).toBeNull();
    expect(transferInput({ fromSchoolId: down, toSchoolId: down, text: '', studentProfileId: id(202), membership: 'KEEP' })).toBeNull();
    expect(transferInput({ fromSchoolId: down, toSchoolId: west, text: '', studentProfileId: id(202), membership: '' })).toBeNull();
    expect(transferInput({ fromSchoolId: down, toSchoolId: west, text: 'mia', studentProfileId: id(202), membership: 'KEEP' })).toEqual(input);
  });

  it('lists moves with the membership note, classes, belts that moved and belts to set by hand', () => {
    const where = (s: string) => locations.find((l) => l.schoolId === s)?.name ?? '';
    expect(transferLines(t, moved, where)).toEqual(['Membership kept at Downtown: KIDS-UNL', '12 classes (2026-01-05 to 2026-11-30)', 'Kids Karate: Yellow',
      'Set these belts by hand at Westside: Weapons Bo staff', 'Perfect month (2026-03-31)']);
    expect(transferLines(t, { ...moved, membership: 'START_NEW', summary: { ...summary, attendance: { classes: 0, first: null, last: null } } }, where).slice(0, 2))
      .toEqual(['Start a membership at Westside', 'No classes recorded']);
    const html = view();
    expect(html).toContain('Move a student'); expect(html).toContain('Mia Lopez: Downtown to Westside, 2026-12-06');
    expect(html).toContain('HON never cancels, refunds or charges as part of a move.');
    expect(view({ read: { state: 'READY', transfers: [] } })).toContain('No students moved yet.');
    expect(view({ read: { state: 'UNAVAILABLE' } })).toContain('Moves could not load.');
  });

  it('offers the found students and both membership choices once a source and target are chosen', () => {
    const html = view({ initialForm: { fromSchoolId: down, toSchoolId: west, text: 'mia', studentProfileId: id(202), membership: 'START_NEW' },
      students: { state: 'READY', search: { schoolId: down, students: [{ studentProfileId: id(202), name: 'Mia Lopez' }] } } });
    expect(html).toContain('Move Mia Lopez to Westside');
    expect(html).toContain('Keep the membership where it is (billed by Downtown until staff end or change it there)');
    expect(html).toContain('Start a new membership at Westside (end the old one at Downtown yourself)');
    const toSelect = html.slice(html.indexOf('>To<'), html.indexOf('</select>', html.indexOf('>To<')));
    expect(toSelect).toContain('Westside'); expect(toSelect).not.toContain('>Downtown<');
    expect(view({ initialForm: { ...EMPTY_TRANSFER_FORM, fromSchoolId: down }, students: { state: 'READY', search: { schoolId: down, students: [] } } })).toContain('No active students match.');
  });

  it('reads cleanly before anything is chosen: no "…" gaps, styled fields, and an off Move button (QA O2)', () => {
    const html = view({ initialForm: EMPTY_TRANSFER_FORM });
    expect(html).not.toMatch(/ … | …\)|>… /);
    expect(html).toContain('Keep the membership at the current location');
    expect(html).toContain('Start a new membership at the new location');
    expect(html).toMatch(/<button type="button" class="[^"]*" disabled="">Move student<\/button>/);
    expect((html.match(/<label class="_field_[^"]*"/g) ?? []).length).toBeGreaterThanOrEqual(3);
    for (const lang of ['ko', 'es']) for (const k of ['transferKeepAny', 'transferStartNewAny', 'transferGoEmpty', 'transferChoose'] as const)
      expect(organizationCrmText(lang, k)).not.toBe(organizationCrmText('en', k));
  });

  it('sends the search without a key, the move with its own key and command, and reads both lists', async () => {
    const f = vi.fn(async () => json({ data: { schoolId: down, students: [{ studentProfileId: id(202), name: 'Mia Lopez' }] } }));
    vi.stubGlobal('fetch', f);
    expect((await organizationTransfersApi.students(scope, down, 'mia', signal(), () => true)).students[0]?.name).toBe('Mia Lopez');
    let [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe(`/api/v1/organizations/${org}/schools/${down}/organization-crm/transfers/students`);
    expect(new Headers(init.headers).get('X-HON-Human-Command')).toBe('organization-crm.student.search');
    expect(new Headers(init.headers).get('Idempotency-Key')).toBeNull();
    const move = vi.fn(async () => json({ data: { transfer: moved, replayed: false } }));
    vi.stubGlobal('fetch', move);
    expect((await organizationTransfersApi.transfer(scope, input, key, signal(), () => true)).transfer.studentName).toBe('Mia Lopez');
    [path, init] = move.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe(`/api/v1/organizations/${org}/schools/${down}/organization-crm/transfers`);
    expect(new Headers(init.headers).get('X-HON-Human-Command')).toBe('organization-crm.student.transfer');
    expect(new Headers(init.headers).get('Idempotency-Key')).toBe(key);
    expect(JSON.parse(String(init.body))).toEqual(input);
    vi.stubGlobal('fetch', vi.fn(async () => json({ data: { transfer: { ...moved, membership: 'START_NEW' }, replayed: false } })));
    await expect(organizationTransfersApi.transfer(scope, input, key, signal(), () => true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
    await expect(organizationTransfersApi.transfer(scope, { ...input, toSchoolId: down }, key, signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
    expect(organizationCrmErrorKind(409, 'ORGANIZATION_CRM_TRANSFER_EXISTS')).toBe('EXISTS');
    expect(organizationCrmErrorKind(409, 'ORGANIZATION_CRM_TRANSFER_UNAVAILABLE')).toBe('IN_USE');
    const school = vi.fn(async () => json({ data: { transfers: [moved], locations: [{ schoolId: west, name: 'Westside' }] } }));
    vi.stubGlobal('fetch', school);
    expect((await schoolStudentTransfersApi.read(scope, signal(), () => true)).locations[0]?.name).toBe('Westside');
    expect((school.mock.calls[0] as unknown as [string])[0]).toBe(`/api/v1/organizations/${org}/schools/${down}/student-transfers`);
  });

  it('School CRM shows moves on a Students tab, in every language', () => {
    const html = renderToStaticMarkup(<SchoolStudentTransfersView t={t} read={{ state: 'READY', moved: { transfers: [moved], locations: [{ schoolId: down, name: 'Downtown' }, { schoolId: west, name: 'Westside' }] } }}/>);
    expect(html).toContain('Moved students'); expect(html).toContain('Mia Lopez: Downtown to Westside');
    const students = SCHOOL_SHELL_NAV.find((n) => n.key === 'students');
    expect(students?.routes.some((r) => r.href === '/staff/people/moved')).toBe(true);
    for (const lang of ['ko', 'es']) for (const k of ['transfers', 'transferKeep', 'transferBillingNote', 'movedTitle', 'transferErrIN_USE'] as const)
      expect(organizationCrmText(lang, k, { from: 'A', to: 'B' })).not.toBe(organizationCrmText('en', k, { from: 'A', to: 'B' }));
    expect(readFileSync('public/manus-routes.json', 'utf8')).toContain('"/staff/people/moved"');
  });
});

describe('Organization CRM as its own CRM (owner 2026-12-09)', () => {
  it('each area page shows only its own sections', () => {
    const programs = view({ area: 'programs' });
    expect(programs).toContain('data-testid="organization-programs"');
    expect(programs).toContain('data-testid="organization-plans"');
    expect(programs).toContain('data-testid="organization-rank-charts"');
    expect(programs).not.toContain('data-testid="organization-sops"');
    expect(programs).not.toContain('data-testid="organization-templates"');
    expect(programs).toMatch(/<h1[^>]*>Programs, memberships and belts<\/h1>/);
    const policies = view({ area: 'policies', staffSlot: <p>staff-slot</p>, transferSlot: <p>transfer-slot</p> });
    expect(policies).toContain('data-testid="organization-agreements"');
    expect(policies).toContain('data-testid="organization-sops"');
    expect(policies).not.toContain('staff-slot');
    expect(policies).not.toContain('transfer-slot');
    expect(view({ area: 'staff', staffSlot: <p>staff-slot</p> })).toContain('staff-slot');
    expect(view({ area: 'people', transferSlot: <p>transfer-slot</p> })).toContain('transfer-slot');
    const marketing = view({ area: 'marketing' });
    for (const tid of ['brand-kits', 'templates', 'announcements', 'social-posts', 'designs', 'lead-forms']) expect(marketing).toContain(`data-testid="organization-${tid}"`);
    expect(marketing).not.toContain('data-testid="organization-ai-team"');
    expect(view({ area: 'ai' })).toContain('data-testid="organization-ai-team"');
    const dashboard = view({ area: 'dashboard', dashboardSlot: <p>dash-slot</p> });
    expect(dashboard).toContain('dash-slot');
    expect(dashboard).toContain('data-testid="organization-monthly-goals"');
    expect(dashboard).not.toContain('data-testid="organization-programs"');
    // No area: the whole library on one page, as before.
    expect(view()).toContain('data-testid="organization-lead-forms"');
  });

  it('the Locations page opens each location in its School CRM', () => {
    const html = view({ area: 'locations' });
    expect(html).toContain(`href="/staff/dashboard?organizationId=${org}&amp;schoolId=${west}"`);
    expect(html).toContain('HON HQ adds new locations');
  });

  it('lists what needs attention: locations behind or changed, and staff who have not read an SOP', () => {
    const waiting = item({ deliveries: [{ ...item().deliveries[0]!, state: 'NEWER_VERSION_WAITING' }, item().deliveries[1]!] });
    const sops: OrganizationSopProgress = { sops: [{ itemId: id(70), name: 'Opening checklist', contentVersion: 2, locations: [
      { schoolId: north, schoolName: 'Northside', sopId: id(71), version: 2, deliveredVersion: 2, staffCount: 3, acknowledgedCount: 1, notAcknowledged: [{ principalId: id(72), name: 'A' }, { principalId: id(73), name: 'B' }] },
      { schoolId: down, schoolName: 'Downtown', sopId: id(74), version: 2, deliveredVersion: 2, staffCount: 1, acknowledgedCount: 1, notAcknowledged: [] }] }] };
    const todos = organizationTodos(t, crm([waiting, item({ itemId: id(51), status: 'STOPPED' })]), sops);
    expect(todos.map((x) => x.text)).toEqual([
      'Downtown has not taken the newest "Little Dragons" yet', 'Westside changed "Little Dragons" on its own', '2 staff at Northside have not read "Opening checklist"']);
    expect(todos.map((x) => x.href)).toEqual(['/staff/organization/programs', '/staff/organization/programs', '/staff/organization/policies']);
    expect(organizationTodos(t, crm([item({ deliveries: [] })]), null)).toEqual([]);
    expect(Object.values(KIND_AREA).every((a) => typeof a === 'string')).toBe(true);
  });

  it('shows every location side by side for this month with a total row', () => {
    const period = (month: string, active: number, net: number) => ({ month, from: `${month}-01`, to: `${month}-28`, partial: false,
      attendance: { classesHeld: 4, checkIns: 10, absences: 0, studentsAttended: 5 }, enrollment: { newLeads: 2, leadsWon: 1, newMemberships: 1 },
      retention: { activeAtStart: active, activeAtEnd: active, ended: 0, retainedFromStart: active },
      revenue: [{ currency: 'USD', billedMinor: 0, recordedPaymentsMinor: net, onlinePaymentsMinor: 0, refundsMinor: 0 }] });
    const read = { organizationId: org, months: 3, generatedAt: '2026-12-09T00:00:00Z', locations: [
      { schoolId: down, schoolName: 'Downtown', timezone: 'America/Los_Angeles', cancelledWithoutDate: 0, periods: [period('2026-10', 1, 0), period('2026-11', 30, 100000), period('2026-12', 32, 50000)] },
      { schoolId: west, schoolName: 'Westside', timezone: 'America/Los_Angeles', cancelledWithoutDate: 0, periods: [period('2026-10', 1, 0), period('2026-11', 20, 80000), period('2026-12', 21, 25000)] }] };
    const html = renderToStaticMarkup(<LocationsSideBySide t={t} report={{ state: 'READY', read }} language="en"/>);
    expect(html).toContain('Dec 2026 so far');
    expect(html).toContain(`href="/staff/dashboard?organizationId=${org}&amp;schoolId=${down}"`);
    expect(html).toContain('<td>53</td>');
    expect(html).toContain('$750.00');
    expect(html).toContain('$1,800.00');
    expect(renderToStaticMarkup(<LocationsSideBySide t={t} report={{ state: 'DENIED' }} language="en"/>)).toContain('cannot see reports');
  });
});

describe('Organization CRM people and leads across locations (0772)', () => {
  const person = { personId: id(90), schoolId: west, schoolName: 'Westside', givenName: 'Mia', familyName: 'Lopez', email: 'mia@example.com', phoneE164: null, student: true, guardian: true, lead: false };
  const lead = { leadId: id(91), schoolId: north, schoolName: 'Northside', givenName: 'Ana', familyName: 'Kim', email: null, phoneE164: '+15555550101', nextFollowUpAt: null, createdAt: '2026-12-09T03:00:00.000Z' };
  const search = { people: [person], leads: [lead], leadCounts: [{ schoolId: north, schoolName: 'Northside', open: 1 }] };
  it('lists people at every location, each opening its own location, and open leads with counts', async () => {
    const { OrganizationPeopleView, personHref, leadHref } = await import('../src/components/organization-crm/people');
    const html = renderToStaticMarkup(<OrganizationPeopleView t={t} organizationId={org} read={{ state: 'READY', search }} text="" tab="PEOPLE" language="en"/>);
    expect(html).toContain(`href="/staff/people?organizationId=${org}&amp;schoolId=${west}&amp;person=${id(90)}"`);
    expect(html).toContain('Student · Parent');
    expect(html).toContain('Westside');
    const leads = renderToStaticMarkup(<OrganizationPeopleView t={t} organizationId={org} read={{ state: 'READY', search }} text="" tab="LEADS" language="en"/>);
    expect(leads).toContain('Northside: 1 open');
    expect(leads).toContain(`href="/staff/crm?organizationId=${org}&amp;schoolId=${north}"`);
    expect(leads).toContain('Not set');
    expect(personHref(org, { schoolId: 'x', personId: id(90) })).toBeNull();
    expect(leadHref('bad', { schoolId: north })).toBeNull();
    expect(renderToStaticMarkup(<OrganizationPeopleView t={t} organizationId={org} read={{ state: 'UNAVAILABLE' }} text="" tab="PEOPLE" language="en"/>)).toContain('could not be loaded');
  });
  it('sends one closed read as its own command and verifies the answer', async () => {
    const { organizationPeopleApi } = await import('../src/components/organization-crm/http');
    const fetchMock = vi.fn(async () => json({ data: search, meta: { requestId: id(99) } }));
    vi.stubGlobal('fetch', fetchMock);
    const out = await organizationPeopleApi.search(scope, ' mia ', signal(), () => true);
    expect(out.people[0]!.personId).toBe(id(90));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/organizations/${org}/schools/${down}/organization-crm/people/search`);
    expect(JSON.parse(String(init.body))).toEqual({ text: 'mia' });
    expect((init.headers as Record<string, string>)['X-HON-Human-Command'] ?? new Headers(init.headers).get('X-HON-Human-Command')).toBe('organization-crm.people.search');
    vi.stubGlobal('fetch', vi.fn(async () => json({ data: { ...search, extra: 1 }, meta: {} })));
    await expect(organizationPeopleApi.search(scope, '', signal(), () => true)).rejects.toBeTruthy();
    await expect(organizationPeopleApi.search(scope, 'x'.repeat(81), signal(), () => true)).rejects.toBeTruthy();
  });
  it('the people and leads pages show the search; other pages do not', () => {
    expect(view({ area: 'leads', peopleSlot: <p>people-slot</p> })).toContain('people-slot');
    expect(view({ area: 'people', peopleSlot: <p>people-slot</p> })).toContain('people-slot');
    expect(view({ area: 'programs', peopleSlot: <p>people-slot</p> })).not.toContain('people-slot');
  });
});

describe('Organization CRM calendar across locations (0773)', () => {
  const s = (n: number, over: Record<string, unknown> = {}) => ({ sessionId: id(n), kind: 'CLASS', status: 'SCHEDULED', name: 'Little Tigers', programName: 'Kids', room: 'Mat 1',
    startsAt: '2026-12-08T01:00:00.000Z', endsAt: '2026-12-08T01:45:00.000Z', instructor: 'Sam Lee', booked: 8, attended: 0, ...over });
  const calendar = { from: '2026-12-07', to: '2026-12-13', locations: [
    { schoolId: down, schoolName: 'Downtown', timezone: 'America/Los_Angeles', localToday: '2026-12-08', truncated: false, sessions: [s(80), s(81, { name: 'Snow day', status: 'CANCELLED', startsAt: '2026-12-10T02:00:00.000Z', endsAt: '2026-12-10T03:00:00.000Z' })] },
    { schoolId: north, schoolName: 'Northside', timezone: 'America/New_York', localToday: '2026-12-08', truncated: true, sessions: [s(82, { kind: 'PRIVATE_LESSON', name: 'Private', startsAt: '2026-12-07T05:30:00.000Z', endsAt: '2026-12-07T06:00:00.000Z', attended: 1, instructor: null, room: null })] },
  ] } as const;
  it('puts each session on its own location\'s day, one column a location, and links each location', async () => {
    const { OrganizationCalendarView, localDay, mondayOf, addDays, locationCalendarHref } = await import('../src/components/organization-crm/calendar');
    expect(mondayOf('2026-12-09')).toBe('2026-12-07');
    expect(mondayOf('2026-12-13')).toBe('2026-12-07');
    expect(mondayOf('2026-12-07')).toBe('2026-12-07');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(localDay('2026-12-08T01:00:00.000Z', 'America/Los_Angeles')).toBe('2026-12-07');
    expect(localDay('2026-12-07T05:30:00.000Z', 'America/New_York')).toBe('2026-12-07');
    expect(locationCalendarHref('bad', north)).toBeNull();
    const html = renderToStaticMarkup(<OrganizationCalendarView t={t} organizationId={org} read={{ state: 'READY', calendar: calendar as never }} from="2026-12-07" language="en"/>);
    expect(html).toContain(`href="/staff/schedule?organizationId=${org}&amp;schoolId=${down}"`);
    const monday = html.slice(html.indexOf('data-day="2026-12-07"'), html.indexOf('data-day="2026-12-08"'));
    expect(monday).toContain('Little Tigers');
    expect(monday).toContain('5:00');
    expect(monday).toContain('Private lesson');
    expect(monday).toContain('1 checked in');
    expect(html).toContain('Sam Lee · Mat 1 · 8 booked');
    expect(html).toContain('<s>Snow day</s>');
    expect(html).toContain('Northside has more classes this week');
    expect((html.match(/data-testid="organization-calendar-session"/g) ?? []).length).toBe(3);
  });
  it('shows loading, too many locations and a retry', async () => {
    const { OrganizationCalendarView } = await import('../src/components/organization-crm/calendar');
    expect(renderToStaticMarkup(<OrganizationCalendarView t={t} organizationId={org} read={{ state: 'TOO_MANY' }} from="2026-12-07" language="en"/>)).toContain('more than 20 locations');
    expect(renderToStaticMarkup(<OrganizationCalendarView t={t} organizationId={org} read={{ state: 'UNAVAILABLE' }} from="2026-12-07" language="en"/>)).toContain('could not be loaded');
  });
  it('sends one closed week read as its own command and verifies the answer', async () => {
    const { organizationCalendarApi, organizationCrmErrorKind } = await import('../src/components/organization-crm/http');
    const fetchMock = vi.fn(async () => json({ data: calendar, meta: { requestId: id(99) } }));
    vi.stubGlobal('fetch', fetchMock);
    const out = await organizationCalendarApi.read(scope, { from: '2026-12-07', to: '2026-12-13' }, signal(), () => true);
    expect(out.locations).toHaveLength(2);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/organizations/${org}/schools/${down}/organization-crm/calendar`);
    expect(JSON.parse(String(init.body))).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect((init.headers as Record<string, string>)['X-HON-Human-Command'] ?? new Headers(init.headers).get('X-HON-Human-Command')).toBe('organization-crm.calendar.read');
    vi.stubGlobal('fetch', vi.fn(async () => json({ data: { ...calendar, from: '2026-12-06' }, meta: {} })));
    await expect(organizationCalendarApi.read(scope, { from: '2026-12-07', to: '2026-12-13' }, signal(), () => true)).rejects.toBeTruthy();
    await expect(organizationCalendarApi.read(scope, { from: '2026-12-07', to: '2026-12-25' }, signal(), () => true)).rejects.toBeTruthy();
    expect(organizationCrmErrorKind(422, 'ORGANIZATION_CRM_CALENDAR_TOO_MANY_LOCATIONS')).toBe('TOO_MANY');
  });
  it('only the calendar page shows the calendar', () => {
    expect(view({ area: 'calendar', calendarSlot: <p>cal-slot</p> })).toContain('cal-slot');
    expect(view({ area: 'dashboard', calendarSlot: <p>cal-slot</p> })).not.toContain('cal-slot');
    expect(view({ area: 'calendar' })).toContain('Calendar for every location');
  });
});
