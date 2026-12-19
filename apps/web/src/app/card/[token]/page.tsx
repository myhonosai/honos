import type { Metadata } from 'next';
import { CardLinkPage } from '../../../components/card-link/family-page';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Card on file', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** 0788 family card-update link: no account and no tenant id; the token alone names the link and the server decides everything. */
export default async function CardLinkRoute({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <CardLinkPage token={/^[A-Za-z0-9_-]{43}$/.test(token) ? token : 'invalid'}/>;
}
