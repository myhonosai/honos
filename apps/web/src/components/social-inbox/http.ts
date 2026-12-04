import {
  SOCIAL_INBOX_CHANGE_COMMAND, SOCIAL_INBOX_COMMENT_COMMAND, SOCIAL_INBOX_REPLY_COMMAND, SOCIAL_INBOX_RESOLVE_COMMAND, SOCIAL_MESSAGE_TEXT_MAX,
  validateSocialCommentActionInput, validateSocialConversationChangeInput, validateSocialMessageResolveInput, validateSocialReplyInput,
  verifySocialCommentActionResult, verifySocialConversation, verifySocialConversationDetail, verifySocialInboxList, verifySocialMessage, verifySocialReplyResult,
  type SocialCommentActionResult, type SocialConversation, type SocialConversationDetail, type SocialInboxList, type SocialMessage, type SocialReplyResult,
} from '@hon/contracts';

/**
 * School social inbox (0435): Messenger, Instagram DMs and comments. Same-origin calls only. Reads carry no key (the API
 * refuses one); every command carries its X-HON-Human-Command and an Idempotency-Key. The server re-checks
 * marketing.social.inbox at the school, the account's inbox switch and the 24-hour window; nothing here is authority.
 */
export type SocialInboxErrorKind = 'SESSION' | 'DENIED' | 'REFUSED' | 'LIMIT' | 'UNKNOWN';
export class SocialInboxError extends Error { constructor(readonly kind: SocialInboxErrorKind, readonly code: string | null = null) { super(code ?? kind); } }
export type SocialInboxScope = Readonly<{ organizationId: string; schoolId: string }>;

/** Definite refusals: nothing was sent or changed. Anything else that is not a success is UNKNOWN. */
export const SOCIAL_INBOX_REFUSALS = [
  'SOCIAL_INBOX_NOT_ENABLED', 'SOCIAL_INBOX_OFF', 'SOCIAL_REPLY_WINDOW_CLOSED', 'SOCIAL_INBOX_STATE', 'SOCIAL_VERSION_CONFLICT',
  'SOCIAL_CONVERSATION_NOT_FOUND', 'SOCIAL_MESSAGE_NOT_FOUND', 'SOCIAL_INVALID', 'IDEMPOTENCY_KEY_REUSED',
] as const;
const REFUSAL = new Set<string>(SOCIAL_INBOX_REFUSALS);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const KEY = /^[A-Za-z0-9-]{8,200}$/;
const MAX_BYTES = 2_000_000;
function unknown(): never { throw new SocialInboxError('UNKNOWN'); }
function id(value: string): string { if (!UUID.test(value)) unknown(); return value.toLowerCase(); }
function base(scope: SocialInboxScope): string {
  return `/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/marketing/social/inbox`;
}

