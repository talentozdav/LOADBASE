import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const TMP_STORE_FILE = path.join(os.tmpdir(), `ninecargo_test_store_${process.pid}_${Date.now()}.json`);
const BOOTSTRAP_PASSCODE = 'TestBootstrapPass#2026!';
const TEST_STRIPE_WEBHOOK_SECRET = 'whsec_test_ninecargo_secret_2026';

process.env.SKIP_SERVER_LISTEN = 'true';
process.env.SESSION_SECRET = 'ninecargo_test_session_secret_at_least_32_bytes_long';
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
let bookedShipmentId = '';
let bookedTrackingNumber = '';
let bookedInvoiceId = '';
let bookedInvoiceAmountUsd = 0;
let bookedInvoiceCurrency = 'USD';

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
    if (typeof options.body === 'string') {
      payload = options.body;
    } else {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      payload = JSON.stringify(options.body);
    }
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

function signStripeWebhook(rawPayload: string, secret: string, timestampSec?: number): string {
  const ts = timestampSec ?? Math.floor(Date.now() / 1000);
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${ts}.${rawPayload}`)
    .digest('hex');
  return `t=${ts},v1=${sig}`;
}

before(async () => {
  const mod = await import('../server.ts');
  server = http.createServer(mod.app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral HTTP server for tests.');
  }
  baseUrl = `http://127.0.0.1:${addr.port}`;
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

test('1. Health endpoint & production DB fail-closed guard', async () => {
  const devHealth = await apiJson<{ status: string; persistenceMode: string }>('/api/health');
  assert.equal(devHealth.status, 200);
  assert.equal(devHealth.data.status, 'ok');
  assert.equal(devHealth.data.persistenceMode, 'local_dev_store');

  const prevEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    const prodHealth = await apiJson<{ status: string; persistenceMode: string }>('/api/health');
    assert.equal(prodHealth.status, 503);
    assert.equal(prodHealth.data.status, 'degraded');
    assert.equal(prodHealth.data.persistenceMode, 'unavailable');

    const prodTrack = await apiJson<{ code?: string }>('/api/track/LBZ-EUUS-849201');
    assert.equal(prodTrack.status, 503);
    assert.equal(prodTrack.data.code, 'DB_UNAVAILABLE');

    const prodLogin = await apiJson<{ code?: string }>('/api/auth/login', {
      method: 'POST',
      body: { email: 'user@example.com', password: 'Password123!' },
    });
    assert.equal(prodLogin.status, 503);
    assert.equal(prodLogin.data.code, 'DB_UNAVAILABLE');
  } finally {
    process.env.NODE_ENV = prevEnv;
  }

  // Also verify demo-customer is blocked in production when ALLOW_LOCAL_DEV_STORE=true unless ENABLE_DEMO_ACCOUNTS=true
  try {
    process.env.NODE_ENV = 'production';
    process.env.ALLOW_LOCAL_DEV_STORE = 'true';
    delete process.env.ENABLE_DEMO_ACCOUNTS;
    const demoBlocked = await apiJson<{ error?: string }>('/api/auth/demo-customer', {
      method: 'POST',
      body: { mode: 'individual' },
    });
    assert.equal(demoBlocked.status, 403);
  } finally {
    process.env.NODE_ENV = prevEnv;
    delete process.env.ALLOW_LOCAL_DEV_STORE;
  }
});

