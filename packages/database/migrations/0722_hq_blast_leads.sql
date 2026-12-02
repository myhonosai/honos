BEGIN;

-- HQ blasts to prospects (0722, allocated by the coordinator 2026-12-02). Owner request (David, 2026-11-28): HQ has stages
-- too (Lead, Active school, Inactive school) and blasts must reach them "with filter and everything". Active and inactive
-- schools were 0712. This adds the third audience: HQ's own prospects, picked by their 0715 pipeline stage.
-- Rules:
--   HL1  A blast audience is either schools (0712) or leads: {"leadStages": [1..20 stage ids]} and nothing else. Only the
--        HQ owner saves, counts, sends and cancels, exactly as 0712 (hon.require_hq_communication_actor 'OWNER').
--   HL2  A lead is an ACTIVE (open) 0283 prospect in one of the chosen stages. It is reached only on an address it has and
--        only with its current MARKETING opt-in for that very address and channel (0283 hon.hq_prospect_consent_now): an
--        email opt-in for email, a text opt-in for texts. A text also needs a +1 (US/Canada) number. A lead that got a blast
--        on the same channel in the last 24 hours is skipped as RECENTLY_SENT. At most 2,000 leads per blast and the 0712
--        daily limit of 10 blasts. HQ sees names and outcomes, never an address.
--   HL3  Each reached lead gets one row in hon.hq_prospect_deliveries (its own queue; 0281 deliveries are for school owners
--        only), holding the text with {{school_name}} (the lead's school, else "your school") and {{hq_name}} filled.
--        {{first_name}} (first word of the lead's name, 40 at most) is filled by the claim, in memory.
--   HL4  The communication worker claims them with the same re-checks as 0281: the blast is still queued, the lead is still
--        open, the address and its MARKETING opt-in still hold, an HQ sender is active, at most 5 attempts. Texts wait for
--        12:00-20:00 America/New_York (8:00-20:00 in every mainland US time zone), as a lead has no school time zone;
--        808 (Hawaii) and 907 (Alaska) numbers wait for 9:00-20:00 in their own zone, and 670/671/684 (Pacific
--        territories) are never texted (hon.hq_lead_text_zone).
--   HL5  Provider receipts and opens/clicks reach lead deliveries through the same 0281/0712 worker entry points, which
--        fall through to the lead queue when no school-owner delivery matches. An unsubscribe or spam report records the
--        lead's MARKETING opt-out for that address; STOP to the HQ number records the lead's text opt-out (both purposes)
--        and START its text MARKETING opt-in, as the person's own answer (source RECIPIENT).
--   HL6  Every delivery state change is kept in an append-only transitions table. New tables are forced-RLS with no grants;
--        the runtime gains nothing new; the worker gains EXECUTE on the lead claim and send-result functions only.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HQ lead blasts require a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.send_hq_blast(text,jsonb,uuid,uuid,uuid)') IS NULL OR to_regclass('hon.hq_prospect_stages') IS NULL
    OR to_regprocedure('hon.record_hq_inbound_text(text,text,text,text,text,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'Apply HQ blasts (0712), the HQ prospect pipeline (0715) and HQ inbound replies (0698) first';
  END IF;
END $$;

-- ---------- audience shape: schools (0712) or leads (0722) ----------
CREATE OR REPLACE FUNCTION hon.hq_blast_audience_ok(a jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, hon AS $$
  SELECT coalesce(jsonb_typeof(a) = 'object'
    AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(a) k WHERE k NOT IN ('statuses','planNames','noPlan','founder','billingIntervals',
      'freePlan','trial','trialEndsWithinDays','joinedWithinDays','joinedFrom','joinedTo','countries','regions','cities',
      'featuresIncluded','featuresMissing','canGetTexts','schools','excludeSchools','picksOnly','leadStages'))
    AND (NOT a ? 'picksOnly' OR (a->'picksOnly' = 'true'::jsonb AND a ? 'schools'
      AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(a) k WHERE k NOT IN ('picksOnly','schools'))))
    -- 0722: a lead audience is its stages and nothing else.
    AND (NOT a ? 'leadStages' OR (hon.hq_blast_strings_ok(a->'leadStages', 20, '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
      AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(a) k WHERE k <> 'leadStages')))
    AND (NOT a ? 'statuses' OR hon.hq_blast_strings_ok(a->'statuses', 2, '^(ACTIVE|PAUSED)$'))
    AND (NOT a ? 'planNames' OR hon.hq_blast_strings_ok(a->'planNames', 20, '^\S(?:.{0,78}\S)?$'))
    AND (NOT a ? 'noPlan' OR a->'noPlan' = 'true'::jsonb)
    AND (NOT a ? 'founder' OR jsonb_typeof(a->'founder') = 'boolean')
    AND (NOT a ? 'billingIntervals' OR hon.hq_blast_strings_ok(a->'billingIntervals', 3, '^(MONTHLY|ANNUAL|ONE_TIME)$'))
    AND (NOT a ? 'freePlan' OR jsonb_typeof(a->'freePlan') = 'boolean')
    AND (NOT a ? 'trial' OR (jsonb_typeof(a->'trial') = 'string' AND a->>'trial' IN ('ON_TRIAL','TRIAL_ENDED','NEVER')))
    AND (NOT a ? 'trialEndsWithinDays' OR (a->'trialEndsWithinDays' IN ('7'::jsonb, '14'::jsonb, '30'::jsonb)
      AND coalesce(a->>'trial', 'ON_TRIAL') = 'ON_TRIAL'))
    AND (NOT a ? 'joinedWithinDays' OR (a->'joinedWithinDays' IN ('7'::jsonb, '30'::jsonb, '90'::jsonb)
      AND NOT a ? 'joinedFrom' AND NOT a ? 'joinedTo'))
    AND (NOT a ? 'joinedFrom' OR hon.hq_blast_day_ok(a->'joinedFrom'))
    AND (NOT a ? 'joinedTo' OR hon.hq_blast_day_ok(a->'joinedTo'))
    AND (NOT (a ? 'joinedFrom' AND a ? 'joinedTo') OR a->>'joinedFrom' <= a->>'joinedTo')
    AND (NOT a ? 'countries' OR hon.hq_blast_strings_ok(a->'countries', 10, '^[A-Z]{2}$'))
    AND (NOT a ? 'regions' OR hon.hq_blast_strings_ok(a->'regions', 20, '^[A-Z0-9]{1,3}$'))
    AND (NOT a ? 'cities' OR hon.hq_blast_strings_ok(a->'cities', 20, '^\S(?:[^\x00-\x1F\x7F]{0,98}\S)?$'))
    AND (NOT a ? 'featuresIncluded' OR (hon.hq_blast_strings_ok(a->'featuresIncluded', 20, '^[a-z]+\.[a-z_]+$')
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(a->'featuresIncluded') f WHERE NOT f = ANY(hon.saas_plan_capabilities('COMPLETE')))))
    AND (NOT a ? 'featuresMissing' OR (hon.hq_blast_strings_ok(a->'featuresMissing', 20, '^[a-z]+\.[a-z_]+$')
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(a->'featuresMissing') f WHERE NOT f = ANY(hon.saas_plan_capabilities('COMPLETE')))))
    AND (NOT a ? 'canGetTexts' OR a->'canGetTexts' = 'true'::jsonb)
    AND (NOT a ? 'schools' OR hon.hq_blast_strings_ok(a->'schools', 200, '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
    AND (NOT a ? 'excludeSchools' OR hon.hq_blast_strings_ok(a->'excludeSchools', 200, '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')), false)
$$;

-- ---------- lead deliveries ----------
CREATE TABLE hon.hq_prospect_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  blast_id uuid NOT NULL REFERENCES hon.hq_blasts(id),
  prospect_id uuid NOT NULL REFERENCES hon.hq_prospects(id),
  channel text NOT NULL CHECK (channel IN ('EMAIL','SMS')),
  purpose text NOT NULL CHECK (purpose IN ('ANNOUNCEMENT','SUPPORT','ONBOARDING')),
  content text NOT NULL CHECK (content = btrim(content) AND length(content) BETWEEN 1 AND CASE channel WHEN 'SMS' THEN 1600 ELSE 4000 END),
  subject text CHECK (subject IS NULL OR (subject = btrim(subject) AND length(subject) BETWEEN 1 AND 300 AND subject !~ '[\x00-\x1F\x7F]')),
  status hon.communication_delivery_status NOT NULL DEFAULT 'PENDING',
  hold_reason text CHECK (hold_reason IN ('QUIET_HOURS','NO_SENDER','RETRY_WAIT')),
  next_attempt_at timestamptz NOT NULL,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 5),
  lease_token uuid,
  lease_expires_at timestamptz,
  sender_id uuid REFERENCES hon.hq_communication_senders(id),
  provider text CHECK (provider IN ('FAKE','SENDGRID','TWILIO')),
  provider_message_id text CHECK (provider_message_id ~ '^[A-Za-z0-9._:@<>+=-]{1,200}$'),
  sent_as text CHECK (sent_as IN ('EMAIL','SMS','MMS')),
  segments integer CHECK (segments BETWEEN 1 AND 100),
  encoding text CHECK (encoding IN ('GSM7','UCS2')),
  provider_cost_microunits bigint CHECK (provider_cost_microunits BETWEEN 0 AND 1000000000),
  failure_code text CHECK (failure_code IN (
    'CONSENT_MISSING','ADDRESS_MISSING','RECIPIENT_REMOVED','CANCELLED','LEASE_EXPIRED','PROVIDER_UNKNOWN','PROVIDER_REJECTED',
    'INVALID_ADDRESS','RETRIES_EXHAUSTED','BOUNCED','DROPPED','UNDELIVERED','PROVIDER_FAILED')),
  accepted_at timestamptz,
  final_at timestamptz,
  -- The address the last claim handed to the provider: an unsubscribe or spam report is that address's opt-out (HL5).
  sent_address text CHECK (sent_address IS NULL OR (length(sent_address) BETWEEN 3 AND 320 AND sent_address !~ '[[:cntrl:][:space:]]')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (blast_id, prospect_id),
  UNIQUE (provider, provider_message_id),
  CHECK ((channel = 'EMAIL') = (subject IS NOT NULL)),
  CHECK ((status = 'SENDING') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK (hold_reason IS NULL OR status = 'PENDING'),
  CHECK (status NOT IN ('ACCEPTED','DELIVERED') OR (provider IS NOT NULL AND provider_message_id IS NOT NULL AND accepted_at IS NOT NULL)),
  CHECK (status NOT IN ('SUPPRESSED','FAILED','UNKNOWN','BOUNCED') OR failure_code IS NOT NULL)
);
CREATE INDEX hq_prospect_deliveries_due_idx ON hon.hq_prospect_deliveries (next_attempt_at, id) WHERE status = 'PENDING';
CREATE INDEX hq_prospect_deliveries_lease_idx ON hon.hq_prospect_deliveries (lease_expires_at) WHERE status = 'SENDING';
CREATE INDEX hq_prospect_deliveries_recent_idx ON hon.hq_prospect_deliveries (prospect_id, channel, created_at);

-- Provider receipts for lead deliveries, once per provider event. Append-only.
CREATE TABLE hon.hq_prospect_delivery_events (
  delivery_id uuid NOT NULL REFERENCES hon.hq_prospect_deliveries(id),
  provider text NOT NULL CHECK (provider IN ('FAKE','SENDGRID','TWILIO')),
  provider_event_id text NOT NULL CHECK (provider_event_id ~ '^[A-Za-z0-9._:@<>+=-]{1,200}$'),
  event_type hon.communication_delivery_event_type NOT NULL,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (provider, provider_event_id)
);
-- Every state change of a lead delivery (HL6). Append-only, no address or text.
CREATE TABLE hon.hq_prospect_delivery_transitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES hon.hq_prospect_deliveries(id),
  action text NOT NULL CHECK (action ~ '^hq\.lead\.delivery\.[a-z_]{3,40}$'),
  prior_status text,
  status text NOT NULL,
  hold_reason text,
  attempt integer NOT NULL,
  provider text,
  failure_code text,
  version integer NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX hq_prospect_delivery_transitions_idx ON hon.hq_prospect_delivery_transitions (delivery_id, recorded_at);
-- What happened to each lead at send. Append-only.
CREATE TABLE hon.hq_blast_leads (
  blast_id uuid NOT NULL REFERENCES hon.hq_blasts(id),
  prospect_id uuid NOT NULL REFERENCES hon.hq_prospects(id),
  stage_id uuid REFERENCES hon.hq_prospect_stages(id),
  outcome text NOT NULL CHECK (outcome IN ('QUEUED','NOT_REACHABLE','RECENTLY_SENT')),
  delivery_id uuid REFERENCES hon.hq_prospect_deliveries(id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (blast_id, prospect_id),
  CHECK ((outcome = 'QUEUED') = (delivery_id IS NOT NULL))
);
-- Opens and clicks of lead blast emails (0712 keeps school-owner ones in hq_blast_engagements).
CREATE TABLE hon.hq_blast_lead_engagements (
  delivery_id uuid NOT NULL REFERENCES hon.hq_prospect_deliveries(id),
  blast_id uuid NOT NULL REFERENCES hon.hq_blasts(id),
  kind text NOT NULL CHECK (kind IN ('OPENED','CLICKED')),
  provider_event_id text NOT NULL CHECK (provider_event_id ~ '^[A-Za-z0-9._:@<>+=-]{1,200}$'),
  first_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (delivery_id, kind)
);
CREATE INDEX hq_blast_lead_engagements_blast_idx ON hon.hq_blast_lead_engagements (blast_id, kind);

-- A lead delivery is never deleted, and who it is for, what it says and when it was made never change.
CREATE FUNCTION hon.guard_hq_prospect_delivery() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, hon AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.id, NEW.blast_id, NEW.prospect_id, NEW.channel, NEW.purpose, NEW.content, NEW.subject, NEW.created_at)
      IS NOT DISTINCT FROM (OLD.id, OLD.blast_id, OLD.prospect_id, OLD.channel, OLD.purpose, OLD.content, OLD.subject, OLD.created_at)
    AND NEW.version >= OLD.version THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'HQ_LEAD_DELIVERY_IMMUTABLE' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.hq_prospect_deliveries FOR EACH ROW EXECUTE FUNCTION hon.guard_hq_prospect_delivery();
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['hq_prospect_delivery_events','hq_prospect_delivery_transitions','hq_blast_leads','hq_blast_lead_engagements'] LOOP
    EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.%I FOR EACH ROW EXECUTE FUNCTION hon.guard_hq_communication_evidence()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hq_prospect_deliveries','hq_prospect_delivery_events','hq_prospect_delivery_transitions','hq_blast_leads','hq_blast_lead_engagements'] LOOP
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.%I FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_hq_communication_evidence()', t);
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
  END LOOP;
END $$;

-- The time zone a lead's text waits for, from the +1 area code; NULL = never texted (not +1 mobile, or a Pacific territory).
CREATE FUNCTION hon.hq_lead_text_zone(p_phone text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, hon AS $$
  SELECT CASE WHEN p_phone IS NULL OR p_phone !~ '^\+1[2-9][0-9]{9}$' THEN NULL
    WHEN substr(p_phone, 3, 3) IN ('670','671','684') THEN NULL
    WHEN substr(p_phone, 3, 3) = '808' THEN 'Pacific/Honolulu'
    WHEN substr(p_phone, 3, 3) = '907' THEN 'America/Anchorage'
    ELSE 'America/New_York' END
$$;

-- NULL when a text to this number may go at p_at; otherwise when its window next opens. Mainland: 12:00-20:00 Eastern
-- (8:00-20:00 in every mainland zone); Hawaii and Alaska: 9:00-20:00 in their own zone.
CREATE FUNCTION hon.hq_lead_text_wake(p_phone text, p_at timestamptz) RETURNS timestamptz
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, hon AS $$
DECLARE zone text := hon.hq_lead_text_zone(p_phone); opens time; v_local timestamp;
BEGIN
  IF zone IS NULL THEN RETURN NULL; END IF;
  opens := CASE zone WHEN 'America/New_York' THEN time '12:00' ELSE time '09:00' END;
  v_local := p_at AT TIME ZONE zone;
  IF v_local::time < time '20:00' AND v_local::time >= opens THEN RETURN NULL; END IF;
  RETURN (date_trunc('day', v_local) + CASE WHEN v_local::time >= time '20:00' THEN interval '1 day' ELSE interval '0' END
    + (opens - time '00:00')) AT TIME ZONE zone;
END $$;

CREATE FUNCTION hon.hq_prospect_delivery_evidence(d hon.hq_prospect_deliveries, p_prior text, p_action text) RETURNS void
LANGUAGE sql VOLATILE SET search_path = pg_catalog, hon AS $$
  INSERT INTO hon.hq_prospect_delivery_transitions (delivery_id, action, prior_status, status, hold_reason, attempt, provider, failure_code, version)
  VALUES (d.id, p_action, p_prior, d.status::text, d.hold_reason, d.attempt_count, d.provider, d.failure_code, d.version)
$$;

-- The person's own opt-out (or text opt-in) for one address, unless a newer answer for it is already kept.
CREATE FUNCTION hon.hq_prospect_recipient_consent(p_prospect uuid, p_channel text, p_purpose text, p_status text, p_address text, p_at timestamptz)
RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, hon AS $$
DECLARE cur hon.hq_prospect_consents%ROWTYPE;
BEGIN
  IF p_address IS NULL THEN RETURN false; END IF;
  SELECT * INTO cur FROM hon.hq_prospect_consents c WHERE c.prospect_id = p_prospect AND c.channel = p_channel AND c.purpose = p_purpose
    AND c.address = p_address ORDER BY c.captured_at DESC, c.recorded_at DESC, c.id DESC LIMIT 1;
  IF cur.id IS NOT NULL AND (cur.status = p_status OR cur.captured_at > p_at) THEN RETURN false; END IF;
  INSERT INTO hon.hq_prospect_consents (prospect_id, channel, purpose, status, source, address, captured_at, recorded_at)
  VALUES (p_prospect, p_channel, p_purpose, p_status, 'RECIPIENT', p_address, least(p_at, clock_timestamp()), clock_timestamp());
  RETURN true;
END $$;

-- ---------- lead audience ----------
-- Every open prospect in the chosen stages, and whether this channel reaches it (HL2). Shared by the count and the send.
CREATE FUNCTION hon.hq_blast_lead_resolve(p_audience jsonb, p_channel text)
RETURNS TABLE (prospect_id uuid, stage_id uuid, full_name text, school_name text, outcome text)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, hon AS $$
#variable_conflict use_column
DECLARE stages uuid[]; now_at timestamptz := clock_timestamp();
BEGIN
  IF NOT hon.hq_blast_audience_ok(p_audience) OR NOT p_audience ? 'leadStages' OR p_channel NOT IN ('EMAIL','SMS') THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  stages := ARRAY(SELECT e::uuid FROM jsonb_array_elements_text(p_audience->'leadStages') e);
  RETURN QUERY
  SELECT p.id, p.stage_id, p.full_name, p.school_name,
    CASE
      WHEN (CASE p_channel WHEN 'EMAIL' THEN p.email ELSE p.phone_e164 END) IS NULL
        OR (p_channel = 'SMS' AND hon.hq_lead_text_zone(p.phone_e164) IS NULL)
        OR coalesce(hon.hq_prospect_consent_now(p, p_channel, 'MARKETING')->>'status', '') <> 'OPTED_IN' THEN 'NOT_REACHABLE'
      WHEN EXISTS (SELECT 1 FROM hon.hq_prospect_deliveries d WHERE d.prospect_id = p.id AND d.channel = p_channel
        AND d.created_at > now_at - interval '24 hours') THEN 'RECENTLY_SENT'
      ELSE 'QUEUED' END
  FROM hon.hq_prospects p
  WHERE p.status = 'ACTIVE' AND p.stage_id = ANY(stages)
  ORDER BY p.full_name, p.id;
END $$;

-- The lead's name for {{first_name}}: the first word, at most 40 characters, "there" when empty.
CREATE FUNCTION hon.hq_blast_lead_first_name(p_full_name text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT left(coalesce(nullif(split_part(btrim(coalesce(p_full_name, '')), ' ', 1), ''), 'there'), 40)
$$;

-- Queues a lead blast (called by send_hq_blast under its locks): one hon.hq_blast_leads row per matched lead and one
-- delivery per reachable one. Refuses an empty or too-large audience and a text that cannot fit, as 0712 does for schools.
CREATE FUNCTION hon.hq_blast_queue_leads(b hon.hq_blasts, p_actor uuid, p_send timestamptz, p_hq_name text, p_at timestamptz) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, hon AS $$
DECLARE r record; d hon.hq_prospect_deliveries%ROWTYPE; v_school text; v_content text; v_subject text; n integer := 0; targets jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.full_name, x.prospect_id), '[]'::jsonb) INTO targets FROM hon.hq_blast_lead_resolve(b.audience, b.channel) x;
  IF (SELECT count(*) FROM jsonb_array_elements(targets) e WHERE e->>'outcome' = 'QUEUED') > 2000 THEN
    RAISE EXCEPTION 'HQ_BLAST_AUDIENCE_TOO_LARGE' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(targets) e WHERE e->>'outcome' = 'QUEUED') THEN
    RAISE EXCEPTION 'HQ_BLAST_NO_RECIPIENTS' USING ERRCODE = '23514';
  END IF;
  FOR r IN SELECT * FROM jsonb_to_recordset(targets) AS t(prospect_id uuid, stage_id uuid, full_name text, school_name text, outcome text)
      ORDER BY t.full_name, t.prospect_id LOOP
    IF r.outcome <> 'QUEUED' THEN
      INSERT INTO hon.hq_blast_leads (blast_id, prospect_id, stage_id, outcome) VALUES (b.id, r.prospect_id, r.stage_id, r.outcome);
      CONTINUE;
    END IF;
    v_school := coalesce(nullif(btrim(r.school_name), ''), 'your school');
    v_content := hon.hq_blast_fill(b.body, v_school, p_hq_name);
    v_subject := CASE WHEN b.subject IS NOT NULL THEN hon.hq_blast_fill(b.subject, v_school, p_hq_name) END;
    -- Same room as 0712: the longest first name (40), and for a text the STOP line the sender adds.
    IF length(replace(v_content, '{{first_name}}', repeat('x', 40))) > (CASE b.channel WHEN 'SMS' THEN 1561 ELSE 4000 END)
      OR (v_subject IS NOT NULL AND length(replace(v_subject, '{{first_name}}', repeat('x', 40))) > 300) THEN
      RAISE EXCEPTION 'HQ_BLAST_TEXT_TOO_LONG' USING ERRCODE = '23514';
    END IF;
    INSERT INTO hon.hq_prospect_deliveries (blast_id, prospect_id, channel, purpose, content, subject, next_attempt_at, created_at, updated_at)
    VALUES (b.id, r.prospect_id, b.channel, b.purpose, v_content, v_subject, p_send, p_at, p_at) RETURNING * INTO d;
    PERFORM hon.hq_prospect_delivery_evidence(d, NULL, 'hq.lead.delivery.created');
    INSERT INTO hon.hq_blast_leads (blast_id, prospect_id, stage_id, outcome, delivery_id) VALUES (b.id, r.prospect_id, r.stage_id, 'QUEUED', d.id);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- ---------- projections and reads: lead blasts beside school blasts ----------
-- 0712 results plus 'leads' (what happened to each lead at send); deliveries and opens/clicks count both queues.
CREATE OR REPLACE FUNCTION hon.hq_blast_results_json(p_blast uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  WITH d AS (
    SELECT x.status, x.hold_reason FROM hon.hq_message_deliveries x JOIN hon.hq_messages m ON m.id = x.message_id WHERE m.blast_id = p_blast
    UNION ALL
    SELECT x.status, x.hold_reason FROM hon.hq_prospect_deliveries x WHERE x.blast_id = p_blast)
  SELECT jsonb_build_object(
    'schools', (SELECT jsonb_build_object('queued', count(*) FILTER (WHERE x.outcome = 'QUEUED'),
      'noOwners', count(*) FILTER (WHERE x.outcome = 'NO_OWNERS'), 'notReachable', count(*) FILTER (WHERE x.outcome = 'NOT_REACHABLE'),
      'recentlySent', count(*) FILTER (WHERE x.outcome = 'RECENTLY_SENT')) FROM hon.hq_blast_schools x WHERE x.blast_id = p_blast),
    'leads', (SELECT jsonb_build_object('queued', count(*) FILTER (WHERE x.outcome = 'QUEUED'),
      'notReachable', count(*) FILTER (WHERE x.outcome = 'NOT_REACHABLE'), 'recentlySent', count(*) FILTER (WHERE x.outcome = 'RECENTLY_SENT'))
      FROM hon.hq_blast_leads x WHERE x.blast_id = p_blast),
    'deliveries', (SELECT jsonb_build_object(
      'waiting', count(*) FILTER (WHERE d.status = 'PENDING' AND d.hold_reason IS NOT NULL),
      'pending', count(*) FILTER (WHERE d.status = 'PENDING' AND d.hold_reason IS NULL),
      'sending', count(*) FILTER (WHERE d.status = 'SENDING'), 'accepted', count(*) FILTER (WHERE d.status = 'ACCEPTED'),
      'delivered', count(*) FILTER (WHERE d.status = 'DELIVERED'), 'bounced', count(*) FILTER (WHERE d.status = 'BOUNCED'),
      'failed', count(*) FILTER (WHERE d.status = 'FAILED'), 'suppressed', count(*) FILTER (WHERE d.status = 'SUPPRESSED'),
      'unknown', count(*) FILTER (WHERE d.status = 'UNKNOWN')) FROM d),
    'engagement', jsonb_build_object(
      'opened', (SELECT count(*) FROM hon.hq_blast_engagements e WHERE e.blast_id = p_blast AND e.kind = 'OPENED')
        + (SELECT count(*) FROM hon.hq_blast_lead_engagements e WHERE e.blast_id = p_blast AND e.kind = 'OPENED'),
      'clicked', (SELECT count(*) FROM hon.hq_blast_engagements e WHERE e.blast_id = p_blast AND e.kind = 'CLICKED')
        + (SELECT count(*) FROM hon.hq_blast_lead_engagements e WHERE e.blast_id = p_blast AND e.kind = 'CLICKED')))
$$;

-- One blast: 0712 plus 'leads' (name, school, stage and outcome of each lead at send; never an address).
CREATE OR REPLACE FUNCTION hon.read_hq_blast(p_subject text, p_blast uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE b hon.hq_blasts%ROWTYPE; result jsonb;
BEGIN
  PERFORM hon.require_hq_communication_actor(p_subject, 'OWNER');
  IF p_blast IS NULL THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  SELECT * INTO b FROM hon.hq_blasts WHERE id = p_blast;
  IF b.id IS NULL THEN RAISE EXCEPTION 'HQ_BLAST_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  result := jsonb_build_object('blast', hon.hq_blast_json(b), 'results', hon.hq_blast_results_json(b.id),
    'schools', (SELECT coalesce(jsonb_agg(jsonb_build_object('schoolId', x.school_id,
        'schoolDisplayName', left((SELECT s.name FROM hon.schools s WHERE s.id = x.school_id), 300), 'outcome', x.outcome,
        'ownerCount', x.owner_count, 'reachableCount', x.reachable_count, 'messageId', x.message_id)
      ORDER BY x.recorded_at, x.school_id), '[]'::jsonb) FROM (SELECT * FROM hon.hq_blast_schools y WHERE y.blast_id = b.id
        ORDER BY y.recorded_at, y.school_id LIMIT 2000) x),
    'leads', (SELECT coalesce(jsonb_agg(jsonb_build_object('prospectId', x.prospect_id, 'fullName', p.full_name, 'schoolName', p.school_name,
        'stageName', (SELECT s.name FROM hon.hq_prospect_stages s WHERE s.id = x.stage_id), 'outcome', x.outcome,
        'deliveryStatus', (SELECT d.status::text FROM hon.hq_prospect_deliveries d WHERE d.id = x.delivery_id))
      ORDER BY p.full_name, x.prospect_id), '[]'::jsonb)
      FROM (SELECT * FROM hon.hq_blast_leads y WHERE y.blast_id = b.id ORDER BY y.recorded_at, y.prospect_id LIMIT 2000) x
      JOIN hon.hq_prospects p ON p.id = x.prospect_id),
    'asOf', hon.saas_ts(clock_timestamp()));
  PERFORM hon.require_hq_communication_actor(p_subject, 'OWNER');
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION hon.read_hq_blast_audience(p_subject text, p_blast uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE b hon.hq_blasts%ROWTYPE; result jsonb; first_school text; hq_name text; actor uuid; targets jsonb;
BEGIN
  actor := hon.require_hq_communication_actor(p_subject, 'OWNER');
  IF p_blast IS NULL THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  SELECT * INTO b FROM hon.hq_blasts WHERE id = p_blast;
  IF b.id IS NULL THEN RAISE EXCEPTION 'HQ_BLAST_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  hq_name := left(coalesce(nullif(btrim((SELECT u.display_name FROM hon.principals p JOIN hon.users u ON u.id = p.user_id WHERE p.id = actor)), ''), 'HON OS'), 80);
  IF b.audience ? 'leadStages' THEN
    -- 0722: a lead audience, resolved exactly as the send will. Names, schools and outcomes only; never an address.
    SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.full_name, x.prospect_id), '[]'::jsonb) INTO targets FROM hon.hq_blast_lead_resolve(b.audience, b.channel) x;
    SELECT coalesce(nullif(btrim(e->>'school_name'), ''), 'your school') INTO first_school FROM jsonb_array_elements(targets) e WHERE e->>'outcome' = 'QUEUED' LIMIT 1;
    SELECT jsonb_build_object('blastId', b.id, 'channel', b.channel, 'kind', 'LEADS',
      'leadsMatched', count(*), 'leadsReached', count(*) FILTER (WHERE y.outcome = 'QUEUED'),
      'skipped', jsonb_build_object('notReachable', count(*) FILTER (WHERE y.outcome = 'NOT_REACHABLE'),
        'recentlySent', count(*) FILTER (WHERE y.outcome = 'RECENTLY_SENT')),
      'tooLarge', count(*) FILTER (WHERE y.outcome = 'QUEUED') > 2000,
      'leads', coalesce((SELECT jsonb_agg(jsonb_build_object('prospectId', e->'prospect_id', 'fullName', e->'full_name', 'schoolName', e->'school_name',
          'outcome', e->'outcome') ORDER BY n)
        FROM jsonb_array_elements(targets) WITH ORDINALITY AS q(e, n) WHERE n <= 50), '[]'::jsonb),
      'sample', CASE WHEN first_school IS NULL THEN NULL ELSE jsonb_build_object('schoolDisplayName', first_school,
        'subject', CASE WHEN b.subject IS NOT NULL THEN replace(hon.hq_blast_fill(b.subject, first_school, hq_name), '{{first_name}}', 'Alex') END,
        'body', replace(hon.hq_blast_fill(b.body, first_school, hq_name), '{{first_name}}', 'Alex')) END,
      'asOf', hon.saas_ts(clock_timestamp()))
    INTO result FROM jsonb_to_recordset(targets) AS y(outcome text);
    PERFORM hon.require_hq_communication_actor(p_subject, 'OWNER');
    RETURN result;
  END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.school_name, x.school_id), '[]'::jsonb) INTO targets FROM hon.hq_blast_resolve(b.audience, b.channel) x;
  SELECT btrim(e->>'school_name') INTO first_school FROM jsonb_array_elements(targets) e WHERE e->>'outcome' = 'QUEUED' LIMIT 1;
  SELECT jsonb_build_object('blastId', b.id, 'channel', b.channel, 'kind', 'SCHOOLS',
    'schoolsMatched', count(*), 'schoolsReached', count(*) FILTER (WHERE y.outcome = 'QUEUED'),
    'ownersTotal', coalesce(sum(y.owner_count), 0), 'ownersReached', coalesce(sum(y.reachable_count) FILTER (WHERE y.outcome = 'QUEUED'), 0),
    'skipped', jsonb_build_object('noOwners', count(*) FILTER (WHERE y.outcome = 'NO_OWNERS'),
      'notReachable', count(*) FILTER (WHERE y.outcome = 'NOT_REACHABLE'), 'recentlySent', count(*) FILTER (WHERE y.outcome = 'RECENTLY_SENT'),
      'ownersNotReachable', coalesce(sum(y.owner_count - y.reachable_count) FILTER (WHERE y.outcome = 'QUEUED'), 0)),
    'tooLarge', count(*) FILTER (WHERE y.outcome = 'QUEUED') > 2000,
    'schools', coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId', e->'school_id', 'schoolDisplayName', e->'school_name', 'outcome', e->'outcome',
        'ownerCount', e->'owner_count', 'reachableCount', e->'reachable_count') ORDER BY n)
      FROM jsonb_array_elements(targets) WITH ORDINALITY AS q(e, n) WHERE n <= 50), '[]'::jsonb),
    'sample', CASE WHEN first_school IS NULL THEN NULL ELSE jsonb_build_object('schoolDisplayName', first_school,
      'subject', CASE WHEN b.subject IS NOT NULL THEN replace(hon.hq_blast_fill(b.subject, first_school, hq_name), '{{first_name}}', 'Alex') END,
      'body', replace(hon.hq_blast_fill(b.body, first_school, hq_name), '{{first_name}}', 'Alex')) END,
    'asOf', hon.saas_ts(clock_timestamp()))
  INTO result FROM jsonb_to_recordset(targets) AS y(owner_count integer, reachable_count integer, outcome text);
  PERFORM hon.require_hq_communication_actor(p_subject, 'OWNER');
  RETURN result;
