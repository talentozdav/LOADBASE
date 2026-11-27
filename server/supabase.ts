import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { UserRole } from '../src/types/logistics.ts';
import type { AuthTokenPayload } from './security.ts';
import { SERVER_BRAND } from './brand.ts';

let cachedAdminClient: SupabaseClient | null = null;
let cachedAdminUrl = '';
let cachedAdminKey = '';

export type PersistenceMode = 'supabase_postgresql' | 'local_dev_store' | 'unavailable';

export interface SupabaseConfigStatus {
  urlConfigured: boolean;
  anonKeyConfigured: boolean;
  serviceRoleConfigured: boolean;
  ready: boolean;
  persistenceMode: PersistenceMode;
  authMode: 'Supabase Auth + PostgreSQL' | 'Local HMAC + scrypt (Supabase Unconfigured)';
  storageMode: 'Supabase Private Buckets' | 'Unavailable (Supabase Unconfigured)';
  databaseMode:
    | 'Supabase PostgreSQL Ready'
    | 'Local JSON Dev Store (Non-Production)'
    | 'Database Unavailable (Production Requires Supabase)';
}

export function isSupabaseConfigured(): boolean {
  return Boolean(process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

export function getPersistenceMode(): PersistenceMode {
  if (isSupabaseConfigured()) {
    return 'supabase_postgresql';
  }
  if ((process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') && process.env.ALLOW_LOCAL_DEV_STORE !== 'true') {
    return 'unavailable';
  }
  return 'local_dev_store';
}

export function getSupabaseConfigStatus(): SupabaseConfigStatus {
  const urlConfigured = Boolean(process.env.SUPABASE_URL?.trim());
  const anonKeyConfigured = Boolean(
    process.env.SUPABASE_ANON_KEY?.trim() || process.env.VITE_SUPABASE_ANON_KEY?.trim()
  );
  const serviceRoleConfigured = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
  const ready = urlConfigured && serviceRoleConfigured;
  const persistenceMode = getPersistenceMode();

  return {
    urlConfigured,
    anonKeyConfigured,
    serviceRoleConfigured,
    ready,
    persistenceMode,
    authMode: ready ? 'Supabase Auth + PostgreSQL' : 'Local HMAC + scrypt (Supabase Unconfigured)',
    storageMode: ready ? 'Supabase Private Buckets' : 'Unavailable (Supabase Unconfigured)',
    databaseMode:
      persistenceMode === 'supabase_postgresql'
        ? 'Supabase PostgreSQL Ready'
        : persistenceMode === 'unavailable'
        ? 'Database Unavailable (Production Requires Supabase)'
        : 'Local JSON Dev Store (Non-Production)',
  };
}

export function getSupabaseAdminClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceRoleKey) {
    cachedAdminClient = null;
    cachedAdminUrl = '';
    cachedAdminKey = '';
    return null;
  }
  if (!cachedAdminClient || cachedAdminUrl !== url || cachedAdminKey !== serviceRoleKey) {
    cachedAdminUrl = url;
    cachedAdminKey = serviceRoleKey;
    cachedAdminClient = createClient(url, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }
  return cachedAdminClient;
}

function extractJwtClaims(token: string): { exp?: number; jti?: string; session_id?: string } {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return {};
    const parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      exp?: unknown;
      jti?: unknown;
      session_id?: unknown;
    };
    return {
      exp: typeof parsed.exp === 'number' ? parsed.exp : undefined,
      jti: typeof parsed.jti === 'string' ? parsed.jti : undefined,
      session_id: typeof parsed.session_id === 'string' ? parsed.session_id : undefined,
    };
  } catch {
    return {};
  }
}

