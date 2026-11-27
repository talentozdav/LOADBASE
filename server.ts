import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  ALL_SHIPMENT_STATUSES,
  SHIPMENT_STATUSES,
  type CargoManifestRecord,
  type FacilityTransferRecord,
  type FacilityType,
  type IntegrationStatus,
  type PackageCategory,
  type ServiceMethodId,
  type ShipmentRecord,
  type ShipmentStatus,
} from './src/types/logistics.ts';
import { SERVER_BRAND } from './server/brand.ts';
import { calculateQuotes, COUNTRIES } from './server/rateEngine.ts';
import {
  type AuthenticatedRequest,
  checkLoginThrottle,
  clearFailedLogin,
  generateOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  isOriginAllowed,
  isPortalAdminRole,
  isStaffRole,
  isValidEmail,
  isValidPhone,
  isValidPostalCode,
  PORTAL_ADMIN_ROLES,
  rateLimit,
  recordFailedLogin,
  requireAuth,
  requireRoles,
  revokeToken,
  ROLE_ALLOWED_SCAN_STATUSES,
  sanitizePositiveNumber,
  sanitizeText,
  signAuthToken,
  verifyPassword,
} from './server/security.ts';
import { store, type StoredUser } from './server/store.ts';
import {
  createSignedShipmentFileUrl,
  getPersistenceMode,
  getSupabaseConfigStatus,
  uploadShipmentFileToStorage,
} from './server/supabase.ts';
import { testServerIntegration } from './server/integrations.ts';
import {
  createPaymentCheckoutSession,
  getPaymentProviderConfig,
  processVerifiedPaymentWebhook,
  recordOfflineSettlement,
} from './server/payments.ts';
import { dispatchTransactionalNotification, getNotificationProviderStatus } from './server/notifications.ts';
import {
  appendImmutableScanEvent,
  clearDriverGpsLocation,
  findShipmentByTrackingOrPayload,
  generateUnpredictableTrackingNumber,
  getStaffShipmentTrackingDetail,
  listFacilitiesFromRepo,
  listShipmentsForActor,
  recordFacilityTransfer,
  recordManualTrackingUpdate,
  sanitizeCustomerShipmentRecord,
  sanitizePublicTrackingRecord,
  syncCreatedShipmentToSupabase,
  syncFacilityToSupabase,
  syncManifestToSupabase,
  syncPickupToSupabase,
  updateDriverGpsLocation,
} from './server/trackingRepo.ts';

interface RequestWithRawBody extends Request {
  rawBody?: string;
  rawBodyBuffer?: Buffer;
}

const PORT = Number(process.env.PORT) || 3000;
const CANONICAL_ORIGIN = SERVER_BRAND.canonicalOrigin;
export const app = express();

app.set('trust proxy', 1);
app.use(
  express.json({
    limit: '5mb',
    verify: (req, _res, buf) => {
      (req as RequestWithRawBody).rawBody = buf.toString('utf8');
      (req as RequestWithRawBody).rawBodyBuffer = Buffer.from(buf);
    },
  })
);

