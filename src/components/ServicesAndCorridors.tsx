import { useState } from 'react';
import { ArrowRight, ChevronDown, ChevronUp, ShieldCheck } from 'lucide-react';
import type { CountryInfo } from '../types/logistics.ts';
import { apiRequest } from '../lib/api.ts';
import { BrandLogo } from './BrandLogo.tsx';

interface ServicesAndCorridorsProps {
  countries: CountryInfo[];
  onSelectCorridor: (originCode: string, destCode: string) => void;
  onOpenBusinessRegister: () => void;
  onStartShipAction: () => void;
  onOpenLegalModal: (doc: 'privacy' | 'terms') => void;
}

const CORE_SERVICES = [
  {
    num: '01',
    title: 'International Express Air',
    transit: '1–3 business days',
    detail: 'Priority door-to-door air delivery across Europe, the United States, and Canada with customs pre-filing.',
  },
  {
    num: '02',
    title: 'Standard International Parcel',
    transit: '4–6 business days',
    detail: 'Cost-effective cross-border parcel shipping with full 15-stage barcode tracking and proof of delivery.',
  },
  {
    num: '03',
    title: 'Consolidated Air Freight',
    transit: '3–5 business days',
    detail: 'Scheduled air cargo departures from Frankfurt, Amsterdam, London, New York JFK, and Toronto.',
  },
  {
    num: '04',
    title: 'Ocean Container Freight',
    transit: '14–22 days',
    detail: 'Weekly LCL and FCL container sailings between European ports and North American East Coast terminals.',
  },
  {
    num: '05',
    title: 'Customs Clearance & Documentation',
    transit: 'Included',
    detail: 'Automated Commercial Invoices, Packing Lists, CN23 declarations, and HS code compliance screening.',
  },
];

const FAQS = [
  {
    q: 'How is shipping weight calculated?',
    a: 'We calculate both actual scale weight and dimensional weight ((Length × Width × Height in cm) ÷ 5,000 for air parcels). Your quote uses whichever value is higher.',
  },
  {
    q: 'What documents are created when I book a shipment?',
    a: 'Every booking automatically creates a printable barcode Shipping Label, Commercial Invoice, Packing List, CN23 Customs Declaration, and Waybill.',
  },
  {
    q: 'How do I schedule a courier pickup or drop off a package?',
    a: 'When creating a shipment, choose Courier Pickup with your preferred date and window, or choose Drop-off at any NINECARGO hub or collection centre.',
  },
  {
    q: 'Can businesses ship multiple orders at once?',
    a: 'Yes. Business accounts support bulk CSV shipment creation, saved recipient address books, consolidated billing, and negotiated commercial rates.',
  },
];

const REGION_FILTERS = ['All Regions', 'Europe', 'North America'] as const;

