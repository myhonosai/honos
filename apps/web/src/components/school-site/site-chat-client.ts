import { verifyWebsiteChatResult, WEBSITE_CHAT_TOKEN, websiteSlugOk, type WebsiteChatResult, type WebsiteChatSendInput, type WebsiteChatStartInput } from '@hon/contracts';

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
const path = (slug: string, end: 'start' | 'messages') => `/api/v1/public/site-chat/${slug}/${end}`;
export function startSiteChat(slug: string, input: WebsiteChatStartInput & { website?: string }): Promise<WebsiteChatResult> {
  if (!websiteSlugOk(slug)) return Promise.resolve({ result: 'invalid' });
  return call(path(slug, 'start'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
}
export function sendSiteChat(slug: string, token: string, input: WebsiteChatSendInput): Promise<WebsiteChatResult> {
  if (!websiteSlugOk(slug) || !WEBSITE_CHAT_TOKEN.test(token)) return Promise.resolve({ result: 'invalid' });
  return call(path(slug, 'messages'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hon-Chat-Token': token }, body: JSON.stringify(input) });
}
export function readSiteChat(slug: string, token: string): Promise<WebsiteChatResult> {
  if (!websiteSlugOk(slug) || !WEBSITE_CHAT_TOKEN.test(token)) return Promise.resolve({ result: 'invalid' });
  return call(path(slug, 'messages'), { method: 'GET', headers: { 'X-Hon-Chat-Token': token } });
}

/** The visitor's token for one site, kept in this browser only. Storage can be missing or blocked: then the chat lasts for the page. */
const KEY = (slug: string) => `hon-site-chat:${slug}`;
export const chatTokenStore = {
  get(slug: string): string | null {
    try { const v = window.localStorage.getItem(KEY(slug)); return v && WEBSITE_CHAT_TOKEN.test(v) ? v : null; } catch { return null; }
  },
  set(slug: string, token: string): void { try { window.localStorage.setItem(KEY(slug), token); } catch { /* page-only chat */ } },
  clear(slug: string): void { try { window.localStorage.removeItem(KEY(slug)); } catch { /* nothing kept */ } },
};
