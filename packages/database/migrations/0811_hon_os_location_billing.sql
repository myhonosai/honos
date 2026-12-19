BEGIN;

-- 0811 (allocated by the coordinator 2026-12-19): bill each extra location of a multi-location (group) school.
-- Owner decisions (David, 2026-12-19, thread "Show extra location pricing and calculator"): every extra location is
-- $197/month or $1,659/year "for now"; the founder discount applies to every location ($157.60/month, $1,182/year);
-- each location gets its own 12,000 creative credits a month.
-- Spec: /mnt/project-files/location-billing/SPEC.md (project files); repo copy docs/architecture/HON_OS_LOCATION_BILLING.md.
--
-- 1. hon.saas_extra_location_prices: one immutable row per offer kind and start time (HQ-owned, no runtime access). The
--    four recurring kinds are seeded with David's prices. Lifetime has no extra-location price (owner decision pending).
-- 2. hon.saas_schedule_requirements (0306 body plus this only): the organization's ACTIVE schools are counted when the
--    binding is made (the start already holds hon.schools in SHARE mode through hon.saas_generation_lock_authority, so the
--    count cannot move during the command). One location: the requirements are exactly as before (same keys and digest),
--    so single-school plans see no change. More than one: a new `locations` object (count, extraCount, basePriceMinor,
--    extraLocationPriceMinor) and lockedPriceMinor = base + extraCount x extra price. Every amount check already in place
--    (hosted checkout amount, AMOUNT_MISMATCH on each paid period, welcome credit, founder spot price) compares with
--    lockedPriceMinor, so the whole group charge is enforced without changing those functions. A lifetime plan, an offer
--    kind with no price row, or a total above the 10,000,000 cap is refused SAAS_LOCATION_PRICE_UNAVAILABLE: a group is
--    never charged for one location.
-- 3. hon.start_saas_schedule_binding (0783 body plus this only): the input may carry expectedLockedPriceMinor (the total
--    the purchaser was shown). With more than one location it is required and must equal the computed total, otherwise
--    SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED and nothing is recorded: a location added after the purchaser read the
--    price gives a refusal, never a silent higher charge. With one location it is optional (and must match if sent).
-- 4. hon.read_saas_school_location_pricing(subject, school): the school purchaser reads how many active locations the
--    organization has and the extra-location price of each recurring offer kind (billing recovery: open like 0783's
--    checkout-mode read, so a suspended group can still pay to come back).
-- 5. Creative credits per location on the schedule path. hon.saas_creative_open_window (0683) already gives each active
--    school its own INCLUDED_MONTHLY lot per window, but only for a saas_subscriptions plan; the schedule path (the one
--    live plans use) never creates one, so a paying school got no included credits. Now each ACTIVE school of an
--    organization with an ACTIVE schedule plan, a paid current period and paid access on (PAYMENT_ACTIVE, entitlement in
--    effect) gets its own 12,000 (saas_creative_program.monthly_included_credits) per calendar month of the paid period.
--    The lot cites the binding (new saas_creative_lots.binding_id); eligibility (0726 body), open window (0683 body) and
--    the website/design/email AI price reads (0726/0731 bodies) are replaced with that one addition each.
-- Not here (piece 2): changing the count after subscribing (provider quantity change + new locked amount), a lifetime
-- extra-location price, and an HQ screen to change these prices.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HON OS location billing requires a trusted migration owner';
  END IF;
  IF to_regclass('hon.saas_live_payment_program') IS NULL THEN RAISE EXCEPTION 'Apply migration 0783 first'; END IF;
END $$;

-- ---------- extra-location prices ----------
CREATE TABLE hon.saas_extra_location_prices (
  offer_kind text NOT NULL CHECK (offer_kind IN ('REGULAR_MONTHLY','REGULAR_ANNUAL','FOUNDER_MONTHLY','FOUNDER_ANNUAL')),
  effective_from timestamptz NOT NULL,
  price_minor integer NOT NULL CHECK (price_minor BETWEEN 100 AND 1000000),
  currency text NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  decision_reference text NOT NULL CHECK (length(decision_reference) BETWEEN 3 AND 200),
  recorded_at timestamptz NOT NULL,
  PRIMARY KEY (offer_kind, effective_from)
);
INSERT INTO hon.saas_extra_location_prices(offer_kind, effective_from, price_minor, decision_reference, recorded_at) VALUES
  ('REGULAR_MONTHLY', '2026-12-19T00:00:00Z', 19700, 'OWNER_2026-12-19_EXTRA_LOCATION_197', clock_timestamp()),
  ('REGULAR_ANNUAL', '2026-12-19T00:00:00Z', 165900, 'OWNER_2026-12-19_EXTRA_LOCATION_197', clock_timestamp()),
  ('FOUNDER_MONTHLY', '2026-12-19T00:00:00Z', 15760, 'OWNER_2026-12-19_FOUNDER_EVERY_LOCATION', clock_timestamp()),
  ('FOUNDER_ANNUAL', '2026-12-19T00:00:00Z', 118200, 'OWNER_2026-12-19_FOUNDER_EVERY_LOCATION', clock_timestamp());
