BEGIN;

-- 0810 Find money and Power hour (David, 2026-12-19: "Yes on 2"). Doc: docs/architecture/FIND_MONEY_AND_POWER_HOUR.md.
-- Read only: no table is added or written, nothing is sent, charged or scheduled, and no AI is called.
--
-- 1. hon.find_money_staff(subject, permission): PRIVATE. The direct human staff member (browser session, no Action Engine
--    request, no delegation, not HQ, no family-type role) at the session school with the school and organization ACTIVE, a
--    live HON entitlement (ESSENTIAL, CORE or COMPLETE: the 0331 reports rule) and, when permission is given, that exact
--    permission live at this school. Returns the principal or NULL; never raises.
-- 2. hon.find_money_sections(org, school, at, tuition, renewals, trials): PRIVATE school facts, also used by the daily
--    briefing (3). Callers prove authority first.
--      past due   per billing account and currency: ISSUED invoices past their due time with an unpaid balance after
--                 unvoided 0240 payment records (the 0240/0259 rule); the payer is the account's responsible person.
--      renewals   0686 hon.school_renewals_due over [at-30 days, at+30 days): OPEN (term ends in the next 30 days, not
--                 renewed) and LAPSED (ended in the last 30 days, not renewed, not cancelled). Price from the plan selection.
--      trials     OPEN leads whose latest TRIAL appointment started in the last 30 days and is COMPLETED or NO_SHOW, with no
--                 later SCHEDULED appointment, and nobody joined: no non-draft membership for the lead's person, anyone in
--                 that person's families, or a child enrolled from this lead (0176 guardian-child enrollment).
--    Lists hold at most 25 rows; counts and totals are complete.
-- 3. hon.school_briefing_daily_figures (0756, same signature) gains four figures after its eight (12 is the email limit):
--    Past due, Renewals in 30 days, Trials to follow up, People to call (distinct people across those three). Counts and
--    totals only; built after the recipient's own Command Center read (0756 rule), like the Revenue figure.
-- 4. hon.read_school_find_money(subject, input): the single new runtime entry point. Sections need, each separately:
--    past due the 0240 tuition reader rule; renewals billing.membership.read; trials crm.lead.read; students at risk Maya's
--    own 0259 read (retention.review.read with the COMPLETE entitlement), called as-is; phone numbers people.read (the 0521
--    contacts rule). A hidden
--    section is {"available": false}. The call list (Power hour) ranks up to 20 people from the visible sections, one row per
--    person with every reason. Every section's authority is proved again after the read; any change returns nothing.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.school_renewals_due(uuid,uuid,timestamptz,timestamptz,timestamptz)') IS NULL
    OR to_regprocedure('hon.read_maya_at_risk_students(text,jsonb)') IS NULL OR to_regprocedure('hon.maya_reader_sees_tuition(text)') IS NULL
    OR to_regprocedure('hon.school_briefing_daily_figures(uuid,uuid,timestamptz,timestamptz,date,jsonb)') IS NULL
    OR to_regprocedure('hon.school_briefing_money(jsonb)') IS NULL OR to_regprocedure('hon.saas_ts(timestamptz)') IS NULL
    OR (SELECT count(*) FROM hon.permissions WHERE code IN ('billing.membership.read','crm.lead.read','people.read'))<>3 THEN
    RAISE EXCEPTION '0810 requires 0240, 0259, 0686 and 0756'; END IF;
END $$;

