import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { ShipmentStatus, UserRole } from '../src/types/logistics.ts';
import { verifySupabaseJwt } from './supabase.ts';

const SIGNING_KEY = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

export interface AuthTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  exp: number;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthTokenPayload;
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
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

export function signAuthToken(payload: Omit<AuthTokenPayload, 'exp'>, ttlSeconds = 60 * 60 * 12): string {
  const fullPayload: AuthTokenPayload = {
    ...payload,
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

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const payload = verifyAuthToken(token) || (await verifySupabaseJwt(token));
  if (!payload) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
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
    next();
  };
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

export function isStaffRole(role: UserRole): boolean {
  return STAFF_ROLES.includes(role);
}

// Per-role allowed barcode scan transitions across NINECARGO's 15-stage lifecycle
export const ROLE_ALLOWED_SCAN_STATUSES: Record<UserRole, ShipmentStatus[]> = {
  super_admin: [
    'Shipment booking',
    'Collection scheduled',
    'Collected by NineCargo',
    'Received at origin facility',
    'Sorted and processed',
    'Export customs processing',
    'Departed origin country',
    'International transit',
    'Arrived in destination country',
    'Import customs processing',
    'Received at destination facility',
    'Assigned to delivery driver',
    'Out for delivery',
    'Delivery attempted',
    'Delivered',
  ],
  operations_admin: [
    'Shipment booking',
    'Collection scheduled',
    'Collected by NineCargo',
    'Received at origin facility',
    'Sorted and processed',
    'Export customs processing',
    'Departed origin country',
    'International transit',
    'Arrived in destination country',
    'Import customs processing',
    'Received at destination facility',
    'Assigned to delivery driver',
    'Out for delivery',
    'Delivery attempted',
    'Delivered',
  ],
  warehouse_staff: [
    'Received at origin facility',
    'Sorted and processed',
    'Export customs processing',
    'Departed origin country',
    'International transit',
    'Arrived in destination country',
    'Import customs processing',
    'Received at destination facility',
    'Assigned to delivery driver',
  ],
  collection_courier: [
    'Collection scheduled',
    'Collected by NineCargo',
    'Received at origin facility',
  ],
  delivery_driver: [
    'Out for delivery',
    'Delivery attempted',
    'Delivered',
  ],
  customer_support: [],
  finance_officer: [],
  customer: [],
};
