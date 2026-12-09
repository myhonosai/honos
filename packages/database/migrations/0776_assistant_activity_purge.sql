BEGIN;

-- 0776 (coordinator 2026-12-09; #814 review P3, before switch-on). Doc: docs/architecture/OUTSIDE_AI_ASSISTANTS.md ("0776").
-- assistant_activity rows older than 90 days and call windows older than 2 days were only removed when the same connection
-- made its next call, so a connection that was disconnected (or simply went quiet) kept its log forever. This adds one
-- purge the communication worker runs about once an hour: it removes, across all connections, up to p_limit activity rows
-- older than 90 days and up to p_limit call windows older than 2 days, oldest first, and answers the counts. Nothing else
-- changes; the per-call cleanup in assistant_tool_call stays.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regclass('hon.assistant_activity') IS NULL OR to_regclass('hon.assistant_call_windows') IS NULL THEN
    RAISE EXCEPTION '0776 requires 0768'; END IF;
END $$;

-- The purge looks rows up by age across connections, which the (connection_id, at) index cannot serve.
CREATE INDEX assistant_activity_at_idx ON hon.assistant_activity(at);
CREATE INDEX assistant_call_windows_start_idx ON hon.assistant_call_windows(window_start);

CREATE FUNCTION hon.purge_assistant_activity(p_limit integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE n_activity integer; n_windows integer; lim integer;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 50000 THEN RAISE EXCEPTION 'INVALID_LIMIT' USING ERRCODE='22023'; END IF;
  lim := p_limit;
  -- A second API instance running the same tick skips instead of waiting on the first one's deletes.
  IF NOT pg_try_advisory_xact_lock(hashtext('hon.purge_assistant_activity')) THEN
    RETURN jsonb_build_object('activity', 0, 'windows', 0, 'skipped', true); END IF;
  DELETE FROM hon.assistant_activity WHERE id IN (
    SELECT id FROM hon.assistant_activity WHERE at < clock_timestamp()-interval '90 days' ORDER BY at LIMIT lim);
  GET DIAGNOSTICS n_activity = ROW_COUNT;
  DELETE FROM hon.assistant_call_windows WHERE ctid IN (
    SELECT ctid FROM hon.assistant_call_windows WHERE window_start < clock_timestamp()-interval '2 days' ORDER BY window_start LIMIT lim);
  GET DIAGNOSTICS n_windows = ROW_COUNT;
  RETURN jsonb_build_object('activity', n_activity, 'windows', n_windows);
END $$;

-- Only the communication worker runs it (013 grants it); no runtime, client or other worker role.
DO $$ DECLARE r text; BEGIN
  REVOKE ALL ON FUNCTION hon.purge_assistant_activity(integer) FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.purge_assistant_activity(integer) FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.purge_assistant_activity(integer) TO hon_communication_worker;
  END IF;
END $$;

COMMIT;
