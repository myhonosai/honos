/**
 * Connect your own AI assistant (0768). A school owner connects Claude or ChatGPT (sign-in and consent page) or another assistant
 * such as Grok (a secret address) to read the school's own data through HON's connector (MCP). Read-only unless the owner allows
 * task changes; 60 calls a minute and 2,000 a day; recent activity per assistant. Doc: docs/architecture/OUTSIDE_AI_ASSISTANTS.md.
 */
/** Same-origin browser command names (x-hon-human-command). */
export const ASSISTANT_CONNECTIONS_READ_COMMAND = 'assistants.connections.read';
export const ASSISTANT_SECRET_LINK_COMMAND = 'assistants.secret-link.create';
export const ASSISTANT_MANAGE_COMMAND = 'assistants.connection.manage';
export const ASSISTANT_CONSENT_READ_COMMAND = 'assistants.consent.read';
export const ASSISTANT_CONSENT_APPROVE_COMMAND = 'assistants.consent.approve';
export const ASSISTANT_LIMITS = { perMinute: 60, perDay: 2000 } as const;

export const ASSISTANT_MANAGE_ACTIONS = ['DISCONNECT', 'ALLOW_TASKS', 'READ_ONLY', 'SET_LOCATIONS'] as const;
export type AssistantManageAction = (typeof ASSISTANT_MANAGE_ACTIONS)[number];

export interface AssistantLocation { schoolId: string; name: string }
export interface AssistantActivity { at: string; tool: string; schoolId: string | null; outcome: 'ALLOWED' | 'REFUSED' | 'LIMITED'; detail: string | null }
export interface AssistantConnection {
  connectionId: string; label: string; method: 'OAUTH' | 'SECRET_LINK'; status: 'PENDING' | 'ACTIVE' | 'DISCONNECTED'; allowTasks: boolean;
  version: number; clientHost: string | null; createdAt: string; lastUsedAt: string | null; disconnectedAt: string | null;
  disconnectReason: 'OWNER' | 'CODE_REUSED' | 'REFRESH_REUSED' | 'REPLACED' | null; callsToday: number; locations: AssistantLocation[];
  recentActivity: AssistantActivity[];
}
export interface AssistantConnectionsPage {
  /** Off until the owner switches outside assistants on for HON (HON_ASSISTANT_CONNECT_APPROVED). */
  enabled: boolean;
  /** The connector address to paste into Claude or ChatGPT. */
  connectorUrl: string | null;
  ownerLocations: AssistantLocation[]; limits: { perMinute: number; perDay: number }; connections: AssistantConnection[];
}
export interface CreateAssistantSecretLinkInput { label: string; schoolIds: string[]; allowTasks: boolean }
export interface CreateAssistantSecretLinkResult { connectionId: string; replayed: boolean; secretShown: boolean; secretUrl: string | null }
export interface ManageAssistantConnectionInput { connectionId: string; action: AssistantManageAction; expectedVersion: number; schoolIds?: string[] }
export interface ManageAssistantConnectionResult { action: AssistantManageAction; connection: Omit<AssistantConnection, 'recentActivity'>; replayed: boolean }

/** The /oauth/authorize query the consent page receives from the assistant. */
export interface AssistantAuthorizeRequest {
  clientId: string; redirectUri: string; codeChallenge: string; state: string | null; scope: string | null; resource: string | null;
}
export interface AssistantConsent {
  client: { name: string; uri: string | null; registration: 'DCR' | 'CIMD'; redirectHost: string };
  sessionSchoolId: string; locations: AssistantLocation[];
  /** HON's OAuth issuer (its public origin), sent back with Cancel as RFC 9207 asks. */
  issuer: string;
}
export interface ApproveAssistantConsentInput { request: AssistantAuthorizeRequest; schoolIds: string[]; allowTasks: boolean }
export interface ApproveAssistantConsentResult { connectionId: string; redirectTo: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
function invalid(): never { throw new Error('VALIDATION_FAILED'); }
function exact(value: unknown, keys: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  const present = Object.keys(row);
  if (keys.some(k => !Object.hasOwn(row, k)) || present.some(k => !keys.includes(k) && !optional.includes(k))) invalid();
  return row;
}
function schoolIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 50 || value.some(v => typeof v !== 'string' || !UUID.test(v))) invalid();
  const ids = (value as string[]).map(v => v.toLowerCase());
  if (new Set(ids).size !== ids.length) invalid();
  return ids;
}
/** A connection name: 1-100 characters, no control characters or angle brackets, no outer spaces. */
export function validAssistantLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 100 && value.trim() === value && !/[\u0000-\u001f\u007f<>]/.test(value);
}

