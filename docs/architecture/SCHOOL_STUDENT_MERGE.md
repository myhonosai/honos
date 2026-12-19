# Merging one student into another (0805)

Owner (David, 2026-12-16): "make both" (custom fields part 2 and merging one student into another), then on the decision
card "How far should merging one student into another go?" he chose **Move everything, money too** (21:47Z).

Before 0805 the 0523/0794 merge refused to merge away anyone with a student record, memberships or registration history
(`MERGED_HAS_STUDENT_RECORD`, `MERGED_HAS_MEMBERSHIPS`, `MERGED_HAS_REGISTRATION_HISTORY`), so two student records for the
same child could not be joined.

## What changes

When **both** people have a student record at the school, the same Merge step (contact card and Contacts › Find
duplicates) now joins them. The kept student keeps their own student record; everything of the merged student moves onto
it, in one transaction, with one audit event and one outbox event:

| Moves to the kept student | Tables |
| --- | --- |
| Memberships and their money | `memberships` (participant), `person_membership_starts`; invoices, payments, autopay and pay methods follow because they hang off the membership and billing account ids, which do not change |
| Billing accounts | `billing_accounts` responsible person (an adult student who pays for themselves). If both have a main (CANONICAL) account, the merged one becomes an ADDITIONAL account of the kept student |
| Attendance | `attendance_records`, `attendance_check_ins`, `imported_attendance_history` |
| Classes | `class_bookings` (not ClassPass ones), `planned_absence_requests` (when the request's family is the kept student's own family and the kept person is a STUDENT member of it) |
| Belts and progress | `student_curriculum_enrollments` (rank history, promotions and certificates follow the enrolment id), `achievement_awards`, `instructor_assessments`, `testing_registration_interests` |
| Agreements and links | `membership_agreement_signatures`, `membership_agreement_links`, `school_pay_card_links` |
| Other activity | `pos_sales`, `pos_tuition_payments` (0803 register tuition receipts), `school_review_requests`, `school_calls`, `school_social_conversations` (linked person), `attendance_cards` |
| As before (0794) | leads, messages, conversations, notes, tasks, tags, custom field values, consents the kept person lacks |

**Stays with the merged (archived) record, as evidence of how it began:** registration receipts and conversions, guardian
and child enrolment receipts and payer designations, student/history/billing import rows, transfers between locations,
walk-in visits and waivers, automation runs, blast recipient rows, resend and AI send records, face check-in templates and
consents (the kept student sets face check-in up again if needed), photos, ClassPass passes and their bookings, kiosk
claims, enrolments a registration receipt points at (the receipt's key includes the student record), and the merged
student record itself, which is set ARCHIVED so rosters, attendance and pickers no longer offer it.

**When the kept student already has the same thing**, the merged one stays where it is instead of colliding:
a class session the kept student already has attendance or a booking in (the merged attendance, booking and check-ins for
that session stay together), an enrolment in the same curriculum or program, a signature of the same agreement version, a
testing interest for the same event. An ACTIVE attendance card of the merged student is marked REPLACED (the card guard's
own transition) when the kept student already has an active card, then moves. The preview counts everything that stays as
`stays.studentHistory`.

**Families:** the merged person's links to families the kept person is not in move (as in 0794). A link to a family the kept
person is already in is removed when no registration receipt, enrolled child or payer designation points at it; otherwise
it stays. **Billing:** if both have a main (CANONICAL) account, the merged one becomes ADDITIONAL, then moves.

**Refused** (`SAME_PROGRAM_MEMBERSHIPS`): exactly what the one-membership-per-program check (`guard_person_membership_overlap`)
would refuse once both memberships are one person's: both current (active, paused or cancelling), the same program group,
overlapping terms, and one of them started from a plan. Staff cancel or end one first; nothing is merged.

A merged-away student still needs the kept person to be a student: if only the merged person is a student, the old
"Keep {merge} instead" refusals stay. Merges where neither is a student are unchanged.

## How immutable history moves

Most of these tables are append-only behind guard triggers. Like 0459's demo data removal, 0805 adds one line at the top
of each such guard: an UPDATE is let through only when `hon.student_merge_allows(table, old, new)` is true. That is true
only inside the transaction that wrote the `hon.school_student_merges` row for this school (matched by
`pg_current_xact_id()`), and only when the row's sole changes are its person or student-record columns going from the
merged id to the kept id (plus its own version/updated time). Every other change is still refused by the unchanged guard.
`hon.school_student_merges` (forced RLS, append-only, no runtime privilege) records each merge: both people and student
records, who, when, and the counts.

## Contract

The merge preview's `moves` gains `memberships`, `attendance`, `classes`, `belts`, `agreements`, `activity` and `stays`
gains `studentHistory` (all 0 for merges that are not student-into-student). The blockers gain `SAME_PROGRAM_MEMBERSHIPS`.
Closed validators in `@hon/contracts` change, so 0805, hon-api and hon-web deploy together.

## Proof

`packages/database/scripts/test-school-student-merge-integrity.mjs` (crm-lead-close fixture): two students with current and
ended memberships, an invoice, attendance and bookings (one clashing session), enrolments (one clashing curriculum), an
award, an assessment, active and revoked cards, two families (one shared) and two main billing accounts; the preview
counts; the merge moves each one and keeps the clashes; guards still refuse the same UPDATE outside a merge and any other
change inside one; the same-program refusal; replay and stale-plan refusals; another organization untouched. The other
patched guards (signatures, agreement and card links, testing interests, sales, reviews, calls, social conversations) are
checked by 011's exact count of patched guards.
