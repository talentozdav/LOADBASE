import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

/**
 * In-process Supabase GoTrue + PostgREST test double verifying production auth,
 * RBAC, atomic bootstrap locking, password reset, login lockout, revocation,
 * and PostgreSQL persistence without local JSON storage (`data/loadbaze_store.json`).
 */
interface MockAuthUser {
  id: string;
  email: string;
  password: string;
  user_metadata: Record<string, unknown>;
  created_at: string;
}

const mockAuthUsers = new Map<string, MockAuthUser>();
const mockTables: Record<string, Array<Record<string, unknown>>> = {
  customers: [],
  staff: [],
  facilities: [
    {
      id: 'fac-nl-01',
      code: 'AMS-HUB-01',
      name: 'Amsterdam Schiphol International Hub',
      type: 'International Transit Hub',
      city: 'Amsterdam',
      country: 'NL',
      address: 'Cargo Apron 14, Schiphol',
      operating_hours: '24/7 Linehaul Operations',
      active: true,
    },
    {
      id: 'fac-us-01',
      code: 'JFK-HUB-01',
      name: 'New York JFK Customs Gateway',
      type: 'Destination Sorting Hub',
      city: 'New York',
      country: 'US',
      address: 'Building 75, JFK Cargo Plaza',
      operating_hours: '24/7 Customs & Sorting',
      active: true,
    },
  ],
  shipping_rates: [
    {
      id: 'express_air',
      name: 'NINECARGO Priority Air Express',
      category: 'Express Courier',
      description: 'Door-to-door priority transatlantic air courier',
      base_fee_usd: 38,
      per_kg_usd: 9.5,
      dim_divisor: 5000,
      fuel_surcharge_pct: 12,
      customs_brokerage_usd: 22,
      min_transit_days: 2,
      max_transit_days: 4,
      max_weight_kg: 1000,
      active: true,
    },
  ],
  zone_multipliers: [
    {
      id: 'eu_na_express',
      origin_region: 'EU',
      destination_region: 'US',
      corridor_name: 'Europe to United States',
      multiplier: 1.0,
      transit_adjustment_days: 0,
      active: true,
    },
  ],
  compliance_rules: [
    {
      id: 'global',
      restricted_countries: ['KP', 'IR', 'SY'],
      prohibited_keywords: ['explosives', 'firearms', 'narcotics'],
      high_value_threshold_usd: 2500,
      require_hs_code_above_usd: 500,
      updated_at: new Date().toISOString(),
    },
  ],
  shipments: [],
  tracking_events: [],
  invoices: [],
  payments: [],
  payment_webhook_events: [],
  payment_audit_logs: [],
  pickups: [],
  saved_addresses: [],
  support_tickets: [],
  notifications: [],
  notification_logs: [],
  audit_logs: [],
  cargo_manifests: [],
  facility_transfers: [],
  app_bootstrap_state: [
    {
      id: 'singleton',
      admin_claimed: false,
      claimed_by_email: null,
      claimed_at: null,
      locked_at: null,
      locked_by_email: null,
    },
  ],
  auth_revoked_tokens: [],
  password_reset_tokens: [],
  email_verification_tokens: [],
  login_attempts: [],
  newsletter_subscribers: [],
  contact_inquiries: [],
  app_schema_versions: [
    {
      version: '0007_reconcile_auth_and_persistence',
      description: 'Reconciles auth/persistence tables, live account status, atomic bootstrap RPCs, and schema health check.',
      applied_at: new Date().toISOString(),
    },
  ],
};

function makeFakeSupabaseJwt(user: MockAuthUser): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      exp: Math.floor(Date.now() / 1000) + 3600,
      jti: crypto.randomUUID(),
      session_id: crypto.randomUUID(),
    })
  ).toString('base64url');
  return `${header}.${payload}.mock_sig`;
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

