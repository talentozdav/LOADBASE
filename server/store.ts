import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  AuditLogRecord,
  CargoManifestRecord,
  ComplianceRule,
  FacilityRecord,
  FacilityTransferRecord,
  InvoiceRecord,
  NotificationLogRecord,
  NotificationRecord,
  PaymentAuditLogRecord,
  PaymentRecord,
  PaymentWebhookEventRecord,
  PickupRequestRecord,
  PublicUserProfile,
  SavedAddressRecord,
  ServiceRateConfig,
  ShipmentRecord,
  SupportTicketRecord,
  UserRole,
  ZoneMultiplierConfig,
} from '../src/types/logistics.ts';
import { ALL_SHIPMENT_STATUSES } from '../src/types/logistics.ts';
import {
  constantTimeStringEqual,
  generateOpaqueToken,
} from './security.ts';
import { getPersistenceMode } from './supabase.ts';

export interface StoredUser extends PublicUserProfile {
  passwordHash: string;
}

export interface PasswordResetTokenRecord {
  id: string;
  userId: string;
  email: string;
  tokenHash: string;
  expiresAt: string;
  usedAt?: string;
  createdAt: string;
}

export interface EmailVerificationTokenRecord {
  id: string;
  userId: string;
  email: string;
  tokenHash: string;
  expiresAt: string;
  verifiedAt?: string;
  createdAt: string;
}

