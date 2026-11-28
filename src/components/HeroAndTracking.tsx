import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  Check,
  CheckCircle2,
  Clock,
  Copy,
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
  initialTrackingCode?: string;
  onQuickQuoteSubmit: (payload: QuickQuoteTransfer) => void;
  onStartShipAction: () => void;
}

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
  initialTrackingCode,
  onQuickQuoteSubmit,
  onStartShipAction,
}: HeroAndTrackingProps) {
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  const [trackingInput, setTrackingInput] = useState(initialTrackingCode || '');
  const [trackingResult, setTrackingResult] = useState<PublicTrackingResult | null>(null);
  const [trackingLoading, setTrackingLoading] = useState(false);
  const [trackingError, setTrackingError] = useState<string | null>(null);
  const [copiedTracking, setCopiedTracking] = useState(false);

  const [facilityFilter, setFacilityFilter] = useState<string>('All');

  const runTrackingLookup = async (codeOverride?: string, scroll = true) => {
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
      if (scroll) {
        const trackEl = document.getElementById('track');
        if (trackEl) trackEl.scrollIntoView({ behavior: 'smooth' });
      }
    } catch (err: unknown) {
      setTrackingResult(null);
      setTrackingError(err instanceof Error ? err.message : 'Unable to locate shipment for this tracking number.');
    } finally {
      setTrackingLoading(false);
    }
  };

  useEffect(() => {
    if (initialTrackingCode && initialTrackingCode.trim()) {
      runTrackingLookup(initialTrackingCode, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTrackingCode]);

  const handleCopyTracking = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedTracking(true);
      setTimeout(() => setCopiedTracking(false), 2000);
    } catch {
      // Clipboard API unavailable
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

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <>
      {/* HERO SECTION */}
      <section className="relative bg-[#0B1F3A] text-white overflow-hidden">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            {/* Left: Clear Explanation & High-Contrast Actions */}
            <div className="lg:col-span-7 flex flex-col justify-between space-y-6">
              <div className="space-y-4">
                <p className="text-xs font-medium text-slate-300">
                  NINECARGO International Courier · Europe ↔ United States & Canada
                </p>
                <h1
                  className="font-display font-bold tracking-tight text-white leading-[1.08] max-w-2xl"
                  style={{ fontSize: 'clamp(2.25rem, 4vw, 3.35rem)', textWrap: 'balance' }}
                >
                  Ship Worldwide. Track Every Step.
                </h1>
                <p className="text-base text-slate-200 leading-relaxed max-w-xl">
                  NINECARGO handles international parcel pickup, customs clearance, air and ocean linehaul, and door-to-door delivery between Europe, the United States, and Canada.
                </p>
              </div>

              {/* Primary CTA Buttons */}
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={onStartShipAction}
                  className="inline-flex items-center justify-center gap-2 px-6 py-3.5 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Send className="w-4 h-4 shrink-0" />
                  <span>SEND A SHIPMENT</span>
                </button>
                <button
                  type="button"
                  onClick={() => scrollToSection('track')}
                  className="inline-flex items-center justify-center gap-2 px-5 py-3.5 text-sm font-bold text-[#0B1F3A] bg-white hover:bg-slate-100 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Search className="w-4 h-4 shrink-0" />
                  <span>TRACK YOUR SHIPMENT</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onQuickQuoteSubmit({
                      originCountry: countries[0]?.code || 'DE',
                      destinationCountry: 'US',
                      packageCategory: 'E-commerce Retail Goods',
                    });
                  }}
                  className="inline-flex items-center justify-center gap-2 px-5 py-3.5 text-sm font-bold text-white border border-white/35 hover:bg-white/10 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Calculator className="w-4 h-4 shrink-0" />
                  <span>GET A QUOTE</span>
                </button>
              </div>

              {/* Direct Quick Tracking Form */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  runTrackingLookup();
                }}
                className="bg-white text-slate-900 rounded-lg border border-slate-200 p-4 sm:p-5 space-y-2.5"
              >
                <label htmlFor="hero-track-input" className="block text-xs font-semibold text-[#0B1F3A]">
                  Quick Shipment Lookup
                </label>
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <div className="relative flex-1">
                    <QrCode className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="hero-track-input"
                      type="text"
                      value={trackingInput}
                      onChange={(e) => setTrackingInput(e.target.value)}
                      placeholder="Enter tracking number (e.g. LBZ-...)"
                      className="w-full h-12 pl-10 pr-4 text-sm font-mono bg-slate-50 border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={trackingLoading}
                    className="h-12 px-6 inline-flex items-center justify-center gap-2 text-sm font-bold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                  >
                    <span>{trackingLoading ? 'Searching...' : 'Track Shipment'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </form>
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
                    Frankfurt · Amsterdam · London · New York · Toronto
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* How Sending & Tracking Works (3 Clear Steps) */}
          <div className="mt-10 pt-7 border-t border-white/15 grid grid-cols-1 md:grid-cols-3 gap-6">
            <div>
              <p className="text-xs font-mono text-[#FB923C] font-semibold">01. Quote & Book</p>
              <p className="text-sm font-semibold text-white mt-1">Compare services and get a tracking ID</p>
              <p className="text-xs text-slate-300 mt-1">
                Enter package weight and destination to receive transparent rates and generate your barcode waybill.
              </p>
            </div>
            <div>
              <p className="text-xs font-mono text-[#FB923C] font-semibold">02. Pickup & Customs</p>
              <p className="text-sm font-semibold text-white mt-1">Door collection and customs clearance</p>
              <p className="text-xs text-slate-300 mt-1">
                Schedule a courier pickup or drop off at a NINECARGO hub with Commercial Invoice and CN23 documents ready.
              </p>
            </div>
            <div>
              <p className="text-xs font-mono text-[#FB923C] font-semibold">03. Live Tracking</p>
              <p className="text-sm font-semibold text-white mt-1">15 checkpoints through delivery</p>
              <p className="text-xs text-slate-300 mt-1">
                Track every facility scan, customs release, and final-mile delivery confirmation in real time.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* LIVE TRACKING SECTION */}
      <section id="track" className="bg-slate-50 border-b border-slate-200 py-14 lg:py-16">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div className="space-y-2 max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8]">
                Shipment Tracking
              </p>
              <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-[#0B1F3A]">
                Track Your Shipment
              </h2>
              <p className="text-sm sm:text-base text-slate-600">
                Enter your NINECARGO tracking number to check current location, transit milestones, customs updates, and proof of delivery.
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
                  placeholder="Enter tracking number (e.g. LBZ-...)"
                  aria-label="Enter tracking number"
                  className="w-full h-11 pl-10 pr-4 text-sm font-mono bg-white border border-slate-300 rounded-md text-slate-900"
                />
              </div>
              <button
                type="submit"
                disabled={trackingLoading}
                className="h-11 px-6 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                {trackingLoading ? 'Searching...' : 'Track Shipment'}
              </button>
            </form>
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
                    <div className="flex items-center gap-2 mt-0.5">
                      <p className="text-lg font-mono font-semibold text-[#0B1F3A] tabular-nums">
                        {trackingResult.trackingNumber}
                      </p>
                      <button
                        type="button"
                        onClick={() => handleCopyTracking(trackingResult.trackingNumber)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-600 border border-slate-200 rounded hover:bg-slate-50 cursor-pointer"
                        title="Copy tracking number"
                      >
                        {copiedTracking ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedTracking ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">{trackingResult.serviceName}</p>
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
                    <p className="text-xs text-slate-500">Route & Delivery</p>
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

                {/* Barcode Graphic */}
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

              {/* Latest Public Tracking Update */}
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-600">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-semibold text-[#0B1F3A]">NINECARGO Tracked Shipment</span>
                    <span className="text-slate-300">·</span>
                    <span className="font-mono text-[#0B1F3A]">
                      {trackingResult.carrierIntegrationMode || 'NINECARGO Courier Network'}
                    </span>
                  </div>
                  {latestPublicEvent?.notes && (
                    <p className="text-slate-700">
                      <span className="font-semibold text-[#0B1F3A]">Latest Update:</span> {latestPublicEvent.notes}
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
                      <span>Driver Location Check-In ({trackingResult.driverGps.driverName})</span>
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

              {/* 15-Stage Tracking Progress */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>15-Stage Courier Progress</span>
                  <span className="font-medium text-slate-700 tabular-nums">
                    Stage {currentStageIndex + 1} of {SHIPMENT_STATUSES.length}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
                  {SHIPMENT_STATUSES.map((stage, idx) => {
                    const isCurrent = idx === currentStageIndex;
                    const completed =
                      idx < currentStageIndex || (trackingResult.status === 'Delivered' && idx === currentStageIndex);
                    const stateLabel = isCurrent ? 'Current' : completed ? 'Done' : 'Upcoming';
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

              {/* Tracking History */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-display font-semibold text-[#0B1F3A]">
                    Tracking History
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
                        <th className="py-2.5 px-4 font-semibold">Update</th>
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
                Enter a NINECARGO tracking number above to view shipment status, current hub location, and delivery updates.
              </p>
              <button
                type="button"
                onClick={onStartShipAction}
                className="px-4 py-2.5 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                Create New Shipment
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
                Drop-Off & Sorting Locations
              </p>
              <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-[#0B1F3A]">
                NINECARGO Hubs & Collection Centres
              </h2>
              <p className="text-sm text-slate-600">
                Drop off parcels or route shipments through our international sorting hubs and local delivery depots.
              </p>
            </div>

            <div className="flex flex-wrap gap-1 p-1 bg-slate-100 rounded-lg text-xs">
              {[
                'All',
                'Collection Centre',
                'Origin Sorting Hub',
                'Customs Facility',
                'Local Delivery Depot',
              ].map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setFacilityFilter(t)}
                  className={`px-3 py-1.5 rounded font-medium cursor-pointer whitespace-nowrap shrink-0 ${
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
