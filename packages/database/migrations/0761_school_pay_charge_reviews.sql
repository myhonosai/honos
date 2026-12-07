BEGIN;

-- B-TUI-2 piece 5d-2 (0761; written in November 2026, renumbered by the coordinator 2026-12-06): one review list for charges that need a person, with
-- a resolve step (TEST mode only; HON takes no fee). Spec: docs/architecture/TUITION_COLLECTION.md section 20.
--   V1  A charge attempt gets an open review when a provider event is recorded as CONFLICT (0758: LATE_SUCCESS,
--       AMOUNT_MISMATCH, REF_MISMATCH, INVOICES_CHANGED) or when an invoice it paid is changed afterwards (leaves PAID or
--       changes its total) while the processor still holds the money. At most one open review per attempt; existing
--       CONFLICT events are reviewed from the start.
--   V2  A person resolves a review once (school_pay.autopay.manage, expected version, optional note):
--       PAYMENT_KEPT (the processor keeps the money) or PAYMENT_RETURNED (it was refunded at the processor). Nothing is
--       charged or refunded here. PAYMENT_KEPT on a late success records the kept money as the 0337 settle does (PROVIDER
--       records, invoices PAID), so HON never shows it owed again; it is refused when that cannot be done exactly.
--   V3  The 0759 retry state now reads reviews: an open review holds the cycle (PROVIDER_REVIEW); a PAYMENT_KEPT review
--       stops automatic retries for good (PAID_AT_PROVIDER); a PAYMENT_RETURNED review lets the policy carry on. The
--       0760 runner follows automatically, since it only acts on RETRY_SCHEDULED. While a review is open, or after
--       PAYMENT_KEPT, no new charge attempt can start for that cycle (staff or runner): no second charge for money the
--       processor may already hold.
--   V4  The review list (school_pay.autopay.manage or school_pay.read) shows open reviews first, then the latest
--       resolved ones, with the payer, cycle, amount and attempt state. No provider reference reaches the browser.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'School pay charge reviews require a trusted migration owner';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication))
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='hon_runtime')) THEN
    RAISE EXCEPTION 'School pay charge reviews require a restricted runtime';
  END IF;
  IF to_regclass('hon.school_pay_charge_attempts') IS NULL OR to_regclass('hon.school_pay_provider_events') IS NULL
    OR to_regclass('hon.school_pay_retry_policies') IS NULL
    OR to_regprocedure('hon.school_pay_cycle_retry(uuid,jsonb,text)') IS NULL
    OR to_regprocedure('hon.require_school_pay_runner()') IS NULL THEN
    RAISE EXCEPTION 'School pay charge reviews require 0337, 0758, 0759 and 0760';
  END IF;
END $$;

-- V1/V2: one row per review; written open (version 1), resolved once (version 2), never deleted.
CREATE TABLE hon.school_pay_charge_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  cycle_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('LATE_SUCCESS','AMOUNT_MISMATCH','REF_MISMATCH','INVOICES_CHANGED','INVOICE_CHANGED_AFTER_PAYMENT')),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  version integer NOT NULL DEFAULT 1 CHECK (version IN (1,2)),
  resolution text CHECK (resolution IN ('PAYMENT_KEPT','PAYMENT_RETURNED')),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 500 AND note=btrim(note))),
  resolved_by_principal_id uuid REFERENCES hon.principals(id) ON DELETE RESTRICT,
  resolved_at timestamptz,
  CHECK ((version=2)=(resolution IS NOT NULL) AND (resolution IS NOT NULL)=(resolved_at IS NOT NULL)
    AND (resolution IS NOT NULL)=(resolved_by_principal_id IS NOT NULL) AND (resolution IS NOT NULL OR note IS NULL)),
  FOREIGN KEY (attempt_id,organization_id,school_id) REFERENCES hon.school_pay_charge_attempts(id,organization_id,school_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX school_pay_charge_reviews_one_open ON hon.school_pay_charge_reviews(attempt_id) WHERE resolution IS NULL;
CREATE INDEX school_pay_charge_reviews_school ON hon.school_pay_charge_reviews(organization_id,school_id,opened_at DESC);
CREATE INDEX school_pay_charge_reviews_cycle ON hon.school_pay_charge_reviews(cycle_id);
ALTER TABLE hon.school_pay_charge_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_pay_charge_reviews FORCE ROW LEVEL SECURITY;

-- Settings-free guard, whoever writes: inserted open at version 1 with the attempt's own cycle; only one resolve (version
-- 1 to 2) may change it, and only its resolution fields; never deleted.
CREATE FUNCTION hon.guard_school_pay_charge_review() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_REVIEW_IMMUTABLE' USING ERRCODE='55000'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.resolution IS NOT NULL OR NOT EXISTS(SELECT 1 FROM hon.school_pay_charge_attempts a WHERE a.id=NEW.attempt_id AND a.cycle_id=NEW.cycle_id) THEN
      RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_REVIEW_IMMUTABLE' USING ERRCODE='55000'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.version<>1 OR NEW.version<>2
    OR (NEW.id,NEW.organization_id,NEW.school_id,NEW.attempt_id,NEW.cycle_id,NEW.reason,NEW.opened_at)
      IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.attempt_id,OLD.cycle_id,OLD.reason,OLD.opened_at) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_REVIEW_IMMUTABLE' USING ERRCODE='55000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER school_pay_charge_review_guard BEFORE INSERT OR UPDATE OR DELETE ON hon.school_pay_charge_reviews
  FOR EACH ROW EXECUTE FUNCTION hon.guard_school_pay_charge_review();
