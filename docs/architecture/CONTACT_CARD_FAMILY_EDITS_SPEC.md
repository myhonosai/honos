# Contact card: appointments and family edits (spec)

Owner ask (David, 2026-12-15, with a screenshot of prospect Paul Becker's card): "family adding and appointments should also be
able to edit or add from here". PR 859 already adds family members and makes a prospect a student. This spec covers the rest.

## Part A: appointments on the card (no migration)

The runtime role already holds SELECT/INSERT/UPDATE on `hon.crm_appointments` (0044); nothing new is granted.

- `GET crm/people/:personId/trials` (crm.trial.schedule or crm.trial.manage, CRM read access as the lead trial list):
  the person's appointments across every lead they are the main person of, newest start first (at most 50), with id and version,
  plus `bookingLeadId` (newest OPEN lead, else newest lead, else null).
- `POST crm/appointments/:id/reschedule` (crm.trial.schedule, human UI marker `crm-trial-appointment`, Idempotency-Key):
  `{ startsAt, endsAt, expectedVersion }`. Only a SCHEDULED TRIAL moves; same window as booking (future start, within 90 days);
  the lead's trial lock is taken first (shared with booking) and a second active trial for the lead is refused.
  Only times and version change. Audit `crm.trial.reschedule`, inert outbox `crm.trial.rescheduled` (no automation listens).
- Book uses the existing `POST crm/leads/:lead/trials`; Came / Didn't come / Cancel use the existing outcome command.
- Card: the Appointments tab gets Book a trial (school time zone, 30/45/60/90 minutes, optional place) and, on each scheduled
  trial, Move / Came / Didn't come / Cancel. A person with no lead is told to add them as a lead first. Nothing is sent.

## Part B: family edits on the card (migration 0787)

The runtime role holds only SELECT/INSERT on `families`, `family_members` and `student_profiles`, and the family API refuses to
add an existing student whose primary family is empty. One SECURITY DEFINER entry point does the edits:

`hon.change_school_family_member(p_subject text, p_input jsonb, p_key uuid, p_request uuid, p_correlation uuid) returns jsonb`

- Actor: the signed-in human at the session school (HUMAN_UI, no AI action or delegation, active principal) holding
  `family.member.manage`; any step that makes, moves or removes a student also needs `student.profile.manage`.
- Operations (exact keys):
  - `ADD {familyId, personId, role, billingContact}`: like the family API, plus an existing student with no primary family
    joins and gets this family as primary. A student whose primary family is another family is refused (`STUDENT_FAMILY_CONFLICT`).
  - `SET_ROLE {familyId, personId, role}`: a STUDENT stays a STUDENT (`STUDENT_ROLE_LOCKED`); to STUDENT makes the student record
    (or fills an empty primary family) under the same conflict rule. A role other than GUARDIAN clears billing contact.
  - `SET_BILLING {familyId, personId, billingContact}`: on only for a GUARDIAN.
  - `REMOVE {familyId, personId}`: removes the link. A student whose primary family this was moves to their oldest other family
    as a STUDENT, else to none. A parent or guardian cannot be removed while the family has parent app access in effect
    (`FAMILY_ACCESS_ACTIVE`: end that access first), so nobody keeps the app after leaving the family.
- Idempotent per (school, principal, key) with a fingerprint; one audit row and one inert outbox event per change.
- Private forced-RLS request table, no runtime table privilege. Nothing is sent, charged or asked of an AI.
- Card: each family member row gets a role select, a billing contact tick for parents, and Remove (with a confirm step).

## Appendix: walk-in kiosk class trials on the card (review P2 on #864)

A trial the walk-in kiosk booked (0537) is tied to a class session (`walkin_visits.trial_appointment_id` / `trial_session_id`),
copied that session's times and name, and holds a seat in it (`walkin_session_taken`) while SCHEDULED. Moving it would leave the
seat and class name behind. The runtime cannot read walk-in visits, so 0787 adds `hon.crm_trial_booked_in_class(uuid)`: a STABLE
SECURITY DEFINER boolean predicate at the session school only, EXECUTE to the runtime only, pinned in 011. The reschedule command
refuses such a trial with 409 `CRM_TRIAL_BOOKED_IN_CLASS` ("cancel and book again"); the card's person read lists them in
`inClassAppointmentIds`, and the card shows them without Move (Came / Didn't come / Cancel stay).

## Review P3s (#864, 2026-12-16)
- The family-access guard (FAMILY_ACCESS_ACTIVE) covers REMOVE and SET_ROLE away from GUARDIAN, so a guardian cannot be demoted
  and then removed while the family has app access. Grants are per family and principal, not per person, so the guard covers
  every guardian of a family with access in effect.
- Two families adding the same person as a student serialize on a per-person advisory lock taken after the family lock; a unique
  clash with a write from another path (23505) answers 409 FAMILY_CHANGE_BUSY (nothing saved, same key can be retried).
