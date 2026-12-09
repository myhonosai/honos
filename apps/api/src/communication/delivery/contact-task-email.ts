import { pictureOrigin } from './email-pictures.js';

/**
 * 0769 task email card: the HTML part of "New task: <title>", sent to the staff member a task was assigned to. The text part
 * is the body the database built and says the same. Every value is escaped. The button opens the contact's card on the HON
 * site (Tasks tab) when HON_PUBLIC_ORIGIN is a valid origin; otherwise the card has no button.
 */
export interface ContactTaskEmailInput {
  schoolName: string;
  taskTitle: string;
  contactName: string;
  personId: string;
  dueLocal: string | null;
  priority: string;
  assignedByName: string | null;
  assistantLabel: string | null;
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function contactTaskOrigin(origin: string | undefined): string | null {
  return pictureOrigin(origin?.trim()) ?? null;
}

export function contactTaskUrl(origin: string | null, personId: string): string | null {
  if (!origin || !UUID.test(personId)) return null;
  return `${origin}/staff/people?person=${personId.toLowerCase()}&tab=tasks`;
}

const NAVY = '#071426', CARD = '#0f2033', LINE = '#2f4a63', TEXT = '#e7eef9', MUTED = '#b7c7d9', BLUE = '#1f6bff', LIME = '#9be22b';
const PRIORITY: Record<string, string> = { HIGH: 'High', NORMAL: 'Normal', LOW: 'Low' };

export function contactTaskHtml(input: ContactTaskEmailInput, origin: string | null): string {
  const url = contactTaskUrl(origin, input.personId);
  const by = input.assignedByName
    ? (input.assistantLabel ? `${input.assignedByName} (through ${input.assistantLabel})` : input.assignedByName)
    : (input.assistantLabel ?? null);
  const rows: [string, string][] = [['Contact', input.contactName], ['Due', input.dueLocal ?? 'No due date'], ['Priority', PRIORITY[input.priority] ?? input.priority]];
  if (by) rows.push(['Assigned by', by]);
  const body = rows.map(([label, value], index) => {
    const top = index ? `border-top:1px solid ${LINE};` : '';
    return `<tr><td style="padding:14px 18px;vertical-align:middle;${top}font-size:16px;color:${MUTED}">${escapeHtml(label)}</td>`
      + `<td style="padding:14px 18px;vertical-align:middle;${top}font-size:17px;font-weight:700;color:${TEXT};text-align:right">${escapeHtml(value)}</td></tr>`;
  }).join('');
  const mark = origin
    ? `<img src="${escapeHtml(origin)}/brand/icon-192.png" width="36" height="36" alt="" style="display:inline-block;vertical-align:middle;border:0;border-radius:8px;margin-right:10px">`
    : '';
  const button = url
    ? `<p style="margin:28px 0 8px;text-align:center"><a href="${escapeHtml(url)}" style="display:inline-block;background:${BLUE};color:#ffffff;text-decoration:none;font-weight:700;font-size:17px;padding:14px 28px;border-radius:10px">Open the contact &rarr;</a></p>`
    : '';
  return `<!doctype html><html><body style="margin:0;padding:0;background:${NAVY};color:${TEXT}">`
    + `<div style="max-width:560px;margin:0 auto;padding:28px 16px;font-family:Arial,Helvetica,sans-serif;background:${NAVY}">`
    + `<p style="margin:0 0 22px;text-align:center;font-size:15px;font-weight:700;letter-spacing:2px;color:${TEXT}">${mark}<span style="vertical-align:middle">HON OS</span></p>`
    + `<div style="height:3px;width:64px;margin:0 auto 22px;background:${LIME};border-radius:2px"></div>`
    + `<p style="margin:0;text-align:center;font-size:15px;color:${MUTED}">New task for you</p>`
    + `<h1 style="margin:6px 0 0;text-align:center;font-size:24px;line-height:1.3;color:${TEXT}">${escapeHtml(input.taskTitle)}</h1>`
    + `<p style="margin:8px 0 22px;text-align:center;font-size:16px;color:${MUTED}">${escapeHtml(input.schoolName)}</p>`
    + `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:separate;background:${CARD};border:1px solid ${LINE};border-radius:12px">${body}</table>`
    + button
    + `<p style="margin:24px 0 0;text-align:center;font-size:13px;line-height:1.5;color:${MUTED}">You get this email because a task in HON was assigned to you.</p>`
    + '</div></body></html>';
}
