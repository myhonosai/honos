/**
 * School announcements (0576). Staff with family_messages.manage post a short announcement to every family of their school
 * from the CRM; families see the live ones from the last 60 days on the HON Family app's Home screen. A posted announcement
 * never changes; staff can take it down once. Nothing is texted or emailed, and families never see who posted it. A phone alert
 * (0658) goes out only when staff tick "Also send as a phone alert" (phoneAlert true) on that post.
 */
export const SCHOOL_ANNOUNCEMENT_STATUSES = ['PUBLISHED', 'WITHDRAWN'] as const;
export type SchoolAnnouncementStatus = (typeof SCHOOL_ANNOUNCEMENT_STATUSES)[number];
export const SCHOOL_ANNOUNCEMENT_LIMITS = { title: 120, body: 2000, family: 20, staff: 100 } as const;

export interface FamilySchoolAnnouncement { announcementId: string; title: string; body: string; publishedAt: string }
export interface ParentSchoolAnnouncements { schoolName: string; announcements: FamilySchoolAnnouncement[] }
export interface SchoolAnnouncement extends FamilySchoolAnnouncement { status: SchoolAnnouncementStatus; withdrawnAt: string | null; version: number }
export interface SchoolAnnouncements { announcements: SchoolAnnouncement[] }
export interface SchoolAnnouncementReceipt { announcement: SchoolAnnouncement }
/** phoneAlert (0658): staff ticked "Also send as a phone alert". Omitted means no alert. 0799 adds the optional schedule
 * (visibleFrom, up to 60 days ahead), audience (omitted means everyone), up to 4 media-library pictures and pinned. */
export interface PublishSchoolAnnouncementInput {
  title: string; body: string; phoneAlert?: boolean; visibleFrom?: string; audience?: AnnouncementAudience; pictureIds?: string[]; pinned?: boolean;
}
export interface WithdrawSchoolAnnouncementInput { announcementId: string; expectedVersion: number }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const TITLE_CONTROL = /[\u0000-\u001f\u007f]/;
const BODY_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function invalid(): never { throw new Error('Invalid school announcement data.'); }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key))) invalid();
  return row;
}
function uuid(value: unknown): string { if (typeof value !== 'string' || !UUID.test(value)) invalid(); return value; }
function instant(value: unknown): string {
  if (typeof value !== 'string' || !INSTANT.test(value) || new Date(value).toISOString() !== value) invalid();
  return value;
}
export function isSchoolAnnouncementTitle(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= SCHOOL_ANNOUNCEMENT_LIMITS.title && value.trim() !== '' && !TITLE_CONTROL.test(value);
}
export function isSchoolAnnouncementBody(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= SCHOOL_ANNOUNCEMENT_LIMITS.body && value.replace(/[ \t\r\n]/g, '') !== '' && !BODY_CONTROL.test(value);
}
function title(value: unknown): string { if (!isSchoolAnnouncementTitle(value)) invalid(); return value; }
function body(value: unknown): string { if (!isSchoolAnnouncementBody(value)) invalid(); return value; }
function newestFirst<T extends { publishedAt: string }>(list: T[]): T[] {
  if (list.some((x, i) => i > 0 && x.publishedAt > list[i - 1]!.publishedAt)) invalid();
  if (new Set(list.map(x => (x as unknown as { announcementId: string }).announcementId)).size !== list.length) invalid();
  return list;
}

const PUBLISH_OPTIONAL = ['phoneAlert', 'visibleFrom', 'audience', 'pictureIds', 'pinned'] as const;
export function validatePublishSchoolAnnouncementInput(value: unknown): PublishSchoolAnnouncementInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const present = PUBLISH_OPTIONAL.filter(key => Object.hasOwn(value, key));
  const row = record(value, ['title', 'body'].concat(present));
  if (present.includes('phoneAlert') && typeof row.phoneAlert !== 'boolean') invalid();
  if (present.includes('pinned') && typeof row.pinned !== 'boolean') invalid();
  const out: PublishSchoolAnnouncementInput = { title: title(row.title), body: body(row.body), ...(row.phoneAlert === true ? { phoneAlert: true } : {}) };
  if (present.includes('visibleFrom')) out.visibleFrom = instant(row.visibleFrom);
  if (present.includes('audience')) {
    const audience = verifyAnnouncementAudience(row.audience);
    if (audience.kind !== 'ALL') out.audience = audience;
  }
  if (present.includes('pictureIds')) {
    if (!Array.isArray(row.pictureIds) || row.pictureIds.length > ANNOUNCEMENT_PICTURE_LIMIT) invalid();
    const pictureIds = row.pictureIds.map(uuid);
    if (new Set(pictureIds).size !== pictureIds.length) invalid();
    if (pictureIds.length) out.pictureIds = pictureIds;
  }
  if (row.pinned === true) out.pinned = true;
  return out;
}
export function validateWithdrawSchoolAnnouncementInput(value: unknown): WithdrawSchoolAnnouncementInput {
  const row = record(value, ['announcementId', 'expectedVersion']);
  if (!Number.isSafeInteger(row.expectedVersion) || (row.expectedVersion as number) < 1 || (row.expectedVersion as number) > 999_999_999) invalid();
  return { announcementId: uuid(row.announcementId), expectedVersion: row.expectedVersion as number };
}

