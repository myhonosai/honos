import { ownerInviteLink } from '@hon/contracts';

/**
 * HQ owner invitation email. One button opens the HON page that holds the invitation; the owner signs in with this same
 * email there and presses Accept. The link alone gives nobody access: accepting still needs a HON-verified sign-in with
 * the invited address and the matching token.
 */
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const LEAD = 'HON HQ invited you to run your martial arts school in HON OS as its owner.';
const STEPS = ['Press the button below.', 'Sign in or create your account with this email address.', 'Tick the box and press Accept invitation. Your school then opens in HON OS.'] as const;
const BUTTON = 'Accept my owner invitation';
const IGNORE = 'If you were not expecting this, you can ignore this email. Nothing happens unless you accept it.';
const FALLBACK = 'If the button does not work, copy this link into your browser:';

export function ownerInvitationEmail(input: { origin: string; invitationId: string; token: string; expiresAt: string }): { subject: string; text: string; html: string; link: string } {
  const link = ownerInviteLink(input.origin, input.invitationId, input.token);
  // Given in UTC so the email never depends on where the server runs.
  const when = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(input.expiresAt));
  const expires = `This invitation works until ${when} UTC.`;
  const text = [LEAD, '', ...STEPS.map((step, n) => `${n + 1}. ${step}`), '', `${BUTTON}: ${link}`, '', expires, IGNORE].join('\n');
  const html = '<!doctype html><html lang="en"><body style="margin:0;padding:24px;background:#f4f6fb;font-family:Arial,Helvetica,sans-serif;color:#111827">'
    + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;padding:28px">'
    + `<tr><td style="font-size:16px;line-height:24px">${escapeHtml(LEAD)}</td></tr>`
    + `<tr><td style="padding:16px 0 4px;font-size:15px;line-height:24px"><ol style="margin:0;padding-left:20px">${STEPS.map(step => `<li>${escapeHtml(step)}</li>`).join('')}</ol></td></tr>`
    + `<tr><td align="center" style="padding:20px 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#1d4ed8;color:#ffffff;text-decoration:none;font-weight:bold;font-size:16px;padding:14px 26px;border-radius:8px">${escapeHtml(BUTTON)}</a></td></tr>`
    + `<tr><td style="font-size:13px;line-height:20px;color:#4b5563">${escapeHtml(expires)}<br>${escapeHtml(IGNORE)}</td></tr>`
    + `<tr><td style="padding-top:16px;font-size:12px;line-height:18px;color:#6b7280;word-break:break-all">${escapeHtml(FALLBACK)}<br>${escapeHtml(link)}</td></tr>`
    + '</table></td></tr></table></body></html>';
  return { subject: 'You are invited to HON OS as a school owner', text, html, link };
}
