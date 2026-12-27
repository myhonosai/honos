BEGIN;

-- 0826 (coordinator 2026-12-26): three speed fixes from the 10/100/1,000-school measurement (/mnt/project-files/scale-test/).
-- 1. Calendar (read_school_calendar_cards, 0567/0736/0796): the managers' instructor list ran calendar_instructor_ok on every
--    principal in HON (~2 ms each: 1.2 s at 10 schools, 131 s at 1,000). It now looks only at principals with a role grant
--    at this school. calendar_instructor_ok already requires such a grant, so the list is the same.
-- 2. Five indexes for tenant filters that had none: people and families by school, principals by user (every permission
--    check counts a user's principals), role grants by school, and payment records by school and day (the reports
--    dashboard reads them once per day in range).
-- 3. HQ school health (hq_school_health_facts, 0327) filtered by school only, which no index leads with, so HQ "needs
--    attention" read every school's rows for every school (6.4 s at 1,000). It now also filters by the school's
--    organization; the counts are the same because a school belongs to exactly one organization.
-- Same signatures, owners, SECURITY DEFINER/volatility and grants (CREATE OR REPLACE keeps the ACLs). No table changes.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'Trusted scale migration owner required'; END IF;
  IF to_regprocedure('hon.read_school_calendar_cards(text,jsonb)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0567 first'; END IF;
  IF to_regprocedure('hon.hq_school_health_facts(uuid,timestamptz)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0327 first'; END IF;
END $$;

CREATE INDEX people_school_scope_idx ON hon.people (organization_id, school_id);
CREATE INDEX families_school_scope_idx ON hon.families (organization_id, school_id);
CREATE INDEX principals_user_id_idx ON hon.principals (user_id);
CREATE INDEX principal_role_grants_school_scope_idx ON hon.principal_role_grants (organization_id, school_id);
CREATE INDEX invoice_payment_records_school_day_idx ON hon.invoice_payment_records (organization_id, school_id, received_on);

CREATE OR REPLACE FUNCTION hon.read_school_calendar_cards(subject text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE actor uuid; org uuid; school uuid; from_day date; to_day date; tz text; from_at timestamptz; to_at timestamptz; can_manage boolean:=false;
  total integer; cards jsonb; result jsonb;
BEGIN
  actor:=hon.require_current_school_class_sessions_read_actor(subject);
  org:=hon.current_organization_id(); school:=hon.current_school_id();
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR NOT p ?& ARRAY['from','to'] OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('from','to')) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  from_day:=hon.membership_pause_date(p->'from'); to_day:=hon.membership_pause_date(p->'to');
  IF to_day<from_day OR to_day-from_day>42 THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  BEGIN PERFORM hon.require_class_series_actor(subject); can_manage:=true;
  EXCEPTION WHEN insufficient_privilege THEN can_manage:=false; END;
  SELECT sc.timezone INTO tz FROM hon.schools sc WHERE sc.id=school AND sc.organization_id=org;
  from_at:=from_day::timestamp AT TIME ZONE tz; to_at:=(to_day+1)::timestamp AT TIME ZONE tz;
  SELECT count(*) INTO total FROM hon.class_sessions cs WHERE cs.organization_id=org AND cs.school_id=school AND cs.starts_at>=from_at AND cs.starts_at<to_at;
  SELECT coalesce(jsonb_agg(item ORDER BY starts_at,id),'[]'::jsonb) INTO cards FROM (
    SELECT cs.starts_at,cs.id,jsonb_build_object('sessionId',cs.id,'version',cs.version,'kind',cs.session_kind,'programId',cs.program_id,
      'programName',left(g.name,120),'seriesId',rs.id,
      'instructor',(SELECT jsonb_build_object('principalId',i.principal_id,'displayName',hon.staff_shift_display_name(i.principal_id))
        FROM hon.class_session_instructors i WHERE i.class_session_id=cs.id AND i.organization_id=org AND i.school_id=school
        ORDER BY (i.assignment_role='LEAD') DESC,i.created_at,i.id LIMIT 1),
      'booked',(SELECT count(*) FROM hon.class_bookings b WHERE b.class_session_id=cs.id AND b.status IN ('BOOKED','CHECKED_IN'))::integer,
      'attended',at.attended,
      'rosterFuture',rs.status IS NOT DISTINCT FROM 'ACTIVE' AND rs.version IS NOT NULL AND cs.status='SCHEDULED' AND cs.starts_at>clock_timestamp()
        AND NOT at.attended AND NOT EXISTS(SELECT 1 FROM hon.class_session_roster_detachments d WHERE d.class_session_id=cs.id),
      'rosterVersion',rs.version) item
    FROM hon.class_sessions cs JOIN hon.programs g ON g.id=cs.program_id AND g.organization_id=cs.organization_id AND g.school_id=cs.school_id
      LEFT JOIN hon.class_series rs ON rs.id=hon.class_session_current_roster(cs.id) AND rs.organization_id=org AND rs.school_id=school
      CROSS JOIN LATERAL (SELECT EXISTS(SELECT 1 FROM hon.attendance_records a WHERE a.class_session_id=cs.id) attended) at
    WHERE cs.organization_id=org AND cs.school_id=school AND cs.starts_at>=from_at AND cs.starts_at<to_at
    ORDER BY cs.starts_at,cs.id LIMIT 1000) t;
  result:=jsonb_build_object('timezone',tz,'localToday',to_char(hon.membership_school_today(),'YYYY-MM-DD'),
    'from',to_char(from_day,'YYYY-MM-DD'),'to',to_char(to_day,'YYYY-MM-DD'),'truncated',total>1000,'canManage',can_manage,'cards',cards,
    'programs',CASE WHEN NOT can_manage THEN '[]'::jsonb ELSE coalesce((SELECT jsonb_agg(jsonb_build_object('programId',g.id,'name',left(g.name,120)) ORDER BY g.display_order,g.name,g.id)
      FROM (SELECT * FROM hon.programs z WHERE z.organization_id=org AND z.school_id=school AND z.status<>'CANCELLED' ORDER BY z.display_order,z.name,z.id LIMIT 200) g),'[]'::jsonb) END,
    'instructors',CASE WHEN NOT can_manage THEN '[]'::jsonb ELSE coalesce((SELECT jsonb_agg(jsonb_build_object('principalId',n.id,'displayName',n.name) ORDER BY n.name,n.id)
      FROM (SELECT p2.id,hon.staff_shift_display_name(p2.id) AS name FROM hon.principals p2
        WHERE p2.id IN (SELECT g.principal_id FROM hon.principal_role_grants g WHERE g.organization_id=org AND g.school_id=school)
        AND p2.principal_type='HUMAN_USER' AND p2.is_active AND hon.calendar_instructor_ok(p2.id,org,school) ORDER BY 2,1 LIMIT 200) n),'[]'::jsonb) END);
  IF hon.require_current_school_class_sessions_read_actor(subject) IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'CLASS_SESSIONS_READ_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION hon.hq_school_health_facts(p_school uuid, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE d30 timestamptz := p_at - interval '30 days'; d60 timestamptz := p_at - interval '60 days'; d14 timestamptz := p_at - interval '14 days';
  att_now integer; att_prev integer; att_last timestamptz; held integer; upcoming integer; booked integer;
  leads_now integer; leads_prev integer; won integer; open_leads integer; students integer; cases integer; signals text[] := '{}';
  v_org uuid := (SELECT organization_id FROM hon.schools WHERE id = p_school);
BEGIN
  -- Attendance that counts as a visit (present, late or make-up), by when it was recorded.
  SELECT count(*) FILTER (WHERE recorded_at > d30), count(*) FILTER (WHERE recorded_at > d60 AND recorded_at <= d30), max(recorded_at)
    INTO att_now, att_prev, att_last
    FROM hon.attendance_records WHERE organization_id = v_org AND school_id = p_school AND status IN ('PRESENT','LATE','MAKEUP') AND recorded_at <= p_at;
  SELECT count(*) FILTER (WHERE starts_at > d30 AND starts_at <= p_at AND status IN ('SCHEDULED','COMPLETED')),
         count(*) FILTER (WHERE starts_at > p_at AND starts_at <= p_at + interval '14 days' AND status = 'SCHEDULED')
    INTO held, upcoming FROM hon.class_sessions WHERE organization_id = v_org AND school_id = p_school AND starts_at > d30;
  SELECT count(*) INTO booked FROM hon.class_bookings WHERE organization_id = v_org AND school_id = p_school AND booked_at > d30 AND booked_at <= p_at;
  SELECT count(*) FILTER (WHERE created_at > d30 AND created_at <= p_at), count(*) FILTER (WHERE created_at > d60 AND created_at <= d30),
         count(*) FILTER (WHERE won_at > d30 AND won_at <= p_at), count(*) FILTER (WHERE status = 'OPEN')
    INTO leads_now, leads_prev, won, open_leads FROM hon.crm_leads WHERE organization_id = v_org AND school_id = p_school;
  SELECT count(*) INTO students FROM hon.student_profiles WHERE organization_id = v_org AND school_id = p_school AND status = 'ACTIVE';
  SELECT count(*) INTO cases FROM hon.hq_support_cases WHERE organization_id = v_org AND school_id = p_school AND status IN ('OPEN','WAITING_ON_SCHOOL');

  IF students = 0 THEN signals := array_append(signals, 'NO_ACTIVE_STUDENTS'); END IF;
  IF students > 0 AND (att_last IS NULL OR att_last <= d14) THEN signals := array_append(signals, 'NO_ATTENDANCE_14_DAYS'); END IF;
  IF att_prev >= 10 AND att_now * 2 < att_prev THEN signals := array_append(signals, 'ATTENDANCE_DOWN'); END IF;
  IF upcoming = 0 THEN signals := array_append(signals, 'NO_CLASSES_NEXT_14_DAYS'); END IF;
  IF leads_now = 0 THEN signals := array_append(signals, 'NO_NEW_LEADS_30_DAYS'); END IF;
  IF cases > 0 THEN signals := array_append(signals, 'OPEN_SUPPORT_CASES'); END IF;

  RETURN jsonb_build_object(
    'attendance', jsonb_build_object('last30Days', att_now, 'previous30Days', att_prev, 'lastRecordedAt', hon.saas_ts(att_last)),
    'classes', jsonb_build_object('heldLast30Days', held, 'scheduledNext14Days', upcoming),
    'bookingsLast30Days', booked,
    'leads', jsonb_build_object('newLast30Days', leads_now, 'newPrevious30Days', leads_prev, 'wonLast30Days', won, 'open', open_leads),
    'activeStudents', students,
    'openSupportCases', cases,
    'signals', to_jsonb(signals));
END $function$;

COMMIT;
