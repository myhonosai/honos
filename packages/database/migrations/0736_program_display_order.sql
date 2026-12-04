BEGIN;

-- 0736 Program display order. David chose (2026-12-03) that a school arranges its programs in Calendar settings > Programs
-- and every program list and picker follows that order. hon.programs.display_order holds the place (1 = first) within
-- one school. Existing programs are numbered in today's order (name, id), so nothing moves until someone rearranges;
-- a new program from any path goes to the end (insert trigger; ascending order puts any NULL last). The runtime role may update display_order only through the version-checked
-- program.reorder command (forced RLS + program.manage in the API). The six reads that list programs for pickers sort by
-- display_order, then name, then id; their bodies are otherwise unchanged from their current definitions (0538, 0567,
-- 0583, 0251, 0701, 0175). No policy, message, provider, payment or entitlement changes.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Program display order requires a trusted migration owner';
  END IF;
  IF to_regclass('hon.programs') IS NULL OR NOT EXISTS (SELECT 1 FROM pg_attribute
    WHERE attrelid = 'hon.programs'::regclass AND attname = 'archived_from_status' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'Apply program archive status (0728) first';
  END IF;
END $$;

ALTER TABLE hon.programs ADD COLUMN display_order integer;
UPDATE hon.programs p SET display_order = r.n
  FROM (SELECT id, row_number() OVER (PARTITION BY organization_id, school_id ORDER BY name, id) AS n FROM hon.programs) r
  WHERE r.id = p.id;
ALTER TABLE hon.programs ADD CONSTRAINT programs_display_order_check CHECK (display_order > 0);
COMMENT ON COLUMN hon.programs.display_order IS
  'Place of the program in its school''s program lists and pickers (1 = first), set in Calendar settings > Programs. Ties sort by name, then id. '
  'The insert trigger always sets it; a row written with user triggers paused (disposable fixtures only) has NULL and sorts last.';

-- A program created without a place (every existing create path) goes after the school's last program. Runs as the
-- inserting role, so under forced RLS it only ever sees that school's programs.
CREATE FUNCTION hon.program_display_order_default() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, hon AS $$
BEGIN
  IF NEW.display_order IS NULL THEN
    SELECT coalesce(max(p.display_order), 0) + 1 INTO NEW.display_order FROM hon.programs p
      WHERE p.organization_id = NEW.organization_id AND p.school_id = NEW.school_id;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION hon.program_display_order_default() FROM PUBLIC;
CREATE TRIGGER programs_display_order_default BEFORE INSERT ON hon.programs
  FOR EACH ROW EXECUTE FUNCTION hon.program_display_order_default();

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    REVOKE UPDATE ON TABLE hon.programs FROM hon_runtime;
    GRANT UPDATE (name, description, minimum_age_months, maximum_age_months, status, archived_from_status, display_order, version, updated_at)
      ON TABLE hon.programs TO hon_runtime;
  END IF;
END $$;

-- Program pickers follow the school's order.
CREATE OR REPLACE FUNCTION hon.read_calendar_settings(subject text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE actor uuid; org uuid; school uuid; today date; s hon.calendar_share_settings%ROWTYPE; result jsonb;
BEGIN
  actor:=hon.require_class_series_actor(subject);
  org:=hon.current_organization_id(); school:=hon.current_school_id(); today:=hon.membership_school_today();
  SELECT * INTO s FROM hon.calendar_share_settings x WHERE x.school_id=school AND x.organization_id=org;
  result:=jsonb_build_object('timezone',(SELECT sc.timezone FROM hon.schools sc WHERE sc.id=school AND sc.organization_id=org),
    'localToday',to_char(today,'YYYY-MM-DD'),
    'schoolName',(SELECT left(sc.name,120) FROM hon.schools sc WHERE sc.id=school AND sc.organization_id=org),
    'settings',jsonb_build_object('address',coalesce(s.address,''),'phone',coalesce(s.phone,''),'version',s.version),
    'programs',coalesce((SELECT jsonb_agg(jsonb_build_object('programId',g.id,'name',left(g.name,120)) ORDER BY g.display_order,g.name,g.id)
      FROM (SELECT * FROM hon.programs z WHERE z.organization_id=org AND z.school_id=school AND z.status<>'CANCELLED'
        AND NOT hon.demo_data_is_demo('programs',z.id) ORDER BY z.display_order,z.name,z.id LIMIT 200) g),'[]'::jsonb),
    'blockOuts',coalesce((SELECT jsonb_agg(hon.calendar_block_out_json(b) ORDER BY b.first_day,b.id)
      FROM hon.calendar_block_outs b WHERE b.organization_id=org AND b.school_id=school AND b.status='ACTIVE' AND b.last_day>=today-30),'[]'::jsonb),
    'shareCalendars',coalesce((SELECT jsonb_agg(hon.share_calendar_json(c) ORDER BY c.kind DESC,c.name,c.id)
      FROM hon.share_calendars c WHERE c.organization_id=org AND c.school_id=school AND c.status='ACTIVE'),'[]'::jsonb));
  IF hon.require_class_series_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'CLASS_SERIES_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $function$

;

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
      'programName',left(g.name,120),'seriesId',oc.series_id,
      'instructor',(SELECT jsonb_build_object('principalId',i.principal_id,'displayName',hon.staff_shift_display_name(i.principal_id))
        FROM hon.class_session_instructors i WHERE i.class_session_id=cs.id AND i.organization_id=org AND i.school_id=school
        ORDER BY (i.assignment_role='LEAD') DESC,i.created_at,i.id LIMIT 1),
      'booked',(SELECT count(*) FROM hon.class_bookings b WHERE b.class_session_id=cs.id AND b.status IN ('BOOKED','CHECKED_IN'))::integer,
      'attended',EXISTS(SELECT 1 FROM hon.attendance_records a WHERE a.class_session_id=cs.id)) item
    FROM hon.class_sessions cs JOIN hon.programs g ON g.id=cs.program_id AND g.organization_id=cs.organization_id AND g.school_id=cs.school_id
      LEFT JOIN hon.class_series_occurrences oc ON oc.class_session_id=cs.id
    WHERE cs.organization_id=org AND cs.school_id=school AND cs.starts_at>=from_at AND cs.starts_at<to_at
    ORDER BY cs.starts_at,cs.id LIMIT 1000) t;
  result:=jsonb_build_object('timezone',tz,'localToday',to_char(hon.membership_school_today(),'YYYY-MM-DD'),
    'from',to_char(from_day,'YYYY-MM-DD'),'to',to_char(to_day,'YYYY-MM-DD'),'truncated',total>1000,'canManage',can_manage,'cards',cards,
    'programs',CASE WHEN NOT can_manage THEN '[]'::jsonb ELSE coalesce((SELECT jsonb_agg(jsonb_build_object('programId',g.id,'name',left(g.name,120)) ORDER BY g.display_order,g.name,g.id)
      FROM (SELECT * FROM hon.programs z WHERE z.organization_id=org AND z.school_id=school AND z.status<>'CANCELLED' ORDER BY z.display_order,z.name,z.id LIMIT 200) g),'[]'::jsonb) END,
    'instructors',CASE WHEN NOT can_manage THEN '[]'::jsonb ELSE coalesce((SELECT jsonb_agg(jsonb_build_object('principalId',n.id,'displayName',n.name) ORDER BY n.name,n.id)
      FROM (SELECT p2.id,hon.staff_shift_display_name(p2.id) AS name FROM hon.principals p2
        WHERE p2.principal_type='HUMAN_USER' AND p2.is_active AND hon.calendar_instructor_ok(p2.id,org,school) ORDER BY 2,1 LIMIT 200) n),'[]'::jsonb) END);
  IF hon.require_current_school_class_sessions_read_actor(subject) IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'CLASS_SESSIONS_READ_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $function$

