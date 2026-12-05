import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MembershipAgreementRead, SchoolOrganizationAgreement } from '@hon/contracts';
import { SchoolAgreementView, organizationReadFallback, publishDrafts, shownText, unsaved, type SchoolAgreementViewProps } from '../src/components/school-agreement/school-agreement';
import { AgreementError, agreementErrorKind, schoolAgreementApi } from '../src/components/school-agreement/http';
import { schoolAgreementText } from '../src/components/school-agreement/copy';
import { OrganizationCrmError, schoolOrganizationAgreementApi } from '../src/components/organization-crm/http';
import { SCHOOL_SHELL_NAV, schoolShellActiveRoute } from '../src/components/school-shell/catalog';
import { id } from './account-status-fixtures';

const t = (k: Parameters<typeof schoolAgreementText>[1], v?: Record<string, string | number>) => schoolAgreementText('en', k, v);
const school = id(1), org = id(2), key = id(3), versionId = id(4), itemId = id(5);
const digest = 'a'.repeat(64), at = '2026-12-05T10:00:00.000Z';
const read = (over: Partial<MembershipAgreementRead> = {}): MembershipAgreementRead => ({
  drafts: [{ language: 'en', title: 'Agreement', body: 'Synthetic text.', version: 2, updatedAt: at }],
  current: { versionId, number: 1, publishedAt: at, texts: [{ language: 'en', title: 'Agreement', body: 'Synthetic text.', digest }] },
  versions: [{ versionId, number: 1, publishedAt: at, languages: ['en'], signatures: 3 }],
  summary: { covered: 5, signed: 3, needsNewVersion: 1, notSigned: 1 }, ...over });
const orgAgreement = (over: Partial<SchoolOrganizationAgreement> = {}): SchoolOrganizationAgreement => ({ itemId, mode: 'LOCKED', agreementVersionId: versionId,
  deliveredVersion: 1, latestVersion: 1, localChanged: false, newerVersion: false, ...over });
const view = (p: Partial<SchoolAgreementViewProps>) => renderToStaticMarkup(<SchoolAgreementView t={t} view={{ state: 'READY', read: read(), org: null }} busy={false}
  edits={{}} responsible={false} {...p}/>);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const signal = () => new AbortController().signal;
afterEach(() => vi.unstubAllGlobals());

