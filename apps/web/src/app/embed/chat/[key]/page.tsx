import type { Metadata } from 'next';
import { EmbeddedChat } from '../../../../components/embed/embedded-chat';

export const metadata: Metadata = { title: 'Chat with us', referrer: 'no-referrer', robots: { index: false, follow: false } };

/**
 * 0781: a school's chat bubble inside a corner frame on the school's own website (embed.js data-hon-chat). Public and
 * session-free; the same chat as a HON website's bubble, reached by the bubble's code instead of a site address.
 */
export default async function EmbeddedChatPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return <EmbeddedChat chatKey={/^[a-f0-9]{48}$/.test(key) ? key : 'invalid'} />;
}
