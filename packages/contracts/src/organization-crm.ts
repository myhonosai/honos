/**
 * Organization CRM (0746). HON has three levels: School CRM runs one location, Organization CRM sits over a group's
 * locations, and HON HQ is HON's own. A live group owner (0745) keeps a group library and sends each item to the
 * organization's locations as LOCKED (the location uses it as is) or STARTING_POINT (the location gets a copy it may change).
 * The first item kind is PROGRAM. The database checks every rule again; these validators keep the web and the API on one shape.
 */
import { PROGRAM_AGE_MONTHS_MAX, PROGRAM_DESCRIPTION_MAX_LENGTH, PROGRAM_NAME_MAX_LENGTH } from './program-management.js';

export const ORGANIZATION_CRM_COMMAND = 'organization-crm.item';
export const ORGANIZATION_PROGRAM_TAKE_UPDATE_COMMAND = 'organization-crm.program.take-update';
export const ORGANIZATION_CRM_MAX_LOCATIONS = 200;
export const ORGANIZATION_CRM_MODES = ['LOCKED', 'STARTING_POINT'] as const;
export type OrganizationCrmMode = (typeof ORGANIZATION_CRM_MODES)[number];
export type OrganizationCrmKind = 'PROGRAM';
export type OrganizationDeliveryState = 'CURRENT' | 'NEWER_VERSION_WAITING' | 'CHANGED_LOCALLY' | 'DETACHED';
export type OrganizationDeliveryResult = 'CREATED' | 'LINKED' | 'UPDATED' | 'CURRENT' | 'NEWER_VERSION_WAITING' | 'SKIPPED';

export interface OrganizationProgramContent {
  name: string; description: string | null; minimumAgeMonths: number | null; maximumAgeMonths: number | null;
}
export interface OrganizationCrmLocation { schoolId: string; name: string; timezone: string }
export interface OrganizationCrmDelivery {
  schoolId: string; programId: string; deliveredVersion: number; localChanged: boolean; status: 'ACTIVE' | 'DETACHED';
  state: OrganizationDeliveryState;
}
export interface OrganizationCrmItem {
  itemId: string; kind: OrganizationCrmKind; mode: OrganizationCrmMode; status: 'ACTIVE' | 'STOPPED'; name: string;
  contentVersion: number; revision: number; sendToNewLocations: boolean; content: OrganizationProgramContent;
  deliveries: OrganizationCrmDelivery[];
}
export interface OrganizationCrm {
  organizationId: string; organizationName: string; locations: OrganizationCrmLocation[]; items: OrganizationCrmItem[];
}
export interface OrganizationLocationResult {
  schoolId: string; result: OrganizationDeliveryResult; programId?: string; reason?: string;
}
export interface OrganizationCrmCommandResult {
  operation: OrganizationCrmCommand['operation']; item: OrganizationCrmItem; locations: OrganizationLocationResult[]; replayed: boolean;
}
export type OrganizationSchoolTargets = 'ALL' | string[];
export type OrganizationCrmCommand =
  | { operation: 'CREATE'; kind: 'PROGRAM'; mode: OrganizationCrmMode; sendToNewLocations: boolean; content: OrganizationProgramContent; schoolIds: OrganizationSchoolTargets }
  | { operation: 'UPDATE'; itemId: string; expectedRevision: number; content: OrganizationProgramContent }
  | { operation: 'SEND'; itemId: string; expectedRevision: number; schoolIds: OrganizationSchoolTargets }
  | { operation: 'STOP'; itemId: string; expectedRevision: number };
/** School CRM: a program at this location that came from the organization. */
export interface SchoolOrganizationProgram {
  programId: string; itemId: string; mode: OrganizationCrmMode; deliveredVersion: number; latestVersion: number;
  localChanged: boolean; newerVersion: boolean;
}
export interface SchoolOrganizationPrograms { programs: SchoolOrganizationProgram[] }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
function invalid(): never { throw new Error('INVALID_ORGANIZATION_CRM_INPUT'); }
function unverified(): never { throw new Error('UNVERIFIED_ORGANIZATION_CRM'); }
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
function months(value: unknown, fail: () => never = invalid): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > PROGRAM_AGE_MONTHS_MAX) fail();
  return value;
}