test('2. Admin bootstrap enforces secret, prevents account takeover, and is strictly one-time', async () => {
  const statusBefore = await apiJson<{ adminClaimed: boolean; bootstrapConfigured: boolean }>('/api/auth/admin-status');
  assert.equal(statusBefore.status, 200);
  assert.equal(statusBefore.data.adminClaimed, false);
  assert.equal(statusBefore.data.bootstrapConfigured, true);

  const wrongSecret = await apiJson('/api/auth/claim-admin', {
    method: 'POST',
    body: {
      email: 'ops.lead@ninecargo.com',
      fullName: 'Ops Lead',
      password: 'StrongPassword#2026',
      passcode: 'wrong-passcode',
    },
  });
  assert.equal(wrongSecret.status, 403);

  const existingCustomerEmail = `existing.customer.${Date.now()}@example.com`;
  const existingReg = await apiJson('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Existing Customer',
      email: existingCustomerEmail,
      password: 'CustomerPass#2026',
      country: 'DE',
    },
  });
  assert.equal(existingReg.status, 201);

  const takeoverAttempt = await apiJson('/api/auth/claim-admin', {
    method: 'POST',
    body: {
      email: existingCustomerEmail,
      fullName: 'Hijacker',
      password: 'StrongPassword#2026',
      passcode: BOOTSTRAP_PASSCODE,
    },
  });
  assert.equal(takeoverAttempt.status, 409);

  const weakPassword = await apiJson('/api/auth/claim-admin', {
    method: 'POST',
    body: {
      email: 'ops.lead@ninecargo.com',
      fullName: 'Ops Lead',
      password: 'short',
      passcode: BOOTSTRAP_PASSCODE,
    },
  });
  assert.equal(weakPassword.status, 400);

  const claimSuccess = await apiJson<{ token: string; user: { role: string; email: string } }>(
    '/api/auth/claim-admin',
    {
      method: 'POST',
      body: {
        email: 'ops.lead@ninecargo.com',
        fullName: 'Global Ops Admin',
        password: 'StrongAdminPassword#2026',
        passcode: BOOTSTRAP_PASSCODE,
      },
    }
  );
  assert.equal(claimSuccess.status, 201);
  assert.equal(claimSuccess.data.user.role, 'super_admin');
  assert.ok(claimSuccess.data.token);
  superAdminToken = claimSuccess.data.token;

  const repeatClaim = await apiJson('/api/auth/claim-admin', {
    method: 'POST',
    body: {
      email: 'second.admin@ninecargo.com',
      fullName: 'Second Admin',
      password: 'StrongAdminPassword#2026',
      passcode: BOOTSTRAP_PASSCODE,
    },
  });
  assert.equal(repeatClaim.status, 403);
});

test('3. Token revocation, brute-force login lockout, and password reset verification', async () => {
  const email = `shipper.${Date.now()}@example.com`;
  const reg = await apiJson<{ token: string; user: { id: string; email: string } }>('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Lukas Weber',
      email,
      password: 'InitialPassword#1',
      accountType: 'individual',
      phone: '+49 30 5550 1234',
      country: 'DE',
    },
  });
  assert.equal(reg.status, 201);
  const originalToken = reg.data.token;

  const meBefore = await apiJson('/api/auth/me', { token: originalToken });
  assert.equal(meBefore.status, 200);

  const logoutRes = await apiJson('/api/auth/logout', { method: 'POST', token: originalToken });
  assert.equal(logoutRes.status, 200);

  const meAfterLogout = await apiJson('/api/auth/me', { token: originalToken });
  assert.equal(meAfterLogout.status, 401);

  // Brute-force lockout on a dedicated email
  const throttleEmail = `lockout.${Date.now()}@example.com`;
  await apiJson('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Throttle Target',
      email: throttleEmail,
      password: 'ValidPassword#99',
      country: 'US',
    },
  });
  for (let i = 0; i < 5; i++) {
    const badLogin = await apiJson('/api/auth/login', {
      method: 'POST',
      body: { email: throttleEmail, password: 'WrongPassword!' },
    });
    assert.equal(badLogin.status, 401);
  }
  const lockedLogin = await apiJson('/api/auth/login', {
    method: 'POST',
    body: { email: throttleEmail, password: 'ValidPassword#99' },
  });
  assert.equal(lockedLogin.status, 429);
  assert.ok(lockedLogin.headers.get('retry-after'));

  // Password reset request + Resend dispatch capture + single-use confirmation
  let capturedResetToken = '';
  const origFetch = globalThis.fetch;
  const prevResend = process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY = 're_test_mock_key';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr === 'https://api.resend.com/emails') {
      const parsed = JSON.parse(String(init?.body || '{}')) as { text?: string };
      const match = (parsed.text || '').match(/within 60 minutes:\s*([A-Za-z0-9_-]+)/);
      if (match?.[1]) capturedResetToken = match[1];
      return new Response(JSON.stringify({ id: 'email_test_01' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return origFetch(input, init);
  }) as typeof fetch;

  try {
    const resetReq = await apiJson('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email },
    });
    assert.equal(resetReq.status, 200);
    assert.ok(capturedResetToken.length > 16);
  } finally {
    globalThis.fetch = origFetch;
    if (prevResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prevResend;
  }

  const resetConfirm = await apiJson('/api/auth/password-reset/confirm', {
    method: 'POST',
    body: { token: capturedResetToken, newPassword: 'RotatedPassword#2026' },
  });
  assert.equal(resetConfirm.status, 200);

  const reuseReset = await apiJson('/api/auth/password-reset/confirm', {
    method: 'POST',
    body: { token: capturedResetToken, newPassword: 'AnotherPassword#2026' },
  });
  assert.equal(reuseReset.status, 400);

  const loginRotated = await apiJson<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: { email, password: 'RotatedPassword#2026' },
  });
  assert.equal(loginRotated.status, 200);
  assert.ok(loginRotated.data.token);
});

