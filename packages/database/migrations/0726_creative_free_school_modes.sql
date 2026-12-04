BEGIN;
-- 0726: Creative Studio (images, videos, avatars) on schools that HQ gives free access (an HQ access exception).
-- Owner decision, David, 2026-12-03 04:42Z: "Ideal Martial arts have no limit since it is mine. But any other school i
-- give for free, i still want to be able to assign creative credit without payment to limit the usage".
-- - Until now CREATIVE_MEDIA was always refused on an exception school (AI_EXCEPTION_NO_AI, AI-D1; 0353 kept it so).
-- - The HQ owner may now set ONE creative mode per exception school:
--     OFF         (default; exactly as before: refused)
--     HQ_CREDITS  the school spends only creative credits HQ grants it with no payment (the existing 0202 HQ grant,
--                 PROMOTIONAL or ADJUSTMENT, with a reason). Spending stops at zero; HQ can grant more.
--     HON_OWN     HON's own school: no credit limit. A single HON_OWN lot (1,000,000,000 credits, never sold, never
--                 expiring) is opened once and is spendable only while the school's mode is HON_OWN.
-- - A mode applies only while the school has a live HQ access exception (granted, unexpired, still owning the
--   organization's entitlement). Ending or revoking the exception stops Creative Studio at once; a renewed exception
--   for the same school resumes the mode the owner chose. Credits granted to the school stay in its wallet either way.
-- - Everything else still applies first and unchanged: the creative program must be ACTIVE with published rates, the
--   organization/platform HQ pauses, the 0288 school pause, the 0354 per-provider daily dollar limits and per-school
--   daily counts, the published per-operation prices (spend is still recorded in credits for every request).
-- - Paid, trial and registered schools are not touched: their decisions and eligibility read exactly as before.
-- Spec: docs/architecture/CREATIVE_FREE_SCHOOL_MODES.md.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.ai_org_spend_allowed_for_school(uuid,uuid,timestamptz,text)') IS NULL OR to_regclass('hon.hon_os_trial_creative_grants') IS NULL
    OR to_regclass('hon.creative_provider_jobs') IS NULL THEN
    RAISE EXCEPTION '0726 requires 0353, 0354 and 0683';
  END IF;
END $$;

-- ---------- the mode per school, and its audit ----------
CREATE TABLE hon.saas_creative_free_schools (
  school_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('OFF','HQ_CREDITS','HON_OWN')),
  reason text NOT NULL CHECK (reason = btrim(reason) AND length(reason) BETWEEN 10 AND 500),
  version integer NOT NULL CHECK (version >= 1),
  updated_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id) ON DELETE RESTRICT
);
-- Append-only command log: who, when, which school, from which mode to which, why; also the idempotency record.
CREATE TABLE hon.saas_creative_free_school_commands (
  command_key uuid PRIMARY KEY,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  actor_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  school_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  exception_id uuid, -- the live exception when a mode was turned on (no FK: saas_access_exceptions stays un-referenced, 0185)
  prior_mode text NOT NULL CHECK (prior_mode IN ('OFF','HQ_CREDITS','HON_OWN')),
  mode text NOT NULL CHECK (mode IN ('OFF','HQ_CREDITS','HON_OWN')),
  reason text NOT NULL,
  prior_version integer NOT NULL CHECK (prior_version >= 0),
  resulting_version integer NOT NULL CHECK (resulting_version = prior_version + 1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((mode = 'OFF') = (exception_id IS NULL)),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id) ON DELETE RESTRICT
);
CREATE FUNCTION hon.guard_creative_free_school_commands() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'CREATIVE_FREE_SCHOOL_COMMAND_IMMUTABLE' USING ERRCODE='55000'; END $$;
CREATE TRIGGER saas_creative_free_school_commands_immutable BEFORE UPDATE OR DELETE ON hon.saas_creative_free_school_commands
  FOR EACH ROW EXECUTE FUNCTION hon.guard_creative_free_school_commands();
