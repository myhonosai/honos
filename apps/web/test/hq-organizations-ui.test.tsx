import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { validateHqSchoolDetail, type HqSchoolDetail, type SaasAccessOverviewOrganization } from '@hon/contracts';
import { OrganizationsListView, organizationHref, type OrganizationsState } from '../src/components/hq-organizations/organizations';
import { OrganizationDetailView, organizationDetailFor, organizationManageable, type OrganizationDetailState } from '../src/components/hq-organizations/organization-detail';
import { LocationsCardView } from '../src/components/hq-school-locations/locations-card';
import { organizationsText } from '../src/components/hq-organizations/copy';
import { HQ_SCHOOLS, hqPageLabel } from '../src/components/hq-modern/catalog';
import { hqSchoolText } from '../src/components/hq-school-management-copy';

// HQ > Schools > Organizations: list organizations with their locations, open one, add locations, invite one owner for all.
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T = '2026-11-01T00:00:00.000Z', END = '2026-12-01T00:00:00.000Z';
const zero = { pending: 0, expired: 0, accepted: 0, revoked: 0, ended: 0 };
const ORG = id(2);
const schools = [{ schoolId: id(1), schoolDisplayName: 'Synthetic Downtown', schoolStatus: 'ACTIVE' }, { schoolId: id(3), schoolDisplayName: 'Synthetic Westside', schoolStatus: 'ACTIVE' }];
function org(patch: Partial<SaasAccessOverviewOrganization> = {}): SaasAccessOverviewOrganization {
  return { organizationId: ORG, organizationDisplayName: 'Synthetic Group', organizationStatus: 'ACTIVE', createdAt: T, schools, schoolCount: 2,
    entitlement: { tier: 'COMPLETE', status: 'SUSPENDED', effectiveFrom: T, effectiveUntil: null, version: 1, inEffect: false },
    accessState: 'PROVISIONED', accessStatus: 'NO_ACCESS', currentException: null, subscription: null, openCheckout: false,
    ownerOnboarding: { status: 'ACCEPTED', invitedAt: T, expiresAt: END, acceptedAt: T },
    exceptionGrant: { eligible: true, blockers: [], expectedEntitlementVersion: 1 }, ...patch } as SaasAccessOverviewOrganization;
}
function detail(owner = true, orgPatch: Partial<SaasAccessOverviewOrganization> = {}): HqSchoolDetail {
  return validateHqSchoolDetail({ school: { schoolId: id(1), schoolDisplayName: 'Synthetic Downtown', slug: 'synthetic-downtown', timezone: 'America/Chicago', schoolStatus: 'ACTIVE', createdAt: T },
    organization: org(orgPatch), exceptionPolicyReady: true, ownership: { ownerCount: 1, primaryOwnerGrantId: null, primaryNeeded: true, hqSeatCount: 1 },
    invitations: { owner: zero, staff: zero, family: zero }, people: { staffWithAccess: 0, familyMembersWithAccess: 0, activeStudents: 0 },
    viewer: { canGrantAndRevokeExceptions: owner, canManageOwnership: owner }, asOf: END });
}
const list = (state: OrganizationsState, query = '', language = 'en') => renderToStaticMarkup(
  <OrganizationsListView language={language} state={state} query={query} onQuery={() => {}} onMore={() => {}} onRetry={() => {}}/>);
const ready = (items: SaasAccessOverviewOrganization[], next: OrganizationsState extends never ? never : { createdAt: string; organizationId: string } | null = null): OrganizationsState =>
  ({ state: 'READY', items, next, loadingMore: false, moreFailed: false });

it('lists each organization with its locations, owner status and a link that opens it through an active location', () => {
  const html = list(ready([org(), org({ organizationId: id(9), organizationDisplayName: 'Solo School', schools: [{ schoolId: id(8), schoolDisplayName: 'Solo', schoolStatus: 'ACTIVE' }], schoolCount: 1,
    ownerOnboarding: { status: 'NOT_INVITED', invitedAt: null, expiresAt: null, acceptedAt: null } })]));
  expect(html).toContain('Synthetic Group'); expect(html).toContain('2 locations'); expect(html).toContain('Owner invite: accepted');
  expect(html).toContain(`href="/hq/schools/organizations/${ORG}?location=${id(1)}"`);
  expect(html).toContain(`href="/hq/schools/${id(3)}"`); expect(html).toContain('1 location'); expect(html).toContain('Owner invite: not invited');
  expect(html).not.toContain('Show more');
});

it('prefers an active location for the link, and names locations beyond the first ten', () => {
  expect(organizationHref(org({ schools: [{ schoolId: id(5), schoolDisplayName: 'Old', schoolStatus: 'ARCHIVED' }, ...schools] }))).toBe(`/hq/schools/organizations/${ORG}?location=${id(1)}`);
  expect(organizationHref(org({ schools: [], schoolCount: 0 }))).toBeNull();
  expect(list(ready([org({ schoolCount: 14 })]))).toContain('and 12 more');
});

