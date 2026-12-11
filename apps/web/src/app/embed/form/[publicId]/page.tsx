import type { Metadata } from 'next';
import { EmbeddedLeadForm } from '../../../../components/embed/embedded-lead-form';

export const metadata: Metadata = { title: 'Enquiry form', referrer: 'no-referrer', robots: { index: false, follow: false } };

/**
 * Backlog #4: a published lead form inside a frame on a school's own website (embed.js). Public and session-free: the
 * same form and checks as /forms/<id>, without page chrome. This path, and only /embed/*, may be framed by other sites.
 */
export default async function EmbeddedFormPage({ params }: { params: Promise<{ publicId: string }> }) {
  const { publicId } = await params;
  return <EmbeddedLeadForm publicId={/^[a-f0-9]{48}$/.test(publicId) ? publicId : 'invalid'} />;
}
