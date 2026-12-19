BEGIN;

-- Contact custom fields part 2 (0804, allocated by the coordinator 2026-12-16). Owner (David, 2026-12-16 21:44Z): "make both"
-- (custom fields as merge tags and in list filters). Spec: docs/architecture/SCHOOL_CONTACT_CUSTOM_FIELDS.md, Part 2.
--   P1  {{field.<key>}} merge tags: the closed tag checks (blasts, templates, automations) accept a key of the F1 shape, and
--       hon.school_merge_fill fills it per recipient from the contact's value of the school's active field with that key
--       (YES_NO as Yes/No, DATE as "Jan 10, 2025"; unknown key, retired field or no value fills as nothing). The 0732/0738
--       fill triggers on communication_messages and work_items call school_merge_fill, so blasts and automations fill them.
--   P2  hon.read_school_contact_list takes fieldId (active field of the session school) and optional fieldValue. The answer
--       shape is unchanged.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regclass('hon.school_contact_field_values') IS NULL OR to_regprocedure('hon.school_merge_fill(text,uuid,uuid,uuid)') IS NULL
    OR to_regprocedure('hon.school_checkout_contact_strip(text)') IS NULL OR to_regprocedure('hon.read_school_contact_list(text,jsonb)') IS NULL THEN
    RAISE EXCEPTION '0804 requires 0732, 0736, 0738 and 0793'; END IF;
END $$;

