-- Fix Supabase JWT role claim compatibility for the manual tracking RPC.
-- EXECUTE remains restricted to service_role; anon/authenticated stay revoked.

CREATE OR REPLACE FUNCTION public.add_manual_tracking_update(
  p_tracking_number text,
  p_status public.shipment_stage,
  p_current_location text,
  p_estimated_delivery timestamptz,
  p_public_note text,
  p_internal_note text,
  p_public_visible boolean,
  p_staff_id uuid,
  p_handler_name text,
  p_operator_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_shipment public.shipments%ROWTYPE;
  v_staff public.staff%ROWTYPE;
  v_event_id uuid;
  v_now timestamptz := now();
  v_tracking text := upper(trim(coalesce(p_tracking_number, '')));
  v_location text := trim(coalesce(p_current_location, ''));
  v_public_note text;
  v_internal_note text := nullif(trim(coalesce(p_internal_note, '')), '');
  v_eta timestamptz;
  v_visible boolean := coalesce(p_public_visible, true);
  v_is_exception boolean;
  v_jwt_claims jsonb;
  v_jwt_role text;
BEGIN
  v_jwt_claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_jwt_role := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    v_jwt_claims ->> 'role',
    ''
  );

  IF v_jwt_role <> 'service_role' THEN
    RAISE EXCEPTION 'This function is available only to the trusted application server.'
      USING ERRCODE = '42501';
  END IF;

  IF v_tracking = '' THEN
    RAISE EXCEPTION 'Tracking number is required.';
  END IF;
  IF v_location = '' THEN
    RAISE EXCEPTION 'Current location is required.';
  END IF;
  IF p_staff_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated staff ID is required.';
  END IF;

  SELECT s.*
    INTO v_staff
  FROM public.staff AS s
  WHERE s.id = p_staff_id
    AND s.active = true
    AND s.role::text IN ('super_admin', 'operations_admin', 'warehouse_staff');

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Staff account is inactive or not authorized to manage tracking.'
      USING ERRCODE = '42501';
  END IF;

  SELECT sh.*
    INTO v_shipment
  FROM public.shipments AS sh
  WHERE upper(sh.tracking_number) = v_tracking
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shipment not found.';
  END IF;

  v_eta := coalesce(p_estimated_delivery, v_shipment.estimated_delivery);
  v_public_note := coalesce(
    nullif(trim(coalesce(p_public_note, '')), ''),
    format('Status updated to %s at %s.', p_status::text, v_location)
  );

  v_is_exception := p_status::text IN ('Delivery attempted', 'Pickup Failed');

  INSERT INTO public.tracking_events (
    shipment_id, tracking_number, status, location, facility_code,
    scan_method, notes, internal_notes, public_visible, handler,
    operator_user_id, staff_id, operator_role, exception, occurred_at,
    estimated_delivery_at
  ) VALUES (
    v_shipment.id, v_shipment.tracking_number, p_status, v_location,
    v_shipment.current_facility_code, 'Manual Update', v_public_note,
    v_internal_note, v_visible,
    coalesce(nullif(trim(coalesce(p_handler_name, '')), ''), v_staff.full_name),
    v_staff.id, v_staff.id, v_staff.role::text, v_is_exception, v_now, v_eta
  )
  RETURNING id INTO v_event_id;

  UPDATE public.shipments
  SET status = p_status,
      current_location = v_location,
      estimated_delivery = v_eta,
      exception_message = CASE WHEN v_is_exception AND v_visible THEN v_public_note ELSE NULL END,
      updated_at = v_now
  WHERE id = v_shipment.id;

  RETURN jsonb_build_object(
    'shipment_id', v_shipment.id,
    'tracking_number', v_shipment.tracking_number,
    'event_id', v_event_id,
    'status', p_status::text,
    'current_location', v_location,
    'estimated_delivery', v_eta,
    'public_visible', v_visible,
    'occurred_at', v_now
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.add_manual_tracking_update(
  text, public.shipment_stage, text, timestamptz, text, text, boolean, uuid, text, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.add_manual_tracking_update(
  text, public.shipment_stage, text, timestamptz, text, text, boolean, uuid, text, text
) TO service_role;

NOTIFY pgrst, 'reload schema';
