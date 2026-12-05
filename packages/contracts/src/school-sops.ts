/**
 * Staff SOPs (0751): a location's SOP library (School CRM, sop.manage), read and acknowledged by every staff member there,
 * on the web and in the HON Staff app. Requests are checked with the validators; answers from the server are accepted only
 * when the verifiers do (closed shapes: a missing, extra or ill-typed field is refused).
 */
export const SOP_TITLE_MAX = 200;
export const SOP_CATEGORY_MAX = 60;
export const SOP_BODY_MAX = 100000;
export interface SopContent { title: string; category: string; body: string }
type SopMode = 'LOCKED' | 'STARTING_POINT';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
function invalid(): never { throw new Error('INVALID_SOP_INPUT'); }
function unverified(): never { throw new Error('UNVERIFIED_SOP'); }
function exact(value: unknown, keys: readonly string[], fail: () => never = invalid): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some((k) => !Object.hasOwn(row, k))) fail();
  return row;
}
function uuid(value: unknown, fail: () => never = invalid): string {
  if (typeof value !== 'string' || !UUID.test(value)) fail();
  return value.toLowerCase();
}
function positive(value: unknown, fail: () => never = invalid): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) fail();
  return value;
}
function text(value: unknown, max = 500): string {
  if (typeof value !== 'string' || value.length > max) unverified();
  return value;
}
const sopLine = (value: unknown, max: number): string => {
  // eslint-disable-next-line no-control-regex
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u001f\u007f]/.test(value)) invalid();
  return value.trim();
};
/** Title 1..200 and category 1..60 (trimmed, one line); text 1..100000 without control characters other than tab and line breaks. */
export function validateSopContent(value: unknown): SopContent {
  const r = exact(value, ['title', 'category', 'body']);
  if (typeof r.body !== 'string' || !r.body.trim() || r.body.trim().length > SOP_BODY_MAX || CONTROL.test(r.body)) invalid();
  return { title: sopLine(r.title, SOP_TITLE_MAX), category: sopLine(r.category, SOP_CATEGORY_MAX), body: r.body };
}

export const SCHOOL_SOP_READ_COMMAND = 'school.sop.read';
export const SCHOOL_SOP_COMMAND = 'school.sop';
export const SCHOOL_SOP_ACKNOWLEDGE_COMMAND = 'school.sop.acknowledge';
export const SCHOOL_SOP_LIMIT = 500;
export interface SchoolSopOrganization { itemId: string; mode: SopMode }
export interface SchoolSopSummary {
  sopId: string; title: string; category: string; status: 'ACTIVE' | 'ARCHIVED'; version: number; revision: number; updatedAt: string;
  acknowledgedAt: string | null; organization: SchoolSopOrganization | null; staffCount?: number; acknowledgedCount?: number;
}
export interface SchoolSopStaffAcknowledgement { principalId: string; name: string; acknowledgedAt: string | null }
export interface SchoolSopDetail extends SchoolSopSummary { body: string; staff?: SchoolSopStaffAcknowledgement[] }
export interface SchoolSopList { canManage: boolean; sops: SchoolSopSummary[] }
export interface SchoolSopRead { canManage: boolean; sop: SchoolSopDetail }
export type SchoolSopCommand =
  | ({ operation: 'CREATE' } & SopContent)
  | ({ operation: 'UPDATE'; sopId: string; expectedRevision: number } & SopContent)
  | { operation: 'ARCHIVE' | 'RESTORE'; sopId: string; expectedRevision: number };