-- P1: one field value as it reads in a message. Values are already one line without braces (F2).
CREATE FUNCTION hon.school_contact_field_display(f hon.school_contact_fields, v text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN v IS NULL THEN '' WHEN f.kind='YES_NO' THEN CASE v WHEN 'YES' THEN 'Yes' WHEN 'NO' THEN 'No' ELSE '' END
    WHEN f.kind='DATE' AND v ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN to_char(v::date,'Mon FMDD, YYYY')
    ELSE left(btrim(regexp_replace(v,'[\x00-\x1F\x7F{}]+',' ','g')),200) END
$$;
REVOKE ALL ON FUNCTION hon.school_contact_field_display(hon.school_contact_fields,text) FROM PUBLIC;

-- P1: the 0732 fill, then the field tags. Text without any tag is returned unchanged without reading anything.
CREATE OR REPLACE FUNCTION hon.school_merge_fill(p_text text, org uuid, school uuid, person uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v record; out_text text:=p_text; m text[];
BEGIN
  IF p_text IS NULL THEN RETURN p_text; END IF;
  IF p_text ~ '\{\{[ \t\n]*(child_name|belt|next_class|plan_name)[ \t\n]*\}\}' THEN
    SELECT * INTO v FROM hon.school_merge_values(org,school,person,statement_timestamp());
    out_text:=regexp_replace(regexp_replace(regexp_replace(regexp_replace(out_text,
      '\{\{[ \t\n]*child_name[ \t\n]*\}\}',replace(v.child_name,'\','\\'),'g'),
      '\{\{[ \t\n]*belt[ \t\n]*\}\}',replace(v.belt,'\','\\'),'g'),
      '\{\{[ \t\n]*next_class[ \t\n]*\}\}',replace(v.next_class,'\','\\'),'g'),
      '\{\{[ \t\n]*plan_name[ \t\n]*\}\}',replace(v.plan_name,'\','\\'),'g');
  END IF;
  -- Each distinct key once (at most 30 fields per school, so at most 30 distinct useful keys).
  FOR m IN SELECT DISTINCT x FROM regexp_matches(out_text,'\{\{[ \t\n]*field\.([a-z][a-z0-9_]{0,29})[ \t\n]*\}\}','g') x LOOP
    out_text:=regexp_replace(out_text,'\{\{[ \t\n]*field\.'||m[1]||'[ \t\n]*\}\}',
      replace(coalesce((SELECT hon.school_contact_field_display(f,fv.value) FROM hon.school_contact_fields f
        JOIN hon.school_contact_field_values fv ON fv.field_id=f.id AND fv.organization_id=org AND fv.school_id=school AND fv.person_id=person
        WHERE f.organization_id=org AND f.school_id=school AND f.field_key=m[1] AND f.archived_at IS NULL),''),'\','\\'),'g');
  END LOOP;
  RETURN out_text;
END $$;

-- P1: the closed tag checks accept {{field.<key>}}.
CREATE OR REPLACE FUNCTION hon.school_blast_text_ok(v jsonb,p_min integer,p_max integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT coalesce(jsonb_typeof(v)='string' AND (v#>>'{}') !~ '^[ \t\n\r]' AND (v#>>'{}') !~ '[ \t\n\r]$'
    AND length(v#>>'{}') BETWEEN p_min AND p_max AND (v#>>'{}') !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'
    AND regexp_replace(hon.school_checkout_contact_strip(v#>>'{}'),'\{\{(first_name|last_name|school_name|staff_name|child_name|belt|next_class|plan_name|field\.[a-z][a-z0-9_]{0,29})\}\}','','g') !~ '(\{\{|\}\})',false)
$$;
CREATE OR REPLACE FUNCTION hon.school_template_tags_ok(v text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT hon.school_checkout_contact_strip(v) !~ '^\{\{$' AND NOT EXISTS (SELECT 1 FROM regexp_matches(hon.school_checkout_contact_strip(v),'\{\{([^{}]*)\}\}','g') m
    WHERE btrim(m[1],E' \t\n') NOT IN ('first_name','last_name','school_name','staff_name','child_name','belt','next_class','plan_name')
      AND btrim(m[1],E' \t\n') !~ '^field\.[a-z][a-z0-9_]{0,29}$')
$$;
CREATE OR REPLACE FUNCTION hon.automation_text(p jsonb,p_min integer,p_max integer,p_merge boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT p IS NOT NULL AND jsonb_typeof(p)='string' AND (p#>>'{}')=btrim(p#>>'{}')
    AND length(p#>>'{}') BETWEEN p_min AND p_max AND (p#>>'{}') !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'
    AND (CASE WHEN p_merge THEN regexp_replace(hon.school_checkout_contact_strip(p#>>'{}'),'\{\{(first_name|school_name|program_name|trial_time|booking_link|staff_name|child_name|belt|next_class|plan_name|field\.[a-z][a-z0-9_]{0,29})\}\}','','g')
         ELSE p#>>'{}' END) !~ '(\{\{|\}\})'
$$;

-- P2
CREATE OR REPLACE FUNCTION hon.read_school_contact_list(p_subject text, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); as_of timestamptz:=statement_timestamp();
  seg text:='ALL'; needle text; rank_f uuid; program_f uuid; plan_f uuid; days integer; after_id uuid; with_options boolean:=false;
  sort_by text:='NAME'; member_f text; no_belt boolean:=false; ends_from date; ends_to date; age_min integer; age_max integer; tag_f text; type_f text;
  field_f hon.school_contact_fields; field_v text;
  tz text; today date; anchored boolean;
  rows_json jsonb; more boolean; counts jsonb; options jsonb:=NULL;
  lim constant integer:=50; uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  day_re constant text:='^[0-9]{4}-[0-9]{2}-[0-9]{2}$'; age_re constant text:='^(0|[1-9][0-9]{0,2})$';
  tag_re constant text:='^[A-Za-z0-9]([A-Za-z0-9 _-]{0,38}[A-Za-z0-9])?$';
BEGIN
  PERFORM hon.require_school_contacts_actor(p_subject);
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_input) k WHERE k NOT IN ('segment','query','rankId','programId','planId','endsWithinDays','afterId','options',
      'sort','membership','noBelt','endsFrom','endsTo','ageMin','ageMax','tag','contactType','fieldId','fieldValue'))
    OR (p_input ? 'segment' AND (jsonb_typeof(p_input->'segment')<>'string' OR p_input->>'segment' NOT IN ('ALL','STUDENT','TRIAL','PROSPECT','INACTIVE','ARCHIVED')))
    OR (p_input ? 'query' AND (jsonb_typeof(p_input->'query')<>'string' OR length(p_input->>'query') NOT BETWEEN 1 AND 100 OR p_input->>'query' ~ '[[:cntrl:]]'))
    OR EXISTS(SELECT 1 FROM unnest(ARRAY['rankId','programId','planId','afterId','fieldId']) k WHERE p_input ? k AND (jsonb_typeof(p_input->k)<>'string' OR lower(p_input->>k) !~ uuid_re))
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
    OR (p_input ? 'tag' AND (jsonb_typeof(p_input->'tag')<>'string' OR p_input->>'tag' !~ tag_re))
    -- 0804: a custom field value needs its field; the value is checked against the field below.
    OR (p_input ? 'fieldValue' AND (NOT p_input ? 'fieldId' OR jsonb_typeof(p_input->'fieldValue')<>'string'
      OR NOT hon.school_contact_field_line_ok(p_input->'fieldValue',200))) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  seg:=coalesce(p_input->>'segment','ALL'); needle:=nullif(btrim(p_input->>'query'),'');
  rank_f:=(p_input->>'rankId')::uuid; program_f:=(p_input->>'programId')::uuid; plan_f:=(p_input->>'planId')::uuid;
  days:=(p_input->>'endsWithinDays')::integer; after_id:=(p_input->>'afterId')::uuid; with_options:=coalesce((p_input->>'options')::boolean,false);
  sort_by:=coalesce(p_input->>'sort','NAME'); member_f:=p_input->>'membership'; no_belt:=p_input ? 'noBelt';
  ends_from:=(p_input->>'endsFrom')::date; ends_to:=(p_input->>'endsTo')::date;
  age_min:=(p_input->>'ageMin')::integer; age_max:=(p_input->>'ageMax')::integer; tag_f:=lower(p_input->>'tag'); type_f:=p_input->>'contactType';
  -- 0804: an active field of the session school, and a value that fits it.
  IF p_input ? 'fieldId' THEN
    SELECT * INTO field_f FROM hon.school_contact_fields f WHERE f.id=(p_input->>'fieldId')::uuid AND f.organization_id=org AND f.school_id=school
      AND f.archived_at IS NULL;
    field_v:=p_input->>'fieldValue';
    IF field_f.id IS NULL OR (field_v IS NOT NULL AND NOT hon.school_contact_field_value_ok(field_f,
        CASE WHEN field_f.kind='CHOICE' THEN (SELECT c FROM jsonb_array_elements_text(field_f.choices) c WHERE lower(c)=lower(field_v) LIMIT 1)
          WHEN field_f.kind='YES_NO' THEN upper(field_v) ELSE field_v END)) THEN
      RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  END IF;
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
      AND (field_f.id IS NULL OR EXISTS(SELECT 1 FROM hon.school_contact_field_values fv WHERE fv.organization_id=org AND fv.school_id=school
        AND fv.person_id=h.person_id AND fv.field_id=field_f.id
        AND (field_v IS NULL OR CASE WHEN field_f.kind='NUMBER' THEN fv.value::numeric=field_v::numeric ELSE lower(fv.value)=lower(field_v) END)))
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

COMMIT;
