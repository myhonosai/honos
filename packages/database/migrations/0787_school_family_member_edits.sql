BEGIN;

-- 0787 Family edits on the contact card (coordinator-allocated 2026-12-15; spec docs/architecture/CONTACT_CARD_FAMILY_EDITS_SPEC.md).
-- Owner request (David, 2026-12-15): "family adding and appointments should also be able to edit or add from here".
--   F1  One runtime entry point, hon.change_school_family_member, re-proves the signed-in human (HUMAN_UI, no AI action or
--       delegation, active principal) at the exact session school with family.member.manage; any step that makes, moves or
--       removes a student also needs student.profile.manage. The runtime role keeps only SELECT/INSERT on the family tables.
--   F2  ADD links a contact in a role (billing contact only for a parent or guardian). Unlike the family API, an existing
--       student with no primary family can join; the family becomes their primary family. A student whose primary family is
--       another family is still refused (STUDENT_FAMILY_CONFLICT).
--   F3  SET_ROLE changes a link's role. A student stays a student (STUDENT_ROLE_LOCKED); to STUDENT makes the student record (or
--       fills an empty primary family) under the same conflict rule; any role but GUARDIAN clears billing contact.
--   F4  SET_BILLING turns billing contact on (parents and guardians only) or off.
--   F5  REMOVE deletes the link. A student whose primary family this was moves to their oldest other family where they are a
--       student, else to none. A parent or guardian cannot be removed while the family has parent app access in effect
--       (FAMILY_ACCESS_ACTIVE), so nobody keeps the app after leaving the family; SET_ROLE away from GUARDIAN is refused the same
--       way. Grants are per family and principal, not per person, so the guard covers every guardian of a family with access.
--   F6  Idempotent per (school, principal, key) with a fingerprint; one audit row and one inert outbox event per change.
--       Nothing is sent, charged or asked of an AI.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regclass('hon.family_members') IS NULL OR to_regclass('hon.family_access_grants') IS NULL
    OR to_regprocedure('hon.principal_has_school_permission(uuid,uuid,uuid,text)') IS NULL
    OR to_regprocedure('hon.saas_entitlement_json(uuid)') IS NULL OR to_regclass('hon.walkin_visits') IS NULL
    OR NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='hon' AND table_name='walkin_visits' AND column_name='trial_appointment_id') THEN RAISE EXCEPTION '0787 requires 0023, 0030, 0537 and the SaaS entitlement reader'; END IF;
END $$;

CREATE TABLE hon.school_family_change_requests (
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  principal_id uuid NOT NULL REFERENCES hon.principals(id),
  idempotency_key uuid NOT NULL,
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, school_id, principal_id, idempotency_key),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id)
);
ALTER TABLE hon.school_family_change_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_family_change_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE hon.school_family_change_requests FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_family_change_requests FROM %I', r); END LOOP;
END $$;