app.use((req, res, next) => {
  if (
    process.env.FORCE_HTTPS === 'true' &&
    req.header('x-forwarded-proto') === 'http' &&
    req.hostname
  ) {
    res.redirect(301, `https://${req.hostname}${req.originalUrl}`);
    return;
  }
  if (req.secure || req.header('x-forwarded-proto') === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  const origin = req.headers.origin;
  if (req.path.startsWith('/api/') && origin) {
    if (!isOriginAllowed(origin)) {
      res.status(403).json({ error: 'CORS origin not permitted.' });
      return;
    }
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
});

function requirePersistenceAvailable(_req: Request, res: Response, next: NextFunction): void {
  if (getPersistenceMode() === 'unavailable') {
    res.status(503).json({
      error:
        'Database persistence is unavailable in production without SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY configuration.',
      code: 'DB_UNAVAILABLE',
    });
    return;
  }
  next();
}

function generateTrackingNumber(originCode: string, destCode: string): string {
  return generateUnpredictableTrackingNumber(originCode, destCode);
}

function addDaysIso(days: number): string {
  return new Date(Date.now() + days * 86400_000).toISOString();
}

function resolveFacilityCodeForCountry(countryCode: string): string {
  const fac = store.getState().facilities.find((f) => f.active && f.country === countryCode);
  return fac?.code || `${countryCode}-HUB-01`;
}

function getIntegrationsStatus(): IntegrationStatus[] {
  const sbStatus = getSupabaseConfigStatus();
  const paymentCfg = getPaymentProviderConfig();
  const notifCfg = getNotificationProviderStatus();
  const stripeReady = paymentCfg.configured;
  const mapsReady = Boolean(process.env.GOOGLE_MAPS_API_KEY?.trim() || process.env.VITE_GOOGLE_MAPS_API_KEY?.trim());
  const messagingReady = notifCfg.emailProvider !== 'unconfigured' || notifCfg.smsProvider !== 'unconfigured';
  const linehaulReady = Boolean(process.env.AIR_CARGO_LINEHAUL_API_KEY?.trim());

  return [
    {
      id: 'supabase',
      name: 'Supabase PostgreSQL, Auth & Storage',
      category: 'Database, Auth & Storage',
      configured: sbStatus.ready,
      mode: sbStatus.ready ? 'Live Connected' : 'Not Configured (Integration Ready)',
      requiredEnvVars: ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'],
      capabilities: [
        'PostgreSQL Persistence (Core Tables + RLS)',
        'Supabase Auth JWT Verification',
        'Private Storage Buckets (loadbaze-documents, loadbaze-shipment-images)',
      ],
    },
    {
      id: 'stripe',
      name: 'Stripe Payments & Commercial Billing',
      category: 'Payment Gateway',
      configured: stripeReady,
      mode: stripeReady ? 'Live Connected' : 'Not Configured (Integration Ready)',
      requiredEnvVars: ['STRIPE_SECRET_KEY'],
      capabilities: ['Card & SEPA Debit Checkout', 'Corporate Invoicing', 'Webhook Verification'],
    },
    {
      id: 'maps',
      name: 'Google Maps Platform (Routing & Address)',
      category: 'Mapping & Geocoding',
      configured: mapsReady,
      mode: mapsReady ? 'Live Connected' : 'Not Configured (Integration Ready)',
      requiredEnvVars: ['GOOGLE_MAPS_API_KEY'],
      capabilities: ['Address Validation', 'Hub & Depot Geolocation', 'Delivery Route Matrix'],
    },
    {
      id: 'messaging',
      name: 'Email & SMS Notification Gateway (Resend / Twilio)',
      category: 'Messaging',
      configured: messagingReady,
      mode: messagingReady ? 'Live Connected' : 'Not Configured (Integration Ready)',
      requiredEnvVars: ['RESEND_API_KEY', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN'],
      capabilities: ['Milestone Email Alerts', 'Delivery Attempt Notifications', 'Customs Release Updates'],
    },
    {
      id: 'air_linehaul',
      name: 'Commercial Air & Ocean Cargo Linehaul',
      category: 'Linehaul Transport',
      configured: linehaulReady,
      mode: linehaulReady ? 'Live Connected' : 'Not Configured (Integration Ready)',
      requiredEnvVars: ['AIR_CARGO_LINEHAUL_API_KEY'],
      capabilities: ['Transatlantic ULD Flight Milestones', 'Port Departure Schedules', 'Airport-to-Hub Manifests'],
    },
  ];
}

// ============================================================================
// PUBLIC ENDPOINTS
// ============================================================================

app.get('/api/health', (_req, res) => {
  const sb = getSupabaseConfigStatus();
  const persistenceMode = getPersistenceMode();
  const status = persistenceMode === 'unavailable' ? 'degraded' : 'ok';
  res.status(persistenceMode === 'unavailable' ? 503 : 200).json({
    status,
    brand: SERVER_BRAND.companyName,
    canonicalOrigin: CANONICAL_ORIGIN,
    persistenceMode,
    supabase: sb,
    payments: getPaymentProviderConfig(),
    notifications: getNotificationProviderStatus(),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/meta', async (_req, res) => {
  const s = store.getState();
  const { facilities } = await listFacilitiesFromRepo();
  res.json({
    brand: 'NINECARGO',
    canonicalOrigin: CANONICAL_ORIGIN,
    countries: COUNTRIES,
    services: s.rateConfigs.filter((r) => r.active),
    zones: s.zoneConfigs.filter((z) => z.active),
    facilities: facilities.filter((f) => f.active),
    statuses: SHIPMENT_STATUSES,
    complianceSummary: {
      prohibitedCount: s.complianceRule.prohibitedKeywords.length,
      restrictedCountries: s.complianceRule.restrictedCountries,
      highValueThresholdUsd: s.complianceRule.highValueThresholdUsd,
    },
  });
});

app.get('/api/facilities', async (_req, res) => {
  const { facilities, dataSource } = await listFacilitiesFromRepo();
  res.json({ facilities, dataSource });
});

app.post('/api/quotes', rateLimit('quotes', 45, 60_000), (req, res) => {
  const s = store.getState();
  const body = req.body || {};
  const originCountry = sanitizeText(body.originCountry, 4).toUpperCase() || 'DE';
  const destinationCountry = sanitizeText(body.destinationCountry, 4).toUpperCase() || 'US';
  const originCity = sanitizeText(body.originCity, 80);
  const destinationCity = sanitizeText(body.destinationCity, 80);
  const weightKg = sanitizePositiveNumber(body.weightKg, 5, 50_000);
  const lengthCm = sanitizePositiveNumber(body.lengthCm, 30, 1500);
  const widthCm = sanitizePositiveNumber(body.widthCm, 20, 1500);
  const heightCm = sanitizePositiveNumber(body.heightCm, 15, 1500);
  const declaredValueUsd = sanitizePositiveNumber(body.declaredValueUsd, 250, 10_000_000);
  const methodId = sanitizeText(body.methodId, 40) as ServiceMethodId | '';
  const packageCategory = (sanitizeText(body.packageCategory, 80) ||
    'E-commerce Retail Goods') as PackageCategory;
  const currency = (sanitizeText(body.currency, 6).toUpperCase() || 'USD') as 'USD' | 'EUR' | 'GBP' | 'CAD';
  const isBusinessAccount = Boolean(body.isBusinessAccount);

  const quotes = calculateQuotes(
    {
      originCountry,
      originCity,
      destinationCountry,
      destinationCity,
      weightKg,
      lengthCm,
      widthCm,
      heightCm,
      methodId: methodId || undefined,
      packageCategory,
      declaredValueUsd,
      currency,
      isBusinessAccount,
      negotiatedDiscountPct: isBusinessAccount ? 12 : 0,
    },
    s.rateConfigs,
    s.zoneConfigs,
    s.complianceRule
  );

  res.json({
    quotes,
    disclaimer:
      'Estimates calculated from the NINECARGO Tariff Engine (ninecargo.com) for Europe, the United States, and Canada. Final duties, VAT, and destination customs levies depend on HS classification and destination country regulations.',
  });
});

app.get('/api/track/:trackingNumber', requirePersistenceAvailable, rateLimit('track', 60, 60_000), async (req, res) => {
  const code = sanitizeText(req.params.trackingNumber, 80).toUpperCase();
  if (!code) {
    res.status(400).json({ error: 'Tracking number is required.' });
    return;
  }
  const { shipment, dataSource } = await findShipmentByTrackingOrPayload(code);
  if (!shipment) {
    res.status(404).json({ error: `No shipment found matching tracking number ${code}.` });
    return;
  }

  res.json(sanitizePublicTrackingRecord(shipment, dataSource));
});

app.post('/api/track/batch', rateLimit('track', 30, 60_000), async (req, res) => {
  const rawList = Array.isArray(req.body?.trackingNumbers) ? req.body.trackingNumbers.slice(0, 15) : [];
  const codes = rawList.map((c: unknown) => sanitizeText(c, 80).toUpperCase()).filter(Boolean);
  if (codes.length === 0) {
    res.status(400).json({ error: 'Provide at least one tracking number.' });
    return;
  }
  const results = await Promise.all(
    codes.map(async (code: string) => {
      const { shipment, dataSource } = await findShipmentByTrackingOrPayload(code);
      return shipment
        ? { found: true, trackingNumber: code, shipment: sanitizePublicTrackingRecord(shipment, dataSource) }
        : { found: false, trackingNumber: code };
    })
  );
  res.json({ results });
});

app.post('/api/newsletter', rateLimit('newsletter', 15, 60_000), (req, res) => {
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  if (!isValidEmail(email)) {
    res.status(400).json({ error: 'Please enter a valid email address.' });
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
  res.json({ ok: true, message: 'Subscribed to NINECARGO Courier & Corridor Briefings (ninecargo.com).' });
});

app.post('/api/contact', rateLimit('contact', 15, 60_000), (req, res) => {
  const name = sanitizeText(req.body?.name, 100);
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const company = sanitizeText(req.body?.company, 120);
  const message = sanitizeText(req.body?.message, 1500);
  if (!name || !isValidEmail(email) || message.length < 10) {
    res.status(400).json({ error: 'Please provide your name, a valid email, and a message (min 10 chars).' });
    return;
  }
  const s = store.getState();
  s.contactInquiries.unshift({
    id: `inq_${crypto.randomUUID().slice(0, 8)}`,
    name,
    email,
    company,
    message,
    createdAt: new Date().toISOString(),
  });
  store.save();
  res.json({ ok: true, reference: `INQ-${crypto.randomInt(10000, 99999)}` });
});

// ============================================================================
// AUTHENTICATION & ACCOUNT ROUTES
// ============================================================================

app.get('/api/auth/admin-status', (_req, res) => {
  const envPasscodeActive = Boolean(process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim());
  const demoAccountsEnabled =
    process.env.NODE_ENV !== 'production' || process.env.ENABLE_DEMO_ACCOUNTS === 'true';
  res.json({
    adminClaimed: store.hasAdminClaimed(),
    envPasscodeActive,
    bootstrapConfigured: store.isBootstrapConfigured(),
    demoAccountsEnabled,
  });
});

app.post('/api/auth/claim-admin', requirePersistenceAvailable, rateLimit('auth_bootstrap', 10, 60_000), (req, res) => {
  const s = store.getState();
  if (store.hasAdminClaimed()) {
    res.status(403).json({ error: 'Super Admin access has already been claimed. Please sign in normally.' });
    return;
  }

  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const fullName = sanitizeText(req.body?.fullName, 100) || 'Global Operations Administrator';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';

  if (!isValidEmail(email)) {
    res.status(400).json({ error: 'Valid administrator email is required.' });
    return;
  }

  const secretCheck = store.verifyBootstrapSecret(passcode);
  if (!secretCheck.ok) {
    store.addAudit({
      actorId: 'anonymous',
      actorEmail: email,
      actorRole: 'anonymous',
      action: 'ADMIN_BOOTSTRAP_DENIED',
      target: email,
      details: secretCheck.error || 'Bootstrap secret verification failed.',
      ip: req.ip || 'unknown',
    });
    res.status(403).json({ error: secretCheck.error });
    return;
  }

  if (password.length < 10) {
    res.status(400).json({ error: 'Administrator password must be at least 10 characters.' });
    return;
  }

  // Never allow bootstrap claim to take over or promote an existing user account
  if (s.users.some((u) => u.email === email)) {
    res.status(409).json({
      error: 'An account with this email already exists. Bootstrap requires a dedicated new administrator email.',
    });
    return;
  }

  const user: StoredUser = {
    id: crypto.randomUUID(),
    email,
    passwordHash: hashPassword(password),
    fullName,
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
  store.addAudit({
    actorId: user.id,
    actorEmail: user.email,
    actorRole: 'super_admin',
    action: 'ADMIN_BOOTSTRAP_CLAIMED',
    target: user.email,
    details: 'Initial Super Admin account claimed via verified bootstrap secret.',
    ip: req.ip || 'unknown',
  });

  const token = signAuthToken({ sub: user.id, email: user.email, role: user.role });
  res.status(201).json({ token, user: store.toPublicUser(user) });
});

app.post('/api/auth/register', requirePersistenceAvailable, rateLimit('auth_register', 15, 60_000), async (req, res) => {
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const fullName = sanitizeText(req.body?.fullName, 100);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const accountType = req.body?.accountType === 'business' ? 'business' : 'individual';
  const companyName = sanitizeText(req.body?.companyName, 120);
  const phone = sanitizeText(req.body?.phone, 40);
  const country = sanitizeText(req.body?.country, 4).toUpperCase() || 'DE';

  if (!isValidEmail(email) || !fullName || password.length < 8) {
    res.status(400).json({ error: 'Full name, valid email, and password (8+ chars) are required.' });
    return;
  }
  if (phone && !isValidPhone(phone)) {
    res.status(400).json({ error: 'Please provide a valid international contact phone number.' });
    return;
  }

  const s = store.getState();
  if (s.users.some((u) => u.email === email)) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const nowIso = new Date().toISOString();
  const newUser: StoredUser = {
    id: crypto.randomUUID(),
    email,
    passwordHash: hashPassword(password),
    fullName,
    role: 'customer',
    accountType,
    companyName: accountType === 'business' ? companyName || `${fullName} Logistics` : companyName,
    phone,
    country,
    negotiatedDiscountPct: accountType === 'business' ? 10 : 0,
    emailVerified: false,
    notificationPrefs: { email: true, sms: false, inApp: true },
    deliveryPreferences: {
      signatureRequired: true,
      safeDropAllowed: false,
      preferredWindow: '09:00 – 13:00 Local',
      deliveryInstructions: '',
    },
    apiReadyKeyPrefix: accountType === 'business' ? `nc_live_${crypto.randomBytes(4).toString('hex')}` : undefined,
    createdAt: nowIso,
  };

  const verificationRaw = generateOpaqueToken(24);
  s.emailVerificationTokens.push({
    id: crypto.randomUUID(),
    userId: newUser.id,
    email: newUser.email,
    tokenHash: hashOpaqueToken(verificationRaw),
    expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(),
    createdAt: nowIso,
  });

  s.users.push(newUser);
  await dispatchTransactionalNotification({
    userId: newUser.id,
    email: newUser.email,
    phone: newUser.phone,
    prefs: newUser.notificationPrefs,
    subject: `Welcome to ${SERVER_BRAND.companyName} Courier Network`,
    body:
      accountType === 'business'
        ? `Your Business Account is ready. Verify your email using verification code ${verificationRaw.slice(0, 12)} in account settings when email delivery is configured.`
        : 'Your customer portal is ready for parcel bookings, printable labels, customs PDFs, and live tracking.',
  });

  store.addAudit({
    actorId: newUser.id,
    actorEmail: newUser.email,
    actorRole: 'customer',
    action: 'USER_REGISTERED',
    target: newUser.email,
    details: `Registered ${accountType} account.`,
    ip: req.ip || 'unknown',
  });

  const token = signAuthToken({ sub: newUser.id, email: newUser.email, role: newUser.role });
  res.status(201).json({ token, user: store.toPublicUser(newUser) });
});

app.post('/api/auth/login', requirePersistenceAvailable, rateLimit('auth_login', 25, 60_000), (req, res) => {
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const ip = req.ip || 'unknown';
  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required.' });
    return;
  }

  const throttle = checkLoginThrottle(ip, email);
  if (!throttle.allowed) {
    res.setHeader('Retry-After', String(throttle.retryAfterSec || 900));
    res.status(429).json({
      error: `Too many failed sign-in attempts. Account login temporarily locked for ${throttle.retryAfterSec || 900} seconds.`,
    });
    return;
  }

  const user = store.getState().users.find((u) => u.email === email);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    recordFailedLogin(ip, email);
    store.addAudit({
      actorId: 'anonymous',
      actorEmail: email,
      actorRole: 'anonymous',
      action: 'USER_LOGIN_FAILED',
      target: email,
      details: 'Invalid credentials submitted.',
      ip,
    });
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  clearFailedLogin(ip, email);
  store.addAudit({
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'USER_LOGIN',
    target: user.email,
    details: 'Authenticated via credentials.',
    ip,
  });
  const token = signAuthToken({ sub: user.id, email: user.email, role: user.role });
  res.json({ token, user: store.toPublicUser(user) });
});

app.post('/api/auth/logout', requireAuth, async (req: AuthenticatedRequest, res) => {
  await revokeToken(req.authUser!.jti, req.authUser!.exp);
  store.addAudit({
    actorId: req.authUser!.sub,
    actorEmail: req.authUser!.email,
    actorRole: req.authUser!.role,
    action: 'USER_LOGOUT',
    target: req.authUser!.email,
    details: 'Session token revoked upon explicit sign-out.',
    ip: req.ip || 'unknown',
  });
  res.json({ ok: true });
});

app.post('/api/auth/password-reset/request', requirePersistenceAvailable, rateLimit('auth_reset', 8, 60_000), async (req, res) => {
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  if (!isValidEmail(email)) {
    res.status(400).json({ error: 'Valid email address is required.' });
    return;
  }
  const s = store.getState();
  const user = s.users.find((u) => u.email === email);
  if (user) {
    const rawToken = generateOpaqueToken(24);
    const now = Date.now();
    s.passwordResetTokens.push({
      id: crypto.randomUUID(),
      userId: user.id,
      email: user.email,
      tokenHash: hashOpaqueToken(rawToken),
      expiresAt: new Date(now + 60 * 60_000).toISOString(),
      createdAt: new Date(now).toISOString(),
    });
    store.save();

    await dispatchTransactionalNotification({
      userId: user.id,
      email: user.email,
      prefs: { email: true, sms: false, inApp: false },
      subject: `${SERVER_BRAND.companyName} Password Reset Request`,
      body: `Use this one-time reset token within 60 minutes: ${rawToken}. If you did not request this, ignore this message.`,
    });

    store.addAudit({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'PASSWORD_RESET_REQUESTED',
      target: user.email,
      details: 'Issued time-limited password reset token.',
      ip: req.ip || 'unknown',
    });
  }

  res.json({
    ok: true,
    message: 'If an account matches this email, a password reset token has been dispatched.',
  });
});

app.post('/api/auth/password-reset/confirm', requirePersistenceAvailable, rateLimit('auth_reset', 10, 60_000), (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  if (!token || newPassword.length < 8) {
    res.status(400).json({ error: 'Valid reset token and new password (8+ chars) are required.' });
    return;
  }

  const s = store.getState();
  const hashed = hashOpaqueToken(token);
  const nowMs = Date.now();
  const rec = s.passwordResetTokens.find(
    (r) => r.tokenHash === hashed && !r.usedAt && new Date(r.expiresAt).getTime() > nowMs
  );
  if (!rec) {
    res.status(400).json({ error: 'Password reset token is invalid or expired.' });
    return;
  }

  const user = s.users.find((u) => u.id === rec.userId);
  if (!user) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }

  user.passwordHash = hashPassword(newPassword);
  rec.usedAt = new Date().toISOString();
  store.addAudit({
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'PASSWORD_RESET_COMPLETED',
    target: user.email,
    details: 'Password updated via verified reset token.',
    ip: req.ip || 'unknown',
  });
  res.json({ ok: true, message: 'Password updated. You may now sign in.' });
});

app.post('/api/auth/demo-customer', requirePersistenceAvailable, rateLimit('auth_demo', 20, 60_000), (req, res) => {
  if (process.env.NODE_ENV === 'production' && process.env.ENABLE_DEMO_ACCOUNTS !== 'true') {
    res.status(403).json({ error: 'Demo customer accounts are disabled in production.' });
    return;
  }
  const mode = req.body?.mode === 'business' ? 'business' : 'individual';
  const targetId = mode === 'business' ? 'usr_demo_business' : 'usr_demo_customer';
  const user = store.getState().users.find((u) => u.id === targetId && u.role === 'customer');
  if (!user) {
    res.status(404).json({ error: 'Demo customer account is unavailable.' });
    return;
  }
  const token = signAuthToken({ sub: user.id, email: user.email, role: user.role });
  res.json({ token, user: store.toPublicUser(user), demoSession: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  const user = store.getState().users.find((u) => u.id === req.authUser!.sub);
  if (!user) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  res.json({ user: store.toPublicUser(user) });
});

app.patch('/api/auth/profile', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const user = s.users.find((u) => u.id === req.authUser!.sub);
  if (!user) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  if (req.body?.fullName) user.fullName = sanitizeText(req.body.fullName, 100);
  if (typeof req.body?.companyName === 'string') user.companyName = sanitizeText(req.body.companyName, 120);
  if (typeof req.body?.phone === 'string') user.phone = sanitizeText(req.body.phone, 40);
  if (typeof req.body?.country === 'string') user.country = sanitizeText(req.body.country, 4).toUpperCase();
  if (req.body?.notificationPrefs) {
    user.notificationPrefs = {
      email: Boolean(req.body.notificationPrefs.email),
      sms: Boolean(req.body.notificationPrefs.sms),
      inApp: Boolean(req.body.notificationPrefs.inApp),
    };
  }
  if (req.body?.deliveryPreferences) {
    user.deliveryPreferences = {
      signatureRequired: Boolean(req.body.deliveryPreferences.signatureRequired),
      safeDropAllowed: Boolean(req.body.deliveryPreferences.safeDropAllowed),
      preferredWindow: sanitizeText(req.body.deliveryPreferences.preferredWindow, 40) || '09:00 – 13:00 Local',
      deliveryInstructions: sanitizeText(req.body.deliveryPreferences.deliveryInstructions, 200),
    };
  }
  store.save();
  res.json({ user: store.toPublicUser(user) });
});

app.get('/api/auth/export-data', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const user = s.users.find((u) => u.id === req.authUser!.sub);
  if (!user) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  const uid = user.id;
  res.json({
    exportedAt: new Date().toISOString(),
    gdprNotice: 'Personal data export under GDPR Article 20.',
    profile: store.toPublicUser(user),
    shipments: s.shipments.filter((x) => x.customerId === uid).map(sanitizeCustomerShipmentRecord),
    invoices: s.invoices.filter((x) => x.customerId === uid),
    addresses: s.addresses.filter((x) => x.customerId === uid),
    tickets: s.tickets.filter((x) => x.customerId === uid),
  });
});

// ============================================================================
// CUSTOMER SHIPMENTS, BULK CSV, INVOICES, PICKUPS, ADDRESSES, SUPPORT
// ============================================================================

app.get('/api/shipments', requireAuth, requirePersistenceAvailable, async (req: AuthenticatedRequest, res) => {
  const auth = req.authUser!;
  const search = sanitizeText(req.query?.search, 120) || undefined;
  try {
    const { shipments, dataSource } = await listShipmentsForActor({
      userId: auth.sub,
      role: auth.role,
      isStaff: isStaffRole(auth.role),
      search,
    });
    res.json({ shipments, dataSource });
  } catch (err: unknown) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to retrieve shipments.',
    });
  }
});

async function createShipmentFromPayload(
  body: Record<string, unknown>,
  user: StoredUser,
  ip: string,
  options?: { idempotencyKey?: string; skipTermsCheck?: boolean }
): Promise<{ shipment?: ShipmentRecord; duplicate?: boolean; error?: string }> {
  const s = store.getState();
  const rawIdempotencyKey =
    sanitizeText(options?.idempotencyKey || body.idempotencyKey, 120) || undefined;

  if (rawIdempotencyKey) {
    const existing = s.shipments.find(
      (sh) => sh.customerId === user.id && sh.idempotencyKey === rawIdempotencyKey
    );
    if (existing) {
      return { shipment: existing, duplicate: true };
    }
  }

  if (!options?.skipTermsCheck) {
    if (body.prohibitedGoodsConfirmed !== true || body.termsAccepted !== true) {
      return {
        error:
          'You must confirm prohibited-goods compliance and accept NINECARGO shipping terms before booking.',
      };
    }
  }

  const senderCountry = sanitizeText(body.senderCountry, 4).toUpperCase() || user.country || 'DE';
  const recipientCountry = sanitizeText(body.recipientCountry, 4).toUpperCase() || 'US';
  const senderCity = sanitizeText(body.senderCity, 80);
  const recipientCity = sanitizeText(body.recipientCity, 80);
  const senderName = sanitizeText(body.senderName, 100) || user.fullName;
  const recipientName = sanitizeText(body.recipientName, 100);
  const senderAddress = sanitizeText(body.senderAddress, 180);
  const recipientAddress = sanitizeText(body.recipientAddress, 180);
  const senderPhone = sanitizeText(body.senderPhone, 40) || user.phone || '';
  const recipientPhone = sanitizeText(body.recipientPhone, 40);
  const senderEmail = sanitizeText(body.senderEmail, 160).toLowerCase() || user.email;
  const recipientEmail = sanitizeText(body.recipientEmail, 160).toLowerCase();
  const senderPostalCode = sanitizeText(body.senderPostalCode, 20);
  const recipientPostalCode = sanitizeText(body.recipientPostalCode, 20);
  const collectionMethod = body.collectionMethod === 'dropoff' ? ('dropoff' as const) : ('pickup' as const);
  const deliveryMethod = body.deliveryMethod === 'depot_pickup' ? ('depot_pickup' as const) : ('door' as const);
  const currency = (sanitizeText(body.currency, 6).toUpperCase() || 'USD') as 'USD' | 'EUR' | 'GBP' | 'CAD';
  const description = sanitizeText(body.description, 200);
  const hsCode = sanitizeText(body.hsCode, 20) || '8471.30.00';
  const serviceMethod = (sanitizeText(body.serviceMethod, 40) || 'express_air') as ServiceMethodId;
  const packageCategory = (sanitizeText(body.packageCategory, 80) ||
    'E-commerce Retail Goods') as PackageCategory;

  if (!senderCity || !recipientCity || !recipientName || !recipientAddress || !description) {
    return { error: 'Sender city, recipient name/address/city, and goods description are required.' };
  }
  if (!isValidPhone(senderPhone) || !isValidPhone(recipientPhone)) {
    return { error: 'Valid international sender and recipient contact phone numbers are required.' };
  }
  if (senderEmail && !isValidEmail(senderEmail)) {
    return { error: 'Sender email format is invalid.' };
  }
  if (recipientEmail && !isValidEmail(recipientEmail)) {
    return { error: 'Recipient email format is invalid.' };
  }
  if (!isValidPostalCode(senderPostalCode) || !isValidPostalCode(recipientPostalCode)) {
    return { error: 'Postal code format is invalid.' };
  }

  const weightKg = sanitizePositiveNumber(body.weightKg, 5, 25000);
  const lengthCm = sanitizePositiveNumber(body.lengthCm, 30, 1500);
  const widthCm = sanitizePositiveNumber(body.widthCm, 25, 1500);
  const heightCm = sanitizePositiveNumber(body.heightCm, 20, 1500);
  const declaredValueUsd = sanitizePositiveNumber(body.declaredValueUsd, 100, 10_000_000);
  const quantity = Math.max(1, Math.round(sanitizePositiveNumber(body.quantity, 1, 10000)));
  const incoterms = (['DAP', 'DDP', 'EXW', 'FOB', 'CIF'].includes(String(body.incoterms))
    ? String(body.incoterms)
    : 'DAP') as ShipmentRecord['incoterms'];

  const lowerDesc = description.toLowerCase();
  for (const kw of s.complianceRule.prohibitedKeywords) {
    if (lowerDesc.includes(kw.toLowerCase())) {
      return { error: `Shipment blocked by compliance screening: prohibited goods keyword "${kw}".` };
    }
  }

  const quotes = calculateQuotes(
    {
      originCountry: senderCountry,
      originCity: senderCity,
      destinationCountry: recipientCountry,
      destinationCity: recipientCity,
      weightKg,
      lengthCm,
      widthCm,
      heightCm,
      methodId: serviceMethod,
      packageCategory,
      declaredValueUsd,
      currency,
      isBusinessAccount: user.accountType === 'business',
      negotiatedDiscountPct: user.negotiatedDiscountPct,
    },
    s.rateConfigs,
    s.zoneConfigs,
    s.complianceRule
  );

  const quote = quotes[0];
  if (!quote || quote.blocked) {
    return {
      error: quote?.complianceAlerts.join(' ') || 'Selected service or corridor requires manual compliance approval.',
    };
  }

  const nowIso = new Date().toISOString();
  const shipmentId = crypto.randomUUID();
  const invoiceId = crypto.randomUUID();
  const orderReference = `ORD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const trackingNumber = generateTrackingNumber(senderCountry, recipientCountry);
  const trackingToken = trackingNumber.split('-')[2] || trackingNumber.slice(-10);
  const originFacilityCode =
    sanitizeText(body.originFacilityCode, 20) || resolveFacilityCodeForCountry(senderCountry);
  const destinationFacilityCode =
    sanitizeText(body.destinationFacilityCode, 20) || resolveFacilityCodeForCountry(recipientCountry);
  const barcodePayload = `LBZ|${senderCountry}${recipientCountry}|${trackingToken}|${originFacilityCode}|${destinationFacilityCode}|${quote.methodId.toUpperCase().slice(0, 3)}`;
  const shouldSchedulePickup = Boolean(body.schedulePickup) && collectionMethod === 'pickup';
  const initialStatus: ShipmentStatus = shouldSchedulePickup ? 'Collection scheduled' : 'Shipment booking';

  const shipment: ShipmentRecord = {
    id: shipmentId,
    orderReference,
    trackingNumber,
    barcodePayload,
    customerId: user.id,
    customerEmail: user.email,
    senderName,
    senderCompany: sanitizeText(body.senderCompany, 120) || user.companyName,
    senderEmail,
    senderPostalCode: senderPostalCode || undefined,
    senderCity,
    senderCountry,
    senderAddress: senderAddress || `${senderCity} Dispatch Address`,
    senderPhone,
    recipientName,
    recipientCompany: sanitizeText(body.recipientCompany, 120),
    recipientEmail: recipientEmail || undefined,
    recipientPostalCode: recipientPostalCode || undefined,
    recipientCity,
    recipientCountry,
    recipientAddress,
    recipientPhone,
    originFacilityCode,
    destinationFacilityCode,
    currentFacilityCode: originFacilityCode,
    collectionMethod,
    deliveryMethod,
    serviceMethod: quote.methodId,
    serviceName: quote.serviceName,
    packageCategory,
    description,
    hsCode,
    quantity,
    actualWeightKg: quote.actualWeightKg,
    lengthCm,
    widthCm,
    heightCm,
    dimensionalWeightKg: quote.dimensionalWeightKg,
    chargeableWeightKg: quote.chargeableWeightKg,
    declaredValueUsd,
    currency: quote.currency,
    taxesUsd: quote.taxesUsd,
    handlingFeeUsd: quote.handlingFeeUsd,
    totalCostUsd: quote.totalUsd,
    incoterms,
    status: initialStatus,
    paymentStatus: 'unpaid',
    currentLocation: `${senderCity}, ${senderCountry}`,
    estimatedDelivery: addDaysIso(quote.maxTransitDays),
    quoteId: quote.quoteId,
    idempotencyKey: rawIdempotencyKey,
    termsAcceptedAt: nowIso,
    prohibitedGoodsConfirmed: true,
    createdAt: nowIso,
    updatedAt: nowIso,
    invoiceId,
    deliveryPreferences: user.deliveryPreferences,
    carrierIntegrationMode: 'NINECARGO Courier Network',
    isDemoShipment: false,
    events: [
      {
        id: crypto.randomUUID(),
        shipmentId,
        trackingNumber,
        status: 'Shipment booking',
        location: `${senderCity}, ${senderCountry}`,
        facilityCode: originFacilityCode,
        scanMethod: 'System Event',
        timestamp: nowIso,
        notes: `Order ${orderReference} & barcode ${trackingNumber} created (${quote.serviceName}, HS ${hsCode}).`,
        handler: user.fullName || 'Customer Portal',
        staffId: user.id,
        operatorRole: 'customer',
      },
      ...(shouldSchedulePickup
        ? [
            {
              id: crypto.randomUUID(),
              shipmentId,
              trackingNumber,
              status: 'Collection scheduled' as ShipmentStatus,
              location: `${senderCity}, ${senderCountry}`,
              facilityCode: originFacilityCode,
              scanMethod: 'System Event' as const,
              timestamp: nowIso,
              notes: 'NINECARGO courier collection window scheduled for origin address.',
              handler: 'NINECARGO Dispatch',
              operatorRole: 'system' as const,
            },
          ]
        : []),
    ],
  };

  s.shipments.unshift(shipment);
  s.invoices.unshift({
    id: invoiceId,
    invoiceNumber: `INV-2026-${crypto.randomInt(2000, 9999)}`,
    shipmentId,
    trackingNumber,
    customerId: user.id,
    customerName: user.companyName || user.fullName,
    customerEmail: user.email,
    amountUsd: quote.totalUsd,
    currency: quote.currency,
    breakdown: {
      baseFreightUsd: quote.baseFreightUsd,
      fuelSurchargeUsd: quote.fuelSurchargeUsd,
      handlingFeeUsd: quote.handlingFeeUsd,
      customsBrokerageUsd: quote.customsBrokerageUsd,
      insuranceUsd: quote.insuranceUsd,
      taxesUsd: quote.taxesUsd,
      discountUsd: quote.businessDiscountUsd,
    },
    status: 'unpaid',
    paymentMode: 'Pending Payment',
    issuedAt: nowIso,
  });

  if (shouldSchedulePickup) {
    const pickup = {
      id: crypto.randomUUID(),
      pickupCode: `PKP-${crypto.randomInt(1000, 9999)}`,
      customerId: user.id,
      shipmentId,
      trackingNumber,
      companyOrName: shipment.senderCompany || shipment.senderName,
      address: shipment.senderAddress,
      city: shipment.senderCity,
      country: shipment.senderCountry,
      pickupDate: sanitizeText(body.pickupDate, 20) || addDaysIso(1).slice(0, 10),
      timeWindow: sanitizeText(body.pickupWindow, 40) || '09:00 – 13:00 Local',
      packageCount: quantity,
      totalWeightKg: quote.actualWeightKg,
      status: 'scheduled' as const,
      createdAt: nowIso,
    };
    s.pickups.unshift(pickup);
    await syncPickupToSupabase(pickup);
  }

  await dispatchTransactionalNotification({
    userId: user.id,
    email: senderEmail,
    phone: senderPhone,
    prefs: user.notificationPrefs,
    subject: `Parcel Label Ready: ${trackingNumber} (${orderReference})`,
    body: `${senderCity} (${senderCountry}) → ${recipientCity} (${recipientCountry}) routed via ${originFacilityCode} → ${destinationFacilityCode}. Total ${quote.currency} ${quote.totalUsd.toFixed(2)}.`,
    trackingNumber,
  });

  store.addAudit({
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'SHIPMENT_CREATED',
    target: trackingNumber,
    details: `${orderReference} · ${quote.serviceName} · ${quote.chargeableWeightKg} kg · ${quote.currency} ${quote.totalUsd}`,
    ip,
  });

  return { shipment };
}

app.post('/api/shipments', requireAuth, requirePersistenceAvailable, rateLimit('create_shipment', 30, 60_000), async (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const user = s.users.find((u) => u.id === req.authUser!.sub);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const idempotencyKey = sanitizeText(req.header('Idempotency-Key') || req.body?.idempotencyKey, 120) || undefined;
  const result = await createShipmentFromPayload(req.body || {}, user, req.ip || 'unknown', { idempotencyKey });
  if (result.error || !result.shipment) {
    res.status(400).json({ error: result.error || 'Unable to create shipment.' });
    return;
  }
  if (result.duplicate) {
    res.status(200).json({
      shipment: user.role === 'customer' ? sanitizeCustomerShipmentRecord(result.shipment) : result.shipment,
      dataSource: result.shipment.dataSource || 'local_demo_store',
      idempotentReplay: true,
    });
    return;
  }
  const dataSource = await syncCreatedShipmentToSupabase(result.shipment);
  result.shipment.dataSource = dataSource;
  res.status(201).json({
    shipment: user.role === 'customer' ? sanitizeCustomerShipmentRecord(result.shipment) : result.shipment,
    dataSource,
  });
});

app.post('/api/shipments/bulk', requireAuth, requirePersistenceAvailable, rateLimit('bulk_shipment', 10, 60_000), async (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const user = s.users.find((u) => u.id === req.authUser!.sub);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 50) : [];
  if (rows.length === 0) {
    res.status(400).json({ error: 'Provide at least one shipment row for bulk import.' });
    return;
  }
  const created: ShipmentRecord[] = [];
  const errors: Array<{ rowIndex: number; error: string }> = [];
  for (let idx = 0; idx < rows.length; idx++) {
    const out = await createShipmentFromPayload(rows[idx] as Record<string, unknown>, user, req.ip || 'unknown', {
      skipTermsCheck: Boolean(req.body?.termsAccepted),
    });
    if (out.shipment) {
      out.shipment.dataSource = await syncCreatedShipmentToSupabase(out.shipment);
      created.push(user.role === 'customer' ? sanitizeCustomerShipmentRecord(out.shipment) : out.shipment);
    } else {
      errors.push({ rowIndex: idx + 1, error: out.error || 'Invalid row' });
    }
  }
  res.status(201).json({ created, errors });
});

app.get('/api/invoices', requireAuth, requirePersistenceAvailable, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const auth = req.authUser!;
  if (auth.role === 'delivery_driver' || auth.role === 'collection_courier') {
    res.status(403).json({ error: 'Field drivers and collection couriers cannot access billing invoices.' });
    return;
  }
  const invoices = isPortalAdminRole(auth.role)
    ? s.invoices
    : s.invoices.filter((inv) => inv.customerId === auth.sub);
  res.json({ invoices });
});

app.post('/api/invoices/:id/pay', requireAuth, (_req: AuthenticatedRequest, res) => {
  res.status(410).json({
    error:
      'Direct instant invoice settlement is disabled. Use POST /api/payments/checkout for verified payment gateway processing or corporate wire reconciliation.',
  });
});

app.post('/api/payments/checkout', requireAuth, requirePersistenceAvailable, rateLimit('payments', 15, 60_000), async (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const invoiceId = sanitizeText(req.body?.invoiceId, 80);
  const invoice = s.invoices.find((i) => i.id === invoiceId);
  if (!invoice) {
    res.status(404).json({ error: 'Invoice not found.' });
    return;
  }
  if (invoice.customerId !== req.authUser!.sub && !['super_admin', 'finance_officer'].includes(req.authUser!.role)) {
    res.status(403).json({ error: 'Access denied for this invoice.' });
    return;
  }

  const shipment = s.shipments.find((sh) => sh.id === invoice.shipmentId);
  const originUrl = req.headers.origin || CANONICAL_ORIGIN;
  const idempotencyKey = sanitizeText(req.header('Idempotency-Key') || req.body?.idempotencyKey, 120) || undefined;

  const outcome = await createPaymentCheckoutSession({
    invoice,
    shipment,
    originUrl,
    idempotencyKey,
  });

  if (!outcome.ok) {
    res.status(outcome.statusCode).json({ error: outcome.error });
    return;
  }

  store.addAudit({
    actorId: req.authUser!.sub,
    actorEmail: req.authUser!.email,
    actorRole: req.authUser!.role,
    action: 'PAYMENT_CHECKOUT_INITIALIZED',
    target: invoice.invoiceNumber,
    details: `Session ${outcome.sessionId} for ${invoice.currency || 'USD'} ${invoice.amountUsd.toFixed(2)}`,
    ip: req.ip || 'unknown',
  });

  res.json({
    checkoutUrl: outcome.checkoutUrl,
    sessionId: outcome.sessionId,
    payment: outcome.payment,
    invoice,
  });
});

app.post('/api/webhooks/payments/:provider', async (req, res) => {
  const rawReq = req as RequestWithRawBody;
  const rawBuf = rawReq.rawBodyBuffer || Buffer.from(JSON.stringify(req.body || {}), 'utf8');
  const provider = sanitizeText(req.params.provider, 30).toLowerCase();
  const signatureHeader = req.header('stripe-signature') || undefined;

  const outcome = await processVerifiedPaymentWebhook({
    provider,
    rawBody: rawBuf,
    signatureHeader,
  });

  if (outcome.ok && outcome.invoice && outcome.invoice.status === 'paid' && !outcome.duplicate) {
    await dispatchTransactionalNotification({
      userId: outcome.invoice.customerId,
      email: outcome.invoice.customerEmail,
      subject: `Payment Verified: ${outcome.invoice.invoiceNumber}`,
      body: `Verified payment of ${outcome.invoice.currency || 'USD'} ${outcome.invoice.amountUsd.toFixed(2)} received for tracking ${outcome.invoice.trackingNumber}.`,
      trackingNumber: outcome.invoice.trackingNumber,
    });
  }

  res.status(outcome.statusCode).json({ ok: outcome.ok, message: outcome.message, duplicate: outcome.duplicate });
});

app.post(
  '/api/admin/invoices/:id/settle-offline',
  requireAuth,
  requirePersistenceAvailable,
  requireRoles(['super_admin', 'finance_officer']),
  async (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const invoice = s.invoices.find((i) => i.id === req.params.id);
    if (!invoice) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    if (invoice.status === 'paid') {
      res.status(400).json({ error: 'Invoice is already marked paid.' });
      return;
    }
    const method = req.body?.method === 'net30' ? 'net30' : 'wire';
    const reference = sanitizeText(req.body?.reference, 80);
    const out = await recordOfflineSettlement({
      invoice,
      settlementMethod: method,
      reference,
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
    });
    if (!out.ok) {
      res.status(400).json({ error: out.error });
      return;
    }
    await dispatchTransactionalNotification({
      userId: invoice.customerId,
      email: invoice.customerEmail,
      subject: `Corporate Payment Reconciled: ${invoice.invoiceNumber}`,
      body: `${invoice.paymentMode} verified for shipment ${invoice.trackingNumber}.`,
      trackingNumber: invoice.trackingNumber,
    });
    res.json({ invoice: out.invoice });
  }
);

app.get('/api/pickups', requireAuth, requirePersistenceAvailable, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const auth = req.authUser!;
  if (auth.role === 'collection_courier') {
    res.json({ pickups: s.pickups.filter((p) => p.assignedCourierId === auth.sub) });
    return;
  }
  if (auth.role === 'delivery_driver') {
    res.status(403).json({ error: 'Delivery drivers do not access origin collection pickups.' });
    return;
  }
  const pickups = isPortalAdminRole(auth.role)
    ? s.pickups
    : s.pickups.filter((p) => p.customerId === auth.sub);
  res.json({ pickups });
});

app.post('/api/pickups', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const user = s.users.find((u) => u.id === req.authUser!.sub);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const address = sanitizeText(req.body?.address, 180);
  const city = sanitizeText(req.body?.city, 80);
  const country = sanitizeText(req.body?.country, 4).toUpperCase() || 'DE';
  const pickupDate = sanitizeText(req.body?.pickupDate, 20) || addDaysIso(1).slice(0, 10);
  const timeWindow = sanitizeText(req.body?.timeWindow, 40) || '09:00 – 13:00 Local';
  if (!address || !city) {
    res.status(400).json({ error: 'Address and city are required.' });
    return;
  }
  const pickup = {
    id: `pk_${crypto.randomUUID().slice(0, 8)}`,
    pickupCode: `PKP-${crypto.randomInt(1000, 9999)}`,
    customerId: user.id,
    trackingNumber: sanitizeText(req.body?.trackingNumber, 40) || undefined,
    companyOrName: sanitizeText(req.body?.companyOrName, 120) || user.companyName || user.fullName,
    address,
    city,
    country,
    pickupDate,
    timeWindow,
    packageCount: Math.max(1, Math.round(sanitizePositiveNumber(req.body?.packageCount, 1, 500))),
    totalWeightKg: sanitizePositiveNumber(req.body?.totalWeightKg, 5, 20000),
    status: 'scheduled' as const,
    createdAt: new Date().toISOString(),
  };
  s.pickups.unshift(pickup);
  store.save();
  res.status(201).json({ pickup });
});

app.get('/api/addresses', requireAuth, (req: AuthenticatedRequest, res) => {
  const addresses = store.getState().addresses.filter((a) => a.customerId === req.authUser!.sub);
  res.json({ addresses });
});

app.post('/api/addresses', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const label = sanitizeText(req.body?.label, 60);
  const contactName = sanitizeText(req.body?.contactName, 100);
  const street = sanitizeText(req.body?.street, 180);
  const city = sanitizeText(req.body?.city, 80);
  const country = sanitizeText(req.body?.country, 4).toUpperCase() || 'DE';
  if (!label || !contactName || !street || !city) {
    res.status(400).json({ error: 'Label, contact name, street, and city are required.' });
    return;
  }
  const address = {
    id: `adr_${crypto.randomUUID().slice(0, 8)}`,
    customerId: req.authUser!.sub,
    label,
    kind: req.body?.kind === 'origin' ? ('origin' as const) : ('recipient' as const),
    contactName,
    company: sanitizeText(req.body?.company, 120),
    street,
    city,
    postalCode: sanitizeText(req.body?.postalCode, 30),
    country,
    phone: sanitizeText(req.body?.phone, 40),
    email: sanitizeText(req.body?.email, 160),
    isDefault: Boolean(req.body?.isDefault),
  };
  s.addresses.unshift(address);
  store.save();
  res.status(201).json({ address });
});

app.delete('/api/addresses/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const idx = s.addresses.findIndex(
    (a) => a.id === req.params.id && a.customerId === req.authUser!.sub
  );
  if (idx === -1) {
    res.status(404).json({ error: 'Address not found.' });
    return;
  }
  s.addresses.splice(idx, 1);
  store.save();
  res.json({ ok: true });
});

app.get('/api/tickets', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const auth = req.authUser!;
  const tickets = isStaffRole(auth.role)
    ? s.tickets
    : s.tickets.filter((t) => t.customerId === auth.sub);
  res.json({ tickets });
});

app.post('/api/tickets', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const subject = sanitizeText(req.body?.subject, 160);
  const message = sanitizeText(req.body?.message, 2000);
  if (!subject || message.length < 10) {
    res.status(400).json({ error: 'Subject and detailed message (min 10 chars) are required.' });
    return;
  }
  const type = (['support', 'claim', 'customs_inquiry'].includes(String(req.body?.type))
    ? String(req.body?.type)
    : 'support') as 'support' | 'claim' | 'customs_inquiry';
  const priority = (['normal', 'high', 'urgent'].includes(String(req.body?.priority))
    ? String(req.body?.priority)
    : 'normal') as 'normal' | 'high' | 'urgent';

  const ticket = {
    id: `tkt_${crypto.randomUUID().slice(0, 8)}`,
    ticketCode: `SUP-${crypto.randomInt(5000, 9999)}`,
    customerId: req.authUser!.sub,
    customerEmail: req.authUser!.email,
    type,
    trackingNumber: sanitizeText(req.body?.trackingNumber, 40) || undefined,
    subject,
    message,
    priority,
    status: 'open' as const,
    createdAt: new Date().toISOString(),
    responses: [],
  };
  s.tickets.unshift(ticket);
  store.save();
  res.status(201).json({ ticket });
});

app.post('/api/tickets/:id/reply', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const ticket = s.tickets.find((t) => t.id === req.params.id);
  if (!ticket) {
    res.status(404).json({ error: 'Ticket not found.' });
    return;
  }
  const auth = req.authUser!;
  if (ticket.customerId !== auth.sub && !isStaffRole(auth.role)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const message = sanitizeText(req.body?.message, 2000);
  if (!message) {
    res.status(400).json({ error: 'Reply message is required.' });
    return;
  }
  const actor = s.users.find((u) => u.id === auth.sub);
  ticket.responses.push({
    id: `resp_${crypto.randomUUID().slice(0, 8)}`,
    authorName: actor?.fullName || auth.email,
    authorRole: auth.role,
    message,
    timestamp: new Date().toISOString(),
  });
  if (isStaffRole(auth.role) && ticket.status === 'open') {
    ticket.status = 'in_review';
  }
  store.save();
  res.json({ ticket });
});

app.get('/api/notifications', requireAuth, (req: AuthenticatedRequest, res) => {
  const notifications = store
    .getState()
    .notifications.filter((n) => n.userId === req.authUser!.sub);
  res.json({ notifications });
});

app.post('/api/notifications/read-all', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  s.notifications.forEach((n) => {
    if (n.userId === req.authUser!.sub) n.read = true;
  });
  store.save();
  res.json({ ok: true });
});

// ============================================================================
// INTERNAL COURIER PORTALS & BARCODE SCANNING (RBAC ENFORCED)
// ============================================================================

app.get('/api/admin/overview', requireAuth, requirePersistenceAvailable, requireRoles(PORTAL_ADMIN_ROLES), (_req, res) => {
  const s = store.getState();
  const totalRevenueUsd = s.invoices
    .filter((i) => i.status === 'paid')
    .reduce((sum, i) => sum + i.amountUsd, 0);
  const outstandingUsd = s.invoices
    .filter((i) => i.status === 'unpaid' || i.status === 'pending')
    .reduce((sum, i) => sum + i.amountUsd, 0);

  const drivers = s.users
    .filter((u) => u.role === 'delivery_driver')
    .map((u) => ({ id: u.id, fullName: u.fullName, email: u.email, facilityCode: u.assignedFacilityCode }));

  const couriers = s.users
    .filter((u) => u.role === 'collection_courier')
    .map((u) => ({ id: u.id, fullName: u.fullName, email: u.email, facilityCode: u.assignedFacilityCode }));

  const staffMembers = s.users
    .filter((u) => isStaffRole(u.role))
    .map((u) => ({
      id: u.id,
      fullName: u.fullName,
      email: u.email,
      role: u.role,
      assignedFacilityCode: u.assignedFacilityCode,
    }));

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

  res.json({
    metrics: {
      totalShipments: s.shipments.length,
      inTransitCount: s.shipments.filter((sh) => sh.status !== 'Delivered' && sh.status !== 'Cancelled').length,
      deliveredCount: s.shipments.filter((sh) => sh.status === 'Delivered').length,
      totalCustomers: s.users.filter((u) => u.role === 'customer').length,
      activeFacilities: s.facilities.filter((f) => f.active).length,
      openTickets: s.tickets.filter((t) => t.status !== 'resolved').length,
      scheduledPickups: s.pickups.filter((p) => p.status === 'scheduled' || p.status === 'assigned').length,
      totalRevenueUsd: Number(totalRevenueUsd.toFixed(2)),
      outstandingUsd: Number(outstandingUsd.toFixed(2)),
    },
    facilities: s.facilities,
    drivers,
    couriers,
    staffMembers,
    facilityTransfers: s.facilityTransfers.slice(0, 80),
    cargoManifests: s.cargoManifests.slice(0, 50),
    facilityParcelCounts,
    rates: s.rateConfigs,
    zones: s.zoneConfigs,
    complianceRule: s.complianceRule,
    integrations: getIntegrationsStatus(),
    paymentProvider: getPaymentProviderConfig(),
    notificationProvider: getNotificationProviderStatus(),
    supabase: getSupabaseConfigStatus(),
  });
});

// Dedicated Driver Delivery App assignment feed (strictly scoped to assigned user)
app.get(
  '/api/driver/assignments',
  requireAuth,
  requirePersistenceAvailable,
  requireRoles(['delivery_driver', 'collection_courier', 'operations_admin', 'super_admin']),
  (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const auth = req.authUser!;
    const finalMileStages: ShipmentStatus[] = [
      'Received at destination facility',
      'Assigned to delivery driver',
      'Out for delivery',
      'Delivery attempted',
      'Delivered',
    ];

    if (auth.role === 'delivery_driver') {
      res.json({
        deliveries: s.shipments.filter((sh) => sh.assignedDriverId === auth.sub),
        pickups: [],
      });
      return;
    }

    if (auth.role === 'collection_courier') {
      const assignedPickups = s.pickups.filter((p) => p.assignedCourierId === auth.sub);
      const assignedShipmentIds = new Set(assignedPickups.map((p) => p.shipmentId).filter(Boolean));
      res.json({
        deliveries: s.shipments.filter((sh) => assignedShipmentIds.has(sh.id)),
        pickups: assignedPickups,
      });
      return;
    }

    const deliveries = s.shipments.filter(
      (sh) => finalMileStages.includes(sh.status) || Boolean(sh.assignedDriverId)
    );
    const pickups = s.pickups.filter((p) => p.status === 'scheduled' || p.status === 'assigned');

    res.json({
      deliveries,
      pickups,
    });
  }
);

// Supabase Storage: Upload shipment PDF/Image & issue signed download URLs (customer-isolated)
app.post('/api/documents/upload', requireAuth, rateLimit('docs', 20, 60_000), async (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const auth = req.authUser!;
  const shipmentId = sanitizeText(req.body?.shipmentId, 64);
  const shipment = s.shipments.find((sh) => sh.id === shipmentId);
  if (!shipment) {
    res.status(404).json({ error: 'Shipment not found.' });
    return;
  }
  if (shipment.customerId !== auth.sub && !isStaffRole(auth.role)) {
    res.status(403).json({ error: 'Access denied for this shipment.' });
    return;
  }

  const bucket =
    req.body?.bucket === 'loadbaze-shipment-images'
      ? ('loadbaze-shipment-images' as const)
      : ('loadbaze-documents' as const);
  const allowedMimes =
    bucket === 'loadbaze-shipment-images'
      ? ['image/jpeg', 'image/png', 'image/webp']
      : ['application/pdf'];
  const contentType = sanitizeText(req.body?.contentType, 60).toLowerCase();
  if (!allowedMimes.includes(contentType)) {
    res.status(400).json({ error: `Unsupported content type for ${bucket}.` });
    return;
  }

  const rawFilename = sanitizeText(req.body?.filename, 80).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!rawFilename) {
    res.status(400).json({ error: 'Valid filename is required.' });
    return;
  }
  const base64Data = typeof req.body?.base64Data === 'string' ? req.body.base64Data : '';
  if (!base64Data || base64Data.length > 7_000_000) {
    res.status(400).json({ error: 'Provide base64 file content up to 5 MB.' });
    return;
  }
  const buffer = Buffer.from(base64Data, 'base64');
  const objectPath = `${shipment.customerId}/${shipment.id}/${Date.now()}_${rawFilename}`;

  const result = await uploadShipmentFileToStorage({
    bucket,
    objectPath,
    contentType,
    buffer,
  });
  if (!result.ok) {
    res.status(503).json({ error: result.error });
    return;
  }

  store.addAudit({
    actorId: auth.sub,
    actorEmail: auth.email,
    actorRole: auth.role,
    action: 'STORAGE_FILE_UPLOADED',
    target: shipment.trackingNumber,
    details: `${bucket}/${objectPath}`,
    ip: req.ip || 'unknown',
  });

  res.status(201).json({ bucket, path: result.path });
});

app.post('/api/documents/signed-url', requireAuth, async (req: AuthenticatedRequest, res) => {
  const auth = req.authUser!;
  const bucket =
    req.body?.bucket === 'loadbaze-shipment-images'
      ? ('loadbaze-shipment-images' as const)
      : ('loadbaze-documents' as const);
  const objectPath = sanitizeText(req.body?.objectPath, 240);
  if (!objectPath || objectPath.includes('..') || !objectPath.includes('/')) {
    res.status(400).json({ error: 'Valid object path is required.' });
    return;
  }
  const ownerPrefix = objectPath.split('/')[0];
  if (ownerPrefix !== auth.sub && !isStaffRole(auth.role)) {
    res.status(403).json({ error: 'Access denied to this storage object.' });
    return;
  }

  const out = await createSignedShipmentFileUrl({ bucket, objectPath, expiresInSeconds: 600 });
  if (!out.ok) {
    res.status(503).json({ error: out.error });
    return;
  }
  res.json({ signedUrl: out.signedUrl, expiresInSeconds: 600 });
});

app.post(
  '/api/admin/integrations/:id/test',
  requireAuth,
  requireRoles(['super_admin', 'operations_admin']),
  async (req: AuthenticatedRequest, res) => {
    const id = sanitizeText(req.params.id, 40).toLowerCase();
    const result = await testServerIntegration(id);
    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'INTEGRATION_CONNECTION_TESTED',
      target: id,
      details: `${result.status} (${result.latencyMs}ms): ${result.message}`,
      ip: req.ip || 'unknown',
    });
    res.json(result);
  }
);

// Barcode / QR / Camera Scan endpoint enforcing role-specific permissions, driver/courier scoping, state machine & POD
app.post(
  '/api/staff/scan',
  requireAuth,
  requirePersistenceAvailable,
  requireRoles(['super_admin', 'operations_admin', 'warehouse_staff', 'collection_courier', 'delivery_driver']),
  async (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const auth = req.authUser!;
    const rawCode = sanitizeText(req.body?.trackingNumber, 140).toUpperCase();
    if (!rawCode) {
      res.status(400).json({ error: 'Tracking number or barcode payload is required.' });
      return;
    }

    const nextStatus = sanitizeText(req.body?.status, 60) as ShipmentStatus;
    const allowedStatuses = ROLE_ALLOWED_SCAN_STATUSES[auth.role] || [];
    if (!ALL_SHIPMENT_STATUSES.includes(nextStatus) || !allowedStatuses.includes(nextStatus)) {
      res.status(403).json({
        error: `Role "${auth.role}" is not permitted to scan status "${nextStatus}".`,
      });
      return;
    }

    const found = await findShipmentByTrackingOrPayload(rawCode);
    const targetShipment = found.shipment;
    if (!targetShipment) {
      res.status(404).json({ error: `Barcode / tracking reference not found: ${rawCode}` });
      return;
    }

    // Least-privilege assignment check for field drivers & collection couriers
    if (auth.role === 'delivery_driver' && targetShipment.assignedDriverId !== auth.sub) {
      res.status(403).json({
        error: 'Drivers can only scan or update shipments explicitly assigned to their route.',
      });
      return;
    }
    if (auth.role === 'collection_courier') {
      const assignedPickup = s.pickups.find(
        (p) =>
          p.assignedCourierId === auth.sub &&
          (p.shipmentId === targetShipment.id || p.trackingNumber === targetShipment.trackingNumber)
      );
      if (!assignedPickup) {
        res.status(403).json({
          error: 'Collection couriers can only scan shipments linked to their assigned pickups.',
        });
        return;
      }
    }

    const facilityCode = sanitizeText(req.body?.facilityCode, 20).toUpperCase();
    const scanMethod = ([
      'Barcode Scan',
      'QR Scan',
      'Camera Scan',
      'POD Signature',
      'System Event',
      'Linehaul Milestone',
    ].includes(String(req.body?.scanMethod))
      ? String(req.body?.scanMethod)
      : 'Barcode Scan') as
      | 'Barcode Scan'
      | 'QR Scan'
      | 'Camera Scan'
      | 'POD Signature'
      | 'System Event'
      | 'Linehaul Milestone';
    const notes =
      sanitizeText(req.body?.notes, 400) ||
      `Scanned at ${facilityCode || 'hub'} (${nextStatus}).`;
    const internalNotes = sanitizeText(req.body?.internalNotes, 400) || undefined;
    const failedDeliveryReason = sanitizeText(req.body?.failedDeliveryReason, 160);
    const exceptionMessage = sanitizeText(req.body?.exceptionMessage, 240) || failedDeliveryReason;
    const actor = s.users.find((u) => u.id === auth.sub);

    const assignedDriverId = sanitizeText(req.body?.assignedDriverId, 60);
    let assignedDriverName = sanitizeText(req.body?.assignedDriverName, 100);
    if ((nextStatus === 'Assigned to delivery driver' || nextStatus === 'Courier Assigned') && assignedDriverId) {
      const driver = s.users.find((u) => u.id === assignedDriverId);
      if (driver) assignedDriverName = driver.fullName;
    }

    let signatureDataUrl: string | undefined;
    if (
      typeof req.body?.signatureDataUrl === 'string' &&
      req.body.signatureDataUrl.startsWith('data:image/png;base64,') &&
      req.body.signatureDataUrl.length < 350_000
    ) {
      signatureDataUrl = req.body.signatureDataUrl;
    }
    let photoPreviewUrl: string | undefined;
    if (
      typeof req.body?.photoPreviewUrl === 'string' &&
      /^data:image\/(png|jpeg|webp);base64,/.test(req.body.photoPreviewUrl) &&
      req.body.photoPreviewUrl.length < 600_000
    ) {
      photoPreviewUrl = req.body.photoPreviewUrl;
    }
    const photoStoragePath = sanitizeText(req.body?.photoStoragePath, 240) || undefined;
    const signedBy = sanitizeText(req.body?.signedBy, 100) || undefined;

    if (nextStatus === 'Delivered') {
      const hasEvidence = Boolean(
        signatureDataUrl ||
          photoPreviewUrl ||
          photoStoragePath ||
          targetShipment.deliveryPreferences?.safeDropAllowed
      );
      if (!signedBy || signedBy.length < 2 || !hasEvidence) {
        res.status(400).json({
          error:
            'Proof of Delivery requires recipient name (signedBy) and signature or delivery photo evidence (unless safe-drop is authorized).',
        });
        return;
      }
    }

    const outcome = await appendImmutableScanEvent({
      shipmentId: targetShipment.id,
      trackingNumber: targetShipment.trackingNumber,
      status: nextStatus,
      facilityCode: facilityCode || undefined,
      locationOverride: sanitizeText(req.body?.location, 120) || undefined,
      scanMethod,
      notes,
      internalNotes,
      handlerName: actor?.fullName || auth.email,
      staffId: auth.sub,
      operatorRole: auth.role,
      exceptionMessage: exceptionMessage || undefined,
      failedDeliveryReason: failedDeliveryReason || undefined,
      assignedDriverId: assignedDriverId || undefined,
      assignedDriverName: assignedDriverName || undefined,
      signedBy,
      signatureDataUrl,
      photoStoragePath,
      photoPreviewUrl,
    });

    if (outcome.error || !outcome.shipment) {
      res.status(outcome.statusCode || 400).json({ error: outcome.error || 'Unable to record scan event.' });
      return;
    }

    const customer = s.users.find((u) => u.id === outcome.shipment!.customerId);
    await dispatchTransactionalNotification({
      userId: outcome.shipment.customerId,
      email: outcome.shipment.recipientEmail || outcome.shipment.customerEmail,
      phone: outcome.shipment.recipientPhone,
      prefs: customer?.notificationPrefs,
      subject: `${nextStatus}: ${outcome.shipment.trackingNumber}`,
      body: exceptionMessage
        ? `Delivery/customs alert at ${outcome.shipment.currentLocation}: ${exceptionMessage}`
        : `${notes} (${outcome.shipment.currentLocation})`,
      trackingNumber: outcome.shipment.trackingNumber,
    });

    store.addAudit({
      actorId: auth.sub,
      actorEmail: auth.email,
      actorRole: auth.role,
      action: 'PARCEL_SCANNED',
      target: outcome.shipment.trackingNumber,
      details: `${scanMethod} · ${nextStatus} @ ${facilityCode || outcome.shipment.currentLocation} (${outcome.dataSource})`,
      ip: req.ip || 'unknown',
    });

    res.json({
      shipment: outcome.shipment,
      dataSource: outcome.dataSource,
    });
  }
);

app.patch(
  '/api/admin/shipments/:id/status',
  requireAuth,
  requirePersistenceAvailable,
  requireRoles(['super_admin', 'operations_admin', 'warehouse_staff', 'collection_courier', 'delivery_driver']),
  async (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const auth = req.authUser!;
    const nextStatus = sanitizeText(req.body?.status, 60) as ShipmentStatus;
    const allowed = ROLE_ALLOWED_SCAN_STATUSES[auth.role] || [];
    if (!ALL_SHIPMENT_STATUSES.includes(nextStatus) || !allowed.includes(nextStatus)) {
      res.status(403).json({ error: `Role "${auth.role}" cannot set status "${nextStatus}".` });
      return;
    }

    const shipmentRef = s.shipments.find((sh) => sh.id === req.params.id);
    if (!shipmentRef) {
      res.status(404).json({ error: 'Shipment not found.' });
      return;
    }

    if (auth.role === 'delivery_driver' && shipmentRef.assignedDriverId !== auth.sub) {
      res.status(403).json({ error: 'Drivers can only update status for their own assigned shipments.' });
      return;
    }
    if (auth.role === 'collection_courier') {
      const assignedPickup = s.pickups.find(
        (p) =>
          p.assignedCourierId === auth.sub &&
          (p.shipmentId === shipmentRef.id || p.trackingNumber === shipmentRef.trackingNumber)
      );
      if (!assignedPickup) {
        res.status(403).json({ error: 'Collection couriers can only update shipments linked to their assigned pickups.' });
        return;
      }
    }

    const facilityCode = sanitizeText(req.body?.facilityCode, 20).toUpperCase();
    const notes = sanitizeText(req.body?.notes, 400) || `Status updated to ${nextStatus}.`;
    const internalNotes = sanitizeText(req.body?.internalNotes, 400) || undefined;
    const failedDeliveryReason = sanitizeText(req.body?.failedDeliveryReason, 160);
    const exceptionMessage = sanitizeText(req.body?.exceptionMessage, 240) || failedDeliveryReason;

    let signatureDataUrl: string | undefined;
    if (
      typeof req.body?.signatureDataUrl === 'string' &&
      req.body.signatureDataUrl.startsWith('data:image/png;base64,') &&
      req.body.signatureDataUrl.length < 350_000
    ) {
      signatureDataUrl = req.body.signatureDataUrl;
    }
    let photoPreviewUrl: string | undefined;
    if (
      typeof req.body?.photoPreviewUrl === 'string' &&
      /^data:image\/(png|jpeg|webp);base64,/.test(req.body.photoPreviewUrl) &&
      req.body.photoPreviewUrl.length < 600_000
    ) {
      photoPreviewUrl = req.body.photoPreviewUrl;
    }
    const photoStoragePath = sanitizeText(req.body?.photoStoragePath, 240) || undefined;
    const signedBy = sanitizeText(req.body?.signedBy, 100) || undefined;

    if (nextStatus === 'Delivered') {
      const hasEvidence = Boolean(
        signatureDataUrl ||
          photoPreviewUrl ||
          photoStoragePath ||
          shipmentRef.deliveryPreferences?.safeDropAllowed
      );
      if (!signedBy || signedBy.length < 2 || !hasEvidence) {
        res.status(400).json({
          error:
            'Proof of Delivery requires recipient name (signedBy) and signature or delivery photo evidence (unless safe-drop is authorized).',
        });
        return;
      }
    }

    const actor = s.users.find((u) => u.id === auth.sub);

    const outcome = await appendImmutableScanEvent({
      shipmentId: req.params.id,
      trackingNumber: shipmentRef.trackingNumber,
      status: nextStatus,
      facilityCode: facilityCode || undefined,
      locationOverride: sanitizeText(req.body?.location, 120) || undefined,
      scanMethod: nextStatus === 'Delivered' ? 'POD Signature' : 'Barcode Scan',
      notes,
      internalNotes,
      handlerName: actor?.fullName || auth.email,
      staffId: auth.sub,
      operatorRole: auth.role,
      exceptionMessage: exceptionMessage || undefined,
      failedDeliveryReason: failedDeliveryReason || undefined,
      assignedDriverName: sanitizeText(req.body?.assignedDriverName, 100) || undefined,
      signedBy,
      signatureDataUrl,
      photoStoragePath,
      photoPreviewUrl,
    });

    if (outcome.error || !outcome.shipment) {
      res.status(outcome.statusCode || 400).json({ error: outcome.error || 'Unable to update shipment status.' });
      return;
    }

    store.addAudit({
      actorId: auth.sub,
      actorEmail: auth.email,
      actorRole: auth.role,
      action: 'SHIPMENT_STATUS_UPDATED',
      target: outcome.shipment.trackingNumber,
      details: `${nextStatus} @ ${facilityCode || outcome.shipment.currentLocation}`,
      ip: req.ip || 'unknown',
    });

    res.json({ shipment: outcome.shipment, dataSource: outcome.dataSource });
  }
);

// Manual Shipment Tracking Management: Inspect full history + submit atomic tracking updates
app.get(
  '/api/admin/tracking/:trackingNumber',
  requireAuth,
  requirePersistenceAvailable,
  requireRoles(['super_admin', 'operations_admin', 'warehouse_staff', 'customer_support']),
  async (req: AuthenticatedRequest, res) => {
    const trackingNumber = sanitizeText(req.params.trackingNumber, 60).toUpperCase();
    if (!trackingNumber) {
      res.status(400).json({ error: 'Tracking number is required.' });
      return;
    }
    try {
      const result = await getStaffShipmentTrackingDetail(trackingNumber);
      if (!result.shipment) {
        res.status(404).json({ error: `Shipment not found for tracking number ${trackingNumber}.` });
        return;
      }
      res.json({ shipment: result.shipment, dataSource: result.dataSource });
    } catch (err: unknown) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to fetch shipment tracking detail.',
      });
    }
  }
);

app.post(
  '/api/admin/tracking/update',
  requireAuth,
  requirePersistenceAvailable,
  rateLimit('manual_tracking_update', 40, 60_000),
  requireRoles(['super_admin', 'operations_admin', 'warehouse_staff']),
  async (req: AuthenticatedRequest, res) => {
    const auth = req.authUser!;
    const trackingNumber = sanitizeText(req.body?.trackingNumber, 60).toUpperCase();
    const status = sanitizeText(req.body?.status, 60) as ShipmentStatus;
    const currentLocation = sanitizeText(req.body?.currentLocation, 160);
    const estimatedArrivalDate = sanitizeText(req.body?.estimatedArrivalDate, 20);
    const estimatedArrivalTime = sanitizeText(req.body?.estimatedArrivalTime, 12);
    const rawEstimatedDelivery = sanitizeText(req.body?.estimatedDelivery, 40);
    const publicNote = sanitizeText(req.body?.publicNote, 500);
    const internalNote = sanitizeText(req.body?.internalNote, 800);
    const publicVisible =
      typeof req.body?.publicVisible === 'boolean' ? req.body.publicVisible : true;

    if (!trackingNumber) {
      res.status(400).json({ error: 'Tracking number is required.' });
      return;
    }
    if (!ALL_SHIPMENT_STATUSES.includes(status)) {
      res.status(400).json({ error: `Invalid shipment status "${status}".` });
      return;
    }
    if (!currentLocation) {
      res.status(400).json({ error: 'Current location is required.' });
      return;
    }

    let resolvedEstimatedDelivery: string | null = null;
    if (rawEstimatedDelivery) {
      const parsed = new Date(rawEstimatedDelivery);
      if (Number.isNaN(parsed.getTime())) {
        res.status(400).json({ error: 'Invalid estimated delivery date/time.' });
        return;
      }
      resolvedEstimatedDelivery = parsed.toISOString();
    } else if (estimatedArrivalTime && !estimatedArrivalDate) {
      res.status(400).json({ error: 'Provide an estimated arrival date when specifying an arrival time.' });
      return;
    } else if (estimatedArrivalDate) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(estimatedArrivalDate)) {
        res.status(400).json({ error: 'Estimated arrival date must use YYYY-MM-DD format.' });
        return;
      }
      const timePart = estimatedArrivalTime || '17:00';
      if (!/^\d{2}:\d{2}(:\d{2})?$/.test(timePart)) {
        res.status(400).json({ error: 'Estimated arrival time must use HH:MM format.' });
        return;
      }
      const normalizedTime = timePart.length === 5 ? `${timePart}:00` : timePart;
      const parsed = new Date(`${estimatedArrivalDate}T${normalizedTime}Z`);
      if (Number.isNaN(parsed.getTime())) {
        res.status(400).json({ error: 'Estimated arrival date and time could not be parsed.' });
        return;
      }
      resolvedEstimatedDelivery = parsed.toISOString();
    }

    const s = store.getState();
    const actor = s.users.find((u) => u.id === auth.sub);
    const handlerName = actor?.fullName || auth.email;

    const outcome = await recordManualTrackingUpdate({
      trackingNumber,
      status,
      currentLocation,
      estimatedDelivery: resolvedEstimatedDelivery,
      publicNote,
      internalNote,
      publicVisible,
      staffId: auth.sub,
      handlerName,
      operatorRole: auth.role,
    });

    if (outcome.error || !outcome.shipment) {
      res.status(outcome.statusCode || 400).json({
        error: outcome.error || 'Unable to save manual tracking update.',
      });
      return;
    }

    if (publicVisible) {
      const customer = s.users.find((u) => u.id === outcome.shipment!.customerId);
      await dispatchTransactionalNotification({
        userId: outcome.shipment.customerId,
        email: outcome.shipment.recipientEmail || outcome.shipment.customerEmail,
        phone: outcome.shipment.recipientPhone,
        prefs: customer?.notificationPrefs,
        subject: `Tracking Update (${status}): ${outcome.shipment.trackingNumber}`,
        body: `${publicNote || status} · Location: ${outcome.shipment.currentLocation}`,
        trackingNumber: outcome.shipment.trackingNumber,
      });
    }

    store.addAudit({
      actorId: auth.sub,
      actorEmail: auth.email,
      actorRole: auth.role,
      action: 'MANUAL_TRACKING_UPDATED',
      target: outcome.shipment.trackingNumber,
      details: `${status} @ ${outcome.shipment.currentLocation} (publicVisible=${publicVisible}, source=${outcome.dataSource})`,
      ip: req.ip || 'unknown',
    });

    res.json({
      shipment: outcome.shipment,
      event: outcome.event,
      dataSource: outcome.dataSource,
    });
  }
);

// Assign delivery driver (RBAC restricted to dispatch/ops/warehouse)
app.patch(
  '/api/admin/shipments/:id/assign',
  requireAuth,
  requireRoles(['super_admin', 'operations_admin', 'warehouse_staff']),
  async (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const shipment = s.shipments.find((sh) => sh.id === req.params.id);
    if (!shipment) {
      res.status(404).json({ error: 'Shipment not found.' });
      return;
    }

    const driverId = sanitizeText(req.body?.driverId, 64);
    const driverUser = driverId ? s.users.find((u) => u.id === driverId && u.role === 'delivery_driver') : undefined;
    const driverName = driverUser?.fullName || sanitizeText(req.body?.driverName, 100);
    if (!driverName) {
      res.status(400).json({ error: 'Select a valid delivery driver or enter driver name.' });
      return;
    }

    const facilityCode = sanitizeText(req.body?.facilityCode, 20).toUpperCase() || shipment.destinationFacilityCode;
    const actor = s.users.find((u) => u.id === req.authUser!.sub);
    const outcome = await appendImmutableScanEvent({
      shipmentId: shipment.id,
      trackingNumber: shipment.trackingNumber,
      status: 'Assigned to delivery driver',
      facilityCode,
      scanMethod: 'System Event',
      notes: `Assigned final-mile NINECARGO courier: ${driverName}.`,
      handlerName: actor?.fullName || req.authUser!.email,
      staffId: req.authUser!.sub,
      operatorRole: req.authUser!.role,
      assignedDriverId: driverUser?.id || driverId || undefined,
      assignedDriverName: driverName,
    });

    if (outcome.error || !outcome.shipment) {
      res.status(400).json({ error: outcome.error || 'Driver assignment failed.' });
      return;
    }

    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'DRIVER_ASSIGNED',
      target: shipment.trackingNumber,
      details: `Assigned to ${driverName} at ${facilityCode}`,
      ip: req.ip || 'unknown',
    });

    res.json({ shipment: outcome.shipment });
  }
);

// Driver opt-in GPS check-in & privacy controls
app.post(
  '/api/driver/gps-checkin',
  requireAuth,
  requireRoles(['delivery_driver', 'collection_courier', 'operations_admin', 'super_admin']),
  async (req: AuthenticatedRequest, res) => {
    const trackingNumber = sanitizeText(req.body?.trackingNumber, 40).toUpperCase();
    const lat = Number(req.body?.lat);
    const lng = Number(req.body?.lng);
    const accuracyMeters = sanitizePositiveNumber(req.body?.accuracyMeters, 25, 10_000);
    const consentGranted = req.body?.consentGranted === true;

    if (!trackingNumber || !Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      res.status(400).json({ error: 'Valid tracking number and coordinates (lat/lng) are required.' });
      return;
    }

    const actor = store.getState().users.find((u) => u.id === req.authUser!.sub);
    const result = await updateDriverGpsLocation({
      trackingNumber,
      driverId: req.authUser!.sub,
      driverName: actor?.fullName || req.authUser!.email,
      role: req.authUser!.role,
      lat,
      lng,
      accuracyMeters,
      consentGranted,
    });

    if (!result.ok || !result.shipment) {
      res.status(result.error?.includes('assigned driver') ? 403 : 400).json({ error: result.error });
      return;
    }

    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'DRIVER_GPS_CHECKIN',
      target: result.shipment.trackingNumber,
      details: `Opt-in GPS authorized (accuracy ±${Math.round(accuracyMeters)}m; rounded on public view).`,
      ip: req.ip || 'unknown',
    });

    res.json({ ok: true, driverGps: result.shipment.driverGps });
  }
);

app.delete(
  '/api/driver/gps-checkin/:trackingNumber',
  requireAuth,
  requirePersistenceAvailable,
  requireRoles(['delivery_driver', 'collection_courier', 'operations_admin', 'super_admin']),
  async (req: AuthenticatedRequest, res) => {
    const trackingNumber = sanitizeText(req.params.trackingNumber, 40).toUpperCase();
    const out = await clearDriverGpsLocation({
      trackingNumber,
      actorId: req.authUser!.sub,
      actorRole: req.authUser!.role,
    });
    if (!out.ok) {
      res.status(out.error?.includes('assigned driver') ? 403 : 404).json({ error: out.error || 'Shipment not found.' });
      return;
    }
    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'DRIVER_GPS_REVOKED',
      target: trackingNumber,
      details: 'Driver GPS snapshot revoked and purged.',
      ip: req.ip || 'unknown',
    });
    res.json({ ok: true });
  }
);

// Facility Management CRUD, Parcel Intake/Sorting/Dispatch/Transfers & Staff Facility Assignment
app.post(
  '/api/admin/facilities',
  requireAuth,
  requireRoles(['super_admin', 'operations_admin']),
  async (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const code = sanitizeText(req.body?.code, 20).toUpperCase();
    const name = sanitizeText(req.body?.name, 120);
    const type = sanitizeText(req.body?.type, 60) as FacilityType;
    const city = sanitizeText(req.body?.city, 80);
    const country = sanitizeText(req.body?.country, 4).toUpperCase();
    const address = sanitizeText(req.body?.address, 180);
    const operatingHours = sanitizeText(req.body?.operatingHours, 60) || '08:00 – 20:00 Local';

    const validTypes: FacilityType[] = [
      'Collection Centre',
      'Origin Sorting Hub',
      'International Transit Hub',
      'Customs Facility',
      'Destination Sorting Hub',
      'Local Delivery Depot',
    ];

    if (!code || !name || !city || !country || !validTypes.includes(type)) {
      res.status(400).json({ error: 'Valid facility code, name, type, city, and country are required.' });
      return;
    }
    if (s.facilities.some((f) => f.code === code)) {
      res.status(409).json({ error: `Facility code ${code} already exists.` });
      return;
    }

    const facility = {
      id: `fac_${crypto.randomUUID().slice(0, 8)}`,
      code,
      name,
      type,
      city,
      country,
      address: address || `${city} Logistics Park`,
      operatingHours,
      active: true,
    };
    s.facilities.push(facility);
    await syncFacilityToSupabase(facility);
    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'FACILITY_CREATED',
      target: code,
      details: `${name} (${type})`,
      ip: req.ip || 'unknown',
    });
    res.status(201).json({ facility });
  }
);

app.patch(
  '/api/admin/facilities/:id',
  requireAuth,
  requireRoles(['super_admin', 'operations_admin']),
  (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const fac = s.facilities.find((f) => f.id === req.params.id);
    if (!fac) {
      res.status(404).json({ error: 'Facility not found.' });
      return;
    }
    if (typeof req.body?.active === 'boolean') fac.active = req.body.active;
    if (req.body?.operatingHours) fac.operatingHours = sanitizeText(req.body.operatingHours, 60);
    store.save();
    res.json({ facility: fac });
  }
);

app.post(
  '/api/admin/facilities/transfer',
  requireAuth,
  requireRoles(['super_admin', 'operations_admin', 'warehouse_staff']),
  async (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const trackingNumber = sanitizeText(req.body?.trackingNumber, 80).toUpperCase();
    const actionType = sanitizeText(req.body?.actionType, 40) as FacilityTransferRecord['actionType'];
    const fromFacilityCode = sanitizeText(req.body?.fromFacilityCode, 20).toUpperCase() || undefined;
    const toFacilityCode = sanitizeText(req.body?.toFacilityCode, 20).toUpperCase();
    const notes = sanitizeText(req.body?.notes, 300);

    const validActions: Array<FacilityTransferRecord['actionType']> = [
      'intake',
      'sorting',
      'dispatch',
      'inter_facility_transfer',
    ];
    if (!trackingNumber || !toFacilityCode || !validActions.includes(actionType)) {
      res.status(400).json({ error: 'Tracking number, valid actionType, and target facility code are required.' });
      return;
    }

    const actor = s.users.find((u) => u.id === req.authUser!.sub);
    const out = await recordFacilityTransfer({
      trackingNumber,
      actionType,
      fromFacilityCode,
      toFacilityCode,
      notes,
      handlerName: actor?.fullName || req.authUser!.email,
      staffId: req.authUser!.sub,
      operatorRole: req.authUser!.role,
    });

    if (!out.ok || !out.transfer || !out.shipment) {
      res.status(400).json({ error: out.error || 'Unable to execute facility operation.' });
      return;
    }

    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'FACILITY_TRANSFER_RECORDED',
      target: out.shipment.trackingNumber,
      details: `${actionType}: ${out.transfer.fromFacilityCode || 'Origin'} -> ${out.transfer.toFacilityCode}`,
      ip: req.ip || 'unknown',
    });

    res.status(201).json({ transfer: out.transfer, shipment: out.shipment });
  }
);

app.patch(
  '/api/admin/staff/:id/facility',
  requireAuth,
  requireRoles(['super_admin', 'operations_admin']),
  (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const staffUser = s.users.find((u) => u.id === req.params.id && isStaffRole(u.role));
    if (!staffUser) {
      res.status(404).json({ error: 'Staff member not found.' });
      return;
    }
    const facilityCode = sanitizeText(req.body?.facilityCode, 20).toUpperCase();
    if (facilityCode && !s.facilities.some((f) => f.code === facilityCode)) {
      res.status(400).json({ error: `Facility code ${facilityCode} not found.` });
      return;
    }
    staffUser.assignedFacilityCode = facilityCode || undefined;
    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'STAFF_FACILITY_ASSIGNED',
      target: staffUser.email,
      details: `Assigned to facility ${facilityCode || 'Unassigned'}`,
      ip: req.ip || 'unknown',
    });
    res.json({ user: store.toPublicUser(staffUser) });
  }
);

app.patch(
  '/api/admin/pickups/:id',
  requireAuth,
  requirePersistenceAvailable,
  requireRoles(['super_admin', 'operations_admin', 'warehouse_staff', 'collection_courier']),
  async (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const pickup = s.pickups.find((p) => p.id === req.params.id);
    if (!pickup) {
      res.status(404).json({ error: 'Pickup request not found.' });
      return;
    }
    if (req.authUser!.role === 'collection_courier' && pickup.assignedCourierId !== req.authUser!.sub) {
      res.status(403).json({ error: 'Collection couriers can only update pickups assigned to them.' });
      return;
    }
    const status = sanitizeText(req.body?.status, 30);
    if (status && !['scheduled', 'assigned', 'collected', 'completed', 'cancelled'].includes(status)) {
      res.status(400).json({ error: 'Invalid pickup status.' });
      return;
    }
    if (status) {
      pickup.status = status as typeof pickup.status;
    }
    if (req.body?.assignedCourierId !== undefined && req.authUser!.role !== 'collection_courier') {
      const courierId = sanitizeText(req.body.assignedCourierId, 64);
      const courier = s.users.find((u) => u.id === courierId && u.role === 'collection_courier');
      if (courier) {
        pickup.assignedCourierId = courier.id;
        pickup.assignedCourierName = courier.fullName;
        if (pickup.status === 'scheduled') pickup.status = 'assigned';
      } else if (!courierId) {
        pickup.assignedCourierId = undefined;
        pickup.assignedCourierName = undefined;
      }
    } else if (req.body?.assignedCourierName) {
      pickup.assignedCourierName = sanitizeText(req.body.assignedCourierName, 80);
    }
    await syncPickupToSupabase(pickup);
    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'PICKUP_UPDATED',
      target: pickup.pickupCode,
      details: `Pickup status ${pickup.status}${pickup.assignedCourierName ? ` · Courier ${pickup.assignedCourierName}` : ''}`,
      ip: req.ip || 'unknown',
    });
    res.json({ pickup });
  }
);

// Linehaul Cargo Manifests (Air Cargo / Ocean Freight / Road Linehaul)
app.get(
  '/api/admin/manifests',
  requireAuth,
  requirePersistenceAvailable,
  requireRoles(PORTAL_ADMIN_ROLES),
  (_req, res) => {
    res.json({ manifests: store.getState().cargoManifests });
  }
);

app.post(
  '/api/admin/manifests',
  requireAuth,
  requirePersistenceAvailable,
  requireRoles(['super_admin', 'operations_admin', 'warehouse_staff']),
  async (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const transportMode = (['air_cargo', 'ocean_freight', 'road_linehaul'].includes(String(req.body?.transportMode))
      ? String(req.body.transportMode)
      : 'air_cargo') as CargoManifestRecord['transportMode'];
    const carrierPartner = sanitizeText(req.body?.carrierPartner, 120);
    const vesselOrFlightRef = sanitizeText(req.body?.vesselOrFlightRef, 60);
    const originFacilityCode = sanitizeText(req.body?.originFacilityCode, 20).toUpperCase();
    const destinationFacilityCode = sanitizeText(req.body?.destinationFacilityCode, 20).toUpperCase();
    const trackingNumbers = Array.isArray(req.body?.trackingNumbers)
      ? req.body.trackingNumbers.map((t: unknown) => sanitizeText(t, 40).toUpperCase()).filter(Boolean)
      : [];

    if (!carrierPartner || !vesselOrFlightRef || !originFacilityCode || !destinationFacilityCode) {
      res.status(400).json({ error: 'Carrier partner, flight/vessel reference, and origin/destination facilities are required.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const actor = s.users.find((u) => u.id === req.authUser!.sub);
    const manifest: CargoManifestRecord = {
      id: crypto.randomUUID(),
      manifestCode: `MNF-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      transportMode,
      carrierPartner,
      vesselOrFlightRef,
      originFacilityCode,
      destinationFacilityCode,
      departureAt: sanitizeText(req.body?.departureAt, 40) || nowIso,
      estimatedArrivalAt: sanitizeText(req.body?.estimatedArrivalAt, 40) || addDaysIso(2),
      trackingNumbers,
      status: 'staged',
      createdById: req.authUser!.sub,
      createdByName: actor?.fullName || req.authUser!.email,
      notes: sanitizeText(req.body?.notes, 300) || undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    s.cargoManifests.unshift(manifest);
    await syncManifestToSupabase(manifest);
    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'CARGO_MANIFEST_CREATED',
      target: manifest.manifestCode,
      details: `${transportMode} · ${carrierPartner} (${vesselOrFlightRef}) · ${trackingNumbers.length} parcels`,
      ip: req.ip || 'unknown',
    });
    res.status(201).json({ manifest });
  }
);

