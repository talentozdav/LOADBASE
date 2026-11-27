import crypto from 'node:crypto';
import {
  ALL_SHIPMENT_STATUSES,
  type CargoManifestRecord,
  type DriverGpsSnapshot,
  type FacilityRecord,
  type FacilityTransferRecord,
  type PickupRequestRecord,
  type ShipmentRecord,
  type ShipmentStatus,
  type TrackingEvent,
  type UserRole,
} from '../src/types/logistics.ts';
import { getCountry } from './rateEngine.ts';
import { canTransitionStatus } from './security.ts';
import { getSupabaseAdminClient } from './supabase.ts';
import { store } from './store.ts';

export type TrackingDataSource = 'supabase_postgresql' | 'local_demo_store';

export function generateUnpredictableTrackingNumber(originCode: string, destCode: string): string {
  // 5 random bytes = 10 hex chars (1.09e12 combinations) -> non-guessable CSPRNG tracking token
  const token = crypto.randomBytes(5).toString('hex').toUpperCase();
  return `LBZ-${originCode}${destCode}-${token}`;
}

export function sanitizePublicTrackingRecord(
  shipment: ShipmentRecord,
  dataSource: TrackingDataSource
) {
  const publicGps =
    shipment.driverGps &&
    shipment.driverGps.consentGranted &&
    shipment.status !== 'Delivered'
      ? {
          lat: Number(shipment.driverGps.lat.toFixed(2)),
          lng: Number(shipment.driverGps.lng.toFixed(2)),
          accuracyMeters: shipment.driverGps.accuracyMeters,
          recordedAt: shipment.driverGps.recordedAt,
          driverName: shipment.driverGps.driverName,
          privacyNotice: 'Coarse driver-authorized GPS check-in (cleared automatically upon delivery).',
        }
      : undefined;

  // Strip internal-only operational fields and non-public events from public tracking responses
  const publicEvents: TrackingEvent[] = [...shipment.events]
    .filter((ev) => ev.publicVisible !== false)
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .map(({ internalNotes: _internalOnly, staffId: _staffId, operatorRole: _operatorRole, ...ev }) => ev);

  return {
    id: shipment.id,
    orderReference: shipment.orderReference,
    trackingNumber: shipment.trackingNumber,
    barcodePayload: shipment.barcodePayload,
    serviceName: shipment.serviceName,
    serviceMethod: shipment.serviceMethod,
    status: shipment.status,
    paymentStatus: shipment.paymentStatus,
    exceptionMessage: shipment.exceptionMessage,
    failedDeliveryReason: shipment.failedDeliveryReason,
    currentLocation: shipment.currentLocation,
    currentFacilityCode: shipment.currentFacilityCode,
    originFacilityCode: shipment.originFacilityCode,
    destinationFacilityCode: shipment.destinationFacilityCode,
    assignedDriverName: shipment.assignedDriverName,
    deliveryPreferences: shipment.deliveryPreferences,
    estimatedDelivery: shipment.estimatedDelivery,
    origin: {
      city: shipment.senderCity,
      country: shipment.senderCountry,
      countryName: getCountry(shipment.senderCountry).name,
    },
    destination: {
      city: shipment.recipientCity,
      country: shipment.recipientCountry,
      countryName: getCountry(shipment.recipientCountry).name,
    },
    packageSummary: {
      category: shipment.packageCategory,
      quantity: shipment.quantity,
      actualWeightKg: shipment.actualWeightKg,
      chargeableWeightKg: shipment.chargeableWeightKg,
      dimensionsCm: `${shipment.lengthCm}×${shipment.widthCm}×${shipment.heightCm}`,
      incoterms: shipment.incoterms,
    },
    carrierIntegrationMode: shipment.carrierIntegrationMode,
    isDemoShipment: Boolean(shipment.isDemoShipment),
    dataSource,
    driverGps: publicGps,
    proofOfDelivery: shipment.proofOfDelivery,
    events: publicEvents,
    updatedAt: shipment.updatedAt,
  };
}

export function sanitizeCustomerShipmentRecord(shipment: ShipmentRecord): ShipmentRecord {
  const visibleEvents: TrackingEvent[] = [...shipment.events]
    .filter((ev) => ev.publicVisible !== false)
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .map(({ internalNotes: _internalOnly, staffId: _staffId, operatorRole: _operatorRole, ...ev }) => ev);

  return {
    ...shipment,
    events: visibleEvents,
  };
}

