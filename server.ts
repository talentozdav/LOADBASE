import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import express, { type Request } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  SHIPMENT_STATUSES,
  type FacilityTransferRecord,
  type FacilityType,
  type IntegrationStatus,
  type PackageCategory,
  type ServiceMethodId,
  type ShipmentRecord,
  type ShipmentStatus,
} from './src/types/logistics.ts';
import { calculateQuotes, COUNTRIES } from './server/rateEngine.ts';
import {
  type AuthenticatedRequest,
  hashPassword,
  isStaffRole,
  isValidEmail,
  rateLimit,
  requireAuth,
  requireRoles,
  ROLE_ALLOWED_SCAN_STATUSES,
  sanitizePositiveNumber,
  sanitizeText,
  signAuthToken,
  STAFF_ROLES,
  verifyPassword,
} from './server/security.ts';
import { store, type StoredUser } from './server/store.ts';
import {
  createSignedShipmentFileUrl,
  getSupabaseConfigStatus,
  uploadShipmentFileToStorage,
} from './server/supabase.ts';
import { testServerIntegration } from './server/integrations.ts';
import {
  appendImmutableScanEvent,
  clearDriverGpsLocation,
  findShipmentByTrackingOrPayload,
  generateUnpredictableTrackingNumber,
  listFacilitiesFromRepo,
  recordFacilityTransfer,
  sanitizePublicTrackingRecord,
  syncCreatedShipmentToSupabase,
  syncFacilityToSupabase,
  updateDriverGpsLocation,
} from './server/trackingRepo.ts';

interface RequestWithRawBody extends Request {
  rawBody?: string;
}

const PORT = Number(process.env.PORT) || 3000;
const CANONICAL_ORIGIN = process.env.CANONICAL_ORIGIN?.trim() || 'https://ninecargo.com';
const app = express();

app.set('trust proxy', 1);
app.use(
  express.json({
    limit: '5mb',
    verify: (req, _res, buf) => {
      (req as RequestWithRawBody).rawBody = buf.toString('utf8');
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
  next();
});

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
  const stripeReady = Boolean(process.env.STRIPE_SECRET_KEY?.trim());
  const mapsReady = Boolean(process.env.GOOGLE_MAPS_API_KEY?.trim() || process.env.VITE_GOOGLE_MAPS_API_KEY?.trim());
  const messagingReady = Boolean(process.env.SENDGRID_API_KEY?.trim() || process.env.TWILIO_ACCOUNT_SID?.trim());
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
      name: 'Email & SMS Notification Gateway (SendGrid / Twilio)',
      category: 'Messaging',
      configured: messagingReady,
      mode: messagingReady ? 'Live Connected' : 'Not Configured (Integration Ready)',
      requiredEnvVars: ['SENDGRID_API_KEY', 'TWILIO_ACCOUNT_SID'],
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
  res.json({
    status: 'ok',
    brand: 'NINECARGO',
    canonicalOrigin: CANONICAL_ORIGIN,
    supabase: getSupabaseConfigStatus(),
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
      'Estimates generated by the NINECARGO Proprietary Tariff Engine (ninecargo.com) for Europe, the United States, and Canada. Final duties, VAT, and destination customs levies depend on HS classification and destination country regulations.',
  });
});

app.get('/api/track/:trackingNumber', rateLimit('track', 60, 60_000), async (req, res) => {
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
  res.json({
    adminClaimed: store.hasAdminClaimed(),
    envPasscodeActive,
  });
});

