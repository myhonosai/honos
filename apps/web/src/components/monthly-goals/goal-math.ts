import type { SchoolGoalMetric } from '@hon/contracts';

/** Small goal helpers shared by the School Home card and the Organization CRM goals form. */
/** Decimal places of a currency, so minor units (cents) turn into the amount people type. */
export function currencyDigits(currency: string): number {
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return 2; }
}
/** YYYY-MM moved by n months. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}
/** Typed goal to the stored target: whole minor units for money, a whole count otherwise; null when it is not a usable number. */
export function parseGoal(text: string, metric: SchoolGoalMetric, currency: string): number | null {
  const clean = text.replace(/[\s,$₩€]/g, '');
  if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  const value = metric === 'REVENUE' ? Math.round(Number(clean) * 10 ** currencyDigits(currency)) : Number(clean);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

