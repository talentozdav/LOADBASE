-- NINECARGO Services Super Admin Bootstrap & Password Change Support Migration (0008)
-- Run after 0007. Idempotent and non-destructive.

ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS password_change_required BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS password_change_required BOOLEAN NOT NULL DEFAULT FALSE;

INSERT INTO public.app_schema_versions (version, description)
VALUES (
  '0008_services_super_admin',
  'Adds password_change_required tracking for services@ninecargo.com Super Admin bootstrap.'
)
ON CONFLICT (version) DO NOTHING;
