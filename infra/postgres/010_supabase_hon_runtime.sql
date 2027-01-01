-- HON / Supabase development runtime role
-- Execute this entire script in the Supabase SQL Editor as the project
-- administrator, after replacing the password placeholder with a freshly
-- generated base64url secret. Do not save the secret in Git or a shared note.
--
-- Generate the password locally, outside the SQL Editor:
-- node -e "console.log(require('node:crypto').randomBytes(36).toString('base64url'))"
--
-- The generated base64url value has no quote characters, so it can be pasted
-- directly into the PASSWORD literal below.

-- Safe recovery when a previous failed SQL Editor run left its transaction
-- aborted. Outside a transaction PostgreSQL emits only a harmless warning.
ROLLBACK;
BEGIN;

-- Re-runnable ACL reconciliation. Existing roles must already be restricted;
-- never rotate credentials or elevate an existing login as part of a rerun.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (NOT rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolinherit OR rolreplication)) THEN RAISE EXCEPTION 'Existing hon_runtime is unsafe'; END IF;
 ELSE
  CREATE ROLE hon_runtime LOGIN PASSWORD '<PASTE_FRESH_BASE64URL_PASSWORD_HERE>' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION CONNECTION LIMIT 20;
 END IF;
END $$;

-- A newly created login has no explicit role memberships. Verify that invariant
-- rather than attempting to revoke Supabase-owned administrative roles, which
-- a SQL Editor role is not permitted to administer.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_auth_members AS membership
    JOIN pg_roles AS member_role ON member_role.oid = membership.member
    WHERE member_role.rolname = 'hon_runtime'
  ) THEN
    RAISE EXCEPTION 'Fresh hon_runtime role unexpectedly has an explicit membership.';
  END IF;
END;
$$;

-- Minimal database and schema visibility. The application never needs CREATE,
-- TEMP, extension, role, or database-management privileges.
REVOKE ALL PRIVILEGES ON DATABASE postgres FROM hon_runtime;
GRANT CONNECT ON DATABASE postgres TO hon_runtime;
REVOKE ALL PRIVILEGES ON SCHEMA public FROM hon_runtime;
REVOKE ALL PRIVILEGES ON SCHEMA hon FROM PUBLIC;
GRANT USAGE ON SCHEMA hon TO hon_runtime;
ALTER ROLE hon_runtime SET search_path = hon, pg_catalog;

-- Minimal data-plane privileges for already-migrated HON operational tables.
-- RLS still applies after these grants and is forced by HON migration 0004.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA hon FROM hon_runtime;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA hon FROM hon_runtime;
REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA hon FROM hon_runtime;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA hon FROM PUBLIC;
REVOKE USAGE ON TYPE
  hon.principal_type,
  hon.membership_status,
  hon.audit_result,
  hon.outbox_status,
  hon.lead_status,
  hon.membership_state,
  hon.invoice_status,
  hon.payment_state,
  hon.action_request_status,
  hon.approval_decision,
  hon.authority_mode,
  hon.outbox_delivery_outcome,
  hon.family_member_role,
  hon.family_access_level,
  hon.ai_modality,
  hon.plan_tier,
  hon.knowledge_article_audience,
  hon.knowledge_article_lifecycle,
  hon.planned_absence_request_status,
  hon.crm_appointment_type,
  hon.crm_appointment_status
FROM hon_runtime, PUBLIC;
-- The runtime role does not administer tenant topology, commercial tier,
-- Action policy, identity, IAM, or parent-access grants. Existing/future
-- mutations in those areas use fixed SECURITY DEFINER procedures or a later
-- reviewed domain command boundary.
GRANT SELECT ON TABLE
 hon.people,
 hon.families,
 hon.family_members,
 hon.student_profiles,
 hon.crm_pipelines,
 hon.crm_pipeline_stages,
 hon.crm_leads,
 hon.crm_appointments,
 hon.billing_accounts,
 hon.memberships,
  hon.membership_payment_schedules,
  -- Operations reporting needs aggregate-only invoice/payment-attempt counts;
  -- do not grant any billing mutation privilege to the runtime role.
  hon.invoices,
  hon.payment_attempts,
  hon.action_policies,
  hon.action_requests,
  -- AI economics is a read-only aggregate projection; never grant ledger writes.
  hon.ai_usage_ledger,
  -- Plans are immutable snapshots; only the fixed planning definer appends.
  hon.ai_invocation_plans,
  hon.idempotency_records,
  hon.principal_interface_preferences,
  hon.principal_agent_voice_preferences,
  hon.curricula,
  hon.curriculum_ranks,
  hon.curriculum_requirements,
  hon.student_curriculum_enrollments,
  hon.testing_events,
  hon.testing_candidates,
  hon.promotion_decisions,
  hon.programs,
  hon.class_templates,
  -- hon.class_sessions: no direct SELECT (0147 intent, #177 / 0632); reads go through named definer functions.
  hon.class_session_instructors,
  hon.attendance_records,
  hon.knowledge_articles,
  hon.planned_absence_requests
TO hon_runtime;
GRANT INSERT ON TABLE
 hon.people,
 hon.families,
 hon.family_members,
 hon.student_profiles,
 hon.crm_pipelines,
 hon.crm_pipeline_stages,
 hon.crm_leads,
 hon.crm_appointments,
  -- Human invoice drafting plus the narrow DRAFT-to-ISSUED transition; payment
  -- execution and every other billing mutation remain unavailable.
  hon.invoices,
 hon.billing_accounts,
  -- hon.memberships: column-restricted DRAFT INSERT only (0177), granted below.
  hon.membership_payment_schedules,
  hon.action_requests,
  hon.action_approvals,
  hon.audit_events,
  hon.outbox_events,
  hon.idempotency_records,
  hon.principal_interface_preferences,
  hon.principal_agent_voice_preferences,
  hon.curricula,
  hon.curriculum_ranks,
  hon.curriculum_requirements,
  hon.student_curriculum_enrollments,
  hon.testing_events,
  hon.testing_candidates,
  hon.promotion_decisions,
  hon.programs,
  hon.class_templates,
  hon.class_sessions,
  hon.class_session_instructors,
  hon.knowledge_articles,
  hon.planned_absence_requests
TO hon_runtime;
-- Staff booking creation needs RLS-bound duplicate/capacity reads and inserts,
-- but no direct UPDATE/DELETE privilege on bookings. Keep this explicit so the
-- runtime setup remains fail-closed when scheduling features evolve.
GRANT SELECT, INSERT ON TABLE hon.class_bookings TO hon_runtime;
GRANT UPDATE ON TABLE
 hon.action_requests,
 hon.idempotency_records,
 hon.principal_interface_preferences,
 hon.principal_agent_voice_preferences,
  -- Human invoice issuance is the only reviewed invoice state transition.
  hon.invoices,
  -- hon.memberships has no runtime UPDATE (0177): activation and cancellation
  -- run only inside the protected definer functions granted in the 0177 section.
 -- The conventional trial outcome command is a version-checked lifecycle update.
 hon.crm_appointments,
 -- Approval is the sole mutable knowledge transition; no DELETE privilege is granted.
  hon.knowledge_articles,
  -- Human staff review is the sole mutable planned-absence transition; no DELETE privilege is granted.
  hon.planned_absence_requests,
  -- Durable human work-item transitions require no identity-directory access.
  hon.work_items
TO hon_runtime;
-- Calendar settings > Programs (PR #727, 0728, 0736): version-checked program details, archive, restore and display order
-- under forced RLS and program.manage. Only these columns; never the program id, organization, school or creation time.
GRANT UPDATE (name, description, minimum_age_months, maximum_age_months, status, archived_from_status, display_order, version, updated_at)
  ON TABLE hon.programs TO hon_runtime;
GRANT USAGE ON TYPE
  hon.principal_type,
  hon.membership_status,
  hon.audit_result,
  hon.outbox_status,
  hon.lead_status,
  hon.membership_state,
  hon.invoice_status,
  hon.payment_state,
  hon.action_request_status,
  hon.approval_decision,
  hon.authority_mode,
  hon.outbox_delivery_outcome,
  hon.family_member_role,
  hon.family_access_level,
  hon.ai_modality,
  hon.plan_tier,
  hon.curriculum_lifecycle,
  hon.testing_event_status,
  hon.testing_candidate_result,
  hon.testing_registration_interest_status,
  hon.promotion_decision_status,
  hon.schedule_item_status,
  -- Cast by the class-booking capacity decision and booking insert.
  hon.class_booking_status,
  hon.attendance_status,
  hon.knowledge_article_audience,
  hon.knowledge_article_lifecycle,
  hon.planned_absence_request_status,
  hon.crm_appointment_type,
  hon.crm_appointment_status
TO hon_runtime;

-- Reproduce the exact existing 0046/0047/0051 migration minima when this role is
-- first created AFTER all migrations. These grant no delivery/provider access.
GRANT SELECT, INSERT, UPDATE ON TABLE hon.communication_consents,
  hon.communication_messages,hon.ai_team_presentation_preferences TO hon_runtime;
GRANT USAGE ON TYPE hon.communication_consent_channel,
  hon.communication_consent_status,hon.communication_consent_source,
  hon.communication_message_channel,hon.communication_message_lifecycle TO hon_runtime;

-- Keep function execution explicit rather than granting every current/future
-- function. Current application transaction helpers need only these functions.
REVOKE ALL ON FUNCTION hon.current_organization_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.current_school_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.require_tenant_context() FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.resolve_authorized_scope(text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.resolve_hq_operator_scope(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.resolve_parent_family_scope(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.resolve_parent_journey_scopes(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.read_parent_billing_view(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.read_parent_testing_status(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.read_parent_planned_absence_history(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.require_parent_planned_absence_scope(text) FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.read_parent_planned_absence_request_context(text),hon.lock_parent_planned_absence_request(text,uuid,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.read_parent_message_history(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.resolve_testing_registration_review_scopes(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.read_parent_testing_registration_view(text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.mutate_parent_testing_registration_interest(text,uuid,uuid,uuid,text,text,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.read_staff_testing_registrations(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.mutate_staff_testing_registration_decision(text,uuid,jsonb,text,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.principal_has_school_permission(uuid, uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.provision_school_from_hq(text, text, text, text, text, text, hon.plan_tier, text, text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.current_organization_id() TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.current_school_id() TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.require_tenant_context() TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.resolve_authorized_scope(text, uuid, text) TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.resolve_hq_operator_scope(text, text) TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.resolve_parent_family_scope(text, uuid) TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.resolve_parent_journey_scopes(text) TO hon_runtime;
-- Fixed, current-guardian-family billing observation only. Existing billing table
-- SELECT privileges are unchanged for reviewed staff reads; this grants no
-- provider, method/token, invoice/payment mutation, or collection capability.
GRANT EXECUTE ON FUNCTION hon.read_parent_billing_view(text) TO hon_runtime;
-- Parent testing status is a single selector-free read-only projection. It adds
-- no scorecard/certificate/table grants and cannot mutate registration, payment,
-- grading, promotion, messaging, providers, AI, Action Engine, voice, or automation.
GRANT EXECUTE ON FUNCTION hon.read_parent_testing_status(text) TO hon_runtime;
-- Fixed guardian-family planned-absence history only. It grants no request,
-- review, schedule, booking, attendance, makeup, message, or table capability.
GRANT EXECUTE ON FUNCTION hon.read_parent_planned_absence_history(text) TO hon_runtime;
-- Minimal subject-only child choices and locked human canonical-request revalidation.
GRANT EXECUTE ON FUNCTION hon.read_parent_planned_absence_request_context(text),hon.lock_parent_planned_absence_request(text,uuid,uuid,text) TO hon_runtime;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.require_parent_planned_absence_scope(text),hon.read_parent_planned_absence_request_context(text),hon.lock_parent_planned_absence_request(text,uuid,uuid,text) FROM %I',r);
 END LOOP;
END $$;
-- Current direct-human review queue and authority lock only; never expose the
-- private actor helper or grant a directory/history/export capability.
REVOKE ALL ON FUNCTION hon.require_planned_absence_review_actor(text) FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.resolve_planned_absence_review_scope(text),hon.lock_planned_absence_review_actor(text),hon.read_staff_planned_absence_review_queue(text) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.resolve_planned_absence_review_scope(text),hon.require_planned_absence_review_actor(text),hon.lock_planned_absence_review_actor(text),hon.read_staff_planned_absence_review_queue(text) FROM %I',r);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION hon.resolve_planned_absence_review_scope(text),hon.lock_planned_absence_review_actor(text),hon.read_staff_planned_absence_review_queue(text) TO hon_runtime;
-- Parent message history returns only receipt-evidence-unavailable. It grants
-- no queue, delivery, recipient, sender, provider, or message-content access.
GRANT EXECUTE ON FUNCTION hon.read_parent_message_history(text) TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.resolve_testing_registration_review_scopes(text) TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.read_parent_testing_registration_view(text,uuid) TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.mutate_parent_testing_registration_interest(text,uuid,uuid,uuid,text,text,uuid,uuid) TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.read_staff_testing_registrations(text) TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.mutate_staff_testing_registration_decision(text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.principal_has_school_permission(uuid, uuid, uuid, text) TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.provision_school_from_hq(text, text, text, text, text, text, hon.plan_tier, text, text, uuid, uuid) TO hon_runtime;

-- Read-only Core/Complete multi-location projection. No IAM/directory/HQ or
-- CRM activity table grant is needed; all schools/tier are resolved internally.
REVOKE ALL ON FUNCTION hon.read_organization_operations_summary(text, uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.read_organization_operations_summary(text, uuid, timestamptz, timestamptz) TO hon_runtime;

-- Human-only staff IAM: no direct users/principals/roles/permission/grant access.
REVOKE ALL ON TABLE hon.users,hon.principals,hon.roles,hon.permissions,
  hon.role_permissions,hon.principal_role_grants FROM hon_runtime;
REVOKE ALL ON FUNCTION hon.resolve_staff_role_target(uuid,text,uuid) FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.guard_staff_custom_role_recipients() FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.mutate_staff_role(text,text,uuid,jsonb,text,uuid,uuid),
  hon.read_staff_role(text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.mutate_staff_role(text,text,uuid,jsonb,text,uuid,uuid),
  hon.read_staff_role(text,text,uuid) TO hon_runtime;

-- Human internal document boundary: no direct table or helper execution.
REVOKE ALL ON TABLE hon.document_templates,hon.document_versions,
  hon.document_publications,hon.document_acknowledgements,hon.document_command_requests FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.guard_document_immutability(),
  hon.document_family_authorized(text,uuid,boolean),
  hon.require_document_actor(text,text,text,uuid,boolean) FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.mutate_document(text,text,text,uuid,jsonb,text,uuid,uuid),
  hon.read_documents(text,text,text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.mutate_document(text,text,text,uuid,jsonb,text,uuid,uuid),
  hon.read_documents(text,text,text,uuid,integer) TO hon_runtime;

-- Deterministic single-school staff display search; no new direct table grants.
REVOKE ALL ON FUNCTION hon.search_school(text,uuid,uuid,text,text[],uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.search_school(text,uuid,uuid,text,text[],uuid) TO hon_runtime;

-- Deterministic school Command Center: one aggregate-only projection. It adds
-- no table access and accepts no caller-provided tenant/principal GUC authority.
REVOKE ALL ON FUNCTION hon.read_school_command_center(text,uuid,uuid) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.read_school_command_center(text,uuid,uuid) FROM %I',r);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION hon.read_school_command_center(text,uuid,uuid) TO hon_runtime;

-- Private human lead imports: no table access, no validator/applier execution.
REVOKE ALL ON TABLE hon.lead_import_batches,hon.lead_import_rows,
  hon.lead_import_evidence,hon.lead_import_requests FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.guard_lead_import_evidence(),hon.require_lead_import_actor(text,text),
  hon.lead_import_summary(uuid),hon.validate_lead_import_row(jsonb,jsonb,jsonb),
  hon.apply_imported_lead(uuid,integer,uuid,uuid,uuid) FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.resolve_lead_import_scope(text,text),
  hon.mutate_lead_import(text,text,uuid,jsonb,text,uuid,uuid),hon.read_lead_import(text,text,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.resolve_lead_import_scope(text,text),
  hon.mutate_lead_import(text,text,uuid,jsonb,text,uuid,uuid),hon.read_lead_import(text,text,uuid,uuid) TO hon_runtime;

DO $$ DECLARE role_name text; BEGIN
 FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON TABLE hon.lead_import_batches,hon.lead_import_rows,hon.lead_import_evidence,hon.lead_import_requests FROM %I',role_name);
  EXECUTE format('REVOKE ALL ON FUNCTION hon.resolve_lead_import_scope(text,text),hon.mutate_lead_import(text,text,uuid,jsonb,text,uuid,uuid),hon.read_lead_import(text,text,uuid,uuid),hon.guard_lead_import_evidence(),hon.require_lead_import_actor(text,text),hon.lead_import_summary(uuid),hon.validate_lead_import_row(jsonb,jsonb,jsonb),hon.apply_imported_lead(uuid,integer,uuid,uuid,uuid) FROM %I',role_name);
 END LOOP;
END $$;

-- Decision-only tenant planning and authenticated HQ control-plane boundaries.
-- Never grant direct access to HQ provider/config/credential-reference tables.
REVOKE ALL ON FUNCTION hon.plan_ai_invocation(uuid, jsonb, uuid, uuid, uuid),
  hon.require_ai_invocation_plan_access(), hon.hq_ai_control_plane_read(text),
  hon.hq_ai_control_plane_write(text, text, jsonb, uuid, uuid),
  hon.hq_ai_routing_registry(text, uuid), hon.hq_ai_task_profile_registry(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.plan_ai_invocation(uuid, jsonb, uuid, uuid, uuid),
  hon.require_ai_invocation_plan_access(), hon.hq_ai_control_plane_read(text),
  hon.hq_ai_control_plane_write(text, text, jsonb, uuid, uuid),
  hon.hq_ai_routing_registry(text, uuid), hon.hq_ai_task_profile_registry(text, uuid) TO hon_runtime;
-- Internal validators/projections and immutability trigger remain non-executable.
REVOKE ALL ON FUNCTION hon.validate_ai_invocation_plan_input(jsonb),
  hon.ai_invocation_plan_summary(uuid), hon.reject_ai_invocation_plan_mutation()
  FROM hon_runtime, PUBLIC;

-- Human curriculum progress (0070/0071): private state/evidence, fixed commands
-- and safe projections. Preserve only the evidenced testing column minima.
REVOKE ALL ON TABLE hon.curriculum_requirements,hon.curriculum_requirement_versions,
  hon.curriculum_enrollment_history,hon.curriculum_progress_observations,hon.curriculum_command_requests FROM hon_runtime, PUBLIC;
REVOKE INSERT,UPDATE,DELETE ON hon.student_curriculum_enrollments FROM hon_runtime, PUBLIC;
-- Required by promotion's locked dependency read and exact evidenced rank update.
-- No identity, status, enrollment-date, or other enrollment column is writable.
GRANT UPDATE(current_rank_id,version,updated_at) ON hon.student_curriculum_enrollments TO hon_runtime;
REVOKE ALL ON FUNCTION hon.lock_human_testing_authority(text),hon.lock_human_testing_record(text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.lock_human_testing_authority(text),hon.lock_human_testing_record(text,text,uuid) TO hon_runtime;
-- Existing instructor grading requires only its assessment and version columns.
REVOKE UPDATE ON hon.testing_candidates FROM hon_runtime;
GRANT UPDATE(result,instructor_notes,version,updated_at) ON hon.testing_candidates TO hon_runtime;
REVOKE ALL ON FUNCTION hon.guard_curriculum_history(),hon.guard_curriculum_requirement(),
  hon.snapshot_curriculum_requirement(),hon.guard_curriculum_enrollment_identity(),
  hon.require_curriculum_actor(text,text),hon.validate_curriculum_observation(),
  hon.guard_curriculum_structure_identity(),hon.verify_curriculum_enrollment_evidence() FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.mutate_curriculum_progress(text,text,uuid,uuid,jsonb,text,uuid,uuid),
  hon.read_staff_curriculum_progress(text,text,uuid,uuid),hon.read_parent_curriculum_progress(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.mutate_curriculum_progress(text,text,uuid,uuid,jsonb,text,uuid,uuid),
  hon.read_staff_curriculum_progress(text,text,uuid,uuid),hon.read_parent_curriculum_progress(text,uuid) TO hon_runtime;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE INSERT,UPDATE,DELETE ON hon.student_curriculum_enrollments FROM %I',r);
  EXECUTE format('REVOKE ALL ON FUNCTION hon.lock_human_testing_authority(text),hon.lock_human_testing_record(text,text,uuid),hon.guard_curriculum_structure_identity(),hon.verify_curriculum_enrollment_evidence() FROM %I',r);
  EXECUTE format('REVOKE ALL ON TABLE hon.curriculum_requirements,hon.curriculum_requirement_versions,hon.curriculum_enrollment_history,hon.curriculum_progress_observations,hon.curriculum_command_requests FROM %I',r);
  EXECUTE format('REVOKE ALL ON FUNCTION hon.guard_curriculum_history(),hon.guard_curriculum_requirement(),hon.snapshot_curriculum_requirement(),hon.guard_curriculum_enrollment_identity(),hon.require_curriculum_actor(text,text),hon.validate_curriculum_observation(),hon.mutate_curriculum_progress(text,text,uuid,uuid,jsonb,text,uuid,uuid),hon.read_staff_curriculum_progress(text,text,uuid,uuid),hon.read_parent_curriculum_progress(text,uuid) FROM %I',r);
 END LOOP;
END $$;

-- Conventional school revenue planning: only these two fixed functions execute.
REVOKE ALL ON TABLE hon.revenue_plans,hon.revenue_plan_versions,hon.revenue_plan_requests FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.validate_revenue_plan_input(jsonb),hon.guard_revenue_plan(),hon.guard_revenue_plan_history(),hon.require_revenue_planning_actor(text),hon.lock_revenue_planning_actor(text),hon.revenue_plan_snapshot(uuid) FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.save_revenue_plan(text,uuid,jsonb,text,uuid,uuid),hon.read_revenue_plan(text,text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.save_revenue_plan(text,uuid,jsonb,text,uuid,uuid),hon.read_revenue_plan(text,text,uuid,integer) TO hon_runtime;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON TABLE hon.revenue_plans,hon.revenue_plan_versions,hon.revenue_plan_requests FROM %I',r);
  EXECUTE format('REVOKE ALL ON FUNCTION hon.validate_revenue_plan_input(jsonb),hon.guard_revenue_plan(),hon.guard_revenue_plan_history(),hon.require_revenue_planning_actor(text),hon.lock_revenue_planning_actor(text),hon.revenue_plan_snapshot(uuid),hon.save_revenue_plan(text,uuid,jsonb,text,uuid,uuid),hon.read_revenue_plan(text,text,uuid,integer) FROM %I',r);
 END LOOP;
END $$;
-- Human campaign planning and source capture: no new runtime table privileges.
REVOKE ALL ON TABLE hon.marketing_campaigns,hon.marketing_campaign_versions,hon.marketing_campaign_requests,hon.crm_lead_attributions FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.guard_campaign_history(),hon.validate_campaign_window(text,text,boolean),hon.validate_campaign_input(jsonb,boolean),hon.campaign_summary(uuid),hon.guard_campaign_record(),hon.require_campaign_actor(text,text),hon.lock_campaign_actor(text,text),hon.capture_lead_attribution(),hon.guard_campaign_evidence_insert(),hon.check_campaign_current_version() FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.resolve_campaign_scope(text,text),hon.authorize_campaign_lead(text,boolean),hon.mutate_campaign(text,text,uuid,jsonb,text,uuid,uuid),hon.read_campaigns(text,text,uuid,text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.resolve_campaign_scope(text,text),hon.authorize_campaign_lead(text,boolean),hon.mutate_campaign(text,text,uuid,jsonb,text,uuid,uuid),hon.read_campaigns(text,text,uuid,text,text,integer) TO hon_runtime;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON TABLE hon.marketing_campaigns,hon.marketing_campaign_versions,hon.marketing_campaign_requests,hon.crm_lead_attributions FROM %I',r);
  EXECUTE format('REVOKE ALL ON FUNCTION hon.guard_campaign_history(),hon.validate_campaign_window(text,text,boolean),hon.validate_campaign_input(jsonb,boolean),hon.campaign_summary(uuid),hon.guard_campaign_record(),hon.require_campaign_actor(text,text),hon.lock_campaign_actor(text,text),hon.capture_lead_attribution(),hon.guard_campaign_evidence_insert(),hon.check_campaign_current_version(),hon.resolve_campaign_scope(text,text),hon.authorize_campaign_lead(text,boolean),hon.mutate_campaign(text,text,uuid,jsonb,text,uuid,uuid),hon.read_campaigns(text,text,uuid,text,text,integer) FROM %I',r);
 END LOOP;
END $$;

-- Human staff planning: exact functions only, no directory or table access.
REVOKE ALL ON TABLE hon.staff_profiles,hon.staff_planning_revisions,hon.staff_planning_requests FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.guard_staff_planning_history(),hon.validate_staff_planning_input(text,jsonb),hon.staff_member_eligible(uuid,uuid,uuid),hon.staff_has_planning_permission(uuid,uuid,uuid,text),hon.require_staff_planning_actor(text,uuid,text),hon.lock_staff_planning_actor(text,uuid,text),hon.staff_revision_summary(uuid,text,integer),hon.guard_staff_profile_insert(),hon.guard_staff_revision_insert(),hon.resolve_staff_availability_scope(text,text),hon.save_staff_planning_revision(text,uuid,text,jsonb,text,uuid,uuid),hon.read_staff_availability(text,uuid,text,integer) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON TABLE hon.staff_profiles,hon.staff_planning_revisions,hon.staff_planning_requests FROM %I',r);
  EXECUTE format('REVOKE ALL ON FUNCTION hon.guard_staff_planning_history(),hon.validate_staff_planning_input(text,jsonb),hon.staff_member_eligible(uuid,uuid,uuid),hon.staff_has_planning_permission(uuid,uuid,uuid,text),hon.require_staff_planning_actor(text,uuid,text),hon.lock_staff_planning_actor(text,uuid,text),hon.staff_revision_summary(uuid,text,integer),hon.guard_staff_profile_insert(),hon.guard_staff_revision_insert(),hon.resolve_staff_availability_scope(text,text),hon.save_staff_planning_revision(text,uuid,text,jsonb,text,uuid,uuid),hon.read_staff_availability(text,uuid,text,integer) FROM %I',r);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
  GRANT EXECUTE ON FUNCTION hon.resolve_staff_availability_scope(text,text),hon.save_staff_planning_revision(text,uuid,text,jsonb,text,uuid,uuid),hon.read_staff_availability(text,uuid,text,integer) TO hon_runtime;
 END IF;
END $$;

-- Inert automation configuration: four exact entry points only.
REVOKE ALL ON TABLE hon.automation_rules,hon.automation_rule_versions,hon.automation_rule_requests FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.guard_automation_history(),hon.automation_closed(jsonb,text[]),hon.validate_automation_input(jsonb,boolean),hon.automation_has_permission(uuid,uuid,uuid,text),hon.require_automation_actor(text,text),hon.lock_automation_actor(text,text),hon.automation_rule_summary(uuid,integer),hon.guard_automation_insert(),hon.plan_automation_descriptor(jsonb,jsonb),hon.resolve_automation_rule_scope(text,text),hon.save_automation_rule(text,uuid,jsonb,text,uuid,uuid),hon.read_automation_rules(text,uuid,integer),hon.dry_run_automation_rule(text,uuid,jsonb) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON TABLE hon.automation_rules,hon.automation_rule_versions,hon.automation_rule_requests FROM %I',r);
  EXECUTE format('REVOKE ALL ON FUNCTION hon.guard_automation_history(),hon.automation_closed(jsonb,text[]),hon.validate_automation_input(jsonb,boolean),hon.automation_has_permission(uuid,uuid,uuid,text),hon.require_automation_actor(text,text),hon.lock_automation_actor(text,text),hon.automation_rule_summary(uuid,integer),hon.guard_automation_insert(),hon.plan_automation_descriptor(jsonb,jsonb),hon.resolve_automation_rule_scope(text,text),hon.save_automation_rule(text,uuid,jsonb,text,uuid,uuid),hon.read_automation_rules(text,uuid,integer),hon.dry_run_automation_rule(text,uuid,jsonb) FROM %I',r);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN GRANT EXECUTE ON FUNCTION hon.resolve_automation_rule_scope(text,text),hon.save_automation_rule(text,uuid,jsonb,text,uuid,uuid),hon.read_automation_rules(text,uuid,integer),hon.dry_run_automation_rule(text,uuid,jsonb) TO hon_runtime; END IF;
END $$;
-- Human CRM follow-ups: no direct private table or helper access.
REVOKE ALL ON TABLE hon.crm_follow_ups,hon.crm_follow_up_versions,hon.crm_follow_up_requests FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.guard_follow_up_history(),hon.validate_follow_up_input(text,jsonb),hon.follow_up_has_permission(uuid,uuid,uuid,text),hon.resolve_follow_up_scope(text),hon.require_follow_up_actor(text),hon.lock_follow_up_actor(text,uuid),hon.follow_up_authorized(uuid,uuid),hon.follow_up_summary(uuid,integer),hon.guard_follow_up_insert(),hon.mutate_follow_up(text,text,uuid,jsonb,text,uuid,uuid),hon.read_follow_ups(text,uuid,text,text,uuid) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON TABLE hon.crm_follow_ups,hon.crm_follow_up_versions,hon.crm_follow_up_requests FROM %I',r);
  EXECUTE format('REVOKE ALL ON FUNCTION hon.guard_follow_up_history(),hon.validate_follow_up_input(text,jsonb),hon.follow_up_has_permission(uuid,uuid,uuid,text),hon.resolve_follow_up_scope(text),hon.require_follow_up_actor(text),hon.lock_follow_up_actor(text,uuid),hon.follow_up_authorized(uuid,uuid),hon.follow_up_summary(uuid,integer),hon.guard_follow_up_insert(),hon.mutate_follow_up(text,text,uuid,jsonb,text,uuid,uuid),hon.read_follow_ups(text,uuid,text,text,uuid) FROM %I',r);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN GRANT EXECUTE ON FUNCTION hon.resolve_follow_up_scope(text),hon.mutate_follow_up(text,text,uuid,jsonb,text,uuid,uuid),hon.read_follow_ups(text,uuid,text,text,uuid) TO hon_runtime; END IF;
END $$;

-- Human renewal reviews: five exact human boundaries; no private/helper/directory access.
REVOKE ALL ON TABLE hon.membership_renewal_reviews,hon.membership_renewal_versions,hon.membership_renewal_requests FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.guard_renewal_history(),hon.validate_renewal_input(text,jsonb),hon.renewal_has_permission(uuid,uuid,uuid,text),hon.resolve_renewal_scope(text),hon.require_renewal_actor(text),hon.lock_renewal_actor(text),hon.renewal_membership_facts(uuid),hon.renewal_summary(uuid,integer),hon.guard_renewal_insert(),hon.mutate_renewal(text,text,uuid,jsonb,text,uuid,uuid),hon.read_renewals(text,uuid,text,uuid,integer),hon.read_renewal_membership(text,uuid),hon.read_renewal_history(text,uuid,integer) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON TABLE hon.membership_renewal_reviews,hon.membership_renewal_versions,hon.membership_renewal_requests FROM %I',r);
  EXECUTE format('REVOKE ALL ON FUNCTION hon.guard_renewal_history(),hon.validate_renewal_input(text,jsonb),hon.renewal_has_permission(uuid,uuid,uuid,text),hon.resolve_renewal_scope(text),hon.require_renewal_actor(text),hon.lock_renewal_actor(text),hon.renewal_membership_facts(uuid),hon.renewal_summary(uuid,integer),hon.guard_renewal_insert(),hon.mutate_renewal(text,text,uuid,jsonb,text,uuid,uuid),hon.read_renewals(text,uuid,text,uuid,integer),hon.read_renewal_membership(text,uuid),hon.read_renewal_history(text,uuid,integer) FROM %I',r);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN GRANT EXECUTE ON FUNCTION hon.resolve_renewal_scope(text),hon.mutate_renewal(text,text,uuid,jsonb,text,uuid,uuid),hon.read_renewals(text,uuid,text,uuid,integer),hon.read_renewal_membership(text,uuid),hon.read_renewal_history(text,uuid,integer) TO hon_runtime; END IF;
END $$;

-- Safe future-migration defaults for the privileged migration role.
-- New objects receive no runtime or PUBLIC access until their
-- introducing migration grants the reviewed minimum explicitly.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA hon REVOKE ALL ON TABLES FROM hon_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA hon REVOKE ALL ON SEQUENCES FROM hon_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA hon REVOKE ALL ON FUNCTIONS FROM hon_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA hon REVOKE ALL ON TYPES FROM hon_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA hon REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA hon REVOKE USAGE ON TYPES FROM PUBLIC;

-- Exact public forms ingress; never grant PUBLIC or Supabase client execution.
GRANT EXECUTE ON FUNCTION hon.resolve_public_form_scope(text,text),hon.read_public_forms(text),hon.mutate_public_form(text,text,uuid,jsonb,text,uuid,uuid),hon.read_published_form(text),hon.submit_public_form(text,jsonb,text) TO hon_runtime;

-- Human owner community: deny all direct data access; precise boundaries only.
REVOKE ALL ON hon.community_verifications,hon.community_organizations,hon.community_members,hon.community_profiles,hon.community_content,hon.community_versions,hon.community_requests,hon.community_events FROM hon_runtime, PUBLIC;
GRANT EXECUTE ON FUNCTION hon.resolve_community_scope(text,uuid),hon.read_community_profile(text),hon.mutate_community(text,text,uuid,jsonb,text,uuid),hon.read_community(text,text,uuid,uuid,uuid),hon.read_community_history(text,uuid,integer) TO hon_runtime;
-- Human Action Engine evidence read only; existing request writes are unchanged.
GRANT SELECT ON hon.action_approvals TO hon_runtime;
GRANT EXECUTE ON FUNCTION hon.require_human_action_review(text,uuid),hon.human_action_reviewer(),hon.crm_lead_target_is_current(uuid,uuid) TO hon_runtime;
REVOKE ALL ON FUNCTION hon.guard_action_review_immutability() FROM hon_runtime, PUBLIC;
-- Complete voice handoff: private tables/helpers; only two fixed entrypoints.
REVOKE ALL ON hon.voice_sessions,hon.voice_session_requests FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.guard_voice_history(),hon.require_voice_actor(text),hon.require_voice_references(uuid,uuid,uuid),hon.voice_session_snapshot(uuid) FROM hon_runtime, PUBLIC;
REVOKE ALL ON FUNCTION hon.read_voice_session(text,uuid),hon.mutate_voice_session(text,text,uuid,jsonb,uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.read_voice_session(text,uuid),hon.mutate_voice_session(text,text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
-- Conventional human work: no direct table/column access, legacy payload or state mutation.
REVOKE ALL ON hon.work_items,hon.human_work_history,hon.human_work_requests FROM hon_runtime,PUBLIC;
REVOKE ALL ON FUNCTION hon.guard_human_work_history(),hon.validate_human_work(text,jsonb),hon.human_work_permission(uuid,uuid,uuid,text),hon.resolve_human_work_scope(text),hon.require_human_work_actor(text),hon.lock_human_work_actor(text,uuid[]),hon.human_work_visible(uuid,hon.work_items),hon.human_work_transition_allowed(text,text),hon.human_work_snapshot(uuid,integer,uuid,integer),hon.guard_human_work_row(),hon.mutate_human_work(text,text,uuid,jsonb,text,uuid,uuid),hon.read_human_work(text,uuid,text,text,uuid,integer),hon.lock_ai_planning_work_reference(uuid) FROM hon_runtime,PUBLIC;
GRANT EXECUTE ON FUNCTION hon.resolve_human_work_scope(text),hon.mutate_human_work(text,text,uuid,jsonb,text,uuid,uuid),hon.read_human_work(text,uuid,text,text,uuid,integer),hon.lock_ai_planning_work_reference(uuid) TO hon_runtime;
DO $$ DECLARE r text; t text; a text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
  FOREACH t IN ARRAY ARRAY['work_items','human_work_history','human_work_requests'] LOOP
   EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r);
   FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a,t,r);
    EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',a,t);
   END LOOP;
  END LOOP;
  IF r<>'hon_runtime' THEN EXECUTE format('REVOKE ALL ON FUNCTION hon.guard_human_work_history(),hon.validate_human_work(text,jsonb),hon.human_work_permission(uuid,uuid,uuid,text),hon.resolve_human_work_scope(text),hon.require_human_work_actor(text),hon.lock_human_work_actor(text,uuid[]),hon.human_work_visible(uuid,hon.work_items),hon.human_work_transition_allowed(text,text),hon.human_work_snapshot(uuid,integer,uuid,integer),hon.guard_human_work_row(),hon.mutate_human_work(text,text,uuid,jsonb,text,uuid,uuid),hon.read_human_work(text,uuid,text,text,uuid,integer),hon.lock_ai_planning_work_reference(uuid) FROM %I',r); END IF;
 END LOOP;
END $$;

COMMIT;

-- Future HON migrations must explicitly grant the exact table/sequence/function
-- privileges they introduce to hon_runtime. The default policy is deliberately
-- fail-closed; a new object should remain unavailable until reviewed.
-- Global identity/IAM directory tables (users, principals, roles, permissions,
-- role grants) are intentionally excluded. A separately audited scope-resolver
-- boundary will resolve a verified identity to a school-scoped command context;
-- normal runtime data-plane work never enumerates the platform identity directory.

-- Private descriptive human marketplace only. No curation/runtime table/helper access.
-- Function ACLs and column revocations are deliberately closed even with inherited default ACLs.
DO $$ DECLARE r text; t text; a text; f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND (p.proname LIKE '%marketplace%') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['marketplace_assets','marketplace_versions','marketplace_curations','marketplace_selections','marketplace_requests','marketplace_events','marketplace_outbox'] LOOP
  EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
  FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',a,t); END LOOP;
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
  FOREACH t IN ARRAY ARRAY['marketplace_assets','marketplace_versions','marketplace_curations','marketplace_selections','marketplace_requests','marketplace_events','marketplace_outbox'] LOOP
   EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r);
   FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a,t,r); END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND p.proname LIKE '%marketplace%' LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f.signature,r); END LOOP;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
  GRANT EXECUTE ON FUNCTION hon.resolve_marketplace_scope(text,uuid),hon.read_marketplace(text,text,uuid,uuid,integer),hon.mutate_marketplace(text,text,uuid,jsonb,text,uuid) TO hon_runtime;
 END IF;
END $$;

BEGIN;
-- Exact entrypoints only, including closed column ACLs under inherited defaults.
DO $$ DECLARE r text; t text; a text; f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND p.proname LIKE '%achievement%' LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature); END LOOP;
 FOREACH t IN ARRAY ARRAY['achievement_definitions','achievement_definition_versions','achievement_awards','achievement_award_versions','achievement_requests','achievement_events','achievement_outbox'] LOOP
  EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
  FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',a,t); END LOOP;
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
  FOREACH t IN ARRAY ARRAY['achievement_definitions','achievement_definition_versions','achievement_awards','achievement_award_versions','achievement_requests','achievement_events','achievement_outbox'] LOOP
   EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r);
   FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a,t,r); END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND p.proname LIKE '%achievement%' LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f.signature,r); END LOOP;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
  GRANT EXECUTE ON FUNCTION hon.resolve_achievement_scope(text,uuid),hon.read_achievements(text,text,uuid,uuid,uuid,integer),hon.mutate_achievements(text,text,uuid,uuid,jsonb,text,uuid,uuid),hon.read_parent_achievements(text,uuid,uuid,uuid) TO hon_runtime;
 END IF;
END $$;
COMMIT;

-- Marketing Assistant: only fixed trusted boundaries; no table access or secret storage.
DO $$ DECLARE r text; t text; a text; f record; BEGIN
 FOR f IN SELECT oid::regprocedure signature FROM pg_proc WHERE pronamespace='hon'::regnamespace AND proname IN('marketing_safe_text','marketing_owner','marketing_event','guard_marketing_invocation','read_marketing_invocation','list_my_marketing_invocations','begin_marketing_request','prepare_marketing_invocation','fail_marketing_invocation','record_marketing_result','bind_marketing_proposal','marketing_action_is_current','reject_marketing_draft','save_approved_marketing_draft','marketing_planning_reference','read_marketing_campaign_content') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f.signature,r); END LOOP;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['marketing_ai_invocations','marketing_ai_drafts','marketing_campaign_content'] LOOP
  EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
  FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',a,t); END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
   EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r);
   FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a,t,r); END LOOP;
  END LOOP;
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION hon.read_marketing_invocation(text,uuid),hon.list_my_marketing_invocations(text),hon.begin_marketing_request(text,jsonb,uuid),hon.prepare_marketing_invocation(text,uuid,uuid,boolean),hon.fail_marketing_invocation(text,uuid,text,text),hon.record_marketing_result(text,uuid,jsonb),hon.bind_marketing_proposal(text,uuid,uuid),hon.marketing_action_is_current(uuid,jsonb),hon.reject_marketing_draft(uuid),hon.save_approved_marketing_draft(text,uuid),hon.marketing_planning_reference(text,uuid),hon.read_marketing_campaign_content(text,uuid) TO hon_runtime;

-- Deterministic School Health Score: one fixed aggregate-only read projection.
-- It adds no direct source-table privilege, provider capability, or write path.
REVOKE ALL ON FUNCTION hon.read_school_health_score(text,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.read_school_health_score(text,uuid,uuid) TO hon_runtime;

-- Teaching Studio human foundation: private plan/resource/assessment tables and
-- helpers remain unavailable. Only fixed direct-human scope/read/write boundaries
-- execute; no student directory, parent, HQ, AI, Action Engine, or provider grant.
DO $$ DECLARE r text; t text; a text; f record; BEGIN
 FOREACH t IN ARRAY ARRAY['teaching_lesson_plans','teaching_lesson_plan_revisions','teaching_resources','teaching_resource_revisions','instructor_assessments','instructor_assessment_revisions','teaching_studio_requests'] LOOP
  EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
  FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',a,t); END LOOP;
 END LOOP;
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND (p.proname LIKE '%teaching_studio%' OR p.proname LIKE 'teaching_%') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f.signature,r); END LOOP;
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
  FOREACH t IN ARRAY ARRAY['teaching_lesson_plans','teaching_lesson_plan_revisions','teaching_resources','teaching_resource_revisions','instructor_assessments','instructor_assessment_revisions','teaching_studio_requests'] LOOP
   EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r);
   FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a,t,r); END LOOP;
  END LOOP;
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION hon.resolve_teaching_studio_scope(text,uuid),hon.read_teaching_studio(text,text,uuid,uuid,integer),hon.mutate_teaching_studio(text,text,uuid,uuid,jsonb,text,uuid,uuid) TO hon_runtime;

-- Retention Review Signals: a true read-only, evidence-only human staff projection.
-- No direct table access and no helper execution are granted; these two fixed
-- functions independently enforce direct HUMAN_UI identity, exact permission,
-- active Essential/Core/Complete entitlement and current school scope.
DO $$ DECLARE r text; f record; BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'hon'
      AND p.proname IN (
        'retention_review_has_permission',
        'resolve_retention_review_scope',
        'require_retention_review_actor',
        'lock_retention_review_actor',
        'read_retention_review_signals'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.signature);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime', 'anon', 'authenticated', 'service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f.signature, r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.resolve_retention_review_scope(text, uuid),
      hon.read_retention_review_signals(text, uuid) TO hon_runtime;
  END IF;
END $$;


-- Human testing certificates: private immutable school records only. The runtime
-- receives exactly scope/read/issue function execution; no table, column, helper,
-- provider, Action Engine, delivery, or directory privilege is introduced.
DO $$
DECLARE r text; t text; a text; f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'hon' AND p.proname LIKE '%testing_certificate%'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.signature);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['testing_certificates','testing_certificate_requests','testing_certificate_outbox'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR a IN SELECT attname FROM pg_attribute WHERE attrelid = format('hon.%I', t)::regclass AND attnum > 0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC', a, t);
    END LOOP;
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    FOREACH t IN ARRAY ARRAY['testing_certificates','testing_certificate_requests','testing_certificate_outbox'] LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r);
      FOR a IN SELECT attname FROM pg_attribute WHERE attrelid = format('hon.%I', t)::regclass AND attnum > 0 AND NOT attisdropped LOOP
        EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I', a, t, r);
      END LOOP;
    END LOOP;
    FOR f IN
      SELECT p.oid::regprocedure AS signature
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'hon' AND p.proname LIKE '%testing_certificate%'
    LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f.signature, r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION
      hon.resolve_testing_certificate_scope(text,uuid),
      hon.read_testing_certificate(text,uuid),
      hon.issue_testing_certificate(text,uuid,jsonb,text,uuid,uuid)
    TO hon_runtime;
  END IF;
END $$;


-- Human testing scorecards: independently attributable internal observations only.
-- The runtime receives exactly scope/read/record execution; no direct scorecard,
-- candidate, event, directory, parent, Action Engine, provider, or consumer access.
DO $$
DECLARE r text; t text; a text; f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'hon' AND p.proname LIKE '%testing_scorecard%'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.signature);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['testing_scorecards','testing_scorecard_evaluations','testing_scorecard_requests','testing_scorecard_outbox'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR a IN SELECT attname FROM pg_attribute WHERE attrelid = format('hon.%I', t)::regclass AND attnum > 0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC', a, t);
    END LOOP;
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    FOREACH t IN ARRAY ARRAY['testing_scorecards','testing_scorecard_evaluations','testing_scorecard_requests','testing_scorecard_outbox'] LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r);
      FOR a IN SELECT attname FROM pg_attribute WHERE attrelid = format('hon.%I', t)::regclass AND attnum > 0 AND NOT attisdropped LOOP
        EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I', a, t, r);
      END LOOP;
    END LOOP;
    FOR f IN
      SELECT p.oid::regprocedure AS signature
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'hon' AND p.proname LIKE '%testing_scorecard%'
    LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f.signature, r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION
      hon.resolve_testing_scorecard_scope(text,uuid),
      hon.read_testing_scorecard(text,uuid,uuid),
      hon.record_testing_scorecard_evaluation(text,uuid,uuid,jsonb,text,uuid,uuid)
    TO hon_runtime;
  END IF;
END $$;


-- Chad CRM follow-up assistant: immutable content proposals only. No direct table,
-- helper, communication queue, or delivery capability.
BEGIN;
DO $$
DECLARE r text; t text; a text; f record;
BEGIN
  FOREACH t IN ARRAY ARRAY['chad_follow_up_invocations','chad_follow_up_drafts'] LOOP
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',a,t); END LOOP;
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
    FOREACH t IN ARRAY ARRAY['chad_follow_up_invocations','chad_follow_up_drafts'] LOOP
      EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r);
      FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a,t,r); END LOOP;
    END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND p.proname IN('guard_chad_follow_up','resolve_chad_follow_up_scope','require_chad_follow_up_actor','chad_follow_up_event','read_chad_follow_up_invocation','list_my_chad_follow_up_invocations','begin_chad_follow_up_request','chad_follow_up_planning_reference','prepare_chad_follow_up_invocation','fail_chad_follow_up_invocation','record_chad_follow_up_result','bind_chad_follow_up_proposal','chad_follow_up_draft_is_current','transition_chad_follow_up_draft') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f.signature,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN GRANT EXECUTE ON FUNCTION hon.resolve_chad_follow_up_scope(text),hon.read_chad_follow_up_invocation(text,uuid),hon.list_my_chad_follow_up_invocations(text),hon.begin_chad_follow_up_request(text,jsonb,uuid),hon.chad_follow_up_planning_reference(text,uuid),hon.prepare_chad_follow_up_invocation(text,uuid,uuid,boolean),hon.fail_chad_follow_up_invocation(text,uuid,text,text),hon.record_chad_follow_up_result(text,uuid,jsonb),hon.bind_chad_follow_up_proposal(text,uuid,uuid),hon.chad_follow_up_draft_is_current(uuid,jsonb),hon.transition_chad_follow_up_draft(uuid,text) TO hon_runtime; END IF;
END $$;
COMMIT;

-- Claire Teaching Assistant: private curriculum-only drafting records. No direct
-- table/column or helper access; only these explicit server boundaries execute.
BEGIN;
DO $$
DECLARE r text; t text; a text; f record;
BEGIN
  FOREACH t IN ARRAY ARRAY['teaching_ai_invocations','teaching_ai_drafts','teaching_studio_ai_drafts'] LOOP
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',a,t);
    END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='hon' AND p.proname IN('teaching_assistant_safe_text','guard_teaching_assistant','resolve_teaching_assistant_scope','require_teaching_assistant_actor','teaching_assistant_event','read_teaching_invocation','list_my_teaching_invocations','list_teaching_assistant_curricula','begin_teaching_request','teaching_planning_reference','prepare_teaching_invocation','fail_teaching_invocation','record_teaching_result','bind_teaching_proposal','teaching_action_is_current','reject_teaching_draft','save_approved_teaching_draft') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
    FOREACH t IN ARRAY ARRAY['teaching_ai_invocations','teaching_ai_drafts','teaching_studio_ai_drafts'] LOOP
      EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r);
      FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP
        EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a,t,r);
      END LOOP;
    END LOOP;
    FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='hon' AND p.proname IN('teaching_assistant_safe_text','guard_teaching_assistant','resolve_teaching_assistant_scope','require_teaching_assistant_actor','teaching_assistant_event','read_teaching_invocation','list_my_teaching_invocations','list_teaching_assistant_curricula','begin_teaching_request','teaching_planning_reference','prepare_teaching_invocation','fail_teaching_invocation','record_teaching_result','bind_teaching_proposal','teaching_action_is_current','reject_teaching_draft','save_approved_teaching_draft') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f.signature,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.resolve_teaching_assistant_scope(text),hon.read_teaching_invocation(text,uuid),hon.list_my_teaching_invocations(text),hon.list_teaching_assistant_curricula(text),hon.begin_teaching_request(text,jsonb,uuid),hon.teaching_planning_reference(text,uuid),hon.prepare_teaching_invocation(text,uuid,uuid,boolean),hon.fail_teaching_invocation(text,uuid,text,text),hon.record_teaching_result(text,uuid,jsonb),hon.bind_teaching_proposal(text,uuid,uuid),hon.teaching_action_is_current(uuid,jsonb),hon.reject_teaching_draft(uuid),hon.save_approved_teaching_draft(text,uuid) TO hon_runtime;
  END IF;
END $$;
COMMIT;

-- Human instructor qualifications: immutable internal evidence only. The runtime
-- receives exactly one scope resolver, one redacted read, and one fixed mutation;
-- private tables, helpers, Action Engine, scheduling, testing, and providers stay denied.
BEGIN;
DO $$
DECLARE r text; t text; a text; f record;
BEGIN
  FOREACH t IN ARRAY ARRAY['instructor_qualifications','instructor_qualification_revisions','instructor_qualification_evidence','instructor_qualification_evidence_reviews','instructor_qualification_requests','instructor_qualification_outbox'] LOOP
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',a,t); END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND p.proname LIKE '%instructor_qualification%' LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature); END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
    FOREACH t IN ARRAY ARRAY['instructor_qualifications','instructor_qualification_revisions','instructor_qualification_evidence','instructor_qualification_evidence_reviews','instructor_qualification_requests','instructor_qualification_outbox'] LOOP
      EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r);
      FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a,t,r); END LOOP;
    END LOOP;
    FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND p.proname LIKE '%instructor_qualification%' LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f.signature,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.resolve_instructor_qualification_scope(text),hon.read_instructor_qualification(text,text,uuid,uuid),hon.mutate_instructor_qualification(text,text,uuid,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
COMMIT;

-- HQ profiles remain function-only. No PUBLIC/runtime table or column ACLs.
REVOKE ALL ON TABLE hon.hq_ai_task_profiles,hon.hq_ai_task_profile_candidates FROM PUBLIC,hon_runtime;
REVOKE ALL ON FUNCTION hon.hq_ai_valid_list(jsonb,text[],integer,integer),
  hon.hq_ai_task_profile_snapshot(uuid),hon.hq_ai_snapshot(),hon.hq_ai_validate_write(text,jsonb),
  hon.hq_ai_safe_text(text,boolean) FROM PUBLIC,hon_runtime;

-- Advanced attendance: fixed function-only commands and exact scoped record reads.
BEGIN;
REVOKE ALL ON TABLE hon.attendance_progression_policies,hon.attendance_policy_requests FROM PUBLIC,hon_runtime;
REVOKE ALL ON FUNCTION hon.default_attendance_categories(),hon.valid_attendance_categories(jsonb),hon.snapshot_attendance_credit() FROM PUBLIC,hon_runtime;
REVOKE ALL ON FUNCTION hon.lock_attendance_actor(text,text),hon.read_attendance_policy(text,uuid),hon.configure_attendance_policy(text,uuid,jsonb,text,uuid,uuid),hon.record_attendance(text,uuid,jsonb,text,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hon.lock_attendance_actor(text,text),hon.read_attendance_policy(text,uuid),hon.configure_attendance_policy(text,uuid,jsonb,text,uuid,uuid),hon.record_attendance(text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
REVOKE ALL ON hon.attendance_records FROM PUBLIC,hon_runtime;
DO $$ DECLARE a text; r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON hon.attendance_records FROM %I',r);
  EXECUTE format('REVOKE ALL ON FUNCTION hon.record_attendance(text,uuid,jsonb,text,uuid,uuid) FROM %I',r);
 END LOOP;
 FOR a IN SELECT attname FROM pg_attribute WHERE attrelid='hon.attendance_records'::regclass AND attnum>0 AND NOT attisdropped LOOP
  EXECUTE format('REVOKE ALL (%I) ON hon.attendance_records FROM PUBLIC,hon_runtime',a);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('anon','authenticated','service_role') LOOP
   EXECUTE format('REVOKE ALL (%I) ON hon.attendance_records FROM %I',a,r);
  END LOOP;
 END LOOP;
END $$;
GRANT SELECT ON hon.attendance_records TO hon_runtime;
COMMIT;

-- Promotion readiness exact grants: no new table or helper authority.
BEGIN;
REVOKE ALL ON FUNCTION hon.read_promotion_readiness(text,uuid,uuid) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.read_promotion_readiness(text,uuid,uuid) FROM %I',r);
 END LOOP;
 GRANT EXECUTE ON FUNCTION hon.read_promotion_readiness(text,uuid,uuid) TO hon_runtime;
END $$;
COMMIT;

-- ClassPass exact grants: direct table/column and helper authority are denied.
BEGIN;
REVOKE ALL ON hon.classpass_products,hon.classpass_passes,hon.classpass_ledger FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.guard_classpass_snapshot(),hon.guard_classpass_booking(),hon.lock_classpass_actor(text,text),hon.read_classpass(text,text,uuid),hon.command_classpass(text,text,uuid,jsonb,text,uuid,uuid) FROM PUBLIC;
DO $$ DECLARE r text; t text; a text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON hon.classpass_products,hon.classpass_passes,hon.classpass_ledger FROM %I',r);
  EXECUTE format('REVOKE ALL ON FUNCTION hon.guard_classpass_snapshot(),hon.guard_classpass_booking(),hon.lock_classpass_actor(text,text),hon.read_classpass(text,text,uuid),hon.command_classpass(text,text,uuid,jsonb,text,uuid,uuid) FROM %I',r);
 END LOOP;
 FOR t IN SELECT unnest(ARRAY['classpass_products','classpass_passes','classpass_ledger']) LOOP
  FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
   EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',a,t);
   FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a,t,r);
   END LOOP;
  END LOOP;
 END LOOP;
 GRANT EXECUTE ON FUNCTION hon.read_classpass(text,text,uuid),hon.command_classpass(text,text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
END $$;
COMMIT;

-- Generic human booking lock: runtime needs EXECUTE, never session UPDATE.
BEGIN;
REVOKE ALL ON FUNCTION hon.lock_class_booking_session(text,uuid),hon.require_classpass_read_actor(text) FROM PUBLIC;
DO $$ DECLARE r text; a text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.lock_class_booking_session(text,uuid),hon.require_classpass_read_actor(text) FROM %I',r);
  EXECUTE format('REVOKE UPDATE ON hon.class_sessions FROM %I',r);
  FOR a IN SELECT attname FROM pg_attribute WHERE attrelid='hon.class_sessions'::regclass AND attnum>0 AND NOT attisdropped LOOP
   EXECUTE format('REVOKE UPDATE (%I) ON hon.class_sessions FROM %I',a,r);
  END LOOP;
 END LOOP;
 REVOKE UPDATE ON hon.class_sessions FROM PUBLIC;
 FOR a IN SELECT attname FROM pg_attribute WHERE attrelid='hon.class_sessions'::regclass AND attnum>0 AND NOT attisdropped LOOP
  EXECUTE format('REVOKE UPDATE (%I) ON hon.class_sessions FROM PUBLIC',a);
 END LOOP;
 GRANT EXECUTE ON FUNCTION hon.lock_class_booking_session(text,uuid) TO hon_runtime;
END $$;
COMMIT;

-- Fixed parent ClassPass read: no direct table or command grants.
REVOKE ALL ON FUNCTION hon.read_parent_classpass_view(text) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.read_parent_classpass_view(text) FROM %I',r);
 END LOOP;
 GRANT EXECUTE ON FUNCTION hon.read_parent_classpass_view(text) TO hon_runtime;
END $$;

-- Kiosk handoff: only fixed functions, never direct table/column authority.
-- Parameter logging is superuser-controlled: no elevated runtime setting grant.
ALTER ROLE hon_runtime SET log_parameter_max_length=0;
ALTER ROLE hon_runtime SET log_parameter_max_length_on_error=0;
DO $$ DECLARE r text; t text; signature text; BEGIN
 FOREACH t IN ARRAY ARRAY['kiosk_terminals','kiosk_terminal_sessions','kiosk_claims','kiosk_handoffs','kiosk_receipts'] LOOP
  EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
   EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r);
  END LOOP;
 END LOOP;
 FOREACH signature IN ARRAY ARRAY['manage_kiosk_terminal(text,text,uuid,uuid,text)','provision_kiosk_claim(text,uuid,uuid,uuid,text)','submit_kiosk_handoff(text,text)','read_kiosk_handoff(text,uuid)','lock_kiosk_actor(text,text)','kiosk_secret_valid(text)','guard_kiosk_transition()'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM PUBLIC',signature);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM %I',signature,r);
  END LOOP;
  IF signature IN('manage_kiosk_terminal(text,text,uuid,uuid,text)','provision_kiosk_claim(text,uuid,uuid,uuid,text)','submit_kiosk_handoff(text,text)','read_kiosk_handoff(text,uuid)') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION hon.%s TO hon_runtime',signature); END IF;
 END LOOP;
END $$;

-- Human retention acknowledgement: exact private function-only boundary.
DO $$ DECLARE r text; t text; f text; a text; BEGIN
 FOREACH t IN ARRAY ARRAY['retention_review_acknowledgements','retention_review_acknowledgement_receipts','retention_review_acknowledgement_outbox','retention_review_acknowledgement_evidence_keys'] LOOP
  EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
   EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r);
  END LOOP;
  FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
   EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',a,t);
   FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a,t,r);
   END LOOP;
  END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['require_retention_acknowledgement_actor(text)','retention_review_evidence_fingerprint(jsonb,timestamptz)','read_retention_review_acknowledgement_evidence(text,uuid)','acknowledge_retention_review_evidence(text,uuid,text,text,timestamptz,uuid,uuid,uuid)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM %I',f,r);
  END LOOP;
 END LOOP;
 GRANT EXECUTE ON FUNCTION hon.read_retention_review_acknowledgement_evidence(text,uuid),hon.acknowledge_retention_review_evidence(text,uuid,text,text,timestamptz,uuid,uuid,uuid) TO hon_runtime;
END $$;

-- HQ-1 platform overview: one aggregate-only fixed projection. No direct
-- tenant-directory, onboarding, HQ provider/profile, work, billing, usage,
-- identity, credential, or client execution privilege is introduced.
DO $$ DECLARE r text; t text; a text; BEGIN
 FOREACH t IN ARRAY ARRAY['organizations','schools','hq_onboarding_requests','hq_ai_provider_connections','hq_ai_task_profiles'] LOOP
  EXECUTE format('REVOKE ALL ON hon.%I FROM hon_runtime,PUBLIC',t);
  FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
   EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM hon_runtime,PUBLIC',a,t);
  END LOOP;
 END LOOP;
 REVOKE ALL ON FUNCTION hon.read_hq_platform_overview(text) FROM PUBLIC,hon_runtime;
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.read_hq_platform_overview(text) FROM %I',r);
  FOREACH t IN ARRAY ARRAY['organizations','schools','hq_onboarding_requests','hq_ai_provider_connections','hq_ai_task_profiles'] LOOP
   EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r);
   FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a,t,r);
   END LOOP;
  END LOOP;
 END LOOP;
 GRANT EXECUTE ON FUNCTION hon.read_hq_platform_overview(text) TO hon_runtime;
END $$;

-- HQ School Management: exactly one selector-free customer-account projection.
-- Source tables stay private; no support, impersonation, provider, payment,
-- action, audit/outbox, or school-level authority is granted by this block.
DO $$ DECLARE r text; t text; a text; BEGIN
 FOREACH t IN ARRAY ARRAY['organizations','schools','organization_entitlements'] LOOP
  EXECUTE format('REVOKE ALL ON hon.%I FROM hon_runtime,PUBLIC CASCADE',t);
  FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
   EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM hon_runtime,PUBLIC CASCADE',a,t);
  END LOOP;
 END LOOP;
 REVOKE ALL ON FUNCTION hon.read_hq_school_directory(text) FROM PUBLIC,hon_runtime;
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.read_hq_school_directory(text) FROM %I',r);
  FOREACH t IN ARRAY ARRAY['organizations','schools','organization_entitlements'] LOOP
    EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r);
   FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a,t,r);
   END LOOP;
  END LOOP;
 END LOOP;
 GRANT EXECUTE ON FUNCTION hon.read_hq_school_directory(text) TO hon_runtime;
END $$;

-- Conventional tenant services read only the current active tier through 0130's
-- fixed no-argument projection. No direct table/column entitlement privileges,
-- client execution, grant option, or runtime ownership/BYPASSRLS are introduced.
DO $$ DECLARE r text; BEGIN
 REVOKE ALL ON FUNCTION hon.read_current_organization_entitlement() FROM PUBLIC,hon_runtime;
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.read_current_organization_entitlement() FROM %I',r);
 END LOOP;
 GRANT EXECUTE ON FUNCTION hon.read_current_organization_entitlement() TO hon_runtime;
END $$;

-- Retention factual attention exact grants: private roots/history/receipts/inert facts only.
DO $$ DECLARE r text; t text; f text; a text; BEGIN
 FOREACH t IN ARRAY ARRAY['retention_attention_alerts','retention_attention_resolutions','retention_attention_record_receipts','retention_attention_resolution_receipts','retention_attention_outbox'] LOOP
  EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
   EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r);
  END LOOP;
  FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
   EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',a,t);
   FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a,t,r);
   END LOOP;
  END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['require_retention_attention_actor(text,text)','retention_attention_codes(jsonb)','retention_attention_projection(uuid,boolean)','read_retention_attention_alerts(text,uuid)','read_retention_attention_evidence(text,uuid)','record_retention_attention_alert(text,uuid,text,text,timestamptz,text,uuid,uuid,uuid)','resolve_retention_attention_alert(text,uuid,uuid,integer,text,uuid,uuid,uuid)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM %I',f,r);
  END LOOP;
 END LOOP;
 GRANT EXECUTE ON FUNCTION hon.read_retention_attention_alerts(text,uuid),hon.read_retention_attention_evidence(text,uuid),hon.record_retention_attention_alert(text,uuid,text,text,timestamptz,text,uuid,uuid,uuid),hon.resolve_retention_attention_alert(text,uuid,uuid,integer,text,uuid,uuid,uuid) TO hon_runtime;
END $$;

-- Curriculum library exact grant reconciliation (no raw table or column grants).
DO $$ DECLARE t text; r text; a record; f text; BEGIN
 FOREACH t IN ARRAY ARRAY['curriculum_resources','curriculum_resource_versions','curriculum_resource_requests','curriculum_resource_facts'] LOOP
  EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
   EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r);
  END LOOP;
  FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
   EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',a.attname,t);
   FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a.attname,t,r);
   END LOOP;
  END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['valid_curriculum_resource_url(text)','guard_curriculum_resource()','lock_curriculum_resource_actor(text)','curriculum_resource_projection(hon.curriculum_resources)','read_staff_curriculum_library(text)','mutate_curriculum_resource(text,text,uuid,jsonb,text,uuid,uuid)','read_parent_curriculum_library(text,uuid)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM %I',f,r);
  END LOOP;
 END LOOP;
 GRANT EXECUTE ON FUNCTION hon.read_staff_curriculum_library(text),hon.mutate_curriculum_resource(text,text,uuid,jsonb,text,uuid,uuid),hon.read_parent_curriculum_library(text,uuid) TO hon_runtime;
END $$;

-- Owner launch exact grant reconciliation (no raw table or column grants).
DO $$ DECLARE t text; r text; a record; f text; BEGIN
 FOREACH t IN ARRAY ARRAY['student_registration_receipts','student_registration_outbox','guardian_child_registration_receipts','guardian_child_registration_outbox'] LOOP
  EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
   EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r);
  END LOOP;
  FOR a IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
   EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',a.attname,t);
   FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',a.attname,t,r);
   END LOOP;
  END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['guard_enrollment_program_identity()','resolve_owner_launch_scope(text)','require_owner_launch_actor(text)','lock_owner_launch_actor(text)','register_owner_launch_student(text,jsonb,text,uuid,uuid)','read_owner_launch(text)','read_owner_launch_saved_students(text)','require_owner_launch_family_actor(text)','register_owner_launch_guardian_child(text,jsonb,text,uuid,uuid)','book_owner_launch_first_class(text,jsonb,text,uuid,uuid)','draft_owner_launch_membership(text,jsonb,text,uuid,uuid)','read_owner_launch_membership_draft(text)','read_owner_launch_first_class_booking_context(text)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role') LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM %I',f,r);
  END LOOP;
 END LOOP;
 GRANT EXECUTE ON FUNCTION hon.resolve_owner_launch_scope(text),hon.register_owner_launch_student(text,jsonb,text,uuid,uuid),hon.read_owner_launch(text),hon.read_owner_launch_saved_students(text),hon.register_owner_launch_guardian_child(text,jsonb,text,uuid,uuid),hon.book_owner_launch_first_class(text,jsonb,text,uuid,uuid),hon.draft_owner_launch_membership(text,jsonb,text,uuid,uuid),hon.read_owner_launch_membership_draft(text),hon.read_owner_launch_first_class_booking_context(text) TO hon_runtime;
END $$;

-- Preserve 0141/0142's existing function-only authority across the blanket
-- function revocation above; no new directory/table capability is introduced.
REVOKE ALL ON FUNCTION hon.resolve_current_staff_reporting_scope(text),hon.read_staff_reporting_schools(text) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.resolve_current_staff_reporting_scope(text),hon.read_staff_reporting_schools(text) FROM %I',r);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION hon.resolve_current_staff_reporting_scope(text),hon.read_staff_reporting_schools(text) TO hon_runtime;

-- CRM-only lead close exact reconciliation:
REVOKE ALL ON TABLE hon.crm_lead_close_requests FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.guard_crm_lead_close_history(), hon.crm_lead_close_has_permission(uuid,uuid,uuid,text),
  hon.resolve_crm_lead_close_scope(text,uuid), hon.require_crm_lead_close_actor(text), hon.guard_crm_lead_close_update(),
  hon.close_crm_lead(text,uuid,jsonb,uuid,uuid,uuid) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role','hon_runtime') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.crm_lead_close_requests FROM %I',r);
    EXECUTE format('REVOKE ALL ON FUNCTION hon.guard_crm_lead_close_history(), hon.crm_lead_close_has_permission(uuid,uuid,uuid,text), hon.resolve_crm_lead_close_scope(text,uuid), hon.require_crm_lead_close_actor(text), hon.guard_crm_lead_close_update(), hon.close_crm_lead(text,uuid,jsonb,uuid,uuid,uuid) FROM %I',r);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.resolve_crm_lead_close_scope(text,uuid), hon.close_crm_lead(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- End CRM-only lead close exact reconciliation.

-- HQ entitlement transition exact reconciliation:
DO $$ DECLARE t text; r text; col text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['organization_entitlements','hq_entitlement_requests','hq_entitlement_audit','hq_entitlement_outbox'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC CASCADE',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I CASCADE',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid = ('hon.'||t)::regclass AND attnum > 0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC CASCADE',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
        EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I CASCADE',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_hq_entitlement_evidence()','hon.require_hq_entitlement_actor(text)',
    'hon.transition_organization_entitlement_from_hq(text,uuid,text,integer,uuid,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.transition_organization_entitlement_from_hq(text,uuid,text,integer,uuid,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- End HQ entitlement transition exact reconciliation.

-- Champions Club foundation exact reconciliation:
DO $$ DECLARE t text; r text; col text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['champions_policies','champions_referral_codes','champions_attributions','champions_attribution_history',
      'champions_requests','champions_audit','champions_outbox'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC CASCADE',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I CASCADE',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid = ('hon.'||t)::regclass AND attnum > 0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC CASCADE',col,t);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_champions_evidence()','hon.guard_champions_records()','hon.champions_refuse_context()',
      'hon.require_champions_hq_actor(text,boolean)','hon.require_champions_school_actor(text,uuid)',
      'hon.champions_claim_request(uuid,uuid,text,text,uuid,uuid)',
      'hon.champions_record(uuid,uuid,text,text,text,uuid,uuid,jsonb,jsonb,jsonb,timestamptz)',
      'hon.champions_fingerprint(text[])','hon.champions_ts(timestamptz)','hon.champions_policy_json(hon.champions_policies)',
      'hon.champions_attribution_json(hon.champions_attributions)','hon.champions_orgs_share_user(uuid,uuid)',
      'hon.issue_champions_referral_code(text,uuid,uuid,uuid,uuid)','hon.read_champions_school_view(text,uuid)',
      'hon.read_champions_program_from_hq(text)','hon.create_champions_policy_draft(text,jsonb,uuid,uuid,uuid)',
      'hon.publish_champions_policy(text,uuid,uuid,uuid,uuid)','hon.capture_champions_attribution(text,jsonb,uuid,uuid,uuid)',
      'hon.decide_champions_attribution(text,uuid,jsonb,uuid,uuid,uuid)','hon.read_champions_attributions_from_hq(text,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.issue_champions_referral_code(text,uuid,uuid,uuid,uuid), hon.read_champions_school_view(text,uuid),
      hon.read_champions_program_from_hq(text), hon.create_champions_policy_draft(text,jsonb,uuid,uuid,uuid),
      hon.publish_champions_policy(text,uuid,uuid,uuid,uuid), hon.capture_champions_attribution(text,jsonb,uuid,uuid,uuid),
      hon.decide_champions_attribution(text,uuid,jsonb,uuid,uuid,uuid), hon.read_champions_attributions_from_hq(text,text)
      TO hon_runtime;
  END IF;
END $$;
-- End Champions Club foundation exact reconciliation.

-- Champions Club reward accounting exact reconciliation:
DO $$ DECLARE t text; r text; col text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['champions_reward_policies','champions_reward_entries','champions_reward_history'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC CASCADE',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I CASCADE',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid = ('hon.'||t)::regclass AND attnum > 0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC CASCADE',col,t);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_champions_rewards()','hon.champions_reward_policy_json(hon.champions_reward_policies)',
      'hon.champions_reward_json(hon.champions_reward_entries)','hon.read_champions_reward_program_from_hq(text)',
      'hon.create_champions_reward_policy_draft(text,jsonb,uuid,uuid,uuid)','hon.publish_champions_reward_policy(text,uuid,uuid,uuid,uuid)',
      'hon.reconcile_champions_rewards(text,uuid,uuid,uuid,uuid)','hon.decide_champions_reward(text,uuid,jsonb,uuid,uuid,uuid)',
      'hon.read_champions_reward_ledger_from_hq(text,text)','hon.read_champions_school_rewards(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_champions_reward_program_from_hq(text), hon.create_champions_reward_policy_draft(text,jsonb,uuid,uuid,uuid),
      hon.publish_champions_reward_policy(text,uuid,uuid,uuid,uuid), hon.reconcile_champions_rewards(text,uuid,uuid,uuid,uuid),
      hon.decide_champions_reward(text,uuid,jsonb,uuid,uuid,uuid), hon.read_champions_reward_ledger_from_hq(text,text),
      hon.read_champions_school_rewards(text,uuid)
      TO hon_runtime;
  END IF;
END $$;
-- End Champions Club reward accounting exact reconciliation.

-- Champions Club leaderboard exact reconciliation:
DO $$ DECLARE t text; r text; col text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['champions_leaderboard_preferences','champions_leaderboard_holds'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC CASCADE',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I CASCADE',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid = ('hon.'||t)::regclass AND attnum > 0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC CASCADE',col,t);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_champions_leaderboard()','hon.champions_period_month(text,text)','hon.champions_standings(date)',
      'hon.champions_milestone_progress(integer)','hon.champions_school_statistics_json(uuid,boolean)',
      'hon.read_champions_leaderboard_from_hq(text,text,text)','hon.read_champions_school_statistics_from_hq(text,uuid)',
      'hon.set_champions_leaderboard_hold(text,jsonb,uuid,uuid,uuid)','hon.read_champions_leaderboard_for_school(text,uuid,text,text)',
      'hon.read_champions_school_statistics(text,uuid)','hon.set_champions_leaderboard_preference(text,uuid,jsonb,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_champions_leaderboard_from_hq(text,text,text), hon.read_champions_school_statistics_from_hq(text,uuid),
      hon.set_champions_leaderboard_hold(text,jsonb,uuid,uuid,uuid), hon.read_champions_leaderboard_for_school(text,uuid,text,text),
      hon.read_champions_school_statistics(text,uuid), hon.set_champions_leaderboard_preference(text,uuid,jsonb,uuid,uuid,uuid)
      TO hon_runtime;
  END IF;
END $$;
-- End Champions Club leaderboard exact reconciliation.

-- Flexible billing accounts (0159): the line-56 baseline revokes every hon
-- function from the runtime, so restore exactly the two fixed direct-human
-- billing-account authority checks the conventional billing-account command
-- calls. No IAM directory table access or other capability is granted.
DO $$ DECLARE r text; BEGIN
  REVOKE ALL ON FUNCTION hon.require_current_direct_human_billing_account_actor(uuid),
    hon.lock_current_direct_human_billing_accounts(uuid) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.require_current_direct_human_billing_account_actor(uuid), hon.lock_current_direct_human_billing_accounts(uuid) FROM %I', r);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.require_current_direct_human_billing_account_actor(uuid),
      hon.lock_current_direct_human_billing_accounts(uuid) TO hon_runtime;
  END IF;
END $$;
-- End flexible billing accounts exact reconciliation.

-- CRM lead registration: preserve no direct conversion-record, directory, or
-- helper capability when this canonical reconciliation is run after migration
-- 0160. The restricted runtime receives exactly one verified-scope resolver
-- and one direct-human fixed command; neither enables enrollment, membership,
-- billing, payment, provider, AI, Action Engine, communication, or automation.
DO $$ DECLARE r text; t text; col text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['crm_lead_registration_conversions'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid = ('hon.' || t)::regclass AND attnum > 0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC', col, t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
        EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I', col, t, r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'guard_crm_lead_registration_history()',
    'crm_lead_registration_has_permission(uuid,uuid,uuid,text)',
    'resolve_crm_lead_registration_scope(text,uuid)',
    'require_crm_lead_registration_actor(text,text)',
    'register_crm_lead_person(text,uuid,jsonb,uuid,uuid,uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.resolve_crm_lead_registration_scope(text,uuid),
      hon.register_crm_lead_person(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- End CRM lead registration exact reconciliation.

-- Adult CRM membership draft exact reconciliation: no new source-table capability.
DO $$ DECLARE r text; col text; f text; BEGIN
  REVOKE ALL ON TABLE hon.crm_adult_membership_draft_sources FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.crm_adult_membership_draft_sources FROM %I',r);
  END LOOP;
  FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.crm_adult_membership_draft_sources'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.crm_adult_membership_draft_sources FROM PUBLIC',col);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.crm_adult_membership_draft_sources FROM %I',col,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_crm_adult_membership_draft_source()','hon.require_crm_adult_membership_actor(text)','hon.crm_adult_membership_relation(uuid)','hon.read_crm_adult_membership_preparation(text,uuid)','hon.read_crm_adult_membership_draft_confirmation(text,uuid)','hon.draft_crm_adult_membership(text,jsonb,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.read_crm_adult_membership_preparation(text,uuid),hon.read_crm_adult_membership_draft_confirmation(text,uuid),hon.draft_crm_adult_membership(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
END $$;
-- End adult CRM membership draft exact reconciliation.

-- CRM lead registration recovery exact reconciliation: one read-only function with runtime EXECUTE; its private current-DRAFT check has none.
DO $$ DECLARE r text; BEGIN
  REVOKE ALL ON FUNCTION hon.crm_adult_membership_draft_is_current(uuid),hon.read_crm_lead_registration_recovery(text,uuid) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.crm_adult_membership_draft_is_current(uuid),hon.read_crm_lead_registration_recovery(text,uuid) FROM %I',r);
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.read_crm_lead_registration_recovery(text,uuid) TO hon_runtime;
END $$;
-- End CRM lead registration recovery exact reconciliation.

-- School membership plan catalog exact reconciliation (0175): private tables, five runtime entry points, private helpers.
DO $$ DECLARE r text; col text; t text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['membership_plans','membership_plan_versions','membership_plan_selections'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
        EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_membership_plan()','hon.guard_membership_plan_version()','hon.guard_membership_plan_selection()',
    'hon.require_membership_plan_manager(text)','hon.membership_plan_validated_terms(jsonb)','hon.membership_plan_version_summary(uuid,integer)',
    'hon.read_school_membership_plan_catalog(text)','hon.create_school_membership_plan(text,jsonb,uuid,uuid,uuid)','hon.revise_school_membership_plan(text,uuid,jsonb,uuid,uuid,uuid)',
    'hon.read_crm_adult_membership_plan_options(text)','hon.draft_crm_adult_membership_from_plan(text,jsonb,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.read_school_membership_plan_catalog(text),hon.create_school_membership_plan(text,jsonb,uuid,uuid,uuid),
    hon.revise_school_membership_plan(text,uuid,jsonb,uuid,uuid,uuid),hon.read_crm_adult_membership_plan_options(text),
    hon.draft_crm_adult_membership_from_plan(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
END $$;
-- End school membership plan catalog exact reconciliation.

-- CRM guardian/child enrollment exact reconciliation (0176): private immutable tables, four runtime entry points, private helpers.
DO $$ DECLARE r text; col text; t text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['crm_guardian_child_enrolled_children','crm_guardian_child_payer_designations','crm_guardian_child_membership_draft_sources'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
        EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_crm_guardian_child_enrollment_history()','hon.capture_crm_guardian_child_registration_child()',
    'hon.require_crm_guardian_child_enrollment_actor(text)','hon.crm_guardian_child_family_relation(uuid)','hon.crm_guardian_child_child_relation(uuid)',
    'hon.crm_guardian_child_current_designation(uuid,uuid,uuid,uuid,uuid)','hon.crm_guardian_child_membership_draft_current(uuid)',
    'hon.read_crm_guardian_child_enrollment(text,uuid)','hon.designate_crm_guardian_child_payer(text,uuid,jsonb,uuid,uuid,uuid)',
    'hon.add_crm_guardian_child_additional_child(text,uuid,jsonb,uuid,uuid,uuid)','hon.draft_crm_guardian_child_membership_from_plan(text,jsonb,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.read_crm_guardian_child_enrollment(text,uuid),hon.designate_crm_guardian_child_payer(text,uuid,jsonb,uuid,uuid,uuid),
    hon.add_crm_guardian_child_additional_child(text,uuid,jsonb,uuid,uuid,uuid),hon.draft_crm_guardian_child_membership_from_plan(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
END $$;
-- End CRM guardian/child enrollment exact reconciliation.

-- Membership activation gate exact reconciliation (0177): no runtime UPDATE/DELETE on memberships, DRAFT-only
-- column INSERT, private immutable evidence tables, three runtime entry points, private helpers.
DO $$ DECLARE r text; col text; t text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['membership_activation_decisions','membership_effective_periods','membership_activation_follow_ups'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
        EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON TABLE hon.memberships FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON TABLE hon.memberships FROM %I',r);
  END LOOP;
  FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.memberships'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE INSERT (%I),UPDATE (%I) ON hon.memberships FROM PUBLIC',col,col);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE INSERT (%I),UPDATE (%I) ON hon.memberships FROM %I',col,col,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_membership_activation_evidence()','hon.guard_membership_state_transition()','hon.membership_local_date(timestamptz,text)',
    'hon.membership_local_day_start(date,text)','hon.membership_effective_status_at(hon.membership_state,timestamptz,timestamptz,timestamptz)',
    'hon.membership_activation_text_ok(text,integer)','hon.membership_activation_date(jsonb)','hon.membership_lifecycle_permission(uuid,uuid,uuid,text)',
    'hon.require_membership_lifecycle_actor(text,text)','hon.evaluate_membership_activation(uuid,boolean,date,date)',
    'hon.preview_school_membership_activation(text,uuid,jsonb)','hon.activate_school_membership(text,uuid,jsonb,text,uuid,uuid)',
    'hon.cancel_school_membership(text,uuid,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  GRANT INSERT (organization_id,school_id,billing_account_id,participant_person_id,plan_code,term_started_at,term_ends_at) ON hon.memberships TO hon_runtime;
  GRANT EXECUTE ON FUNCTION hon.preview_school_membership_activation(text,uuid,jsonb),hon.activate_school_membership(text,uuid,jsonb,text,uuid,uuid),
    hon.cancel_school_membership(text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
END $$;
-- End membership activation gate exact reconciliation.

-- Membership date revisions exact reconciliation (0178): private immutable revision evidence, private helpers,
-- five runtime entry points. The runtime gains no privilege on hon.memberships (0177 D41 option C stands).
DO $$ DECLARE r text; col text; t text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['membership_date_revisions','membership_date_revision_follow_ups'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
        EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_membership_date_revision_insert()','hon.membership_instant_text(timestamptz)',
    'hon.membership_next_anchored_term_end(date,integer,date)','hon.membership_date_revision_retroactive_days(date,date,date,date,date)',
    'hon.membership_current_period(uuid)','hon.membership_reporting_status(hon.membership_state,timestamptz,timestamptz,boolean,timestamptz)',
    'hon.evaluate_membership_date_revision(uuid,text,boolean,date,date)','hon.preview_membership_date_revision(text,uuid,jsonb)',
    'hon.revise_membership_dates(text,uuid,jsonb,text,uuid,uuid)','hon.read_membership_date_history(text,uuid)',
    'hon.read_membership_date_confirmation_queue(text,jsonb)','hon.read_school_membership_status_summary(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.preview_membership_date_revision(text,uuid,jsonb),hon.revise_membership_dates(text,uuid,jsonb,text,uuid,uuid),
    hon.read_membership_date_history(text,uuid),hon.read_membership_date_confirmation_queue(text,jsonb),
    hon.read_school_membership_status_summary(text) TO hon_runtime;
END $$;
-- End membership date revisions exact reconciliation.

-- Champions Club contests exact reconciliation:
DO $$ DECLARE t text; r text; col text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['champions_contests','champions_contest_prizes','champions_contest_schools','champions_contest_pauses',
      'champions_contest_results','champions_contest_winners','champions_contest_history'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC CASCADE',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I CASCADE',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid = ('hon.'||t)::regclass AND attnum > 0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC CASCADE',col,t);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_champions_contests()','hon.champions_contest_counts(uuid,timestamptz)','hon.champions_contest_standings(uuid)',
      'hon.champions_contest_json(hon.champions_contests)','hon.champions_contest_write_config(uuid,jsonb,boolean)',
      'hon.command_champions_contest(text,uuid,jsonb,uuid,uuid,uuid)','hon.read_champions_contests_from_hq(text,text)',
      'hon.read_champions_contest_from_hq(text,uuid)','hon.read_champions_contests_for_school(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.command_champions_contest(text,uuid,jsonb,uuid,uuid,uuid), hon.read_champions_contests_from_hq(text,text),
      hon.read_champions_contest_from_hq(text,uuid), hon.read_champions_contests_for_school(text,uuid)
      TO hon_runtime;
  END IF;
END $$;
-- End Champions Club contests exact reconciliation.

-- Champions Club integration exact reconciliation:
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.champions_reconcile_core(uuid,uuid,timestamptz)','hon.read_champions_overview_from_hq(text)',
      'hon.reconcile_champions_rewards(text,uuid,uuid,uuid,uuid)','hon.decide_champions_attribution(text,uuid,jsonb,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_champions_overview_from_hq(text), hon.reconcile_champions_rewards(text,uuid,uuid,uuid,uuid),
      hon.decide_champions_attribution(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- End Champions Club integration exact reconciliation.

-- HON subscription catalog (B1) exact reconciliation:
DO $$ DECLARE r text; f text; BEGIN
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace AND p.proname ~ 'saas' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_catalog_from_hq(text), hon.create_saas_catalog_draft(text,jsonb,uuid,uuid,uuid),
      hon.publish_saas_catalog(text,uuid,uuid,uuid,uuid), hon.read_saas_founder_reservations_from_hq(text,text),
      hon.reserve_saas_founder_offer(text,jsonb,uuid,uuid,uuid), hon.release_saas_founder_reservation(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_subscriptions_from_hq(text,text), hon.read_saas_organization_subscription_from_hq(text,uuid),
      hon.record_saas_subscription(text,jsonb,uuid,uuid,uuid), hon.command_saas_subscription(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- End HON subscription catalog exact reconciliation.

-- HON invoices and payment evidence (B2) exact reconciliation (supersedes the B1 grant list):
DO $$ DECLARE r text; f text; BEGIN
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace AND p.proname ~ 'saas' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_catalog_from_hq(text), hon.create_saas_catalog_draft(text,jsonb,uuid,uuid,uuid),
      hon.publish_saas_catalog(text,uuid,uuid,uuid,uuid), hon.read_saas_founder_reservations_from_hq(text,text),
      hon.reserve_saas_founder_offer(text,jsonb,uuid,uuid,uuid), hon.release_saas_founder_reservation(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_subscriptions_from_hq(text,text), hon.read_saas_organization_subscription_from_hq(text,uuid),
      hon.record_saas_subscription(text,jsonb,uuid,uuid,uuid), hon.command_saas_subscription(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_invoices_from_hq(text,text), hon.read_saas_invoice_from_hq(text,uuid), hon.read_saas_payment_standing_from_hq(text,uuid),
      hon.create_saas_invoice_draft(text,jsonb,uuid,uuid,uuid), hon.command_saas_invoice(text,uuid,jsonb,uuid,uuid,uuid),
      hon.record_saas_payment_evidence(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- End HON invoices and payment evidence exact reconciliation.

-- HON premium credit accounting (B3) exact reconciliation (supersedes the B1/B2 grant lists):
DO $$ DECLARE r text; f text; BEGIN
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace AND p.proname ~ 'saas' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_catalog_from_hq(text), hon.create_saas_catalog_draft(text,jsonb,uuid,uuid,uuid),
      hon.publish_saas_catalog(text,uuid,uuid,uuid,uuid), hon.read_saas_founder_reservations_from_hq(text,text),
      hon.reserve_saas_founder_offer(text,jsonb,uuid,uuid,uuid), hon.release_saas_founder_reservation(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_subscriptions_from_hq(text,text), hon.read_saas_organization_subscription_from_hq(text,uuid),
      hon.record_saas_subscription(text,jsonb,uuid,uuid,uuid), hon.command_saas_subscription(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_invoices_from_hq(text,text), hon.read_saas_invoice_from_hq(text,uuid), hon.read_saas_payment_standing_from_hq(text,uuid),
      hon.create_saas_invoice_draft(text,jsonb,uuid,uuid,uuid), hon.command_saas_invoice(text,uuid,jsonb,uuid,uuid,uuid),
      hon.record_saas_payment_evidence(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_credit_program_from_hq(text), hon.read_saas_organization_credits_from_hq(text,uuid),
      hon.set_saas_credit_program(text,jsonb,uuid,uuid,uuid), hon.record_saas_provider_cost_evidence(text,jsonb,uuid,uuid,uuid),
      hon.create_saas_pricing_draft(text,jsonb,uuid,uuid,uuid), hon.publish_saas_pricing(text,uuid,uuid,uuid,uuid),
      hon.command_saas_credit_allowance(text,jsonb,uuid,uuid,uuid), hon.read_saas_school_credits(text,uuid),
      hon.estimate_saas_premium_operation(text,uuid,text,integer), hon.reserve_saas_premium_credits(text,uuid,jsonb,uuid,uuid,uuid),
      hon.settle_saas_premium_credits(text,uuid,jsonb,uuid,uuid,uuid), hon.resolve_saas_credit_reservation(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- End HON premium credit accounting exact reconciliation.

-- HON refunds and Champions reward application (B4) exact reconciliation (supersedes the B1-B3 grant lists):
DO $$ DECLARE r text; f text; BEGIN
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace AND p.proname ~ 'saas' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_catalog_from_hq(text), hon.create_saas_catalog_draft(text,jsonb,uuid,uuid,uuid),
      hon.publish_saas_catalog(text,uuid,uuid,uuid,uuid), hon.read_saas_founder_reservations_from_hq(text,text),
      hon.reserve_saas_founder_offer(text,jsonb,uuid,uuid,uuid), hon.release_saas_founder_reservation(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_subscriptions_from_hq(text,text), hon.read_saas_organization_subscription_from_hq(text,uuid),
      hon.record_saas_subscription(text,jsonb,uuid,uuid,uuid), hon.command_saas_subscription(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_invoices_from_hq(text,text), hon.read_saas_invoice_from_hq(text,uuid), hon.read_saas_payment_standing_from_hq(text,uuid),
      hon.create_saas_invoice_draft(text,jsonb,uuid,uuid,uuid), hon.command_saas_invoice(text,uuid,jsonb,uuid,uuid,uuid),
      hon.record_saas_payment_evidence(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_credit_program_from_hq(text), hon.read_saas_organization_credits_from_hq(text,uuid),
      hon.set_saas_credit_program(text,jsonb,uuid,uuid,uuid), hon.record_saas_provider_cost_evidence(text,jsonb,uuid,uuid,uuid),
      hon.create_saas_pricing_draft(text,jsonb,uuid,uuid,uuid), hon.publish_saas_pricing(text,uuid,uuid,uuid,uuid),
      hon.command_saas_credit_allowance(text,jsonb,uuid,uuid,uuid), hon.read_saas_school_credits(text,uuid),
      hon.estimate_saas_premium_operation(text,uuid,text,integer), hon.reserve_saas_premium_credits(text,uuid,jsonb,uuid,uuid,uuid),
      hon.settle_saas_premium_credits(text,uuid,jsonb,uuid,uuid,uuid), hon.resolve_saas_credit_reservation(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_refund_eligibility_from_hq(text,uuid,timestamptz), hon.read_saas_refund_requests_from_hq(text,text),
      hon.read_saas_refund_reserve_from_hq(text), hon.create_saas_refund_request(text,jsonb,uuid,uuid,uuid),
      hon.decide_saas_refund_request(text,uuid,jsonb,uuid,uuid,uuid), hon.read_saas_reward_preview_from_hq(text,uuid),
      hon.read_saas_referral_alerts_from_hq(text,text), hon.set_saas_reward_fulfillment(text,jsonb,uuid,uuid,uuid),
      hon.apply_saas_referral_reward(text,uuid,jsonb,uuid,uuid,uuid), hon.read_saas_credit_application_preview(text,uuid),
      hon.apply_saas_account_credit(text,uuid,jsonb,uuid,uuid,uuid), hon.resolve_saas_referral_alert(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- End HON refunds and Champions reward application exact reconciliation.

-- HON payment provider integration, test mode (B5) exact reconciliation (supersedes the B1-B4 grant lists):
DO $$ DECLARE r text; f text; BEGIN
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace AND p.proname ~ 'saas' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_catalog_from_hq(text), hon.create_saas_catalog_draft(text,jsonb,uuid,uuid,uuid),
      hon.publish_saas_catalog(text,uuid,uuid,uuid,uuid), hon.read_saas_founder_reservations_from_hq(text,text),
      hon.reserve_saas_founder_offer(text,jsonb,uuid,uuid,uuid), hon.release_saas_founder_reservation(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_subscriptions_from_hq(text,text), hon.read_saas_organization_subscription_from_hq(text,uuid),
      hon.record_saas_subscription(text,jsonb,uuid,uuid,uuid), hon.command_saas_subscription(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_invoices_from_hq(text,text), hon.read_saas_invoice_from_hq(text,uuid), hon.read_saas_payment_standing_from_hq(text,uuid),
      hon.create_saas_invoice_draft(text,jsonb,uuid,uuid,uuid), hon.command_saas_invoice(text,uuid,jsonb,uuid,uuid,uuid),
      hon.record_saas_payment_evidence(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_credit_program_from_hq(text), hon.read_saas_organization_credits_from_hq(text,uuid),
      hon.set_saas_credit_program(text,jsonb,uuid,uuid,uuid), hon.record_saas_provider_cost_evidence(text,jsonb,uuid,uuid,uuid),
      hon.create_saas_pricing_draft(text,jsonb,uuid,uuid,uuid), hon.publish_saas_pricing(text,uuid,uuid,uuid,uuid),
      hon.command_saas_credit_allowance(text,jsonb,uuid,uuid,uuid), hon.read_saas_school_credits(text,uuid),
      hon.estimate_saas_premium_operation(text,uuid,text,integer), hon.reserve_saas_premium_credits(text,uuid,jsonb,uuid,uuid,uuid),
      hon.settle_saas_premium_credits(text,uuid,jsonb,uuid,uuid,uuid), hon.resolve_saas_credit_reservation(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_refund_eligibility_from_hq(text,uuid,timestamptz), hon.read_saas_refund_requests_from_hq(text,text),
      hon.read_saas_refund_reserve_from_hq(text), hon.create_saas_refund_request(text,jsonb,uuid,uuid,uuid),
      hon.decide_saas_refund_request(text,uuid,jsonb,uuid,uuid,uuid), hon.read_saas_reward_preview_from_hq(text,uuid),
      hon.read_saas_referral_alerts_from_hq(text,text), hon.set_saas_reward_fulfillment(text,jsonb,uuid,uuid,uuid),
      hon.apply_saas_referral_reward(text,uuid,jsonb,uuid,uuid,uuid), hon.read_saas_credit_application_preview(text,uuid),
      hon.apply_saas_account_credit(text,uuid,jsonb,uuid,uuid,uuid), hon.resolve_saas_referral_alert(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_payments_from_hq(text), hon.read_saas_school_plan_options(text,uuid), hon.set_saas_payment_program(text,jsonb,uuid,uuid,uuid),
      hon.create_saas_checkout_from_school(text,uuid,jsonb,uuid,uuid,uuid), hon.create_saas_checkout_from_hq(text,jsonb,uuid,uuid,uuid),
      hon.attach_saas_checkout_session(text,uuid,jsonb,uuid,uuid,uuid), hon.cancel_saas_checkout(text,uuid,jsonb,uuid,uuid,uuid),
      hon.sweep_saas_checkouts(text,uuid,uuid,uuid), hon.ingest_saas_provider_event(jsonb,text) TO hon_runtime;
  END IF;
END $$;
-- End HON payment provider integration exact reconciliation.

-- HON school billing reads and paid-access foundation (B5.1) exact reconciliation (supersedes the B1-B5 grant lists):
DO $$ DECLARE r text; f text; BEGIN
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace AND p.proname ~ 'saas' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_catalog_from_hq(text), hon.create_saas_catalog_draft(text,jsonb,uuid,uuid,uuid),
      hon.publish_saas_catalog(text,uuid,uuid,uuid,uuid), hon.read_saas_founder_reservations_from_hq(text,text),
      hon.reserve_saas_founder_offer(text,jsonb,uuid,uuid,uuid), hon.release_saas_founder_reservation(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_subscriptions_from_hq(text,text), hon.read_saas_organization_subscription_from_hq(text,uuid),
      hon.record_saas_subscription(text,jsonb,uuid,uuid,uuid), hon.command_saas_subscription(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_invoices_from_hq(text,text), hon.read_saas_invoice_from_hq(text,uuid), hon.read_saas_payment_standing_from_hq(text,uuid),
      hon.create_saas_invoice_draft(text,jsonb,uuid,uuid,uuid), hon.command_saas_invoice(text,uuid,jsonb,uuid,uuid,uuid),
      hon.record_saas_payment_evidence(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_credit_program_from_hq(text), hon.read_saas_organization_credits_from_hq(text,uuid),
      hon.set_saas_credit_program(text,jsonb,uuid,uuid,uuid), hon.record_saas_provider_cost_evidence(text,jsonb,uuid,uuid,uuid),
      hon.create_saas_pricing_draft(text,jsonb,uuid,uuid,uuid), hon.publish_saas_pricing(text,uuid,uuid,uuid,uuid),
      hon.command_saas_credit_allowance(text,jsonb,uuid,uuid,uuid), hon.read_saas_school_credits(text,uuid),
      hon.estimate_saas_premium_operation(text,uuid,text,integer), hon.reserve_saas_premium_credits(text,uuid,jsonb,uuid,uuid,uuid),
      hon.settle_saas_premium_credits(text,uuid,jsonb,uuid,uuid,uuid), hon.resolve_saas_credit_reservation(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_refund_eligibility_from_hq(text,uuid,timestamptz), hon.read_saas_refund_requests_from_hq(text,text),
      hon.read_saas_refund_reserve_from_hq(text), hon.create_saas_refund_request(text,jsonb,uuid,uuid,uuid),
      hon.decide_saas_refund_request(text,uuid,jsonb,uuid,uuid,uuid), hon.read_saas_reward_preview_from_hq(text,uuid),
      hon.read_saas_referral_alerts_from_hq(text,text), hon.set_saas_reward_fulfillment(text,jsonb,uuid,uuid,uuid),
      hon.apply_saas_referral_reward(text,uuid,jsonb,uuid,uuid,uuid), hon.read_saas_credit_application_preview(text,uuid),
      hon.apply_saas_account_credit(text,uuid,jsonb,uuid,uuid,uuid), hon.resolve_saas_referral_alert(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_payments_from_hq(text), hon.read_saas_school_plan_options(text,uuid), hon.set_saas_payment_program(text,jsonb,uuid,uuid,uuid),
      hon.create_saas_checkout_from_school(text,uuid,jsonb,uuid,uuid,uuid), hon.create_saas_checkout_from_hq(text,jsonb,uuid,uuid,uuid),
      hon.attach_saas_checkout_session(text,uuid,jsonb,uuid,uuid,uuid), hon.cancel_saas_checkout(text,uuid,jsonb,uuid,uuid,uuid),
      hon.sweep_saas_checkouts(text,uuid,uuid,uuid), hon.ingest_saas_provider_event(jsonb,text),
      hon.read_saas_school_invoices(text,uuid,text,text,timestamptz,uuid,integer), hon.read_saas_school_invoice(text,uuid,uuid),
      hon.read_saas_school_billing_account(text,uuid), hon.read_saas_access_readiness_from_hq(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- End HON school billing reads exact reconciliation.

-- Interface language persistence (0171) exact reconciliation.
DO $$ DECLARE r text; f text; BEGIN
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace AND p.proname ~ 'language' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_my_language_preference(text,uuid), hon.set_my_language_preference(text,jsonb,uuid,uuid,uuid),
      hon.read_school_language_default(text,uuid), hon.set_school_language_default(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- End interface language persistence exact reconciliation.

-- HON paid-access B6A first-payment activation (0172) exact reconciliation (supersedes the B5.1 grant list):
DO $$ DECLARE r text; f text; BEGIN
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace AND p.proname ~ 'saas' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_catalog_from_hq(text), hon.create_saas_catalog_draft(text,jsonb,uuid,uuid,uuid),
      hon.publish_saas_catalog(text,uuid,uuid,uuid,uuid), hon.read_saas_founder_reservations_from_hq(text,text),
      hon.reserve_saas_founder_offer(text,jsonb,uuid,uuid,uuid), hon.release_saas_founder_reservation(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_subscriptions_from_hq(text,text), hon.read_saas_organization_subscription_from_hq(text,uuid),
      hon.record_saas_subscription(text,jsonb,uuid,uuid,uuid), hon.command_saas_subscription(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_invoices_from_hq(text,text), hon.read_saas_invoice_from_hq(text,uuid), hon.read_saas_payment_standing_from_hq(text,uuid),
      hon.create_saas_invoice_draft(text,jsonb,uuid,uuid,uuid), hon.command_saas_invoice(text,uuid,jsonb,uuid,uuid,uuid),
      hon.record_saas_payment_evidence(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_credit_program_from_hq(text), hon.read_saas_organization_credits_from_hq(text,uuid),
      hon.set_saas_credit_program(text,jsonb,uuid,uuid,uuid), hon.record_saas_provider_cost_evidence(text,jsonb,uuid,uuid,uuid),
      hon.create_saas_pricing_draft(text,jsonb,uuid,uuid,uuid), hon.publish_saas_pricing(text,uuid,uuid,uuid,uuid),
      hon.command_saas_credit_allowance(text,jsonb,uuid,uuid,uuid), hon.read_saas_school_credits(text,uuid),
      hon.estimate_saas_premium_operation(text,uuid,text,integer), hon.reserve_saas_premium_credits(text,uuid,jsonb,uuid,uuid,uuid),
      hon.settle_saas_premium_credits(text,uuid,jsonb,uuid,uuid,uuid), hon.resolve_saas_credit_reservation(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_refund_eligibility_from_hq(text,uuid,timestamptz), hon.read_saas_refund_requests_from_hq(text,text),
      hon.read_saas_refund_reserve_from_hq(text), hon.create_saas_refund_request(text,jsonb,uuid,uuid,uuid),
      hon.decide_saas_refund_request(text,uuid,jsonb,uuid,uuid,uuid), hon.read_saas_reward_preview_from_hq(text,uuid),
      hon.read_saas_referral_alerts_from_hq(text,text), hon.set_saas_reward_fulfillment(text,jsonb,uuid,uuid,uuid),
      hon.apply_saas_referral_reward(text,uuid,jsonb,uuid,uuid,uuid), hon.read_saas_credit_application_preview(text,uuid),
      hon.apply_saas_account_credit(text,uuid,jsonb,uuid,uuid,uuid), hon.resolve_saas_referral_alert(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_payments_from_hq(text), hon.read_saas_school_plan_options(text,uuid), hon.set_saas_payment_program(text,jsonb,uuid,uuid,uuid),
      hon.create_saas_checkout_from_school(text,uuid,jsonb,uuid,uuid,uuid), hon.create_saas_checkout_from_hq(text,jsonb,uuid,uuid,uuid),
      hon.attach_saas_checkout_session(text,uuid,jsonb,uuid,uuid,uuid), hon.cancel_saas_checkout(text,uuid,jsonb,uuid,uuid,uuid),
      hon.sweep_saas_checkouts(text,uuid,uuid,uuid), hon.ingest_saas_provider_event(jsonb,text),
      hon.read_saas_school_invoices(text,uuid,text,text,timestamptz,uuid,integer), hon.read_saas_school_invoice(text,uuid,uuid),
      hon.read_saas_school_billing_account(text,uuid), hon.read_saas_access_readiness_from_hq(text,uuid),
      hon.read_saas_organization_access_from_hq(text,uuid), hon.place_saas_organization_awaiting_payment(text,uuid,jsonb,uuid,uuid,uuid),
      hon.retry_saas_first_payment_activation(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- End HON paid-access B6A exact reconciliation.

-- HON OS commercial offers (0181) exact reconciliation: three private deny-all tables, private helpers and eight runtime
-- entry points (HQ offer management reads and owner commands, and the school purchaser discovery read).
DO $$ DECLARE t text; r text; col text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['saas_offer_sets','saas_offer_set_offers','saas_offer_sales_stops'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
        EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_saas_offer_sets()','hon.guard_saas_offer_set_offers()','hon.saas_hon_os_product_json()',
      'hon.saas_offer_json(hon.saas_offer_set_offers)','hon.saas_offer_set_json(uuid)','hon.saas_offer_set_preview(uuid)',
      'hon.saas_offer_set_content_valid(jsonb)','hon.saas_offer_set_write_content(uuid,jsonb)','hon.saas_offer_owner(text)',
      'hon.saas_offer_input_capabilities(jsonb)','hon.read_saas_offer_management_from_hq(text)','hon.read_saas_offer_set_from_hq(text,uuid)',
      'hon.create_saas_offer_set_draft(text,jsonb,uuid,uuid,uuid)','hon.revise_saas_offer_set_draft(text,uuid,jsonb,uuid,uuid,uuid)',
      'hon.discard_saas_offer_set_draft(text,uuid,jsonb,uuid,uuid,uuid)','hon.publish_saas_offer_set(text,uuid,jsonb,uuid,uuid,uuid)',
      'hon.stop_saas_offer_sales(text,uuid,jsonb,uuid,uuid,uuid)','hon.read_saas_hon_os_offers_for_school(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_offer_management_from_hq(text), hon.read_saas_offer_set_from_hq(text,uuid),
      hon.create_saas_offer_set_draft(text,jsonb,uuid,uuid,uuid), hon.revise_saas_offer_set_draft(text,uuid,jsonb,uuid,uuid,uuid),
      hon.discard_saas_offer_set_draft(text,uuid,jsonb,uuid,uuid,uuid), hon.publish_saas_offer_set(text,uuid,jsonb,uuid,uuid,uuid),
      hon.stop_saas_offer_sales(text,uuid,jsonb,uuid,uuid,uuid), hon.read_saas_hon_os_offers_for_school(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- End HON OS commercial offers exact reconciliation.

-- HON OS purchase binding (0182) exact reconciliation: private purchase helpers and one runtime entry point (the school
-- purchaser's test-mode HON OS checkout). The purchase columns live in already private deny-all tables.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.saas_hon_os_billing_interval(text)','hon.saas_hon_os_recurring(hon.saas_offer_set_offers)',
      'hon.saas_hon_os_offer_on_sale(hon.saas_offer_set_offers,timestamptz)','hon.saas_hon_os_accepted_offer(hon.saas_offer_set_offers)',
      'hon.saas_hon_os_digest(jsonb)','hon.saas_hon_os_offer_usage(uuid,timestamptz,uuid)','hon.saas_hon_os_founder_usage(timestamptz,uuid)',
      'hon.saas_hon_os_refusal(uuid,hon.saas_offer_set_offers,timestamptz)','hon.saas_open_hon_os_checkout(uuid,uuid,uuid,uuid,timestamptz)',
      'hon.saas_hon_os_purchase_json(hon.saas_checkout_sessions)','hon.create_saas_hon_os_checkout_from_school(text,uuid,jsonb,uuid,uuid,uuid)',
      'hon.saas_activate_hon_os_checkout(uuid,jsonb,timestamptz)','hon.saas_planned_monthly_credits(hon.saas_subscriptions)',
      'hon.saas_refund_window_hours(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.create_saas_hon_os_checkout_from_school(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- End HON OS purchase binding exact reconciliation.

-- HON OS new-school onboarding (0183) exact reconciliation: the registration initializer and the HON OS activation core
-- are private (no runtime role may execute them). Replaced functions keep their existing grants.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.initialize_saas_hon_os_school_account(text,jsonb,uuid,uuid,uuid)',
      'hon.saas_activate_hon_os_checkout_core(uuid,jsonb,timestamptz,boolean)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
END $$;
-- End HON OS new-school onboarding exact reconciliation.

-- HON OS-only new sales (0184, owner decision D8) exact reconciliation: the pinned new-sales policy is a private deny-all
-- table, and its read helper and the legacy new-sale guard are private. Replaced functions keep their existing grants.
DO $$ DECLARE r text; col text; f text; BEGIN
  ALTER TABLE hon.saas_new_sales_policy ENABLE ROW LEVEL SECURITY;
  ALTER TABLE hon.saas_new_sales_policy FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.saas_new_sales_policy FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.saas_new_sales_policy FROM %I',r);
  END LOOP;
  FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.saas_new_sales_policy'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.saas_new_sales_policy FROM PUBLIC',col);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.saas_new_sales_policy FROM %I',col,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.saas_legacy_new_sales_open()','hon.guard_saas_legacy_new_sale()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
END $$;
-- End HON OS-only new sales exact reconciliation.

-- Secure HQ school provisioning (0185, owner decision D9) exact reconciliation: the HQ-owner access exception table is a
-- private deny-all table; its guards and helpers are private; only the four HQ commands and read are runtime-callable.
-- Replaced functions (provisioning, the HQ tier transition, HON OS refusal and offers read, B6A place-awaiting and the
-- Champions contest counts) keep their existing grants; the awaiting-state exception guard is private.
DO $$ DECLARE r text; col text; f text; BEGIN
  ALTER TABLE hon.saas_access_exceptions ENABLE ROW LEVEL SECURITY;
  ALTER TABLE hon.saas_access_exceptions FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.saas_access_exceptions FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.saas_access_exceptions FROM %I',r);
  END LOOP;
  FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.saas_access_exceptions'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.saas_access_exceptions FROM PUBLIC',col);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.saas_access_exceptions FROM %I',col,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_saas_access_exceptions()','hon.guard_saas_access_exception_grant()','hon.guard_saas_access_state_exception()',
    'hon.saas_access_exception_live(uuid)',
    'hon.saas_access_exception_json(hon.saas_access_exceptions)','hon.saas_end_access_exception(uuid,text,text,uuid,timestamp with time zone)',
    'hon.grant_saas_access_exception(text,uuid,jsonb,uuid,uuid,uuid)','hon.revoke_saas_access_exception(text,uuid,jsonb,uuid,uuid,uuid)',
    'hon.close_expired_saas_access_exceptions(text,uuid,uuid,uuid)','hon.read_saas_access_exceptions_from_hq(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.grant_saas_access_exception(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  GRANT EXECUTE ON FUNCTION hon.revoke_saas_access_exception(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  GRANT EXECUTE ON FUNCTION hon.close_expired_saas_access_exceptions(text,uuid,uuid,uuid) TO hon_runtime;
  GRANT EXECUTE ON FUNCTION hon.read_saas_access_exceptions_from_hq(text,uuid) TO hon_runtime;
END $$;
-- End secure HQ school provisioning exact reconciliation.

-- D10 exception-only policy: exact private-table/function privilege reconciliation.
DO $$ DECLARE r text; c text; f text; BEGIN
  ALTER TABLE hon.saas_exception_policy_decisions ENABLE ROW LEVEL SECURITY;
  ALTER TABLE hon.saas_exception_policy_decisions FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.saas_exception_policy_decisions FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.saas_exception_policy_decisions FROM %I',r);
  END LOOP;
  FOR c IN SELECT attname FROM pg_attribute WHERE attrelid='hon.saas_exception_policy_decisions'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.saas_exception_policy_decisions FROM PUBLIC',c);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.saas_exception_policy_decisions FROM %I',c,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_saas_exception_policy_decision()','hon.verify_saas_exception_policy_evidence()','hon.verify_saas_exception_policy_binding()','hon.saas_exception_policy_json(hon.saas_exception_policy_decisions)','hon.saas_require_exception_policy()','hon.decide_saas_exception_policy(text,jsonb,uuid,uuid,uuid)','hon.read_saas_exception_policy(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.decide_saas_exception_policy(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_saas_exception_policy(text) TO hon_runtime;
  END IF;
END $$;

-- D11-A customer trial governance: metadata only; no activation endpoint.

-- Exact private table/column/function ACLs. No public/signup/activation or issuance function exists.
DO $$ DECLARE r text;t text;c text;f text;BEGIN
 FOREACH t IN ARRAY ARRAY['saas_trial_program','saas_trial_policy_versions','saas_trial_policy_decisions','saas_trial_campaign_versions','saas_trial_publications'] LOOP
  EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r);END LOOP;
  FOR c IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
   EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',c,t);
   FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',c,t,r);END LOOP;
  END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['hon.saas_trial_keys(jsonb,text[])','hon.saas_trial_uint(jsonb,bigint,bigint)','hon.saas_trial_choices(jsonb,jsonb)','hon.saas_trial_timestamp(jsonb)','hon.saas_trial_policy_valid(jsonb)','hon.saas_trial_campaign_valid(jsonb)','hon.saas_trial_policy_json(hon.saas_trial_policy_versions)','hon.saas_trial_decision_json(hon.saas_trial_policy_decisions)','hon.saas_trial_campaign_json(hon.saas_trial_campaign_versions)','hon.saas_trial_publication_json(hon.saas_trial_publications)','hon.saas_trial_begin(text,uuid,text,jsonb,uuid,uuid)','hon.saas_trial_preview(uuid)','hon.propose_saas_trial_policy(text,jsonb,uuid,uuid,uuid)','hon.decide_saas_trial_policy(text,jsonb,uuid,uuid,uuid)','hon.draft_saas_trial_campaign(text,jsonb,uuid,uuid,uuid)','hon.publish_saas_trial_campaign(text,uuid,jsonb,uuid,uuid,uuid)','hon.withdraw_saas_trial_campaign(text,uuid,jsonb,uuid,uuid,uuid)','hon.guard_saas_trial_insert()','hon.verify_saas_trial_evidence()','hon.read_saas_trial_governance(text)','hon.read_saas_trial_campaign(text,uuid)','hon.preview_saas_trial_publication(text,uuid)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);END LOOP;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
 GRANT EXECUTE ON FUNCTION hon.propose_saas_trial_policy(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
 GRANT EXECUTE ON FUNCTION hon.decide_saas_trial_policy(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
 GRANT EXECUTE ON FUNCTION hon.draft_saas_trial_campaign(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
 GRANT EXECUTE ON FUNCTION hon.publish_saas_trial_campaign(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
 GRANT EXECUTE ON FUNCTION hon.withdraw_saas_trial_campaign(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
 GRANT EXECUTE ON FUNCTION hon.read_saas_trial_governance(text) TO hon_runtime;
 GRANT EXECUTE ON FUNCTION hon.read_saas_trial_campaign(text,uuid) TO hon_runtime;
 GRANT EXECUTE ON FUNCTION hon.preview_saas_trial_publication(text,uuid) TO hon_runtime;
 END IF;
END $$;

-- Commercial A2 exact private-table/function reconciliation (0188). No provider or activation authority.
DO $$ DECLARE r text;t text;c text;f text;BEGIN
 FOREACH t IN ARRAY ARRAY['saas_price_schedules','saas_price_acceptances'] LOOP
  EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  FOR c IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
   EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',c,t);
   FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',c,t,r); END LOOP;
  END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['hon.saas_price_usd(integer)','hon.saas_price_content(uuid,uuid)',
  'hon.saas_price_schedule_json(hon.saas_price_schedules)','hon.saas_price_acceptance_json(hon.saas_price_acceptances)',
  'hon.saas_price_lock_authority()','hon.record_saas_price_schedule(text,jsonb,uuid,uuid,uuid)',
  'hon.saas_price_acceptance_preview(uuid,uuid,uuid)','hon.preview_saas_price_acceptance(text,uuid,uuid)',
  'hon.accept_saas_price_schedule(text,uuid,jsonb,uuid,uuid,uuid)','hon.read_saas_price_schedule(text,uuid)',
  'hon.read_saas_price_acceptance(text,uuid,uuid)','hon.guard_saas_price_insert()','hon.verify_saas_price_evidence()',
  'hon.guard_saas_price_provider_boundary()'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
  GRANT EXECUTE ON FUNCTION hon.record_saas_price_schedule(text,jsonb,uuid,uuid,uuid),hon.preview_saas_price_acceptance(text,uuid,uuid),
   hon.accept_saas_price_schedule(text,uuid,jsonb,uuid,uuid,uuid),hon.read_saas_price_schedule(text,uuid),hon.read_saas_price_acceptance(text,uuid,uuid) TO hon_runtime;
 END IF;
END $$;

-- Commercial B1 0189 private intent only. Never provider or payment authority.
DO $$ DECLARE r text;c text;f text; BEGIN
 REVOKE ALL ON TABLE hon.saas_subscription_generations FROM PUBLIC;
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.saas_subscription_generations FROM %I',r); END LOOP;
 FOR c IN SELECT attname FROM pg_attribute WHERE attrelid='hon.saas_subscription_generations'::regclass AND attnum>0 AND NOT attisdropped LOOP
  EXECUTE format('REVOKE ALL (%I) ON hon.saas_subscription_generations FROM PUBLIC',c);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.saas_subscription_generations FROM %I',c,r); END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['hon.saas_generation_lock_authority()','hon.saas_generation_content(uuid,uuid)','hon.saas_generation_json(hon.saas_subscription_generations)',
  'hon.saas_generation_available(uuid)','hon.record_saas_subscription_generation(text,uuid,jsonb,uuid,uuid,uuid)',
  'hon.read_saas_subscription_generation(text,uuid,uuid)','hon.read_saas_subscription_generation_from_hq(text,uuid)',
  'hon.guard_saas_generation_insert()','hon.verify_saas_generation_evidence()'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
  GRANT EXECUTE ON FUNCTION hon.record_saas_subscription_generation(text,uuid,jsonb,uuid,uuid,uuid),
   hon.read_saas_subscription_generation(text,uuid,uuid),hon.read_saas_subscription_generation_from_hq(text,uuid) TO hon_runtime;
 END IF;
END $$;


-- A2P-1 read-only preparation scope (0190): no new table or provider grants.
DO $$ DECLARE r text; BEGIN
 IF to_regprocedure('hon.read_a2p_preparation_scope(text)') IS NULL THEN RAISE EXCEPTION 'Apply A2P-1 migration 0190 first'; END IF;
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','hon_outbox_worker','hon_runtime'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON FUNCTION hon.read_a2p_preparation_scope(text) FROM %I',r); END IF;
 END LOOP;
 REVOKE ALL ON FUNCTION hon.read_a2p_preparation_scope(text) FROM PUBLIC;
 GRANT EXECUTE ON FUNCTION hon.read_a2p_preparation_scope(text) TO hon_runtime;
END $$;

-- P0-1 0191 private school account custody and fixed function grants.
DO $$ DECLARE t text; r text; f text; c text; BEGIN
  FOREACH t IN ARRAY ARRAY['school_owner_invitations','school_account_requests','school_account_events'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
    FOR c IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',c,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',c,t,r); END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['guard_school_account_evidence()','guard_school_owner_invitation()','lock_school_account_authority()',
    'check_school_owner_acceptance(text,text,jsonb,uuid)',
    'school_invitation_json(hon.school_owner_invitations)','school_account_result(hon.school_owner_invitations)',
    'school_account_record(text,uuid,text,uuid,text,jsonb)','manage_school_owner_invitation(text,text,jsonb,uuid)',
    'accept_school_owner_invitation(text,text,jsonb,uuid)','read_school_owner_invitations(text,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.manage_school_owner_invitation(text,text,jsonb,uuid),hon.accept_school_owner_invitation(text,text,jsonb,uuid),hon.read_school_owner_invitations(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0192 owner CRM suspension policy: verified-owner read-only authority and the in-app access standing read are the
-- only runtime entry points; the window helper stays private. Earlier saas blocks revoke every saas function, so the
-- standing read is re-granted here.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['crm_owner_read_only_window(uuid)','authorize_crm_owner_read_only(text,uuid,text,uuid,uuid)',
    'read_saas_school_access_standing(text,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.authorize_crm_owner_read_only(text,uuid,text,uuid,uuid), hon.read_saas_school_access_standing(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0147 current-school Class Sessions read: the blanket function revoke near the top of this script removes 0147's
-- EXECUTE grant, so re-grant exactly that one named SECURITY DEFINER projection. Its private authority helper, PUBLIC
-- and client roles stay revoked. No table, column, helper or grant-option privilege is added here.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['require_current_school_class_sessions_read_actor(text)','read_current_school_class_sessions(text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_current_school_class_sessions(text) TO hon_runtime;
  END IF;
END $$;

-- S4-a 0193 durable AI usage evidence: evidence-only actor stays internal; payload read and hold are fixed runtime boundaries.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['ai_evidence_actor(text)','read_marketing_result_payload(text,uuid)','hold_marketing_result(text,uuid)',
    'read_teaching_result_payload(text,uuid)','hold_teaching_result(text,uuid)',
    'read_chad_follow_up_result_payload(text,uuid)','hold_chad_follow_up_result(text,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_marketing_result_payload(text,uuid),hon.hold_marketing_result(text,uuid),
      hon.read_teaching_result_payload(text,uuid),hon.hold_teaching_result(text,uuid),
      hon.read_chad_follow_up_result_payload(text,uuid),hon.hold_chad_follow_up_result(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- S4-b 0194 organization agent budget: window, ceiling, committed sum, lock and reserve guard stay internal (no runtime grant).
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['ai_spend_window(uuid,timestamptz)','ai_org_ceiling(uuid,timestamptz)','ai_org_committed_credits(uuid,timestamptz)',
    'ai_budget_lock(uuid)','ai_spend_reserve_guard()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
END $$;

-- S4-c 0195 AI access decision: decision, hooks and guards stay internal; only the HQ pause command and read are runtime boundaries.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['guard_ai_spend_pauses()','guard_ai_spend_pause_commands()','ai_promotional_access(uuid,timestamptz,text)','ai_trial_funding_available(uuid,timestamptz,text)',
    'ai_access_state_decision(text,boolean,boolean)','ai_spend_allowed(uuid,timestamptz,text)','ai_spend_start_guard()','ai_spend_b3_guard()',
    'command_ai_spend_pause(text,jsonb,uuid)','read_ai_spend_pauses_from_hq(text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.ai_spend_pauses FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON TABLE hon.ai_spend_pauses FROM '||quote_ident(r); END LOOP;
  REVOKE ALL ON TABLE hon.ai_spend_pause_commands FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON TABLE hon.ai_spend_pause_commands FROM '||quote_ident(r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.command_ai_spend_pause(text,jsonb,uuid), hon.read_ai_spend_pauses_from_hq(text) TO hon_runtime;
  END IF;
END $$;

-- S4-d 0196 UNKNOWN resolution: counting and validation stay internal; only the HQ resolve command and queue read are runtime boundaries.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['ai_sending_stale_after()','ai_hold_counts(text,timestamptz,tstzrange,timestamptz)','ai_org_committed_credits(uuid,timestamptz)',
    'guard_ai_unknown_resolutions()','ai_unknown_receipt(hon.ai_unknown_resolutions,boolean)','ai_unknown_validate(text,jsonb)',
    'resolve_ai_unknown_invocation(text,text,uuid,jsonb,uuid,uuid,uuid)','read_ai_unknown_invocations_from_hq(text)',
    'ai_stamp_hold_origin()','ai_late_expense_receipt(hon.ai_late_provider_expenses,boolean)','record_ai_late_provider_expense(text,text,uuid,jsonb,uuid,uuid,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.ai_unknown_resolutions FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON TABLE hon.ai_unknown_resolutions FROM '||quote_ident(r); END LOOP;
  REVOKE ALL ON TABLE hon.ai_late_provider_expenses FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON TABLE hon.ai_late_provider_expenses FROM '||quote_ident(r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.resolve_ai_unknown_invocation(text,text,uuid,jsonb,uuid,uuid,uuid), hon.read_ai_unknown_invocations_from_hq(text),
      hon.record_ai_late_provider_expense(text,text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- S4-e 0197 HQ per-school AI usage: the HQ read is the only runtime boundary (it reads the ledger as definer).
DO $$ DECLARE r text; BEGIN
  REVOKE ALL ON FUNCTION hon.read_ai_school_usage_from_hq(text,timestamptz,timestamptz) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.read_ai_school_usage_from_hq(text,timestamptz,timestamptz) FROM '||quote_ident(r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_ai_school_usage_from_hq(text,timestamptz,timestamptz) TO hon_runtime;
  END IF;
END $$;

-- AI-R1 0198 AI team readiness: the route helper stays internal; only the tenant readiness read is a runtime boundary.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['ai_team_route(uuid,uuid,bigint,bigint)','ai_team_org_budget_authority(uuid,uuid)','read_ai_team_readiness(text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_ai_team_readiness(text) TO hon_runtime;
  END IF;
END $$;

-- C1 0199 HON conversation delegation: conversation tables are reached only through functions; internal view helpers stay private.
DO $$ DECLARE r text; f text; BEGIN
  REVOKE ALL ON TABLE hon.hon_conversations, hon.hon_conversation_turns FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON TABLE hon.hon_conversations, hon.hon_conversation_turns FROM '||quote_ident(r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon_conversation_actor(text)','hon_turn_view(hon.hon_conversation_turns)','hon_conversation_summary(hon.hon_conversations)',
      'begin_hon_conversation(text,jsonb,uuid)','list_my_hon_conversations(text,timestamptz,uuid,integer)','read_hon_conversation(text,uuid)',
      'begin_hon_turn(text,uuid,jsonb,uuid)','fail_hon_turn(text,uuid,text)','read_hon_turn_receipt(text,uuid)',
      'hon_conversation_hold_actor(text,uuid)','hon_turn_bind_specialist()','hon_canonical_request_text(text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_hon_conversation(text,jsonb,uuid), hon.list_my_hon_conversations(text,timestamptz,uuid,integer),
      hon.read_hon_conversation(text,uuid), hon.begin_hon_turn(text,uuid,jsonb,uuid), hon.fail_hon_turn(text,uuid,text), hon.read_hon_turn_receipt(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- D-M1 0200 CRM lead membership discovery: one direct-human read; no table access.
DO $$ DECLARE r text; BEGIN
  REVOKE ALL ON FUNCTION hon.read_crm_lead_memberships(text,uuid) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.read_crm_lead_memberships(text,uuid) FROM '||quote_ident(r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_crm_lead_memberships(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- CW1 0202 HON OS creative credit wallet: private deny-all tables; HQ and school commands/reads are the only runtime
-- entry points. Internal helpers and the top-up fulfillment contract stay private (fulfillment is not wired to any
-- webhook). Earlier saas blocks revoke every saas function, so the runtime entry points are granted here.
DO $$ DECLARE t text; r text; f text; c text; BEGIN
  IF to_regprocedure('hon.reserve_saas_creative_credits(text,uuid,jsonb,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply CW1 migration 0202 first'; END IF;
  IF to_regclass('hon.saas_creative_cost_events') IS NULL THEN RAISE EXCEPTION 'Apply the corrected CW1 migration 0202 first'; END IF;
  FOREACH t IN ARRAY ARRAY['saas_creative_program','saas_creative_rate_versions','saas_creative_rates','saas_creative_topup_packages','saas_creative_wallets',
    'saas_creative_topup_purchases','saas_creative_adjustments','saas_creative_lots','saas_creative_reservations','saas_creative_ledger','saas_creative_cost_events'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
    FOR c IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',c,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',c,t,r); END LOOP;
    END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace AND p.proname ~ 'creative' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.set_saas_creative_program(text,jsonb,uuid,uuid,uuid), hon.publish_saas_creative_rates(text,jsonb,uuid,uuid,uuid),
      hon.grant_saas_creative_credits_from_hq(text,uuid,jsonb,uuid,uuid,uuid), hon.debit_saas_creative_lot_from_hq(text,uuid,jsonb,uuid,uuid,uuid),
      hon.resolve_saas_creative_reservation_from_hq(text,uuid,jsonb,uuid,uuid,uuid), hon.record_saas_creative_cost_from_hq(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_creative_wallet_from_hq(text,uuid),
      hon.read_saas_creative_wallets_from_hq(text), hon.read_saas_creative_wallet(text,uuid), hon.open_saas_creative_window(text,uuid,uuid,uuid,uuid),
      hon.reserve_saas_creative_credits(text,uuid,jsonb,uuid,uuid,uuid), hon.settle_saas_creative_credits(text,uuid,jsonb,uuid,uuid,uuid),
      hon.create_saas_creative_topup_purchase(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- CS1 0216 (proposed) Creative Studio generations on the CW1 school wallet: private deny-all tables, internal helpers stay
-- private (the CW1 block above revokes every creative function), four fixed runtime entry points.
DO $$ DECLARE t text; r text; c text; BEGIN
  IF to_regprocedure('hon.create_creative_generation(text,uuid,jsonb,jsonb,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply CS1 migration 0216 first'; END IF;
  FOREACH t IN ARRAY ARRAY['creative_generations','creative_generation_assets'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
    FOR c IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',c,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',c,t,r); END LOOP;
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.create_creative_generation(text,uuid,jsonb,jsonb,uuid,uuid,uuid), hon.record_creative_generation_result(text,uuid,jsonb),
      hon.read_creative_generations(text,uuid), hon.read_creative_generation(text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- A1 0276 Creative Studio avatars (one avatar = one CS1 generation of avatar.create): private deny-all table, private
-- helpers (including the deferred avatar-generation guard), three fixed runtime entry points.
DO $$ DECLARE r text; c text; f text; BEGIN
  IF to_regprocedure('hon.create_creative_avatar(text,uuid,jsonb,jsonb,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply A1 migration 0276 first'; END IF;
  ALTER TABLE hon.creative_avatars ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.creative_avatars FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON hon.creative_avatars FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON hon.creative_avatars FROM %I',r); END LOOP;
  FOR c IN SELECT attname FROM pg_attribute WHERE attrelid='hon.creative_avatars'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.creative_avatars FROM PUBLIC',c);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.creative_avatars FROM %I',c,r); END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace='hon'::regnamespace
      AND p.proname IN ('creative_avatar_name_ok','guard_creative_avatar_generation','creative_avatar_json','creative_avatar_fingerprint',
        'create_creative_avatar','read_creative_avatars','read_creative_avatar') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.create_creative_avatar(text,uuid,jsonb,jsonb,uuid,uuid,uuid), hon.read_creative_avatars(text,uuid),
      hon.read_creative_avatar(text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- A2 0277 Creative Studio avatar videos (one video = one CS1 generation of avatar.video): private deny-all table, private
-- helpers (the replaced deferred avatar-generation guard stays private), three fixed runtime entry points.
DO $$ DECLARE r text; c text; f text; BEGIN
  IF to_regprocedure('hon.create_creative_avatar_video(text,uuid,jsonb,jsonb,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply A2 migration 0277 first'; END IF;
  ALTER TABLE hon.creative_avatar_videos ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.creative_avatar_videos FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON hon.creative_avatar_videos FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON hon.creative_avatar_videos FROM %I',r); END LOOP;
  FOR c IN SELECT attname FROM pg_attribute WHERE attrelid='hon.creative_avatar_videos'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.creative_avatar_videos FROM PUBLIC',c);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.creative_avatar_videos FROM %I',c,r); END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace='hon'::regnamespace
      AND p.proname IN ('guard_creative_avatar_generation','creative_avatar_video_json','creative_avatar_video_fingerprint',
        'create_creative_avatar_video','read_creative_avatar_videos','read_creative_avatar_video') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.create_creative_avatar_video(text,uuid,jsonb,jsonb,uuid,uuid,uuid), hon.read_creative_avatar_videos(text,uuid),
      hon.read_creative_avatar_video(text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- A3 0684 Creative Studio photo avatars (adult staff, own photo, signed likeness consent, real erasure): four private
-- deny-all tables, private helpers, five fixed runtime entry points.
DO $$ DECLARE t text; r text; c text; f text; BEGIN
  IF to_regprocedure('hon.upload_creative_avatar_photo(text,uuid,jsonb,text,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply A3 migration 0684 first'; END IF;
  FOREACH t IN ARRAY ARRAY['creative_avatar_photo_consents','creative_avatar_photos','creative_avatar_photo_withdrawals','creative_avatar_photo_links'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
    FOR c IN SELECT attname FROM pg_attribute WHERE attrelid=format('hon.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',c,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',c,t,r); END LOOP;
    END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace='hon'::regnamespace
      AND p.proname IN ('creative_photo_signature_ok','creative_photo_bytes_ok','guard_creative_avatar_photo','creative_photo_principal',
        'creative_photo_subject_live','creative_photo_consent_live','creative_avatar_withdrawn','creative_generation_withdrawn',
        'creative_photo_consent_json','creative_photo_fingerprint','upload_creative_avatar_photo','read_creative_avatar_photos',
        'read_creative_avatar_photo_image','delete_creative_avatar_photo','creative_photo_avatar_fingerprint','create_creative_photo_avatar') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.upload_creative_avatar_photo(text,uuid,jsonb,text,uuid), hon.read_creative_avatar_photos(text,uuid),
      hon.read_creative_avatar_photo_image(text,uuid,uuid), hon.delete_creative_avatar_photo(text,uuid,uuid),
      hon.create_creative_photo_avatar(text,uuid,jsonb,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0204 (provisional) school staff invitations: private custody tables, internal helpers, three fixed runtime entry points.
DO $$ DECLARE t text; r text; f text; c text; BEGIN
  FOREACH t IN ARRAY ARRAY['school_staff_invitations','school_staff_account_events'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
    FOR c IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',c,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',c,t,r); END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['guard_school_staff_invitation()','school_staff_manager(text,uuid)','school_staff_role_grantable(uuid,uuid,uuid,uuid)',
    'school_staff_invitation_json(hon.school_staff_invitations)','school_staff_account_result(hon.school_staff_invitations)',
    'school_staff_account_record(text,uuid,text,uuid,text,jsonb)','school_staff_acceptor_conflict(text,text,hon.school_staff_invitations)',
    'manage_school_staff_invitation(text,text,jsonb,uuid)','accept_school_staff_invitation(text,text,jsonb,uuid)','read_school_staff_invitations(text,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.manage_school_staff_invitation(text,text,jsonb,uuid),hon.accept_school_staff_invitation(text,text,jsonb,uuid),hon.read_school_staff_invitations(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0205 (provisional) school family access invitations: private custody tables, internal helpers, three fixed runtime entry points.
DO $$ DECLARE t text; r text; f text; c text; BEGIN
  FOREACH t IN ARRAY ARRAY['school_family_access_invitations','school_family_account_events'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
    FOR c IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',c,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',c,t,r); END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['guard_school_family_access_invitation()','school_family_access_manager(text,uuid)','school_family_access_revoker(text,uuid)','school_family_access_actor(text,uuid,text)',
    'school_family_access_invitation_json(hon.school_family_access_invitations)','school_family_account_result(hon.school_family_access_invitations)',
    'school_family_account_record(text,uuid,text,uuid,text,jsonb)','school_family_acceptor_conflict(text,text,hon.school_family_access_invitations)',
    'manage_school_family_access_invitation(text,text,jsonb,uuid)','accept_school_family_access_invitation(text,text,jsonb,uuid)','read_school_family_access_invitations(text,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.manage_school_family_access_invitation(text,text,jsonb,uuid),hon.accept_school_family_access_invitation(text,text,jsonb,uuid),hon.read_school_family_access_invitations(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0207 (provisional) staff invitation role discovery: one exact-school read is the only runtime entry point.
DO $$ DECLARE r text; BEGIN
  REVOKE ALL ON FUNCTION hon.read_school_staff_invitation_roles(text,uuid) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.read_school_staff_invitation_roles(text,uuid) FROM '||quote_ident(r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_staff_invitation_roles(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0208 (provisional) HQ school provisioning: the expected-principal-bound function is the only runtime entry point.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hq_provisioning_actor(text)',
    'provision_school_from_hq(text,text,text,text,text,text,hon.plan_tier,text,text,uuid,uuid)',
    'provision_school_from_hq_human(text,uuid,text,text,text,text,text,hon.plan_tier,text,text,uuid,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.provision_school_from_hq_human(text,uuid,text,text,text,text,text,hon.plan_tier,text,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- C2 0210 (proposed) Ask HON: the reply table is reached only through functions; internal helpers stay private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.hon_reply_invocations') IS NULL THEN RAISE EXCEPTION 'Apply C2 migration 0210 first'; END IF;
  REVOKE ALL ON TABLE hon.hon_reply_invocations FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON TABLE hon.hon_reply_invocations FROM '||quote_ident(r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon_reply_limits(text)','hon_reply_max_steps()','hon_reply_detail(uuid,boolean)','hon_reply_access(text)','hon_reply_complete_live(uuid)','hon_reply_source_allowed(hon.hon_reply_invocations)','hon_reply_visible(text,uuid)','hon_reply_planning_reference(text,uuid)','prepare_hon_reply(text,uuid,uuid,boolean)',
      'fail_hon_reply(text,uuid,text,text)','record_hon_reply_result(text,uuid,jsonb)','release_held_hon_reply(text,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.hon_reply_planning_reference(text,uuid), hon.prepare_hon_reply(text,uuid,uuid,boolean), hon.fail_hon_reply(text,uuid,text,text),
      hon.record_hon_reply_result(text,uuid,jsonb), hon.release_held_hon_reply(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- C3a 0214 (proposed) HON reply suggestions: the capability filter is an internal helper. No ordinary application role has
-- direct EXECUTE; trusted SECURITY DEFINER owners call it internally. The table CHECK bounds the closed set and size;
-- uniqueness of suggested agents is enforced by hon.record_hon_reply_result, not by the CHECK.
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.hon_reply_allowed_suggestions(uuid,uuid,uuid,text[])') IS NULL THEN RAISE EXCEPTION 'Apply C3a migration 0214 first'; END IF;
  REVOKE ALL ON FUNCTION hon.hon_reply_allowed_suggestions(uuid,uuid,uuid,text[]) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.hon_reply_allowed_suggestions(uuid,uuid,uuid,text[]) FROM '||quote_ident(r);
  END LOOP;
END $$;

-- C3a 0215 (proposed) grouped confirmations: tables reached only through functions; one read for the runtime.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.hon_orchestrations') IS NULL THEN RAISE EXCEPTION 'Apply C3a migration 0215 first'; END IF;
  REVOKE ALL ON TABLE hon.hon_orchestrations, hon.hon_orchestration_members FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.hon_orchestrations, hon.hon_orchestration_members FROM '||quote_ident(r);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon_orchestration_immutable()','hon_orchestration_status(text[])','read_hon_orchestrations(text,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN GRANT EXECUTE ON FUNCTION hon.read_hon_orchestrations(text,uuid) TO hon_runtime; END IF;
END $$;

-- B-CRM-1a 0217 (proposed) person record update: one read and one command are the only runtime entry points;
-- the runtime role still has no UPDATE on hon.people.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['school_person_actor(text,uuid,boolean)','school_person_json(uuid,text)','read_school_person(text,uuid,uuid)','update_school_person(text,jsonb,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_person(text,uuid,uuid),hon.update_school_person(text,jsonb,uuid) TO hon_runtime;
  END IF;
END $$;

-- B-CRM-1b 0218 (proposed) student birth date + CRM enrollment identity corrections: the birth date command is the
-- only new runtime entry point; helpers, the corrections table and the person command receipts stay private.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['crm_guardian_child_current_identity(uuid,uuid,uuid)','record_crm_guardian_child_identity_correction(uuid,uuid,uuid,uuid,uuid,text,text,date)',
    'guard_school_person_command_receipt()','school_person_is_owner(uuid,uuid)','update_school_student_birth_date(text,jsonb,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.crm_guardian_child_identity_corrections FROM '||quote_ident(r);
    EXECUTE 'REVOKE ALL ON TABLE hon.school_person_command_receipts FROM '||quote_ident(r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.update_school_student_birth_date(text,jsonb,uuid) TO hon_runtime;
  END IF;
END $$;

-- B-HQ-1 0219 (proposed) HQ access overview: the HQ read is the only runtime boundary; its three helpers stay internal.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['saas_exception_policy_ready()','saas_access_overview_facts(uuid,timestamptz)','saas_access_overview_row(uuid,boolean,timestamptz)',
    'read_saas_access_overview_from_hq(text,text,timestamptz,uuid,integer)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_access_overview_from_hq(text,text,timestamptz,uuid,integer) TO hon_runtime;
  END IF;
END $$;

-- U6 0220 school-wide membership list: the one read-only definer projection is the only runtime boundary.
DO $$ DECLARE r text; BEGIN
  EXECUTE 'REVOKE ALL ON FUNCTION hon.read_school_membership_list(text,jsonb) FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.read_school_membership_list(text,jsonb) FROM '||quote_ident(r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_membership_list(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- 0221 forward-paging class-session list: the one read-only definer projection is the only runtime boundary (0147's
-- function-only session read intent).
DO $$ DECLARE r text; BEGIN
  EXECUTE 'REVOKE ALL ON FUNCTION hon.read_school_class_session_page(text,jsonb) FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.read_school_class_session_page(text,jsonb) FROM '||quote_ident(r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_class_session_page(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- B-ID-4 0223 (proposed) school ownership: the HQ-owner read, the HQ-owner command and the school-owner read
-- are the only runtime boundary; the helpers and the three private tables stay internal.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['school_owner_review_or_busy(uuid)','guard_school_primary_owner()','school_owner_grant_rows(uuid,timestamptz)','school_live_primary_grant(uuid,timestamptz)',
    'school_set_primary_owner(uuid,uuid,uuid,text,uuid,timestamptz)',
    'school_ownership_owner_json(uuid,timestamptz,uuid)','school_ownership_notices_json(uuid)',
    'read_school_ownership_from_hq(text,uuid)','manage_school_ownership(text,text,jsonb,uuid)',
    'read_school_ownership(text,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_ownership_from_hq(text,uuid),
      hon.manage_school_ownership(text,text,jsonb,uuid),hon.read_school_ownership(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0224 membership pause, cancellation and manual refund records: private policy/pause/refund tables, private helpers,
-- seven runtime entry points. The runtime gains no privilege on hon.memberships or on the new tables.
DO $$ DECLARE r text; col text; t text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['school_membership_pause_policies','membership_pauses','membership_refund_records'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
        EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_membership_pause_policy_insert()','hon.guard_membership_pause()',
    'hon.membership_pause_text_ok(jsonb,boolean)','hon.membership_pause_date(jsonb)','hon.membership_school_today()',
    'hon.membership_pause_policy_json(uuid,uuid)','hon.membership_pause_json(hon.membership_pauses)','hon.membership_refund_json(hon.membership_refund_records)',
    'hon.membership_pause_begin(text,text,text,text)',
    'hon.membership_pause_finish(text,text,text,uuid,jsonb,text,text,uuid,jsonb,jsonb,text,text,uuid,integer,uuid,uuid)',
    'hon.membership_command_args_ok(text,text,uuid,uuid)','hon.read_school_membership_pause_policy(text)',
    'hon.set_school_membership_pause_policy(text,jsonb,text,uuid,uuid)','hon.pause_school_membership(text,uuid,jsonb,text,uuid,uuid)',
    'hon.resume_school_membership(text,uuid,jsonb,text,uuid,uuid)','hon.record_membership_refund(text,uuid,jsonb,text,uuid,uuid)',
    'hon.read_membership_pauses_and_refunds(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_membership_pause_policy(text),hon.set_school_membership_pause_policy(text,jsonb,text,uuid,uuid),
      hon.pause_school_membership(text,uuid,jsonb,text,uuid,uuid),hon.resume_school_membership(text,uuid,jsonb,text,uuid,uuid),
      hon.record_membership_refund(text,uuid,jsonb,text,uuid,uuid),hon.read_membership_pauses_and_refunds(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- C-HQ-3 0225 (proposed) HQ school detail: the HQ read is the only runtime boundary; its counts helper stays internal.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hq_school_invitation_counts(text,uuid,timestamptz)','read_hq_school_detail_from_hq(text,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_hq_school_detail_from_hq(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0230 HON OS schedule billing piece 1. Runs after every broader SaaS revocation above: restore only the eight fixed
-- runtime procedures (school/HQ commands and reads, the observation, the school cancel-before-payment command, the two
-- privileged worker records and evidence ingest). Tables, the access hooks, the conflict probe and every helper stay unreachable.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['start_saas_schedule_binding(text,uuid,jsonb,uuid,uuid,uuid)','record_saas_schedule_binding_observation(uuid,jsonb,uuid,uuid)',
    'record_saas_schedule_binding_reconciliation(uuid,jsonb)','record_saas_schedule_binding_expiry(uuid,jsonb)',
    'cancel_saas_schedule_binding(text,uuid,uuid,jsonb,uuid,uuid,uuid)','read_saas_schedule_binding(text,uuid,uuid)','read_saas_schedule_binding_from_hq(text,uuid)','ingest_saas_schedule_evidence(jsonb,text)',
    'saas_org_billing_conflict(uuid)','saas_schedule_period_matches(text,timestamp with time zone,timestamp with time zone)','saas_schedule_after_paid_period(uuid,uuid,timestamp with time zone)',
    'saas_schedule_after_binding_terminal(uuid,timestamp with time zone)',
    'saas_schedule_binding_transition(hon.saas_schedule_bindings,text,text,text,uuid,timestamp with time zone)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.start_saas_schedule_binding(text,uuid,jsonb,uuid,uuid,uuid),hon.record_saas_schedule_binding_observation(uuid,jsonb,uuid,uuid),
      hon.record_saas_schedule_binding_reconciliation(uuid,jsonb),hon.record_saas_schedule_binding_expiry(uuid,jsonb),
      hon.cancel_saas_schedule_binding(text,uuid,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_schedule_binding(text,uuid,uuid),hon.read_saas_schedule_binding_from_hq(text,uuid),hon.ingest_saas_schedule_evidence(jsonb,text) TO hon_runtime;
  END IF;
END $$;
-- 0235 HON OS schedule billing piece 2 (access after the first verified payment). Runs after every broader revocation
-- above: restore only the HQ-owner access retry (the two reads are restored by the 0230 block). The activation, the
-- access hook, the grace interval and the access read helper stay unreachable.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['retry_saas_schedule_access(text,uuid,jsonb,uuid,uuid,uuid)','saas_schedule_access_grace()',
    'saas_schedule_access_json(uuid)','saas_schedule_activate_access(uuid,uuid,timestamp with time zone)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.retry_saas_schedule_access(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0237 HON OS schedule billing piece 3 (HQ review queue for held payments and refunds). Runs after every broader
-- revocation above: restore only the HQ queue read, the refund-owed record and the refund verification. The items,
-- open/reviewed probes, JSON helpers and guards stay unreachable.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['read_saas_paid_reviews(text,text)','resolve_saas_paid_review(text,jsonb,uuid,uuid,uuid)',
    'verify_saas_paid_review_refund(text,uuid,jsonb,uuid,uuid,uuid)','saas_paid_review_items(text,uuid)','saas_paid_review_reviewed_count(uuid)',
    'saas_paid_review_open(text,uuid)','saas_paid_review_resolution_json(hon.saas_paid_review_resolutions)','saas_paid_review_item_json(text,uuid)',
    'guard_saas_hon_os_v1_offer_kind()','guard_saas_paid_review_resolutions()','guard_saas_checkout_refund_recorded()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_paid_reviews(text,text),hon.resolve_saas_paid_review(text,jsonb,uuid,uuid,uuid),
      hon.verify_saas_paid_review_refund(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0279 HON OS schedule billing piece 4 (founder 50-spot count). Runs after every broader revocation above: restore only
-- the two reads plus the ingest and cancel commands 0279 replaced. Availability helpers, guards and JSON stay unreachable.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['read_saas_founder_pool_from_hq(text)','read_saas_founder_availability_for_school(text,uuid)',
    'saas_founder_unavailable_reason(uuid,uuid)','saas_schedule_binding_founder_offer(hon.saas_schedule_bindings)','saas_founder_pool_json()',
    'guard_saas_founder_binding_insert()','guard_saas_founder_allocation_insert()','verify_saas_founder_allocation_evidence()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_founder_pool_from_hq(text),hon.read_saas_founder_availability_for_school(text,uuid),
      hon.ingest_saas_schedule_evidence(jsonb,text),hon.cancel_saas_schedule_binding(text,uuid,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0306 HON OS lifetime purchase. Runs after every broader revocation above: restore only the ingest command 0306
-- replaced. Availability helpers and guards stay unreachable.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['saas_lifetime_unavailable_reason(uuid)','saas_schedule_binding_lifetime_offer(hon.saas_schedule_bindings)',
    'guard_saas_lifetime_binding_insert()','guard_saas_lifetime_sale_insert()','verify_saas_lifetime_sale_evidence()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.ingest_saas_schedule_evidence(jsonb,text) TO hon_runtime;
  END IF;
END $$;
-- 0309 lifetime refund ends access. Restore only the two commands 0309 replaced (ingest and the HQ paid-review list).
-- The ending helper, guards and review helpers stay unreachable.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['saas_schedule_end_lifetime_access(uuid,uuid,text,timestamp with time zone)',
    'saas_schedule_binding_transition(hon.saas_schedule_bindings,text,text,text,uuid,timestamp with time zone)','guard_saas_schedule_bindings()',
    'verify_saas_schedule_binding_evidence()','guard_saas_access()','saas_schedule_access_json(uuid)','saas_paid_review_items(text,uuid)',
    'saas_paid_review_open(text,uuid)','saas_org_billing_conflict(uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.ingest_saas_schedule_evidence(jsonb,text),hon.read_saas_paid_reviews(text,text) TO hon_runtime;
  END IF;
END $$;
-- 0324 schedule renewals and suspension: the worker's suspension command and past-due list, and the school standing read
-- 0324 replaced. The suspension helper and the renewal hook stay unreachable.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['saas_schedule_current_suspension(uuid)','saas_schedule_after_paid_period(uuid,uuid,timestamp with time zone)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.record_saas_schedule_past_due_suspension(uuid),hon.list_saas_schedule_past_due_bindings(integer),
      hon.read_saas_school_access_standing(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0708 referral welcome credit on HON OS plans: the HQ owner's apply command and the two binding reads 0708 replaced.
-- The credit helpers, the consistency check and the alert and single-path triggers stay unreachable.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['saas_schedule_credit_remaining(uuid)','saas_schedule_welcome_credit_json(uuid)',
    'verify_saas_schedule_credit_consistency()','guard_saas_reward_single_path()','saas_schedule_event_referral_alert()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.apply_saas_schedule_welcome_credit(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_schedule_binding(text,uuid,uuid),hon.read_saas_schedule_binding_from_hq(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0709 switch from monthly or annual to lifetime with credit: the school quote and switch sign-up, the HQ switch list, and
-- the reads and ingest 0709 replaced. The switch table, credit and source helpers, guards and the access move stay unreachable.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.saas_lifetime_switches') IS NULL THEN RAISE EXCEPTION 'Apply migration 0709 first'; END IF;
  REVOKE ALL ON TABLE hon.saas_lifetime_switches FROM PUBLIC;
  FOREACH f IN ARRAY ARRAY['saas_lifetime_switch_credit(integer,timestamp with time zone,timestamp with time zone,timestamp with time zone,integer)',
    'saas_lifetime_switch_source(uuid,timestamp with time zone)','saas_lifetime_switch_json(hon.saas_lifetime_switches)',
    'saas_lifetime_switch_for_binding(uuid)','guard_saas_lifetime_switch_binding_insert()','verify_saas_lifetime_switch()',
    'saas_schedule_switch_lifetime_access(uuid,uuid,uuid,text,timestamp with time zone)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.saas_lifetime_switches FROM '||quote_ident(r);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_hon_os_lifetime_switch_quote(text,uuid),hon.start_saas_schedule_lifetime_switch(text,uuid,jsonb,uuid,uuid,uuid),
      hon.read_saas_hq_lifetime_switches(text,integer),hon.read_saas_schedule_binding(text,uuid,uuid),hon.read_saas_schedule_binding_from_hq(text,uuid),
      hon.ingest_saas_schedule_evidence(jsonb,text),hon.read_saas_paid_reviews(text,text) TO hon_runtime;
  END IF;
END $$;

-- 0717 schedule path on Stripe TEST mode: the provider and reference helpers and the paid-period reference check stay
-- unreachable; the runtime may read one STRIPE binding for the signed webhook. The functions 0717 replaced keep their grants.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.saas_schedule_program_provider()') IS NULL THEN RAISE EXCEPTION 'Apply migration 0717 first'; END IF;
  FOREACH f IN ARRAY ARRAY['saas_schedule_provider_identity(text)','saas_schedule_references_valid(text,text,text,text,text)',
    'saas_schedule_invoice_reference_valid(text,text,text)','verify_saas_schedule_paid_period_reference()','saas_schedule_program_provider()',
    'read_saas_schedule_binding_for_provider(uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_schedule_binding_for_provider(uuid) TO hon_runtime;
  END IF;
END $$;

-- B-HQ-2 0232 (proposed) HQ support records: no table privileges; three commands and three reads are the only runtime boundary.
DO $$ DECLARE r text; t text; BEGIN
  FOREACH t IN ARRAY ARRAY['hq_support_cases','hq_support_case_events','hq_support_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r); END LOOP;
  END LOOP;
END $$;
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['guard_hq_support_case()','guard_hq_support_evidence()','hq_support_principal_eligible(uuid)','require_hq_support_actor(text)',
    'hq_support_person_json(uuid)','hq_support_case_json(hon.hq_support_cases)','hq_support_event_json(hon.hq_support_case_events)','hq_support_assignees_json()',
    'hq_support_claim(uuid,uuid,text,text)','hq_support_text(jsonb,text,integer,integer)','hq_support_lock_case(uuid,integer)','hq_support_expected(jsonb)',
    'open_hq_support_case(text,jsonb,uuid)','add_hq_support_note(text,uuid,jsonb,uuid)','change_hq_support_case(text,uuid,jsonb,uuid)',
    'read_hq_support_cases(text,text,uuid,timestamptz,uuid,integer)','read_hq_support_case(text,uuid)','read_hq_support_schools(text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.open_hq_support_case(text,jsonb,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.add_hq_support_note(text,uuid,jsonb,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.change_hq_support_case(text,uuid,jsonb,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_hq_support_cases(text,text,uuid,timestamptz,uuid,integer) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_hq_support_case(text,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_hq_support_schools(text) TO hon_runtime;
  END IF;
END $$;
-- 0713 school help, HQ side: HQ replies the school sees and the HQ alert read (when present).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') AND to_regprocedure('hon.reply_to_hq_support_case(text,uuid,jsonb,uuid)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.reply_to_hq_support_case(text,uuid,jsonb,uuid), hon.read_hq_support_alerts(text) TO hon_runtime;
  END IF;
END $$;
-- M1 0252 HQ marketing campaigns: no table privileges; three commands and two reads are the only runtime boundary.
DO $$ DECLARE r text; t text; BEGIN
  FOREACH t IN ARRAY ARRAY['hq_marketing_campaigns','hq_marketing_campaign_versions','hq_marketing_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r); END LOOP;
  END LOOP;
END $$;
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['guard_hq_marketing_campaign()','guard_hq_marketing_evidence()','hq_marketing_principal_eligible(uuid,boolean)',
    'require_hq_marketing_actor(text,boolean)','hq_marketing_person_json(uuid)','hq_marketing_campaign_json(hon.hq_marketing_campaigns)',
    'hq_marketing_snapshot(hon.hq_marketing_campaigns)','hq_marketing_claim(uuid,uuid,text,text)','hq_marketing_text(jsonb,text,integer,integer)',
    'hq_marketing_date(jsonb,text)','hq_marketing_expected(jsonb)','hq_marketing_plan(jsonb)','hq_marketing_lock(uuid,integer)',
    'create_hq_marketing_campaign(text,jsonb,uuid)','update_hq_marketing_campaign(text,uuid,jsonb,uuid)',
    'set_hq_marketing_campaign_status(text,uuid,jsonb,uuid)','read_hq_marketing_campaigns(text,text,timestamptz,uuid,integer)',
    'read_hq_marketing_campaign(text,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.create_hq_marketing_campaign(text,jsonb,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.update_hq_marketing_campaign(text,uuid,jsonb,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.set_hq_marketing_campaign_status(text,uuid,jsonb,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_hq_marketing_campaigns(text,text,timestamptz,uuid,integer) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_hq_marketing_campaign(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- M2 0253 HQ Creative Studio + HQ creative budget: no table privileges; four commands and two reads are the only runtime boundary.
DO $$ DECLARE r text; t text; BEGIN
  FOREACH t IN ARRAY ARRAY['hq_creative_budget_periods','hq_creative_budget_changes','hq_creative_generations','hq_creative_generation_assets','hq_creative_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r); END LOOP;
  END LOOP;
END $$;
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['guard_hq_creative_record()','guard_hq_creative_evidence()','hq_creative_owner_eligible(uuid)',
    'require_hq_creative_owner(text)','hq_creative_period(timestamptz)','hq_creative_lock_period(date)','hq_creative_budget_json(date)',
    'hq_creative_generation_json(hon.hq_creative_generations)','hq_creative_viewer_json(uuid)','hq_creative_receipt(hon.hq_creative_generations,boolean)',
    'hq_creative_claim(uuid,uuid,text,text)','hq_creative_reference(jsonb,text)','set_hq_creative_budget(text,jsonb,uuid)',
    'create_hq_creative_generation(text,jsonb,jsonb,uuid)','record_hq_creative_generation_result(text,uuid,jsonb)',
    'resolve_hq_creative_generation(text,uuid,jsonb,uuid)','read_hq_creative_studio(text)','read_hq_creative_generation(text,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.set_hq_creative_budget(text,jsonb,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.create_hq_creative_generation(text,jsonb,jsonb,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.record_hq_creative_generation_result(text,uuid,jsonb) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.resolve_hq_creative_generation(text,uuid,jsonb,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_hq_creative_studio(text) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_hq_creative_generation(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0308 HQ plan promotions: no table privileges; three HQ commands, two HQ reads, the school read and the school
-- seen/opened/dismissed command are the only runtime boundary.
DO $$ DECLARE r text; t text; BEGIN
  FOREACH t IN ARRAY ARRAY['hq_plan_promotions','hq_plan_promotion_versions','hq_plan_promotion_requests','school_plan_promotion_events'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r); END LOOP;
  END LOOP;
END $$;
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['guard_hq_plan_promotion()','guard_hq_plan_promotion_evidence()',
    'hq_plan_promotion_school_plan(uuid,timestamptz)','hq_plan_promotion_targets(hon.hq_plan_promotions,uuid,timestamptz)',
    'hq_plan_promotion_live(hon.hq_plan_promotions,timestamptz)','require_hq_plan_promotion_owner(text)','hq_plan_promotion_owner_eligible(uuid)',
    'hq_plan_promotion_offer_json(uuid)','hq_plan_promotion_snapshot(hon.hq_plan_promotions)','hq_plan_promotion_json(hon.hq_plan_promotions)',
    'hq_plan_promotion_digest(hon.hq_plan_promotions)','hq_plan_promotion_preview(hon.hq_plan_promotions)','hq_plan_promotion_reach(hon.hq_plan_promotions)',
    'hq_plan_promotion_claim(uuid,uuid,text,text)','hq_plan_promotion_time(jsonb,text)','hq_plan_promotion_content(jsonb)',
    'hq_plan_promotion_lock(uuid,integer)','create_hq_plan_promotion(text,jsonb,uuid)','update_hq_plan_promotion(text,uuid,jsonb,uuid)',
    'set_hq_plan_promotion_status(text,uuid,jsonb,uuid)','read_hq_plan_promotions(text,text,timestamptz,uuid,integer)',
    'read_hq_plan_promotion(text,uuid)','school_plan_promotions_shown(text,uuid,timestamptz)','read_school_plan_promotions(text,uuid)',
    'record_school_plan_promotion_event(text,uuid,uuid,jsonb)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.create_hq_plan_promotion(text,jsonb,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.update_hq_plan_promotion(text,uuid,jsonb,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.set_hq_plan_promotion_status(text,uuid,jsonb,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_hq_plan_promotions(text,text,timestamptz,uuid,integer) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_hq_plan_promotion(text,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_school_plan_promotions(text,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.record_school_plan_promotion_event(text,uuid,uuid,jsonb) TO hon_runtime;
  END IF;
END $$;
-- C3b 0228 HON group summary: the group-facts helper is internal; summaries use the existing turn and reply
-- entry points (begin_hon_turn, prepare_hon_reply), whose grants are unchanged.
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.hon_orchestration_summary_facts(text,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply C3b migration 0228 first'; END IF;
  REVOKE ALL ON FUNCTION hon.hon_orchestration_summary_facts(text,uuid,uuid,uuid) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.hon_orchestration_summary_facts(text,uuid,uuid,uuid) FROM '||quote_ident(r);
  END LOOP;
END $$;

-- 0243 communication delivery: school staff read delivery status and receipts through forced RLS only.
-- The runtime never writes deliveries and cannot call the worker functions (013 grants them to hon_communication_worker).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.claim_communication_deliveries(text[],integer,integer)') IS NULL THEN RAISE EXCEPTION 'Apply communication delivery migration 0243 first'; END IF;
  REVOKE ALL ON TABLE hon.communication_deliveries, hon.communication_delivery_events FROM hon_runtime;
  GRANT SELECT ON TABLE hon.communication_deliveries, hon.communication_delivery_events TO hon_runtime;
  GRANT USAGE ON TYPE hon.communication_delivery_status, hon.communication_delivery_event_type TO hon_runtime;
  FOREACH f IN ARRAY ARRAY[
    'hon.communication_delivery_evidence(hon.communication_deliveries,text,text)',
    'hon.communication_record_recipient_opt_out(uuid,uuid,uuid,text,timestamptz)',
    'hon.reconcile_expired_communication_leases(integer)',
    'hon.claim_communication_deliveries(text[],integer,integer)',
    'hon.record_communication_send_result(uuid,uuid,text,text,text,text,integer,text,text,integer)',
    'hon.record_communication_provider_event(text,text,text,uuid,text,timestamptz,bigint)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION '||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION '||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
END $$;

-- B-ID-5 0241 HON OS public sign-up: three private forced-RLS tables; the sign-up and its read are the only runtime
-- entry points. The program row has no runtime write path (TEST_MODE only by the migration owner of a test database).
DO $$ DECLARE t text; r text; f text; c text; BEGIN
  IF to_regprocedure('hon.register_hon_os_school(text,text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply public sign-up migration 0241 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon_os_signup_program','hon_os_signup_terms_versions','hon_os_school_registrations'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
    FOR c IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',c,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',c,t,r); END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['guard_hon_os_signup_program()','hon_os_signup_open()','hon_os_signup_terms_json(hon.hon_os_signup_terms_versions)',
    'hon_os_registration_json(hon.hon_os_school_registrations)','hon_os_signup_name_valid(jsonb)','hon_os_signup_slug(text)',
    'register_hon_os_school(text,text,jsonb,uuid)','read_hon_os_registration(text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.register_hon_os_school(text,text,jsonb,uuid),hon.read_hon_os_registration(text) TO hon_runtime;
  END IF;
END $$;

-- 0226 school student CSV import: three private evidence tables, private helpers, five runtime entry points.
-- The runtime gains no privilege on the new tables or on people, families, family members or student profiles.
DO $$ DECLARE r text; t text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['student_import_batches','student_import_rows','student_import_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_student_import()','hon.require_student_import_actor(text)','hon.student_import_fields()',
    'hon.student_import_check_row(jsonb,jsonb,jsonb,date)','hon.student_import_guardian(jsonb)','hon.student_import_summary(uuid)',
    'hon.student_import_detail(uuid)','hon.student_import_begin(text,text,jsonb,text,uuid,uuid)',
    'hon.student_import_finish(text,uuid,text,uuid,text,uuid,uuid,jsonb)','hon.stage_student_import(text,jsonb,text,uuid,uuid)',
    'hon.decide_student_import(text,jsonb,text,uuid,uuid)','hon.apply_student_import_row(uuid,integer,uuid,uuid,uuid)',
    'hon.finalize_student_import(text,jsonb,text,uuid,uuid)','hon.read_student_imports(text)','hon.read_student_import(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.stage_student_import(text,jsonb,text,uuid,uuid),hon.decide_student_import(text,jsonb,text,uuid,uuid),
      hon.finalize_student_import(text,jsonb,text,uuid,uuid),hon.read_student_imports(text),hon.read_student_import(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- B-CRM-3 0236 CRM school clock: the one read-only definer projection is the only runtime boundary; its actor helper
-- stays internal.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.crm_school_clock_actor(text,uuid,uuid)','hon.read_crm_school_clock(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_crm_school_clock(text) TO hon_runtime;
  END IF;
END $$;

-- B-SCH-1 0239 recurring weekly classes: private series/occurrence tables, private guard/helpers, six runtime entry
-- points. The runtime gains no privilege on the new tables and still has no UPDATE on hon.class_sessions.
DO $$ DECLARE r text; col text; t text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['class_series','class_series_occurrences'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
        EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_class_series()','hon.require_class_series_actor(text)','hon.class_series_json(hon.class_series)',
    'hon.class_series_pattern(jsonb,boolean)','hon.class_series_command_begin(text,text,text)',
    'hon.class_series_command_finish(text,text,uuid,jsonb,text,uuid,jsonb,jsonb,text,integer,uuid,uuid)','hon.class_series_apply_future(hon.class_series,text)',
    'hon.create_class_series(text,jsonb,text,uuid,uuid)','hon.revise_class_series(text,uuid,jsonb,text,uuid,uuid)','hon.end_class_series(text,uuid,jsonb,text,uuid,uuid)',
    'hon.fill_class_series(text,uuid,jsonb,text,uuid,uuid)','hon.read_school_class_series(text)','hon.read_school_weekly_timetable(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.create_class_series(text,jsonb,text,uuid,uuid),hon.revise_class_series(text,uuid,jsonb,text,uuid,uuid),
      hon.end_class_series(text,uuid,jsonb,text,uuid,uuid),hon.fill_class_series(text,uuid,jsonb,text,uuid,uuid),
      hon.read_school_class_series(text),hon.read_school_weekly_timetable(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- B-TUI-1 0240 tuition payment records: a private record table, private guards/helpers, four runtime entry points.
-- The runtime gains no privilege on hon.invoice_payment_records; its existing hon.invoices privileges are unchanged.
DO $$ DECLARE r text; col text; f text; BEGIN
  EXECUTE 'REVOKE ALL ON TABLE hon.invoice_payment_records FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.invoice_payment_records FROM %I',r);
  END LOOP;
  FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.invoice_payment_records'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.invoice_payment_records FROM PUBLIC',col);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.invoice_payment_records FROM %I',col,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_invoice_payment_record()','hon.guard_invoice_payment_status()','hon.require_tuition_actor(text,text)',
    'hon.require_tuition_reader(text)','hon.invoice_payment_json(hon.invoice_payment_records)','hon.invoice_balance_json(hon.invoices)',
    'hon.tuition_command_begin(text,text,text)','hon.tuition_command_finish(text,text,uuid,jsonb,text,uuid,jsonb,jsonb,text,uuid,integer,uuid,uuid)',
    'hon.record_invoice_payment(text,uuid,jsonb,text,uuid,uuid)','hon.void_invoice_payment(text,uuid,jsonb,text,uuid,uuid)',
    'hon.read_invoice_payments(text,uuid)','hon.read_school_receivables(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.record_invoice_payment(text,uuid,jsonb,text,uuid,uuid),hon.void_invoice_payment(text,uuid,jsonb,text,uuid,uuid),
      hon.read_invoice_payments(text,uuid),hon.read_school_receivables(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- B-SCH-2 0251 ongoing class series: one private helper and two runtime entry points; the new ongoing column stays private.
DO $$ DECLARE r text; f text; BEGIN
  EXECUTE 'REVOKE ALL (ongoing) ON hon.class_series FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL (ongoing) ON hon.class_series FROM %I',r);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.class_series_fill_dates(hon.class_series,date,date)','hon.set_class_series_ongoing(text,uuid,jsonb,text,uuid,uuid)',
    'hon.top_up_class_series(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.set_class_series_ongoing(text,uuid,jsonb,text,uuid,uuid),hon.top_up_class_series(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0254 HON follow-ups and sources: four private IMMUTABLE helpers used by table CHECKs and SECURITY DEFINER owners only.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.hon_reply_follow_ups_ok(text[])') IS NULL THEN RAISE EXCEPTION 'Apply migration 0254 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.hon_reply_source_keys()','hon.hon_reply_follow_up_ok(text)','hon.hon_reply_follow_ups_ok(text[])','hon.hon_reply_sources_distinct(text[])'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
END $$;

-- 0255 What HON remembers: tables reached only through three runtime entry points; helpers private.
DO $$ DECLARE r text; t text; f text; BEGIN
  IF to_regclass('hon.hon_school_notes') IS NULL THEN RAISE EXCEPTION 'Apply migration 0255 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.hon_school_notes','hon.hon_school_note_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.hon_school_note_ok(text)','hon.guard_hon_school_notes()','hon.hon_school_notes_actor(text,boolean)',
    'hon.hon_school_note_view(hon.hon_school_notes)','hon.read_hon_school_notes(text)','hon.hon_school_note_command(text,text,jsonb,text,uuid,uuid)',
    'hon.add_hon_school_note(text,jsonb,text,uuid,uuid)','hon.delete_hon_school_note(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_hon_school_notes(text),hon.add_hon_school_note(text,jsonb,text,uuid,uuid),hon.delete_hon_school_note(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0256 HON tone per school: tables reached only through three runtime entry points; helpers private.
DO $$ DECLARE r text; t text; f text; BEGIN
  IF to_regclass('hon.hon_school_tones') IS NULL THEN RAISE EXCEPTION 'Apply migration 0256 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.hon_school_tones','hon.hon_school_tone_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.hon_ai_tones()','hon.guard_hon_school_tones()','hon.hon_school_tone_actor(text,boolean)','hon.hon_ai_tone()',
    'hon.read_hon_school_tone(text)','hon.set_hon_school_tone(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_hon_school_tone(text),hon.set_hon_school_tone(text,jsonb,text,uuid,uuid),hon.hon_ai_tone() TO hon_runtime;
  END IF;
END $$;

-- 0257 HON weekly briefing (part 1, nothing sent): tables reached only through four runtime entry points; the template
-- and helpers are private.
DO $$ DECLARE r text; t text; f text; BEGIN
  IF to_regclass('hon.school_briefing_settings') IS NULL THEN RAISE EXCEPTION 'Apply migration 0257 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.school_briefing_settings','hon.school_briefing_subscriptions','hon.school_briefing_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_briefing()','hon.school_briefing_actor(text,text)','hon.school_briefing_view(uuid)',
    'hon.school_briefing_email(jsonb,text)','hon.read_school_briefing(text)','hon.read_school_briefing_preview(text)',
    'hon.school_briefing_claim(text,text,jsonb,text,uuid,uuid,text)','hon.school_briefing_finish(text,text,text,uuid)',
    'hon.set_school_briefing_settings(text,jsonb,text,uuid,uuid)','hon.set_my_school_briefing(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_briefing(text),hon.read_school_briefing_preview(text),
      hon.set_school_briefing_settings(text,jsonb,text,uuid,uuid),hon.set_my_school_briefing(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- B-TUI-2 piece 1 0258 school payment connections (test mode only): three private tables reached only through six runtime
-- entry points; guards and helpers are private.
DO $$ DECLARE r text; t text; col text; f text; BEGIN
  IF to_regclass('hon.school_pay_connections') IS NULL THEN RAISE EXCEPTION 'Apply migration 0258 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.school_pay_providers','hon.school_pay_connections','hon.school_pay_connection_events'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=t::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON %s FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
        EXECUTE format('REVOKE ALL (%I) ON %s FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.school_pay_capabilities_ok(jsonb)','hon.guard_school_pay_connection()','hon.require_school_pay_actor(text,text)',
    'hon.require_school_pay_reader(text)','hon.school_pay_connection_json(hon.school_pay_connections)','hon.school_pay_observation_ok(jsonb)',
    'hon.school_pay_command_begin(text,text,text)','hon.school_pay_command_finish(text,text,uuid,hon.school_pay_connections,text,text,jsonb,uuid,uuid)',
    'hon.school_pay_args_ok(text,uuid,jsonb,text,uuid,uuid,text[],text[])','hon.school_pay_lock_connection(uuid,integer)',
    'hon.school_pay_account_free(hon.school_pay_connections,text)','hon.read_school_payment_processors(text)',
    'hon.start_school_payment_connection(text,jsonb,text,uuid,uuid)','hon.set_school_payment_onboarding_link(text,uuid,jsonb,text,uuid,uuid)',
    'hon.record_school_payment_status(text,uuid,jsonb,text,uuid,uuid)','hon.set_default_school_payment_connection(text,uuid,jsonb,text,uuid,uuid)',
    'hon.disconnect_school_payment_connection(text,uuid,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_payment_processors(text),hon.start_school_payment_connection(text,jsonb,text,uuid,uuid),
      hon.set_school_payment_onboarding_link(text,uuid,jsonb,text,uuid,uuid),hon.record_school_payment_status(text,uuid,jsonb,text,uuid,uuid),
      hon.set_default_school_payment_connection(text,uuid,jsonb,text,uuid,uuid),hon.disconnect_school_payment_connection(text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- B-TUI-2 piece 2 0320 school payment credential vault (test/sandbox only): two private tables reached only through four
-- runtime entry points; guards and validators are private. The runtime never reads or writes a credential row directly.
DO $$ DECLARE r text; t text; col text; f text; BEGIN
  IF to_regclass('hon.school_pay_credentials') IS NULL THEN RAISE EXCEPTION 'Apply migration 0320 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.school_pay_provider_credentials','hon.school_pay_credentials'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=t::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON %s FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
        EXECUTE format('REVOKE ALL (%I) ON %s FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_pay_credential()','hon.destroy_school_pay_credential_on_end()','hon.check_school_pay_connection_credential()',
    'hon.school_pay_credential_input_ok(jsonb)','hon.check_school_payment_onboarding_state(text,uuid,jsonb)',
    'hon.record_school_payment_status_with_credential(text,uuid,jsonb,text,uuid,uuid)','hon.read_school_payment_credential(text,uuid)',
    'hon.read_school_payment_account_use(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.check_school_payment_onboarding_state(text,uuid,jsonb),
      hon.record_school_payment_status_with_credential(text,uuid,jsonb,text,uuid,uuid),hon.read_school_payment_credential(text,uuid),
      hon.read_school_payment_account_use(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- B-TUI-2 piece 9a 0269 school checkout page settings: two private history tables; their two entry points were retired by
-- 0402, so every function here is migration-owner only.
DO $$ DECLARE r text; t text; col text; f text; BEGIN
  IF to_regclass('hon.school_checkout_pages') IS NULL THEN RAISE EXCEPTION 'Apply migration 0269 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.school_checkout_pages','hon.school_checkout_page_versions'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=t::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON %s FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
        EXECUTE format('REVOKE ALL (%I) ON %s FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.checkout_text_ok(jsonb,integer,boolean)','hon.checkout_i18n_ok(jsonb,integer,boolean)','hon.checkout_content_ok(jsonb)',
    'hon.guard_school_checkout_page()','hon.require_school_checkout_actor(text)','hon.school_checkout_page_json(hon.school_checkout_pages)',
    'hon.read_school_checkout_pages(text)','hon.save_school_checkout_page(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  -- 0402 retired the two 0269 entry points (many named pages replaced one page per kind); the runtime keeps no grant.
END $$;

-- B-SCH-3 part 3a 0285 school page branding: two private forced-RLS tables reached only through three runtime entry points
-- (staff read and save, public display read); guards, validators and helpers are private.
DO $$ DECLARE r text; t text; col text; f text; BEGIN
  IF to_regclass('hon.school_page_branding') IS NULL THEN RAISE EXCEPTION 'Apply migration 0285 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.school_page_branding','hon.school_page_branding_versions'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=t::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON %s FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
        EXECUTE format('REVOKE ALL (%I) ON %s FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.school_branding_image_ok(text)','hon.school_branding_input_ok(jsonb)','hon.guard_school_page_branding()','hon.require_school_branding_actor(text)','hon.school_page_branding_json(hon.school_page_branding)','hon.read_school_page_branding(text)','hon.save_school_page_branding(text,jsonb,text,uuid,uuid)','hon.read_public_school_branding(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_page_branding(text),hon.save_school_page_branding(text,jsonb,text,uuid,uuid),hon.read_public_school_branding(uuid) TO hon_runtime;
  END IF;
END $$;

-- B-TUI-2 piece 4 0322 autopay and sibling discounts (test mode only): five private tables reached only through eight
-- runtime entry points; the plan guard and helpers are private. Nothing here charges anyone.
DO $$ DECLARE r text; t text; col text; f text; BEGIN
  IF to_regclass('hon.school_pay_autopay_plans') IS NULL THEN RAISE EXCEPTION 'Apply migration 0322 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.school_pay_discount_rules','hon.school_pay_autopay_plans','hon.school_pay_autopay_cycles','hon.school_pay_autopay_cycle_lines','hon.school_pay_autopay_events'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=t::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON %s FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
        EXECUTE format('REVOKE ALL (%I) ON %s FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_pay_autopay_plan()','hon.require_school_pay_autopay_actor(text,text)','hon.require_school_pay_autopay_reader(text,text[])',
    'hon.school_pay_school_zone()','hon.school_pay_discount_rule_json(hon.school_pay_discount_rules)','hon.school_pay_autopay_plan_json(hon.school_pay_autopay_plans)',
    'hon.school_pay_current_discount_rule()','hon.school_pay_sibling_discount(hon.school_pay_discount_rules,integer,integer,text)',
    'hon.school_pay_next_period(timestamp with time zone,text,text,timestamp with time zone,timestamp with time zone)',
    'hon.school_pay_series_anchor(timestamp with time zone,timestamp with time zone,timestamp with time zone,text,text)','hon.school_pay_autopay_due(uuid,date,text,hon.school_pay_discount_rules)',
    'hon.school_pay_autopay_cycle_json(hon.school_pay_autopay_cycles)','hon.school_pay_autopay_method_usable(uuid,uuid)','hon.school_pay_autopay_begin(text,text,text,text)',
    'hon.school_pay_autopay_record(uuid,uuid,text,uuid,integer,text,text,jsonb,jsonb,uuid,uuid)','hon.school_pay_autopay_complete(text,text,text,uuid,jsonb)',
    'hon.school_pay_lock_autopay_plan(uuid,integer)','hon.read_school_pay_autopay(text,uuid)','hon.read_school_pay_discount_rule(text)',
    'hon.set_school_pay_discount_rule(text,jsonb,text,uuid,uuid)','hon.enroll_school_pay_autopay(text,uuid,jsonb,text,uuid,uuid)',
    'hon.change_school_pay_autopay_method(text,uuid,jsonb,text,uuid,uuid)','hon.set_school_pay_autopay_state(text,uuid,jsonb,text,uuid,uuid)',
    'hon.cancel_school_pay_autopay(text,uuid,jsonb,text,uuid,uuid)','hon.prepare_school_pay_autopay_cycle(text,uuid,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_pay_autopay(text,uuid),hon.read_school_pay_discount_rule(text),
      hon.set_school_pay_discount_rule(text,jsonb,text,uuid,uuid),hon.enroll_school_pay_autopay(text,uuid,jsonb,text,uuid,uuid),
      hon.change_school_pay_autopay_method(text,uuid,jsonb,text,uuid,uuid),hon.set_school_pay_autopay_state(text,uuid,jsonb,text,uuid,uuid),
      hon.cancel_school_pay_autopay(text,uuid,jsonb,text,uuid,uuid),hon.prepare_school_pay_autopay_cycle(text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- B-TUI-2 piece 5a 0337 autopay charges (test mode only): two private tables reached only through four runtime entry
-- points; the attempt, payment-record and invoice guards and the helpers are private. HON takes no fee.
DO $$ DECLARE r text; t text; col text; f text; BEGIN
  IF to_regclass('hon.school_pay_charge_attempts') IS NULL THEN RAISE EXCEPTION 'Apply migration 0337 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.school_pay_charge_attempts','hon.school_pay_charge_events'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=t::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON %s FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
        EXECUTE format('REVOKE ALL (%I) ON %s FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_pay_charge_attempt()','hon.school_pay_invoice_charge_open(uuid)','hon.guard_school_pay_charge_payment_record()',
    'hon.guard_school_pay_charge_invoice()','hon.school_pay_charge_json(hon.school_pay_charge_attempts)',
    'hon.school_pay_charge_record(uuid,hon.school_pay_charge_attempts,text,jsonb,text,uuid,uuid)','hon.school_pay_lock_charge(uuid,integer)',
    'hon.school_pay_charge_outcome_ok(jsonb)','hon.school_pay_charge_settle(hon.school_pay_charge_attempts,jsonb,uuid,text,uuid,uuid)',
    'hon.read_school_pay_autopay_charges(text,uuid)','hon.read_school_pay_charge_attempt(text,uuid)',
    'hon.begin_school_pay_charge(text,uuid,jsonb,text,uuid,uuid)','hon.finish_school_pay_charge(text,uuid,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_pay_autopay_charges(text,uuid),hon.read_school_pay_charge_attempt(text,uuid),
      hon.begin_school_pay_charge(text,uuid,jsonb,text,uuid,uuid),hon.finish_school_pay_charge(text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- B-TUI-2 piece 5b 0758 school payment provider events (Stripe Connect, test mode only): one private append-only table;
-- the provider-charge read and the event record are the only runtime entry points (no tenant settings; the API checks the
-- provider signature first). The two helpers are private. HON takes no fee.
DO $$ DECLARE r text; col text; f text; BEGIN
  IF to_regclass('hon.school_pay_provider_events') IS NULL THEN RAISE EXCEPTION 'Apply migration 0758 first'; END IF;
  REVOKE ALL ON TABLE hon.school_pay_provider_events FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_pay_provider_events FROM %I',r);
  END LOOP;
  FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.school_pay_provider_events'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.school_pay_provider_events FROM PUBLIC',col);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.school_pay_provider_events FROM %I',col,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.school_pay_provider_event_json(hon.school_pay_provider_events)','hon.school_pay_provider_attempt(text,text,uuid)',
    'hon.read_school_pay_provider_charge(jsonb)','hon.record_school_pay_provider_event(jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_pay_provider_charge(jsonb),hon.record_school_pay_provider_event(jsonb) TO hon_runtime;
  END IF;
END $$;

-- B-TUI-2 piece 5c-1 0759 school pay retry policy and failed payments (test mode only): one private append-only table;
-- the policy read and set and the failed-payments read are the only runtime entry points. Nothing charges. No fee.
DO $$ DECLARE r text; col text; f text; BEGIN
  IF to_regclass('hon.school_pay_retry_policies') IS NULL THEN RAISE EXCEPTION 'Apply migration 0759 first'; END IF;
  REVOKE ALL ON TABLE hon.school_pay_retry_policies FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_pay_retry_policies FROM %I',r);
  END LOOP;
  FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.school_pay_retry_policies'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.school_pay_retry_policies FROM PUBLIC',col);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.school_pay_retry_policies FROM %I',col,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.school_pay_retry_policy_json()','hon.school_pay_cycle_retry(uuid,jsonb,text)',
    'hon.read_school_pay_retry_policy(text)','hon.set_school_pay_retry_policy(text,jsonb,text,uuid,uuid)','hon.read_school_pay_failed_payments(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_pay_retry_policy(text),hon.set_school_pay_retry_policy(text,jsonb,text,uuid,uuid),
      hon.read_school_pay_failed_payments(text) TO hon_runtime;
  END IF;
END $$;

-- B-TUI-2 piece 5c-2 0760 school autopay runner (test mode only): no table; the runner's six entry points are the only
-- runtime functions. They act only in the runner context (fixed INTEGRATION principal, source AUTOPAY_RUNNER). No fee.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.begin_school_pay_runner_charge(uuid,text,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0760 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.require_school_pay_runner()','hon.school_pay_runner_school_ok(uuid,uuid)','hon.school_pay_runner_cycle_due(uuid,text,jsonb)',
    'hon.school_pay_runner_context(hon.school_pay_charge_attempts)','hon.read_school_pay_runner_schools(jsonb)','hon.read_school_pay_runner_work()',
    'hon.prepare_school_pay_runner_cycle(uuid,uuid)','hon.begin_school_pay_runner_charge(uuid,text,uuid)','hon.read_school_pay_runner_attempt(uuid)',
    'hon.finish_school_pay_runner_charge(uuid,jsonb,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_pay_runner_schools(jsonb),hon.read_school_pay_runner_work(),hon.prepare_school_pay_runner_cycle(uuid,uuid),
      hon.begin_school_pay_runner_charge(uuid,text,uuid),hon.read_school_pay_runner_attempt(uuid),hon.finish_school_pay_runner_charge(uuid,jsonb,uuid) TO hon_runtime;
  END IF;
END $$;

-- B-TUI-2 piece 5d-2 0761 school pay charge reviews (test mode only): one private forced-RLS table; the review read and
-- resolve are the only runtime entry points. Reviews open from triggers. Nothing charges or refunds. No fee.
DO $$ DECLARE r text; col text; f text; BEGIN
  IF to_regclass('hon.school_pay_charge_reviews') IS NULL THEN RAISE EXCEPTION 'Apply migration 0761 first'; END IF;
  REVOKE ALL ON TABLE hon.school_pay_charge_reviews FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_pay_charge_reviews FROM %I',r);
  END LOOP;
  FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.school_pay_charge_reviews'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.school_pay_charge_reviews FROM PUBLIC',col);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.school_pay_charge_reviews FROM %I',col,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_pay_charge_review()','hon.school_pay_open_charge_review(uuid,text)','hon.school_pay_review_conflict_event()',
    'hon.school_pay_review_paid_invoice()','hon.guard_school_pay_reviewed_cycle_charge()','hon.school_pay_charge_review_json(hon.school_pay_charge_reviews)',
    'hon.read_school_pay_charge_reviews(text)','hon.resolve_school_pay_charge_review(text,uuid,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_pay_charge_reviews(text),hon.resolve_school_pay_charge_review(text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- D11-B 0246 HON OS free trial: two private forced-RLS tables; starting a trial and its read are the only runtime entry
-- points. The trial program row has no runtime write path (TEST_MODE only by the migration owner of a test database).
DO $$ DECLARE t text; r text; f text; c text; BEGIN
  IF to_regprocedure('hon.start_hon_os_trial(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply free trial runtime migration 0246 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon_os_trial_program','hon_os_trial_enrollments'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
    FOR c IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',c,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',c,t,r); END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon_os_trial_open()','hon_os_trial_live(uuid,timestamptz)','hon_os_trial_json(hon.hon_os_trial_enrollments)',
    'hon_os_trial_campaign_offer(uuid,timestamptz)','start_hon_os_trial(text,jsonb,uuid)','read_hon_os_trial(text)','guard_hon_os_trial_checkout()',
    'ai_spend_allowed(uuid,timestamptz,text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.start_hon_os_trial(text,jsonb,uuid),hon.read_hon_os_trial(text) TO hon_runtime;
  END IF;
END $$;

-- 0274 HON OS admission limits: two private forced-RLS tables; the HQ read, the HQ owner change and the post-refusal
-- record are the only runtime entry points. The database re-checks HQ authority and the limit in force on every call.
DO $$ DECLARE t text; r text; f text; BEGIN
  IF to_regprocedure('hon.set_hon_os_admission_limits(text,jsonb,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply admission limits migration 0274 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon_os_admission_limit_versions','hon_os_admission_refusals'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['set_hon_os_admission_limits(text,jsonb,uuid,uuid,uuid)','record_hon_os_admission_refusal(text)','read_hon_os_admission_status(text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.set_hon_os_admission_limits(text,jsonb,uuid,uuid,uuid),hon.record_hon_os_admission_refusal(text),hon.read_hon_os_admission_status(text) TO hon_runtime;
  END IF;
END $$;

-- B-SCH-3 0261 sale-day and event slot booking: four private forced-RLS tables, private helpers and eight runtime entry points
-- (five staff, three public). The runtime has no table privilege.
DO $$ DECLARE r text; t text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['school_events','school_event_slots','school_event_bookings','school_event_rates'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.school_event_text_ok(text,integer,integer)','hon.guard_school_event()','hon.guard_school_event_booking()',
    'hon.school_event_slot_taken(uuid)','hon.school_event_json(hon.school_events)','hon.school_event_booking_json(hon.school_event_bookings)',
    'hon.school_event_input(jsonb)','hon.school_event_command_finish(text,text,uuid,jsonb,text,text,uuid,jsonb,jsonb,text,integer,uuid,uuid)',
    'hon.save_school_event(text,uuid,jsonb,text,uuid,uuid)','hon.set_school_event_status(text,uuid,jsonb,text,uuid,uuid)',
    'hon.set_school_event_booking_status(text,uuid,jsonb,text,uuid,uuid)','hon.read_school_events(text)','hon.read_school_event(text,uuid)',
    'hon.take_school_event_rate(uuid,text,integer)','hon.public_school_event(text)','hon.read_public_school_event(text)',
    'hon.school_event_booking_input(jsonb)','hon.book_public_school_event(text,jsonb,text)','hon.cancel_public_school_event_booking(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.save_school_event(text,uuid,jsonb,text,uuid,uuid),hon.set_school_event_status(text,uuid,jsonb,text,uuid,uuid),
      hon.set_school_event_booking_status(text,uuid,jsonb,text,uuid,uuid),hon.read_school_events(text),hon.read_school_event(text,uuid),
      hon.read_public_school_event(text),hon.book_public_school_event(text,jsonb,text),hon.cancel_public_school_event_booking(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- 0259 Maya at-risk students (M1, read-only): one runtime entry point; the actor and tuition helpers are private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_maya_at_risk_students(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0259 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.require_maya_actor(text,text)','hon.maya_reader_sees_tuition(text)','hon.read_maya_at_risk_students(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_maya_at_risk_students(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- 0248 school texting numbers: school staff read their sender and inbound keyword records through forced RLS;
-- the runtime calls only the HQ-owner sender command. Inbound keywords are worker-only (013).
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.record_inbound_text_keyword(text,text,text,text,timestamptz)') IS NULL THEN RAISE EXCEPTION 'Apply texting migration 0248 first'; END IF;
  REVOKE ALL ON TABLE hon.school_text_senders, hon.inbound_text_keywords FROM hon_runtime;
  GRANT SELECT ON TABLE hon.school_text_senders, hon.inbound_text_keywords TO hon_runtime;
  REVOKE ALL ON FUNCTION hon.set_school_text_sender_from_hq(text,uuid,text,text,text,boolean,integer) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION hon.set_school_text_sender_from_hq(text,uuid,text,text,text,boolean,integer) TO hon_runtime;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.set_school_text_sender_from_hq(text,uuid,text,text,text,boolean,integer) FROM '||quote_ident(r);
  END LOOP;
  REVOKE ALL ON FUNCTION hon.record_inbound_text_keyword(text,text,text,text,timestamptz) FROM PUBLIC, hon_runtime;
  REVOKE ALL ON FUNCTION hon.claim_communication_deliveries(text[],integer,integer) FROM PUBLIC, hon_runtime;
END $$;

-- 0263 HQ Ask HON + HQ AI text budget: tables reached only through five runtime entry points; authority, facts, limits
-- and projections are private.
DO $$ DECLARE r text; t text; f text; BEGIN
  IF to_regclass('hon.hq_hon_turns') IS NULL THEN RAISE EXCEPTION 'Apply migration 0263 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hq_hon_budget_periods','hq_hon_budget_changes','hq_hon_turns','hq_hon_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['guard_hq_hon_record()','guard_hq_hon_evidence()','hq_hon_permission_held(uuid,text)','hq_hon_owner_eligible(uuid)',
    'require_hq_hon_actor(text,boolean)','hq_hon_agent_permission(text)','hq_hon_agent_facts(text,text)','hq_hon_period(timestamptz)',
    'hq_hon_lock_period(date)','hq_hon_mode_limits(text)','hq_hon_budget_json(date)','hq_hon_turn_json(hon.hq_hon_turns,uuid)',
    'hq_hon_claim(uuid,uuid,text,text)','hq_hon_text(jsonb,text,integer,integer)','hq_hon_expected(jsonb)',
    'set_hq_hon_budget(text,jsonb,uuid)','ask_hq_hon(text,jsonb,uuid)','record_hq_hon_result(text,uuid,jsonb)',
    'resolve_hq_hon_turn(text,uuid,jsonb,uuid)','read_hq_hon_conversation(text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.set_hq_hon_budget(text,jsonb,uuid), hon.ask_hq_hon(text,jsonb,uuid), hon.record_hq_hon_result(text,uuid,jsonb),
      hon.resolve_hq_hon_turn(text,uuid,jsonb,uuid), hon.read_hq_hon_conversation(text) TO hon_runtime;
  END IF;
END $$;

-- B-TUI-1b 0280 school invoice list: one read-only runtime entry point; it reuses the 0240 private tuition helpers.
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.read_school_invoices(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0280 first'; END IF;
  REVOKE ALL ON FUNCTION hon.read_school_invoices(text,jsonb) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.read_school_invoices(text,jsonb) FROM %I',r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_invoices(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- 0249 missed-call text-back: school staff read their missed calls only through the entitlement-gated definer list;
-- the runtime calls only the HQ-owner settings command. Routing, recording and text-back are worker-only (013).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.record_missed_call(text,text,text,text,timestamptz)') IS NULL THEN RAISE EXCEPTION 'Apply missed-call migration 0249 first'; END IF;
  REVOKE ALL ON TABLE hon.missed_calls FROM hon_runtime;
  GRANT EXECUTE ON FUNCTION hon.set_school_missed_call_settings_from_hq(text,uuid,text,boolean,integer), hon.read_school_missed_calls(text,uuid,integer) TO hon_runtime;
  FOREACH f IN ARRAY ARRAY['hon.read_missed_call_route(text)','hon.record_missed_call(text,text,text,text,timestamptz)',
    'hon.claim_missed_call_text_backs(integer,integer)','hon.record_missed_call_text_back_result(uuid,uuid,text,text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION '||f||' FROM PUBLIC, hon_runtime';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION '||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
END $$;

-- 0250 Zernio lead intake: the runtime has no access to the form-mapping or receipt tables (no school screen
-- reads them yet); it calls only the HQ-owner mapping command. Lead recording is worker-only (013).
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.record_zernio_lead(text,text,text,text,jsonb,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply Zernio lead migration 0250 first'; END IF;
  REVOKE ALL ON TABLE hon.zernio_lead_forms, hon.zernio_lead_receipts FROM hon_runtime;
  GRANT EXECUTE ON FUNCTION hon.set_zernio_lead_form_from_hq(text,uuid,text,text,uuid,uuid,jsonb,text,integer) TO hon_runtime;
  REVOKE ALL ON FUNCTION hon.record_zernio_lead(text,text,text,text,jsonb,jsonb) FROM PUBLIC, hon_runtime;
  REVOKE ALL ON FUNCTION hon.zernio_valid_field_map(jsonb) FROM PUBLIC, hon_runtime;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.record_zernio_lead(text,text,text,text,jsonb,jsonb), hon.set_zernio_lead_form_from_hq(text,uuid,text,text,uuid,uuid,jsonb,text,integer) FROM '||quote_ident(r);
  END LOOP;
END $$;
-- R1 0287 task-class routing: the category mapping is internal to the planner; plan_ai_invocation's grant is unchanged.
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.ai_route_task_category(text,text)') IS NULL THEN RAISE EXCEPTION 'Apply R1 migration 0287 first'; END IF;
  REVOKE ALL ON FUNCTION hon.ai_route_task_category(text,text) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.ai_route_task_category(text,text) FROM '||quote_ident(r);
  END LOOP;
END $$;
-- R2 0288 per-school AI cost ceiling: only the HQ command and read reach the runtime; the decision helpers are internal.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.command_ai_school_cost_limit(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply R2 migration 0288 first'; END IF;
  FOREACH f IN ARRAY ARRAY['ai_school_spend_decision(uuid,uuid,timestamptz,text)','ai_school_committed_cost_micros(uuid,uuid,timestamptz)',
    'ai_school_cost_level(bigint,bigint)','ai_org_spend_allowed(uuid,timestamptz,text)','ai_school_trial_default_ceiling_micros()','ai_school_default_ceiling_for(uuid,timestamptz)',
    'ai_spend_allowed(uuid,uuid,timestamptz,text)','ai_school_creative_guard()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.command_ai_school_cost_limit(text,jsonb,uuid), hon.read_ai_school_cost_limits_from_hq(text) TO hon_runtime;
  END IF;
END $$;

-- 0286 school booking types: three private forced-RLS tables, private helpers and eight runtime entry points
-- (five staff, three public). The runtime has no table privilege.
DO $$ DECLARE r text; t text; f text; BEGIN
  IF to_regclass('hon.school_booking_types') IS NULL THEN RAISE EXCEPTION 'Apply migration 0286 first'; END IF;
  FOREACH t IN ARRAY ARRAY['school_booking_types','school_booking_type_bookings','school_booking_type_rates'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.school_booking_text_ok(text,integer)','hon.guard_school_booking_type()','hon.guard_school_booking_type_booking()','hon.school_booking_type_utc(timestamp with time zone)','hon.school_booking_type_taken(uuid,timestamp with time zone)','hon.school_booking_type_times(hon.school_booking_types,text,integer)','hon.school_booking_type_time_ok(hon.school_booking_types,text,timestamp with time zone)','hon.school_booking_type_json(hon.school_booking_types)','hon.school_booking_type_booking_json(hon.school_booking_type_bookings)','hon.school_booking_type_input(jsonb)','hon.school_booking_type_command_finish(text,text,uuid,jsonb,text,text,uuid,jsonb,jsonb,text,integer,uuid,uuid)','hon.save_school_booking_type(text,uuid,jsonb,text,uuid,uuid)','hon.set_school_booking_type_status(text,uuid,jsonb,text,uuid,uuid)','hon.set_school_booking_type_booking_status(text,uuid,jsonb,text,uuid,uuid)','hon.read_school_booking_types(text)','hon.read_school_booking_type(text,uuid)','hon.take_school_booking_type_rate(uuid,text,integer)','hon.public_school_booking_type(text)','hon.read_public_school_booking_type(text)','hon.school_booking_type_booking_input(hon.school_booking_types,jsonb)','hon.book_public_school_booking_type(text,jsonb,text)','hon.cancel_public_school_booking_type_booking(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.save_school_booking_type(text,uuid,jsonb,text,uuid,uuid),hon.set_school_booking_type_status(text,uuid,jsonb,text,uuid,uuid),
      hon.set_school_booking_type_booking_status(text,uuid,jsonb,text,uuid,uuid),hon.read_school_booking_types(text),hon.read_school_booking_type(text,uuid),
      hon.read_public_school_booking_type(text),hon.book_public_school_booking_type(text,jsonb,text),hon.cancel_public_school_booking_type_booking(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- HQ-COMM 0281 HQ texting and email: no table privileges; five commands and two reads are the only runtime boundary.
-- The delivery worker functions belong to hon_communication_worker (013) and are never granted to the runtime.
DO $$ DECLARE t text; r text; BEGIN
  IF to_regprocedure('hon.create_hq_message(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply HQ communications migration 0281 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hq_communication_senders','hq_messages','hq_message_deliveries','hq_message_delivery_events','hq_contact_preferences','hq_communication_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  REVOKE ALL ON FUNCTION hon.reconcile_expired_hq_message_leases(integer), hon.claim_hq_message_deliveries(text[],integer,integer),
    hon.record_hq_message_send_result(uuid,uuid,text,text,text,text,integer,text,text,integer),
    hon.record_hq_message_provider_event(text,text,text,uuid,text,timestamptz,bigint) FROM hon_runtime;
  GRANT EXECUTE ON FUNCTION hon.set_hq_communication_sender(text,jsonb,uuid), hon.retire_hq_communication_sender(text,uuid,uuid),
    hon.create_hq_message(text,jsonb,uuid), hon.queue_hq_message(text,uuid,jsonb,uuid), hon.cancel_hq_message(text,uuid,jsonb,uuid),
    hon.read_hq_communications(text,uuid,timestamptz,uuid,integer), hon.read_hq_message(text,uuid) TO hon_runtime;
END $$;

-- HQ-COMM 0282 Texts from HON HQ: a person's own phone. No table privileges; the person's own read and three commands.
-- The inbound-text function belongs to hon_communication_worker (013) and is never granted to the runtime.
DO $$ DECLARE t text; r text; BEGIN
  IF to_regprocedure('hon.start_my_hq_phone(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply HQ contact phone migration 0282 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hq_contact_phones','hq_inbound_texts','hq_contact_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  REVOKE ALL ON FUNCTION hon.record_hq_inbound_text(text,text,text,text,text,timestamptz) FROM hon_runtime;
  GRANT EXECUTE ON FUNCTION hon.read_my_hq_contact(text), hon.start_my_hq_phone(text,jsonb,uuid), hon.set_my_hq_texting(text,jsonb,uuid),
    hon.remove_my_hq_phone(text,jsonb,uuid) TO hon_runtime;
END $$;

-- HQ blasts 0712: no table privileges; four HQ-owner commands and five reads. The claim and opens/clicks stay the worker's (013).
DO $$ DECLARE t text; r text; BEGIN
  IF to_regprocedure('hon.send_hq_blast(text,jsonb,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply HQ blasts migration 0712 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hq_blasts','hq_blast_schools','hq_blast_requests','hq_blast_events','hq_blast_outbox',
      'hq_blast_templates','hq_blast_template_requests','hq_blast_template_events','hq_blast_engagements'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I', t, r); END LOOP;
  END LOOP;
  REVOKE ALL ON FUNCTION hon.hq_blast_resolve(jsonb,text), hon.hq_blast_json(hon.hq_blasts), hon.hq_blast_results_json(uuid),
    hon.hq_blast_template_json(hon.hq_blast_templates), hon.record_hq_blast_engagement(text,text,text,uuid,text,timestamptz) FROM PUBLIC, hon_runtime;
  GRANT EXECUTE ON FUNCTION hon.save_hq_blast(text,jsonb,uuid,uuid,uuid), hon.send_hq_blast(text,jsonb,uuid,uuid,uuid),
    hon.cancel_hq_blast(text,jsonb,uuid,uuid,uuid), hon.read_hq_blasts(text), hon.read_hq_blast(text,uuid),
    hon.read_hq_blast_audience(text,uuid), hon.read_hq_blast_options(text,text), hon.save_hq_blast_template(text,jsonb,uuid,uuid,uuid),
    hon.read_hq_blast_templates(text) TO hon_runtime;
END $$;

-- HQ inbox 0698 owners' text replies: no table privileges; one read. The inbound function stays the worker's (013).
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.read_hq_replies(text,uuid,integer)') IS NULL THEN RAISE EXCEPTION 'Apply HQ inbound owner replies migration 0698 first'; END IF;
  ALTER TABLE hon.hq_inbound_replies ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.hq_inbound_replies FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON hon.hq_inbound_replies FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.hq_inbound_replies FROM %I',r); END LOOP;
  REVOKE ALL ON FUNCTION hon.hq_inbound_reply_json(hon.hq_inbound_replies) FROM PUBLIC, hon_runtime;
  GRANT EXECUTE ON FUNCTION hon.read_hq_replies(text,uuid,integer) TO hon_runtime;
END $$;

-- HQ-NUM 0704 HQ "Buy a number": no table privileges; the HQ owner's read and three commands. The projection stays private.
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.start_hq_number_order(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply HQ number orders migration 0704 first'; END IF;
  ALTER TABLE hon.hq_number_orders ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.hq_number_orders FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON hon.hq_number_orders FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.hq_number_orders FROM %I',r); END LOOP;
  REVOKE ALL ON FUNCTION hon.hq_number_order_json(hon.hq_number_orders), hon.guard_hq_number_order() FROM PUBLIC, hon_runtime;
  GRANT EXECUTE ON FUNCTION hon.start_hq_number_order(text,jsonb,uuid), hon.claim_hq_number_order(text,uuid), hon.finish_hq_number_order(text,uuid,jsonb),
    hon.read_hq_number_orders(text) TO hon_runtime;
END $$;

-- HQ-COMM 0283 HON prospects and their consent: no table privileges; HQ marketing reads and three commands.
DO $$ DECLARE t text; r text; BEGIN
  IF to_regprocedure('hon.create_hq_prospect(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply HQ prospects migration 0283 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hq_prospects','hq_prospect_consents','hq_prospect_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.create_hq_prospect(text,jsonb,uuid), hon.update_hq_prospect(text,uuid,jsonb,uuid),
    hon.record_hq_prospect_consent(text,uuid,jsonb,uuid), hon.read_hq_prospects(text,text,uuid,timestamptz,uuid,integer),
    hon.read_hq_prospect(text,uuid) TO hon_runtime;
END $$;
-- 0310 organization agent budget removed for paying organizations: the override table and helpers are migration-owner only.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.ai_org_agent_ceiling_overrides') IS NULL THEN RAISE EXCEPTION 'Apply migration 0310 first'; END IF;
  REVOKE ALL ON TABLE hon.ai_org_agent_ceiling_overrides FROM PUBLIC;
  FOREACH f IN ARRAY ARRAY['ai_org_no_ceiling_units()','ai_org_paid_ceiling(uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.ai_org_agent_ceiling_overrides FROM '||quote_ident(r);
    FOREACH f IN ARRAY ARRAY['ai_org_no_ceiling_units()','ai_org_paid_ceiling(uuid)'] LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
END $$;
-- 0333 class and attendance-history import: four private tables reached only through six runtime entry points.
DO $$ DECLARE r text; t text; f text; BEGIN
  IF to_regclass('hon.history_import_batches') IS NULL THEN RAISE EXCEPTION 'Apply migration 0333 first'; END IF;
  FOREACH t IN ARRAY ARRAY['history_import_batches','history_import_rows','history_import_requests','imported_attendance_history'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.stage_history_import(text,jsonb,text,uuid,uuid),hon.decide_history_import(text,jsonb,text,uuid,uuid),
      hon.finalize_history_import(text,jsonb,text,uuid,uuid),hon.read_history_imports(text),hon.read_history_import(text,uuid),
      hon.read_imported_attendance(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0328 HQ usage specialist attribution: the attribution helper is migration-owner only (the HQ usage read keeps its grant).
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.ai_usage_reply_agent(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0328 first'; END IF;
  REVOKE ALL ON FUNCTION hon.ai_usage_reply_agent(text) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.ai_usage_reply_agent(text) FROM '||quote_ident(r);
  END LOOP;
END $$;

-- B-TUI-2 piece 3 0321 payer saved methods (test mode only): four private tables reached only through six runtime entry
-- points; guards, validators and helpers are private.
DO $$ DECLARE r text; t text; col text; f text; BEGIN
  IF to_regclass('hon.school_pay_methods') IS NULL THEN RAISE EXCEPTION 'Apply migration 0321 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.school_pay_customers','hon.school_pay_method_setups','hon.school_pay_methods','hon.school_pay_method_events'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=t::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON %s FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
        EXECUTE format('REVOKE ALL (%I) ON %s FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_pay_method_setup()','hon.guard_school_pay_method()','hon.require_school_pay_method_actor(text,text)',
    'hon.require_school_pay_method_reader(text)','hon.school_pay_instant(timestamp with time zone)','hon.school_pay_method_json(hon.school_pay_methods)',
    'hon.school_pay_setup_json(hon.school_pay_method_setups)','hon.school_pay_method_observation_ok(jsonb)','hon.school_pay_method_begin(text,text,text)',
    'hon.school_pay_method_record(uuid,uuid,text,uuid,integer,text,text,jsonb,jsonb,uuid,uuid)','hon.school_pay_method_complete(text,text,uuid,jsonb)',
    'hon.school_pay_lock_payer(uuid)','hon.school_pay_lock_method(uuid,integer)','hon.read_school_pay_payer_methods(text,uuid)',
    'hon.read_school_pay_expiring_methods(text)','hon.start_school_pay_method_setup(text,jsonb,text,uuid,uuid)',
    'hon.finish_school_pay_method_setup(text,uuid,jsonb,text,uuid,uuid)','hon.set_default_school_pay_method(text,uuid,jsonb,text,uuid,uuid)',
    'hon.remove_school_pay_method(text,uuid,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_pay_payer_methods(text,uuid),hon.read_school_pay_expiring_methods(text),
      hon.start_school_pay_method_setup(text,jsonb,text,uuid,uuid),hon.finish_school_pay_method_setup(text,uuid,jsonb,text,uuid,uuid),
      hon.set_default_school_pay_method(text,uuid,jsonb,text,uuid,uuid),hon.remove_school_pay_method(text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- B-HQ-2b 0327 HQ school health: two read-only entry points; the reader rule and facts helpers are internal.
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['require_hq_health_actor(text)','hq_school_health_facts(uuid,timestamptz)','read_hq_school_health(text,uuid)',
    'read_hq_schools_needing_attention(text,integer)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_hq_school_health(text,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_hq_schools_needing_attention(text,integer) TO hon_runtime;
  END IF;
END $$;
-- B-HQ-3 0326 HQ business numbers: one read entry point; the price helper stays internal.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_hq_business_numbers(text,integer)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0326 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hq_business_monthly_minor(jsonb)','read_hq_business_numbers(text,integer)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r); END LOOP;
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.read_hq_business_numbers(text,integer) TO hon_runtime;
END $$;

-- R1 0331 school reports: one read-only runtime entry point; the actor check and the period builder are private. The
-- runtime gains no table privilege.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_school_reports(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0331 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.require_school_reports_actor(text)','hon.school_report_periods(uuid,uuid,text,integer,timestamptz)',
    'hon.read_school_reports(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_reports(text,jsonb) TO hon_runtime;
  END IF;
END $$;
-- 0336 reduced-AI mode (RA-1): the attempt evidence is migration-owner only; the runtime may only reopen its own reply once.
DO $$ DECLARE r text; BEGIN
  IF to_regclass('hon.ai_route_unavailable_attempts') IS NULL THEN RAISE EXCEPTION 'Apply migration 0336 first'; END IF;
  REVOKE ALL ON TABLE hon.ai_route_unavailable_attempts FROM PUBLIC;
  REVOKE ALL ON FUNCTION hon.ai_route_unavailable_attempts_immutable() FROM PUBLIC;
  REVOKE ALL ON FUNCTION hon.reopen_hon_reply_for_fallback(text,uuid) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.ai_route_unavailable_attempts FROM '||quote_ident(r);
    EXECUTE 'REVOKE ALL ON FUNCTION hon.ai_route_unavailable_attempts_immutable() FROM '||quote_ident(r);
    EXECUTE 'REVOKE ALL ON FUNCTION hon.reopen_hon_reply_for_fallback(text,uuid) FROM '||quote_ident(r);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.reopen_hon_reply_for_fallback(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0338 HQ executive workspace Performance: one read-only HQ aggregate, runtime EXECUTE only.
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.read_hq_hon_agent_performance(text,text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0338 first'; END IF;
  REVOKE ALL ON FUNCTION hon.read_hq_hon_agent_performance(text,text) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.read_hq_hon_agent_performance(text,text) FROM '||quote_ident(r);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_hq_hon_agent_performance(text,text) TO hon_runtime;
  END IF;
END $$;

-- 0323 school onboarding answers and computed setup progress: exactly two runtime entry points, no table privilege.
DO $$ DECLARE r text; BEGIN
  IF to_regclass('hon.school_onboarding_profiles') IS NULL THEN RAISE EXCEPTION 'Apply migration 0323 first'; END IF;
  REVOKE ALL ON TABLE hon.school_onboarding_profiles, hon.school_onboarding_requests FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.school_onboarding_profiles, hon.school_onboarding_requests FROM '||quote_ident(r);
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.save_school_onboarding(text,jsonb,text,uuid,uuid), hon.read_school_onboarding(text) TO hon_runtime;
END $$;
-- 0335 school support requests: exactly three runtime entry points, no table privilege.
DO $$ DECLARE r text; BEGIN
  IF to_regclass('hon.school_support_requests') IS NULL THEN RAISE EXCEPTION 'Apply migration 0335 first'; END IF;
  REVOKE ALL ON TABLE hon.school_support_requests, hon.school_support_commands FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.school_support_requests, hon.school_support_commands FROM '||quote_ident(r);
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.submit_school_support_request(text,jsonb,text,uuid,uuid), hon.add_school_support_message(text,uuid,jsonb,text,uuid,uuid),
    hon.read_school_support_requests(text) TO hon_runtime;
END $$;
-- 0329 parent class booking: private helpers and three runtime entry points (choices, book, cancel). No table privilege.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.book_parent_class_session(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0329 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.parent_class_booking_scope(text,boolean)','hon.parent_class_booking_child_ok(uuid,uuid)','hon.parent_class_booking_session_ok(uuid,hon.class_sessions)','hon.parent_class_booking_seats(uuid)','hon.parent_class_booking_json(hon.class_bookings,hon.class_sessions)','hon.parent_class_booking_begin(text,text,text)','hon.parent_class_booking_finish(text,text,uuid,jsonb,text,uuid,jsonb,jsonb,text,integer,uuid,uuid)','hon.read_parent_class_booking_choices(text)','hon.book_parent_class_session(text,jsonb,text,uuid,uuid)','hon.cancel_parent_class_booking(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_parent_class_booking_choices(text),hon.book_parent_class_session(text,jsonb,text,uuid,uuid),
      hon.cancel_parent_class_booking(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0351 school Twilio subaccounts: no runtime access to the table or any of its five worker functions (013 grants them
-- to hon_communication_worker only).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.school_twilio_accounts') IS NULL THEN RAISE EXCEPTION 'Apply migration 0351 first'; END IF;
  REVOKE ALL ON TABLE hon.school_twilio_accounts FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.school_twilio_accounts FROM '||quote_ident(r);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.begin_school_twilio_account(uuid,integer)','hon.complete_school_twilio_account(uuid,uuid,text,text,text)',
    'hon.read_twilio_webhook_account(text)','hon.read_twilio_send_account(uuid,text)','hon.twilio_number_in_account(text,text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION '||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION '||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
END $$;
-- 0347 school social connections: exactly six runtime entry points, no table privilege.
DO $$ DECLARE r text; BEGIN
  IF to_regclass('hon.school_social_accounts') IS NULL THEN RAISE EXCEPTION 'Apply migration 0347 first'; END IF;
  REVOKE ALL ON TABLE hon.school_social_profiles, hon.school_social_accounts, hon.school_social_connect_intents, hon.school_social_commands FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.school_social_profiles, hon.school_social_accounts, hon.school_social_connect_intents, hon.school_social_commands FROM '||quote_ident(r);
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.read_school_social_accounts(text), hon.start_school_social_connect(text,jsonb,text,uuid,uuid),
    hon.record_school_social_profile(text,uuid,text,uuid,uuid), hon.claim_school_social_connect(text,text,uuid,uuid),
    hon.record_school_social_accounts(text,uuid,jsonb,uuid,uuid), hon.change_school_social_account(text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
END $$;
-- 0348 school social posts: exactly six runtime entry points, no table privilege (the worker functions go to the 013 worker role only).
DO $$ DECLARE r text; BEGIN
  IF to_regclass('hon.school_social_posts') IS NULL THEN RAISE EXCEPTION 'Apply migration 0348 first'; END IF;
  REVOKE ALL ON TABLE hon.school_social_posts, hon.school_social_post_targets, hon.school_social_post_receipts FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.school_social_posts, hon.school_social_post_targets, hon.school_social_post_receipts FROM '||quote_ident(r);
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.read_school_social_posts(text,timestamptz,timestamptz), hon.create_school_social_post(text,jsonb,text,uuid,uuid),
    hon.edit_school_social_post(text,uuid,jsonb,text,uuid,uuid), hon.approve_school_social_post(text,uuid,jsonb,text,uuid,uuid),
    hon.cancel_school_social_post(text,uuid,jsonb,text,uuid,uuid), hon.resolve_school_social_post_target(text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
END $$;
-- 0352 school number orders: six runtime entry points (owner request/cancel/read/search scope, HQ decide/read), no
-- table privilege; claim/record are worker-only (013); the actor check and JSON helper are private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.school_number_orders') IS NULL THEN RAISE EXCEPTION 'Apply migration 0352 first'; END IF;
  REVOKE ALL ON TABLE hon.school_number_orders FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.school_number_orders FROM '||quote_ident(r);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.require_school_sender_manager(text)','hon.school_number_order_json(hon.school_number_orders)',
    'hon.claim_school_number_purchases(integer,integer)','hon.record_school_number_purchase(uuid,uuid,text,text,text,text,text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION '||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION '||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.authorize_school_number_search(text), hon.request_school_number(text,jsonb,text),
    hon.cancel_school_number_order(text,uuid,integer), hon.read_school_number_orders(text),
    hon.decide_school_number_order_from_hq(text,uuid,text,text,integer), hon.read_hq_school_number_orders(text,text) TO hon_runtime;
END $$;
-- 0358 settle an unsettled school number order: one HQ-owner runtime entry point; the guard trigger stays private.
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.settle_school_number_order_from_hq(text,uuid,text,text,integer)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0358 first'; END IF;
  REVOKE ALL ON FUNCTION hon.settle_school_number_order_from_hq(text,uuid,text,text,integer), hon.guard_school_number_order() FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.settle_school_number_order_from_hq(text,uuid,text,text,integer), hon.guard_school_number_order() FROM '||quote_ident(r);
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.settle_school_number_order_from_hq(text,uuid,text,text,integer) TO hon_runtime;
END $$;
-- 0553 school A2P registrations: five runtime entry points (owner request/cancel/read, HQ decide/read), no table
-- privilege; claim/record are worker-only (013); the owner check, JSON and business helpers and the guard are private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.school_a2p_registrations') IS NULL THEN RAISE EXCEPTION 'Apply migration 0553 first'; END IF;
  REVOKE ALL ON TABLE hon.school_a2p_registrations FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.school_a2p_registrations FROM '||quote_ident(r);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.require_school_a2p_owner(text)','hon.school_a2p_registration_json(hon.school_a2p_registrations)',
    'hon.school_a2p_business(jsonb)','hon.guard_school_a2p_registration()',
    'hon.claim_school_a2p_registrations(integer,integer)','hon.record_school_a2p_progress(uuid,uuid,text,jsonb,text,integer)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION '||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION '||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.request_school_a2p_registration(text,jsonb,text), hon.cancel_school_a2p_registration(text,uuid,integer),
    hon.read_school_a2p_registrations(text), hon.decide_school_a2p_registration_from_hq(text,uuid,text,text,integer),
    hon.read_hq_school_a2p_registrations(text,text) TO hon_runtime;
END $$;
-- 0353 AI on HQ access-exception schools under an HQ-owner monthly limit: only the HQ command and read reach the
-- runtime; the two tables and the decision helpers are internal.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.command_ai_exception_school_allowance(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0353 first'; END IF;
  REVOKE ALL ON TABLE hon.ai_exception_school_allowances, hon.ai_exception_school_allowance_commands FROM PUBLIC;
  FOREACH f IN ARRAY ARRAY['ai_exception_default_allowance_micros()','ai_exception_allowance_micros(uuid,uuid)',
    'ai_org_spend_allowed_for_school(uuid,uuid,timestamptz,text)','guard_ai_exception_school_allowances()','guard_ai_exception_school_allowance_commands()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.ai_exception_school_allowances, hon.ai_exception_school_allowance_commands FROM '||quote_ident(r);
    FOREACH f IN ARRAY ARRAY['ai_exception_default_allowance_micros()','ai_exception_allowance_micros(uuid,uuid)',
      'ai_org_spend_allowed_for_school(uuid,uuid,timestamptz,text)','guard_ai_exception_school_allowances()','guard_ai_exception_school_allowance_commands()'] LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.command_ai_exception_school_allowance(text,jsonb,uuid), hon.read_ai_exception_school_allowances_from_hq(text) TO hon_runtime;
  END IF;
END $$;
-- 0435 school social inbox: exactly eight runtime entry points, no table privilege (the inbound receipt goes to the 013 worker role only).
DO $$ DECLARE r text; BEGIN
  IF to_regclass('hon.school_social_conversations') IS NULL THEN RAISE EXCEPTION 'Apply migration 0435 first'; END IF;
  REVOKE ALL ON TABLE hon.school_social_conversations, hon.school_social_messages, hon.school_social_comment_actions, hon.school_social_inbox_receipts FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.school_social_conversations, hon.school_social_messages, hon.school_social_comment_actions, hon.school_social_inbox_receipts FROM '||quote_ident(r);
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.read_school_social_inbox(text,jsonb), hon.read_school_social_conversation(text,uuid),
    hon.change_school_social_conversation(text,uuid,jsonb,text,uuid,uuid), hon.start_school_social_reply(text,uuid,jsonb,text,uuid,uuid),
    hon.record_school_social_reply_result(text,uuid,uuid,text,text,uuid,uuid), hon.resolve_school_social_message(text,uuid,jsonb,text,uuid,uuid),
    hon.start_school_social_comment_action(text,uuid,jsonb,text,uuid,uuid), hon.record_school_social_comment_action_result(text,uuid,uuid,text,uuid,uuid) TO hon_runtime;
END $$;
-- 0354 creative provider jobs: four private forced-RLS tables, private helpers and the three worker functions (013
-- grants those to hon_communication_worker only); six runtime entry points.
DO $$ DECLARE r text; t text; f text; BEGIN
  IF to_regclass('hon.creative_provider_jobs') IS NULL THEN RAISE EXCEPTION 'Apply migration 0354 first'; END IF;
  FOREACH t IN ARRAY ARRAY['creative_provider_daily_limits','creative_school_daily_caps','creative_limit_commands','creative_provider_jobs'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r);
    END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace
      AND p.proname IN ('guard_creative_limit_commands','guard_creative_limit_rows','guard_creative_provider_job','creative_cap_class','creative_utc_day',
        'creative_school_daily_cap','guard_creative_generation_daily_cap','creative_provider_committed_micros','creative_provider_job_json',
        'creative_record_generation_result','creative_requester_subject','creative_close_provider_job','creative_leased_job','creative_limit_reason_ok',
        'claim_creative_provider_jobs','record_creative_provider_job_poll','record_creative_provider_job_result') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.begin_creative_provider_submission(text,uuid), hon.record_creative_provider_submission(text,uuid,text),
    hon.command_creative_provider_daily_limit(text,jsonb,uuid), hon.command_creative_school_daily_caps(text,jsonb,uuid),
    hon.read_creative_limits_from_hq(text) TO hon_runtime;
END $$;

-- R2 0332 school reports across locations: one read-only runtime entry point; the per-location check is private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_school_reports_locations(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0332 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.school_reports_location_allowed(uuid,uuid,uuid)','hon.read_school_reports_locations(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_reports_locations(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- R3 0520 school reports dashboard: one read-only runtime entry point; the members, income and KPI helpers are private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_school_reports_dashboard(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0520 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.school_dashboard_members(uuid,uuid)','hon.school_dashboard_income(uuid,uuid,text,timestamp with time zone,timestamp with time zone)',
    'hon.school_dashboard_kpis(uuid,uuid,text,timestamp with time zone,timestamp with time zone)','hon.read_school_reports_dashboard(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_reports_dashboard(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- C1 0521 school contacts list: one read-only runtime entry point; the actor check and facts helper are private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_school_contact_list(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0521 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.require_school_contacts_actor(text)','hon.school_contact_facts(uuid,uuid,timestamp with time zone)','hon.read_school_contact_list(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_contact_list(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- C2 0522 school contact card: one read-only runtime entry point; the per-section permission check and time format are private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_school_contact_card(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0522 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.school_contact_card_can(uuid,uuid,uuid,text)','hon.school_contact_card_time(timestamp with time zone)','hon.read_school_contact_card(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_contact_card(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- C3 0523 school contact merge and archive: five runtime entry points (archive read, archive, restore, merge preview,
-- merge); the actor, plans, idempotency and command helper are private; the archive table has no runtime privilege.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_school_contact_archive(text,jsonb)','hon.archive_school_contact(text,jsonb,text,uuid,uuid)',
    'hon.restore_school_contact(text,jsonb,text,uuid,uuid)','hon.read_school_contact_merge(text,jsonb)','hon.merge_school_contacts(text,jsonb,text,uuid,uuid)'];
  fns text[]:=ARRAY['hon.guard_school_contact_archive()','hon.require_school_contact_admin(text,text)','hon.school_contact_admin_begin(uuid,text,text)',
    'hon.school_contact_archive_plan(uuid,uuid,uuid)','hon.school_contact_merge_plan(uuid,uuid,uuid,uuid)','hon.school_contact_admin_person(uuid,uuid,uuid)',
    'hon.school_contact_archive_command(text,jsonb,text,uuid,uuid,boolean)']||entry; BEGIN
  IF to_regprocedure('hon.merge_school_contacts(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0523 first'; END IF;
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  EXECUTE 'REVOKE ALL ON TABLE hon.school_contact_archives FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_contact_archives FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- M-B 0624 new membership and renew from the contact card: two runtime entry points (start options read, start); the actor,
-- facts, program group, overlap trigger and item helpers are private; the card-start table has no runtime privilege.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_person_membership_start(text,jsonb)','hon.start_person_membership(text,jsonb,text,uuid,uuid)'];
  fns text[]:=ARRAY['hon.guard_person_membership_start()','hon.membership_program_group(uuid)','hon.guard_person_membership_overlap()',
    'hon.require_person_membership_actor(text)','hon.person_membership_start_facts(uuid,date)','hon.person_membership_start_item(hon.memberships,text)']||entry; BEGIN
  IF to_regprocedure('hon.start_person_membership(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0624 first'; END IF;
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  EXECUTE 'REVOKE ALL ON TABLE hon.person_membership_starts FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.person_membership_starts FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0330 family messages: private helpers, two private tables and six runtime entry points (parent read/send; staff inbox, thread, mark read, reply).
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regprocedure('hon.reply_family_message(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0330 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.family_message_body_ok(text)','hon.guard_family_message_thread()','hon.family_message_parent_scope(text,boolean)','hon.require_family_messages_actor(text)','hon.family_message_time(timestamp with time zone)','hon.family_message_json(hon.family_messages,uuid)','hon.family_message_list(uuid,uuid)','hon.family_message_unread(hon.family_message_threads)','hon.family_message_read_through(hon.family_message_threads,uuid)','hon.family_message_begin(uuid,text,text)','hon.family_message_append(hon.family_message_threads,uuid,text,text,text,uuid,uuid)','hon.read_parent_family_messages(text)','hon.send_parent_family_message(text,jsonb,text,uuid,uuid)','hon.read_family_message_inbox(text)','hon.read_family_message_thread(text,uuid)','hon.mark_family_message_thread_read(text,jsonb,uuid,uuid)','hon.reply_family_message(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['family_message_threads','family_messages'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY ARRAY['hon.read_parent_family_messages(text)','hon.send_parent_family_message(text,jsonb,text,uuid,uuid)','hon.read_family_message_inbox(text)','hon.read_family_message_thread(text,uuid)','hon.mark_family_message_thread_read(text,jsonb,uuid,uuid)','hon.reply_family_message(text,jsonb,text,uuid,uuid)'] LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0334 membership and opening-balance import: three private tables reached only through five runtime entry points.
DO $$ DECLARE r text; t text; BEGIN
  IF to_regclass('hon.billing_import_batches') IS NULL THEN RAISE EXCEPTION 'Apply migration 0334 first'; END IF;
  FOREACH t IN ARRAY ARRAY['billing_import_batches','billing_import_rows','billing_import_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.stage_billing_import(text,jsonb,text,uuid,uuid),hon.decide_billing_import(text,jsonb,text,uuid,uuid),
      hon.finalize_billing_import(text,jsonb,text,uuid,uuid),hon.read_billing_imports(text),hon.read_billing_import(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0361 school websites: three private tables reached only through three runtime entry points.
DO $$ DECLARE r text; t text; BEGIN
  IF to_regclass('hon.school_websites') IS NULL THEN RAISE EXCEPTION 'Apply migration 0361 first'; END IF;
  FOREACH t IN ARRAY ARRAY['school_websites','school_website_versions','school_website_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_website(text),hon.mutate_school_website(text,text,jsonb,text,uuid,uuid),
      hon.read_published_school_website(text) TO hon_runtime;
  END IF;
END $$;
-- 0364 school conversations: private helpers, two private tables and seven staff runtime entry points (list, detail, reply, update, mark read, link, create lead).
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.read_school_conversations(text,jsonb)','hon.read_school_conversation(text,uuid,uuid)','hon.reply_school_conversation(text,jsonb,text,uuid,uuid)','hon.update_school_conversation(text,jsonb,text,uuid,uuid)','hon.mark_school_conversation_read(text,jsonb,uuid,uuid)','hon.link_school_conversation(text,jsonb,text,uuid,uuid)','hon.create_school_conversation_lead(text,jsonb,text,uuid,uuid)'];
BEGIN
  IF to_regprocedure('hon.reply_school_conversation(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0364 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.conversation_body_ok(text)','hon.conversation_tags_ok(text[])','hon.guard_school_conversation()','hon.conversation_staff_has(uuid,uuid,uuid,text)','hon.require_conversation_actor(text,boolean)','hon.conversation_time(timestamp with time zone)','hon.conversation_row_json(hon.school_conversations)','hon.conversation_message_json(hon.school_conversation_messages)','hon.conversation_contact_json(hon.school_conversations)','hon.conversation_command_begin(uuid,text,text)','hon.conversation_command_finish(uuid,text,hon.school_conversations,text,jsonb,jsonb,text,jsonb,uuid,uuid)','hon.conversation_lock(uuid,integer)','hon.conversation_input_ok(jsonb,text[],text[])','hon.conversation_uuid_ok(jsonb)','hon.record_inbound_conversation_text(text,text,text,integer,text,timestamp with time zone)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['school_conversations','school_conversation_messages'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0733 school website chat: one private table; the runtime gets exactly three public entry points (start, send, read).
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.start_school_web_chat(text,jsonb,bytea)','hon.send_school_web_chat(text,bytea,jsonb)','hon.read_school_web_chat(text,bytea)'];
BEGIN
  IF to_regprocedure('hon.read_school_web_chat(text,bytea)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0733 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_web_chat_message()','hon.guard_school_web_chat_session()','hon.school_web_chat_live(uuid)','hon.school_web_chat_text(jsonb)','hon.school_web_chat_view(hon.school_web_chat_sessions)','hon.school_web_chat_session_for(uuid,bytea)','hon.school_web_chat_record(hon.school_web_chat_sessions,text,text,boolean)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  EXECUTE 'REVOKE ALL ON TABLE hon.school_web_chat_sessions FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.school_web_chat_sessions FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0388 paper import (photos and scans): three private tables reached only through ten runtime entry points; guards,
-- helpers, the erasure and the school-wide expiry purge are migration-owner only.
DO $$ DECLARE r text; t text; f text;
  entry text[]:=ARRAY['hon.create_paper_import(text,jsonb,text,uuid,uuid)','hon.add_paper_import_page(text,uuid,jsonb,text,uuid,uuid)',
    'hon.begin_paper_reading(text,uuid,jsonb,uuid,uuid)','hon.record_paper_reading(text,uuid,jsonb,uuid,uuid)',
    'hon.save_paper_import_table(text,uuid,jsonb,text,uuid,uuid)','hon.send_paper_import(text,uuid,jsonb,text,uuid,uuid)',
    'hon.delete_paper_import(text,uuid,jsonb,text,uuid,uuid)','hon.read_paper_imports(text)','hon.read_paper_import(text,uuid)',
    'hon.read_paper_import_page(text,uuid,integer)'];
BEGIN
  IF to_regclass('hon.paper_import_sets') IS NULL THEN RAISE EXCEPTION 'Apply migration 0388 first'; END IF;
  FOREACH t IN ARRAY ARRAY['paper_import_sets','paper_import_pages','paper_import_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_paper_import()','hon.paper_import_columns(text)','hon.paper_import_cell_ok(jsonb)',
    'hon.paper_import_table_ok(text,jsonb,jsonb)','hon.paper_import_image_clean(text,bytea)','hon.paper_import_summary(hon.paper_import_sets)',
    'hon.paper_import_detail(hon.paper_import_sets)','hon.paper_import_erase(uuid,text,uuid)','hon.paper_import_purge_school(uuid,uuid)',
    'hon.purge_expired_paper_imports()','hon.paper_import_begin(text,text,jsonb,text,uuid,uuid)','hon.require_paper_import_actor(text)',
    'hon.paper_import_finish(text,uuid,text,uuid,text,uuid,uuid,jsonb)','hon.paper_import_lock(uuid,jsonb)','hon.paper_import_csv_field(text)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0390 contact photos: two private tables reached only through three runtime entry points; the guard and helpers are
-- migration-owner only.
DO $$ DECLARE r text; t text; f text;
  entry text[]:=ARRAY['hon.read_person_photo(text,uuid,uuid)','hon.set_person_photo(text,jsonb,uuid)','hon.remove_person_photo(text,jsonb,uuid)'];
BEGIN
  IF to_regclass('hon.person_photos') IS NULL THEN RAISE EXCEPTION 'Apply migration 0390 first'; END IF;
  FOREACH t IN ARRAY ARRAY['person_photos','person_photo_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_person_photo()','hon.person_photo_summary(hon.person_photos)','hon.person_photo_begin(text,text,jsonb,uuid)',
    'hon.person_photo_finish(text,uuid,uuid,uuid,uuid,text,uuid,jsonb,jsonb,jsonb)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0392 school location and biometric jurisdiction notice: four private tables reached only through three runtime entry
-- points; guards, validators, the rule lookup and the shared writer are migration-owner only.
DO $$ DECLARE r text; t text; f text;
  entry text[]:=ARRAY['hon.read_school_location(text)','hon.save_school_location(text,jsonb,text,uuid,uuid)',
    'hon.register_hon_os_school_with_location(text,text,jsonb,uuid)'];
  helpers text[]:=ARRAY['hon.guard_biometric_jurisdiction_data()','hon.school_location_region_ok(text,text)','hon.school_location_text_ok(jsonb,integer,boolean)',
    'hon.school_location_input_ok(jsonb)','hon.guard_school_location()','hon.biometric_locality(text)','hon.biometric_profile_for(text,text,text)',
    'hon.biometric_notice_json(text)','hon.school_location_json(hon.school_locations)','hon.school_location_view(hon.school_locations)',
    'hon.require_school_location_actor(text)','hon.school_location_write(uuid,uuid,uuid,jsonb,integer,text,uuid,uuid)'];
BEGIN
  IF to_regclass('hon.school_locations') IS NULL THEN RAISE EXCEPTION 'Apply migration 0392 first'; END IF;
  FOREACH t IN ARRAY ARRAY['school_locations','school_location_versions','biometric_jurisdiction_profiles','biometric_jurisdiction_rules'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY helpers||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0405 Shopify Connected (SH1): eight private tables reached only through eleven runtime entry points; the guard,
-- helpers and evidence writers are migration-owner only.
DO $$ DECLARE r text; t text; f text;
  entry text[]:=ARRAY['hon.read_shopify(text,uuid)','hon.read_shopify_catalog(text,uuid)','hon.read_shopify_orders(text,uuid)',
    'hon.start_shopify_connect(text,jsonb,text)','hon.claim_shopify_connect(text,jsonb)','hon.record_shopify_connection(text,jsonb)',
    'hon.begin_shopify_sync(text,jsonb)','hon.rotate_shopify_credential(text,jsonb)','hon.record_shopify_sync_page(text,jsonb)',
    'hon.finish_shopify_sync(text,jsonb)','hon.disconnect_shopify(text,jsonb)'];
BEGIN
  IF to_regclass('hon.shopify_connections') IS NULL THEN RAISE EXCEPTION 'Apply migration 0405 first'; END IF;
  FOREACH t IN ARRAY ARRAY['shopify_connections','shopify_credentials','shopify_connect_intents','shopify_syncs','shopify_products',
    'shopify_variants','shopify_orders','shopify_order_lines'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='hon' AND (p.proname LIKE 'shopify\_%' OR p.proname='guard_shopify' OR p.oid::regprocedure::text=ANY(entry)) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0394 attendance cards and scan check-in: six private tables reached only through six runtime entry points; the guard,
-- helpers and the shared check-in path are migration-owner only.
DO $$ DECLARE r text; t text; f text;
  entry text[]:=ARRAY['hon.read_attendance_cards(text)','hon.configure_attendance_cards(text,jsonb,text,uuid,uuid)','hon.issue_attendance_cards(text,jsonb,text,uuid,uuid)','hon.revoke_attendance_card(text,jsonb,text,uuid,uuid)','hon.check_in_with_attendance_card(text,uuid,jsonb,text,uuid,uuid)','hon.set_student_photo_consent(text,jsonb,text,uuid,uuid)'];
BEGIN
  IF to_regclass('hon.attendance_cards') IS NULL THEN RAISE EXCEPTION 'Apply migration 0394 first'; END IF;
  FOREACH t IN ARRAY ARRAY['attendance_card_settings','attendance_cards','attendance_check_ins','attendance_card_requests','student_photo_consent_rules','student_photo_consents'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_attendance_card()','hon.attendance_cards_actor(text)','hon.attendance_card_settings_json(uuid,uuid)','hon.attendance_card_json(hon.attendance_cards)',
    'hon.attendance_card_begin(text,text,jsonb,text,uuid,uuid)','hon.attendance_card_finish(text,uuid,text,text,uuid,jsonb,text,uuid,uuid,jsonb)',
    'hon.attendance_check_in_student(text,uuid,uuid,text,uuid,text,text,uuid,uuid)','hon.attendance_photo_consent_rule(uuid,uuid)',
    'hon.attendance_photo_consent_state(boolean,hon.student_photo_consents)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- B-TUI-2 checkout pages CP1 0402: three private tables reached only through three runtime entry points (staff read, page
-- save, settings save); validators, guards and helpers are migration-owner only.
DO $$ DECLARE r text; t text; f text;
  entry text[]:=ARRAY['hon.read_school_checkouts(text)','hon.save_school_checkout(text,jsonb,text,uuid,uuid)','hon.save_school_checkout_settings(text,jsonb,text,uuid,uuid)'];
  helpers text[]:=ARRAY['hon.checkout_int_ok(jsonb,bigint,bigint)','hon.checkout_fields_ok(jsonb)','hon.checkout_option_ok(jsonb)','hon.school_checkout_content_ok(jsonb)',
    'hon.school_checkout_groups_ok(jsonb)','hon.school_checkout_default_groups()','hon.guard_school_checkout()','hon.school_checkout_json(hon.school_checkouts)',
    'hon.school_checkout_settings_json(uuid,uuid)','hon.school_checkout_begin(text,text,jsonb,text)','hon.school_checkout_finish(text,uuid,text,jsonb)'];
BEGIN
  IF to_regclass('hon.school_checkouts') IS NULL THEN RAISE EXCEPTION 'Apply migration 0402 first'; END IF;
  FOREACH t IN ARRAY ARRAY['school_checkouts','school_checkout_versions','school_checkout_settings'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY helpers||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0404 school staff pick list: one read-only definer entry point; the runtime may only execute it.
DO $$ DECLARE r text; f text:='hon.list_school_staff_for_picker(text,text)';
BEGIN
  IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'Apply migration 0404 first'; END IF;
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END IF;
END $$;
-- 0406 staff qualification and role lists: two read-only definer entry points; the runtime may only execute them.
DO $$ DECLARE r text; f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['hon.list_instructor_qualifications(text,text,uuid)','hon.list_staff_roles(text)'] LOOP
    IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'Apply migration 0406 first'; END IF;
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END IF;
  END LOOP;
END $$;
-- 0407 retention review member list: one read-only definer entry point; the runtime may only execute it.
DO $$ DECLARE r text; f text := 'hon.list_retention_review_members(text)';
BEGIN
  IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'Apply migration 0407 first'; END IF;
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END IF;
END $$;
-- 0412 staff assignable permissions list: one read-only definer entry point; the runtime may only execute it.
DO $$ DECLARE r text; f constant text:='hon.list_assignable_staff_permissions(text)';
BEGIN
  IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'Apply migration 0412 first'; END IF;
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END IF;
END $$;
-- 0414 walk-in kiosk: seven private tables reached only through nine runtime entry points (seven staff, two tablet); the guard
-- and helpers are migration-owner only.
DO $$ DECLARE r text; t text; f text;
  entry text[]:=ARRAY['hon.save_walkin_kiosk_settings(text,jsonb,text,uuid,uuid)','hon.start_walkin_kiosk_device(text,jsonb,text,uuid,uuid)',
    'hon.end_walkin_kiosk_device(text,uuid,jsonb,text,uuid,uuid)','hon.set_walkin_visit_desk_paid(text,uuid,jsonb,text,uuid,uuid)',
    'hon.read_walkin_kiosk(text)','hon.read_walkin_kiosk_settings(text)','hon.read_walkin_visit(text,uuid)',
    'hon.read_walkin_kiosk_terminal(text)','hon.submit_walkin_visit(text,jsonb,text)'];
BEGIN
  IF to_regclass('hon.walkin_visits') IS NULL THEN RAISE EXCEPTION 'Apply migration 0414 first'; END IF;
  FOREACH t IN ARRAY ARRAY['walkin_kiosk_settings','walkin_waiver_texts','walkin_kiosk_devices','walkin_visits','walkin_visit_participants','walkin_waiver_signatures','walkin_kiosk_rates'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.walkin_text_ok(jsonb,integer,integer,boolean)','hon.guard_walkin_kiosk()','hon.walkin_utc(timestamp with time zone)',
    'hon.walkin_principal_holds(uuid,uuid,uuid,text)','hon.require_walkin_actor(text,text)',
    'hon.walkin_command_begin(text,text,text,text)',
    'hon.walkin_command_finish(text,text,text,uuid,jsonb,text,text,uuid,jsonb,jsonb,text,integer,uuid,uuid)',
    'hon.walkin_settings_json(hon.walkin_kiosk_settings)','hon.walkin_device_json(hon.walkin_kiosk_devices)',
    'hon.walkin_visit_json(hon.walkin_visits)','hon.walkin_settings_input(jsonb)','hon.walkin_live_device(text)',
    'hon.take_walkin_kiosk_rate(uuid,text,integer)','hon.walkin_name_ok(jsonb)','hon.walkin_birth_date(jsonb,date)',
    'hon.walkin_visit_input(hon.walkin_kiosk_settings,jsonb,date)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0415 custom tools (AI Customizer CM-1): exactly eight runtime entry points, no table privilege.
DO $$ DECLARE r text; BEGIN
  IF to_regclass('hon.custom_tools') IS NULL THEN RAISE EXCEPTION 'Apply migration 0415 first'; END IF;
  REVOKE ALL ON TABLE hon.custom_tools, hon.custom_tool_versions, hon.custom_tool_records, hon.custom_tool_record_events, hon.custom_tool_commands FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.custom_tools, hon.custom_tool_versions, hon.custom_tool_records, hon.custom_tool_record_events, hon.custom_tool_commands FROM '||quote_ident(r);
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.read_custom_tools(text), hon.read_custom_tool(text,uuid,integer), hon.save_custom_tool_draft(text,jsonb,text,uuid,uuid),
    hon.change_custom_tool(text,uuid,jsonb,text,uuid,uuid), hon.read_custom_tool_records(text,uuid,jsonb), hon.read_custom_tool_dashboard(text,uuid,jsonb),
    hon.write_custom_tool_record(text,uuid,jsonb,text,uuid,uuid), hon.read_custom_tool_link_options(text,uuid,jsonb) TO hon_runtime;
END $$;
-- 0416 automation workflows and contact tags: five private tables reached only through twelve runtime entry points.
DO $$ DECLARE r text; t text; BEGIN
  IF to_regprocedure('hon.create_automation_workflow(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0416 first'; END IF;
  FOREACH t IN ARRAY ARRAY['automation_workflows','automation_workflow_versions','automation_commands','contact_tags','contact_tag_events'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.create_automation_workflow(text,jsonb,text,uuid,uuid),
      hon.save_automation_workflow_version(text,uuid,jsonb,text,uuid,uuid),hon.restore_automation_workflow_version(text,uuid,jsonb,text,uuid,uuid),
      hon.archive_automation_workflow(text,uuid,jsonb,text,uuid,uuid),hon.read_automation_workflows(text),hon.read_automation_workflow(text,uuid),
      hon.read_automation_workflow_version(text,uuid,integer),hon.add_contact_tag(text,uuid,jsonb,text,uuid,uuid),hon.remove_contact_tag(text,uuid,jsonb,text,uuid,uuid),
      hon.read_school_contact_tags(text),hon.read_person_contact_tags(text,uuid),hon.lookup_contact_tags(text,jsonb) TO hon_runtime;
  END IF;
END $$;
-- B-TUI-2 0529 shared one-time payment (test mode only): two private tables reached only through four API entry points
-- (read, start, record, list due); the opener, state and cancel helpers are internal to callers' definers. HON takes no fee.
DO $$ DECLARE r text; t text; col text; f text;
  entry text[]:=ARRAY['hon.read_school_pay_once(uuid)','hon.start_school_pay_once(uuid,jsonb)','hon.record_school_pay_once(uuid,jsonb)','hon.list_due_school_pay_once(integer)'];
BEGIN
  IF to_regclass('hon.school_pay_once') IS NULL THEN RAISE EXCEPTION 'Apply migration 0529 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.school_pay_once','hon.school_pay_once_events'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=t::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON %s FROM PUBLIC',col,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
        EXECUTE format('REVOKE ALL (%I) ON %s FROM %I',col,t,r);
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_pay_once()','hon.school_pay_once_json(hon.school_pay_once)','hon.school_pay_once_record(hon.school_pay_once,text,jsonb)',
    'hon.school_pay_once_connection(uuid,uuid)','hon.school_pay_once_provider(uuid,uuid)',
    'hon.school_pay_once_open(uuid,uuid,text,uuid,bigint,text,jsonb,jsonb,timestamp with time zone)','hon.school_pay_once_state(uuid)',
    'hon.school_pay_once_cancel(uuid)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0417 lead pipeline board: three runtime entry points; the actor checks, stage json, name check, timestamp helper and
-- the two update guards are migration-owner only. No new table.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_crm_pipeline_board(text,uuid,text)','hon.move_crm_lead_stage(text,uuid,jsonb,text,uuid,uuid)',
    'hon.save_crm_pipeline_stages(text,uuid,jsonb,text,uuid,uuid)'];
  helpers text[]:=ARRAY['hon.crm_board_ts(timestamptz)','hon.require_crm_board_actor(text,text)','hon.lock_crm_board_actor(text,text)',
    'hon.crm_board_stages_json(uuid)','hon.guard_crm_lead_stage_update()','hon.guard_crm_pipeline_stage_update()','hon.crm_stage_name_ok(jsonb)'];
BEGIN
  IF to_regprocedure('hon.read_crm_pipeline_board(text,uuid,text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0417 first'; END IF;
  FOREACH f IN ARRAY helpers||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0420 conversation AI training: private helpers, five private tables, seven staff entry points (overview, knowledge preview, settings, upload, original file, save item, item status) and two HQ program entry points.
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.read_school_conversation_ai(text)','hon.read_school_ai_knowledge(text)','hon.set_school_conversation_ai_settings(text,jsonb,text,uuid,uuid)','hon.upload_school_ai_training_file(text,jsonb,text,uuid,uuid)','hon.read_school_ai_training_file(text,uuid)','hon.save_school_ai_training_item(text,jsonb,text,uuid,uuid)','hon.set_school_ai_training_item_status(text,jsonb,text,uuid,uuid)','hon.read_conversation_ai_program_from_hq(text)','hon.command_conversation_ai_program(text,jsonb,uuid)'];
BEGIN
  IF to_regprocedure('hon.command_conversation_ai_program(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0420 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.conversation_ai_text_ok(text,integer)','hon.conversation_ai_words_ok(text[])','hon.conversation_ai_locales_ok(text[])','hon.guard_conversation_ai_row()','hon.guard_conversation_ai_program_changes()','hon.require_conversation_ai_actor(text,boolean)','hon.conversation_ai_finish(uuid,text,text,uuid,integer,text,jsonb,jsonb,text,jsonb,uuid,uuid)','hon.conversation_ai_settings_json(hon.school_conversation_ai_settings)','hon.conversation_ai_item_json(hon.school_ai_training_items)','hon.school_ai_knowledge(uuid,uuid)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['conversation_ai_program','conversation_ai_program_changes','school_conversation_ai_settings','school_ai_training_files','school_ai_training_items'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0423 automation engine: three private tables; runtime turns workflows on, pauses them and reads run history. The two
-- engine functions belong to hon_automation_worker (014) and are never granted to the runtime.
DO $$ DECLARE r text; t text; BEGIN
  IF to_regprocedure('hon.activate_automation_workflow(text,uuid,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0423 first'; END IF;
  FOREACH t IN ARRAY ARRAY['automation_event_receipts','automation_runs','automation_run_steps'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    REVOKE ALL ON FUNCTION hon.consume_automation_events(integer),hon.run_due_automation_steps(integer) FROM hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.activate_automation_workflow(text,uuid,jsonb,text,uuid,uuid),hon.pause_automation_workflow(text,uuid,jsonb,text,uuid,uuid),
      hon.archive_automation_workflow(text,uuid,jsonb,text,uuid,uuid),hon.read_automation_runs(text,uuid),hon.read_automation_run(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0424 contact message history: private helpers, one private table, three staff runtime entry points (history, email view, resend); the
-- email subject lookup is runnable only by hon_communication_worker (013).
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_contact_message_history(text,uuid,jsonb)','hon.read_contact_message_email(text,uuid,uuid)','hon.resend_contact_message_email(text,jsonb,text,uuid,uuid)'];
BEGIN
  IF to_regprocedure('hon.resend_contact_message_email(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0424 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.contact_message_standard_subject(text)','hon.communication_email_subject(uuid,uuid)','hon.contact_message_delivery_state(hon.communication_messages)','hon.contact_message_origin(hon.communication_messages)','hon.contact_message_rows(uuid,boolean)','hon.contact_message_person(uuid)','hon.contact_email_resend_block(hon.communication_messages,hon.people)','hon.contact_email_message(uuid,uuid)','hon.require_contact_resend_actor(text)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.communication_message_resends FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.communication_message_resends FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0443 face check-in (synthetic matcher, program CLOSED until the owner opens it): nine private tables reached only through
-- ten runtime entry points; the guard, helpers, triggers and the daily retention job are migration-owner only.
DO $$ DECLARE r text; t text; f text;
  entry text[]:=ARRAY['hon.read_face_checkin(text)','hon.save_face_checkin_settings(text,jsonb,text,uuid,uuid)','hon.record_face_checkin_consent(text,jsonb,text,uuid,uuid)',
    'hon.withdraw_face_checkin_consent(text,jsonb,text,uuid,uuid)','hon.enroll_face_checkin_student(text,jsonb,text,uuid,uuid)','hon.match_face_checkin(text,uuid,jsonb,text,uuid,uuid)',
    'hon.confirm_face_checkin_match(text,jsonb,text,uuid,uuid)','hon.read_family_face_checkin(text)','hon.sign_family_face_checkin_consent(text,jsonb,text,uuid,uuid)',
    'hon.withdraw_family_face_checkin_consent(text,jsonb,text,uuid,uuid)'];
BEGIN
  IF to_regclass('hon.face_templates') IS NULL THEN RAISE EXCEPTION 'Apply migration 0443 first'; END IF;
  FOREACH t IN ARRAY ARRAY['face_checkin_program','face_checkin_form_parts','face_checkin_forms','face_checkin_settings','face_checkin_consents',
      'face_templates','face_template_deletions','face_checkin_matches','face_checkin_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace='hon'::regnamespace
      AND (p.proname LIKE 'face\_checkin\_%' OR p.proname IN ('guard_face_checkin','purge_face_checkin_retention') OR p.oid::regprocedure::text=ANY(entry)) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0445 school social ads: exactly seven runtime entry points, no table privilege.
DO $$ DECLARE r text; BEGIN
  IF to_regclass('hon.school_social_ads') IS NULL THEN RAISE EXCEPTION 'Apply migration 0445 first'; END IF;
  REVOKE ALL ON TABLE hon.school_social_ad_budgets, hon.school_social_ads FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.school_social_ad_budgets, hon.school_social_ads FROM '||quote_ident(r);
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.read_school_social_ads(text), hon.set_school_social_ad_budget(text,jsonb,text,uuid,uuid),
    hon.create_school_social_ad(text,jsonb,text,uuid,uuid), hon.cancel_school_social_ad(text,uuid,jsonb,text,uuid,uuid),
    hon.start_school_social_ad_operation(text,uuid,jsonb,text,uuid,uuid), hon.record_school_social_ad_result(text,uuid,uuid,text,text,uuid,uuid),
    hon.resolve_school_social_ad(text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
END $$;
-- 0449 Shopify background sync and webhooks (SH1b): two more private tables; the five worker functions belong to
-- hon_communication_worker (013) and, like every helper, are never granted to the runtime.
DO $$ DECLARE r text; t text; f text;
  entry text[]:=ARRAY['hon.read_shopify(text,uuid)','hon.read_shopify_catalog(text,uuid)','hon.read_shopify_orders(text,uuid)',
    'hon.start_shopify_connect(text,jsonb,text)','hon.claim_shopify_connect(text,jsonb)','hon.record_shopify_connection(text,jsonb)',
    'hon.begin_shopify_sync(text,jsonb)','hon.rotate_shopify_credential(text,jsonb)','hon.record_shopify_sync_page(text,jsonb)',
    'hon.finish_shopify_sync(text,jsonb)','hon.disconnect_shopify(text,jsonb)'];
BEGIN
  IF to_regclass('hon.shopify_webhook_receipts') IS NULL THEN RAISE EXCEPTION 'Apply migration 0449 first'; END IF;
  FOREACH t IN ARRAY ARRAY['shopify_sync_requests','shopify_webhook_receipts'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='hon' AND p.proname LIKE '%shopify%' AND NOT (p.oid::regprocedure::text=ANY(entry)) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
END $$;
-- 0453 school Google ads: one more runtime entry point (drafting a Google Search ad); no table privilege.
DO $$ BEGIN
  IF to_regprocedure('hon.create_school_social_google_ad(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0453 first'; END IF;
  GRANT EXECUTE ON FUNCTION hon.create_school_social_google_ad(text,jsonb,text,uuid,uuid) TO hon_runtime;
END $$;
-- 0459 school demo data: two private tables reached only through three runtime entry points (read, load, remove); the
-- removal check inside the patched append-only guards is runnable by the roles that can fire those guards.
DO $$ DECLARE r text; t text; f text;
  entry text[]:=ARRAY['hon.read_school_demo_data(text)','hon.load_school_demo_data(text,jsonb,text,uuid,uuid)','hon.remove_school_demo_data(text,jsonb,text,uuid,uuid)'];
  -- Called from inside existing append-only guards, some of which run as the caller: the roles that can fire them may run it.
  shared text[]:=ARRAY['hon.demo_data_removal_allows(text,jsonb)'];
  helpers text[]:=ARRAY['hon.guard_school_demo_data()','hon.demo_data_is_demo(text,uuid)','hon.refuse_demo_data_target()','hon.require_demo_data_actor(text)',
    'hon.school_demo_data_view(uuid,uuid)','hon.demo_data_register(uuid,uuid,uuid,text,uuid)','hon.school_demo_data_write(uuid,uuid,uuid,uuid,uuid,uuid)',
    'hon.school_demo_data_begin(text,text,jsonb,text,uuid,uuid)','hon.school_demo_data_finish(text,uuid,text,jsonb)','hon.demo_data_person_tables()',
    'hon.school_demo_data_collect(uuid,uuid,uuid)','hon.school_demo_data_delete(uuid)',
    'hon.school_demo_data_attendance(uuid,uuid,uuid,uuid,text,jsonb,uuid[],integer[],integer[])'];
BEGIN
  IF to_regprocedure('hon.remove_school_demo_data(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0459 first'; END IF;
  FOREACH t IN ARRAY ARRAY['school_demo_data_sets','school_demo_data_rows'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY helpers||entry||shared LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry||shared LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    FOREACH f IN ARRAY shared LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f,r); END LOOP;
  END LOOP;
END $$;
-- 0463 membership agreement with one signing (face check-in opt-in box): five private tables reached only through seven
-- runtime entry points; the guard and helpers are migration-owner only.
DO $$ DECLARE r text; t text; f text;
  entry text[]:=ARRAY['hon.read_membership_agreement(text)','hon.save_membership_agreement_draft(text,jsonb,text,uuid,uuid)',
    'hon.publish_membership_agreement(text,jsonb,text,uuid,uuid)','hon.read_family_membership_agreement(text)',
    'hon.sign_family_membership_agreement(text,jsonb,text,uuid,uuid)','hon.set_family_child_photo(text,jsonb,text,uuid,uuid)',
    'hon.remove_family_child_photo(text,jsonb,text,uuid,uuid)'];
BEGIN
  IF to_regclass('hon.membership_agreement_signatures') IS NULL THEN RAISE EXCEPTION 'Apply migration 0463 first'; END IF;
  FOREACH t IN ARRAY ARRAY['membership_agreement_drafts','membership_agreement_versions','membership_agreement_texts','membership_agreement_signatures',
      'membership_agreement_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace='hon'::regnamespace
      AND (p.proname LIKE 'membership\_agreement\_%' OR p.proname='guard_membership_agreement' OR p.oid::regprocedure::text=ANY(entry)) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0466 parent school bookings: private helpers, one private table and four runtime entry points (parent read, book a slot, book a type time, cancel).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.cancel_parent_school_booking(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0466 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.guard_parent_school_booking()','hon.parent_school_booking_contact(uuid,uuid)','hon.parent_school_booking_json(text,uuid)','hon.parent_school_booking_live(uuid,text,uuid)','hon.parent_school_booking_finish(text,text,uuid,uuid,text,uuid,jsonb,text,text,jsonb,jsonb,integer,uuid,uuid)','hon.parent_school_booking_lock(text)','hon.read_parent_school_bookings(text)','hon.book_parent_school_event_slot(text,jsonb,text,uuid,uuid)','hon.book_parent_school_booking_type(text,jsonb,text,uuid,uuid)','hon.cancel_parent_school_booking(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.parent_school_bookings FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.parent_school_bookings FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY ARRAY['hon.read_parent_school_bookings(text)','hon.book_parent_school_event_slot(text,jsonb,text,uuid,uuid)','hon.book_parent_school_booking_type(text,jsonb,text,uuid,uuid)','hon.cancel_parent_school_booking(text,jsonb,text,uuid,uuid)'] LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0467 staff shift schedule: one private table reached only through two runtime entry points (week read, save).
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_staff_shift_week(text,date)','hon.save_staff_shift(text,jsonb,text,uuid,uuid)'];
  helpers text[]:=ARRAY['hon.staff_shift_text_ok(jsonb,integer)','hon.staff_shift_minutes(text,boolean)','hon.staff_shift_date_ok(jsonb)',
    'hon.guard_staff_shift()','hon.require_staff_shift_actor(text,text)','hon.staff_shift_json(hon.staff_shifts)','hon.staff_shift_display_name(uuid)'];
BEGIN
  IF to_regprocedure('hon.save_staff_shift(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0467 first'; END IF;
  EXECUTE 'REVOKE ALL ON TABLE hon.staff_shifts FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.staff_shifts FROM %I',r); END LOOP;
  FOREACH f IN ARRAY helpers||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0470 Shopify order retention (SH1c): the trigger function and the worker purge are never granted to the runtime; the
-- purge belongs to hon_communication_worker (013).
DO $$ DECLARE r text; f text;
BEGIN
  IF to_regprocedure('hon.purge_expired_shopify_orders()') IS NULL THEN RAISE EXCEPTION 'Apply migration 0470 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.shopify_purge_expired_orders_on_success()','hon.purge_expired_shopify_orders()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
END $$;

-- 0471 parent family picker: one private table, a private helper and two runtime entry points (list families, choose one).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.select_parent_family(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0471 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.parent_live_family_scopes(text)','hon.read_parent_family_choices(text)','hon.select_parent_family(text,jsonb,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.parent_family_selections FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.parent_family_selections FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_parent_family_choices(text) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.select_parent_family(text,jsonb,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0473 parent reads that name a school follow the family picker: one private helper (the 0071 body under a private name).
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.parent_family_scope_any(text,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0473 first'; END IF;
  REVOKE ALL ON FUNCTION hon.parent_family_scope_any(text,uuid) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION hon.parent_family_scope_any(text,uuid) FROM %I',r); END LOOP;
END $$;

-- 0474 Eian family AI: one private table, the pure route-selection helper and private Eian helpers, and seven runtime entry
-- points (status, read a turn, begin, plan, prepare, fail, record). plan_ai_invocation and the S4 shared functions keep their grants.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.record_eian_turn_result(text,uuid,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0474 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.ai_select_text_route(uuid,uuid,uuid,text,text,integer,bigint)','hon.eian_turn_limits()',
      'hon.eian_burst_limit()','hon.eian_scope(text)','hon.eian_access(text)',
      'hon.eian_unavailable_reason(uuid,uuid,boolean)','hon.eian_facts_ok(jsonb)','hon.eian_turn_view(hon.eian_turns,boolean)',
      'hon.read_eian_status(text,boolean)','hon.read_eian_turn(text,uuid)','hon.begin_eian_turn(text,text,text)','hon.plan_eian_turn(text,uuid,uuid,uuid)',
      'hon.prepare_eian_turn(text,uuid,uuid,boolean,jsonb,jsonb)','hon.fail_eian_turn(text,uuid,text,text)','hon.record_eian_turn_result(text,uuid,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.eian_turns FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.eian_turns FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_eian_status(text,boolean), hon.read_eian_turn(text,uuid), hon.begin_eian_turn(text,text,text),
      hon.plan_eian_turn(text,uuid,uuid,uuid), hon.prepare_eian_turn(text,uuid,uuid,boolean,jsonb,jsonb), hon.fail_eian_turn(text,uuid,text,text),
      hon.record_eian_turn_result(text,uuid,jsonb) TO hon_runtime;
  END IF;
END $$;
-- 0478 staff time clock: three private tables reached only through five runtime entry points (punch, my clock, week read, entry fix, week decision).
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.staff_time_clock_punch(text,jsonb,text,uuid,uuid)','hon.read_my_time_clock(text)','hon.read_staff_timesheet_week(text,date)',
    'hon.save_staff_time_entry(text,jsonb,text,uuid,uuid)','hon.set_staff_timesheet_week(text,jsonb,text,uuid,uuid)'];
  helpers text[]:=ARRAY['hon.staff_time_local_ok(jsonb)','hon.guard_staff_time()','hon.require_staff_time_actor(text,text)',
    'hon.staff_time_entry_json(hon.staff_time_entries)','hon.staff_timesheet_week_json(uuid,uuid,uuid,date)',
    'hon.staff_time_week_of(date)','hon.staff_time_week_approved(uuid,uuid,uuid,date)','hon.staff_time_begin(text,text,text,jsonb,text,uuid)',
    'hon.staff_time_finish(text,text,text,uuid,jsonb)','hon.staff_time_record(text,uuid,jsonb,jsonb,integer,uuid,uuid,uuid,jsonb)'];
  tables text[]:=ARRAY['hon.staff_time_entries','hon.staff_time_entry_revisions','hon.staff_timesheet_weeks'];
BEGIN
  IF to_regprocedure('hon.set_staff_timesheet_week(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0478 first'; END IF;
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY helpers||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0496 Shopify product changes with owner approval (SH4a): one more private table reached only through six runtime entry
-- points (read, propose, cancel, approve, rotate under a change lease, record a result); the guard and helpers are
-- migration-owner only. Comes after the 0449 block, which closes every Shopify function outside the 0405 entry points.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_shopify_product_changes(text,uuid)','hon.propose_shopify_product_change(text,jsonb)',
    'hon.cancel_shopify_product_change(text,jsonb)','hon.approve_shopify_product_change(text,jsonb)',
    'hon.rotate_shopify_change_credential(text,jsonb)','hon.record_shopify_product_change_result(text,jsonb)'];
  helpers text[]:=ARRAY['hon.guard_shopify_product_change()','hon.shopify_edit_text_ok(jsonb,integer,boolean,boolean)','hon.shopify_has_scope(text,text)',
    'hon.shopify_change_touches_cost(text,jsonb)','hon.shopify_product_item_ok(jsonb)','hon.shopify_mirror_product(uuid,jsonb,uuid)',
    'hon.shopify_change_base(uuid,bigint,jsonb)','hon.shopify_same_money(jsonb,jsonb)','hon.shopify_change_matches(hon.shopify_product_changes,jsonb)',
    'hon.shopify_change_json(hon.shopify_product_changes)','hon.shopify_locked_change(uuid,jsonb)','hon.shopify_leased_change(uuid,uuid,jsonb,boolean)'];
BEGIN
  IF to_regclass('hon.shopify_product_changes') IS NULL THEN RAISE EXCEPTION 'Apply migration 0496 first'; END IF;
  REVOKE ALL ON TABLE hon.shopify_product_changes FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.shopify_product_changes FROM %I',r); END LOOP;
  FOREACH f IN ARRAY helpers||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0499 membership agreement signing link: one private table and private helpers, reached only through four runtime entry
-- points (staff read and send, public link read and sign).
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_membership_agreement_send(text,jsonb)','hon.send_membership_agreement_link(text,jsonb,text,text,uuid,uuid)',
    'hon.read_membership_agreement_link(text)','hon.sign_membership_agreement_link(text,jsonb,uuid)'];
  fns text[]:=ARRAY['hon.guard_membership_agreement_link()','hon.membership_agreement_link_actor(text)',
    'hon.membership_agreement_link_children(uuid,uuid,uuid,uuid)','hon.membership_agreement_link_json(hon.membership_agreement_links)',
    'hon.membership_agreement_link_live(hon.membership_agreement_links)'];
BEGIN
  IF to_regclass('hon.membership_agreement_links') IS NULL THEN RAISE EXCEPTION 'Apply migration 0499 first'; END IF;
  REVOKE ALL ON TABLE hon.membership_agreement_links FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.membership_agreement_links FROM %I',r); END LOOP;
  FOREACH f IN ARRAY fns||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0530 parent invoice payment (test mode only): three runtime entry points (list, latest payment, open); the scope,
-- balance, hold and settle helpers are migration-owner only. No new table.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_parent_invoice_payments(text)','hon.read_parent_invoice_payment(text,uuid)','hon.open_parent_invoice_payment(text,uuid)'];
BEGIN
  IF to_regprocedure('hon.open_parent_invoice_payment(text,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0530 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.parent_invoice_pay_open(uuid)','hon.guard_parent_invoice_pay_record()','hon.guard_parent_invoice_pay_invoice()',
    'hon.guard_parent_invoice_pay_charge()','hon.parent_invoice_pay_scope(text)','hon.parent_invoice_pay_invoices(uuid,uuid,uuid)',
    'hon.parent_invoice_pay_balance(uuid)','hon.parent_invoice_pay_latest(uuid)','hon.settle_parent_invoice_payment()']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0533 walk-in kiosk card payment (WK3): four runtime entry points (three tablet, one staff read); the visit/payment
-- helpers are migration-owner only. Tables keep the 0414 and 0529 rules (no runtime table privilege).
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_walkin_card_provider(text)','hon.open_walkin_card_payment(text,text)','hon.settle_walkin_card_payment(text,text)',
    'hon.read_walkin_visit_card_payment(text,uuid)'];
  fns text[]:=ARRAY['hon.walkin_card_payment_of(hon.walkin_visits)','hon.walkin_card_paid(hon.walkin_visits,jsonb,uuid,text,uuid)',
    'hon.walkin_tablet_hold(text)','hon.walkin_tablet_visit(hon.walkin_kiosk_devices,text)'];
BEGIN
  IF to_regprocedure('hon.open_walkin_card_payment(text,text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0533 first'; END IF;
  FOREACH f IN ARRAY fns||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0537 walk-in kiosk trial class (WK4): no new runtime entry point; the class, seat and trial helpers (and the six-argument
-- card-paid step) are migration-owner only. Tables keep the 0414, 0032 and 0043 rules.
DO $$ DECLARE r text; f text;
  fns text[]:=ARRAY['hon.walkin_session_taken(uuid)','hon.walkin_trial_session_open(hon.class_sessions,jsonb,integer)',
    'hon.walkin_trial_classes(uuid,uuid,jsonb)','hon.walkin_trial_class_json(hon.walkin_visits)',
    'hon.walkin_card_paid(hon.walkin_visits,jsonb,uuid,text,uuid,uuid)'];
BEGIN
  IF to_regprocedure('hon.walkin_trial_classes(uuid,uuid,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0537 first'; END IF;
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
END $$;

-- 0538 walk-in kiosk trial seats and demo programs (WK5): one new scoped runtime read, the class seat count the staff
-- booking API uses so kiosk trial seats count everywhere. Every helper stays migration-owner only.
DO $$ DECLARE r text;
BEGIN
  IF to_regprocedure('hon.read_class_session_seats_taken(uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0538 first'; END IF;
  REVOKE ALL ON FUNCTION hon.read_class_session_seats_taken(uuid) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.read_class_session_seats_taken(uuid) FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_class_session_seats_taken(uuid) TO hon_runtime; END IF;
END $$;

-- 0550 shared AI text proposals: two private tables; the runtime reaches the WEBSITE_EDIT kind through seven entry points.
DO $$ DECLARE r text; t text; BEGIN
  IF to_regclass('hon.ai_text_proposals') IS NULL THEN RAISE EXCEPTION 'Apply migration 0550 first'; END IF;
  FOREACH t IN ARRAY ARRAY['ai_text_kinds','ai_text_proposals'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_school_website_ai_edit(text,jsonb,uuid), hon.school_website_ai_edit_planning_reference(text,uuid),
      hon.prepare_school_website_ai_edit(text,uuid,uuid,boolean), hon.fail_school_website_ai_edit(text,uuid,text,text),
      hon.record_school_website_ai_edit(text,uuid,jsonb), hon.read_school_website_ai_edits(text,uuid), hon.close_school_website_ai_edit(text,uuid,text) TO hon_runtime;
  END IF;
END $$;

-- 0556 school calls (CL1): four private forced-RLS tables; eight staff runtime entry points; provider entry points belong to
-- the communication worker (013); guards and helpers are migration-owner only.
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.read_school_calling(text)','hon.set_school_calling_settings(text,jsonb,uuid,uuid)','hon.set_my_school_call_ringing(text,jsonb)',
    'hon.start_school_call(text,jsonb,text,uuid,uuid)','hon.read_school_calls(text,jsonb)','hon.update_school_call(text,jsonb,uuid,uuid)',
    'hon.set_school_do_not_call(text,jsonb)','hon.open_school_call_recording(text,uuid)'];
  closed text[]:=ARRAY['hon.connect_school_client_call(uuid,text,text,text)','hon.route_school_incoming_call(text,text,text)',
    'hon.record_school_call_status(text,text,text,text,integer,timestamptz)','hon.record_school_call_recording(text,text,text,integer,boolean)',
    'hon.read_school_call_recordings_due(integer)','hon.mark_school_call_recording_deleted(uuid,text)',
    'hon.school_call_rank(text)','hon.guard_school_call()','hon.guard_school_calling_settings()','hon.guard_school_call_staff()','hon.guard_school_do_not_call()','hon.require_school_call_actor(text,boolean)',
    'hon.school_call_identity(uuid)','hon.school_call_number_ok(text)','hon.school_call_person(uuid,uuid,text)','hon.school_call_account_ok(uuid,text)','hon.expire_school_calls(uuid)',
    'hon.school_call_json(hon.school_calls)','hon.school_call_audit(hon.school_calls,uuid,text,text,jsonb,text,uuid,uuid)'];
BEGIN
  IF to_regprocedure('hon.start_school_call(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0556 first'; END IF;
  FOREACH f IN ARRAY entry||closed LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['school_calling_settings','school_call_staff','school_calls','school_do_not_call'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0558 simple invoices (SI1): two runtime entry points (create, detail read); items and details tables stay private and
-- every helper stays migration-owner only.
DO $$ DECLARE f text; r text;
BEGIN
  IF to_regprocedure('hon.create_simple_invoice(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0558 first'; END IF;
  REVOKE ALL ON hon.invoice_line_items, hon.invoice_details FROM PUBLIC;
  FOREACH f IN ARRAY ARRAY['hon.create_simple_invoice(text,jsonb,text,uuid,uuid)','hon.read_school_invoice_detail(text,uuid)',
      'hon.simple_invoice_detail_json(hon.invoices,boolean)','hon.simple_invoice_can_issue(text)','hon.simple_invoice_text_ok(jsonb,integer,boolean)',
      'hon.guard_invoice_simple_rows()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON hon.invoice_line_items, hon.invoice_details FROM %I',r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.create_simple_invoice(text,jsonb,text,uuid,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_school_invoice_detail(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0567 calendar cards: three runtime entry points (create, move/resize, card read). The new columns, the roster detachment
-- table and every helper stay migration-owner only; the runtime keeps no UPDATE on class sessions.
DO $$ DECLARE r text; f text; col text; BEGIN
  IF to_regprocedure('hon.read_school_calendar_cards(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0567 first'; END IF;
  REVOKE ALL ON hon.class_session_roster_detachments FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON hon.class_session_roster_detachments FROM %I',r);
    FOREACH col IN ARRAY ARRAY['session_kind','lead_instructor_principal_id'] LOOP EXECUTE format('REVOKE ALL (%I) ON hon.class_series FROM %I',col,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.calendar_instructor_ok(uuid,uuid,uuid)','hon.class_series_occurrence_inherit()',
    'hon.calendar_card_command_finish(text,text,uuid,jsonb,text,text,uuid,jsonb,jsonb,text,integer,uuid,uuid)',
    'hon.create_calendar_card(text,jsonb,text,uuid,uuid)','hon.move_calendar_card(text,uuid,jsonb,text,uuid,uuid)','hon.read_school_calendar_cards(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.create_calendar_card(text,jsonb,text,uuid,uuid),hon.move_calendar_card(text,uuid,jsonb,text,uuid,uuid),
      hon.read_school_calendar_cards(text,jsonb) TO hon_runtime;
  END IF;
END $$;
-- 0574 automation date triggers: one private scan receipt table and private helpers; the date scan belongs to
-- hon_automation_worker (014) and is never granted to the runtime.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.scan_automation_schedules(integer)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0574 first'; END IF;
  REVOKE ALL ON TABLE hon.automation_schedule_scans FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.automation_schedule_scans FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.scan_automation_schedules(integer)','hon.automation_date_candidates(hon.automation_workflows,jsonb,date,text)','hon.automation_next_birthday(date,date)','hon.automation_date_subject_open(uuid,uuid,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
END $$;

-- 0576 school announcements: private helpers and one private table, four runtime entry points (parent read; staff list, post, take down).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.withdraw_school_announcement(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0576 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.school_announcement_title_ok(text)','hon.guard_school_announcement()','hon.school_announcement_parent_scope(text)',
    'hon.require_school_announcements_actor(text)','hon.school_announcement_family_json(hon.school_announcements)','hon.school_announcement_staff_json(hon.school_announcements)',
    'hon.read_parent_school_announcements(text)','hon.read_school_announcements(text)','hon.publish_school_announcement(text,jsonb,text,uuid,uuid)',
    'hon.withdraw_school_announcement(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.school_announcements FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.school_announcements FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_parent_school_announcements(text),hon.read_school_announcements(text),
      hon.publish_school_announcement(text,jsonb,text,uuid,uuid),hon.withdraw_school_announcement(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0581 parent pro shop: one private scope helper and one runtime entry point (parent read of the school's mirrored Shopify products).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_parent_pro_shop(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0581 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.parent_pro_shop_scope(text)','hon.read_parent_pro_shop(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_parent_pro_shop(text) TO hon_runtime;
  END IF;
END $$;
-- 0583 calendar settings: eight runtime entry points (settings read and save, block-out add, remove and read, share
-- calendar save and delete, public share calendar read). The three tables and every helper stay migration-owner only.
DO $$ DECLARE r text; f text; t text; col text; BEGIN
  IF to_regprocedure('hon.read_public_share_calendar(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0583 first'; END IF;
  FOREACH t IN ARRAY ARRAY['calendar_share_settings','calendar_block_outs','share_calendars'] LOOP
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r);
      FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
        EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',col,t,r); END LOOP;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_calendar_settings()',
    'hon.calendar_day_blocked(uuid,uuid,date)',
    'hon.share_calendar_times(uuid,uuid,uuid,text,integer)',
    'hon.share_calendar_json(hon.share_calendars)',
    'hon.calendar_block_out_json(hon.calendar_block_outs)',
    'hon.calendar_settings_fp(text,uuid,jsonb)',
    'hon.calendar_expected_version(jsonb)',
    'hon.public_share_calendar(text)',
    'hon.save_calendar_share_settings(text,jsonb,text,uuid,uuid)',
    'hon.save_calendar_block_out(text,jsonb,text,uuid,uuid)',
    'hon.remove_calendar_block_out(text,uuid,jsonb,text,uuid,uuid)',
    'hon.save_share_calendar(text,uuid,jsonb,text,uuid,uuid)',
    'hon.delete_share_calendar(text,uuid,jsonb,text,uuid,uuid)',
    'hon.read_calendar_settings(text)',
    'hon.read_school_calendar_block_outs(text,jsonb)',
    'hon.read_public_share_calendar(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.save_calendar_share_settings(text,jsonb,text,uuid,uuid),
      hon.save_calendar_block_out(text,jsonb,text,uuid,uuid),
      hon.remove_calendar_block_out(text,uuid,jsonb,text,uuid,uuid),
      hon.save_share_calendar(text,uuid,jsonb,text,uuid,uuid),
      hon.delete_share_calendar(text,uuid,jsonb,text,uuid,uuid),
      hon.read_calendar_settings(text),
      hon.read_school_calendar_block_outs(text,jsonb),
      hon.read_public_share_calendar(text) TO hon_runtime;
  END IF;
END $$;
-- End 0583 calendar settings grants.

-- 0585 school message history and opted-out list (Texts and Email pages TE1): two read-only staff entry points. Every
-- helper stays migration-owner only; no table privilege is granted.
DO $$ DECLARE r text; f text;
BEGIN
  IF to_regprocedure('hon.read_school_message_history(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0585 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.require_school_messages_actor(text,text)','hon.school_messages_args_ok(jsonb,text[])','hon.school_message_outcome(text)',
      'hon.read_school_message_history(text,jsonb)','hon.read_school_opted_out_contacts(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_message_history(text,jsonb) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_school_opted_out_contacts(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- 0586 school message templates (Texts and Email pages TE2): three staff entry points (read, save, archive/restore). The
-- table keeps forced RLS with no runtime privilege; every helper stays migration-owner only.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_school_message_templates(text,jsonb)','hon.save_school_message_template(text,jsonb,text,uuid,uuid)',
    'hon.set_school_message_template_status(text,jsonb,text,uuid,uuid)'];
BEGIN
  IF to_regclass('hon.school_message_templates') IS NULL THEN RAISE EXCEPTION 'Apply migration 0586 first'; END IF;
  EXECUTE 'REVOKE ALL ON TABLE hon.school_message_templates FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_message_templates FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.school_template_line_ok(text,integer)','hon.school_template_body_ok(text,integer)','hon.school_template_tags_ok(text)',
      'hon.guard_school_message_template()','hon.require_school_template_actor(text,text)','hon.school_message_template_json(hon.school_message_templates)',
      'hon.school_template_command_begin(text,text,jsonb,text,uuid,uuid)','hon.school_template_room_check(uuid,uuid,text,text,uuid,boolean)',
      'hon.school_template_command_finish(uuid,text,hon.school_message_templates,jsonb,text,uuid,uuid,jsonb)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0594 HON reads paper import photos on the AI team's route: six runtime entry points; the plan guard, the proposal
-- lookup, the reading actor and the outcome note are migration-owner only.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.begin_paper_ai_reading(text,uuid,jsonb,uuid,uuid)','hon.paper_ai_reading_planning_reference(text,uuid)',
    'hon.prepare_paper_ai_reading(text,uuid,uuid,boolean)','hon.fail_paper_ai_reading(text,uuid,text,text)',
    'hon.record_paper_ai_reading(text,uuid,jsonb,uuid,uuid)','hon.type_paper_import_rows(text,uuid,jsonb,uuid,uuid)'];
BEGIN
  IF to_regprocedure('hon.type_paper_import_rows(text,uuid,jsonb,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0594 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.ai_plan_document_reading_guard()','hon.paper_reading_proposal_id(uuid)','hon.paper_import_note(uuid,text,uuid,uuid,uuid)',
    'hon.paper_reading_ai_actor(text)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0598 family checkout orders: private helpers, one private table and one settle trigger; four runtime entry points (parent list/open/read; staff orders list).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_school_checkout_orders(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0598 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.guard_family_checkout_order()','hon.family_checkout_scope(text,boolean)','hon.family_checkout_children(uuid,uuid,uuid)',
    'hon.family_checkout_today(uuid)','hon.family_checkout_payment_live(uuid)','hon.family_checkout_taken(uuid,text)','hon.family_checkout_en(jsonb)',
    'hon.family_checkout_option_open(jsonb,date)','hon.family_checkout_page_json(hon.school_checkouts,date)','hon.family_checkout_order_json(hon.family_checkout_orders)',
    'hon.settle_family_checkout_order()','hon.read_parent_checkout_pages(text)','hon.open_parent_checkout_order(text,jsonb,text)',
    'hon.read_parent_checkout_order(text,uuid)','hon.read_school_checkout_orders(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.family_checkout_orders FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.family_checkout_orders FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_parent_checkout_pages(text),hon.open_parent_checkout_order(text,jsonb,text),
      hon.read_parent_checkout_order(text,uuid),hon.read_school_checkout_orders(text) TO hon_runtime;
  END IF;
END $$;

-- 0596 Merch Studio AI ideas: the MERCH_IDEAS kind on the shared AI text proposals; seven runtime entry points, every helper closed.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regprocedure('hon.begin_shopify_merch_ideas(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0596 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.shopify_merch_kinds()','hon.shopify_merch_styles()','hon.shopify_merch_keys_are(jsonb,text[])','hon.shopify_merch_brief_ok(jsonb)',
    'hon.shopify_merch_ideas_ok(jsonb)','hon.shopify_merch_ai_actor(text)','hon.shopify_merch_ai_reader(text)','hon.shopify_merch_ai_facts(jsonb,uuid)',
    'hon.shopify_merch_ai_view(uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_shopify_merch_ideas(text,jsonb,uuid), hon.plan_shopify_merch_ideas(text,uuid),
      hon.prepare_shopify_merch_ideas(text,uuid,uuid,boolean), hon.fail_shopify_merch_ideas(text,uuid,text,text),
      hon.record_shopify_merch_ideas(text,uuid,jsonb), hon.read_shopify_merch_ideas(text,uuid), hon.close_shopify_merch_ideas(text,uuid,text) TO hon_runtime;
  END IF;
END $$;

-- 0597 Shopify finance (SH-F1): one more private table reached only through two runtime entry points (read the latest
-- Shopify Payments snapshot, record it during a person's sync); the trigger and helpers are migration-owner only and the
-- background write is the communication worker's (013).
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_shopify_finance(text,uuid)','hon.record_shopify_finance(text,jsonb)'];
  helpers text[]:=ARRAY['hon.shopify_finance_on_end()','hon.shopify_signed_money_ok(jsonb)','hon.shopify_currency_ok(jsonb)',
    'hon.shopify_finance_ok(jsonb)','hon.shopify_apply_finance(hon.shopify_syncs,jsonb)','hon.record_shopify_background_finance(jsonb)'];
BEGIN
  IF to_regclass('hon.shopify_finance') IS NULL THEN RAISE EXCEPTION 'Apply migration 0597 first'; END IF;
  REVOKE ALL ON TABLE hon.shopify_finance FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.shopify_finance FROM %I',r); END LOOP;
  FOREACH f IN ARRAY helpers||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0609 Shopify storefront blocks (TB2; retires 0600 TB1 theme drafts): one private table reached only through five runtime
-- entry points (read and save the settings, begin / rotate / finish one publish under its lease); the end-of-connection
-- trigger and the helpers are migration-owner only. HON writes only its own app-data metafield, never theme files.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_shopify_storefront(text,uuid)','hon.save_shopify_storefront(text,jsonb)',
    'hon.begin_shopify_storefront_publish(text,jsonb)','hon.rotate_shopify_storefront_credential(text,jsonb)',
    'hon.finish_shopify_storefront_publish(text,jsonb)'];
  helpers text[]:=ARRAY['hon.shopify_storefront_on_end()','hon.shopify_storefront_settings_ok(jsonb)',
    'hon.shopify_storefront_locked(uuid)','hon.shopify_storefront_leased(uuid,uuid,jsonb)'];
BEGIN
  IF to_regclass('hon.shopify_storefronts') IS NULL THEN RAISE EXCEPTION 'Apply migration 0609 first'; END IF;
  REVOKE ALL ON TABLE hon.shopify_storefronts FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.shopify_storefronts FROM %I',r); END LOOP;
  FOREACH f IN ARRAY helpers||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0601 parent announcement push: private helpers, three private tables; two runtime entry points (parent register/unregister phone).
-- The four worker functions are granted to hon_communication_worker in 013, never to the runtime.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regprocedure('hon.record_parent_push_receipt(uuid,uuid,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0601 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.parent_push_token_ok(text)','hon.guard_parent_push_device()','hon.guard_parent_push_delivery()',
    'hon.parent_push_principal_live_at(uuid,uuid,uuid)','hon.parent_push_scope(text)','hon.register_parent_push_device(text,jsonb,text,uuid,uuid)',
    'hon.unregister_parent_push_device(text,jsonb,text,uuid,uuid)','hon.claim_parent_push_deliveries(integer,integer)','hon.record_parent_push_send(uuid,uuid,jsonb)',
    'hon.claim_parent_push_receipts(integer,integer)','hon.record_parent_push_receipt(uuid,uuid,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['parent_push_devices','parent_push_fanouts','parent_push_deliveries'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.register_parent_push_device(text,jsonb,text,uuid,uuid),hon.unregister_parent_push_device(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0602 parent attendance streaks: two private helpers and one runtime entry point (parent read of each child's weekly streak).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_parent_attendance_streaks(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0602 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.parent_attendance_streak_scope(text)','hon.parent_attendance_streak_weeks(uuid,uuid,uuid,text)','hon.read_parent_attendance_streaks(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_parent_attendance_streaks(text) TO hon_runtime;
  END IF;
END $$;
-- 0603 journey recommendations: private helpers and one private table; four runtime entry points (parent read; staff list, save, status).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.set_journey_recommendation_status(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0603 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.journey_text_ok(text,integer,boolean)','hon.guard_journey_recommendation()','hon.require_journey_recommendations_actor(text)',
    'hon.journey_recommendation_parent_scope(text)','hon.journey_checkout_title(uuid,uuid,uuid)','hon.journey_event_title(uuid,uuid,uuid)',
    'hon.journey_recommendation_reached(hon.journey_recommendations,hon.student_curriculum_enrollments)','hon.journey_child_signed_up(hon.journey_recommendations,uuid)',
    'hon.journey_recommendation_staff_json(hon.journey_recommendations)','hon.read_parent_journey_recommendations(text)','hon.read_journey_recommendations(text)',
    'hon.save_journey_recommendation(text,jsonb,text,uuid,uuid)','hon.set_journey_recommendation_status(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.journey_recommendations FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.journey_recommendations FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_parent_journey_recommendations(text),hon.read_journey_recommendations(text),
      hon.save_journey_recommendation(text,jsonb,text,uuid,uuid),hon.set_journey_recommendation_status(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0604 family referrals: private helpers and five tables; runtime executes the seven entry points only
-- (staff read/configure/reward, parent read/link, public read/submit).
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regprocedure('hon.submit_family_referral(text,jsonb,text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0604 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.guard_family_referral_rows()','hon.require_school_referral_actor(text,text)','hon.school_referral_program_json(uuid,uuid)',
    'hon.family_referral_display(text,integer)','hon.family_referral_staff_json(hon.family_referrals)','hon.read_school_referrals(text)','hon.family_referral_text(jsonb,integer,boolean,boolean)',
    'hon.school_referral_begin(uuid,text,text)','hon.configure_school_referral_program(text,jsonb,text,uuid,uuid)',
    'hon.decide_family_referral_reward(text,uuid,jsonb,text,uuid,uuid)','hon.family_referral_scope(text,boolean)',
    'hon.family_referral_program_live(uuid,uuid)','hon.read_parent_referrals(text)','hon.issue_parent_referral_link(text)',
    'hon.family_referral_code_live(text)','hon.read_public_referral(text)','hon.submit_family_referral(text,jsonb,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['school_referral_programs','school_referral_program_versions','school_referral_requests','family_referral_codes','family_referrals'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_referrals(text),hon.configure_school_referral_program(text,jsonb,text,uuid,uuid),
      hon.decide_family_referral_reward(text,uuid,jsonb,text,uuid,uuid),hon.read_parent_referrals(text),hon.issue_parent_referral_link(text),
      hon.read_public_referral(text),hon.submit_family_referral(text,jsonb,text) TO hon_runtime;
  END IF;
END $$;

-- 0605 parent app curriculum (cycles, app settings, staff commands): two runtime entry points. The four new tables, the new
-- curriculum_resources.cycle_id column and every helper stay migration-owner only.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regprocedure('hon.mutate_parent_app_curriculum(text,text,uuid,uuid,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0605 first'; END IF;
  FOREACH t IN ARRAY ARRAY['curriculum_cycles','curriculum_app_settings','curriculum_app_events','curriculum_app_requests'] LOOP
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL (cycle_id) ON hon.curriculum_resources FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.curriculum_app_name_ok(text,integer)','hon.guard_curriculum_cycle()','hon.guard_curriculum_app_settings()',
    'hon.curriculum_app_cycle_state(uuid,uuid,uuid)','hon.curriculum_app_projection(uuid,uuid,uuid)','hon.read_staff_parent_app_curriculum(text)',
    'hon.mutate_parent_app_curriculum(text,text,uuid,uuid,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_staff_parent_app_curriculum(text),hon.mutate_parent_app_curriculum(text,text,uuid,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0607 closed days for families: one private helper; the three replaced functions keep their 0329/0538 grants (none to runtime).
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.class_session_on_closed_day(hon.class_sessions)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0607 first'; END IF;
  REVOKE ALL ON FUNCTION hon.class_session_on_closed_day(hon.class_sessions) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.class_session_on_closed_day(hon.class_sessions) FROM %I',r); END LOOP;
END $$;
-- 0608 journey recommendation responses: three private helpers and one private table; two runtime entry points (parent answer; staff interest read).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.respond_parent_journey_recommendation(text,uuid,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0608 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.guard_journey_recommendation_response()','hon.journey_child_name_ok(text)','hon.journey_response_json(hon.journey_recommendation_responses,boolean)','hon.respond_parent_journey_recommendation(text,uuid,jsonb)','hon.read_journey_recommendation_interest(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.journey_recommendation_responses FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.journey_recommendation_responses FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.respond_parent_journey_recommendation(text,uuid,jsonb),hon.read_journey_recommendation_interest(text) TO hon_runtime;
  END IF;
END $$;

-- 0610 parent app curriculum read: the parent read and the staff preview are the only runtime entry points; the child
-- entries helper stays migration-owner only.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_parent_curriculum_app(text,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0610 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.curriculum_app_child_entries(uuid,uuid,uuid)','hon.read_parent_curriculum_app(text,uuid)','hon.read_staff_parent_app_curriculum_preview(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_parent_curriculum_app(text,uuid),hon.read_staff_parent_app_curriculum_preview(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0612 Point of Sale: seven private tables reached only through eight runtime entry points; the guard and helpers are
-- migration-owner only.
DO $$ DECLARE r text; t text; f text;
  entry text[]:=ARRAY['hon.read_pos(text,uuid)','hon.read_pos_sales(text,uuid,date,date)','hon.read_pos_sale(text,uuid,uuid)',
    'hon.save_pos_settings(text,jsonb,uuid)','hon.save_pos_item(text,jsonb,uuid)','hon.adjust_pos_stock(text,jsonb,uuid)',
    'hon.record_pos_sale(text,jsonb,uuid)','hon.refund_pos_sale(text,jsonb,uuid)'];
BEGIN
  IF to_regclass('hon.pos_sales') IS NULL THEN RAISE EXCEPTION 'Apply migration 0612 first'; END IF;
  FOREACH t IN ARRAY ARRAY['pos_settings','pos_items','pos_sales','pos_sale_lines','pos_refunds','pos_stock_moves','pos_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='hon' AND (p.proname LIKE 'pos\_%' OR p.proname='guard_pos_evidence' OR p.oid::regprocedure::text=ANY(entry)) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0613 POS sells Shopify products: one more private table (the stock changes owed to Shopify) and three more runtime
-- entry points (begin, rotate, finish). Its helpers are named pos_shopify_* and are closed by the 0612 block above.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.begin_pos_shopify_stock(text,jsonb)','hon.rotate_pos_shopify_credential(text,jsonb)','hon.finish_pos_shopify_stock(text,jsonb)'];
BEGIN
  IF to_regclass('hon.pos_shopify_stock_tasks') IS NULL THEN RAISE EXCEPTION 'Apply migration 0613 first'; END IF;
  REVOKE ALL ON TABLE hon.pos_shopify_stock_tasks FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.pos_shopify_stock_tasks FROM %I',r); END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='hon' AND (p.proname='guard_pos_shopify_stock_task' OR p.oid::regprocedure::text=ANY(entry)) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0614 POS Shopify orders for made-to-order items: one more private table (the orders owed to the print provider) and
-- two more runtime entry points (begin, finish). Helpers named pos_* are closed by the 0612 block above.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.begin_pos_shopify_order(text,jsonb)','hon.finish_pos_shopify_order(text,jsonb)'];
BEGIN
  IF to_regclass('hon.pos_shopify_orders') IS NULL THEN RAISE EXCEPTION 'Apply migration 0614 first'; END IF;
  REVOKE ALL ON TABLE hon.pos_shopify_orders FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.pos_shopify_orders FROM %I',r); END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='hon' AND (p.proname='guard_pos_shopify_order' OR p.oid::regprocedure::text=ANY(entry)) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0615 Commerce review (CA1): the COMMERCE_REVIEW kind on the shared AI text proposals; seven runtime entry points, every helper closed.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regprocedure('hon.begin_shopify_commerce_review(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0615 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.shopify_review_clip(text,integer)','hon.shopify_review_focuses()','hon.shopify_review_areas()','hon.shopify_review_brief_ok(jsonb)','hon.shopify_review_ok(jsonb)',
    'hon.shopify_review_facts(jsonb,uuid)','hon.shopify_review_view(uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_shopify_commerce_review(text,jsonb,uuid), hon.plan_shopify_commerce_review(text,uuid),
      hon.prepare_shopify_commerce_review(text,uuid,uuid,boolean), hon.fail_shopify_commerce_review(text,uuid,text,text),
      hon.record_shopify_commerce_review(text,uuid,jsonb), hon.read_shopify_commerce_reviews(text,uuid), hon.close_shopify_commerce_review(text,uuid,text) TO hon_runtime;
  END IF;
END $$;

-- 0617 Creative Studio design editor D1: six staff entry points (list, read, photo read, save, archive/restore, photo add).
-- Both tables keep forced RLS with no runtime privilege; every helper stays migration-owner only.
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.read_school_creative_designs(text,jsonb)','hon.read_school_creative_design(text,jsonb)',
    'hon.read_school_creative_design_photo(text,jsonb)','hon.save_school_creative_design(text,jsonb,text,uuid,uuid)',
    'hon.set_school_creative_design_status(text,jsonb,text,uuid,uuid)','hon.add_school_creative_design_photo(text,jsonb,text,uuid,uuid)'];
BEGIN
  IF to_regclass('hon.school_creative_designs') IS NULL OR to_regclass('hon.school_creative_design_photos') IS NULL THEN
    RAISE EXCEPTION 'Apply migration 0617 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.school_creative_designs','hon.school_creative_design_photos'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.creative_design_size(text)','hon.creative_design_name_ok(text)','hon.creative_design_num_ok(jsonb,numeric,numeric)',
      'hon.creative_design_color_ok(jsonb,boolean)','hon.creative_design_document_ok(jsonb,text)','hon.guard_school_creative_design()',
      'hon.guard_school_creative_design_photo()','hon.require_creative_design_actor(text,text)',
      'hon.school_creative_design_summary(hon.school_creative_designs)','hon.school_creative_design_json(hon.school_creative_designs)',
      'hon.school_creative_design_photo_json(hon.school_creative_design_photos)','hon.creative_design_command_begin(text,text,jsonb,text,uuid,uuid)',
      'hon.creative_design_room_check(uuid,uuid,text,uuid,boolean)',
      'hon.creative_design_command_finish(uuid,text,text,uuid,integer,jsonb,jsonb,text,uuid,uuid,jsonb)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0629 CRM trial authority hold (launch-readiness P1): one runtime entry point, no table access.
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.hold_crm_trial_authority(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0629 first'; END IF;
  REVOKE ALL ON FUNCTION hon.hold_crm_trial_authority(text) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.hold_crm_trial_authority(text) FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.hold_crm_trial_authority(text) TO hon_runtime;
  END IF;
END $$;

-- #177 / 0632 class sessions are read only through named SECURITY DEFINER functions. The runtime keeps INSERT (class
-- creation, without RETURNING) and gets no SELECT on hon.class_sessions; it gains EXECUTE on the operations-report counts
-- and the parent schedule reads only. Their shared guard helper stays private.
DO $$ DECLARE r text; f text; BEGIN
  REVOKE SELECT ON TABLE hon.class_sessions FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE SELECT ON TABLE hon.class_sessions FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.require_class_sessions_human_read()','hon.read_operations_report_session_counts(text,timestamptz,timestamptz)',
    'hon.read_parent_family_schedule(text,uuid,timestamptz,timestamptz)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_operations_report_session_counts(text,timestamptz,timestamptz),
      hon.read_parent_family_schedule(text,uuid,timestamptz,timestamptz) TO hon_runtime;
  END IF;
END $$;

-- 0639 Alex delegation plans (P1): the ALEX_DELEGATION_PLAN kind on the shared AI text proposals; eight runtime entry points,
-- every helper closed, and no runtime access to the two evidence tables.
DO $$ DECLARE r text; f regprocedure; t text; BEGIN
  IF to_regprocedure('hon.begin_alex_plan(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0639 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.guard_alex_plan_rows()','hon.alex_plan_areas()','hon.alex_plan_keys_are(jsonb,text[])','hon.alex_plan_line_ok(text,integer)',
    'hon.alex_plan_brief_ok(jsonb)','hon.alex_plan_ok(jsonb)','hon.alex_plan_actor(text)','hon.alex_plan_reader(text)','hon.alex_plan_fix_refs(uuid)',
    'hon.alex_plan_facts(text,uuid,jsonb)','hon.alex_plan_view(uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hon.alex_plan_staff_refs','hon.alex_plan_created_tasks'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_alex_plan(text,jsonb,uuid), hon.plan_alex_plan(text,uuid), hon.prepare_alex_plan(text,uuid,uuid,boolean),
      hon.fail_alex_plan(text,uuid,text,text), hon.record_alex_plan(text,uuid,jsonb), hon.read_alex_plans(text,uuid),
      hon.create_alex_plan_tasks(text,uuid,jsonb,text,uuid,uuid), hon.close_alex_plan(text,uuid,text) TO hon_runtime;
  END IF;
END $$;

-- 0640 Jordan follow-through (P2): the JORDAN_FOLLOW_UP kind on the shared AI text proposals; eight runtime entry points,
-- every helper closed, and no runtime access to the two evidence tables.
DO $$ DECLARE r text; f regprocedure; t text; BEGIN
  IF to_regprocedure('hon.begin_jordan_follow_up(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0640 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.jordan_follow_up_brief_ok(jsonb)','hon.jordan_follow_up_ok(jsonb)','hon.jordan_follow_up_actor(text)',
    'hon.jordan_follow_up_reader(text)','hon.jordan_follow_up_fix_refs(uuid,text)','hon.jordan_follow_up_facts(text,uuid,jsonb)',
    'hon.jordan_follow_up_view(uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hon.jordan_follow_up_refs','hon.jordan_follow_up_applied'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_jordan_follow_up(text,jsonb,uuid), hon.plan_jordan_follow_up(text,uuid), hon.prepare_jordan_follow_up(text,uuid,uuid,boolean),
      hon.fail_jordan_follow_up(text,uuid,text,text), hon.record_jordan_follow_up(text,uuid,jsonb), hon.read_jordan_follow_ups(text,uuid),
      hon.apply_jordan_follow_ups(text,uuid,jsonb,text,uuid,uuid), hon.close_jordan_follow_up(text,uuid,text) TO hon_runtime;
  END IF;
END $$;

-- 0641 Marcus marketing review (P3): the MARCUS_MARKETING_REVIEW kind on the shared AI text proposals; seven runtime entry
-- points and every helper closed. Text only; no tables.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regprocedure('hon.begin_marcus_review(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0641 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.marcus_review_brief_ok(jsonb)','hon.marcus_review_ok(jsonb)','hon.marcus_review_actor(text)',
    'hon.marcus_review_reader(text)','hon.marcus_review_facts(jsonb)','hon.marcus_review_view(uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_marcus_review(text,jsonb,uuid), hon.plan_marcus_review(text,uuid), hon.prepare_marcus_review(text,uuid,uuid,boolean),
      hon.fail_marcus_review(text,uuid,text,text), hon.record_marcus_review(text,uuid,jsonb), hon.read_marcus_reviews(text,uuid),
      hon.close_marcus_review(text,uuid,text) TO hon_runtime;
  END IF;
END $$;

-- 0643 Claire KPI report (P4): the CLAIRE_KPI_REPORT kind on the shared AI text proposals; seven runtime entry points,
-- every helper closed, and no runtime access to the counted-numbers evidence table.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regprocedure('hon.begin_claire_kpi_report(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0643 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.claire_kpi_codes()','hon.claire_kpi_brief_ok(jsonb)','hon.claire_kpi_ok(jsonb)','hon.claire_kpi_actor(text)',
    'hon.claire_kpi_reader(text)','hon.claire_kpi_count(integer)','hon.claire_kpi_facts(text,uuid,jsonb)','hon.claire_kpi_view(uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.claire_kpi_report_numbers FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.claire_kpi_report_numbers FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_claire_kpi_report(text,jsonb,uuid), hon.plan_claire_kpi_report(text,uuid), hon.prepare_claire_kpi_report(text,uuid,uuid,boolean),
      hon.fail_claire_kpi_report(text,uuid,text,text), hon.record_claire_kpi_report(text,uuid,jsonb), hon.read_claire_kpi_reports(text,uuid),
      hon.close_claire_kpi_report(text,uuid,text) TO hon_runtime;
  END IF;
END $$;

-- 0646 Maya renewal prep (P5): the MAYA_RENEWAL_PREP kind on the shared AI text proposals; eight runtime entry points,
-- every helper closed, and no runtime access to the alias or applied-link evidence tables.
DO $$ DECLARE r text; f regprocedure; t text; BEGIN
  IF to_regprocedure('hon.begin_maya_renewal_prep(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0646 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.maya_renewal_brief_ok(jsonb)','hon.maya_renewal_ok(jsonb)','hon.maya_renewal_reader(text)','hon.maya_renewal_actor(text)',
    'hon.maya_renewal_open_review(uuid)','hon.maya_renewal_fix_refs(uuid,text)','hon.maya_renewal_facts(text,uuid,jsonb)','hon.maya_renewal_view(uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hon.maya_renewal_refs','hon.maya_renewal_applied'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_maya_renewal_prep(text,jsonb,uuid), hon.plan_maya_renewal_prep(text,uuid), hon.prepare_maya_renewal_prep(text,uuid,uuid,boolean),
      hon.fail_maya_renewal_prep(text,uuid,text,text), hon.record_maya_renewal_prep(text,uuid,jsonb), hon.read_maya_renewal_preps(text,uuid),
      hon.apply_maya_renewal_preps(text,uuid,jsonb,text,uuid,uuid), hon.close_maya_renewal_prep(text,uuid,text) TO hon_runtime;
  END IF;
END $$;

-- 0647 Chad approved-draft send (P7): plan, read and cancel entry points; the approval transition stays a runtime entry point;
-- every helper closed, and no runtime access to the plan or send evidence tables.
DO $$ DECLARE r text; f regprocedure; t text; BEGIN
  IF to_regprocedure('hon.set_chad_draft_send_plan(text,uuid,jsonb,text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0647 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.guard_ai_draft_send_rows()','hon.ai_draft_reachable(uuid,text)','hon.chad_draft_send_view(uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hon.ai_draft_send_plans','hon.ai_draft_sends'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.set_chad_draft_send_plan(text,uuid,jsonb,text), hon.read_chad_draft_send(text,uuid), hon.cancel_chad_draft_send(text,uuid),
      hon.transition_chad_follow_up_draft(uuid,text), hon.read_chad_draft_send_for_review(uuid) TO hon_runtime;
  END IF;
END $$;
-- 0649 Maya check-in drafts (P8): nine entry points; every helper closed, and no runtime access to the target or send tables.
DO $$ DECLARE r text; f regprocedure; t text; BEGIN
  IF to_regprocedure('hon.begin_maya_check_in_draft(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0649 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.guard_maya_check_in_rows()','hon.maya_check_in_text_ok(text,integer)','hon.maya_check_in_line_ok(text,integer)',
    'hon.maya_check_in_brief_ok(jsonb)','hon.maya_check_in_ok(jsonb,text)','hon.maya_check_in_reader(text)','hon.maya_check_in_actor(text)',
    'hon.maya_check_in_at_risk_row(text,uuid)','hon.maya_check_in_recipient(uuid,text)','hon.maya_check_in_view(uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hon.maya_check_in_targets','hon.maya_check_in_sends'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_maya_check_in_draft(text,jsonb,uuid), hon.plan_maya_check_in_draft(text,uuid), hon.prepare_maya_check_in_draft(text,uuid,uuid,boolean),
      hon.fail_maya_check_in_draft(text,uuid,text,text), hon.record_maya_check_in_draft(text,uuid,jsonb), hon.read_maya_check_in_drafts(text,uuid),
      hon.approve_maya_check_in_draft(text,uuid,jsonb,text,uuid,uuid), hon.cancel_maya_check_in_send(text,uuid), hon.close_maya_check_in_draft(text,uuid,text) TO hon_runtime;
  END IF;
END $$;
-- 0650 Chad lead next steps (P9): eight entry points; every helper closed, and no runtime access to the alias or applied tables.
DO $$ DECLARE r text; f regprocedure; t text; BEGIN
  IF to_regprocedure('hon.begin_chad_lead_plan(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0650 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.chad_lead_plan_brief_ok(jsonb)','hon.chad_lead_plan_ok(jsonb)','hon.chad_lead_plan_trial_ahead(uuid)',
    'hon.chad_lead_plan_fix_refs(uuid,text)','hon.chad_lead_plan_facts(uuid,jsonb)','hon.chad_lead_plan_fits(uuid,jsonb)','hon.chad_lead_plan_view(uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hon.chad_lead_plan_refs','hon.chad_lead_plan_applied'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_chad_lead_plan(text,jsonb,uuid), hon.plan_chad_lead_plan(text,uuid), hon.prepare_chad_lead_plan(text,uuid,uuid,boolean),
      hon.fail_chad_lead_plan(text,uuid,text,text), hon.record_chad_lead_plan(text,uuid,jsonb), hon.read_chad_lead_plans(text,uuid),
      hon.record_chad_lead_plan_step(text,uuid,integer,jsonb), hon.close_chad_lead_plan(text,uuid,text) TO hon_runtime;
  END IF;
END $$;



-- 0620 checkout page share links: one private table and two private helpers; two runtime entry points (staff issue, public read).
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.issue_school_checkout_links(text)','hon.read_public_school_checkout(text)'];
BEGIN
  IF to_regclass('hon.school_checkout_links') IS NULL THEN RAISE EXCEPTION 'Apply migration 0620 first'; END IF;
  REVOKE ALL ON TABLE hon.school_checkout_links FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_checkout_links FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_checkout_link()','hon.public_school_checkout(text)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0621 school blasts: two private tables reached only through six runtime entry points (save, send, cancel, list, read, audience preview).
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.save_school_blast(text,jsonb,text,uuid,uuid)','hon.send_school_blast(text,jsonb,text,uuid,uuid)',
    'hon.cancel_school_blast(text,jsonb,text,uuid,uuid)','hon.read_school_blasts(text)','hon.read_school_blast(text,uuid)','hon.read_school_blast_audience(text,uuid)'];
  helpers text[]:=ARRAY['hon.school_blast_text_ok(jsonb,integer,integer)','hon.school_blast_line_ok(jsonb,integer)','hon.school_blast_audience_ok(jsonb)',
    'hon.guard_school_blast()','hon.require_school_blast_actor(text,text)','hon.school_blast_address(text,text,text)',
    'hon.school_blast_resolve(uuid,uuid,text,jsonb)','hon.school_blast_render(text,text,text,text,text)','hon.school_blast_json(hon.school_blasts)',
    'hon.school_blast_summary_json(hon.school_blasts)','hon.school_blast_begin(text,text,jsonb,text,uuid)',
    'hon.school_blast_finish(text,text,uuid,text,hon.school_blasts,jsonb,uuid,uuid)'];
  tables text[]:=ARRAY['hon.school_blasts','hon.school_blast_recipients'];
BEGIN
  IF to_regprocedure('hon.read_school_blast_audience(text,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0621 first'; END IF;
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY helpers||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0622 rank setup: the staff read and the closed command are the only runtime entry points; the program projection and
-- belt rule helpers stay migration-owner only.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_staff_rank_setup(text)','hon.mutate_rank_setup(text,text,uuid,uuid,jsonb,text,uuid,uuid)'];
BEGIN
  IF to_regprocedure('hon.mutate_rank_setup(text,text,uuid,uuid,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0622 first'; END IF;
  FOREACH f IN ARRAY entry||ARRAY['hon.rank_setup_program(uuid,uuid,uuid)','hon.rank_setup_rules(jsonb,integer,integer)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0655 native app sign-in codes are single use: the redemption ledger has no table privilege for anyone; hon_runtime may
-- only EXECUTE hon.redeem_mobile_handoff.
DO $$ DECLARE r text;
BEGIN
  IF to_regprocedure('hon.redeem_mobile_handoff(text,uuid,timestamptz)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0655 first'; END IF;
  REVOKE ALL ON TABLE hon.mobile_handoff_redemptions FROM PUBLIC;
  REVOKE ALL ON FUNCTION hon.redeem_mobile_handoff(text,uuid,timestamptz) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','authenticator','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.mobile_handoff_redemptions FROM %I',r);
    EXECUTE format('REVOKE ALL ON FUNCTION hon.redeem_mobile_handoff(text,uuid,timestamptz) FROM %I',r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.redeem_mobile_handoff(text,uuid,timestamptz) TO hon_runtime;
  END IF;
END $$;

-- 0627 public checkout orders: two private tables, six private helpers (family_checkout_taken as replaced by 0627); three
-- runtime entry points (public order, public order read, staff read); the 0620 public read as replaced by 0627.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.open_public_checkout_order(text,jsonb,text,boolean)','hon.read_public_checkout_order(text,text)',
    'hon.read_school_public_checkout_orders(text)','hon.read_public_school_checkout(text)'];
BEGIN
  IF to_regclass('hon.public_checkout_orders') IS NULL THEN RAISE EXCEPTION 'Apply migration 0627 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.public_checkout_orders','hon.public_checkout_rates'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_public_checkout_order()','hon.take_public_checkout_rate(uuid,text,integer)','hon.public_checkout_intake_ok()',
      'hon.public_checkout_order_for(uuid,text)','hon.public_checkout_order_json(hon.public_checkout_orders)','hon.settle_public_checkout_order()',
      'hon.family_checkout_taken(uuid,text)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0628 school media library: one private table reached only through seven runtime entry points (list, upload start and
-- finish, rename, delete, removal confirm, public link).
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.read_school_media(text)',
    'hon.begin_school_media_upload(text,jsonb,text,uuid,uuid)','hon.finish_school_media_upload(text,jsonb,uuid,uuid)',
    'hon.rename_school_media(text,jsonb,text,uuid,uuid)','hon.delete_school_media(text,jsonb,text,uuid,uuid)',
    'hon.confirm_school_media_removed(text,uuid,uuid,uuid)','hon.resolve_school_media_link(text)'];
  helpers text[]:=ARRAY['hon.school_media_title_ok(jsonb)','hon.school_media_new_token()','hon.guard_school_media_asset()',
    'hon.require_school_media_actor(text,text)','hon.school_media_json(hon.school_media_assets)','hon.school_media_usage(uuid,uuid)',
    'hon.school_media_begin(text,text,jsonb,text,uuid)','hon.school_media_current(uuid,uuid,jsonb)','hon.school_media_finish(text,text,uuid,text,hon.school_media_assets,jsonb,uuid,uuid)'];
  tables text[]:=ARRAY['hon.school_media_assets'];
BEGIN
  IF to_regprocedure('hon.resolve_school_media_link(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0628 first'; END IF;
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY helpers||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- AR1 0633 attendance report: one read-only runtime entry point (the 0331 actor check and 0520 members helper stay private).
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.read_attendance_report(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0633 first'; END IF;
  REVOKE ALL ON FUNCTION hon.read_attendance_report(text,jsonb) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.read_attendance_report(text,jsonb) FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_attendance_report(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- 0634 intake contact consent (IC1): one runtime entry point for staff adds and imports, and a read of the capture
-- evidence (forced RLS, tenant-scoped). The writer and the deferred lead trigger stay migration-owner only.
DO $$ DECLARE r text; f text;
BEGIN
  IF to_regprocedure('hon.record_staff_intake_consent(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0634 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.record_intake_consent(uuid,text,text,jsonb,uuid,boolean)','hon.intake_consent_after_lead()','hon.record_staff_intake_consent(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.communication_consent_captures FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.communication_consent_captures FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.record_staff_intake_consent(text,jsonb) TO hon_runtime;
    GRANT SELECT ON TABLE hon.communication_consent_captures TO hon_runtime;
  END IF;
END $$;

-- 0636 rank chart AI draft: the RANK_CHART kind on the shared AI text proposals; seven runtime entry points, every helper closed.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regprocedure('hon.begin_rank_chart_draft(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0636 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.rank_chart_brief_ok(jsonb)','hon.rank_chart_ok(jsonb)','hon.rank_chart_ai_actor(text)','hon.rank_chart_facts(jsonb)','hon.rank_chart_view(uuid,uuid)',
    'hon.begin_rank_chart_draft(text,jsonb,uuid)','hon.plan_rank_chart_draft(text,uuid)','hon.prepare_rank_chart_draft(text,uuid,uuid,boolean)',
    'hon.fail_rank_chart_draft(text,uuid,text,text)','hon.record_rank_chart_draft(text,uuid,jsonb)','hon.read_rank_chart_drafts(text,uuid)',
    'hon.close_rank_chart_draft(text,uuid,text)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_rank_chart_draft(text,jsonb,uuid), hon.plan_rank_chart_draft(text,uuid),
      hon.prepare_rank_chart_draft(text,uuid,uuid,boolean), hon.fail_rank_chart_draft(text,uuid,text,text),
      hon.record_rank_chart_draft(text,uuid,jsonb), hon.read_rank_chart_drafts(text,uuid), hon.close_rank_chart_draft(text,uuid,text) TO hon_runtime;
  END IF;
END $$;

-- 0638 Eian natural voice: one private table, two private helpers and five runtime entry points. The runtime gets no
-- table privilege; the shared S4 functions it re-creates keep the grants set in their own sections above.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.record_eian_speech_result(text,uuid,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0638 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.eian_speech_limits()','hon.eian_speech_unavailable_reason(uuid,uuid,boolean)',
      'hon.read_eian_speech_status(text,boolean)','hon.begin_eian_speech(text,text,text,integer)','hon.prepare_eian_speech(text,uuid,boolean)',
      'hon.fail_eian_speech(text,uuid,text,text)','hon.record_eian_speech_result(text,uuid,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.eian_speech_clips FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.eian_speech_clips FROM %I',r); END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_eian_speech_status(text,boolean), hon.begin_eian_speech(text,text,text,integer),
      hon.prepare_eian_speech(text,uuid,boolean), hon.fail_eian_speech(text,uuid,text,text), hon.record_eian_speech_result(text,uuid,jsonb) TO hon_runtime;
  END IF;
END $$;

-- 0652 staff agent speech: one private table, two private helpers and five runtime entry points. The runtime gets no
-- table privilege; the shared S4 functions it re-creates keep the grants set in their own sections above.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.record_agent_speech_result(text,uuid,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0652 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.agent_speech_limits()','hon.agent_speech_actor(text,text)',
      'hon.read_agent_speech_status(text,text,boolean)','hon.begin_agent_speech(text,text,text,text,integer)','hon.prepare_agent_speech(text,uuid,boolean)',
      'hon.fail_agent_speech(text,uuid,text,text)','hon.record_agent_speech_result(text,uuid,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.agent_speech_clips FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.agent_speech_clips FROM %I',r); END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_agent_speech_status(text,text,boolean), hon.begin_agent_speech(text,text,text,text,integer),
      hon.prepare_agent_speech(text,uuid,boolean), hon.fail_agent_speech(text,uuid,text,text), hon.record_agent_speech_result(text,uuid,jsonb) TO hon_runtime;
  END IF;
END $$;

-- 0642 Membership plan payment options: three staff entry points (setups read, publish with options, revise with options).
-- Both tables keep forced RLS with no runtime privilege; every helper stays migration-owner only.
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.read_school_membership_plan_setups(text)','hon.create_school_membership_plan_with_options(text,jsonb,uuid,uuid,uuid)',
    'hon.revise_school_membership_plan_with_options(text,uuid,jsonb,uuid,uuid,uuid)'];
BEGIN
  IF to_regclass('hon.membership_plan_version_setups') IS NULL OR to_regclass('hon.membership_plan_payment_options') IS NULL THEN
    RAISE EXCEPTION 'Apply migration 0642 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.membership_plan_version_setups','hon.membership_plan_payment_options'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_membership_plan_setup()','hon.membership_plan_setup_int(jsonb,integer,integer,boolean)','hon.membership_plan_validated_setup(jsonb)',
      'hon.membership_plan_setup_summary(uuid,integer)','hon.membership_plan_setup_terms(jsonb,jsonb)','hon.membership_plan_insert_setup(uuid,integer,jsonb,uuid)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0653 pictures inside email blasts: three private helpers; the campaign picture lookup is runnable only by the
-- communication worker (013). save_school_blast and send_school_blast keep their 0621 grants.
DO $$ DECLARE r text; f text;
  helpers text[]:=ARRAY['hon.school_blast_picture_ids(text)','hon.school_blast_body_ok(jsonb,text)','hon.school_blast_pictures_ready(uuid,uuid,text)',
    'hon.communication_email_pictures(uuid,uuid)'];
BEGIN
  IF to_regprocedure('hon.communication_email_pictures(uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0653 first'; END IF;
  FOREACH f IN ARRAY helpers LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    FOREACH f IN ARRAY helpers[1:3] LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM hon_communication_worker',f); END LOOP;
  END IF;
END $$;
-- 0654 school videos: seven runtime entry points (video upload start and finish, the in-process copy job's claim, finish
-- and fail, the public poster and page lookups) and two private helpers. The 0628 and 0653 functions it replaces keep
-- their grants.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.begin_school_video_upload(text,jsonb,text,uuid,uuid)','hon.finish_school_video_upload(text,jsonb,uuid,uuid)',
    'hon.claim_school_video_copy()','hon.finish_school_video_copy(uuid,uuid,jsonb)','hon.fail_school_video_copy(uuid,uuid,text)',
    'hon.resolve_school_video_poster(text)','hon.resolve_school_video_page(text)'];
  helpers text[]:=ARRAY['hon.school_video_copy_record(hon.school_media_assets,text,jsonb)','hon.school_blast_video_ids(text)'];
BEGIN
  IF to_regprocedure('hon.resolve_school_video_page(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0654 first'; END IF;
  FOREACH f IN ARRAY helpers||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0656 profile details on the contact card's Edit profile pop-up: two runtime entry points (read, save); the contact-list and
-- read-shape helpers are private; the details table has no runtime privilege.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_school_person_details(text,uuid,uuid)','hon.update_school_person_details(text,jsonb,uuid)'];
  fns text[]:=ARRAY['hon.person_profile_contact_list(jsonb,text,text)','hon.person_profile_details_json(uuid,text)']||entry; BEGIN
  IF to_regprocedure('hon.update_school_person_details(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0656 first'; END IF;
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  EXECUTE 'REVOKE ALL ON TABLE hon.person_profile_details FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.person_profile_details FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0658 staff-chosen phone alerts: one private request table and private helpers; no new runtime or worker entry point
-- (the staff commands and the worker claim keep their existing grants).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.request_parent_push(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0658 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.guard_parent_push_request()','hon.request_parent_push(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,uuid)',
    'hon.parent_push_choice(jsonb,text[])','hon.parent_push_principal_in_family(uuid,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.parent_push_requests FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.parent_push_requests FROM %I',r); END LOOP;
END $$;

-- 0659 membership details on the contact card: one read-only runtime entry point, EXECUTE for hon_runtime only.
DO $$ DECLARE r text; f text:='hon.read_school_contact_membership_details(text,jsonb)';
BEGIN
  IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'Apply migration 0659 first'; END IF;
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','authenticator','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END IF;
END $$;

-- 0675 HQ school lifecycle: two runtime entry points (transition, archive-dates read); three evidence tables stay forced RLS
-- with no runtime privilege; the actor and evidence-guard helpers stay migration-owner only.
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.transition_school_lifecycle_from_hq(text,uuid,text,text,text,uuid,uuid,uuid)','hon.read_hq_school_archive_dates(text)'];
BEGIN
  IF to_regclass('hon.hq_school_lifecycle_audit') IS NULL THEN RAISE EXCEPTION 'Apply migration 0675 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.hq_school_lifecycle_requests','hon.hq_school_lifecycle_audit','hon.hq_school_lifecycle_outbox'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_hq_school_lifecycle_evidence()','hon.require_hq_school_lifecycle_actor(text)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0676 HQ school plan assignments: three HQ entry points (read, assign, remove). Both tables keep forced RLS with no
-- runtime privilege; every helper stays migration-owner only.
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.read_hq_school_plan(text,uuid)','hon.assign_hq_school_plan(text,uuid,jsonb,uuid)','hon.remove_hq_school_plan(text,uuid,jsonb,uuid)'];
BEGIN
  IF to_regclass('hon.hq_school_plan_assignments') IS NULL OR to_regclass('hon.hq_school_plan_requests') IS NULL THEN
    RAISE EXCEPTION 'Apply migration 0676 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.hq_school_plan_assignments','hon.hq_school_plan_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_hq_school_plan_evidence()','hon.require_hq_school_plan_owner(text)','hon.hq_school_plan_owner_eligible(uuid)',
      'hon.hq_school_plan_json(hon.hq_school_plan_assignments)','hon.hq_school_plan_offers()','hon.hq_school_plan_current(uuid)',
      'hon.hq_school_plan_view(uuid,uuid)','hon.hq_school_plan_claim(uuid,uuid,text,text)','hon.hq_school_plan_lock(uuid,integer,boolean)',
      'hon.hq_school_plan_expected(jsonb)','hon.hq_school_plan_note(jsonb)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0677 HQ ad account connections: six HQ entry points (read, start, profile, claim, record, disconnect). Five forced-RLS
-- tables with no runtime privilege; every helper stays migration-owner only.
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.read_hq_ad_accounts(text)','hon.start_hq_ad_connect(text,jsonb,text)','hon.record_hq_ad_profile(text,uuid,text)',
    'hon.claim_hq_ad_connect(text,text)','hon.record_hq_ad_accounts(text,uuid,jsonb)','hon.disconnect_hq_ad_account(text,uuid,jsonb,uuid)'];
BEGIN
  IF to_regclass('hon.hq_ad_accounts') IS NULL THEN RAISE EXCEPTION 'Apply migration 0677 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.hq_ad_profile','hon.hq_ad_accounts','hon.hq_ad_connect_intents','hon.hq_ad_requests','hon.hq_ad_events'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_hq_ad()','hon.hq_ad_owner_eligible(uuid)','hon.require_hq_ad_actor(text,boolean)','hon.hq_ad_account_json(hon.hq_ad_accounts)',
      'hon.hq_ad_accounts_json()','hon.hq_ad_event(text,uuid,uuid,uuid,jsonb)','hon.hq_ad_open_intent(uuid,uuid)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0678 HQ Creative designs: three HQ tables with forced RLS and no runtime privilege; six HQ entry points only.
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.read_hq_creative_designs(text,jsonb)','hon.read_hq_creative_design(text,jsonb)','hon.read_hq_creative_design_photo(text,jsonb)',
    'hon.save_hq_creative_design(text,jsonb,uuid)','hon.set_hq_creative_design_status(text,jsonb,uuid)','hon.add_hq_creative_design_photo(text,jsonb,uuid)'];
BEGIN
  IF to_regclass('hon.hq_creative_designs') IS NULL OR to_regclass('hon.hq_creative_design_photos') IS NULL OR to_regclass('hon.hq_creative_design_requests') IS NULL THEN
    RAISE EXCEPTION 'Apply migration 0678 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.hq_creative_designs','hon.hq_creative_design_photos','hon.hq_creative_design_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_hq_creative_design()','hon.guard_hq_creative_design_append()','hon.hq_creative_design_summary(hon.hq_creative_designs)',
      'hon.hq_creative_design_json(hon.hq_creative_designs)','hon.hq_creative_design_photo_json(hon.hq_creative_design_photos)',
      'hon.hq_creative_design_claim(uuid,uuid,text,text)','hon.hq_creative_design_room_check(text,uuid,boolean)','hon.hq_creative_design_id(jsonb,text)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0680 Membership activates on signing: no runtime entry point. The outcome table keeps forced RLS with no client
-- privilege; the two functions (the deferred signature trigger and its per-membership start) stay migration-owner only.
DO $$ DECLARE r text; f text;
BEGIN
  IF to_regclass('hon.membership_signing_activations') IS NULL THEN RAISE EXCEPTION 'Apply migration 0680 first'; END IF;
  EXECUTE 'REVOKE ALL ON TABLE hon.membership_signing_activations FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.membership_signing_activations FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.membership_start_on_signing(hon.membership_agreement_signatures,uuid)','hon.membership_agreement_signed_starts()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
END $$;
-- 0681 staff timesheets: no self-approval except the school's system OWNER. One more private helper; the week decision stays the only entry point.
DO $$ DECLARE r text; f text:='hon.staff_time_actor_is_owner(uuid,uuid,uuid)';
BEGIN
  IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'Apply migration 0681 first'; END IF;
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
END $$;
-- 0685 Kai teaching journal: one private table reached only through three runtime entry points (own read, team read, save).
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_kai_journal(text,date,date)','hon.read_kai_team_journal(text,date,date)','hon.save_kai_journal_entry(text,jsonb,text,uuid,uuid)'];
  helpers text[]:=ARRAY['hon.kai_journal_text_ok(text,integer,boolean)','hon.kai_journal_topics_ok(text[])','hon.guard_kai_journal_entry()',
    'hon.require_kai_journal_actor(text)','hon.kai_journal_json(hon.kai_journal_entries)','hon.kai_journal_display_name(uuid)'];
BEGIN
  IF to_regprocedure('hon.save_kai_journal_entry(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0685 first'; END IF;
  EXECUTE 'REVOKE ALL ON TABLE hon.kai_journal_entries FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.kai_journal_entries FROM %I',r); END LOOP;
  FOREACH f IN ARRAY helpers||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- G1 0686 monthly goal plan: one read-only runtime entry point; the shared renewals-due helper and the rate and pace
-- builders are private. The runtime gains no table privilege.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_monthly_goal_plan(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0686 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.school_renewals_due(uuid,uuid,timestamptz,timestamptz,timestamptz)','hon.monthly_goal_rate(bigint,bigint,integer,numeric)',
    'hon.monthly_goal_pace(numeric,numeric,numeric,integer)','hon.read_monthly_goal_plan(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_monthly_goal_plan(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- 0687 Conversation AI test chat: the CONVERSATION_TEST kind on the shared AI text proposals; six runtime entry points.
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.ai_text_kinds WHERE kind='CONVERSATION_TEST') THEN RAISE EXCEPTION 'Apply migration 0687 first'; END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_conversation_ai_test(text,jsonb,uuid), hon.conversation_ai_test_planning_reference(text,uuid),
      hon.prepare_conversation_ai_test(text,uuid,uuid,boolean), hon.fail_conversation_ai_test(text,uuid,text,text),
      hon.record_conversation_ai_test(text,uuid,jsonb), hon.read_conversation_ai_test(text,boolean) TO hon_runtime;
  END IF;
END $$;
-- 0689 HQ school AI cost alerts: acknowledgements are migration-owner only; the runtime may only call the HQ read and command.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.ai_school_cost_alert_acknowledgements') IS NULL THEN RAISE EXCEPTION 'Apply migration 0689 first'; END IF;
  REVOKE ALL ON TABLE hon.ai_school_cost_alert_acknowledgements FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE 'REVOKE ALL ON TABLE hon.ai_school_cost_alert_acknowledgements FROM '||quote_ident(r);
    FOREACH f IN ARRAY ARRAY['guard_ai_school_cost_alert_acknowledgements()','ai_school_cost_level_rank(text)',
      'ai_school_cost_alert_crossed_at(uuid,uuid,tstzrange,bigint,text)','ai_school_cost_alert_rows(timestamptz)',
      'read_ai_school_cost_alerts_from_hq(text)','command_ai_school_cost_alert_acknowledgement(text,jsonb,uuid)'] LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_ai_school_cost_alerts_from_hq(text), hon.command_ai_school_cost_alert_acknowledgement(text,jsonb,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0690 AI website edits on creative credits: two private tables (the billing registry and the proposal-to-reservation link),
-- private helpers (the CW1 block above already revokes every creative function), one runtime read of the website price.
-- The replaced shared AI text functions and CW1 functions keep the grants set in their own sections above.
DO $$ DECLARE r text; t text; f text; BEGIN
  IF to_regprocedure('hon.read_school_website_ai_price(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0690 first'; END IF;
  FOREACH t IN ARRAY ARRAY['ai_text_creative_billing','ai_text_creative_reservations'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_ai_text_creative()','hon.guard_website_creative_reservation()','hon.ai_text_creative_settle()',
      'hon.ai_text_creative_applies(hon.ai_text_proposals,timestamptz)',
      'hon.ai_text_creative_reserve(hon.ai_text_proposals,hon.ai_invocation_plans)','hon.read_school_website_ai_price(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_website_ai_price(text) TO hon_runtime;
  END IF;
END $$;
-- 0691 creative media storage: one private forced-RLS table, private helpers and the stored-result worker function (013
-- grants it to hon_communication_worker only); three runtime entry points.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.creative_stored_objects') IS NULL THEN RAISE EXCEPTION 'Apply migration 0691 first'; END IF;
  EXECUTE 'REVOKE ALL ON TABLE hon.creative_stored_objects FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.creative_stored_objects FROM %I', r);
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace
      AND p.proname IN ('guard_creative_stored_object','creative_school_object','record_creative_provider_job_stored_result') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.authorize_creative_asset_read(text,uuid,uuid), hon.delete_creative_asset(text,uuid,uuid),
    hon.confirm_creative_asset_removed(text,uuid,uuid) TO hon_runtime;
END $$;
-- 0692 creative asset review: one private forced-RLS append-only table, private helpers; two new runtime entry points
-- (the replaced read grant keeps its 0691 grant).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.creative_asset_reviews') IS NULL THEN RAISE EXCEPTION 'Apply migration 0692 first'; END IF;
  EXECUTE 'REVOKE ALL ON TABLE hon.creative_asset_reviews FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.creative_asset_reviews FROM %I', r);
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace
      AND p.proname IN ('guard_creative_asset_review','creative_asset_review_status','creative_reviewer_holds') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  GRANT EXECUTE ON FUNCTION hon.review_creative_asset(text,uuid,uuid,text), hon.list_creative_review_queue(text,uuid,integer) TO hon_runtime;
END $$;
-- 0693 school voice apps (CL2): one private forced-RLS table; one staff runtime entry point (phone token authorization);
-- claim, record and key reads belong to the communication worker (013); the guard is migration-owner only.
DO $$ DECLARE r text; f text;
  closed text[]:=ARRAY['hon.read_schools_needing_voice_app(integer)','hon.begin_school_voice_app(uuid,integer)','hon.record_school_voice_app_twiml(uuid,uuid,text)',
    'hon.complete_school_voice_app(uuid,uuid,text,text,text)','hon.read_school_voice_app(uuid)','hon.guard_school_voice_app()'];
BEGIN
  IF to_regprocedure('hon.authorize_school_phone_token(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0693 first'; END IF;
  FOREACH f IN ARRAY closed||ARRAY['hon.authorize_school_phone_token(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.school_voice_apps FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.school_voice_apps FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN GRANT EXECUTE ON FUNCTION hon.authorize_school_phone_token(text) TO hon_runtime; END IF;
END $$;

-- 0694 HQ calls (CL5): six private forced-RLS tables with no policy; nine HQ runtime entry points; provider entry points
-- belong to the communication worker (013); guards and helpers are migration-owner only.
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.read_hq_calling(text)','hon.set_hq_calling_settings(text,jsonb)','hon.set_my_hq_call_ringing(text,jsonb)',
    'hon.start_hq_call(text,jsonb,text)','hon.read_hq_calls(text,jsonb)','hon.update_hq_call(text,jsonb)','hon.set_hq_do_not_call(text,jsonb)',
    'hon.open_hq_call_recording(text,uuid)','hon.authorize_hq_phone_token(text)'];
  closed text[]:=ARRAY['hon.hq_needs_voice_app()','hon.begin_hq_voice_app(integer)','hon.record_hq_voice_app_twiml(uuid,text)',
    'hon.complete_hq_voice_app(uuid,text,text,text)','hon.read_hq_voice_app()','hon.connect_hq_client_call(uuid,text,text)',
    'hon.route_hq_incoming_call(text,text,text)','hon.record_hq_call_status(text,text,text,integer,timestamptz)',
    'hon.record_hq_call_voicemail(text,text,integer)','hon.read_hq_call_recordings_due(integer)','hon.mark_hq_call_recording_deleted(uuid,text)',
    'hon.guard_hq_call()','hon.guard_hq_calling_row()','hon.guard_hq_voice_app()','hon.guard_hq_call_evidence()','hon.hq_call_identity(uuid)',
    'hon.hq_call_staff_ok(uuid)','hon.hq_call_number()','hon.hq_call_contact(text)','hon.expire_hq_calls()','hon.hq_call_json(hon.hq_calls)',
    'hon.hq_call_evidence(uuid,uuid,text,text,jsonb)','hon.hq_call_state(hon.hq_calls)'];
BEGIN
  IF to_regprocedure('hon.start_hq_call(text,jsonb,text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0694 first'; END IF;
  FOREACH f IN ARRAY entry||closed LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hq_calling_settings','hq_call_staff','hq_calls','hq_do_not_call','hq_voice_app','hq_call_events'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0696 HQ goes inside a school: three runtime entry points (enter, leave, own visits read); four evidence tables stay
-- forced RLS with no runtime privilege; the visit check, role sync, actor, timestamp and evidence-guard helpers stay
-- migration-owner only.
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.enter_school_as_hq(text,uuid,text,uuid,uuid,uuid)','hon.leave_school_as_hq(text,uuid,uuid,uuid,uuid)','hon.read_my_hq_school_visits(text)'];
BEGIN
  IF to_regclass('hon.hq_school_visits') IS NULL THEN RAISE EXCEPTION 'Apply migration 0696 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.hq_school_visit_requests','hon.hq_school_visits','hon.hq_school_visit_audit','hon.hq_school_visit_outbox'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_hq_school_visit_evidence()','hon.hq_visit_active(uuid)','hon.ensure_hq_support_role(uuid)',
      'hon.require_hq_school_visit_actor(text)','hon.hq_school_visit_ts(timestamp with time zone)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0699 school plan features: one runtime entry point (any eligible staff member reads the school's plan features); the
-- list helper stays migration-owner only.
DO $$ DECLARE r text; f text;
BEGIN
  IF to_regprocedure('hon.read_school_plan_features(text,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0699 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.school_plan_features(uuid,uuid)','hon.read_school_plan_features(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_plan_features(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0705 design AI draft: the DESIGN_DRAFT kind on the shared AI text proposals; seven runtime entry points, every helper closed.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regprocedure('hon.begin_design_draft(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0705 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.design_draft_word_ok(jsonb,integer,integer,boolean)','hon.design_draft_ok(jsonb)','hon.design_draft_brief_ok(jsonb)',
    'hon.design_draft_ai_actor(text)','hon.design_draft_facts(jsonb)','hon.design_draft_view(uuid,uuid)',
    'hon.begin_design_draft(text,jsonb,uuid)','hon.plan_design_draft(text,uuid)','hon.prepare_design_draft(text,uuid,uuid,boolean)',
    'hon.fail_design_draft(text,uuid,text,text)','hon.record_design_draft(text,uuid,jsonb)','hon.read_design_drafts(text,uuid)',
    'hon.close_design_draft(text,uuid,text)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_design_draft(text,jsonb,uuid), hon.plan_design_draft(text,uuid),
      hon.prepare_design_draft(text,uuid,uuid,boolean), hon.fail_design_draft(text,uuid,text,text),
      hon.record_design_draft(text,uuid,jsonb), hon.read_design_drafts(text,uuid), hon.close_design_draft(text,uuid,text) TO hon_runtime;
  END IF;
END $$;

-- 0706 design AI creative credits: one runtime read (the price of the next AI design); the billing row is data in the 0690 registry.
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.read_design_draft_price(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0706 first'; END IF;
  REVOKE ALL ON FUNCTION hon.read_design_draft_price(text) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.read_design_draft_price(text) FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN GRANT EXECUTE ON FUNCTION hon.read_design_draft_price(text) TO hon_runtime; END IF;
END $$;

-- 0707 school plan upgrade: one runtime entry point (an exact-school purchaser reads the current price schedule of each
-- published offer); per-plan price terms and the plan features helper stay migration-owner only.
DO $$ DECLARE r text; f text;
BEGIN
  IF to_regprocedure('hon.read_saas_school_price_schedules(text,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0707 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.saas_price_content(uuid,uuid)','hon.school_plan_features(uuid,uuid)','hon.read_saas_school_price_schedules(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_school_price_schedules(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0710 open HON OS sign-up and trials: one private forced-RLS table (program versions); the HQ program switch and the HQ
-- program read are the new runtime entry points. Helpers and triggers stay migration-owner only.
DO $$ DECLARE r text; f text;
BEGIN
  IF to_regprocedure('hon.set_hon_os_programs(text,jsonb,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0710 first'; END IF;
  ALTER TABLE hon.hon_os_program_versions ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.hon_os_program_versions FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.hon_os_program_versions FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.hon_os_program_versions FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.hon_os_signup_status()','hon.hon_os_trial_status()','hon.stamp_hon_os_signup_program_status()',
      'hon.stamp_hon_os_trial_program_status()','hon.hon_os_signup_terms_current()','hon.guard_hon_os_signup_current_terms()',
      'hon.hon_os_programs_now()','hon.hon_os_programs_json(hon.hon_os_program_versions)','hon.guard_hon_os_program_version_insert()',
      'hon.verify_hon_os_program_version_evidence()','hon.set_hon_os_programs(text,jsonb,uuid,uuid,uuid)','hon.read_hon_os_programs(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.set_hon_os_programs(text,jsonb,uuid,uuid,uuid),hon.read_hon_os_programs(text) TO hon_runtime;
  END IF;
END $$;

-- 0714 family invitation email: one fixed runtime entry point (decides and records one invitation email).
DO $$ DECLARE r text;
BEGIN
  IF to_regprocedure('hon.record_school_family_invitation_email(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0714 first'; END IF;
  REVOKE ALL ON FUNCTION hon.record_school_family_invitation_email(text,jsonb,uuid) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.record_school_family_invitation_email(text,jsonb,uuid) FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.record_school_family_invitation_email(text,jsonb,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0715 HQ prospects pipeline board: no table privileges; HQ marketing reads the board, moves prospects and saves stages.
DO $$ DECLARE t text; r text; BEGIN
  IF to_regprocedure('hon.read_hq_prospect_board(text)') IS NULL THEN RAISE EXCEPTION 'Apply HQ prospect pipeline migration 0715 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hq_prospect_pipeline','hq_prospect_stages','hq_prospect_board_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_hq_prospect_board(text), hon.move_hq_prospect_stage(text,uuid,jsonb,uuid),
      hon.save_hq_prospect_stages(text,jsonb,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0716 blast recipients read: one runtime entry point (who a sent blast went to, with each message's delivery state).
DO $$ DECLARE r text; f text:='hon.read_school_blast_recipients(text,uuid)';
BEGIN
  IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'Apply migration 0716 first'; END IF;
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END IF;
END $$;
-- 0718 HQ creative provider jobs: three private forced-RLS tables, private helpers, worker functions (013 grants them to
-- hon_communication_worker only); seven runtime entry points (the HQ record keeps its 0253 grant).
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regclass('hon.hq_creative_provider_jobs') IS NULL THEN RAISE EXCEPTION 'Apply migration 0718 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hq_creative_provider_jobs','hq_creative_stored_objects','hq_creative_asset_reviews'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r);
    END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace
      AND p.proname IN ('hq_creative_provider_job_json','hq_creative_record_result','hq_creative_close_provider_job','claim_hq_creative_provider_jobs',
        'hq_creative_leased_job','record_hq_creative_provider_job_poll','record_hq_creative_provider_job_result','record_hq_creative_provider_job_stored_result',
        'hq_creative_object','hq_creative_asset_review','creative_provider_committed_micros','hq_creative_generation_json') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_hq_creative_provider_submission(text,uuid), hon.record_hq_creative_provider_submission(text,uuid,text),
      hon.record_hq_creative_generation_result(text,uuid,jsonb), hon.authorize_hq_creative_asset_read(text,uuid), hon.delete_hq_creative_asset(text,uuid),
      hon.confirm_hq_creative_asset_removed(text,uuid), hon.review_hq_creative_asset(text,uuid,text) TO hon_runtime;
  END IF;
END $$;

-- 0721 Open in Canva (C1a): four private forced-RLS tables (connect attempts, connections, sealed credentials, design
-- links); nine runtime entry points. The guard, the commit check and the helpers stay migration-owner only.
DO $$ DECLARE r text; f text; t text;
BEGIN
  IF to_regprocedure('hon.begin_canva_export(text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0721 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.canva_connect_intents','hon.canva_connections','hon.canva_credentials','hon.canva_design_links'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_canva()','hon.canva_check_credential()','hon.canva_actor(text)','hon.canva_audit(uuid,text,uuid,jsonb,uuid)',
      'hon.canva_live(uuid)','hon.canva_text_ok(jsonb,text)','hon.read_canva(text,jsonb)','hon.start_canva_connect(text,text)','hon.claim_canva_connect(text,text)',
      'hon.record_canva_connection(text,jsonb,uuid)','hon.read_canva_credential(text)','hon.rotate_canva_credential(text,jsonb,uuid)',
      'hon.disconnect_canva(text,uuid)','hon.record_canva_send(text,jsonb,uuid)','hon.begin_canva_export(text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_canva(text,jsonb),hon.start_canva_connect(text,text),hon.claim_canva_connect(text,text),
      hon.record_canva_connection(text,jsonb,uuid),hon.read_canva_credential(text),hon.rotate_canva_credential(text,jsonb,uuid),
      hon.disconnect_canva(text,uuid),hon.record_canva_send(text,jsonb,uuid),hon.begin_canva_export(text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0722 HQ blasts to leads: no table privileges and no new runtime entry point (the 0712 blast commands carry lead audiences).
DO $$ DECLARE t text; r text; BEGIN
  IF to_regprocedure('hon.claim_hq_prospect_deliveries(text[],integer,integer)') IS NULL THEN RAISE EXCEPTION 'Apply HQ lead blasts migration 0722 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hq_prospect_deliveries','hq_prospect_delivery_events','hq_prospect_delivery_transitions','hq_blast_leads','hq_blast_lead_engagements'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  REVOKE ALL ON FUNCTION hon.claim_hq_prospect_deliveries(text[],integer,integer),
    hon.record_hq_prospect_send_result(uuid,uuid,text,text,text,text,integer,text,text,integer),
    hon.hq_prospect_provider_event(text,text,text,uuid,text,timestamptz,bigint), hon.hq_blast_lead_resolve(jsonb,text) FROM PUBLIC, hon_runtime;
END $$;

-- 0723 HQ creative avatars: two private forced-RLS tables, private helpers and the commit-time guard; four runtime entry points.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regclass('hon.hq_creative_avatars') IS NULL THEN RAISE EXCEPTION 'Apply migration 0723 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hq_creative_avatars','hq_creative_avatar_videos'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r);
    END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace
      AND p.proname IN ('guard_hq_creative_avatar_generation','hq_creative_avatar_status','hq_creative_avatar_json','hq_creative_avatar_video_json',
        'create_hq_creative_avatar','create_hq_creative_avatar_video','read_hq_creative_avatars','read_hq_creative_avatar') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.create_hq_creative_avatar(text,jsonb,jsonb,uuid), hon.create_hq_creative_avatar_video(text,jsonb,jsonb,uuid),
      hon.read_hq_creative_avatars(text), hon.read_hq_creative_avatar(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0724 HQ creative digital twins: three private forced-RLS tables, private helpers; four runtime entry points.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regclass('hon.hq_creative_twin_consents') IS NULL THEN RAISE EXCEPTION 'Apply migration 0724 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hq_creative_twin_consents','hq_creative_twin_media','hq_creative_twin_withdrawals'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r);
    END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace
      AND p.proname IN ('hq_creative_twin_voice_ok','guard_hq_creative_twin_media','hq_creative_twin_live','hq_creative_twin_json',
        'save_hq_creative_twin','read_hq_creative_twins','read_hq_creative_twin_media','delete_hq_creative_twin') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.save_hq_creative_twin(text,jsonb,text,text,uuid), hon.read_hq_creative_twins(text),
      hon.read_hq_creative_twin_media(text,uuid,text), hon.delete_hq_creative_twin(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0731 email AI draft: the EMAIL_DRAFT kind on the shared AI text proposals (creative-billed as email.generate); eight runtime
-- entry points (seven draft commands and reads plus the price read), every helper closed.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regprocedure('hon.begin_email_draft(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0731 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.email_draft_text_ok(jsonb,integer,integer,boolean)','hon.email_draft_ok(jsonb)','hon.email_draft_brief_ok(jsonb)',
    'hon.email_draft_ai_actor(text)','hon.email_draft_facts(jsonb)','hon.email_draft_view(uuid,uuid)',
    'hon.begin_email_draft(text,jsonb,uuid)','hon.plan_email_draft(text,uuid)','hon.prepare_email_draft(text,uuid,uuid,boolean)',
    'hon.fail_email_draft(text,uuid,text,text)','hon.record_email_draft(text,uuid,jsonb)','hon.read_email_drafts(text,uuid)',
    'hon.close_email_draft(text,uuid,text)','hon.read_email_draft_price(text)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_email_draft(text,jsonb,uuid), hon.plan_email_draft(text,uuid),
      hon.prepare_email_draft(text,uuid,uuid,boolean), hon.fail_email_draft(text,uuid,text,text),
      hon.record_email_draft(text,uuid,jsonb), hon.read_email_drafts(text,uuid), hon.close_email_draft(text,uuid,text),
      hon.read_email_draft_price(text) TO hon_runtime;
  END IF;
END $$;
-- 0731 email designer: the blast design template lookup is runnable only by the communication worker (013), never the runtime.
DO $$ DECLARE r text; f text:='hon.communication_email_design_template(uuid,uuid)'; BEGIN
  IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'Apply migration 0731 first'; END IF;
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
END $$;

-- 0725 HQ California sales tax: two private forced-RLS tables, private helpers; two runtime entry points (the HQ report
-- read and the HQ-owner rate add).
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regclass('hon.hq_ca_tax_rates') IS NULL THEN RAISE EXCEPTION 'Apply migration 0725 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hq_ca_tax_rates','hq_ca_tax_rate_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r);
    END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace
      AND p.proname IN ('hq_ca_tax_start','hq_ca_tax_postal','hq_ca_tax_city','hq_ca_tax_rate_for','hq_ca_tax_rate_json','hq_ca_tax_lines',
        'read_hq_ca_sales_tax','add_hq_ca_tax_rate') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_hq_ca_sales_tax(text,text,integer), hon.add_hq_ca_tax_rate(text,jsonb,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0726 Creative Studio on free-access schools (HQ owner mode OFF / HQ_CREDITS / HON_OWN): two private forced-RLS tables,
-- private helpers; only the HQ command and read reach the runtime.
DO $$ DECLARE f text; r text; BEGIN
  IF to_regprocedure('hon.command_saas_creative_free_school(text,jsonb,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0726 first'; END IF;
  REVOKE ALL ON TABLE hon.saas_creative_free_schools, hon.saas_creative_free_school_commands FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.saas_creative_free_schools, hon.saas_creative_free_school_commands FROM %I', r);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['guard_creative_free_school_commands()','guard_creative_free_schools()','saas_creative_free_exception(uuid)',
    'saas_creative_free_mode(uuid)','ai_org_spend_allowed_for_school(uuid,uuid,timestamptz,text)','saas_creative_lot_available(hon.saas_creative_lots,timestamptz)',
    'saas_creative_lot_rank(text)','saas_creative_balance_json(uuid,timestamptz)','saas_creative_eligibility(uuid,timestamptz)',
    'command_saas_creative_free_school(text,jsonb,uuid)','read_saas_creative_free_schools_from_hq(text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.command_saas_creative_free_school(text,jsonb,uuid), hon.read_saas_creative_free_schools_from_hq(text) TO hon_runtime;
  END IF;
END $$;

-- 0727 lead form text opt-in (TX1): one new runtime entry point (submit with the submitter's IP and browser for the
-- text consent proof); the wording, policy link and consent helpers stay migration-owner only.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.submit_public_form_with_client(text,jsonb,text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0727 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.lead_form_text_wording(text,text)','hon.lead_form_policy_base(uuid,uuid,text)',
      'hon.lead_form_text_consent(uuid,uuid,text,text)','hon.submit_public_form_with_client(text,jsonb,text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.submit_public_form_with_client(text,jsonb,text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- 0729 school demo data v2: the loader, collect and plan guard stay migration-owner only; one runtime entry point, the
-- current staff school's name for the home greeting (same identity rules as 0141's resolver).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_current_staff_school_name(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0729 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.read_current_staff_school_name(text)','hon.school_demo_data_write(uuid,uuid,uuid,uuid,uuid,uuid)',
      'hon.school_demo_data_collect(uuid,uuid,uuid)','hon.guard_membership_plan()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_current_staff_school_name(text) TO hon_runtime;
  END IF;
END $$;

-- 0730 contact notes and tasks: two private forced-RLS tables, private helpers; three runtime entry points.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regclass('hon.contact_notes') IS NULL OR to_regprocedure('hon.change_school_contact_task(text,jsonb,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Apply migration 0730 first'; END IF;
  FOREACH t IN ARRAY ARRAY['contact_notes','contact_tasks'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r);
    END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace
      AND p.proname IN ('guard_contact_work_rows','contact_work_json','contact_work_begin','read_school_contact_work',
        'change_school_contact_note','change_school_contact_task') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_contact_work(text,uuid,uuid), hon.change_school_contact_note(text,jsonb,uuid),
      hon.change_school_contact_task(text,jsonb,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0732 contact merge tags: one runtime entry point (the four values for one contact); the fill helpers and the
-- communication_messages trigger function stay private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_school_contact_merge_values(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0732 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.school_merge_clean(text)','hon.school_merge_values(uuid,uuid,uuid,timestamptz)','hon.school_merge_fill(text,uuid,uuid,uuid)',
    'hon.communication_messages_fill_contact_tags()','hon.work_items_fill_contact_tags()','hon.read_school_contact_merge_values(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_contact_merge_values(text,jsonb) TO hon_runtime; END IF;
END $$;

-- 0734 Google reviews: three private forced-RLS tables, private helpers and the REVIEW_REPLY kind on the shared AI text
-- proposals; thirteen runtime entry points, every helper closed.
DO $$ DECLARE r text; f regprocedure; t text; BEGIN
  IF to_regclass('hon.school_google_reviews') IS NULL THEN RAISE EXCEPTION 'Apply migration 0734 first'; END IF;
  FOREACH t IN ARRAY ARRAY['school_google_reviews','school_google_review_replies','school_google_review_syncs'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_google_reviews()','hon.school_google_review_reply_json(hon.school_google_review_replies)',
    'hon.school_google_review_json(hon.school_google_reviews)','hon.read_school_google_reviews(text,jsonb)','hon.start_school_google_review_sync(text,uuid,uuid)',
    'hon.record_school_google_reviews(text,uuid,uuid,jsonb,uuid,uuid)','hon.school_google_review_at(uuid,uuid,uuid)',
    'hon.start_school_google_review_reply(text,uuid,jsonb,text,uuid,uuid)','hon.record_school_google_review_reply_result(text,uuid,uuid,text,uuid,uuid)',
    'hon.resolve_school_google_review_reply(text,uuid,jsonb,text,uuid,uuid)','hon.review_reply_draft_ok(jsonb)','hon.review_reply_brief_ok(jsonb)',
    'hon.review_reply_ai_actor(text)','hon.review_reply_facts(jsonb)','hon.review_reply_view(uuid,uuid)','hon.begin_review_reply_draft(text,jsonb,uuid)',
    'hon.plan_review_reply_draft(text,uuid)','hon.prepare_review_reply_draft(text,uuid,uuid,boolean)','hon.fail_review_reply_draft(text,uuid,text,text)',
    'hon.record_review_reply_draft(text,uuid,jsonb)','hon.read_review_reply_draft(text,uuid)','hon.close_review_reply_draft(text,uuid,text)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_google_reviews(text,jsonb),hon.start_school_google_review_sync(text,uuid,uuid),
      hon.record_school_google_reviews(text,uuid,uuid,jsonb,uuid,uuid),hon.start_school_google_review_reply(text,uuid,jsonb,text,uuid,uuid),
      hon.record_school_google_review_reply_result(text,uuid,uuid,text,uuid,uuid),hon.resolve_school_google_review_reply(text,uuid,jsonb,text,uuid,uuid),
      hon.begin_review_reply_draft(text,jsonb,uuid),hon.plan_review_reply_draft(text,uuid),hon.prepare_review_reply_draft(text,uuid,uuid,boolean),
      hon.fail_review_reply_draft(text,uuid,text,text),hon.record_review_reply_draft(text,uuid,jsonb),hon.read_review_reply_draft(text,uuid),
      hon.close_review_reply_draft(text,uuid,text) TO hon_runtime;
  END IF;
END $$;

-- 0737 HQ school locations: one runtime entry point (add a location to an existing organization, HQ provisioning
-- authority bound to the verified HQ principal); the 0729 demo loader, replaced to vary by location, stays migration-owner only.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.add_school_location_from_hq_human(text,uuid,uuid,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0737 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.add_school_location_from_hq_human(text,uuid,uuid,jsonb,text,uuid,uuid)','hon.school_demo_data_write(uuid,uuid,uuid,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.add_school_location_from_hq_human(text,uuid,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0738 personal checkout links: three runtime entry points plus the 0627 orders read; two private forced-RLS tables;
-- the token, fill and live helpers stay private.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regclass('hon.school_checkout_contact_links') IS NULL THEN RAISE EXCEPTION 'Apply migration 0738 first'; END IF;
  FOREACH t IN ARRAY ARRAY['school_checkout_contact_links','public_checkout_order_contacts'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_checkout_contact_rows()','hon.school_checkout_contact_hash(text)','hon.school_checkout_contact_ok(uuid,uuid,uuid)',
    'hon.school_checkout_contact_mint(uuid,uuid,uuid,uuid,text,uuid)','hon.school_checkout_contact_fill(text,uuid,uuid,uuid,text,uuid)',
    'hon.school_checkout_contact_live(text,text)','hon.school_checkout_contact_strip(text)','hon.create_school_checkout_contact_link(text,jsonb)','hon.read_public_school_checkout_contact(text,text)',
    'hon.open_public_checkout_order_contact(text,jsonb,text,boolean,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.create_school_checkout_contact_link(text,jsonb), hon.read_public_school_checkout_contact(text,text),
      hon.open_public_checkout_order_contact(text,jsonb,text,boolean,text), hon.read_school_public_checkout_orders(text) TO hon_runtime;
  END IF;
END $$;

-- 0739 Google review requests: two private forced-RLS tables and private helpers; four runtime entry points, every helper
-- closed.
DO $$ DECLARE r text; f regprocedure; t text; BEGIN
  IF to_regclass('hon.school_review_requests') IS NULL THEN RAISE EXCEPTION 'Apply migration 0739 first'; END IF;
  FOREACH t IN ARRAY ARRAY['school_review_request_settings','school_review_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.review_request_text_ok(text,integer)','hon.review_request_link_ok(text)','hon.review_request_person_name(text,text)','hon.guard_school_review_requests()',
    'hon.school_review_request_settings_json(uuid,uuid)','hon.review_request_recipient(uuid,uuid,uuid)','hon.review_request_channel(uuid,text)',
    'hon.review_request_ready(uuid,uuid,boolean,integer)','hon.read_school_review_requests(text)',
    'hon.save_school_review_request_settings(text,jsonb,text,uuid,uuid)','hon.send_school_review_requests(text,jsonb,text,uuid,uuid)',
    'hon.skip_school_review_request(text,jsonb,text,uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_review_requests(text),hon.save_school_review_request_settings(text,jsonb,text,uuid,uuid),
      hon.send_school_review_requests(text,jsonb,text,uuid,uuid),hon.skip_school_review_request(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0742 Gemini Live calls: three private tables (calls, the paid add-on per school, its command log), private helpers, five
-- runtime call entry points and two HQ add-on entry points. The runtime gets no table privilege; the shared S4 functions
-- it re-creates keep the grants set in their own sections above.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_school_live_voice_addons_from_hq(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0742 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.agent_live_limits()','hon.agent_live_max_cost(integer)','hon.agent_live_actor(text,text)',
      'hon.agent_live_counted_seconds(text,integer,integer)','hon.agent_live_record(uuid,integer,text)','hon.agent_live_settle_expired(uuid)',
      'hon.read_agent_live_status(text,text,boolean)','hon.begin_agent_live_session(text,text,text,boolean)',
      'hon.fail_agent_live_session(text,uuid,text,text)','hon.end_agent_live_session(text,uuid,integer)',
      'hon.extend_agent_live_session(text,uuid)','hon.guard_live_voice_addon_commands()','hon.guard_live_voice_addons()','hon.agent_live_addon_seconds(uuid)',
      'hon.command_school_live_voice_addon(text,jsonb,uuid)','hon.read_school_live_voice_addons_from_hq(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.agent_live_sessions, hon.school_live_voice_addons, hon.school_live_voice_addon_commands FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.agent_live_sessions, hon.school_live_voice_addons, hon.school_live_voice_addon_commands FROM %I',r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_agent_live_status(text,text,boolean), hon.begin_agent_live_session(text,text,text,boolean),
      hon.fail_agent_live_session(text,uuid,text,text), hon.end_agent_live_session(text,uuid,integer), hon.extend_agent_live_session(text,uuid),
      hon.command_school_live_voice_addon(text,jsonb,uuid), hon.read_school_live_voice_addons_from_hq(text) TO hon_runtime;
  END IF;
END $$;
-- 0743 school number transfers ("bring my number"): seven runtime entry points (owner request/cancel/filed/read, HQ
-- decide/update/read), no table privilege; claim/record are worker-only (013); the guard, JSON and audit helpers are private.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regclass('hon.school_number_transfers') IS NULL THEN RAISE EXCEPTION 'Apply migration 0743 first'; END IF;
  REVOKE ALL ON TABLE hon.school_number_transfers FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_number_transfers FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_number_transfer()','hon.school_number_transfer_json(hon.school_number_transfers)',
    'hon.audit_school_number_transfer(hon.school_number_transfers,uuid,text,text,jsonb)','hon.request_school_number_transfer(text,jsonb,text)',
    'hon.cancel_school_number_transfer(text,uuid,integer)','hon.mark_school_number_transfer_filed(text,uuid,integer)','hon.read_school_number_transfers(text)',
    'hon.decide_school_number_transfer_from_hq(text,uuid,text,text,integer)','hon.update_school_number_transfer_from_hq(text,uuid,text,text,integer)',
    'hon.read_hq_school_number_transfers(text,text)','hon.claim_school_number_transfers(integer,integer)',
    'hon.record_school_number_transfer(uuid,uuid,text,text,text,text,text,integer)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.request_school_number_transfer(text,jsonb,text), hon.cancel_school_number_transfer(text,uuid,integer),
      hon.mark_school_number_transfer_filed(text,uuid,integer), hon.read_school_number_transfers(text),
      hon.decide_school_number_transfer_from_hq(text,uuid,text,text,integer), hon.update_school_number_transfer_from_hq(text,uuid,text,text,integer),
      hon.read_hq_school_number_transfers(text,text) TO hon_runtime;
  END IF;
END $$;
-- HQ trial emails 0744: no table privileges; the HQ read and the HQ-owner switch. Queuing due steps stays the worker's (013).
DO $$ DECLARE t text; r text; BEGIN
  IF to_regprocedure('hon.read_hq_trial_emails(text)') IS NOT NULL THEN
    FOREACH t IN ARRAY ARRAY['hq_trial_email_settings','hq_trial_email_requests','hq_trial_emails'] LOOP
      EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
      EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC', t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I', t, r); END LOOP;
    END LOOP;
    REVOKE ALL ON FUNCTION hon.queue_due_hq_trial_emails(integer), hon.hq_trial_email_facts(uuid,uuid,timestamptz,timestamptz),
      hon.hq_trial_email_render(text,text,text,jsonb,date), hon.hq_trial_email_locale(uuid,uuid),
      hon.hq_trial_email_settings_json(hon.hq_trial_email_settings) FROM PUBLIC, hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_hq_trial_emails(text), hon.set_hq_trial_emails(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0746 Organization CRM: four private forced-RLS tables with no grants; four runtime entry points (the Organization CRM read
-- and commands for a live group owner, the School CRM read of programs the organization sent, and taking a newer version).
DO $$ DECLARE t text; r text; f text; BEGIN
  IF to_regprocedure('hon.read_organization_crm(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0746 first'; END IF;
  FOREACH t IN ARRAY ARRAY['organization_crm_items','organization_crm_item_versions','organization_crm_deliveries','organization_crm_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON hon.%I FROM %I', t, r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_organization_crm_history()','hon.organization_crm_human(text)','hon.require_organization_crm_actor(text)',
    'hon.organization_crm_program_manager(text)','hon.organization_crm_program_content(jsonb)','hon.organization_crm_deliver_program(uuid,uuid,uuid,uuid,uuid,boolean)',
    'hon.organization_crm_item_json(uuid)','hon.guard_organization_crm_program()','hon.organization_crm_new_location()',
    'hon.read_organization_crm(text)','hon.manage_organization_crm_item(text,jsonb,uuid,uuid,uuid)','hon.read_school_organization_programs(text)',
    'hon.take_organization_program_update(text,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_organization_crm(text), hon.manage_organization_crm_item(text,jsonb,uuid,uuid,uuid),
      hon.read_school_organization_programs(text), hon.take_organization_program_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0747 Organization CRM membership plans: two more runtime entry points (the School CRM read of plans the organization sent and
-- taking a newer version); the plan helpers, the plan-version guard and the kind dispatcher stay private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_school_organization_membership_plans(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0747 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.organization_crm_plan_manager(text)','hon.organization_crm_plan_content(jsonb)',
    'hon.organization_crm_publish_plan_version(uuid,uuid,jsonb,uuid,uuid,integer,uuid,uuid)',
    'hon.organization_crm_deliver_membership_plan(uuid,uuid,uuid,uuid,uuid,boolean)','hon.organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean)',
    'hon.guard_organization_crm_membership_plan()','hon.read_school_organization_membership_plans(text)',
    'hon.take_organization_membership_plan_update(text,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_organization_membership_plans(text), hon.take_organization_membership_plan_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0748 Organization CRM membership agreement: two more runtime entry points (the School CRM read of the agreement the organization
-- sent and taking a newer version); the agreement helpers, the content dispatcher and the agreement-version guard stay private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_school_organization_agreement(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0748 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.organization_crm_kind_ok(text)','hon.organization_crm_agreement_manager(text)','hon.organization_crm_agreement_content(jsonb)',
    'hon.organization_crm_checked_content(text,jsonb,uuid,uuid,text)','hon.organization_crm_content_name(text,jsonb)',
    'hon.organization_crm_agreement_digests(uuid)','hon.organization_crm_content_digests(jsonb)',
    'hon.organization_crm_publish_agreement(uuid,jsonb,uuid,integer,uuid,uuid)',
    'hon.organization_crm_deliver_agreement(uuid,uuid,uuid,uuid,uuid,boolean)','hon.organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean)',
    'hon.guard_organization_crm_agreement()','hon.read_school_organization_agreement(text)',
    'hon.take_organization_agreement_update(text,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_organization_agreement(text), hon.take_organization_agreement_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0749 Organization CRM belt charts: two more runtime entry points (the School CRM read of belt charts the organization sent and
-- taking a newer version); the chart helpers, the sync and the curriculum guards stay private, and the rank link and sync mark
-- tables have no grants.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regprocedure('hon.read_school_organization_rank_charts(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0749 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.organization_crm_kind_ok(text)','hon.organization_crm_curriculum_manager(text)','hon.organization_crm_rank_chart_content(jsonb)',
    'hon.organization_crm_rank_rule(jsonb)','hon.organization_crm_curriculum_chart(uuid)','hon.organization_crm_chart_shape(jsonb)',
    'hon.organization_crm_sync_rank_chart(uuid,uuid,jsonb,boolean)','hon.organization_crm_deliver_rank_chart(uuid,uuid,uuid,uuid,uuid,boolean)',
    'hon.organization_crm_checked_content(text,jsonb,uuid,uuid,text)','hon.organization_crm_content_name(text,jsonb)',
    'hon.organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean)','hon.organization_crm_item_json(uuid)',
    'hon.guard_organization_crm_curriculum()','hon.guard_organization_crm_rank()','hon.read_school_organization_rank_charts(text)',
    'hon.take_organization_rank_chart_update(text,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hon.organization_crm_rank_links','hon.organization_crm_sync_marks'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I', t, r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_organization_rank_charts(text), hon.take_organization_rank_chart_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0750 Organization CRM staff and regions: five private forced-RLS tables with no grants; two runtime entry points (the group
-- staff read and the staff/region commands for a live group owner); the staff, region and REGIONAL_MANAGER helpers stay private.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regprocedure('hon.read_organization_crm_staff(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0750 first'; END IF;
  FOREACH t IN ARRAY ARRAY['organization_regions','organization_region_locations','organization_regional_managers',
      'organization_regional_manager_grants','organization_crm_staff_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON hon.%I FROM %I', t, r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.organization_staff_member(uuid,uuid)','hon.organization_regional_manager_role(uuid)',
    'hon.organization_regional_grant(uuid,uuid,uuid)','hon.organization_regional_end_grants(uuid,uuid,uuid)','hon.organization_crm_staff_json(uuid,uuid)',
    'hon.organization_crm_staff_uuid(jsonb,text)','hon.read_organization_crm_staff(text)','hon.manage_organization_crm_staff(text,jsonb,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_organization_crm_staff(text), hon.manage_organization_crm_staff(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0751 Organization CRM SOPs: four private forced-RLS tables with no grants; four runtime entry points (the location's SOPs read,
-- the School CRM SOP command, acknowledging a SOP, and the group's acknowledgement read); the SOP helpers stay private.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regprocedure('hon.read_school_sops(text,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0751 first'; END IF;
  FOREACH t IN ARRAY ARRAY['school_sops','school_sop_versions','school_sop_acknowledgements','school_sop_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON hon.%I FROM %I', t, r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_organization_crm_sop_mode()','hon.school_sop_content(jsonb,text)','hon.school_sop_write(uuid,uuid,uuid,jsonb,uuid,integer)',
    'hon.school_sop_current(uuid)','hon.school_sop_staff(uuid,uuid)','hon.school_sop_can_manage(uuid)','hon.school_sop_json(uuid,uuid,uuid[],boolean)',
    'hon.read_school_sops(text,uuid)','hon.manage_school_sop(text,jsonb,uuid,uuid,uuid)','hon.acknowledge_school_sop(text,uuid,integer,uuid,uuid)',
    'hon.organization_crm_deliver_sop(uuid,uuid,uuid,uuid,uuid,boolean)','hon.read_organization_crm_sops(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_sops(text,uuid), hon.manage_school_sop(text,jsonb,uuid,uuid,uuid),
      hon.acknowledge_school_sop(text,uuid,integer,uuid,uuid), hon.read_organization_crm_sops(text) TO hon_runtime;
  END IF;
END $$;
-- 0752 Organization CRM brand kit, message templates and announcements: no new tables; two runtime entry points (School CRM's
-- organization badges read and Take update for a template); the delivery helpers and the branding/template guards stay private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_school_organization_marketing(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0752 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.guard_organization_crm_marketing_mode()','hon.organization_crm_brand_content(jsonb)','hon.organization_crm_template_content(jsonb)',
    'hon.organization_crm_announcement_content(jsonb)','hon.organization_crm_deliver_brand_kit(uuid,uuid,uuid,uuid,uuid,boolean)',
    'hon.organization_crm_deliver_template(uuid,uuid,uuid,uuid,uuid,boolean)','hon.organization_crm_deliver_announcement(uuid,uuid,uuid,uuid,uuid,boolean)',
    'hon.guard_organization_crm_branding()','hon.guard_organization_crm_template()','hon.read_school_organization_marketing(text)',
    'hon.take_organization_template_update(text,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_organization_marketing(text), hon.take_organization_template_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0753 Organization CRM social posts, suggested boosts and designs: no new tables; one new runtime entry point (Take update for a
-- design); the delivery helpers and the design guard stay private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.take_organization_design_update(text,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0753 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.organization_crm_social_post_content(jsonb)','hon.organization_crm_design_content(jsonb,uuid)',
    'hon.organization_crm_design_remap(jsonb,jsonb)','hon.organization_crm_deliver_social_post(uuid,uuid,uuid,uuid,uuid,boolean)',
    'hon.organization_crm_deliver_design(uuid,uuid,uuid,uuid,uuid,boolean)','hon.guard_organization_crm_design()',
    'hon.take_organization_design_update(text,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.take_organization_design_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0754 Organization CRM AI team defaults and lead forms: no new tables; two new runtime entry points (School CRM read and Take
-- update for an AI card or the AI reply rules); the delivery helpers and the two guards stay private.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.take_organization_ai_update(text,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0754 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.organization_crm_ai_training_content(jsonb)','hon.organization_crm_ai_settings_content(jsonb)',
    'hon.organization_crm_lead_form_content(jsonb)','hon.organization_crm_deliver_ai_training(uuid,uuid,uuid,uuid,uuid,boolean)',
    'hon.organization_crm_deliver_ai_settings(uuid,uuid,uuid,uuid,uuid,boolean)','hon.organization_crm_deliver_lead_form(uuid,uuid,uuid,uuid,uuid,boolean)',
    'hon.guard_organization_crm_ai_training()','hon.guard_organization_crm_ai_settings()','hon.read_school_organization_ai(text)',
    'hon.take_organization_ai_update(text,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_organization_ai(text), hon.take_organization_ai_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0755 Organization CRM student transfers: two private forced-RLS tables with no grants; four runtime entry points (the group
-- owner's transfer command, student pick list and transfer list, and the School CRM transfers read); the helpers stay private.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regprocedure('hon.transfer_organization_student(text,jsonb,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0755 first'; END IF;
  FOREACH t IN ARRAY ARRAY['organization_student_transfers','organization_crm_transfer_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON hon.%I FROM %I', t, r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_organization_student_transfer()','hon.organization_crm_transfer_uuid(jsonb,text)',
    'hon.organization_crm_transfer_person(uuid,uuid,uuid)','hon.organization_crm_transfer_summary(uuid)',
    'hon.organization_crm_transfer_json(hon.organization_student_transfers)','hon.transfer_organization_student(text,jsonb,uuid,uuid,uuid)',
    'hon.read_organization_crm_students(text,jsonb)','hon.read_organization_crm_transfers(text)','hon.read_school_student_transfers(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.transfer_organization_student(text,jsonb,uuid,uuid,uuid), hon.read_organization_crm_students(text,jsonb),
      hon.read_organization_crm_transfers(text), hon.read_school_student_transfers(text) TO hon_runtime;
  END IF;
END $$;
-- 0756 weekly briefing sender: no table privilege; the runtime reads the card's four-week counts and sets its own daily email. Queue, claim and
-- record are the communication worker's (013); the guard and address helpers are private.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regclass('hon.school_briefing_issues') IS NULL THEN RAISE EXCEPTION 'Apply migration 0756 first'; END IF;
  ALTER TABLE hon.school_briefing_issues ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.school_briefing_issues FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.school_briefing_issues FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_briefing_issues FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_briefing_issue()','hon.school_briefing_address(uuid)','hon.school_briefing_queue_at(integer,timestamptz)',
    'hon.queue_due_school_briefings(integer)','hon.school_briefing_figures_ok(jsonb)','hon.school_briefing_money(jsonb)',
    'hon.school_briefing_daily_figures(uuid,uuid,timestamptz,timestamptz,date,jsonb)','hon.school_briefing_weekly_figures(jsonb)',
    'hon.school_briefing_daily_email(jsonb,text,date)','hon.set_my_daily_school_briefing(text,jsonb,text,uuid,uuid)',
    'hon.claim_school_briefing_issues(integer,integer)','hon.record_school_briefing_result(uuid,uuid,text,text)',
    'hon.read_school_briefing_history(text)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_briefing_history(text), hon.set_my_daily_school_briefing(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0757 Belt test page: four private forced-RLS tables with no grants; two runtime entry points (the belt test read and the belt
-- test command); the helpers stay private.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regprocedure('hon.read_belt_tests(text,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0757 first'; END IF;
  FOREACH t IN ARRAY ARRAY['belt_test_details','belt_test_dates','belt_test_entries','belt_test_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON hon.%I FROM %I', t, r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.belt_test_actor(text,text)','hon.belt_test_next_rank(uuid,uuid)','hon.belt_test_summary(uuid)','hon.belt_test_roster(uuid)',
    'hon.read_belt_tests(text,uuid)','hon.belt_test_fields(jsonb)','hon.manage_belt_test(text,jsonb,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_belt_tests(text,uuid), hon.manage_belt_test(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0764 Google Ads lead forms: two private tables; two runtime entry points (read and set the school's webhook); the intake
-- function is the communication worker's only (013); the guard and JSON helper stay private.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regprocedure('hon.record_google_lead(uuid,text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0764 first'; END IF;
  FOREACH t IN ARRAY ARRAY['google_lead_hooks','google_lead_receipts'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_google_leads()','hon.google_lead_hook_json(hon.google_lead_hooks)','hon.read_school_google_lead_hook(text)',
    'hon.set_school_google_lead_hook(text,jsonb,text,uuid,uuid)','hon.record_google_lead(uuid,text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    -- record_google_lead stays the communication worker's (013 grants it; 010 may run again after 013).
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker')
      AND NOT (f='hon.record_google_lead(uuid,text,jsonb)' AND rolname='hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_google_lead_hook(text), hon.set_school_google_lead_hook(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- CR1 0765 campaign-to-revenue report: one read-only runtime entry point (the 0331 actor check stays private).
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.read_school_campaign_revenue(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0765 first'; END IF;
  REVOKE ALL ON FUNCTION hon.read_school_campaign_revenue(text,jsonb) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.read_school_campaign_revenue(text,jsonb) FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_campaign_revenue(text,jsonb) TO hon_runtime;
  END IF;
END $$;
-- 0767 monthly goals on the school dashboard: two private forced-RLS tables (no runtime table privilege) and two runtime entry points
-- (read the month's goals, save one goal); the Organization CRM MONTHLY_GOALS delivery and every helper stay private.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regprocedure('hon.read_school_monthly_goals(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0767 first'; END IF;
  FOREACH t IN ARRAY ARRAY['school_monthly_goals','school_monthly_goal_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_monthly_goal_requests()','hon.school_goal_permission(uuid,uuid,uuid)','hon.school_goal_monthly_value(integer,text,integer)',
    'hon.school_goal_owner(uuid,uuid)','hon.organization_crm_monthly_goals_content(jsonb)','hon.organization_crm_deliver_monthly_goals(uuid,uuid,uuid,uuid,uuid,boolean)',
    'hon.read_school_monthly_goals(text,jsonb)','hon.save_school_monthly_goal(text,jsonb,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_monthly_goals(text,jsonb), hon.save_school_monthly_goal(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0768 connect your own AI assistant: nine private forced-RLS tables (no runtime table privilege) and ten runtime entry points (owner
-- page reads and commands, consent, OAuth register/exchange/refresh, the call session read and the tool call); every helper stays private.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regprocedure('hon.assistant_tool_call(text,text,text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0768 first'; END IF;
  FOREACH t IN ARRAY ARRAY['assistant_oauth_clients','assistant_connections','assistant_connection_schools','assistant_secret_links','assistant_oauth_codes',
    'assistant_oauth_tokens','assistant_call_windows','assistant_activity','assistant_connection_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_assistant_connection_requests()','hon.assistant_owner_at(uuid,uuid,uuid)','hon.assistant_owner_human(text)',
    'hon.assistant_owner_locations(uuid,uuid)','hon.assistant_checked_schools(uuid,uuid,jsonb)','hon.assistant_connection_json(uuid)',
    'hon.assistant_disconnect(uuid,text,uuid)','hon.read_assistant_connections(text)','hon.assistant_request_replay(uuid,uuid,uuid,uuid,text)',
    'hon.create_assistant_secret_link(text,jsonb,text,uuid,uuid,uuid)','hon.manage_assistant_connection(text,jsonb,uuid,uuid,uuid)',
    'hon.assistant_client_for(text,text)','hon.read_assistant_consent(text,jsonb)','hon.approve_assistant_consent(text,jsonb,text,uuid,uuid,uuid)',
    'hon.assistant_redirect_ok(text,text[])','hon.register_assistant_oauth_client(jsonb,text[])','hon.exchange_assistant_oauth_code(jsonb)',
    'hon.refresh_assistant_oauth_token(jsonb)','hon.assistant_connection_for(text,text)','hon.assistant_live_locations(uuid)',
    'hon.read_assistant_session(text,text)','hon.assistant_page(jsonb)','hon.assistant_date(jsonb,text,date)','hon.assistant_local(timestamptz,text)',
    'hon.assistant_tool_read(text,uuid,uuid,text,jsonb)','hon.assistant_not_seen(uuid,uuid,integer)','hon.assistant_log(uuid,uuid,uuid,text,text,text)',
    'hon.assistant_tool_call(text,text,text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_assistant_connections(text), hon.create_assistant_secret_link(text,jsonb,text,uuid,uuid,uuid),
      hon.manage_assistant_connection(text,jsonb,uuid,uuid,uuid), hon.read_assistant_consent(text,jsonb),
      hon.approve_assistant_consent(text,jsonb,text,uuid,uuid,uuid), hon.register_assistant_oauth_client(jsonb,text[]),
      hon.exchange_assistant_oauth_code(jsonb), hon.refresh_assistant_oauth_token(jsonb), hon.read_assistant_session(text,text),
      hon.assistant_tool_call(text,text,text,jsonb) TO hon_runtime;
  END IF;
END $$;
-- 0769 contact-task assignee, task email and assistant task tools: the task email queue is private (no runtime or worker table
-- privilege); the runtime runs only the staff assign command (plus the 0768 entry points above). Claim and record are the
-- communication worker's (013), so this block never revokes them from that worker.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.contact_task_emails') IS NULL THEN RAISE EXCEPTION 'Apply migration 0769 first'; END IF;
  ALTER TABLE hon.contact_task_emails ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.contact_task_emails FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.contact_task_emails FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.contact_task_emails FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.contact_task_assignee_ok(uuid,uuid,uuid)','hon.contact_task_assignees_json(uuid,uuid)','hon.guard_contact_task_email()',
    'hon.contact_task_email_queue(uuid,uuid,text)','hon.contact_task_set_assignee(uuid,uuid,uuid,uuid,integer,uuid,uuid,text)',
    'hon.assign_school_contact_task(text,jsonb,uuid)','hon.assistant_task_tool(text,uuid,uuid,uuid,text,uuid,text,jsonb)','hon.assistant_allowed_hosts()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.claim_contact_task_emails(integer,integer)','hon.record_contact_task_email_result(uuid,uuid,text,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.assign_school_contact_task(text,jsonb,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0772 Organization CRM people and leads across every location: one runtime entry point (the group owner's read-only search).
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.read_organization_crm_people(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0772 first'; END IF;
  REVOKE ALL ON FUNCTION hon.read_organization_crm_people(text,jsonb) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.read_organization_crm_people(text,jsonb) FROM %I', r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_organization_crm_people(text,jsonb) TO hon_runtime;
  END IF;
END $$;
-- 0773 Organization CRM calendar across every location: one runtime entry point (the group owner's read-only calendar).
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.read_organization_crm_calendar(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0773 first'; END IF;
  REVOKE ALL ON FUNCTION hon.read_organization_crm_calendar(text,jsonb) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.read_organization_crm_calendar(text,jsonb) FROM %I', r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_organization_crm_calendar(text,jsonb) TO hon_runtime;
  END IF;
END $$;
-- 0775 book-a-demo form: no table privilege; the runtime submits a demo request, reads the founder spots left and (HQ
-- marketing readers, checked inside) a prospect's demo requests. The text helper is private.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regclass('hon.hon_demo_requests') IS NULL THEN RAISE EXCEPTION 'Apply migration 0775 first'; END IF;
  ALTER TABLE hon.hon_demo_requests ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.hon_demo_requests FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.hon_demo_requests FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.hon_demo_requests FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.hon_demo_text(jsonb,integer)','hon.submit_hon_demo_request(jsonb,text,text,text)','hon.read_hon_founder_spots()',
    'hon.read_hq_prospect_demo_requests(text,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.submit_hon_demo_request(jsonb,text,text,text), hon.read_hon_founder_spots(),
      hon.read_hq_prospect_demo_requests(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0776 assistant activity purge: the communication worker's only (013 grants it), so this block never revokes it from that worker.
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.purge_assistant_activity(integer)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION hon.purge_assistant_activity(integer) FROM PUBLIC;
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION hon.purge_assistant_activity(integer) FROM %I',r); END LOOP;
  END IF;
END $$;
-- 0777 cancel or pause HON OS: no table privilege; the runtime reads the school's requests and (owner, checked inside) asks.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regclass('hon.school_hon_cancel_requests') IS NULL THEN RAISE EXCEPTION 'Apply migration 0777 first'; END IF;
  ALTER TABLE hon.school_hon_cancel_requests ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.school_hon_cancel_requests FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.school_hon_cancel_requests FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_hon_cancel_requests FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.school_hon_cancel_owner(uuid,uuid,uuid)','hon.school_hon_cancel_json(hon.school_hon_cancel_requests)',
    'hon.read_school_hon_cancel(text)','hon.request_school_hon_cancel(text,jsonb,text,uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_hon_cancel(text), hon.request_school_hon_cancel(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0779 lobby TV links: no table privilege; the runtime reads and sets a deck's link (creative design permissions checked inside)
-- and runs the two public TV reads; the guard, JSON helper and live-link lookup stay private.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regclass('hon.school_design_tv_links') IS NULL THEN RAISE EXCEPTION 'Apply migration 0779 first'; END IF;
  ALTER TABLE hon.school_design_tv_links ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.school_design_tv_links FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.school_design_tv_links FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_design_tv_links FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_design_tv_link()','hon.school_design_tv_link_json(hon.school_design_tv_links)',
    'hon.read_school_design_tv_link(text,uuid)','hon.set_school_design_tv_link(text,jsonb,text,uuid,uuid)','hon.design_tv_live_link(text)',
    'hon.resolve_design_tv(text)','hon.resolve_design_tv_photo(text,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_design_tv_link(text,uuid), hon.set_school_design_tv_link(text,jsonb,text,uuid,uuid),
      hon.resolve_design_tv(text), hon.resolve_design_tv_photo(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0780 staff alerts: both tables private (no runtime or worker table privilege); the runtime runs only its own switch read and
-- set. Claim and record are the communication worker's (013), so this block never revokes them from that worker.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regclass('hon.staff_alert_emails') IS NULL THEN RAISE EXCEPTION 'Apply migration 0780 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.staff_alert_preferences','hon.staff_alert_emails'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_staff_alert_preference()','hon.staff_alert_permission(text)','hon.staff_alert_wants(uuid,uuid,uuid,text)',
    'hon.require_staff_alert_actor(text)','hon.staff_alert_view(uuid)','hon.read_my_staff_alerts(text)','hon.set_my_staff_alerts(text,jsonb,text,uuid,uuid)',
    'hon.guard_staff_alert_email()','hon.staff_alert_queue(uuid,uuid,text,uuid,uuid,uuid,uuid)','hon.staff_alert_on_lead()','hon.staff_alert_on_message()',
    'hon.staff_alert_source_label(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.claim_staff_alert_emails(integer,integer)','hon.record_staff_alert_email_result(uuid,uuid,text,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_my_staff_alerts(text), hon.set_my_staff_alerts(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0781 chat bubble on a school's own website: one private table; the runtime gets exactly four public entry points (face,
-- start, send, read) and the two staff settings functions.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_chat_widget_face(text)','hon.start_chat_widget_chat(text,jsonb,bytea)','hon.send_chat_widget_chat(text,bytea,jsonb)',
    'hon.read_chat_widget_chat(text,bytea)','hon.read_school_chat_widget(text)','hon.set_school_chat_widget(text,jsonb,text,uuid,uuid)'];
BEGIN
  IF to_regclass('hon.school_chat_widgets') IS NULL THEN RETURN; END IF;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_chat_widget()','hon.school_chat_widget_live(uuid)','hon.school_chat_session_live(hon.school_web_chat_sessions)',
    'hon.school_chat_widget_session_for(uuid,bytea)','hon.school_chat_widget_key_ok(text)','hon.school_chat_widget_settings_view(uuid)']||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  ALTER TABLE hon.school_chat_widgets ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.school_chat_widgets FORCE ROW LEVEL SECURITY;
  EXECUTE 'REVOKE ALL ON TABLE hon.school_chat_widgets FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON TABLE hon.school_chat_widgets FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0783 live payment program for HON OS plans (starts OFF): no table privilege; the runtime may only run the HQ-owner switch,
-- the HQ read and the school checkout-mode read; the mode/identity helpers and the guard stay private.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regclass('hon.saas_live_payment_program') IS NULL THEN RAISE EXCEPTION 'Apply migration 0783 first'; END IF;
  ALTER TABLE hon.saas_live_payment_program ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.saas_live_payment_program FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.saas_live_payment_program FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.saas_live_payment_program FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_saas_live_payment_program()','hon.saas_live_program_on()','hon.saas_schedule_program_mode()',
    'hon.saas_schedule_provider_identity(text,text)','hon.saas_schedule_binding_program(text)','hon.saas_live_payment_program_json()','hon.set_saas_live_payment_program(text,jsonb,uuid,uuid,uuid)',
    'hon.read_saas_live_payment_program(text)','hon.read_saas_school_checkout_mode(text,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.set_saas_live_payment_program(text,jsonb,uuid,uuid,uuid), hon.read_saas_live_payment_program(text),
      hon.read_saas_school_checkout_mode(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0809 paid access: the two helpers that decide whether a payment may turn access on stay private (no runtime or worker EXECUTE).
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regprocedure('hon.saas_paid_access_mode_allowed(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0809 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.saas_legacy_access_program_active()','hon.saas_paid_access_mode_allowed(text)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
END $$;
-- 0784 live tuition mode: the tuition-mode helper stays private; the functions 0784 replaced keep their grants.
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.school_pay_program_mode()') IS NULL THEN RAISE EXCEPTION 'Apply migration 0784 first'; END IF;
  REVOKE ALL ON FUNCTION hon.school_pay_program_mode() FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.school_pay_program_mode() FROM %I',r); END LOOP;
END $$;
-- 0785 Organization CRM as its own layer: the group owner's organization scope and "my organizations", both run before any
-- tenant context like hon.resolve_authorized_scope; the runtime runs both and nothing else is granted.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.resolve_organization_crm_scope(text,uuid,text)') IS NULL OR to_regprocedure('hon.read_my_organizations(text)') IS NULL
    THEN RAISE EXCEPTION 'Apply migration 0785 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.resolve_organization_crm_scope(text,uuid,text)','hon.read_my_organizations(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime', f); END IF;
  END LOOP;
END $$;
-- 0787 Family edits on the contact card: one private forced-RLS request table with no grants; one runtime entry point
-- (the family member change command), plus the walk-in class predicate the trial reschedule uses. The runtime role keeps only
-- SELECT/INSERT on the family tables and no access to walk-in visits.
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.change_school_family_member(text,jsonb,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0787 first'; END IF;
  ALTER TABLE hon.school_family_change_requests ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.school_family_change_requests FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.school_family_change_requests FROM PUBLIC;
  REVOKE ALL ON FUNCTION hon.change_school_family_member(text,jsonb,uuid,uuid,uuid) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_family_change_requests FROM %I', r);
    EXECUTE format('REVOKE ALL ON FUNCTION hon.change_school_family_member(text,jsonb,uuid,uuid,uuid) FROM %I', r);
    EXECUTE format('REVOKE ALL ON FUNCTION hon.crm_trial_booked_in_class(uuid) FROM %I', r);
  END LOOP;
  REVOKE ALL ON FUNCTION hon.crm_trial_booked_in_class(uuid) FROM PUBLIC;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.change_school_family_member(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.crm_trial_booked_in_class(uuid) TO hon_runtime;
  END IF;
END $$;

-- 0788 family card-update link: one private table and private helpers, reached only through seven runtime entry points
-- (staff read and send; public link read, processor target, setup start, setup read and finish).
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_school_pay_card_links(text,uuid)','hon.send_school_pay_card_link(text,uuid,jsonb,text,text,uuid,uuid)',
    'hon.read_school_pay_card_link(text)','hon.read_school_pay_card_link_target(text)','hon.start_school_pay_card_link_setup(text,jsonb,uuid)',
    'hon.read_school_pay_card_link_setup(text,uuid)','hon.finish_school_pay_card_link_setup(text,uuid,jsonb,uuid)'];
  fns text[]:=ARRAY['hon.guard_school_pay_card_link()','hon.school_pay_card_link_json(hon.school_pay_card_links)','hon.school_pay_card_link_connection(uuid,uuid)',
    'hon.school_pay_card_link_open(text,boolean)',
    'hon.school_pay_card_link_record(hon.school_pay_card_links,text,uuid,integer,text,text,jsonb,jsonb,uuid)'];
BEGIN
  IF to_regclass('hon.school_pay_card_links') IS NULL THEN RAISE EXCEPTION 'Apply migration 0788 first'; END IF;
  REVOKE ALL ON TABLE hon.school_pay_card_links FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_pay_card_links FROM %I',r); END LOOP;
  FOREACH f IN ARRAY fns||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

-- 0789 invoice tax and delivery history: two private tables and private helpers, reached only through two new runtime entry
-- points (delivery record, delivery read); the 0558 create and detail read keep their grants.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.record_invoice_delivery(text,jsonb,uuid,uuid)','hon.read_school_invoice_deliveries(text,uuid)'];
  fns text[]:=ARRAY['hon.guard_invoice_delivery()','hon.invoice_delivery_json(hon.invoice_deliveries)'];
BEGIN
  IF to_regclass('hon.invoice_deliveries') IS NULL THEN RAISE EXCEPTION 'Apply migration 0789 first'; END IF;
  REVOKE ALL ON TABLE hon.invoice_taxes, hon.invoice_deliveries FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.invoice_taxes, hon.invoice_deliveries FROM %I',r); END LOOP;
  FOREACH f IN ARRAY fns||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0792 school email opens: the runtime reads its own school's opens (tenant policy, SELECT only) and runs the blast opens
-- read; the record function is the communication worker's (013 grants it, so it is not revoked from the worker here).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.communication_email_opens') IS NULL THEN RAISE EXCEPTION 'Apply migration 0792 first'; END IF;
  ALTER TABLE hon.communication_email_opens ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.communication_email_opens FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.communication_email_opens FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.communication_email_opens FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_communication_email_open()','hon.read_school_blast_opens(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON FUNCTION hon.record_school_email_open(text,text,text,uuid,timestamptz) FROM PUBLIC, hon_runtime;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT SELECT ON TABLE hon.communication_email_opens TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_school_blast_opens(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0793 contact custom fields: both tables private; the runtime runs the four entry points only.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regclass('hon.school_contact_fields') IS NULL OR to_regclass('hon.school_contact_field_values') IS NULL THEN RAISE EXCEPTION 'Apply migration 0793 first'; END IF;
  FOREACH t IN ARRAY ARRAY['school_contact_fields','school_contact_field_values'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.school_contact_field_line_ok(jsonb,integer)','hon.school_contact_field_value_ok(hon.school_contact_fields,text)',
    'hon.require_school_contact_fields_writer(text)','hon.school_contact_field_json(hon.school_contact_fields)','hon.school_contact_fields_can_write(text)',
    'hon.read_school_contact_fields(text)','hon.read_school_contact_field_values(text,jsonb)',
    'hon.save_school_contact_field(text,jsonb,text,uuid,uuid)','hon.set_school_contact_field_values(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_contact_fields(text), hon.read_school_contact_field_values(text,jsonb),
      hon.save_school_contact_field(text,jsonb,text,uuid,uuid), hon.set_school_contact_field_values(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0794 contact duplicates: the dismissal table stays private; the runtime runs the finder and the dismissal only.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.school_contact_duplicate_dismissals') IS NULL THEN RAISE EXCEPTION 'Apply migration 0794 first'; END IF;
  ALTER TABLE hon.school_contact_duplicate_dismissals ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.school_contact_duplicate_dismissals FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.school_contact_duplicate_dismissals FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_contact_duplicate_dismissals FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_contact_duplicate_dismissal()','hon.school_contact_duplicate_person(uuid,uuid,uuid)',
    'hon.read_school_contact_duplicates(text,jsonb)','hon.dismiss_school_contact_duplicate(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_contact_duplicates(text,jsonb), hon.dismiss_school_contact_duplicate(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0795 staff alert events: the sweep table is private (no runtime or worker table privilege); the new queue, trigger, sweep and
-- label helpers are internal (definer, called by triggers and by the worker's claim). Runtime and worker entry points are
-- unchanged from 0780.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.staff_alert_sweeps') IS NULL THEN RAISE EXCEPTION 'Apply migration 0795 first'; END IF;
  ALTER TABLE hon.staff_alert_sweeps ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.staff_alert_sweeps FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.staff_alert_sweeps FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.staff_alert_sweeps FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.staff_alert_queue_record(uuid,uuid,text,text,uuid,date,uuid)','hon.staff_alert_on_booking()','hon.staff_alert_on_charge()',
    'hon.staff_alert_on_promotion()','hon.staff_alert_membership_due(uuid)','hon.staff_alert_sweep_expiring()','hon.staff_alert_failure_label(text)',
    'hon.staff_alert_money(bigint,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
END $$;

-- 0796 calendar roster split and closures: the adoption and closure-cancellation tables are private (no runtime or worker
-- table privilege), the block-out closure column has no column grant, the helpers are internal, and the runtime gains EXECUTE
-- on hon.move_calendar_roster_from only.
DO $$ DECLARE r text; t text; f text; BEGIN
  IF to_regprocedure('hon.move_calendar_roster_from(text,uuid,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0796 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.class_series_adoptions','hon.calendar_closure_cancellations'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  REVOKE ALL (cancels_classes) ON hon.calendar_block_outs FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL (cancels_classes) ON hon.calendar_block_outs FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.class_session_current_roster(uuid)','hon.class_series_current_sessions(uuid)','hon.calendar_closure_on(uuid,uuid,date)',
    'hon.calendar_closure_cancel_session(hon.calendar_block_outs,uuid)','hon.calendar_closure_apply(hon.calendar_block_outs)',
    'hon.class_series_occurrence_closure()','hon.calendar_closure_kept_reason(uuid,uuid,uuid)','hon.calendar_closure_recheck(uuid,text)',
    'hon.move_calendar_roster_from(text,uuid,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.move_calendar_roster_from(text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- End 0796 calendar roster split and closures grants.

-- 0797 booking page self-service: the new page and reschedule columns have no column grant, the helpers are internal, and the
-- runtime gains EXECUTE on the two public family functions only.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.reschedule_public_school_booking_type_booking(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0797 first'; END IF;
  REVOKE ALL (what_to_bring,faq,map_address) ON hon.school_booking_types FROM PUBLIC;
  REVOKE ALL (reschedule_count,rescheduled_at) ON hon.school_booking_type_bookings FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL (what_to_bring,faq,map_address) ON hon.school_booking_types FROM %I',r);
    EXECUTE format('REVOKE ALL (reschedule_count,rescheduled_at) ON hon.school_booking_type_bookings FROM %I',r);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.school_booking_type_page_input(jsonb)','hon.school_booking_type_page_json(hon.school_booking_types)',
    'hon.public_school_booking_type_code_booking(hon.school_booking_types,jsonb,text[])','hon.read_public_school_booking_type_booking(text,jsonb)',
    'hon.reschedule_public_school_booking_type_booking(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_public_school_booking_type_booking(text,jsonb),hon.reschedule_public_school_booking_type_booking(text,jsonb) TO hon_runtime;
  END IF;
END $$;
-- End 0797 booking page self-service grants.
-- 0798 family referral progress: the step helper stays private; the runtime may run the staff and family progress reads only.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regprocedure('hon.read_parent_referral_progress(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0798 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.family_referral_step(uuid,uuid,uuid)','hon.read_school_referral_progress(text)','hon.read_parent_referral_progress(text)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_referral_progress(text), hon.read_parent_referral_progress(text) TO hon_runtime;
  END IF;
END $$;
-- 0799 school announcements v2: the audience, picture and schedule helpers stay private; the runtime may run the two v2 reads and
-- the pin command only. Functions 0799 replaced keep their grants.
DO $$ DECLARE r text; f regprocedure; BEGIN
  IF to_regprocedure('hon.pin_school_announcement(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0799 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.school_announcement_visible_at(hon.school_announcements)','hon.school_announcement_family_reached(uuid,uuid,uuid,jsonb)',
    'hon.school_announcement_principal_reached(uuid,uuid,uuid,jsonb)','hon.school_announcement_pictures_json(hon.school_announcements,boolean)',
    'hon.school_announcements_for_family(uuid,uuid,uuid)','hon.school_announcement_staff_v2_json(hon.school_announcements)',
    'hon.school_announcement_audience(uuid,uuid,jsonb)','hon.read_parent_school_announcements_v2(text)','hon.read_school_announcements_v2(text)',
    'hon.pin_school_announcement(text,jsonb,text,uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_parent_school_announcements_v2(text), hon.read_school_announcements_v2(text),
      hon.pin_school_announcement(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0800 automatic parent app alerts: the three tables, the discovery and skip helpers stay private; the runtime may run the switch
-- read and the switch command only; the communication worker keeps its 0601 claim (re-created by 0800, so granted again).
DO $$ DECLARE r text; f regprocedure; t text; BEGIN
  IF to_regprocedure('hon.set_parent_auto_alert_settings(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0800 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.guard_parent_auto_alert_settings()','hon.guard_parent_auto_alert()','hon.parent_auto_alert_text(text)',
    'hon.parent_auto_alert_screen(text)','hon.parent_auto_alert_membership_families(uuid,uuid,uuid)','hon.parent_auto_alert_student_families(uuid,uuid,uuid)',
    'hon.parent_auto_alert_discover(timestamp with time zone)','hon.parent_auto_alert_skip(hon.parent_auto_alerts,timestamp with time zone)',
    'hon.require_parent_auto_alerts_actor(text)','hon.parent_auto_alert_settings_json(uuid,uuid)','hon.read_parent_auto_alert_settings(text)',
    'hon.set_parent_auto_alert_settings(text,jsonb,text,uuid,uuid)','hon.parent_auto_alert_record_belt_result()','hon.claim_parent_push_deliveries(integer,integer)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hon.parent_auto_alert_settings','hon.parent_auto_alerts','hon.parent_auto_alert_belt_results'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.claim_parent_push_deliveries(integer,integer) TO hon_communication_worker;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_parent_auto_alert_settings(text), hon.set_parent_auto_alert_settings(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0801 Meta conversions: the tables and helpers stay private; the runtime may run the staff read and the settings command
-- only; the communication worker may claim and record events.
DO $$ DECLARE r text; f regprocedure; t text; BEGIN
  IF to_regprocedure('hon.set_school_meta_capi(text,jsonb,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0801 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_meta_capi_settings()','hon.guard_school_meta_capi_event()','hon.school_meta_capi_discover(timestamp with time zone)',
    'hon.school_meta_capi_skip(hon.school_meta_capi_events,timestamp with time zone)','hon.require_school_meta_capi_actor(text)','hon.school_meta_capi_json(uuid,uuid)',
    'hon.claim_school_meta_capi_events(integer,integer)','hon.record_school_meta_capi_send(uuid,uuid,jsonb)','hon.read_school_meta_capi(text)',
    'hon.set_school_meta_capi(text,jsonb,text,uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hon.school_meta_capi_settings','hon.school_meta_capi_events'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.claim_school_meta_capi_events(integer,integer), hon.record_school_meta_capi_send(uuid,uuid,jsonb) TO hon_communication_worker;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_meta_capi(text), hon.set_school_meta_capi(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0803 POS tuition and receipt assign: one private table (tuition receipts) and private helpers (pos_tuition_*, also closed
-- by the 0612 block above), reached only through four new runtime entry points.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_pos_tuition(text,uuid,uuid)','hon.read_pos_tuition_payments(text,uuid,date,date)',
    'hon.record_pos_tuition_payment(text,jsonb,uuid)','hon.assign_pos_sale_person(text,jsonb,uuid)'];
  fns text[]:=ARRAY['hon.guard_pos_tuition_payment()','hon.pos_tuition_bill_of(hon.invoices,uuid)','hon.pos_tuition_person_name(uuid)',
    'hon.pos_tuition_bill_json(hon.invoices)','hon.pos_tuition_json(hon.pos_tuition_payments)','hon.pos_tuition_actor(text,uuid)'];
BEGIN
  IF to_regclass('hon.pos_tuition_payments') IS NULL THEN RAISE EXCEPTION 'Apply migration 0803 first'; END IF;
  REVOKE ALL ON TABLE hon.pos_tuition_payments FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.pos_tuition_payments FROM %I',r); END LOOP;
  FOREACH f IN ARRAY fns||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;
-- 0805 student merge: the merge record table stays private; the check inside the patched append-only guards is runnable by
-- the roles that can fire those guards (the merge itself is the 0523 runtime entry point, already granted).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.school_student_merges') IS NULL THEN RAISE EXCEPTION 'Apply migration 0805 first'; END IF;
  ALTER TABLE hon.school_student_merges ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.school_student_merges FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.school_student_merges FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_student_merges FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_student_merge()','hon.school_student_merge_rows(uuid,uuid,uuid,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON FUNCTION hon.student_merge_allows(text,jsonb,jsonb) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.student_merge_allows(text,jsonb,jsonb) FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN GRANT EXECUTE ON FUNCTION hon.student_merge_allows(text,jsonb,jsonb) TO hon_runtime; END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION hon.student_merge_allows(text,jsonb,jsonb) TO %I',r); END LOOP;
END $$;
-- 0810 Find money and Power hour: private helpers (find_money_*), one runtime read; the 0756 daily figures stay private.
DO $$ DECLARE r text; f text;
  fns text[]:=ARRAY['hon.find_money_staff(text,text)','hon.find_money_person_name(uuid)','hon.find_money_sees_risk(text)',
    'hon.find_money_sections(uuid,uuid,timestamptz,boolean,boolean,boolean)','hon.find_money_people_count(uuid,uuid,timestamptz)',
    'hon.read_school_find_money(text,jsonb)'];
BEGIN
  IF to_regprocedure('hon.read_school_find_money(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0810 first'; END IF;
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_find_money(text,jsonb) TO hon_runtime;
  END IF;
END $$;
-- 0811 extra-location billing: the price table and the location helpers stay private; the runtime may only run the school
-- purchaser's location-pricing read (the replaced schedule functions keep their 0230/0783 posture).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.saas_extra_location_prices') IS NULL THEN RAISE EXCEPTION 'Apply migration 0811 first'; END IF;
  ALTER TABLE hon.saas_extra_location_prices ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.saas_extra_location_prices FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.saas_extra_location_prices FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.saas_extra_location_prices FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.saas_extra_location_price(text,timestamptz)','hon.saas_location_count(uuid)','hon.read_saas_school_location_pricing(text,uuid)',
    'hon.saas_creative_schedule_window(uuid,timestamptz)','hon.saas_creative_window_unopened(uuid,jsonb,timestamptz)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_school_location_pricing(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0812 location changes after subscribing: the change table and helpers stay private; the runtime may only run the request,
-- completion, "Check again" and read (group owner or purchaser at every location), and the webhook's proration-invoice check.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.saas_schedule_location_changes') IS NULL THEN RAISE EXCEPTION 'Apply migration 0812 first'; END IF;
  ALTER TABLE hon.saas_schedule_location_changes ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.saas_schedule_location_changes FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.saas_schedule_location_changes FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.saas_schedule_location_changes FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_saas_location_change()','hon.saas_schedule_effective_locked_price(uuid,timestamptz)',
    'hon.saas_binding_extra_location_price(uuid,timestamptz)','hon.saas_location_create_school(uuid,text,text,text,uuid,timestamptz)',
    'hon.saas_location_change_json(hon.saas_schedule_location_changes)','hon.saas_location_change_provider(hon.saas_schedule_location_changes)',
    'hon.saas_binding_billed_location_count(uuid)','hon.saas_require_location_changer(text,uuid)',
    'hon.request_saas_location_change(text,uuid,jsonb,uuid,uuid,uuid)','hon.saas_apply_location_change(uuid,uuid,text,integer,timestamptz,uuid,uuid,timestamptz)',
    'hon.complete_saas_location_change(text,uuid,uuid,jsonb,uuid,uuid)','hon.resume_saas_location_change(text,uuid,uuid)',
    'hon.saas_location_change_invoice_known(uuid,text)','hon.read_saas_location_changes(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.request_saas_location_change(text,uuid,jsonb,uuid,uuid,uuid), hon.complete_saas_location_change(text,uuid,uuid,jsonb,uuid,uuid),
      hon.resume_saas_location_change(text,uuid,uuid), hon.saas_location_change_invoice_known(uuid,text), hon.read_saas_location_changes(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0813 automatic AI sending: the switch, its history and the auto-send requests stay private; the runtime may only read and set
-- the switch (owner), choose "send automatically" when asking Chad or Maya, and queue the recorded draft through the two auto-send calls.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regclass('hon.school_ai_auto_send') IS NULL THEN RAISE EXCEPTION 'Apply migration 0813 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.school_ai_auto_send','hon.school_ai_auto_send_changes','hon.ai_auto_send_requests'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_ai_auto_send_rows()','hon.ai_auto_send_on()','hon.ai_auto_send_actor(text,text[])','hon.ai_auto_send_view(uuid)',
    'hon.ai_auto_send_time(jsonb)','hon.ai_auto_send_skipped(uuid,text,uuid,text)','hon.read_ai_auto_send_switch(text)','hon.set_ai_auto_send_switch(text,jsonb,text)',
    'hon.request_chad_auto_send(text,uuid,jsonb)','hon.auto_send_chad_follow_up(text,uuid)','hon.request_maya_auto_send(text,uuid,jsonb)','hon.auto_send_maya_draft(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_ai_auto_send_switch(text), hon.set_ai_auto_send_switch(text,jsonb,text), hon.request_chad_auto_send(text,uuid,jsonb),
      hon.auto_send_chad_follow_up(text,uuid), hon.request_maya_auto_send(text,uuid,jsonb), hon.auto_send_maya_draft(text,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0814 Chad answers incoming texts and website chat: both tables stay private; the runtime may only read what Chad did on a
-- conversation and take over, hand back or dismiss a suggested reply. The three worker functions are granted to
-- hon_communication_worker by 013 only, so this block never revokes them from that role.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regclass('hon.chad_reply_turns') IS NULL THEN RAISE EXCEPTION 'Apply migration 0814 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.chad_reply_state','hon.chad_reply_turns'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_chad_reply_rows()','hon.chad_reply_actor()','hon.chad_reply_scope(uuid,uuid)','hon.chad_reply_mode(uuid,uuid,text)',
    'hon.chad_reply_staff_active(uuid)','hon.chad_reply_mark_staff(uuid)','hon.chad_reply_words(text)','hon.chad_reply_keyword(text)',
    'hon.chad_reply_guard(text,text)','hon.chad_reply_audit(hon.chad_reply_turns,text,text)','hon.chad_reply_plan(uuid)',
    'hon.chad_reply_skip(uuid,uuid,uuid,uuid,text,text,text)','hon.chad_reply_view(uuid)','hon.read_chad_replies(text,uuid)',
    'hon.set_chad_reply_state(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.claim_chad_replies(integer)','hon.fail_chad_reply(uuid,text,text)','hon.record_chad_reply(uuid,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_chad_replies(text,uuid), hon.set_chad_reply_state(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0816 Square credential use (SQ-2): the sealed-credential helpers stay private; the runtime may read (and staff or the runner
-- rotate) a connected Square connection's sealed token for saving and charging cards, and read it on an open card link.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.school_pay_use_credential(uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0816 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.school_pay_use_credential(uuid,uuid,uuid)','hon.school_pay_use_credential_rotate(uuid,uuid,uuid,uuid,text,jsonb,uuid,uuid)',
    'hon.school_pay_use_connection(uuid,uuid,text,text)',
    'hon.require_school_pay_use_actor(text,text)','hon.read_school_pay_use_credential(text,text,text,text)',
    'hon.rotate_school_pay_use_credential(text,text,text,text,jsonb,uuid,uuid)','hon.read_school_pay_runner_credential(text,text)',
    'hon.rotate_school_pay_runner_credential(text,text,jsonb,uuid)','hon.read_school_pay_card_link_credential(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_pay_use_credential(text,text,text,text),hon.rotate_school_pay_use_credential(text,text,text,text,jsonb,uuid,uuid),
      hon.read_school_pay_runner_credential(text,text),hon.rotate_school_pay_runner_credential(text,text,jsonb,uuid),
      hon.read_school_pay_card_link_credential(text) TO hon_runtime;
  END IF;
END $$;

-- 0817 Square one-time credential use (SQ-3): the payment check stays private; the runtime may read and renew the sealed
-- token of an open one-time payment's connection, and renew it on an open card link.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regprocedure('hon.read_school_pay_once_credential(uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0817 first'; END IF;
  FOREACH f IN ARRAY ARRAY['hon.school_pay_once_credential_payment(uuid,boolean)','hon.read_school_pay_once_credential(uuid)',
    'hon.rotate_school_pay_once_credential(uuid,jsonb)','hon.rotate_school_pay_card_link_credential(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_pay_once_credential(uuid),hon.rotate_school_pay_once_credential(uuid,jsonb),
      hon.rotate_school_pay_card_link_credential(text,jsonb) TO hon_runtime;
  END IF;
END $$;

-- 0818 Square disconnect guard: the trigger function stays private (no role but its owner may execute it).
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.guard_school_pay_disconnect_open_once()') IS NULL THEN RAISE EXCEPTION 'Apply migration 0818 first'; END IF;
  REVOKE ALL ON FUNCTION hon.guard_school_pay_disconnect_open_once() FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.guard_school_pay_disconnect_open_once() FROM %I',r); END LOOP;
END $$;

-- 0819 Chad tells new leads from members: the settings table stays private; the runtime may only read and change the two
-- groups' settings. The replaced worker functions keep the 0814 grants (013), so nothing here touches the worker role's grants.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.chad_reply_audiences') IS NULL THEN RAISE EXCEPTION 'Apply migration 0819 first'; END IF;
  ALTER TABLE hon.chad_reply_audiences ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.chad_reply_audiences FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.chad_reply_audiences FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.chad_reply_audiences FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_chad_reply_audiences()','hon.chad_reply_audience(uuid)','hon.chad_reply_audience_mode(uuid,uuid,text)',
    'hon.chad_reply_request(uuid,uuid,uuid,uuid,text,text)','hon.chad_reply_audiences_json(hon.chad_reply_audiences)',
    'hon.read_chad_reply_audiences(text)','hon.set_chad_reply_audiences(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_chad_reply_audiences(text), hon.set_chad_reply_audiences(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- 0820 staff alert texts: the number, queue and lead-check tables are private (no runtime or worker table privilege); the
-- runtime runs only its own number read / set / verify. Claim and record are the communication worker's (013), so this block
-- never revokes them from that worker.
DO $$ DECLARE r text; f text; t text; BEGIN
  IF to_regclass('hon.staff_alert_texts') IS NULL THEN RAISE EXCEPTION 'Apply migration 0820 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.staff_alert_phones','hon.staff_alert_texts','hon.staff_alert_lead_checks'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_staff_alert_phone()','hon.staff_alert_phone_view(uuid)','hon.read_my_staff_alert_phone(text)',
    'hon.staff_alert_phone_command(text,text,jsonb,text,uuid,uuid)','hon.set_my_staff_alert_phone(text,jsonb,text,uuid,uuid)',
    'hon.verify_my_staff_alert_phone(text,jsonb,text,uuid,uuid)','hon.guard_staff_alert_text()','hon.guard_staff_alert_lead_check()',
    'hon.staff_alert_on_shift(uuid,uuid,uuid)','hon.staff_alert_is_owner(uuid,uuid,uuid)','hon.staff_alert_text_ready(uuid,uuid,uuid)',
    'hon.staff_alert_lead_answered(uuid)','hon.staff_alert_text_queue(uuid,uuid,text,uuid)','hon.staff_alert_text_on_lead()',
    'hon.staff_alert_text_sweep()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.claim_staff_alert_texts(integer,integer)','hon.record_staff_alert_text_result(uuid,uuid,text,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_my_staff_alert_phone(text), hon.set_my_staff_alert_phone(text,jsonb,text,uuid,uuid),
      hon.verify_my_staff_alert_phone(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0822 lead funnel report: one read-only runtime entry point (the 0331 actor check stays private).
DO $$ DECLARE r text; BEGIN
  IF to_regprocedure('hon.read_lead_funnel_report(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0822 first'; END IF;
  REVOKE ALL ON FUNCTION hon.read_lead_funnel_report(text,jsonb) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.read_lead_funnel_report(text,jsonb) FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_lead_funnel_report(text,jsonb) TO hon_runtime;
  END IF;
END $$;
-- 0823 starter automations on by default: the queue table is private; the start function is the automation worker's (014),
-- so this block never revokes it from that worker. Nothing here is runtime-callable.
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.automation_starter_schools') IS NULL THEN RAISE EXCEPTION 'Apply migration 0823 first'; END IF;
  ALTER TABLE hon.automation_starter_schools ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.automation_starter_schools FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.automation_starter_schools FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.automation_starter_schools FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_automation_starter_school()','hon.queue_school_starter_automations()','hon.starter_automation(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON FUNCTION hon.start_school_starter_automations(integer) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.start_school_starter_automations(integer) FROM %I',r); END LOOP;
END $$;

-- 0828 plan change (Done With You back to HON OS at the next bill, or up to it now): the change table and helpers stay private; the runtime may
-- only run the request, completion, "Check again" and read (the same people who may change locations).
DO $$ DECLARE r text; f text; BEGIN
  IF to_regclass('hon.saas_schedule_plan_changes') IS NULL THEN RAISE EXCEPTION 'Apply migration 0828 first'; END IF;
  ALTER TABLE hon.saas_schedule_plan_changes ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.saas_schedule_plan_changes FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE hon.saas_schedule_plan_changes FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.saas_schedule_plan_changes FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_saas_plan_change()','hon.guard_saas_location_change_plan_pending()',
    'hon.saas_binding_base_price(uuid)','hon.saas_binding_billed_offer(uuid)','hon.saas_binding_offer_at(uuid,timestamptz)',
    'hon.saas_plan_change_json(hon.saas_schedule_plan_changes)','hon.saas_plan_change_provider(hon.saas_schedule_plan_changes)',
    'hon.saas_plan_change_targets(uuid)','hon.saas_plan_upgrade_credits(hon.saas_schedule_plan_changes,uuid,timestamptz)',
    'hon.request_saas_plan_change(text,uuid,jsonb,uuid,uuid,uuid)',
    'hon.complete_saas_plan_change(text,uuid,uuid,jsonb,uuid,uuid)','hon.resume_saas_plan_change(text,uuid,uuid)',
    'hon.read_saas_plan_changes(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.request_saas_plan_change(text,uuid,jsonb,uuid,uuid,uuid), hon.complete_saas_plan_change(text,uuid,uuid,jsonb,uuid,uuid),
      hon.resume_saas_plan_change(text,uuid,uuid), hon.read_saas_plan_changes(text,uuid) TO hon_runtime;
  END IF;
END $$;
-- 0829 Marcus runs ads within the owner's cap: the switch, its history and the launches stay private; eleven runtime entry
-- points (switch read/set, the ad plan begin/plan/prepare/fail/record/read/dismiss, launch and the AI activation start).
DO $$ DECLARE r text; t text; f regprocedure; BEGIN
  IF to_regclass('hon.school_ai_ads') IS NULL THEN RAISE EXCEPTION 'Apply migration 0829 first'; END IF;
  FOREACH t IN ARRAY ARRAY['hon.school_ai_ads','hon.school_ai_ads_changes','hon.school_ai_ad_launches'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t); EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I', t, r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_ai_ad_rows()','hon.ai_ad_committed(uuid,uuid,date)','hon.ai_ad_fits(hon.school_social_ads,integer,boolean)',
    'hon.ai_ad_request_ok(jsonb)','hon.ai_ad_plan_ok(jsonb,text)','hon.ai_ad_actor(text)','hon.ai_ad_facts(jsonb)','hon.ai_ad_switch_view(uuid)',
    'hon.ai_ad_plan_view(uuid,uuid)','hon.ai_ad_to_pause(uuid,uuid,boolean,integer,boolean)','hon.read_ai_ads_switch(text)','hon.set_ai_ads_switch(text,jsonb,text)',
    'hon.begin_ai_ad_plan(text,jsonb,uuid)','hon.plan_ai_ad_plan(text,uuid)','hon.prepare_ai_ad_plan(text,uuid,uuid,boolean)',
    'hon.fail_ai_ad_plan(text,uuid,text,text)','hon.record_ai_ad_plan(text,uuid,jsonb)','hon.read_ai_ad_plans(text,uuid)',
    'hon.dismiss_ai_ad_plan(text,uuid)','hon.launch_ai_ad_plan(text,uuid,text,uuid,uuid)','hon.start_ai_ad_activation(text,uuid,text,uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_ai_ads_switch(text), hon.set_ai_ads_switch(text,jsonb,text),
      hon.begin_ai_ad_plan(text,jsonb,uuid), hon.plan_ai_ad_plan(text,uuid), hon.prepare_ai_ad_plan(text,uuid,uuid,boolean),
      hon.fail_ai_ad_plan(text,uuid,text,text), hon.record_ai_ad_plan(text,uuid,jsonb), hon.read_ai_ad_plans(text,uuid),
      hon.dismiss_ai_ad_plan(text,uuid), hon.launch_ai_ad_plan(text,uuid,text,uuid,uuid), hon.start_ai_ad_activation(text,uuid,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
