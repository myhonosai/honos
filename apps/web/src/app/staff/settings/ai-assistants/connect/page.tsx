import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { AssistantConsent } from '../../../../../components/school-assistants/consent';
import { ASSISTANT_AUTHORIZE_COOKIE, decodeAssistantAuthorize } from '../../../../../server/assistant-authorize';
import { requireVerifiedWebSession } from '../../../../../server/require-web-session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'HON | Connect an AI assistant', referrer: 'no-referrer', robots: { index: false, follow: false } };

/** The consent page for an assistant's sign-in request (kept by /oauth/authorize). The API checks the client, return address and owner. */
export default async function AssistantConsentPage() {
  await requireVerifiedWebSession();
  const query = decodeAssistantAuthorize((await cookies()).get(ASSISTANT_AUTHORIZE_COOKIE)?.value);
  return <AssistantConsent query={query} />;
}
