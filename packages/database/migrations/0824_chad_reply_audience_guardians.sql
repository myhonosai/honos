BEGIN;

-- 0824: Chad's "who is texting" also counts a guardian of a member.
-- A GUARDIAN family member whose family has a member (or past member) is MEMBER (or PAST_MEMBER), even when the other
-- parent pays. Read-only label for Chad's reply group setting; grants nothing. Owner, privileges and search_path are kept.
CREATE OR REPLACE FUNCTION hon.chad_reply_audience(p_conversation uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  WITH c AS (SELECT * FROM hon.school_conversations WHERE id=p_conversation),
  covered AS (
    SELECT c.person_id FROM c
    UNION
    SELECT k.person_id FROM c JOIN hon.family_members g ON g.organization_id=c.organization_id AND g.school_id=c.school_id
      AND g.person_id=c.person_id AND g.member_role='GUARDIAN'
    JOIN hon.family_members k ON k.family_id=g.family_id AND k.organization_id=g.organization_id AND k.school_id=g.school_id),
  states AS (
    SELECT m.state FROM c JOIN hon.memberships m ON m.organization_id=c.organization_id AND m.school_id=c.school_id
    JOIN hon.billing_accounts b ON b.id=m.billing_account_id
    WHERE m.participant_person_id IN (SELECT person_id FROM covered) OR b.responsible_person_id IN (SELECT person_id FROM covered))
  SELECT CASE
    WHEN c.channel<>'SMS' OR c.person_id IS NULL THEN 'NEW'
    WHEN EXISTS(SELECT 1 FROM states WHERE state IN ('ACTIVE','FROZEN','CANCELLATION_PENDING')) THEN 'MEMBER'
    WHEN EXISTS(SELECT 1 FROM states WHERE state IN ('CANCELLED','EXPIRED')) THEN 'PAST_MEMBER'
    ELSE 'LEAD' END
  FROM c
$$;

COMMIT;
