BEGIN;

-- 0809 (B2, owner decision 2026-12-16 "Yes, build paid access"): a verified LIVE plan payment turns the school's plan on, and a
-- lapse turns it off, behind a third HQ-owner setting on the live payment program (0783/0784) that starts OFF.
--   * hon.saas_live_payment_program gets paid_access_status (OFF). Only hon.set_saas_live_payment_program changes it, by a live
--     human HON_HQ_OWNER with the exact confirmation PAYMENTS_TURN_PLANS_ON (on) or STOP_PAID_ACCESS (off), the expected version
--     and an authorization reference; audited like the plans and tuition settings. One setting changes per version. Turning it on
--     is refused unless live plan payments are on (SAAS_PAID_ACCESS_NEEDS_LIVE), and the API also refuses unless it runs live keys.
--   * hon.saas_access_program_active() is now true while the 0170 row is ACTIVE (unchanged: a reviewed owner migration, used by the
--     disposable proofs) OR this setting is ON. The 0170 row, its CHECK and every caller stay as they are, so the 0235/0279/0306/
--     0324 schedule access path (activation, renewal extension, HQ retry, restore) follows the setting. The 0709 lifetime switch
--     does not check the program: a school already on a paid plan can still switch to lifetime while the setting is OFF.
--   * Only LIVE money turns access on through this setting: a schedule binding in TEST mode is held for HQ review
--     (TEST_PAYMENT_NO_ACCESS), and the old 0172/0183 hosted checkout (always test mode) still activates only under the 0170 row.
--   * Existing schools: activation also accepts an organization with no access-state row (a school HQ set up, a trial, or a
--     registered school) when its entitlement is ACTIVE, or SUSPENDED for a self-registered school. It records the same
--     PAYMENT_ACTIVE state (source SCHEDULE_BINDING) a school awaiting its first payment gets. Every other check is unchanged
--     (exception, billing review, founder spot, lifetime sale, locked price, period started and not elapsed).
--   * Lapse: unchanged. Access runs to the paid period's end plus the 7-day grace and ends by the clock when no later period is
--     paid; a renewal extends it. Turning the setting off is an emergency stop: payments still settle, but none turns a plan on or
--     extends one (each is held for HQ review); schools keep the window they already paid for.
--   * No Stripe call, no charge, no credit grant. Card data is never stored by HON.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HON OS paid access switch requires a trusted migration owner';
  END IF;
  IF to_regclass('hon.saas_live_payment_program') IS NULL OR to_regprocedure('hon.school_pay_program_mode()') IS NULL THEN
    RAISE EXCEPTION 'Apply migrations 0783 and 0784 first'; END IF;
  IF to_regprocedure('hon.saas_schedule_activate_access(uuid,uuid,timestamptz)') IS NULL
    OR to_regprocedure('hon.saas_schedule_binding_lifetime_offer(hon.saas_schedule_bindings)') IS NULL THEN
    RAISE EXCEPTION 'Apply migrations 0235 and 0306 first'; END IF;
  IF to_regclass('hon.hon_os_school_registrations') IS NULL THEN RAISE EXCEPTION 'Apply migration 0241 first'; END IF;
END $$;

-- ---------- the paid-access setting on the live program (starts OFF) ----------
ALTER TABLE hon.saas_live_payment_program ADD COLUMN paid_access_status text NOT NULL DEFAULT 'OFF' CHECK (paid_access_status IN ('OFF','ON'));
ALTER TABLE hon.saas_live_payment_program ADD CONSTRAINT saas_live_payment_program_paid_access_authorized
  CHECK ((paid_access_status = 'ON') <= (authorization_reference IS NOT NULL AND changed_by_principal_id IS NOT NULL));
-- One setting changes per version: plans, tuition or paid access, never two, never none.
CREATE OR REPLACE FUNCTION hon.guard_saas_live_payment_program() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, hon AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR NEW.program_id <> OLD.program_id OR NEW.version <> OLD.version + 1
    OR ((NEW.status <> OLD.status)::integer + (NEW.tuition_status <> OLD.tuition_status)::integer
      + (NEW.paid_access_status <> OLD.paid_access_status)::integer) <> 1
  THEN RAISE EXCEPTION 'SAAS_LIVE_PROGRAM_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

