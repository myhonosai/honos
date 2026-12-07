import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BeltTestDetail, BeltTestStudent } from '@hon/contracts';
import {
  BeltTestsView, beltFormCommand, canPromoteStudent, csvCell, editBeltForm, feeCents, matches, newBeltForm, rosterCsv, statusOf,
} from '../src/components/belt-tests/belt-tests';
import { beltTestApi, beltTestErrorKind } from '../src/components/belt-tests/http';
import { beltText } from '../src/components/belt-tests/copy';
import { certificateStudioText, templateDesignName } from '../src/components/belt-tests/certificates';
import { mergeDays, testingRows } from '../src/components/design-editor/certificate-print';
import { uploadedCertificateDocument, CERTIFICATE_TEMPLATE_IDS } from '../src/components/design-editor/certificate-templates';
import { designFields } from '../src/components/design-editor/certificate-fields';
import { validateSaveCreativeDesignInput } from '@hon/contracts';
import { id } from './account-status-fixtures';

const org = id(1), school = id(2), cur = id(3), test = id(4), white = id(5), yellow = id(6), e1 = id(10), e2 = id(11), e3 = id(12), c1 = id(20), c2 = id(21);
const scope = { organizationId: org, schoolId: school };
const t = (k: Parameters<typeof beltText>[1], v?: Record<string, string | number>) => beltText('en', k, v);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const signal = () => new AbortController().signal;
const d1 = '2026-12-03T18:00:00.000Z', d2 = '2026-12-04T18:00:00.000Z';
const student = (over: Partial<BeltTestStudent> = {}): BeltTestStudent => ({ enrollmentId: e1, givenName: 'Mia', familyName: 'Park', active: true, currentRankId: white,
  currentRankName: 'White', candidateId: c1, candidateVersion: 1, result: 'PENDING', testing: true, testDate: d1, paid: false, beltSize: '3', nextRankId: yellow,
  decision: null, ...over });
const detail = (over: Partial<BeltTestDetail> = {}): BeltTestDetail => ({ testId: test, name: 'Dec 2026', status: 'OPEN', curriculumId: cur, curriculumName: 'Taekwondo',
  startsAt: d1, dates: [d1, d2], kind: 'REGULAR', feeCents: 55000, paymentItem: 'Color / Stripe test', location: 'Main dojo', revision: 2,
  ranks: [{ rankId: white, name: 'White', order: 1, color: null }, { rankId: yellow, name: 'Yellow', order: 2, color: null }],
  students: [student(), student({ enrollmentId: e2, givenName: 'Leo', familyName: 'Kim', candidateId: c2, testing: false, result: 'WITHDRAWN', paid: false, testDate: null }),
    student({ enrollmentId: e3, givenName: '=cmd', familyName: 'Lee', candidateId: null, candidateVersion: null, result: null, testing: false, testDate: null, beltSize: null })],
  summary: { eligible: 3, registered: 1, paid: 0, unpaidCents: 55000 }, ...over });
const page = (canPromote = true, t0: BeltTestDetail | null = detail()) => ({ state: 'READY' as const, page: { canPromote, curricula: [{ curriculumId: cur, name: 'Taekwondo' }],
  tests: t0 ? [t0] : [], test: t0 } });
