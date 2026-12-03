BEGIN;

-- 0724 HQ Creative Studio digital twins, piece 1: consent, recording and delete. Provider-free: nothing here calls a
-- provider, charges anything, changes a school wallet or activates a program. The photo and voice never leave this
-- database in this piece.
--
-- Owner decisions: David 2026-11-30 "like HeyGen": a person records their own face and voice once, then typed scripts are
-- spoken in their copied voice by their own face (card cmsg_...XUZjGgDdMY3Tktgssun8Bj); 2026-12-02 "Build the digital twin
-- next" (card cmsg_...FPUMVB8QqWeTDcrzyKBRH4). Same likeness rules as school photo avatars (0684, David 2026-11-12):
--   DT1  Own likeness and own voice only: the uploader, the signer and the person in the photo and recording are one
--        signed-in HQ marketing principal. There is no subject field; nobody can save a twin for somebody else. HQ staff
--        only (hon.require_hq_marketing_actor with write), never students, children, families or school staff.
--   DT2  Consent is a permanent record (who, when, wording version HON-LIKENESS-VOICE-2026-12, four attestations, typed
--        name, the hashes and sizes of the photo and voice, the words read aloud). It never holds the photo or voice, so
--        it outlives deletion as proof.
--   DT3  Erasure is real: the bytes live only in hon.hq_creative_twin_media and delete removes that row. The person can
--        always delete their own twin (whatever their HQ standing); an HQ marketing manager can delete it for them.
--        Saving a new twin replaces (and erases) the person's previous one.
--   DT4  A twin is live only while its media is stored, it is not withdrawn and the person is still eligible HQ marketing
--        staff. Leaving HQ marketing makes it INACTIVE; later pieces refuse new videos from a twin that is not live.
--   DT5  The voice is a WAV recording (RIFF/WAVE) of 16 KiB..900 KiB (about 25 seconds at 16 kHz mono), the photo a JPEG,
--        PNG or WebP of at most 512 KiB, both checked by their magic bytes, so one save fits the API's 2 MB JSON limit. Only the person may read their own stored photo and voice back.
-- Private forced-RLS tables; four runtime entry points.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HQ Creative Studio digital twins require a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.require_hq_marketing_actor(text,boolean)') IS NULL
    OR to_regprocedure('hon.hq_marketing_principal_eligible(uuid,boolean)') IS NULL
    OR to_regprocedure('hon.creative_photo_principal(text)') IS NULL OR to_regprocedure('hon.creative_photo_signature_ok(text)') IS NULL
    OR to_regprocedure('hon.creative_photo_bytes_ok(text,bytea)') IS NULL OR to_regclass('hon.hq_creative_avatars') IS NULL THEN
    RAISE EXCEPTION '0724 requires 0252, 0684 and 0723';
  END IF;
END $$;

-- The voice must really be a RIFF/WAVE file, 16 KiB..900 KiB.
CREATE FUNCTION hon.hq_creative_twin_voice_ok(b bytea) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, hon AS $$
  SELECT b IS NOT NULL AND octet_length(b) BETWEEN 16384 AND 921600
    AND substring(b FROM 1 FOR 4) = '\x52494646'::bytea AND substring(b FROM 9 FOR 4) = '\x57415645'::bytea
$$;