CREATE TRIGGER saas_creative_free_school_commands_no_truncate BEFORE TRUNCATE ON hon.saas_creative_free_school_commands
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_creative_free_school_commands();
CREATE FUNCTION hon.guard_creative_free_schools() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR NEW.school_id <> OLD.school_id OR NEW.organization_id <> OLD.organization_id OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'CREATIVE_FREE_SCHOOL_IMMUTABLE' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER saas_creative_free_schools_guard BEFORE UPDATE OR DELETE ON hon.saas_creative_free_schools FOR EACH ROW EXECUTE FUNCTION hon.guard_creative_free_schools();
CREATE TRIGGER saas_creative_free_schools_no_truncate BEFORE TRUNCATE ON hon.saas_creative_free_schools FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_creative_free_schools();

-- ---------- the HON_OWN lot kind ----------
ALTER TABLE hon.saas_creative_lots DROP CONSTRAINT saas_creative_lots_lot_kind_check;
ALTER TABLE hon.saas_creative_lots ADD CONSTRAINT saas_creative_lots_lot_kind_check
  CHECK (lot_kind IN ('INCLUDED_MONTHLY','PROMOTIONAL','ADJUSTMENT','PURCHASED_TOPUP','TRIAL','HON_OWN'));
ALTER TABLE hon.saas_creative_lots DROP CONSTRAINT saas_creative_lots_check;
ALTER TABLE hon.saas_creative_lots ADD CONSTRAINT saas_creative_lots_check CHECK (CASE lot_kind
    WHEN 'INCLUDED_MONTHLY' THEN subscription_id IS NOT NULL AND window_index IS NOT NULL AND window_end > window_start
      AND expires_at = window_end AND purchase_id IS NULL AND adjustment_id IS NULL AND base_credits IS NULL AND bonus_credits IS NULL
      AND trial_enrollment_id IS NULL
    WHEN 'PURCHASED_TOPUP' THEN purchase_id IS NOT NULL AND base_credits > 0 AND bonus_credits >= 0 AND credits = base_credits + bonus_credits
      AND expires_at IS NULL AND subscription_id IS NULL AND window_index IS NULL AND adjustment_id IS NULL AND trial_enrollment_id IS NULL
    WHEN 'TRIAL' THEN trial_enrollment_id IS NOT NULL AND expires_at IS NOT NULL AND subscription_id IS NULL AND window_index IS NULL
      AND window_start IS NULL AND window_end IS NULL AND purchase_id IS NULL AND adjustment_id IS NULL AND base_credits IS NULL AND bonus_credits IS NULL
    WHEN 'HON_OWN' THEN credits = 1000000000 AND expires_at IS NULL AND subscription_id IS NULL AND window_index IS NULL AND window_start IS NULL
      AND window_end IS NULL AND purchase_id IS NULL AND adjustment_id IS NULL AND base_credits IS NULL AND bonus_credits IS NULL AND trial_enrollment_id IS NULL
    ELSE adjustment_id IS NOT NULL AND expires_at IS NULL AND subscription_id IS NULL AND window_index IS NULL AND purchase_id IS NULL
      AND base_credits IS NULL AND bonus_credits IS NULL AND trial_enrollment_id IS NULL END);
CREATE UNIQUE INDEX saas_creative_one_hon_own_lot ON hon.saas_creative_lots (school_id) WHERE lot_kind = 'HON_OWN';

