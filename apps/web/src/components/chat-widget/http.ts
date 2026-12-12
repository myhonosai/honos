import { validateChatWidgetReceipt, validateChatWidgetSettings, validateChatWidgetSettingsInput, type ChatWidgetReceipt, type ChatWidgetSettings, type ChatWidgetSettingsInput } from '@hon/contracts';

/**
 * 0781 staff side of the chat bubble for a school's own website. Same-origin calls only. The read carries no key; the save
 * carries X-HON-Human-Command: chat-widget and an Idempotency-Key. The database re-checks conversation.read / .manage.
 */
export type ChatWidgetErrorKind = 'SESSION' | 'DENIED' | 'STALE' | 'INVALID' | 'UNKNOWN';
export class ChatWidgetError extends Error { constructor(readonly kind: ChatWidgetErrorKind) { super(kind); } }
export type ChatWidgetScope = Readonly<{ organizationId: string; schoolId: string }>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (kind: ChatWidgetErrorKind = 'UNKNOWN'): never => { throw new ChatWidgetError(kind); };
const url = (scope: ChatWidgetScope) => {
  if (!UUID.test(scope.organizationId) || !UUID.test(scope.schoolId)) fail();
  return `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/chat-widget`;
};

async function call(scope: ChatWidgetScope, save?: { input: ChatWidgetSettingsInput; key: string }, signal?: AbortSignal): Promise<unknown> {
  if (save && !UUID.test(save.key)) fail();
  let response: Response;
  try {
    response = await fetch(url(scope), {
      method: save ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json', ...(save ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': 'chat-widget', 'Idempotency-Key': save.key } : {}) },
      ...(save ? { body: JSON.stringify(save.input) } : {}), ...(signal ? { signal } : {}),
    });
  } catch (error) { if (signal?.aborted) throw error; return fail(); }
  if (response.status === 401) fail('SESSION');
  if (response.status === 403) fail('DENIED');
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) fail();
  const text = await response.text().catch(() => fail());
  if (text.length > 65536) fail();
  let root: { data?: unknown; code?: unknown };
  try { root = JSON.parse(text) as typeof root; } catch { return fail(); }
  if (!root || typeof root !== 'object') fail();
  if (response.status === 409 && root.code === 'CHAT_WIDGET_STALE') fail('STALE');
  if (response.status === 400 && root.code === 'INVALID_CHAT_WIDGET') fail('INVALID');
  if (!response.ok || !Object.hasOwn(root, 'data')) fail();
  return root.data;
}

export async function loadChatWidget(scope: ChatWidgetScope, signal?: AbortSignal): Promise<ChatWidgetSettings> {
  const data = await call(scope, undefined, signal);
  try { return validateChatWidgetSettings(data); } catch { return fail(); }
}
export async function saveChatWidget(scope: ChatWidgetScope, input: ChatWidgetSettingsInput, key: string): Promise<ChatWidgetReceipt> {
  let body: ChatWidgetSettingsInput;
  try { body = validateChatWidgetSettingsInput(input); } catch { return fail('INVALID'); }
  const data = await call(scope, { input: body, key });
  try { return validateChatWidgetReceipt(data); } catch { return fail(); }
}
