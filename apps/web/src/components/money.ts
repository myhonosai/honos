/** US dollars from cents (HON OS sells in USD only). `trimWhole` shows $249 instead of $249.00. */
export function formatUsd(cents: number, locale = 'en-US', trimWhole = false): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', ...(trimWhole && cents % 100 === 0 ? { minimumFractionDigits: 0 } : {}) }).format(cents / 100);
}