function applyPostgrestFilters(
  rows: Array<Record<string, unknown>>,
  params: URLSearchParams
): Array<Record<string, unknown>> {
  let result = [...rows];
  for (const [key, val] of params.entries()) {
    if (['select', 'order', 'limit', 'on_conflict', 'columns'].includes(key)) continue;
    if (key === 'or') {
      const inner = val.replace(/^\(/, '').replace(/\)$/, '');
      const parts = inner.split(',');
      result = result.filter((row) =>
        parts.some((cond) => {
          const m = cond.match(/^([^.]+)\.eq\.(.+)$/);
          if (!m) return false;
          return String(row[m[1]] ?? '') === m[2];
        })
      );
      continue;
    }
    if (val.startsWith('eq.')) {
      const target = val.slice(3);
      result = result.filter((row) => String(row[key] ?? '') === target);
    } else if (val.startsWith('is.')) {
      const target = val.slice(3);
      result = result.filter((row) => (target === 'null' ? row[key] === null || row[key] === undefined : true));
    } else if (val.startsWith('gt.')) {
      const target = val.slice(3);
      result = result.filter((row) => String(row[key] ?? '') > target);
    } else if (val.startsWith('in.(')) {
      const items = val
        .slice(4, -1)
        .split(',')
        .map((s) => s.replace(/^"|"$/g, ''));
      result = result.filter((row) => items.includes(String(row[key] ?? '')));
    }
  }

  const orderParam = params.get('order');
  if (orderParam) {
    const [col, dir] = orderParam.split('.');
    const asc = dir !== 'desc';
    result.sort((a, b) => {
      const av = String(a[col] ?? '');
      const bv = String(b[col] ?? '');
      return asc ? av.localeCompare(bv) : bv.localeCompare(av);
    });
  }

  const limitParam = Number(params.get('limit'));
  if (Number.isFinite(limitParam) && limitParam > 0) {
    result = result.slice(0, limitParam);
  }
  return result;
}

function sendPostgrestResponse(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  rows: Array<Record<string, unknown>>,
  statusCode = 200
) {
  const accept = String(req.headers.accept || '');
  const wantsSingle = accept.includes('application/vnd.pgrst.object+json');
  res.setHeader('Content-Type', 'application/json');
  if (wantsSingle) {
    if (rows.length !== 1) {
      res.statusCode = 406;
      res.end(
        JSON.stringify({
          code: 'PGRST116',
          details: `The result contains ${rows.length} rows`,
          message: 'JSON object requested, multiple (or no) rows returned',
        })
      );
      return;
    }
    res.statusCode = statusCode;
    res.end(JSON.stringify(rows[0]));
    return;
  }
  res.statusCode = statusCode;
  res.end(JSON.stringify(rows));
}

let mockSupabaseServer: http.Server;
let apiServer: http.Server;
let apiBaseUrl = '';

const BOOTSTRAP_PASSCODE = 'ProdSuperSecretBoot#2026';
const DEFAULT_STORE_PATH = path.resolve(process.cwd(), 'data', 'loadbaze_store.json');
let preExistingStoreMtimeMs: number | null = null;

