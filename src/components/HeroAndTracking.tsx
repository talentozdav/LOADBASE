import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  CheckCircle2,
  Clock,
  MapPin,
  Package,
  QrCode,
  Search,
  Send,
  Truck,
} from 'lucide-react';
import {
  SHIPMENT_STATUSES,
  type CountryInfo,
  type FacilityRecord,
  type PackageCategory,
  type ShipmentStatus,
  type TrackingEvent,
} from '../types/logistics.ts';
import { apiRequest } from '../lib/api.ts';
import { BarcodeGraphic } from './BarcodeGraphic.tsx';

export interface QuickQuoteTransfer {
  originCountry: string;
  destinationCountry: string;
  packageCategory: PackageCategory;
}

interface PublicTrackingResult {
  trackingNumber: string;
  barcodePayload: string;
  serviceName: string;
  serviceMethod: string;
  status: ShipmentStatus;
  exceptionMessage?: string;
  failedDeliveryReason?: string;
  currentLocation: string;
  currentFacilityCode?: string;
  originFacilityCode: string;
  destinationFacilityCode: string;
  assignedDriverName?: string;
  estimatedDelivery: string;
  origin: { city: string; country: string; countryName: string };
  destination: { city: string; country: string; countryName: string };
  packageSummary: {
    category: string;
    quantity: number;
    actualWeightKg: number;
    chargeableWeightKg: number;
    dimensionsCm: string;
    incoterms: string;
  };
  carrierIntegrationMode: string;
  isDemoShipment?: boolean;
  dataSource?: 'supabase_postgresql' | 'local_demo_store';
  driverGps?: {
    lat: number;
    lng: number;
    accuracyMeters: number;
    recordedAt: string;
    driverName: string;
    privacyNotice: string;
  };
  proofOfDelivery?: {
    signedBy: string;
    deliveredAt: string;
    facilityRef: string;
    signatureDataUrl?: string;
    photoStoragePath?: string;
    photoPreviewUrl?: string;
  };
  events: TrackingEvent[];
  updatedAt: string;
}

interface HeroAndTrackingProps {
  countries: CountryInfo[];
  facilities: FacilityRecord[];
  onQuickQuoteSubmit: (payload: QuickQuoteTransfer) => void;
  onStartShipAction: () => void;
}

const DEMO_TRACKING_SAMPLES = [
  { code: 'LBZ-EUUS-849201', label: 'Frankfurt → New York (Customs)' },
  { code: 'LBZ-USEU-731044', label: 'Boston → Amsterdam (Out for Delivery)' },
  { code: 'LBZ-EUCA-519820', label: 'Paris → Toronto (In Transit)' },
  { code: 'LBZ-GBUS-304912', label: 'London → Chicago (Delivered)' },
];

const EXTENDED_STATUS_STAGE_MAP: Partial<Record<ShipmentStatus, number>> = {
  'Order Created': 0,
  'Payment Confirmed': 0,
  'Pickup Scheduled': 1,
  'Courier Assigned': 1,
  'Pickup Completed': 2,
  'Pickup Failed': 1,
  'Arrived at Origin Facility': 3,
  'Processing at Origin Facility': 4,
  'Export Customs Cleared': 5,
  'Departed Origin Facility': 6,
  'Shipment Delayed': 7,
  'Import Customs Cleared': 9,
  'Customs Hold': 9,
  'Arrived at Destination Facility': 10,
  'Processing at Destination Facility': 10,
  'Shipment Damaged': 13,
  'Shipment Lost': 13,
  'Return to Sender': 13,
  Cancelled: 0,
};

function resolveLifecycleStageIndex(status: ShipmentStatus): number {
  const direct = (SHIPMENT_STATUSES as readonly string[]).indexOf(status);
  if (direct >= 0) return direct;
  return EXTENDED_STATUS_STAGE_MAP[status] ?? 0;
}

