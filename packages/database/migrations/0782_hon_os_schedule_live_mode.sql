BEGIN;

-- 0782 (B1): a LIVE mode for the HON OS schedule path (0230/0717), behind an HQ-owner switch that starts OFF.
--   * New hon.saas_live_payment_program (one row, OFF). Only hon.set_saas_live_payment_program changes it: a live human
--     HON_HQ_OWNER, the exact confirmation TAKE_REAL_PAYMENTS_LIVE, the expected version and an authorization reference;
--     audited through saas_record. The runtime has no table privilege. Turning it on also needs the API's own live switch
--     and live keys (STRIPE_LIVE_*), set at deploy with the owner's OK; neither alone takes real money.
--   * While it is ON, new bindings are opened in mode LIVE on provider STRIPE (identity STRIPE_LIVE); otherwise as before
--     (TEST on the 0158 test program's provider). A binding keeps the mode it was opened in, and every observation,
--     reconciliation, expiry, cancel and evidence must carry that same mode and identity, so a test key or test event can
--     never act on a live binding, and the reverse.
--   * Access is still granted only from verified paid-period evidence, and still only while the 0170 paid-access program is
--     ACTIVE (unchanged here: it stays INACTIVE until a separate owner-approved change). The old 0158/0182 hosted checkout
--     stays test-only; its live_mode CHECK is untouched.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HON OS live payment program requires a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.read_saas_schedule_binding_for_provider(uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0717 first'; END IF;
END $$;

-- ---------- the live program (starts OFF) ----------
CREATE TABLE hon.saas_live_payment_program (
  program_id smallint PRIMARY KEY CHECK (program_id = 1),
  status text NOT NULL CHECK (status IN ('OFF','LIVE')),
  provider text NOT NULL DEFAULT 'STRIPE' CHECK (provider = 'STRIPE'),
  authorization_reference text CHECK (length(authorization_reference) BETWEEN 1 AND 200 AND btrim(authorization_reference) = authorization_reference),
  version integer NOT NULL CHECK (version > 0),
  changed_by_principal_id uuid REFERENCES hon.principals(id),
  changed_at timestamptz NOT NULL,
  CHECK ((status = 'LIVE') <= (authorization_reference IS NOT NULL AND changed_by_principal_id IS NOT NULL))
);
INSERT INTO hon.saas_live_payment_program(program_id,status,version,changed_at) VALUES (1,'OFF',1,clock_timestamp());
ALTER TABLE hon.saas_live_payment_program ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.saas_live_payment_program FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE hon.saas_live_payment_program FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.saas_live_payment_program FROM %I',r); END LOOP;
END $$;
CREATE FUNCTION hon.guard_saas_live_payment_program() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, hon AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR NEW.program_id <> OLD.program_id OR NEW.version <> OLD.version + 1 OR NEW.status = OLD.status
  THEN RAISE EXCEPTION 'SAAS_LIVE_PROGRAM_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER saas_guarded BEFORE UPDATE OR DELETE ON hon.saas_live_payment_program
  FOR EACH ROW EXECUTE FUNCTION hon.guard_saas_live_payment_program();
CREATE TRIGGER saas_no_truncate BEFORE TRUNCATE ON hon.saas_live_payment_program
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_saas_live_payment_program();

CREATE FUNCTION hon.saas_live_program_on() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT coalesce((SELECT status = 'LIVE' FROM hon.saas_live_payment_program WHERE program_id = 1), false)
$$;
-- The mode a new binding is opened in (after the program checks).
CREATE FUNCTION hon.saas_schedule_program_mode() RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT CASE WHEN hon.saas_live_program_on() THEN 'LIVE' ELSE 'TEST' END
$$;
CREATE FUNCTION hon.saas_schedule_provider_identity(p_provider text, p_mode text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, hon AS $$
  SELECT coalesce(CASE WHEN p_provider='STRIPE_SIMULATED' AND p_mode='TEST' THEN 'DETERMINISTIC_FAKE'
    WHEN p_provider='STRIPE' AND p_mode='TEST' THEN 'STRIPE_TEST' WHEN p_provider='STRIPE' AND p_mode='LIVE' THEN 'STRIPE_LIVE' END,'NONE')
$$;
CREATE FUNCTION hon.saas_live_payment_program_json() RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object('status',p.status,'provider',p.provider,'authorizationReference',p.authorization_reference,'version',p.version,
    'changedAt',hon.saas_ts(p.changed_at),'cardDataStored',false,
    'paidAccessProgram',CASE WHEN hon.saas_access_program_active() THEN 'ACTIVE' ELSE 'INACTIVE' END,
    'openLiveBindings',(SELECT count(*) FROM hon.saas_schedule_bindings b WHERE b.provider_mode='LIVE'
      AND b.status IN ('PENDING_PROVIDER_BINDING','BOUND_TEST_ONLY','ACTIVE','NEEDS_REVIEW')))
  FROM hon.saas_live_payment_program p WHERE p.program_id = 1
$$;

-- ---------- tables: LIVE allowed only on the real Stripe provider ----------
ALTER TABLE hon.saas_schedule_bindings DROP CONSTRAINT saas_schedule_bindings_provider_mode_check;
ALTER TABLE hon.saas_schedule_bindings ADD CONSTRAINT saas_schedule_bindings_provider_mode_check
  CHECK (provider_mode IN ('TEST','LIVE') AND (provider_mode = 'TEST' OR provider = 'STRIPE'));
ALTER TABLE hon.saas_schedule_provider_events DROP CONSTRAINT saas_schedule_provider_events_provider_mode_check;
ALTER TABLE hon.saas_schedule_provider_events ADD CONSTRAINT saas_schedule_provider_events_provider_mode_check
  CHECK (provider_mode IN ('TEST','LIVE') AND (provider_mode = 'TEST' OR provider = 'STRIPE'));
-- An event's provider and mode are its binding's: a live event can never be recorded against a test binding, or the reverse.
ALTER TABLE hon.saas_schedule_bindings ADD CONSTRAINT saas_schedule_bindings_mode_key UNIQUE (id, provider, provider_mode);
ALTER TABLE hon.saas_schedule_provider_events ADD CONSTRAINT saas_schedule_provider_events_binding_mode_fkey
  FOREIGN KEY (binding_id, provider, provider_mode) REFERENCES hon.saas_schedule_bindings(id, provider, provider_mode) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION hon.saas_schedule_program_provider() RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, hon AS $$
DECLARE v text;
BEGIN
  PERFORM hon.saas_schedule_payment_program();
  IF hon.saas_live_program_on() THEN RETURN 'STRIPE'; END IF;
  SELECT provider INTO v FROM hon.saas_payment_program WHERE program_id=1;
  RETURN v;
END $$;

-- ---------- functions: 0717 bodies with the binding's mode carried through ----------
CREATE OR REPLACE FUNCTION hon.saas_schedule_payment_program()
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE p hon.saas_payment_program%ROWTYPE;
BEGIN
  -- 0782: the live program (HQ owner switch) takes precedence; otherwise the 0158 test program must be in TEST_MODE.
  IF hon.saas_live_program_on() THEN RETURN; END IF;
  SELECT * INTO p FROM hon.saas_payment_program WHERE program_id=1;
  IF p.program_id IS NULL OR p.status <> 'TEST_MODE' OR coalesce(p.provider,'') NOT IN ('STRIPE_SIMULATED','STRIPE') OR p.live_mode OR p.test_tax_reference IS NULL OR p.authorization_reference IS NULL THEN
    RAISE EXCEPTION 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE' USING ERRCODE='23514'; END IF;
END $function$;

-- Review P1: the program decides only where NEW bindings open. An existing binding settles in its own mode: a LIVE binding
-- keeps taking its renewals, refunds, disputes and reconciliation after the owner turns live OFF (whatever the 0158 test
-- program says); a TEST binding still needs the 0158 test program, as before.
CREATE FUNCTION hon.saas_schedule_binding_program(binding_mode text) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, hon AS $$
BEGIN
  IF binding_mode = 'LIVE' THEN RETURN; END IF;
  PERFORM hon.saas_schedule_payment_program();
END $$;

CREATE OR REPLACE FUNCTION hon.saas_schedule_binding_json(b hon.saas_schedule_bindings)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
  SELECT jsonb_build_object('bindingId',b.id,'bindingKey',b.binding_key,'generationId',b.generation_id,'generationDigest',b.requirements->>'generationDigest',
    'organizationId',b.organization_id,'schoolId',b.school_id,'requirements',b.requirements,'provider',b.provider,'mode',b.provider_mode,
    'status',b.status,'statusReason',b.status_reason,'version',b.version,'providerAccountReference',b.provider_account_reference,
    'providerSubscriptionReference',b.provider_subscription_reference,'providerScheduleReference',b.provider_schedule_reference,
    'requirementsDigest',b.requirements_digest,
    'qualifyingPaidPeriodCount',(SELECT count(*)::integer FROM hon.saas_schedule_paid_periods p WHERE p.binding_id=b.id),
    'unresolvedReconciliation',EXISTS(SELECT 1 FROM hon.saas_schedule_reconciliations r WHERE r.binding_id=b.id),
    -- Billing status only. Access is a separate outcome and is never derived from a binding status.
    'accessDecidedSeparately',true,'checkoutAvailable',false,'billingEnabled',false,
    'createdAt',hon.saas_ts(b.created_at),'boundAt',hon.saas_ts(b.bound_at),'activatedAt',hon.saas_ts(b.activated_at),
    'terminalAt',hon.saas_ts(b.terminal_at))
$function$;

CREATE OR REPLACE FUNCTION hon.guard_saas_schedule_binding_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE subject text; actor record; g hon.saas_subscription_generations%ROWTYPE; expected jsonb;
BEGIN
  SELECT u.external_subject INTO subject FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE p.id=NEW.actor_principal_id;
  SELECT * INTO actor FROM hon.require_saas_school_purchaser(subject,NEW.school_id);
  SELECT * INTO g FROM hon.saas_subscription_generations WHERE id=NEW.generation_id;
  expected:=hon.saas_schedule_requirements(g);
  PERFORM hon.saas_schedule_payment_program();
  IF g.id IS NULL OR actor.principal_id<>NEW.actor_principal_id OR actor.organization_id<>NEW.organization_id OR g.organization_id<>NEW.organization_id
    OR g.school_id<>NEW.school_id OR NEW.requirements IS DISTINCT FROM expected OR NEW.requirements_digest<>hon.saas_hon_os_digest(expected)
    OR NEW.provider IS DISTINCT FROM hon.saas_schedule_program_provider() OR NEW.provider_mode IS DISTINCT FROM hon.saas_schedule_program_mode() OR NEW.status<>'PENDING_PROVIDER_BINDING' OR NEW.status_reason<>'BINDING_REQUESTED'
    OR NEW.version<>1 OR NEW.activated_at IS NOT NULL OR NEW.terminal_at IS NOT NULL OR NEW.policy_version IS NOT NULL
    OR NEW.created_at>clock_timestamp() OR NOT EXISTS(SELECT 1 FROM hon.saas_requests WHERE actor_principal_id=NEW.actor_principal_id
      AND idempotency_key=NEW.idempotency_key AND operation='saas.schedule_binding.start' AND status='IN_PROGRESS')
  THEN RAISE EXCEPTION 'SAAS_SCHEDULE_BINDING_EVIDENCE_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION hon.start_saas_schedule_binding(p_subject text, p_school uuid, p jsonb, p_key uuid, p_request uuid, p_correlation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE actor record; replay jsonb; g hon.saas_subscription_generations%ROWTYPE; b hon.saas_schedule_bindings%ROWTYPE; req jsonb; at timestamptz:=clock_timestamp();
BEGIN
  IF NOT hon.saas_trial_keys(p,ARRAY['confirmation','generationDigest','generationId'])
    OR coalesce(p->>'generationId','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR coalesce(p->>'generationDigest','') !~ '^[0-9a-f]{64}$' OR p->>'confirmation'<>'BIND_TEST_ONLY_SCHEDULE_NO_COLLECTION'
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
  INSERT INTO hon.saas_schedule_bindings(binding_key,generation_id,organization_id,school_id,requirements,requirements_digest,provider,provider_mode,status,status_reason,
    actor_principal_id,idempotency_key,created_at)
  VALUES(gen_random_uuid(),g.id,actor.organization_id,p_school,req,hon.saas_hon_os_digest(req),hon.saas_schedule_program_provider(),hon.saas_schedule_program_mode(),'PENDING_PROVIDER_BINDING','BINDING_REQUESTED',
    actor.principal_id,p_key,at) RETURNING * INTO b;
  RETURN hon.saas_record(actor.principal_id,p_key,'saas.schedule_binding.start','saas.schedule_binding.requested','SCHEDULE_BINDING',b.id,actor.organization_id,NULL,
    hon.saas_schedule_binding_json(b),jsonb_build_object('binding',hon.saas_schedule_binding_json(b)),at);
END $function$;

CREATE OR REPLACE FUNCTION hon.start_saas_schedule_lifetime_switch(p_subject text, p_school uuid, p jsonb, p_key uuid, p_request uuid, p_correlation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE actor record; replay jsonb; g hon.saas_subscription_generations%ROWTYPE; b hon.saas_schedule_bindings%ROWTYPE; fb hon.saas_schedule_bindings%ROWTYPE;
  q hon.saas_schedule_paid_periods%ROWTYPE; sw hon.saas_lifetime_switches%ROWTYPE; src record; cr record; req jsonb; at timestamptz:=clock_timestamp();
  price integer; offer uuid;
BEGIN
  IF NOT hon.saas_trial_keys(p,ARRAY['confirmation','expectedCreditMinor','expectedFromVersion','fromBindingId','generationDigest','generationId'])
    OR coalesce(p->>'generationId','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR coalesce(p->>'fromBindingId','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR coalesce(p->>'generationDigest','') !~ '^[0-9a-f]{64}$'
    OR jsonb_typeof(p->'expectedFromVersion')<>'number' OR coalesce(p->>'expectedFromVersion','') !~ '^[1-9][0-9]{0,8}$'
    OR jsonb_typeof(p->'expectedCreditMinor')<>'number' OR coalesce(p->>'expectedCreditMinor','') !~ '^(0|[1-9][0-9]{0,8})$'
    OR p->>'confirmation'<>'SWITCH_TO_LIFETIME_UNUSED_DAYS_CREDITED_NO_REFUND'
  THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  SELECT * INTO actor FROM hon.require_saas_school_purchaser(p_subject,p_school);
  PERFORM hon.saas_generation_lock_authority(); SELECT * INTO actor FROM hon.require_saas_school_purchaser(p_subject,p_school);
  replay:=hon.saas_claim_request(actor.principal_id,p_key,'saas.schedule_binding.start',
    hon.saas_fingerprint(ARRAY['saas.schedule_binding.start.lifetime_switch',p_school::text,p::text]),p_request,p_correlation);
  IF replay IS NOT NULL THEN
    PERFORM hon.require_saas_school_purchaser(p_subject,p_school);
    IF coalesce(replay->'binding'->>'bindingId','') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT * INTO b FROM hon.saas_schedule_bindings
        WHERE id=(replay->'binding'->>'bindingId')::uuid AND organization_id=actor.organization_id AND school_id=p_school;
      SELECT * INTO sw FROM hon.saas_lifetime_switches WHERE to_binding_id=b.id;
      IF b.id IS NOT NULL AND sw.id IS NOT NULL AND b.status<>'PENDING_PROVIDER_BINDING' THEN
        RETURN jsonb_build_object('binding',hon.saas_schedule_binding_json(b),'lifetimeSwitch',hon.saas_lifetime_switch_json(sw),'replayed',true);
      END IF;
    END IF;
    RETURN replay;
  END IF;
  SELECT * INTO g FROM hon.saas_subscription_generations WHERE id=(p->>'generationId')::uuid AND organization_id=actor.organization_id AND school_id=p_school;
  IF g.id IS NULL THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
  IF g.generation_digest<>p->>'generationDigest' THEN RAISE EXCEPTION 'SAAS_GENERATION_ACCEPTANCE_STALE' USING ERRCODE='40001'; END IF;
  -- Canonical order: organization -> old binding row.
  PERFORM pg_advisory_xact_lock(hashtextextended('saas.organization:'||actor.organization_id::text,0));
  PERFORM hon.saas_schedule_payment_program();
  SELECT * INTO src FROM hon.saas_lifetime_switch_source(actor.organization_id,at);
  IF src.refusal IS NOT NULL OR src.binding_id<>(p->>'fromBindingId')::uuid THEN
    RAISE EXCEPTION 'SAAS_LIFETIME_SWITCH_NOT_AVAILABLE' USING ERRCODE='23514', DETAIL=coalesce(src.refusal,'NO_ACTIVE_PLAN'); END IF;
  SELECT * INTO fb FROM hon.saas_schedule_bindings WHERE id=src.binding_id AND school_id=p_school FOR UPDATE;
  IF fb.id IS NULL THEN RAISE EXCEPTION 'SAAS_LIFETIME_SWITCH_NOT_AVAILABLE' USING ERRCODE='23514', DETAIL='NO_ACTIVE_PLAN'; END IF;
  IF fb.version<>(p->>'expectedFromVersion')::integer THEN RAISE EXCEPTION 'SAAS_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  -- 0717: the old plan must be on the provider the switch is opened on (its schedule is stopped by that same provider).
  -- 0782: and in the same mode (a live switch never stops a test plan, and the reverse).
  IF fb.provider IS DISTINCT FROM hon.saas_schedule_program_provider() OR fb.provider_mode IS DISTINCT FROM hon.saas_schedule_program_mode() THEN
    RAISE EXCEPTION 'SAAS_LIFETIME_SWITCH_NOT_AVAILABLE' USING ERRCODE='23514', DETAIL='PROVIDER_CHANGED'; END IF;
  IF EXISTS(SELECT 1 FROM hon.saas_schedule_bindings WHERE generation_id=g.id) THEN RAISE EXCEPTION 'SAAS_SCHEDULE_BINDING_EXISTS' USING ERRCODE='40001'; END IF;
  req:=hon.saas_schedule_requirements(g);
  offer:=(SELECT o.id FROM hon.saas_offer_set_offers o WHERE o.id::text=req->>'offerId' AND o.billing_interval='ONE_TIME' AND req->>'billingInterval'='ONE_TIME');
  IF offer IS NULL THEN RAISE EXCEPTION 'SAAS_LIFETIME_SWITCH_NOT_AVAILABLE' USING ERRCODE='23514', DETAIL='NOT_A_LIFETIME_OFFER'; END IF;
  IF hon.saas_lifetime_unavailable_reason(offer) IS NOT NULL THEN RAISE EXCEPTION 'SAAS_LIFETIME_SOLD_OUT' USING ERRCODE='23514'; END IF;
  price:=(req->>'lockedPriceMinor')::integer;
  IF price<200 THEN RAISE EXCEPTION 'SAAS_LIFETIME_SWITCH_NOT_AVAILABLE' USING ERRCODE='23514', DETAIL='NOT_A_LIFETIME_OFFER'; END IF;
  SELECT * INTO q FROM hon.saas_schedule_paid_periods WHERE id=src.period_id;
  SELECT * INTO cr FROM hon.saas_lifetime_switch_credit(q.amount_minor,q.covered_starts_at,q.covered_ends_at,at,price);
  -- The school agreed to an exact credit; a new UTC day (or anything else) that changes it asks for a fresh quote.
  IF cr.credit_minor<>(p->>'expectedCreditMinor')::integer THEN RAISE EXCEPTION 'SAAS_LIFETIME_SWITCH_QUOTE_STALE' USING ERRCODE='40001'; END IF;
  INSERT INTO hon.saas_schedule_bindings(binding_key,generation_id,organization_id,school_id,requirements,requirements_digest,provider,provider_mode,status,status_reason,
    actor_principal_id,idempotency_key,created_at,switch_from_binding_id)
  VALUES(gen_random_uuid(),g.id,actor.organization_id,p_school,req,hon.saas_hon_os_digest(req),hon.saas_schedule_program_provider(),hon.saas_schedule_program_mode(),'PENDING_PROVIDER_BINDING','BINDING_REQUESTED',
    actor.principal_id,p_key,at,fb.id) RETURNING * INTO b;
  INSERT INTO hon.saas_lifetime_switches(organization_id,school_id,from_binding_id,to_binding_id,from_paid_period_id,from_period_starts_at,from_period_ends_at,
    from_period_paid_minor,unused_days,period_days,lifetime_price_minor,credit_minor,amount_due_minor,provider_credit_key,quoted_at)
  VALUES(actor.organization_id,p_school,fb.id,b.id,q.id,q.covered_starts_at,q.covered_ends_at,q.amount_minor,cr.unused_days,cr.period_days,price,
    cr.credit_minor,price-cr.credit_minor,gen_random_uuid(),at) RETURNING * INTO sw;
  RETURN hon.saas_record(actor.principal_id,p_key,'saas.schedule_binding.start','saas.schedule_binding.requested','SCHEDULE_BINDING',b.id,actor.organization_id,NULL,
    hon.saas_schedule_binding_json(b),jsonb_build_object('binding',hon.saas_schedule_binding_json(b),'lifetimeSwitch',hon.saas_lifetime_switch_json(sw)),at);
END $function$;

CREATE OR REPLACE FUNCTION hon.record_saas_schedule_binding_reconciliation(p_binding uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE b hon.saas_schedule_bindings%ROWTYPE; org uuid; at timestamptz:=clock_timestamp();
BEGIN
  IF p_binding IS NULL OR NOT hon.saas_trial_keys(p,ARRAY['bindingId','bindingKey','identity','mode','outcome','requirementsDigest'])
    OR p->>'identity' NOT IN ('DETERMINISTIC_FAKE','STRIPE_TEST','STRIPE_LIVE') OR p->>'mode' NOT IN ('TEST','LIVE') OR p->>'outcome' NOT IN ('NOT_FOUND','TERMS_MISMATCH')
    OR p->>'bindingId' IS DISTINCT FROM p_binding::text OR coalesce(p->>'requirementsDigest','') !~ '^[0-9a-f]{64}$'
  THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  PERFORM hon.saas_refuse_context(); PERFORM hon.saas_schedule_binding_program(p->>'mode');
  SELECT organization_id INTO org FROM hon.saas_schedule_bindings WHERE id=p_binding;
  IF org IS NULL THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('saas.organization:'||org::text,0));
  SELECT * INTO b FROM hon.saas_schedule_bindings WHERE id=p_binding FOR UPDATE;
  -- 0717: the observation must come from the provider this binding was opened on.
  IF p->>'identity' IS DISTINCT FROM hon.saas_schedule_provider_identity(b.provider,b.provider_mode) OR p->>'mode' IS DISTINCT FROM b.provider_mode THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  IF b.binding_key::text IS DISTINCT FROM p->>'bindingKey' OR b.requirements_digest IS DISTINCT FROM p->>'requirementsDigest'
  THEN RAISE EXCEPTION 'SAAS_SCHEDULE_BINDING_RECONCILIATION_REQUIRED' USING ERRCODE='23514'; END IF;
  IF b.status<>'PENDING_PROVIDER_BINDING' THEN RETURN jsonb_build_object('binding',hon.saas_schedule_binding_json(b),'replayed',true); END IF;
  b:=hon.saas_schedule_binding_transition(b,CASE WHEN p->>'outcome'='NOT_FOUND' THEN 'VOIDED_PROVIDER_FAILED' ELSE 'NEEDS_REVIEW' END,
    CASE WHEN p->>'outcome'='NOT_FOUND' THEN 'PROVIDER_CONFIRMED_NOT_CREATED' ELSE 'PROVIDER_TERMS_MISMATCH' END,
    'saas.schedule_binding.reconcile',md5('saas.schedule_binding.reconcile:'||b.id::text)::uuid,at);
  RETURN jsonb_build_object('binding',hon.saas_schedule_binding_json(b),'replayed',false);
END $function$;

CREATE OR REPLACE FUNCTION hon.record_saas_schedule_binding_expiry(p_binding uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE b hon.saas_schedule_bindings%ROWTYPE; org uuid; pol hon.saas_billing_lifecycle_policy%ROWTYPE; at timestamptz:=clock_timestamp();
BEGIN
  IF p_binding IS NULL OR NOT hon.saas_trial_keys(p,ARRAY['accountReference','bindingId','identity','mode','outcome','scheduleReference','subscriptionReference'])
    OR p->>'identity' NOT IN ('DETERMINISTIC_FAKE','STRIPE_TEST','STRIPE_LIVE') OR p->>'mode' NOT IN ('TEST','LIVE') OR p->>'outcome'<>'CANCELLED_NOTHING_COLLECTED'
    OR p->>'bindingId' IS DISTINCT FROM p_binding::text
  THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  PERFORM hon.saas_refuse_context(); PERFORM hon.saas_schedule_binding_program(p->>'mode');
  SELECT organization_id INTO org FROM hon.saas_schedule_bindings WHERE id=p_binding;
  IF org IS NULL THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('saas.organization:'||org::text,0));
  SELECT * INTO b FROM hon.saas_schedule_bindings WHERE id=p_binding FOR UPDATE;
  -- 0717: the observation must come from the provider this binding was opened on.
  IF p->>'identity' IS DISTINCT FROM hon.saas_schedule_provider_identity(b.provider,b.provider_mode) OR p->>'mode' IS DISTINCT FROM b.provider_mode THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  IF b.status='EXPIRED_UNPAID' THEN RETURN jsonb_build_object('binding',hon.saas_schedule_binding_json(b),'replayed',true); END IF;
  IF b.status<>'BOUND_TEST_ONLY' OR b.provider_account_reference IS DISTINCT FROM p->>'accountReference'
    OR b.provider_subscription_reference IS DISTINCT FROM p->>'subscriptionReference' OR b.provider_schedule_reference IS DISTINCT FROM p->>'scheduleReference'
  THEN RAISE EXCEPTION 'SAAS_SCHEDULE_BINDING_NOT_EXPIRABLE' USING ERRCODE='23514'; END IF;
  SELECT * INTO pol FROM hon.saas_billing_lifecycle_policy WHERE policy_id=1;
  IF pol.policy_id IS NULL OR pol.unpaid_window_minutes IS NULL THEN RAISE EXCEPTION 'SAAS_BILLING_POLICY_UNAVAILABLE' USING ERRCODE='23514'; END IF;
  IF at < b.created_at + make_interval(mins=>pol.unpaid_window_minutes) THEN RAISE EXCEPTION 'SAAS_SCHEDULE_BINDING_NOT_EXPIRABLE' USING ERRCODE='23514'; END IF;
  -- Money evidence (even a reversal) must never be expired away: any stored non-failure event for this binding blocks.
  IF EXISTS(SELECT 1 FROM hon.saas_schedule_provider_events WHERE binding_id=b.id AND event_type<>'invoice.payment_failed')
  THEN RAISE EXCEPTION 'SAAS_SCHEDULE_BINDING_NOT_EXPIRABLE' USING ERRCODE='23514'; END IF;
  b:=hon.saas_schedule_binding_transition(b,'EXPIRED_UNPAID','UNPAID_WINDOW_ELAPSED','saas.schedule_binding.expire',
    md5('saas.schedule_binding.expire:'||b.id::text)::uuid,at);
  RETURN jsonb_build_object('binding',hon.saas_schedule_binding_json(b),'replayed',false);
END $function$;

CREATE OR REPLACE FUNCTION hon.cancel_saas_schedule_binding(p_subject text, p_school uuid, p_binding uuid, p jsonb, p_key uuid, p_request uuid, p_correlation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE actor record; b hon.saas_schedule_bindings%ROWTYPE; prior jsonb; replay jsonb; at timestamptz:=clock_timestamp();
BEGIN
  IF p_binding IS NULL OR NOT hon.saas_trial_keys(p,ARRAY['accountReference','bindingId','identity','mode','outcome','scheduleReference','subscriptionReference'])
    OR p->>'identity' NOT IN ('DETERMINISTIC_FAKE','STRIPE_TEST','STRIPE_LIVE') OR p->>'mode' NOT IN ('TEST','LIVE') OR p->>'outcome'<>'CANCELLED_NOTHING_COLLECTED'
    OR p->>'bindingId' IS DISTINCT FROM p_binding::text
  THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  SELECT * INTO actor FROM hon.require_saas_school_purchaser(p_subject,p_school);
  replay:=hon.saas_claim_request(actor.principal_id,p_key,'saas.schedule_binding.cancel',
    hon.saas_fingerprint(ARRAY['saas.schedule_binding.cancel',p_school::text,p_binding::text,p::text]),p_request,p_correlation);
  IF replay IS NOT NULL THEN PERFORM hon.require_saas_school_purchaser(p_subject,p_school); RETURN replay; END IF;
  PERFORM hon.saas_schedule_binding_program(p->>'mode');
  PERFORM pg_advisory_xact_lock(hashtextextended('saas.organization:'||actor.organization_id::text,0));
  SELECT * INTO actor FROM hon.require_saas_school_purchaser(p_subject,p_school);
  SELECT * INTO b FROM hon.saas_schedule_bindings WHERE id=p_binding AND organization_id=actor.organization_id AND school_id=p_school FOR UPDATE;
  IF b.id IS NULL THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
  -- 0717: the observation must come from the provider this binding was opened on.
  IF p->>'identity' IS DISTINCT FROM hon.saas_schedule_provider_identity(b.provider,b.provider_mode) OR p->>'mode' IS DISTINCT FROM b.provider_mode THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  IF b.status<>'BOUND_TEST_ONLY' OR b.provider_account_reference IS DISTINCT FROM p->>'accountReference'
    OR b.provider_subscription_reference IS DISTINCT FROM p->>'subscriptionReference' OR b.provider_schedule_reference IS DISTINCT FROM p->>'scheduleReference'
    OR (EXISTS(SELECT 1 FROM hon.saas_schedule_provider_events WHERE binding_id=b.id AND event_type<>'invoice.payment_failed')
      -- Piece 4: money that was only ever held (never counted) and is fully covered by the HQ-verified refund no longer
      -- blocks cancelling, so a school whose payment found no founder spot can sign up again at the standard price.
      AND NOT (NOT EXISTS(SELECT 1 FROM hon.saas_schedule_paid_periods q WHERE q.binding_id=b.id)
        AND hon.saas_paid_review_reviewed_count(b.id)>0
        AND (SELECT count(*) FROM hon.saas_schedule_reconciliations r WHERE r.binding_id=b.id)<=hon.saas_paid_review_reviewed_count(b.id)))
  THEN RAISE EXCEPTION 'SAAS_SCHEDULE_BINDING_NOT_CANCELLABLE' USING ERRCODE='23514'; END IF;
  prior:=hon.saas_schedule_binding_json(b);
  UPDATE hon.saas_schedule_bindings SET status='CANCELLED_BEFORE_PAYMENT',status_reason='PURCHASER_CANCELLED_BEFORE_PAYMENT',
    version=version+1,terminal_at=at WHERE id=b.id AND version=b.version RETURNING * INTO b;
  PERFORM hon.saas_schedule_after_binding_terminal(b.id,at);
  RETURN hon.saas_record(actor.principal_id,p_key,'saas.schedule_binding.cancel','saas.schedule_binding.transitioned','SCHEDULE_BINDING',b.id,
    b.organization_id,prior,hon.saas_schedule_binding_json(b),jsonb_build_object('binding',hon.saas_schedule_binding_json(b),'replayed',false),at);
END $function$;

CREATE OR REPLACE FUNCTION hon.record_saas_schedule_binding_observation(p_binding uuid, p jsonb, p_request uuid, p_correlation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE b hon.saas_schedule_bindings%ROWTYPE; org uuid; replay jsonb; actor uuid:=hon.saas_payment_actor(); at timestamptz:=clock_timestamp();
BEGIN
  IF p_binding IS NULL OR NOT hon.saas_trial_keys(p,ARRAY['accountReference','automaticCalendarTransition','automaticCollectionEnabled','bindingId','bindingKey','identity','mode','outcome','requirementsDigest','scheduleReference','subscriptionReference'])
    OR p->>'identity' NOT IN ('DETERMINISTIC_FAKE','STRIPE_TEST','STRIPE_LIVE') OR p->>'mode' NOT IN ('TEST','LIVE') OR p->>'outcome' NOT IN ('BOUND','ALREADY_BOUND')
    OR p->>'bindingId' IS DISTINCT FROM p_binding::text OR p->>'requirementsDigest' !~ '^[0-9a-f]{64}$'
    OR jsonb_typeof(p->'automaticCalendarTransition')<>'boolean' OR jsonb_typeof(p->'automaticCollectionEnabled')<>'boolean'
  THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  PERFORM hon.saas_refuse_context(); PERFORM hon.saas_schedule_binding_program(p->>'mode');
  SELECT organization_id INTO org FROM hon.saas_schedule_bindings WHERE id=p_binding;
  IF org IS NULL THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('saas.organization:'||org::text,0));
  SELECT * INTO b FROM hon.saas_schedule_bindings WHERE id=p_binding FOR UPDATE;
  -- 0717: identity, reference formats and collection flags are those of the provider this binding was opened on.
  -- The deterministic fake never collects or moves phases by itself. Stripe test mode charges the saved card and moves
  -- schedule phases by the calendar (recurring plans only); access is still granted only from verified paid-period evidence.
  IF p->>'identity' IS DISTINCT FROM hon.saas_schedule_provider_identity(b.provider,b.provider_mode) OR p->>'mode' IS DISTINCT FROM b.provider_mode
    OR NOT hon.saas_schedule_references_valid(b.provider,b.requirements->>'billingInterval',p->>'accountReference',p->>'subscriptionReference',p->>'scheduleReference')
    OR p->'automaticCalendarTransition' IS DISTINCT FROM to_jsonb(b.provider='STRIPE' AND b.requirements->>'billingInterval'<>'ONE_TIME')
    OR p->'automaticCollectionEnabled' IS DISTINCT FROM to_jsonb(b.provider='STRIPE' AND b.requirements->>'billingInterval'<>'ONE_TIME')
  THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  IF b.status IN ('BOUND_TEST_ONLY','ACTIVE') AND b.provider_account_reference=p->>'accountReference' AND b.provider_subscription_reference=p->>'subscriptionReference'
    AND b.provider_schedule_reference=p->>'scheduleReference' AND b.requirements_digest=p->>'requirementsDigest'
  THEN RETURN jsonb_build_object('binding',hon.saas_schedule_binding_json(b),'replayed',true); END IF;
  IF b.status<>'PENDING_PROVIDER_BINDING' OR b.binding_key::text IS DISTINCT FROM p->>'bindingKey' OR b.requirements_digest IS DISTINCT FROM p->>'requirementsDigest'
  THEN RAISE EXCEPTION 'SAAS_SCHEDULE_BINDING_RECONCILIATION_REQUIRED' USING ERRCODE='23514'; END IF;
  replay:=hon.saas_claim_request(actor,b.id,'saas.schedule_binding.observe',hon.saas_fingerprint(ARRAY['saas.schedule_binding.observe',b.id::text,p::text]),p_request,p_correlation);
  IF replay IS NOT NULL THEN RETURN replay; END IF;
  UPDATE hon.saas_schedule_bindings SET status='BOUND_TEST_ONLY',status_reason='BINDING_OBSERVED_TEST_ONLY',version=version+1,
    provider_account_reference=p->>'accountReference',provider_subscription_reference=p->>'subscriptionReference',
    provider_schedule_reference=p->>'scheduleReference',observed_by_principal_id=actor,observation_key=b.id,bound_at=at
    WHERE id=b.id RETURNING * INTO b;
  RETURN hon.saas_record(actor,b.id,'saas.schedule_binding.observe','saas.schedule_binding.observed','SCHEDULE_BINDING',b.id,b.organization_id,NULL,
    hon.saas_schedule_binding_json(b),jsonb_build_object('binding',hon.saas_schedule_binding_json(b)),at);
END $function$;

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
    locked:=(b.requirements->>'lockedPriceMinor')::integer;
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


-- ---------- evidence vocabularies ----------
DO $$ DECLARE def text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conrelid='hon.saas_audit'::regclass AND conname='saas_audit_action_code_check';
  ALTER TABLE hon.saas_audit DROP CONSTRAINT saas_audit_action_code_check;
  EXECUTE 'ALTER TABLE hon.saas_audit ADD CONSTRAINT saas_audit_action_code_check CHECK (('||substring(def FROM 8 FOR length(def)-8)||') OR action_code IN (''saas.payments.live_program''))';
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conrelid='hon.saas_outbox'::regclass AND conname='saas_outbox_event_type_check';
  ALTER TABLE hon.saas_outbox DROP CONSTRAINT saas_outbox_event_type_check;
  EXECUTE 'ALTER TABLE hon.saas_outbox ADD CONSTRAINT saas_outbox_event_type_check CHECK (('||substring(def FROM 8 FOR length(def)-8)||') OR event_type IN (''saas.payments.live_program_changed''))';
END $$;

-- ---------- the HQ owner switch ----------
CREATE FUNCTION hon.set_saas_live_payment_program(p_subject text, p jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid; replay jsonb; prior hon.saas_live_payment_program%ROWTYPE; at timestamptz; snapshot jsonb;
BEGIN
  IF p IS NULL OR NOT hon.saas_trial_keys(p,ARRAY['action','authorizationReference','confirmation','expectedVersion'])
    OR p->>'action' NOT IN ('TURN_ON_LIVE','TURN_OFF') OR jsonb_typeof(p->'expectedVersion')<>'number' OR coalesce(p->>'expectedVersion','') !~ '^[1-9][0-9]{0,8}$'
    OR jsonb_typeof(p->'authorizationReference')<>'string' OR length(p->>'authorizationReference') NOT BETWEEN 1 AND 200
    OR btrim(p->>'authorizationReference')<>p->>'authorizationReference'
    OR p->>'confirmation' IS DISTINCT FROM (CASE WHEN p->>'action'='TURN_ON_LIVE' THEN 'TAKE_REAL_PAYMENTS_LIVE' ELSE 'STOP_NEW_LIVE_SIGNUPS' END)
  THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  actor := hon.require_saas_hq_actor(p_subject, true);
  LOCK TABLE hon.users, hon.principals, hon.hq_operator_grants, hon.family_access_grants IN SHARE MODE;
  actor := hon.require_saas_hq_actor(p_subject, true);
  replay := hon.saas_claim_request(actor, p_key, 'saas.payments.live_program', hon.saas_fingerprint(ARRAY['saas.payments.live_program', p::text]), p_request, p_correlation);
  IF replay IS NOT NULL THEN RETURN replay; END IF;
  SELECT * INTO prior FROM hon.saas_live_payment_program WHERE program_id=1 FOR UPDATE;
  IF prior.version <> (p->>'expectedVersion')::integer THEN RAISE EXCEPTION 'SAAS_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF (p->>'action'='TURN_ON_LIVE') = (prior.status='LIVE') THEN RAISE EXCEPTION 'SAAS_TRANSITION_NOT_ALLOWED' USING ERRCODE='40001'; END IF;
  at := clock_timestamp();
  -- Turning OFF only stops new live sign-ups; live bindings already open keep their mode, evidence and access rules.
  UPDATE hon.saas_live_payment_program SET status=CASE WHEN p->>'action'='TURN_ON_LIVE' THEN 'LIVE' ELSE 'OFF' END,
    authorization_reference=p->>'authorizationReference', version=version+1, changed_by_principal_id=actor, changed_at=at WHERE program_id=1;
  snapshot := hon.saas_live_payment_program_json();
  RETURN hon.saas_record(actor, p_key, 'saas.payments.live_program', 'saas.payments.live_program_changed', 'PAYMENT_PROGRAM',
    '00000000-0000-4000-8000-000000000782'::uuid, NULL, jsonb_build_object('status', prior.status, 'version', prior.version), snapshot,
    jsonb_build_object('program', snapshot), at);
END $$;

-- HQ (owner or billing operator) read of the live switch.
CREATE FUNCTION hon.read_saas_live_payment_program(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
BEGIN
  PERFORM hon.require_saas_hq_actor(p_subject, false);
  RETURN hon.saas_live_payment_program_json();
END $$;

-- School purchaser: which checkout a new subscription would open (OFF when neither program is on). No references, no ids.
CREATE FUNCTION hon.read_saas_school_checkout_mode(p_subject text, p_school uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor record; mode text;
BEGIN
  SELECT * INTO actor FROM hon.require_saas_school_purchaser(p_subject, p_school);
  IF actor.principal_id IS NULL THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  BEGIN PERFORM hon.saas_schedule_payment_program(); mode := hon.saas_schedule_program_mode();
  EXCEPTION WHEN check_violation THEN mode := 'OFF'; END;
  RETURN jsonb_build_object('schoolId',p_school,'mode',mode,'asOf',hon.saas_ts(clock_timestamp()));
END $$;

-- ---------- ACLs ----------
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.saas_live_program_on()','hon.saas_schedule_program_mode()','hon.saas_schedule_provider_identity(text,text)',
    'hon.saas_schedule_binding_program(text)','hon.saas_live_payment_program_json()','hon.guard_saas_live_payment_program()','hon.set_saas_live_payment_program(text,jsonb,uuid,uuid,uuid)',
    'hon.read_saas_live_payment_program(text)','hon.read_saas_school_checkout_mode(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.set_saas_live_payment_program(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_saas_live_payment_program(text) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_saas_school_checkout_mode(text,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
