import type { Metadata } from 'next';
import { CertificateStudio } from '../../../../components/belt-tests/certificates';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Belt certificates', referrer: 'no-referrer', robots: { index: false, follow: false } };

type CertificatesProps = { searchParams: Promise<{ test?: unknown }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Belt certificates (0757): choose or upload a design, then merge a test's students into one PDF. The APIs authorize the school again. */
export default async function StaffTestingCertificatesPage({ searchParams }: CertificatesProps) {
  await requireVerifiedWebSession();
  const test = (await searchParams).test;
  return <CertificateStudio initialTestId={typeof test === 'string' && UUID.test(test) ? test.toLowerCase() : ''} />;
}
