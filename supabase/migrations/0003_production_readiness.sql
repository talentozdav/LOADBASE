-- NINECARGO Production Readiness Migration (Auth Hardening, Payments Ledger, Pickups, Manifests & Scoped RLS)
-- Run after 0001_loadbaze_core.sql and 0002_tracking_engine_hardening.sql

-- 1. Extend shipment_stage enum cleanly while preserving all 15 legacy values
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Order Created';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Payment Confirmed';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Pickup Scheduled';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Courier Assigned';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Pickup Completed';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Arrived at Origin Facility';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Processing at Origin Facility';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Export Customs Cleared';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Departed Origin Facility';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Import Customs Cleared';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Arrived at Destination Facility';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Processing at Destination Facility';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Pickup Failed';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Customs Hold';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Shipment Delayed';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Shipment Damaged';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Shipment Lost';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Return to Sender';
ALTER TYPE public.shipment_stage ADD VALUE IF NOT EXISTS 'Cancelled';

-- 2. Extend shipments for full customer booking, currency, idempotency, and compliance consent
ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS order_reference TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS sender_email TEXT,
  ADD COLUMN IF NOT EXISTS sender_postal_code TEXT,
  ADD COLUMN IF NOT EXISTS recipient_email TEXT,
  ADD COLUMN IF NOT EXISTS recipient_postal_code TEXT,
  ADD COLUMN IF NOT EXISTS collection_method TEXT NOT NULL DEFAULT 'pickup' CHECK (collection_method IN ('pickup', 'dropoff')),
  ADD COLUMN IF NOT EXISTS delivery_method TEXT NOT NULL DEFAULT 'door' CHECK (delivery_method IN ('door', 'depot_pickup')),
  ADD COLUMN IF NOT EXISTS currency CHAR(3) NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS taxes_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS handling_fee_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS quote_id TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS prohibited_goods_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'pending', 'paid', 'failed', 'refunded'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_shipments_customer_idempotency
  ON public.shipments(customer_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_shipments_assigned_driver ON public.shipments(assigned_driver_id);
CREATE INDEX IF NOT EXISTS idx_shipments_created_at ON public.shipments(created_at DESC);

-- 3. Extend tracking_events with staff internal notes separate from public customer notes
ALTER TABLE public.tracking_events
  ADD COLUMN IF NOT EXISTS internal_notes TEXT,
  ADD COLUMN IF NOT EXISTS public_visible BOOLEAN NOT NULL DEFAULT TRUE;

-- 4. Update invoices & payments constraints to remove insecure 'demo' settlement path in production
ALTER TABLE public.invoices DROP CONSTRAINT IF EXISTS invoices_status_check;
ALTER TABLE public.invoices
  ADD CONSTRAINT invoices_status_check
  CHECK (status IN ('unpaid', 'pending', 'paid', 'failed', 'refunded', 'void'));

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS checkout_session_id TEXT,
  ADD COLUMN IF NOT EXISTS payment_id UUID;

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_provider_check;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_provider_check
  CHECK (provider IN ('stripe', 'adyen', 'mollie', 'wire', 'net30'));

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_status_check
  CHECK (status IN ('pending', 'succeeded', 'failed', 'refunded', 'cancelled'));

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS checkout_session_id TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT;

-- 5. Application bootstrap lock & session security tables
CREATE TABLE IF NOT EXISTS public.app_bootstrap_state (
  id TEXT PRIMARY KEY DEFAULT 'singleton',
  admin_claimed BOOLEAN NOT NULL DEFAULT FALSE,
  claimed_by_email TEXT,
  claimed_at TIMESTAMPTZ
);

INSERT INTO public.app_bootstrap_state (id, admin_claimed)
VALUES ('singleton', FALSE)
ON CONFLICT (id) DO NOTHING;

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

-- 6. Scheduled pickups persistence table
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

-- 7. Payment webhook deduplication & immutable payment audit log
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

-- 8. Commercial air / ocean linehaul manifests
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

-- 9. Outbound email/SMS notification delivery logs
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

-- 10. Tighten RLS Policies (Drivers & Collection Couriers strictly least-privilege)
ALTER TABLE public.app_bootstrap_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_revoked_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pickups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cargo_manifests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Operational staff update shipments" ON public.shipments;
CREATE POLICY "Scoped operational staff update shipments" ON public.shipments
  FOR UPDATE USING (
    public.current_staff_role() IN ('super_admin', 'operations_admin', 'warehouse_staff')
    OR (public.current_staff_role() = 'delivery_driver' AND assigned_driver_id = auth.uid())
    OR (
      public.current_staff_role() = 'collection_courier'
      AND EXISTS (
        SELECT 1 FROM public.pickups p
        WHERE p.shipment_id = shipments.id AND p.assigned_courier_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "Customers read own shipments" ON public.shipments;
CREATE POLICY "Scoped read shipments" ON public.shipments
  FOR SELECT USING (
    auth.uid() = customer_id
    OR public.current_staff_role() IN ('super_admin', 'operations_admin', 'warehouse_staff', 'customer_support', 'finance_officer')
    OR (public.current_staff_role() = 'delivery_driver' AND assigned_driver_id = auth.uid())
    OR (
      public.current_staff_role() = 'collection_courier'
      AND EXISTS (
        SELECT 1 FROM public.pickups p
        WHERE p.shipment_id = shipments.id AND p.assigned_courier_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "Staff read/manage assignments" ON public.delivery_assignments;
CREATE POLICY "Ops admin manage delivery assignments" ON public.delivery_assignments
  FOR ALL USING (public.current_staff_role() IN ('super_admin', 'operations_admin', 'warehouse_staff'));

CREATE POLICY "Drivers read own delivery assignments" ON public.delivery_assignments
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.drivers d
      WHERE d.id = delivery_assignments.driver_id AND d.staff_id = auth.uid()
    )
  );

CREATE POLICY "Customers and assigned couriers manage pickups" ON public.pickups
  FOR SELECT USING (
    auth.uid() = customer_id
    OR public.current_staff_role() IN ('super_admin', 'operations_admin', 'warehouse_staff', 'customer_support')
    OR (public.current_staff_role() = 'collection_courier' AND assigned_courier_id = auth.uid())
  );

CREATE POLICY "Ops manage cargo manifests" ON public.cargo_manifests
  FOR ALL USING (public.current_staff_role() IN ('super_admin', 'operations_admin', 'warehouse_staff'));

CREATE POLICY "Finance and admin read payment audit logs" ON public.payment_audit_logs
  FOR SELECT USING (public.current_staff_role() IN ('super_admin', 'operations_admin', 'finance_officer'));

CREATE POLICY "Admin read notification logs" ON public.notification_logs
  FOR SELECT USING (public.current_staff_role() IN ('super_admin', 'operations_admin', 'customer_support'));
