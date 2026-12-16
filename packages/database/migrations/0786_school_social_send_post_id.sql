BEGIN;

-- 0786 Zernio API v2, inbox piece (docs/architecture/ZERNIO_API_V2.md P3).
-- Zernio v2 acts on a comment by `{accountId}:{platformPostId}:{platformCommentId}`, so the API needs the comment
-- conversation's post id when it replies to or hides a comment. The two 0435 send payloads gain providerPostId
-- (the stored hon.school_social_conversations.provider_post_id; null on a DM). Nothing else changes: same checks,
-- same records, same evidence. CREATE OR REPLACE keeps each function's owner and grants (hon_runtime only).
-- The API from this release takes a send with or without providerPostId; one without it stays on Zernio v1.

CREATE OR REPLACE FUNCTION hon.start_school_social_reply(p_subject text,p_conversation uuid,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior jsonb; c hon.school_social_conversations%ROWTYPE;
  a hon.school_social_accounts%ROWTYPE; m hon.school_social_messages%ROWTYPE; at timestamptz:=clock_timestamp(); result jsonb;
BEGIN
  IF p_conversation IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['text']
    OR jsonb_typeof(p_input->'text') IS DISTINCT FROM 'string' OR length(p_input->>'text') NOT BETWEEN 1 AND 2000 OR btrim(p_input->>'text')=''
    OR (p_input->>'text') ~ E'[\\x01-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]' THEN RAISE EXCEPTION 'SOCIAL_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.school_social_check_call(p_request,p_correlation);
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.inbox');
  prior:=hon.school_social_command_begin(org,school,actor,p_key,'INBOX_REPLY',
    encode(sha256(convert_to('marketing.social.inbox.reply:'||p_conversation::text||':'||p_input::text,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN RETURN jsonb_build_object('record',prior,'replayed',true); END IF;
  c:=hon.school_social_conversation_at(org,school,p_conversation,true);
  SELECT * INTO a FROM hon.school_social_accounts WHERE id=c.account_id FOR SHARE;
  IF a.status<>'CONNECTED' OR NOT a.inbox_enabled OR a.organization_id<>org OR a.school_id<>school THEN RAISE EXCEPTION 'SOCIAL_INBOX_OFF' USING ERRCODE='23514'; END IF;
  IF c.kind='DM' AND (c.last_inbound_at IS NULL OR c.last_inbound_at<=at-interval '24 hours') THEN RAISE EXCEPTION 'SOCIAL_REPLY_WINDOW_CLOSED' USING ERRCODE='55000'; END IF;
  INSERT INTO hon.school_social_messages(conversation_id,organization_id,school_id,account_id,direction,body,sent_by_principal_id,send_status,lease_token,lease_expires_at,occurred_at)
    VALUES(c.id,org,school,a.id,'OUTBOUND',p_input->>'text',actor,'SENDING',gen_random_uuid(),at+interval '60 seconds',at) RETURNING * INTO m;
  UPDATE hon.school_social_conversations SET last_message_at=at,unread=0,version=version+1,updated_at=at WHERE id=c.id RETURNING * INTO c;
  PERFORM hon.school_social_inbox_evidence(org,school,actor,'marketing.social.inbox.reply_started','SCHOOL_SOCIAL_MESSAGE',m.id,m.version,
    jsonb_build_object('conversationId',c.id,'kind',c.kind),p_request,p_correlation);
  result:=jsonb_build_object('conversation',hon.school_social_conversation_json(c),'message',hon.school_social_message_json(m));
  PERFORM hon.school_social_command_finish(org,school,actor,p_key,result);
  IF hon.require_school_social_actor(p_subject,'marketing.social.inbox') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SOCIAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('record',result,'replayed',false,'send',jsonb_build_object('messageId',m.id,'leaseToken',m.lease_token,'platform',a.platform,'kind',c.kind,
    'providerAccountId',a.provider_account_id,'providerConversationId',c.provider_conversation_id,'providerPostId',c.provider_post_id));
END $$;

CREATE OR REPLACE FUNCTION hon.start_school_social_comment_action(p_subject text,p_conversation uuid,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior jsonb; c hon.school_social_conversations%ROWTYPE;
  a hon.school_social_accounts%ROWTYPE; x hon.school_social_comment_actions%ROWTYPE; at timestamptz:=clock_timestamp(); result jsonb;
BEGIN
  IF p_conversation IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['action']
    OR jsonb_typeof(p_input->'action')<>'string' OR (p_input->>'action') NOT IN ('HIDE','UNHIDE') THEN RAISE EXCEPTION 'SOCIAL_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.school_social_check_call(p_request,p_correlation);
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.inbox');
  prior:=hon.school_social_command_begin(org,school,actor,p_key,'INBOX_COMMENT',
    encode(sha256(convert_to('marketing.social.inbox.comment:'||p_conversation::text||':'||p_input::text,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN RETURN jsonb_build_object('record',prior,'replayed',true); END IF;
  c:=hon.school_social_conversation_at(org,school,p_conversation,true);
  IF c.kind<>'COMMENT' OR c.comment_hidden=((p_input->>'action')='HIDE') THEN RAISE EXCEPTION 'SOCIAL_INBOX_STATE' USING ERRCODE='55000'; END IF;
  IF EXISTS(SELECT 1 FROM hon.school_social_comment_actions y WHERE y.conversation_id=c.id AND y.status='SENDING' AND y.lease_expires_at>at) THEN
    RAISE EXCEPTION 'SOCIAL_BUSY' USING ERRCODE='55P03'; END IF;
  -- An earlier action whose lease ran out without an answer becomes UNKNOWN before the next one starts.
  UPDATE hon.school_social_comment_actions SET status='UNKNOWN',version=version+1,updated_at=at WHERE conversation_id=c.id AND status='SENDING';
  SELECT * INTO a FROM hon.school_social_accounts WHERE id=c.account_id FOR SHARE;
  IF a.status<>'CONNECTED' OR NOT a.inbox_enabled THEN RAISE EXCEPTION 'SOCIAL_INBOX_OFF' USING ERRCODE='23514'; END IF;
  INSERT INTO hon.school_social_comment_actions(conversation_id,organization_id,school_id,action,status,requested_by_principal_id,lease_token,lease_expires_at)
    VALUES(c.id,org,school,p_input->>'action','SENDING',actor,gen_random_uuid(),at+interval '60 seconds') RETURNING * INTO x;
  PERFORM hon.school_social_inbox_evidence(org,school,actor,'marketing.social.inbox.comment_action_started','SCHOOL_SOCIAL_CONVERSATION',c.id,c.version,
    jsonb_build_object('action',x.action,'actionId',x.id),p_request,p_correlation);
  result:=jsonb_build_object('conversation',hon.school_social_conversation_json(c),'actionId',x.id,'action',x.action,'status',x.status);
  PERFORM hon.school_social_command_finish(org,school,actor,p_key,result);
  IF hon.require_school_social_actor(p_subject,'marketing.social.inbox') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SOCIAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('record',result,'replayed',false,'send',jsonb_build_object('actionId',x.id,'leaseToken',x.lease_token,'platform',a.platform,
    'providerAccountId',a.provider_account_id,'providerCommentId',c.provider_conversation_id,'hidden',x.action='HIDE',
    'providerPostId',c.provider_post_id));
END $$;

COMMIT;