function familyItem(value: unknown): FamilySchoolAnnouncement {
  const row = record(value, ['announcementId', 'title', 'body', 'publishedAt']);
  return { announcementId: uuid(row.announcementId), title: title(row.title), body: body(row.body), publishedAt: instant(row.publishedAt) };
}
export function verifyParentSchoolAnnouncements(value: unknown): ParentSchoolAnnouncements {
  const row = record(value, ['schoolName', 'announcements']);
  if (typeof row.schoolName !== 'string' || !row.schoolName.trim() || row.schoolName.length > 200 || TITLE_CONTROL.test(row.schoolName)) invalid();
  if (!Array.isArray(row.announcements) || row.announcements.length > SCHOOL_ANNOUNCEMENT_LIMITS.family) invalid();
  return { schoolName: row.schoolName, announcements: newestFirst(row.announcements.map(familyItem)) };
}

export function verifySchoolAnnouncement(value: unknown): SchoolAnnouncement {
  const row = record(value, ['announcementId', 'title', 'body', 'status', 'publishedAt', 'withdrawnAt', 'version']);
  if (typeof row.status !== 'string' || !(SCHOOL_ANNOUNCEMENT_STATUSES as readonly string[]).includes(row.status)) invalid();
  if (!Number.isSafeInteger(row.version) || (row.version as number) < 1) invalid();
  const status = row.status as SchoolAnnouncementStatus;
  const withdrawnAt = row.withdrawnAt === null ? null : instant(row.withdrawnAt);
  // 0799: pinning moves a live announcement's version on, so a PUBLISHED one may be past version 1.
  if ((status === 'WITHDRAWN') !== (withdrawnAt !== null) || (status === 'WITHDRAWN' && (row.version as number) < 2)) invalid();
  return { announcementId: uuid(row.announcementId), title: title(row.title), body: body(row.body), status, publishedAt: instant(row.publishedAt), withdrawnAt,
    version: row.version as number };
}
export function verifySchoolAnnouncements(value: unknown): SchoolAnnouncements {
  const row = record(value, ['announcements']);
  if (!Array.isArray(row.announcements) || row.announcements.length > SCHOOL_ANNOUNCEMENT_LIMITS.staff) invalid();
  return { announcements: newestFirst(row.announcements.map(verifySchoolAnnouncement)) };
}
export function verifySchoolAnnouncementReceipt(value: unknown, expected: { title?: string; body?: string; announcementId?: string; status: SchoolAnnouncementStatus }): SchoolAnnouncementReceipt {
  const row = record(value, ['announcement']);
  const announcement = verifySchoolAnnouncement(row.announcement);
  if (announcement.status !== expected.status || (expected.title !== undefined && announcement.title !== expected.title)
    || (expected.body !== undefined && announcement.body !== expected.body) || (expected.announcementId !== undefined && announcement.announcementId !== expected.announcementId)) invalid();
  return { announcement };
}

