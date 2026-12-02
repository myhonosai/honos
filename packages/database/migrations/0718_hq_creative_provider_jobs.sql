BEGIN;

-- 0718 HQ Creative Studio on real providers (coordinator-allocated 2026-11-29; spec
-- /mnt/project-files/creative-connect/HQ_PROVIDER_JOBS_SPEC.md).
-- HQ's own Creative Studio (0253) records one direct provider call per request. Higgsfield and HeyGen are job based
-- (submit, then poll for minutes), and provider jobs (0354), private result storage (0691) and human approval (0692)
-- exist only for school generations. This gives HQ generations the same shape, provider-free:
--   HJ1  hon.hq_creative_provider_jobs: one job per HQ generation, the same forward-only states, 30-minute deadline,
--        lease and evidence rules as 0354 (guard function reused).
--   HJ2  One platform daily provider limit for school and HQ use together: creative_provider_committed_micros now adds
--        HQ jobs, and the HQ permit takes the same creative_provider_daily_limits row lock as a school permit, so the two
--        serialize and can never pass the limit together. No limit row = refused (CREATIVE_PROVIDER_LIMIT_NOT_SET).
--   HJ3  The HQ permit re-decides at the live clock: the requester is still an HQ marketing manager (exact principal),
--        the platform creative pause, a fresh (<= 120 s) GENERATING request. A real provider SUCCEEDED can be recorded
--        only through a job with stored files (model codes synthetic-* keep the direct path for the server's tests).
--   HJ4  The worker (hon_communication_worker) claims HQ jobs with its own claim function; it never sees a prompt or a
--        requester. Results close through the 0253/0651 record rules with the requester as evidence actor; a requester
--        who is gone, or a generation already resolved by the HQ owner, closes the job and keeps the provider's answer.
--   HJ5  Stored files: hon.hq_creative_stored_objects with keys hq-creative/<jobId>/<ordinal> (no school prefix ever);
--        signed read for HQ marketing readers, delete and removal confirm for HQ marketing managers.
--   HJ6  Human approval: provider assets start PENDING; an HQ marketing manager approves or rejects once (self-approval
--        allowed, as for schools 2026-11-15). The HQ generation JSON gains per-asset 'stored' and 'review'.
-- No provider call, no key, no switch, no program activation, no school data touched.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION '0718 requires a trusted migration owner';
  END IF;
  IF to_regclass('hon.hq_creative_generations') IS NULL OR to_regclass('hon.creative_provider_jobs') IS NULL
    OR to_regclass('hon.creative_stored_objects') IS NULL OR to_regprocedure('hon.require_hq_marketing_actor(text,boolean)') IS NULL
    OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'hon.hq_creative_generations'::regclass AND attname = 'provider_cost_basis') THEN
    RAISE EXCEPTION '0718 requires 0253, 0354, 0651 and 0691';
  END IF;
END $$;

-- ---------- HJ1 jobs ----------
CREATE TABLE hon.hq_creative_provider_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  generation_id uuid NOT NULL UNIQUE REFERENCES hon.hq_creative_generations(id) ON DELETE RESTRICT,
  provider_id text NOT NULL REFERENCES hon.hq_ai_provider_connections(provider_id) ON DELETE RESTRICT,
  provider_job_id text CHECK (provider_job_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$'),
  status text NOT NULL CHECK (status IN ('PERMITTED','SUBMITTED','RECORDED','TIMED_OUT','REQUESTER_UNAVAILABLE','RESOLVED_ELSEWHERE')),
  worst_case_micros bigint NOT NULL CHECK (worst_case_micros > 0),
  permitted_at timestamptz NOT NULL,
  deadline_at timestamptz NOT NULL,
  submitted_at timestamptz,
  next_poll_at timestamptz,
  poll_count integer NOT NULL DEFAULT 0 CHECK (poll_count BETWEEN 0 AND 100000),
  lease_token uuid,
  lease_expires_at timestamptz,
  closed_at timestamptz,
  closed_by text CHECK (closed_by IN ('REQUESTER','WORKER','DEADLINE')),
  provider_result jsonb CHECK (provider_result IS NULL OR jsonb_typeof(provider_result) = 'object'),
  version integer NOT NULL CHECK (version >= 1),
  UNIQUE (provider_id, provider_job_id),
  CHECK (deadline_at = permitted_at + interval '30 minutes'),
  CHECK (status <> 'PERMITTED' OR (provider_job_id IS NULL AND submitted_at IS NULL AND next_poll_at IS NULL)),
  CHECK (status <> 'SUBMITTED' OR (provider_job_id IS NOT NULL AND submitted_at IS NOT NULL AND next_poll_at IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL)),
  CHECK (lease_token IS NULL OR status = 'SUBMITTED'),
  CHECK ((closed_at IS NULL) = (status IN ('PERMITTED','SUBMITTED'))),
  CHECK ((closed_by IS NULL) = (closed_at IS NULL)),
  CHECK (provider_result IS NULL OR status IN ('REQUESTER_UNAVAILABLE','RESOLVED_ELSEWHERE'))
);
CREATE INDEX hq_creative_provider_jobs_open ON hon.hq_creative_provider_jobs (deadline_at) WHERE status IN ('PERMITTED','SUBMITTED');
CREATE INDEX hq_creative_provider_jobs_due ON hon.hq_creative_provider_jobs (next_poll_at) WHERE status = 'SUBMITTED';
CREATE INDEX hq_creative_provider_jobs_day ON hon.hq_creative_provider_jobs (provider_id, permitted_at);
-- 0354's guard compares the row minus its moving columns, so it fits this table unchanged.
CREATE TRIGGER hq_creative_provider_job_guarded BEFORE UPDATE OR DELETE ON hon.hq_creative_provider_jobs FOR EACH ROW EXECUTE FUNCTION hon.guard_creative_provider_job();
CREATE TRIGGER hq_creative_provider_job_no_truncate BEFORE TRUNCATE ON hon.hq_creative_provider_jobs FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_creative_limit_commands();

