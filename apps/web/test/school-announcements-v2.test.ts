import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadSchoolAnnouncementsV2, pinSchoolAnnouncement, publishSchoolAnnouncementV2, AnnouncementsRefusal } from '../src/components/school-announcements/http';
import { audienceText, scheduledInstant } from '../src/components/school-announcements/staff-school-announcements';

// 0799 announcements v2 web client and page: pictures, who sees it, scheduling and pinning.
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';
const P = '44444444-4444-4444-8444-444444444444', M = '55555555-5555-4555-8555-555555555555';
const scope = { organizationId: A, schoolId: B };
const T1 = '2026-11-20T17:00:00.000Z';
const live = { announcementId: C, title: 'Camp', body: 'Sign up.', status: 'PUBLISHED', publishedAt: T1, withdrawnAt: null, version: 1 };
const v2 = { ...live, visibleFrom: T1, audience: { kind: 'ALL' }, pictures: [], pinned: false, state: 'LIVE', phoneAlert: false };
afterEach(() => vi.restoreAllMocks());

describe('announcements v2 http', () => {
  it('reads the v2 list with a plain GET and checks it', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { data: { announcements: [v2], programs: [{ programId: P, name: 'Kids' }], pinnedLimit: 3 } }));
    const out = await loadSchoolAnnouncementsV2(scope);
    expect(out.programs[0]!.name).toBe('Kids');
    expect(fetcher.mock.calls[0]![0]).toBe(`/api/v1/organizations/${A}/schools/${B}/announcements/v2`);
    fetcher.mockResolvedValue(json(200, { data: { announcements: [{ ...v2, author: 'x' }], programs: [], pinnedLimit: 3 } }));
    await expect(loadSchoolAnnouncementsV2(scope)).rejects.toThrow();
  });
  it('sends only the options that differ from a plain post', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json(201, { data: { announcement: live }, meta: { replayed: false } }));
    await publishSchoolAnnouncementV2(scope, 'Camp', 'Sign up.', 'k1', { audience: { kind: 'ALL' }, pictureIds: [], pinned: false });
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ body: JSON.stringify({ title: 'Camp', body: 'Sign up.' }) });
    await publishSchoolAnnouncementV2(scope, 'Camp', 'Sign up.', 'k2', { phoneAlert: true, visibleFrom: T1, audience: { kind: 'PROGRAMS', programIds: [P] }, pictureIds: [M], pinned: true });
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]!.body))).toEqual({ title: 'Camp', body: 'Sign up.', phoneAlert: true, visibleFrom: T1, audience: { kind: 'PROGRAMS', programIds: [P] }, pictureIds: [M], pinned: true });
  });
  it('pins with its own command and checks the answer; the pin limit is a definite refusal', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(200, { data: { announcement: { ...v2, pinned: true, version: 2 } }, meta: { replayed: false } }))
      .mockResolvedValueOnce(json(429, { code: 'SCHOOL_ANNOUNCEMENTS_PIN_LIMIT' }));
    expect((await pinSchoolAnnouncement(scope, C, 1, true, 'k')).announcement.pinned).toBe(true);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`/api/v1/organizations/${A}/schools/${B}/announcements/${C}/pin`);
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ expectedVersion: 1, pinned: true }) });
    expect((init as RequestInit).headers).toMatchObject({ 'X-HON-Human-Command': 'school_announcements.pin', 'Idempotency-Key': 'k' });
    await expect(pinSchoolAnnouncement(scope, C, 2, true, 'k2')).rejects.toBeInstanceOf(AnnouncementsRefusal);
  });
});

describe('announcements v2 page', () => {
  it('a later time is from now up to 60 days ahead', () => {
    const now = new Date('2026-12-01T12:00').getTime();
    expect(scheduledInstant('2026-12-02T09:30', now)).toBe(new Date('2026-12-02T09:30').toISOString());
    expect(scheduledInstant('2026-11-30T09:30', now)).toBeNull();
    expect(scheduledInstant('2027-03-01T09:30', now)).toBeNull();
    expect(scheduledInstant('tomorrow', now)).toBeNull();
  });
  it('says who sees it in words', () => {
    const programs = [{ programId: P, name: 'Little Dragons' }];
    expect(audienceText({ kind: 'ALL' }, programs)).toBe('Every family');
    expect(audienceText({ kind: 'MEMBERS' }, programs)).toBe('Families with a current membership');
    expect(audienceText({ kind: 'PROGRAMS', programIds: [P, M] }, programs)).toBe('Members of Little Dragons, a removed program');
  });
  it('has pictures, audience, when, pin, preview, and Scheduled / Live / Earlier sections', () => {
    const src = readFileSync('src/components/school-announcements/staff-school-announcements.tsx', 'utf8');
    for (const marker of ['data-announcement-pictures', 'data-announcement-audience', 'data-announcement-when', 'announcement-pinned', 'data-announcement-preview',
      'Scheduled announcements', 'Live now', 'Earlier announcements', 'loadSchoolAnnouncementsV2', 'pinSchoolAnnouncement', 'data-announcement-organization']) expect(src).toContain(marker);
  });
});
