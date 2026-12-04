import type { SchoolContactCard, SchoolContactRow } from '@hon/contracts';

/**
 * Owner audit 2026-12-03: a current student never reads "No plan on file". Legacy and demo memberships carry a plan
 * code but no catalog plan, so the plan name is empty; show the code made readable instead (DEMO_KIDS_KARATE -> Kids Karate).
 */
export function readablePlanCode(code: string | null | undefined): string | null {
  if (!code) return null;
  const words = code.replace(/^DEMO_/, '').split(/[_\s-]+/).filter(Boolean);
  if (!words.length) return null;
  return words.map(w => /^\d+$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

/** The plan line of a contacts row: plan (or its readable code) · program, or null when the row has neither. */
export function rowPlanLabel(row: Pick<SchoolContactRow, 'planName' | 'planCode' | 'programName'>): string | null {
  const plan = row.planName ?? readablePlanCode(row.planCode);
  // A plan named after its program ("Kids Karate · Kids Karate") is said once.
  const program = row.programName && row.programName.toLowerCase() !== plan?.toLowerCase() ? row.programName : null;
  const text = [plan, program].filter(Boolean).join(' · ');
  return text || null;
}

const CURRENT = new Set(['ACTIVE', 'FROZEN', 'CANCELLATION_PENDING']);
/**
 * The card Overview's plan: the overview's plan name, else the newest current membership in the Membership section
 * (its plan name or readable code). Null only when neither is known.
 */
export function cardPlanName(card: Pick<SchoolContactCard, 'overview' | 'membership'>): string | null {
  if (card.overview.planName) return card.overview.planName;
  if (!card.membership.allowed) return null;
  const current = card.membership.items.find(m => CURRENT.has(m.state));
  return current ? current.planName ?? readablePlanCode(current.planCode) : null;
}

/** One CSV cell: quoted, doubled quotes, and a leading formula sign defused so a spreadsheet never runs it. */
export function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  // A plain phone number (+15551234567) is data, not a formula, and stays as typed.
  const safe = /^[=+\-@\t\r]/.test(text) && !/^\+\d{6,15}$/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}
export function csvOf(rows: readonly (readonly (string | number | null | undefined)[])[]): string {
  return rows.map(r => r.map(csvCell).join(',')).join('\r\n');
}
