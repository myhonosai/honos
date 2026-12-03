BEGIN;

-- 0726 HQ California sales tax report (coordinator-allocated 2026-12-03). Spec: docs/architecture/HQ_CA_SALES_TAX.md.
-- Owner request (David, 2026-12-03): CDTFA notice, California sales and use tax applies to SaaS from 2027-01-01 (SB 122).
-- HQ needs where each purchasing school is located and what HON must report on its California return.
--   * One HQ read: verified HON OS paid periods and provider refunds in a range of Pacific calendar months, with each
--     school's address as it stood at the sale, the taxable share (service time on or after 2027-01-01 Pacific), the
--     California rate in force and the tax both ways (added on top of the price, or included in it). Nothing is charged,
--     invoiced, filed or changed: prices and checkout are untouched (how tax is charged is an owner decision).
--   * One HQ-owner command: add a California rate row (append-only; a later effective date replaces an earlier one for
--     new sales only). Rates are entered by hand from CDTFA's free published lists; no tax provider is called.
--   * Statewide base 7.25% (72500 parts per million) is seeded from 2027-01-01. A school matched only by it is flagged so
--     HQ adds its district rate.
-- Who may read: HQ owner, or an HQ operator with hq.billing.manage, checked before and after the reads. Only the HQ owner
-- adds rates. The runtime gets the two entry points only; tables are forced-RLS with no policies.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HQ California sales tax requires a trusted migration owner';
  END IF;
  IF to_regclass('hon.school_location_versions') IS NULL OR to_regclass('hon.saas_lifetime_sales') IS NULL
    OR to_regprocedure('hon.require_saas_hq_actor(text,boolean)') IS NULL OR to_regprocedure('hon.hq_communication_keys(jsonb,text[])') IS NULL
    OR to_regprocedure('hon.guard_hq_communication_evidence()') IS NULL OR to_regprocedure('hon.saas_fingerprint(text[])') IS NULL THEN
    RAISE EXCEPTION 'Apply school location (0392), lifetime purchase (0306), HQ communications and SaaS helpers first';
  END IF;
END $$;

CREATE TABLE hon.hq_ca_tax_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_kind text NOT NULL CHECK (match_kind IN ('STATEWIDE','CITY','POSTAL_CODE')),
  match_value text NOT NULL,
  label text NOT NULL CHECK (label = btrim(label) AND length(label) BETWEEN 1 AND 80 AND label !~ '[[:cntrl:]<>]'),
  rate_ppm integer NOT NULL CHECK (rate_ppm BETWEEN 1 AND 200000),
  effective_from date NOT NULL CHECK (effective_from BETWEEN DATE '2027-01-01' AND DATE '2099-12-31'),
  source_note text NOT NULL CHECK (source_note = btrim(source_note) AND length(source_note) BETWEEN 1 AND 300 AND source_note !~ '[[:cntrl:]<>]'),
  recorded_by_principal_id uuid REFERENCES hon.principals(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL,
  CHECK (CASE match_kind WHEN 'STATEWIDE' THEN match_value = 'CA'
    WHEN 'POSTAL_CODE' THEN match_value ~ '^9[0-6][0-9]{3}$'
    ELSE match_value = lower(btrim(regexp_replace(match_value, '\s+', ' ', 'g'))) AND length(match_value) BETWEEN 1 AND 100
      AND match_value !~ '[[:cntrl:]<>]' END),
  -- Only the seeded statewide base row has no recording person.
  CHECK (recorded_by_principal_id IS NOT NULL OR (match_kind = 'STATEWIDE' AND effective_from = DATE '2027-01-01')),
  UNIQUE (match_kind, match_value, effective_from)
);

-- Every rate add, once per (person, key); the saved answer is replayed.
CREATE TABLE hon.hq_ca_tax_rate_requests (
  actor_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  idempotency_key uuid NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  rate_id uuid NOT NULL REFERENCES hon.hq_ca_tax_rates(id),
  response jsonb NOT NULL,
  recorded_at timestamptz NOT NULL,
  PRIMARY KEY (actor_principal_id, idempotency_key)
);

