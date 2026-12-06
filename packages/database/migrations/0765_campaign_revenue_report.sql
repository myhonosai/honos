BEGIN;

-- CR1 (0765, allocated by the coordinator 2026-12-06): the campaign-to-revenue report. Owner (David), 2026-12-06: "All
-- marked soon on website should be made live" (myhonos.com: "Campaign-to-revenue reporting"). Spec:
-- /mnt/project-files/website-soon/CAMPAIGN_REVENUE_SPEC.md.
-- One read-only entry point, hon.read_school_campaign_revenue(subject, input), for the session school only, with the 0331
-- authority (hon.require_school_reports_actor: a direct human at the session school with live reporting.view, an active
-- school and organization and an active HON entitlement; HQ, family and automated callers refused).
-- Input: {} or { days: 30 | 90 | 180 | 365 } (default 90). Definitions:
--   lead        a CRM lead created in the last <days> days (up to now).
--   channel     the HON campaign on the lead's attribution (0073) when there is one; otherwise its source code (the lead's
--               own, else the attribution's, else UNKNOWN) and, for Facebook lead ads (ZERNIO_META) and Google lead forms
--               (GOOGLE_ADS), the ad platform's campaign id when it is a plain id (letters, digits, _ . : -, up to 64).
--   first lead  each person's earliest lead in the period. Memberships and payments belong to first leads only.
--   linked      a membership is linked to a first lead when the lead's person is its participant or the responsible person
--               of its billing account, it is not a draft and it was created at or after the lead. A billing account is
--               linked when the person is its responsible person or the participant of one of its memberships.
--   collected   staff-recorded tuition payments (0240, not voided, recorded at or after the lead) and online payments that
--               succeeded (initiated at or after the lead) on invoices of a linked billing account. Gross, before refunds.
--   once        each membership and each payment counts once, for the earliest linked first lead (then lowest lead id).
-- Rows: at most 200 channels, most leads first; truncated says when more exist. totals cover every lead in the period.
-- Counts and money totals only: no names, contact details, people, invoices or payment rows leave this function.
-- Nothing is written, sent, charged or scheduled.

CREATE INDEX crm_leads_scope_created_idx ON hon.crm_leads (organization_id, school_id, created_at);