// ---------- 0799: pictures, audience, scheduling and pinning ----------
export const ANNOUNCEMENT_PICTURE_LIMIT = 4;
export const ANNOUNCEMENT_PIN_LIMIT = 3;
export const ANNOUNCEMENT_PROGRAM_LIMIT = 10;
export const ANNOUNCEMENT_SCHEDULE_DAYS = 60;
export const ANNOUNCEMENT_STATES = ['SCHEDULED', 'LIVE', 'EXPIRED', 'TAKEN_DOWN'] as const;
export type AnnouncementState = (typeof ANNOUNCEMENT_STATES)[number];
/** Who sees an announcement: everyone, families with a current membership, or members of some programs. */
export type AnnouncementAudience = { kind: 'ALL' } | { kind: 'MEMBERS' } | { kind: 'PROGRAMS'; programIds: string[] };
export interface StaffAnnouncementPicture { mediaId: string; title: string; linkToken: string | null }
export interface SchoolAnnouncementV2 extends SchoolAnnouncement {
  visibleFrom: string; audience: AnnouncementAudience; pictures: StaffAnnouncementPicture[]; pinned: boolean; state: AnnouncementState; phoneAlert: boolean;
}
export interface AnnouncementProgram { programId: string; name: string }
export interface SchoolAnnouncementsV2 { announcements: SchoolAnnouncementV2[]; programs: AnnouncementProgram[]; pinnedLimit: number }
export interface PinSchoolAnnouncementInput { announcementId: string; expectedVersion: number; pinned: boolean }
export interface PinSchoolAnnouncementReceipt { announcement: SchoolAnnouncementV2 }
/** A picture as the database gives it to a family (a still-READY picture's public link token). */
export interface FamilyAnnouncementPictureRecord { linkToken: string; width: number; height: number }
/** A picture as the API gives it to the app: the public /m/<token> address. */
export interface FamilyAnnouncementPicture { url: string; width: number; height: number }
export interface FamilySchoolAnnouncementV2Record extends FamilySchoolAnnouncement { pinned: boolean; pictures: FamilyAnnouncementPictureRecord[] }
export interface FamilySchoolAnnouncementV2 extends FamilySchoolAnnouncement { pinned: boolean; pictures: FamilyAnnouncementPicture[] }
export interface ParentSchoolAnnouncementsV2Record { schoolName: string; announcements: FamilySchoolAnnouncementV2Record[] }
export interface ParentSchoolAnnouncementsV2 { schoolName: string; announcements: FamilySchoolAnnouncementV2[] }

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
function token(value: unknown): string { if (typeof value !== 'string' || !TOKEN.test(value)) invalid(); return value; }
function size(value: unknown): number { if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > 20000) invalid(); return value as number; }
function label(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || TITLE_CONTROL.test(value)) invalid();
  return value;
}

export function verifyAnnouncementAudience(value: unknown): AnnouncementAudience {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const kind = (value as Record<string, unknown>).kind;
  if (kind === 'ALL' || kind === 'MEMBERS') { record(value, ['kind']); return { kind }; }
  const row = record(value, ['kind', 'programIds']);
  if (row.kind !== 'PROGRAMS' || !Array.isArray(row.programIds) || row.programIds.length < 1 || row.programIds.length > ANNOUNCEMENT_PROGRAM_LIMIT) invalid();
  const programIds = row.programIds.map(uuid);
  if (new Set(programIds).size !== programIds.length) invalid();
  return { kind: 'PROGRAMS', programIds };
}

export function validatePinSchoolAnnouncementInput(value: unknown): PinSchoolAnnouncementInput {
  const row = record(value, ['announcementId', 'expectedVersion', 'pinned']);
  if (!Number.isSafeInteger(row.expectedVersion) || (row.expectedVersion as number) < 1 || (row.expectedVersion as number) > 999_999_999) invalid();
  if (typeof row.pinned !== 'boolean') invalid();
  return { announcementId: uuid(row.announcementId), expectedVersion: row.expectedVersion as number, pinned: row.pinned };
}

export function verifySchoolAnnouncementV2(value: unknown): SchoolAnnouncementV2 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const all = value as Record<string, unknown>;
  const extra = ['visibleFrom', 'audience', 'pictures', 'pinned', 'state', 'phoneAlert'];
  const row = record(value, ['announcementId', 'title', 'body', 'status', 'publishedAt', 'withdrawnAt', 'version'].concat(extra));
  const base = verifySchoolAnnouncement(Object.fromEntries(Object.entries(all).filter(entry => !extra.includes(entry[0]))));
  const visibleFrom = instant(row.visibleFrom);
  if (visibleFrom < base.publishedAt) invalid();
  if (typeof row.pinned !== 'boolean' || typeof row.phoneAlert !== 'boolean') invalid();
  if (typeof row.state !== 'string' || !(ANNOUNCEMENT_STATES as readonly string[]).includes(row.state)) invalid();
  const state = row.state as AnnouncementState;
  if ((state === 'TAKEN_DOWN') !== (base.status === 'WITHDRAWN')) invalid();
  if (!Array.isArray(row.pictures) || row.pictures.length > ANNOUNCEMENT_PICTURE_LIMIT) invalid();
  const pictures = row.pictures.map(item => {
    const picture = record(item, ['mediaId', 'title', 'linkToken']);
    return { mediaId: uuid(picture.mediaId), title: label(picture.title), linkToken: picture.linkToken === null ? null : token(picture.linkToken) };
  });
  return { ...base, visibleFrom, audience: verifyAnnouncementAudience(row.audience), pictures, pinned: row.pinned, state, phoneAlert: row.phoneAlert };
}
export function verifySchoolAnnouncementsV2(value: unknown): SchoolAnnouncementsV2 {
  const row = record(value, ['announcements', 'programs', 'pinnedLimit']);
  if (row.pinnedLimit !== ANNOUNCEMENT_PIN_LIMIT) invalid();
  if (!Array.isArray(row.announcements) || row.announcements.length > SCHOOL_ANNOUNCEMENT_LIMITS.staff) invalid();
  if (!Array.isArray(row.programs) || row.programs.length > 500) invalid();
  const programs = row.programs.map(item => { const p = record(item, ['programId', 'name']); return { programId: uuid(p.programId), name: label(p.name) }; });
  if (new Set(programs.map(p => p.programId)).size !== programs.length) invalid();
  return { announcements: newestFirst(row.announcements.map(verifySchoolAnnouncementV2)), programs, pinnedLimit: ANNOUNCEMENT_PIN_LIMIT };
}
export function verifyPinSchoolAnnouncementReceipt(value: unknown, expected: PinSchoolAnnouncementInput): PinSchoolAnnouncementReceipt {
  const row = record(value, ['announcement']);
  const announcement = verifySchoolAnnouncementV2(row.announcement);
  if (announcement.announcementId !== expected.announcementId || announcement.pinned !== expected.pinned || announcement.status !== 'PUBLISHED') invalid();
  return { announcement };
}

