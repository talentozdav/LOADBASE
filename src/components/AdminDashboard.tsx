import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  Building2,
  Camera,
  CheckCircle2,
  ClipboardList,
  Clock,
  DollarSign,
  Eye,
  EyeOff,
  Globe,
  LifeBuoy,
  MapPin,
  Navigation,
  Package,
  Plug,
  QrCode,
  Search,
  ShieldAlert,
  Truck,
  Users,
  X,
} from 'lucide-react';
import {
  EXTENDED_LIFECYCLE_STATUSES,
  SHIPMENT_STATUSES,
  type AuditLogRecord,
  type CargoManifestRecord,
  type ComplianceRule,
  type FacilityRecord,
  type FacilityTransferRecord,
  type FacilityType,
  type IntegrationStatus,
  type InvoiceRecord,
  type PickupRequestRecord,
  type PublicUserProfile,
  type ServiceRateConfig,
  type ShipmentRecord,
  type ShipmentStatus,
  type SupportTicketRecord,
  type UserRole,
  type ZoneMultiplierConfig,
} from '../types/logistics.ts';
import { apiRequest } from '../lib/api.ts';

interface AdminDashboardProps {
  user: PublicUserProfile;
  onBackToPublic: () => void;
}

type AdminTab =
  | 'driver_app'
  | 'tracking_management'
  | 'scanner'
  | 'operations'
  | 'facilities'
  | 'rates'
  | 'compliance'
  | 'pickups_tickets'
  | 'customers'
  | 'integrations'
  | 'audit';

interface AdminOverviewResponse {
  metrics: {
    totalShipments: number;
    inTransitCount: number;
    deliveredCount: number;
    totalCustomers: number;
    activeFacilities: number;
    openTickets: number;
    scheduledPickups: number;
    totalRevenueUsd: number;
    outstandingUsd: number;
  };
  facilities: FacilityRecord[];
  drivers: Array<{ id: string; fullName: string; email: string; facilityCode?: string }>;
  couriers?: Array<{ id: string; fullName: string; email: string; facilityCode?: string }>;
  staffMembers: Array<{
    id: string;
    fullName: string;
    email: string;
    role: UserRole;
    assignedFacilityCode?: string;
  }>;
  facilityTransfers: FacilityTransferRecord[];
  cargoManifests?: CargoManifestRecord[];
  facilityParcelCounts: Record<string, number>;
  rates: ServiceRateConfig[];
  zones: ZoneMultiplierConfig[];
  complianceRule: ComplianceRule;
  integrations: IntegrationStatus[];
  supabase?: {
    urlConfigured: boolean;
    anonKeyConfigured: boolean;
    serviceRoleConfigured: boolean;
    ready: boolean;
    authMode: string;
    storageMode: string;
    databaseMode: string;
  };
}

const ROLE_PORTAL_TITLES: Record<UserRole, string> = {
  super_admin: 'Operations Administrator Portal',
  operations_admin: 'Operations Administrator Portal',
  warehouse_staff: 'Warehouse & Hub Sorting Portal',
  collection_courier: 'Collection Courier Run Sheet',
  delivery_driver: 'NINECARGO Driver Delivery App',
  customer_support: 'Customer Support & Claims Desk',
  finance_officer: 'Finance, Tariffs & Ledger Portal',
  customer: 'Customer Portal',
};

const ROLE_ALLOWED_SCANS: Record<UserRole, ShipmentStatus[]> = {
  super_admin: [...SHIPMENT_STATUSES],
  operations_admin: [...SHIPMENT_STATUSES],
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
  collection_courier: ['Collection scheduled', 'Collected by NineCargo', 'Received at origin facility'],
  delivery_driver: ['Assigned to delivery driver', 'Out for delivery', 'Delivery attempted', 'Delivered'],
  customer_support: [],
  finance_officer: [],
  customer: [],
};

const FAILED_DELIVERY_REASONS = [
  'Recipient unavailable',
  'Business closed',
  'Address clarification required',
  'Access code / security gate required',
  'Weather or customs hold',
] as const;

