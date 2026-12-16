import { chatWidgetKeyOk, verifyChatWidgetFace, verifyWebsiteChatResult, WEBSITE_CHAT_TOKEN, websiteSlugOk, type ChatWidgetFace, type WebsiteChatResult, type WebsiteChatSendInput, type WebsiteChatStartInput } from '@hon/contracts';

/**
 * 0733: the visitor side of a school website chat. Same-origin calls only (no cookies, no redirects), answers read through
 * a byte cap and checked against the contract; anything unexpected is 'unavailable', never server text.
 */
const CAP = 256 * 1024;
async function call(path: string, init: RequestInit): Promise<WebsiteChatResult> {
  const abort = new AbortController(), timer = setTimeout(() => abort.abort(), 10000);
  try {
    const response = await fetch(path, { ...init, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: abort.signal });
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? '') || !response.body) { await response.body?.cancel(); return { result: 'unavailable' }; }
    const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0, text = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > CAP) { await reader.cancel(); return { result: 'unavailable' }; }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    const out = verifyWebsiteChatResult(JSON.parse(text));
    const expected = { started: 201, ok: 200, invalid: 400, unavailable: 404, gone: 410, 'rate-limited': 429 }[out.result];
    return response.status === expected ? out : { result: 'unavailable' };
  } catch { return { result: 'unavailable' }; }
  finally { clearTimeout(timer); }
}
/**
 * Where a chat lives: a school's HON website (by its slug) or, from 0781, the chat bubble a school puts on its own website
 * (by the bubble's 48-hex code). Both speak the same start / messages API; only the address differs.
 */
export type ChatPlace = { site: string } | { widget: string };
const placeOk = (place: ChatPlace): boolean => ('site' in place ? websiteSlugOk(place.site) : chatWidgetKeyOk(place.widget));
const placePath = (place: ChatPlace, end: 'start' | 'messages') =>
  'site' in place ? `/api/v1/public/site-chat/${place.site}/${end}` : `/api/v1/public/chat-widget/${place.widget}/${end}`;
const placeName = (place: ChatPlace) => ('site' in place ? place.site : `bubble:${place.widget}`);

export function startPlaceChat(place: ChatPlace, input: WebsiteChatStartInput & { website?: string }): Promise<WebsiteChatResult> {
  if (!placeOk(place)) return Promise.resolve({ result: 'invalid' });
  return call(placePath(place, 'start'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
}
export function sendPlaceChat(place: ChatPlace, token: string, input: WebsiteChatSendInput): Promise<WebsiteChatResult> {
  if (!placeOk(place) || !WEBSITE_CHAT_TOKEN.test(token)) return Promise.resolve({ result: 'invalid' });
  return call(placePath(place, 'messages'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hon-Chat-Token': token }, body: JSON.stringify(input) });
}
export function readPlaceChat(place: ChatPlace, token: string): Promise<WebsiteChatResult> {
  if (!placeOk(place) || !WEBSITE_CHAT_TOKEN.test(token)) return Promise.resolve({ result: 'invalid' });
  return call(placePath(place, 'messages'), { method: 'GET', headers: { 'X-Hon-Chat-Token': token } });
}
export const startSiteChat = (slug: string, input: WebsiteChatStartInput & { website?: string }) => startPlaceChat({ site: slug }, input);
export const sendSiteChat = (slug: string, token: string, input: WebsiteChatSendInput) => sendPlaceChat({ site: slug }, token, input);
export const readSiteChat = (slug: string, token: string) => readPlaceChat({ site: slug }, token);

/**
 * 0781: what a bubble shows (school name, heading, greeting), or 'unavailable' when HON answers that it is off, unknown or
 * the school is not live. null means no verified answer (network or transport trouble): callers keep what they show.
 */
export async function readChatWidgetFace(key: string, signal?: AbortSignal): Promise<ChatWidgetFace | null> {
  if (!chatWidgetKeyOk(key)) return { result: 'invalid' };
  try {
    const response = await fetch(`/api/v1/public/chat-widget/${key}/face`, { credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', ...(signal ? { signal } : {}) });
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? '')) { await response.body?.cancel(); return null; }
    const text = await response.text();
    if (text.length > 8192) return null;
    const out = verifyChatWidgetFace(JSON.parse(text));
    const expected = { ok: 200, invalid: 400, unavailable: 404 }[out.result];
    return response.status === expected ? out : null;
  } catch { return null; }
}

/** The visitor's token for one site, kept in this browser only. Storage can be missing or blocked: then the chat lasts for the page. */
const KEY = (name: string) => `hon-site-chat:${name}`;
const storeName = (where: string | ChatPlace) => (typeof where === 'string' ? where : placeName(where));
export const chatTokenStore = {
  get(where: string | ChatPlace): string | null {
    try { const v = window.localStorage.getItem(KEY(storeName(where))); return v && WEBSITE_CHAT_TOKEN.test(v) ? v : null; } catch { return null; }
  },
  set(where: string | ChatPlace, token: string): void { try { window.localStorage.setItem(KEY(storeName(where)), token); } catch { /* page-only chat */ } },
  clear(where: string | ChatPlace): void { try { window.localStorage.removeItem(KEY(storeName(where))); } catch { /* nothing kept */ } },
};