CREATE TRIGGER school_pay_charge_reviews_no_truncate BEFORE TRUNCATE ON hon.school_pay_charge_reviews
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_membership_activation_evidence();

-- V1: open a review for an attempt unless one is already open.
CREATE FUNCTION hon.school_pay_open_charge_review(attempt uuid,why text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  INSERT INTO hon.school_pay_charge_reviews(organization_id,school_id,attempt_id,cycle_id,reason)
    SELECT a.organization_id,a.school_id,a.id,a.cycle_id,why FROM hon.school_pay_charge_attempts a WHERE a.id=attempt
  ON CONFLICT (attempt_id) WHERE resolution IS NULL DO NOTHING
$$;

-- V1: a CONFLICT provider event opens a review, whoever records it.
CREATE FUNCTION hon.school_pay_review_conflict_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF NEW.outcome='CONFLICT' AND NEW.attempt_id IS NOT NULL THEN PERFORM hon.school_pay_open_charge_review(NEW.attempt_id,NEW.reason); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER school_pay_provider_event_review AFTER INSERT ON hon.school_pay_provider_events
  FOR EACH ROW EXECUTE FUNCTION hon.school_pay_review_conflict_event();

-- V1: a PAID invoice that a successful charge paid (its PROVIDER record still stands) leaves PAID or changes its total.
CREATE FUNCTION hon.school_pay_review_paid_invoice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE attempt uuid;
BEGIN
  IF OLD.status='PAID' AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.total_minor IS DISTINCT FROM OLD.total_minor) THEN
    FOR attempt IN SELECT DISTINCT a.id FROM hon.school_pay_autopay_cycle_lines l
        JOIN hon.school_pay_charge_attempts a ON a.cycle_id=l.cycle_id AND a.state='SUCCEEDED'
        JOIN hon.invoice_payment_records r ON r.invoice_id=l.invoice_id AND r.method='PROVIDER' AND r.voided_at IS NULL AND r.reference=a.provider_charge_ref
      WHERE l.invoice_id=OLD.id LOOP
      PERFORM hon.school_pay_open_charge_review(attempt,'INVOICE_CHANGED_AFTER_PAYMENT');
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER school_pay_paid_invoice_review AFTER UPDATE ON hon.invoices
  FOR EACH ROW EXECUTE FUNCTION hon.school_pay_review_paid_invoice();

-- V3: no new charge attempt (staff or runner) for a cycle while a review is open, or after a person said the processor
-- kept the money for it. Whoever writes; the 0337 and 0760 begin functions are unchanged.
CREATE FUNCTION hon.guard_school_pay_reviewed_cycle_charge() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM hon.school_pay_charge_reviews v WHERE v.cycle_id=NEW.cycle_id AND (v.resolution IS NULL OR v.resolution='PAYMENT_KEPT')) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_REVIEW_OPEN' USING ERRCODE='40001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER school_pay_reviewed_cycle_charge_guard BEFORE INSERT ON hon.school_pay_charge_attempts
  FOR EACH ROW EXECUTE FUNCTION hon.guard_school_pay_reviewed_cycle_charge();

-- V1: CONFLICT events recorded before this migration are reviewed from the start (one open review per attempt).
INSERT INTO hon.school_pay_charge_reviews(organization_id,school_id,attempt_id,cycle_id,reason,opened_at)
  SELECT DISTINCT ON (e.attempt_id) a.organization_id,a.school_id,a.id,a.cycle_id,e.reason,e.received_at
  FROM hon.school_pay_provider_events e JOIN hon.school_pay_charge_attempts a ON a.id=e.attempt_id
  WHERE e.outcome='CONFLICT' ORDER BY e.attempt_id,e.received_at,e.id;

