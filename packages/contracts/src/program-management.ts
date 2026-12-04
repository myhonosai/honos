/**
 * Program management from Calendar settings → Programs: list every program (archived ones too), change a program's name,
 * description and ages, archive it and restore it. Archived = the existing CANCELLED status, which every program picker,
 * shared calendar and kiosk read already leaves out. The server checks every rule again; these validators keep the web and the
 * API on one shape.
 */
export const PROGRAM_NAME_MAX_LENGTH = 140;
export const PROGRAM_DESCRIPTION_MAX_LENGTH = 2000;
/** 99 years, in months. */
export const PROGRAM_AGE_MONTHS_MAX = 1188;
export const PROGRAM_LIST_MAX = 500;
export const PROGRAM_COMMANDS = { update: 'program.update', archive: 'program.archive', restore: 'program.restore', reorder: 'program.reorder' } as const;
export type ProgramManagedStatus = 'ACTIVE' | 'ARCHIVED';

export interface ManagedProgram {
  programId: string; name: string; description: string | null; minimumAgeMonths: number | null; maximumAgeMonths: number | null;
  status: ProgramManagedStatus; version: number;
}
export interface ProgramList { programs: ManagedProgram[] }
export interface UpdateProgramInput {
  expectedVersion: number; name: string; description: string | null; minimumAgeMonths: number | null; maximumAgeMonths: number | null;
}
export interface ProgramVersionInput { expectedVersion: number }
/** The school's active programs in their new order (first = top of every program list and picker), each with the version read. */
export interface ReorderProgramsInput { programs: { programId: string; expectedVersion: number }[] }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
function invalid(): never { throw new Error('INVALID_PROGRAM_INPUT'); }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some((k) => !keys.includes(k)) || keys.some((k) => !Object.hasOwn(row, k))) invalid();
  return row;
}
function version(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid();
  return value;
}
function name(value: unknown): string {
  if (typeof value !== 'string') invalid();
  const v = value.trim();
  if (!v || v.length > PROGRAM_NAME_MAX_LENGTH || /[\r\n]/.test(v) || CONTROL.test(v)) invalid();
  return v;
}
function description(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') invalid();
  const v = value.trim();
  if (v.length > PROGRAM_DESCRIPTION_MAX_LENGTH || CONTROL.test(v)) invalid();
  return v || null;
}
function months(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > PROGRAM_AGE_MONTHS_MAX) invalid();
  return value;
}
function storedMonths(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}

export function validateUpdateProgramInput(value: unknown): UpdateProgramInput {
  const row = record(value, ['expectedVersion', 'name', 'description', 'minimumAgeMonths', 'maximumAgeMonths']);
  const input = { expectedVersion: version(row.expectedVersion), name: name(row.name), description: description(row.description),
    minimumAgeMonths: months(row.minimumAgeMonths), maximumAgeMonths: months(row.maximumAgeMonths) };
  if (input.minimumAgeMonths !== null && input.maximumAgeMonths !== null && input.maximumAgeMonths < input.minimumAgeMonths) invalid();
  return input;
}
export function validateProgramVersionInput(value: unknown): ProgramVersionInput {
  const row = record(value, ['expectedVersion']);
  return { expectedVersion: version(row.expectedVersion) };
}
export function validateReorderProgramsInput(value: unknown): ReorderProgramsInput {
  const row = record(value, ['programs']);
  if (!Array.isArray(row.programs) || !row.programs.length || row.programs.length > PROGRAM_LIST_MAX) invalid();
  const programs = row.programs.map((entry: unknown) => {
    const e = record(entry, ['programId', 'expectedVersion']);
    return { programId: validateProgramId(e.programId), expectedVersion: version(e.expectedVersion) };
  });
  if (new Set(programs.map((p) => p.programId)).size !== programs.length) invalid();
  return { programs };
}
export function validateProgramId(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) invalid();
  return value.toLowerCase();
}

/** One program as the API answers it. Anything else is refused, so the page never shows a guessed program. */
export function verifyManagedProgram(value: unknown): ManagedProgram {
  const row = record(value, ['programId', 'name', 'description', 'minimumAgeMonths', 'maximumAgeMonths', 'status', 'version']);
  if (row.status !== 'ACTIVE' && row.status !== 'ARCHIVED') invalid();
  // Older rows may hold names or descriptions that predate these limits; the read is still shown as it is stored.
  if (typeof row.name !== 'string' || !row.name || (row.description !== null && typeof row.description !== 'string')) invalid();
  const program: ManagedProgram = { programId: validateProgramId(row.programId), name: row.name, description: row.description as string | null,
    minimumAgeMonths: storedMonths(row.minimumAgeMonths), maximumAgeMonths: storedMonths(row.maximumAgeMonths), status: row.status, version: version(row.version) };
  return program;
}
export function verifyProgramList(value: unknown): ProgramList {
  const row = record(value, ['programs']);
  if (!Array.isArray(row.programs) || row.programs.length > PROGRAM_LIST_MAX) invalid();
  const programs = row.programs.map(verifyManagedProgram);
  if (new Set(programs.map((p) => p.programId)).size !== programs.length) invalid();
  return { programs };
}
