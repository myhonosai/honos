BEGIN;

-- B-TUI-2 piece 5c-2 (0760; written in November 2026, renumbered by the coordinator 2026-12-06; owner approved building it, test mode only): the
-- unattended autopay runner. Spec: docs/architecture/TUITION_COLLECTION.md section 19.
--   U1  A fixed code-owned INTEGRATION principal (no user, no role) acts for the runner, with audit source AUTOPAY_RUNNER.
--       Every runner command needs the API's runner context: that principal, principal type INTEGRATION, source
--       AUTOPAY_RUNNER, no human subject, action request or delegation, and an ACTIVE organization and school with an
--       ACTIVE ESSENTIAL, CORE or COMPLETE entitlement. The runner never acts for a person and never widens a person.
--   U2  Work for a school, on its own school-local day: PREPARE today's cycle for an ACTIVE plan on a usable method whose
--       payer has lines due (the 0322 rules: sibling discount, next periods, no line billed twice, no free line);
--       CHARGE a prepared cycle with no attempt whose day has come (and is at most 30 days old); RETRY a cycle whose
--       latest attempt FAILED when the 0759 policy says RETRY_SCHEDULED and that day has come (never for a payer-action
--       failure, used-up retries, a paused plan, an unusable method or a CONFLICT provider event); RECONCILE an attempt
--       still PENDING or UNKNOWN after 15 minutes, or PROCESSING after a day, from the processor's own record.
--   U3  A charge uses the 0337 path: the same checks as the staff command (ACTIVE plan, usable method under known consent,
--       TEST connection, school time zone, unchanged ISSUED invoices, at most one live attempt per cycle), the processor
--       called by the API between begin and finish with the attempt's idempotency key, and the shared settle function.
--       Each command re-checks that its work is still due after taking the payer lock, so two runners or a runner and
--       staff never start two attempts or prepare one period twice.
--   U4  Only TEST connections can be charged (0337), so nothing here can move live money. HON takes no fee. The runner
--       is off unless the API is configured to run it.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'School autopay runner requires a trusted migration owner';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication))
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='hon_runtime')) THEN
    RAISE EXCEPTION 'School autopay runner requires a restricted runtime';
  END IF;
  IF to_regprocedure('hon.school_pay_charge_settle(hon.school_pay_charge_attempts,jsonb,uuid,text,uuid,uuid)') IS NULL
    OR to_regprocedure('hon.school_pay_charge_record(uuid,hon.school_pay_charge_attempts,text,jsonb,text,uuid,uuid)') IS NULL
    OR to_regprocedure('hon.school_pay_lock_charge(uuid,integer)') IS NULL
    OR to_regprocedure('hon.school_pay_cycle_retry(uuid,jsonb,text)') IS NULL OR to_regprocedure('hon.school_pay_retry_policy_json()') IS NULL
    OR to_regprocedure('hon.school_pay_autopay_due(uuid,date,text,hon.school_pay_discount_rules)') IS NULL
    OR to_regprocedure('hon.school_pay_series_anchor(timestamptz,timestamptz,timestamptz,text,text)') IS NULL THEN
    RAISE EXCEPTION 'School autopay runner requires 0322, 0337, 0758 and 0759';
  END IF;
END $$;

-- U1: the code-owned actor for the runner. No user, role, HQ, family or delegated authority belongs to it.
INSERT INTO hon.principals (id,principal_type,user_id,display_name,is_active)
  VALUES ('00000000-0000-4000-8000-000000000345','INTEGRATION',NULL,'HON school autopay runner',true);

-- U1: the runner context, or a refusal. Returns the runner actor.
CREATE FUNCTION hon.require_school_pay_runner() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor constant uuid:='00000000-0000-4000-8000-000000000345'; org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id();
BEGIN
  IF org IS NULL OR school IS NULL
    OR nullif(current_setting('app.hon_principal_id',true),'')::uuid IS DISTINCT FROM actor
    OR current_setting('app.hon_principal_type',true) IS DISTINCT FROM 'INTEGRATION'
    OR current_setting('app.hon_source',true) IS DISTINCT FROM 'AUTOPAY_RUNNER'
    OR nullif(current_setting('app.hon_external_subject',true),'') IS NOT NULL
    OR nullif(current_setting('app.hon_action_request_id',true),'') IS NOT NULL
    OR nullif(current_setting('app.hon_delegated_by_principal_id',true),'') IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM hon.principals p WHERE p.id=actor AND p.principal_type='INTEGRATION' AND p.user_id IS NULL AND p.is_active)
    OR EXISTS(SELECT 1 FROM hon.principal_role_grants g WHERE g.principal_id=actor)
    OR NOT hon.school_pay_runner_school_ok(org,school) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_RUNNER_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;

