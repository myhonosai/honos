BEGIN;

-- Contact merge tags (0732, allocated by the coordinator 2026-12-03; MT2 in docs/architecture/SCHOOL_MERGE_TAGS.md). Owner ask
-- (David, 2026-12-03): "tag and merge tag is needed ... connected to the contact." Four new tags, filled per recipient from the
-- school's own records: {{child_name}}, {{belt}}, {{next_class}}, {{plan_name}}.
--   M1  hon.school_merge_values(org, school, person, as_of): the four values for one person (rules in the spec). Each is trimmed,
--       one line, at most 80 characters, or '' when there is nothing. Internal: no grant.
--   M2  hon.school_merge_fill(text, org, school, person): fills the four tags (whitespace inside the braces allowed) and leaves
--       everything else. Text without any of them is returned unchanged without reading anything.
--   M3  A BEFORE INSERT trigger on hon.communication_messages fills them for CAMPAIGN (school blasts) and AUTOMATION rows from
--       the row's own recipient_person_id, then caps content at 4,000 characters and the subject at 150. The existing blast and
--       automation renderers keep filling the old tags; no sending function is replaced.
--   M3b The same fill for automation tasks and staff notes (hon.work_items written by the 0423 engine principal for a run).
--   M4  The closed tag lists widen: blast text (hon.school_blast_text_ok), templates (hon.school_template_tags_ok) and
--       automation text (hon.automation_text). Nothing is narrowed, so every saved row stays valid.
--   M5  hon.read_school_contact_merge_values(subject, {personId}): for one-person sends, the four values for one contact of the
--       session school, behind the 0521 contacts actor (direct human, live people.read). Read only: nothing is written.
--   M6  The runtime gains EXECUTE on M5 only.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication)) THEN
    RAISE EXCEPTION 'Contact merge tags require a restricted runtime'; END IF;
  IF to_regprocedure('hon.require_school_contacts_actor(text)') IS NULL OR to_regprocedure('hon.school_blast_text_ok(jsonb,integer,integer)') IS NULL
    OR to_regprocedure('hon.school_template_tags_ok(text)') IS NULL OR to_regprocedure('hon.automation_text(jsonb,integer,integer,boolean)') IS NULL
    OR to_regclass('hon.student_curriculum_enrollments') IS NULL OR to_regclass('hon.class_bookings') IS NULL OR to_regclass('hon.automation_runs') IS NULL OR to_regclass('hon.work_items') IS NULL
    OR to_regclass('hon.membership_plan_selections') IS NULL OR to_regprocedure('hon.demo_data_is_demo(text,uuid)') IS NULL OR to_regclass('hon.school_contact_archives') IS NULL THEN
    RAISE EXCEPTION '0732 requires 0030, 0032, 0416, 0521, 0523, 0586 and 0621'; END IF;
END $$;

