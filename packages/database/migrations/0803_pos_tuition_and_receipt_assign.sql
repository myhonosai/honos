BEGIN;

-- 0803 Point of Sale: take a tuition payment at the register, and assign a walk-in receipt to a contact
-- (coordinator-allocated 2026-12-16; owner David 2026-12-15 23:33Z approved the Manus CRM gap list, item 11; spec
-- docs/architecture/POS_TUITION_AND_RECEIPT_ASSIGN.md). Builds on 0612-0614 POS and 0240 tuition payment records.
-- * TUITION: staff with POS authority (pos.sell or pos.manage) pick a contact, see that contact's open bills (ISSUED
--   invoices with a balance where the contact is the payer or the member), and record money taken at the desk (cash,
--   check, the school's own card terminal or other) against one bill. hon.record_pos_tuition_payment writes the same 0240
--   payment record the Billing page writes (so the 0240 status rule, the 0337 autopay lock and the 0530 family-payment lock
--   all still apply), marks the bill PAID when it is covered, emits the same billing.invoice.payment_recorded event, and
--   gives the payment a POS receipt number from the register's own counter. hon.pos_tuition_payments keeps that receipt and
--   is never changed; voiding the payment stays a Billing action (0240) and the receipt then reads as voided.
-- * ASSIGN: hon.assign_pos_sale_person sets the contact on a sale that has none (a walk-in or no-name sale), once. The
--   evidence guard now allows exactly that change on hon.pos_sales and nothing else.
-- Reads: hon.read_pos_tuition (one contact's open bills) and hon.read_pos_tuition_payments (receipts for a date range).
-- No money moves: HON records what the school took; nothing charges a card, calls a provider or sends a message.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication)) THEN
    RAISE EXCEPTION '0803 requires a restricted runtime'; END IF;
  IF to_regclass('hon.pos_sales') IS NULL OR to_regprocedure('hon.pos_begin(text,text,jsonb,uuid,boolean)') IS NULL
    OR to_regclass('hon.invoice_payment_records') IS NULL OR to_regprocedure('hon.invoice_balance_json(hon.invoices)') IS NULL
    OR to_regprocedure('hon.school_pay_invoice_charge_open(uuid)') IS NULL OR to_regprocedure('hon.parent_invoice_pay_open(uuid)') IS NULL THEN
    RAISE EXCEPTION '0803 requires 0240, 0337, 0530 and 0612'; END IF;
END $$;

ALTER TABLE hon.pos_requests DROP CONSTRAINT pos_requests_operation_check;
ALTER TABLE hon.pos_requests ADD CONSTRAINT pos_requests_operation_check
  CHECK (operation IN ('item','stock','settings','sale','refund','tuition','assign'));

CREATE TABLE hon.pos_tuition_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  receipt_number text NOT NULL CHECK (receipt_number ~ '^POS-[0-9]{8}-[0-9]{4,9}$'),
  local_date date NOT NULL,
  invoice_id uuid NOT NULL,
  payment_record_id uuid NOT NULL UNIQUE REFERENCES hon.invoice_payment_records(id) ON DELETE RESTRICT,
  person_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor integer NOT NULL CHECK (amount_minor BETWEEN 1 AND 100000000),
  method text NOT NULL CHECK (method IN ('CASH','CHECK','CARD_TERMINAL','OTHER')),
  taken_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (school_id,receipt_number),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id),
  FOREIGN KEY (invoice_id,organization_id,school_id) REFERENCES hon.invoices(id,organization_id,school_id),
  FOREIGN KEY (person_id,organization_id,school_id) REFERENCES hon.people(id,organization_id,school_id)
);
CREATE INDEX pos_tuition_payments_day_idx ON hon.pos_tuition_payments(organization_id,school_id,local_date DESC,created_at DESC);
ALTER TABLE hon.pos_tuition_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.pos_tuition_payments FORCE ROW LEVEL SECURITY;

