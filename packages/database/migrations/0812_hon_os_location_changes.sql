BEGIN;

-- 0812: the school's owner adds or closes a location after subscribing (owner decision 2026-12-19 17:52Z: "Owner adds it,
-- sees new total"; "add button on school and organization crm to add location").
--
-- 1. hon.saas_schedule_location_changes: one row per ADD or CLOSE of a paying (ACTIVE, recurring) schedule plan. It holds
--    the count before and after, the extra-location price used (0811 price of the plan's offer kind at the request) and the
--    new recurring total the owner confirmed. PENDING_PROVIDER until the API reports the Stripe schedule change, then
--    APPLIED (the school is created or archived in that same command) or FAILED (nothing changes). Rows never change
--    otherwise and are never deleted.
-- 2. hon.saas_schedule_effective_locked_price(binding, at): the plan's locked price plus every APPLIED change made at or
--    before that time. The paid-period amount check (ingest, 0783 body) and the commit-time credit consistency check (0709
--    body) use it for the period's start, so a renewal after an ADD must equal the new total and one after a CLOSE the
--    lower total. Proration invoices for an ADD are never paid periods: the API acknowledges them against the change.
-- 3. hon.request_saas_location_change(subject, school, input, key, request, correlation): a live group owner of the
--    organization (0745), or a person who holds billing.hon.purchase at EVERY active location, asks (independent review
--    P2-1: a purchaser at one location must not close another or become OWNER of one it adds). A billed plan's billed
--    location count (checkout count plus applied changes) must equal the active count, else SAAS_LOCATION_COUNT_MISMATCH
--    (HQ added or archived a location outside this path; HQ fixes it). A location with open tuition autopay cannot close. The input carries the confirmed new total; a different total, a plan that is not ACTIVE and
--    recurring, a pending change, or the 20-location limit refuse. An organization without a paying schedule plan gets
--    the location (or closes it) at once: nothing is billed until it subscribes (0811 counts it then).
-- 4. hon.complete_saas_location_change(subject, school, change, outcome, ...): any person allowed to change locations in
--    that organization records the provider outcome, with the time the provider changed (applied_at), so a renewal that
--    starts after the change is checked against the new total.
-- 5. hon.resume_saas_location_change(subject, school, change): "Check again". Any such person gets the provider
--    instruction of a change still PENDING_PROVIDER, so a lost browser key or another owner can finish it.
-- 6. hon.read_saas_location_changes(subject, school): the same people read the organization's locations (with active
--    memberships and open autopay plans per location) and recent changes.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HON OS location changes require a trusted migration owner';
  END IF;
  IF to_regclass('hon.saas_extra_location_prices') IS NULL THEN RAISE EXCEPTION 'Apply migration 0811 first'; END IF;
END $$;

-- ---------- change records ----------
CREATE TABLE hon.saas_schedule_location_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES hon.organizations(id),
  binding_id uuid REFERENCES hon.saas_schedule_bindings(id),
  requested_from_school_id uuid NOT NULL REFERENCES hon.schools(id),
  kind text NOT NULL CHECK (kind IN ('ADD','CLOSE')),
  school_id uuid REFERENCES hon.schools(id),
  school_name text CHECK (school_name IS NULL OR length(school_name) BETWEEN 1 AND 120),
  school_slug text CHECK (school_slug IS NULL OR school_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  timezone text CHECK (timezone IS NULL OR length(timezone) BETWEEN 1 AND 64),
  from_count integer NOT NULL CHECK (from_count BETWEEN 1 AND 20),
  to_count integer NOT NULL CHECK (to_count BETWEEN 1 AND 20),
  unit_price_minor integer CHECK (unit_price_minor IS NULL OR unit_price_minor BETWEEN 100 AND 1000000),
  recurring_total_minor integer CHECK (recurring_total_minor IS NULL OR recurring_total_minor BETWEEN 100 AND 10000000),
  status text NOT NULL CHECK (status IN ('PENDING_PROVIDER','APPLIED','FAILED')),
  failure_reason text CHECK (failure_reason IS NULL OR failure_reason IN ('PROVIDER_REJECTED','PAYMENT_FAILED','CHANGED_BEFORE_PROVIDER')),
  provider_invoice_reference text CHECK (provider_invoice_reference IS NULL OR provider_invoice_reference ~ '^in_[A-Za-z0-9]{1,100}$'),
  prorated_amount_minor integer CHECK (prorated_amount_minor IS NULL OR prorated_amount_minor BETWEEN 0 AND 10000000),
  requested_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  idempotency_key uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  requested_at timestamptz NOT NULL,
  applied_at timestamptz,
  completed_at timestamptz,
  UNIQUE (requested_by_principal_id, idempotency_key),
  CHECK (to_count = from_count + CASE kind WHEN 'ADD' THEN 1 ELSE -1 END),
  CHECK (kind <> 'ADD' OR (school_name IS NOT NULL AND school_slug IS NOT NULL AND timezone IS NOT NULL)),
  CHECK (kind <> 'CLOSE' OR school_id IS NOT NULL),
  CHECK ((binding_id IS NULL) = (unit_price_minor IS NULL) AND (binding_id IS NULL) = (recurring_total_minor IS NULL)),
  CHECK ((status = 'APPLIED') = (applied_at IS NOT NULL)),
  CHECK ((status = 'PENDING_PROVIDER') = (completed_at IS NULL)),
  CHECK ((status = 'FAILED') = (failure_reason IS NOT NULL)),
  CHECK (status <> 'APPLIED' OR kind <> 'ADD' OR school_id IS NOT NULL),
  CHECK (provider_invoice_reference IS NULL OR (kind = 'ADD' AND binding_id IS NOT NULL))
);
-- One change in flight per organization: two owners cannot both confirm totals from the same starting count.
CREATE UNIQUE INDEX saas_location_change_one_pending ON hon.saas_schedule_location_changes(organization_id) WHERE status = 'PENDING_PROVIDER';
CREATE UNIQUE INDEX saas_location_change_invoice ON hon.saas_schedule_location_changes(provider_invoice_reference) WHERE provider_invoice_reference IS NOT NULL;
CREATE INDEX saas_location_change_binding ON hon.saas_schedule_location_changes(binding_id, applied_at) WHERE status = 'APPLIED';

-- Only the outcome columns move, once, from PENDING_PROVIDER. Everything else is fixed evidence.
CREATE FUNCTION hon.guard_saas_location_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, hon AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'SAAS_LOCATION_CHANGE_IMMUTABLE' USING ERRCODE = '55000'; END IF;
  IF OLD.status <> 'PENDING_PROVIDER' OR NEW.status NOT IN ('APPLIED','FAILED')
    OR (NEW.id, NEW.organization_id, NEW.binding_id, NEW.requested_from_school_id, NEW.kind, NEW.school_name, NEW.school_slug, NEW.timezone,
        NEW.from_count, NEW.to_count, NEW.unit_price_minor, NEW.recurring_total_minor, NEW.requested_by_principal_id, NEW.idempotency_key,
        NEW.request_fingerprint, NEW.requested_at)
       IS DISTINCT FROM
       (OLD.id, OLD.organization_id, OLD.binding_id, OLD.requested_from_school_id, OLD.kind, OLD.school_name, OLD.school_slug, OLD.timezone,
        OLD.from_count, OLD.to_count, OLD.unit_price_minor, OLD.recurring_total_minor, OLD.requested_by_principal_id, OLD.idempotency_key,
        OLD.request_fingerprint, OLD.requested_at)
    OR (OLD.kind = 'CLOSE' AND NEW.school_id IS DISTINCT FROM OLD.school_id)
    OR (OLD.kind = 'ADD' AND OLD.school_id IS NOT NULL) THEN
    RAISE EXCEPTION 'SAAS_LOCATION_CHANGE_IMMUTABLE' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER saas_guarded BEFORE UPDATE OR DELETE ON hon.saas_schedule_location_changes
  FOR EACH ROW EXECUTE FUNCTION hon.guard_saas_location_change();