export async function verifySupabasePassword(
  email: string,
  password: string
): Promise<{
  ok: boolean;
  userId?: string;
  email?: string;
  accessToken?: string;
  error?: string;
}> {
  const url = process.env.SUPABASE_URL?.trim();
  const apiKey =
    process.env.SUPABASE_ANON_KEY?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !apiKey) {
    return { ok: false, error: 'Supabase Auth is not configured.' };
  }

  try {
    const base = url.replace(/\/+$/, '');
    const resp = await fetch(`${base}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        apikey: apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password }),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      access_token?: string;
      user?: { id?: string; email?: string };
      error_description?: string;
      msg?: string;
    };
    if (!resp.ok || !data.user?.id || !data.access_token) {
      return {
        ok: false,
        error: data.error_description || data.msg || 'Invalid email or password.',
      };
    }
    return {
      ok: true,
      userId: data.user.id,
      email: (data.user.email || email).toLowerCase(),
      accessToken: data.access_token,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach Supabase authentication service.',
    };
  }
}

export async function verifySupabaseJwt(token: string): Promise<AuthTokenPayload | null> {
  const client = getSupabaseAdminClient();
  if (!client || !token) return null;

  try {
    const { data, error } = await client.auth.getUser(token);
    if (error || !data.user || !data.user.email) return null;

    const userId = data.user.id;
    let role: UserRole = 'customer';

    const { data: staffRow, error: staffErr } = await client
      .from('staff')
      .select('*')
      .eq('id', userId)
      .maybeSingle();

    if (staffErr) return null;

    if (staffRow) {
      const accountStatus = typeof staffRow.account_status === 'string' ? staffRow.account_status : 'active';
      if (staffRow.active === false || accountStatus !== 'active') return null;
      role = staffRow.role as UserRole;
    } else {
      const { data: custRow, error: custErr } = await client
        .from('customers')
        .select('*')
        .eq('id', userId)
        .maybeSingle();
      if (custErr || !custRow) return null;
      const accountStatus = typeof custRow.account_status === 'string' ? custRow.account_status : 'active';
      if (custRow.active === false || accountStatus !== 'active') return null;
    }

    const claims = extractJwtClaims(token);
    const tokenDigest = crypto.createHash('sha256').update(token).digest('hex');

    return {
      sub: userId,
      email: data.user.email.toLowerCase(),
      role,
      exp: claims.exp ?? Math.floor(Date.now() / 1000) + 3600,
      jti: claims.jti || claims.session_id || tokenDigest,
    };
  } catch {
    return null;
  }
}

export const EXPECTED_LATEST_MIGRATION = '0007_reconcile_auth_and_persistence';

export async function testSupabaseLiveConnection(): Promise<{
  connected: boolean;
  status: 'connected' | 'not_configured' | 'schema_incomplete' | 'error';
  message: string;
  migrationVersion: string;
  migrationVerified: boolean;
  tablesChecked: Record<string, boolean>;
  columnsChecked: Record<string, boolean>;
  rpcChecked: Record<string, boolean>;
  bucketsChecked: Record<string, boolean>;
  latencyMs: number;
}> {
  const start = Date.now();
  const client = getSupabaseAdminClient();
  if (!client) {
    return {
      connected: false,
      status: 'not_configured',
      message:
        'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not configured in server environment variables.',
      migrationVersion: EXPECTED_LATEST_MIGRATION,
      migrationVerified: false,
      tablesChecked: {},
      columnsChecked: {},
      rpcChecked: {},
      bucketsChecked: {},
      latencyMs: Date.now() - start,
    };
  }

  const requiredTables = [
    'customers',
    'staff',
    'facilities',
    'drivers',
    'shipping_rates',
    'zone_multipliers',
    'compliance_rules',
    'shipments',
    'tracking_events',
    'delivery_assignments',
    'invoices',
    'payments',
    'support_tickets',
    'saved_addresses',
    'notifications',
    'audit_logs',
    'facility_transfers',
    'pickups',
    'cargo_manifests',
    'payment_webhook_events',
    'payment_audit_logs',
    'notification_logs',
    'app_bootstrap_state',
    'auth_revoked_tokens',
    'password_reset_tokens',
    'email_verification_tokens',
    'login_attempts',
    'newsletter_subscribers',
    'contact_inquiries',
    'app_schema_versions',
  ];

  const tablesChecked: Record<string, boolean> = {};
  const columnsChecked: Record<string, boolean> = {};
  const rpcChecked: Record<string, boolean> = {
    verify_ninecargo_schema_readiness: false,
    acquire_super_admin_bootstrap: false,
  };
  const bucketsChecked: Record<string, boolean> = {
    [SERVER_BRAND.storageBuckets.documents]: false,
    [SERVER_BRAND.storageBuckets.images]: false,
  };

  try {
    for (const table of requiredTables) {
      const { error } = await client.from(table).select('*', { count: 'exact', head: true });
      tablesChecked[table] = !error;
    }

    const requiredColumnProbes: Array<{ key: string; table: string; selectCols: string }> = [
      { key: 'customers(email_verified,active,account_status)', table: 'customers', selectCols: 'email_verified,active,account_status' },
      { key: 'staff(active,account_status,phone,country)', table: 'staff', selectCols: 'active,account_status,phone,country' },
      { key: 'invoices(tracking_number,customer_name,customer_email)', table: 'invoices', selectCols: 'tracking_number,customer_name,customer_email' },
    ];
    for (const probe of requiredColumnProbes) {
      const { error } = await client.from(probe.table).select(probe.selectCols, { head: true });
      columnsChecked[probe.key] = !error;
    }

    let migrationRecorded = false;
    if (tablesChecked.app_schema_versions) {
      const { data: versionRow, error: verErr } = await client
        .from('app_schema_versions')
        .select('version')
        .eq('version', EXPECTED_LATEST_MIGRATION)
        .maybeSingle();
      migrationRecorded = !verErr && Boolean(versionRow?.version === EXPECTED_LATEST_MIGRATION);
    }

    let rpcMissingTables: string[] = [];
    let rpcMissingColumns: string[] = [];
    const { data: readinessData, error: readinessErr } = await client.rpc('verify_ninecargo_schema_readiness');
    if (!readinessErr && readinessData && typeof readinessData === 'object') {
      const r = readinessData as {
        ready?: boolean;
        bootstrap_rpc_ready?: boolean;
        migration_applied?: boolean;
        missing_tables?: string[];
        missing_columns?: string[];
      };
      rpcChecked.verify_ninecargo_schema_readiness = Boolean(r.ready);
      rpcChecked.acquire_super_admin_bootstrap = Boolean(r.bootstrap_rpc_ready);
      if (r.migration_applied) migrationRecorded = true;
      if (Array.isArray(r.missing_tables)) rpcMissingTables = r.missing_tables;
      if (Array.isArray(r.missing_columns)) rpcMissingColumns = r.missing_columns;
    }

    const { data: buckets, error: bucketError } = await client.storage.listBuckets();
    if (!bucketError && Array.isArray(buckets)) {
      for (const b of buckets) {
        if (b.id in bucketsChecked) {
          bucketsChecked[b.id] = true;
        }
      }
    }

    const missingTables = Array.from(
      new Set([
        ...Object.entries(tablesChecked)
          .filter(([, ok]) => !ok)
          .map(([name]) => name),
        ...rpcMissingTables,
      ])
    );
    const missingColumns = Array.from(
      new Set([
        ...Object.entries(columnsChecked)
          .filter(([, ok]) => !ok)
          .map(([name]) => name),
        ...rpcMissingColumns,
      ])
    );
    const missingBuckets = Object.entries(bucketsChecked)
      .filter(([, ok]) => !ok)
      .map(([name]) => name);

    const migrationVerified =
      migrationRecorded &&
      rpcChecked.verify_ninecargo_schema_readiness &&
      rpcChecked.acquire_super_admin_bootstrap;

    if (missingTables.length > 0 || missingColumns.length > 0 || missingBuckets.length > 0 || !migrationVerified) {
      return {
        connected: true,
        status: 'schema_incomplete',
        message: `Connected to Supabase, but schema/migration reconciliation is incomplete. Expected migration: ${EXPECTED_LATEST_MIGRATION}. Missing tables: [${missingTables.join(', ')}]. Missing columns: [${missingColumns.join(', ')}]. Missing buckets: [${missingBuckets.join(', ')}]. Bootstrap RPC ready: ${rpcChecked.acquire_super_admin_bootstrap}. Execute supabase/migrations/0007_reconcile_auth_and_persistence.sql.`,
        migrationVersion: EXPECTED_LATEST_MIGRATION,
        migrationVerified,
        tablesChecked,
        columnsChecked,
        rpcChecked,
        bucketsChecked,
        latencyMs: Date.now() - start,
      };
    }

    return {
      connected: true,
      status: 'connected',
      message: `Verified live Supabase PostgreSQL schema (${requiredTables.length} tables), migration ${EXPECTED_LATEST_MIGRATION}, atomic bootstrap RPCs, and private Storage buckets.`,
      migrationVersion: EXPECTED_LATEST_MIGRATION,
      migrationVerified: true,
      tablesChecked,
      columnsChecked,
      rpcChecked,
      bucketsChecked,
      latencyMs: Date.now() - start,
    };
  } catch (err: unknown) {
    return {
      connected: false,
      status: 'error',
      message: err instanceof Error ? err.message : 'Supabase connection test failed.',
      migrationVersion: EXPECTED_LATEST_MIGRATION,
      migrationVerified: false,
      tablesChecked,
      columnsChecked,
      rpcChecked,
      bucketsChecked,
      latencyMs: Date.now() - start,
    };
  }
}

export async function uploadShipmentFileToStorage(params: {
  bucket: 'loadbaze-documents' | 'loadbaze-shipment-images';
  objectPath: string;
  contentType: string;
  buffer: Buffer;
}): Promise<{ ok: boolean; path?: string; error?: string }> {
  const client = getSupabaseAdminClient();
  if (!client) {
    return {
      ok: false,
      error: 'Supabase Storage is not configured (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY unset).',
    };
  }

  const { data, error } = await client.storage
    .from(params.bucket)
    .upload(params.objectPath, params.buffer, {
      contentType: params.contentType,
      upsert: true,
    });

  if (error) {
    return { ok: false, error: error.message };
  }
  return { ok: true, path: data.path };
}

export async function createSignedShipmentFileUrl(params: {
  bucket: 'loadbaze-documents' | 'loadbaze-shipment-images';
  objectPath: string;
  expiresInSeconds?: number;
}): Promise<{ ok: boolean; signedUrl?: string; error?: string }> {
  const client = getSupabaseAdminClient();
  if (!client) {
    return {
      ok: false,
      error: 'Supabase Storage is not configured.',
    };
  }

  const { data, error } = await client.storage
    .from(params.bucket)
    .createSignedUrl(params.objectPath, params.expiresInSeconds ?? 600);

  if (error || !data?.signedUrl) {
    return { ok: false, error: error?.message || 'Unable to generate signed URL.' };
  }
  return { ok: true, signedUrl: data.signedUrl };
}