app.patch(
  '/api/admin/manifests/:id',
  requireAuth,
  requirePersistenceAvailable,
  requireRoles(['super_admin', 'operations_admin', 'warehouse_staff']),
  async (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const manifest = s.cargoManifests.find((m) => m.id === req.params.id);
    if (!manifest) {
      res.status(404).json({ error: 'Cargo manifest not found.' });
      return;
    }
    const status = sanitizeText(req.body?.status, 20);
    if (!['staged', 'departed', 'arrived', 'cleared'].includes(status)) {
      res.status(400).json({ error: 'Invalid manifest status.' });
      return;
    }
    manifest.status = status as CargoManifestRecord['status'];
    manifest.updatedAt = new Date().toISOString();
    await syncManifestToSupabase(manifest);
    store.save();
    res.json({ manifest });
  }
);

app.patch(
  '/api/admin/tickets/:id',
  requireAuth,
  requireRoles(['super_admin', 'operations_admin', 'customer_support']),
  (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const ticket = s.tickets.find((t) => t.id === req.params.id);
    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found.' });
      return;
    }
    const status = sanitizeText(req.body?.status, 30);
    if (['open', 'in_review', 'resolved'].includes(status)) {
      ticket.status = status as typeof ticket.status;
    }
    store.save();
    res.json({ ticket });
  }
);

