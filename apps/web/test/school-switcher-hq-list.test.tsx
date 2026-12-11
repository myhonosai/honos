import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { SchoolSwitcherView } from '../src/components/school-switcher/switcher';
import { readRememberedSchool, SHELL_SCHOOL_STORAGE_KEY } from '../src/components/school-shell/shell';
import { subjectMark } from '../src/components/school-entry/organizations';
import { ORGANIZATION_SHELL_NAV, schoolShellHref } from '../src/components/school-shell/catalog';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';

// Owner 2026-12-10: "This school picker should act just like ghl one and have list here not just redirect."
it('lists every active HQ school right in the dropdown, one click to go inside, with the full list link last', () => {
  const html = renderToStaticMarkup(<SchoolSwitcherView language="en" current={{ kind: 'hq' }} isHq schools={[]}
    hqSchools={[{ schoolId: B, schoolName: 'Ideal Martial Arts', organizationName: 'Ideal' }, { schoolId: C, schoolName: 'Demo Downtown', organizationName: 'Demo Group' }]}/>);
  expect(html).toContain('Go inside a school');
  expect(html).toMatch(/<button[^>]*data-switch-to="hq:22222222-2222-4222-8222-222222222222"[^>]*><strong>Ideal Martial Arts<\/strong>/);
  expect(html).toContain(`data-switch-to="hq:${C}"`);
  expect(html).not.toContain('No other schools');
  expect(html.indexOf('All schools…')).toBeGreaterThan(html.indexOf('Demo Downtown'));
  // Before the list loads (or if HQ refuses it) the old link stays.
  expect(renderToStaticMarkup(<SchoolSwitcherView language="en" current={{ kind: 'hq' }} isHq schools={[]}/>)).toContain('Go inside another school…');
});

it('shows which school is opening and blocks a second click; a failure says so', () => {
  const html = renderToStaticMarkup(<SchoolSwitcherView language="en" current={{ kind: 'hq' }} isHq schools={[]} entering={B} enterFailed
    hqSchools={[{ schoolId: B, schoolName: 'Ideal Martial Arts', organizationName: 'Ideal' }]}/>);
  expect(html).toContain('Opening…');
  expect(html).toContain('disabled=""');
  expect(html).toContain('Could not open that school. Try again.');
  expect(renderToStaticMarkup(<SchoolSwitcherView language="en" current={{ kind: 'hq' }} isHq schools={[]} enterFailed="Sign in again, then try again."
    hqSchools={[]}/>)).toContain('Sign in again, then try again.');
});

it('keeps the full schools link when a search matches no school', () => {
  const html = renderToStaticMarkup(<SchoolSwitcherView language="en" current={{ kind: 'hq' }} isHq schools={[]} query="zzz"
    hqSchools={[{ schoolId: B, schoolName: 'Ideal Martial Arts', organizationName: 'Ideal' }]}/>);
  expect(html).toContain('All schools…');
  expect(html).not.toContain('Go inside a school');
});

it('remembers the verified school per tab as a candidate only, and ignores anything malformed', () => {
  const store = (v: string | null) => ({ getItem: (k: string) => k === SHELL_SCHOOL_STORAGE_KEY ? v : null });
  const me = 'auth0|owner-a', mine = subjectMark(me);
  expect(readRememberedSchool(store(JSON.stringify({ organizationId: A, schoolId: B, who: mine })), me)).toEqual({ organizationId: A, schoolId: B });
  // Another person signed in to this tab: not a candidate at all.
  expect(readRememberedSchool(store(JSON.stringify({ organizationId: A, schoolId: B, who: mine })), 'auth0|owner-b')).toBeNull();
  expect(readRememberedSchool(store(JSON.stringify({ organizationId: A, schoolId: B })), me)).toBeNull();
  expect(readRememberedSchool(store(`{"organizationId":"x","schoolId":"y","who":"${mine}"}`), me)).toBeNull();
  expect(readRememberedSchool(store('not json'), me)).toBeNull();
  expect(readRememberedSchool(null, me)).toBeNull();
});

it('Organization CRM menu links stay in the /org layer and never name a location (its shell keeps the group)', () => {
  for (const item of ORGANIZATION_SHELL_NAV) for (const route of item.routes) {
    expect(route.href.startsWith('/org'), route.href).toBe(true);
    expect(schoolShellHref(route, { organizationId: A, schoolId: B }), route.href).toBe(route.href);
  }
});