export function validateOrganizationProgramContent(value: unknown): OrganizationProgramContent {
  const row = exact(value, ['name', 'description', 'minimumAgeMonths', 'maximumAgeMonths']);
  if (typeof row.name !== 'string') invalid();
  const name = row.name.trim();
  if (!name || name.length > PROGRAM_NAME_MAX_LENGTH || /[\r\n]/.test(name) || CONTROL.test(name)) invalid();
  let description: string | null = null;
  if (row.description !== null) {
    if (typeof row.description !== 'string') invalid();
    const d = row.description.trim();
    if (d.length > PROGRAM_DESCRIPTION_MAX_LENGTH || CONTROL.test(d)) invalid();
    description = d || null;
  }
  const minimumAgeMonths = months(row.minimumAgeMonths), maximumAgeMonths = months(row.maximumAgeMonths);
  if (minimumAgeMonths !== null && maximumAgeMonths !== null && maximumAgeMonths < minimumAgeMonths) invalid();
  return { name, description, minimumAgeMonths, maximumAgeMonths };
}
function targets(value: unknown): OrganizationSchoolTargets {
  if (value === 'ALL') return 'ALL';
  if (!Array.isArray(value) || value.length > ORGANIZATION_CRM_MAX_LOCATIONS) invalid();
  const ids = value.map((v) => uuid(v));
  if (new Set(ids).size !== ids.length) invalid();
  return ids;
}
export function validateOrganizationCrmCommand(value: unknown): OrganizationCrmCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const op = (value as Record<string, unknown>).operation;
  if (op === 'CREATE') {
    const r = exact(value, ['operation', 'kind', 'mode', 'sendToNewLocations', 'content', 'schoolIds']);
    if (r.kind !== 'PROGRAM' || !ORGANIZATION_CRM_MODES.includes(r.mode as OrganizationCrmMode) || typeof r.sendToNewLocations !== 'boolean') invalid();
    return { operation: 'CREATE', kind: 'PROGRAM', mode: r.mode as OrganizationCrmMode, sendToNewLocations: r.sendToNewLocations,
      content: validateOrganizationProgramContent(r.content), schoolIds: targets(r.schoolIds) };
  }
  if (op === 'UPDATE') {
    const r = exact(value, ['operation', 'itemId', 'expectedRevision', 'content']);
    return { operation: 'UPDATE', itemId: uuid(r.itemId), expectedRevision: positive(r.expectedRevision), content: validateOrganizationProgramContent(r.content) };
  }
  if (op === 'SEND') {
    const r = exact(value, ['operation', 'itemId', 'expectedRevision', 'schoolIds']);
    return { operation: 'SEND', itemId: uuid(r.itemId), expectedRevision: positive(r.expectedRevision), schoolIds: targets(r.schoolIds) };
  }
  if (op === 'STOP') {
    const r = exact(value, ['operation', 'itemId', 'expectedRevision']);
    return { operation: 'STOP', itemId: uuid(r.itemId), expectedRevision: positive(r.expectedRevision) };
  }
  return invalid();
}
export function validateOrganizationProgramId(value: unknown): string { return uuid(value); }

