# School email and text blasts (BL1, migration 0621)

Owner request (David, 2026-11-18): staff send an email or text blast with a checkout page link, merge tags and pictures or
video. Audit and the full three-piece plan: `/mnt/project-files/blasts/BLAST_COMPOSER_AUDIT_AND_SPEC.md` (project files).
This document is the spec for piece 1. Piece 2 (checkout link) waits for the public checkout page, and piece 3 (media library,
email pictures, video page) waits for media storage.

Owner decisions: 2026-11-15 (automation design 5.7) blasts are the campaign path. Audiences are chosen by group and tag and
deduplicated per household, and a results card reads the 0243 receipts. 2026-11-18: pictures go in email only, video is sent as a link,
texts stay plain SMS (no MMS).

## What piece 1 does

Marketing > Blasts (`/staff/marketing/blasts`):

1. **Write.** A name, the channel (email or text), an email subject, and the body. Body limits: email up to 3,500 characters and text up to 1,000 characters.
   Merge tags (closed list): `{{first_name}}`, `{{last_name}}`, `{{school_name}}`, `{{staff_name}}`, and since 0732
   `{{child_name}}`, `{{belt}}`, `{{next_class}}`, `{{plan_name}}` (filled per recipient; docs/architecture/SCHOOL_MERGE_TAGS.md). Anything else in
   `{{ }}` is refused when saving. An empty first name renders as "there" and an empty last name as nothing. `staff_name` is the display name of
   the person who sends the blast.
2. **Choose who gets it.** One to five groups, `ACTIVE_STUDENTS`, `PROSPECTS` (open leads), `TRIAL` (open leads with a
   scheduled or completed trial), `FORMER_STUDENTS` (a past membership, none active) and `ALL_CONTACTS`, optionally narrowed
   to people carrying any of up to 10 contact tags.
3. **See the count before sending.** The database resolves the audience the way it will send:
   - A child (a STUDENT or DEPENDENT family member with a guardian, unless a student birth date shows 18 or over) is always
     reached through the guardians in their families who have an address, and also at their own address when they have one
     and are opted in (David's decision, 2026-11-18). Anyone else without an address is replaced by their guardians if they have any.
   - Archived or merged contacts (an open `school_contact_archives` row, 0523) never get a blast, as recipient or guardian.
   - The list is deduplicated by address (one message per phone number or email, so one per household).
   - People without OPTED_IN consent for the channel are skipped (NO_CONSENT). People with no address and no guardian address are skipped (NO_ADDRESS).
     Duplicates are skipped (DUPLICATE_ADDRESS). Demo-data people are never included.
   - The answer gives the counts and a preview of the first recipient's rendered message.
4. **Send now or schedule.** Up to 60 days ahead. Sending writes one QUEUED `communication_messages` row per reachable
   recipient with `origin_kind = 'CAMPAIGN'`, `origin_id = blast id`, the rendered subject and body, and `scheduled_at`. The
   existing 0243 worker delivers them with its own consent, STOP, quiet-hours and sender checks. Nothing in this piece talks
   to a provider, and the deployment send switches stay off.
5. **Cancel a scheduled blast** before its time. Its messages without a delivery become CANCELLED.
6. **Results.** Per blast: recipients by outcome, and queued messages by delivery status (waiting, pending, sending,
   accepted, delivered, bounced, failed, suppressed, unknown). "Read" is never shown.

## Rules

- Permissions (staff-assignable, OWNER by default): `marketing.blast.read` (list, detail, audience count) and
  `marketing.blast.send` (sensitive: save, send, cancel). Direct human only (HUMAN_USER, HUMAN_UI, no action request or
  delegation). Active school and organization, live ESSENTIAL/CORE/COMPLETE access. The actor is proved again after the locks.
- Blasts are versioned. A DRAFT is edited by exact version. QUEUED and CANCELLED blasts are final (no edits).
- Caps: at most 2,000 reachable recipients per blast (more is refused with BLAST_AUDIENCE_TOO_LARGE, so narrow the audience),
  and at most 10 blasts handed over per school in any 24 hours (BLAST_DAILY_LIMIT), counted under a per-school lock.
- Every command has exact-request idempotency, an audit row and an inert outbox event with ids only (no addresses or
  text). Recipient rows are append-only. The runtime gets no table privilege, only EXECUTE on the entry points.
- AI help writing a blast is not part of this piece. When it is added, an AI-written blast needs a second person's approval
  (David 2026-11-15).

## Pictures in email blasts (BL3b, migration 0653)

Owner decisions (David): 2026-11-18 "Email pictures, video as a link"; 2026-11-22 "Allow media storage". Pictures come from
the school's media library (BL3a, `docs/architecture/SCHOOL_MEDIA_LIBRARY.md`).

- **In the composer.** An email has a Pictures row: Insert picture opens the school's READY pictures (read with
  `marketing.media.read`) and puts the chosen one on its own line where the cursor is. The pictures already in the email are
  listed with Remove. The audience sample and a sent blast show each picture in place. Texts have no pictures.
