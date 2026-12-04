BEGIN;

-- Google reviews through Zernio, R1 (0734). Owner request 2026-12-03 (David): "review would be great. i believe zernio provide
-- this". Spec: docs/architecture/GOOGLE_REVIEWS.md §4. Builds on the 0455 Google Business Profile connection, the 0435 inbox
-- send pattern and the shared AI text proposals (0550).
-- - A Google Business Profile's inbox switch becomes its Reviews switch (0455 kept it off by table check). Ads stay off. The
--   0435 inbox receipt accepts only FACEBOOK and INSTAGRAM, so the switch never lets DMs in on a Google account.
-- - Sync: a person with marketing.social.inbox asks HON to check (at most once a minute per school). The API reads each
--   connected Google Business Profile with Reviews on from Zernio and records what it got under that sync: new reviews are
--   added, changed ones updated, nothing deleted. A Zernio failure on one account is recorded as a failure, never as "no
--   reviews". Reading needs no new server switch.
-- - Reply: one leased send at a time per review, recorded SENDING before the API calls Zernio once with the reply id as the
--   idempotency key; SENT, FAILED or UNKNOWN after. A lost answer is UNKNOWN, never resent; a person settles it. Nothing is
--   sent unless the API server has HON_ZERNIO_REVIEW_REPLY_APPROVED=true and a Zernio key; tests use the deterministic fake.
-- - Write with Marcus: the REVIEW_REPLY kind on the shared AI text proposals (built like DESIGN_DRAFT, 0705). Marcus sees the
--   stars, the review text, the reviewer's first name, the school's name and an optional staff note, and drafts a reply. The
--   draft only fills the reply box; a person sends it. Included AI (no credits).
-- - Review text is school-private here and never enters audit or outbox. No Google user id is stored.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication))
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='hon_runtime')) THEN
    RAISE EXCEPTION 'Google reviews require a restricted runtime'; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='hon.school_social_accounts'::regclass AND conname='school_social_accounts_google_business_only')
    OR to_regprocedure('hon.ai_text_begin(text,uuid,text,uuid,integer,jsonb)') IS NULL OR to_regprocedure('hon.shopify_merch_keys_are(jsonb,text[])') IS NULL
    OR to_regprocedure('hon.shopify_review_clip(text,integer)') IS NULL OR to_regprocedure('hon.school_social_command_begin(uuid,uuid,uuid,text,text,text)') IS NULL
    OR NOT EXISTS(SELECT 1 FROM hon.permissions WHERE code='ai.agent.marcus.use') OR NOT EXISTS(SELECT 1 FROM hon.permissions WHERE code='marketing.social.inbox')
    OR to_regclass('hon.school_google_reviews') IS NOT NULL THEN
    RAISE EXCEPTION '0734 requires migrations 0435, 0455, 0550, 0596, 0615 and 0635 and must apply once'; END IF;
END $$;

-- 4.1 The Reviews switch: a Google Business Profile may have its inbox (Reviews) switch on; never ads.
ALTER TABLE hon.school_social_accounts DROP CONSTRAINT school_social_accounts_google_business_only;
ALTER TABLE hon.school_social_accounts ADD CONSTRAINT school_social_accounts_google_business_no_ads CHECK (platform<>'GOOGLE_BUSINESS' OR NOT ads_enabled);

ALTER TABLE hon.school_social_commands DROP CONSTRAINT school_social_commands_operation_check;
ALTER TABLE hon.school_social_commands ADD CONSTRAINT school_social_commands_operation_check
  CHECK (operation IN ('CHANGE','POST_CREATE','POST_EDIT','POST_APPROVE','POST_CANCEL','POST_RESOLVE',
    'INBOX_REPLY','INBOX_CHANGE','INBOX_RESOLVE','INBOX_COMMENT','AD_BUDGET','AD_CREATE','AD_CANCEL','AD_START','AD_RESOLVE','AD_GOOGLE_CREATE',
    'REVIEW_REPLY','REVIEW_RESOLVE'));