app.put(
  '/api/admin/rates/:id',
  requireAuth,
  requireRoles(['super_admin', 'operations_admin', 'finance_officer']),
  (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const rate = s.rateConfigs.find((r) => r.id === req.params.id);
    if (!rate) {
      res.status(404).json({ error: 'Service rate not found.' });
      return;
    }
    if (req.body?.baseFeeUsd !== undefined) rate.baseFeeUsd = sanitizePositiveNumber(req.body.baseFeeUsd, rate.baseFeeUsd, 50_000);
    if (req.body?.perKgUsd !== undefined) rate.perKgUsd = sanitizePositiveNumber(req.body.perKgUsd, rate.perKgUsd, 5000);
    if (req.body?.fuelSurchargePct !== undefined) rate.fuelSurchargePct = sanitizePositiveNumber(req.body.fuelSurchargePct, rate.fuelSurchargePct, 100);
    if (req.body?.customsBrokerageUsd !== undefined) rate.customsBrokerageUsd = sanitizePositiveNumber(req.body.customsBrokerageUsd, rate.customsBrokerageUsd, 5000);
    if (typeof req.body?.active === 'boolean') rate.active = req.body.active;

    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'RATE_CONFIG_UPDATED',
      target: rate.name,
      details: `Base $${rate.baseFeeUsd}, Per-kg $${rate.perKgUsd}, Fuel ${rate.fuelSurchargePct}%`,
      ip: req.ip || 'unknown',
    });
    res.json({ rate });
  }
);

