/**
 * 0459 adds one line after the top-level BEGIN of 42 append-only guards (0729 adds it to guard_membership_plan, the 43rd) so school demo data can be removed. Proofs that
 * pin a guard body exactly expect the original body with that one line, byte for byte (0459's own proof and the
 * canonical 011 section check the line itself).
 */
export const DEMO_DATA_GUARD_LINE = "\n  IF TG_OP='DELETE' AND hon.demo_data_removal_allows(TG_TABLE_NAME,to_jsonb(OLD)) THEN RETURN OLD; END IF; -- 0459 demo data removal\n";
export const DEMO_DATA_PATCHED_GUARDS = Object.freeze([
   'guard_achievement_history',   'guard_attendance_card',   'guard_automation_run',   'guard_automation_workflow_history',   'guard_billing_import',   'guard_campaign_history',   'guard_chad_follow_up',   'guard_class_series',   'guard_classpass_booking',   'guard_crm_adult_membership_draft_source',   'guard_crm_guardian_child_enrollment_history',   'guard_crm_lead_close_history',   'guard_crm_lead_registration_history',   'guard_curriculum_history',   'guard_document_immutability',   'guard_family_message_thread',   'guard_follow_up_history',   'guard_history_import',   'guard_instructor_qualification_history',   'guard_invoice_payment_record',   'guard_lead_import_evidence',   'guard_membership_activation_evidence',   'guard_membership_pause',   'guard_membership_plan',   'guard_membership_plan_selection',   'guard_membership_plan_version',   'guard_public_form_record',   'guard_renewal_history',   'guard_school_account_evidence',   'guard_school_conversation',   'guard_school_family_access_invitation',   'guard_school_pay_autopay_plan',   'guard_school_pay_charge_attempt',   'guard_school_pay_method',   'guard_school_pay_method_setup',   'guard_student_import',   'guard_teaching_studio_history',   'guard_testing_certificate_history',   'guard_testing_certificate_promotion_delete',   'guard_testing_registration_interest',   'guard_testing_scorecard_history',   'guard_testing_scorecard_root',   'guard_walkin_kiosk',
]);

/** 0805 adds one line to 19 append-only guards so a student merge can move the merged student's rows (after 0459's line where present). */
export const STUDENT_MERGE_GUARD_LINE = "  IF TG_OP='UPDATE' AND hon.student_merge_allows(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RETURN NEW; END IF; -- 0805 student merge\n";
export const STUDENT_MERGE_PATCHED_GUARDS = Object.freeze([
  'guard_membership_state_transition', 'guard_person_membership_start', 'snapshot_attendance_credit', 'guard_attendance_card', 'guard_history_import',
  'guard_classpass_booking', 'guard_curriculum_enrollment_identity', 'guard_enrollment_program_identity', 'verify_curriculum_enrollment_evidence',
  'guard_achievement_history', 'guard_teaching_studio_history', 'guard_testing_registration_interest', 'guard_membership_agreement',
  'guard_membership_agreement_link', 'guard_school_pay_card_link', 'guard_pos_evidence', 'guard_school_review_requests', 'guard_school_call',
  'guard_school_social_inbox', 'guard_pos_tuition_payment',
]);

/** The installed body of `name` after 0459 and 0805, given its body as written by its own migration. */
export function bodyAfterDemoData(name, body) {
  const bare = String(name).replace(/^hon\./, '').replace(/\(.*$/, '');
  if (typeof body !== 'string' || (!DEMO_DATA_PATCHED_GUARDS.includes(bare) && !STUDENT_MERGE_PATCHED_GUARDS.includes(bare))) return body;
  const match = /\bBEGIN\b/i.exec(body);
  if (!match) throw new Error(`guard ${bare} has no BEGIN`);
  let at = match.index + match[0].length;
  let out = body;
  if (DEMO_DATA_PATCHED_GUARDS.includes(bare)) { out = out.slice(0, at) + DEMO_DATA_GUARD_LINE + out.slice(at); at += DEMO_DATA_GUARD_LINE.length; }
  if (STUDENT_MERGE_PATCHED_GUARDS.includes(bare)) {
    const line = DEMO_DATA_PATCHED_GUARDS.includes(bare) ? STUDENT_MERGE_GUARD_LINE : `\n${STUDENT_MERGE_GUARD_LINE}`;
    out = out.slice(0, at) + line + out.slice(at);
  }
  return out;
}
