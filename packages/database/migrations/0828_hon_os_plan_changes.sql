BEGIN;

-- 0828 (owner decisions David 2027-01-01: a "HON OS Done With You" school can move back to HON OS "any time, effective at
-- the next bill, no partial refund"; a founder goes back to the founder HON OS price; the extra creative credits stop then
-- and never carry over. A HON OS school can also upgrade to Done With You by itself: the upgrade starts now and the
-- school pays now only the prorated difference for the rest of the period already paid).
--
-- 1. hon.saas_schedule_plan_changes: one row per plan change of a paying (ACTIVE, recurring) schedule plan. It holds the
--    offer before and after, the base price before and after, and the new recurring total the owner confirmed.
--    PENDING_PROVIDER until the API reports the provider change, then APPLIED or FAILED. Rows never change otherwise and
--    are never deleted. Only a move to another plan of the same kind (monthly, annual, founder monthly, founder annual) in
--    the offer set the school bought from is allowed.
-- 2. A DOWNGRADE (cheaper plan): the provider swaps the base price with no proration, so the period already paid keeps its
--    plan and nothing is refunded; the next bill charges the new price. An UPGRADE (dearer plan): the provider swaps the
--    base price and charges the prorated difference now (refused with no change if that charge is declined, as a location
--    ADD in 0812); the plan and its credits start now. applied_at is when the provider changed. The upgrade's proration
--    invoice is never a paid period: hon.saas_location_change_invoice_known (0812, the webhook's check) now also knows it.
-- 3. hon.saas_schedule_effective_locked_price (0812) adds every APPLIED plan change made at or before the time asked, as
--    it already adds location changes. The paid-period amount check (ingest) and the commit-time credit check call it for
--    the period's start, so the renewal after a downgrade must equal the lower total.
-- 4. hon.saas_binding_offer_at(binding, at): the offer a plan is on at a time: the last upgrade APPLIED by then, or the
--    last downgrade APPLIED before the paid period covering that time started, else the offer bought. On an upgrade each
--    location's current monthly creative window gets one more INCLUDED_MONTHLY lot (the difference, same window end, so
--    nothing carries over); saas_creative_lots gets a plan_change_id for it, and the open-window read ignores such lots. hon.saas_binding_plan_credits (0827) and
--    hon.school_plan_features (0707) use it, so the 24,000 credits and the plan name last to the end of the period already
--    paid and stop with the next one.
-- 5. hon.saas_location_change_provider (0812) gives the provider the base price after plan changes. A new location change
--    waits while a plan change is pending, and a plan change waits while a location change is pending.
-- 6. request/complete/resume/read entry points for the same people who may change locations (0812), over the runtime role.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HON OS plan changes require a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.saas_binding_plan_credits(uuid,timestamptz)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0827 first'; END IF;
END $$;

-- ---------- change records ----------
CREATE TABLE hon.saas_schedule_plan_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES hon.organizations(id),
  binding_id uuid NOT NULL REFERENCES hon.saas_schedule_bindings(id),
  requested_from_school_id uuid NOT NULL REFERENCES hon.schools(id),
  from_offer_id uuid NOT NULL REFERENCES hon.saas_offer_set_offers(id),
  to_offer_id uuid NOT NULL REFERENCES hon.saas_offer_set_offers(id),
  from_base_minor integer NOT NULL CHECK (from_base_minor BETWEEN 100 AND 10000000),
  to_base_minor integer NOT NULL CHECK (to_base_minor BETWEEN 100 AND 10000000),
  recurring_total_minor integer NOT NULL CHECK (recurring_total_minor BETWEEN 100 AND 10000000),
  status text NOT NULL CHECK (status IN ('PENDING_PROVIDER','APPLIED','FAILED')),
  failure_reason text CHECK (failure_reason IS NULL OR failure_reason IN ('PROVIDER_REJECTED','CHANGED_BEFORE_PROVIDER')),
  provider_invoice_reference text CHECK (provider_invoice_reference IS NULL OR provider_invoice_reference ~ '^in_[A-Za-z0-9]{1,100}$'),
  prorated_amount_minor integer CHECK (prorated_amount_minor IS NULL OR prorated_amount_minor BETWEEN 0 AND 10000000),
  requested_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  idempotency_key uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  requested_at timestamptz NOT NULL,
  applied_at timestamptz,
  completed_at timestamptz,
  UNIQUE (requested_by_principal_id, idempotency_key),
  CHECK (to_offer_id <> from_offer_id AND to_base_minor <> from_base_minor),
  -- An applied upgrade cites its paid proration invoice; a downgrade never has one.
  CHECK ((provider_invoice_reference IS NULL) = (prorated_amount_minor IS NULL)),
  CHECK (CASE WHEN to_base_minor < from_base_minor THEN provider_invoice_reference IS NULL
    ELSE (status = 'APPLIED') = (provider_invoice_reference IS NOT NULL) END),
  CHECK ((status = 'APPLIED') = (applied_at IS NOT NULL)),
  CHECK ((status = 'PENDING_PROVIDER') = (completed_at IS NULL)),
  CHECK ((status = 'FAILED') = (failure_reason IS NOT NULL))
);
CREATE UNIQUE INDEX saas_plan_change_one_pending ON hon.saas_schedule_plan_changes(organization_id) WHERE status = 'PENDING_PROVIDER';
CREATE UNIQUE INDEX saas_plan_change_invoice ON hon.saas_schedule_plan_changes(provider_invoice_reference) WHERE provider_invoice_reference IS NOT NULL;
CREATE INDEX saas_plan_change_binding ON hon.saas_schedule_plan_changes(binding_id, applied_at) WHERE status = 'APPLIED';

