import { CREATIVE_NO_LIMIT_CREDITS } from '@hon/contracts';

/**
 * Credits left, written for a person: a grouped number ("1,240"), or null when the school has no limit (HON's own
 * school holds one HON_OWN lot of a billion credits, which must never be shown as a number).
 */
export function creditsLeft(available: number, language: string): string | null {
  if (available >= CREATIVE_NO_LIMIT_CREDITS) return null;
  try { return available.toLocaleString(language); } catch { return available.toLocaleString('en'); }
}
