BEGIN;

-- 0818 (allocated by the coordinator 2026-12-21, after 0817): a review P3 on #897 (SQ-3 of live Square tuition).
-- A Square one-time payment is a payment link that never expires by itself; HON closes it (deletes the link) with the
-- school's token. Disconnecting destroys that token and revokes HON's access, so a link still open then would stay
-- payable on Square while HON could never see or settle it (and staff might charge the family again). So a token
-- provider's connection that still works (connected) cannot end while one of its one-time payments was sent to the
-- processor and is not settled (OPEN with a session start, or PROCESSING). Those settle by themselves within minutes
-- (0529 confirms or expires them), then the disconnect goes through. A connection already needing reauthorization ends
-- as before (HON cannot reach the link either way).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HON Square disconnect guard requires a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.read_school_pay_once_credential(uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0817 first'; END IF;
END $$;

CREATE FUNCTION hon.guard_school_pay_disconnect_open_once() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF NEW.state IN ('DISCONNECTED','ABANDONED') AND OLD.state IN ('CONNECTED_ACTIVE','CONNECTED_RESTRICTED')
    AND EXISTS(SELECT 1 FROM hon.school_pay_provider_credentials r WHERE r.provider_code=OLD.provider_code)
    AND EXISTS(SELECT 1 FROM hon.school_pay_once p WHERE p.connection_id=OLD.id
      AND (p.state='PROCESSING' OR (p.state='OPEN' AND p.surface IS NOT NULL))) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_ONCE_OPEN' USING ERRCODE='40001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER school_pay_connection_open_once_guard BEFORE UPDATE OF state ON hon.school_pay_connections
  FOR EACH ROW EXECUTE FUNCTION hon.guard_school_pay_disconnect_open_once();

DO $$ DECLARE r text; BEGIN
  REVOKE ALL ON FUNCTION hon.guard_school_pay_disconnect_open_once() FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.guard_school_pay_disconnect_open_once() FROM %I',r); END LOOP;
END $$;

COMMIT;
