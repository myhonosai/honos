BEGIN;

-- 0830 (owner decision David 2027-01-02, "Yes": schools already paying on an earlier price list can upgrade by
-- themselves). hon.saas_plan_change_targets (0828) keeps every move inside the offer set the plan is billed from, and
-- also offers an UPGRADE to a dearer plan of the same kind in the offer set HQ has published now, when the school's own
-- set has no plan of that name (a school that bought HON OS before Done With You was published). That offer must be on
-- sale now to any active organization (its sales window open and not stopped by HQ). A downgrade goes to the set the
-- plan was bought from (before 0830 always the billed set), so a founder keeps the founder price even after HQ reprices.
-- No upgrade is offered while a downgrade waits for the next bill (0828). Same signature, owner, SECURITY DEFINER and ACL (CREATE OR
-- REPLACE keeps them); the runtime still cannot run it.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HON OS plan upgrades require a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.saas_plan_change_targets(uuid)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0828 first'; END IF;
END $$;

CREATE OR REPLACE FUNCTION hon.saas_plan_change_targets(p_binding uuid) RETURNS SETOF hon.saas_offer_set_offers
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT t.* FROM hon.saas_schedule_bindings b
    JOIN hon.saas_offer_set_offers bought ON bought.id = (b.requirements->>'offerId')::uuid
    JOIN hon.saas_offer_set_offers cur ON cur.id = hon.saas_binding_billed_offer(b.id)
    JOIN hon.saas_offer_set_offers t ON t.offer_kind = cur.offer_kind
    AND t.display_name <> cur.display_name AND t.billing_interval = cur.billing_interval
    AND CASE WHEN t.price_minor < hon.saas_binding_base_price(b.id)
      -- A downgrade goes back to the list the school bought from, so a founder keeps the price it signed up at.
      THEN t.set_id = bought.set_id
      ELSE t.set_id = cur.set_id
        -- 0830: an upgrade to a plan the school's own set never had, from the set published now, while it is on sale to it.
        OR (t.set_id = (SELECT s.id FROM hon.saas_offer_sets s WHERE s.status = 'PUBLISHED')
          -- A founder price sold to new organizations only is still open to a school already paying a founder price.
          AND (t.eligibility = 'ANY_ACTIVE_ORGANIZATION' OR (t.offer_kind IN ('FOUNDER_MONTHLY','FOUNDER_ANNUAL') AND cur.offer_kind = t.offer_kind))
          AND NOT EXISTS (SELECT 1 FROM hon.saas_offer_sales_stops x WHERE x.offer_id = t.id)
          AND (t.sales_opens_at IS NULL OR t.sales_opens_at <= clock_timestamp())
          AND (t.sales_closes_at IS NULL OR clock_timestamp() < t.sales_closes_at)
          AND NOT EXISTS (SELECT 1 FROM hon.saas_offer_set_offers own WHERE own.set_id = cur.set_id AND own.offer_kind = cur.offer_kind
            AND own.billing_interval = cur.billing_interval AND own.display_name = t.display_name)) END
  WHERE b.id = p_binding AND t.price_minor <> hon.saas_binding_base_price(b.id) AND t.price_minor >= 100
    AND (t.price_minor < hon.saas_binding_base_price(b.id)
      OR hon.saas_binding_offer_at(b.id, clock_timestamp()) = hon.saas_binding_billed_offer(b.id))
  ORDER BY t.price_minor DESC, t.id
$$;

COMMIT;
