import { useEffect, useState } from 'react';
import {
  Bell,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  FileText,
  LogOut,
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
  onLogout: () => void;
}

type PortalTab =
  | 'shipments'
  | 'create'
  | 'track'
  | 'invoices_pickups'
  | 'addresses_support'
  | 'notifications'
  | 'profile';

const DOC_OPTIONS: Array<{ kind: DocumentKind; label: string }> = [
  { kind: 'shipping_label', label: 'Shipping Label PDF' },
  { kind: 'commercial_invoice', label: 'Commercial Invoice' },
  { kind: 'packing_list', label: 'Packing List' },
  { kind: 'customs_declaration', label: 'Customs Declaration (CN23)' },
  { kind: 'air_waybill', label: 'Air Waybill (AWB)' },
  { kind: 'bill_of_lading', label: 'Bill of Lading (BOL)' },
  { kind: 'pro_forma_invoice', label: 'Pro Forma Invoice' },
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
  onLogout,
}: CustomerPortalProps) {
  const [tab, setTab] = useState<PortalTab>(prefilledBooking ? 'create' : 'shipments');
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
  const [createdConfirmation, setCreatedConfirmation] = useState<ShipmentRecord | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [serviceQuotes, setServiceQuotes] = useState<QuoteOption[]>([]);
  const [multiTrackInput, setMultiTrackInput] = useState('');
  const [multiTrackResults, setMultiTrackResults] = useState<BatchTrackItem[]>([]);

  const [bookingIdempotencyKey, setBookingIdempotencyKey] = useState(() => generateIdempotencyKey('shp'));
  const [creatingShipment, setCreatingShipment] = useState(false);
  const [payingInvoiceId, setPayingInvoiceId] = useState<string | null>(null);
  const [bulkTermsAccepted, setBulkTermsAccepted] = useState(false);

  const [bookForm, setBookForm] = useState({
    senderName: user.fullName,
    senderCompany: user.companyName || '',
    senderEmail: user.email,
    senderAddress: '',
    senderCity: prefilledBooking?.form.originCity || '',
    senderPostalCode: '',
    senderCountry: prefilledBooking?.form.originCountry || user.country || 'DE',
    senderPhone: user.phone || '',
    recipientName: '',
    recipientCompany: '',
    recipientEmail: '',
    recipientAddress: '',
    recipientCity: prefilledBooking?.form.destinationCity || '',
    recipientPostalCode: '',
    recipientCountry: prefilledBooking?.form.destinationCountry || 'US',
    recipientPhone: '',
    collectionMethod: 'pickup' as 'pickup' | 'dropoff',
    deliveryMethod: 'door' as 'door' | 'depot_pickup',
    currency: (prefilledBooking?.form.currency || 'USD') as 'USD' | 'EUR' | 'GBP' | 'CAD',
    serviceMethod: (prefilledBooking?.quote.methodId || 'express_air') as ServiceMethodId,
    packageCategory: (prefilledBooking?.form.packageCategory || 'E-commerce Retail Goods') as PackageCategory,
    description: '',
    hsCode: '8471.30.00',
    quantity: 1,
    weightKg: prefilledBooking?.form.weightKg || 5,
    lengthCm: prefilledBooking?.form.lengthCm || 40,
    widthCm: prefilledBooking?.form.widthCm || 30,
    heightCm: prefilledBooking?.form.heightCm || 25,
    declaredValueUsd: prefilledBooking?.form.declaredValueUsd || 250,
    incoterms: 'DAP' as 'DAP' | 'DDP' | 'EXW' | 'FOB' | 'CIF',
    schedulePickup: true,
    pickupDate: new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
    pickupWindow: '09:00 – 13:00 Local',
    prohibitedGoodsConfirmed: false,
    termsAccepted: false,
  });

  const [csvText, setCsvText] = useState('');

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
    city: '',
    country: user.country || 'DE',
    pickupDate: new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
    timeWindow: '09:00 – 13:00 Local',
    packageCount: 1,
    totalWeightKg: 5,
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
      setError(err instanceof Error ? err.message : 'Unable to load your account data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const refreshBookingServiceComparison = async () => {
    if (!bookForm.weightKg || bookForm.weightKg <= 0) return;
    try {
      const res = await apiRequest<{ quotes: QuoteOption[] }>('/api/quotes', {
        method: 'POST',
        body: JSON.stringify({
          originCountry: bookForm.senderCountry,
          originCity: bookForm.senderCity || 'Origin',
          destinationCountry: bookForm.recipientCountry,
          destinationCity: bookForm.recipientCity || 'Destination',
          weightKg: bookForm.weightKg,
          lengthCm: bookForm.lengthCm || 30,
          widthCm: bookForm.widthCm || 25,
          heightCm: bookForm.heightCm || 20,
          packageCategory: bookForm.packageCategory,
          declaredValueUsd: bookForm.declaredValueUsd || 0,
          currency: bookForm.currency,
          isBusinessAccount: user.accountType === 'business',
        }),
      });
      setServiceQuotes(res.quotes);
    } catch {
      // ignore quote preview fetch errors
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
      setCreatedConfirmation(null);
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

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(text);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleCreateShipment = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBanner(null);

    if (!bookForm.senderName.trim() || !bookForm.senderAddress.trim() || !bookForm.senderCity.trim() || !bookForm.senderPhone.trim()) {
      setError('Complete all required sender contact and origin address fields.');
      return;
    }
    if (!bookForm.recipientName.trim() || !bookForm.recipientAddress.trim() || !bookForm.recipientCity.trim() || !bookForm.recipientPhone.trim()) {
      setError('Complete all required recipient contact and delivery address fields.');
      return;
    }
    if (!bookForm.description.trim() || bookForm.weightKg <= 0 || bookForm.lengthCm <= 0 || bookForm.widthCm <= 0 || bookForm.heightCm <= 0) {
      setError('Provide a package description, positive weight (kg), and positive dimensions (L×W×H cm).');
      return;
    }
    if (!bookForm.prohibitedGoodsConfirmed || !bookForm.termsAccepted) {
      setError('Confirm prohibited-goods compliance and accept the carriage terms before booking.');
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
      setCreatedConfirmation(res.shipment);
      setSelectedShipment(res.shipment);
      setBanner(
        res.idempotentReplay
          ? `Returned existing shipment ${res.shipment.trackingNumber}.`
          : `Shipment created! Tracking ID: ${res.shipment.trackingNumber}`
      );
      setBookingIdempotencyKey(generateIdempotencyKey('shp'));
      onClearPrefill();
      await loadAll();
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
        senderName: bookForm.senderName || user.fullName,
        senderCity: bookForm.senderCity,
        senderCountry: bookForm.senderCountry,
        senderAddress: bookForm.senderAddress,
        senderEmail: bookForm.senderEmail || user.email,
        senderPhone: bookForm.senderPhone || user.phone,
        recipientPhone: bookForm.recipientPhone,
        currency: bookForm.currency,
      };
      headers.forEach((h, i) => {
        obj[h] = cols[i];
      });
      return obj;
    });

    if (!bulkTermsAccepted) {
      setError('Confirm carriage terms and prohibited goods compliance before importing CSV shipments.');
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
        `Bulk import processed: ${res.created.length} shipments created${
          res.errors.length ? `, ${res.errors.length} skipped` : ''
        }.`
      );
      if (res.errors.length > 0 && res.created.length === 0) {
        setError(res.errors[0].error);
      }
      await loadAll();
      if (res.created.length > 0) setTab('shipments');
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
    if (trackingNumbers.length === 0) {
      setError('Enter one or more tracking numbers to look up.');
      return;
    }
    try {
      const res = await apiRequest<{ results: BatchTrackItem[] }>('/api/track/batch', {
        method: 'POST',
        body: JSON.stringify({ trackingNumbers }),
      });
      setMultiTrackResults(res.results);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Tracking lookup failed.');
    }
  };

  const handlePayInvoice = async (invId: string) => {
    setError(null);
    setBanner(null);
    setPayingInvoiceId(invId);
    try {
      const res = await apiRequest<{ checkoutUrl?: string; sessionId?: string }>('/api/payments/checkout', {
        method: 'POST',
        headers: { 'Idempotency-Key': generateIdempotencyKey('pay') },
        body: JSON.stringify({ invoiceId: invId }),
      });
      if (res.checkoutUrl) {
        setBanner('Payment session initialized. Redirecting to checkout...');
        window.location.assign(res.checkoutUrl);
      } else {
        setBanner(`Checkout session ${res.sessionId || ''} initialized.`);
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
      setBanner('Address saved to your directory.');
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
      setBanner('Courier pickup scheduled.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to schedule pickup.');
    }
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/tickets', { method: 'POST', body: JSON.stringify(ticketForm) });
      setTicketForm({ type: 'support', trackingNumber: '', subject: '', message: '', priority: 'normal' });
      setBanner('Support request submitted.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit support request.');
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
      setBanner('Profile and notification preferences saved.');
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

  const unpaidTotal = invoices.filter((i) => i.status === 'unpaid').reduce((sum, i) => sum + i.amountUsd, 0);
  const unreadNotifs = notifications.filter((n) => !n.read).length;

  const navItems: Array<{ id: PortalTab; label: string; icon: typeof Package }> = [
    { id: 'shipments', label: 'My Shipments', icon: Package },
    { id: 'create', label: 'Create Shipment', icon: Plus },
    { id: 'track', label: 'Track Shipment', icon: QrCode },
    { id: 'invoices_pickups', label: 'Invoices & Pickups', icon: CreditCard },
    { id: 'addresses_support', label: 'Addresses & Support', icon: BookOpen },
    { id: 'notifications', label: unreadNotifs > 0 ? `Notifications (${unreadNotifs})` : 'Notifications', icon: Bell },
    { id: 'profile', label: 'Profile', icon: User },
  ];

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-slate-50 flex flex-col lg:flex-row">
      {/* Sidebar */}
      <aside className="w-full lg:w-64 bg-[#0B1F3A] text-white shrink-0 p-4 lg:p-5 flex flex-col justify-between gap-6">
        <div className="space-y-6">
          <div className="space-y-1 pb-4 border-b border-white/15">
            <div className="text-xs text-slate-300">
              {user.accountType === 'business' ? 'Business Account' : 'Customer Account'}
            </div>
            <div className="font-display font-bold text-base truncate">{user.companyName || user.fullName}</div>
            <div className="text-xs text-slate-300 truncate">{user.email}</div>
          </div>

          <nav className="flex lg:flex-col gap-1 overflow-x-auto pb-2 lg:pb-0">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTab(item.id);
                    if (item.id === 'create') setCreatedConfirmation(null);
                  }}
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
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-white bg-white/10 hover:bg-white/20 rounded-md cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Log Out</span>
          </button>
          <button
            type="button"
            onClick={onBackToPublic}
            className="text-xs text-slate-300 hover:text-white underline text-left cursor-pointer"
          >
            ← Back to Public Website
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-5 sm:p-8 max-w-[1160px] space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <div className="text-xs text-slate-500">Customer Account / {navItems.find((n) => n.id === tab)?.label}</div>
            <h1 className="text-2xl font-display font-bold text-[#0B1F3A]">
              {navItems.find((n) => n.id === tab)?.label}
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setCreatedConfirmation(null);
                setTab('create');
              }}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Create Shipment</span>
            </button>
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

        {/* TAB: MY SHIPMENTS */}
        {tab === 'shipments' && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="text-xs text-slate-500">Total Shipments</div>
                <div className="text-2xl font-display font-bold font-mono tabular-nums text-[#0B1F3A] mt-1">
                  {shipments.length}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="text-xs text-slate-500">In Transit</div>
                <div className="text-2xl font-display font-bold font-mono tabular-nums text-[#1D4ED8] mt-1">
                  {shipments.filter((s) => s.status !== 'Delivered' && s.status !== 'Cancelled').length}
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

            {loading ? (
              <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
                Loading your shipments...
              </div>
            ) : shipments.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-4">
                <Package className="w-10 h-10 text-slate-400 mx-auto" />
                <div className="space-y-1">
                  <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                    No shipments yet. Create your first shipment.
                  </h2>
                  <p className="text-sm text-slate-600">
                    Book a shipment to generate a tracking ID, shipping label, and customs documents.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCreatedConfirmation(null);
                    setTab('create');
                  }}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Create Shipment</span>
                </button>
              </div>
            ) : (
              <>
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
                        <th className="py-3 px-4 font-semibold">Route</th>
                        <th className="py-3 px-4 font-semibold">Status</th>
                        <th className="py-3 px-4 font-semibold text-right">Total</th>
                        <th className="py-3 px-4 font-semibold text-right">Actions</th>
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
                            {s.currency} {s.totalCostUsd.toFixed(2)}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                            <button
                              type="button"
                              onClick={() => setLabelShipment(s)}
                              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded cursor-pointer"
                            >
                              Print Label
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedShipment(s)}
                              className="px-3 py-1.5 text-xs font-semibold text-[#1D4ED8] border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                            >
                              Shipment Details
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
                        <div className="text-xs text-slate-500">Shipment Details & Documents</div>
                        <div className="flex flex-wrap items-center gap-2 mt-0.5">
                          <h3 className="text-lg font-display font-bold text-[#0B1F3A] font-mono">
                            {selectedShipment.trackingNumber}
                          </h3>
                          <button
                            type="button"
                            onClick={() => handleCopy(selectedShipment.trackingNumber)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                          >
                            {copiedId === selectedShipment.trackingNumber ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            <span>{copiedId === selectedShipment.trackingNumber ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                        <div className="text-xs text-slate-600 mt-1">{selectedShipment.description}</div>
                        <button
                          type="button"
                          onClick={() => setSelectedShipment(null)}
                          className="text-xs text-slate-500 hover:text-slate-900 underline mt-1 cursor-pointer"
                        >
                          Close Details
                        </button>
                      </div>
                      <BarcodeGraphic
                        trackingNumber={selectedShipment.trackingNumber}
                        barcodePayload={selectedShipment.barcodePayload}
                        compact
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-md p-3.5">
                      <div>
                        <span className="text-slate-500 block">Status</span>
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

                    <div className="overflow-x-auto border border-slate-200 rounded-md">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                          <tr>
                            <th className="py-2 px-3 font-semibold">Date & Time</th>
                            <th className="py-2 px-3 font-semibold">Status</th>
                            <th className="py-2 px-3 font-semibold">Location</th>
                            <th className="py-2 px-3 font-semibold">Update</th>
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
                                <td className="py-2 px-3 font-semibold text-slate-900 whitespace-nowrap">{ev.status}</td>
                                <td className="py-2 px-3 text-slate-700">{ev.location}</td>
                                <td className="py-2 px-3 text-slate-600">{ev.notes}</td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* TAB: CREATE SHIPMENT */}
        {tab === 'create' && (
          <div className="space-y-6">
            {createdConfirmation && (
              <div className="bg-emerald-50 border border-emerald-300 rounded-lg p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-emerald-900 font-display font-bold text-lg">
                      <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                      <span>Shipment Created Successfully</span>
                    </div>
                    <p className="text-sm text-emerald-800">
                      Your shipment has been saved and assigned tracking number{' '}
                      <strong className="font-mono">{createdConfirmation.trackingNumber}</strong>.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy(createdConfirmation.trackingNumber)}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-bold text-[#0B1F3A] bg-white border border-emerald-400 hover:bg-emerald-100 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copiedId === createdConfirmation.trackingNumber ? (
                      <Check className="w-4 h-4 text-emerald-600" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                    <span>
                      {copiedId === createdConfirmation.trackingNumber ? 'Copied Tracking ID' : 'Copy Tracking ID'}
                    </span>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3 border-t border-emerald-200 text-xs">
                  <div>
                    <span className="text-emerald-700 block">Route</span>
                    <span className="font-semibold text-[#0B1F3A]">
                      {createdConfirmation.senderCity} ({createdConfirmation.senderCountry}) →{' '}
                      {createdConfirmation.recipientCity} ({createdConfirmation.recipientCountry})
                    </span>
                  </div>
                  <div>
                    <span className="text-emerald-700 block">Status</span>
                    <span className="font-semibold text-[#0B1F3A]">{createdConfirmation.status}</span>
                  </div>
                  <div>
                    <span className="text-emerald-700 block">Estimated Total</span>
                    <span className="font-mono font-bold text-[#0B1F3A] tabular-nums">
                      {createdConfirmation.currency} {createdConfirmation.totalCostUsd.toFixed(2)}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => setLabelShipment(createdConfirmation)}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Print Shipping Label</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('shipments')}
                    className="px-4 py-2 text-xs font-semibold text-[#0B1F3A] bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                  >
                    View My Shipments
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreatedConfirmation(null)}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
                  >
                    Create Another Shipment
                  </button>
                </div>
              </div>
            )}

            <form onSubmit={handleCreateShipment} className="bg-white border border-slate-200 rounded-lg p-6 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <h2 className="text-lg font-display font-bold text-[#0B1F3A]">Create New Shipment</h2>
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
                    <option value="">Fill from Saved Address...</option>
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
                  <h3 className="text-sm font-semibold text-[#0B1F3A]">Sender Details</h3>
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
                    placeholder="Origin Street Address"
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
                    placeholder="Sender Phone (e.g. +49 69 5550 1000)"
                    value={bookForm.senderPhone}
                    onChange={(e) => setBookForm({ ...bookForm, senderPhone: e.target.value })}
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                  />
                </div>

                <div className="space-y-3">
                  <h3 className="text-sm font-semibold text-[#0B1F3A]">Recipient Details</h3>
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
                      placeholder="Company (Optional)"
                      value={bookForm.recipientCompany}
                      onChange={(e) => setBookForm({ ...bookForm, recipientCompany: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                    <input
                      type="email"
                      placeholder="Recipient Email (Optional)"
                      value={bookForm.recipientEmail}
                      onChange={(e) => setBookForm({ ...bookForm, recipientEmail: e.target.value })}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                  <input
                    type="text"
                    required
                    placeholder="Delivery Street Address"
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
                    placeholder="Recipient Phone (e.g. +1 212 555 0140)"
                    value={bookForm.recipientPhone}
                    onChange={(e) => setBookForm({ ...bookForm, recipientPhone: e.target.value })}
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              <div className="pt-4 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Pickup or Drop-Off</label>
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
                    <option value="pickup">Courier Pickup</option>
                    <option value="dropoff">Drop-off at Facility</option>
                  </select>
                </div>
                {bookForm.collectionMethod === 'pickup' && (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Pickup Date</label>
                      <input
                        type="date"
                        value={bookForm.pickupDate}
                        onChange={(e) => setBookForm({ ...bookForm, pickupDate: e.target.value })}
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Pickup Window</label>
                      <select
                        value={bookForm.pickupWindow}
                        onChange={(e) => setBookForm({ ...bookForm, pickupWindow: e.target.value })}
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        <option value="09:00 – 13:00 Local">09:00 – 13:00 Local</option>
                        <option value="13:00 – 17:00 Local">13:00 – 17:00 Local</option>
                      </select>
                    </div>
                  </>
                )}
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

              <div className="pt-4 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                <div className="col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">Package Description</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Retail Clothing Parcels"
                    value={bookForm.description}
                    onChange={(e) => setBookForm({ ...bookForm, description: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Weight (kg)</label>
                  <input
                    type="number"
                    min="0.1"
                    step="0.1"
                    required
                    value={bookForm.weightKg}
                    onChange={(e) => setBookForm({ ...bookForm, weightKg: Number(e.target.value) })}
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Dimensions L×W×H (cm)</label>
                  <div className="flex gap-1">
                    <input
                      type="number"
                      min="1"
                      required
                      aria-label="Length cm"
                      value={bookForm.lengthCm}
                      onChange={(e) => setBookForm({ ...bookForm, lengthCm: Number(e.target.value) })}
                      className="w-1/3 h-10 px-1.5 text-xs font-mono border border-slate-300 rounded-md"
                    />
                    <input
                      type="number"
                      min="1"
                      required
                      aria-label="Width cm"
                      value={bookForm.widthCm}
                      onChange={(e) => setBookForm({ ...bookForm, widthCm: Number(e.target.value) })}
                      className="w-1/3 h-10 px-1.5 text-xs font-mono border border-slate-300 rounded-md"
                    />
                    <input
                      type="number"
                      min="1"
                      required
                      aria-label="Height cm"
                      value={bookForm.heightCm}
                      onChange={(e) => setBookForm({ ...bookForm, heightCm: Number(e.target.value) })}
                      className="w-1/3 h-10 px-1.5 text-xs font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Declared Value (USD)</label>
                  <input
                    type="number"
                    min="0"
                    value={bookForm.declaredValueUsd}
                    onChange={(e) => setBookForm({ ...bookForm, declaredValueUsd: Number(e.target.value) })}
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                  <select
                    value={bookForm.packageCategory}
                    onChange={(e) => setBookForm({ ...bookForm, packageCategory: e.target.value as PackageCategory })}
                    className="w-full h-10 px-2.5 text-xs border border-slate-300 rounded-md bg-white"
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
              </div>

              {serviceQuotes.length > 0 && (
                <div className="space-y-2 pt-2">
                  <div className="text-xs font-semibold text-[#0B1F3A]">
                    Select Shipping Service ({bookForm.senderCountry} → {bookForm.recipientCountry})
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
                            {sq.transitEstimate} · Chargeable {sq.chargeableWeightKg} kg
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-2.5 pt-3 border-t border-slate-100">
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
                  <span>I confirm this shipment contains no prohibited or hazardous goods.</span>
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
                    <span>I accept the NINECARGO carriage terms and customs policy.</span>
                  </label>

                  <button
                    type="submit"
                    disabled={creatingShipment}
                    className="h-11 px-6 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    {creatingShipment ? 'Creating Shipment...' : 'Create Shipment'}
                  </button>
                </div>
              </div>
            </form>

            {/* Bulk CSV Upload */}
            <form onSubmit={handleBulkUpload} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Upload className="w-4 h-4 text-[#1D4ED8]" />
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">Bulk Shipment Upload (CSV)</h2>
              </div>
              <textarea
                rows={4}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder="recipientName,recipientCity,recipientCountry,recipientAddress,description,weightKg,declaredValueUsd,serviceMethod"
                className="w-full p-3 text-xs font-mono border border-slate-300 rounded-md bg-slate-50"
              />
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bulkTermsAccepted}
                  onChange={(e) => setBulkTermsAccepted(e.target.checked)}
                  className="w-4 h-4 rounded"
                />
                <span>Confirm carriage terms & prohibited goods declaration for CSV rows</span>
              </label>
              <button
                type="submit"
                className="px-4 py-2 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
              >
                Import CSV Shipments
              </button>
            </form>
          </div>
        )}

        {/* TAB: TRACK SHIPMENT */}
        {tab === 'track' && (
          <div className="space-y-6">
            <form onSubmit={handleMultiTrack} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                Track Shipments (Enter 1 to 15 Tracking Numbers)
              </h2>
              <textarea
                rows={3}
                value={multiTrackInput}
                onChange={(e) => setMultiTrackInput(e.target.value)}
                placeholder="Enter tracking numbers separated by lines or commas (e.g. LBZ-...)"
                className="w-full p-3 text-sm font-mono border border-slate-300 rounded-md bg-slate-50"
              />
              <button
                type="submit"
                className="px-5 py-2.5 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
              >
                Track Shipment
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

        {/* TAB: INVOICES & PICKUPS */}
        {tab === 'invoices_pickups' && (
          <div className="space-y-8">
            <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
              <div className="p-5 border-b border-slate-200">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">Invoices & Payments</h2>
              </div>
              {invoices.length === 0 ? (
                <div className="p-6 text-sm text-slate-500">No invoices yet.</div>
              ) : (
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="py-3 px-4 font-semibold">Invoice #</th>
                      <th className="py-3 px-4 font-semibold">Tracking #</th>
                      <th className="py-3 px-4 font-semibold">Status</th>
                      <th className="py-3 px-4 font-semibold text-right">Amount</th>
                      <th className="py-3 px-4 font-semibold text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {invoices.map((inv) => {
                      const shp = shipments.find((s) => s.id === inv.shipmentId);
                      return (
                        <tr key={inv.id}>
                          <td className="py-3 px-4 font-mono font-semibold text-[#0B1F3A]">{inv.invoiceNumber}</td>
                          <td className="py-3 px-4 font-mono text-xs text-slate-600">{inv.trackingNumber}</td>
                          <td className="py-3 px-4 text-xs font-semibold">
                            <span className={inv.status === 'paid' ? 'text-emerald-700' : 'text-[#EA580C]'}>
                              {inv.status}
                            </span>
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
                                {payingInvoiceId === inv.id ? 'Starting...' : 'Pay Online'}
                              </button>
                            )}
                            {shp && (
                              <button
                                type="button"
                                onClick={() => generateShipmentPdf('payment_receipt', shp, inv)}
                                className="px-3 py-1.5 text-xs font-medium text-[#0B1F3A] border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                              >
                                Receipt PDF
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <form onSubmit={handleSchedulePickup} className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">Schedule Courier Pickup</h2>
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
                  placeholder="Pickup Street Address"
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
                  Schedule Pickup
                </button>
              </form>

              <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">Scheduled Pickups</h2>
                {pickups.length === 0 ? (
                  <p className="text-sm text-slate-500">No pickups scheduled yet.</p>
                ) : (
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
                          </div>
                        </div>
                        <span className="text-xs font-semibold uppercase text-[#1D4ED8]">{p.status}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB: ADDRESSES & SUPPORT */}
        {tab === 'addresses_support' && (
          <div className="space-y-8">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <form onSubmit={handleAddAddress} className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">Save Recipient Address</h2>
                <input
                  type="text"
                  required
                  placeholder="Label (e.g. Toronto Warehouse)"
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
                  Save Address
                </button>
              </form>

              <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">Saved Addresses</h2>
                {addresses.length === 0 ? (
                  <p className="text-sm text-slate-500">No saved addresses yet.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {addresses.map((a) => (
                      <div key={a.id} className="border border-slate-200 rounded-lg p-4 space-y-1">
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
                        <div className="text-xs text-slate-700">{a.contactName}</div>
                        <div className="text-xs text-slate-600">
                          {a.street}, {a.city} ({a.country})
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <form onSubmit={handleCreateTicket} className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">Contact Support</h2>
                <select
                  value={ticketForm.type}
                  onChange={(e) => setTicketForm({ ...ticketForm, type: e.target.value as typeof ticketForm.type })}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                >
                  <option value="support">General Shipment Support</option>
                  <option value="customs_inquiry">Customs Question</option>
                  <option value="claim">Cargo Claim</option>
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
                  rows={3}
                  required
                  placeholder="How can our support team help?"
                  value={ticketForm.message}
                  onChange={(e) => setTicketForm({ ...ticketForm, message: e.target.value })}
                  className="w-full p-3 text-sm border border-slate-300 rounded-md"
                />
                <button
                  type="submit"
                  className="w-full h-10 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
                >
                  Submit Support Request
                </button>
              </form>

              <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
                <h2 className="text-base font-display font-bold text-[#0B1F3A]">Support History</h2>
                {tickets.length === 0 ? (
                  <p className="text-sm text-slate-500">No support requests submitted yet.</p>
                ) : (
                  <div className="space-y-3">
                    {tickets.map((t) => (
                      <div key={t.id} className="border border-slate-200 rounded-lg p-4 space-y-2">
                        <div className="flex items-center justify-between text-xs text-slate-500">
                          <span className="font-mono font-semibold text-[#0B1F3A]">{t.ticketCode}</span>
                          <span className="uppercase font-semibold text-[#1D4ED8]">{t.status}</span>
                        </div>
                        <h3 className="text-sm font-bold text-[#0B1F3A]">{t.subject}</h3>
                        <p className="text-xs text-slate-600">{t.message}</p>
                        {t.responses.map((r) => (
                          <div key={r.id} className="p-2.5 bg-slate-50 rounded text-xs">
                            <span className="font-semibold text-[#0B1F3A]">{r.authorName}: </span>
                            <span className="text-slate-700">{r.message}</span>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB: NOTIFICATIONS */}
        {tab === 'notifications' && (
          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                Shipment Notifications ({unreadNotifs} unread)
              </h2>
              {unreadNotifs > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    await apiRequest('/api/notifications/read-all', { method: 'POST' });
                    await loadAll();
                  }}
                  className="text-xs font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  Mark all as read
                </button>
              )}
            </div>
            {notifications.length === 0 ? (
              <p className="text-sm text-slate-500 py-4">No notifications yet.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {notifications.map((n) => (
                  <div key={n.id} className="py-3 space-y-1 text-xs">
                    <div className="flex items-center justify-between text-slate-500">
                      <span className="uppercase font-medium">{n.channel}</span>
                      <span className="font-mono">{n.createdAt.slice(0, 10)}</span>
                    </div>
                    <div className="font-semibold text-sm text-[#0B1F3A]">{n.title}</div>
                    <p className="text-slate-600">{n.body}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB: PROFILE */}
        {tab === 'profile' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <form onSubmit={handleSaveProfile} className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <h2 className="text-base font-display font-bold text-[#0B1F3A]">Account & Delivery Preferences</h2>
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
                <label className="block text-xs font-medium text-slate-700 mb-1">Delivery Instructions</label>
                <input
                  type="text"
                  placeholder="Optional delivery instructions"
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
                  <span>Require signature</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={profileForm.emailNotif}
                    onChange={(e) => setProfileForm({ ...profileForm, emailNotif: e.target.checked })}
                  />
                  <span>Email tracking alerts</span>
                </label>
              </div>
              <button
                type="submit"
                className="px-5 py-2.5 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
              >
                Save Preferences
              </button>
            </form>

            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-3 h-fit">
              <h3 className="text-sm font-display font-bold text-[#0B1F3A]">Export Account Data (GDPR)</h3>
              <p className="text-xs text-slate-600">
                Download a JSON copy of your profile, shipments, invoices, and support records.
              </p>
              <button
                type="button"
                onClick={handleExportGdpr}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#0B1F3A] border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Account Archive (JSON)</span>
              </button>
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
