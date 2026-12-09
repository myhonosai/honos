BEGIN;

-- 0771 (coordinator 2026-12-09): the setup checklist ends at "first lead followed up" (marketing plan gap list item 4).
-- hon.read_school_onboarding (0323) gains one required step, FIRST_FOLLOW_UP, right after FIRST_LEAD. Like every other
-- step it is recomputed from real records on each read and never stored: a lead is followed up once a text or email to
-- its person was sent, a follow-up task on it was completed, an appointment was booked or it was won. The step cannot be
-- skipped (it is not in the skippable list, so save_school_onboarding and the skipped_steps check are unchanged).
-- Same signature, owner, SECURITY DEFINER and grants (CREATE OR REPLACE keeps the 0323 ACL). No table changes.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'Trusted onboarding migration owner required'; END IF;
  IF to_regprocedure('hon.read_school_onboarding(text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0323 first'; END IF;
END $$;

CREATE OR REPLACE FUNCTION hon.read_school_onboarding(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; at timestamptz:=clock_timestamp();
  p hon.school_onboarding_profiles%ROWTYPE; s hon.schools%ROWTYPE; t hon.hon_os_trial_enrollments%ROWTYPE;
  active boolean; access text; skipped text[]; steps jsonb:='[]'; n bigint; n2 bigint; f timestamptz; st text;
BEGIN
  actor:=hon.require_onboarding_actor(p_subject);
  SELECT * INTO s FROM hon.schools WHERE id=school AND organization_id=org;
  SELECT * INTO p FROM hon.school_onboarding_profiles WHERE organization_id=org AND school_id=school;
  SELECT * INTO t FROM hon.hon_os_trial_enrollments WHERE organization_id=org;
  skipped:=coalesce(p.skipped_steps,'{}');
  active:=EXISTS(SELECT 1 FROM hon.organization_entitlements e WHERE e.organization_id=org AND e.status='ACTIVE'
    AND e.tier IN ('ESSENTIAL','CORE','COMPLETE') AND e.effective_from<=at AND (e.effective_until IS NULL OR e.effective_until>at));
  access:=CASE WHEN active THEN 'ACTIVE' WHEN t.id IS NOT NULL OR EXISTS(SELECT 1 FROM hon.organization_entitlements e WHERE e.organization_id=org
    AND e.status='ACTIVE' AND e.effective_until IS NOT NULL AND e.effective_until<=at) THEN 'ENDED' ELSE 'NOT_STARTED' END;

  steps:=steps||hon.onboarding_step('SCHOOL_DETAILS','COMPLETE',1,s.created_at,false,skipped);
  steps:=steps||hon.onboarding_step('WELCOME',CASE WHEN p.situation IS NOT NULL AND cardinality(p.goals)>0 AND p.path IS NOT NULL THEN 'COMPLETE'
    WHEN p.version IS NOT NULL THEN 'IN_PROGRESS' ELSE 'NOT_STARTED' END,CASE WHEN p.version IS NULL THEN 0 ELSE 1 END,p.created_at,false,skipped);
  SELECT count(*),min(created_at) INTO n,f FROM hon.principal_interface_preferences WHERE organization_id=org AND school_id=school AND principal_id=actor;
  steps:=steps||hon.onboarding_step('INTERFACE',CASE WHEN n>0 THEN 'COMPLETE' ELSE 'NOT_STARTED' END,n,f,true,skipped);

  IF NOT active THEN
    -- D3: without trial or paid access no school data is read; these steps open when access starts.
    FOREACH st IN ARRAY ARRAY['PROGRAM','CLASS_SCHEDULE','MEMBERSHIP_PLAN','FIRST_LEAD','FIRST_FOLLOW_UP','TRIAL_BOOKED','FIRST_STUDENT','STAFF','IMPORT'] LOOP
      IF st<>'IMPORT' OR p.path IS DISTINCT FROM 'NEW' THEN
        steps:=steps||hon.onboarding_step(st,'UNAVAILABLE',0,NULL,st IN ('STAFF','TRIAL_BOOKED','IMPORT'),skipped); END IF;
    END LOOP;
  ELSE
    SELECT count(*) FILTER (WHERE status='SCHEDULED'),count(*) FILTER (WHERE status='DRAFT'),min(created_at) FILTER (WHERE status='SCHEDULED')
      INTO n,n2,f FROM hon.programs WHERE organization_id=org AND school_id=school;
    steps:=steps||hon.onboarding_step('PROGRAM',CASE WHEN n>0 THEN 'COMPLETE' WHEN n2>0 THEN 'IN_PROGRESS' ELSE 'NOT_STARTED' END,n,f,false,skipped);
    SELECT count(*),min(c) INTO n,f FROM (
      SELECT created_at c FROM hon.class_series WHERE organization_id=org AND school_id=school AND status='ACTIVE'
      UNION ALL SELECT created_at FROM hon.class_sessions WHERE organization_id=org AND school_id=school AND status='SCHEDULED' AND ends_at>at) x;
    SELECT count(*) INTO n2 FROM hon.class_sessions WHERE organization_id=org AND school_id=school AND status IN ('SCHEDULED','COMPLETED');
    steps:=steps||hon.onboarding_step('CLASS_SCHEDULE',CASE WHEN n>0 THEN 'COMPLETE' WHEN n2>0 THEN 'NEEDS_REVIEW' ELSE 'NOT_STARTED' END,n,f,false,skipped);
    SELECT count(*) FILTER (WHERE v.availability='AVAILABLE'),count(*),min(m.created_at) FILTER (WHERE v.availability='AVAILABLE') INTO n,n2,f
      FROM hon.membership_plans m JOIN hon.membership_plan_versions v ON v.plan_id=m.id AND v.version=m.current_version
      WHERE m.organization_id=org AND m.school_id=school;
    steps:=steps||hon.onboarding_step('MEMBERSHIP_PLAN',CASE WHEN n>0 THEN 'COMPLETE' WHEN n2>0 THEN 'IN_PROGRESS' ELSE 'NOT_STARTED' END,n,f,false,skipped);
    SELECT count(*),min(created_at) INTO n,f FROM hon.crm_leads WHERE organization_id=org AND school_id=school AND status<>'ARCHIVED';
    steps:=steps||hon.onboarding_step('FIRST_LEAD',CASE WHEN n>0 THEN 'COMPLETE' ELSE 'NOT_STARTED' END,n,f,false,skipped);
    -- 0771: a lead counts as followed up once the school did something with it after it came in: a text or email to the
    -- lead's person was sent (queued), a follow-up task on it was completed, a trial or appointment was booked, or it was won.
    -- The step is IN_PROGRESS while leads exist and none is followed up yet. Counts and times only; no names leave here.
    SELECT count(*),min(x.at) INTO n,f FROM (
      SELECT l.id,(SELECT min(e.at) FROM (
          SELECT m.created_at at FROM hon.communication_messages m WHERE m.organization_id=org AND m.school_id=school
            AND m.recipient_person_id=l.primary_person_id AND m.lifecycle='QUEUED' AND m.created_at>=l.created_at
          UNION ALL SELECT v.completed_at FROM hon.crm_follow_ups u JOIN hon.crm_follow_up_versions v ON v.follow_up_id=u.id
            AND v.version=(SELECT max(w.version) FROM hon.crm_follow_up_versions w WHERE w.follow_up_id=u.id)
            WHERE u.organization_id=org AND u.school_id=school AND u.lead_id=l.id AND v.status='COMPLETED'
          UNION ALL SELECT a.created_at FROM hon.crm_appointments a WHERE a.organization_id=org AND a.school_id=school
            AND a.crm_lead_id=l.id AND a.status IN ('SCHEDULED','COMPLETED')
          UNION ALL SELECT l.updated_at WHERE l.status='WON') e) at
      FROM hon.crm_leads l WHERE l.organization_id=org AND l.school_id=school AND l.status<>'ARCHIVED') x WHERE x.at IS NOT NULL;
    SELECT count(*) INTO n2 FROM hon.crm_leads WHERE organization_id=org AND school_id=school AND status<>'ARCHIVED';
    steps:=steps||hon.onboarding_step('FIRST_FOLLOW_UP',CASE WHEN n>0 THEN 'COMPLETE' WHEN n2>0 THEN 'IN_PROGRESS' ELSE 'NOT_STARTED' END,n,f,false,skipped);
    SELECT count(*),min(created_at) INTO n,f FROM hon.crm_appointments WHERE organization_id=org AND school_id=school AND status IN ('SCHEDULED','COMPLETED');
    steps:=steps||hon.onboarding_step('TRIAL_BOOKED',CASE WHEN n>0 THEN 'COMPLETE' ELSE 'NOT_STARTED' END,n,f,true,skipped);
    SELECT count(*),min(created_at) INTO n,f FROM hon.student_profiles WHERE organization_id=org AND school_id=school AND status='ACTIVE';
    steps:=steps||hon.onboarding_step('FIRST_STUDENT',CASE WHEN n>0 THEN 'COMPLETE' ELSE 'NOT_STARTED' END,n,f,false,skipped);
    SELECT count(*) FILTER (WHERE status='ACCEPTED'),count(*) FILTER (WHERE status='PENDING' AND expires_at>at),min(accepted_at) FILTER (WHERE status='ACCEPTED')
      INTO n,n2,f FROM hon.school_staff_invitations WHERE organization_id=org AND school_id=school;
    steps:=steps||hon.onboarding_step('STAFF',CASE WHEN n>0 THEN 'COMPLETE' WHEN n2>0 THEN 'IN_PROGRESS' ELSE 'NOT_STARTED' END,n,f,true,skipped);
    IF p.path IS DISTINCT FROM 'NEW' THEN
      SELECT count(*) FILTER (WHERE status='FINALIZED'),count(*) FILTER (WHERE status<>'FINALIZED'),min(created_at) FILTER (WHERE status='FINALIZED') INTO n,n2,f FROM (
        SELECT status,created_at FROM hon.student_import_batches WHERE organization_id=org AND school_id=school
        UNION ALL SELECT status,created_at FROM hon.lead_import_batches WHERE organization_id=org AND school_id=school) x;
      steps:=steps||hon.onboarding_step('IMPORT',CASE WHEN n>0 THEN 'COMPLETE' WHEN n2>0 THEN 'NEEDS_REVIEW' ELSE 'NOT_STARTED' END,n,f,true,skipped);
    END IF;
  END IF;

  RETURN jsonb_build_object('schoolName',s.name,'timezone',s.timezone,'profile',CASE WHEN p.version IS NULL THEN NULL ELSE hon.school_onboarding_profile_json(p) END,
    'access',jsonb_build_object('state',access,'trialStatus',CASE WHEN t.id IS NULL THEN NULL ELSE hon.hon_os_trial_json(t)->>'status' END,
      'trialEndsAt',CASE WHEN t.id IS NULL THEN NULL ELSE hon.hon_os_trial_json(t)->'endsAt' END),
    'steps',steps,'checkedAt',hon.saas_ts(at));
END $$;

COMMIT;
