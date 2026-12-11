/**
 * School website chat bubble (0733, CA4; docs/architecture/SCHOOL_WEBSITE_CHAT.md). A visitor of a published school
 * website starts a chat with a first name, an email or a mobile and a message; the chat is a WEB_CHAT conversation in the
 * school's inbox and staff replies show in the visitor's panel. The visitor holds a token that reaches only that chat.
 */

export const WEBSITE_CHAT_LIMITS = { nameMax: 80, emailMax: 254, messageMax: 1000, messages: 100 } as const;
/** The header that carries the visitor's chat token on send and read. */
export const WEBSITE_CHAT_TOKEN_HEADER = 'x-hon-chat-token';
export const WEBSITE_CHAT_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const E164 = /^\+[1-9]\d{7,14}$/;
const EMAIL = /^[^@\s\u0000-\u001f\u007f]{1,64}@[^@\s\u0000-\u001f\u007f]+\.[A-Za-z]{2,}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

export interface WebsiteChatStartInput { name: string; email?: string; mobile?: string; message: string; clientMessageId: string }
export interface WebsiteChatSendInput { message: string; clientMessageId: string }
export interface WebsiteChatMessage { id: string; from: 'VISITOR' | 'SCHOOL'; body: string; at: string }
export interface WebsiteChatView { visitorName: string; messages: WebsiteChatMessage[] }
/** What every public chat call answers. `token` only on the call that started the chat. */
export type WebsiteChatResult =
  | { result: 'started'; token: string; chat: WebsiteChatView }
  | { result: 'ok'; chat: WebsiteChatView }
  | { result: 'invalid' | 'unavailable' | 'gone' | 'rate-limited' };

function invalid(): never { throw new Error('Invalid website chat data.'); }
function exact(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (required.some(k => !(k in row)) || Object.keys(row).some(k => !required.includes(k) && !optional.includes(k))) invalid();
  return row;
}
function message(value: unknown): string {
  if (typeof value !== 'string') invalid();
  const body = value.replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!body || body.length > WEBSITE_CHAT_LIMITS.messageMax) invalid();
  return body;
}

/** The visitor's start form, checked before it leaves the browser and again by the API (and the database). */
export function validateWebsiteChatStart(value: unknown): WebsiteChatStartInput {
  const row = exact(value, ['name', 'message', 'clientMessageId'], ['email', 'mobile']);
  if (typeof row.name !== 'string' || !row.name.trim() || row.name.trim().length > WEBSITE_CHAT_LIMITS.nameMax || CONTROL.test(row.name)) invalid();
  if (typeof row.clientMessageId !== 'string' || !UUID.test(row.clientMessageId)) invalid();
  const out: WebsiteChatStartInput = { name: row.name.trim(), message: message(row.message), clientMessageId: row.clientMessageId };
  if ('email' in row) {
    if (typeof row.email !== 'string' || row.email.trim().length > WEBSITE_CHAT_LIMITS.emailMax || !EMAIL.test(row.email.trim())) invalid();
    out.email = row.email.trim().toLowerCase();
  }
  if ('mobile' in row) { if (typeof row.mobile !== 'string' || !E164.test(row.mobile.trim())) invalid(); out.mobile = row.mobile.trim(); }
  if (!out.email && !out.mobile) invalid();
  return out;
}
export function validateWebsiteChatSend(value: unknown): WebsiteChatSendInput {
  const row = exact(value, ['message', 'clientMessageId']);
  if (typeof row.clientMessageId !== 'string' || !UUID.test(row.clientMessageId)) invalid();
  return { message: message(row.message), clientMessageId: row.clientMessageId };
}
/** The visitor's view of their own chat (no staff names, nothing else about the school's records). */
export function verifyWebsiteChatView(value: unknown): WebsiteChatView {
  const row = exact(value, ['visitorName', 'messages']);
  if (typeof row.visitorName !== 'string' || !row.visitorName || row.visitorName.length > WEBSITE_CHAT_LIMITS.nameMax) invalid();
  if (!Array.isArray(row.messages) || row.messages.length > WEBSITE_CHAT_LIMITS.messages) invalid();
  const messages = row.messages.map(m => {
    const x = exact(m, ['id', 'from', 'body', 'at']);
    if (typeof x.id !== 'string' || !UUID.test(x.id) || (x.from !== 'VISITOR' && x.from !== 'SCHOOL') || typeof x.body !== 'string' || !x.body || x.body.length > 1600
      || typeof x.at !== 'string' || !INSTANT.test(x.at)) invalid();
    return { id: x.id, from: x.from, body: x.body, at: x.at } as WebsiteChatMessage;
  });
  return { visitorName: row.visitorName, messages };
}
/** One whole API answer. */
export function verifyWebsiteChatResult(value: unknown): WebsiteChatResult {
  const row = exact(value, ['result'], ['token', 'chat']);
  if (row.result === 'started') {
    exact(value, ['result', 'token', 'chat']);
    if (typeof row.token !== 'string' || !WEBSITE_CHAT_TOKEN.test(row.token)) invalid();
    return { result: 'started', token: row.token, chat: verifyWebsiteChatView(row.chat) };
  }
  if (row.result === 'ok') { exact(value, ['result', 'chat']); return { result: 'ok', chat: verifyWebsiteChatView(row.chat) }; }
  if (row.result === 'invalid' || row.result === 'unavailable' || row.result === 'gone' || row.result === 'rate-limited') {
    exact(value, ['result']); return { result: row.result };
  }
  invalid();
}

