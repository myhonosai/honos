import type { Metadata } from 'next';
import { TvShowPage } from '../../../components/design-editor/tv-show';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Lobby TV', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** A school's lobby TV (0779): no account and no tenant id; the link token alone names the slide show and the server decides. */
export default async function LobbyTvRoute({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <TvShowPage token={/^[A-Za-z0-9_-]{43}$/.test(token) ? token : 'invalid'}/>;
}