export function AdminDashboard({ user, onBackToPublic }: AdminDashboardProps) {
  const defaultTab: AdminTab =
    user.role === 'delivery_driver'
      ? 'driver_app'
      : user.role === 'customer_support'
        ? 'pickups_tickets'
        : user.role === 'finance_officer'
          ? 'rates'
          : user.role === 'warehouse_staff' || user.role === 'collection_courier'
            ? 'scanner'
            : 'operations';

  const isFieldCourier = user.role === 'delivery_driver' || user.role === 'collection_courier';
  const [tab, setTab] = useState<AdminTab>(defaultTab);
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [facilities, setFacilities] = useState<FacilityRecord[]>([]);
  const [shipments, setShipments] = useState<ShipmentRecord[]>([]);
  const [driverAssignments, setDriverAssignments] = useState<{
    deliveries: ShipmentRecord[];
    pickups: PickupRequestRecord[];
  }>({ deliveries: [], pickups: [] });
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [pickups, setPickups] = useState<PickupRequestRecord[]>([]);
  const [tickets, setTickets] = useState<SupportTicketRecord[]>([]);
  const [customers, setCustomers] = useState<PublicUserProfile[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offlineSettlementRef, setOfflineSettlementRef] = useState<Record<string, string>>({});

  // Barcode / Camera Scanner Workbench state
  const allowedScanStatuses = ROLE_ALLOWED_SCANS[user.role] || [];
  const [scanForm, setScanForm] = useState({
    trackingNumber: 'LBZ-USEU-731044',
    status: (allowedScanStatuses[0] || 'Received at origin facility') as ShipmentStatus,
    facilityCode: user.assignedFacilityCode || 'FRA-HUB-01',
    scanMethod: 'Barcode Scan' as 'Barcode Scan' | 'QR Scan' | 'Camera Scan' | 'POD Signature',
    notes: '',
    internalNotes: '',
    failedDeliveryReason: '',
    exceptionMessage: '',
    assignedDriverId: '',
    assignedDriverName: '',
    signedBy: '',
    photoStoragePath: '',
    photoPreviewUrl: '',
  });

  // Inline Driver Delivery Attempt Panel
  const [attemptPanel, setAttemptPanel] = useState<{
    shipmentId: string;
    trackingNumber: string;
    facilityCode: string;
    reason: string;
    notes: string;
  } | null>(null);

  // Camera Scanner state
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraInfo, setCameraInfo] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // POD Signature Canvas state
  const sigCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);
  const [hasSignatureStroke, setHasSignatureStroke] = useState(false);
  const [podUploading, setPodUploading] = useState(false);

  // Driver GPS Opt-In state
  const [gpsConsent, setGpsConsent] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);

  // Facility Intake / Sort / Dispatch / Transfer Console state
  const [transferForm, setTransferForm] = useState({
    trackingNumber: 'LBZ-EUUS-849201',
    actionType: 'sorting' as FacilityTransferRecord['actionType'],
    fromFacilityCode: '',
    toFacilityCode: user.assignedFacilityCode || 'JFK-IDC-02',
    notes: '',
  });

  // Facility Creation form
  const [facForm, setFacForm] = useState({
    code: '',
    name: '',
    type: 'Origin Sorting Hub' as FacilityType,
    city: '',
    country: 'DE',
    address: '',
    operatingHours: '24/7 Sort & Dispatch',
  });

  // Staff Account Creation form (Super Admin)
  const [staffForm, setStaffForm] = useState({
    fullName: '',
    email: '',
    password: '',
    role: 'warehouse_staff' as UserRole,
    assignedFacilityCode: 'FRA-HUB-01',
  });

  // Linehaul Cargo Manifest form
  const [manifestForm, setManifestForm] = useState({
    transportMode: 'air_cargo' as CargoManifestRecord['transportMode'],
    carrierPartner: 'Lufthansa Cargo / Atlas Air',
    vesselOrFlightRef: '',
    originFacilityCode: user.assignedFacilityCode || 'FRA-HUB-01',
    destinationFacilityCode: 'JFK-IDC-02',
    trackingNumbersText: '',
    notes: '',
  });

  const [restrictedInput, setRestrictedInput] = useState('');
  const [prohibitedInput, setProhibitedInput] = useState('');
  const [testingIntegrationId, setTestingIntegrationId] = useState<string | null>(null);
  const [integrationTests, setIntegrationTests] = useState<
    Record<string, { ok: boolean; status: string; message: string; latencyMs: number }>
  >({});

  // Manual Shipment Tracking Management state
  const [trackingSearch, setTrackingSearch] = useState('');
  const [selectedTrackingShipment, setSelectedTrackingShipment] = useState<ShipmentRecord | null>(null);
  const [loadingTrackingDetail, setLoadingTrackingDetail] = useState(false);
  const [savingManualTrack, setSavingManualTrack] = useState(false);
  const [manualTrackForm, setManualTrackForm] = useState({
    trackingNumber: '',
    currentLocation: '',
    status: 'Shipment booking' as ShipmentStatus,
    estimatedArrivalDate: '',
    estimatedArrivalTime: '',
    publicNote: '',
    internalNote: '',
    publicVisible: true,
  });

  const splitIsoToUtcDateTime = (iso?: string): { date: string; time: string } => {
    if (!iso) return { date: '', time: '' };
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return { date: '', time: '' };
    const isoStr = parsed.toISOString();
    return {
      date: isoStr.slice(0, 10),
      time: isoStr.slice(11, 16),
    };
  };

  const populateManualTrackForm = (sh: ShipmentRecord) => {
    const eta = splitIsoToUtcDateTime(sh.estimatedDelivery);
    setManualTrackForm({
      trackingNumber: sh.trackingNumber,
      currentLocation: sh.currentLocation,
      status: sh.status,
      estimatedArrivalDate: eta.date,
      estimatedArrivalTime: eta.time,
      publicNote: '',
      internalNote: '',
      publicVisible: true,
    });
  };

  const handleOpenTrackingRecord = async (sh: ShipmentRecord) => {
    setSelectedTrackingShipment(sh);
    populateManualTrackForm(sh);
    setError(null);
    setLoadingTrackingDetail(true);
    try {
      const detail = await apiRequest<{ shipment: ShipmentRecord }>(
        `/api/admin/tracking/${encodeURIComponent(sh.trackingNumber)}`
      );
      if (detail.shipment) {
        setSelectedTrackingShipment(detail.shipment);
        populateManualTrackForm(detail.shipment);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load full tracking record.');
    } finally {
      setLoadingTrackingDetail(false);
    }
  };

  const handleSaveManualTracking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTrackForm.trackingNumber) return;
    setSavingManualTrack(true);
    setError(null);
    setBanner(null);
    try {
      const res = await apiRequest<{ shipment: ShipmentRecord; dataSource?: string }>(
        '/api/admin/tracking/update',
        {
          method: 'POST',
          body: JSON.stringify({
            trackingNumber: manualTrackForm.trackingNumber,
            currentLocation: manualTrackForm.currentLocation,
            status: manualTrackForm.status,
            estimatedArrivalDate: manualTrackForm.estimatedArrivalDate || undefined,
            estimatedArrivalTime: manualTrackForm.estimatedArrivalTime || undefined,
            publicNote: manualTrackForm.publicNote,
            internalNote: manualTrackForm.internalNote,
            publicVisible: manualTrackForm.publicVisible,
          }),
        }
      );
      setSelectedTrackingShipment(res.shipment);
      populateManualTrackForm(res.shipment);
      setBanner(
        `Tracking updated for ${res.shipment.trackingNumber}: "${res.shipment.status}" at ${res.shipment.currentLocation} (${
          manualTrackForm.publicVisible ? 'Publicly visible' : 'Internal staff only'
        }).`
      );
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save manual tracking update.');
    } finally {
      setSavingManualTrack(false);
    }
  };

  const handleTestIntegration = async (id: string) => {
    setTestingIntegrationId(id);
    setError(null);
    try {
      const res = await apiRequest<{ ok: boolean; status: string; message: string; latencyMs: number }>(
        `/api/admin/integrations/${encodeURIComponent(id)}/test`,
        { method: 'POST' }
      );
      setIntegrationTests((prev) => ({ ...prev, [id]: res }));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to test integration.');
    } finally {
      setTestingIntegrationId(null);
    }
  };

  const loadAdminData = async () => {
    setError(null);
    try {
      if (isFieldCourier) {
        const [drvRes, shpRes, facRes, pkRes] = await Promise.all([
          apiRequest<{ deliveries: ShipmentRecord[]; pickups: PickupRequestRecord[] }>('/api/driver/assignments'),
          apiRequest<{ shipments: ShipmentRecord[] }>('/api/shipments'),
          apiRequest<{ facilities: FacilityRecord[] }>('/api/facilities'),
          user.role === 'collection_courier'
            ? apiRequest<{ pickups: PickupRequestRecord[] }>('/api/pickups')
            : Promise.resolve({ pickups: [] as PickupRequestRecord[] }),
        ]);
        setDriverAssignments(drvRes);
        setShipments(shpRes.shipments);
        setFacilities(facRes.facilities);
        setPickups(pkRes.pickups);
        return;
      }

      const canReadCustomers = ['super_admin', 'operations_admin', 'finance_officer', 'customer_support'].includes(
        user.role
      );
      const canReadAudit = ['super_admin', 'operations_admin', 'finance_officer'].includes(user.role);

      const [ov, shpRes, invRes, pkRes, tktRes, custRes, audRes] = await Promise.all([
        apiRequest<AdminOverviewResponse>('/api/admin/overview'),
        apiRequest<{ shipments: ShipmentRecord[] }>('/api/shipments'),
        apiRequest<{ invoices: InvoiceRecord[] }>('/api/invoices'),
        apiRequest<{ pickups: PickupRequestRecord[] }>('/api/pickups'),
        apiRequest<{ tickets: SupportTicketRecord[] }>('/api/tickets'),
        canReadCustomers
          ? apiRequest<{ users: PublicUserProfile[] }>('/api/admin/customers')
          : Promise.resolve({ users: [] as PublicUserProfile[] }),
        canReadAudit
          ? apiRequest<{ auditLogs: AuditLogRecord[] }>('/api/admin/audit-logs')
          : Promise.resolve({ auditLogs: [] as AuditLogRecord[] }),
      ]);
      setOverview(ov);
      setFacilities(ov.facilities);
      setShipments(shpRes.shipments);
      setInvoices(invRes.invoices);
      setPickups(pkRes.pickups);
      setTickets(tktRes.tickets);
      setCustomers(custRes.users);
      setAuditLogs(audRes.auditLogs);
      setRestrictedInput(ov.complianceRule.restrictedCountries.join(', '));
      setProhibitedInput(ov.complianceRule.prohibitedKeywords.join(', '));

      if (['operations_admin', 'super_admin'].includes(user.role)) {
        const drvRes = await apiRequest<{
          deliveries: ShipmentRecord[];
          pickups: PickupRequestRecord[];
        }>('/api/driver/assignments');
        setDriverAssignments(drvRes);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load operations portal.');
    }
  };

  useEffect(() => {
    loadAdminData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Camera Barcode / QR Scanner lifecycle
  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraOpen(false);
  };

  useEffect(() => {
    if (!cameraOpen) return;
    let cancelled = false;
    let intervalId: number | undefined;

    const startCamera = async () => {
      setCameraInfo(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraInfo('Device camera API unavailable in this browser. Use a handheld scanner or manual entry.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        const BarcodeDetectorCtor = (
          window as unknown as {
            BarcodeDetector?: new (opts?: { formats?: string[] }) => {
              detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>>;
            };
          }
        ).BarcodeDetector;

        if (!BarcodeDetectorCtor) {
          setCameraInfo(
            'Camera stream active, but native BarcodeDetector is not supported by this browser. Focus the input below to scan with a wedge reader or enter the code.'
          );
          return;
        }

        const detector = new BarcodeDetectorCtor({
          formats: ['qr_code', 'code_128', 'code_39', 'ean_13'],
        });
        setCameraInfo('Point camera at a NINECARGO QR code or linear barcode...');
        intervalId = window.setInterval(async () => {
          if (!videoRef.current || videoRef.current.readyState < 2) return;
          try {
            const codes = await detector.detect(videoRef.current);
            const raw = codes[0]?.rawValue?.trim();
            if (raw) {
              setScanForm((prev) => ({
                ...prev,
                trackingNumber: raw,
                scanMethod: 'Camera Scan',
              }));
              setBanner(`Camera detected parcel barcode: ${raw}`);
              stopCamera();
            }
          } catch {
            // ignore transient frame read errors
          }
        }, 450);
      } catch (err: unknown) {
        setCameraInfo(
          err instanceof Error
            ? `Camera permission or hardware error: ${err.message}`
            : 'Unable to access camera.'
        );
      }
    };

    startCamera();
    return () => {
      cancelled = true;
      if (intervalId) window.clearInterval(intervalId);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [cameraOpen]);

  // POD Signature Canvas Helpers
  const clearSignatureCanvas = () => {
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasSignatureStroke(false);
  };

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = sigCanvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) * canvas.width) / rect.width,
      y: ((e.clientY - rect.top) * canvas.height) / rect.height,
    };
  };

  const handleSigPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pt = getCanvasPoint(e);
    ctx.strokeStyle = '#0B1F3A';
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    isDrawingRef.current = true;
    setHasSignatureStroke(true);
  };

  const handleSigPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !sigCanvasRef.current) return;
    const ctx = sigCanvasRef.current.getContext('2d');
    if (!ctx) return;
    const pt = getCanvasPoint(e);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  };

  const handleSigPointerUp = () => {
    isDrawingRef.current = false;
  };

  const handlePodPhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const targetShipment = shipments.find(
      (sh) => sh.trackingNumber.toUpperCase() === scanForm.trackingNumber.trim().toUpperCase()
    );
    if (!targetShipment) {
      setError('Select or enter a valid parcel tracking number before attaching a POD photo.');
      return;
    }
    setPodUploading(true);
    setError(null);
    try {
      const fullDataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.readAsDataURL(file);
      });
      const commaIdx = fullDataUrl.indexOf(',');
      const base64Data = commaIdx >= 0 ? fullDataUrl.slice(commaIdx + 1) : fullDataUrl;

      const inlinePreview =
        fullDataUrl.length < 550_000 && /^data:image\/(png|jpeg|webp);base64,/.test(fullDataUrl)
          ? fullDataUrl
          : '';

      try {
        const up = await apiRequest<{ path: string }>('/api/documents/upload', {
          method: 'POST',
          body: JSON.stringify({
            shipmentId: targetShipment.id,
            bucket: 'loadbaze-shipment-images',
            contentType: file.type || 'image/jpeg',
            filename: file.name,
            base64Data,
          }),
        });
        setScanForm((prev) => ({
          ...prev,
          photoStoragePath: up.path,
          photoPreviewUrl: inlinePreview,
        }));
        setBanner(`POD photograph uploaded to Supabase Storage (${up.path}).`);
      } catch {
        if (inlinePreview) {
          setScanForm((prev) => ({
            ...prev,
            photoStoragePath: `local-pod/${targetShipment.trackingNumber}/${file.name}`,
            photoPreviewUrl: inlinePreview,
          }));
          setBanner(
            'POD photograph attached to parcel proof-of-delivery record (Supabase Storage credentials unset).'
          );
        } else {
          setError(
            'Image exceeds 400 KB inline preview limit and Supabase Storage is unconfigured. Select a smaller photo or capture signature.'
          );
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to attach POD photo.');
    } finally {
      setPodUploading(false);
    }
  };

  const handleBarcodeScan = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBanner(null);
    try {
      const signatureDataUrl =
        scanForm.status === 'Delivered' && hasSignatureStroke && sigCanvasRef.current
          ? sigCanvasRef.current.toDataURL('image/png')
          : undefined;

      const res = await apiRequest<{ shipment: ShipmentRecord; dataSource?: string }>('/api/staff/scan', {
        method: 'POST',
        body: JSON.stringify({
          ...scanForm,
          failedDeliveryReason:
            scanForm.status === 'Delivery attempted'
              ? scanForm.failedDeliveryReason || FAILED_DELIVERY_REASONS[0]
              : scanForm.failedDeliveryReason,
          signatureDataUrl,
        }),
      });
      setBanner(
        `Scan recorded for ${res.shipment.trackingNumber}: "${res.shipment.status}" at ${scanForm.facilityCode}.`
      );
      setScanForm((prev) => ({
        ...prev,
        notes: '',
        internalNotes: '',
        failedDeliveryReason: '',
        exceptionMessage: '',
        signedBy: '',
        photoStoragePath: '',
        photoPreviewUrl: '',
      }));
      clearSignatureCanvas();
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Barcode scan rejected.');
    }
  };

  const handleCreateManifest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBanner(null);
    try {
      const trackingNumbers = manifestForm.trackingNumbersText
        .split(/[\s,;]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const res = await apiRequest<{ manifest: CargoManifestRecord }>('/api/admin/manifests', {
        method: 'POST',
        body: JSON.stringify({
          transportMode: manifestForm.transportMode,
          carrierPartner: manifestForm.carrierPartner,
          vesselOrFlightRef: manifestForm.vesselOrFlightRef,
          originFacilityCode: manifestForm.originFacilityCode,
          destinationFacilityCode: manifestForm.destinationFacilityCode,
          trackingNumbers,
          notes: manifestForm.notes,
        }),
      });
      setBanner(`Linehaul cargo manifest ${res.manifest.manifestCode} staged (${trackingNumbers.length} parcels).`);
      setManifestForm((prev) => ({ ...prev, vesselOrFlightRef: '', trackingNumbersText: '', notes: '' }));
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create cargo manifest.');
    }
  };

  const handleOfflineSettlement = async (inv: InvoiceRecord, method: 'wire' | 'net30') => {
    setError(null);
    setBanner(null);
    const reference = (offlineSettlementRef[inv.id] || '').trim() || `${method.toUpperCase()}-${inv.invoiceNumber}`;
    try {
      await apiRequest(`/api/admin/invoices/${inv.id}/settle-offline`, {
        method: 'POST',
        body: JSON.stringify({ method, reference }),
      });
      setBanner(`Invoice ${inv.invoiceNumber} settled via ${method.toUpperCase()} (${reference}).`);
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to settle invoice.');
    }
  };

  const handleDriverQuickStatus = async (
    shipment: ShipmentRecord,
    nextStatus: 'Out for delivery' | 'Delivery attempted',
    failedReason?: string,
    notes?: string
  ) => {
    setError(null);
    setBanner(null);
    try {
      await apiRequest(`/api/admin/shipments/${shipment.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: nextStatus,
          facilityCode: shipment.currentFacilityCode || shipment.destinationFacilityCode,
          failedDeliveryReason: failedReason || undefined,
          notes:
            notes ||
            (nextStatus === 'Out for delivery'
              ? `Driver ${user.fullName} started final-mile route.`
              : `Delivery attempted: ${failedReason}`),
        }),
      });
      setBanner(`${shipment.trackingNumber} updated to "${nextStatus}".`);
      setAttemptPanel(null);
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to update delivery status.');
    }
  };

  const handleFacilityTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBanner(null);
    try {
      const res = await apiRequest<{ transfer: FacilityTransferRecord; shipment: ShipmentRecord }>(
        '/api/admin/facilities/transfer',
        {
          method: 'POST',
          body: JSON.stringify(transferForm),
        }
      );
      setBanner(
        `Facility operation "${res.transfer.actionType}" recorded for ${res.shipment.trackingNumber} → ${res.transfer.toFacilityCode}.`
      );
      setTransferForm((prev) => ({ ...prev, notes: '' }));
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Facility operation failed.');
    }
  };

  const handleAssignStaffFacility = async (staffId: string, facilityCode: string) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/staff/${staffId}/facility`, {
        method: 'PATCH',
        body: JSON.stringify({ facilityCode }),
      });
      setBanner(`Staff facility assignment updated to ${facilityCode || 'Unassigned'}.`);
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Staff facility assignment failed.');
    }
  };

  const handlePublishGpsCheckin = async () => {
    if (!gpsConsent) {
      setError('Enable the driver GPS opt-in consent toggle before sharing coordinates.');
      return;
    }
    if (!navigator.geolocation) {
      setError('Geolocation is not supported in this browser.');
      return;
    }
    setGpsBusy(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          await apiRequest('/api/driver/gps-checkin', {
            method: 'POST',
            body: JSON.stringify({
              trackingNumber: scanForm.trackingNumber,
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              accuracyMeters: pos.coords.accuracy || 25,
              consentGranted: true,
            }),
          });
          setBanner(
            `Opt-in GPS check-in published for ${scanForm.trackingNumber} (coarsened on customer view & auto-cleared on delivery).`
          );
          await loadAdminData();
        } catch (err: unknown) {
          setError(err instanceof Error ? err.message : 'Failed to publish GPS check-in.');
        } finally {
          setGpsBusy(false);
        }
      },
      (geoErr) => {
        setGpsBusy(false);
        setError(`Location permission denied or unavailable: ${geoErr.message}`);
      },
      { enableHighAccuracy: false, timeout: 10_000 }
    );
  };

  const handleRevokeGpsCheckin = async () => {
    setGpsBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/driver/gps-checkin/${encodeURIComponent(scanForm.trackingNumber)}`, {
        method: 'DELETE',
      });
      setGpsConsent(false);
      setBanner(`Driver GPS data cleared and revoked for ${scanForm.trackingNumber}.`);
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to clear GPS snapshot.');
    } finally {
      setGpsBusy(false);
    }
  };

  const handleAssignDriver = async (shipmentId: string, driverId: string) => {
    if (!driverId) return;
    setError(null);
    try {
      await apiRequest(`/api/admin/shipments/${shipmentId}/assign`, {
        method: 'PATCH',
        body: JSON.stringify({ driverId }),
      });
      setBanner('Final-mile driver assigned and tracking event logged.');
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Driver assignment failed.');
    }
  };

  const handleCreateFacility = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/admin/facilities', {
        method: 'POST',
        body: JSON.stringify(facForm),
      });
      setFacForm({
        code: '',
        name: '',
        type: 'Origin Sorting Hub',
        city: '',
        country: 'DE',
        address: '',
        operatingHours: '24/7 Sort & Dispatch',
      });
      setBanner('Facility added to courier network.');
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to create facility.');
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify(staffForm),
      });
      setStaffForm({
        fullName: '',
        email: '',
        password: '',
        role: 'warehouse_staff',
        assignedFacilityCode: 'FRA-HUB-01',
      });
      setBanner('Internal staff account provisioned.');
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to provision staff user.');
    }
  };

  const handleSaveRate = async (rate: ServiceRateConfig) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/rates/${rate.id}`, {
        method: 'PUT',
        body: JSON.stringify(rate),
      });
      setBanner(`Updated tariff for ${rate.name}.`);
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update tariff.');
    }
  };

  const handleSaveCompliance = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/admin/compliance', {
        method: 'PUT',
        body: JSON.stringify({
          restrictedCountries: restrictedInput
            .split(',')
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean),
          prohibitedKeywords: prohibitedInput
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
        }),
      });
      setBanner('Global customs & prohibited-goods policy updated.');
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save compliance policy.');
    }
  };

  const handleUpdateUserRole = async (targetId: string, role: UserRole, discount: number) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/users/${targetId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role, negotiatedDiscountPct: discount }),
      });
      setBanner('User role & discount updated.');
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Role update failed.');
    }
  };

  // Role-gated navigation tabs
  const allTabs: Array<{ id: AdminTab; label: string; icon: typeof Package; roles: UserRole[] }> = [
    {
      id: 'driver_app',
      label: 'Driver Delivery App',
      icon: Navigation,
      roles: ['delivery_driver', 'operations_admin', 'super_admin'],
    },
    {
      id: 'tracking_management',
      label: 'Tracking Management',
      icon: ClipboardList,
      roles: ['super_admin', 'operations_admin', 'warehouse_staff'],
    },
    {
      id: 'scanner',
      label:
        user.role === 'delivery_driver'
          ? 'POD & Barcode Scanner'
          : user.role === 'collection_courier'
            ? 'Collection Scanner'
            : 'Barcode Scan Workbench',
      icon: QrCode,
      roles: ['super_admin', 'operations_admin', 'warehouse_staff', 'collection_courier', 'delivery_driver'],
    },
    {
      id: 'operations',
      label: 'All Parcels & Dispatch',
      icon: Package,
      roles: ['super_admin', 'operations_admin', 'warehouse_staff', 'customer_support'],
    },
    {
      id: 'facilities',
      label: 'Facility Network',
      icon: Building2,
      roles: ['super_admin', 'operations_admin', 'warehouse_staff'],
    },
    {
      id: 'pickups_tickets',
      label:
        user.role === 'collection_courier'
          ? 'Pickup Run Sheet'
          : 'Collections & Support',
      icon: user.role === 'collection_courier' ? Truck : LifeBuoy,
      roles: ['super_admin', 'operations_admin', 'collection_courier', 'customer_support'],
    },
    {
      id: 'rates',
      label: 'Rates & Billing',
      icon: DollarSign,
      roles: ['super_admin', 'operations_admin', 'finance_officer'],
    },
    {
      id: 'compliance',
      label: 'Customs & Compliance',
      icon: ShieldAlert,
      roles: ['super_admin', 'operations_admin'],
    },
    {
      id: 'customers',
      label: 'Staff, Drivers & RBAC',
      icon: Users,
      roles: ['super_admin', 'operations_admin', 'finance_officer', 'customer_support'],
    },
    {
      id: 'integrations',
      label: 'Infrastructure & Integrations',
      icon: Plug,
      roles: ['super_admin', 'operations_admin'],
    },
    {
      id: 'audit',
      label: 'Security Audit Logs',
      icon: Activity,
      roles: ['super_admin', 'operations_admin', 'finance_officer'],
    },
  ];

  const navItems = allTabs.filter((t) => t.roles.includes(user.role));

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-slate-50 flex flex-col lg:flex-row">
      <aside className="w-full lg:w-64 bg-[#0B1F3A] text-white shrink-0 p-4 lg:p-5 space-y-6">
        <div className="space-y-1 pb-4 border-b border-white/15">
          <div className="text-xs text-slate-300 uppercase tracking-wider">
            {ROLE_PORTAL_TITLES[user.role]}
          </div>
          <div className="font-display font-bold text-base truncate">{user.fullName}</div>
          <div className="text-xs font-mono text-emerald-300">Role: {user.role}</div>
          {user.assignedFacilityCode && (
            <div className="text-xs font-mono text-slate-300">Facility: {user.assignedFacilityCode}</div>
          )}
        </div>

        <nav className="flex lg:flex-col gap-1 overflow-x-auto pb-2 lg:pb-0">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex items-center gap-2.5 px-3 py-2.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active ? 'bg-[#EA580C] text-white' : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="hidden lg:block pt-4 border-t border-white/15">
          <button
            type="button"
            onClick={onBackToPublic}
            className="text-xs text-slate-300 hover:text-white underline cursor-pointer"
          >
            ← Public Website
          </button>
        </div>
      </aside>

      <main className="flex-1 p-5 sm:p-8 max-w-[1200px] space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <div className="text-xs text-slate-500">
              {ROLE_PORTAL_TITLES[user.role]} / {navItems.find((n) => n.id === tab)?.label}
            </div>
            <h1 className="text-2xl font-display font-bold text-[#0B1F3A]">
              {navItems.find((n) => n.id === tab)?.label}
            </h1>
          </div>
          {overview && ['super_admin', 'operations_admin', 'finance_officer'].includes(user.role) && (
            <div className="flex items-center gap-6 text-xs font-mono tabular-nums">
              <div>
                <span className="text-slate-500 block">Settled Revenue</span>
                <span className="text-sm font-bold text-emerald-700">${overview.metrics.totalRevenueUsd.toFixed(2)}</span>
              </div>
              <div>
                <span className="text-slate-500 block">Outstanding</span>
                <span className="text-sm font-bold text-[#EA580C]">${overview.metrics.outstandingUsd.toFixed(2)}</span>
              </div>
            </div>
          )}
        </div>

        {banner && (
          <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-md text-sm text-emerald-900 flex items-center justify-between">
            <span>{banner}</span>
            <button type="button" onClick={() => setBanner(null)} className="text-xs underline cursor-pointer">
              Dismiss
            </button>
          </div>
        )}
        {error && (
          <div className="p-3.5 bg-red-50 border border-red-200 rounded-md text-sm text-red-800">{error}</div>
        )}

        {/* TAB: DEDICATED DRIVER DELIVERY APP */}
        {tab === 'driver_app' && (
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                  Final-Mile Route Sheet & Delivery Actions
                </h2>
                <p className="text-xs text-slate-600">
                  Assigned final-mile stops across Europe, the United States, and Canada. Launch Out for delivery, log structured failed-delivery attempts, or capture recipient signature and POD photo.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTab('scanner')}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5 text-[#EA580C]" />
                <span>Open Camera & POD Terminal</span>
              </button>
            </div>

            {driverAssignments.deliveries.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-600">
                No final-mile deliveries currently queued for your account.
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {driverAssignments.deliveries.map((s) => (
                  <div
                    key={s.id}
                    className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="font-mono text-sm font-bold text-[#0B1F3A]">
                            {s.trackingNumber}
                          </div>
                          <div className="text-xs font-mono text-slate-500">
                            {s.originFacilityCode} → {s.destinationFacilityCode} ·{' '}
                            {s.actualWeightKg} kg
                          </div>
                        </div>
                        <span
                          className={`text-xs font-semibold ${
                            s.status === 'Delivered'
                              ? 'text-emerald-700'
                              : s.status === 'Delivery attempted'
                                ? 'text-amber-700'
                                : 'text-[#1D4ED8]'
                          }`}
                        >
                          {s.status}
                        </span>
                      </div>

                      <div className="p-3 bg-slate-50 border border-slate-200 rounded text-xs space-y-1">
                        <div className="font-semibold text-[#0B1F3A]">
                          {s.recipientCompany || s.recipientName} · {s.recipientPhone}
                        </div>
                        <div className="text-slate-700">
                          {s.recipientAddress}, {s.recipientCity} ({s.recipientCountry})
                        </div>
                        <div className="text-slate-500 flex flex-wrap gap-x-3 gap-y-0.5 pt-1">
                          {s.deliveryPreferences?.preferredWindow && (
                            <span>Window: {s.deliveryPreferences.preferredWindow}</span>
                          )}
                          <span>
                            {s.deliveryPreferences?.signatureRequired !== false
                              ? 'Signature Required'
                              : 'No Signature Req.'}
                          </span>
                          {s.deliveryPreferences?.safeDropAllowed && <span>Safe-Drop Authorized</span>}
                        </div>
                        {s.deliveryPreferences?.deliveryInstructions && (
                          <div className="text-[#0B1F3A] pt-1">
                            Note: {s.deliveryPreferences.deliveryInstructions}
                          </div>
                        )}
                      </div>

                      {s.failedDeliveryReason && (
                        <div className="p-2.5 bg-amber-50 border border-amber-200 rounded text-xs text-amber-900 flex items-center gap-2">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          <span>Last Attempt: {s.failedDeliveryReason}</span>
                        </div>
                      )}
                    </div>

                    <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
                      {s.status !== 'Delivered' && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleDriverQuickStatus(s, 'Out for delivery')}
                            className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded cursor-pointer"
                          >
                            Out for delivery
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setAttemptPanel({
                                shipmentId: s.id,
                                trackingNumber: s.trackingNumber,
                                facilityCode: s.currentFacilityCode || s.destinationFacilityCode,
                                reason: FAILED_DELIVERY_REASONS[0],
                                notes: '',
                              })
                            }
                            className="px-3 py-1.5 text-xs font-semibold text-amber-800 border border-amber-300 bg-amber-50 hover:bg-amber-100 rounded cursor-pointer"
                          >
                            Report Attempt
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setScanForm((prev) => ({
                                ...prev,
                                trackingNumber: s.trackingNumber,
                                status: 'Delivered',
                                facilityCode: s.currentFacilityCode || s.destinationFacilityCode,
                                scanMethod: 'POD Signature',
                                signedBy: s.recipientName,
                              }));
                              setTab('scanner');
                            }}
                            className="px-3 py-1.5 text-xs font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded cursor-pointer"
                          >
                            Capture POD & Deliver
                          </button>
                        </>
                      )}
                      {s.status === 'Delivered' && (
                        <div className="text-xs text-emerald-700 font-medium flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            Delivered{' '}
                            {s.proofOfDelivery?.signedBy ? `· Signed by ${s.proofOfDelivery.signedBy}` : ''}
                          </span>
                        </div>
                      )}
                    </div>

                    {attemptPanel && attemptPanel.shipmentId === s.id && (
                      <div className="p-3 bg-amber-50/70 border border-amber-200 rounded space-y-2.5 text-xs">
                        <div className="font-semibold text-[#0B1F3A]">
                          Log Failed Delivery Attempt ({s.trackingNumber})
                        </div>
                        <select
                          value={attemptPanel.reason}
                          onChange={(e) =>
                            setAttemptPanel({ ...attemptPanel, reason: e.target.value })
                          }
                          className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
                        >
                          {FAILED_DELIVERY_REASONS.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          placeholder="Driver details (gate code, notice left, reattempt schedule)..."
                          value={attemptPanel.notes}
                          onChange={(e) =>
                            setAttemptPanel({ ...attemptPanel, notes: e.target.value })
                          }
                          className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              handleDriverQuickStatus(
                                s,
                                'Delivery attempted',
                                attemptPanel.reason,
                                attemptPanel.notes || `Delivery attempted: ${attemptPanel.reason}`
                              )
                            }
                            className="px-3 py-1.5 font-semibold text-white bg-[#EA580C] rounded cursor-pointer"
                          >
                            Submit Attempt & Notify Customer
                          </button>
                          <button
                            type="button"
                            onClick={() => setAttemptPanel(null)}
                            className="px-3 py-1.5 text-slate-600 border border-slate-300 rounded bg-white cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB: MANUAL SHIPMENT TRACKING MANAGEMENT */}
        {tab === 'tracking_management' && (() => {
          const query = trackingSearch.trim().toLowerCase();
          const matchingShipments = shipments.filter((sh) => {
            if (!query) return true;
            return (
              sh.trackingNumber.toLowerCase().includes(query) ||
              sh.senderName.toLowerCase().includes(query) ||
              (sh.senderCompany || '').toLowerCase().includes(query) ||
              sh.customerEmail.toLowerCase().includes(query) ||
              sh.recipientName.toLowerCase().includes(query) ||
              (sh.recipientCompany || '').toLowerCase().includes(query) ||
              sh.currentLocation.toLowerCase().includes(query)
            );
          });

          const sortedHistory = selectedTrackingShipment
            ? [...selectedTrackingShipment.events].sort(
                (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
              )
            : [];

          return (
            <div className="space-y-6">
              {/* Search & Shipment Selector */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                      Shipment Search & Tracking Directory
                    </h2>
                    <p className="text-xs text-slate-600">
                      Search by tracking number, customer name or email, or recipient to inspect full tracking history and publish manual updates.
                    </p>
                  </div>
                  <div className="text-xs font-mono text-slate-500 tabular-nums whitespace-nowrap">
                    Showing {matchingShipments.length} of {shipments.length} shipments
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={trackingSearch}
                      onChange={(e) => setTrackingSearch(e.target.value)}
                      placeholder="Search tracking number (e.g. LBZ-EUUS-849201), customer name, or recipient..."
                      aria-label="Search shipments for tracking management"
                      className="w-full h-10 pl-9 pr-3 text-sm bg-slate-50 border border-slate-300 rounded-md text-slate-900"
                    />
                  </div>
                  {trackingSearch && (
                    <button
                      type="button"
                      onClick={() => setTrackingSearch('')}
                      className="px-3.5 h-10 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                    >
                      Clear Search
                    </button>
                  )}
                </div>

                {matchingShipments.length === 0 ? (
                  <div className="p-6 border border-slate-200 rounded-md text-center text-sm text-slate-600">
                    No shipments matched "{trackingSearch}". Clear the search filter or verify the tracking reference.
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 rounded-md max-h-[300px] overflow-y-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                        <tr>
                          <th className="py-2.5 px-3 font-semibold">Tracking #</th>
                          <th className="py-2.5 px-3 font-semibold">Customer & Recipient</th>
                          <th className="py-2.5 px-3 font-semibold">Status</th>
                          <th className="py-2.5 px-3 font-semibold">Current Location</th>
                          <th className="py-2.5 px-3 font-semibold">Est. Delivery</th>
                          <th className="py-2.5 px-3 font-semibold text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {matchingShipments.map((sh) => {
                          const isSelected = selectedTrackingShipment?.trackingNumber === sh.trackingNumber;
                          const statusColor =
                            sh.status === 'Delivered'
                              ? 'text-[#16A34A]'
                              : sh.status === 'Customs Hold' ||
                                  sh.status === 'Shipment Delayed' ||
                                  sh.status === 'Delivery attempted' ||
                                  sh.status === 'Pickup Failed'
                                ? 'text-[#D97706]'
                                : sh.status === 'Shipment Damaged' ||
                                    sh.status === 'Shipment Lost' ||
                                    sh.status === 'Cancelled'
                                  ? 'text-[#DC2626]'
                                  : 'text-[#1D4ED8]';
                          return (
                            <tr
                              key={sh.id}
                              className={isSelected ? 'bg-orange-50/50' : 'hover:bg-slate-50'}
                            >
                              <td className="py-2.5 px-3 font-mono font-bold text-[#0B1F3A] whitespace-nowrap">
                                {sh.trackingNumber}
                              </td>
                              <td className="py-2.5 px-3 text-slate-700">
                                <div className="font-medium text-slate-900">
                                  {sh.senderName} → {sh.recipientName}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {sh.customerEmail} · {sh.recipientCity} ({sh.recipientCountry})
                                </div>
                              </td>
                              <td className={`py-2.5 px-3 font-semibold whitespace-nowrap ${statusColor}`}>
                                {sh.status}
                              </td>
                              <td className="py-2.5 px-3 text-slate-700">{sh.currentLocation}</td>
                              <td className="py-2.5 px-3 font-mono text-slate-600 tabular-nums whitespace-nowrap">
                                {new Date(sh.estimatedDelivery).toLocaleString(undefined, {
                                  dateStyle: 'short',
                                  timeStyle: 'short',
                                })}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => handleOpenTrackingRecord(sh)}
                                  className={`px-3 py-1.5 text-xs font-semibold rounded cursor-pointer ${
                                    isSelected
                                      ? 'bg-[#EA580C] text-white'
                                      : 'bg-[#0B1F3A] hover:bg-[#102A43] text-white'
                                  }`}
                                >
                                  {isSelected ? 'Selected' : 'Open Tracking'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Selected Shipment Tracking Detail & Manual Update Form */}
              {!selectedTrackingShipment ? (
                <div className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <h3 className="text-sm font-display font-bold text-[#0B1F3A]">
                      Select a Shipment to Manage Tracking
                    </h3>
                    <p className="text-xs text-slate-600">
                      Click "Open Tracking" on any shipment row above to view its complete tracking timeline and post a manual update.
                    </p>
                  </div>
                  {matchingShipments[0] && (
                    <button
                      type="button"
                      onClick={() => handleOpenTrackingRecord(matchingShipments[0])}
                      className="px-4 py-2 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Open First Shipment ({matchingShipments[0].trackingNumber})
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-6">
                  {/* Selected Shipment Summary Strip */}
                  <div className="bg-white border border-slate-200 rounded-lg p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 text-xs">
                    <div>
                      <span className="text-slate-500 block">Tracking Number</span>
                      <span className="font-mono text-sm font-bold text-[#0B1F3A]">
                        {selectedTrackingShipment.trackingNumber}
                      </span>
                      <span className="text-[11px] text-slate-500 block mt-0.5">
                        {selectedTrackingShipment.senderCity} ({selectedTrackingShipment.senderCountry}) →{' '}
                        {selectedTrackingShipment.recipientCity} ({selectedTrackingShipment.recipientCountry})
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Customer / Recipient</span>
                      <span className="font-semibold text-slate-900 block">
                        {selectedTrackingShipment.senderName}
                      </span>
                      <span className="text-slate-600 block">
                        To: {selectedTrackingShipment.recipientName}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Current Status</span>
                      <span className="font-semibold text-[#1D4ED8] text-sm block">
                        {selectedTrackingShipment.status}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Current Location</span>
                      <span className="font-medium text-slate-800 block">
                        {selectedTrackingShipment.currentLocation}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Estimated Arrival (UTC)</span>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums block">
                        {new Date(selectedTrackingShipment.estimatedDelivery).toLocaleString(undefined, {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                          timeZone: 'UTC',
                        })}{' '}
                        UTC
                      </span>
                      <span className="text-[11px] text-slate-500 font-mono tabular-nums block">
                        Updated{' '}
                        {new Date(selectedTrackingShipment.updatedAt).toLocaleString(undefined, {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        })}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                    {/* Manual Tracking Update Form */}
                    <form
                      onSubmit={handleSaveManualTracking}
                      className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-4"
                    >
                      <div className="border-b border-slate-100 pb-3">
                        <h3 className="text-base font-display font-bold text-[#0B1F3A]">
                          Manual Tracking Update
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Updates shipment status, location, ETA, and inserts a tracking event for {user.fullName}.
                        </p>
                      </div>

                      <div>
                        <label
                          htmlFor="mt-tracking-number"
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          Tracking Number (Read-Only)
                        </label>
                        <input
                          id="mt-tracking-number"
                          type="text"
                          readOnly
                          value={manualTrackForm.trackingNumber}
                          className="w-full h-10 px-3 text-sm font-mono bg-slate-100 text-slate-700 border border-slate-300 rounded-md cursor-not-allowed"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="mt-current-location"
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          Current Location
                        </label>
                        <input
                          id="mt-current-location"
                          type="text"
                          required
                          value={manualTrackForm.currentLocation}
                          onChange={(e) =>
                            setManualTrackForm({ ...manualTrackForm, currentLocation: e.target.value })
                          }
                          placeholder="e.g. Frankfurt CargoCity Hub (DE)"
                          className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="mt-status"
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          Shipment Status (Supabase Enum)
                        </label>
                        <select
                          id="mt-status"
                          value={manualTrackForm.status}
                          onChange={(e) =>
                            setManualTrackForm({
                              ...manualTrackForm,
                              status: e.target.value as ShipmentStatus,
                            })
                          }
                          className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                        >
                          <optgroup label="Core 15 Courier Stages">
                            {SHIPMENT_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Extended Lifecycle & Exception Stages">
                            {EXTENDED_LIFECYCLE_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </optgroup>
                        </select>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label
                            htmlFor="mt-eta-date"
                            className="block text-xs font-medium text-slate-700 mb-1"
                          >
                            Estimated Arrival Date
                          </label>
                          <input
                            id="mt-eta-date"
                            type="date"
                            value={manualTrackForm.estimatedArrivalDate}
                            onChange={(e) =>
                              setManualTrackForm({
                                ...manualTrackForm,
                                estimatedArrivalDate: e.target.value,
                              })
                            }
                            className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="mt-eta-time"
                            className="block text-xs font-medium text-slate-700 mb-1"
                          >
                            Estimated Arrival Time (UTC)
                          </label>
                          <input
                            id="mt-eta-time"
                            type="time"
                            value={manualTrackForm.estimatedArrivalTime}
                            onChange={(e) =>
                              setManualTrackForm({
                                ...manualTrackForm,
                                estimatedArrivalTime: e.target.value,
                              })
                            }
                            className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                          />
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="mt-public-note"
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          Public Tracking Update / Note
                        </label>
                        <textarea
                          id="mt-public-note"
                          rows={2}
                          value={manualTrackForm.publicNote}
                          onChange={(e) =>
                            setManualTrackForm({ ...manualTrackForm, publicNote: e.target.value })
                          }
                          placeholder="Customer-visible status update (e.g. Cleared export inspection and loaded on transatlantic flight)."
                          className="w-full p-2.5 text-sm border border-slate-300 rounded-md"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="mt-internal-note"
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          Internal Staff Note (Not visible to customers)
                        </label>
                        <textarea
                          id="mt-internal-note"
                          rows={2}
                          value={manualTrackForm.internalNote}
                          onChange={(e) =>
                            setManualTrackForm({ ...manualTrackForm, internalNote: e.target.value })
                          }
                          placeholder="Private operations note (bay # / broker ref / hold escalation)..."
                          className="w-full p-2.5 text-sm border border-slate-300 rounded-md bg-slate-50"
                        />
                      </div>

                      <div className="p-3 border border-slate-200 rounded-md bg-slate-50 flex items-center justify-between gap-3">
                        <div className="flex items-start gap-2.5 text-xs">
                          {manualTrackForm.publicVisible ? (
                            <Eye className="w-4 h-4 text-[#16A34A] shrink-0 mt-0.5" />
                          ) : (
                            <EyeOff className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                          )}
                          <div>
                            <div className="font-semibold text-[#0B1F3A]">
                              {manualTrackForm.publicVisible
                                ? 'Update Visible to Customer'
                                : 'Internal History Only (Hidden)'}
                            </div>
                            <div className="text-slate-500">
                              {manualTrackForm.publicVisible
                                ? 'Event will appear on public & customer tracking timelines.'
                                : 'Event is hidden from public tracking and customer timelines.'}
                            </div>
                          </div>
                        </div>
                        <input
                          id="mt-public-visible"
                          type="checkbox"
                          aria-label="Update visibility toggle"
                          checked={manualTrackForm.publicVisible}
                          onChange={(e) =>
                            setManualTrackForm({
                              ...manualTrackForm,
                              publicVisible: e.target.checked,
                            })
                          }
                          className="w-4 h-4 cursor-pointer shrink-0"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={savingManualTrack}
                        className="w-full h-11 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer disabled:opacity-60"
                      >
                        {savingManualTrack ? 'Saving Tracking Update...' : 'Save Tracking Update'}
                      </button>
                    </form>

                    {/* Complete Tracking History (Includes Internal & Hidden Staff Updates) */}
                    <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                      <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
                        <div>
                          <h3 className="text-base font-display font-bold text-[#0B1F3A]">
                            Complete Tracking History ({sortedHistory.length})
                          </h3>
                          <p className="text-xs text-slate-500">
                            Newest updates first · Includes public events, hidden updates, and internal staff notes.
                          </p>
                        </div>
                        {loadingTrackingDetail && (
                          <span className="text-xs text-slate-500 flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5" /> Syncing...
                          </span>
                        )}
                      </div>

                      {sortedHistory.length === 0 ? (
                        <p className="text-xs text-slate-500 py-4">No tracking events recorded yet.</p>
                      ) : (
                        <div className="divide-y divide-slate-100 max-h-[640px] overflow-y-auto">
                          {sortedHistory.map((ev) => {
                            const isPublic = ev.publicVisible !== false;
                            return (
                              <div key={ev.id} className="py-3.5 space-y-1.5 text-xs">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <span className="font-semibold text-sm text-[#0B1F3A]">
                                      {ev.status}
                                    </span>
                                    <span className="text-slate-300">·</span>
                                    <span
                                      className={`font-mono font-semibold uppercase text-[11px] ${
                                        isPublic ? 'text-[#16A34A]' : 'text-[#D97706]'
                                      }`}
                                    >
                                      {isPublic ? 'Public' : 'Internal Only'}
                                    </span>
                                  </div>
                                  <span className="font-mono text-slate-500 tabular-nums">
                                    {new Date(ev.timestamp).toLocaleString(undefined, {
                                      dateStyle: 'medium',
                                      timeStyle: 'short',
                                    })}
                                  </span>
                                </div>
                                <div className="text-slate-700 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  <span className="font-medium">{ev.location}</span>
                                  {ev.facilityCode && (
                                    <span className="font-mono text-[#1D4ED8]">{ev.facilityCode}</span>
                                  )}
                                  <span className="text-slate-400">·</span>
                                  <span className="text-slate-500">
                                    {ev.scanMethod || 'System Event'} · {ev.handler}
                                  </span>
                                </div>
                                <p className="text-slate-700">{ev.notes}</p>
                                {ev.internalNotes && (
                                  <div className="p-2 bg-amber-50/70 border border-amber-200 rounded text-amber-950">
                                    <span className="font-semibold">Internal Staff Note:</span>{' '}
                                    {ev.internalNotes}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* TAB: BARCODE / QR / CAMERA SCANNER WORKBENCH */}
        {tab === 'scanner' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6 space-y-6">
              <form
                onSubmit={handleBarcodeScan}
                className="bg-white border border-slate-200 rounded-lg p-6 space-y-4"
              >
                <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2">
                    <QrCode className="w-5 h-5 text-[#EA580C]" />
                    <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                      Mobile Staff Scan & POD Terminal
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => (cameraOpen ? stopCamera() : setCameraOpen(true))}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0B1F3A] bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                  >
                    {cameraOpen ? <X className="w-3.5 h-3.5" /> : <Camera className="w-3.5 h-3.5 text-[#EA580C]" />}
                    <span>{cameraOpen ? 'Close Camera' : 'Camera Scan'}</span>
                  </button>
                </div>

                {cameraOpen && (
                  <div className="p-3 bg-slate-950 rounded-md space-y-2 text-white">
                    <video
                      ref={videoRef}
                      playsInline
                      muted
                      className="w-full h-44 object-cover rounded bg-slate-900"
                    />
                    {cameraInfo && <p className="text-[11px] text-slate-300">{cameraInfo}</p>}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Tracking Number or Scanned Barcode Payload
                  </label>
                  <input
                    type="text"
                    required
                    value={scanForm.trackingNumber}
                    onChange={(e) => setScanForm({ ...scanForm, trackingNumber: e.target.value })}
                    placeholder="LBZ-EUUS-849201 or LBZ|EUUS|849201|..."
                    className="w-full h-11 px-3 text-sm font-mono border border-slate-300 rounded-md"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Permitted Stage ({user.role})
                    </label>
                    <select
                      value={scanForm.status}
                      onChange={(e) => setScanForm({ ...scanForm, status: e.target.value as ShipmentStatus })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {allowedScanStatuses.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Scanning Facility Code
                    </label>
                    <select
                      value={scanForm.facilityCode}
                      onChange={(e) => setScanForm({ ...scanForm, facilityCode: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {(overview?.facilities || facilities).map((f) => (
                        <option key={f.code} value={f.code}>
                          {f.code} — {f.city} ({f.type})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Scan Method</label>
                    <select
                      value={scanForm.scanMethod}
                      onChange={(e) =>
                        setScanForm({
                          ...scanForm,
                          scanMethod: e.target.value as typeof scanForm.scanMethod,
                        })
                      }
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      <option value="Barcode Scan">Barcode Scan</option>
                      <option value="QR Scan">QR Scan</option>
                      <option value="Camera Scan">Camera Scan</option>
                      <option value="POD Signature">POD Signature</option>
                    </select>
                  </div>

                  {scanForm.status === 'Assigned to delivery driver' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Assign Delivery Driver
                      </label>
                      {overview?.drivers && overview.drivers.length > 0 ? (
                        <select
                          value={scanForm.assignedDriverId}
                          onChange={(e) => {
                            const drv = overview.drivers.find((d) => d.id === e.target.value);
                            setScanForm({
                              ...scanForm,
                              assignedDriverId: e.target.value,
                              assignedDriverName: drv?.fullName || '',
                            });
                          }}
                          className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                        >
                          <option value="">Select Driver...</option>
                          {overview.drivers.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.fullName} ({d.facilityCode || 'Depot'})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          required
                          placeholder="e.g. J. van Dijk (Van AMS-09)"
                          value={scanForm.assignedDriverName}
                          onChange={(e) => setScanForm({ ...scanForm, assignedDriverName: e.target.value })}
                          className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                        />
                      )}
                    </div>
                  )}

                  {scanForm.status === 'Delivery attempted' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Failed Delivery Reason
                      </label>
                      <select
                        value={scanForm.failedDeliveryReason || FAILED_DELIVERY_REASONS[0]}
                        onChange={(e) =>
                          setScanForm({ ...scanForm, failedDeliveryReason: e.target.value })
                        }
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        {FAILED_DELIVERY_REASONS.map((reason) => (
                          <option key={reason} value={reason}>
                            {reason}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {scanForm.status === 'Delivered' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Recipient Full Name (POD)
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="Recipient full name"
                        value={scanForm.signedBy}
                        onChange={(e) => setScanForm({ ...scanForm, signedBy: e.target.value })}
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                      />
                    </div>
                  )}
                </div>

                {scanForm.status === 'Delivered' && (
                  <div className="p-4 bg-slate-50 border border-slate-200 rounded-md space-y-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#0B1F3A]">Recipient Signature Pad</span>
                      <button
                        type="button"
                        onClick={clearSignatureCanvas}
                        className="text-[#1D4ED8] hover:underline cursor-pointer"
                      >
                        Clear Signature
                      </button>
                    </div>
                    <canvas
                      ref={sigCanvasRef}
                      width={380}
                      height={110}
                      onPointerDown={handleSigPointerDown}
                      onPointerMove={handleSigPointerMove}
                      onPointerUp={handleSigPointerUp}
                      onPointerLeave={handleSigPointerUp}
                      className="w-full h-28 bg-white border border-slate-300 rounded touch-none cursor-crosshair"
                    />
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Proof-of-Delivery Photo (Uploads to Supabase Storage or inline POD record)
                      </label>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        disabled={podUploading}
                        onChange={handlePodPhotoSelect}
                        className="block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded file:border-0 file:text-xs file:font-semibold file:bg-[#0B1F3A] file:text-white cursor-pointer"
                      />
                      {scanForm.photoStoragePath && (
                        <p className="text-[11px] font-mono text-emerald-700 mt-1">
                          Attached: {scanForm.photoStoragePath}
                        </p>
                      )}
                      {scanForm.photoPreviewUrl && (
                        <img
                          src={scanForm.photoPreviewUrl}
                          alt="POD photo preview"
                          className="mt-2 h-16 w-28 object-cover rounded border border-slate-300"
                        />
                      )}
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Scan Notes</label>
                  <input
                    type="text"
                    placeholder="Optional bay, cage, or customs note..."
                    value={scanForm.notes}
                    onChange={(e) => setScanForm({ ...scanForm, notes: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Internal Staff Notes (Hidden from public customer tracking)
                  </label>
                  <input
                    type="text"
                    placeholder="Internal bay inspection, gate code, or customs desk note..."
                    value={scanForm.internalNotes}
                    onChange={(e) => setScanForm({ ...scanForm, internalNotes: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Exception Flag (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="Leave blank if normal processing"
                    value={scanForm.exceptionMessage}
                    onChange={(e) => setScanForm({ ...scanForm, exceptionMessage: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>

                <button
                  type="submit"
                  className="w-full h-11 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
                >
                  Record Immutable Scan & Update Timeline
                </button>
              </form>

              {/* Driver GPS Check-In & Privacy Controls */}
              {['delivery_driver', 'collection_courier', 'operations_admin', 'super_admin'].includes(user.role) && (
                <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                  <div className="flex items-center gap-2 text-sm font-display font-bold text-[#0B1F3A]">
                    <MapPin className="w-4 h-4 text-[#1D4ED8]" />
                    <span>Driver GPS Check-In & Privacy Controls</span>
                  </div>
                  <p className="text-xs text-slate-600">
                    Coordinates are shared only with explicit opt-in consent for active parcel{' '}
                    <span className="font-mono font-semibold">{scanForm.trackingNumber}</span>, coarsened on public view, and automatically purged upon delivery.
                  </p>
                  <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={gpsConsent}
                      onChange={(e) => setGpsConsent(e.target.checked)}
                    />
                    <span>I explicitly consent to share my current GPS check-in for this delivery.</span>
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={gpsBusy || !gpsConsent}
                      onClick={handlePublishGpsCheckin}
                      className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded cursor-pointer disabled:opacity-50"
                    >
                      {gpsBusy ? 'Updating...' : 'Publish GPS Check-In'}
                    </button>
                    <button
                      type="button"
                      disabled={gpsBusy}
                      onClick={handleRevokeGpsCheckin}
                      className="px-3.5 py-2 text-xs font-semibold text-red-700 border border-red-200 rounded hover:bg-red-50 cursor-pointer disabled:opacity-50"
                    >
                      Revoke & Clear GPS
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Quick-Select Queue for Scanners */}
            <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                Active Parcels Ready for Scan (Click to Load)
              </h2>
              <div className="divide-y divide-slate-100 max-h-[620px] overflow-y-auto">
                {shipments.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() =>
                      setScanForm((prev) => ({
                        ...prev,
                        trackingNumber: s.trackingNumber,
                        facilityCode: s.originFacilityCode,
                      }))
                    }
                    className="w-full py-3 px-2 text-left hover:bg-slate-50 flex items-center justify-between gap-4 cursor-pointer"
                  >
                    <div>
                      <div className="font-mono text-sm font-bold text-[#0B1F3A]">
                        {s.trackingNumber}
                        {s.isDemoShipment && (
                          <span className="ml-2 text-[10px] font-sans uppercase text-slate-400">Demo</span>
                        )}
                      </div>
                      <div className="text-xs text-slate-600">
                        {s.originFacilityCode} → {s.destinationFacilityCode} · {s.recipientCity} ({s.recipientCountry})
                      </div>
                      <div className="text-[11px] font-mono text-slate-400">{s.barcodePayload}</div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-xs font-semibold text-[#1D4ED8]">{s.status}</div>
                      {s.assignedDriverName && (
                        <div className="text-[11px] text-slate-500">{s.assignedDriverName}</div>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB: ALL PARCELS & DISPATCH */}
        {tab === 'operations' && (
          <div className="space-y-6">
            {overview && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-500">Total Parcels</div>
                  <div className="text-2xl font-display font-bold font-mono tabular-nums text-[#0B1F3A]">
                    {overview.metrics.totalShipments}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-500">Active In Network</div>
                  <div className="text-2xl font-display font-bold font-mono tabular-nums text-[#1D4ED8]">
                    {overview.metrics.inTransitCount}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-500">Coded Facilities</div>
                  <div className="text-2xl font-display font-bold font-mono tabular-nums text-[#0B1F3A]">
                    {overview.metrics.activeFacilities}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="text-xs text-slate-500">Scheduled Collections</div>
                  <div className="text-2xl font-display font-bold font-mono tabular-nums text-[#EA580C]">
                    {overview.metrics.scheduledPickups}
                  </div>
                </div>
              </div>
            )}

            <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Tracking #</th>
                    <th className="py-3 px-4 font-semibold">Route & Hubs</th>
                    <th className="py-3 px-4 font-semibold">Current Stage</th>
                    <th className="py-3 px-4 font-semibold">Assigned Driver</th>
                    <th className="py-3 px-4 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shipments.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-mono font-semibold text-[#0B1F3A] whitespace-nowrap">
                        <div>{s.trackingNumber}</div>
                        <div className="text-[10px] font-sans text-slate-400">
                          {s.isDemoShipment ? 'Demo Parcel' : 'Live Booking'}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700">
                        <div>
                          {s.senderCity} ({s.senderCountry}) → {s.recipientCity} ({s.recipientCountry})
                        </div>
                        <div className="font-mono text-slate-500">
                          {s.originFacilityCode} → {s.destinationFacilityCode}
                          {s.currentFacilityCode ? ` · At ${s.currentFacilityCode}` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs">
                        <div className="font-semibold text-slate-900">{s.status}</div>
                        <div className="text-slate-500">{s.currentLocation}</div>
                        {s.failedDeliveryReason && (
                          <div className="text-amber-700 font-medium">{s.failedDeliveryReason}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 space-y-1">
                        <div>{s.assignedDriverName || 'Unassigned'}</div>
                        {['super_admin', 'operations_admin', 'warehouse_staff'].includes(user.role) &&
                          overview?.drivers &&
                          overview.drivers.length > 0 && (
                            <select
                              aria-label={`Assign driver for ${s.trackingNumber}`}
                              defaultValue=""
                              onChange={(e) => handleAssignDriver(s.id, e.target.value)}
                              className="h-7 px-1.5 text-[11px] border border-slate-300 rounded bg-white"
                            >
                              <option value="">Assign Driver...</option>
                              {overview.drivers.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.fullName}
                                </option>
                              ))}
                            </select>
                          )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                        {['super_admin', 'operations_admin', 'warehouse_staff'].includes(user.role) && (
                          <button
                            type="button"
                            onClick={() => {
                              handleOpenTrackingRecord(s);
                              setTab('tracking_management');
                            }}
                            className="px-3 py-1.5 text-xs font-semibold text-[#0B1F3A] border border-slate-300 bg-white hover:bg-slate-50 rounded cursor-pointer"
                          >
                            Manage Tracking
                          </button>
                        )}
                        {allowedScanStatuses.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setScanForm((prev) => ({
                                ...prev,
                                trackingNumber: s.trackingNumber,
                                facilityCode: s.currentFacilityCode || s.destinationFacilityCode,
                              }));
                              setTab('scanner');
                            }}
                            className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded cursor-pointer"
                          >
                            Scan / Advance
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB: FACILITY NETWORK MANAGEMENT */}
        {tab === 'facilities' && overview && (
          <div className="space-y-6">
            {/* Parcel Intake, Sorting, Dispatch & Inter-Facility Transfer Console */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <form
                onSubmit={handleFacilityTransfer}
                className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-6 space-y-3"
              >
                <div className="flex items-center gap-2">
                  <ArrowRightLeft className="w-4 h-4 text-[#EA580C]" />
                  <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                    Parcel Intake, Sorting & Inter-Facility Transfer
                  </h2>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Parcel</label>
                    <select
                      value={transferForm.trackingNumber}
                      onChange={(e) => setTransferForm({ ...transferForm, trackingNumber: e.target.value })}
                      className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md bg-white"
                    >
                      {shipments.map((s) => (
                        <option key={s.id} value={s.trackingNumber}>
                          {s.trackingNumber} ({s.currentFacilityCode || s.originFacilityCode})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Operation</label>
                    <select
                      value={transferForm.actionType}
                      onChange={(e) =>
                        setTransferForm({
                          ...transferForm,
                          actionType: e.target.value as FacilityTransferRecord['actionType'],
                        })
                      }
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      <option value="intake">Facility Intake</option>
                      <option value="sorting">Sort & Process</option>
                      <option value="dispatch">Hub Linehaul Dispatch</option>
                      <option value="inter_facility_transfer">Inter-Facility Transfer</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      From Facility (Optional)
                    </label>
                    <select
                      value={transferForm.fromFacilityCode}
                      onChange={(e) =>
                        setTransferForm({ ...transferForm, fromFacilityCode: e.target.value })
                      }
                      className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md bg-white"
                    >
                      <option value="">Auto (Current Facility)</option>
                      {overview.facilities.map((f) => (
                        <option key={f.code} value={f.code}>
                          {f.code} — {f.city}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Target Facility
                    </label>
                    <select
                      value={transferForm.toFacilityCode}
                      onChange={(e) =>
                        setTransferForm({ ...transferForm, toFacilityCode: e.target.value })
                      }
                      className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md bg-white"
                    >
                      {overview.facilities.map((f) => (
                        <option key={f.code} value={f.code}>
                          {f.code} — {f.city} ({f.type})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <input
                  type="text"
                  placeholder="Transfer manifest, cage ID, or air linehaul flight reference..."
                  value={transferForm.notes}
                  onChange={(e) => setTransferForm({ ...transferForm, notes: e.target.value })}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                />
                <button
                  type="submit"
                  className="px-5 py-2.5 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
                >
                  Execute Facility Operation & Log Scan
                </button>
              </form>

              {/* Employee-to-Facility Assignment */}
              <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                  Employee Facility Assignments
                </h2>
                <div className="divide-y divide-slate-100 max-h-[260px] overflow-y-auto text-xs">
                  {overview.staffMembers.map((member) => (
                    <div key={member.id} className="py-2.5 flex items-center justify-between gap-3">
                      <div>
                        <div className="font-semibold text-[#0B1F3A]">{member.fullName}</div>
                        <div className="text-slate-500 font-mono">
                          {member.role} · {member.email}
                        </div>
                      </div>
                      {['super_admin', 'operations_admin'].includes(user.role) ? (
                        <select
                          aria-label={`Facility for ${member.fullName}`}
                          value={member.assignedFacilityCode || ''}
                          onChange={(e) => handleAssignStaffFacility(member.id, e.target.value)}
                          className="h-8 px-2 font-mono border border-slate-300 rounded bg-white"
                        >
                          <option value="">Unassigned</option>
                          {overview.facilities.map((f) => (
                            <option key={f.code} value={f.code}>
                              {f.code}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="font-mono font-semibold text-[#1D4ED8]">
                          {member.assignedFacilityCode || '—'}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {['super_admin', 'operations_admin'].includes(user.role) && (
                <form
                  onSubmit={handleCreateFacility}
                  className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-6 space-y-3 h-fit"
                >
                  <h2 className="text-base font-display font-bold text-[#0B1F3A]">Register New Facility</h2>
                  <input
                    type="text"
                    required
                    placeholder="Facility Code (e.g. MAD-HUB-01)"
                    value={facForm.code}
                    onChange={(e) => setFacForm({ ...facForm, code: e.target.value })}
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                  />
                  <input
                    type="text"
                    required
                    placeholder="Facility Name"
                    value={facForm.name}
                    onChange={(e) => setFacForm({ ...facForm, name: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  <select
                    value={facForm.type}
                    onChange={(e) => setFacForm({ ...facForm, type: e.target.value as FacilityType })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="Collection Centre">Collection Centre</option>
                    <option value="Origin Sorting Hub">Origin Sorting Hub</option>
                    <option value="International Transit Hub">International Transit Hub</option>
                    <option value="Customs Facility">Customs Facility</option>
                    <option value="Destination Sorting Hub">Destination Sorting Hub</option>
                    <option value="Local Delivery Depot">Local Delivery Depot</option>
                  </select>
                  <div className="grid grid-cols-2 gap-3">
                    <input
                      type="text"
                      required
                      placeholder="City"
                      value={facForm.city}
                      onChange={(e) => setFacForm({ ...facForm, city: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                    <input
                      type="text"
                      required
                      maxLength={2}
                      placeholder="ISO (e.g. ES)"
                      value={facForm.country}
                      onChange={(e) => setFacForm({ ...facForm, country: e.target.value.toUpperCase() })}
                      className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                  <input
                    type="text"
                    required
                    placeholder="Street Address"
                    value={facForm.address}
                    onChange={(e) => setFacForm({ ...facForm, address: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  <input
                    type="text"
                    placeholder="Operating Hours"
                    value={facForm.operatingHours}
                    onChange={(e) => setFacForm({ ...facForm, operatingHours: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  <button
                    type="submit"
                    className="w-full h-10 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
                  >
                    Add Coded Facility
                  </button>
                </form>
              )}

              <div
                className={`${
                  ['super_admin', 'operations_admin'].includes(user.role) ? 'lg:col-span-8' : 'lg:col-span-12'
                } grid grid-cols-1 sm:grid-cols-2 gap-4 content-start`}
              >
                {overview.facilities.map((fac) => {
                  const activeParcels = overview.facilityParcelCounts?.[fac.code] || 0;
                  const assignedStaff = overview.staffMembers.filter(
                    (m) => m.assignedFacilityCode === fac.code
                  );
                  return (
                    <div key={fac.id} className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-mono font-bold text-[#EA580C]">{fac.code}</span>
                        <span className={fac.active ? 'text-emerald-700 font-semibold' : 'text-slate-400'}>
                          {fac.active ? 'Active' : 'Inactive'}
                        </span>
                      </div>
                      <div className="text-xs text-[#1D4ED8] font-medium">{fac.type}</div>
                      <h3 className="text-sm font-display font-bold text-[#0B1F3A]">{fac.name}</h3>
                      <p className="text-xs text-slate-600">{fac.address}</p>
                      <div className="flex items-center justify-between text-xs font-mono pt-1 text-slate-700">
                        <span>Active Parcels: {activeParcels}</span>
                        <span>Staff Assigned: {assignedStaff.length}</span>
                      </div>
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
                        <span>{fac.city}, {fac.country} · {fac.operatingHours}</span>
                        {['super_admin', 'operations_admin'].includes(user.role) && (
                          <button
                            type="button"
                            onClick={async () => {
                              await apiRequest(`/api/admin/facilities/${fac.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ active: !fac.active }),
                              });
                              await loadAdminData();
                            }}
                            className="text-[#1D4ED8] hover:underline cursor-pointer"
                          >
                            {fac.active ? 'Disable' : 'Enable'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Facility Movement Ledger */}
            {overview.facilityTransfers.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
                <h3 className="text-sm font-display font-bold text-[#0B1F3A]">
                  Recent Facility Intake, Sort & Transfer Log
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2 px-3 font-semibold">Timestamp</th>
                        <th className="py-2 px-3 font-semibold">Tracking #</th>
                        <th className="py-2 px-3 font-semibold">Operation</th>
                        <th className="py-2 px-3 font-semibold">Route</th>
                        <th className="py-2 px-3 font-semibold">Handler & Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {overview.facilityTransfers.slice(0, 15).map((tr) => (
                        <tr key={tr.id}>
                          <td className="py-2 px-3 font-mono text-slate-500 whitespace-nowrap">
                            {new Date(tr.timestamp).toLocaleString()}
                          </td>
                          <td className="py-2 px-3 font-mono font-semibold text-[#0B1F3A]">
                            {tr.trackingNumber}
                          </td>
                          <td className="py-2 px-3 uppercase font-mono text-[#1D4ED8]">
                            {tr.actionType.replace(/_/g, ' ')}
                          </td>
                          <td className="py-2 px-3 font-mono">
                            {tr.fromFacilityCode ? `${tr.fromFacilityCode} → ` : ''}
                            {tr.toFacilityCode}
                          </td>
                          <td className="py-2 px-3 text-slate-600">
                            {tr.performedByName} · {tr.notes}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Linehaul Cargo Manifests */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <form
                onSubmit={handleCreateManifest}
                className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-3"
              >
                <h3 className="text-base font-display font-bold text-[#0B1F3A]">
                  Stage Linehaul Cargo Manifest
                </h3>
                <div className="grid grid-cols-2 gap-3">
                  <select
                    value={manifestForm.transportMode}
                    onChange={(e) =>
                      setManifestForm({
                        ...manifestForm,
                        transportMode: e.target.value as CargoManifestRecord['transportMode'],
                      })
                    }
                    className="h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="air_cargo">Air Cargo</option>
                    <option value="ocean_freight">Ocean Freight</option>
                    <option value="road_linehaul">Road Linehaul</option>
                  </select>
                  <input
                    type="text"
                    required
                    placeholder="Flight / Vessel Ref (e.g. LH8160)"
                    value={manifestForm.vesselOrFlightRef}
                    onChange={(e) =>
                      setManifestForm({ ...manifestForm, vesselOrFlightRef: e.target.value })
                    }
                    className="h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                  />
                </div>
                <input
                  type="text"
                  required
                  placeholder="Linehaul Partner (e.g. Lufthansa Cargo)"
                  value={manifestForm.carrierPartner}
                  onChange={(e) =>
                    setManifestForm({ ...manifestForm, carrierPartner: e.target.value })
                  }
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                />
                <div className="grid grid-cols-2 gap-3">
                  <select
                    value={manifestForm.originFacilityCode}
                    onChange={(e) =>
                      setManifestForm({ ...manifestForm, originFacilityCode: e.target.value })
                    }
                    className="h-10 px-3 text-sm font-mono border border-slate-300 rounded-md bg-white"
                  >
                    {overview.facilities.map((f) => (
                      <option key={f.code} value={f.code}>
                        {f.code}
                      </option>
                    ))}
                  </select>
                  <select
                    value={manifestForm.destinationFacilityCode}
                    onChange={(e) =>
                      setManifestForm({ ...manifestForm, destinationFacilityCode: e.target.value })
                    }
                    className="h-10 px-3 text-sm font-mono border border-slate-300 rounded-md bg-white"
                  >
                    {overview.facilities.map((f) => (
                      <option key={f.code} value={f.code}>
                        {f.code}
                      </option>
                    ))}
                  </select>
                </div>
                <textarea
                  rows={2}
                  placeholder="Tracking numbers (comma or space separated)"
                  value={manifestForm.trackingNumbersText}
                  onChange={(e) =>
                    setManifestForm({ ...manifestForm, trackingNumbersText: e.target.value })
                  }
                  className="w-full p-2.5 text-xs font-mono border border-slate-300 rounded-md"
                />
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
                >
                  Create Cargo Manifest
                </button>
              </form>

              <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
                <h3 className="text-base font-display font-bold text-[#0B1F3A]">
                  Active Linehaul Cargo Manifests
                </h3>
                {(overview.cargoManifests || []).length === 0 ? (
                  <p className="text-xs text-slate-500">No cargo manifests staged yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 text-xs">
                    {(overview.cargoManifests || []).map((mnf) => (
                      <div key={mnf.id} className="py-3 flex items-center justify-between gap-3">
                        <div>
                          <div className="font-mono font-bold text-[#0B1F3A]">
                            {mnf.manifestCode} · {mnf.vesselOrFlightRef} ({mnf.transportMode.replace('_', ' ')})
                          </div>
                          <div className="text-slate-600">
                            {mnf.originFacilityCode} → {mnf.destinationFacilityCode} · {mnf.carrierPartner}
                          </div>
                          <div className="text-slate-500 font-mono">
                            Parcels: {mnf.trackingNumbers.length}
                          </div>
                        </div>
                        <select
                          value={mnf.status}
                          onChange={async (e) => {
                            await apiRequest(`/api/admin/manifests/${mnf.id}`, {
                              method: 'PATCH',
                              body: JSON.stringify({ status: e.target.value }),
                            });
                            await loadAdminData();
                          }}
                          className="h-8 px-2 border border-slate-300 rounded bg-white"
                        >
                          <option value="staged">staged</option>
                          <option value="departed">departed</option>
                          <option value="arrived">arrived</option>
                          <option value="cleared">cleared</option>
                        </select>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB: PICKUPS & SUPPORT */}
        {tab === 'pickups_tickets' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">Scheduled Collections</h2>
              <div className="divide-y divide-slate-100 text-xs">
                {pickups.map((p) => (
                  <div key={p.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="font-mono font-semibold text-[#0B1F3A]">
                        {p.pickupCode} {p.trackingNumber ? `· ${p.trackingNumber}` : ''}
                      </div>
                      <div className="text-slate-700">{p.companyOrName}</div>
                      <div className="text-slate-600">{p.address}, {p.city} ({p.country})</div>
                      <div className="text-slate-500">
                        {p.pickupDate} · {p.timeWindow}
                        {p.assignedCourierName ? ` · Courier: ${p.assignedCourierName}` : ''}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {['super_admin', 'operations_admin', 'warehouse_staff'].includes(user.role) &&
                        overview?.couriers &&
                        overview.couriers.length > 0 && (
                          <select
                            aria-label={`Assign courier for ${p.pickupCode}`}
                            value={p.assignedCourierId || ''}
                            onChange={async (e) => {
                              await apiRequest(`/api/admin/pickups/${p.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ assignedCourierId: e.target.value }),
                              });
                              await loadAdminData();
                            }}
                            className="h-8 px-2 border border-slate-300 rounded bg-white"
                          >
                            <option value="">Assign Courier...</option>
                            {overview.couriers.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.fullName}
                              </option>
                            ))}
                          </select>
                        )}
                      <select
                        value={p.status}
                        onChange={async (e) => {
                          await apiRequest(`/api/admin/pickups/${p.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ status: e.target.value }),
                          });
                          await loadAdminData();
                        }}
                        className="h-8 px-2 border border-slate-300 rounded bg-white"
                      >
                        <option value="scheduled">scheduled</option>
                        <option value="assigned">assigned</option>
                        <option value="collected">collected</option>
                        <option value="completed">completed</option>
                        <option value="cancelled">cancelled</option>
                      </select>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">Customer Support & Claims</h2>
              <div className="space-y-3">
                {tickets.map((t) => (
                  <div key={t.id} className="p-4 border border-slate-200 rounded-md space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-semibold text-[#0B1F3A]">{t.ticketCode} · {t.customerEmail}</span>
                      <select
                        value={t.status}
                        onChange={async (e) => {
                          await apiRequest(`/api/admin/tickets/${t.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ status: e.target.value }),
                          });
                          await loadAdminData();
                        }}
                        className="h-7 px-2 border border-slate-300 rounded bg-white"
                      >
                        <option value="open">open</option>
                        <option value="in_review">in_review</option>
                        <option value="resolved">resolved</option>
                      </select>
                    </div>
                    <div className="font-semibold text-sm text-slate-900">{t.subject}</div>
                    <p className="text-slate-600">{t.message}</p>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const input = e.currentTarget.elements.namedItem('reply') as HTMLInputElement;
                        if (!input.value.trim()) return;
                        await apiRequest(`/api/tickets/${t.id}/reply`, {
                          method: 'POST',
                          body: JSON.stringify({ message: input.value }),
                        });
                        input.value = '';
                        await loadAdminData();
                      }}
                      className="flex gap-2 pt-1"
                    >
                      <input
                        name="reply"
                        type="text"
                        placeholder="Reply to customer..."
                        className="flex-1 h-8 px-2.5 border border-slate-300 rounded"
                      />
                      <button
                        type="submit"
                        className="px-3 h-8 bg-[#0B1F3A] text-white font-semibold rounded cursor-pointer"
                      >
                        Reply
                      </button>
                    </form>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB: RATES & BILLING */}
        {tab === 'rates' && overview && (
          <div className="space-y-8">
            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                Service Categories & Configurable Rate Matrix
              </h2>
              <div className="space-y-4">
                {overview.rates.map((r) => (
                  <div
                    key={r.id}
                    className="p-4 border border-slate-200 rounded-md grid grid-cols-1 lg:grid-cols-6 gap-3 items-end"
                  >
                    <div className="lg:col-span-2">
                      <div className="text-sm font-bold text-[#0B1F3A]">{r.name}</div>
                      <div className="text-xs text-slate-500">{r.category} · Dim ÷ {r.dimDivisor}</div>
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Base Fee ($)</label>
                      <input
                        type="number"
                        defaultValue={r.baseFeeUsd}
                        onBlur={(e) => (r.baseFeeUsd = Number(e.target.value))}
                        className="w-full h-9 px-2.5 text-sm font-mono border border-slate-300 rounded"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Per Kg ($)</label>
                      <input
                        type="number"
                        step="0.1"
                        defaultValue={r.perKgUsd}
                        onBlur={(e) => (r.perKgUsd = Number(e.target.value))}
                        className="w-full h-9 px-2.5 text-sm font-mono border border-slate-300 rounded"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Fuel (%)</label>
                      <input
                        type="number"
                        defaultValue={r.fuelSurchargePct}
                        onBlur={(e) => (r.fuelSurchargePct = Number(e.target.value))}
                        className="w-full h-9 px-2.5 text-sm font-mono border border-slate-300 rounded"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSaveRate(r)}
                      className="h-9 px-3 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded cursor-pointer"
                    >
                      Save Tariff
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">Invoices & Settlements</h2>
              <div className="divide-y divide-slate-100 text-xs">
                {invoices.map((inv) => (
                  <div key={inv.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <span className="font-mono font-semibold text-[#0B1F3A]">{inv.invoiceNumber}</span>
                      <span className="text-slate-500 ml-2">{inv.customerName} · {inv.trackingNumber}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
                      <span className={inv.status === 'paid' ? 'text-emerald-700 font-semibold' : 'text-[#EA580C] font-semibold'}>
                        {inv.status.toUpperCase()} ({inv.paymentMode})
                      </span>
                      <span className="font-bold">
                        {inv.currency || 'USD'} {inv.amountUsd.toFixed(2)}
                      </span>
                      {inv.status !== 'paid' && ['super_admin', 'finance_officer'].includes(user.role) && (
                        <div className="flex items-center gap-1.5 font-sans">
                          <input
                            type="text"
                            placeholder="Bank / Net-30 Ref"
                            value={offlineSettlementRef[inv.id] || ''}
                            onChange={(e) =>
                              setOfflineSettlementRef((prev) => ({ ...prev, [inv.id]: e.target.value }))
                            }
                            className="h-7 w-32 px-2 text-xs font-mono border border-slate-300 rounded"
                          />
                          <button
                            type="button"
                            onClick={() => handleOfflineSettlement(inv, 'wire')}
                            className="px-2.5 py-1 text-[11px] font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded cursor-pointer"
                          >
                            Settle Wire
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOfflineSettlement(inv, 'net30')}
                            className="px-2.5 py-1 text-[11px] font-semibold text-[#0B1F3A] border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                          >
                            Net-30
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB: COMPLIANCE */}
        {tab === 'compliance' && (
          <form onSubmit={handleSaveCompliance} className="bg-white border border-slate-200 rounded-lg p-6 space-y-5 max-w-2xl">
            <h2 className="text-base font-display font-bold text-[#0B1F3A]">
              Customs, Restricted Destinations & Prohibited Goods Policy
            </h2>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Restricted Destination Country ISO Codes (comma-separated)
              </label>
              <input
                type="text"
                value={restrictedInput}
                onChange={(e) => setRestrictedInput(e.target.value)}
                placeholder="e.g. KP, SY"
                className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Prohibited Goods Screening Keywords (comma-separated)
              </label>
              <textarea
                rows={3}
                value={prohibitedInput}
                onChange={(e) => setProhibitedInput(e.target.value)}
                className="w-full p-3 text-sm font-mono border border-slate-300 rounded-md"
              />
            </div>
            <button
              type="submit"
              className="px-5 py-2.5 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
            >
              Update Compliance Rules
            </button>
          </form>
        )}

        {/* TAB: CUSTOMERS, INTERNAL STAFF & RBAC */}
        {tab === 'customers' && (
          <div className="space-y-6">
            {user.role === 'super_admin' && (
              <form onSubmit={handleCreateStaff} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                  Provision Internal Courier Staff Account (RBAC)
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                  <input
                    type="text"
                    required
                    placeholder="Staff Full Name"
                    value={staffForm.fullName}
                    onChange={(e) => setStaffForm({ ...staffForm, fullName: e.target.value })}
                    className="h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  <input
                    type="email"
                    required
                    placeholder="Staff Email"
                    value={staffForm.email}
                    onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })}
                    className="h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  <input
                    type="password"
                    required
                    minLength={8}
                    placeholder="Password (8+ chars)"
                    value={staffForm.password}
                    onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })}
                    className="h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  <select
                    value={staffForm.role}
                    onChange={(e) => setStaffForm({ ...staffForm, role: e.target.value as UserRole })}
                    className="h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="warehouse_staff">Warehouse Staff</option>
                    <option value="collection_courier">Collection Courier</option>
                    <option value="delivery_driver">Delivery Driver</option>
                    <option value="customer_support">Customer Support</option>
                    <option value="finance_officer">Finance Officer</option>
                    <option value="operations_admin">Operations Admin</option>
                  </select>
                  <select
                    value={staffForm.assignedFacilityCode}
                    onChange={(e) => setStaffForm({ ...staffForm, assignedFacilityCode: e.target.value })}
                    className="h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    {(overview?.facilities || []).map((f) => (
                      <option key={f.code} value={f.code}>
                        {f.code} ({f.city})
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="submit"
                  className="px-5 py-2 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
                >
                  Create Staff Account
                </button>
              </form>
            )}

            <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Account</th>
                    <th className="py-3 px-4 font-semibold">Facility</th>
                    <th className="py-3 px-4 font-semibold">RBAC Role</th>
                    <th className="py-3 px-4 font-semibold">Biz Discount (%)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {customers.map((u) => (
                    <tr key={u.id}>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-[#0B1F3A]">{u.companyName || u.fullName}</div>
                        <div className="text-xs text-slate-500">{u.email}</div>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600">
                        {u.assignedFacilityCode || '—'}
                      </td>
                      <td className="py-3 px-4">
                        {user.role === 'super_admin' ? (
                          <select
                            value={u.role}
                            onChange={(e) =>
                              handleUpdateUserRole(u.id, e.target.value as UserRole, u.negotiatedDiscountPct)
                            }
                            className="h-8 px-2 text-xs border border-slate-300 rounded bg-white"
                          >
                            <option value="customer">customer</option>
                            <option value="warehouse_staff">warehouse_staff</option>
                            <option value="collection_courier">collection_courier</option>
                            <option value="delivery_driver">delivery_driver</option>
                            <option value="customer_support">customer_support</option>
                            <option value="finance_officer">finance_officer</option>
                            <option value="operations_admin">operations_admin</option>
                            <option value="super_admin">super_admin</option>
                          </select>
                        ) : (
                          <span className="font-mono text-xs">{u.role}</span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs tabular-nums">{u.negotiatedDiscountPct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB: INTEGRATIONS READINESS */}
        {tab === 'integrations' && overview && (
          <div className="space-y-4">
            <div className="p-4 bg-white border border-slate-200 rounded-lg text-sm text-slate-700 flex items-start gap-3">
              <Globe className="w-5 h-5 text-[#1D4ED8] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div>
                  <strong className="text-[#0B1F3A]">Transparent Infrastructure & Linehaul Status: </strong>
                  NINECARGO operates its own courier network and keeps all database, auth, storage, maps, linehaul, and payment credentials strictly server-side.
                </div>
                {overview.supabase && (
                  <div className="text-xs font-mono text-slate-600">
                    Database: {overview.supabase.databaseMode} · Auth: {overview.supabase.authMode} · Storage: {overview.supabase.storageMode}
                  </div>
                )}
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {overview.integrations.map((intg) => {
                const testResult = integrationTests[intg.id];
                const supportsLiveTest = ['supabase', 'stripe', 'maps', 'resend', 'twilio'].includes(intg.id);
                return (
                  <div key={intg.id} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 flex flex-col justify-between">
                    <div className="space-y-3">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-500">{intg.category}</span>
                        <span
                          className={`font-semibold ${
                            intg.configured ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {intg.mode}
                        </span>
                      </div>
                      <h3 className="text-base font-display font-bold text-[#0B1F3A]">{intg.name}</h3>
                      <ul className="text-xs text-slate-600 space-y-1">
                        {intg.capabilities.map((cap) => (
                          <li key={cap}>· {cap}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="pt-3 border-t border-slate-100 space-y-2">
                      <div className="text-[11px] font-mono text-slate-500">
                        Env: {intg.requiredEnvVars.join(', ')}
                      </div>
                      {supportsLiveTest && (user.role === 'super_admin' || user.role === 'operations_admin') && (
                        <button
                          type="button"
                          disabled={testingIntegrationId === intg.id}
                          onClick={() => handleTestIntegration(intg.id)}
                          className="w-full py-1.5 px-3 text-xs font-semibold text-[#0B1F3A] border border-slate-300 rounded hover:bg-slate-50 cursor-pointer disabled:opacity-60"
                        >
                          {testingIntegrationId === intg.id ? 'Testing Connection...' : 'Test Live Connection'}
                        </button>
                      )}
                      {testResult && (
                        <div
                          className={`p-2 rounded text-[11px] leading-snug ${
                            testResult.ok
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                              : 'bg-slate-50 text-slate-700 border border-slate-200'
                          }`}
                        >
                          <strong>{testResult.status}</strong> ({testResult.latencyMs}ms): {testResult.message}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB: AUDIT LOGS */}
        {tab === 'audit' && (
          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">Timestamp</th>
                  <th className="py-2.5 px-4 font-semibold">Actor</th>
                  <th className="py-2.5 px-4 font-semibold">Action</th>
                  <th className="py-2.5 px-4 font-semibold">Target</th>
                  <th className="py-2.5 px-4 font-semibold">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((a) => (
                  <tr key={a.id}>
                    <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                      {new Date(a.timestamp).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4">
                      <span className="font-medium text-slate-900">{a.actorEmail}</span>
                      <span className="text-slate-500 ml-1">({a.actorRole})</span>
                    </td>
                    <td className="py-2.5 px-4 font-mono font-semibold text-[#0B1F3A]">{a.action}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-700">{a.target}</td>
                    <td className="py-2.5 px-4 text-slate-600">{a.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}
