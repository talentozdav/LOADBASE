
-- 0004_ninecargo_security_hardening
-- Customer-controlled financial/operational writes are moved to trusted server endpoints.
-- Existing customer data is preserved.

-- Restrict helper function execution; authenticated users may only evaluate their own staff status.
REVOKE ALL ON FUNCTION public.is_active_staff() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_staff_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_staff() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_staff_role() TO authenticated;

-- Customers may edit only ordinary profile fields, never account type, discount or API metadata.
DROP POLICY IF EXISTS "Customers update own profile" ON public.customers;
CREATE POLICY "Customers update permitted own profile"
  ON public.customers FOR UPDATE TO authenticated
  USING (id = (SELECT auth.uid()))
  WITH CHECK (id = (SELECT auth.uid()));
REVOKE UPDATE ON public.customers FROM anon, authenticated;
GRANT UPDATE (full_name, company_name, phone, country, notification_prefs, delivery_preferences)
  ON public.customers TO authenticated;

-- Shipment creation, pricing, assignment, payment state and status changes must use trusted server-side code.
DROP POLICY IF EXISTS "Customers create own shipments" ON public.shipments;
DROP POLICY IF EXISTS "Operational staff update shipments" ON public.shipments;
DROP POLICY IF EXISTS "Scoped operational staff update shipments" ON public.shipments;
DROP POLICY IF EXISTS "Scoped read shipments" ON public.shipments;
DROP POLICY IF EXISTS "Customers read own shipments" ON public.shipments;
CREATE POLICY "Read only owned or operationally assigned shipments"
  ON public.shipments FOR SELECT TO authenticated
  USING (
    customer_id = (SELECT auth.uid())
    OR public.current_staff_role() IN (
      'super_admin','operations_admin','warehouse_staff','customer_support','finance_officer'
    )
    OR (public.current_staff_role() = 'delivery_driver' AND assigned_driver_id = (SELECT auth.uid()))
    OR (
      public.current_staff_role() = 'collection_courier'
      AND EXISTS (
        SELECT 1 FROM public.pickups p
        WHERE p.shipment_id = shipments.id
          AND p.assigned_courier_id = (SELECT auth.uid())
      )
    )
  );
REVOKE INSERT, UPDATE, DELETE ON public.shipments FROM anon, authenticated;
GRANT SELECT ON public.shipments TO authenticated;

-- Public tracking rows only; internal notes and staff identity columns are not exposed.
DROP POLICY IF EXISTS "Read tracking events for owned shipments" ON public.tracking_events;
CREATE POLICY "Read public tracking events for owned shipments"
  ON public.tracking_events FOR SELECT TO authenticated
  USING (
    public.is_active_staff()
    OR (
      public_visible = TRUE
      AND EXISTS (
        SELECT 1 FROM public.shipments s
        WHERE s.id = tracking_events.shipment_id
          AND s.customer_id = (SELECT auth.uid())
      )
    )
  );
REVOKE SELECT, UPDATE, DELETE ON public.tracking_events FROM anon, authenticated;
GRANT SELECT (
  id, shipment_id, status, location, facility_id, facility_code, facility_name,
  scan_method, notes, handler, exception, occurred_at, tracking_number,
  failed_delivery_reason, public_visible
) ON public.tracking_events TO authenticated;
REVOKE UPDATE, DELETE ON public.tracking_events FROM anon, authenticated;
GRANT INSERT ON public.tracking_events TO authenticated;

-- Customer tickets are append/read only; staff control status, priority and responses.
DROP POLICY IF EXISTS "Customers manage own support tickets" ON public.support_tickets;
CREATE POLICY "Customers read own support tickets"
  ON public.support_tickets FOR SELECT TO authenticated
  USING (
    customer_id = (SELECT auth.uid())
    OR public.current_staff_role() IN ('super_admin','operations_admin','customer_support')
  );
CREATE POLICY "Customers create own support tickets"
  ON public.support_tickets FOR INSERT TO authenticated
  WITH CHECK (customer_id = (SELECT auth.uid()));
CREATE POLICY "Authorized staff update support tickets"
  ON public.support_tickets FOR UPDATE TO authenticated
  USING (public.current_staff_role() IN ('super_admin','operations_admin','customer_support'))
  WITH CHECK (public.current_staff_role() IN ('super_admin','operations_admin','customer_support'));
REVOKE UPDATE, DELETE ON public.support_tickets FROM anon, authenticated;
GRANT INSERT (ticket_code, customer_id, shipment_id, tracking_number, type, subject, message)
  ON public.support_tickets TO authenticated;
GRANT UPDATE (priority, status, responses, updated_at)
  ON public.support_tickets TO authenticated;
GRANT SELECT ON public.support_tickets TO authenticated;

