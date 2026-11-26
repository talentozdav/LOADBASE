import crypto from 'node:crypto';
import {
  SHIPMENT_STATUSES,
  type DriverGpsSnapshot,
  type FacilityRecord,
  type FacilityTransferRecord,
  type ShipmentRecord,
  type ShipmentStatus,
  type TrackingEvent,
  type UserRole,
} from '../src/types/logistics.ts';
import { getCountry } from './rateEngine.ts';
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
  // Privacy guard: only expose coarse neighborhood GPS (~1.1 km precision) when driver explicitly consented and parcel is not yet delivered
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

  return {
    id: shipment.id,
    trackingNumber: shipment.trackingNumber,
    barcodePayload: shipment.barcodePayload,
    serviceName: shipment.serviceName,
    serviceMethod: shipment.serviceMethod,
    status: shipment.status,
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
    events: [...shipment.events].sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    ),
    updatedAt: shipment.updatedAt,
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
    handler: String(ev.handler),
    staffId: ev.staff_id ? String(ev.staff_id) : undefined,
    operatorRole: (ev.operator_role as TrackingEvent['operatorRole']) || 'warehouse_staff',
    failedDeliveryReason: ev.failed_delivery_reason ? String(ev.failed_delivery_reason) : undefined,
    exception: Boolean(ev.exception),
  }));

  return {
    id: String(row.id),
    trackingNumber: String(row.tracking_number),
    barcodePayload: String(row.barcode_payload),
    customerId: String(row.customer_id),
    customerEmail: String(row.customer_email),
    senderName: String(row.sender_name),
    senderCompany: row.sender_company ? String(row.sender_company) : undefined,
    senderCity: String(row.sender_city),
    senderCountry: String(row.sender_country),
    senderAddress: String(row.sender_address),
    senderPhone: String(row.sender_phone),
    recipientName: String(row.recipient_name),
    recipientCompany: row.recipient_company ? String(row.recipient_company) : undefined,
    recipientCity: String(row.recipient_city),
    recipientCountry: String(row.recipient_country),
    recipientAddress: String(row.recipient_address),
    recipientPhone: String(row.recipient_phone),
    originFacilityCode: String(row.origin_facility_code),
    destinationFacilityCode: String(row.destination_facility_code),
    currentFacilityCode: row.current_facility_code ? String(row.current_facility_code) : undefined,
    assignedDriverId: row.assigned_driver_id ? String(row.assigned_driver_id) : undefined,
    assignedDriverName: row.assigned_driver_name ? String(row.assigned_driver_name) : undefined,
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
    totalCostUsd: Number(row.total_cost_usd),
    incoterms: row.incoterms as ShipmentRecord['incoterms'],
    status: row.status as ShipmentStatus,
    exceptionMessage: row.exception_message ? String(row.exception_message) : undefined,
    failedDeliveryReason: row.failed_delivery_reason ? String(row.failed_delivery_reason) : undefined,
    currentLocation: String(row.current_location),
    estimatedDelivery: String(row.estimated_delivery),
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
    try {
      const { data: row, error } = await client
        .from('shipments')
        .select('*')
        .eq('tracking_number', lookupTracking)
        .maybeSingle();

      if (!error && row) {
        const { data: evRows } = await client
          .from('tracking_events')
          .select('*')
          .eq('shipment_id', row.id)
          .order('occurred_at', { ascending: true });

        return {
          shipment: mapSupabaseShipmentRow(row, evRows || []),
          dataSource: 'supabase_postgresql',
        };
      }
      if (!error && !row) {
        const local = store.getState().shipments.find((s) => s.trackingNumber.toUpperCase() === lookupTracking);
        if (local) {
          return { shipment: { ...local, dataSource: 'local_demo_store' }, dataSource: 'local_demo_store' };
        }
        return { shipment: null, dataSource: 'supabase_postgresql' };
      }
    } catch {
      // Fall through cleanly if schema isn't migrated yet
    }
  }

  const local = store.getState().shipments.find(
    (s) => s.trackingNumber.toUpperCase() === lookupTracking || s.barcodePayload.toUpperCase() === clean
  );
  return {
    shipment: local ? { ...local, dataSource: 'local_demo_store' } : null,
    dataSource: 'local_demo_store',
  };
}

