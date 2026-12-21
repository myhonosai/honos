BEGIN;

-- 0817 (allocated by the coordinator 2026-12-21, after 0816): SQ-3 of live Square tuition (docs/architecture/SQUARE_LIVE_TUITION.md).
-- A Square one-time payment (checkout page, walk-in kiosk, point of sale, parent invoice) is a payment link on the
-- school's own seller account, so the 0529 one-time payment service needs the school's sealed OAuth token too:
--   * read_school_pay_once_credential(payment): the sealed credential of that OPEN or PROCESSING payment's own connection;
--   * rotate_school_pay_once_credential(payment, p): store a renewed token for it (0529's code-owned recorder, audited).
-- And so a school that only takes card-link updates never runs out of a live token (review P3 on #896):
--   * rotate_school_pay_card_link_credential(token, p): an open card link stores a renewed token of its card-link
--     connection (0788's code-owned card link principal, audited).
-- Like 0529 and 0788, these hold no authority of their own: the payment id and the link token are the key, and the
-- callers (each with its own route and permission) opened them. Only a connected connection's live credential is served
-- or renewed; nothing is destroyed; the API opens the token in memory with its vault key and the database never sees it.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HON Square one-time credential use requires a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.school_pay_use_credential(uuid,uuid,uuid)') IS NULL OR to_regprocedure('hon.read_school_pay_once(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Apply migrations 0529 and 0816 first'; END IF;
END $$;

-- The open or in-flight one-time payment (locked for a rotation), or an exception.
CREATE FUNCTION hon.school_pay_once_credential_payment(payment uuid,lock boolean) RETURNS hon.school_pay_once
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE x hon.school_pay_once%ROWTYPE;
BEGIN
  IF payment IS NULL THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  IF lock THEN SELECT * INTO x FROM hon.school_pay_once p WHERE p.id=payment FOR SHARE;
  ELSE SELECT * INTO x FROM hon.school_pay_once p WHERE p.id=payment; END IF;
  IF NOT FOUND OR x.state NOT IN ('OPEN','PROCESSING') THEN RAISE EXCEPTION 'SCHOOL_PAY_ONCE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN x;
END $$;

CREATE FUNCTION hon.read_school_pay_once_credential(payment uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE x hon.school_pay_once%ROWTYPE;
BEGIN
  x:=hon.school_pay_once_credential_payment(payment,false);
  RETURN hon.school_pay_use_credential(x.connection_id,x.organization_id,x.school_id);
END $$;

CREATE FUNCTION hon.rotate_school_pay_once_credential(payment uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE x hon.school_pay_once%ROWTYPE;
BEGIN
  x:=hon.school_pay_once_credential_payment(payment,true);
  RETURN hon.school_pay_use_credential_rotate(x.connection_id,x.organization_id,x.school_id,'00000000-0000-4000-8000-000000000529','SYSTEM_SERVICE',
    p,gen_random_uuid(),x.id);
END $$;

-- An open card link renews its card-link connection's token (the same connection 0816's read serves).
CREATE FUNCTION hon.rotate_school_pay_card_link_credential(p_token text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE l hon.school_pay_card_links; conn uuid;
BEGIN
  l:=hon.school_pay_card_link_open(p_token,false);
  IF l.id IS NULL OR l.state<>'OPEN' OR l.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'SCHOOL_PAY_CARD_LINK_GONE' USING ERRCODE='P0002'; END IF;
  conn:=hon.school_pay_card_link_connection(l.organization_id,l.school_id);
  IF conn IS NULL THEN RAISE EXCEPTION 'SCHOOL_PAY_CONNECTION_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN hon.school_pay_use_credential_rotate(conn,l.organization_id,l.school_id,'00000000-0000-4000-8000-000000000788','PUBLIC_API',
    p,gen_random_uuid(),l.id);
END $$;

-- ---------- ACLs: helper private; three entry points for the runtime only ----------
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.school_pay_once_credential_payment(uuid,boolean)','hon.read_school_pay_once_credential(uuid)',
    'hon.rotate_school_pay_once_credential(uuid,jsonb)','hon.rotate_school_pay_card_link_credential(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_pay_once_credential(uuid),hon.rotate_school_pay_once_credential(uuid,jsonb),
      hon.rotate_school_pay_card_link_credential(text,jsonb) TO hon_runtime;
  END IF;
END $$;

COMMIT;