app.post('/api/auth/claim-admin', rateLimit('auth', 10, 60_000), (req, res) => {
  const s = store.getState();
  const envPasscode = process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim();
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const fullName = sanitizeText(req.body?.fullName, 100) || 'Global Operations Administrator';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';

  if (!isValidEmail(email)) {
    res.status(400).json({ error: 'Valid administrator email is required.' });
    return;
  }

  if (envPasscode) {
    const a = Buffer.from(passcode);
    const b = Buffer.from(envPasscode);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(403).json({ error: 'Invalid administrator setup passcode.' });
      return;
    }
  } else if (store.hasAdminClaimed()) {
    res.status(403).json({ error: 'Super Admin access has already been claimed. Please sign in normally.' });
    return;
  }

  if (password.length < 8) {
    res.status(400).json({ error: 'Administrator password must be at least 8 characters.' });
    return;
  }

  let user = s.users.find((u) => u.email === email);
  if (user) {
    user.role = 'super_admin';
    user.passwordHash = hashPassword(password);
    user.fullName = fullName;
  } else {
    user = {
      id: `usr_admin_${crypto.randomUUID().slice(0, 8)}`,
      email,
      passwordHash: hashPassword(password),
      fullName,
      role: 'super_admin',
      accountType: 'business',
      companyName: 'NINECARGO Courier HQ',
      country: 'NL',
      assignedFacilityCode: 'AMS-IDC-01',
      negotiatedDiscountPct: 0,
      notificationPrefs: { email: true, sms: false, inApp: true },
      createdAt: new Date().toISOString(),
    };
    s.users.push(user);
  }
  s.adminClaimed = true;
  store.addAudit({
    actorId: user.id,
    actorEmail: user.email,
    actorRole: 'super_admin',
    action: 'ADMIN_BOOTSTRAP_CLAIMED',
    target: user.email,
    details: 'Super Admin account initialized via secure setup.',
    ip: req.ip || 'unknown',
  });

  const token = signAuthToken({ sub: user.id, email: user.email, role: user.role });
  res.json({ token, user: store.toPublicUser(user) });
});

app.post('/api/auth/register', rateLimit('auth', 15, 60_000), (req, res) => {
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

  const s = store.getState();
  if (s.users.some((u) => u.email === email)) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const newUser: StoredUser = {
    id: `usr_${crypto.randomUUID().slice(0, 10)}`,
    email,
    passwordHash: hashPassword(password),
    fullName,
    role: 'customer',
    accountType,
    companyName: accountType === 'business' ? companyName || `${fullName} Logistics` : companyName,
    phone,
    country,
    negotiatedDiscountPct: accountType === 'business' ? 10 : 0,
    notificationPrefs: { email: true, sms: false, inApp: true },
    deliveryPreferences: {
      signatureRequired: true,
      safeDropAllowed: false,
      preferredWindow: '09:00 – 13:00 Local',
      deliveryInstructions: '',
    },
    apiReadyKeyPrefix: accountType === 'business' ? `na_live_${crypto.randomBytes(4).toString('hex')}` : undefined,
    createdAt: new Date().toISOString(),
  };

  s.users.push(newUser);
  s.notifications.unshift({
    id: `ntf_${crypto.randomUUID().slice(0, 8)}`,
    userId: newUser.id,
    channel: 'in_app',
    title: 'Welcome to NINECARGO Courier Network',
    body:
      accountType === 'business'
        ? 'Your Business Account includes 10% tier freight savings, bulk CSV uploads, and API readiness.'
        : 'Your customer portal is ready for parcel bookings, printable labels, customs PDFs, and live tracking.',
    read: false,
    createdAt: new Date().toISOString(),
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

app.post('/api/auth/login', rateLimit('auth', 20, 60_000), (req, res) => {
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required.' });
    return;
  }
  const user = store.getState().users.find((u) => u.email === email);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }
  store.addAudit({
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'USER_LOGIN',
    target: user.email,
    details: 'Authenticated via credentials.',
    ip: req.ip || 'unknown',
  });
  const token = signAuthToken({ sub: user.id, email: user.email, role: user.role });
  res.json({ token, user: store.toPublicUser(user) });
});

app.post('/api/auth/demo-customer', rateLimit('auth', 20, 60_000), (req, res) => {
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
    shipments: s.shipments.filter((x) => x.customerId === uid),
    invoices: s.invoices.filter((x) => x.customerId === uid),
    addresses: s.addresses.filter((x) => x.customerId === uid),
    tickets: s.tickets.filter((x) => x.customerId === uid),
  });
});

// ============================================================================
// CUSTOMER SHIPMENTS, BULK CSV, INVOICES, PICKUPS, ADDRESSES, SUPPORT
// ============================================================================

app.get('/api/shipments', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const auth = req.authUser!;
  if (!isStaffRole(auth.role)) {
    res.json({ shipments: s.shipments.filter((sh) => sh.customerId === auth.sub) });
    return;
  }
  if (auth.role === 'delivery_driver') {
    const assigned = s.shipments.filter(
      (sh) =>
        sh.assignedDriverId === auth.sub ||
        [
          'Received at destination facility',
          'Assigned to delivery driver',
          'Out for delivery',
          'Delivery attempted',
          'Delivered',
        ].includes(sh.status)
    );
    res.json({ shipments: assigned });
    return;
  }
  res.json({ shipments: s.shipments });
});

