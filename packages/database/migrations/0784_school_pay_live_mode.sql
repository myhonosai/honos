BEGIN;

-- 0784 (B1 tuition): LIVE mode for school tuition on Stripe Connect (0258/0337/0529/0758-0761), behind the same HQ-owner
-- live payment program as HON OS plans (0783), with its own setting that starts OFF.
--   * hon.saas_live_payment_program gets tuition_status (OFF). Only hon.set_saas_live_payment_program changes it, by a live
--     human HON_HQ_OWNER with the exact confirmation TAKE_REAL_TUITION_LIVE (on) or STOP_LIVE_TUITION (off), the expected
--     version and an authorization reference; audited like the plans switch. Plans and tuition are switched separately.
--   * A new school payment connection opens in the switch's mode: LIVE only on STRIPE_CONNECT (Square stays sandbox and
--     cannot be started while tuition is live). A connection keeps its mode for good (0258 guard). The provider registry
--     is unchanged, so the screens already deployed keep reading it.
--   * NEW charges (staff and the unattended runner) and one-time payments start only on connections in the switch's CURRENT
--     mode. Turning tuition off is therefore an emergency stop for new money: no new live tuition charge starts, and live
--     connections wait until it is on again; test connections start nothing while live. Charges already started keep
--     settling: a provider event and a runner reconcile match an attempt on a connection of the event's own mode.
--   * The API needs its own live tuition switch and live Stripe key (set at deploy with the owner's OK); without it,
--     turning tuition on is refused. HON still takes no fee.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HON live tuition requires a trusted migration owner';
  END IF;
  IF to_regclass('hon.saas_live_payment_program') IS NULL THEN RAISE EXCEPTION 'Apply migration 0783 first'; END IF;
  IF to_regprocedure('hon.record_school_pay_provider_event(jsonb)') IS NULL OR to_regprocedure('hon.begin_school_pay_runner_charge(uuid,text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Apply migrations 0758-0761 first'; END IF;
END $$;

-- ---------- the tuition setting on the live program (starts OFF) ----------
ALTER TABLE hon.saas_live_payment_program ADD COLUMN tuition_status text NOT NULL DEFAULT 'OFF' CHECK (tuition_status IN ('OFF','LIVE'));
ALTER TABLE hon.saas_live_payment_program ADD CONSTRAINT saas_live_payment_program_tuition_authorized
  CHECK ((tuition_status = 'LIVE') <= (authorization_reference IS NOT NULL AND changed_by_principal_id IS NOT NULL));
-- One setting changes per version: plans or tuition, never both, never neither.
CREATE OR REPLACE FUNCTION hon.guard_saas_live_payment_program() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, hon AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR NEW.program_id <> OLD.program_id OR NEW.version <> OLD.version + 1
    OR (NEW.status = OLD.status) = (NEW.tuition_status = OLD.tuition_status)
  THEN RAISE EXCEPTION 'SAAS_LIVE_PROGRAM_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION hon.school_pay_program_mode() RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT CASE WHEN coalesce((SELECT tuition_status = 'LIVE' FROM hon.saas_live_payment_program WHERE program_id = 1), false) THEN 'LIVE' ELSE 'TEST' END
$$;
CREATE OR REPLACE FUNCTION hon.saas_live_payment_program_json() RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object('status',p.status,'tuitionStatus',p.tuition_status,'provider',p.provider,'authorizationReference',p.authorization_reference,
    'version',p.version,'changedAt',hon.saas_ts(p.changed_at),'cardDataStored',false,
    'paidAccessProgram',CASE WHEN hon.saas_access_program_active() THEN 'ACTIVE' ELSE 'INACTIVE' END,
    'openLiveBindings',(SELECT count(*) FROM hon.saas_schedule_bindings b WHERE b.provider_mode='LIVE'
      AND b.status IN ('PENDING_PROVIDER_BINDING','BOUND_TEST_ONLY','ACTIVE','NEEDS_REVIEW')),
    'liveTuitionConnections',(SELECT count(*) FROM hon.school_pay_connections c WHERE c.mode='LIVE' AND c.ended_at IS NULL))
  FROM hon.saas_live_payment_program p WHERE p.program_id = 1
$$;

-- ---------- connections: LIVE only on Stripe Connect ----------
-- The 0258 provider registry keeps live_allowed false (it describes the old test-only build to existing screens); which
-- provider may open LIVE is fixed here and in the start function: Stripe Connect only.
ALTER TABLE hon.school_pay_connections DROP CONSTRAINT school_pay_connections_mode_check;
ALTER TABLE hon.school_pay_connections ADD CONSTRAINT school_pay_connections_mode_check
  CHECK (mode IN ('TEST','LIVE') AND (mode = 'TEST' OR provider_code = 'STRIPE_CONNECT'));

-- ---------- functions: earlier bodies with 'TEST' replaced by the switch's current mode ----------
CREATE OR REPLACE FUNCTION hon.start_school_payment_connection(subject text, p jsonb, key text, request uuid, correlation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; replay jsonb; c hon.school_pay_connections%ROWTYPE; m text;
BEGIN
  -- 0784: the API sends the mode it runs in ("mode"); an older API that does not is still served in the switch's mode.
  IF NOT hon.school_pay_args_ok(subject,NULL,p,key,request,correlation,ARRAY['providerCode'],ARRAY['providerCode','mode'])
    OR jsonb_typeof(p->'providerCode') IS DISTINCT FROM 'string' OR p->>'providerCode' !~ '^[A-Z][A-Z0-9_]{1,39}$'
    OR (p ? 'mode' AND (jsonb_typeof(p->'mode') IS DISTINCT FROM 'string' OR p->>'mode' NOT IN ('TEST','LIVE'))) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  fp:=encode(sha256(convert_to(jsonb_build_object('operation','school_pay.connection.start','input',p)::text,'UTF8')),'hex');
  replay:=hon.school_pay_command_begin(subject,key,fp);
  actor:=hon.require_school_pay_actor(subject,'school_pay.connection.manage');
  IF replay IS NOT NULL THEN RETURN jsonb_build_object('receipt',replay,'replayed',true); END IF;
  -- 0784: a new connection opens in the mode of the HQ owner's tuition switch (LIVE only on a provider allowed live).
  m:=hon.school_pay_program_mode();
  -- An API in the other mode never opens a connection it could not onboard (a test server while tuition is live, or the reverse).
  IF p ? 'mode' AND p->>'mode'<>m THEN RAISE EXCEPTION 'SCHOOL_PAY_MODE_MISMATCH' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.school_pay_providers v WHERE v.code=p->>'providerCode' AND CASE WHEN m='LIVE' THEN v.code='STRIPE_CONNECT' ELSE v.test_supported END) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_PROVIDER_UNAVAILABLE' USING ERRCODE='22023'; END IF;
  LOCK TABLE hon.school_pay_connections IN ROW EXCLUSIVE MODE;
  PERFORM 1 FROM hon.schools s WHERE s.id=school AND s.organization_id=org FOR NO KEY UPDATE;
  IF EXISTS(SELECT 1 FROM hon.school_pay_connections x WHERE x.school_id=school AND x.provider_code=p->>'providerCode' AND x.ended_at IS NULL) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_CONNECTION_EXISTS' USING ERRCODE='40001'; END IF;
  INSERT INTO hon.school_pay_connections(organization_id,school_id,provider_code,mode,started_by_principal_id)
    VALUES(org,school,p->>'providerCode',m,actor) RETURNING * INTO c;
  RETURN jsonb_build_object('receipt',hon.school_pay_command_finish(subject,key,actor,c,'STARTED','school_pay.connection.start',NULL,request,correlation),'replayed',false);
END $function$;

CREATE OR REPLACE FUNCTION hon.begin_school_pay_charge(subject text, selected uuid, p jsonb, key text, request uuid, correlation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE actor uuid; fp text; replay jsonb; c hon.school_pay_autopay_cycles%ROWTYPE; plan hon.school_pay_autopay_plans%ROWTYPE; a hon.school_pay_charge_attempts%ROWTYPE;
  conn uuid; provider text; bad integer; result jsonb; org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id();
BEGIN
  IF NOT hon.school_pay_args_ok(subject,selected,p,key,request,correlation,ARRAY['totalMinor','currency'],ARRAY['totalMinor','currency'])
    OR jsonb_typeof(p->'totalMinor')<>'number' OR (p->'totalMinor')::text !~ '^[1-9][0-9]{0,9}$'
    OR jsonb_typeof(p->'currency')<>'string' OR p->>'currency' !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  fp:=encode(sha256(convert_to(jsonb_build_object('operation','school_pay.charge.begin','cycleId',selected,'input',p)::text,'UTF8')),'hex');
  replay:=hon.school_pay_autopay_begin(subject,'school_pay.autopay.manage',key,fp);
  actor:=hon.require_school_pay_autopay_actor(subject,'school_pay.autopay.manage');
  IF replay IS NOT NULL THEN RETURN jsonb_build_object('receipt',replay,'replayed',true); END IF;
  SELECT * INTO c FROM hon.school_pay_autopay_cycles x WHERE x.id=selected AND x.organization_id=org AND x.school_id=school;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_PAY_CYCLE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM hon.school_pay_lock_payer(c.billing_account_id);
  PERFORM 1 FROM hon.school_pay_autopay_cycles x WHERE x.id=c.id FOR UPDATE;
  IF c.total_minor<>(p->>'totalMinor')::bigint OR c.currency::text<>p->>'currency' THEN RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_AMOUNT_MISMATCH' USING ERRCODE='22023'; END IF;
  SELECT * INTO plan FROM hon.school_pay_autopay_plans x WHERE x.id=c.plan_id FOR SHARE;
  IF plan.state<>'ACTIVE' THEN RAISE EXCEPTION 'SCHOOL_PAY_AUTOPAY_STATE' USING ERRCODE='40001'; END IF;
  PERFORM 1 FROM hon.school_pay_methods m WHERE m.id=plan.method_id FOR SHARE;
  SELECT m.connection_id INTO conn FROM hon.school_pay_methods m WHERE m.id=plan.method_id;
  PERFORM 1 FROM hon.school_pay_connections x WHERE x.id=conn FOR SHARE;
  IF NOT hon.school_pay_autopay_method_usable(plan.method_id,c.billing_account_id) THEN RAISE EXCEPTION 'SCHOOL_PAY_AUTOPAY_METHOD_UNUSABLE' USING ERRCODE='22023'; END IF;
  -- Review P3: charge only under consent text HON knows it showed: the autopay agreement and the saved method's own
  -- card-on-file or bank-debit mandate for its kind. Any other recorded version is treated as an unusable method.
  IF plan.consent_text_version<>'autopay-v1' OR NOT EXISTS(SELECT 1 FROM hon.school_pay_methods m WHERE m.id=plan.method_id
      AND m.consent_text_version=CASE m.kind WHEN 'CARD' THEN 'card-on-file-v1' WHEN 'US_BANK_ACCOUNT' THEN 'ach-mandate-v1' END) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_AUTOPAY_METHOD_UNUSABLE' USING ERRCODE='22023'; END IF;
  SELECT x.provider_code INTO provider FROM hon.school_pay_connections x WHERE x.id=conn AND x.mode=hon.school_pay_program_mode();
  IF provider IS NULL THEN RAISE EXCEPTION 'SCHOOL_PAY_AUTOPAY_METHOD_UNUSABLE' USING ERRCODE='22023'; END IF;
  -- Review P3: a success must always be recordable, so the school time zone that finish needs is checked before sending.
  PERFORM hon.school_pay_school_zone();
  IF EXISTS(SELECT 1 FROM hon.school_pay_charge_attempts x WHERE x.cycle_id=c.id AND x.state<>'FAILED') THEN
    RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_EXISTS' USING ERRCODE='40001'; END IF;
  PERFORM 1 FROM hon.invoices i JOIN hon.school_pay_autopay_cycle_lines l ON l.invoice_id=i.id WHERE l.cycle_id=c.id ORDER BY i.id FOR UPDATE OF i;
  SELECT count(*) INTO bad FROM hon.school_pay_autopay_cycle_lines l JOIN hon.invoices i ON i.id=l.invoice_id
    WHERE l.cycle_id=c.id AND (i.status<>'ISSUED' OR i.total_minor<>l.amount_minor-l.discount_minor OR i.currency<>c.currency
      OR EXISTS(SELECT 1 FROM hon.invoice_payment_records r WHERE r.invoice_id=i.id AND r.voided_at IS NULL));
  IF bad>0 OR (SELECT count(*) FROM hon.school_pay_autopay_cycle_lines l WHERE l.cycle_id=c.id)<>c.line_count THEN
    RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_INVOICES_CHANGED' USING ERRCODE='40001'; END IF;
  INSERT INTO hon.school_pay_charge_attempts(organization_id,school_id,billing_account_id,cycle_id,plan_id,method_id,connection_id,provider_code,amount_minor,currency,created_by_principal_id)
    VALUES(org,school,c.billing_account_id,c.id,plan.id,plan.method_id,conn,provider,c.total_minor,c.currency,actor) RETURNING * INTO a;
  PERFORM hon.school_pay_charge_record(actor,a,'CHARGE_STARTED',NULL,'HUMAN_UI',request,correlation);
  result:=jsonb_build_object('attempt',hon.school_pay_charge_json(a));
  RETURN hon.school_pay_autopay_complete(subject,'school_pay.autopay.manage',key,actor,result);
END $function$;

CREATE OR REPLACE FUNCTION hon.begin_school_pay_runner_charge(selected uuid, kind text, request uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE actor uuid; c hon.school_pay_autopay_cycles%ROWTYPE; plan hon.school_pay_autopay_plans%ROWTYPE; a hon.school_pay_charge_attempts%ROWTYPE;
  conn uuid; provider text; bad integer; tz text; result jsonb; org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id();
BEGIN
  IF selected IS NULL OR request IS NULL OR kind IS NULL OR kind NOT IN ('CHARGE','RETRY') THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  actor:=hon.require_school_pay_runner();
  tz:=hon.school_pay_school_zone();
  SELECT * INTO c FROM hon.school_pay_autopay_cycles x WHERE x.id=selected AND x.organization_id=org AND x.school_id=school;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_PAY_CYCLE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM hon.school_pay_lock_payer(c.billing_account_id);
  PERFORM 1 FROM hon.school_pay_autopay_cycles x WHERE x.id=c.id FOR UPDATE;
  SELECT * INTO plan FROM hon.school_pay_autopay_plans x WHERE x.id=c.plan_id FOR SHARE;
  -- Re-checked under the payer lock: still due for this kind today (staff or another runner may have acted meanwhile).
  IF hon.school_pay_runner_cycle_due(c.id,tz,hon.school_pay_retry_policy_json()) IS DISTINCT FROM kind THEN
    RAISE EXCEPTION 'SCHOOL_PAY_RUNNER_NOT_DUE' USING ERRCODE='40001'; END IF;
  -- From here the 0337 staff checks, unchanged.
  PERFORM 1 FROM hon.school_pay_methods m WHERE m.id=plan.method_id FOR SHARE;
  SELECT m.connection_id INTO conn FROM hon.school_pay_methods m WHERE m.id=plan.method_id;
  PERFORM 1 FROM hon.school_pay_connections x WHERE x.id=conn FOR SHARE;
  IF NOT hon.school_pay_autopay_method_usable(plan.method_id,c.billing_account_id) THEN RAISE EXCEPTION 'SCHOOL_PAY_AUTOPAY_METHOD_UNUSABLE' USING ERRCODE='22023'; END IF;
  IF plan.consent_text_version<>'autopay-v1' OR NOT EXISTS(SELECT 1 FROM hon.school_pay_methods m WHERE m.id=plan.method_id
      AND m.consent_text_version=CASE m.kind WHEN 'CARD' THEN 'card-on-file-v1' WHEN 'US_BANK_ACCOUNT' THEN 'ach-mandate-v1' END) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_AUTOPAY_METHOD_UNUSABLE' USING ERRCODE='22023'; END IF;
  SELECT x.provider_code INTO provider FROM hon.school_pay_connections x WHERE x.id=conn AND x.mode=hon.school_pay_program_mode();
  IF provider IS NULL THEN RAISE EXCEPTION 'SCHOOL_PAY_AUTOPAY_METHOD_UNUSABLE' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM hon.school_pay_charge_attempts x WHERE x.cycle_id=c.id AND x.state<>'FAILED') THEN
    RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_EXISTS' USING ERRCODE='40001'; END IF;
  PERFORM 1 FROM hon.invoices i JOIN hon.school_pay_autopay_cycle_lines l ON l.invoice_id=i.id WHERE l.cycle_id=c.id ORDER BY i.id FOR UPDATE OF i;
  SELECT count(*) INTO bad FROM hon.school_pay_autopay_cycle_lines l JOIN hon.invoices i ON i.id=l.invoice_id
    WHERE l.cycle_id=c.id AND (i.status<>'ISSUED' OR i.total_minor<>l.amount_minor-l.discount_minor OR i.currency<>c.currency
      OR EXISTS(SELECT 1 FROM hon.invoice_payment_records r WHERE r.invoice_id=i.id AND r.voided_at IS NULL));
  IF bad>0 OR (SELECT count(*) FROM hon.school_pay_autopay_cycle_lines l WHERE l.cycle_id=c.id)<>c.line_count THEN
    RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_INVOICES_CHANGED' USING ERRCODE='40001'; END IF;
  INSERT INTO hon.school_pay_charge_attempts(organization_id,school_id,billing_account_id,cycle_id,plan_id,method_id,connection_id,provider_code,amount_minor,currency,created_by_principal_id)
    VALUES(org,school,c.billing_account_id,c.id,plan.id,plan.method_id,conn,provider,c.total_minor,c.currency,actor) RETURNING * INTO a;
  PERFORM hon.school_pay_charge_record(actor,a,'CHARGE_STARTED',NULL,'AUTOPAY_RUNNER',request,a.id);
  result:=hon.school_pay_runner_context(a);
  IF result IS NULL THEN RAISE EXCEPTION 'SCHOOL_PAY_AUTOPAY_METHOD_UNUSABLE' USING ERRCODE='22023'; END IF;
  RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION hon.school_pay_once_connection(organization uuid, school uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
  SELECT c.id FROM hon.school_pay_connections c WHERE c.organization_id=organization AND c.school_id=school AND c.is_default
    AND c.state='CONNECTED_ACTIVE' AND c.mode=hon.school_pay_program_mode() AND c.charges_enabled AND c.provider_account_ref IS NOT NULL
    AND (c.capabilities->>'oneTimeCard')::boolean
$function$;

CREATE OR REPLACE FUNCTION hon.school_pay_provider_attempt(provider text, account text, selected uuid)
 RETURNS hon.school_pay_charge_attempts
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
  SELECT a.* FROM hon.school_pay_charge_attempts a JOIN hon.school_pay_connections c ON c.id=a.connection_id
    AND c.organization_id=a.organization_id AND c.school_id=a.school_id
  WHERE a.id=selected AND a.provider_code=provider AND c.provider_code=provider AND c.provider_account_ref=account
$function$;

CREATE OR REPLACE FUNCTION hon.school_pay_runner_context(a hon.school_pay_charge_attempts)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
  SELECT jsonb_build_object('attempt',hon.school_pay_charge_json(a),'provider',jsonb_build_object('providerCode',c.provider_code,'accountRef',c.provider_account_ref,
      'customerRef',k.provider_customer_ref,'methodRef',m.provider_method_ref,'methodKind',m.kind,'connectionState',c.state,'mode',c.mode))
  FROM hon.school_pay_methods m JOIN hon.school_pay_customers k ON k.id=m.customer_id JOIN hon.school_pay_connections c ON c.id=a.connection_id
  WHERE m.id=a.method_id
$function$;

-- Review P3 (#854): the staff read (begin + "check again") also carries the connection mode, so an API of the other mode
-- never asks the processor about it (see SchoolPayChargeService.observe).
CREATE OR REPLACE FUNCTION hon.read_school_pay_charge_attempt(subject text,selected uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; result jsonb; a hon.school_pay_charge_attempts%ROWTYPE;
BEGIN
  IF selected IS NULL THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  actor:=hon.require_school_pay_autopay_actor(subject,'school_pay.autopay.manage');
  SELECT * INTO a FROM hon.school_pay_charge_attempts x WHERE x.id=selected AND x.organization_id=org AND x.school_id=school;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT jsonb_build_object('attempt',hon.school_pay_charge_json(a),'provider',jsonb_build_object('providerCode',c.provider_code,'accountRef',c.provider_account_ref,
      'customerRef',k.provider_customer_ref,'methodRef',m.provider_method_ref,'methodKind',m.kind,'connectionState',c.state,'mode',c.mode))
    INTO result
    FROM hon.school_pay_methods m JOIN hon.school_pay_customers k ON k.id=m.customer_id JOIN hon.school_pay_connections c ON c.id=a.connection_id
    WHERE m.id=a.method_id;
  IF result IS NULL OR result->'provider'->>'accountRef' IS NULL THEN RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF hon.require_school_pay_autopay_actor(subject,'school_pay.autopay.manage') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_PAY_AUTOPAY_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION hon.record_school_pay_provider_event(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE actor constant uuid:='00000000-0000-4000-8000-000000000339'; e hon.school_pay_provider_events%ROWTYPE; a hon.school_pay_charge_attempts%ROWTYPE;
  obs jsonb:=p->'observation'; event_id text:=p->>'eventId'; outcome text; reason text; before integer; request uuid:=gen_random_uuid(); keys text[];
BEGIN
  IF p IS NULL OR jsonb_typeof(p)<>'object' THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  SELECT array_agg(k ORDER BY k) INTO keys FROM jsonb_object_keys(p) k;
  IF NOT (keys <@ ARRAY['accountRef','attemptId','digest','eventId','eventType','livemode','observation','providerCode','supported']
      AND keys @> ARRAY['accountRef','digest','eventId','eventType','livemode','providerCode','supported'])
    OR p->>'providerCode' IS DISTINCT FROM 'STRIPE_CONNECT' OR jsonb_typeof(p->'livemode') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(p->'supported')<>'boolean'
    OR jsonb_typeof(p->'eventId')<>'string' OR event_id !~ '^evt_[A-Za-z0-9]{1,100}$'
    OR jsonb_typeof(p->'eventType')<>'string' OR p->>'eventType' !~ '^[a-z][a-z_.]{2,79}$'
    OR jsonb_typeof(p->'accountRef')<>'string' OR p->>'accountRef' !~ '^[A-Za-z0-9_-]{3,100}$'
    OR jsonb_typeof(p->'digest')<>'string' OR p->>'digest' !~ '^[0-9a-f]{64}$'
    OR (p ? 'attemptId' AND (jsonb_typeof(p->'attemptId')<>'string' OR p->>'attemptId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
    OR (p ? 'observation' AND (NOT p ? 'attemptId' OR NOT hon.school_pay_charge_outcome_ok(obs)))
    OR (p->'supported'='false'::jsonb AND (p ? 'attemptId' OR p ? 'observation')) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  -- One event at a time: a concurrent redelivery waits, then replays.
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.school_pay_provider_event:'||event_id,0));
  SELECT * INTO e FROM hon.school_pay_provider_events x WHERE x.provider_code='STRIPE_CONNECT' AND x.provider_event_id=event_id;
  IF FOUND THEN
    IF e.body_digest<>p->>'digest' OR e.event_type<>p->>'eventType' OR e.account_ref<>p->>'accountRef' THEN
      RAISE EXCEPTION 'SCHOOL_PAY_PROVIDER_EVENT_CONFLICT' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('event',hon.school_pay_provider_event_json(e),'replayed',true);
  END IF;
  IF p->'supported'='false'::jsonb THEN outcome:='IGNORED'; reason:='UNSUPPORTED_TYPE';
  ELSIF NOT p ? 'attemptId' THEN outcome:='IGNORED'; reason:='NO_ATTEMPT';
  ELSE
    a:=hon.school_pay_provider_attempt('STRIPE_CONNECT',p->>'accountRef',(p->>'attemptId')::uuid);
    -- 0784 (review P2): an event settles an attempt only on a connection of the event's own mode, whatever the switch says
    -- now, so charges already in flight (bank debits, refunds, disputes) keep settling after tuition is turned off.
    IF a.id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hon.school_pay_connections c WHERE c.id=a.connection_id
      AND c.mode=CASE WHEN (p->'livemode')::text='true' THEN 'LIVE' ELSE 'TEST' END) THEN a:=NULL; END IF;
    IF a.id IS NULL THEN outcome:='IGNORED'; reason:='UNMATCHED_ATTEMPT';
    ELSE
      -- The staff path's lock order: the payer, then the attempt.
      PERFORM 1 FROM hon.billing_accounts b WHERE b.id=a.billing_account_id AND b.organization_id=a.organization_id AND b.school_id=a.school_id FOR NO KEY UPDATE;
      SELECT * INTO a FROM hon.school_pay_charge_attempts x WHERE x.id=a.id FOR UPDATE;
      before:=a.version;
      -- Review P3: a FAILED attempt the processor now reports as paid or paying means money HON shows as unpaid. It is
      -- never re-settled (a settled attempt does not change); it is recorded as a CONFLICT for a person to review.
      IF a.state='FAILED' AND obs->>'outcome' IN ('SUCCEEDED','PROCESSING') THEN outcome:='CONFLICT'; reason:='LATE_SUCCESS';
      ELSIF a.state NOT IN ('PENDING','PROCESSING','UNKNOWN') THEN outcome:='NO_CHANGE'; reason:='ALREADY_SETTLED';
      ELSIF obs IS NULL THEN outcome:='NO_CHANGE'; reason:='NOT_FOUND_AT_PROVIDER';
      ELSIF obs->>'outcome'='UNKNOWN' THEN outcome:='NO_CHANGE'; reason:='NOT_FINAL';
      ELSE
        BEGIN
          a:=hon.school_pay_charge_settle(a,obs,actor,'PROVIDER_WEBHOOK',request,a.id);
          IF a.version=before THEN outcome:='NO_CHANGE'; reason:='NOT_FINAL'; ELSE outcome:='APPLIED'; END IF;
        EXCEPTION WHEN OTHERS THEN
          -- Nothing of the settle is kept. Only the known mismatches are recorded for a person; anything else is retried.
          IF SQLERRM='SCHOOL_PAY_CHARGE_INVOICES_CHANGED' THEN reason:='INVOICES_CHANGED';
          ELSIF SQLERRM='SCHOOL_PAY_CHARGE_AMOUNT_MISMATCH' THEN reason:='AMOUNT_MISMATCH';
          ELSIF SQLERRM='SCHOOL_PAY_CHARGE_REF_MISMATCH' THEN reason:='REF_MISMATCH';
          ELSE RAISE; END IF;
          outcome:='CONFLICT';
          SELECT * INTO a FROM hon.school_pay_charge_attempts x WHERE x.id=a.id;
        END;
      END IF;
    END IF;
  END IF;
  INSERT INTO hon.school_pay_provider_events(provider_code,provider_event_id,event_type,account_ref,body_digest,organization_id,school_id,attempt_id,outcome,reason,
      attempt_state,attempt_version)
    VALUES('STRIPE_CONNECT',event_id,p->>'eventType',p->>'accountRef',p->>'digest',a.organization_id,a.school_id,a.id,outcome,reason,a.state,a.version)
    RETURNING * INTO e;
  IF a.id IS NOT NULL THEN
    INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
      VALUES(a.organization_id,a.school_id,actor,'PROVIDER_WEBHOOK','school_pay.provider_event.'||lower(outcome),'SCHOOL_PAY_CHARGE',a.id,NULL,
        hon.school_pay_provider_event_json(e),'SUCCEEDED',request,a.id);
  END IF;
  RETURN jsonb_build_object('event',hon.school_pay_provider_event_json(e),'replayed',false);
END $function$;

-- ---------- the HQ owner switch: plans and tuition, one setting per command ----------
CREATE OR REPLACE FUNCTION hon.set_saas_live_payment_program(p_subject text, p jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid; replay jsonb; prior hon.saas_live_payment_program%ROWTYPE; at timestamptz; snapshot jsonb; tuition boolean; turn_on boolean;
BEGIN
  IF p IS NULL OR NOT hon.saas_trial_keys(p,ARRAY['action','authorizationReference','confirmation','expectedVersion'])
    OR p->>'action' NOT IN ('TURN_ON_LIVE','TURN_OFF','TURN_ON_LIVE_TUITION','TURN_OFF_TUITION') OR jsonb_typeof(p->'expectedVersion')<>'number'
    OR coalesce(p->>'expectedVersion','') !~ '^[1-9][0-9]{0,8}$'
    OR jsonb_typeof(p->'authorizationReference')<>'string' OR length(p->>'authorizationReference') NOT BETWEEN 1 AND 200
    OR btrim(p->>'authorizationReference')<>p->>'authorizationReference'
    OR p->>'confirmation' IS DISTINCT FROM (CASE p->>'action' WHEN 'TURN_ON_LIVE' THEN 'TAKE_REAL_PAYMENTS_LIVE' WHEN 'TURN_OFF' THEN 'STOP_NEW_LIVE_SIGNUPS'
      WHEN 'TURN_ON_LIVE_TUITION' THEN 'TAKE_REAL_TUITION_LIVE' ELSE 'STOP_LIVE_TUITION' END)
  THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  tuition := p->>'action' IN ('TURN_ON_LIVE_TUITION','TURN_OFF_TUITION'); turn_on := p->>'action' IN ('TURN_ON_LIVE','TURN_ON_LIVE_TUITION');
  actor := hon.require_saas_hq_actor(p_subject, true);
  LOCK TABLE hon.users, hon.principals, hon.hq_operator_grants, hon.family_access_grants IN SHARE MODE;
  actor := hon.require_saas_hq_actor(p_subject, true);
  replay := hon.saas_claim_request(actor, p_key, 'saas.payments.live_program', hon.saas_fingerprint(ARRAY['saas.payments.live_program', p::text]), p_request, p_correlation);
  IF replay IS NOT NULL THEN RETURN replay; END IF;
  SELECT * INTO prior FROM hon.saas_live_payment_program WHERE program_id=1 FOR UPDATE;
  IF prior.version <> (p->>'expectedVersion')::integer THEN RAISE EXCEPTION 'SAAS_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF turn_on = ((CASE WHEN tuition THEN prior.tuition_status ELSE prior.status END)='LIVE') THEN
    RAISE EXCEPTION 'SAAS_TRANSITION_NOT_ALLOWED' USING ERRCODE='40001'; END IF;
  at := clock_timestamp();
  -- Plans off: stops new live sign-ups only. Tuition off: stops every live tuition charge until it is on again.
  UPDATE hon.saas_live_payment_program SET
    status=CASE WHEN tuition THEN status WHEN turn_on THEN 'LIVE' ELSE 'OFF' END,
    tuition_status=CASE WHEN NOT tuition THEN tuition_status WHEN turn_on THEN 'LIVE' ELSE 'OFF' END,
    authorization_reference=p->>'authorizationReference', version=version+1, changed_by_principal_id=actor, changed_at=at WHERE program_id=1;
  snapshot := hon.saas_live_payment_program_json();
  RETURN hon.saas_record(actor, p_key, 'saas.payments.live_program', 'saas.payments.live_program_changed', 'PAYMENT_PROGRAM',
    '00000000-0000-4000-8000-000000000782'::uuid, NULL,
    jsonb_build_object('status', prior.status, 'tuitionStatus', prior.tuition_status, 'version', prior.version), snapshot,
    jsonb_build_object('program', snapshot), at);
END $$;

-- ---------- ACLs (replaced functions keep theirs; the new mode helper is private) ----------
DO $$ DECLARE r text; BEGIN
  REVOKE ALL ON FUNCTION hon.school_pay_program_mode() FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.school_pay_program_mode() FROM %I',r); END LOOP;
END $$;

COMMIT;
