import { pictureOrigin } from './email-pictures.js';
import type { StaffAlertKind } from './communication-worker-database.js';

/**
 * 0780/0795 staff alert email card: the HTML part of "New lead: <name>", "New text from <name>", "New website chat from
 * <name>", "New booking: <name>", "Payment failed: <name>", "Membership ending soon: <name>" or "Promoted: <name>", sent to a
 * staff member whose alert switch is on. The text part is the body the database built and says the same. Every value is
 * escaped. The button opens the fixed HON path the database chose (the contact card, the Texts inbox, the schedule or the
 * autopay page) when HON_PUBLIC_ORIGIN is a valid origin; otherwise the card has no button.
 */
export interface StaffAlertEmailInput {
  kind: StaffAlertKind;
  schoolName: string;
  contactName: string;
  sourceLabel: string;
  preview: string | null;
  openPath: string;
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PATHS = new RegExp(`^/staff/(?:people\\?person=${UUID}|texts\\?conversation=${UUID}|schedule|billing/autopay)$`, 'i');

export function staffAlertOrigin(origin: string | undefined): string | null {
  return pictureOrigin(origin?.trim()) ?? null;
}

/** Only the fixed paths (with at most one id) are ever linked; anything else gets no button. */
export function staffAlertUrl(origin: string | null, path: string): string | null {
  if (!origin || !PATHS.test(path)) return null;
  return `${origin}${path.toLowerCase()}`;
}

const NAVY = '#071426', CARD = '#0f2033', LINE = '#2f4a63', TEXT = '#e7eef9', MUTED = '#b7c7d9', BLUE = '#1f6bff', LIME = '#9be22b';

interface CardText { rows: [string, string][]; heading: string; kicker: string; button: string; word: string }

/** What each kind of card says. The values come from the database claim; nothing here is authority. */
function cardText(input: StaffAlertEmailInput): CardText {
  const name = input.contactName;
  switch (input.kind) {
    case 'NEW_LEAD':
      return { rows: [['Name', name], ['From', input.sourceLabel]], heading: `New lead: ${name}`, kicker: 'Reply fast: new leads cool off in minutes', button: 'Open the lead', word: 'new lead' };
    case 'NEW_MESSAGE': {
      const rows: [string, string][] = [['From', name], ['Channel', input.sourceLabel]];
      if (input.preview) rows.push(['Message', input.preview]);
      return { rows, heading: `New ${input.sourceLabel === 'Website chat' ? 'website chat' : 'text'} from ${name}`, kicker: 'Someone is waiting for a reply', button: 'Reply in HON', word: 'new message' };
    }
    case 'NEW_BOOKING': {
      const rows: [string, string][] = [['Name', name], ['Booked', input.sourceLabel]];
      if (input.preview) rows.push(['When', input.preview]);
      return { rows, heading: `New booking: ${name}`, kicker: 'A family just booked', button: 'Open the schedule', word: 'new booking' };
    }
    case 'PAYMENT_FAILED':
      return { rows: [['Payer', name], ['Amount', input.preview ?? ''], ['Why', input.sourceLabel]], heading: `Payment failed: ${name}`, kicker: 'A payment needs attention', button: 'See failed payments', word: 'failed payment' };
    case 'MEMBERSHIP_EXPIRING':
      return { rows: [['Member', name], ['Plan', input.sourceLabel], ['End', (input.preview ?? '').replace(/^Ends /, '')]], heading: `Membership ending soon: ${name}`, kicker: 'Not renewed yet', button: 'Open the member', word: 'expiring membership' };
    default: {
      const rows: [string, string][] = [['Student', name], ['New belt', input.sourceLabel]];
      if (input.preview) rows.push(['Before', input.preview.replace(/^Was /, '')]);
      return { rows, heading: `Promoted: ${name}`, kicker: 'Time to celebrate', button: 'Open the student', word: 'promotion' };
    }
  }
}

export function staffAlertHtml(input: StaffAlertEmailInput, origin: string | null): string {
  const url = staffAlertUrl(origin, input.openPath);
  const text = cardText(input);
  const body = text.rows.filter(([, value]) => value).map(([label, value], index) => {
    const top = index ? `border-top:1px solid ${LINE};` : '';
    return `<tr><td style="padding:14px 18px;vertical-align:top;${top}font-size:16px;color:${MUTED};white-space:nowrap">${escapeHtml(label)}</td>`
      + `<td style="padding:14px 18px;vertical-align:top;${top}font-size:17px;font-weight:700;color:${TEXT};text-align:right">${escapeHtml(value)}</td></tr>`;
  }).join('');
  const mark = origin
    ? `<img src="${escapeHtml(origin)}/brand/icon-192.png" width="36" height="36" alt="" style="display:inline-block;vertical-align:middle;border:0;border-radius:8px;margin-right:10px">`
    : '';
  const button = url
    ? `<p style="margin:28px 0 8px;text-align:center"><a href="${escapeHtml(url)}" style="display:inline-block;background:${BLUE};color:#ffffff;text-decoration:none;font-weight:700;font-size:17px;padding:14px 28px;border-radius:10px">${escapeHtml(text.button)} &rarr;</a></p>`
    : '';
  return `<!doctype html><html><body style="margin:0;padding:0;background:${NAVY};color:${TEXT}">`
    + `<div style="max-width:560px;margin:0 auto;padding:28px 16px;font-family:Arial,Helvetica,sans-serif;background:${NAVY}">`
    + `<p style="margin:0 0 22px;text-align:center;font-size:15px;font-weight:700;letter-spacing:2px;color:${TEXT}">${mark}<span style="vertical-align:middle">HON OS</span></p>`
    + `<div style="height:3px;width:64px;margin:0 auto 22px;background:${LIME};border-radius:2px"></div>`
    + `<p style="margin:0;text-align:center;font-size:15px;color:${MUTED}">${escapeHtml(text.kicker)}</p>`
    + `<h1 style="margin:6px 0 0;text-align:center;font-size:24px;line-height:1.3;color:${TEXT}">${escapeHtml(text.heading)}</h1>`
    + `<p style="margin:8px 0 22px;text-align:center;font-size:16px;color:${MUTED}">${escapeHtml(input.schoolName)}</p>`
    + `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:separate;background:${CARD};border:1px solid ${LINE};border-radius:12px">${body}</table>`
    + button
    + `<p style="margin:26px 0 0;text-align:center;font-size:13px;line-height:1.5;color:${MUTED}">You get this email because your ${escapeHtml(text.word)} alerts are on in HON. You can turn them off there.</p>`
    + `</div></body></html>`;
}