const render = (over: Partial<React.ComponentProps<typeof BeltTestsView>> = {}) =>
  renderToStaticMarkup(<BeltTestsView t={t} language="en" view={page()} busy={false} {...over}/>);

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Belt test page (0757), like the Manus CRM', () => {
  it('shows loading, denied, unavailable and no-test states', () => {
    expect(render({ view: { state: 'LOADING' } })).toContain(t('loading'));
    expect(render({ view: { state: 'DENIED' } })).toContain(t('denied'));
    expect(render({ view: { state: 'UNAVAILABLE' } })).toContain(t('retry'));
    const none = render({ view: page(true, null) });
    expect(none).toContain(t('noTests')); expect(none).toContain(t('newTest')); expect(none).not.toContain('data-testid="belt-test-roster"');
  });

  it('shows the test header, the four tiles and one card per student', () => {
    const html = render();
    expect(html).toContain('Dec 2026'); expect(html).toContain(t('kindREGULAR')); expect(html).toContain('$550.00'); expect(html).toContain('Main dojo');
    expect(html).toContain('Color / Stripe test');
    for (const k of ['eligible', 'registered', 'paid', 'revenue'] as const) expect(html).toContain(t(k));
    expect((html.match(/data-testid="belt-test-student"/g) ?? []).length).toBe(3);
    expect(html).toContain(t('exportExcel')); expect(html).toContain(t('addAll', { n: 1 }));
    expect(html).toContain(`/staff/testing/certificates?test=${test}`);
    for (const href of ['/staff/testing/readiness', '/staff/testing/registrations', '/staff/testing/candidates/register', '/staff/testing/candidates/grade', '/staff/testing/scorecards'])
      expect(html).toContain(`href="${href}"`);
  });

  it('shows Promote only to people who may promote, and only for a testing student with a next rank', () => {
    expect((render().match(/>Promote</g) ?? []).length).toBe(1);
    expect(render({ view: page(false) })).not.toContain('>Promote<');
    expect(render({ view: page(false) })).toContain(t('noPromote'));
    expect(canPromoteStudent(student())).toBe(true);
    expect(canPromoteStudent(student({ nextRankId: null }))).toBe(false);
    expect(canPromoteStudent(student({ decision: 'PROMOTED', result: 'PASSED' }))).toBe(false);
    expect(canPromoteStudent(student({ result: 'NOT_PASSED' }))).toBe(false);
    expect(canPromoteStudent(student({ testing: false }))).toBe(false);
    const confirm = render({ confirming: e1 });
    expect(confirm).toContain(t('promoteConfirm', { name: 'Mia Park', rank: 'Yellow' }));
  });

  it('locks the roster on a closed test', () => {
    const html = render({ view: page(true, detail({ status: 'COMPLETED' })) });
    expect(html).toContain(t('closed'));
    expect(html).toMatch(/<button type="button" class="[^"]*" disabled="">Add everyone \(1\)/);
  });

  it('chips, search and statuses read plainly', () => {
    expect(statusOf(student()).key).toBe('statusPending');
    expect(statusOf(student({ testing: false })).key).toBe('wontTest');
    expect(statusOf(student({ candidateId: null })).key).toBe('notOnList');
    expect(statusOf(student({ decision: 'PROMOTED' })).key).toBe('promoted');
    expect(matches(student(), 'park')).toBe(true); expect(matches(student(), 'white')).toBe(true); expect(matches(student(), 'zed')).toBe(false);
    expect(render({ query: 'zzz' })).toContain(t('noMatch'));
  });

  it('turns the new-test form into the exact command, and refuses a bad fee, no dates or repeated dates', () => {
    const f = { ...newBeltForm([{ curriculumId: cur, name: 'Taekwondo' }]), name: ' Dec 2026 ', fee: '$550', paymentItem: 'Color', dates: ['2026-12-03T10:00', ''] };
    const cmd = beltFormCommand(f)!;
    expect(cmd).toMatchObject({ operation: 'CREATE_TEST', curriculumId: cur, name: 'Dec 2026', kind: 'REGULAR', feeCents: 55000, paymentItem: 'Color', location: null });
    expect((cmd as { dates: string[] }).dates).toEqual([new Date('2026-12-03T10:00').toISOString()]);
    expect(beltFormCommand({ ...f, fee: 'abc' })).toBeNull();
    expect(beltFormCommand({ ...f, dates: [''] })).toBeNull();
    expect(beltFormCommand({ ...f, dates: ['2026-12-03T10:00', '2026-12-03T10:00'] })).toBeNull();
    expect(beltFormCommand({ ...f, curriculumId: '' })).toBeNull();
    expect(feeCents('')).toBe(0); expect(feeCents('1,234.5')).toBe(123450); expect(feeCents('100001')).toBeNull();
    const edit = beltFormCommand(editBeltForm(detail()))!;
    expect(edit).toMatchObject({ operation: 'UPDATE_TEST', testId: test, expectedRevision: 2, feeCents: 55000, dates: [d1, d2] });
    expect(edit).not.toHaveProperty('curriculumId');
  });

  it('exports the roster as a CSV Excel opens, with formula text made safe', () => {
    const csv = rosterCsv(detail(), t, 'en');
    expect(csv.startsWith('﻿"Student","Current belt"')).toBe(true);
    expect(csv).toContain('"Mia Park","White","Testing"');
    expect(csv).toContain(`"'=cmd Lee"`);
    expect(csvCell('-1+1')).toBe(`"'-1+1"`); expect(csvCell('a "b"')).toBe('"a ""b"""');
  });

  it('reads and commands with their own markers and keys; refusals map to page messages', async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { calls.push([url, init]);
      if (init.method === 'POST') return json({ data: { operation: 'SET_PAID', testId: test, enrollmentId: e1, replayed: false } });
      return json({ data: { canPromote: true, curricula: [], tests: [], test: null } }); }));
    await beltTestApi.read(scope, null, signal(), () => true);
    expect(calls[0]![0]).toBe(`/api/v1/organizations/${org}/schools/${school}/belt-tests`);
    expect((calls[0]![1].headers as Record<string, string>)['X-HON-Human-Command']).toBe('belt-test.read');
    await beltTestApi.read(scope, test, signal(), () => true);
    expect(calls[1]![0]).toBe(`/api/v1/organizations/${org}/schools/${school}/belt-tests/${test}`);
    await beltTestApi.command(scope, { operation: 'SET_PAID', testId: test, enrollmentId: e1, paid: true }, id(30), signal(), () => true);
    const h = calls[2]![1].headers as Record<string, string>;
    expect(h['X-HON-Human-Command']).toBe('belt-test'); expect(h['Idempotency-Key']).toBe(id(30));
    await expect(beltTestApi.read(scope, 'nope', signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
    expect(beltTestErrorKind(409, 'VERSION_CONFLICT')).toBe('CHANGED');
    expect(beltTestErrorKind(409, 'BELT_TEST_ALREADY_DECIDED')).toBe('DECIDED');
    expect(beltTestErrorKind(409, 'BELT_TEST_NEXT_RANK_REQUIRED')).toBe('NEXT_RANK');
    expect(beltTestErrorKind(403, null)).toBe('DENIED'); expect(beltTestErrorKind(404, null)).toBe('GONE'); expect(beltTestErrorKind(500, null)).toBe('UNKNOWN');
  });

  it('has every word in Korean and Spanish', () => {
    for (const k of ['title', 'roster', 'promoteConfirm', 'errUNKNOWN', 'toolRegister'] as const) {
      expect(beltText('ko', k)).not.toBe(beltText('en', k)); expect(beltText('es', k)).not.toBe(beltText('en', k));
    }
    expect(certificateStudioText('ko', 'step1')).not.toBe(certificateStudioText('en', 'step1'));
  });

  it('opens from /staff/testing with a verified session', () => {
    const route = readFileSync('src/app/staff/testing/page.tsx', 'utf8');
    expect(route).toContain('await requireVerifiedWebSession()');
    expect(readFileSync('public/manus-routes.json', 'utf8')).toContain('"/staff/testing"');
    expect(readFileSync('src/app/staff/testing/certificates/records/page.tsx', 'utf8')).toContain('TestingCertificateWorkbench');
  });
});

