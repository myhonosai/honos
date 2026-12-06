import { pictureOrigin } from './email-pictures.js';

/**
 * 0756 briefing email card: the HTML part drawn from the figures the database stored with the issue (the text part is the
 * stored body and says the same). Every value is escaped; labels and values are already one short line with no angle
 * brackets (hon.school_briefing_figures_ok). The button opens the staff dashboard on the HON site when HON_PUBLIC_ORIGIN is a
 * valid origin; otherwise the card has no button.
 */
export interface SchoolBriefingFigure { label: string; value: string }
export interface SchoolBriefingEmailInput { kind: 'WEEKLY' | 'DAILY'; sendDate: string; schoolName: string; figures: readonly SchoolBriefingFigure[] }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** "2027-01-05" minus `back` days as "Jan 4, 2027", by calendar date only (no time zone). */
export function briefingDayText(sendDate: string, back = 0): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(sendDate);
  if (!match) return sendDate;
  const day = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) - back));
  return `${MONTHS[day.getUTCMonth()]} ${day.getUTCDate()}, ${day.getUTCFullYear()}`;
}

export function schoolBriefingDashboardUrl(origin: string | undefined): string | null {
  const checked = pictureOrigin(origin?.trim());
  return checked ? `${checked}/staff/dashboard` : null;
}

// HON's own colors (the app's dark navy look and the logo's blue and lime), with a light fallback text color for clients
// that drop backgrounds.
const NAVY = '#071426', CARD = '#0f2033', LINE = '#2f4a63', TEXT = '#e7eef9', MUTED = '#b7c7d9', BLUE = '#1f6bff', LIME = '#9be22b';

/** The card. `dashboardUrl` also gives the site origin for the HON mark (a PNG, which email clients show; SVG they often do not). */
export function schoolBriefingHtml(input: SchoolBriefingEmailInput, dashboardUrl: string | null): string {
  const heading = input.kind === 'DAILY' ? `Daily summary · ${briefingDayText(input.sendDate, 1)}` : `Weekly briefing · week of ${briefingDayText(input.sendDate)}`;
  const origin = dashboardUrl ? dashboardUrl.slice(0, -'/staff/dashboard'.length) : null;
  const rows = input.figures.map((figure, index) => {
    const top = index ? `border-top:1px solid ${LINE};` : '';
    return `<tr><td style="padding:14px 18px;vertical-align:middle;${top}font-size:16px;color:${MUTED}">${escapeHtml(figure.label)}</td>`
      + `<td style="padding:14px 18px;vertical-align:middle;${top}font-size:18px;font-weight:700;color:${TEXT};text-align:right;white-space:nowrap">${escapeHtml(figure.value)}</td></tr>`;
  }).join('');
  const mark = origin
    ? `<img src="${escapeHtml(origin)}/brand/icon-192.png" width="36" height="36" alt="" style="display:inline-block;vertical-align:middle;border:0;border-radius:8px;margin-right:10px">`
    : '';
  const button = dashboardUrl
    ? `<p style="margin:28px 0 8px;text-align:center"><a href="${escapeHtml(dashboardUrl)}" style="display:inline-block;background:${BLUE};color:#ffffff;text-decoration:none;font-weight:700;font-size:17px;padding:14px 28px;border-radius:10px">View your dashboard &rarr;</a></p>`
    : '';
  const stop = input.kind === 'DAILY' ? 'Email me daily' : 'Email me';
  return `<!doctype html><html><body style="margin:0;padding:0;background:${NAVY};color:${TEXT}">`
    + `<div style="max-width:560px;margin:0 auto;padding:28px 16px;font-family:Arial,Helvetica,sans-serif;background:${NAVY}">`
    + `<p style="margin:0 0 22px;text-align:center;font-size:15px;font-weight:700;letter-spacing:2px;color:${TEXT}">${mark}<span style="vertical-align:middle">HON OS</span></p>`
    + `<div style="height:3px;width:64px;margin:0 auto 22px;background:${LIME};border-radius:2px"></div>`
    + `<h1 style="margin:0;text-align:center;font-size:26px;line-height:1.25;color:${TEXT}">${escapeHtml(heading)}</h1>`
    + `<p style="margin:8px 0 22px;text-align:center;font-size:17px;color:${MUTED}">${escapeHtml(input.schoolName)}</p>`
    + `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:separate;background:${CARD};border:1px solid ${LINE};border-radius:12px">${rows}</table>`
    + button
    + `<p style="margin:24px 0 0;text-align:center;font-size:13px;line-height:1.5;color:${MUTED}">Counts only: this email never includes a student, family or lead name.<br>To stop these emails, open HON and turn off &ldquo;${stop}&rdquo; under Weekly briefing.</p>`
    + '</div></body></html>';
}
