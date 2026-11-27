# Security Summary

**Reviewed Files**: 14
**Issues Resolved**: 6

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Ephemeral JSON Persistence | `server/store.ts` & `server.ts` | 880 / 741 | User accounts, sessions, shipments, invoices, pickups, addresses, tickets, and audit logs relied on local `data/loadbaze_store.json`, which does not persist across serverless invocations on Vercel. | High | Fixed | Migrated all auth, role lookup, revocation, login throttling, password reset, shipments, invoices, pickups, addresses, tickets, facilities, manifests, and audit logs to Supabase PostgreSQL via `server/repo.ts`, `server/trackingRepo.ts`, `server/payments.ts`, and `server/notifications.ts`, while preventing local JSON disk reads/writes when Supabase or production mode is active. |
| Non-Atomic Super Admin Bootstrap | `supabase/migrations/0005_production_auth_and_persistence.sql` & `server/repo.ts` | 91 / 466 | Concurrent requests to `POST /api/auth/claim-admin` could race before `adminClaimed` was committed. | High | Fixed | Added `public.acquire_super_admin_bootstrap` and `public.release_super_admin_bootstrap` PostgreSQL functions using `SELECT ... FOR UPDATE` row locking on `public.app_bootstrap_state` restricted to `service_role`, guaranteeing at most one claim even under concurrent load. |
| Persistent Session Revocation & Lockout | `server/security.ts` & `server/repo.ts` | 241 / 235 | Revoked tokens and brute-force login counters lived only in process memory when Supabase was active. | Medium | Fixed | Wired async Supabase persistence hooks into `auth_revoked_tokens` and `login_attempts` so logouts and account lockouts enforce consistently across serverless instances. |
| Stale Role Claims After Demotion or Deactivation | `server/security.ts` & `server/repo.ts` | 245 / 277 | Active signed JWTs could retain previous role claims until expiration if a staff member was demoted or deactivated. | High | Fixed | Added `liveUserResolver` inside `requireAuth` to verify live `staff.role` / `staff.active` or `customers` status in Supabase on every authenticated request. |
| Production DB Guard Ordering | `server.ts` | 1838 | Protected endpoints ran token verification before checking `requirePersistenceAvailable`, returning `401` instead of failing closed with `503` when production DB credentials were absent. | Low | Fixed | Ordered `requirePersistenceAvailable` ahead of `requireAuth` on database-backed routes so missing production configuration fails closed cleanly with HTTP `503` (`DB_UNAVAILABLE`). |
| Serverless Entrypoint & Routing | `api/index.ts` & `vercel.json` | 1 / 1 | Express server lacked a serverless entrypoint and Vercel rewrite rules, and top-level `vite` import risked loading dev bundler code in production serverless functions. | Medium | Fixed | Added `api/index.ts`, `vercel.json`, dynamic `import('vite')` in `startServer()`, and `VERCEL !== '1'` startup guards while exporting the Express `app`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Service-Role Credential Isolation | `server/supabase.ts` & `src/` | `SUPABASE_SERVICE_ROLE_KEY` and `ADMIN_BOOTSTRAP_PASSCODE` are read strictly in backend modules (`process.env`) and never embedded or accessed in client-side source files or compiled frontend assets. |
| Public Registration Privilege Prevention | `server.ts` & `server/repo.ts` | `POST /api/auth/register` ignores any client-supplied role fields and always creates a least-privilege `'customer'` account in Supabase Auth and `public.customers`. |
| Payment Integrity & Webhook Verification | `server/payments.ts` | Legacy direct payment route returns `410`; checkout requires Stripe server keys (`503` if absent); webhook fulfillment verifies HMAC-SHA256 signatures, amount/currency matching, and `payment_webhook_events` deduplication in Supabase. |
| Field Courier Least-Privilege Scoping | `server.ts` & `server/trackingRepo.ts` | `delivery_driver` and `collection_courier` actors are verified against their assigned shipments or pickups in Supabase (`403` otherwise), and `internalNotes` are stripped from public and customer responses. |

---

## PoC Verification

### Concurrent Super Admin Bootstrap Race & Duplicate Claim Denial

#### Summary
| Field | Value |
|---|---|
| Issue Type | Race Condition / Unauthorized Privilege Initialization |
| Impact | High |
| Affected File | `supabase/migrations/0005_production_auth_and_persistence.sql:91`, `server/repo.ts:466` |
| Test Scenario | Fire 3 simultaneous `POST /api/auth/claim-admin` requests with valid `ADMIN_BOOTSTRAP_PASSCODE` against a fresh workspace. |

#### How It Was Fixed
`claimSuperAdminRepo()` executes `acquire_super_admin_bootstrap` inside PostgreSQL, locking the singleton row in `public.app_bootstrap_state` via `FOR UPDATE`, verifying `admin_claimed = FALSE` and zero existing `super_admin` rows, and atomically marking `admin_claimed = TRUE` before creating the `auth.users` and `public.staff` records.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | 3 concurrent `POST /api/auth/claim-admin` requests enter `server.ts:436` | Secrets verified in constant time |
| 2 | Each calls `acquire_super_admin_bootstrap` (`server/repo.ts:466`) | Row lock serializes execution |
| 3 | First acquires `admin_claimed = TRUE`; next two see `admin_claimed = TRUE` | First returns `201` (`super_admin`), next two return `403` |

#### Conclusion
**Fix Verified** - Concurrent and repeat Super Admin bootstrap attempts are serialized atomically so at most one administrator can ever be claimed.

---

### Live Staff Deactivation Blocking Previously Issued JWT

#### Summary
| Field | Value |
|---|---|
| Issue Type | Stale Session Permissions After Account Deactivation |
| Impact | High |
| Affected File | `server/security.ts:245`, `server/repo.ts:277` |
| Test Scenario | Authenticate a `warehouse_staff` account, call `PATCH /api/admin/users/:id/role` with `{ active: false }` as `super_admin`, then replay the staff user's previously valid Bearer token against `GET /api/admin/overview`. |

#### How It Was Fixed
`requireAuth` invokes `liveUserResolver(payload.sub)` on every protected API call, querying `public.staff` (`active`, `role`) or `public.customers` in Supabase PostgreSQL and rejecting inactive or deleted accounts with `401`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Staff Bearer token enters `requireAuth` (`server/security.ts:229`) | Signature and revocation check pass |
| 2 | `liveUserResolver` queries `staff.active` (`server/repo.ts:280`) | Sees `active: false` |
| 3 | Auth guard aborts request (`server/security.ts:248-250`) | **401 Unauthorized** returned immediately |

#### Conclusion
**Fix Verified** - Deactivated or demoted staff accounts lose protected API access on their very next request regardless of remaining token lifetime.

---

### Automated Verification Summary
- `npm test` (`tsx --test tests/*.test.ts`): **17/17 tests passed** (`tests/manual-tracking.test.ts`, `tests/production-readiness.test.ts`, and `tests/supabase-auth-persistence.test.ts` verifying Supabase Auth/PostgreSQL persistence with zero writes to `data/loadbaze_store.json`, concurrent bootstrap locking, brute-force lockout, token revocation, live RBAC deactivation, and secret isolation).
- `npm run lint` (`tsc --noEmit`): Passed with zero errors.
- `npm run build` (`compile_applet`): Succeeded cleanly.
- Node 22 native TypeScript ESM entrypoint check (`server.ts` & `api/index.ts`): Passed (`NODE22_IMPORT_OK`, `VERCEL_API_IMPORT_OK`).
