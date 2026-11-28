import crypto from 'node:crypto';
import net from 'node:net';
import type {
  AuditLogRecord,
  CargoManifestRecord,
  ComplianceRule,
  FacilityRecord,
  FacilityTransferRecord,
  InvoiceRecord,
  NotificationRecord,
  PickupRequestRecord,
  PublicUserProfile,
  SavedAddressRecord,
  ServiceRateConfig,
  ShipmentRecord,
  SupportTicketRecord,
  UserRole,
  ZoneMultiplierConfig,
} from '../src/types/logistics.ts';
import { SERVER_BRAND } from './brand.ts';
import {
  areLocalHmacSessionsAllowed,
  configureLiveUserResolver,
  configureLoginThrottleStore,
  configureTokenRevocationStore,
  generateOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  isStaffRole,
  signAuthToken,
  verifyPassword,
} from './security.ts';
import { store, type StoredUser } from './store.ts';
import {
  getSupabaseAdminClient,
  isSupabaseConfigured,
  verifySupabasePassword,
} from './supabase.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sanitizePgInet(rawIp: string | undefined): string | null {
  if (!rawIp) return null;
  const first = rawIp.split(',')[0].trim();
  const normalized = first.startsWith('::ffff:') ? first.slice(7) : first;
  return net.isIP(normalized) > 0 ? normalized : null;
}