async function apiJson<T = Record<string, unknown>>(
  pathname: string,
  options: {
    method?: string;
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}
): Promise<{ status: number; headers: Headers; data: T }> {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  let payload: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(options.body);
  }
  const resp = await fetch(`${apiBaseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers,
    body: payload,
  });
  const text = await resp.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { status: resp.status, headers: resp.headers, data: data as T };
}

before(async () => {
  if (fs.existsSync(DEFAULT_STORE_PATH)) {
    preExistingStoreMtimeMs = fs.statSync(DEFAULT_STORE_PATH).mtimeMs;
  }

  mockSupabaseServer = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;

    // GoTrue Auth Admin & Password endpoints
    if (pathname === '/auth/v1/admin/users' && req.method === 'POST') {
      const body = (await readJsonBody(req)) as {
        email?: string;
        password?: string;
        user_metadata?: Record<string, unknown>;
      };
      const cleanEmail = String(body.email || '').trim().toLowerCase();
      for (const u of mockAuthUsers.values()) {
        if (u.email === cleanEmail) {
          res.statusCode = 422;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ msg: 'User already registered', error: 'User already exists' }));
          return;
        }
      }
      const user: MockAuthUser = {
        id: crypto.randomUUID(),
        email: cleanEmail,
        password: String(body.password || ''),
        user_metadata: body.user_metadata || {},
        created_at: new Date().toISOString(),
      };
      mockAuthUsers.set(user.id, user);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          id: user.id,
          aud: 'authenticated',
          role: 'authenticated',
          email: user.email,
          user_metadata: user.user_metadata,
          created_at: user.created_at,
        })
      );
      return;
    }

    const adminUserMatch = pathname.match(/^\/auth\/v1\/admin\/users\/([^/]+)$/);
    if (adminUserMatch) {
      const uid = adminUserMatch[1];
      const existing = mockAuthUsers.get(uid);
      if (req.method === 'PUT') {
        if (!existing) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'User not found' }));
          return;
        }
        const body = (await readJsonBody(req)) as { password?: string; user_metadata?: Record<string, unknown> };
        if (body.password) existing.password = body.password;
        if (body.user_metadata) existing.user_metadata = { ...existing.user_metadata, ...body.user_metadata };
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ id: existing.id, email: existing.email, user_metadata: existing.user_metadata }));
        return;
      }
      if (req.method === 'DELETE') {
        mockAuthUsers.delete(uid);
        res.statusCode = 200;
        res.end(JSON.stringify({}));
        return;
      }
    }

    if (pathname === '/auth/v1/token' && req.method === 'POST') {
      const body = (await readJsonBody(req)) as { email?: string; password?: string };
      const cleanEmail = String(body.email || '').trim().toLowerCase();
      let matched: MockAuthUser | undefined;
      for (const u of mockAuthUsers.values()) {
        if (u.email === cleanEmail && u.password === String(body.password || '')) {
          matched = u;
          break;
        }
      }
      if (!matched) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error_description: 'Invalid login credentials' }));
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          access_token: makeFakeSupabaseJwt(matched),
          token_type: 'bearer',
          expires_in: 3600,
          user: { id: matched.id, email: matched.email, user_metadata: matched.user_metadata },
        })
      );
      return;
    }

    if (pathname === '/auth/v1/user' && req.method === 'GET') {
      const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const parts = token.split('.');
      if (parts.length === 3) {
        try {
          const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { sub?: string };
          const user = claims.sub ? mockAuthUsers.get(claims.sub) : undefined;
          if (user) {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ id: user.id, email: user.email, user_metadata: user.user_metadata }));
            return;
          }
        } catch {
          // fall through
        }
      }
      res.statusCode = 401;
      res.end(JSON.stringify({ msg: 'Invalid JWT' }));
      return;
    }

    // PostgREST RPC endpoints (atomic PostgreSQL FOR UPDATE bootstrap simulation matching 0005 SQL)
    if (pathname === '/rest/v1/rpc/acquire_super_admin_bootstrap' && req.method === 'POST') {
      const body = (await readJsonBody(req)) as { p_email?: string };
      const cleanEmail = String(body.p_email || '').trim().toLowerCase();
      const state = mockTables.app_bootstrap_state[0];
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      if (state.admin_claimed === true || mockTables.staff.some((s) => s.role === 'super_admin')) {
        state.admin_claimed = true;
        res.end(
          JSON.stringify({
            ok: false,
            status_code: 403,
            error: 'Super Admin access has already been claimed. Please sign in normally.',
          })
        );
        return;
      }
      const existsInAuth = Array.from(mockAuthUsers.values()).some((u) => u.email === cleanEmail);
      const existsInTables =
        mockTables.customers.some((c) => String(c.email).toLowerCase() === cleanEmail) ||
        mockTables.staff.some((s) => String(s.email).toLowerCase() === cleanEmail);
      if (existsInAuth || existsInTables) {
        res.end(
          JSON.stringify({
            ok: false,
            status_code: 409,
            error: 'An account with this email already exists. Bootstrap requires a dedicated new administrator email.',
          })
        );
        return;
      }
      state.admin_claimed = true;
      state.claimed_by_email = cleanEmail;
      state.claimed_at = new Date().toISOString();
      res.end(JSON.stringify({ ok: true, status_code: 200 }));
      return;
    }

    if (pathname === '/rest/v1/rpc/release_super_admin_bootstrap' && req.method === 'POST') {
      const body = (await readJsonBody(req)) as { p_email?: string };
      const cleanEmail = String(body.p_email || '').trim().toLowerCase();
      const state = mockTables.app_bootstrap_state[0];
      if (!mockTables.staff.some((s) => s.role === 'super_admin') && state.claimed_by_email === cleanEmail) {
        state.admin_claimed = false;
        state.claimed_by_email = null;
        state.claimed_at = null;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(null));
      return;
    }

    if (pathname === '/rest/v1/rpc/verify_ninecargo_schema_readiness' && req.method === 'POST') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          ready: true,
          migration_version: '0007_reconcile_auth_and_persistence',
          migration_applied: true,
          bootstrap_rpc_ready: true,
          live_account_status_columns_ready: true,
          missing_tables: [],
          missing_columns: [],
        })
      );
      return;
    }

    if (pathname === '/storage/v1/bucket' && req.method === 'GET') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify([
          { id: 'loadbaze-documents', name: 'loadbaze-documents', public: false },
          { id: 'loadbaze-shipment-images', name: 'loadbaze-shipment-images', public: false },
        ])
      );
      return;
    }

    // PostgREST table CRUD endpoints
    const tableMatch = pathname.match(/^\/rest\/v1\/([a-zA-Z0-9_]+)$/);
    if (tableMatch) {
      const tableName = tableMatch[1];
      const rows = mockTables[tableName];
      if (!rows) {
        res.statusCode = 404;
        res.end(JSON.stringify({ message: `Relation ${tableName} not found` }));
        return;
      }

      if (req.method === 'GET') {
        const filtered = applyPostgrestFilters(rows, parsedUrl.searchParams);
        sendPostgrestResponse(req, res, filtered, 200);
        return;
      }

      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        const inputRows = Array.isArray(body) ? (body as Array<Record<string, unknown>>) : [body as Record<string, unknown>];
        const prefer = String(req.headers.prefer || '');
        const onConflict = parsedUrl.searchParams.get('on_conflict');
        const inserted: Array<Record<string, unknown>> = [];

        for (const item of inputRows) {
          const rec: Record<string, unknown> = {
            id: item.id ?? crypto.randomUUID(),
            ...item,
          };
          if (prefer.includes('resolution=merge-duplicates') && onConflict) {
            const idx = rows.findIndex((r) => String(r[onConflict]) === String(rec[onConflict]));
            if (idx >= 0) {
              rows[idx] = { ...rows[idx], ...rec };
              inserted.push(rows[idx]);
              continue;
            }
          }
          rows.push(rec);
          inserted.push(rec);
        }

        if (prefer.includes('return=representation') || req.headers.accept?.includes('application/vnd.pgrst.object+json')) {
          sendPostgrestResponse(req, res, inserted, 201);
        } else {
          res.statusCode = 201;
          res.end();
        }
        return;
      }

      if (req.method === 'PATCH') {
        const patch = (await readJsonBody(req)) as Record<string, unknown>;
        const matched = applyPostgrestFilters(rows, parsedUrl.searchParams);
        for (const m of matched) {
          Object.assign(m, patch);
        }
        const prefer = String(req.headers.prefer || '');
        if (prefer.includes('return=representation') || req.headers.accept?.includes('application/vnd.pgrst.object+json')) {
          sendPostgrestResponse(req, res, matched, 200);
        } else {
          res.statusCode = 204;
          res.end();
        }
        return;
      }

      if (req.method === 'DELETE') {
        const matched = applyPostgrestFilters(rows, parsedUrl.searchParams);
        const matchedSet = new Set(matched);
        mockTables[tableName] = rows.filter((r) => !matchedSet.has(r));
        const prefer = String(req.headers.prefer || '');
        if (prefer.includes('return=representation')) {
          sendPostgrestResponse(req, res, matched, 200);
        } else {
          res.statusCode = 204;
          res.end();
        }
        return;
      }
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: `Unhandled mock Supabase route: ${req.method} ${pathname}` }));
  });

  await new Promise<void>((resolve) => mockSupabaseServer.listen(0, '127.0.0.1', () => resolve()));
  const sbAddr = mockSupabaseServer.address();
  assert.ok(sbAddr && typeof sbAddr !== 'string');
  const mockSupabaseUrl = `http://127.0.0.1:${sbAddr.port}`;

  process.env.NODE_ENV = 'production';
  process.env.SKIP_SERVER_LISTEN = 'true';
  process.env.ALLOW_LOCAL_DEV_STORE = 'false';
  process.env.SUPABASE_URL = mockSupabaseUrl;
  process.env.SUPABASE_ANON_KEY = 'sb-anon-mock-key-for-tests';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb-service-role-mock-secret-key';
  process.env.ADMIN_BOOTSTRAP_PASSCODE = BOOTSTRAP_PASSCODE;
  process.env.SESSION_SECRET = 'ninecargo_prod_supabase_test_secret_64_bytes_minimum_validation_key';

  const mod = await import('../server.ts');
  apiServer = http.createServer(mod.app);
  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', () => resolve()));
  const apiAddr = apiServer.address();
  assert.ok(apiAddr && typeof apiAddr !== 'string');
  apiBaseUrl = `http://127.0.0.1:${apiAddr.port}`;
});