function mapSupabaseShipmentRow(
  row: Record<string, unknown>,
  eventRows: Array<Record<string, unknown>>
): ShipmentRecord {
  const events: TrackingEvent[] = eventRows.map((ev) => ({
    id: String(ev.id),
    shipmentId: String(ev.shipment_id),
    trackingNumber: ev.tracking_number ? String(ev.tracking_number) : String(row.tracking_number),
    status: ev.status as ShipmentStatus,
    location: String(ev.location),
    facilityId: ev.facility_id ? String(ev.facility_id) : undefined,
    facilityCode: ev.facility_code ? String(ev.facility_code) : undefined,
    facilityName: ev.facility_name ? String(ev.facility_name) : undefined,
    scanMethod: (ev.scan_method as TrackingEvent['scanMethod']) || 'Barcode Scan',
    timestamp: String(ev.occurred_at),
    notes: String(ev.notes),
    internalNotes: ev.internal_notes ? String(ev.internal_notes) : undefined,
    publicVisible: ev.public_visible !== undefined ? Boolean(ev.public_visible) : true,
    handler: String(ev.handler),
    staffId: ev.staff_id ? String(ev.staff_id) : undefined,
    operatorRole: (ev.operator_role as TrackingEvent['operatorRole']) || 'warehouse_staff',
    failedDeliveryReason: ev.failed_delivery_reason ? String(ev.failed_delivery_reason) : undefined,
    exception: Boolean(ev.exception),
  }));

  return {
    id: String(row.id),
    orderReference: row.order_reference ? String(row.order_reference) : undefined,
    trackingNumber: String(row.tracking_number),
    barcodePayload: String(row.barcode_payload),
    customerId: String(row.customer_id),
    customerEmail: String(row.customer_email),
    senderName: String(row.sender_name),
    senderCompany: row.sender_company ? String(row.sender_company) : undefined,
    senderEmail: row.sender_email ? String(row.sender_email) : undefined,
    senderPostalCode: row.sender_postal_code ? String(row.sender_postal_code) : undefined,
    senderCity: String(row.sender_city),
    senderCountry: String(row.sender_country),
    senderAddress: String(row.sender_address),
    senderPhone: String(row.sender_phone),
    recipientName: String(row.recipient_name),
    recipientCompany: row.recipient_company ? String(row.recipient_company) : undefined,
    recipientEmail: row.recipient_email ? String(row.recipient_email) : undefined,
    recipientPostalCode: row.recipient_postal_code ? String(row.recipient_postal_code) : undefined,
    recipientCity: String(row.recipient_city),
    recipientCountry: String(row.recipient_country),
    recipientAddress: String(row.recipient_address),
    recipientPhone: String(row.recipient_phone),
    originFacilityCode: String(row.origin_facility_code),
    destinationFacilityCode: String(row.destination_facility_code),
    currentFacilityCode: row.current_facility_code ? String(row.current_facility_code) : undefined,
    assignedDriverId: row.assigned_driver_id ? String(row.assigned_driver_id) : undefined,
    assignedDriverName: row.assigned_driver_name ? String(row.assigned_driver_name) : undefined,
    collectionMethod: (row.collection_method as ShipmentRecord['collectionMethod']) || undefined,
    deliveryMethod: (row.delivery_method as ShipmentRecord['deliveryMethod']) || undefined,
    serviceMethod: row.service_method as ShipmentRecord['serviceMethod'],
    serviceName: String(row.service_name),
    packageCategory: row.package_category as ShipmentRecord['packageCategory'],
    description: String(row.description),
    hsCode: String(row.hs_code),
    quantity: Number(row.quantity),
    actualWeightKg: Number(row.actual_weight_kg),
    lengthCm: Number(row.length_cm),
    widthCm: Number(row.width_cm),
    heightCm: Number(row.height_cm),
    dimensionalWeightKg: Number(row.dimensional_weight_kg),
    chargeableWeightKg: Number(row.chargeable_weight_kg),
    declaredValueUsd: Number(row.declared_value_usd),
    currency: row.currency ? String(row.currency) : 'USD',
    taxesUsd: row.taxes_usd !== undefined && row.taxes_usd !== null ? Number(row.taxes_usd) : undefined,
    handlingFeeUsd:
      row.handling_fee_usd !== undefined && row.handling_fee_usd !== null
        ? Number(row.handling_fee_usd)
        : undefined,
    totalCostUsd: Number(row.total_cost_usd),
    incoterms: row.incoterms as ShipmentRecord['incoterms'],
    status: row.status as ShipmentStatus,
    paymentStatus: (row.payment_status as ShipmentRecord['paymentStatus']) || 'unpaid',
    exceptionMessage: row.exception_message ? String(row.exception_message) : undefined,
    failedDeliveryReason: row.failed_delivery_reason ? String(row.failed_delivery_reason) : undefined,
    currentLocation: String(row.current_location),
    estimatedDelivery: String(row.estimated_delivery),
    quoteId: row.quote_id ? String(row.quote_id) : undefined,
    idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : undefined,
    termsAcceptedAt: row.terms_accepted_at ? String(row.terms_accepted_at) : undefined,
    prohibitedGoodsConfirmed: Boolean(row.prohibited_goods_confirmed),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    invoiceId: row.invoice_id ? String(row.invoice_id) : String(row.id),
    deliveryPreferences: (row.delivery_preferences as ShipmentRecord['deliveryPreferences']) || undefined,
    carrierIntegrationMode: 'NINECARGO Courier Network',
    isDemoShipment: Boolean(row.is_demo_shipment),
    dataSource: 'supabase_postgresql',
    driverGps: (row.driver_gps as DriverGpsSnapshot) || undefined,
    proofOfDelivery: (row.proof_of_delivery as ShipmentRecord['proofOfDelivery']) || undefined,
    events,
  };
}