export function HeroAndTracking({
  countries,
  facilities,
  onQuickQuoteSubmit,
  onStartShipAction,
}: HeroAndTrackingProps) {
  const [heroTab, setHeroTab] = useState<'track' | 'ship' | 'quote'>('track');
  const [originCountry, setOriginCountry] = useState('DE');
  const [destinationCountry, setDestinationCountry] = useState('US');
  const [packageCategory, setPackageCategory] = useState<PackageCategory>('E-commerce Retail Goods');
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  const [trackingInput, setTrackingInput] = useState('LBZ-USEU-731044');
  const [trackingResult, setTrackingResult] = useState<PublicTrackingResult | null>(null);
  const [trackingLoading, setTrackingLoading] = useState(false);
  const [trackingError, setTrackingError] = useState<string | null>(null);

  const [facilityFilter, setFacilityFilter] = useState<string>('All');

  const runTrackingLookup = async (codeOverride?: string) => {
    const code = (codeOverride ?? trackingInput).trim().toUpperCase();
    if (!code) {
      setTrackingError('Please enter a tracking number.');
      return;
    }
    setTrackingInput(code);
    setTrackingLoading(true);
    setTrackingError(null);
    try {
      const data = await apiRequest<PublicTrackingResult>(`/api/track/${encodeURIComponent(code)}`);
      setTrackingResult(data);
      const trackEl = document.getElementById('track');
      if (trackEl) trackEl.scrollIntoView({ behavior: 'smooth' });
    } catch (err: unknown) {
      setTrackingResult(null);
      setTrackingError(err instanceof Error ? err.message : 'Unable to locate parcel.');
    } finally {
      setTrackingLoading(false);
    }
  };

  const currentStageIndex = trackingResult ? resolveLifecycleStageIndex(trackingResult.status) : -1;
  const publicTimelineEvents = trackingResult
    ? [...trackingResult.events]
        .filter((ev) => ev.publicVisible !== false)
        .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    : [];
  const latestPublicEvent = publicTimelineEvents[0];

  const visibleFacilities =
    facilityFilter === 'All' ? facilities : facilities.filter((f) => f.type === facilityFilter);

  return (
    <>
      {/* HERO SECTION: 3 CORE COURIER ACTIONS */}
      <section className="relative bg-[#0B1F3A] text-white overflow-hidden">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            {/* Left: Headline + 3-Action Courier Command Module */}
            <div className="lg:col-span-7 flex flex-col justify-between space-y-6">
              <div className="space-y-4">
                <p className="text-xs font-medium tracking-wider text-slate-300 uppercase">
                  NINECARGO International Courier · Europe ↔ United States & Canada · ninecargo.com
                </p>
                <h1
                  className="font-display font-bold tracking-tight text-white leading-[1.08] max-w-2xl"
                  style={{ fontSize: 'clamp(2.25rem, 4vw, 3.35rem)', textWrap: 'balance' }}
                >
                  Delivering Beyond Borders.
                </h1>
                <p className="text-base text-slate-200 leading-relaxed max-w-xl">
                  Independent international courier network operating across Europe, the United States, and Canada — with proprietary collection, hub sorting, customs clearance, barcode telemetry, and final-mile delivery.
                </p>
              </div>

              {/* 3-Action Courier Command Box */}
              <div className="bg-white text-slate-900 rounded-lg border border-slate-200 shadow-sm overflow-hidden">
                <div className="grid grid-cols-3 border-b border-slate-200 bg-slate-50 text-xs sm:text-sm font-semibold">
                  <button
                    type="button"
                    onClick={() => setHeroTab('track')}
                    className={`py-3.5 px-3 flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                      heroTab === 'track'
                        ? 'bg-white text-[#0B1F3A] border-b-2 border-[#EA580C]'
                        : 'text-slate-600 hover:text-[#0B1F3A]'
                    }`}
                  >
                    <Search className="w-4 h-4 text-[#EA580C] shrink-0" />
                    <span className="whitespace-nowrap">Track a Package</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setHeroTab('ship')}
                    className={`py-3.5 px-3 flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                      heroTab === 'ship'
                        ? 'bg-white text-[#0B1F3A] border-b-2 border-[#EA580C]'
                        : 'text-slate-600 hover:text-[#0B1F3A]'
                    }`}
                  >
                    <Send className="w-4 h-4 text-[#EA580C] shrink-0" />
                    <span className="whitespace-nowrap">Ship a Package</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setHeroTab('quote')}
                    className={`py-3.5 px-3 flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                      heroTab === 'quote'
                        ? 'bg-white text-[#0B1F3A] border-b-2 border-[#EA580C]'
                        : 'text-slate-600 hover:text-[#0B1F3A]'
                    }`}
                  >
                    <Calculator className="w-4 h-4 text-[#EA580C] shrink-0" />
                    <span className="whitespace-nowrap">Calculate Rates</span>
                  </button>
                </div>

                {/* Action 1: Prominent Tracking Bar */}
                {heroTab === 'track' && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      runTrackingLookup();
                    }}
                    className="p-5 sm:p-6 space-y-4"
                  >
                    <div className="flex flex-col sm:flex-row gap-2.5">
                      <div className="relative flex-1">
                        <QrCode className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={trackingInput}
                          onChange={(e) => setTrackingInput(e.target.value)}
                          placeholder="Enter your tracking number (e.g. LBZ-USEU-731044)"
                          aria-label="Track a package by tracking number"
                          className="w-full h-12 pl-10 pr-4 text-sm font-mono bg-slate-50 border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={trackingLoading}
                        className="h-12 px-6 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                      >
                        {trackingLoading ? 'Tracking...' : 'Track'}
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-slate-500 font-medium">Sample tracking numbers:</span>
                      {DEMO_TRACKING_SAMPLES.map((s) => (
                        <button
                          key={s.code}
                          type="button"
                          onClick={() => runTrackingLookup(s.code)}
                          className="px-2.5 py-1 rounded border border-slate-200 bg-slate-50 hover:border-[#0B1F3A] font-mono text-[#0B1F3A] cursor-pointer"
                        >
                          {s.code}
                        </button>
                      ))}
                    </div>
                  </form>
                )}

                {/* Action 2: Ship a Package */}
                {heroTab === 'ship' && (
                  <div className="p-5 sm:p-6 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="space-y-1">
                        <h2 className="text-base font-display font-bold text-[#0B1F3A]">
                          Create Label, Schedule Courier Collection & Clear Customs
                        </h2>
                        <p className="text-xs text-slate-600">
                          Generate a machine-readable barcode & QR label, schedule doorstep pickup, and download Commercial Invoice & CN23 PDFs.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={onStartShipAction}
                        className="inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <span>Create Shipment</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}

                {/* Action 3: Calculate Shipping Rates */}
                {heroTab === 'quote' && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      onQuickQuoteSubmit({ originCountry, destinationCountry, packageCategory });
                    }}
                    className="p-5 sm:p-6 space-y-4"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label htmlFor="hero-origin" className="block text-xs font-medium text-slate-600 mb-1">
                          Origin Country
                        </label>
                        <select
                          id="hero-origin"
                          value={originCountry}
                          onChange={(e) => setOriginCountry(e.target.value)}
                          className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-300 rounded-md text-slate-900"
                        >
                          {countries.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.name} ({c.code})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="hero-dest" className="block text-xs font-medium text-slate-600 mb-1">
                          Destination Country
                        </label>
                        <select
                          id="hero-dest"
                          value={destinationCountry}
                          onChange={(e) => setDestinationCountry(e.target.value)}
                          className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-300 rounded-md text-slate-900"
                        >
                          {countries.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.name} ({c.code})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="hero-pkg" className="block text-xs font-medium text-slate-600 mb-1">
                          Package Category
                        </label>
                        <select
                          id="hero-pkg"
                          value={packageCategory}
                          onChange={(e) => setPackageCategory(e.target.value as PackageCategory)}
                          className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-300 rounded-md text-slate-900"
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
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs text-slate-500">
                        Compares Express Air, Standard Courier, Air & Sea options.
                      </span>
                      <button
                        type="submit"
                        className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <span>Calculate Rates</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>

            {/* Right Visual 16:9 */}
            <div className="lg:col-span-5 flex">
              <div className="relative w-full min-h-[280px] lg:h-full rounded-lg overflow-hidden border border-white/15 bg-[#102A43]">
                {!heroImgFailed ? (
                  <img
                    src="/src/assets/images/hero_transatlantic_cargo_1795644432789.jpg"
                    alt="International courier cargo aircraft loading parcels at European hub"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center bg-gradient-to-br from-[#0B1F3A] to-[#1E3A5F]">
                    <Package className="w-12 h-12 text-slate-300 mb-3" />
                    <p className="text-sm font-medium text-slate-200">NINECARGO Global Courier Network</p>
                  </div>
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-[#0B1F3A]/85 via-[#0B1F3A]/20 to-transparent" />
                <div className="absolute bottom-4 left-4 right-4">
                  <p className="text-xs text-slate-200 font-medium">Primary Sorting Hubs</p>
                  <p className="text-sm font-semibold text-white">
                    FRA-HUB-01 · AMS-IDC-01 · LHR-CUST-01 · JFK-IDC-02 · YYZ-HUB-01
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* 4-Column Network Strip */}
          <div className="mt-10 pt-7 border-t border-white/15 grid grid-cols-2 lg:grid-cols-4 gap-6">
            <div>
              <p className="text-2xl font-display font-bold tabular-nums text-white">15 Stages</p>
              <p className="text-xs text-slate-300 mt-1">Booking → Collection → Hub Sort → Customs → Final Mile</p>
            </div>
            <div>
              <p className="text-2xl font-display font-bold tabular-nums text-white">{facilities.length} Facilities</p>
              <p className="text-xs text-slate-300 mt-1">Coded Hubs, Depots, Customs & Collection Centres</p>
            </div>
            <div>
              <p className="text-2xl font-display font-bold tabular-nums text-white">QR & Barcode</p>
              <p className="text-xs text-slate-300 mt-1">Machine-Readable Waybill & Staff Scan Audit</p>
            </div>
            <div>
              <p className="text-2xl font-display font-bold tabular-nums text-white">EU ↔ US / CA</p>
              <p className="text-xs text-slate-300 mt-1">Priority Transatlantic Parcel & Freight Corridors</p>
            </div>
          </div>
        </div>
      </section>

      {/* LIVE TRACKING & BARCODE INSPECTION SECTION */}
      <section id="track" className="bg-slate-50 border-b border-slate-200 py-14 lg:py-16">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div className="space-y-2 max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8]">
                Parcel Visibility & Barcode Telemetry
              </p>
              <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-[#0B1F3A]">
                Track a Package Through Every Courier Checkpoint
              </h2>
              <p className="text-sm sm:text-base text-slate-600">
                View facility scan codes, customs clearance progress, driver assignments, and scannable barcode details.
              </p>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                runTrackingLookup();
              }}
              className="w-full lg:w-auto lg:min-w-[460px] flex flex-col sm:flex-row gap-2"
            >
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={trackingInput}
                  onChange={(e) => setTrackingInput(e.target.value)}
                  placeholder="Enter your tracking number."
                  aria-label="Enter your tracking number"
                  className="w-full h-11 pl-10 pr-4 text-sm font-mono bg-white border border-slate-300 rounded-md text-slate-900"
                />
              </div>
              <button
                type="submit"
                disabled={trackingLoading}
                className="h-11 px-6 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                {trackingLoading ? 'Searching...' : 'Track Package'}
              </button>
            </form>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500 font-medium mr-1">Demo parcels:</span>
            {DEMO_TRACKING_SAMPLES.map((sample) => (
              <button
                key={sample.code}
                type="button"
                onClick={() => runTrackingLookup(sample.code)}
                className={`px-3 py-1.5 rounded-md border text-left transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  trackingResult?.trackingNumber === sample.code
                    ? 'bg-[#0B1F3A] text-white border-[#0B1F3A]'
                    : 'bg-white text-slate-700 border-slate-200 hover:border-slate-400'
                }`}
              >
                <span className="font-mono font-medium">{sample.code}</span>
                <span className="mx-1.5 opacity-50">·</span>
                <span>{sample.label}</span>
              </button>
            ))}
          </div>

          {trackingError && (
            <div className="p-4 bg-red-50 border border-red-200 rounded-md text-sm text-red-800 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{trackingError}</span>
            </div>
          )}

          {trackingResult && (
            <div className="bg-white border border-slate-200 rounded-lg p-6 lg:p-8 space-y-8">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pb-6 border-b border-slate-200 items-center">
                <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-3 gap-6">
                  <div>
                    <p className="text-xs text-slate-500">Tracking Number</p>
                    <p className="text-lg font-mono font-semibold text-[#0B1F3A] tabular-nums mt-0.5">
                      {trackingResult.trackingNumber}
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      {trackingResult.serviceName}
                    </p>
                    <p className="text-xs font-mono text-slate-600 mt-0.5">
                      Route: {trackingResult.originFacilityCode} → {trackingResult.destinationFacilityCode}
                    </p>
                  </div>

                  <div>
                    <p className="text-xs text-slate-500">Current Status</p>
                    <div className="flex items-center gap-2 mt-1">
                      {trackingResult.status === 'Delivered' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <Truck className="w-4 h-4 text-[#EA580C] shrink-0" />
                      )}
                      <span className="text-base font-semibold text-slate-900">
                        {trackingResult.status}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1 flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>{trackingResult.currentLocation}</span>
                    </p>
                    {trackingResult.assignedDriverName && (
                      <p className="text-xs text-[#1D4ED8] font-medium mt-1">
                        Driver: {trackingResult.assignedDriverName}
                      </p>
                    )}
                  </div>

                  <div>
                    <p className="text-xs text-slate-500">Parcel & Delivery</p>
                    <p className="text-sm font-semibold text-slate-900 mt-1">
                      {trackingResult.origin.city}, {trackingResult.origin.country} →{' '}
                      {trackingResult.destination.city}, {trackingResult.destination.country}
                    </p>
                    <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
                      {trackingResult.packageSummary.actualWeightKg} kg · {trackingResult.packageSummary.dimensionsCm} cm
                    </p>
                    <p className="text-xs text-slate-700 mt-1 flex items-center gap-1 tabular-nums">
                      <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>
                        Est. Arrival:{' '}
                        {new Date(trackingResult.estimatedDelivery).toLocaleString(undefined, {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })}
                      </span>
                    </p>
                  </div>
                </div>

                {/* Machine-readable QR & Barcode Graphic */}
                <div className="lg:col-span-4 flex lg:justify-end">
                  <BarcodeGraphic
                    trackingNumber={trackingResult.trackingNumber}
                    barcodePayload={trackingResult.barcodePayload}
                    compact
                  />
                </div>
              </div>

              {(trackingResult.failedDeliveryReason || trackingResult.exceptionMessage) && (
                <div className="p-4 bg-amber-50 border border-amber-200 rounded-md flex items-start gap-3 text-sm text-amber-900">
                  <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">
                      {trackingResult.failedDeliveryReason
                        ? `Delivery Attempt Update: ${trackingResult.failedDeliveryReason}`
                        : 'Delivery / Customs Exception'}
                    </p>
                    {trackingResult.exceptionMessage && (
                      <p className="mt-0.5">{trackingResult.exceptionMessage}</p>
                    )}
                  </div>
                </div>
              )}

              {/* Latest Public Tracking Update + Record Summary */}
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-600">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-semibold text-[#0B1F3A]">
                      {trackingResult.isDemoShipment ? 'Sample Tracking Record' : 'NINECARGO Tracked Parcel'}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="font-mono text-[#0B1F3A]">
                      {trackingResult.carrierIntegrationMode || 'NINECARGO Courier Network'}
                    </span>
                  </div>
                  {latestPublicEvent?.notes && (
                    <p className="text-slate-700">
                      <span className="font-semibold text-[#0B1F3A]">Latest Note:</span> {latestPublicEvent.notes}
                    </p>
                  )}
                </div>
                <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                  Last Updated:{' '}
                  {new Date(trackingResult.updatedAt).toLocaleString(undefined, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </div>
              </div>

              {trackingResult.driverGps && (
                <div className="p-4 bg-blue-50/70 border border-blue-200 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-800">
                  <div className="space-y-1">
                    <div className="font-semibold text-[#0B1F3A] flex items-center gap-1.5">
                      <MapPin className="w-4 h-4 text-[#1D4ED8]" />
                      <span>Authorized Driver GPS Check-In ({trackingResult.driverGps.driverName})</span>
                    </div>
                    <p className="text-slate-600">{trackingResult.driverGps.privacyNotice}</p>
                  </div>
                  <div className="font-mono text-right shrink-0">
                    <div className="font-semibold text-[#0B1F3A]">
                      {trackingResult.driverGps.lat.toFixed(2)}°, {trackingResult.driverGps.lng.toFixed(2)}°
                    </div>
                    <div className="text-[11px] text-slate-500">
                      ±{Math.round(trackingResult.driverGps.accuracyMeters)}m ·{' '}
                      {new Date(trackingResult.driverGps.recordedAt).toLocaleTimeString()}
                    </div>
                  </div>
                </div>
              )}

              {trackingResult.proofOfDelivery && (
                <div className="p-4 bg-emerald-50/70 border border-emerald-200 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs">
                  <div className="space-y-1">
                    <div className="font-semibold text-emerald-900 flex items-center gap-1.5 text-sm">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      <span>Proof of Delivery Verified</span>
                    </div>
                    <div className="text-slate-700">
                      Signed by: <strong>{trackingResult.proofOfDelivery.signedBy}</strong> · Ref:{' '}
                      <span className="font-mono">{trackingResult.proofOfDelivery.facilityRef}</span>
                    </div>
                    <div className="text-slate-500 font-mono">
                      Delivered at {new Date(trackingResult.proofOfDelivery.deliveredAt).toLocaleString()}
                    </div>
                    {trackingResult.proofOfDelivery.photoStoragePath && (
                      <div className="text-[11px] font-mono text-slate-600">
                        POD Photo Stored: {trackingResult.proofOfDelivery.photoStoragePath}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    {trackingResult.proofOfDelivery.photoPreviewUrl &&
                      /^data:image\/(png|jpeg|webp);base64,/.test(
                        trackingResult.proofOfDelivery.photoPreviewUrl
                      ) && (
                        <div className="bg-white border border-emerald-200 rounded p-2">
                          <div className="text-[10px] text-slate-400 uppercase mb-1">POD Photo</div>
                          <img
                            src={trackingResult.proofOfDelivery.photoPreviewUrl}
                            alt="Proof of delivery parcel photo"
                            className="h-14 w-24 object-cover rounded-xs"
                          />
                        </div>
                      )}
                    {trackingResult.proofOfDelivery.signatureDataUrl &&
                      trackingResult.proofOfDelivery.signatureDataUrl.startsWith('data:image/png;base64,') && (
                        <div className="bg-white border border-emerald-200 rounded p-2">
                          <div className="text-[10px] text-slate-400 uppercase mb-1">Recipient Signature</div>
                          <img
                            src={trackingResult.proofOfDelivery.signatureDataUrl}
                            alt="Recipient delivery signature"
                            className="h-14 w-36 object-contain"
                          />
                        </div>
                      )}
                  </div>
                </div>
              )}

              {/* 15-Stage NINECARGO Tracking Lifecycle */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>15-Stage NINECARGO Tracking Lifecycle</span>
                  <div className="flex flex-wrap items-center gap-4 tabular-nums">
                    <span className="inline-flex items-center gap-1.5 text-slate-700">
                      <span className="w-2 h-2 rounded-xs bg-slate-300 inline-block" /> Completed
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[#0B1F3A]">
                      <span className="w-2 h-2 rounded-xs bg-[#EA580C] inline-block" /> Current Status
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-slate-400">
                      <span className="w-2 h-2 rounded-xs border border-slate-300 inline-block" /> Upcoming
                    </span>
                    <span className="font-medium text-slate-700">
                      Stage {currentStageIndex + 1} of {SHIPMENT_STATUSES.length}
                    </span>
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
                  {SHIPMENT_STATUSES.map((stage, idx) => {
                    const isCurrent = idx === currentStageIndex;
                    const completed = idx < currentStageIndex || (trackingResult.status === 'Delivered' && idx === currentStageIndex);
                    const stateLabel = isCurrent ? 'Current' : completed ? 'Completed' : 'Upcoming';
                    return (
                      <div
                        key={stage}
                        className={`p-2.5 rounded-md border text-xs ${
                          isCurrent
                            ? 'bg-[#0B1F3A] text-white border-[#0B1F3A]'
                            : completed
                              ? 'bg-slate-100 text-slate-900 border-slate-300'
                              : 'bg-white text-slate-400 border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 font-mono text-[10px] tabular-nums">
                          <span className="opacity-75">{String(idx + 1).padStart(2, '0')}</span>
                          <span
                            className={
                              isCurrent
                                ? 'text-[#FB923C] font-semibold uppercase'
                                : completed
                                  ? 'text-emerald-700 font-semibold uppercase'
                                  : 'text-slate-400 uppercase'
                            }
                          >
                            {stateLabel}
                          </span>
                        </div>
                        <div className="font-medium mt-0.5 leading-snug">{stage}</div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Newest-First Public Tracking Timeline */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-display font-semibold text-[#0B1F3A]">
                    Chronological Tracking Timeline
                  </h3>
                  <span className="text-xs text-slate-500">Newest updates first</span>
                </div>
                <div className="overflow-x-auto border border-slate-200 rounded-md">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="py-2.5 px-4 font-semibold">Date & Time</th>
                        <th className="py-2.5 px-4 font-semibold">Status</th>
                        <th className="py-2.5 px-4 font-semibold">Location</th>
                        <th className="py-2.5 px-4 font-semibold">Public Update Note</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {publicTimelineEvents.map((ev) => (
                        <tr key={ev.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                            {new Date(ev.timestamp).toLocaleString(undefined, {
                              dateStyle: 'medium',
                              timeStyle: 'short',
                            })}
                          </td>
                          <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">
                            {ev.status}
                          </td>
                          <td className="py-2.5 px-4 text-xs text-slate-700">
                            <div>{ev.location}</div>
                            {ev.facilityCode && (
                              <div className="font-mono text-[11px] text-[#1D4ED8]">{ev.facilityCode}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-xs text-slate-600">{ev.notes}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {!trackingResult && !trackingError && (
            <div className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <p className="text-sm text-slate-600">
                Select any sample parcel above or enter a tracking reference to inspect barcode routing, facility scans, and 15-stage progress.
              </p>
              <button
                type="button"
                onClick={() => runTrackingLookup('LBZ-USEU-731044')}
                className="px-4 py-2 text-sm font-medium text-[#0B1F3A] bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                Inspect Live Demo Parcel
              </button>
            </div>
          )}
        </div>
      </section>

      {/* FACILITY NETWORK DIRECTORY */}
      <section id="facilities" className="bg-white border-b border-slate-200 py-14 lg:py-16">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8]">
                Physical Courier Infrastructure
              </p>
              <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-[#0B1F3A]">
                Collection Centres, Sorting Hubs & Delivery Depots
              </h2>
              <p className="text-sm text-slate-600">
                Every parcel moves through coded facilities with timestamped barcode scans from drop-off to final-mile delivery.
              </p>
            </div>

            <div className="flex flex-wrap gap-1 p-1 bg-slate-100 rounded-lg text-xs">
              {[
                'All',
                'Collection Centre',
                'Origin Sorting Hub',
                'International Transit Hub',
                'Customs Facility',
                'Destination Sorting Hub',
                'Local Delivery Depot',
              ].map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setFacilityFilter(t)}
                  className={`px-2.5 py-1.5 rounded font-medium cursor-pointer whitespace-nowrap ${
                    facilityFilter === t ? 'bg-white text-[#0B1F3A] shadow-xs' : 'text-slate-600'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {visibleFacilities.map((fac) => (
              <div key={fac.id} className="p-5 border border-slate-200 rounded-lg bg-slate-50/40 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono font-bold text-[#EA580C]">{fac.code}</span>
                  <span className="text-slate-500">{fac.type}</span>
                </div>
                <h3 className="text-base font-display font-bold text-[#0B1F3A]">{fac.name}</h3>
                <p className="text-xs text-slate-600">{fac.address}</p>
                <div className="pt-2 border-t border-slate-200/70 flex items-center justify-between text-xs text-slate-500">
                  <span>{fac.city}, {fac.country}</span>
                  <span className="font-mono">{fac.operatingHours}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
