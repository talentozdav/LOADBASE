-- NINECARGO Reconciliation Migration (Post-0006): Live Account Status, Auth & Persistence Tables, Atomic Bootstrap & Schema Readiness
-- Run after existing 0001–0006 migrations.
-- Strictly idempotent and non-destructive: preserves all existing production rows and never replays earlier migrations.

-- 1. Ensure customers, staff, and invoices include all required production columns
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS account_status TEXT NOT NULL DEFAULT 'active';

DO $$ BEGIN
  ALTER TABLE public.customers
    ADD CONSTRAINT customers_account_status_check
    CHECK (account_status IN ('active', 'suspended', 'deactivated'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS phone TEXT,
  ADD COLUMN IF NOT EXISTS country CHAR(2) DEFAULT 'NL',
  ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS account_status TEXT NOT NULL DEFAULT 'active';

DO $$ BEGIN
  ALTER TABLE public.staff
    ADD CONSTRAINT staff_account_status_check
    CHECK (account_status IN ('active', 'suspended', 'deactivated'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

UPDATE public.staff
SET account_status = CASE WHEN active THEN 'active' ELSE 'deactivated' END
WHERE account_status IS NULL
   OR (active = FALSE AND account_status = 'active');

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS tracking_number TEXT,
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS customer_email TEXT,
  ADD COLUMN IF NOT EXISTS checkout_session_id TEXT,
  ADD COLUMN IF NOT EXISTS payment_id UUID;

CREATE INDEX IF NOT EXISTS idx_invoices_tracking_number ON public.invoices(tracking_number);

-- 2. Ensure all authentication, security, billing, and operational persistence tables exist
CREATE TABLE IF NOT EXISTS public.app_bootstrap_state (
  id TEXT PRIMARY KEY DEFAULT 'singleton',
  admin_claimed BOOLEAN NOT NULL DEFAULT FALSE,
  claimed_by_email TEXT,
  claimed_at TIMESTAMPTZ
);

ALTER TABLE public.app_bootstrap_state
  ADD COLUMN IF NOT EXISTS claimed_by_email TEXT,
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS locked_by_email TEXT,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.auth_revoked_tokens (
  jti TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS public.password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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

CREATE TABLE IF NOT EXISTS public.pickups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pickup_code TEXT NOT NULL UNIQUE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  shipment_id UUID REFERENCES public.shipments(id) ON DELETE SET NULL,
  tracking_number TEXT,
  company_or_name TEXT NOT NULL,
  address TEXT NOT NULL,
  city TEXT NOT NULL,
  country CHAR(2) NOT NULL,
  pickup_date DATE NOT NULL,
  time_window TEXT NOT NULL,
  package_count INTEGER NOT NULL DEFAULT 1,
  total_weight_kg NUMERIC(10,2) NOT NULL DEFAULT 1,
  assigned_courier_id UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  assigned_courier_name TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'assigned', 'collected', 'completed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pickups_customer ON public.pickups(customer_id);
CREATE INDEX IF NOT EXISTS idx_pickups_courier ON public.pickups(assigned_courier_id, status);

CREATE TABLE IF NOT EXISTS public.cargo_manifests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  manifest_code TEXT NOT NULL UNIQUE,
  transport_mode TEXT NOT NULL CHECK (transport_mode IN ('air_cargo', 'ocean_freight', 'road_linehaul')),
  carrier_partner TEXT NOT NULL,
  vessel_or_flight_ref TEXT NOT NULL,
  origin_facility_code TEXT NOT NULL,
  destination_facility_code TEXT NOT NULL,
  departure_at TIMESTAMPTZ NOT NULL,
  estimated_arrival_at TIMESTAMPTZ NOT NULL,
  tracking_numbers TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  status TEXT NOT NULL DEFAULT 'staged' CHECK (status IN ('staged', 'departed', 'arrived', 'cleared')),
  created_by_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.payment_webhook_events (
  event_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL CHECK (status IN ('processed', 'ignored', 'failed')),
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.payment_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID REFERENCES public.payments(id) ON DELETE SET NULL,
  invoice_id UUID NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  provider TEXT NOT NULL,
  amount_usd NUMERIC(12,2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  details TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.notification_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  recipient TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  provider TEXT NOT NULL,
  subject TEXT,
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'not_configured')),
  attempts INTEGER NOT NULL DEFAULT 1,
  error_message TEXT,
  tracking_number TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.facility_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id UUID NOT NULL REFERENCES public.shipments(id) ON DELETE CASCADE,
  tracking_number TEXT NOT NULL,
  action_type TEXT NOT NULL CHECK (action_type IN ('intake', 'sorting', 'dispatch', 'inter_facility_transfer')),
  from_facility_code TEXT,
  to_facility_code TEXT NOT NULL,
  performed_by_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  performed_by_name TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_facility_transfers_shipment ON public.facility_transfers(shipment_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.app_schema_versions (
  version TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Enable Row Level Security on all tables
ALTER TABLE public.app_bootstrap_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_revoked_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_verification_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.newsletter_subscribers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_inquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pickups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cargo_manifests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.facility_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_schema_versions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin read contact inquiries" ON public.contact_inquiries;
CREATE POLICY "Admin read contact inquiries" ON public.contact_inquiries
  FOR SELECT TO authenticated USING (private.current_staff_role() IN ('super_admin', 'operations_admin', 'customer_support'));

DROP POLICY IF EXISTS "Admin read newsletter subscribers" ON public.newsletter_subscribers;
CREATE POLICY "Admin read newsletter subscribers" ON public.newsletter_subscribers
  FOR SELECT TO authenticated USING (private.current_staff_role() IN ('super_admin', 'operations_admin'));

DROP POLICY IF EXISTS "Customers and assigned couriers manage pickups" ON public.pickups;
CREATE POLICY "Customers and assigned couriers manage pickups" ON public.pickups
  FOR SELECT TO authenticated USING (
    auth.uid() = customer_id
    OR private.current_staff_role() IN ('super_admin', 'operations_admin', 'warehouse_staff', 'customer_support')
    OR (private.current_staff_role() = 'collection_courier' AND assigned_courier_id = auth.uid())
  );

DROP POLICY IF EXISTS "Ops manage cargo manifests" ON public.cargo_manifests;
CREATE POLICY "Ops manage cargo manifests" ON public.cargo_manifests
  FOR ALL TO authenticated USING (private.current_staff_role() IN ('super_admin', 'operations_admin', 'warehouse_staff'));

DROP POLICY IF EXISTS "Active staff read facility transfers" ON public.facility_transfers;
CREATE POLICY "Active staff read facility transfers" ON public.facility_transfers
  FOR SELECT TO authenticated USING (private.is_active_staff());

DROP POLICY IF EXISTS "Operational staff insert facility transfers" ON public.facility_transfers;
CREATE POLICY "Operational staff insert facility transfers" ON public.facility_transfers
  FOR INSERT TO authenticated WITH CHECK (private.current_staff_role() IN ('super_admin', 'operations_admin', 'warehouse_staff'));

-- 4. Ensure private storage buckets exist
INSERT INTO storage.buckets (id, name, public)
VALUES
  ('loadbaze-documents', 'loadbaze-documents', FALSE),
  ('loadbaze-shipment-images', 'loadbaze-shipment-images', FALSE)
ON CONFLICT (id) DO NOTHING;

-- 5. Synchronize existing super_admin presence into app_bootstrap_state (non-destructive)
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

-- 6. Atomic PostgreSQL Super Admin bootstrap lock & release RPC functions (FOR UPDATE row lock)
CREATE OR REPLACE FUNCTION public.acquire_super_admin_bootstrap(p_email TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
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
    claimed_at = NOW(),
    locked_by_email = v_clean_email,
    locked_at = NOW()
  WHERE id = 'singleton' AND admin_claimed = FALSE;

  RETURN jsonb_build_object('ok', TRUE, 'status_code', 200);
END;
$$;

CREATE OR REPLACE FUNCTION public.release_super_admin_bootstrap(p_email TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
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
    claimed_at = NULL,
    locked_by_email = NULL,
    locked_at = NULL
  WHERE id = 'singleton'
    AND admin_claimed = TRUE
    AND claimed_by_email = v_clean_email;
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_super_admin_bootstrap(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_super_admin_bootstrap(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.release_super_admin_bootstrap(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_super_admin_bootstrap(TEXT) TO service_role;

-- 7. Live schema and migration readiness verification RPC
CREATE OR REPLACE FUNCTION public.verify_ninecargo_schema_readiness()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, information_schema
AS $$
DECLARE
  v_required_tables TEXT[] := ARRAY[
    'customers', 'staff', 'facilities', 'drivers', 'shipping_rates',
    'zone_multipliers', 'compliance_rules', 'shipments', 'tracking_events',
    'delivery_assignments', 'invoices', 'payments', 'support_tickets',
    'saved_addresses', 'notifications', 'audit_logs', 'facility_transfers',
    'pickups', 'cargo_manifests', 'payment_webhook_events', 'payment_audit_logs',
    'notification_logs', 'app_bootstrap_state', 'auth_revoked_tokens',
    'password_reset_tokens', 'email_verification_tokens', 'login_attempts',
    'newsletter_subscribers', 'contact_inquiries', 'app_schema_versions'
  ];
  v_missing_tables TEXT[] := ARRAY[]::TEXT[];
  v_missing_columns TEXT[] := ARRAY[]::TEXT[];
  v_tbl TEXT;
  v_col_pair TEXT[];
  v_required_cols TEXT[][] := ARRAY[
    ARRAY['customers', 'email_verified'],
    ARRAY['customers', 'active'],
    ARRAY['customers', 'account_status'],
    ARRAY['staff', 'active'],
    ARRAY['staff', 'account_status'],
    ARRAY['invoices', 'tracking_number']
  ];
  v_bootstrap_rpc_ready BOOLEAN;
  v_migration_applied BOOLEAN;
BEGIN
  FOREACH v_tbl IN ARRAY v_required_tables LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = v_tbl
    ) THEN
      v_missing_tables := array_append(v_missing_tables, v_tbl);
    END IF;
  END LOOP;

  FOREACH v_col_pair SLICE 1 IN ARRAY v_required_cols LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = v_col_pair[1]
        AND column_name = v_col_pair[2]
    ) THEN
      v_missing_columns := array_append(v_missing_columns, v_col_pair[1] || '.' || v_col_pair[2]);
    END IF;
  END LOOP;

  SELECT (
    EXISTS (
      SELECT 1 FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'acquire_super_admin_bootstrap'
    )
    AND EXISTS (
      SELECT 1 FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'release_super_admin_bootstrap'
    )
  ) INTO v_bootstrap_rpc_ready;

  SELECT EXISTS (
    SELECT 1 FROM public.app_schema_versions
    WHERE version = '0007_reconcile_auth_and_persistence'
  ) INTO v_migration_applied;

  RETURN jsonb_build_object(
    'ready', (
      coalesce(array_length(v_missing_tables, 1), 0) = 0
      AND coalesce(array_length(v_missing_columns, 1), 0) = 0
      AND v_bootstrap_rpc_ready
      AND v_migration_applied
    ),
    'migration_version', '0007_reconcile_auth_and_persistence',
    'migration_applied', v_migration_applied,
    'bootstrap_rpc_ready', v_bootstrap_rpc_ready,
    'live_account_status_columns_ready', (coalesce(array_length(v_missing_columns, 1), 0) = 0),
    'missing_tables', v_missing_tables,
    'missing_columns', v_missing_columns
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_ninecargo_schema_readiness() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_ninecargo_schema_readiness() TO service_role;

-- 8. Record migration 0007 state (idempotent)
INSERT INTO public.app_schema_versions (version, description)
VALUES (
  '0007_reconcile_auth_and_persistence',
  'Reconciles live account status validation, auth/persistence tables, atomic Super Admin bootstrap RPCs, and schema health checks after 0006.'
)
ON CONFLICT (version) DO NOTHING;

-- 9. Idempotent reference catalog seed (preserves any existing production rows)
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