describe('Belt certificates merge (0757)', () => {
  it('offers six ready looks and names each design by its look', () => {
    expect(CERTIFICATE_TEMPLATE_IDS).toHaveLength(6);
    expect(templateDesignName('en', 'certificate-blackbelt')).toBe('Belt certificate · Black belt');
  });

  it('an uploaded design fills the page with the locked picture and places the fill-in fields on top', () => {
    const doc = uploadedCertificateDocument(id(40), 'en');
    const [picture, ...rest] = doc.pages[0]!.elements;
    expect(picture).toMatchObject({ kind: 'image', imageId: id(40), x: 0, y: 0, w: 792, h: 612, locked: true });
    expect(rest.every(e => e.kind === 'text')).toBe(true);
    expect(designFields(doc).used).toEqual(expect.arrayContaining(['student_name', 'rank', 'instructor', 'date']));
    expect(() => validateSaveCreativeDesignInput({ designId: null, expectedVersion: 0, name: 'Mine', sizeCode: 'CERTIFICATE_LETTER', document: doc })).not.toThrow();
  });

  it('prints for everyone testing (before the test) with their next rank, and merges test days once each', () => {
    const rows = testingRows(detail());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ candidateId: c1, givenName: 'Mia', targetRankName: 'Yellow', curriculumName: 'Taekwondo', testingEventId: test });
    const days = mergeDays([{ testingEventId: test, name: 'Dec', startsAt: d1 }], [{ testingEventId: test.toUpperCase(), name: 'Dec', startsAt: d1 },
      { testingEventId: id(50), name: 'Jan', startsAt: '2027-01-10T18:00:00.000Z' }]);
    expect(days.map(d => d.name)).toEqual(['Jan', 'Dec']);
  });
});
