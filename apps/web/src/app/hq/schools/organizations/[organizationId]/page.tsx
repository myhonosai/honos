import type { Metadata } from 'next';
import { HqOrganizationDetail } from '../../../../../components/hq-organizations/organization-detail';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON HQ | Organization', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** Opened through one of its locations (`?location=`); the page shows nothing unless that location belongs to this organization. */
export default async function HqOrganizationPage({ params, searchParams }: { params: Promise<{ organizationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>> }): Promise<React.ReactElement> {
  const [{ organizationId }, q] = await Promise.all([params, searchParams]);
  const location = typeof q.location === 'string' ? q.location : null;
  return <HqOrganizationDetail key={`${organizationId}:${location ?? ''}`} organizationId={organizationId} locationId={location}/>;
}