-- U1: a school the runner may work for.
CREATE FUNCTION hon.school_pay_runner_school_ok(org uuid,school uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT EXISTS(SELECT 1 FROM hon.organizations o WHERE o.id=org AND o.status='ACTIVE')
    AND EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=school AND s.organization_id=org AND s.status='ACTIVE')
    AND EXISTS(SELECT 1 FROM hon.organization_entitlements e WHERE e.organization_id=org AND e.status='ACTIVE'
      AND e.tier IN ('ESSENTIAL','CORE','COMPLETE') AND e.effective_from<=clock_timestamp() AND (e.effective_until IS NULL OR e.effective_until>clock_timestamp()))
$$;

-- U2: why a cycle is due for the runner today (CHARGE or RETRY), or NULL. Current school only.
CREATE FUNCTION hon.school_pay_runner_cycle_due(cycle uuid,tz text,policy jsonb) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c hon.school_pay_autopay_cycles%ROWTYPE; today date:=(clock_timestamp() AT TIME ZONE tz)::date; retry jsonb;
BEGIN
  SELECT * INTO c FROM hon.school_pay_autopay_cycles x WHERE x.id=cycle AND x.organization_id=hon.current_organization_id() AND x.school_id=hon.current_school_id();
  IF c.id IS NULL OR c.cycle_date>today OR c.cycle_date<today-30 THEN RETURN NULL; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.school_pay_autopay_plans p WHERE p.id=c.plan_id AND p.state='ACTIVE') THEN RETURN NULL; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.school_pay_charge_attempts a WHERE a.cycle_id=c.id) THEN RETURN 'CHARGE'; END IF;
  retry:=hon.school_pay_cycle_retry(c.id,policy,tz);
  IF retry->>'reason'='RETRY_SCHEDULED' AND (retry->>'nextRetryOn')::date<=today THEN RETURN 'RETRY'; END IF;
  RETURN NULL;
END $$;

