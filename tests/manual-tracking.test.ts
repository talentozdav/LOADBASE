import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const TMP_STORE_FILE = path.join(os.tmpdir(), `ninecargo_manual_tracking_${process.pid}_${Date.now()}.json`);
const BOOTSTRAP_PASSCODE = 'ManualTrackBootstrap#2026!';

process.env.SKIP_SERVER_LISTEN = 'true';
process.env.SESSION_SECRET = 'ninecargo_manual_tracking_test_secret_over_32_bytes_long';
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
let warehouseToken = '';
let supportToken = '';
let driverToken = '';
let customerToken = '';
let trackingNumber = '';
let shipmentId = '';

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
    throw new Error('Failed to bind ephemeral HTTP server for manual tracking tests.');
  }
  baseUrl = `http://127.0.0.1:${addr.port}`;

  // Bootstrap super_admin
  const adminClaim = await apiJson<{ token: string }>('/api/auth/claim-admin', {
    method: 'POST',
    body: {
      email: 'ops.director@ninecargo.com',
      fullName: 'Elena Vance',
      password: 'OpsDirectorPassword#2026',
      passcode: BOOTSTRAP_PASSCODE,
    },
  });
  assert.equal(adminClaim.status, 201);
  superAdminToken = adminClaim.data.token;

  // Provision warehouse_staff, customer_support, and delivery_driver accounts
  const createStaff = async (email: string, fullName: string, role: string, password: string) => {
    const res = await apiJson('/api/admin/users', {
      method: 'POST',
      token: superAdminToken,
      body: {
        email,
        fullName,
        role,
        password,
        assignedFacilityCode: 'AMS-IDC-01',
      },
    });
    assert.equal(res.status, 201);
    const login = await apiJson<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    assert.equal(login.status, 200);
    return login.data.token;
  };

  warehouseToken = await createStaff(
    'warehouse.lead@ninecargo.com',
    'Hendrik Bakker',
    'warehouse_staff',
    'WarehousePass#2026'
  );
  supportToken = await createStaff(
    'support.agent@ninecargo.com',
    'Sofia Lindqvist',
    'customer_support',
    'SupportPass#2026'
  );
  driverToken = await createStaff(
    'route.driver@ninecargo.com',
    'Lucas Meyer',
    'delivery_driver',
    'DriverPass#2026'
  );

  // Register customer and book a Europe -> US shipment
  const custEmail = `customer.${Date.now()}@example.com`;
  const custReg = await apiJson<{ token: string }>('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Amelia Henderson',
      email: custEmail,
      password: 'CustomerPass#2026',
      phone: '+49 30 5550 8899',
      country: 'DE',
    },
  });
  assert.equal(custReg.status, 201);
  customerToken = custReg.data.token;

  const bookRes = await apiJson<{
    shipment: { id: string; trackingNumber: string };
  }>('/api/shipments', {
    method: 'POST',
    token: customerToken,
    body: {
      senderName: 'Amelia Henderson',
      senderEmail: custEmail,
      senderAddress: 'Friedrichstrasse 112',
      senderCity: 'Berlin',
      senderPostalCode: '10117',
      senderCountry: 'DE',
      senderPhone: '+49 30 5550 8899',
      recipientName: 'Marcus Vance',
      recipientEmail: 'marcus.vance@example.com',
      recipientAddress: '350 Fifth Ave',
      recipientCity: 'New York',
      recipientPostalCode: '10118',
      recipientCountry: 'US',
      recipientPhone: '+1 212 555 0144',
      collectionMethod: 'pickup',
      deliveryMethod: 'door',
      currency: 'USD',
      serviceMethod: 'express_air',
      packageCategory: 'Industrial Components',
      description: 'Precision Optical Analyzers',
      hsCode: '9027.50.00',
      weightKg: 6.5,
      lengthCm: 35,
      widthCm: 25,
      heightCm: 20,
      declaredValueUsd: 950,
      incoterms: 'DAP',
      termsAccepted: true,
      prohibitedGoodsConfirmed: true,
    },
  });
  assert.equal(bookRes.status, 201);
  shipmentId = bookRes.data.shipment.id;
  trackingNumber = bookRes.data.shipment.trackingNumber;
  assert.ok(shipmentId);
  assert.ok(trackingNumber.startsWith('LBZ-DEUS-'));
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const candidate of [TMP_STORE_FILE, `${TMP_STORE_FILE}.tmp`]) {
    try {
      if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
    } catch {
      // ignore temp cleanup errors
    }
  }
});