INSERT INTO hon.hq_ca_tax_rates (match_kind, match_value, label, rate_ppm, effective_from, source_note, recorded_at)
VALUES ('STATEWIDE', 'CA', 'California statewide base rate', 72500, DATE '2027-01-01',
  'Statewide base sales and use tax rate 7.25%. District taxes are added per city or county; enter them from CDTFA rate lists.',
  clock_timestamp());

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['hq_ca_tax_rates','hq_ca_tax_rate_requests'] LOOP
    EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.%I FOR EACH ROW EXECUTE FUNCTION hon.guard_hq_communication_evidence()', t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.%I FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_hq_communication_evidence()', t);
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
  END LOOP;
END $$;

-- ---------- helpers ----------
-- 2027-01-01 00:00 in California.
CREATE FUNCTION hon.hq_ca_tax_start() RETURNS timestamptz LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, hon AS $$
  SELECT timestamptz '2027-01-01 08:00:00+00'
$$;

-- First five digits of a US postal code, or NULL.
CREATE FUNCTION hon.hq_ca_tax_postal(p text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, hon AS $$
  SELECT CASE WHEN btrim(coalesce(p, '')) ~ '^[0-9]{5}(-?[0-9]{4})?$' THEN left(btrim(p), 5) END
$$;

CREATE FUNCTION hon.hq_ca_tax_city(p text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, hon AS $$
  SELECT nullif(lower(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g'))), '')
$$;

-- The rate in force on a Pacific date: postal code first, then city, then statewide; latest effective date wins per key.
CREATE FUNCTION hon.hq_ca_tax_rate_for(p_postal text, p_city text, p_on date) RETURNS hon.hq_ca_tax_rates
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT r.* FROM hon.hq_ca_tax_rates r
  WHERE r.effective_from <= p_on AND ((r.match_kind = 'POSTAL_CODE' AND r.match_value = hon.hq_ca_tax_postal(p_postal))
    OR (r.match_kind = 'CITY' AND r.match_value = hon.hq_ca_tax_city(p_city)) OR r.match_kind = 'STATEWIDE')
  ORDER BY CASE r.match_kind WHEN 'POSTAL_CODE' THEN 1 WHEN 'CITY' THEN 2 ELSE 3 END, r.effective_from DESC
  LIMIT 1
$$;

CREATE FUNCTION hon.hq_ca_tax_rate_json(r hon.hq_ca_tax_rates) RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object('id', r.id, 'matchKind', r.match_kind, 'matchValue', r.match_value, 'label', r.label, 'ratePpm', r.rate_ppm,
    'effectiveFrom', to_char(r.effective_from, 'YYYY-MM-DD'), 'sourceNote', r.source_note, 'seeded', r.recorded_by_principal_id IS NULL,
    'recordedAt', hon.saas_ts(r.recorded_at))
$$;

-- ---------- the report ----------
-- Every sale line (payment or provider refund) in [p_start, p_end), with the school's address at the sale, the taxable
-- share, the rate in force and both tax amounts. Internal: the HQ read calls it once.
CREATE FUNCTION hon.hq_ca_tax_lines(p_start timestamptz, p_end timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  WITH pay AS (
    SELECT q.id AS period_id, q.provider_invoice_reference AS invoice_ref, b.id AS binding_id, b.school_id,
      coalesce(e.provider_occurred_at, q.recorded_at) AS paid_at, q.covered_starts_at AS cs, q.covered_ends_at AS ce,
      q.amount_minor::bigint AS amount, b.requirements->>'billingInterval' AS iv, b.provider_mode,
      (ls.id IS NOT NULL OR b.requirements->>'billingInterval' = 'ONE_TIME') AS lifetime
    FROM hon.saas_schedule_paid_periods q JOIN hon.saas_schedule_bindings b ON b.id = q.binding_id
    LEFT JOIN hon.saas_schedule_provider_events e ON e.binding_id = q.binding_id AND e.provider_event_id = q.provider_event_id
      AND e.event_type = 'invoice.paid'
    LEFT JOIN hon.saas_lifetime_sales ls ON ls.paid_period_id = q.id
  ), shared AS (
    -- Taxable share: service time on or after the start; a lifetime purchase by its payment date.
    SELECT p.*, CASE WHEN p.lifetime THEN CASE WHEN p.paid_at >= hon.hq_ca_tax_start() THEN 1::numeric ELSE 0::numeric END
        WHEN p.ce <= hon.hq_ca_tax_start() THEN 0::numeric WHEN p.cs >= hon.hq_ca_tax_start() THEN 1::numeric
        ELSE extract(epoch FROM p.ce - hon.hq_ca_tax_start()) / extract(epoch FROM p.ce - p.cs) END AS share
    FROM pay p
  ), refund_steps AS (
    -- A charge.refunded amount is cumulative (Stripe amount_refunded), so each event adds only its increase over the
    -- largest amount already refunded on that invoice, in provider order, never past the payment.
    SELECT c.period_id, c.at, c.cum - coalesce(max(c.cum) OVER (PARTITION BY c.period_id ORDER BY c.at, c.event_id
      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS step
    FROM (
      SELECT s.period_id, e.provider_occurred_at AS at, e.provider_event_id AS event_id,
        least((e.normalized->>'amountMinor')::bigint, s.amount) AS cum
      FROM hon.saas_schedule_provider_events e
      JOIN shared s ON s.binding_id = e.binding_id AND s.invoice_ref = e.normalized->>'relatedInvoiceReference'
      WHERE e.event_type = 'charge.refunded' AND e.provider_occurred_at IS NOT NULL
        AND coalesce(e.normalized->>'amountMinor', '') ~ '^[1-9][0-9]{0,8}$') c
  ), raw AS (
    SELECT 'PAYMENT'::text AS kind, s.paid_at AS at, s.amount AS line_amount, s.* FROM shared s
    UNION ALL
    SELECT 'REFUND', f.at, -f.step, s.* FROM refund_steps f JOIN shared s ON s.period_id = f.period_id WHERE f.step > 0
  ), located AS (
    SELECT r.*, sc.name AS school_name, v.location AS loc, coalesce(v.recorded_at > r.at, false) AS loc_after,
      CASE WHEN v.location IS NULL THEN 'MISSING' WHEN v.location->>'country' <> 'US' THEN 'OUTSIDE_US'
        WHEN v.location->>'region' = 'CA' THEN 'CA' ELSE 'OTHER_US_STATE' END AS status
    FROM raw r JOIN hon.schools sc ON sc.id = r.school_id
    LEFT JOIN LATERAL (
      SELECT x.location, x.recorded_at FROM hon.school_location_versions x WHERE x.school_id = r.school_id
      ORDER BY (x.recorded_at <= r.at) DESC, CASE WHEN x.recorded_at <= r.at THEN x.version END DESC NULLS LAST, x.version
      LIMIT 1) v ON true
    WHERE r.at >= p_start AND r.at < p_end
  ), taxed AS (
    SELECT l.*, CASE WHEN l.status = 'CA' THEN round(l.line_amount * l.share)::bigint ELSE 0::bigint END AS taxable,
      CASE WHEN l.status = 'CA' THEN hon.hq_ca_tax_rate_for(l.loc->>'postalCode', l.loc->>'city',
        greatest((l.at AT TIME ZONE 'America/Los_Angeles')::date, DATE '2027-01-01')) END AS rate
    FROM located l
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'kind', t.kind, 'at', hon.saas_ts(t.at), 'month', to_char(t.at AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM'),
      'schoolId', t.school_id, 'schoolName', t.school_name,
      'locationStatus', t.status, 'country', t.loc->>'country', 'state', t.loc->>'region', 'city', t.loc->>'city',
      'postalCode', t.loc->>'postalCode', 'billingInterval', t.iv,
      'coveredFrom', CASE WHEN t.lifetime THEN NULL ELSE hon.saas_ts(t.cs) END,
      'coveredTo', CASE WHEN t.lifetime THEN NULL ELSE hon.saas_ts(t.ce) END,
      'amountMinor', t.line_amount, 'taxableMinor', t.taxable,
      'ratePpm', (t.rate).rate_ppm, 'rateSource', (t.rate).match_kind, 'rateLabel', (t.rate).label,
      'taxOnTopMinor', coalesce(round(t.taxable * (t.rate).rate_ppm / 1000000.0)::bigint, 0),
      'taxIncludedMinor', coalesce(t.taxable - round(t.taxable * 1000000.0 / (1000000 + (t.rate).rate_ppm))::bigint, 0),
      'providerMode', t.provider_mode,
      'flags', to_jsonb(array_remove(ARRAY[
        CASE WHEN NOT t.lifetime AND t.share > 0 AND t.share < 1 THEN 'STRADDLES_START' END,
        CASE WHEN t.lifetime THEN 'LIFETIME_REVIEW' END,
        CASE WHEN t.loc_after THEN 'LOCATION_ADDED_AFTER_SALE' END,
        CASE WHEN t.status = 'MISSING' THEN 'LOCATION_MISSING' END,
        CASE WHEN (t.rate).match_kind = 'STATEWIDE' AND t.taxable <> 0 THEN 'BASE_RATE_ONLY' END], NULL)))
    ORDER BY t.at, t.kind, t.period_id), '[]'::jsonb)
  FROM taxed t
$$;

CREATE FUNCTION hon.read_hq_ca_sales_tax(p_subject text, p_from text, p_months integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE at timestamptz := clock_timestamp(); first_day date; range_start timestamptz; range_end timestamptz; all_lines jsonb;
  months jsonb; quarters jsonb; by_place jsonb; missing jsonb; rates jsonb; line_count integer; legacy integer; disputes integer;
  result jsonb;
BEGIN
  IF p_months IS NULL OR p_months NOT BETWEEN 1 AND 12 OR p_from IS NULL OR p_from !~ '^20[2-9][0-9]-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  PERFORM hon.require_saas_hq_actor(p_subject, false);
  first_day := to_date(p_from || '-01', 'YYYY-MM-DD');
  range_start := first_day::timestamp AT TIME ZONE 'America/Los_Angeles';
  range_end := (first_day + make_interval(months => p_months))::timestamp AT TIME ZONE 'America/Los_Angeles';
  all_lines := hon.hq_ca_tax_lines(range_start, range_end);
  line_count := jsonb_array_length(all_lines);

  WITH l AS (
    SELECT * FROM jsonb_to_recordset(all_lines) AS x(kind text, month text, "schoolId" uuid, "locationStatus" text, state text,
      "amountMinor" bigint, "taxableMinor" bigint, "taxOnTopMinor" bigint, "taxIncludedMinor" bigint)
  ), m AS (
    SELECT to_char(g, 'YYYY-MM') AS month, g::date AS d
    FROM generate_series(first_day::timestamp, (first_day + make_interval(months => p_months - 1))::timestamp, interval '1 month') g
  ), agg AS (
    SELECT m.month, m.d,
      coalesce(sum(l."amountMinor") FILTER (WHERE l."locationStatus" = 'CA' AND l.kind = 'PAYMENT'), 0)::bigint AS gross,
      coalesce(sum(l."amountMinor") FILTER (WHERE l."locationStatus" = 'CA' AND l.kind = 'REFUND'), 0)::bigint AS refunds,
      coalesce(sum(l."taxableMinor") FILTER (WHERE l."locationStatus" = 'CA'), 0)::bigint AS taxable,
      coalesce(sum(l."taxOnTopMinor") FILTER (WHERE l."locationStatus" = 'CA'), 0)::bigint AS on_top,
      coalesce(sum(l."taxIncludedMinor") FILTER (WHERE l."locationStatus" = 'CA'), 0)::bigint AS included,
      count(l.kind) FILTER (WHERE l."locationStatus" = 'CA')::integer AS ca_lines,
      coalesce(sum(l."amountMinor") FILTER (WHERE l."locationStatus" = 'MISSING'), 0)::bigint AS missing_net
    FROM m LEFT JOIN l ON l.month = m.month GROUP BY m.month, m.d
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('month', a.month, 'caGrossMinor', a.gross, 'caRefundsMinor', a.refunds,
      'caTaxableMinor', a.taxable, 'taxOnTopMinor', a.on_top, 'taxIncludedMinor', a.included, 'caLineCount', a.ca_lines,
      'locationMissingNetMinor', a.missing_net,
      'monthToDate', a.month = to_char(at AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM')) ORDER BY a.month), '[]'::jsonb),
    (SELECT coalesce(jsonb_agg(q.v ORDER BY q.k), '[]'::jsonb) FROM (
      SELECT to_char(a2.d, 'YYYY') || '-Q' || to_char(a2.d, 'Q') AS k,
        jsonb_build_object('quarter', to_char(a2.d, 'YYYY') || '-Q' || to_char(a2.d, 'Q'), 'complete', count(*) = 3,
          'caGrossMinor', sum(a2.gross), 'caRefundsMinor', sum(a2.refunds), 'caTaxableMinor', sum(a2.taxable),
          'taxOnTopMinor', sum(a2.on_top), 'taxIncludedMinor', sum(a2.included), 'caLineCount', sum(a2.ca_lines)) AS v
      FROM agg a2 GROUP BY 1) q)
    INTO months, quarters FROM agg a;

  SELECT coalesce(jsonb_agg(jsonb_build_object('place', s.place, 'schools', s.schools, 'grossMinor', s.gross, 'refundsMinor', s.refunds)
      ORDER BY s.gross DESC, s.place), '[]'::jsonb) INTO by_place
  FROM (SELECT CASE WHEN x."locationStatus" IN ('MISSING','OUTSIDE_US') THEN x."locationStatus" ELSE x.state END AS place,
      count(DISTINCT x."schoolId") AS schools, coalesce(sum(x."amountMinor") FILTER (WHERE x.kind = 'PAYMENT'), 0) AS gross,
      coalesce(sum(x."amountMinor") FILTER (WHERE x.kind = 'REFUND'), 0) AS refunds
    FROM jsonb_to_recordset(all_lines) AS x(kind text, "schoolId" uuid, "locationStatus" text, state text, "amountMinor" bigint)
    GROUP BY 1) s;

  -- Every school HON bills (a binding still in play, or any recorded payment) with no address on file.
  SELECT coalesce(jsonb_agg(jsonb_build_object('schoolId', s.id, 'schoolName', s.name) ORDER BY s.name, s.id), '[]'::jsonb) INTO missing
  FROM hon.schools s
  WHERE NOT EXISTS (SELECT 1 FROM hon.school_locations l WHERE l.school_id = s.id)
    AND EXISTS (SELECT 1 FROM hon.saas_schedule_bindings b WHERE b.school_id = s.id
      AND (b.status IN ('ACTIVE','NEEDS_REVIEW','BOUND_TEST_ONLY','PENDING_PROVIDER_BINDING')
        OR EXISTS (SELECT 1 FROM hon.saas_schedule_paid_periods q WHERE q.binding_id = b.id)));

  SELECT coalesce(jsonb_agg(hon.hq_ca_tax_rate_json(r) ORDER BY r.match_kind DESC, r.match_value, r.effective_from), '[]'::jsonb)
    INTO rates FROM hon.hq_ca_tax_rates r;
  SELECT count(*) INTO legacy FROM hon.saas_payment_evidence ev WHERE ev.occurred_at >= range_start AND ev.occurred_at < range_end;
  SELECT count(*) INTO disputes FROM hon.saas_schedule_provider_events e
    WHERE e.event_type = 'charge.dispute.created' AND e.provider_occurred_at >= range_start AND e.provider_occurred_at < range_end;

  result := jsonb_build_object('range', jsonb_build_object('from', p_from, 'months', p_months,
      'startsAt', hon.saas_ts(range_start), 'endsAt', hon.saas_ts(range_end), 'timeZone', 'America/Los_Angeles'),
    'taxableFrom', hon.saas_ts(hon.hq_ca_tax_start()), 'currency', 'USD', 'chargesEnabled', false,
    'months', months, 'quarters', quarters, 'byPlace', by_place,
    'lines', CASE WHEN line_count > 2000 THEN (SELECT jsonb_agg(e ORDER BY i) FROM jsonb_array_elements(all_lines) WITH ORDINALITY z(e, i) WHERE i <= 2000) ELSE all_lines END,
    'lineCount', line_count, 'linesTruncated', line_count > 2000, 'missingLocations', missing, 'rates', rates,
    'legacyPaymentsNotIncluded', legacy, 'disputesInRange', disputes, 'asOf', hon.saas_ts(at));
  -- 0206 rule: the reader must still hold authority after the reads.
  PERFORM hon.require_saas_hq_actor(p_subject, false);
  RETURN result;
END $$;

-- ---------- the rate command (HQ owner) ----------
CREATE FUNCTION hon.add_hq_ca_tax_rate(p_subject text, p_input jsonb, p_key uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid; fp text; prior hon.hq_ca_tax_rate_requests%ROWTYPE; kind text; val text; eff date; r hon.hq_ca_tax_rates%ROWTYPE;
  at timestamptz := clock_timestamp(); result jsonb;
BEGIN
  actor := hon.require_saas_hq_actor(p_subject, true);
  PERFORM hon.hq_communication_keys(p_input, ARRAY['effectiveFrom','label','matchKind','matchValue','ratePpm','sourceNote']);
  IF p_key IS NULL OR jsonb_typeof(p_input->'matchKind') IS DISTINCT FROM 'string' OR p_input->>'matchKind' NOT IN ('STATEWIDE','CITY','POSTAL_CODE')
    OR jsonb_typeof(p_input->'matchValue') IS DISTINCT FROM 'string' OR jsonb_typeof(p_input->'label') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_input->'sourceNote') IS DISTINCT FROM 'string' OR jsonb_typeof(p_input->'ratePpm') IS DISTINCT FROM 'number'
    OR (p_input->>'ratePpm') !~ '^[1-9][0-9]{0,5}$' OR (p_input->>'ratePpm')::integer > 200000
    OR jsonb_typeof(p_input->'effectiveFrom') IS DISTINCT FROM 'string' OR (p_input->>'effectiveFrom') !~ '^20[2-9][0-9]-[0-9]{2}-[0-9]{2}$' THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  BEGIN eff := to_date(p_input->>'effectiveFrom', 'YYYY-MM-DD');
  EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END;
  IF to_char(eff, 'YYYY-MM-DD') <> p_input->>'effectiveFrom' THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  kind := p_input->>'matchKind';
  val := CASE kind WHEN 'STATEWIDE' THEN upper(btrim(p_input->>'matchValue')) WHEN 'POSTAL_CODE' THEN btrim(p_input->>'matchValue')
    ELSE hon.hq_ca_tax_city(p_input->>'matchValue') END;

  fp := hon.saas_fingerprint(ARRAY['hq.ca_tax.rate.add', p_input::text]);
  IF NOT pg_try_advisory_xact_lock(hashtextextended('hq-ca-tax-rate:' || actor::text || ':' || p_key::text, 0)) THEN
    RAISE EXCEPTION 'SAAS_REQUEST_IN_PROGRESS' USING ERRCODE = '55P03';
  END IF;
  SELECT * INTO prior FROM hon.hq_ca_tax_rate_requests WHERE actor_principal_id = actor AND idempotency_key = p_key;
  IF FOUND THEN
    IF prior.fingerprint <> fp THEN RAISE EXCEPTION 'SAAS_KEY_REUSED' USING ERRCODE = '23505'; END IF;
    PERFORM hon.require_saas_hq_actor(p_subject, true);
    RETURN prior.response || jsonb_build_object('replayed', true);
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hq-ca-tax-rates', 0));
  IF EXISTS (SELECT 1 FROM hon.hq_ca_tax_rates WHERE match_kind = kind AND match_value = val AND effective_from = eff) THEN
    RAISE EXCEPTION 'CA_TAX_RATE_EXISTS' USING ERRCODE = '40001';
  END IF;
  BEGIN
    INSERT INTO hon.hq_ca_tax_rates (match_kind, match_value, label, rate_ppm, effective_from, source_note, recorded_by_principal_id, recorded_at)
    VALUES (kind, val, p_input->>'label', (p_input->>'ratePpm')::integer, eff, p_input->>'sourceNote', actor, at) RETURNING * INTO r;
  EXCEPTION WHEN check_violation OR not_null_violation THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END;
  result := jsonb_build_object('rate', hon.hq_ca_tax_rate_json(r), 'replayed', false);
  INSERT INTO hon.hq_ca_tax_rate_requests VALUES (actor, p_key, fp, r.id, result, at);
  PERFORM hon.require_saas_hq_actor(p_subject, true);
  RETURN result;
END $$;

DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hq_ca_tax_start()','hq_ca_tax_postal(text)','hq_ca_tax_city(text)','hq_ca_tax_rate_for(text,text,date)',
    'hq_ca_tax_rate_json(hon.hq_ca_tax_rates)','hq_ca_tax_lines(timestamptz,timestamptz)','read_hq_ca_sales_tax(text,text,integer)','add_hq_ca_tax_rate(text,jsonb,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.' || f || ' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.' || f || ' FROM ' || quote_ident(r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hq_ca_tax_rates','hq_ca_tax_rate_requests'] LOOP
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_hq_ca_sales_tax(text,text,integer), hon.add_hq_ca_tax_rate(text,jsonb,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