-- The 0170 owner-migration route alone (the old hosted checkout, and the disposable proofs, use only this).
CREATE FUNCTION hon.saas_legacy_access_program_active() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT coalesce((SELECT status = 'ACTIVE' FROM hon.saas_access_program WHERE program_id = 1), false)
$$;
CREATE OR REPLACE FUNCTION hon.saas_access_program_active() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT hon.saas_legacy_access_program_active()
    OR coalesce((SELECT paid_access_status = 'ON' FROM hon.saas_live_payment_program WHERE program_id = 1), false)
$$;
-- Which binding modes may turn access on: LIVE under the HQ setting; any mode only under the 0170 owner-migration route.
CREATE FUNCTION hon.saas_paid_access_mode_allowed(p_mode text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT hon.saas_legacy_access_program_active() OR p_mode = 'LIVE'
$$;

CREATE OR REPLACE FUNCTION hon.saas_live_payment_program_json() RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object('status',p.status,'tuitionStatus',p.tuition_status,'paidAccessStatus',p.paid_access_status,'provider',p.provider,
    'authorizationReference',p.authorization_reference,'version',p.version,'changedAt',hon.saas_ts(p.changed_at),'cardDataStored',false,
    'paidAccessProgram',CASE WHEN hon.saas_access_program_active() THEN 'ACTIVE' ELSE 'INACTIVE' END,
    'openLiveBindings',(SELECT count(*) FROM hon.saas_schedule_bindings b WHERE b.provider_mode='LIVE'
      AND b.status IN ('PENDING_PROVIDER_BINDING','BOUND_TEST_ONLY','ACTIVE','NEEDS_REVIEW')),
    'liveTuitionConnections',(SELECT count(*) FROM hon.school_pay_connections c WHERE c.mode='LIVE' AND c.ended_at IS NULL),
    'paidAccessSchools',(SELECT count(*) FROM hon.saas_access_states s WHERE s.state='PAYMENT_ACTIVE' AND s.activation_source='SCHEDULE_BINDING'),
    'accessReviewsOpen',(SELECT count(DISTINCT t.binding_id) FROM hon.saas_access_transitions t
      WHERE t.kind='SCHEDULE_FIRST_PAYMENT_ACTIVATION' AND t.outcome='NEEDS_REVIEW'
        AND NOT EXISTS (SELECT 1 FROM hon.saas_access_transitions a WHERE a.binding_id=t.binding_id
          AND a.kind='SCHEDULE_FIRST_PAYMENT_ACTIVATION' AND a.outcome='APPLIED')))
  FROM hon.saas_live_payment_program p WHERE p.program_id = 1
$$;

-- ---------- the HQ owner switch: plans, tuition and paid access, one setting per command ----------
CREATE OR REPLACE FUNCTION hon.set_saas_live_payment_program(p_subject text, p jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid; replay jsonb; prior hon.saas_live_payment_program%ROWTYPE; at timestamptz; snapshot jsonb; setting text; turn_on boolean;
BEGIN
  IF p IS NULL OR NOT hon.saas_trial_keys(p,ARRAY['action','authorizationReference','confirmation','expectedVersion'])
    OR p->>'action' NOT IN ('TURN_ON_LIVE','TURN_OFF','TURN_ON_LIVE_TUITION','TURN_OFF_TUITION','TURN_ON_PAID_ACCESS','TURN_OFF_PAID_ACCESS')
    OR jsonb_typeof(p->'expectedVersion')<>'number' OR coalesce(p->>'expectedVersion','') !~ '^[1-9][0-9]{0,8}$'
    OR jsonb_typeof(p->'authorizationReference')<>'string' OR length(p->>'authorizationReference') NOT BETWEEN 1 AND 200
    OR btrim(p->>'authorizationReference')<>p->>'authorizationReference'
    OR p->>'confirmation' IS DISTINCT FROM (CASE p->>'action' WHEN 'TURN_ON_LIVE' THEN 'TAKE_REAL_PAYMENTS_LIVE' WHEN 'TURN_OFF' THEN 'STOP_NEW_LIVE_SIGNUPS'
      WHEN 'TURN_ON_LIVE_TUITION' THEN 'TAKE_REAL_TUITION_LIVE' WHEN 'TURN_OFF_TUITION' THEN 'STOP_LIVE_TUITION'
      WHEN 'TURN_ON_PAID_ACCESS' THEN 'PAYMENTS_TURN_PLANS_ON' ELSE 'STOP_PAID_ACCESS' END)
  THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  setting := CASE WHEN p->>'action' IN ('TURN_ON_LIVE_TUITION','TURN_OFF_TUITION') THEN 'TUITION'
    WHEN p->>'action' IN ('TURN_ON_PAID_ACCESS','TURN_OFF_PAID_ACCESS') THEN 'PAID_ACCESS' ELSE 'PLANS' END;
  turn_on := p->>'action' IN ('TURN_ON_LIVE','TURN_ON_LIVE_TUITION','TURN_ON_PAID_ACCESS');
  actor := hon.require_saas_hq_actor(p_subject, true);
  LOCK TABLE hon.users, hon.principals, hon.hq_operator_grants, hon.family_access_grants IN SHARE MODE;
  actor := hon.require_saas_hq_actor(p_subject, true);
  replay := hon.saas_claim_request(actor, p_key, 'saas.payments.live_program', hon.saas_fingerprint(ARRAY['saas.payments.live_program', p::text]), p_request, p_correlation);
  IF replay IS NOT NULL THEN RETURN replay; END IF;
  SELECT * INTO prior FROM hon.saas_live_payment_program WHERE program_id=1 FOR UPDATE;
  IF prior.version <> (p->>'expectedVersion')::integer THEN RAISE EXCEPTION 'SAAS_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF turn_on = (CASE setting WHEN 'TUITION' THEN prior.tuition_status='LIVE' WHEN 'PAID_ACCESS' THEN prior.paid_access_status='ON'
      ELSE prior.status='LIVE' END) THEN
    RAISE EXCEPTION 'SAAS_TRANSITION_NOT_ALLOWED' USING ERRCODE='40001'; END IF;
  -- Paid access follows real money only: it is turned on while live plan payments are on.
  IF setting = 'PAID_ACCESS' AND turn_on AND prior.status <> 'LIVE' THEN
    RAISE EXCEPTION 'SAAS_PAID_ACCESS_NEEDS_LIVE' USING ERRCODE='23514'; END IF;
  at := clock_timestamp();
  -- Plans off: stops new live sign-ups only. Tuition off: stops every live tuition charge until it is on again.
  -- Paid access off: payments still settle, but none turns a plan on or extends one until it is on again (HQ reviews each).
  UPDATE hon.saas_live_payment_program SET
    status=CASE WHEN setting<>'PLANS' THEN status WHEN turn_on THEN 'LIVE' ELSE 'OFF' END,
    tuition_status=CASE WHEN setting<>'TUITION' THEN tuition_status WHEN turn_on THEN 'LIVE' ELSE 'OFF' END,
    paid_access_status=CASE WHEN setting<>'PAID_ACCESS' THEN paid_access_status WHEN turn_on THEN 'ON' ELSE 'OFF' END,
    authorization_reference=p->>'authorizationReference', version=version+1, changed_by_principal_id=actor, changed_at=at WHERE program_id=1;
  snapshot := hon.saas_live_payment_program_json();
  RETURN hon.saas_record(actor, p_key, 'saas.payments.live_program', 'saas.payments.live_program_changed', 'PAYMENT_PROGRAM',
    '00000000-0000-4000-8000-000000000782'::uuid, NULL,
    jsonb_build_object('status', prior.status, 'tuitionStatus', prior.tuition_status, 'paidAccessStatus', prior.paid_access_status,
      'version', prior.version), snapshot,
    jsonb_build_object('program', snapshot), at);
END $$;

-- ---------- 0230 lifecycle exclusion: let an existing school's first paid access state in ----------
-- 0230 refuses any new access state while the organization has an open schedule binding. The one exception (0809): the
-- PAYMENT_ACTIVE state that hon.saas_schedule_activate_access records for an existing school, tied to that organization's own
-- ACTIVE binding. Every other insert (awaiting, v1 checkout, other organization's binding, a binding not ACTIVE) is refused as before.
CREATE OR REPLACE FUNCTION hon.guard_saas_schedule_lifecycle_exclusion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_org uuid;
BEGIN
  v_org:=NEW.organization_id;
  IF v_org IS NULL THEN RAISE EXCEPTION 'SAAS_SCHEDULE_LIFECYCLE_CONFLICT' USING ERRCODE='23514'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('saas.organization:'||v_org::text,0));
  -- Nested: only saas_access_states rows have these fields (PL/pgSQL does not short-circuit AND).
  IF TG_TABLE_NAME='saas_access_states' THEN
    IF NEW.state='PAYMENT_ACTIVE' AND NEW.activation_source='SCHEDULE_BINDING'
      AND EXISTS(SELECT 1 FROM hon.saas_schedule_bindings b WHERE b.id=NEW.binding_id AND b.organization_id=v_org AND b.status='ACTIVE')
      AND NOT EXISTS(SELECT 1 FROM hon.saas_schedule_bindings b WHERE b.organization_id=v_org AND b.id<>NEW.binding_id
        AND b.status IN ('PENDING_PROVIDER_BINDING','BOUND_TEST_ONLY','ACTIVE','NEEDS_REVIEW')) THEN
      RETURN NEW;
    END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM hon.saas_schedule_bindings b WHERE b.organization_id=v_org
      AND b.status IN ('PENDING_PROVIDER_BINDING','BOUND_TEST_ONLY','ACTIVE','NEEDS_REVIEW')) THEN
    RAISE EXCEPTION 'SAAS_SCHEDULE_LIFECYCLE_CONFLICT' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

