BEGIN;

-- Merging one student into another (0805, reserved by the coordinator 2026-12-16). Owner (David, 2026-12-16 21:44Z): "make
-- both" (custom fields part 2 and student-into-student merge); on the decision card "How far should merging one student into
-- another go?" he chose "Move everything, money too" (21:47Z). Spec: docs/architecture/SCHOOL_STUDENT_MERGE.md.
--   S1  hon.school_student_merges: one private, never-changed row per student merge (both people and student records, who,
--       when, the counts) written inside the merge transaction, with that transaction's id.
--   S2  hon.student_merge_allows(table, old, new): true only inside the transaction that wrote an S1 row for that school, for
--       one of the listed tables, when the row's only changes are person or student record columns going from the merged
--       person/record to the kept one (plus its own version, +1 at most, and updated time). Each append-only guard on those
--       tables gains one line (like 0459): such an UPDATE is let through. Every other change is still refused by the
--       unchanged guard body.
--   S3  hon.school_contact_merge_plan / hon.merge_school_contacts (0523, 0794): when both people have a student record, the
--       merged student's memberships (with their money: invoices, payments and autopay hang off the membership and billing
--       account ids, which do not change), membership starts, attendance, bookings, planned absences, belt enrolments,
--       awards, assessments, testing interests, agreement signatures and links, card links, point-of-sale sales and tuition receipts, review
--       requests, calls, social conversations and attendance cards move to the kept student. What would collide stays
--       (same class session, same curriculum or program, same agreement version, same testing event), as do enrolments
--       tied to registration receipts, ClassPass passes and their bookings, and kiosk claims. A merged main (CANONICAL)
--       billing account becomes ADDITIONAL when the kept person already has one. The merged person's links to families the
--       kept person is already in are removed when nothing refers to them (otherwise they stay). The merged student record
--       is set ARCHIVED. Refused: SAME_PROGRAM_MEMBERSHIPS (both have a current membership in the same program at
--       overlapping times). Merges where the kept person is not a student are unchanged.
--   S4  S1 is private (forced RLS, no policy, no grant); S2 is runnable by the roles that can fire the patched guards.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication)) THEN
    RAISE EXCEPTION 'Student merge requires a restricted runtime'; END IF;
  IF to_regclass('hon.school_contact_duplicate_dismissals') IS NULL OR to_regprocedure('hon.demo_data_removal_allows(text,jsonb)') IS NULL
    OR to_regprocedure('hon.membership_program_group(uuid)') IS NULL OR to_regclass('hon.school_pay_card_links') IS NULL THEN
    RAISE EXCEPTION '0805 requires 0459, 0788 and 0794'; END IF;
END $$;

-- S1
CREATE TABLE hon.school_student_merges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  keep_person_id uuid NOT NULL,
  merged_person_id uuid NOT NULL,
  keep_profile_id uuid NOT NULL,
  merged_profile_id uuid NOT NULL,
  merged_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  xact text NOT NULL,
  moved jsonb NOT NULL,
  merged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (keep_person_id<>merged_person_id AND keep_profile_id<>merged_profile_id AND jsonb_typeof(moved)='object'),
  FOREIGN KEY (keep_person_id, organization_id, school_id) REFERENCES hon.people(id, organization_id, school_id) ON DELETE RESTRICT,
  FOREIGN KEY (merged_person_id, organization_id, school_id) REFERENCES hon.people(id, organization_id, school_id) ON DELETE RESTRICT,
  FOREIGN KEY (keep_profile_id, organization_id, school_id) REFERENCES hon.student_profiles(id, organization_id, school_id) ON DELETE RESTRICT,
  FOREIGN KEY (merged_profile_id, organization_id, school_id) REFERENCES hon.student_profiles(id, organization_id, school_id) ON DELETE RESTRICT
);
CREATE INDEX school_student_merges_xact ON hon.school_student_merges (xact);
CREATE INDEX school_student_merges_school ON hon.school_student_merges (organization_id, school_id, merged_at);
ALTER TABLE hon.school_student_merges ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_student_merges FORCE ROW LEVEL SECURITY;
CREATE FUNCTION hon.guard_school_student_merge() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog, hon AS $$
BEGIN RAISE EXCEPTION 'School student merges are never changed or removed' USING ERRCODE='55000'; END $$;
CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.school_student_merges FOR EACH ROW EXECUTE FUNCTION hon.guard_school_student_merge();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.school_student_merges FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_school_student_merge();

-- S2
CREATE FUNCTION hon.student_merge_allows(p_table text, o jsonb, n jsonb) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog, hon AS $$
  SELECT coalesce(pg_current_xact_id_if_assigned() IS NOT NULL AND jsonb_typeof(o)='object' AND jsonb_typeof(n)='object'
    AND p_table = ANY(ARRAY['memberships','person_membership_starts','attendance_records','attendance_check_ins','imported_attendance_history',
      'class_bookings','student_curriculum_enrollments','achievement_awards','instructor_assessments','testing_registration_interests',
      'membership_agreement_signatures','membership_agreement_links','school_pay_card_links','pos_sales','pos_tuition_payments','school_review_requests',
      'school_calls','school_social_conversations','attendance_cards'])
    AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(o) k)=(SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(n) k)
    AND (NOT (o ? 'version') OR (n->>'version')::bigint IN ((o->>'version')::bigint,(o->>'version')::bigint+1))
    AND EXISTS(SELECT 1 FROM hon.school_student_merges s
      WHERE s.xact=pg_current_xact_id_if_assigned()::text AND s.organization_id::text=o->>'organization_id' AND s.school_id::text=o->>'school_id'
        AND EXISTS(SELECT 1 FROM jsonb_each(n) e WHERE e.key NOT IN ('version','updated_at') AND e.value IS DISTINCT FROM o->e.key)
        AND NOT EXISTS(SELECT 1 FROM jsonb_each(n) e WHERE e.key NOT IN ('version','updated_at') AND e.value IS DISTINCT FROM o->e.key
          AND NOT ((o->>e.key=s.merged_person_id::text AND n->>e.key=s.keep_person_id::text)
            OR (o->>e.key=s.merged_profile_id::text AND n->>e.key=s.keep_profile_id::text)))),false)
