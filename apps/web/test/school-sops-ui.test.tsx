import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SchoolSopDetail, SchoolSopSummary } from '@hon/contracts';
import { SchoolSopsView, byCategory, editSopForm, newSopForm, sopCommand } from '../src/components/school-sops/school-sops';
import { schoolSopApi, sopErrorKind } from '../src/components/school-sops/http';
import { sopText } from '../src/components/school-sops/copy';
import { id } from './account-status-fixtures';

const org = id(1), school = id(2), a = id(10), b = id(11), c = id(12), item = id(20);
const scope = { organizationId: org, schoolId: school };
const t = (k: Parameters<typeof sopText>[1], v?: Record<string, string | number>) => sopText('en', k, v);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const signal = () => new AbortController().signal;
const at = '2026-12-05T20:00:00.000Z';
const sop = (over: Partial<SchoolSopSummary> = {}): SchoolSopSummary => ({ sopId: a, title: 'Opening the school', category: 'Front desk', status: 'ACTIVE',
  version: 2, revision: 3, updatedAt: at, acknowledgedAt: null, organization: null, ...over });
const detail = (over: Partial<SchoolSopDetail> = {}): SchoolSopDetail => ({ ...sop(), body: 'Unlock, lights, mats.', ...over });
const list = (canManage: boolean, sops: SchoolSopSummary[]) => ({ state: 'READY' as const, list: { canManage, sops } });
const render = (over: Partial<React.ComponentProps<typeof SchoolSopsView>> = {}) =>
  renderToStaticMarkup(<SchoolSopsView t={t} view={list(false, [sop()])} busy={false} {...over}/>);

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('School CRM staff SOPs (0751)', () => {
  it('shows loading, denied, unavailable and empty states', () => {
    expect(render({ view: { state: 'LOADING' } })).toContain(t('loading'));
    expect(render({ view: { state: 'DENIED' } })).toContain(t('denied'));
    expect(render({ view: { state: 'UNAVAILABLE' } })).toContain(t('retry'));
    expect(render({ view: list(false, []) })).toContain(t('none'));
  });

  it('lets staff read and acknowledge but not write; managers see counts, add, archive, and archived SOPs', () => {
    const staff = render({ view: list(false, [sop(), sop({ sopId: b, title: 'Closing', status: 'ARCHIVED' })]) });
    expect(staff).toContain(t('readNew')); expect(staff).not.toContain(`>${t('add')}<`); expect(staff).not.toContain(`>${t('archive')}<`);
    expect(staff).not.toContain('data-testid="school-sops-archived"');
    const manager = render({ view: list(true, [sop({ staffCount: 5, acknowledgedCount: 2 }), sop({ sopId: b, title: 'Closing', status: 'ARCHIVED' })]) });
    expect(manager).toContain('data-testid="school-sop-counts"'); expect(manager).toContain(t('counts', { read: 2, staff: 5, n: 2 }));
    expect(manager).toContain(`>${t('add')}<`); expect(manager).toContain(`>${t('archive')}<`); expect(manager).toContain(`>${t('restore')}<`);
    expect(manager).toContain('data-testid="school-sops-archived"');
  });

  it('marks a SOP the organization sends as locked: no archive or edit at the location', () => {
    const locked = sop({ organization: { itemId: item, mode: 'LOCKED' } });
    const html = render({ view: list(true, [locked]), open: detail({ organization: { itemId: item, mode: 'LOCKED' } }) });
    expect(html).toContain(t('fromOrg')); expect(html).toContain(t('fromOrgNote'));
    expect(html).not.toContain(`>${t('archive')}<`); expect(html).not.toContain(`>${t('edit')}<`);
  });

  it('opens a SOP with its text, an "I have read this" button until read, and the staff list for managers', () => {
    const open = render({ open: detail() });
    expect(open).toContain('data-testid="school-sop-open"'); expect(open).toContain('Unlock, lights, mats.'); expect(open).toContain(`>${t('readIt')}<`);
    const read = render({ open: detail({ acknowledgedAt: at }) });
    expect(read).not.toContain(`>${t('readIt')}<`); expect(read).toContain(t('readDone', { n: 2 }));
    const managed = render({ view: list(true, [sop()]), open: detail({ staff: [{ principalId: b, name: 'Ana Sample', acknowledgedAt: null }, { principalId: c, name: 'Ben Sample', acknowledgedAt: at }] }) });
    expect(managed).toContain('data-testid="school-sop-staff"'); expect(managed).toContain(`Ana Sample: ${t('staffNotYet')}`); expect(managed).toContain(`Ben Sample: ${t('staffRead')}`);
    expect(managed).toContain(`>${t('edit')}<`);
  });

  it('builds commands from the form and groups active SOPs by category', () => {
    expect(sopCommand(newSopForm())).toBeNull();
    expect(sopCommand({ ...newSopForm(), title: ' Opening ', category: 'Desk', body: 'Text' })).toEqual({ operation: 'CREATE', title: 'Opening', category: 'Desk', body: 'Text' });
    expect(sopCommand({ ...editSopForm(detail()), body: 'New text' })).toMatchObject({ operation: 'UPDATE', sopId: a, expectedRevision: 3, body: 'New text' });
    const groups = byCategory([sop(), sop({ sopId: b, category: 'Mats' }), sop({ sopId: c, status: 'ARCHIVED' })]);
    expect(groups.map((g) => [g.category, g.sops.length])).toEqual([['Front desk', 1], ['Mats', 1]]);
  });

  it('sends each call with its own command marker; acknowledging carries no idempotency key', async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { calls.push([url, init]);
      if (url.endsWith('/acknowledge')) return json({ data: { sopId: a, version: 2, acknowledgedAt: at, replayed: false } });
      if (init.method === 'POST') return json({ data: { operation: 'CREATE', sop: sop(), replayed: false } });
      return json({ data: { canManage: false, sops: [sop()] } }); }));
    expect((await schoolSopApi.list(scope, signal(), () => true)).sops).toHaveLength(1);
    expect(calls[0]![0]).toBe(`/api/v1/organizations/${org}/schools/${school}/sops`);
    expect((calls[0]![1].headers as Record<string, string>)['X-HON-Human-Command']).toBe('school.sop.read');
    await schoolSopApi.command(scope, { operation: 'CREATE', title: 'Opening', category: 'Desk', body: 'Text' }, id(30), signal(), () => true);
    const h1 = calls[1]![1].headers as Record<string, string>;
    expect(h1['X-HON-Human-Command']).toBe('school.sop'); expect(h1['Idempotency-Key']).toBe(id(30));
    await schoolSopApi.acknowledge(scope, a, 2, signal(), () => true);
    const h2 = calls[2]![1].headers as Record<string, string>;
    expect(calls[2]![0]).toBe(`/api/v1/organizations/${org}/schools/${school}/sops/${a}/acknowledge`);
    expect(h2['X-HON-Human-Command']).toBe('school.sop.acknowledge'); expect(h2['Idempotency-Key']).toBeUndefined();
    expect(JSON.parse(String(calls[2]![1].body))).toEqual({ version: 2 });
    await expect(schoolSopApi.read(scope, 'nope', signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
  });

  it('maps server refusals to page states', () => {
    expect(sopErrorKind(403, 'ORGANIZATION_LOCKED')).toBe('LOCKED');
    expect(sopErrorKind(403, 'SOP_FORBIDDEN')).toBe('DENIED');
    expect(sopErrorKind(409, 'SOP_NOT_CURRENT')).toBe('CHANGED');
    expect(sopErrorKind(409, 'SOP_TITLE_EXISTS')).toBe('EXISTS');
    expect(sopErrorKind(409, 'SOP_LIMIT')).toBe('LIMIT');
    expect(sopErrorKind(404, null)).toBe('GONE');
  });

  it('has every SOP phrase in Korean and Spanish', () => {
    for (const k of ['title', 'readIt', 'fromOrg', 'counts'] as const) {
      expect(sopText('ko', k, { read: 1, staff: 2, n: 3 })).not.toBe(sopText('en', k, { read: 1, staff: 2, n: 3 }));
      expect(sopText('es', k, { read: 1, staff: 2, n: 3 })).not.toBe(sopText('en', k, { read: 1, staff: 2, n: 3 }));
    }
  });
});
