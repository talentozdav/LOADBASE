import { useEffect, useState } from 'react';
import {
  Bell,
  BookOpen,
  CreditCard,
  Download,
  FileText,
  LifeBuoy,
  Package,
  Plus,
  Printer,
  QrCode,
  Search,
  Truck,
  Upload,
  User,
} from 'lucide-react';
import type {
  CountryInfo,
  DocumentKind,
  InvoiceRecord,
  NotificationRecord,
  PackageCategory,
  PickupRequestRecord,
  PublicUserProfile,
  QuoteOption,
  SavedAddressRecord,
  ServiceMethodId,
  ShipmentRecord,
  SupportTicketRecord,
} from '../types/logistics.ts';
import { apiRequest, generateIdempotencyKey } from '../lib/api.ts';
import { generateShipmentPdf } from '../lib/pdfDocuments.ts';
import { CourierLabelModal } from './CourierLabelModal.tsx';
import { BarcodeGraphic } from './BarcodeGraphic.tsx';
import type { CalculatorFormState } from './ShippingCalculator.tsx';

export interface PrefilledBooking {
  quote: QuoteOption;
  form: CalculatorFormState;
}

interface CustomerPortalProps {
  user: PublicUserProfile;
  countries: CountryInfo[];
  prefilledBooking: PrefilledBooking | null;
  onClearPrefill: () => void;
  onUserUpdated: (user: PublicUserProfile) => void;
  onBackToPublic: () => void;
}

type PortalTab =
  | 'overview'
  | 'create'
  | 'shipments'
  | 'multi_track'
  | 'invoices'
  | 'pickups'
  | 'addresses'
  | 'support'
  | 'profile';

const DOC_OPTIONS: Array<{ kind: DocumentKind; label: string }> = [
  { kind: 'commercial_invoice', label: 'Commercial Invoice' },
  { kind: 'pro_forma_invoice', label: 'Pro Forma Invoice' },
  { kind: 'packing_list', label: 'Packing List' },
  { kind: 'customs_declaration', label: 'Customs Declaration (CN23)' },
  { kind: 'air_waybill', label: 'Air Waybill (AWB)' },
  { kind: 'bill_of_lading', label: 'Bill of Lading (BOL)' },
  { kind: 'shipping_label', label: 'Shipping Label PDF' },
  { kind: 'proof_of_delivery', label: 'Proof of Delivery' },
  { kind: 'payment_receipt', label: 'Payment Receipt' },
];

interface BatchTrackItem {
  found: boolean;
  trackingNumber: string;
  shipment?: {
    trackingNumber: string;
    status: string;
    currentLocation: string;
    estimatedDelivery: string;
    origin: { city: string; country: string };
    destination: { city: string; country: string };
    serviceName: string;
  };
}

