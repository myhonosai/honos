import type { Metadata } from 'next';
import { LeadFunnelPage } from '../../../../components/lead-funnel/report';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Lead funnel', referrer: 'no-referrer', robots: { index: false, follow: false } };

export default async function LeadFunnelRoute() { await requireVerifiedWebSession(); return <LeadFunnelPage />; }