/**
 * 0781 the chat bubble on a school's own website (docs/architecture/HON_EMBED_CODE.md part B). Its public code names the
 * school's bubble the way a site address names a HON website; the chat calls and answers are the same as above.
 */
export const CHAT_WIDGET_KEY = /^[0-9a-f]{48}$/;
export function chatWidgetKeyOk(value: unknown): value is string { return typeof value === 'string' && CHAT_WIDGET_KEY.test(value); }
export const CHAT_WIDGET_LIMITS = { headingMax: 80, greetingMax: 300 } as const;
/** What the bubble shows before a chat starts. */
export type ChatWidgetFace = { result: 'ok'; schoolName: string; heading: string; greeting: string } | { result: 'invalid' | 'unavailable' };
export function verifyChatWidgetFace(value: unknown): ChatWidgetFace {
  const row = exact(value, ['result'], ['schoolName', 'heading', 'greeting']);
  if (row.result === 'ok') {
    exact(value, ['result', 'schoolName', 'heading', 'greeting']);
    if (typeof row.schoolName !== 'string' || !row.schoolName || row.schoolName.length > 200
      || typeof row.heading !== 'string' || row.heading.length > CHAT_WIDGET_LIMITS.headingMax
      || typeof row.greeting !== 'string' || row.greeting.length > CHAT_WIDGET_LIMITS.greetingMax) invalid();
    return { result: 'ok', schoolName: row.schoolName, heading: row.heading, greeting: row.greeting };
  }
  if (row.result === 'invalid' || row.result === 'unavailable') { exact(value, ['result']); return { result: row.result }; }
  invalid();
}
/** Staff settings (Texts): the bubble's switch, words and code. publicKey is null until the first save. */
export interface ChatWidgetSettings { enabled: boolean; heading: string; greeting: string; publicKey: string | null; version: number; live: boolean; canManage: boolean }
export interface ChatWidgetSettingsInput { enabled: boolean; heading: string; greeting: string; newCode: boolean; expectedVersion: number }
export interface ChatWidgetReceipt { record: ChatWidgetSettings; replayed: boolean }
function words(value: unknown, max: number): string {
  if (typeof value !== 'string' || CONTROL.test(value)) invalid();
  const text = value.trim();
  if (text.length > max) invalid();
  return text;
}
export function validateChatWidgetSettingsInput(value: unknown): ChatWidgetSettingsInput {
  const row = exact(value, ['enabled', 'heading', 'greeting', 'newCode', 'expectedVersion']);
  if (typeof row.enabled !== 'boolean' || typeof row.newCode !== 'boolean' || !Number.isSafeInteger(row.expectedVersion) || (row.expectedVersion as number) < 0) invalid();
  return { enabled: row.enabled, heading: words(row.heading, CHAT_WIDGET_LIMITS.headingMax), greeting: words(row.greeting, CHAT_WIDGET_LIMITS.greetingMax),
    newCode: row.newCode, expectedVersion: row.expectedVersion as number };
}
export function validateChatWidgetSettings(value: unknown): ChatWidgetSettings {
  const row = exact(value, ['enabled', 'heading', 'greeting', 'publicKey', 'version', 'live', 'canManage']);
  if (typeof row.enabled !== 'boolean' || typeof row.live !== 'boolean' || typeof row.canManage !== 'boolean'
    || !Number.isSafeInteger(row.version) || (row.version as number) < 0
    || !(row.publicKey === null || chatWidgetKeyOk(row.publicKey)) || (row.publicKey === null) !== (row.version === 0)) invalid();
  return { enabled: row.enabled, heading: words(row.heading, CHAT_WIDGET_LIMITS.headingMax), greeting: words(row.greeting, CHAT_WIDGET_LIMITS.greetingMax),
    publicKey: row.publicKey as string | null, version: row.version as number, live: row.live, canManage: row.canManage };
}
export function validateChatWidgetReceipt(value: unknown): ChatWidgetReceipt {
  const row = exact(value, ['record', 'replayed']);
  if (typeof row.replayed !== 'boolean') invalid();
  return { record: validateChatWidgetSettings(row.record), replayed: row.replayed };
}