app.put(
  '/api/admin/zones/:id',
  requireAuth,
  requireRoles(['super_admin', 'operations_admin', 'finance_officer']),
  (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const zone = s.zoneConfigs.find((z) => z.id === req.params.id);
    if (!zone) {
      res.status(404).json({ error: 'Zone not found.' });
      return;
    }
    if (req.body?.multiplier !== undefined) zone.multiplier = Math.max(0.4, sanitizePositiveNumber(req.body.multiplier, zone.multiplier, 10));
    if (typeof req.body?.active === 'boolean') zone.active = req.body.active;
    store.save();
    res.json({ zone });
  }
);

app.put(
  '/api/admin/compliance',
  requireAuth,
  requireRoles(['super_admin', 'operations_admin']),
  (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    if (Array.isArray(req.body?.restrictedCountries)) {
      s.complianceRule.restrictedCountries = req.body.restrictedCountries
        .map((c: unknown) => sanitizeText(c, 4).toUpperCase())
        .filter(Boolean);
    }
    if (Array.isArray(req.body?.prohibitedKeywords)) {
      s.complianceRule.prohibitedKeywords = req.body.prohibitedKeywords
        .map((k: unknown) => sanitizeText(k, 40).toLowerCase())
        .filter(Boolean);
    }
    if (req.body?.highValueThresholdUsd !== undefined) {
      s.complianceRule.highValueThresholdUsd = sanitizePositiveNumber(req.body.highValueThresholdUsd, 2500, 1_000_000);
    }
    s.complianceRule.updatedAt = new Date().toISOString();
    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'COMPLIANCE_UPDATED',
      target: 'Global Compliance Policy',
      details: `Restricted: ${s.complianceRule.restrictedCountries.join(', ') || 'None'}`,
      ip: req.ip || 'unknown',
    });
    res.json({ complianceRule: s.complianceRule });
  }
);

