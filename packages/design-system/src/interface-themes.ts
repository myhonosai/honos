export const HON_INTERFACE_THEMES = [
  {
    id: 'big-button',
    label: 'Big-Button / Phone',
    detail: 'Large touch targets and simple, mobile-first navigation',
    recommendedFor: 'families, newer staff, and on-the-go school operations',
  },
  {
    id: 'modern',
    label: 'Modern HON',
    detail: 'Balanced visual quality and operational clarity',
    recommendedFor: 'most schools and daily staff operations',
  },
] as const;

/**
 * Every view id a saved preference can hold. 'classic' was retired (owner, 2026-12-03): it is no longer offered, and
 * a saved 'classic' opens as Modern (see honInterfaceView). The id stays in the type so legacy rows still read.
 */
export type HonInterfaceTheme = (typeof HON_INTERFACE_THEMES)[number]['id'] | 'classic';
/** A view a person can pick today: Big Button or Modern. */
export type HonOfferedInterfaceTheme = (typeof HON_INTERFACE_THEMES)[number]['id'];
/** The view to show for a saved preference. Presentation only: a retired Classic opens as Modern. */
export function honInterfaceView(theme: HonInterfaceTheme): HonOfferedInterfaceTheme {
  return theme === 'classic' ? 'modern' : theme;
}
export const DEFAULT_HON_INTERFACE_THEME: HonInterfaceTheme = 'modern';
/** Family pages start in Big-Button / Phone (U8); a family member can still switch. Presentation only: it never changes access, data or actions. */
export const FAMILY_DEFAULT_HON_INTERFACE_THEME: HonInterfaceTheme = 'big-button';