test('4. Shipment booking validation, quote breakdown, and Idempotency-Key deduplication', async () => {
  const custEmail = `booking.${Date.now()}@example.com`;
  const custReg = await apiJson<{ token: string }>('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Clara Moreau',
      email: custEmail,
      password: 'BookingPass#2026',
      phone: '+33 1 55 50 1234',
      country: 'FR',
    },
  });
  assert.equal(custReg.status, 201);
  const custToken = custReg.data.token;

  const missingTerms = await apiJson('/api/shipments', {
    method: 'POST',
    token: custToken,
    body: {
      senderName: 'Clara Moreau',
      senderCity: 'Paris',
      senderCountry: 'FR',
      senderPhone: '+33 1 55 50 1234',
      recipientName: 'David Park',
      recipientAddress: '100 King St W',
      recipientCity: 'Toronto',
      recipientCountry: 'CA',
      recipientPhone: '+1 416 555 0199',
      description: 'Optical Calibration Sensors',
      termsAccepted: false,
      prohibitedGoodsConfirmed: true,
    },
  });
  assert.equal(missingTerms.status, 400);

  const invalidPhone = await apiJson('/api/shipments', {
    method: 'POST',
    token: custToken,
    body: {
      senderName: 'Clara Moreau',
      senderCity: 'Paris',
      senderCountry: 'FR',
      senderPhone: '12',
      recipientName: 'David Park',
      recipientAddress: '100 King St W',
      recipientCity: 'Toronto',
      recipientCountry: 'CA',
      recipientPhone: '+1 416 555 0199',
      description: 'Optical Calibration Sensors',
      termsAccepted: true,
      prohibitedGoodsConfirmed: true,
    },
  });
  assert.equal(invalidPhone.status, 400);

  const bookingPayload = {
    senderName: 'Clara Moreau',
    senderEmail: custEmail,
    senderAddress: '44 Avenue Jean Jaures',
    senderCity: 'Paris',
    senderPostalCode: '75019',
    senderCountry: 'FR',
    senderPhone: '+33 1 55 50 1234',
    recipientName: 'David Park',
    recipientEmail: 'david.park@example.ca',
    recipientAddress: '100 King St W',
    recipientCity: 'Toronto',
    recipientPostalCode: 'M5X 1A9',
    recipientCountry: 'CA',
    recipientPhone: '+1 416 555 0199',
    collectionMethod: 'pickup',
    deliveryMethod: 'door',
    currency: 'EUR',
    serviceMethod: 'express_air',
    packageCategory: 'Electronics (Non-Hazmat)',
    description: 'Optical Calibration Sensors',
    hsCode: '9031.49.00',
    weightKg: 8,
    lengthCm: 40,
    widthCm: 30,
    heightCm: 20,
    declaredValueUsd: 1200,
    incoterms: 'DAP',
    schedulePickup: true,
    termsAccepted: true,
    prohibitedGoodsConfirmed: true,
  };

  const idemKey = `shp_test_idem_${Date.now()}`;
  const firstBook = await apiJson<{
    shipment: {
      id: string;
      trackingNumber: string;
      invoiceId: string;
      totalCostUsd: number;
      currency: string;
      orderReference: string;
    };
  }>('/api/shipments', {
    method: 'POST',
    token: custToken,
    headers: { 'Idempotency-Key': idemKey },
    body: bookingPayload,
  });
  assert.equal(firstBook.status, 201);
  assert.ok(firstBook.data.shipment.trackingNumber.startsWith('LBZ-FRCA-'));
  assert.equal(firstBook.data.shipment.currency, 'EUR');
  assert.ok(firstBook.data.shipment.orderReference.startsWith('ORD-'));

  bookedShipmentId = firstBook.data.shipment.id;
  bookedTrackingNumber = firstBook.data.shipment.trackingNumber;
  bookedInvoiceId = firstBook.data.shipment.invoiceId;
  bookedInvoiceAmountUsd = firstBook.data.shipment.totalCostUsd;
  bookedInvoiceCurrency = firstBook.data.shipment.currency;

  const replayBook = await apiJson<{
    idempotentReplay?: boolean;
    shipment: { id: string; trackingNumber: string; invoiceId: string };
  }>('/api/shipments', {
    method: 'POST',
    token: custToken,
    headers: { 'Idempotency-Key': idemKey },
    body: bookingPayload,
  });
  assert.equal(replayBook.status, 200);
  assert.equal(replayBook.data.idempotentReplay, true);
  assert.equal(replayBook.data.shipment.id, bookedShipmentId);
  assert.equal(replayBook.data.shipment.trackingNumber, bookedTrackingNumber);
});

