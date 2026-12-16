import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
vi.mock('next/navigation', () => ({ usePathname: () => '/org/settings' }));
vi.mock('../src/components/localization/provider', () => ({ useLocale: () => ({ preferences: { language: 'en' }, scope: null }) }));
import { linkedOrganization, organizationChoicesOf, OrganizationShell, OrganizationShellNotice, ORGANIZATION_SHELL_STORAGE_KEY,
  pickOrganization, readRememberedOrganization } from '../src/components/organization-shell/shell';
import { organizationShellText } from '../src/components/organization-shell/copy';
import { subjectMark } from '../src/components/school-entry/organizations';

// Organization CRM is its own layer at /org (owner 2026-12-10: "like hq to school. Full separate layer").
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const S1 = '33333333-3333-4333-8333-333333333333', S2 = '44444444-4444-4444-8444-444444444444';
const groupA = { organizationId: A, name: 'Demo Group', locations: [{ schoolId: S1, name: 'Downtown' }, { schoolId: S2, name: 'Westside' }] };
const groupB = { organizationId: B, name: 'Other Group', locations: [{ schoolId: S2, name: 'North' }] };

it('opens the linked group, else the remembered one, else the only one; otherwise the person chooses', () => {
  expect(pickOrganization([groupA, groupB], B, A)).toBe(groupB);
  expect(pickOrganization([groupA, groupB], null, A)).toBe(groupA);
  expect(pickOrganization([groupA, groupB], 'ffffffff-ffff-4fff-8fff-ffffffffffff', null)).toBeNull();
  expect(pickOrganization([groupA], null, null)).toBe(groupA);
  expect(pickOrganization([], A, A)).toBeNull();
});

it('reads only a well-formed group from the link, and only this person\'s remembered group', () => {
  expect(linkedOrganization(`?organizationId=${A.toUpperCase()}`)).toBe(A);
  expect(linkedOrganization('?organizationId=nope')).toBeNull();
  expect(linkedOrganization('')).toBeNull();
  const store = (v: unknown) => ({ getItem: (k: string) => k === ORGANIZATION_SHELL_STORAGE_KEY ? JSON.stringify(v) : null });
  expect(readRememberedOrganization(store({ organizationId: A, who: subjectMark('auth0|a') }), 'auth0|a')).toBe(A);
  expect(readRememberedOrganization(store({ organizationId: A, who: subjectMark('auth0|a') }), 'auth0|b')).toBeNull();
  expect(readRememberedOrganization(store({ organizationId: 'x', who: subjectMark('auth0|a') }), 'auth0|a')).toBeNull();
  expect(readRememberedOrganization({ getItem: () => { throw new Error('blocked'); } }, 'auth0|a')).toBeNull();
  expect(readRememberedOrganization(null, 'auth0|a')).toBeNull();
});

it('lists the group\'s locations for the location picker', () => {
  expect(organizationChoicesOf(groupA)).toEqual([
    { organizationId: A, schoolId: S1, organizationName: 'Demo Group', schoolName: 'Downtown' },
    { organizationId: A, schoolId: S2, organizationName: 'Demo Group', schoolName: 'Westside' }]);
});

it('first render keeps the Organization CRM menu and never shows the page before a group is open', () => {
  const fetcher = vi.spyOn(globalThis, 'fetch');
  const html = renderToStaticMarkup(<OrganizationShell sessionSubject="synthetic-owner"><p>page body</p></OrganizationShell>);
  expect(html).not.toContain('page body');
  expect(html).toContain(organizationShellText('en').loading);
  expect(html).toContain('href="/org/settings"'); expect(html).toContain('href="/org/programs"');
  expect(html).not.toContain('href="/staff/crm');
  expect(fetcher).not.toHaveBeenCalled(); fetcher.mockRestore();
});

it('shows each state plainly, and lists groups to choose from', () => {
  const noop = () => {};
  const show = (phase: 'LOADING' | 'CHOOSE' | 'NONE' | 'UNAVAILABLE' | 'SESSION') =>
    renderToStaticMarkup(<OrganizationShellNotice language="en" phase={phase} groups={[groupA, groupB]} onChoose={noop} onRetry={noop} />);
  const choose = show('CHOOSE');
  expect(choose).toContain(`data-org-choice="${A}"`); expect(choose).toContain('Demo Group'); expect(choose).toContain('2 locations');
  expect(choose).toContain('1 location<');
  expect(show('NONE')).toContain('href="/staff/dashboard"');
  expect(show('SESSION')).toContain('href="/auth/login"');
  expect(show('UNAVAILABLE')).toContain('Try again');
  for (const lang of ['ko', 'es']) {
    expect(organizationShellText(lang).choose).not.toBe(organizationShellText('en').choose);
    expect(organizationShellText(lang).linkMissing).not.toBe(organizationShellText('en').linkMissing);
  }
});

it('every Organization CRM page lives at /org, and the old /staff/organization pages only redirect there keeping the group', () => {
  const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8')) as { routes: { path: string }[] };
  const paths = manifest.routes.map(r => r.path);
  for (const area of ['', '/calendar', '/locations', '/reports', '/people', '/leads', '/staff', '/programs', '/policies', '/marketing', '/ai-team', '/settings']) {
    expect(paths).toContain(`/org${area}`);
    const moved = readFileSync(`src/app/staff/organization${area}/page.tsx`, 'utf8');
    expect(moved).toContain('redirect('); expect(moved).toContain(`/org${area}?organizationId=`);
  }
  expect(readFileSync('src/app/org/layout.tsx', 'utf8')).toContain('requireVerifiedWebSession');
});