it('filters loaded organizations by organization or location name, and pages with Show more', () => {
  const two = [org(), org({ organizationId: id(9), organizationDisplayName: 'Other Dojo', schools: [{ schoolId: id(8), schoolDisplayName: 'North Hall', schoolStatus: 'ACTIVE' }], schoolCount: 1 })];
  expect(list(ready(two), 'other')).not.toContain('Synthetic Group');
  expect(list(ready(two), 'north hall')).toContain('Other Dojo');
  expect(list(ready(two), 'westside')).not.toContain('Other Dojo');
  expect(list(ready(two), 'nothing')).toContain('No loaded organization matches.');
  expect(list(ready([]))).toContain('No organizations yet.');
  expect(list(ready(two, { createdAt: T, organizationId: id(9) }))).toContain('Show more');
});

it('shows nothing but a notice when the read is refused, ended or unavailable', () => {
  expect(list({ state: 'DENIED' })).toContain('does not allow reading organizations');
  expect(list({ state: 'SESSION' })).toContain('Sign in again');
  const html = list({ state: 'UNAVAILABLE' }); expect(html).toContain('could not be loaded'); expect(html).toContain('Try again');
  expect(list({ state: 'LOADING' })).toContain('Loading organizations');
  expect(list(ready([org()]), '', 'ko')).toContain('지점 2곳');
  expect(list(ready([org()]), '', 'es')).toContain('2 sedes');
});

it('opens the organization only when the location belongs to it', () => {
  const v = detail();
  expect(organizationDetailFor(v, ORG.toUpperCase())).toEqual({ state: 'READY', view: v });
  expect(organizationDetailFor(v, id(7))).toEqual({ state: 'MISMATCH' });
});

const page = (state: OrganizationDetailState) => renderToStaticMarkup(<OrganizationDetailView language="en" state={state}
  locations={() => <p>LOCATIONS-SLOT</p>} invite={() => <p>INVITE-SLOT</p>}/>);
it('shows the HQ owner the locations card and the whole-organization invite', () => {
  const html = page({ state: 'READY', view: detail() });
  expect(html).toContain('Synthetic Group'); expect(html).toContain('2 locations'); expect(html).toContain('LOCATIONS-SLOT'); expect(html).toContain('INVITE-SLOT');
  expect(html).toContain('href="/hq/schools/organizations"');
});

it('shows a read-only list when HQ may not manage ownership or the organization is not active', () => {
  expect(organizationManageable(detail())).toBe(true);
  expect(organizationManageable(detail(false))).toBe(false);
  const ro = page({ state: 'READY', view: detail(false) });
  expect(ro).not.toContain('INVITE-SLOT'); expect(ro).toContain('Synthetic Westside'); expect(ro).toContain('Only the HQ owner');
  const base = detail(); const off: HqSchoolDetail = { ...base, organization: { ...base.organization, organizationStatus: 'SUSPENDED' } };
  expect(organizationManageable(off)).toBe(false); expect(page({ state: 'READY', view: off })).toContain('not active');
  for (const [state, words] of [['MISSING', 'from the Organizations list'], ['MISMATCH', 'does not match'], ['GONE', 'no longer exists'],
    ['DENIED', 'does not allow'], ['UNAVAILABLE', 'could not be loaded']] as const) {
    const html = page({ state } as OrganizationDetailState); expect(html).toContain(words); expect(html).not.toContain('INVITE-SLOT');
  }
});

it('lists every location as a link on the organization page, even a single one', () => {
  const html = renderToStaticMarkup(<LocationsCardView language="en" organizationName="Synthetic Group" schools={[schools[0]!]} currentSchoolId="" alwaysList total={1}
    step={{ step: 'IDLE' }} form={{ schoolName: '', schoolSlug: '', timezone: 'UTC' }} problem={null} onStart={() => {}} onForm={() => {}} onSubmit={() => {}} onCancel={() => {}}/>);
  expect(html).toContain(`href="/hq/schools/${id(1)}"`); expect(html).not.toContain('this page');
  const school = renderToStaticMarkup(<LocationsCardView language="en" organizationName="Synthetic Group" schools={[schools[0]!]} currentSchoolId={id(1)}
    step={{ step: 'IDLE' }} form={{ schoolName: '', schoolSlug: '', timezone: 'UTC' }} problem={null} onStart={() => {}} onForm={() => {}} onSubmit={() => {}} onCancel={() => {}}/>);
  expect(school).not.toContain('data-hq-locations-list');
});

it('is reachable from HQ > Schools and the route manifest', () => {
  expect(HQ_SCHOOLS.some(i => i.path === '/hq/schools/organizations')).toBe(true);
  expect(hqPageLabel('/hq/schools/organizations')).toBe('Organizations');
  expect(hqPageLabel(`/hq/schools/organizations/${ORG}`)).toBe('Organization');
  const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8')) as { routes: { path: string }[] };
  for (const path of ['/hq/schools/organizations', '/hq/schools/organizations/:organizationId']) expect(manifest.routes.some(r => r.path === path)).toBe(true);
  expect(hqSchoolText('en', 'createOrgTitle')).toBe('Create an organization');
  for (const lang of ['ko', 'es']) expect(organizationsText(lang, 'title')).not.toBe(organizationsText('en', 'title'));
});