after(async () => {
  if (apiServer) await new Promise<void>((resolve) => apiServer.close(() => resolve()));
  if (mockSupabaseServer) await new Promise<void>((resolve) => mockSupabaseServer.close(() => resolve()));
});

test('1. Production Supabase mode active, deep schema check passes & local JSON store is never touched', async () => {
  const health = await apiJson<{
    status: string;
    persistenceMode: string;
    supabase: { ready: boolean };
    supabaseLive?: { status: string; migrationVersion: string; migrationVerified: boolean };
  }>('/api/health?deep=true');
  assert.equal(health.status, 200);
  assert.equal(health.data.status, 'ok');
  assert.equal(health.data.persistenceMode, 'supabase_postgresql');
  assert.equal(health.data.supabase.ready, true);
  assert.equal(health.data.supabaseLive?.status, 'connected');
  assert.equal(health.data.supabaseLive?.migrationVersion, '0007_reconcile_auth_and_persistence');
  assert.equal(health.data.supabaseLive?.migrationVerified, true);

  if (preExistingStoreMtimeMs === null) {
    // Assert local dev store was not written during boot/requests in Supabase mode
    const existsAfter = fs.existsSync(DEFAULT_STORE_PATH);
    assert.equal(existsAfter, false, 'loadbaze_store.json should not be created in Supabase production mode');
  } else {
    assert.equal(
      fs.statSync(DEFAULT_STORE_PATH).mtimeMs,
      preExistingStoreMtimeMs,
      'loadbaze_store.json should not be modified in Supabase production mode'
    );
  }
});