function mapCustomerRowToProfile(row: Record<string, unknown>): PublicUserProfile & { passwordChangeRequired?: boolean } {
  return {
    id: String(row.id),
    email: String(row.email).toLowerCase(),
    fullName: String(row.full_name || row.email),
    role: 'customer',
    accountType: row.account_type === 'business' ? 'business' : 'individual',
    companyName: row.company_name ? String(row.company_name) : undefined,
    phone: row.phone ? String(row.phone) : undefined,
    country: row.country ? String(row.country).trim() : 'DE',
    negotiatedDiscountPct: Number(row.negotiated_discount_pct ?? 0),
    emailVerified: Boolean(row.email_verified),
    passwordChangeRequired: Boolean(row.password_change_required),
    notificationPrefs: (row.notification_prefs as PublicUserProfile['notificationPrefs']) || {
      email: true,
      sms: false,
      inApp: true,
    },
    deliveryPreferences: (row.delivery_preferences as PublicUserProfile['deliveryPreferences']) || {
      signatureRequired: true,
      safeDropAllowed: false,
      preferredWindow: '09:00 – 13:00 Local',
      deliveryInstructions: '',
    },
    apiReadyKeyPrefix: row.api_key_prefix ? String(row.api_key_prefix) : undefined,
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

function mapStaffRowToProfile(row: Record<string, unknown>): PublicUserProfile & { active: boolean; passwordChangeRequired?: boolean } {
  return {
    id: String(row.id),
    email: String(row.email).toLowerCase(),
    fullName: String(row.full_name || row.email),
    role: store.getSafeRole(String(row.role || 'warehouse_staff')),
    accountType: 'business',
    companyName: `${SERVER_BRAND.companyName} Courier Operations`,
    phone: row.phone ? String(row.phone) : undefined,
    country: row.country ? String(row.country).trim() : 'NL',
    assignedFacilityCode: row.assigned_facility_code ? String(row.assigned_facility_code) : undefined,
    negotiatedDiscountPct: 0,
    emailVerified: true,
    notificationPrefs: { email: true, sms: false, inApp: true },
    active: row.active !== false,
    passwordChangeRequired: Boolean(row.password_change_required),
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

function mapInvoiceRow(row: Record<string, unknown>, shipmentMeta?: { trackingNumber?: string; customerName?: string; customerEmail?: string }): InvoiceRecord {
  return {
    id: String(row.id),
    invoiceNumber: String(row.invoice_number),
    shipmentId: String(row.shipment_id),
    trackingNumber: String(row.tracking_number || shipmentMeta?.trackingNumber || ''),
    customerId: String(row.customer_id),
    customerName: String(row.customer_name || shipmentMeta?.customerName || 'NINECARGO Customer'),
    customerEmail: String(row.customer_email || shipmentMeta?.customerEmail || ''),
    amountUsd: Number(row.amount_usd),
    currency: row.currency ? String(row.currency).trim() : 'USD',
    breakdown: (row.breakdown as InvoiceRecord['breakdown']) || {
      baseFreightUsd: 0,
      fuelSurchargeUsd: 0,
      customsBrokerageUsd: 0,
      insuranceUsd: 0,
      discountUsd: 0,
    },
    status: (row.status as InvoiceRecord['status']) || 'unpaid',
    paymentMode: String(row.payment_mode || 'Pending Checkout'),
    checkoutSessionId: row.checkout_session_id ? String(row.checkout_session_id) : undefined,
    paymentId: row.payment_id ? String(row.payment_id) : undefined,
    issuedAt: String(row.issued_at || new Date().toISOString()),
    paidAt: row.paid_at ? String(row.paid_at) : undefined,
  };
}

function mapPickupRow(row: Record<string, unknown>): PickupRequestRecord {
  return {
    id: String(row.id),
    pickupCode: String(row.pickup_code),
    customerId: String(row.customer_id),
    shipmentId: row.shipment_id ? String(row.shipment_id) : undefined,
    trackingNumber: row.tracking_number ? String(row.tracking_number) : undefined,
    companyOrName: String(row.company_or_name),
    address: String(row.address),
    city: String(row.city),
    country: String(row.country).trim(),
    pickupDate: String(row.pickup_date),
    timeWindow: String(row.time_window),
    packageCount: Number(row.package_count ?? 1),
    totalWeightKg: Number(row.total_weight_kg ?? 1),
    assignedCourierId: row.assigned_courier_id ? String(row.assigned_courier_id) : undefined,
    assignedCourierName: row.assigned_courier_name ? String(row.assigned_courier_name) : undefined,
    status: (row.status as PickupRequestRecord['status']) || 'scheduled',
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

function mapAddressRow(row: Record<string, unknown>): SavedAddressRecord {
  return {
    id: String(row.id),
    customerId: String(row.customer_id),
    label: String(row.label),
    kind: row.kind === 'origin' ? 'origin' : 'recipient',
    contactName: String(row.contact_name),
    company: row.company ? String(row.company) : undefined,
    street: String(row.street),
    city: String(row.city),
    postalCode: row.postal_code ? String(row.postal_code) : '',
    country: String(row.country).trim(),
    phone: row.phone ? String(row.phone) : '',
    email: row.email ? String(row.email) : '',
    isDefault: Boolean(row.is_default),
  };
}

function mapTicketRow(row: Record<string, unknown>, customerEmailFallback = ''): SupportTicketRecord {
  return {
    id: String(row.id),
    ticketCode: String(row.ticket_code),
    customerId: String(row.customer_id),
    customerEmail: customerEmailFallback,
    type: (row.type as SupportTicketRecord['type']) || 'support',
    trackingNumber: row.tracking_number ? String(row.tracking_number) : undefined,
    subject: String(row.subject),
    message: String(row.message),
    priority: (row.priority as SupportTicketRecord['priority']) || 'normal',
    status: (row.status as SupportTicketRecord['status']) || 'open',
    createdAt: String(row.created_at || new Date().toISOString()),
    responses: Array.isArray(row.responses) ? (row.responses as SupportTicketRecord['responses']) : [],
  };
}

function mapAuditRow(row: Record<string, unknown>): AuditLogRecord {
  return {
    id: String(row.id),
    actorId: row.actor_id ? String(row.actor_id) : 'system',
    actorEmail: String(row.actor_email),
    actorRole: String(row.actor_role) as AuditLogRecord['actorRole'],
    action: String(row.action),
    target: String(row.target),
    details: String(row.details),
    ip: row.ip ? String(row.ip) : 'unknown',
    timestamp: String(row.created_at || new Date().toISOString()),
  };
}

function mapManifestRow(row: Record<string, unknown>): CargoManifestRecord {
  return {
    id: String(row.id),
    manifestCode: String(row.manifest_code),
    transportMode: (row.transport_mode as CargoManifestRecord['transportMode']) || 'air_cargo',
    carrierPartner: String(row.carrier_partner),
    vesselOrFlightRef: String(row.vessel_or_flight_ref),
    originFacilityCode: String(row.origin_facility_code),
    destinationFacilityCode: String(row.destination_facility_code),
    departureAt: String(row.departure_at),
    estimatedArrivalAt: String(row.estimated_arrival_at),
    trackingNumbers: Array.isArray(row.tracking_numbers) ? (row.tracking_numbers as string[]) : [],
    status: (row.status as CargoManifestRecord['status']) || 'staged',
    createdById: row.created_by_id ? String(row.created_by_id) : 'system',
    createdByName: String(row.created_by_name),
    notes: row.notes ? String(row.notes) : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapTransferRow(row: Record<string, unknown>): FacilityTransferRecord {
  return {
    id: String(row.id),
    shipmentId: String(row.shipment_id),
    trackingNumber: String(row.tracking_number),
    actionType: (row.action_type as FacilityTransferRecord['actionType']) || 'intake',
    fromFacilityCode: row.from_facility_code ? String(row.from_facility_code) : '',
    toFacilityCode: String(row.to_facility_code),
    performedById: row.performed_by_id ? String(row.performed_by_id) : 'system',
    performedByName: String(row.performed_by_name),
    notes: String(row.notes || ''),
    timestamp: String(row.occurred_at),
  };
}

export async function ensureServicesSuperAdminUser(): Promise<void> {
  const email = 'services@ninecargo.com';
  const temporaryPassword = 'Rune1104.';
  const client = getSupabaseAdminClient();
  const nowIso = new Date().toISOString();

  if (client) {
    try {
      const { data: existingStaff } = await client
        .from('staff')
        .select('*')
        .eq('email', email)
        .maybeSingle();

      if (existingStaff) {
        if (existingStaff.role !== 'super_admin' || existingStaff.active === false || existingStaff.account_status !== 'active') {
          await client.from('staff').update({
            role: 'super_admin',
            active: true,
            account_status: 'active',
          }).eq('email', email);
        }
        return;
      }

      const { data: createdAuth, error: authErr } = await client.auth.admin.createUser({
        email,
        password: temporaryPassword,
        email_confirm: true,
        user_metadata: {
          full_name: 'NINECARGO System Super Admin',
          role: 'super_admin',
          password_change_required: true,
        },
      });

      let userId = createdAuth?.user?.id;
      if (authErr && (authErr.message.toLowerCase().includes('already') || authErr.message.toLowerCase().includes('exists'))) {
        const { data: listData } = await client.auth.admin.listUsers();
        const found = listData?.users?.find((u) => u.email?.toLowerCase() === email);
        if (found) userId = found.id;
      }

      if (userId) {
        await client.from('staff').upsert({
          id: userId,
          email,
          full_name: 'NINECARGO System Super Admin',
          role: 'super_admin',
          assigned_facility_code: 'AMS-IDC-01',
          active: true,
          account_status: 'active',
          password_change_required: true,
          country: 'NL',
          created_at: nowIso,
          updated_at: nowIso,
        }, { onConflict: 'email' });
      }
    } catch (err) {
      console.error('[BOOTSTRAP] Failed to ensure services@ninecargo.com super admin:', err);
    }
  } else {
    const s = store.getState();
    const existing = s.users.find((u) => u.email === email);
    if (!existing) {
      s.users.push({
        id: crypto.randomUUID(),
        email,
        passwordHash: hashPassword(temporaryPassword),
        fullName: 'NINECARGO System Super Admin',
        role: 'super_admin',
        accountType: 'business',
        companyName: 'NINECARGO Courier HQ',
        country: 'NL',
        assignedFacilityCode: 'AMS-IDC-01',
        negotiatedDiscountPct: 0,
        emailVerified: true,
        passwordChangeRequired: true,
        notificationPrefs: { email: true, sms: false, inApp: true },
        createdAt: nowIso,
      });
      store.save();
    }
  }
}

// ============================================================================
// SECURITY PERSISTENCE HOOKS (REVOCATION, LIVE RBAC, BRUTE-FORCE LOCKOUT)
// ============================================================================

export function initSecurityPersistenceHooks(): void {
  configureTokenRevocationStore({
    isRevoked: async (jti: string) => {
      const client = getSupabaseAdminClient();
      if (client) {
        const { data, error } = await client
          .from('auth_revoked_tokens')
          .select('jti, expires_at')
          .eq('jti', jti)
          .maybeSingle();
        if (!error && data && new Date(String(data.expires_at)).getTime() > Date.now()) {
          return true;
        }
        if (!error && !data) return false;
      }
      const s = store.getState();
      const now = Date.now();
      return s.revokedTokens.some((t) => t.jti === jti && new Date(t.expiresAt).getTime() > now);
    },
    markRevoked: async (jti: string, expiresAtIso: string, userId?: string) => {
      const client = getSupabaseAdminClient();
      if (client) {
        await client.from('auth_revoked_tokens').upsert(
          {
            jti,
            user_id: userId || 'session',
            revoked_at: new Date().toISOString(),
            expires_at: expiresAtIso,
          },
          { onConflict: 'jti' }
        );
        return;
      }
      const s = store.getState();
      const now = Date.now();
      s.revokedTokens = s.revokedTokens.filter((t) => new Date(t.expiresAt).getTime() > now);
      if (!s.revokedTokens.some((t) => t.jti === jti)) {
        s.revokedTokens.push({ jti, expiresAt: expiresAtIso });
      }
      store.save();
    },
  });

  configureLiveUserResolver(async (userId: string) => {
    const client = getSupabaseAdminClient();
    if (client) {
      const { data: staffRow, error: staffErr } = await client
        .from('staff')
        .select('*')
        .eq('id', userId)
        .maybeSingle();
      if (staffErr) throw new Error(staffErr.message);
      if (staffRow) {
        const accountStatus =
          typeof staffRow.account_status === 'string'
            ? (staffRow.account_status as 'active' | 'suspended' | 'deactivated')
            : 'active';
        return {
          id: String(staffRow.id),
          email: String(staffRow.email).toLowerCase(),
          role: store.getSafeRole(String(staffRow.role)),
          active: staffRow.active !== false && accountStatus === 'active',
          accountStatus,
        };
      }

      const { data: custRow, error: custErr } = await client
        .from('customers')
        .select('*')
        .eq('id', userId)
        .maybeSingle();
      if (custErr) throw new Error(custErr.message);
      if (custRow) {
        const accountStatus =
          typeof custRow.account_status === 'string'
            ? (custRow.account_status as 'active' | 'suspended' | 'deactivated')
            : 'active';
        return {
          id: String(custRow.id),
          email: String(custRow.email).toLowerCase(),
          role: 'customer',
          active: custRow.active !== false && accountStatus === 'active',
          accountStatus,
        };
      }
      return null;
    }

    const localUser = store.getState().users.find((u) => u.id === userId);
    if (!localUser) return null;
    return {
      id: localUser.id,
      email: localUser.email,
      role: localUser.role,
      active: true,
    };
  });

  configureLoginThrottleStore({
    check: async (key: string) => {
      const client = getSupabaseAdminClient();
      if (!client) return null;
      const { data, error } = await client
        .from('login_attempts')
        .select('failure_count, first_attempt_at, locked_until')
        .eq('throttle_key', key)
        .maybeSingle();
      if (error || !data) return { allowed: true };
      const now = Date.now();
      if (data.locked_until && new Date(String(data.locked_until)).getTime() > now) {
        return {
          allowed: false,
          retryAfterSec: Math.ceil((new Date(String(data.locked_until)).getTime() - now) / 1000),
        };
      }
      return { allowed: true };
    },
    recordFailure: async (key: string, maxFailures: number, windowMs: number, lockoutMs: number) => {
      const client = getSupabaseAdminClient();
      if (!client) return;
      const now = Date.now();
      const { data: existing } = await client
        .from('login_attempts')
        .select('failure_count, first_attempt_at, locked_until')
        .eq('throttle_key', key)
        .maybeSingle();

      if (!existing || now - new Date(String(existing.first_attempt_at)).getTime() > windowMs) {
        await client.from('login_attempts').upsert(
          {
            throttle_key: key,
            failure_count: 1,
            first_attempt_at: new Date(now).toISOString(),
            locked_until: null,
          },
          { onConflict: 'throttle_key' }
        );
        return;
      }

      const nextCount = Number(existing.failure_count || 0) + 1;
      await client
        .from('login_attempts')
        .update({
          failure_count: nextCount,
          locked_until: nextCount >= maxFailures ? new Date(now + lockoutMs).toISOString() : null,
        })
        .eq('throttle_key', key);
    },
    clear: async (key: string) => {
      const client = getSupabaseAdminClient();
      if (!client) return;
      await client.from('login_attempts').delete().eq('throttle_key', key);
    },
  });
}

// ============================================================================
// AUTHENTICATION, BOOTSTRAP & USER MANAGEMENT
// ============================================================================

async function issueSessionToken(params: {
  userId: string;
  email: string;
  role: UserRole;
  password?: string;
}): Promise<{ ok: boolean; token?: string; error?: string }> {
  if (areLocalHmacSessionsAllowed()) {
    return {
      ok: true,
      token: signAuthToken({ sub: params.userId, email: params.email, role: params.role }),
    };
  }
  if (!params.password) {
    return {
      ok: false,
      error: 'Supabase Auth password grant is required to issue a verified production session.',
    };
  }
  const authRes = await verifySupabasePassword(params.email, params.password);
  if (authRes.ok && authRes.accessToken) {
    return { ok: true, token: authRes.accessToken };
  }
  return {
    ok: false,
    error: authRes.error || 'Unable to mint verified Supabase Auth session token.',
  };
}

export async function getAdminBootstrapStatus(): Promise<{
  adminClaimed: boolean;
  envPasscodeActive: boolean;
  bootstrapConfigured: boolean;
  demoAccountsEnabled: boolean;
}> {
  const isProdOrVercel = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
  const envPasscode = process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim();
  const envPasscodeActive = Boolean(envPasscode);
  const demoAccountsEnabled =
    !isProdOrVercel && process.env.ENABLE_DEMO_ACCOUNTS === 'true';

  const client = getSupabaseAdminClient();
  if (client) {
    const { data: stateRow } = await client
      .from('app_bootstrap_state')
      .select('admin_claimed')
      .eq('id', 'singleton')
      .maybeSingle();

    const { count: superAdminCount } = await client
      .from('staff')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'super_admin');

    const adminClaimed = Boolean(stateRow?.admin_claimed) || (superAdminCount ?? 0) > 0;
    return {
      adminClaimed,
      envPasscodeActive,
      bootstrapConfigured: isProdOrVercel ? Boolean(envPasscode && envPasscode.length >= 12) : envPasscodeActive,
      demoAccountsEnabled,
    };
  }

  return {
    adminClaimed: store.hasAdminClaimed(),
    envPasscodeActive,
    bootstrapConfigured: store.isBootstrapConfigured(),
    demoAccountsEnabled,
  };
}

export async function claimSuperAdminRepo(params: {
  email: string;
  fullName: string;
  password: string;
  passcode: string;
}): Promise<{ ok: boolean; statusCode: number; error?: string; token?: string; user?: PublicUserProfile }> {
  const secretCheck = store.verifyBootstrapSecret(params.passcode);
  if (!secretCheck.ok) {
    return { ok: false, statusCode: 403, error: secretCheck.error };
  }

  if (params.password.length < 10) {
    return {
      ok: false,
      statusCode: 400,
      error: 'Administrator password must be at least 10 characters.',
    };
  }

  const client = getSupabaseAdminClient();
  if (client) {
    // 1. Acquire PostgreSQL atomic bootstrap lock (prevents concurrent double-claim races)
    const { data: lockRes, error: lockErr } = await client.rpc('acquire_super_admin_bootstrap', {
      p_email: params.email,
    });
    if (lockErr) {
      return {
        ok: false,
        statusCode: 500,
        error: `Bootstrap lock failed: ${lockErr.message}`,
      };
    }

    const lockOutcome = (lockRes || {}) as { ok?: boolean; status_code?: number; error?: string };
    if (!lockOutcome.ok) {
      return {
        ok: false,
        statusCode: lockOutcome.status_code || 403,
        error: lockOutcome.error || 'Super Admin access has already been claimed.',
      };
    }

    let createdAuthUserId = '';
    try {
      const { data: createdAuth, error: authErr } = await client.auth.admin.createUser({
        email: params.email,
        password: params.password,
        email_confirm: true,
        user_metadata: {
          full_name: params.fullName,
          role: 'super_admin',
        },
      });

      if (authErr || !createdAuth?.user) {
        await client.rpc('release_super_admin_bootstrap', { p_email: params.email });
        const msg = authErr?.message || 'Unable to provision Super Admin auth account.';
        const isConflict = msg.toLowerCase().includes('already') || msg.toLowerCase().includes('exists');
        return {
          ok: false,
          statusCode: isConflict ? 409 : 400,
          error: msg,
        };
      }

      createdAuthUserId = createdAuth.user.id;
      const nowIso = new Date().toISOString();

      const { data: staffRow, error: staffErr } = await client
        .from('staff')
        .insert({
          id: createdAuthUserId,
          email: params.email,
          full_name: params.fullName,
          role: 'super_admin',
          assigned_facility_code: 'AMS-IDC-01',
          active: true,
          account_status: 'active',
          country: 'NL',
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select('*')
        .single();

      if (staffErr || !staffRow) {
        await client.auth.admin.deleteUser(createdAuthUserId).catch(() => {});
        await client.rpc('release_super_admin_bootstrap', { p_email: params.email });
        return {
          ok: false,
          statusCode: 500,
          error: `Failed to create Super Admin staff profile: ${staffErr?.message || 'Unknown error'}`,
        };
      }

      const publicUser = mapStaffRowToProfile(staffRow as Record<string, unknown>);
      const sessionRes = await issueSessionToken({
        userId: publicUser.id,
        email: publicUser.email,
        role: 'super_admin',
        password: params.password,
      });
      if (!sessionRes.ok || !sessionRes.token) {
        await client.from('staff').delete().eq('id', createdAuthUserId);
        await client.auth.admin.deleteUser(createdAuthUserId).catch(() => {});
        await client.rpc('release_super_admin_bootstrap', { p_email: params.email });
        return {
          ok: false,
          statusCode: 503,
          error: sessionRes.error || 'Failed to issue Supabase Auth session for Super Admin.',
        };
      }

      return { ok: true, statusCode: 201, token: sessionRes.token, user: publicUser };
    } catch (err: unknown) {
      if (createdAuthUserId) {
        await client.auth.admin.deleteUser(createdAuthUserId).catch(() => {});
      }
      try {
        await client.rpc('release_super_admin_bootstrap', { p_email: params.email });
      } catch {
        // ignore rollback cleanup errors
      }
      return {
        ok: false,
        statusCode: 500,
        error: err instanceof Error ? err.message : 'Super Admin bootstrap failed.',
      };
    }
  }

  // Local non-production fallback store
  if (!store.tryAcquireLocalBootstrapLock()) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Super Admin access has already been claimed. Please sign in normally.',
    };
  }
  try {
    const s = store.getState();
    if (s.users.some((u) => u.email === params.email)) {
      return {
        ok: false,
        statusCode: 409,
        error: 'An account with this email already exists. Bootstrap requires a dedicated new administrator email.',
      };
    }

    const user: StoredUser = {
      id: crypto.randomUUID(),
      email: params.email,
      passwordHash: hashPassword(params.password),
      fullName: params.fullName,
      role: 'super_admin',
      accountType: 'business',
      companyName: `${SERVER_BRAND.companyName} Courier HQ`,
      country: 'NL',
      assignedFacilityCode: 'AMS-IDC-01',
      negotiatedDiscountPct: 0,
      emailVerified: true,
      notificationPrefs: { email: true, sms: false, inApp: true },
      createdAt: new Date().toISOString(),
    };
    s.users.push(user);
    s.adminClaimed = true;
    store.save();

    const token = signAuthToken({ sub: user.id, email: user.email, role: user.role });
    return { ok: true, statusCode: 201, token, user: store.toPublicUser(user) };
  } finally {
    store.releaseLocalBootstrapLock();
  }
}

export async function registerCustomerRepo(params: {
  email: string;
  fullName: string;
  password: string;
  accountType: 'individual' | 'business';
  companyName?: string;
  phone?: string;
  country: string;
}): Promise<{
  ok: boolean;
  statusCode: number;
  error?: string;
  token?: string;
  user?: PublicUserProfile;
  verificationCodePreview?: string;
}> {
  const nowIso = new Date().toISOString();
  const verificationRaw = generateOpaqueToken(24);
  const effectiveCompany =
    params.accountType === 'business'
      ? params.companyName || `${params.fullName} Logistics`
      : params.companyName;
  const negotiatedDiscountPct = params.accountType === 'business' ? 10 : 0;
  const apiReadyKeyPrefix =
    params.accountType === 'business' ? `nc_live_${crypto.randomBytes(4).toString('hex')}` : undefined;
  const notificationPrefs = { email: true, sms: false, inApp: true };
  const deliveryPreferences = {
    signatureRequired: true,
    safeDropAllowed: false,
    preferredWindow: '09:00 – 13:00 Local',
    deliveryInstructions: '',
  };

  const client = getSupabaseAdminClient();
  if (client) {
    const [{ data: existingCust }, { data: existingStaff }] = await Promise.all([
      client.from('customers').select('id').eq('email', params.email).maybeSingle(),
      client.from('staff').select('id').eq('email', params.email).maybeSingle(),
    ]);
    if (existingCust || existingStaff) {
      return { ok: false, statusCode: 409, error: 'An account with this email already exists.' };
    }

    const { data: authCreated, error: authErr } = await client.auth.admin.createUser({
      email: params.email,
      password: params.password,
      email_confirm: true,
      user_metadata: {
        full_name: params.fullName,
        account_type: params.accountType,
        // Public registration NEVER assigns elevated staff roles
        role: 'customer',
      },
    });

    if (authErr || !authCreated?.user) {
      const msg = authErr?.message || 'Unable to register customer account.';
      const isConflict = msg.toLowerCase().includes('already') || msg.toLowerCase().includes('exists');
      return { ok: false, statusCode: isConflict ? 409 : 400, error: msg };
    }

    const uid = authCreated.user.id;
    const { data: custRow, error: custErr } = await client
      .from('customers')
      .insert({
        id: uid,
        email: params.email,
        full_name: params.fullName,
        account_type: params.accountType,
        company_name: effectiveCompany || null,
        phone: params.phone || null,
        country: params.country,
        negotiated_discount_pct: negotiatedDiscountPct,
        notification_prefs: notificationPrefs,
        delivery_preferences: deliveryPreferences,
        api_key_prefix: apiReadyKeyPrefix || null,
        email_verified: false,
        active: true,
        account_status: 'active',
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select('*')
      .single();

    if (custErr || !custRow) {
      await client.auth.admin.deleteUser(uid).catch(() => {});
      return {
        ok: false,
        statusCode: 500,
        error: `Failed to save customer profile: ${custErr?.message || 'Unknown error'}`,
      };
    }

    await client.from('email_verification_tokens').insert({
      id: crypto.randomUUID(),
      user_id: uid,
      email: params.email,
      token_hash: hashOpaqueToken(verificationRaw),
      expires_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
      created_at: nowIso,
    });

    const publicUser = mapCustomerRowToProfile(custRow as Record<string, unknown>);
    const sessionRes = await issueSessionToken({
      userId: publicUser.id,
      email: publicUser.email,
      role: 'customer',
      password: params.password,
    });
    if (!sessionRes.ok || !sessionRes.token) {
      await client.from('customers').delete().eq('id', uid);
      await client.auth.admin.deleteUser(uid).catch(() => {});
      return {
        ok: false,
        statusCode: 503,
        error: sessionRes.error || 'Failed to issue Supabase Auth session.',
      };
    }

    return {
      ok: true,
      statusCode: 201,
      token: sessionRes.token,
      user: publicUser,
      verificationCodePreview: verificationRaw.slice(0, 12),
    };
  }

  // Local non-production fallback
  const s = store.getState();
  if (s.users.some((u) => u.email === params.email)) {
    return { ok: false, statusCode: 409, error: 'An account with this email already exists.' };
  }

  const newUser: StoredUser = {
    id: crypto.randomUUID(),
    email: params.email,
    passwordHash: hashPassword(params.password),
    fullName: params.fullName,
    role: 'customer', // Strictly forced to customer on public registration
    accountType: params.accountType,
    companyName: effectiveCompany,
    phone: params.phone,
    country: params.country,
    negotiatedDiscountPct,
    emailVerified: false,
    notificationPrefs,
    deliveryPreferences,
    apiReadyKeyPrefix,
    createdAt: nowIso,
  };

  s.emailVerificationTokens.push({
    id: crypto.randomUUID(),
    userId: newUser.id,
    email: newUser.email,
    tokenHash: hashOpaqueToken(verificationRaw),
    expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(),
    createdAt: nowIso,
  });
  s.users.push(newUser);
  store.save();

  const token = signAuthToken({ sub: newUser.id, email: newUser.email, role: 'customer' });
  return {
    ok: true,
    statusCode: 201,
    token,
    user: store.toPublicUser(newUser),
    verificationCodePreview: verificationRaw.slice(0, 12),
  };
}

export async function authenticateUserRepo(params: {
  email: string;
  password: string;
}): Promise<{
  ok: boolean;
  statusCode: number;
  error?: string;
  token?: string;
  user?: PublicUserProfile;
}> {
  const client = getSupabaseAdminClient();
  if (client) {
    const authCheck = await verifySupabasePassword(params.email, params.password);
    if (!authCheck.ok || !authCheck.userId) {
      return { ok: false, statusCode: 401, error: 'Invalid email or password.' };
    }

    const { data: staffRow } = await client
      .from('staff')
      .select('*')
      .eq('id', authCheck.userId)
      .maybeSingle();

    if (staffRow) {
      const accountStatus = typeof staffRow.account_status === 'string' ? staffRow.account_status : 'active';
      if (staffRow.active === false || accountStatus !== 'active') {
        return { ok: false, statusCode: 403, error: 'This staff account has been deactivated.' };
      }
      const user = mapStaffRowToProfile(staffRow as Record<string, unknown>);
      return { ok: true, statusCode: 200, token: authCheck.accessToken!, user };
    }

    const { data: custRow } = await client
      .from('customers')
      .select('*')
      .eq('id', authCheck.userId)
      .maybeSingle();

    if (!custRow) {
      return { ok: false, statusCode: 404, error: 'Account profile not found.' };
    }
    const custAccountStatus = typeof custRow.account_status === 'string' ? custRow.account_status : 'active';
    if (custRow.active === false || custAccountStatus !== 'active') {
      return { ok: false, statusCode: 403, error: 'This customer account has been suspended or deactivated.' };
    }
    const user = mapCustomerRowToProfile(custRow as Record<string, unknown>);
    return { ok: true, statusCode: 200, token: authCheck.accessToken!, user };
  }

  if (!areLocalHmacSessionsAllowed()) {
    return {
      ok: false,
      statusCode: 503,
      error: 'Supabase Auth must be configured to sign in in production.',
    };
  }

  const user = store.getState().users.find((u) => u.email === params.email);
  if (!user || !verifyPassword(params.password, user.passwordHash)) {
    return { ok: false, statusCode: 401, error: 'Invalid email or password.' };
  }

  const token = signAuthToken({ sub: user.id, email: user.email, role: user.role });
  return { ok: true, statusCode: 200, token, user: store.toPublicUser(user) };
}

export async function getUserByIdRepo(userId: string): Promise<PublicUserProfile | null> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data: staffRow } = await client
      .from('staff')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    if (staffRow) {
      const accountStatus = typeof staffRow.account_status === 'string' ? staffRow.account_status : 'active';
      if (staffRow.active === false || accountStatus !== 'active') return null;
      return mapStaffRowToProfile(staffRow as Record<string, unknown>);
    }

    const { data: custRow } = await client
      .from('customers')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    if (custRow) {
      const accountStatus = typeof custRow.account_status === 'string' ? custRow.account_status : 'active';
      if (custRow.active === false || accountStatus !== 'active') return null;
      return mapCustomerRowToProfile(custRow as Record<string, unknown>);
    }
    return null;
  }

  const localUser = store.getState().users.find((u) => u.id === userId);
  return localUser ? store.toPublicUser(localUser) : null;
}

export async function getUserByEmailRepo(email: string): Promise<PublicUserProfile | null> {
  const cleanEmail = email.trim().toLowerCase();
  const client = getSupabaseAdminClient();
  if (client) {
    const { data: staffRow } = await client
      .from('staff')
      .select('*')
      .eq('email', cleanEmail)
      .maybeSingle();
    if (staffRow) return mapStaffRowToProfile(staffRow as Record<string, unknown>);

    const { data: custRow } = await client
      .from('customers')
      .select('*')
      .eq('email', cleanEmail)
      .maybeSingle();
    if (custRow) return mapCustomerRowToProfile(custRow as Record<string, unknown>);
    return null;
  }

  const localUser = store.getState().users.find((u) => u.email === cleanEmail);
  return localUser ? store.toPublicUser(localUser) : null;
}

export async function ensureCustomerRecordForUser(user: PublicUserProfile): Promise<void> {
  const client = getSupabaseAdminClient();
  if (!client || !UUID_REGEX.test(user.id)) return;
  const { data: existing } = await client
    .from('customers')
    .select('id')
    .eq('id', user.id)
    .maybeSingle();
  if (existing) return;

  const { error } = await client.from('customers').insert({
    id: user.id,
    email: user.email,
    full_name: user.fullName,
    account_type: 'business',
    company_name: user.companyName || `${SERVER_BRAND.companyName} Operations`,
    phone: user.phone || null,
    country: user.country || 'NL',
    negotiated_discount_pct: user.negotiatedDiscountPct ?? 0,
    notification_prefs: user.notificationPrefs || { email: true, sms: false, inApp: true },
    delivery_preferences: user.deliveryPreferences || {
      signatureRequired: true,
      safeDropAllowed: false,
      preferredWindow: '09:00 – 13:00 Local',
      deliveryInstructions: '',
    },
    email_verified: true,
    active: true,
    account_status: 'active',
  });
  if (error && !String(error.message || '').toLowerCase().includes('duplicate')) {
    throw new Error(`Unable to ensure customer profile record: ${error.message}`);
  }
}

export async function updateUserProfileRepo(
  userId: string,
  updates: {
    fullName?: string;
    companyName?: string;
    phone?: string;
    country?: string;
    notificationPrefs?: PublicUserProfile['notificationPrefs'];
    deliveryPreferences?: PublicUserProfile['deliveryPreferences'];
  }
): Promise<PublicUserProfile | null> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data: staffRow } = await client.from('staff').select('*').eq('id', userId).maybeSingle();
    if (staffRow) {
      const patch: Record<string, unknown> = {};
      if (updates.fullName) patch.full_name = updates.fullName;
      if (updates.phone !== undefined) patch.phone = updates.phone;
      if (updates.country !== undefined) patch.country = updates.country;
      const { data: updated } = await client
        .from('staff')
        .update(patch)
        .eq('id', userId)
        .select('*')
        .single();
      return updated ? mapStaffRowToProfile(updated as Record<string, unknown>) : null;
    }

    const patch: Record<string, unknown> = {};
    if (updates.fullName) patch.full_name = updates.fullName;
    if (updates.companyName !== undefined) patch.company_name = updates.companyName;
    if (updates.phone !== undefined) patch.phone = updates.phone;
    if (updates.country !== undefined) patch.country = updates.country;
    if (updates.notificationPrefs) patch.notification_prefs = updates.notificationPrefs;
    if (updates.deliveryPreferences) patch.delivery_preferences = updates.deliveryPreferences;

    const { data: updatedCust } = await client
      .from('customers')
      .update(patch)
      .eq('id', userId)
      .select('*')
      .maybeSingle();
    return updatedCust ? mapCustomerRowToProfile(updatedCust as Record<string, unknown>) : null;
  }

  const s = store.getState();
  const user = s.users.find((u) => u.id === userId);
  if (!user) return null;
  if (updates.fullName) user.fullName = updates.fullName;
  if (updates.companyName !== undefined) user.companyName = updates.companyName;
  if (updates.phone !== undefined) user.phone = updates.phone;
  if (updates.country !== undefined) user.country = updates.country;
  if (updates.notificationPrefs) user.notificationPrefs = updates.notificationPrefs;
  if (updates.deliveryPreferences) user.deliveryPreferences = updates.deliveryPreferences;
  store.save();
  return store.toPublicUser(user);
}

export async function createPasswordResetRequestRepo(
  email: string
): Promise<{ user?: PublicUserProfile; rawToken?: string }> {
  const cleanEmail = email.trim().toLowerCase();
  const user = await getUserByEmailRepo(cleanEmail);
  if (!user) return {};

  const rawToken = generateOpaqueToken(24);
  const now = Date.now();
  const client = getSupabaseAdminClient();
  if (client) {
    await client.from('password_reset_tokens').insert({
      id: crypto.randomUUID(),
      user_id: user.id,
      email: user.email,
      token_hash: hashOpaqueToken(rawToken),
      expires_at: new Date(now + 60 * 60_000).toISOString(),
      created_at: new Date(now).toISOString(),
    });
    return { user, rawToken };
  }

  const s = store.getState();
  s.passwordResetTokens.push({
    id: crypto.randomUUID(),
    userId: user.id,
    email: user.email,
    tokenHash: hashOpaqueToken(rawToken),
    expiresAt: new Date(now + 60 * 60_000).toISOString(),
    createdAt: new Date(now).toISOString(),
  });
  store.save();
  return { user, rawToken };
}

export async function confirmPasswordResetRepo(
  rawToken: string,
  newPassword: string
): Promise<{ ok: boolean; statusCode: number; error?: string; user?: PublicUserProfile }> {
  const hashed = hashOpaqueToken(rawToken);
  const nowIso = new Date().toISOString();
  const client = getSupabaseAdminClient();

  if (client) {
    const { data: rec, error } = await client
      .from('password_reset_tokens')
      .select('*')
      .eq('token_hash', hashed)
      .is('used_at', null)
      .gt('expires_at', nowIso)
      .maybeSingle();

    if (error || !rec) {
      return { ok: false, statusCode: 400, error: 'Password reset token is invalid or expired.' };
    }

    const userId = String(rec.user_id);
    const { error: pwErr } = await client.auth.admin.updateUserById(userId, {
      password: newPassword,
    });
    if (pwErr) {
      return { ok: false, statusCode: 400, error: pwErr.message };
    }

    await client
      .from('password_reset_tokens')
      .update({ used_at: nowIso })
      .eq('id', String(rec.id));

    const user = await getUserByIdRepo(userId);
    return { ok: true, statusCode: 200, user: user || undefined };
  }

  const s = store.getState();
  const nowMs = Date.now();
  const rec = s.passwordResetTokens.find(
    (r) => r.tokenHash === hashed && !r.usedAt && new Date(r.expiresAt).getTime() > nowMs
  );
  if (!rec) {
    return { ok: false, statusCode: 400, error: 'Password reset token is invalid or expired.' };
  }
  const user = s.users.find((u) => u.id === rec.userId);
  if (!user) {
    return { ok: false, statusCode: 404, error: 'Account not found.' };
  }
  user.passwordHash = hashPassword(newPassword);
  rec.usedAt = nowIso;
  store.save();
  return { ok: true, statusCode: 200, user: store.toPublicUser(user) };
}

export async function listAllUsersRepo(): Promise<PublicUserProfile[]> {
  const client = getSupabaseAdminClient();
  if (client) {
    const [{ data: staffRows }, { data: custRows }] = await Promise.all([
      client.from('staff').select('*').order('created_at', { ascending: false }),
      client.from('customers').select('*').order('created_at', { ascending: false }),
    ]);

    const seen = new Set<string>();
    const combined: PublicUserProfile[] = [];
    for (const row of staffRows || []) {
      const profile = mapStaffRowToProfile(row as Record<string, unknown>);
      seen.add(profile.id);
      combined.push(profile);
    }
    for (const row of custRows || []) {
      const id = String(row.id);
      if (seen.has(id)) continue;
      combined.push(mapCustomerRowToProfile(row as Record<string, unknown>));
    }
    return combined;
  }

  return store.getState().users.map((u) => store.toPublicUser(u));
}

export async function createStaffUserRepo(params: {
  email: string;
  fullName: string;
  password: string;
  role: UserRole;
  assignedFacilityCode?: string;
}): Promise<{ ok: boolean; statusCode: number; error?: string; user?: PublicUserProfile }> {
  const nowIso = new Date().toISOString();
  const client = getSupabaseAdminClient();
  if (client) {
    const [{ data: existingStaff }, { data: existingCust }] = await Promise.all([
      client.from('staff').select('id').eq('email', params.email).maybeSingle(),
      client.from('customers').select('id').eq('email', params.email).maybeSingle(),
    ]);
    if (existingStaff || existingCust) {
      return { ok: false, statusCode: 409, error: 'An account with this email already exists.' };
    }

    const { data: authCreated, error: authErr } = await client.auth.admin.createUser({
      email: params.email,
      password: params.password,
      email_confirm: true,
      user_metadata: { full_name: params.fullName, role: params.role },
    });
    if (authErr || !authCreated?.user) {
      const msg = authErr?.message || 'Unable to provision staff user.';
      const isConflict = msg.toLowerCase().includes('already') || msg.toLowerCase().includes('exists');
      return { ok: false, statusCode: isConflict ? 409 : 400, error: msg };
    }

    const uid = authCreated.user.id;
    if (params.role === 'customer') {
      const { data: custRow, error: custErr } = await client
        .from('customers')
        .insert({
          id: uid,
          email: params.email,
          full_name: params.fullName,
          account_type: 'business',
          company_name: `${SERVER_BRAND.companyName} Partner Account`,
          country: 'NL',
          email_verified: true,
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select('*')
        .single();
      if (custErr || !custRow) {
        await client.auth.admin.deleteUser(uid).catch(() => {});
        return { ok: false, statusCode: 500, error: custErr?.message || 'Unable to save user.' };
      }
      return { ok: true, statusCode: 201, user: mapCustomerRowToProfile(custRow as Record<string, unknown>) };
    }

    const { data: staffRow, error: staffErr } = await client
      .from('staff')
      .insert({
        id: uid,
        email: params.email,
        full_name: params.fullName,
        role: params.role,
        assigned_facility_code: params.assignedFacilityCode || null,
        active: true,
        country: 'NL',
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select('*')
      .single();

    if (staffErr || !staffRow) {
      await client.auth.admin.deleteUser(uid).catch(() => {});
      return { ok: false, statusCode: 500, error: staffErr?.message || 'Unable to save staff record.' };
    }

    return { ok: true, statusCode: 201, user: mapStaffRowToProfile(staffRow as Record<string, unknown>) };
  }

  const s = store.getState();
  if (s.users.some((u) => u.email === params.email)) {
    return { ok: false, statusCode: 409, error: 'An account with this email already exists.' };
  }
  const staffUser: StoredUser = {
    id: crypto.randomUUID(),
    email: params.email,
    passwordHash: hashPassword(params.password),
    fullName: params.fullName,
    role: params.role,
    accountType: 'business',
    companyName: `${SERVER_BRAND.companyName} Courier Operations`,
    assignedFacilityCode: params.assignedFacilityCode,
    negotiatedDiscountPct: 0,
    emailVerified: true,
    notificationPrefs: { email: true, sms: false, inApp: true },
    createdAt: nowIso,
  };
  s.users.push(staffUser);
  store.save();
  return { ok: true, statusCode: 201, user: store.toPublicUser(staffUser) };
}

export async function updateUserRoleRepo(params: {
  targetUserId: string;
  role?: UserRole;
  assignedFacilityCode?: string | null;
  negotiatedDiscountPct?: number;
  active?: boolean;
}): Promise<{ ok: boolean; statusCode: number; error?: string; user?: PublicUserProfile }> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data: staffRow } = await client
      .from('staff')
      .select('*')
      .eq('id', params.targetUserId)
      .maybeSingle();
    const { data: custRow } = await client
      .from('customers')
      .select('*')
      .eq('id', params.targetUserId)
      .maybeSingle();

    if (!staffRow && !custRow) {
      return { ok: false, statusCode: 404, error: 'User not found.' };
    }

    if (params.role && params.role === 'customer' && staffRow) {
      await ensureCustomerRecordForUser(mapStaffRowToProfile(staffRow as Record<string, unknown>));
      await client.from('staff').delete().eq('id', params.targetUserId);
      const updated = await getUserByIdRepo(params.targetUserId);
      return { ok: true, statusCode: 200, user: updated || undefined };
    }

    if (params.role && isStaffRole(params.role)) {
      if (staffRow) {
        const patch: Record<string, unknown> = { role: params.role };
        if (params.assignedFacilityCode !== undefined) {
          patch.assigned_facility_code = params.assignedFacilityCode || null;
        }
        if (params.active !== undefined) {
          patch.active = params.active;
          patch.account_status = params.active ? 'active' : 'deactivated';
        }
        const { data: updatedStaff, error } = await client
          .from('staff')
          .update(patch)
          .eq('id', params.targetUserId)
          .select('*')
          .single();
        if (error) return { ok: false, statusCode: 500, error: error.message };
        return { ok: true, statusCode: 200, user: mapStaffRowToProfile(updatedStaff as Record<string, unknown>) };
      }
      if (custRow) {
        const isActive = params.active ?? true;
        const { data: newStaff, error } = await client
          .from('staff')
          .insert({
            id: params.targetUserId,
            email: String(custRow.email),
            full_name: String(custRow.full_name),
            role: params.role,
            assigned_facility_code: params.assignedFacilityCode || null,
            active: isActive,
            account_status: isActive ? 'active' : 'deactivated',
          })
          .select('*')
          .single();
        if (error) return { ok: false, statusCode: 500, error: error.message };
        return { ok: true, statusCode: 200, user: mapStaffRowToProfile(newStaff as Record<string, unknown>) };
      }
    }

    if (staffRow) {
      const patch: Record<string, unknown> = {};
      if (params.assignedFacilityCode !== undefined) {
        patch.assigned_facility_code = params.assignedFacilityCode || null;
      }
      if (params.active !== undefined) {
        patch.active = params.active;
        patch.account_status = params.active ? 'active' : 'deactivated';
      }
      const { data: updatedStaff } = await client
        .from('staff')
        .update(patch)
        .eq('id', params.targetUserId)
        .select('*')
        .single();
      return { ok: true, statusCode: 200, user: mapStaffRowToProfile(updatedStaff as Record<string, unknown>) };
    }

    if (custRow && (params.negotiatedDiscountPct !== undefined || params.active !== undefined)) {
      const patch: Record<string, unknown> = {};
      if (params.negotiatedDiscountPct !== undefined) {
        patch.negotiated_discount_pct = params.negotiatedDiscountPct;
      }
      if (params.active !== undefined) {
        patch.active = params.active;
        patch.account_status = params.active ? 'active' : 'deactivated';
      }
      const { data: updatedCust } = await client
        .from('customers')
        .update(patch)
        .eq('id', params.targetUserId)
        .select('*')
        .single();
      return { ok: true, statusCode: 200, user: mapCustomerRowToProfile(updatedCust as Record<string, unknown>) };
    }

    const resolved = await getUserByIdRepo(params.targetUserId);
    return { ok: true, statusCode: 200, user: resolved || undefined };
  }

  const s = store.getState();
  const target = s.users.find((u) => u.id === params.targetUserId);
  if (!target) {
    return { ok: false, statusCode: 404, error: 'User not found.' };
  }
  if (params.role) target.role = params.role;
  if (params.assignedFacilityCode !== undefined) {
    target.assignedFacilityCode = params.assignedFacilityCode || undefined;
  }
  if (params.negotiatedDiscountPct !== undefined) {
    target.negotiatedDiscountPct = params.negotiatedDiscountPct;
  }
  store.save();
  return { ok: true, statusCode: 200, user: store.toPublicUser(target) };
}

// ============================================================================
// CATALOG CONFIGS (RATES, ZONES, COMPLIANCE, FACILITIES)
// ============================================================================

export async function listRatesRepo(): Promise<ServiceRateConfig[]> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client.from('shipping_rates').select('*');
    if (!error && data && data.length > 0) {
      return data.map((r) => ({
        id: String(r.id) as ServiceRateConfig['id'],
        name: String(r.name),
        category: String(r.category),
        description: String(r.description),
        baseFeeUsd: Number(r.base_fee_usd),
        perKgUsd: Number(r.per_kg_usd),
        dimDivisor: Number(r.dim_divisor),
        fuelSurchargePct: Number(r.fuel_surcharge_pct),
        customsBrokerageUsd: Number(r.customs_brokerage_usd),
        minTransitDays: Number(r.min_transit_days),
        maxTransitDays: Number(r.max_transit_days),
        maxWeightKg: Number(r.max_weight_kg),
        active: Boolean(r.active),
      }));
    }
  }
  return store.getState().rateConfigs;
}

export async function updateRateRepo(
  id: string,
  patch: Partial<Pick<ServiceRateConfig, 'baseFeeUsd' | 'perKgUsd' | 'fuelSurchargePct' | 'customsBrokerageUsd' | 'active'>>
): Promise<ServiceRateConfig | null> {
  const client = getSupabaseAdminClient();
  if (client) {
    const dbPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.baseFeeUsd !== undefined) dbPatch.base_fee_usd = patch.baseFeeUsd;
    if (patch.perKgUsd !== undefined) dbPatch.per_kg_usd = patch.perKgUsd;
    if (patch.fuelSurchargePct !== undefined) dbPatch.fuel_surcharge_pct = patch.fuelSurchargePct;
    if (patch.customsBrokerageUsd !== undefined) dbPatch.customs_brokerage_usd = patch.customsBrokerageUsd;
    if (patch.active !== undefined) dbPatch.active = patch.active;
    const { data, error } = await client
      .from('shipping_rates')
      .update(dbPatch)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (!error && data) {
      return {
        id: String(data.id) as ServiceRateConfig['id'],
        name: String(data.name),
        category: String(data.category),
        description: String(data.description),
        baseFeeUsd: Number(data.base_fee_usd),
        perKgUsd: Number(data.per_kg_usd),
        dimDivisor: Number(data.dim_divisor),
        fuelSurchargePct: Number(data.fuel_surcharge_pct),
        customsBrokerageUsd: Number(data.customs_brokerage_usd),
        minTransitDays: Number(data.min_transit_days),
        maxTransitDays: Number(data.max_transit_days),
        maxWeightKg: Number(data.max_weight_kg),
        active: Boolean(data.active),
      };
    }
    return null;
  }
  const rate = store.getState().rateConfigs.find((r) => r.id === id);
  if (!rate) return null;
  Object.assign(rate, patch);
  store.save();
  return rate;
}

export async function listZonesRepo(): Promise<ZoneMultiplierConfig[]> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client.from('zone_multipliers').select('*');
    if (!error && data && data.length > 0) {
      return data.map((z) => ({
        id: String(z.id),
        originRegion: String(z.origin_region),
        destinationRegion: String(z.destination_region),
        corridorName: String(z.corridor_name),
        multiplier: Number(z.multiplier),
        transitAdjustmentDays: Number(z.transit_adjustment_days),
        active: Boolean(z.active),
      }));
    }
  }
  return store.getState().zoneConfigs;
}

