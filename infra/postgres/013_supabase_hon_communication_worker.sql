-- HON / Supabase communication delivery worker role (0243, docs/architecture/COMMUNICATION_DELIVERY.md)
-- Run after HON migrations through 0243 have completed. Replace the placeholder with a freshly generated
-- base64url password; do not save it in Git. Store the Session Pooler URI only as
-- HON_COMMUNICATION_WORKER_DATABASE_URL (never DATABASE_URL or HON_RUNTIME_DATABASE_URL).
ROLLBACK;
BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_communication_worker') THEN
    RAISE EXCEPTION 'Role hon_communication_worker already exists. Inspect and rotate it deliberately rather than overwriting it.';
  END IF;
  IF to_regprocedure('hon.claim_communication_deliveries(text[],integer,integer)') IS NULL THEN
    RAISE EXCEPTION 'Apply communication delivery migration 0243 first.';
  END IF;
END;
$$;

CREATE ROLE hon_communication_worker
  LOGIN
  PASSWORD '<PASTE_FRESH_BASE64URL_PASSWORD_HERE>'
  NOSUPERUSER
  NOBYPASSRLS
  NOCREATEDB
  NOCREATEROLE
  NOINHERIT
  NOREPLICATION
  CONNECTION LIMIT 10;

REVOKE ALL PRIVILEGES ON DATABASE postgres FROM hon_communication_worker;
GRANT CONNECT ON DATABASE postgres TO hon_communication_worker;
REVOKE ALL PRIVILEGES ON SCHEMA public FROM hon_communication_worker;
GRANT USAGE ON SCHEMA hon TO hon_communication_worker;
ALTER ROLE hon_communication_worker SET search_path = hon, pg_catalog;