-- U2: the schools that may have runner work (an ACTIVE plan or an open attempt), in id order after a cursor. No tenant
-- settings: the API then works each school inside its own runner context. No DML.
CREATE FUNCTION hon.read_school_pay_runner_schools(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE after uuid; lim integer;
BEGIN
  IF p IS NULL OR jsonb_typeof(p)<>'object' OR NOT (SELECT coalesce(array_agg(k ORDER BY k),'{}') FROM jsonb_object_keys(p) k) <@ ARRAY['after','limit']
    OR NOT p ? 'limit' OR jsonb_typeof(p->'limit')<>'number' OR (p->'limit')::text !~ '^([1-9]|[1-9][0-9]|100)$'
    OR (p ? 'after' AND (jsonb_typeof(p->'after')<>'string' OR p->>'after' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
    OR nullif(current_setting('app.hon_organization_id',true),'') IS NOT NULL OR nullif(current_setting('app.hon_school_id',true),'') IS NOT NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  -- Only the runner may list the schools it works (the same principal checks as require_school_pay_runner, no tenant).
  IF nullif(current_setting('app.hon_principal_id',true),'') IS DISTINCT FROM '00000000-0000-4000-8000-000000000345'
    OR current_setting('app.hon_principal_type',true) IS DISTINCT FROM 'INTEGRATION'
    OR current_setting('app.hon_source',true) IS DISTINCT FROM 'AUTOPAY_RUNNER'
    OR nullif(current_setting('app.hon_external_subject',true),'') IS NOT NULL
    OR nullif(current_setting('app.hon_action_request_id',true),'') IS NOT NULL
    OR nullif(current_setting('app.hon_delegated_by_principal_id',true),'') IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM hon.principals x WHERE x.id='00000000-0000-4000-8000-000000000345' AND x.principal_type='INTEGRATION' AND x.user_id IS NULL AND x.is_active)
    OR EXISTS(SELECT 1 FROM hon.principal_role_grants g WHERE g.principal_id='00000000-0000-4000-8000-000000000345') THEN
    RAISE EXCEPTION 'SCHOOL_PAY_RUNNER_FORBIDDEN' USING ERRCODE='42501'; END IF;
  after:=(p->>'after')::uuid; lim:=(p->>'limit')::integer;
  RETURN jsonb_build_object('schools',coalesce((SELECT jsonb_agg(jsonb_build_object('organizationId',w.organization_id,'schoolId',w.school_id) ORDER BY w.school_id) FROM (
    SELECT s.organization_id,s.id AS school_id FROM hon.schools s
    WHERE (after IS NULL OR s.id>after) AND hon.school_pay_runner_school_ok(s.organization_id,s.id)
      AND (EXISTS(SELECT 1 FROM hon.school_pay_autopay_plans a WHERE a.organization_id=s.organization_id AND a.school_id=s.id AND a.state='ACTIVE')
        OR EXISTS(SELECT 1 FROM hon.school_pay_charge_attempts x WHERE x.organization_id=s.organization_id AND x.school_id=s.id AND x.state IN ('PENDING','PROCESSING','UNKNOWN')))
    ORDER BY s.id LIMIT lim) w),'[]'::jsonb));
END $$;

-- U2: the current school's runner work for its today, at most 50 items. No DML.
CREATE FUNCTION hon.read_school_pay_runner_work() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); tz text; today date; rule hon.school_pay_discount_rules%ROWTYPE; policy jsonb;
BEGIN
  PERFORM hon.require_school_pay_runner();
  tz:=hon.school_pay_school_zone(); today:=(clock_timestamp() AT TIME ZONE tz)::date;
  rule:=hon.school_pay_current_discount_rule(); policy:=hon.school_pay_retry_policy_json();
  RETURN jsonb_build_object('schoolToday',to_char(today,'YYYY-MM-DD'),'items',coalesce((SELECT jsonb_agg(w.item ORDER BY w.ord,w.at,w.id) FROM (
    SELECT * FROM (
      SELECT 1 AS ord,a.created_at AS at,a.id,jsonb_build_object('kind','RECONCILE','attemptId',a.id) AS item
      FROM hon.school_pay_charge_attempts a WHERE a.organization_id=org AND a.school_id=school
        AND ((a.state IN ('PENDING','UNKNOWN') AND a.updated_at<clock_timestamp()-interval '15 minutes')
          OR (a.state='PROCESSING' AND a.updated_at<clock_timestamp()-interval '1 day'))
      UNION ALL
      SELECT 2,c.created_at,c.id,jsonb_build_object('kind',d.kind,'cycleId',c.id,'providerCode',(SELECT k.provider_code FROM hon.school_pay_autopay_plans pl
          JOIN hon.school_pay_methods m ON m.id=pl.method_id JOIN hon.school_pay_connections k ON k.id=m.connection_id WHERE pl.id=c.plan_id))
      FROM hon.school_pay_autopay_cycles c CROSS JOIN LATERAL (SELECT hon.school_pay_runner_cycle_due(c.id,tz,policy) AS kind) d
      WHERE c.organization_id=org AND c.school_id=school AND c.cycle_date BETWEEN today-30 AND today AND d.kind IS NOT NULL
      UNION ALL
      SELECT 3,p.created_at,p.id,jsonb_build_object('kind','PREPARE','planId',p.id,'providerCode',(SELECT k.provider_code FROM hon.school_pay_methods m
          JOIN hon.school_pay_connections k ON k.id=m.connection_id WHERE m.id=p.method_id))
      FROM hon.school_pay_autopay_plans p WHERE p.organization_id=org AND p.school_id=school AND p.state='ACTIVE'
        AND hon.school_pay_autopay_method_usable(p.method_id,p.billing_account_id)
        AND EXISTS(SELECT 1 FROM hon.school_pay_autopay_due(p.billing_account_id,today,tz,rule))
    ) x ORDER BY x.ord,x.at,x.id LIMIT 50) w),'[]'::jsonb));
END $$;

-- U2: prepare today's cycle for one ACTIVE plan (the 0322 preparation, by the runner, for the school's today only).
CREATE FUNCTION hon.prepare_school_pay_runner_cycle(selected uuid,request uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; a hon.school_pay_autopay_plans%ROWTYPE; c hon.school_pay_autopay_cycles%ROWTYPE; rule hon.school_pay_discount_rules%ROWTYPE;
  tz text; day date; due_at timestamptz; currency text; line record; invoice uuid; prev record; anchor timestamptz; n integer:=0; sub bigint:=0; disc bigint:=0;
  payer uuid; org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id();
BEGIN
  IF selected IS NULL OR request IS NULL THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  actor:=hon.require_school_pay_runner();
  tz:=hon.school_pay_school_zone(); day:=(clock_timestamp() AT TIME ZONE tz)::date;
  SELECT x.billing_account_id INTO payer FROM hon.school_pay_autopay_plans x WHERE x.id=selected AND x.organization_id=org AND x.school_id=school;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_PAY_AUTOPAY_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM hon.school_pay_lock_payer(payer);
  SELECT * INTO a FROM hon.school_pay_autopay_plans x WHERE x.id=selected FOR UPDATE;
  IF a.state<>'ACTIVE' THEN RAISE EXCEPTION 'SCHOOL_PAY_RUNNER_NOT_DUE' USING ERRCODE='40001'; END IF;
  PERFORM 1 FROM hon.school_pay_methods m WHERE m.id=a.method_id FOR SHARE;
  IF NOT hon.school_pay_autopay_method_usable(a.method_id,a.billing_account_id) THEN RAISE EXCEPTION 'SCHOOL_PAY_RUNNER_NOT_DUE' USING ERRCODE='40001'; END IF;
  -- The same holds as the staff preparation (0322): the school, the payer's memberships and their schedules.
  PERFORM 1 FROM hon.schools s WHERE s.id=school AND s.organization_id=org FOR SHARE;
  rule:=hon.school_pay_current_discount_rule();
  PERFORM 1 FROM hon.memberships m WHERE m.billing_account_id=a.billing_account_id AND m.organization_id=org AND m.school_id=school ORDER BY m.id FOR SHARE;
  PERFORM 1 FROM hon.membership_payment_schedules s JOIN hon.memberships m ON m.id=s.membership_id
    WHERE m.billing_account_id=a.billing_account_id AND s.organization_id=org AND s.school_id=school ORDER BY s.id FOR UPDATE OF s;
  SELECT b.currency::text INTO currency FROM hon.billing_accounts b WHERE b.id=a.billing_account_id;
  due_at:=hon.membership_local_day_start(day+1,tz)-interval '1 second';
  SELECT count(*),coalesce(sum(d.amount_minor),0),coalesce(sum(d.discount_minor),0) INTO n,sub,disc FROM hon.school_pay_autopay_due(a.billing_account_id,day,tz,rule) d;
  -- Re-checked under the locks: staff or another runner may have prepared it meanwhile.
  IF n=0 THEN RAISE EXCEPTION 'SCHOOL_PAY_RUNNER_NOT_DUE' USING ERRCODE='40001'; END IF;
  IF n>50 THEN RAISE EXCEPTION 'SCHOOL_PAY_AUTOPAY_TOO_MANY_LINES' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM hon.school_pay_autopay_due(a.billing_account_id,day,tz,rule) d WHERE d.amount_minor-d.discount_minor<=0) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_AUTOPAY_ZERO_LINE' USING ERRCODE='22023'; END IF;
  INSERT INTO hon.school_pay_autopay_cycles(organization_id,school_id,billing_account_id,plan_id,method_id,cycle_date,currency,subtotal_minor,discount_minor,total_minor,
    discount_rule_version,line_count,created_by_principal_id)
    VALUES(org,school,a.billing_account_id,a.id,a.method_id,day,currency,sub,disc,sub-disc,
      CASE WHEN rule.id IS NULL OR rule.kind='NONE' THEN NULL ELSE rule.version END,n,actor) RETURNING * INTO c;
  FOR line IN SELECT d.*,m.term_ends_at FROM hon.school_pay_autopay_due(a.billing_account_id,day,tz,rule) d JOIN hon.memberships m ON m.id=d.membership_id LOOP
    INSERT INTO hon.invoices(organization_id,school_id,billing_account_id,membership_id,status,currency,subtotal_minor,discount_minor,total_minor,due_at)
      VALUES(org,school,a.billing_account_id,line.membership_id,'ISSUED',currency,line.amount_minor,line.discount_minor,line.amount_minor-line.discount_minor,due_at)
      RETURNING id INTO invoice;
    SELECT x.period_at,x.series_anchor_at INTO prev FROM hon.school_pay_autopay_cycle_lines x
      WHERE x.schedule_id=line.schedule_id AND x.period_at<line.period_at ORDER BY x.period_at DESC LIMIT 1;
    anchor:=hon.school_pay_series_anchor(prev.period_at,prev.series_anchor_at,line.period_at,line.frequency,tz);
    INSERT INTO hon.school_pay_autopay_cycle_lines(organization_id,school_id,cycle_id,membership_id,schedule_id,period_at,series_anchor_at,student_rank,amount_minor,discount_minor,invoice_id)
      VALUES(org,school,c.id,line.membership_id,line.schedule_id,line.period_at,anchor,line.student_rank,line.amount_minor,line.discount_minor,invoice);
    UPDATE hon.membership_payment_schedules SET next_charge_at=hon.school_pay_next_period(line.period_at,line.frequency,tz,line.term_ends_at,anchor),updated_at=clock_timestamp()
      WHERE id=line.schedule_id;
    INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
      VALUES(org,school,actor,'AUTOPAY_RUNNER','school_pay.autopay.invoice','INVOICE',invoice,NULL,
        jsonb_build_object('invoiceId',invoice,'cycleId',c.id,'membershipId',line.membership_id,'status','ISSUED','currency',currency,'subtotalMinor',line.amount_minor,
          'discountMinor',line.discount_minor,'totalMinor',line.amount_minor-line.discount_minor,'dueAt',hon.school_pay_instant(due_at)),'SUCCEEDED',request,c.id);
  END LOOP;
  INSERT INTO hon.school_pay_autopay_events(organization_id,school_id,billing_account_id,entity_type,entity_id,entity_version,kind,snapshot,actor_principal_id)
    VALUES(org,school,a.billing_account_id,'CYCLE',c.id,1,'CYCLE_PREPARED',hon.school_pay_autopay_cycle_json(c),actor);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'AUTOPAY_RUNNER','school_pay.autopay.cycle','SCHOOL_PAY_AUTOPAY_CYCLE',c.id,NULL,hon.school_pay_autopay_cycle_json(c),'SUCCEEDED',request,c.id);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'school_pay.autopay.cycle_prepared',1,'SCHOOL_PAY_AUTOPAY_CYCLE',c.id,1,c.id,request,hon.school_pay_autopay_cycle_json(c));
  RETURN jsonb_build_object('cycle',hon.school_pay_autopay_cycle_json(c));