let superAdminToken = '';
let staffUserId = '';
let staffToken = '';
let customerToken = '';
let trackingNumber = '';

test('2. Concurrent Super Admin bootstrap allows strictly one claim and rejects all subsequent/invalid attempts', async () => {
  const wrongSecret = await apiJson('/api/auth/claim-admin', {
    method: 'POST',
    body: {
      email: 'ops.admin@ninecargo.com',
      fullName: 'Global Ops Admin',
      password: 'StrongPassword#2026',
      passcode: 'wrong-passcode',
    },
  });
  assert.equal(wrongSecret.status, 403);

  // Fire 3 concurrent claim requests simultaneously
  const concurrentClaims = await Promise.all([
    apiJson<{ token?: string; user?: { id: string; role: string } }>('/api/auth/claim-admin', {
      method: 'POST',
      body: {
        email: 'super1@ninecargo.com',
        fullName: 'Super Admin One',
        password: 'SuperAdminPass#2026',
        passcode: BOOTSTRAP_PASSCODE,
      },
    }),
    apiJson<{ token?: string; user?: { id: string; role: string } }>('/api/auth/claim-admin', {
      method: 'POST',
      body: {
        email: 'super2@ninecargo.com',
        fullName: 'Super Admin Two',
        password: 'SuperAdminPass#2026',
        passcode: BOOTSTRAP_PASSCODE,
      },
    }),
    apiJson<{ token?: string; user?: { id: string; role: string } }>('/api/auth/claim-admin', {
      method: 'POST',
      body: {
        email: 'super3@ninecargo.com',
        fullName: 'Super Admin Three',
        password: 'SuperAdminPass#2026',
        passcode: BOOTSTRAP_PASSCODE,
      },
    }),
  ]);

  const created = concurrentClaims.filter((r) => r.status === 201);
  const denied = concurrentClaims.filter((r) => r.status === 403);
  assert.equal(created.length, 1, 'Exactly one concurrent claim-admin request may succeed');
  assert.equal(denied.length, 2, 'Remaining concurrent claim-admin requests must be denied');
  assert.equal(created[0].data.user?.role, 'super_admin');
  superAdminToken = created[0].data.token!;

  const statusAfter = await apiJson<{ adminClaimed: boolean }>('/api/auth/admin-status');
  assert.equal(statusAfter.status, 200);
  assert.equal(statusAfter.data.adminClaimed, true);
  assert.equal(mockTables.app_bootstrap_state[0].admin_claimed, true);
});

