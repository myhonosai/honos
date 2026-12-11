/** Organization CRM choices for the sign-in workspace picker and the School CRM shell's school chooser (pure, no React). */
export const ORGANIZATION_CRM_PATH = '/org';
const ORG_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Organization CRM is its own layer at /org (owner 2026-12-10, "like hq to school"); it names the organization, never a location. */
export function organizationHref(organizationId: string, path: string = ORGANIZATION_CRM_PATH): string {
  return ORG_UUID.test(organizationId) ? `${path}?${new URLSearchParams({ organizationId: organizationId.toLowerCase() })}` : path;
}
/** One Organization CRM choice per organization where this person can open two or more locations; listed first. */
export function organizationChoices(choices: readonly { schoolId: string; organizationId: string; organizationName: string }[]): { organizationId: string; organizationName: string; schoolId: string }[] {
  const seen = new Map<string, { organizationId: string; organizationName: string; schoolId: string; n: number }>();
  for (const c of choices) { const o = seen.get(c.organizationId); if (o) o.n++; else seen.set(c.organizationId, { organizationId: c.organizationId, organizationName: c.organizationName, schoolId: c.schoolId, n: 1 }); }
  return [...seen.values()].filter(o => o.n >= 2).map(({ n: _n, ...o }) => o);
}

/** Sign-in lands a group owner straight in Organization CRM (owner 2026-12-09): only when this person's choices hold exactly
 *  one organization with two or more locations; anyone with several groups, or none, still chooses here. */
export function singleOrganization(choices: readonly { schoolId: string; organizationId: string; organizationName: string }[]): { organizationId: string; organizationName: string; schoolId: string } | null {
  const orgs = organizationChoices(choices);
  return orgs.length === 1 ? orgs[0]! : null;
}
/** Once per signed-in person per browser tab, so coming back to this page (Change school) never bounces straight out again;
 *  a different sign-in in the same tab lands in Organization CRM again. */
export const ORGANIZATION_AUTO_OPEN_KEY = 'hon.entry.organization-auto-opened';
export function claimOrganizationAutoOpen(storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined, subject: string): boolean {
  if (!subject) return false;
  const mark = subjectMark(subject); // not the raw sign-in id
  try { if (!storage || storage.getItem(ORGANIZATION_AUTO_OPEN_KEY) === mark) return false; storage.setItem(ORGANIZATION_AUTO_OPEN_KEY, mark); return true; } catch { return false; }
}

/** A short hash of the sign-in subject, so per-tab marks belong to one person without storing their sign-in id. */
export function subjectMark(subject: string): string {
  let h = 5381; for (let i = 0; i < subject.length; i++) h = ((h * 33) ^ subject.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
