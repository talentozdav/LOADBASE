import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { ShipmentStatus, UserRole } from '../src/types/logistics.ts';
import { ALL_SHIPMENT_STATUSES } from '../src/types/logistics.ts';
import { verifySupabaseJwt } from './supabase.ts';

function resolveSigningKey(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured && configured.length >= 32) {
    return configured;
  }
  if (configured && configured.length > 0) {
    console.warn('[SECURITY] SESSION_SECRET is shorter than 32 characters; configure a 32+ byte secret.');
    return crypto.createHash('sha256').update(configured).digest('hex');
  }
  if (process.env.NODE_ENV === 'production') {
    console.warn(
      '[SECURITY] SESSION_SECRET is unset in production. Prefer configuring a 32+ byte SESSION_SECRET (or rely on Supabase Auth JWTs).'
    );
  }
  return crypto.randomBytes(32).toString('hex');
}

const SIGNING_KEY = resolveSigningKey();

export function hasConfiguredSessionSecret(): boolean {
  const configured = process.env.SESSION_SECRET?.trim();
  return Boolean(configured && configured.length >= 16);
}

export function areLocalHmacSessionsAllowed(): boolean {
  const supabaseConfigured = Boolean(
    process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  );
  return process.env.NODE_ENV !== 'production' && process.env.VERCEL !== '1' && !supabaseConfigured;
}

export interface AuthTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  exp: number;
  jti?: string;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthTokenPayload;
  rawBody?: Buffer;
}

export interface LiveAuthUserResolution {
  id: string;
  email: string;
  role: UserRole;
  active: boolean;
  accountStatus?: 'active' | 'suspended' | 'deactivated';
}

// In-memory + pluggable persistent revocation registry (survives logout immediately)
const revokedTokenCache = new Map<string, number>();
let persistentRevocationChecker: ((jti: string) => Promise<boolean>) | null = null;
let persistentRevocationWriter: ((jti: string, expiresAtIso: string, userId?: string) => Promise<void>) | null = null;
let liveUserResolver: ((userId: string) => Promise<LiveAuthUserResolution | null>) | null = null;

export function configureTokenRevocationStore(hooks: {
  isRevoked: (jti: string) => Promise<boolean>;
  markRevoked: (jti: string, expiresAtIso: string, userId?: string) => Promise<void>;
}): void {
  persistentRevocationChecker = hooks.isRevoked;
  persistentRevocationWriter = hooks.markRevoked;
}

export function configureLiveUserResolver(
  resolver: (userId: string) => Promise<LiveAuthUserResolution | null>
): void {
  liveUserResolver = resolver;
}

export async function revokeToken(jti: string | undefined, expEpochSec: number, userId?: string): Promise<void> {
  if (!jti) return;
  const expiresMs = expEpochSec * 1000;
  revokedTokenCache.set(jti, expiresMs);
  if (revokedTokenCache.size > 5000) {
    const now = Date.now();
    for (const [k, v] of revokedTokenCache.entries()) {
      if (v <= now) revokedTokenCache.delete(k);
    }
  }
  if (persistentRevocationWriter) {
    await persistentRevocationWriter(jti, new Date(expiresMs).toISOString(), userId);
  }
}