test('5. Payment security blocks legacy bypass and verifies Stripe HMAC webhooks & idempotency', async () => {
  const legacyBypass = await apiJson(`/api/invoices/${bookedInvoiceId}/pay`, {
    method: 'POST',
    token: superAdminToken,
  });
  assert.equal(legacyBypass.status, 410);

  const unconfiguredCheckout = await apiJson('/api/payments/checkout', {
    method: 'POST',
    token: superAdminToken,
    body: { invoiceId: bookedInvoiceId },
  });
  assert.equal(unconfiguredCheckout.status, 503);

  const prevWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = TEST_STRIPE_WEBHOOK_SECRET;

  try {
    const missingSig = await apiJson('/api/webhooks/payments/stripe', {
      method: 'POST',
      body: { id: 'evt_bad_sig', type: 'checkout.session.completed', data: { object: {} } },
    });
    assert.equal(missingSig.status, 401);

    // Mismatched amount rejection
    const mismatchPayload = JSON.stringify({
      id: 'evt_mismatch_01',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_mismatch',
          payment_status: 'paid',
          amount_total: 100,
          currency: bookedInvoiceCurrency.toLowerCase(),
          metadata: { invoice_id: bookedInvoiceId },
        },
      },
    });
    const mismatchRes = await apiJson('/api/webhooks/payments/stripe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': signStripeWebhook(mismatchPayload, TEST_STRIPE_WEBHOOK_SECRET),
      },
      body: mismatchPayload,
    });
    assert.equal(mismatchRes.status, 400);

    // Valid verified Stripe checkout completion
    const exactCents = Math.round(bookedInvoiceAmountUsd * 100);
    const validEventId = `evt_valid_${Date.now()}`;
    const validPayload = JSON.stringify({
      id: validEventId,
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_verified_01',
          payment_intent: 'pi_test_verified_01',
          payment_status: 'paid',
          amount_total: exactCents,
          currency: bookedInvoiceCurrency.toLowerCase(),
          metadata: { invoice_id: bookedInvoiceId },
        },
      },
    });
    const sigHeader = signStripeWebhook(validPayload, TEST_STRIPE_WEBHOOK_SECRET);
    const validRes = await apiJson<{ ok: boolean }>('/api/webhooks/payments/stripe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': sigHeader },
      body: validPayload,
    });
    assert.equal(validRes.status, 200);
    assert.equal(validRes.data.ok, true);

    // Replay same Stripe webhook event id -> idempotent deduplication
    const duplicateRes = await apiJson<{ ok: boolean; duplicate?: boolean }>('/api/webhooks/payments/stripe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': sigHeader },
      body: validPayload,
    });
    assert.equal(duplicateRes.status, 200);
    assert.equal(duplicateRes.data.duplicate, true);

    // Confirm Payment Confirmed milestone added once and invoice settled
    const invCheck = await apiJson<{ invoices: Array<{ id: string; status: string }> }>('/api/invoices', {
      token: superAdminToken,
    });
    const settledInv = invCheck.data.invoices.find((i) => i.id === bookedInvoiceId);
    assert.equal(settledInv?.status, 'paid');

    const trackAfterPay = await apiJson<{ events: Array<{ status: string }> }>(
      `/api/track/${bookedTrackingNumber}`
    );
    const confirmedCount = trackAfterPay.data.events.filter(
      (ev) => ev.status === 'Payment Confirmed'
    ).length;
    assert.equal(confirmedCount, 1);
  } finally {
    if (prevWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = prevWebhookSecret;
  }
});

