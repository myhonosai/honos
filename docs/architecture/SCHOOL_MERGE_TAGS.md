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

## MT3: personal checkout links (migration 0738)

Owner decision (David, 2026-12-03 06:10Z, card "Fill in, partly hidden"): the page greets the person as "Paying as Ana R.
(a***@gmail.com)" with "Not you?"; the full email never reaches the browser; the order lands on their contact card.

- **Marker.** "Insert checkout link" > "Personal link for each person" writes the full link with a marker:
  `<site>/checkout/<publicId>?c={{contact}}` (the database cannot know the site address, so the browser writes it). Offered
  in one-person texts and emails, templates and blasts; accepted in automations. At most 3 per message; a stray
  `{{contact}}` anywhere else is refused like any unknown tag. The plain `/checkout/<publicId>` link keeps working.
- **Tokens.** `hon.school_checkout_contact_links`: 24 random bytes, base64url (32 characters), stored only as SHA-256,
  bound to one live checkout page and one contact of the same school, valid 60 days, written once. A new token per message.
  Forced RLS, no runtime table grant.
- **Who mints.** Blasts and automations: the 0732 fill trigger (`school_checkout_contact_fill`) replaces each marker per
  recipient. One-person sends: the composer calls `POST .../contacts/:personId/checkout-link` `{publicId}` (human command
  `people.contact.checkout_link`, permission `communication.message.create`, 300 per hour per staff member) before creating the
  draft, so the draft holds the exact link. It takes no idempotency key, because a token can never be read back; a retry
  resends the same already-filled text instead. A contact without a usable email, or a page that is no longer live, gets
  the plain link. Any other failure sends nothing ("The personal checkout link could not be made").
- **Public page.** `/checkout/<publicId>?c=<token>` asks `POST /public/checkout-pages/:publicId/contact` `{token}` (the
  public transport refuses query strings) and gets `{ greeting: "Ana R.", emailHint: "a***@gmail.com" }` or `null` for
  anything else, so a token cannot be probed. The page shows "Paying as ... / Not you?" instead of the buyer fields;
  "Not you?" drops the token from the address and shows the normal form.
- **Order.** The personal order is `{ contact: <token>, key, order }` with no buyer;
  `open_public_checkout_order_contact` takes the buyer name and email from the contact and calls the unchanged 0627
  order function, then records the order in the write-once `hon.public_checkout_order_contacts`. If the token stopped
  working meanwhile the answer is `CONTACT_LINK` and the page falls back to the normal form. Staff see "Open contact" on
  the order in Checkout orders. Limits, prices, places and payment rules are unchanged (0627).
- **Limits to know.** A personal link works for whoever holds it: if the person forwards the text or email, the other
  reader sees the same masked greeting and can sign up on that contact for up to 60 days (the order still needs payment,
  and "Not you?" switches to the normal form). The database checks the page id and token, not the site address in front of
  them; the address comes from the staff member's own browser, like the plain checkout link.
- **Email links.** The filled link is ordinary text in the message. The email designer work is told the link shape
  `/checkout/<publicId>?c=<token>` so its HTML part treats it like the plain checkout link.

## Not changed

Consent, STOP, quiet hours, senders and the 0243 worker are unchanged. No provider call, no new spending.

Evidence (MT2): `packages/database/scripts/test-school-contact-merge-tags-integrity.mjs` (53 checks),
`apps/api/test/school-merge-values.test.cjs`, `apps/web/test/compose-message.test.tsx`, `apps/web/test/comms-kit.test.ts`.

Evidence (MT3): `packages/database/scripts/test-school-checkout-contact-links-integrity.mjs` (86 checks),
`apps/api/test/school-merge-values.test.cjs`, `apps/api/test/checkout-links.test.cjs`, `apps/web/test/insert-links.test.tsx`,
`apps/web/test/compose-message.test.tsx`, `apps/web/test/checkout-links-ui.test.tsx`, `apps/web/test/school-blast-checkout-ui.test.tsx`,
`apps/web/test/checkout-orders-http.test.ts`.