-- 0734: a Google Business Profile's inbox switch is its Reviews switch; ads stay off (otherwise the 0455 version).
CREATE OR REPLACE FUNCTION hon.change_school_social_account(p_subject text,p_account uuid,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior hon.school_social_commands%ROWTYPE;
  fp text; a hon.school_social_accounts%ROWTYPE; keys text[]; result jsonb; disconnecting boolean;
BEGIN
  keys:=(SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(CASE WHEN jsonb_typeof(p_input)='object' THEN p_input ELSE '{}'::jsonb END) k);
  disconnecting:=keys IS NOT DISTINCT FROM ARRAY['disconnect','expectedVersion'];
  IF p_account IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR NOT (disconnecting OR keys IS NOT DISTINCT FROM ARRAY['adsEnabled','expectedVersion','inboxEnabled','publishEnabled'])
    OR jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number' OR (p_input->>'expectedVersion') !~ '^[1-9][0-9]{0,8}$'
    OR (disconnecting AND (p_input->'disconnect') IS DISTINCT FROM 'true'::jsonb)
    OR (NOT disconnecting AND (jsonb_typeof(p_input->'publishEnabled') IS DISTINCT FROM 'boolean' OR jsonb_typeof(p_input->'inboxEnabled') IS DISTINCT FROM 'boolean'
      OR jsonb_typeof(p_input->'adsEnabled') IS DISTINCT FROM 'boolean'))
    OR p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 200 OR btrim(p_key)<>p_key OR p_key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'SOCIAL_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.school_social_check_call(p_request,p_correlation);
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.manage');
  fp:=encode(sha256(convert_to('marketing.social.account.change:'||p_account::text||':'||p_input::text,'UTF8')),'hex');
  INSERT INTO hon.school_social_commands(organization_id,school_id,principal_id,idempotency_key,operation,fingerprint)
    VALUES(org,school,actor,p_key,'CHANGE',fp) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO prior FROM hon.school_social_commands WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=p_key FOR UPDATE;
    IF prior.fingerprint<>fp THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE='23505'; END IF;
    IF prior.response IS NULL THEN RAISE EXCEPTION 'SOCIAL_BUSY' USING ERRCODE='55P03'; END IF;
    RETURN jsonb_build_object('record',prior.response,'replayed',true);
  END IF;
  SELECT * INTO a FROM hon.school_social_accounts WHERE id=p_account AND organization_id=org AND school_id=school FOR UPDATE;
  IF a.id IS NULL THEN RAISE EXCEPTION 'SOCIAL_ACCOUNT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF a.version<>(p_input->>'expectedVersion')::integer THEN RAISE EXCEPTION 'SOCIAL_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF a.status<>'CONNECTED' THEN RAISE EXCEPTION 'SOCIAL_ACCOUNT_DISCONNECTED' USING ERRCODE='23514'; END IF;
  -- 0453: a Google Ads account only runs ads; it never publishes or reads an inbox.
  IF a.platform='GOOGLE_ADS' AND NOT disconnecting AND ((p_input->>'publishEnabled')::boolean OR (p_input->>'inboxEnabled')::boolean) THEN
    RAISE EXCEPTION 'SOCIAL_INVALID' USING ERRCODE='22023'; END IF;
  -- 0734: a Google Business Profile publishes posts and, with its inbox switch (shown as Reviews), reads and answers its
  -- Google reviews; it never runs ads.
  IF a.platform='GOOGLE_BUSINESS' AND NOT disconnecting AND (p_input->>'adsEnabled')::boolean THEN
    RAISE EXCEPTION 'SOCIAL_INVALID' USING ERRCODE='22023'; END IF;
  IF disconnecting THEN
    UPDATE hon.school_social_accounts SET status='DISCONNECTED',publish_enabled=false,inbox_enabled=false,ads_enabled=false,
      version=version+1,updated_at=clock_timestamp(),disconnected_at=clock_timestamp() WHERE id=a.id RETURNING * INTO a;
    PERFORM hon.school_social_evidence(org,school,actor,'marketing.social.account.disconnected','SCHOOL_SOCIAL_ACCOUNT',a.id,a.version,
      jsonb_build_object('platform',a.platform),p_request,p_correlation);
  ELSE
    UPDATE hon.school_social_accounts SET publish_enabled=(p_input->>'publishEnabled')::boolean,inbox_enabled=(p_input->>'inboxEnabled')::boolean,
      ads_enabled=(p_input->>'adsEnabled')::boolean,version=version+1,updated_at=clock_timestamp() WHERE id=a.id RETURNING * INTO a;
    PERFORM hon.school_social_evidence(org,school,actor,'marketing.social.account.changed','SCHOOL_SOCIAL_ACCOUNT',a.id,a.version,
      jsonb_build_object('platform',a.platform,'publishEnabled',a.publish_enabled,'inboxEnabled',a.inbox_enabled,'adsEnabled',a.ads_enabled),p_request,p_correlation);
  END IF;
  -- The provider account id leaves the database only on disconnect, so the API can ask Zernio to remove it.
  result:=hon.school_social_account_json(a)||CASE WHEN disconnecting THEN jsonb_build_object('providerAccountId',a.provider_account_id) ELSE '{}'::jsonb END;
  UPDATE hon.school_social_commands SET response=result,completed_at=clock_timestamp()
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=p_key;
  IF hon.require_school_social_actor(p_subject,'marketing.social.manage') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SOCIAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('record',result,'replayed',false);
END $$;

-- 4.2 Records.
CREATE TABLE hon.school_google_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES hon.school_social_accounts(id),
  provider_review_id text NOT NULL CHECK (provider_review_id ~ '^[0-9A-Za-z_:./-]{1,200}$'),
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  reviewer_name text NOT NULL CHECK (length(reviewer_name) BETWEEN 1 AND 120 AND btrim(reviewer_name)=reviewer_name AND reviewer_name !~ '[[:cntrl:]]'),
  body text CHECK (body IS NULL OR (length(body) BETWEEN 1 AND 4096 AND btrim(body)<>'' AND body !~ E'[\\x01-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]')),
  reviewed_at timestamptz NOT NULL,
  google_reply text CHECK (google_reply IS NULL OR (length(google_reply) BETWEEN 1 AND 4096 AND btrim(google_reply)<>'' AND google_reply !~ E'[\\x01-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]')),
  google_reply_at timestamptz,
  first_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (account_id,provider_review_id),
  UNIQUE (id,organization_id,school_id),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id),
  CHECK ((google_reply IS NULL)=(google_reply_at IS NULL))
);
CREATE INDEX school_google_reviews_school_idx ON hon.school_google_reviews (organization_id,school_id,reviewed_at DESC,id DESC);

CREATE TABLE hon.school_google_review_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL, organization_id uuid NOT NULL, school_id uuid NOT NULL,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000 AND btrim(body)<>'' AND body !~ E'[\\x01-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]'),
  status text NOT NULL CHECK (status IN ('SENDING','SENT','FAILED','UNKNOWN')),
  sent_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  resolved_by_principal_id uuid REFERENCES hon.principals(id),
  lease_token uuid NOT NULL, lease_expires_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (review_id,organization_id,school_id) REFERENCES hon.school_google_reviews(id,organization_id,school_id),
  CHECK (resolved_by_principal_id IS NULL OR status IN ('SENT','FAILED'))
);
CREATE UNIQUE INDEX school_google_review_replies_open_idx ON hon.school_google_review_replies (review_id) WHERE status='SENDING';
CREATE INDEX school_google_review_replies_review_idx ON hon.school_google_review_replies (review_id,created_at DESC,id DESC);

