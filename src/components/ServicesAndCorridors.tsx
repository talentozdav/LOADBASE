import { useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Globe2,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import type { CountryInfo } from '../types/logistics.ts';
import { apiRequest } from '../lib/api.ts';
import { BrandLogo } from './BrandLogo.tsx';

interface ServicesAndCorridorsProps {
  countries: CountryInfo[];
  onSelectCorridor: (originCode: string, destCode: string) => void;
  onOpenBusinessRegister: () => void;
  onOpenLegalModal: (doc: 'privacy' | 'terms') => void;
}

const ALL_SERVICES = [
  {
    num: '01',
    title: 'International Express Shipping',
    detail: '1–3 business day door-to-door air express across Europe, the United States, and Canada with priority customs release.',
  },
  {
    num: '02',
    title: 'Standard International Shipping',
    detail: 'Predictable 4–6 business day international parcel delivery balancing tariff efficiency with full 15-stage tracking.',
  },
  {
    num: '03',
    title: 'Air Freight',
    detail: 'Consolidated ULD and priority airport-to-airport air cargo departing daily from Frankfurt, Amsterdam, London, and JFK.',
  },
  {
    num: '04',
    title: 'Sea Freight',
    detail: 'Weekly LCL consolidation and FCL 20ft/40ft ocean container sailings connecting Rotterdam, Antwerp, and North American ports.',
  },
  {
    num: '05',
    title: 'Commercial Cargo',
    detail: 'Dedicated palletized freight lanes, bonded transit, and heavy industrial equipment handling with Incoterms flexibility.',
  },
  {
    num: '06',
    title: 'E-commerce Fulfillment',
    detail: 'Automated EU/US order fulfillment, pick-and-pack warehousing, IOSS VAT compliance, and NINECARGO barcode label dispatch.',
  },
  {
    num: '07',
    title: 'Door-to-Door Delivery',
    detail: 'Scheduled shipper dock pickups, transatlantic linehaul, and final-mile commercial or residential signature delivery.',
  },
  {
    num: '08',
    title: 'Customs Clearance',
    detail: 'In-house licensed customs brokerage for HS classification, CN23/AED filings, Commercial Invoices, and duty settlement.',
  },
  {
    num: '09',
    title: 'Warehousing & Distribution',
    detail: 'Bonded and climate-controlled distribution hubs in Rotterdam, Frankfurt, Newark, and Toronto for regional inventory staging.',
  },
];

const WHY_CHOOSE_US = [
  {
    title: 'Transparent Shipping Costs',
    detail: 'Itemized base freight, dimensional weight, fuel surcharge, and customs brokerage fees shown upfront before dispatch.',
  },
  {
    title: 'Europe ↔ North America Network',
    detail: 'Direct transatlantic corridors linking major hubs across Europe, the United States, and Canada.',
  },
  {
    title: '15-Stage Proprietary Tracking',
    detail: 'Every parcel and pallet is scanned from booking and collection through export customs, linehaul, import clearance, and proof of delivery.',
  },
  {
    title: 'Secure Cargo Handling',
    detail: 'Tamper-evident ULD sealing, prohibited-goods compliance screening, and optional declared-value cargo protection.',
  },
  {
    title: 'Dedicated Operations Support',
    detail: 'Direct escalation paths for customs inquiries, dock pickups, and commercial cargo claims inside your portal.',
  },
  {
    title: 'Reliable Transit Estimates',
    detail: 'Corridor-calibrated transit windows backed by scheduled air uplifts and fixed weekly ocean departures.',
  },
];

const TESTIMONIALS = [
  {
    quote:
      'Moving precision optical assemblies from Frankfurt to New York used to stall for days at customs. With NINECARGO pre-filing our HS codes and commercial invoices automatically, average clearance dropped from 62 hours to under 14 hours.',
    name: 'Henrik Lindqvist',
    role: 'VP Supply Chain, Kestrel Precision Optics GmbH (Frankfurt)',
    metric: '14h average JFK clearance across 180+ transatlantic shipments',
  },
  {
    quote:
      'Consolidating our Lyon apparel pallets through Rotterdam Europort into Toronto cut our per-unit landed freight cost by 22% while keeping every Bill of Lading and packing list accessible to our finance team in one portal.',
    name: 'Sophie Laurent',
    role: 'Head of Export Operations, Atelier Laurent Retail (Lyon)',
    metric: '22% landed cost reduction on EU-to-Canada ocean lanes',
  },
  {
    quote:
      'Routing calibrated diagnostic kits from Dublin and London directly into our Chicago depot under one courier chain of custody eliminated third-party handoffs and gave hospital labs reliable next-day delivery.',
    name: 'Liam Byrne',
    role: 'Director of Fulfillment, Atlantic MedTech Ireland (Dublin)',
    metric: '99.4% on-schedule delivery across EU–US Midwest courier lanes',
  },
];

const FAQS = [
  {
    q: 'How is dimensional (volumetric) weight calculated for international air and sea shipments?',
    a: 'For Express and Standard Air shipments, dimensional weight is calculated as (Length × Width × Height in cm) ÷ 5,000. For Consolidated Air Freight we use a 6,000 divisor, and for Ocean LCL we calculate volumetric equivalence. Billable weight is whichever is greater between actual scale weight and dimensional weight.',
  },
  {
    q: 'Which customs documents are generated automatically when I book a shipment?',
    a: 'Every international booking generates downloadable PDFs for Commercial Invoices, Pro Forma Invoices, Packing Lists, CN23 Customs Declarations, Air Waybills (AWB) or Ocean Bills of Lading (BOL), Dispatch Labels, and Proof of Delivery certificates once delivered.',
  },
  {
    q: 'How does NINECARGO calculate shipping rates and manage international transit?',
    a: 'The calculator runs NINECARGO’s proprietary Europe ↔ North America courier tariff engine across our own collection couriers, sorting hubs, customs centers, and local delivery depots, supported by scheduled commercial air and ocean linehaul partnerships.',
  },
  {
    q: 'What commercial features are available for e-commerce brands and exporters?',
    a: 'Business accounts unlock negotiated tier discounts, bulk shipment creation via CSV upload, multi-location pickup scheduling, consolidated monthly invoice tracking, and API key readiness.',
  },
];

const REGION_FILTERS = ['All Regions', 'Europe', 'North America'] as const;

export function ServicesAndCorridors({
  countries,
  onSelectCorridor,
  onOpenBusinessRegister,
  onOpenLegalModal,
}: ServicesAndCorridorsProps) {
  const [regionFilter, setRegionFilter] = useState<(typeof REGION_FILTERS)[number]>('All Regions');
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [newsletterEmail, setNewsletterEmail] = useState('');
  const [newsletterStatus, setNewsletterStatus] = useState<string | null>(null);
  const [contactForm, setContactForm] = useState({ name: '', email: '', company: '', message: '' });
  const [contactStatus, setContactStatus] = useState<string | null>(null);
  const [contactError, setContactError] = useState<string | null>(null);

  const visibleCountries =
    regionFilter === 'All Regions'
      ? countries
      : countries.filter((c) => c.region === regionFilter);

  const handleNewsletter = async (e: React.FormEvent) => {
    e.preventDefault();
    setNewsletterStatus(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/newsletter', {
        method: 'POST',
        body: JSON.stringify({ email: newsletterEmail }),
      });
      setNewsletterStatus(res.message);
      setNewsletterEmail('');
    } catch (err: unknown) {
      setNewsletterStatus(err instanceof Error ? err.message : 'Subscription failed.');
    }
  };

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

  return (
    <>
      {/* SERVICES SECTION (Bento + 9 Services Directory) */}
      <section id="services" className="bg-slate-50 py-16 lg:py-20 border-b border-slate-200">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 space-y-12">
          <div className="max-w-2xl space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8]">
              Global Capabilities
            </p>
            <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-[#0B1F3A]">
              International Freight, Parcel & Customs Services
            </h2>
            <p className="text-sm sm:text-base text-slate-600">
              Engineered for individuals, online retailers, importers, and multinational supply chains.
            </p>
          </div>

          {/* Visual Bento Grid for Core Modes */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <article className="bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
              <div className="aspect-[4/3] bg-slate-200 overflow-hidden">
                <img
                  src="/src/assets/images/service_air_cargo_hub_1795644433967.jpg"
                  alt="Automated European air parcel sorting and e-commerce fulfillment facility"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="p-6 space-y-2 flex-1 flex flex-col justify-between">
                <div>
                  <p className="text-xs text-slate-500">Air Express · E-Commerce Fulfillment</p>
                  <h3 className="text-lg font-display font-bold text-[#0B1F3A] mt-1">
                    Automated Hub Sorting & Express Air
                  </h3>
                  <p className="text-sm text-slate-600 mt-2 leading-relaxed">
                    Daily air uplifts from Frankfurt, Amsterdam, and London to JFK, Newark, and Toronto with automated barcode manifests.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectCorridor('DE', 'US')}
                  className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  <span>Quote Express Lane</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </article>

            <article className="bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
              <div className="aspect-[4/3] bg-slate-200 overflow-hidden">
                <img
                  src="/src/assets/images/service_ocean_container_1795644433485.jpg"
                  alt="Ocean container freight vessel navigating the North Atlantic corridor"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="p-6 space-y-2 flex-1 flex flex-col justify-between">
                <div>
                  <p className="text-xs text-slate-500">Sea Freight · LCL & FCL Containers</p>
                  <h3 className="text-lg font-display font-bold text-[#0B1F3A] mt-1">
                    Transatlantic Maritime Container Lanes
                  </h3>
                  <p className="text-sm text-slate-600 mt-2 leading-relaxed">
                    Fixed weekly vessel departures linking Rotterdam, Antwerp, and Le Havre with United States and Canadian East Coast ports.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectCorridor('NL', 'CA')}
                  className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  <span>Quote Ocean Freight</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </article>

            <article className="bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
              <div className="aspect-[4/3] bg-slate-200 overflow-hidden">
                <img
                  src="/src/assets/images/service_customs_port_1795644433936.jpg"
                  alt="Intermodal port gantry cranes and customs bonded terminal"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="p-6 space-y-2 flex-1 flex flex-col justify-between">
                <div>
                  <p className="text-xs text-slate-500">Customs Clearance · Intermodal Warehousing</p>
                  <h3 className="text-lg font-display font-bold text-[#0B1F3A] mt-1">
                    Bonded Customs & Port Distribution
                  </h3>
                  <p className="text-sm text-slate-600 mt-2 leading-relaxed">
                    Pre-arrival electronic customs brokerage, HS classification verification, and rail-to-door commercial cargo drayage.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectCorridor('GB', 'US')}
                  className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  <span>Quote Commercial Cargo</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </article>
          </div>

          {/* Complete 9-Service Structured Directory */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-6 pt-4 border-t border-slate-200">
            {ALL_SERVICES.map((svc) => (
              <div key={svc.num} className="space-y-1.5 py-2">
                <h3 className="text-base font-display font-semibold text-[#0B1F3A]">
                  <span className="font-mono text-xs text-[#EA580C] mr-2 tabular-nums">{svc.num}.</span>
                  {svc.title}
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">{svc.detail}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* WHY CHOOSE US + ADJACENT TESTIMONIALS */}
      <section className="bg-white py-16 lg:py-20 border-b border-slate-200">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 space-y-14">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-4 space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8]">
                Operational Standards
              </p>
              <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-[#0B1F3A]">
                Why Global Shippers Standardize on NINECARGO
              </h2>
              <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
                Built to pair legacy carrier reliability with transparent pricing, instant customs documentation, and unified role-based operations.
              </p>
            </div>

            <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-6">
              {WHY_CHOOSE_US.map((item) => (
                <div key={item.title} className="p-5 border border-slate-200 rounded-lg bg-slate-50/50 space-y-1.5">
                  <h3 className="text-base font-display font-semibold text-[#0B1F3A]">{item.title}</h3>
                  <p className="text-sm text-slate-600 leading-relaxed">{item.detail}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Client Proof Adjacent to Claims */}
          <div className="pt-10 border-t border-slate-200 space-y-6">
            <h3 className="text-xl font-display font-bold text-[#0B1F3A]">
              Verified Corridor Performance Across Commercial Clients
            </h3>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {TESTIMONIALS.map((t) => (
                <blockquote
                  key={t.name}
                  className="p-6 bg-slate-50 border border-slate-200 rounded-lg flex flex-col justify-between space-y-4"
                >
                  <p className="text-sm text-slate-700 leading-relaxed">“{t.quote}”</p>
                  <footer className="pt-4 border-t border-slate-200 space-y-1">
                    <div className="text-xs font-semibold text-[#1D4ED8]">{t.metric}</div>
                    <div className="text-sm font-semibold text-[#0B1F3A]">{t.name}</div>
                    <div className="text-xs text-slate-500">{t.role}</div>
                  </footer>
                </blockquote>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* SHIPPING DESTINATIONS & CORRIDORS */}
      <section className="bg-slate-50 py-16 lg:py-20 border-b border-slate-200">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8]">
                Global Trade Corridors
              </p>
              <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-[#0B1F3A]">
                Supported Shipping Destinations & Primary Hubs
              </h2>
              <p className="text-sm text-slate-600">
                Primary transatlantic lanes connecting Europe ↔ United States & Canada through NINECARGO collection hubs, sorting centers, customs desks, and local delivery depots.
              </p>
            </div>

            {/* Interactive Region Filter Tabs */}
            <div className="flex flex-wrap gap-1 p-1 bg-slate-200/70 rounded-lg">
              {REGION_FILTERS.map((reg) => (
                <button
                  key={reg}
                  type="button"
                  onClick={() => setRegionFilter(reg)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    regionFilter === reg
                      ? 'bg-white text-[#0B1F3A] shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {reg}
                </button>
              ))}
            </div>
          </div>

          {/* Primary Corridor Quick-Jump Row */}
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

          {/* Country Directory Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {visibleCountries.map((c) => (
              <div
                key={c.code}
                className="p-4 bg-white border border-slate-200 rounded-lg flex flex-col justify-between gap-3"
              >
                <div>
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span>{c.region}</span>
                    <span className="font-mono font-semibold text-[#0B1F3A]">{c.code}</span>
                  </div>
                  <h3 className="text-base font-display font-bold text-[#0B1F3A] mt-1">{c.name}</h3>
                  <p className="text-xs text-slate-600 mt-1">{c.primaryHub}</p>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
                  <span className="text-slate-500">
                    {c.customsRequired ? 'Customs Filing Req.' : 'EU Single Market'}
                  </span>
                  <button
                    type="button"
                    onClick={() => onSelectCorridor(c.code === 'US' ? 'DE' : 'US', c.code)}
                    className="font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                  >
                    Quote Lane
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* BUSINESS SOLUTIONS */}
      <section id="business" className="bg-white py-16 lg:py-20 border-b border-slate-200">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8]">
                Commercial Freight Programs
              </p>
              <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-[#0B1F3A]">
                Enterprise & Business Shipping Solutions
              </h2>
              <p className="text-sm sm:text-base text-slate-600">
                Purpose-built workflows for high-volume merchants, wholesalers, and cross-border trade teams.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenBusinessRegister}
              className="px-5 py-2.5 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              Open Business Account
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            {[
              {
                title: 'E-Commerce Businesses',
                desc: 'Bulk CSV order import, automated tracking notifications, IOSS/DDP landed-cost clarity, and warehouse fulfillment.',
              },
              {
                title: 'Wholesale Distributors',
                desc: 'Multi-origin pickup scheduling, palletized air/ocean consolidation, and volume-tiered freight rate discounts.',
              },
              {
                title: 'Importers & Exporters',
                desc: 'Automated Commercial Invoices, Pro Forma Invoices, Packing Lists, HS code screening, and AWB/BOL PDFs.',
              },
              {
                title: 'Corporate Customers',
                desc: 'Consolidated monthly billing statements, multi-user account oversight, audit logs, and REST API integration readiness.',
              },
            ].map((sol) => (
              <div key={sol.title} className="p-6 border border-slate-200 rounded-lg bg-slate-50/40 space-y-3">
                <Globe2 className="w-5 h-5 text-[#EA580C]" />
                <h3 className="text-lg font-display font-bold text-[#0B1F3A]">{sol.title}</h3>
                <p className="text-sm text-slate-600 leading-relaxed">{sol.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* FAQS & ABOUT / CONTACT SECTION */}
      <section id="contact" className="bg-slate-50 py-16 lg:py-20 border-b border-slate-200">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-12">
          {/* Left: About & FAQs */}
          <div className="lg:col-span-6 space-y-8">
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8]">
                About NINECARGO & FAQ
              </p>
              <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-[#0B1F3A]">
                Delivering Beyond Borders.
              </h2>
              <p className="text-sm text-slate-600 leading-relaxed">
                Operating across major European gateways (Frankfurt, Rotterdam, London, Paris) and North American hubs (New York, Toronto), NINECARGO pairs physical courier collection and sorting with digital customs compliance.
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

          {/* Right: Contact Desk & Newsletter */}
          <div className="lg:col-span-6 space-y-6">
            <form
              onSubmit={handleContact}
              className="bg-white border border-slate-200 rounded-lg p-6 space-y-4"
            >
              <h3 className="text-lg font-display font-bold text-[#0B1F3A]">
                Speak with Our International Trade Desk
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
                    Work Email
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
                  Shipment or Corridor Inquiry
                </label>
                <textarea
                  id="contact-msg"
                  rows={3}
                  required
                  value={contactForm.message}
                  onChange={(e) => setContactForm({ ...contactForm, message: e.target.value })}
                  placeholder="Share origin, destination, cargo weight, or commercial volume needs..."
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
                className="px-5 py-2.5 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
              >
                Send Inquiry
              </button>
            </form>

            {/* Newsletter */}
            <form
              onSubmit={handleNewsletter}
              className="bg-[#0B1F3A] text-white rounded-lg p-6 space-y-3"
            >
              <div className="flex items-center gap-2 text-sm font-display font-semibold">
                <Mail className="w-4 h-4 text-[#EA580C]" />
                <span>Trade Lane & Customs Regulatory Briefings</span>
              </div>
              <p className="text-xs text-slate-300">
                Receive monthly EU-US customs rule updates, port transit advisories, and seasonal peak capacity alerts.
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="email"
                  required
                  value={newsletterEmail}
                  onChange={(e) => setNewsletterEmail(e.target.value)}
                  placeholder="you@company.com"
                  aria-label="Newsletter email address"
                  className="flex-1 h-10 px-3 text-sm bg-white text-slate-900 rounded-md"
                />
                <button
                  type="submit"
                  className="h-10 px-5 text-sm font-semibold bg-[#EA580C] hover:bg-[#C2410C] text-white rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Subscribe
                </button>
              </div>
              {newsletterStatus && <p className="text-xs text-emerald-300">{newsletterStatus}</p>}
            </form>
          </div>
        </div>
      </section>

      {/* COMPREHENSIVE FOOTER */}
      <footer className="bg-[#0B1F3A] text-slate-300 py-12">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
            <div className="space-y-3">
              <div className="flex items-center gap-2.5">
                <BrandLogo size={26} variant="dark" />
                <span className="text-lg font-display font-extrabold tracking-tight text-white">NINECARGO</span>
              </div>
              <p className="text-xs font-semibold text-[#EA580C]">Delivering Beyond Borders. · https://ninecargo.com</p>
              <p className="text-xs leading-relaxed text-slate-400">
                International parcel delivery, Europe-to-America express courier lanes, customs brokerage, and global logistics infrastructure.
              </p>
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <ShieldCheck className="w-4 h-4 text-slate-300" />
                <span>HTTPS Canonical · GDPR Compliant · Regulated Courier Lanes</span>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-semibold text-white uppercase tracking-wider mb-2">Core Corridors</div>
              <div>Europe → United States</div>
              <div>Europe → Canada</div>
              <div>United States & Canada → Europe</div>
              <div>United States ↔ Canada Express</div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-semibold text-white uppercase tracking-wider mb-2">Services</div>
              <div>International Express Courier</div>
              <div>Standard International Parcel</div>
              <div>Customs Brokerage & CN23</div>
              <div>E-Commerce Fulfillment & Warehousing</div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-semibold text-white uppercase tracking-wider mb-2">Compliance & Legal</div>
              <div>
                <button type="button" onClick={() => onOpenLegalModal('privacy')} className="hover:text-white cursor-pointer">
                  Privacy Policy & GDPR Controls
                </button>
              </div>
              <div>
                <button type="button" onClick={() => onOpenLegalModal('terms')} className="hover:text-white cursor-pointer">
                  Terms & Conditions of Carriage
                </button>
              </div>
              <div>https://ninecargo.com · Rotterdam · Frankfurt · New York · Toronto</div>
            </div>
          </div>

          <div className="pt-6 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-400">
            <span>© {new Date().getFullYear()} NINECARGO International Courier B.V. (ninecargo.com). All rights reserved.</span>
            <span>Independent Europe ↔ North America courier operations powered by NINECARGO Tracking Engine.</span>
          </div>
        </div>
      </footer>
    </>
  );
}