export async function updateZoneRepo(
  id: string,
  patch: Partial<Pick<ZoneMultiplierConfig, 'multiplier' | 'active'>>
): Promise<ZoneMultiplierConfig | null> {
  const client = getSupabaseAdminClient();
  if (client) {
    const dbPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.multiplier !== undefined) dbPatch.multiplier = patch.multiplier;
    if (patch.active !== undefined) dbPatch.active = patch.active;
    const { data, error } = await client
      .from('zone_multipliers')
      .update(dbPatch)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (!error && data) {
      return {
        id: String(data.id),
        originRegion: String(data.origin_region),
        destinationRegion: String(data.destination_region),
        corridorName: String(data.corridor_name),
        multiplier: Number(data.multiplier),
        transitAdjustmentDays: Number(data.transit_adjustment_days),
        active: Boolean(data.active),
      };
    }
    return null;
  }
  const zone = store.getState().zoneConfigs.find((z) => z.id === id);
  if (!zone) return null;
  Object.assign(zone, patch);
  store.save();
  return zone;
}

export async function getComplianceRuleRepo(): Promise<ComplianceRule> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client
      .from('compliance_rules')
      .select('*')
      .eq('id', 'global')
      .maybeSingle();
    if (!error && data) {
      return {
        id: String(data.id),
        restrictedCountries: Array.isArray(data.restricted_countries) ? (data.restricted_countries as string[]) : [],
        prohibitedKeywords: Array.isArray(data.prohibited_keywords) ? (data.prohibited_keywords as string[]) : [],
        highValueThresholdUsd: Number(data.high_value_threshold_usd),
        requireHsCodeAboveUsd: Number(data.require_hs_code_above_usd),
        updatedAt: String(data.updated_at),
      };
    }
  }
  return store.getState().complianceRule;
}

