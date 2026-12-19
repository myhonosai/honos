BEGIN;

-- School email open tracking (0792, allocated by the coordinator 2026-12-15). Owner (David, 2026-12-15) approved the Manus
-- CRM gap list item 9: "Open tracking for blasts and one-person emails, shown as Opened on the recipient list. Apple Mail
-- makes some opens look real when they aren't, so it stays a rough guide." This supersedes the 2026-11-28 note that only HQ
-- blasts are tracked (0712); clicks stay untracked for school email.
-- Spec: docs/architecture/SCHOOL_EMAIL_OPENS.md.
-- Rules:
--   O1  hon.communication_email_opens keeps the FIRST open of one school email delivery: delivery, message, school and time,
--       the provider event id only for replay. No address, device, IP, location or link. Insert-only (no update, delete or
--       truncate), forced RLS.
--   O2  Only the communication worker records an open (hon.record_school_email_open), from SendGrid's signed event webhook:
--       the delivery must be this provider's EMAIL delivery with the same provider message id, already ACCEPTED or DELIVERED.
--       Anything else is IGNORED (the provider never retries for it); a bad value raises 22023. Replays are REPLAYED.
--   O3  The runtime reads opens of its own school only (tenant RLS policy, SELECT only), for one-person email.
--   O4  hon.read_school_blast_opens(subject, blast) gives a sent blast's opened count and who opened (person and first time),
--       with the same live marketing.blast.read authority as 0716, checked before and after the read; at most 2000 people.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication)) THEN
    RAISE EXCEPTION 'Email opens require a restricted runtime'; END IF;
  IF to_regclass('hon.communication_deliveries') IS NULL OR to_regprocedure('hon.read_school_blast_recipients(text,uuid)') IS NULL
    OR to_regprocedure('hon.require_school_blast_actor(text,text)') IS NULL THEN
    RAISE EXCEPTION '0792 requires 0243 and 0716'; END IF;
END $$;

-- O1
CREATE TABLE hon.communication_email_opens (
  delivery_id uuid PRIMARY KEY REFERENCES hon.communication_deliveries(id) ON DELETE RESTRICT,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  message_id uuid NOT NULL,
  provider_event_id text NOT NULL CHECK (provider_event_id ~ '^[A-Za-z0-9._:@<>+=-]{1,200}$'),
  first_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (message_id, organization_id, school_id) REFERENCES hon.communication_messages(id, organization_id, school_id) ON DELETE RESTRICT
);
CREATE INDEX communication_email_opens_message_idx ON hon.communication_email_opens (organization_id, school_id, message_id);

CREATE FUNCTION hon.guard_communication_email_open() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  RAISE EXCEPTION 'Email opens are insert-only' USING ERRCODE='42501';
END $$;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.communication_email_opens FOR EACH ROW EXECUTE FUNCTION hon.guard_communication_email_open();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.communication_email_opens FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_communication_email_open();
ALTER TABLE hon.communication_email_opens ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.communication_email_opens FORCE ROW LEVEL SECURITY;
-- O3
CREATE POLICY communication_email_opens_tenant_read ON hon.communication_email_opens FOR SELECT
  USING (organization_id = hon.current_organization_id() AND school_id = hon.current_school_id());

-- O2
CREATE FUNCTION hon.record_school_email_open(p_provider text, p_provider_event_id text, p_provider_message_id text, p_hon_delivery_id uuid,
  p_occurred_at timestamptz) RETURNS TABLE (outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
#variable_conflict use_column
DECLARE d hon.communication_deliveries;
BEGIN
  IF p_provider IS NULL OR p_provider NOT IN ('FAKE','SENDGRID') OR p_hon_delivery_id IS NULL
    OR p_provider_event_id IS NULL OR p_provider_event_id !~ '^[A-Za-z0-9._:@<>+=-]{1,200}$'
    OR p_provider_message_id IS NULL OR p_provider_message_id !~ '^[A-Za-z0-9._:@<>+=-]{1,200}$'
    OR p_occurred_at IS NULL OR p_occurred_at > now() + interval '10 minutes' OR p_occurred_at < now() - interval '90 days' THEN
    RAISE EXCEPTION 'School email open is invalid.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO d FROM hon.communication_deliveries x
  WHERE x.id = p_hon_delivery_id AND x.provider = p_provider AND x.provider_message_id = p_provider_message_id
    AND x.channel = 'EMAIL' AND x.status IN ('ACCEPTED','DELIVERED');
  IF NOT FOUND THEN outcome := 'IGNORED'; RETURN NEXT; RETURN; END IF;
  INSERT INTO hon.communication_email_opens (delivery_id, organization_id, school_id, message_id, provider_event_id, first_at)
  VALUES (d.id, d.organization_id, d.school_id, d.message_id, p_provider_event_id, p_occurred_at) ON CONFLICT (delivery_id) DO NOTHING;
  outcome := CASE WHEN FOUND THEN 'RECORDED' ELSE 'REPLAYED' END;
  RETURN NEXT;
END $$;

-- O4
CREATE FUNCTION hon.read_school_blast_opens(subject text, blast uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; b hon.school_blasts%ROWTYPE; items jsonb; total integer;
BEGIN
  IF blast IS NULL THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  actor:=hon.require_school_blast_actor(subject,'marketing.blast.read');
  SELECT * INTO b FROM hon.school_blasts x WHERE x.id=blast AND x.organization_id=org AND x.school_id=school;
  IF NOT FOUND THEN RAISE EXCEPTION 'BLAST_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT count(*)::integer, coalesce(jsonb_agg(jsonb_build_object('personId',y.person_id,'openedAt',to_char(y.first_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      ORDER BY y.first_at,y.person_id) FILTER (WHERE y.n<=2000),'[]'::jsonb)
    INTO total, items
  FROM (SELECT r.person_id,o.first_at,row_number() OVER (ORDER BY o.first_at,r.person_id) AS n
    FROM hon.school_blast_recipients r
    JOIN hon.communication_deliveries d ON d.message_id=r.message_id AND d.organization_id=r.organization_id AND d.school_id=r.school_id
    JOIN hon.communication_email_opens o ON o.delivery_id=d.id
    WHERE r.blast_id=b.id AND r.organization_id=org AND r.school_id=school AND r.outcome='QUEUED') y;
  IF hon.require_school_blast_actor(subject,'marketing.blast.read') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_BLAST_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('blastId',b.id,'channel',b.channel,'opened',total,'items',items);
END $$;

-- Privileges: the table is readable by the runtime only through the tenant policy; the record function is the worker's
-- (013 grants it); the guard is private; the blast read is the runtime's one new entry point.
DO $$ DECLARE r text; f text; BEGIN
  REVOKE ALL ON TABLE hon.communication_email_opens FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.communication_email_opens FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_communication_email_open()','hon.record_school_email_open(text,text,text,uuid,timestamptz)','hon.read_school_blast_opens(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT SELECT ON TABLE hon.communication_email_opens TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.read_school_blast_opens(text,uuid) TO hon_runtime;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.record_school_email_open(text,text,text,uuid,timestamptz) TO hon_communication_worker;
  END IF;
END $$;
COMMIT;
