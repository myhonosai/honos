import { CONTACT_TAG_LIMITS, type SchoolContactRow } from '@hon/contracts';
import type { ContactFilters, ContactsApi } from './contacts-http';
import type { PeopleScope } from './http';
import { contactsText, type ContactsKey } from './contacts-copy';
import { exportText } from './contacts-export-copy';
import { csvOf, rowPlanLabel } from './plan-label';
import { TagError, type TagsApi } from './tags-http';

/**
 * Manus gap 3 (owner 2026-12-15): download the whole contact list as the filters show it, with the columns staff pick.
 * Reads only through the existing contacts list (people.read, school-scoped, signed cursor) and the tag lookup
 * (contact.tag.read); nothing new on the server and nothing is sent anywhere.
 */
export const EXPORT_COLUMNS = ['name', 'givenName', 'familyName', 'type', 'plan', 'belt', 'ends', 'age', 'tags', 'email', 'phone'] as const;
export type ExportColumn = typeof EXPORT_COLUMNS[number];
export const DEFAULT_EXPORT_COLUMNS: readonly ExportColumn[] = ['name', 'type', 'plan', 'belt', 'ends', 'tags', 'email', 'phone'];
/** A school bigger than this exports in parts (filter by segment or belt); the file says it was cut. */
export const EXPORT_MAX_ROWS = 5000;

export type ExportResult = Readonly<{ rows: readonly SchoolContactRow[]; tags: ReadonlyMap<string, readonly string[]> | null; truncated: boolean }>;
export type ExportProgress = (read: number) => void;

/** Every page of the list for these filters, in the list's order, up to EXPORT_MAX_ROWS; then the tags of those rows. */
export async function collectContacts(list: Pick<ContactsApi, 'list'>, scope: PeopleScope, filters: ContactFilters, signal: AbortSignal,
  options: Readonly<{ tags?: Pick<TagsApi, 'lookup'> | undefined; withTags: boolean; onProgress?: ExportProgress | undefined }>): Promise<ExportResult> {
  const rows: SchoolContactRow[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  let truncated = false;
  do {
    const page = await list.list(scope, filters, cursor, false, signal);
    for (const row of page.rows) {
      const id = row.personId.toLowerCase();
      if (seen.has(id)) continue; // a contact that moved between pages is written once
      if (rows.length >= EXPORT_MAX_ROWS) { truncated = true; break; }
      seen.add(id); rows.push(row);
    }
    options.onProgress?.(rows.length);
    cursor = truncated ? null : page.nextCursor;
  } while (cursor);
  let tags: Map<string, readonly string[]> | null = null;
  if (options.withTags && options.tags && rows.length) {
    tags = new Map();
    try {
      for (let i = 0; i < rows.length; i += CONTACT_TAG_LIMITS.lookupMax) {
        const part = await options.tags.lookup(scope, rows.slice(i, i + CONTACT_TAG_LIMITS.lookupMax).map(r => r.personId), signal);
        for (const [id, list] of part) tags.set(id, list);
      }
    } catch (error) {
      // A role without tags still gets its file, without the tags column; anything else stops the export.
      if (error instanceof TagError && error.kind === 'DENIED') tags = null; else throw error;
    }
  }
  return { rows, tags, truncated };
}

/** The CSV text for the chosen columns, in the fixed column order. The tags column is left out when tags were not read. */
export function exportCsv(language: string, result: ExportResult, chosen: ReadonlySet<ExportColumn>): string {
  const columns = EXPORT_COLUMNS.filter(c => chosen.has(c) && (c !== 'tags' || result.tags));
  const cell = (r: SchoolContactRow, c: ExportColumn): string | number => {
    switch (c) {
      case 'name': return `${r.givenName} ${r.familyName}`.trim();
      case 'givenName': return r.givenName;
      case 'familyName': return r.familyName;
      case 'type': return contactsText(language, `row${r.segment}` as ContactsKey);
      case 'plan': return rowPlanLabel(r) ?? '';
      case 'belt': return r.ranks.map(x => x.rank).join('; ');
      case 'ends': return r.membershipEndsAt ? r.membershipEndsAt.slice(0, 10) : '';
      case 'age': return r.age ?? '';
      case 'tags': return (result.tags?.get(r.personId.toLowerCase()) ?? []).join('; ');
      case 'email': return r.email ?? '';
      case 'phone': return r.phoneE164 ?? '';
    }
  };
  return csvOf([columns.map(c => exportText(language, `col_${c}`)), ...result.rows.map(r => columns.map(c => cell(r, c)))]);
}

/** contacts-2026-12-15.csv, in the browser's local date. */
export function exportFileName(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `contacts-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.csv`;
}
