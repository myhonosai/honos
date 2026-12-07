BEGIN;

-- B-TUI-2 piece 5c-1 (0759; written in November 2026, renumbered by the coordinator 2026-12-06): the school's retry policy for failed autopay charges
-- and the failed-payments list (TEST mode only; HON takes no fee). Spec: docs/architecture/TUITION_COLLECTION.md section 18.
--   R1  Each school keeps append-only retry policy versions (school_pay.autopay.manage): 0, 1 or 2 retries, each a number of
--       days (1-14) after the previous failure. With no version set, the default is two retries: 3 days after the first
--       failure, then 4 more (day 3 and day 7), then stop.
--   R2  Only DECLINED, INSUFFICIENT_FUNDS, NOT_SENT and OTHER are retried. AUTHENTICATION_REQUIRED and EXPIRED_CARD need
--       the payer, so they are never retried automatically. Every FAILED attempt counts, NOT_SENT and staff re-charges
--       included, so retries only ever stop earlier. A cycle with a CONFLICT provider event (0758) is held for review.
--   R3  Retry state is derived from the cycle's attempts, never stored twice: the next retry day is the last failure's
--       school-local day plus the policy's gap, when the policy allows another, the plan is ACTIVE and its method usable.
--       Nothing here charges: the unattended runner that acts on it is a later piece and needs the owner's approval.
--   R4  The failed-payments list (school_pay.autopay.manage or school_pay.read) shows cycles whose latest attempt FAILED
--       with the payer, amount, failure class, attempts made and the next retry day or why there is none, plus provider
--       events recorded as CONFLICT (0758) for a person to review. No provider reference reaches the browser.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'School pay retry policy requires a trusted migration owner';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication))
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='hon_runtime')) THEN
    RAISE EXCEPTION 'School pay retry policy requires a restricted runtime';
  END IF;
  IF to_regclass('hon.school_pay_charge_attempts') IS NULL OR to_regclass('hon.school_pay_provider_events') IS NULL
    OR to_regprocedure('hon.school_pay_autopay_begin(text,text,text,text)') IS NULL
    OR to_regprocedure('hon.school_pay_autopay_complete(text,text,text,uuid,jsonb)') IS NULL
    OR to_regprocedure('hon.require_school_pay_autopay_reader(text,text[])') IS NULL
    OR to_regprocedure('hon.school_pay_autopay_method_usable(uuid,uuid)') IS NULL OR to_regprocedure('hon.school_pay_school_zone()') IS NULL
    OR to_regprocedure('hon.school_pay_instant(timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'School pay retry policy requires 0322, 0337 and 0758';
  END IF;
END $$;

-- R1: append-only retry policy versions per school.
CREATE TABLE hon.school_pay_retry_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  version integer NOT NULL CHECK (version>=1),
  retry_count integer NOT NULL CHECK (retry_count BETWEEN 0 AND 2),
  first_gap_days integer CHECK (first_gap_days BETWEEN 1 AND 14),
  second_gap_days integer CHECK (second_gap_days BETWEEN 1 AND 14),
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((retry_count>=1)=(first_gap_days IS NOT NULL) AND (retry_count=2)=(second_gap_days IS NOT NULL)),
  UNIQUE (organization_id,school_id,version),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT
);
ALTER TABLE hon.school_pay_retry_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_pay_retry_policies FORCE ROW LEVEL SECURITY;
CREATE TRIGGER school_pay_retry_policies_immutable BEFORE UPDATE OR DELETE ON hon.school_pay_retry_policies
  FOR EACH ROW EXECUTE FUNCTION hon.guard_membership_activation_evidence();
CREATE TRIGGER school_pay_retry_policies_no_truncate BEFORE TRUNCATE ON hon.school_pay_retry_policies
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_membership_activation_evidence();