-- V3: the 0759 retry state, reading reviews instead of raw CONFLICT events. Only the review branch changes.
CREATE OR REPLACE FUNCTION hon.school_pay_cycle_retry(cycle uuid,policy jsonb,tz text) RETURNS jsonb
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
  -- 0761: an open review needs a person first; a review resolved PAYMENT_KEPT means the processor kept money for this
  -- cycle, so it is never charged again automatically. PAYMENT_RETURNED lets the policy carry on.
  ELSIF EXISTS(SELECT 1 FROM hon.school_pay_charge_reviews v WHERE v.cycle_id=cycle AND v.resolution IS NULL) THEN reason:='PROVIDER_REVIEW';
  ELSIF EXISTS(SELECT 1 FROM hon.school_pay_charge_reviews v WHERE v.cycle_id=cycle AND v.resolution='PAYMENT_KEPT') THEN reason:='PAID_AT_PROVIDER';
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

CREATE FUNCTION hon.school_pay_charge_review_json(v hon.school_pay_charge_reviews) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('reviewId',v.id,'attemptId',v.attempt_id,'cycleId',v.cycle_id,'billingAccountId',c.billing_account_id,
    'payerName',(SELECT left(btrim(pp.given_name||' '||pp.family_name),200) FROM hon.billing_accounts b JOIN hon.people pp ON pp.id=b.responsible_person_id WHERE b.id=c.billing_account_id),
    'cycleDate',c.cycle_date,'amountMinor',a.amount_minor,'currency',a.currency::text,'attemptState',a.state,'reason',v.reason,
    'openedAt',hon.school_pay_instant(v.opened_at),'version',v.version,'resolution',v.resolution,'note',v.note,
    'resolvedAt',CASE WHEN v.resolved_at IS NULL THEN NULL ELSE hon.school_pay_instant(v.resolved_at) END)
  FROM hon.school_pay_charge_attempts a JOIN hon.school_pay_autopay_cycles c ON c.id=a.cycle_id WHERE a.id=v.attempt_id
$$;

-- V4: open reviews (oldest first, up to 100), then the 50 latest resolved ones.
CREATE FUNCTION hon.read_school_pay_charge_reviews(subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); used text; actor uuid; result jsonb;
BEGIN
  used:=hon.require_school_pay_autopay_reader(subject,ARRAY['school_pay.autopay.manage','school_pay.read']); actor:=hon.require_school_pay_autopay_actor(subject,used);
  result:=jsonb_build_object('canManage',used='school_pay.autopay.manage','platformFee','NONE',
    'open',coalesce((SELECT jsonb_agg(hon.school_pay_charge_review_json(v) ORDER BY v.opened_at,v.id)
      FROM (SELECT * FROM hon.school_pay_charge_reviews x WHERE x.organization_id=org AND x.school_id=school AND x.resolution IS NULL
        ORDER BY x.opened_at,x.id LIMIT 100) v),'[]'::jsonb),
    'resolved',coalesce((SELECT jsonb_agg(hon.school_pay_charge_review_json(v) ORDER BY v.resolved_at DESC,v.id)
      FROM (SELECT * FROM hon.school_pay_charge_reviews x WHERE x.organization_id=org AND x.school_id=school AND x.resolution IS NOT NULL
        ORDER BY x.resolved_at DESC,x.id LIMIT 50) v),'[]'::jsonb));
  IF hon.require_school_pay_autopay_actor(subject,used) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_PAY_READ_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;

