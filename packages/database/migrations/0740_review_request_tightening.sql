BEGIN;

-- Google review requests follow-up (0740, coordinator-allocated), from the independent review of 0739 (#757):
-- - A template may carry at most 3 [Review link] and at most 3 [First name] placeholders. The longest filled message is then
--   2000 + 3 x (300 - 13) + 3 x (60 - 12) = 3005 characters, so the send's 4000-character queue limit can never cut a message.
-- - The review link must be a Google review or place link: g.page, maps.app.goo.gl, google.com/maps (with or without www) or
--   search.google.com/local. Any other google.com path (the /url redirector among them) is refused, and so are dot segments
--   ('/.', or '%2e' in any case), so google.com/maps/../url cannot reach the redirector once a browser normalizes it.
-- Both checks are re-validated against every saved settings row: the constraints are dropped and added again, so a saved row
-- that breaks the new rule stops the migration instead of staying in place.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regclass('hon.school_review_request_settings') IS NULL OR to_regprocedure('hon.review_request_link_ok(text)') IS NULL
    OR to_regprocedure('hon.review_request_text_ok(text,integer)') IS NULL THEN
    RAISE EXCEPTION '0740 requires migration 0739'; END IF;
  IF NOT hon.review_request_link_ok('https://www.google.com/url?q=https://example.test') THEN
    RAISE EXCEPTION '0740 must apply once'; END IF;
END $$;

CREATE OR REPLACE FUNCTION hon.review_request_text_ok(v text, n integer) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT v IS NOT NULL AND char_length(v) BETWEEN 1 AND n AND v=btrim(v,E' \t\n\r') AND position(E'\r' IN v)=0
    AND v !~ E'[\\x01-\\x09\\x0b-\\x1f\\x7f]' AND position('[Review link]' IN v)>0
    AND regexp_replace(regexp_replace(v,'\[(First name|Review link)\]','','g'),'[^\[]','','g')=''
    AND (char_length(v)-char_length(replace(v,'[Review link]','')))/13<=3
    AND (char_length(v)-char_length(replace(v,'[First name]','')))/12<=3
$$;
CREATE OR REPLACE FUNCTION hon.review_request_link_ok(v text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT v IS NOT NULL AND char_length(v)<=300
    AND v ~ '^https://(g\.page/|maps\.app\.goo\.gl/|(www\.)?google\.com/maps[/?]|search\.google\.com/local/)[A-Za-z0-9/_?=&.%+~:-]+$'
    AND v !~* '/\.|%2e'
$$;
REVOKE ALL ON FUNCTION hon.review_request_text_ok(text,integer), hon.review_request_link_ok(text) FROM PUBLIC;

-- Re-check every saved row against the new rules (the guard trigger blocks row changes, not constraint checks).
ALTER TABLE hon.school_review_request_settings DROP CONSTRAINT school_review_request_settings_review_link_check;
ALTER TABLE hon.school_review_request_settings ADD CONSTRAINT school_review_request_settings_review_link_check
  CHECK (review_link IS NULL OR hon.review_request_link_ok(review_link));
ALTER TABLE hon.school_review_request_settings DROP CONSTRAINT school_review_request_settings_sms_text_check;
ALTER TABLE hon.school_review_request_settings ADD CONSTRAINT school_review_request_settings_sms_text_check
  CHECK (hon.review_request_text_ok(sms_text,320));
ALTER TABLE hon.school_review_request_settings DROP CONSTRAINT school_review_request_settings_email_body_check;
ALTER TABLE hon.school_review_request_settings ADD CONSTRAINT school_review_request_settings_email_body_check
  CHECK (hon.review_request_text_ok(email_body,2000));

COMMIT;
