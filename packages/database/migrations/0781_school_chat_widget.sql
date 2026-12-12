BEGIN;

-- 0781 the chat bubble on a school's own website (ranked backlog #4 part B; docs/architecture/HON_EMBED_CODE.md).
-- 0733 lets a visitor chat from a school's published HON website. Most schools already run their own website, so this adds
-- one chat bubble per school that the school turns on in HON and puts on any website with one line of code (embed.js).
-- Its public code (48 hex) names the school's bubble the way a site address names a HON website; the chats are the same
-- 0733 sessions and 0364 conversations (channel WEB_CHAT, same limits, same token model), so they land in the Texts inbox
-- and staff reply the same way. The switch is the bubble's own on/off, with the 0361 rule that the organization and
-- school are ACTIVE and entitled, re-checked on every public call and every staff reply. "Make a new code" replaces the
-- code at once: the old line stops working.

DO $$ BEGIN
  IF to_regclass('hon.school_web_chat_sessions') IS NULL
    OR to_regprocedure('hon.school_web_chat_record(hon.school_web_chat_sessions,text,text,boolean)') IS NULL
    OR to_regprocedure('hon.require_conversation_actor(text,boolean)') IS NULL
    OR to_regprocedure('public.gen_random_bytes(integer)') IS NULL THEN
    RAISE EXCEPTION 'Apply migrations 0364 and 0733 first';
  END IF;
END $$;

-- 1. One chat bubble per school.
CREATE TABLE hon.school_chat_widgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL UNIQUE,
  public_key text NOT NULL UNIQUE CHECK (public_key ~ '^[0-9a-f]{48}$'),
  enabled boolean NOT NULL,
  heading text NOT NULL CHECK (length(heading)<=80 AND btrim(heading)=heading AND heading !~ '[[:cntrl:]]'),
  greeting text NOT NULL CHECK (length(greeting)<=300 AND btrim(greeting)=greeting AND greeting !~ '[[:cntrl:]]'),
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id,organization_id,school_id),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id)
);
ALTER TABLE hon.school_chat_widgets ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.school_chat_widgets FORCE ROW LEVEL SECURITY;
CREATE FUNCTION hon.guard_school_chat_widget() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'A chat bubble is never removed; turn it off' USING ERRCODE='55000'; END IF;
  IF (NEW.id,NEW.organization_id,NEW.school_id,NEW.created_at) IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.created_at)
    OR NEW.version<>OLD.version+1 THEN
    RAISE EXCEPTION 'A chat bubble keeps its school and moves one version at a time' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER school_chat_widgets_guard BEFORE UPDATE OR DELETE ON hon.school_chat_widgets
  FOR EACH ROW EXECUTE FUNCTION hon.guard_school_chat_widget();
CREATE TRIGGER school_chat_widgets_no_truncate BEFORE TRUNCATE ON hon.school_chat_widgets
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_school_chat_widget();

-- 2. A chat starts either on a HON website (0733) or on the school's bubble, never both. The 0733 session guard already
--    keeps every column but the two times fixed, so widget_id never changes either.
ALTER TABLE hon.school_web_chat_sessions ALTER COLUMN website_id DROP NOT NULL;
ALTER TABLE hon.school_web_chat_sessions ADD COLUMN widget_id uuid;
ALTER TABLE hon.school_web_chat_sessions
  ADD CONSTRAINT school_web_chat_sessions_widget_fk FOREIGN KEY (widget_id,organization_id,school_id)
    REFERENCES hon.school_chat_widgets(id,organization_id,school_id) ON DELETE RESTRICT,
  ADD CONSTRAINT school_web_chat_sessions_one_place CHECK (num_nonnulls(website_id,widget_id)=1);
CREATE INDEX school_web_chat_sessions_widget ON hon.school_web_chat_sessions(widget_id) WHERE widget_id IS NOT NULL;

