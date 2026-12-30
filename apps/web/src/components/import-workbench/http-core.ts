import { exchangeJson } from '../http-exchange';

/**
 * The request layer the CSV import screens share (students 0226, classes and attendance 0333, memberships 0334). Reads send
 * no Idempotency-Key and no query string; each command sends its own X-HON-Human-Command and an Idempotency-Key. Each
 * screen keeps its own error class and its own meaning of a refused answer (`errorFor`); only the transport is shared.
 */
export type Owned = () => boolean;
export type ImportScope = Readonly<{ organizationId: string; schoolId: string }>;
type BaseKind = 'SESSION' | 'INVALID' | 'UNKNOWN';

const RESPONSE_MAX = 4_000_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const codeOf = (v: unknown): string | null => v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { code?: unknown }).code === 'string' ? (v as { code: string }).code : null;
function data(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data') || !Object.hasOwn(value, 'meta')) throw new Error('shape');
  return (value as { data: unknown }).data;
}

/**
 * `resource` is the path segment under the school (e.g. `student-imports`). `error` makes this screen's error for a kind,
 * `errorFor` reads a refused answer, and `isOwn` tells this screen's errors apart from anything else thrown.
 */
export function importRequests<E extends Error>(resource: string, error: (kind: BaseKind) => E,
  errorFor: (status: number, code: string | null) => E, isOwn: (value: unknown) => value is E) {
  function base(scope: ImportScope): string {
    if (!UUID.test(scope.organizationId) || !UUID.test(scope.schoolId)) throw error('INVALID');
    return `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/${resource}`;
  }
  function batchPath(scope: ImportScope, batchId: string): string {
    if (!UUID.test(batchId)) throw error('INVALID');
    return `${base(scope)}/${batchId.toLowerCase()}`;
  }
  const exchange = (path: string, signal: AbortSignal, owned: Owned, command?: Readonly<{ name: string; body: string; key: string }>) =>
    exchangeJson(path, signal, owned, kind => error(kind), command, RESPONSE_MAX);

  async function read<T>(path: string, verify: (v: unknown) => T, signal: AbortSignal, owned: Owned): Promise<T> {
    let answer: { status: number; value: unknown };
    try { answer = await exchange(path, signal, owned); }
    catch (thrown) { if (isOwn(thrown) || signal.aborted) throw thrown; throw error('UNKNOWN'); }
    if (answer.status !== 200) throw errorFor(answer.status, codeOf(answer.value));
    try { return verify(data(answer.value)); } catch { throw error('UNKNOWN'); }
  }
  async function command<T>(path: string, name: string, body: unknown, key: string, verify: (v: unknown) => T, signal: AbortSignal, owned: Owned): Promise<T> {
    if (typeof key !== 'string' || !UUID.test(key)) throw error('INVALID');
    let answer: { status: number; value: unknown };
    // Unlike a read, an aborted command is UNKNOWN: it may have reached the server.
    try { answer = await exchange(path, signal, owned, { name, body: JSON.stringify(body), key }); }
    catch (thrown) { if (isOwn(thrown)) throw thrown; throw error('UNKNOWN'); }
    if (answer.status !== 200) throw errorFor(answer.status, codeOf(answer.value));
    try { return verify(data(answer.value)); } catch { throw error('UNKNOWN'); }
  }
  function checked<T>(validate: () => T): T { try { return validate(); } catch { throw error('INVALID'); } }
  return { base, batchPath, read, command, checked };
}

/** The header row of a CSV (RFC 4180 quoting), for the column mapping. Null when it is not a usable header row. */
export function csvHeaders(text: string, maxColumns: number): string[] | null {
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const cells: string[] = [];
  let cell = '', quoted = false, i = 0;
  for (; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"') { if (source[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') { cells.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') break;
    else cell += ch;
  }
  if (quoted) return null;
  cells.push(cell);
  if (!cells.length || cells.length > maxColumns || new Set(cells).size !== cells.length || cells.some((h) => !h.trim() || h.length > 80)) return null;
  return cells;
}
