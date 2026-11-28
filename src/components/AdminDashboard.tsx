import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Building2,
  Camera,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  Copy,
  FileBarChart2,
  Globe,
  LayoutDashboard,
  LogOut,
  MapPin,
  Navigation,
  Package,
  Plus,
  Printer,
  QrCode,
  Search,
  Settings,
  ShieldCheck,
  Truck,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  EXTENDED_LIFECYCLE_STATUSES,
  SHIPMENT_STATUSES,
  type AuditLogRecord,
  type CargoManifestRecord,
  type ComplianceRule,
  type CountryInfo,
  type FacilityRecord,
  type FacilityTransferRecord,
  type FacilityType,
  type IntegrationStatus,
  type InvoiceRecord,
  type PackageCategory,
  type PickupRequestRecord,
  type PublicUserProfile,
  type ServiceMethodId,
  type ServiceRateConfig,
  type ShipmentRecord,
  type ShipmentStatus,
  type SupportTicketRecord,
  type UserRole,
  type ZoneMultiplierConfig,
} from '../types/logistics.ts';
import { apiRequest, generateIdempotencyKey } from '../lib/api.ts';
import { CourierLabelModal } from './CourierLabelModal.tsx';

interface AdminDashboardProps {
  user: PublicUserProfile;
  countries: CountryInfo[];
  activePath?: string;
  onNavigatePath?: (path: string) => void;
  onBackToPublic: () => void;
  onLogout: () => void;
}

type AdminTab =
  | 'dashboard'
  | 'shipments'
  | 'create_shipment'
  | 'tracking'
  | 'customers'
  | 'staff'
  | 'operations'
  | 'reports'
  | 'settings';

