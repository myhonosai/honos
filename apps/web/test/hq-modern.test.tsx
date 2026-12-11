import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { HQ_OVERVIEW_UNAVAILABLE_REASONS, type HqPlatformOverview } from '@hon/contracts';
import { HQ_AI, HQ_EXECUTIVES, HQ_GROWTH, HQ_NAV, HQ_PLANNED, HQ_REVENUE, hqPageLabel } from '../src/components/hq-modern/catalog';

const overview: HqPlatformOverview = {
  asOf: '2026-10-18T00:00:00.000Z', callerHqRole: 'OWNER', organizationCount: 2, schoolCount: 3,
  onboarding: { availability: 'AVAILABLE', requestCount: 4, inProgressRequestCount: 1, completedRequestCount: 3 },
  configuredProviderStates: { disabled: 1, configured: 2, healthy: 0, degraded: 0, unavailable: 1 }, taskProfileCount: 5,
  financialMetrics: { availability: 'UNAVAILABLE', reason: HQ_OVERVIEW_UNAVAILABLE_REASONS.financialMetrics },
  aiUsage: { availability: 'UNAVAILABLE', reason: HQ_OVERVIEW_UNAVAILABLE_REASONS.aiUsage },
  durableHqWork: { availability: 'UNAVAILABLE', state: 'NO_RECORDED_WORK', reason: HQ_OVERVIEW_UNAVAILABLE_REASONS.durableHqWork },
};

vi.mock('../src/components/hq-modern/shell', () => ({
  useHqModern: () => ({ overview, art: 'realistic', view: 'modern', draft: '', setDraft: vi.fn(), openAssistant: vi.fn() }),
  HonCore: () => <span aria-label="HON Core"/>,
}));
import { HqModernDashboard, CompanySnapshot, NeedsAttention } from '../src/components/hq-modern/dashboard';
import { HqExecutiveWorkspace, HqPlannedPage } from '../src/components/hq-modern/pages';
import { HonComposer } from '../src/components/hq-modern/assistant';

describe('HQ Modern foundation', () => {
  it('keeps HQ identities separate and resolves context only from exact static paths', () => {
    expect(HQ_EXECUTIVES.map((item) => item.displayName)).toEqual(['Chase', 'Mia', 'Ethan', 'Olivia', 'Ryan', 'Sophia']);
    expect(hqPageLabel('/hq/executives/chase')).toBe('Chase workspace');
    for (const path of ['/staff/dashboard', '/hq/schools?schoolId=private', '/hq/executives/arbitrary', '/parent']) expect(hqPageLabel(path)).toBe('HQ workspace');
  });

  it('shows verified school counts and preserves unavailable financial, AI and attention facts', () => {
    const snapshot = renderToStaticMarkup(<CompanySnapshot/>);
    expect(snapshot).toContain('2 organizations');
    expect(snapshot).toContain('>3</strong>');
    expect(snapshot).not.toMatch(/MRR|>Unavailable<\/span>/);
    const attention = renderToStaticMarkup(<NeedsAttention/>);
    for (const text of ['Support escalations', 'Failed operations', 'open each list to check it']) expect(attention).toContain(text);
    // The unbuilt Approvals page is off the menus (David, 2026-12-11), so Home no longer sends people there.
    expect(attention).not.toContain('/hq/approvals');
    expect(attention).not.toContain('Unavailable');
    expect(attention).not.toMatch(/\b(0 pending|all clear|resolved|completed)\b/i);
  });

  it('renders the approved dashboard with named executive workspace links and no claimed AI work', () => {
    const html = renderToStaticMarkup(<HqModernDashboard/>);
    for (const executive of HQ_EXECUTIVES) expect(html).toContain(`href="/hq/executives/${executive.executiveKey}"`);
    for (const text of ['HON', 'Needs Your Attention', 'Company at a glance', 'Growth &amp; Referrals', 'Press the arrow to open HON', 'You approve anything important.']) expect(html).toContain(text);
    // Empty tiles are shortcuts, never a dash or an Unavailable badge; no policy jargon on the home page.
    expect(html).not.toMatch(/>—<|>Unavailable<\/span>|Shared Action Engine|Read-only|Verified platform facts|Commercial programs/);
    expect(html).not.toMatch(/\$[\d,]+|Working|Your AI team is on it|Ideal Martial Arts/);
    // The original command stage leads: HON with the six executives around it, then verified counts and program status.
    const order = ['id="hq-team-title"', 'aria-label="Company performance overview"', 'id="hq-commercial-title"', 'id="hq-attention-title"'].map((marker) => html.indexOf(marker));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('the home composer never sends: with no text the arrow is off, and the arrow only opens the real HON panel', () => {
    const html = renderToStaticMarkup(<HonComposer context="Overview"/>);
    expect(html).toContain('Message HON');
    expect(html).toMatch(/<button type="submit" disabled="" aria-label="Continue with HON"/);
    expect(html).not.toMatch(/Microphone|Talk to HON/);
    const source = readFileSync('src/components/hq-modern/assistant.tsx', 'utf8');
    // No fetch or ask in the composer; the drawer hosts the real HQ Ask HON panel for agent "hon".
    expect(source.slice(0, source.indexOf('export function HonAssistant'))).not.toMatch(/fetch|hqHonApi|\.ask\(/);
    expect(source).toContain('<HqHonPanel agentKey="hon" name="HON" compact initialQuestion={draft}/>');
  });

  it('renders explicit planned states for every missing module and never grants business actions', () => {
    for (const path of Object.keys(HQ_PLANNED)) {
      const html = renderToStaticMarkup(<HqPlannedPage pagePath={path}/>);
      expect(html).toContain('Planned');
      expect(html).toContain('Unavailable');
      expect(html).toContain('Nothing here does anything yet');
    }
    expect(Object.keys(HQ_PLANNED)).not.toContain('/hq/growth/contests');
  });

  it('shows each executive workspace from recorded data only (0338): history and performance load, nothing is invented', () => {
    for (const executive of HQ_EXECUTIVES) {
      const html = renderToStaticMarkup(<HqExecutiveWorkspace executiveKey={executive.executiveKey}/>);
      expect(html).toContain(executive.title);
      for (const tab of ['Task history', 'Recommendations', 'Approvals', 'Performance']) expect(html).toContain(tab);
      expect(html).toContain('Reading HQ Ask HON');
      expect(html).not.toContain('Planned integration');
      expect(html).not.toMatch(/\$[\d,]+|Working|Your AI team is on it/);
    }
  });

  it('links only to implemented HQ routes and retains the session gate plus independent strict projection', () => {
    for (const entry of [...HQ_NAV, ...HQ_GROWTH, ...HQ_REVENUE, ...HQ_AI]) expect(existsSync(`src/app${entry.path}/page.tsx`)).toBe(true);
    const layout = readFileSync('src/app/hq/layout.tsx', 'utf8');
    expect(layout.indexOf('await requireVerifiedWebSession()')).toBeLessThan(layout.indexOf('return <HqModernShell>'));
    const shell = readFileSync('src/components/hq-modern/shell.tsx', 'utf8');
    expect(shell).toContain('loadHqOverview(controller.signal)');
    expect(shell).toContain("access.kind === 'ready'");
    expect(shell).not.toMatch(/localStorage|sessionStorage|organizationId|schoolId|familyId|method:\s*'POST'/);
    const route = readFileSync('src/app/hq/executives/[executive]/page.tsx', 'utf8');
    expect(route).toContain('HQ_EXECUTIVES.some'); expect(route).toContain('notFound()');
  });
});
