import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

interface MockUser {
  id: string;
  email: string;
  password: string;
}

const mockAuthUsers = new Map<string, MockUser>();
const mockStaff: Array<Record<string, unknown>> = [];
const mockBootstrap = {
  id: 'singleton',
  admin_claimed: false,
  claimed_by_email: null as string | null,
  claimed_at: null as string | null,
};

function makeJwt(user: MockUser): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      exp: Math.floor(Date.now() / 1000) + 3600,
      jti: crypto.randomUUID(),
    })
  ).toString('base64url');
  return `${header}.${payload}.mock_sig`;
}

function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
      } catch {
        resolve({});
      }
    });
  });
}

let mockSb: http.Server;
let vercelServer: http.Server;
let baseUrl = '';
const BOOTSTRAP_PASSCODE = 'VercelBootPass#2026!';

before(async () => {
  mockSb = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = url.pathname;
    res.setHeader('Content-Type', 'application/json');

    if (p === '/auth/v1/admin/users' && req.method === 'POST') {
      const body = await readJson(req);
      const email = String(body.email || '').toLowerCase();
      const u: MockUser = { id: crypto.randomUUID(), email, password: String(body.password || '') };
      mockAuthUsers.set(u.id, u);
      res.statusCode = 200;
      res.end(JSON.stringify({ id: u.id, email: u.email, user_metadata: body.user_metadata || {} }));
      return;
    }

    if (p === '/auth/v1/token' && req.method === 'POST') {
      const body = await readJson(req);
      const email = String(body.email || '').toLowerCase();
      const pw = String(body.password || '');
      const matched = Array.from(mockAuthUsers.values()).find((u) => u.email === email && u.password === pw);
      if (!matched) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error_description: 'Invalid login credentials' }));
        return;
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ access_token: makeJwt(matched), user: { id: matched.id, email: matched.email } }));
      return;
    }

    if (p === '/auth/v1/user' && req.method === 'GET') {
      const tok = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const claims = JSON.parse(Buffer.from(tok.split('.')[1] || 'e30=', 'base64url').toString('utf8')) as { sub?: string };
      const u = claims.sub ? mockAuthUsers.get(claims.sub) : undefined;
      if (!u) {
        res.statusCode = 401;
        res.end(JSON.stringify({ msg: 'Invalid JWT' }));
        return;
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ id: u.id, email: u.email }));
      return;
    }

    if (p === '/rest/v1/rpc/acquire_super_admin_bootstrap' && req.method === 'POST') {
      const body = await readJson(req);
      const email = String(body.p_email || '').trim().toLowerCase();
      if (mockBootstrap.admin_claimed || mockStaff.some((s) => s.role === 'super_admin')) {
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: false, status_code: 403, error: 'Super Admin access has already been claimed.' }));
        return;
      }
      mockBootstrap.admin_claimed = true;
      mockBootstrap.claimed_by_email = email;
      mockBootstrap.claimed_at = new Date().toISOString();
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, status_code: 200 }));
      return;
    }

    if (p === '/rest/v1/app_bootstrap_state') {
      const accept = String(req.headers.accept || '');
      res.statusCode = 200;
      res.end(JSON.stringify(accept.includes('vnd.pgrst.object+json') ? mockBootstrap : [mockBootstrap]));
      return;
    }

    if (p === '/rest/v1/staff') {
      if (req.method === 'GET') {
        const idEq = url.searchParams.get('id')?.replace(/^eq\./, '');
        const rows = idEq ? mockStaff.filter((s) => s.id === idEq) : mockStaff;
        const wantsObj = String(req.headers.accept || '').includes('vnd.pgrst.object+json');
        if (wantsObj && rows.length !== 1) {
          res.statusCode = 406;
          res.end(JSON.stringify({ code: 'PGRST116' }));
          return;
        }
        res.statusCode = 200;
        res.end(JSON.stringify(wantsObj ? rows[0] : rows));
        return;
      }
      if (req.method === 'POST') {
        const body = await readJson(req);
        const rec = { ...body };
        mockStaff.push(rec);
        res.statusCode = 201;
        res.end(JSON.stringify(rec));
        return;
      }
    }

    if (p === '/rest/v1/audit_logs' && req.method === 'POST') {
      res.statusCode = 201;
      res.end();
      return;
    }

    if (p === '/rest/v1/login_attempts') {
      res.statusCode = req.method === 'GET' ? 200 : 204;
      res.end(req.method === 'GET' ? JSON.stringify([]) : '');
      return;
    }

    if (p === '/rest/v1/auth_revoked_tokens' && req.method === 'GET') {
      res.statusCode = 406;
      res.end(JSON.stringify({ code: 'PGRST116' }));
      return;
    }

    res.statusCode = 200;
    res.end(JSON.stringify([]));
  });

  await new Promise<void>((resolve) => mockSb.listen(0, '127.0.0.1', () => resolve()));
  const sbAddr = mockSb.address();
  assert.ok(sbAddr && typeof sbAddr !== 'string');

  process.env.VERCEL = '1';
  process.env.NODE_ENV = 'production';
  process.env.SKIP_SERVER_LISTEN = 'true';
  process.env.ALLOW_LOCAL_DEV_STORE = 'false';
  process.env.SUPABASE_URL = `http://127.0.0.1:${sbAddr.port}`;
  process.env.SUPABASE_ANON_KEY = 'vercel-test-anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'vercel-test-service-role-key';
  process.env.ADMIN_BOOTSTRAP_PASSCODE = BOOTSTRAP_PASSCODE;

  const { default: vercelHandler } = await import('../api/index.ts');
  vercelServer = http.createServer((req, res) => vercelHandler(req, res));
  await new Promise<void>((resolve) => vercelServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = vercelServer.address();
  assert.ok(addr && typeof addr !== 'string');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (vercelServer) await new Promise<void>((resolve) => vercelServer.close(() => resolve()));
  if (mockSb) await new Promise<void>((resolve) => mockSb.close(() => resolve()));
});

