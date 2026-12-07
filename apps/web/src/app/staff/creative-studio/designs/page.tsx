import type { Metadata } from 'next';
import { Designs } from '../../../../components/design-editor/designs';
import { requireVerifiedWebSession } from '../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Designs', referrer: 'no-referrer', robots: { index: false, follow: false } };

type DesignsProps = { searchParams: Promise<{ open?: unknown }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Flyers, posters, postcards and social posts. The school comes from the shell; the designs API authorizes it again. */
export default async function CreativeDesignsPage({ searchParams }: DesignsProps) {
  await requireVerifiedWebSession();
  const open = (await searchParams).open;
  return <Designs initialOpenId={typeof open === 'string' && UUID.test(open) ? open.toLowerCase() : ''} />;
}