function createShipmentFromPayload(
  body: Record<string, unknown>,
  user: StoredUser,
  ip: string
): { shipment?: ShipmentRecord; error?: string } {
  const s = store.getState();
  const senderCountry = sanitizeText(body.senderCountry, 4).toUpperCase() || user.country || 'DE';
  const recipientCountry = sanitizeText(body.recipientCountry, 4).toUpperCase() || 'US';
  const senderCity = sanitizeText(body.senderCity, 80);
  const recipientCity = sanitizeText(body.recipientCity, 80);
  const senderName = sanitizeText(body.senderName, 100) || user.fullName;
  const recipientName = sanitizeText(body.recipientName, 100);
  const senderAddress = sanitizeText(body.senderAddress, 180);
  const recipientAddress = sanitizeText(body.recipientAddress, 180);
  const senderPhone = sanitizeText(body.senderPhone, 40) || user.phone || '+00 000 000';
  const recipientPhone = sanitizeText(body.recipientPhone, 40) || '+00 000 000';
  const description = sanitizeText(body.description, 200);
  const hsCode = sanitizeText(body.hsCode, 20) || '8471.30.00';
  const serviceMethod = (sanitizeText(body.serviceMethod, 40) || 'express_air') as ServiceMethodId;
  const packageCategory = (sanitizeText(body.packageCategory, 80) ||
    'E-commerce Retail Goods') as PackageCategory;

  if (!senderCity || !recipientCity || !recipientName || !recipientAddress || !description) {
    return { error: 'Sender city, recipient name/address/city, and goods description are required.' };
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
      error: quote?.complianceAlerts.join(' ') || 'Route or cargo requires manual compliance approval.',
    };
  }

  const nowIso = new Date().toISOString();
  const shipmentId = `shp_${crypto.randomUUID().slice(0, 8)}`;
  const invoiceId = `inv_${crypto.randomUUID().slice(0, 8)}`;
  const trackingNumber = generateTrackingNumber(senderCountry, recipientCountry);
  const trackingToken = trackingNumber.split('-')[2] || trackingNumber.slice(-10);
  const originFacilityCode =
    sanitizeText(body.originFacilityCode, 20) || resolveFacilityCodeForCountry(senderCountry);
  const destinationFacilityCode =
    sanitizeText(body.destinationFacilityCode, 20) || resolveFacilityCodeForCountry(recipientCountry);
  const barcodePayload = `LBZ|${senderCountry}${recipientCountry}|${trackingToken}|${originFacilityCode}|${destinationFacilityCode}|${quote.methodId.toUpperCase().slice(0, 3)}`;
  const initialStatus: ShipmentStatus = body.schedulePickup ? 'Collection scheduled' : 'Shipment booking';

  const shipment: ShipmentRecord = {
    id: shipmentId,
    trackingNumber,
    barcodePayload,
    customerId: user.id,
    customerEmail: user.email,
    senderName,
    senderCompany: sanitizeText(body.senderCompany, 120) || user.companyName,
    senderCity,
    senderCountry,
    senderAddress: senderAddress || `${senderCity} Dispatch Address`,
    senderPhone,
    recipientName,
    recipientCompany: sanitizeText(body.recipientCompany, 120),
    recipientCity,
    recipientCountry,
    recipientAddress,
    recipientPhone,
    originFacilityCode,
    destinationFacilityCode,
    currentFacilityCode: originFacilityCode,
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
    totalCostUsd: quote.totalUsd,
    incoterms,
    status: initialStatus,
    currentLocation: `${senderCity}, ${senderCountry}`,
    estimatedDelivery: addDaysIso(quote.maxTransitDays),
    createdAt: nowIso,
    updatedAt: nowIso,
    invoiceId,
    deliveryPreferences: user.deliveryPreferences,
    carrierIntegrationMode: 'NINECARGO Courier Network',
    isDemoShipment: false,
    events: [
      {
        id: `ev_${crypto.randomUUID().slice(0, 8)}`,
        shipmentId,
        trackingNumber,
        status: 'Shipment booking',
        location: `${senderCity}, ${senderCountry}`,
        facilityCode: originFacilityCode,
        scanMethod: 'System Event',
        timestamp: nowIso,
        notes: `Electronic waybill & proprietary NINECARGO barcode ${trackingNumber} created (${quote.serviceName}, HS ${hsCode}).`,
        handler: user.fullName || 'Customer Portal',
        staffId: user.id,
        operatorRole: 'customer',
      },
      ...(body.schedulePickup
        ? [
            {
              id: `ev_${crypto.randomUUID().slice(0, 8)}`,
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
    breakdown: {
      baseFreightUsd: quote.baseFreightUsd,
      fuelSurchargeUsd: quote.fuelSurchargeUsd,
      customsBrokerageUsd: quote.customsBrokerageUsd,
      insuranceUsd: quote.insuranceUsd,
      discountUsd: quote.businessDiscountUsd,
    },
    status: 'unpaid',
    paymentMode: 'Pending Checkout',
    issuedAt: nowIso,
  });

  if (body.schedulePickup) {
    s.pickups.unshift({
      id: `pk_${crypto.randomUUID().slice(0, 8)}`,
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
      status: 'scheduled',
      createdAt: nowIso,
    });
  }

  s.notifications.unshift({
    id: `ntf_${crypto.randomUUID().slice(0, 8)}`,
    userId: user.id,
    channel: 'in_app',
    title: `Parcel Label Ready: ${trackingNumber}`,
    body: `${senderCity} (${senderCountry}) → ${recipientCity} (${recipientCountry}) routed via ${originFacilityCode} → ${destinationFacilityCode}.`,
    trackingNumber,
    read: false,
    createdAt: nowIso,
  });

  store.addAudit({
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'SHIPMENT_CREATED',
    target: trackingNumber,
    details: `${quote.serviceName} · ${quote.chargeableWeightKg} kg · $${quote.totalUsd}`,
    ip,
  });

  return { shipment };
}

app.post('/api/shipments', requireAuth, rateLimit('create_shipment', 30, 60_000), async (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const user = s.users.find((u) => u.id === req.authUser!.sub);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const result = createShipmentFromPayload(req.body || {}, user, req.ip || 'unknown');
  if (result.error || !result.shipment) {
    res.status(400).json({ error: result.error || 'Unable to create shipment.' });
    return;
  }
  const dataSource = await syncCreatedShipmentToSupabase(result.shipment);
  result.shipment.dataSource = dataSource;
  res.status(201).json({ shipment: result.shipment, dataSource });
});

app.post('/api/shipments/bulk', requireAuth, rateLimit('bulk_shipment', 10, 60_000), async (req: AuthenticatedRequest, res) => {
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
    const out = createShipmentFromPayload(rows[idx] as Record<string, unknown>, user, req.ip || 'unknown');
    if (out.shipment) {
      out.shipment.dataSource = await syncCreatedShipmentToSupabase(out.shipment);
      created.push(out.shipment);
    } else {
      errors.push({ rowIndex: idx + 1, error: out.error || 'Invalid row' });
    }
  }
  res.status(201).json({ created, errors });
});

app.get('/api/invoices', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const auth = req.authUser!;
  const invoices = isStaffRole(auth.role)
    ? s.invoices
    : s.invoices.filter((inv) => inv.customerId === auth.sub);
  res.json({ invoices });
});

