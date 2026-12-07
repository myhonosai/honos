import { CREATIVE_NO_LIMIT_CREDITS } from '@hon/contracts';

/**
 * Credits left, written for a person: a grouped number ("1,240"), or null when the school has no limit (HON's own
 * school holds one HON_OWN lot of a billion credits, which must never be shown as a number).
 */
/**
 * The no-limit (HON_OWN) lot starts at 1,000,000,000 and its available count goes down as the school spends, so anything
 * from 900,000,000 up is that lot (no real balance comes near it) and reads as "no limit", not a raw number.
 */
export const CREATIVE_NO_LIMIT_FLOOR = CREATIVE_NO_LIMIT_CREDITS - 100_000_000;
export function creditsLeft(available: number, language: string): string | null {
  if (available >= CREATIVE_NO_LIMIT_FLOOR) return null;
  try { return available.toLocaleString(language); } catch { return available.toLocaleString('en'); }
}