- **In the body.** A picture is a whole line `{{picture:<assetId>}}` (lower-case id), at most 10 per email. For the 0621
  plain-text rules each picture line counts as one character, and the body is still at most 3,500 characters. The table
  check `school_blasts_body_ok` (`hon.school_blast_body_ok`) replaces the 0621 body check; `@hon/contracts`
  `schoolBlastBodyOk` mirrors it.
- **Save and send** both check that every picture is a READY picture of the same school, else `409
  BLAST_PICTURE_NOT_READY` and nothing changes. Each queued message keeps the picture lines; merge tags are filled as before.
- **The worker.** The claim also reads `hon.communication_email_pictures(delivery, lease)`, runnable only by
  `hon_communication_worker`. It answers only for the lease holder of a SENDING email delivery of a CAMPAIGN message of an
  EMAIL blast, and only READY pictures of that school whose id is in the blast body: id, link token, title and size, never a
  storage key. It answers nothing (text only) for a blast without pictures and for any other email.
- **The email.** With pictures, SendGrid gets a text part, where each picture line becomes `<HON_PUBLIC_ORIGIN>/m/<token>`,
  and an HTML part from a fixed template: escaped paragraphs, and each picture as an image of that link, at most 600 pixels
  wide, with its title as alt text. A picture line that matches no listed picture (deleted since sending, or produced by a
  merge tag) is dropped. Open and click tracking stay off. If `HON_PUBLIC_ORIGIN` is not set, the email is retried later and
  never sent half-built. HQ mail never gets pictures.
- **Staff history** shows a sent blast message with its picture lines as text.

Evidence: `packages/database/scripts/test-school-blast-pictures-integrity.mjs` (`db:test-school-blast-pictures`),
`apps/api/test/school-blast-pictures.test.cjs`, `apps/web/test/school-blast-pictures-ui.test.tsx`.

## Videos in blasts (BL3c, migration 0654)

- **Email.** Insert video lists the school's READY videos whose 720p copy is done and puts `{{video:<assetId>}}` on its own
  line. Pictures and videos together are at most 10 per email (`schoolBlastMediaCount`). Save and send check every video
  line is a READY video of the same school with its copy DONE, else `409 BLAST_VIDEO_NOT_READY`. The worker lookup now
  answers each item's `kind` too; in the email a video is its poster linking to `<HON_PUBLIC_ORIGIN>/v/<token>` with a
  title link under it, and in the text part `<title>: <origin>/v/<token>`. A line whose kind does not match its item is
  dropped, as is a video deleted since sending.
- **Text.** Insert video link puts the plain `/v/<token>` page link where the cursor is. It is ordinary text: the link stops
  working if the video is deleted.

## Checkout links in blasts (BL2a, no migration)

- The composer's "Insert checkout link" (email and text) lists the school's Live checkout pages that have a share link
  (the 0620 links, read with the checkout pages through the existing staff routes, so it needs `school_checkout.manage`;
  without it the picker says so). It puts the page's plain share link, `<site>/checkout/<publicId>`, where the cursor is.
- Whether the page opens is decided on every public read (0620): a page taken off Live after the blast went out shows as
  not available. Nothing is checked at save or send.
- In an email with pictures or videos, HON's own `/checkout/<48 hex>` and `/v/<token>` links written in the message become
  links in the HTML part; anything else stays text. Text-only emails and texts keep the plain link.

## Audience filters and picked contacts (BL4, migration 0695)

- The audience may also carry `filters` and `people`. Both are optional, and a blast saved before 0695 reads the same.
- `filters` are the Contacts list filters (0521/0623), worked out by the same `hon.school_contact_facts` in the school's
  time zone: belt (`rankId`) or `noBelt`, `programId`, `planId`, `membership` (HAS, NONE, ACTIVE, PAUSED, CANCELLING), and
  either `endsWithinDays` (7, 30, 60 or 90) or an `endsFrom`/`endsTo` day range, plus `ageMin`/`ageMax` (whole years
  0 to 120). A contact must match the groups, the tags and every filter set. The shape is closed: an empty object, an
  unknown key, `noBelt` with `rankId`, a day window with a range, a reversed range or a non-integer age is refused, in the
  contract and again in `hon.school_blast_audience_ok`.