app.post('/api/invoices/:id/pay', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const invoice = s.invoices.find((i) => i.id === req.params.id);
  if (!invoice) {
    res.status(404).json({ error: 'Invoice not found.' });
    return;
  }
  if (invoice.customerId !== req.authUser!.sub && !isStaffRole(req.authUser!.role)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  if (invoice.status === 'paid') {
    res.json({ invoice });
    return;
  }
  const nowIso = new Date().toISOString();
  invoice.status = 'paid';
  invoice.paidAt = nowIso;
  invoice.paymentMode = process.env.STRIPE_SECRET_KEY?.trim()
    ? 'Stripe Verified Checkout'
    : 'Demo Card Checkout (Stripe Not Configured)';

  s.notifications.unshift({
    id: `ntf_${crypto.randomUUID().slice(0, 8)}`,
    userId: invoice.customerId,
    channel: 'email',
    title: `Payment Confirmed: ${invoice.invoiceNumber}`,
    body: `Payment of $${invoice.amountUsd.toFixed(2)} received for tracking ${invoice.trackingNumber}.`,
    trackingNumber: invoice.trackingNumber,
    read: false,
    createdAt: nowIso,
  });

  store.addAudit({
    actorId: req.authUser!.sub,
    actorEmail: req.authUser!.email,
    actorRole: req.authUser!.role,
    action: 'INVOICE_PAID',
    target: invoice.invoiceNumber,
    details: `$${invoice.amountUsd.toFixed(2)} (${invoice.paymentMode})`,
    ip: req.ip || 'unknown',
  });

  res.json({ invoice });
});