export interface StoreState {
  users: StoredUser[];
  facilities: FacilityRecord[];
  shipments: ShipmentRecord[];
  facilityTransfers: FacilityTransferRecord[];
  cargoManifests: CargoManifestRecord[];
  invoices: InvoiceRecord[];
  payments: PaymentRecord[];
  paymentWebhookEvents: PaymentWebhookEventRecord[];
  paymentAuditLogs: PaymentAuditLogRecord[];
  pickups: PickupRequestRecord[];
  addresses: SavedAddressRecord[];
  tickets: SupportTicketRecord[];
  notifications: NotificationRecord[];
  notificationLogs: NotificationLogRecord[];
  auditLogs: AuditLogRecord[];
  rateConfigs: ServiceRateConfig[];
  zoneConfigs: ZoneMultiplierConfig[];
  complianceRule: ComplianceRule;
  newsletterSubscribers: Array<{ id: string; email: string; subscribedAt: string }>;
  contactInquiries: Array<{ id: string; name: string; email: string; company?: string; message: string; createdAt: string }>;
  revokedTokens: Array<{ jti: string; expiresAt: string }>;
  passwordResetTokens: PasswordResetTokenRecord[];
  emailVerificationTokens: EmailVerificationTokenRecord[];
  adminClaimed: boolean;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DATA_FILE = process.env.STORE_DATA_FILE?.trim() || path.join(DATA_DIR, 'loadbaze_store.json');

function createSeedState(): StoreState {
  const now = new Date();

  const facilities: FacilityRecord[] = [
    {
      id: 'fac_fra_hub',
      code: 'FRA-HUB-01',
      name: 'Frankfurt CargoCity Origin Sorting Hub',
      type: 'Origin Sorting Hub',
      city: 'Frankfurt',
      country: 'DE',
      address: 'CargoCity Süd, Gebäude 558, 60549 Frankfurt am Main',
      operatingHours: '24/7 Automated Sort',
      active: true,
    },
    {
      id: 'fac_ams_idc',
      code: 'AMS-IDC-01',
      name: 'Amsterdam Schiphol International Transit Hub',
      type: 'International Transit Hub',
      city: 'Amsterdam',
      country: 'NL',
      address: 'Pelikaanweg 120, 1118 DX Schiphol',
      operatingHours: '24/7 Air Gateway',
      active: true,
    },
    {
      id: 'fac_lhr_cust',
      code: 'LHR-CUST-01',
      name: 'London Heathrow Customs Facility',
      type: 'Customs Facility',
      city: 'London',
      country: 'GB',
      address: 'World Freight Terminal, Hounslow TW6 3EX',
      operatingHours: '05:00 – 23:30 GMT',
      active: true,
    },
    {
      id: 'fac_cdg_col',
      code: 'CDG-COL-01',
      name: 'Paris North Parcel Collection Centre',
      type: 'Collection Centre',
      city: 'Paris',
      country: 'FR',
      address: 'Zone Cargo 4, Rue du Pavé, 93290 Tremblay-en-France',
      operatingHours: '07:00 – 20:00 CET',
      active: true,
    },
    {
      id: 'fac_rtm_dep',
      code: 'RTM-DEP-03',
      name: 'Rotterdam Europort Local Delivery Depot',
      type: 'Local Delivery Depot',
      city: 'Rotterdam',
      country: 'NL',
      address: 'Maasvlakteweg 64, 3199 DB Rotterdam',
      operatingHours: '06:00 – 21:00 CET',
      active: true,
    },
    {
      id: 'fac_jfk_idc',
      code: 'JFK-IDC-02',
      name: 'New York JFK Destination Sorting Hub',
      type: 'Destination Sorting Hub',
      city: 'New York',
      country: 'US',
      address: 'JFK Cargo Area Building 75, Jamaica, NY 11430',
      operatingHours: '24/7 Customs & Linehaul',
      active: true,
    },
    {
      id: 'fac_ewr_dep',
      code: 'EWR-DEP-04',
      name: 'Newark Metro Local Delivery Depot',
      type: 'Local Delivery Depot',
      city: 'Newark',
      country: 'US',
      address: '300 Corbin Street, Port Newark, NJ 07114',
      operatingHours: '05:30 – 20:30 EST',
      active: true,
    },
    {
      id: 'fac_yyz_hub',
      code: 'YYZ-HUB-01',
      name: 'Toronto Pearson Destination Sorting Hub',
      type: 'Destination Sorting Hub',
      city: 'Toronto',
      country: 'CA',
      address: '2710 Britannia Rd E, Mississauga, ON L4W 1S9',
      operatingHours: '24/7 Sort & Brokerage',
      active: true,
    },
    {
      id: 'fac_ord_dep',
      code: 'ORD-DEP-05',
      name: "Chicago O'Hare Local Delivery Depot",
      type: 'Local Delivery Depot',
      city: 'Chicago',
      country: 'US',
      address: '518 Express Center Dr, Chicago, IL 60666',
      operatingHours: '05:30 – 21:00 CST',
      active: true,
    },
  ];

  const defaultRates: ServiceRateConfig[] = [
    {
      id: 'express_air',
      name: 'International Express Air',
      category: 'Priority Courier Parcel',
      description: 'Time-definite door-to-door air express with priority customs clearance.',
      baseFeeUsd: 42,
      perKgUsd: 11.5,
      dimDivisor: 5000,
      fuelSurchargePct: 14,
      customsBrokerageUsd: 28,
      minTransitDays: 1,
      maxTransitDays: 3,
      maxWeightKg: 70,
      active: true,
    },
    {
      id: 'standard_international',
      name: 'Standard International Courier',
      category: 'Tracked Parcel',
      description: 'Cost-effective tracked transatlantic and global courier delivery.',
      baseFeeUsd: 26,
      perKgUsd: 7.4,
      dimDivisor: 5000,
      fuelSurchargePct: 12,
      customsBrokerageUsd: 22,
      minTransitDays: 4,
      maxTransitDays: 6,
      maxWeightKg: 70,
      active: true,
    },
    {
      id: 'air_freight',
      name: 'Air Freight Consolidated',
      category: 'Palletized Air Cargo',
      description: 'Hub-to-hub or door-to-door palletized ULD air cargo.',
      baseFeeUsd: 165,
      perKgUsd: 4.85,
      dimDivisor: 6000,
      fuelSurchargePct: 15,
      customsBrokerageUsd: 65,
      minTransitDays: 3,
      maxTransitDays: 5,
      maxWeightKg: 2500,
      active: true,
    },
    {
      id: 'sea_freight',
      name: 'Ocean Container Freight (LCL/FCL)',
      category: 'Maritime Freight',
      description: 'Weekly North Atlantic & global port sailings with port-to-door drayage.',
      baseFeeUsd: 320,
      perKgUsd: 1.35,
      dimDivisor: 1000,
      fuelSurchargePct: 10,
      customsBrokerageUsd: 95,
      minTransitDays: 14,
      maxTransitDays: 24,
      maxWeightKg: 24000,
      active: true,
    },
    {
      id: 'commercial_cargo',
      name: 'Commercial Cargo & Bulk Parcel',
      category: 'Enterprise Courier',
      description: 'Dedicated multi-piece commercial lanes with customs bond & priority dock delivery.',
      baseFeeUsd: 240,
      perKgUsd: 3.9,
      dimDivisor: 5000,
      fuelSurchargePct: 13,
      customsBrokerageUsd: 80,
      minTransitDays: 4,
      maxTransitDays: 8,
      maxWeightKg: 10000,
      active: true,
    },
  ];

  const defaultZones: ZoneMultiplierConfig[] = [
    {
      id: 'z-eu-na',
      originRegion: 'Europe',
      destinationRegion: 'North America',
      corridorName: 'Transatlantic Priority (Europe ↔ North America)',
      multiplier: 1.0,
      transitAdjustmentDays: 0,
      active: true,
    },
    {
      id: 'z-eu-eu',
      originRegion: 'Europe',
      destinationRegion: 'Europe',
      corridorName: 'Intra-European Courier Network',
      multiplier: 0.72,
      transitAdjustmentDays: -1,
      active: true,
    },
    {
      id: 'z-na-na',
      originRegion: 'North America',
      destinationRegion: 'North America',
      corridorName: 'United States ↔ Canada Courier Corridor',
      multiplier: 0.84,
      transitAdjustmentDays: -1,
      active: true,
    },
  ];

  const complianceRule: ComplianceRule = {
    id: 'comp_default',
    restrictedCountries: [],
    prohibitedKeywords: ['explosive', 'ammunition', 'firearm', 'ivory', 'counterfeit', 'narcotic'],
    highValueThresholdUsd: 2500,
    requireHsCodeAboveUsd: 500,
    updatedAt: now.toISOString(),
  };

  return {
    users: [],
    facilities,
    shipments: [],
    facilityTransfers: [],
    cargoManifests: [],
    invoices: [],
    payments: [],
    paymentWebhookEvents: [],
    paymentAuditLogs: [],
    pickups: [],
    addresses: [],
    tickets: [],
    notifications: [],
    notificationLogs: [],
    auditLogs: [],
    rateConfigs: defaultRates,
    zoneConfigs: defaultZones,
    complianceRule,
    newsletterSubscribers: [],
    contactInquiries: [],
    revokedTokens: [],
    passwordResetTokens: [],
    emailVerificationTokens: [],
    adminClaimed: false,
  };
}

function createEmptyProductionFallbackState(): StoreState {
  const seed = createSeedState();
  return {
    users: [],
    facilities: seed.facilities,
    shipments: [],
    facilityTransfers: [],
    cargoManifests: [],
    invoices: [],
    payments: [],
    paymentWebhookEvents: [],
    paymentAuditLogs: [],
    pickups: [],
    addresses: [],
    tickets: [],
    notifications: [],
    notificationLogs: [],
    auditLogs: [],
    rateConfigs: seed.rateConfigs,
    zoneConfigs: seed.zoneConfigs,
    complianceRule: seed.complianceRule,
    newsletterSubscribers: [],
    contactInquiries: [],
    revokedTokens: [],
    passwordResetTokens: [],
    emailVerificationTokens: [],
    adminClaimed: false,
  };
}

class StoreManager {
  private state: StoreState | null = null;
  private stateMode: string = '';
  private ephemeralBootstrapToken: string | null = null;
  private bootstrapAnnouncementLogged = false;
  private localBootstrapLock = false;

