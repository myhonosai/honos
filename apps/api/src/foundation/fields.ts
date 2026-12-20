/** The input's own fields without the undefined ones (optional DTO fields the client left out). */
export function definedFields(input: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input ?? {}).filter(([, value]) => value !== undefined));
}

/** A timestamp from pg (Date) or already as text, as ISO text. */
export function asIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}
