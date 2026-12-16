import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';

// QA 2026-12-11: the campaign planner opened empty behind "Load authorized school campaigns" with permission jargon.
const shell = vi.hoisted(() => ({ school: { organizationId: '11111111-1111-4111-8111-111111111111', schoolId: '22222222-2222-4222-8222-222222222222' } as null | { organizationId: string; schoolId: string }, open: [] as (() => void)[] }));
vi.mock('../src/components/school-shell/page-school', () => ({ useShellSchool: () => shell.school, useShellAutoLoad: (org: string, school: string, load: () => void) => { if (org && school) shell.open.push(load); } }));
import { CampaignWorkbench } from '../src/components/campaign-workbench';

afterEach(() => { vi.restoreAllMocks(); shell.open = []; });

it('opens the school campaigns by itself in the shell, in plain words', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [] }));
  const html = renderToStaticMarkup(<CampaignWorkbench />);
  expect(html).toContain('Your campaigns'); expect(html).toContain('Plan a new campaign'); expect(html).toContain('Save campaign');
  for (const gone of ['Load authorized school campaigns', 'marketing.campaign.read', 'Define human planning metadata', 'UTC', 'Save human plan only']) expect(html).not.toContain(gone);
  expect(shell.open).toHaveLength(1);
  shell.open[0]!(); await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  expect(String(fetcher.mock.calls[0]![0])).toBe('/api/v1/marketing/campaigns');
});

it('keeps the manual button and wording outside the shell', () => {
  shell.school = null;
  const html = renderToStaticMarkup(<CampaignWorkbench />);
  expect(html).toContain('Load authorized school campaigns'); expect(shell.open).toHaveLength(0);
});