interface AdminOverviewResponse {
  metrics: {
    totalShipments: number;
    pendingCount?: number;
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
  super_admin: 'NINECARGO Admin Portal',
  operations_admin: 'Operations Admin Portal',
  warehouse_staff: 'Warehouse Portal',
  collection_courier: 'Collection Courier Sheet',
  delivery_driver: 'Driver Delivery Console',
  customer_support: 'Customer Support Desk',
  finance_officer: 'Finance & Reports Portal',
  customer: 'Customer Account',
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

function tabFromPath(activePath: string | undefined, role: UserRole): AdminTab {
  if (role === 'delivery_driver') return 'tracking';
  if (role === 'collection_courier') return 'operations';
  if (role === 'finance_officer') return 'reports';
  if (role === 'customer_support') return 'operations';
  if (!activePath) return 'dashboard';
  if (activePath.includes('/shipments')) return 'shipments';
  if (activePath.includes('/tracking')) return 'tracking';
  if (activePath.includes('/customers')) return 'customers';
  if (activePath.includes('/staff')) return 'staff';
  if (activePath.includes('/operations') || activePath.includes('/warehouses') || activePath.includes('/pickups')) {
    return 'operations';
  }
  if (activePath.includes('/reports')) return 'reports';
  if (activePath.includes('/settings')) return 'settings';
  return 'dashboard';
}

export function AdminDashboard({
  user,
  countries,
  activePath,
  onNavigatePath,
  onBackToPublic,
  onLogout,
}: AdminDashboardProps) {
  const isFieldCourier = user.role === 'delivery_driver' || user.role === 'collection_courier';
  const canCreateShipment = ['super_admin', 'operations_admin', 'warehouse_staff'].includes(user.role);
  const canUpdateTracking = ['super_admin', 'operations_admin', 'warehouse_staff'].includes(user.role);

  const [tab, setTab] = useState<AdminTab>(() => tabFromPath(activePath, user.role));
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

  const [shipmentSearch, setShipmentSearch] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [labelShipment, setLabelShipment] = useState<ShipmentRecord | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [offlineSettlementRef, setOfflineSettlementRef] = useState<Record<string, string>>({});

  // Create Shipment Form + Confirmation state
  const [createIdempotencyKey, setCreateIdempotencyKey] = useState(() => generateIdempotencyKey('admshp'));
  const [creatingShipment, setCreatingShipment] = useState(false);
  const [createdShipmentResult, setCreatedShipmentResult] = useState<ShipmentRecord | null>(null);
  const [createForm, setCreateForm] = useState({
    senderName: '',
    senderCompany: '',
    senderEmail: '',
    senderPhone: '',
    senderAddress: '',
    senderCity: '',
    senderPostalCode: '',
    senderCountry: countries[0]?.code || 'DE',
    recipientName: '',
    recipientCompany: '',
    recipientEmail: '',
    recipientPhone: '',
    recipientAddress: '',
    recipientCity: '',
    recipientPostalCode: '',
    recipientCountry: 'US',
    description: '',
    packageCategory: 'E-commerce Retail Goods' as PackageCategory,
    weightKg: '',
    lengthCm: '',
    widthCm: '',
    heightCm: '',
    declaredValueUsd: '100',
    incoterms: 'DAP' as 'DAP' | 'DDP' | 'EXW' | 'FOB' | 'CIF',
    hsCode: '8471.30.00',
    serviceMethod: 'express_air' as ServiceMethodId,
    currency: 'USD' as 'USD' | 'EUR' | 'GBP' | 'CAD',
    collectionMethod: 'pickup' as 'pickup' | 'dropoff',
    deliveryMethod: 'door' as 'door' | 'depot_pickup',
    pickupDate: new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
    pickupWindow: '09:00 – 13:00 Local',
  });

  // Barcode / Camera Scanner state
  const allowedScanStatuses = ROLE_ALLOWED_SCANS[user.role] || [];
  const [scanForm, setScanForm] = useState({
    trackingNumber: '',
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

  const [attemptPanel, setAttemptPanel] = useState<{
    shipmentId: string;
    trackingNumber: string;
    facilityCode: string;
    reason: string;
    notes: string;
  } | null>(null);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraInfo, setCameraInfo] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const sigCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);
  const [hasSignatureStroke, setHasSignatureStroke] = useState(false);
  const [podUploading, setPodUploading] = useState(false);

  const [gpsConsent, setGpsConsent] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);

  // Operations Forms
  const [transferForm, setTransferForm] = useState({
    trackingNumber: '',
    actionType: 'sorting' as FacilityTransferRecord['actionType'],
    fromFacilityCode: '',
    toFacilityCode: user.assignedFacilityCode || 'JFK-IDC-02',
    notes: '',
  });

  const [facForm, setFacForm] = useState({
    code: '',
    name: '',
    type: 'Origin Sorting Hub' as FacilityType,
    city: '',
    country: 'DE',
    address: '',
    operatingHours: '24/7 Sort & Dispatch',
  });

  const [staffForm, setStaffForm] = useState({
    fullName: '',
    email: '',
    password: '',
    role: 'warehouse_staff' as UserRole,
    assignedFacilityCode: 'FRA-HUB-01',
  });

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

  // Tracking Management state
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

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(text);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Clipboard unavailable
    }
  };

  const navigateTab = (nextTab: AdminTab) => {
    setTab(nextTab);
    setError(null);
    if (nextTab === 'create_shipment') {
      setCreatedShipmentResult(null);
    }
    if (!onNavigatePath) return;
    if (user.role !== 'super_admin' && user.role !== 'operations_admin') return;
    const pathMap: Record<AdminTab, string> = {
      dashboard: '/admin/dashboard',
      shipments: '/admin/shipments',
      create_shipment: '/admin/shipments',
      tracking: '/admin/tracking',
      customers: '/admin/customers',
      staff: '/admin/staff',
      operations: '/admin/operations',
      reports: '/admin/reports',
      settings: '/admin/settings',
    };
    onNavigatePath(pathMap[nextTab]);
  };

  const splitIsoToUtcDateTime = (iso?: string): { date: string; time: string } => {
    if (!iso) return { date: '', time: '' };
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return { date: '', time: '' };
    const isoStr = parsed.toISOString();
    return { date: isoStr.slice(0, 10), time: isoStr.slice(11, 16) };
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
      setError(err instanceof Error ? err.message : 'Unable to load tracking record.');
    } finally {
      setLoadingTrackingDetail(false);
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
        const drvRes = await apiRequest<{ deliveries: ShipmentRecord[]; pickups: PickupRequestRecord[] }>(
          '/api/driver/assignments'
        );
        setDriverAssignments(drvRes);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load portal data.');
    }
  };

  useEffect(() => {
    loadAdminData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCreateAdminShipment = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBanner(null);

    if (
      !createForm.senderName.trim() ||
      !createForm.senderPhone.trim() ||
      !createForm.senderAddress.trim() ||
      !createForm.senderCity.trim()
    ) {
      setError('Sender name, phone, street address, and city are required.');
      return;
    }
    if (
      !createForm.recipientName.trim() ||
      !createForm.recipientPhone.trim() ||
      !createForm.recipientAddress.trim() ||
      !createForm.recipientCity.trim()
    ) {
      setError('Recipient name, phone, delivery address, and city are required.');
      return;
    }
    const wt = Number(createForm.weightKg);
    const l = Number(createForm.lengthCm);
    const w = Number(createForm.widthCm);
    const h = Number(createForm.heightCm);
    if (!createForm.description.trim() || !Number.isFinite(wt) || wt <= 0 || !Number.isFinite(l) || l <= 0 || !Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) {
      setError('Provide package description, positive weight (kg), and positive dimensions (L×W×H cm).');
      return;
    }

    setCreatingShipment(true);
    try {
      const res = await apiRequest<{ shipment: ShipmentRecord; idempotentReplay?: boolean }>('/api/admin/shipments', {
        method: 'POST',
        headers: { 'Idempotency-Key': createIdempotencyKey },
        body: JSON.stringify({
          ...createForm,
          weightKg: wt,
          lengthCm: l,
          widthCm: w,
          heightCm: h,
          declaredValueUsd: createForm.declaredValueUsd === '' ? 0 : Number(createForm.declaredValueUsd),
          schedulePickup: createForm.collectionMethod === 'pickup',
        }),
      });
      setCreatedShipmentResult(res.shipment);
      setBanner(
        res.idempotentReplay
          ? `Returned existing shipment ${res.shipment.trackingNumber}.`
          : `Shipment created successfully: ${res.shipment.trackingNumber}`
      );
      setCreateIdempotencyKey(generateIdempotencyKey('admshp'));
      setCreateForm((prev) => ({
        ...prev,
        recipientName: '',
        recipientCompany: '',
        recipientEmail: '',
        recipientPhone: '',
        recipientAddress: '',
        recipientCity: '',
        recipientPostalCode: '',
        description: '',
        weightKg: '',
        lengthCm: '',
        widthCm: '',
        heightCm: '',
      }));
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to create shipment.');
    } finally {
      setCreatingShipment(false);
    }
  };

  const handleSaveManualTracking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTrackForm.trackingNumber) return;
    setSavingManualTrack(true);
    setError(null);
    setBanner(null);
    try {
      const res = await apiRequest<{ shipment: ShipmentRecord }>('/api/admin/tracking/update', {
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
      });
      setSelectedTrackingShipment(res.shipment);
      populateManualTrackForm(res.shipment);
      setBanner(`Tracking updated for ${res.shipment.trackingNumber}: "${res.shipment.status}".`);
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save tracking update.');
    } finally {
      setSavingManualTrack(false);
    }
  };

  // Camera Scanner lifecycle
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
        setCameraInfo('Camera API unavailable. Enter or scan tracking number directly.');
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
          setCameraInfo('Camera active. Enter tracking number manually or use a wedge barcode scanner.');
          return;
        }
        const detector = new BarcodeDetectorCtor({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13'] });
        setCameraInfo('Point camera at NINECARGO QR code or barcode...');
        intervalId = window.setInterval(async () => {
          if (!videoRef.current || videoRef.current.readyState < 2) return;
          try {
            const codes = await detector.detect(videoRef.current);
            const raw = codes[0]?.rawValue?.trim();
            if (raw) {
              setScanForm((prev) => ({ ...prev, trackingNumber: raw, scanMethod: 'Camera Scan' }));
              setBanner(`Barcode detected: ${raw}`);
              stopCamera();
            }
          } catch {
            // ignore transient frame read errors
          }
        }, 450);
      } catch (err: unknown) {
        setCameraInfo(err instanceof Error ? `Camera error: ${err.message}` : 'Unable to access camera.');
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
      setError('Enter a valid shipment tracking number before attaching a POD photo.');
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
        fullDataUrl.length < 550_000 && /^data:image\/(png|jpeg|webp);base64,/.test(fullDataUrl) ? fullDataUrl : '';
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
        setScanForm((prev) => ({ ...prev, photoStoragePath: up.path, photoPreviewUrl: inlinePreview }));
        setBanner(`POD photo uploaded (${up.path}).`);
      } catch {
        if (inlinePreview) {
          setScanForm((prev) => ({
            ...prev,
            photoStoragePath: `pod/${targetShipment.trackingNumber}/${file.name}`,
            photoPreviewUrl: inlinePreview,
          }));
          setBanner('POD photo attached to delivery record.');
        } else {
          setError('Photo exceeds 400 KB limit when Storage is unconfigured.');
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
    if (!scanForm.trackingNumber.trim()) {
      setError('Enter or select a tracking number first.');
      return;
    }
    try {
      const signatureDataUrl =
        scanForm.status === 'Delivered' && hasSignatureStroke && sigCanvasRef.current
          ? sigCanvasRef.current.toDataURL('image/png')
          : undefined;
      const res = await apiRequest<{ shipment: ShipmentRecord }>('/api/staff/scan', {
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
      setBanner(`Scan recorded for ${res.shipment.trackingNumber}: "${res.shipment.status}".`);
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

  const handlePublishGpsCheckin = async () => {
    if (!gpsConsent || !scanForm.trackingNumber.trim()) {
      setError('Enter a tracking number and enable GPS consent first.');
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
          setBanner(`GPS check-in published for ${scanForm.trackingNumber}.`);
          await loadAdminData();
        } catch (err: unknown) {
          setError(err instanceof Error ? err.message : 'Failed to publish GPS check-in.');
        } finally {
          setGpsBusy(false);
        }
      },
      (geoErr) => {
        setGpsBusy(false);
        setError(`Location unavailable: ${geoErr.message}`);
      },
      { enableHighAccuracy: false, timeout: 10_000 }
    );
  };

  const handleRevokeGpsCheckin = async () => {
    if (!scanForm.trackingNumber.trim()) return;
    setGpsBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/driver/gps-checkin/${encodeURIComponent(scanForm.trackingNumber)}`, {
        method: 'DELETE',
      });
      setGpsConsent(false);
      setBanner(`Driver GPS data cleared for ${scanForm.trackingNumber}.`);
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
      setBanner('Delivery driver assigned.');
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Driver assignment failed.');
    }
  };

  const handleFacilityTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBanner(null);
    if (!transferForm.trackingNumber.trim()) {
      setError('Select a shipment tracking number first.');
      return;
    }
    try {
      const res = await apiRequest<{ transfer: FacilityTransferRecord; shipment: ShipmentRecord }>(
        '/api/admin/facilities/transfer',
        { method: 'POST', body: JSON.stringify(transferForm) }
      );
      setBanner(`Facility operation "${res.transfer.actionType}" recorded for ${res.shipment.trackingNumber}.`);
      setTransferForm((prev) => ({ ...prev, notes: '' }));
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Facility operation failed.');
    }
  };

  const handleCreateFacility = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/admin/facilities', { method: 'POST', body: JSON.stringify(facForm) });
      setFacForm({
        code: '',
        name: '',
        type: 'Origin Sorting Hub',
        city: '',
        country: 'DE',
        address: '',
        operatingHours: '24/7 Sort & Dispatch',
      });
      setBanner('Facility added to network.');
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to add facility.');
    }
  };

  const handleCreateManifest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const trackingNumbers = manifestForm.trackingNumbersText
        .split(/[\s,;]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const res = await apiRequest<{ manifest: CargoManifestRecord }>('/api/admin/manifests', {
        method: 'POST',
        body: JSON.stringify({ ...manifestForm, trackingNumbers }),
      });
      setBanner(`Cargo manifest ${res.manifest.manifestCode} created.`);
      setManifestForm((prev) => ({ ...prev, vesselOrFlightRef: '', trackingNumbersText: '', notes: '' }));
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create cargo manifest.');
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/admin/users', { method: 'POST', body: JSON.stringify(staffForm) });
      setStaffForm({
        fullName: '',
        email: '',
        password: '',
        role: 'warehouse_staff',
        assignedFacilityCode: 'FRA-HUB-01',
      });
      setBanner('Staff account created.');
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to create staff account.');
    }
  };

  const handleAssignStaffFacility = async (staffId: string, facilityCode: string) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/staff/${staffId}/facility`, {
        method: 'PATCH',
        body: JSON.stringify({ facilityCode }),
      });
      setBanner('Staff facility updated.');
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Facility update failed.');
    }
  };

  const handleUpdateUserRole = async (targetId: string, role: UserRole, discount: number) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/users/${targetId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role, negotiatedDiscountPct: discount }),
      });
      setBanner('User role updated.');
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Role update failed.');
    }
  };

  const handleOfflineSettlement = async (inv: InvoiceRecord, method: 'wire' | 'net30') => {
    setError(null);
    const reference = (offlineSettlementRef[inv.id] || '').trim() || `${method.toUpperCase()}-${inv.invoiceNumber}`;
    try {
      await apiRequest(`/api/admin/invoices/${inv.id}/settle-offline`, {
        method: 'POST',
        body: JSON.stringify({ method, reference }),
      });
      setBanner(`Invoice ${inv.invoiceNumber} settled.`);
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to settle invoice.');
    }
  };

  const handleSaveRate = async (rate: ServiceRateConfig) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/rates/${rate.id}`, { method: 'PUT', body: JSON.stringify(rate) });
      setBanner(`Updated tariff for ${rate.name}.`);
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save tariff.');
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
      setBanner('Compliance policy updated.');
      await loadAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save compliance settings.');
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

  // Role-gated main navigation
  const allTabs: Array<{ id: AdminTab; label: string; icon: typeof LayoutDashboard; roles: UserRole[] }> = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      icon: LayoutDashboard,
      roles: ['super_admin', 'operations_admin', 'warehouse_staff'],
    },
    {
      id: 'shipments',
      label: 'Shipments',
      icon: Package,
      roles: ['super_admin', 'operations_admin', 'warehouse_staff', 'customer_support'],
    },
    {
      id: 'tracking',
      label: user.role === 'delivery_driver' ? 'Deliveries & POD' : 'Tracking',
      icon: ClipboardList,
      roles: ['super_admin', 'operations_admin', 'warehouse_staff', 'delivery_driver'],
    },
    {
      id: 'customers',
      label: 'Customers',
      icon: Users,
      roles: ['super_admin', 'operations_admin', 'customer_support', 'finance_officer'],
    },
    {
      id: 'staff',
      label: 'Staff',
      icon: UserCheck,
      roles: ['super_admin', 'operations_admin'],
    },
    {
      id: 'operations',
      label: user.role === 'collection_courier' ? 'Pickup Run Sheet' : 'Operations',
      icon: Building2,
      roles: ['super_admin', 'operations_admin', 'warehouse_staff', 'collection_courier', 'customer_support'],
    },
    {
      id: 'reports',
      label: 'Reports',
      icon: FileBarChart2,
      roles: ['super_admin', 'operations_admin', 'finance_officer'],
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: Settings,
      roles: ['super_admin', 'operations_admin'],
    },
  ];

  const navItems = allTabs.filter((t) => t.roles.includes(user.role));

  const pendingCount =
    overview?.metrics.pendingCount ??
    shipments.filter((s) =>
      ['Shipment booking', 'Order Created', 'Payment Confirmed', 'Collection scheduled', 'Pickup Scheduled'].includes(
        s.status
      )
    ).length;

  const filteredShipments = shipments.filter((s) => {
    const q = shipmentSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      s.trackingNumber.toLowerCase().includes(q) ||
      s.senderName.toLowerCase().includes(q) ||
      s.recipientName.toLowerCase().includes(q) ||
      s.recipientCity.toLowerCase().includes(q) ||
      s.status.toLowerCase().includes(q)
    );
  });

  const customerAccounts = customers.filter((u) => u.role === 'customer');
  const filteredCustomers = customerAccounts.filter((c) => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      c.fullName.toLowerCase().includes(q) ||
      c.email.toLowerCase().includes(q) ||
      (c.companyName || '').toLowerCase().includes(q)
    );
  });

  const activeTitle =
    tab === 'create_shipment'
      ? 'Create New Shipment'
      : navItems.find((n) => n.id === tab)?.label || 'Dashboard';

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-slate-50 flex flex-col lg:flex-row">
      {/* Sidebar */}
      <aside className="w-full lg:w-64 bg-[#0B1F3A] text-white shrink-0 p-4 lg:p-5 flex flex-col justify-between gap-6">
        <div className="space-y-5">
          <div className="space-y-1 pb-4 border-b border-white/15">
            <div className="text-xs text-slate-300 uppercase tracking-wider">{ROLE_PORTAL_TITLES[user.role]}</div>
            <div className="font-display font-bold text-base truncate">{user.fullName}</div>
            <div className="text-xs font-mono text-emerald-300">{user.role}</div>
            {user.assignedFacilityCode && (
              <div className="text-xs font-mono text-slate-300">Hub: {user.assignedFacilityCode}</div>
            )}
          </div>

          <nav className="flex lg:flex-col gap-1 overflow-x-auto pb-2 lg:pb-0">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id || (item.id === 'shipments' && tab === 'create_shipment');
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTab(item.id)}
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
        </div>

        <div className="hidden lg:flex flex-col gap-2 pt-4 border-t border-white/15">
          <button
            type="button"
            onClick={onLogout}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2.5 text-xs font-semibold text-white bg-white/10 hover:bg-white/20 rounded-md cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Log Out</span>
          </button>
          <button
            type="button"
            onClick={onBackToPublic}
            className="text-xs text-slate-300 hover:text-white underline text-left cursor-pointer"
          >
            ← Public Website
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-5 sm:p-8 max-w-[1200px] space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <div className="text-xs text-slate-500">
              {ROLE_PORTAL_TITLES[user.role]} / {activeTitle}
            </div>
            <h1 className="text-2xl font-display font-bold text-[#0B1F3A]">{activeTitle}</h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {canCreateShipment && (
              <button
                type="button"
                onClick={() => navigateTab('create_shipment')}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>CREATE NEW SHIPMENT</span>
              </button>
            )}
            <button
              type="button"
              onClick={onLogout}
              className="lg:hidden inline-flex items-center gap-1.5 px-3.5 py-2.5 text-sm font-semibold text-[#0B1F3A] border border-slate-300 bg-white hover:bg-slate-100 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Log Out</span>
            </button>
          </div>
        </div>

        {banner && (
          <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-md text-sm text-emerald-900 flex items-center justify-between gap-3">
            <span>{banner}</span>
            <button type="button" onClick={() => setBanner(null)} className="text-xs underline cursor-pointer shrink-0">
              Dismiss
            </button>
          </div>
        )}
        {error && (
          <div className="p-3.5 bg-red-50 border border-red-200 rounded-md text-sm text-red-800">{error}</div>
        )}

        {/* TAB: DASHBOARD */}
        {tab === 'dashboard' && (
          <div className="space-y-6">
            {/* Key KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="text-xs text-slate-500">Total Shipments</div>
                <div className="text-3xl font-display font-bold font-mono tabular-nums text-[#0B1F3A] mt-1">
                  {overview?.metrics.totalShipments ?? shipments.length}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="text-xs text-slate-500">Pending Shipments</div>
                <div className="text-3xl font-display font-bold font-mono tabular-nums text-[#EA580C] mt-1">
                  {pendingCount}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="text-xs text-slate-500">In Transit</div>
                <div className="text-3xl font-display font-bold font-mono tabular-nums text-[#1D4ED8] mt-1">
                  {overview?.metrics.inTransitCount ?? 0}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="text-xs text-slate-500">Delivered</div>
                <div className="text-3xl font-display font-bold font-mono tabular-nums text-emerald-700 mt-1">
                  {overview?.metrics.deliveredCount ?? 0}
                </div>
              </div>
            </div>

            {/* Quick Actions */}
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h2 className="text-sm font-display font-bold text-[#0B1F3A]">Quick Actions</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {canCreateShipment && (
                  <button
                    type="button"
                    onClick={() => navigateTab('create_shipment')}
                    className="h-11 px-4 inline-flex items-center justify-center gap-2 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4 shrink-0" />
                    <span>Create New Shipment</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => navigateTab('shipments')}
                  className="h-11 px-4 inline-flex items-center justify-center gap-2 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer whitespace-nowrap"
                >
                  <Package className="w-4 h-4 shrink-0" />
                  <span>Manage Shipments</span>
                </button>
                {canUpdateTracking && (
                  <button
                    type="button"
                    onClick={() => navigateTab('tracking')}
                    className="h-11 px-4 inline-flex items-center justify-center gap-2 text-sm font-semibold text-[#0B1F3A] bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-md cursor-pointer whitespace-nowrap"
                  >
                    <ClipboardList className="w-4 h-4 shrink-0" />
                    <span>Update Tracking</span>
                  </button>
                )}
                {['super_admin', 'operations_admin'].includes(user.role) && (
                  <button
                    type="button"
                    onClick={() => navigateTab('customers')}
                    className="h-11 px-4 inline-flex items-center justify-center gap-2 text-sm font-semibold text-[#0B1F3A] bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-md cursor-pointer whitespace-nowrap"
                  >
                    <Users className="w-4 h-4 shrink-0" />
                    <span>Manage Customers</span>
                  </button>
                )}
              </div>
            </div>

            {/* Recent Shipments */}
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">Recent Shipments</h2>
                <button
                  type="button"
                  onClick={() => navigateTab('shipments')}
                  className="text-xs font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  View All Shipments →
                </button>
              </div>
              {shipments.length === 0 ? (
                <div className="p-8 text-center space-y-4">
                  <Package className="w-10 h-10 text-slate-400 mx-auto" />
                  <p className="text-sm font-semibold text-[#0B1F3A]">
                    No shipments yet. Create your first shipment.
                  </p>
                  {canCreateShipment && (
                    <button
                      type="button"
                      onClick={() => navigateTab('create_shipment')}
                      className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      <span>CREATE NEW SHIPMENT</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="py-3 px-4 font-semibold">Tracking ID</th>
                        <th className="py-3 px-4 font-semibold">Sender → Recipient</th>
                        <th className="py-3 px-4 font-semibold">Status</th>
                        <th className="py-3 px-4 font-semibold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {shipments.slice(0, 8).map((s) => (
                        <tr key={s.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4 font-mono font-semibold text-[#0B1F3A] whitespace-nowrap">
                            {s.trackingNumber}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-700">
                            <div className="font-medium text-slate-900">
                              {s.senderName} → {s.recipientName}
                            </div>
                            <div className="text-slate-500">
                              {s.senderCity} ({s.senderCountry}) → {s.recipientCity} ({s.recipientCountry})
                            </div>
                          </td>
                          <td className="py-3 px-4 text-xs">
                            <div className="font-semibold text-slate-900">{s.status}</div>
                            <div className="text-slate-500">{s.currentLocation}</div>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                            {canUpdateTracking && (
                              <button
                                type="button"
                                onClick={() => {
                                  handleOpenTrackingRecord(s);
                                  navigateTab('tracking');
                                }}
                                className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded cursor-pointer"
                              >
                                Add Tracking Update
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setLabelShipment(s)}
                              className="px-3 py-1.5 text-xs font-semibold text-[#0B1F3A] border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                            >
                              Print Label
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB: SHIPMENTS */}
        {tab === 'shipments' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={shipmentSearch}
                  onChange={(e) => setShipmentSearch(e.target.value)}
                  placeholder="Search tracking #, sender, recipient, city..."
                  className="w-full h-10 pl-9 pr-3 text-sm bg-white border border-slate-300 rounded-md"
                />
              </div>
              {canCreateShipment && (
                <button
                  type="button"
                  onClick={() => navigateTab('create_shipment')}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>CREATE NEW SHIPMENT</span>
                </button>
              )}
            </div>

            {shipments.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-4">
                <Package className="w-10 h-10 text-slate-400 mx-auto" />
                <div className="space-y-1">
                  <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                    No shipments yet. Create your first shipment.
                  </h2>
                  <p className="text-sm text-slate-600">
                    Create a shipment to generate a tracking ID, initial checkpoint, and shipping label.
                  </p>
                </div>
                {canCreateShipment && (
                  <button
                    type="button"
                    onClick={() => navigateTab('create_shipment')}
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>CREATE NEW SHIPMENT</span>
                  </button>
                )}
              </div>
            ) : filteredShipments.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-lg p-6 text-center text-sm text-slate-600">
                No shipments matched "{shipmentSearch}".
              </div>
            ) : (
              <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="py-3 px-4 font-semibold">Tracking ID</th>
                      <th className="py-3 px-4 font-semibold">Sender → Recipient</th>
                      <th className="py-3 px-4 font-semibold">Status & Location</th>
                      <th className="py-3 px-4 font-semibold">Driver</th>
                      <th className="py-3 px-4 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredShipments.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-mono font-semibold text-[#0B1F3A] whitespace-nowrap">
                          <div>{s.trackingNumber}</div>
                          <div className="text-[11px] font-sans text-slate-500">
                            {s.actualWeightKg} kg · {s.currency} {s.totalCostUsd.toFixed(2)}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-700">
                          <div className="font-medium text-slate-900">
                            {s.senderName} → {s.recipientName}
                          </div>
                          <div>
                            {s.senderCity} ({s.senderCountry}) → {s.recipientCity} ({s.recipientCountry})
                          </div>
                          <div className="font-mono text-slate-500">
                            {s.originFacilityCode} → {s.destinationFacilityCode}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-xs">
                          <div className="font-semibold text-slate-900">{s.status}</div>
                          <div className="text-slate-500">{s.currentLocation}</div>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 space-y-1">
                          <div>{s.assignedDriverName || 'Unassigned'}</div>
                          {canCreateShipment && overview?.drivers && overview.drivers.length > 0 && (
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
                          {canUpdateTracking && (
                            <button
                              type="button"
                              onClick={() => {
                                handleOpenTrackingRecord(s);
                                navigateTab('tracking');
                              }}
                              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded cursor-pointer"
                            >
                              Add Tracking Update
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setLabelShipment(s)}
                            className="px-3 py-1.5 text-xs font-semibold text-[#0B1F3A] border border-slate-300 bg-white hover:bg-slate-50 rounded cursor-pointer"
                          >
                            Label
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB: CREATE NEW SHIPMENT */}
        {tab === 'create_shipment' && canCreateShipment && (
          <div className="space-y-6">
            {createdShipmentResult && (
              <div className="bg-emerald-50 border border-emerald-300 rounded-lg p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-emerald-900 font-display font-bold text-lg">
                      <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                      <span>Shipment Created & Saved</span>
                    </div>
                    <p className="text-sm text-emerald-800">
                      Tracking Number:{' '}
                      <strong className="font-mono text-base text-[#0B1F3A]">
                        {createdShipmentResult.trackingNumber}
                      </strong>
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleCopy(createdShipmentResult.trackingNumber)}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-bold text-[#0B1F3A] bg-white border border-emerald-400 hover:bg-emerald-100 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copiedId === createdShipmentResult.trackingNumber ? (
                      <Check className="w-4 h-4 text-emerald-600" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                    <span>
                      {copiedId === createdShipmentResult.trackingNumber ? 'Copied' : 'Copy Tracking ID'}
                    </span>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 pt-3 border-t border-emerald-200 text-xs">
                  <div>
                    <span className="text-emerald-700 block">Status</span>
                    <span className="font-semibold text-[#0B1F3A]">{createdShipmentResult.status}</span>
                  </div>
                  <div>
                    <span className="text-emerald-700 block">Route</span>
                    <span className="font-semibold text-[#0B1F3A]">
                      {createdShipmentResult.senderCity} ({createdShipmentResult.senderCountry}) →{' '}
                      {createdShipmentResult.recipientCity} ({createdShipmentResult.recipientCountry})
                    </span>
                  </div>
                  <div>
                    <span className="text-emerald-700 block">Service</span>
                    <span className="font-semibold text-[#0B1F3A]">{createdShipmentResult.serviceName}</span>
                  </div>
                  <div>
                    <span className="text-emerald-700 block">Chargeable Weight & Total</span>
                    <span className="font-mono font-bold text-[#0B1F3A] tabular-nums">
                      {createdShipmentResult.chargeableWeightKg} kg · {createdShipmentResult.currency}{' '}
                      {createdShipmentResult.totalCostUsd.toFixed(2)}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => setLabelShipment(createdShipmentResult)}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Print Shipping Label</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      handleOpenTrackingRecord(createdShipmentResult);
                      navigateTab('tracking');
                    }}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
                  >
                    Add Tracking Update
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTab('shipments')}
                    className="px-4 py-2 text-xs font-semibold text-[#0B1F3A] bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                  >
                    View Shipments
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreatedShipmentResult(null)}
                    className="px-4 py-2 text-xs font-semibold text-slate-700 underline cursor-pointer"
                  >
                    Create Another
                  </button>
                </div>
              </div>
            )}

            <form
              onSubmit={handleCreateAdminShipment}
              className="bg-white border border-slate-200 rounded-lg p-6 space-y-6"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 pb-4">
                <div>
                  <h2 className="text-lg font-display font-bold text-[#0B1F3A]">New Shipment Details</h2>
                  <p className="text-xs text-slate-600">
                    Generates a unique NINECARGO tracking ID, initial tracking checkpoint, and invoice record.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => navigateTab('shipments')}
                  className="text-xs font-semibold text-slate-600 hover:text-[#0B1F3A] underline cursor-pointer self-start sm:self-center"
                >
                  Back to Shipments
                </button>
              </div>

              {/* Sender & Recipient */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="space-y-3">
                  <h3 className="text-sm font-display font-bold text-[#0B1F3A]">Sender Information</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="adm-s-name" className="block text-xs font-medium text-slate-700 mb-1">
                        Sender Name *
                      </label>
                      <input
                        id="adm-s-name"
                        type="text"
                        required
                        value={createForm.senderName}
                        onChange={(e) => setCreateForm({ ...createForm, senderName: e.target.value })}
                        placeholder="Full name"
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label htmlFor="adm-s-phone" className="block text-xs font-medium text-slate-700 mb-1">
                        Sender Phone *
                      </label>
                      <input
                        id="adm-s-phone"
                        type="tel"
                        required
                        value={createForm.senderPhone}
                        onChange={(e) => setCreateForm({ ...createForm, senderPhone: e.target.value })}
                        placeholder="+49 69 5550 1000"
                        className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="adm-s-email" className="block text-xs font-medium text-slate-700 mb-1">
                        Sender Email
                      </label>
                      <input
                        id="adm-s-email"
                        type="email"
                        value={createForm.senderEmail}
                        onChange={(e) => setCreateForm({ ...createForm, senderEmail: e.target.value })}
                        placeholder="customer@example.com"
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label htmlFor="adm-s-comp" className="block text-xs font-medium text-slate-700 mb-1">
                        Company (Optional)
                      </label>
                      <input
                        id="adm-s-comp"
                        type="text"
                        value={createForm.senderCompany}
                        onChange={(e) => setCreateForm({ ...createForm, senderCompany: e.target.value })}
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="adm-s-addr" className="block text-xs font-medium text-slate-700 mb-1">
                      Origin Street Address *
                    </label>
                    <input
                      id="adm-s-addr"
                      type="text"
                      required
                      value={createForm.senderAddress}
                      onChange={(e) => setCreateForm({ ...createForm, senderAddress: e.target.value })}
                      placeholder="Street and house/building number"
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label htmlFor="adm-s-city" className="block text-xs font-medium text-slate-700 mb-1">
                        Origin City *
                      </label>
                      <input
                        id="adm-s-city"
                        type="text"
                        required
                        value={createForm.senderCity}
                        onChange={(e) => setCreateForm({ ...createForm, senderCity: e.target.value })}
                        placeholder="Frankfurt"
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label htmlFor="adm-s-zip" className="block text-xs font-medium text-slate-700 mb-1">
                        Postal Code
                      </label>
                      <input
                        id="adm-s-zip"
                        type="text"
                        value={createForm.senderPostalCode}
                        onChange={(e) => setCreateForm({ ...createForm, senderPostalCode: e.target.value })}
                        className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label htmlFor="adm-s-country" className="block text-xs font-medium text-slate-700 mb-1">
                        Origin Country *
                      </label>
                      <select
                        id="adm-s-country"
                        value={createForm.senderCountry}
                        onChange={(e) => setCreateForm({ ...createForm, senderCountry: e.target.value })}
                        className="w-full h-10 px-2.5 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        {countries.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.name} ({c.code})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <div className="space-y-3">
                  <h3 className="text-sm font-display font-bold text-[#0B1F3A]">Recipient Information</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="adm-r-name" className="block text-xs font-medium text-slate-700 mb-1">
                        Recipient Name *
                      </label>
                      <input
                        id="adm-r-name"
                        type="text"
                        required
                        value={createForm.recipientName}
                        onChange={(e) => setCreateForm({ ...createForm, recipientName: e.target.value })}
                        placeholder="Full name"
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label htmlFor="adm-r-phone" className="block text-xs font-medium text-slate-700 mb-1">
                        Recipient Phone *
                      </label>
                      <input
                        id="adm-r-phone"
                        type="tel"
                        required
                        value={createForm.recipientPhone}
                        onChange={(e) => setCreateForm({ ...createForm, recipientPhone: e.target.value })}
                        placeholder="+1 212 555 0140"
                        className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="adm-r-email" className="block text-xs font-medium text-slate-700 mb-1">
                        Recipient Email
                      </label>
                      <input
                        id="adm-r-email"
                        type="email"
                        value={createForm.recipientEmail}
                        onChange={(e) => setCreateForm({ ...createForm, recipientEmail: e.target.value })}
                        placeholder="recipient@example.com"
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label htmlFor="adm-r-comp" className="block text-xs font-medium text-slate-700 mb-1">
                        Company (Optional)
                      </label>
                      <input
                        id="adm-r-comp"
                        type="text"
                        value={createForm.recipientCompany}
                        onChange={(e) => setCreateForm({ ...createForm, recipientCompany: e.target.value })}
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="adm-r-addr" className="block text-xs font-medium text-slate-700 mb-1">
                      Delivery Street Address *
                    </label>
                    <input
                      id="adm-r-addr"
                      type="text"
                      required
                      value={createForm.recipientAddress}
                      onChange={(e) => setCreateForm({ ...createForm, recipientAddress: e.target.value })}
                      placeholder="Street and suite/apartment"
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label htmlFor="adm-r-city" className="block text-xs font-medium text-slate-700 mb-1">
                        Destination City *
                      </label>
                      <input
                        id="adm-r-city"
                        type="text"
                        required
                        value={createForm.recipientCity}
                        onChange={(e) => setCreateForm({ ...createForm, recipientCity: e.target.value })}
                        placeholder="New York"
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label htmlFor="adm-r-zip" className="block text-xs font-medium text-slate-700 mb-1">
                        Postal Code
                      </label>
                      <input
                        id="adm-r-zip"
                        type="text"
                        value={createForm.recipientPostalCode}
                        onChange={(e) => setCreateForm({ ...createForm, recipientPostalCode: e.target.value })}
                        className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label htmlFor="adm-r-country" className="block text-xs font-medium text-slate-700 mb-1">
                        Destination Country *
                      </label>
                      <select
                        id="adm-r-country"
                        value={createForm.recipientCountry}
                        onChange={(e) => setCreateForm({ ...createForm, recipientCountry: e.target.value })}
                        className="w-full h-10 px-2.5 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        {countries.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.name} ({c.code})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              {/* Package & Dimensions */}
              <div className="pt-4 border-t border-slate-200 space-y-4">
                <h3 className="text-sm font-display font-bold text-[#0B1F3A]">Package & Weight</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                  <div className="lg:col-span-2">
                    <label htmlFor="adm-desc" className="block text-xs font-medium text-slate-700 mb-1">
                      Package Description *
                    </label>
                    <input
                      id="adm-desc"
                      type="text"
                      required
                      value={createForm.description}
                      onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })}
                      placeholder="e.g. Electronic sensors, retail boxes"
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label htmlFor="adm-wt" className="block text-xs font-medium text-slate-700 mb-1">
                      Weight (kg) *
                    </label>
                    <input
                      id="adm-wt"
                      type="number"
                      min="0.1"
                      step="0.1"
                      required
                      value={createForm.weightKg}
                      onChange={(e) => setCreateForm({ ...createForm, weightKg: e.target.value })}
                      placeholder="12.5"
                      className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label htmlFor="adm-l" className="block text-xs font-medium text-slate-700 mb-1">
                      Length (cm) *
                    </label>
                    <input
                      id="adm-l"
                      type="number"
                      min="1"
                      required
                      value={createForm.lengthCm}
                      onChange={(e) => setCreateForm({ ...createForm, lengthCm: e.target.value })}
                      placeholder="40"
                      className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label htmlFor="adm-w" className="block text-xs font-medium text-slate-700 mb-1">
                      Width (cm) *
                    </label>
                    <input
                      id="adm-w"
                      type="number"
                      min="1"
                      required
                      value={createForm.widthCm}
                      onChange={(e) => setCreateForm({ ...createForm, widthCm: e.target.value })}
                      placeholder="30"
                      className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label htmlFor="adm-h" className="block text-xs font-medium text-slate-700 mb-1">
                      Height (cm) *
                    </label>
                    <input
                      id="adm-h"
                      type="number"
                      min="1"
                      required
                      value={createForm.heightCm}
                      onChange={(e) => setCreateForm({ ...createForm, heightCm: e.target.value })}
                      placeholder="25"
                      className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label htmlFor="adm-cat" className="block text-xs font-medium text-slate-700 mb-1">
                      Category
                    </label>
                    <select
                      id="adm-cat"
                      value={createForm.packageCategory}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, packageCategory: e.target.value as PackageCategory })
                      }
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      <option value="Documents & Parcels">Documents & Parcels</option>
                      <option value="E-commerce Retail Goods">E-commerce Retail Goods</option>
                      <option value="Industrial Machinery & Parts">Industrial Machinery & Parts</option>
                      <option value="Electronics (Non-Hazmat)">Electronics (Non-Hazmat)</option>
                      <option value="Apparel & Textiles">Apparel & Textiles</option>
                      <option value="Medical & Laboratory Supplies">Medical & Laboratory Supplies</option>
                      <option value="Commercial Bulk Pallets">Commercial Bulk Pallets</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="adm-val" className="block text-xs font-medium text-slate-700 mb-1">
                      Declared Value (USD)
                    </label>
                    <input
                      id="adm-val"
                      type="number"
                      min="0"
                      value={createForm.declaredValueUsd}
                      onChange={(e) => setCreateForm({ ...createForm, declaredValueUsd: e.target.value })}
                      className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label htmlFor="adm-svc" className="block text-xs font-medium text-slate-700 mb-1">
                      Shipping Service *
                    </label>
                    <select
                      id="adm-svc"
                      value={createForm.serviceMethod}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, serviceMethod: e.target.value as ServiceMethodId })
                      }
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      <option value="express_air">International Express Air</option>
                      <option value="standard_international">Standard International Parcel</option>
                      <option value="air_freight">Consolidated Air Freight</option>
                      <option value="sea_freight">Ocean Container Freight</option>
                      <option value="commercial_cargo">Commercial Cargo</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="adm-curr" className="block text-xs font-medium text-slate-700 mb-1">
                      Currency
                    </label>
                    <select
                      id="adm-curr"
                      value={createForm.currency}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, currency: e.target.value as 'USD' | 'EUR' | 'GBP' | 'CAD' })
                      }
                      className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md bg-white"
                    >
                      <option value="USD">USD ($)</option>
                      <option value="EUR">EUR (€)</option>
                      <option value="GBP">GBP (£)</option>
                      <option value="CAD">CAD ($)</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Pickup / Drop-off */}
              <div className="pt-4 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="adm-coll" className="block text-xs font-medium text-slate-700 mb-1">
                    Pickup or Drop-Off
                  </label>
                  <select
                    id="adm-coll"
                    value={createForm.collectionMethod}
                    onChange={(e) =>
                      setCreateForm({ ...createForm, collectionMethod: e.target.value as 'pickup' | 'dropoff' })
                    }
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="pickup">Courier Pickup</option>
                    <option value="dropoff">Drop-off at NINECARGO Hub</option>
                  </select>
                </div>
                {createForm.collectionMethod === 'pickup' && (
                  <>
                    <div>
                      <label htmlFor="adm-pdate" className="block text-xs font-medium text-slate-700 mb-1">
                        Pickup Date
                      </label>
                      <input
                        id="adm-pdate"
                        type="date"
                        value={createForm.pickupDate}
                        onChange={(e) => setCreateForm({ ...createForm, pickupDate: e.target.value })}
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label htmlFor="adm-pwin" className="block text-xs font-medium text-slate-700 mb-1">
                        Pickup Window
                      </label>
                      <select
                        id="adm-pwin"
                        value={createForm.pickupWindow}
                        onChange={(e) => setCreateForm({ ...createForm, pickupWindow: e.target.value })}
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        <option value="09:00 – 13:00 Local">09:00 – 13:00 Local</option>
                        <option value="13:00 – 17:00 Local">13:00 – 17:00 Local</option>
                      </select>
                    </div>
                  </>
                )}
              </div>

              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => navigateTab('shipments')}
                  className="px-4 py-2.5 text-sm font-semibold text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingShipment}
                  className="px-6 py-2.5 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer disabled:opacity-60"
                >
                  {creatingShipment ? 'Creating Shipment...' : 'Create Shipment'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* TAB: TRACKING (Manual Tracking Update + Barcode Scanner + Driver POD) */}
        {tab === 'tracking' && (() => {
          const query = trackingSearch.trim().toLowerCase();
          const matchingShipments = shipments.filter((sh) => {
            if (!query) return true;
            return (
              sh.trackingNumber.toLowerCase().includes(query) ||
              sh.senderName.toLowerCase().includes(query) ||
              sh.customerEmail.toLowerCase().includes(query) ||
              sh.recipientName.toLowerCase().includes(query) ||
              sh.currentLocation.toLowerCase().includes(query)
            );
          });
          const sortedHistory = selectedTrackingShipment
            ? [...selectedTrackingShipment.events].sort(
                (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
              )
            : [];

          return (
            <div className="space-y-8">
              {/* Driver Final-Mile Deliveries */}
              {(user.role === 'delivery_driver' || user.role === 'operations_admin' || user.role === 'super_admin') &&
                driverAssignments.deliveries.length > 0 && (
                  <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                    <div className="flex items-center gap-2">
                      <Navigation className="w-4 h-4 text-[#EA580C]" />
                      <h2 className="text-base font-display font-bold text-[#0B1F3A]">Assigned Driver Deliveries</h2>
                    </div>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {driverAssignments.deliveries.map((s) => (
                        <div key={s.id} className="border border-slate-200 rounded-lg p-4 space-y-3 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-mono text-sm font-bold text-[#0B1F3A]">{s.trackingNumber}</span>
                            <span className="font-semibold text-[#1D4ED8]">{s.status}</span>
                          </div>
                          <div className="text-slate-700">
                            {s.recipientName} · {s.recipientPhone} · {s.recipientAddress}, {s.recipientCity}
                          </div>
                          {s.status !== 'Delivered' && (
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={() => handleDriverQuickStatus(s, 'Out for delivery')}
                                className="px-3 py-1.5 font-semibold text-white bg-[#0B1F3A] rounded cursor-pointer"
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
                                className="px-3 py-1.5 font-semibold text-amber-800 border border-amber-300 bg-amber-50 rounded cursor-pointer"
                              >
                                Report Attempt
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setScanForm((prev) => ({
                                    ...prev,
                                    trackingNumber: s.trackingNumber,
                                    status: 'Delivered',
                                    facilityCode: s.currentFacilityCode || s.destinationFacilityCode,
                                    scanMethod: 'POD Signature',
                                    signedBy: s.recipientName,
                                  }))
                                }
                                className="px-3 py-1.5 font-semibold text-white bg-[#EA580C] rounded cursor-pointer"
                              >
                                Capture POD
                              </button>
                            </div>
                          )}
                          {attemptPanel && attemptPanel.shipmentId === s.id && (
                            <div className="p-3 bg-amber-50 border border-amber-200 rounded space-y-2">
                              <select
                                value={attemptPanel.reason}
                                onChange={(e) => setAttemptPanel({ ...attemptPanel, reason: e.target.value })}
                                className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                              >
                                {FAILED_DELIVERY_REASONS.map((r) => (
                                  <option key={r} value={r}>
                                    {r}
                                  </option>
                                ))}
                              </select>
                              <input
                                type="text"
                                placeholder="Notes..."
                                value={attemptPanel.notes}
                                onChange={(e) => setAttemptPanel({ ...attemptPanel, notes: e.target.value })}
                                className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                              />
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleDriverQuickStatus(
                                      s,
                                      'Delivery attempted',
                                      attemptPanel.reason,
                                      attemptPanel.notes || attemptPanel.reason
                                    )
                                  }
                                  className="px-3 py-1.5 font-semibold text-white bg-[#EA580C] rounded cursor-pointer"
                                >
                                  Save Attempt
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setAttemptPanel(null)}
                                  className="px-3 py-1.5 border border-slate-300 rounded bg-white cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              {/* Manual Tracking Management */}
              {canUpdateTracking && (
                <div className="space-y-6">
                  <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                          Select Shipment to Update Tracking
                        </h2>
                        <p className="text-xs text-slate-600">
                          Search by tracking ID, sender, or recipient to post a tracking checkpoint.
                        </p>
                      </div>
                      <span className="text-xs font-mono text-slate-500 tabular-nums">
                        {matchingShipments.length} of {shipments.length} shipments
                      </span>
                    </div>

                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={trackingSearch}
                        onChange={(e) => setTrackingSearch(e.target.value)}
                        placeholder="Search tracking number, customer, recipient, or location..."
                        className="w-full h-10 pl-9 pr-3 text-sm bg-slate-50 border border-slate-300 rounded-md"
                      />
                    </div>

                    {matchingShipments.length === 0 ? (
                      <div className="p-6 border border-slate-200 rounded-md text-center text-sm text-slate-600">
                        {shipments.length === 0
                          ? 'No shipments yet. Create a shipment first to manage tracking.'
                          : `No shipments matched "${trackingSearch}".`}
                      </div>
                    ) : (
                      <div className="overflow-x-auto border border-slate-200 rounded-md max-h-[260px] overflow-y-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                            <tr>
                              <th className="py-2.5 px-3 font-semibold">Tracking ID</th>
                              <th className="py-2.5 px-3 font-semibold">Route</th>
                              <th className="py-2.5 px-3 font-semibold">Status</th>
                              <th className="py-2.5 px-3 font-semibold">Location</th>
                              <th className="py-2.5 px-3 font-semibold text-right">Select</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {matchingShipments.map((sh) => {
                              const isSelected = selectedTrackingShipment?.trackingNumber === sh.trackingNumber;
                              return (
                                <tr key={sh.id} className={isSelected ? 'bg-orange-50/50' : 'hover:bg-slate-50'}>
                                  <td className="py-2.5 px-3 font-mono font-bold text-[#0B1F3A] whitespace-nowrap">
                                    {sh.trackingNumber}
                                  </td>
                                  <td className="py-2.5 px-3 text-slate-700">
                                    {sh.senderName} → {sh.recipientName} ({sh.recipientCity})
                                  </td>
                                  <td className="py-2.5 px-3 font-semibold text-[#1D4ED8] whitespace-nowrap">
                                    {sh.status}
                                  </td>
                                  <td className="py-2.5 px-3 text-slate-700">{sh.currentLocation}</td>
                                  <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                    <button
                                      type="button"
                                      onClick={() => handleOpenTrackingRecord(sh)}
                                      className={`px-3 py-1.5 text-xs font-semibold rounded cursor-pointer ${
                                        isSelected ? 'bg-[#EA580C] text-white' : 'bg-[#0B1F3A] text-white'
                                      }`}
                                    >
                                      {isSelected ? 'Selected' : 'Update Tracking'}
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

                  {selectedTrackingShipment && (
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                      <form
                        onSubmit={handleSaveManualTracking}
                        className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-4"
                      >
                        <div className="border-b border-slate-100 pb-3">
                          <h3 className="text-base font-display font-bold text-[#0B1F3A]">
                            Add Tracking Update ({selectedTrackingShipment.trackingNumber})
                          </h3>
                        </div>
                        <div>
                          <label htmlFor="mt-location" className="block text-xs font-medium text-slate-700 mb-1">
                            Current Location *
                          </label>
                          <input
                            id="mt-location"
                            type="text"
                            required
                            value={manualTrackForm.currentLocation}
                            onChange={(e) =>
                              setManualTrackForm({ ...manualTrackForm, currentLocation: e.target.value })
                            }
                            placeholder="e.g. Frankfurt Hub (DE)"
                            className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                          />
                        </div>
                        <div>
                          <label htmlFor="mt-status" className="block text-xs font-medium text-slate-700 mb-1">
                            Shipment Status *
                          </label>
                          <select
                            id="mt-status"
                            value={manualTrackForm.status}
                            onChange={(e) =>
                              setManualTrackForm({ ...manualTrackForm, status: e.target.value as ShipmentStatus })
                            }
                            className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                          >
                            <optgroup label="Core Courier Stages">
                              {SHIPMENT_STATUSES.map((st) => (
                                <option key={st} value={st}>
                                  {st}
                                </option>
                              ))}
                            </optgroup>
                            <optgroup label="Extended Lifecycle Stages">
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
                            <label htmlFor="mt-date" className="block text-xs font-medium text-slate-700 mb-1">
                              ETA Date
                            </label>
                            <input
                              id="mt-date"
                              type="date"
                              value={manualTrackForm.estimatedArrivalDate}
                              onChange={(e) =>
                                setManualTrackForm({ ...manualTrackForm, estimatedArrivalDate: e.target.value })
                              }
                              className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                            />
                          </div>
                          <div>
                            <label htmlFor="mt-time" className="block text-xs font-medium text-slate-700 mb-1">
                              ETA Time (UTC)
                            </label>
                            <input
                              id="mt-time"
                              type="time"
                              value={manualTrackForm.estimatedArrivalTime}
                              onChange={(e) =>
                                setManualTrackForm({ ...manualTrackForm, estimatedArrivalTime: e.target.value })
                              }
                              className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                            />
                          </div>
                        </div>
                        <div>
                          <label htmlFor="mt-pub" className="block text-xs font-medium text-slate-700 mb-1">
                            Public Update Note
                          </label>
                          <textarea
                            id="mt-pub"
                            rows={2}
                            value={manualTrackForm.publicNote}
                            onChange={(e) => setManualTrackForm({ ...manualTrackForm, publicNote: e.target.value })}
                            placeholder="Visible on public and customer tracking pages..."
                            className="w-full p-2.5 text-sm border border-slate-300 rounded-md"
                          />
                        </div>
                        <div>
                          <label htmlFor="mt-int" className="block text-xs font-medium text-slate-700 mb-1">
                            Internal Staff Note (Hidden)
                          </label>
                          <textarea
                            id="mt-int"
                            rows={2}
                            value={manualTrackForm.internalNote}
                            onChange={(e) => setManualTrackForm({ ...manualTrackForm, internalNote: e.target.value })}
                            className="w-full p-2.5 text-sm border border-slate-300 rounded-md bg-slate-50"
                          />
                        </div>
                        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={manualTrackForm.publicVisible}
                            onChange={(e) =>
                              setManualTrackForm({ ...manualTrackForm, publicVisible: e.target.checked })
                            }
                          />
                          <span>Show this update on public tracking</span>
                        </label>
                        <button
                          type="submit"
                          disabled={savingManualTrack}
                          className="w-full h-11 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer disabled:opacity-60"
                        >
                          {savingManualTrack ? 'Saving Update...' : 'Add Tracking Update'}
                        </button>
                      </form>

                      <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                          <h3 className="text-base font-display font-bold text-[#0B1F3A]">
                            Tracking History ({sortedHistory.length})
                          </h3>
                          {loadingTrackingDetail && (
                            <span className="text-xs text-slate-500 flex items-center gap-1">
                              <Clock className="w-3.5 h-3.5" /> Loading...
                            </span>
                          )}
                        </div>
                        {sortedHistory.length === 0 ? (
                          <p className="text-xs text-slate-500 py-4">No tracking events yet.</p>
                        ) : (
                          <div className="divide-y divide-slate-100 max-h-[520px] overflow-y-auto">
                            {sortedHistory.map((ev) => (
                              <div key={ev.id} className="py-3 space-y-1 text-xs">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-semibold text-sm text-[#0B1F3A]">{ev.status}</span>
                                  <span className="font-mono text-slate-500 tabular-nums">
                                    {new Date(ev.timestamp).toLocaleString()}
                                  </span>
                                </div>
                                <div className="text-slate-700">
                                  {ev.location} · {ev.handler} ({ev.publicVisible === false ? 'Internal Only' : 'Public'})
                                </div>
                                <p className="text-slate-600">{ev.notes}</p>
                                {ev.internalNotes && (
                                  <div className="p-2 bg-amber-50 border border-amber-200 rounded text-amber-900">
                                    Internal: {ev.internalNotes}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Barcode / Camera Scanner & POD Capture */}
              {allowedScanStatuses.length > 0 && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <form
                    onSubmit={handleBarcodeScan}
                    className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-6 space-y-4"
                  >
                    <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                      <div className="flex items-center gap-2">
                        <QrCode className="w-4 h-4 text-[#EA580C]" />
                        <h3 className="text-base font-display font-bold text-[#0B1F3A]">Barcode Scan & POD Capture</h3>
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
                        <video ref={videoRef} playsInline muted className="w-full h-40 object-cover rounded" />
                        {cameraInfo && <p className="text-[11px] text-slate-300">{cameraInfo}</p>}
                      </div>
                    )}
                    <input
                      type="text"
                      required
                      value={scanForm.trackingNumber}
                      onChange={(e) => setScanForm({ ...scanForm, trackingNumber: e.target.value })}
                      placeholder="Enter or scan tracking number (e.g. LBZ-...)"
                      className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                    />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <select
                        value={scanForm.status}
                        onChange={(e) => setScanForm({ ...scanForm, status: e.target.value as ShipmentStatus })}
                        className="h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        {allowedScanStatuses.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                      <select
                        value={scanForm.facilityCode}
                        onChange={(e) => setScanForm({ ...scanForm, facilityCode: e.target.value })}
                        className="h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        {(overview?.facilities || facilities).map((f) => (
                          <option key={f.code} value={f.code}>
                            {f.code} — {f.city}
                          </option>
                        ))}
                      </select>
                    </div>

                    {scanForm.status === 'Delivered' && (
                      <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-2.5">
                        <input
                          type="text"
                          required
                          placeholder="Signed by (Recipient full name)"
                          value={scanForm.signedBy}
                          onChange={(e) => setScanForm({ ...scanForm, signedBy: e.target.value })}
                          className="w-full h-9 px-3 text-sm border border-slate-300 rounded bg-white"
                        />
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-[#0B1F3A]">Signature</span>
                          <button type="button" onClick={clearSignatureCanvas} className="text-[#1D4ED8] underline cursor-pointer">
                            Clear
                          </button>
                        </div>
                        <canvas
                          ref={sigCanvasRef}
                          width={360}
                          height={96}
                          onPointerDown={handleSigPointerDown}
                          onPointerMove={handleSigPointerMove}
                          onPointerUp={handleSigPointerUp}
                          onPointerLeave={handleSigPointerUp}
                          className="w-full h-24 bg-white border border-slate-300 rounded touch-none cursor-crosshair"
                        />
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          disabled={podUploading}
                          onChange={handlePodPhotoSelect}
                          className="block w-full text-xs text-slate-600"
                        />
                      </div>
                    )}

                    <input
                      type="text"
                      placeholder="Scan note (optional)"
                      value={scanForm.notes}
                      onChange={(e) => setScanForm({ ...scanForm, notes: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                    <button
                      type="submit"
                      className="w-full h-10 text-sm font-bold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
                    >
                      Record Scan Update
                    </button>
                  </form>

                  <div className="lg:col-span-6 space-y-4">
                    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                      <h3 className="text-sm font-display font-bold text-[#0B1F3A]">Select Active Shipment to Scan</h3>
                      {shipments.length === 0 ? (
                        <p className="text-xs text-slate-500">No shipments available yet.</p>
                      ) : (
                        <div className="divide-y divide-slate-100 max-h-[260px] overflow-y-auto">
                          {shipments.map((s) => (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() =>
                                setScanForm((prev) => ({
                                  ...prev,
                                  trackingNumber: s.trackingNumber,
                                  facilityCode: s.currentFacilityCode || s.originFacilityCode,
                                }))
                              }
                              className="w-full py-2.5 px-2 text-left hover:bg-slate-50 flex items-center justify-between gap-3 cursor-pointer"
                            >
                              <div>
                                <div className="font-mono text-xs font-bold text-[#0B1F3A]">{s.trackingNumber}</div>
                                <div className="text-xs text-slate-500">
                                  {s.originFacilityCode} → {s.destinationFacilityCode} · {s.recipientCity}
                                </div>
                              </div>
                              <span className="text-xs font-semibold text-[#1D4ED8]">{s.status}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {['delivery_driver', 'collection_courier', 'operations_admin', 'super_admin'].includes(user.role) && (
                      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                        <div className="flex items-center gap-2 text-sm font-display font-bold text-[#0B1F3A]">
                          <MapPin className="w-4 h-4 text-[#1D4ED8]" />
                          <span>Driver GPS Check-In</span>
                        </div>
                        <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={gpsConsent}
                            onChange={(e) => setGpsConsent(e.target.checked)}
                          />
                          <span>Share current GPS location for active shipment</span>
                        </label>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={gpsBusy || !gpsConsent}
                            onClick={handlePublishGpsCheckin}
                            className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0B1F3A] rounded cursor-pointer disabled:opacity-50"
                          >
                            {gpsBusy ? 'Updating...' : 'Publish GPS Check-In'}
                          </button>
                          <button
                            type="button"
                            disabled={gpsBusy}
                            onClick={handleRevokeGpsCheckin}
                            className="px-3.5 py-2 text-xs font-semibold text-red-700 border border-red-200 rounded cursor-pointer disabled:opacity-50"
                          >
                            Clear GPS
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* TAB: CUSTOMERS */}
        {tab === 'customers' && (
          <div className="space-y-4">
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={customerSearch}
                onChange={(e) => setCustomerSearch(e.target.value)}
                placeholder="Search customer name, email, or company..."
                className="w-full h-10 pl-9 pr-3 text-sm bg-white border border-slate-300 rounded-md"
              />
            </div>

            {customerAccounts.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-600">
                No registered customers yet.
              </div>
            ) : (
              <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="py-3 px-4 font-semibold">Customer</th>
                      <th className="py-3 px-4 font-semibold">Account Type</th>
                      <th className="py-3 px-4 font-semibold">Country</th>
                      <th className="py-3 px-4 font-semibold">Discount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredCustomers.map((c) => (
                      <tr key={c.id}>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#0B1F3A]">{c.companyName || c.fullName}</div>
                          <div className="text-xs text-slate-500">{c.email}</div>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-700 capitalize">{c.accountType}</td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-600">{c.country || '—'}</td>
                        <td className="py-3 px-4 font-mono text-xs tabular-nums">{c.negotiatedDiscountPct}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB: STAFF */}
        {tab === 'staff' && (
          <div className="space-y-6">
            {user.role === 'super_admin' && (
              <form onSubmit={handleCreateStaff} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">Create Staff Account</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                  <input
                    type="text"
                    required
                    placeholder="Full Name"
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
                    <th className="py-3 px-4 font-semibold">Staff Member</th>
                    <th className="py-3 px-4 font-semibold">Assigned Facility</th>
                    <th className="py-3 px-4 font-semibold">Role</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(overview?.staffMembers || []).map((member) => (
                    <tr key={member.id}>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-[#0B1F3A]">{member.fullName}</div>
                        <div className="text-xs text-slate-500">{member.email}</div>
                      </td>
                      <td className="py-3 px-4">
                        <select
                          aria-label={`Facility for ${member.fullName}`}
                          value={member.assignedFacilityCode || ''}
                          onChange={(e) => handleAssignStaffFacility(member.id, e.target.value)}
                          className="h-8 px-2 text-xs font-mono border border-slate-300 rounded bg-white"
                        >
                          <option value="">Unassigned</option>
                          {(overview?.facilities || []).map((f) => (
                            <option key={f.code} value={f.code}>
                              {f.code}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-3 px-4">
                        {user.role === 'super_admin' ? (
                          <select
                            value={member.role}
                            onChange={(e) => handleUpdateUserRole(member.id, e.target.value as UserRole, 0)}
                            className="h-8 px-2 text-xs border border-slate-300 rounded bg-white"
                          >
                            <option value="warehouse_staff">warehouse_staff</option>
                            <option value="collection_courier">collection_courier</option>
                            <option value="delivery_driver">delivery_driver</option>
                            <option value="customer_support">customer_support</option>
                            <option value="finance_officer">finance_officer</option>
                            <option value="operations_admin">operations_admin</option>
                            <option value="super_admin">super_admin</option>
                          </select>
                        ) : (
                          <span className="font-mono text-xs">{member.role}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB: OPERATIONS (Facilities, Transfers, Manifests, Pickups, Support) */}
        {tab === 'operations' && (
          <div className="space-y-8">
            {overview && ['super_admin', 'operations_admin', 'warehouse_staff'].includes(user.role) && (
              <>
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <form
                    onSubmit={handleFacilityTransfer}
                    className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-6 space-y-3"
                  >
                    <div className="flex items-center gap-2">
                      <ArrowRightLeft className="w-4 h-4 text-[#EA580C]" />
                      <h2 className="text-base font-display font-bold text-[#0B1F3A]">Hub Transfer & Sorting</h2>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <select
                        value={transferForm.trackingNumber}
                        onChange={(e) => setTransferForm({ ...transferForm, trackingNumber: e.target.value })}
                        className="h-10 px-3 text-sm font-mono border border-slate-300 rounded-md bg-white"
                      >
                        <option value="">Select shipment...</option>
                        {shipments.map((s) => (
                          <option key={s.id} value={s.trackingNumber}>
                            {s.trackingNumber} ({s.currentFacilityCode || s.originFacilityCode})
                          </option>
                        ))}
                      </select>
                      <select
                        value={transferForm.actionType}
                        onChange={(e) =>
                          setTransferForm({
                            ...transferForm,
                            actionType: e.target.value as FacilityTransferRecord['actionType'],
                          })
                        }
                        className="h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        <option value="intake">Facility Intake</option>
                        <option value="sorting">Sort & Process</option>
                        <option value="dispatch">Linehaul Dispatch</option>
                        <option value="inter_facility_transfer">Inter-Facility Transfer</option>
                      </select>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <select
                        value={transferForm.fromFacilityCode}
                        onChange={(e) => setTransferForm({ ...transferForm, fromFacilityCode: e.target.value })}
                        className="h-10 px-3 text-sm font-mono border border-slate-300 rounded-md bg-white"
                      >
                        <option value="">From: Auto</option>
                        {overview.facilities.map((f) => (
                          <option key={f.code} value={f.code}>
                            {f.code} — {f.city}
                          </option>
                        ))}
                      </select>
                      <select
                        value={transferForm.toFacilityCode}
                        onChange={(e) => setTransferForm({ ...transferForm, toFacilityCode: e.target.value })}
                        className="h-10 px-3 text-sm font-mono border border-slate-300 rounded-md bg-white"
                      >
                        {overview.facilities.map((f) => (
                          <option key={f.code} value={f.code}>
                            {f.code} — {f.city}
                          </option>
                        ))}
                      </select>
                    </div>
                    <input
                      type="text"
                      placeholder="Transfer manifest or bay note..."
                      value={transferForm.notes}
                      onChange={(e) => setTransferForm({ ...transferForm, notes: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                    <button
                      type="submit"
                      className="px-5 py-2.5 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
                    >
                      Record Facility Operation
                    </button>
                  </form>

                  <form
                    onSubmit={handleCreateManifest}
                    className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-6 space-y-3"
                  >
                    <h2 className="text-base font-display font-bold text-[#0B1F3A]">Create Linehaul Manifest</h2>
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
                        placeholder="Flight / Vessel Ref"
                        value={manifestForm.vesselOrFlightRef}
                        onChange={(e) => setManifestForm({ ...manifestForm, vesselOrFlightRef: e.target.value })}
                        className="h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                      />
                    </div>
                    <input
                      type="text"
                      required
                      placeholder="Carrier Partner"
                      value={manifestForm.carrierPartner}
                      onChange={(e) => setManifestForm({ ...manifestForm, carrierPartner: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                    <textarea
                      rows={2}
                      placeholder="Tracking numbers (comma or space separated)"
                      value={manifestForm.trackingNumbersText}
                      onChange={(e) => setManifestForm({ ...manifestForm, trackingNumbersText: e.target.value })}
                      className="w-full p-2.5 text-xs font-mono border border-slate-300 rounded-md"
                    />
                    <button
                      type="submit"
                      className="px-4 py-2 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
                    >
                      Create Cargo Manifest
                    </button>
                  </form>
                </div>

                {/* Facilities Grid & Add Facility */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  {['super_admin', 'operations_admin'].includes(user.role) && (
                    <form
                      onSubmit={handleCreateFacility}
                      className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-6 space-y-3 h-fit"
                    >
                      <h2 className="text-base font-display font-bold text-[#0B1F3A]">Add Facility</h2>
                      <input
                        type="text"
                        required
                        placeholder="Code (e.g. MAD-HUB-01)"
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
                          placeholder="ISO (ES)"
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
                      <button
                        type="submit"
                        className="w-full h-10 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
                      >
                        Add Facility
                      </button>
                    </form>
                  )}

                  <div
                    className={`${
                      ['super_admin', 'operations_admin'].includes(user.role) ? 'lg:col-span-8' : 'lg:col-span-12'
                    } grid grid-cols-1 sm:grid-cols-2 gap-4 content-start`}
                  >
                    {overview.facilities.map((fac) => (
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
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* Pickups & Support Tickets */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">Scheduled Pickups</h2>
                {pickups.length === 0 ? (
                  <p className="text-sm text-slate-500">No pickups scheduled yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 text-xs">
                    {pickups.map((p) => (
                      <div key={p.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <div className="font-mono font-semibold text-[#0B1F3A]">
                            {p.pickupCode} {p.trackingNumber ? `· ${p.trackingNumber}` : ''}
                          </div>
                          <div className="text-slate-700">{p.companyOrName}</div>
                          <div className="text-slate-500">
                            {p.address}, {p.city} ({p.country}) · {p.pickupDate}
                          </div>
                        </div>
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
                    ))}
                  </div>
                )}
              </div>

              {user.role !== 'collection_courier' && (
                <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                  <h2 className="text-base font-display font-bold text-[#0B1F3A]">Support Tickets</h2>
                  {tickets.length === 0 ? (
                    <p className="text-sm text-slate-500">No open support tickets.</p>
                  ) : (
                    <div className="space-y-3">
                      {tickets.map((t) => (
                        <div key={t.id} className="p-4 border border-slate-200 rounded-md space-y-2 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-mono font-semibold text-[#0B1F3A]">
                              {t.ticketCode} · {t.customerEmail}
                            </span>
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
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB: REPORTS (Billing, Tariffs, Audit Logs) */}
        {tab === 'reports' && overview && (
          <div className="space-y-8">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="text-xs text-slate-500">Settled Revenue</div>
                <div className="text-2xl font-display font-bold font-mono tabular-nums text-emerald-700 mt-1">
                  ${overview.metrics.totalRevenueUsd.toFixed(2)}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="text-xs text-slate-500">Outstanding Invoices</div>
                <div className="text-2xl font-display font-bold font-mono tabular-nums text-[#EA580C] mt-1">
                  ${overview.metrics.outstandingUsd.toFixed(2)}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="text-xs text-slate-500">Total Customers</div>
                <div className="text-2xl font-display font-bold font-mono tabular-nums text-[#0B1F3A] mt-1">
                  {overview.metrics.totalCustomers}
                </div>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">Invoices & Settlements</h2>
              {invoices.length === 0 ? (
                <p className="text-sm text-slate-500">No invoices generated yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {invoices.map((inv) => (
                    <div key={inv.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <span className="font-mono font-semibold text-[#0B1F3A]">{inv.invoiceNumber}</span>
                        <span className="text-slate-500 ml-2">
                          {inv.customerName} · {inv.trackingNumber}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
                        <span className={inv.status === 'paid' ? 'text-emerald-700 font-semibold' : 'text-[#EA580C] font-semibold'}>
                          {inv.status.toUpperCase()}
                        </span>
                        <span className="font-bold">
                          {inv.currency || 'USD'} {inv.amountUsd.toFixed(2)}
                        </span>
                        {inv.status !== 'paid' && ['super_admin', 'finance_officer'].includes(user.role) && (
                          <div className="flex items-center gap-1.5 font-sans">
                            <input
                              type="text"
                              placeholder="Ref"
                              value={offlineSettlementRef[inv.id] || ''}
                              onChange={(e) =>
                                setOfflineSettlementRef((prev) => ({ ...prev, [inv.id]: e.target.value }))
                              }
                              className="h-7 w-24 px-2 text-xs font-mono border border-slate-300 rounded"
                            />
                            <button
                              type="button"
                              onClick={() => handleOfflineSettlement(inv, 'wire')}
                              className="px-2.5 py-1 text-[11px] font-semibold text-white bg-[#0B1F3A] rounded cursor-pointer"
                            >
                              Mark Paid
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">Shipping Tariff Rates</h2>
              <div className="space-y-3">
                {overview.rates.map((r) => (
                  <div key={r.id} className="p-4 border border-slate-200 rounded-md grid grid-cols-1 lg:grid-cols-6 gap-3 items-end">
                    <div className="lg:col-span-2">
                      <div className="text-sm font-bold text-[#0B1F3A]">{r.name}</div>
                      <div className="text-xs text-slate-500">Dim ÷ {r.dimDivisor}</div>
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

            <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
              <div className="p-5 border-b border-slate-200">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">Security & Activity Logs</h2>
              </div>
              {auditLogs.length === 0 ? (
                <div className="p-6 text-sm text-slate-500">No audit entries recorded yet.</div>
              ) : (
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
                    {auditLogs.slice(0, 50).map((a) => (
                      <tr key={a.id}>
                        <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                          {new Date(a.timestamp).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-4">
                          {a.actorEmail} ({a.actorRole})
                        </td>
                        <td className="py-2.5 px-4 font-mono font-semibold text-[#0B1F3A]">{a.action}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-700">{a.target}</td>
                        <td className="py-2.5 px-4 text-slate-600">{a.details}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* TAB: SETTINGS (Compliance & Integrations) */}
        {tab === 'settings' && overview && (
          <div className="space-y-8">
            <form onSubmit={handleSaveCompliance} className="bg-white border border-slate-200 rounded-lg p-6 space-y-5 max-w-2xl">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-[#1D4ED8]" />
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">Customs & Prohibited Goods Rules</h2>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Restricted Destination ISO Codes (comma-separated)
                </label>
                <input
                  type="text"
                  value={restrictedInput}
                  onChange={(e) => setRestrictedInput(e.target.value)}
                  className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Prohibited Goods Keywords (comma-separated)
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
                Save Compliance Settings
              </button>
            </form>

            <div className="space-y-4">
              <div className="p-4 bg-white border border-slate-200 rounded-lg text-sm text-slate-700 flex items-start gap-3">
                <Globe className="w-5 h-5 text-[#1D4ED8] shrink-0 mt-0.5" />
                <div>
                  <strong className="text-[#0B1F3A]">System & Integration Status</strong>
                  {overview.supabase && (
                    <div className="text-xs font-mono text-slate-600 mt-1">
                      Database: {overview.supabase.databaseMode} · Auth: {overview.supabase.authMode} · Storage:{' '}
                      {overview.supabase.storageMode}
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
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-500">{intg.category}</span>
                          <span className={`font-semibold ${intg.configured ? 'text-emerald-700' : 'text-amber-700'}`}>
                            {intg.mode}
                          </span>
                        </div>
                        <h3 className="text-base font-display font-bold text-[#0B1F3A]">{intg.name}</h3>
                      </div>
                      {supportsLiveTest && (
                        <div className="pt-3 border-t border-slate-100 space-y-2">
                          <button
                            type="button"
                            disabled={testingIntegrationId === intg.id}
                            onClick={() => handleTestIntegration(intg.id)}
                            className="w-full py-1.5 px-3 text-xs font-semibold text-[#0B1F3A] border border-slate-300 rounded hover:bg-slate-50 cursor-pointer disabled:opacity-60"
                          >
                            {testingIntegrationId === intg.id ? 'Testing...' : 'Test Connection'}
                          </button>
                          {testResult && (
                            <div className="p-2 rounded text-[11px] bg-slate-50 border border-slate-200 text-slate-700">
                              <strong>{testResult.status}</strong> ({testResult.latencyMs}ms): {testResult.message}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </main>

      <CourierLabelModal
        shipment={labelShipment}
        invoice={labelShipment ? invoices.find((i) => i.id === labelShipment.invoiceId) : undefined}
        onClose={() => setLabelShipment(null)}
      />
    </div>
  );
}
