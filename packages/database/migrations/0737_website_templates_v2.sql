BEGIN;

-- 0737 (coordinator ledger, 2026-12-03): school website templates v2. David approved rebuilding all eight templates to the
-- standard of the school sites he gave as examples (decision card 2026-12-03). The document model only widens:
--   * two section types: BENEFITS (why-choose-us items with an icon from a closed list) and HERO_POINTS (up to four short
--     proof points shown inside the hero);
--   * five more HON starter photographs under /site-art/ (children only from behind or as hands, never a face).
-- Mirror of WEBSITE_SECTION_SPECS and WEBSITE_STARTER_ART in packages/contracts/src/school-website.ts. Every stored draft
-- and version stays valid. No table, grant, entry point, provider, message, billing, credit or entitlement changes.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.school_website_field_ok(text,jsonb)') IS NULL OR to_regprocedure('hon.school_website_section_spec(text)') IS NULL THEN
    RAISE EXCEPTION '0737 requires 0361 and 0660';
  END IF;
END $$;

-- Same function as 0361 plus the BENEFITS and HERO_POINTS rows.
CREATE OR REPLACE FUNCTION hon.school_website_section_spec(p_type text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT CASE p_type
    WHEN 'HERO' THEN '{"f":{"heading":"l120","subheading":"p300","ctaLabel":"l40","ctaHref":"href","imageUrl":"image","layout":"e:CENTER|SPLIT"}}'
    WHEN 'PROGRAMS' THEN '{"f":{"heading":"l120","intro":"p400"},"n":12,"i":{"name":"l80","ages":"l40","description":"p400","imageUrl":"image"}}'
    WHEN 'SCHEDULE' THEN '{"f":{"heading":"l120","note":"p600"},"n":24,"i":{"day":"l20","time":"l40","className":"l80"}}'
    WHEN 'TRIAL_CTA' THEN '{"f":{"heading":"l120","body":"p400","ctaLabel":"l40","ctaHref":"href"}}'
    WHEN 'LEAD_FORM' THEN '{"f":{"heading":"l120","body":"p400","publicFormId":"pid"}}'
    WHEN 'BOOKING' THEN '{"f":{"heading":"l120","body":"p400","ctaLabel":"l40","bookingPublicId":"pid"}}'
    WHEN 'FAQ' THEN '{"f":{"heading":"l120"},"n":20,"i":{"question":"l200","answer":"p1000"}}'
    WHEN 'TESTIMONIALS' THEN '{"f":{"heading":"l120"},"n":12,"i":{"quote":"p500","author":"l80"}}'
    WHEN 'INSTRUCTORS' THEN '{"f":{"heading":"l120"},"n":12,"i":{"name":"l80","title":"l80","bio":"p500","imageUrl":"image"}}'
    WHEN 'TEXT' THEN '{"f":{"heading":"l120","body":"p4000"}}'
    WHEN 'IMAGE' THEN '{"f":{"imageUrl":"image","alt":"l200","caption":"l200"}}'
    WHEN 'VIDEO' THEN '{"f":{"provider":"e:YOUTUBE|VIMEO","videoId":"l20","title":"l120"}}'
    WHEN 'CONTACT' THEN '{"f":{"heading":"l120","address":"p300","phone":"l40","email":"l254","hours":"p300"}}'
    WHEN 'PROMO_BANNER' THEN '{"f":{"text":"l200","ctaLabel":"l40","ctaHref":"href"}}'
    WHEN 'CHAT' THEN '{"f":{"heading":"l120","body":"p300"}}'
    WHEN 'BENEFITS' THEN '{"f":{"heading":"l120","intro":"p400"},"n":12,"i":{"icon":"e:SHIELD|LEVELS|COMMUNITY|CALENDAR|BELT|HEART|FOCUS|STAR","title":"l80","text":"p300"}}'
    WHEN 'HERO_POINTS' THEN '{"f":{},"n":4,"i":{"text":"l40"}}'
  END::jsonb
$$;

-- Same function as 0660 except the image branch, which adds the five 0737 photographs.
CREATE OR REPLACE FUNCTION hon.school_website_field_ok(p_kind text,v jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
DECLARE s text;
BEGIN
  IF v IS NULL OR jsonb_typeof(v) IS DISTINCT FROM 'string' THEN RETURN false; END IF;
  s:=v#>>'{}';
  IF p_kind ~ '^l[0-9]+$' THEN
    RETURN length(s)<=substr(p_kind,2)::integer AND s !~ '[\x01-\x1f\x7f-\x9f\u2028\u2029​-‏‪-‮⁠-⁯﻿]';
  ELSIF p_kind ~ '^p[0-9]+$' THEN
    RETURN length(s)<=substr(p_kind,2)::integer AND s !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029​-‏‪-‮⁠-⁯﻿]';
  ELSIF p_kind='href' THEN
    RETURN s='' OR s='/' OR (left(s,1)='/' AND substr(s,2) ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$')
      OR (left(s,1)='#' AND substr(s,2) ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$') OR hon.school_website_https_ok(s);
  ELSIF p_kind='image' THEN RETURN s='' OR hon.school_website_https_ok(s)
    OR s=ANY(ARRAY['/site-art/hero-bold.webp','/site-art/hero-family.webp','/site-art/hero-traditional.webp','/site-art/hero-modern.webp','/site-art/hero-conversion.webp','/site-art/program-little.webp','/site-art/program-kids.webp','/site-art/program-adults.webp','/site-art/hero-neon.webp','/site-art/hero-editorial.webp','/site-art/hero-bento.webp',
      '/site-art/hero-family-photo.webp','/site-art/program-little-photo.webp','/site-art/program-kids-photo.webp','/site-art/instructor-photo.webp','/site-art/belts-photo.webp']);
  ELSIF p_kind='pid' THEN RETURN s='' OR s ~ '^[a-f0-9]{48}$';
  ELSIF left(p_kind,2)='e:' THEN RETURN s=ANY(string_to_array(substr(p_kind,3),'|'));
  END IF;
  RETURN false;
END $$;

COMMIT;