-- ---------- first activation from one paid period (0306 body; existing schools; live money only under the setting) ----------
-- Internal; the caller holds the organization lock and the binding row lock.
CREATE OR REPLACE FUNCTION hon.saas_schedule_activate_access(p_binding uuid, p_period uuid, p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid := hon.saas_payment_actor(); b hon.saas_schedule_bindings%ROWTYPE; per hon.saas_schedule_paid_periods%ROWTYPE;
  ent hon.organization_entitlements%ROWTYPE; st hon.saas_access_states%ROWTYPE; reason text; prior jsonb; nxt jsonb; msg text;
  registered boolean;
BEGIN
  SELECT * INTO b FROM hon.saas_schedule_bindings WHERE id = p_binding;
  SELECT * INTO per FROM hon.saas_schedule_paid_periods WHERE id = p_period AND binding_id = p_binding;
  -- Canonical order after the binding: entitlement, then access state.
  SELECT * INTO ent FROM hon.organization_entitlements WHERE organization_id = b.organization_id FOR UPDATE;
  SELECT * INTO st FROM hon.saas_access_states WHERE organization_id = b.organization_id FOR UPDATE;
  registered := EXISTS (SELECT 1 FROM hon.hon_os_school_registrations g WHERE g.organization_id = b.organization_id);
  prior := hon.saas_entitlement_json(b.organization_id);
  reason := CASE
    WHEN b.id IS NULL OR per.id IS NULL THEN 'ACCESS_ACTIVATION_ERROR'
    WHEN NOT hon.saas_access_program_active() THEN 'ACCESS_PROGRAM_INACTIVE'
    -- 0809: under the HQ setting only a LIVE binding's verified payment turns access on.
    WHEN NOT hon.saas_paid_access_mode_allowed(b.provider_mode) THEN 'TEST_PAYMENT_NO_ACCESS'
    WHEN b.status <> 'ACTIVE' THEN 'BILLING_NOT_ACTIVE'
    WHEN ent.organization_id IS NULL THEN 'ACCESS_STATE_NOT_ELIGIBLE'
    -- 0809: a school awaiting its first payment, or an existing school with no access state yet whose entitlement is ACTIVE
    -- (HQ set up, trial) or SUSPENDED only because it registered itself and has not paid.
    WHEN st.organization_id IS NOT NULL AND st.state <> 'AWAITING_FIRST_PAYMENT' THEN 'ACCESS_STATE_NOT_ELIGIBLE'
    WHEN st.organization_id IS NULL AND NOT (ent.status = 'ACTIVE' OR (ent.status = 'SUSPENDED' AND registered)) THEN 'ACCESS_STATE_NOT_ELIGIBLE'
    WHEN hon.saas_access_exception_live(b.organization_id) THEN 'EXCEPTION_ACTIVE'
    WHEN hon.saas_org_billing_conflict(b.organization_id) IS NOT NULL THEN 'BILLING_REVIEW_PENDING'
    -- Piece 4: a founder plan activates only with the spot its first verified payment counted (any later period of the
    -- same binding may activate it, e.g. the HQ retry uses the latest started period).
    WHEN hon.saas_schedule_binding_founder_offer(b) IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM hon.saas_founder_allocations fa WHERE fa.binding_id = b.id) THEN 'FOUNDER_UNAVAILABLE'
    -- 0306: a lifetime plan activates only with the sale its first verified payment counted.
    WHEN hon.saas_schedule_binding_lifetime_offer(b) IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM hon.saas_lifetime_sales ls WHERE ls.binding_id = b.id AND ls.paid_period_id = per.id) THEN 'LIFETIME_SALE_NOT_COUNTED'
    WHEN per.amount_minor <> (b.requirements->>'lockedPriceMinor')::integer THEN 'ACCESS_ACTIVATION_ERROR'
    WHEN per.covered_starts_at > p_at + interval '5 minutes' THEN 'PAID_PERIOD_NOT_STARTED'
    WHEN per.covered_ends_at <= p_at THEN 'PAID_PERIOD_ELAPSED' END;
  IF reason IS NULL THEN
    BEGIN
      UPDATE hon.organization_entitlements SET tier = 'COMPLETE', status = 'ACTIVE', effective_from = per.covered_starts_at,
          -- 0306: lifetime access is open-ended (NULL = no end); a recurring plan ends with its paid period plus grace.
          effective_until = CASE WHEN isfinite(per.covered_ends_at) THEN per.covered_ends_at + hon.saas_schedule_access_grace() END,
          version = version + 1, updated_at = p_at
        WHERE organization_id = b.organization_id AND version = ent.version;
      IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_VERSION_CONFLICT'; END IF;
      nxt := hon.saas_entitlement_json(b.organization_id);
      IF st.organization_id IS NULL THEN
        -- 0809: an existing school's first access state is the paid one (the exception backstop trigger still applies).
        INSERT INTO hon.saas_access_states(organization_id, state, reason, version, activation_source, binding_id, first_paid_period_id,
            paid_through, changed_by_principal_id, created_at, updated_at)
          VALUES (b.organization_id, 'PAYMENT_ACTIVE', 'FIRST_PAYMENT_VERIFIED', 1, 'SCHEDULE_BINDING', b.id, per.id, per.covered_ends_at,
            actor, p_at, p_at);
      ELSE
        UPDATE hon.saas_access_states SET state = 'PAYMENT_ACTIVE', reason = 'FIRST_PAYMENT_VERIFIED', version = version + 1,
            activation_source = 'SCHEDULE_BINDING', binding_id = b.id, first_paid_period_id = per.id, paid_through = per.covered_ends_at,
            changed_by_principal_id = actor, updated_at = p_at
          WHERE organization_id = b.organization_id AND version = st.version;
        IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_VERSION_CONFLICT'; END IF;
      END IF;
      INSERT INTO hon.saas_access_transitions(organization_id, kind, outcome, reason, binding_id, paid_period_id, provider_event_id,
          prior_entitlement, next_entitlement, actor_principal_id, occurred_at)
        VALUES (b.organization_id, 'SCHEDULE_FIRST_PAYMENT_ACTIVATION', 'APPLIED', 'FIRST_PAYMENT_VERIFIED', b.id, per.id, per.provider_event_id,
          prior, nxt, actor, p_at);
      RETURN jsonb_build_object('accessActivation','APPLIED','accessGranted',true);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT;
      reason := 'ACCESS_ACTIVATION_ERROR';
    END;
  END IF;
  INSERT INTO hon.saas_access_transitions(organization_id, kind, outcome, reason, binding_id, paid_period_id, provider_event_id,
      prior_entitlement, actor_principal_id, occurred_at)
    VALUES (b.organization_id, 'SCHEDULE_FIRST_PAYMENT_ACTIVATION', 'NEEDS_REVIEW', reason, b.id, per.id, per.provider_event_id,
      hon.saas_entitlement_json(b.organization_id), actor, p_at);
  RETURN jsonb_build_object('accessActivation','NEEDS_REVIEW','accessGranted',false,'reason',reason);