END $$;

-- Filter choices: 0712 plus the lead stages.
CREATE OR REPLACE FUNCTION hon.read_hq_blast_options(p_subject text, p_search text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE result jsonb; pattern text;
BEGIN
  PERFORM hon.require_hq_communication_actor(p_subject, 'OWNER');
  IF p_search IS NOT NULL AND (length(p_search) NOT BETWEEN 2 AND 80 OR btrim(p_search) <> p_search OR p_search ~ '[\x00-\x1F\x7F]') THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  pattern := CASE WHEN p_search IS NULL THEN NULL ELSE '%' || replace(replace(replace(lower(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%' END;
  result := jsonb_build_object(
    'planNames', (SELECT coalesce(jsonb_agg(DISTINCT cur.plan_name), '[]'::jsonb) FROM hon.schools s
      CROSS JOIN LATERAL (SELECT (hon.hq_school_plan_current(s.organization_id)).*) cur
      WHERE s.status IN ('ACTIVE','SUSPENDED') AND cur.action = 'ASSIGN' AND cur.school_id = s.id),
    'features', to_jsonb(hon.saas_plan_capabilities('COMPLETE')),
    'countries', (SELECT coalesce(jsonb_agg(DISTINCT l.country_code), '[]'::jsonb) FROM hon.school_locations l
      JOIN hon.schools s ON s.id = l.school_id WHERE s.status IN ('ACTIVE','SUSPENDED')),
    'regions', (SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('country', l.country_code, 'region', l.region_code)), '[]'::jsonb)
      FROM hon.school_locations l JOIN hon.schools s ON s.id = l.school_id WHERE s.status IN ('ACTIVE','SUSPENDED') AND l.region_code IS NOT NULL),
    'schoolCounts', (SELECT jsonb_build_object('active', count(*) FILTER (WHERE s.status = 'ACTIVE'), 'paused', count(*) FILTER (WHERE s.status = 'SUSPENDED'))
      FROM hon.schools s JOIN hon.organizations o ON o.id = s.organization_id WHERE s.status IN ('ACTIVE','SUSPENDED') AND o.status IN ('ACTIVE','SUSPENDED')),
    'schools', CASE WHEN pattern IS NULL THEN '[]'::jsonb ELSE (SELECT coalesce(jsonb_agg(jsonb_build_object('schoolId', x.id,
        'schoolDisplayName', left(x.name, 300), 'organizationDisplayName', left(x.org, 300),
        'status', CASE x.status WHEN 'SUSPENDED' THEN 'PAUSED' ELSE x.status END) ORDER BY x.name, x.id), '[]'::jsonb)
      FROM (SELECT s.id, s.name, o.display_name AS org, s.status::text AS status FROM hon.schools s JOIN hon.organizations o ON o.id = s.organization_id
        WHERE s.status IN ('ACTIVE','SUSPENDED') AND o.status IN ('ACTIVE','SUSPENDED')
          AND (lower(s.name) LIKE pattern ESCAPE '\' OR lower(o.display_name) LIKE pattern ESCAPE '\')
        ORDER BY s.name, s.id LIMIT 20) x) END,
    -- 0722: the prospect pipeline stages (with their open counts) for the Leads audience; hidden stages included.
    'leadStages', hon.hq_prospect_stages_json(),
    'asOf', hon.saas_ts(clock_timestamp()));
  PERFORM hon.require_hq_communication_actor(p_subject, 'OWNER');
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION hon.send_hq_blast(p_subject text, p_input jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid; replay jsonb; b hon.hq_blasts%ROWTYPE; m hon.hq_messages%ROWTYPE; d hon.hq_message_deliveries%ROWTYPE; fp text;
  at timestamptz := clock_timestamp(); result jsonb; v_id uuid; v_send timestamptz; r record; o record; hq_name text;
  n_schools integer := 0; n_people integer := 0; v_subject text; v_content text; targets jsonb;
BEGIN
  actor := hon.require_hq_communication_actor(p_subject, 'OWNER');
  PERFORM hon.hq_blast_args_ok(p_key, p_request, p_correlation);
  PERFORM hon.hq_communication_keys(p_input, ARRAY['blastId','expectedVersion','sendAt']);
  v_id := hon.hq_communication_uuid(p_input, 'blastId', false);
  IF jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number' OR (p_input->>'expectedVersion') !~ '^[1-9][0-9]{0,8}$'
    OR (jsonb_typeof(p_input->'sendAt') <> 'null' AND (jsonb_typeof(p_input->'sendAt') <> 'string'
      OR p_input->>'sendAt' !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$')) THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  v_send := CASE WHEN jsonb_typeof(p_input->'sendAt') = 'string' THEN (p_input->>'sendAt')::timestamptz END;
  IF v_send IS NOT NULL AND (v_send < at - interval '5 minutes' OR v_send > at + interval '60 days') THEN
    RAISE EXCEPTION 'HQ_BLAST_SEND_TIME' USING ERRCODE = '23514';
  END IF;
  v_send := greatest(coalesce(v_send, at), at);
  fp := hon.saas_fingerprint(ARRAY['hq.blast.send', p_input::text]);
  replay := hon.hq_blast_claim(actor, p_key, 'SEND', fp);
  IF replay IS NOT NULL THEN PERFORM hon.require_hq_communication_actor(p_subject, 'OWNER'); RETURN replay; END IF;
  -- One HQ lock for the daily count, then the blast.
  PERFORM pg_advisory_xact_lock(hashtextextended('hq-blast-send', 0));
  SELECT * INTO b FROM hon.hq_blasts WHERE id = v_id FOR UPDATE;
  IF b.id IS NULL THEN RAISE EXCEPTION 'HQ_BLAST_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF b.version <> (p_input->>'expectedVersion')::integer THEN RAISE EXCEPTION 'SAAS_VERSION_CONFLICT' USING ERRCODE = '40001'; END IF;
  IF b.status <> 'DRAFT' THEN RAISE EXCEPTION 'HQ_BLAST_NOT_DRAFT' USING ERRCODE = '23514'; END IF;
  IF (SELECT count(*) FROM hon.hq_blasts x WHERE x.queued_at > at - interval '24 hours') >= 10 THEN
    RAISE EXCEPTION 'HQ_BLAST_DAILY_LIMIT' USING ERRCODE = '23514';
  END IF;
  hq_name := left(coalesce(nullif(btrim((SELECT u.display_name FROM hon.principals p JOIN hon.users u ON u.id = p.user_id WHERE p.id = actor)), ''), 'HON OS'), 80);
  IF b.audience ? 'leadStages' THEN
    -- 0722: a lead blast queues one delivery per reachable lead (HL3).
    n_people := hon.hq_blast_queue_leads(b, actor, v_send, hq_name, at);
  ELSE
    SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.school_name, x.school_id), '[]'::jsonb) INTO targets FROM hon.hq_blast_resolve(b.audience, b.channel) x;
    IF (SELECT count(*) FROM jsonb_array_elements(targets) e WHERE e->>'outcome' = 'QUEUED') > 2000 THEN
      RAISE EXCEPTION 'HQ_BLAST_AUDIENCE_TOO_LARGE' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(targets) e WHERE e->>'outcome' = 'QUEUED') THEN
      RAISE EXCEPTION 'HQ_BLAST_NO_RECIPIENTS' USING ERRCODE = '23514';
    END IF;
    FOR r IN SELECT * FROM jsonb_to_recordset(targets) AS t(organization_id uuid, school_id uuid, school_name text, owner_count integer,
        reachable_count integer, outcome text) ORDER BY t.school_name, t.school_id LOOP
      IF r.outcome <> 'QUEUED' THEN
        INSERT INTO hon.hq_blast_schools (blast_id, organization_id, school_id, outcome, owner_count, reachable_count)
        VALUES (b.id, r.organization_id, r.school_id, r.outcome, r.owner_count, r.reachable_count);
        CONTINUE;
      END IF;
      v_content := hon.hq_blast_fill(b.body, btrim(r.school_name), hq_name);
      v_subject := CASE WHEN b.subject IS NOT NULL THEN hon.hq_blast_fill(b.subject, btrim(r.school_name), hq_name) END;
      -- Measured with the longest first name (40) the claim can put in, and for a text with room for the STOP line the sender
      -- adds (39 with its blank line), so what goes out always fits: 1,600 per text, 300 per email subject.
      IF length(replace(v_content, '{{first_name}}', repeat('x', 40))) > (CASE b.channel WHEN 'SMS' THEN 1561 ELSE 4000 END)
        OR (v_subject IS NOT NULL AND length(replace(v_subject, '{{first_name}}', repeat('x', 40))) > 300) THEN
        RAISE EXCEPTION 'HQ_BLAST_TEXT_TOO_LONG' USING ERRCODE = '23514';
      END IF;
      INSERT INTO hon.hq_messages (organization_id, school_id, purpose, channel, content, subject, blast_id, status, recipient_count,
        created_by, created_at, queued_by, queued_at, updated_at)
      VALUES (r.organization_id, r.school_id, b.purpose, b.channel, v_content, v_subject, b.id, 'QUEUED', r.reachable_count,
        actor, at, actor, at, at) RETURNING * INTO m;
      FOR o IN SELECT x.principal_id FROM hon.hq_message_owner_recipients(r.school_id) x JOIN hon.users u ON u.id = x.user_id
        WHERE CASE b.channel
          WHEN 'EMAIL' THEN nullif(btrim(u.email::text), '') IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM hon.hq_contact_preferences c WHERE c.user_id = x.user_id AND c.channel = 'EMAIL' AND c.status = 'OPTED_OUT')
          ELSE EXISTS (SELECT 1 FROM hon.hq_contact_preferences c WHERE c.user_id = x.user_id AND c.channel = 'SMS' AND c.status = 'OPTED_IN')
            AND hon.hq_contact_sms_address(x.user_id) IS NOT NULL END
        ORDER BY x.principal_id LIMIT 100 LOOP
        INSERT INTO hon.hq_message_deliveries (organization_id, school_id, message_id, recipient_principal_id, channel, next_attempt_at)
        VALUES (m.organization_id, m.school_id, m.id, o.principal_id, m.channel, v_send) RETURNING * INTO d;
        PERFORM hon.hq_message_delivery_evidence(d, NULL, 'hq.communication.delivery.created');
        n_people := n_people + 1;
      END LOOP;
      INSERT INTO hon.hq_blast_schools (blast_id, organization_id, school_id, outcome, owner_count, reachable_count, message_id)
      VALUES (b.id, r.organization_id, r.school_id, 'QUEUED', r.owner_count, r.reachable_count, m.id);
      n_schools := n_schools + 1;
    END LOOP;
  END IF;
  UPDATE hon.hq_blasts SET status = 'QUEUED', send_at = v_send, queued_at = at, queued_by = actor, school_count = CASE WHEN b.audience ? 'leadStages' THEN NULL ELSE n_schools END,
    recipient_count = n_people, updated_by = actor, updated_at = at, version = version + 1 WHERE id = b.id RETURNING * INTO b;
  result := jsonb_build_object('operation', 'SEND', 'blast', hon.hq_blast_json(b), 'results', hon.hq_blast_results_json(b.id));
  PERFORM hon.hq_blast_record(actor, p_key, p_request, p_correlation, 'SEND', fp, 'QUEUED', b, result, at);
  PERFORM hon.require_hq_communication_actor(p_subject, 'OWNER');
  RETURN result || jsonb_build_object('replayed', false);
END $$;

CREATE OR REPLACE FUNCTION hon.cancel_hq_blast(p_subject text, p_input jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE ld hon.hq_prospect_deliveries%ROWTYPE; actor uuid; replay jsonb; b hon.hq_blasts%ROWTYPE; m hon.hq_messages%ROWTYPE; d hon.hq_message_deliveries%ROWTYPE; fp text;
  at timestamptz := clock_timestamp(); result jsonb; v_id uuid;
BEGIN
  actor := hon.require_hq_communication_actor(p_subject, 'OWNER');
  PERFORM hon.hq_blast_args_ok(p_key, p_request, p_correlation);
  PERFORM hon.hq_communication_keys(p_input, ARRAY['blastId','expectedVersion']);
  v_id := hon.hq_communication_uuid(p_input, 'blastId', false);
  IF jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number' OR (p_input->>'expectedVersion') !~ '^[1-9][0-9]{0,8}$' THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  fp := hon.saas_fingerprint(ARRAY['hq.blast.cancel', p_input::text]);
  replay := hon.hq_blast_claim(actor, p_key, 'CANCEL', fp);
  IF replay IS NOT NULL THEN PERFORM hon.require_hq_communication_actor(p_subject, 'OWNER'); RETURN replay; END IF;
  SELECT * INTO b FROM hon.hq_blasts WHERE id = v_id FOR UPDATE;
  IF b.id IS NULL THEN RAISE EXCEPTION 'HQ_BLAST_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF b.version <> (p_input->>'expectedVersion')::integer THEN RAISE EXCEPTION 'SAAS_VERSION_CONFLICT' USING ERRCODE = '40001'; END IF;
  -- Lock the messages and deliveries first (waiting out any claim in flight), as 0281 cancel does.
  PERFORM 1 FROM hon.hq_messages x WHERE x.blast_id = b.id ORDER BY x.id FOR UPDATE;
  PERFORM 1 FROM hon.hq_message_deliveries x JOIN hon.hq_messages y ON y.id = x.message_id WHERE y.blast_id = b.id ORDER BY x.id FOR UPDATE OF x;
  PERFORM 1 FROM hon.hq_prospect_deliveries x WHERE x.blast_id = b.id ORDER BY x.id FOR UPDATE;
  IF b.status <> 'QUEUED' OR EXISTS (SELECT 1 FROM hon.hq_message_deliveries x JOIN hon.hq_messages y ON y.id = x.message_id
      WHERE y.blast_id = b.id AND x.status NOT IN ('PENDING','SUPPRESSED'))
    OR EXISTS (SELECT 1 FROM hon.hq_prospect_deliveries x WHERE x.blast_id = b.id AND x.status NOT IN ('PENDING','SUPPRESSED')) THEN
    RAISE EXCEPTION 'HQ_BLAST_NOT_CANCELLABLE' USING ERRCODE = '23514';
  END IF;
  FOR d IN SELECT x.* FROM hon.hq_message_deliveries x JOIN hon.hq_messages y ON y.id = x.message_id
      WHERE y.blast_id = b.id AND x.status = 'PENDING' ORDER BY x.id LOOP
    UPDATE hon.hq_message_deliveries SET status = 'SUPPRESSED', hold_reason = NULL, failure_code = 'CANCELLED', final_at = at,
      version = version + 1, updated_at = at WHERE id = d.id RETURNING * INTO d;
    PERFORM hon.hq_message_delivery_evidence(d, 'PENDING', 'hq.communication.delivery.cancelled');
  END LOOP;
  FOR ld IN SELECT * FROM hon.hq_prospect_deliveries x WHERE x.blast_id = b.id AND x.status = 'PENDING' ORDER BY x.id LOOP
    UPDATE hon.hq_prospect_deliveries SET status = 'SUPPRESSED', hold_reason = NULL, failure_code = 'CANCELLED', final_at = at,
      version = version + 1, updated_at = at WHERE id = ld.id RETURNING * INTO ld;
    PERFORM hon.hq_prospect_delivery_evidence(ld, 'PENDING', 'hq.lead.delivery.cancelled');
  END LOOP;
  FOR m IN SELECT * FROM hon.hq_messages x WHERE x.blast_id = b.id AND x.status = 'QUEUED' ORDER BY x.id LOOP
    UPDATE hon.hq_messages SET status = 'CANCELLED', cancelled_by = actor, cancelled_at = at, updated_at = at, version = version + 1 WHERE id = m.id;
  END LOOP;
  UPDATE hon.hq_blasts SET status = 'CANCELLED', cancelled_at = at, cancelled_by = actor, updated_by = actor, updated_at = at, version = version + 1
  WHERE id = b.id RETURNING * INTO b;
  result := jsonb_build_object('operation', 'CANCEL', 'blast', hon.hq_blast_json(b), 'results', hon.hq_blast_results_json(b.id));
  PERFORM hon.hq_blast_record(actor, p_key, p_request, p_correlation, 'CANCEL', fp, 'CANCELLED', b, result, at);
  PERFORM hon.require_hq_communication_actor(p_subject, 'OWNER');
  RETURN result || jsonb_build_object('replayed', false);
END $$;

-- ---------- the communication worker: lead deliveries ----------
CREATE FUNCTION hon.reconcile_expired_hq_prospect_leases(p_limit integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE v_row hon.hq_prospect_deliveries; v_count integer := 0;
BEGIN
  FOR v_row IN SELECT * FROM hon.hq_prospect_deliveries WHERE status = 'SENDING' AND lease_expires_at <= now()
    ORDER BY lease_expires_at FOR UPDATE SKIP LOCKED LIMIT greatest(1, least(p_limit, 100)) LOOP
    UPDATE hon.hq_prospect_deliveries SET status = 'UNKNOWN', failure_code = 'LEASE_EXPIRED', lease_token = NULL, lease_expires_at = NULL,
      final_at = now(), version = version + 1, updated_at = now() WHERE id = v_row.id RETURNING * INTO v_row;
    PERFORM hon.hq_prospect_delivery_evidence(v_row, 'SENDING', 'hq.lead.delivery.lease_expired');
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END $$;

-- Leases due lead deliveries (HL4). Re-checks at send time: the blast is still queued, the lead is still open, its address on
-- this channel and that address's MARKETING opt-in still hold (a text also needs a +1 number), an HQ sender is active, the
-- attempt limit, and for texts 12:00-20:00 America/New_York. {{first_name}} is filled here, in memory.
CREATE FUNCTION hon.claim_hq_prospect_deliveries(p_channels text[], p_limit integer, p_lease_seconds integer DEFAULT 60)
RETURNS TABLE (delivery_id uuid, lease_token uuid, blast_id uuid, channel text, recipient_address text, content text, subject text,
  sender_ref text, sender_name text, attempt integer, purpose text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
#variable_conflict use_column
DECLARE v_delivery hon.hq_prospect_deliveries; v_blast hon.hq_blasts; v_prospect hon.hq_prospects; v_sender hon.hq_communication_senders;
  v_prior text; v_address text; v_local timestamp; v_wake timestamptz; v_token uuid; v_fail text; v_first text;
BEGIN
  IF p_limit < 1 OR p_limit > 100 THEN RAISE EXCEPTION 'HQ lead claim limit must be between 1 and 100.' USING ERRCODE = '22023'; END IF;
  IF p_lease_seconds < 15 OR p_lease_seconds > 300 THEN RAISE EXCEPTION 'HQ lead lease must be between 15 and 300 seconds.' USING ERRCODE = '22023'; END IF;
  IF p_channels IS NULL OR cardinality(p_channels) < 1 OR NOT (p_channels <@ ARRAY['EMAIL','SMS']) THEN
    RAISE EXCEPTION 'HQ lead claim channels must be EMAIL and/or SMS.' USING ERRCODE = '22023';
  END IF;
  PERFORM hon.reconcile_expired_hq_prospect_leases(p_limit);
  FOR v_delivery IN SELECT d.* FROM hon.hq_prospect_deliveries d
    WHERE d.status = 'PENDING' AND d.channel = ANY (p_channels) AND d.next_attempt_at <= now()
    ORDER BY d.next_attempt_at, d.id FOR UPDATE OF d SKIP LOCKED LIMIT p_limit LOOP
    v_prior := v_delivery.status::text;
    SELECT * INTO v_blast FROM hon.hq_blasts WHERE id = v_delivery.blast_id;
    SELECT * INTO v_prospect FROM hon.hq_prospects WHERE id = v_delivery.prospect_id;
    v_address := CASE v_delivery.channel WHEN 'EMAIL' THEN v_prospect.email ELSE v_prospect.phone_e164 END;
    v_fail := NULL;
    IF v_blast.status <> 'QUEUED' THEN v_fail := 'CANCELLED';
    ELSIF v_delivery.attempt_count >= 5 THEN v_fail := 'RETRIES_EXHAUSTED';
    ELSIF v_prospect.status <> 'ACTIVE' THEN v_fail := 'RECIPIENT_REMOVED';
    ELSIF v_address IS NULL OR (v_delivery.channel = 'SMS' AND hon.hq_lead_text_zone(v_address) IS NULL) THEN v_fail := 'ADDRESS_MISSING';
    ELSIF coalesce(hon.hq_prospect_consent_now(v_prospect, v_delivery.channel, 'MARKETING')->>'status', '') <> 'OPTED_IN' THEN v_fail := 'CONSENT_MISSING';
    END IF;
    IF v_fail IS NOT NULL THEN
      UPDATE hon.hq_prospect_deliveries SET status = CASE WHEN v_fail = 'RETRIES_EXHAUSTED' THEN 'FAILED' ELSE 'SUPPRESSED' END::hon.communication_delivery_status,
        hold_reason = NULL, failure_code = v_fail, final_at = now(), version = version + 1, updated_at = now()
      WHERE id = v_delivery.id RETURNING * INTO v_delivery;
      PERFORM hon.hq_prospect_delivery_evidence(v_delivery, v_prior, 'hq.lead.delivery.' || lower(v_delivery.status::text));
      CONTINUE;
    END IF;

    v_sender := NULL;
    SELECT * INTO v_sender FROM hon.hq_communication_senders s WHERE s.channel = v_delivery.channel AND s.status = 'ACTIVE';
    IF v_sender.id IS NULL THEN
      IF v_delivery.hold_reason IS DISTINCT FROM 'NO_SENDER' THEN
        UPDATE hon.hq_prospect_deliveries SET hold_reason = 'NO_SENDER', next_attempt_at = now() + interval '1 hour', version = version + 1,
          updated_at = now() WHERE id = v_delivery.id RETURNING * INTO v_delivery;
        PERFORM hon.hq_prospect_delivery_evidence(v_delivery, v_prior, 'hq.lead.delivery.held');
      ELSE
        UPDATE hon.hq_prospect_deliveries SET next_attempt_at = now() + interval '1 hour' WHERE id = v_delivery.id;
      END IF;
      CONTINUE;
    END IF;

    IF v_delivery.channel = 'SMS' THEN
      v_wake := hon.hq_lead_text_wake(v_address, now());
      IF v_wake IS NOT NULL THEN
        IF v_delivery.hold_reason IS DISTINCT FROM 'QUIET_HOURS' THEN
          UPDATE hon.hq_prospect_deliveries SET hold_reason = 'QUIET_HOURS', next_attempt_at = v_wake, version = version + 1, updated_at = now()
          WHERE id = v_delivery.id RETURNING * INTO v_delivery;
          PERFORM hon.hq_prospect_delivery_evidence(v_delivery, v_prior, 'hq.lead.delivery.held');
        ELSE
          UPDATE hon.hq_prospect_deliveries SET next_attempt_at = v_wake WHERE id = v_delivery.id;
        END IF;
        CONTINUE;
      END IF;
    END IF;

    v_token := gen_random_uuid();
    UPDATE hon.hq_prospect_deliveries SET status = 'SENDING', hold_reason = NULL, attempt_count = attempt_count + 1, lease_token = v_token,
      lease_expires_at = now() + make_interval(secs => p_lease_seconds), sender_id = v_sender.id, sent_address = v_address, version = version + 1, updated_at = now()
    WHERE id = v_delivery.id RETURNING * INTO v_delivery;
    PERFORM hon.hq_prospect_delivery_evidence(v_delivery, v_prior, 'hq.lead.delivery.leased');
    v_first := hon.hq_blast_lead_first_name(v_prospect.full_name);
    delivery_id := v_delivery.id; lease_token := v_token; blast_id := v_delivery.blast_id; channel := v_delivery.channel;
    recipient_address := v_address; content := replace(v_delivery.content, '{{first_name}}', v_first);
    subject := CASE WHEN v_delivery.subject IS NULL THEN NULL ELSE replace(v_delivery.subject, '{{first_name}}', v_first) END;
    sender_ref := CASE v_delivery.channel WHEN 'EMAIL' THEN v_sender.email_from ELSE v_sender.sms_service_sid END;
    sender_name := coalesce(v_sender.email_display_name, 'HON OS'); attempt := v_delivery.attempt_count; purpose := v_delivery.purpose;
    RETURN NEXT;
  END LOOP;
END $$;

-- The provider's answer for one leased lead delivery; same outcomes and retry rules as 0281.
CREATE FUNCTION hon.record_hq_prospect_send_result(
  p_delivery_id uuid, p_lease_token uuid, p_outcome text, p_provider text, p_provider_message_id text,
  p_sent_as text, p_segments integer, p_encoding text, p_failure_code text, p_retry_after_seconds integer)
RETURNS TABLE (status text, accepted boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
#variable_conflict use_column
DECLARE v_row hon.hq_prospect_deliveries; v_prior text;
BEGIN
  IF p_outcome NOT IN ('ACCEPTED','RETRYABLE','FAILED','UNKNOWN') THEN RAISE EXCEPTION 'HQ lead send outcome is invalid.' USING ERRCODE = '22023'; END IF;
  IF p_provider NOT IN ('FAKE','SENDGRID','TWILIO') THEN RAISE EXCEPTION 'HQ lead provider is invalid.' USING ERRCODE = '22023'; END IF;
  IF p_outcome = 'ACCEPTED' AND (p_provider_message_id IS NULL OR p_sent_as IS NULL) THEN
    RAISE EXCEPTION 'HQ accepted lead message needs a provider message id and sent-as.' USING ERRCODE = '22023';
  END IF;
  IF p_outcome = 'FAILED' AND p_failure_code NOT IN ('PROVIDER_REJECTED','INVALID_ADDRESS','PROVIDER_FAILED') THEN
    RAISE EXCEPTION 'HQ failed lead message needs a closed failure code.' USING ERRCODE = '22023';
  END IF;
  IF p_retry_after_seconds IS NOT NULL AND (p_retry_after_seconds < 30 OR p_retry_after_seconds > 86400) THEN
    RAISE EXCEPTION 'HQ lead retry delay must be between 30 seconds and one day.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_row FROM hon.hq_prospect_deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'HQ lead delivery was not found.' USING ERRCODE = 'P0002'; END IF;
  v_prior := v_row.status::text;
  IF v_row.status <> 'SENDING' OR v_row.lease_token IS DISTINCT FROM p_lease_token OR v_row.lease_expires_at <= now() THEN
    IF v_row.status = 'SENDING' AND v_row.lease_token = p_lease_token THEN
      UPDATE hon.hq_prospect_deliveries SET status = 'UNKNOWN', failure_code = 'LEASE_EXPIRED', lease_token = NULL, lease_expires_at = NULL,
        final_at = now(), version = version + 1, updated_at = now() WHERE id = v_row.id RETURNING * INTO v_row;
      PERFORM hon.hq_prospect_delivery_evidence(v_row, v_prior, 'hq.lead.delivery.lease_expired');
    END IF;
    status := v_row.status::text; accepted := false; RETURN NEXT; RETURN;
  END IF;
  IF p_outcome = 'ACCEPTED' THEN
    UPDATE hon.hq_prospect_deliveries SET status = 'ACCEPTED', provider = p_provider, provider_message_id = p_provider_message_id, sent_as = p_sent_as,
      segments = p_segments, encoding = p_encoding, accepted_at = now(), lease_token = NULL, lease_expires_at = NULL, version = version + 1, updated_at = now()
    WHERE id = v_row.id RETURNING * INTO v_row;
  ELSIF p_outcome = 'RETRYABLE' AND v_row.attempt_count < 5 THEN
    UPDATE hon.hq_prospect_deliveries SET status = 'PENDING', hold_reason = 'RETRY_WAIT', provider = p_provider, lease_token = NULL, lease_expires_at = NULL,
      next_attempt_at = now() + make_interval(secs => coalesce(p_retry_after_seconds, 60 * power(2, v_row.attempt_count)::integer)),
      version = version + 1, updated_at = now() WHERE id = v_row.id RETURNING * INTO v_row;
  ELSIF p_outcome IN ('RETRYABLE','FAILED') THEN
    UPDATE hon.hq_prospect_deliveries SET status = 'FAILED', provider = p_provider,
      failure_code = CASE WHEN p_outcome = 'RETRYABLE' THEN 'RETRIES_EXHAUSTED' ELSE p_failure_code END,
      lease_token = NULL, lease_expires_at = NULL, final_at = now(), version = version + 1, updated_at = now() WHERE id = v_row.id RETURNING * INTO v_row;
  ELSE
    UPDATE hon.hq_prospect_deliveries SET status = 'UNKNOWN', provider = p_provider, failure_code = 'PROVIDER_UNKNOWN', lease_token = NULL,
      lease_expires_at = NULL, final_at = now(), version = version + 1, updated_at = now() WHERE id = v_row.id RETURNING * INTO v_row;
  END IF;
  PERFORM hon.hq_prospect_delivery_evidence(v_row, v_prior, 'hq.lead.delivery.' || lower(p_outcome));
  status := v_row.status::text; accepted := true; RETURN NEXT;
END $$;

-- A verified receipt for a lead delivery (reached from record_hq_message_provider_event when no school-owner delivery
-- matches). Same forward-only status rules as 0281. Inputs are already checked by the caller.
CREATE FUNCTION hon.hq_prospect_provider_event(
  p_provider text, p_provider_event_id text, p_provider_message_id text, p_hon_delivery_id uuid,
  p_event_type text, p_occurred_at timestamptz, p_provider_cost_microunits bigint)
RETURNS TABLE (outcome text, delivery_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
#variable_conflict use_column
DECLARE v_row hon.hq_prospect_deliveries; v_prior text; v_next hon.communication_delivery_status; v_failure text; v_rank_prior integer; v_rank_next integer;
BEGIN
  SELECT * INTO v_row FROM hon.hq_prospect_deliveries d WHERE d.provider = p_provider AND d.provider_message_id = p_provider_message_id FOR UPDATE;
  IF NOT FOUND AND p_hon_delivery_id IS NOT NULL THEN
    SELECT * INTO v_row FROM hon.hq_prospect_deliveries d
    WHERE d.id = p_hon_delivery_id AND d.provider_message_id IS NULL AND d.status IN ('UNKNOWN','SENDING') AND (d.provider IS NULL OR d.provider = p_provider)
    FOR UPDATE;
  END IF;
  IF NOT FOUND OR (p_hon_delivery_id IS NOT NULL AND v_row.id <> p_hon_delivery_id) THEN
    outcome := 'UNMATCHED'; delivery_status := NULL; RETURN NEXT; RETURN;
  END IF;
  INSERT INTO hon.hq_prospect_delivery_events (delivery_id, provider, provider_event_id, event_type, occurred_at)
  VALUES (v_row.id, p_provider, p_provider_event_id, p_event_type::hon.communication_delivery_event_type, p_occurred_at);
  v_prior := v_row.status::text;
  v_next := CASE p_event_type WHEN 'DELIVERED' THEN 'DELIVERED' WHEN 'BOUNCED' THEN 'BOUNCED' WHEN 'DROPPED' THEN 'FAILED'
    WHEN 'UNDELIVERED' THEN 'FAILED' WHEN 'FAILED' THEN 'FAILED' WHEN 'SENT' THEN 'ACCEPTED' ELSE NULL END;
  v_failure := CASE p_event_type WHEN 'BOUNCED' THEN 'BOUNCED' WHEN 'DROPPED' THEN 'DROPPED' WHEN 'UNDELIVERED' THEN 'UNDELIVERED'
    WHEN 'FAILED' THEN 'PROVIDER_FAILED' ELSE NULL END;
  v_rank_prior := CASE v_row.status WHEN 'SENDING' THEN 0 WHEN 'UNKNOWN' THEN 0 WHEN 'ACCEPTED' THEN 1 ELSE 2 END;
  v_rank_next := CASE v_next WHEN 'ACCEPTED' THEN 1 ELSE 2 END;
  IF v_next IS NOT NULL AND v_rank_next > v_rank_prior AND v_row.status NOT IN ('PENDING','SUPPRESSED') THEN
    UPDATE hon.hq_prospect_deliveries SET status = v_next, provider = p_provider, provider_message_id = coalesce(provider_message_id, p_provider_message_id),
      accepted_at = coalesce(accepted_at, p_occurred_at), failure_code = v_failure, final_at = CASE WHEN v_rank_next = 2 THEN now() ELSE NULL END,
      lease_token = NULL, lease_expires_at = NULL, provider_cost_microunits = coalesce(p_provider_cost_microunits, provider_cost_microunits),
      version = version + 1, updated_at = now() WHERE id = v_row.id RETURNING * INTO v_row;
    PERFORM hon.hq_prospect_delivery_evidence(v_row, v_prior, 'hq.lead.delivery.receipt');
  ELSIF p_provider_cost_microunits IS NOT NULL THEN
    UPDATE hon.hq_prospect_deliveries SET provider_cost_microunits = p_provider_cost_microunits, updated_at = now() WHERE id = v_row.id RETURNING * INTO v_row;
  END IF;
  -- An unsubscribe or spam report is the person's MARKETING opt-out for the address the blast went to (HL5).
  IF p_event_type IN ('UNSUBSCRIBED','SPAM_REPORT') AND v_row.sent_address IS NOT NULL THEN
    PERFORM hon.hq_prospect_recipient_consent(v_row.prospect_id, v_row.channel, 'MARKETING', 'OPTED_OUT', v_row.sent_address, p_occurred_at);
  END IF;
  outcome := 'RECORDED'; delivery_status := v_row.status::text; RETURN NEXT;
END $$;

-- 0281 receipts, falling through to lead deliveries when no school-owner delivery matches (HL5).
CREATE OR REPLACE FUNCTION hon.record_hq_message_provider_event(
  p_provider text, p_provider_event_id text, p_provider_message_id text, p_hon_delivery_id uuid,
  p_event_type text, p_occurred_at timestamptz, p_provider_cost_microunits bigint)
RETURNS TABLE (outcome text, delivery_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
#variable_conflict use_column
DECLARE v_row hon.hq_message_deliveries; v_prior text; v_next hon.communication_delivery_status; v_failure text; v_user uuid;
  v_rank_prior integer; v_rank_next integer;
BEGIN
  IF p_provider NOT IN ('FAKE','SENDGRID','TWILIO') THEN RAISE EXCEPTION 'HQ message provider is invalid.' USING ERRCODE = '22023'; END IF;
  IF p_event_type NOT IN ('SENT','DELIVERED','DEFERRED','BOUNCED','DROPPED','UNDELIVERED','FAILED','UNSUBSCRIBED','SPAM_REPORT') THEN
    RAISE EXCEPTION 'HQ message event type is invalid.' USING ERRCODE = '22023';
  END IF;
  IF p_occurred_at IS NULL OR p_occurred_at > now() + interval '10 minutes' OR p_occurred_at < now() - interval '30 days' THEN
    RAISE EXCEPTION 'HQ message event time is out of range.' USING ERRCODE = '22023';
  END IF;
  IF p_provider_cost_microunits IS NOT NULL AND (p_provider_cost_microunits < 0 OR p_provider_cost_microunits > 1000000000) THEN
    RAISE EXCEPTION 'HQ message provider cost is out of range.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM hon.hq_message_delivery_events e WHERE e.provider = p_provider AND e.provider_event_id = p_provider_event_id) THEN
    outcome := 'REPLAYED';
    SELECT d.status::text INTO delivery_status FROM hon.hq_message_delivery_events e JOIN hon.hq_message_deliveries d ON d.id = e.delivery_id
      WHERE e.provider = p_provider AND e.provider_event_id = p_provider_event_id;
    RETURN NEXT; RETURN;
  END IF;
  -- 0722: the same event already recorded for a lead delivery.
  IF EXISTS (SELECT 1 FROM hon.hq_prospect_delivery_events e WHERE e.provider = p_provider AND e.provider_event_id = p_provider_event_id) THEN
    outcome := 'REPLAYED';
    SELECT d.status::text INTO delivery_status FROM hon.hq_prospect_delivery_events e JOIN hon.hq_prospect_deliveries d ON d.id = e.delivery_id
      WHERE e.provider = p_provider AND e.provider_event_id = p_provider_event_id;
    RETURN NEXT; RETURN;
  END IF;
  SELECT * INTO v_row FROM hon.hq_message_deliveries d WHERE d.provider = p_provider AND d.provider_message_id = p_provider_message_id FOR UPDATE;
  IF NOT FOUND AND p_hon_delivery_id IS NOT NULL THEN
    SELECT * INTO v_row FROM hon.hq_message_deliveries d
    WHERE d.id = p_hon_delivery_id AND d.provider_message_id IS NULL AND d.status IN ('UNKNOWN','SENDING') AND (d.provider IS NULL OR d.provider = p_provider)
    FOR UPDATE;
  END IF;
  IF NOT FOUND OR (p_hon_delivery_id IS NOT NULL AND v_row.id <> p_hon_delivery_id) THEN
    -- 0722: not a school-owner delivery; it may be a lead delivery (HL5).
    RETURN QUERY SELECT * FROM hon.hq_prospect_provider_event(p_provider, p_provider_event_id, p_provider_message_id, p_hon_delivery_id,
      p_event_type, p_occurred_at, p_provider_cost_microunits);
    RETURN;
  END IF;
  INSERT INTO hon.hq_message_delivery_events (delivery_id, provider, provider_event_id, event_type, occurred_at)
  VALUES (v_row.id, p_provider, p_provider_event_id, p_event_type::hon.communication_delivery_event_type, p_occurred_at);
  v_prior := v_row.status::text;
  v_next := CASE p_event_type WHEN 'DELIVERED' THEN 'DELIVERED' WHEN 'BOUNCED' THEN 'BOUNCED' WHEN 'DROPPED' THEN 'FAILED'
    WHEN 'UNDELIVERED' THEN 'FAILED' WHEN 'FAILED' THEN 'FAILED' WHEN 'SENT' THEN 'ACCEPTED' ELSE NULL END;
  v_failure := CASE p_event_type WHEN 'BOUNCED' THEN 'BOUNCED' WHEN 'DROPPED' THEN 'DROPPED' WHEN 'UNDELIVERED' THEN 'UNDELIVERED'
    WHEN 'FAILED' THEN 'PROVIDER_FAILED' ELSE NULL END;
  v_rank_prior := CASE v_row.status WHEN 'SENDING' THEN 0 WHEN 'UNKNOWN' THEN 0 WHEN 'ACCEPTED' THEN 1 ELSE 2 END;
  v_rank_next := CASE v_next WHEN 'ACCEPTED' THEN 1 ELSE 2 END;
  IF v_next IS NOT NULL AND v_rank_next > v_rank_prior AND v_row.status NOT IN ('PENDING','SUPPRESSED') THEN
    UPDATE hon.hq_message_deliveries SET status = v_next, provider = p_provider, provider_message_id = coalesce(provider_message_id, p_provider_message_id),
      accepted_at = coalesce(accepted_at, p_occurred_at), failure_code = v_failure, final_at = CASE WHEN v_rank_next = 2 THEN now() ELSE NULL END,
      lease_token = NULL, lease_expires_at = NULL, provider_cost_microunits = coalesce(p_provider_cost_microunits, provider_cost_microunits),
      version = version + 1, updated_at = now() WHERE id = v_row.id RETURNING * INTO v_row;
    PERFORM hon.hq_message_delivery_evidence(v_row, v_prior, 'hq.communication.delivery.receipt');
  ELSIF p_provider_cost_microunits IS NOT NULL THEN
    UPDATE hon.hq_message_deliveries SET provider_cost_microunits = p_provider_cost_microunits, updated_at = now() WHERE id = v_row.id RETURNING * INTO v_row;
  END IF;
  IF p_event_type IN ('UNSUBSCRIBED','SPAM_REPORT') THEN
    SELECT p.user_id INTO v_user FROM hon.principals p WHERE p.id = v_row.recipient_principal_id;
    PERFORM hon.hq_contact_record_opt_out(v_user, v_row.channel, p_occurred_at);
  END IF;
  outcome := 'RECORDED'; delivery_status := v_row.status::text; RETURN NEXT;
END $$;

-- 0712 opens and clicks, now also for lead blast emails.
CREATE OR REPLACE FUNCTION hon.record_hq_blast_engagement(p_provider text, p_provider_event_id text, p_provider_message_id text, p_hon_delivery_id uuid,
  p_kind text, p_occurred_at timestamptz) RETURNS TABLE (outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
#variable_conflict use_column
DECLARE v_delivery uuid; v_blast uuid;
BEGIN
  IF p_provider IS NULL OR p_provider NOT IN ('FAKE','SENDGRID') OR p_kind NOT IN ('OPENED','CLICKED') OR p_hon_delivery_id IS NULL
    OR p_provider_event_id IS NULL OR p_provider_event_id !~ '^[A-Za-z0-9._:@<>+=-]{1,200}$'
    OR p_provider_message_id IS NULL OR p_provider_message_id !~ '^[A-Za-z0-9._:@<>+=-]{1,200}$'
    OR p_occurred_at IS NULL OR p_occurred_at > now() + interval '10 minutes' OR p_occurred_at < now() - interval '90 days' THEN
    RAISE EXCEPTION 'HQ blast engagement is invalid.' USING ERRCODE = '22023';
  END IF;
  SELECT d.id, m.blast_id INTO v_delivery, v_blast FROM hon.hq_message_deliveries d JOIN hon.hq_messages m ON m.id = d.message_id
  WHERE d.id = p_hon_delivery_id AND d.provider = p_provider AND d.provider_message_id = p_provider_message_id
    AND d.channel = 'EMAIL' AND m.blast_id IS NOT NULL AND d.status IN ('ACCEPTED','DELIVERED');
  IF v_delivery IS NULL THEN
    -- 0722: a lead blast email.
    SELECT d.id, d.blast_id INTO v_delivery, v_blast FROM hon.hq_prospect_deliveries d
    WHERE d.id = p_hon_delivery_id AND d.provider = p_provider AND d.provider_message_id = p_provider_message_id
      AND d.channel = 'EMAIL' AND d.status IN ('ACCEPTED','DELIVERED');
    IF v_delivery IS NULL THEN outcome := 'IGNORED'; RETURN NEXT; RETURN; END IF;
    INSERT INTO hon.hq_blast_lead_engagements (delivery_id, blast_id, kind, provider_event_id, first_at)
    VALUES (v_delivery, v_blast, p_kind, p_provider_event_id, p_occurred_at) ON CONFLICT (delivery_id, kind) DO NOTHING;
    outcome := CASE WHEN FOUND THEN 'RECORDED' ELSE 'REPLAYED' END;
    RETURN NEXT; RETURN;
  END IF;
  INSERT INTO hon.hq_blast_engagements (delivery_id, blast_id, kind, provider_event_id, first_at)
  VALUES (v_delivery, v_blast, p_kind, p_provider_event_id, p_occurred_at) ON CONFLICT (delivery_id, kind) DO NOTHING;
  outcome := CASE WHEN FOUND THEN 'RECORDED' ELSE 'REPLAYED' END;
  RETURN NEXT;
END $$;

-- 0698 inbound texts, now also STOP/START for leads (HL5).
CREATE OR REPLACE FUNCTION hon.record_hq_inbound_text(p_provider text, p_event_id text, p_from text, p_to_service text, p_body text, p_received_at timestamptz)
RETURNS TABLE (outcome text, reply text, replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
#variable_conflict use_column
DECLARE v_lead hon.hq_prospects%ROWTYPE; v_lead_changed boolean; prior hon.hq_inbound_texts%ROWTYPE; v_reply_message uuid; v_reply_principal uuid; v_reply hon.hq_messages%ROWTYPE; v_word text; v_kind text; v_out text; v_user uuid; r hon.hq_contact_phones%ROWTYPE; v_match hon.hq_contact_phones%ROWTYPE;
  v_tried integer := 0; at timestamptz := clock_timestamp(); v_when timestamptz;
BEGIN
  IF p_provider NOT IN ('FAKE','TWILIO') OR p_event_id IS NULL OR length(p_event_id) NOT BETWEEN 1 AND 200 OR p_received_at IS NULL
    OR p_body IS NULL OR length(p_body) > 1600 OR p_from IS NULL OR p_to_service IS NULL THEN
    RAISE EXCEPTION 'HQ inbound text is not valid.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hq-inbound:' || p_provider || ':' || p_event_id, 0));
  -- When the person sent it (never later than now): a code sent in time still counts if the webhook is late, and an
  -- older STOP/START never overwrites a newer choice.
  v_when := least(p_received_at, at);
  SELECT * INTO prior FROM hon.hq_inbound_texts WHERE provider = p_provider AND provider_event_id = p_event_id;
  IF FOUND THEN
    outcome := prior.outcome; replayed := true; reply := hon.hq_inbound_reply(prior.outcome);
    RETURN NEXT; RETURN;
  END IF;
  v_word := upper(regexp_replace(btrim(p_body), '\s+', ' ', 'g'));
  v_kind := CASE WHEN v_word IN ('STOP','STOPALL','UNSUBSCRIBE','CANCEL','END','QUIT','OPTOUT','REVOKE') THEN 'STOP'
    WHEN v_word IN ('START','YES','UNSTOP','OPTIN') THEN 'START' WHEN v_word IN ('HELP','INFO') THEN 'HELP'
    WHEN v_word ~ '^(HON )?[0-9]{6}$' THEN 'CODE' ELSE 'OTHER' END;
  IF NOT EXISTS (SELECT 1 FROM hon.hq_communication_senders s WHERE s.channel = 'SMS' AND s.status = 'ACTIVE' AND s.sms_service_sid = p_to_service) THEN
    v_out := 'NOT_HQ';
  ELSIF v_kind = 'HELP' THEN
    v_out := 'HELP';
  ELSE
    -- One inbound text per phone at a time, so two codes for the same number can never both confirm.
    PERFORM pg_advisory_xact_lock(hashtextextended('hq-contact-phone:' || p_from, 0));
  END IF;
  IF v_out IS NOT NULL THEN
    NULL;
  ELSIF v_kind IN ('STOP','START') THEN
    -- 0722: the same STOP or START from a lead's phone is that lead's own answer for this number (HL5): STOP ends both
    -- kinds of texts, START turns marketing texts back on. A number that is also an owner's keeps the owner's outcome.
    SELECT * INTO v_lead FROM hon.hq_prospects p WHERE p.phone_e164 = p_from FOR UPDATE;
    IF v_lead.id IS NOT NULL THEN
      IF v_kind = 'STOP' THEN
        v_lead_changed := hon.hq_prospect_recipient_consent(v_lead.id, 'SMS', 'MARKETING', 'OPTED_OUT', p_from, v_when);
        v_lead_changed := hon.hq_prospect_recipient_consent(v_lead.id, 'SMS', 'SERVICE', 'OPTED_OUT', p_from, v_when) OR v_lead_changed;
      ELSE
        v_lead_changed := hon.hq_prospect_recipient_consent(v_lead.id, 'SMS', 'MARKETING', 'OPTED_IN', p_from, v_when);
      END IF;
    END IF;
    SELECT ph.user_id INTO v_user FROM hon.hq_contact_phones ph WHERE ph.phone_e164 = p_from AND ph.status = 'CONFIRMED' FOR UPDATE;
    IF v_user IS NULL AND v_lead.id IS NOT NULL THEN v_out := CASE WHEN v_kind = 'STOP' THEN 'OPTED_OUT' ELSE 'OPTED_IN' END;
    ELSIF v_user IS NULL THEN v_out := 'NO_MATCH';
    ELSIF EXISTS (SELECT 1 FROM hon.hq_contact_preferences c WHERE c.user_id = v_user AND c.channel = 'SMS' AND c.captured_at > v_when) THEN
      v_out := 'IGNORED';  -- sent before the person's latest choice (a late or retried webhook): it changes nothing
    ELSE
      PERFORM hon.hq_contact_set_preference(v_user, CASE WHEN v_kind = 'STOP' THEN 'OPTED_OUT' ELSE 'OPTED_IN' END, 'RECIPIENT', v_when);
      UPDATE hon.hq_contact_phones SET updated_at = at, version = version + 1 WHERE user_id = v_user;
      v_out := CASE WHEN v_kind = 'STOP' THEN 'OPTED_OUT' ELSE 'OPTED_IN' END;
    END IF;
  ELSIF v_kind = 'CODE' THEN
    -- Every unexpired pending row for this number is tried, so someone else adding the same number cannot block the
    -- person who holds the phone. One try is counted per text, on each row it was tried against.
    FOR r IN SELECT * FROM hon.hq_contact_phones ph WHERE ph.phone_e164 = p_from AND ph.status = 'PENDING' AND ph.code_expires_at > v_when
        AND ph.wrong_codes < 5 ORDER BY ph.user_id FOR UPDATE LOOP
      v_tried := v_tried + 1;
      IF r.code_hash = sha256(r.code_salt || convert_to(right(v_word, 6), 'UTF8')) THEN v_match := r; EXIT; END IF;
    END LOOP;
    IF v_tried = 0 THEN v_out := 'NO_MATCH';
    ELSIF v_match.user_id IS NULL THEN
      UPDATE hon.hq_contact_phones SET wrong_codes = wrong_codes + 1, updated_at = at, version = version + 1
      WHERE phone_e164 = p_from AND status = 'PENDING' AND code_expires_at > v_when AND wrong_codes < 5;
      v_out := 'CODE_WRONG'; v_user := CASE WHEN v_tried = 1 THEN r.user_id END;
    ELSIF EXISTS (SELECT 1 FROM hon.hq_contact_phones x WHERE x.phone_e164 = p_from AND x.status = 'CONFIRMED' AND x.user_id <> v_match.user_id) THEN
      v_out := 'PHONE_IN_USE'; v_user := v_match.user_id;
    ELSE
      UPDATE hon.hq_contact_phones SET status = 'CONFIRMED', code_salt = NULL, code_hash = NULL, code_expires_at = NULL, wrong_codes = 0,
        confirmed_at = at, confirmed_event = p_provider || ':' || p_event_id, updated_at = at, version = version + 1 WHERE user_id = v_match.user_id;
      -- Texting the code is the person's own request for HQ texts.
      PERFORM hon.hq_contact_set_preference(v_match.user_id, 'OPTED_IN', 'RECIPIENT', v_when);
      v_out := 'CONFIRMED'; v_user := v_match.user_id;
    END IF;
  ELSIF v_kind = 'OTHER' AND btrim(p_body) <> '' THEN
    -- 0698: an ordinary reply from a confirmed owner phone joins the conversation of the newest HQ text that person was
    -- sent in the 30 days before it, while they still own that school. Anything else changes nothing.
    SELECT ph.user_id INTO v_user FROM hon.hq_contact_phones ph WHERE ph.phone_e164 = p_from AND ph.status = 'CONFIRMED';
    IF v_user IS NULL THEN v_out := 'NO_MATCH';
    ELSE
      SELECT d.message_id, d.recipient_principal_id INTO v_reply_message, v_reply_principal
      FROM hon.hq_message_deliveries d JOIN hon.principals p ON p.id = d.recipient_principal_id
      WHERE p.user_id = v_user AND d.channel = 'SMS' AND d.status IN ('ACCEPTED','DELIVERED')
        AND d.accepted_at IS NOT NULL AND d.accepted_at <= v_when AND d.accepted_at > v_when - interval '30 days'
      ORDER BY d.accepted_at DESC, d.id DESC LIMIT 1;
      IF v_reply_message IS NOT NULL THEN SELECT * INTO v_reply FROM hon.hq_messages WHERE id = v_reply_message; END IF;
      IF v_reply.id IS NULL OR NOT EXISTS (SELECT 1 FROM hon.hq_message_owner_recipients(v_reply.school_id) o WHERE o.principal_id = v_reply_principal) THEN
        v_out := 'IGNORED';
      ELSE
        INSERT INTO hon.hq_inbound_replies (provider, provider_event_id, message_id, organization_id, school_id, from_principal_id, body, received_at, recorded_at)
        VALUES (p_provider, p_event_id, v_reply.id, v_reply.organization_id, v_reply.school_id, v_reply_principal, btrim(p_body), v_when, at);
        v_out := 'REPLY_RECORDED';
      END IF;
    END IF;
  ELSE
    v_out := 'IGNORED';
  END IF;
  INSERT INTO hon.hq_inbound_texts VALUES (p_provider, p_event_id, v_kind, v_out, v_user, p_received_at, at);
  outcome := v_out; replayed := false; reply := hon.hq_inbound_reply(v_out);
  RETURN NEXT;
END $$;

-- ---------- privileges ----------
DO $$ DECLARE r text; t text; f text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_outbox_worker') LOOP
    FOREACH t IN ARRAY ARRAY['hq_prospect_deliveries','hq_prospect_delivery_events','hq_prospect_delivery_transitions','hq_blast_leads',
        'hq_blast_lead_engagements'] LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['guard_hq_prospect_delivery()','hq_prospect_delivery_evidence(hon.hq_prospect_deliveries,text,text)',
    'hq_prospect_recipient_consent(uuid,text,text,text,text,timestamptz)','hq_blast_lead_resolve(jsonb,text)','hq_blast_lead_first_name(text)',
    'hq_lead_text_zone(text)','hq_lead_text_wake(text,timestamptz)',
    'hq_blast_queue_leads(hon.hq_blasts,uuid,timestamptz,text,timestamptz)','reconcile_expired_hq_prospect_leases(integer)',
    'claim_hq_prospect_deliveries(text[],integer,integer)','record_hq_prospect_send_result(uuid,uuid,text,text,text,text,integer,text,text,integer)',
    'hq_prospect_provider_event(text,text,text,uuid,text,timestamptz,bigint)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_outbox_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.claim_hq_prospect_deliveries(text[],integer,integer),
      hon.record_hq_prospect_send_result(uuid,uuid,text,text,text,text,integer,text,text,integer) TO hon_communication_worker;
  END IF;
END $$;

COMMIT;