export async function updateComplianceRuleRepo(
  patch: Partial<Pick<ComplianceRule, 'restrictedCountries' | 'prohibitedKeywords' | 'highValueThresholdUsd'>>
): Promise<ComplianceRule> {
  const nowIso = new Date().toISOString();
  const client = getSupabaseAdminClient();
  if (client) {
    const current = await getComplianceRuleRepo();
    const next = {
      restricted_countries: patch.restrictedCountries ?? current.restrictedCountries,
      prohibited_keywords: patch.prohibitedKeywords ?? current.prohibitedKeywords,
      high_value_threshold_usd: patch.highValueThresholdUsd ?? current.highValueThresholdUsd,
      updated_at: nowIso,
    };
    const { data } = await client
      .from('compliance_rules')
      .upsert({ id: 'global', ...next }, { onConflict: 'id' })
      .select('*')
      .single();
    if (data) {
      return {
        id: String(data.id),
        restrictedCountries: (data.restricted_countries as string[]) || [],
        prohibitedKeywords: (data.prohibited_keywords as string[]) || [],
        highValueThresholdUsd: Number(data.high_value_threshold_usd),
        requireHsCodeAboveUsd: Number(data.require_hs_code_above_usd),
        updatedAt: String(data.updated_at),
      };
    }
  }
  const s = store.getState();
  if (patch.restrictedCountries !== undefined) s.complianceRule.restrictedCountries = patch.restrictedCountries;
  if (patch.prohibitedKeywords !== undefined) s.complianceRule.prohibitedKeywords = patch.prohibitedKeywords;
  if (patch.highValueThresholdUsd !== undefined) s.complianceRule.highValueThresholdUsd = patch.highValueThresholdUsd;
  s.complianceRule.updatedAt = nowIso;
  store.save();
  return s.complianceRule;
}

