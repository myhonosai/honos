BEGIN;

-- Google review requests, R2 (0739, coordinator-allocated). Owner request 2026-12-03 (David, GHL audit follow-up): a
-- review-request text or email after a belt test or class, with the school's Google review link. Spec:
-- docs/architecture/GOOGLE_REVIEWS.md §5. Builds on 0734 (Google reviews), the 0348 social command ledger, the 0047
-- communication queue and the 0647 reachability check.
-- - Settings (one row per school, marketing.social.manage): the review link (https on a Google host), the text (up to 320
--   characters) and the email subject and body, each with [Review link] and optionally [First name]; after a promotion on or
--   off; after 10, 20 or 50 classes, or off; the channel (SMS, EMAIL or SMS_THEN_EMAIL).
-- - Ready to ask (computed on read, marketing.social.inbox): active students promoted (PROMOTED decision) in the last 14 days,
--   or who reached the class count in the last 14 days; never a student marked "don't ask", never one asked in the last 180
--   days. The request goes to the billing contact of the student's newest active membership (a parent for a child), else to
--   the student. A text needs OPTED_IN SMS consent that did not come from a lead form without the marketing tick (0727);
--   an email needs OPTED_IN email consent; each needs an address.
-- - Send (marketing.social.inbox + communication.message.queue, and HON_REVIEW_REQUEST_SEND_APPROVED on the API server): for
--   up to 50 ready students, one message each through the ordinary queue with origin REVIEW_REQUEST, so the delivery worker's
--   consent, address, quiet-hours, sender and STOP checks still apply. A student who is no longer ready or reachable is
--   reported and nothing is queued for them. Skip marks a student "don't ask". Both are human commands with an idempotency key.
-- - Audit and outbox carry identifiers and counts only, never names, addresses or message text.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication))
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='hon_runtime')) THEN
    RAISE EXCEPTION 'Review requests require a restricted runtime'; END IF;
  IF to_regclass('hon.school_google_reviews') IS NULL OR to_regprocedure('hon.ai_draft_reachable(uuid,text)') IS NULL
    OR to_regprocedure('hon.school_social_command_begin(uuid,uuid,uuid,text,text,text)') IS NULL
    OR NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='hon.communication_consent_captures'::regclass AND attname='text_marketing')
    OR NOT EXISTS(SELECT 1 FROM hon.permissions WHERE code='communication.message.queue')
    OR to_regclass('hon.school_review_requests') IS NOT NULL THEN
    RAISE EXCEPTION '0739 requires migrations 0047, 0348, 0647, 0727 and 0734 and must apply once'; END IF;
END $$;

ALTER TABLE hon.school_social_commands DROP CONSTRAINT school_social_commands_operation_check;
ALTER TABLE hon.school_social_commands ADD CONSTRAINT school_social_commands_operation_check
  CHECK (operation IN ('CHANGE','POST_CREATE','POST_EDIT','POST_APPROVE','POST_CANCEL','POST_RESOLVE',
    'INBOX_REPLY','INBOX_CHANGE','INBOX_RESOLVE','INBOX_COMMENT','AD_BUDGET','AD_CREATE','AD_CANCEL','AD_START','AD_RESOLVE','AD_GOOGLE_CREATE',
    'REVIEW_REPLY','REVIEW_RESOLVE','REVIEW_REQUEST_SETTINGS','REVIEW_REQUEST_SEND','REVIEW_REQUEST_SKIP'));

ALTER TABLE hon.communication_messages DROP CONSTRAINT communication_messages_origin_kind_check;
ALTER TABLE hon.communication_messages ADD CONSTRAINT communication_messages_origin_kind_check
  CHECK (origin_kind IN ('STAFF','CONVERSATION_AI','CAMPAIGN','AUTOMATION','MEMBERSHIP_AGREEMENT','AI_APPROVED_DRAFT','REVIEW_REQUEST'));

