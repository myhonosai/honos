BEGIN;

-- 0830 (owner decision David 2027-01-02, "Yes": schools already paying on an earlier price list can upgrade by
-- themselves). hon.saas_plan_change_targets (0828) keeps every move inside the offer set the plan is billed from, and
-- also offers an UPGRADE to a dearer plan of the same kind in the offer set HQ has published now, when the school's own
-- set has no plan of that name (a school that bought HON OS before Done With You was published). That offer must be on
-- sale now (its sales window open and not stopped by HQ). Downgrades still stay inside the billed set, and no upgrade is
-- offered while a downgrade waits for the next bill (0828). Same signature, owner, SECURITY DEFINER and ACL (CREATE OR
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
  SELECT t.* FROM hon.saas_offer_set_offers cur JOIN hon.saas_offer_set_offers t ON t.offer_kind = cur.offer_kind
    AND t.display_name <> cur.display_name AND t.billing_interval = cur.billing_interval
    AND (t.set_id = cur.set_id
      -- 0830: an upgrade to a plan the school's own set never had, from the set published now, while it is on sale.
      OR (t.price_minor > hon.saas_binding_base_price(p_binding)
        AND t.set_id = (SELECT s.id FROM hon.saas_offer_sets s WHERE s.status = 'PUBLISHED')
        AND NOT EXISTS (SELECT 1 FROM hon.saas_offer_sales_stops x WHERE x.offer_id = t.id)
        AND (t.sales_opens_at IS NULL OR t.sales_opens_at <= clock_timestamp())
        AND (t.sales_closes_at IS NULL OR clock_timestamp() < t.sales_closes_at)
        AND NOT EXISTS (SELECT 1 FROM hon.saas_offer_set_offers own WHERE own.set_id = cur.set_id AND own.offer_kind = cur.offer_kind
          AND own.billing_interval = cur.billing_interval AND own.display_name = t.display_name)))
  WHERE cur.id = hon.saas_binding_billed_offer(p_binding) AND t.price_minor <> hon.saas_binding_base_price(p_binding)
    AND t.price_minor >= 100
    AND (t.price_minor < hon.saas_binding_base_price(p_binding)
      OR hon.saas_binding_offer_at(p_binding, clock_timestamp()) = hon.saas_binding_billed_offer(p_binding))
  ORDER BY t.price_minor DESC, t.id
$$;

COMMIT;
