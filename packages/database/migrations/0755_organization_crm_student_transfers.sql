BEGIN;

-- 0755 Organization CRM phase 5b: move a student between locations (spec ORG_CRM_0755_SPEC.md).
-- A live group owner moves a student from one active location of the organization to another. The student (and their family,
-- with its people) is found or added at the new location, each belt moves to the matching program there (same group belt chart
-- first, else the same program and belt names), and a frozen summary of the student's history (classes attended, belt history,
-- achievements, memberships) is kept with the transfer and shown at both locations. Owner decision 2026-12-05: staff choose each
-- time to keep the membership or start a new one; rank and history always move. Nothing in billing changes here: a kept
-- membership keeps running (and billing) where it is, and starting or ending one is done in the existing membership pages.
-- Contact consents, messages, payment methods and billing accounts are never copied: each location asks again.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
END $$;

CREATE TABLE hon.organization_student_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES hon.organizations(id),
  from_school_id uuid NOT NULL,
  to_school_id uuid NOT NULL,
  from_student_profile_id uuid NOT NULL,
  to_student_profile_id uuid NOT NULL,
  membership_choice text NOT NULL CHECK (membership_choice IN ('KEEP','START_NEW')),
  summary jsonb NOT NULL CHECK (jsonb_typeof(summary)='object' AND octet_length(summary::text)<=200000),
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  request_id uuid NOT NULL,
  correlation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_school_id<>to_school_id),
  FOREIGN KEY (from_school_id, organization_id) REFERENCES hon.schools(id, organization_id),
  FOREIGN KEY (to_school_id, organization_id) REFERENCES hon.schools(id, organization_id),
  FOREIGN KEY (from_student_profile_id, organization_id, from_school_id) REFERENCES hon.student_profiles(id, organization_id, school_id),
  FOREIGN KEY (to_student_profile_id, organization_id, to_school_id) REFERENCES hon.student_profiles(id, organization_id, school_id),
  UNIQUE (from_student_profile_id, to_school_id)
);
CREATE INDEX organization_student_transfers_org ON hon.organization_student_transfers(organization_id, created_at DESC);
CREATE INDEX organization_student_transfers_to ON hon.organization_student_transfers(to_school_id, created_at DESC);
CREATE INDEX organization_student_transfers_from ON hon.organization_student_transfers(from_school_id, created_at DESC);
CREATE TABLE hon.organization_crm_transfer_requests (
  organization_id uuid NOT NULL REFERENCES hon.organizations(id),
  principal_id uuid NOT NULL REFERENCES hon.principals(id),
  idempotency_key uuid NOT NULL,
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, principal_id, idempotency_key)
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['organization_student_transfers','organization_crm_transfer_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM hon_runtime', t); END IF;
  END LOOP;
END $$;
-- A transfer is a record: it never changes and is never removed.
CREATE FUNCTION hon.guard_organization_student_transfer() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN RAISE EXCEPTION 'ORGANIZATION_CRM_TRANSFER_IMMUTABLE' USING ERRCODE='42501'; END $$;
CREATE TRIGGER organization_student_transfer_immutable BEFORE UPDATE OR DELETE ON hon.organization_student_transfers
  FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_student_transfer();

CREATE FUNCTION hon.organization_crm_transfer_uuid(p jsonb, k text) RETURNS uuid
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
BEGIN
  IF jsonb_typeof(p->k)<>'string' OR (p->>k) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_TRANSFER_INVALID' USING ERRCODE='22023'; END IF;
  RETURN lower(p->>k)::uuid;
END $$;

