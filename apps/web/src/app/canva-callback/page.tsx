import type { Metadata } from 'next';
import { CanvaCallback } from '../../components/design-editor/canva-callback';
import { requireVerifiedWebSession } from '../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Canva', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** Canva sends the person back here after they allow HON (C1b). The school-scoped API finishes the connection. */
export default async function CanvaCallbackPage() {
  await requireVerifiedWebSession();
  return <CanvaCallback />;
}
