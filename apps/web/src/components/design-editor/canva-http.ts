import {
  CANVA_COMMANDS, CANVA_IMPORT_TYPES, verifyCanvaConnectStart, verifyCanvaExport, verifyCanvaLink, verifyCanvaStatus,
  type CanvaConnectStart, type CanvaExport, type CanvaLinkView, type CanvaStatus,
} from '@hon/contracts';
import type { DesignsScope } from './http';

/**
 * Open in Canva (0721, C1b). Same-origin calls to the school's Canva API. Every answer is checked against the contract;
 * the server decides who may use Canva. A design is sent as an editable PowerPoint file (pptx.ts).
 */
export class CanvaError extends Error { constructor(readonly code: string, readonly status: number) { super(code); } }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PPTX_TYPE = CANVA_IMPORT_TYPES[1];

function base(scope: DesignsScope): string {
  if (!UUID.test(scope.organizationId) || !UUID.test(scope.schoolId)) throw new CanvaError('INVALID_SCOPE', 0);
  return `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/creative-studio/canva`;
}
async function call(url: string, init: { method: 'GET' | 'POST'; command?: string; json?: unknown; file?: { bytes: Uint8Array; type: string; headers: Record<string, string> } }): Promise<unknown> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  let body: BodyInit | undefined;
  if (init.method === 'POST') {
    headers['X-HON-Human-Command'] = init.command!;
    if (init.file) { headers['Content-Type'] = init.file.type; Object.assign(headers, init.file.headers); body = new Blob([init.file.bytes as BlobPart], { type: init.file.type }); }
    else { headers['Content-Type'] = 'application/json'; body = JSON.stringify(init.json ?? {}); }
  }
  let response: Response;
  try {
    response = await fetch(url, { method: init.method, credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', headers, ...(body ? { body } : {}) });
  } catch { throw new CanvaError('NETWORK', 0); }
  const value: unknown = await response.json().catch(() => null);
  const root = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  if (!response.ok) throw new CanvaError(typeof root.code === 'string' && /^[A-Z_]{1,60}$/.test(root.code) ? root.code : 'UNKNOWN', response.status);
  if (!Object.hasOwn(root, 'data')) throw new CanvaError('UNKNOWN', response.status);
  return root.data;
}
const checked = <T>(verify: (v: unknown) => T, v: unknown): T => { try { return verify(v); } catch { throw new CanvaError('UNKNOWN', 200); } };

export type CanvaApi = Readonly<{
  status: (scope: DesignsScope, designId: string | null) => Promise<CanvaStatus>;
  start: (scope: DesignsScope) => Promise<CanvaConnectStart>;
  finish: (scope: DesignsScope, input: { code: string; state: string }) => Promise<void>;
  disconnect: (scope: DesignsScope) => Promise<void>;
  send: (scope: DesignsScope, input: { designId: string; version: number; title: string; file: Uint8Array }) => Promise<CanvaLinkView>;
  exportLink: (scope: DesignsScope, linkId: string, format: 'pdf' | 'png') => Promise<CanvaExport>;
}>;

export const canvaApi: CanvaApi = {
  status: async (scope, designId) => checked(verifyCanvaStatus, await call(`${base(scope)}${designId ? `?designId=${encodeURIComponent(designId.toLowerCase())}` : ''}`, { method: 'GET' })),
  start: async scope => checked(verifyCanvaConnectStart, await call(`${base(scope)}/connect/start`, { method: 'POST', command: CANVA_COMMANDS.start })),
  finish: async (scope, input) => { await call(`${base(scope)}/connect/finish`, { method: 'POST', command: CANVA_COMMANDS.finish, json: input }); },
  disconnect: async scope => { await call(`${base(scope)}/disconnect`, { method: 'POST', command: CANVA_COMMANDS.disconnect }); },
  send: async (scope, input) => {
    if (!UUID.test(input.designId) || !Number.isSafeInteger(input.version) || input.version < 1) throw new CanvaError('INVALID', 0);
    return checked(verifyCanvaLink, await call(`${base(scope)}/designs/${input.designId.toLowerCase()}/send`, { method: 'POST', command: CANVA_COMMANDS.send,
      file: { bytes: input.file, type: PPTX_TYPE, headers: { 'X-HON-Design-Version': String(input.version), 'X-HON-Design-Title': encodeURIComponent([...input.title].slice(0, 50).join('')) } } }));
  },
  exportLink: async (scope, linkId, format) => {
    if (!UUID.test(linkId)) throw new CanvaError('INVALID', 0);
    return checked(verifyCanvaExport, await call(`${base(scope)}/links/${linkId.toLowerCase()}/export`, { method: 'POST', command: CANVA_COMMANDS.export, json: { format } }));
  },
};

/** Where the Canva sign-in page sends the person back to (/canva-callback): the school and the design to reopen. */
export const CANVA_RETURN_KEY = 'hon.canva.return';
export type CanvaReturn = { organizationId: string; schoolId: string; designId: string; at: number };
export function readCanvaReturn(storage: Pick<Storage, 'getItem'> | null, now = Date.now()): CanvaReturn | null {
  try {
    const v = JSON.parse(storage?.getItem(CANVA_RETURN_KEY) ?? 'null') as Partial<CanvaReturn> | null;
    if (!v || typeof v !== 'object' || !UUID.test(String(v.organizationId)) || !UUID.test(String(v.schoolId)) || !UUID.test(String(v.designId))
      || typeof v.at !== 'number' || now - v.at > 15 * 60_000 || v.at > now + 60_000) return null;
    return { organizationId: String(v.organizationId), schoolId: String(v.schoolId), designId: String(v.designId), at: v.at };
  } catch { return null; }
}