-- 3. The switch: the bubble is on, and its organization and school are ACTIVE and entitled (the 0361 published-site rule).
CREATE FUNCTION hon.school_chat_widget_live(p_widget uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT EXISTS(SELECT 1 FROM hon.school_chat_widgets g
    JOIN hon.organizations o ON o.id=g.organization_id AND o.status='ACTIVE'
    JOIN hon.schools s ON s.id=g.school_id AND s.organization_id=g.organization_id AND s.status='ACTIVE'
    WHERE g.id=p_widget AND g.enabled
      AND EXISTS(SELECT 1 FROM hon.organization_entitlements e WHERE e.organization_id=g.organization_id AND e.tier IN ('ESSENTIAL','CORE','COMPLETE')
        AND e.status='ACTIVE' AND e.effective_from<=clock_timestamp() AND (e.effective_until IS NULL OR e.effective_until>clock_timestamp())))
$$;
-- Whether a chat may still take messages and replies, wherever it started.
CREATE FUNCTION hon.school_chat_session_live(s hon.school_web_chat_sessions) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT CASE WHEN s.website_id IS NOT NULL THEN hon.school_web_chat_live(s.website_id)
    WHEN s.widget_id IS NOT NULL THEN hon.school_chat_widget_live(s.widget_id) ELSE false END
$$;

-- The live session of this bubble for this token, locked; NULL when unknown or 30 days past the visitor's last message.
CREATE FUNCTION hon.school_chat_widget_session_for(p_widget uuid, p_token_hash bytea) RETURNS hon.school_web_chat_sessions
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE s hon.school_web_chat_sessions;
BEGIN
  SELECT * INTO s FROM hon.school_web_chat_sessions x WHERE x.token_hash=p_token_hash AND x.widget_id=p_widget FOR UPDATE;
  IF s.id IS NULL OR s.last_visitor_at<clock_timestamp()-interval '30 days' THEN RETURN NULL; END IF;
  RETURN s;
END $$;

CREATE FUNCTION hon.school_chat_widget_key_ok(p_key text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT p_key IS NOT NULL AND p_key ~ '^[0-9a-f]{48}$' $$;

-- 4. Public entry points (runtime only, no tenant settings), the 0733 results and limits.

-- What the bubble shows before a chat starts: the school's name, heading and greeting. UNAVAILABLE when off or unknown.
CREATE FUNCTION hon.read_chat_widget_face(p_key text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE g hon.school_chat_widgets;
BEGIN
  IF NOT hon.school_chat_widget_key_ok(p_key) THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  SELECT * INTO g FROM hon.school_chat_widgets x WHERE x.public_key=p_key;
  IF g.id IS NULL OR NOT hon.school_chat_widget_live(g.id) THEN RETURN jsonb_build_object('result','UNAVAILABLE'); END IF;
  RETURN jsonb_build_object('result','OK','schoolName',(SELECT s.name FROM hon.schools s WHERE s.id=g.school_id),'heading',g.heading,'greeting',g.greeting);
END $$;

-- Start: p exactly {name, message, clientMessageId} plus email and/or mobile. p_token_hash = sha256 of the API's token.
CREATE FUNCTION hon.start_chat_widget_chat(p_key text, p jsonb, p_token_hash bytea) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE g hon.school_chat_widgets; v_name text; v_email text; v_phone text; v_body text; v_session uuid:=gen_random_uuid();
  c hon.school_conversations; s hon.school_web_chat_sessions;
BEGIN
  v_body:=hon.school_web_chat_text(p->'message');
  v_name:=CASE WHEN jsonb_typeof(p->'name')='string' THEN btrim(p->>'name') END;
  v_email:=CASE WHEN jsonb_typeof(p->'email')='string' THEN lower(btrim(p->>'email')) END;
  v_phone:=CASE WHEN jsonb_typeof(p->'mobile')='string' THEN btrim(p->>'mobile') END;
  IF NOT hon.school_chat_widget_key_ok(p_key) OR p_token_hash IS NULL OR length(p_token_hash)<>32
    OR NOT hon.conversation_input_ok(p,ARRAY['name','message','clientMessageId'],ARRAY['email','mobile'])
    OR NOT hon.conversation_uuid_ok(p->'clientMessageId')
    OR v_body IS NULL OR length(v_body)>1000
    OR v_name IS NULL OR length(v_name) NOT BETWEEN 1 AND 80 OR v_name ~ '[[:cntrl:]]'
    OR (p ? 'email' AND (v_email IS NULL OR length(v_email)>254 OR v_email !~ '^[^@[:space:][:cntrl:]]{1,64}@[^@[:space:][:cntrl:]]+\.[a-z]{2,}$'))
    OR (p ? 'mobile' AND (v_phone IS NULL OR v_phone !~ '^\+[1-9][0-9]{7,14}$'))
    OR (v_email IS NULL AND v_phone IS NULL) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023';
  END IF;
  SELECT * INTO g FROM hon.school_chat_widgets x WHERE x.public_key=p_key;
  IF g.id IS NULL OR NOT hon.school_chat_widget_live(g.id) THEN RETURN jsonb_build_object('result','UNAVAILABLE'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.school_conversations:'||g.school_id::text,0));
  -- The 0733 limits count every website chat of the school, wherever it started.
  IF (SELECT count(*) FROM hon.school_web_chat_sessions x WHERE x.school_id=g.school_id AND x.created_at>clock_timestamp()-interval '1 hour')>=30
    OR (SELECT count(*) FROM hon.school_web_chat_sessions x WHERE x.school_id=g.school_id AND x.created_at>clock_timestamp()-interval '1 hour'
      AND (x.visitor_email=v_email OR x.visitor_phone=v_phone))>=3
    OR (SELECT count(*) FROM hon.school_conversation_messages x WHERE x.school_id=g.school_id AND x.direction='INBOUND'
      AND x.created_at>clock_timestamp()-interval '1 hour')>=300 THEN
    RETURN jsonb_build_object('result','RATE_LIMITED');
  END IF;
  -- No automatic link (0733): the visitor's email and mobile are typed and unverified.
  INSERT INTO hon.school_conversations(organization_id,school_id,channel,contact_address,last_message_at)
    VALUES(g.organization_id,g.school_id,'WEB_CHAT','web:'||v_session::text,clock_timestamp()) RETURNING * INTO c;
  INSERT INTO hon.school_web_chat_sessions(id,organization_id,school_id,widget_id,conversation_id,token_hash,visitor_name,visitor_email,visitor_phone,last_visitor_at)
    VALUES(v_session,g.organization_id,g.school_id,g.id,c.id,p_token_hash,v_name,v_email,v_phone,clock_timestamp()) RETURNING * INTO s;
  PERFORM hon.school_web_chat_record(s,v_body,'WC'||md5(v_session::text||':'||(p->>'clientMessageId')),true);
  SELECT * INTO s FROM hon.school_web_chat_sessions x WHERE x.id=v_session;
  RETURN hon.school_web_chat_view(s)||jsonb_build_object('result','STARTED');
END $$;

-- Send: p exactly {message, clientMessageId}. A repeated client id is REPLAYED (nothing new stored).
CREATE FUNCTION hon.send_chat_widget_chat(p_key text, p_token_hash bytea, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE g hon.school_chat_widgets; s hon.school_web_chat_sessions; v_body text; v_id text;
BEGIN
  v_body:=hon.school_web_chat_text(p->'message');
  IF NOT hon.school_chat_widget_key_ok(p_key) OR p_token_hash IS NULL OR length(p_token_hash)<>32
    OR NOT hon.conversation_input_ok(p,ARRAY['message','clientMessageId'],ARRAY[]::text[]) OR NOT hon.conversation_uuid_ok(p->'clientMessageId')
    OR v_body IS NULL OR length(v_body)>1000 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023';
  END IF;
  SELECT * INTO g FROM hon.school_chat_widgets x WHERE x.public_key=p_key;
  IF g.id IS NULL OR NOT hon.school_chat_widget_live(g.id) THEN RETURN jsonb_build_object('result','UNAVAILABLE'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.school_conversations:'||g.school_id::text,0));
  s:=hon.school_chat_widget_session_for(g.id,p_token_hash);
  IF s.id IS NULL THEN RETURN jsonb_build_object('result','GONE'); END IF;
  v_id:='WC'||md5(s.id::text||':'||(p->>'clientMessageId'));
  IF EXISTS(SELECT 1 FROM hon.school_conversation_messages x WHERE x.provider_message_id=v_id) THEN
    RETURN hon.school_web_chat_view(s)||jsonb_build_object('result','REPLAYED');
  END IF;
  IF (SELECT count(*) FROM hon.school_conversation_messages x WHERE x.school_id=g.school_id AND x.direction='INBOUND'
      AND x.created_at>clock_timestamp()-interval '1 hour')>=300
    OR (SELECT count(*) FROM hon.school_conversation_messages x WHERE x.conversation_id=s.conversation_id AND x.direction='INBOUND'
      AND x.created_at>clock_timestamp()-interval '1 hour')>=30
    OR (SELECT count(*) FROM hon.school_conversation_messages x WHERE x.conversation_id=s.conversation_id AND x.direction='INBOUND'
      AND x.created_at>clock_timestamp()-interval '1 minute')>=8 THEN
    RETURN jsonb_build_object('result','RATE_LIMITED');
  END IF;
  PERFORM hon.school_web_chat_record(s,v_body,v_id,false);
  SELECT * INTO s FROM hon.school_web_chat_sessions x WHERE x.id=s.id;
  RETURN hon.school_web_chat_view(s)||jsonb_build_object('result','RECORDED');
END $$;

-- Read: the visitor's own chat. Marks school replies up to now as seen when there are new ones (0733).
CREATE FUNCTION hon.read_chat_widget_chat(p_key text, p_token_hash bytea) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE g hon.school_chat_widgets; s hon.school_web_chat_sessions; v_last timestamptz;
BEGIN
  IF NOT hon.school_chat_widget_key_ok(p_key) OR p_token_hash IS NULL OR length(p_token_hash)<>32 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023';
  END IF;
  SELECT * INTO g FROM hon.school_chat_widgets x WHERE x.public_key=p_key;
  IF g.id IS NULL OR NOT hon.school_chat_widget_live(g.id) THEN RETURN jsonb_build_object('result','UNAVAILABLE'); END IF;
  s:=hon.school_chat_widget_session_for(g.id,p_token_hash);
  IF s.id IS NULL THEN RETURN jsonb_build_object('result','GONE'); END IF;
  SELECT max(m.occurred_at) INTO v_last FROM hon.school_conversation_messages m WHERE m.conversation_id=s.conversation_id AND m.direction='OUTBOUND';
  IF v_last IS NOT NULL AND (s.visitor_read_at IS NULL OR s.visitor_read_at<v_last) THEN
    UPDATE hon.school_web_chat_sessions x SET visitor_read_at=v_last WHERE x.id=s.id RETURNING * INTO s;
  END IF;
  RETURN hon.school_web_chat_view(s);
END $$;

-- 5. Staff settings (Texts). Reading needs conversation.read; changing needs conversation.manage.
CREATE FUNCTION hon.school_chat_widget_settings_view(p_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object(
    'enabled',coalesce(g.enabled,false),'heading',coalesce(g.heading,''),'greeting',coalesce(g.greeting,''),
    'publicKey',g.public_key,'version',coalesce(g.version,0),
    'live',coalesce(hon.school_chat_widget_live(g.id),false),
    'canManage',hon.conversation_staff_has(p_actor,hon.current_organization_id(),hon.current_school_id(),'conversation.manage'))
  FROM (SELECT 1) one LEFT JOIN hon.school_chat_widgets g ON g.organization_id=hon.current_organization_id() AND g.school_id=hon.current_school_id()
$$;

CREATE FUNCTION hon.read_school_chat_widget(subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN RETURN hon.school_chat_widget_settings_view(hon.require_conversation_actor(subject,false)); END $$;
COMMENT ON FUNCTION hon.read_school_chat_widget(text) IS
'Staff with conversation.read at the session school: the school''s chat bubble for its own website (on/off, heading, greeting, the public code to paste) and whether they may change it.';

-- p exactly {enabled, heading, greeting, newCode, expectedVersion}. The first save makes the bubble and its code (version 0
-- expected); newCode true replaces the code. Idempotent per person and key; audited with ids and switches only.
CREATE FUNCTION hon.set_school_chat_widget(subject text, p jsonb, key text, request uuid, correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; reserved boolean;
  prior hon.idempotency_records%ROWTYPE; g hon.school_chat_widgets; v_heading text; v_greeting text; before jsonb; result jsonb;
BEGIN
  v_heading:=CASE WHEN jsonb_typeof(p->'heading')='string' THEN btrim(p->>'heading') END;
  v_greeting:=CASE WHEN jsonb_typeof(p->'greeting')='string' THEN btrim(p->>'greeting') END;
  IF p IS NULL OR jsonb_typeof(p)<>'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['enabled','expectedVersion','greeting','heading','newCode']
    OR jsonb_typeof(p->'enabled')<>'boolean' OR jsonb_typeof(p->'newCode')<>'boolean'
    OR jsonb_typeof(p->'expectedVersion')<>'number' OR (p->>'expectedVersion') !~ '^(0|[1-9][0-9]{0,8})$'
    OR v_heading IS NULL OR length(v_heading)>80 OR v_heading ~ '[[:cntrl:]]'
    OR v_greeting IS NULL OR length(v_greeting)>300 OR v_greeting ~ '[[:cntrl:]]'
    OR key IS NULL OR length(key) NOT BETWEEN 1 AND 200 OR btrim(key)<>key OR key ~ '[[:cntrl:]]'
    OR request IS NULL OR correlation IS NULL OR request::text IS DISTINCT FROM current_setting('app.hon_request_id',true) THEN
    RAISE EXCEPTION 'CHAT_WIDGET_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.require_conversation_actor(subject,true);
  fp:=encode(sha256(convert_to('chat-widget:'||p::text,'UTF8')),'hex');
  INSERT INTO hon.idempotency_records(organization_id,school_id,principal_id,idempotency_key,request_fingerprint,status,expires_at)
    VALUES(org,school,actor,key,fp,'IN_PROGRESS',clock_timestamp()+interval '24 hours')
    ON CONFLICT(organization_id,school_id,principal_id,idempotency_key) DO NOTHING RETURNING true INTO reserved;
  IF NOT coalesce(reserved,false) THEN
    SELECT * INTO prior FROM hon.idempotency_records WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'IDEMPOTENCY_IN_PROGRESS' USING ERRCODE='40001'; END IF;
    IF prior.request_fingerprint<>fp THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE='23505'; END IF;
    IF prior.status<>'COMPLETED' OR jsonb_typeof(prior.response_body) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'IDEMPOTENCY_IN_PROGRESS' USING ERRCODE='40001'; END IF;
    RETURN jsonb_build_object('record',hon.school_chat_widget_settings_view(actor),'replayed',true);
  END IF;
  SELECT * INTO g FROM hon.school_chat_widgets x WHERE x.organization_id=org AND x.school_id=school FOR UPDATE;
  IF coalesce(g.version,0)<>(p->>'expectedVersion')::integer THEN RAISE EXCEPTION 'CHAT_WIDGET_STALE' USING ERRCODE='40001'; END IF;
  before:=CASE WHEN g.id IS NULL THEN NULL ELSE jsonb_build_object('enabled',g.enabled,'version',g.version) END;
  IF g.id IS NULL THEN
    INSERT INTO hon.school_chat_widgets(organization_id,school_id,public_key,enabled,heading,greeting)
      VALUES(org,school,encode(public.gen_random_bytes(24),'hex'),(p->>'enabled')::boolean,v_heading,v_greeting) RETURNING * INTO g;
  ELSE
    UPDATE hon.school_chat_widgets x SET enabled=(p->>'enabled')::boolean,heading=v_heading,greeting=v_greeting,
      public_key=CASE WHEN (p->>'newCode')::boolean THEN encode(public.gen_random_bytes(24),'hex') ELSE x.public_key END,
      version=x.version+1,updated_at=clock_timestamp() WHERE x.id=g.id RETURNING * INTO g;
  END IF;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','conversation.chat_widget.set','SCHOOL_CHAT_WIDGET',g.id,before,
      jsonb_build_object('enabled',g.enabled,'newCode',(p->>'newCode')::boolean OR before IS NULL,'version',g.version),'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'conversation.chat_widget.set',1,'SCHOOL_CHAT_WIDGET',g.id,g.version,correlation,request,
      jsonb_build_object('enabled',g.enabled,'internalOnly',true));
  result:=jsonb_build_object('record',hon.school_chat_widget_settings_view(actor));
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key;
  IF hon.require_conversation_actor(subject,true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'CONVERSATION_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result||jsonb_build_object('replayed',false);
END $$;
COMMENT ON FUNCTION hon.set_school_chat_widget(text,jsonb,text,uuid,uuid) IS
'Staff with conversation.manage at the session school: turn the chat bubble for the school''s own website on or off, set its heading and greeting, or replace its code. Idempotent, audited.';

-- 6. Staff reply and contact panel (0733 versions): a chat from the bubble is on while the bubble is on.

CREATE OR REPLACE FUNCTION hon.conversation_contact_json(c hon.school_conversations) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object(
    'person',(SELECT jsonb_build_object('personId',p.id,'givenName',p.given_name,'familyName',p.family_name,'phone',p.phone_e164,'email',p.email::text,
      'smsConsent',coalesce((SELECT k.status::text FROM hon.communication_consents k WHERE k.person_id=p.id AND k.channel='SMS'),'NONE'))
      FROM hon.people p WHERE p.id=c.person_id),
    'lead',(SELECT jsonb_build_object('leadId',l.id,'status',l.status::text,'pipeline',pl.name,'stage',st.name,'source',l.source_code,'createdAt',hon.conversation_time(l.created_at))
      FROM hon.crm_leads l JOIN hon.crm_pipelines pl ON pl.id=l.pipeline_id JOIN hon.crm_pipeline_stages st ON st.id=l.pipeline_stage_id WHERE l.id=c.lead_id),
    'nextAppointment',(SELECT jsonb_build_object('appointmentId',a.id,'type',a.appointment_type::text,'startsAt',hon.conversation_time(a.starts_at))
      FROM hon.crm_appointments a WHERE a.crm_lead_id=c.lead_id AND a.status='SCHEDULED' AND a.starts_at>clock_timestamp() ORDER BY a.starts_at LIMIT 1),
    'peopleWithNumber',(SELECT count(*) FROM hon.people p WHERE p.organization_id=c.organization_id AND p.school_id=c.school_id
      AND c.channel='SMS' AND p.phone_e164=c.contact_address),
    'schoolCanText',EXISTS(SELECT 1 FROM hon.school_text_senders s WHERE s.school_id=c.school_id AND s.status='ACTIVE'))
  ||coalesce((SELECT jsonb_build_object('visitor',jsonb_build_object('name',w.visitor_name,'email',w.visitor_email,'phone',w.visitor_phone,
      'chatOn',CASE WHEN w.website_id IS NOT NULL THEN EXISTS(SELECT 1 FROM hon.school_websites x JOIN hon.school_website_versions v ON v.website_id=x.id AND v.version=x.published_version,
        jsonb_array_elements(v.document->'pages') pg, jsonb_array_elements(pg->'sections') sec WHERE x.id=w.website_id AND x.status='PUBLISHED' AND sec->>'type'='CHAT')
        ELSE EXISTS(SELECT 1 FROM hon.school_chat_widgets g WHERE g.id=w.widget_id AND g.enabled) END,
      'lastVisitorAt',hon.conversation_time(date_trunc('milliseconds',w.last_visitor_at)),
      'possibleMatch',hon.school_web_chat_possible_match(c,w)))
    FROM hon.school_web_chat_sessions w WHERE w.conversation_id=c.id AND c.channel='WEB_CHAT'),'{}'::jsonb)
$$;

CREATE OR REPLACE FUNCTION hon.reply_school_conversation(subject text, p jsonb, key text, request uuid, correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; prior jsonb; c hon.school_conversations; before jsonb; pe hon.people; cm uuid; m hon.school_conversation_messages; result jsonb;
  ws hon.school_web_chat_sessions;
BEGIN
  IF NOT hon.conversation_input_ok(p,ARRAY['body','conversationId','expectedVersion'],ARRAY[]::text[])
    OR jsonb_typeof(p->'body') IS DISTINCT FROM 'string' OR NOT hon.conversation_body_ok(p->>'body')
    OR NOT hon.membership_command_args_ok(subject,key,request,correlation) OR key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  actor:=hon.require_conversation_actor(subject,true);
  prior:=hon.conversation_command_begin(actor,key,encode(sha256(convert_to('conversation.reply:'||(p->>'conversationId')||':'||(p->>'expectedVersion')||':'||(p->>'body'),'UTF8')),'hex'));
  IF prior IS NOT NULL THEN
    IF hon.require_conversation_actor(subject,true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'CONVERSATION_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('receipt',prior,'replayed',true);
  END IF;
  c:=hon.conversation_lock((p->>'conversationId')::uuid,(p->>'expectedVersion')::integer);
  IF c.channel='WEB_CHAT' THEN
    SELECT * INTO ws FROM hon.school_web_chat_sessions x WHERE x.conversation_id=c.id;
    IF ws.id IS NULL OR NOT hon.school_chat_session_live(ws) THEN RAISE EXCEPTION 'CONVERSATION_CHAT_OFF' USING ERRCODE='55000'; END IF;
    IF length(p->>'body')>1000 THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
    before:=jsonb_build_object('unread',c.unread,'version',c.version);
    INSERT INTO hon.school_conversation_messages(conversation_id,organization_id,school_id,direction,author_kind,body,author_principal_id,occurred_at)
      VALUES(c.id,c.organization_id,c.school_id,'OUTBOUND','STAFF',p->>'body',actor,clock_timestamp()) RETURNING * INTO m;
    UPDATE hon.school_conversations x SET unread=0,last_message_at=greatest(x.last_message_at,m.occurred_at),version=x.version+1,updated_at=clock_timestamp()
      WHERE x.id=c.id RETURNING * INTO c;
    result:=jsonb_build_object('conversation',hon.conversation_row_json(c),'message',hon.conversation_message_json(m));
    PERFORM hon.conversation_command_finish(actor,key,c,'conversation.reply',before,
      jsonb_build_object('messageId',m.id,'channel','WEB_CHAT'),'conversation.reply.posted',result,request,correlation);
    IF hon.require_conversation_actor(subject,true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'CONVERSATION_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('receipt',result,'replayed',false);
  END IF;
  IF c.channel<>'SMS' THEN RAISE EXCEPTION 'CONVERSATION_CHANNEL_UNSUPPORTED' USING ERRCODE='55000'; END IF;
  IF c.person_id IS NULL THEN RAISE EXCEPTION 'CONVERSATION_NOT_LINKED' USING ERRCODE='55000'; END IF;
  SELECT * INTO pe FROM hon.people x WHERE x.id=c.person_id FOR SHARE;
  IF pe.phone_e164 IS DISTINCT FROM c.contact_address THEN RAISE EXCEPTION 'CONVERSATION_ADDRESS_MISMATCH' USING ERRCODE='55000'; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.school_text_senders s WHERE s.school_id=c.school_id AND s.status='ACTIVE') THEN
    RAISE EXCEPTION 'CONVERSATION_NO_SENDER' USING ERRCODE='55000'; END IF;
  IF (SELECT k.status::text FROM hon.communication_consents k WHERE k.person_id=pe.id AND k.channel='SMS' FOR SHARE) IS DISTINCT FROM 'OPTED_IN' THEN
    RAISE EXCEPTION 'CONVERSATION_CONSENT_REQUIRED' USING ERRCODE='55000'; END IF;
  before:=jsonb_build_object('unread',c.unread,'version',c.version);
  INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,lifecycle,created_by_principal_id,queued_by_principal_id)
    VALUES(c.organization_id,c.school_id,pe.id,'SMS',p->>'body','QUEUED',actor,actor) RETURNING id INTO cm;
  INSERT INTO hon.school_conversation_messages(conversation_id,organization_id,school_id,direction,author_kind,body,communication_message_id,author_principal_id,occurred_at)
    VALUES(c.id,c.organization_id,c.school_id,'OUTBOUND','STAFF',p->>'body',cm,actor,clock_timestamp()) RETURNING * INTO m;
  UPDATE hon.school_conversations x SET unread=0,last_message_at=greatest(x.last_message_at,m.occurred_at),version=x.version+1,updated_at=clock_timestamp()
    WHERE x.id=c.id RETURNING * INTO c;
  result:=jsonb_build_object('conversation',hon.conversation_row_json(c),'message',hon.conversation_message_json(m));
  PERFORM hon.conversation_command_finish(actor,key,c,'conversation.reply',before,
    jsonb_build_object('messageId',m.id,'communicationMessageId',cm,'personId',pe.id),'conversation.reply.queued',result,request,correlation);
  IF hon.require_conversation_actor(subject,true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'CONVERSATION_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- 7. Custody: deny first; the runtime gets exactly the four public entry points and the two staff settings functions (the
--    replaced 0733 staff functions keep their grants). No client role holds a table privilege.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_chat_widget_face(text)','hon.start_chat_widget_chat(text,jsonb,bytea)','hon.send_chat_widget_chat(text,bytea,jsonb)',
    'hon.read_chat_widget_chat(text,bytea)','hon.read_school_chat_widget(text)','hon.set_school_chat_widget(text,jsonb,text,uuid,uuid)'];
  fns text[]:=ARRAY['hon.guard_school_chat_widget()','hon.school_chat_widget_live(uuid)','hon.school_chat_session_live(hon.school_web_chat_sessions)',
    'hon.school_chat_widget_session_for(uuid,bytea)','hon.school_chat_widget_key_ok(text)','hon.school_chat_widget_settings_view(uuid)']||entry; BEGIN
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  EXECUTE 'REVOKE ALL ON TABLE hon.school_chat_widgets FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_chat_widgets FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

COMMIT;