export function validateCreateAssistantSecretLink(value: unknown): CreateAssistantSecretLinkInput {
  const row = exact(value, ['label', 'schoolIds', 'allowTasks']);
  if (!validAssistantLabel(row.label) || typeof row.allowTasks !== 'boolean') invalid();
  return { label: row.label, schoolIds: schoolIds(row.schoolIds), allowTasks: row.allowTasks };
}
export function validateManageAssistantConnection(value: unknown): ManageAssistantConnectionInput {
  const row = exact(value, ['connectionId', 'action', 'expectedVersion'], ['schoolIds']);
  if (typeof row.connectionId !== 'string' || !UUID.test(row.connectionId) || !ASSISTANT_MANAGE_ACTIONS.includes(row.action as AssistantManageAction)
    || typeof row.expectedVersion !== 'number' || !Number.isSafeInteger(row.expectedVersion) || row.expectedVersion < 1 || row.expectedVersion > 999_999_999) invalid();
  const action = row.action as AssistantManageAction;
  if ((action === 'SET_LOCATIONS') !== Object.hasOwn(row, 'schoolIds')) invalid();
  return { connectionId: row.connectionId.toLowerCase(), action, expectedVersion: row.expectedVersion,
    ...(action === 'SET_LOCATIONS' ? { schoolIds: schoolIds(row.schoolIds) } : {}) };
}

/**
 * The OAuth authorize query (RFC 6749 + PKCE S256 only). Unknown parameters are ignored as OAuth requires; a missing or wrong
 * response_type, challenge method or challenge is refused. The client and return address are checked by the database.
 */
export function validateAssistantAuthorizeQuery(value: unknown): AssistantAuthorizeRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const q = value as Record<string, unknown>;
  const one = (k: string, max: number, required: boolean): string | null => {
    const v = q[k];
    if (v === undefined || v === '') { if (required) invalid(); return null; }
    if (typeof v !== 'string' || v.length > max || /[\u0000-\u001f\u007f]/.test(v)) invalid();
    return v;
  };
  if (one('response_type', 10, true) !== 'code' || one('code_challenge_method', 10, true) !== 'S256') invalid();
  const codeChallenge = one('code_challenge', 43, true)!;
  if (!CHALLENGE.test(codeChallenge)) invalid();
  return { clientId: one('client_id', 500, true)!, redirectUri: one('redirect_uri', 500, true)!, codeChallenge,
    state: one('state', 500, false), scope: one('scope', 200, false), resource: one('resource', 500, false) };
}
export function validateApproveAssistantConsent(value: unknown): ApproveAssistantConsentInput {
  const row = exact(value, ['request', 'schoolIds', 'allowTasks']);
  const r = exact(row.request, ['clientId', 'redirectUri', 'codeChallenge', 'state', 'scope', 'resource']);
  const text = (v: unknown, max: number, nullable: boolean) => (v === null && nullable) || (typeof v === 'string' && v.length >= 1 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v));
  if (!text(r.clientId, 500, false) || !text(r.redirectUri, 500, false) || typeof r.codeChallenge !== 'string' || !CHALLENGE.test(r.codeChallenge)
    || !text(r.state, 500, true) || !text(r.scope, 200, true) || !text(r.resource, 500, true) || typeof row.allowTasks !== 'boolean') invalid();
  return { request: r as unknown as AssistantAuthorizeRequest, schoolIds: schoolIds(row.schoolIds), allowTasks: row.allowTasks };
}

