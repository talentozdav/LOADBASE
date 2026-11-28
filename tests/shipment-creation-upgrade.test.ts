import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const TMP_STORE_FILE = path.join(os.tmpdir(), `ninecargo_shipment_upgrade_${process.pid}_${Date.now()}.json`);
const BOOTSTRAP_PASSCODE = 'ShipUpgradeBoot#2026!';

process.env.SKIP_SERVER_LISTEN = 'true';
process.env.SESSION_SECRET = 'ninecargo_shipment_upgrade_test_secret_over_32_bytes';
process.env.ADMIN_BOOTSTRAP_PASSCODE = BOOTSTRAP_PASSCODE;
process.env.STORE_DATA_FILE = TMP_STORE_FILE;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.SUPABASE_ANON_KEY;
delete process.env.STRIPE_SECRET_KEY;
delete process.env.STRIPE_WEBHOOK_SECRET;
delete process.env.RESEND_API_KEY;
delete process.env.ALLOW_LOCAL_DEV_STORE;

let server: http.Server;
let baseUrl = '';
let superAdminToken = '';
let customerToken = '';

async function apiJson<T = Record<string, unknown>>(
  pathname: string,
  options: {
    method?: string;
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}
): Promise<{ status: number; headers: Headers; data: T }> {
  const headers: Record<string, string> = {
    ...(options.headers || {}),
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  let payload: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    payload = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }
  const resp = await fetch(`${baseUrl}${pathname}`, {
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
  const mod = await import('../server.ts');
  server = http.createServer(mod.app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral HTTP server for shipment creation tests.');
  }
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const adminClaim = await apiJson<{ token: string }>('/api/auth/claim-admin', {
    method: 'POST',
    body: {
      email: 'ops.admin@ninecargo.com',
      fullName: 'Ops Admin',
      password: 'OpsAdminPassword#2026',
      passcode: BOOTSTRAP_PASSCODE,
    },
  });
  assert.equal(adminClaim.status, 201);
  superAdminToken = adminClaim.data.token;

  const custEmail = `cust.ship.${Date.now()}@example.com`;
  const custReg = await apiJson<{ token: string }>('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Nadia Lindholm',
      email: custEmail,
      password: 'CustomerPass#2026',
      phone: '+46 8 555 0199',
      country: 'DE',
    },
  });
  assert.equal(custReg.status, 201);
  customerToken = custReg.data.token;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const candidate of [TMP_STORE_FILE, `${TMP_STORE_FILE}.tmp`]) {
    try {
      if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
    } catch {
      // ignore cleanup error
    }
  }
});

test('1. Initial store contains zero demo shipments, empty metrics, and disabled demo login', async () => {
  const overview = await apiJson<{
    metrics: {
      totalShipments: number;
      pendingCount: number;
      inTransitCount: number;
      deliveredCount: number;
    };
  }>('/api/admin/overview', { token: superAdminToken });

  assert.equal(overview.status, 200);
  assert.equal(overview.data.metrics.totalShipments, 0);
  assert.equal(overview.data.metrics.pendingCount, 0);
  assert.equal(overview.data.metrics.inTransitCount, 0);
  assert.equal(overview.data.metrics.deliveredCount, 0);

  const initialShipments = await apiJson<{ shipments: unknown[] }>('/api/shipments', {
    token: superAdminToken,
  });
  assert.equal(initialShipments.status, 200);
  assert.equal(initialShipments.data.shipments.length, 0);

  for (const legacyDemoCode of ['LBZ-USEU-731044', 'LBZ-EUUS-849201', 'LBZ-EUCA-519820']) {
    const res = await apiJson(`/api/track/${legacyDemoCode}`);
    assert.equal(res.status, 404, `Legacy demo code ${legacyDemoCode} should not exist`);
  }

  const demoLoginRes = await apiJson('/api/auth/demo-customer', {
    method: 'POST',
    body: { mode: 'individual' },
  });
  assert.equal(demoLoginRes.status, 403);
});