export async function findShipmentByTrackingOrPayload(rawCode: string): Promise<{
  shipment: ShipmentRecord | null;
  dataSource: TrackingDataSource;
}> {
  const clean = rawCode.trim().toUpperCase();
  let lookupTracking = clean;
  if (clean.startsWith('LBZ|') || clean.startsWith('NAX|')) {
    const prefix = clean.slice(0, 3);
    const parts = clean.split('|');
    if (parts.length >= 3) {
      lookupTracking = `${prefix}-${parts[1]}-${parts[2]}`;
    }
  }

  const client = getSupabaseAdminClient();
  if (client) {
    const { data: row, error } = await client
      .from('shipments')
      .select('*')
      .eq('tracking_number', lookupTracking)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase tracking query failed: ${error.message}`);
    }

    if (row) {
      const { data: evRows, error: evErr } = await client
        .from('tracking_events')
        .select('*')
        .eq('shipment_id', row.id)
        .order('occurred_at', { ascending: true });

      if (evErr) {
        throw new Error(`Supabase tracking events query failed: ${evErr.message}`);
      }

      return {
        shipment: mapSupabaseShipmentRow(row, evRows || []),
        dataSource: 'supabase_postgresql',
      };
    }

    if (process.env.NODE_ENV !== 'production') {
      const local = store.getState().shipments.find((s) => s.trackingNumber.toUpperCase() === lookupTracking);
      if (local && local.isDemoShipment) {
        return { shipment: { ...local, dataSource: 'local_demo_store' }, dataSource: 'local_demo_store' };
      }
    }
    return { shipment: null, dataSource: 'supabase_postgresql' };
  }

  const local = store.getState().shipments.find(
    (s) => s.trackingNumber.toUpperCase() === lookupTracking || s.barcodePayload.toUpperCase() === clean
  );
  return {
    shipment: local ? { ...local, dataSource: 'local_demo_store' } : null,
    dataSource: 'local_demo_store',
  };
}

export async function findShipmentByIdRepo(shipmentId: string): Promise<{
  shipment: ShipmentRecord | null;
  dataSource: TrackingDataSource;
}> {
  const client = getSupabaseAdminClient();
  if (client) {
    if (!UUID_REGEX.test(shipmentId)) {
      return { shipment: null, dataSource: 'supabase_postgresql' };
    }
    const { data: row, error } = await client
      .from('shipments')
      .select('*')
      .eq('id', shipmentId)
      .maybeSingle();
    if (error) {
      throw new Error(`Supabase shipment lookup failed: ${error.message}`);
    }
    if (!row) {
      return { shipment: null, dataSource: 'supabase_postgresql' };
    }
    const { data: evRows, error: evErr } = await client
      .from('tracking_events')
      .select('*')
      .eq('shipment_id', row.id)
      .order('occurred_at', { ascending: true });
    if (evErr) {
      throw new Error(`Supabase tracking events query failed: ${evErr.message}`);
    }
    return {
      shipment: mapSupabaseShipmentRow(row, evRows || []),
      dataSource: 'supabase_postgresql',
    };
  }

  const local = store.getState().shipments.find((s) => s.id === shipmentId);
  return {
    shipment: local ? { ...local, dataSource: 'local_demo_store' } : null,
    dataSource: 'local_demo_store',
  };
}

function matchesShipmentSearch(shipment: ShipmentRecord, search?: string): boolean {
  const q = search?.trim().toLowerCase();
  if (!q) return true;
  return (
    shipment.trackingNumber.toLowerCase().includes(q) ||
    shipment.senderName.toLowerCase().includes(q) ||
    (shipment.senderCompany || '').toLowerCase().includes(q) ||
    shipment.customerEmail.toLowerCase().includes(q) ||
    shipment.recipientName.toLowerCase().includes(q) ||
    (shipment.recipientCompany || '').toLowerCase().includes(q) ||
    shipment.recipientCity.toLowerCase().includes(q) ||
    shipment.senderCity.toLowerCase().includes(q) ||
    shipment.currentLocation.toLowerCase().includes(q)
  );
}

export async function listShipmentsForActor(params: {
  userId: string;
  role: UserRole;
  isStaff: boolean;
  search?: string;
}): Promise<{ shipments: ShipmentRecord[]; dataSource: TrackingDataSource }> {
  const client = getSupabaseAdminClient();
  let combined: ShipmentRecord[] = [];
  let dataSource: TrackingDataSource = 'local_demo_store';

  if (client) {
    dataSource = 'supabase_postgresql';
    let query = client.from('shipments').select('*').order('created_at', { ascending: false }).limit(250);

    if (!params.isStaff) {
      query = query.eq('customer_id', params.userId);
    } else if (params.role === 'delivery_driver') {
      query = query.eq('assigned_driver_id', params.userId);
    }

    const { data: rows, error } = await query;
    if (error) {
      throw new Error(`Supabase shipments query failed: ${error.message}`);
    }

    const shipmentRows = (rows || []) as Array<Record<string, unknown>>;
    if (shipmentRows.length > 0) {
      const shipmentIds = shipmentRows.map((r) => String(r.id));
      const { data: evRows, error: evErr } = await client
        .from('tracking_events')
        .select('*')
        .in('shipment_id', shipmentIds)
        .order('occurred_at', { ascending: false });

      if (evErr) {
        throw new Error(`Supabase tracking events query failed: ${evErr.message}`);
      }

      const eventsByShipment = new Map<string, Array<Record<string, unknown>>>();
      for (const ev of (evRows || []) as Array<Record<string, unknown>>) {
        const sid = String(ev.shipment_id);
        const list = eventsByShipment.get(sid) || [];
        list.push(ev);
        eventsByShipment.set(sid, list);
      }

      combined = shipmentRows.map((r) =>
        mapSupabaseShipmentRow(r, eventsByShipment.get(String(r.id)) || [])
      );
    }

    if (params.role === 'collection_courier') {
      const { data: courierPickups } = await client
        .from('pickups')
        .select('shipment_id, tracking_number')
        .eq('assigned_courier_id', params.userId);
      const myPickupIds = new Set(
        (courierPickups || []).map((p) => String(p.shipment_id || '')).filter(Boolean)
      );
      const myTrackingNums = new Set(
        (courierPickups || []).map((p) => String(p.tracking_number || '').toUpperCase()).filter(Boolean)
      );
      combined = combined.filter(
        (sh) => myPickupIds.has(sh.id) || myTrackingNums.has(sh.trackingNumber.toUpperCase())
      );
    }
  } else {
    const s = store.getState();
    if (!params.isStaff) {
      combined = s.shipments.filter((sh) => sh.customerId === params.userId);
    } else if (params.role === 'delivery_driver') {
      combined = s.shipments.filter((sh) => sh.assignedDriverId === params.userId);
    } else if (params.role === 'collection_courier') {
      const myPickupIds = new Set(
        s.pickups.filter((p) => p.assignedCourierId === params.userId && p.shipmentId).map((p) => p.shipmentId!)
      );
      combined = s.shipments.filter((sh) => myPickupIds.has(sh.id));
    } else {
      combined = [...s.shipments];
    }
  }

  const filtered = combined
    .filter((sh) => matchesShipmentSearch(sh, params.search))
    .map((sh) => (params.isStaff ? sh : sanitizeCustomerShipmentRecord(sh)));

  return { shipments: filtered, dataSource };
}

export async function getStaffShipmentTrackingDetail(trackingNumber: string): Promise<{
  shipment: ShipmentRecord | null;
  dataSource: TrackingDataSource;
}> {
  const found = await findShipmentByTrackingOrPayload(trackingNumber);
  if (!found.shipment) return found;
  const sortedEvents = [...found.shipment.events]
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .map((ev) => ({
      ...ev,
      publicVisible: ev.publicVisible !== false,
    }));
  return {
    shipment: {
      ...found.shipment,
      events: sortedEvents,
    },
    dataSource: found.dataSource,
  };
}

export async function listFacilitiesFromRepo(): Promise<{
  facilities: FacilityRecord[];
  dataSource: TrackingDataSource;
}> {
  const client = getSupabaseAdminClient();
  if (client) {
    const { data, error } = await client.from('facilities').select('*').order('code', { ascending: true });
    if (!error && Array.isArray(data) && data.length > 0) {
      return {
        facilities: data.map((f) => ({
          id: String(f.id),
          code: String(f.code),
          name: String(f.name),
          type: f.type as FacilityRecord['type'],
          city: String(f.city),
          country: String(f.country),
          address: String(f.address),
          operatingHours: String(f.operating_hours),
          active: Boolean(f.active),
        })),
        dataSource: 'supabase_postgresql',
      };
    }
  }

  return {
    facilities: store.getState().facilities,
    dataSource: 'local_demo_store',
  };
}

export interface RecordScanParams {
  shipmentId?: string;
  trackingNumber: string;
  status: ShipmentStatus;
  facilityCode?: string;
  locationOverride?: string;
  scanMethod: NonNullable<TrackingEvent['scanMethod']>;
  notes: string;
  internalNotes?: string;
  handlerName: string;
  staffId: string;
  operatorRole: TrackingEvent['operatorRole'];
  exceptionMessage?: string;
  failedDeliveryReason?: string;
  assignedDriverId?: string;
  assignedDriverName?: string;
  signedBy?: string;
  signatureDataUrl?: string;
  photoStoragePath?: string;
  photoPreviewUrl?: string;
  occurredAt?: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function appendImmutableScanEvent(params: RecordScanParams): Promise<{
  shipment?: ShipmentRecord;
  dataSource: TrackingDataSource;
  statusCode?: number;
  error?: string;
}> {
  if (!ALL_SHIPMENT_STATUSES.includes(params.status)) {
    return { error: `Invalid shipment status: ${params.status}`, statusCode: 400, dataSource: 'local_demo_store' };
  }

  const nowIso = params.occurredAt || new Date().toISOString();
  const { facilities } = await listFacilitiesFromRepo();
  const facility = facilities.find((f) => f.code === params.facilityCode?.toUpperCase());
  const effectiveReason =
    params.failedDeliveryReason ||
    (params.status === 'Delivery attempted' || params.status === 'Pickup Failed'
      ? params.exceptionMessage || 'Recipient or sender unavailable at scheduled stop'
      : undefined);
  const effectiveException = params.exceptionMessage || effectiveReason;

  const client = getSupabaseAdminClient();

  if (client) {
    const query = params.shipmentId
      ? client.from('shipments').select('*').eq('id', params.shipmentId).maybeSingle()
      : client.from('shipments').select('*').eq('tracking_number', params.trackingNumber.toUpperCase()).maybeSingle();
    const { data: sbRow, error: sbErr } = await query;

    if (sbErr) {
      return { dataSource: 'supabase_postgresql', statusCode: 500, error: sbErr.message };
    }

    if (sbRow) {
      const transition = canTransitionStatus(
        sbRow.status as ShipmentStatus,
        params.status,
        (params.operatorRole === 'system' ? 'super_admin' : params.operatorRole || 'super_admin') as UserRole
      );
      if (!transition.allowed) {
        return { dataSource: 'supabase_postgresql', statusCode: 400, error: transition.reason };
      }

      const location = facility
        ? `${facility.name} (${facility.city}, ${facility.country})`
        : params.locationOverride || String(sbRow.current_location);

      const nextPod =
        params.status === 'Delivered'
          ? {
              signedBy: params.signedBy || String(sbRow.recipient_name),
              deliveredAt: nowIso,
              facilityRef: `${facility?.code || sbRow.destination_facility_code}-POD-${crypto.randomInt(1000, 9999)}`,
              signatureDataUrl: params.signatureDataUrl,
              photoStoragePath: params.photoStoragePath,
              photoPreviewUrl: params.photoPreviewUrl,
            }
          : sbRow.proof_of_delivery;

      const { error: insertErr } = await client.from('tracking_events').insert({
        shipment_id: sbRow.id,
        tracking_number: sbRow.tracking_number,
        status: params.status,
        location,
        facility_id: facility?.id && UUID_REGEX.test(facility.id) ? facility.id : null,
        facility_code: facility?.code || params.facilityCode || sbRow.origin_facility_code,
        facility_name: facility?.name || null,
        scan_method: params.scanMethod,
        notes: params.notes,
        internal_notes: params.internalNotes || null,
        public_visible: true,
        handler: params.handlerName,
        staff_id: UUID_REGEX.test(params.staffId) ? params.staffId : null,
        operator_role: params.operatorRole,
        failed_delivery_reason: effectiveReason || null,
        exception: Boolean(effectiveException),
        occurred_at: nowIso,
      });

      if (insertErr) {
        return { dataSource: 'supabase_postgresql', statusCode: 500, error: insertErr.message };
      }

      const updates: Record<string, unknown> = {
        status: params.status,
        current_location: location,
        current_facility_code: facility?.code || params.facilityCode || sbRow.current_facility_code || null,
        exception_message: effectiveException || null,
        failed_delivery_reason: effectiveReason || null,
        proof_of_delivery: nextPod || null,
      };
      if (params.status === 'Delivered') {
        updates.driver_gps = null;
        updates.failed_delivery_reason = null;
      }
      if (params.assignedDriverId) {
        updates.assigned_driver_id = UUID_REGEX.test(params.assignedDriverId) ? params.assignedDriverId : null;
      }
      if (params.assignedDriverName) {
        updates.assigned_driver_name = params.assignedDriverName;
      }
      updates.updated_at = nowIso;
      const { error: updErr } = await client.from('shipments').update(updates).eq('id', sbRow.id);
      if (updErr) {
        return { dataSource: 'supabase_postgresql', statusCode: 500, error: updErr.message };
      }

      if (params.status === 'Collected by NineCargo' || params.status === 'Pickup Completed') {
        await client
          .from('pickups')
          .update({ status: 'collected', assigned_courier_name: params.handlerName })
          .eq('shipment_id', sbRow.id);
      }

      const refreshed = await findShipmentByTrackingOrPayload(String(sbRow.tracking_number));
      return { shipment: refreshed.shipment || undefined, dataSource: 'supabase_postgresql' };
    }

    return {
      error: `Shipment not found for reference: ${params.trackingNumber}`,
      statusCode: 404,
      dataSource: 'supabase_postgresql',
    };
  }

  // Local Store (only when Supabase is not configured)
  const s = store.getState();
  const cleanCode = params.trackingNumber.trim().toUpperCase();
  let lookup = cleanCode;
  if (cleanCode.startsWith('LBZ|') || cleanCode.startsWith('NAX|')) {
    const parts = cleanCode.split('|');
    if (parts.length >= 3) lookup = `${cleanCode.slice(0, 3)}-${parts[1]}-${parts[2]}`;
  }

  const shipment = params.shipmentId
    ? s.shipments.find((sh) => sh.id === params.shipmentId)
    : s.shipments.find((sh) => sh.trackingNumber.toUpperCase() === lookup);

  if (!shipment) {
    return {
      error: `Shipment not found for reference: ${params.trackingNumber}`,
      statusCode: 404,
      dataSource: 'local_demo_store',
    };
  }

  const transition = canTransitionStatus(
    shipment.status,
    params.status,
    (params.operatorRole === 'system' ? 'super_admin' : params.operatorRole || 'super_admin') as UserRole
  );
  if (!transition.allowed) {
    return { error: transition.reason, statusCode: 400, dataSource: 'local_demo_store' };
  }

  const location = facility
    ? `${facility.name} (${facility.city}, ${facility.country})`
    : params.locationOverride || shipment.currentLocation;

  shipment.status = params.status;
  shipment.currentLocation = location;
  if (facility?.code || params.facilityCode) {
    shipment.currentFacilityCode = facility?.code || params.facilityCode;
  }
  shipment.updatedAt = nowIso;
  shipment.exceptionMessage = effectiveException || undefined;
  shipment.failedDeliveryReason = params.status === 'Delivered' ? undefined : effectiveReason || undefined;

  if (params.status === 'Assigned to delivery driver' || params.status === 'Courier Assigned') {
    if (params.assignedDriverId) shipment.assignedDriverId = params.assignedDriverId;
    if (params.assignedDriverName) shipment.assignedDriverName = params.assignedDriverName;
  }

  if (params.status === 'Delivered') {
    shipment.driverGps = undefined;
    shipment.proofOfDelivery = {
      signedBy: params.signedBy || shipment.recipientName,
      deliveredAt: nowIso,
      facilityRef: `${facility?.code || shipment.destinationFacilityCode}-POD-${crypto.randomInt(1000, 9999)}`,
      signatureDataUrl: params.signatureDataUrl,
      photoStoragePath: params.photoStoragePath,
      photoPreviewUrl: params.photoPreviewUrl,
    };
  }

  shipment.events.push({
    id: `ev_${crypto.randomUUID().slice(0, 8)}`,
    shipmentId: shipment.id,
    trackingNumber: shipment.trackingNumber,
    status: params.status,
    location,
    facilityId: facility?.id,
    facilityCode: facility?.code || params.facilityCode || shipment.originFacilityCode,
    facilityName: facility?.name,
    scanMethod: params.scanMethod,
    timestamp: nowIso,
    notes: params.notes,
    internalNotes: params.internalNotes,
    publicVisible: true,
    handler: params.handlerName,
    staffId: params.staffId,
    operatorRole: params.operatorRole,
    failedDeliveryReason: effectiveReason,
    exception: Boolean(effectiveException),
  });

  if (params.status === 'Collected by NineCargo' || params.status === 'Pickup Completed') {
    const linkedPickup = s.pickups.find((p) => p.shipmentId === shipment.id);
    if (linkedPickup) {
      linkedPickup.status = 'collected';
      linkedPickup.assignedCourierName = params.handlerName;
    }
  }

  s.notifications.unshift({
    id: `ntf_${crypto.randomUUID().slice(0, 8)}`,
    userId: shipment.customerId,
    channel: 'in_app',
    title: `${params.status}: ${shipment.trackingNumber}`,
    body: effectiveException ? `Alert at ${location}: ${effectiveException}` : params.notes,
    trackingNumber: shipment.trackingNumber,
    read: false,
    createdAt: nowIso,
  });

  store.save();
  return { shipment: { ...shipment, dataSource: 'local_demo_store' }, dataSource: 'local_demo_store' };
}

export interface ManualTrackingUpdateParams {
  trackingNumber: string;
  status: ShipmentStatus;
  currentLocation: string;
  estimatedDelivery?: string | null;
  publicNote?: string;
  internalNote?: string;
  publicVisible: boolean;
  staffId: string;
  handlerName: string;
  operatorRole: UserRole;
}

const MANUAL_TRACKING_ALLOWED_ROLES: ReadonlySet<UserRole> = new Set([
  'super_admin',
  'operations_admin',
  'warehouse_staff',
]);

const EXCEPTION_TRACKING_STATUSES: ReadonlySet<ShipmentStatus> = new Set([
  'Customs Hold',
  'Shipment Delayed',
  'Shipment Damaged',
  'Shipment Lost',
  'Delivery attempted',
  'Pickup Failed',
]);

export async function recordManualTrackingUpdate(params: ManualTrackingUpdateParams): Promise<{
  shipment?: ShipmentRecord;
  event?: TrackingEvent;
  dataSource: TrackingDataSource;
  statusCode?: number;
  error?: string;
}> {
  if (!MANUAL_TRACKING_ALLOWED_ROLES.has(params.operatorRole)) {
    return {
      error: 'Only authorized operations administrators and operational staff can update tracking records.',
      statusCode: 403,
      dataSource: 'local_demo_store',
    };
  }

  const cleanTracking = params.trackingNumber.trim().toUpperCase();
  const cleanLocation = params.currentLocation.trim();
  if (!cleanTracking) {
    return { error: 'Tracking number is required.', statusCode: 400, dataSource: 'local_demo_store' };
  }
  if (!cleanLocation) {
    return { error: 'Current location is required.', statusCode: 400, dataSource: 'local_demo_store' };
  }
  if (!ALL_SHIPMENT_STATUSES.includes(params.status)) {
    return {
      error: `Invalid shipment status "${params.status}". Must match Supabase shipment_stage enum.`,
      statusCode: 400,
      dataSource: 'local_demo_store',
    };
  }

  let parsedEtaIso: string | null = null;
  if (params.estimatedDelivery && params.estimatedDelivery.trim().length > 0) {
    const parsed = new Date(params.estimatedDelivery.trim());
    if (Number.isNaN(parsed.getTime())) {
      return {
        error: 'Estimated arrival date/time must be a valid timestamp.',
        statusCode: 400,
        dataSource: 'local_demo_store',
      };
    }
    parsedEtaIso = parsed.toISOString();
  }

  const nowIso = new Date().toISOString();
  const cleanPublicNote =
    (params.publicNote || '').trim() ||
    `Status updated to ${params.status} at ${cleanLocation}.`;
  const cleanInternalNote = (params.internalNote || '').trim() || undefined;
  const isException = EXCEPTION_TRACKING_STATUSES.has(params.status);

  const client = getSupabaseAdminClient();
  if (client) {
    // Verify active staff membership against Supabase "staff" table when UUID actor is provided
    if (UUID_REGEX.test(params.staffId)) {
      const { data: staffRow, error: staffErr } = await client
        .from('staff')
        .select('id, role, active, full_name')
        .eq('id', params.staffId)
        .maybeSingle();

      if (staffErr) {
        return {
          error: `Unable to verify staff authorization: ${staffErr.message}`,
          statusCode: 500,
          dataSource: 'supabase_postgresql',
        };
      }
      if (!staffRow || !staffRow.active || !MANUAL_TRACKING_ALLOWED_ROLES.has(staffRow.role as UserRole)) {
        return {
          error: 'Staff account is missing, inactive, or lacks tracking management privileges in Supabase.',
          statusCode: 403,
          dataSource: 'supabase_postgresql',
        };
      }
    }

    const { data: sbExists, error: lookupErr } = await client
      .from('shipments')
      .select('id, tracking_number')
      .eq('tracking_number', cleanTracking)
      .maybeSingle();

    if (lookupErr) {
      return {
        error: `Supabase shipment lookup failed: ${lookupErr.message}`,
        statusCode: 500,
        dataSource: 'supabase_postgresql',
      };
    }

    if (sbExists) {
      const { data: rpcResult, error: rpcErr } = await client.rpc('add_manual_tracking_update', {
        p_tracking_number: cleanTracking,
        p_status: params.status,
        p_current_location: cleanLocation,
        p_estimated_delivery: parsedEtaIso,
        p_public_note: cleanPublicNote,
        p_internal_note: cleanInternalNote || null,
        p_public_visible: Boolean(params.publicVisible),
        p_staff_id: UUID_REGEX.test(params.staffId) ? params.staffId : null,
        p_handler_name: params.handlerName,
        p_operator_role: params.operatorRole,
      });

      if (rpcErr) {
        return {
          error: `Supabase add_manual_tracking_update() failed: ${rpcErr.message}`,
          statusCode: 500,
          dataSource: 'supabase_postgresql',
        };
      }

      const refreshed = await getStaffShipmentTrackingDetail(cleanTracking);
      const updatedShipment = refreshed.shipment;
      const rpcPayload = (rpcResult || {}) as Record<string, unknown>;
      const matchedEvent =
        updatedShipment?.events.find((ev) => ev.id === String(rpcPayload.event_id || '')) ||
        updatedShipment?.events[0];

      return {
        shipment: updatedShipment || undefined,
        event: matchedEvent,
        dataSource: 'supabase_postgresql',
      };
    }

    if (process.env.NODE_ENV === 'production') {
      return {
        error: `Shipment not found for tracking number: ${cleanTracking}`,
        statusCode: 404,
        dataSource: 'supabase_postgresql',
      };
    }
  }

  // Local store fallback (non-production / tests)
  const s = store.getState();
  const actorUser = s.users.find((u) => u.id === params.staffId);
  if (!actorUser || !MANUAL_TRACKING_ALLOWED_ROLES.has(actorUser.role)) {
    return {
      error: 'Authorized operations staff membership could not be verified.',
      statusCode: 403,
      dataSource: 'local_demo_store',
    };
  }

  const shipment = s.shipments.find((sh) => sh.trackingNumber.toUpperCase() === cleanTracking);
  if (!shipment) {
    return {
      error: `Shipment not found for tracking number: ${cleanTracking}`,
      statusCode: 404,
      dataSource: 'local_demo_store',
    };
  }

  const newEvent: TrackingEvent = {
    id: `ev_${crypto.randomUUID().slice(0, 8)}`,
    shipmentId: shipment.id,
    trackingNumber: shipment.trackingNumber,
    status: params.status,
    location: cleanLocation,
    facilityCode: shipment.currentFacilityCode,
    scanMethod: 'Manual Ops Update',
    timestamp: nowIso,
    notes: cleanPublicNote,
    internalNotes: cleanInternalNote,
    publicVisible: Boolean(params.publicVisible),
    handler: params.handlerName,
    staffId: params.staffId,
    operatorRole: params.operatorRole,
    exception: isException,
  };

  shipment.status = params.status;
  shipment.currentLocation = cleanLocation;
  if (parsedEtaIso) {
    shipment.estimatedDelivery = parsedEtaIso;
  }
  shipment.exceptionMessage = isException && params.publicVisible ? cleanPublicNote : undefined;
  shipment.updatedAt = nowIso;
  shipment.events.push(newEvent);

  store.save();

  const detail = await getStaffShipmentTrackingDetail(cleanTracking);
  return {
    shipment: detail.shipment || { ...shipment, dataSource: 'local_demo_store' },
    event: newEvent,
    dataSource: 'local_demo_store',
  };
}

export async function recordFacilityTransfer(params: {
  trackingNumber: string;
  actionType: FacilityTransferRecord['actionType'];
  fromFacilityCode?: string;
  toFacilityCode: string;
  notes?: string;
  handlerName: string;
  staffId: string;
  operatorRole: UserRole;
}): Promise<{
  ok: boolean;
  error?: string;
  transfer?: FacilityTransferRecord;
  shipment?: ShipmentRecord;
}> {
  const { facilities } = await listFacilitiesFromRepo();
  const targetFac = facilities.find((f) => f.code === params.toFacilityCode.toUpperCase());
  if (!targetFac) {
    return { ok: false, error: `Unknown target facility code: ${params.toFacilityCode}` };
  }

  const cleanCode = params.trackingNumber.trim().toUpperCase();
  const { shipment } = await findShipmentByTrackingOrPayload(cleanCode);
  if (!shipment) {
    return { ok: false, error: `Shipment not found for reference: ${params.trackingNumber}` };
  }

  const fromCode = params.fromFacilityCode?.toUpperCase() || shipment.currentFacilityCode || shipment.originFacilityCode;
  const nowIso = new Date().toISOString();

  let mappedStatus: ShipmentStatus = 'Sorted and processed';
  if (params.actionType === 'intake') {
    mappedStatus =
      targetFac.code === shipment.destinationFacilityCode ||
      targetFac.type === 'Destination Sorting Hub' ||
      targetFac.type === 'Local Delivery Depot'
        ? 'Received at destination facility'
        : 'Received at origin facility';
  } else if (params.actionType === 'sorting') {
    mappedStatus = 'Sorted and processed';
  } else if (params.actionType === 'dispatch') {
    mappedStatus =
      targetFac.country !== shipment.senderCountry ? 'International transit' : 'Departed origin country';
  } else if (params.actionType === 'inter_facility_transfer') {
    mappedStatus =
      targetFac.code === shipment.destinationFacilityCode ||
      targetFac.type === 'Destination Sorting Hub' ||
      targetFac.type === 'Local Delivery Depot'
        ? 'Received at destination facility'
        : 'Sorted and processed';
  }

  const defaultNote =
    params.actionType === 'intake'
      ? `Parcel received at ${targetFac.code} (${targetFac.name}).`
      : params.actionType === 'sorting'
      ? `Parcel sorted and staged at ${targetFac.code}.`
      : params.actionType === 'dispatch'
      ? `Dispatched from ${fromCode} toward ${targetFac.code}.`
      : `Inter-facility transfer ${fromCode} -> ${targetFac.code}.`;

  const outcome = await appendImmutableScanEvent({
    shipmentId: shipment.id,
    trackingNumber: shipment.trackingNumber,
    status: mappedStatus,
    facilityCode: targetFac.code,
    scanMethod: 'Barcode Scan',
    notes: params.notes || defaultNote,
    handlerName: params.handlerName,
    staffId: params.staffId,
    operatorRole: params.operatorRole,
    occurredAt: nowIso,
  });

  if (outcome.error || !outcome.shipment) {
    return { ok: false, error: outcome.error || 'Failed to log facility transfer.' };
  }

  const transferId = crypto.randomUUID();
  const transfer: FacilityTransferRecord = {
    id: transferId,
    shipmentId: shipment.id,
    trackingNumber: shipment.trackingNumber,
    actionType: params.actionType,
    fromFacilityCode: fromCode,
    toFacilityCode: targetFac.code,
    performedById: params.staffId,
    performedByName: params.handlerName,
    notes: params.notes || defaultNote,
    timestamp: nowIso,
  };

  const client = getSupabaseAdminClient();
  if (client) {
    const { error } = await client.from('facility_transfers').insert({
      id: transferId,
      shipment_id: shipment.id,
      tracking_number: shipment.trackingNumber,
      action_type: params.actionType,
      from_facility_code: fromCode || null,
      to_facility_code: targetFac.code,
      performed_by_id: UUID_REGEX.test(params.staffId) ? params.staffId : null,
      performed_by_name: params.handlerName,
      notes: transfer.notes,
      occurred_at: nowIso,
    });
    if (error) {
      throw new Error(`Supabase facility_transfers insert failed: ${error.message}`);
    }
    return { ok: true, transfer, shipment: outcome.shipment };
  }

  const s = store.getState();
  s.facilityTransfers.unshift(transfer);
  if (s.facilityTransfers.length > 500) s.facilityTransfers.length = 500;
  store.save();

  return { ok: true, transfer, shipment: outcome.shipment };
}

export async function updateDriverGpsLocation(params: {
  trackingNumber: string;
  driverId: string;
  driverName: string;
  role: UserRole;
  lat: number;
  lng: number;
  accuracyMeters: number;
  consentGranted: boolean;
}): Promise<{ ok: boolean; error?: string; shipment?: ShipmentRecord }> {
  if (!params.consentGranted) {
    return { ok: false, error: 'Explicit driver GPS sharing consent is required.' };
  }

  const { shipment } = await findShipmentByTrackingOrPayload(params.trackingNumber);
  if (!shipment) {
    return { ok: false, error: 'Shipment not found.' };
  }
  if (shipment.status === 'Delivered') {
    return { ok: false, error: 'GPS tracking cannot be active after final delivery.' };
  }
  if (params.role === 'delivery_driver' && shipment.assignedDriverId !== params.driverId) {
    return { ok: false, error: 'Only the assigned driver can publish GPS check-ins for this parcel.' };
  }

  const snapshot: DriverGpsSnapshot = {
    lat: params.lat,
    lng: params.lng,
    accuracyMeters: params.accuracyMeters,
    recordedAt: new Date().toISOString(),
    driverId: params.driverId,
    driverName: params.driverName,
    consentGranted: true,
  };

  const client = getSupabaseAdminClient();
  if (client) {
    const { error } = await client
      .from('shipments')
      .update({ driver_gps: snapshot, updated_at: snapshot.recordedAt })
      .eq('tracking_number', shipment.trackingNumber);
    if (error) {
      throw new Error(`Supabase GPS update failed: ${error.message}`);
    }
    shipment.driverGps = snapshot;
    shipment.updatedAt = snapshot.recordedAt;
    return { ok: true, shipment };
  }

  const s = store.getState();
  const localShipment = s.shipments.find((sh) => sh.trackingNumber.toUpperCase() === shipment.trackingNumber.toUpperCase());
  if (localShipment) {
    localShipment.driverGps = snapshot;
    localShipment.updatedAt = snapshot.recordedAt;
    store.save();
    return { ok: true, shipment: localShipment };
  }
  return { ok: false, error: 'Shipment not found.' };
}

export async function clearDriverGpsLocation(params: {
  trackingNumber: string;
  actorId: string;
  actorRole: UserRole;
}): Promise<{ ok: boolean; error?: string }> {
  const { shipment } = await findShipmentByTrackingOrPayload(params.trackingNumber);
  if (!shipment) return { ok: false, error: 'Shipment not found.' };
  if (params.actorRole === 'delivery_driver' && shipment.assignedDriverId !== params.actorId) {
    return { ok: false, error: 'Only the assigned driver or dispatch supervisor can clear GPS telemetry.' };
  }

  const client = getSupabaseAdminClient();
  if (client) {
    const { error } = await client
      .from('shipments')
      .update({ driver_gps: null, updated_at: new Date().toISOString() })
      .eq('tracking_number', shipment.trackingNumber);
    if (error) {
      throw new Error(`Supabase GPS clear failed: ${error.message}`);
    }
    return { ok: true };
  }

  const s = store.getState();
  const localShipment = s.shipments.find((sh) => sh.trackingNumber.toUpperCase() === shipment.trackingNumber.toUpperCase());
  if (!localShipment) return { ok: false, error: 'Shipment not found.' };
  localShipment.driverGps = undefined;
  store.save();
  return { ok: true };
}

export async function syncCreatedShipmentToSupabase(shipment: ShipmentRecord): Promise<TrackingDataSource> {
  const client = getSupabaseAdminClient();
  if (!client || !UUID_REGEX.test(shipment.customerId)) {
    return 'local_demo_store';
  }
  const shipmentUuid = UUID_REGEX.test(shipment.id) ? shipment.id : crypto.randomUUID();
  const { error } = await client.from('shipments').insert({
    id: shipmentUuid,
    order_reference: shipment.orderReference || null,
    tracking_number: shipment.trackingNumber,
    barcode_payload: shipment.barcodePayload,
    customer_id: shipment.customerId,
    customer_email: shipment.customerEmail,
    sender_name: shipment.senderName,
    sender_company: shipment.senderCompany || null,
    sender_email: shipment.senderEmail || null,
    sender_postal_code: shipment.senderPostalCode || null,
    sender_city: shipment.senderCity,
    sender_country: shipment.senderCountry,
    sender_address: shipment.senderAddress,
    sender_phone: shipment.senderPhone,
    recipient_name: shipment.recipientName,
    recipient_company: shipment.recipientCompany || null,
    recipient_email: shipment.recipientEmail || null,
    recipient_postal_code: shipment.recipientPostalCode || null,
    recipient_city: shipment.recipientCity,
    recipient_country: shipment.recipientCountry,
    recipient_address: shipment.recipientAddress,
    recipient_phone: shipment.recipientPhone,
    origin_facility_code: shipment.originFacilityCode,
    destination_facility_code: shipment.destinationFacilityCode,
    current_facility_code: shipment.currentFacilityCode || shipment.originFacilityCode,
    collection_method: shipment.collectionMethod || 'pickup',
    delivery_method: shipment.deliveryMethod || 'door',
    service_method: shipment.serviceMethod,
    service_name: shipment.serviceName,
    package_category: shipment.packageCategory,
    description: shipment.description,
    hs_code: shipment.hsCode,
    quantity: shipment.quantity,
    actual_weight_kg: shipment.actualWeightKg,
    length_cm: shipment.lengthCm,
    width_cm: shipment.widthCm,
    height_cm: shipment.heightCm,
    dimensional_weight_kg: shipment.dimensionalWeightKg,
    chargeable_weight_kg: shipment.chargeableWeightKg,
    declared_value_usd: shipment.declaredValueUsd,
    currency: shipment.currency || 'USD',
    taxes_usd: shipment.taxesUsd ?? 0,
    handling_fee_usd: shipment.handlingFeeUsd ?? 0,
    total_cost_usd: shipment.totalCostUsd,
    incoterms: shipment.incoterms,
    status: shipment.status,
    payment_status: shipment.paymentStatus || 'unpaid',
    current_location: shipment.currentLocation,
    estimated_delivery: shipment.estimatedDelivery,
    quote_id: shipment.quoteId || null,
    idempotency_key: shipment.idempotencyKey || null,
    terms_accepted_at: shipment.termsAcceptedAt || null,
    prohibited_goods_confirmed: Boolean(shipment.prohibitedGoodsConfirmed),
    delivery_preferences: shipment.deliveryPreferences || null,
    carrier_integration_mode: 'NINECARGO Courier Network',
    is_demo_shipment: Boolean(shipment.isDemoShipment),
  });
  if (error) {
    throw new Error(`Supabase shipment insert failed: ${error.message}`);
  }

  for (const ev of shipment.events) {
    const { error: evErr } = await client.from('tracking_events').insert({
      shipment_id: shipmentUuid,
      tracking_number: shipment.trackingNumber,
      status: ev.status,
      location: ev.location,
      facility_code: ev.facilityCode || null,
      scan_method: ev.scanMethod || 'System Event',
      notes: ev.notes,
      internal_notes: ev.internalNotes || null,
      public_visible: ev.publicVisible !== false,
      handler: ev.handler,
      operator_role: ev.operatorRole || 'customer',
      occurred_at: ev.timestamp,
    });
    if (evErr) {
      throw new Error(`Supabase initial tracking event insert failed: ${evErr.message}`);
    }
  }
  return 'supabase_postgresql';
}

export async function syncPickupToSupabase(pickup: PickupRequestRecord): Promise<void> {
  const client = getSupabaseAdminClient();
  if (!client || !UUID_REGEX.test(pickup.id) || !UUID_REGEX.test(pickup.customerId)) return;
  const { error } = await client.from('pickups').upsert({
    id: pickup.id,
    pickup_code: pickup.pickupCode,
    customer_id: pickup.customerId,
    shipment_id: pickup.shipmentId && UUID_REGEX.test(pickup.shipmentId) ? pickup.shipmentId : null,
    tracking_number: pickup.trackingNumber || null,
    company_or_name: pickup.companyOrName,
    address: pickup.address,
    city: pickup.city,
    country: pickup.country,
    pickup_date: pickup.pickupDate,
    time_window: pickup.timeWindow,
    package_count: pickup.packageCount,
    total_weight_kg: pickup.totalWeightKg,
    assigned_courier_id:
      pickup.assignedCourierId && UUID_REGEX.test(pickup.assignedCourierId) ? pickup.assignedCourierId : null,
    assigned_courier_name: pickup.assignedCourierName || null,
    status: pickup.status,
    created_at: pickup.createdAt,
  });
  if (error) {
    throw new Error(`Supabase pickup sync failed: ${error.message}`);
  }
}

export async function syncManifestToSupabase(manifest: CargoManifestRecord): Promise<void> {
  const client = getSupabaseAdminClient();
  if (!client || !UUID_REGEX.test(manifest.id)) return;
  const { error } = await client.from('cargo_manifests').upsert({
    id: manifest.id,
    manifest_code: manifest.manifestCode,
    transport_mode: manifest.transportMode,
    carrier_partner: manifest.carrierPartner,
    vessel_or_flight_ref: manifest.vesselOrFlightRef,
    origin_facility_code: manifest.originFacilityCode,
    destination_facility_code: manifest.destinationFacilityCode,
    departure_at: manifest.departureAt,
    estimated_arrival_at: manifest.estimatedArrivalAt,
    tracking_numbers: manifest.trackingNumbers,
    status: manifest.status,
    created_by_id: UUID_REGEX.test(manifest.createdById) ? manifest.createdById : null,
    created_by_name: manifest.createdByName,
    notes: manifest.notes || null,
    created_at: manifest.createdAt,
    updated_at: manifest.updatedAt,
  });
  if (error) {
    throw new Error(`Supabase cargo manifest sync failed: ${error.message}`);
  }
}

export async function syncFacilityToSupabase(facility: FacilityRecord): Promise<void> {
  const client = getSupabaseAdminClient();
  if (!client) return;
  const { error } = await client.from('facilities').upsert(
    {
      code: facility.code,
      name: facility.name,
      type: facility.type,
      city: facility.city,
      country: facility.country,
      address: facility.address,
      operating_hours: facility.operatingHours,
      active: facility.active,
    },
    { onConflict: 'code' }
  );
  if (error) {
    throw new Error(`Supabase facility sync failed: ${error.message}`);
  }
}
