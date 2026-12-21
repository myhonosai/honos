BEGIN;

-- 0816 (allocated by the coordinator 2026-12-21, after 0815): SQ-2 of live Square tuition (docs/architecture/SQUARE_LIVE_TUITION.md).
-- Square acts on a school's own seller account only with that school's OAuth token, which 0320 keeps API-sealed and lets
-- only an owner (school_pay.connection.manage) read. Saving cards and charging them happen under other authority, so
-- this adds narrow reads of the sealed credential for exactly those paths, and token renewal where a person or the runner
-- is acting:
--   * staff with school_pay.method.manage (save/remove a card) or school_pay.autopay.manage (charge): read + rotate;
--   * the 0760 autopay runner (its INTEGRATION principal, a school it may work for): read + rotate;
--   * an open, unexpired 0788 card link (by token): read only, for the school's card-link connection.
-- A credential is served only for a connected (active or restricted) connection of a token provider in the current
-- school. The API opens it in memory with its vault key; the database never sees plaintext. Rotation keeps the 0320 rules
-- (version + 1, sealed shape, nothing destroyed) and is audited without any secret.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HON Square credential use requires a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.school_pay_card_link_open(text,boolean)') IS NULL OR to_regprocedure('hon.require_school_pay_runner()') IS NULL
    OR to_regprocedure('hon.require_school_pay_method_actor(text,text)') IS NULL OR to_regprocedure('hon.school_pay_credential_input_ok(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Apply migrations 0320, 0321, 0760 and 0788 first'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='school_pay_connections_mode_check'
    AND pg_get_constraintdef(oid) LIKE '%SQUARE%') THEN RAISE EXCEPTION 'Apply migration 0815 first'; END IF;
END $$;

