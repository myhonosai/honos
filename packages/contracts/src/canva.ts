/**
 * Open in Canva (0721, C1a). A staff member connects their OWN Canva account (Canva Connect API, OAuth 2.0 with PKCE),
 * sends a saved HON design to it as a new Canva design, edits it on canva.com and brings the finished file back as a
 * download. HON never pays Canva and uses no plan-gated Canva feature. Off unless the server says HON_CANVA_APPROVED=true
 * and a Canva app is configured.
 */
export const CANVA_COMMANDS = {
  read: 'canva.read', start: 'canva.connect.start', finish: 'canva.connect.finish', disconnect: 'canva.disconnect',
  send: 'canva.design.send', export: 'canva.design.export',
} as const;
/** A design file sent to Canva: a PDF or a PowerPoint file of at most 20 MiB (Canva makes a new design from it). */
export const CANVA_IMPORT_TYPES = ['application/pdf', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'] as const;
export type CanvaImportType = (typeof CANVA_IMPORT_TYPES)[number];
export const CANVA_LIMITS = { fileBytes: 20_971_520, sendsInFlight: 2, links: 5, exportUrls: 50, title: 50 } as const;
/** The Canva scopes HON asks for: make designs from files, read them back and export them, and the person's name. */
export const CANVA_SCOPES = ['design:content:read', 'design:content:write', 'design:meta:read', 'profile:read'] as const;

export type CanvaConnectionStatus = 'CONNECTED' | 'NEEDS_RECONNECT';
export interface CanvaConnectionView { connectionId: string; status: CanvaConnectionStatus; displayName: string | null; connectedAt: string }
export interface CanvaLinkView { linkId: string; canvaDesignId: string; editUrl: string; designVersion: number; sentAt: string; lastExportAt: string | null }
export interface CanvaStatus { available: boolean; connection: CanvaConnectionView | null; links: CanvaLinkView[] }
export interface CanvaConnectStart { authorizeUrl: string; expiresAt: string }
/** Canva's download links for the finished design (one a page). They stop working after 24 hours. */
export interface CanvaExport { linkId: string; format: 'pdf' | 'png'; urls: string[] }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const exactKeys = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).sort().join(',') === [...keys].sort().join(',');
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const instant = (v: unknown): v is string => typeof v === 'string' && ISO.test(v) && new Date(v).toISOString() === v;
// eslint-disable-next-line no-control-regex
const NAME = (v: unknown): v is string => typeof v === 'string' && [...v].length >= 1 && [...v].length <= 120 && !/[\u0000-\u001f\u007f]/.test(v);
/** A Canva design id and its edit link (www.canva.com only). */
export const CANVA_DESIGN_ID = /^[A-Za-z0-9_-]{1,64}$/;
export function canvaEditUrlOk(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 24 && v.length <= 2000 && /^https:\/\/www\.canva\.com\/[\x21-\x7e]+$/.test(v);
}
/** A Canva export download link: https only, no user info, no port. */
export function canvaDownloadUrlOk(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 4000 && /^https:\/\/[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?:\/[\x21-\x7e]*)?$/i.test(v);
}
function fail(what: string): never { throw new Error(`CANVA_CONTRACT_${what.toUpperCase()}`); }

export function verifyCanvaConnection(value: unknown): CanvaConnectionView {
  if (!isObject(value) || !exactKeys(value, ['connectionId', 'status', 'displayName', 'connectedAt']) || typeof value.connectionId !== 'string' || !UUID.test(value.connectionId)
    || (value.status !== 'CONNECTED' && value.status !== 'NEEDS_RECONNECT') || !(value.displayName === null || NAME(value.displayName)) || !instant(value.connectedAt)) return fail('connection');
  return { connectionId: value.connectionId, status: value.status, displayName: value.displayName as string | null, connectedAt: value.connectedAt };
}
export function verifyCanvaLink(value: unknown): CanvaLinkView {
  if (!isObject(value) || !exactKeys(value, ['linkId', 'canvaDesignId', 'editUrl', 'designVersion', 'sentAt', 'lastExportAt']) || typeof value.linkId !== 'string' || !UUID.test(value.linkId)
    || typeof value.canvaDesignId !== 'string' || !CANVA_DESIGN_ID.test(value.canvaDesignId) || !canvaEditUrlOk(value.editUrl)
    || !Number.isSafeInteger(value.designVersion) || (value.designVersion as number) < 1 || !instant(value.sentAt)
    || !(value.lastExportAt === null || instant(value.lastExportAt))) return fail('link');
  return { linkId: value.linkId, canvaDesignId: value.canvaDesignId, editUrl: value.editUrl, designVersion: value.designVersion as number, sentAt: value.sentAt, lastExportAt: value.lastExportAt as string | null };
}
/** The database read (hon.read_canva) plus the server's availability. */
export function verifyCanvaStatus(value: unknown): CanvaStatus {
  if (!isObject(value) || !exactKeys(value, ['available', 'connection', 'links']) || typeof value.available !== 'boolean' || !Array.isArray(value.links)
    || value.links.length > CANVA_LIMITS.links) return fail('status');
  return { available: value.available, connection: value.connection === null ? null : verifyCanvaConnection(value.connection), links: value.links.map(verifyCanvaLink) };
}
export function verifyCanvaConnectStart(value: unknown): CanvaConnectStart {
  if (!isObject(value) || !exactKeys(value, ['authorizeUrl', 'expiresAt']) || typeof value.authorizeUrl !== 'string'
    || !value.authorizeUrl.startsWith('https://www.canva.com/api/oauth/authorize?') || value.authorizeUrl.length > 4000 || !instant(value.expiresAt)) return fail('start');
  return { authorizeUrl: value.authorizeUrl, expiresAt: value.expiresAt };
}
export function verifyCanvaExport(value: unknown): CanvaExport {
  if (!isObject(value) || !exactKeys(value, ['linkId', 'format', 'urls']) || typeof value.linkId !== 'string' || !UUID.test(value.linkId)
    || (value.format !== 'pdf' && value.format !== 'png') || !Array.isArray(value.urls) || value.urls.length < 1 || value.urls.length > CANVA_LIMITS.exportUrls
    || !value.urls.every(canvaDownloadUrlOk)) return fail('export');
  return { linkId: value.linkId, format: value.format, urls: [...value.urls] as string[] };
}
/** The Canva callback values the web page passes on: the code and the state HON put in the link. */
export function validateCanvaFinish(value: unknown): { code: string; state: string } {
  if (!isObject(value) || !exactKeys(value, ['code', 'state']) || typeof value.code !== 'string' || !/^[A-Za-z0-9._~-]{1,1024}$/.test(value.code)
    || typeof value.state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.state)) return fail('finish');
  return { code: value.code, state: value.state };
}