async function call(url: string, command?: Readonly<{ name: string; key: string; body: unknown }>, signal?: AbortSignal): Promise<{ data: unknown; replayed: boolean | null }> {
  if (command && !KEY.test(command.key)) unknown();
  let response: Response;
  try {
    response = await fetch(url, {
      method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': command.name, 'Idempotency-Key': command.key } : {}) },
      ...(command ? { body: JSON.stringify(command.body) } : {}), ...(signal ? { signal } : {}),
    });
  } catch { throw new SocialInboxError('UNKNOWN'); }
  if (response.status === 401) throw new SocialInboxError('SESSION');
  if (response.status === 403) throw new SocialInboxError('DENIED');
  if (response.status === 429) throw new SocialInboxError('LIMIT');
  if (response.redirected || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) unknown();
  const text = await response.text().catch(() => unknown());
  if (text.length > MAX_BYTES) unknown();
  let value: unknown;
  try { value = JSON.parse(text); } catch { unknown(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) unknown();
  const root = value as Record<string, unknown>;
  if (!response.ok) {
    const code = typeof root.code === 'string' ? root.code : null;
    if (code && REFUSAL.has(code) && ((response.status >= 400 && response.status < 500) || (code === 'SOCIAL_INBOX_NOT_ENABLED' && response.status === 503))) throw new SocialInboxError('REFUSED', code);
    unknown();
  }
  if (!Object.hasOwn(root, 'data') || !root.meta || typeof root.meta !== 'object') unknown();
  const replayed = (root.meta as { replayed?: unknown }).replayed;
  return { data: root.data, replayed: typeof replayed === 'boolean' ? replayed : null };
}
function verified<T>(verify: (v: unknown) => T, value: unknown): T { try { return verify(value); } catch { return unknown(); } }

/** Newest activity first, at most 50; `before` is the last row's lastMessageAt for the next page. */
export async function loadSocialInbox(scope: SocialInboxScope, options: { unreadOnly?: boolean; before?: string } = {}, signal?: AbortSignal): Promise<SocialInboxList> {
  const params = new URLSearchParams();
  if (options.unreadOnly) params.set('view', 'UNREAD');
  if (options.before !== undefined) { if (!ISO.test(options.before)) unknown(); params.set('before', options.before); }
  const q = params.toString();
  return verified(verifySocialInboxList, (await call(base(scope) + (q ? `?${q}` : ''), undefined, signal)).data);
}
export async function loadSocialConversation(scope: SocialInboxScope, conversationId: string, signal?: AbortSignal): Promise<SocialConversationDetail> {
  const cid = id(conversationId);
  const detail = verified(verifySocialConversationDetail, (await call(`${base(scope)}/conversations/${cid}`, undefined, signal)).data);
  if (detail.conversation.conversationId !== cid) unknown();
  return detail;
}
export async function markSocialRead(scope: SocialInboxScope, conversation: SocialConversation, key: string): Promise<SocialConversation> {
  const cid = id(conversation.conversationId);
  const body = validateSocialConversationChangeInput({ expectedVersion: conversation.version, read: true });
  const out = verified(verifySocialConversation, (await call(`${base(scope)}/conversations/${cid}`, { name: SOCIAL_INBOX_CHANGE_COMMAND, key, body })).data);
  if (out.conversationId !== cid) unknown();
  return out;
}
/** A reply is recorded first, then sent once; the answer says SENT, FAILED or UNKNOWN. A retry must reuse the key. */
export async function replySocial(scope: SocialInboxScope, conversationId: string, text: string, key: string): Promise<SocialReplyResult> {
  const cid = id(conversationId);
  const body = validateSocialReplyInput({ text });
  const out = verified(verifySocialReplyResult, (await call(`${base(scope)}/conversations/${cid}/reply`, { name: SOCIAL_INBOX_REPLY_COMMAND, key, body })).data);
  if (out.conversation.conversationId !== cid || out.message.text !== body.text) unknown();
  return out;
}
export async function hideSocialComment(scope: SocialInboxScope, conversationId: string, action: 'HIDE' | 'UNHIDE', key: string): Promise<SocialCommentActionResult> {
  const cid = id(conversationId);
  const body = validateSocialCommentActionInput({ action });
  const out = verified(verifySocialCommentActionResult, (await call(`${base(scope)}/conversations/${cid}/comment`, { name: SOCIAL_INBOX_COMMENT_COMMAND, key, body })).data);
  if (out.conversation.conversationId !== cid || out.action !== action) unknown();
  return out;
}
/** Settles a reply whose outcome was not known: the person says whether it reached them. */
export async function resolveSocialReply(scope: SocialInboxScope, message: SocialMessage, outcome: 'SENT' | 'NOT_SENT', key: string): Promise<SocialMessage> {
  const mid = id(message.messageId);
  const body = validateSocialMessageResolveInput({ expectedVersion: message.version, outcome });
  const out = verified(verifySocialMessage, (await call(`${base(scope)}/messages/${mid}/resolve`, { name: SOCIAL_INBOX_RESOLVE_COMMAND, key, body })).data);
  if (out.messageId !== mid) unknown();
  return out;
}
export function socialReplyOk(text: string): boolean { return text.trim().length > 0 && text.length <= SOCIAL_MESSAGE_TEXT_MAX; }