app.get('/api/pickups', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = store.getState();
  const auth = req.authUser!;
  const pickups = isStaffRole(auth.role)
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

app.get('/api/admin/overview', requireAuth, requireRoles(STAFF_ROLES), (_req, res) => {
  const s = store.getState();
  const totalRevenueUsd = s.invoices
    .filter((i) => i.status === 'paid')
    .reduce((sum, i) => sum + i.amountUsd, 0);
  const outstandingUsd = s.invoices
    .filter((i) => i.status === 'unpaid')
    .reduce((sum, i) => sum + i.amountUsd, 0);

  const drivers = s.users
    .filter((u) => u.role === 'delivery_driver')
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
    if (sh.status === 'Delivered') continue;
    const activeCode = sh.currentFacilityCode || sh.originFacilityCode;
    if (activeCode) {
      facilityParcelCounts[activeCode] = (facilityParcelCounts[activeCode] || 0) + 1;
    }
  }

  res.json({
    metrics: {
      totalShipments: s.shipments.length,
      inTransitCount: s.shipments.filter((sh) => sh.status !== 'Delivered').length,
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
    staffMembers,
    facilityTransfers: s.facilityTransfers.slice(0, 80),
    facilityParcelCounts,
    rates: s.rateConfigs,
    zones: s.zoneConfigs,
    complianceRule: s.complianceRule,
    integrations: getIntegrationsStatus(),
    supabase: getSupabaseConfigStatus(),
  });
});

// Dedicated Driver Delivery App assignment feed
app.get(
  '/api/driver/assignments',
  requireAuth,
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

    const deliveries = s.shipments.filter((sh) => {
      if (auth.role === 'super_admin' || auth.role === 'operations_admin') {
        return finalMileStages.includes(sh.status) || Boolean(sh.assignedDriverId);
      }
      if (sh.assignedDriverId) {
        return sh.assignedDriverId === auth.sub;
      }
      return finalMileStages.includes(sh.status);
    });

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

// Barcode / QR / Camera Scan endpoint enforcing role-specific lifecycle permissions & immutable history
app.post(
  '/api/staff/scan',
  requireAuth,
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
    if (!SHIPMENT_STATUSES.includes(nextStatus) || !allowedStatuses.includes(nextStatus)) {
      res.status(403).json({
        error: `Role "${auth.role}" is not permitted to scan status "${nextStatus}". Allowed: ${allowedStatuses.join(', ')}`,
      });
      return;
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
    const failedDeliveryReason = sanitizeText(req.body?.failedDeliveryReason, 160);
    const exceptionMessage = sanitizeText(req.body?.exceptionMessage, 240) || failedDeliveryReason;
    const actor = s.users.find((u) => u.id === auth.sub);

    let assignedDriverId = sanitizeText(req.body?.assignedDriverId, 60);
    let assignedDriverName = sanitizeText(req.body?.assignedDriverName, 100);
    if (nextStatus === 'Assigned to delivery driver' && assignedDriverId) {
      const driver = s.users.find((u) => u.id === assignedDriverId);
      if (driver) assignedDriverName = driver.fullName;
    }

    // Validate optional base64 POD signature & optional POD photo preview/storage path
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

    const outcome = await appendImmutableScanEvent({
      trackingNumber: rawCode,
      status: nextStatus,
      facilityCode: facilityCode || undefined,
      locationOverride: sanitizeText(req.body?.location, 120) || undefined,
      scanMethod,
      notes,
      handlerName: actor?.fullName || auth.email,
      staffId: auth.sub,
      operatorRole: auth.role,
      exceptionMessage: exceptionMessage || undefined,
      failedDeliveryReason: failedDeliveryReason || undefined,
      assignedDriverId: assignedDriverId || undefined,
      assignedDriverName: assignedDriverName || undefined,
      signedBy: sanitizeText(req.body?.signedBy, 100) || undefined,
      signatureDataUrl,
      photoStoragePath,
      photoPreviewUrl,
    });

    if (outcome.error || !outcome.shipment) {
      res.status(404).json({ error: outcome.error || `Barcode / tracking reference not found: ${rawCode}` });
      return;
    }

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
  requireRoles(['super_admin', 'operations_admin', 'warehouse_staff', 'collection_courier', 'delivery_driver']),
  async (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const nextStatus = sanitizeText(req.body?.status, 60) as ShipmentStatus;
    const allowed = ROLE_ALLOWED_SCAN_STATUSES[req.authUser!.role] || [];
    if (!SHIPMENT_STATUSES.includes(nextStatus) || !allowed.includes(nextStatus)) {
      res.status(403).json({ error: `Role "${req.authUser!.role}" cannot set status "${nextStatus}".` });
      return;
    }

    const shipmentRef = s.shipments.find((sh) => sh.id === req.params.id);
    const facilityCode = sanitizeText(req.body?.facilityCode, 20).toUpperCase();
    const notes = sanitizeText(req.body?.notes, 400) || `Status updated to ${nextStatus}.`;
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
    const actor = s.users.find((u) => u.id === req.authUser!.sub);

    const outcome = await appendImmutableScanEvent({
      shipmentId: req.params.id,
      trackingNumber: shipmentRef?.trackingNumber || req.params.id,
      status: nextStatus,
      facilityCode: facilityCode || undefined,
      locationOverride: sanitizeText(req.body?.location, 120) || undefined,
      scanMethod: nextStatus === 'Delivered' ? 'POD Signature' : 'Barcode Scan',
      notes,
      handlerName: actor?.fullName || req.authUser!.email,
      staffId: req.authUser!.sub,
      operatorRole: req.authUser!.role,
      exceptionMessage: exceptionMessage || undefined,
      failedDeliveryReason: failedDeliveryReason || undefined,
      assignedDriverName: sanitizeText(req.body?.assignedDriverName, 100) || undefined,
      signedBy: sanitizeText(req.body?.signedBy, 100) || undefined,
      signatureDataUrl,
      photoStoragePath,
      photoPreviewUrl,
    });

    if (outcome.error || !outcome.shipment) {
      res.status(404).json({ error: outcome.error || 'Shipment not found.' });
      return;
    }

    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'SHIPMENT_STATUS_UPDATED',
      target: outcome.shipment.trackingNumber,
      details: `${nextStatus} @ ${facilityCode || outcome.shipment.currentLocation}`,
      ip: req.ip || 'unknown',
    });

    res.json({ shipment: outcome.shipment, dataSource: outcome.dataSource });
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
  requireRoles(['delivery_driver', 'collection_courier', 'operations_admin', 'super_admin']),
  async (req: AuthenticatedRequest, res) => {
    const trackingNumber = sanitizeText(req.params.trackingNumber, 40).toUpperCase();
    const cleared = await clearDriverGpsLocation(trackingNumber);
    if (!cleared) {
      res.status(404).json({ error: 'Shipment not found.' });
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
  requireRoles(['super_admin', 'operations_admin', 'warehouse_staff', 'collection_courier']),
  (req: AuthenticatedRequest, res) => {
    const s = store.getState();
    const pickup = s.pickups.find((p) => p.id === req.params.id);
    if (!pickup) {
      res.status(404).json({ error: 'Pickup request not found.' });
      return;
    }
    const status = sanitizeText(req.body?.status, 30);
    if (!['scheduled', 'assigned', 'collected', 'completed', 'cancelled'].includes(status)) {
      res.status(400).json({ error: 'Invalid pickup status.' });
      return;
    }
    pickup.status = status as typeof pickup.status;
    if (req.body?.assignedCourierName) {
      pickup.assignedCourierName = sanitizeText(req.body.assignedCourierName, 80);
    }
    store.addAudit({
      actorId: req.authUser!.sub,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'PICKUP_UPDATED',
      target: pickup.pickupCode,
      details: `Pickup status set to ${status}`,
      ip: req.ip || 'unknown',
    });
    res.json({ pickup });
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
      id: `usr_staff_${crypto.randomUUID().slice(0, 8)}`,
      email,
      passwordHash: hashPassword(password),
      fullName,
      role,
      accountType: 'business',
      companyName: 'NINECARGO Courier Operations',
      assignedFacilityCode,
      negotiatedDiscountPct: 0,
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

async function startServer() {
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NINECARGO Courier Platform (https://ninecargo.com) listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server startup failed:', err);
  process.exit(1);
});
