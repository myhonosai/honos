BEGIN;

-- 0741 Belt certificate size for the design editor (coordinator-allocated 2026-12-04; spec docs/architecture/BELT_CERTIFICATE_MAKER.md).
-- Owner decision (David, 2026-12-04 18:51Z, card "Which marketing-plan feature should I build first?"): "Belt certificate maker".
--   C1  A design may use CERTIFICATE_LETTER: US letter landscape, 11 x 8.5 in (792 x 612 points), one side.
--   C2  Every existing size keeps its exact width, height and sides, so every saved school (0617) and HQ (0678) design
--       and every AI draft request (0705) stays valid.
--   C3  Only hon.creative_design_size changes: same signature, volatility, owner, grants and search path (CREATE OR REPLACE
--       keeps them). The table checks and hon.creative_design_document_ok that call it are unchanged.
-- Nothing here reads students, sends, publishes, charges, spends credits or calls an AI or any other outside service.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.creative_design_size(text)') IS NULL OR to_regclass('hon.school_creative_designs') IS NULL
    OR to_regclass('hon.hq_creative_designs') IS NULL THEN RAISE EXCEPTION '0741 requires 0617 and 0678'; END IF;
END $$;

-- DE2 sizes: width and height in points (print, 72 per inch) or pixels (screen), and the number of sides.
CREATE OR REPLACE FUNCTION hon.creative_design_size(p_code text,OUT width numeric,OUT height numeric,OUT sides integer)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT s.w,s.h,s.n FROM (VALUES ('FLYER_LETTER',612::numeric,792::numeric,1),('FLYER_HALF',396,612,1),('POSTER_11X17',792,1224,1),
    ('POSTER_18X24',1296,1728,1),('POSTCARD_4X6',432,288,2),('POSTCARD_5X7',504,360,2),('SOCIAL_SQUARE',1080,1080,1),
    ('SOCIAL_STORY',1080,1920,1),('EVENT_COVER',1920,1005,1),('CERTIFICATE_LETTER',792,612,1)) s(code,w,h,n) WHERE s.code=p_code
$$;

DO $$ BEGIN
  IF (hon.creative_design_size('CERTIFICATE_LETTER')).width IS DISTINCT FROM 792 OR (hon.creative_design_size('CERTIFICATE_LETTER')).height IS DISTINCT FROM 612
    OR (hon.creative_design_size('CERTIFICATE_LETTER')).sides IS DISTINCT FROM 1 OR (hon.creative_design_size('FLYER_LETTER')).width IS DISTINCT FROM 612
    OR (hon.creative_design_size('POSTCARD_4X6')).sides IS DISTINCT FROM 2 OR (hon.creative_design_size('CERTIFICATE_A4')).sides IS NOT NULL
    OR (EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime')
      AND has_function_privilege('hon_runtime','hon.creative_design_size(text)'::regprocedure,'EXECUTE')) THEN
    RAISE EXCEPTION '0741 certificate size self-check failed'; END IF;
END $$;

COMMIT;