test('1. RBAC enforces staff-only manual tracking updates and detail access', async () => {
  const payload = {
    trackingNumber,
    status: 'Sorted and processed',
    currentLocation: 'Frankfurt Export Hub (DE)',
    publicVisible: true,
  };

  // Unauthenticated blocked
  const noAuth = await apiJson('/api/admin/tracking/update', { method: 'POST', body: payload });
  assert.equal(noAuth.status, 401);

  const noAuthDetail = await apiJson(`/api/admin/tracking/${trackingNumber}`);
  assert.equal(noAuthDetail.status, 401);

  // Customer blocked
  const custUpdate = await apiJson('/api/admin/tracking/update', {
    method: 'POST',
    token: customerToken,
    body: payload,
  });
  assert.equal(custUpdate.status, 403);

  const custDetail = await apiJson(`/api/admin/tracking/${trackingNumber}`, {
    token: customerToken,
  });
  assert.equal(custDetail.status, 403);

  // Delivery driver blocked from admin manual tracking management endpoints
  const driverUpdate = await apiJson('/api/admin/tracking/update', {
    method: 'POST',
    token: driverToken,
    body: payload,
  });
  assert.equal(driverUpdate.status, 403);

  const driverDetail = await apiJson(`/api/admin/tracking/${trackingNumber}`, {
    token: driverToken,
  });
  assert.equal(driverDetail.status, 403);

  // Customer support can view staff tracking detail (read-only) but cannot mutate
  const supportDetail = await apiJson(`/api/admin/tracking/${trackingNumber}`, {
    token: supportToken,
  });
  assert.equal(supportDetail.status, 200);

  const supportUpdate = await apiJson('/api/admin/tracking/update', {
    method: 'POST',
    token: supportToken,
    body: payload,
  });
  assert.equal(supportUpdate.status, 403);
});

test('2. Manual tracking update endpoint validates status enums, locations, and ETA date/time inputs', async () => {
  const invalidStatus = await apiJson('/api/admin/tracking/update', {
    method: 'POST',
    token: warehouseToken,
    body: {
      trackingNumber,
      status: 'Invented Status Not In Enum',
      currentLocation: 'Amsterdam Hub (NL)',
      publicVisible: true,
    },
  });
  assert.equal(invalidStatus.status, 400);

  const blankLocation = await apiJson('/api/admin/tracking/update', {
    method: 'POST',
    token: warehouseToken,
    body: {
      trackingNumber,
      status: 'International transit',
      currentLocation: '   ',
      publicVisible: true,
    },
  });
  assert.equal(blankLocation.status, 400);

  const timeWithoutDate = await apiJson('/api/admin/tracking/update', {
    method: 'POST',
    token: warehouseToken,
    body: {
      trackingNumber,
      status: 'International transit',
      currentLocation: 'Amsterdam Hub (NL)',
      estimatedArrivalTime: '14:30',
      publicVisible: true,
    },
  });
  assert.equal(timeWithoutDate.status, 400);

  const badDateFormat = await apiJson('/api/admin/tracking/update', {
    method: 'POST',
    token: warehouseToken,
    body: {
      trackingNumber,
      status: 'International transit',
      currentLocation: 'Amsterdam Hub (NL)',
      estimatedArrivalDate: '10-12-2026',
      estimatedArrivalTime: '14:30',
      publicVisible: true,
    },
  });
  assert.equal(badDateFormat.status, 400);

  const missingShipment = await apiJson('/api/admin/tracking/update', {
    method: 'POST',
    token: warehouseToken,
    body: {
      trackingNumber: 'LBZ-NONE-999999',
      status: 'International transit',
      currentLocation: 'Amsterdam Hub (NL)',
      publicVisible: true,
    },
  });
  assert.equal(missingShipment.status, 404);
});