export function ServicesAndCorridors({
  countries,
  onSelectCorridor,
  onOpenBusinessRegister,
  onStartShipAction,
  onOpenLegalModal,
}: ServicesAndCorridorsProps) {
  const [regionFilter, setRegionFilter] = useState<(typeof REGION_FILTERS)[number]>('All Regions');
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [contactForm, setContactForm] = useState({ name: '', email: '', company: '', message: '' });
  const [contactStatus, setContactStatus] = useState<string | null>(null);
  const [contactError, setContactError] = useState<string | null>(null);

  const visibleCountries =
    regionFilter === 'All Regions'
      ? countries
      : countries.filter((c) => c.region === regionFilter);

  const handleContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setContactStatus(null);
    setContactError(null);
    try {
      const res = await apiRequest<{ reference: string }>('/api/contact', {
        method: 'POST',
        body: JSON.stringify(contactForm),
      });
      setContactStatus(`Inquiry received (${res.reference}). Our trade desk responds within 1 business day.`);
      setContactForm({ name: '', email: '', company: '', message: '' });
    } catch (err: unknown) {
      setContactError(err instanceof Error ? err.message : 'Unable to submit inquiry.');
    }
  };

  const scrollToTrack = () => {
    const el = document.getElementById('track');
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  const scrollToCalculator = () => {
    const el = document.getElementById('calculator');
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <>
      {/* SHIPPING SERVICES */}
      <section id="services" className="bg-slate-50 py-14 lg:py-16 border-b border-slate-200">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="max-w-2xl space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8]">
                Shipping Services
              </p>
              <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-[#0B1F3A]">
                Air Express, Freight & Customs Services
              </h2>
              <p className="text-sm sm:text-base text-slate-600">
                Choose express parcel delivery, consolidated air cargo, or ocean container freight with transparent pricing.
              </p>
            </div>
            <button
              type="button"
              onClick={onStartShipAction}
              className="inline-flex items-center gap-2 px-5 py-3 text-sm font-bold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>SEND A SHIPMENT</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <article className="bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
              <div className="aspect-[4/3] bg-slate-200 overflow-hidden">
                <img
                  src="/src/assets/images/service_air_cargo_hub_1795644433967.jpg"
                  alt="European air parcel sorting facility"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="p-6 space-y-3 flex-1 flex flex-col justify-between">
                <div>
                  <h3 className="text-lg font-display font-bold text-[#0B1F3A]">
                    Express & Standard Air
                  </h3>
                  <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                    Daily transatlantic air departures from Europe to the United States and Canada with door pickup and signature delivery.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectCorridor('DE', 'US')}
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  <span>Get Express Quote</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </article>

            <article className="bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
              <div className="aspect-[4/3] bg-slate-200 overflow-hidden">
                <img
                  src="/src/assets/images/service_ocean_container_1795644433485.jpg"
                  alt="Ocean container freight vessel"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="p-6 space-y-3 flex-1 flex flex-col justify-between">
                <div>
                  <h3 className="text-lg font-display font-bold text-[#0B1F3A]">
                    Ocean Freight (LCL & FCL)
                  </h3>
                  <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                    Weekly sailings for heavy pallets and commercial containers linking Rotterdam, Antwerp, and North American ports.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectCorridor('NL', 'CA')}
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  <span>Get Ocean Quote</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </article>

            <article className="bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
              <div className="aspect-[4/3] bg-slate-200 overflow-hidden">
                <img
                  src="/src/assets/images/service_customs_port_1795644433936.jpg"
                  alt="Customs clearance and intermodal cargo terminal"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="p-6 space-y-3 flex-1 flex flex-col justify-between">
                <div>
                  <h3 className="text-lg font-display font-bold text-[#0B1F3A]">
                    Customs Clearance & Commercial Cargo
                  </h3>
                  <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                    Automated Commercial Invoices, CN23 declarations, HS tariff screening, and bonded hub distribution.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onOpenBusinessRegister}
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  <span>Open Business Account</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </article>
          </div>

          {/* Service Directory List */}
          <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
            {CORE_SERVICES.map((svc) => (
              <div key={svc.num} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1 max-w-2xl">
                  <h3 className="text-base font-display font-semibold text-[#0B1F3A]">
                    <span className="font-mono text-xs text-[#EA580C] mr-2 tabular-nums">{svc.num}.</span>
                    {svc.title}
                  </h3>
                  <p className="text-sm text-slate-600">{svc.detail}</p>
                </div>
                <span className="text-xs font-mono font-semibold text-[#0B1F3A] whitespace-nowrap shrink-0">
                  {svc.transit}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CORRIDORS & DESTINATIONS */}
      <section className="bg-white py-14 lg:py-16 border-b border-slate-200">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8]">
                International Routes
              </p>
              <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-[#0B1F3A]">
                Supported Countries & Trade Lanes
              </h2>
              <p className="text-sm text-slate-600">
                Select a trade lane or destination below to pre-fill the shipping rate calculator.
              </p>
            </div>

            <div className="flex flex-wrap gap-1 p-1 bg-slate-100 rounded-lg">
              {REGION_FILTERS.map((reg) => (
                <button
                  key={reg}
                  type="button"
                  onClick={() => setRegionFilter(reg)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    regionFilter === reg
                      ? 'bg-white text-[#0B1F3A] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {reg}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { from: 'DE', to: 'US', label: 'Europe → United States', sub: 'FRA / AMS → JFK / EWR' },
              { from: 'NL', to: 'CA', label: 'Europe → Canada', sub: 'RTM / CDG → YYZ / YVR' },
              { from: 'US', to: 'GB', label: 'United States → Europe', sub: 'JFK / ORD → LHR / FRA' },
              { from: 'CA', to: 'FR', label: 'Canada → Europe', sub: 'YYZ / YUL → CDG / BRU' },
            ].map((lane) => (
              <button
                key={lane.label}
                type="button"
                onClick={() => onSelectCorridor(lane.from, lane.to)}
                className="p-4 bg-[#0B1F3A] text-white rounded-lg text-left hover:bg-[#102A43] transition-colors cursor-pointer flex items-center justify-between gap-3"
              >
                <div>
                  <div className="text-sm font-semibold">{lane.label}</div>
                  <div className="text-xs text-slate-300 mt-0.5 font-mono">{lane.sub}</div>
                </div>
                <ArrowRight className="w-4 h-4 text-[#EA580C] shrink-0" />
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {visibleCountries.map((c) => (
              <button
                key={c.code}
                type="button"
                onClick={() => onSelectCorridor(c.code === 'US' ? 'DE' : 'US', c.code)}
                className="p-4 bg-slate-50/50 border border-slate-200 hover:border-[#0B1F3A] rounded-lg text-left transition-colors cursor-pointer flex items-center justify-between gap-2"
              >
                <div>
                  <div className="text-sm font-semibold text-[#0B1F3A]">{c.name}</div>
                  <div className="text-xs text-slate-500 mt-0.5">{c.primaryHub}</div>
                </div>
                <span className="font-mono text-xs font-semibold text-[#1D4ED8]">{c.code}</span>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* FAQ & CONTACT */}
      <section id="contact" className="bg-slate-50 py-14 lg:py-16 border-b border-slate-200">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-10">
          <div className="lg:col-span-6 space-y-6">
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8]">
                Support & Frequently Asked Questions
              </p>
              <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-[#0B1F3A]">
                How NINECARGO Works
              </h2>
              <p className="text-sm text-slate-600 leading-relaxed">
                Operating directly across European and North American hubs so individuals and businesses can book, clear customs, and track parcels in one system.
              </p>
            </div>

            <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg bg-white">
              {FAQS.map((item, idx) => {
                const isOpen = openFaq === idx;
                return (
                  <div key={item.q}>
                    <button
                      type="button"
                      onClick={() => setOpenFaq(isOpen ? null : idx)}
                      className="w-full px-5 py-4 text-left flex items-center justify-between gap-4 cursor-pointer"
                    >
                      <span className="text-sm font-semibold text-[#0B1F3A]">{item.q}</span>
                      {isOpen ? (
                        <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                      )}
                    </button>
                    {isOpen && (
                      <div className="px-5 pb-4 text-sm text-slate-600 leading-relaxed">{item.a}</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-6">
            <form
              onSubmit={handleContact}
              className="bg-white border border-slate-200 rounded-lg p-6 space-y-4"
            >
              <h3 className="text-lg font-display font-bold text-[#0B1F3A]">
                Contact Operations & Trade Support
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="contact-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Full Name
                  </label>
                  <input
                    id="contact-name"
                    type="text"
                    required
                    value={contactForm.name}
                    onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label htmlFor="contact-email" className="block text-xs font-medium text-slate-700 mb-1">
                    Email Address
                  </label>
                  <input
                    id="contact-email"
                    type="email"
                    required
                    value={contactForm.email}
                    onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="contact-company" className="block text-xs font-medium text-slate-700 mb-1">
                  Company (Optional)
                </label>
                <input
                  id="contact-company"
                  type="text"
                  value={contactForm.company}
                  onChange={(e) => setContactForm({ ...contactForm, company: e.target.value })}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label htmlFor="contact-msg" className="block text-xs font-medium text-slate-700 mb-1">
                  Message or Shipment Question
                </label>
                <textarea
                  id="contact-msg"
                  rows={4}
                  required
                  value={contactForm.message}
                  onChange={(e) => setContactForm({ ...contactForm, message: e.target.value })}
                  placeholder="Share origin, destination, package weight, or tracking question..."
                  className="w-full p-3 text-sm border border-slate-300 rounded-md"
                />
              </div>
              {contactStatus && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded text-xs text-emerald-800">
                  {contactStatus}
                </div>
              )}
              {contactError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded text-xs text-red-800">
                  {contactError}
                </div>
              )}
              <button
                type="submit"
                className="px-6 py-2.5 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
              >
                Send Inquiry
              </button>
            </form>
          </div>
        </div>
      </section>

      {/* CLEAN FOOTER */}
      <footer className="bg-[#0B1F3A] text-slate-300 py-12">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
            <div className="space-y-3">
              <div className="flex items-center gap-2.5">
                <BrandLogo size={26} variant="dark" />
                <span className="text-lg font-display font-extrabold tracking-tight text-white">NINECARGO</span>
              </div>
              <p className="text-xs font-semibold text-[#EA580C]">Delivering Beyond Borders. · ninecargo.com</p>
              <p className="text-xs leading-relaxed text-slate-400">
                International courier pickup, customs brokerage, and transatlantic parcel delivery.
              </p>
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <ShieldCheck className="w-4 h-4 text-slate-300" />
                <span>GDPR Compliant · Regulated Customs Corridors</span>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-semibold text-white uppercase tracking-wider mb-2">Quick Actions</div>
              <div>
                <button type="button" onClick={onStartShipAction} className="hover:text-white cursor-pointer">
                  Send a Shipment
                </button>
              </div>
              <div>
                <button type="button" onClick={scrollToTrack} className="hover:text-white cursor-pointer">
                  Track Your Shipment
                </button>
              </div>
              <div>
                <button type="button" onClick={scrollToCalculator} className="hover:text-white cursor-pointer">
                  Get a Quote
                </button>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-semibold text-white uppercase tracking-wider mb-2">Primary Hubs</div>
              <div>Frankfurt (FRA-HUB-01)</div>
              <div>Amsterdam & Rotterdam</div>
              <div>London (LHR-CUST-01)</div>
              <div>New York & Toronto</div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-semibold text-white uppercase tracking-wider mb-2">Legal</div>
              <div>
                <button type="button" onClick={() => onOpenLegalModal('privacy')} className="hover:text-white cursor-pointer">
                  Privacy Policy & GDPR
                </button>
              </div>
              <div>
                <button type="button" onClick={() => onOpenLegalModal('terms')} className="hover:text-white cursor-pointer">
                  Terms & Conditions
                </button>
              </div>
            </div>
          </div>

          <div className="pt-6 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-400">
            <span>© {new Date().getFullYear()} NINECARGO International Courier B.V. All rights reserved.</span>
            <span>Europe ↔ United States & Canada Courier Network</span>
          </div>
        </div>
      </footer>
    </>
  );
}