CREATE FUNCTION hon.read_school_campaign_revenue(p_subject text, p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); s hon.schools%ROWTYPE;
  as_of timestamptz:=statement_timestamp(); days integer:=90; since timestamptz; row_list jsonb; totals jsonb; channel_count integer;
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
    SELECT l.id, l.primary_person_id AS person, l.created_at, (l.won_at IS NOT NULL) AS won, a.campaign_id,
      coalesce(l.source_code, a.source_code, 'UNKNOWN') AS source,
      CASE coalesce(l.source_code, a.source_code)
        WHEN 'ZERNIO_META' THEN l.attribution->'zernio'->>'adCampaignId'
        WHEN 'GOOGLE_ADS' THEN l.attribution->'google'->>'campaignId' END AS ad_raw
    FROM hon.crm_leads l
    LEFT JOIN hon.crm_lead_attributions a ON a.lead_id=l.id AND a.organization_id=org AND a.school_id=school
    WHERE l.organization_id=org AND l.school_id=school AND l.created_at>=since AND l.created_at<=as_of
  ),
  keyed AS MATERIALIZED (
    SELECT x.*, CASE WHEN x.campaign_id IS NOT NULL THEN NULL
        WHEN x.ad_raw ~ '^[A-Za-z0-9_.:-]{1,64}$' THEN x.ad_raw END AS ad_campaign,
      row_number() OVER (PARTITION BY x.person ORDER BY x.created_at, x.id) AS nth
    FROM leads x
  ),
  firsts AS MATERIALIZED (SELECT k.id, k.person, k.created_at FROM keyed k WHERE k.nth=1),
  -- Billing accounts a first lead's person pays for or takes part in (any time; the money is filtered by date below).
  accounts AS MATERIALIZED (
    SELECT f.id AS lead_id, f.created_at, b.id AS account_id FROM firsts f
      JOIN hon.billing_accounts b ON b.organization_id=org AND b.school_id=school AND b.responsible_person_id=f.person
    UNION
    SELECT f.id, f.created_at, m.billing_account_id FROM firsts f
      JOIN hon.memberships m ON m.organization_id=org AND m.school_id=school AND m.participant_person_id=f.person
  ),
  joined AS (
    SELECT DISTINCT ON (m.id) m.id AS membership_id, f.id AS lead_id
    FROM firsts f
    JOIN hon.memberships m ON m.organization_id=org AND m.school_id=school AND m.state<>'DRAFT' AND m.created_at>=f.created_at
      AND m.created_at<=as_of
    LEFT JOIN hon.billing_accounts b ON b.id=m.billing_account_id AND b.organization_id=org AND b.school_id=school
    WHERE m.participant_person_id=f.person OR b.responsible_person_id=f.person
    ORDER BY m.id, f.created_at, f.id
  ),
  paid AS (
    SELECT DISTINCT ON (p.kind, p.id) p.kind, p.id, a.lead_id, p.currency, p.amount
    FROM (
      SELECT 'R'::text AS kind, r.id, i.billing_account_id, r.currency::text AS currency, r.amount_minor::bigint AS amount, r.recorded_at AS at
        FROM hon.invoice_payment_records r JOIN hon.invoices i ON i.id=r.invoice_id AND i.organization_id=org AND i.school_id=school
        WHERE r.organization_id=org AND r.school_id=school AND r.voided_at IS NULL AND r.recorded_at>=since AND r.recorded_at<=as_of
      UNION ALL
      SELECT 'O', p.id, i.billing_account_id, p.currency::text, p.amount_minor::bigint, p.initiated_at
        FROM hon.payment_attempts p JOIN hon.invoices i ON i.id=p.invoice_id AND i.organization_id=org AND i.school_id=school
        WHERE p.organization_id=org AND p.school_id=school AND p.state='SUCCEEDED' AND p.initiated_at>=since AND p.initiated_at<=as_of
    ) p
    JOIN accounts a ON a.account_id=p.billing_account_id AND p.at>=a.created_at
    ORDER BY p.kind, p.id, a.created_at, a.lead_id
  ),
  per_channel AS (
    SELECT k.campaign_id, CASE WHEN k.campaign_id IS NULL THEN k.source END AS source, k.ad_campaign,
      count(*) AS leads, count(*) FILTER (WHERE k.won) AS won,
      coalesce(sum((SELECT count(*) FROM joined j WHERE j.lead_id=k.id)), 0) AS memberships,
      array_agg(k.id) AS lead_ids
    FROM keyed k GROUP BY 1, 2, 3
  ),
  ranked AS (
    SELECT c.*, row_number() OVER (ORDER BY c.leads DESC, c.won DESC, c.campaign_id NULLS LAST, c.source, c.ad_campaign NULLS FIRST) AS pos
    FROM per_channel c
  )
  SELECT count(*)::integer,
    coalesce(jsonb_agg(jsonb_build_object(
      'kind', CASE WHEN r.campaign_id IS NULL THEN 'SOURCE' ELSE 'CAMPAIGN' END,
      'campaignId', r.campaign_id, 'campaignName', mc.name, 'campaignStatus', mc.status,
      'plannedBudgetMinor', mc.planned_budget_minor, 'budgetCurrency', mc.currency,
      'sourceCode', r.source, 'adCampaignId', r.ad_campaign,
      'leads', r.leads, 'won', r.won, 'newMemberships', r.memberships,
      'collected', coalesce((SELECT jsonb_agg(jsonb_build_object('currency', y.currency, 'amountMinor', y.total) ORDER BY y.currency)
        FROM (SELECT p.currency, sum(p.amount) AS total FROM paid p WHERE p.lead_id = ANY(r.lead_ids) GROUP BY p.currency) y), '[]'::jsonb)
    ) ORDER BY r.pos) FILTER (WHERE r.pos<=200), '[]'::jsonb),
    jsonb_build_object('leads', coalesce(sum(r.leads), 0), 'won', coalesce(sum(r.won), 0),
      'newMemberships', (SELECT count(*) FROM joined),
      'collected', coalesce((SELECT jsonb_agg(jsonb_build_object('currency', y.currency, 'amountMinor', y.total) ORDER BY y.currency)
        FROM (SELECT p.currency, sum(p.amount) AS total FROM paid p GROUP BY p.currency) y), '[]'::jsonb))
  INTO channel_count, row_list, totals
  FROM ranked r LEFT JOIN hon.marketing_campaigns mc ON mc.id=r.campaign_id AND mc.organization_id=org AND mc.school_id=school;

  RETURN jsonb_build_object('schoolId', school, 'schoolName', s.name, 'days', days,
    'from', to_char(since AT TIME ZONE 'UTC', utc), 'generatedAt', to_char(as_of AT TIME ZONE 'UTC', utc),
    'truncated', channel_count > 200, 'rows', row_list, 'totals', totals);
END $$;
COMMENT ON FUNCTION hon.read_school_campaign_revenue(text,jsonb) IS
'Direct HUMAN_UI read-only campaign-to-revenue report for the session school (CR1, 0765): leads, won, new memberships and money collected per HON campaign or lead source. reporting.view; counts and totals only; no DML.';

DO $$ DECLARE r text; BEGIN
  REVOKE ALL ON FUNCTION hon.read_school_campaign_revenue(text,jsonb) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.read_school_campaign_revenue(text,jsonb) FROM %I',r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_campaign_revenue(text,jsonb) TO hon_runtime;
  END IF;
END $$;

COMMIT;