END $$;

-- The attempt with the provider references the API needs to call the processor. Never forwarded to a browser.
CREATE FUNCTION hon.school_pay_runner_context(a hon.school_pay_charge_attempts) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('attempt',hon.school_pay_charge_json(a),'provider',jsonb_build_object('providerCode',c.provider_code,'accountRef',c.provider_account_ref,
      'customerRef',k.provider_customer_ref,'methodRef',m.provider_method_ref,'methodKind',m.kind,'connectionState',c.state))
  FROM hon.school_pay_methods m JOIN hon.school_pay_customers k ON k.id=m.customer_id JOIN hon.school_pay_connections c ON c.id=a.connection_id
  WHERE m.id=a.method_id AND c.mode='TEST'
$$;

-- U3: start one charge attempt for a cycle the runner found due (CHARGE or RETRY), with the 0337 checks. Nothing is sent
-- to the processor here.
CREATE FUNCTION hon.begin_school_pay_runner_charge(selected uuid,kind text,request uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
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
  SELECT x.provider_code INTO provider FROM hon.school_pay_connections x WHERE x.id=conn AND x.mode='TEST';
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
END $$;

-- U2: one open attempt of the current school with its provider references, for reconcile. No DML.
CREATE FUNCTION hon.read_school_pay_runner_attempt(selected uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE a hon.school_pay_charge_attempts%ROWTYPE; result jsonb;
BEGIN
  IF selected IS NULL THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  PERFORM hon.require_school_pay_runner();
  SELECT * INTO a FROM hon.school_pay_charge_attempts x WHERE x.id=selected AND x.organization_id=hon.current_organization_id() AND x.school_id=hon.current_school_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  result:=hon.school_pay_runner_context(a);
  IF result IS NULL THEN RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;

-- U3: record the processor's answer for an open attempt (after the runner's charge call or its reconcile lookup), with
-- the shared 0337 settle function.
CREATE FUNCTION hon.finish_school_pay_runner_charge(selected uuid,p jsonb,request uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; a hon.school_pay_charge_attempts%ROWTYPE;
BEGIN
  IF selected IS NULL OR request IS NULL OR p IS NULL OR jsonb_typeof(p)<>'object' OR NOT p ? 'expectedVersion'
    OR jsonb_typeof(p->'expectedVersion')<>'number' OR (p->'expectedVersion')::text !~ '^[1-9][0-9]{0,8}$'
    OR NOT (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) <@ ARRAY['amountMinor','chargeRef','currency','expectedVersion','failureClass','outcome']
    OR NOT hon.school_pay_charge_outcome_ok(p - 'expectedVersion') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  actor:=hon.require_school_pay_runner();
  a:=hon.school_pay_lock_charge(selected,(p->>'expectedVersion')::integer);
  a:=hon.school_pay_charge_settle(a,p - 'expectedVersion',actor,'AUTOPAY_RUNNER',request,a.id);
  RETURN jsonb_build_object('attempt',hon.school_pay_charge_json(a));
END $$;

COMMENT ON FUNCTION hon.read_school_pay_runner_schools(jsonb) IS
'Autopay runner read (runner principal, no tenant settings): ACTIVE, entitled schools that have an ACTIVE autopay plan or an open charge attempt, in id order. No DML.';
COMMENT ON FUNCTION hon.read_school_pay_runner_work() IS
'Autopay runner read in the runner context: the current school''s reconcile, charge, retry and prepare work for its today (at most 50). No DML.';
COMMENT ON FUNCTION hon.prepare_school_pay_runner_cycle(uuid,uuid) IS
'Autopay runner command: prepare today''s cycle for one ACTIVE plan with the 0322 rules. No charge.';
COMMENT ON FUNCTION hon.begin_school_pay_runner_charge(uuid,text,uuid) IS
'Autopay runner command: start one charge attempt (CHARGE or RETRY) for a due cycle with the 0337 checks; returns the provider references for the API. TEST connections only.';
COMMENT ON FUNCTION hon.read_school_pay_runner_attempt(uuid) IS
'Autopay runner read: one attempt with its provider references for reconcile. Never forwarded to a browser. No DML.';
COMMENT ON FUNCTION hon.finish_school_pay_runner_charge(uuid,jsonb,uuid) IS
'Autopay runner command: record the processor''s answer for an open attempt with the shared 0337 settle function.';

DO $$ DECLARE r text;
  private_fns text:='hon.require_school_pay_runner(),hon.school_pay_runner_school_ok(uuid,uuid),hon.school_pay_runner_cycle_due(uuid,text,jsonb),
    hon.school_pay_runner_context(hon.school_pay_charge_attempts)';
  entry_fns text:='hon.read_school_pay_runner_schools(jsonb),hon.read_school_pay_runner_work(),hon.prepare_school_pay_runner_cycle(uuid,uuid),
    hon.begin_school_pay_runner_charge(uuid,text,uuid),hon.read_school_pay_runner_attempt(uuid),hon.finish_school_pay_runner_charge(uuid,jsonb,uuid)';
BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION %s,%s FROM PUBLIC',private_fns,entry_fns);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s,%s FROM %I',private_fns,entry_fns,r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',entry_fns);
  END IF;
END $$;

COMMIT;