test('3. Staff search, full record inspection, and public manual tracking update preserve history', async () => {
  // Search by tracking number, customer name, and recipient name
  for (const term of [trackingNumber, 'Amelia Henderson', 'Marcus Vance']) {
    const searchRes = await apiJson<{ shipments: Array<{ trackingNumber: string }> }>(
      `/api/shipments?search=${encodeURIComponent(term)}`,
      { token: warehouseToken }
    );
    assert.equal(searchRes.status, 200);
    assert.ok(
      searchRes.data.shipments.some((s) => s.trackingNumber === trackingNumber),
      `Expected search for "${term}" to match shipment ${trackingNumber}`
    );
  }

  // Load initial tracking record via staff endpoint
  const initialDetail = await apiJson<{
    shipment: { status: string; events: Array<{ status: string }> };
  }>(`/api/admin/tracking/${trackingNumber}`, { token: warehouseToken });
  assert.equal(initialDetail.status, 200);
  const initialEventCount = initialDetail.data.shipment.events.length;
  assert.ok(initialEventCount >= 1);

  // Submit public manual tracking update using an extended Supabase enum status + ETA date/time
  const updateRes = await apiJson<{
    shipment: {
      status: string;
      currentLocation: string;
      estimatedDelivery: string;
      events: Array<{
        status: string;
        location: string;
        scanMethod?: string;
        notes: string;
        internalNotes?: string;
        publicVisible?: boolean;
        handler: string;
        staffId?: string;
      }>;
    };
    event: { id: string; scanMethod?: string };
  }>('/api/admin/tracking/update', {
    method: 'POST',
    token: warehouseToken,
    body: {
      trackingNumber,
      status: 'Customs Hold',
      currentLocation: 'New York JFK Customs Facility (US)',
      estimatedArrivalDate: '2026-12-10',
      estimatedArrivalTime: '14:30',
      publicNote: 'Awaiting commercial invoice HS code confirmation at JFK customs.',
      internalNote: 'Broker reference CB-8819 — priority clearance check queued.',
      publicVisible: true,
    },
  });

  assert.equal(updateRes.status, 200);
  assert.equal(updateRes.data.shipment.status, 'Customs Hold');
  assert.equal(updateRes.data.shipment.currentLocation, 'New York JFK Customs Facility (US)');
  assert.equal(updateRes.data.shipment.estimatedDelivery, '2026-12-10T14:30:00.000Z');
  assert.equal(updateRes.data.shipment.events.length, initialEventCount + 1);
  assert.equal(updateRes.data.event.scanMethod, 'Manual Ops Update');

  const latestEvent = updateRes.data.shipment.events[0];
  assert.equal(latestEvent.status, 'Customs Hold');
  assert.equal(latestEvent.location, 'New York JFK Customs Facility (US)');
  assert.equal(latestEvent.notes, 'Awaiting commercial invoice HS code confirmation at JFK customs.');
  assert.equal(latestEvent.internalNotes, 'Broker reference CB-8819 — priority clearance check queued.');
  assert.equal(latestEvent.publicVisible, true);
  assert.equal(latestEvent.handler, 'Hendrik Bakker');
  assert.ok(latestEvent.staffId);
});

