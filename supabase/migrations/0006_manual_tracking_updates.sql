ALTER TABLE public.tracking_events
  ADD COLUMN IF NOT EXISTS estimated_delivery_at timestamptz;

ALTER TABLE public.tracking_events
  DROP CONSTRAINT IF EXISTS tracking_events_scan_method_check;

ALTER TABLE public.tracking_events
  ADD CONSTRAINT tracking_events_scan_method_check
  CHECK (scan_method = ANY (ARRAY[
    'Barcode Scan','QR Scan','Camera Scan','System Event',
    'POD Signature','Linehaul Milestone','Manual Update'
  ]));

COMMENT ON COLUMN public.tracking_events.estimated_delivery_at IS
  'ETA snapshot recorded when this tracking event was created; nullable when not changed.';
COMMENT ON COLUMN public.shipments.current_location IS
  'Latest manually or operationally recorded shipment location.';
COMMENT ON COLUMN public.shipments.estimated_delivery IS
  'Current estimated delivery timestamp; updated by authorized server-side operations.';

CREATE OR REPLACE FUNCTION public.add_manual_tracking_update(
  p_tracking_number text,
  p_status public.shipment_stage,
  p_location text,
  p_notes text,
  p_handler text,
  p_operator_user_id uuid,
  p_estimated_delivery timestamptz DEFAULT NULL,
  p_public_visible boolean DEFAULT true
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_shipment_id uuid;
  v_event_id uuid;
  v_eta timestamptz;
BEGIN
  IF p_tracking_number IS NULL OR length(trim(p_tracking_number)) = 0 THEN
    RAISE EXCEPTION 'Tracking number is required';
  END IF;
  IF p_location IS NULL OR length(trim(p_location)) = 0 THEN
    RAISE EXCEPTION 'Location is required';
  END IF;
  IF p_notes IS NULL OR length(trim(p_notes)) = 0 THEN
    RAISE EXCEPTION 'Tracking note is required';
  END IF;
  IF p_handler IS NULL OR length(trim(p_handler)) = 0 THEN
    RAISE EXCEPTION 'Operator name is required';
  END IF;
  IF p_operator_user_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated staff user ID is required';
  END IF;

  SELECT s.id, COALESCE(p_estimated_delivery, s.estimated_delivery)
    INTO v_shipment_id, v_eta
  FROM public.shipments AS s
  WHERE s.tracking_number = trim(p_tracking_number)
  FOR UPDATE;

  IF v_shipment_id IS NULL THEN
    RAISE EXCEPTION 'Shipment not found';
  END IF;

  UPDATE public.shipments
  SET status = p_status,
      current_location = trim(p_location),
      estimated_delivery = v_eta,
      updated_at = now()
  WHERE id = v_shipment_id;

  INSERT INTO public.tracking_events (
    shipment_id, status, location, scan_method, notes, handler,
    operator_user_id, operator_role, exception, occurred_at,
    tracking_number, staff_id, public_visible, estimated_delivery_at
  ) VALUES (
    v_shipment_id, p_status, trim(p_location), 'Manual Update',
    trim(p_notes), trim(p_handler), p_operator_user_id, 'manual',
    false, now(), trim(p_tracking_number), p_operator_user_id,
    COALESCE(p_public_visible, true), v_eta
  )
  RETURNING id INTO v_event_id;

  RETURN v_event_id;
END;
$$;

REVOKE ALL ON FUNCTION public.add_manual_tracking_update(
  text, public.shipment_stage, text, text, text, uuid, timestamptz, boolean
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_manual_tracking_update(
  text, public.shipment_stage, text, text, text, uuid, timestamptz, boolean
) TO service_role;