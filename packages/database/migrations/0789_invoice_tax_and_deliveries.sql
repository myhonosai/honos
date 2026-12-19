BEGIN;

-- 0789 Invoices: tax and delivery history (coordinator-allocated 2026-12-15; owner David 2026-12-15 23:33Z approved the
-- Manus CRM gap list, item 2; spec docs/architecture/SIMPLE_INVOICES.md "0789"). Builds on 0558 simple invoices.
-- * TAX: the create command takes an optional tax {label, rateBp 1..5000} and a taxable flag per item. The tax is the sum
--   of the taxable items times the rate, rounded half up to the minor unit, and the invoice total includes it
--   (subtotal_minor = total_minor, discount 0, as 0558 stores them). hon.invoice_taxes keeps the label, rate, taxable
--   amount and tax; like the 0558 rows it is written only while the invoice is a DRAFT and never changed. The detail read
--   adds 'taxable':true to taxed items and a 'tax' object only when an invoice has tax, so older invoices read exactly as
--   before. Without tax the command behaves exactly as 0558.
-- * DELIVERY HISTORY: after staff email or text an invoice through the existing message commands, the page records which
--   queued message carried it. hon.record_invoice_delivery accepts only a QUEUED email or text of this school that the same
--   staff member queued in the last day to the invoice's payer; hon.read_school_invoice_deliveries lists them with the
--   current delivery status (0424 rules). Recording sends nothing and changes no message.
-- Duplicate and Record payment on the Invoices page reuse the 0558 create and 0240 payment commands, no change here.
-- No money moves: nothing here charges, sends, calls a provider, changes a membership or runs an automation.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication)) THEN
    RAISE EXCEPTION '0789 requires a restricted runtime'; END IF;
  IF to_regprocedure('hon.create_simple_invoice(text,jsonb,text,uuid,uuid)') IS NULL OR to_regclass('hon.invoice_line_items') IS NULL
    OR to_regprocedure('hon.contact_message_delivery_state(hon.communication_messages)') IS NULL
    OR to_regclass('hon.communication_deliveries') IS NULL OR to_regprocedure('hon.require_tuition_reader(text)') IS NULL THEN
    RAISE EXCEPTION '0789 requires 0240, 0243, 0424 and 0558'; END IF;
END $$;

ALTER TABLE hon.invoice_line_items ADD COLUMN taxable boolean NOT NULL DEFAULT false;

CREATE TABLE hon.invoice_taxes (
  invoice_id uuid PRIMARY KEY REFERENCES hon.invoices(id) ON DELETE RESTRICT,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 40 AND btrim(label)=label AND label !~ '[\x01-\x1f\x7f]'),
  rate_bp integer NOT NULL CHECK (rate_bp BETWEEN 1 AND 5000),
  taxable_minor bigint NOT NULL CHECK (taxable_minor BETWEEN 1 AND 2147483647),
  tax_minor bigint NOT NULL CHECK (tax_minor=(taxable_minor*rate_bp+5000)/10000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT
);
CREATE TRIGGER invoice_taxes_guard BEFORE INSERT OR UPDATE OR DELETE ON hon.invoice_taxes
  FOR EACH ROW EXECUTE FUNCTION hon.guard_invoice_simple_rows();
CREATE TRIGGER invoice_taxes_truncate_guard BEFORE TRUNCATE ON hon.invoice_taxes
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_invoice_simple_rows();

CREATE TABLE hon.invoice_deliveries (
  message_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  invoice_id uuid NOT NULL REFERENCES hon.invoices(id) ON DELETE RESTRICT,
  channel text NOT NULL CHECK (channel IN ('EMAIL','SMS')),
  recorded_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT
);
CREATE INDEX invoice_deliveries_invoice_idx ON hon.invoice_deliveries(organization_id,school_id,invoice_id,recorded_at DESC);

