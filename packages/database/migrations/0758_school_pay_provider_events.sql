BEGIN;

-- B-TUI-2 piece 5b (0758; written as 0339 on 2026-11-13, renumbered by the coordinator 2026-12-06): Stripe Connect webhooks settle open autopay charges
-- (0337) from the processor's own answer, TEST mode only. Spec: docs/architecture/TUITION_COLLECTION.md section 17.
--   W1  The API verifies the Stripe-Signature over the raw body with the tuition Connect endpoint secret (never HON's SaaS
--       secret), refuses live-mode events and needs the connected `account`. A verified event is only a hint: the API
--       looks the attempt up here (by its hon_attempt_id metadata and the event's account), asks Stripe again for the
--       PaymentIntent, and records that answer, never the event body's own status.
--   W2  Every verified event is recorded once (provider + event id), append-only, with what happened: APPLIED (the attempt
--       moved), NO_CHANGE (already settled, not final yet, or not found at the processor), IGNORED (no attempt in this
--       account) or CONFLICT (the invoices changed, or the answer does not match the attempt; a person reviews it). A
--       redelivery with the same body returns the first record; a different body for the same event id is refused.
--   W3  Settling uses the same function as the staff command (0337 school_pay_charge_settle), with a fixed code-owned
--       INTEGRATION actor and audit source PROVIDER_WEBHOOK, after locking the payer and then the attempt (the staff
--       path's order). The webhook never moves an attempt to UNKNOWN. HON takes no fee.
--   W4  Provider events are private (forced RLS, no runtime table privilege). The two runtime entry points take no tenant
--       settings: authenticity is the provider signature, checked by the API before either is called (the same trust
--       model as the SaaS provider webhook, 0158).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'School payment provider events require a trusted migration owner';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication))
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='hon_runtime')) THEN
    RAISE EXCEPTION 'School payment provider events require a restricted runtime';
  END IF;
  IF to_regclass('hon.school_pay_charge_attempts') IS NULL
    OR to_regprocedure('hon.school_pay_charge_settle(hon.school_pay_charge_attempts,jsonb,uuid,text,uuid,uuid)') IS NULL
    OR to_regprocedure('hon.school_pay_charge_outcome_ok(jsonb)') IS NULL OR to_regprocedure('hon.school_pay_charge_json(hon.school_pay_charge_attempts)') IS NULL THEN
    RAISE EXCEPTION 'School payment provider events require 0337';
  END IF;
END $$;

-- W3: the code-owned actor for processor answers. No user, role, HQ, family or delegated authority belongs to it.
INSERT INTO hon.principals (id,principal_type,user_id,display_name,is_active)
  VALUES ('00000000-0000-4000-8000-000000000339','INTEGRATION',NULL,'HON school payment provider events',true);

