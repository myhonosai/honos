BEGIN;

-- 0723 HQ Creative Studio avatars (coordinator-allocated 2026-12-02). Provider-free: nothing here calls a provider,
-- charges a card, changes a school wallet or activates a program.
--
-- Owner decisions: David 2026-11-29 "HQ first, schools after" and "HON should keep avatar saved so it could be use across
-- all platforms". HQ gets the same two avatar pieces schools have (0276 looks, 0277 talking videos), paid from the HQ
-- creative budget (0253/0702) instead of a school wallet:
--   HA1  An HQ avatar is HON's own presenter look (name, style, description), made by exactly ONE HQ generation (0253) of
--        the operation avatar.create at the published rate (IMAGE, 1 unit, PORTRAIT). create_hq_creative_avatar calls the
--        unchanged create_hq_creative_generation, so HQ marketing authority, the platform creative pause, the provider
--        check, the published rate, the HQ month cap, the 3-in-progress cap and authority finality all apply. Its status is
--        derived from that generation, so a result recorded by the 0718 worker or an HQ owner resolution shows up as is.
--   HA2  An HQ avatar video is a READY HQ avatar speaking a short script: ONE HQ generation of avatar.video (VIDEO, one
--        unit per second, 5..60 seconds, same as schools).
--   HA3  avatar.* HQ generations exist only with their avatar or avatar-video record: a deferred constraint trigger refuses
--        any other at commit, so the generic HQ entry point can never create an orphan avatar charge.
--   HA4  Fair use: at most 12 HQ avatars that are not failed or resolved not charged.
--   HA5  The avatar's picture is the avatar.create generation's own stored asset (0718 HQ storage); the API sends it to a
--        talking-video model only through a short signed link and only once the HQ owner approved it.
-- Records are immutable. Private forced-RLS tables; four runtime entry points.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HQ Creative Studio avatars require a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.create_hq_creative_generation(text,jsonb,jsonb,uuid)') IS NULL
    OR to_regprocedure('hon.hq_creative_generation_json(hon.hq_creative_generations)') IS NULL
    OR to_regprocedure('hon.creative_avatar_name_ok(text)') IS NULL OR to_regclass('hon.hq_creative_stored_objects') IS NULL THEN
    RAISE EXCEPTION '0723 requires 0253, 0276 and 0718';
  END IF;
END $$;

