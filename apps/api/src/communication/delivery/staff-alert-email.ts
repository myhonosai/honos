import { pictureOrigin } from './email-pictures.js';

/**
 * 0780 staff alert email card: the HTML part of "New lead: <name>" / "New text from <name>" / "New website chat from <name>",
 * sent to a staff member whose alert switch is on. The text part is the body the database built and says the same. Every
 * value is escaped. The button opens the fixed HON path the database chose (the contact card for a lead, the Texts inbox
 * for a message) when HON_PUBLIC_ORIGIN is a valid origin; otherwise the card has no button.
 */
export interface StaffAlertEmailInput {
  kind: 'NEW_LEAD' | 'NEW_MESSAGE';
  schoolName: string;
  contactName: string;
  sourceLabel: string;
  preview: string | null;
  openPath: string;
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PATHS = new RegExp(`^/staff/(?:people\\?person=${UUID}|texts\\?conversation=${UUID})$`, 'i');

export function staffAlertOrigin(origin: string | undefined): string | null {
  return pictureOrigin(origin?.trim()) ?? null;
}

/** Only the two fixed paths with one id are ever linked; anything else gets no button. */
export function staffAlertUrl(origin: string | null, path: string): string | null {
  if (!origin || !PATHS.test(path)) return null;
  return `${origin}${path.toLowerCase()}`;
}

const NAVY = '#071426', CARD = '#0f2033', LINE = '#2f4a63', TEXT = '#e7eef9', MUTED = '#b7c7d9', BLUE = '#1f6bff', LIME = '#9be22b';

export function staffAlertHtml(input: StaffAlertEmailInput, origin: string | null): string {
  const url = staffAlertUrl(origin, input.openPath);
  const lead = input.kind === 'NEW_LEAD';
  const rows: [string, string][] = lead
    ? [['Name', input.contactName], ['From', input.sourceLabel]]
    : [['From', input.contactName], ['Channel', input.sourceLabel]];
  if (!lead && input.preview) rows.push(['Message', input.preview]);
  const body = rows.map(([label, value], index) => {
    const top = index ? `border-top:1px solid ${LINE};` : '';
    return `<tr><td style="padding:14px 18px;vertical-align:top;${top}font-size:16px;color:${MUTED};white-space:nowrap">${escapeHtml(label)}</td>`
      + `<td style="padding:14px 18px;vertical-align:top;${top}font-size:17px;font-weight:700;color:${TEXT};text-align:right">${escapeHtml(value)}</td></tr>`;
  }).join('');
  const mark = origin
    ? `<img src="${escapeHtml(origin)}/brand/icon-192.png" width="36" height="36" alt="" style="display:inline-block;vertical-align:middle;border:0;border-radius:8px;margin-right:10px">`
    : '';
  const button = url
    ? `<p style="margin:28px 0 8px;text-align:center"><a href="${escapeHtml(url)}" style="display:inline-block;background:${BLUE};color:#ffffff;text-decoration:none;font-weight:700;font-size:17px;padding:14px 28px;border-radius:10px">${lead ? 'Open the lead' : 'Reply in HON'} &rarr;</a></p>`
    : '';
  const heading = lead ? `New lead: ${input.contactName}` : `New ${input.sourceLabel === 'Website chat' ? 'website chat' : 'text'} from ${input.contactName}`;
  return `<!doctype html><html><body style="margin:0;padding:0;background:${NAVY};color:${TEXT}">`
    + `<div style="max-width:560px;margin:0 auto;padding:28px 16px;font-family:Arial,Helvetica,sans-serif;background:${NAVY}">`
    + `<p style="margin:0 0 22px;text-align:center;font-size:15px;font-weight:700;letter-spacing:2px;color:${TEXT}">${mark}<span style="vertical-align:middle">HON OS</span></p>`
    + `<div style="height:3px;width:64px;margin:0 auto 22px;background:${LIME};border-radius:2px"></div>`
    + `<p style="margin:0;text-align:center;font-size:15px;color:${MUTED}">${lead ? 'Reply fast: new leads cool off in minutes' : 'Someone is waiting for a reply'}</p>`
    + `<h1 style="margin:6px 0 0;text-align:center;font-size:24px;line-height:1.3;color:${TEXT}">${escapeHtml(heading)}</h1>`
    + `<p style="margin:8px 0 22px;text-align:center;font-size:16px;color:${MUTED}">${escapeHtml(input.schoolName)}</p>`
    + `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:separate;background:${CARD};border:1px solid ${LINE};border-radius:12px">${body}</table>`
    + button
    + `<p style="margin:26px 0 0;text-align:center;font-size:13px;line-height:1.5;color:${MUTED}">You get this email because your new ${lead ? 'lead' : 'message'} alerts are on in HON. You can turn them off there.</p>`
    + `</div></body></html>`;
}