-- The person at the target location for a source person: the same full name (case-insensitive) with the same email
-- (case-insensitive), else with the same phone, else a new person with the same name, email and phone (children often carry a
-- parent's email, so an email or phone alone never decides). Nothing else about the person is copied.
CREATE FUNCTION hon.organization_crm_transfer_person(p_source uuid, p_org uuid, p_school uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE src hon.people%ROWTYPE; v_found uuid;
BEGIN
  SELECT * INTO src FROM hon.people WHERE id=p_source AND organization_id=p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'ORGANIZATION_CRM_TRANSFER_UNAVAILABLE' USING ERRCODE='55000'; END IF;
  IF src.email IS NOT NULL THEN
    SELECT x.id INTO v_found FROM hon.people x WHERE x.organization_id=p_org AND x.school_id=p_school AND lower(x.email::text)=lower(src.email::text)
      AND lower(x.given_name)=lower(src.given_name) AND lower(x.family_name)=lower(src.family_name) ORDER BY x.created_at, x.id LIMIT 1;
  END IF;
  IF v_found IS NULL AND src.phone_e164 IS NOT NULL THEN
    SELECT x.id INTO v_found FROM hon.people x WHERE x.organization_id=p_org AND x.school_id=p_school AND x.phone_e164=src.phone_e164
      AND lower(x.given_name)=lower(src.given_name) AND lower(x.family_name)=lower(src.family_name) ORDER BY x.created_at, x.id LIMIT 1;
  END IF;
  IF v_found IS NULL THEN
    INSERT INTO hon.people(organization_id,school_id,given_name,family_name,email,phone_e164)
      VALUES(p_org,p_school,src.given_name,src.family_name,src.email,src.phone_e164) RETURNING id INTO v_found;
  END IF;
  RETURN v_found;
END $$;

-- The frozen history of a student at their location: classes attended, belt history, achievements and live memberships, as
-- names and dates (school-local) only.
CREATE FUNCTION hon.organization_crm_transfer_summary(p_student uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE sp hon.student_profiles%ROWTYPE; tz text;
BEGIN
  SELECT * INTO sp FROM hon.student_profiles WHERE id=p_student;
  SELECT coalesce(s.timezone,'UTC') INTO tz FROM hon.schools s WHERE s.id=sp.school_id;
  RETURN jsonb_build_object(
    'attendance',(SELECT jsonb_build_object('classes',count(*),
        'first',min((c.starts_at AT TIME ZONE tz)::date)::text,'last',max((c.starts_at AT TIME ZONE tz)::date)::text)
      FROM hon.attendance_records a JOIN hon.class_sessions c ON c.id=a.class_session_id
      WHERE a.student_profile_id=sp.id AND a.school_id=sp.school_id AND a.status IN ('PRESENT','LATE','MAKEUP')),
    'belts',coalesce((SELECT jsonb_agg(x.j ORDER BY x.at, x.n) FROM (
        SELECT h.recorded_at AS at, h.id AS n, jsonb_build_object('program',cu.name,'belt',r.name,'on',(h.recorded_at AT TIME ZONE tz)::date::text) AS j
        FROM hon.curriculum_enrollment_history h JOIN hon.student_curriculum_enrollments e ON e.id=h.enrollment_id
          JOIN hon.curricula cu ON cu.id=h.curriculum_id JOIN hon.curriculum_ranks r ON r.id=h.current_rank_id
        WHERE e.student_profile_id=sp.id ORDER BY h.recorded_at DESC, h.id LIMIT 100) x),'[]'::jsonb),
    'achievements',coalesce((SELECT jsonb_agg(x.j ORDER BY x.on_, x.n) FROM (
        SELECT v.awarded_on AS on_, a.id AS n, jsonb_build_object('name',d.name,'on',v.awarded_on::text) AS j
        FROM hon.achievement_awards a
          JOIN LATERAL (SELECT * FROM hon.achievement_award_versions w WHERE w.award_id=a.id ORDER BY w.version DESC LIMIT 1) v ON true
          JOIN hon.achievement_definition_versions d ON d.definition_id=a.definition_id AND d.version=a.definition_version
        WHERE a.student_profile_id=sp.id AND v.status='AWARDED' ORDER BY v.awarded_on DESC, a.id LIMIT 100) x),'[]'::jsonb),
    'memberships',coalesce((SELECT jsonb_agg(jsonb_build_object('planCode',m.plan_code,'state',m.state::text,
        'endsOn',(m.term_ends_at AT TIME ZONE tz)::date::text) ORDER BY m.created_at, m.id)
      FROM hon.memberships m WHERE m.participant_person_id=sp.person_id AND m.school_id=sp.school_id
        AND m.state IN ('ACTIVE','FROZEN','CANCELLATION_PENDING')),'[]'::jsonb));
END $$;

-- One transfer as the screens show it.
CREATE FUNCTION hon.organization_crm_transfer_json(t hon.organization_student_transfers) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('transferId',t.id,'fromSchoolId',t.from_school_id,'toSchoolId',t.to_school_id,
    'fromStudentProfileId',t.from_student_profile_id,'toStudentProfileId',t.to_student_profile_id,
    'studentName',(SELECT p.given_name||' '||p.family_name FROM hon.student_profiles s JOIN hon.people p ON p.id=s.person_id WHERE s.id=t.to_student_profile_id),
    'membership',t.membership_choice,'summary',t.summary,'createdAt',t.created_at);
$$;

CREATE FUNCTION hon.transfer_organization_student(p_subject text, p_input jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; prior jsonb;
  v_from uuid; v_to uuid; v_student uuid; v_choice text; sp hon.student_profiles%ROWTYPE; v_person uuid; target hon.student_profiles%ROWTYPE;
  v_family uuid; fam hon.families%ROWTYPE; fm record; v_member uuid; e record; v_rank uuid; v_enrollment uuid; belts jsonb:='[]'::jsonb;
  summary jsonb; t hon.organization_student_transfers%ROWTYPE; response jsonb;
BEGIN
  IF p_key IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR ARRAY(SELECT jsonb_object_keys(p_input) ORDER BY 1)<>ARRAY['fromSchoolId','membership','studentProfileId','toSchoolId'] THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_TRANSFER_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.require_organization_crm_actor(p_subject);
  PERFORM pg_advisory_xact_lock(hashtextextended('organization_crm:'||org::text,0));
  actor:=hon.require_organization_crm_actor(p_subject);
  fp:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
  SELECT r.response INTO prior FROM hon.organization_crm_transfer_requests r WHERE r.organization_id=org AND r.principal_id=actor AND r.idempotency_key=p_key AND r.fingerprint=fp;
  IF FOUND THEN RETURN prior || jsonb_build_object('replayed',true); END IF;
  IF EXISTS(SELECT 1 FROM hon.organization_crm_transfer_requests r WHERE r.organization_id=org AND r.principal_id=actor AND r.idempotency_key=p_key) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_KEY_REUSED' USING ERRCODE='23505'; END IF;
  v_from:=hon.organization_crm_transfer_uuid(p_input,'fromSchoolId'); v_to:=hon.organization_crm_transfer_uuid(p_input,'toSchoolId');
  v_student:=hon.organization_crm_transfer_uuid(p_input,'studentProfileId');
  v_choice:=CASE WHEN jsonb_typeof(p_input->'membership')='string' THEN p_input->>'membership' END;
  IF v_choice IS NULL OR v_choice NOT IN ('KEEP','START_NEW') OR v_from=v_to
    OR (SELECT count(*) FROM hon.schools x WHERE x.id IN (v_from,v_to) AND x.organization_id=org AND x.status='ACTIVE')<>2 THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_TRANSFER_INVALID' USING ERRCODE='22023'; END IF;
  SELECT * INTO sp FROM hon.student_profiles x WHERE x.id=v_student AND x.organization_id=org AND x.school_id=v_from FOR UPDATE;
  IF NOT FOUND OR sp.status<>'ACTIVE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_TRANSFER_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF EXISTS(SELECT 1 FROM hon.organization_student_transfers x WHERE x.from_student_profile_id=sp.id AND x.to_school_id=v_to) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_TRANSFER_EXISTS' USING ERRCODE='23505'; END IF;

  -- The student at the new location (found or added).
  v_person:=hon.organization_crm_transfer_person(sp.person_id,org,v_to);
  SELECT * INTO target FROM hon.student_profiles x WHERE x.person_id=v_person AND x.organization_id=org AND x.school_id=v_to FOR UPDATE;
  IF FOUND AND target.status<>'ACTIVE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_TRANSFER_UNAVAILABLE' USING ERRCODE='55000'; END IF;

  -- The family, with its people (never billing contacts: billing is set up again at the new location).
  IF sp.primary_family_id IS NOT NULL AND (target.id IS NULL OR target.primary_family_id IS NULL) THEN
    SELECT * INTO fam FROM hon.families WHERE id=sp.primary_family_id;
    INSERT INTO hon.families(organization_id,school_id,display_name) VALUES(org,v_to,fam.display_name) RETURNING id INTO v_family;
    FOR fm IN SELECT m.person_id, m.member_role FROM hon.family_members m WHERE m.family_id=fam.id ORDER BY m.created_at, m.id LOOP
      v_member:=CASE WHEN fm.person_id=sp.person_id THEN v_person ELSE hon.organization_crm_transfer_person(fm.person_id,org,v_to) END;
      INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role)
        VALUES(org,v_to,v_family,v_member,fm.member_role) ON CONFLICT (family_id,person_id) DO NOTHING;
    END LOOP;
  END IF;
  IF target.id IS NULL THEN
    INSERT INTO hon.student_profiles(organization_id,school_id,person_id,primary_family_id,birth_date)
      VALUES(org,v_to,v_person,v_family,sp.birth_date) RETURNING * INTO target;
  ELSIF target.primary_family_id IS NULL AND v_family IS NOT NULL THEN
    UPDATE hon.student_profiles SET primary_family_id=v_family, version=version+1, updated_at=now() WHERE id=target.id RETURNING * INTO target;
  END IF;

  -- Belts: the same group belt chart (0749 links) first, else the same program and belt names. A belt with no match is listed.
  FOR e IN SELECT x.id, x.curriculum_id, x.current_rank_id, cu.name AS program, r.name AS belt
      FROM hon.student_curriculum_enrollments x JOIN hon.curricula cu ON cu.id=x.curriculum_id JOIN hon.curriculum_ranks r ON r.id=x.current_rank_id
      WHERE x.student_profile_id=sp.id AND x.status='ACTIVE' AND x.current_rank_id IS NOT NULL ORDER BY cu.name, x.id LOOP
    v_rank:=NULL;
    SELECT l2.curriculum_rank_id INTO v_rank FROM hon.organization_crm_rank_links l JOIN hon.organization_crm_deliveries d ON d.id=l.delivery_id
      JOIN hon.organization_crm_deliveries d2 ON d2.item_id=d.item_id AND d2.school_id=v_to AND d2.status='ACTIVE'
      JOIN hon.organization_crm_rank_links l2 ON l2.delivery_id=d2.id AND l2.rank_key=l.rank_key
      WHERE l.curriculum_rank_id=e.current_rank_id AND d.status='ACTIVE' LIMIT 1;
    IF v_rank IS NULL THEN
      SELECT r.id INTO v_rank FROM hon.curricula cu JOIN hon.curriculum_ranks r ON r.curriculum_id=cu.id
        WHERE cu.organization_id=org AND cu.school_id=v_to AND cu.name=e.program AND cu.lifecycle<>'ARCHIVED' AND r.name=e.belt
        ORDER BY r.progression_order, r.id LIMIT 1;
    END IF;
    IF v_rank IS NULL THEN
      belts:=belts||jsonb_build_array(jsonb_build_object('program',e.program,'belt',e.belt,'result','NOT_MATCHED'));
    ELSIF EXISTS(SELECT 1 FROM hon.student_curriculum_enrollments x JOIN hon.curriculum_ranks r ON r.curriculum_id=x.curriculum_id
        WHERE x.student_profile_id=target.id AND r.id=v_rank) THEN
      belts:=belts||jsonb_build_array(jsonb_build_object('program',e.program,'belt',e.belt,'result','ALREADY_THERE'));
    ELSE
      INSERT INTO hon.student_curriculum_enrollments(organization_id,school_id,student_profile_id,curriculum_id,current_rank_id)
        SELECT org,v_to,target.id,r.curriculum_id,r.id FROM hon.curriculum_ranks r WHERE r.id=v_rank RETURNING id INTO v_enrollment;
      INSERT INTO hon.curriculum_enrollment_history(organization_id,school_id,enrollment_id,curriculum_id,current_rank_id,enrollment_version,
          actor_principal_id,source,operation,request_id)
        SELECT org,v_to,v_enrollment,r.curriculum_id,r.id,1,actor,'HUMAN_UI','ENROLL',p_request FROM hon.curriculum_ranks r WHERE r.id=v_rank;
      belts:=belts||jsonb_build_array(jsonb_build_object('program',e.program,'belt',e.belt,'result','MOVED'));
    END IF;
  END LOOP;

  summary:=hon.organization_crm_transfer_summary(sp.id)||jsonb_build_object('beltsMoved',belts);
  INSERT INTO hon.organization_student_transfers(organization_id,from_school_id,to_school_id,from_student_profile_id,to_student_profile_id,
      membership_choice,summary,created_by_principal_id,request_id,correlation_id)
    VALUES(org,v_from,v_to,sp.id,target.id,v_choice,summary,actor,p_request,p_correlation) RETURNING * INTO t;
  response:=jsonb_build_object('transfer',hon.organization_crm_transfer_json(t));
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(org,school,actor,'HUMAN_UI','organization.student.transfer','ORGANIZATION_STUDENT_TRANSFER',t.id,NULL,
      jsonb_build_object('fromSchoolId',v_from,'toSchoolId',v_to,'membership',v_choice,'belts',belts),'SUCCEEDED',p_request,p_correlation,now());
  INSERT INTO hon.organization_crm_transfer_requests(organization_id,principal_id,idempotency_key,fingerprint,response) VALUES(org,actor,p_key,fp,response);
  RETURN response || jsonb_build_object('replayed',false);
END $$;

-- Organization CRM: up to 50 active students at one location of the group, by name (blank text: the first 50 by name).
CREATE FUNCTION hon.read_organization_crm_students(p_subject text, p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid; v_school uuid; v_text text;
BEGIN
  PERFORM hon.require_organization_crm_actor(p_subject);
  org:=hon.current_organization_id();
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR ARRAY(SELECT jsonb_object_keys(p_input) ORDER BY 1)<>ARRAY['schoolId','text']
    OR jsonb_typeof(p_input->'text')<>'string' OR length(p_input->>'text')>80 THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_TRANSFER_INVALID' USING ERRCODE='22023'; END IF;
  v_school:=hon.organization_crm_transfer_uuid(p_input,'schoolId');
  IF NOT EXISTS(SELECT 1 FROM hon.schools x WHERE x.id=v_school AND x.organization_id=org AND x.status='ACTIVE') THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_TRANSFER_INVALID' USING ERRCODE='22023'; END IF;
  v_text:=lower(btrim(p_input->>'text'));
  RETURN jsonb_build_object('schoolId',v_school,'students',coalesce((SELECT jsonb_agg(jsonb_build_object('studentProfileId',x.id,'name',x.name) ORDER BY x.name, x.id)
    FROM (SELECT s.id, p.given_name||' '||p.family_name AS name FROM hon.student_profiles s JOIN hon.people p ON p.id=s.person_id
      WHERE s.organization_id=org AND s.school_id=v_school AND s.status='ACTIVE'
        AND (v_text='' OR strpos(lower(p.given_name||' '||p.family_name),v_text)>0)
      ORDER BY p.given_name, p.family_name, s.id LIMIT 50) x),'[]'::jsonb));
END $$;

-- Organization CRM: the group's last 100 transfers.
CREATE FUNCTION hon.read_organization_crm_transfers(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid;
BEGIN
  PERFORM hon.require_organization_crm_actor(p_subject);
  org:=hon.current_organization_id();
  RETURN jsonb_build_object('transfers',coalesce((SELECT jsonb_agg(hon.organization_crm_transfer_json(x) ORDER BY x.created_at DESC, x.id)
    FROM (SELECT * FROM hon.organization_student_transfers t WHERE t.organization_id=org ORDER BY t.created_at DESC, t.id LIMIT 100) x),'[]'::jsonb));
END $$;

-- School CRM: transfers into and out of the session school (people.read, the 0521 contacts actor), last 100.
CREATE FUNCTION hon.read_school_student_transfers(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid; school uuid;
BEGIN
  PERFORM hon.require_school_contacts_actor(p_subject);
  org:=hon.current_organization_id(); school:=hon.current_school_id();
  RETURN jsonb_build_object('transfers',coalesce((SELECT jsonb_agg(hon.organization_crm_transfer_json(x) ORDER BY x.created_at DESC, x.id)
    FROM (SELECT * FROM hon.organization_student_transfers t WHERE t.organization_id=org AND (t.from_school_id=school OR t.to_school_id=school)
      ORDER BY t.created_at DESC, t.id LIMIT 100) x),'[]'::jsonb),
    'locations',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',s.id,'name',s.name) ORDER BY s.name, s.id) FROM hon.schools s
      WHERE s.organization_id=org AND s.id IN (SELECT t.from_school_id FROM hon.organization_student_transfers t WHERE t.organization_id=org AND t.to_school_id=school
        UNION SELECT t.to_school_id FROM hon.organization_student_transfers t WHERE t.organization_id=org AND t.from_school_id=school UNION SELECT school)),'[]'::jsonb));
END $$;

REVOKE ALL ON FUNCTION hon.guard_organization_student_transfer(), hon.organization_crm_transfer_uuid(jsonb,text),
  hon.organization_crm_transfer_person(uuid,uuid,uuid), hon.organization_crm_transfer_summary(uuid),
  hon.organization_crm_transfer_json(hon.organization_student_transfers), hon.transfer_organization_student(text,jsonb,uuid,uuid,uuid),
  hon.read_organization_crm_students(text,jsonb), hon.read_organization_crm_transfers(text), hon.read_school_student_transfers(text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.transfer_organization_student(text,jsonb,uuid,uuid,uuid), hon.read_organization_crm_students(text,jsonb),
      hon.read_organization_crm_transfers(text), hon.read_school_student_transfers(text) TO hon_runtime;
  END IF;
END $$;

COMMIT;