- `people` are 1 to 200 distinct hand-picked contact ids. They are reached as well as whoever the groups match (a union),
  so `groups` may be empty only when someone is picked. Ids that are not a current contact of this school (archived,
  demo, another school or organization, unknown) are dropped silently, so a save cannot be used to probe ids.
- Picked people go through every 0621 rule: consent per channel, guardians in place of children, one message per
  address, the 2,000 recipient limit. Preview and send use the same `hon.school_blast_resolve`.
- The composer reads the belt, program and plan choices from the Contacts list (`options=true`) and searches contacts by
  name, email or phone through the same list, so both need `people.read`; without it the composer says so and the saved
  filters still work. The chips of a reopened draft show names only for contacts seen in this session (the blast stores
  ids only); others show as "Contact picked earlier".

## Leave out by tag (migration 0762)

Owner ask (David, 2026-12-06): tags on the text and email blast options. Picking people by tag (any of up to 10) has been
live since 0621; 0762 adds the opposite.

- The audience may carry `excludeTags`: 1 to 10 distinct tags, same spelling rule as `tags`, case ignored, and none of
  them also in `tags`. Optional; a blast saved before 0762 reads the same. Checked in the contract and again in
  `hon.school_blast_audience_ok`.
- Anyone carrying a left-out tag at this school is never reached: not through the groups, include tags or filters, not
  when hand-picked, and not as a guardian reached through a child (a left-out child is not reached through guardians
  either). Leaving out only removes people. Consent, guardians, address dedupe and the 2,000 cap are unchanged (0727 body).
- The composer shows the school's tags twice, as "By tag" chips and "Leave out tag" chips; pressing a tag in one row takes
  it out of the other. A typed "Leave out people with these tags" box sits under the include box.
- Proof: `packages/database/scripts/test-school-blast-exclude-tags-integrity.mjs`. UI: `apps/web/test/school-blast-exclude-tags-ui.test.tsx`.

## Pipeline stage and belt test (migration 0790)

Owner approval (David, 2026-12-15, Manus CRM gap list item 10): send to leads in one stage (for example No-show) and to the
students of a belt test. Belt rank has been a filter since 0695.

- `filters.stageId`: contacts whose lead of this school sits in that pipeline stage, open, won or lost (a won lead stays in
  its Won stage). A stage of another school matches nobody.
- `filters.beltTestId` with `filters.beltTestGroup` (always together): `TESTING` = on the test and not withdrawn,
  `ELIGIBLE` = every ACTIVE enrollment of an ACTIVE student in the test's belt system (the 0757 roster rule), `UNPAID` =
  testing with no paid mark. A test of another school matches nobody.
- Both are ANDed with the groups and the other filters, like every 0695 filter; consent, guardians, dedupe, left-out tags
  and the 2,000 cap are the 0762 body unchanged. Both helpers stay migration-owner only; no runtime entry point is added.
- The composer offers the choices from reads the school app already has: the lead pipeline board (every pipeline, labelled
  "Pipeline: Stage" when there are several) and the belt test page (tests not completed or cancelled, soonest first). A
  role without one of those reads simply gets no choices for it; a saved choice still shows as "Saved choice".
- Proof: `packages/database/scripts/test-school-blast-stage-belt-test-integrity.mjs`. UI: `apps/web/test/school-blast-stage-belt-test-ui.test.tsx`.

## Recipients and sent emails (migration 0716)

Owner ask (David, 2026-11-28): "Emails also needs to be saved on history so we can go back and see what was sent."

- Every blast message is already kept: 0621 queues one 0243 message per reachable person with its own rendered subject
  and body. Nothing new is stored.
- `hon.read_school_blast_recipients(subject, blast)` (GET `.../marketing/blasts/:blastId/recipients`) lists the 0621
  recipient rows of one blast, at most 2,000: the person's current name, the outcome, and for a queued person the message
  id, the delivery state (WAITING until the worker makes a delivery, then the 0243 status, or CANCELLED) and the provider
  failure code. A draft has none. No address, body or consent detail. It needs `marketing.blast.read`, re-checked before
  it answers; another school's blast is not found.
- The blast Detail shows **View recipients**. On an email blast each queued person has **Open email**, which shows that
  person's email exactly as sent (subject, body with pictures and videos, delivery events) through the contact history
  read `hon.read_contact_message_email` (0424), so it also needs contact history access. Without it, the row says the
  email could not be opened.
- Email > History opens the same full email in its drawer (the list itself still shows a 160-character preview).

## Later pieces

- **BL2b:** per-recipient attribution tokens on checkout links (which blast brought which order), and a save/send check
  that the linked page is still Live. Needs a migration.
- Contact-list segments (Students, Trial, Prospects) as audience choices, and AI-written blasts with approval.