-- One line, trimmed, at most 80 characters.
CREATE FUNCTION hon.school_merge_clean(v text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT coalesce(left(btrim(regexp_replace(coalesce(v,''),'[\x00-\x1F\x7F{}]+',' ','g')),80),'')
$$;

-- M1
CREATE FUNCTION hon.school_merge_values(org uuid, school uuid, person uuid, as_of timestamptz)
RETURNS TABLE(child_name text, belt text, next_class text, plan_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE kids uuid[]; own_first text; names text[]; tz text; who uuid[];
BEGIN
  SELECT p.given_name INTO own_first FROM hon.people p WHERE p.id=person AND p.organization_id=org AND p.school_id=school;
  IF NOT FOUND THEN child_name:=''; belt:=''; next_class:=''; plan_name:=''; RETURN NEXT; RETURN; END IF;
  -- A guardian's children: STUDENT/DEPENDENT members of their families at this school, oldest family link first, not archived or demo.
  SELECT coalesce(array_agg(k.person_id ORDER BY k.linked,k.person_id),'{}') INTO kids FROM (
    SELECT s.person_id,min(s.created_at) AS linked
    FROM hon.family_members gm
    JOIN hon.family_members s ON s.family_id=gm.family_id AND s.organization_id=org AND s.school_id=school
      AND s.member_role IN ('STUDENT','DEPENDENT') AND s.person_id<>person
    WHERE gm.person_id=person AND gm.organization_id=org AND gm.school_id=school AND gm.member_role='GUARDIAN'
      AND NOT EXISTS(SELECT 1 FROM hon.school_contact_archives ar WHERE ar.person_id=s.person_id AND ar.organization_id=org AND ar.school_id=school AND ar.restored_at IS NULL)
      AND NOT hon.demo_data_is_demo('people',s.person_id)
    GROUP BY s.person_id) k;
  IF cardinality(kids)=0 THEN child_name:=hon.school_merge_clean(own_first);
  ELSE
    SELECT array_agg(n ORDER BY i) INTO names FROM (
      SELECT hon.school_merge_clean(p.given_name) AS n,i FROM unnest(kids[1:3]) WITH ORDINALITY u(id,i)
      JOIN hon.people p ON p.id=u.id AND p.organization_id=org AND p.school_id=school) x WHERE n<>'';
    names:=coalesce(names,'{}');
    child_name:=hon.school_merge_clean(CASE cardinality(names) WHEN 0 THEN '' WHEN 1 THEN names[1]
      ELSE array_to_string(names[1:cardinality(names)-1],', ')||' and '||names[cardinality(names)] END);
  END IF;
  -- The person first, then the children in order.
  who:=ARRAY[person]||kids;
  -- Belt: the current rank of an ACTIVE curriculum enrollment.
  SELECT hon.school_merge_clean(r.name) INTO belt
  FROM unnest(who) WITH ORDINALITY u(id,i)
  JOIN hon.student_profiles sp ON sp.person_id=u.id AND sp.organization_id=org AND sp.school_id=school
  JOIN hon.student_curriculum_enrollments e ON e.student_profile_id=sp.id AND e.organization_id=org AND e.school_id=school AND e.status='ACTIVE'
  JOIN hon.curriculum_ranks r ON r.id=e.current_rank_id AND r.organization_id=org AND r.school_id=school
  ORDER BY u.i,e.created_at DESC,e.id LIMIT 1;
  -- Plan: the plan of a current membership (started, not ended, not draft, cancelled or expired).
  SELECT hon.school_merge_clean(v.display_name) INTO plan_name
  FROM unnest(who) WITH ORDINALITY u(id,i)
  JOIN hon.memberships x ON x.participant_person_id=u.id AND x.organization_id=org AND x.school_id=school
    AND x.state NOT IN ('DRAFT','CANCELLED','EXPIRED') AND x.term_started_at IS NOT NULL AND x.term_started_at<=as_of
    AND (x.term_ends_at IS NULL OR x.term_ends_at>as_of)
  JOIN hon.membership_plan_selections s ON s.membership_id=x.id AND s.organization_id=org AND s.school_id=school
  JOIN hon.membership_plan_versions v ON v.plan_id=s.plan_id AND v.version=s.plan_version AND v.organization_id=org AND v.school_id=school
  ORDER BY u.i,x.term_started_at DESC,x.id LIMIT 1;
  -- Next class: a booked class that has not started; otherwise the next scheduled class of a current membership's program.
  SELECT sc.timezone INTO tz FROM hon.schools sc WHERE sc.id=school AND sc.organization_id=org;
  IF tz IS NULL OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name=tz) THEN tz:='UTC'; END IF;
  SELECT hon.school_merge_clean(left(btrim(c.name),40)||', '||to_char(c.starts_at AT TIME ZONE tz,'Dy Mon FMDD "at" FMHH12:MI AM')) INTO next_class
  FROM (
    SELECT cs.name,cs.starts_at FROM unnest(who) u(id)
    JOIN hon.student_profiles sp ON sp.person_id=u.id AND sp.organization_id=org AND sp.school_id=school
    JOIN hon.class_bookings b ON b.student_profile_id=sp.id AND b.organization_id=org AND b.school_id=school AND b.status IN ('BOOKED','WAITLISTED')
    JOIN hon.class_sessions cs ON cs.id=b.class_session_id AND cs.organization_id=org AND cs.school_id=school AND cs.status='SCHEDULED'
      AND cs.starts_at>as_of AND cs.starts_at<=as_of+interval '60 days'
    ORDER BY cs.starts_at,cs.id LIMIT 1) c;
  IF next_class IS NULL THEN
    SELECT hon.school_merge_clean(left(btrim(cs.name),40)||', '||to_char(cs.starts_at AT TIME ZONE tz,'Dy Mon FMDD "at" FMHH12:MI AM')) INTO next_class
    FROM hon.class_sessions cs
    WHERE cs.organization_id=org AND cs.school_id=school AND cs.status='SCHEDULED' AND cs.starts_at>as_of AND cs.starts_at<=as_of+interval '60 days'
      AND cs.program_id IN (SELECT v.program_id FROM unnest(who) u(id)
        JOIN hon.memberships x ON x.participant_person_id=u.id AND x.organization_id=org AND x.school_id=school
          AND x.state NOT IN ('DRAFT','CANCELLED','EXPIRED') AND x.term_started_at IS NOT NULL AND x.term_started_at<=as_of
          AND (x.term_ends_at IS NULL OR x.term_ends_at>as_of)
        JOIN hon.membership_plan_selections s ON s.membership_id=x.id AND s.organization_id=org AND s.school_id=school
        JOIN hon.membership_plan_versions v ON v.plan_id=s.plan_id AND v.version=s.plan_version AND v.organization_id=org AND v.school_id=school
        WHERE v.program_id IS NOT NULL)
    ORDER BY cs.starts_at,cs.id LIMIT 1;
  END IF;
  child_name:=coalesce(child_name,''); belt:=coalesce(belt,''); next_class:=coalesce(next_class,''); plan_name:=coalesce(plan_name,'');
  RETURN NEXT;
END $$;

-- M2
CREATE FUNCTION hon.school_merge_fill(p_text text, org uuid, school uuid, person uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v record;
BEGIN
  IF p_text IS NULL OR p_text !~ '\{\{[ \t\n]*(child_name|belt|next_class|plan_name)[ \t\n]*\}\}' THEN RETURN p_text; END IF;
  SELECT * INTO v FROM hon.school_merge_values(org,school,person,statement_timestamp());
  RETURN regexp_replace(regexp_replace(regexp_replace(regexp_replace(p_text,
    '\{\{[ \t\n]*child_name[ \t\n]*\}\}',replace(v.child_name,'\','\\'),'g'),
    '\{\{[ \t\n]*belt[ \t\n]*\}\}',replace(v.belt,'\','\\'),'g'),
    '\{\{[ \t\n]*next_class[ \t\n]*\}\}',replace(v.next_class,'\','\\'),'g'),
    '\{\{[ \t\n]*plan_name[ \t\n]*\}\}',replace(v.plan_name,'\','\\'),'g');
END $$;

-- M3
CREATE FUNCTION hon.communication_messages_fill_contact_tags() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE filled text;
BEGIN
  IF NEW.origin_kind IN ('CAMPAIGN','AUTOMATION') THEN
    filled:=hon.school_merge_fill(NEW.content,NEW.organization_id,NEW.school_id,NEW.recipient_person_id);
    -- A filled message never gets cut silently (a cut could break a link): too long refuses the send, as 0621 does.
    IF char_length(filled)>4000 THEN RAISE EXCEPTION 'BLAST_TEXT_TOO_LONG' USING ERRCODE='22023'; END IF;
    -- A message that was only empty tags keeps the words of its tags rather than going out blank.
    NEW.content:=CASE WHEN btrim(filled,E' \t\n\r')='' THEN btrim(regexp_replace(NEW.content,'[{}]','','g')) ELSE filled END;
    IF NEW.email_subject IS NOT NULL THEN
      filled:=hon.school_merge_fill(NEW.email_subject,NEW.organization_id,NEW.school_id,NEW.recipient_person_id);
      IF char_length(filled)>150 THEN RAISE EXCEPTION 'BLAST_TEXT_TOO_LONG' USING ERRCODE='22023'; END IF;
      NEW.email_subject:=filled;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER communication_messages_fill_contact_tags BEFORE INSERT ON hon.communication_messages
  FOR EACH ROW EXECUTE FUNCTION hon.communication_messages_fill_contact_tags();

-- M3b: automation tasks and staff notes (0423 CREATE_TASK / NOTIFY_STAFF write hon.work_items, created by the code-owned
-- automation principal with the run id as correlation id) get the same fill for the run's own contact.
CREATE FUNCTION hon.work_items_fill_contact_tags() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE who uuid;
BEGIN
  IF NEW.created_by_principal_id='00000000-0000-4000-8000-000000000368' AND NEW.correlation_id IS NOT NULL THEN
    SELECT r.person_id INTO who FROM hon.automation_runs r WHERE r.id=NEW.correlation_id AND r.organization_id=NEW.organization_id AND r.school_id=NEW.school_id;
    IF who IS NOT NULL THEN
      NEW.title:=left(coalesce(nullif(btrim(hon.school_merge_fill(NEW.title,NEW.organization_id,NEW.school_id,who)),''),NEW.title),120);
      NEW.description:=left(hon.school_merge_fill(NEW.description,NEW.organization_id,NEW.school_id,who),2000);
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER work_items_fill_contact_tags BEFORE INSERT ON hon.work_items
  FOR EACH ROW EXECUTE FUNCTION hon.work_items_fill_contact_tags();

-- M4: the closed lists widen (same shape as before, four more names).
CREATE OR REPLACE FUNCTION hon.school_blast_text_ok(v jsonb,p_min integer,p_max integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT coalesce(jsonb_typeof(v)='string' AND (v#>>'{}') !~ '^[ \t\n\r]' AND (v#>>'{}') !~ '[ \t\n\r]$'
    AND length(v#>>'{}') BETWEEN p_min AND p_max AND (v#>>'{}') !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'
    AND regexp_replace(v#>>'{}','\{\{(first_name|last_name|school_name|staff_name|child_name|belt|next_class|plan_name)\}\}','','g') !~ '(\{\{|\}\})',false)
$$;
CREATE OR REPLACE FUNCTION hon.school_template_tags_ok(v text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT NOT EXISTS (SELECT 1 FROM regexp_matches(coalesce(v,''),'\{\{([^{}]*)\}\}','g') m
    WHERE btrim(m[1],E' \t\n') NOT IN ('first_name','last_name','school_name','staff_name','child_name','belt','next_class','plan_name'))
$$;
CREATE OR REPLACE FUNCTION hon.automation_text(p jsonb,p_min integer,p_max integer,p_merge boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT p IS NOT NULL AND jsonb_typeof(p)='string' AND (p#>>'{}')=btrim(p#>>'{}')
    AND length(p#>>'{}') BETWEEN p_min AND p_max AND (p#>>'{}') !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'
    AND (CASE WHEN p_merge THEN regexp_replace(p#>>'{}','\{\{(first_name|school_name|program_name|trial_time|booking_link|staff_name|child_name|belt|next_class|plan_name)\}\}','','g')
         ELSE p#>>'{}' END) !~ '(\{\{|\}\})'
$$;

-- M5
CREATE FUNCTION hon.read_school_contact_merge_values(p_subject text, p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); pid uuid; v record;
  uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  PERFORM hon.require_school_contacts_actor(p_subject);
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_input) k WHERE k<>'personId')
    OR jsonb_typeof(p_input->'personId') IS DISTINCT FROM 'string' OR lower(p_input->>'personId') !~ uuid_re THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  pid:=(p_input->>'personId')::uuid;
  IF NOT EXISTS(SELECT 1 FROM hon.people WHERE id=pid AND organization_id=org AND school_id=school)
    OR EXISTS(SELECT 1 FROM hon.school_contact_archives ar WHERE ar.person_id=pid AND ar.organization_id=org AND ar.school_id=school AND ar.restored_at IS NULL) THEN
    RAISE EXCEPTION 'SCHOOL_CONTACT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT * INTO v FROM hon.school_merge_values(org,school,pid,statement_timestamp());
  RETURN jsonb_build_object('personId',pid,'values',jsonb_build_object('child_name',v.child_name,'belt',v.belt,'next_class',v.next_class,'plan_name',v.plan_name));
END $$;

-- M6
DO $$ DECLARE r text; f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['hon.school_merge_clean(text)','hon.school_merge_values(uuid,uuid,uuid,timestamptz)','hon.school_merge_fill(text,uuid,uuid,uuid)',
    'hon.communication_messages_fill_contact_tags()','hon.work_items_fill_contact_tags()','hon.read_school_contact_merge_values(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_contact_merge_values(text,jsonb) TO hon_runtime; END IF;
END $$;
COMMIT;