-- W2: one row per verified provider event.
CREATE TABLE hon.school_pay_provider_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_code text NOT NULL CHECK (provider_code='STRIPE_CONNECT'),
  provider_event_id text NOT NULL CHECK (provider_event_id ~ '^evt_[A-Za-z0-9]{1,100}$'),
  event_type text NOT NULL CHECK (event_type ~ '^[a-z][a-z_.]{2,79}$'),
  account_ref text NOT NULL CHECK (account_ref ~ '^[A-Za-z0-9_-]{3,100}$'),
  body_digest text NOT NULL CHECK (body_digest ~ '^[0-9a-f]{64}$'),
  organization_id uuid,
  school_id uuid,
  attempt_id uuid,
  outcome text NOT NULL CHECK (outcome IN ('APPLIED','NO_CHANGE','IGNORED','CONFLICT')),
  reason text CHECK (reason IN ('UNSUPPORTED_TYPE','NO_ATTEMPT','UNMATCHED_ATTEMPT','NOT_FOUND_AT_PROVIDER','NOT_FINAL','ALREADY_SETTLED',
    'INVOICES_CHANGED','AMOUNT_MISMATCH','REF_MISMATCH','LATE_SUCCESS')),
  attempt_state text CHECK (attempt_state IN ('PENDING','PROCESSING','SUCCEEDED','FAILED','UNKNOWN')),
  attempt_version integer CHECK (attempt_version>=1),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (provider_code,provider_event_id),
  CHECK ((attempt_id IS NULL)=(organization_id IS NULL) AND (attempt_id IS NULL)=(school_id IS NULL)
    AND (attempt_id IS NULL)=(attempt_state IS NULL) AND (attempt_id IS NULL)=(attempt_version IS NULL)),
  CHECK ((outcome='APPLIED')=(reason IS NULL)),
  CHECK (outcome<>'APPLIED' OR attempt_id IS NOT NULL),
  CHECK (outcome<>'IGNORED' OR (attempt_id IS NULL AND reason IN ('UNSUPPORTED_TYPE','NO_ATTEMPT','UNMATCHED_ATTEMPT'))),
  CHECK (outcome NOT IN ('NO_CHANGE','CONFLICT') OR attempt_id IS NOT NULL),
  CHECK (outcome<>'CONFLICT' OR reason IN ('INVOICES_CHANGED','AMOUNT_MISMATCH','REF_MISMATCH','LATE_SUCCESS')),
  FOREIGN KEY (attempt_id,organization_id,school_id) REFERENCES hon.school_pay_charge_attempts(id,organization_id,school_id) ON DELETE RESTRICT
);
CREATE INDEX school_pay_provider_events_attempt_idx ON hon.school_pay_provider_events(organization_id,school_id,attempt_id,received_at) WHERE attempt_id IS NOT NULL;
ALTER TABLE hon.school_pay_provider_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_pay_provider_events FORCE ROW LEVEL SECURITY;
CREATE TRIGGER school_pay_provider_events_immutable BEFORE UPDATE OR DELETE ON hon.school_pay_provider_events
  FOR EACH ROW EXECUTE FUNCTION hon.guard_membership_activation_evidence();
CREATE TRIGGER school_pay_provider_events_no_truncate BEFORE TRUNCATE ON hon.school_pay_provider_events
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_membership_activation_evidence();

CREATE FUNCTION hon.school_pay_provider_event_json(e hon.school_pay_provider_events) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('eventId',e.provider_event_id,'eventType',e.event_type,'outcome',e.outcome,'reason',e.reason,'attemptId',e.attempt_id,
    'attemptState',e.attempt_state,'receivedAt',hon.school_pay_instant(e.received_at))
$$;

-- The open attempt an event names, in the event's own connected account (TEST connections only). NULL when there is none.
CREATE FUNCTION hon.school_pay_provider_attempt(provider text,account text,selected uuid) RETURNS hon.school_pay_charge_attempts
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT a.* FROM hon.school_pay_charge_attempts a JOIN hon.school_pay_connections c ON c.id=a.connection_id
    AND c.organization_id=a.organization_id AND c.school_id=a.school_id
  WHERE a.id=selected AND a.provider_code=provider AND c.provider_code=provider AND c.mode='TEST' AND c.provider_account_ref=account
$$;

-- W1: the attempt and provider references the API needs to ask the processor again. No DML, no tenant settings.
CREATE FUNCTION hon.read_school_pay_provider_charge(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE a hon.school_pay_charge_attempts%ROWTYPE; result jsonb;
BEGIN
  IF p IS NULL OR jsonb_typeof(p)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k)<>ARRAY['accountRef','attemptId','providerCode']
    OR p->>'providerCode' IS DISTINCT FROM 'STRIPE_CONNECT' OR jsonb_typeof(p->'accountRef')<>'string' OR p->>'accountRef' !~ '^[A-Za-z0-9_-]{3,100}$'
    OR jsonb_typeof(p->'attemptId')<>'string' OR p->>'attemptId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  a:=hon.school_pay_provider_attempt(p->>'providerCode',p->>'accountRef',(p->>'attemptId')::uuid);
  IF a.id IS NULL THEN RETURN NULL; END IF;
  SELECT jsonb_build_object('attempt',hon.school_pay_charge_json(a),'provider',jsonb_build_object('providerCode',c.provider_code,'accountRef',c.provider_account_ref,
      'customerRef',k.provider_customer_ref,'methodRef',m.provider_method_ref,'methodKind',m.kind,'connectionState',c.state))
    INTO result
    FROM hon.school_pay_methods m JOIN hon.school_pay_customers k ON k.id=m.customer_id JOIN hon.school_pay_connections c ON c.id=a.connection_id
    WHERE m.id=a.method_id;
  RETURN result;