CREATE TRIGGER saas_no_truncate BEFORE TRUNCATE ON hon.saas_schedule_location_changes
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_saas_location_change();

-- ---------- effective recurring price ----------
CREATE FUNCTION hon.saas_schedule_effective_locked_price(p_binding uuid, p_at timestamptz) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT ((b.requirements->>'lockedPriceMinor')::bigint
    + coalesce((SELECT sum(CASE c.kind WHEN 'ADD' THEN c.unit_price_minor ELSE -c.unit_price_minor END)
        FROM hon.saas_schedule_location_changes c
        WHERE c.binding_id = b.id AND c.status = 'APPLIED' AND c.applied_at <= p_at), 0))::integer
  FROM hon.saas_schedule_bindings b WHERE b.id = p_binding
$$;

-- The extra-location price a recurring plan pays for one more (or one fewer) location, or NULL (lifetime, unknown offer).
-- One plan keeps one extra-location price: the one locked at checkout, else the one its first applied change used, else
-- the current price of its offer kind. So the provider's single "Extra locations" line only ever changes quantity.
CREATE FUNCTION hon.saas_binding_extra_location_price(p_binding uuid, p_at timestamptz) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT coalesce((b.requirements->'locations'->>'extraLocationPriceMinor')::integer,
    (SELECT c.unit_price_minor FROM hon.saas_schedule_location_changes c WHERE c.binding_id = b.id AND c.status = 'APPLIED'
      ORDER BY c.applied_at, c.id LIMIT 1),
    hon.saas_extra_location_price(o.offer_kind, p_at))
  FROM hon.saas_schedule_bindings b JOIN hon.saas_offer_set_offers o ON o.id::text = b.requirements->>'offerId'
  WHERE b.id = p_binding AND b.requirements->>'billingInterval' IN ('MONTHLY','ANNUAL')
$$;

