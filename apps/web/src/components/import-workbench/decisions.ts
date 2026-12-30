/** What staff chose for a row on an import screen; shared by the student, classes/attendance and membership imports. */
export type Choice = 'IMPORT' | 'SKIP';
export type DecidableRow = Readonly<{ index: number; errors: readonly string[]; choice: Choice | null }>;
export type DecidableDetail = Readonly<{ batch: Readonly<{ status: string }>; rows: readonly DecidableRow[] }>;

/** The choice shown for a row: an unsaved edit (a row with problems can only be skipped), else the saved one, else the default. */
export function effectiveChoice(row: DecidableRow, choices: Readonly<Record<number, Choice>>): Choice {
  const edit = choices[row.index];
  if (edit && (edit === 'SKIP' || row.errors.length === 0)) return edit;
  return row.choice ?? (row.errors.length ? 'SKIP' : 'IMPORT');
}
/** The decisions the server does not have yet. */
export function unsavedDecisions(detail: DecidableDetail, choices: Readonly<Record<number, Choice>>): { index: number; choice: Choice }[] {
  if (detail.batch.status !== 'STAGED') return [];
  return detail.rows.filter((r) => effectiveChoice(r, choices) !== r.choice).map((r) => ({ index: r.index, choice: effectiveChoice(r, choices) }));
}
