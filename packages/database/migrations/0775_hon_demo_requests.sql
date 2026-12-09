BEGIN;

-- 0775 (coordinator 2026-12-09): book-a-demo form for myhonos.com and a live founder spots number. Owner decision
-- (David, 2026-12-09 05:16Z, card "Yes, build both"). Spec /mnt/project-files/website-demo-form/SPEC.md and
-- docs/architecture/HON_DEMO_REQUESTS.md.
-- DR1 Anyone may ask HON OS for a demo through hon.submit_hon_demo_request (runtime EXECUTE only; no sign-in). The request
--     is checked here again (exact keys, lengths, no control characters or angle brackets, email and +E.164 phone shapes).
-- DR2 It becomes an HQ prospect with the new source WEBSITE_DEMO in the first visible stage (0715 default). A known email
--     (else a known phone) adds the request to that prospect instead; an archived one is reopened to the first stage. A phone
--     that already belongs to another prospect stays on the request row only (one prospect per address, 0283).
-- DR3 Consent (0283 table, source SIGN_UP_FORM with the disclosure version shown): EMAIL SERVICE opted in (they asked HON
--     to reply), EMAIL MARKETING only when "Email me HON OS news and offers" was ticked, SMS SERVICE only when "Text me about
--     my demo" was ticked with a phone. Nothing is sent by this migration.
-- DR4 Limits: 5 accepted requests per IP address per hour, 100 per hour overall; the same email again within 24 hours is
--     answered 'accepted' and writes nothing. An idempotency key replays its first answer.
-- DR5 hon.read_hon_founder_spots(): capacity and spots left from the 0279 pool, nothing else (runtime EXECUTE only).
-- DR6 hon.read_hq_prospect_demo_requests(subject, prospect): the requests of one prospect for HQ marketing readers (0283 rule).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Demo requests require a trusted migration owner'; END IF;
  IF to_regprocedure('hon.read_hq_prospect(text,uuid)') IS NULL OR to_regclass('hon.hq_prospect_stages') IS NULL
    OR to_regprocedure('hon.saas_founder_pool_json()') IS NULL THEN
    RAISE EXCEPTION 'Apply 0279, 0283 and 0715 first'; END IF;
END $$;

ALTER TABLE hon.hq_prospects DROP CONSTRAINT hq_prospects_source_check;
ALTER TABLE hon.hq_prospects ADD CONSTRAINT hq_prospects_source_check
  CHECK (source IN ('PUBLIC_SIGN_UP','TRIAL','HQ_ENTERED','IMPORT','INBOUND_TEXT','WEBSITE_DEMO'));

CREATE TABLE hon.hon_demo_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prospect_id uuid NOT NULL REFERENCES hon.hq_prospects(id),
  full_name text NOT NULL CHECK (full_name = btrim(full_name) AND length(full_name) BETWEEN 1 AND 120 AND full_name !~ '[[:cntrl:]<>]'),
  school_name text NOT NULL CHECK (school_name = btrim(school_name) AND length(school_name) BETWEEN 1 AND 160 AND school_name !~ '[[:cntrl:]<>]'),
  email text NOT NULL CHECK (email ~ '^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,180}\.[a-z]{2,24}$'),
  phone_e164 text CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  students_band text CHECK (students_band IN ('UNDER_50','FROM_50_TO_150','FROM_150_TO_300','OVER_300')),
  current_software text CHECK (current_software = btrim(current_software) AND length(current_software) BETWEEN 1 AND 60 AND current_software !~ '[[:cntrl:]<>]'),
  note text CHECK (note = btrim(note) AND length(note) BETWEEN 1 AND 500 AND note !~ '[[:cntrl:]<>]'),
  language text NOT NULL CHECK (language IN ('en','ko','es')),
  email_opt_in boolean NOT NULL,
  text_opt_in boolean NOT NULL,
  disclosure_version text NOT NULL CHECK (disclosure_version ~ '^[a-z0-9][a-z0-9.-]{0,39}$'),
  client_ip text CHECK (length(client_ip) <= 64),
  user_agent text CHECK (length(user_agent) <= 400 AND user_agent !~ '[[:cntrl:]]'),
  idempotency_key text NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (NOT text_opt_in OR phone_e164 IS NOT NULL)
);
CREATE INDEX hon_demo_requests_prospect ON hon.hon_demo_requests (prospect_id, created_at DESC);
CREATE INDEX hon_demo_requests_ip ON hon.hon_demo_requests (client_ip, created_at DESC) WHERE client_ip IS NOT NULL;
CREATE INDEX hon_demo_requests_email ON hon.hon_demo_requests (email, created_at DESC);
CREATE INDEX hon_demo_requests_created ON hon.hon_demo_requests (created_at DESC);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.hon_demo_requests FOR EACH ROW EXECUTE FUNCTION hon.guard_hq_communication_evidence();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.hon_demo_requests FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_hq_communication_evidence();
ALTER TABLE hon.hon_demo_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.hon_demo_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE hon.hon_demo_requests FROM PUBLIC;

