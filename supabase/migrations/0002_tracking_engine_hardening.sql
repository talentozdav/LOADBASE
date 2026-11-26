-- NINECARGO Tracking Engine Hardening (Immutable Tracking Events, Facility Transfers, POD & GPS)
-- Run after 0001_loadbaze_core.sql

-- 1. Extend facility_type enum with all 6 operational facility categories
ALTER TYPE public.facility_type ADD VALUE IF NOT EXISTS 'Origin Sorting Hub';
ALTER TYPE public.facility_type ADD VALUE IF NOT EXISTS 'International Transit Hub';
ALTER TYPE public.facility_type ADD VALUE IF NOT EXISTS 'Customs Facility';
ALTER TYPE public.facility_type ADD VALUE IF NOT EXISTS 'Destination Sorting Hub';
ALTER TYPE public.facility_type ADD VALUE IF NOT EXISTS 'Local Delivery Depot';

-- 2. Extend shipments with current facility code, failed delivery tracking, POD & driver GPS consent
ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS is_demo_shipment BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS current_facility_code TEXT,
  ADD COLUMN IF NOT EXISTS failed_delivery_reason TEXT,
  ADD COLUMN IF NOT EXISTS assigned_driver_id UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assigned_driver_name TEXT,
  ADD COLUMN IF NOT EXISTS driver_gps JSONB;

-- 3. Extend tracking_events with staff_id, tracking_number, failed delivery reason & immutable enforcement
ALTER TABLE public.tracking_events
  ADD COLUMN IF NOT EXISTS tracking_number TEXT,
  ADD COLUMN IF NOT EXISTS staff_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS failed_delivery_reason TEXT;

-- Expand scan_method check constraint strictly to NINECARGO proprietary methods
ALTER TABLE public.tracking_events DROP CONSTRAINT IF EXISTS tracking_events_scan_method_check;
ALTER TABLE public.tracking_events
  ADD CONSTRAINT tracking_events_scan_method_check
  CHECK (scan_method IN ('Barcode Scan', 'QR Scan', 'Camera Scan', 'System Event', 'POD Signature', 'Linehaul Milestone'));

-- Enforce append-only immutability on tracking_events (no UPDATE or DELETE allowed)
CREATE OR REPLACE FUNCTION public.prevent_tracking_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'tracking_events is an immutable audit log and cannot be modified or deleted.';
END;
$$;

DROP TRIGGER IF EXISTS trg_tracking_events_no_update ON public.tracking_events;
CREATE TRIGGER trg_tracking_events_no_update
  BEFORE UPDATE ON public.tracking_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_tracking_event_mutation();

DROP TRIGGER IF EXISTS trg_tracking_events_no_delete ON public.tracking_events;
CREATE TRIGGER trg_tracking_events_no_delete
  BEFORE DELETE ON public.tracking_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_tracking_event_mutation();

-- 4. Inter-facility intake, sorting, dispatch & transfer ledger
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

ALTER TABLE public.facility_transfers ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Active staff read facility transfers"
  ON public.facility_transfers FOR SELECT
  USING (public.is_active_staff());

CREATE POLICY "Operational staff insert facility transfers"
  ON public.facility_transfers FOR INSERT
  WITH CHECK (public.current_staff_role() IN ('super_admin', 'operations_admin', 'warehouse_staff'));