-- A tuition receipt is written once and never changed or removed.
CREATE FUNCTION hon.guard_pos_tuition_payment() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  RAISE EXCEPTION 'POS_EVIDENCE_IMMUTABLE' USING ERRCODE='42501';
END $$;
CREATE TRIGGER pos_tuition_payments_guard BEFORE UPDATE OR DELETE ON hon.pos_tuition_payments
  FOR EACH ROW EXECUTE FUNCTION hon.guard_pos_tuition_payment();
CREATE TRIGGER pos_tuition_payments_no_truncate BEFORE TRUNCATE ON hon.pos_tuition_payments
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_pos_tuition_payment();

-- As 0612, and a sale without a contact may get one: person_id from NULL to a contact, walk_in_name to NULL, nothing else.
CREATE OR REPLACE FUNCTION hon.guard_pos_evidence() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP IN ('TRUNCATE','DELETE') THEN RAISE EXCEPTION 'POS_EVIDENCE_IMMUTABLE' USING ERRCODE='42501'; END IF;
  IF TG_TABLE_NAME IN ('pos_refunds','pos_stock_moves') THEN RAISE EXCEPTION 'POS_EVIDENCE_IMMUTABLE' USING ERRCODE='42501'; END IF;
  IF TG_TABLE_NAME='pos_requests' THEN
    IF OLD.response IS NOT NULL OR NEW.response IS NULL OR NEW.completed_at IS NULL
      OR (NEW.organization_id,NEW.school_id,NEW.principal_id,NEW.operation,NEW.idempotency_key,NEW.fingerprint,NEW.created_at)
        IS DISTINCT FROM (OLD.organization_id,OLD.school_id,OLD.principal_id,OLD.operation,OLD.idempotency_key,OLD.fingerprint,OLD.created_at) THEN
      RAISE EXCEPTION 'POS_EVIDENCE_IMMUTABLE' USING ERRCODE='42501'; END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME='pos_sales' THEN
    IF OLD.person_id IS NULL AND NEW.person_id IS NOT NULL AND NEW.walk_in_name IS NULL AND NEW.refunded_minor=OLD.refunded_minor
      AND (to_jsonb(NEW)-ARRAY['person_id','walk_in_name']) IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['person_id','walk_in_name']) THEN
      RETURN NEW;
    END IF;
    IF NEW.refunded_minor<=OLD.refunded_minor
      OR (to_jsonb(NEW)-'refunded_minor') IS DISTINCT FROM (to_jsonb(OLD)-'refunded_minor') THEN
      RAISE EXCEPTION 'POS_EVIDENCE_IMMUTABLE' USING ERRCODE='42501'; END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME='pos_sale_lines' THEN
    IF NEW.restocked_quantity<=OLD.restocked_quantity
      OR (to_jsonb(NEW)-'restocked_quantity') IS DISTINCT FROM (to_jsonb(OLD)-'restocked_quantity') THEN
      RAISE EXCEPTION 'POS_EVIDENCE_IMMUTABLE' USING ERRCODE='42501'; END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME='pos_items' THEN
    IF NEW.version<>OLD.version+1 OR (NEW.id,NEW.organization_id,NEW.school_id,NEW.created_by_principal_id,NEW.created_at)
      IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.created_by_principal_id,OLD.created_at) THEN
      RAISE EXCEPTION 'POS_EVIDENCE_IMMUTABLE' USING ERRCODE='42501'; END IF;
    RETURN NEW;
  END IF;
  -- pos_settings: the receipt counter only grows; identity is fixed.
  IF NEW.receipt_seq<OLD.receipt_seq OR (NEW.school_id,NEW.organization_id) IS DISTINCT FROM (OLD.school_id,OLD.organization_id)
    OR NEW.version NOT IN (OLD.version,OLD.version+1) THEN
    RAISE EXCEPTION 'POS_EVIDENCE_IMMUTABLE' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;