export async function listFacilitiesFromRepo(): Promise<{
  facilities: FacilityRecord[];
  dataSource: TrackingDataSource;
}> {
  const client = getSupabaseAdminClient();
  if (client) {
    try {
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
    } catch {
      // Fallback to local seed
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

export async function appendImmutableScanEvent(params: RecordScanParams): Promise<{
  shipment?: ShipmentRecord;
  dataSource: TrackingDataSource;
  error?: string;
}> {
  if (!SHIPMENT_STATUSES.includes(params.status)) {
    return { error: `Invalid shipment status: ${params.status}`, dataSource: 'local_demo_store' };
  }

  const nowIso = params.occurredAt || new Date().toISOString();
  const { facilities } = await listFacilitiesFromRepo();
  const facility = facilities.find((f) => f.code === params.facilityCode?.toUpperCase());
  const effectiveReason =
    params.failedDeliveryReason ||
    (params.status === 'Delivery attempted' ? params.exceptionMessage || 'Recipient unavailable at delivery address' : undefined);
  const effectiveException = params.exceptionMessage || effectiveReason;

  const client = getSupabaseAdminClient();

  if (client) {
    try {
      const query = params.shipmentId
        ? client.from('shipments').select('*').eq('id', params.shipmentId).maybeSingle()
        : client.from('shipments').select('*').eq('tracking_number', params.trackingNumber.toUpperCase()).maybeSingle();
      const { data: sbRow, error: sbErr } = await query;

      if (!sbErr && sbRow) {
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
          facility_id: facility?.id || null,
          facility_code: facility?.code || params.facilityCode || sbRow.origin_facility_code,
          facility_name: facility?.name || null,
          scan_method: params.scanMethod,
          notes: params.notes,
          handler: params.handlerName,
          staff_id: params.staffId.startsWith('usr_') ? null : params.staffId,
          operator_role: params.operatorRole,
          failed_delivery_reason: effectiveReason || null,
          exception: Boolean(effectiveException),
          occurred_at: nowIso,
        });

        if (insertErr) {
          return { dataSource: 'supabase_postgresql', error: insertErr.message };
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
        if (params.assignedDriverName) {
          updates.assigned_driver_name = params.assignedDriverName;
        }
        await client.from('shipments').update(updates).eq('id', sbRow.id);

        const refreshed = await findShipmentByTrackingOrPayload(String(sbRow.tracking_number));
        return { shipment: refreshed.shipment || undefined, dataSource: 'supabase_postgresql' };
      }
    } catch {
      // Fallback gracefully to local store below
    }
  }

  // Persistent Local JSON Store fallback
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
    return { error: `Shipment not found for reference: ${params.trackingNumber}`, dataSource: 'local_demo_store' };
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

  if (params.status === 'Assigned to delivery driver') {
    if (params.assignedDriverId) shipment.assignedDriverId = params.assignedDriverId;
    if (params.assignedDriverName) shipment.assignedDriverName = params.assignedDriverName;
  }

  if (params.status === 'Delivered') {
    shipment.driverGps = undefined; // Auto-clear driver GPS upon delivery
    shipment.proofOfDelivery = {
      signedBy: params.signedBy || shipment.recipientName,
      deliveredAt: nowIso,
      facilityRef: `${facility?.code || shipment.destinationFacilityCode}-POD-${crypto.randomInt(1000, 9999)}`,
      signatureDataUrl: params.signatureDataUrl,
      photoStoragePath: params.photoStoragePath,
      photoPreviewUrl: params.photoPreviewUrl,
    };
  }

  // Append-only immutable event push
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
    handler: params.handlerName,
    staffId: params.staffId,
    operatorRole: params.operatorRole,
    failedDeliveryReason: effectiveReason,
    exception: Boolean(effectiveException),
  });

  if (params.status === 'Collected by NineCargo') {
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
  const s = store.getState();
  const { facilities } = await listFacilitiesFromRepo();
  const targetFac = facilities.find((f) => f.code === params.toFacilityCode.toUpperCase());
  if (!targetFac) {
    return { ok: false, error: `Unknown target facility code: ${params.toFacilityCode}` };
  }

  const cleanCode = params.trackingNumber.trim().toUpperCase();
  let lookup = cleanCode;
  if (cleanCode.startsWith('LBZ|')) {
    const parts = cleanCode.split('|');
    if (parts.length >= 3) lookup = `LBZ-${parts[1]}-${parts[2]}`;
  }

  const shipment = s.shipments.find((sh) => sh.trackingNumber.toUpperCase() === lookup);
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

  const transfer: FacilityTransferRecord = {
    id: `tr_${crypto.randomUUID().slice(0, 8)}`,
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

  s.facilityTransfers.unshift(transfer);
  if (s.facilityTransfers.length > 500) s.facilityTransfers.length = 500;
  store.save();

  const client = getSupabaseAdminClient();
  if (client && !shipment.id.startsWith('shp_')) {
    try {
      await client.from('facility_transfers').insert({
        shipment_id: shipment.id,
        tracking_number: shipment.trackingNumber,
        action_type: params.actionType,
        from_facility_code: fromCode || null,
        to_facility_code: targetFac.code,
        performed_by_id: params.staffId.startsWith('usr_') ? null : params.staffId,
        performed_by_name: params.handlerName,
        notes: transfer.notes,
        occurred_at: nowIso,
      });
    } catch {
      // Non-fatal if migration 0002 hasn't been executed on Supabase yet
    }
  }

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
  const s = store.getState();
  const shipment = s.shipments.find((sh) => sh.trackingNumber.toUpperCase() === params.trackingNumber.toUpperCase());
  if (!shipment) {
    return { ok: false, error: 'Shipment not found.' };
  }
  if (shipment.status === 'Delivered') {
    return { ok: false, error: 'GPS tracking cannot be active after final delivery.' };
  }
  if (
    params.role === 'delivery_driver' &&
    shipment.assignedDriverId &&
    shipment.assignedDriverId !== params.driverId
  ) {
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

  shipment.driverGps = snapshot;
  shipment.updatedAt = snapshot.recordedAt;
  store.save();

  const client = getSupabaseAdminClient();
  if (client) {
    await client
      .from('shipments')
      .update({ driver_gps: snapshot })
      .eq('tracking_number', shipment.trackingNumber)
      .then(() => {});
  }

  return { ok: true, shipment };
}

export async function clearDriverGpsLocation(trackingNumber: string): Promise<boolean> {
  const s = store.getState();
  const shipment = s.shipments.find((sh) => sh.trackingNumber.toUpperCase() === trackingNumber.toUpperCase());
  if (!shipment) return false;
  shipment.driverGps = undefined;
  store.save();

  const client = getSupabaseAdminClient();
  if (client) {
    await client
      .from('shipments')
      .update({ driver_gps: null })
      .eq('tracking_number', shipment.trackingNumber)
      .then(() => {});
  }
  return true;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function syncCreatedShipmentToSupabase(shipment: ShipmentRecord): Promise<TrackingDataSource> {
  const client = getSupabaseAdminClient();
  if (!client || !UUID_REGEX.test(shipment.customerId)) {
    return 'local_demo_store';
  }
  try {
    const shipmentUuid = UUID_REGEX.test(shipment.id) ? shipment.id : crypto.randomUUID();
    const { error } = await client.from('shipments').insert({
      id: shipmentUuid,
      tracking_number: shipment.trackingNumber,
      barcode_payload: shipment.barcodePayload,
      customer_id: shipment.customerId,
      customer_email: shipment.customerEmail,
      sender_name: shipment.senderName,
      sender_company: shipment.senderCompany || null,
      sender_city: shipment.senderCity,
      sender_country: shipment.senderCountry,
      sender_address: shipment.senderAddress,
      sender_phone: shipment.senderPhone,
      recipient_name: shipment.recipientName,
      recipient_company: shipment.recipientCompany || null,
      recipient_city: shipment.recipientCity,
      recipient_country: shipment.recipientCountry,
      recipient_address: shipment.recipientAddress,
      recipient_phone: shipment.recipientPhone,
      origin_facility_code: shipment.originFacilityCode,
      destination_facility_code: shipment.destinationFacilityCode,
      current_facility_code: shipment.currentFacilityCode || shipment.originFacilityCode,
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
      total_cost_usd: shipment.totalCostUsd,
      incoterms: shipment.incoterms,
      status: shipment.status,
      current_location: shipment.currentLocation,
      estimated_delivery: shipment.estimatedDelivery,
      delivery_preferences: shipment.deliveryPreferences || null,
      carrier_integration_mode: 'NINECARGO Courier Network',
      is_demo_shipment: Boolean(shipment.isDemoShipment),
    });
    if (error) return 'local_demo_store';

    for (const ev of shipment.events) {
      await client.from('tracking_events').insert({
        shipment_id: shipmentUuid,
        tracking_number: shipment.trackingNumber,
        status: ev.status,
        location: ev.location,
        facility_code: ev.facilityCode || null,
        scan_method: ev.scanMethod || 'System Event',
        notes: ev.notes,
        handler: ev.handler,
        operator_role: ev.operatorRole || 'customer',
        occurred_at: ev.timestamp,
      });
    }
    return 'supabase_postgresql';
  } catch {
    return 'local_demo_store';
  }
}

export async function syncFacilityToSupabase(facility: FacilityRecord): Promise<void> {
  const client = getSupabaseAdminClient();
  if (!client) return;
  try {
    await client.from('facilities').upsert(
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
  } catch {
    // non-fatal if Supabase schema isn't migrated yet
  }
}
