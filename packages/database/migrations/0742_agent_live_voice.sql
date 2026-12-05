BEGIN;

-- Gemini Live realtime voice calls (0742, allocated by the coordinator 2026-12-04 20:43Z). Spec:
-- docs/architecture/GEMINI_LIVE_VOICE.md. Owner: David asked for AI conversations "like chatgpt voice", said "I want
-- quality which is best", then chose Gemini Live on the decision card (2026-12-04 20:51Z). This builds the spend path;
-- a paid call still needs the Google key, GEMINI_LIVE_PAID_CALL_APPROVED, HON_LIVE_VOICE_APPROVED and a deploy.
--   L1  Who: the direct human (hon.ai_evidence_actor) who holds the agent at this school with BOTH keys (0635
--       hon.principal_has_ai_agent), with Complete live. HON and the four analysts (Claire, Alex, Jordan, Lena).
--   L2  A call is one realtime session between the browser and Google. HON stores no audio and no transcript.
--   L3  A paid add-on per school (David 2026-12-04 21:24Z: "Make $20/50/100 option"): LIVE_20, LIVE_50 or LIVE_100 a
--       month, each with its minutes a UTC month (hon.agent_live_limits addonMinutes), or PAY_AS_YOU_GO (David 21:25Z:
--       "Add pay as you go"): billed per minute used, with a 1,000-minute monthly safety cap. Prices (David's cards
--       2026-12-04): $20 = 200, $50 = 500, $100 = 1,000 minutes a month; pay as you go 10 cents a minute. HQ owners set it per school
--       (hon.command_school_live_voice_addon, versioned, append-only command log) until live payments exist. No add-on,
--       no live call. A call lasts at most 10 minutes, a person talks at most 30 minutes a UTC day, at most 2 calls run
--       at once per school, and a call's length is cut to what is left of the person's day and the school's add-on month.
--   L4  Spend: the add-on pays for the minutes, so a call never uses customer credits. Internally it holds 1 unit per
--       started minute (the S4 reservation, so the organization ceiling, pauses and UNKNOWN recovery still apply), the
--       whole call reserved under the organization budget lock before the browser gets a token, and settled to the
--       minutes used when the call ends. Google tokens are issued one 60-second window at a time (begin, then
--       hon.extend_agent_live_session in the last 30 s of each window), and a call is never settled below the token
--       time issued, so hanging up early cannot keep a token talking for free. A call never ended is settled at the
--       token time issued once its last window has closed. The
--       provider reports Live usage only to the browser, so the ledger records the per-minute maximum as the cost
--       estimate for the minutes used; HQ reconciles with Google's bill.
--   L5  The facts a call may talk about are read here, with the same readers and permissions as written answers.
--   L6  Runtime gets EXECUTE on four entry points and no table privilege. Joins every shared S4 function as AGENT_LIVE.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.agent_speech_limits()') IS NULL OR to_regclass('hon.agent_speech_clips') IS NULL
    OR to_regprocedure('hon.read_specialist_school_facts(text,text,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION '0742 requires 0652 and 0260'; END IF;
END $$;

CREATE FUNCTION hon.agent_live_limits() RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('maxCallSeconds',600,'dailySecondsPerPerson',1800,'concurrentPerSchool',2,
    'addonMinutes',jsonb_build_object('LIVE_20',200,'LIVE_50',500,'LIVE_100',1000,'PAY_AS_YOU_GO',1000),
    'addonPriceUsdCents',jsonb_build_object('LIVE_20',2000,'LIVE_50',5000,'LIVE_100',10000),'payAsYouGoUsdCentsPerMinute',10,
    'creditsPerMinute',1,'maxProviderCostMicrounitsPerMinute',60000,'settleGraceSeconds',120,'tokenWindowSeconds',60,'renewWithinSeconds',30,
    'providerId','GOOGLE_GEMINI','modelId','gemini-3.1-flash-live-preview',
    'voices',jsonb_build_object('hon','Kore','claire','Despina','alex','Orus','jordan','Iapetus','lena','Aoede'))
$$;
-- A call's worst-case provider cost: every started minute at the per-minute maximum.
CREATE FUNCTION hon.agent_live_max_cost(p_seconds integer) RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT ((greatest(coalesce(p_seconds,0),0) + 59) / 60)::bigint * (hon.agent_live_limits()->>'maxProviderCostMicrounitsPerMinute')::bigint
$$;

-- ---- L3: the paid add-on per school, set by an HQ owner ----
CREATE TABLE hon.school_live_voice_addons (
  school_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  plan text NOT NULL CHECK (plan IN ('OFF','LIVE_20','LIVE_50','LIVE_100','PAY_AS_YOU_GO')),
  reason text NOT NULL CHECK (reason = btrim(reason) AND length(reason) BETWEEN 10 AND 500),
  version integer NOT NULL CHECK (version >= 1),
  updated_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id) ON DELETE RESTRICT
);
-- Append-only command log: who, when, which school, from which plan to which, why; also the idempotency record.
CREATE TABLE hon.school_live_voice_addon_commands (
  command_key uuid PRIMARY KEY,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  actor_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  school_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  prior_plan text NOT NULL CHECK (prior_plan IN ('OFF','LIVE_20','LIVE_50','LIVE_100','PAY_AS_YOU_GO')),
  plan text NOT NULL CHECK (plan IN ('OFF','LIVE_20','LIVE_50','LIVE_100','PAY_AS_YOU_GO')),
  reason text NOT NULL,
  prior_version integer NOT NULL CHECK (prior_version >= 0),
  resulting_version integer NOT NULL CHECK (resulting_version = prior_version + 1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id) ON DELETE RESTRICT
);
CREATE FUNCTION hon.guard_live_voice_addon_commands() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'LIVE_VOICE_ADDON_COMMAND_IMMUTABLE' USING ERRCODE='55000'; END $$;
CREATE TRIGGER school_live_voice_addon_commands_immutable BEFORE UPDATE OR DELETE ON hon.school_live_voice_addon_commands
  FOR EACH ROW EXECUTE FUNCTION hon.guard_live_voice_addon_commands();
CREATE TRIGGER school_live_voice_addon_commands_no_truncate BEFORE TRUNCATE ON hon.school_live_voice_addon_commands
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_live_voice_addon_commands();
CREATE FUNCTION hon.guard_live_voice_addons() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR NEW.school_id <> OLD.school_id OR NEW.organization_id <> OLD.organization_id OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'LIVE_VOICE_ADDON_IMMUTABLE' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER school_live_voice_addons_guard BEFORE UPDATE OR DELETE ON hon.school_live_voice_addons FOR EACH ROW EXECUTE FUNCTION hon.guard_live_voice_addons();
CREATE TRIGGER school_live_voice_addons_no_truncate BEFORE TRUNCATE ON hon.school_live_voice_addons FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_live_voice_addons();
ALTER TABLE hon.school_live_voice_addons ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.school_live_voice_addons FORCE ROW LEVEL SECURITY;
ALTER TABLE hon.school_live_voice_addon_commands ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.school_live_voice_addon_commands FORCE ROW LEVEL SECURITY;

-- The school's add-on seconds a UTC month; 0 without an add-on.
CREATE FUNCTION hon.agent_live_addon_seconds(p_school uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT coalesce((SELECT (hon.agent_live_limits()->'addonMinutes'->>a.plan)::integer * 60 FROM hon.school_live_voice_addons a
    WHERE a.school_id = p_school AND a.plan <> 'OFF'), 0)
$$;

CREATE TABLE hon.agent_live_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, school_id uuid NOT NULL,
  agent_key text NOT NULL CHECK (agent_key IN ('hon','claire','alex','jordan','lena')),
  requested_by uuid NOT NULL REFERENCES hon.principals(id),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200 AND idempotency_key = btrim(idempotency_key) AND idempotency_key !~ '[[:cntrl:]]'),
  status text NOT NULL CHECK (status IN ('SENDING', 'COMPLETED', 'FAILED', 'UNKNOWN')),
  reason text CHECK (reason IS NULL OR reason ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  max_seconds integer NOT NULL CHECK (max_seconds BETWEEN 60 AND 600),
  -- Seconds of Google token time issued so far (one 60-second window at begin, one more per renewal). A call is never
  -- settled below this, so ending early cannot keep a token talking for free (review P2 on #763).
  granted_seconds integer NOT NULL CHECK (granted_seconds BETWEEN 1 AND max_seconds),
  used_seconds integer CHECK (used_seconds IS NULL OR used_seconds BETWEEN 0 AND max_seconds),
  reserved_credits integer NOT NULL DEFAULT 0 CHECK (reserved_credits >= 0),
  held_at timestamptz,
  usage_id uuid UNIQUE REFERENCES hon.ai_usage_ledger(id),
  provider_request_id uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), ended_at timestamptz,
  UNIQUE (requested_by, idempotency_key),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id),
  CHECK (status <> 'SENDING' OR reserved_credits > 0),
  CHECK ((status = 'COMPLETED') = (used_seconds IS NOT NULL AND usage_id IS NOT NULL))
);
CREATE INDEX agent_live_sessions_hold_idx ON hon.agent_live_sessions (organization_id) WHERE reserved_credits > 0;
CREATE INDEX agent_live_sessions_requester_idx ON hon.agent_live_sessions (requested_by, created_at DESC);
CREATE INDEX agent_live_sessions_school_idx ON hon.agent_live_sessions (school_id, created_at DESC);
ALTER TABLE hon.agent_live_sessions ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.agent_live_sessions FORCE ROW LEVEL SECURITY;

-- The same S4 guards as every agent caller (0474, 0638, 0652).
CREATE TRIGGER ai_spend_start_guard BEFORE INSERT ON hon.agent_live_sessions FOR EACH ROW EXECUTE FUNCTION hon.ai_spend_start_guard();
CREATE TRIGGER ai_spend_reserve_guard BEFORE UPDATE OF reserved_credits ON hon.agent_live_sessions
  FOR EACH ROW WHEN (NEW.reserved_credits > OLD.reserved_credits) EXECUTE FUNCTION hon.ai_spend_reserve_guard();
CREATE TRIGGER ai_spend_reserve_guard_insert BEFORE INSERT ON hon.agent_live_sessions
  FOR EACH ROW WHEN (NEW.reserved_credits > 0) EXECUTE FUNCTION hon.ai_spend_reserve_guard();
CREATE TRIGGER zz_ai_hold_origin BEFORE INSERT OR UPDATE ON hon.agent_live_sessions FOR EACH ROW EXECUTE FUNCTION hon.ai_stamp_hold_origin();

