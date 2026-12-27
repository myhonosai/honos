import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SchoolShellFrame, type SchoolShellFrameProps } from '../src/components/school-shell/frame';
import { shellText } from '../src/components/school-shell/copy';
import { SCHOOL_SHELL_NAV, SCHOOL_SHELL_SECTIONS } from '../src/components/school-shell/catalog';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const base: SchoolShellFrameProps = {
  path: '/staff/dashboard', language: 'en', phase: 'READY', selection: { organizationId: A, schoolId: B }, schoolName: null,
  choices: [], mode: 'modern', viewState: 'LOCAL', menuOpen: false,
  onMode: () => {}, onMenu: () => {}, onSwitch: () => {}, onChoose: () => {}, onRestore: () => {},
};
const esc = (value: string) => value.replaceAll('&', '&amp;');
const render = (props: Partial<SchoolShellFrameProps> = {}) => renderToStaticMarkup(
  <SchoolShellFrame {...base} {...props}><p data-testid="page">private page</p></SchoolShellFrame>);

describe('school shell frame', () => {
  it('shows the Organization CRM its own menu, the organization name, and a way back to one location', () => {
    const html = render({ path: '/org/programs', schoolName: 'Downtown',
      choices: [{ organizationId: A, schoolId: B, schoolName: 'Downtown', organizationName: 'Demo Group' }] as never });
    expect(html).toContain('>Setup for every location</p>');
    expect(html).toContain('data-nav="programs"');
    expect(html).toMatch(/data-nav="programs"[^>]*aria-current="page"|aria-current="page"[^>]*data-nav="programs"/);
    expect(html).not.toContain('data-nav="messages"');
    expect(html).not.toContain('<span>Pipeline</span>');
    expect(html).toContain('Demo Group');
    expect(html).toContain('data-nav="open-location"');
    expect(html).toContain(`href="/staff/dashboard?organizationId=${A}&amp;schoolId=${B}"`);
    // Plan locks belong to one school's plan, never to the group menu.
    expect(render({ path: '/org', lockedPages: new Set(['home'] as const) })).not.toContain('data-plan-locked="true"');
  });

  it('wraps the exact page after a skip link and the primary navigation, leaving the main landmark to the page', () => {
    const html = render();
    expect(html).toContain('href="#hon-main"');
    expect(html).toMatch(/<div[^>]*id="hon-main"[^>]*>.*<p data-testid="page">private page<\/p>/s);
    // Pages render their own <main>; a second one around them would duplicate the landmark.
    expect(html).not.toContain('<main');
    for (const item of SCHOOL_SHELL_NAV) expect(html).toContain(esc(shellText('en', item.titleKey)));
    for (const section of SCHOOL_SHELL_SECTIONS) expect(html).toContain(`>${esc(shellText('en', section.titleKey))}</p>`);
  });

  it('marks the active primary item and its section tab', () => {
    const html = render({ path: '/staff/crm/follow-ups' });
    expect(html).toMatch(/aria-current="page"[^>]*data-nav="crm"|data-nav="crm"[^>]*aria-current="page"/);
    expect(html).toMatch(/<nav[^>]*aria-label="Pages in this section"/);
    expect(html).toMatch(/href="\/staff\/crm\/follow-ups"[^>]*aria-current="page"/);
  });

  it('adds the verified prefill to scoped links only when READY', () => {
    const ready = render();
    expect(ready).toContain(`href="/staff/dashboard?organizationId=${A}&amp;schoolId=${B}"`);
    expect(ready).toContain('href="/staff/billing/membership-plans"');
    for (const phase of ['IDLE', 'LOADING', 'CHOICE', 'CONCEALED', 'SESSION', 'DENIED', 'UNAVAILABLE', 'IDENTITY'] as const) {
      const html = render({ phase, selection: phase === 'CONCEALED' ? null : base.selection });
      expect(html, phase).not.toContain('organizationId=');
      expect(html, phase).toContain(shellText('en', phase));
    }
  });

  it('names the school card region distinctly from any page field labelled School', () => {
    expect(render()).toContain('aria-label="Current school"');
    expect(render()).not.toContain('aria-label="School"');
  });

  it('never prints school identifiers, only a verified name when one is known', () => {
    expect(render()).not.toMatch(new RegExp(`>[^<]*${B}`));
    expect(render({ schoolName: 'Sunrise Taekwondo' })).toContain('Sunrise Taekwondo');
    expect(render({ phase: 'CONCEALED', selection: null, schoolName: null })).not.toContain('Sunrise');
  });

  it('lists named school choices only in CHOICE', () => {
    const choices = [{ organizationId: A, schoolId: B, organizationName: 'Org', schoolName: 'North Dojang' },
      { organizationId: A, schoolId: '33333333-3333-4333-8333-333333333333', organizationName: 'Org', schoolName: 'South Dojang' }];
    expect(render({ phase: 'CHOICE', selection: null, choices })).toContain('South Dojang');
    expect(render({ phase: 'READY', choices })).not.toContain('South Dojang');
  });

  it('offers the group\'s Organization CRM first in the chooser, opened through its first location (owner 2026-12-09)', () => {
    const choices = [{ organizationId: A, schoolId: B, organizationName: 'Demo Group', schoolName: 'Downtown' },
      { organizationId: A, schoolId: '33333333-3333-4333-8333-333333333333', organizationName: 'Demo Group', schoolName: 'Westside' }];
    const opened: string[] = [];
    const html = render({ phase: 'CHOICE', selection: null, choices, onOrganization: id => opened.push(id) });
    expect(html).toMatch(/data-choice="organization"[^>]*><strong>Organization CRM<\/strong><small>Demo Group<\/small>/);
    expect(html.indexOf('Organization CRM</strong>')).toBeLessThan(html.indexOf('Downtown'));
    expect(render({ phase: 'CHOICE', selection: null, choices: choices.slice(0, 1), onOrganization: () => {} })).not.toContain('data-choice="organization"');
    expect(render({ phase: 'CHOICE', selection: null, choices })).not.toContain('data-choice="organization"');
  });

  it('offers sign-in instead of school controls when the session or identity ended', () => {
    for (const phase of ['SESSION', 'IDENTITY'] as const) {
      const html = render({ phase, selection: null });
      expect(html).toContain('href="/auth/login"');
      expect(html).not.toContain(shellText('en', 'switchSchool'));
    }
  });

  it('exposes the two platform views as pressed buttons and sets the mode on the root (Classic retired 2026-12-03)', () => {
    const views = render().match(/role="group" aria-label="Platform view"[^>]*>(.*?)<small/s)?.[1] ?? '';
    expect([...views.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map(m => m[1])).toEqual(['Big Button', 'Modern']);
    for (const mode of ['modern', 'big-button'] as const) {
      const html = render({ mode });
      expect(html).toMatch(new RegExp(`data-hon-ui="school"[^>]*data-hon-mode="${mode}"|data-hon-mode="${mode}"[^>]*data-hon-ui="school"`));
      expect(html).toMatch(new RegExp(`aria-pressed="true"[^>]*>${shellText('en', mode)}<`));
      // Distinct names: a page's own view picker keeps its plain "Modern"/"Big Button" buttons.
      expect(html).toContain(`aria-label="${shellText('en', 'view')}: ${shellText('en', mode)}"`);
    }
  });

  it.each(['ko', 'es'] as const)('renders %s navigation copy', language => {
    const html = render({ language, path: '/staff/work' });
    expect(html).toContain(esc(shellText(language, 'navCrm')));
    expect(html).toContain(shellText(language, 'askHon'));
    expect(html).not.toContain('>CRM &amp; Sales<');
  });

  it('opens HON from the corner as a pop-up over the page instead of leaving it (owner 2026-11-19)', () => {
    const html = render({ path: '/staff/crm/leads' });
    const corner = html.match(/<button[^>]*data-hon-corner=""[^>]*>/)?.[0] ?? '';
    expect(corner).toContain('aria-haspopup="dialog"');
    expect(corner).toContain('aria-expanded="false"');
    expect(corner).toContain(`aria-label="${shellText('en', 'askHon')}"`);
    // No link away from the page: the full workspace is offered inside the pop-up instead.
    expect(html).not.toMatch(/<a[^>]*honLauncher/);
    expect(html).not.toContain('role="dialog"');
    expect(html).toContain('data-testid="page"');
    // Where HON is already the page, there is no corner button; behind a modal it is inert.
    for (const path of ['/staff/dashboard', '/staff/hon']) expect(render({ path })).not.toContain('data-hon-corner');
    expect(render({ path: '/staff/crm/leads', menuOpen: true }).match(/<button[^>]*data-hon-corner=""[^>]*>/)?.[0]).toContain('inert');
  });

  it('performs no network read while rendering', () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    render(); expect(fetcher).not.toHaveBeenCalled(); fetcher.mockRestore();
  });

  it('lays out Modern as a top bar and Big Button as cards, and shows a saved Classic as Modern, with one school region each', () => {
    const layout = (mode: 'modern' | 'classic' | 'big-button') => render({ mode }).match(/data-hon-layout="([^"]+)"/)?.[1];
    expect([layout('classic'), layout('modern'), layout('big-button')]).toEqual(['topnav', 'topnav', 'cards']);
    const legacy = render({ mode: 'classic' });
    expect(legacy).toContain('data-hon-mode="modern"');
    expect(legacy).not.toContain('data-hon-mode="classic"');
    expect(legacy).toMatch(/aria-pressed="true"[^>]*>Modern</);
    for (const mode of ['modern', 'classic', 'big-button'] as const) expect(render({ mode }).match(/aria-label="Current school"/g)).toHaveLength(1);
  });

  it('puts the verified school in the top bar instead of its own bar, and keeps the bar while the school is not verified', () => {
    const ready = render({ schoolName: 'Sunrise Taekwondo', path: '/staff/crm/leads' });
    const topbar = ready.match(/<header[^>]*class="[^"]*topbar[^"]*"[^>]*>(.*?)<\/header>/s)?.[1] ?? '';
    expect(topbar).toMatch(/aria-label="Current school" data-phase="READY"/);
    expect(topbar).toContain('<strong data-shell-private="">Sunrise Taekwondo</strong>');
    expect(topbar).toMatch(/data-school-switch=""[^>]*aria-label="Switch school"/);
    expect(ready).not.toMatch(/class="[^"]*schoolStrip/);
    expect(ready).not.toContain('Access verified');
    for (const phase of ['LOADING', 'CHOICE', 'DENIED', 'SESSION'] as const) {
      const html = render({ phase, selection: null });
      expect(html, phase).toMatch(/class="[^"]*schoolStrip/);
      expect(html, phase).not.toContain('data-school-switch');
    }
  });

  it('reads the saved-view note out instead of printing it, and keeps a failed save visible', () => {
    expect(render({ viewState: 'SAVED' })).toMatch(/<small role="status" data-view-state="SAVED">/);
    expect(render({ viewState: 'ERROR' })).toMatch(/<small role="status" data-view-state="ERROR">/);
  });

  it('opens the menu panel of every area in both views', () => {
    const panel = render({ mode: 'modern', menuOpen: true });
    expect(panel).toMatch(/role="dialog"[^>]*aria-label="Menu"/);
    for (const key of ['navHome', 'navCrm', 'navSettings'] as const) expect(panel.split('aria-label="Menu"')[1]).toContain(esc(shellText('en', key)));
    expect(render({ mode: 'big-button', menuOpen: true })).toContain('aria-label="Menu"');
    expect(render({ mode: 'classic', menuOpen: true })).toContain('aria-label="Menu"');
    expect(render({ mode: 'modern' })).not.toContain('role="dialog"');
  });

  it('lists every menu page under its heading in the Menu, like the owner\'s CRM, and keeps tabs inside the pages', () => {
    for (const mode of ['modern', 'big-button'] as const) {
      const panel = render({ mode, menuOpen: true }).split('aria-label="Menu"')[1]!;
      for (const section of SCHOOL_SHELL_SECTIONS) {
        const block = panel.match(new RegExp(`data-menu-section="${section.key}"[^>]*>(.*?)</section>`, 's'))?.[1] ?? '';
        expect(block, section.key).toContain(`>${esc(shellText('en', section.titleKey))}</h2>`);
        for (const item of SCHOOL_SHELL_NAV.filter(candidate => candidate.section === section.key)) expect(block, item.key).toContain(`data-menu="${item.key}"`);
      }
      expect(panel).toContain('data-menu="settings"');
      // Second-level tabs are not repeated in the Menu: one link per page.
      expect(panel).not.toContain('href="/staff/crm/follow-ups"');
    }
  });

  it('shows the headings in the navigation with their pages under them, and Settings at the bottom', () => {
    const html = render({ mode: 'modern' });
    const ai = html.match(/data-nav-section="ai"[^>]*>(.*?)<\/div>/s)?.[1] ?? '';
    expect(ai).toContain('>AI</p>'); expect(ai).toContain('data-nav="aiTeam"'); expect(ai).toContain('data-nav="conversationAi"');
    expect(html).toMatch(/data-nav-section="footer"[^>]*><a[^>]*data-nav="settings"/);
  });

  it('marks only the everyday pages for the Modern top bar; the rest stay in the Menu', () => {
    const html = render({ mode: 'modern' });
    for (const key of ['home', 'classes', 'attendance', 'students', 'crm', 'messages']) expect(html).toMatch(new RegExp(`data-nav="${key}" data-everyday="true"`));
    expect(html).toMatch(/data-nav="billing" data-everyday="false"/);
  });

  it('keeps onboarding pages out of tabs and the menu while Home still owns them for "where am I"', () => {
    const html = render({ path: '/staff/welcome' });
    expect(html).toMatch(/aria-current="page"[^>]*data-nav="home"|data-nav="home"[^>]*aria-current="page"/);
    expect(html).toContain('>Welcome and setup</p>');
    const tabs = html.match(/data-shell-tabs="">(.*?)<\/nav>/s)?.[1] ?? '';
    expect(tabs).not.toContain('/staff/welcome'); expect(tabs).not.toContain('/staff/launch'); expect(tabs).not.toContain('/staff/founder-setup');
    const settings = render({ path: '/staff/settings' });
    expect(settings.match(/data-shell-tabs="">(.*?)<\/nav>/s)?.[1]).toMatch(/href="\/staff\/settings" aria-current="page">Summary</);
    expect(render({ path: '/staff/settings/branding' }).match(/data-shell-tabs="">(.*?)<\/nav>/s)?.[1]).toMatch(/aria-current="page">School branding</);
  });

  it('offers a More button in the Modern top bar so areas that do not fit stay one click away', () => {
    expect(render({ mode: 'modern' })).toMatch(/data-nav-more=""[^>]*aria-expanded="false"/);
    expect(render({ mode: 'modern' })).toContain(`>${shellText('en', 'more')}</span></button>`);
    expect(render({ mode: 'classic' })).toContain('data-nav-more');
    expect(render({ mode: 'big-button' })).not.toContain('data-nav-more');
  });

  it('makes the page behind the Menu panel inert and marks private school content for synchronous concealment', () => {
    const open = render({ mode: 'modern', menuOpen: true, path: '/staff/work' });
    expect(open).toContain('aria-modal="true"');
    expect((open.match(/ inert=""/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect(render({ mode: 'modern', path: '/staff/work' })).not.toContain(' inert=""');
    const ready = render({ phase: 'READY', schoolName: 'Sunrise Taekwondo' });
    expect(ready).toMatch(/<strong data-shell-private="">Sunrise Taekwondo<\/strong>/);
    expect(render({ phase: 'CONCEALED', schoolName: null })).not.toContain('data-shell-private');
  });
  it('keeps HON in the corner on other pages, but not on the dashboard or in HON itself', () => {
    const launcher = /<button[^>]*class="[^"]*honLauncher[^"]*"[^>]*aria-haspopup="dialog"/;
    expect(render({ path: '/staff/crm/leads' })).toMatch(launcher);
    expect(render({ path: '/staff/work', phase: 'SESSION', selection: null })).toMatch(launcher);
    expect(render({ path: '/staff/dashboard' })).not.toMatch(launcher);
    expect(render({ path: '/staff/hon' })).not.toMatch(launcher);
  });

  it('keeps the drawer closed unless the menu is open', () => {
    expect(render()).not.toMatch(/<dialog[^>]* open/);
    expect(render({ menuOpen: true })).toContain('data-drawer="open"');
  });

  it('shows only the current page\'s tabs, with no group row (two levels only)', () => {
    const tabs = (html: string) => [...(html.match(/data-shell-tabs="">(.*?)<\/nav>/s)?.[1] ?? '').matchAll(/>([^<]+)<\/a>/g)].map(m => m[1]);
    const progress = render({ path: '/staff/curriculum/progress' });
    expect(progress).not.toContain('data-shell-groups');
    expect(tabs(progress)).toEqual(['Rank setup', 'Curriculum progress', 'Videos and links', 'Teaching studio', 'Achievements']);
    expect(tabs(render({ path: '/staff/billing/invoices' }))).toEqual(['Invoices', 'Tuition balances']);
    expect(tabs(render({ path: '/staff/billing/checkout-pages' }))).toEqual(['Checkout pages', 'Checkout orders']);
    // A one-page item shows no tab row at all.
    expect(render({ path: '/staff/billing/shopify' })).not.toContain('data-shell-tabs');
  });

  it('shows Tests as two tabs, Belt tests and Certificates, with no step row (0757)', () => {
    for (const mode of ['modern', 'big-button'] as const) {
      const html = render({ path: '/staff/testing', mode });
      expect(html).not.toContain('data-shell-steps');
      expect(html).toContain('href="/staff/testing/certificates"');
      expect(html).toContain('Belt tests');
      expect(render({ path: '/staff/testing/candidates/grade', mode })).not.toContain('data-shell-steps');
    }
    expect(shellText('ko', 'routeBeltTests')).not.toBe(shellText('en', 'routeBeltTests'));
    expect(shellText('es', 'routeBeltTests')).not.toBe(shellText('en', 'routeBeltTests'));
  });

  it('wraps the Settings tab row onto more lines instead of scrolling sideways (L4)', () => {
    expect(render({ path: '/staff/settings/branding' })).toMatch(/<nav[^>]*data-shell-tabs=""[^>]*data-wrap="true"|<nav[^>]*data-wrap="true"[^>]*data-shell-tabs=""/);
    expect(render({ path: '/staff/billing/invoices' })).not.toContain('data-wrap');
  });

  it('names the current area in the phone bar when it is not one of the four shortcuts', () => {
    const mobile = (html: string) => html.match(/aria-label="Quick navigation"[^>]*>(.*?)<\/nav>/s)?.[1] ?? '';
    const billing = mobile(render({ path: '/staff/billing/invoices' }));
    expect(billing).toContain('data-mobile-current=""'); expect(billing).toContain('<span>Invoices</span>'); expect(billing).not.toContain('<span>More</span>');
    expect(billing).toContain('aria-label="More: You are in Invoices"');
    const classes = mobile(render({ path: '/staff/schedule' }));
    expect(classes).not.toContain('data-mobile-current'); expect(classes).toContain('<span>More</span>');
    expect(classes).toMatch(/aria-current="page"[^>]*>.*?<span>Calendar<\/span>/s);
  });

  it('gives every phone bar slot one short single-line label, keeping the full name for screen readers (owner 2026-11-22)', () => {
    const bar = render({ path: '/staff/schedule' }).match(/aria-label="Quick navigation"[^>]*>(.*?)<\/nav>/s)?.[1] ?? '';
    const labels = [...bar.matchAll(/<span>([^<]*)<\/span>/g)].map(match => match[1]);
    expect(labels).toEqual(['Dashboard', 'Attendance', 'Contacts', 'Calendar', 'More']); // front desk check-in on the bar (UX review 2026-12-26)
    expect(bar).not.toContain('aria-label="Contact list"'); expect(bar).not.toContain('aria-label="Lead pipeline"'); // one name for one page: Contacts
    for (const language of ['ko', 'es'] as const) for (const key of ['barHome', 'barStudents', 'barCrm', 'barClasses'] as const)
      expect(shellText(language, key).length).toBeLessThanOrEqual(10);
  });
});

describe('school shell sign out (owner 2026-12-18: easy to find from the dashboard)', () => {
  const topbar = (html: string) => html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  it('puts a labelled Sign out button in the top bar on every page, posting to /auth/logout', () => {
    for (const path of ['/staff/dashboard', '/staff/crm/follow-ups', '/org']) {
      const bar = topbar(render({ path }));
      const form = bar.match(/<form[^>]*data-shell-sign-out=""[^>]*>/)?.[0] ?? '';
      expect(form, path).toContain('action="/auth/logout"');
      expect(form, path).toContain('method="post"');
      expect(bar, path).toMatch(/<button type="submit"[^>]*><svg[^>]*aria-hidden="true"[\s\S]*<span>Sign out<\/span><\/button>/);
    }
    expect(topbar(render({ language: 'ko' }))).toContain('<span>로그아웃</span>');
  });

  it('shows Sign in again instead once the session has ended', () => {
    for (const phase of ['SESSION', 'IDENTITY'] as const) expect(topbar(render({ phase, selection: null })), phase).not.toContain('data-shell-sign-out');
  });
});