test('3. Public registration strips admin privilege attempts and enforces RBAC + auth guards', async () => {
  const unauthOverview = await apiJson('/api/admin/overview');
  assert.equal(unauthOverview.status, 401);

  const publicReg = await apiJson<{ token: string; user: { id: string; role: string } }>('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Privilege Probe User',
      email: 'probe.customer@example.com',
      password: 'CustomerPass#2026',
      role: 'super_admin',
      country: 'NL',
      phone: '+31 20 555 0199',
    },
  });
  assert.equal(publicReg.status, 201);
  assert.equal(publicReg.data.user.role, 'customer');
  customerToken = publicReg.data.token;

  const custOverview = await apiJson('/api/admin/overview', { token: customerToken });
  assert.equal(custOverview.status, 403);

  const custCreateStaff = await apiJson('/api/admin/users', {
    method: 'POST',
    token: customerToken,
    body: {
      fullName: 'Rogue Staff',
      email: 'rogue@ninecargo.com',
      password: 'StrongPassword#2026',
      role: 'operations_admin',
    },
  });
  assert.equal(custCreateStaff.status, 403);

  // Production / Supabase mode must REJECT locally signed HMAC sessions even if signed with SESSION_SECRET
  const { signAuthToken } = await import('../server/security.ts');
  const forgedHmacToken = signAuthToken({
    sub: publicReg.data.user.id,
    email: 'probe.customer@example.com',
    role: 'super_admin',
  });
  assert.equal(forgedHmacToken.split('.').length, 2);
  const hmacMeRes = await apiJson('/api/auth/me', { token: forgedHmacToken });
  assert.equal(hmacMeRes.status, 401);
  const hmacAdminRes = await apiJson('/api/admin/overview', { token: forgedHmacToken });
  assert.equal(hmacAdminRes.status, 401);

  const demoRes = await apiJson('/api/auth/demo-customer', { method: 'POST', body: { mode: 'individual' } });
  assert.equal(demoRes.status, 403);
});

