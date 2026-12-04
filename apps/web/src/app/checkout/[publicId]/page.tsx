import type { Metadata } from 'next';
import { PublicCheckoutPage } from '../../../components/school-checkout/public-checkout';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Sign up', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** A checkout page's family link (0620): no account and no tenant id; the link id alone names the page and the server decides what is shown. */
// MT3 (0738): ?c=<token> is a personal link from a school's text or email; the page asks the server who it is for.
export default async function PublicCheckoutRoute({ params, searchParams }: { params: Promise<{ publicId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { publicId } = await params;
  const c = (await searchParams).c;
  return <PublicCheckoutPage publicId={/^[a-f0-9]{48}$/.test(publicId) ? publicId : 'invalid'} contactToken={typeof c === 'string' && /^[A-Za-z0-9_-]{32}$/.test(c) ? c : null}/>;
}