app.get(
  '/api/admin/customers',
  requireAuth,
  requireRoles(['super_admin', 'operations_admin', 'finance_officer', 'customer_support']),
  (_req, res) => {
    const users = store.getState().users.map((u) => store.toPublicUser(u));
    res.json({ users });
  }
);

app.post(
  '/api/admin/users',
  requireAuth,
  requireRoles(['super_admin']),
  (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const email = sanitizeText(req.body?.email, 160).toLowerCase();
    const fullName = sanitizeText(req.body?.fullName, 100);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const role = store.getSafeRole(String(req.body?.role || 'warehouse_staff'));
    const assignedFacilityCode = sanitizeText(req.body?.assignedFacilityCode, 20).toUpperCase() || undefined;

    if (!isValidEmail(email) || !fullName || password.length < 8) {
      res.status(400).json({ error: 'Valid email, full name, and password (8+ chars) are required.' });
      return;
    }
    if (s.users.some((u) => u.email === email)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const staffUser: StoredUser = {
      id: crypto.randomUUID(),
      email,
      passwordHash: hashPassword(password),
      fullName,
      role,
      accountType: 'business',
      companyName: `${SERVER_BRAND.companyName} Courier Operations`,
      assignedFacilityCode,
      negotiatedDiscountPct: 0,
      emailVerified: true,
      notificationPrefs: { email: true, sms: false, inApp: true },
      createdAt: new Date().toISOString(),
    };
    s.users.push(staffUser);
    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'STAFF_ACCOUNT_CREATED',
      target: email,
      details: `Role=${role}, Facility=${assignedFacilityCode || 'All'}`,
      ip: req.ip || 'unknown',
    });
    res.status(201).json({ user: store.toPublicUser(staffUser) });
  }
);

