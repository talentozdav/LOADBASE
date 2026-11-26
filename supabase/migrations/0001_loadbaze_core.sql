-- NINECARGO International Courier Platform — Supabase PostgreSQL Schema, RLS & Storage
-- Canonical Domain: https://ninecargo.com
-- Run in Supabase SQL Editor or via Supabase CLI (`supabase db push`)

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. ENUM TYPES & UPDATED_AT TRIGGER
-- ============================================================================

DO $$ BEGIN
  CREATE TYPE public.staff_role AS ENUM (
    'super_admin',
    'operations_admin',
    'warehouse_staff',
    'collection_courier',
    'delivery_driver',
    'customer_support',
    'finance_officer'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.facility_type AS ENUM (
    'Collection Centre',
    'Origin Sorting Hub',
    'International Transit Hub',
    'Customs Facility',
    'Destination Sorting Hub',
    'Local Delivery Depot'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.shipment_stage AS ENUM (
    'Shipment booking',
    'Collection scheduled',
    'Collected by NineCargo',
    'Received at origin facility',
    'Sorted and processed',
    'Export customs processing',
    'Departed origin country',
    'International transit',
    'Arrived in destination country',
    'Import customs processing',
    'Received at destination facility',
    'Assigned to delivery driver',
    'Out for delivery',
    'Delivery attempted',
    'Delivered'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- ============================================================================
-- 2. CORE IDENTITY & FACILITY TABLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.facilities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type public.facility_type NOT NULL,
  city TEXT NOT NULL,
  country CHAR(2) NOT NULL,
  address TEXT NOT NULL,
  operating_hours TEXT NOT NULL DEFAULT '08:00 - 20:00 Local',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  account_type TEXT NOT NULL DEFAULT 'individual' CHECK (account_type IN ('individual', 'business')),
  company_name TEXT,
  phone TEXT,
  country CHAR(2) DEFAULT 'DE',
  negotiated_discount_pct NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (negotiated_discount_pct >= 0 AND negotiated_discount_pct <= 35),
  notification_prefs JSONB NOT NULL DEFAULT '{"email": true, "sms": false, "inApp": true}'::jsonb,
  delivery_preferences JSONB NOT NULL DEFAULT '{"signatureRequired": true, "safeDropAllowed": false, "preferredWindow": "09:00 - 13:00 Local", "deliveryInstructions": ""}'::jsonb,
  api_key_prefix TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.staff (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  role public.staff_role NOT NULL,
  assigned_facility_id UUID REFERENCES public.facilities(id) ON DELETE SET NULL,
  assigned_facility_code TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.drivers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id UUID NOT NULL UNIQUE REFERENCES public.staff(id) ON DELETE CASCADE,
  home_facility_id UUID REFERENCES public.facilities(id) ON DELETE SET NULL,
  vehicle_code TEXT NOT NULL,
  driver_type TEXT NOT NULL DEFAULT 'delivery' CHECK (driver_type IN ('collection', 'delivery', 'linehaul')),
  phone TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Helper functions for RLS role evaluation (evaluated securely with table owner privilege)
CREATE OR REPLACE FUNCTION public.is_active_staff()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.staff
    WHERE id = auth.uid() AND active = TRUE
  );
$$;

CREATE OR REPLACE FUNCTION public.current_staff_role()
RETURNS public.staff_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.staff
  WHERE id = auth.uid() AND active = TRUE
  LIMIT 1;
$$;

-- ============================================================================
-- 3. RATE ENGINE & COMPLIANCE TABLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.shipping_rates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  base_fee_usd NUMERIC(10,2) NOT NULL CHECK (base_fee_usd >= 0),
  per_kg_usd NUMERIC(10,2) NOT NULL CHECK (per_kg_usd >= 0),
  dim_divisor INTEGER NOT NULL DEFAULT 5000 CHECK (dim_divisor > 0),
  fuel_surcharge_pct NUMERIC(5,2) NOT NULL DEFAULT 12.00 CHECK (fuel_surcharge_pct >= 0),
  customs_brokerage_usd NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (customs_brokerage_usd >= 0),
  min_transit_days INTEGER NOT NULL DEFAULT 1,
  max_transit_days INTEGER NOT NULL DEFAULT 5,
  max_weight_kg NUMERIC(10,2) NOT NULL DEFAULT 1000,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.zone_multipliers (
  id TEXT PRIMARY KEY,
  origin_region TEXT NOT NULL,
  destination_region TEXT NOT NULL,
  corridor_name TEXT NOT NULL,
  multiplier NUMERIC(6,3) NOT NULL DEFAULT 1.000,
  transit_adjustment_days INTEGER NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.compliance_rules (
  id TEXT PRIMARY KEY DEFAULT 'global',
  restricted_countries TEXT[] NOT NULL DEFAULT ARRAY['KP', 'IR', 'SY'],
  prohibited_keywords TEXT[] NOT NULL DEFAULT ARRAY['explosive', 'ammunition', 'firearm', 'narcotic', 'radioactive', 'counterfeit'],
  high_value_threshold_usd NUMERIC(12,2) NOT NULL DEFAULT 2500.00,
  require_hs_code_above_usd NUMERIC(12,2) NOT NULL DEFAULT 500.00,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 4. SHIPMENTS, TRACKING EVENTS & ASSIGNMENTS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.shipments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tracking_number TEXT NOT NULL UNIQUE,
  barcode_payload TEXT NOT NULL,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  customer_email TEXT NOT NULL,

  sender_name TEXT NOT NULL,
  sender_company TEXT,
  sender_city TEXT NOT NULL,
  sender_country CHAR(2) NOT NULL,
  sender_address TEXT NOT NULL,
  sender_phone TEXT NOT NULL,

  recipient_name TEXT NOT NULL,
  recipient_company TEXT,
  recipient_city TEXT NOT NULL,
  recipient_country CHAR(2) NOT NULL,
  recipient_address TEXT NOT NULL,
  recipient_phone TEXT NOT NULL,

  origin_facility_id UUID REFERENCES public.facilities(id) ON DELETE SET NULL,
  origin_facility_code TEXT NOT NULL,
  destination_facility_id UUID REFERENCES public.facilities(id) ON DELETE SET NULL,
  destination_facility_code TEXT NOT NULL,

  service_method TEXT NOT NULL REFERENCES public.shipping_rates(id),
  service_name TEXT NOT NULL,
  package_category TEXT NOT NULL,
  description TEXT NOT NULL,
  hs_code TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  actual_weight_kg NUMERIC(10,2) NOT NULL CHECK (actual_weight_kg > 0),
  length_cm NUMERIC(8,2) NOT NULL CHECK (length_cm > 0),
  width_cm NUMERIC(8,2) NOT NULL CHECK (width_cm > 0),
  height_cm NUMERIC(8,2) NOT NULL CHECK (height_cm > 0),
  dimensional_weight_kg NUMERIC(10,2) NOT NULL,
  chargeable_weight_kg NUMERIC(10,2) NOT NULL,
  declared_value_usd NUMERIC(12,2) NOT NULL CHECK (declared_value_usd >= 0),
  total_cost_usd NUMERIC(12,2) NOT NULL CHECK (total_cost_usd >= 0),
  incoterms TEXT NOT NULL DEFAULT 'DAP' CHECK (incoterms IN ('DAP', 'DDP', 'EXW', 'FOB', 'CIF')),

  status public.shipment_stage NOT NULL DEFAULT 'Shipment booking',
  exception_message TEXT,
  current_location TEXT NOT NULL,
  estimated_delivery TIMESTAMPTZ NOT NULL,
  delivery_preferences JSONB,
  carrier_integration_mode TEXT NOT NULL DEFAULT 'NINECARGO Courier Network',
  proof_of_delivery JSONB,
  document_storage_paths JSONB NOT NULL DEFAULT '{}'::jsonb,
  shipment_image_paths TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shipments_customer_id ON public.shipments(customer_id);
CREATE INDEX IF NOT EXISTS idx_shipments_status ON public.shipments(status);
CREATE INDEX IF NOT EXISTS idx_shipments_tracking ON public.shipments(tracking_number);

CREATE TABLE IF NOT EXISTS public.tracking_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id UUID NOT NULL REFERENCES public.shipments(id) ON DELETE CASCADE,
  status public.shipment_stage NOT NULL,
  location TEXT NOT NULL,
  facility_id UUID REFERENCES public.facilities(id) ON DELETE SET NULL,
  facility_code TEXT,
  facility_name TEXT,
  scan_method TEXT NOT NULL DEFAULT 'Barcode Scan' CHECK (scan_method IN ('Barcode Scan', 'QR Scan', 'Camera Scan', 'System Event', 'POD Signature', 'Linehaul Milestone')),
  notes TEXT NOT NULL,
  handler TEXT NOT NULL,
  operator_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  operator_role TEXT,
  exception BOOLEAN NOT NULL DEFAULT FALSE,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tracking_events_shipment_id ON public.tracking_events(shipment_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.delivery_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id UUID NOT NULL REFERENCES public.shipments(id) ON DELETE CASCADE,
  driver_id UUID NOT NULL REFERENCES public.drivers(id) ON DELETE RESTRICT,
  facility_id UUID REFERENCES public.facilities(id) ON DELETE SET NULL,
  assignment_type TEXT NOT NULL CHECK (assignment_type IN ('pickup', 'final_mile')),
  status TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned', 'en_route', 'completed', 'failed')),
  scheduled_window TEXT,
  notes TEXT,
  pod_signed_by TEXT,
  pod_photo_path TEXT,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_delivery_assignments_driver ON public.delivery_assignments(driver_id, status);

-- ============================================================================
-- 5. BILLING: INVOICES & PAYMENTS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number TEXT NOT NULL UNIQUE,
  shipment_id UUID NOT NULL REFERENCES public.shipments(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  amount_usd NUMERIC(12,2) NOT NULL CHECK (amount_usd >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  breakdown JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'void')),
  payment_mode TEXT NOT NULL DEFAULT 'Pending Checkout',
  pdf_storage_path TEXT,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_invoices_customer_id ON public.invoices(customer_id);

CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES public.invoices(id) ON DELETE RESTRICT,
  shipment_id UUID NOT NULL REFERENCES public.shipments(id) ON DELETE RESTRICT,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'wire', 'net30', 'demo')),
  provider_payment_id TEXT,
  amount_usd NUMERIC(12,2) NOT NULL CHECK (amount_usd >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed', 'refunded')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_payments_customer_id ON public.payments(customer_id);

-- ============================================================================
-- 6. SUPPORT TICKETS, SAVED ADDRESSES, NOTIFICATIONS & AUDIT LOGS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_code TEXT NOT NULL UNIQUE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  shipment_id UUID REFERENCES public.shipments(id) ON DELETE SET NULL,
  tracking_number TEXT,
  type TEXT NOT NULL DEFAULT 'support' CHECK (type IN ('support', 'claim', 'customs_inquiry')),
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'high', 'urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved')),
  responses JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_customer ON public.support_tickets(customer_id);

CREATE TABLE IF NOT EXISTS public.saved_addresses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('origin', 'recipient')),
  contact_name TEXT NOT NULL,
  company TEXT,
  street TEXT NOT NULL,
  city TEXT NOT NULL,
  postal_code TEXT,
  country CHAR(2) NOT NULL,
  phone TEXT,
  email TEXT,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  channel TEXT NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app', 'email', 'sms')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tracking_number TEXT,
  read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_email TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  details TEXT NOT NULL,
  ip INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 7. UPDATED_AT TRIGGERS
-- ============================================================================

DROP TRIGGER IF EXISTS trg_facilities_updated_at ON public.facilities;
CREATE TRIGGER trg_facilities_updated_at BEFORE UPDATE ON public.facilities FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_customers_updated_at ON public.customers;
CREATE TRIGGER trg_customers_updated_at BEFORE UPDATE ON public.customers FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_staff_updated_at ON public.staff;
CREATE TRIGGER trg_staff_updated_at BEFORE UPDATE ON public.staff FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_drivers_updated_at ON public.drivers;
CREATE TRIGGER trg_drivers_updated_at BEFORE UPDATE ON public.drivers FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_shipments_updated_at ON public.shipments;
CREATE TRIGGER trg_shipments_updated_at BEFORE UPDATE ON public.shipments FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_support_tickets_updated_at ON public.support_tickets;
CREATE TRIGGER trg_support_tickets_updated_at BEFORE UPDATE ON public.support_tickets FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 8. ROW LEVEL SECURITY (RLS) POLICIES
-- ============================================================================

ALTER TABLE public.facilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drivers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipping_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.zone_multipliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tracking_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Public catalog read (active facilities, rates, zones)
CREATE POLICY "Public read active facilities" ON public.facilities
  FOR SELECT USING (active = TRUE OR public.is_active_staff());

CREATE POLICY "Admin manage facilities" ON public.facilities
  FOR ALL USING (public.current_staff_role() IN ('super_admin', 'operations_admin'));

CREATE POLICY "Public read active rates" ON public.shipping_rates
  FOR SELECT USING (active = TRUE OR public.is_active_staff());

CREATE POLICY "Finance/Admin manage rates" ON public.shipping_rates
  FOR ALL USING (public.current_staff_role() IN ('super_admin', 'operations_admin', 'finance_officer'));

CREATE POLICY "Public read active zones" ON public.zone_multipliers
  FOR SELECT USING (active = TRUE OR public.is_active_staff());

CREATE POLICY "Admin read compliance" ON public.compliance_rules
  FOR SELECT USING (public.is_active_staff());

-- Customer isolation policies (customers see & update only their own records)
CREATE POLICY "Customers read own profile" ON public.customers
  FOR SELECT USING (auth.uid() = id OR public.is_active_staff());

CREATE POLICY "Customers update own profile" ON public.customers
  FOR UPDATE USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

CREATE POLICY "Customers insert own profile" ON public.customers
  FOR INSERT WITH CHECK (auth.uid() = id);

CREATE POLICY "Customers read own shipments" ON public.shipments
  FOR SELECT USING (auth.uid() = customer_id OR public.is_active_staff());

CREATE POLICY "Customers create own shipments" ON public.shipments
  FOR INSERT WITH CHECK (auth.uid() = customer_id);

CREATE POLICY "Operational staff update shipments" ON public.shipments
  FOR UPDATE USING (public.current_staff_role() IN ('super_admin', 'operations_admin', 'warehouse_staff', 'collection_courier', 'delivery_driver'));

CREATE POLICY "Read tracking events for owned shipments" ON public.tracking_events
  FOR SELECT USING (
    public.is_active_staff() OR
    EXISTS (SELECT 1 FROM public.shipments s WHERE s.id = shipment_id AND s.customer_id = auth.uid())
  );

CREATE POLICY "Staff append tracking events" ON public.tracking_events
  FOR INSERT WITH CHECK (public.current_staff_role() IN ('super_admin', 'operations_admin', 'warehouse_staff', 'collection_courier', 'delivery_driver'));

CREATE POLICY "Staff read/manage assignments" ON public.delivery_assignments
  FOR ALL USING (public.is_active_staff());

CREATE POLICY "Customers read own invoices" ON public.invoices
  FOR SELECT USING (auth.uid() = customer_id OR public.is_active_staff());

CREATE POLICY "Customers read own payments" ON public.payments
  FOR SELECT USING (auth.uid() = customer_id OR public.is_active_staff());

CREATE POLICY "Customers manage own support tickets" ON public.support_tickets
  FOR ALL USING (auth.uid() = customer_id OR public.is_active_staff())
  WITH CHECK (auth.uid() = customer_id OR public.is_active_staff());

CREATE POLICY "Customers manage own saved addresses" ON public.saved_addresses
  FOR ALL USING (auth.uid() = customer_id)
  WITH CHECK (auth.uid() = customer_id);

CREATE POLICY "Users manage own notifications" ON public.notifications
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Staff read own or admin read all staff" ON public.staff
  FOR SELECT USING (auth.uid() = id OR public.current_staff_role() IN ('super_admin', 'operations_admin'));

CREATE POLICY "Super admin manage staff" ON public.staff
  FOR ALL USING (public.current_staff_role() = 'super_admin');

CREATE POLICY "Staff read drivers" ON public.drivers
  FOR SELECT USING (public.is_active_staff());

CREATE POLICY "Ops admin manage drivers" ON public.drivers
  FOR ALL USING (public.current_staff_role() IN ('super_admin', 'operations_admin'));

CREATE POLICY "Privileged staff read audit logs" ON public.audit_logs
  FOR SELECT USING (public.current_staff_role() IN ('super_admin', 'operations_admin', 'finance_officer'));

-- ============================================================================
-- 9. SUPABASE STORAGE BUCKETS & POLICIES
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('loadbaze-documents', 'loadbaze-documents', FALSE, 10485760, ARRAY['application/pdf']),
  ('loadbaze-shipment-images', 'loadbaze-shipment-images', FALSE, 10485760, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

-- Object path convention: <customer_uuid>/<shipment_uuid>/<filename>
CREATE POLICY "Customers and staff read own shipment documents"
  ON storage.objects FOR SELECT
  USING (
    bucket_id IN ('loadbaze-documents', 'loadbaze-shipment-images')
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_active_staff()
    )
  );

CREATE POLICY "Customers and staff upload shipment files"
  ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id IN ('loadbaze-documents', 'loadbaze-shipment-images')
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_active_staff()
    )
  );
