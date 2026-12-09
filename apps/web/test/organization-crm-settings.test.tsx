import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { OrganizationLocationSettings, initialSettingsLocation } from '../src/components/organization-crm/location-settings';
import { OrganizationCrmView } from '../src/components/organization-crm/organization-crm';
import { ORGANIZATION_AREA_PATH } from '../src/components/organization-crm/dashboard';
import { organizationCrmText } from '../src/components/organization-crm/copy';
import { SchoolDemoDataSettingsView } from '../src/components/school-demo-data/view';
import { id } from './account-status-fixtures';

// Owner 2026-12-09: "setting should have location added ready" - Organization CRM > Settings opens with a location picked,
// and its demo data loads right there without choosing a school in School CRM.
const org = id(1), down = id(2), west = id(3), north = id(4);
const locations = [{ schoolId: down, name: 'Downtown', timezone: 'America/Los_Angeles' }, { schoolId: west, name: 'Westside', timezone: 'America/Los_Angeles' },
  { schoolId: north, name: 'Northside', timezone: 'America/Los_Angeles' }];
const t = (key: Parameters<typeof organizationCrmText>[1], vars?: Record<string, string | number>) => organizationCrmText('en', key, vars);

it('starts on the location the page was opened through, else the first location', () => {
  expect(initialSettingsLocation(locations, west)).toBe(west);
  expect(initialSettingsLocation(locations, id(9))).toBe(down);
  expect(initialSettingsLocation(locations, null)).toBe(down);
  expect(initialSettingsLocation([], down)).toBeNull();
});

it('shows every location as a choice with one already picked, the demo data panel, and a link to that location\'s School CRM settings', () => {
  const html = renderToStaticMarkup(<OrganizationLocationSettings t={t} organizationId={org} locations={locations} initialSchoolId={west}/>);
  for (const name of ['Downtown', 'Westside', 'Northside']) expect(html).toContain(`>${name}</button>`);
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(html).toMatch(/aria-pressed="true"[^>]*>Westside</);
  expect(html).toContain('Demo data');
  expect(html).not.toContain('<h1');
  expect(html).toContain(`href="/staff/settings?organizationId=${org}&amp;schoolId=${west}"`);
  expect(html).toContain('More settings for Westside in its School CRM');
});

it('says so when the group has no active locations', () => {
  expect(renderToStaticMarkup(<OrganizationLocationSettings t={t} organizationId={org} locations={[]} initialSchoolId={null}/>)).toContain('No active locations.');
});

it('is its own Organization CRM page showing only the settings slot', () => {
  expect(ORGANIZATION_AREA_PATH.settings).toBe('/staff/organization/settings');
  const crm = { organizationId: org, organizationName: 'Demo Group', locations, items: [] };
  const html = renderToStaticMarkup(<OrganizationCrmView t={t} read={{ state: 'READY', crm } as never} busy={false} message={null} area="settings"
    settingsSlot={<p data-testid="slot">slot</p>}/>);
  expect(html).toContain('Settings for each location');
  expect(html).toContain('data-testid="slot"');
  expect(html).not.toContain('data-testid="organization-programs"');
  for (const lang of ['ko', 'es']) for (const key of ['areaSettings', 'setIntro', 'setLocation', 'setOpenSchool', 'setNoLocations'] as const)
    expect(organizationCrmText(lang, key)).not.toBe(organizationCrmText('en', key));
});

it('keeps the School CRM demo data page title as the page heading when not embedded', () => {
  const base = { language: 'en', waiting: false, concealed: false, hasSchool: true, read: { state: 'LOADING' } as const, outcome: null, locked: false, canRetry: false,
    confirming: false, onLoad: () => {}, onAskRemove: () => {}, onConfirmRemove: () => {}, onCancelRemove: () => {}, onRefresh: () => {}, onTryAgain: () => {}, onRefreshDates: () => {} };
  expect(renderToStaticMarkup(<SchoolDemoDataSettingsView {...base}/>)).toContain('<h1');
  expect(renderToStaticMarkup(<SchoolDemoDataSettingsView {...base} embedded/>)).not.toContain('<h1');
});