test('4. Internal-only updates are hidden from customers, public tracking, and notifications while preserved for staff', async () => {
  // Ensure notifications baseline before internal-only update
  const notifBefore = await apiJson<{ notifications: Array<{ trackingNumber?: string; title: string }> }>(
    '/api/notifications',
    { token: customerToken }
  );
  assert.equal(notifBefore.status, 200);
  const countBefore = notifBefore.data.notifications.filter((n) => n.trackingNumber === trackingNumber).length;
  // Exactly 1 in-app notification for the public update (plus initial booking) — confirm no duplicates
  assert.equal(
    notifBefore.data.notifications.filter((n) => n.title.includes('Customs Hold')).length,
    1
  );

  // Small delay so timestamp strictly orders newest-first
  await new Promise((r) => setTimeout(r, 15));

  // Admin submits an internal-only update (publicVisible: false)
  const internalOnlyRes = await apiJson<{
    shipment: {
      status: string;
      currentLocation: string;
      events: Array<{ status: string; publicVisible?: boolean; internalNotes?: string }>;
    };
  }>('/api/admin/tracking/update', {
    method: 'POST',
    token: superAdminToken,
    body: {
      trackingNumber,
      status: 'Import customs processing',
      currentLocation: 'JFK Secondary Inspection Bay B4 (US)',
      estimatedArrivalDate: '2026-12-11',
      estimatedArrivalTime: '09:15',
      publicNote: 'Internal customs audit screening log.',
      internalNote: 'Supervisor security PIN 4421 secondary pallet X-ray cleared.',
      publicVisible: false,
    },
  });
  assert.equal(internalOnlyRes.status, 200);
  assert.equal(internalOnlyRes.data.shipment.status, 'Import customs processing');

  // Staff view sees BOTH manual updates + initial event newest-first with internalNotes intact
  const staffView = await apiJson<{
    shipment: {
      events: Array<{ status: string; publicVisible?: boolean; internalNotes?: string; handler: string }>;
    };
  }>(`/api/admin/tracking/${trackingNumber}`, { token: warehouseToken });
  assert.equal(staffView.status, 200);
  assert.equal(staffView.data.shipment.events[0].status, 'Import customs processing');
  assert.equal(staffView.data.shipment.events[0].publicVisible, false);
  assert.equal(
    staffView.data.shipment.events[0].internalNotes,
    'Supervisor security PIN 4421 secondary pallet X-ray cleared.'
  );
  assert.equal(staffView.data.shipment.events[1].status, 'Customs Hold');
  assert.equal(staffView.data.shipment.events[1].publicVisible, true);

  // Public single-tracking endpoint excludes internal-only event & strips sensitive fields
  const publicSingle = await apiJson<{
    trackingNumber: string;
    status: string;
    currentLocation: string;
    estimatedDelivery: string;
    events: Array<{
      status: string;
      notes: string;
      internalNotes?: string;
      staffId?: string;
      operatorRole?: string;
    }>;
  }>(`/api/track/${trackingNumber}`);
  assert.equal(publicSingle.status, 200);
  assert.equal(publicSingle.data.status, 'Import customs processing');
  assert.equal(publicSingle.data.estimatedDelivery, '2026-12-11T09:15:00.000Z');
  assert.equal(
    publicSingle.data.events.some((e) => e.notes === 'Internal customs audit screening log.'),
    false
  );
  assert.equal(publicSingle.data.events[0].status, 'Customs Hold');

  const publicRaw = JSON.stringify(publicSingle.data);
  assert.equal(publicRaw.includes('Broker reference CB-8819'), false);
  assert.equal(publicRaw.includes('Supervisor security PIN 4421'), false);
  assert.equal(publicRaw.includes('"internalNotes"'), false);
  assert.equal(publicRaw.includes('"staffId"'), false);
  assert.equal(publicRaw.includes('"operatorRole"'), false);

  // Public batch tracking endpoint applies identical visibility & sensitive field filtering
  const batchRes = await apiJson<{ results: Array<{ found: boolean; trackingNumber: string; events?: unknown[] }> }>(
    '/api/track/batch',
    {
      method: 'POST',
      body: { trackingNumbers: [trackingNumber] },
    }
  );
  assert.equal(batchRes.status, 200);
  const batchRaw = JSON.stringify(batchRes.data);
  assert.equal(batchRaw.includes('Internal customs audit screening log.'), false);
  assert.equal(batchRaw.includes('Supervisor security PIN 4421'), false);
  assert.equal(batchRaw.includes('"internalNotes"'), false);
  assert.equal(batchRaw.includes('"staffId"'), false);

  // Customer portal /api/shipments response excludes internal-only event & sensitive fields
  const custShipments = await apiJson<{
    shipments: Array<{ trackingNumber: string; events: Array<{ notes: string }> }>;
  }>('/api/shipments', { token: customerToken });
  assert.equal(custShipments.status, 200);
  const custShipRaw = JSON.stringify(custShipments.data);
  assert.equal(custShipRaw.includes('Internal customs audit screening log.'), false);
  assert.equal(custShipRaw.includes('Broker reference CB-8819'), false);
  assert.equal(custShipRaw.includes('Supervisor security PIN 4421'), false);
  assert.equal(custShipRaw.includes('"internalNotes"'), false);
  assert.equal(custShipRaw.includes('"staffId"'), false);

  // Customer notification feed did NOT receive an alert for publicVisible: false update
  const notifAfter = await apiJson<{ notifications: Array<{ trackingNumber?: string }> }>(
    '/api/notifications',
    { token: customerToken }
  );
  assert.equal(notifAfter.status, 200);
  const countAfter = notifAfter.data.notifications.filter((n) => n.trackingNumber === trackingNumber).length;
  assert.equal(countAfter, countBefore);
});

test('5. Production DB fail-closed behavior and Supabase migration contract verification', async () => {
  const migrationPath = path.resolve(process.cwd(), 'supabase/migrations/0004_manual_tracking_management.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.add_manual_tracking_update('));
  assert.ok(sql.includes('public_visible = TRUE'));
  assert.ok(sql.includes("'Manual Ops Update'"));

  const prevEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    const prodRes = await apiJson<{ code?: string }>('/api/admin/tracking/update', {
      method: 'POST',
      token: superAdminToken,
      body: {
        trackingNumber,
        status: 'Out for delivery',
        currentLocation: 'Manhattan Delivery Depot (US)',
        publicVisible: true,
      },
    });
    assert.equal(prodRes.status, 503);
    assert.equal(prodRes.data.code, 'DB_UNAVAILABLE');
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});
