import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const HAS_LIVE_SUPABASE = Boolean(
  process.env.SUPABASE_URL?.trim() &&
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() &&
    process.env.SUPABASE_ANON_KEY?.trim()
);

let apiServer: http.Server | undefined;
let apiBaseUrl = '';

async function apiJson<T = Record<string, unknown>>(
  pathname: string,
  options: {
    method?: string;
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}
): Promise<{ status: number; data: T }> {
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
  return { status: resp.status, data: data as T };
}

before(async () => {
  if (!HAS_LIVE_SUPABASE) return;
  process.env.SKIP_SERVER_LISTEN = 'true';
  process.env.NODE_ENV = 'production';
  process.env.ALLOW_LOCAL_DEV_STORE = 'false';

  const mod = await import('../server.ts');
  apiServer = http.createServer(mod.app);
  await new Promise<void>((resolve) => apiServer!.listen(0, '127.0.0.1', () => resolve()));
  const addr = apiServer.address();
  assert.ok(addr && typeof addr !== 'string');
  apiBaseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (apiServer) {
    await new Promise<void>((resolve) => apiServer!.close(() => resolve()));
  }
});

test(
  'Live Supabase schema, migration 0007, auth JWT enforcement, revocation, live status & persistence',
  {
    skip: HAS_LIVE_SUPABASE
      ? false
      : 'Skipped: SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY are not set in this runtime.',
  },
  async () => {
    const { getSupabaseAdminClient, testSupabaseLiveConnection } = await import('../server/supabase.ts');
    const { signAuthToken } = await import('../server/security.ts');
    const client = getSupabaseAdminClient();
    assert.ok(client, 'Expected configured Supabase admin client');

    // 1. Live schema, tables, 0007 columns, readiness RPC & buckets check
    const conn = await testSupabaseLiveConnection();
    assert.equal(conn.connected, true, conn.message);
    assert.equal(conn.status, 'connected', conn.message);
    assert.equal(conn.migrationVerified, true, conn.message);
    assert.equal(conn.migrationVersion, '0007_reconcile_auth_and_persistence');

    const health = await apiJson<{ status: string; supabaseLive?: { status: string; migrationVerified: boolean } }>(
      '/api/health?deep=true'
    );
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');
    assert.equal(health.data.supabaseLive?.status, 'connected');
    assert.equal(health.data.supabaseLive?.migrationVerified, true);

    // 2. Verify atomic Super Admin bootstrap RPC exists and enforces single-claim semantics
    const { data: bootstrapRpcRes, error: bootstrapRpcErr } = await client.rpc('acquire_super_admin_bootstrap', {
      p_email: '',
    });
    assert.equal(bootstrapRpcErr, null, 'acquire_super_admin_bootstrap RPC should be callable by service_role');
    assert.equal((bootstrapRpcRes as { ok?: boolean })?.ok, false);

    // 3. Register temporary customer in live Supabase Auth + PostgreSQL, test session & cleanup
    const uniqueSuffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const testEmail = `live.verify.${uniqueSuffix}@ninecargo-test.invalid`;
    const testPassword = 'LiveVerifyPass#2026!';
    let createdUserId = '';

    try {
      const reg = await apiJson<{ token: string; user: { id: string; role: string } }>('/api/auth/register', {
        method: 'POST',
        body: {
          fullName: 'Live Integration Verifier',
          email: testEmail,
          password: testPassword,
          role: 'super_admin',
          country: 'NL',
          phone: '+31 20 555 0101',
        },
      });
      assert.equal(reg.status, 201);
      assert.equal(reg.data.user.role, 'customer');
      assert.equal(reg.data.token.split('.').length, 3, 'Production session must be a 3-part Supabase JWT');
      createdUserId = reg.data.user.id;

      // Reject locally signed HMAC tokens
      const hmacToken = signAuthToken({ sub: createdUserId, email: testEmail, role: 'super_admin' });
      const hmacMe = await apiJson('/api/auth/me', { token: hmacToken });
      assert.equal(hmacMe.status, 401);

      // Valid Supabase JWT passes /api/auth/me
      const meRes = await apiJson<{ user: { id: string; role: string } }>('/api/auth/me', { token: reg.data.token });
      assert.equal(meRes.status, 200);
      assert.equal(meRes.data.user.id, createdUserId);
      assert.equal(meRes.data.user.role, 'customer');

      // Live DB account deactivation immediately invalidates existing JWT
      await client
        .from('customers')
        .update({ active: false, account_status: 'deactivated' })
        .eq('id', createdUserId);
      const blockedMe = await apiJson('/api/auth/me', { token: reg.data.token });
      assert.equal(blockedMe.status, 401);

      // Re-activate and test explicit logout token revocation
      await client
        .from('customers')
        .update({ active: true, account_status: 'active' })
        .eq('id', createdUserId);
      const logout = await apiJson('/api/auth/logout', { method: 'POST', token: reg.data.token });
      assert.equal(logout.status, 200);
      const revokedMe = await apiJson('/api/auth/me', { token: reg.data.token });
      assert.equal(revokedMe.status, 401);
    } finally {
      if (createdUserId) {
        await client.from('email_verification_tokens').delete().eq('user_id', createdUserId);
        await client.from('auth_revoked_tokens').delete().eq('user_id', createdUserId);
        await client.from('customers').delete().eq('id', createdUserId);
        await client.auth.admin.deleteUser(createdUserId).catch(() => {});
      }
    }
  }
);
