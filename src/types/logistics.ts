export const SHIPMENT_STATUSES = [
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
] as const;

export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export type UserRole =
  | 'super_admin'
  | 'operations_admin'
  | 'warehouse_staff'
  | 'collection_courier'
  | 'delivery_driver'
  | 'customer_support'
  | 'finance_officer'
  | 'customer';

export type FacilityType =
  | 'Collection Centre'
  | 'Origin Sorting Hub'
  | 'International Transit Hub'
  | 'Customs Facility'
  | 'Destination Sorting Hub'
  | 'Local Delivery Depot';

export interface FacilityRecord {
  id: string;
  code: string;
  name: string;
  type: FacilityType;
  city: string;
  country: string;
  address: string;
  operatingHours: string;
  active: boolean;
}

export interface FacilityTransferRecord {
  id: string;
  shipmentId: string;
  trackingNumber: string;
  actionType: 'intake' | 'sorting' | 'dispatch' | 'inter_facility_transfer';
  fromFacilityCode: string;
  toFacilityCode: string;
  performedById: string;
  performedByName: string;
  notes: string;
  timestamp: string;
}

export type ServiceMethodId =
  | 'express_air'
  | 'standard_international'
  | 'air_freight'
  | 'sea_freight'
  | 'commercial_cargo';

export type PackageCategory =
  | 'Documents & Parcels'
  | 'E-commerce Retail Goods'
  | 'Industrial Machinery & Parts'
  | 'Electronics (Non-Hazmat)'
  | 'Apparel & Textiles'
  | 'Medical & Laboratory Supplies'
  | 'Commercial Bulk Pallets'
  | 'Restricted / Hazmat Review';

export type DocumentKind =
  | 'commercial_invoice'
  | 'pro_forma_invoice'
  | 'packing_list'
  | 'customs_declaration'
  | 'air_waybill'
  | 'bill_of_lading'
  | 'proof_of_delivery'
  | 'shipping_label'
  | 'payment_receipt';

export interface CountryInfo {
  code: string;
  name: string;
  region: 'Europe' | 'North America';
  zone: 'EU_CORE' | 'EU_NON_EU' | 'NA_CORE';
  customsRequired: boolean;
  primaryHub: string;
  currency: string;
}

export interface ServiceRateConfig {
  id: ServiceMethodId;
  name: string;
  category: string;
  description: string;
  baseFeeUsd: number;
  perKgUsd: number;
  dimDivisor: number;
  fuelSurchargePct: number;
  customsBrokerageUsd: number;
  minTransitDays: number;
  maxTransitDays: number;
  maxWeightKg: number;
  active: boolean;
}

export interface ZoneMultiplierConfig {
  id: string;
  originRegion: string;
  destinationRegion: string;
  corridorName: string;
  multiplier: number;
  transitAdjustmentDays: number;
  active: boolean;
}

export interface ComplianceRule {
  id: string;
  restrictedCountries: string[];
  prohibitedKeywords: string[];
  highValueThresholdUsd: number;
  requireHsCodeAboveUsd: number;
  updatedAt: string;
}

export interface QuoteInput {
  originCountry: string;
  originCity: string;
  destinationCountry: string;
  destinationCity: string;
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  methodId?: ServiceMethodId;
  packageCategory: PackageCategory;
  declaredValueUsd: number;
  isBusinessAccount?: boolean;
  negotiatedDiscountPct?: number;
}

export interface QuoteOption {
  methodId: ServiceMethodId;
  serviceName: string;
  transitEstimate: string;
  minTransitDays: number;
  maxTransitDays: number;
  actualWeightKg: number;
  dimensionalWeightKg: number;
  chargeableWeightKg: number;
  baseFreightUsd: number;
  fuelSurchargeUsd: number;
  customsBrokerageUsd: number;
  insuranceUsd: number;
  businessDiscountUsd: number;
  totalUsd: number;
  corridorName: string;
  isDemoRateEngine: boolean;
  complianceAlerts: string[];
  blocked: boolean;
}

export interface TrackingEvent {
  id: string;
  shipmentId?: string;
  trackingNumber?: string;
  status: ShipmentStatus;
  location: string;
  facilityId?: string;
  facilityCode?: string;
  facilityName?: string;
  scanMethod?: 'Barcode Scan' | 'QR Scan' | 'Camera Scan' | 'System Event' | 'POD Signature' | 'Linehaul Milestone';
  timestamp: string;
  notes: string;
  handler: string;
  staffId?: string;
  operatorRole?: UserRole | 'system';
  failedDeliveryReason?: string;
  exception?: boolean;
}

export interface DriverGpsSnapshot {
  lat: number;
  lng: number;
  accuracyMeters: number;
  recordedAt: string;
  driverId: string;
  driverName: string;
  consentGranted: boolean;
}

export interface DeliveryPreferences {
  signatureRequired: boolean;
  safeDropAllowed: boolean;
  preferredWindow: string;
  deliveryInstructions: string;
}