-- Delivery rows are only added; demo data removal may delete the demo rows it registered (the 0459 rule).
CREATE FUNCTION hon.guard_invoice_delivery() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='DELETE' AND hon.demo_data_removal_allows(TG_TABLE_NAME,to_jsonb(OLD)) THEN RETURN OLD; END IF; -- school demo data (0459 rule) may go
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'INVOICE_DELIVERY_APPEND_ONLY' USING ERRCODE='55000'; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.invoices i WHERE i.id=NEW.invoice_id AND i.organization_id=NEW.organization_id AND i.school_id=NEW.school_id)
    OR NOT EXISTS(SELECT 1 FROM hon.communication_messages m WHERE m.id=NEW.message_id AND m.organization_id=NEW.organization_id
      AND m.school_id=NEW.school_id AND m.channel::text=NEW.channel) THEN
    RAISE EXCEPTION 'INVOICE_DELIVERY_APPEND_ONLY' USING ERRCODE='55000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_deliveries_guard BEFORE INSERT OR UPDATE OR DELETE ON hon.invoice_deliveries
  FOR EACH ROW EXECUTE FUNCTION hon.guard_invoice_delivery();
CREATE TRIGGER invoice_deliveries_truncate_guard BEFORE TRUNCATE ON hon.invoice_deliveries
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_invoice_delivery();

ALTER TABLE hon.invoice_taxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.invoice_taxes FORCE ROW LEVEL SECURITY;
ALTER TABLE hon.invoice_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.invoice_deliveries FORCE ROW LEVEL SECURITY;
REVOKE ALL ON hon.invoice_taxes, hon.invoice_deliveries FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON hon.invoice_taxes, hon.invoice_deliveries FROM %I',r);
  END LOOP;
END $$;

