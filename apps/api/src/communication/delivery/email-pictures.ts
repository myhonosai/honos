/**
 * 0653 pictures inside email blasts. A blast body holds whole lines {{picture:<assetId>}}; the worker reads which of them
 * are READY pictures of the blast's school (hon.communication_email_pictures, lease holder only) and the email adapter turns
 * the message into a plain-text part (each picture line becomes its /m/<token> link) and an HTML part (each picture line
 * becomes an image from that link). A picture line that matches no listed picture (deleted since, or written by a merge
 * tag) is dropped. A message without listed pictures stays text only.
 *
 * 0654 adds video lines {{video:<assetId>}}: the text part gets the video page link /v/<token>, the HTML part the video's
 * poster (/m/<token>/poster) linking to that page. Only videos whose 720p copy is DONE are listed.
 */
import { EMAIL_BUTTON_LINE, EMAIL_DIVIDER_LINE, EMAIL_HEADING_LINE, isEmailDesignLine } from '@hon/contracts';

export interface EmailPicture {
  assetId: string;
  kind: 'IMAGE' | 'VIDEO';
  token: string;
  title: string;
  width: number;
  height: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const LINE = /^\{\{(picture|video):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}\}$/;
const TITLE = /^(?=\S)[^\u0000-\u001f\u007f]{1,100}(?<=\S)$/;
/** Pictures are shown at most this wide; most email clients lay out at about 600 pixels. */
export const EMAIL_PICTURE_MAX_WIDTH = 600;

/** The pictures the database listed, or null (no pictures: text only). Anything malformed lists no picture. */
export function verifyEmailPictures(value: unknown): EmailPicture[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value) || value.length > 10) return [];
  const pictures: EmailPicture[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const p = item as Record<string, unknown>;
    if (Object.keys(p).sort().join() !== 'assetId,height,kind,title,token,width' || (p.kind !== 'IMAGE' && p.kind !== 'VIDEO')
      || typeof p.assetId !== 'string' || !UUID.test(p.assetId)
      || typeof p.token !== 'string' || !TOKEN.test(p.token) || typeof p.title !== 'string' || !TITLE.test(p.title)
      || !Number.isInteger(p.width) || !Number.isInteger(p.height) || (p.width as number) < 1 || (p.height as number) < 1
      || (p.width as number) > 20000 || (p.height as number) > 20000) return [];
    pictures.push({ assetId: p.assetId, kind: p.kind, token: p.token, title: p.title, width: p.width as number, height: p.height as number });
  }
  return pictures;
}

