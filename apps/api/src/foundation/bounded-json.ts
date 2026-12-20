/** Reads a provider's JSON answer, refusing more than `limit` bytes or bytes that are not valid UTF-8. */
export async function boundedJson(response: Response, limit: number): Promise<unknown> {
  if (!response.body) throw new Error('MISSING_BODY');
  const reader = response.body.getReader(); let bytes = 0; const chunks: Uint8Array[] = [];
  try {
    while (true) { const part = await reader.read(); if (part.done) break; bytes += part.value.length; if (bytes > limit) throw new Error('RESPONSE_TOO_LARGE'); chunks.push(part.value); }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { await reader.cancel().catch(() => {}); }
}