-- L1: the requester, or NULL when this person may not have a live call with this agent at this school now.
CREATE FUNCTION hon.agent_live_actor(p_subject text, p_agent text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid;
BEGIN
  IF p_agent IS NULL OR NOT (hon.agent_live_limits()->'voices') ? p_agent THEN RETURN NULL; END IF;
  actor := hon.ai_evidence_actor(p_subject);
  IF NOT coalesce(hon.principal_has_ai_agent(actor, hon.current_organization_id(), hon.current_school_id(), p_agent), false)
     OR NOT hon.hon_reply_complete_live(hon.current_organization_id()) THEN
    RETURN NULL;
  END IF;
  RETURN actor;
END $$;

-- Seconds counted against a limit: a finished call counts what it used, an open or unknown call its whole length.
CREATE FUNCTION hon.agent_live_counted_seconds(p_status text, p_used integer, p_max integer) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN p_status = 'COMPLETED' THEN coalesce(p_used, 0) WHEN p_status IN ('SENDING', 'UNKNOWN') THEN p_max ELSE 0 END
$$;

-- One ledger row for one call (S4-a): minutes started, creditsPerMinute (1 internal unit) each, cost estimated at the per-minute maximum.
CREATE FUNCTION hon.agent_live_record(p_id uuid, p_seconds integer, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c hon.agent_live_sessions%ROWTYPE; lim jsonb := hon.agent_live_limits(); minutes integer; uid uuid;
BEGIN
  SELECT * INTO STRICT c FROM hon.agent_live_sessions WHERE id = p_id FOR UPDATE;
  IF c.status <> 'SENDING' OR c.usage_id IS NOT NULL THEN RAISE EXCEPTION 'AGENT_LIVE_OUTCOME_REPLAY' USING ERRCODE = '40001'; END IF;
  minutes := (least(greatest(p_seconds, 0), c.max_seconds) + 59) / 60;
  INSERT INTO hon.ai_usage_ledger(organization_id, school_id, initiator_principal_id, provider_code, model_code, modality,
      input_units, output_units, provider_cost_microunits, customer_credits, correlation_id, source_invocation_id, spend_class, occurred_at)
    VALUES (c.organization_id, c.school_id, c.requested_by, lim->>'providerId', lim->>'modelId', 'VOICE_OUTPUT',
      least(greatest(p_seconds, 0), c.max_seconds), 0, hon.agent_live_max_cost(least(greatest(p_seconds, 0), c.max_seconds)),
      minutes * (lim->>'creditsPerMinute')::integer,
      coalesce(nullif(current_setting('app.hon_request_id', true), '')::uuid, gen_random_uuid()), c.id, 'AGENT_INFERENCE', c.held_at)
    RETURNING id INTO uid;
  UPDATE hon.agent_live_sessions SET status = 'COMPLETED', reason = p_reason, used_seconds = least(greatest(p_seconds, 0), c.max_seconds),
    usage_id = uid, reserved_credits = 0, ended_at = clock_timestamp(), updated_at = clock_timestamp()
  WHERE id = c.id;
  RETURN jsonb_build_object('sessionId', c.id, 'status', 'COMPLETED', 'usedSeconds', least(greatest(p_seconds, 0), c.max_seconds),
    'credits', minutes * (lim->>'creditsPerMinute')::integer);
END $$;

-- A call whose last token window closed (plus a grace) and was never ended is settled at the token time issued.
CREATE FUNCTION hon.agent_live_settle_expired(p_org uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE r record; n integer := 0; grace interval := make_interval(secs => (hon.agent_live_limits()->>'settleGraceSeconds')::integer);
BEGIN
  FOR r IN SELECT id, granted_seconds FROM hon.agent_live_sessions WHERE organization_id = p_org AND status = 'SENDING' AND usage_id IS NULL
      AND held_at IS NOT NULL AND held_at + make_interval(secs => granted_seconds) + grace < clock_timestamp() ORDER BY held_at, id FOR UPDATE SKIP LOCKED LOOP
    PERFORM hon.agent_live_record(r.id, r.granted_seconds, 'NOT_ENDED'); n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- What a panel shows: whether a live call can start now, and how many minutes are left for this person today.
CREATE FUNCTION hon.read_agent_live_status(p_subject text, p_agent text, p_ready boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid := hon.current_organization_id(); school uuid := hon.current_school_id(); at timestamptz := clock_timestamp();
  lim jsonb := hon.agent_live_limits(); actor uuid; why text; day_used integer := 0; month_used integer := 0; left_s integer;
BEGIN
  IF p_agent IS NULL OR NOT (lim->'voices') ? p_agent THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE = '22023'; END IF;
  actor := hon.agent_live_actor(p_subject, p_agent);
  IF actor IS NULL THEN why := 'NOT_INCLUDED';
  ELSIF hon.agent_live_addon_seconds(school) = 0 THEN why := 'ADDON_REQUIRED';
  ELSIF hon.ai_spend_allowed(org, school, at, 'AGENT_INFERENCE') IS NOT NULL THEN why := 'PAUSED';
  ELSIF NOT coalesce(p_ready, false) THEN why := 'NOT_CONFIGURED';
  END IF;
  IF actor IS NOT NULL THEN
    SELECT coalesce(sum(hon.agent_live_counted_seconds(status, used_seconds, max_seconds)), 0) INTO day_used FROM hon.agent_live_sessions
      WHERE requested_by = actor AND created_at >= (date_trunc('day', at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC');
  END IF;
  SELECT coalesce(sum(hon.agent_live_counted_seconds(status, used_seconds, max_seconds)), 0) INTO month_used FROM hon.agent_live_sessions
    WHERE school_id = school AND created_at >= (date_trunc('month', at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC');
  left_s := greatest(0, least((lim->>'maxCallSeconds')::integer, (lim->>'dailySecondsPerPerson')::integer - day_used, hon.agent_live_addon_seconds(school) - month_used));
  IF why IS NULL AND left_s < 60 THEN why := CASE WHEN (lim->>'dailySecondsPerPerson')::integer - day_used < 60 THEN 'DAILY_LIMIT' ELSE 'MONTHLY_LIMIT' END; END IF;
  RETURN jsonb_build_object('live', why IS NULL, 'reason', why, 'callSeconds', CASE WHEN why IS NULL THEN left_s - left_s % 60 ELSE 0 END);
END $$;

-- Begins one call for one key: every check, the limits and the reservation in one transaction, then the facts the call
-- may talk about. A replay returns the same call and never a second token. Refusals raise and write nothing.
CREATE FUNCTION hon.begin_agent_live_session(p_subject text, p_agent text, p_key text, p_ready boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE budget_locked boolean; actor uuid; lim jsonb := hon.agent_live_limits(); c hon.agent_live_sessions%ROWTYPE;
  org uuid := hon.current_organization_id(); school uuid := hon.current_school_id(); at timestamptz;
  day_used integer; month_used integer; addon integer; open_calls integer; secs integer; credits integer; facts jsonb; spec jsonb;
BEGIN
  IF p_agent IS NULL OR NOT (lim->'voices') ? p_agent
     OR p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 200 OR p_key <> btrim(p_key) OR p_key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE = '22023';
  END IF;
  actor := hon.ai_evidence_actor(p_subject);
  -- The per-key lock comes before ai.budget:<org> (0194 asks the budget lock first) because nothing else ever takes this
  -- key's lock while holding the budget lock: it only serializes replays of one key, so it cannot close a cycle.
  PERFORM pg_advisory_xact_lock(hashtextextended('agent.live:' || actor::text || ':' || p_key, 0));
  SELECT * INTO c FROM hon.agent_live_sessions WHERE requested_by = actor AND idempotency_key = p_key;
  IF FOUND THEN
    IF c.agent_key <> p_agent OR c.school_id <> school OR c.organization_id <> org THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE = '23505'; END IF;
    RETURN jsonb_build_object('sessionId', c.id, 'status', c.status, 'replayed', true);
  END IF;
  IF hon.agent_live_actor(p_subject, p_agent) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'AGENT_LIVE_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF NOT coalesce(p_ready, false) THEN RAISE EXCEPTION 'AGENT_LIVE_NOT_CONFIGURED' USING ERRCODE = '55000'; END IF;
  -- Budget lock first (as every S4 prepare), then settle calls that must be over, then the per-school limit lock.
  budget_locked := hon.ai_budget_lock(org);
  PERFORM hon.agent_live_settle_expired(org);
  PERFORM pg_advisory_xact_lock(hashtextextended('agent.live.school:' || school::text, 0));
  at := clock_timestamp();
  IF hon.ai_spend_allowed(org, school, at, 'AGENT_INFERENCE') IS NOT NULL THEN RAISE EXCEPTION 'AGENT_LIVE_UNAVAILABLE' USING ERRCODE = '55000'; END IF;
  addon := hon.agent_live_addon_seconds(school);
  IF addon = 0 THEN RAISE EXCEPTION 'AGENT_LIVE_ADDON_REQUIRED' USING ERRCODE = '55000'; END IF;
  SELECT count(*) INTO open_calls FROM hon.agent_live_sessions WHERE school_id = school AND status = 'SENDING';
  IF open_calls >= (lim->>'concurrentPerSchool')::integer THEN RAISE EXCEPTION 'AGENT_LIVE_BUSY' USING ERRCODE = '54000'; END IF;
  SELECT coalesce(sum(hon.agent_live_counted_seconds(status, used_seconds, max_seconds)), 0) INTO day_used FROM hon.agent_live_sessions
    WHERE requested_by = actor AND created_at >= (date_trunc('day', at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC');
  SELECT coalesce(sum(hon.agent_live_counted_seconds(status, used_seconds, max_seconds)), 0) INTO month_used FROM hon.agent_live_sessions
    WHERE school_id = school AND created_at >= (date_trunc('month', at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC');
  IF (lim->>'dailySecondsPerPerson')::integer - day_used < 60 THEN RAISE EXCEPTION 'AGENT_LIVE_DAILY_LIMIT' USING ERRCODE = '54000'; END IF;
  IF addon - month_used < 60 THEN RAISE EXCEPTION 'AGENT_LIVE_MONTHLY_LIMIT' USING ERRCODE = '54000'; END IF;
  secs := least((lim->>'maxCallSeconds')::integer, (lim->>'dailySecondsPerPerson')::integer - day_used, addon - month_used);
  secs := secs - secs % 60;
  credits := (secs / 60) * (lim->>'creditsPerMinute')::integer;
  -- ai.budget:<org> is held (above): the organization ceiling with this call's whole reservation.
  IF hon.ai_org_committed_credits(org, at) + credits > hon.ai_org_ceiling(org, at) THEN RAISE EXCEPTION 'AGENT_LIVE_BUDGET_REACHED' USING ERRCODE = '54000'; END IF;
  -- L5: the facts, read fresh with the readers written answers use; each re-checks its own permissions.
  BEGIN
    IF p_agent = 'hon' THEN
      facts := CASE WHEN hon.principal_has_school_permission(actor, org, school, 'reporting.view')
        THEN hon.read_school_command_center(p_subject, org, school)->'metrics' END;
    ELSE
      spec := hon.read_specialist_school_facts(p_subject, p_agent, org, school);
      facts := spec->'facts';
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN facts := NULL;
  END;
  -- Authority again after every lock and read of the command, before anything is reserved.
  IF hon.agent_live_actor(p_subject, p_agent) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'AGENT_LIVE_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  INSERT INTO hon.agent_live_sessions (organization_id, school_id, agent_key, requested_by, idempotency_key, status, max_seconds, granted_seconds, reserved_credits)
    VALUES (org, school, p_agent, actor, p_key, 'SENDING', secs, least(secs, (lim->>'tokenWindowSeconds')::integer), credits)
    RETURNING * INTO c;
  RETURN jsonb_build_object('sessionId', c.id, 'status', c.status, 'replayed', false, 'agent', c.agent_key, 'maxSeconds', c.max_seconds,
    'grantedSeconds', c.granted_seconds, 'windowEndsAt', hon.saas_ts(c.held_at + make_interval(secs => c.granted_seconds)),
    'providerId', lim->>'providerId', 'modelId', lim->>'modelId', 'voice', lim->'voices'->>c.agent_key, 'providerRequestId', c.provider_request_id,
    'facts', coalesce(facts, jsonb_build_object('availability', 'NOT_AUTHORIZED'))::text);
END $$;

-- The token could not be made. PRE_SEND and FAILED release the hold (no call can have started); UNKNOWN keeps it and the
-- call settles at the token time issued once that window has closed.
CREATE FUNCTION hon.fail_agent_live_session(p_subject text, p_session uuid, p_outcome text, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.ai_evidence_actor(p_subject); c hon.agent_live_sessions%ROWTYPE;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('PRE_SEND', 'FAILED', 'UNKNOWN')
     OR p_reason IS NULL OR p_reason NOT IN ('CONFIGURATION_REQUIRED', 'UNSUPPORTED_PROVIDER', 'INVALID_REQUEST', 'PROVIDER_REJECTED', 'PROVIDER_UNKNOWN', 'PROVIDER_UNAVAILABLE')
     OR (p_reason = 'PROVIDER_UNAVAILABLE' AND p_outcome <> 'FAILED') THEN
    RAISE EXCEPTION 'INVALID_AGENT_LIVE_OUTCOME' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO c FROM hon.agent_live_sessions WHERE id = p_session AND organization_id = hon.current_organization_id()
    AND school_id = hon.current_school_id() AND requested_by = actor FOR UPDATE;
  IF NOT FOUND OR c.status <> 'SENDING' THEN RAISE EXCEPTION 'AGENT_LIVE_OUTCOME_REPLAY' USING ERRCODE = '40001'; END IF;
  IF p_outcome = 'UNKNOWN' THEN RETURN; END IF;
  UPDATE hon.agent_live_sessions SET status = 'FAILED', reason = p_reason, reserved_credits = 0, ended_at = clock_timestamp(), updated_at = clock_timestamp()
  WHERE id = c.id;
END $$;

-- The browser ended the call: the seconds it reports, never more than the call's length or the time since it began
-- (plus 30 seconds for the network), and never less than the token time already issued, are settled. Ending twice
-- returns the first result.
CREATE FUNCTION hon.end_agent_live_session(p_subject text, p_session uuid, p_seconds integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.ai_evidence_actor(p_subject); c hon.agent_live_sessions%ROWTYPE; elapsed integer;
BEGIN
  IF p_session IS NULL OR p_seconds IS NULL OR p_seconds NOT BETWEEN 0 AND 86400 THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE = '22023'; END IF;
  SELECT * INTO c FROM hon.agent_live_sessions WHERE id = p_session AND organization_id = hon.current_organization_id()
    AND school_id = hon.current_school_id() AND requested_by = actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AGENT_LIVE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF c.status = 'COMPLETED' THEN
    RETURN jsonb_build_object('sessionId', c.id, 'status', c.status, 'usedSeconds', c.used_seconds,
      'credits', ((c.used_seconds + 59) / 60) * (hon.agent_live_limits()->>'creditsPerMinute')::integer);
  END IF;
  IF c.status <> 'SENDING' THEN RETURN jsonb_build_object('sessionId', c.id, 'status', c.status, 'usedSeconds', 0, 'credits', 0); END IF;
  elapsed := ceil(extract(epoch FROM clock_timestamp() - c.held_at))::integer + 30;
  RETURN hon.agent_live_record(c.id, least(c.max_seconds, greatest(least(p_seconds, elapsed), c.granted_seconds)), 'ENDED');
END $$;

-- One more token window for a call in progress: only for the caller's own open call, only in the last 30 seconds of the
-- current window (never after it closed), never past the call's length, and only while the person still holds the agent,
-- the school still has its add-on and no spend hold applies. The API makes the next Google token only after this succeeds.
CREATE FUNCTION hon.extend_agent_live_session(p_subject text, p_session uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.ai_evidence_actor(p_subject); c hon.agent_live_sessions%ROWTYPE; lim jsonb := hon.agent_live_limits();
  ends timestamptz; granted integer;
BEGIN
  IF p_session IS NULL THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE = '22023'; END IF;
  SELECT * INTO c FROM hon.agent_live_sessions WHERE id = p_session AND organization_id = hon.current_organization_id()
    AND school_id = hon.current_school_id() AND requested_by = actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AGENT_LIVE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF c.status <> 'SENDING' OR c.usage_id IS NOT NULL THEN RAISE EXCEPTION 'AGENT_LIVE_CALL_OVER' USING ERRCODE = '55000'; END IF;
  ends := c.held_at + make_interval(secs => c.granted_seconds);
  IF clock_timestamp() >= ends THEN RAISE EXCEPTION 'AGENT_LIVE_CALL_OVER' USING ERRCODE = '55000'; END IF;
  IF c.granted_seconds >= c.max_seconds THEN RAISE EXCEPTION 'AGENT_LIVE_CALL_LIMIT' USING ERRCODE = '54000'; END IF;
  IF clock_timestamp() < ends - make_interval(secs => (lim->>'renewWithinSeconds')::integer) THEN
    RAISE EXCEPTION 'AGENT_LIVE_TOO_EARLY' USING ERRCODE = '55000';
  END IF;
  IF hon.agent_live_actor(p_subject, c.agent_key) IS DISTINCT FROM actor OR hon.agent_live_addon_seconds(c.school_id) = 0 THEN
    RAISE EXCEPTION 'AGENT_LIVE_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  -- An HQ pause (or a school or organization spend hold) stops new windows, as it stops new calls (review P3).
  IF hon.ai_spend_allowed(c.organization_id, c.school_id, clock_timestamp(), 'AGENT_INFERENCE') IS NOT NULL THEN
    RAISE EXCEPTION 'AGENT_LIVE_UNAVAILABLE' USING ERRCODE = '55000';
  END IF;
  granted := least(c.max_seconds, c.granted_seconds + (lim->>'tokenWindowSeconds')::integer);
  UPDATE hon.agent_live_sessions SET granted_seconds = granted, updated_at = clock_timestamp() WHERE id = c.id;
  RETURN jsonb_build_object('sessionId', c.id, 'grantedSeconds', granted, 'maxSeconds', c.max_seconds,
    'windowEndsAt', hon.saas_ts(c.held_at + make_interval(secs => granted)));
END $$;

-- ---- S4 enumerations: Gemini Live calls join every shared spend function as AGENT_LIVE ----
-- 0652 body plus Gemini Live calls (0742).
CREATE OR REPLACE FUNCTION hon.ai_org_committed_credits(p_org uuid, p_at timestamptz) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  -- Agent-inference ledger credits in the window plus every agent hold that counts (hon.ai_hold_counts), across all
  -- nine agent callers (three specialists, the HON reply, parent Eian turns, the shared text proposals, Eian speech clips, staff agent speech clips and Gemini Live calls) and all schools of the organization. Callers hold ai.budget:<org> (hon.ai_budget_lock) and evaluate
  -- this in a statement that starts after the lock (READ COMMITTED), so every earlier committed hold is visible.
  -- A hold's time is its immutable held_at (stamped when the hold was taken), never the mutable updated_at.
  WITH w AS (SELECT hon.ai_spend_window(p_org, p_at) AS r)
  SELECT (SELECT coalesce(sum(u.customer_credits),0) FROM hon.ai_usage_ledger u, w
           WHERE u.organization_id=p_org AND u.spend_class='AGENT_INFERENCE' AND u.occurred_at>=lower(w.r) AND u.occurred_at<upper(w.r))
       + (SELECT coalesce(sum(i.reserved_credits),0) FROM hon.marketing_ai_invocations i, w WHERE i.organization_id=p_org AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum(i.reserved_credits),0) FROM hon.teaching_ai_invocations i, w WHERE i.organization_id=p_org AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum(i.reserved_credits),0) FROM hon.chad_follow_up_invocations i, w WHERE i.organization_id=p_org AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum(i.reserved_credits),0) FROM hon.hon_reply_invocations i, w WHERE i.organization_id=p_org AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum(i.reserved_credits),0) FROM hon.eian_turns i, w WHERE i.organization_id=p_org AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum(i.reserved_credits),0) FROM hon.ai_text_proposals i, w WHERE i.organization_id=p_org AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum(i.reserved_credits),0) FROM hon.eian_speech_clips i, w WHERE i.organization_id=p_org AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum(i.reserved_credits),0) FROM hon.agent_speech_clips i, w WHERE i.organization_id=p_org AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum(i.reserved_credits),0) FROM hon.agent_live_sessions i, w WHERE i.organization_id=p_org AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at));
$$;

-- 0652 body plus Gemini Live calls (0742).
CREATE OR REPLACE FUNCTION hon.ai_school_committed_cost_micros(p_org uuid, p_school uuid, p_at timestamptz) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  WITH w AS (SELECT hon.ai_spend_window(p_org, p_at) AS r)
  SELECT (SELECT coalesce(sum(u.provider_cost_microunits),0) FROM hon.ai_usage_ledger u, w
           WHERE u.organization_id=p_org AND u.school_id=p_school AND u.spend_class='AGENT_INFERENCE' AND u.occurred_at>=lower(w.r) AND u.occurred_at<upper(w.r))
       + (SELECT coalesce(sum(coalesce(p.max_provider_cost_microunits,1000000)),0) FROM hon.marketing_ai_invocations i CROSS JOIN w LEFT JOIN hon.ai_invocation_plans p ON p.id=i.plan_id
           WHERE i.organization_id=p_org AND i.school_id=p_school AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum(coalesce(p.max_provider_cost_microunits,1000000)),0) FROM hon.teaching_ai_invocations i CROSS JOIN w LEFT JOIN hon.ai_invocation_plans p ON p.id=i.plan_id
           WHERE i.organization_id=p_org AND i.school_id=p_school AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum(coalesce(p.max_provider_cost_microunits,1000000)),0) FROM hon.chad_follow_up_invocations i CROSS JOIN w LEFT JOIN hon.ai_invocation_plans p ON p.id=i.plan_id
           WHERE i.organization_id=p_org AND i.school_id=p_school AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum(coalesce(p.max_provider_cost_microunits,1000000)),0) FROM hon.hon_reply_invocations i CROSS JOIN w LEFT JOIN hon.ai_invocation_plans p ON p.id=i.plan_id
           WHERE i.organization_id=p_org AND i.school_id=p_school AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum(coalesce(p.max_provider_cost_microunits,1000000)),0) FROM hon.eian_turns i CROSS JOIN w LEFT JOIN hon.ai_invocation_plans p ON p.id=i.plan_id
           WHERE i.organization_id=p_org AND i.school_id=p_school AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum(coalesce(p.max_provider_cost_microunits,1000000)),0) FROM hon.ai_text_proposals i CROSS JOIN w LEFT JOIN hon.ai_invocation_plans p ON p.id=i.plan_id
           WHERE i.organization_id=p_org AND i.school_id=p_school AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       -- A speech clip has no plan: its hold counts at the fixed per-clip maximum.
       + (SELECT coalesce(sum((hon.eian_speech_limits()->>'maxProviderCostMicrounits')::bigint),0) FROM hon.eian_speech_clips i CROSS JOIN w
           WHERE i.organization_id=p_org AND i.school_id=p_school AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       + (SELECT coalesce(sum((hon.agent_speech_limits()->>'maxProviderCostMicrounits')::bigint),0) FROM hon.agent_speech_clips i CROSS JOIN w
           WHERE i.organization_id=p_org AND i.school_id=p_school AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at))
       -- 0742: a live call has no plan: its hold counts at its own worst case (reserved minutes at the per-minute maximum).
       + (SELECT coalesce(sum(hon.agent_live_max_cost(i.max_seconds)),0) FROM hon.agent_live_sessions i CROSS JOIN w
           WHERE i.organization_id=p_org AND i.school_id=p_school AND i.reserved_credits>0 AND hon.ai_hold_counts(i.status,i.held_at,w.r,p_at));
$$;

-- 0652 body plus Gemini Live calls (0742) (no plan: the fixed per-clip maximum).
CREATE OR REPLACE FUNCTION hon.ai_org_open_agent_holds(p_org uuid)
RETURNS TABLE(held_at timestamptz, status text, reserved_credits bigint, max_provider_cost_microunits bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT i.held_at, i.status, i.reserved_credits::bigint, p.max_provider_cost_microunits::bigint FROM hon.marketing_ai_invocations i LEFT JOIN hon.ai_invocation_plans p ON p.id=i.plan_id WHERE i.organization_id=p_org AND i.reserved_credits>0
  UNION ALL SELECT i.held_at, i.status, i.reserved_credits::bigint, p.max_provider_cost_microunits::bigint FROM hon.teaching_ai_invocations i LEFT JOIN hon.ai_invocation_plans p ON p.id=i.plan_id WHERE i.organization_id=p_org AND i.reserved_credits>0
  UNION ALL SELECT i.held_at, i.status, i.reserved_credits::bigint, p.max_provider_cost_microunits::bigint FROM hon.chad_follow_up_invocations i LEFT JOIN hon.ai_invocation_plans p ON p.id=i.plan_id WHERE i.organization_id=p_org AND i.reserved_credits>0
  UNION ALL SELECT i.held_at, i.status, i.reserved_credits::bigint, p.max_provider_cost_microunits::bigint FROM hon.hon_reply_invocations i LEFT JOIN hon.ai_invocation_plans p ON p.id=i.plan_id WHERE i.organization_id=p_org AND i.reserved_credits>0
  UNION ALL SELECT i.held_at, i.status, i.reserved_credits::bigint, p.max_provider_cost_microunits::bigint FROM hon.eian_turns i LEFT JOIN hon.ai_invocation_plans p ON p.id=i.plan_id WHERE i.organization_id=p_org AND i.reserved_credits>0
  UNION ALL SELECT i.held_at, i.status, i.reserved_credits::bigint, p.max_provider_cost_microunits::bigint FROM hon.ai_text_proposals i LEFT JOIN hon.ai_invocation_plans p ON p.id=i.plan_id WHERE i.organization_id=p_org AND i.reserved_credits>0
  UNION ALL SELECT i.held_at, i.status, i.reserved_credits::bigint, (hon.eian_speech_limits()->>'maxProviderCostMicrounits')::bigint FROM hon.eian_speech_clips i WHERE i.organization_id=p_org AND i.reserved_credits>0
  UNION ALL SELECT i.held_at, i.status, i.reserved_credits::bigint, (hon.agent_speech_limits()->>'maxProviderCostMicrounits')::bigint FROM hon.agent_speech_clips i WHERE i.organization_id=p_org AND i.reserved_credits>0
  UNION ALL SELECT i.held_at, i.status, i.reserved_credits::bigint, hon.agent_live_max_cost(i.max_seconds) FROM hon.agent_live_sessions i WHERE i.organization_id=p_org AND i.reserved_credits>0;
$$;

ALTER TABLE hon.ai_unknown_resolutions DROP CONSTRAINT ai_unknown_resolutions_agent_check;
ALTER TABLE hon.ai_unknown_resolutions ADD CONSTRAINT ai_unknown_resolutions_agent_check CHECK (agent IN ('MARKETING','TEACHING','CHAD_FOLLOW_UP','HON_REPLY','EIAN','TEXT_PROPOSAL','EIAN_SPEECH','AGENT_SPEECH','AGENT_LIVE'));
ALTER TABLE hon.ai_late_provider_expenses DROP CONSTRAINT ai_late_provider_expenses_agent_check;
ALTER TABLE hon.ai_late_provider_expenses ADD CONSTRAINT ai_late_provider_expenses_agent_check CHECK (agent IN ('MARKETING','TEACHING','CHAD_FOLLOW_UP','HON_REPLY','EIAN','TEXT_PROPOSAL','EIAN_SPEECH','AGENT_SPEECH','AGENT_LIVE'));

-- 0652 body plus AGENT_LIVE.
CREATE OR REPLACE FUNCTION hon.read_ai_unknown_invocations_from_hq(p_subject text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_saas_hq_actor(p_subject, false); at timestamptz := clock_timestamp();
BEGIN
  RETURN jsonb_build_object(
    'open', coalesce((SELECT jsonb_agg(jsonb_build_object('agent',o.agent,'invocationId',o.id,'organizationId',o.organization_id,'schoolId',o.school_id,
        'status',o.status,'reservedCredits',o.reserved_credits,'heldAt',CASE WHEN o.held_at IS NULL THEN NULL ELSE hon.saas_ts(o.held_at) END,
        'countsAgainstCurrentWindow',coalesce(o.held_at <@ hon.ai_spend_window(o.organization_id, at), true)) ORDER BY o.held_at NULLS FIRST, o.id)
      FROM (SELECT * FROM (
          SELECT 'MARKETING' agent,id,organization_id,school_id,status,reserved_credits,held_at FROM hon.marketing_ai_invocations
          UNION ALL SELECT 'TEACHING',id,organization_id,school_id,status,reserved_credits,held_at FROM hon.teaching_ai_invocations
          UNION ALL SELECT 'CHAD_FOLLOW_UP',id,organization_id,school_id,status,reserved_credits,held_at FROM hon.chad_follow_up_invocations
          UNION ALL SELECT 'HON_REPLY',id,organization_id,school_id,status,reserved_credits,held_at FROM hon.hon_reply_invocations
          UNION ALL SELECT 'EIAN',id,organization_id,school_id,status,reserved_credits,held_at FROM hon.eian_turns
          UNION ALL SELECT 'TEXT_PROPOSAL',id,organization_id,school_id,status,reserved_credits,held_at FROM hon.ai_text_proposals
          UNION ALL SELECT 'EIAN_SPEECH',id,organization_id,school_id,status,reserved_credits,held_at FROM hon.eian_speech_clips
          UNION ALL SELECT 'AGENT_SPEECH',id,organization_id,school_id,status,reserved_credits,held_at FROM hon.agent_speech_clips
          UNION ALL SELECT 'AGENT_LIVE',id,organization_id,school_id,status,reserved_credits,held_at FROM hon.agent_live_sessions) a
        WHERE a.reserved_credits > 0 AND (a.status = 'UNKNOWN' OR (a.status = 'SENDING' AND a.held_at <= at - hon.ai_sending_stale_after()))
        ORDER BY a.held_at NULLS FIRST, a.id LIMIT 200) o), '[]'::jsonb),
    'resolved', coalesce((SELECT jsonb_agg((hon.ai_unknown_receipt(s.x, false) - 'replayed') || jsonb_build_object('reason',(s.x).reason,'evidence',(s.x).evidence,
        'resolvedByPrincipalId',(s.x).resolved_by_principal_id,'priorStatus',(s.x).prior_status,'heldAt',CASE WHEN (s.x).held_at IS NULL THEN NULL ELSE hon.saas_ts((s.x).held_at) END,
        'lateProviderExpense',(SELECT jsonb_build_object('expenseId',l.id,'providerCostMicrounits',l.provider_cost_microunits,
          'occurredAt',hon.saas_ts(l.occurred_at),'recordedAt',hon.saas_ts(l.recorded_at)) FROM hon.ai_late_provider_expenses l WHERE l.resolution_id=(s.x).id)) ORDER BY (s.x).resolved_at DESC, (s.x).id)
      FROM (SELECT x FROM hon.ai_unknown_resolutions x ORDER BY x.resolved_at DESC, x.id LIMIT 100) s), '[]'::jsonb),
    'staleAfterSeconds', extract(epoch FROM hon.ai_sending_stale_after())::integer,
    'asOf', hon.saas_ts(at));
END $$;

-- 0652 body plus AGENT_LIVE. For a speech clip (Eian or staff agent), inputTokens carries the characters spoken and outputTokens is 0;
-- for a Gemini Live call, inputTokens carries the seconds talked.
CREATE OR REPLACE FUNCTION hon.ai_unknown_validate(p_agent text, p_input jsonb) RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
DECLARE e jsonb := p_input->'evidence'; d text := p_input->>'decision';
  nonneg CONSTANT text := '^(0|[1-9][0-9]{0,11})$'; ref CONSTANT text := '^[A-Za-z0-9._:-]{1,200}$';
BEGIN
  IF p_agent IS NULL OR p_agent NOT IN ('MARKETING','TEACHING','CHAD_FOLLOW_UP','HON_REPLY','EIAN','TEXT_PROPOSAL','EIAN_SPEECH','AGENT_SPEECH','AGENT_LIVE') OR p_input IS NULL OR jsonb_typeof(p_input) <> 'object'
     OR coalesce((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k), ARRAY[]::text[]) <> ARRAY['decision','evidence','reason']
     OR jsonb_typeof(p_input->'decision') <> 'string' OR d NOT IN ('RECORD_PROVIDER_COST','NO_PROVIDER_CHARGE','WRITE_OFF')
     OR jsonb_typeof(p_input->'reason') <> 'string' OR (p_input->>'reason') <> btrim(p_input->>'reason') OR length(p_input->>'reason') NOT BETWEEN 10 AND 500
     OR jsonb_typeof(e) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_AI_UNKNOWN_RESOLUTION' USING ERRCODE='22023';
  END IF;
  IF d = 'RECORD_PROVIDER_COST' AND NOT (
       coalesce((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(e) k), ARRAY[]::text[]) = ARRAY['inputTokens','outputTokens','providerCostMicrounits','providerGenerationId']
       AND jsonb_typeof(e->'providerGenerationId') = 'string' AND (e->>'providerGenerationId') ~ ref
       AND jsonb_typeof(e->'inputTokens') = 'number' AND (e->>'inputTokens') ~ nonneg AND (e->>'inputTokens')::bigint <= 100000000
       AND jsonb_typeof(e->'outputTokens') = 'number' AND (e->>'outputTokens') ~ nonneg AND (e->>'outputTokens')::bigint <= 100000000
       AND jsonb_typeof(e->'providerCostMicrounits') = 'number' AND (e->>'providerCostMicrounits') ~ nonneg) THEN
    RAISE EXCEPTION 'INVALID_AI_UNKNOWN_RESOLUTION' USING ERRCODE='22023';
  END IF;
  IF d = 'NO_PROVIDER_CHARGE' AND NOT (
       coalesce((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(e) k), ARRAY[]::text[]) = ARRAY['providerLookupReference']
       AND jsonb_typeof(e->'providerLookupReference') = 'string' AND (e->>'providerLookupReference') ~ ref) THEN
    RAISE EXCEPTION 'INVALID_AI_UNKNOWN_RESOLUTION' USING ERRCODE='22023';
  END IF;
  IF d = 'WRITE_OFF' AND NOT (
       coalesce((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(e) k), ARRAY[]::text[]) = ARRAY['estimatedProviderCostMicrounits']
       AND jsonb_typeof(e->'estimatedProviderCostMicrounits') = 'number' AND (e->>'estimatedProviderCostMicrounits') ~ nonneg) THEN
    RAISE EXCEPTION 'INVALID_AI_UNKNOWN_RESOLUTION' USING ERRCODE='22023';
  END IF;
END $$;

-- 0652 body plus AGENT_LIVE (hon.agent_live_sessions): the same locks, checks, ledger, audit and outbox writes. A Gemini
-- Live call is resolved like a speech clip: no plan row, provider and model from hon.agent_live_limits().
CREATE OR REPLACE FUNCTION hon.resolve_ai_unknown_invocation(p_subject text, p_agent text, p_id uuid, p_input jsonb, p_key uuid, p_request_id uuid, p_correlation_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; tbl text; fp text; r hon.ai_unknown_resolutions%ROWTYPE; e jsonb; d text;
  v_org uuid; v_school uuid; v_requester uuid; v_work uuid; v_plan uuid; v_status text; v_reserved integer; v_usage uuid; v_held timestamptz;
  p hon.ai_invocation_plans%ROWTYPE; uid uuid; credits bigint; receipt jsonb;
  speech boolean := p_agent IN ('EIAN_SPEECH','AGENT_SPEECH','AGENT_LIVE'); lim jsonb; v_provider text; v_model text; v_modality hon.ai_modality;
BEGIN
  actor := hon.require_saas_hq_actor(p_subject, true);
  IF p_id IS NULL OR p_key IS NULL OR p_request_id IS NULL OR p_correlation_id IS NULL THEN RAISE EXCEPTION 'INVALID_AI_UNKNOWN_RESOLUTION' USING ERRCODE='22023'; END IF;
  PERFORM hon.ai_unknown_validate(p_agent, p_input);
  d := p_input->>'decision'; e := p_input->'evidence';
  fp := encode(sha256(convert_to(jsonb_build_object('agent',p_agent,'id',p_id,'input',p_input,'by',actor)::text,'UTF8')),'hex');
  -- Authority holds through the mutation (the D9/0185 pattern): the shared lock stops any user, principal, HQ grant
  -- or family grant change until this transaction ends, and authority is checked again after every wait, so an owner
  -- revoked or expired while this command waited is refused before any replay, ledger, audit or outbox write.
  LOCK TABLE hon.users, hon.principals, hon.hq_operator_grants, hon.family_access_grants IN SHARE MODE;
  IF hon.require_saas_hq_actor(p_subject, true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  -- Replays and concurrent attempts with one key resolve to one row.
  PERFORM pg_advisory_xact_lock(hashtextextended('ai.unknown:' || p_key::text, 0));
  IF hon.require_saas_hq_actor(p_subject, true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT * INTO r FROM hon.ai_unknown_resolutions WHERE resolution_key = p_key;
  IF FOUND THEN
    IF r.resolution_fingerprint <> fp THEN RAISE EXCEPTION 'AI_UNKNOWN_KEY_REUSED' USING ERRCODE='23505'; END IF;
    RETURN hon.ai_unknown_receipt(r, true);
  END IF;
  tbl := CASE p_agent WHEN 'MARKETING' THEN 'marketing_ai_invocations' WHEN 'TEACHING' THEN 'teaching_ai_invocations'
    WHEN 'CHAD_FOLLOW_UP' THEN 'chad_follow_up_invocations' WHEN 'HON_REPLY' THEN 'hon_reply_invocations' WHEN 'EIAN' THEN 'eian_turns'
    WHEN 'TEXT_PROPOSAL' THEN 'ai_text_proposals' WHEN 'EIAN_SPEECH' THEN 'eian_speech_clips' WHEN 'AGENT_SPEECH' THEN 'agent_speech_clips' WHEN 'AGENT_LIVE' THEN 'agent_live_sessions' END;
  IF tbl IS NULL THEN RAISE EXCEPTION 'INVALID_AI_UNKNOWN_RESOLUTION' USING ERRCODE='22023'; END IF;
  -- The invocation row is the only row lock taken; no budget lock is needed because a resolution only releases holds.
  -- A speech clip has no work item and no plan; its provider, model and unit come from its limits function.
  IF speech THEN
    EXECUTE format('SELECT organization_id,school_id,requested_by,status,reserved_credits,usage_id,held_at FROM hon.%I WHERE id=$1 FOR UPDATE', tbl)
      INTO v_org, v_school, v_requester, v_status, v_reserved, v_usage, v_held USING p_id;
  ELSE
    EXECUTE format('SELECT organization_id,school_id,requested_by,work_item_id,plan_id,status,reserved_credits,usage_id,held_at FROM hon.%I WHERE id=$1 FOR UPDATE', tbl)
      INTO v_org, v_school, v_requester, v_work, v_plan, v_status, v_reserved, v_usage, v_held USING p_id;
  END IF;
  -- The invocation row lock can wait behind a recording or another resolution: check authority again after it.
  IF hon.require_saas_hq_actor(p_subject, true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF v_org IS NULL THEN RAISE EXCEPTION 'AI_UNKNOWN_INVOCATION_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF v_usage IS NOT NULL OR v_reserved IS NULL OR v_reserved <= 0 OR (v_plan IS NULL AND NOT speech) OR v_status IS NULL OR v_status NOT IN ('UNKNOWN','SENDING') THEN
    RAISE EXCEPTION 'AI_UNKNOWN_NOT_RESOLVABLE' USING ERRCODE='23514';
  END IF;
  -- (Manus delta review P2) No trustworthy original hold time: fail closed for every decision and status. A missing
  -- held_at can prove neither staleness (a SENDING call may still be in flight) nor the window, and the UNKNOWN status of
  -- such a row may itself have been inferred from the mutable updated_at. The hold keeps counting (ai_hold_counts) and
  -- is never released here; no ledger row, resolution, audit or outbox row is written.
  IF v_held IS NULL THEN RAISE EXCEPTION 'AI_UNKNOWN_ORIGIN_UNAVAILABLE' USING ERRCODE='23514'; END IF;
  -- A SENDING hold is resolvable only once its immutable origin proves it stale (never from updated_at).
  IF v_status = 'SENDING' AND NOT (v_held <= clock_timestamp() - hon.ai_sending_stale_after()) THEN
    RAISE EXCEPTION 'AI_UNKNOWN_NOT_RESOLVABLE' USING ERRCODE='23514';
  END IF;
  IF speech THEN
    lim := CASE WHEN p_agent = 'AGENT_SPEECH' THEN hon.agent_speech_limits() WHEN p_agent = 'AGENT_LIVE' THEN hon.agent_live_limits() ELSE hon.eian_speech_limits() END;
    v_provider := lim->>'providerId'; v_model := lim->>'modelId'; v_modality := 'VOICE_OUTPUT';
  ELSE
    SELECT * INTO STRICT p FROM hon.ai_invocation_plans WHERE id = v_plan;
    v_provider := p.provider_id; v_model := p.model_id; v_modality := 'TEXT';
  END IF;
  IF d = 'RECORD_PROVIDER_COST' THEN
    -- 0742: for a Gemini Live call inputTokens carries the seconds talked; credits are per started minute and never more
    -- than the call reserved.
    credits := CASE WHEN p_agent = 'AGENT_LIVE'
      THEN least(((e->>'inputTokens')::bigint + 59) / 60 * (lim->>'creditsPerMinute')::bigint, v_reserved::bigint)
      ELSE ((e->>'inputTokens')::bigint + (e->>'outputTokens')::bigint + 999) / 1000 END;
    INSERT INTO hon.ai_usage_ledger(organization_id,school_id,initiator_principal_id,work_item_id,provider_code,model_code,modality,input_units,output_units,
        provider_cost_microunits,customer_credits,correlation_id,source_invocation_id,spend_class,occurred_at)
      VALUES (v_org,v_school,v_requester,v_work,v_provider,v_model,v_modality,(e->>'inputTokens')::bigint,(e->>'outputTokens')::bigint,
        (e->>'providerCostMicrounits')::bigint,credits,p_correlation_id,p_id,'AGENT_INFERENCE',v_held)
      RETURNING id INTO uid;
  ELSIF d = 'WRITE_OFF' THEN
    INSERT INTO hon.ai_usage_ledger(organization_id,school_id,initiator_principal_id,work_item_id,provider_code,model_code,modality,input_units,output_units,
        provider_cost_microunits,customer_credits,correlation_id,source_invocation_id,spend_class,occurred_at)
      VALUES (v_org,v_school,v_requester,v_work,v_provider,v_model,v_modality,0,0,(e->>'estimatedProviderCostMicrounits')::bigint,0,p_correlation_id,p_id,'AGENT_INFERENCE',v_held)
      RETURNING id INTO uid;
  END IF;
  EXECUTE format('UPDATE hon.%I SET status=''UNKNOWN'',reason=''PROVIDER_UNKNOWN'',reserved_credits=0,usage_id=$2,updated_at=clock_timestamp() WHERE id=$1', tbl) USING p_id, uid;
  INSERT INTO hon.ai_unknown_resolutions(agent,invocation_id,organization_id,school_id,prior_status,held_at,released_credits,decision,reason,evidence,ledger_entry_id,
      resolution_key,resolution_fingerprint,resolved_by_principal_id)
    VALUES (p_agent,p_id,v_org,v_school,v_status,v_held,v_reserved,d,p_input->>'reason',e,uid,p_key,fp,actor) RETURNING * INTO r;
  receipt := hon.ai_unknown_receipt(r, false);
  INSERT INTO hon.audit_events (organization_id, school_id, actor_principal_id, source, action_code, entity_type, entity_id, prior_state, next_state, result, request_id, correlation_id, occurred_at)
    VALUES (v_org, v_school, actor, 'HON_HQ', 'hq.ai.unknown_invocation.resolve', 'AI_INVOCATION', p_id,
      jsonb_build_object('agent',p_agent,'status',v_status,'reservedCredits',v_reserved,'heldAt',hon.saas_ts(v_held)), receipt - 'replayed', 'SUCCEEDED', p_request_id, p_correlation_id, now());
  -- Inert: no consumer exists for this event type. It is evidence for later reconciliation reporting.
  INSERT INTO hon.outbox_events (organization_id, school_id, event_type, schema_version, aggregate_type, aggregate_id, aggregate_version, correlation_id, causation_id, payload)
    VALUES (v_org, v_school, 'ai.unknown_invocation.resolved', 1, 'AI_INVOCATION', p_id, 1, p_correlation_id, p_request_id, receipt - 'replayed');
  RETURN receipt;
END $$;

-- 0652 body plus AGENT_LIVE.
CREATE OR REPLACE FUNCTION hon.record_ai_late_provider_expense(p_subject text, p_agent text, p_id uuid, p_input jsonb, p_key uuid, p_request_id uuid, p_correlation_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; fp text; e jsonb := p_input->'evidence'; r hon.ai_unknown_resolutions%ROWTYPE; x hon.ai_late_provider_expenses%ROWTYPE;
  wl hon.ai_usage_ledger%ROWTYPE; receipt jsonb;
  nonneg CONSTANT text := '^(0|[1-9][0-9]{0,11})$'; ref CONSTANT text := '^[A-Za-z0-9._:-]{1,200}$';
BEGIN
  actor := hon.require_saas_hq_actor(p_subject, true);
  IF p_id IS NULL OR p_key IS NULL OR p_request_id IS NULL OR p_correlation_id IS NULL OR p_agent IS NULL OR p_agent NOT IN ('MARKETING','TEACHING','CHAD_FOLLOW_UP','HON_REPLY','EIAN','TEXT_PROPOSAL','EIAN_SPEECH','AGENT_SPEECH','AGENT_LIVE')
     OR p_input IS NULL OR jsonb_typeof(p_input) <> 'object'
     OR coalesce((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k), ARRAY[]::text[]) <> ARRAY['evidence','reason']
     OR jsonb_typeof(p_input->'reason') <> 'string' OR (p_input->>'reason') <> btrim(p_input->>'reason') OR length(p_input->>'reason') NOT BETWEEN 10 AND 500
     OR jsonb_typeof(e) <> 'object'
     OR coalesce((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(e) k), ARRAY[]::text[]) <> ARRAY['inputTokens','outputTokens','providerCostMicrounits','providerGenerationId']
     OR jsonb_typeof(e->'providerGenerationId') <> 'string' OR (e->>'providerGenerationId') !~ ref
     OR jsonb_typeof(e->'inputTokens') <> 'number' OR (e->>'inputTokens') !~ nonneg OR (e->>'inputTokens')::bigint > 100000000
     OR jsonb_typeof(e->'outputTokens') <> 'number' OR (e->>'outputTokens') !~ nonneg OR (e->>'outputTokens')::bigint > 100000000
     OR jsonb_typeof(e->'providerCostMicrounits') <> 'number' OR (e->>'providerCostMicrounits') !~ nonneg THEN
    RAISE EXCEPTION 'INVALID_AI_LATE_PROVIDER_EXPENSE' USING ERRCODE='22023';
  END IF;
  fp := encode(sha256(convert_to(jsonb_build_object('agent',p_agent,'id',p_id,'input',p_input,'by',actor)::text,'UTF8')),'hex');
  -- Same authority pattern as the resolution: shared lock on the authority tables, then rechecks after every wait.
  LOCK TABLE hon.users, hon.principals, hon.hq_operator_grants, hon.family_access_grants IN SHARE MODE;
  IF hon.require_saas_hq_actor(p_subject, true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  -- Lock order: key, then the call (one late expense per written-off call; replays and races resolve to one row).
  PERFORM pg_advisory_xact_lock(hashtextextended('ai.late.key:' || p_key::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ai.late:' || p_agent || ':' || p_id::text, 0));
  IF hon.require_saas_hq_actor(p_subject, true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT * INTO x FROM hon.ai_late_provider_expenses WHERE expense_key = p_key;
  IF FOUND THEN
    IF x.expense_fingerprint <> fp THEN RAISE EXCEPTION 'AI_LATE_EXPENSE_KEY_REUSED' USING ERRCODE='23505'; END IF;
    RETURN hon.ai_late_expense_receipt(x, true);
  END IF;
  SELECT * INTO r FROM hon.ai_unknown_resolutions WHERE agent = p_agent AND invocation_id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'AI_UNKNOWN_INVOCATION_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF r.decision <> 'WRITE_OFF' THEN RAISE EXCEPTION 'AI_LATE_EXPENSE_NOT_WRITTEN_OFF' USING ERRCODE='23514'; END IF;
  IF EXISTS (SELECT 1 FROM hon.ai_late_provider_expenses WHERE resolution_id = r.id) THEN RAISE EXCEPTION 'AI_LATE_EXPENSE_ALREADY_RECORDED' USING ERRCODE='23514'; END IF;
  IF EXISTS (SELECT 1 FROM hon.ai_late_provider_expenses WHERE provider_generation_id = e->>'providerGenerationId') THEN
    RAISE EXCEPTION 'AI_LATE_EXPENSE_DUPLICATE_GENERATION' USING ERRCODE='23514';
  END IF;
  -- The WRITE_OFF ledger row (zero customer credits, estimated cost) is read, never changed, and no second row is written.
  SELECT * INTO STRICT wl FROM hon.ai_usage_ledger WHERE id = r.ledger_entry_id;
  INSERT INTO hon.ai_late_provider_expenses(resolution_id,agent,invocation_id,organization_id,school_id,provider_generation_id,input_units,output_units,
      provider_cost_microunits,estimated_provider_cost_microunits,provider_code,model_code,occurred_at,reason,expense_key,expense_fingerprint,recorded_by_principal_id)
    VALUES (r.id,p_agent,p_id,r.organization_id,r.school_id,e->>'providerGenerationId',(e->>'inputTokens')::bigint,(e->>'outputTokens')::bigint,
      (e->>'providerCostMicrounits')::bigint,wl.provider_cost_microunits,wl.provider_code,wl.model_code,r.held_at,p_input->>'reason',p_key,fp,actor) RETURNING * INTO x;
  receipt := hon.ai_late_expense_receipt(x, false);
  INSERT INTO hon.audit_events (organization_id, school_id, actor_principal_id, source, action_code, entity_type, entity_id, prior_state, next_state, result, request_id, correlation_id, occurred_at)
    VALUES (r.organization_id, r.school_id, actor, 'HON_HQ', 'hq.ai.late_provider_expense.record', 'AI_INVOCATION', p_id,
      jsonb_build_object('resolutionId',r.id,'decision',r.decision,'estimatedProviderCostMicrounits',wl.provider_cost_microunits), receipt - 'replayed', 'SUCCEEDED', p_request_id, p_correlation_id, now());
  INSERT INTO hon.outbox_events (organization_id, school_id, event_type, schema_version, aggregate_type, aggregate_id, aggregate_version, correlation_id, causation_id, payload)
    VALUES (r.organization_id, r.school_id, 'ai.late_provider_expense.recorded', 1, 'AI_INVOCATION', p_id, 2, p_correlation_id, p_request_id, receipt - 'replayed');
  RETURN receipt;
END $$;

-- 0652 body plus Gemini Live calls (0742): ledger rows and late expenses count under AGENT_LIVE; open holds count.
CREATE OR REPLACE FUNCTION hon.read_ai_school_usage_from_hq(p_subject text, p_from timestamptz, p_to timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_saas_hq_actor(p_subject, false); at timestamptz := clock_timestamp(); result jsonb;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from OR p_to - p_from > interval '92 days' OR p_to > at + interval '1 day' THEN
    RAISE EXCEPTION 'INVALID_AI_USAGE_RANGE' USING ERRCODE='22023';
  END IF;
  WITH rows AS (
    SELECT u.organization_id, u.school_id, u.spend_class, u.customer_credits, u.provider_cost_microunits,
      CASE WHEN u.spend_class <> 'AGENT_INFERENCE' THEN NULL
           WHEN u.source_invocation_id IS NULL THEN 'UNATTRIBUTED'
           WHEN EXISTS (SELECT 1 FROM hon.marketing_ai_invocations i WHERE i.id = u.source_invocation_id) THEN 'MARKETING'
           WHEN EXISTS (SELECT 1 FROM hon.teaching_ai_invocations i WHERE i.id = u.source_invocation_id) THEN 'TEACHING'
           WHEN EXISTS (SELECT 1 FROM hon.chad_follow_up_invocations i WHERE i.id = u.source_invocation_id) THEN 'CHAD_FOLLOW_UP'
           -- 0267 and this migration: every analysis specialist shares HON's reply table; each counts under its own agent.
           WHEN EXISTS (SELECT 1 FROM hon.hon_reply_invocations i WHERE i.id = u.source_invocation_id)
             THEN (SELECT hon.ai_usage_reply_agent(i.specialist) FROM hon.hon_reply_invocations i WHERE i.id = u.source_invocation_id)
           -- 0474: parent Eian turns count under their own agent.
           WHEN EXISTS (SELECT 1 FROM hon.eian_turns i WHERE i.id = u.source_invocation_id) THEN 'EIAN'
           -- 0550: each shared text proposal counts under its kind's own usage label.
           WHEN EXISTS (SELECT 1 FROM hon.ai_text_proposals i WHERE i.id = u.source_invocation_id)
             THEN (SELECT k.usage_agent FROM hon.ai_text_proposals i JOIN hon.ai_text_kinds k ON k.kind = i.kind WHERE i.id = u.source_invocation_id)
           -- 0638: Eian speech clips count under their own agent.
           WHEN EXISTS (SELECT 1 FROM hon.eian_speech_clips i WHERE i.id = u.source_invocation_id) THEN 'EIAN_SPEECH'
           -- 0652: staff agent speech clips count under their own agent.
           WHEN EXISTS (SELECT 1 FROM hon.agent_speech_clips i WHERE i.id = u.source_invocation_id) THEN 'AGENT_SPEECH'
           -- 0742: Gemini Live calls count under their own agent.
           WHEN EXISTS (SELECT 1 FROM hon.agent_live_sessions i WHERE i.id = u.source_invocation_id) THEN 'AGENT_LIVE'
           ELSE 'UNATTRIBUTED' END AS agent,
      EXISTS (SELECT 1 FROM hon.ai_unknown_resolutions r WHERE r.ledger_entry_id = u.id AND r.decision = 'WRITE_OFF') AS write_off,
      EXISTS (SELECT 1 FROM hon.ai_unknown_resolutions r JOIN hon.ai_late_provider_expenses l ON l.resolution_id = r.id
              WHERE r.ledger_entry_id = u.id AND r.decision = 'WRITE_OFF') AS superseded,
      false AS late
    FROM hon.ai_usage_ledger u
    WHERE u.occurred_at >= p_from AND u.occurred_at < p_to
    UNION ALL
    -- Late actuals: provider expense evidence only (no ledger row, no customer credits), in their original window.
    SELECT l.organization_id, l.school_id, 'AGENT_INFERENCE', 0, l.provider_cost_microunits,
      CASE WHEN l.agent = 'HON_REPLY'
           THEN coalesce((SELECT hon.ai_usage_reply_agent(i.specialist) FROM hon.hon_reply_invocations i WHERE i.id = l.invocation_id), 'HON_REPLY')
           WHEN l.agent = 'TEXT_PROPOSAL'
           THEN coalesce((SELECT k.usage_agent FROM hon.ai_text_proposals i JOIN hon.ai_text_kinds k ON k.kind = i.kind WHERE i.id = l.invocation_id), 'TEXT_PROPOSAL')
           ELSE l.agent END, false, false, true
    FROM hon.ai_late_provider_expenses l
    WHERE l.occurred_at >= p_from AND l.occurred_at < p_to
  ), totals AS (
    SELECT organization_id, school_id, spend_class, agent, sum(customer_credits)::bigint credits,
      coalesce(sum(provider_cost_microunits) FILTER (WHERE NOT write_off AND NOT late), 0)::bigint cost,
      coalesce(sum(provider_cost_microunits) FILTER (WHERE write_off), 0)::bigint estimate,
      count(*) FILTER (WHERE NOT late)::bigint entries, count(*) FILTER (WHERE write_off)::bigint write_offs,
      coalesce(sum(provider_cost_microunits) FILTER (WHERE late), 0)::bigint late_cost, count(*) FILTER (WHERE late)::bigint late_entries,
      coalesce(sum(provider_cost_microunits) FILTER (WHERE superseded), 0)::bigint superseded
    FROM rows GROUP BY organization_id, school_id, spend_class, agent
  ), classes AS (
    SELECT organization_id, school_id, spend_class AS k, sum(credits) credits, sum(cost) cost, sum(estimate) estimate,
      sum(entries) entries, sum(write_offs) write_offs, sum(late_cost) late_cost, sum(late_entries) late_entries, sum(superseded) superseded,
      jsonb_build_object('credits', sum(credits), 'providerReportedCostMicrounits', sum(cost), 'estimatedWriteOffCostMicrounits', sum(estimate),
        'entries', sum(entries), 'writeOffEntries', sum(write_offs),
        'lateProviderCostMicrounits', sum(late_cost), 'lateProviderExpenseEntries', sum(late_entries), 'supersededWriteOffEstimateMicrounits', sum(superseded),
        -- Aggregates are computed for every class group regardless of the CASE, so the per-agent aggregate skips rows
        -- without an agent (CREATIVE_MEDIA, HQ_INTERNAL); otherwise a NULL key fails the whole read.
        'byAgent', CASE WHEN spend_class = 'AGENT_INFERENCE'
          THEN jsonb_object_agg(agent, jsonb_build_object('credits', credits, 'providerReportedCostMicrounits', cost,
              'estimatedWriteOffCostMicrounits', estimate, 'entries', entries, 'writeOffEntries', write_offs,
              'lateProviderCostMicrounits', late_cost, 'lateProviderExpenseEntries', late_entries, 'supersededWriteOffEstimateMicrounits', superseded))
            FILTER (WHERE agent IS NOT NULL)
          ELSE NULL END) AS v
    FROM totals GROUP BY organization_id, school_id, spend_class
  ), unresolved AS (
    -- (Manus delta review P2) Calls whose outcome is still unknown, per school: UNKNOWN, or SENDING past the stale limit
    -- by the immutable held_at, with a hold (the HQ UNKNOWN queue predicate). Current state, not range-scoped, like the
    -- per-school count it feeds. They have no ledger row and no known cost, so they add no amount anywhere.
    SELECT h.organization_id, h.school_id, count(*)::bigint n FROM (
        SELECT organization_id, school_id, status, held_at, reserved_credits FROM hon.marketing_ai_invocations
        UNION ALL SELECT organization_id, school_id, status, held_at, reserved_credits FROM hon.teaching_ai_invocations
        UNION ALL SELECT organization_id, school_id, status, held_at, reserved_credits FROM hon.chad_follow_up_invocations
        UNION ALL SELECT organization_id, school_id, status, held_at, reserved_credits FROM hon.hon_reply_invocations
        UNION ALL SELECT organization_id, school_id, status, held_at, reserved_credits FROM hon.eian_turns
        UNION ALL SELECT organization_id, school_id, status, held_at, reserved_credits FROM hon.ai_text_proposals
        UNION ALL SELECT organization_id, school_id, status, held_at, reserved_credits FROM hon.eian_speech_clips
        UNION ALL SELECT organization_id, school_id, status, held_at, reserved_credits FROM hon.agent_speech_clips
        UNION ALL SELECT organization_id, school_id, status, held_at, reserved_credits FROM hon.agent_live_sessions) h
      WHERE h.reserved_credits > 0 AND (h.status = 'UNKNOWN' OR (h.status = 'SENDING' AND h.held_at <= at - hon.ai_sending_stale_after()))
      GROUP BY h.organization_id, h.school_id
  ), school_keys AS (
    -- A school is listed when it has ledger or late-expense rows in the range, or unresolved calls now. A school with
    -- neither is not listed (zero activity). Each school appears once.
    SELECT organization_id, school_id FROM classes UNION SELECT organization_id, school_id FROM unresolved
  ), schools AS (
    SELECT s.organization_id, s.school_id,
      jsonb_build_object('organizationId', s.organization_id, 'schoolId', s.school_id,
        'providerReportedCostMicrounits', coalesce(sum(c.cost), 0), 'estimatedWriteOffCostMicrounits', coalesce(sum(c.estimate), 0),
        'entries', coalesce(sum(c.entries), 0), 'writeOffEntries', coalesce(sum(c.write_offs), 0),
        'lateProviderCostMicrounits', coalesce(sum(c.late_cost), 0), 'lateProviderExpenseEntries', coalesce(sum(c.late_entries), 0),
        'supersededWriteOffEstimateMicrounits', coalesce(sum(c.superseded), 0),
        'unreconciledInvocations', coalesce(max(u.n), 0),
        'byClass', coalesce(jsonb_object_agg(c.k, c.v) FILTER (WHERE c.k IS NOT NULL), '{}'::jsonb)) AS j,
      coalesce(sum(c.cost), 0) AS cost, coalesce(sum(c.estimate), 0) AS estimate, coalesce(max(u.n), 0) AS unresolved
    FROM school_keys s
    LEFT JOIN classes c ON c.organization_id = s.organization_id AND c.school_id = s.school_id
    LEFT JOIN unresolved u ON u.organization_id = s.organization_id AND u.school_id = s.school_id
    GROUP BY s.organization_id, s.school_id
  ), limited AS (
    SELECT * FROM schools ORDER BY cost DESC, estimate DESC, unresolved DESC, organization_id, school_id LIMIT 500
  ), orgs AS (
    SELECT DISTINCT organization_id FROM limited
  )
  SELECT jsonb_build_object(
    'from', hon.saas_ts(p_from), 'to', hon.saas_ts(p_to), 'asOf', hon.saas_ts(at),
    'truncated', (SELECT count(*) FROM schools) > 500,
    'schools', coalesce((SELECT jsonb_agg(l.j ORDER BY l.cost DESC, l.estimate DESC, l.unresolved DESC, l.organization_id, l.school_id) FROM limited l), '[]'::jsonb),
    'organizations', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'organizationId', o.organization_id,
        'agentWindowStart', hon.saas_ts(lower(w.r)), 'agentWindowEnd', hon.saas_ts(upper(w.r)),
        'agentCommittedCredits', hon.ai_org_committed_credits(o.organization_id, at),
        'agentCeilingCredits', hon.ai_org_display_ceiling(o.organization_id, at),
        'openUnknownHolds', (SELECT count(*) FROM (
            SELECT status, held_at, reserved_credits FROM hon.marketing_ai_invocations WHERE organization_id = o.organization_id
            UNION ALL SELECT status, held_at, reserved_credits FROM hon.teaching_ai_invocations WHERE organization_id = o.organization_id
            UNION ALL SELECT status, held_at, reserved_credits FROM hon.chad_follow_up_invocations WHERE organization_id = o.organization_id
            UNION ALL SELECT status, held_at, reserved_credits FROM hon.hon_reply_invocations WHERE organization_id = o.organization_id
            UNION ALL SELECT status, held_at, reserved_credits FROM hon.eian_turns WHERE organization_id = o.organization_id
            UNION ALL SELECT status, held_at, reserved_credits FROM hon.ai_text_proposals WHERE organization_id = o.organization_id
            UNION ALL SELECT status, held_at, reserved_credits FROM hon.eian_speech_clips WHERE organization_id = o.organization_id
            UNION ALL SELECT status, held_at, reserved_credits FROM hon.agent_speech_clips WHERE organization_id = o.organization_id
            UNION ALL SELECT status, held_at, reserved_credits FROM hon.agent_live_sessions WHERE organization_id = o.organization_id) h
          WHERE h.reserved_credits > 0 AND (h.status = 'UNKNOWN' OR (h.status = 'SENDING' AND h.held_at <= at - hon.ai_sending_stale_after()))),
        'aiPaused', EXISTS (SELECT 1 FROM hon.ai_spend_pauses p WHERE p.ended_at IS NULL AND (p.organization_id = o.organization_id OR p.organization_id IS NULL)))
        ORDER BY o.organization_id)
      FROM orgs o CROSS JOIN LATERAL (SELECT hon.ai_spend_window(o.organization_id, at) AS r) w), '[]'::jsonb),
    'providerCostUnit', 'MICROUNITS_USD')
  INTO result;
  RETURN result;
END $$;
-- ---- L3: HQ sets a school's live call add-on (owners only), and reads every school that has one ----
CREATE FUNCTION hon.command_school_live_voice_addon(p_subject text, p_input jsonb, p_key uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; v_school uuid; v_org uuid; v_plan text; v_reason text; v_expected integer; fp text; at timestamptz;
  m hon.school_live_voice_addons%ROWTYPE; cmd hon.school_live_voice_addon_commands%ROWTYPE; cur integer; prior text;
BEGIN
  actor := hon.require_saas_hq_actor(p_subject, true);
  IF p_key IS NULL OR p_input IS NULL OR jsonb_typeof(p_input) <> 'object'
     OR coalesce((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k), ARRAY[]::text[]) <> ARRAY['expectedVersion','plan','reason','schoolId']
     OR jsonb_typeof(p_input->'schoolId') <> 'string' OR (p_input->>'schoolId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR jsonb_typeof(p_input->'plan') <> 'string' OR (p_input->>'plan') NOT IN ('OFF','LIVE_20','LIVE_50','LIVE_100','PAY_AS_YOU_GO')
     OR jsonb_typeof(p_input->'expectedVersion') <> 'number' OR (p_input->>'expectedVersion') !~ '^[0-9]{1,9}$'
     OR jsonb_typeof(p_input->'reason') <> 'string' OR (p_input->>'reason') <> btrim(p_input->>'reason') OR length(p_input->>'reason') NOT BETWEEN 10 AND 500 THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023';
  END IF;
  v_school := (p_input->>'schoolId')::uuid; v_plan := p_input->>'plan'; v_reason := p_input->>'reason'; v_expected := (p_input->>'expectedVersion')::integer;
  fp := encode(sha256(convert_to(jsonb_build_object('s',v_school,'p',v_plan,'r',v_reason,'v',v_expected,'by',actor)::text,'UTF8')),'hex');
  SELECT organization_id INTO v_org FROM hon.schools WHERE id = v_school;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
  LOCK TABLE hon.users, hon.principals, hon.hq_operator_grants, hon.family_access_grants IN SHARE MODE;
  IF hon.require_saas_hq_actor(p_subject, true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('live-call.addon.key:' || p_key::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('agent.live.school:' || v_school::text, 0));
  IF hon.require_saas_hq_actor(p_subject, true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT * INTO cmd FROM hon.school_live_voice_addon_commands WHERE command_key = p_key;
  IF FOUND THEN
    IF cmd.fingerprint <> fp THEN RAISE EXCEPTION 'SAAS_KEY_REUSED' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('schoolId',cmd.school_id,'organizationId',cmd.organization_id,'plan',cmd.plan,'version',cmd.resulting_version,'replayed',true);
  END IF;
  SELECT * INTO m FROM hon.school_live_voice_addons WHERE school_id = v_school FOR UPDATE;
  cur := CASE WHEN FOUND THEN m.version ELSE 0 END; prior := coalesce(m.plan, 'OFF');
  IF cur <> v_expected THEN RAISE EXCEPTION 'SAAS_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF v_plan = prior THEN RAISE EXCEPTION 'LIVE_VOICE_ADDON_UNCHANGED' USING ERRCODE='23514'; END IF;
  at := clock_timestamp();
  IF cur = 0 THEN
    INSERT INTO hon.school_live_voice_addons(school_id, organization_id, plan, reason, version, updated_by_principal_id, updated_at)
      VALUES (v_school, v_org, v_plan, v_reason, 1, actor, at);
  ELSE
    UPDATE hon.school_live_voice_addons SET plan = v_plan, reason = v_reason, version = version + 1, updated_by_principal_id = actor, updated_at = at
      WHERE school_id = v_school;
  END IF;
  INSERT INTO hon.school_live_voice_addon_commands(command_key, fingerprint, actor_principal_id, school_id, organization_id,
      prior_plan, plan, reason, prior_version, resulting_version, created_at)
    VALUES (p_key, fp, actor, v_school, v_org, prior, v_plan, v_reason, cur, cur + 1, at);
  RETURN jsonb_build_object('schoolId',v_school,'organizationId',v_org,'plan',v_plan,'version',cur + 1,'replayed',false);
END $$;

-- HQ read (owner and billing operators): every school with an add-on row (at most 500), its plan, minutes and minutes used
-- this UTC month (finished calls count what they used, open or unknown calls their whole length).
CREATE FUNCTION hon.read_school_live_voice_addons_from_hq(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_saas_hq_actor(p_subject, false); at timestamptz := clock_timestamp(); result jsonb;
  month_start timestamptz := date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
BEGIN
  result := jsonb_build_object('schools', coalesce((SELECT jsonb_agg(z.v ORDER BY z.name, z.school_id) FROM (
      SELECT a.school_id, s.name, jsonb_build_object('organizationId',a.organization_id,'schoolId',a.school_id,'schoolName',left(s.name,300),
          'plan',a.plan,'monthlyMinutes',coalesce((hon.agent_live_limits()->'addonMinutes'->>a.plan)::integer,0),
          'usedSeconds',(SELECT coalesce(sum(hon.agent_live_counted_seconds(c.status, c.used_seconds, c.max_seconds)),0)::integer
             FROM hon.agent_live_sessions c WHERE c.school_id = a.school_id AND c.created_at >= month_start),
          'version',a.version,'reason',a.reason,'updatedAt',hon.saas_ts(a.updated_at)) AS v
        FROM hon.school_live_voice_addons a JOIN hon.schools s ON s.id = a.school_id AND s.organization_id = a.organization_id
       ORDER BY s.name, a.school_id LIMIT 500) z), '[]'::jsonb),
    'plans', hon.agent_live_limits()->'addonMinutes', 'pricesUsdCents', hon.agent_live_limits()->'addonPriceUsdCents',
    'payAsYouGoUsdCentsPerMinute', hon.agent_live_limits()->'payAsYouGoUsdCentsPerMinute', 'asOf', hon.saas_ts(at));
  -- Authority is checked again after the reads (0206 pattern): a revoked HQ role mid-read returns nothing.
  PERFORM hon.require_saas_hq_actor(p_subject, false);
  RETURN result;
END $$;

DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.agent_live_limits()','hon.agent_live_max_cost(integer)','hon.agent_live_actor(text,text)',
      'hon.agent_live_counted_seconds(text,integer,integer)','hon.agent_live_record(uuid,integer,text)','hon.agent_live_settle_expired(uuid)',
      'hon.read_agent_live_status(text,text,boolean)','hon.begin_agent_live_session(text,text,text,boolean)',
      'hon.fail_agent_live_session(text,uuid,text,text)','hon.end_agent_live_session(text,uuid,integer)',
      'hon.extend_agent_live_session(text,uuid)','hon.guard_live_voice_addon_commands()','hon.guard_live_voice_addons()','hon.agent_live_addon_seconds(uuid)',
      'hon.command_school_live_voice_addon(text,jsonb,uuid)','hon.read_school_live_voice_addons_from_hq(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  REVOKE ALL ON TABLE hon.agent_live_sessions, hon.school_live_voice_addons, hon.school_live_voice_addon_commands FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.agent_live_sessions, hon.school_live_voice_addons, hon.school_live_voice_addon_commands FROM %I',r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_agent_live_status(text,text,boolean), hon.begin_agent_live_session(text,text,text,boolean),
      hon.fail_agent_live_session(text,uuid,text,text), hon.end_agent_live_session(text,uuid,integer), hon.extend_agent_live_session(text,uuid),
      hon.command_school_live_voice_addon(text,jsonb,uuid), hon.read_school_live_voice_addons_from_hq(text) TO hon_runtime;
  END IF;
END $$;

COMMIT;
