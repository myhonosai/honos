import type { Metadata } from 'next';
import { CertificatePrint } from '../../../../../components/design-editor/certificate-print';
import { requireVerifiedWebSession } from '../../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Print belt certificates', referrer: 'no-referrer', robots: { index: false, follow: false } };

type PrintCertificatesProps = { searchParams: Promise<{ design?: unknown }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Belt certificates for a test day (0741). The school comes from the shell; the designs and pickers APIs authorize it again. */
export default async function PrintCertificatesPage({ searchParams }: PrintCertificatesProps) {
  await requireVerifiedWebSession();
  const design = (await searchParams).design;
  return <CertificatePrint initialDesignId={typeof design === 'string' && UUID.test(design) ? design.toLowerCase() : ''} />;
}