-- A message template: 1..n characters, lines allowed, no other control characters, [Review link] present, and only the
-- [First name] and [Review link] placeholders.
CREATE FUNCTION hon.review_request_text_ok(v text, n integer) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT v IS NOT NULL AND char_length(v) BETWEEN 1 AND n AND v=btrim(v,E' \t\n\r') AND position(E'\r' IN v)=0
    AND v !~ E'[\\x01-\\x09\\x0b-\\x1f\\x7f]' AND position('[Review link]' IN v)>0
    AND regexp_replace(regexp_replace(v,'\[(First name|Review link)\]','','g'),'[^\[]','','g')=''
$$;
CREATE FUNCTION hon.review_request_link_ok(v text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT v IS NOT NULL AND char_length(v)<=300
    AND v ~ '^https://(g\.page|www\.google\.com|google\.com|search\.google\.com|maps\.app\.goo\.gl)/[A-Za-z0-9/_?=&.%+~:-]+$'
$$;

CREATE TABLE hon.school_review_request_settings (
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  review_link text CHECK (review_link IS NULL OR hon.review_request_link_ok(review_link)),
  sms_text text NOT NULL CHECK (hon.review_request_text_ok(sms_text,320)),
  email_subject text NOT NULL CHECK (char_length(email_subject) BETWEEN 1 AND 120 AND email_subject=btrim(email_subject) AND email_subject !~ '[[:cntrl:]]'
    AND regexp_replace(regexp_replace(email_subject,'\[First name\]','','g'),'[^\[]','','g')=''),
  email_body text NOT NULL CHECK (hon.review_request_text_ok(email_body,2000)),
  after_promotion boolean NOT NULL,
  after_classes smallint CHECK (after_classes IS NULL OR after_classes IN (10,20,50)),
  channel text NOT NULL CHECK (channel IN ('SMS','EMAIL','SMS_THEN_EMAIL')),
  updated_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id,school_id),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id)
);

