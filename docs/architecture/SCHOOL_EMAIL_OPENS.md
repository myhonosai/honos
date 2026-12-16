# School email opens (migration 0792)

Owner decision (David, 2026-12-15, Manus CRM gap list item 9): "Open tracking for blasts and one-person emails, shown as
Opened on the recipient list. Apple Mail makes some opens look real when they aren't, so it stays a rough guide." This
replaces the 2026-11-28 rule that only HQ blasts were tracked (0712). Clicks of school email stay untracked.

## What is sent
- A school's own email to a contact (one-person or blast; SendGrid custom arg `hon_purpose` absent or `SCHOOL`) asks SendGrid
  for open tracking. Opens can only be seen in an HTML part, so an email that was text only gets the same words as escaped
  HTML (links stay plain links; no headings, buttons or styling are made from the text). Account (family invitations) and
  staff (briefings) email stay untracked. Click tracking stays off.

## What is kept
- `hon.communication_email_opens`: the FIRST open of one delivery (delivery, message, school, time, provider event id for
  replay). No address, device, IP, location or link. Insert-only, forced RLS.
- Only the communication worker writes it (`hon.record_school_email_open`, from the signed SendGrid event webhook). The
  delivery must be this provider's EMAIL delivery with the same provider message id and already ACCEPTED or DELIVERED;
  anything else is IGNORED, so SendGrid never retries for it.

## Reads
- `GET .../marketing/blasts/:blastId/opens` (marketing.blast.read): `{ blastId, channel, opened, items: [{ personId, openedAt }] }`,
  at most 2,000 people, earliest first. Shown on View recipients as "Opened by N of M" and "Opened <time>" per person.
- `GET .../communications/messages/opens?messageIds=a,b` (communication.message.read, 1-50 ids): `[{ messageId, openedAt }]` for
  the opened ones. Email > History shows "Opened <time>" under the status.
- Both are new responses, so nothing older breaks during a deploy.

## Known gap
- An open that arrives before the delivery worker has stored the provider message id is answered IGNORED, and SendGrid
  does not resend it, so that open is lost. This is rare and acceptable for a rough guide (review P3 on #870).
- The website privacy policy needs a line about open tracking before switch-on (owner wording pending).
