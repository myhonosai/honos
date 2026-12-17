import { redirect } from 'next/navigation';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';

/** Organization CRM moved to its own layer at /org/locations (owner 2026-12-10); old links keep their group. */
export default async function OrganizationCrmMovedRoute({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }): Promise<never> {
  await requireVerifiedWebSession();
  const id = (await searchParams).organizationId;
  const organizationId = typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : null;
  redirect(organizationId ? `/org/locations?organizationId=${organizationId}` : '/org/locations');
}
