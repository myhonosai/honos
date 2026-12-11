import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { scope } from './account-status-fixtures';

// QA 2026-12-10: inside the School CRM shell, Health Score and School Command Center showed ID boxes, a second
// Big Button / Modern picker and developer notes. The shell has already chosen the school, so those are hidden.
vi.mock('../src/components/school-shell/page-school', () => ({ useShellAutoLoad: () => undefined, useShellSchool: () => scope, useShellSchoolInto: () => scope, ManualSchoolFields: () => null }));
const { SchoolHealthScore } = await import('../src/components/school-health-score');
const { SchoolCommandCenter } = await import('../src/components/school-command-center');
afterEach(() => { vi.restoreAllMocks(); });

it.each([
  ['Health Score', () => <SchoolHealthScore />, 'One score from attendance'],
  ['Command Center', () => <SchoolCommandCenter />, 'Today&#x27;s numbers for your school'],
])('%s inside the shell: plain intro, no ID boxes, no staff nav, no developer notes, no request during render', (_name, page, intro) => {
  const fetcher = vi.spyOn(globalThis, 'fetch');
  const html = renderToStaticMarkup(page());
  expect(fetcher).not.toHaveBeenCalled();
  expect(html).toContain(intro);
  for (const gone of ['Organization UUID', 'aria-label="Staff navigation"', 'Action Engine', 'Platform View', 'Sign in</a>']) expect(html, gone).not.toContain(gone);
  expect(html).toMatch(/<section hidden="" /);
});