  private ensureState(): StoreState {
    const mode = getPersistenceMode();
    if (this.state && this.stateMode === mode) {
      return this.state;
    }

    this.stateMode = mode;
    if (mode === 'local_dev_store') {
      this.state = this.loadFromDisk();
      if (
        !this.bootstrapAnnouncementLogged &&
        !this.hasAdminClaimed() &&
        !process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim() &&
        process.env.NODE_ENV !== 'production'
      ) {
        this.ephemeralBootstrapToken = generateOpaqueToken(18);
        this.bootstrapAnnouncementLogged = true;
        console.warn(
          `[BOOTSTRAP] Super-Admin is not yet claimed. One-time local setup token (use only during initial claim): ${this.ephemeralBootstrapToken}`
        );
      }
      return this.state;
    }

    // Production / Supabase mode: never touch local filesystem JSON store
    this.state = createEmptyProductionFallbackState();
    return this.state;
  }

  private loadFromDisk(): StoreState {
    try {
      if (fs.existsSync(DATA_FILE)) {
        const raw = fs.readFileSync(DATA_FILE, 'utf8');
        const parsed = JSON.parse(raw) as StoreState & { webhookEvents?: unknown[] };
        if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.shipments)) {
          const hasInvalidFacility =
            !Array.isArray(parsed.facilities) ||
            parsed.facilities.length === 0 ||
            parsed.facilities.some(
              (f) =>
                f.country === 'NG' ||
                ['Sorting Hub', 'International Distribution Centre', 'Customs Processing Centre', 'Delivery Depot', 'Partner Courier Location'].includes(f.type)
            );
          const hasLegacyStatus = parsed.shipments.some(
            (sh) =>
              !ALL_SHIPMENT_STATUSES.includes(sh.status) ||
              sh.recipientCountry === 'NG' ||
              sh.carrierIntegrationMode !== 'NINECARGO Courier Network'
          );
          const hasLegacyZones =
            !Array.isArray(parsed.zoneConfigs) ||
            parsed.zoneConfigs.some((z) => !['Europe', 'North America'].includes(z.originRegion) || !['Europe', 'North America'].includes(z.destinationRegion));
          const hasLegacyWebhookProp = 'webhookEvents' in parsed;

          if (
            hasInvalidFacility ||
            hasLegacyStatus ||
            hasLegacyZones ||
            hasLegacyWebhookProp ||
            !Array.isArray(parsed.facilityTransfers)
          ) {
            const seed = createSeedState();
            this.persist(seed);
            return seed;
          }
          parsed.cargoManifests = Array.isArray(parsed.cargoManifests) ? parsed.cargoManifests : [];
          parsed.payments = Array.isArray(parsed.payments) ? parsed.payments : [];
          parsed.paymentWebhookEvents = Array.isArray(parsed.paymentWebhookEvents) ? parsed.paymentWebhookEvents : [];
          parsed.paymentAuditLogs = Array.isArray(parsed.paymentAuditLogs) ? parsed.paymentAuditLogs : [];
          parsed.notificationLogs = Array.isArray(parsed.notificationLogs) ? parsed.notificationLogs : [];
          parsed.revokedTokens = Array.isArray(parsed.revokedTokens) ? parsed.revokedTokens : [];
          parsed.passwordResetTokens = Array.isArray(parsed.passwordResetTokens) ? parsed.passwordResetTokens : [];
          parsed.emailVerificationTokens = Array.isArray(parsed.emailVerificationTokens) ? parsed.emailVerificationTokens : [];
          return parsed;
        }
      }
    } catch (err) {
      console.error('Failed to load local dev store file, initializing fresh dev state:', err);
    }
    const seed = createSeedState();
    this.persist(seed);
    return seed;
  }

  private persist(nextState: StoreState): void {
    if (getPersistenceMode() !== 'local_dev_store') {
      return;
    }
    try {
      const targetDir = path.dirname(DATA_FILE);
      fs.mkdirSync(targetDir, { recursive: true });
      const tmp = `${DATA_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(nextState, null, 2), 'utf8');
      fs.renameSync(tmp, DATA_FILE);
    } catch (err) {
      console.error('Failed to persist local dev store:', err);
    }
  }

  public getState(): StoreState {
    return this.ensureState();
  }

  public save(): void {
    if (this.state && getPersistenceMode() === 'local_dev_store') {
      this.persist(this.state);
    }
  }

  public addAudit(entry: Omit<AuditLogRecord, 'id' | 'timestamp'>): void {
    const state = this.ensureState();
    state.auditLogs.unshift({
      ...entry,
      id: `aud_${crypto.randomUUID().slice(0, 8)}`,
      timestamp: new Date().toISOString(),
    });
    if (state.auditLogs.length > 500) {
      state.auditLogs = state.auditLogs.slice(0, 500);
    }
    this.save();
  }

  public toPublicUser(user: StoredUser): PublicUserProfile {
    const { passwordHash: _ignored, ...pub } = user;
    return pub;
  }

  public hasAdminClaimed(): boolean {
    const state = this.ensureState();
    return state.adminClaimed || state.users.some((u) => u.role === 'super_admin');
  }

  public tryAcquireLocalBootstrapLock(): boolean {
    if (this.localBootstrapLock || this.hasAdminClaimed()) {
      return false;
    }
    this.localBootstrapLock = true;
    return true;
  }

  public releaseLocalBootstrapLock(): void {
    this.localBootstrapLock = false;
  }

  public isBootstrapConfigured(): boolean {
    this.ensureState();
    return Boolean(process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim() || this.ephemeralBootstrapToken);
  }

  public verifyBootstrapSecret(supplied: string): { ok: boolean; error?: string } {
    this.ensureState();
    const cleanSupplied = supplied.trim();
    const envPasscode = process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim();
    if (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') {
      if (!envPasscode || envPasscode.length < 12) {
        return {
          ok: false,
          error: 'ADMIN_BOOTSTRAP_PASSCODE (minimum 12 characters) must be configured in production to claim the initial administrator.',
        };
      }
      if (!cleanSupplied || !constantTimeStringEqual(cleanSupplied, envPasscode)) {
        return { ok: false, error: 'Invalid administrator bootstrap passcode.' };
      }
      return { ok: true };
    }

    if (envPasscode) {
      if (!cleanSupplied || !constantTimeStringEqual(cleanSupplied, envPasscode)) {
        return { ok: false, error: 'Invalid administrator bootstrap passcode.' };
      }
      return { ok: true };
    }

    if (!this.ephemeralBootstrapToken) {
      return { ok: false, error: 'Administrator bootstrap token is unavailable.' };
    }
    if (!cleanSupplied || !constantTimeStringEqual(cleanSupplied, this.ephemeralBootstrapToken)) {
      return { ok: false, error: 'Invalid one-time bootstrap token. Check the server console output for the bootstrap token or set ADMIN_BOOTSTRAP_PASSCODE.' };
    }
    return { ok: true };
  }

  public getSafeRole(role: string): UserRole {
    const valid: UserRole[] = [
      'super_admin',
      'operations_admin',
      'warehouse_staff',
      'collection_courier',
      'delivery_driver',
      'customer_support',
      'finance_officer',
      'customer',
    ];
    return valid.includes(role as UserRole) ? (role as UserRole) : 'customer';
  }
}

export const store = new StoreManager();
