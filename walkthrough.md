# NINECARGO Production-Readiness Security & Architecture Walkthrough

## Security Summary

1. **One-Time Admin Bootstrap & Takeover Prevention (`/server.ts`, `/server/store.ts`, `/src/components/AuthModal.tsx`)**
   - `POST /api/auth/claim-admin` requires a server-verified secret (`ADMIN_BOOTSTRAP_PASSCODE` of 12+ chars in production, or one-time process token printed to console in non-production), enforces a 10+ character password, refuses claiming when `adminClaimed` is true or a `super_admin` exists, and blocks existing-email takeover with HTTP `409`.
   - `store.hasAdminClaimed()` tracks genuine claim state rather than treating the presence of an environment passcode as claimed.

2. **Authentication Hardening: Token Revocation, Brute-Force Throttling & Password Reset (`/server/security.ts`, `/server.ts`, `/src/App.tsx`, `/src/components/AuthModal.tsx`)**
   - Every issued session token contains a unique `jti`. Calling `POST /api/auth/logout` revokes that `jti` immediately in memory and optional persistent storage (`auth_revoked_tokens`), causing subsequent requests with that token to fail with `401`.
   - Per-(IP + email) login throttling (`checkLoginThrottle`, `recordFailedLogin`, `clearFailedLogin`) locks repeated failed sign-in attempts (5 failures -> 15-minute `429` lockout with `Retry-After`). Auth endpoints use separated rate-limit buckets (`auth_bootstrap`, `auth_register`, `auth_login`, `auth_demo`).
   - Time-limited, single-use opaque password reset tokens (`password_reset_tokens`) are stored as SHA-256 hashes and dispatched through transactional email when configured.
   - `POST /api/auth/demo-customer` returns `403` in `NODE_ENV=production` unless `ENABLE_DEMO_ACCOUNTS=true`.

3. **Production Database Fail-Closed Guard & CORS Policy (`/server/supabase.ts`, `/server/security.ts`, `/server.ts`)**
   - `getPersistenceMode()` returns `'unavailable'` in `NODE_ENV=production` when `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` are missing and `ALLOW_LOCAL_DEV_STORE !== 'true'`. Database-backed endpoints and `/api/health` fail closed with HTTP `503` (`DB_UNAVAILABLE`) instead of silently falling back to ephemeral storage.
   - API CORS enforces an explicit `ALLOWED_ORIGINS` / `APP_URL` allowlist and rejects disallowed cross-origin requests with `403`.

4. **Payment Integrity & Independent Webhook Verification (`/server/payments.ts`, `/server.ts`, `/src/components/CustomerPortal.tsx`, `/src/components/AdminDashboard.tsx`)**
   - Removed the client-triggered payment bypass (`POST /api/invoices/:id/pay` now returns `410 Gone`).
   - `POST /api/payments/checkout` creates a server-side Stripe Checkout session (`503` if unconfigured) and places the invoice in `'pending'` until independent webhook verification.
   - `POST /api/webhooks/payments/stripe` verifies the `stripe-signature` HMAC-SHA256 signature and timestamp tolerance (`401` on invalid signature), checks amount and currency against the invoice (`400` on mismatch), deduplicates replayed webhook `event.id` values (`payment_webhook_events`), marks the invoice `'paid'`, records `payment_audit_logs`, and appends `'Payment Confirmed'`.
   - Authorized `super_admin` and `finance_officer` staff can reconcile corporate Wire / Net-30 settlements via `POST /api/admin/invoices/:id/settle-offline`.