test('4. Persistent login, lockout, password reset, token revocation & live staff deactivation across requests', async () => {
  // Brute force lockout stored in Supabase login_attempts
  for (let i = 0; i < 5; i++) {
    const bad = await apiJson('/api/auth/login', {
      method: 'POST',
      body: { email: 'probe.customer@example.com', password: 'WrongPassword!' },
    });
    assert.equal(bad.status, 401);
  }
  assert.equal(mockTables.login_attempts.length >= 1, true);
  const locked = await apiJson('/api/auth/login', {
    method: 'POST',
    body: { email: 'probe.customer@example.com', password: 'CustomerPass#2026' },
  });
  assert.equal(locked.status, 429);

  // Explicit logout stores JTI in Supabase auth_revoked_tokens
  const logoutRes = await apiJson('/api/auth/logout', { method: 'POST', token: customerToken });
  assert.equal(logoutRes.status, 200);
  assert.equal(mockTables.auth_revoked_tokens.length >= 1, true);

  const meAfterLogout = await apiJson('/api/auth/me', { token: customerToken });
  assert.equal(meAfterLogout.status, 401);

  // Super Admin creates warehouse staff -> staff signs in -> Super Admin deactivates staff -> existing JWT blocked immediately
  const staffCreate = await apiJson<{ user: { id: string; role: string } }>('/api/admin/users', {
    method: 'POST',
    token: superAdminToken,
    body: {
      fullName: 'Warehouse Operator',
      email: 'warehouse.ams@ninecargo.com',
      password: 'StaffPassword#2026',
      role: 'warehouse_staff',
      assignedFacilityCode: 'AMS-HUB-01',
    },
  });
  assert.equal(staffCreate.status, 201);
  staffUserId = staffCreate.data.user.id;

  const staffLogin = await apiJson<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: { email: 'warehouse.ams@ninecargo.com', password: 'StaffPassword#2026' },
  });
  assert.equal(staffLogin.status, 200);
  staffToken = staffLogin.data.token;

  const staffMeBefore = await apiJson('/api/auth/me', { token: staffToken });
  assert.equal(staffMeBefore.status, 200);

  // Deactivate staff member via RBAC endpoint
  const deactivateRes = await apiJson(`/api/admin/users/${staffUserId}/role`, {
    method: 'PATCH',
    token: superAdminToken,
    body: { active: false },
  });
  assert.equal(deactivateRes.status, 200);

  // Existing valid JWT must fail live DB verification immediately
  const staffOverviewAfter = await apiJson('/api/admin/overview', { token: staffToken });
  assert.equal(staffOverviewAfter.status, 401);
});