-- The policy in force: the current school's latest version, or the built-in default (version 0).
CREATE FUNCTION hon.school_pay_retry_policy_json() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT coalesce((SELECT jsonb_build_object('version',r.version,'retryCount',r.retry_count,'gapDays',
      to_jsonb(array_remove(ARRAY[r.first_gap_days,r.second_gap_days],NULL)),'isDefault',false,'createdAt',hon.school_pay_instant(r.created_at))
    FROM hon.school_pay_retry_policies r WHERE r.organization_id=hon.current_organization_id() AND r.school_id=hon.current_school_id()
    ORDER BY r.version DESC LIMIT 1),
    jsonb_build_object('version',0,'retryCount',2,'gapDays',jsonb_build_array(3,4),'isDefault',true,'createdAt',NULL))
$$;

-- R2/R3: one cycle's retry state under a policy, in school-local days. Read-only.
CREATE FUNCTION hon.school_pay_cycle_retry(cycle uuid,policy jsonb,tz text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c hon.school_pay_autopay_cycles%ROWTYPE; plan hon.school_pay_autopay_plans%ROWTYPE; failures integer; last hon.school_pay_charge_attempts%ROWTYPE;
  retries integer; gap integer; next_day date; reason text;
BEGIN
  SELECT * INTO c FROM hon.school_pay_autopay_cycles x WHERE x.id=cycle;
  SELECT count(*) INTO failures FROM hon.school_pay_charge_attempts a WHERE a.cycle_id=cycle AND a.state='FAILED';
  SELECT * INTO last FROM hon.school_pay_charge_attempts a WHERE a.cycle_id=cycle ORDER BY a.created_at DESC,a.id DESC LIMIT 1;
  SELECT * INTO plan FROM hon.school_pay_autopay_plans p WHERE p.id=c.plan_id;
  retries:=(policy->>'retryCount')::integer;
  IF last.id IS NULL OR last.state<>'FAILED' THEN reason:='NOT_FAILED';
  -- A provider event in CONFLICT (e.g. 0758 LATE_SUCCESS: a FAILED attempt later reported as paid) needs a person first,
  -- so a cycle with one is never scheduled for another charge.
  ELSIF EXISTS(SELECT 1 FROM hon.school_pay_provider_events e JOIN hon.school_pay_charge_attempts a ON a.id=e.attempt_id
      WHERE a.cycle_id=cycle AND e.outcome='CONFLICT') THEN reason:='PROVIDER_REVIEW';
  ELSIF last.failure_class IN ('AUTHENTICATION_REQUIRED','EXPIRED_CARD') THEN reason:='PAYER_ACTION_NEEDED';
  ELSIF failures>retries THEN reason:='RETRIES_USED';
  ELSIF plan.state IS DISTINCT FROM 'ACTIVE' THEN reason:='PLAN_NOT_ACTIVE';
  ELSIF NOT hon.school_pay_autopay_method_usable(plan.method_id,c.billing_account_id) THEN reason:='METHOD_UNUSABLE';
  ELSE
    gap:=(policy->'gapDays'->>(failures-1))::integer;
    next_day:=(last.finished_at AT TIME ZONE tz)::date+gap; reason:='RETRY_SCHEDULED';
  END IF;
  RETURN jsonb_build_object('failures',failures,'nextRetryOn',next_day,'reason',reason);
END $$;

-- R1: the retry policy in force and its last versions.
CREATE FUNCTION hon.read_school_pay_retry_policy(subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); used text; actor uuid; result jsonb;
BEGIN
  used:=hon.require_school_pay_autopay_reader(subject,ARRAY['school_pay.autopay.manage','school_pay.read']); actor:=hon.require_school_pay_autopay_actor(subject,used);
  result:=jsonb_build_object('canManage',used='school_pay.autopay.manage','policy',hon.school_pay_retry_policy_json(),
    'history',coalesce((SELECT jsonb_agg(jsonb_build_object('version',r.version,'retryCount',r.retry_count,
        'gapDays',to_jsonb(array_remove(ARRAY[r.first_gap_days,r.second_gap_days],NULL)),'createdAt',hon.school_pay_instant(r.created_at)) ORDER BY r.version DESC)
      FROM (SELECT * FROM hon.school_pay_retry_policies x WHERE x.organization_id=org AND x.school_id=school ORDER BY x.version DESC LIMIT 10) r),'[]'::jsonb));
  IF hon.require_school_pay_autopay_actor(subject,used) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_PAY_READ_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;

-- R1: set the retry policy. basedOnVersion is the version staff saw (0 for the default); a new version is added.
CREATE FUNCTION hon.set_school_pay_retry_policy(subject text,p jsonb,key text,request uuid,correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; fp text; replay jsonb; prior jsonb; r hon.school_pay_retry_policies%ROWTYPE; n integer; gaps jsonb; result jsonb; next_state jsonb;
BEGIN
  IF NOT hon.school_pay_args_ok(subject,NULL,p,key,request,correlation,ARRAY['basedOnVersion','retryCount','gapDays'],ARRAY['basedOnVersion','retryCount','gapDays'])
    OR jsonb_typeof(p->'basedOnVersion') IS DISTINCT FROM 'number' OR (p->'basedOnVersion')::text !~ '^(0|[1-9][0-9]{0,8})$'
    OR jsonb_typeof(p->'retryCount') IS DISTINCT FROM 'number' OR (p->'retryCount')::text !~ '^[0-2]$'
    OR jsonb_typeof(p->'gapDays') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'gapDays')<>(p->>'retryCount')::integer
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p->'gapDays') g WHERE jsonb_typeof(g)<>'number' OR g::text !~ '^([1-9]|1[0-4])$') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  n:=(p->>'retryCount')::integer; gaps:=p->'gapDays';
  fp:=encode(sha256(convert_to(jsonb_build_object('operation','school_pay.retry_policy.set','input',p)::text,'UTF8')),'hex');
  replay:=hon.school_pay_autopay_begin(subject,'school_pay.autopay.manage',key,fp);
  actor:=hon.require_school_pay_autopay_actor(subject,'school_pay.autopay.manage');
  IF replay IS NOT NULL THEN RETURN jsonb_build_object('receipt',replay,'replayed',true); END IF;
  -- One policy writer at a time per school.
  PERFORM 1 FROM hon.schools s WHERE s.id=hon.current_school_id() AND s.organization_id=hon.current_organization_id() FOR NO KEY UPDATE;
  prior:=hon.school_pay_retry_policy_json();
  IF (prior->>'version')::integer<>(p->>'basedOnVersion')::integer THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF (prior->>'retryCount')::integer=n AND prior->'gapDays'=gaps THEN RAISE EXCEPTION 'SCHOOL_PAY_RETRY_POLICY_UNCHANGED' USING ERRCODE='40001'; END IF;
  INSERT INTO hon.school_pay_retry_policies(organization_id,school_id,version,retry_count,first_gap_days,second_gap_days,created_by_principal_id)
    VALUES(hon.current_organization_id(),hon.current_school_id(),(prior->>'version')::integer+1,n,(gaps->>0)::integer,(gaps->>1)::integer,actor) RETURNING * INTO r;
  next_state:=hon.school_pay_retry_policy_json();
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(r.organization_id,r.school_id,actor,'HUMAN_UI','school_pay.retry_policy.set','SCHOOL_PAY_RETRY_POLICY',r.id,prior,next_state,'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(r.organization_id,r.school_id,'school_pay.retry_policy.set',1,'SCHOOL_PAY_RETRY_POLICY',r.id,r.version,correlation,request,next_state);
  result:=jsonb_build_object('policy',next_state);
  RETURN hon.school_pay_autopay_complete(subject,'school_pay.autopay.manage',key,actor,result);
END $$;

-- R4: the school's failed payments and the provider events waiting for review. No provider reference.
CREATE FUNCTION hon.read_school_pay_failed_payments(subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); used text; actor uuid; result jsonb; policy jsonb; tz text;
BEGIN
  used:=hon.require_school_pay_autopay_reader(subject,ARRAY['school_pay.autopay.manage','school_pay.read']); actor:=hon.require_school_pay_autopay_actor(subject,used);
  tz:=hon.school_pay_school_zone(); policy:=hon.school_pay_retry_policy_json();
  result:=jsonb_build_object('canManage',used='school_pay.autopay.manage','platformFee','NONE','policy',policy,
    'failed',coalesce((SELECT jsonb_agg(f.item ORDER BY f.finished_at DESC,f.cycle_id) FROM (
      SELECT l.cycle_id,l.finished_at,jsonb_build_object('cycleId',c.id,'billingAccountId',c.billing_account_id,'planId',c.plan_id,
          'payerName',(SELECT left(btrim(pp.given_name||' '||pp.family_name),200) FROM hon.billing_accounts b JOIN hon.people pp ON pp.id=b.responsible_person_id WHERE b.id=c.billing_account_id),
          'cycleDate',c.cycle_date,'totalMinor',c.total_minor,'currency',c.currency::text,'lastAttemptId',l.id,'failureClass',l.failure_class,
          'failedAt',hon.school_pay_instant(l.finished_at),'retry',hon.school_pay_cycle_retry(c.id,policy,tz)) AS item
      FROM hon.school_pay_autopay_cycles c
      JOIN LATERAL (SELECT * FROM hon.school_pay_charge_attempts a WHERE a.cycle_id=c.id ORDER BY a.created_at DESC,a.id DESC LIMIT 1) l ON true
      WHERE c.organization_id=org AND c.school_id=school AND l.state='FAILED'
      ORDER BY l.finished_at DESC,c.id LIMIT 100) f),'[]'::jsonb),
    'conflicts',coalesce((SELECT jsonb_agg(jsonb_build_object('eventType',e.event_type,'reason',e.reason,'attemptId',e.attempt_id,
          'attemptState',e.attempt_state,'receivedAt',hon.school_pay_instant(e.received_at)) ORDER BY e.received_at DESC,e.id)
      FROM (SELECT * FROM hon.school_pay_provider_events x WHERE x.organization_id=org AND x.school_id=school AND x.outcome='CONFLICT'
        ORDER BY x.received_at DESC,x.id LIMIT 50) e),'[]'::jsonb));
  IF hon.require_school_pay_autopay_actor(subject,used) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_PAY_READ_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;

COMMENT ON TABLE hon.school_pay_retry_policies IS
'0759 append-only retry policy versions per school for failed autopay charges (0-2 retries, 1-14 days apart). Private.';
COMMENT ON FUNCTION hon.read_school_pay_retry_policy(text) IS
'Direct HUMAN_UI read of the school retry policy in force (the default when none is set) and its last versions. No DML.';
COMMENT ON FUNCTION hon.set_school_pay_retry_policy(text,jsonb,text,uuid,uuid) IS
'Direct HUMAN_UI command adding one retry policy version for the current school. Nothing is charged.';
COMMENT ON FUNCTION hon.read_school_pay_failed_payments(text) IS
'Direct HUMAN_UI read of cycles whose latest charge attempt FAILED, with the derived next retry, and provider events recorded as CONFLICT. No DML.';

DO $$ DECLARE r text; col text;
  private_fns text:='hon.school_pay_retry_policy_json(),hon.school_pay_cycle_retry(uuid,jsonb,text)';
  entry_fns text:='hon.read_school_pay_retry_policy(text),hon.set_school_pay_retry_policy(text,jsonb,text,uuid,uuid),hon.read_school_pay_failed_payments(text)';
BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION %s,%s FROM PUBLIC',private_fns,entry_fns);
  REVOKE ALL ON TABLE hon.school_pay_retry_policies FROM PUBLIC;
  FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.school_pay_retry_policies'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.school_pay_retry_policies FROM PUBLIC',col);
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s,%s FROM %I',private_fns,entry_fns,r);
    EXECUTE format('REVOKE ALL ON TABLE hon.school_pay_retry_policies FROM %I',r);
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.school_pay_retry_policies'::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.school_pay_retry_policies FROM %I',col,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',entry_fns);
    IF has_table_privilege('hon_runtime','hon.school_pay_retry_policies','SELECT') OR has_any_column_privilege('hon_runtime','hon.school_pay_retry_policies','SELECT')
      OR has_table_privilege('hon_runtime','hon.school_pay_retry_policies','INSERT') THEN
      RAISE EXCEPTION 'School pay retry policy must not widen runtime privileges';
    END IF;
  END IF;
END $$;

COMMIT;
