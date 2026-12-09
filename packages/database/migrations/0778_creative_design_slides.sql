BEGIN;

-- 0778 Slide decks in the design editor (coordinator-allocated 2026-12-09; spec /mnt/project-files/slide-show/SPEC.md,
-- docs/architecture/CREATIVE_DESIGN_SLIDES.md). Owner decision (David, marketing plan): build slide shows, decks in the design
-- editor first, then a lobby TV mode.
--   S1  A design may use SLIDES_16_9: 1920 x 1080 px (screen), 1 to 20 slides.
--   S2  Only SLIDES_16_9 has a variable page count. Every other size keeps its exact width, height and sides, so every saved
--       school (0617) and HQ (0678) design and every AI draft request (0705) stays valid.
--   S3  Only hon.creative_design_size and hon.creative_design_document_ok change: same signatures, volatility, owner, grants
--       and search paths (CREATE OR REPLACE keeps them). Element ids stay unique across the whole deck.
-- Nothing here reads students, sends, publishes, charges, spends credits or calls an AI or any other outside service.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.creative_design_size(text)') IS NULL OR to_regprocedure('hon.creative_design_document_ok(jsonb,text)') IS NULL
    OR to_regclass('hon.school_creative_designs') IS NULL OR to_regclass('hon.hq_creative_designs') IS NULL
    OR (hon.creative_design_size('CERTIFICATE_LETTER')).sides IS NULL THEN RAISE EXCEPTION '0778 requires 0617, 0678, 0703 and 0741'; END IF;
END $$;

-- DE2 sizes: width and height in points (print, 72 per inch) or pixels (screen), and the number of sides (for SLIDES_16_9 the
-- most slides).
CREATE OR REPLACE FUNCTION hon.creative_design_size(p_code text,OUT width numeric,OUT height numeric,OUT sides integer)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT s.w,s.h,s.n FROM (VALUES ('FLYER_LETTER',612::numeric,792::numeric,1),('FLYER_HALF',396,612,1),('POSTER_11X17',792,1224,1),
    ('POSTER_18X24',1296,1728,1),('POSTCARD_4X6',432,288,2),('POSTCARD_5X7',504,360,2),('SOCIAL_SQUARE',1080,1080,1),
    ('SOCIAL_STORY',1080,1920,1),('EVENT_COVER',1920,1005,1),('CERTIFICATE_LETTER',792,612,1),('SLIDES_16_9',1920,1080,20)) s(code,w,h,n) WHERE s.code=p_code
$$;

