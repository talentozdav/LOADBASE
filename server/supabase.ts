import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { UserRole } from '../src/types/logistics.ts';
import type { AuthTokenPayload } from './security.ts';

let cachedAdminClient: SupabaseClient | null = null;

export interface SupabaseConfigStatus {
  urlConfigured: boolean;
  anonKeyConfigured: boolean;
  serviceRoleConfigured: boolean;
  ready: boolean;
  authMode: 'Supabase Auth + Local Hybrid' | 'Local HMAC + scrypt (Supabase Unconfigured)';
  storageMode: 'Supabase Private Buckets' | 'Unavailable (Supabase Unconfigured)';
  databaseMode: 'Supabase PostgreSQL Ready' | 'Local JSON Fallback (Supabase Unconfigured)';
}

export function getSupabaseConfigStatus(): SupabaseConfigStatus {
  const urlConfigured = Boolean(process.env.SUPABASE_URL?.trim());
  const anonKeyConfigured = Boolean(process.env.SUPABASE_ANON_KEY?.trim() || process.env.VITE_SUPABASE_ANON_KEY?.trim());
  const serviceRoleConfigured = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
  const ready = urlConfigured && serviceRoleConfigured;

  return {
    urlConfigured,
    anonKeyConfigured,
    serviceRoleConfigured,
    ready,
    authMode: ready ? 'Supabase Auth + Local Hybrid' : 'Local HMAC + scrypt (Supabase Unconfigured)',
    storageMode: ready ? 'Supabase Private Buckets' : 'Unavailable (Supabase Unconfigured)',
    databaseMode: ready ? 'Supabase PostgreSQL Ready' : 'Local JSON Fallback (Supabase Unconfigured)',
  };
}

export function getSupabaseAdminClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceRoleKey) {
    return null;
  }
  if (!cachedAdminClient) {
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

export async function verifySupabaseJwt(token: string): Promise<AuthTokenPayload | null> {
  const client = getSupabaseAdminClient();
  if (!client || !token) return null;

  try {
    const { data, error } = await client.auth.getUser(token);
    if (error || !data.user || !data.user.email) return null;

    const userId = data.user.id;
    let role: UserRole = 'customer';

    const { data: staffRow } = await client
      .from('staff')
      .select('role, active')
      .eq('id', userId)
      .maybeSingle();

    if (staffRow && staffRow.active) {
      role = staffRow.role as UserRole;
    }

    return {
      sub: userId,
      email: data.user.email,
      role,
      exp: Math.floor(Date.now() / 1000) + 3600,
    };
  } catch {
    return null;
  }
}

export async function testSupabaseLiveConnection(): Promise<{
  connected: boolean;
  status: 'connected' | 'not_configured' | 'schema_incomplete' | 'error';
  message: string;
  tablesChecked: Record<string, boolean>;
  bucketsChecked: Record<string, boolean>;
  latencyMs: number;
}> {
  const start = Date.now();
  const client = getSupabaseAdminClient();
  if (!client) {
    return {
      connected: false,
      status: 'not_configured',
      message: 'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not configured in server environment variables.',
      tablesChecked: {},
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
    'shipments',
    'tracking_events',
    'delivery_assignments',
    'invoices',
    'payments',
    'support_tickets',
  ];

  const tablesChecked: Record<string, boolean> = {};
  const bucketsChecked: Record<string, boolean> = {
    'loadbaze-documents': false,
    'loadbaze-shipment-images': false,
  };

  try {
    for (const table of requiredTables) {
      const { error } = await client.from(table).select('*', { count: 'exact', head: true });
      tablesChecked[table] = !error;
    }

    const { data: buckets, error: bucketError } = await client.storage.listBuckets();
    if (!bucketError && Array.isArray(buckets)) {
      for (const b of buckets) {
        if (b.id in bucketsChecked) {
          bucketsChecked[b.id] = true;
        }
      }
    }

    const missingTables = Object.entries(tablesChecked)
      .filter(([, ok]) => !ok)
      .map(([name]) => name);
    const missingBuckets = Object.entries(bucketsChecked)
      .filter(([, ok]) => !ok)
      .map(([name]) => name);

    if (missingTables.length > 0 || missingBuckets.length > 0) {
      return {
        connected: true,
        status: 'schema_incomplete',
        message: `Connected to Supabase, but migration 0001_loadbaze_core.sql is incomplete. Missing tables: [${missingTables.join(', ')}]. Missing buckets: [${missingBuckets.join(', ')}].`,
        tablesChecked,
        bucketsChecked,
        latencyMs: Date.now() - start,
      };
    }

    return {
      connected: true,
      status: 'connected',
      message: 'Verified live Supabase PostgreSQL schema (all 11 core tables) and private Storage buckets.',
      tablesChecked,
      bucketsChecked,
      latencyMs: Date.now() - start,
    };
  } catch (err: unknown) {
    return {
      connected: false,
      status: 'error',
      message: err instanceof Error ? err.message : 'Supabase connection test failed.',
      tablesChecked,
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
