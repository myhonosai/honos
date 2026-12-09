BEGIN;

-- 0773 Organization CRM: every location's calendar side by side (spec ORG_CRM_0773_SPEC.md).
-- Owner (David, 2026-12-09): "we were supposed to have full CRM for organization". A live group owner (0745/0746) sees the
-- classes, private lessons, trials and events of every active location for up to two weeks in one view, each in its own
-- school time zone. One read-only entry point; nothing is written, sent or audited. Program name, kind, times, room, lead
-- instructor name and counts only: no student names. Other organizations and inactive schools are never read.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
END $$;

-- Input: exactly { from, to } as YYYY-MM-DD, to on or after from and at most 13 days later; each location reads those days
-- in its own time zone. At most 300 sessions a location (truncated says so) and 20 locations.
CREATE FUNCTION hon.read_organization_crm_calendar(p_subject text, p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid; from_day date; to_day date; n integer;
BEGIN
  PERFORM hon.require_organization_crm_actor(p_subject);
  org:=hon.current_organization_id();
  -- A group without paid access (or an access exception) in effect is refused, like its School CRM.
  IF NOT coalesce((hon.saas_entitlement_json(org)->>'inEffect')::boolean,false) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR ARRAY(SELECT jsonb_object_keys(p_input) ORDER BY 1)<>ARRAY['from','to']
    OR jsonb_typeof(p_input->'from')<>'string' OR jsonb_typeof(p_input->'to')<>'string'
    OR (p_input->>'from') !~ '^\d{4}-\d{2}-\d{2}$' OR (p_input->>'to') !~ '^\d{4}-\d{2}-\d{2}$' THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_CALENDAR_INVALID' USING ERRCODE='22023'; END IF;
  BEGIN from_day:=(p_input->>'from')::date; to_day:=(p_input->>'to')::date;
  EXCEPTION WHEN others THEN RAISE EXCEPTION 'ORGANIZATION_CRM_CALENDAR_INVALID' USING ERRCODE='22023'; END;
  IF to_char(from_day,'YYYY-MM-DD')<>p_input->>'from' OR to_char(to_day,'YYYY-MM-DD')<>p_input->>'to' OR to_day<from_day OR to_day-from_day>13 THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_CALENDAR_INVALID' USING ERRCODE='22023'; END IF;
  SELECT count(*) INTO n FROM hon.schools s JOIN pg_timezone_names tz ON tz.name=s.timezone WHERE s.organization_id=org AND s.status='ACTIVE';
  IF n>20 THEN RAISE EXCEPTION 'ORGANIZATION_CRM_CALENDAR_TOO_MANY_LOCATIONS' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('from',to_char(from_day,'YYYY-MM-DD'),'to',to_char(to_day,'YYYY-MM-DD'),
    'locations',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',s.id,'schoolName',s.name,'timezone',s.timezone,
        'localToday',to_char((clock_timestamp() AT TIME ZONE s.timezone)::date,'YYYY-MM-DD'),
        'truncated',(SELECT count(*) FROM hon.class_sessions cs WHERE cs.organization_id=org AND cs.school_id=s.id
          AND cs.starts_at>=(from_day::timestamp AT TIME ZONE s.timezone) AND cs.starts_at<((to_day+1)::timestamp AT TIME ZONE s.timezone))>300,
        'sessions',coalesce((SELECT jsonb_agg(jsonb_build_object('sessionId',x.id,'kind',x.session_kind,'status',x.status::text,'name',left(x.name,120),
            'programName',left(x.program_name,120),'room',left(x.room_name,120),
            'startsAt',to_char(x.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'endsAt',to_char(x.ends_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'instructor',x.instructor,'booked',x.booked,'attended',x.attended) ORDER BY x.starts_at, x.id)
          FROM (SELECT cs.id, cs.session_kind, cs.status, cs.name, g.name AS program_name, cs.room_name, cs.starts_at, cs.ends_at,
              (SELECT hon.staff_shift_display_name(i.principal_id) FROM hon.class_session_instructors i WHERE i.class_session_id=cs.id AND i.organization_id=org AND i.school_id=s.id
                ORDER BY (i.assignment_role='LEAD') DESC, i.created_at, i.id LIMIT 1) AS instructor,
              (SELECT count(*) FROM hon.class_bookings b WHERE b.class_session_id=cs.id AND b.status IN ('BOOKED','CHECKED_IN'))::integer AS booked,
              (SELECT count(*) FROM hon.attendance_records a WHERE a.class_session_id=cs.id)::integer AS attended
            FROM hon.class_sessions cs LEFT JOIN hon.programs g ON g.id=cs.program_id AND g.organization_id=cs.organization_id AND g.school_id=cs.school_id
            WHERE cs.organization_id=org AND cs.school_id=s.id
              AND cs.starts_at>=(from_day::timestamp AT TIME ZONE s.timezone) AND cs.starts_at<((to_day+1)::timestamp AT TIME ZONE s.timezone)
            ORDER BY cs.starts_at, cs.id LIMIT 300) x),'[]'::jsonb)) ORDER BY s.name, s.id)
      FROM hon.schools s JOIN pg_timezone_names tz ON tz.name=s.timezone WHERE s.organization_id=org AND s.status='ACTIVE'),'[]'::jsonb));
END $$;

REVOKE ALL ON FUNCTION hon.read_organization_crm_calendar(text,jsonb) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_organization_crm_calendar(text,jsonb) TO hon_runtime;
  END IF;
END $$;

COMMIT;