-- One check of the school's reviews: which accounts it covers and which were recorded or failed.
CREATE TABLE hon.school_google_review_syncs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  started_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  account_ids uuid[] NOT NULL CHECK (cardinality(account_ids) BETWEEN 1 AND 10),
  recorded_account_ids uuid[] NOT NULL DEFAULT '{}',
  failed_account_ids uuid[] NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id),
  CHECK (recorded_account_ids<@account_ids AND failed_account_ids<@account_ids AND NOT (recorded_account_ids && failed_account_ids))
);
CREATE INDEX school_google_review_syncs_school_idx ON hon.school_google_review_syncs (organization_id,school_id,created_at DESC);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['school_google_reviews','school_google_review_replies','school_google_review_syncs'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
  END LOOP;
END $$;

-- A review keeps its school, account and provider id; Google's copy (stars, words, name, time, reply) changes only with a
-- new version. A reply keeps its review, text, sender and lease and moves once SENDING -> SENT | FAILED | UNKNOWN, and
-- UNKNOWN -> SENT | FAILED only by a late answer under its own lease or a person. A sync keeps its school, person and
-- accounts and only adds recorded or failed accounts. Nothing is deleted or truncated.
CREATE FUNCTION hon.guard_school_google_reviews() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='UPDATE' AND TG_TABLE_NAME='school_google_reviews' THEN
    IF (NEW.id,NEW.organization_id,NEW.school_id,NEW.account_id,NEW.provider_review_id,NEW.first_seen_at,NEW.created_at)
      IS NOT DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.account_id,OLD.provider_review_id,OLD.first_seen_at,OLD.created_at)
      AND NEW.version=OLD.version+1 THEN RETURN NEW; END IF;
  ELSIF TG_OP='UPDATE' AND TG_TABLE_NAME='school_google_review_replies' THEN
    IF (NEW.id,NEW.review_id,NEW.organization_id,NEW.school_id,NEW.body,NEW.sent_by_principal_id,NEW.lease_token,NEW.lease_expires_at,NEW.created_at)
      IS NOT DISTINCT FROM (OLD.id,OLD.review_id,OLD.organization_id,OLD.school_id,OLD.body,OLD.sent_by_principal_id,OLD.lease_token,OLD.lease_expires_at,OLD.created_at)
      AND NEW.version=OLD.version+1 AND OLD.resolved_by_principal_id IS NULL
      AND ((OLD.status='SENDING' AND NEW.status IN ('SENT','FAILED','UNKNOWN') AND NEW.resolved_by_principal_id IS NULL)
        OR (OLD.status='UNKNOWN' AND NEW.status IN ('SENT','FAILED'))) THEN RETURN NEW; END IF;
  ELSIF TG_OP='UPDATE' AND TG_TABLE_NAME='school_google_review_syncs' THEN
    IF (NEW.id,NEW.organization_id,NEW.school_id,NEW.started_by_principal_id,NEW.account_ids,NEW.created_at)
      IS NOT DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.started_by_principal_id,OLD.account_ids,OLD.created_at)
      AND OLD.recorded_account_ids<@NEW.recorded_account_ids AND OLD.failed_account_ids<@NEW.failed_account_ids
      AND NEW.version=OLD.version+1 THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'REVIEW_RECORD_IMMUTABLE' USING ERRCODE='42501';