-- Pickups: customers create/read their own; only operations or the assigned courier may update.
DROP POLICY IF EXISTS "Customers and assigned couriers manage pickups" ON public.pickups;
CREATE POLICY "Read own or operational pickups"
  ON public.pickups FOR SELECT TO authenticated
  USING (
    customer_id = (SELECT auth.uid())
    OR public.current_staff_role() IN ('super_admin','operations_admin','warehouse_staff','customer_support')
    OR (public.current_staff_role() = 'collection_courier' AND assigned_courier_id = (SELECT auth.uid()))
  );
CREATE POLICY "Customers create own pickups"
  ON public.pickups FOR INSERT TO authenticated
  WITH CHECK (customer_id = (SELECT auth.uid()));
CREATE POLICY "Operations or assigned courier update pickups"
  ON public.pickups FOR UPDATE TO authenticated
  USING (
    public.current_staff_role() IN ('super_admin','operations_admin','warehouse_staff')
    OR (public.current_staff_role() = 'collection_courier' AND assigned_courier_id = (SELECT auth.uid()))
  )
  WITH CHECK (
    public.current_staff_role() IN ('super_admin','operations_admin','warehouse_staff')
    OR (public.current_staff_role() = 'collection_courier' AND assigned_courier_id = (SELECT auth.uid()))
  );
REVOKE INSERT, UPDATE, DELETE ON public.pickups FROM anon, authenticated;
GRANT INSERT (pickup_code, customer_id, company_or_name, address, city, country, pickup_date, time_window, package_count, total_weight_kg)
  ON public.pickups TO authenticated;
GRANT UPDATE (status, assigned_courier_id, assigned_courier_name, updated_at)
  ON public.pickups TO authenticated;
GRANT SELECT ON public.pickups TO authenticated;

-- Storage: remove blanket access for every active staff member.
DROP POLICY IF EXISTS "Customers and staff read own shipment documents" ON storage.objects;
DROP POLICY IF EXISTS "Customers and staff upload shipment files" ON storage.objects;
CREATE POLICY "Customer and authorized staff read shipment files"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id IN ('loadbaze-documents','loadbaze-shipment-images')
    AND (
      (storage.foldername(name))[1] = (SELECT auth.uid())::text
      OR public.current_staff_role() IN (
        'super_admin','operations_admin','warehouse_staff','customer_support'
      )
    )
  );
CREATE POLICY "Customer and authorized staff upload shipment files"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id IN ('loadbaze-documents','loadbaze-shipment-images')
    AND (
      (storage.foldername(name))[1] = (SELECT auth.uid())::text
      OR public.current_staff_role() IN ('super_admin','operations_admin','warehouse_staff')
    )
  );

-- Ensure operational tables remain RLS-protected.
ALTER TABLE public.facility_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_bootstrap_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_revoked_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cargo_manifests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_logs ENABLE ROW LEVEL SECURITY;

-- No client-side mutation of financial ledgers, webhook payloads, audit logs or admin bootstrap state.
REVOKE ALL ON public.invoices, public.payments, public.payment_webhook_events,
  public.payment_audit_logs, public.audit_logs, public.app_bootstrap_state,
  public.auth_revoked_tokens, public.password_reset_tokens, public.notification_logs
  FROM anon, authenticated;
GRANT SELECT ON public.invoices, public.payments TO authenticated;
GRANT SELECT ON public.payment_audit_logs, public.audit_logs, public.notification_logs TO authenticated;

-- Drivers may read only their own assignments; privileged operational roles manage assignments.
DROP POLICY IF EXISTS "Staff read/manage assignments" ON public.delivery_assignments;
DROP POLICY IF EXISTS "Ops admin manage delivery assignments" ON public.delivery_assignments;
DROP POLICY IF EXISTS "Drivers read own delivery assignments" ON public.delivery_assignments;
CREATE POLICY "Operations manage delivery assignments"
  ON public.delivery_assignments FOR ALL TO authenticated
  USING (public.current_staff_role() IN ('super_admin','operations_admin','warehouse_staff'))
  WITH CHECK (public.current_staff_role() IN ('super_admin','operations_admin','warehouse_staff'));
CREATE POLICY "Drivers read own delivery assignments"
  ON public.delivery_assignments FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.drivers d
      WHERE d.id = delivery_assignments.driver_id
        AND d.staff_id = (SELECT auth.uid())
        AND d.active = TRUE
    )
  );

-- Ensure customer role cannot directly write financial or operational records.
REVOKE INSERT, UPDATE, DELETE ON public.invoices, public.payments,
  public.payment_webhook_events, public.payment_audit_logs, public.audit_logs
  FROM anon, authenticated;

-- Authenticated users can read only their own notifications; no direct client insert/delete.
REVOKE INSERT, UPDATE, DELETE ON public.notification_logs FROM anon, authenticated;
REVOKE INSERT, DELETE ON public.notifications FROM anon, authenticated;
GRANT UPDATE (read) ON public.notifications TO authenticated;

-- End of security hardening.