-- The sealed credential of one connected token-provider connection of (org, school), or an exception.
CREATE FUNCTION hon.school_pay_use_credential(selected uuid,org uuid,school uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c hon.school_pay_connections%ROWTYPE; k hon.school_pay_credentials%ROWTYPE;
BEGIN
  SELECT * INTO c FROM hon.school_pay_connections x WHERE x.id=selected AND x.organization_id=org AND x.school_id=school
    AND x.state IN ('CONNECTED_ACTIVE','CONNECTED_RESTRICTED') AND x.ended_at IS NULL AND x.provider_account_ref IS NOT NULL
    AND EXISTS(SELECT 1 FROM hon.school_pay_provider_credentials r WHERE r.provider_code=x.provider_code);
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_PAY_CONNECTION_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT * INTO k FROM hon.school_pay_credentials x WHERE x.connection_id=c.id AND x.destroyed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_PAY_CREDENTIAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN jsonb_build_object('connectionId',c.id,'providerCode',c.provider_code,'accountRef',c.provider_account_ref,'mode',c.mode,
    'keyId',k.key_id,'sealed',k.sealed,'credentialVersion',k.version,
    'accessExpiresAt',to_char(k.access_expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END $$;

-- Store a renewed credential (expectedCredentialVersion >= 1) for a connected connection, audited without the secret.
CREATE FUNCTION hon.school_pay_use_credential_rotate(selected uuid,org uuid,school uuid,actor uuid,src text,k jsonb,request uuid,correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE prior hon.school_pay_credentials%ROWTYPE; next hon.school_pay_credentials%ROWTYPE;
BEGIN
  IF NOT hon.school_pay_credential_input_ok(k) OR (k->>'expectedCredentialVersion')::integer<1 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  PERFORM 1 FROM hon.school_pay_connections x WHERE x.id=selected AND x.organization_id=org AND x.school_id=school
    AND x.state IN ('CONNECTED_ACTIVE','CONNECTED_RESTRICTED') AND x.ended_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_PAY_CONNECTION_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT * INTO prior FROM hon.school_pay_credentials x WHERE x.connection_id=selected FOR UPDATE;
  IF NOT FOUND OR prior.destroyed_at IS NOT NULL OR prior.version<>(k->>'expectedCredentialVersion')::integer THEN
    RAISE EXCEPTION 'SCHOOL_PAY_CREDENTIAL_CONFLICT' USING ERRCODE='40001'; END IF;
  UPDATE hon.school_pay_credentials SET version=version+1,key_id=k->>'keyId',sealed=k->>'sealed',access_expires_at=(k->>'accessExpiresAt')::timestamptz,
      rotated_at=clock_timestamp()
    WHERE connection_id=selected RETURNING * INTO next;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,src,'school_pay.credential.rotate','SCHOOL_PAY_CREDENTIAL',selected,
      jsonb_build_object('credentialVersion',prior.version,'keyId',prior.key_id),
      jsonb_build_object('credentialVersion',next.version,'keyId',next.key_id,'accessExpiresAt',to_char(next.access_expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
      'SUCCEEDED',request,correlation);
  RETURN hon.school_pay_use_credential(selected,org,school);
END $$;

-- The one open connected connection of a token provider with this account in (org, school) (0258 keeps one open per provider).
CREATE FUNCTION hon.school_pay_use_connection(org uuid,school uuid,provider text,account text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE found_id uuid;
BEGIN
  IF provider IS NULL OR account IS NULL THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  SELECT x.id INTO found_id FROM hon.school_pay_connections x WHERE x.organization_id=org AND x.school_id=school AND x.provider_code=provider
    AND x.provider_account_ref=account AND x.state IN ('CONNECTED_ACTIVE','CONNECTED_RESTRICTED') AND x.ended_at IS NULL;
  IF found_id IS NULL THEN RAISE EXCEPTION 'SCHOOL_PAY_CONNECTION_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN found_id;
END $$;

-- The acting staff member for a purpose: METHOD = save or remove a payer's card, CHARGE = charge a saved method.
CREATE FUNCTION hon.require_school_pay_use_actor(subject text,purpose text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF purpose='METHOD' THEN RETURN hon.require_school_pay_method_actor(subject,'school_pay.method.manage'); END IF;
  IF purpose='CHARGE' THEN RETURN hon.require_school_pay_autopay_actor(subject,'school_pay.autopay.manage'); END IF;
  RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023';
END $$;

CREATE FUNCTION hon.read_school_pay_use_credential(subject text,provider text,account text,purpose text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; result jsonb;
BEGIN
  IF purpose IS NULL OR purpose NOT IN ('METHOD','CHARGE') THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  actor:=hon.require_school_pay_use_actor(subject,purpose);
  result:=hon.school_pay_use_credential(hon.school_pay_use_connection(hon.current_organization_id(),hon.current_school_id(),provider,account),
    hon.current_organization_id(),hon.current_school_id());
  IF hon.require_school_pay_use_actor(subject,purpose) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_PAY_METHOD_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;

CREATE FUNCTION hon.rotate_school_pay_use_credential(subject text,provider text,account text,purpose text,p jsonb,request uuid,correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; result jsonb;
BEGIN
  IF request IS NULL OR correlation IS NULL OR purpose IS NULL OR purpose NOT IN ('METHOD','CHARGE') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  actor:=hon.require_school_pay_use_actor(subject,purpose);
  result:=hon.school_pay_use_credential_rotate(hon.school_pay_use_connection(hon.current_organization_id(),hon.current_school_id(),provider,account),
    hon.current_organization_id(),hon.current_school_id(),actor,'HUMAN_UI',p,request,correlation);
  IF hon.require_school_pay_use_actor(subject,purpose) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_PAY_METHOD_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;

CREATE FUNCTION hon.read_school_pay_runner_credential(provider text,account text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  PERFORM hon.require_school_pay_runner();
  RETURN hon.school_pay_use_credential(hon.school_pay_use_connection(hon.current_organization_id(),hon.current_school_id(),provider,account),
    hon.current_organization_id(),hon.current_school_id());
END $$;

CREATE FUNCTION hon.rotate_school_pay_runner_credential(provider text,account text,p jsonb,request uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid;
BEGIN
  IF request IS NULL THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  actor:=hon.require_school_pay_runner();
  RETURN hon.school_pay_use_credential_rotate(hon.school_pay_use_connection(hon.current_organization_id(),hon.current_school_id(),provider,account),hon.current_organization_id(),hon.current_school_id(),actor,'AUTOPAY_RUNNER',p,request,request);
END $$;

-- The family on an open card link: the credential of the link's card-link connection (the school's default, active,
-- card-capable connection in the switch's mode), never another. Read only; a family never renews a school's token.
CREATE FUNCTION hon.read_school_pay_card_link_credential(p_token text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE l hon.school_pay_card_links; conn uuid;
BEGIN
  l:=hon.school_pay_card_link_open(p_token,false);
  IF l.id IS NULL OR l.state<>'OPEN' OR l.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'SCHOOL_PAY_CARD_LINK_GONE' USING ERRCODE='P0002'; END IF;
  conn:=hon.school_pay_card_link_connection(l.organization_id,l.school_id);
  IF conn IS NULL THEN RAISE EXCEPTION 'SCHOOL_PAY_CONNECTION_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN hon.school_pay_use_credential(conn,l.organization_id,l.school_id);
END $$;

-- ---------- ACLs: helpers private; six entry points for the runtime only ----------
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.school_pay_use_credential(uuid,uuid,uuid)','hon.school_pay_use_credential_rotate(uuid,uuid,uuid,uuid,text,jsonb,uuid,uuid)',
    'hon.school_pay_use_connection(uuid,uuid,text,text)',
    'hon.require_school_pay_use_actor(text,text)','hon.read_school_pay_use_credential(text,text,text,text)',
    'hon.rotate_school_pay_use_credential(text,text,text,text,jsonb,uuid,uuid)','hon.read_school_pay_runner_credential(text,text)',
    'hon.rotate_school_pay_runner_credential(text,text,jsonb,uuid)','hon.read_school_pay_card_link_credential(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_pay_use_credential(text,text,text,text),hon.rotate_school_pay_use_credential(text,text,text,text,jsonb,uuid,uuid),
      hon.read_school_pay_runner_credential(text,text),hon.rotate_school_pay_runner_credential(text,text,jsonb,uuid),
      hon.read_school_pay_card_link_credential(text) TO hon_runtime;
  END IF;
END $$;

COMMIT;