// ---------- answers from the database ----------
function text(value: unknown, max = 500): string {
  if (typeof value !== 'string' || value.length > max) unverified();
  return value;
}
function content(value: unknown): OrganizationProgramContent {
  try { return validateOrganizationProgramContent(value); } catch { return unverified(); }
}
const STATES: readonly OrganizationDeliveryState[] = ['CURRENT', 'NEWER_VERSION_WAITING', 'CHANGED_LOCALLY', 'DETACHED'];
function delivery(value: unknown): OrganizationCrmDelivery {
  const r = exact(value, ['schoolId', 'programId', 'deliveredVersion', 'localChanged', 'status', 'state'], unverified);
  if (typeof r.localChanged !== 'boolean' || (r.status !== 'ACTIVE' && r.status !== 'DETACHED') || !STATES.includes(r.state as OrganizationDeliveryState)) unverified();
  return { schoolId: uuid(r.schoolId, unverified), programId: uuid(r.programId, unverified), deliveredVersion: positive(r.deliveredVersion, unverified),
    localChanged: r.localChanged, status: r.status, state: r.state as OrganizationDeliveryState };
}
function item(value: unknown): OrganizationCrmItem {
  const r = exact(value, ['itemId', 'kind', 'mode', 'status', 'name', 'contentVersion', 'revision', 'sendToNewLocations', 'content', 'deliveries'], unverified);
  if (r.kind !== 'PROGRAM' || !ORGANIZATION_CRM_MODES.includes(r.mode as OrganizationCrmMode) || (r.status !== 'ACTIVE' && r.status !== 'STOPPED')
    || typeof r.sendToNewLocations !== 'boolean' || !Array.isArray(r.deliveries)) unverified();
  return { itemId: uuid(r.itemId, unverified), kind: 'PROGRAM', mode: r.mode as OrganizationCrmMode, status: r.status, name: text(r.name, PROGRAM_NAME_MAX_LENGTH),
    contentVersion: positive(r.contentVersion, unverified), revision: positive(r.revision, unverified), sendToNewLocations: r.sendToNewLocations,
    content: content(r.content), deliveries: r.deliveries.map(delivery) };
}
export function verifyOrganizationCrm(value: unknown, organizationId: string): OrganizationCrm {
  const r = exact(value, ['organizationId', 'organizationName', 'locations', 'items'], unverified);
  if (uuid(r.organizationId, unverified) !== organizationId.toLowerCase() || !Array.isArray(r.locations) || !Array.isArray(r.items)) unverified();
  const locations = r.locations.map((l: unknown) => {
    const x = exact(l, ['schoolId', 'name', 'timezone'], unverified);
    return { schoolId: uuid(x.schoolId, unverified), name: text(x.name), timezone: text(x.timezone, 100) };
  });
  return { organizationId: organizationId.toLowerCase(), organizationName: text(r.organizationName), locations, items: r.items.map(item) };
}
const RESULTS: readonly OrganizationDeliveryResult[] = ['CREATED', 'LINKED', 'UPDATED', 'CURRENT', 'NEWER_VERSION_WAITING', 'SKIPPED'];
function locationResult(value: unknown): OrganizationLocationResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) unverified();
  const r = value as Record<string, unknown>;
  if (!RESULTS.includes(r.result as OrganizationDeliveryResult) || Object.keys(r).some((k) => !['schoolId', 'result', 'programId', 'reason'].includes(k))) unverified();
  const out: OrganizationLocationResult = { schoolId: uuid(r.schoolId, unverified), result: r.result as OrganizationDeliveryResult };
  if (r.programId !== undefined) out.programId = uuid(r.programId, unverified);
  if (r.reason !== undefined) out.reason = text(r.reason, 80);
  return out;
}
export function verifyOrganizationCrmCommandResult(value: unknown, operation: OrganizationCrmCommand['operation']): OrganizationCrmCommandResult {
  const r = exact(value, ['operation', 'item', 'locations', 'replayed'], unverified);
  if (r.operation !== operation || typeof r.replayed !== 'boolean' || !Array.isArray(r.locations)) unverified();
  return { operation, item: item(r.item), locations: r.locations.map(locationResult), replayed: r.replayed };
}
export function verifySchoolOrganizationPrograms(value: unknown): SchoolOrganizationPrograms {
  const r = exact(value, ['programs'], unverified);
  if (!Array.isArray(r.programs)) unverified();
  return { programs: r.programs.map((p: unknown) => {
    const x = exact(p, ['programId', 'itemId', 'mode', 'deliveredVersion', 'latestVersion', 'localChanged', 'newerVersion'], unverified);
    if (!ORGANIZATION_CRM_MODES.includes(x.mode as OrganizationCrmMode) || typeof x.localChanged !== 'boolean' || typeof x.newerVersion !== 'boolean') unverified();
    return { programId: uuid(x.programId, unverified), itemId: uuid(x.itemId, unverified), mode: x.mode as OrganizationCrmMode,
      deliveredVersion: positive(x.deliveredVersion, unverified), latestVersion: positive(x.latestVersion, unverified),
      localChanged: x.localChanged, newerVersion: x.newerVersion };
  }) };
}
export function verifyOrganizationLocationResult(value: unknown): OrganizationLocationResult { return locationResult(value); }
