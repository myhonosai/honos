/**
 * 0801 Meta Conversions API for CRM: per school, the Meta dataset id and a sealed access token. The token is entered once
 * by the owner and never returned, only its last four characters. One "Joined" event per lead from a Meta lead ad.
 */
export interface MetaCapiSettings {
  enabled: boolean;
  datasetId: string | null;
  tokenSaved: boolean;
  tokenHint: string | null;
  enabledSince: string | null;
  /** 0 until the school first saves. */
  version: number;
  updatedAt: string | null;
  last7Days: { sent: number; failed: number; skipped: number };
  waiting: number;
  lastFailure: { code: string; at: string } | null;
}
/** The staff page's read: the school's settings and whether this server sends to Meta at all. */
export interface MetaCapiPage { settings: MetaCapiSettings; sending: boolean }
/** From the browser: accessToken absent keeps the saved one, null removes it, a string replaces it. */
export interface SaveMetaCapiInput { datasetId: string | null; enabled: boolean; expectedVersion: number; accessToken?: string | null }

export const META_DATASET_ID = /^[0-9]{5,20}$/;
export const META_ACCESS_TOKEN = /^[A-Za-z0-9_-]{20,1000}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const HINT = /^[A-Za-z0-9_-]{4}$/;
const CODE = /^[A-Z0-9_]{1,60}$/;
function invalid(): never { throw new Error('Invalid Meta conversions settings.'); }
function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key))) invalid();
  return row;
}
function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}
function time(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !ISO.test(value)) invalid();
  return value;
}

export function validateSaveMetaCapiInput(value: unknown): SaveMetaCapiInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const keys = Object.keys(value).sort().join();
  if (keys !== 'datasetId,enabled,expectedVersion' && keys !== 'accessToken,datasetId,enabled,expectedVersion') invalid();
  const row = value as Record<string, unknown>;
  if (typeof row.enabled !== 'boolean' || typeof row.expectedVersion !== 'number' || !Number.isSafeInteger(row.expectedVersion)
    || row.expectedVersion < 0 || row.expectedVersion > 999_999_999) invalid();
  if (row.datasetId !== null && (typeof row.datasetId !== 'string' || !META_DATASET_ID.test(row.datasetId))) invalid();
  const input: SaveMetaCapiInput = { datasetId: row.datasetId as string | null, enabled: row.enabled, expectedVersion: row.expectedVersion };
  if (Object.hasOwn(row, 'accessToken')) {
    if (row.accessToken !== null && (typeof row.accessToken !== 'string' || !META_ACCESS_TOKEN.test(row.accessToken))) invalid();
    if (typeof row.accessToken === 'string' && input.datasetId === null) invalid();
    input.accessToken = row.accessToken as string | null;
  }
  return input;
}

export function verifyMetaCapiSettings(value: unknown, expected?: SaveMetaCapiInput): MetaCapiSettings {
  const row = exact(value, ['enabled', 'datasetId', 'tokenSaved', 'tokenHint', 'enabledSince', 'version', 'updatedAt', 'last7Days', 'waiting', 'lastFailure']);
  if (typeof row.enabled !== 'boolean' || typeof row.tokenSaved !== 'boolean') invalid();
  if (row.datasetId !== null && (typeof row.datasetId !== 'string' || !META_DATASET_ID.test(row.datasetId))) invalid();
  if (row.tokenSaved ? typeof row.tokenHint !== 'string' || !HINT.test(row.tokenHint) : row.tokenHint !== null) invalid();
  const version = count(row.version);
  if (version > 999_999_999) invalid();
  const enabledSince = time(row.enabledSince), updatedAt = time(row.updatedAt);
  if (row.enabled !== (enabledSince !== null) || (row.enabled && (!row.tokenSaved || row.datasetId === null)) || (version === 0) !== (updatedAt === null)) invalid();
  const days = exact(row.last7Days, ['sent', 'failed', 'skipped']);
  let lastFailure: MetaCapiSettings['lastFailure'] = null;
  if (row.lastFailure !== null) {
    const f = exact(row.lastFailure, ['code', 'at']);
    if (typeof f.code !== 'string' || !CODE.test(f.code)) invalid();
    const at = time(f.at);
    if (at === null) invalid();
    lastFailure = { code: f.code, at };
  }
  const settings: MetaCapiSettings = { enabled: row.enabled, datasetId: row.datasetId as string | null, tokenSaved: row.tokenSaved,
    tokenHint: row.tokenHint as string | null, enabledSince, version, updatedAt,
    last7Days: { sent: count(days.sent), failed: count(days.failed), skipped: count(days.skipped) }, waiting: count(row.waiting), lastFailure };
  if (expected) {
    const tokenOk = expected.accessToken === undefined ? true : expected.accessToken === null ? !settings.tokenSaved
      : settings.tokenSaved && settings.tokenHint === expected.accessToken.slice(-4);
    if (version !== expected.expectedVersion + 1 || settings.enabled !== expected.enabled || settings.datasetId !== expected.datasetId || !tokenOk) invalid();
  }
  return settings;
}
export function verifyMetaCapiPage(value: unknown): MetaCapiPage {
  const row = exact(value, ['settings', 'sending']);
  if (typeof row.sending !== 'boolean') invalid();
  return { settings: verifyMetaCapiSettings(row.settings), sending: row.sending };
}