-- One ask (QUEUED, with its message) or one "don't ask" (SKIPPED) per row. Rows never change.
CREATE TABLE hon.school_review_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  student_profile_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('QUEUED','SKIPPED')),
  reason text CHECK (reason IS NULL OR reason IN ('PROMOTION','CLASSES')),
  recipient_person_id uuid,
  channel text CHECK (channel IS NULL OR channel IN ('SMS','EMAIL')),
  message_id uuid UNIQUE,
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (student_profile_id,organization_id,school_id) REFERENCES hon.student_profiles(id,organization_id,school_id),
  FOREIGN KEY (recipient_person_id,organization_id,school_id) REFERENCES hon.people(id,organization_id,school_id),
  FOREIGN KEY (message_id,organization_id,school_id) REFERENCES hon.communication_messages(id,organization_id,school_id),
  CHECK ((outcome='QUEUED')=(message_id IS NOT NULL AND recipient_person_id IS NOT NULL AND channel IS NOT NULL AND reason IS NOT NULL)),
  CHECK (outcome='QUEUED' OR (message_id IS NULL AND recipient_person_id IS NULL AND channel IS NULL AND reason IS NULL))
);
CREATE INDEX school_review_requests_student_idx ON hon.school_review_requests (organization_id,school_id,student_profile_id,created_at DESC);
CREATE INDEX school_review_requests_school_idx ON hon.school_review_requests (organization_id,school_id,created_at DESC,id DESC);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['school_review_request_settings','school_review_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
  END LOOP;
END $$;

-- Settings keep their school and creation time and change only with a new version; requests never change. Nothing is
-- deleted or truncated.
CREATE FUNCTION hon.guard_school_review_requests() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='UPDATE' AND TG_TABLE_NAME='school_review_request_settings' THEN
    IF (NEW.organization_id,NEW.school_id,NEW.created_at) IS NOT DISTINCT FROM (OLD.organization_id,OLD.school_id,OLD.created_at)
      AND NEW.version=OLD.version+1 THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'REVIEW_REQUEST_RECORD_IMMUTABLE' USING ERRCODE='42501';
END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['school_review_request_settings','school_review_requests'] LOOP
    EXECUTE format('CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.%I FOR EACH ROW EXECUTE FUNCTION hon.guard_school_review_requests()',t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.%I FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_school_review_requests()',t);
  END LOOP;
END $$;

-- A display name for the page: given and family name, control characters removed, at most 120 characters, never empty.
CREATE FUNCTION hon.review_request_person_name(p_given text,p_family text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT coalesce(nullif(btrim(left(regexp_replace(btrim(coalesce(p_given,'')||' '||coalesce(p_family,'')),'[[:cntrl:]]',' ','g'),120)),''),'Student')
$$;

-- The school's settings, or the defaults (link not set, nothing automatic) when it has none.
CREATE FUNCTION hon.school_review_request_settings_json(p_org uuid,p_school uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT coalesce(
    (SELECT jsonb_build_object('reviewLink',s.review_link,'smsText',s.sms_text,'emailSubject',s.email_subject,'emailBody',s.email_body,
      'afterPromotion',s.after_promotion,'afterClasses',s.after_classes,'channel',s.channel,'version',s.version)
     FROM hon.school_review_request_settings s WHERE s.organization_id=p_org AND s.school_id=p_school),
    jsonb_build_object('reviewLink',NULL,
      'smsText','Hi [First name], thank you for training with us! If you have a minute, a Google review helps other families find our school: [Review link]',
      'emailSubject','Would you share a quick review?',
      'emailBody',E'Hi [First name],\n\nThank you for being part of our school. If you have a minute, a short Google review helps other families find us:\n[Review link]\n\nThank you!',
      'afterPromotion',true,'afterClasses',NULL,'channel','SMS_THEN_EMAIL','version',0));
$$;

-- Who gets the request for a student: the billing contact of the newest active membership, else the student.
CREATE FUNCTION hon.review_request_recipient(p_org uuid,p_school uuid,p_person uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT coalesce((SELECT b.responsible_person_id FROM hon.memberships m JOIN hon.billing_accounts b ON b.id=m.billing_account_id
      AND b.organization_id=m.organization_id AND b.school_id=m.school_id
    WHERE m.organization_id=p_org AND m.school_id=p_school AND m.participant_person_id=p_person AND m.state='ACTIVE'
    ORDER BY m.created_at DESC, m.id DESC LIMIT 1), p_person);
$$;

-- The channel a request would use for a person now, or NULL when neither allowed channel reaches them. A text needs
-- marketing-eligible SMS consent (not service-only from a lead form, 0727).
CREATE FUNCTION hon.review_request_channel(p_person uuid,p_channel text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE sms boolean; email boolean;
BEGIN
  sms:=p_channel IN ('SMS','SMS_THEN_EMAIL') AND hon.ai_draft_reachable(p_person,'SMS')='OK'
    AND NOT EXISTS(SELECT 1 FROM hon.communication_consents k JOIN hon.communication_consent_captures cc ON cc.consent_id=k.id
      WHERE k.organization_id=hon.current_organization_id() AND k.school_id=hon.current_school_id() AND k.person_id=p_person
        AND k.channel::text='SMS' AND k.status='OPTED_IN' AND cc.text_marketing IS FALSE);
  email:=p_channel IN ('EMAIL','SMS_THEN_EMAIL') AND hon.ai_draft_reachable(p_person,'EMAIL')='OK';
  RETURN CASE WHEN sms THEN 'SMS' WHEN email THEN 'EMAIL' END;
END $$;

-- Ready students: promoted or reached the class count in the last 14 days, never "don't ask", not asked in 180 days.
CREATE FUNCTION hon.review_request_ready(p_org uuid,p_school uuid,p_after_promotion boolean,p_after_classes integer)
RETURNS TABLE(student_profile_id uuid, person_id uuid, reason text, reason_at timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  WITH cand AS (
    SELECT sp.id, sp.person_id, 'PROMOTION'::text AS reason, max(d.decided_at) AS at
    FROM hon.student_profiles sp
    JOIN hon.student_curriculum_enrollments e ON e.student_profile_id=sp.id AND e.organization_id=sp.organization_id AND e.school_id=sp.school_id
    JOIN hon.promotion_decisions d ON d.student_curriculum_enrollment_id=e.id AND d.organization_id=e.organization_id AND d.school_id=e.school_id
    WHERE p_after_promotion AND sp.organization_id=p_org AND sp.school_id=p_school AND sp.status='ACTIVE'
      AND d.status='PROMOTED' AND d.decided_at>clock_timestamp()-interval '14 days' AND d.decided_at<=clock_timestamp()
    GROUP BY sp.id, sp.person_id
    UNION ALL
    SELECT x.id, x.person_id, 'CLASSES', x.at FROM (
      SELECT sp.id, sp.person_id, max(a.recorded_at) AS at, count(*) AS total,
        count(*) FILTER (WHERE a.recorded_at<=clock_timestamp()-interval '14 days') AS before
      FROM hon.student_profiles sp
      JOIN hon.attendance_records a ON a.student_profile_id=sp.id AND a.organization_id=sp.organization_id AND a.school_id=sp.school_id
      WHERE p_after_classes IS NOT NULL AND sp.organization_id=p_org AND sp.school_id=p_school AND sp.status='ACTIVE'
        AND a.status IN ('PRESENT','LATE','MAKEUP')
      GROUP BY sp.id, sp.person_id) x
    WHERE x.total>=p_after_classes AND x.before<p_after_classes
  )
  SELECT DISTINCT ON (c.id) c.id, c.person_id, c.reason, c.at FROM cand c
  WHERE NOT EXISTS(SELECT 1 FROM hon.school_review_requests r WHERE r.organization_id=p_org AND r.school_id=p_school AND r.student_profile_id=c.id
      AND (r.outcome='SKIPPED' OR r.created_at>clock_timestamp()-interval '180 days'))
  ORDER BY c.id, c.at DESC;
$$;

-- READ: settings, up to 100 ready students (with who would get it and on which channel) and the newest 50 requests.
CREATE FUNCTION hon.read_school_review_requests(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); s jsonb;
BEGIN
  PERFORM hon.require_school_social_actor(p_subject,'marketing.social.inbox');
  s:=hon.school_review_request_settings_json(org,school);
  RETURN jsonb_build_object('settings',s,
    'ready',coalesce((SELECT jsonb_agg(jsonb_build_object('studentId',q.student_profile_id,
        'studentName',hon.review_request_person_name(p.given_name,p.family_name),
        'reason',q.reason,'reasonAt',hon.saas_ts(q.reason_at),
        'recipientName',hon.review_request_person_name(rp.given_name,rp.family_name),
        'recipientIsStudent',q.recipient=q.person_id,'channel',hon.review_request_channel(q.recipient,s->>'channel'))
      ORDER BY q.reason_at DESC, q.student_profile_id)
      FROM (SELECT r.*, hon.review_request_recipient(org,school,r.person_id) AS recipient
        FROM hon.review_request_ready(org,school,(s->>'afterPromotion')::boolean,(s->>'afterClasses')::integer) r
        ORDER BY r.reason_at DESC, r.student_profile_id LIMIT 100) q
      JOIN hon.people p ON p.id=q.person_id JOIN hon.people rp ON rp.id=q.recipient),'[]'::jsonb),
    'recent',coalesce((SELECT jsonb_agg(jsonb_build_object('requestId',x.id,'studentId',x.student_profile_id,
        'studentName',hon.review_request_person_name(p.given_name,p.family_name),
        'outcome',x.outcome,'reason',x.reason,'channel',x.channel,'createdAt',hon.saas_ts(x.created_at),
        'delivery',(SELECT d.status::text FROM hon.communication_deliveries d WHERE d.message_id=x.message_id))
      ORDER BY x.created_at DESC, x.id DESC)
      FROM (SELECT * FROM hon.school_review_requests r WHERE r.organization_id=org AND r.school_id=school ORDER BY r.created_at DESC, r.id DESC LIMIT 50) x
      JOIN hon.student_profiles sp ON sp.id=x.student_profile_id JOIN hon.people p ON p.id=sp.person_id),'[]'::jsonb));
END $$;

-- SETTINGS {reviewLink (or null), smsText, emailSubject, emailBody, afterPromotion, afterClasses (10|20|50|null), channel,
-- expectedVersion (0 for the first save)}.
CREATE FUNCTION hon.save_school_review_request_settings(p_subject text,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior jsonb; cur integer; result jsonb;
BEGIN
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM
      ARRAY['afterClasses','afterPromotion','channel','emailBody','emailSubject','expectedVersion','reviewLink','smsText']
    OR jsonb_typeof(p_input->'reviewLink') NOT IN ('string','null') OR (jsonb_typeof(p_input->'reviewLink')='string' AND NOT hon.review_request_link_ok(p_input->>'reviewLink'))
    OR jsonb_typeof(p_input->'smsText')<>'string' OR NOT hon.review_request_text_ok(p_input->>'smsText',320)
    OR jsonb_typeof(p_input->'emailSubject')<>'string' OR char_length(p_input->>'emailSubject') NOT BETWEEN 1 AND 120
    OR (p_input->>'emailSubject')<>btrim(p_input->>'emailSubject') OR (p_input->>'emailSubject') ~ '[[:cntrl:]]'
    OR regexp_replace(regexp_replace(p_input->>'emailSubject','\[First name\]','','g'),'[^\[]','','g')<>''
    OR jsonb_typeof(p_input->'emailBody')<>'string' OR NOT hon.review_request_text_ok(p_input->>'emailBody',2000)
    OR jsonb_typeof(p_input->'afterPromotion')<>'boolean'
    OR NOT (jsonb_typeof(p_input->'afterClasses')='null' OR (p_input->'afterClasses') IN ('10'::jsonb,'20'::jsonb,'50'::jsonb))
    OR jsonb_typeof(p_input->'channel')<>'string' OR (p_input->>'channel') NOT IN ('SMS','EMAIL','SMS_THEN_EMAIL')
    OR jsonb_typeof(p_input->'expectedVersion')<>'number' OR (p_input->>'expectedVersion') !~ '^(0|[1-9][0-9]{0,8})$' THEN
    RAISE EXCEPTION 'REVIEW_REQUEST_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.school_social_check_call(p_request,p_correlation);
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.manage');
  prior:=hon.school_social_command_begin(org,school,actor,p_key,'REVIEW_REQUEST_SETTINGS',
    encode(sha256(convert_to('marketing.reviews.requests.settings:'||p_input::text,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN RETURN jsonb_build_object('record',prior,'replayed',true); END IF;
  SELECT version INTO cur FROM hon.school_review_request_settings WHERE organization_id=org AND school_id=school FOR UPDATE;
  IF coalesce(cur,0)<>(p_input->>'expectedVersion')::integer THEN RAISE EXCEPTION 'REVIEW_REQUEST_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF cur IS NULL THEN
    INSERT INTO hon.school_review_request_settings(organization_id,school_id,review_link,sms_text,email_subject,email_body,after_promotion,after_classes,channel,updated_by_principal_id)
      VALUES(org,school,p_input->>'reviewLink',p_input->>'smsText',p_input->>'emailSubject',p_input->>'emailBody',(p_input->>'afterPromotion')::boolean,
        (p_input->>'afterClasses')::smallint,p_input->>'channel',actor);
  ELSE
    UPDATE hon.school_review_request_settings SET review_link=p_input->>'reviewLink',sms_text=p_input->>'smsText',email_subject=p_input->>'emailSubject',
      email_body=p_input->>'emailBody',after_promotion=(p_input->>'afterPromotion')::boolean,after_classes=(p_input->>'afterClasses')::smallint,
      channel=p_input->>'channel',updated_by_principal_id=actor,version=version+1,updated_at=clock_timestamp()
    WHERE organization_id=org AND school_id=school;
  END IF;
  result:=hon.school_review_request_settings_json(org,school);
  PERFORM hon.school_social_evidence(org,school,actor,'marketing.reviews.requests.settings_saved','SCHOOL_REVIEW_REQUEST_SETTINGS',school,(result->>'version')::integer,
    jsonb_build_object('linkSet',result->'reviewLink'<>'null'::jsonb,'afterPromotion',result->'afterPromotion','afterClasses',result->'afterClasses','channel',result->'channel'),
    p_request,p_correlation);
  PERFORM hon.school_social_command_finish(org,school,actor,p_key,result);
  IF hon.require_school_social_actor(p_subject,'marketing.social.manage') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SOCIAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('record',result,'replayed',false);
END $$;

-- SEND {studentIds: 1..50 distinct ids}. Each ready, reachable student gets one queued message; the rest are reported.
CREATE FUNCTION hon.send_school_review_requests(p_subject text,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior jsonb; s jsonb; sid uuid;
  q record; recipient uuid; ch text; given text; content text; subject text; msg uuid; rid uuid; results jsonb:='[]'::jsonb; queued integer:=0;
BEGIN
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['studentIds']
    OR jsonb_typeof(p_input->'studentIds')<>'array' OR jsonb_array_length(p_input->'studentIds') NOT BETWEEN 1 AND 50
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_input->'studentIds') e WHERE jsonb_typeof(e)<>'string'
      OR (e#>>'{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    OR (SELECT count(DISTINCT e) FROM jsonb_array_elements_text(p_input->'studentIds') e)<>jsonb_array_length(p_input->'studentIds') THEN
    RAISE EXCEPTION 'REVIEW_REQUEST_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.school_social_check_call(p_request,p_correlation);
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.inbox');
  IF NOT hon.principal_has_school_permission(actor,org,school,'communication.message.queue') THEN RAISE EXCEPTION 'SOCIAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  prior:=hon.school_social_command_begin(org,school,actor,p_key,'REVIEW_REQUEST_SEND',
    encode(sha256(convert_to('marketing.reviews.requests.send:'||p_input::text,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN RETURN jsonb_build_object('record',prior,'replayed',true); END IF;
  s:=hon.school_review_request_settings_json(org,school);
  IF s->>'reviewLink' IS NULL THEN RAISE EXCEPTION 'REVIEW_REQUEST_NO_LINK' USING ERRCODE='23514'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('review-request:'||school::text,0));
  FOR sid IN SELECT (e#>>'{}')::uuid FROM jsonb_array_elements(p_input->'studentIds') WITH ORDINALITY AS t(e,n) ORDER BY n LOOP
    SELECT * INTO q FROM hon.review_request_ready(org,school,(s->>'afterPromotion')::boolean,(s->>'afterClasses')::integer) r WHERE r.student_profile_id=sid;
    IF NOT FOUND THEN results:=results||jsonb_build_array(jsonb_build_object('studentId',sid,'outcome','NOT_READY')); CONTINUE; END IF;
    recipient:=hon.review_request_recipient(org,school,q.person_id);
    ch:=hon.review_request_channel(recipient,s->>'channel');
    IF ch IS NULL THEN results:=results||jsonb_build_array(jsonb_build_object('studentId',sid,'outcome','NOT_REACHABLE')); CONTINUE; END IF;
    SELECT coalesce(nullif(btrim(left(regexp_replace(btrim(p.given_name),'[[:cntrl:]]',' ','g'),60)),''),'there') INTO given FROM hon.people p WHERE p.id=recipient;
    content:=replace(replace(CASE WHEN ch='SMS' THEN s->>'smsText' ELSE s->>'emailBody' END,'[First name]',given),'[Review link]',s->>'reviewLink');
    subject:=CASE WHEN ch='EMAIL' THEN btrim(left(replace(s->>'emailSubject','[First name]',given),150)) END;
    rid:=gen_random_uuid();
    INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,lifecycle,scheduled_at,created_by_principal_id,queued_by_principal_id,
        origin_kind,origin_id,email_subject)
      VALUES(org,school,recipient,ch::hon.communication_message_channel,left(content,4000),'QUEUED',clock_timestamp(),actor,actor,'REVIEW_REQUEST',rid,subject)
      RETURNING id INTO msg;
    INSERT INTO hon.school_review_requests(id,organization_id,school_id,student_profile_id,outcome,reason,recipient_person_id,channel,message_id,created_by_principal_id)
      VALUES(rid,org,school,sid,'QUEUED',q.reason,recipient,ch,msg,actor);
    queued:=queued+1;
    results:=results||jsonb_build_array(jsonb_build_object('studentId',sid,'outcome','QUEUED','channel',ch,'requestId',rid));
  END LOOP;
  PERFORM hon.school_social_evidence(org,school,actor,'marketing.reviews.requests.sent','SCHOOL_REVIEW_REQUEST_BATCH',gen_random_uuid(),1,
    jsonb_build_object('asked',jsonb_array_length(p_input->'studentIds'),'queued',queued),p_request,p_correlation);
  PERFORM hon.school_social_command_finish(org,school,actor,p_key,jsonb_build_object('results',results));
  IF hon.require_school_social_actor(p_subject,'marketing.social.inbox') IS DISTINCT FROM actor
    OR NOT hon.principal_has_school_permission(actor,org,school,'communication.message.queue') THEN RAISE EXCEPTION 'SOCIAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('record',jsonb_build_object('results',results),'replayed',false);
END $$;

-- SKIP {studentId}: never ask this student. A student already skipped stays skipped.
CREATE FUNCTION hon.skip_school_review_request(p_subject text,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior jsonb; sid uuid; rid uuid; result jsonb;
BEGIN
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['studentId']
    OR jsonb_typeof(p_input->'studentId')<>'string' OR (p_input->>'studentId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'REVIEW_REQUEST_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.school_social_check_call(p_request,p_correlation);
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.inbox');
  prior:=hon.school_social_command_begin(org,school,actor,p_key,'REVIEW_REQUEST_SKIP',
    encode(sha256(convert_to('marketing.reviews.requests.skip:'||p_input::text,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN RETURN jsonb_build_object('record',prior,'replayed',true); END IF;
  sid:=(p_input->>'studentId')::uuid;
  IF NOT EXISTS(SELECT 1 FROM hon.student_profiles sp WHERE sp.id=sid AND sp.organization_id=org AND sp.school_id=school) THEN
    RAISE EXCEPTION 'REVIEW_REQUEST_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('review-request:'||school::text,0));
  SELECT id INTO rid FROM hon.school_review_requests WHERE organization_id=org AND school_id=school AND student_profile_id=sid AND outcome='SKIPPED' LIMIT 1;
  IF rid IS NULL THEN
    INSERT INTO hon.school_review_requests(organization_id,school_id,student_profile_id,outcome,created_by_principal_id)
      VALUES(org,school,sid,'SKIPPED',actor) RETURNING id INTO rid;
    PERFORM hon.school_social_evidence(org,school,actor,'marketing.reviews.requests.skipped','SCHOOL_REVIEW_REQUEST',rid,1,
      jsonb_build_object('studentId',sid),p_request,p_correlation);
  END IF;
  result:=jsonb_build_object('studentId',sid,'requestId',rid,'outcome','SKIPPED');
  PERFORM hon.school_social_command_finish(org,school,actor,p_key,result);
  IF hon.require_school_social_actor(p_subject,'marketing.social.inbox') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SOCIAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('record',result,'replayed',false);
END $$;

-- Privileges: tables closed to every client role; helpers closed; four runtime entry points.
DO $$ DECLARE r text; f regprocedure; t text; BEGIN
  FOREACH t IN ARRAY ARRAY['school_review_request_settings','school_review_requests'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.review_request_text_ok(text,integer)','hon.review_request_link_ok(text)','hon.review_request_person_name(text,text)','hon.guard_school_review_requests()',
    'hon.school_review_request_settings_json(uuid,uuid)','hon.review_request_recipient(uuid,uuid,uuid)','hon.review_request_channel(uuid,text)',
    'hon.review_request_ready(uuid,uuid,boolean,integer)','hon.read_school_review_requests(text)',
    'hon.save_school_review_request_settings(text,jsonb,text,uuid,uuid)','hon.send_school_review_requests(text,jsonb,text,uuid,uuid)',
    'hon.skip_school_review_request(text,jsonb,text,uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_review_requests(text),hon.save_school_review_request_settings(text,jsonb,text,uuid,uuid),
      hon.send_school_review_requests(text,jsonb,text,uuid,uuid),hon.skip_school_review_request(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