$$;

-- S2: the append-only guards of those tables let exactly such an UPDATE through. The original body is kept byte for byte around
-- the one added line (after BEGIN, or after 0459's removal line); every function is checked to have one top-level BEGIN.
DO $$ DECLARE f regprocedure; src text; def text; pos integer; patched text; n integer:=0;
  bypass text:=E'  IF TG_OP=''UPDATE'' AND hon.student_merge_allows(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RETURN NEW; END IF; -- 0805 student merge\n';
  demo text:=E'\n  IF TG_OP=''DELETE'' AND hon.demo_data_removal_allows(TG_TABLE_NAME,to_jsonb(OLD)) THEN RETURN OLD; END IF; -- 0459 demo data removal\n';
BEGIN
  FOREACH f IN ARRAY ARRAY['hon.guard_membership_state_transition()','hon.guard_person_membership_start()','hon.snapshot_attendance_credit()',
    'hon.guard_attendance_card()','hon.guard_history_import()','hon.guard_classpass_booking()','hon.guard_curriculum_enrollment_identity()',
    'hon.guard_enrollment_program_identity()','hon.verify_curriculum_enrollment_evidence()','hon.guard_achievement_history()',
    'hon.guard_teaching_studio_history()','hon.guard_testing_registration_interest()','hon.guard_membership_agreement()',
    'hon.guard_membership_agreement_link()','hon.guard_school_pay_card_link()','hon.guard_pos_evidence()','hon.guard_school_review_requests()',
    'hon.guard_school_call()','hon.guard_school_social_inbox()','hon.guard_pos_tuition_payment()']::regprocedure[] LOOP
    SELECT p.prosrc INTO src FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=f AND l.lanname='plpgsql' AND p.prorettype='trigger'::regtype;
    IF src IS NULL OR (SELECT count(*) FROM regexp_matches(src,'\mBEGIN\M','gi'))<>1 OR position('$function$' IN src)>0
      OR position('student_merge_allows' IN src)>0 THEN
      RAISE EXCEPTION '0805 cannot patch guard %',f; END IF;
    pos:=regexp_instr(src,'\mBEGIN\M',1,1,1,'i');
    -- Right after BEGIN, or right after 0459's removal line where a guard has it (0459's line stays first after BEGIN).
    IF substr(src,pos,length(demo))=demo THEN patched:=substr(src,1,pos-1+length(demo))||bypass||substr(src,pos+length(demo));
    ELSE patched:=substr(src,1,pos-1)||E'\n'||bypass||substr(src,pos); END IF;
    def:=pg_get_functiondef(f);
    IF position('$function$'||src||'$function$' IN def)=0 THEN RAISE EXCEPTION '0805 cannot patch guard %',f; END IF;
    EXECUTE replace(def,'$function$'||src||'$function$','$function$'||patched||'$function$');
    n:=n+1;
  END LOOP;
  IF n<>20 THEN RAISE EXCEPTION '0805 patched % guards, expected 20',n; END IF;
END $$;

