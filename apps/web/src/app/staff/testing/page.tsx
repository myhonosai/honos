import type { Metadata } from 'next';
import { BeltTestsPage } from '../../../components/belt-tests/belt-tests';
import { requireVerifiedWebSession } from '../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Belt tests', referrer: 'no-referrer', robots: { index: false, follow: false } };

type BeltTestsProps = { searchParams: Promise<{ test?: unknown }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Belt tests (0757): one page for tests, roster, paid and promotion. The school comes from the shell; the API authorizes it again. */
export default async function StaffBeltTestsPage({ searchParams }: BeltTestsProps) {
  await requireVerifiedWebSession();
  const test = (await searchParams).test;
  return <BeltTestsPage initialTestId={typeof test === 'string' && UUID.test(test) ? test.toLowerCase() : null} />;
}