export async function isTokenRevoked(jti: string | undefined): Promise<boolean> {
  if (!jti) return false;
  const cachedExp = revokedTokenCache.get(jti);
  if (cachedExp !== undefined) {
    if (cachedExp > Date.now()) return true;
    revokedTokenCache.delete(jti);
  }
  if (persistentRevocationChecker) {
    return persistentRevocationChecker(jti);
  }
  return false;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

export function signAuthToken(
  payload: Omit<AuthTokenPayload, 'exp' | 'jti'>,
  ttlSeconds = 60 * 60 * 12
): string {
  const fullPayload: AuthTokenPayload = {
    ...payload,
    jti: crypto.randomUUID(),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_KEY).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAuthToken(token: string): AuthTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SIGNING_KEY).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as AuthTokenPayload;
    if (!parsed.sub || !parsed.email || !parsed.role || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function hashOpaqueToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function sanitizeText(value: unknown, maxLen = 200): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function sanitizePositiveNumber(value: unknown, fallback = 0, max = 1_000_000): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.min(num, max);
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 160;
}

export function isValidPhone(phone: string): boolean {
  const cleaned = phone.trim();
  if (cleaned.length < 7 || cleaned.length > 32) return false;
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return false;
  return /^[+\d\s().-]+$/.test(cleaned);
}

export function isValidPostalCode(postalCode: string): boolean {
  const cleaned = postalCode.trim();
  if (!cleaned) return true; // Optional when country does not supply
  return /^[A-Za-z0-9\s-]{3,14}$/.test(cleaned);
}

export function parseAllowedOrigins(): string[] {
  const raw = process.env.ALLOWED_ORIGINS?.trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true; // Same-origin / server-to-server / curl without Origin
  const normalized = origin.replace(/\/+$/, '');
  const allowed = parseAllowedOrigins();
  const defaultProductionOrigins = [
    'https://ninecargo.com',
    'https://www.ninecargo.com',
    'https://loadbase-nine.vercel.app',
  ];
  if (defaultProductionOrigins.includes(normalized)) return true;
  const appUrl = process.env.APP_URL?.trim().replace(/\/+$/, '');
  if (appUrl && normalized === appUrl) return true;
  if (allowed.includes(normalized)) return true;
  if (process.env.NODE_ENV !== 'production' && process.env.VERCEL !== '1') {
    if (
      normalized.startsWith('http://localhost:') ||
      normalized.startsWith('http://127.0.0.1:')
    ) {
      return true;
    }
  }
  return false;
}

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const payload = areLocalHmacSessionsAllowed()
    ? verifyAuthToken(token) || (await verifySupabaseJwt(token))
    : await verifySupabaseJwt(token);

  if (!payload) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
  }
  if (await isTokenRevoked(payload.jti)) {
    res.status(401).json({ error: 'Session has been revoked. Please sign in again.' });
    return;
  }
  if (!liveUserResolver) {
    if (!areLocalHmacSessionsAllowed()) {
      res.status(503).json({ error: 'Database role and account-status validator is unavailable.' });
      return;
    }
  } else {
    try {
      const liveUser = await liveUserResolver(payload.sub);
      const statusOk = !liveUser?.accountStatus || liveUser.accountStatus === 'active';
      if (!liveUser || !liveUser.active || !statusOk) {
        res.status(401).json({ error: 'Account is inactive, suspended, or no longer exists. Please sign in again.' });
        return;
      }
      payload.role = liveUser.role;
      payload.email = liveUser.email;
    } catch {
      res.status(503).json({ error: 'Unable to verify account permissions against database.' });
      return;
    }
  }
  req.authUser = payload;
  next();
}

export function requireRoles(allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!allowedRoles.includes(req.authUser.role)) {
      res.status(403).json({ error: 'Insufficient permissions for this operation.' });
      return;
    }
    next();
  };
}

const rateBuckets = new Map<string, number[]>();
let lastPruneAt = Date.now();