async function callVercel(pathname: string, options: { method?: string; token?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const resp = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: resp.status, data };
}

test('Vercel serverless entrypoint handles /api/auth/admin-status, /api/auth/claim-admin, and /api/auth/login without 404 across direct, rewritten, and stripped paths', async () => {
  // 1. Rewritten Vercel path (?__vercel_path=...) for GET /api/auth/admin-status
  const statusRewritten = await callVercel('/api?__vercel_path=auth/admin-status');
  assert.equal(statusRewritten.status, 200);
  assert.equal(statusRewritten.data.adminClaimed, false);
  assert.equal(statusRewritten.data.bootstrapConfigured, true);

  // 2. Direct path GET /api/auth/admin-status
  const statusDirect = await callVercel('/api/auth/admin-status');
  assert.equal(statusDirect.status, 200);
  assert.equal(statusDirect.data.adminClaimed, false);

  // 3. Invalid passcode rejected with 403 (never 404)
  const badClaim = await callVercel('/api?__vercel_path=auth/claim-admin', {
    method: 'POST',
    body: {
      email: 'admin@ninecargo.com',
      fullName: 'Super Admin',
      password: 'SuperAdminPassword#2026',
      passcode: 'invalid-passcode',
    },
  });
  assert.equal(badClaim.status, 403);

  // 4. Valid POST /api/auth/claim-admin via Vercel rewrite succeeds (201)
  const claim = await callVercel('/api?__vercel_path=auth/claim-admin', {
    method: 'POST',
    body: {
      email: 'admin@ninecargo.com',
      fullName: 'Super Admin',
      password: 'SuperAdminPassword#2026',
      passcode: BOOTSTRAP_PASSCODE,
    },
  });
  assert.equal(claim.status, 201);
  assert.equal((claim.data.user as { role: string })?.role, 'super_admin');
  assert.ok(typeof claim.data.token === 'string' && claim.data.token.split('.').length === 3);

  // 5. Subsequent claim via direct path returns 403 (already claimed, not 404)
  const secondClaim = await callVercel('/api/auth/claim-admin', {
    method: 'POST',
    body: {
      email: 'admin2@ninecargo.com',
      fullName: 'Second Admin',
      password: 'SuperAdminPassword#2026',
      passcode: BOOTSTRAP_PASSCODE,
    },
  });
  assert.equal(secondClaim.status, 403);

  // 6. POST /api/auth/login via Vercel rewrite & stripped path both return 200
  const loginRewritten = await callVercel('/api?__vercel_path=auth/login', {
    method: 'POST',
    body: { email: 'admin@ninecargo.com', password: 'SuperAdminPassword#2026' },
  });
  assert.equal(loginRewritten.status, 200);
  assert.equal((loginRewritten.data.user as { role: string })?.role, 'super_admin');

  const loginStripped = await callVercel('/auth/login', {
    method: 'POST',
    body: { email: 'admin@ninecargo.com', password: 'SuperAdminPassword#2026' },
  });
  assert.equal(loginStripped.status, 200);

  // 7. Authenticated GET /api/auth/me works through Vercel rewrite
  const me = await callVercel('/api?__vercel_path=auth/me', {
    token: String(loginRewritten.data.token),
  });
  assert.equal(me.status, 200);
  assert.equal((me.data.user as { email: string })?.email, 'admin@ninecargo.com');
});