END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['school_google_reviews','school_google_review_replies','school_google_review_syncs'] LOOP
    EXECUTE format('CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.%I FOR EACH ROW EXECUTE FUNCTION hon.guard_school_google_reviews()',t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.%I FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_school_google_reviews()',t);
  END LOOP;
END $$;

-- Views. A SENDING reply whose lease ran out reads as UNKNOWN: it is never resent.
CREATE FUNCTION hon.school_google_review_reply_json(x hon.school_google_review_replies) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('replyId',x.id,'text',x.body,
    'status',CASE WHEN x.status='SENDING' AND x.lease_expires_at<=clock_timestamp() THEN 'UNKNOWN' ELSE x.status END,
    'resolvedByPerson',x.resolved_by_principal_id IS NOT NULL,'createdAt',hon.saas_ts(x.created_at),'version',x.version);
$$;

CREATE FUNCTION hon.school_google_review_json(r hon.school_google_reviews) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('reviewId',r.id,'accountId',r.account_id,'accountName',a.display_name,'rating',r.rating,
    'reviewerName',r.reviewer_name,'text',r.body,'reviewedAt',hon.saas_ts(r.reviewed_at),
    'googleReply',r.google_reply,'googleReplyAt',hon.saas_ts(r.google_reply_at),
    'replyOn',a.status='CONNECTED' AND a.inbox_enabled AND a.platform='GOOGLE_BUSINESS',
    'lastReply',(SELECT hon.school_google_review_reply_json(x) FROM hon.school_google_review_replies x WHERE x.review_id=r.id ORDER BY x.created_at DESC,x.id DESC LIMIT 1),
    'version',r.version)
  FROM hon.school_social_accounts a WHERE a.id=r.account_id;
$$;

-- READ {filter: ALL | NEEDS_REPLY | LOW, before?: ISO time}: at most 50 reviews, newest first, and the school's summary.
CREATE FUNCTION hon.read_school_google_reviews(p_subject text,p_filter jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); v_before timestamptz; rows jsonb; summary jsonb;
BEGIN
  IF p_filter IS NULL OR jsonb_typeof(p_filter)<>'object' OR NOT (SELECT coalesce(array_agg(k),'{}') FROM jsonb_object_keys(p_filter) k)<@ARRAY['before','filter']
    OR jsonb_typeof(p_filter->'filter') IS DISTINCT FROM 'string' OR (p_filter->>'filter') NOT IN ('ALL','NEEDS_REPLY','LOW')
    OR (p_filter ? 'before' AND (jsonb_typeof(p_filter->'before')<>'string' OR (p_filter->>'before') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$')) THEN
    RAISE EXCEPTION 'REVIEW_INVALID' USING ERRCODE='22023'; END IF;
  IF p_filter ? 'before' THEN BEGIN v_before:=(p_filter->>'before')::timestamptz; EXCEPTION WHEN others THEN RAISE EXCEPTION 'REVIEW_INVALID' USING ERRCODE='22023'; END; END IF;
  PERFORM hon.require_school_social_actor(p_subject,'marketing.social.inbox');
  SELECT coalesce(jsonb_agg(hon.school_google_review_json(x) ORDER BY x.reviewed_at DESC,x.id DESC),'[]'::jsonb) INTO rows
    FROM (SELECT * FROM hon.school_google_reviews r WHERE r.organization_id=org AND r.school_id=school
      AND (v_before IS NULL OR r.reviewed_at<v_before)
      AND (p_filter->>'filter'<>'NEEDS_REPLY' OR r.google_reply IS NULL)
      AND (p_filter->>'filter'<>'LOW' OR r.rating<=3)
      ORDER BY r.reviewed_at DESC,r.id DESC LIMIT 50) x;
  SELECT jsonb_build_object('count',count(*),'average',CASE WHEN count(*)=0 THEN NULL ELSE round(avg(r.rating)::numeric,1) END,
    'needsReply',count(*) FILTER (WHERE r.google_reply IS NULL),
    'stars',jsonb_build_array(count(*) FILTER (WHERE r.rating=1),count(*) FILTER (WHERE r.rating=2),count(*) FILTER (WHERE r.rating=3),
      count(*) FILTER (WHERE r.rating=4),count(*) FILTER (WHERE r.rating=5)))
    INTO summary FROM hon.school_google_reviews r WHERE r.organization_id=org AND r.school_id=school;
  RETURN jsonb_build_object('reviews',rows,'summary',summary,
    'profiles',(SELECT count(*) FROM hon.school_social_accounts a WHERE a.organization_id=org AND a.school_id=school AND a.platform='GOOGLE_BUSINESS' AND a.status='CONNECTED'),
    'profilesWithReviewsOn',(SELECT count(*) FROM hon.school_social_accounts a WHERE a.organization_id=org AND a.school_id=school AND a.platform='GOOGLE_BUSINESS' AND a.status='CONNECTED' AND a.inbox_enabled),
    'lastCheckedAt',(SELECT hon.saas_ts(max(s.created_at)) FROM hon.school_google_review_syncs s WHERE s.organization_id=org AND s.school_id=school),
    'checkedAt',hon.saas_ts(clock_timestamp()));
END $$;

-- SYNC start: at most once a minute per school. Answers the accounts to read (CONNECTED Google Business Profiles with
-- Reviews on), or recent=true with none when the last check was under a minute ago. No accounts: nothing is recorded.
CREATE FUNCTION hon.start_school_google_review_sync(p_subject text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; s hon.school_google_review_syncs%ROWTYPE; ids uuid[]; accounts jsonb;
BEGIN
  PERFORM hon.school_social_check_call(p_request,p_correlation);
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.inbox');
  PERFORM pg_advisory_xact_lock(hashtextextended('school-google-review-sync:'||school::text,0));
  IF EXISTS(SELECT 1 FROM hon.school_google_review_syncs x WHERE x.organization_id=org AND x.school_id=school AND x.created_at>clock_timestamp()-interval '60 seconds') THEN
    RETURN jsonb_build_object('syncId',NULL,'recent',true,'accounts','[]'::jsonb); END IF;
  SELECT array_agg(a.id ORDER BY a.id),coalesce(jsonb_agg(jsonb_build_object('accountId',a.id,'providerAccountId',a.provider_account_id) ORDER BY a.id),'[]'::jsonb)
    INTO ids,accounts FROM (SELECT * FROM hon.school_social_accounts a WHERE a.organization_id=org AND a.school_id=school AND a.platform='GOOGLE_BUSINESS'
      AND a.status='CONNECTED' AND a.inbox_enabled ORDER BY a.id LIMIT 10) a;
  IF ids IS NULL THEN RETURN jsonb_build_object('syncId',NULL,'recent',false,'accounts','[]'::jsonb); END IF;
  INSERT INTO hon.school_google_review_syncs(organization_id,school_id,started_by_principal_id,account_ids) VALUES(org,school,actor,ids) RETURNING * INTO s;
  PERFORM hon.school_social_evidence(org,school,actor,'marketing.reviews.sync_started','SCHOOL_GOOGLE_REVIEW_SYNC',s.id,s.version,
    jsonb_build_object('accounts',cardinality(ids)),p_request,p_correlation);
  IF hon.require_school_social_actor(p_subject,'marketing.social.inbox') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SOCIAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('syncId',s.id,'recent',false,'accounts',accounts);
END $$;

-- SYNC record: what Zernio answered for one account of the sync (p_reviews NULL = the read failed). Only the person who
-- started it, within 5 minutes, once per account, for an account still CONNECTED with Reviews on at this school.
-- Each review {providerReviewId, rating 1-5, reviewerName, body|null, reviewedAt, replyText|null, replyAt|null}, at most 200.
CREATE FUNCTION hon.record_school_google_reviews(p_subject text,p_sync uuid,p_account uuid,p_reviews jsonb,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; s hon.school_google_review_syncs%ROWTYPE;
  a hon.school_social_accounts%ROWTYPE; e jsonb; r hon.school_google_reviews%ROWTYPE; added integer:=0; changed integer:=0;
  v_at timestamptz; v_reply_at timestamptz; v_body text; v_reply text; now_at timestamptz:=clock_timestamp(); k text;
BEGIN
  IF p_sync IS NULL OR p_account IS NULL OR (p_reviews IS NOT NULL AND (jsonb_typeof(p_reviews)<>'array' OR jsonb_array_length(p_reviews)>200)) THEN
    RAISE EXCEPTION 'REVIEW_INVALID' USING ERRCODE='22023'; END IF;
  -- Every element is checked before anything is written.
  FOR e IN SELECT * FROM jsonb_array_elements(coalesce(p_reviews,'[]'::jsonb)) LOOP
    IF NOT hon.shopify_merch_keys_are(e,ARRAY['body','providerReviewId','rating','replyAt','replyText','reviewedAt','reviewerName'])
      OR jsonb_typeof(e->'providerReviewId') IS DISTINCT FROM 'string' OR (e->>'providerReviewId') !~ '^[0-9A-Za-z_:./-]{1,200}$'
      OR jsonb_typeof(e->'rating') IS DISTINCT FROM 'number' OR (e->>'rating') !~ '^[1-5]$'
      OR jsonb_typeof(e->'reviewerName') IS DISTINCT FROM 'string' OR length(e->>'reviewerName') NOT BETWEEN 1 AND 120
      OR btrim(e->>'reviewerName')<>(e->>'reviewerName') OR (e->>'reviewerName') ~ '[[:cntrl:]]'
      OR jsonb_typeof(e->'body') NOT IN ('string','null') OR jsonb_typeof(e->'replyText') NOT IN ('string','null')
      OR jsonb_typeof(e->'reviewedAt') IS DISTINCT FROM 'string' OR (e->>'reviewedAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$'
      OR (jsonb_typeof(e->'replyText')='string') IS DISTINCT FROM (jsonb_typeof(e->'replyAt')='string')
      OR (jsonb_typeof(e->'replyAt')='string' AND (e->>'replyAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$') THEN
      RAISE EXCEPTION 'REVIEW_INVALID' USING ERRCODE='22023'; END IF;
    FOREACH k IN ARRAY ARRAY['body','replyText'] LOOP
      IF jsonb_typeof(e->k)='string' AND (length(e->>k) NOT BETWEEN 1 AND 4096 OR btrim(e->>k)='' OR (e->>k) ~ E'[\\x01-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]') THEN
        RAISE EXCEPTION 'REVIEW_INVALID' USING ERRCODE='22023'; END IF;
    END LOOP;
  END LOOP;
  PERFORM hon.school_social_check_call(p_request,p_correlation);
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.inbox');
  SELECT * INTO s FROM hon.school_google_review_syncs x WHERE x.id=p_sync AND x.organization_id=org AND x.school_id=school FOR UPDATE;
  IF s.id IS NULL OR s.started_by_principal_id<>actor OR s.created_at<=now_at-interval '5 minutes' OR NOT p_account=ANY(s.account_ids) THEN
    RAISE EXCEPTION 'REVIEW_SYNC_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF p_account=ANY(s.recorded_account_ids) OR p_account=ANY(s.failed_account_ids) THEN RAISE EXCEPTION 'REVIEW_SYNC_STATE' USING ERRCODE='55000'; END IF;
  SELECT * INTO a FROM hon.school_social_accounts x WHERE x.id=p_account AND x.organization_id=org AND x.school_id=school FOR SHARE;
  IF p_reviews IS NULL OR a.id IS NULL OR a.platform<>'GOOGLE_BUSINESS' OR a.status<>'CONNECTED' OR NOT a.inbox_enabled THEN
    UPDATE hon.school_google_review_syncs SET failed_account_ids=failed_account_ids||p_account,version=version+1,updated_at=now_at WHERE id=s.id RETURNING * INTO s;
    PERFORM hon.school_social_evidence(org,school,actor,'marketing.reviews.sync_failed','SCHOOL_GOOGLE_REVIEW_SYNC',s.id,s.version,
      jsonb_build_object('accountId',p_account,'reason',CASE WHEN p_reviews IS NULL THEN 'PROVIDER' ELSE 'ACCOUNT_OFF' END),p_request,p_correlation);
    RETURN jsonb_build_object('outcome',CASE WHEN p_reviews IS NULL THEN 'FAILED' ELSE 'SKIPPED' END,'added',0,'changed',0);
  END IF;
  FOR e IN SELECT * FROM jsonb_array_elements(p_reviews) LOOP
    BEGIN v_at:=(e->>'reviewedAt')::timestamptz; v_reply_at:=(e->>'replyAt')::timestamptz;
    EXCEPTION WHEN others THEN RAISE EXCEPTION 'REVIEW_INVALID' USING ERRCODE='22023'; END;
    -- A provider time in the future is replaced by now.
    v_at:=least(v_at,now_at); IF v_reply_at IS NOT NULL THEN v_reply_at:=least(v_reply_at,now_at); END IF;
    v_body:=e->>'body'; v_reply:=e->>'replyText';
    SELECT * INTO r FROM hon.school_google_reviews x WHERE x.account_id=a.id AND x.provider_review_id=e->>'providerReviewId' FOR UPDATE;
    IF r.id IS NULL THEN
      INSERT INTO hon.school_google_reviews(organization_id,school_id,account_id,provider_review_id,rating,reviewer_name,body,reviewed_at,google_reply,google_reply_at)
        VALUES(org,school,a.id,e->>'providerReviewId',(e->>'rating')::smallint,e->>'reviewerName',v_body,v_at,v_reply,v_reply_at);
      added:=added+1;
    ELSIF (r.rating,r.reviewer_name,r.body,r.reviewed_at,r.google_reply) IS DISTINCT FROM ((e->>'rating')::smallint,e->>'reviewerName',v_body,v_at,v_reply) THEN
      UPDATE hon.school_google_reviews x SET rating=(e->>'rating')::smallint,reviewer_name=e->>'reviewerName',body=v_body,reviewed_at=v_at,
        google_reply=v_reply,google_reply_at=v_reply_at,version=x.version+1,updated_at=now_at WHERE x.id=r.id;
      changed:=changed+1;
    END IF;
    r:=NULL;
  END LOOP;
  UPDATE hon.school_google_review_syncs SET recorded_account_ids=recorded_account_ids||p_account,version=version+1,updated_at=now_at WHERE id=s.id RETURNING * INTO s;
  PERFORM hon.school_social_evidence(org,school,actor,'marketing.reviews.synced','SCHOOL_GOOGLE_REVIEW_SYNC',s.id,s.version,
    jsonb_build_object('accountId',a.id,'added',added,'changed',changed),p_request,p_correlation);
  IF hon.require_school_social_actor(p_subject,'marketing.social.inbox') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SOCIAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('outcome','RECORDED','added',added,'changed',changed);
END $$;

CREATE FUNCTION hon.school_google_review_at(p_org uuid,p_school uuid,p_review uuid) RETURNS hon.school_google_reviews
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,hon AS $$
DECLARE r hon.school_google_reviews%ROWTYPE;
BEGIN
  SELECT * INTO r FROM hon.school_google_reviews WHERE id=p_review AND organization_id=p_org AND school_id=p_school FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'REVIEW_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN r;
END $$;

-- REPLY {text}: records the reply as SENDING under a 60-second lease and hands the API what Zernio needs to send it once.
-- A replay returns the recorded reply with no send. The account must still be CONNECTED with Reviews on, and no other reply
-- to this review may be in flight. Google keeps one owner reply, so a new reply replaces the one shown.
CREATE FUNCTION hon.start_school_google_review_reply(p_subject text,p_review uuid,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior jsonb; r hon.school_google_reviews%ROWTYPE;
  a hon.school_social_accounts%ROWTYPE; x hon.school_google_review_replies%ROWTYPE; at timestamptz:=clock_timestamp(); result jsonb;
BEGIN
  IF p_review IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['text']
    OR jsonb_typeof(p_input->'text') IS DISTINCT FROM 'string' OR length(p_input->>'text') NOT BETWEEN 1 AND 4000 OR btrim(p_input->>'text')=''
    OR (p_input->>'text') ~ E'[\\x01-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]' THEN RAISE EXCEPTION 'REVIEW_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.school_social_check_call(p_request,p_correlation);
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.inbox');
  prior:=hon.school_social_command_begin(org,school,actor,p_key,'REVIEW_REPLY',
    encode(sha256(convert_to('marketing.reviews.reply:'||p_review::text||':'||p_input::text,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN RETURN jsonb_build_object('record',prior,'replayed',true); END IF;
  r:=hon.school_google_review_at(org,school,p_review);
  SELECT * INTO a FROM hon.school_social_accounts WHERE id=r.account_id FOR SHARE;
  IF a.platform<>'GOOGLE_BUSINESS' OR a.status<>'CONNECTED' OR NOT a.inbox_enabled OR a.organization_id<>org OR a.school_id<>school THEN
    RAISE EXCEPTION 'REVIEW_REPLIES_OFF' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM hon.school_google_review_replies y WHERE y.review_id=r.id AND y.status='SENDING' AND y.lease_expires_at>at) THEN
    RAISE EXCEPTION 'REVIEW_BUSY' USING ERRCODE='55P03'; END IF;
  -- An earlier reply whose lease ran out without an answer becomes UNKNOWN before the next one starts.
  UPDATE hon.school_google_review_replies SET status='UNKNOWN',version=version+1,updated_at=at WHERE review_id=r.id AND status='SENDING';
  INSERT INTO hon.school_google_review_replies(review_id,organization_id,school_id,body,status,sent_by_principal_id,lease_token,lease_expires_at)
    VALUES(r.id,org,school,p_input->>'text','SENDING',actor,gen_random_uuid(),at+interval '60 seconds') RETURNING * INTO x;
  PERFORM hon.school_social_evidence(org,school,actor,'marketing.reviews.reply_started','SCHOOL_GOOGLE_REVIEW_REPLY',x.id,x.version,
    jsonb_build_object('reviewId',r.id),p_request,p_correlation);
  result:=jsonb_build_object('review',hon.school_google_review_json(r),'reply',hon.school_google_review_reply_json(x));
  PERFORM hon.school_social_command_finish(org,school,actor,p_key,result);
  IF hon.require_school_social_actor(p_subject,'marketing.social.inbox') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SOCIAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('record',result,'replayed',false,'send',jsonb_build_object('replyId',x.id,'leaseToken',x.lease_token,
    'providerAccountId',a.provider_account_id,'providerReviewId',r.provider_review_id));
END $$;

-- RESULT of one reply send: SENT, FAILED or UNKNOWN, only under that reply's own lease token and only while it is SENDING
-- or UNKNOWN (a late answer). SENT makes the reply the one Google shows.
CREATE FUNCTION hon.record_school_google_review_reply_result(p_subject text,p_reply uuid,p_lease_token uuid,p_outcome text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; x hon.school_google_review_replies%ROWTYPE;
  r hon.school_google_reviews%ROWTYPE; accepted boolean:=false;
BEGIN
  IF p_reply IS NULL OR p_lease_token IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('SENT','FAILED','UNKNOWN') THEN RAISE EXCEPTION 'REVIEW_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.school_social_check_call(p_request,p_correlation);
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.inbox');
  -- Lock order: the review, then its reply (the order start takes).
  SELECT * INTO x FROM hon.school_google_review_replies WHERE id=p_reply AND organization_id=org AND school_id=school;
  IF x.id IS NULL THEN RAISE EXCEPTION 'REVIEW_REPLY_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  r:=hon.school_google_review_at(org,school,x.review_id);
  SELECT * INTO x FROM hon.school_google_review_replies WHERE id=p_reply FOR UPDATE;
  IF x.lease_token=p_lease_token AND x.resolved_by_principal_id IS NULL AND (x.status='SENDING' OR (x.status='UNKNOWN' AND p_outcome<>'UNKNOWN')) AND p_outcome<>x.status THEN
    UPDATE hon.school_google_review_replies SET status=p_outcome,version=version+1,updated_at=clock_timestamp() WHERE id=x.id RETURNING * INTO x;
    IF x.status='SENT' THEN
      UPDATE hon.school_google_reviews SET google_reply=x.body,google_reply_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp() WHERE id=r.id RETURNING * INTO r;
    END IF;
    PERFORM hon.school_social_evidence(org,school,actor,'marketing.reviews.reply_'||lower(x.status),'SCHOOL_GOOGLE_REVIEW_REPLY',x.id,x.version,
      jsonb_build_object('reviewId',r.id),p_request,p_correlation);
    accepted:=true;
  END IF;
  RETURN jsonb_build_object('review',hon.school_google_review_json(r),'reply',hon.school_google_review_reply_json(x),'accepted',accepted);
END $$;

-- RESOLVE an UNKNOWN reply {outcome: SENT | NOT_SENT, expectedVersion}: a person checked the review on Google. HON never
-- resends it either way. A SENDING reply whose lease ran out counts as UNKNOWN.
CREATE FUNCTION hon.resolve_school_google_review_reply(p_subject text,p_reply uuid,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior jsonb; x hon.school_google_review_replies%ROWTYPE;
  r hon.school_google_reviews%ROWTYPE; result jsonb;
BEGIN
  IF p_reply IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['expectedVersion','outcome']
    OR jsonb_typeof(p_input->'outcome') IS DISTINCT FROM 'string' OR (p_input->>'outcome') NOT IN ('SENT','NOT_SENT')
    OR jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number' OR (p_input->>'expectedVersion') !~ '^[1-9][0-9]{0,8}$' THEN
    RAISE EXCEPTION 'REVIEW_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.school_social_check_call(p_request,p_correlation);
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.inbox');
  prior:=hon.school_social_command_begin(org,school,actor,p_key,'REVIEW_RESOLVE',
    encode(sha256(convert_to('marketing.reviews.resolve:'||p_reply::text||':'||p_input::text,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN RETURN jsonb_build_object('record',prior,'replayed',true); END IF;
  SELECT * INTO x FROM hon.school_google_review_replies WHERE id=p_reply AND organization_id=org AND school_id=school;
  IF x.id IS NULL THEN RAISE EXCEPTION 'REVIEW_REPLY_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  r:=hon.school_google_review_at(org,school,x.review_id);
  SELECT * INTO x FROM hon.school_google_review_replies WHERE id=p_reply FOR UPDATE;
  IF x.version<>(p_input->>'expectedVersion')::integer THEN RAISE EXCEPTION 'REVIEW_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF NOT (x.status='UNKNOWN' OR (x.status='SENDING' AND x.lease_expires_at<=clock_timestamp())) OR x.resolved_by_principal_id IS NOT NULL THEN
    RAISE EXCEPTION 'REVIEW_REPLY_STATE' USING ERRCODE='55000'; END IF;
  IF x.status='SENDING' THEN
    UPDATE hon.school_google_review_replies SET status='UNKNOWN',version=version+1,updated_at=clock_timestamp() WHERE id=x.id RETURNING * INTO x;
  END IF;
  UPDATE hon.school_google_review_replies SET status=CASE WHEN p_input->>'outcome'='SENT' THEN 'SENT' ELSE 'FAILED' END,resolved_by_principal_id=actor,
    version=version+1,updated_at=clock_timestamp() WHERE id=x.id RETURNING * INTO x;
  IF x.status='SENT' THEN
    UPDATE hon.school_google_reviews SET google_reply=x.body,google_reply_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp() WHERE id=r.id RETURNING * INTO r;
  END IF;
  PERFORM hon.school_social_evidence(org,school,actor,'marketing.reviews.reply_resolved','SCHOOL_GOOGLE_REVIEW_REPLY',x.id,x.version,
    jsonb_build_object('reviewId',r.id,'status',x.status),p_request,p_correlation);
  result:=jsonb_build_object('review',hon.school_google_review_json(r),'reply',hon.school_google_review_reply_json(x));
  PERFORM hon.school_social_command_finish(org,school,actor,p_key,result);
  IF hon.require_school_social_actor(p_subject,'marketing.social.inbox') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SOCIAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('record',result,'replayed',false);
END $$;

-- 4.3 step 5: Write with Marcus (REVIEW_REPLY on the shared AI text proposals, 0550).
INSERT INTO hon.ai_text_kinds(kind,agent_key,task_class,input_budget,output_budget,max_cost_microunits,max_result_bytes,caller,subject_type,usage_agent)
  VALUES ('REVIEW_REPLY','marcus','DRAFT_MARKETING',6000,1500,30000,4096,'HUMAN_UI','SCHOOL','MARKETING');

-- {reply}: 1 to 1,000 characters of safe text, no links, email addresses, phone numbers or < >.
CREATE FUNCTION hon.review_reply_draft_ok(r jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT hon.shopify_merch_keys_are(r,ARRAY['reply']) AND jsonb_typeof(r->'reply')='string'
    AND length(r->>'reply') BETWEEN 1 AND 1000 AND (r->>'reply')=btrim(r->>'reply') AND hon.marketing_safe_text(r->>'reply',1000)
    AND (r->>'reply') !~ '[<>]' AND (r->>'reply') !~* '(https?://|www\.|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]|[0-9][0-9 ().-]{7,}[0-9])'
$$;
-- {reviewId, note?}: the review to answer and an optional staff note (safe text up to 300 characters).
CREATE FUNCTION hon.review_reply_brief_ok(p jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_typeof(p)='object' AND (hon.shopify_merch_keys_are(p,ARRAY['reviewId']) OR hon.shopify_merch_keys_are(p,ARRAY['note','reviewId']))
    AND jsonb_typeof(p->'reviewId')='string' AND (p->>'reviewId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND (NOT p ? 'note' OR (jsonb_typeof(p->'note')='string' AND (p->>'note')=btrim(p->>'note') AND hon.marketing_safe_text(p->>'note',300)))
$$;

-- Who may ask Marcus: the reviews rule (direct human, marketing.social.inbox at the session school), AI planning, Marcus
-- switched on for the person, and an active Complete plan.
CREATE FUNCTION hon.review_reply_ai_actor(p_subject text) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid; school uuid; actor uuid;
BEGIN
  PERFORM hon.require_tenant_context();
  org:=hon.current_organization_id(); school:=hon.current_school_id();
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.inbox');
  IF actor IS NULL OR NOT hon.principal_has_school_permission(actor,org,school,'ai.invocation.plan')
    OR NOT coalesce(hon.principal_has_school_permission(actor,org,school,'ai.agent.marcus.use'),false)
    OR NOT EXISTS(SELECT 1 FROM hon.organization_entitlements e WHERE e.organization_id=org AND e.tier='COMPLETE' AND e.status='ACTIVE'
      AND e.effective_from<=clock_timestamp() AND (e.effective_until IS NULL OR e.effective_until>clock_timestamp())) THEN
    RAISE EXCEPTION 'REVIEW_REPLY_AI_FORBIDDEN' USING ERRCODE='42501';
  END IF;
  RETURN actor;
END $$;

-- What Marcus sees: the stars, the review text (cut to 3,000 bytes, never mid-character), the reviewer's first name, the
-- school's name and the note. Nothing else about the school, its students or families.
CREATE FUNCTION hon.review_reply_facts(p_brief jsonb) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('stars',r.rating,'review',coalesce(hon.shopify_review_clip(regexp_replace(r.body,'[<>]','','g'),3000),''),
    'reviewerFirstName',hon.shopify_review_clip(regexp_replace(split_part(r.reviewer_name,' ',1),'[[:cntrl:]<>]','','g'),60),
    'schoolName',coalesce((SELECT hon.shopify_review_clip(regexp_replace(s.name,'[[:cntrl:]<>]','','g'),120) FROM hon.schools s
      WHERE s.id=r.school_id AND s.organization_id=r.organization_id),''),
    'note',coalesce(p_brief->>'note',''))
  FROM hon.school_google_reviews r
  WHERE r.id=(p_brief->>'reviewId')::uuid AND r.organization_id=hon.current_organization_id() AND r.school_id=hon.current_school_id()
$$;

CREATE FUNCTION hon.review_reply_view(p_id uuid,p_actor uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('id',i.id,'status',CASE WHEN i.status='SENDING' AND i.updated_at<clock_timestamp()-interval '90 seconds' THEN 'UNKNOWN' ELSE i.status END,
    'reason',i.reason,'reviewId',i.request->>'reviewId','mine',i.requested_by=p_actor,
    'draft',CASE WHEN i.status IN ('RESULT_RECORDED','APPLIED') THEN i.result END,
    'problems',coalesce(i.result_problems,'[]'::jsonb),
    'createdAt',to_char(i.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt',to_char(i.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  FROM hon.ai_text_proposals i
  WHERE i.id=p_id AND i.kind='REVIEW_REPLY' AND i.organization_id=hon.current_organization_id() AND i.school_id=hon.current_school_id()
$$;

CREATE FUNCTION hon.begin_review_reply_draft(p_subject text,p_input jsonb,p_key uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.review_reply_ai_actor(p_subject); pid uuid;
BEGIN
  IF p_key IS NULL OR NOT coalesce(hon.review_reply_brief_ok(p_input),false) THEN RAISE EXCEPTION 'REVIEW_REPLY_INVALID' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.school_google_reviews r WHERE r.id=(p_input->>'reviewId')::uuid AND r.organization_id=hon.current_organization_id()
    AND r.school_id=hon.current_school_id()) THEN RAISE EXCEPTION 'REVIEW_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  pid:=hon.ai_text_begin('REVIEW_REPLY',actor,actor::text||':'||p_key::text,hon.current_school_id(),NULL,p_input);
  RETURN hon.review_reply_view(pid,actor);
END $$;

CREATE FUNCTION hon.plan_review_reply_draft(p_subject text,p_id uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.review_reply_ai_actor(p_subject);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.ai_text_proposals WHERE id=p_id AND kind='REVIEW_REPLY' AND organization_id=hon.current_organization_id()
    AND school_id=hon.current_school_id()) THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN hon.ai_text_planning_reference(p_id,actor);
END $$;

-- The final claim: the organization budget lock FIRST (0194 order), then authority, the core claim, the facts.
CREATE FUNCTION hon.prepare_review_reply_draft(p_subject text,p_id uuid,p_plan uuid,p_ready boolean) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE budget_locked boolean:=hon.ai_budget_lock(hon.current_organization_id()); actor uuid:=hon.review_reply_ai_actor(p_subject);
  i hon.ai_text_proposals%ROWTYPE; inv jsonb; facts jsonb;
BEGIN
  i:=hon.ai_text_row(p_id,actor);
  IF i.kind<>'REVIEW_REPLY' THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  facts:=hon.review_reply_facts(i.request);
  IF facts IS NULL THEN RAISE EXCEPTION 'REVIEW_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  inv:=hon.ai_text_prepare(p_id,actor,p_plan,p_ready,NULL);
  IF inv IS NULL THEN RETURN NULL; END IF;
  RETURN inv||jsonb_build_object('request',facts::text);
END $$;

-- Outcome writers resolve the human requester only (0193 evidence rule): a call in flight when access lapsed still records.
CREATE FUNCTION hon.fail_review_reply_draft(p_subject text,p_id uuid,p_outcome text,p_reason text) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.ai_evidence_actor(p_subject);
BEGIN
  IF p_subject IS DISTINCT FROM current_setting('app.hon_external_subject',true) THEN RAISE EXCEPTION 'AI_EVIDENCE_HUMAN_REQUIRED' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.ai_text_proposals WHERE id=p_id AND kind='REVIEW_REPLY') THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM hon.ai_text_fail(p_id,actor,p_outcome,p_reason);
END $$;

-- p_result = {usage, proposal, problems}. A proposal outside the closed shape is stored empty and rejected.
CREATE FUNCTION hon.record_review_reply_draft(p_subject text,p_id uuid,p_result jsonb) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.ai_evidence_actor(p_subject); proposal jsonb; problems jsonb; status text;
BEGIN
  IF p_subject IS DISTINCT FROM current_setting('app.hon_external_subject',true) THEN RAISE EXCEPTION 'AI_EVIDENCE_HUMAN_REQUIRED' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.ai_text_proposals WHERE id=p_id AND kind='REVIEW_REPLY') THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF NOT hon.shopify_merch_keys_are(p_result,ARRAY['problems','proposal','usage']) THEN RAISE EXCEPTION 'INVALID_AI_TEXT_RESULT' USING ERRCODE='22023'; END IF;
  proposal:=p_result->'proposal'; problems:=p_result->'problems';
  IF NOT coalesce(hon.review_reply_draft_ok(proposal),false) THEN
    proposal:=jsonb_build_object('reply','');
    problems:=CASE WHEN jsonb_typeof(problems)='array' THEN problems ELSE '[]'::jsonb END||to_jsonb('The answer was not a review reply.'::text);
  END IF;
  status:=hon.ai_text_record(p_id,actor,p_result->'usage',proposal,problems);
  RETURN hon.review_reply_view(p_id,actor)||jsonb_build_object('recorded',status);
END $$;

-- One draft by id, for anyone who may answer reviews here.
CREATE FUNCTION hon.read_review_reply_draft(p_subject text,p_id uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.require_school_social_actor(p_subject,'marketing.social.inbox'); v jsonb;
BEGIN
  v:=hon.review_reply_view(p_id,actor);
  IF v IS NULL THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN v;
END $$;

-- APPLIED once the requester put the draft in the reply box, or DISMISSED. The requester only.
CREATE FUNCTION hon.close_review_reply_draft(p_subject text,p_id uuid,p_status text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.require_school_social_actor(p_subject,'marketing.social.inbox');
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.ai_text_proposals WHERE id=p_id AND kind='REVIEW_REPLY') THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM hon.ai_text_close(p_id,actor,p_status);
  RETURN hon.review_reply_view(p_id,actor);
END $$;

-- Privileges: deny first, then exactly the runtime entry points.
DO $$ DECLARE r text; t text; f regprocedure; BEGIN
  FOREACH t IN ARRAY ARRAY['school_google_reviews','school_google_review_replies','school_google_review_syncs'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','hon_communication_worker','anon','authenticated','service_role','hon_outbox_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_google_reviews()','hon.school_google_review_reply_json(hon.school_google_review_replies)',
    'hon.school_google_review_json(hon.school_google_reviews)','hon.read_school_google_reviews(text,jsonb)','hon.start_school_google_review_sync(text,uuid,uuid)',
    'hon.record_school_google_reviews(text,uuid,uuid,jsonb,uuid,uuid)','hon.school_google_review_at(uuid,uuid,uuid)',
    'hon.start_school_google_review_reply(text,uuid,jsonb,text,uuid,uuid)','hon.record_school_google_review_reply_result(text,uuid,uuid,text,uuid,uuid)',
    'hon.resolve_school_google_review_reply(text,uuid,jsonb,text,uuid,uuid)','hon.review_reply_draft_ok(jsonb)','hon.review_reply_brief_ok(jsonb)',
    'hon.review_reply_ai_actor(text)','hon.review_reply_facts(jsonb)','hon.review_reply_view(uuid,uuid)','hon.begin_review_reply_draft(text,jsonb,uuid)',
    'hon.plan_review_reply_draft(text,uuid)','hon.prepare_review_reply_draft(text,uuid,uuid,boolean)','hon.fail_review_reply_draft(text,uuid,text,text)',
    'hon.record_review_reply_draft(text,uuid,jsonb)','hon.read_review_reply_draft(text,uuid)','hon.close_review_reply_draft(text,uuid,text)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','hon_communication_worker','anon','authenticated','service_role','hon_outbox_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_google_reviews(text,jsonb),hon.start_school_google_review_sync(text,uuid,uuid),
      hon.record_school_google_reviews(text,uuid,uuid,jsonb,uuid,uuid),hon.start_school_google_review_reply(text,uuid,jsonb,text,uuid,uuid),
      hon.record_school_google_review_reply_result(text,uuid,uuid,text,uuid,uuid),hon.resolve_school_google_review_reply(text,uuid,jsonb,text,uuid,uuid),
      hon.begin_review_reply_draft(text,jsonb,uuid),hon.plan_review_reply_draft(text,uuid),hon.prepare_review_reply_draft(text,uuid,uuid,boolean),
      hon.fail_review_reply_draft(text,uuid,text,text),hon.record_review_reply_draft(text,uuid,jsonb),hon.read_review_reply_draft(text,uuid),
      hon.close_review_reply_draft(text,uuid,text) TO hon_runtime;
  END IF;
END $$;

COMMIT;