END $$;

-- W2/W3: record one verified provider event and, when it names an open attempt in its account, settle that attempt from
-- the processor's re-read answer (`observation`, absent when the processor has no such charge).
CREATE FUNCTION hon.record_school_pay_provider_event(p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor constant uuid:='00000000-0000-4000-8000-000000000339'; e hon.school_pay_provider_events%ROWTYPE; a hon.school_pay_charge_attempts%ROWTYPE;
  obs jsonb:=p->'observation'; event_id text:=p->>'eventId'; outcome text; reason text; before integer; request uuid:=gen_random_uuid(); keys text[];
BEGIN
  IF p IS NULL OR jsonb_typeof(p)<>'object' THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  SELECT array_agg(k ORDER BY k) INTO keys FROM jsonb_object_keys(p) k;
  IF NOT (keys <@ ARRAY['accountRef','attemptId','digest','eventId','eventType','livemode','observation','providerCode','supported']
      AND keys @> ARRAY['accountRef','digest','eventId','eventType','livemode','providerCode','supported'])
    OR p->>'providerCode' IS DISTINCT FROM 'STRIPE_CONNECT' OR p->'livemode' IS DISTINCT FROM 'false'::jsonb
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
END $$;

COMMENT ON TABLE hon.school_pay_provider_events IS
'0758 append-only record of every verified school-payment provider event (Stripe Connect, test mode) and what it did. Private.';
COMMENT ON FUNCTION hon.read_school_pay_provider_charge(jsonb) IS
'Provider-event read (no tenant settings): the attempt an event names in its own connected TEST account, with the provider references the API needs to ask the processor again. No DML.';
COMMENT ON FUNCTION hon.record_school_pay_provider_event(jsonb) IS
'Provider-event command (no tenant settings, called only after the API verified the provider signature): records the event once and settles a named open attempt from the processor''s re-read answer.';

DO $$ DECLARE r text; col text;
  private_fns text:='hon.school_pay_provider_event_json(hon.school_pay_provider_events),hon.school_pay_provider_attempt(text,text,uuid)';
  entry_fns text:='hon.read_school_pay_provider_charge(jsonb),hon.record_school_pay_provider_event(jsonb)';
BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION %s,%s FROM PUBLIC',private_fns,entry_fns);
  REVOKE ALL ON TABLE hon.school_pay_provider_events FROM PUBLIC;
  FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.school_pay_provider_events'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.school_pay_provider_events FROM PUBLIC',col);
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s,%s FROM %I',private_fns,entry_fns,r);
    EXECUTE format('REVOKE ALL ON TABLE hon.school_pay_provider_events FROM %I',r);
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.school_pay_provider_events'::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.school_pay_provider_events FROM %I',col,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',entry_fns);
    IF has_table_privilege('hon_runtime','hon.school_pay_provider_events','SELECT') OR has_any_column_privilege('hon_runtime','hon.school_pay_provider_events','SELECT')
      OR has_table_privilege('hon_runtime','hon.school_pay_provider_events','INSERT') THEN
      RAISE EXCEPTION 'School payment provider events must not widen runtime privileges';
    END IF;
  END IF;
END $$;
COMMIT;