-- The printable view (0558) with the 0789 tax: 'taxable':true on taxed items and 'tax' only when the invoice has tax.
CREATE OR REPLACE FUNCTION hon.simple_invoice_detail_json(i hon.invoices,can_issue boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object(
    'invoice',hon.invoice_balance_json(i)||jsonb_build_object('createdAt',to_char(i.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
    'number',upper(left(i.id::text,8)),
    'localToday',to_char(hon.membership_school_today(),'YYYY-MM-DD'),
    'timezone',s.timezone,
    'canIssue',can_issue,
    'items',coalesce((SELECT jsonb_agg(jsonb_build_object('position',x.position,'description',x.description,'quantity',x.quantity,
        'unitAmountMinor',x.unit_amount_minor,'amountMinor',x.amount_minor)
        ||CASE WHEN x.taxable THEN jsonb_build_object('taxable',true) ELSE '{}'::jsonb END ORDER BY x.position)
      FROM hon.invoice_line_items x WHERE x.invoice_id=i.id AND x.organization_id=i.organization_id AND x.school_id=i.school_id),'[]'::jsonb),
    'note',d.note,
    'billTo',jsonb_build_object('personId',p.id,'name',left(nullif(btrim(coalesce(p.given_name,'')||' '||coalesce(p.family_name,'')),''),200),
      'email',left(p.email::text,320),'phone',left(p.phone_e164,40)),
    'from',jsonb_build_object('schoolName',left(s.name,200),
      'addressLines',coalesce((SELECT jsonb_agg(line ORDER BY n) FROM (VALUES
          (1,l.address_line1),(2,l.address_line2),
          (3,nullif(concat_ws(' ',nullif(concat_ws(', ',l.city,l.region_code),''),l.postal_code),'')),
          (4,l.country_code)) v(n,line) WHERE line IS NOT NULL),'[]'::jsonb),
      'phone',d.pay_to_phone,'email',d.pay_to_email),
    'howToPay',jsonb_build_object('inApp',hon.school_pay_once_provider(i.organization_id,i.school_id) IS NOT NULL,
      'otherWays',d.other_ways_to_pay))
    ||coalesce((SELECT jsonb_build_object('tax',jsonb_build_object('label',t.label,'rateBp',t.rate_bp,'taxableMinor',t.taxable_minor,
        'amountMinor',t.tax_minor))
      FROM hon.invoice_taxes t WHERE t.invoice_id=i.id AND t.organization_id=i.organization_id AND t.school_id=i.school_id),'{}'::jsonb)
  FROM hon.schools s
  LEFT JOIN hon.school_locations l ON l.school_id=s.id AND l.organization_id=s.organization_id
  LEFT JOIN hon.invoice_details d ON d.invoice_id=i.id AND d.organization_id=i.organization_id AND d.school_id=i.school_id
  LEFT JOIN hon.billing_accounts b ON b.id=i.billing_account_id AND b.organization_id=i.organization_id AND b.school_id=i.school_id
  LEFT JOIN hon.people p ON p.id=b.responsible_person_id AND p.organization_id=i.organization_id AND p.school_id=i.school_id
  WHERE s.id=i.school_id AND s.organization_id=i.organization_id
$$;

-- The create command (0558) with the optional 0789 tax; everything else is unchanged.
CREATE OR REPLACE FUNCTION hon.create_simple_invoice(subject text,p jsonb,key text,request uuid,correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; issuer uuid; fp text;
  reserved boolean; prior hon.idempotency_records%ROWTYPE; account hon.billing_accounts%ROWTYPE; due date; tz text; today date;
  item jsonb; n integer:=0; total bigint:=0; taxable bigint:=0; tax bigint:=0; rate integer; i hon.invoices%ROWTYPE; created jsonb; result jsonb; want_issue boolean;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR NOT hon.membership_command_args_ok(subject,key,request,correlation)
    OR NOT p ?& ARRAY['billingAccountId','dueDate','items','issue']
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) x WHERE x NOT IN ('billingAccountId','dueDate','items','issue','payToPhone','payToEmail','otherWaysToPay','note','tax'))
    OR jsonb_typeof(p->'billingAccountId') IS DISTINCT FROM 'string' OR p->>'billingAccountId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR jsonb_typeof(p->'issue') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(p->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'items') NOT BETWEEN 1 AND 30
    OR (p ? 'payToPhone' AND NOT (hon.simple_invoice_text_ok(p->'payToPhone',40,false) AND p->>'payToPhone' ~ '^[0-9+()\-. ]{3,40}$' AND p->>'payToPhone' ~ '[0-9]'))
    OR (p ? 'payToEmail' AND NOT (hon.simple_invoice_text_ok(p->'payToEmail',200,false) AND p->>'payToEmail' ~ '^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{1,63}$'))
    OR (p ? 'otherWaysToPay' AND NOT hon.simple_invoice_text_ok(p->'otherWaysToPay',500,true))
    OR (p ? 'note' AND NOT hon.simple_invoice_text_ok(p->'note',1000,true))
    OR (p ? 'tax' AND NOT (jsonb_typeof(p->'tax')='object' AND p->'tax' ?& ARRAY['label','rateBp']
      AND NOT EXISTS(SELECT 1 FROM jsonb_object_keys(p->'tax') x WHERE x NOT IN ('label','rateBp'))
      AND hon.simple_invoice_text_ok(p->'tax'->'label',40,false)
      AND jsonb_typeof(p->'tax'->'rateBp')='number' AND (p->'tax'->'rateBp')::text ~ '^[1-9][0-9]{0,3}$' AND (p->'tax'->>'rateBp')::integer<=5000)) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p->'items') LOOP
    IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR NOT item ?& ARRAY['description','quantity','unitAmountMinor']
      OR EXISTS(SELECT 1 FROM jsonb_object_keys(item) x WHERE x NOT IN ('description','quantity','unitAmountMinor','taxable'))
      OR (item ? 'taxable' AND (jsonb_typeof(item->'taxable') IS DISTINCT FROM 'boolean' OR NOT p ? 'tax'))
      OR NOT hon.simple_invoice_text_ok(item->'description',200,false)
      OR jsonb_typeof(item->'quantity') IS DISTINCT FROM 'number' OR (item->'quantity')::text !~ '^[1-9][0-9]{0,3}$' OR (item->>'quantity')::integer>1000
      OR jsonb_typeof(item->'unitAmountMinor') IS DISTINCT FROM 'number' OR (item->'unitAmountMinor')::text !~ '^(0|[1-9][0-9]{0,8})$'
      OR (item->>'unitAmountMinor')::bigint>100000000 THEN
      RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
    total:=total+(item->>'quantity')::bigint*(item->>'unitAmountMinor')::bigint;
    IF coalesce((item->>'taxable')::boolean,false) THEN taxable:=taxable+(item->>'quantity')::bigint*(item->>'unitAmountMinor')::bigint; END IF;
  END LOOP;
  -- 0789: tax on the items marked taxable, rounded half up to the minor unit; the invoice total includes it.
  IF p ? 'tax' THEN
    rate:=(p->'tax'->>'rateBp')::integer;
    IF taxable<1 OR taxable>2147483647 THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
    tax:=(taxable*rate+5000)/10000; total:=total+tax;
  END IF;
  IF total<1 OR total>2147483647 THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  due:=hon.membership_pause_date(p->'dueDate');
  want_issue:=(p->>'issue')::boolean;

  fp:=encode(sha256(convert_to(jsonb_build_object('operation','billing.invoice.simple.create','input',p)::text,'UTF8')),'hex');
  actor:=hon.require_tuition_actor(subject,'billing.invoice.create');
  IF want_issue THEN issuer:=hon.require_tuition_actor(subject,'billing.invoice.issue'); END IF;
  INSERT INTO hon.idempotency_records(organization_id,school_id,principal_id,idempotency_key,request_fingerprint,status,expires_at)
    VALUES(org,school,actor,key,fp,'IN_PROGRESS',clock_timestamp()+interval '24 hours')
    ON CONFLICT(organization_id,school_id,principal_id,idempotency_key) DO NOTHING RETURNING true INTO reserved;
  LOCK TABLE hon.users,hon.principals,hon.principal_role_grants,hon.roles,hon.role_permissions,hon.permissions,hon.family_access_grants,
    hon.hq_operator_grants,hon.organizations,hon.schools,hon.organization_entitlements IN SHARE MODE;
  IF hon.require_tuition_actor(subject,'billing.invoice.create') IS DISTINCT FROM actor
    OR (want_issue AND hon.require_tuition_actor(subject,'billing.invoice.issue') IS DISTINCT FROM actor) THEN
    RAISE EXCEPTION 'TUITION_RECEIVABLES_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF NOT coalesce(reserved,false) THEN
    SELECT * INTO prior FROM hon.idempotency_records WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'IDEMPOTENCY_IN_PROGRESS' USING ERRCODE='40001'; END IF;
    IF prior.request_fingerprint<>fp THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE='23505'; END IF;
    IF prior.status<>'COMPLETED' OR jsonb_typeof(prior.response_body) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_IN_PROGRESS' USING ERRCODE='40001'; END IF;
    -- A stored receipt is never returned after a live access loss; the invoice is read again as it is now.
    SELECT * INTO i FROM hon.invoices x WHERE x.id=(prior.response_body->>'invoiceId')::uuid AND x.organization_id=org AND x.school_id=school;
    IF NOT FOUND THEN RAISE EXCEPTION 'IDEMPOTENCY_IN_PROGRESS' USING ERRCODE='40001'; END IF;
    result:=hon.simple_invoice_detail_json(i,hon.simple_invoice_can_issue(subject));
    IF hon.require_tuition_actor(subject,'billing.invoice.create') IS DISTINCT FROM actor THEN
      RAISE EXCEPTION 'TUITION_RECEIVABLES_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('receipt',result,'replayed',true);
  END IF;

  SELECT s.timezone INTO tz FROM hon.schools s WHERE s.id=school AND s.organization_id=org;
  today:=hon.membership_school_today();
  IF due<today-365 OR due>today+366 THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  SELECT * INTO account FROM hon.billing_accounts b WHERE b.id=(p->>'billingAccountId')::uuid AND b.organization_id=org AND b.school_id=school;
  IF NOT FOUND THEN RAISE EXCEPTION 'BILLING_ACCOUNT_NOT_FOUND' USING ERRCODE='P0002'; END IF;

  INSERT INTO hon.invoices(organization_id,school_id,billing_account_id,membership_id,status,currency,subtotal_minor,discount_minor,total_minor,due_at)
    VALUES(org,school,account.id,NULL,'DRAFT',account.currency,total::integer,0,total::integer,
      ((due::timestamp+time '23:59:59') AT TIME ZONE tz)) RETURNING * INTO i;
  FOR item IN SELECT value FROM jsonb_array_elements(p->'items') LOOP
    n:=n+1;
    INSERT INTO hon.invoice_line_items(organization_id,school_id,invoice_id,position,description,quantity,unit_amount_minor,amount_minor,taxable)
      VALUES(org,school,i.id,n,item->>'description',(item->>'quantity')::integer,(item->>'unitAmountMinor')::integer,
        (item->>'quantity')::bigint*(item->>'unitAmountMinor')::bigint,coalesce((item->>'taxable')::boolean,false));
  END LOOP;
  IF p ? 'tax' THEN
    INSERT INTO hon.invoice_taxes(invoice_id,organization_id,school_id,label,rate_bp,taxable_minor,tax_minor)
      VALUES(i.id,org,school,p->'tax'->>'label',rate,taxable,tax);
  END IF;
  INSERT INTO hon.invoice_details(invoice_id,organization_id,school_id,pay_to_phone,pay_to_email,other_ways_to_pay,note)
    VALUES(i.id,org,school,p->>'payToPhone',p->>'payToEmail',p->>'otherWaysToPay',p->>'note');
  created:=jsonb_build_object('invoiceId',i.id,'billingAccountId',i.billing_account_id,'membershipId',NULL,'status','DRAFT',
    'currency',i.currency::text,'subtotalMinor',i.subtotal_minor,'discountMinor',0,'totalMinor',i.total_minor,
    'dueAt',to_char(i.due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'version',i.version,'lineCount',n);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','billing.invoice.create','INVOICE',i.id,NULL,created,'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'billing.invoice.created',1,'INVOICE',i.id,i.version,correlation,request,created);
  IF want_issue THEN
    UPDATE hon.invoices SET status='ISSUED',version=version+1 WHERE id=i.id AND status='DRAFT' AND version=1 RETURNING * INTO i;
    IF NOT FOUND THEN RAISE EXCEPTION 'IDEMPOTENCY_IN_PROGRESS' USING ERRCODE='40001'; END IF;
    INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
      VALUES(org,school,actor,'HUMAN_UI','billing.invoice.issue','INVOICE',i.id,jsonb_build_object('status','DRAFT','version',1),
        jsonb_build_object('invoiceId',i.id,'status','ISSUED','version',i.version),'SUCCEEDED',request,correlation);
    INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
      VALUES(org,school,'billing.invoice.issued',1,'INVOICE',i.id,i.version,correlation,request,
        jsonb_build_object('invoiceId',i.id,'status','ISSUED','version',i.version));
  END IF;
  result:=hon.simple_invoice_detail_json(i,hon.simple_invoice_can_issue(subject));
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=201,response_body=jsonb_build_object('invoiceId',i.id)
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key;
  IF hon.require_tuition_actor(subject,'billing.invoice.create') IS DISTINCT FROM actor
    OR (want_issue AND hon.require_tuition_actor(subject,'billing.invoice.issue') IS DISTINCT FROM actor) THEN
    RAISE EXCEPTION 'TUITION_RECEIVABLES_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;


-- One delivery row for JSON.
CREATE FUNCTION hon.invoice_delivery_json(x hon.invoice_deliveries) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('messageId',x.message_id,'channel',x.channel,
    'recordedAt',to_char(x.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'status',hon.contact_message_delivery_state(m),
    'failureCode',(SELECT d.failure_code FROM hon.communication_deliveries d WHERE d.message_id=m.id))
  FROM hon.communication_messages m WHERE m.id=x.message_id AND m.organization_id=x.organization_id AND m.school_id=x.school_id
$$;

-- Command: record that one queued message carried this invoice. Input p: {invoiceId, messageId}. The message must be a
-- QUEUED email or text of this school, queued by the same staff member in the last day, to the invoice's payer. The same
-- message recorded again for the same invoice is a replay; for another invoice it is refused. Sends nothing.
CREATE FUNCTION hon.record_invoice_delivery(subject text,p jsonb,request uuid,correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); used text; actor uuid;
  i hon.invoices%ROWTYPE; m hon.communication_messages%ROWTYPE; payer uuid; x hon.invoice_deliveries%ROWTYPE; replayed boolean:=false;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR NOT p ?& ARRAY['invoiceId','messageId']
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('invoiceId','messageId'))
    OR jsonb_typeof(p->'invoiceId') IS DISTINCT FROM 'string' OR p->>'invoiceId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR jsonb_typeof(p->'messageId') IS DISTINCT FROM 'string' OR p->>'messageId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR request IS NULL OR correlation IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  used:=hon.require_tuition_reader(subject); actor:=hon.require_tuition_actor(subject,used);
  SELECT * INTO i FROM hon.invoices v WHERE v.id=(p->>'invoiceId')::uuid AND v.organization_id=org AND v.school_id=school;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVOICE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT b.responsible_person_id INTO payer FROM hon.billing_accounts b WHERE b.id=i.billing_account_id AND b.organization_id=org AND b.school_id=school;
  SELECT * INTO m FROM hon.communication_messages c WHERE c.id=(p->>'messageId')::uuid AND c.organization_id=org AND c.school_id=school FOR SHARE;
  IF NOT FOUND OR m.lifecycle<>'QUEUED' OR m.channel::text NOT IN ('EMAIL','SMS') OR m.queued_by_principal_id IS DISTINCT FROM actor
    OR payer IS NULL OR m.recipient_person_id<>payer OR m.created_at<clock_timestamp()-interval '1 day' THEN
    RAISE EXCEPTION 'INVOICE_DELIVERY_NOT_RECORDABLE' USING ERRCODE='22023'; END IF;
  SELECT * INTO x FROM hon.invoice_deliveries d WHERE d.message_id=m.id;
  IF FOUND THEN
    IF x.invoice_id<>i.id OR x.organization_id<>org OR x.school_id<>school THEN RAISE EXCEPTION 'INVOICE_DELIVERY_NOT_RECORDABLE' USING ERRCODE='22023'; END IF;
    replayed:=true;
  ELSE
    INSERT INTO hon.invoice_deliveries(message_id,organization_id,school_id,invoice_id,channel,recorded_by_principal_id)
      VALUES(m.id,org,school,i.id,m.channel::text,actor) RETURNING * INTO x;
    INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
      VALUES(org,school,actor,'HUMAN_UI','billing.invoice.delivery.record','INVOICE',i.id,NULL,
        jsonb_build_object('invoiceId',i.id,'messageId',m.id,'channel',x.channel),'SUCCEEDED',request,correlation);
  END IF;
  IF hon.require_tuition_actor(subject,used) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'TUITION_RECEIVABLES_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('invoiceId',i.id,'delivery',hon.invoice_delivery_json(x),'replayed',replayed);
END $$;

-- Read: the recorded deliveries of one invoice of the current school, newest first (at most 50). Same readers as 0280.
CREATE FUNCTION hon.read_school_invoice_deliveries(subject text,selected uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); used text; actor uuid; result jsonb;
BEGIN
  used:=hon.require_tuition_reader(subject); actor:=hon.require_tuition_actor(subject,used);
  IF selected IS NULL THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.invoices v WHERE v.id=selected AND v.organization_id=org AND v.school_id=school) THEN
    RAISE EXCEPTION 'INVOICE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  result:=jsonb_build_object('invoiceId',selected,'deliveries',coalesce((SELECT jsonb_agg(j ORDER BY at DESC,id DESC) FROM (
    SELECT hon.invoice_delivery_json(d) j,d.recorded_at at,d.message_id id FROM hon.invoice_deliveries d
    WHERE d.invoice_id=selected AND d.organization_id=org AND d.school_id=school ORDER BY d.recorded_at DESC,d.message_id DESC LIMIT 50) s),'[]'::jsonb));
  IF hon.require_tuition_actor(subject,used) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'TUITION_RECEIVABLES_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;

COMMENT ON FUNCTION hon.create_simple_invoice(text,jsonb,text,uuid,uuid) IS
'Direct HUMAN_UI simple invoice (SI1 0558, tax 0789): DRAFT invoice with items (total = their sum plus tax), optionally issued. No money moves.';
COMMENT ON FUNCTION hon.record_invoice_delivery(text,jsonb,uuid,uuid) IS
'Direct HUMAN_UI record of the queued message that carried an invoice (0789). Sends nothing.';
COMMENT ON FUNCTION hon.read_school_invoice_deliveries(text,uuid) IS
'Direct HUMAN_UI read of one current-school invoice''s delivery history (0789). No DML.';

DO $$ DECLARE f text; r text;
  entry text[]:=ARRAY['hon.record_invoice_delivery(text,jsonb,uuid,uuid)','hon.read_school_invoice_deliveries(text,uuid)'];
  fns text[]:=ARRAY['hon.guard_invoice_delivery()','hon.invoice_delivery_json(hon.invoice_deliveries)'];
BEGIN
  FOREACH f IN ARRAY fns||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

COMMIT;
