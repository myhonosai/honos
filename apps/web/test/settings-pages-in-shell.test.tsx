import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { languageRegionHref } from '../src/components/localization/utility';
import { isSchoolShellPath } from '../src/components/school-shell/paths';
import { hqNavLinks, hqPageLabel } from '../src/components/hq-modern/catalog';

// David on live 2026-12-10: Settings > "Texts from HON" opened with no menu around it, so there was no way back.
// Every settings page a school or HQ person opens must sit inside that person's own app shell.
const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

it('serves Texts from HON and Language & Region inside the School CRM shell', () => {
  for (const page of ['app/staff/settings/texts-from-hon/page.tsx', 'app/staff/settings/language-region/page.tsx']) {
    expect(existsSync(new URL(`../src/${page}`, import.meta.url)), page).toBe(true);
    expect(read(page)).toContain('await requireVerifiedWebSession()');
  }
  expect(isSchoolShellPath('/staff/settings/texts-from-hon')).toBe(true);
  expect(isSchoolShellPath('/staff/settings/language-region')).toBe(true);
});

it('sends the old bare Texts from HON address to the page inside the shell', () => {
  const old = read('app/settings/texts-from-hon/page.tsx');
  expect(old).toContain("redirect('/staff/settings/texts-from-hon')");
});

it('links School CRM settings, the account link and the shell catalog to the in-shell pages', () => {
  for (const file of ['components/school-settings/summary.tsx', 'components/school-shell/frame.tsx', 'components/school-shell/catalog.ts']) {
    const src = read(file);
    expect(src, file).not.toMatch(/['"]\/settings\/(texts-from-hon|language-region)['"]/);
  }
  expect(read('components/school-shell/catalog.ts')).toContain("r('/staff/settings/texts-from-hon'");
  expect(read('components/school-shell/catalog.ts')).toContain("r('/staff/settings/language-region'");
});

it('gives HQ its own Language & Region page in the HQ menu', () => {
  expect(existsSync(new URL('../src/app/hq/settings/language-region/page.tsx', import.meta.url))).toBe(true);
  expect(hqNavLinks().some(l => l.path === '/hq/settings/language-region')).toBe(true);
  expect(hqPageLabel('/hq/settings/language-region')).toBe('Language & Region');
});

it('points the Language & Region link at the page inside the shell you are in', () => {
  expect(languageRegionHref('/hq/support')).toBe('/hq/settings/language-region');
  expect(languageRegionHref('/staff/dashboard')).toBe('/staff/settings/language-region');
  expect(languageRegionHref('/parent')).toBe('/settings/language-region');
  expect(languageRegionHref('/account/owner-invitation')).toBe('/settings/language-region');
});

it('lists the new pages in the route inventory', () => {
  const { routes } = JSON.parse(readFileSync(new URL('../public/manus-routes.json', import.meta.url), 'utf8')) as { routes: { path: string }[] };
  for (const p of ['/staff/settings/texts-from-hon', '/staff/settings/language-region', '/hq/settings/language-region'])
    expect(routes.some(r => r.path === p), p).toBe(true);
});