app.patch(
  '/api/admin/users/:id/role',
  requireAuth,
  requireRoles(['super_admin']),
  (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const target = s.users.find((u) => u.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    if (req.body?.role) {
      target.role = store.getSafeRole(String(req.body.role));
    }
    if (req.body?.assignedFacilityCode !== undefined) {
      target.assignedFacilityCode = sanitizeText(req.body.assignedFacilityCode, 20).toUpperCase() || undefined;
    }
    if (req.body?.negotiatedDiscountPct !== undefined) {
      target.negotiatedDiscountPct = Math.min(35, sanitizePositiveNumber(req.body.negotiatedDiscountPct, 0, 35));
    }
    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'USER_ROLE_UPDATED',
      target: target.email,
      details: `Role=${target.role}, Discount=${target.negotiatedDiscountPct}%`,
      ip: req.ip || 'unknown',
    });
    res.json({ user: store.toPublicUser(target) });
  }
);

app.get(
  '/api/admin/audit-logs',
  requireAuth,
  requireRoles(['super_admin', 'operations_admin', 'finance_officer']),
  (_req, res) => {
    res.json({ auditLogs: store.getState().auditLogs.slice(0, 120) });
  }
);

// ============================================================================
// VITE DEV MIDDLEWARE / PRODUCTION STATIC HOSTING
// ============================================================================

export async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  return app.listen(PORT, '0.0.0.0', () => {
    console.log(`${SERVER_BRAND.companyName} Courier Platform (${CANONICAL_ORIGIN}) listening on port ${PORT}`);
  });
}

if (process.env.SKIP_SERVER_LISTEN !== 'true') {
  startServer().catch((err) => {
    console.error('Server startup failed:', err);
    process.exit(1);
  });
}