-- Provider assets are PROVIDER results (0253 allowed SYNTHETIC only).
DO $$ DECLARE c text; BEGIN
  SELECT conname INTO c FROM pg_constraint WHERE conrelid = 'hon.hq_creative_generation_assets'::regclass AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%origin%SYNTHETIC%';
  IF c IS NULL THEN RAISE EXCEPTION 'hq_creative_generation_assets origin check not found'; END IF;
  EXECUTE format('ALTER TABLE hon.hq_creative_generation_assets DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE hon.hq_creative_generation_assets ADD CONSTRAINT hq_creative_generation_assets_origin CHECK (origin IN ('SYNTHETIC','PROVIDER'));

-- ---------- HJ5 stored objects ----------
CREATE TABLE hon.hq_creative_stored_objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES hon.hq_creative_provider_jobs(id) ON DELETE RESTRICT,
  ordinal smallint NOT NULL CHECK (ordinal BETWEEN 1 AND 8),
  storage_key text NOT NULL UNIQUE,
  media_type text NOT NULL CHECK (media_type IN ('image/png','image/webp','video/mp4')),
  byte_size bigint NOT NULL CHECK (byte_size >= 1 AND byte_size <= CASE WHEN media_type = 'video/mp4' THEN 209715200 ELSE 26214400 END),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  asset_id uuid UNIQUE REFERENCES hon.hq_creative_generation_assets(id) ON DELETE RESTRICT,
  stored_at timestamptz NOT NULL,
  deleted_at timestamptz,
  deleted_by_principal_id uuid,
  removed_at timestamptz,
  UNIQUE (job_id, ordinal),
  CHECK (storage_key = 'hq-creative/' || job_id::text || '/' || ordinal::text),
  CHECK ((deleted_at IS NULL) = (deleted_by_principal_id IS NULL)),
  CHECK (removed_at IS NULL OR deleted_at IS NOT NULL),
  CHECK (deleted_at IS NULL OR deleted_at >= stored_at),
  CHECK (removed_at IS NULL OR removed_at >= deleted_at)
);
CREATE INDEX hq_creative_stored_objects_pending_removal ON hon.hq_creative_stored_objects (deleted_at) WHERE deleted_at IS NOT NULL AND removed_at IS NULL;
CREATE TRIGGER hq_creative_stored_object_guarded BEFORE UPDATE OR DELETE ON hon.hq_creative_stored_objects FOR EACH ROW EXECUTE FUNCTION hon.guard_creative_stored_object();
CREATE TRIGGER hq_creative_stored_object_no_truncate BEFORE TRUNCATE ON hon.hq_creative_stored_objects FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_creative_stored_object();