test('2. Admin shipment creation enforces RBAC and required package/address validation', async () => {
  const validPayload = {
    senderName: 'Klaus Weber',
    senderPhone: '+49 30 5550 1122',
    senderEmail: 'klaus@example.de',
    senderAddress: 'Torstrasse 88',
    senderCity: 'Berlin',
    senderCountry: 'DE',
    recipientName: 'Sarah Jenkins',
    recipientPhone: '+1 212 555 0177',
    recipientEmail: 'sarah.jenkins@example.com',
    recipientAddress: '450 Lexington Ave',
    recipientCity: 'New York',
    recipientCountry: 'US',
    packageCategory: 'Electronics (Non-Hazmat)',
    description: 'Precision Audio Interface',
    weightKg: 4.5,
    lengthCm: 35,
    widthCm: 25,
    heightCm: 15,
    serviceMethod: 'express_air',
    declaredValueUsd: 650,
    collectionMethod: 'pickup',
    schedulePickup: true,
    pickupDate: '2026-12-01',
    pickupWindow: '09:00 – 13:00 Local',
  };

  // Customer is blocked from admin shipment creation route
  const custForbidden = await apiJson('/api/admin/shipments', {
    method: 'POST',
    token: customerToken,
    body: validPayload,
  });
  assert.equal(custForbidden.status, 403);

  // Missing recipient address rejected
  const missingAddr = await apiJson<{ error?: string }>('/api/admin/shipments', {
    method: 'POST',
    token: superAdminToken,
    body: { ...validPayload, recipientAddress: '' },
  });
  assert.equal(missingAddr.status, 400);
  assert.ok(missingAddr.data.error);

  // Zero weight rejected
  const zeroWeight = await apiJson<{ error?: string }>('/api/admin/shipments', {
    method: 'POST',
    token: superAdminToken,
    body: { ...validPayload, weightKg: 0 },
  });
  assert.equal(zeroWeight.status, 400);
  assert.ok(zeroWeight.data.error);

  // Prohibited keyword rejected
  const prohibited = await apiJson<{ error?: string }>('/api/admin/shipments', {
    method: 'POST',
    token: superAdminToken,
    body: { ...validPayload, description: 'Sporting Firearms Parts' },
  });
  assert.equal(prohibited.status, 400);
  assert.ok(prohibited.data.error);
});

