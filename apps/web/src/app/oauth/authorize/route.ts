import { HON_SESSION_COOKIE, sessionConfig, verifySession } from '@hon/auth';
import { NextRequest, NextResponse } from 'next/server';
import { NO_STORE, redirectUri, webAuthConfig } from '../../../server/auth-http';
import { ASSISTANT_AUTHORIZE_COOKIE, ASSISTANT_AUTHORIZE_SECONDS, ASSISTANT_CONSENT_PATH, ASSISTANT_SIGN_IN, assistantAuthorizeQuery,
  encodeAssistantAuthorize } from '../../../server/assistant-authorize';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEADERS = { ...NO_STORE, 'X-Robots-Tag': 'noindex, nofollow' };
function secure(request: NextRequest): boolean {
  try { return new URL(redirectUri(request, webAuthConfig())).protocol === 'https:'; } catch { return true; }
}
function cookie(request: NextRequest, value: string, maxAge: number) {
  return { name: ASSISTANT_AUTHORIZE_COOKIE, value, httpOnly: true, secure: secure(request), sameSite: 'lax' as const, path: ASSISTANT_CONSENT_PATH, maxAge };
}

/**
 * OAuth authorize for outside AI assistants (0768). The return address is not checked yet, so a bad request is answered here
 * and never sent back to it. A good one is kept for ten minutes for the consent page; someone not signed in signs in first
 * and comes back to the consent page. Only fixed relative Locations are used.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const query = assistantAuthorizeQuery(request.nextUrl.searchParams);
  if (!query) return new NextResponse('This connection request is not valid. Start again from your AI assistant.', {
    status: 400, headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } });
  let signedIn = false;
  try { const token = request.cookies.get(HON_SESSION_COOKIE)?.value; if (token) { verifySession(token, sessionConfig()); signedIn = true; } } catch { signedIn = false; }
  const response = new NextResponse(null, { status: 303, headers: { ...HEADERS, Location: signedIn ? ASSISTANT_CONSENT_PATH : ASSISTANT_SIGN_IN } });
  response.cookies.set(cookie(request, encodeAssistantAuthorize(query), ASSISTANT_AUTHORIZE_SECONDS));
  return response;
}

/** The consent page clears the request once the owner chose Allow or Cancel. Same origin only; clearing is harmless. */
export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const response = new NextResponse(null, { status: 204, headers: HEADERS });
  response.cookies.set(cookie(request, '', 0));
  return response;
}
