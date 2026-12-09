import { expect, it } from 'vitest';
import { organizationChoices, ORGANIZATION_CRM_PATH } from '../src/components/school-entry/workbench';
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
