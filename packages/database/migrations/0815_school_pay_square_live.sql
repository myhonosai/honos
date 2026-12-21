BEGIN;

-- 0815 (allocated by the coordinator 2026-12-21, after 0814): live tuition on Square next to Stripe Connect.
-- Owner ask: David, 2026-12-21 06:35Z, "I want way to connect square as well". Spec: docs/architecture/SQUARE_LIVE_TUITION.md.
--   * A Square connection may open in LIVE mode (0784 allowed LIVE on STRIPE_CONNECT only). The mode still comes from the
--     HQ owner's tuition switch, an API of the other mode is still refused (SCHOOL_PAY_MODE_MISMATCH), and a connection
--     keeps its mode for good (0258 guard). The 0258 provider registry is unchanged (live_allowed stays false there; which
--     providers may open LIVE is fixed in the CHECK and the start function).
--   * Nothing else changes: charges, one-time payments, webhooks and reconcile already match by connection mode.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HON live Square tuition requires a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.school_pay_program_mode()') IS NULL THEN RAISE EXCEPTION 'Apply migration 0784 first'; END IF;
END $$;

ALTER TABLE hon.school_pay_connections DROP CONSTRAINT school_pay_connections_mode_check;
ALTER TABLE hon.school_pay_connections ADD CONSTRAINT school_pay_connections_mode_check
  CHECK (mode IN ('TEST','LIVE') AND (mode = 'TEST' OR provider_code IN ('STRIPE_CONNECT','SQUARE')));

CREATE OR REPLACE FUNCTION hon.start_school_payment_connection(subject text, p jsonb, key text, request uuid, correlation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'hon'
AS $function$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; replay jsonb; c hon.school_pay_connections%ROWTYPE; m text;
BEGIN
  -- 0784: the API sends the mode it runs in ("mode"); an older API that does not is still served in the switch's mode.
  IF NOT hon.school_pay_args_ok(subject,NULL,p,key,request,correlation,ARRAY['providerCode'],ARRAY['providerCode','mode'])
    OR jsonb_typeof(p->'providerCode') IS DISTINCT FROM 'string' OR p->>'providerCode' !~ '^[A-Z][A-Z0-9_]{1,39}$'
    OR (p ? 'mode' AND (jsonb_typeof(p->'mode') IS DISTINCT FROM 'string' OR p->>'mode' NOT IN ('TEST','LIVE'))) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  fp:=encode(sha256(convert_to(jsonb_build_object('operation','school_pay.connection.start','input',p)::text,'UTF8')),'hex');
  replay:=hon.school_pay_command_begin(subject,key,fp);
  actor:=hon.require_school_pay_actor(subject,'school_pay.connection.manage');
  IF replay IS NOT NULL THEN RETURN jsonb_build_object('receipt',replay,'replayed',true); END IF;
  -- 0784: a new connection opens in the mode of the HQ owner's tuition switch. 0815: LIVE on Stripe Connect or Square.
  m:=hon.school_pay_program_mode();
  -- An API in the other mode never opens a connection it could not onboard (a test server while tuition is live, or the reverse).
  IF p ? 'mode' AND p->>'mode'<>m THEN RAISE EXCEPTION 'SCHOOL_PAY_MODE_MISMATCH' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.school_pay_providers v WHERE v.code=p->>'providerCode' AND CASE WHEN m='LIVE' THEN v.code IN ('STRIPE_CONNECT','SQUARE') ELSE v.test_supported END) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_PROVIDER_UNAVAILABLE' USING ERRCODE='22023'; END IF;
  LOCK TABLE hon.school_pay_connections IN ROW EXCLUSIVE MODE;
  PERFORM 1 FROM hon.schools s WHERE s.id=school AND s.organization_id=org FOR NO KEY UPDATE;
  IF EXISTS(SELECT 1 FROM hon.school_pay_connections x WHERE x.school_id=school AND x.provider_code=p->>'providerCode' AND x.ended_at IS NULL) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_CONNECTION_EXISTS' USING ERRCODE='40001'; END IF;
  INSERT INTO hon.school_pay_connections(organization_id,school_id,provider_code,mode,started_by_principal_id)
    VALUES(org,school,p->>'providerCode',m,actor) RETURNING * INTO c;
  RETURN jsonb_build_object('receipt',hon.school_pay_command_finish(subject,key,actor,c,'STARTED','school_pay.connection.start',NULL,request,correlation),'replayed',false);
END $function$;

COMMIT;