/** The tools HON's connector offers: read-only (0768) and, when the owner allowed task changes, list_staff plus the 0769 task changes (0770). */
export interface AssistantToolDefinition { name: string; title: string; description: string; inputSchema: Record<string, unknown> }
const location = { type: 'string', description: 'Location id from list_locations. Needed only when the connection has several locations.' };
const paging = {
  cursor: { type: 'string', description: 'nextCursor from the previous page.' },
  limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Rows per page (default 25).' },
};
const dates = (what: string) => ({
  from: { type: 'string', format: 'date', description: `First day (YYYY-MM-DD, school time). Default: ${what}.` },
  to: { type: 'string', format: 'date', description: 'Last day (YYYY-MM-DD, school time). At most 31 days after from.' },
});
const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties, additionalProperties: false });
export const ASSISTANT_READ_TOOLS: readonly AssistantToolDefinition[] = [
  { name: 'list_locations', title: 'Locations', description: 'The school locations this connection may read, with their ids and time zones. Call this first when there are several.', inputSchema: schema({}) },
  { name: 'school_overview', title: 'School overview', description: 'This month at a glance: active students, new students, appointments, leads won and lost, money collected (minor units per currency), open leads, classes in the next 7 days, attendance in the last 30 days, open tasks and members not seen for 14 days.', inputSchema: schema({ location }) },
  { name: 'search_contacts', title: 'Search contacts', description: 'Contacts (students, trials, prospects, former members and others) by name, email or phone, with their current membership plan. Archived contacts are left out.', inputSchema: schema({ location, query: { type: 'string', maxLength: 100 }, kind: { type: 'string', enum: ['STUDENT', 'TRIAL', 'PROSPECT', 'INACTIVE', 'OTHER'] }, ...paging }) },
  { name: 'list_memberships', title: 'Memberships', description: 'Memberships, newest first: student, plan, program, state and term dates.', inputSchema: schema({ location, state: { type: 'string', enum: ['ACTIVE', 'FROZEN', 'CANCELLATION_PENDING', 'CANCELLED', 'EXPIRED'] }, ...paging }) },
  { name: 'list_membership_plans', title: 'Membership plans', description: 'The school\'s membership plans with price (minor units), billing frequency and term.', inputSchema: schema({ location }) },
  { name: 'list_classes', title: 'Classes', description: 'Class sessions in a date range (school time): name, program, times, room, capacity, booked and attended.', inputSchema: schema({ location, ...dates('today to 6 days ahead'), ...paging }) },
  { name: 'list_attendance', title: 'Attendance', description: 'Attendance records in a date range (school time): class, student and status.', inputSchema: schema({ location, ...dates('the last 7 days'), ...paging }) },
  { name: 'members_not_seen', title: 'Members not seen', description: 'Current members with no attendance for a number of days (7-120, default 14), longest absent first, with phone and email for follow-up.', inputSchema: schema({ location, days: { type: 'integer', minimum: 7, maximum: 120 }, ...paging }) },
  { name: 'list_invoices', title: 'Invoices', description: 'Invoices, newest first: payer, student, status, total (minor units), currency and due date.', inputSchema: schema({ location, status: { type: 'string', enum: ['OPEN', 'PAID', 'VOID', 'UNCOLLECTIBLE'] }, ...paging }) },
  { name: 'list_tasks', title: 'Tasks', description: 'Contact tasks (default open ones): title, contact, due time, priority, status, version and who holds it.', inputSchema: schema({ location, status: { type: 'string', enum: ['OPEN', 'DONE', 'CANCELLED'] }, ...paging }) },
];
const uuid = { type: 'string', format: 'uuid' };
const title = { type: 'string', minLength: 1, maxLength: 120, description: 'Plain text, 1-120 characters, no < or >.' };
const dueAt = { type: ['string', 'null'], description: 'When it is due, as a UTC time like 2026-12-31T17:00:00.000Z, or null for no due time.' };
const priority = { type: 'string', enum: ['LOW', 'NORMAL', 'HIGH'] };
const taskRef = { taskId: uuid, expectedVersion: { type: 'integer', minimum: 1, description: 'The task version from list_tasks.' } };
/** 0769/0770: offered only when the school owner allowed task changes. list_staff reads staff names; the others change contact tasks of
 *  that location only and never message a family. */
export const ASSISTANT_TASK_TOOLS: readonly AssistantToolDefinition[] = [
  { name: 'list_staff', title: 'Staff', description: 'Staff members who can be given tasks at this location, with their staffId.', inputSchema: schema({ location }) },
  { name: 'create_task', title: 'Create task', description: 'Add a follow-up task on a contact (personId from search_contacts). Optionally give it to a staff member (staffId from list_staff as assigneeId), who then gets a task email. Pass a new requestId (uuid) so a retry never makes a second task.',
    inputSchema: { ...schema({ location, personId: uuid, title, dueAt, priority, assigneeId: { ...uuid, description: 'staffId from list_staff.' }, requestId: uuid }), required: ['personId', 'title'] } },
  { name: 'update_task', title: 'Update task', description: 'Change a task\'s title, due time or priority, finish it (DONE), cancel it (CANCELLED) or reopen it (OPEN). A finished or cancelled task can only be reopened.',
    inputSchema: { ...schema({ location, ...taskRef, title, dueAt, priority, status: { type: 'string', enum: ['OPEN', 'DONE', 'CANCELLED'] } }), required: ['taskId', 'expectedVersion'] } },
  { name: 'assign_task', title: 'Assign task', description: 'Give an open task to a staff member (staffId from list_staff), who then gets a task email, or clear it with null.',
    inputSchema: { ...schema({ location, ...taskRef, assigneeId: { type: ['string', 'null'], format: 'uuid', description: 'staffId from list_staff, or null.' } }), required: ['taskId', 'expectedVersion', 'assigneeId'] } },
];
