BEGIN;

-- 0728 Program archive keeps the status it came from. Calendar settings > Programs (PR #727) archives a program by setting
-- the existing CANCELLED status, which every program picker, shared calendar and kiosk read already leaves out. Restore
-- used to always set DRAFT, so a SCHEDULED program (for example a sample-data program, or one used for walk-in ClassPass,
-- which needs SCHEDULED: 0117, 0538) came back unusable there. Archive now records the status it replaced and restore puts
-- it back. Programs archived before this migration have no record and restore to DRAFT, as before.
-- The runtime role gets UPDATE on exactly the columns those commands write (the canonical Supabase grant file 010 resets
-- table privileges and was missing it): never the program id, organization, school or creation time. Forced RLS and the
-- API's program.manage check still scope every write to one school. No read, policy, message, provider, payment or
-- entitlement changes.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Program archive status requires a trusted migration owner';
  END IF;
  IF to_regclass('hon.programs') IS NULL THEN
    RAISE EXCEPTION 'Apply scheduling (0032) first';
  END IF;
END $$;

ALTER TABLE hon.programs ADD COLUMN archived_from_status hon.schedule_item_status;
ALTER TABLE hon.programs ADD CONSTRAINT programs_archived_from_status_check
  CHECK (archived_from_status IS NULL OR (status = 'CANCELLED' AND archived_from_status <> 'CANCELLED'));
COMMENT ON COLUMN hon.programs.archived_from_status IS
  'While a program is archived (CANCELLED) from Calendar settings: the status it had before, which restore puts back. NULL otherwise.';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    REVOKE UPDATE ON TABLE hon.programs FROM hon_runtime;
    GRANT UPDATE (name, description, minimum_age_months, maximum_age_months, status, archived_from_status, version, updated_at)
      ON TABLE hon.programs TO hon_runtime;
  END IF;
END $$;

COMMIT;