describe('School CRM membership agreement page', () => {
  it('shows the published version, who signed, a draft form per language and the versions; publish needs saved drafts and the responsibility box', () => {
    const html = view({});
    expect(html).toContain(t('current', { n: 1 })); expect(html).toContain('3 of 5 members signed');
    for (const l of ['en', 'ko', 'es']) expect(html).toContain(`data-testid="school-agreement-${l}"`);
    expect(html).toContain('data-testid="school-agreement-versions"'); expect(html).toContain('Version 1 · EN · 3 signed');
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""/);
    expect(view({ responsible: true })).not.toMatch(/<button type="submit"[^>]*disabled=""/);
    expect(view({ responsible: true, edits: { en: { title: 'Agreement', body: 'Changed' } } })).toContain(t('publishNeedsSave'));
    expect(view({ view: { state: 'READY', read: read({ current: null, versions: [], drafts: [] }), org: null } })).toContain(t('notPublished'));
  });

  it('an agreement the organization Locked is read-only; a Starting point one with a newer group version offers Take update', () => {
    const locked = view({ view: { state: 'READY', read: read(), org: orgAgreement() } });
    expect(locked).toContain(t('orgLocked')); expect(locked).not.toContain('data-testid="school-agreement-form"'); expect(locked).toContain('data-testid="school-agreement-text"');
    const starting = view({ view: { state: 'READY', read: read(), org: orgAgreement({ mode: 'STARTING_POINT', newerVersion: true, latestVersion: 3 }) } });
    expect(starting).toContain(t('orgStarting')); expect(starting).toContain(t('takeUpdate')); expect(starting).toContain('data-testid="school-agreement-form"');
    expect(starting).toContain(t('orgNewer', { n: 3 }));
  });

  it('tracks unsaved edits per language and publishes every saved draft by version', () => {
    const r = read({ drafts: [...read().drafts, { language: 'es', title: 'Acuerdo', body: 'Texto.', version: 1, updatedAt: at }] });
    expect(shownText(r, {}, 'ko')).toEqual({ title: '', body: '' });
    expect(unsaved(r, { en: { title: 'Agreement', body: 'Synthetic text.' } }, 'en')).toBe(false);
    expect(unsaved(r, { ko: { title: 'x', body: '' } }, 'ko')).toBe(true);
    expect(publishDrafts(r, {})).toEqual([{ language: 'en', version: 2 }, { language: 'es', version: 1 }]);
    expect(publishDrafts(r, { es: { title: 'Acuerdo', body: 'Otro' } })).toBeNull();
    expect(publishDrafts(read({ drafts: [] }), {})).toBeNull();
  });

  it('sends closed bodies with the 0463 command marker; maps Locked and conflicts', async () => {
    const f = vi.fn(async () => json({ data: { record: { language: 'en', title: 'A', body: 'B', version: 3, updatedAt: at }, replayed: false } }));
    vi.stubGlobal('fetch', f);
    await schoolAgreementApi.saveDraft({ schoolId: school, language: 'en', title: 'A', body: 'B', expectedVersion: 2 }, key, signal(), () => true);
    const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe('/api/v1/school/membership-agreement/draft');
    expect((init.headers as Record<string, string>)['X-HON-Human-Command']).toBe('membership-agreement');
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe(key);
    await expect(schoolAgreementApi.saveDraft({ schoolId: school, language: 'en', title: ' bad', body: 'B', expectedVersion: 0 }, key, signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
    vi.stubGlobal('fetch', vi.fn(async () => json({ code: 'ORGANIZATION_LOCKED' }, 409)));
    await expect(schoolAgreementApi.publish({ schoolId: school, expectedNumber: 1, drafts: [{ language: 'en', version: 2 }], schoolResponsible: true }, key, signal(), () => true))
      .rejects.toBeInstanceOf(AgreementError);
    expect(agreementErrorKind(409, 'ORGANIZATION_LOCKED')).toBe('LOCKED');
    expect(agreementErrorKind(409, 'MEMBERSHIP_AGREEMENT_VERSION_CONFLICT')).toBe('CHANGED');
    expect(agreementErrorKind(400, 'MEMBERSHIP_AGREEMENT_UNCHANGED')).toBe('UNCHANGED');
    const g = vi.fn(async () => json({ data: { schoolId: school, result: 'UPDATED', agreementVersionId: versionId } })); vi.stubGlobal('fetch', g);
    await schoolOrganizationAgreementApi.takeUpdate({ organizationId: org, schoolId: school }, itemId, key, signal(), () => true);
    const [p2, i2] = g.mock.calls[0] as unknown as [string, RequestInit];
    expect(p2).toBe(`/api/v1/organizations/${org}/schools/${school}/membership-agreement/organization/${itemId}/take-update`);
    expect((i2.headers as Record<string, string>)['X-HON-Human-Command']).toBe('organization-crm.agreement.take-update');
  });

  it('is in Settings and the route manifest, and keeps nothing on the device', () => {
    expect(schoolShellActiveRoute('/staff/settings/membership-agreement')).toBeTruthy();
    expect(JSON.stringify(SCHOOL_SHELL_NAV)).toContain('/staff/settings/membership-agreement');
    const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8'));
    expect(manifest.routes.filter((r: { path: string }) => r.path === '/staff/settings/membership-agreement')).toHaveLength(1);
    for (const file of ['src/components/school-agreement/school-agreement.tsx', 'src/components/school-agreement/http.ts'])
      expect(readFileSync(file, 'utf8')).not.toMatch(/localStorage|sessionStorage|indexedDB/);
  });
  it('treats only a refused organization read as "not from the organization"', () => {
    expect(organizationReadFallback(new OrganizationCrmError('DENIED'))).toEqual({ agreement: null });
    for (const [kind, out] of [['UNKNOWN', 'UNKNOWN'], ['GONE', 'UNKNOWN'], ['SESSION', 'SESSION']] as const) {
      let caught: unknown; try { organizationReadFallback(new OrganizationCrmError(kind)); } catch (e) { caught = e; }
      expect(caught instanceof AgreementError && caught.kind).toBe(out);
    }
    let other: unknown; try { organizationReadFallback(new TypeError('network')); } catch (e) { other = e; }
    expect(other instanceof AgreementError && other.kind).toBe('UNKNOWN');
  });
});