test('3. Admin shipment creation persists shipment, increments overview KPIs, and is immediately trackable', async () => {
  const idemKey = `adm_shp_${Date.now()}`;
  const payload = {
    senderName: 'Klaus Weber',
    senderPhone: '+49 30 5550 1122',
    senderEmail: 'klaus@example.de',
    senderAddress: 'Torstrasse 88',
    senderCity: 'Berlin',
    senderPostalCode: '10119',
    senderCountry: 'DE',
    recipientName: 'Sarah Jenkins',
    recipientPhone: '+1 212 555 0177',
    recipientEmail: 'sarah.jenkins@example.com',
    recipientAddress: '450 Lexington Ave',
    recipientCity: 'New York',
    recipientPostalCode: '10017',
    recipientCountry: 'US',
    packageCategory: 'Electronics (Non-Hazmat)',
    description: 'Precision Audio Interface',
    weightKg: 4.5,
    lengthCm: 35,
    widthCm: 25,
    heightCm: 15,
    serviceMethod: 'express_air',
    declaredValueUsd: 650,
    collectionMethod: 'pickup',
    schedulePickup: true,
    pickupDate: '2026-12-01',
    pickupWindow: '09:00 – 13:00 Local',
  };

  const created = await apiJson<{
    shipment: {
      id: string;
      trackingNumber: string;
      status: string;
      actualWeightKg: number;
      events: Array<{ status: string }>;
    };
  }>('/api/admin/shipments', {
    method: 'POST',
    token: superAdminToken,
    headers: { 'Idempotency-Key': idemKey },
    body: payload,
  });

  assert.equal(created.status, 201);
  const trackingNumber = created.data.shipment.trackingNumber;
  assert.match(trackingNumber, /^LBZ-DEUS-[A-F0-9]+$/);
  assert.equal(created.data.shipment.status, 'Collection scheduled');
  assert.equal(created.data.shipment.actualWeightKg, 4.5);
  assert.ok(created.data.shipment.events.length >= 1);

  // Idempotent replay
  const replay = await apiJson<{
    idempotentReplay?: boolean;
    shipment: { trackingNumber: string };
  }>('/api/admin/shipments', {
    method: 'POST',
    token: superAdminToken,
    headers: { 'Idempotency-Key': idemKey },
    body: payload,
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.data.idempotentReplay, true);
  assert.equal(replay.data.shipment.trackingNumber, trackingNumber);

  // Overview KPI updated
  const overview = await apiJson<{
    metrics: {
      totalShipments: number;
      pendingCount: number;
    };
  }>('/api/admin/overview', { token: superAdminToken });
  assert.equal(overview.status, 200);
  assert.equal(overview.data.metrics.totalShipments, 1);
  assert.equal(overview.data.metrics.pendingCount, 1);

  // Searchable by tracking number & recipient
  const searchRes = await apiJson<{ shipments: Array<{ trackingNumber: string }> }>(
    `/api/shipments?search=${encodeURIComponent(trackingNumber)}`,
    { token: superAdminToken }
  );
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.data.shipments.length, 1);
  assert.equal(searchRes.data.shipments[0].trackingNumber, trackingNumber);

  // Immediately trackable publicly
  const trackRes = await apiJson<{
    trackingNumber: string;
    status: string;
    isDemoShipment: boolean;
    origin: { city: string; country: string };
    destination: { city: string; country: string };
    packageSummary: { actualWeightKg: number; dimensionsCm: string };
    events: Array<{ status: string }>;
  }>(`/api/track/${trackingNumber}`);
  assert.equal(trackRes.status, 200);
  assert.equal(trackRes.data.trackingNumber, trackingNumber);
  assert.equal(trackRes.data.status, 'Collection scheduled');
  assert.equal(trackRes.data.isDemoShipment, false);
  assert.equal(trackRes.data.origin.city, 'Berlin');
  assert.equal(trackRes.data.destination.city, 'New York');
  assert.equal(trackRes.data.packageSummary.actualWeightKg, 4.5);
  assert.equal(trackRes.data.packageSummary.dimensionsCm, '35×25×15');
  assert.ok(trackRes.data.events.length >= 1);
});

test('4. Customer shipment creation persists and appears on public tracking immediately', async () => {
  const created = await apiJson<{
    shipment: { trackingNumber: string; status: string };
  }>('/api/shipments', {
    method: 'POST',
    token: customerToken,
    body: {
      senderName: 'Nadia Lindholm',
      senderPhone: '+46 8 555 0199',
      senderEmail: 'nadia@example.se',
      senderAddress: 'Drottninggatan 20',
      senderCity: 'Berlin',
      senderCountry: 'DE',
      recipientName: 'Paul Martin',
      recipientPhone: '+44 20 7946 0192',
      recipientAddress: '221B Baker Street',
      recipientCity: 'London',
      recipientCountry: 'GB',
      serviceMethod: 'standard_international',
      packageCategory: 'Documents & Printed Matter',
      description: 'Signed Architectural Contracts',
      weightKg: 1.2,
      lengthCm: 32,
      widthCm: 24,
      heightCm: 5,
      declaredValueUsd: 50,
      collectionMethod: 'dropoff',
      schedulePickup: false,
      termsAccepted: true,
      prohibitedGoodsConfirmed: true,
    },
  });

  assert.equal(created.status, 201);
  const tn = created.data.shipment.trackingNumber;
  assert.match(tn, /^LBZ-DEGB-[A-F0-9]+$/);
  assert.equal(created.data.shipment.status, 'Shipment booking');

  const track = await apiJson<{ trackingNumber: string; status: string }>(`/api/track/${tn}`);
  assert.equal(track.status, 200);
  assert.equal(track.data.trackingNumber, tn);
  assert.equal(track.data.status, 'Shipment booking');
});
