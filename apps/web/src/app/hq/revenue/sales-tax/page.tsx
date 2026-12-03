import type { Metadata } from 'next';
import { HqCaSalesTaxPage } from '../../../../components/hq-ca-sales-tax/hq-ca-sales-tax';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON HQ | California sales tax', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The HQ layout verifies the session; the sales tax API decides HQ authority on every read and every rate add. */
export default function HqCaSalesTaxRoute(): React.ReactElement {
  return <HqCaSalesTaxPage/>;
}