-- Only the outcome columns move, once, from PENDING_PROVIDER. Everything else is fixed evidence.
CREATE FUNCTION hon.guard_saas_plan_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, hon AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'SAAS_PLAN_CHANGE_IMMUTABLE' USING ERRCODE = '55000'; END IF;
  IF OLD.status <> 'PENDING_PROVIDER' OR NEW.status NOT IN ('APPLIED','FAILED')
    OR (NEW.id, NEW.organization_id, NEW.binding_id, NEW.requested_from_school_id, NEW.from_offer_id, NEW.to_offer_id, NEW.from_base_minor,
        NEW.to_base_minor, NEW.recurring_total_minor, NEW.requested_by_principal_id, NEW.idempotency_key, NEW.request_fingerprint, NEW.requested_at)
       IS DISTINCT FROM
       (OLD.id, OLD.organization_id, OLD.binding_id, OLD.requested_from_school_id, OLD.from_offer_id, OLD.to_offer_id, OLD.from_base_minor,
        OLD.to_base_minor, OLD.recurring_total_minor, OLD.requested_by_principal_id, OLD.idempotency_key, OLD.request_fingerprint, OLD.requested_at) THEN
    RAISE EXCEPTION 'SAAS_PLAN_CHANGE_IMMUTABLE' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER saas_guarded BEFORE UPDATE OR DELETE ON hon.saas_schedule_plan_changes
  FOR EACH ROW EXECUTE FUNCTION hon.guard_saas_plan_change();
CREATE TRIGGER saas_no_truncate BEFORE TRUNCATE ON hon.saas_schedule_plan_changes
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_saas_plan_change();

-- A location change never starts while a plan change waits on the provider (the provider's base line is about to move).
-- Both requests lock the organization row first, so the two checks cannot pass together.
CREATE FUNCTION hon.guard_saas_location_change_plan_pending() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM hon.saas_schedule_plan_changes x WHERE x.organization_id = NEW.organization_id AND x.status = 'PENDING_PROVIDER') THEN
    RAISE EXCEPTION 'SAAS_LOCATION_CHANGE_IN_PROGRESS' USING ERRCODE = '40001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER saas_plan_change_pending BEFORE INSERT ON hon.saas_schedule_location_changes
  FOR EACH ROW EXECUTE FUNCTION hon.guard_saas_location_change_plan_pending();

