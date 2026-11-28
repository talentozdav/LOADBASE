
-- 0005_ninecargo_privilege_minimization
-- Remove Supabase default table grants and explicitly restore least-privilege access.

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM anon, authenticated;

-- Public catalog reads only; RLS still limits these to active catalog rows.
GRANT SELECT ON public.facilities, public.shipping_rates, public.zone_multipliers TO anon, authenticated;

-- Authenticated customer and staff read paths.
GRANT SELECT ON public.customers, public.staff, public.drivers, public.shipments,
  public.delivery_assignments, public.invoices, public.payments, public.support_tickets,
  public.saved_addresses, public.notifications, public.audit_logs, public.compliance_rules,
  public.facility_transfers, public.cargo_manifests, public.payment_audit_logs,
  public.notification_logs, public.pickups TO authenticated;

-- Customer profile bootstrap and narrowly scoped self-service updates.
GRANT INSERT (id, email, full_name, account_type, company_name, phone, country)
  ON public.customers TO authenticated;
GRANT UPDATE (full_name, company_name, phone, country, notification_prefs, delivery_preferences)
  ON public.customers TO authenticated;

-- Customer-owned addresses: row-level policy enforces ownership.
GRANT INSERT, UPDATE, DELETE ON public.saved_addresses TO authenticated;

-- Customer support: customers may submit tickets; staff-only policy controls updates.
GRANT INSERT (ticket_code, customer_id, shipment_id, tracking_number, type, subject, message)
  ON public.support_tickets TO authenticated;
GRANT UPDATE (priority, status, responses, updated_at)
  ON public.support_tickets TO authenticated;

-- Customer pickup booking and limited operational state changes.
GRANT INSERT (pickup_code, customer_id, company_or_name, address, city, country,
  pickup_date, time_window, package_count, total_weight_kg)
  ON public.pickups TO authenticated;
GRANT UPDATE (status, assigned_courier_id, assigned_courier_name, updated_at)
  ON public.pickups TO authenticated;

-- Users may mark their own notifications as read; no client-created/deleted notifications.
GRANT UPDATE (read) ON public.notifications TO authenticated;

-- No direct client writes to shipments, tracking, payments, invoices, assignments,
-- staff, drivers, manifests, audit ledgers, webhook records or facility transfer ledgers.
REVOKE INSERT, UPDATE, DELETE ON public.shipments, public.tracking_events,
  public.delivery_assignments, public.invoices, public.payments, public.audit_logs,
  public.cargo_manifests, public.facility_transfers, public.payment_audit_logs,
  public.payment_webhook_events, public.notification_logs, public.staff, public.drivers
  FROM anon, authenticated;

-- Sensitive operational tables remain inaccessible to browser roles.
REVOKE ALL ON public.app_bootstrap_state, public.auth_revoked_tokens,
  public.password_reset_tokens, public.payment_webhook_events
  FROM anon, authenticated;

-- Move SECURITY DEFINER role helpers out of the exposed public API schema.
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated;
ALTER FUNCTION public.is_active_staff() SET SCHEMA private;
ALTER FUNCTION public.current_staff_role() SET SCHEMA private;
ALTER FUNCTION private.is_active_staff() SET search_path = '';
ALTER FUNCTION private.current_staff_role() SET search_path = '';
REVOKE ALL ON FUNCTION private.is_active_staff() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.current_staff_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.is_active_staff() TO authenticated;
GRANT EXECUTE ON FUNCTION private.current_staff_role() TO authenticated;

-- Harden trigger function search paths.
ALTER FUNCTION public.set_updated_at() SET search_path = '';
ALTER FUNCTION public.prevent_tracking_event_mutation() SET search_path = '';

-- Storage browser access is explicitly limited to authenticated users and RLS policies.
REVOKE ALL ON storage.objects FROM anon;
REVOKE ALL ON storage.objects FROM authenticated;
GRANT SELECT, INSERT ON storage.objects TO authenticated;

