import { expect, it } from 'vitest';
import { claimOrganizationAutoOpen, organizationChoices, ORGANIZATION_AUTO_OPEN_KEY, ORGANIZATION_CRM_PATH, singleOrganization } from '../src/components/school-entry/workbench';
import { entryText } from '../src/components/school-entry/copy';

// The sign-in workspace picker offers the Organization CRM first for an organization with two or more locations.
const c = (schoolId: string, organizationId: string, organizationName = 'Group ' + organizationId) => ({ schoolId, organizationId, organizationName });
it('offers one Organization CRM per organization with two or more locations, opened through its first location', () => {
  expect(organizationChoices([c('s1', 'o1'), c('s2', 'o1'), c('s3', 'o1'), c('s4', 'o2')]))
    .toEqual([{ organizationId: 'o1', organizationName: 'Group o1', schoolId: 's1' }]);
  expect(organizationChoices([c('s1', 'o1'), c('s4', 'o2')])).toEqual([]);
  expect(organizationChoices([])).toEqual([]);
  expect(ORGANIZATION_CRM_PATH).toBe('/staff/organization');
});
it('is worded in every language', () => {
  for (const lang of ['en', 'ko', 'es']) expect(entryText(lang, 'orgCrmHelp')).toContain('{org}');
  expect(entryText('ko', 'orgCrm')).not.toBe(entryText('en', 'orgCrm'));
});

// Sign-in lands a group owner straight in Organization CRM (owner 2026-12-09).
it('auto-opens only when there is exactly one organization with two or more locations', () => {
  expect(singleOrganization([c('s1', 'o1'), c('s2', 'o1'), c('s3', 'o1')])).toEqual({ organizationId: 'o1', organizationName: 'Group o1', schoolId: 's1' });
  expect(singleOrganization([c('s1', 'o1'), c('s2', 'o1'), c('s3', 'o2'), c('s4', 'o2')])).toBeNull();
  expect(singleOrganization([c('s1', 'o1'), c('s2', 'o2')])).toBeNull();
  expect(singleOrganization([c('s1', 'o1')])).toBeNull();
});
const memory = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
it('auto-opens once per signed-in person per tab, never storing the raw sign-in id, and never on storage errors', () => {
  const s = memory();
  expect(claimOrganizationAutoOpen(s, 'auth0|owner-a')).toBe(true);
  expect(s.m.get(ORGANIZATION_AUTO_OPEN_KEY)).not.toContain('owner-a');
  expect(claimOrganizationAutoOpen(s, 'auth0|owner-a')).toBe(false);
  expect(claimOrganizationAutoOpen(s, 'auth0|owner-b')).toBe(true);
  expect(claimOrganizationAutoOpen(s, '')).toBe(false);
  expect(claimOrganizationAutoOpen(null, 'auth0|owner-a')).toBe(false);
  expect(claimOrganizationAutoOpen({ getItem: () => { throw new Error('blocked'); }, setItem: () => undefined }, 'x')).toBe(false);
  expect(entryText('ko', 'orgOpening')).not.toBe(entryText('en', 'orgOpening'));
});
