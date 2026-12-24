BEGIN;

-- 0822 lead funnel report. Owner (David), 2026-12-23: "Ok build recommendations" (DojoChamp comparison item 3: a funnel
-- report from lead to intro to trial to member, by source and by staff member).
-- One read-only entry point, hon.read_lead_funnel_report(subject, input), for the session school only, with the 0331
-- authority (hon.require_school_reports_actor: a direct human at the session school with live reporting.view, an active
-- school and organization and an active HON entitlement; HQ, family and automated callers refused).
-- Input: {} or { days: 30 | 90 | 180 | 365 } (default 90). Definitions (one cohort: the leads created in the period):
--   lead       a CRM lead created in the last <days> days (up to now).
--   intro      the lead has an appointment (trial or intro/consultation) that was not cancelled, or was won.
--   trial      the lead attended an appointment (COMPLETED), or was won.
--   member     the lead was won.
--   Each step counts the leads that reached it or a later step, so the funnel never grows from one step to the next.
--   source     the lead's own source code, else its attribution's (0073), else UNKNOWN (the 0765 rule, without campaigns).
--   staff      who booked the lead's first appointment that was not cancelled (earliest created, then lowest id): a staff
--              member (HUMAN_USER) by name, or one "booked online or by HON" row (principalId null) for any other booker.
--              Leads never booked are not in the staff table (they stop at lead). Won leads with no booking are not either.
-- Rows: at most 50 sources (most leads first) and 50 staff (most intros first); truncated says when more exist; totals
-- cover every lead in the period. Counts and staff display names only: no lead names, contact details or ids of people.
-- Nothing is written, sent, charged or scheduled.

CREATE FUNCTION hon.read_lead_funnel_report(p_subject text, p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); s hon.schools%ROWTYPE;
  as_of timestamptz:=statement_timestamp(); days integer:=90; since timestamptz; totals jsonb; sources jsonb; staff jsonb;
  source_count integer; staff_count integer;
  utc constant text:='YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
BEGIN
  PERFORM hon.require_school_reports_actor(p_subject);
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_input) k WHERE k<>'days')
    OR (p_input ? 'days' AND (jsonb_typeof(p_input->'days')<>'number' OR (p_input->>'days') !~ '^(30|90|180|365)$')) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  IF p_input ? 'days' THEN days:=(p_input->>'days')::integer; END IF;
  since:=as_of - make_interval(days => days);
  SELECT * INTO s FROM hon.schools x WHERE x.id=school AND x.organization_id=org;

  WITH leads AS MATERIALIZED (
    SELECT l.id, (l.won_at IS NOT NULL) AS won, left(coalesce(nullif(l.source_code,''), nullif(a.source_code,''), 'UNKNOWN'), 80) AS source
    FROM hon.crm_leads l
    LEFT JOIN hon.crm_lead_attributions a ON a.lead_id=l.id AND a.organization_id=org AND a.school_id=school
    WHERE l.organization_id=org AND l.school_id=school AND l.created_at>=since AND l.created_at<=as_of
  ),
  steps AS MATERIALIZED (
    SELECT x.id, x.source, x.won,
      x.won OR EXISTS(SELECT 1 FROM hon.crm_appointments ap WHERE ap.organization_id=org AND ap.school_id=school AND ap.crm_lead_id=x.id
        AND ap.status<>'CANCELLED') AS intro,
      x.won OR EXISTS(SELECT 1 FROM hon.crm_appointments ap WHERE ap.organization_id=org AND ap.school_id=school AND ap.crm_lead_id=x.id
        AND ap.status='COMPLETED') AS trial,
      (SELECT ap.created_by_principal_id FROM hon.crm_appointments ap WHERE ap.organization_id=org AND ap.school_id=school AND ap.crm_lead_id=x.id
        AND ap.status<>'CANCELLED' ORDER BY ap.created_at, ap.id LIMIT 1) AS booker
    FROM leads x
  ),
  by_source AS (
    SELECT source, count(*) n, count(*) FILTER (WHERE intro) i, count(*) FILTER (WHERE trial) t, count(*) FILTER (WHERE won) w
    FROM steps GROUP BY source
  ),
  booked AS (
    SELECT CASE WHEN p.principal_type='HUMAN_USER' THEN p.id END AS staff_id,
      CASE WHEN p.principal_type='HUMAN_USER' THEN coalesce(nullif(btrim(left(regexp_replace(p.display_name,'[[:cntrl:]\u0080-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+',' ','g'),120)),''),'Staff') END AS name,
      x.trial, x.won
    FROM steps x LEFT JOIN hon.principals p ON p.id=x.booker WHERE x.booker IS NOT NULL
  ),
  by_staff AS (
    SELECT staff_id, min(name) AS name, count(*) i, count(*) FILTER (WHERE trial) t, count(*) FILTER (WHERE won) w FROM booked GROUP BY staff_id
  )
  SELECT
    jsonb_build_object('leads', (SELECT count(*) FROM steps), 'intro', (SELECT count(*) FROM steps WHERE intro),
      'trial', (SELECT count(*) FROM steps WHERE trial), 'member', (SELECT count(*) FROM steps WHERE won)),
    coalesce((SELECT jsonb_agg(jsonb_build_object('sourceCode', q.source, 'leads', q.n, 'intro', q.i, 'trial', q.t, 'member', q.w) ORDER BY q.n DESC, q.source)
      FROM (SELECT * FROM by_source ORDER BY n DESC, source LIMIT 50) q), '[]'::jsonb),
    (SELECT count(*) FROM by_source),
    coalesce((SELECT jsonb_agg(jsonb_build_object('principalId', q.staff_id, 'name', q.name, 'intro', q.i, 'trial', q.t, 'member', q.w)
        ORDER BY q.i DESC, q.name NULLS LAST, q.staff_id)
      FROM (SELECT * FROM by_staff ORDER BY i DESC, name NULLS LAST, staff_id LIMIT 50) q), '[]'::jsonb),
    (SELECT count(*) FROM by_staff)
  INTO totals, sources, source_count, staff, staff_count;

  RETURN jsonb_build_object('schoolId', school, 'schoolName', s.name, 'days', days,
    'from', to_char(since AT TIME ZONE 'UTC', utc), 'generatedAt', to_char(as_of AT TIME ZONE 'UTC', utc),
    'totals', totals, 'sources', sources, 'sourcesTruncated', source_count > 50, 'staff', staff, 'staffTruncated', staff_count > 50);
END $$;
COMMENT ON FUNCTION hon.read_lead_funnel_report(text,jsonb) IS
'Direct HUMAN_UI read-only lead funnel for the session school (0822): leads, intro, trial and member counts for leads created in the last 30/90/180/365 days, by source and by the staff member who booked. reporting.view; counts and staff names only; no DML.';

DO $$ DECLARE r text; BEGIN
  REVOKE ALL ON FUNCTION hon.read_lead_funnel_report(text,jsonb) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.read_lead_funnel_report(text,jsonb) FROM %I',r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_lead_funnel_report(text,jsonb) TO hon_runtime;
  END IF;
END $$;

COMMIT;