export async function updateFacilityRepo(
  id: string,
  patch: { active?: boolean; operatingHours?: string }
): Promise<FacilityRecord | null> {
  const client = getSupabaseAdminClient();
  if (client) {
    const dbPatch: Record<string, unknown> = {};
    if (patch.active !== undefined) dbPatch.active = patch.active;
    if (patch.operatingHours !== undefined) dbPatch.operating_hours = patch.operatingHours;
    const { data, error } = await client
      .from('facilities')
      .update(dbPatch)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (!error && data) {
      return {
        id: String(data.id),
        code: String(data.code),
        name: String(data.name),
        type: data.type as FacilityRecord['type'],
        city: String(data.city),
        country: String(data.country).trim(),
        address: String(data.address),
        operatingHours: String(data.operating_hours),
        active: Boolean(data.active),
      };
    }
    return null;
  }
  const fac = store.getState().facilities.find((f) => f.id === id);
  if (!fac) return null;
  if (patch.active !== undefined) fac.active = patch.active;
  if (patch.operatingHours !== undefined) fac.operatingHours = patch.operatingHours;
  store.save();
  return fac;
}

// ============================================================================
// OPERATIONAL DATA REPOSITORIES (INVOICES, PICKUPS, ADDRESSES, TICKETS, AUDITS)
// ============================================================================

export async function persistCreatedInvoiceToSupabase(invoice: InvoiceRecord): Promise<void> {
  const client = getSupabaseAdminClient();
  if (!client || !UUID_REGEX.test(invoice.id) || !UUID_REGEX.test(invoice.customerId)) return;
  const { error } = await client.from('invoices').insert({
    id: invoice.id,
    invoice_number: invoice.invoiceNumber,
    shipment_id: invoice.shipmentId,
    tracking_number: invoice.trackingNumber,
    customer_id: invoice.customerId,
    customer_name: invoice.customerName,
    customer_email: invoice.customerEmail,
    amount_usd: invoice.amountUsd,
    currency: invoice.currency || 'USD',
    breakdown: invoice.breakdown,
    status: invoice.status,
    payment_mode: invoice.paymentMode,
    issued_at: invoice.issuedAt,
  });
  if (error) {
    throw new Error(`Supabase invoice insert failed: ${error.message}`);
  }
}

