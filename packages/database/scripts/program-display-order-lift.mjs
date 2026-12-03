/**
 * 0738 (program display order) redefines six reads so their program lists sort by the school's own order: only the program
 * ORDER BY changes (`ORDER BY g.name,g.id` becomes `ORDER BY g.display_order,g.name,g.id`, likewise for z and y, and
 * `ORDER BY btrim(g.name), g.id` becomes `ORDER BY g.display_order, btrim(g.name), g.id`). Proofs that pin one of these
 * bodies exactly against the migration that wrote it expect that body with the same rewrite, byte for byte.
 */
export const PROGRAM_ORDER_REDEFINED = Object.freeze(['read_calendar_settings', 'read_school_calendar_cards', 'read_school_class_series',
  'read_school_contact_list', 'read_school_membership_plan_catalog', 'read_walkin_kiosk_settings']);

/** The installed body of `name` (bare, hon.-prefixed or a full signature) after 0738, given its body before 0738. */
export function bodyAfterProgramOrder(name, body) {
  const bare = String(name).replace(/^hon\./, '').replace(/\(.*$/, '');
  if (typeof body !== 'string' || !PROGRAM_ORDER_REDEFINED.includes(bare)) return body;
  const out = body.replace(/ORDER BY ([gzy])\.name,\1\.id/g, 'ORDER BY $1.display_order,$1.name,$1.id')
    .replace(/ORDER BY btrim\(g\.name\), g\.id/g, 'ORDER BY g.display_order, btrim(g.name), g.id');
  if (out === body) throw new Error(`0738 lift: ${bare} has no program ORDER BY to rewrite`);
  return out;
}