-- One optional text answer: absent or null is no answer; a string is trimmed and must be 1..max characters with no control
-- characters or angle brackets; anything else is invalid (NULL with ok=false).
CREATE FUNCTION hon.hon_demo_text(p_value jsonb, p_max integer, OUT ok boolean, OUT v text)
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
BEGIN
  ok := true; v := NULL;
  IF p_value IS NULL OR jsonb_typeof(p_value) = 'null' THEN RETURN; END IF;
  IF jsonb_typeof(p_value) <> 'string' THEN ok := false; RETURN; END IF;
  v := btrim(p_value #>> '{}');
  IF v = '' THEN v := NULL; RETURN; END IF;
  IF length(v) > p_max OR v ~ '[[:cntrl:]<>]' THEN ok := false; v := NULL; END IF;
END $$;

CREATE FUNCTION hon.submit_hon_demo_request(p_input jsonb, p_key text, p_ip text, p_user_agent text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE
  at timestamptz := date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  fp text; prior hon.hon_demo_requests%ROWTYPE; p hon.hq_prospects%ROWTYPE; other uuid;
  name_t record; school_t record; soft_t record; note_t record; v_email text; v_phone text; band text; lang text;
  email_in boolean; text_in boolean; ip text; ua text; disclosure text;
BEGIN
  IF p_key IS NULL OR length(p_key) NOT BETWEEN 8 AND 200 OR p_key ~ '[[:cntrl:][:space:]]' THEN RETURN 'invalid'; END IF;
  IF jsonb_typeof(p_input) IS DISTINCT FROM 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_input) k WHERE k NOT IN
      ('fullName','schoolName','email','phone','studentsBand','currentSoftware','note','language','emailOptIn','textOptIn','disclosureVersion')) THEN
    RETURN 'invalid'; END IF;
  fp := encode(sha256(convert_to('hon.demo.request|' || p_input::text, 'UTF8')), 'hex');
  SELECT * INTO prior FROM hon.hon_demo_requests WHERE idempotency_key = p_key;
  IF prior.id IS NOT NULL THEN RETURN CASE WHEN prior.fingerprint = fp THEN 'accepted' ELSE 'invalid' END; END IF;

  name_t := hon.hon_demo_text(p_input->'fullName', 120); school_t := hon.hon_demo_text(p_input->'schoolName', 160);
  soft_t := hon.hon_demo_text(p_input->'currentSoftware', 60); note_t := hon.hon_demo_text(p_input->'note', 500);
  IF NOT (name_t.ok AND school_t.ok AND soft_t.ok AND note_t.ok) OR name_t.v IS NULL OR school_t.v IS NULL THEN RETURN 'invalid'; END IF;
  IF jsonb_typeof(p_input->'email') IS DISTINCT FROM 'string' THEN RETURN 'invalid'; END IF;
  v_email := lower(btrim(p_input->>'email'));
  IF v_email !~ '^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,180}\.[a-z]{2,24}$' THEN RETURN 'invalid'; END IF;
  IF p_input ? 'phone' AND jsonb_typeof(p_input->'phone') NOT IN ('string','null') THEN RETURN 'invalid'; END IF;
  v_phone := nullif(btrim(coalesce(p_input->>'phone', '')), '');
  IF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN RETURN 'invalid'; END IF;
  IF p_input ? 'studentsBand' AND jsonb_typeof(p_input->'studentsBand') NOT IN ('string','null') THEN RETURN 'invalid'; END IF;
  band := p_input->>'studentsBand';
  IF band IS NOT NULL AND band NOT IN ('UNDER_50','FROM_50_TO_150','FROM_150_TO_300','OVER_300') THEN RETURN 'invalid'; END IF;
  lang := p_input->>'language';
  IF jsonb_typeof(p_input->'language') IS DISTINCT FROM 'string' OR lang NOT IN ('en','ko','es') THEN RETURN 'invalid'; END IF;
  IF jsonb_typeof(p_input->'emailOptIn') IS DISTINCT FROM 'boolean' OR jsonb_typeof(p_input->'textOptIn') IS DISTINCT FROM 'boolean' THEN RETURN 'invalid'; END IF;
  email_in := (p_input->>'emailOptIn')::boolean; text_in := (p_input->>'textOptIn')::boolean;
  IF text_in AND v_phone IS NULL THEN RETURN 'invalid'; END IF;
  disclosure := p_input->>'disclosureVersion';
  IF jsonb_typeof(p_input->'disclosureVersion') IS DISTINCT FROM 'string' OR disclosure !~ '^[a-z0-9][a-z0-9.-]{0,39}$' THEN RETURN 'invalid'; END IF;
  ip := NULL;
  IF p_ip IS NOT NULL THEN BEGIN ip := host(p_ip::inet); EXCEPTION WHEN others THEN ip := NULL; END; END IF;
  ua := left(regexp_replace(coalesce(p_user_agent, ''), '[[:cntrl:]]', '', 'g'), 400);
  ua := nullif(ua, '');

  -- One writer at a time keeps the limits exact.
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.demo.requests', 0));
  IF EXISTS (SELECT 1 FROM hon.hon_demo_requests d WHERE d.email = v_email AND d.created_at > at - interval '24 hours') THEN
    RETURN 'accepted'; END IF;
  IF ip IS NOT NULL AND (SELECT count(*) FROM hon.hon_demo_requests WHERE client_ip = ip AND created_at > at - interval '1 hour') >= 5 THEN RETURN 'rate-limited'; END IF;
  IF (SELECT count(*) FROM hon.hon_demo_requests WHERE created_at > at - interval '1 hour') >= 100 THEN RETURN 'rate-limited'; END IF;

  SELECT * INTO p FROM hon.hq_prospects WHERE hq_prospects.email = v_email FOR UPDATE;
  IF p.id IS NULL AND v_phone IS NOT NULL THEN SELECT * INTO p FROM hon.hq_prospects WHERE phone_e164 = v_phone FOR UPDATE; END IF;
  IF p.id IS NULL THEN
    SELECT id INTO other FROM hon.hq_prospects WHERE phone_e164 = v_phone;
    INSERT INTO hon.hq_prospects (full_name, school_name, email, phone_e164, source, status, created_at, updated_at)
      VALUES (name_t.v, school_t.v, v_email, CASE WHEN other IS NULL THEN v_phone END, 'WEBSITE_DEMO', 'ACTIVE', at, at)
      RETURNING * INTO p;
  ELSIF p.status <> 'ACTIVE' THEN
    -- Reopened in the first visible stage (the 0715 stage_defaults trigger picks it when stage_id is NULL).
    UPDATE hon.hq_prospects SET status = 'ACTIVE', closed_outcome = NULL, stage_id = NULL, updated_at = greatest(at, updated_at), version = version + 1
      WHERE id = p.id RETURNING * INTO p;
  END IF;

  INSERT INTO hon.hon_demo_requests (prospect_id, full_name, school_name, email, phone_e164, students_band, current_software, note, language,
      email_opt_in, text_opt_in, disclosure_version, client_ip, user_agent, idempotency_key, fingerprint, created_at)
    VALUES (p.id, name_t.v, school_t.v, v_email, v_phone, band, soft_t.v, note_t.v, lang, email_in, text_in, disclosure, ip, ua, p_key, fp, at);

  -- Consent is recorded for the address the person typed, only when it is the prospect's own address (0283 rule: an answer
  -- belongs to one address and never carries over). A form tick never reverses an opt-out (STOP, unsubscribe, HQ-recorded):
  -- anyone can type an address, so only the person's own channel (a START text, a recipient link) or HQ may undo one. The
  -- ticks stay on the request row either way.
  IF p.email = v_email THEN
    IF coalesce(hon.hq_prospect_consent_now(p, 'EMAIL', 'SERVICE')->>'status', '') <> 'OPTED_OUT' THEN
      INSERT INTO hon.hq_prospect_consents (prospect_id, channel, purpose, status, source, address, disclosure_version, captured_at, recorded_at)
        VALUES (p.id, 'EMAIL', 'SERVICE', 'OPTED_IN', 'SIGN_UP_FORM', v_email, disclosure, at, at);
    END IF;
    IF email_in AND coalesce(hon.hq_prospect_consent_now(p, 'EMAIL', 'MARKETING')->>'status', '') <> 'OPTED_OUT' THEN
      INSERT INTO hon.hq_prospect_consents (prospect_id, channel, purpose, status, source, address, disclosure_version, captured_at, recorded_at)
        VALUES (p.id, 'EMAIL', 'MARKETING', 'OPTED_IN', 'SIGN_UP_FORM', v_email, disclosure, at, at);
    END IF;
  END IF;
  -- A texting opt-out on either purpose (STOP stops every text) blocks the form's text opt-in.
  IF text_in AND p.phone_e164 = v_phone AND coalesce(hon.hq_prospect_consent_now(p, 'SMS', 'SERVICE')->>'status', '') <> 'OPTED_OUT'
      AND coalesce(hon.hq_prospect_consent_now(p, 'SMS', 'MARKETING')->>'status', '') <> 'OPTED_OUT' THEN
    INSERT INTO hon.hq_prospect_consents (prospect_id, channel, purpose, status, source, address, disclosure_version, captured_at, recorded_at)
      VALUES (p.id, 'SMS', 'SERVICE', 'OPTED_IN', 'SIGN_UP_FORM', v_phone, disclosure, at, at);
  END IF;
  RETURN 'accepted';