export async function listInvoicesForActorRepo(actorId: string, isAdminView: boolean): Promise<InvoiceRecord[]> {
  const client = getSupabaseAdminClient();
  if (client) {
    let query = client.from('invoices').select('*').order('issued_at', { ascending: false });
    if (!isAdminView) {
      query = query.eq('customer_id', actorId);
    }
    const { data, error } = await query;
    if (error) throw new Error(`Supabase invoices query failed: ${error.message}`);
    return (data || []).map((r) => mapInvoiceRow(r as Record<string, unknown>));
  }
  const s = store.getState();
  return isAdminView ? s.invoices : s.invoices.filter((inv) => inv.customerId === actorId);
}

export async function getInvoiceByIdRepo(invoiceId: string): Promise<InvoiceRecord | null> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client
      .from('invoices')
      .select('*')
      .eq('id', invoiceId)
      .maybeSingle();
    if (error) throw new Error(`Supabase invoice lookup failed: ${error.message}`);
    return data ? mapInvoiceRow(data as Record<string, unknown>) : null;
  }
  return store.getState().invoices.find((i) => i.id === invoiceId) || null;
}

export async function listPickupsForActorRepo(userId: string, role: UserRole): Promise<PickupRequestRecord[]> {
  const client = getSupabaseAdminClient();
  if (client) {
    let query = client.from('pickups').select('*').order('created_at', { ascending: false });
    if (role === 'collection_courier') {
      query = query.eq('assigned_courier_id', userId);
    } else if (role === 'customer') {
      query = query.eq('customer_id', userId);
    }
    const { data, error } = await query;
    if (error) throw new Error(`Supabase pickups query failed: ${error.message}`);
    return (data || []).map((r) => mapPickupRow(r as Record<string, unknown>));
  }
  const s = store.getState();
  if (role === 'collection_courier') return s.pickups.filter((p) => p.assignedCourierId === userId);
  if (role === 'customer') return s.pickups.filter((p) => p.customerId === userId);
  return s.pickups;
}

export async function getPickupByIdRepo(pickupId: string): Promise<PickupRequestRecord | null> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client.from('pickups').select('*').eq('id', pickupId).maybeSingle();
    if (error) throw new Error(`Supabase pickup lookup failed: ${error.message}`);
    return data ? mapPickupRow(data as Record<string, unknown>) : null;
  }
  return store.getState().pickups.find((p) => p.id === pickupId) || null;
}

export async function listAddressesRepo(customerId: string): Promise<SavedAddressRecord[]> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client
      .from('saved_addresses')
      .select('*')
      .eq('customer_id', customerId)
      .order('created_at', { ascending: false });
    if (error) throw new Error(`Supabase addresses query failed: ${error.message}`);
    return (data || []).map((r) => mapAddressRow(r as Record<string, unknown>));
  }
  return store.getState().addresses.filter((a) => a.customerId === customerId);
}

export async function createAddressRepo(address: SavedAddressRecord): Promise<SavedAddressRecord> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client
      .from('saved_addresses')
      .insert({
        id: UUID_REGEX.test(address.id) ? address.id : crypto.randomUUID(),
        customer_id: address.customerId,
        label: address.label,
        kind: address.kind,
        contact_name: address.contactName,
        company: address.company || null,
        street: address.street,
        city: address.city,
        postal_code: address.postalCode || null,
        country: address.country,
        phone: address.phone || null,
        email: address.email || null,
        is_default: address.isDefault,
      })
      .select('*')
      .single();
    if (error || !data) throw new Error(`Supabase address insert failed: ${error?.message}`);
    return mapAddressRow(data as Record<string, unknown>);
  }
  const s = store.getState();
  s.addresses.unshift(address);
  store.save();
  return address;
}

export async function deleteAddressRepo(addressId: string, customerId: string): Promise<boolean> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client
      .from('saved_addresses')
      .delete()
      .eq('id', addressId)
      .eq('customer_id', customerId)
      .select('id');
    if (error) throw new Error(`Supabase address delete failed: ${error.message}`);
    return Array.isArray(data) && data.length > 0;
  }
  const s = store.getState();
  const idx = s.addresses.findIndex((a) => a.id === addressId && a.customerId === customerId);
  if (idx === -1) return false;
  s.addresses.splice(idx, 1);
  store.save();
  return true;
}

export async function listTicketsRepo(actorId: string, isStaff: boolean): Promise<SupportTicketRecord[]> {
  const client = getSupabaseAdminClient();
  if (client) {
    let query = client.from('support_tickets').select('*').order('created_at', { ascending: false });
    if (!isStaff) {
      query = query.eq('customer_id', actorId);
    }
    const { data, error } = await query;
    if (error) throw new Error(`Supabase tickets query failed: ${error.message}`);
    return (data || []).map((r) => mapTicketRow(r as Record<string, unknown>));
  }
  const s = store.getState();
  return isStaff ? s.tickets : s.tickets.filter((t) => t.customerId === actorId);
}

export async function createTicketRepo(ticket: SupportTicketRecord): Promise<SupportTicketRecord> {
  const client = getSupabaseAdminClient();
  if (client) {
    const id = UUID_REGEX.test(ticket.id) ? ticket.id : crypto.randomUUID();
    const { data, error } = await client
      .from('support_tickets')
      .insert({
        id,
        ticket_code: ticket.ticketCode,
        customer_id: ticket.customerId,
        tracking_number: ticket.trackingNumber || null,
        type: ticket.type,
        subject: ticket.subject,
        message: ticket.message,
        priority: ticket.priority,
        status: ticket.status,
        responses: ticket.responses,
        created_at: ticket.createdAt,
      })
      .select('*')
      .single();
    if (error || !data) throw new Error(`Supabase ticket insert failed: ${error?.message}`);
    return mapTicketRow(data as Record<string, unknown>, ticket.customerEmail);
  }
  const s = store.getState();
  s.tickets.unshift(ticket);
  store.save();
  return ticket;
}

export async function replyTicketRepo(params: {
  ticketId: string;
  actorId: string;
  actorName: string;
  actorRole: UserRole;
  isStaff: boolean;
  message: string;
}): Promise<{ ok: boolean; statusCode: number; error?: string; ticket?: SupportTicketRecord }> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data: row, error } = await client
      .from('support_tickets')
      .select('*')
      .eq('id', params.ticketId)
      .maybeSingle();
    if (error) return { ok: false, statusCode: 500, error: error.message };
    if (!row) return { ok: false, statusCode: 404, error: 'Ticket not found.' };
    if (String(row.customer_id) !== params.actorId && !params.isStaff) {
      return { ok: false, statusCode: 403, error: 'Access denied.' };
    }
    const existingResponses = Array.isArray(row.responses)
      ? (row.responses as SupportTicketRecord['responses'])
      : [];
    const nextResponses = [
      ...existingResponses,
      {
        id: `resp_${crypto.randomUUID().slice(0, 8)}`,
        authorName: params.actorName,
        authorRole: params.actorRole,
        message: params.message,
        timestamp: new Date().toISOString(),
      },
    ];
    const nextStatus = params.isStaff && row.status === 'open' ? 'in_review' : String(row.status);
    const { data: updated, error: updErr } = await client
      .from('support_tickets')
      .update({ responses: nextResponses, status: nextStatus })
      .eq('id', params.ticketId)
      .select('*')
      .single();
    if (updErr || !updated) return { ok: false, statusCode: 500, error: updErr?.message };
    return { ok: true, statusCode: 200, ticket: mapTicketRow(updated as Record<string, unknown>) };
  }

  const s = store.getState();
  const ticket = s.tickets.find((t) => t.id === params.ticketId);
  if (!ticket) return { ok: false, statusCode: 404, error: 'Ticket not found.' };
  if (ticket.customerId !== params.actorId && !params.isStaff) {
    return { ok: false, statusCode: 403, error: 'Access denied.' };
  }
  ticket.responses.push({
    id: `resp_${crypto.randomUUID().slice(0, 8)}`,
    authorName: params.actorName,
    authorRole: params.actorRole,
    message: params.message,
    timestamp: new Date().toISOString(),
  });
  if (params.isStaff && ticket.status === 'open') ticket.status = 'in_review';
  store.save();
  return { ok: true, statusCode: 200, ticket };
}

export async function updateTicketStatusRepo(
  ticketId: string,
  status: SupportTicketRecord['status']
): Promise<SupportTicketRecord | null> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client
      .from('support_tickets')
      .update({ status })
      .eq('id', ticketId)
      .select('*')
      .maybeSingle();
    if (error || !data) return null;
    return mapTicketRow(data as Record<string, unknown>);
  }
  const ticket = store.getState().tickets.find((t) => t.id === ticketId);
  if (!ticket) return null;
  ticket.status = status;
  store.save();
  return ticket;
}

export async function listNotificationsRepo(userId: string): Promise<NotificationRecord[]> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client
      .from('notifications')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw new Error(`Supabase notifications query failed: ${error.message}`);
    return (data || []).map((n) => ({
      id: String(n.id),
      userId: String(n.user_id),
      channel: (n.channel as NotificationRecord['channel']) || 'in_app',
      title: String(n.title),
      body: String(n.body),
      trackingNumber: n.tracking_number ? String(n.tracking_number) : undefined,
      read: Boolean(n.read),
      createdAt: String(n.created_at),
    }));
  }
  return store.getState().notifications.filter((n) => n.userId === userId);
}

export async function markNotificationsReadRepo(userId: string): Promise<void> {
  const client = getSupabaseAdminClient();
  if (client) {
    await client.from('notifications').update({ read: true }).eq('user_id', userId);
    return;
  }
  const s = store.getState();
  s.notifications.forEach((n) => {
    if (n.userId === userId) n.read = true;
  });
  store.save();
}

export async function addAuditLogRepo(entry: Omit<AuditLogRecord, 'id' | 'timestamp'>): Promise<void> {
  const client = getSupabaseAdminClient();
  if (client) {
    await client.from('audit_logs').insert({
      id: crypto.randomUUID(),
      actor_id: UUID_REGEX.test(entry.actorId) ? entry.actorId : null,
      actor_email: entry.actorEmail,
      actor_role: entry.actorRole,
      action: entry.action,
      target: entry.target,
      details: entry.details,
      ip: sanitizePgInet(entry.ip),
      created_at: new Date().toISOString(),
    });
    return;
  }
  store.addAudit(entry);
}

export async function listAuditLogsRepo(): Promise<AuditLogRecord[]> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client
      .from('audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(120);
    if (error) throw new Error(`Supabase audit logs query failed: ${error.message}`);
    return (data || []).map((r) => mapAuditRow(r as Record<string, unknown>));
  }
  return store.getState().auditLogs.slice(0, 120);
}

export async function listCargoManifestsRepo(): Promise<CargoManifestRecord[]> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client
      .from('cargo_manifests')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) throw new Error(`Supabase cargo manifests query failed: ${error.message}`);
    return (data || []).map((r) => mapManifestRow(r as Record<string, unknown>));
  }
  return store.getState().cargoManifests.slice(0, 50);
}