-- ---------- decisions ----------
-- The live exception of this school right now (granted, unexpired, still owning the entitlement), or NULL.
CREATE FUNCTION hon.saas_creative_free_exception(p_school uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT x.id FROM hon.saas_access_exceptions x JOIN hon.organization_entitlements e ON e.organization_id = x.organization_id
   WHERE x.school_id = p_school AND x.status = 'GRANTED' AND x.starts_at <= clock_timestamp() AND x.expires_at > clock_timestamp()
     AND e.version = x.granted_entitlement_version AND e.status = 'ACTIVE'
$$;
-- The creative mode that applies to one school now: HQ_CREDITS or HON_OWN while its exception is live, else NULL.
CREATE FUNCTION hon.saas_creative_free_mode(p_school uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT m.mode FROM hon.saas_creative_free_schools m
   WHERE m.school_id = p_school AND m.mode <> 'OFF' AND hon.saas_creative_free_exception(p_school) IS NOT NULL
$$;

-- 0353 body plus creative media: an exception school whose live mode is HQ_CREDITS or HON_OWN is not refused for
-- CREATIVE_MEDIA (eligibility, credits and every limit then decide). The 0195 three-argument signature passes the
-- session's school, which the creative entry points do not set, so a NULL school asks whether any school of this
-- organization has a live mode (an organization has at most one open exception, for one school); the per-school
-- eligibility that follows every such decision admits only that school.
CREATE OR REPLACE FUNCTION hon.ai_org_spend_allowed_for_school(p_org uuid, p_school uuid, p_at timestamptz, p_class text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE why text := hon.ai_org_spend_allowed(p_org, p_at, p_class);
BEGIN
  IF why = 'AI_EXCEPTION_NO_AI' AND p_class = 'AGENT_INFERENCE' AND p_school IS NOT NULL
     AND hon.ai_exception_allowance_micros(p_org, p_school) IS NOT NULL THEN
    RETURN NULL;
  END IF;
  IF why = 'AI_EXCEPTION_NO_AI' AND p_class = 'CREATIVE_MEDIA' AND EXISTS (SELECT 1 FROM hon.schools s
       WHERE s.organization_id = p_org AND (p_school IS NULL OR s.id = p_school) AND hon.saas_creative_free_mode(s.id) IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  RETURN why;
END $$;

-- 0202 body; an HON_OWN lot is spendable only while its school's live mode is HON_OWN.
CREATE OR REPLACE FUNCTION hon.saas_creative_lot_available(l hon.saas_creative_lots, p_at timestamptz) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT CASE WHEN l.expires_at IS NOT NULL AND l.expires_at <= p_at THEN 0
    WHEN l.lot_kind = 'HON_OWN' AND hon.saas_creative_free_mode(l.school_id) IS DISTINCT FROM 'HON_OWN' THEN 0
    ELSE greatest(hon.saas_creative_lot_remaining(l.id), 0) END
$$;

-- 0683 ranks; HON_OWN is spent last, so credits HQ granted are used first.
CREATE OR REPLACE FUNCTION hon.saas_creative_lot_rank(p_kind text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, hon AS $$
  SELECT CASE p_kind WHEN 'INCLUDED_MONTHLY' THEN 1 WHEN 'TRIAL' THEN 1 WHEN 'PROMOTIONAL' THEN 2 WHEN 'ADJUSTMENT' THEN 2
    WHEN 'HON_OWN' THEN 4 ELSE 3 END
$$;

-- 0683 balance; HON_OWN is listed (last) only for a school that has that lot, so every other wallet reads as before.
CREATE OR REPLACE FUNCTION hon.saas_creative_balance_json(p_school uuid, p_at timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  WITH lots AS (SELECT l.lot_kind, hon.saas_creative_lot_json(l, p_at) j FROM hon.saas_creative_lots l WHERE l.school_id = p_school),
  k AS (SELECT kind FROM unnest(ARRAY['INCLUDED_MONTHLY','PROMOTIONAL','ADJUSTMENT','PURCHASED_TOPUP']) kind
        UNION ALL SELECT 'TRIAL' WHERE EXISTS (SELECT 1 FROM lots WHERE lots.lot_kind = 'TRIAL')
        UNION ALL SELECT 'HON_OWN' WHERE EXISTS (SELECT 1 FROM lots WHERE lots.lot_kind = 'HON_OWN'))
  SELECT jsonb_build_object(
    'availableCredits', coalesce((SELECT sum((j->>'availableCredits')::bigint) FROM lots), 0),
    'heldCredits', coalesce((SELECT sum((j->>'heldCredits')::bigint) FROM lots), 0),
    'byKind', (SELECT jsonb_agg(jsonb_build_object('kind', k.kind,
        'grantedCredits', coalesce((SELECT sum((j->>'credits')::bigint) FROM lots WHERE lots.lot_kind = k.kind), 0),
        'availableCredits', coalesce((SELECT sum((j->>'availableCredits')::bigint) FROM lots WHERE lots.lot_kind = k.kind), 0),
        'heldCredits', coalesce((SELECT sum((j->>'heldCredits')::bigint) FROM lots WHERE lots.lot_kind = k.kind), 0),
        'consumedCredits', coalesce((SELECT sum((j->>'consumedCredits')::bigint) FROM lots WHERE lots.lot_kind = k.kind), 0),
        'expiredCredits', coalesce((SELECT sum((j->>'expiredCredits')::bigint) FROM lots WHERE lots.lot_kind = k.kind), 0),
        'debitedCredits', coalesce((SELECT sum((j->>'debitedCredits')::bigint) FROM lots WHERE lots.lot_kind = k.kind), 0))
      ORDER BY hon.saas_creative_lot_rank(k.kind), k.kind) FROM k))
$$;

-- 0683 body unchanged, plus one window before the paid checks: a school whose live free mode is HQ_CREDITS or HON_OWN
-- is eligible for its exception's window (index 0; no subscription, so no included monthly lot opens). Program and
-- school must still be ACTIVE. Invoker (as 0209), so the read posture is unchanged.
CREATE OR REPLACE FUNCTION hon.saas_creative_eligibility(p_school uuid, p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, hon AS $$
DECLARE v_org uuid; school_active boolean; s hon.saas_subscriptions%ROWTYPE; st text; acc jsonb; pay jsonb; per record; reason text; paid_through timestamptz;
  g hon.hon_os_trial_creative_grants%ROWTYPE; fx record;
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

-- ---------- HQ owner command ----------
-- Set one school's creative mode: {schoolId, mode: OFF|HQ_CREDITS|HON_OWN, reason, expectedVersion}. HQ owner only,
-- idempotent by key, versioned (0 = never set), authority held and re-checked after every wait (the 0353 pattern).
-- Turning a mode on needs a live exception for this exact school (its row share-locked, so a revoke waits and then makes
-- the mode inert). HON_OWN opens the school's single HON_OWN lot the first time. OFF is always allowed once set.
CREATE FUNCTION hon.command_saas_creative_free_school(p_subject text, p_input jsonb, p_key uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; v_school uuid; v_org uuid; v_mode text; v_reason text; v_expected integer; fp text; v_exception uuid; v_lot uuid; at timestamptz;
  m hon.saas_creative_free_schools%ROWTYPE; cmd hon.saas_creative_free_school_commands%ROWTYPE; cur integer; prior text;
BEGIN
  actor := hon.require_saas_hq_actor(p_subject, true);
  IF p_key IS NULL OR p_input IS NULL OR jsonb_typeof(p_input) <> 'object'
     OR coalesce((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k), ARRAY[]::text[]) <> ARRAY['expectedVersion','mode','reason','schoolId']
     OR jsonb_typeof(p_input->'schoolId') <> 'string' OR (p_input->>'schoolId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR jsonb_typeof(p_input->'mode') <> 'string' OR (p_input->>'mode') NOT IN ('OFF','HQ_CREDITS','HON_OWN')
     OR jsonb_typeof(p_input->'expectedVersion') <> 'number' OR (p_input->>'expectedVersion') !~ '^[0-9]{1,9}$'
     OR jsonb_typeof(p_input->'reason') <> 'string' OR (p_input->>'reason') <> btrim(p_input->>'reason') OR length(p_input->>'reason') NOT BETWEEN 10 AND 500 THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023';
  END IF;
  v_school := (p_input->>'schoolId')::uuid; v_mode := p_input->>'mode'; v_reason := p_input->>'reason'; v_expected := (p_input->>'expectedVersion')::integer;
  fp := encode(sha256(convert_to(jsonb_build_object('s',v_school,'m',v_mode,'r',v_reason,'v',v_expected,'by',actor)::text,'UTF8')),'hex');
  SELECT organization_id INTO v_org FROM hon.schools WHERE id = v_school;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
  LOCK TABLE hon.users, hon.principals, hon.hq_operator_grants, hon.family_access_grants IN SHARE MODE;
  IF hon.require_saas_hq_actor(p_subject, true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('creative.free-school.key:' || p_key::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('creative.free-school:' || v_school::text, 0));
  IF hon.require_saas_hq_actor(p_subject, true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT * INTO cmd FROM hon.saas_creative_free_school_commands WHERE command_key = p_key;
  IF FOUND THEN
    IF cmd.fingerprint <> fp THEN RAISE EXCEPTION 'SAAS_KEY_REUSED' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('schoolId',cmd.school_id,'organizationId',cmd.organization_id,'mode',cmd.mode,'version',cmd.resulting_version,'replayed',true);
  END IF;
  SELECT * INTO m FROM hon.saas_creative_free_schools WHERE school_id = v_school FOR UPDATE;
  cur := CASE WHEN FOUND THEN m.version ELSE 0 END; prior := coalesce(m.mode, 'OFF');
  IF cur <> v_expected THEN RAISE EXCEPTION 'SAAS_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF v_mode = 'OFF' THEN
    IF cur = 0 THEN RAISE EXCEPTION 'CREATIVE_FREE_SCHOOL_NOT_SET' USING ERRCODE='23514'; END IF;
  ELSE
    SELECT x.id INTO v_exception FROM hon.saas_access_exceptions x JOIN hon.organization_entitlements e ON e.organization_id = x.organization_id
     WHERE x.organization_id = v_org AND x.school_id = v_school AND x.status = 'GRANTED' AND x.expires_at > clock_timestamp()
       AND e.version = x.granted_entitlement_version AND e.status = 'ACTIVE'
     FOR SHARE OF x;
    IF v_exception IS NULL THEN RAISE EXCEPTION 'AI_EXCEPTION_NOT_LIVE' USING ERRCODE='23514'; END IF;
  END IF;
  at := clock_timestamp();
  IF cur = 0 THEN
    INSERT INTO hon.saas_creative_free_schools(school_id, organization_id, mode, reason, version, updated_by_principal_id, updated_at)
      VALUES (v_school, v_org, v_mode, v_reason, 1, actor, at);
  ELSE
    UPDATE hon.saas_creative_free_schools SET mode = v_mode, reason = v_reason, version = version + 1, updated_by_principal_id = actor, updated_at = at
      WHERE school_id = v_school;
  END IF;
  IF v_mode = 'HON_OWN' THEN
    PERFORM hon.saas_creative_lock_wallet(v_school, at);
    SELECT id INTO v_lot FROM hon.saas_creative_lots WHERE school_id = v_school AND lot_kind = 'HON_OWN';
    IF v_lot IS NULL THEN
      INSERT INTO hon.saas_creative_lots(school_id, organization_id, lot_kind, credits, granted_by_principal_id, granted_at)
        VALUES (v_school, v_org, 'HON_OWN', 1000000000, actor, at) RETURNING id INTO v_lot;
      INSERT INTO hon.saas_creative_ledger(school_id, organization_id, lot_id, entry_kind, credits, actor_principal_id, occurred_at)
        VALUES (v_school, v_org, v_lot, 'GRANT', 1000000000, actor, at);
    END IF;
    PERFORM hon.saas_creative_touch_wallet(v_school, at);
  END IF;
  INSERT INTO hon.saas_creative_free_school_commands(command_key, fingerprint, actor_principal_id, school_id, organization_id, exception_id,
      prior_mode, mode, reason, prior_version, resulting_version, created_at)
    VALUES (p_key, fp, actor, v_school, v_org, v_exception, prior, v_mode, v_reason, cur, cur + 1, at);
  RETURN jsonb_build_object('schoolId',v_school,'organizationId',v_org,'mode',v_mode,'version',cur + 1,'replayed',false);
END $$;

-- HQ read (owner and billing operators): every granted, unexpired exception school (at most 500, soonest to end first)
-- with its chosen mode, whether Creative Studio is on there now, and its spendable HQ-granted credits.
CREATE FUNCTION hon.read_saas_creative_free_schools_from_hq(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_saas_hq_actor(p_subject, false); at timestamptz := clock_timestamp(); result jsonb;
BEGIN
  result := jsonb_build_object('schools', coalesce((SELECT jsonb_agg(z.v ORDER BY z.expires_at, z.exception_id) FROM (
      SELECT x.id AS exception_id, x.expires_at, jsonb_build_object('organizationId',x.organization_id,'schoolId',x.school_id,'exceptionId',x.id,
          'schoolName',left(s.name,300),'exceptionStartsAt',hon.saas_ts(x.starts_at),'exceptionExpiresAt',hon.saas_ts(x.expires_at),
          'mode',coalesce(m.mode,'OFF'),'modeLive',hon.saas_creative_free_mode(x.school_id) IS NOT NULL,
          'programActive',hon.saas_creative_program_active(),
          'grantedCreditsAvailable',(SELECT coalesce(sum(hon.saas_creative_lot_available(l, at)),0)::bigint FROM hon.saas_creative_lots l
             WHERE l.school_id = x.school_id AND l.lot_kind IN ('PROMOTIONAL','ADJUSTMENT')),
          'version',coalesce(m.version,0),'reason',m.reason,'updatedAt',hon.saas_ts(m.updated_at)) AS v
        FROM hon.saas_access_exceptions x JOIN hon.schools s ON s.id = x.school_id AND s.organization_id = x.organization_id
        LEFT JOIN hon.saas_creative_free_schools m ON m.school_id = x.school_id
       WHERE x.status = 'GRANTED' AND x.expires_at > at
       ORDER BY x.expires_at, x.id LIMIT 500) z), '[]'::jsonb),
    'asOf', hon.saas_ts(at));
  -- Authority is checked again after the reads (0206 pattern): a revoked HQ role mid-read returns nothing.
  PERFORM hon.require_saas_hq_actor(p_subject, false);
  RETURN result;
END $$;

-- ---------- RLS and grants ----------
ALTER TABLE hon.saas_creative_free_schools ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.saas_creative_free_schools FORCE ROW LEVEL SECURITY;
ALTER TABLE hon.saas_creative_free_school_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.saas_creative_free_school_commands FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE hon.saas_creative_free_schools, hon.saas_creative_free_school_commands FROM PUBLIC;
DO $$ DECLARE f regprocedure; r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.saas_creative_free_schools, hon.saas_creative_free_school_commands FROM %I', r);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_creative_free_school_commands()'::regprocedure, 'hon.guard_creative_free_schools()'::regprocedure,
    'hon.saas_creative_free_exception(uuid)'::regprocedure, 'hon.saas_creative_free_mode(uuid)'::regprocedure,
    'hon.ai_org_spend_allowed_for_school(uuid,uuid,timestamptz,text)'::regprocedure,
    'hon.saas_creative_lot_available(hon.saas_creative_lots,timestamptz)'::regprocedure, 'hon.saas_creative_lot_rank(text)'::regprocedure,
    'hon.saas_creative_balance_json(uuid,timestamptz)'::regprocedure, 'hon.saas_creative_eligibility(uuid,timestamptz)'::regprocedure,
    'hon.command_saas_creative_free_school(text,jsonb,uuid)'::regprocedure, 'hon.read_saas_creative_free_schools_from_hq(text)'::regprocedure] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.command_saas_creative_free_school(text,jsonb,uuid), hon.read_saas_creative_free_schools_from_hq(text) TO hon_runtime;
  END IF;
END $$;


-- ---------- price reads: available credits as bigint ----------
-- A no-limit school's HON_OWN lot holds 1,000,000,000 credits; with HQ grants on top, the 0690 and 0706 price reads'
-- integer sum could overflow. Same bodies with the sum cast to bigint; privileges as in 0690/0706.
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
  IF e->>'subscriptionId' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM hon.saas_creative_lots l WHERE l.school_id = school AND l.lot_kind = 'INCLUDED_MONTHLY'
      AND l.subscription_id = (e->>'subscriptionId')::uuid AND l.window_index = (e#>>'{window,index}')::integer) THEN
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
  IF e->>'subscriptionId' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM hon.saas_creative_lots l WHERE l.school_id = school AND l.lot_kind = 'INCLUDED_MONTHLY'
      AND l.subscription_id = (e->>'subscriptionId')::uuid AND l.window_index = (e#>>'{window,index}')::integer) THEN
    SELECT monthly_included_credits INTO pending FROM hon.saas_creative_program WHERE program_id = 1;
  END IF;
  RETURN jsonb_build_object('paidWith', 'CREATIVE_CREDITS', 'creditsPerDesign', per,
    'availableCredits', coalesce(pending, 0) + (SELECT coalesce(sum(hon.saas_creative_lot_available(x, at)), 0)::bigint FROM hon.saas_creative_lots x WHERE x.school_id = school));
END $$;

DO $$ DECLARE r text; f regprocedure; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.read_school_website_ai_price(text)','hon.read_design_draft_price(text)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_outbox_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_website_ai_price(text), hon.read_design_draft_price(text) TO hon_runtime;
  END IF;
END $$;

COMMIT;