END $$;

CREATE FUNCTION hon.read_hon_founder_spots() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('capacity', (j->>'capacity')::integer, 'remaining', (j->>'remaining')::integer)
  FROM (SELECT hon.saas_founder_pool_json() j) x
$$;

CREATE FUNCTION hon.read_hq_prospect_demo_requests(p_subject text, p_prospect uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; result jsonb;
BEGIN
  actor := hon.require_hq_marketing_actor(p_subject, true);
  IF p_prospect IS NULL THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM hon.hq_prospects WHERE id = p_prospect) THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  result := jsonb_build_object('requests', coalesce((SELECT jsonb_agg(jsonb_build_object('fullName', r.full_name, 'schoolName', r.school_name,
      'email', r.email, 'phone', r.phone_e164, 'studentsBand', r.students_band, 'currentSoftware', r.current_software, 'note', r.note,
      'language', r.language, 'emailOptIn', r.email_opt_in, 'textOptIn', r.text_opt_in, 'createdAt', hon.saas_ts(r.created_at))
      ORDER BY r.created_at DESC, r.id DESC)
    FROM (SELECT * FROM hon.hon_demo_requests WHERE prospect_id = p_prospect ORDER BY created_at DESC, id DESC LIMIT 20) r), '[]'::jsonb),
    'asOf', hon.saas_ts(clock_timestamp()));
  PERFORM hon.require_hq_marketing_actor(p_subject, true);
  RETURN result;
END $$;

DO $$ DECLARE r text; f text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.hon_demo_requests FROM %I', r);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon_demo_text(jsonb,integer)','submit_hon_demo_request(jsonb,text,text,text)','read_hon_founder_spots()',
      'read_hq_prospect_demo_requests(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.submit_hon_demo_request(jsonb,text,text,text), hon.read_hon_founder_spots(),
      hon.read_hq_prospect_demo_requests(text,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