export async function updateManifestStatusRepo(
  id: string,
  status: CargoManifestRecord['status']
): Promise<CargoManifestRecord | null> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client
      .from('cargo_manifests')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error || !data) return null;
    return mapManifestRow(data as Record<string, unknown>);
  }
  const manifest = store.getState().cargoManifests.find((m) => m.id === id);
  if (!manifest) return null;
  manifest.status = status;
  manifest.updatedAt = new Date().toISOString();
  store.save();
  return manifest;
}

export async function listFacilityTransfersRepo(): Promise<FacilityTransferRecord[]> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client
      .from('facility_transfers')
      .select('*')
      .order('occurred_at', { ascending: false })
      .limit(80);
    if (error) throw new Error(`Supabase facility transfers query failed: ${error.message}`);
    return (data || []).map((r) => mapTransferRow(r as Record<string, unknown>));
  }
  return store.getState().facilityTransfers.slice(0, 80);
}

export async function subscribeNewsletterRepo(email: string): Promise<void> {
  const client = getSupabaseAdminClient();
  if (client) {
    await client.from('newsletter_subscribers').upsert(
      {
        id: crypto.randomUUID(),
        email,
        subscribed_at: new Date().toISOString(),
      },
      { onConflict: 'email' }
    );
    return;
  }
  const s = store.getState();
  if (!s.newsletterSubscribers.some((n) => n.email === email)) {
    s.newsletterSubscribers.push({
      id: `sub_${crypto.randomUUID().slice(0, 8)}`,
      email,
      subscribedAt: new Date().toISOString(),
    });
    store.save();
  }
}

export async function createContactInquiryRepo(params: {
  name: string;
  email: string;
  company?: string;
  message: string;
}): Promise<string> {
  const reference = `INQ-${crypto.randomInt(10000, 99999)}`;
  const client = getSupabaseAdminClient();
  if (client) {
    await client.from('contact_inquiries').insert({
      id: crypto.randomUUID(),
      reference_code: reference,
      name: params.name,
      email: params.email,
      company: params.company || null,
      message: params.message,
      created_at: new Date().toISOString(),
    });
    return reference;
  }
  const s = store.getState();
  s.contactInquiries.unshift({
    id: `inq_${crypto.randomUUID().slice(0, 8)}`,
    name: params.name,
    email: params.email,
    company: params.company,
    message: params.message,
    createdAt: new Date().toISOString(),
  });
  store.save();
  return reference;
}

export async function checkShipmentIdempotencyRepo(
  customerId: string,
  idempotencyKey: string
): Promise<ShipmentRecord | null> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data: row } = await client
      .from('shipments')
      .select('tracking_number')
      .eq('customer_id', customerId)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();
    if (row?.tracking_number) {
      const { findShipmentByTrackingOrPayload } = await import('./trackingRepo.ts');
      const found = await findShipmentByTrackingOrPayload(String(row.tracking_number));
      return found.shipment;
    }
    return null;
  }
  return (
    store.getState().shipments.find(
      (sh) => sh.customerId === customerId && sh.idempotencyKey === idempotencyKey
    ) || null
  );
}

export async function createFacilityRepo(
  facility: FacilityRecord
): Promise<{ ok: boolean; statusCode: number; error?: string; facility?: FacilityRecord }> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data: existing } = await client
      .from('facilities')
      .select('id')
      .eq('code', facility.code)
      .maybeSingle();
    if (existing) {
      return { ok: false, statusCode: 409, error: `Facility code ${facility.code} already exists.` };
    }
    const { data, error } = await client
      .from('facilities')
      .insert({
        id: UUID_REGEX.test(facility.id) ? facility.id : crypto.randomUUID(),
        code: facility.code,
        name: facility.name,
        type: facility.type,
        city: facility.city,
        country: facility.country,
        address: facility.address,
        operating_hours: facility.operatingHours,
        active: facility.active,
      })
      .select('*')
      .single();
    if (error || !data) {
      return { ok: false, statusCode: 500, error: error?.message || 'Unable to save facility.' };
    }
    return {
      ok: true,
      statusCode: 201,
      facility: {
        id: String(data.id),
        code: String(data.code),
        name: String(data.name),
        type: data.type as FacilityRecord['type'],
        city: String(data.city),
        country: String(data.country).trim(),
        address: String(data.address),
        operatingHours: String(data.operating_hours),
        active: Boolean(data.active),
      },
    };
  }

  const s = store.getState();
  if (s.facilities.some((f) => f.code === facility.code)) {
    return { ok: false, statusCode: 409, error: `Facility code ${facility.code} already exists.` };
  }
  s.facilities.push(facility);
  store.save();
  return { ok: true, statusCode: 201, facility };
}

export async function assignStaffFacilityRepo(
  staffId: string,
  facilityCode: string
): Promise<{ ok: boolean; statusCode: number; error?: string; user?: PublicUserProfile }> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data: staffRow } = await client.from('staff').select('*').eq('id', staffId).maybeSingle();
    if (!staffRow) {
      return { ok: false, statusCode: 404, error: 'Staff member not found.' };
    }
    if (facilityCode) {
      const { data: fac } = await client
        .from('facilities')
        .select('code')
        .eq('code', facilityCode)
        .maybeSingle();
      if (!fac) {
        return { ok: false, statusCode: 400, error: `Facility code ${facilityCode} not found.` };
      }
    }
    const { data: updated, error } = await client
      .from('staff')
      .update({ assigned_facility_code: facilityCode || null })
      .eq('id', staffId)
      .select('*')
      .single();
    if (error || !updated) {
      return { ok: false, statusCode: 500, error: error?.message || 'Unable to assign facility.' };
    }
    return { ok: true, statusCode: 200, user: mapStaffRowToProfile(updated as Record<string, unknown>) };
  }

  const s = store.getState();
  const staffUser = s.users.find((u) => u.id === staffId && isStaffRole(u.role));
  if (!staffUser) {
    return { ok: false, statusCode: 404, error: 'Staff member not found.' };
  }
  if (facilityCode && !s.facilities.some((f) => f.code === facilityCode)) {
    return { ok: false, statusCode: 400, error: `Facility code ${facilityCode} not found.` };
  }
  staffUser.assignedFacilityCode = facilityCode || undefined;
  store.save();
  return { ok: true, statusCode: 200, user: store.toPublicUser(staffUser) };
}

export async function createPickupRepo(pickup: PickupRequestRecord): Promise<PickupRequestRecord> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client
      .from('pickups')
      .insert({
        id: UUID_REGEX.test(pickup.id) ? pickup.id : crypto.randomUUID(),
        pickup_code: pickup.pickupCode,
        customer_id: pickup.customerId,
        shipment_id: pickup.shipmentId && UUID_REGEX.test(pickup.shipmentId) ? pickup.shipmentId : null,
        tracking_number: pickup.trackingNumber || null,
        company_or_name: pickup.companyOrName,
        address: pickup.address,
        city: pickup.city,
        country: pickup.country,
        pickup_date: pickup.pickupDate,
        time_window: pickup.timeWindow,
        package_count: pickup.packageCount,
        total_weight_kg: pickup.totalWeightKg,
        status: pickup.status,
        created_at: pickup.createdAt,
      })
      .select('*')
      .single();
    if (error || !data) throw new Error(`Supabase pickup insert failed: ${error?.message}`);
    return mapPickupRow(data as Record<string, unknown>);
  }
  const s = store.getState();
  s.pickups.unshift(pickup);
  store.save();
  return pickup;
}

export async function updatePickupRepo(params: {
  pickupId: string;
  actorId: string;
  actorRole: UserRole;
  status?: PickupRequestRecord['status'];
  assignedCourierId?: string;
  assignedCourierName?: string;
}): Promise<{ ok: boolean; statusCode: number; error?: string; pickup?: PickupRequestRecord }> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data: row, error } = await client
      .from('pickups')
      .select('*')
      .eq('id', params.pickupId)
      .maybeSingle();
    if (error) return { ok: false, statusCode: 500, error: error.message };
    if (!row) return { ok: false, statusCode: 404, error: 'Pickup request not found.' };
    if (params.actorRole === 'collection_courier' && String(row.assigned_courier_id || '') !== params.actorId) {
      return { ok: false, statusCode: 403, error: 'Collection couriers can only update pickups assigned to them.' };
    }

    const patch: Record<string, unknown> = {};
    if (params.status) patch.status = params.status;

    if (params.assignedCourierId !== undefined && params.actorRole !== 'collection_courier') {
      if (params.assignedCourierId) {
        const { data: courier } = await client
          .from('staff')
          .select('id, full_name, role')
          .eq('id', params.assignedCourierId)
          .eq('role', 'collection_courier')
          .maybeSingle();
        if (courier) {
          patch.assigned_courier_id = String(courier.id);
          patch.assigned_courier_name = String(courier.full_name);
          if (!params.status && row.status === 'scheduled') {
            patch.status = 'assigned';
          }
        }
      } else {
        patch.assigned_courier_id = null;
        patch.assigned_courier_name = null;
      }
    } else if (params.assignedCourierName) {
      patch.assigned_courier_name = params.assignedCourierName;
    }

    const { data: updated, error: updErr } = await client
      .from('pickups')
      .update(patch)
      .eq('id', params.pickupId)
      .select('*')
      .single();
    if (updErr || !updated) return { ok: false, statusCode: 500, error: updErr?.message };
    return { ok: true, statusCode: 200, pickup: mapPickupRow(updated as Record<string, unknown>) };
  }

  const s = store.getState();
  const pickup = s.pickups.find((p) => p.id === params.pickupId);
  if (!pickup) return { ok: false, statusCode: 404, error: 'Pickup request not found.' };
  if (params.actorRole === 'collection_courier' && pickup.assignedCourierId !== params.actorId) {
    return { ok: false, statusCode: 403, error: 'Collection couriers can only update pickups assigned to them.' };
  }
  if (params.status) pickup.status = params.status;
  if (params.assignedCourierId !== undefined && params.actorRole !== 'collection_courier') {
    const courier = params.assignedCourierId
      ? s.users.find((u) => u.id === params.assignedCourierId && u.role === 'collection_courier')
      : undefined;
    if (courier) {
      pickup.assignedCourierId = courier.id;
      pickup.assignedCourierName = courier.fullName;
      if (pickup.status === 'scheduled') pickup.status = 'assigned';
    } else if (!params.assignedCourierId) {
      pickup.assignedCourierId = undefined;
      pickup.assignedCourierName = undefined;
    }
  } else if (params.assignedCourierName) {
    pickup.assignedCourierName = params.assignedCourierName;
  }
  store.save();
  return { ok: true, statusCode: 200, pickup };
}

export async function createManifestRepo(manifest: CargoManifestRecord): Promise<CargoManifestRecord> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client
      .from('cargo_manifests')
      .insert({
        id: UUID_REGEX.test(manifest.id) ? manifest.id : crypto.randomUUID(),
        manifest_code: manifest.manifestCode,
        transport_mode: manifest.transportMode,
        carrier_partner: manifest.carrierPartner,
        vessel_or_flight_ref: manifest.vesselOrFlightRef,
        origin_facility_code: manifest.originFacilityCode,
        destination_facility_code: manifest.destinationFacilityCode,
        departure_at: manifest.departureAt,
        estimated_arrival_at: manifest.estimatedArrivalAt,
        tracking_numbers: manifest.trackingNumbers,
        status: manifest.status,
        created_by_id: UUID_REGEX.test(manifest.createdById) ? manifest.createdById : null,
        created_by_name: manifest.createdByName,
        notes: manifest.notes || null,
        created_at: manifest.createdAt,
        updated_at: manifest.updatedAt,
      })
      .select('*')
      .single();
    if (error || !data) throw new Error(`Supabase cargo manifest insert failed: ${error?.message}`);
    return mapManifestRow(data as Record<string, unknown>);
  }
  const s = store.getState();
  s.cargoManifests.unshift(manifest);
  store.save();
  return manifest;
}