/** A public site origin fit for picture links (https, or http on localhost for local runs), or null. */
export function pictureOrigin(value: string | undefined): string | null {
  if (!value) return null;
  return /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(value) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(value) ? value : null;
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/**
 * The text and HTML parts of a message with pictures. Email designer M1: heading (`# text`), button (`[Label](https://...)`)
 * and divider (`---`) lines become a heading, a button and a rule; the text part shows the heading words and "Label: link".
 */
/**
 * 0731: which lines of a filled email may be drawn as a heading, button or divider. Only the lines the author wrote as design
 * lines in the saved blast body (the template, before merge tags were filled). Filling a tag never adds a line, so line i of
 * the email is line i of the template; when a line written without tags differs, the lines no longer match and nothing is
 * drawn as design. A filled value (a stored name such as "[Pay](https://...)") therefore never becomes a button.
 */
export function emailDesignLines(content: string, template: string | null | undefined, origin?: string | null): ReadonlySet<number> {
  if (typeof template !== 'string') return new Set();
  const marker = origin ? new RegExp(`\\]\\(${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/checkout/[a-f0-9]{48}\\?c=\\{\\{contact\\}\\}\\)$`) : null;
  const mail = content.replace(/\r\n?/g, '\n').split('\n'), saved = template.replace(/\r\n?/g, '\n').split('\n');
  if (mail.length !== saved.length) return new Set();
  const lines = new Set<number>();
  for (let i = 0; i < saved.length; i++) {
    if (!saved[i]!.includes('{{') && saved[i] !== mail[i]) return new Set();
    // A button whose saved link holds a merge tag is not drawn: a filled value must never choose where a button goes.
    // The one exception is the personal checkout marker (MT3): /checkout/<publicId>?c={{contact}}, filled by the database
    // with that contact's token (or dropped), and only on HON's own site (origin), so a token never goes to another host.
    const link = marker ? saved[i]!.replace(marker, '](/checkout/)') : saved[i]!;
    if (isEmailDesignLine(saved[i]!) && !/\]\([^)]*\{\{/.test(link)) lines.add(i);
  }
  return lines;
}

export function renderEmailWithPictures(content: string, pictures: readonly EmailPicture[], origin: string,
  designLines: ReadonlySet<number> = new Set()): { text: string; html: string } {
  const byId = new Map(pictures.map(p => [p.assetId, p]));
  const text: string[] = [];
  const blocks: string[] = [];
  let paragraph: string[] = [];
  // BL2: HON's own checkout and video page links written in the message become links in the HTML part (the text part keeps them as is).
  const own = new RegExp(`${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(?:checkout/[a-f0-9]{48}(?:\\?c=[A-Za-z0-9_-]{32})?|v/[A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])`, 'g');
  const linked = (line: string) => escapeHtml(line).replace(own, url => `<a href="${url}" style="color:#1f2933">${url}</a>`);
  const close = () => { if (paragraph.length) { blocks.push(`<p style="margin:0 0 16px 0">${paragraph.join('<br>')}</p>`); paragraph = []; } };
  for (const [index, line] of content.replace(/\r\n?/g, '\n').split('\n').entries()) {
    const match = LINE.exec(line);
    if (match) {
      const picture = byId.get(match[2]!);
      if (!picture || picture.kind !== (match[1] === 'video' ? 'VIDEO' : 'IMAGE')) continue;
      const width = Math.min(picture.width, EMAIL_PICTURE_MAX_WIDTH);
      const height = Math.max(1, Math.round(picture.height * width / picture.width));
      close();
      if (picture.kind === 'VIDEO') {
        const page = `${origin}/v/${picture.token}`, poster = `${origin}/m/${picture.token}/poster`;
        text.push(`${picture.title}: ${page}`);
        blocks.push(`<p style="margin:0 0 16px 0"><a href="${escapeHtml(page)}"><img src="${escapeHtml(poster)}" alt="${escapeHtml(picture.title)}" width="${width}" height="${height}" `
          + `style="display:block;max-width:100%;height:auto;border:0"></a><a href="${escapeHtml(page)}" style="color:#1f2933">${escapeHtml(picture.title)}</a></p>`);
        continue;
      }
      const src = `${origin}/m/${picture.token}`;
      text.push(src);
      blocks.push(`<p style="margin:0 0 16px 0"><img src="${escapeHtml(src)}" alt="${escapeHtml(picture.title)}" width="${width}" height="${height}" `
        + `style="display:block;max-width:100%;height:auto;border:0"></p>`);
      continue;
    }
    const design = designLines.has(index);
    const heading = design ? EMAIL_HEADING_LINE.exec(line) : null, button = design ? EMAIL_BUTTON_LINE.exec(line) : null;
    if (heading) {
      close();
      text.push(heading[1]!);
      blocks.push(`<h2 style="margin:0 0 16px 0;font-size:24px;line-height:1.25;font-weight:bold;color:#1f2933">${escapeHtml(heading[1]!)}</h2>`);
      continue;
    }
    if (button) {
      close();
      text.push(`${button[1]!}: ${button[2]!}`);
      blocks.push(`<p style="margin:8px 0 24px 0"><a href="${escapeHtml(button[2]!)}" style="display:inline-block;padding:12px 24px;background:#1f2933;color:#ffffff;`
        + `border-radius:6px;font-weight:bold;text-decoration:none">${escapeHtml(button[1]!)}</a></p>`);
      continue;
    }
    if (design && EMAIL_DIVIDER_LINE.test(line)) {
      close();
      text.push(line);
      blocks.push('<hr style="border:0;border-top:1px solid #d9dee3;margin:8px 0 24px 0">');
      continue;
    }
    text.push(line);
    if (line.trim() === '') close(); else paragraph.push(linked(line));
  }
  close();
  const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>'
    + '<body style="margin:0;padding:24px;background:#ffffff;color:#1f2933;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5">'
    + `<div style="max-width:${EMAIL_PICTURE_MAX_WIDTH}px;margin:0 auto">${blocks.join('')}</div></body></html>`;
  return { text: text.join('\n'), html };
}