CREATE TABLE hon.hq_creative_avatars (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  idempotency_key uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  name text NOT NULL CHECK (hon.creative_avatar_name_ok(name)),
  style text NOT NULL CHECK (style IN ('REALISTIC','ILLUSTRATED','CHIBI')),
  description text NOT NULL CHECK (hon.creative_prompt_ok(description)),
  generation_id uuid NOT NULL UNIQUE REFERENCES hon.hq_creative_generations(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  UNIQUE (created_by, idempotency_key)
);
CREATE INDEX hq_creative_avatars_created ON hon.hq_creative_avatars (created_at DESC, id DESC);

CREATE TABLE hon.hq_creative_avatar_videos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  avatar_id uuid NOT NULL REFERENCES hon.hq_creative_avatars(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  idempotency_key uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  script text NOT NULL CHECK (hon.creative_prompt_ok(script)),
  seconds integer NOT NULL CHECK (seconds BETWEEN 5 AND 60),
  format text NOT NULL CHECK (format IN ('SQUARE','PORTRAIT','LANDSCAPE')),
  generation_id uuid NOT NULL UNIQUE REFERENCES hon.hq_creative_generations(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  UNIQUE (created_by, idempotency_key)
);
CREATE INDEX hq_creative_avatar_videos_created ON hon.hq_creative_avatar_videos (created_at DESC, id DESC);

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.hq_creative_avatars FOR EACH ROW EXECUTE FUNCTION hon.guard_hq_creative_evidence();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.hq_creative_avatars FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_hq_creative_evidence();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.hq_creative_avatar_videos FOR EACH ROW EXECUTE FUNCTION hon.guard_hq_creative_evidence();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.hq_creative_avatar_videos FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_hq_creative_evidence();

-- HA3. Deferred to commit, so a wrapper inserts the generation first and its record second; SECURITY DEFINER because it
-- fires at commit, outside the definer wrapper.
CREATE FUNCTION hon.guard_hq_creative_avatar_generation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
BEGIN
  IF NEW.operation_code = 'avatar.create' THEN
    IF NOT EXISTS (SELECT 1 FROM hon.hq_creative_avatars a WHERE a.generation_id = NEW.id) THEN
      RAISE EXCEPTION 'CREATIVE_AVATAR_REQUIRED' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.operation_code = 'avatar.video' THEN
    IF NOT EXISTS (SELECT 1 FROM hon.hq_creative_avatar_videos v WHERE v.generation_id = NEW.id) THEN
      RAISE EXCEPTION 'CREATIVE_AVATAR_REQUIRED' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.operation_code LIKE 'avatar.%' THEN
    RAISE EXCEPTION 'CREATIVE_AVATAR_REQUIRED' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER hq_creative_generation_avatar_required AFTER INSERT ON hon.hq_creative_generations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION hon.guard_hq_creative_avatar_generation();

CREATE FUNCTION hon.hq_creative_avatar_status(p_generation_status text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, hon AS $$
  SELECT CASE p_generation_status WHEN 'GENERATING' THEN 'CREATING' WHEN 'SUCCEEDED' THEN 'READY' WHEN 'RESOLVED_CHARGED' THEN 'READY'
    WHEN 'UNDER_REVIEW' THEN 'UNDER_REVIEW' ELSE 'NOT_CREATED' END
$$;

CREATE FUNCTION hon.hq_creative_avatar_json(a hon.hq_creative_avatars) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object('avatarId', a.id, 'name', a.name, 'style', a.style, 'description', a.description,
    'status', hon.hq_creative_avatar_status(gj->>'status'), 'createdBy', hon.hq_marketing_person_json(a.created_by),
    'createdAt', hon.saas_ts(a.created_at), 'generation', gj)
  FROM (SELECT hon.hq_creative_generation_json(g) gj FROM hon.hq_creative_generations g WHERE g.id = a.generation_id) x
$$;

CREATE FUNCTION hon.hq_creative_avatar_video_json(v hon.hq_creative_avatar_videos) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object('videoId', v.id, 'avatarId', v.avatar_id, 'script', v.script, 'seconds', v.seconds, 'format', v.format,
    'status', hon.hq_creative_avatar_status(gj->>'status'), 'createdBy', hon.hq_marketing_person_json(v.created_by),
    'createdAt', hon.saas_ts(v.created_at), 'generation', gj)
  FROM (SELECT hon.hq_creative_generation_json(g) gj FROM hon.hq_creative_generations g WHERE g.id = v.generation_id) x
$$;

-- CREATE AVATAR (HQ marketing manage): {name, style, description}; idempotent per (requester, key); same key + other body = 409.
CREATE FUNCTION hon.create_hq_creative_avatar(p_subject text, p jsonb, p_provider jsonb, p_key uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid; fp text; existing hon.hq_creative_avatars%ROWTYPE; receipt jsonb; g hon.hq_creative_generations%ROWTYPE;
  made hon.hq_creative_avatars%ROWTYPE; live integer;
BEGIN
  IF p_key IS NULL OR p IS NULL OR jsonb_typeof(p) <> 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['description','name','style']
    OR coalesce(jsonb_typeof(p->'name'), '') <> 'string' OR NOT hon.creative_avatar_name_ok(p->>'name')
    OR coalesce(jsonb_typeof(p->'style'), '') <> 'string' OR (p->>'style') NOT IN ('REALISTIC','ILLUSTRATED','CHIBI')
    OR coalesce(jsonb_typeof(p->'description'), '') <> 'string' OR NOT hon.creative_prompt_ok(p->>'description') THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  actor := hon.require_hq_marketing_actor(p_subject, true);
  fp := hon.saas_fingerprint(ARRAY['hq.creative.avatar', p::text]);
  PERFORM pg_advisory_xact_lock(hashtextextended('hq-creative-avatar:' || actor::text || ':' || p_key::text, 0));
  SELECT * INTO existing FROM hon.hq_creative_avatars WHERE created_by = actor AND idempotency_key = p_key;
  IF FOUND THEN
    IF existing.request_fingerprint <> fp THEN RAISE EXCEPTION 'SAAS_KEY_REUSED' USING ERRCODE = '23505'; END IF;
    RETURN jsonb_build_object('avatar', hon.hq_creative_avatar_json(existing), 'replayed', true);
  END IF;
  -- HA4 under one HQ-wide lock, so two concurrent creates cannot both pass the count.
  PERFORM pg_advisory_xact_lock(hashtextextended('hq-creative-avatar-count', 0));
  SELECT count(*) INTO live FROM hon.hq_creative_avatars a JOIN hon.hq_creative_generations cg ON cg.id = a.generation_id
    WHERE cg.status NOT IN ('FAILED','RESOLVED_NOT_CHARGED');
  IF live >= 12 THEN RAISE EXCEPTION 'CREATIVE_AVATAR_LIMIT_REACHED' USING ERRCODE = '23514'; END IF;
  receipt := hon.create_hq_creative_generation(p_subject,
    jsonb_build_object('operationCode', 'avatar.create', 'units', 1, 'format', 'PORTRAIT', 'prompt', p->'description', 'campaignId', NULL),
    p_provider, md5('hq.creative.avatar:' || p_key::text)::uuid);
  SELECT * INTO g FROM hon.hq_creative_generations WHERE id = (receipt#>>'{generation,generationId}')::uuid;
  IF NOT FOUND OR g.operation_code <> 'avatar.create' OR g.media_kind <> 'IMAGE' OR g.units <> 1 THEN
    RAISE EXCEPTION 'CREATIVE_AVATAR_RATE_INVALID' USING ERRCODE = '23514';
  END IF;
  -- A generation replayed without its avatar can only come from a rolled-back avatar insert: never reuse it.
  IF (receipt->>'replayed')::boolean THEN RAISE EXCEPTION 'SAAS_KEY_REUSED' USING ERRCODE = '23505'; END IF;
  INSERT INTO hon.hq_creative_avatars(created_by, idempotency_key, request_fingerprint, name, style, description, generation_id, created_at)
    VALUES (actor, p_key, fp, p->>'name', p->>'style', p->>'description', g.id, g.created_at) RETURNING * INTO made;
  PERFORM hon.require_hq_marketing_actor(p_subject, true);
  RETURN jsonb_build_object('avatar', hon.hq_creative_avatar_json(made), 'replayed', false);
END $$;

-- CREATE AVATAR VIDEO (HQ marketing manage): {avatarId, script, seconds 5..60, format} for a READY HQ avatar.
CREATE FUNCTION hon.create_hq_creative_avatar_video(p_subject text, p jsonb, p_provider jsonb, p_key uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid; fp text; existing hon.hq_creative_avatar_videos%ROWTYPE; av hon.hq_creative_avatars%ROWTYPE; receipt jsonb;
  g hon.hq_creative_generations%ROWTYPE; made hon.hq_creative_avatar_videos%ROWTYPE;
BEGIN
  IF p_key IS NULL OR p IS NULL OR jsonb_typeof(p) <> 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['avatarId','format','script','seconds']
    OR coalesce(jsonb_typeof(p->'avatarId'), '') <> 'string' OR (p->>'avatarId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR coalesce(jsonb_typeof(p->'seconds'), '') <> 'number' OR (p->>'seconds') !~ '^[1-9][0-9]?$' OR (p->>'seconds')::integer NOT BETWEEN 5 AND 60
    OR coalesce(jsonb_typeof(p->'format'), '') <> 'string' OR (p->>'format') NOT IN ('SQUARE','PORTRAIT','LANDSCAPE')
    OR coalesce(jsonb_typeof(p->'script'), '') <> 'string' OR NOT hon.creative_prompt_ok(p->>'script') THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  actor := hon.require_hq_marketing_actor(p_subject, true);
  fp := hon.saas_fingerprint(ARRAY['hq.creative.avatar.video', p::text]);
  PERFORM pg_advisory_xact_lock(hashtextextended('hq-creative-avatar-video:' || actor::text || ':' || p_key::text, 0));
  SELECT * INTO existing FROM hon.hq_creative_avatar_videos WHERE created_by = actor AND idempotency_key = p_key;
  IF FOUND THEN
    IF existing.request_fingerprint <> fp THEN RAISE EXCEPTION 'SAAS_KEY_REUSED' USING ERRCODE = '23505'; END IF;
    RETURN jsonb_build_object('video', hon.hq_creative_avatar_video_json(existing), 'replayed', true);
  END IF;
  SELECT * INTO av FROM hon.hq_creative_avatars WHERE id = (p->>'avatarId')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  IF NOT EXISTS (SELECT 1 FROM hon.hq_creative_generations cg WHERE cg.id = av.generation_id AND cg.status IN ('SUCCEEDED','RESOLVED_CHARGED')) THEN
    RAISE EXCEPTION 'CREATIVE_AVATAR_NOT_READY' USING ERRCODE = '23514';
  END IF;
  receipt := hon.create_hq_creative_generation(p_subject,
    jsonb_build_object('operationCode', 'avatar.video', 'units', p->'seconds', 'format', p->'format', 'prompt', p->'script', 'campaignId', NULL),
    p_provider, md5('hq.creative.avatar.video:' || p_key::text)::uuid);
  SELECT * INTO g FROM hon.hq_creative_generations WHERE id = (receipt#>>'{generation,generationId}')::uuid;
  IF NOT FOUND OR g.operation_code <> 'avatar.video' OR g.media_kind <> 'VIDEO' OR g.units <> (p->>'seconds')::integer THEN
    RAISE EXCEPTION 'CREATIVE_AVATAR_RATE_INVALID' USING ERRCODE = '23514';
  END IF;
  IF (receipt->>'replayed')::boolean THEN RAISE EXCEPTION 'SAAS_KEY_REUSED' USING ERRCODE = '23505'; END IF;
  INSERT INTO hon.hq_creative_avatar_videos(avatar_id, created_by, idempotency_key, request_fingerprint, script, seconds, format, generation_id, created_at)
    VALUES (av.id, actor, p_key, fp, p->>'script', (p->>'seconds')::integer, p->>'format', g.id, g.created_at) RETURNING * INTO made;
  PERFORM hon.require_hq_marketing_actor(p_subject, true);
  RETURN jsonb_build_object('video', hon.hq_creative_avatar_video_json(made), 'replayed', false);
END $$;

-- READS (HQ marketing read): newest 50 avatars and newest 50 avatar videos; one avatar; one avatar video.
CREATE FUNCTION hon.read_hq_creative_avatars(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE result jsonb;
BEGIN
  PERFORM hon.require_hq_marketing_actor(p_subject, false);
  result := jsonb_build_object(
    'avatars', (SELECT coalesce(jsonb_agg(hon.hq_creative_avatar_json(a) ORDER BY a.created_at DESC, a.id DESC), '[]'::jsonb)
      FROM (SELECT * FROM hon.hq_creative_avatars ORDER BY created_at DESC, id DESC LIMIT 50) a),
    'videos', (SELECT coalesce(jsonb_agg(hon.hq_creative_avatar_video_json(v) ORDER BY v.created_at DESC, v.id DESC), '[]'::jsonb)
      FROM (SELECT * FROM hon.hq_creative_avatar_videos ORDER BY created_at DESC, id DESC LIMIT 50) v),
    'limit', 50);
  PERFORM hon.require_hq_marketing_actor(p_subject, false);
  RETURN result;
END $$;

CREATE FUNCTION hon.read_hq_creative_avatar(p_subject text, p_avatar uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE a hon.hq_creative_avatars%ROWTYPE; result jsonb;
BEGIN
  PERFORM hon.require_hq_marketing_actor(p_subject, false);
  IF p_avatar IS NULL THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  SELECT * INTO a FROM hon.hq_creative_avatars WHERE id = p_avatar;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  result := hon.hq_creative_avatar_json(a);
  PERFORM hon.require_hq_marketing_actor(p_subject, false);
  RETURN result;
END $$;

-- ---------- ACL: private deny-all tables; four runtime entry points ----------
DO $$ DECLARE t text; r text; col text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['hq_creative_avatars','hq_creative_avatar_videos'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC CASCADE', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I CASCADE', t, r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid = ('hon.'||t)::regclass AND attnum > 0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC CASCADE', col, t);
    END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace
      AND p.proname IN ('guard_hq_creative_avatar_generation','hq_creative_avatar_status','hq_creative_avatar_json','hq_creative_avatar_video_json',
        'create_hq_creative_avatar','create_hq_creative_avatar_video','read_hq_creative_avatars','read_hq_creative_avatar') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.create_hq_creative_avatar(text,jsonb,jsonb,uuid), hon.create_hq_creative_avatar_video(text,jsonb,jsonb,uuid),
      hon.read_hq_creative_avatars(text), hon.read_hq_creative_avatar(text,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
