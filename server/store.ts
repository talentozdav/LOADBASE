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
import { ALL_SHIPMENT_STATUSES, SHIPMENT_STATUSES } from '../src/types/logistics.ts';
import {
  constantTimeStringEqual,
  generateOpaqueToken,
  hashPassword,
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
  const demoCustomerId = 'usr_demo_customer';
  const demoBusinessId = 'usr_demo_business';
  const now = new Date();
  const isoAgo = (hours: number) => new Date(now.getTime() - hours * 3600_000).toISOString();
  const isoAhead = (days: number) => new Date(now.getTime() + days * 86400_000).toISOString();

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

  const shipments: ShipmentRecord[] = [
    {
      id: 'shp_101',
      trackingNumber: 'LBZ-EUUS-849201',
      barcodePayload: 'LBZ|EUUS|849201|FRA-HUB-01|JFK-IDC-02|EXP',
      customerId: demoBusinessId,
      customerEmail: 'logistics@kestrel-optics.de',
      senderName: 'Henrik Lindqvist',
      senderCompany: 'Kestrel Precision Optics GmbH',
      senderCity: 'Frankfurt',
      senderCountry: 'DE',
      senderAddress: 'CargoCity Süd, Gebäude 558',
      senderPhone: '+49 69 5550 1820',
      recipientName: 'Claire Bennett',
      recipientCompany: 'Hudson Optical Supply Inc.',
      recipientCity: 'New York',
      recipientCountry: 'US',
      recipientAddress: '450 Lexington Ave, Suite 1400',
      recipientPhone: '+1 212 555 0194',
      originFacilityCode: 'FRA-HUB-01',
      destinationFacilityCode: 'JFK-IDC-02',
      currentFacilityCode: 'JFK-IDC-02',
      serviceMethod: 'express_air',
      serviceName: 'International Express Air',
      packageCategory: 'Industrial Machinery & Parts',
      description: 'Optical Calibration Assemblies (2 Parcels)',
      hsCode: '9031.49.90',
      quantity: 2,
      actualWeightKg: 34.5,
      lengthCm: 65,
      widthCm: 48,
      heightCm: 42,
      dimensionalWeightKg: 26.21,
      chargeableWeightKg: 34.5,
      declaredValueUsd: 6400,
      totalCostUsd: 531.65,
      incoterms: 'DDP',
      status: 'Import customs processing',
      currentLocation: 'New York JFK Destination Sorting Hub (New York, US)',
      estimatedDelivery: isoAhead(1),
      createdAt: isoAgo(52),
      updatedAt: isoAgo(2),
      invoiceId: 'inv_101',
      deliveryPreferences: {
        signatureRequired: true,
        safeDropAllowed: false,
        preferredWindow: '09:00 – 12:00 Local',
        deliveryInstructions: 'Deliver to Suite 1400 receiving desk.',
      },
      carrierIntegrationMode: 'NINECARGO Courier Network',
      isDemoShipment: true,
      events: [
        { id: 'ev_1', status: 'Shipment booking', location: 'Frankfurt, DE', facilityCode: 'FRA-HUB-01', scanMethod: 'System Event', timestamp: isoAgo(52), notes: 'Electronic waybill & HS 9031.49.90 pre-clearance created.', handler: 'Customer Portal' },
        { id: 'ev_2', status: 'Collection scheduled', location: 'Frankfurt, DE', facilityCode: 'FRA-HUB-01', scanMethod: 'System Event', timestamp: isoAgo(50), notes: 'Collection route assigned to DE Courier Van 14.', handler: 'Dispatch Engine' },
        { id: 'ev_3', status: 'Collected by NineCargo', location: 'Frankfurt, DE', facilityCode: 'FRA-HUB-01', scanMethod: 'Barcode Scan', timestamp: isoAgo(47), notes: '2 sealed parcels scanned at shipper dock by NineCargo courier.', handler: 'Courier M. Weber', operatorRole: 'collection_courier' },
        { id: 'ev_4', status: 'Received at origin facility', location: 'Frankfurt CargoCity Origin Sorting Hub (Frankfurt, DE)', facilityCode: 'FRA-HUB-01', scanMethod: 'Barcode Scan', timestamp: isoAgo(44), notes: 'Automated induction scan verified: 34.5 kg.', handler: 'Warehouse Sort FRA-04', operatorRole: 'warehouse_staff' },
        { id: 'ev_5', status: 'Sorted and processed', location: 'Frankfurt CargoCity Origin Sorting Hub (Frankfurt, DE)', facilityCode: 'FRA-HUB-01', scanMethod: 'Barcode Scan', timestamp: isoAgo(43), notes: 'Sorted onto North Atlantic Air ULD cage JFK-02.', handler: 'Warehouse Sort FRA-04', operatorRole: 'warehouse_staff' },
        { id: 'ev_6', status: 'Export customs processing', location: 'Frankfurt CargoCity Origin Sorting Hub (Frankfurt, DE)', facilityCode: 'FRA-HUB-01', scanMethod: 'Barcode Scan', timestamp: isoAgo(41), notes: 'EU AES export declaration MRN released.', handler: 'Warehouse Export Desk', operatorRole: 'warehouse_staff' },
        { id: 'ev_7', status: 'Departed origin country', location: 'Frankfurt Airport Airside Gateway (Frankfurt, DE)', facilityCode: 'FRA-HUB-01', scanMethod: 'Linehaul Milestone', timestamp: isoAgo(38), notes: 'ULD loaded onto commercial cargo flight LH-8160.', handler: 'Air Linehaul Ops' },
        { id: 'ev_8', status: 'International transit', location: 'North Atlantic Air Corridor (FRA → JFK)', facilityCode: 'FRA-HUB-01', scanMethod: 'Linehaul Milestone', timestamp: isoAgo(34), notes: 'In commercial transatlantic flight transit to New York JFK.', handler: 'Air Linehaul Ops' },
        { id: 'ev_9', status: 'Arrived in destination country', location: 'New York JFK Gateway (New York, US)', facilityCode: 'JFK-IDC-02', scanMethod: 'Linehaul Milestone', timestamp: isoAgo(20), notes: 'Aircraft landed at JFK; ULD transferred to NineCargo customs bond.', handler: 'JFK Ramp Ops' },
        { id: 'ev_10', status: 'Import customs processing', location: 'New York JFK Destination Sorting Hub (New York, US)', facilityCode: 'JFK-IDC-02', scanMethod: 'QR Scan', timestamp: isoAgo(2), notes: 'US CBP formal entry under final NineCargo brokerage release.', handler: 'Customs Brokerage', operatorRole: 'warehouse_staff' },
      ],
    },
    {
      id: 'shp_102',
      trackingNumber: 'LBZ-USEU-731044',
      barcodePayload: 'LBZ|USEU|731044|EWR-DEP-04|AMS-IDC-01|STD',
      customerId: demoCustomerId,
      customerEmail: 'elena.vance@demo.ninecargo.com',
      senderName: 'Marcus Sterling',
      senderCompany: 'Boston BioDiagnostics',
      senderCity: 'Boston',
      senderCountry: 'US',
      senderAddress: '280 Congress Street, Floor 4',
      senderPhone: '+1 617 555 0147',
      recipientName: 'Elena Vance',
      recipientCompany: 'Vance Clinical Europe B.V.',
      recipientCity: 'Amsterdam',
      recipientCountry: 'NL',
      recipientAddress: 'Zuidas Tower B, Gustav Mahlerlaan 12',
      recipientPhone: '+31 20 555 0188',
      originFacilityCode: 'EWR-DEP-04',
      destinationFacilityCode: 'AMS-IDC-01',
      currentFacilityCode: 'AMS-IDC-01',
      assignedDriverName: 'J. van Dijk (Van AMS-09)',
      serviceMethod: 'standard_international',
      serviceName: 'Standard International Courier',
      packageCategory: 'Medical & Laboratory Supplies',
      description: 'Non-hazardous Diagnostic Test Kits',
      hsCode: '3822.19.00',
      quantity: 4,
      actualWeightKg: 14.0,
      lengthCm: 45,
      widthCm: 38,
      heightCm: 35,
      dimensionalWeightKg: 11.97,
      chargeableWeightKg: 14.0,
      declaredValueUsd: 1850,
      totalCostUsd: 194.2,
      incoterms: 'DAP',
      status: 'Out for delivery',
      currentLocation: 'Amsterdam Schiphol International Transit Hub (Amsterdam, NL) · Route AMS-09',
      estimatedDelivery: isoAhead(0),
      createdAt: isoAgo(96),
      updatedAt: isoAgo(1),
      invoiceId: 'inv_102',
      deliveryPreferences: {
        signatureRequired: true,
        safeDropAllowed: false,
        preferredWindow: '09:00 – 13:00 Local',
        deliveryInstructions: 'Call reception upon arrival at Zuidas Tower B.',
      },
      carrierIntegrationMode: 'NINECARGO Courier Network',
      isDemoShipment: true,
      events: [
        { id: 'ev_21', status: 'Shipment booking', location: 'Boston, US', facilityCode: 'EWR-DEP-04', scanMethod: 'System Event', timestamp: isoAgo(96), notes: 'Label & Commercial Invoice generated.', handler: 'Customer Portal' },
        { id: 'ev_22', status: 'Collected by NineCargo', location: 'Boston, US', facilityCode: 'EWR-DEP-04', scanMethod: 'Barcode Scan', timestamp: isoAgo(90), notes: 'Collected from Boston BioDiagnostics dock by NineCargo.', handler: 'Courier R. Diaz', operatorRole: 'collection_courier' },
        { id: 'ev_23', status: 'Received at origin facility', location: 'Newark Metro Local Delivery Depot (Newark, US)', facilityCode: 'EWR-DEP-04', scanMethod: 'Barcode Scan', timestamp: isoAgo(84), notes: 'Inducted at Newark depot.', handler: 'EWR Sort Team', operatorRole: 'warehouse_staff' },
        { id: 'ev_24', status: 'Sorted and processed', location: 'Newark Metro Local Delivery Depot (Newark, US)', facilityCode: 'EWR-DEP-04', scanMethod: 'Barcode Scan', timestamp: isoAgo(80), notes: 'Sorted onto EU North outbound cage.', handler: 'EWR Sort Team', operatorRole: 'warehouse_staff' },
        { id: 'ev_25', status: 'Departed origin country', location: 'Newark Airside Linehaul (Newark, US)', facilityCode: 'EWR-DEP-04', scanMethod: 'Linehaul Milestone', timestamp: isoAgo(72), notes: 'Departed Newark for Amsterdam Schiphol.', handler: 'Air Linehaul Ops' },
        { id: 'ev_26', status: 'International transit', location: 'Transatlantic Air Corridor (EWR → AMS)', facilityCode: 'EWR-DEP-04', scanMethod: 'Linehaul Milestone', timestamp: isoAgo(64), notes: 'In flight over North Atlantic.', handler: 'Air Linehaul Ops' },
        { id: 'ev_27', status: 'Arrived in destination country', location: 'Amsterdam Schiphol International Transit Hub (Amsterdam, NL)', facilityCode: 'AMS-IDC-01', scanMethod: 'Linehaul Milestone', timestamp: isoAgo(34), notes: 'Arrived at Amsterdam Schiphol.', handler: 'AMS Ramp Ops' },
        { id: 'ev_28', status: 'Import customs processing', location: 'Amsterdam Schiphol International Transit Hub (Amsterdam, NL)', facilityCode: 'AMS-IDC-01', scanMethod: 'Barcode Scan', timestamp: isoAgo(18), notes: 'Dutch Customs cleared.', handler: 'NL Customs Desk', operatorRole: 'warehouse_staff' },
        { id: 'ev_29', status: 'Received at destination facility', location: 'Amsterdam Schiphol International Transit Hub (Amsterdam, NL)', facilityCode: 'AMS-IDC-01', scanMethod: 'Barcode Scan', timestamp: isoAgo(5), notes: 'Staged for Amsterdam South final-mile route.', handler: 'AMS Dispatch', operatorRole: 'warehouse_staff' },
        { id: 'ev_30', status: 'Assigned to delivery driver', location: 'Amsterdam Schiphol International Transit Hub (Amsterdam, NL)', facilityCode: 'AMS-IDC-01', scanMethod: 'System Event', timestamp: isoAgo(3), notes: 'Assigned to driver J. van Dijk (Van AMS-09).', handler: 'Depot Supervisor', operatorRole: 'operations_admin' },
        { id: 'ev_31', status: 'Out for delivery', location: 'Amsterdam Zuidas Route AMS-09', facilityCode: 'AMS-IDC-01', scanMethod: 'QR Scan', timestamp: isoAgo(1), notes: 'Parcel loaded onto electric courier van for morning delivery.', handler: 'Driver J. van Dijk', operatorRole: 'delivery_driver' },
      ],
    },
    {
      id: 'shp_103',
      trackingNumber: 'LBZ-EUCA-519820',
      barcodePayload: 'LBZ|EUCA|519820|CDG-COL-01|YYZ-HUB-01|SEA',
      customerId: demoBusinessId,
      customerEmail: 'logistics@kestrel-optics.de',
      senderName: 'Sophie Laurent',
      senderCompany: 'Atelier Laurent Retail',
      senderCity: 'Paris',
      senderCountry: 'FR',
      senderAddress: 'Zone Cargo 4, Rue du Pavé',
      senderPhone: '+33 4 72 55 01 90',
      recipientName: 'David Chen',
      recipientCompany: 'NorthShore Apparel Group',
      recipientCity: 'Toronto',
      recipientCountry: 'CA',
      recipientAddress: '215 Spadina Ave, Unit 300',
      recipientPhone: '+1 416 555 0172',
      originFacilityCode: 'CDG-COL-01',
      destinationFacilityCode: 'YYZ-HUB-01',
      currentFacilityCode: 'RTM-DEP-03',
      serviceMethod: 'sea_freight',
      serviceName: 'Ocean Container Freight (LCL/FCL)',
      packageCategory: 'Apparel & Textiles',
      description: 'Seasonal Wool & Knitwear Garments (3 Pallets)',
      hsCode: '6110.11.00',
      quantity: 3,
      actualWeightKg: 420,
      lengthCm: 120,
      widthCm: 100,
      heightCm: 140,
      dimensionalWeightKg: 1680,
      chargeableWeightKg: 1680,
      declaredValueUsd: 18200,
      totalCostUsd: 2684.5,
      incoterms: 'CIF',
      status: 'International transit',
      currentLocation: 'North Atlantic Maritime Corridor (Rotterdam → Canada)',
      estimatedDelivery: isoAhead(9),
      createdAt: isoAgo(220),
      updatedAt: isoAgo(8),
      invoiceId: 'inv_103',
      carrierIntegrationMode: 'NINECARGO Courier Network',
      isDemoShipment: true,
      events: [
        { id: 'ev_41', status: 'Shipment booking', location: 'Paris, FR', facilityCode: 'CDG-COL-01', scanMethod: 'System Event', timestamp: isoAgo(220), notes: 'Bill of Lading & EUR.1 origin certificate issued.', handler: 'Customer Portal' },
        { id: 'ev_42', status: 'Received at origin facility', location: 'Rotterdam Europort Local Delivery Depot (Rotterdam, NL)', facilityCode: 'RTM-DEP-03', scanMethod: 'Barcode Scan', timestamp: isoAgo(180), notes: 'Consolidated into container LBZU-882410.', handler: 'Rotterdam CFS', operatorRole: 'warehouse_staff' },
        { id: 'ev_43', status: 'Export customs processing', location: 'Rotterdam Europort Local Delivery Depot (Rotterdam, NL)', facilityCode: 'RTM-DEP-03', scanMethod: 'Barcode Scan', timestamp: isoAgo(160), notes: 'Export customs cleared for vessel loading.', handler: 'Port Customs', operatorRole: 'warehouse_staff' },
        { id: 'ev_44', status: 'Departed origin country', location: 'Port of Rotterdam Deep-Sea Terminal', facilityCode: 'RTM-DEP-03', scanMethod: 'Linehaul Milestone', timestamp: isoAgo(140), notes: 'Vessel departed Rotterdam bound for Montreal Gateway.', handler: 'Marine Linehaul Ops' },
        { id: 'ev_45', status: 'International transit', location: 'North Atlantic Maritime Corridor', facilityCode: 'RTM-DEP-03', scanMethod: 'Linehaul Milestone', timestamp: isoAgo(8), notes: 'En route to Canadian port for rail transfer to YYZ-HUB-01.', handler: 'Marine Ops' },
      ],
    },
    {
      id: 'shp_104',
      trackingNumber: 'LBZ-GBUS-304912',
      barcodePayload: 'LBZ|GBUS|304912|LHR-CUST-01|ORD-DEP-05|AIR',
      customerId: demoCustomerId,
      customerEmail: 'elena.vance@demo.ninecargo.com',
      senderName: 'Oliver Wright',
      senderCompany: 'Thames Industrial Components',
      senderCity: 'London',
      senderCountry: 'GB',
      senderAddress: '44 Canary Wharf Logistics Park',
      senderPhone: '+44 20 7946 0192',
      recipientName: 'Rachel Callahan',
      recipientCompany: 'Midwest Automation & Controls LLC',
      recipientCity: 'Chicago',
      recipientCountry: 'US',
      recipientAddress: '320 N Sangamon St, Suite 600',
      recipientPhone: '+1 312 555 0198',
      originFacilityCode: 'LHR-CUST-01',
      destinationFacilityCode: 'ORD-DEP-05',
      currentFacilityCode: 'ORD-DEP-05',
      assignedDriverName: 'M. Kowalski (Route ORD-12)',
      serviceMethod: 'air_freight',
      serviceName: 'Air Freight Consolidated',
      packageCategory: 'Electronics (Non-Hazmat)',
      description: 'Industrial PLC Control Modules',
      hsCode: '8537.10.91',
      quantity: 6,
      actualWeightKg: 88,
      lengthCm: 80,
      widthCm: 60,
      heightCm: 55,
      dimensionalWeightKg: 44,
      chargeableWeightKg: 88,
      declaredValueUsd: 9200,
      totalCostUsd: 985.4,
      incoterms: 'DAP',
      status: 'Delivered',
      currentLocation: 'Chicago, US (Delivered)',
      estimatedDelivery: isoAgo(14),
      createdAt: isoAgo(168),
      updatedAt: isoAgo(14),
      invoiceId: 'inv_104',
      deliveryPreferences: {
        signatureRequired: true,
        safeDropAllowed: false,
        preferredWindow: '08:00 – 12:00 Local',
        deliveryInstructions: 'Deliver to West Loop loading bay.',
      },
      carrierIntegrationMode: 'NINECARGO Courier Network',
      isDemoShipment: true,
      proofOfDelivery: {
        signedBy: 'R. Callahan (Receiving Supervisor)',
        deliveredAt: isoAgo(14),
        facilityRef: 'ORD-POD-88412',
      },
      events: [
        { id: 'ev_51', status: 'Shipment booking', location: 'London, GB', facilityCode: 'LHR-CUST-01', scanMethod: 'System Event', timestamp: isoAgo(168), notes: 'Air Waybill logged.', handler: 'Customer Portal' },
        { id: 'ev_52', status: 'Export customs processing', location: 'London Heathrow Customs Facility (London, GB)', facilityCode: 'LHR-CUST-01', scanMethod: 'Barcode Scan', timestamp: isoAgo(124), notes: 'UK export clearance complete.', handler: 'LHR Staff', operatorRole: 'warehouse_staff' },
        { id: 'ev_53', status: 'Received at destination facility', location: "Chicago O'Hare Local Delivery Depot (Chicago, US)", facilityCode: 'ORD-DEP-05', scanMethod: 'Barcode Scan', timestamp: isoAgo(42), notes: 'Received and sorted at Chicago O\'Hare depot.', handler: 'ORD Inbound', operatorRole: 'warehouse_staff' },
        { id: 'ev_54', status: 'Assigned to delivery driver', location: "Chicago O'Hare Local Delivery Depot (Chicago, US)", facilityCode: 'ORD-DEP-05', scanMethod: 'System Event', timestamp: isoAgo(20), notes: 'Assigned to driver M. Kowalski (Route ORD-12).', handler: 'ORD Dispatch', operatorRole: 'operations_admin' },
        { id: 'ev_55', status: 'Out for delivery', location: 'Chicago West Loop Route ORD-12', facilityCode: 'ORD-DEP-05', scanMethod: 'QR Scan', timestamp: isoAgo(18), notes: 'Out for final-mile delivery.', handler: 'Driver M. Kowalski', operatorRole: 'delivery_driver' },
        { id: 'ev_56', status: 'Delivered', location: '320 N Sangamon St, Chicago, US', facilityCode: 'ORD-DEP-05', scanMethod: 'POD Signature', timestamp: isoAgo(14), notes: 'Signed by R. Callahan. Proof of delivery archived.', handler: 'Driver M. Kowalski', operatorRole: 'delivery_driver' },
      ],
    },
  ];

  const facilityTransfers: FacilityTransferRecord[] = [
    {
      id: 'tr_101',
      shipmentId: 'shp_101',
      trackingNumber: 'LBZ-EUUS-849201',
      actionType: 'dispatch',
      fromFacilityCode: 'FRA-HUB-01',
      toFacilityCode: 'JFK-IDC-02',
      performedById: 'system',
      performedByName: 'FRA Export Operations',
      notes: 'Dispatched transatlantic air ULD cage to New York JFK.',
      timestamp: isoAgo(38),
    },
    {
      id: 'tr_102',
      shipmentId: 'shp_103',
      trackingNumber: 'LBZ-EUCA-519820',
      actionType: 'inter_facility_transfer',
      fromFacilityCode: 'CDG-COL-01',
      toFacilityCode: 'RTM-DEP-03',
      performedById: 'system',
      performedByName: 'Paris Linehaul Team',
      notes: 'Linehaul transfer from Paris collection hub to Rotterdam ocean consolidation bay.',
      timestamp: isoAgo(190),
    },
  ];

  const invoices: InvoiceRecord[] = [
    {
      id: 'inv_101',
      invoiceNumber: 'INV-2026-1041',
      shipmentId: 'shp_101',
      trackingNumber: 'LBZ-EUUS-849201',
      customerId: demoBusinessId,
      customerName: 'Kestrel Precision Optics GmbH',
      customerEmail: 'logistics@kestrel-optics.de',
      amountUsd: 531.65,
      breakdown: { baseFreightUsd: 438.75, fuelSurchargeUsd: 61.43, customsBrokerageUsd: 28, insuranceUsd: 76.8, discountUsd: 73.33 },
      status: 'paid',
      paymentMode: 'Corporate Net-30 (Demo)',
      issuedAt: isoAgo(52),
      paidAt: isoAgo(51),
    },
    {
      id: 'inv_102',
      invoiceNumber: 'INV-2026-1042',
      shipmentId: 'shp_102',
      trackingNumber: 'LBZ-USEU-731044',
      customerId: demoCustomerId,
      customerName: 'Elena Vance',
      customerEmail: 'elena.vance@demo.ninecargo.com',
      amountUsd: 194.2,
      breakdown: { baseFreightUsd: 129.6, fuelSurchargeUsd: 15.55, customsBrokerageUsd: 22, insuranceUsd: 27.05, discountUsd: 0 },
      status: 'unpaid',
      paymentMode: 'Pending Checkout',
      issuedAt: isoAgo(96),
    },
    {
      id: 'inv_103',
      invoiceNumber: 'INV-2026-1043',
      shipmentId: 'shp_103',
      trackingNumber: 'LBZ-EUCA-519820',
      customerId: demoBusinessId,
      customerName: 'Kestrel Precision Optics GmbH',
      customerEmail: 'logistics@kestrel-optics.de',
      amountUsd: 2684.5,
      breakdown: { baseFreightUsd: 2588, fuelSurchargeUsd: 258.8, customsBrokerageUsd: 95, insuranceUsd: 218.4, discountUsd: 475.7 },
      status: 'paid',
      paymentMode: 'Wire Transfer (Demo)',
      issuedAt: isoAgo(220),
      paidAt: isoAgo(210),
    },
    {
      id: 'inv_104',
      invoiceNumber: 'INV-2026-1044',
      shipmentId: 'shp_104',
      trackingNumber: 'LBZ-GBUS-304912',
      customerId: demoCustomerId,
      customerName: 'Elena Vance',
      customerEmail: 'elena.vance@demo.ninecargo.com',
      amountUsd: 985.4,
      breakdown: { baseFreightUsd: 757.5, fuelSurchargeUsd: 113.63, customsBrokerageUsd: 65, insuranceUsd: 110.4, discountUsd: 61.13 },
      status: 'paid',
      paymentMode: 'Card Checkout (Demo)',
      issuedAt: isoAgo(168),
      paidAt: isoAgo(167),
    },
  ];

  return {
    users: [
      {
        id: demoCustomerId,
        email: 'elena.vance@demo.ninecargo.com',
        passwordHash: hashPassword('NineCargoDemo!2026'),
        fullName: 'Elena Vance',
        role: 'customer',
        accountType: 'individual',
        companyName: 'Vance Clinical Europe B.V.',
        phone: '+31 20 555 0188',
        country: 'NL',
        negotiatedDiscountPct: 0,
        notificationPrefs: { email: true, sms: true, inApp: true },
        deliveryPreferences: {
          signatureRequired: true,
          safeDropAllowed: false,
          preferredWindow: '09:00 – 13:00 Local',
          deliveryInstructions: 'Deliver to Zuidas Tower B reception desk.',
        },
        createdAt: isoAgo(400),
      },
      {
        id: demoBusinessId,
        email: 'logistics@kestrel-optics.de',
        passwordHash: hashPassword('NineCargoBiz!2026'),
        fullName: 'Henrik Lindqvist',
        role: 'customer',
        accountType: 'business',
        companyName: 'Kestrel Precision Optics GmbH',
        phone: '+49 69 5550 1820',
        country: 'DE',
        negotiatedDiscountPct: 14,
        notificationPrefs: { email: true, sms: false, inApp: true },
        deliveryPreferences: {
          signatureRequired: true,
          safeDropAllowed: false,
          preferredWindow: '08:00 – 12:00 Local',
          deliveryInstructions: 'Commercial freight dock B.',
        },
        apiReadyKeyPrefix: 'lbz_live_demo_8821',
        createdAt: isoAgo(720),
      },
    ],
    facilities,
    shipments,
    facilityTransfers,
    cargoManifests: [],
    invoices,
    payments: [],
    paymentWebhookEvents: [],
    paymentAuditLogs: [],
    pickups: [
      {
        id: 'pk_101',
        pickupCode: 'PKP-9021',
        customerId: demoBusinessId,
        shipmentId: 'shp_101',
        trackingNumber: 'LBZ-EUUS-849201',
        companyOrName: 'Kestrel Precision Optics GmbH',
        address: 'CargoCity Süd, Gebäude 558',
        city: 'Frankfurt',
        country: 'DE',
        pickupDate: isoAgo(48).slice(0, 10),
        timeWindow: '09:00 – 12:00 CET',
        packageCount: 2,
        totalWeightKg: 34.5,
        assignedCourierName: 'M. Weber (DE-14)',
        status: 'completed',
        createdAt: isoAgo(52),
      },
      {
        id: 'pk_102',
        pickupCode: 'PKP-9045',
        customerId: demoCustomerId,
        shipmentId: 'shp_102',
        trackingNumber: 'LBZ-USEU-731044',
        companyOrName: 'Boston BioDiagnostics',
        address: '280 Congress Street, Floor 4',
        city: 'Boston',
        country: 'US',
        pickupDate: isoAhead(0).slice(0, 10),
        timeWindow: '13:00 – 17:00 EST',
        packageCount: 4,
        totalWeightKg: 14.0,
        status: 'scheduled',
        createdAt: isoAgo(12),
      },
    ],
    addresses: [
      {
        id: 'adr_101',
        customerId: demoCustomerId,
        label: 'Amsterdam Clinic Lab',
        kind: 'origin',
        contactName: 'Elena Vance',
        company: 'Vance Clinical Europe B.V.',
        street: 'Gustav Mahlerlaan 12',
        city: 'Amsterdam',
        postalCode: '1082 PP',
        country: 'NL',
        phone: '+31 20 555 0188',
        email: 'elena.vance@demo.ninecargo.com',
        isDefault: true,
      },
      {
        id: 'adr_102',
        customerId: demoCustomerId,
        label: 'Chicago Receiving Partner',
        kind: 'recipient',
        contactName: 'Rachel Callahan',
        company: 'Midwest Automation & Controls LLC',
        street: '320 N Sangamon St, Suite 600',
        city: 'Chicago',
        postalCode: '60607',
        country: 'US',
        phone: '+1 312 555 0198',
        email: 'receiving@midwest-automation.com',
        isDefault: false,
      },
    ],
    tickets: [
      {
        id: 'tkt_101',
        ticketCode: 'SUP-4410',
        customerId: demoBusinessId,
        customerEmail: 'logistics@kestrel-optics.de',
        type: 'customs_inquiry',
        trackingNumber: 'LBZ-EUUS-849201',
        subject: 'Confirm CBP HS 9031.49.90 clearance release window',
        message: 'Our New York consignee requested confirmation of DDP customs clearance prior to tomorrow morning dock receiving.',
        priority: 'high',
        status: 'in_review',
        createdAt: isoAgo(6),
        responses: [
          {
            id: 'resp_1',
            authorName: 'NINECARGO Customs Desk',
            authorRole: 'customer_support',
            message: 'CBP entry packet is verified and prioritized for morning release at JFK-IDC-02.',
            timestamp: isoAgo(3),
          },
        ],
      },
    ],
    notifications: [
      {
        id: 'ntf_101',
        userId: demoCustomerId,
        channel: 'in_app',
        title: 'Out for delivery: LBZ-USEU-731044',
        body: 'Driver J. van Dijk (Van AMS-09) is out for morning delivery in Amsterdam.',
        trackingNumber: 'LBZ-USEU-731044',
        read: false,
        createdAt: isoAgo(1),
      },
      {
        id: 'ntf_102',
        userId: demoBusinessId,
        channel: 'email',
        title: 'Import customs processing: LBZ-EUUS-849201',
        body: 'US CBP entry submitted for 2 parcels at JFK-IDC-02.',
        trackingNumber: 'LBZ-EUUS-849201',
        read: false,
        createdAt: isoAgo(2),
      },
    ],
    auditLogs: [
      {
        id: 'aud_101',
        actorId: 'system',
        actorEmail: 'system@ninecargo.com',
        actorRole: 'system',
        action: 'COURIER_NETWORK_INITIALIZED',
        target: '9 Europe & North America Facilities',
        details: 'Initialized independent NINECARGO courier facilities, 15-stage tracking lifecycle, and demo parcels.',
        ip: '127.0.0.1',
        timestamp: isoAgo(52),
      },
    ],
    rateConfigs: defaultRates,
    zoneConfigs: defaultZones,
    complianceRule,
    newsletterSubscribers: [],
    contactInquiries: [],
    notificationLogs: [],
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