CREATE FUNCTION hon.find_money_staff(subject text, permission text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid;
BEGIN
  IF (permission IS NOT NULL AND permission NOT IN ('billing.membership.read','crm.lead.read','people.read'))
    OR subject IS NULL OR length(subject) NOT BETWEEN 1 AND 200 OR btrim(subject)<>subject
    OR subject IS DISTINCT FROM current_setting('app.hon_external_subject',true)
    OR current_setting('app.hon_principal_type',true) IS DISTINCT FROM 'HUMAN_USER'
    OR current_setting('app.hon_source',true) IS DISTINCT FROM 'HUMAN_UI'
    OR nullif(current_setting('app.hon_action_request_id',true),'') IS NOT NULL
    OR nullif(current_setting('app.hon_delegated_by_principal_id',true),'') IS NOT NULL
    OR org IS NULL OR school IS NULL THEN RETURN NULL; END IF;
  SELECT p.id INTO actor FROM hon.users u JOIN hon.principals p ON p.user_id=u.id
  WHERE u.external_subject=subject AND p.id=nullif(current_setting('app.hon_principal_id',true),'')::uuid
    AND p.principal_type='HUMAN_USER' AND p.is_active
    AND (SELECT count(*) FROM hon.principals x WHERE x.user_id=u.id AND x.is_active)=1
    AND EXISTS(SELECT 1 FROM hon.organizations o WHERE o.id=org AND o.status='ACTIVE')
    AND EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=school AND s.organization_id=org AND s.status='ACTIVE')
    AND NOT EXISTS(SELECT 1 FROM hon.hq_operator_grants h WHERE h.principal_id=p.id)
    AND NOT EXISTS(SELECT 1 FROM hon.family_access_grants f WHERE f.principal_id=p.id AND f.effective_from<=clock_timestamp() AND (f.effective_until IS NULL OR f.effective_until>clock_timestamp()))
    AND NOT EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      WHERE g.principal_id=p.id AND g.revoked_at IS NULL AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
        AND r.code ~* '^(PARENT|GUARDIAN|STUDENT|FAMILY|HQ|HON_|PLATFORM|SYSTEM)')
    AND hon.staff_member_eligible(p.id,org,school)
    AND EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      LEFT JOIN hon.role_permissions rp ON rp.role_id=r.id AND rp.organization_id=r.organization_id
      WHERE g.principal_id=p.id AND g.organization_id=org AND g.school_id=school AND g.revoked_at IS NULL
        AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
        AND (r.management_school_id IS NULL OR r.management_school_id=school)
        AND r.code !~* '^(PARENT|GUARDIAN|STUDENT|FAMILY|HQ|HON_|PLATFORM|SYSTEM)'
        AND (permission IS NULL OR rp.permission_code=permission))
    AND EXISTS(SELECT 1 FROM hon.organization_entitlements e WHERE e.organization_id=org AND e.status='ACTIVE'
      AND e.tier IN ('ESSENTIAL','CORE','COMPLETE') AND e.effective_from<=clock_timestamp() AND (e.effective_until IS NULL OR e.effective_until>clock_timestamp()));
  RETURN actor;
END $$;

