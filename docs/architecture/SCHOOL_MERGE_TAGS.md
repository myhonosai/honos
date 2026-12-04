# School merge tags and contact links (MT1-MT3)

Owner ask (David, 2026-12-03, after the GoHighLevel audit): "tag and merge tag is needed as well as adding video
placeholder, checkout page link added to email and sms that is connected to the contact."

Before this work: merge tags were `{{first_name}}`, `{{last_name}}`, `{{school_name}}`, `{{staff_name}}` (one-person sends,
templates, blasts) and only `{{first_name}}`, `{{school_name}}` in automations. Video and checkout links were in blasts only.

## MT1: video and checkout links everywhere (frontend only, PR #728)

`comms-kit/insert-links.tsx` gives one-person texts and emails and the Templates editor the blast pickers: **Insert video
link** (READY videos whose 720p copy is DONE) and **Insert checkout link** (Live checkout pages with a share link). Each puts
the same plain link blasts use (`<site>/v/<token>`, `<site>/checkout/<publicId>`) where the cursor is.

## MT2: contact merge tags (migration 0732)

Four new tags, filled per recipient from the school's own records at the moment the message is written:

| Tag | Value | Empty when |
| --- | --- | --- |
| `{{child_name}}` | A guardian: the first names of their STUDENT/DEPENDENT family members at the school (not archived, not demo), oldest family link first, at most 3, joined "Mia", "Mia and Leo", "Mia, Leo and Sam". Anyone else: their own first name. | No first name at all |
| `{{belt}}` | The current rank of the person's ACTIVE curriculum enrollment; for a guardian with no rank of their own, the rank of their first child that has one. | No rank |
| `{{next_class}}` | The next class the person (or for a guardian, any child) is BOOKED in that has not started and is not cancelled; otherwise the next SCHEDULED class of the program of their current membership. Written in the school's time zone, "Little Dragons, Tue Dec 9 at 5:30 PM". Looks 60 days ahead. | Nothing in 60 days |
| `{{plan_name}}` | The plan name of the current membership (`hon.school_contact_facts`); a guardian with none gets their first child's. | No current plan |

Each value is trimmed, single-line and at most 80 characters. An empty value fills as nothing; the composer warns, before
sending to one person, when a tag in the message will be empty for that person.

Where they work:

- **One person** (Texts/Email > Send): the browser fills them from `GET .../people/:personId/merge-values` (`people.read`,
  same school, not archived), so the preview is exactly the stored text, as before. Nothing is written by the read.
- **Templates** (0586 check) and **blasts** (0621/0653/0654 body check): accepted. Blasts render the four tags per recipient.
- **Automations** (0416 validation, 0423 engine): accepted and filled in SEND_SMS/SEND_EMAIL text, task titles and staff notes.
- **How blasts and automations fill them.** The existing renderers fill the old tags and leave the new ones. A BEFORE
  INSERT trigger on `hon.communication_messages` fills the four new tags for rows of origin CAMPAIGN and AUTOMATION from
  `recipient_person_id`, then caps the text at the table's 4,000 characters (subject 150). A message made only of empty
  tags keeps the tags' words rather than going out blank. A second trigger fills automation tasks and staff notes
  (`hon.work_items` written by the 0423 engine principal, for the run's contact). Staff-written messages and other work
  items are never rewritten. No existing sending function is replaced.
  The blast audience sample shows the new tags as written (they fill per person).
- `@hon/contracts`: `SCHOOL_BLAST_MERGE_FIELDS`, the template tag check and `validateAutomationDefinition` take the same list,
  so the email designer and every composer pick them up.

## MT3: personal checkout links (migration 0736)

Owner decision (David, 2026-12-03 06:10Z, card "Fill in, partly hidden"): the page greets the person as "Paying as Ana R.
(a***@gmail.com)" with "Not you?"; the full email never reaches the browser; the order lands on their contact card.

- **Tag.** `{{checkout:<48-hex publicId>}}`, inserted by "Insert checkout link" > "Personal link for each person". Accepted in
  blasts, templates and automations (one line, at most 3 per message). It renders per recipient as
  `<site>/checkout/<publicId>?c=<token>`. The plain `/checkout/<publicId>` link keeps working for everyone.
- **Tokens.** `hon.school_checkout_contact_links`: 24 random bytes, base64url, stored only as SHA-256, bound to one checkout
  page and one contact of the same school, valid 60 days. A new token per message (no token is ever shown twice). Forced
  RLS, no runtime table grant. Blasts and automations mint in the 0732 fill trigger; one-person sends mint through
  `POST .../contacts/:personId/checkout-link` (communication.message.send + people.read, human only, idempotent per key),
  so the browser shows and stores the exact link.
- **Public page.** `GET /public/checkout-pages/:publicId?c=<token>` adds `{ contact: { greeting: "Ana R.", emailHint:
  "a***@gmail.com" } }` only for a live token of that page whose contact is current (not archived, not merged); anything
  else reads exactly as the plain page (no error, so a token cannot be probed). "Not you?" drops the token and shows the
  normal form.
- **Order.** With a live token, the buyer name and email come from the contact on the server (the form does not send
  them); the 0627 order gets `person_id` and the link id. Staff see it in Checkout orders and on the contact card.
  Limits, prices, places and payment rules are unchanged (0627).
- **Email links.** The HTML part treats `/checkout/<publicId>?c=<token>` like the plain checkout link (email designer
  thread, `email-pictures.ts`).

## Not changed

Consent, STOP, quiet hours, senders and the 0243 worker are unchanged. No provider call, no new spending.

Evidence (MT2): `packages/database/scripts/test-school-contact-merge-tags-integrity.mjs` (53 checks),
`apps/api/test/school-merge-values.test.cjs`, `apps/web/test/compose-message.test.tsx`, `apps/web/test/comms-kit.test.ts`.