export function CustomerPortal({
  user,
  countries,
  prefilledBooking,
  onClearPrefill,
  onUserUpdated,
  onBackToPublic,
}: CustomerPortalProps) {
  const [tab, setTab] = useState<PortalTab>(prefilledBooking ? 'create' : 'overview');
  const [shipments, setShipments] = useState<ShipmentRecord[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [pickups, setPickups] = useState<PickupRequestRecord[]>([]);
  const [addresses, setAddresses] = useState<SavedAddressRecord[]>([]);
  const [tickets, setTickets] = useState<SupportTicketRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedShipment, setSelectedShipment] = useState<ShipmentRecord | null>(null);
  const [labelShipment, setLabelShipment] = useState<ShipmentRecord | null>(null);

  // Live service comparison inside Create Shipment
  const [serviceQuotes, setServiceQuotes] = useState<QuoteOption[]>([]);

  // Multi-parcel tracking
  const [multiTrackInput, setMultiTrackInput] = useState('LBZ-EUUS-849201\nLBZ-USEU-731044\nLBZ-EUCA-519820');
  const [multiTrackResults, setMultiTrackResults] = useState<BatchTrackItem[]>([]);

  // Create shipment state
  const [bookingIdempotencyKey, setBookingIdempotencyKey] = useState(() => generateIdempotencyKey('shp'));
  const [creatingShipment, setCreatingShipment] = useState(false);
  const [payingInvoiceId, setPayingInvoiceId] = useState<string | null>(null);
  const [bulkTermsAccepted, setBulkTermsAccepted] = useState(false);
  const [bookForm, setBookForm] = useState({
    senderName: user.fullName,
    senderCompany: user.companyName || '',
    senderEmail: user.email,
    senderAddress: '',
    senderCity: prefilledBooking?.form.originCity || 'Frankfurt',
    senderPostalCode: '',
    senderCountry: prefilledBooking?.form.originCountry || user.country || 'DE',
    senderPhone: user.phone || '+49 69 5550 1000',
    recipientName: '',
    recipientCompany: '',
    recipientEmail: '',
    recipientAddress: '',
    recipientCity: prefilledBooking?.form.destinationCity || 'New York',
    recipientPostalCode: '',
    recipientCountry: prefilledBooking?.form.destinationCountry || 'US',
    recipientPhone: '+1 212 555 0140',
    collectionMethod: 'pickup' as 'pickup' | 'dropoff',
    deliveryMethod: 'door' as 'door' | 'depot_pickup',
    currency: (prefilledBooking?.form.currency || 'USD') as 'USD' | 'EUR' | 'GBP' | 'CAD',
    serviceMethod: (prefilledBooking?.quote.methodId || 'express_air') as ServiceMethodId,
    packageCategory: (prefilledBooking?.form.packageCategory ||
      'E-commerce Retail Goods') as PackageCategory,
    description: '',
    hsCode: '8471.30.00',
    quantity: 1,
    weightKg: prefilledBooking?.form.weightKg || 12,
    lengthCm: prefilledBooking?.form.lengthCm || 45,
    widthCm: prefilledBooking?.form.widthCm || 35,
    heightCm: prefilledBooking?.form.heightCm || 25,
    declaredValueUsd: prefilledBooking?.form.declaredValueUsd || 850,
    incoterms: 'DAP' as 'DAP' | 'DDP' | 'EXW' | 'FOB' | 'CIF',
    schedulePickup: true,
    pickupDate: new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
    pickupWindow: '09:00 – 13:00 Local',
    prohibitedGoodsConfirmed: false,
    termsAccepted: false,
  });

  const [csvText, setCsvText] = useState(
    'recipientName,recipientCity,recipientCountry,recipientAddress,description,weightKg,declaredValueUsd,serviceMethod\nAnna Meyer,Toronto,CA,120 Adelaide St W,Retail Apparel Boxes,14,950,express_air\nJohn Miller,Chicago,US,400 N Michigan Ave,Precision Hardware Parts,28,2200,standard_international'
  );

  const [addrForm, setAddrForm] = useState({
    label: '',
    kind: 'recipient' as 'origin' | 'recipient',
    contactName: '',
    company: '',
    street: '',
    city: '',
    postalCode: '',
    country: 'US',
    phone: '',
    email: '',
  });

  const [pickupForm, setPickupForm] = useState({
    trackingNumber: '',
    address: '',
    city: 'Frankfurt',
    country: 'DE',
    pickupDate: new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
    timeWindow: '09:00 – 13:00 Local',
    packageCount: 1,
    totalWeightKg: 10,
  });

  const [ticketForm, setTicketForm] = useState({
    type: 'support' as 'support' | 'claim' | 'customs_inquiry',
    trackingNumber: '',
    subject: '',
    message: '',
    priority: 'normal' as 'normal' | 'high' | 'urgent',
  });

  const [profileForm, setProfileForm] = useState({
    fullName: user.fullName,
    companyName: user.companyName || '',
    phone: user.phone || '',
    country: user.country || 'DE',
    emailNotif: user.notificationPrefs.email,
    smsNotif: user.notificationPrefs.sms,
    inAppNotif: user.notificationPrefs.inApp,
    signatureRequired: user.deliveryPreferences?.signatureRequired ?? true,
    safeDropAllowed: user.deliveryPreferences?.safeDropAllowed ?? false,
    preferredWindow: user.deliveryPreferences?.preferredWindow || '09:00 – 13:00 Local',
    deliveryInstructions: user.deliveryPreferences?.deliveryInstructions || '',
  });

  const loadAll = async () => {
    setLoading(true);
    try {
      const [sRes, iRes, pRes, aRes, tRes, nRes] = await Promise.all([
        apiRequest<{ shipments: ShipmentRecord[] }>('/api/shipments'),
        apiRequest<{ invoices: InvoiceRecord[] }>('/api/invoices'),
        apiRequest<{ pickups: PickupRequestRecord[] }>('/api/pickups'),
        apiRequest<{ addresses: SavedAddressRecord[] }>('/api/addresses'),
        apiRequest<{ tickets: SupportTicketRecord[] }>('/api/tickets'),
        apiRequest<{ notifications: NotificationRecord[] }>('/api/notifications'),
      ]);
      setShipments(sRes.shipments);
      setInvoices(iRes.invoices);
      setPickups(pRes.pickups);
      setAddresses(aRes.addresses);
      setTickets(tRes.tickets);
      setNotifications(nRes.notifications);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load portal data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const refreshBookingServiceComparison = async () => {
    try {
      const res = await apiRequest<{ quotes: QuoteOption[] }>('/api/quotes', {
        method: 'POST',
        body: JSON.stringify({
          originCountry: bookForm.senderCountry,
          originCity: bookForm.senderCity,
          destinationCountry: bookForm.recipientCountry,
          destinationCity: bookForm.recipientCity,
          weightKg: bookForm.weightKg,
          lengthCm: bookForm.lengthCm,
          widthCm: bookForm.widthCm,
          heightCm: bookForm.heightCm,
          packageCategory: bookForm.packageCategory,
          declaredValueUsd: bookForm.declaredValueUsd,
          currency: bookForm.currency,
          isBusinessAccount: user.accountType === 'business',
        }),
      });
      setServiceQuotes(res.quotes);
    } catch {
      // ignore comparison fetch errors
    }
  };

  useEffect(() => {
    if (tab === 'create') {
      refreshBookingServiceComparison();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, bookForm.senderCountry, bookForm.recipientCountry, bookForm.weightKg, bookForm.declaredValueUsd, bookForm.currency]);

  useEffect(() => {
    if (prefilledBooking) {
      setTab('create');
      setBookForm((prev) => ({
        ...prev,
        senderCity: prefilledBooking.form.originCity,
        senderCountry: prefilledBooking.form.originCountry,
        recipientCity: prefilledBooking.form.destinationCity,
        recipientCountry: prefilledBooking.form.destinationCountry,
        currency: prefilledBooking.form.currency || prev.currency,
        serviceMethod: prefilledBooking.quote.methodId,
        packageCategory: prefilledBooking.form.packageCategory,
        weightKg: prefilledBooking.form.weightKg,
        lengthCm: prefilledBooking.form.lengthCm,
        widthCm: prefilledBooking.form.widthCm,
        heightCm: prefilledBooking.form.heightCm,
        declaredValueUsd: prefilledBooking.form.declaredValueUsd,
      }));
    }
  }, [prefilledBooking]);

  const handleCreateShipment = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBanner(null);
    if (!bookForm.prohibitedGoodsConfirmed || !bookForm.termsAccepted) {
      setError('Confirm prohibited-goods compliance and accept the NINECARGO carriage terms before booking.');
      return;
    }
    setCreatingShipment(true);
    try {
      const res = await apiRequest<{ shipment: ShipmentRecord; idempotentReplay?: boolean }>('/api/shipments', {
        method: 'POST',
        headers: {
          'Idempotency-Key': bookingIdempotencyKey,
        },
        body: JSON.stringify({
          ...bookForm,
          schedulePickup: bookForm.collectionMethod === 'pickup' && bookForm.schedulePickup,
        }),
      });
      setBanner(
        res.idempotentReplay
          ? `Returned existing shipment for this booking request: ${res.shipment.trackingNumber}`
          : `Shipment created! Tracking & Barcode Label Ready: ${res.shipment.trackingNumber}`
      );
      setBookingIdempotencyKey(generateIdempotencyKey('shp'));
      onClearPrefill();
      await loadAll();
      setSelectedShipment(res.shipment);
      setLabelShipment(res.shipment);
      setTab('shipments');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create shipment.');
    } finally {
      setCreatingShipment(false);
    }
  };

  const handleBulkUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBanner(null);
    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) {
      setError('CSV must include a header row and at least one shipment row.');
      return;
    }
    const headers = lines[0].split(',').map((h) => h.trim());
    const rows = lines.slice(1).map((line) => {
      const cols = line.split(',').map((c) => c.trim());
      const obj: Record<string, unknown> = {
        senderCity: bookForm.senderCity,
        senderCountry: bookForm.senderCountry,
        senderAddress: bookForm.senderAddress || `${bookForm.senderCity} Commercial Dispatch`,
        senderEmail: bookForm.senderEmail || user.email,
        senderPhone: bookForm.senderPhone || user.phone || '+49 69 5550 1000',
        recipientPhone: bookForm.recipientPhone || '+1 212 555 0140',
        currency: bookForm.currency,
      };
      headers.forEach((h, i) => {
        obj[h] = cols[i];
      });
      return obj;
    });

    if (!bulkTermsAccepted) {
      setError('Confirm carriage terms and prohibited goods compliance before importing CSV parcels.');
      return;
    }

    try {
      const res = await apiRequest<{ created: ShipmentRecord[]; errors: Array<{ rowIndex: number; error: string }> }>(
        '/api/shipments/bulk',
        {
          method: 'POST',
          body: JSON.stringify({ rows, termsAccepted: bulkTermsAccepted }),
        }
      );
      setBanner(
        `Bulk import processed: ${res.created.length} parcels created${
          res.errors.length ? `, ${res.errors.length} skipped` : ''
        }.`
      );
      await loadAll();
      setTab('shipments');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Bulk import failed.');
    }
  };

  const handleMultiTrack = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trackingNumbers = multiTrackInput
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const res = await apiRequest<{ results: BatchTrackItem[] }>('/api/track/batch', {
        method: 'POST',
        body: JSON.stringify({ trackingNumbers }),
      });
      setMultiTrackResults(res.results);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Batch tracking failed.');
    }
  };

  const handlePayInvoice = async (invId: string) => {
    setError(null);
    setBanner(null);
    setPayingInvoiceId(invId);
    try {
      const res = await apiRequest<{ checkoutUrl?: string; sessionId?: string }>('/api/payments/checkout', {
        method: 'POST',
        headers: {
          'Idempotency-Key': generateIdempotencyKey('pay'),
        },
        body: JSON.stringify({ invoiceId: invId }),
      });
      if (res.checkoutUrl) {
        setBanner('Verified checkout session initialized. Redirecting to payment provider...');
        window.location.assign(res.checkoutUrl);
      } else {
        setBanner(`Checkout session ${res.sessionId || ''} initialized. Awaiting provider webhook confirmation.`);
        await loadAll();
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to start payment checkout.');
    } finally {
      setPayingInvoiceId(null);
    }
  };

  const handleAddAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/addresses', { method: 'POST', body: JSON.stringify(addrForm) });
      setAddrForm({
        label: '',
        kind: 'recipient',
        contactName: '',
        company: '',
        street: '',
        city: '',
        postalCode: '',
        country: 'US',
        phone: '',
        email: '',
      });
      setBanner('Recipient address saved.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save address.');
    }
  };

  const handleDeleteAddress = async (id: string) => {
    await apiRequest(`/api/addresses/${id}`, { method: 'DELETE' });
    await loadAll();
  };

  const handleSchedulePickup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/pickups', { method: 'POST', body: JSON.stringify(pickupForm) });
      setBanner('Courier collection scheduled.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to schedule collection.');
    }
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/tickets', { method: 'POST', body: JSON.stringify(ticketForm) });
      setTicketForm({ type: 'support', trackingNumber: '', subject: '', message: '', priority: 'normal' });
      setBanner('Support ticket submitted to operations desk.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit ticket.');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await apiRequest<{ user: PublicUserProfile }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: profileForm.fullName,
          companyName: profileForm.companyName,
          phone: profileForm.phone,
          country: profileForm.country,
          notificationPrefs: {
            email: profileForm.emailNotif,
            sms: profileForm.smsNotif,
            inApp: profileForm.inAppNotif,
          },
          deliveryPreferences: {
            signatureRequired: profileForm.signatureRequired,
            safeDropAllowed: profileForm.safeDropAllowed,
            preferredWindow: profileForm.preferredWindow,
            deliveryInstructions: profileForm.deliveryInstructions,
          },
        }),
      });
      onUserUpdated(res.user);
      setBanner('Profile, delivery preferences, and notification settings updated.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to update profile.');
    }
  };

  const handleExportGdpr = async () => {
    const data = await apiRequest<Record<string, unknown>>('/api/auth/export-data');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ninecargo_gdpr_export_${user.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredShipments = shipments.filter((s) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      s.trackingNumber.toLowerCase().includes(q) ||
      s.recipientName.toLowerCase().includes(q) ||
      s.recipientCity.toLowerCase().includes(q) ||
      s.status.toLowerCase().includes(q)
    );
  });

  const unpaidTotal = invoices
    .filter((i) => i.status === 'unpaid')
    .reduce((sum, i) => sum + i.amountUsd, 0);
  const unreadNotifs = notifications.filter((n) => !n.read).length;

  const navItems: Array<{ id: PortalTab; label: string; icon: typeof Package }> = [
    { id: 'overview', label: 'Overview', icon: Package },
    { id: 'create', label: 'Ship & Compare', icon: Plus },
    { id: 'shipments', label: 'Parcels, Labels & PDFs', icon: FileText },
    { id: 'multi_track', label: 'Multi-Parcel Tracker', icon: QrCode },
    { id: 'invoices', label: 'Pay & Invoices', icon: CreditCard },
    { id: 'pickups', label: 'Schedule Collections', icon: Truck },
    { id: 'addresses', label: 'Recipients Book', icon: BookOpen },
    { id: 'support', label: 'Support & Claims', icon: LifeBuoy },
    { id: 'profile', label: 'Delivery Prefs & GDPR', icon: User },
  ];

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-slate-50 flex flex-col lg:flex-row">
      {/* Sidebar */}
      <aside className="w-full lg:w-64 bg-[#0B1F3A] text-white shrink-0 p-4 lg:p-5 space-y-6">
        <div className="space-y-1 pb-4 border-b border-white/15">
          <div className="text-xs text-slate-300">
            {user.accountType === 'business' ? 'Commercial Business Account' : 'Courier Customer Portal'}
          </div>
          <div className="font-display font-bold text-base truncate">{user.companyName || user.fullName}</div>
          <div className="text-xs text-slate-300 truncate">{user.email}</div>
          {user.negotiatedDiscountPct > 0 && (
            <div className="text-xs font-mono text-emerald-300 pt-1">
              Tier Discount: {user.negotiatedDiscountPct}%
            </div>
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
            ← Return to Public Storefront
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-5 sm:p-8 max-w-[1160px] space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <div className="text-xs text-slate-500">Customer Portal / {navItems.find((n) => n.id === tab)?.label}</div>
            <h1 className="text-2xl font-display font-bold text-[#0B1F3A]">
              {navItems.find((n) => n.id === tab)?.label}
            </h1>
          </div>
          <button
            type="button"
            onClick={() => setTab('create')}
            className="px-4 py-2 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
          >
            + Ship a Package
          </button>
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

        {/* TAB: OVERVIEW */}
        {tab === 'overview' && (
          <div className="space-y-8">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="text-xs text-slate-500">Total Parcels</div>
                <div className="text-2xl font-display font-bold font-mono tabular-nums text-[#0B1F3A] mt-1">
                  {shipments.length}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="text-xs text-slate-500">Active In Transit</div>
                <div className="text-2xl font-display font-bold font-mono tabular-nums text-[#1D4ED8] mt-1">
                  {shipments.filter((s) => s.status !== 'Delivered').length}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="text-xs text-slate-500">Delivered</div>
                <div className="text-2xl font-display font-bold font-mono tabular-nums text-emerald-700 mt-1">
                  {shipments.filter((s) => s.status === 'Delivered').length}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="text-xs text-slate-500">Unpaid Invoices</div>
                <div className="text-2xl font-display font-bold font-mono tabular-nums text-[#EA580C] mt-1">
                  ${unpaidTotal.toFixed(2)}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-display font-bold text-[#0B1F3A]">Recent Parcels</h2>
                  <button
                    type="button"
                    onClick={() => setTab('shipments')}
                    className="text-xs font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                  >
                    Labels & PDFs →
                  </button>
                </div>
                {loading ? (
                  <div className="text-sm text-slate-500 py-6">Loading parcels...</div>
                ) : shipments.length === 0 ? (
                  <div className="text-sm text-slate-500 py-6">
                    No parcels booked yet. Create a shipment to generate a barcode label and customs docs.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {shipments.slice(0, 5).map((s) => (
                      <div key={s.id} className="py-3 flex items-center justify-between gap-4">
                        <div>
                          <div className="font-mono text-sm font-semibold text-[#0B1F3A]">{s.trackingNumber}</div>
                          <div className="text-xs text-slate-500">
                            {s.originFacilityCode} → {s.destinationFacilityCode} · {s.recipientCity} ({s.recipientCountry})
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <div className="text-right">
                            <div className="text-xs font-semibold text-slate-800">{s.status}</div>
                            <div className="text-xs font-mono text-slate-500 tabular-nums">${s.totalCostUsd.toFixed(2)}</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setLabelShipment(s)}
                            className="p-2 text-[#0B1F3A] border border-slate-200 rounded hover:bg-slate-50 cursor-pointer"
                            title="Print Shipping Label"
                          >
                            <Printer className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Bell className="w-4 h-4 text-[#0B1F3A]" />
                    <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                      Alerts ({unreadNotifs} unread)
                    </h2>
                  </div>
                  {unreadNotifs > 0 && (
                    <button
                      type="button"
                      onClick={async () => {
                        await apiRequest('/api/notifications/read-all', { method: 'POST' });
                        await loadAll();
                      }}
                      className="text-xs text-[#1D4ED8] hover:underline cursor-pointer"
                    >
                      Mark all read
                    </button>
                  )}
                </div>
                <div className="space-y-3">
                  {notifications.length === 0 ? (
                    <p className="text-xs text-slate-500">No alerts yet.</p>
                  ) : (
                    notifications.slice(0, 5).map((n) => (
                      <div
                        key={n.id}
                        className={`p-3 rounded-md border text-xs ${
                          n.read ? 'bg-white border-slate-200' : 'bg-slate-50 border-slate-300'
                        }`}
                      >
                        <div className="flex items-center justify-between text-slate-500 mb-1">
                          <span className="uppercase font-medium">{n.channel}</span>
                          <span className="font-mono">{n.createdAt.slice(0, 10)}</span>
                        </div>
                        <div className="font-semibold text-[#0B1F3A]">{n.title}</div>
                        <p className="text-slate-600 mt-0.5">{n.body}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB: SHIP & COMPARE SERVICES */}
        {tab === 'create' && (
          <div className="space-y-8">
            <form onSubmit={handleCreateShipment} className="bg-white border border-slate-200 rounded-lg p-6 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <h2 className="text-lg font-display font-bold text-[#0B1F3A]">
                  Create Parcel Shipment & Print Barcode Label
                </h2>
                {addresses.length > 0 && (
                  <select
                    aria-label="Fill from saved recipient"
                    defaultValue=""
                    onChange={(e) => {
                      const found = addresses.find((a) => a.id === e.target.value);
                      if (found) {
                        setBookForm((prev) => ({
                          ...prev,
                          recipientName: found.contactName,
                          recipientCompany: found.company || '',
                          recipientAddress: found.street,
                          recipientCity: found.city,
                          recipientCountry: found.country,
                          recipientPhone: found.phone,
                        }));
                      }
                    }}
                    className="h-9 px-3 text-xs border border-slate-300 rounded-md bg-slate-50"
                  >
                    <option value="">Select Saved Recipient...</option>
                    {addresses.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label} ({a.city}, {a.country})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-3">
                  <h3 className="text-sm font-semibold text-[#0B1F3A]">Origin / Shipper</h3>
                  <input
                    type="text"
                    required
                    placeholder="Sender Full Name"
                    value={bookForm.senderName}
                    onChange={(e) => setBookForm({ ...bookForm, senderName: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <input
                      type="text"
                      placeholder="Company (Optional)"
                      value={bookForm.senderCompany}
                      onChange={(e) => setBookForm({ ...bookForm, senderCompany: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                    <input
                      type="email"
                      required
                      placeholder="Sender Email"
                      value={bookForm.senderEmail}
                      onChange={(e) => setBookForm({ ...bookForm, senderEmail: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                  <input
                    type="text"
                    required
                    placeholder="Street Address"
                    value={bookForm.senderAddress}
                    onChange={(e) => setBookForm({ ...bookForm, senderAddress: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  <div className="grid grid-cols-3 gap-3">
                    <input
                      type="text"
                      required
                      placeholder="Origin City"
                      value={bookForm.senderCity}
                      onChange={(e) => setBookForm({ ...bookForm, senderCity: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                    <input
                      type="text"
                      placeholder="Postal / ZIP"
                      value={bookForm.senderPostalCode}
                      onChange={(e) => setBookForm({ ...bookForm, senderPostalCode: e.target.value })}
                      className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                    />
                    <select
                      value={bookForm.senderCountry}
                      onChange={(e) => setBookForm({ ...bookForm, senderCountry: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {countries.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.name} ({c.code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <input
                    type="tel"
                    required
                    placeholder="Sender Phone (+49 69 5550 1000)"
                    value={bookForm.senderPhone}
                    onChange={(e) => setBookForm({ ...bookForm, senderPhone: e.target.value })}
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                  />
                </div>

                <div className="space-y-3">
                  <h3 className="text-sm font-semibold text-[#0B1F3A]">Destination / Recipient</h3>
                  <input
                    type="text"
                    required
                    placeholder="Recipient Full Name"
                    value={bookForm.recipientName}
                    onChange={(e) => setBookForm({ ...bookForm, recipientName: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <input
                      type="text"
                      placeholder="Recipient Company (Optional)"
                      value={bookForm.recipientCompany}
                      onChange={(e) => setBookForm({ ...bookForm, recipientCompany: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                    <input
                      type="email"
                      placeholder="Recipient Email (Notifications)"
                      value={bookForm.recipientEmail}
                      onChange={(e) => setBookForm({ ...bookForm, recipientEmail: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                  <input
                    type="text"
                    required
                    placeholder="Recipient Street Address"
                    value={bookForm.recipientAddress}
                    onChange={(e) => setBookForm({ ...bookForm, recipientAddress: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  <div className="grid grid-cols-3 gap-3">
                    <input
                      type="text"
                      required
                      placeholder="Destination City"
                      value={bookForm.recipientCity}
                      onChange={(e) => setBookForm({ ...bookForm, recipientCity: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                    <input
                      type="text"
                      placeholder="Postal / ZIP"
                      value={bookForm.recipientPostalCode}
                      onChange={(e) => setBookForm({ ...bookForm, recipientPostalCode: e.target.value })}
                      className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                    />
                    <select
                      value={bookForm.recipientCountry}
                      onChange={(e) => setBookForm({ ...bookForm, recipientCountry: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {countries.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.name} ({c.code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <input
                    type="tel"
                    required
                    placeholder="Recipient Phone (+1 212 555 0140)"
                    value={bookForm.recipientPhone}
                    onChange={(e) => setBookForm({ ...bookForm, recipientPhone: e.target.value })}
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              {/* Collection, Delivery & Billing Currency */}
              <div className="pt-4 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Origin Handling</label>
                  <select
                    value={bookForm.collectionMethod}
                    onChange={(e) =>
                      setBookForm({
                        ...bookForm,
                        collectionMethod: e.target.value as 'pickup' | 'dropoff',
                        schedulePickup: e.target.value === 'pickup',
                      })
                    }
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="pickup">Courier Collection (Pickup)</option>
                    <option value="dropoff">NINECARGO Facility Drop-off</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Destination Delivery</label>
                  <select
                    value={bookForm.deliveryMethod}
                    onChange={(e) =>
                      setBookForm({ ...bookForm, deliveryMethod: e.target.value as 'door' | 'depot_pickup' })
                    }
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="door">Door Delivery</option>
                    <option value="depot_pickup">Destination Depot Pickup</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Billing Currency</label>
                  <select
                    value={bookForm.currency}
                    onChange={(e) =>
                      setBookForm({ ...bookForm, currency: e.target.value as 'USD' | 'EUR' | 'GBP' | 'CAD' })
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

              {/* Dimensions, Weight & Customs */}
              <div className="pt-4 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3">
                <div className="col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">Parcel Contents</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Diagnostic Test Kits"
                    value={bookForm.description}
                    onChange={(e) => setBookForm({ ...bookForm, description: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">HS Code</label>
                  <input
                    type="text"
                    value={bookForm.hsCode}
                    onChange={(e) => setBookForm({ ...bookForm, hsCode: e.target.value })}
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Weight (kg)</label>
                  <input
                    type="number"
                    min="0.5"
                    step="0.5"
                    value={bookForm.weightKg}
                    onChange={(e) => setBookForm({ ...bookForm, weightKg: Number(e.target.value) })}
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">L×W×H (cm)</label>
                  <div className="flex gap-1">
                    <input
                      type="number"
                      aria-label="Length cm"
                      value={bookForm.lengthCm}
                      onChange={(e) => setBookForm({ ...bookForm, lengthCm: Number(e.target.value) })}
                      className="w-1/3 h-10 px-1.5 text-xs font-mono border border-slate-300 rounded-md"
                    />
                    <input
                      type="number"
                      aria-label="Width cm"
                      value={bookForm.widthCm}
                      onChange={(e) => setBookForm({ ...bookForm, widthCm: Number(e.target.value) })}
                      className="w-1/3 h-10 px-1.5 text-xs font-mono border border-slate-300 rounded-md"
                    />
                    <input
                      type="number"
                      aria-label="Height cm"
                      value={bookForm.heightCm}
                      onChange={(e) => setBookForm({ ...bookForm, heightCm: Number(e.target.value) })}
                      className="w-1/3 h-10 px-1.5 text-xs font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Value (USD)</label>
                  <input
                    type="number"
                    min="1"
                    value={bookForm.declaredValueUsd}
                    onChange={(e) => setBookForm({ ...bookForm, declaredValueUsd: Number(e.target.value) })}
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Incoterms</label>
                  <select
                    value={bookForm.incoterms}
                    onChange={(e) => setBookForm({ ...bookForm, incoterms: e.target.value as typeof bookForm.incoterms })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="DAP">DAP</option>
                    <option value="DDP">DDP</option>
                    <option value="EXW">EXW</option>
                    <option value="FOB">FOB</option>
                    <option value="CIF">CIF</option>
                  </select>
                </div>
              </div>

              {/* Compare Available Courier Services */}
              {serviceQuotes.length > 0 && (
                <div className="space-y-2 pt-2">
                  <div className="text-xs font-semibold text-[#0B1F3A]">
                    Compare Available Delivery Services ({bookForm.senderCountry} → {bookForm.recipientCountry})
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {serviceQuotes.map((sq) => {
                      const active = bookForm.serviceMethod === sq.methodId;
                      return (
                        <button
                          key={sq.methodId}
                          type="button"
                          onClick={() => setBookForm({ ...bookForm, serviceMethod: sq.methodId })}
                          className={`p-3.5 rounded-md border text-left transition-colors cursor-pointer ${
                            active
                              ? 'border-[#EA580C] bg-orange-50/40 ring-1 ring-[#EA580C]'
                              : 'border-slate-200 bg-slate-50 hover:border-slate-400'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-[#0B1F3A]">{sq.serviceName}</span>
                            <span className="font-mono text-sm font-bold text-[#EA580C] tabular-nums">
                              {sq.currency} {sq.totalUsd.toFixed(2)}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-600 mt-1">
                            {sq.transitEstimate} · Chg {sq.chargeableWeightKg} kg
                            {sq.handlingFeeUsd > 0 ? ` · Handling ${sq.handlingFeeUsd.toFixed(2)}` : ''}
                            {sq.taxesUsd > 0 ? ` · Est. Tax ${sq.taxesUsd.toFixed(2)}` : ''}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-2.5 pt-3 border-t border-slate-100">
                {bookForm.collectionMethod === 'pickup' && (
                  <label className="flex items-center gap-2 text-xs sm:text-sm text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bookForm.schedulePickup}
                      onChange={(e) => setBookForm({ ...bookForm, schedulePickup: e.target.checked })}
                      className="w-4 h-4 rounded"
                    />
                    <span>Schedule courier pickup automatically at origin address</span>
                  </label>
                )}
                <label className="flex items-center gap-2 text-xs sm:text-sm text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    required
                    checked={bookForm.prohibitedGoodsConfirmed}
                    onChange={(e) =>
                      setBookForm({ ...bookForm, prohibitedGoodsConfirmed: e.target.checked })
                    }
                    className="w-4 h-4 rounded"
                  />
                  <span>
                    I confirm this shipment contains no prohibited, restricted, or undeclared hazardous goods.
                  </span>
                </label>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <label className="flex items-center gap-2 text-xs sm:text-sm text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      required
                      checked={bookForm.termsAccepted}
                      onChange={(e) => setBookForm({ ...bookForm, termsAccepted: e.target.checked })}
                      className="w-4 h-4 rounded"
                    />
                    <span>
                      I accept the NINECARGO International Carriage Terms and customs brokerage policy.
                    </span>
                  </label>

                  <button
                    type="submit"
                    disabled={creatingShipment}
                    className="h-11 px-6 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    {creatingShipment ? 'Creating Shipment...' : 'Book Parcel & Print Label'}
                  </button>
                </div>
              </div>
            </form>

            {/* Commercial Bulk CSV Upload */}
            <form onSubmit={handleBulkUpload} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Upload className="w-4 h-4 text-[#1D4ED8]" />
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                  Bulk Parcel Manifest Import (CSV)
                </h2>
              </div>
              <textarea
                rows={4}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                className="w-full p-3 text-xs font-mono border border-slate-300 rounded-md bg-slate-50"
              />
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bulkTermsAccepted}
                  onChange={(e) => setBulkTermsAccepted(e.target.checked)}
                  className="w-4 h-4 rounded"
                />
                <span>Confirm carriage terms & prohibited goods declaration for all CSV manifest rows</span>
              </label>
              <button
                type="submit"
                className="px-4 py-2 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
              >
                Import CSV Batch
              </button>
            </form>
          </div>
        )}

        {/* TAB: PARCELS, LABELS & PDF DOCUMENTS */}
        {tab === 'shipments' && (
          <div className="space-y-6">
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search tracking #, recipient, city, status..."
                className="w-full h-10 pl-9 pr-3 text-sm bg-white border border-slate-300 rounded-md"
              />
            </div>

            <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Tracking #</th>
                    <th className="py-3 px-4 font-semibold">Route & Facility</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Total</th>
                    <th className="py-3 px-4 font-semibold text-right">Label & Docs</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredShipments.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-mono font-semibold text-[#0B1F3A] whitespace-nowrap">
                        {s.trackingNumber}
                      </td>
                      <td className="py-3 px-4 text-slate-700 text-xs">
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
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                        ${s.totalCostUsd.toFixed(2)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => setLabelShipment(s)}
                          className="px-2.5 py-1.5 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded cursor-pointer"
                        >
                          Print Label
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedShipment(s)}
                          className="px-2.5 py-1.5 text-xs font-semibold text-[#1D4ED8] border border-slate-200 rounded hover:bg-slate-100 cursor-pointer"
                        >
                          Docs & Scans
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {selectedShipment && (
              <div className="bg-white border border-slate-300 rounded-lg p-6 space-y-5">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200">
                  <div>
                    <div className="text-xs text-slate-500">
                      Customs & Courier Documentation Center ·{' '}
                      <span className="font-semibold text-[#0B1F3A]">
                        {selectedShipment.isDemoShipment ? 'Demonstration Parcel' : 'Live Parcel Booking'}
                      </span>
                    </div>
                    <h3 className="text-lg font-display font-bold text-[#0B1F3A] font-mono">
                      {selectedShipment.trackingNumber} — {selectedShipment.description}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setSelectedShipment(null)}
                      className="text-xs text-slate-500 hover:text-slate-900 underline mt-1 cursor-pointer"
                    >
                      Close Panel
                    </button>
                  </div>
                  <BarcodeGraphic
                    trackingNumber={selectedShipment.trackingNumber}
                    barcodePayload={selectedShipment.barcodePayload}
                    compact
                  />
                </div>

                {(selectedShipment.failedDeliveryReason || selectedShipment.exceptionMessage) && (
                  <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900">
                    <div className="font-semibold">
                      {selectedShipment.failedDeliveryReason
                        ? `Delivery Attempt Notice: ${selectedShipment.failedDeliveryReason}`
                        : 'Delivery / Customs Exception'}
                    </div>
                    {selectedShipment.exceptionMessage && (
                      <div className="mt-0.5">{selectedShipment.exceptionMessage}</div>
                    )}
                  </div>
                )}

                {selectedShipment.proofOfDelivery && (
                  <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="font-semibold text-emerald-900">
                        Delivered & Signed by {selectedShipment.proofOfDelivery.signedBy}
                      </div>
                      <div className="font-mono text-slate-600">
                        POD Ref: {selectedShipment.proofOfDelivery.facilityRef} ·{' '}
                        {new Date(selectedShipment.proofOfDelivery.deliveredAt).toLocaleString()}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {selectedShipment.proofOfDelivery.photoPreviewUrl &&
                        /^data:image\/(png|jpeg|webp);base64,/.test(
                          selectedShipment.proofOfDelivery.photoPreviewUrl
                        ) && (
                          <img
                            src={selectedShipment.proofOfDelivery.photoPreviewUrl}
                            alt="Proof of delivery parcel photo"
                            className="h-12 w-20 bg-white border border-emerald-200 rounded p-0.5 object-cover"
                          />
                        )}
                      {selectedShipment.proofOfDelivery.signatureDataUrl &&
                        selectedShipment.proofOfDelivery.signatureDataUrl.startsWith('data:image/png;base64,') && (
                          <img
                            src={selectedShipment.proofOfDelivery.signatureDataUrl}
                            alt="Proof of delivery signature"
                            className="h-12 w-32 bg-white border border-emerald-200 rounded p-1 object-contain"
                          />
                        )}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-md p-3.5">
                  <div>
                    <span className="text-slate-500 block">Current Status</span>
                    <span className="font-semibold text-[#0B1F3A]">{selectedShipment.status}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Current Location</span>
                    <span className="font-medium text-slate-800">{selectedShipment.currentLocation}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Estimated Arrival</span>
                    <span className="font-mono text-slate-800 tabular-nums">
                      {new Date(selectedShipment.estimatedDelivery).toLocaleString(undefined, {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {DOC_OPTIONS.map((docOpt) => {
                    const inv = invoices.find((i) => i.id === selectedShipment.invoiceId);
                    return (
                      <button
                        key={docOpt.kind}
                        type="button"
                        onClick={() => generateShipmentPdf(docOpt.kind, selectedShipment, inv)}
                        className="flex items-center justify-between px-3.5 py-2.5 text-xs font-medium text-[#0B1F3A] bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md cursor-pointer"
                      >
                        <span>{docOpt.label}</span>
                        <Download className="w-3.5 h-3.5 text-[#EA580C]" />
                      </button>
                    );
                  })}
                </div>

                <div className="space-y-2 pt-2 border-t border-slate-200">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#0B1F3A]">Tracking Timeline</span>
                    <span className="text-slate-500 font-mono tabular-nums">
                      Updated{' '}
                      {new Date(selectedShipment.updatedAt).toLocaleString(undefined, {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                    </span>
                  </div>
                  <div className="overflow-x-auto border border-slate-200 rounded-md">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          <th className="py-2 px-3 font-semibold">Date & Time</th>
                          <th className="py-2 px-3 font-semibold">Status</th>
                          <th className="py-2 px-3 font-semibold">Location</th>
                          <th className="py-2 px-3 font-semibold">Update Note</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {[...selectedShipment.events]
                          .filter((ev) => ev.publicVisible !== false)
                          .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
                          .map((ev) => (
                            <tr key={ev.id}>
                              <td className="py-2 px-3 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                                {new Date(ev.timestamp).toLocaleString(undefined, {
                                  dateStyle: 'medium',
                                  timeStyle: 'short',
                                })}
                              </td>
                              <td className="py-2 px-3 font-semibold text-slate-900 whitespace-nowrap">
                                {ev.status}
                              </td>
                              <td className="py-2 px-3 text-slate-700">{ev.location}</td>
                              <td className="py-2 px-3 text-slate-600">{ev.notes}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB: MULTI-PARCEL TRACKER */}
        {tab === 'multi_track' && (
          <div className="space-y-6">
            <form onSubmit={handleMultiTrack} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                Track Multiple Parcels Simultaneously (Up to 15 Tracking Numbers)
              </h2>
              <textarea
                rows={4}
                value={multiTrackInput}
                onChange={(e) => setMultiTrackInput(e.target.value)}
                placeholder="Enter tracking numbers separated by lines or commas..."
                className="w-full p-3 text-sm font-mono border border-slate-300 rounded-md bg-slate-50"
              />
              <button
                type="submit"
                className="px-5 py-2.5 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
              >
                Track All Parcels
              </button>
            </form>

            {multiTrackResults.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {multiTrackResults.map((item) => (
                  <div key={item.trackingNumber} className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
                    <div className="font-mono text-sm font-bold text-[#0B1F3A]">{item.trackingNumber}</div>
                    {item.found && item.shipment ? (
                      <>
                        <div className="text-sm font-semibold text-[#EA580C]">{item.shipment.status}</div>
                        <div className="text-xs text-slate-600">{item.shipment.currentLocation}</div>
                        <div className="text-xs text-slate-500">
                          {item.shipment.origin.city} ({item.shipment.origin.country}) →{' '}
                          {item.shipment.destination.city} ({item.shipment.destination.country})
                        </div>
                        <div className="text-xs font-mono text-slate-500 pt-1 tabular-nums">
                          Est.{' '}
                          {new Date(item.shipment.estimatedDelivery).toLocaleString(undefined, {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                        </div>
                      </>
                    ) : (
                      <div className="text-xs text-red-700">Tracking number not found.</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB: INVOICES & PAY */}
        {tab === 'invoices' && (
          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="py-3 px-4 font-semibold">Invoice #</th>
                  <th className="py-3 px-4 font-semibold">Tracking #</th>
                  <th className="py-3 px-4 font-semibold">Issued</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold text-right">Amount</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoices.map((inv) => {
                  const shp = shipments.find((s) => s.id === inv.shipmentId);
                  return (
                    <tr key={inv.id}>
                      <td className="py-3 px-4 font-mono font-semibold text-[#0B1F3A]">{inv.invoiceNumber}</td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600">{inv.trackingNumber}</td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-500">{inv.issuedAt.slice(0, 10)}</td>
                      <td className="py-3 px-4 text-xs font-semibold">
                        {inv.status === 'paid' ? (
                          <span className="text-emerald-700">Paid ({inv.paymentMode})</span>
                        ) : inv.status === 'pending' ? (
                          <span className="text-[#1D4ED8]">Pending ({inv.paymentMode})</span>
                        ) : inv.status === 'failed' ? (
                          <span className="text-red-700">Failed ({inv.paymentMode})</span>
                        ) : inv.status === 'refunded' ? (
                          <span className="text-slate-600">Refunded</span>
                        ) : (
                          <span className="text-[#EA580C]">Unpaid</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                        {inv.currency || 'USD'} {inv.amountUsd.toFixed(2)}
                      </td>
                      <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                        {(inv.status === 'unpaid' || inv.status === 'failed') && (
                          <button
                            type="button"
                            disabled={payingInvoiceId === inv.id}
                            onClick={() => handlePayInvoice(inv.id)}
                            className="px-3 py-1.5 text-xs font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded cursor-pointer disabled:opacity-60"
                          >
                            {payingInvoiceId === inv.id ? 'Starting Checkout...' : 'Pay Online'}
                          </button>
                        )}
                        {inv.status === 'pending' && (
                          <span className="text-[11px] font-mono text-slate-500">Awaiting Confirmation</span>
                        )}
                        {shp && (
                          <button
                            type="button"
                            onClick={() => generateShipmentPdf('payment_receipt', shp, inv)}
                            className="px-3 py-1.5 text-xs font-medium text-[#0B1F3A] border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                          >
                            Invoice PDF
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* TAB: PICKUPS */}
        {tab === 'pickups' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <form onSubmit={handleSchedulePickup} className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">Schedule Courier Collection</h2>
              <input
                type="text"
                placeholder="Tracking # (Optional)"
                value={pickupForm.trackingNumber}
                onChange={(e) => setPickupForm({ ...pickupForm, trackingNumber: e.target.value })}
                className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
              />
              <input
                type="text"
                required
                placeholder="Collection Street Address"
                value={pickupForm.address}
                onChange={(e) => setPickupForm({ ...pickupForm, address: e.target.value })}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
              />
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  placeholder="City"
                  value={pickupForm.city}
                  onChange={(e) => setPickupForm({ ...pickupForm, city: e.target.value })}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                />
                <select
                  value={pickupForm.country}
                  onChange={(e) => setPickupForm({ ...pickupForm, country: e.target.value })}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                >
                  {countries.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="date"
                  value={pickupForm.pickupDate}
                  onChange={(e) => setPickupForm({ ...pickupForm, pickupDate: e.target.value })}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                />
                <select
                  value={pickupForm.timeWindow}
                  onChange={(e) => setPickupForm({ ...pickupForm, timeWindow: e.target.value })}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                >
                  <option value="09:00 – 13:00 Local">09:00 – 13:00 Local</option>
                  <option value="13:00 – 17:00 Local">13:00 – 17:00 Local</option>
                </select>
              </div>
              <button
                type="submit"
                className="w-full h-10 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
              >
                Schedule Collection
              </button>
            </form>

            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">Collection Requests</h2>
              <div className="divide-y divide-slate-100 text-sm">
                {pickups.map((p) => (
                  <div key={p.id} className="py-3 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-mono font-semibold text-[#0B1F3A]">
                        {p.pickupCode} {p.trackingNumber ? `· ${p.trackingNumber}` : ''}
                      </div>
                      <div className="text-xs text-slate-600">
                        {p.address}, {p.city} ({p.country})
                      </div>
                      <div className="text-xs text-slate-500">
                        {p.pickupDate} · {p.timeWindow}
                        {p.assignedCourierName ? ` · Courier: ${p.assignedCourierName}` : ''}
                      </div>
                    </div>
                    <span className="text-xs font-semibold uppercase text-[#1D4ED8]">{p.status}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB: ADDRESS BOOK */}
        {tab === 'addresses' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <form onSubmit={handleAddAddress} className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">Add Recipient or Origin Address</h2>
              <input
                type="text"
                required
                placeholder="Label (e.g. Toronto Distribution Hub)"
                value={addrForm.label}
                onChange={(e) => setAddrForm({ ...addrForm, label: e.target.value })}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
              />
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  placeholder="Contact Name"
                  value={addrForm.contactName}
                  onChange={(e) => setAddrForm({ ...addrForm, contactName: e.target.value })}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                />
                <input
                  type="text"
                  placeholder="Company"
                  value={addrForm.company}
                  onChange={(e) => setAddrForm({ ...addrForm, company: e.target.value })}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <input
                type="text"
                required
                placeholder="Street Address"
                value={addrForm.street}
                onChange={(e) => setAddrForm({ ...addrForm, street: e.target.value })}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
              />
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  placeholder="City"
                  value={addrForm.city}
                  onChange={(e) => setAddrForm({ ...addrForm, city: e.target.value })}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                />
                <select
                  value={addrForm.country}
                  onChange={(e) => setAddrForm({ ...addrForm, country: e.target.value })}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                >
                  {countries.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <input
                type="text"
                placeholder="Phone"
                value={addrForm.phone}
                onChange={(e) => setAddrForm({ ...addrForm, phone: e.target.value })}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
              />
              <button
                type="submit"
                className="w-full h-10 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
              >
                Save Recipient
              </button>
            </form>

            <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4 content-start">
              {addresses.map((a) => (
                <div key={a.id} className="bg-white border border-slate-200 rounded-lg p-4 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-[#0B1F3A]">{a.label}</span>
                    <button
                      type="button"
                      onClick={() => handleDeleteAddress(a.id)}
                      className="text-xs text-red-600 hover:underline cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                  <div className="text-xs text-slate-700">{a.contactName} {a.company ? `· ${a.company}` : ''}</div>
                  <div className="text-xs text-slate-600">{a.street}, {a.city} ({a.country})</div>
                  <div className="text-xs font-mono text-slate-500">{a.phone}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB: SUPPORT & CLAIMS */}
        {tab === 'support' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <form onSubmit={handleCreateTicket} className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">Open Support Ticket or Cargo Claim</h2>
              <select
                value={ticketForm.type}
                onChange={(e) => setTicketForm({ ...ticketForm, type: e.target.value as typeof ticketForm.type })}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="support">General Parcel Support</option>
                <option value="customs_inquiry">Customs Clearance Inquiry</option>
                <option value="claim">Cargo Damage / Delay Claim</option>
              </select>
              <input
                type="text"
                placeholder="Tracking # (Optional)"
                value={ticketForm.trackingNumber}
                onChange={(e) => setTicketForm({ ...ticketForm, trackingNumber: e.target.value })}
                className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
              />
              <input
                type="text"
                required
                placeholder="Subject"
                value={ticketForm.subject}
                onChange={(e) => setTicketForm({ ...ticketForm, subject: e.target.value })}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
              />
              <textarea
                rows={4}
                required
                placeholder="Describe issue, customs document reference, or claim details..."
                value={ticketForm.message}
                onChange={(e) => setTicketForm({ ...ticketForm, message: e.target.value })}
                className="w-full p-3 text-sm border border-slate-300 rounded-md"
              />
              <button
                type="submit"
                className="w-full h-10 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
              >
                Submit Case
              </button>
            </form>

            <div className="lg:col-span-7 space-y-4">
              {tickets.map((t) => (
                <div key={t.id} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span className="font-mono font-semibold text-[#0B1F3A]">
                      {t.ticketCode} · {t.type.replace('_', ' ')}
                    </span>
                    <span className="uppercase font-semibold text-[#1D4ED8]">{t.status}</span>
                  </div>
                  <h3 className="text-sm font-bold text-[#0B1F3A]">{t.subject}</h3>
                  <p className="text-xs text-slate-600">{t.message}</p>
                  {t.responses.length > 0 && (
                    <div className="pt-2 border-t border-slate-100 space-y-2">
                      {t.responses.map((r) => (
                        <div key={r.id} className="p-2.5 bg-slate-50 rounded text-xs">
                          <span className="font-semibold text-[#0B1F3A]">{r.authorName}: </span>
                          <span className="text-slate-700">{r.message}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB: PROFILE, DELIVERY PREFERENCES & GDPR */}
        {tab === 'profile' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <form onSubmit={handleSaveProfile} className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                Profile, Delivery Preferences & Notifications
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
                  <input
                    type="text"
                    value={profileForm.fullName}
                    onChange={(e) => setProfileForm({ ...profileForm, fullName: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Company</label>
                  <input
                    type="text"
                    value={profileForm.companyName}
                    onChange={(e) => setProfileForm({ ...profileForm, companyName: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                  <input
                    type="text"
                    value={profileForm.phone}
                    onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Preferred Delivery Window</label>
                  <select
                    value={profileForm.preferredWindow}
                    onChange={(e) => setProfileForm({ ...profileForm, preferredWindow: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="09:00 – 13:00 Local">09:00 – 13:00 Local</option>
                    <option value="13:00 – 17:00 Local">13:00 – 17:00 Local</option>
                    <option value="17:00 – 20:00 Evening">17:00 – 20:00 Evening</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Driver Delivery Instructions
                </label>
                <input
                  type="text"
                  placeholder="e.g. Ring loading bay bell or leave with concierge"
                  value={profileForm.deliveryInstructions}
                  onChange={(e) => setProfileForm({ ...profileForm, deliveryInstructions: e.target.value })}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                />
              </div>

              <div className="pt-2 grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm text-slate-700">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={profileForm.signatureRequired}
                    onChange={(e) => setProfileForm({ ...profileForm, signatureRequired: e.target.checked })}
                  />
                  <span>Require recipient signature</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={profileForm.safeDropAllowed}
                    onChange={(e) => setProfileForm({ ...profileForm, safeDropAllowed: e.target.checked })}
                  />
                  <span>Authorize safe-place drop-off</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={profileForm.emailNotif}
                    onChange={(e) => setProfileForm({ ...profileForm, emailNotif: e.target.checked })}
                  />
                  <span>Email milestone alerts</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={profileForm.smsNotif}
                    onChange={(e) => setProfileForm({ ...profileForm, smsNotif: e.target.checked })}
                  />
                  <span>SMS out-for-delivery alerts</span>
                </label>
              </div>

              <button
                type="submit"
                className="px-5 py-2.5 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
              >
                Save Preferences
              </button>
            </form>

            <div className="lg:col-span-5 space-y-4">
              {user.apiReadyKeyPrefix && (
                <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-2">
                  <h3 className="text-sm font-display font-bold text-[#0B1F3A]">Commercial API Readiness</h3>
                  <p className="text-xs text-slate-600">
                    Your Business Account is provisioned for automated ERP / storefront parcel dispatch.
                  </p>
                  <div className="p-2.5 bg-slate-50 border border-slate-200 rounded font-mono text-xs text-slate-800">
                    Key Prefix: {user.apiReadyKeyPrefix}••••••••
                  </div>
                </div>
              )}

              <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
                <h3 className="text-sm font-display font-bold text-[#0B1F3A]">GDPR Data Portability</h3>
                <p className="text-xs text-slate-600">
                  Export a complete machine-readable archive of your account profile, shipments, invoices, and support records.
                </p>
                <button
                  type="button"
                  onClick={handleExportGdpr}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#0B1F3A] border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Personal Data Archive (JSON)</span>
                </button>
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