CREATE FUNCTION hon.find_money_person_name(p_person uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT coalesce(nullif(left(btrim(coalesce(pp.given_name,'')||' '||coalesce(pp.family_name,'')),200),''),'Unnamed contact')
  FROM hon.people pp WHERE pp.id=p_person
$$;

CREATE FUNCTION hon.find_money_sections(org uuid, school uuid, at timestamptz, tuition boolean, renewals boolean, trials boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE tz text; today date; pd jsonb; rn jsonb; tr jsonb;
BEGIN
  SELECT s.timezone INTO tz FROM hon.schools s WHERE s.id=school AND s.organization_id=org;
  IF tz IS NULL THEN RAISE EXCEPTION 'SCHOOL_NOT_FOUND' USING ERRCODE='42501'; END IF;
  today:=(at AT TIME ZONE tz)::date;

  IF tuition THEN
    WITH owed AS (
      SELECT i.billing_account_id, i.currency::text currency, i.due_at,
        i.total_minor-(SELECT coalesce(sum(x.amount_minor),0) FROM hon.invoice_payment_records x WHERE x.invoice_id=i.id AND x.voided_at IS NULL) balance
      FROM hon.invoices i
      WHERE i.organization_id=org AND i.school_id=school AND i.status='ISSUED' AND i.due_at IS NOT NULL AND i.due_at<at),
    acct AS (
      SELECT o.billing_account_id, o.currency, sum(o.balance)::bigint balance, count(*)::integer n, min(o.due_at) oldest
      FROM owed o WHERE o.balance>0 GROUP BY o.billing_account_id, o.currency),
    rows AS (
      SELECT b.responsible_person_id person_id, a.* FROM acct a
      JOIN hon.billing_accounts b ON b.id=a.billing_account_id AND b.organization_id=org AND b.school_id=school)
    SELECT jsonb_build_object('available',true,'count',(SELECT count(*) FROM rows),
      'totals',coalesce((SELECT jsonb_agg(jsonb_build_object('currency',t.currency,'balanceMinor',t.total,'count',t.n) ORDER BY t.currency)
        FROM (SELECT currency, sum(balance)::bigint total, count(*)::integer n FROM rows GROUP BY currency) t),'[]'::jsonb),
      'items',coalesce((SELECT jsonb_agg(jsonb_build_object('personId',r.person_id,'name',hon.find_money_person_name(r.person_id),
          'balanceMinor',r.balance,'currency',r.currency,'invoiceCount',r.n,
          'oldestDueOn',to_char((r.oldest AT TIME ZONE tz)::date,'YYYY-MM-DD'),
          'daysLate',greatest(today-(r.oldest AT TIME ZONE tz)::date,0)) ORDER BY r.balance DESC, r.billing_account_id)
        FROM (SELECT * FROM rows ORDER BY balance DESC, billing_account_id LIMIT 25) r),'[]'::jsonb))
    INTO pd;
  ELSE pd:=jsonb_build_object('available',false); END IF;

  IF renewals THEN
    WITH d AS (
      SELECT x.membership_id, x.participant_person_id person_id, x.outcome, x.due_at, x.price_minor, x.currency,
        (x.due_at AT TIME ZONE tz)::date-today days_left
      FROM hon.school_renewals_due(org, school, at-interval '30 days', at+interval '30 days', at) x
      WHERE x.outcome IN ('OPEN','LAPSED'))
    SELECT jsonb_build_object('available',true,
      'dueCount',(SELECT count(*) FROM d WHERE outcome='OPEN'),'lapsedCount',(SELECT count(*) FROM d WHERE outcome='LAPSED'),
      'items',coalesce((SELECT jsonb_agg(jsonb_build_object('personId',r.person_id,'name',hon.find_money_person_name(r.person_id),
          'membershipId',r.membership_id,'endsOn',to_char((r.due_at AT TIME ZONE tz)::date,'YYYY-MM-DD'),'daysLeft',r.days_left,
          'status',CASE r.outcome WHEN 'OPEN' THEN 'DUE' ELSE 'LAPSED' END,'priceMinor',r.price_minor,'currency',r.currency)
          ORDER BY (r.outcome='OPEN'), abs(r.days_left), r.membership_id)
        FROM (SELECT * FROM d ORDER BY (outcome='OPEN'), abs(days_left), membership_id LIMIT 25) r),'[]'::jsonb))
    INTO rn;
  ELSE rn:=jsonb_build_object('available',false); END IF;

  IF trials THEN
    WITH last_trial AS (
      SELECT DISTINCT ON (a.crm_lead_id) a.crm_lead_id, a.status::text status, a.starts_at
      FROM hon.crm_appointments a
      WHERE a.organization_id=org AND a.school_id=school AND a.appointment_type='TRIAL' AND a.status<>'CANCELLED'
      ORDER BY a.crm_lead_id, a.starts_at DESC, a.id),
    t AS (
      SELECT l.id lead_id, l.primary_person_id person_id, lt.status, lt.starts_at
      FROM last_trial lt JOIN hon.crm_leads l ON l.id=lt.crm_lead_id AND l.organization_id=org AND l.school_id=school AND l.status='OPEN'
      WHERE lt.status IN ('COMPLETED','NO_SHOW') AND lt.starts_at>=at-interval '30 days' AND lt.starts_at<=at
        AND NOT EXISTS(SELECT 1 FROM hon.crm_appointments n WHERE n.crm_lead_id=l.id AND n.organization_id=org AND n.school_id=school
          AND n.status='SCHEDULED' AND n.starts_at>lt.starts_at)
        AND NOT EXISTS(SELECT 1 FROM hon.memberships m WHERE m.organization_id=org AND m.school_id=school AND m.state<>'DRAFT'
          AND (m.participant_person_id=l.primary_person_id
            OR m.participant_person_id IN (SELECT f2.person_id FROM hon.family_members f1
              JOIN hon.family_members f2 ON f2.family_id=f1.family_id AND f2.organization_id=org AND f2.school_id=school
              WHERE f1.organization_id=org AND f1.school_id=school AND f1.person_id=l.primary_person_id)
            OR m.participant_person_id IN (SELECT c.child_person_id FROM hon.crm_guardian_child_enrolled_children c
              WHERE c.organization_id=org AND c.school_id=school AND c.source_lead_id=l.id))))
    SELECT jsonb_build_object('available',true,'count',(SELECT count(*) FROM t),
      'items',coalesce((SELECT jsonb_agg(jsonb_build_object('personId',r.person_id,'leadId',r.lead_id,'name',hon.find_money_person_name(r.person_id),
          'trialOn',to_char((r.starts_at AT TIME ZONE tz)::date,'YYYY-MM-DD'),'outcome',r.status)
          ORDER BY (r.status<>'COMPLETED'), r.starts_at DESC, r.lead_id)
        FROM (SELECT * FROM t ORDER BY (status<>'COMPLETED'), starts_at DESC, lead_id LIMIT 25) r),'[]'::jsonb))
    INTO tr;
  ELSE tr:=jsonb_build_object('available',false); END IF;

  RETURN jsonb_build_object('localToday',to_char(today,'YYYY-MM-DD'),'pastDue',pd,'renewals',rn,'trials',tr);
END $$;

-- How many distinct people the three record sections name in full (not only their first 25 rows): the briefing's
-- "People to call". Same rules as find_money_sections; callers prove authority first.
CREATE FUNCTION hon.find_money_people_count(org uuid, school uuid, at timestamptz) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT count(DISTINCT z.p)::integer FROM (
    SELECT b.responsible_person_id p FROM hon.invoices i
      JOIN hon.billing_accounts b ON b.id=i.billing_account_id AND b.organization_id=org AND b.school_id=school
      WHERE i.organization_id=org AND i.school_id=school AND i.status='ISSUED' AND i.due_at IS NOT NULL AND i.due_at<at
        AND i.total_minor>(SELECT coalesce(sum(x.amount_minor),0) FROM hon.invoice_payment_records x WHERE x.invoice_id=i.id AND x.voided_at IS NULL)
    UNION ALL
    SELECT d.participant_person_id FROM hon.school_renewals_due(org, school, at-interval '30 days', at+interval '30 days', at) d
      WHERE d.outcome IN ('OPEN','LAPSED')
    UNION ALL
    SELECT l.primary_person_id FROM hon.crm_leads l
      JOIN LATERAL (SELECT a.status, a.starts_at FROM hon.crm_appointments a WHERE a.crm_lead_id=l.id AND a.organization_id=org AND a.school_id=school
        AND a.appointment_type='TRIAL' AND a.status<>'CANCELLED' ORDER BY a.starts_at DESC, a.id LIMIT 1) lt ON true
      WHERE l.organization_id=org AND l.school_id=school AND l.status='OPEN'
        AND lt.status IN ('COMPLETED','NO_SHOW') AND lt.starts_at>=at-interval '30 days' AND lt.starts_at<=at
        AND NOT EXISTS(SELECT 1 FROM hon.crm_appointments n WHERE n.crm_lead_id=l.id AND n.organization_id=org AND n.school_id=school
          AND n.status='SCHEDULED' AND n.starts_at>lt.starts_at)
        AND NOT EXISTS(SELECT 1 FROM hon.memberships m WHERE m.organization_id=org AND m.school_id=school AND m.state<>'DRAFT'
          AND (m.participant_person_id=l.primary_person_id
            OR m.participant_person_id IN (SELECT f2.person_id FROM hon.family_members f1
              JOIN hon.family_members f2 ON f2.family_id=f1.family_id AND f2.organization_id=org AND f2.school_id=school
              WHERE f1.organization_id=org AND f1.school_id=school AND f1.person_id=l.primary_person_id)
            OR m.participant_person_id IN (SELECT c.child_person_id FROM hon.crm_guardian_child_enrolled_children c
              WHERE c.organization_id=org AND c.school_id=school AND c.source_lead_id=l.id)))) z
$$;

-- True when the reader may run Maya's at-risk read (0259 rule); never raises.
CREATE FUNCTION hon.find_money_sees_risk(subject text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  PERFORM hon.require_maya_actor(subject,'retention.review.read'); RETURN true;
EXCEPTION WHEN insufficient_privilege THEN RETURN false;
END $$;

-- The 0756 daily figures, unchanged, plus four Find money figures (school totals as of the build time, no names).
CREATE OR REPLACE FUNCTION hon.school_briefing_daily_figures(p_org uuid, p_school uuid, p_from timestamptz, p_to timestamptz, p_day date, p_metrics jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  WITH fm AS (SELECT hon.find_money_sections(p_org, p_school, clock_timestamp(), true, true, true) s)
  SELECT jsonb_build_array(
    jsonb_build_object('label', 'New leads', 'value', (SELECT count(*) FROM hon.crm_leads l
      WHERE l.organization_id = p_org AND l.school_id = p_school AND l.created_at >= p_from AND l.created_at < p_to)::text),
    jsonb_build_object('label', 'New sign-ups', 'value', (SELECT count(*) FROM hon.memberships m
      WHERE m.organization_id = p_org AND m.school_id = p_school AND m.state <> 'DRAFT'
        AND m.term_started_at >= p_from AND m.term_started_at < p_to)::text),
    jsonb_build_object('label', 'Cancellations', 'value', (SELECT count(DISTINCT a.entity_id) FROM hon.audit_events a
      WHERE a.organization_id = p_org AND a.school_id = p_school AND a.action_code = 'billing.membership.cancel'
        AND a.result = 'SUCCEEDED' AND a.entity_type = 'MEMBERSHIP' AND a.occurred_at >= p_from AND a.occurred_at < p_to)::text),
    jsonb_build_object('label', 'Revenue', 'value', hon.school_briefing_money((SELECT jsonb_agg(jsonb_build_object('currency', z.currency, 'minor', z.minor))
      FROM (SELECT y.currency, sum(y.minor) AS minor FROM (
          SELECT r.currency::text AS currency, r.amount_minor::bigint AS minor FROM hon.invoice_payment_records r
            WHERE r.organization_id = p_org AND r.school_id = p_school AND r.voided_at IS NULL AND r.received_on = p_day
          UNION ALL
          SELECT x.currency::text, x.amount_minor::bigint FROM hon.payment_attempts x
            WHERE x.organization_id = p_org AND x.school_id = p_school AND x.state = 'SUCCEEDED'
              AND coalesce(x.reconciled_at, x.initiated_at) >= p_from AND coalesce(x.reconciled_at, x.initiated_at) < p_to) y
        GROUP BY y.currency) z))),
    jsonb_build_object('label', 'Appointments booked', 'value', (SELECT count(*) FROM hon.crm_appointments c
      WHERE c.organization_id = p_org AND c.school_id = p_school AND c.created_at >= p_from AND c.created_at < p_to)::text),
    jsonb_build_object('label', 'Check-ins', 'value', (SELECT count(*) FROM hon.class_sessions cs
      JOIN hon.attendance_records ar ON ar.class_session_id = cs.id AND ar.organization_id = p_org AND ar.school_id = p_school
      WHERE cs.organization_id = p_org AND cs.school_id = p_school AND cs.status <> 'CANCELLED'
        AND cs.starts_at >= p_from AND cs.starts_at < p_to AND ar.status IN ('PRESENT','LATE','MAKEUP'))::text),
    jsonb_build_object('label', 'New reviews', 'value', (SELECT count(*) FROM hon.school_google_reviews g
      WHERE g.organization_id = p_org AND g.school_id = p_school AND g.reviewed_at >= p_from AND g.reviewed_at < p_to)::text),
    jsonb_build_object('label', 'Open tasks', 'value', CASE
      WHEN p_metrics->'outstandingWorkItems'->>'availability' = 'AVAILABLE' AND jsonb_typeof(p_metrics->'outstandingWorkItems'->'count') = 'number'
        THEN p_metrics->'outstandingWorkItems'->>'count' ELSE 'not available yet' END),
    jsonb_build_object('label', 'Past due', 'value', left(CASE WHEN (fm.s->'pastDue'->>'count')::integer = 0 THEN 'none'
      ELSE hon.school_briefing_money((SELECT jsonb_agg(jsonb_build_object('currency', t->>'currency', 'minor', (t->>'balanceMinor')::bigint))
          FROM jsonb_array_elements(fm.s->'pastDue'->'totals') t))
        || ' (' || (fm.s->'pastDue'->>'count') || CASE WHEN (fm.s->'pastDue'->>'count')::integer = 1 THEN ' account)' ELSE ' accounts)' END END, 60)),
    jsonb_build_object('label', 'Renewals in 30 days', 'value', fm.s->'renewals'->>'dueCount'),
    jsonb_build_object('label', 'Trials to follow up', 'value', fm.s->'trials'->>'count'),
    jsonb_build_object('label', 'People to call', 'value', hon.find_money_people_count(p_org, p_school, clock_timestamp())::text))
  FROM fm
$$;

CREATE FUNCTION hon.read_school_find_money(subject text, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); at timestamptz:=clock_timestamp();
  actor uuid; tuition boolean; renewals boolean; trials boolean; risk boolean; phones boolean; maya jsonb; s jsonb; ar jsonb; calls jsonb;
BEGIN
  actor:=hon.find_money_staff(subject,NULL);
  IF actor IS NULL THEN RAISE EXCEPTION 'FIND_MONEY_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p<>'{}'::jsonb THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  tuition:=hon.maya_reader_sees_tuition(subject);
  renewals:=hon.find_money_staff(subject,'billing.membership.read') IS NOT NULL;
  trials:=hon.find_money_staff(subject,'crm.lead.read') IS NOT NULL;
  phones:=hon.find_money_staff(subject,'people.read') IS NOT NULL;
  risk:=hon.find_money_sees_risk(subject);
  IF risk THEN maya:=hon.read_maya_at_risk_students(subject,'{}'::jsonb); END IF;
  IF NOT (tuition OR renewals OR trials OR risk) THEN RAISE EXCEPTION 'FIND_MONEY_FORBIDDEN' USING ERRCODE='42501'; END IF;

  s:=hon.find_money_sections(org, school, at, tuition, renewals, trials);
  IF risk THEN
    SELECT jsonb_build_object('available',true,'highCount',coalesce((maya->'counts'->>'HIGH')::integer,0),
        'mediumCount',coalesce((maya->'counts'->>'MEDIUM')::integer,0),
        'items',coalesce(jsonb_agg(jsonb_build_object('personId',m.participant_person_id,'name',hon.find_money_person_name(m.participant_person_id),
          'membershipId',m.id,'level',x->>'level','score',(x->>'score')::integer,'suggestedNextStep',x->>'suggestedNextStep') ORDER BY n),'[]'::jsonb))
      INTO ar
    FROM (SELECT x, n FROM jsonb_array_elements(maya->'items') WITH ORDINALITY e(x,n) WHERE x->>'level' IN ('HIGH','MEDIUM') ORDER BY n LIMIT 25) z
    JOIN hon.memberships m ON m.id=(z.x->>'membershipId')::uuid AND m.organization_id=org AND m.school_id=school;
  ELSE ar:=jsonb_build_object('available',false); END IF;

  -- Power hour: every visible person, at their best bucket, with up to four reasons in bucket order.
  WITH c AS (
    SELECT (e->>'personId')::uuid person_id, 1 bucket, -(e->>'balanceMinor')::numeric k,
      jsonb_build_object('kind','PAST_DUE','balanceMinor',(e->>'balanceMinor')::bigint,'currency',e->>'currency','daysLate',(e->>'daysLate')::integer) reason
    FROM jsonb_array_elements(CASE WHEN tuition THEN s->'pastDue'->'items' ELSE '[]'::jsonb END) e
    UNION ALL
    SELECT (e->>'personId')::uuid, 2, CASE WHEN e->>'outcome'='COMPLETED' THEN 0 ELSE 100000 END-((e->>'trialOn')::date-'2000-01-01'::date)::numeric/1000000,
      jsonb_build_object('kind','TRIAL','outcome',e->>'outcome','trialOn',e->>'trialOn')
    FROM jsonb_array_elements(CASE WHEN trials THEN s->'trials'->'items' ELSE '[]'::jsonb END) e
    UNION ALL
    SELECT (e->>'personId')::uuid,
      CASE WHEN e->>'status'='LAPSED' THEN 3 WHEN (e->>'daysLeft')::integer<=14 THEN 4 ELSE 6 END,
      CASE WHEN e->>'status'='LAPSED' THEN -(e->>'daysLeft')::numeric ELSE (e->>'daysLeft')::numeric END,
      jsonb_build_object('kind',CASE WHEN e->>'status'='LAPSED' THEN 'RENEWAL_LAPSED' ELSE 'RENEWAL_DUE' END,'endsOn',e->>'endsOn','daysLeft',(e->>'daysLeft')::integer)
    FROM jsonb_array_elements(CASE WHEN renewals THEN s->'renewals'->'items' ELSE '[]'::jsonb END) e
    UNION ALL
    SELECT (e->>'personId')::uuid, CASE WHEN e->>'level'='HIGH' THEN 5 ELSE 7 END, -(e->>'score')::numeric,
      jsonb_build_object('kind','AT_RISK','level',e->>'level','score',(e->>'score')::integer)
    FROM jsonb_array_elements(CASE WHEN risk THEN ar->'items' ELSE '[]'::jsonb END) e),
  ranked AS (SELECT c.*, row_number() OVER (PARTITION BY c.person_id ORDER BY c.bucket, c.k) rn FROM c),
  people AS (
    SELECT r.person_id, min(r.bucket) bucket, (array_agg(r.k ORDER BY r.bucket, r.k))[1] k,
      jsonb_agg(r.reason ORDER BY r.bucket, r.k) FILTER (WHERE r.rn<=4) reasons
    FROM ranked r GROUP BY r.person_id
    ORDER BY min(r.bucket), (array_agg(r.k ORDER BY r.bucket, r.k))[1], r.person_id LIMIT 20)
  SELECT coalesce(jsonb_agg(jsonb_build_object('personId',x.person_id,'name',hon.find_money_person_name(x.person_id),
      'phone',CASE WHEN phones THEN (SELECT pp.phone_e164 FROM hon.people pp WHERE pp.id=x.person_id AND pp.organization_id=org AND pp.school_id=school) END,
      'reasons',x.reasons,
      'opener',CASE x.reasons->0->>'kind' WHEN 'PAST_DUE' THEN 'COLLECT_BALANCE'
        WHEN 'TRIAL' THEN CASE WHEN x.reasons->0->>'outcome'='COMPLETED' THEN 'BOOK_ENROLLMENT_TALK' ELSE 'REBOOK_TRIAL' END
        WHEN 'RENEWAL_LAPSED' THEN 'WIN_BACK' WHEN 'RENEWAL_DUE' THEN 'RENEWAL_TALK' ELSE 'CHECK_IN' END)
    ORDER BY x.bucket, x.k, x.person_id),'[]'::jsonb) INTO calls FROM people x;

  -- Authority is proved again after the read; any change returns nothing.
  IF hon.find_money_staff(subject,NULL) IS DISTINCT FROM actor OR hon.maya_reader_sees_tuition(subject) IS DISTINCT FROM tuition
    OR (hon.find_money_staff(subject,'billing.membership.read') IS NOT NULL) IS DISTINCT FROM renewals
    OR (hon.find_money_staff(subject,'crm.lead.read') IS NOT NULL) IS DISTINCT FROM trials
    OR (hon.find_money_staff(subject,'people.read') IS NOT NULL) IS DISTINCT FROM phones
    OR hon.find_money_sees_risk(subject) IS DISTINCT FROM risk THEN
    RAISE EXCEPTION 'FIND_MONEY_FORBIDDEN' USING ERRCODE='42501'; END IF;

  RETURN jsonb_build_object('schemaVersion','FIND_MONEY_V1','asOf',hon.saas_ts(at),'localToday',s->>'localToday',
    'pastDue',s->'pastDue','renewals',s->'renewals','trials',s->'trials','atRisk',ar,'callList',calls,'phonesShown',phones);
END $$;
COMMENT ON FUNCTION hon.read_school_find_money(text,jsonb) IS
'Direct HUMAN_UI read-only Find money list and Power hour call list for the current school (0810): past due, renewals, trials not joined and Maya at-risk students, each behind its own permission. No DML, no AI.';

DO $$ DECLARE r text; f text;
  fns text[]:=ARRAY['hon.find_money_staff(text,text)','hon.find_money_person_name(uuid)',
    'hon.find_money_sections(uuid,uuid,timestamptz,boolean,boolean,boolean)','hon.find_money_people_count(uuid,uuid,timestamptz)',
    'hon.find_money_sees_risk(text)','hon.read_school_find_money(text,jsonb)',
    'hon.school_briefing_daily_figures(uuid,uuid,timestamptz,timestamptz,date,jsonb)'];
BEGIN
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_find_money(text,jsonb) TO hon_runtime;
  END IF;
END $$;

COMMIT;
