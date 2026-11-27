-- NINECARGO Production Authentication, Atomic Bootstrap & Full Supabase Persistence
-- Run after 0001_loadbaze_core.sql, 0002_tracking_engine_hardening.sql, 0003_production_readiness.sql, and 0004_manual_tracking_management.sql
-- Completely idempotent and non-destructive: preserves all existing production rows.

-- 1. Extend customers, staff, and invoices with missing production fields
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS phone TEXT,
  ADD COLUMN IF NOT EXISTS country CHAR(2) DEFAULT 'NL';

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS tracking_number TEXT,
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS customer_email TEXT;

CREATE INDEX IF NOT EXISTS idx_invoices_tracking_number ON public.invoices(tracking_number);

-- 2. Persistent email verification, login throttling, newsletter & contact tables
CREATE TABLE IF NOT EXISTS public.email_verification_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.login_attempts (
  throttle_key TEXT PRIMARY KEY,
  failure_count INTEGER NOT NULL DEFAULT 0,
  first_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_until TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.newsletter_subscribers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  subscribed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.contact_inquiries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_code TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  company TEXT,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.email_verification_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.newsletter_subscribers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_inquiries ENABLE ROW LEVEL SECURITY;

-- Restrict operational read policies cleanly
DROP POLICY IF EXISTS "Admin read contact inquiries" ON public.contact_inquiries;
CREATE POLICY "Admin read contact inquiries" ON public.contact_inquiries
  FOR SELECT USING (public.current_staff_role() IN ('super_admin', 'operations_admin', 'customer_support'));

DROP POLICY IF EXISTS "Admin read newsletter subscribers" ON public.newsletter_subscribers;
CREATE POLICY "Admin read newsletter subscribers" ON public.newsletter_subscribers
  FOR SELECT USING (public.current_staff_role() IN ('super_admin', 'operations_admin'));

-- 3. Synchronize existing super_admin presence into app_bootstrap_state (non-destructive)
INSERT INTO public.app_bootstrap_state (id, admin_claimed)
VALUES ('singleton', FALSE)
ON CONFLICT (id) DO NOTHING;

UPDATE public.app_bootstrap_state
SET
  admin_claimed = TRUE,
  claimed_by_email = COALESCE(
    claimed_by_email,
    (SELECT email FROM public.staff WHERE role = 'super_admin' ORDER BY created_at ASC LIMIT 1)
  ),
  claimed_at = COALESCE(claimed_at, NOW())
WHERE id = 'singleton'
  AND admin_claimed = FALSE
  AND EXISTS (SELECT 1 FROM public.staff WHERE role = 'super_admin');

-- 4. Concurrency-safe atomic Super Admin bootstrap lock / release RPC functions
CREATE OR REPLACE FUNCTION public.acquire_super_admin_bootstrap(p_email TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_clean_email TEXT := lower(trim(COALESCE(p_email, '')));
  v_state public.app_bootstrap_state%ROWTYPE;
BEGIN
  IF length(v_clean_email) = 0 THEN
    RETURN jsonb_build_object('ok', FALSE, 'status_code', 400, 'error', 'Valid administrator email is required.');
  END IF;

  INSERT INTO public.app_bootstrap_state (id, admin_claimed)
  VALUES ('singleton', FALSE)
  ON CONFLICT (id) DO NOTHING;

  -- Row-level lock serializes concurrent bootstrap requests across all serverless instances
  SELECT * INTO v_state
  FROM public.app_bootstrap_state
  WHERE id = 'singleton'
  FOR UPDATE;

  IF v_state.admin_claimed OR EXISTS (SELECT 1 FROM public.staff WHERE role = 'super_admin') THEN
    UPDATE public.app_bootstrap_state
    SET admin_claimed = TRUE
    WHERE id = 'singleton' AND admin_claimed = FALSE;

    RETURN jsonb_build_object(
      'ok', FALSE,
      'status_code', 403,
      'error', 'Super Admin access has already been claimed. Please sign in normally.'
    );
  END IF;

  IF EXISTS (SELECT 1 FROM auth.users WHERE lower(email) = v_clean_email)
     OR EXISTS (SELECT 1 FROM public.customers WHERE lower(email) = v_clean_email)
     OR EXISTS (SELECT 1 FROM public.staff WHERE lower(email) = v_clean_email) THEN
    RETURN jsonb_build_object(
      'ok', FALSE,
      'status_code', 409,
      'error', 'An account with this email already exists. Bootstrap requires a dedicated new administrator email.'
    );
  END IF;

  UPDATE public.app_bootstrap_state
  SET
    admin_claimed = TRUE,
    claimed_by_email = v_clean_email,
    claimed_at = NOW()
  WHERE id = 'singleton' AND admin_claimed = FALSE;

  RETURN jsonb_build_object('ok', TRUE, 'status_code', 200);
END;
$$;

CREATE OR REPLACE FUNCTION public.release_super_admin_bootstrap(p_email TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_email TEXT := lower(trim(COALESCE(p_email, '')));
BEGIN
  IF EXISTS (SELECT 1 FROM public.staff WHERE role = 'super_admin') THEN
    RETURN;
  END IF;

  UPDATE public.app_bootstrap_state
  SET
    admin_claimed = FALSE,
    claimed_by_email = NULL,
    claimed_at = NULL
  WHERE id = 'singleton'
    AND admin_claimed = TRUE
    AND claimed_by_email = v_clean_email;
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_super_admin_bootstrap(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_super_admin_bootstrap(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.release_super_admin_bootstrap(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_super_admin_bootstrap(TEXT) TO service_role;

-- 5. Idempotent reference catalog seed (ON CONFLICT DO NOTHING preserves existing production data)
INSERT INTO public.facilities (code, name, type, city, country, address, operating_hours, active)
VALUES
  ('FRA-HUB-01', 'Frankfurt CargoCity Origin Sorting Hub', 'Origin Sorting Hub', 'Frankfurt', 'DE', 'CargoCity Süd, Gebäude 558, 60549 Frankfurt am Main', '24/7 Automated Sort', TRUE),
  ('AMS-IDC-01', 'Amsterdam Schiphol International Transit Hub', 'International Transit Hub', 'Amsterdam', 'NL', 'Pelikaanweg 120, 1118 DX Schiphol', '24/7 Air Gateway', TRUE),
  ('LHR-CUST-01', 'London Heathrow Customs Facility', 'Customs Facility', 'London', 'GB', 'World Freight Terminal, Hounslow TW6 3EX', '05:00 – 23:30 GMT', TRUE),
  ('CDG-COL-01', 'Paris North Parcel Collection Centre', 'Collection Centre', 'Paris', 'FR', 'Zone Cargo 4, Rue du Pavé, 93290 Tremblay-en-France', '07:00 – 20:00 CET', TRUE),
  ('RTM-DEP-03', 'Rotterdam Europort Local Delivery Depot', 'Local Delivery Depot', 'Rotterdam', 'NL', 'Maasvlakteweg 64, 3199 DB Rotterdam', '06:00 – 21:00 CET', TRUE),
  ('JFK-IDC-02', 'New York JFK Destination Sorting Hub', 'Destination Sorting Hub', 'New York', 'US', 'JFK Cargo Area Building 75, Jamaica, NY 11430', '24/7 Customs & Linehaul', TRUE),
  ('EWR-DEP-04', 'Newark Metro Local Delivery Depot', 'Local Delivery Depot', 'Newark', 'US', '300 Corbin Street, Port Newark, NJ 07114', '05:30 – 20:30 EST', TRUE),
  ('YYZ-HUB-01', 'Toronto Pearson Destination Sorting Hub', 'Destination Sorting Hub', 'Toronto', 'CA', '2710 Britannia Rd E, Mississauga, ON L4W 1S9', '24/7 Sort & Brokerage', TRUE),
  ('ORD-DEP-05', 'Chicago O''Hare Local Delivery Depot', 'Local Delivery Depot', 'Chicago', 'US', '518 Express Center Dr, Chicago, IL 60666', '05:30 – 21:00 CST', TRUE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.shipping_rates (id, name, category, description, base_fee_usd, per_kg_usd, dim_divisor, fuel_surcharge_pct, customs_brokerage_usd, min_transit_days, max_transit_days, max_weight_kg, active)
VALUES
  ('express_air', 'International Express Air', 'Priority Courier Parcel', 'Time-definite door-to-door air express with priority customs clearance.', 42.00, 11.50, 5000, 14.00, 28.00, 1, 3, 70.00, TRUE),
  ('standard_international', 'Standard International Courier', 'Tracked Parcel', 'Cost-effective tracked transatlantic and global courier delivery.', 26.00, 7.40, 5000, 12.00, 22.00, 4, 6, 70.00, TRUE),
  ('air_freight', 'Air Freight Consolidated', 'Palletized Air Cargo', 'Hub-to-hub or door-to-door palletized ULD air cargo.', 165.00, 4.85, 6000, 15.00, 65.00, 3, 5, 2500.00, TRUE),
  ('sea_freight', 'Ocean Container Freight (LCL/FCL)', 'Maritime Freight', 'Weekly North Atlantic & global port sailings with port-to-door drayage.', 320.00, 1.35, 1000, 10.00, 95.00, 14, 24, 24000.00, TRUE),
  ('commercial_cargo', 'Commercial Cargo & Bulk Parcel', 'Enterprise Courier', 'Dedicated multi-piece commercial lanes with customs bond & priority dock delivery.', 240.00, 3.90, 5000, 13.00, 80.00, 4, 8, 10000.00, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.zone_multipliers (id, origin_region, destination_region, corridor_name, multiplier, transit_adjustment_days, active)
VALUES
  ('z-eu-na', 'Europe', 'North America', 'Transatlantic Priority (Europe ↔ North America)', 1.000, 0, TRUE),
  ('z-eu-eu', 'Europe', 'Europe', 'Intra-European Courier Network', 0.720, -1, TRUE),
  ('z-na-na', 'North America', 'North America', 'United States ↔ Canada Courier Corridor', 0.840, -1, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.compliance_rules (id, restricted_countries, prohibited_keywords, high_value_threshold_usd, require_hs_code_above_usd)
VALUES
  ('global', ARRAY[]::TEXT[], ARRAY['explosive', 'ammunition', 'firearm', 'ivory', 'counterfeit', 'narcotic'], 2500.00, 500.00)
ON CONFLICT (id) DO NOTHING;
