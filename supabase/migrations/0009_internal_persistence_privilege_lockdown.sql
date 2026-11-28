-- NINECARGO internal persistence privilege lockdown (0009)
-- Sensitive operational tables are accessed only by trusted server-side service_role code.
-- RLS remains enabled; no browser role receives direct table privileges.

REVOKE ALL PRIVILEGES ON TABLE
  public.app_bootstrap_state,
  public.app_schema_versions,
  public.auth_revoked_tokens,
  public.email_verification_tokens,
  public.login_attempts,
  public.password_reset_tokens,
  public.payment_webhook_events
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.app_bootstrap_state,
  public.app_schema_versions,
  public.auth_revoked_tokens,
  public.email_verification_tokens,
  public.login_attempts,
  public.password_reset_tokens,
  public.payment_webhook_events
TO service_role;

INSERT INTO public.app_schema_versions (version, description)
VALUES (
  '0009_internal_persistence_privilege_lockdown',
  'Restricts sensitive internal persistence tables to server-side service_role access.'
)
ON CONFLICT (version) DO NOTHING;