CREATE TRIGGER saas_immutable BEFORE UPDATE OR DELETE ON hon.saas_extra_location_prices FOR EACH ROW EXECUTE FUNCTION hon.guard_saas_evidence();
CREATE TRIGGER saas_no_truncate BEFORE TRUNCATE ON hon.saas_extra_location_prices FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_saas_evidence();
ALTER TABLE hon.saas_extra_location_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.saas_extra_location_prices FORCE ROW LEVEL SECURITY;

-- The price in force for an offer kind at a time (NULL: no price, so a group cannot be bound).
CREATE FUNCTION hon.saas_extra_location_price(p_offer_kind text, p_at timestamptz) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT p.price_minor FROM hon.saas_extra_location_prices p
  WHERE p.offer_kind = p_offer_kind AND p.effective_from <= p_at ORDER BY p.effective_from DESC LIMIT 1
$$;

-- An organization's locations: its ACTIVE schools.
CREATE FUNCTION hon.saas_location_count(p_org uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT count(*)::integer FROM hon.schools s WHERE s.organization_id = p_org AND s.status = 'ACTIVE'
$$;

-- ---------- the locked price covers every location ----------
CREATE OR REPLACE FUNCTION hon.saas_schedule_requirements(g hon.saas_subscription_generations) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,hon AS $$
DECLARE a jsonb:=g.acceptance_snapshot; s jsonb; t jsonb; req jsonb; n integer; unit integer; total bigint;
BEGIN
  s:=a->'schedule'; t:=s->'terms';
  IF a->>'acceptanceId' IS NULL OR a->>'acceptanceDigest' !~ '^[0-9a-f]{64}$' OR a->>'scheduleDigest' !~ '^[0-9a-f]{64}$'
    OR s->>'offerId' IS NULL OR s->>'renewalOfferId' IS NULL OR s->>'offerSetId' IS NULL OR s->>'acceptedOfferDigest' !~ '^[0-9a-f]{64}$'
    OR (t->>'initialPriceMinor') !~ '^[1-9][0-9]*$' OR (t->>'renewalPriceMinor') !~ '^[1-9][0-9]*$'
    OR t->>'currency' <> 'USD' OR t->>'billingInterval' NOT IN ('MONTHLY','ANNUAL','ONE_TIME')
    OR t->>'periodCountingRule' <> 'DISTINCT_VERIFIED_PAID_PERIODS' OR s->'refundTerms' IS NULL OR s->'cancellationTerms' IS NULL
    -- 0306: only lifetime (v3) terms are one-time; nothing else may claim it.
    OR (t->>'billingInterval'='ONE_TIME') IS DISTINCT FROM (t->>'schemaVersion'='3')
  THEN RAISE EXCEPTION 'SAAS_GENERATION_ACCEPTANCE_INVALID' USING ERRCODE='23514'; END IF;
  -- Owner answer 4a: one price for as long as the school stays subscribed. A schedule whose price changes after an
  -- introductory phase cannot be bound, so no payment's expected amount ever depends on counting earlier payments.
  IF t->>'introductoryPaidPeriods' IS DISTINCT FROM '0' OR t->>'initialPriceMinor' IS DISTINCT FROM t->>'renewalPriceMinor'
  THEN RAISE EXCEPTION 'SAAS_SCHEDULE_PRICE_NOT_LOCKED' USING ERRCODE='23514'; END IF;
  req:=jsonb_build_object('generationId',g.id,'generationDigest',g.generation_digest,'organizationId',g.organization_id,'schoolId',g.school_id,
    'acceptanceId',a->>'acceptanceId','acceptanceDigest',a->>'acceptanceDigest','scheduleDigest',a->>'scheduleDigest',
    'offerId',s->>'offerId','renewalOfferId',s->>'renewalOfferId','offerSetId',s->>'offerSetId','offerSetVersion',(s->>'offerSetVersion')::integer,
    'acceptedOfferDigest',s->>'acceptedOfferDigest','disclosureVersion',a->>'disclosureVersion','disclosureText',a->>'disclosureText',
    'termsReference',s->>'termsReference','refundTerms',s->'refundTerms','cancellationTerms',s->'cancellationTerms',
    'lockedPriceMinor',(t->>'initialPriceMinor')::integer,'currency','USD','billingInterval',t->>'billingInterval',
    'priceRule',CASE WHEN t->>'billingInterval'='ONE_TIME' THEN 'ONE_TIME_PURCHASE' ELSE 'LOCKED_WHILE_SUBSCRIBED' END,'periodCountingRule','DISTINCT_VERIFIED_PAID_PERIODS',
    'automaticCalendarTransition',false,'automaticCollectionEnabled',false);
  -- 0811: every extra location is charged at its own price, locked with the plan.
  n:=hon.saas_location_count(g.organization_id);
  IF n <= 1 THEN RETURN req; END IF;
  unit:=CASE WHEN t->>'billingInterval' IN ('MONTHLY','ANNUAL') THEN hon.saas_extra_location_price(t->>'offerKind', g.recorded_at) END;
  total:=(t->>'initialPriceMinor')::bigint + (n-1)::bigint*unit;
  IF unit IS NULL OR total > 10000000 THEN RAISE EXCEPTION 'SAAS_LOCATION_PRICE_UNAVAILABLE' USING ERRCODE='23514'; END IF;
  RETURN req || jsonb_build_object('lockedPriceMinor',total::integer,
    'locations',jsonb_build_object('count',n,'extraCount',n-1,'basePriceMinor',(t->>'initialPriceMinor')::integer,'extraLocationPriceMinor',unit));
END $$;

-- ---------- the purchaser confirms the group total ----------
CREATE OR REPLACE FUNCTION hon.start_saas_schedule_binding(p_subject text, p_school uuid, p jsonb, p_key uuid, p_request uuid, p_correlation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE actor record; replay jsonb; g hon.saas_subscription_generations%ROWTYPE; b hon.saas_schedule_bindings%ROWTYPE; req jsonb; at timestamptz:=clock_timestamp();
BEGIN
  IF NOT (hon.saas_trial_keys(p,ARRAY['confirmation','generationDigest','generationId'])
      OR hon.saas_trial_keys(p,ARRAY['confirmation','expectedLockedPriceMinor','generationDigest','generationId']))
    OR coalesce(p->>'generationId','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR coalesce(p->>'generationDigest','') !~ '^[0-9a-f]{64}$' OR p->>'confirmation'<>'BIND_TEST_ONLY_SCHEDULE_NO_COLLECTION'
    OR (p ? 'expectedLockedPriceMinor' AND (jsonb_typeof(p->'expectedLockedPriceMinor')<>'number' OR (p->>'expectedLockedPriceMinor') !~ '^[1-9][0-9]{2,7}$'))
  THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  SELECT * INTO actor FROM hon.require_saas_school_purchaser(p_subject,p_school);
  PERFORM hon.saas_generation_lock_authority(); SELECT * INTO actor FROM hon.require_saas_school_purchaser(p_subject,p_school);
  replay:=hon.saas_claim_request(actor.principal_id,p_key,'saas.schedule_binding.start',
    hon.saas_fingerprint(ARRAY['saas.schedule_binding.start',p_school::text,p::text]),p_request,p_correlation);
  IF replay IS NOT NULL THEN
    PERFORM hon.require_saas_school_purchaser(p_subject,p_school);
    -- The original receipt records the PENDING intent. Once observed, return the authoritative durable binding rather
    -- than repeating a provider operation on retry.
    IF coalesce(replay->'binding'->>'bindingId','') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT * INTO b FROM hon.saas_schedule_bindings
        WHERE id=(replay->'binding'->>'bindingId')::uuid AND organization_id=actor.organization_id AND school_id=p_school;
      IF b.id IS NOT NULL AND b.status<>'PENDING_PROVIDER_BINDING' THEN
        RETURN jsonb_build_object('binding',hon.saas_schedule_binding_json(b),'replayed',true);
      END IF;
    END IF;
    RETURN replay;
  END IF;
  SELECT * INTO g FROM hon.saas_subscription_generations WHERE id=(p->>'generationId')::uuid AND organization_id=actor.organization_id AND school_id=p_school;
  IF g.id IS NULL THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
  IF g.generation_digest<>p->>'generationDigest' THEN RAISE EXCEPTION 'SAAS_GENERATION_ACCEPTANCE_STALE' USING ERRCODE='40001'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('saas.organization:'||actor.organization_id::text,0));
  PERFORM hon.saas_schedule_binding_available(actor.organization_id); PERFORM hon.saas_schedule_payment_program();
  IF EXISTS(SELECT 1 FROM hon.saas_schedule_bindings WHERE generation_id=g.id) THEN RAISE EXCEPTION 'SAAS_SCHEDULE_BINDING_EXISTS' USING ERRCODE='40001'; END IF;
  req:=hon.saas_schedule_requirements(g);
  -- 0811: a group is bound only at the total its purchaser was shown.
  IF (req ? 'locations' OR p ? 'expectedLockedPriceMinor') AND (p->>'expectedLockedPriceMinor') IS DISTINCT FROM (req->>'lockedPriceMinor')
  THEN RAISE EXCEPTION 'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED' USING ERRCODE='23514'; END IF;
  INSERT INTO hon.saas_schedule_bindings(binding_key,generation_id,organization_id,school_id,requirements,requirements_digest,provider,provider_mode,status,status_reason,
    actor_principal_id,idempotency_key,created_at)
  VALUES(gen_random_uuid(),g.id,actor.organization_id,p_school,req,hon.saas_hon_os_digest(req),hon.saas_schedule_program_provider(),hon.saas_schedule_program_mode(),'PENDING_PROVIDER_BINDING','BINDING_REQUESTED',
    actor.principal_id,p_key,at) RETURNING * INTO b;
  RETURN hon.saas_record(actor.principal_id,p_key,'saas.schedule_binding.start','saas.schedule_binding.requested','SCHEDULE_BINDING',b.id,actor.organization_id,NULL,
    hon.saas_schedule_binding_json(b),jsonb_build_object('binding',hon.saas_schedule_binding_json(b)),at);
END $function$;

-- ---------- the school purchaser's read ----------
CREATE FUNCTION hon.read_saas_school_location_pricing(p_subject text, p_school uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor record; n integer; at timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO actor FROM hon.require_saas_school_purchaser(p_subject, p_school);
  IF actor.principal_id IS NULL THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  n := hon.saas_location_count(actor.organization_id);
  RETURN jsonb_build_object('schoolId', p_school, 'locationCount', n, 'extraLocationCount', greatest(n - 1, 0),
    'extraLocationPrices', (SELECT coalesce(jsonb_agg(jsonb_build_object('offerKind', k.kind, 'priceMinor', hon.saas_extra_location_price(k.kind, at))
        ORDER BY k.ord), '[]'::jsonb)
      FROM unnest(ARRAY['REGULAR_MONTHLY','REGULAR_ANNUAL','FOUNDER_MONTHLY','FOUNDER_ANNUAL']) WITH ORDINALITY k(kind, ord)
      WHERE hon.saas_extra_location_price(k.kind, at) IS NOT NULL),
    'asOf', hon.saas_ts(at));
END $$;


-- ---------- each location's included creative credits on a schedule plan ----------
-- Until now a monthly lot needed a saas_subscriptions row, which the schedule path (0230..0783, the path live plans use)
-- never creates: a paying school, and each location of a paying group, got no included credits. 0811 gives every
-- ACTIVE school of an organization whose schedule plan is ACTIVE, whose current period is paid and whose paid access is
-- on (PAYMENT_ACTIVE, entitlement in effect) its own INCLUDED_MONTHLY lot of the program's monthly credits (12,000) per
-- calendar month of the paid period (a yearly plan gets one per month; a lifetime plan one per month from its payment).
-- The lot cites the binding instead of a subscription; one grant per school, binding and window.
ALTER TABLE hon.saas_creative_lots ADD COLUMN binding_id uuid REFERENCES hon.saas_schedule_bindings(id) ON DELETE RESTRICT;
ALTER TABLE hon.saas_creative_lots DROP CONSTRAINT saas_creative_lots_check;
ALTER TABLE hon.saas_creative_lots ADD CONSTRAINT saas_creative_lots_check CHECK (CASE lot_kind
    WHEN 'INCLUDED_MONTHLY' THEN (subscription_id IS NULL) <> (binding_id IS NULL) AND window_index IS NOT NULL AND window_end > window_start
      AND expires_at = window_end AND purchase_id IS NULL AND adjustment_id IS NULL AND base_credits IS NULL AND bonus_credits IS NULL
      AND trial_enrollment_id IS NULL
    WHEN 'PURCHASED_TOPUP' THEN purchase_id IS NOT NULL AND base_credits > 0 AND bonus_credits >= 0 AND credits = base_credits + bonus_credits
      AND expires_at IS NULL AND subscription_id IS NULL AND window_index IS NULL AND adjustment_id IS NULL AND trial_enrollment_id IS NULL AND binding_id IS NULL
    WHEN 'TRIAL' THEN trial_enrollment_id IS NOT NULL AND expires_at IS NOT NULL AND subscription_id IS NULL AND window_index IS NULL
      AND window_start IS NULL AND window_end IS NULL AND purchase_id IS NULL AND adjustment_id IS NULL AND base_credits IS NULL AND bonus_credits IS NULL
      AND binding_id IS NULL
    WHEN 'HON_OWN' THEN credits = 1000000000 AND expires_at IS NULL AND subscription_id IS NULL AND window_index IS NULL AND window_start IS NULL
      AND window_end IS NULL AND purchase_id IS NULL AND adjustment_id IS NULL AND base_credits IS NULL AND bonus_credits IS NULL AND trial_enrollment_id IS NULL
      AND binding_id IS NULL
    ELSE adjustment_id IS NOT NULL AND expires_at IS NULL AND subscription_id IS NULL AND window_index IS NULL AND purchase_id IS NULL
      AND base_credits IS NULL AND bonus_credits IS NULL AND trial_enrollment_id IS NULL AND binding_id IS NULL END);
CREATE UNIQUE INDEX saas_creative_one_binding_window_grant ON hon.saas_creative_lots (school_id, binding_id, window_index)
  WHERE lot_kind = 'INCLUDED_MONTHLY' AND binding_id IS NOT NULL;

-- The school's current schedule-plan window, or no row. Months are counted from the start of the paid period that
-- covers p_at, in UTC; the window never runs past that period. Index = earlier paid periods x 13 + month in period.
CREATE FUNCTION hon.saas_creative_schedule_window(p_school uuid, p_at timestamptz)
  RETURNS TABLE(binding_id uuid, window_index integer, window_start timestamptz, window_end timestamptz)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, hon SET TimeZone = 'UTC' AS $$
DECLARE v_org uuid; b uuid; p hon.saas_schedule_paid_periods%ROWTYPE; ord integer; k integer; ws timestamptz; we timestamptz;
BEGIN
  SELECT sc.organization_id INTO v_org FROM hon.schools sc JOIN hon.organizations o ON o.id = sc.organization_id
    WHERE sc.id = p_school AND sc.status = 'ACTIVE' AND o.status = 'ACTIVE';
  IF v_org IS NULL OR NOT hon.saas_creative_program_active()
    OR (SELECT state FROM hon.saas_access_states WHERE organization_id = v_org) IS DISTINCT FROM 'PAYMENT_ACTIVE'
    OR NOT coalesce((hon.saas_organization_access(v_org)#>>'{entitlement,inEffect}')::boolean, false) THEN RETURN; END IF;
  SELECT x.id INTO b FROM hon.saas_schedule_bindings x WHERE x.organization_id = v_org AND x.status = 'ACTIVE'
    ORDER BY x.activated_at DESC NULLS LAST, x.id LIMIT 1;
  IF b IS NULL THEN RETURN; END IF;
  SELECT * INTO p FROM hon.saas_schedule_paid_periods q WHERE q.binding_id = b AND q.covered_starts_at <= p_at AND p_at < q.covered_ends_at
    ORDER BY q.covered_starts_at DESC LIMIT 1;
  IF p.id IS NULL THEN RETURN; END IF;
  SELECT count(*)::integer INTO ord FROM hon.saas_schedule_paid_periods q WHERE q.binding_id = b AND q.covered_starts_at < p.covered_starts_at;
  k := (extract(year FROM age(p_at, p.covered_starts_at)) * 12 + extract(month FROM age(p_at, p.covered_starts_at)))::integer;
  ws := p.covered_starts_at + make_interval(months => k);
  IF ws > p_at THEN k := k - 1; ws := p.covered_starts_at + make_interval(months => k); END IF;
  we := least(p.covered_starts_at + make_interval(months => k + 1), p.covered_ends_at);
  IF k < 0 OR (isfinite(p.covered_ends_at) AND k > 12) OR we <= ws THEN RETURN; END IF;
  RETURN QUERY SELECT b, ord * 13 + k, ws, we;
END $$;

CREATE OR REPLACE FUNCTION hon.saas_creative_eligibility(p_school uuid, p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, hon AS $$
DECLARE v_org uuid; school_active boolean; s hon.saas_subscriptions%ROWTYPE; st text; acc jsonb; pay jsonb; per record; reason text; paid_through timestamptz;
  g hon.hon_os_trial_creative_grants%ROWTYPE; fx record; sw record;
BEGIN
  SELECT NULL::integer AS period_index, NULL::timestamptz AS period_start, NULL::timestamptz AS period_end INTO per;
  SELECT sc.organization_id, sc.status = 'ACTIVE' AND o.status = 'ACTIVE' INTO v_org, school_active
    FROM hon.schools sc JOIN hon.organizations o ON o.id = sc.organization_id WHERE sc.id = p_school;
  -- 0683: the free trial's creative window.
  IF v_org IS NOT NULL AND school_active AND hon.saas_creative_program_active() AND hon.hon_os_trial_live(v_org, p_at) THEN
    SELECT * INTO g FROM hon.hon_os_trial_creative_grants WHERE organization_id = v_org AND school_id = p_school;
    IF g.enrollment_id IS NOT NULL AND p_at >= g.starts_at AND p_at < g.ends_at THEN
      RETURN jsonb_build_object('eligible', true, 'reason', NULL, 'subscriptionId', NULL,
        'window', jsonb_build_object('index', 0, 'startsAt', hon.saas_ts(g.starts_at), 'endsAt', hon.saas_ts(g.ends_at)));
    END IF;
  END IF;
  -- 0726: a free-access school with a live HQ_CREDITS or HON_OWN mode, for its exception's window.
  IF v_org IS NOT NULL AND school_active AND hon.saas_creative_program_active() AND hon.saas_creative_free_mode(p_school) IS NOT NULL THEN
    SELECT x.starts_at, x.expires_at INTO fx FROM hon.saas_access_exceptions x WHERE x.id = hon.saas_creative_free_exception(p_school);
    IF fx.starts_at IS NOT NULL AND p_at >= fx.starts_at AND p_at < fx.expires_at THEN
      RETURN jsonb_build_object('eligible', true, 'reason', NULL, 'subscriptionId', NULL,
        'window', jsonb_build_object('index', 0, 'startsAt', hon.saas_ts(fx.starts_at), 'endsAt', hon.saas_ts(fx.expires_at)));
    END IF;
  END IF;
  -- 0811: a paid HON OS plan on the schedule path (no saas_subscriptions row): each location's monthly window.
  SELECT * INTO sw FROM hon.saas_creative_schedule_window(p_school, p_at);
  IF sw.binding_id IS NOT NULL THEN
    RETURN jsonb_build_object('eligible', true, 'reason', NULL, 'subscriptionId', NULL,
      'window', jsonb_build_object('index', sw.window_index, 'startsAt', hon.saas_ts(sw.window_start), 'endsAt', hon.saas_ts(sw.window_end)));
  END IF;
  IF v_org IS NOT NULL THEN
    SELECT state INTO st FROM hon.saas_access_states WHERE organization_id = v_org;
    acc := hon.saas_organization_access(v_org);
    SELECT * INTO s FROM hon.saas_subscriptions WHERE organization_id = v_org AND status <> 'VOIDED';
    IF s.id IS NOT NULL THEN
      pay := hon.saas_subscription_payment(s);
      SELECT * INTO per FROM hon.saas_allowance_period(s, p_at);
      paid_through := (pay->>'paidThroughAt')::timestamptz;
    END IF;
  END IF;
  reason := CASE
    WHEN NOT hon.saas_creative_program_active() THEN 'PROGRAM_INACTIVE'
    WHEN v_org IS NULL OR NOT school_active THEN 'SCHOOL_NOT_ACTIVE'
    WHEN st IS DISTINCT FROM 'PAYMENT_ACTIVE' THEN 'PAID_ACCESS_REQUIRED'
    WHEN NOT coalesce((acc#>>'{entitlement,inEffect}')::boolean, false) THEN 'ENTITLEMENT_NOT_IN_EFFECT'
    WHEN s.id IS NULL OR s.source <> 'HON_OS_OFFER' THEN 'HON_OS_SUBSCRIPTION_REQUIRED'
    WHEN s.status <> 'IN_SERVICE' THEN 'SUBSCRIPTION_NOT_IN_SERVICE'
    WHEN pay->>'paymentStatus' <> 'PAID' OR pay->>'paymentVerification' <> 'PROVIDER_VERIFIED' THEN 'VERIFIED_PAYMENT_REQUIRED'
    WHEN per.period_index IS NULL OR p_at < per.period_start OR p_at >= per.period_end THEN 'WINDOW_UNAVAILABLE'
    WHEN s.billing_interval IN ('MONTHLY','ANNUAL') AND (paid_through IS NULL OR per.period_start >= paid_through) THEN 'WINDOW_NOT_PAID'
    WHEN s.billing_interval = 'ANNUAL' AND per.period_start >= s.current_period_end THEN 'WINDOW_NOT_PAID' END;
  RETURN jsonb_build_object('eligible', reason IS NULL, 'reason', reason, 'subscriptionId', s.id,
    'window', CASE WHEN reason IS NULL THEN jsonb_build_object('index', per.period_index, 'startsAt', hon.saas_ts(per.period_start), 'endsAt', hon.saas_ts(per.period_end)) END);
END $$;


-- 0683 body plus the schedule-plan lot (the 0683 subscription and trial behaviour is unchanged).
CREATE OR REPLACE FUNCTION hon.saas_creative_open_window(p_school uuid, p_actor uuid, p_at timestamptz) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE e jsonb; v_lot uuid; v_credits integer; v_org uuid; sw record;
BEGIN
  PERFORM hon.saas_creative_expire_lots(p_school, p_actor, p_at);
  e := hon.saas_creative_eligibility(p_school, p_at);
  IF NOT (e->>'eligible')::boolean THEN RETURN NULL; END IF;
  SELECT organization_id INTO v_org FROM hon.saas_creative_wallets WHERE school_id = p_school;
  SELECT monthly_included_credits INTO v_credits FROM hon.saas_creative_program WHERE program_id = 1;
  IF e->>'subscriptionId' IS NULL THEN
    -- 0811: a schedule plan's window (a trial or free-mode window alone opens no included lot).
    SELECT * INTO sw FROM hon.saas_creative_schedule_window(p_school, p_at);
    IF sw.binding_id IS NULL THEN RETURN NULL; END IF;
    SELECT id INTO v_lot FROM hon.saas_creative_lots WHERE lot_kind = 'INCLUDED_MONTHLY' AND school_id = p_school
      AND binding_id = sw.binding_id AND window_index = sw.window_index;
    IF v_lot IS NOT NULL THEN RETURN v_lot; END IF;
    INSERT INTO hon.saas_creative_lots(school_id, organization_id, lot_kind, credits, binding_id, window_index, window_start, window_end, expires_at,
        granted_by_principal_id, granted_at)
      VALUES (p_school, v_org, 'INCLUDED_MONTHLY', v_credits, sw.binding_id, sw.window_index, sw.window_start, sw.window_end, sw.window_end, p_actor, p_at)
      RETURNING id INTO v_lot;
  ELSE
    SELECT id INTO v_lot FROM hon.saas_creative_lots WHERE lot_kind = 'INCLUDED_MONTHLY' AND school_id = p_school
      AND subscription_id = (e->>'subscriptionId')::uuid AND window_index = (e#>>'{window,index}')::integer;
    IF v_lot IS NOT NULL THEN RETURN v_lot; END IF;
    INSERT INTO hon.saas_creative_lots(school_id, organization_id, lot_kind, credits, subscription_id, window_index, window_start, window_end, expires_at,
        granted_by_principal_id, granted_at)
      VALUES (p_school, v_org, 'INCLUDED_MONTHLY', v_credits, (e->>'subscriptionId')::uuid, (e#>>'{window,index}')::integer,
        (e#>>'{window,startsAt}')::timestamptz, (e#>>'{window,endsAt}')::timestamptz, (e#>>'{window,endsAt}')::timestamptz, p_actor, p_at)
      RETURNING id INTO v_lot;
  END IF;
  INSERT INTO hon.saas_creative_ledger(school_id, organization_id, lot_id, entry_kind, credits, actor_principal_id, occurred_at)
    VALUES (p_school, v_org, v_lot, 'GRANT', v_credits, p_actor, p_at);
  PERFORM hon.saas_creative_touch_wallet(p_school, p_at);
  RETURN v_lot;
END $$;

-- True while this month's included lot is due but not yet granted (the first reserve of the window grants it), for the
-- subscription path (as before) and the schedule path (0811). The price reads count it as available.
CREATE FUNCTION hon.saas_creative_window_unopened(p_school uuid, e jsonb, p_at timestamptz) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, hon AS $$
DECLARE sw record;
BEGIN
  IF NOT coalesce((e->>'eligible')::boolean, false) THEN RETURN false; END IF;
  IF e->>'subscriptionId' IS NOT NULL THEN
    RETURN NOT EXISTS (SELECT 1 FROM hon.saas_creative_lots l WHERE l.school_id = p_school AND l.lot_kind = 'INCLUDED_MONTHLY'
      AND l.subscription_id = (e->>'subscriptionId')::uuid AND l.window_index = (e#>>'{window,index}')::integer);
  END IF;
  SELECT * INTO sw FROM hon.saas_creative_schedule_window(p_school, p_at);
  RETURN sw.binding_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM hon.saas_creative_lots l WHERE l.school_id = p_school
    AND l.lot_kind = 'INCLUDED_MONTHLY' AND l.binding_id = sw.binding_id AND l.window_index = sw.window_index);
END $$;

-- The website, design and email AI price reads (0726/0726/0731 bodies; only the "this month's included credits are due"
-- test now also covers the schedule path, through hon.saas_creative_window_unopened). Privileges are kept.
CREATE OR REPLACE FUNCTION hon.read_school_website_ai_price(p_subject text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.school_website_ai_actor(p_subject); school uuid := hon.current_school_id(); at timestamptz := clock_timestamp();
  per integer; creative boolean; e jsonb; pending integer := 0;
BEGIN
  SELECT r.credits_per_unit INTO per FROM hon.saas_creative_rates r JOIN hon.saas_creative_rate_versions v ON v.id = r.rate_version_id
    JOIN hon.ai_text_creative_billing b ON b.operation_code = r.operation_code AND b.kind = 'WEBSITE_EDIT'
    WHERE v.status = 'PUBLISHED' AND r.media_kind = 'WEBSITE';
  e := hon.saas_creative_eligibility(school, at);
  creative := per IS NOT NULL AND hon.saas_creative_program_active() AND (e->>'eligible')::boolean;
  IF NOT creative THEN RETURN jsonb_build_object('paidWith', 'INCLUDED_AI', 'creditsPerEdit', NULL, 'availableCredits', NULL); END IF;
  -- This month's included credits count before their lot is granted (the first reserve of the window grants it). A
  -- free-trial window (0683) has no subscription and no included monthly lot: only its TRIAL lot counts.
  IF hon.saas_creative_window_unopened(school, e, at) THEN
    SELECT monthly_included_credits INTO pending FROM hon.saas_creative_program WHERE program_id = 1;
  END IF;
  RETURN jsonb_build_object('paidWith', 'CREATIVE_CREDITS', 'creditsPerEdit', per,
    'availableCredits', coalesce(pending, 0) + (SELECT coalesce(sum(hon.saas_creative_lot_available(x, at)), 0)::bigint FROM hon.saas_creative_lots x WHERE x.school_id = school));
END $$;

CREATE OR REPLACE FUNCTION hon.read_design_draft_price(p_subject text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.design_draft_ai_actor(p_subject); school uuid := hon.current_school_id(); at timestamptz := clock_timestamp();
  per integer; creative boolean; e jsonb; pending integer := 0;
BEGIN
  SELECT r.credits_per_unit INTO per FROM hon.saas_creative_rates r JOIN hon.saas_creative_rate_versions v ON v.id = r.rate_version_id
    JOIN hon.ai_text_creative_billing b ON b.operation_code = r.operation_code AND b.kind = 'DESIGN_DRAFT'
    WHERE v.status = 'PUBLISHED' AND r.media_kind = 'WEBSITE';
  e := hon.saas_creative_eligibility(school, at);
  creative := per IS NOT NULL AND hon.saas_creative_program_active() AND (e->>'eligible')::boolean;
  IF NOT creative THEN RETURN jsonb_build_object('paidWith', 'INCLUDED_AI', 'creditsPerDesign', NULL, 'availableCredits', NULL); END IF;
  -- This month's included credits count before their lot is granted (the first reserve of the window grants it). A
  -- free-trial window (0683) has no subscription and no included monthly lot: only its TRIAL lot counts.
  IF hon.saas_creative_window_unopened(school, e, at) THEN
    SELECT monthly_included_credits INTO pending FROM hon.saas_creative_program WHERE program_id = 1;
  END IF;
  RETURN jsonb_build_object('paidWith', 'CREATIVE_CREDITS', 'creditsPerDesign', per,
    'availableCredits', coalesce(pending, 0) + (SELECT coalesce(sum(hon.saas_creative_lot_available(x, at)), 0)::bigint FROM hon.saas_creative_lots x WHERE x.school_id = school));
END $$;

CREATE OR REPLACE FUNCTION hon.read_email_draft_price(p_subject text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.email_draft_ai_actor(p_subject); school uuid := hon.current_school_id(); at timestamptz := clock_timestamp();
  per integer; creative boolean; e jsonb; pending integer := 0;
BEGIN
  SELECT r.credits_per_unit INTO per FROM hon.saas_creative_rates r JOIN hon.saas_creative_rate_versions v ON v.id = r.rate_version_id
    JOIN hon.ai_text_creative_billing b ON b.operation_code = r.operation_code AND b.kind = 'EMAIL_DRAFT'
    WHERE v.status = 'PUBLISHED' AND r.media_kind = 'WEBSITE';
  e := hon.saas_creative_eligibility(school, at);
  creative := per IS NOT NULL AND hon.saas_creative_program_active() AND (e->>'eligible')::boolean;
  IF NOT creative THEN RETURN jsonb_build_object('paidWith', 'INCLUDED_AI', 'creditsPerDesign', NULL, 'availableCredits', NULL); END IF;
  IF hon.saas_creative_window_unopened(school, e, at) THEN
    SELECT monthly_included_credits INTO pending FROM hon.saas_creative_program WHERE program_id = 1;
  END IF;
  RETURN jsonb_build_object('paidWith', 'CREATIVE_CREDITS', 'creditsPerDesign', per,
    'availableCredits', coalesce(pending, 0) + (SELECT coalesce(sum(hon.saas_creative_lot_available(x, at)), 0)::integer FROM hon.saas_creative_lots x WHERE x.school_id = school));
END $$;

-- ---------- ACLs ----------
DO $$ DECLARE r text; f text; BEGIN
  REVOKE ALL ON TABLE hon.saas_extra_location_prices FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.saas_extra_location_prices FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.saas_extra_location_price(text,timestamptz)','hon.saas_location_count(uuid)','hon.read_saas_school_location_pricing(text,uuid)',
    'hon.saas_creative_schedule_window(uuid,timestamptz)','hon.saas_creative_window_unopened(uuid,jsonb,timestamptz)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_saas_school_location_pricing(text,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
