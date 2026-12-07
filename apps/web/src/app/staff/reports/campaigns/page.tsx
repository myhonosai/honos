import type { Metadata } from 'next';
import { CampaignRevenuePage } from '../../../../components/campaign-revenue/report';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Campaign revenue', referrer: 'no-referrer', robots: { index: false, follow: false } };

export default async function CampaignRevenueRoute() { await requireVerifiedWebSession(); return <CampaignRevenuePage />; }
