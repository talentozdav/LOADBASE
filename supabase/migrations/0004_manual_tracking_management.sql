-- NINECARGO Manual Shipment Tracking Management & Public Visibility Enforcement
-- Run after 0001_loadbaze_core.sql, 0002_tracking_engine_hardening.sql, and 0003_production_readiness.sql

-- 1. Ensure public_visible exists on tracking_events and permit Manual Ops Update scan_method
ALTER TABLE public.tracking_events
  ADD COLUMN IF NOT EXISTS public_visible BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS internal_notes TEXT;

ALTER TABLE public.tracking_events DROP CONSTRAINT IF EXISTS tracking_events_scan_method_check;
ALTER TABLE public.tracking_events
  ADD CONSTRAINT tracking_events_scan_method_check
  CHECK (
    scan_method IN (
      'Barcode Scan',
      'QR Scan',
      'Camera Scan',
      'System Event',
      'POD Signature',
      'Linehaul Milestone',
      'Manual Ops Update'
    )
  );

-- Helpful search indexes for Tracking Management (tracking_number, customer, recipient)
CREATE INDEX IF NOT EXISTS idx_shipments_recipient_name ON public.shipments (lower(recipient_name));
CREATE INDEX IF NOT EXISTS idx_shipments_sender_name ON public.shipments (lower(sender_name));
CREATE INDEX IF NOT EXISTS idx_tracking_events_public_visible ON public.tracking_events (shipment_id, public_visible, occurred_at DESC);

-- 2. Enforce public_visible = TRUE for customer tracking_events reads (staff retain full visibility)
DROP POLICY IF EXISTS "Read tracking events for owned shipments" ON public.tracking_events;
CREATE POLICY "Read tracking events for owned shipments" ON public.tracking_events
  FOR SELECT USING (
    public.is_active_staff()
    OR (
      public_visible = TRUE
      AND EXISTS (
        SELECT 1 FROM public.shipments s
        WHERE s.id = shipment_id AND s.customer_id = auth.uid()
      )
    )
  );

-- 3. Atomic server-callable RPC function for manual shipment tracking updates
CREATE OR REPLACE FUNCTION public.add_manual_tracking_update(
  p_tracking_number TEXT,
  p_status public.shipment_stage,
  p_current_location TEXT,
  p_estimated_delivery TIMESTAMPTZ DEFAULT NULL,
  p_public_note TEXT DEFAULT '',
  p_internal_note TEXT DEFAULT NULL,
  p_public_visible BOOLEAN DEFAULT TRUE,
  p_staff_id UUID DEFAULT NULL,
  p_handler_name TEXT DEFAULT NULL,
  p_operator_role TEXT DEFAULT 'operations_admin'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_shipment public.shipments%ROWTYPE;
  v_staff public.staff%ROWTYPE;
  v_actor_id UUID;
  v_event_id UUID;
  v_occurred_at TIMESTAMPTZ := NOW();
  v_clean_tracking TEXT;
  v_clean_location TEXT;
  v_clean_public_note TEXT;
  v_clean_internal_note TEXT;
  v_handler TEXT;
  v_effective_role TEXT;
  v_effective_visible BOOLEAN := COALESCE(p_public_visible, TRUE);
  v_is_exception BOOLEAN;
BEGIN
  v_clean_tracking := upper(trim(COALESCE(p_tracking_number, '')));
  v_clean_location := trim(COALESCE(p_current_location, ''));

  IF length(v_clean_tracking) = 0 THEN
    RAISE EXCEPTION 'Tracking number is required.';
  END IF;

  IF length(v_clean_location) = 0 THEN
    RAISE EXCEPTION 'Current location is required.';
  END IF;

  v_actor_id := COALESCE(p_staff_id, auth.uid());

  IF v_actor_id IS NOT NULL THEN
    SELECT * INTO v_staff
    FROM public.staff
    WHERE id = v_actor_id
      AND active = TRUE;

    IF NOT FOUND AND COALESCE(current_setting('request.jwt.claim.role', TRUE), '') <> 'service_role' THEN
      RAISE EXCEPTION 'Only active authorized staff members can record manual tracking updates.';
    END IF;

    IF FOUND AND v_staff.role NOT IN ('super_admin', 'operations_admin', 'warehouse_staff') THEN
      RAISE EXCEPTION 'Staff role "%" is not authorized to record manual tracking updates.', v_staff.role;
    END IF;
  ELSIF COALESCE(current_setting('request.jwt.claim.role', TRUE), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Authentication required to record manual tracking updates.';
  END IF;

  SELECT * INTO v_shipment
  FROM public.shipments
  WHERE upper(tracking_number) = v_clean_tracking
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shipment not found for tracking number: %', v_clean_tracking;
  END IF;

  v_handler := COALESCE(
    NULLIF(trim(COALESCE(p_handler_name, '')), ''),
    v_staff.full_name,
    'NINECARGO Operations'
  );

  v_effective_role := COALESCE(
    v_staff.role::text,
    NULLIF(trim(COALESCE(p_operator_role, '')), ''),
    'operations_admin'
  );

  v_clean_public_note := COALESCE(
    NULLIF(trim(COALESCE(p_public_note, '')), ''),
    format('Status updated to %s at %s.', p_status::text, v_clean_location)
  );
  v_clean_internal_note := NULLIF(trim(COALESCE(p_internal_note, '')), '');

  v_is_exception := p_status IN (
    'Customs Hold',
    'Shipment Delayed',
    'Shipment Damaged',
    'Shipment Lost',
    'Delivery attempted',
    'Pickup Failed'
  );

  INSERT INTO public.tracking_events (
    shipment_id,
    tracking_number,
    status,
    location,
    facility_code,
    scan_method,
    notes,
    internal_notes,
    public_visible,
    handler,
    operator_user_id,
    staff_id,
    operator_role,
    exception,
    occurred_at
  ) VALUES (
    v_shipment.id,
    v_shipment.tracking_number,
    p_status,
    v_clean_location,
    v_shipment.current_facility_code,
    'Manual Ops Update',
    v_clean_public_note,
    v_clean_internal_note,
    v_effective_visible,
    v_handler,
    COALESCE(v_staff.id, v_actor_id),
    COALESCE(v_staff.id, v_actor_id),
    v_effective_role,
    v_is_exception,
    v_occurred_at
  )
  RETURNING id INTO v_event_id;

  UPDATE public.shipments
  SET
    status = p_status,
    current_location = v_clean_location,
    estimated_delivery = COALESCE(p_estimated_delivery, estimated_delivery),
    exception_message = CASE
      WHEN v_is_exception AND v_effective_visible THEN v_clean_public_note
      ELSE NULL
    END,
    updated_at = v_occurred_at
  WHERE id = v_shipment.id;

  RETURN jsonb_build_object(
    'shipment_id', v_shipment.id,
    'tracking_number', v_shipment.tracking_number,
    'event_id', v_event_id,
    'status', p_status::text,
    'current_location', v_clean_location,
    'estimated_delivery', COALESCE(p_estimated_delivery, v_shipment.estimated_delivery),
    'public_visible', v_effective_visible,
    'occurred_at', v_occurred_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.add_manual_tracking_update(
  TEXT,
  public.shipment_stage,
  TEXT,
  TIMESTAMPTZ,
  TEXT,
  TEXT,
  BOOLEAN,
  UUID,
  TEXT,
  TEXT
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.add_manual_tracking_update(
  TEXT,
  public.shipment_stage,
  TEXT,
  TIMESTAMPTZ,
  TEXT,
  TEXT,
  BOOLEAN,
  UUID,
  TEXT,
  TEXT
) TO authenticated, service_role;