END $$;

-- ---------- the old hosted checkout stays on the 0170 owner-migration route (it only ever runs in test mode) ----------
CREATE OR REPLACE FUNCTION hon.saas_apply_first_payment_access(p_checkout uuid, p_subscription uuid, p_evidence uuid, p_event jsonb, p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid := hon.saas_payment_actor(); c hon.saas_checkout_sessions%ROWTYPE; s hon.saas_subscriptions%ROWTYPE;
  st hon.saas_access_states%ROWTYPE; ent hon.organization_entitlements%ROWTYPE; f record; prior jsonb; nxt jsonb; v_allow uuid;
BEGIN
  SELECT * INTO c FROM hon.saas_checkout_sessions WHERE id = p_checkout;
  SELECT * INTO s FROM hon.saas_subscriptions WHERE id = p_subscription FOR SHARE;
  SELECT * INTO st FROM hon.saas_access_states WHERE organization_id = c.organization_id FOR UPDATE;
  SELECT * INTO ent FROM hon.organization_entitlements WHERE organization_id = c.organization_id FOR UPDATE;
  -- Every fact is re-derived on the server: the checkout's frozen offer (legacy catalog offer, or the HON OS accepted
  -- offer and its digest), the subscription it produced, and provider-verified evidence covering the invoice in full.
  -- 0809: the HQ paid-access setting never applies here (this checkout's payments are test mode by CHECK).
  IF NOT hon.saas_legacy_access_program_active() THEN RAISE EXCEPTION 'SAAS_ACCESS_NOT_ACTIVE' USING ERRCODE = '23514'; END IF;
  IF st.state IS DISTINCT FROM 'AWAITING_FIRST_PAYMENT' OR ent.organization_id IS NULL THEN RAISE EXCEPTION 'SAAS_ACCESS_STATE_CHANGED' USING ERRCODE = '23514'; END IF;
  IF s.id IS NULL OR s.organization_id <> c.organization_id OR s.status <> 'IN_SERVICE' OR s.plan_code <> c.plan_code
    OR s.offer_id IS DISTINCT FROM c.offer_id OR s.hon_os_offer_id IS DISTINCT FROM c.hon_os_offer_id
    OR s.accepted_offer_digest IS DISTINCT FROM c.accepted_offer_digest
    OR s.price_minor <> c.amount_minor OR c.status <> 'COMPLETED' OR c.subscription_id IS DISTINCT FROM s.id OR s.plan_code NOT IN ('CORE','COMPLETE') THEN
    RAISE EXCEPTION 'SAAS_ACCESS_INCONSISTENT' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO f FROM hon.saas_invoice_facts(c.organization_id, c.invoice_id);
  IF f.invoice_id IS NULL OR f.status <> 'ISSUED' OR f.verified_net_minor < f.total_minor
    OR NOT EXISTS (SELECT 1 FROM hon.saas_payment_evidence e WHERE e.id = p_evidence AND e.invoice_id = c.invoice_id AND e.source = 'PROVIDER_VERIFIED'
      AND e.kind = 'PAYMENT_RECEIVED') THEN
    RAISE EXCEPTION 'SAAS_ACCESS_PAYMENT_UNVERIFIED' USING ERRCODE = '23514';
  END IF;
  prior := hon.saas_entitlement_json(c.organization_id);
  UPDATE hon.organization_entitlements SET tier = s.plan_code::hon.plan_tier, status = 'ACTIVE', effective_from = least(s.service_started_at, p_at),
      effective_until = NULL, version = version + 1, updated_at = p_at
    WHERE organization_id = c.organization_id AND version = ent.version;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_VERSION_CONFLICT' USING ERRCODE = '40001'; END IF;
  nxt := hon.saas_entitlement_json(c.organization_id);
  UPDATE hon.saas_access_states SET state = 'PAYMENT_ACTIVE', reason = 'FIRST_PAYMENT_VERIFIED', version = version + 1, checkout_id = c.id,
      subscription_id = s.id, changed_by_principal_id = actor, updated_at = p_at
    WHERE organization_id = c.organization_id;
  -- Legacy plans: the period's full allowance, once (unique per period). HON OS: no AI credits are opened at activation;
  -- grants stay with the credit program and its approved policy (lifetime credits are not approved).
  IF hon.saas_credit_program_active() AND s.source = 'CATALOG_OFFER' THEN v_allow := hon.saas_current_allowance(s.id, actor, p_at); END IF;
  INSERT INTO hon.saas_access_transitions(organization_id, kind, outcome, reason, checkout_id, subscription_id, evidence_id, allowance_id,
      provider_event_id, prior_entitlement, next_entitlement, actor_principal_id, occurred_at)
    VALUES (c.organization_id, 'FIRST_PAYMENT_ACTIVATION', 'APPLIED', 'FIRST_PAYMENT_VERIFIED', c.id, s.id, p_evidence, v_allow,
      p_event->>'eventId', prior, nxt, actor, p_at);
  RETURN jsonb_build_object('outcome', 'APPLIED', 'entitlement', nxt, 'allowanceId', v_allow);
END $$;

-- ---------- ACLs: the new helpers are private; replaced functions keep theirs ----------
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.saas_legacy_access_program_active()','hon.saas_paid_access_mode_allowed(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
END $$;

COMMIT;