CREATE TABLE hon.hq_creative_twin_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  idempotency_key uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  consent_version text NOT NULL CHECK (consent_version = 'HON-LIKENESS-VOICE-2026-12'),
  attests_own_likeness boolean NOT NULL CHECK (attests_own_likeness),
  attests_own_voice boolean NOT NULL CHECK (attests_own_voice),
  attests_adult boolean NOT NULL CHECK (attests_adult),
  attests_marketing_use boolean NOT NULL CHECK (attests_marketing_use),
  signature_name text NOT NULL CHECK (hon.creative_photo_signature_ok(signature_name)),
  name text NOT NULL CHECK (hon.creative_avatar_name_ok(name)),
  photo_content_type text NOT NULL CHECK (photo_content_type IN ('image/jpeg','image/png','image/webp')),
  photo_byte_size integer NOT NULL CHECK (photo_byte_size BETWEEN 64 AND 524288),
  photo_sha256 text NOT NULL CHECK (photo_sha256 ~ '^[0-9a-f]{64}$'),
  voice_byte_size integer NOT NULL CHECK (voice_byte_size BETWEEN 16384 AND 921600),
  voice_sha256 text NOT NULL CHECK (voice_sha256 ~ '^[0-9a-f]{64}$'),
  voice_transcript text NOT NULL CHECK (hon.creative_prompt_ok(voice_transcript)),
  created_at timestamptz NOT NULL,
  UNIQUE (subject_principal_id, idempotency_key)
);
CREATE INDEX hq_creative_twin_consents_created ON hon.hq_creative_twin_consents (created_at DESC, id DESC);
CREATE INDEX hq_creative_twin_consents_subject ON hon.hq_creative_twin_consents (subject_principal_id);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.hq_creative_twin_consents FOR EACH ROW EXECUTE FUNCTION hon.guard_hq_creative_evidence();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.hq_creative_twin_consents FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_hq_creative_evidence();

-- The photo and voice bytes. One stored twin per person. Rows may be DELETED (erasure) but never changed.
CREATE TABLE hon.hq_creative_twin_media (
  consent_id uuid PRIMARY KEY REFERENCES hon.hq_creative_twin_consents(id) ON DELETE RESTRICT,
  subject_principal_id uuid NOT NULL UNIQUE REFERENCES hon.principals(id) ON DELETE RESTRICT,
  photo_content_type text NOT NULL CHECK (photo_content_type IN ('image/jpeg','image/png','image/webp')),
  photo bytea NOT NULL CHECK (octet_length(photo) <= 524288 AND hon.creative_photo_bytes_ok(photo_content_type, photo)),
  voice bytea NOT NULL CHECK (hon.hq_creative_twin_voice_ok(voice)),
  created_at timestamptz NOT NULL
);
CREATE FUNCTION hon.guard_hq_creative_twin_media() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, hon AS $$
BEGIN
  RAISE EXCEPTION 'CREATIVE_TWIN_MEDIA_IMMUTABLE' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER no_update BEFORE UPDATE ON hon.hq_creative_twin_media FOR EACH ROW EXECUTE FUNCTION hon.guard_hq_creative_twin_media();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.hq_creative_twin_media FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_hq_creative_twin_media();

-- Why a twin stopped being usable. Written in the same transaction that erases the bytes.
CREATE TABLE hon.hq_creative_twin_withdrawals (
  consent_id uuid PRIMARY KEY REFERENCES hon.hq_creative_twin_consents(id) ON DELETE RESTRICT,
  withdrawn_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (reason IN ('DELETED_BY_SUBJECT','DELETED_BY_HQ','REPLACED')),
  withdrawn_at timestamptz NOT NULL
);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.hq_creative_twin_withdrawals FOR EACH ROW EXECUTE FUNCTION hon.guard_hq_creative_evidence();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.hq_creative_twin_withdrawals FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_hq_creative_evidence();