CREATE FUNCTION hon.change_school_family_member(p_subject text, p_input jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; op text; keys text[]; fp text; prior jsonb;
  v_family uuid; v_person uuid; v_role hon.family_member_role; v_billing boolean; m hon.family_members%ROWTYPE; sp hon.student_profiles%ROWTYPE;
  v_student boolean; v_next uuid; v_member uuid; before jsonb; after jsonb; response jsonb;
  uuid_re text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  IF p_key IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object' THEN
    RAISE EXCEPTION 'FAMILY_CHANGE_INVALID' USING ERRCODE='22023'; END IF;
  -- F1: the signed-in human at the session school.
  IF p_subject IS NULL OR length(p_subject) NOT BETWEEN 1 AND 200 OR btrim(p_subject)<>p_subject
    OR p_subject IS DISTINCT FROM current_setting('app.hon_external_subject',true)
    OR current_setting('app.hon_principal_type',true) IS DISTINCT FROM 'HUMAN_USER'
    OR current_setting('app.hon_source',true) IS DISTINCT FROM 'HUMAN_UI'
    OR nullif(current_setting('app.hon_action_request_id',true),'') IS NOT NULL
    OR nullif(current_setting('app.hon_delegated_by_principal_id',true),'') IS NOT NULL
    OR org IS NULL OR school IS NULL THEN RAISE EXCEPTION 'FAMILY_CHANGE_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT p.id INTO actor FROM hon.users u JOIN hon.principals p ON p.user_id=u.id
  WHERE u.external_subject=p_subject AND p.id=nullif(current_setting('app.hon_principal_id',true),'')::uuid
    AND p.principal_type='HUMAN_USER' AND p.is_active;
  IF actor IS NULL OR NOT hon.principal_has_school_permission(actor,org,school,'family.member.manage') THEN
    RAISE EXCEPTION 'FAMILY_CHANGE_FORBIDDEN' USING ERRCODE='42501'; END IF;
  -- The school's HON plan must be in effect (suspended or lapsed access changes nothing), not only the API's tier check.
  IF NOT coalesce((hon.saas_entitlement_json(org)->>'inEffect')::boolean,false) THEN
    RAISE EXCEPTION 'FAMILY_CHANGE_FORBIDDEN' USING ERRCODE='42501'; END IF;

  op:=p_input->>'operation';
  keys:=ARRAY(SELECT jsonb_object_keys(p_input) ORDER BY 1);
  IF NOT (op='ADD' AND keys=ARRAY['billingContact','familyId','operation','personId','role']
      OR op='SET_ROLE' AND keys=ARRAY['familyId','operation','personId','role']
      OR op='SET_BILLING' AND keys=ARRAY['billingContact','familyId','operation','personId']
      OR op='REMOVE' AND keys=ARRAY['familyId','operation','personId']) THEN
    RAISE EXCEPTION 'FAMILY_CHANGE_INVALID' USING ERRCODE='22023'; END IF;
  IF jsonb_typeof(p_input->'familyId')<>'string' OR (p_input->>'familyId') !~* uuid_re
    OR jsonb_typeof(p_input->'personId')<>'string' OR (p_input->>'personId') !~* uuid_re
    OR op IN ('ADD','SET_ROLE') AND (jsonb_typeof(p_input->'role')<>'string' OR (p_input->>'role') NOT IN ('GUARDIAN','STUDENT','DEPENDENT','OTHER'))
    OR op IN ('ADD','SET_BILLING') AND jsonb_typeof(p_input->'billingContact')<>'boolean' THEN
    RAISE EXCEPTION 'FAMILY_CHANGE_INVALID' USING ERRCODE='22023'; END IF;
  v_family:=(p_input->>'familyId')::uuid; v_person:=(p_input->>'personId')::uuid;
  IF op IN ('ADD','SET_ROLE') THEN v_role:=(p_input->>'role')::hon.family_member_role; END IF;
  IF op IN ('ADD','SET_BILLING') THEN v_billing:=(p_input->>'billingContact')::boolean; END IF;

  -- One family's changes run one at a time; the request row, the link and the student record are locked in that order.
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.family:'||v_family::text,0));
  fp:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
  SELECT r.response INTO prior FROM hon.school_family_change_requests r WHERE r.organization_id=org AND r.school_id=school
    AND r.principal_id=actor AND r.idempotency_key=p_key AND r.fingerprint=fp;
  IF FOUND THEN RETURN prior || jsonb_build_object('replayed',true); END IF;
  IF EXISTS(SELECT 1 FROM hon.school_family_change_requests r WHERE r.organization_id=org AND r.school_id=school AND r.principal_id=actor
      AND r.idempotency_key=p_key) THEN RAISE EXCEPTION 'FAMILY_CHANGE_KEY_REUSED' USING ERRCODE='23505'; END IF;

  IF NOT EXISTS(SELECT 1 FROM hon.families f WHERE f.id=v_family AND f.organization_id=org AND f.school_id=school) THEN
    RAISE EXCEPTION 'FAMILY_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.people p WHERE p.id=v_person AND p.organization_id=org AND p.school_id=school) THEN
    RAISE EXCEPTION 'FAMILY_PERSON_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT * INTO m FROM hon.family_members x WHERE x.family_id=v_family AND x.person_id=v_person AND x.organization_id=org AND x.school_id=school FOR UPDATE;
  -- Two families adding the same person as a student wait for each other here (family lock first, then the person's).
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.family.person:'||v_person::text,0));
  SELECT * INTO sp FROM hon.student_profiles s WHERE s.person_id=v_person AND s.organization_id=org AND s.school_id=school FOR UPDATE;
  IF op='ADD' AND m.id IS NOT NULL THEN RAISE EXCEPTION 'FAMILY_MEMBER_EXISTS' USING ERRCODE='P0001'; END IF;
  IF op<>'ADD' AND m.id IS NULL THEN RAISE EXCEPTION 'FAMILY_MEMBER_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  before:=CASE WHEN m.id IS NULL THEN NULL ELSE jsonb_build_object('role',m.member_role,'billingContact',m.is_billing_contact) END;

  -- F1: anything that makes, moves or removes a student also needs student.profile.manage.
  v_student:=(op IN ('ADD','SET_ROLE') AND v_role='STUDENT' AND (m.id IS NULL OR m.member_role<>'STUDENT'))
    OR (op='REMOVE' AND m.member_role='STUDENT');
  IF v_student AND NOT hon.principal_has_school_permission(actor,org,school,'student.profile.manage') THEN
    RAISE EXCEPTION 'FAMILY_CHANGE_FORBIDDEN' USING ERRCODE='42501'; END IF;

  IF op='ADD' THEN
    IF v_billing AND v_role<>'GUARDIAN' THEN RAISE EXCEPTION 'FAMILY_BILLING_GUARDIAN_ONLY' USING ERRCODE='P0001'; END IF;
    IF v_role='STUDENT' AND sp.id IS NOT NULL AND sp.primary_family_id IS NOT NULL AND sp.primary_family_id<>v_family THEN
      RAISE EXCEPTION 'STUDENT_FAMILY_CONFLICT' USING ERRCODE='P0001'; END IF;
    INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role,is_billing_contact)
      VALUES(org,school,v_family,v_person,v_role,v_billing) RETURNING id INTO v_member;
    IF v_role='STUDENT' THEN
      IF sp.id IS NULL THEN INSERT INTO hon.student_profiles(organization_id,school_id,person_id,primary_family_id) VALUES(org,school,v_person,v_family);
      ELSIF sp.primary_family_id IS NULL THEN UPDATE hon.student_profiles SET primary_family_id=v_family, version=version+1, updated_at=now() WHERE id=sp.id; END IF;
    END IF;
    after:=jsonb_build_object('role',v_role,'billingContact',v_billing);
  ELSIF op='SET_ROLE' THEN
    IF m.member_role='STUDENT' AND v_role<>'STUDENT' THEN RAISE EXCEPTION 'STUDENT_ROLE_LOCKED' USING ERRCODE='P0001'; END IF;
    -- F5 also covers a guardian moved to another role first (otherwise demote-then-remove would get round it).
    IF m.member_role='GUARDIAN' AND v_role<>'GUARDIAN' AND EXISTS(SELECT 1 FROM hon.family_access_grants g WHERE g.family_id=v_family AND g.organization_id=org
        AND g.school_id=school AND g.effective_from<=now() AND (g.effective_until IS NULL OR g.effective_until>now())) THEN
      RAISE EXCEPTION 'FAMILY_ACCESS_ACTIVE' USING ERRCODE='P0001'; END IF;
    IF v_role='STUDENT' AND m.member_role<>'STUDENT' AND sp.id IS NOT NULL AND sp.primary_family_id IS NOT NULL AND sp.primary_family_id<>v_family THEN
      RAISE EXCEPTION 'STUDENT_FAMILY_CONFLICT' USING ERRCODE='P0001'; END IF;
    UPDATE hon.family_members SET member_role=v_role, is_billing_contact=(is_billing_contact AND v_role='GUARDIAN') WHERE id=m.id;
    IF v_role='STUDENT' AND m.member_role<>'STUDENT' THEN
      IF sp.id IS NULL THEN INSERT INTO hon.student_profiles(organization_id,school_id,person_id,primary_family_id) VALUES(org,school,v_person,v_family);
      ELSIF sp.primary_family_id IS NULL THEN UPDATE hon.student_profiles SET primary_family_id=v_family, version=version+1, updated_at=now() WHERE id=sp.id; END IF;
    END IF;
    v_member:=m.id; after:=jsonb_build_object('role',v_role,'billingContact',m.is_billing_contact AND v_role='GUARDIAN');
  ELSIF op='SET_BILLING' THEN
    IF v_billing AND m.member_role<>'GUARDIAN' THEN RAISE EXCEPTION 'FAMILY_BILLING_GUARDIAN_ONLY' USING ERRCODE='P0001'; END IF;
    UPDATE hon.family_members SET is_billing_contact=v_billing WHERE id=m.id;
    v_member:=m.id; after:=jsonb_build_object('role',m.member_role,'billingContact',v_billing);
  ELSE
    -- F5: a parent or guardian cannot leave while the family has parent app access in effect.
    IF m.member_role='GUARDIAN' AND EXISTS(SELECT 1 FROM hon.family_access_grants g WHERE g.family_id=v_family AND g.organization_id=org
        AND g.school_id=school AND g.effective_from<=now() AND (g.effective_until IS NULL OR g.effective_until>now())) THEN
      RAISE EXCEPTION 'FAMILY_ACCESS_ACTIVE' USING ERRCODE='P0001'; END IF;
    DELETE FROM hon.family_members WHERE id=m.id;
    IF m.member_role='STUDENT' AND sp.id IS NOT NULL AND sp.primary_family_id=v_family THEN
      SELECT x.family_id INTO v_next FROM hon.family_members x WHERE x.person_id=v_person AND x.organization_id=org AND x.school_id=school
        AND x.member_role='STUDENT' ORDER BY x.created_at, x.id LIMIT 1;
      UPDATE hon.student_profiles SET primary_family_id=v_next, version=version+1, updated_at=now() WHERE id=sp.id;
    END IF;
    v_member:=m.id; after:=NULL;
  END IF;

  response:=jsonb_build_object('operation',op,'familyId',v_family,'personId',v_person,'memberId',v_member,
    'role',after->'role','billingContact',coalesce((after->>'billingContact')::boolean,false));
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,
    request_id,correlation_id,occurred_at)
    VALUES(org,school,actor,'HUMAN_UI','family.member.change','FAMILY_MEMBER',v_member,before,
      jsonb_build_object('operation',op,'familyId',v_family,'personId',v_person,'member',after),'SUCCEEDED',p_request,p_correlation,now());
  INSERT INTO hon.outbox_events(id,organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(gen_random_uuid(),org,school,'family.member.changed',1,'FAMILY',v_family,1,p_correlation,p_request,
      jsonb_build_object('operation',op,'familyId',v_family,'personId',v_person,'memberId',v_member));
  INSERT INTO hon.school_family_change_requests(organization_id,school_id,principal_id,idempotency_key,fingerprint,response)
    VALUES(org,school,actor,p_key,fp,response);
  RETURN response || jsonb_build_object('replayed',false);
END $$;

REVOKE ALL ON FUNCTION hon.change_school_family_member(text,jsonb,uuid,uuid,uuid) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.change_school_family_member(text,jsonb,uuid,uuid,uuid) FROM %I', r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.change_school_family_member(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

-- Contact card appointments: a trial the walk-in kiosk booked into a class (0537 walkin_visits.trial_appointment_id) holds a seat in
-- that class and copied its times, so moving it would leave the seat and class name behind. The runtime cannot read walk-in
-- visits, so the reschedule command and the card's read ask this predicate, at the session school only.
CREATE FUNCTION hon.crm_trial_booked_in_class(p_appointment uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT p_appointment IS NOT NULL AND hon.current_organization_id() IS NOT NULL AND hon.current_school_id() IS NOT NULL
    AND EXISTS(SELECT 1 FROM hon.walkin_visits v WHERE v.trial_appointment_id=p_appointment
      AND v.organization_id=hon.current_organization_id() AND v.school_id=hon.current_school_id())
$$;
REVOKE ALL ON FUNCTION hon.crm_trial_booked_in_class(uuid) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.crm_trial_booked_in_class(uuid) FROM %I', r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN GRANT EXECUTE ON FUNCTION hon.crm_trial_booked_in_class(uuid) TO hon_runtime; END IF;
END $$;

COMMIT;