-- S3: what moves when both people are students. Each list is read once, before anything moves, so a move never changes
-- what counts as a clash for the next table.
CREATE FUNCTION hon.school_student_merge_rows(org uuid, school uuid, keep uuid, mrg uuid, kp uuid, mp uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, hon AS $$
  WITH free_sessions AS (
    -- A class session moves when the kept student has no attendance or booking in it and the merged one's booking there is not a ClassPass one.
    SELECT DISTINCT x.class_session_id FROM (
      SELECT r.class_session_id FROM hon.attendance_records r WHERE r.organization_id=org AND r.school_id=school AND r.student_profile_id=mp
      UNION SELECT b.class_session_id FROM hon.class_bookings b WHERE b.organization_id=org AND b.school_id=school AND b.student_profile_id=mp
      UNION SELECT c.class_session_id FROM hon.attendance_check_ins c WHERE c.organization_id=org AND c.school_id=school AND c.student_profile_id=mp
        AND c.class_session_id IS NOT NULL) x
    WHERE NOT EXISTS(SELECT 1 FROM hon.attendance_records r WHERE r.organization_id=org AND r.school_id=school AND r.student_profile_id=kp AND r.class_session_id=x.class_session_id)
      AND NOT EXISTS(SELECT 1 FROM hon.class_bookings b WHERE b.organization_id=org AND b.school_id=school AND b.student_profile_id=kp AND b.class_session_id=x.class_session_id)
      AND NOT EXISTS(SELECT 1 FROM hon.class_bookings b WHERE b.organization_id=org AND b.school_id=school AND b.student_profile_id=mp AND b.class_session_id=x.class_session_id
        AND b.classpass_id IS NOT NULL)
  )
  SELECT jsonb_build_object(
    'memberships', coalesce((SELECT jsonb_agg(m.id) FROM hon.memberships m WHERE m.organization_id=org AND m.school_id=school AND m.participant_person_id=mrg),'[]'),
    'starts', coalesce((SELECT jsonb_agg(s.membership_id) FROM hon.person_membership_starts s WHERE s.organization_id=org AND s.school_id=school
      AND mrg IN (s.person_id,s.payer_person_id)),'[]'),
    'attendance', coalesce((SELECT jsonb_agg(r.id) FROM hon.attendance_records r WHERE r.organization_id=org AND r.school_id=school AND r.student_profile_id=mp
      AND r.class_session_id IN (SELECT class_session_id FROM free_sessions)),'[]'),
    'checkIns', coalesce((SELECT jsonb_agg(c.id) FROM hon.attendance_check_ins c WHERE c.organization_id=org AND c.school_id=school AND c.student_profile_id=mp
      AND (c.class_session_id IS NULL OR c.class_session_id IN (SELECT class_session_id FROM free_sessions))),'[]'),
    'imported', coalesce((SELECT jsonb_agg(h.id) FROM hon.imported_attendance_history h WHERE h.organization_id=org AND h.school_id=school AND h.student_profile_id=mp),'[]'),
    'bookings', coalesce((SELECT jsonb_agg(b.id) FROM hon.class_bookings b WHERE b.organization_id=org AND b.school_id=school AND b.student_profile_id=mp
      AND b.classpass_id IS NULL AND b.class_session_id IN (SELECT class_session_id FROM free_sessions)),'[]'),
    -- A planned absence names its family: it moves when that family is the kept student's own, with the kept person a STUDENT member.
    'absences', coalesce((SELECT jsonb_agg(a.id) FROM hon.planned_absence_requests a WHERE a.organization_id=org AND a.school_id=school AND a.student_profile_id=mp
      AND EXISTS(SELECT 1 FROM hon.student_profiles k JOIN hon.family_members fm ON fm.family_id=k.primary_family_id AND fm.person_id=k.person_id
        AND fm.member_role='STUDENT' WHERE k.id=kp AND k.primary_family_id=a.family_id)),'[]'),
    'enrollments', coalesce((SELECT jsonb_agg(e.id) FROM hon.student_curriculum_enrollments e WHERE e.organization_id=org AND e.school_id=school AND e.student_profile_id=mp
      AND NOT EXISTS(SELECT 1 FROM hon.student_curriculum_enrollments k WHERE k.student_profile_id=kp AND (k.curriculum_id=e.curriculum_id OR k.program_id=e.program_id))
      AND NOT EXISTS(SELECT 1 FROM hon.student_registration_receipts r WHERE r.enrollment_id=e.id)
      AND NOT EXISTS(SELECT 1 FROM hon.guardian_child_registration_receipts r WHERE r.enrollment_id=e.id)),'[]'),
    'awards', coalesce((SELECT jsonb_agg(a.id) FROM hon.achievement_awards a WHERE a.organization_id=org AND a.school_id=school AND a.student_profile_id=mp),'[]'),
    'assessments', coalesce((SELECT jsonb_agg(a.id) FROM hon.instructor_assessments a WHERE a.organization_id=org AND a.school_id=school AND a.student_profile_id=mp),'[]'),
    'testing', coalesce((SELECT jsonb_agg(t.id) FROM hon.testing_registration_interests t WHERE t.organization_id=org AND t.school_id=school AND t.student_profile_id=mp
      AND NOT EXISTS(SELECT 1 FROM hon.testing_registration_interests k WHERE k.student_profile_id=kp AND k.testing_event_id=t.testing_event_id)),'[]'),
    'signatures', coalesce((SELECT jsonb_agg(s.id) FROM hon.membership_agreement_signatures s WHERE s.organization_id=org AND s.school_id=school AND s.student_profile_id=mp
      AND NOT EXISTS(SELECT 1 FROM hon.membership_agreement_signatures k WHERE k.student_profile_id=kp AND k.version_id=s.version_id)),'[]'),
    'agreementLinks', coalesce((SELECT jsonb_agg(l.id) FROM hon.membership_agreement_links l WHERE l.organization_id=org AND l.school_id=school AND l.recipient_person_id=mrg),'[]'),
    'cardLinks', coalesce((SELECT jsonb_agg(l.id) FROM hon.school_pay_card_links l WHERE l.organization_id=org AND l.school_id=school AND l.recipient_person_id=mrg),'[]'),
    'sales', coalesce((SELECT jsonb_agg(s.id) FROM hon.pos_sales s WHERE s.organization_id=org AND s.school_id=school AND s.person_id=mrg),'[]'),
    'tuitionReceipts', coalesce((SELECT jsonb_agg(t.id) FROM hon.pos_tuition_payments t WHERE t.organization_id=org AND t.school_id=school AND t.person_id=mrg),'[]'),
    'reviews', coalesce((SELECT jsonb_agg(r.id) FROM hon.school_review_requests r WHERE r.organization_id=org AND r.school_id=school
      AND (r.recipient_person_id=mrg OR r.student_profile_id=mp)),'[]'),
    'calls', coalesce((SELECT jsonb_agg(c.id) FROM hon.school_calls c WHERE c.organization_id=org AND c.school_id=school AND c.person_id=mrg),'[]'),
    'social', coalesce((SELECT jsonb_agg(c.id) FROM hon.school_social_conversations c WHERE c.organization_id=org AND c.school_id=school AND c.linked_person_id=mrg),'[]'),
    'cards', coalesce((SELECT jsonb_agg(c.id) FROM hon.attendance_cards c WHERE c.organization_id=org AND c.school_id=school AND c.student_profile_id=mp),'[]'),
    -- Stays with the merged record: everything of its student record not listed above.
    'stays', (SELECT count(*) FROM hon.attendance_records r WHERE r.organization_id=org AND r.school_id=school AND r.student_profile_id=mp
        AND r.class_session_id NOT IN (SELECT class_session_id FROM free_sessions))
      + (SELECT count(*) FROM hon.class_bookings b WHERE b.organization_id=org AND b.school_id=school AND b.student_profile_id=mp
        AND (b.classpass_id IS NOT NULL OR b.class_session_id NOT IN (SELECT class_session_id FROM free_sessions)))
      + (SELECT count(*) FROM hon.planned_absence_requests a WHERE a.organization_id=org AND a.school_id=school AND a.student_profile_id=mp
        AND NOT EXISTS(SELECT 1 FROM hon.student_profiles k JOIN hon.family_members fm ON fm.family_id=k.primary_family_id AND fm.person_id=k.person_id
          AND fm.member_role='STUDENT' WHERE k.id=kp AND k.primary_family_id=a.family_id))
      + (SELECT count(*) FROM hon.student_curriculum_enrollments e WHERE e.organization_id=org AND e.school_id=school AND e.student_profile_id=mp
        AND (EXISTS(SELECT 1 FROM hon.student_curriculum_enrollments k WHERE k.student_profile_id=kp AND (k.curriculum_id=e.curriculum_id OR k.program_id=e.program_id))
          OR EXISTS(SELECT 1 FROM hon.student_registration_receipts r WHERE r.enrollment_id=e.id)
          OR EXISTS(SELECT 1 FROM hon.guardian_child_registration_receipts r WHERE r.enrollment_id=e.id)))
      + (SELECT count(*) FROM hon.testing_registration_interests t WHERE t.organization_id=org AND t.school_id=school AND t.student_profile_id=mp
        AND EXISTS(SELECT 1 FROM hon.testing_registration_interests k WHERE k.student_profile_id=kp AND k.testing_event_id=t.testing_event_id))
      + (SELECT count(*) FROM hon.membership_agreement_signatures s WHERE s.organization_id=org AND s.school_id=school AND s.student_profile_id=mp
        AND EXISTS(SELECT 1 FROM hon.membership_agreement_signatures k WHERE k.student_profile_id=kp AND k.version_id=s.version_id))
      + (SELECT count(*) FROM hon.kiosk_claims c WHERE c.organization_id=org AND c.school_id=school AND c.student_profile_id=mp)
      + (SELECT count(*) FROM hon.classpass_passes p WHERE p.organization_id=org AND p.school_id=school AND p.student_profile_id=mp))
$$;

CREATE OR REPLACE FUNCTION hon.school_contact_merge_plan(org uuid, school uuid, keep uuid, mrg uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE kp uuid; mp uuid; students boolean; r jsonb; blockers text[];
BEGIN
  SELECT s.id INTO kp FROM hon.student_profiles s WHERE s.organization_id=org AND s.school_id=school AND s.person_id=keep;
  SELECT s.id INTO mp FROM hon.student_profiles s WHERE s.organization_id=org AND s.school_id=school AND s.person_id=mrg;
  -- 0805: both people are students, so the merged student's record moves onto the kept one.
  students:=kp IS NOT NULL AND mp IS NOT NULL AND keep<>mrg;
  IF students THEN r:=hon.school_student_merge_rows(org,school,keep,mrg,kp,mp); END IF;
  blockers:=array_remove(ARRAY[
    CASE WHEN keep=mrg THEN 'SAME_PERSON' END,
    -- Sample-data people (0459) never take part in a merge: their rows are removed with the sample data, and 0459 only
    -- refuses INSERTs that point at them, so moving real messages, leads, notes or tasks onto one would send or lose them.
    CASE WHEN hon.demo_data_is_demo('people',keep) OR hon.demo_data_is_demo('people',mrg) THEN 'DEMO_CONTACT' END,
    CASE WHEN EXISTS(SELECT 1 FROM hon.school_contact_archives a WHERE a.person_id IN (keep,mrg) AND a.organization_id=org AND a.school_id=school AND a.restored_at IS NULL)
      THEN 'CONTACT_ARCHIVED' END,
    CASE WHEN NOT students AND mp IS NOT NULL THEN 'MERGED_HAS_STUDENT_RECORD' END,
    CASE WHEN NOT students AND EXISTS(SELECT 1 FROM hon.memberships x WHERE x.organization_id=org AND x.school_id=school AND x.participant_person_id=mrg) THEN 'MERGED_HAS_MEMBERSHIPS' END,
    CASE WHEN NOT students AND (EXISTS(SELECT 1 FROM hon.crm_lead_registration_conversions c WHERE c.organization_id=org AND c.school_id=school AND c.original_contact_person_id=mrg)
      OR EXISTS(SELECT 1 FROM hon.guardian_child_registration_receipts g WHERE g.organization_id=org AND g.school_id=school AND mrg IN (g.guardian_person_id,g.child_person_id))
      OR EXISTS(SELECT 1 FROM hon.crm_guardian_child_enrolled_children e WHERE e.organization_id=org AND e.school_id=school AND mrg IN (e.guardian_person_id,e.child_person_id))
      OR EXISTS(SELECT 1 FROM hon.crm_guardian_child_payer_designations d WHERE d.organization_id=org AND d.school_id=school AND d.guardian_person_id=mrg)
      OR EXISTS(SELECT 1 FROM hon.student_import_rows s WHERE s.organization_id=org AND s.school_id=school AND mrg IN (s.guardian_person_id,s.student_person_id))
      OR EXISTS(SELECT 1 FROM hon.billing_import_rows b WHERE b.organization_id=org AND b.school_id=school AND b.payer_person_id=mrg))
      THEN 'MERGED_HAS_REGISTRATION_HISTORY' END,
    CASE WHEN NOT students AND EXISTS(SELECT 1 FROM hon.family_members m JOIN hon.family_members k ON k.family_id=m.family_id AND k.person_id=keep
      WHERE m.organization_id=org AND m.school_id=school AND m.person_id=mrg) THEN 'BOTH_IN_SAME_FAMILY' END,
    CASE WHEN NOT students AND EXISTS(SELECT 1 FROM hon.billing_accounts b WHERE b.organization_id=org AND b.school_id=school AND b.responsible_person_id=mrg AND b.account_classification='CANONICAL')
      AND EXISTS(SELECT 1 FROM hon.billing_accounts b WHERE b.organization_id=org AND b.school_id=school AND b.responsible_person_id=keep AND b.account_classification='CANONICAL')
      THEN 'BOTH_HAVE_BILLING_ACCOUNTS' END,
    -- 0805: what the one-membership-per-program check (guard_person_membership_overlap) would refuse once both are one
    -- person's: two current memberships in the same program at overlapping times, one of them started from a plan. Staff end one first.
    CASE WHEN students AND EXISTS(SELECT 1 FROM hon.memberships x JOIN hon.memberships y ON y.organization_id=x.organization_id AND y.school_id=x.school_id
        AND y.participant_person_id=keep AND y.state IN ('ACTIVE','FROZEN','CANCELLATION_PENDING')
        AND hon.membership_program_group(y.id) IS NOT DISTINCT FROM hon.membership_program_group(x.id)
        AND tstzrange(coalesce(y.term_started_at,'-infinity'),coalesce(y.term_ends_at,'infinity'),'[)')
          && tstzrange(coalesce(x.term_started_at,'-infinity'),coalesce(x.term_ends_at,'infinity'),'[)')
        AND EXISTS(SELECT 1 FROM hon.person_membership_starts s WHERE s.membership_id IN (x.id,y.id))
      WHERE x.organization_id=org AND x.school_id=school AND x.participant_person_id=mrg AND x.state IN ('ACTIVE','FROZEN','CANCELLATION_PENDING'))
      THEN 'SAME_PROGRAM_MEMBERSHIPS' END,
    -- Both answered differently on one channel (say B replied STOP, A opted in): staff settle it on A first, so a merge never
    -- drops an opt-out behind the archived record while the conversation moves to A.
    CASE WHEN EXISTS(SELECT 1 FROM hon.communication_consents c JOIN hon.communication_consents k ON k.organization_id=c.organization_id
        AND k.school_id=c.school_id AND k.person_id=keep AND k.channel=c.channel AND k.status<>c.status
      WHERE c.organization_id=org AND c.school_id=school AND c.person_id=mrg) THEN 'CONSENT_CONFLICT' END], NULL);
  RETURN jsonb_build_object(
    'blockers', to_jsonb(blockers),
    'moves', jsonb_build_object(
      'leads', (SELECT count(*) FROM hon.crm_leads l WHERE l.organization_id=org AND l.school_id=school AND l.primary_person_id=mrg),
      -- 0805: a student merge leaves the merged person's links to families the kept person is already in.
      'familyLinks', (SELECT count(*) FROM hon.family_members m WHERE m.organization_id=org AND m.school_id=school AND m.person_id=mrg
        AND NOT EXISTS(SELECT 1 FROM hon.family_members k WHERE k.family_id=m.family_id AND k.person_id=keep)),
      'billingAccounts', (SELECT count(*) FROM hon.billing_accounts b WHERE b.organization_id=org AND b.school_id=school AND b.responsible_person_id=mrg),
      'consents', (SELECT count(*) FROM hon.communication_consents c WHERE c.organization_id=org AND c.school_id=school AND c.person_id=mrg
        AND NOT EXISTS(SELECT 1 FROM hon.communication_consents k WHERE k.person_id=keep AND k.channel=c.channel)),
      'conversations', (SELECT count(*) FROM hon.school_conversations v WHERE v.organization_id=org AND v.school_id=school AND v.person_id=mrg),
      -- 0794 D3: messages, notes and tasks move; tags and contact field values A lacks are copied.
      'messages', (SELECT count(*) FROM hon.communication_messages m WHERE m.organization_id=org AND m.school_id=school AND m.recipient_person_id=mrg),
      'notes', (SELECT count(*) FROM hon.contact_notes n WHERE n.organization_id=org AND n.school_id=school AND n.person_id=mrg),
      'tasks', (SELECT count(*) FROM hon.contact_tasks t WHERE t.organization_id=org AND t.school_id=school AND t.person_id=mrg),
      'tags', least((SELECT count(*) FROM hon.contact_tags t WHERE t.organization_id=org AND t.school_id=school AND t.person_id=mrg
          AND NOT EXISTS(SELECT 1 FROM hon.contact_tags x WHERE x.organization_id=org AND x.school_id=school AND x.person_id=keep AND x.tag_key=t.tag_key)),
        greatest(0,20-(SELECT count(*) FROM hon.contact_tags x WHERE x.organization_id=org AND x.school_id=school AND x.person_id=keep))),
      'fieldValues', (SELECT count(*) FROM hon.school_contact_field_values v WHERE v.organization_id=org AND v.school_id=school AND v.person_id=mrg
        AND NOT EXISTS(SELECT 1 FROM hon.school_contact_field_values x WHERE x.person_id=keep AND x.field_id=v.field_id)),
      -- 0805: the merged student's record (0 unless both are students).
      'memberships', coalesce(jsonb_array_length(r->'memberships'),0),
      'attendance', coalesce(jsonb_array_length(r->'attendance')+jsonb_array_length(r->'checkIns')+jsonb_array_length(r->'imported'),0),
      'classes', coalesce(jsonb_array_length(r->'bookings')+jsonb_array_length(r->'absences'),0),
      'belts', coalesce(jsonb_array_length(r->'enrollments')+jsonb_array_length(r->'awards')+jsonb_array_length(r->'assessments')+jsonb_array_length(r->'testing'),0),
      'agreements', coalesce(jsonb_array_length(r->'signatures')+jsonb_array_length(r->'agreementLinks')+jsonb_array_length(r->'cardLinks'),0),
      'activity', coalesce(jsonb_array_length(r->'sales')+jsonb_array_length(r->'tuitionReceipts')+jsonb_array_length(r->'reviews')+jsonb_array_length(r->'calls')+jsonb_array_length(r->'social')
        +jsonb_array_length(r->'cards'),0)),
    'stays', jsonb_build_object(
      'consents', (SELECT count(*) FROM hon.communication_consents c WHERE c.organization_id=org AND c.school_id=school AND c.person_id=mrg
        AND EXISTS(SELECT 1 FROM hon.communication_consents k WHERE k.person_id=keep AND k.channel=c.channel)),
      'studentHistory', coalesce((r->>'stays')::integer,0)));
END $$;

CREATE OR REPLACE FUNCTION hon.merge_school_contacts(p_subject text, p_input jsonb, key text, request uuid, correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior jsonb; keep uuid; mrg uuid;
  kv integer; mv integer; k hon.people; m hon.people; plan jsonb; a hon.school_contact_archives; result jsonb; ids jsonb; now_at timestamptz:=clock_timestamp();
  uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  kp uuid; mp uuid; srows jsonb; sm uuid;
BEGIN
  IF jsonb_typeof(p_input) IS DISTINCT FROM 'object'
    OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p_input) x) IS DISTINCT FROM ARRAY['keepPersonId','keepVersion','mergePersonId','mergeVersion','planHash']
    OR jsonb_typeof(p_input->'keepPersonId') IS DISTINCT FROM 'string' OR p_input->>'keepPersonId' !~ uuid_re
    OR jsonb_typeof(p_input->'mergePersonId') IS DISTINCT FROM 'string' OR p_input->>'mergePersonId' !~ uuid_re
    OR jsonb_typeof(p_input->'keepVersion') IS DISTINCT FROM 'number' OR p_input->>'keepVersion' !~ '^[1-9][0-9]{0,8}$'
    OR jsonb_typeof(p_input->'mergeVersion') IS DISTINCT FROM 'number' OR p_input->>'mergeVersion' !~ '^[1-9][0-9]{0,8}$'
    OR jsonb_typeof(p_input->'planHash') IS DISTINCT FROM 'string' OR p_input->>'planHash' !~ '^[0-9a-f]{64}$'
    OR NOT hon.membership_command_args_ok(p_subject,key,request,correlation) OR key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  keep:=(p_input->>'keepPersonId')::uuid; mrg:=(p_input->>'mergePersonId')::uuid;
  kv:=(p_input->>'keepVersion')::integer; mv:=(p_input->>'mergeVersion')::integer;
  actor:=hon.require_school_contact_admin(p_subject,'people.merge');
  prior:=hon.school_contact_admin_begin(actor,key,encode(sha256(convert_to('school_contact.merge:'||keep||':'||kv||':'||mrg||':'||mv||':'||(p_input->>'planHash'),'UTF8')),'hex'));
  IF prior IS NOT NULL THEN
    IF hon.require_school_contact_admin(p_subject,'people.merge') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CONTACT_ADMIN_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('receipt',prior,'replayed',true);
  END IF;
  -- Consent rows of both people are locked first, so an opt-out written mid-merge cannot slip past CONSENT_CONFLICT, and a STOP that
  -- holds one person's consent row and then adds the other's (KEY SHARE on people) finishes before the people locks below instead of deadlocking.
  PERFORM 1 FROM hon.communication_consents c WHERE c.organization_id=org AND c.school_id=school AND c.person_id IN (keep,mrg) ORDER BY c.id FOR UPDATE;
  -- Both people locked in id order, then a per-school lock so two merges never interleave their moves.
  PERFORM 1 FROM hon.people x WHERE x.id IN (keep,mrg) AND x.organization_id=org AND x.school_id=school ORDER BY x.id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.school_contact_merge:'||school::text,0));
  -- 0805: both student records (if any) locked in id order, and each student's membership lock (the one-membership-per-program check's) taken.
  PERFORM 1 FROM hon.student_profiles s WHERE s.person_id IN (keep,mrg) AND s.organization_id=org AND s.school_id=school ORDER BY s.id FOR UPDATE;
  SELECT * INTO k FROM hon.people x WHERE x.id=keep AND x.organization_id=org AND x.school_id=school;
  SELECT * INTO m FROM hon.people x WHERE x.id=mrg AND x.organization_id=org AND x.school_id=school;
  IF k.id IS NULL OR m.id IS NULL THEN RAISE EXCEPTION 'SCHOOL_CONTACT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF k.version<>kv OR m.version<>mv THEN RAISE EXCEPTION 'SCHOOL_CONTACT_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  SELECT s.id INTO kp FROM hon.student_profiles s WHERE s.organization_id=org AND s.school_id=school AND s.person_id=keep;
  SELECT s.id INTO mp FROM hon.student_profiles s WHERE s.organization_id=org AND s.school_id=school AND s.person_id=mrg;
  IF kp IS NOT NULL AND mp IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('hon.membership_one_per_program:'||org||':'||school||':'||least(keep,mrg),0));
    PERFORM pg_advisory_xact_lock(hashtextextended('hon.membership_one_per_program:'||org||':'||school||':'||greatest(keep,mrg),0));
  END IF;
  plan:=hon.school_contact_merge_plan(org,school,keep,mrg);
  IF jsonb_array_length(plan->'blockers')>0 THEN RAISE EXCEPTION 'SCHOOL_CONTACT_BLOCKED' USING ERRCODE='55000', HINT=(plan->'blockers')::text; END IF;
  IF encode(sha256(convert_to(plan::text,'UTF8')),'hex')<>p_input->>'planHash' THEN RAISE EXCEPTION 'SCHOOL_CONTACT_PREVIEW_STALE' USING ERRCODE='40001'; END IF;

  IF kp IS NOT NULL AND mp IS NOT NULL THEN
    -- 0805 S3: the lists are read before anything moves; the merge record opens the guards for this transaction only.
    srows:=hon.school_student_merge_rows(org,school,keep,mrg,kp,mp);
    INSERT INTO hon.school_student_merges(organization_id,school_id,keep_person_id,merged_person_id,keep_profile_id,merged_profile_id,merged_by_principal_id,xact,moved)
      VALUES(org,school,keep,mrg,kp,mp,actor,pg_current_xact_id()::text,(plan->'moves')||jsonb_build_object('studentHistoryStays',plan->'stays'->'studentHistory'))
      RETURNING id INTO sm;
    -- The merged person's links to families the kept person is already in go when nothing refers to them; the rest stay.
    DELETE FROM hon.family_members f WHERE f.organization_id=org AND f.school_id=school AND f.person_id=mrg
      AND EXISTS(SELECT 1 FROM hon.family_members x WHERE x.family_id=f.family_id AND x.person_id=keep)
      AND NOT EXISTS(SELECT 1 FROM hon.guardian_child_registration_receipts g WHERE f.id IN (g.guardian_member_id,g.child_member_id))
      AND NOT EXISTS(SELECT 1 FROM hon.crm_guardian_child_enrolled_children e WHERE e.child_member_id=f.id)
      AND NOT EXISTS(SELECT 1 FROM hon.crm_guardian_child_payer_designations d WHERE d.guardian_member_id=f.id);
    -- One main billing account per payer: the merged one becomes an additional account of the kept person.
    IF EXISTS(SELECT 1 FROM hon.billing_accounts b WHERE b.organization_id=org AND b.school_id=school AND b.responsible_person_id=keep AND b.account_classification='CANONICAL') THEN
      UPDATE hon.billing_accounts SET account_classification='ADDITIONAL',version=version+1
        WHERE organization_id=org AND school_id=school AND responsible_person_id=mrg AND account_classification='CANONICAL';
    END IF;
  END IF;

  UPDATE hon.crm_leads SET primary_person_id=keep,version=version+1,updated_at=now_at WHERE organization_id=org AND school_id=school AND primary_person_id=mrg;
  UPDATE hon.family_members f SET person_id=keep WHERE f.organization_id=org AND f.school_id=school AND f.person_id=mrg
    AND NOT EXISTS(SELECT 1 FROM hon.family_members x WHERE x.family_id=f.family_id AND x.person_id=keep);
  UPDATE hon.billing_accounts SET responsible_person_id=keep,version=version+1 WHERE organization_id=org AND school_id=school AND responsible_person_id=mrg;
  UPDATE hon.communication_consents c SET person_id=keep,version=c.version+1,updated_at=now_at,updated_by_principal_id=actor
    WHERE c.organization_id=org AND c.school_id=school AND c.person_id=mrg
      AND NOT EXISTS(SELECT 1 FROM hon.communication_consents x WHERE x.person_id=keep AND x.channel=c.channel);
  UPDATE hon.school_conversations SET person_id=keep,version=version+1,updated_at=now_at WHERE organization_id=org AND school_id=school AND person_id=mrg;
  -- 0794 D3: messages, notes and tasks move to A; tags (up to A's 20) and contact field values A lacks are copied, B keeps its own.
  UPDATE hon.communication_messages SET recipient_person_id=keep,version=version+1,updated_at=now_at WHERE organization_id=org AND school_id=school AND recipient_person_id=mrg;
  UPDATE hon.contact_notes SET person_id=keep,version=version+1,updated_at=now_at WHERE organization_id=org AND school_id=school AND person_id=mrg;
  UPDATE hon.contact_tasks SET person_id=keep,version=version+1,updated_at=now_at WHERE organization_id=org AND school_id=school AND person_id=mrg;
  WITH added AS (
    INSERT INTO hon.contact_tags(organization_id,school_id,person_id,tag,tag_key,added_by_principal_id,added_source)
    SELECT org,school,keep,t.tag,t.tag_key,actor,'HUMAN_UI' FROM hon.contact_tags t
    WHERE t.organization_id=org AND t.school_id=school AND t.person_id=mrg
      AND NOT EXISTS(SELECT 1 FROM hon.contact_tags x WHERE x.organization_id=org AND x.school_id=school AND x.person_id=keep AND x.tag_key=t.tag_key)
    ORDER BY t.tag_key LIMIT (plan->'moves'->>'tags')::integer
    RETURNING tag,tag_key)
  INSERT INTO hon.contact_tag_events(organization_id,school_id,person_id,kind,tag,tag_key,actor_principal_id,source,request_id)
    SELECT org,school,keep,'ADDED',ad.tag,ad.tag_key,actor,'HUMAN_UI',request FROM added ad;
  INSERT INTO hon.school_contact_field_values(organization_id,school_id,person_id,field_id,value,updated_by_principal_id)
    SELECT org,school,keep,v.field_id,v.value,actor FROM hon.school_contact_field_values v
    WHERE v.organization_id=org AND v.school_id=school AND v.person_id=mrg
      AND NOT EXISTS(SELECT 1 FROM hon.school_contact_field_values x WHERE x.person_id=keep AND x.field_id=v.field_id);

  IF sm IS NOT NULL THEN
    -- 0805 S3: the merged student's record moves; only person and student record columns change (with version and updated time).
    UPDATE hon.memberships SET participant_person_id=keep,version=version+1 WHERE id IN (SELECT (jsonb_array_elements_text(srows->'memberships'))::uuid);
    UPDATE hon.person_membership_starts SET person_id=CASE WHEN person_id=mrg THEN keep ELSE person_id END,
      payer_person_id=CASE WHEN payer_person_id=mrg THEN keep ELSE payer_person_id END
      WHERE organization_id=org AND school_id=school AND membership_id IN (SELECT (jsonb_array_elements_text(srows->'starts'))::uuid) AND mrg IN (person_id,payer_person_id);
    UPDATE hon.class_bookings SET student_profile_id=kp,version=version+1,updated_at=now_at WHERE id IN (SELECT (jsonb_array_elements_text(srows->'bookings'))::uuid);
    UPDATE hon.attendance_records SET student_profile_id=kp,version=version+1,updated_at=now_at WHERE id IN (SELECT (jsonb_array_elements_text(srows->'attendance'))::uuid);
    UPDATE hon.attendance_check_ins SET student_profile_id=kp WHERE id IN (SELECT (jsonb_array_elements_text(srows->'checkIns'))::uuid);
    UPDATE hon.imported_attendance_history SET student_profile_id=kp WHERE id IN (SELECT (jsonb_array_elements_text(srows->'imported'))::uuid);
    UPDATE hon.planned_absence_requests SET student_profile_id=kp,version=version+1,updated_at=now_at WHERE id IN (SELECT (jsonb_array_elements_text(srows->'absences'))::uuid);
    UPDATE hon.student_curriculum_enrollments SET student_profile_id=kp,version=version+1,updated_at=now_at WHERE id IN (SELECT (jsonb_array_elements_text(srows->'enrollments'))::uuid);
    UPDATE hon.achievement_awards SET student_profile_id=kp WHERE id IN (SELECT (jsonb_array_elements_text(srows->'awards'))::uuid);
    UPDATE hon.instructor_assessments SET student_profile_id=kp WHERE id IN (SELECT (jsonb_array_elements_text(srows->'assessments'))::uuid);
    UPDATE hon.testing_registration_interests SET student_profile_id=kp,version=version+1,updated_at=now_at WHERE id IN (SELECT (jsonb_array_elements_text(srows->'testing'))::uuid);
    UPDATE hon.membership_agreement_signatures SET student_profile_id=kp WHERE id IN (SELECT (jsonb_array_elements_text(srows->'signatures'))::uuid);
    UPDATE hon.membership_agreement_links SET recipient_person_id=keep WHERE id IN (SELECT (jsonb_array_elements_text(srows->'agreementLinks'))::uuid);
    UPDATE hon.school_pay_card_links SET recipient_person_id=keep WHERE id IN (SELECT (jsonb_array_elements_text(srows->'cardLinks'))::uuid);
    UPDATE hon.pos_sales SET person_id=keep WHERE id IN (SELECT (jsonb_array_elements_text(srows->'sales'))::uuid);
    UPDATE hon.pos_tuition_payments SET person_id=keep WHERE id IN (SELECT (jsonb_array_elements_text(srows->'tuitionReceipts'))::uuid);
    UPDATE hon.school_review_requests SET recipient_person_id=CASE WHEN recipient_person_id=mrg THEN keep ELSE recipient_person_id END,
      student_profile_id=CASE WHEN student_profile_id=mp THEN kp ELSE student_profile_id END
      WHERE id IN (SELECT (jsonb_array_elements_text(srows->'reviews'))::uuid);
    UPDATE hon.school_calls SET person_id=keep WHERE id IN (SELECT (jsonb_array_elements_text(srows->'calls'))::uuid);
    UPDATE hon.school_social_conversations SET linked_person_id=keep WHERE id IN (SELECT (jsonb_array_elements_text(srows->'social'))::uuid);
    -- One active attendance card per student: the merged one is marked REPLACED (the card guard's own transition) when the kept student has one.
    IF EXISTS(SELECT 1 FROM hon.attendance_cards c WHERE c.student_profile_id=kp AND c.status='ACTIVE') THEN
      UPDATE hon.attendance_cards SET status='REPLACED',version=version+1,ended_by_principal_id=actor,ended_at=now_at
        WHERE student_profile_id=mp AND status='ACTIVE';
    END IF;
    UPDATE hon.attendance_cards SET student_profile_id=kp,version=version+1 WHERE id IN (SELECT (jsonb_array_elements_text(srows->'cards'))::uuid);
    UPDATE hon.student_profiles SET status='ARCHIVED',version=version+1,updated_at=now_at WHERE id=mp;
  END IF;

  INSERT INTO hon.school_contact_archives(organization_id,school_id,person_id,kind,merged_into_person_id,archived_by_principal_id)
    VALUES(org,school,mrg,'MERGED',keep,actor) RETURNING * INTO a;
  UPDATE hon.people SET version=version+1,updated_at=now_at WHERE id=keep RETURNING * INTO k;
  UPDATE hon.people SET version=version+1,updated_at=now_at WHERE id=mrg RETURNING * INTO m;

  result:=jsonb_build_object('keepPersonId',keep,'keepVersion',k.version,'mergedPersonId',mrg,'mergedVersion',m.version,'moved',plan->'moves');
  ids:=jsonb_build_object('keepPersonId',keep,'mergedPersonId',mrg,'archiveId',a.id,'moved',plan->'moves');
  IF sm IS NOT NULL THEN ids:=ids||jsonb_build_object('studentMergeId',sm,'keepStudentId',kp,'mergedStudentId',mp); END IF;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','people.merge','PERSON',mrg,jsonb_build_object('keepVersion',kv,'mergeVersion',mv),ids,'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'people.merged',1,'PERSON',mrg,m.version,correlation,request,ids);
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key;
  IF hon.require_school_contact_admin(p_subject,'people.merge') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CONTACT_ADMIN_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- S4
DO $$ DECLARE r text; f text; BEGIN
  REVOKE ALL ON TABLE hon.school_student_merges FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_student_merges FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_student_merge()','hon.student_merge_allows(text,jsonb,jsonb)',
    'hon.school_student_merge_rows(uuid,uuid,uuid,uuid,uuid,uuid)','hon.school_contact_merge_plan(uuid,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  -- Called from inside existing append-only guards, some of which run as the caller: the roles that can fire them may run it.
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN GRANT EXECUTE ON FUNCTION hon.student_merge_allows(text,jsonb,jsonb) TO hon_runtime; END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION hon.student_merge_allows(text,jsonb,jsonb) TO %I',r); END LOOP;
END $$;
COMMIT;