-- ---------- which plan, at which price ----------
-- The plan's base price now: the checkout base (0811 group plans split it from the extra locations) after plan changes.
CREATE FUNCTION hon.saas_binding_base_price(p_binding uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT coalesce((SELECT c.to_base_minor FROM hon.saas_schedule_plan_changes c WHERE c.binding_id = b.id AND c.status = 'APPLIED'
      ORDER BY c.applied_at DESC, c.id DESC LIMIT 1),
    (b.requirements->'locations'->>'basePriceMinor')::integer, (b.requirements->>'lockedPriceMinor')::integer)
  FROM hon.saas_schedule_bindings b WHERE b.id = p_binding
$$;

-- The offer the provider bills now (the last applied change), else the one bought.
CREATE FUNCTION hon.saas_binding_billed_offer(p_binding uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT coalesce((SELECT c.to_offer_id FROM hon.saas_schedule_plan_changes c WHERE c.binding_id = b.id AND c.status = 'APPLIED'
      ORDER BY c.applied_at DESC, c.id DESC LIMIT 1), (b.requirements->>'offerId')::uuid)
  FROM hon.saas_schedule_bindings b WHERE b.id = p_binding
$$;

-- The offer a plan is on at p_at: an upgrade counts from when it was applied (its difference is paid then); a downgrade
-- from the first paid period that starts after it, so a period already paid keeps the plan it was paid at.
CREATE FUNCTION hon.saas_binding_offer_at(p_binding uuid, p_at timestamptz) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT coalesce((SELECT c.to_offer_id FROM hon.saas_schedule_plan_changes c WHERE c.binding_id = b.id AND c.status = 'APPLIED'
      AND c.applied_at <= CASE WHEN c.to_base_minor > c.from_base_minor THEN p_at ELSE coalesce((SELECT max(q.covered_starts_at)
        FROM hon.saas_schedule_paid_periods q WHERE q.binding_id = b.id AND q.covered_starts_at <= p_at), p_at) END
      ORDER BY c.applied_at DESC, c.id DESC LIMIT 1), (b.requirements->>'offerId')::uuid)
  FROM hon.saas_schedule_bindings b WHERE b.id = p_binding
$$;

-- 0812 body plus applied plan changes (each adds its base price difference from the time the provider changed).
CREATE OR REPLACE FUNCTION hon.saas_schedule_effective_locked_price(p_binding uuid, p_at timestamptz) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT ((b.requirements->>'lockedPriceMinor')::bigint
    + coalesce((SELECT sum(CASE c.kind WHEN 'ADD' THEN c.unit_price_minor ELSE -c.unit_price_minor END)
        FROM hon.saas_schedule_location_changes c
        WHERE c.binding_id = b.id AND c.status = 'APPLIED' AND c.applied_at <= p_at), 0)
    + coalesce((SELECT sum(c.to_base_minor - c.from_base_minor) FROM hon.saas_schedule_plan_changes c
        WHERE c.binding_id = b.id AND c.status = 'APPLIED' AND c.applied_at <= p_at), 0))::integer
  FROM hon.saas_schedule_bindings b WHERE b.id = p_binding
$$;

-- 0827 helper, now following the plan the period was paid at.
CREATE OR REPLACE FUNCTION hon.saas_binding_plan_credits(p_binding uuid, p_at timestamptz) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT greatest((SELECT monthly_included_credits FROM hon.saas_creative_program WHERE program_id = 1), coalesce(o.planned_monthly_premium_credits, 0))
    FROM hon.saas_offer_set_offers o WHERE o.id = hon.saas_binding_offer_at(p_binding, p_at)
$$;

-- 0812 body; the base price is the one after plan changes.
CREATE OR REPLACE FUNCTION hon.saas_location_change_provider(c hon.saas_schedule_location_changes) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT CASE WHEN c.binding_id IS NULL OR c.status <> 'PENDING_PROVIDER' THEN NULL ELSE
    jsonb_build_object('bindingId', b.id, 'changeKey', c.id, 'mode', b.provider_mode, 'accountReference', b.provider_account_reference,
      'subscriptionReference', b.provider_subscription_reference, 'scheduleReference', b.provider_schedule_reference,
      'billingInterval', b.requirements->>'billingInterval',
      'basePriceMinor', hon.saas_binding_base_price(b.id),
      'extraCountBefore', c.from_count - 1, 'extraCountAfter', c.to_count - 1,
      'extraLocationPriceMinor', c.unit_price_minor, 'prorate', c.kind = 'ADD') END
  FROM hon.saas_schedule_bindings b WHERE b.id = c.binding_id
$$;

-- 0707 body; a schedule plan's offer is the one it is on now (after a change, from the next paid period).
CREATE OR REPLACE FUNCTION hon.school_plan_features(p_org uuid, p_school uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, hon AS $$
DECLARE cur hon.hq_school_plan_assignments%ROWTYPE; every text[] := hon.saas_plan_capabilities('COMPLETE'); included text[];
  src text; plan text;
BEGIN
  -- 0707: a verified paid subscription (0230 schedule binding that activated access) decides first.
  IF (hon.saas_organization_access(p_org)->>'source') = 'PAYMENT_ACTIVATED' THEN
    -- Either payment path (0235): a 0230 schedule binding (its offer) or a 0182 HON OS checkout (its subscription's offer).
    SELECT o.capabilities, o.display_name INTO included, plan FROM hon.saas_access_states st
      LEFT JOIN hon.saas_schedule_bindings b ON st.activation_source = 'SCHEDULE_BINDING' AND b.id = st.binding_id
        AND b.organization_id = st.organization_id AND b.status = 'ACTIVE'
      LEFT JOIN hon.saas_subscriptions sub ON st.activation_source IS NULL AND sub.id = st.subscription_id
        AND sub.organization_id = st.organization_id AND sub.status = 'IN_SERVICE'
      JOIN hon.saas_offer_set_offers o ON o.id = coalesce(CASE WHEN b.id IS NOT NULL THEN hon.saas_binding_offer_at(b.id, clock_timestamp()) END,
        sub.hon_os_offer_id)
    WHERE st.organization_id = p_org AND st.state = 'PAYMENT_ACTIVE';
    IF included IS NOT NULL THEN src := 'SUBSCRIPTION'; END IF;
  END IF;
  IF included IS NULL THEN
    cur := hon.hq_school_plan_current(p_org);
    IF cur.action = 'ASSIGN' AND cur.source = 'OFFER' AND cur.school_id = p_school THEN
      SELECT o.capabilities INTO included FROM hon.saas_offer_set_offers o WHERE o.id = cur.offer_id;
      src := 'OFFER'; plan := cur.plan_name;
    END IF;
  END IF;
  IF included IS NULL THEN
    RETURN jsonb_build_object('source', CASE WHEN cur.action = 'ASSIGN' THEN cur.source ELSE 'NONE' END,
      'planName', CASE WHEN cur.action = 'ASSIGN' THEN cur.plan_name END,
      'included', to_jsonb(every), 'locked', '[]'::jsonb);
  END IF;
  RETURN jsonb_build_object('source', src, 'planName', plan,
    'included', to_jsonb(ARRAY(SELECT c FROM unnest(every) WITH ORDINALITY AS x(c, n) WHERE c = ANY(included) ORDER BY n)),
    'locked', to_jsonb(ARRAY(SELECT c FROM unnest(every) WITH ORDINALITY AS x(c, n) WHERE NOT c = ANY(included) ORDER BY n)));
END $$;

-- ---------- json ----------
CREATE FUNCTION hon.saas_plan_change_json(c hon.saas_schedule_plan_changes) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object('changeId', c.id, 'organizationId', c.organization_id, 'status', c.status,
    'fromOfferId', c.from_offer_id, 'fromPlanName', (SELECT o.display_name FROM hon.saas_offer_set_offers o WHERE o.id = c.from_offer_id),
    'toOfferId', c.to_offer_id, 'toPlanName', (SELECT o.display_name FROM hon.saas_offer_set_offers o WHERE o.id = c.to_offer_id),
    'fromBasePriceMinor', c.from_base_minor, 'toBasePriceMinor', c.to_base_minor, 'recurringTotalMinor', c.recurring_total_minor,
    'failureReason', c.failure_reason, 'proratedAmountMinor', c.prorated_amount_minor,
    'requestedAt', to_char(c.requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'completedAt', CASE WHEN c.completed_at IS NOT NULL THEN to_char(c.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END)
$$;

-- The provider instruction for a change still PENDING_PROVIDER (never secrets; references the binding already holds).
CREATE FUNCTION hon.saas_plan_change_provider(c hon.saas_schedule_plan_changes) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT CASE WHEN c.status <> 'PENDING_PROVIDER' THEN NULL ELSE
    jsonb_build_object('bindingId', b.id, 'changeKey', c.id, 'mode', b.provider_mode, 'accountReference', b.provider_account_reference,
      'subscriptionReference', b.provider_subscription_reference, 'scheduleReference', b.provider_schedule_reference,
      'billingInterval', b.requirements->>'billingInterval', 'fromBasePriceMinor', c.from_base_minor, 'toBasePriceMinor', c.to_base_minor,
      'prorate', c.to_base_minor > c.from_base_minor) END
  FROM hon.saas_schedule_bindings b WHERE b.id = c.binding_id
$$;

-- The other plans of the same kind in the set the plan was bought from (a founder moves only between founder prices).
-- No upgrade while a downgrade waits for the next bill: the period is already paid at the dearer plan, so charging the
-- difference again would bill it twice.
CREATE FUNCTION hon.saas_plan_change_targets(p_binding uuid) RETURNS SETOF hon.saas_offer_set_offers
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT t.* FROM hon.saas_offer_set_offers cur JOIN hon.saas_offer_set_offers t ON t.set_id = cur.set_id AND t.offer_kind = cur.offer_kind
    AND t.display_name <> cur.display_name AND t.billing_interval = cur.billing_interval
  WHERE cur.id = hon.saas_binding_billed_offer(p_binding) AND t.price_minor <> hon.saas_binding_base_price(p_binding)
    AND t.price_minor >= 100
    AND (t.price_minor < hon.saas_binding_base_price(p_binding)
      OR hon.saas_binding_offer_at(p_binding, clock_timestamp()) = hon.saas_binding_billed_offer(p_binding))
  ORDER BY t.price_minor DESC, t.id
$$;

-- ---------- owner asks ----------
CREATE FUNCTION hon.request_saas_plan_change(p_subject text, p_school uuid, p jsonb, p_key uuid, p_request uuid, p_correlation uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor record; at timestamptz := clock_timestamp(); fp text; prior hon.saas_schedule_plan_changes%ROWTYPE;
  c hon.saas_schedule_plan_changes%ROWTYPE; b hon.saas_schedule_bindings%ROWTYPE; t hon.saas_offer_set_offers%ROWTYPE;
  ks text[]; base integer; total bigint; v_to uuid;
BEGIN
  SELECT * INTO actor FROM hon.saas_require_location_changer(p_subject, p_school);
  IF actor.principal_id IS NULL THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF p_key IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  ks := (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k);
  IF ks IS DISTINCT FROM ARRAY['expectedRecurringTotalMinor','toOfferId'] OR jsonb_typeof(p->'toOfferId') <> 'string'
    OR p->>'toOfferId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    OR jsonb_typeof(p->'expectedRecurringTotalMinor') <> 'number' OR p->>'expectedRecurringTotalMinor' !~ '^[1-9][0-9]{2,7}$' THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  v_to := (p->>'toOfferId')::uuid;
  fp := encode(sha256(convert_to(jsonb_build_object('school', p_school, 'input', p)::text, 'UTF8')), 'hex');

  SELECT * INTO prior FROM hon.saas_schedule_plan_changes WHERE requested_by_principal_id = actor.principal_id AND idempotency_key = p_key;
  IF prior.id IS NOT NULL THEN
    IF prior.request_fingerprint <> fp THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE = '23505'; END IF;
    RETURN jsonb_build_object('change', hon.saas_plan_change_json(prior), 'provider', hon.saas_plan_change_provider(prior), 'replayed', true);
  END IF;

  -- Same lock order as a location change (0812): organization, its schools, then the plan.
  PERFORM 1 FROM hon.organizations o WHERE o.id = actor.organization_id AND o.status = 'ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_PLAN_CHANGE_UNAVAILABLE' USING ERRCODE = '23514'; END IF;
  IF (hon.saas_entitlement_json(actor.organization_id)->>'inEffect')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'SAAS_PLAN_CHANGE_UNAVAILABLE' USING ERRCODE = '23514', DETAIL = 'NOT_IN_EFFECT'; END IF;
  PERFORM 1 FROM hon.schools s WHERE s.organization_id = actor.organization_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM hon.saas_schedule_plan_changes x WHERE x.organization_id = actor.organization_id AND x.status = 'PENDING_PROVIDER')
    OR EXISTS (SELECT 1 FROM hon.saas_schedule_location_changes x WHERE x.organization_id = actor.organization_id AND x.status = 'PENDING_PROVIDER') THEN
    RAISE EXCEPTION 'SAAS_PLAN_CHANGE_IN_PROGRESS' USING ERRCODE = '40001'; END IF;
  IF EXISTS (SELECT 1 FROM hon.saas_schedule_bindings x WHERE x.organization_id = actor.organization_id
      AND x.status IN ('PENDING_PROVIDER_BINDING','BOUND_TEST_ONLY','NEEDS_REVIEW')) THEN
    RAISE EXCEPTION 'SAAS_PLAN_CHANGE_UNAVAILABLE' USING ERRCODE = '23514', DETAIL = 'PLAN_NOT_SETTLED'; END IF;
  SELECT * INTO b FROM hon.saas_schedule_bindings x WHERE x.organization_id = actor.organization_id AND x.status = 'ACTIVE'
    ORDER BY x.created_at DESC LIMIT 1 FOR UPDATE;
  IF b.id IS NULL OR b.requirements->>'billingInterval' NOT IN ('MONTHLY','ANNUAL') OR b.provider_account_reference IS NULL
    OR b.provider_subscription_reference IS NULL OR b.provider_schedule_reference IS NULL THEN
    RAISE EXCEPTION 'SAAS_PLAN_CHANGE_UNAVAILABLE' USING ERRCODE = '23514', DETAIL = 'NO_PAYING_PLAN'; END IF;
  SELECT * INTO t FROM hon.saas_plan_change_targets(b.id) x WHERE x.id = v_to;
  IF t.id IS NULL THEN RAISE EXCEPTION 'SAAS_PLAN_CHANGE_NOT_ALLOWED' USING ERRCODE = '23514'; END IF;
  base := hon.saas_binding_base_price(b.id);
  total := hon.saas_schedule_effective_locked_price(b.id, 'infinity') + (t.price_minor - base);
  IF total < 100 OR total > 10000000 THEN RAISE EXCEPTION 'SAAS_PLAN_CHANGE_NOT_ALLOWED' USING ERRCODE = '23514'; END IF;
  IF (p->>'expectedRecurringTotalMinor')::bigint <> total THEN RAISE EXCEPTION 'SAAS_PLAN_PRICE_CONFIRMATION_REQUIRED' USING ERRCODE = '23514'; END IF;

  INSERT INTO hon.saas_schedule_plan_changes(organization_id, binding_id, requested_from_school_id, from_offer_id, to_offer_id, from_base_minor,
      to_base_minor, recurring_total_minor, status, requested_by_principal_id, idempotency_key, request_fingerprint, requested_at)
    VALUES (actor.organization_id, b.id, p_school, hon.saas_binding_billed_offer(b.id), t.id, base, t.price_minor, total, 'PENDING_PROVIDER',
      actor.principal_id, p_key, fp, at)
    RETURNING * INTO c;
  INSERT INTO hon.audit_events(organization_id, school_id, actor_principal_id, source, action_code, entity_type, entity_id, prior_state, next_state,
      result, request_id, correlation_id, occurred_at)
    VALUES (c.organization_id, p_school, actor.principal_id, 'HUMAN_UI', 'saas.plan_change.requested', 'SAAS_PLAN_CHANGE', c.id, NULL,
      hon.saas_plan_change_json(c), 'SUCCEEDED', p_request, p_correlation, at);
  RETURN jsonb_build_object('change', hon.saas_plan_change_json(c), 'provider', hon.saas_plan_change_provider(c), 'replayed', false);
END $$;

-- ---------- upgrade: proration invoice and this month's extra credits ----------
-- 0812 body plus an applied upgrade's proration invoice: the webhook acknowledges it, never a paid period.
CREATE OR REPLACE FUNCTION hon.saas_location_change_invoice_known(p_binding uuid, p_invoice text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT EXISTS (SELECT 1 FROM hon.saas_schedule_location_changes c
    WHERE c.binding_id = p_binding AND c.provider_invoice_reference = p_invoice AND c.status = 'APPLIED')
  OR EXISTS (SELECT 1 FROM hon.saas_schedule_plan_changes c
    WHERE c.binding_id = p_binding AND c.provider_invoice_reference = p_invoice AND c.status = 'APPLIED')
$$;

-- An upgrade's top-up for the window already open: an INCLUDED_MONTHLY lot of the same window that cites the change.
ALTER TABLE hon.saas_creative_lots ADD COLUMN plan_change_id uuid REFERENCES hon.saas_schedule_plan_changes(id) ON DELETE RESTRICT;
ALTER TABLE hon.saas_creative_lots ADD CONSTRAINT saas_creative_lots_plan_change_check
  CHECK (plan_change_id IS NULL OR (lot_kind = 'INCLUDED_MONTHLY' AND binding_id IS NOT NULL));
DROP INDEX hon.saas_creative_one_binding_window_grant;
CREATE UNIQUE INDEX saas_creative_one_binding_window_grant ON hon.saas_creative_lots (school_id, binding_id, window_index)
  WHERE lot_kind = 'INCLUDED_MONTHLY' AND binding_id IS NOT NULL AND plan_change_id IS NULL;
CREATE UNIQUE INDEX saas_creative_one_plan_change_grant ON hon.saas_creative_lots (school_id, plan_change_id) WHERE plan_change_id IS NOT NULL;

-- 0827 body; the window's own lot is the one no plan change added.
CREATE OR REPLACE FUNCTION hon.saas_creative_open_window(p_school uuid, p_actor uuid, p_at timestamptz) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE e jsonb; v_lot uuid; v_credits integer; v_org uuid; sw record;
BEGIN
  PERFORM hon.saas_creative_expire_lots(p_school, p_actor, p_at);
  e := hon.saas_creative_eligibility(p_school, p_at);
  IF NOT (e->>'eligible')::boolean THEN RETURN NULL; END IF;
  SELECT organization_id INTO v_org FROM hon.saas_creative_wallets WHERE school_id = p_school;
  v_credits := hon.saas_creative_included_credits(p_school, e, p_at);
  IF e->>'subscriptionId' IS NULL THEN
    -- 0811: a schedule plan's window (a trial or free-mode window alone opens no included lot).
    SELECT * INTO sw FROM hon.saas_creative_schedule_window(p_school, p_at);
    IF sw.binding_id IS NULL THEN RETURN NULL; END IF;
    SELECT id INTO v_lot FROM hon.saas_creative_lots WHERE lot_kind = 'INCLUDED_MONTHLY' AND school_id = p_school
      AND binding_id = sw.binding_id AND window_index = sw.window_index AND plan_change_id IS NULL;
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

-- Each active location's current window gets the new plan's credits less what the window already granted; the lot ends
-- with the window, so nothing carries over. Later windows open at the new plan's credits (saas_binding_offer_at).
CREATE FUNCTION hon.saas_plan_upgrade_credits(c hon.saas_schedule_plan_changes, p_actor uuid, p_at timestamptz) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE s uuid; own hon.saas_creative_lots%ROWTYPE; extra integer; v_lot uuid;
BEGIN
  IF NOT hon.saas_creative_program_active() THEN RETURN; END IF;
  FOR s IN SELECT x.id FROM hon.schools x WHERE x.organization_id = c.organization_id AND x.status = 'ACTIVE' ORDER BY x.id LOOP
    PERFORM hon.saas_creative_lock_wallet(s, p_at);
    PERFORM hon.saas_creative_open_window(s, p_actor, p_at);
    SELECT l.* INTO own FROM hon.saas_creative_schedule_window(s, p_at) w JOIN hon.saas_creative_lots l ON l.school_id = s
      AND l.lot_kind = 'INCLUDED_MONTHLY' AND l.binding_id = w.binding_id AND l.window_index = w.window_index AND l.plan_change_id IS NULL
      WHERE w.binding_id = c.binding_id;
    IF own.id IS NULL THEN CONTINUE; END IF;
    extra := hon.saas_binding_plan_credits(c.binding_id, p_at) - (SELECT sum(l.credits) FROM hon.saas_creative_lots l WHERE l.school_id = s
      AND l.lot_kind = 'INCLUDED_MONTHLY' AND l.binding_id = own.binding_id AND l.window_index = own.window_index);
    IF extra <= 0 THEN CONTINUE; END IF;
    INSERT INTO hon.saas_creative_lots(school_id, organization_id, lot_kind, credits, binding_id, window_index, window_start, window_end, expires_at,
        granted_by_principal_id, granted_at, plan_change_id)
      VALUES (s, own.organization_id, 'INCLUDED_MONTHLY', extra, own.binding_id, own.window_index, own.window_start, own.window_end, own.window_end,
        p_actor, p_at, c.id)
      RETURNING id INTO v_lot;
    INSERT INTO hon.saas_creative_ledger(school_id, organization_id, lot_id, entry_kind, credits, actor_principal_id, occurred_at)
      VALUES (s, own.organization_id, v_lot, 'GRANT', extra, p_actor, p_at);
    PERFORM hon.saas_creative_touch_wallet(s, p_at);
  END LOOP;
END $$;

-- ---------- a person allowed to change this organization's plan records the provider outcome ----------
CREATE FUNCTION hon.complete_saas_plan_change(p_subject text, p_school uuid, p_change uuid, p jsonb, p_request uuid, p_correlation uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor record; c hon.saas_schedule_plan_changes%ROWTYPE; at timestamptz := clock_timestamp(); ks text[]; changed timestamptz;
BEGIN
  SELECT * INTO actor FROM hon.saas_require_location_changer(p_subject, p_school);
  IF actor.principal_id IS NULL THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF p_change IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  ks := (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k);
  IF NOT ((p->>'status' = 'APPLIED' AND ks = ARRAY['changedAt','invoiceReference','proratedAmountMinor','status']
        AND (jsonb_typeof(p->'changedAt') = 'null' OR (jsonb_typeof(p->'changedAt') = 'string'
          AND p->>'changedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$'))
        AND (jsonb_typeof(p->'invoiceReference') = 'null' OR (jsonb_typeof(p->'invoiceReference') = 'string' AND p->>'invoiceReference' ~ '^in_[A-Za-z0-9]{1,100}$'))
        AND (jsonb_typeof(p->'proratedAmountMinor') = 'null' OR (jsonb_typeof(p->'proratedAmountMinor') = 'number' AND p->>'proratedAmountMinor' ~ '^(0|[1-9][0-9]{0,7})$')))
      OR (p->>'status' = 'FAILED' AND ks = ARRAY['failureReason','status']
        AND p->>'failureReason' IN ('PROVIDER_REJECTED','CHANGED_BEFORE_PROVIDER'))) THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  BEGIN changed := (p->>'changedAt')::timestamptz;
  EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END;
  PERFORM 1 FROM hon.organizations o WHERE o.id = actor.organization_id FOR UPDATE;
  SELECT * INTO c FROM hon.saas_schedule_plan_changes WHERE id = p_change FOR UPDATE;
  IF c.id IS NULL OR c.organization_id <> actor.organization_id THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  IF c.status <> 'PENDING_PROVIDER' THEN
    IF c.status = p->>'status' THEN
      RETURN jsonb_build_object('change', hon.saas_plan_change_json(c), 'provider', NULL, 'replayed', true); END IF;
    RAISE EXCEPTION 'SAAS_VERSION_CONFLICT' USING ERRCODE = '40001';
  END IF;
  IF p->>'status' = 'APPLIED' THEN
    -- An upgrade cites its paid proration invoice (at most the price difference); a downgrade has none.
    IF (c.to_base_minor > c.from_base_minor) <> (p->>'invoiceReference' IS NOT NULL) OR (p->>'invoiceReference' IS NULL) <> (p->>'proratedAmountMinor' IS NULL)
      OR coalesce((p->>'proratedAmountMinor')::integer, 0) > greatest(c.to_base_minor - c.from_base_minor, 0) THEN
      RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
    IF EXISTS (SELECT 1 FROM hon.saas_schedule_location_changes x WHERE x.provider_invoice_reference = p->>'invoiceReference') THEN
      RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
    -- applied_at is when the provider changed (never before the request, never after now).
    UPDATE hon.saas_schedule_plan_changes SET status = 'APPLIED', completed_at = at,
      applied_at = greatest(c.requested_at, least(at, coalesce(changed, c.requested_at))),
      provider_invoice_reference = p->>'invoiceReference', prorated_amount_minor = (p->>'proratedAmountMinor')::integer
      WHERE id = c.id RETURNING * INTO c;
    IF c.to_base_minor > c.from_base_minor THEN PERFORM hon.saas_plan_upgrade_credits(c, actor.principal_id, at); END IF;
  ELSE
    UPDATE hon.saas_schedule_plan_changes SET status = 'FAILED', failure_reason = p->>'failureReason', completed_at = at
      WHERE id = c.id RETURNING * INTO c;
  END IF;
  INSERT INTO hon.audit_events(organization_id, school_id, actor_principal_id, source, action_code, entity_type, entity_id, prior_state, next_state,
      result, request_id, correlation_id, occurred_at)
    VALUES (c.organization_id, p_school, actor.principal_id, 'HUMAN_UI',
      CASE c.status WHEN 'APPLIED' THEN 'saas.plan_change.applied' ELSE 'saas.plan_change.failed' END, 'SAAS_PLAN_CHANGE', c.id, NULL,
      hon.saas_plan_change_json(c), 'SUCCEEDED', p_request, p_correlation, at);
  RETURN jsonb_build_object('change', hon.saas_plan_change_json(c), 'provider', NULL, 'replayed', false);
END $$;

-- ---------- "Check again": the provider instruction of a change still in flight ----------
CREATE FUNCTION hon.resume_saas_plan_change(p_subject text, p_school uuid, p_change uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor record; c hon.saas_schedule_plan_changes%ROWTYPE;
BEGIN
  SELECT * INTO actor FROM hon.saas_require_location_changer(p_subject, p_school);
  IF p_change IS NULL THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  SELECT * INTO c FROM hon.saas_schedule_plan_changes WHERE id = p_change;
  IF c.id IS NULL OR c.organization_id <> actor.organization_id THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('change', hon.saas_plan_change_json(c), 'provider', hon.saas_plan_change_provider(c), 'replayed', true);
END $$;

-- ---------- read: the plan now, the plans it can move to with the new total, the next bill, recent changes ----------
CREATE FUNCTION hon.read_saas_plan_changes(p_subject text, p_school uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor record; b hon.saas_schedule_bindings%ROWTYPE; cur integer; base integer; o hon.saas_offer_set_offers%ROWTYPE;
  at timestamptz := clock_timestamp(); next_bill timestamptz;
BEGIN
  SELECT * INTO actor FROM hon.saas_require_location_changer(p_subject, p_school);
  IF actor.principal_id IS NULL THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  SELECT * INTO b FROM hon.saas_schedule_bindings x WHERE x.organization_id = actor.organization_id AND x.status = 'ACTIVE'
    AND x.requirements->>'billingInterval' IN ('MONTHLY','ANNUAL') ORDER BY x.created_at DESC LIMIT 1;
  IF b.id IS NOT NULL THEN
    cur := hon.saas_schedule_effective_locked_price(b.id, 'infinity'); base := hon.saas_binding_base_price(b.id);
    SELECT * INTO o FROM hon.saas_offer_set_offers WHERE id = hon.saas_binding_billed_offer(b.id);
    SELECT max(q.covered_ends_at) INTO next_bill FROM hon.saas_schedule_paid_periods q WHERE q.binding_id = b.id;
  END IF;
  RETURN jsonb_build_object('schoolId', p_school, 'organizationId', actor.organization_id,
    'plan', CASE WHEN b.id IS NULL THEN NULL ELSE jsonb_build_object('offerId', o.id, 'planName', o.display_name, 'offerKind', o.offer_kind,
      'billingInterval', b.requirements->>'billingInterval', 'basePriceMinor', base, 'recurringTotalMinor', cur,
      'nextBillAt', CASE WHEN next_bill IS NOT NULL AND next_bill <> 'infinity' THEN to_char(next_bill AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END) END,
    'options', CASE WHEN b.id IS NULL THEN '[]'::jsonb ELSE (SELECT coalesce(jsonb_agg(jsonb_build_object('offerId', t.id, 'planName', t.display_name,
        'basePriceMinor', t.price_minor, 'recurringTotalMinor', cur + t.price_minor - base,
        'monthlyPremiumCredits', greatest((SELECT monthly_included_credits FROM hon.saas_creative_program WHERE program_id = 1),
          coalesce(t.planned_monthly_premium_credits, 0)))), '[]'::jsonb) FROM hon.saas_plan_change_targets(b.id) t) END,
    'canChange', b.id IS NOT NULL AND b.provider_schedule_reference IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM hon.saas_schedule_bindings x WHERE x.organization_id = actor.organization_id
        AND x.status IN ('PENDING_PROVIDER_BINDING','BOUND_TEST_ONLY','NEEDS_REVIEW'))
      AND NOT EXISTS (SELECT 1 FROM hon.saas_schedule_plan_changes x WHERE x.organization_id = actor.organization_id AND x.status = 'PENDING_PROVIDER')
      AND NOT EXISTS (SELECT 1 FROM hon.saas_schedule_location_changes x WHERE x.organization_id = actor.organization_id AND x.status = 'PENDING_PROVIDER'),
    'changes', (SELECT coalesce(jsonb_agg(hon.saas_plan_change_json(x) ORDER BY x.requested_at DESC, x.id), '[]'::jsonb)
      FROM (SELECT * FROM hon.saas_schedule_plan_changes y WHERE y.organization_id = actor.organization_id
        ORDER BY y.requested_at DESC, y.id LIMIT 20) x),
    'asOf', to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END $$;

-- ---------- ACL: the runtime reaches only the four entry points ----------
DO $$ DECLARE r text; f text; BEGIN
  ALTER TABLE hon.saas_schedule_plan_changes ENABLE ROW LEVEL SECURITY;
  ALTER TABLE hon.saas_schedule_plan_changes FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON hon.saas_schedule_plan_changes FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON hon.saas_schedule_plan_changes FROM %I', r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_saas_plan_change()','hon.guard_saas_location_change_plan_pending()',
      'hon.saas_binding_base_price(uuid)','hon.saas_binding_billed_offer(uuid)','hon.saas_binding_offer_at(uuid,timestamptz)',
      'hon.saas_plan_change_json(hon.saas_schedule_plan_changes)','hon.saas_plan_change_provider(hon.saas_schedule_plan_changes)',
      'hon.saas_plan_change_targets(uuid)','hon.saas_plan_upgrade_credits(hon.saas_schedule_plan_changes,uuid,timestamptz)',
      'hon.request_saas_plan_change(text,uuid,jsonb,uuid,uuid,uuid)','hon.complete_saas_plan_change(text,uuid,uuid,jsonb,uuid,uuid)',
      'hon.resume_saas_plan_change(text,uuid,uuid)','hon.read_saas_plan_changes(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.request_saas_plan_change(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.complete_saas_plan_change(text,uuid,uuid,jsonb,uuid,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.resume_saas_plan_change(text,uuid,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_saas_plan_changes(text,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