-- ---------- HJ6 reviews ----------
CREATE TABLE hon.hq_creative_asset_reviews (
  asset_id uuid PRIMARY KEY REFERENCES hon.hq_creative_generation_assets(id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK (decision IN ('APPROVED','REJECTED')),
  reviewed_by uuid NOT NULL REFERENCES hon.principals(id),
  reviewed_at timestamptz NOT NULL
);
CREATE TRIGGER hq_creative_asset_review_immutable BEFORE UPDATE OR DELETE ON hon.hq_creative_asset_reviews FOR EACH ROW EXECUTE FUNCTION hon.guard_creative_limit_commands();
CREATE TRIGGER hq_creative_asset_review_no_truncate BEFORE TRUNCATE ON hon.hq_creative_asset_reviews FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_creative_limit_commands();

-- ---------- HJ2 shared provider limit ----------
CREATE OR REPLACE FUNCTION hon.creative_provider_committed_micros(p_provider text, p_at timestamptz) RETURNS bigint LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT (coalesce((SELECT sum(CASE WHEN r.cost_status = 'RECORDED' THEN coalesce(r.provider_cost_microunits, j.worst_case_micros) ELSE j.worst_case_micros END)
    FROM hon.creative_provider_jobs j
    JOIN hon.creative_generations g ON g.id = j.generation_id AND g.school_id = j.school_id
    JOIN hon.saas_creative_reservations r ON r.id = g.reservation_id AND r.school_id = g.school_id
   WHERE j.provider_id = p_provider AND j.permitted_at >= lower(hon.creative_utc_day(p_at)) AND j.permitted_at < upper(hon.creative_utc_day(p_at))), 0)
  + coalesce((SELECT sum(CASE WHEN g.cost_status = 'RECORDED' THEN coalesce(g.provider_cost_microunits, j.worst_case_micros) ELSE j.worst_case_micros END)
    FROM hon.hq_creative_provider_jobs j JOIN hon.hq_creative_generations g ON g.id = j.generation_id
   WHERE j.provider_id = p_provider AND j.permitted_at >= lower(hon.creative_utc_day(p_at)) AND j.permitted_at < upper(hon.creative_utc_day(p_at))), 0))::bigint
$$;

CREATE FUNCTION hon.hq_creative_provider_job_json(j hon.hq_creative_provider_jobs) RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object('jobId', j.id, 'generationId', j.generation_id, 'status', j.status, 'submitted', j.provider_job_id IS NOT NULL,
    'deadlineAt', hon.saas_ts(j.deadline_at))
$$;

-- ---------- HJ3 permit and submission (hon_runtime, the generation's own requester) ----------
CREATE FUNCTION hon.begin_hq_creative_provider_submission(p_subject text, p_generation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE g hon.hq_creative_generations%ROWTYPE; j hon.hq_creative_provider_jobs%ROWTYPE; lim hon.creative_provider_daily_limits%ROWTYPE;
  actor uuid; at timestamptz; worst bigint;
BEGIN
  IF p_generation IS NULL THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  actor := hon.require_hq_marketing_actor(p_subject, true);
  SELECT * INTO g FROM hon.hq_creative_generations WHERE id = p_generation;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  IF g.requested_by IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SAAS_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  -- The platform creative pause, as in create (0253/0702).
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('ai.pause:platform:CREATIVE_MEDIA', 0));
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('ai.pause:platform:ALL', 0));
  IF EXISTS (SELECT 1 FROM hon.ai_spend_pauses p WHERE p.ended_at IS NULL AND p.organization_id IS NULL AND p.spend_class IN ('CREATIVE_MEDIA','ALL')) THEN
    RAISE EXCEPTION 'HQ_CREATIVE_PAUSED_BY_HQ' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO lim FROM hon.creative_provider_daily_limits WHERE provider_id = g.provider_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CREATIVE_PROVIDER_LIMIT_NOT_SET' USING ERRCODE = '23514'; END IF;
  SELECT * INTO j FROM hon.hq_creative_provider_jobs WHERE generation_id = g.id;
  IF FOUND THEN
    IF j.status IN ('PERMITTED','SUBMITTED') THEN RETURN hon.hq_creative_provider_job_json(j) || jsonb_build_object('replayed', true); END IF;
    RAISE EXCEPTION 'SAAS_TRANSITION_NOT_ALLOWED' USING ERRCODE = '40001';
  END IF;
  SELECT * INTO g FROM hon.hq_creative_generations WHERE id = p_generation;
  IF g.status <> 'GENERATING' THEN RAISE EXCEPTION 'SAAS_TRANSITION_NOT_ALLOWED' USING ERRCODE = '40001'; END IF;
  at := clock_timestamp();
  IF at > g.created_at + interval '120 seconds' THEN RAISE EXCEPTION 'CREATIVE_GENERATION_STALE' USING ERRCODE = '40001'; END IF;
  -- Worst case: the reserved HQ credits at 1 credit = $0.01 (10,000 micro-dollars), the 0354 bound.
  worst := g.reserved_credits::bigint * 10000;
  IF hon.creative_provider_committed_micros(g.provider_id, at) + worst > lim.daily_limit_micros THEN
    RAISE EXCEPTION 'CREATIVE_PROVIDER_DAILY_LIMIT' USING ERRCODE = '23514';
  END IF;
  INSERT INTO hon.hq_creative_provider_jobs(generation_id, provider_id, status, worst_case_micros, permitted_at, deadline_at, version)
    VALUES (g.id, g.provider_id, 'PERMITTED', worst, at, at + interval '30 minutes', 1) RETURNING * INTO j;
  -- Finality: a grant that ended meanwhile rolls the permit back.
  PERFORM hon.require_hq_marketing_actor(p_subject, true);
  RETURN hon.hq_creative_provider_job_json(j) || jsonb_build_object('replayed', false);
END $$;

CREATE FUNCTION hon.record_hq_creative_provider_submission(p_subject text, p_generation uuid, p_provider_job_id text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE g hon.hq_creative_generations%ROWTYPE; j hon.hq_creative_provider_jobs%ROWTYPE; at timestamptz := clock_timestamp();
BEGIN
  IF p_generation IS NULL OR p_provider_job_id IS NULL OR p_provider_job_id !~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$' THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO g FROM hon.hq_creative_generations WHERE id = p_generation;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  PERFORM hon.saas_creative_evidence_actor(p_subject, g.requested_by);
  SELECT * INTO j FROM hon.hq_creative_provider_jobs WHERE generation_id = g.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  IF j.provider_job_id IS NOT NULL THEN
    IF j.provider_job_id = p_provider_job_id THEN RETURN hon.hq_creative_provider_job_json(j) || jsonb_build_object('replayed', true); END IF;
    RAISE EXCEPTION 'CREATIVE_PROVIDER_JOB_MISMATCH' USING ERRCODE = '40001';
  END IF;
  IF j.status <> 'PERMITTED' THEN RAISE EXCEPTION 'SAAS_TRANSITION_NOT_ALLOWED' USING ERRCODE = '40001'; END IF;
  -- A provider job id belongs to one HON request, school or HQ.
  IF EXISTS (SELECT 1 FROM hon.hq_creative_provider_jobs x WHERE x.provider_id = j.provider_id AND x.provider_job_id = p_provider_job_id)
    OR EXISTS (SELECT 1 FROM hon.creative_provider_jobs x WHERE x.provider_id = j.provider_id AND x.provider_job_id = p_provider_job_id) THEN
    RAISE EXCEPTION 'CREATIVE_PROVIDER_JOB_MISMATCH' USING ERRCODE = '40001';
  END IF;
  UPDATE hon.hq_creative_provider_jobs SET status = 'SUBMITTED', provider_job_id = p_provider_job_id, submitted_at = at,
      next_poll_at = at + interval '10 seconds', version = version + 1
    WHERE id = j.id RETURNING * INTO j;
  RETURN hon.hq_creative_provider_job_json(j) || jsonb_build_object('replayed', false);
END $$;

-- ---------- recording (0651 body, now aware of provider jobs) ----------
CREATE FUNCTION hon.hq_creative_record_result(p_subject text, p_generation uuid, p jsonb, p_job_status text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE g hon.hq_creative_generations%ROWTYPE; job hon.hq_creative_provider_jobs%ROWTYPE; outcome text; reason text; n integer; a jsonb;
  i integer := 0; at timestamptz;
BEGIN
  IF p_job_status IS NOT NULL AND p_job_status NOT IN ('RECORDED','TIMED_OUT') THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  IF p_generation IS NULL OR p IS NULL OR jsonb_typeof(p) <> 'object'
    OR ((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['assets','failureReason','finalUnits','outcome','providerCostMicrounits']
      AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['assets','failureReason','finalUnits','outcome','providerCostBasis','providerCostMicrounits']) THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  IF p ? 'providerCostBasis' AND NOT (CASE WHEN jsonb_typeof(p->'providerCostMicrounits') = 'number'
      THEN coalesce(jsonb_typeof(p->'providerCostBasis') = 'string' AND p->>'providerCostBasis' IN ('HON_ESTIMATE','PROVIDER_REPORTED'), false)
      ELSE jsonb_typeof(p->'providerCostBasis') = 'null' END) THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  outcome := p->>'outcome'; reason := p->>'failureReason';
  IF NOT coalesce(CASE outcome
      WHEN 'SUCCEEDED' THEN jsonb_typeof(p->'finalUnits') = 'number' AND (p->>'finalUnits') ~ '^[1-9][0-9]{0,3}$'
        AND jsonb_typeof(p->'providerCostMicrounits') = 'number' AND (p->>'providerCostMicrounits') ~ '^[0-9]{1,15}$'
        AND jsonb_typeof(p->'assets') = 'array' AND jsonb_array_length(p->'assets') BETWEEN 1 AND 8 AND jsonb_typeof(p->'failureReason') = 'null'
      WHEN 'FAILED' THEN jsonb_typeof(p->'finalUnits') = 'null' AND jsonb_typeof(p->'assets') = 'null' AND reason = 'PROVIDER_REJECTED'
        AND (jsonb_typeof(p->'providerCostMicrounits') = 'null' OR (jsonb_typeof(p->'providerCostMicrounits') = 'number' AND (p->>'providerCostMicrounits') ~ '^[0-9]{1,15}$'))
      WHEN 'NOT_SENT' THEN jsonb_typeof(p->'finalUnits') = 'null' AND jsonb_typeof(p->'assets') = 'null' AND jsonb_typeof(p->'providerCostMicrounits') = 'null'
        AND reason IN ('PROVIDER_NOT_CONNECTED','INVALID_REQUEST')
      WHEN 'UNKNOWN' THEN jsonb_typeof(p->'finalUnits') = 'null' AND jsonb_typeof(p->'assets') = 'null' AND jsonb_typeof(p->'providerCostMicrounits') = 'null'
        AND reason IN ('PROVIDER_UNKNOWN','UNVERIFIED_RESULT','INTERRUPTED')
      ELSE false END, false) THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO g FROM hon.hq_creative_generations WHERE id = p_generation;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  PERFORM hon.saas_creative_evidence_actor(p_subject, g.requested_by);
  PERFORM hon.hq_creative_lock_period(g.period_start);
  SELECT * INTO g FROM hon.hq_creative_generations WHERE id = p_generation FOR UPDATE;
  IF g.status <> 'GENERATING' THEN RAISE EXCEPTION 'SAAS_TRANSITION_NOT_ALLOWED' USING ERRCODE = '40001'; END IF;
  -- HJ3: once SUBMITTED only the worker records; while PERMITTED the requester may record NOT_SENT, FAILED or UNKNOWN
  -- (only the API knows what the submit did), never SUCCEEDED or INTERRUPTED. Without a job, a SUCCEEDED is accepted only
  -- for the server's synthetic runtimes (model codes synthetic-*), so the daily provider limit can never be skipped.
  SELECT * INTO job FROM hon.hq_creative_provider_jobs WHERE generation_id = g.id FOR UPDATE;
  IF FOUND THEN
    IF job.status NOT IN ('PERMITTED','SUBMITTED') THEN RAISE EXCEPTION 'SAAS_TRANSITION_NOT_ALLOWED' USING ERRCODE = '40001'; END IF;
    IF p_job_status IS NULL AND (job.status = 'SUBMITTED' OR outcome = 'SUCCEEDED' OR reason = 'INTERRUPTED') THEN
      RAISE EXCEPTION 'CREATIVE_GENERATION_HAS_PROVIDER_JOB' USING ERRCODE = '40001';
    END IF;
  ELSIF p_job_status IS NOT NULL THEN
    RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002';
  ELSIF outcome = 'SUCCEEDED' AND g.model_code !~ '^synthetic-' THEN
    RAISE EXCEPTION 'CREATIVE_PROVIDER_PERMIT_REQUIRED' USING ERRCODE = '40001';
  END IF;
  at := clock_timestamp();
  IF reason = 'INTERRUPTED' AND at < g.created_at + interval '120 seconds' THEN
    RAISE EXCEPTION 'CREATIVE_GENERATION_IN_PROGRESS' USING ERRCODE = '40001';
  END IF;
  IF outcome = 'SUCCEEDED' THEN
    n := (p->>'finalUnits')::integer;
    IF n > g.units OR (g.media_kind = 'VIDEO' AND jsonb_array_length(p->'assets') <> 1) THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
    FOR a IN SELECT x FROM jsonb_array_elements(p->'assets') x LOOP
      IF jsonb_typeof(a) <> 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(a) k) IS DISTINCT FROM ARRAY['durationSeconds','height','mediaType','providerAssetReference','width']
        OR coalesce(a->>'mediaType', '') NOT IN (CASE g.media_kind WHEN 'IMAGE' THEN 'image/png' ELSE 'video/mp4' END, CASE g.media_kind WHEN 'IMAGE' THEN 'image/webp' ELSE 'video/mp4' END)
        OR coalesce(jsonb_typeof(a->'width'), '') <> 'number' OR (a->>'width') !~ '^[1-9][0-9]{0,3}$' OR (a->>'width')::integer > 8192
        OR coalesce(jsonb_typeof(a->'height'), '') <> 'number' OR (a->>'height') !~ '^[1-9][0-9]{0,3}$' OR (a->>'height')::integer > 8192
        OR (g.media_kind = 'IMAGE' AND jsonb_typeof(a->'durationSeconds') <> 'null')
        OR (g.media_kind = 'VIDEO' AND NOT (jsonb_typeof(a->'durationSeconds') = 'number' AND (a->>'durationSeconds') ~ '^[1-9][0-9]{0,2}$' AND (a->>'durationSeconds')::integer <= 600))
        OR coalesce(jsonb_typeof(a->'providerAssetReference'), '') <> 'string' OR (a->>'providerAssetReference') !~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,199}$' THEN
        RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
      END IF;
    END LOOP;
    UPDATE hon.hq_creative_generations SET status = 'SUCCEEDED', final_units = n, charged_credits = n * credits_per_unit, cost_status = 'RECORDED',
      provider_cost_microunits = (p->>'providerCostMicrounits')::bigint, provider_cost_basis = p->>'providerCostBasis', version = version + 1, completed_at = greatest(at, created_at)
    WHERE id = g.id RETURNING * INTO g;
    FOR a IN SELECT x FROM jsonb_array_elements(p->'assets') x LOOP
      i := i + 1;
      INSERT INTO hon.hq_creative_generation_assets (generation_id, ordinal, media_type, width, height, duration_seconds, origin, provider_asset_reference, created_at)
      VALUES (g.id, i, a->>'mediaType', (a->>'width')::integer, (a->>'height')::integer, (a->>'durationSeconds')::integer,
        CASE WHEN p_job_status IS NULL THEN 'SYNTHETIC' ELSE 'PROVIDER' END, a->>'providerAssetReference', at);
    END LOOP;
  ELSIF outcome = 'FAILED' THEN
    UPDATE hon.hq_creative_generations SET status = 'FAILED', failure_reason = reason,
      cost_status = CASE WHEN jsonb_typeof(p->'providerCostMicrounits') = 'number' THEN 'RECORDED' ELSE 'UNKNOWN' END,
      provider_cost_microunits = (p->>'providerCostMicrounits')::bigint, provider_cost_basis = p->>'providerCostBasis', version = version + 1,
      completed_at = greatest(at, created_at)
    WHERE id = g.id RETURNING * INTO g;
  ELSIF outcome = 'NOT_SENT' THEN
    UPDATE hon.hq_creative_generations SET status = 'FAILED', failure_reason = reason, cost_status = 'RECORDED', provider_cost_microunits = 0,
      version = version + 1, completed_at = greatest(at, created_at)
    WHERE id = g.id RETURNING * INTO g;
  ELSE
    UPDATE hon.hq_creative_generations SET status = 'UNDER_REVIEW', failure_reason = reason, version = version + 1, completed_at = greatest(at, created_at)
    WHERE id = g.id RETURNING * INTO g;
  END IF;
  IF job.id IS NOT NULL THEN
    UPDATE hon.hq_creative_provider_jobs SET status = coalesce(p_job_status, 'RECORDED'), lease_token = NULL, lease_expires_at = NULL,
        closed_at = at, closed_by = CASE WHEN p_job_status IS NULL THEN 'REQUESTER' WHEN p_job_status = 'TIMED_OUT' THEN 'DEADLINE' ELSE 'WORKER' END,
        version = version + 1
      WHERE id = job.id AND status IN ('PERMITTED','SUBMITTED');
    IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_TRANSITION_NOT_ALLOWED' USING ERRCODE = '40001'; END IF;
  END IF;
  RETURN hon.hq_creative_receipt(g, false);
END $$;

-- The runtime entry point keeps its 0253 signature: the requester records with no job status.
CREATE OR REPLACE FUNCTION hon.record_hq_creative_generation_result(p_subject text, p_generation uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
BEGIN
  RETURN hon.hq_creative_record_result(p_subject, p_generation, p, NULL);
END $$;

-- Close one open HQ job with the given outcome (as 0354 creative_close_provider_job). A requester no longer usable, or a
-- generation the HQ owner already resolved, closes the job without recording and keeps the provider's answer as evidence.
CREATE FUNCTION hon.hq_creative_close_provider_job(j hon.hq_creative_provider_jobs, p jsonb, p_status text) RETURNS text
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, hon AS $$
DECLARE g hon.hq_creative_generations%ROWTYPE; subject text; final text;
BEGIN
  SELECT * INTO g FROM hon.hq_creative_generations WHERE id = j.generation_id;
  subject := hon.creative_requester_subject(g.requested_by);
  IF g.status <> 'GENERATING' THEN final := 'RESOLVED_ELSEWHERE';
  ELSIF subject IS NULL THEN final := 'REQUESTER_UNAVAILABLE';
  ELSE
    BEGIN
      PERFORM hon.hq_creative_record_result(subject, g.id, p, p_status);
      RETURN p_status;
    EXCEPTION WHEN serialization_failure THEN
      SELECT * INTO g FROM hon.hq_creative_generations WHERE id = j.generation_id;
      IF g.status = 'GENERATING' THEN RAISE; END IF;
      final := 'RESOLVED_ELSEWHERE';
    END;
  END IF;
  UPDATE hon.hq_creative_provider_jobs SET status = final, lease_token = NULL, lease_expires_at = NULL, closed_at = clock_timestamp(),
      closed_by = CASE WHEN p_status = 'TIMED_OUT' THEN 'DEADLINE' ELSE 'WORKER' END, provider_result = p, version = version + 1
    WHERE id = j.id AND status IN ('PERMITTED','SUBMITTED');
  RETURN final;
END $$;

-- ---------- HJ4 worker (hon_communication_worker) ----------
CREATE FUNCTION hon.claim_hq_creative_provider_jobs(p_limit integer, p_lease_seconds integer)
RETURNS TABLE(job_id uuid, lease_token uuid, provider_id text, provider_job_id text, model_code text, operation_code text, media_kind text,
  units integer, format text, poll_count integer, deadline_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE j hon.hq_creative_provider_jobs%ROWTYPE; at timestamptz := clock_timestamp(); token uuid;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 25 OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 300 THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  FOR j IN SELECT * FROM hon.hq_creative_provider_jobs x WHERE x.status IN ('PERMITTED','SUBMITTED') AND x.deadline_at <= at
      AND (x.lease_expires_at IS NULL OR x.lease_expires_at <= at) ORDER BY x.deadline_at, x.id LIMIT 100 FOR UPDATE SKIP LOCKED LOOP
    BEGIN
      PERFORM hon.hq_creative_close_provider_job(j, jsonb_build_object('outcome','UNKNOWN','finalUnits',NULL,'providerCostMicrounits',NULL,
        'failureReason','PROVIDER_UNKNOWN','assets',NULL), 'TIMED_OUT');
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END LOOP;
  FOR j IN SELECT * FROM hon.hq_creative_provider_jobs x WHERE x.status = 'SUBMITTED' AND x.next_poll_at <= at AND x.deadline_at > at
      AND (x.lease_expires_at IS NULL OR x.lease_expires_at <= at) ORDER BY x.next_poll_at, x.id LIMIT p_limit FOR UPDATE SKIP LOCKED LOOP
    token := gen_random_uuid();
    UPDATE hon.hq_creative_provider_jobs x SET lease_token = token, lease_expires_at = at + make_interval(secs => p_lease_seconds), version = x.version + 1
      WHERE x.id = j.id;
    SELECT j.id, token, j.provider_id, j.provider_job_id, g.model_code, g.operation_code, g.media_kind, g.units, g.format, j.poll_count, j.deadline_at
      INTO job_id, lease_token, provider_id, provider_job_id, model_code, operation_code, media_kind, units, format, poll_count, deadline_at
      FROM hon.hq_creative_generations g WHERE g.id = j.generation_id;
    RETURN NEXT;
  END LOOP;
END $$;

CREATE FUNCTION hon.hq_creative_leased_job(p_job uuid, p_lease uuid) RETURNS hon.hq_creative_provider_jobs
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, hon AS $$
DECLARE j hon.hq_creative_provider_jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM hon.hq_creative_provider_jobs WHERE id = p_job FOR UPDATE;
  IF NOT FOUND OR j.status <> 'SUBMITTED' OR j.lease_token IS DISTINCT FROM p_lease OR j.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'CREATIVE_JOB_LEASE_LOST' USING ERRCODE = '40001';
  END IF;
  RETURN j;
END $$;

CREATE FUNCTION hon.record_hq_creative_provider_job_poll(p_job uuid, p_lease uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE j hon.hq_creative_provider_jobs%ROWTYPE; at timestamptz := clock_timestamp();
BEGIN
  IF p_job IS NULL OR p_lease IS NULL THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  j := hon.hq_creative_leased_job(p_job, p_lease);
  UPDATE hon.hq_creative_provider_jobs SET poll_count = poll_count + 1, lease_token = NULL, lease_expires_at = NULL,
      next_poll_at = at + make_interval(secs => CASE WHEN j.poll_count = 0 THEN 20 WHEN j.poll_count = 1 THEN 40 ELSE 60 END), version = version + 1
    WHERE id = j.id RETURNING * INTO j;
  RETURN jsonb_build_object('status', j.status, 'nextPollAt', hon.saas_ts(j.next_poll_at));
END $$;

-- RESULT: FAILED or UNKNOWN only (as 0691); a success is recorded with its stored files below.
CREATE FUNCTION hon.record_hq_creative_provider_job_result(p_job uuid, p_lease uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE j hon.hq_creative_provider_jobs%ROWTYPE;
BEGIN
  IF p_job IS NULL OR p_lease IS NULL OR p IS NULL OR jsonb_typeof(p) <> 'object' OR coalesce(p->>'outcome', '') NOT IN ('FAILED','UNKNOWN')
    OR coalesce(p->>'failureReason', '') = 'INTERRUPTED' THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  j := hon.hq_creative_leased_job(p_job, p_lease);
  RETURN jsonb_build_object('status', hon.hq_creative_close_provider_job(j, p, 'RECORDED'));
END $$;

CREATE FUNCTION hon.record_hq_creative_provider_job_stored_result(p_job uuid, p_lease uuid, p jsonb, p_objects jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE j hon.hq_creative_provider_jobs%ROWTYPE; final text; n integer; i integer; o jsonb; a jsonb; asset uuid; at timestamptz;
BEGIN
  IF p_job IS NULL OR p_lease IS NULL OR p IS NULL OR jsonb_typeof(p) <> 'object' OR coalesce(p->>'outcome', '') <> 'SUCCEEDED'
    OR jsonb_typeof(p->'assets') IS DISTINCT FROM 'array' OR p_objects IS NULL OR jsonb_typeof(p_objects) <> 'array'
    OR jsonb_array_length(p_objects) <> jsonb_array_length(p->'assets') OR jsonb_array_length(p_objects) NOT BETWEEN 1 AND 8 THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  n := jsonb_array_length(p_objects);
  FOR i IN 0 .. n - 1 LOOP
    o := p_objects->i; a := p->'assets'->i;
    IF jsonb_typeof(o) <> 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(o) k) IS DISTINCT FROM ARRAY['byteSize','sha256']
      OR coalesce(jsonb_typeof(o->'byteSize'), '') <> 'number' OR (o->>'byteSize') !~ '^[1-9][0-9]{0,8}$'
      OR coalesce(jsonb_typeof(o->'sha256'), '') <> 'string' OR (o->>'sha256') !~ '^[0-9a-f]{64}$'
      OR jsonb_typeof(a) <> 'object' OR coalesce(a->>'mediaType', '') NOT IN ('image/png','image/webp','video/mp4')
      OR (o->>'byteSize')::bigint > (CASE WHEN a->>'mediaType' = 'video/mp4' THEN 209715200 ELSE 26214400 END) THEN
      RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  j := hon.hq_creative_leased_job(p_job, p_lease);
  final := hon.hq_creative_close_provider_job(j, p, 'RECORDED');
  at := clock_timestamp();
  FOR i IN 1 .. n LOOP
    o := p_objects->(i - 1); a := p->'assets'->(i - 1); asset := NULL;
    IF final = 'RECORDED' THEN
      SELECT x.id INTO asset FROM hon.hq_creative_generation_assets x WHERE x.generation_id = j.generation_id AND x.ordinal = i;
      IF asset IS NULL THEN RAISE EXCEPTION 'SAAS_TRANSITION_NOT_ALLOWED' USING ERRCODE = '40001'; END IF;
    END IF;
    INSERT INTO hon.hq_creative_stored_objects(job_id, ordinal, storage_key, media_type, byte_size, sha256, asset_id, stored_at)
      VALUES (j.id, i, 'hq-creative/' || j.id::text || '/' || i::text, a->>'mediaType', (o->>'byteSize')::bigint, o->>'sha256', asset, at);
  END LOOP;
  RETURN jsonb_build_object('status', final);
END $$;

-- ---------- HJ5/HJ6 HQ reads, delete and review (hon_runtime) ----------
CREATE FUNCTION hon.hq_creative_object(p_asset uuid, p_lock boolean) RETURNS hon.hq_creative_stored_objects
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, hon AS $$
DECLARE obj hon.hq_creative_stored_objects%ROWTYPE;
BEGIN
  IF p_asset IS NULL THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  IF p_lock THEN SELECT * INTO obj FROM hon.hq_creative_stored_objects WHERE asset_id = p_asset FOR UPDATE;
  ELSE SELECT * INTO obj FROM hon.hq_creative_stored_objects WHERE asset_id = p_asset; END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  RETURN obj;
END $$;

CREATE FUNCTION hon.authorize_hq_creative_asset_read(p_subject text, p_asset uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE obj hon.hq_creative_stored_objects%ROWTYPE;
BEGIN
  PERFORM hon.require_hq_marketing_actor(p_subject, false);
  obj := hon.hq_creative_object(p_asset, false);
  IF obj.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'CREATIVE_ASSET_DELETED' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('assetId', obj.asset_id, 'storageKey', obj.storage_key, 'mediaType', obj.media_type, 'byteSize', obj.byte_size);
END $$;

CREATE FUNCTION hon.delete_hq_creative_asset(p_subject text, p_asset uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid; obj hon.hq_creative_stored_objects%ROWTYPE;
BEGIN
  actor := hon.require_hq_marketing_actor(p_subject, true);
  obj := hon.hq_creative_object(p_asset, true);
  IF obj.deleted_at IS NULL THEN
    UPDATE hon.hq_creative_stored_objects SET deleted_at = greatest(clock_timestamp(), stored_at), deleted_by_principal_id = actor
      WHERE id = obj.id RETURNING * INTO obj;
  END IF;
  RETURN jsonb_build_object('assetId', obj.asset_id, 'storageKey', obj.storage_key, 'fileRemoved', obj.removed_at IS NOT NULL);
END $$;

CREATE FUNCTION hon.confirm_hq_creative_asset_removed(p_subject text, p_asset uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE obj hon.hq_creative_stored_objects%ROWTYPE;
BEGIN
  PERFORM hon.require_hq_marketing_actor(p_subject, true);
  obj := hon.hq_creative_object(p_asset, true);
  IF obj.deleted_at IS NULL THEN RAISE EXCEPTION 'SAAS_TRANSITION_NOT_ALLOWED' USING ERRCODE = '40001'; END IF;
  IF obj.removed_at IS NULL THEN
    UPDATE hon.hq_creative_stored_objects SET removed_at = greatest(clock_timestamp(), deleted_at) WHERE id = obj.id RETURNING * INTO obj;
  END IF;
  RETURN jsonb_build_object('assetId', obj.asset_id, 'fileRemoved', true);
END $$;

CREATE FUNCTION hon.hq_creative_asset_review(p_asset uuid) RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT CASE WHEN a.origin = 'SYNTHETIC' THEN 'NOT_REQUIRED' ELSE coalesce((SELECT r.decision FROM hon.hq_creative_asset_reviews r WHERE r.asset_id = a.id), 'PENDING') END
    FROM hon.hq_creative_generation_assets a WHERE a.id = p_asset
$$;

-- Approve or reject a PROVIDER asset once; the same decision again is a replay, a different one is refused.
CREATE FUNCTION hon.review_hq_creative_asset(p_subject text, p_asset uuid, p_decision text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid; a hon.hq_creative_generation_assets%ROWTYPE; r hon.hq_creative_asset_reviews%ROWTYPE;
BEGIN
  IF p_asset IS NULL OR p_decision IS NULL OR p_decision NOT IN ('APPROVED','REJECTED') THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  actor := hon.require_hq_marketing_actor(p_subject, true);
  SELECT * INTO a FROM hon.hq_creative_generation_assets WHERE id = p_asset;
  IF NOT FOUND THEN RAISE EXCEPTION 'SAAS_UNAVAILABLE' USING ERRCODE = 'P0002'; END IF;
  IF a.origin <> 'PROVIDER' THEN RAISE EXCEPTION 'CREATIVE_REVIEW_NOT_REQUIRED' USING ERRCODE = '23514'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hq-creative-review:' || p_asset::text, 0));
  SELECT * INTO r FROM hon.hq_creative_asset_reviews WHERE asset_id = p_asset;
  IF FOUND THEN
    IF r.decision = p_decision THEN RETURN jsonb_build_object('assetId', p_asset, 'review', r.decision, 'replayed', true); END IF;
    RAISE EXCEPTION 'SAAS_TRANSITION_NOT_ALLOWED' USING ERRCODE = '40001';
  END IF;
  IF EXISTS (SELECT 1 FROM hon.hq_creative_stored_objects o WHERE o.asset_id = p_asset AND o.deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'CREATIVE_ASSET_DELETED' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO hon.hq_creative_asset_reviews(asset_id, decision, reviewed_by, reviewed_at) VALUES (p_asset, p_decision, actor, clock_timestamp());
  RETURN jsonb_build_object('assetId', p_asset, 'review', p_decision, 'replayed', false);
END $$;

-- The HQ generation JSON gains per-asset 'stored' (a file HON holds and has not deleted) and 'review'.
CREATE OR REPLACE FUNCTION hon.hq_creative_generation_json(g hon.hq_creative_generations) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object('generationId', g.id, 'periodStart', to_char(g.period_start, 'YYYY-MM-DD'),
    'campaign', (SELECT jsonb_build_object('campaignId', c.id, 'code', c.code, 'name', c.name) FROM hon.hq_marketing_campaigns c WHERE c.id = g.campaign_id),
    'operationCode', g.operation_code, 'mediaKind', g.media_kind, 'units', g.units, 'format', g.format, 'prompt', g.prompt,
    'status', g.status, 'failureReason', g.failure_reason, 'reservedCredits', g.reserved_credits, 'chargedCredits', g.charged_credits,
    'requestedBy', hon.hq_marketing_person_json(g.requested_by), 'version', g.version,
    'createdAt', hon.saas_ts(g.created_at), 'completedAt', CASE WHEN g.completed_at IS NULL THEN NULL ELSE hon.saas_ts(g.completed_at) END,
    'assets', CASE WHEN g.status = 'SUCCEEDED' THEN coalesce((SELECT jsonb_agg(jsonb_build_object('assetId', a.id, 'ordinal', a.ordinal,
        'mediaType', a.media_type, 'width', a.width, 'height', a.height, 'durationSeconds', a.duration_seconds, 'origin', a.origin,
        'stored', EXISTS (SELECT 1 FROM hon.hq_creative_stored_objects o WHERE o.asset_id = a.id AND o.deleted_at IS NULL),
        'review', hon.hq_creative_asset_review(a.id)) ORDER BY a.ordinal)
      FROM hon.hq_creative_generation_assets a WHERE a.generation_id = g.id), '[]'::jsonb) ELSE '[]'::jsonb END)
$$;

-- ---------- ACL ----------
DO $$ DECLARE t text; r text; col text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['hq_creative_provider_jobs','hq_creative_stored_objects','hq_creative_asset_reviews'] LOOP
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
      AND p.proname IN ('creative_provider_committed_micros','hq_creative_provider_job_json','begin_hq_creative_provider_submission',
        'record_hq_creative_provider_submission','hq_creative_record_result','record_hq_creative_generation_result','hq_creative_close_provider_job',
        'claim_hq_creative_provider_jobs','hq_creative_leased_job','record_hq_creative_provider_job_poll','record_hq_creative_provider_job_result',
        'record_hq_creative_provider_job_stored_result','hq_creative_object','authorize_hq_creative_asset_read','delete_hq_creative_asset',
        'confirm_hq_creative_asset_removed','hq_creative_asset_review','review_hq_creative_asset','hq_creative_generation_json') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.record_hq_creative_generation_result(text,uuid,jsonb), hon.begin_hq_creative_provider_submission(text,uuid),
      hon.record_hq_creative_provider_submission(text,uuid,text), hon.authorize_hq_creative_asset_read(text,uuid),
      hon.delete_hq_creative_asset(text,uuid), hon.confirm_hq_creative_asset_removed(text,uuid), hon.review_hq_creative_asset(text,uuid,text) TO hon_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.claim_hq_creative_provider_jobs(integer,integer), hon.record_hq_creative_provider_job_poll(uuid,uuid),
      hon.record_hq_creative_provider_job_result(uuid,uuid,jsonb), hon.record_hq_creative_provider_job_stored_result(uuid,uuid,jsonb,jsonb)
      TO hon_communication_worker;
  END IF;
END $$;

COMMIT;