-- No direct HON table, sequence or function access. The worker receives one leased send at a time and
-- reports results and verified provider receipts only through these four fixed functions.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA hon FROM hon_communication_worker;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA hon FROM hon_communication_worker;
REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA hon FROM hon_communication_worker;
GRANT EXECUTE ON FUNCTION hon.claim_communication_deliveries(text[], integer, integer) TO hon_communication_worker;
GRANT EXECUTE ON FUNCTION hon.reconcile_expired_communication_leases(integer) TO hon_communication_worker;
GRANT EXECUTE ON FUNCTION hon.record_communication_send_result(uuid, uuid, text, text, text, text, integer, text, text, integer) TO hon_communication_worker;
GRANT EXECUTE ON FUNCTION hon.record_communication_provider_event(text, text, text, uuid, text, timestamptz, bigint) TO hon_communication_worker;
-- 0248 inbound STOP/START/HELP (when applied).
DO $$ BEGIN
  IF to_regprocedure('hon.record_inbound_text_keyword(text,text,text,text,timestamptz)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.record_inbound_text_keyword(text, text, text, text, timestamptz) TO hon_communication_worker;
  END IF;
  -- 0249 missed-call routing, recording and text-back (when applied).
  IF to_regprocedure('hon.record_missed_call(text,text,text,text,timestamptz)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.read_missed_call_route(text), hon.record_missed_call(text, text, text, text, timestamptz),
      hon.claim_missed_call_text_backs(integer, integer), hon.record_missed_call_text_back_result(uuid, uuid, text, text) TO hon_communication_worker;
  END IF;
  -- 0250 Zernio lead intake (when applied).
  IF to_regprocedure('hon.record_zernio_lead(text,text,text,text,jsonb,jsonb)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.record_zernio_lead(text, text, text, text, jsonb, jsonb) TO hon_communication_worker;
  END IF;
  -- 0764 Google Ads lead form intake (when applied).
  IF to_regprocedure('hon.record_google_lead(uuid,text,jsonb)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.record_google_lead(uuid, text, jsonb) TO hon_communication_worker;
  END IF;
END $$;

-- HQ-COMM 0281: the same worker delivers HQ messages through its own four fixed functions, when 0281 is applied.
DO $$
BEGIN
  IF to_regprocedure('hon.claim_hq_message_deliveries(text[],integer,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_hq_message_deliveries(text[], integer, integer) TO hon_communication_worker;
    GRANT EXECUTE ON FUNCTION hon.reconcile_expired_hq_message_leases(integer) TO hon_communication_worker;
    GRANT EXECUTE ON FUNCTION hon.record_hq_message_send_result(uuid, uuid, text, text, text, text, integer, text, text, integer) TO hon_communication_worker;
    GRANT EXECUTE ON FUNCTION hon.record_hq_message_provider_event(text, text, text, uuid, text, timestamptz, bigint) TO hon_communication_worker;
  END IF;
END;
$$;

-- HQ blasts 0712: blast email opens and clicks from the signed SendGrid event webhook, when 0712 is applied.
DO $$
BEGIN
  IF to_regprocedure('hon.record_hq_blast_engagement(text,text,text,uuid,text,timestamptz)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.record_hq_blast_engagement(text, text, text, uuid, text, timestamptz) TO hon_communication_worker;
  END IF;
END;
$$;

-- HQ-COMM 0282: inbound texts to the HQ number (confirmation codes, STOP / START / HELP), when 0282 is applied.
DO $$
BEGIN
  IF to_regprocedure('hon.record_hq_inbound_text(text,text,text,text,text,timestamptz)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.record_hq_inbound_text(text, text, text, text, text, timestamptz) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0348 school social posts: lease due post targets, record each publish result, and record signed Zernio post/account
-- receipts, when 0348 is applied.
DO $$
BEGIN
  IF to_regprocedure('hon.claim_school_social_post_targets(integer,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_school_social_post_targets(integer, integer),
      hon.record_school_social_post_result(uuid, uuid, text, text, text),
      hon.record_school_social_post_event(text, text, text, text, text) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0351 school Twilio subaccounts: claim/complete creation, and the webhook/send/number reads (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.begin_school_twilio_account(uuid,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.begin_school_twilio_account(uuid, integer), hon.complete_school_twilio_account(uuid, uuid, text, text, text),
      hon.read_twilio_webhook_account(text), hon.read_twilio_send_account(uuid, text), hon.twilio_number_in_account(text, text) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0352 school number purchases: claim approved orders and record each purchase attempt (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.claim_school_number_purchases(integer,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_school_number_purchases(integer, integer),
      hon.record_school_number_purchase(uuid, uuid, text, text, text, text, text) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0553 school A2P registrations: claim approved submissions and record each step (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.claim_school_a2p_registrations(integer,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_school_a2p_registrations(integer, integer),
      hon.record_school_a2p_progress(uuid, uuid, text, jsonb, text, integer) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0435 school social inbox: signed inbound Zernio messages and comments, when 0435 is applied.
DO $$
BEGIN
  IF to_regprocedure('hon.record_school_social_inbox_event(text,text,text,text,text,text,text,text,text,timestamptz)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.record_school_social_inbox_event(text, text, text, text, text, text, text, text, text, timestamptz) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0354 creative provider jobs: claim, poll and record leased jobs (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.claim_creative_provider_jobs(integer,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_creative_provider_jobs(integer, integer), hon.record_creative_provider_job_poll(uuid, uuid),
      hon.record_creative_provider_job_result(uuid, uuid, jsonb) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0449 Shopify: record verified webhook deliveries, and claim, rotate, write and finish background syncs under a lease
-- (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.claim_shopify_background_sync()') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.record_shopify_webhook(jsonb), hon.claim_shopify_background_sync(),
      hon.rotate_shopify_background_credential(jsonb), hon.record_shopify_background_page(jsonb),
      hon.finish_shopify_background_sync(jsonb) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0470 Shopify: delete mirrored orders older than 60 days, in bounded batches (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.purge_expired_shopify_orders()') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.purge_expired_shopify_orders() TO hon_communication_worker;
  END IF;
END;
$$;

-- 0364 school conversations: record an inbound non-keyword text into the school's conversation inbox (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.record_inbound_conversation_text(text,text,text,integer,text,timestamptz)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.record_inbound_conversation_text(text, text, text, integer, text, timestamptz) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0424 contact message history: the author's subject of the email a lease is sending (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.communication_email_subject(uuid,uuid)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.communication_email_subject(uuid, uuid) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0653 pictures inside email blasts: the READY pictures of the campaign email a lease is sending (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.communication_email_pictures(uuid,uuid)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.communication_email_pictures(uuid, uuid) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0731 email designer: the saved body of the email blast a lease is sending, the only email drawn as designed blocks, and
-- only on its own design lines (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.communication_email_design_template(uuid,uuid)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.communication_email_design_template(uuid, uuid) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0556 school calls: connect a browser call, route an incoming call, record call progress, voicemails and recordings,
-- and delete recordings after 90 days (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.route_school_incoming_call(text,text,text)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.connect_school_client_call(uuid, text, text, text), hon.route_school_incoming_call(text, text, text),
      hon.record_school_call_status(text, text, text, text, integer, timestamptz), hon.record_school_call_recording(text, text, text, integer, boolean),
      hon.read_school_call_recordings_due(integer), hon.mark_school_call_recording_deleted(uuid, text) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0597 Shopify finance: record the Shopify Payments snapshot a background sync read under its lease (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.record_shopify_background_finance(jsonb)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.record_shopify_background_finance(jsonb) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0601 parent announcement push: claim and record sends and Expo receipts (when applied). No table access.
DO $$
BEGIN
  IF to_regprocedure('hon.record_parent_push_receipt(uuid,uuid,jsonb)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_parent_push_deliveries(integer, integer), hon.record_parent_push_send(uuid, uuid, jsonb),
      hon.claim_parent_push_receipts(integer, integer), hon.record_parent_push_receipt(uuid, uuid, jsonb) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0691 creative media storage: record a provider success together with its stored files (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.record_creative_provider_job_stored_result(uuid,uuid,jsonb,jsonb)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.record_creative_provider_job_stored_result(uuid, uuid, jsonb, jsonb) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0693 school voice apps: find schools that need one, claim, record the TwiML App and sealed key, read the key to sign
-- a phone token (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.begin_school_voice_app(uuid,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.read_schools_needing_voice_app(integer), hon.begin_school_voice_app(uuid, integer),
      hon.record_school_voice_app_twiml(uuid, uuid, text), hon.complete_school_voice_app(uuid, uuid, text, text, text),
      hon.read_school_voice_app(uuid) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0694 HQ calls: the HQ voice app, connect an HQ browser call, route a call to the HQ number, record progress and
-- voicemail, delete voicemail after 90 days (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.route_hq_incoming_call(text,text,text)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.hq_needs_voice_app(), hon.begin_hq_voice_app(integer), hon.record_hq_voice_app_twiml(uuid, text),
      hon.complete_hq_voice_app(uuid, text, text, text), hon.read_hq_voice_app(), hon.connect_hq_client_call(uuid, text, text),
      hon.route_hq_incoming_call(text, text, text), hon.record_hq_call_status(text, text, text, integer, timestamptz),
      hon.record_hq_call_voicemail(text, text, integer), hon.read_hq_call_recordings_due(integer), hon.mark_hq_call_recording_deleted(uuid, text)
      TO hon_communication_worker;
  END IF;
END;
$$;

-- 0718 HQ creative provider jobs: claim, poll and record HQ jobs (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.claim_hq_creative_provider_jobs(integer,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_hq_creative_provider_jobs(integer, integer), hon.record_hq_creative_provider_job_poll(uuid, uuid),
      hon.record_hq_creative_provider_job_result(uuid, uuid, jsonb), hon.record_hq_creative_provider_job_stored_result(uuid, uuid, jsonb, jsonb)
      TO hon_communication_worker;
  END IF;
END;
$$;

-- HQ blasts to leads 0722: the worker claims lead deliveries and records their send results, when 0722 is applied.
DO $$
BEGIN
  IF to_regprocedure('hon.claim_hq_prospect_deliveries(text[],integer,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_hq_prospect_deliveries(text[], integer, integer),
      hon.record_hq_prospect_send_result(uuid, uuid, text, text, text, text, integer, text, text, integer) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0743 school number transfers: claim approved / due transfers and record each check (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.claim_school_number_transfers(integer,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_school_number_transfers(integer, integer),
      hon.record_school_number_transfer(uuid, uuid, text, text, text, text, text, integer) TO hon_communication_worker;
  END IF;
END;
$$;

-- HQ trial emails 0744: the worker queues due trial email steps, when 0744 is applied.
DO $$
BEGIN
  IF to_regprocedure('hon.queue_due_hq_trial_emails(integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.queue_due_hq_trial_emails(integer) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0756 weekly briefing sender: the worker queues due briefings, claims them and records each send (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.queue_due_school_briefings(integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.queue_due_school_briefings(integer), hon.claim_school_briefing_issues(integer, integer),
      hon.record_school_briefing_result(uuid, uuid, text, text) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0769 task email: the worker claims due task emails and records each send (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.claim_contact_task_emails(integer,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_contact_task_emails(integer, integer),
      hon.record_contact_task_email_result(uuid, uuid, text, text) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0776: the worker removes assistant activity older than 90 days and call windows older than 2 days (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.purge_assistant_activity(integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.purge_assistant_activity(integer) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0780 staff alerts: the worker claims due alert emails and records each send (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.claim_staff_alert_emails(integer,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_staff_alert_emails(integer, integer),
      hon.record_staff_alert_email_result(uuid, uuid, text, text) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0792: the worker records the first open of a school email from the signed SendGrid event webhook (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.record_school_email_open(text,text,text,uuid,timestamptz)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.record_school_email_open(text, text, text, uuid, timestamptz) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0801 Meta conversions: the worker claims events and records each send (when applied). No table access.
DO $$
BEGIN
  IF to_regprocedure('hon.record_school_meta_capi_send(uuid,uuid,jsonb)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_school_meta_capi_events(integer, integer), hon.record_school_meta_capi_send(uuid, uuid, jsonb) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0814 Chad replies: the worker claims new turns, and records each answer or failure (when applied). No table access.
DO $$
BEGIN
  IF to_regprocedure('hon.claim_chad_replies(integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_chad_replies(integer), hon.fail_chad_reply(uuid, text, text), hon.record_chad_reply(uuid, jsonb) TO hon_communication_worker;
  END IF;
END;
$$;

-- 0820 staff alert texts: the worker claims due alert texts (running the no-reply sweep) and records each send (when applied).
DO $$
BEGIN
  IF to_regprocedure('hon.claim_staff_alert_texts(integer,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION hon.claim_staff_alert_texts(integer, integer),
      hon.record_staff_alert_text_result(uuid, uuid, text, text) TO hon_communication_worker;
  END IF;
END;
$$;

COMMIT;
