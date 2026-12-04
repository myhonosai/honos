import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HQ_VIEWS } from '../src/components/hq-modern/catalog';

// Owner 2026-12-03 (light tidy of the app view): Classic retired, fewer stacked bars, banners one at a time.
const home = readFileSync('src/components/home/home.tsx', 'utf8');
const globalCss = readFileSync('src/components/school-shell/shell-global.css', 'utf8');
const shellCss = readFileSync('src/components/school-shell/shell.module.css', 'utf8');

describe('app view tidy', () => {
  it('wraps the Home banners in one slot, in the existing order: setup, tour, plan offer', () => {
    const slot = home.match(/<div data-home-banners="">(.*?)<\/div>/s)?.[1] ?? '';
    const order = ['<SetupCard', '<TourInvite', '<PlanPromotionBanner'].map(tag => slot.indexOf(tag));
    expect(order.every(index => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('shows only the first banner that rendered, and hides the demo-data banner on Home while one shows', () => {
    expect(globalCss).toContain("[data-hon-ui='school'] [data-home-banners] { display: contents; }");
    expect(globalCss).toContain("[data-hon-ui='school'] [data-home-banners] > :not(:first-child) { display: none; }");
    expect(shellCss).toContain('.workspace:has([data-home-banners] > *) [data-demo-banner] { display: none; }');
  });

  it('keeps one school switcher on wide Modern screens and leaves Big Button its own switch', () => {
    expect(shellCss).toMatch(/@media \(min-width: 1100px\) \{ \.shell\[data-hon-layout='topnav'\]:has\(\[data-account-switcher\]\) \[data-school-switch\] \{ display: none; \} \}/);
    expect(shellCss).not.toMatch(/data-hon-layout='cards'\][^{]*\[data-school-switch\]/);
  });

  it('prints the view-saved note only for a failed save', () => {
    expect(shellCss).toMatch(/\.views small:not\(\[data-view-state='ERROR'\]\) \{[^}]*clip: rect\(0 0 0 0\)/);
    expect(shellCss).not.toContain("data-hon-mode='classic'");
  });

  it('offers HQ the same two views', () => {
    expect(HQ_VIEWS.map(view => view.key)).toEqual(['big-button', 'modern']);
  });
});