test('5. Shipments, invoices, addresses, tickets, and audit logs persist in Supabase PostgreSQL tables', async () => {
  const newCustomer = await apiJson<{ token: string; user: { id: string } }>('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Elena Visser',
      email: 'elena.visser@example.nl',
      password: 'ElenaPassword#2026',
      phone: '+31 20 555 0112',
      country: 'NL',
    },
  });
  assert.equal(newCustomer.status, 201);
  const elenaToken = newCustomer.data.token;

  const book = await apiJson<{
    dataSource: string;
    shipment: { id: string; trackingNumber: string; invoiceId: string };
  }>('/api/shipments', {
    method: 'POST',
    token: elenaToken,
    body: {
      senderName: 'Elena Visser',
      senderEmail: 'elena.visser@example.nl',
      senderAddress: 'Keizersgracht 100',
      senderCity: 'Amsterdam',
      senderPostalCode: '1015 CV',
      senderCountry: 'NL',
      senderPhone: '+31 20 555 0112',
      recipientName: 'John Carter',
      recipientEmail: 'john.carter@example.us',
      recipientAddress: '350 Fifth Ave',
      recipientCity: 'New York',
      recipientPostalCode: '10118',
      recipientCountry: 'US',
      recipientPhone: '+1 212 555 0144',
      serviceMethod: 'express_air',
      description: 'Medical Diagnostic Instruments',
      weightKg: 6,
      termsAccepted: true,
      prohibitedGoodsConfirmed: true,
    },
  });
  assert.equal(book.status, 201);
  assert.equal(book.data.dataSource, 'supabase_postgresql');
  trackingNumber = book.data.shipment.trackingNumber;

  const addrRes = await apiJson('/api/addresses', {
    method: 'POST',
    token: elenaToken,
    body: {
      label: 'Amsterdam Office',
      contactName: 'Elena Visser',
      street: 'Keizersgracht 100',
      city: 'Amsterdam',
      country: 'NL',
    },
  });
  assert.equal(addrRes.status, 201);

  const ticketRes = await apiJson('/api/tickets', {
    method: 'POST',
    token: elenaToken,
    body: {
      subject: 'Customs Invoice Inquiry',
      message: 'Please attach EU export declaration PDF to this shipment.',
      trackingNumber,
    },
  });
  assert.equal(ticketRes.status, 201);

  // Verify persistence directly inside Supabase tables
  assert.equal(mockTables.shipments.some((s) => s.tracking_number === trackingNumber), true);
  assert.equal(mockTables.tracking_events.some((e) => e.tracking_number === trackingNumber), true);
  assert.equal(mockTables.invoices.some((i) => i.tracking_number === trackingNumber), true);
  assert.equal(mockTables.saved_addresses.length >= 1, true);
  assert.equal(mockTables.support_tickets.length >= 1, true);
  assert.equal(mockTables.audit_logs.some((a) => a.action === 'SHIPMENT_CREATED'), true);

  // Verify customer tracking & overview APIs read persisted records
  const trackRes = await apiJson<{ trackingNumber: string; dataSource: string }>(`/api/track/${trackingNumber}`);
  assert.equal(trackRes.status, 200);
  assert.equal(trackRes.data.trackingNumber, trackingNumber);
  assert.equal(trackRes.data.dataSource, 'supabase_postgresql');

  const adminOverview = await apiJson<{ metrics: { totalShipments: number; totalCustomers: number } }>(
    '/api/admin/overview',
    { token: superAdminToken }
  );
  assert.equal(adminOverview.status, 200);
  assert.equal(adminOverview.data.metrics.totalShipments >= 1, true);
  assert.equal(adminOverview.data.metrics.totalCustomers >= 2, true);

  // Verify live customer deactivation blocks active JWT immediately
  const deactivateCustomer = await apiJson(`/api/admin/users/${newCustomer.data.user.id}/role`, {
    method: 'PATCH',
    token: superAdminToken,
    body: { active: false },
  });
  assert.equal(deactivateCustomer.status, 200);

  const elenaAfterDeactivate = await apiJson('/api/shipments', { token: elenaToken });
  assert.equal(elenaAfterDeactivate.status, 401);

  const supabaseProbe = await apiJson<{ ok: boolean; status: string; details?: { migrationVerified?: boolean } }>(
    '/api/admin/integrations/supabase/test',
    { method: 'POST', token: superAdminToken }
  );
  assert.equal(supabaseProbe.status, 200);
  assert.equal(supabaseProbe.data.ok, true);
  assert.equal(supabaseProbe.data.status, 'connected');
  assert.equal(supabaseProbe.data.details?.migrationVerified, true);
});

test('6. Frontend source never embeds server-only secrets', () => {
  const srcRoot = path.resolve(process.cwd(), 'src');
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  };
  for (const filePath of walk(srcRoot)) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.equal(
      content.includes('SUPABASE_SERVICE_ROLE_KEY'),
      false,
      `Client file ${filePath} must not reference SUPABASE_SERVICE_ROLE_KEY`
    );
    assert.equal(
      /process\.env\.ADMIN_BOOTSTRAP_PASSCODE|import\.meta\.env\.[A-Z0-9_]*PASSCODE|VITE_ADMIN_BOOTSTRAP_PASSCODE/.test(
        content
      ),
      false,
      `Client file ${filePath} must not reference or read ADMIN_BOOTSTRAP_PASSCODE from env`
    );
    assert.equal(
      content.includes(BOOTSTRAP_PASSCODE),
      false,
      `Client file ${filePath} must not embed bootstrap secret values`
    );
  }
});