5. **Least-Privilege Field Courier Isolation, State Machine, POD & Internal Note Redaction (`/server/security.ts`, `/server/trackingRepo.ts`, `/server.ts`, `/src/components/AdminDashboard.tsx`)**
   - `delivery_driver` and `collection_courier` roles are blocked (`403`) from `/api/admin/overview`, `/api/invoices`, `/api/admin/manifests`, unassigned `/api/shipments`, and unassigned `/api/staff/scan` / `PATCH /api/admin/shipments/:id/status` / GPS deletion. The frontend `AdminDashboard` skips privileged endpoints when signed in as a field courier.
   - `canTransitionStatus()` enforces forward lifecycle ordering and blocks transitions out of terminal states (`Delivered`, `Cancelled`, `Shipment Lost`, `Return to Sender`).
   - Marking `'Delivered'` requires Proof of Delivery (`signedBy` plus signature canvas data, storage photo path, or authorized safe-drop preference).
   - `sanitizePublicTrackingRecord()` strips `internalNotes` from all public tracking endpoints (`/api/track/:trackingNumber`, `/api/track/batch`).

6. **Database Schema & Row-Level Security Migration (`/supabase/migrations/0003_production_readiness.sql`)**
   - Adds idempotent schema updates for extended shipment statuses, booking fields + unique `idempotency_key`, `internal_notes`, `app_bootstrap_state`, `auth_revoked_tokens`, `password_reset_tokens`, `pickups`, `payment_webhook_events`, `payment_audit_logs`, `cargo_manifests`, `notification_logs`, and tightened driver/courier RLS policies.

---

## PoC Verification

All checks below were executed directly against the codebase after the final edits:

1. **Automated Integration Test Suite (`npm test` -> `tsx --test tests/*.test.ts`)**: `6/6` passed (`0` failed):
   - **Test 1 (Health & Production Fail-Closed DB Guard)**: Verified `/api/health` returns `200` (`local_dev_store`) in dev/test and returns `503` (`DB_UNAVAILABLE`) alongside `/api/track/*` and `/api/auth/login` when `NODE_ENV=production` lacks Supabase credentials, plus `403` for demo-customer login in production.
   - **Test 2 (Admin Bootstrap Hardening)**: Verified `403` on bad bootstrap secret, `409` when targeting an existing account email, `400` on weak password, `201` on valid one-time bootstrap, and `403` on repeat claim attempts.
   - **Test 3 (Revocation, Throttling & Password Reset)**: Verified `POST /api/auth/logout` immediately invalidates the JWT (`401` on `/api/auth/me`), 5 failed logins trigger `429` lockout with `Retry-After`, and password reset rotates the password once while rejecting token reuse (`400`).
   - **Test 4 (Booking Validation & Idempotency)**: Verified `400` rejection on missing terms or invalid phone numbers, `201` shipment/invoice/pickup creation with `EUR` billing and `ORD-*` reference, and `200` (`idempotentReplay: true`) returning the exact same tracking number and invoice on `Idempotency-Key` replay.
   - **Test 5 (Payment Verification & Stripe HMAC Webhooks)**: Verified legacy `/api/invoices/:id/pay` returns `410`, unconfigured checkout returns `503`, unsigned webhooks return `401`, mismatched webhook amount returns `400`, validly signed `checkout.session.completed` webhook returns `200` (marking invoice `'paid'` and appending `'Payment Confirmed'`), and duplicate `event.id` replay returns `200` with `duplicate: true` without duplicating events.
   - **Test 6 (Driver RBAC, POD, State Machine & Public Redaction)**: Verified `delivery_driver` receives `403` on `/api/admin/overview`, `/api/invoices`, and unassigned parcel scans; assigned driver advances to `Out for delivery` (`200`), is rejected without POD on `Delivered` (`400`), succeeds with POD signature (`200`), is blocked from backward transitions out of `Delivered` (`400`), and public `/api/track/:trackingNumber` exposes `Delivered` + `signedBy` while omitting `internalNotes`.

2. **TypeScript, Lint & Production Build Verification**:
   - `npm run lint` (`tsc --noEmit`): Passed with exit code `0`.
   - `npm run build` (`compile_applet`): Passed (`Build succeeded`).
   - Node 22 native TypeScript server module check (`SKIP_SERVER_LISTEN=true node -e "import('./server.ts')..."`): Exited `0` cleanly (`NODE_NATIVE_TS_OK`).