/** Pinned first, then newest first by the time each went live; no repeats. */
function familyOrder<T extends { announcementId: string; publishedAt: string; pinned: boolean }>(list: T[]): T[] {
  const firstUnpinned = list.findIndex(x => !x.pinned);
  if (firstUnpinned >= 0 && list.slice(firstUnpinned).some(x => x.pinned)) invalid();
  newestFirst(list.filter(x => !x.pinned));
  if (new Set(list.map(x => x.announcementId)).size !== list.length) invalid();
  return list;
}
function familyV2Base(value: unknown): { base: FamilySchoolAnnouncement; pinned: boolean; pictures: unknown[] } {
  const row = record(value, ['announcementId', 'title', 'body', 'publishedAt', 'pinned', 'pictures']);
  if (typeof row.pinned !== 'boolean' || !Array.isArray(row.pictures) || row.pictures.length > ANNOUNCEMENT_PICTURE_LIMIT) invalid();
  return { base: familyItem({ announcementId: row.announcementId, title: row.title, body: row.body, publishedAt: row.publishedAt }), pinned: row.pinned, pictures: row.pictures };
}
function schoolName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || TITLE_CONTROL.test(value)) invalid();
  return value;
}
export function verifyParentSchoolAnnouncementsV2Record(value: unknown): ParentSchoolAnnouncementsV2Record {
  const row = record(value, ['schoolName', 'announcements']);
  if (!Array.isArray(row.announcements) || row.announcements.length > SCHOOL_ANNOUNCEMENT_LIMITS.family) invalid();
  return { schoolName: schoolName(row.schoolName), announcements: familyOrder(row.announcements.map(item => {
    const { base, pinned, pictures } = familyV2Base(item);
    return { ...base, pinned, pictures: pictures.map(p => { const x = record(p, ['linkToken', 'width', 'height']); return { linkToken: token(x.linkToken), width: size(x.width), height: size(x.height) }; }) };
  })) };
}
/** The app-facing v2 read: picture addresses are https (or http on a local origin) /m/<token> links. */
export function verifyParentSchoolAnnouncementsV2(value: unknown): ParentSchoolAnnouncementsV2 {
  const row = record(value, ['schoolName', 'announcements']);
  if (!Array.isArray(row.announcements) || row.announcements.length > SCHOOL_ANNOUNCEMENT_LIMITS.family) invalid();
  return { schoolName: schoolName(row.schoolName), announcements: familyOrder(row.announcements.map(item => {
    const { base, pinned, pictures } = familyV2Base(item);
    return { ...base, pinned, pictures: pictures.map(p => {
      const x = record(p, ['url', 'width', 'height']);
      if (typeof x.url !== 'string' || !/^https?:\/\/[^\s/?#]+\/m\/[A-Za-z0-9_-]{43}$/.test(x.url)) invalid();
      return { url: x.url, width: size(x.width), height: size(x.height) };
    }) };
  })) };
}
/** Build the app-facing read from the database record and the public origin (no trailing slash). */
export function parentAnnouncementsWithPictureUrls(record_: ParentSchoolAnnouncementsV2Record, origin: string): ParentSchoolAnnouncementsV2 {
  const base = origin.replace(/\/+$/, '');
  return { schoolName: record_.schoolName, announcements: record_.announcements.map(a => ({ ...a,
    pictures: a.pictures.map(p => ({ url: `${base}/m/${p.linkToken}`, width: p.width, height: p.height })) })) };
}