export async function verifyCourierAssignedToShipmentRepo(
  courierId: string,
  shipmentId: string,
  trackingNumber: string
): Promise<boolean> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data } = await client
      .from('pickups')
      .select('id, shipment_id, tracking_number')
      .eq('assigned_courier_id', courierId);
    return (data || []).some(
      (p) => String(p.shipment_id || '') === shipmentId || String(p.tracking_number || '') === trackingNumber
    );
  }
  return store.getState().pickups.some(
    (p) =>
      p.assignedCourierId === courierId &&
      (p.shipmentId === shipmentId || p.trackingNumber === trackingNumber)
  );
}

export async function getDriverAssignmentsRepo(
  actorId: string,
  actorRole: UserRole
): Promise<{ deliveries: ShipmentRecord[]; pickups: PickupRequestRecord[] }> {
  const client = getSupabaseAdminClient();
  const finalMileStages = [
    'Received at destination facility',
    'Assigned to delivery driver',
    'Out for delivery',
    'Delivery attempted',
    'Delivered',
  ];

  if (client) {
    if (actorRole === 'delivery_driver') {
      const { listShipmentsForActor } = await import('./trackingRepo.ts');
      const all = await listShipmentsForActor({ userId: actorId, role: actorRole, isStaff: true });
      return {
        deliveries: all.shipments.filter((sh) => sh.assignedDriverId === actorId),
        pickups: [],
      };
    }

    if (actorRole === 'collection_courier') {
      const pickups = await listPickupsForActorRepo(actorId, 'collection_courier');
      const ids = new Set(pickups.map((p) => p.shipmentId).filter(Boolean));
      const { listShipmentsForActor } = await import('./trackingRepo.ts');
      const all = await listShipmentsForActor({ userId: actorId, role: actorRole, isStaff: true });
      return {
        deliveries: all.shipments.filter((sh) => ids.has(sh.id)),
        pickups,
      };
    }

    const { listShipmentsForActor } = await import('./trackingRepo.ts');
    const [allShipments, allPickups] = await Promise.all([
      listShipmentsForActor({ userId: actorId, role: actorRole, isStaff: true }),
      listPickupsForActorRepo(actorId, actorRole),
    ]);
    return {
      deliveries: allShipments.shipments.filter(
        (sh) => finalMileStages.includes(sh.status) || Boolean(sh.assignedDriverId)
      ),
      pickups: allPickups.filter((p) => p.status === 'scheduled' || p.status === 'assigned'),
    };
  }

  const s = store.getState();
  if (actorRole === 'delivery_driver') {
    return { deliveries: s.shipments.filter((sh) => sh.assignedDriverId === actorId), pickups: [] };
  }
  if (actorRole === 'collection_courier') {
    const assignedPickups = s.pickups.filter((p) => p.assignedCourierId === actorId);
    const assignedShipmentIds = new Set(assignedPickups.map((p) => p.shipmentId).filter(Boolean));
    return {
      deliveries: s.shipments.filter((sh) => assignedShipmentIds.has(sh.id)),
      pickups: assignedPickups,
    };
  }
  return {
    deliveries: s.shipments.filter(
      (sh) => finalMileStages.includes(sh.status) || Boolean(sh.assignedDriverId)
    ),
    pickups: s.pickups.filter((p) => p.status === 'scheduled' || p.status === 'assigned'),
  };
}

export async function getAdminOverviewDataRepo(): Promise<{
  metrics: {
    totalShipments: number;
    pendingCount: number;
    inTransitCount: number;
    deliveredCount: number;
    totalCustomers: number;
    activeFacilities: number;
    openTickets: number;
    scheduledPickups: number;
    totalRevenueUsd: number;
    outstandingUsd: number;
  };
  facilities: FacilityRecord[];
  drivers: Array<{ id: string; fullName: string; email: string; facilityCode?: string }>;
  couriers: Array<{ id: string; fullName: string; email: string; facilityCode?: string }>;
  staffMembers: Array<{
    id: string;
    fullName: string;
    email: string;
    role: UserRole;
    assignedFacilityCode?: string;
  }>;
  facilityTransfers: FacilityTransferRecord[];
  cargoManifests: CargoManifestRecord[];
  facilityParcelCounts: Record<string, number>;
  rates: ServiceRateConfig[];
  zones: ZoneMultiplierConfig[];
  complianceRule: ComplianceRule;
}> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { listFacilitiesFromRepo, listShipmentsForActor } = await import('./trackingRepo.ts');
    const [
      { facilities },
      { shipments },
      invoices,
      users,
      tickets,
      pickups,
      facilityTransfers,
      cargoManifests,
      rates,
      zones,
      complianceRule,
    ] = await Promise.all([
      listFacilitiesFromRepo(),
      listShipmentsForActor({ userId: 'admin', role: 'super_admin', isStaff: true }),
      listInvoicesForActorRepo('admin', true),
      listAllUsersRepo(),
      listTicketsRepo('admin', true),
      listPickupsForActorRepo('admin', 'super_admin'),
      listFacilityTransfersRepo(),
      listCargoManifestsRepo(),
      listRatesRepo(),
      listZonesRepo(),
      getComplianceRuleRepo(),
    ]);

    const totalRevenueUsd = invoices
      .filter((i) => i.status === 'paid')
      .reduce((sum, i) => sum + i.amountUsd, 0);
    const outstandingUsd = invoices
      .filter((i) => i.status === 'unpaid' || i.status === 'pending')
      .reduce((sum, i) => sum + i.amountUsd, 0);

    const drivers = users
      .filter((u) => u.role === 'delivery_driver')
      .map((u) => ({ id: u.id, fullName: u.fullName, email: u.email, facilityCode: u.assignedFacilityCode }));
    const couriers = users
      .filter((u) => u.role === 'collection_courier')
      .map((u) => ({ id: u.id, fullName: u.fullName, email: u.email, facilityCode: u.assignedFacilityCode }));
    const staffMembers = users
      .filter((u) => isStaffRole(u.role))
      .map((u) => ({
        id: u.id,
        fullName: u.fullName,
        email: u.email,
        role: u.role,
        assignedFacilityCode: u.assignedFacilityCode,
      }));

    const facilityParcelCounts: Record<string, number> = {};
    for (const fac of facilities) {
      facilityParcelCounts[fac.code] = 0;
    }
    for (const sh of shipments) {
      if (sh.status === 'Delivered' || sh.status === 'Cancelled') continue;
      const activeCode = sh.currentFacilityCode || sh.originFacilityCode;
      if (activeCode) {
        facilityParcelCounts[activeCode] = (facilityParcelCounts[activeCode] || 0) + 1;
      }
    }

    const PENDING_STAGES = new Set([
      'Shipment booking',
      'Order Created',
      'Payment Confirmed',
      'Collection scheduled',
      'Pickup Scheduled',
    ]);
    const TERMINAL_NON_DELIVERED = new Set(['Cancelled', 'Shipment Lost', 'Return to Sender']);

    return {
      metrics: {
        totalShipments: shipments.length,
        pendingCount: shipments.filter((sh) => PENDING_STAGES.has(sh.status)).length,
        inTransitCount: shipments.filter(
          (sh) => sh.status !== 'Delivered' && !TERMINAL_NON_DELIVERED.has(sh.status) && !PENDING_STAGES.has(sh.status)
        ).length,
        deliveredCount: shipments.filter((sh) => sh.status === 'Delivered').length,
        totalCustomers: users.filter((u) => u.role === 'customer').length,
        activeFacilities: facilities.filter((f) => f.active).length,
        openTickets: tickets.filter((t) => t.status !== 'resolved').length,
        scheduledPickups: pickups.filter((p) => p.status === 'scheduled' || p.status === 'assigned').length,
        totalRevenueUsd: Number(totalRevenueUsd.toFixed(2)),
        outstandingUsd: Number(outstandingUsd.toFixed(2)),
      },
      facilities,
      drivers,
      couriers,
      staffMembers,
      facilityTransfers,
      cargoManifests,
      facilityParcelCounts,
      rates,
      zones,
      complianceRule,
    };
  }

  const s = store.getState();
  const totalRevenueUsd = s.invoices
    .filter((i) => i.status === 'paid')
    .reduce((sum, i) => sum + i.amountUsd, 0);
  const outstandingUsd = s.invoices
    .filter((i) => i.status === 'unpaid' || i.status === 'pending')
    .reduce((sum, i) => sum + i.amountUsd, 0);

  const facilityParcelCounts: Record<string, number> = {};
  for (const fac of s.facilities) {
    facilityParcelCounts[fac.code] = 0;
  }
  for (const sh of s.shipments) {
    if (sh.status === 'Delivered' || sh.status === 'Cancelled') continue;
    const activeCode = sh.currentFacilityCode || sh.originFacilityCode;
    if (activeCode) {
      facilityParcelCounts[activeCode] = (facilityParcelCounts[activeCode] || 0) + 1;
    }
  }

  const PENDING_STAGES = new Set([
    'Shipment booking',
    'Order Created',
    'Payment Confirmed',
    'Collection scheduled',
    'Pickup Scheduled',
  ]);
  const TERMINAL_NON_DELIVERED = new Set(['Cancelled', 'Shipment Lost', 'Return to Sender']);

  return {
    metrics: {
      totalShipments: s.shipments.length,
      pendingCount: s.shipments.filter((sh) => PENDING_STAGES.has(sh.status)).length,
      inTransitCount: s.shipments.filter(
        (sh) => sh.status !== 'Delivered' && !TERMINAL_NON_DELIVERED.has(sh.status) && !PENDING_STAGES.has(sh.status)
      ).length,
      deliveredCount: s.shipments.filter((sh) => sh.status === 'Delivered').length,
      totalCustomers: s.users.filter((u) => u.role === 'customer').length,
      activeFacilities: s.facilities.filter((f) => f.active).length,
      openTickets: s.tickets.filter((t) => t.status !== 'resolved').length,
      scheduledPickups: s.pickups.filter((p) => p.status === 'scheduled' || p.status === 'assigned').length,
      totalRevenueUsd: Number(totalRevenueUsd.toFixed(2)),
      outstandingUsd: Number(outstandingUsd.toFixed(2)),
    },
    facilities: s.facilities,
    drivers: s.users
      .filter((u) => u.role === 'delivery_driver')
      .map((u) => ({ id: u.id, fullName: u.fullName, email: u.email, facilityCode: u.assignedFacilityCode })),
    couriers: s.users
      .filter((u) => u.role === 'collection_courier')
      .map((u) => ({ id: u.id, fullName: u.fullName, email: u.email, facilityCode: u.assignedFacilityCode })),
    staffMembers: s.users
      .filter((u) => isStaffRole(u.role))
      .map((u) => ({
        id: u.id,
        fullName: u.fullName,
        email: u.email,
        role: u.role,
        assignedFacilityCode: u.assignedFacilityCode,
      })),
    facilityTransfers: s.facilityTransfers.slice(0, 80),
    cargoManifests: s.cargoManifests.slice(0, 50),
    facilityParcelCounts,
    rates: s.rateConfigs,
    zones: s.zoneConfigs,
    complianceRule: s.complianceRule,
  };
}

