BEGIN;
-- 0743 school number transfers ("bring my number", docs/architecture/SCHOOL_NUMBER_TRANSFER.md).
-- A school owner asks to move the number it already has on its own Twilio account into its HON subaccount; a human HON
-- HQ owner approves; the communication worker (only behind HON_TWILIO_PROVISIONING_APPROVED) makes the school's
-- subaccount, records it as the gaining account, then checks until Twilio Support has moved the number. It never buys a
-- number. An arrived number becomes the school's sender, DISABLED until its A2P campaign is approved (0553), exactly as
-- a bought number (0352). HON never contacts Twilio Support; the owner and HQ record that they filed the request.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regclass('hon.school_number_orders') IS NULL OR to_regprocedure('hon.require_school_sender_manager(text)') IS NULL
    OR to_regclass('hon.school_a2p_registrations') IS NULL
    OR to_regclass('hon.hq_communication_senders') IS NULL OR to_regclass('hon.hq_number_orders') IS NULL THEN RAISE EXCEPTION '0743 requires 0281, 0352, 0553 and 0704'; END IF;
END $$;

CREATE TABLE hon.school_number_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES hon.organizations(id) ON DELETE RESTRICT,
  school_id uuid NOT NULL,
  phone_e164 text NOT NULL CHECK (phone_e164 ~ '^\+1[2-9][0-9]{9}$'),
  -- The school's own Twilio account the number is on today (an identifier, not a secret).
  losing_account_sid text NOT NULL CHECK (losing_account_sid ~ '^AC[0-9a-f]{32}$'),
  status text NOT NULL DEFAULT 'REQUESTED'
    CHECK (status IN ('REQUESTED','APPROVED','WORKING','WAITING','CONNECTED','FAILED','REJECTED','CANCELLED')),
  requested_by uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  decided_by uuid REFERENCES hon.principals(id) ON DELETE RESTRICT,
  decided_at timestamptz,
  decision_note text CHECK (length(decision_note) BETWEEN 1 AND 500),
  -- The school's HON subaccount, recorded once by the worker; it never changes afterwards.
  gaining_account_sid text CHECK (gaining_account_sid ~ '^AC[0-9a-f]{32}$'),
  owner_filed_at timestamptz,
  hq_filed_at timestamptz,
  hq_ticket text CHECK (hq_ticket ~ '^[A-Za-z0-9#-]{1,40}$'),
  lease_token uuid,
  lease_expires_at timestamptz,
  next_check_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  outcome_unknown boolean NOT NULL DEFAULT false,
  provider_number_sid text CHECK (provider_number_sid ~ '^PN[0-9a-f]{32}$'),
  messaging_service_sid text CHECK (messaging_service_sid ~ '^MG[0-9a-f]{32}$'),
  failure_code text CHECK (failure_code ~ '^[A-Z][A-Z0-9_]{2,59}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id) ON DELETE RESTRICT,
  UNIQUE (school_id, idempotency_key),
  CONSTRAINT school_number_transfers_decision CHECK (status IN ('REQUESTED','CANCELLED') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CONSTRAINT school_number_transfers_lease CHECK ((status = 'WORKING') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CONSTRAINT school_number_transfers_waiting CHECK (status <> 'WAITING' OR gaining_account_sid IS NOT NULL),
  CONSTRAINT school_number_transfers_connected CHECK (status <> 'CONNECTED'
    OR (provider_number_sid IS NOT NULL AND messaging_service_sid IS NOT NULL AND gaining_account_sid IS NOT NULL)),
  CONSTRAINT school_number_transfers_other_account CHECK (gaining_account_sid IS NULL OR gaining_account_sid <> losing_account_sid)
);
CREATE UNIQUE INDEX school_number_transfers_one_open ON hon.school_number_transfers(school_id) WHERE status IN ('REQUESTED','APPROVED','WORKING','WAITING');
CREATE UNIQUE INDEX school_number_transfers_one_number ON hon.school_number_transfers(phone_e164) WHERE status IN ('REQUESTED','APPROVED','WORKING','WAITING','CONNECTED');

-- A transfer's school, number, losing account, requester and key never change; the gaining account is set once; status
-- moves only along the flow; a finished transfer never changes again. No transfer is ever deleted.
CREATE FUNCTION hon.guard_school_number_transfer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='UPDATE'
    AND (NEW.id,NEW.organization_id,NEW.school_id,NEW.phone_e164,NEW.losing_account_sid,NEW.requested_by,NEW.idempotency_key,NEW.created_at)
      IS NOT DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.phone_e164,OLD.losing_account_sid,OLD.requested_by,OLD.idempotency_key,OLD.created_at)
    AND (OLD.gaining_account_sid IS NULL OR NEW.gaining_account_sid IS NOT DISTINCT FROM OLD.gaining_account_sid)
    AND OLD.status NOT IN ('CONNECTED','FAILED','REJECTED','CANCELLED') AND NEW.version > OLD.version
    AND (NEW.status = OLD.status OR ROW(OLD.status, NEW.status) IN (ROW('REQUESTED','APPROVED'), ROW('REQUESTED','REJECTED'), ROW('REQUESTED','CANCELLED'),
      ROW('APPROVED','WORKING'), ROW('APPROVED','CANCELLED'), ROW('APPROVED','FAILED'),
      ROW('WORKING','WAITING'), ROW('WORKING','CONNECTED'), ROW('WORKING','FAILED'), ROW('WORKING','APPROVED'),
      ROW('WAITING','WORKING'), ROW('WAITING','CANCELLED'), ROW('WAITING','FAILED'))) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'SCHOOL_NUMBER_TRANSFER_IMMUTABLE' USING ERRCODE='42501';
END $$;
CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.school_number_transfers FOR EACH ROW EXECUTE FUNCTION hon.guard_school_number_transfer();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.school_number_transfers FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_school_number_transfer();

ALTER TABLE hon.school_number_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_number_transfers FORCE ROW LEVEL SECURITY;
CREATE POLICY school_number_transfers_tenant_isolation ON hon.school_number_transfers
  USING (organization_id = hon.current_organization_id() AND school_id = hon.current_school_id())
  WITH CHECK (organization_id = hon.current_organization_id() AND school_id = hon.current_school_id());

CREATE FUNCTION hon.school_number_transfer_json(t hon.school_number_transfers) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('transferId',t.id,'schoolId',t.school_id,'phoneE164',t.phone_e164,'losingAccountSid',t.losing_account_sid,
    'gainingAccountSid',t.gaining_account_sid,'status',t.status,'decisionNote',t.decision_note,'decidedAt',t.decided_at,
    'ownerFiledAt',t.owner_filed_at,'hqFiledAt',t.hq_filed_at,'hqTicket',t.hq_ticket,'failureCode',t.failure_code,
    'numberArrived',t.provider_number_sid IS NOT NULL,'version',t.version,'createdAt',t.created_at,'updatedAt',t.updated_at);
$$;

CREATE FUNCTION hon.audit_school_number_transfer(t hon.school_number_transfers, p_actor uuid, p_source text, p_action text, p_prior jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE req uuid:=gen_random_uuid();
BEGIN
  INSERT INTO hon.audit_events (organization_id, school_id, actor_principal_id, source, action_code, entity_type, entity_id,
    prior_state, next_state, result, request_id, correlation_id, occurred_at)
  VALUES (t.organization_id, t.school_id, p_actor, p_source, 'communication.number_transfer.' || p_action, 'SCHOOL_NUMBER_TRANSFER', t.id, p_prior,
    jsonb_build_object('status', t.status, 'phone', t.phone_e164, 'failureCode', t.failure_code, 'version', t.version), 'SUCCEEDED', req, req, now());
END $$;

-- Owner: ask to bring the school's existing Twilio number into HON.
CREATE FUNCTION hon.request_school_number_transfer(p_subject text, p_input jsonb, p_key text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; org uuid; school uuid; prior hon.school_number_transfers; next hon.school_number_transfers; phone text; losing text;
BEGIN
  actor := hon.require_school_sender_manager(p_subject);
  org := hon.current_organization_id(); school := hon.current_school_id();
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['confirmed','losingAccountSid','phoneE164']
    OR jsonb_typeof(p_input->'phoneE164')<>'string' OR jsonb_typeof(p_input->'losingAccountSid')<>'string'
    OR p_input->'confirmed' IS DISTINCT FROM 'true'::jsonb
    OR p_key IS NULL OR p_key !~ '^[A-Za-z0-9._:-]{8,128}$' THEN
    RAISE EXCEPTION 'INVALID_NUMBER_TRANSFER' USING ERRCODE='22023';
  END IF;
  phone := p_input->>'phoneE164'; losing := p_input->>'losingAccountSid';
  SELECT * INTO prior FROM hon.school_number_transfers t WHERE t.school_id=school AND t.idempotency_key=p_key;
  IF prior.id IS NOT NULL THEN
    IF prior.phone_e164<>phone OR prior.losing_account_sid<>losing THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE='22023'; END IF;
    RETURN hon.school_number_transfer_json(prior);
  END IF;
  PERFORM 1 FROM hon.schools s WHERE s.id=school FOR UPDATE;
  IF EXISTS(SELECT 1 FROM hon.school_text_senders t WHERE t.school_id=school AND t.twilio_account_sid IS NOT NULL) THEN
    RAISE EXCEPTION 'SCHOOL_NUMBER_EXISTS' USING ERRCODE='55000'; END IF;
  IF EXISTS(SELECT 1 FROM hon.school_number_orders o WHERE o.school_id=school
    AND (o.status IN ('REQUESTED','APPROVED','PURCHASING') OR (o.status='FAILED' AND o.outcome_unknown))) THEN
    RAISE EXCEPTION 'NUMBER_ORDER_OPEN' USING ERRCODE='55000'; END IF;
  IF EXISTS(SELECT 1 FROM hon.school_number_transfers t WHERE t.school_id=school AND t.status IN ('REQUESTED','APPROVED','WORKING','WAITING')) THEN
    RAISE EXCEPTION 'NUMBER_TRANSFER_OPEN' USING ERRCODE='55000'; END IF;
  -- The number is HON's already (a school's subaccount or an open purchase): it cannot be moved in again.
  IF EXISTS(SELECT 1 FROM hon.school_text_senders t WHERE t.phone_e164=phone AND t.twilio_account_sid IS NOT NULL)
    OR EXISTS(SELECT 1 FROM hon.school_number_orders o WHERE o.phone_e164=phone AND (o.status IN ('REQUESTED','APPROVED','PURCHASING','PURCHASED') OR (o.status='FAILED' AND o.outcome_unknown)))
    OR EXISTS(SELECT 1 FROM hon.school_twilio_accounts a WHERE a.account_sid=losing)
    -- HON HQ's own texting number (0281 sender, 0704 order) is never a school's to move.
    OR EXISTS(SELECT 1 FROM hon.hq_communication_senders h WHERE h.channel='SMS' AND h.sms_reply_number=phone)
    OR EXISTS(SELECT 1 FROM hon.hq_number_orders o WHERE o.phone_e164=phone) THEN
    RAISE EXCEPTION 'NUMBER_ALREADY_IN_HON' USING ERRCODE='55000'; END IF;
  BEGIN
    INSERT INTO hon.school_number_transfers (organization_id, school_id, phone_e164, losing_account_sid, requested_by, idempotency_key)
    VALUES (org, school, phone, losing, actor, p_key) RETURNING * INTO next;
  EXCEPTION
    WHEN unique_violation THEN RAISE EXCEPTION 'NUMBER_ALREADY_IN_HON' USING ERRCODE='55000';
    WHEN check_violation THEN RAISE EXCEPTION 'INVALID_NUMBER_TRANSFER' USING ERRCODE='22023';
  END;
  PERFORM hon.audit_school_number_transfer(next, actor, 'HUMAN_UI', 'requested', NULL);
  PERFORM hon.require_school_sender_manager(p_subject);
  RETURN hon.school_number_transfer_json(next);
END $$;

-- Owner: cancel before the number has arrived. A number Twilio still moves afterwards lands on the school's subaccount
-- unused; HQ sees the cancelled transfer.
CREATE FUNCTION hon.cancel_school_number_transfer(p_subject text, p_transfer uuid, p_expected_version integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; prior hon.school_number_transfers; next hon.school_number_transfers;
BEGIN
  actor := hon.require_school_sender_manager(p_subject);
  SELECT * INTO prior FROM hon.school_number_transfers t WHERE t.id=p_transfer AND t.school_id=hon.current_school_id() FOR UPDATE;
  IF prior.id IS NULL THEN RAISE EXCEPTION 'NUMBER_TRANSFER_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF p_expected_version IS DISTINCT FROM prior.version THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF prior.status NOT IN ('REQUESTED','APPROVED','WAITING') THEN RAISE EXCEPTION 'NUMBER_TRANSFER_NOT_CANCELLABLE' USING ERRCODE='55000'; END IF;
  UPDATE hon.school_number_transfers SET status='CANCELLED', version=version+1, updated_at=now() WHERE id=prior.id RETURNING * INTO next;
  PERFORM hon.audit_school_number_transfer(next, actor, 'HUMAN_UI', 'cancelled', jsonb_build_object('status', prior.status, 'version', prior.version));
  PERFORM hon.require_school_sender_manager(p_subject);
  RETURN hon.school_number_transfer_json(next);
END $$;

-- Owner: records that they sent the move request to Twilio Support from their own account (a record only).
CREATE FUNCTION hon.mark_school_number_transfer_filed(p_subject text, p_transfer uuid, p_expected_version integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; prior hon.school_number_transfers; next hon.school_number_transfers;
BEGIN
  actor := hon.require_school_sender_manager(p_subject);
  SELECT * INTO prior FROM hon.school_number_transfers t WHERE t.id=p_transfer AND t.school_id=hon.current_school_id() FOR UPDATE;
  IF prior.id IS NULL THEN RAISE EXCEPTION 'NUMBER_TRANSFER_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF p_expected_version IS DISTINCT FROM prior.version THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF prior.status<>'WAITING' THEN RAISE EXCEPTION 'NUMBER_TRANSFER_NOT_WAITING' USING ERRCODE='55000'; END IF;
  IF prior.owner_filed_at IS NOT NULL THEN RETURN hon.school_number_transfer_json(prior); END IF;
  UPDATE hon.school_number_transfers SET owner_filed_at=now(), version=version+1, updated_at=now() WHERE id=prior.id RETURNING * INTO next;
  PERFORM hon.audit_school_number_transfer(next, actor, 'HUMAN_UI', 'owner_filed', jsonb_build_object('status', prior.status, 'version', prior.version));
  PERFORM hon.require_school_sender_manager(p_subject);
  RETURN hon.school_number_transfer_json(next);
END $$;

CREATE FUNCTION hon.read_school_number_transfers(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE result jsonb;
BEGIN
  PERFORM hon.require_school_sender_manager(p_subject);
  SELECT coalesce(jsonb_agg(hon.school_number_transfer_json(t) ORDER BY t.created_at DESC), '[]'::jsonb) INTO result
  FROM (SELECT * FROM hon.school_number_transfers t WHERE t.school_id=hon.current_school_id() ORDER BY t.created_at DESC LIMIT 20) t;
  PERFORM hon.require_school_sender_manager(p_subject);
  RETURN jsonb_build_object('transfers', result);
END $$;

-- HQ owner: approve or reject a requested transfer. Approval lets the worker make the school's subaccount.
CREATE FUNCTION hon.decide_school_number_transfer_from_hq(p_subject text, p_transfer uuid, p_decision text, p_note text, p_expected_version integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; prior hon.school_number_transfers; next hon.school_number_transfers;
BEGIN
  actor := hon.require_saas_hq_actor(p_subject, true);
  IF p_transfer IS NULL OR p_decision NOT IN ('APPROVE','REJECT') OR (p_note IS NOT NULL AND length(p_note) NOT BETWEEN 1 AND 500)
    OR (p_decision='REJECT' AND p_note IS NULL) OR p_expected_version IS NULL THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  SELECT * INTO prior FROM hon.school_number_transfers t WHERE t.id=p_transfer FOR UPDATE;
  IF prior.id IS NULL THEN RAISE EXCEPTION 'NUMBER_TRANSFER_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF prior.version<>p_expected_version THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF prior.status<>'REQUESTED' THEN RAISE EXCEPTION 'NUMBER_TRANSFER_NOT_PENDING' USING ERRCODE='55000'; END IF;
  UPDATE hon.school_number_transfers SET status=CASE WHEN p_decision='APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END,
    decided_by=actor, decided_at=now(), decision_note=p_note, next_check_at=now(), version=version+1, updated_at=now()
  WHERE id=prior.id RETURNING * INTO next;
  PERFORM hon.audit_school_number_transfer(next, actor, 'HON_HQ', 'decided', jsonb_build_object('status', prior.status, 'version', prior.version));
  PERFORM hon.require_saas_hq_actor(p_subject, true);
  RETURN hon.school_number_transfer_json(next) || jsonb_build_object('schoolName',(SELECT s.name FROM hon.schools s WHERE s.id=next.school_id));
END $$;

-- HQ owner: HON filed its side of the request (from the parent account that owns the school's subaccount), with
-- Twilio's ticket number; or gives up a WAITING transfer that Twilio will not move, with a reason for the owner.
CREATE FUNCTION hon.update_school_number_transfer_from_hq(p_subject text, p_transfer uuid, p_action text, p_value text, p_expected_version integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; prior hon.school_number_transfers; next hon.school_number_transfers;
BEGIN
  actor := hon.require_saas_hq_actor(p_subject, true);
  IF p_transfer IS NULL OR p_action NOT IN ('FILED','GIVE_UP') OR p_expected_version IS NULL OR p_value IS NULL
    OR (p_action='FILED' AND p_value !~ '^[A-Za-z0-9#-]{1,40}$') OR (p_action='GIVE_UP' AND length(btrim(p_value)) NOT BETWEEN 1 AND 500) THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  SELECT * INTO prior FROM hon.school_number_transfers t WHERE t.id=p_transfer FOR UPDATE;
  IF prior.id IS NULL THEN RAISE EXCEPTION 'NUMBER_TRANSFER_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF prior.version<>p_expected_version THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF prior.status<>'WAITING' THEN RAISE EXCEPTION 'NUMBER_TRANSFER_NOT_WAITING' USING ERRCODE='55000'; END IF;
  IF p_action='FILED' THEN
    UPDATE hon.school_number_transfers SET hq_filed_at=coalesce(hq_filed_at, now()), hq_ticket=p_value, version=version+1, updated_at=now()
    WHERE id=prior.id RETURNING * INTO next;
  ELSE
    UPDATE hon.school_number_transfers SET status='FAILED', failure_code='TRANSFER_GIVEN_UP', decision_note=btrim(p_value), version=version+1, updated_at=now()
    WHERE id=prior.id RETURNING * INTO next;
  END IF;
  PERFORM hon.audit_school_number_transfer(next, actor, 'HON_HQ', CASE p_action WHEN 'FILED' THEN 'hq_filed' ELSE 'given_up' END,
    jsonb_build_object('status', prior.status, 'version', prior.version));
  PERFORM hon.require_saas_hq_actor(p_subject, true);
  RETURN hon.school_number_transfer_json(next) || jsonb_build_object('schoolName',(SELECT s.name FROM hon.schools s WHERE s.id=next.school_id));
END $$;

CREATE FUNCTION hon.read_hq_school_number_transfers(p_subject text, p_status text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE result jsonb;
BEGIN
  PERFORM hon.require_saas_hq_actor(p_subject, false);
  IF p_status IS NOT NULL AND p_status NOT IN ('REQUESTED','APPROVED','WORKING','WAITING','CONNECTED','FAILED','REJECTED','CANCELLED') THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  SELECT coalesce(jsonb_agg(hon.school_number_transfer_json(t) || jsonb_build_object('schoolName', s.name) ORDER BY t.created_at), '[]'::jsonb) INTO result
  FROM (SELECT * FROM hon.school_number_transfers t WHERE p_status IS NULL OR t.status=p_status ORDER BY t.created_at LIMIT 200) t
  JOIN hon.schools s ON s.id=t.school_id;
  PERFORM hon.require_saas_hq_actor(p_subject, false);
  RETURN jsonb_build_object('transfers', result);
END $$;

-- Worker: claim approved transfers, WAITING ones due for a check, and WORKING ones whose lease ran out, for a still
-- ACTIVE, entitled school.
CREATE FUNCTION hon.claim_school_number_transfers(p_limit integer, p_lease_seconds integer)
RETURNS TABLE (transfer_id uuid, lease_token uuid, school_id uuid, organization_id uuid, phone_e164 text, gaining_account_sid text, attempt integer,
  outcome_unknown boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
#variable_conflict use_column
DECLARE t hon.school_number_transfers; token uuid; lost boolean;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 20 OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 60 AND 900 THEN
    RAISE EXCEPTION 'INVALID_CLAIM' USING ERRCODE='22023'; END IF;
  FOR t IN SELECT x.* FROM hon.school_number_transfers x
    JOIN hon.schools s ON s.id=x.school_id AND s.organization_id=x.organization_id AND s.status='ACTIVE'
    JOIN hon.organizations g ON g.id=x.organization_id AND g.status='ACTIVE'
    WHERE ((x.status IN ('APPROVED','WAITING') AND x.next_check_at<=now()) OR (x.status='WORKING' AND x.lease_expires_at<=now()))
      AND EXISTS(SELECT 1 FROM hon.organization_entitlements e WHERE e.organization_id=x.organization_id AND e.status='ACTIVE'
        AND e.effective_from<=clock_timestamp() AND (e.effective_until IS NULL OR e.effective_until>clock_timestamp()))
    ORDER BY x.next_check_at, x.updated_at LIMIT p_limit FOR UPDATE OF x SKIP LOCKED LOOP
    lost := t.status='WORKING';
    IF t.attempts >= 6 THEN
      -- Six tries without a result: stop for an HQ operator. Nothing was bought; at most the number already arrived.
      UPDATE hon.school_number_transfers SET status='FAILED', failure_code='ATTEMPTS_EXHAUSTED', outcome_unknown=outcome_unknown OR lost,
        lease_token=NULL, lease_expires_at=NULL, version=version+1, updated_at=now() WHERE id=t.id;
      CONTINUE;
    END IF;
    token := gen_random_uuid();
    UPDATE hon.school_number_transfers SET status='WORKING', lease_token=token, lease_expires_at=now()+make_interval(secs=>p_lease_seconds),
      attempts=attempts+1, outcome_unknown=outcome_unknown OR lost, version=version+1, updated_at=now() WHERE id=t.id;
    transfer_id:=t.id; lease_token:=token; school_id:=t.school_id; organization_id:=t.organization_id; phone_e164:=t.phone_e164;
    gaining_account_sid:=t.gaining_account_sid; attempt:=t.attempts+1; outcome_unknown:=t.outcome_unknown OR lost;
    RETURN NEXT;
  END LOOP;
END $$;

-- Worker: the result of one attempt. WAITING: the school's subaccount exists and the number has not arrived; check again
-- after p_wait_seconds. CONNECTED: the number is on the subaccount in the school's service; it becomes the school's
-- sender, DISABLED until A2P. RETRY: nothing changed (switch off, Twilio unreachable). UNKNOWN: a Twilio change may
-- have happened without a result; the next claim re-reads Twilio. FAILED: with a code.
CREATE FUNCTION hon.record_school_number_transfer(p_transfer uuid, p_lease uuid, p_outcome text, p_account_sid text, p_number_sid text,
  p_service_sid text, p_failure_code text, p_wait_seconds integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE t hon.school_number_transfers; next hon.school_number_transfers; sender hon.school_text_senders;
BEGIN
  IF p_transfer IS NULL OR p_lease IS NULL OR p_outcome NOT IN ('WAITING','CONNECTED','FAILED','UNKNOWN','RETRY')
    OR (p_failure_code IS NOT NULL AND p_failure_code !~ '^[A-Z][A-Z0-9_]{2,59}$') OR (p_outcome='FAILED' AND p_failure_code IS NULL)
    OR (p_account_sid IS NOT NULL AND p_account_sid !~ '^AC[0-9a-f]{32}$')
    OR (p_outcome IN ('WAITING','RETRY') AND (p_wait_seconds IS NULL OR p_wait_seconds NOT BETWEEN 60 AND 86400))
    OR (p_outcome IN ('WAITING','CONNECTED') AND p_account_sid IS NULL)
    OR (p_outcome='CONNECTED' AND (p_number_sid IS NULL OR p_number_sid !~ '^PN[0-9a-f]{32}$' OR p_service_sid IS NULL OR p_service_sid !~ '^MG[0-9a-f]{32}$'))
    OR (p_outcome<>'CONNECTED' AND (p_number_sid IS NOT NULL OR p_service_sid IS NOT NULL)) THEN
    RAISE EXCEPTION 'INVALID_TRANSFER_RESULT' USING ERRCODE='22023'; END IF;
  SELECT * INTO t FROM hon.school_number_transfers x WHERE x.id=p_transfer FOR UPDATE;
  IF t.id IS NULL OR t.status<>'WORKING' OR t.lease_token IS DISTINCT FROM p_lease OR t.lease_expires_at<=now() THEN
    RAISE EXCEPTION 'TRANSFER_LEASE_LOST' USING ERRCODE='40001'; END IF;
  -- The gaining account is the school's own ACTIVE subaccount, and once recorded never another one.
  IF p_account_sid IS NOT NULL AND (NOT EXISTS(SELECT 1 FROM hon.school_twilio_accounts a WHERE a.school_id=t.school_id AND a.account_sid=p_account_sid AND a.status='ACTIVE')
    OR (t.gaining_account_sid IS NOT NULL AND t.gaining_account_sid<>p_account_sid)) THEN
    RAISE EXCEPTION 'TWILIO_ACCOUNT_MISMATCH' USING ERRCODE='42501'; END IF;
  IF p_outcome='WAITING' THEN
    UPDATE hon.school_number_transfers SET status='WAITING', gaining_account_sid=p_account_sid, attempts=0, outcome_unknown=false, failure_code=NULL,
      lease_token=NULL, lease_expires_at=NULL, next_check_at=now()+make_interval(secs=>p_wait_seconds), version=version+1, updated_at=now()
    WHERE id=t.id RETURNING * INTO next;
    IF t.gaining_account_sid IS NULL THEN PERFORM hon.audit_school_number_transfer(next, '00000000-0000-4000-8000-00000000c043', 'INTEGRATION', 'ready',
      jsonb_build_object('status', 'WORKING')); END IF;
  ELSIF p_outcome='CONNECTED' THEN
    SELECT * INTO sender FROM hon.school_text_senders x WHERE x.school_id=t.school_id FOR UPDATE;
    IF sender.id IS NOT NULL AND sender.twilio_account_sid IS NOT NULL THEN
      -- The school got another HON number meanwhile: nothing is overwritten.
      UPDATE hon.school_number_transfers SET status='FAILED', failure_code='SCHOOL_NUMBER_EXISTS', gaining_account_sid=p_account_sid,
        provider_number_sid=p_number_sid, lease_token=NULL, lease_expires_at=NULL, version=version+1, updated_at=now() WHERE id=t.id RETURNING * INTO next;
    ELSE
      IF sender.id IS NULL THEN
        INSERT INTO hon.school_text_senders (organization_id, school_id, phone_e164, messaging_service_sid, status, mms_converter_confirmed,
          set_by_principal_id, twilio_account_sid)
        VALUES (t.organization_id, t.school_id, t.phone_e164, p_service_sid, 'DISABLED', true, '00000000-0000-4000-8000-00000000c043', p_account_sid);
      ELSE
        UPDATE hon.school_text_senders SET phone_e164=t.phone_e164, messaging_service_sid=p_service_sid, status='DISABLED', mms_converter_confirmed=true,
          set_by_principal_id='00000000-0000-4000-8000-00000000c043', twilio_account_sid=p_account_sid, version=version+1, updated_at=now() WHERE id=sender.id;
      END IF;
      UPDATE hon.school_number_transfers SET status='CONNECTED', gaining_account_sid=p_account_sid, provider_number_sid=p_number_sid,
        messaging_service_sid=p_service_sid, outcome_unknown=false, failure_code=NULL, lease_token=NULL, lease_expires_at=NULL,
        version=version+1, updated_at=now() WHERE id=t.id RETURNING * INTO next;
    END IF;
    PERFORM hon.audit_school_number_transfer(next, '00000000-0000-4000-8000-00000000c043', 'INTEGRATION', lower(next.status), jsonb_build_object('status', 'WORKING'));
  ELSIF p_outcome='FAILED' THEN
    UPDATE hon.school_number_transfers SET status='FAILED', failure_code=p_failure_code, gaining_account_sid=coalesce(gaining_account_sid, p_account_sid),
      lease_token=NULL, lease_expires_at=NULL, version=version+1, updated_at=now() WHERE id=t.id RETURNING * INTO next;
    PERFORM hon.audit_school_number_transfer(next, '00000000-0000-4000-8000-00000000c043', 'INTEGRATION', 'failed', jsonb_build_object('status', 'WORKING'));
  ELSIF p_outcome='UNKNOWN' THEN
    UPDATE hon.school_number_transfers SET outcome_unknown=true, failure_code=coalesce(p_failure_code,'OUTCOME_UNKNOWN'), lease_expires_at=now(),
      version=version+1, updated_at=now() WHERE id=t.id RETURNING * INTO next;
  ELSE
    UPDATE hon.school_number_transfers SET status=CASE WHEN t.gaining_account_sid IS NULL THEN 'APPROVED' ELSE 'WAITING' END, failure_code=p_failure_code,
      lease_token=NULL, lease_expires_at=NULL, next_check_at=now()+make_interval(secs=>p_wait_seconds), version=version+1, updated_at=now()
    WHERE id=t.id RETURNING * INTO next;
  END IF;
  RETURN jsonb_build_object('status', next.status, 'version', next.version);
END $$;

-- Grants: the runtime runs only the owner and HQ entry points; the worker only claim/record; nobody touches the table.
REVOKE ALL ON TABLE hon.school_number_transfers FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_number_transfers FROM %I', r);
    EXECUTE format('REVOKE ALL ON FUNCTION hon.guard_school_number_transfer(), hon.school_number_transfer_json(hon.school_number_transfers), '
      'hon.audit_school_number_transfer(hon.school_number_transfers,uuid,text,text,jsonb), hon.request_school_number_transfer(text,jsonb,text), '
      'hon.cancel_school_number_transfer(text,uuid,integer), hon.mark_school_number_transfer_filed(text,uuid,integer), hon.read_school_number_transfers(text), '
      'hon.decide_school_number_transfer_from_hq(text,uuid,text,text,integer), hon.update_school_number_transfer_from_hq(text,uuid,text,text,integer), '
      'hon.read_hq_school_number_transfers(text,text), hon.claim_school_number_transfers(integer,integer), '
      'hon.record_school_number_transfer(uuid,uuid,text,text,text,text,text,integer) FROM %I', r);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION hon.guard_school_number_transfer(), hon.school_number_transfer_json(hon.school_number_transfers),
  hon.audit_school_number_transfer(hon.school_number_transfers,uuid,text,text,jsonb), hon.request_school_number_transfer(text,jsonb,text),
  hon.cancel_school_number_transfer(text,uuid,integer), hon.mark_school_number_transfer_filed(text,uuid,integer), hon.read_school_number_transfers(text),
  hon.decide_school_number_transfer_from_hq(text,uuid,text,text,integer), hon.update_school_number_transfer_from_hq(text,uuid,text,text,integer),
  hon.read_hq_school_number_transfers(text,text), hon.claim_school_number_transfers(integer,integer),
  hon.record_school_number_transfer(uuid,uuid,text,text,text,text,text,integer) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.request_school_number_transfer(text,jsonb,text), hon.cancel_school_number_transfer(text,uuid,integer),
      hon.mark_school_number_transfer_filed(text,uuid,integer), hon.read_school_number_transfers(text),
      hon.decide_school_number_transfer_from_hq(text,uuid,text,text,integer), hon.update_school_number_transfer_from_hq(text,uuid,text,text,integer),
      hon.read_hq_school_number_transfers(text,text) TO hon_runtime;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.claim_school_number_transfers(integer,integer),
      hon.record_school_number_transfer(uuid,uuid,text,text,text,text,text,integer) TO hon_communication_worker;
  END IF;
END $$;

COMMIT;