export function rateLimit(bucketName: string, maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${bucketName}:${ip}`;
    const now = Date.now();
    const cutoff = now - windowMs;
    const timestamps = (rateBuckets.get(key) || []).filter((ts) => ts > cutoff);
    if (timestamps.length >= maxRequests) {
      res.status(429).json({
        error: 'Too many requests. Please wait briefly before trying again.',
      });
      return;
    }
    timestamps.push(now);
    rateBuckets.set(key, timestamps);

    if (now - lastPruneAt > 60_000 && rateBuckets.size > 1000) {
      lastPruneAt = now;
      for (const [k, vals] of rateBuckets.entries()) {
        if (vals.length === 0 || vals[vals.length - 1] < now - 3600_000) {
          rateBuckets.delete(k);
        }
      }
    }
    next();
  };
}

// Per-(IP + email) brute-force login throttle (in-memory + optional Supabase persistence)
const loginFailures = new Map<string, { count: number; lockedUntil: number; firstAt: number }>();
const MAX_LOGIN_FAILURES = 5;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_LOCKOUT_MS = 15 * 60_000;

interface PersistentLoginThrottleHooks {
  check: (key: string) => Promise<{ allowed: boolean; retryAfterSec?: number } | null>;
  recordFailure: (key: string, maxFailures: number, windowMs: number, lockoutMs: number) => Promise<void>;
  clear: (key: string) => Promise<void>;
}

let persistentLoginThrottle: PersistentLoginThrottleHooks | null = null;

export function configureLoginThrottleStore(hooks: PersistentLoginThrottleHooks): void {
  persistentLoginThrottle = hooks;
}

export function checkLoginThrottle(ip: string, email: string): { allowed: boolean; retryAfterSec?: number } {
  const key = `${ip}:${email.toLowerCase()}`;
  const rec = loginFailures.get(key);
  if (!rec) return { allowed: true };
  const now = Date.now();
  if (rec.lockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.ceil((rec.lockedUntil - now) / 1000) };
  }
  if (now - rec.firstAt > LOGIN_WINDOW_MS) {
    loginFailures.delete(key);
    return { allowed: true };
  }
  return { allowed: true };
}

export async function checkLoginThrottleAsync(
  ip: string,
  email: string
): Promise<{ allowed: boolean; retryAfterSec?: number }> {
  const local = checkLoginThrottle(ip, email);
  if (!local.allowed) return local;
  if (persistentLoginThrottle) {
    const remote = await persistentLoginThrottle.check(`${ip}:${email.toLowerCase()}`);
    if (remote && !remote.allowed) return remote;
  }
  return { allowed: true };
}

export function recordFailedLogin(ip: string, email: string): void {
  const key = `${ip}:${email.toLowerCase()}`;
  const now = Date.now();
  const existing = loginFailures.get(key);
  if (!existing || now - existing.firstAt > LOGIN_WINDOW_MS) {
    loginFailures.set(key, { count: 1, lockedUntil: 0, firstAt: now });
    return;
  }
  existing.count += 1;
  if (existing.count >= MAX_LOGIN_FAILURES) {
    existing.lockedUntil = now + LOGIN_LOCKOUT_MS;
  }
}

export async function recordFailedLoginAsync(ip: string, email: string): Promise<void> {
  recordFailedLogin(ip, email);
  if (persistentLoginThrottle) {
    await persistentLoginThrottle.recordFailure(
      `${ip}:${email.toLowerCase()}`,
      MAX_LOGIN_FAILURES,
      LOGIN_WINDOW_MS,
      LOGIN_LOCKOUT_MS
    );
  }
}

export function clearFailedLogin(ip: string, email: string): void {
  loginFailures.delete(`${ip}:${email.toLowerCase()}`);
}

export async function clearFailedLoginAsync(ip: string, email: string): Promise<void> {
  clearFailedLogin(ip, email);
  if (persistentLoginThrottle) {
    await persistentLoginThrottle.clear(`${ip}:${email.toLowerCase()}`);
  }
}

export const STAFF_ROLES: UserRole[] = [
  'super_admin',
  'operations_admin',
  'warehouse_staff',
  'collection_courier',
  'delivery_driver',
  'customer_support',
  'finance_officer',
];

export const PORTAL_ADMIN_ROLES: UserRole[] = [
  'super_admin',
  'operations_admin',
  'warehouse_staff',
  'customer_support',
  'finance_officer',
];

export const FIELD_COURIER_ROLES: UserRole[] = ['collection_courier', 'delivery_driver'];

export function isStaffRole(role: UserRole): boolean {
  return STAFF_ROLES.includes(role);
}

export function isPortalAdminRole(role: UserRole): boolean {
  return PORTAL_ADMIN_ROLES.includes(role);
}

export function isFieldCourierRole(role: UserRole): boolean {
  return FIELD_COURIER_ROLES.includes(role);
}

const ALL_OPS_STATUSES: ShipmentStatus[] = [...ALL_SHIPMENT_STATUSES];

// Per-role allowed barcode scan / operational transitions
export const ROLE_ALLOWED_SCAN_STATUSES: Record<UserRole, ShipmentStatus[]> = {
  super_admin: ALL_OPS_STATUSES,
  operations_admin: ALL_OPS_STATUSES,
  warehouse_staff: [
    'Received at origin facility',
    'Arrived at Origin Facility',
    'Sorted and processed',
    'Processing at Origin Facility',
    'Export customs processing',
    'Export Customs Cleared',
    'Departed origin country',
    'Departed Origin Facility',
    'International transit',
    'Arrived in destination country',
    'Import customs processing',
    'Import Customs Cleared',
    'Customs Hold',
    'Received at destination facility',
    'Arrived at Destination Facility',
    'Processing at Destination Facility',
    'Assigned to delivery driver',
    'Courier Assigned',
    'Shipment Delayed',
    'Shipment Damaged',
    'Return to Sender',
  ],
  collection_courier: [
    'Collection scheduled',
    'Pickup Scheduled',
    'Courier Assigned',
    'Collected by NineCargo',
    'Pickup Completed',
    'Pickup Failed',
    'Received at origin facility',
    'Arrived at Origin Facility',
  ],
  delivery_driver: [
    'Out for delivery',
    'Delivery attempted',
    'Delivered',
    'Shipment Delayed',
    'Shipment Damaged',
  ],
  customer_support: [],
  finance_officer: [],
  customer: [],
};

// Lifecycle ordering rank for state-machine validation (prevents arbitrary backward / terminal jumps)
const LIFECYCLE_STAGE_RANK: Record<ShipmentStatus, number> = {
  'Shipment booking': 10,
  'Order Created': 10,
  'Payment Confirmed': 15,
  'Collection scheduled': 20,
  'Pickup Scheduled': 20,
  'Courier Assigned': 25,
  'Collected by NineCargo': 30,
  'Pickup Completed': 30,
  'Pickup Failed': 25,
  'Received at origin facility': 40,
  'Arrived at Origin Facility': 40,
  'Sorted and processed': 50,
  'Processing at Origin Facility': 50,
  'Export customs processing': 60,
  'Export Customs Cleared': 65,
  'Departed origin country': 70,
  'Departed Origin Facility': 70,
  'International transit': 80,
  'Arrived in destination country': 90,
  'Import customs processing': 100,
  'Import Customs Cleared': 105,
  'Customs Hold': 100,
  'Received at destination facility': 110,
  'Arrived at Destination Facility': 110,
  'Processing at Destination Facility': 115,
  'Assigned to delivery driver': 120,
  'Out for delivery': 130,
  'Delivery attempted': 135,
  'Shipment Delayed': 85,
  'Shipment Damaged': 140,
  'Shipment Lost': 190,
  'Return to Sender': 190,
  Delivered: 200,
  Cancelled: 200,
};

const TERMINAL_STATUSES = new Set<ShipmentStatus>([
  'Delivered',
  'Cancelled',
  'Shipment Lost',
  'Return to Sender',
]);

const EXCEPTION_STATUSES = new Set<ShipmentStatus>([
  'Pickup Failed',
  'Customs Hold',
  'Shipment Delayed',
  'Shipment Damaged',
  'Delivery attempted',
]);

export function canTransitionStatus(
  fromStatus: ShipmentStatus,
  toStatus: ShipmentStatus,
  role: UserRole
): { allowed: boolean; reason?: string } {
  if (!ALL_SHIPMENT_STATUSES.includes(toStatus)) {
    return { allowed: false, reason: `Unsupported shipment status: ${toStatus}` };
  }
  if (TERMINAL_STATUSES.has(fromStatus)) {
    return {
      allowed: false,
      reason: `Shipment is in terminal status "${fromStatus}" and cannot be transitioned to "${toStatus}".`,
    };
  }

  // Cancellation only permitted before international departure unless super_admin
  if (toStatus === 'Cancelled') {
    const rank = LIFECYCLE_STAGE_RANK[fromStatus] ?? 0;
    if (rank >= 70 && role !== 'super_admin') {
      return {
        allowed: false,
        reason: 'Shipments that have departed origin cannot be cancelled by standard roles.',
      };
    }
    return { allowed: true };
  }

  // Exception events can be logged from active mid-lifecycle stages
  if (EXCEPTION_STATUSES.has(toStatus)) {
    if (toStatus === 'Delivery attempted' && LIFECYCLE_STAGE_RANK[fromStatus] < 120) {
      return {
        allowed: false,
        reason: 'Delivery attempted can only be recorded after driver assignment or out for delivery.',
      };
    }
    return { allowed: true };
  }

  // Re-dispatch after Delivery attempted or Customs Hold or Shipment Delayed
  if (fromStatus === 'Delivery attempted' && (toStatus === 'Out for delivery' || toStatus === 'Delivered' || toStatus === 'Return to Sender')) {
    return { allowed: true };
  }
  if ((fromStatus === 'Customs Hold' || fromStatus === 'Shipment Delayed') && LIFECYCLE_STAGE_RANK[toStatus] >= 60) {
    return { allowed: true };
  }
  if (fromStatus === 'Pickup Failed' && (toStatus === 'Collection scheduled' || toStatus === 'Pickup Scheduled' || toStatus === 'Collected by NineCargo' || toStatus === 'Pickup Completed')) {
    return { allowed: true };
  }

  // Delivered requires parcel to at least be assigned to driver, out for delivery, or delivery attempted (or depot pickup from destination facility)
  if (toStatus === 'Delivered') {
    const fromRank = LIFECYCLE_STAGE_RANK[fromStatus] ?? 0;
    if (fromRank < 110) {
      return {
        allowed: false,
        reason: `Cannot mark parcel Delivered directly from "${fromStatus}". Parcel must reach destination facility / driver dispatch first.`,
      };
    }
    return { allowed: true };
  }

  const fromRank = LIFECYCLE_STAGE_RANK[fromStatus] ?? 0;
  const toRank = LIFECYCLE_STAGE_RANK[toStatus] ?? 0;

  if (toRank < fromRank) {
    return {
      allowed: false,
      reason: `Invalid backward status transition from "${fromStatus}" to "${toStatus}".`,
    };
  }

  return { allowed: true };
}