export interface SchoolSopCommandResult { operation: SchoolSopCommand['operation']; sop: SchoolSopSummary; replayed: boolean }
export interface SchoolSopAcknowledgement { sopId: string; version: number; acknowledgedAt: string; replayed: boolean }
export function validateSchoolSopId(value: unknown): string { return uuid(value); }
export function validateSchoolSopCommand(value: unknown): SchoolSopCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const op = (value as Record<string, unknown>).operation;
  if (op === 'CREATE') {
    const r = exact(value, ['operation', 'title', 'category', 'body']);
    return { operation: 'CREATE', ...validateSopContent({ title: r.title, category: r.category, body: r.body }) };
  }
  if (op === 'UPDATE') {
    const r = exact(value, ['operation', 'sopId', 'expectedRevision', 'title', 'category', 'body']);
    return { operation: 'UPDATE', sopId: uuid(r.sopId), expectedRevision: positive(r.expectedRevision),
      ...validateSopContent({ title: r.title, category: r.category, body: r.body }) };
  }
  if (op === 'ARCHIVE' || op === 'RESTORE') {
    const r = exact(value, ['operation', 'sopId', 'expectedRevision']);
    return { operation: op, sopId: uuid(r.sopId), expectedRevision: positive(r.expectedRevision) };
  }
  return invalid();
}
export function validateSchoolSopAcknowledgement(value: unknown): { version: number } {
  const r = exact(value, ['version']);
  return { version: positive(r.version) };
}
const stamp = (value: unknown): string => {
  if (typeof value !== 'string' || value.length > 40 || Number.isNaN(Date.parse(value))) unverified();
  return value;
};
const count0 = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) unverified();
  return value;
};
const SOP_SUMMARY_KEYS = ['sopId', 'title', 'category', 'status', 'version', 'revision', 'updatedAt', 'acknowledgedAt', 'organization'];
function sopSummary(value: unknown, detail: boolean): SchoolSopDetail {
  if (!value || typeof value !== 'object' || Array.isArray(value)) unverified();
  const r = value as Record<string, unknown>;
  const counted = Object.hasOwn(r, 'staffCount');
  const keys = [...SOP_SUMMARY_KEYS, ...(counted ? ['staffCount', 'acknowledgedCount'] : []), ...(detail ? ['body'] : []),
    ...(detail && Object.hasOwn(r, 'staff') ? ['staff'] : [])];
  exact(value, keys, unverified);
  if (r.status !== 'ACTIVE' && r.status !== 'ARCHIVED') unverified();
  let organization: SchoolSopOrganization | null = null;
  if (r.organization !== null) {
    const o = exact(r.organization, ['itemId', 'mode'], unverified);
    if (o.mode !== 'LOCKED' && o.mode !== 'STARTING_POINT') unverified();
    organization = { itemId: uuid(o.itemId, unverified), mode: o.mode };
  }
  const out: SchoolSopDetail = { sopId: uuid(r.sopId, unverified), title: text(r.title, SOP_TITLE_MAX), category: text(r.category, SOP_CATEGORY_MAX),
    status: r.status, version: positive(r.version, unverified), revision: positive(r.revision, unverified), updatedAt: stamp(r.updatedAt),
    acknowledgedAt: r.acknowledgedAt === null ? null : stamp(r.acknowledgedAt), organization, body: '' };
  if (counted) { out.staffCount = count0(r.staffCount); out.acknowledgedCount = count0(r.acknowledgedCount); }
  if (detail) {
    out.body = text(r.body, SOP_BODY_MAX);
    if (Object.hasOwn(r, 'staff')) {
      if (!Array.isArray(r.staff)) unverified();
      out.staff = r.staff.map((x: unknown) => {
        const y = exact(x, ['principalId', 'name', 'acknowledgedAt'], unverified);
        return { principalId: uuid(y.principalId, unverified), name: text(y.name, 300), acknowledgedAt: y.acknowledgedAt === null ? null : stamp(y.acknowledgedAt) };
      });
    }
  }
  return out;
}
const summaryOnly = (value: unknown): SchoolSopSummary => { const { body: _b, ...rest } = sopSummary(value, false); void _b; return rest; };
export function verifySchoolSopList(value: unknown): SchoolSopList {
  const r = exact(value, ['canManage', 'sops'], unverified);
  if (typeof r.canManage !== 'boolean' || !Array.isArray(r.sops)) unverified();
  return { canManage: r.canManage, sops: r.sops.map(summaryOnly) };
}
export function verifySchoolSopRead(value: unknown): SchoolSopRead {
  const r = exact(value, ['canManage', 'sop'], unverified);
  if (typeof r.canManage !== 'boolean') unverified();
  return { canManage: r.canManage, sop: sopSummary(r.sop, true) };
}
export function verifySchoolSopCommandResult(value: unknown, operation: SchoolSopCommand['operation']): SchoolSopCommandResult {
  const r = exact(value, ['operation', 'sop', 'replayed'], unverified);
  if (r.operation !== operation || typeof r.replayed !== 'boolean') unverified();
  return { operation, sop: summaryOnly(r.sop), replayed: r.replayed };
}
export function verifySchoolSopAcknowledgement(value: unknown, sopId: string, version: number): SchoolSopAcknowledgement {
  const r = exact(value, ['sopId', 'version', 'acknowledgedAt', 'replayed'], unverified);
  if (uuid(r.sopId, unverified) !== sopId.toLowerCase() || r.version !== version || typeof r.replayed !== 'boolean') unverified();
  return { sopId: sopId.toLowerCase(), version, acknowledgedAt: stamp(r.acknowledgedAt), replayed: r.replayed };
}