-- V2: resolve one open review of the current school.
CREATE FUNCTION hon.resolve_school_pay_charge_review(subject text,selected uuid,p jsonb,key text,request uuid,correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; fp text; replay jsonb; v hon.school_pay_charge_reviews%ROWTYPE; prior jsonb; next_state jsonb; result jsonb;
  a hon.school_pay_charge_attempts%ROWTYPE; tz text; today date; line record; inv hon.invoices%ROWTYPE; rec hon.invoice_payment_records%ROWTYPE; bad integer;
BEGIN
  IF NOT hon.school_pay_args_ok(subject,selected,p,key,request,correlation,ARRAY['expectedVersion','resolution'],ARRAY['expectedVersion','resolution','note'])
    OR jsonb_typeof(p->'resolution') IS DISTINCT FROM 'string' OR p->>'resolution' NOT IN ('PAYMENT_KEPT','PAYMENT_RETURNED')
    OR (p ? 'note' AND (jsonb_typeof(p->'note')<>'string' OR char_length(p->>'note') NOT BETWEEN 1 AND 500 OR p->>'note'<>btrim(p->>'note'))) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  fp:=encode(sha256(convert_to(jsonb_build_object('operation','school_pay.charge_review.resolve','review',selected,'input',p)::text,'UTF8')),'hex');
  replay:=hon.school_pay_autopay_begin(subject,'school_pay.autopay.manage',key,fp);
  actor:=hon.require_school_pay_autopay_actor(subject,'school_pay.autopay.manage');
  IF replay IS NOT NULL THEN RETURN jsonb_build_object('receipt',replay,'replayed',true); END IF;
  -- The payer lock first (the order the 0337/0758/0760 charge paths use), then the review row.
  PERFORM hon.school_pay_lock_payer(x.billing_account_id) FROM hon.school_pay_charge_reviews r JOIN hon.school_pay_charge_attempts x ON x.id=r.attempt_id
    WHERE r.id=selected AND r.organization_id=hon.current_organization_id() AND r.school_id=hon.current_school_id();
  SELECT * INTO v FROM hon.school_pay_charge_reviews x WHERE x.id=selected AND x.organization_id=hon.current_organization_id()
    AND x.school_id=hon.current_school_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_REVIEW_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF v.version<>(p->>'expectedVersion')::integer THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF v.resolution IS NOT NULL THEN RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_REVIEW_RESOLVED' USING ERRCODE='40001'; END IF;
  prior:=hon.school_pay_charge_review_json(v);
  -- V2: PAYMENT_KEPT on a closed FAILED attempt (a late success) records the money the processor kept, as the 0337 settle
  -- does: one PROVIDER record per cycle invoice under the attempt's processor reference, invoices PAID. A SUCCEEDED attempt
  -- is already recorded. Anything else (an open attempt, no processor reference, invoices no longer ISSUED and unpaid, or
  -- a total that no longer matches) is refused so nothing is left owed twice.
  IF p->>'resolution'='PAYMENT_KEPT' THEN
    SELECT * INTO a FROM hon.school_pay_charge_attempts x WHERE x.id=v.attempt_id FOR SHARE;
    IF a.state='FAILED' AND a.provider_charge_ref IS NOT NULL THEN
      SELECT s.timezone INTO tz FROM hon.schools s JOIN pg_timezone_names z ON z.name=s.timezone WHERE s.id=a.school_id AND s.organization_id=a.organization_id;
      IF tz IS NULL THEN RAISE EXCEPTION 'SCHOOL_PAY_SCHOOL_TIME_ZONE_INVALID' USING ERRCODE='22023'; END IF;
      today:=(clock_timestamp() AT TIME ZONE tz)::date;
      PERFORM 1 FROM hon.invoices i JOIN hon.school_pay_autopay_cycle_lines l ON l.invoice_id=i.id WHERE l.cycle_id=a.cycle_id ORDER BY i.id FOR UPDATE OF i;
      SELECT count(*) INTO bad FROM hon.school_pay_autopay_cycle_lines l JOIN hon.invoices i ON i.id=l.invoice_id
        WHERE l.cycle_id=a.cycle_id AND (i.status<>'ISSUED' OR i.currency<>a.currency OR EXISTS(SELECT 1 FROM hon.invoice_payment_records r WHERE r.invoice_id=i.id AND r.voided_at IS NULL));
      IF bad>0 OR (SELECT coalesce(sum(i.total_minor),0) FROM hon.school_pay_autopay_cycle_lines l JOIN hon.invoices i ON i.id=l.invoice_id WHERE l.cycle_id=a.cycle_id)<>a.amount_minor THEN
        RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_REVIEW_INVOICES_CHANGED' USING ERRCODE='40001'; END IF;
      FOR line IN SELECT l.invoice_id FROM hon.school_pay_autopay_cycle_lines l WHERE l.cycle_id=a.cycle_id ORDER BY l.student_rank,l.amount_minor DESC,l.membership_id LOOP
        SELECT * INTO inv FROM hon.invoices i WHERE i.id=line.invoice_id;
        INSERT INTO hon.invoice_payment_records(organization_id,school_id,invoice_id,amount_minor,currency,received_on,method,reference,note,actor_principal_id)
          VALUES(a.organization_id,a.school_id,inv.id,inv.total_minor::integer,inv.currency,today,'PROVIDER',a.provider_charge_ref,NULL,actor) RETURNING * INTO rec;
        UPDATE hon.invoices SET version=version+1,status='PAID'::hon.invoice_status WHERE id=inv.id RETURNING * INTO inv;
        INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
          VALUES(a.organization_id,a.school_id,actor,'HUMAN_UI','school_pay.charge_review.invoice_paid','INVOICE',inv.id,NULL,
            jsonb_build_object('invoiceId',inv.id,'attemptId',a.id,'reviewId',v.id,'paymentId',rec.id,'status','PAID','amountMinor',rec.amount_minor,'currency',rec.currency::text,
              'method','PROVIDER','receivedOn',to_char(today,'YYYY-MM-DD')),'SUCCEEDED',request,correlation);
        INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
          VALUES(a.organization_id,a.school_id,'billing.invoice.payment_recorded',1,'INVOICE',inv.id,inv.version,correlation,request,
            jsonb_build_object('invoiceId',inv.id,'paymentId',rec.id,'method','PROVIDER','status','PAID'));
      END LOOP;
    ELSIF a.state<>'SUCCEEDED' THEN
      RAISE EXCEPTION 'SCHOOL_PAY_CHARGE_REVIEW_INVOICES_CHANGED' USING ERRCODE='40001';
    END IF;
  END IF;
  UPDATE hon.school_pay_charge_reviews SET version=2,resolution=p->>'resolution',note=p->>'note',resolved_by_principal_id=actor,resolved_at=clock_timestamp()
    WHERE id=v.id RETURNING * INTO v;
  next_state:=hon.school_pay_charge_review_json(v);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(v.organization_id,v.school_id,actor,'HUMAN_UI','school_pay.charge_review.resolve','SCHOOL_PAY_CHARGE_REVIEW',v.id,prior,next_state,'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(v.organization_id,v.school_id,'school_pay.charge_review.resolved',1,'SCHOOL_PAY_CHARGE_REVIEW',v.id,v.version,correlation,request,
      jsonb_build_object('reviewId',v.id,'attemptId',v.attempt_id,'cycleId',v.cycle_id,'resolution',v.resolution));
  result:=jsonb_build_object('review',next_state);
  RETURN hon.school_pay_autopay_complete(subject,'school_pay.autopay.manage',key,actor,result);
END $$;

COMMENT ON TABLE hon.school_pay_charge_reviews IS
'0761 charge reviews: one open review per attempt for a CONFLICT provider event or a paid invoice changed afterwards; resolved once. Private.';
COMMENT ON FUNCTION hon.read_school_pay_charge_reviews(text) IS
'Direct HUMAN_UI read of the school''s open charge reviews and the latest resolved ones. No provider reference. No DML.';
COMMENT ON FUNCTION hon.resolve_school_pay_charge_review(text,uuid,jsonb,text,uuid,uuid) IS
'Direct HUMAN_UI command resolving one open charge review as PAYMENT_KEPT or PAYMENT_RETURNED. Nothing is charged or refunded.';

DO $$ DECLARE r text; col text;
  private_fns text:='hon.guard_school_pay_charge_review(),hon.school_pay_open_charge_review(uuid,text),hon.school_pay_review_conflict_event(),'
    'hon.school_pay_review_paid_invoice(),hon.guard_school_pay_reviewed_cycle_charge(),hon.school_pay_charge_review_json(hon.school_pay_charge_reviews),hon.school_pay_cycle_retry(uuid,jsonb,text)';
  entry_fns text:='hon.read_school_pay_charge_reviews(text),hon.resolve_school_pay_charge_review(text,uuid,jsonb,text,uuid,uuid)';
BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION %s,%s FROM PUBLIC',private_fns,entry_fns);
  REVOKE ALL ON TABLE hon.school_pay_charge_reviews FROM PUBLIC;
  FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.school_pay_charge_reviews'::regclass AND attnum>0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE ALL (%I) ON hon.school_pay_charge_reviews FROM PUBLIC',col);
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s,%s FROM %I',private_fns,entry_fns,r);
    EXECUTE format('REVOKE ALL ON TABLE hon.school_pay_charge_reviews FROM %I',r);
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='hon.school_pay_charge_reviews'::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.school_pay_charge_reviews FROM %I',col,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',entry_fns);
    IF has_table_privilege('hon_runtime','hon.school_pay_charge_reviews','SELECT') OR has_any_column_privilege('hon_runtime','hon.school_pay_charge_reviews','SELECT')
      OR has_table_privilege('hon_runtime','hon.school_pay_charge_reviews','INSERT') THEN
      RAISE EXCEPTION 'School pay charge reviews must not widen runtime privileges';
    END IF;
  END IF;
END $$;

COMMIT;