-- DT4. Live: stored, not withdrawn, and the person is still eligible HQ marketing staff (write).
CREATE FUNCTION hon.hq_creative_twin_live(p_consent uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT EXISTS (SELECT 1 FROM hon.hq_creative_twin_consents c
    JOIN hon.hq_creative_twin_media m ON m.consent_id = c.id
    WHERE c.id = p_consent
      AND NOT EXISTS (SELECT 1 FROM hon.hq_creative_twin_withdrawals w WHERE w.consent_id = c.id)
      AND hon.hq_marketing_principal_eligible(c.subject_principal_id, true))
$$;

-- HQ view of one twin (never the bytes). status: ACTIVE, WITHDRAWN (deleted or replaced) or INACTIVE (the person is no
-- longer HQ marketing staff; the media stays stored until it is deleted).
CREATE FUNCTION hon.hq_creative_twin_json(c hon.hq_creative_twin_consents, p_viewer uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object('twinId', c.id, 'name', c.name, 'mine', c.subject_principal_id = p_viewer,
    'person', hon.hq_marketing_person_json(c.subject_principal_id), 'signatureName', c.signature_name,
    'consentVersion', c.consent_version, 'photoContentType', c.photo_content_type, 'photoByteSize', c.photo_byte_size,
    'voiceByteSize', c.voice_byte_size, 'voiceTranscript', c.voice_transcript,
    'status', CASE WHEN w.consent_id IS NOT NULL OR m.consent_id IS NULL THEN 'WITHDRAWN'
      WHEN NOT hon.hq_marketing_principal_eligible(c.subject_principal_id, true) THEN 'INACTIVE' ELSE 'ACTIVE' END,
    'withdrawnReason', w.reason, 'withdrawnAt', hon.saas_ts(w.withdrawn_at), 'createdAt', hon.saas_ts(c.created_at))
  FROM (SELECT 1) one
  LEFT JOIN hon.hq_creative_twin_withdrawals w ON w.consent_id = c.id
  LEFT JOIN hon.hq_creative_twin_media m ON m.consent_id = c.id
$$;

-- SAVE (HQ marketing manage): the signed-in person's own photo and voice with their signed consent.
-- p = {consentVersion, ownLikeness, ownVoice, adult, marketingUse, signatureName, name, photoContentType, voiceTranscript};
-- p_photo and p_voice are base64. Idempotent per (person, key); same key + other content = 409.
CREATE FUNCTION hon.save_hq_creative_twin(p_subject text, p jsonb, p_photo text, p_voice text, p_key uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid; ph bytea; vo bytea; ph_sha text; vo_sha text; fp text; existing hon.hq_creative_twin_consents%ROWTYPE;
  old hon.hq_creative_twin_media%ROWTYPE; made hon.hq_creative_twin_consents%ROWTYPE; at timestamptz;
BEGIN
  IF p_key IS NULL OR p IS NULL OR jsonb_typeof(p) <> 'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM
      ARRAY['adult','consentVersion','marketingUse','name','ownLikeness','ownVoice','photoContentType','signatureName','voiceTranscript']
    OR p->'consentVersion' IS DISTINCT FROM '"HON-LIKENESS-VOICE-2026-12"'::jsonb
    OR p->'ownLikeness' IS DISTINCT FROM 'true'::jsonb OR p->'ownVoice' IS DISTINCT FROM 'true'::jsonb
    OR p->'adult' IS DISTINCT FROM 'true'::jsonb OR p->'marketingUse' IS DISTINCT FROM 'true'::jsonb
    OR coalesce(jsonb_typeof(p->'signatureName'), '') <> 'string' OR NOT hon.creative_photo_signature_ok(p->>'signatureName')
    OR coalesce(jsonb_typeof(p->'name'), '') <> 'string' OR NOT hon.creative_avatar_name_ok(p->>'name')
    OR coalesce(jsonb_typeof(p->'photoContentType'), '') <> 'string' OR (p->>'photoContentType') NOT IN ('image/jpeg','image/png','image/webp')
    OR coalesce(jsonb_typeof(p->'voiceTranscript'), '') <> 'string' OR NOT hon.creative_prompt_ok(p->>'voiceTranscript')
    OR p_photo IS NULL OR length(p_photo) > 699052 OR p_photo !~ '^[A-Za-z0-9+/]+={0,2}$' OR length(p_photo) % 4 <> 0
    OR p_voice IS NULL OR length(p_voice) > 1228800 OR p_voice !~ '^[A-Za-z0-9+/]+={0,2}$' OR length(p_voice) % 4 <> 0 THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  ph := decode(p_photo, 'base64');
  vo := decode(p_voice, 'base64');
  IF octet_length(ph) > 524288 OR NOT hon.creative_photo_bytes_ok(p->>'photoContentType', ph) THEN RAISE EXCEPTION 'CREATIVE_AVATAR_PHOTO_INVALID' USING ERRCODE = '22023'; END IF;
  IF NOT hon.hq_creative_twin_voice_ok(vo) THEN RAISE EXCEPTION 'CREATIVE_TWIN_VOICE_INVALID' USING ERRCODE = '22023'; END IF;
  actor := hon.require_hq_marketing_actor(p_subject, true);
  ph_sha := encode(sha256(ph), 'hex');
  vo_sha := encode(sha256(vo), 'hex');
  fp := encode(sha256(convert_to(jsonb_build_object('consent', p, 'photoSha256', ph_sha, 'voiceSha256', vo_sha)::text, 'UTF8')), 'hex');
  -- One writer per person: save, replace and delete all take this lock.
  PERFORM pg_advisory_xact_lock(hashtextextended('hq-creative-twin:' || actor::text, 0));
  SELECT * INTO existing FROM hon.hq_creative_twin_consents WHERE subject_principal_id = actor AND idempotency_key = p_key;
  IF FOUND THEN
    IF existing.request_fingerprint <> fp THEN RAISE EXCEPTION 'SAAS_KEY_REUSED' USING ERRCODE = '23505'; END IF;
    RETURN jsonb_build_object('twin', hon.hq_creative_twin_json(existing, actor), 'replayed', true);
  END IF;
  at := clock_timestamp();
  SELECT * INTO old FROM hon.hq_creative_twin_media WHERE subject_principal_id = actor;
  IF FOUND THEN
    PERFORM 1 FROM hon.hq_creative_twin_consents WHERE id = old.consent_id FOR UPDATE;
    DELETE FROM hon.hq_creative_twin_media WHERE consent_id = old.consent_id;
    INSERT INTO hon.hq_creative_twin_withdrawals(consent_id, withdrawn_by_principal_id, reason, withdrawn_at)
      VALUES (old.consent_id, actor, 'REPLACED', at) ON CONFLICT (consent_id) DO NOTHING;
  END IF;
  INSERT INTO hon.hq_creative_twin_consents(subject_principal_id, idempotency_key, request_fingerprint, consent_version, attests_own_likeness,
      attests_own_voice, attests_adult, attests_marketing_use, signature_name, name, photo_content_type, photo_byte_size, photo_sha256,
      voice_byte_size, voice_sha256, voice_transcript, created_at)
    VALUES (actor, p_key, fp, p->>'consentVersion', true, true, true, true, p->>'signatureName', p->>'name', p->>'photoContentType',
      octet_length(ph), ph_sha, octet_length(vo), vo_sha, p->>'voiceTranscript', at)
    RETURNING * INTO made;
  INSERT INTO hon.hq_creative_twin_media(consent_id, subject_principal_id, photo_content_type, photo, voice, created_at)
    VALUES (made.id, actor, made.photo_content_type, ph, vo, at);
  -- Finality: still the same HQ marketing manager after the writes.
  IF hon.require_hq_marketing_actor(p_subject, true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  RETURN jsonb_build_object('twin', hon.hq_creative_twin_json(made, actor), 'replayed', false);
END $$;

-- READ: HQ marketing (read) sees the newest 50 twins, so the team can pick one for a video. The person in a twin always
-- sees their own (any standing, so they can find and delete it). Never the bytes.
CREATE FUNCTION hon.read_hq_creative_twins(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE me uuid; hq boolean; list jsonb;
BEGIN
  me := hon.creative_photo_principal(p_subject);
  hq := hon.hq_marketing_principal_eligible(me, false);
  IF NOT hq AND NOT EXISTS (SELECT 1 FROM hon.hq_creative_twin_consents c WHERE c.subject_principal_id = me) THEN
    RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(jsonb_agg(hon.hq_creative_twin_json(c, me) ORDER BY c.created_at DESC, c.id DESC), '[]'::jsonb) INTO list
    FROM (SELECT * FROM hon.hq_creative_twin_consents WHERE hq OR subject_principal_id = me ORDER BY created_at DESC, id DESC LIMIT 50) c;
  RETURN jsonb_build_object('twins', list, 'canManage', hon.hq_marketing_principal_eligible(me, true), 'limit', 50);
END $$;

-- READ the bytes back: only the person in the twin, only while stored. p_kind PHOTO or VOICE.
CREATE FUNCTION hon.read_hq_creative_twin_media(p_subject text, p_twin uuid, p_kind text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE me uuid; m hon.hq_creative_twin_media%ROWTYPE;
BEGIN
  me := hon.creative_photo_principal(p_subject);
  IF p_twin IS NULL OR p_kind IS NULL OR p_kind NOT IN ('PHOTO','VOICE') THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  SELECT * INTO m FROM hon.hq_creative_twin_media WHERE consent_id = p_twin AND subject_principal_id = me;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  RETURN CASE p_kind
    WHEN 'PHOTO' THEN jsonb_build_object('twinId', m.consent_id, 'kind', 'PHOTO', 'contentType', m.photo_content_type,
      'data', translate(encode(m.photo, 'base64'), E'\n', ''))
    ELSE jsonb_build_object('twinId', m.consent_id, 'kind', 'VOICE', 'contentType', 'audio/wav', 'data', translate(encode(m.voice, 'base64'), E'\n', '')) END;
END $$;

-- DELETE: erase the bytes now and withdraw the twin. The person can always do this; an HQ marketing manager can do it for
-- them. Repeating it answers the withdrawn state.
CREATE FUNCTION hon.delete_hq_creative_twin(p_subject text, p_twin uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE me uuid; c hon.hq_creative_twin_consents%ROWTYPE; reason text;
BEGIN
  me := hon.creative_photo_principal(p_subject);
  IF p_twin IS NULL THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  SELECT * INTO c FROM hon.hq_creative_twin_consents WHERE id = p_twin;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  IF c.subject_principal_id = me THEN reason := 'DELETED_BY_SUBJECT';
  ELSIF hon.hq_marketing_principal_eligible(me, true) THEN reason := 'DELETED_BY_HQ';
  ELSE RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hq-creative-twin:' || c.subject_principal_id::text, 0));
  -- Waits for any in-flight use of this twin that holds it (FOR SHARE) to commit first.
  PERFORM 1 FROM hon.hq_creative_twin_consents WHERE id = c.id FOR UPDATE;
  DELETE FROM hon.hq_creative_twin_media WHERE consent_id = c.id;
  INSERT INTO hon.hq_creative_twin_withdrawals(consent_id, withdrawn_by_principal_id, reason, withdrawn_at)
    VALUES (c.id, me, reason, clock_timestamp()) ON CONFLICT (consent_id) DO NOTHING;
  RETURN jsonb_build_object('twin', hon.hq_creative_twin_json(c, me));
END $$;

-- ---------- ACL: private deny-all tables; four runtime entry points ----------
DO $$ DECLARE t text; r text; col text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['hq_creative_twin_consents','hq_creative_twin_media','hq_creative_twin_withdrawals'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC CASCADE', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I CASCADE', t, r);
    END LOOP;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid = ('hon.'||t)::regclass AND attnum > 0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC CASCADE', col, t);
    END LOOP;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'hon'::regnamespace
      AND p.proname IN ('hq_creative_twin_voice_ok','guard_hq_creative_twin_media','hq_creative_twin_live','hq_creative_twin_json',
        'save_hq_creative_twin','read_hq_creative_twins','read_hq_creative_twin_media','delete_hq_creative_twin') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.save_hq_creative_twin(text,jsonb,text,text,uuid), hon.read_hq_creative_twins(text),
      hon.read_hq_creative_twin_media(text,uuid,text), hon.delete_hq_creative_twin(text,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
