# School contact duplicates (0794)

Owner request (Manus gap list item 4, approved 2026-12-15): a duplicate finder on Contacts, and a merge that carries the
person's history to the kept contact.

## What it does

- **Contacts › Possible duplicates** (`/staff/people/duplicates`, linked from the contacts list) shows groups of current
  (not archived, not merged) contacts at the session school that share an email (case-insensitive), a mobile number
  (E.164) or a full name. Up to 100 groups, 2-10 people shown each. A name group is dropped when it is exactly the same
  people as an email or phone group.
- Sample-data people (0459 `school_demo_data_rows`) are never offered, so a real lead is never matched to a demo twin.
- Each group suggests who to keep: the person with a student record, then the most memberships, then open leads, then the
  oldest. Staff can pick anyone else.
- **Merge into {keep}** opens the existing 0523 merge preview (the same step as on the contact card) and sends the exact
  versions and plan hash it showed.
- **Not the same person** stores the pair in `hon.school_contact_duplicate_dismissals` (append-only, forced RLS). A group
  whose every pair was dismissed is not shown again.

## Fuller merge (0523 replaced)

`hon.school_contact_merge_plan` and `hon.merge_school_contacts` now also move, from the merged person to the kept one:
messages, notes and tasks; tags the kept person does not have yet (recorded as ADDED tag events, within the 20-tag limit);
and contact custom field values (0793) the kept person has not filled. Consents the kept person already has stay on the
archived record. The preview lists each of these.

Immutable evidence is never rewritten: attendance, payments, receipts, invoices, memberships and registration history stay
on the person they belong to. That is why the merge still refuses to merge away a person with a student record,
memberships or registration history, and why the finder suggests keeping the student. "Keep {merge} instead" swaps.

The plan refuses `DEMO_CONTACT` when either person is sample data. Sample rows are removed with the sample set, and 0459
only refuses INSERTs that point at them, so moving real messages, leads, notes or tasks onto one would send or lose them.

Messages move whatever their state, including ones still queued or scheduled. A queued message to the merged person is
then sent to the kept person and checked against the kept person's consent at send time. If it came from a blast, the
blast's recipient row still names the merged person (that row is the history of who the blast was built for).

## Authority

Both routes need `people.merge`, resolved from the verified session (`resolveAuthorizedScope`), and the database re-proves
it (`require_school_contact_admin`, entitlement in effect). GET takes no key and no command header; POST `dismiss` needs
`X-HON-Human-Command: people.contact.duplicates.dismiss` and an `Idempotency-Key`. Audit + outbox only when a pair is newly
stored.

## Deploy note

The merge preview gained five `moves` keys (closed contracts): apply 0794, then hon-api and hon-web together. Receipts
recorded before 0794 still replay (the old five-key shape is read as zeros).

## Proofs

- `packages/database/scripts/test-school-contact-duplicates-integrity.mjs` (finder, suggestion, dismissals, authority, RLS)
- `packages/database/scripts/test-school-contact-merge-integrity.mjs` (0523, updated for the moves)
- `apps/api/test/school-contact-admin.test.cjs`, `apps/web/test/contact-duplicates-ui.test.tsx`, `apps/web/test/people-contact-actions-ui.test.tsx`