;

CREATE OR REPLACE FUNCTION hon.read_school_class_series(subject text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE actor uuid; result jsonb; today date;
BEGIN
  actor:=hon.require_class_series_actor(subject);
  today:=hon.membership_school_today();
  result:=jsonb_build_object('localToday',to_char(today,'YYYY-MM-DD'),
    'timezone',(SELECT s.timezone FROM hon.schools s WHERE s.id=hon.current_school_id()),
    'fillLimit',to_char(today+84,'YYYY-MM-DD'),
    'topUpDue',EXISTS(SELECT 1 FROM hon.class_series s WHERE s.organization_id=hon.current_organization_id() AND s.school_id=hon.current_school_id()
      AND s.status='ACTIVE' AND s.ongoing AND (s.generated_through IS NULL OR (s.generated_through<today+77 AND (s.ends_on IS NULL OR s.generated_through<s.ends_on)))),
    'series',coalesce((SELECT jsonb_agg(hon.class_series_json(x) ORDER BY x.status,x.name,x.id) FROM (SELECT * FROM hon.class_series y
      WHERE y.organization_id=hon.current_organization_id() AND y.school_id=hon.current_school_id() ORDER BY y.status,y.name,y.id LIMIT 200) x),'[]'::jsonb),
    'programs',coalesce((SELECT jsonb_agg(jsonb_build_object('programId',g.id,'name',g.name) ORDER BY g.display_order,g.name,g.id) FROM (SELECT * FROM hon.programs z
      WHERE z.organization_id=hon.current_organization_id() AND z.school_id=hon.current_school_id() AND z.status<>'CANCELLED' ORDER BY z.display_order,z.name,z.id LIMIT 200) g),'[]'::jsonb));
  IF hon.require_class_series_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'CLASS_SERIES_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $function$

;

CREATE OR REPLACE FUNCTION hon.read_school_contact_list(p_subject text, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); as_of timestamptz:=statement_timestamp();
  seg text:='ALL'; needle text; rank_f uuid; program_f uuid; plan_f uuid; days integer; after_id uuid; with_options boolean:=false;
  sort_by text:='NAME'; member_f text; no_belt boolean:=false; ends_from date; ends_to date; age_min integer; age_max integer; tag_f text; type_f text;
  tz text; today date; anchored boolean;
  rows_json jsonb; more boolean; counts jsonb; options jsonb:=NULL;
  lim constant integer:=50; uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  day_re constant text:='^[0-9]{4}-[0-9]{2}-[0-9]{2}$'; age_re constant text:='^(0|[1-9][0-9]{0,2})$';
  tag_re constant text:='^[A-Za-z0-9]([A-Za-z0-9 _-]{0,38}[A-Za-z0-9])?$';
BEGIN
  PERFORM hon.require_school_contacts_actor(p_subject);
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_input) k WHERE k NOT IN ('segment','query','rankId','programId','planId','endsWithinDays','afterId','options',
      'sort','membership','noBelt','endsFrom','endsTo','ageMin','ageMax','tag','contactType'))
    OR (p_input ? 'segment' AND (jsonb_typeof(p_input->'segment')<>'string' OR p_input->>'segment' NOT IN ('ALL','STUDENT','TRIAL','PROSPECT','INACTIVE','ARCHIVED')))
    OR (p_input ? 'query' AND (jsonb_typeof(p_input->'query')<>'string' OR length(p_input->>'query') NOT BETWEEN 1 AND 100 OR p_input->>'query' ~ '[[:cntrl:]]'))
    OR EXISTS(SELECT 1 FROM unnest(ARRAY['rankId','programId','planId','afterId']) k WHERE p_input ? k AND (jsonb_typeof(p_input->k)<>'string' OR lower(p_input->>k) !~ uuid_re))
    OR (p_input ? 'endsWithinDays' AND (jsonb_typeof(p_input->'endsWithinDays')<>'number' OR p_input->>'endsWithinDays' NOT IN ('7','30','60','90')))
    OR (p_input ? 'options' AND jsonb_typeof(p_input->'options')<>'boolean')
    OR (p_input ? 'sort' AND (jsonb_typeof(p_input->'sort')<>'string'
      OR p_input->>'sort' NOT IN ('NAME','ENDS_SOONEST','BELT_HIGH','BELT_LOW','AGE_YOUNGEST','AGE_OLDEST','NEWEST','PROGRAM')))
    OR (p_input ? 'membership' AND (jsonb_typeof(p_input->'membership')<>'string' OR p_input->>'membership' NOT IN ('HAS','NONE','ACTIVE','PAUSED','CANCELLING','EXPIRED')))
    OR (p_input ? 'contactType' AND (jsonb_typeof(p_input->'contactType')<>'string' OR p_input->>'contactType' NOT IN ('GUARDIAN','CHILD')))
    OR (p_input ? 'noBelt' AND (p_input->'noBelt' IS DISTINCT FROM 'true'::jsonb OR p_input ? 'rankId'))
    -- Casts only inside a bracketed CASE (plpgsql ends an IF condition at the first bare THEN), after the shape is proven, so a bad value is a refusal and never a cast error (even when folded).
    OR EXISTS(SELECT 1 FROM unnest(ARRAY['endsFrom','endsTo']) k WHERE p_input ? k AND (jsonb_typeof(p_input->k)<>'string'
      OR p_input->>k !~ day_re OR NOT pg_input_is_valid(p_input->>k,'date') OR p_input ? 'endsWithinDays'))
    OR (CASE WHEN jsonb_typeof(p_input->'endsFrom')='string' AND jsonb_typeof(p_input->'endsTo')='string'
        AND p_input->>'endsFrom' ~ day_re AND p_input->>'endsTo' ~ day_re
        AND pg_input_is_valid(p_input->>'endsFrom','date') AND pg_input_is_valid(p_input->>'endsTo','date')
      THEN (p_input->>'endsFrom')::date > (p_input->>'endsTo')::date ELSE false END)
    OR EXISTS(SELECT 1 FROM unnest(ARRAY['ageMin','ageMax']) k WHERE p_input ? k AND (jsonb_typeof(p_input->k)<>'number'
      OR p_input->>k !~ age_re OR (CASE WHEN p_input->>k ~ age_re THEN (p_input->>k)::integer > 120 ELSE false END)))
    OR (CASE WHEN jsonb_typeof(p_input->'ageMin')='number' AND jsonb_typeof(p_input->'ageMax')='number'
        AND p_input->>'ageMin' ~ age_re AND p_input->>'ageMax' ~ age_re
      THEN (p_input->>'ageMin')::integer > (p_input->>'ageMax')::integer ELSE false END)
    OR (p_input ? 'tag' AND (jsonb_typeof(p_input->'tag')<>'string' OR p_input->>'tag' !~ tag_re)) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  seg:=coalesce(p_input->>'segment','ALL'); needle:=nullif(btrim(p_input->>'query'),'');
  rank_f:=(p_input->>'rankId')::uuid; program_f:=(p_input->>'programId')::uuid; plan_f:=(p_input->>'planId')::uuid;
  days:=(p_input->>'endsWithinDays')::integer; after_id:=(p_input->>'afterId')::uuid; with_options:=coalesce((p_input->>'options')::boolean,false);
  sort_by:=coalesce(p_input->>'sort','NAME'); member_f:=p_input->>'membership'; no_belt:=p_input ? 'noBelt';
  ends_from:=(p_input->>'endsFrom')::date; ends_to:=(p_input->>'endsTo')::date;
  age_min:=(p_input->>'ageMin')::integer; age_max:=(p_input->>'ageMax')::integer; tag_f:=lower(p_input->>'tag'); type_f:=p_input->>'contactType';
  -- C4-4: the school's own zone, or UTC when it is not a known zone.
  SELECT z.name INTO tz FROM hon.schools s JOIN pg_timezone_names z ON z.name=s.timezone WHERE s.id=school AND s.organization_id=org;
  tz:=coalesce(tz,'UTC'); today:=(as_of AT TIME ZONE tz)::date;

  WITH keyed AS MATERIALIZED (
    SELECT k.*, CASE sort_by WHEN 'ENDS_SOONEST' THEN k.ends_at IS NULL WHEN 'BELT_HIGH' THEN k.belt_hi IS NULL WHEN 'BELT_LOW' THEN k.belt_lo IS NULL
        WHEN 'AGE_YOUNGEST' THEN k.age IS NULL WHEN 'AGE_OLDEST' THEN k.age IS NULL WHEN 'PROGRAM' THEN k.program_name IS NULL ELSE false END AS s_missing,
      coalesce(CASE sort_by WHEN 'ENDS_SOONEST' THEN extract(epoch FROM k.ends_at) WHEN 'BELT_HIGH' THEN -k.belt_hi WHEN 'BELT_LOW' THEN k.belt_lo
        WHEN 'AGE_YOUNGEST' THEN CASE WHEN k.age IS NOT NULL THEN -(k.birth - date '1900-01-01') END
      WHEN 'AGE_OLDEST' THEN CASE WHEN k.age IS NOT NULL THEN (k.birth - date '1900-01-01') END
        WHEN 'NEWEST' THEN -extract(epoch FROM k.created_at) END, 0)::numeric AS s_key,
      -- C5-1: the program name orders after the numeric key (empty for every other sort).
      CASE WHEN sort_by='PROGRAM' THEN lower(coalesce(k.program_name,'')) ELSE '' END AS s_text
    FROM (
      SELECT f.person_id, f.segment, f.membership_id, f.plan_id, f.plan_name, f.program_id, f.program_name, f.plan_code, f.ends_at,
        p.given_name, p.family_name, p.email::text AS email, p.phone_e164, p.version, p.created_at,
        CASE m.state WHEN 'ACTIVE' THEN 'ACTIVE' WHEN 'FROZEN' THEN 'PAUSED' WHEN 'CANCELLATION_PENDING' THEN 'CANCELLING' END AS m_state,
        b.hi AS belt_hi, b.lo AS belt_lo, sp.birth_date AS birth,
        CASE WHEN sp.birth_date IS NOT NULL AND sp.birth_date <= today THEN extract(year FROM age(today, sp.birth_date))::integer END AS age
      FROM hon.school_contact_facts(org, school, as_of) f
      JOIN hon.people p ON p.id=f.person_id AND p.organization_id=org AND p.school_id=school
      LEFT JOIN hon.memberships m ON m.id=f.membership_id AND m.organization_id=org AND m.school_id=school
      LEFT JOIN hon.student_profiles sp ON sp.person_id=f.person_id AND sp.organization_id=org AND sp.school_id=school
      LEFT JOIN LATERAL (SELECT max(r.progression_order) AS hi, min(r.progression_order) AS lo
        FROM hon.student_curriculum_enrollments e JOIN hon.curriculum_ranks r ON r.id=e.current_rank_id AND r.organization_id=org AND r.school_id=school
        WHERE e.student_profile_id=sp.id AND e.organization_id=org AND e.school_id=school AND e.status='ACTIVE') b ON true
    ) k
  ), anchor AS (SELECT k.s_missing, k.s_key, k.s_text, k.family_name, k.given_name, k.created_at FROM keyed k WHERE k.person_id=after_id
  ), hits AS MATERIALIZED (
    SELECT h.* FROM keyed h
    WHERE (needle IS NULL OR concat_ws(' ', h.given_name, h.family_name, h.email, h.phone_e164) ILIKE '%' || needle || '%')
      AND (program_f IS NULL OR h.program_id=program_f) AND (plan_f IS NULL OR h.plan_id=plan_f)
      AND (days IS NULL OR (h.membership_id IS NOT NULL AND h.ends_at IS NOT NULL AND h.ends_at <= as_of + make_interval(days => days)))
      AND (ends_from IS NULL OR (h.ends_at IS NOT NULL AND (h.ends_at AT TIME ZONE tz)::date >= ends_from))
      AND (ends_to IS NULL OR (h.ends_at IS NOT NULL AND (h.ends_at AT TIME ZONE tz)::date <= ends_to))
      AND (member_f IS NULL OR (member_f='HAS' AND h.membership_id IS NOT NULL) OR (member_f='NONE' AND h.membership_id IS NULL)
        OR h.m_state=member_f
        -- C5: EXPIRED = no current membership, but a started membership here before (the former test of school_contact_facts).
        OR (member_f='EXPIRED' AND h.membership_id IS NULL AND EXISTS(SELECT 1 FROM hon.memberships x WHERE x.organization_id=org AND x.school_id=school
          AND x.participant_person_id=h.person_id AND x.state<>'DRAFT' AND x.term_started_at IS NOT NULL)))
      AND (type_f IS NULL
        OR (type_f='GUARDIAN' AND EXISTS(SELECT 1 FROM hon.family_members gm WHERE gm.organization_id=org AND gm.school_id=school
          AND gm.person_id=h.person_id AND gm.member_role='GUARDIAN'))
        OR (type_f='CHILD' AND EXISTS(SELECT 1 FROM hon.family_members s JOIN hon.family_members gm ON gm.family_id=s.family_id AND gm.organization_id=org
          AND gm.school_id=school AND gm.member_role='GUARDIAN' AND gm.person_id<>h.person_id
          WHERE s.organization_id=org AND s.school_id=school AND s.person_id=h.person_id AND s.member_role IN ('STUDENT','DEPENDENT'))))
      AND (age_min IS NULL OR h.age >= age_min) AND (age_max IS NULL OR h.age <= age_max)
      AND (NOT no_belt OR h.belt_hi IS NULL)
      AND (tag_f IS NULL OR EXISTS(SELECT 1 FROM hon.contact_tags ct WHERE ct.organization_id=org AND ct.school_id=school AND ct.person_id=h.person_id AND ct.tag_key=tag_f))
      AND (rank_f IS NULL OR EXISTS(SELECT 1 FROM hon.student_profiles sp JOIN hon.student_curriculum_enrollments e
        ON e.student_profile_id=sp.id AND e.organization_id=org AND e.school_id=school AND e.status='ACTIVE' AND e.current_rank_id=rank_f
        WHERE sp.person_id=h.person_id AND sp.organization_id=org AND sp.school_id=school))
  ), page AS (
    SELECT h.* FROM hits h LEFT JOIN anchor a ON true
    WHERE ((seg='ALL' AND h.segment<>'ARCHIVED') OR h.segment=seg)
      AND (after_id IS NULL OR (h.s_missing, h.s_key, h.s_text, h.family_name, h.given_name, h.created_at, h.person_id) > (a.s_missing, a.s_key, a.s_text, a.family_name, a.given_name, a.created_at, after_id))
    ORDER BY h.s_missing, h.s_key, h.s_text, h.family_name, h.given_name, h.created_at, h.person_id LIMIT lim + 1
  ), shown AS (SELECT * FROM page ORDER BY s_missing, s_key, s_text, family_name, given_name, created_at, person_id LIMIT lim)
  SELECT (SELECT jsonb_build_object('ALL', count(*) FILTER (WHERE segment<>'ARCHIVED'), 'STUDENT', count(*) FILTER (WHERE segment='STUDENT'), 'TRIAL', count(*) FILTER (WHERE segment='TRIAL'),
      'PROSPECT', count(*) FILTER (WHERE segment='PROSPECT'), 'INACTIVE', count(*) FILTER (WHERE segment='INACTIVE'),
      'ARCHIVED', count(*) FILTER (WHERE segment='ARCHIVED')) FROM hits),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('personId', s.person_id, 'version', s.version, 'givenName', s.given_name, 'familyName', s.family_name,
      'email', s.email, 'phoneE164', s.phone_e164, 'segment', s.segment, 'planName', s.plan_name, 'planCode', s.plan_code, 'programName', s.program_name,
      'membershipEndsAt', CASE WHEN s.ends_at IS NULL THEN NULL ELSE to_char(s.ends_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
      'membershipState', s.m_state, 'age', s.age,
      'ranks', coalesce((SELECT jsonb_agg(jsonb_build_object('rank', btrim(r.name), 'color', CASE WHEN r.display_color ~* '^#[0-9a-f]{3,8}$' THEN r.display_color END)
          ORDER BY btrim(c.name), r.progression_order)
        FROM hon.student_profiles sp JOIN hon.student_curriculum_enrollments e ON e.student_profile_id=sp.id AND e.organization_id=org AND e.school_id=school AND e.status='ACTIVE'
        JOIN hon.curriculum_ranks r ON r.id=e.current_rank_id AND r.organization_id=org AND r.school_id=school
        JOIN hon.curricula c ON c.id=e.curriculum_id AND c.organization_id=org AND c.school_id=school
        WHERE sp.person_id=s.person_id AND sp.organization_id=org AND sp.school_id=school), '[]'::jsonb))
      ORDER BY s.s_missing, s.s_key, s.s_text, s.family_name, s.given_name, s.created_at, s.person_id), '[]'::jsonb) FROM shown s),
    (SELECT count(*) > lim FROM page), (SELECT count(*)=1 FROM anchor)
    INTO counts, rows_json, more, anchored;
  -- C4-2: the cursor's person must still be in this school's list snapshot.
  IF after_id IS NOT NULL AND NOT anchored THEN RAISE EXCEPTION 'SCHOOL_CONTACTS_STALE_CURSOR' USING ERRCODE='22023'; END IF;

  IF with_options THEN
    options:=jsonb_build_object(
      'ranks', coalesce((SELECT jsonb_agg(jsonb_build_object('rankId', r.id, 'curriculum', btrim(c.name), 'rank', btrim(r.name)) ORDER BY btrim(c.name), c.id, r.progression_order)
        FROM (SELECT r.* FROM hon.curriculum_ranks r WHERE r.organization_id=org AND r.school_id=school ORDER BY r.curriculum_id, r.progression_order LIMIT 200) r
        JOIN hon.curricula c ON c.id=r.curriculum_id AND c.organization_id=org AND c.school_id=school), '[]'::jsonb),
      'programs', coalesce((SELECT jsonb_agg(jsonb_build_object('programId', g.id, 'name', btrim(g.name)) ORDER BY g.display_order, btrim(g.name), g.id)
        FROM (SELECT * FROM hon.programs g WHERE g.organization_id=org AND g.school_id=school ORDER BY g.display_order, btrim(g.name), g.id LIMIT 100) g), '[]'::jsonb),
      'plans', coalesce((SELECT jsonb_agg(jsonb_build_object('planId', v.plan_id, 'name', btrim(v.display_name)) ORDER BY btrim(v.display_name), v.plan_id)
        FROM (SELECT DISTINCT ON (v.plan_id) v.plan_id, v.display_name FROM hon.membership_plan_versions v
          WHERE v.organization_id=org AND v.school_id=school ORDER BY v.plan_id, v.version DESC LIMIT 100) v), '[]'::jsonb),
      'tags', coalesce((SELECT jsonb_agg(t.tag ORDER BY t.tag_key)
        FROM (SELECT DISTINCT ON (ct.tag_key) ct.tag_key, ct.tag FROM hon.contact_tags ct WHERE ct.organization_id=org AND ct.school_id=school
          AND ct.tag ~ tag_re ORDER BY ct.tag_key, ct.added_at, ct.tag LIMIT 100) t), '[]'::jsonb));
  END IF;

  RETURN jsonb_build_object('generatedAt', to_char(as_of AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'segment', seg,
    'counts', counts, 'rows', rows_json, 'hasMore', more, 'options', options);
END $function$

;

CREATE OR REPLACE FUNCTION hon.read_school_membership_plan_catalog(subject text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); result jsonb;
BEGIN
  PERFORM hon.require_membership_plan_manager(subject);
  SELECT jsonb_build_object(
    'plans',coalesce((SELECT jsonb_agg(hon.membership_plan_version_summary(h.id,h.current_version)
        || jsonb_build_object('programName',(SELECT left(g.name,200) FROM hon.programs g WHERE g.id=v.program_id AND g.organization_id=org AND g.school_id=school)) ORDER BY h.plan_code)
      FROM hon.membership_plans h JOIN hon.membership_plan_versions v ON v.plan_id=h.id AND v.version=h.current_version
      WHERE h.organization_id=org AND h.school_id=school),'[]'::jsonb),
    'programs',coalesce((SELECT jsonb_agg(jsonb_build_object('programId',g.id,'name',left(g.name,200)) ORDER BY g.display_order,g.name,g.id)
      FROM hon.programs g WHERE g.organization_id=org AND g.school_id=school AND g.status NOT IN ('CANCELLED','COMPLETED')),'[]'::jsonb))
  INTO result;
  PERFORM hon.require_membership_plan_manager(subject);
  RETURN result;
END $function$

;

CREATE OR REPLACE FUNCTION hon.read_walkin_kiosk_settings(subject text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; x hon.walkin_kiosk_settings%ROWTYPE; result jsonb;
BEGIN
  actor:=hon.require_walkin_actor(subject,'walkin_kiosk.manage');
  SELECT * INTO x FROM hon.walkin_kiosk_settings s WHERE s.organization_id=org AND s.school_id=school;
  result:=jsonb_build_object('settings',CASE WHEN FOUND THEN hon.walkin_settings_json(x) ELSE NULL END,
    'pipelines',coalesce((SELECT jsonb_agg(jsonb_build_object('pipelineId',pl.id,'name',pl.name,
      'stages',coalesce((SELECT jsonb_agg(jsonb_build_object('stageId',st.id,'name',st.name) ORDER BY st.position,st.id) FROM hon.crm_pipeline_stages st
        WHERE st.pipeline_id=pl.id AND st.organization_id=org AND st.school_id=school),'[]'::jsonb)) ORDER BY pl.created_at,pl.id)
      FROM (SELECT * FROM hon.crm_pipelines y WHERE y.organization_id=org AND y.school_id=school ORDER BY y.created_at,y.id LIMIT 20) pl),'[]'::jsonb),
    -- T1: the programs a trial offer can name.
    'programs',coalesce((SELECT jsonb_agg(jsonb_build_object('programId',g.id,'name',g.name) ORDER BY g.display_order,g.name,g.id)
      FROM (SELECT * FROM hon.programs y WHERE y.organization_id=org AND y.school_id=school AND y.status<>'CANCELLED'
        AND NOT hon.demo_data_is_demo('programs',y.id) ORDER BY y.display_order,y.name,y.id LIMIT 50) g),'[]'::jsonb));
  IF hon.require_walkin_actor(subject,'walkin_kiosk.manage') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'WALKIN_KIOSK_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $function$

;

COMMIT;