test('6. Driver least-privilege RBAC, POD validation, state machine & public internalNotes stripping', async () => {
  const driverEmail = `driver.${Date.now()}@ninecargo.com`;
  const driverCreate = await apiJson<{ user: { id: string; role: string } }>('/api/admin/users', {
    method: 'POST',
    token: superAdminToken,
    body: {
      fullName: 'Marc Tremblay',
      email: driverEmail,
      password: 'DriverPassword#2026',
      role: 'delivery_driver',
      assignedFacilityCode: 'YYZ-DEP-01',
    },
  });
  assert.equal(driverCreate.status, 201);
  const driverId = driverCreate.data.user.id;

  const driverLogin = await apiJson<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: { email: driverEmail, password: 'DriverPassword#2026' },
  });
  assert.equal(driverLogin.status, 200);
  const driverToken = driverLogin.data.token;

  // Driver cannot access portal admin overview or billing invoices
  const drvOverview = await apiJson('/api/admin/overview', { token: driverToken });
  assert.equal(drvOverview.status, 403);

  const drvInvoices = await apiJson('/api/invoices', { token: driverToken });
  assert.equal(drvInvoices.status, 403);

  // Driver cannot scan an unassigned shipment
  const unassignedScan = await apiJson('/api/staff/scan', {
    method: 'POST',
    token: driverToken,
    body: {
      trackingNumber: bookedTrackingNumber,
      status: 'Out for delivery',
      facilityCode: 'YYZ-DEP-01',
    },
  });
  assert.equal(unassignedScan.status, 403);

  // Assign shipment to driver
  const assignRes = await apiJson(`/api/admin/shipments/${bookedShipmentId}/assign`, {
    method: 'PATCH',
    token: superAdminToken,
    body: { driverId, facilityCode: 'YYZ-DEP-01' },
  });
  assert.equal(assignRes.status, 200);

  // Driver advances assigned shipment to Out for delivery
  const outRes = await apiJson('/api/staff/scan', {
    method: 'POST',
    token: driverToken,
    body: {
      trackingNumber: bookedTrackingNumber,
      status: 'Out for delivery',
      facilityCode: 'YYZ-DEP-01',
      notes: 'Loaded onto Toronto van YYZ-04.',
    },
  });
  assert.equal(outRes.status, 200);

  // Delivered without POD signature/photo fails validation
  const missingPod = await apiJson('/api/staff/scan', {
    method: 'POST',
    token: driverToken,
    body: {
      trackingNumber: bookedTrackingNumber,
      status: 'Delivered',
      facilityCode: 'YYZ-DEP-01',
      signedBy: '',
    },
  });
  assert.equal(missingPod.status, 400);

  // Delivered with valid POD & sensitive internalNotes succeeds
  const tinyPngSig =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const deliverRes = await apiJson('/api/staff/scan', {
    method: 'POST',
    token: driverToken,
    body: {
      trackingNumber: bookedTrackingNumber,
      status: 'Delivered',
      facilityCode: 'YYZ-DEP-01',
      scanMethod: 'POD Signature',
      signedBy: 'David Park',
      signatureDataUrl: tinyPngSig,
      notes: 'Delivered to Toronto reception desk.',
      internalNotes: 'Gate code 9912 internal security note',
    },
  });
  assert.equal(deliverRes.status, 200);

  // Backward transition from terminal Delivered status is rejected
  const backwardRes = await apiJson('/api/staff/scan', {
    method: 'POST',
    token: driverToken,
    body: {
      trackingNumber: bookedTrackingNumber,
      status: 'Out for delivery',
      facilityCode: 'YYZ-DEP-01',
    },
  });
  assert.equal(backwardRes.status, 400);

  // Public tracking view exposes Delivered + POD signedBy while stripping internalNotes
  const publicTrack = await apiJson<{
    status: string;
    proofOfDelivery?: { signedBy: string };
    events: Array<{ internalNotes?: string }>;
  }>(`/api/track/${bookedTrackingNumber}`);
  assert.equal(publicTrack.status, 200);
  assert.equal(publicTrack.data.status, 'Delivered');
  assert.equal(publicTrack.data.proofOfDelivery?.signedBy, 'David Park');
  assert.equal(
    JSON.stringify(publicTrack.data).includes('Gate code 9912 internal security note'),
    false
  );
  assert.equal(
    publicTrack.data.events.some((e) => e.internalNotes !== undefined),
    false
  );
});