-- DE2 the document shape, the same rules as validateCreativeDesignDocument in @hon/contracts. 0778: a SLIDES_16_9 deck has 1 to 20
-- pages; every other size exactly its sides.
CREATE OR REPLACE FUNCTION hon.creative_design_document_ok(d jsonb,p_size text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
DECLARE sz record; pg jsonb; e jsonb; k text; keys text[]; ids text[]:='{}'; w numeric; h numeric; t text;
BEGIN
  SELECT * INTO sz FROM hon.creative_design_size(p_size);
  IF sz.sides IS NULL OR jsonb_typeof(d) IS DISTINCT FROM 'object' OR length(d::text)>330000
    OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(d) x) IS DISTINCT FROM ARRAY['pages','v']
    OR d->'v' IS DISTINCT FROM '1'::jsonb OR jsonb_typeof(d->'pages') IS DISTINCT FROM 'array' OR (jsonb_array_length(d->'pages')<>sz.sides
      AND NOT (p_size='SLIDES_16_9' AND jsonb_array_length(d->'pages') BETWEEN 1 AND sz.sides))
    THEN RETURN false; END IF;
  w:=sz.width; h:=sz.height;
  FOR pg IN SELECT x FROM jsonb_array_elements(d->'pages') x LOOP
    IF jsonb_typeof(pg) IS DISTINCT FROM 'object' OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(pg) x) IS DISTINCT FROM ARRAY['background','elements']
      OR NOT hon.creative_design_color_ok(pg->'background',false) OR jsonb_typeof(pg->'elements') IS DISTINCT FROM 'array'
      OR jsonb_array_length(pg->'elements')>150 THEN RETURN false; END IF;
    FOR e IN SELECT x FROM jsonb_array_elements(pg->'elements') x LOOP
      IF jsonb_typeof(e) IS DISTINCT FROM 'object' OR jsonb_typeof(e->'kind') IS DISTINCT FROM 'string' THEN RETURN false; END IF;
      k:=e->>'kind';
      keys:=ARRAY['h','id','kind','locked','opacity','rotation','w','x','y']||CASE k
        WHEN 'text' THEN ARRAY['align','bold','color','font','italic','lineHeight','size','text']
        WHEN 'rect' THEN ARRAY['fill','radius','stroke','strokeWidth']
        WHEN 'ellipse' THEN ARRAY['fill','stroke','strokeWidth']
        WHEN 'line' THEN ARRAY['stroke','strokeWidth']
        WHEN 'image' THEN ARRAY['fit','imageId']
        WHEN 'qr' THEN ARRAY['background','color','data'] END;
      IF keys IS NULL OR array_length(keys,1)=9 THEN RETURN false; END IF;
      IF (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(e) x) IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(keys) x)
        OR jsonb_typeof(e->'id') IS DISTINCT FROM 'string' OR e->>'id' !~ '^[a-z0-9-]{1,40}$' OR e->>'id'=ANY(ids)
        OR NOT hon.creative_design_num_ok(e->'x',-2*w,3*w) OR NOT hon.creative_design_num_ok(e->'y',-2*h,3*h)
        OR NOT ((k='line' AND hon.creative_design_num_ok(e->'w',-3*w,3*w) AND hon.creative_design_num_ok(e->'h',-3*h,3*h))
          OR (k<>'line' AND hon.creative_design_num_ok(e->'w',0.01,3*w) AND hon.creative_design_num_ok(e->'h',0.01,3*h)))
        OR NOT hon.creative_design_num_ok(e->'rotation',-360,360) OR NOT hon.creative_design_num_ok(e->'opacity',0,1)
        OR jsonb_typeof(e->'locked') IS DISTINCT FROM 'boolean' THEN RETURN false; END IF;
      ids:=ids||(e->>'id');
      IF k='text' THEN
        t:=e->>'text';
        IF jsonb_typeof(e->'text') IS DISTINCT FROM 'string' OR length(t) NOT BETWEEN 1 AND 2000 OR t ~ '[\x01-\x09\x0b-\x1f\x7f‎‏‪-‮⁦-⁩﻿]'
          OR jsonb_typeof(e->'font') IS DISTINCT FROM 'string' OR e->>'font' NOT IN ('SANS','SERIF','DISPLAY','ROUNDED','HANDWRITING','MONO',
            'MONTSERRAT','POPPINS','OSWALD','BEBAS','ANTON','ARCHIVO_BLACK','PLAYFAIR','MERRIWEATHER','RALEWAY','NUNITO',
            'ROBOTO_SLAB','MARKER','PACIFICO','DANCING','LOBSTER','BANGERS')
          OR NOT hon.creative_design_num_ok(e->'size',4,600) OR jsonb_typeof(e->'bold') IS DISTINCT FROM 'boolean'
          OR jsonb_typeof(e->'italic') IS DISTINCT FROM 'boolean' OR NOT hon.creative_design_color_ok(e->'color',false)
          OR jsonb_typeof(e->'align') IS DISTINCT FROM 'string' OR e->>'align' NOT IN ('left','center','right')
          OR NOT hon.creative_design_num_ok(e->'lineHeight',0.8,3) THEN RETURN false; END IF;
      ELSIF k IN ('rect','ellipse') THEN
        IF NOT hon.creative_design_color_ok(e->'fill',true) OR NOT hon.creative_design_color_ok(e->'stroke',true)
          OR NOT hon.creative_design_num_ok(e->'strokeWidth',0,200) OR (k='rect' AND NOT hon.creative_design_num_ok(e->'radius',0,2000)) THEN RETURN false; END IF;
      ELSIF k='line' THEN
        IF NOT hon.creative_design_color_ok(e->'stroke',false) OR NOT hon.creative_design_num_ok(e->'strokeWidth',0.5,200) THEN RETURN false; END IF;
      ELSIF k='qr' THEN
        IF jsonb_typeof(e->'data') IS DISTINCT FROM 'string' OR length(e->>'data') NOT BETWEEN 1 AND 200 OR e->>'data' !~ '^[\x20-\x7e]+$'
          OR NOT hon.creative_design_color_ok(e->'color',false) OR NOT hon.creative_design_color_ok(e->'background',true) THEN RETURN false; END IF;
      ELSE
        IF jsonb_typeof(e->'imageId') IS DISTINCT FROM 'string' OR e->>'imageId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          OR jsonb_typeof(e->'fit') IS DISTINCT FROM 'string' OR e->>'fit' NOT IN ('cover','contain') THEN RETURN false; END IF;
      END IF;
    END LOOP;
  END LOOP;
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION hon.creative_design_document_ok(jsonb,text) FROM PUBLIC;

DO $$ DECLARE page jsonb:='{"background":"#FFFFFF","elements":[]}'; BEGIN
  IF (hon.creative_design_size('SLIDES_16_9')).width IS DISTINCT FROM 1920 OR (hon.creative_design_size('SLIDES_16_9')).height IS DISTINCT FROM 1080
    OR (hon.creative_design_size('SLIDES_16_9')).sides IS DISTINCT FROM 20 OR (hon.creative_design_size('CERTIFICATE_LETTER')).width IS DISTINCT FROM 792
    OR (hon.creative_design_size('POSTCARD_4X6')).sides IS DISTINCT FROM 2 OR (hon.creative_design_size('SLIDES_4_3')).sides IS NOT NULL
    OR NOT hon.creative_design_document_ok(jsonb_build_object('v',1,'pages',jsonb_build_array(page)),'SLIDES_16_9')
    OR NOT hon.creative_design_document_ok(jsonb_build_object('v',1,'pages',(SELECT jsonb_agg(page) FROM generate_series(1,20))),'SLIDES_16_9')
    OR hon.creative_design_document_ok(jsonb_build_object('v',1,'pages',(SELECT jsonb_agg(page) FROM generate_series(1,21))),'SLIDES_16_9')
    OR hon.creative_design_document_ok(jsonb_build_object('v',1,'pages','[]'::jsonb),'SLIDES_16_9')
    OR hon.creative_design_document_ok(jsonb_build_object('v',1,'pages',jsonb_build_array(page)),'POSTCARD_4X6')
    OR NOT hon.creative_design_document_ok(jsonb_build_object('v',1,'pages',jsonb_build_array(page,page)),'POSTCARD_4X6')
    OR hon.creative_design_document_ok(jsonb_build_object('v',1,'pages',jsonb_build_array(page,page)),'FLYER_LETTER')
    OR (EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime')
      AND (has_function_privilege('hon_runtime','hon.creative_design_size(text)'::regprocedure,'EXECUTE')
        OR has_function_privilege('hon_runtime','hon.creative_design_document_ok(jsonb,text)'::regprocedure,'EXECUTE'))) THEN
    RAISE EXCEPTION '0778 slide size self-check failed'; END IF;
END $$;

COMMIT;