export interface ShipmentRecord {
  id: string;
  trackingNumber: string;
  barcodePayload: string;
  customerId: string;
  customerEmail: string;
  senderName: string;
  senderCompany?: string;
  senderCity: string;
  senderCountry: string;
  senderAddress: string;
  senderPhone: string;
  recipientName: string;
  recipientCompany?: string;
  recipientCity: string;
  recipientCountry: string;
  recipientAddress: string;
  recipientPhone: string;
  originFacilityCode: string;
  destinationFacilityCode: string;
  currentFacilityCode?: string;
  assignedDriverId?: string;
  assignedDriverName?: string;
  serviceMethod: ServiceMethodId;
  serviceName: string;
  packageCategory: PackageCategory;
  description: string;
  hsCode: string;
  quantity: number;
  actualWeightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  dimensionalWeightKg: number;
  chargeableWeightKg: number;
  declaredValueUsd: number;
  totalCostUsd: number;
  incoterms: 'DAP' | 'DDP' | 'EXW' | 'FOB' | 'CIF';
  status: ShipmentStatus;
  exceptionMessage?: string;
  failedDeliveryReason?: string;
  currentLocation: string;
  estimatedDelivery: string;
  createdAt: string;
  updatedAt: string;
  events: TrackingEvent[];
  invoiceId: string;
  deliveryPreferences?: DeliveryPreferences;
  carrierIntegrationMode: 'NINECARGO Courier Network';
  isDemoShipment?: boolean;
  dataSource?: 'supabase_postgresql' | 'local_demo_store';
  driverGps?: DriverGpsSnapshot;
  proofOfDelivery?: {
    signedBy: string;
    deliveredAt: string;
    facilityRef: string;
    signatureDataUrl?: string;
    photoStoragePath?: string;
    photoPreviewUrl?: string;
  };
}

export interface InvoiceRecord {
  id: string;
  invoiceNumber: string;
  shipmentId: string;
  trackingNumber: string;
  customerId: string;
  customerName: string;
  customerEmail: string;
  amountUsd: number;
  breakdown: {
    baseFreightUsd: number;
    fuelSurchargeUsd: number;
    customsBrokerageUsd: number;
    insuranceUsd: number;
    discountUsd: number;
  };
  status: 'unpaid' | 'paid' | 'void';
  paymentMode: string;
  issuedAt: string;
  paidAt?: string;
}

export interface PickupRequestRecord {
  id: string;
  pickupCode: string;
  customerId: string;
  shipmentId?: string;
  trackingNumber?: string;
  companyOrName: string;
  address: string;
  city: string;
  country: string;
  pickupDate: string;
  timeWindow: string;
  packageCount: number;
  totalWeightKg: number;
  assignedCourierName?: string;
  status: 'scheduled' | 'assigned' | 'collected' | 'completed' | 'cancelled';
  createdAt: string;
}

export interface SavedAddressRecord {
  id: string;
  customerId: string;
  label: string;
  kind: 'origin' | 'recipient';
  contactName: string;
  company?: string;
  street: string;
  city: string;
  postalCode: string;
  country: string;
  phone: string;
  email: string;
  isDefault: boolean;
}

export interface SupportTicketRecord {
  id: string;
  ticketCode: string;
  customerId: string;
  customerEmail: string;
  type: 'support' | 'claim' | 'customs_inquiry';
  trackingNumber?: string;
  subject: string;
  message: string;
  priority: 'normal' | 'high' | 'urgent';
  status: 'open' | 'in_review' | 'resolved';
  createdAt: string;
  responses: Array<{
    id: string;
    authorName: string;
    authorRole: UserRole;
    message: string;
    timestamp: string;
  }>;
}

export interface NotificationRecord {
  id: string;
  userId: string;
  channel: 'in_app' | 'email' | 'sms';
  title: string;
  body: string;
  trackingNumber?: string;
  read: boolean;
  createdAt: string;
}

export interface AuditLogRecord {
  id: string;
  actorId: string;
  actorEmail: string;
  actorRole: UserRole | 'anonymous' | 'system';
  action: string;
  target: string;
  details: string;
  ip: string;
  timestamp: string;
}

export interface PublicUserProfile {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  accountType: 'individual' | 'business';
  companyName?: string;
  phone?: string;
  country?: string;
  assignedFacilityCode?: string;
  negotiatedDiscountPct: number;
  notificationPrefs: {
    email: boolean;
    sms: boolean;
    inApp: boolean;
  };
  deliveryPreferences?: DeliveryPreferences;
  apiReadyKeyPrefix?: string;
  createdAt: string;
}

export interface IntegrationStatus {
  id: string;
  name: string;
  category:
    | 'Database, Auth & Storage'
    | 'Linehaul Transport'
    | 'Payment Gateway'
    | 'Mapping & Geocoding'
    | 'Messaging';
  configured: boolean;
  mode: 'Not Configured (Integration Ready)' | 'Live Connected';
  requiredEnvVars: string[];
  capabilities: string[];
}