-- How many locations a plan bills now: the count locked at checkout (1 for a plan from before 0811) plus applied changes.
CREATE FUNCTION hon.saas_binding_billed_location_count(p_binding uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT (coalesce((b.requirements->'locations'->>'count')::integer, 1)
    + coalesce((SELECT sum(CASE c.kind WHEN 'ADD' THEN 1 ELSE -1 END) FROM hon.saas_schedule_location_changes c
        WHERE c.binding_id = b.id AND c.status = 'APPLIED'), 0))::integer
  FROM hon.saas_schedule_bindings b WHERE b.id = p_binding
$$;

-- Who may add, close or finish a location change: the purchaser at p_school who is also a live group owner of its
-- organization (0745), or who holds billing.hon.purchase at every ACTIVE location of it. Anyone else: SAAS_FORBIDDEN.
CREATE FUNCTION hon.saas_require_location_changer(p_subject text, p_school uuid)
RETURNS TABLE (principal_id uuid, organization_id uuid, school_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor record; s record;
BEGIN
  SELECT * INTO actor FROM hon.require_saas_school_purchaser(p_subject, p_school);
  IF actor.principal_id IS NULL THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM hon.organization_group_owners g WHERE g.organization_id = actor.organization_id
      AND g.principal_id = actor.principal_id AND g.ended_at IS NULL) THEN
    -- Each call raises SAAS_FORBIDDEN where the person is not a purchaser.
    FOR s IN SELECT x.id FROM hon.schools x WHERE x.organization_id = actor.organization_id AND x.status = 'ACTIVE' ORDER BY x.id LOOP
      PERFORM hon.require_saas_school_purchaser(p_subject, s.id);
    END LOOP;
  END IF;
  principal_id := actor.principal_id; organization_id := actor.organization_id; school_id := actor.school_id;
  RETURN NEXT;
END $$;

-- ---------- create one location (the 0737/0745 creation, for an owner instead of HQ) ----------
CREATE FUNCTION hon.saas_location_create_school(p_org uuid, p_name text, p_slug text, p_tz text, p_actor uuid, p_at timestamptz) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE v_school uuid; v_role uuid; m record; g_id uuid;
BEGIN
  SELECT r.id INTO v_role FROM hon.roles r WHERE r.organization_id = p_org AND r.code = 'OWNER' AND r.is_system_role;
  IF v_role IS NULL THEN RAISE EXCEPTION 'SAAS_LOCATION_CHANGE_UNAVAILABLE' USING ERRCODE = '23514'; END IF;
  IF EXISTS (SELECT 1 FROM hon.schools s WHERE s.slug = p_slug) THEN RAISE EXCEPTION 'SAAS_LOCATION_SLUG_TAKEN' USING ERRCODE = '23514'; END IF;
  INSERT INTO hon.schools(organization_id, name, slug, timezone) VALUES (p_org, p_name, p_slug, p_tz) RETURNING id INTO v_school;
  -- The owner who added it owns it; every live group owner owns it too (0745), the first one primary.
  INSERT INTO hon.principal_role_grants(organization_id, school_id, principal_id, role_id, granted_by_principal_id, effective_from)
    VALUES (p_org, v_school, p_actor, v_role, p_actor, p_at) RETURNING id INTO g_id;
  FOR m IN SELECT go.id, go.principal_id FROM hon.organization_group_owners go JOIN hon.principals p ON p.id = go.principal_id
      WHERE go.organization_id = p_org AND go.ended_at IS NULL AND p.is_active ORDER BY go.started_at, go.id FOR UPDATE OF go LOOP
    IF m.principal_id = p_actor THEN
      INSERT INTO hon.organization_group_owner_grants(group_owner_id, organization_id, school_id, grant_id) VALUES (m.id, p_org, v_school, g_id);
    ELSE
      INSERT INTO hon.principal_role_grants(organization_id, school_id, principal_id, role_id, granted_by_principal_id, effective_from)
        VALUES (p_org, v_school, m.principal_id, v_role, p_actor, p_at) RETURNING id INTO g_id;
      INSERT INTO hon.organization_group_owner_grants(group_owner_id, organization_id, school_id, grant_id) VALUES (m.id, p_org, v_school, g_id);
    END IF;
  END LOOP;
  IF hon.school_live_primary_grant(v_school, p_at) IS NULL THEN
    PERFORM hon.school_set_primary_owner(p_org, v_school,
      (SELECT g.id FROM hon.principal_role_grants g WHERE g.school_id = v_school AND g.principal_id = p_actor ORDER BY g.effective_from, g.id LIMIT 1),
      'FIRST_OWNER', p_actor, p_at);
  END IF;
  RETURN v_school;
END $$;

CREATE FUNCTION hon.saas_location_change_json(c hon.saas_schedule_location_changes) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object('changeId', c.id, 'organizationId', c.organization_id, 'kind', c.kind, 'status', c.status,
    'schoolId', c.school_id, 'schoolName', coalesce(c.school_name, (SELECT s.name FROM hon.schools s WHERE s.id = c.school_id)),
    'fromCount', c.from_count, 'toCount', c.to_count, 'billed', c.binding_id IS NOT NULL,
    'extraLocationPriceMinor', c.unit_price_minor, 'recurringTotalMinor', c.recurring_total_minor,
    'proratedAmountMinor', c.prorated_amount_minor, 'failureReason', c.failure_reason,
    'requestedAt', to_char(c.requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'completedAt', CASE WHEN c.completed_at IS NOT NULL THEN to_char(c.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END)
$$;

-- The provider instruction the API needs for a billed change (never secrets; references the binding already holds).
CREATE FUNCTION hon.saas_location_change_provider(c hon.saas_schedule_location_changes) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT CASE WHEN c.binding_id IS NULL OR c.status <> 'PENDING_PROVIDER' THEN NULL ELSE
    jsonb_build_object('bindingId', b.id, 'changeKey', c.id, 'mode', b.provider_mode, 'accountReference', b.provider_account_reference,
      'subscriptionReference', b.provider_subscription_reference, 'scheduleReference', b.provider_schedule_reference,
      'billingInterval', b.requirements->>'billingInterval',
      'basePriceMinor', coalesce((b.requirements->'locations'->>'basePriceMinor')::integer, (b.requirements->>'lockedPriceMinor')::integer),
      'extraCountBefore', c.from_count - 1, 'extraCountAfter', c.to_count - 1,
      'extraLocationPriceMinor', c.unit_price_minor, 'prorate', c.kind = 'ADD') END
  FROM hon.saas_schedule_bindings b WHERE b.id = c.binding_id
$$;

-- ---------- owner asks ----------
CREATE FUNCTION hon.request_saas_location_change(p_subject text, p_school uuid, p jsonb, p_key uuid, p_request uuid, p_correlation uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor record; at timestamptz := clock_timestamp(); fp text; prior hon.saas_schedule_location_changes%ROWTYPE;
  c hon.saas_schedule_location_changes%ROWTYPE; b hon.saas_schedule_bindings%ROWTYPE; n integer; unit integer; total bigint;
  v_kind text; v_name text; v_slug text; v_tz text; v_close uuid; ks text[]; expected bigint;
BEGIN
  SELECT * INTO actor FROM hon.saas_require_location_changer(p_subject, p_school);
  IF actor.principal_id IS NULL THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF p_key IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  ks := (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k);
  v_kind := p->>'kind';
  IF v_kind = 'ADD' AND ks = ARRAY['expectedRecurringTotalMinor','kind','schoolName','schoolSlug','timezone'] THEN
    IF jsonb_typeof(p->'schoolName') <> 'string' OR jsonb_typeof(p->'schoolSlug') <> 'string' OR jsonb_typeof(p->'timezone') <> 'string' THEN
      RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
    v_name := btrim(p->>'schoolName'); v_slug := p->>'schoolSlug'; v_tz := p->>'timezone';
    IF length(v_name) NOT BETWEEN 1 AND 120 OR v_name ~ '[[:cntrl:]​-‏‪-‮⁠-⁯﻿]'
      OR length(v_slug) NOT BETWEEN 1 AND 80 OR v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
      OR length(v_tz) NOT BETWEEN 1 AND 64 OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN
      RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  ELSIF v_kind = 'CLOSE' AND ks = ARRAY['expectedRecurringTotalMinor','kind','schoolId'] THEN
    IF jsonb_typeof(p->'schoolId') <> 'string' OR p->>'schoolId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
      RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
    v_close := (p->>'schoolId')::uuid;
  ELSE RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  -- The total the owner saw: a whole number of cents, or null for an organization that is not billed yet.
  IF NOT (jsonb_typeof(p->'expectedRecurringTotalMinor') = 'null'
      OR (jsonb_typeof(p->'expectedRecurringTotalMinor') = 'number' AND p->>'expectedRecurringTotalMinor' ~ '^[1-9][0-9]{2,7}$')) THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  expected := (p->>'expectedRecurringTotalMinor')::bigint;
  fp := encode(sha256(convert_to(jsonb_build_object('school', p_school, 'input', p)::text, 'UTF8')), 'hex');

  SELECT * INTO prior FROM hon.saas_schedule_location_changes WHERE requested_by_principal_id = actor.principal_id AND idempotency_key = p_key;
  IF prior.id IS NOT NULL THEN
    IF prior.request_fingerprint <> fp THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE = '23505'; END IF;
    RETURN jsonb_build_object('change', hon.saas_location_change_json(prior), 'provider', hon.saas_location_change_provider(prior), 'replayed', true);
  END IF;

  -- Organization, its schools and its plan are locked in the order 0811's checkout start takes them.
  PERFORM 1 FROM hon.organizations o WHERE o.id = actor.organization_id AND o.status = 'ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_LOCATION_CHANGE_UNAVAILABLE' USING ERRCODE = '23514'; END IF;
  -- A suspended or lapsed organization pays to come back first (0811's checkout read stays open for that).
  IF (hon.saas_entitlement_json(actor.organization_id)->>'inEffect')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'SAAS_LOCATION_CHANGE_UNAVAILABLE' USING ERRCODE = '23514', DETAIL = 'NOT_IN_EFFECT'; END IF;
  PERFORM 1 FROM hon.schools s WHERE s.organization_id = actor.organization_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM hon.saas_schedule_location_changes x WHERE x.organization_id = actor.organization_id AND x.status = 'PENDING_PROVIDER') THEN
    RAISE EXCEPTION 'SAAS_LOCATION_CHANGE_IN_PROGRESS' USING ERRCODE = '40001'; END IF;
  n := hon.saas_location_count(actor.organization_id);
  IF v_kind = 'ADD' AND n >= 20 THEN RAISE EXCEPTION 'SAAS_LOCATION_LIMIT' USING ERRCODE = '23514'; END IF;
  IF v_kind = 'ADD' AND EXISTS (SELECT 1 FROM hon.schools s WHERE s.slug = v_slug) THEN RAISE EXCEPTION 'SAAS_LOCATION_SLUG_TAKEN' USING ERRCODE = '23514'; END IF;
  IF v_kind = 'CLOSE' AND (n <= 1 OR v_close = p_school
      OR NOT EXISTS (SELECT 1 FROM hon.schools s WHERE s.id = v_close AND s.organization_id = actor.organization_id AND s.status = 'ACTIVE')) THEN
    RAISE EXCEPTION 'SAAS_LOCATION_CLOSE_NOT_ALLOWED' USING ERRCODE = '23514'; END IF;
  -- Families still paying by autopay at that location keep it open until the school ends those plans.
  IF v_kind = 'CLOSE' AND EXISTS (SELECT 1 FROM hon.school_pay_autopay_plans a WHERE a.school_id = v_close AND a.organization_id = actor.organization_id
      AND a.state <> 'CANCELLED') THEN
    RAISE EXCEPTION 'SAAS_LOCATION_CLOSE_AUTOPAY_ACTIVE' USING ERRCODE = '23514'; END IF;

  -- A checkout in progress or a plan under review keeps its count: the change waits until it settles.
  IF EXISTS (SELECT 1 FROM hon.saas_schedule_bindings x WHERE x.organization_id = actor.organization_id
      AND x.status IN ('PENDING_PROVIDER_BINDING','BOUND_TEST_ONLY','NEEDS_REVIEW')) THEN
    RAISE EXCEPTION 'SAAS_LOCATION_CHANGE_UNAVAILABLE' USING ERRCODE = '23514', DETAIL = 'PLAN_NOT_SETTLED'; END IF;
  SELECT * INTO b FROM hon.saas_schedule_bindings x WHERE x.organization_id = actor.organization_id AND x.status = 'ACTIVE'
    ORDER BY x.created_at DESC LIMIT 1 FOR UPDATE;
  IF b.id IS NOT NULL THEN
    IF v_kind = 'CLOSE' AND v_close = b.school_id THEN RAISE EXCEPTION 'SAAS_LOCATION_CLOSE_NOT_ALLOWED' USING ERRCODE = '23514'; END IF;
    -- The provider bills the billed count; a location HQ added or archived outside this path must be settled by HQ first.
    IF hon.saas_binding_billed_location_count(b.id) IS DISTINCT FROM n THEN
      RAISE EXCEPTION 'SAAS_LOCATION_COUNT_MISMATCH' USING ERRCODE = '23514'; END IF;
    unit := hon.saas_binding_extra_location_price(b.id, at);
    IF unit IS NULL OR b.provider_account_reference IS NULL OR b.provider_subscription_reference IS NULL OR b.provider_schedule_reference IS NULL THEN
      RAISE EXCEPTION 'SAAS_LOCATION_PRICE_UNAVAILABLE' USING ERRCODE = '23514'; END IF;
    total := hon.saas_schedule_effective_locked_price(b.id, 'infinity') + CASE v_kind WHEN 'ADD' THEN unit ELSE -unit END;
    IF total < 100 OR total > 10000000 THEN RAISE EXCEPTION 'SAAS_LOCATION_PRICE_UNAVAILABLE' USING ERRCODE = '23514'; END IF;
    IF expected IS DISTINCT FROM total THEN RAISE EXCEPTION 'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED' USING ERRCODE = '23514'; END IF;
  ELSIF expected IS NOT NULL THEN
    RAISE EXCEPTION 'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED' USING ERRCODE = '23514';
  END IF;

  INSERT INTO hon.saas_schedule_location_changes(organization_id, binding_id, requested_from_school_id, kind, school_id, school_name, school_slug,
      timezone, from_count, to_count, unit_price_minor, recurring_total_minor, status, requested_by_principal_id, idempotency_key,
      request_fingerprint, requested_at)
    VALUES (actor.organization_id, b.id, p_school, v_kind, v_close, v_name, v_slug, v_tz, n, n + CASE v_kind WHEN 'ADD' THEN 1 ELSE -1 END,
      unit, total, 'PENDING_PROVIDER', actor.principal_id, p_key, fp, at)
    RETURNING * INTO c;
  INSERT INTO hon.audit_events(organization_id, school_id, actor_principal_id, source, action_code, entity_type, entity_id, prior_state, next_state,
      result, request_id, correlation_id, occurred_at)
    VALUES (c.organization_id, p_school, actor.principal_id, 'HUMAN_UI', 'saas.location_change.requested', 'SAAS_LOCATION_CHANGE', c.id, NULL,
      hon.saas_location_change_json(c), 'SUCCEEDED', p_request, p_correlation, at);
  -- Nothing to bill: the change happens now.
  IF b.id IS NULL THEN
    RETURN hon.saas_apply_location_change(c.id, actor.principal_id, NULL, NULL, at, p_request, p_correlation, at)
      || jsonb_build_object('replayed', false);
  END IF;
  RETURN jsonb_build_object('change', hon.saas_location_change_json(c), 'provider', hon.saas_location_change_provider(c), 'replayed', false);
END $$;

-- ---------- apply (inside request for an unbilled organization, or inside complete after the provider changed) ----------
CREATE FUNCTION hon.saas_apply_location_change(p_change uuid, p_actor uuid, p_invoice text, p_prorated integer, p_applied timestamptz,
  p_request uuid, p_correlation uuid, p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE c hon.saas_schedule_location_changes%ROWTYPE; v_school uuid; v_slug text;
BEGIN
  SELECT * INTO c FROM hon.saas_schedule_location_changes WHERE id = p_change FOR UPDATE;
  IF c.id IS NULL OR c.status <> 'PENDING_PROVIDER' THEN RAISE EXCEPTION 'SAAS_LOCATION_CHANGE_UNAVAILABLE' USING ERRCODE = '23514'; END IF;
  IF c.kind = 'ADD' THEN
    -- The provider may already have charged: a slug taken meanwhile gets the change's own suffix, never a refusal.
    v_slug := CASE WHEN EXISTS (SELECT 1 FROM hon.schools s WHERE s.slug = c.school_slug)
      THEN left(c.school_slug, 71) || '-' || left(replace(c.id::text, '-', ''), 8) ELSE c.school_slug END;
    v_school := hon.saas_location_create_school(c.organization_id, c.school_name, v_slug, c.timezone, p_actor, p_at);
  ELSE
    v_school := c.school_id;
    UPDATE hon.schools SET status = 'ARCHIVED', updated_at = p_at WHERE id = v_school AND organization_id = c.organization_id AND status = 'ACTIVE';
  END IF;
  -- applied_at is when the provider changed (never before the request, never after now); completed_at is now.
  UPDATE hon.saas_schedule_location_changes SET status = 'APPLIED', school_id = v_school,
    applied_at = greatest(c.requested_at, least(p_at, coalesce(p_applied, c.requested_at))), completed_at = p_at,
    provider_invoice_reference = p_invoice, prorated_amount_minor = p_prorated WHERE id = c.id RETURNING * INTO c;
  INSERT INTO hon.audit_events(organization_id, school_id, actor_principal_id, source, action_code, entity_type, entity_id, prior_state, next_state,
      result, request_id, correlation_id, occurred_at)
    VALUES (c.organization_id, v_school, p_actor, 'HUMAN_UI', CASE c.kind WHEN 'ADD' THEN 'school.location.add' ELSE 'school.location.close' END,
      'SCHOOL', v_school, NULL, hon.saas_location_change_json(c), 'SUCCEEDED', p_request, p_correlation, p_at);
  INSERT INTO hon.outbox_events(organization_id, school_id, event_type, schema_version, aggregate_type, aggregate_id, aggregate_version,
      correlation_id, causation_id, payload)
    VALUES (c.organization_id, v_school, CASE c.kind WHEN 'ADD' THEN 'school.location_added' ELSE 'school.location_closed' END, 1, 'SCHOOL',
      v_school, 1, p_correlation, p_request, hon.saas_location_change_json(c));
  RETURN jsonb_build_object('change', hon.saas_location_change_json(c), 'provider', NULL);
END $$;

-- ---------- a person allowed to change locations records the provider outcome ----------
CREATE FUNCTION hon.complete_saas_location_change(p_subject text, p_school uuid, p_change uuid, p jsonb, p_request uuid, p_correlation uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor record; c hon.saas_schedule_location_changes%ROWTYPE; at timestamptz := clock_timestamp(); ks text[]; changed timestamptz;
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
        AND p->>'failureReason' IN ('PROVIDER_REJECTED','PAYMENT_FAILED','CHANGED_BEFORE_PROVIDER'))) THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  BEGIN changed := (p->>'changedAt')::timestamptz;
  EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END;
  PERFORM 1 FROM hon.organizations o WHERE o.id = actor.organization_id FOR UPDATE;
  PERFORM 1 FROM hon.schools s WHERE s.organization_id = actor.organization_id FOR UPDATE;
  SELECT * INTO c FROM hon.saas_schedule_location_changes WHERE id = p_change FOR UPDATE;
  -- Any person allowed to change this organization's locations may finish its change (a second owner, another device).
  IF c.id IS NULL OR c.organization_id <> actor.organization_id THEN
    RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  -- A replay of the same outcome answers the stored result; a different outcome for a finished change is refused.
  IF c.status <> 'PENDING_PROVIDER' THEN
    IF c.status = p->>'status' AND (c.status = 'FAILED' OR c.provider_invoice_reference IS NOT DISTINCT FROM p->>'invoiceReference') THEN
      RETURN jsonb_build_object('change', hon.saas_location_change_json(c), 'provider', NULL, 'replayed', true); END IF;
    RAISE EXCEPTION 'SAAS_VERSION_CONFLICT' USING ERRCODE = '40001';
  END IF;
  IF c.binding_id IS NULL THEN RAISE EXCEPTION 'SAAS_LOCATION_CHANGE_UNAVAILABLE' USING ERRCODE = '23514'; END IF;
  IF p->>'status' = 'APPLIED' THEN
    IF c.kind = 'CLOSE' AND (p->>'invoiceReference' IS NOT NULL OR coalesce((p->>'proratedAmountMinor')::integer, 0) <> 0) THEN
      RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
    RETURN hon.saas_apply_location_change(c.id, actor.principal_id, p->>'invoiceReference', (p->>'proratedAmountMinor')::integer,
      changed, p_request, p_correlation, at) || jsonb_build_object('replayed', false);
  END IF;
  UPDATE hon.saas_schedule_location_changes SET status = 'FAILED', failure_reason = p->>'failureReason', completed_at = at
    WHERE id = c.id RETURNING * INTO c;
  RETURN jsonb_build_object('change', hon.saas_location_change_json(c), 'provider', NULL, 'replayed', false);
END $$;

-- ---------- "Check again": the provider instruction of a change still in flight ----------
CREATE FUNCTION hon.resume_saas_location_change(p_subject text, p_school uuid, p_change uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor record; c hon.saas_schedule_location_changes%ROWTYPE;
BEGIN
  SELECT * INTO actor FROM hon.saas_require_location_changer(p_subject, p_school);
  IF p_change IS NULL THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  SELECT * INTO c FROM hon.saas_schedule_location_changes WHERE id = p_change;
  IF c.id IS NULL OR c.organization_id <> actor.organization_id THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('change', hon.saas_location_change_json(c), 'provider', hon.saas_location_change_provider(c), 'replayed', true);
END $$;

-- Proration invoice of an applied ADD (webhook): acknowledged against the change, never a paid period.
CREATE FUNCTION hon.saas_location_change_invoice_known(p_binding uuid, p_invoice text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT EXISTS (SELECT 1 FROM hon.saas_schedule_location_changes c
    WHERE c.binding_id = p_binding AND c.provider_invoice_reference = p_invoice AND c.status = 'APPLIED')
$$;

-- ---------- purchaser read: locations, the next total for one more or one fewer, and recent changes ----------
CREATE FUNCTION hon.read_saas_location_changes(p_subject text, p_school uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor record; b hon.saas_schedule_bindings%ROWTYPE; unit integer; cur integer; at timestamptz := clock_timestamp();
  settled boolean;
BEGIN
  SELECT * INTO actor FROM hon.saas_require_location_changer(p_subject, p_school);
  IF actor.principal_id IS NULL THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  settled := NOT EXISTS (SELECT 1 FROM hon.saas_schedule_bindings x WHERE x.organization_id = actor.organization_id
    AND x.status IN ('PENDING_PROVIDER_BINDING','BOUND_TEST_ONLY','NEEDS_REVIEW'));
  SELECT * INTO b FROM hon.saas_schedule_bindings x WHERE x.organization_id = actor.organization_id AND x.status = 'ACTIVE'
    ORDER BY x.created_at DESC LIMIT 1;
  IF b.id IS NOT NULL THEN unit := hon.saas_binding_extra_location_price(b.id, at); cur := hon.saas_schedule_effective_locked_price(b.id, 'infinity'); END IF;
  RETURN jsonb_build_object('schoolId', p_school, 'organizationId', actor.organization_id,
    'locations', (SELECT coalesce(jsonb_agg(jsonb_build_object('schoolId', s.id, 'name', s.name,
        'closable', s.id <> p_school AND s.id IS DISTINCT FROM b.school_id,
        'activeMembershipCount', (SELECT count(*) FROM hon.memberships m WHERE m.school_id = s.id AND m.organization_id = s.organization_id
          AND m.state IN ('ACTIVE','FROZEN','CANCELLATION_PENDING')),
        'openAutopayCount', (SELECT count(*) FROM hon.school_pay_autopay_plans a WHERE a.school_id = s.id AND a.organization_id = s.organization_id
          AND a.state <> 'CANCELLED')) ORDER BY s.created_at, s.id), '[]'::jsonb)
      FROM hon.schools s WHERE s.organization_id = actor.organization_id AND s.status = 'ACTIVE'),
    'billing', CASE WHEN b.id IS NULL THEN NULL ELSE jsonb_build_object('billingInterval', b.requirements->>'billingInterval',
      'recurringTotalMinor', cur, 'extraLocationPriceMinor', unit,
      'totalAfterAddMinor', CASE WHEN unit IS NOT NULL THEN cur + unit END,
      'totalAfterCloseMinor', CASE WHEN unit IS NOT NULL THEN cur - unit END) END,
    'canChange', settled AND (b.id IS NULL OR unit IS NOT NULL)
      AND (b.id IS NULL OR hon.saas_binding_billed_location_count(b.id) = hon.saas_location_count(actor.organization_id))
      AND NOT EXISTS (SELECT 1 FROM hon.saas_schedule_location_changes x WHERE x.organization_id = actor.organization_id AND x.status = 'PENDING_PROVIDER'),
    'countMismatch', b.id IS NOT NULL AND hon.saas_binding_billed_location_count(b.id) <> hon.saas_location_count(actor.organization_id),
    'changes', (SELECT coalesce(jsonb_agg(hon.saas_location_change_json(x) ORDER BY x.requested_at DESC, x.id), '[]'::jsonb)
      FROM (SELECT * FROM hon.saas_schedule_location_changes y WHERE y.organization_id = actor.organization_id
        ORDER BY y.requested_at DESC, y.id LIMIT 20) x),
    'asOf', to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END $$;

-- ---------- paid-period amount check (0783 body; one line changed) ----------
CREATE OR REPLACE FUNCTION hon.ingest_saas_schedule_evidence(p jsonb, p_digest text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE b hon.saas_schedule_bindings%ROWTYPE; e hon.saas_schedule_provider_events%ROWTYPE; org uuid; bid uuid;
  req uuid:=gen_random_uuid(); at timestamptz:=clock_timestamp(); occurred_at timestamptz; period_id uuid;
  outcome text:='NEEDS_REVIEW'; reason text:='RECONCILIATION_REQUIRED'; first_payment boolean:=false; collecting boolean;
  access jsonb:=jsonb_build_object('accessActivation','NOT_ATTEMPTED','accessGranted',false); result jsonb; founder_offer uuid;
  lifetime_offer uuid; covered_ends timestamptz; covered_starts timestamptz; ending boolean:=false;
  locked integer; expected integer; credit_left integer:=0; use_left integer; c record;
  sw hon.saas_lifetime_switches%ROWTYPE; fb hon.saas_schedule_bindings%ROWTYPE; switching boolean:=false; switch_ok boolean:=false;
BEGIN
  IF p_digest !~ '^[0-9a-f]{64}$' OR p_digest<>hon.saas_hon_os_digest(p)
    OR NOT hon.saas_trial_keys(p,ARRAY['accountReference','amountMinor','bindingId','coveredPeriod','currency','eventId','eventType','invoiceReference','mode','occurredAt','provider','relatedInvoiceReference','scheduleReference','subscriptionReference'])
    OR coalesce(p->>'provider','') NOT IN ('STRIPE_SIMULATED','STRIPE') OR p->>'mode' NOT IN ('TEST','LIVE') OR p->>'eventId' !~ '^evt_[A-Za-z0-9_]{1,200}$'
    OR p->>'eventType' NOT IN ('invoice.paid','invoice.payment_failed','charge.refunded','charge.dispute.created')
    OR coalesce(p->>'bindingId','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR NOT (hon.saas_schedule_references_valid(p->>'provider','MONTHLY',p->>'accountReference',p->>'subscriptionReference',p->>'scheduleReference')
      OR hon.saas_schedule_references_valid(p->>'provider','ONE_TIME',p->>'accountReference',p->>'subscriptionReference',p->>'scheduleReference'))
    OR p->>'currency'<>'USD' OR jsonb_typeof(p->'amountMinor')<>'number' OR coalesce(p->>'amountMinor','') !~ '^(0|[1-9][0-9]{0,8})$'
    -- 0708: only a renewal fully covered by a recorded welcome credit can report zero.
    OR (p->>'amountMinor'='0' AND p->>'eventType'<>'invoice.paid')
    OR jsonb_typeof(p->'occurredAt')<>'string' OR coalesce(p->>'occurredAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$'
  THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  BEGIN occurred_at:=(p->>'occurredAt')::timestamptz;
  EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END;
  IF occurred_at>at+interval '5 minutes' THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  -- Serialize same-event deliveries before the immutable-ledger lookup.
  PERFORM pg_advisory_xact_lock(hashtextextended('saas.schedule.provider-event:' || (p->>'eventId'),0));
  SELECT * INTO e FROM hon.saas_schedule_provider_events WHERE provider=p->>'provider' AND provider_event_id=p->>'eventId';
  IF e.id IS NOT NULL THEN
    IF e.payload_digest<>p_digest THEN RAISE EXCEPTION 'SAAS_SCHEDULE_EVENT_CONFLICT' USING ERRCODE='23505'; END IF;
    RETURN e.normalized->'receipt';
  END IF;
  PERFORM hon.saas_refuse_context(); PERFORM hon.saas_schedule_binding_program(p->>'mode');
  -- The binding is found by the provider's own references; the payload's bindingId must agree but never selects it.
  SELECT id,organization_id INTO bid,org FROM hon.saas_schedule_bindings
    WHERE provider_account_reference=p->>'accountReference' AND provider_subscription_reference=p->>'subscriptionReference'
      AND provider_schedule_reference=p->>'scheduleReference';
  IF bid IS NULL OR bid::text<>p->>'bindingId' THEN RAISE EXCEPTION 'SAAS_SCHEDULE_EVENT_NOT_READY' USING ERRCODE='55P03'; END IF;
  -- Canonical order: event id -> organization -> binding row -> paid periods.
  PERFORM pg_advisory_xact_lock(hashtextextended('saas.organization:'||org::text,0));
  SELECT * INTO b FROM hon.saas_schedule_bindings WHERE id=bid FOR UPDATE;
  -- 0717: evidence is accepted only from the provider this binding was opened on (formats are already provider-tied).
  IF b.provider IS DISTINCT FROM p->>'provider' OR b.provider_mode IS DISTINCT FROM p->>'mode' THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  collecting:=b.status IN ('BOUND_TEST_ONLY','ACTIVE');
  -- 0709: a switch's first payment also locks the plan it switches from (after the binding row).
  IF b.switch_from_binding_id IS NOT NULL AND b.status='BOUND_TEST_ONLY' AND p->>'eventType'='invoice.paid' THEN
    SELECT * INTO sw FROM hon.saas_lifetime_switches WHERE to_binding_id=b.id;
    SELECT * INTO fb FROM hon.saas_schedule_bindings WHERE id=b.switch_from_binding_id FOR UPDATE;
  END IF;
  -- Piece 4: a founder binding's first payment counts a spot under the one pool lock (after the binding row lock).
  founder_offer:=hon.saas_schedule_binding_founder_offer(b);
  IF founder_offer IS NOT NULL AND b.status='BOUND_TEST_ONLY' AND p->>'eventType'='invoice.paid' THEN
    PERFORM 1 FROM hon.saas_founder_pool WHERE pool_id=1 FOR UPDATE;
  END IF;
  -- 0306: a lifetime binding's first payment counts one sale of its offer under that offer row's lock (after the binding).
  lifetime_offer:=hon.saas_schedule_binding_lifetime_offer(b);
  IF lifetime_offer IS NOT NULL AND b.status='BOUND_TEST_ONLY' AND p->>'eventType'='invoice.paid' THEN
    PERFORM 1 FROM hon.saas_offer_set_offers WHERE id=lifetime_offer FOR UPDATE;
  END IF;
  -- 0709: then the entitlement and access state the switch moves. The switch stands only while the old plan is still
  -- ACTIVE, still on the period its credit was fixed from (no renewal landed first), inside that period, and still holds
  -- the school's access.
  IF sw.id IS NOT NULL THEN
    PERFORM 1 FROM hon.organization_entitlements WHERE organization_id=b.organization_id FOR UPDATE;
    PERFORM 1 FROM hon.saas_access_states WHERE organization_id=b.organization_id FOR UPDATE;
    switch_ok:=fb.id IS NOT NULL AND fb.status='ACTIVE' AND at < sw.from_period_ends_at
      AND (SELECT q.id FROM hon.saas_schedule_paid_periods q WHERE q.binding_id=fb.id ORDER BY q.covered_ends_at DESC, q.id DESC LIMIT 1)=sw.from_paid_period_id
      AND EXISTS(SELECT 1 FROM hon.saas_access_states xs WHERE xs.organization_id=b.organization_id AND xs.state='PAYMENT_ACTIVE' AND xs.binding_id=fb.id)
      AND EXISTS(SELECT 1 FROM hon.organization_entitlements oe WHERE oe.organization_id=b.organization_id AND oe.status='ACTIVE')
      AND NOT hon.saas_access_exception_live(b.organization_id);
  END IF;
  IF NOT collecting THEN
    -- Stored for review instead of refused: money for a parked or ended binding must never be lost or retried forever.
    IF p->>'eventType'='invoice.payment_failed' THEN outcome:='ATTEMPT_FAILED'; reason:='PAYMENT_NOT_VERIFIED';
    ELSIF b.status<>'NEEDS_REVIEW' AND p->>'eventType'='invoice.paid' THEN reason:='PAID_AFTER_TERMINAL';
    ELSE reason:='BINDING_NOT_COLLECTING'; END IF;
  ELSIF p->>'eventType'='invoice.paid' THEN
    -- 0306: a one-time (lifetime) payment reports coveredPeriod.endsAt null (open-ended); every recurring payment a time.
    IF p->'coveredPeriod' IS NULL OR jsonb_typeof(p->'coveredPeriod')<>'object' OR jsonb_typeof(p->'coveredPeriod'->'startsAt')<>'string'
      OR jsonb_typeof(p->'coveredPeriod'->'endsAt') IS DISTINCT FROM (CASE WHEN b.requirements->>'billingInterval'='ONE_TIME' THEN 'null' ELSE 'string' END)
      OR coalesce(p->'coveredPeriod'->>'startsAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$'
      OR (jsonb_typeof(p->'coveredPeriod'->'endsAt')='string' AND p->'coveredPeriod'->>'endsAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$')
      OR NOT hon.saas_schedule_invoice_reference_valid(b.provider,b.requirements->>'billingInterval',p->>'invoiceReference') THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
    BEGIN covered_starts:=(p->'coveredPeriod'->>'startsAt')::timestamptz;
      covered_ends:=coalesce((p->'coveredPeriod'->>'endsAt')::timestamptz,'infinity'::timestamptz);
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END;
    IF covered_ends <= covered_starts THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
    -- The single locked price, fixed at acceptance (owner answer 4a). Never derived from current offers or a count.
    -- 0708: a recorded welcome credit lowers an ACTIVE recurring plan's renewal by up to the locked price (the provider
    -- applies the same customer balance). Any other amount, including the full price while credit remains, is reviewed.
    -- 0812: plus every location added (minus every one closed) before this period started.
    locked:=hon.saas_schedule_effective_locked_price(b.id,covered_starts);
    IF b.status='ACTIVE' AND b.requirements->>'billingInterval' IN ('MONTHLY','ANNUAL') THEN credit_left:=hon.saas_schedule_credit_remaining(b.id); END IF;
    expected:=locked-least(locked,credit_left);
    -- 0709: a switch is charged the lifetime price minus the credit fixed at sign-up.
    IF sw.id IS NOT NULL THEN expected:=sw.amount_due_minor; END IF;
    IF (p->>'amountMinor')::integer<>expected THEN reason:='AMOUNT_MISMATCH';
    ELSIF EXISTS(SELECT 1 FROM hon.saas_schedule_paid_periods q WHERE q.binding_id=b.id AND q.provider_invoice_reference=p->>'invoiceReference') THEN outcome:='ALREADY_APPLIED'; reason:='DUPLICATE_INVOICE_REFERENCE';
    -- One payment covers exactly one billing interval of the locked terms; any other length is reviewed, never counted.
    ELSIF NOT hon.saas_schedule_period_matches(b.requirements->>'billingInterval',covered_starts,covered_ends) THEN reason:='PERIOD_INTERVAL_MISMATCH';
    -- A second lifetime payment always overlaps the open-ended first one, so it is reviewed, never counted.
    ELSIF EXISTS(SELECT 1 FROM hon.saas_schedule_paid_periods q WHERE q.binding_id=b.id AND tstzrange(q.covered_starts_at,q.covered_ends_at,'[)') && tstzrange(covered_starts,covered_ends,'[)')) THEN reason:='OVERLAPPING_COVERED_PERIOD';
    -- 0709: the old plan changed (renewal, suspension, review or period end) before the switch was paid.
    ELSIF sw.id IS NOT NULL AND NOT switch_ok THEN reason:='LIFETIME_SWITCH_SOURCE_CHANGED';
    -- Piece 4: the last spot was taken first (or this organization already used its one spot). The payment is held for
    -- HQ review, never counted, never auto-refunded (owner answer 3).
    ELSIF founder_offer IS NOT NULL AND b.status='BOUND_TEST_ONLY' AND hon.saas_founder_unavailable_reason(b.organization_id,founder_offer) IS NOT NULL
      THEN reason:='FOUNDER_SPOT_UNAVAILABLE';
    -- 0306: the offer's HQ sale limit was reached first. Held for HQ review and refund, never counted or auto-refunded.
    ELSIF lifetime_offer IS NOT NULL AND b.status='BOUND_TEST_ONLY' AND hon.saas_lifetime_unavailable_reason(lifetime_offer) IS NOT NULL
      THEN reason:='LIFETIME_SALE_LIMIT_REACHED';
    ELSE
      -- A late earlier period is recorded normally; only overlap needs review.
      INSERT INTO hon.saas_schedule_paid_periods(binding_id,provider_invoice_reference,provider_event_id,covered_starts_at,covered_ends_at,amount_minor,currency,recorded_at)
      VALUES(b.id,p->>'invoiceReference',p->>'eventId',covered_starts,covered_ends,(p->>'amountMinor')::integer,'USD',at)
      RETURNING id INTO period_id; outcome:='APPLIED'; reason:='QUALIFYING_PERIOD_RECORDED'; first_payment:=b.status='BOUND_TEST_ONLY';
      switching:=first_payment AND sw.id IS NOT NULL;
      -- 0708: the credited part of this renewal is consumed from the oldest recorded welcome credit first.
      use_left:=locked-(p->>'amountMinor')::integer;
      FOR c IN SELECT w.id, (w.amount_minor-coalesce((SELECT sum(u.amount_minor) FROM hon.saas_schedule_credit_uses u WHERE u.credit_id=w.id),0))::integer AS left_minor
        FROM hon.saas_schedule_welcome_credits w WHERE w.binding_id=b.id ORDER BY w.applied_at, w.id LOOP
        EXIT WHEN use_left<=0;
        CONTINUE WHEN c.left_minor<=0;
        INSERT INTO hon.saas_schedule_credit_uses(credit_id,binding_id,paid_period_id,amount_minor,recorded_at)
          VALUES(c.id,b.id,period_id,least(use_left,c.left_minor),at);
        use_left:=use_left-least(use_left,c.left_minor);
      END LOOP;
      IF first_payment AND founder_offer IS NOT NULL THEN
        INSERT INTO hon.saas_founder_allocations(spot_number,organization_id,school_id,binding_id,paid_period_id,provider_event_id,offer_id,
          offer_set_id,offer_kind,locked_price_minor,allocated_at)
        SELECT (SELECT count(*)+1 FROM hon.saas_founder_allocations),b.organization_id,b.school_id,b.id,period_id,p->>'eventId',o.id,o.set_id,
          o.offer_kind,(b.requirements->>'lockedPriceMinor')::integer,at
        FROM hon.saas_offer_set_offers o WHERE o.id=founder_offer;
      END IF;
      IF first_payment AND lifetime_offer IS NOT NULL THEN
        INSERT INTO hon.saas_lifetime_sales(sale_number,offer_id,offer_set_id,offer_kind,organization_id,school_id,binding_id,paid_period_id,
          provider_event_id,price_minor,sold_at)
        SELECT (SELECT count(*)+1 FROM hon.saas_lifetime_sales x WHERE x.offer_id=o.id),o.id,o.set_id,o.offer_kind,b.organization_id,b.school_id,
          b.id,period_id,p->>'eventId',(b.requirements->>'lockedPriceMinor')::integer,at
        FROM hon.saas_offer_set_offers o WHERE o.id=lifetime_offer;
      END IF;
    END IF;
  ELSIF p->>'eventType'='invoice.payment_failed' THEN outcome:='ATTEMPT_FAILED'; reason:='PAYMENT_NOT_VERIFIED';
  ELSE
    SELECT id INTO period_id FROM hon.saas_schedule_paid_periods WHERE binding_id=b.id AND provider_invoice_reference=p->>'relatedInvoiceReference';
    reason:=CASE WHEN period_id IS NULL THEN 'UNLINKED_REVERSAL' ELSE 'REVERSAL_REVIEW_REQUIRED' END;
    -- 0309 (owner D2): the provider's own full refund of the counted lifetime payment, received within the offer's refund
    -- window of the verified payment, ends lifetime access. A partial or late refund, or a dispute, stays held for HQ review.
    -- The sale stays counted (owner 2026-11-13). HON never refunds; it records the provider's refund event.
    IF period_id IS NOT NULL AND p->>'eventType'='charge.refunded' AND lifetime_offer IS NOT NULL AND b.status='ACTIVE'
      AND coalesce(b.requirements->'refundTerms'->>'windowDays','') ~ '^[0-9]{1,3}$'
      AND EXISTS(SELECT 1 FROM hon.saas_lifetime_sales ls JOIN hon.saas_schedule_paid_periods q ON q.id=ls.paid_period_id
        WHERE ls.binding_id=b.id AND ls.paid_period_id=period_id AND q.amount_minor=(p->>'amountMinor')::integer
          AND at <= ls.sold_at + make_interval(days => (b.requirements->'refundTerms'->>'windowDays')::integer)) THEN
      outcome:='APPLIED'; reason:='LIFETIME_REFUND_IN_WINDOW'; ending:=true;
    END IF;
  END IF;
  -- Billing outcome first. It is final for this transaction whatever happens to access below.
  IF first_payment THEN
    b:=hon.saas_schedule_binding_transition(b,'ACTIVE','FIRST_PAYMENT_VERIFIED','saas.schedule_binding.transition',gen_random_uuid(),at);
    -- 0709: then the old plan ends; its schedule is stopped by the API afterwards, with no proration and no refund.
    IF switching THEN
      fb:=hon.saas_schedule_binding_transition(fb,'SWITCHED_TO_LIFETIME','SWITCHED_TO_LIFETIME','saas.schedule_binding.transition',gen_random_uuid(),at);
    END IF;
  ELSIF ending THEN
    b:=hon.saas_schedule_binding_transition(b,'REFUNDED_ENDED','LIFETIME_REFUND_IN_WINDOW','saas.schedule_binding.transition',gen_random_uuid(),at);
  ELSIF outcome='NEEDS_REVIEW' AND collecting THEN
    b:=hon.saas_schedule_binding_transition(b,'NEEDS_REVIEW',reason,'saas.schedule_binding.transition',gen_random_uuid(),at);
  END IF;
  PERFORM hon.saas_claim_request(hon.saas_payment_actor(),req,'saas.schedule_evidence.ingest',hon.saas_fingerprint(ARRAY['saas.schedule_evidence.ingest',p->>'eventId',p_digest]),req,req);
  IF outcome='NEEDS_REVIEW' THEN INSERT INTO hon.saas_schedule_reconciliations(binding_id,provider_event_id,related_period_id,outcome,reason,created_at)
    VALUES(b.id,p->>'eventId',period_id,'NEEDS_REVIEW',reason,at); END IF;
  -- Access outcome second, isolated: the sub-block rolls back only the hook's own work.
  -- 0309: ending access is not isolated. If it cannot be recorded, the whole delivery fails and the provider retries it,
  -- so billing never ends while access stays on.
  IF ending THEN access:=hon.saas_schedule_end_lifetime_access(b.id,period_id,p->>'eventId',at);
  -- 0709: moving access is not isolated either; billing never switches while access stays on the old plan.
  ELSIF switching THEN access:=hon.saas_schedule_switch_lifetime_access(b.id,fb.id,period_id,p->>'eventId',at);
  ELSIF outcome='APPLIED' THEN
    BEGIN
      access:=hon.saas_schedule_after_paid_period(b.id,period_id,at);
      IF jsonb_typeof(access) IS DISTINCT FROM 'object' OR coalesce(access->>'accessActivation','') NOT IN ('APPLIED','EXTENDED','NEEDS_REVIEW','NOT_ATTEMPTED') THEN
        RAISE EXCEPTION 'SAAS_ACCESS_HOOK_CONTRACT';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      access:=jsonb_build_object('accessActivation','NEEDS_REVIEW','reason','ACCESS_HOOK_FAILED','accessGranted',false);
      INSERT INTO hon.saas_schedule_reconciliations(binding_id,provider_event_id,related_period_id,outcome,reason,created_at)
        VALUES(b.id,p->>'eventId',period_id,'NEEDS_REVIEW','ACCESS_HOOK_FAILED',at);
    END;
  END IF;
  result:=jsonb_build_object('providerEventId',p->>'eventId','bindingId',b.id,'outcome',outcome,'reason',reason,
    'billingStatus',b.status,'qualifyingPaidPeriodCount',(SELECT count(*)::integer FROM hon.saas_schedule_paid_periods WHERE binding_id=b.id),
    'access',access,'checkoutAvailable',false,'billingEnabled',false);
  IF switching THEN
    result:=result||jsonb_build_object('switchedFrom',jsonb_build_object('bindingId',fb.id,'accountReference',fb.provider_account_reference,
      'subscriptionReference',fb.provider_subscription_reference,'scheduleReference',fb.provider_schedule_reference,
      'billingStatus',fb.status,'stopSchedule','NO_PRORATION_NO_REFUND'));
  END IF;
  INSERT INTO hon.saas_schedule_provider_events(provider,provider_mode,provider_event_id,payload_digest,binding_id,event_type,normalized,outcome,outcome_reason,request_key,provider_occurred_at,received_at)
    VALUES(b.provider,b.provider_mode,p->>'eventId',p_digest,b.id,p->>'eventType',p||jsonb_build_object('receipt',result),outcome,reason,req,occurred_at,at);
  PERFORM hon.saas_record(hon.saas_payment_actor(),req,'saas.schedule_evidence.ingest','saas.schedule_evidence.recorded','SCHEDULE_EVENT',
    (SELECT id FROM hon.saas_schedule_provider_events WHERE provider=p->>'provider' AND provider_event_id=p->>'eventId'),b.organization_id,NULL,result,result,at);
  RETURN result;
END $function$;

-- ---------- commit-time amount consistency (0709 body; one line changed) ----------
CREATE OR REPLACE FUNCTION hon.verify_saas_schedule_credit_consistency() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE v_period uuid; v_credit uuid; ok boolean;
BEGIN
  IF TG_TABLE_NAME = 'saas_schedule_paid_periods' THEN v_period := NEW.id; ELSE v_period := NEW.paid_period_id; v_credit := NEW.credit_id; END IF;
  SELECT q.amount_minor + coalesce((SELECT sum(u.amount_minor) FROM hon.saas_schedule_credit_uses u WHERE u.paid_period_id = q.id), 0)
      -- 0709: a lifetime binding has one paid period; a switch lowers it by the credit fixed at sign-up.
      + coalesce((SELECT s.credit_minor FROM hon.saas_lifetime_switches s WHERE s.to_binding_id = q.binding_id), 0)
      -- 0812: the locked price as changed by locations added or closed before the period started.
      = hon.saas_schedule_effective_locked_price(b.id, q.covered_starts_at)::bigint
    AND NOT EXISTS (SELECT 1 FROM hon.saas_schedule_credit_uses u JOIN hon.saas_schedule_welcome_credits w ON w.id = u.credit_id
      WHERE u.paid_period_id = q.id AND (w.binding_id <> q.binding_id OR u.binding_id <> q.binding_id))
    INTO ok
  FROM hon.saas_schedule_paid_periods q JOIN hon.saas_schedule_bindings b ON b.id = q.binding_id WHERE q.id = v_period;
  IF ok IS NOT TRUE THEN RAISE EXCEPTION 'SAAS_SCHEDULE_CREDIT_INCONSISTENT' USING ERRCODE = '23514'; END IF;
  IF v_credit IS NOT NULL AND (SELECT sum(u.amount_minor) FROM hon.saas_schedule_credit_uses u WHERE u.credit_id = v_credit)
      > (SELECT w.amount_minor FROM hon.saas_schedule_welcome_credits w WHERE w.id = v_credit) THEN
    RAISE EXCEPTION 'SAAS_SCHEDULE_CREDIT_INCONSISTENT' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

-- ---------- ACL: the runtime reaches only the five entry points ----------
DO $$ DECLARE r text; f text; BEGIN
  ALTER TABLE hon.saas_schedule_location_changes ENABLE ROW LEVEL SECURITY;
  ALTER TABLE hon.saas_schedule_location_changes FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON hon.saas_schedule_location_changes FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON hon.saas_schedule_location_changes FROM %I', r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_saas_location_change()','hon.saas_schedule_effective_locked_price(uuid,timestamptz)',
      'hon.saas_binding_extra_location_price(uuid,timestamptz)','hon.saas_location_create_school(uuid,text,text,text,uuid,timestamptz)',
      'hon.saas_location_change_json(hon.saas_schedule_location_changes)','hon.saas_location_change_provider(hon.saas_schedule_location_changes)',
      'hon.saas_binding_billed_location_count(uuid)','hon.saas_require_location_changer(text,uuid)',
      'hon.request_saas_location_change(text,uuid,jsonb,uuid,uuid,uuid)','hon.saas_apply_location_change(uuid,uuid,text,integer,timestamptz,uuid,uuid,timestamptz)',
      'hon.complete_saas_location_change(text,uuid,uuid,jsonb,uuid,uuid)','hon.resume_saas_location_change(text,uuid,uuid)',
      'hon.saas_location_change_invoice_known(uuid,text)','hon.read_saas_location_changes(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.request_saas_location_change(text,uuid,jsonb,uuid,uuid,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.complete_saas_location_change(text,uuid,uuid,jsonb,uuid,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.resume_saas_location_change(text,uuid,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.saas_location_change_invoice_known(uuid,text) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_saas_location_changes(text,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
