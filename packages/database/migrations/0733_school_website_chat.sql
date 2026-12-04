BEGIN;

-- 0733 school website chat bubble (CA4 / WB7; docs/architecture/SCHOOL_WEBSITE_CHAT.md; David, 2026-12-03).
-- A visitor of a school's published HON website starts a chat (first name, an email or a mobile, a message). The chat is a
-- 0364 conversation with channel WEB_CHAT, so it appears in the school's inbox; staff reply through the 0364 reply command
-- and the reply is shown in the visitor's chat panel (no text, no email). The switch is the published website itself:
-- it must hold a CHAT section and be live (the 0361 published-site rule), re-checked on every public call and every reply.
-- A visitor holds a random token (made by the API, stored here only as its SHA-256 hash) that reaches exactly one chat.

DO $$ BEGIN
  IF to_regprocedure('hon.reply_school_conversation(text,jsonb,text,uuid,uuid)') IS NULL
    OR to_regprocedure('hon.read_published_school_website(text)') IS NULL
    OR to_regprocedure('hon.intake_consent_after_lead()') IS NULL THEN
    RAISE EXCEPTION 'Apply migrations 0361, 0364 and 0634 first';
  END IF;
END $$;

-- 1. A web chat message: inbound ids are 'WC' + 32 hex (made from the session and the visitor's client message id), and a
--    staff reply on a web chat has no 0047 message. The channel decides which applies (trigger below).
DO $$ DECLARE r record; n integer:=0; BEGIN
  FOR r IN SELECT conname, pg_get_constraintdef(oid) d FROM pg_constraint
    WHERE conrelid='hon.school_conversation_messages'::regclass AND contype='c' LOOP
    IF r.d LIKE '%(?:SM|MM)%' OR (r.d LIKE '%communication_message_id IS NOT NULL%' AND r.d LIKE '%author_principal_id IS NOT NULL%') THEN
      EXECUTE format('ALTER TABLE hon.school_conversation_messages DROP CONSTRAINT %I',r.conname); n:=n+1;
    END IF;
  END LOOP;
  IF n<>2 THEN RAISE EXCEPTION 'Expected the two 0364 message checks, found %',n; END IF;
END $$;
ALTER TABLE hon.school_conversation_messages
  ADD CONSTRAINT school_conversation_messages_provider_id_ok CHECK (provider_message_id ~ '^(?:SM|MM|WC)[0-9a-f]{32}$'),
  ADD CONSTRAINT school_conversation_messages_author_ok CHECK ((direction='OUTBOUND')=(author_principal_id IS NOT NULL)
    AND (communication_message_id IS NULL OR direction='OUTBOUND'));

CREATE FUNCTION hon.guard_school_web_chat_message() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
DECLARE v_channel text;
BEGIN
  SELECT c.channel INTO v_channel FROM hon.school_conversations c WHERE c.id=NEW.conversation_id;
  IF v_channel='WEB_CHAT' THEN
    IF NEW.communication_message_id IS NOT NULL OR NEW.media_count<>0 OR (NEW.direction='INBOUND' AND NEW.provider_message_id !~ '^WC') THEN
      RAISE EXCEPTION 'A website chat message has no media, no 0047 message and a WC id' USING ERRCODE='23514'; END IF;
  ELSIF (NEW.direction='OUTBOUND' AND NEW.communication_message_id IS NULL) OR (NEW.direction='INBOUND' AND NEW.provider_message_id ~ '^WC') THEN
    RAISE EXCEPTION 'A % message keeps its 0364 shape',v_channel USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER school_conversation_messages_channel_shape BEFORE INSERT ON hon.school_conversation_messages
  FOR EACH ROW EXECUTE FUNCTION hon.guard_school_web_chat_message();

-- 2. One visitor chat: who they said they are, the token hash, and when they last wrote and last looked.
CREATE TABLE hon.school_web_chat_sessions (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  website_id uuid NOT NULL,
  conversation_id uuid NOT NULL UNIQUE,
  token_hash bytea NOT NULL UNIQUE CHECK (length(token_hash)=32),
  visitor_name text NOT NULL CHECK (length(visitor_name) BETWEEN 1 AND 80 AND btrim(visitor_name)=visitor_name AND visitor_name !~ '[[:cntrl:]]'),
  visitor_email text CHECK (length(visitor_email)<=254 AND visitor_email=lower(visitor_email)
    AND visitor_email ~ '^[^@[:space:][:cntrl:]]{1,64}@[^@[:space:][:cntrl:]]+\.[a-z]{2,}$'),
  visitor_phone text CHECK (visitor_phone ~ '^\+[1-9][0-9]{7,14}$'),
  last_visitor_at timestamptz NOT NULL,
  visitor_read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (visitor_email IS NOT NULL OR visitor_phone IS NOT NULL),
  FOREIGN KEY (conversation_id,organization_id,school_id) REFERENCES hon.school_conversations(id,organization_id,school_id) ON DELETE RESTRICT,
  FOREIGN KEY (website_id,organization_id,school_id) REFERENCES hon.school_websites(id,organization_id,school_id) ON DELETE RESTRICT
);
CREATE INDEX school_web_chat_sessions_school_time ON hon.school_web_chat_sessions(school_id,created_at);
CREATE INDEX school_web_chat_sessions_email ON hon.school_web_chat_sessions(school_id,visitor_email,created_at) WHERE visitor_email IS NOT NULL;
CREATE INDEX school_web_chat_sessions_phone ON hon.school_web_chat_sessions(school_id,visitor_phone,created_at) WHERE visitor_phone IS NOT NULL;
ALTER TABLE hon.school_web_chat_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_web_chat_sessions FORCE ROW LEVEL SECURITY;

-- Sessions are never deleted; only the two activity times move, and only forward.
CREATE FUNCTION hon.guard_school_web_chat_session() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Website chat sessions are never deleted' USING ERRCODE='55000'; END IF;
  IF (to_jsonb(NEW)-'last_visitor_at'-'visitor_read_at') IS DISTINCT FROM (to_jsonb(OLD)-'last_visitor_at'-'visitor_read_at')
    OR NEW.last_visitor_at<OLD.last_visitor_at OR NEW.visitor_read_at<OLD.visitor_read_at OR (OLD.visitor_read_at IS NOT NULL AND NEW.visitor_read_at IS NULL) THEN
    RAISE EXCEPTION 'A website chat session keeps who it is; its times only move forward' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER school_web_chat_sessions_guard BEFORE UPDATE OR DELETE ON hon.school_web_chat_sessions
  FOR EACH ROW EXECUTE FUNCTION hon.guard_school_web_chat_session();
CREATE TRIGGER school_web_chat_sessions_no_truncate BEFORE TRUNCATE ON hon.school_web_chat_sessions
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_membership_activation_evidence();

-- 3. The switch: the website is PUBLISHED, its published copy holds a CHAT section, and its organization and school are
--    ACTIVE and entitled (the 0361 published-site rule). No row locks: visitors' panels call it every few seconds.
CREATE FUNCTION hon.school_web_chat_live(p_website uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT EXISTS(SELECT 1 FROM hon.school_websites w
    JOIN hon.organizations o ON o.id=w.organization_id AND o.status='ACTIVE'
    JOIN hon.schools s ON s.id=w.school_id AND s.organization_id=w.organization_id AND s.status='ACTIVE'
    WHERE w.id=p_website AND w.status='PUBLISHED'
      AND EXISTS(SELECT 1 FROM hon.organization_entitlements e WHERE e.organization_id=w.organization_id AND e.tier IN ('ESSENTIAL','CORE','COMPLETE')
        AND e.status='ACTIVE' AND e.effective_from<=clock_timestamp() AND (e.effective_until IS NULL OR e.effective_until>clock_timestamp()))
      AND EXISTS(SELECT 1 FROM hon.school_website_versions v, jsonb_array_elements(v.document->'pages') pg, jsonb_array_elements(pg->'sections') sec
        WHERE v.website_id=w.id AND v.version=w.published_version AND sec->>'type'='CHAT'))
$$;

-- The visitor's message: control characters other than line breaks and tabs dropped, trimmed, 1 to 1,000 characters.
CREATE FUNCTION hon.school_web_chat_text(p jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN jsonb_typeof(p)='string' AND length(p#>>'{}')<=2000 THEN
    nullif(btrim(regexp_replace(p#>>'{}',E'[\\x01-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]','','g'),E' \t\r\n'),'') END
$$;

-- What a visitor's panel shows: the last 100 messages of their chat, oldest first, with no staff identity.
CREATE FUNCTION hon.school_web_chat_view(s hon.school_web_chat_sessions) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('result','OK','visitorName',s.visitor_name,
    'messages',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'from',CASE x.direction WHEN 'INBOUND' THEN 'VISITOR' ELSE 'SCHOOL' END,
      'body',x.body,'at',hon.conversation_time(x.occurred_at)) ORDER BY x.occurred_at, x.id) FROM (
        SELECT m.* FROM hon.school_conversation_messages m WHERE m.conversation_id=s.conversation_id ORDER BY m.occurred_at DESC, m.id DESC LIMIT 100) x),'[]'))
$$;

-- The live session of this website for this token, locked; NULL when unknown or 30 days past the visitor's last message.
CREATE FUNCTION hon.school_web_chat_session_for(p_website uuid, p_token_hash bytea) RETURNS hon.school_web_chat_sessions
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE s hon.school_web_chat_sessions;
BEGIN
  SELECT * INTO s FROM hon.school_web_chat_sessions x WHERE x.token_hash=p_token_hash AND x.website_id=p_website FOR UPDATE;
  IF s.id IS NULL OR s.last_visitor_at<clock_timestamp()-interval '30 days' THEN RETURN NULL; END IF;
  RETURN s;
END $$;

-- Records one visitor message in its conversation: reopen, unread +1, ids-only audit and outbox (0364 intake shape).
CREATE FUNCTION hon.school_web_chat_record(s hon.school_web_chat_sessions, p_body text, p_provider_id text, p_new boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c hon.school_conversations; m hon.school_conversation_messages; v_req uuid:=gen_random_uuid(); v_prior jsonb;
BEGIN
  SELECT * INTO c FROM hon.school_conversations x WHERE x.id=s.conversation_id FOR UPDATE;
  v_prior:=CASE WHEN p_new THEN NULL ELSE jsonb_build_object('status',c.status,'unread',c.unread,'version',c.version) END;
  INSERT INTO hon.school_conversation_messages(conversation_id,organization_id,school_id,direction,author_kind,body,provider_message_id,occurred_at)
    VALUES(c.id,c.organization_id,c.school_id,'INBOUND','CONTACT',p_body,p_provider_id,clock_timestamp()) RETURNING * INTO m;
  UPDATE hon.school_conversations x SET status='OPEN',unread=least(x.unread+1,100000),last_inbound_at=greatest(coalesce(x.last_inbound_at,m.occurred_at),m.occurred_at),
    last_message_at=greatest(x.last_message_at,m.occurred_at),version=x.version+1,updated_at=clock_timestamp()
    WHERE x.id=c.id RETURNING * INTO c;
  UPDATE hon.school_web_chat_sessions x SET last_visitor_at=greatest(x.last_visitor_at,m.occurred_at) WHERE x.id=s.id;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(c.organization_id,c.school_id,'00000000-0000-4000-8000-00000000c364','INTEGRATION','conversation.message.receive','SCHOOL_CONVERSATION',c.id,v_prior,
      jsonb_build_object('messageId',m.id,'channel','WEB_CHAT','personId',c.person_id,'leadId',c.lead_id,'status',c.status,'unread',c.unread,'version',c.version),'SUCCEEDED',v_req,v_req);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(c.organization_id,c.school_id,'conversation.message.received',1,'SCHOOL_CONVERSATION',c.id,c.version,v_req,v_req,
      jsonb_build_object('conversationId',c.id,'messageId',m.id,'channel','WEB_CHAT','personId',c.person_id,'leadId',c.lead_id,'newConversation',p_new));
  RETURN m.id;
END $$;

-- 4. Public entry points (runtime only, no tenant settings). Each returns {result}: OK/STARTED/RECORDED/REPLAYED, or
--    UNAVAILABLE (switch off or unknown site), GONE (unknown or expired token), RATE_LIMITED. Bad input raises 22023.

-- Start: p exactly {name, message, clientMessageId} plus email and/or mobile. p_token_hash = sha256 of the API's token.
CREATE FUNCTION hon.start_school_web_chat(p_slug text, p jsonb, p_token_hash bytea) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE w hon.school_websites; v_name text; v_email text; v_phone text; v_body text; v_session uuid:=gen_random_uuid();
  c hon.school_conversations; s hon.school_web_chat_sessions; v_person uuid; v_lead uuid; v_n integer;
BEGIN
  v_body:=hon.school_web_chat_text(p->'message');
  v_name:=CASE WHEN jsonb_typeof(p->'name')='string' THEN btrim(p->>'name') END;
  v_email:=CASE WHEN jsonb_typeof(p->'email')='string' THEN lower(btrim(p->>'email')) END;
  v_phone:=CASE WHEN jsonb_typeof(p->'mobile')='string' THEN btrim(p->>'mobile') END;
  IF p_slug IS NULL OR p_slug !~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$' OR p_token_hash IS NULL OR length(p_token_hash)<>32
    OR NOT hon.conversation_input_ok(p,ARRAY['name','message','clientMessageId'],ARRAY['email','mobile'])
    OR NOT hon.conversation_uuid_ok(p->'clientMessageId')
    OR v_body IS NULL OR length(v_body)>1000
    OR v_name IS NULL OR length(v_name) NOT BETWEEN 1 AND 80 OR v_name ~ '[[:cntrl:]]'
    OR (p ? 'email' AND (v_email IS NULL OR length(v_email)>254 OR v_email !~ '^[^@[:space:][:cntrl:]]{1,64}@[^@[:space:][:cntrl:]]+\.[a-z]{2,}$'))
    OR (p ? 'mobile' AND (v_phone IS NULL OR v_phone !~ '^\+[1-9][0-9]{7,14}$'))
    OR (v_email IS NULL AND v_phone IS NULL) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023';
  END IF;
  SELECT * INTO w FROM hon.school_websites x WHERE x.public_slug=p_slug;
  IF w.id IS NULL OR NOT hon.school_web_chat_live(w.id) THEN RETURN jsonb_build_object('result','UNAVAILABLE'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.school_conversations:'||w.school_id::text,0));
  IF (SELECT count(*) FROM hon.school_web_chat_sessions x WHERE x.school_id=w.school_id AND x.created_at>clock_timestamp()-interval '1 hour')>=30
    OR (SELECT count(*) FROM hon.school_web_chat_sessions x WHERE x.school_id=w.school_id AND x.created_at>clock_timestamp()-interval '1 hour'
      AND (x.visitor_email=v_email OR x.visitor_phone=v_phone))>=3
    OR (SELECT count(*) FROM hon.school_conversation_messages x WHERE x.school_id=w.school_id AND x.direction='INBOUND'
      AND x.created_at>clock_timestamp()-interval '1 hour')>=300 THEN
    RETURN jsonb_build_object('result','RATE_LIMITED');
  END IF;
  -- No automatic link: the email and mobile are typed by the visitor and unverified, so a chat starts unlinked. Staff
  -- see a possible match in the contact panel and link it with the 0364 link command.
  INSERT INTO hon.school_conversations(organization_id,school_id,channel,contact_address,last_message_at)
    VALUES(w.organization_id,w.school_id,'WEB_CHAT','web:'||v_session::text,clock_timestamp()) RETURNING * INTO c;
  INSERT INTO hon.school_web_chat_sessions(id,organization_id,school_id,website_id,conversation_id,token_hash,visitor_name,visitor_email,visitor_phone,last_visitor_at)
    VALUES(v_session,w.organization_id,w.school_id,w.id,c.id,p_token_hash,v_name,v_email,v_phone,clock_timestamp()) RETURNING * INTO s;
  PERFORM hon.school_web_chat_record(s,v_body,'WC'||md5(v_session::text||':'||(p->>'clientMessageId')),true);
  SELECT * INTO s FROM hon.school_web_chat_sessions x WHERE x.id=v_session;
  RETURN hon.school_web_chat_view(s)||jsonb_build_object('result','STARTED');
END $$;

-- Send: p exactly {message, clientMessageId}. A repeated client id is REPLAYED (nothing new stored).
CREATE FUNCTION hon.send_school_web_chat(p_slug text, p_token_hash bytea, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE w hon.school_websites; s hon.school_web_chat_sessions; v_body text; v_id text;
BEGIN
  v_body:=hon.school_web_chat_text(p->'message');
  IF p_slug IS NULL OR p_slug !~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$' OR p_token_hash IS NULL OR length(p_token_hash)<>32
    OR NOT hon.conversation_input_ok(p,ARRAY['message','clientMessageId'],ARRAY[]::text[]) OR NOT hon.conversation_uuid_ok(p->'clientMessageId')
    OR v_body IS NULL OR length(v_body)>1000 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023';
  END IF;
  SELECT * INTO w FROM hon.school_websites x WHERE x.public_slug=p_slug;
  IF w.id IS NULL OR NOT hon.school_web_chat_live(w.id) THEN RETURN jsonb_build_object('result','UNAVAILABLE'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.school_conversations:'||w.school_id::text,0));
  s:=hon.school_web_chat_session_for(w.id,p_token_hash);
  IF s.id IS NULL THEN RETURN jsonb_build_object('result','GONE'); END IF;
  v_id:='WC'||md5(s.id::text||':'||(p->>'clientMessageId'));
  IF EXISTS(SELECT 1 FROM hon.school_conversation_messages x WHERE x.provider_message_id=v_id) THEN
    RETURN hon.school_web_chat_view(s)||jsonb_build_object('result','REPLAYED');
  END IF;
  IF (SELECT count(*) FROM hon.school_conversation_messages x WHERE x.school_id=w.school_id AND x.direction='INBOUND'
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

-- Read: the visitor's own chat. Marks school replies up to now as seen (delivery DELIVERED for staff) when there are new ones.
CREATE FUNCTION hon.read_school_web_chat(p_slug text, p_token_hash bytea) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE w hon.school_websites; s hon.school_web_chat_sessions; v_last timestamptz;
BEGIN
  IF p_slug IS NULL OR p_slug !~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$' OR p_token_hash IS NULL OR length(p_token_hash)<>32 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023';
  END IF;
  SELECT * INTO w FROM hon.school_websites x WHERE x.public_slug=p_slug;
  IF w.id IS NULL OR NOT hon.school_web_chat_live(w.id) THEN RETURN jsonb_build_object('result','UNAVAILABLE'); END IF;
  s:=hon.school_web_chat_session_for(w.id,p_token_hash);
  IF s.id IS NULL THEN RETURN jsonb_build_object('result','GONE'); END IF;
  SELECT max(m.occurred_at) INTO v_last FROM hon.school_conversation_messages m WHERE m.conversation_id=s.conversation_id AND m.direction='OUTBOUND';
  IF v_last IS NOT NULL AND (s.visitor_read_at IS NULL OR s.visitor_read_at<v_last) THEN
    UPDATE hon.school_web_chat_sessions x SET visitor_read_at=v_last WHERE x.id=s.id RETURNING * INTO s;
  END IF;
  RETURN hon.school_web_chat_view(s);
END $$;

-- 5. Staff side (0364 functions, extended for WEB_CHAT; SMS behaviour unchanged).

-- The list shows the visitor's name until a person is linked.
CREATE OR REPLACE FUNCTION hon.conversation_row_json(c hon.school_conversations) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('conversationId',c.id,'channel',c.channel,'contactAddress',c.contact_address,
    'contactName',coalesce((SELECT nullif(btrim(p.given_name||' '||p.family_name),'') FROM hon.people p WHERE p.id=c.person_id),
      (SELECT w.visitor_name FROM hon.school_web_chat_sessions w WHERE w.conversation_id=c.id AND c.channel='WEB_CHAT')),
    'personId',c.person_id,'leadId',c.lead_id,
    'leadStatus',(SELECT l.status::text FROM hon.crm_leads l WHERE l.id=c.lead_id),
    'leadStage',(SELECT st.name FROM hon.crm_leads l JOIN hon.crm_pipeline_stages st ON st.id=l.pipeline_stage_id WHERE l.id=c.lead_id),
    'status',c.status,'unread',c.unread,'tags',to_jsonb(c.tags),
    'assignedTo',(SELECT jsonb_build_object('principalId',p.id,'name',p.display_name) FROM hon.principals p WHERE p.id=c.assigned_principal_id),
    'lastMessage',(SELECT jsonb_build_object('direction',m.direction,'preview',left(m.body,120),'mediaCount',m.media_count,'at',hon.conversation_time(m.occurred_at))
      FROM hon.school_conversation_messages m WHERE m.conversation_id=c.id ORDER BY m.occurred_at DESC, m.id DESC LIMIT 1),
    'lastMessageAt',hon.conversation_time(c.last_message_at),'lastInboundAt',hon.conversation_time(c.last_inbound_at),'version',c.version)
$$;

-- A web chat reply is ACCEPTED, then DELIVERED once the visitor's panel has fetched it.
CREATE OR REPLACE FUNCTION hon.conversation_message_json(m hon.school_conversation_messages) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('messageId',m.id,'direction',m.direction,'author',m.author_kind,
    'staffName',(SELECT p.display_name FROM hon.principals p WHERE p.id=m.author_principal_id AND m.direction='OUTBOUND'),
    'body',m.body,'mediaCount',m.media_count,'at',hon.conversation_time(m.occurred_at),
    'delivery',CASE WHEN m.direction='OUTBOUND' AND m.communication_message_id IS NULL THEN
      (SELECT CASE WHEN s.visitor_read_at>=m.occurred_at THEN 'DELIVERED' ELSE 'ACCEPTED' END FROM hon.school_web_chat_sessions s WHERE s.conversation_id=m.conversation_id)
    WHEN m.direction='OUTBOUND' THEN coalesce(
      (SELECT d.status::text FROM hon.communication_deliveries d WHERE d.message_id=m.communication_message_id),
      (SELECT CASE cm.lifecycle WHEN 'CANCELLED' THEN 'CANCELLED' ELSE 'QUEUED' END FROM hon.communication_messages cm WHERE cm.id=m.communication_message_id)) END)
$$;

-- Staff only, while the chat is unlinked: the one person of this school whose email (else mobile) equals what the
-- visitor typed, and their newest OPEN lead. The visitor's details are unverified, so this is shown as a possible match
-- for staff to link with the 0364 link command; it is never linked automatically. NULL when none or more than one.
CREATE FUNCTION hon.school_web_chat_possible_match(c hon.school_conversations, w hon.school_web_chat_sessions) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  WITH e AS (SELECT p.id FROM hon.people p WHERE w.visitor_email IS NOT NULL AND p.organization_id=c.organization_id
      AND p.school_id=c.school_id AND lower(p.email::text)=w.visitor_email),
    m AS (SELECT p.id FROM hon.people p WHERE w.visitor_phone IS NOT NULL AND p.organization_id=c.organization_id
      AND p.school_id=c.school_id AND p.phone_e164=w.visitor_phone),
    pick AS (SELECT (SELECT min(id::text)::uuid FROM e) AS id,'EMAIL' AS by WHERE (SELECT count(*) FROM e)=1
      UNION ALL SELECT (SELECT min(id::text)::uuid FROM m),'MOBILE' WHERE (SELECT count(*) FROM e)<>1 AND (SELECT count(*) FROM m)=1)
  SELECT jsonb_build_object('personId',p.id,'name',nullif(btrim(p.given_name||' '||p.family_name),''),'matchedBy',pick.by,
      'leadId',(SELECT l.id FROM hon.crm_leads l WHERE l.organization_id=c.organization_id AND l.school_id=c.school_id
        AND l.primary_person_id=p.id AND l.status='OPEN' ORDER BY l.created_at DESC, l.id DESC LIMIT 1))
    FROM pick JOIN hon.people p ON p.id=pick.id WHERE c.person_id IS NULL
$$;

-- The contact panel of a web chat also shows what the visitor typed and whether the chat is still on.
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
      'chatOn',EXISTS(SELECT 1 FROM hon.school_websites x JOIN hon.school_website_versions v ON v.website_id=x.id AND v.version=x.published_version,
        jsonb_array_elements(v.document->'pages') pg, jsonb_array_elements(pg->'sections') sec WHERE x.id=w.website_id AND x.status='PUBLISHED' AND sec->>'type'='CHAT'),
      'lastVisitorAt',hon.conversation_time(date_trunc('milliseconds',w.last_visitor_at)),
      'possibleMatch',hon.school_web_chat_possible_match(c,w)))
    FROM hon.school_web_chat_sessions w WHERE w.conversation_id=c.id AND c.channel='WEB_CHAT'),'{}'::jsonb)
$$;

-- C3 staff reply. SMS: unchanged (linked person, SMS consent, active sender, one QUEUED 0047 SMS). WEB_CHAT: the reply is
-- shown in the visitor's panel only, so it needs no link or consent, but the website chat must still be on.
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
    IF ws.id IS NULL OR NOT hon.school_web_chat_live(ws.website_id) THEN RAISE EXCEPTION 'CONVERSATION_CHAT_OFF' USING ERRCODE='55000'; END IF;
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

-- C2 create lead. SMS: unchanged. WEB_CHAT: the person gets the visitor's email and mobile, the lead source WEBSITE_CHAT
-- (the 0634 intake trigger records no automatic consent for it).
CREATE OR REPLACE FUNCTION hon.create_school_conversation_lead(subject text, p jsonb, key text, request uuid, correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; prior jsonb; c hon.school_conversations; before jsonb; v_person uuid; l hon.crm_leads; v_stage hon.crm_pipeline_stages; result jsonb; v_ids jsonb;
  ws hon.school_web_chat_sessions; v_source text;
BEGIN
  IF NOT hon.conversation_input_ok(p,ARRAY['conversationId','expectedVersion','givenName','familyName','pipelineId','stageId'],ARRAY[]::text[])
    OR jsonb_typeof(p->'givenName')<>'string' OR length(p->>'givenName') NOT BETWEEN 1 AND 100 OR btrim(p->>'givenName')<>p->>'givenName' OR p->>'givenName' ~ '[[:cntrl:]]'
    OR jsonb_typeof(p->'familyName')<>'string' OR length(p->>'familyName')>100 OR btrim(p->>'familyName')<>p->>'familyName' OR p->>'familyName' ~ '[[:cntrl:]]'
    OR NOT hon.conversation_uuid_ok(p->'pipelineId') OR NOT hon.conversation_uuid_ok(p->'stageId')
    OR NOT hon.membership_command_args_ok(subject,key,request,correlation) OR key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  actor:=hon.require_conversation_actor(subject,true);
  IF NOT hon.conversation_staff_has(actor,hon.current_organization_id(),hon.current_school_id(),'crm.lead.create') THEN
    RAISE EXCEPTION 'CONVERSATION_FORBIDDEN' USING ERRCODE='42501'; END IF;
  prior:=hon.conversation_command_begin(actor,key,encode(sha256(convert_to('conversation.create_lead:'||p::text,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN
    IF hon.require_conversation_actor(subject,true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'CONVERSATION_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('receipt',prior,'replayed',true);
  END IF;
  c:=hon.conversation_lock((p->>'conversationId')::uuid,(p->>'expectedVersion')::integer);
  IF c.person_id IS NOT NULL THEN RAISE EXCEPTION 'CONVERSATION_ALREADY_LINKED' USING ERRCODE='55000'; END IF;
  IF c.channel='WEB_CHAT' THEN
    SELECT * INTO ws FROM hon.school_web_chat_sessions x WHERE x.conversation_id=c.id;
    IF ws.id IS NULL THEN RAISE EXCEPTION 'CONVERSATION_CHANNEL_UNSUPPORTED' USING ERRCODE='55000'; END IF;
    v_source:='WEBSITE_CHAT';
  ELSIF c.channel='SMS' THEN v_source:='CONVERSATION_SMS';
  ELSE RAISE EXCEPTION 'CONVERSATION_CHANNEL_UNSUPPORTED' USING ERRCODE='55000'; END IF;
  SELECT st.* INTO v_stage FROM hon.crm_pipeline_stages st JOIN hon.crm_pipelines pl ON pl.id=st.pipeline_id AND pl.organization_id=st.organization_id AND pl.school_id=st.school_id
    WHERE st.id=(p->>'stageId')::uuid AND st.pipeline_id=(p->>'pipelineId')::uuid AND st.organization_id=c.organization_id AND st.school_id=c.school_id;
  IF v_stage.id IS NULL OR v_stage.terminal_status IS NOT NULL THEN RAISE EXCEPTION 'CONVERSATION_PIPELINE_INVALID' USING ERRCODE='55000'; END IF;
  before:=jsonb_build_object('personId',NULL,'leadId',NULL,'version',c.version);
  IF c.channel='WEB_CHAT' THEN
    INSERT INTO hon.people(organization_id,school_id,given_name,family_name,email,phone_e164)
      VALUES(c.organization_id,c.school_id,p->>'givenName',p->>'familyName',ws.visitor_email,ws.visitor_phone) RETURNING id INTO v_person;
  ELSE
    INSERT INTO hon.people(organization_id,school_id,given_name,family_name,phone_e164)
      VALUES(c.organization_id,c.school_id,p->>'givenName',p->>'familyName',c.contact_address) RETURNING id INTO v_person;
  END IF;
  INSERT INTO hon.crm_leads(organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,source_code,attribution)
    VALUES(c.organization_id,c.school_id,v_person,v_stage.pipeline_id,v_stage.id,v_source,jsonb_build_object('source','CONVERSATION','channel',c.channel,'conversationId',c.id))
    RETURNING * INTO l;
  v_ids:=jsonb_build_object('leadId',l.id,'primaryPersonId',v_person,'pipelineId',l.pipeline_id,'pipelineStageId',l.pipeline_stage_id,'sourceCode',v_source,'programInterestCode',NULL);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(l.organization_id,l.school_id,actor,'HUMAN_UI','crm.lead.create','CRM_LEAD',l.id,NULL,v_ids||jsonb_build_object('version',l.version),'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(l.organization_id,l.school_id,'crm.lead.created',1,'CRM_LEAD',l.id,l.version,correlation,request,v_ids);
  UPDATE hon.school_conversations x SET person_id=v_person,lead_id=l.id,version=x.version+1,updated_at=clock_timestamp() WHERE x.id=c.id RETURNING * INTO c;
  result:=jsonb_build_object('conversation',hon.conversation_row_json(c),'contact',hon.conversation_contact_json(c));
  PERFORM hon.conversation_command_finish(actor,key,c,'conversation.create_lead',before,jsonb_build_object('personId',v_person,'leadId',l.id),
    'conversation.linked',result,request,correlation);
  IF hon.require_conversation_actor(subject,true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'CONVERSATION_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- 6. Custody: deny first; the runtime gets exactly the three public entry points (the 0364 staff grants are kept by
--    CREATE OR REPLACE). No client role holds a table privilege.
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.start_school_web_chat(text,jsonb,bytea)','hon.send_school_web_chat(text,bytea,jsonb)','hon.read_school_web_chat(text,bytea)'];
  fns text[]:=ARRAY['hon.guard_school_web_chat_message()','hon.guard_school_web_chat_session()','hon.school_web_chat_live(uuid)',
    'hon.school_web_chat_text(jsonb)','hon.school_web_chat_view(hon.school_web_chat_sessions)','hon.school_web_chat_session_for(uuid,bytea)',
    'hon.school_web_chat_record(hon.school_web_chat_sessions,text,text,boolean)',
    'hon.school_web_chat_possible_match(hon.school_conversations,hon.school_web_chat_sessions)']||entry; BEGIN
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  EXECUTE 'REVOKE ALL ON TABLE hon.school_web_chat_sessions FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_web_chat_sessions FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

COMMIT;
