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

export const EXTENDED_LIFECYCLE_STATUSES = [
  'Order Created',
  'Payment Confirmed',
  'Pickup Scheduled',
  'Courier Assigned',
  'Pickup Completed',
  'Arrived at Origin Facility',
  'Processing at Origin Facility',
  'Export Customs Cleared',
  'Departed Origin Facility',
  'Import Customs Cleared',
  'Arrived at Destination Facility',
  'Processing at Destination Facility',
  'Pickup Failed',
  'Customs Hold',
  'Shipment Delayed',
  'Shipment Damaged',
  'Shipment Lost',
  'Return to Sender',
  'Cancelled',
] as const;

export const ALL_SHIPMENT_STATUSES = [
  ...SHIPMENT_STATUSES,
  ...EXTENDED_LIFECYCLE_STATUSES,
] as const;

export type ShipmentStatus = (typeof ALL_SHIPMENT_STATUSES)[number];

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

export interface CargoManifestRecord {
  id: string;
  manifestCode: string;
  transportMode: 'air_cargo' | 'ocean_freight' | 'road_linehaul';
  carrierPartner: string;
  vesselOrFlightRef: string;
  originFacilityCode: string;
  destinationFacilityCode: string;
  departureAt: string;
  estimatedArrivalAt: string;
  trackingNumbers: string[];
  status: 'staged' | 'departed' | 'arrived' | 'cleared';
  createdById: string;
  createdByName: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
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
  currency?: 'USD' | 'EUR' | 'GBP' | 'CAD';
  isBusinessAccount?: boolean;
  negotiatedDiscountPct?: number;
}

export interface QuoteOption {
  quoteId?: string;
  quoteExpiresAt?: string;
  methodId: ServiceMethodId;
  serviceName: string;
  transitEstimate: string;
  minTransitDays: number;
  maxTransitDays: number;
  actualWeightKg: number;
  dimensionalWeightKg: number;
  chargeableWeightKg: number;
  currency: 'USD' | 'EUR' | 'GBP' | 'CAD';
  baseFreightUsd: number;
  fuelSurchargeUsd: number;
  handlingFeeUsd: number;
  customsBrokerageUsd: number;
  insuranceUsd: number;
  taxesUsd: number;
  businessDiscountUsd: number;
  totalUsd: number;
  corridorName: string;
  rateSource: 'ninecargo_tariff_table';
  isEstimated: boolean;
  isDemoRateEngine?: boolean;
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
  scanMethod?:
    | 'Barcode Scan'
    | 'QR Scan'
    | 'Camera Scan'
    | 'System Event'
    | 'POD Signature'
    | 'Linehaul Milestone'
    | 'Manual Ops Update';
  timestamp: string;
  notes: string;
  internalNotes?: string;
  publicVisible?: boolean;
  handler: string;
  staffId?: string;
  operatorRole?: UserRole | 'system';
  failedDeliveryReason?: string;
  exception?: boolean;
}

export interface ManualTrackingUpdatePayload {
  trackingNumber: string;
  status: ShipmentStatus;
  currentLocation: string;
  estimatedArrivalDate?: string;
  estimatedArrivalTime?: string;
  estimatedDelivery?: string;
  publicNote: string;
  internalNote?: string;
  publicVisible: boolean;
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
  orderReference?: string;
  trackingNumber: string;
  barcodePayload: string;
  customerId: string;
  customerEmail: string;
  senderName: string;
  senderCompany?: string;
  senderEmail?: string;
  senderPostalCode?: string;
  senderCity: string;
  senderCountry: string;
  senderAddress: string;
  senderPhone: string;
  recipientName: string;
  recipientCompany?: string;
  recipientEmail?: string;
  recipientPostalCode?: string;
  recipientCity: string;
  recipientCountry: string;
  recipientAddress: string;
  recipientPhone: string;
  originFacilityCode: string;
  destinationFacilityCode: string;
  currentFacilityCode?: string;
  assignedDriverId?: string;
  assignedDriverName?: string;
  collectionMethod?: 'pickup' | 'dropoff';
  deliveryMethod?: 'door' | 'depot_pickup';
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
  currency?: string;
  taxesUsd?: number;
  handlingFeeUsd?: number;
  totalCostUsd: number;
  incoterms: 'DAP' | 'DDP' | 'EXW' | 'FOB' | 'CIF';
  status: ShipmentStatus;
  paymentStatus?: 'unpaid' | 'pending' | 'paid' | 'failed' | 'refunded';
  exceptionMessage?: string;
  failedDeliveryReason?: string;
  currentLocation: string;
  estimatedDelivery: string;
  quoteId?: string;
  idempotencyKey?: string;
  termsAcceptedAt?: string;
  prohibitedGoodsConfirmed?: boolean;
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
  currency?: string;
  breakdown: {
    baseFreightUsd: number;
    fuelSurchargeUsd: number;
    handlingFeeUsd?: number;
    customsBrokerageUsd: number;
    insuranceUsd: number;
    taxesUsd?: number;
    discountUsd: number;
  };
  status: 'unpaid' | 'pending' | 'paid' | 'failed' | 'refunded' | 'void';
  paymentMode: string;
  checkoutSessionId?: string;
  paymentId?: string;
  issuedAt: string;
  paidAt?: string;
}

export interface PaymentRecord {
  id: string;
  invoiceId: string;
  shipmentId: string;
  customerId: string;
  provider: 'stripe' | 'adyen' | 'mollie' | 'wire' | 'net30';
  providerPaymentId?: string;
  checkoutSessionId?: string;
  amountUsd: number;
  currency: string;
  status: 'pending' | 'succeeded' | 'failed' | 'refunded' | 'cancelled';
  idempotencyKey?: string;
  failureReason?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
  paidAt?: string;
}

export interface PaymentWebhookEventRecord {
  eventId: string;
  provider: string;
  eventType: string;
  status: 'processed' | 'ignored' | 'failed';
  processedAt: string;
}

export interface PaymentAuditLogRecord {
  id: string;
  paymentId?: string;
  invoiceId: string;
  action: string;
  provider: string;
  amountUsd: number;
  currency: string;
  details: string;
  timestamp: string;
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
  assignedCourierId?: string;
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

export interface NotificationLogRecord {
  id: string;
  userId?: string;
  recipient: string;
  channel: 'email' | 'sms';
  provider: string;
  subject?: string;
  status: 'sent' | 'failed' | 'not_configured';
  attempts: number;
  errorMessage?: string;
  trackingNumber?: string;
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
  emailVerified?: boolean;
  passwordChangeRequired?: boolean;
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