-- Whether a bill is this contact's: the contact pays it (billing account) or it is for the contact's membership.
CREATE FUNCTION hon.pos_tuition_bill_of(i hon.invoices,p_person uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT EXISTS(SELECT 1 FROM hon.billing_accounts b WHERE b.id=i.billing_account_id AND b.organization_id=i.organization_id
      AND b.school_id=i.school_id AND b.responsible_person_id=p_person)
    OR EXISTS(SELECT 1 FROM hon.memberships m WHERE m.id=i.membership_id AND m.organization_id=i.organization_id
      AND m.school_id=i.school_id AND m.participant_person_id=p_person)
$$;

CREATE FUNCTION hon.pos_tuition_person_name(p_person uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT left(btrim(pp.given_name||' '||coalesce(pp.family_name,'')),120) FROM hon.people pp WHERE pp.id=p_person
$$;

-- One open bill as the register shows it: the 0240 balance view, who it is for and whether a card payment holds it.
CREATE FUNCTION hon.pos_tuition_bill_json(i hon.invoices) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT hon.invoice_balance_json(i)||jsonb_build_object(
    'forName',(SELECT hon.pos_tuition_person_name(m.participant_person_id) FROM hon.memberships m
      WHERE m.id=i.membership_id AND m.organization_id=i.organization_id AND m.school_id=i.school_id),
    'cardPaymentOpen',hon.school_pay_invoice_charge_open(i.id) OR hon.parent_invoice_pay_open(i.id))
$$;

CREATE FUNCTION hon.pos_tuition_json(t hon.pos_tuition_payments) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('paymentId',t.id,'receiptNumber',t.receipt_number,'paidAt',hon.saas_ts(t.created_at),
    'localDate',to_char(t.local_date,'YYYY-MM-DD'),'invoiceId',t.invoice_id,
    'customer',jsonb_build_object('personId',t.person_id,'name',hon.pos_tuition_person_name(t.person_id)),
    'currency',t.currency::text,'amountMinor',t.amount_minor,'method',t.method,'reference',r.reference,
    'voided',r.voided_at IS NOT NULL,
    'takenBy',(SELECT left(p.display_name,120) FROM hon.principals p WHERE p.id=t.taken_by_principal_id))
  FROM hon.invoice_payment_records r WHERE r.id=t.payment_record_id
$$;

-- Tuition at the desk is a recorded payment, so on top of POS authority (pos_actor) the person must hold the sensitive
-- 0240 permission billing.invoice.payment.record live at this exact school, on a staff role scoped like pos_actor's.
-- pos.sell alone (non-sensitive, 0612) never shows bills, records a payment or lists tuition receipts. Returns the actor or NULL.
CREATE FUNCTION hon.pos_tuition_actor(p_subject text,p_school uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT a FROM (SELECT hon.pos_actor(p_subject,p_school,false) a) x
  WHERE a IS NOT NULL AND EXISTS(SELECT 1 FROM hon.schools s JOIN hon.principal_role_grants g ON g.organization_id=s.organization_id AND g.school_id=s.id
      JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      JOIN hon.role_permissions rp ON rp.role_id=g.role_id AND rp.organization_id=s.organization_id
      JOIN hon.permissions pm ON pm.code=rp.permission_code AND pm.is_staff_assignable
    WHERE s.id=p_school AND g.principal_id=x.a AND g.revoked_at IS NULL
      AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
      AND (r.management_school_id IS NULL OR r.management_school_id=s.id)
      AND r.code !~* '^(PARENT|GUARDIAN|STUDENT|FAMILY|HQ|HON_|PLATFORM|SYSTEM)'
      AND rp.permission_code='billing.invoice.payment.record')
$$;

-- One contact's open bills, oldest due first (at most 50).
CREATE FUNCTION hon.read_pos_tuition(p_subject text,p_school uuid,p_person uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_org uuid;
BEGIN
  IF p_subject IS NULL OR p_school IS NULL OR p_person IS NULL THEN RAISE EXCEPTION 'POS_INVALID' USING ERRCODE='22023'; END IF;
  IF hon.pos_tuition_actor(p_subject,p_school) IS NULL THEN RAISE EXCEPTION 'POS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT organization_id INTO v_org FROM hon.schools WHERE id=p_school;
  IF NOT EXISTS(SELECT 1 FROM hon.people WHERE id=p_person AND organization_id=v_org AND school_id=p_school) THEN
    RAISE EXCEPTION 'POS_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN jsonb_build_object('personId',p_person,'name',hon.pos_tuition_person_name(p_person),
    'bills',(SELECT coalesce(jsonb_agg(hon.pos_tuition_bill_json(i) ORDER BY i.due_at NULLS LAST,i.created_at,i.id),'[]'::jsonb) FROM (
      SELECT i.* FROM hon.invoices i WHERE i.organization_id=v_org AND i.school_id=p_school AND i.status='ISSUED'
        AND hon.pos_tuition_bill_of(i,p_person)
        AND i.total_minor>(SELECT coalesce(sum(x.amount_minor),0) FROM hon.invoice_payment_records x WHERE x.invoice_id=i.id AND x.voided_at IS NULL)
      ORDER BY i.due_at NULLS LAST,i.created_at,i.id LIMIT 50) i));
END $$;

-- Tuition receipts for a school-local date range (at most 366 days), newest first (at most 500).
CREATE FUNCTION hon.read_pos_tuition_payments(p_subject text,p_school uuid,p_from date,p_to date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_org uuid;
BEGIN
  IF p_subject IS NULL OR p_school IS NULL OR p_from IS NULL OR p_to IS NULL OR p_to<p_from OR p_to-p_from>366 THEN
    RAISE EXCEPTION 'POS_INVALID' USING ERRCODE='22023'; END IF;
  IF hon.pos_tuition_actor(p_subject,p_school) IS NULL THEN RAISE EXCEPTION 'POS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT organization_id INTO v_org FROM hon.schools WHERE id=p_school;
  RETURN jsonb_build_object('from',to_char(p_from,'YYYY-MM-DD'),'to',to_char(p_to,'YYYY-MM-DD'),
    'payments',(SELECT coalesce(jsonb_agg(hon.pos_tuition_json(t) ORDER BY t.created_at DESC,t.id),'[]'::jsonb) FROM (
      SELECT * FROM hon.pos_tuition_payments t WHERE t.organization_id=v_org AND t.school_id=p_school AND t.local_date BETWEEN p_from AND p_to
      ORDER BY t.created_at DESC,t.id LIMIT 500) t));
END $$;

-- Input: exactly {schoolId, personId, invoiceId, expectedInvoiceVersion, amountMinor, currency, method, reference, note}
-- (reference and note may be null). Returns {payment, bill, replayed}.
CREATE FUNCTION hon.record_pos_tuition_payment(p_subject text,p_input jsonb,p_key uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE b record; st hon.pos_settings%ROWTYPE; tz text; today date; i hon.invoices%ROWTYPE; paid bigint; v_seq integer;
  rec hon.invoice_payment_records%ROWTYPE; t hon.pos_tuition_payments%ROWTYPE; prior jsonb; v_request uuid:=gen_random_uuid();
BEGIN
  IF NOT hon.pos_keys_ok(p_input,ARRAY['schoolId','personId','invoiceId','expectedInvoiceVersion','amountMinor','currency','method','reference','note'],ARRAY[]::text[])
    OR NOT hon.pos_uuid_ok(p_input->'personId',false) OR NOT hon.pos_uuid_ok(p_input->'invoiceId',false)
    OR NOT hon.pos_int_ok(p_input->'expectedInvoiceVersion',1,999999999) OR NOT hon.pos_int_ok(p_input->'amountMinor',1,100000000)
    OR jsonb_typeof(p_input->'currency') IS DISTINCT FROM 'string' OR p_input->>'currency' !~ '^[A-Z]{3}$'
    OR jsonb_typeof(p_input->'method') IS DISTINCT FROM 'string' OR p_input->>'method' NOT IN ('CASH','CHECK','CARD_TERMINAL','OTHER')
    OR NOT hon.pos_text_ok(p_input->'reference',120,true) OR NOT hon.pos_text_ok(p_input->'note',500,true) THEN
    RAISE EXCEPTION 'POS_INVALID' USING ERRCODE='22023'; END IF;
  SELECT * INTO b FROM hon.pos_begin(p_subject,'tuition',p_input,p_key,false);
  IF b.replay IS NOT NULL THEN RETURN b.replay||jsonb_build_object('replayed',true); END IF;
  IF hon.pos_tuition_actor(p_subject,b.school) IS DISTINCT FROM b.actor THEN RAISE EXCEPTION 'POS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  tz:=hon.pos_school_tz(b.school); today:=(clock_timestamp() AT TIME ZONE tz)::date;
  -- Lock order as 0240: invoices ROW EXCLUSIVE and the bill row; then the register's settings row (receipt counter).
  LOCK TABLE hon.invoices IN ROW EXCLUSIVE MODE;
  SELECT * INTO i FROM hon.invoices x WHERE x.id=(p_input->>'invoiceId')::uuid AND x.organization_id=b.org AND x.school_id=b.school FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM hon.people WHERE id=(p_input->>'personId')::uuid AND organization_id=b.org AND school_id=b.school)
    OR NOT hon.pos_tuition_bill_of(i,(p_input->>'personId')::uuid) THEN RAISE EXCEPTION 'POS_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF i.version<>(p_input->>'expectedInvoiceVersion')::integer OR i.status<>'ISSUED' THEN RAISE EXCEPTION 'POS_BILL_CHANGED' USING ERRCODE='40001'; END IF;
  IF i.currency::text<>p_input->>'currency' THEN RAISE EXCEPTION 'POS_INVALID' USING ERRCODE='22023'; END IF;
  IF hon.school_pay_invoice_charge_open(i.id) OR hon.parent_invoice_pay_open(i.id) THEN RAISE EXCEPTION 'POS_BILL_CARD_PAYMENT_OPEN' USING ERRCODE='40001'; END IF;
  SELECT coalesce(sum(x.amount_minor),0) INTO paid FROM hon.invoice_payment_records x WHERE x.invoice_id=i.id AND x.voided_at IS NULL;
  IF paid+(p_input->>'amountMinor')::bigint>i.total_minor THEN RAISE EXCEPTION 'POS_TUITION_TOO_MUCH' USING ERRCODE='22023'; END IF;
  st:=hon.pos_lock_settings(b.org,b.school);
  prior:=hon.invoice_balance_json(i);
  INSERT INTO hon.invoice_payment_records(organization_id,school_id,invoice_id,amount_minor,currency,received_on,method,reference,note,actor_principal_id)
    VALUES(b.org,b.school,i.id,(p_input->>'amountMinor')::integer,i.currency,today,p_input->>'method',p_input->>'reference',p_input->>'note',b.actor)
    RETURNING * INTO rec;
  UPDATE hon.invoices SET version=version+1,
      status=CASE WHEN paid+rec.amount_minor>=total_minor THEN 'PAID'::hon.invoice_status ELSE status END
    WHERE id=i.id RETURNING * INTO i;
  v_seq:=st.receipt_seq+1;
  UPDATE hon.pos_settings SET receipt_seq=v_seq WHERE school_id=b.school;
  INSERT INTO hon.pos_tuition_payments(organization_id,school_id,receipt_number,local_date,invoice_id,payment_record_id,person_id,currency,
      amount_minor,method,taken_by_principal_id)
    VALUES(b.org,b.school,'POS-'||to_char(today,'YYYYMMDD')||'-'||lpad(v_seq::text,4,'0'),today,i.id,rec.id,(p_input->>'personId')::uuid,i.currency,
      rec.amount_minor,rec.method,b.actor)
    RETURNING * INTO t;
  -- Decided again after the last write: a payment-record grant revoked while this waited commits nothing.
  IF hon.pos_tuition_actor(p_subject,b.school) IS DISTINCT FROM b.actor THEN RAISE EXCEPTION 'POS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  -- The same event the Billing page emits for a recorded payment (0240), so anything that follows paid bills sees it.
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(b.org,b.school,'billing.invoice.payment_recorded',1,'INVOICE',i.id,i.version,v_request,v_request,
      jsonb_build_object('payment',hon.invoice_payment_json(rec),'invoice',hon.invoice_balance_json(i)));
  RETURN hon.pos_finish(p_subject,false,b.actor,b.org,b.school,'tuition',p_key,'pos.tuition.recorded','POS_TUITION_PAYMENT',t.id,1,prior,
    jsonb_build_object('paymentId',t.id,'receiptNumber',t.receipt_number,'invoiceId',i.id,'paymentRecordId',rec.id,'personId',t.person_id,
      'currency',t.currency,'amountMinor',t.amount_minor,'method',t.method,'invoiceStatus',i.status::text),
    jsonb_build_object('payment',hon.pos_tuition_json(t),'bill',hon.pos_tuition_bill_json(i),'replayed',false));
END $$;

-- Input: exactly {schoolId, saleId, personId}. A sale with no contact gets this contact, once. Returns {sale, replayed}.
CREATE FUNCTION hon.assign_pos_sale_person(p_subject text,p_input jsonb,p_key uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE b record; sale hon.pos_sales%ROWTYPE; had_name boolean;
BEGIN
  IF NOT hon.pos_keys_ok(p_input,ARRAY['schoolId','saleId','personId'],ARRAY[]::text[])
    OR NOT hon.pos_uuid_ok(p_input->'saleId',false) OR NOT hon.pos_uuid_ok(p_input->'personId',false) THEN
    RAISE EXCEPTION 'POS_INVALID' USING ERRCODE='22023'; END IF;
  SELECT * INTO b FROM hon.pos_begin(p_subject,'assign',p_input,p_key,false);
  IF b.replay IS NOT NULL THEN RETURN b.replay||jsonb_build_object('replayed',true); END IF;
  SELECT * INTO sale FROM hon.pos_sales WHERE id=(p_input->>'saleId')::uuid AND organization_id=b.org AND school_id=b.school FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'POS_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM 1 FROM hon.people WHERE id=(p_input->>'personId')::uuid AND organization_id=b.org AND school_id=b.school FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'POS_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF sale.person_id IS NOT NULL THEN RAISE EXCEPTION 'POS_SALE_ALREADY_ASSIGNED' USING ERRCODE='40001'; END IF;
  had_name:=sale.walk_in_name IS NOT NULL;
  UPDATE hon.pos_sales SET person_id=(p_input->>'personId')::uuid,walk_in_name=NULL WHERE id=sale.id RETURNING * INTO sale;
  RETURN hon.pos_finish(p_subject,false,b.actor,b.org,b.school,'assign',p_key,'pos.sale.assigned','POS_SALE',sale.id,1,
    jsonb_build_object('saleId',sale.id,'personId',NULL,'hadWalkInName',had_name),
    jsonb_build_object('saleId',sale.id,'receiptNumber',sale.receipt_number,'personId',sale.person_id),
    jsonb_build_object('sale',hon.pos_sale_json(sale),'replayed',false));
END $$;

COMMENT ON TABLE hon.pos_tuition_payments IS
'0803 POS receipts for tuition taken at the register: one per 0240 payment record, never changed. Private.';

DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_pos_tuition(text,uuid,uuid)','hon.read_pos_tuition_payments(text,uuid,date,date)',
    'hon.record_pos_tuition_payment(text,jsonb,uuid)','hon.assign_pos_sale_person(text,jsonb,uuid)'];
  fns text[]:=ARRAY['hon.guard_pos_tuition_payment()','hon.pos_tuition_bill_of(hon.invoices,uuid)','hon.pos_tuition_person_name(uuid)',
    'hon.pos_tuition_bill_json(hon.invoices)','hon.pos_tuition_json(hon.pos_tuition_payments)','hon.pos_tuition_actor(text,uuid)'];
BEGIN
  REVOKE ALL ON TABLE hon.pos_tuition_payments FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.pos_tuition_payments FROM %I',r); END LOOP;
  FOREACH f IN ARRAY fns||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

COMMIT;
