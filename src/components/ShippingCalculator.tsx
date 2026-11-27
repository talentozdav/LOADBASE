import { useEffect, useState } from 'react';
import { AlertTriangle, Calculator, Check, Info, PackageCheck } from 'lucide-react';
import type {
  CountryInfo,
  PackageCategory,
  QuoteOption,
  ServiceMethodId,
} from '../types/logistics.ts';
import { apiRequest } from '../lib/api.ts';
import type { QuickQuoteTransfer } from './HeroAndTracking.tsx';

interface ShippingCalculatorProps {
  countries: CountryInfo[];
  transferQuote: QuickQuoteTransfer | null;
  onBookQuote: (quote: QuoteOption, formData: CalculatorFormState) => void;
}

export interface CalculatorFormState {
  originCountry: string;
  originCity: string;
  destinationCountry: string;
  destinationCity: string;
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  methodId: ServiceMethodId | '';
  packageCategory: PackageCategory;
  declaredValueUsd: number;
  currency: 'USD' | 'EUR' | 'GBP' | 'CAD';
  isBusinessAccount: boolean;
}

export function ShippingCalculator({
  countries,
  transferQuote,
  onBookQuote,
}: ShippingCalculatorProps) {
  const [form, setForm] = useState<CalculatorFormState>({
    originCountry: 'DE',
    originCity: 'Frankfurt (60549)',
    destinationCountry: 'US',
    destinationCity: 'New York (10017)',
    weightKg: 18,
    lengthCm: 55,
    widthCm: 42,
    heightCm: 36,
    methodId: '',
    packageCategory: 'E-commerce Retail Goods',
    declaredValueUsd: 1200,
    currency: 'USD',
    isBusinessAccount: false,
  });

  const [quotes, setQuotes] = useState<QuoteOption[]>([]);
  const [disclaimer, setDisclaimer] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (transferQuote) {
      setForm((prev) => ({
        ...prev,
        originCountry: transferQuote.originCountry,
        destinationCountry: transferQuote.destinationCountry,
        packageCategory: transferQuote.packageCategory,
      }));
      fetchQuotes({
        ...form,
        originCountry: transferQuote.originCountry,
        destinationCountry: transferQuote.destinationCountry,
        packageCategory: transferQuote.packageCategory,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transferQuote]);

  useEffect(() => {
    fetchQuotes(form);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchQuotes = async (payload: CalculatorFormState) => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{ quotes: QuoteOption[]; disclaimer: string }>('/api/quotes', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setQuotes(data.quotes);
      setDisclaimer(data.disclaimer);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to calculate rates.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    fetchQuotes(form);
  };

  const liveDimAir = Number(((form.lengthCm * form.widthCm * form.heightCm) / 5000).toFixed(2));
  const liveChargeableAir = Math.max(form.weightKg, liveDimAir);

  return (
    <section id="calculator" className="bg-white py-16 lg:py-20 border-b border-slate-200">
      <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="space-y-2 max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8]">
              Configurable Rate Engine
            </p>
            <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-[#0B1F3A]">
              International Shipping & Freight Calculator
            </h2>
            <p className="text-sm sm:text-base text-slate-600">
              Compare air express, consolidated air freight, ocean LCL/FCL, and commercial cargo
              rates with automated dimensional weight and customs brokerage calculation.
            </p>
          </div>
          <div className="text-xs text-slate-500">
            Rate Mode: NINECARGO Proprietary Tariff Engine (Europe ↔ North America)
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Form Column */}
          <form
            onSubmit={handleSubmit}
            className="lg:col-span-5 bg-slate-50 border border-slate-200 rounded-lg p-6 space-y-5"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="calc-orig-c" className="block text-xs font-medium text-slate-700 mb-1">
                  Origin Country
                </label>
                <select
                  id="calc-orig-c"
                  value={form.originCountry}
                  onChange={(e) => setForm({ ...form, originCountry: e.target.value })}
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md"
                >
                  {countries.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name} ({c.code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="calc-orig-city" className="block text-xs font-medium text-slate-700 mb-1">
                  Origin City / Postal Code
                </label>
                <input
                  id="calc-orig-city"
                  type="text"
                  value={form.originCity}
                  onChange={(e) => setForm({ ...form, originCity: e.target.value })}
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md"
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="calc-dest-c" className="block text-xs font-medium text-slate-700 mb-1">
                  Destination Country
                </label>
                <select
                  id="calc-dest-c"
                  value={form.destinationCountry}
                  onChange={(e) => setForm({ ...form, destinationCountry: e.target.value })}
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md"
                >
                  {countries.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name} ({c.code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="calc-dest-city" className="block text-xs font-medium text-slate-700 mb-1">
                  Destination City / Postal Code
                </label>
                <input
                  id="calc-dest-city"
                  type="text"
                  value={form.destinationCity}
                  onChange={(e) => setForm({ ...form, destinationCity: e.target.value })}
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md"
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label htmlFor="calc-wt" className="block text-xs font-medium text-slate-700 mb-1">
                  Weight (kg)
                </label>
                <input
                  id="calc-wt"
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={form.weightKg}
                  onChange={(e) => setForm({ ...form, weightKg: Number(e.target.value) })}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label htmlFor="calc-l" className="block text-xs font-medium text-slate-700 mb-1">
                  Length (cm)
                </label>
                <input
                  id="calc-l"
                  type="number"
                  min="1"
                  value={form.lengthCm}
                  onChange={(e) => setForm({ ...form, lengthCm: Number(e.target.value) })}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label htmlFor="calc-w" className="block text-xs font-medium text-slate-700 mb-1">
                  Width (cm)
                </label>
                <input
                  id="calc-w"
                  type="number"
                  min="1"
                  value={form.widthCm}
                  onChange={(e) => setForm({ ...form, widthCm: Number(e.target.value) })}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label htmlFor="calc-h" className="block text-xs font-medium text-slate-700 mb-1">
                  Height (cm)
                </label>
                <input
                  id="calc-h"
                  type="number"
                  min="1"
                  value={form.heightCm}
                  onChange={(e) => setForm({ ...form, heightCm: Number(e.target.value) })}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <div className="p-3 bg-white border border-slate-200 rounded-md flex items-center justify-between text-xs">
              <span className="text-slate-600">
                Air Dim Weight (L×W×H / 5000):{' '}
                <strong className="font-mono tabular-nums text-slate-900">{liveDimAir} kg</strong>
              </span>
              <span className="text-slate-600">
                Chargeable:{' '}
                <strong className="font-mono tabular-nums text-[#0B1F3A]">{liveChargeableAir} kg</strong>
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="calc-method" className="block text-xs font-medium text-slate-700 mb-1">
                  Shipping Method
                </label>
                <select
                  id="calc-method"
                  value={form.methodId}
                  onChange={(e) => setForm({ ...form, methodId: e.target.value as ServiceMethodId | '' })}
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="">Compare All Available Methods</option>
                  <option value="express_air">International Express Air</option>
                  <option value="standard_international">Standard International Air</option>
                  <option value="air_freight">Air Freight Consolidated</option>
                  <option value="sea_freight">Ocean Container Freight</option>
                  <option value="commercial_cargo">Commercial Cargo & Charter</option>
                </select>
              </div>
              <div>
                <label htmlFor="calc-val" className="block text-xs font-medium text-slate-700 mb-1">
                  Declared Value (USD)
                </label>
                <input
                  id="calc-val"
                  type="number"
                  min="0"
                  step="50"
                  value={form.declaredValueUsd}
                  onChange={(e) => setForm({ ...form, declaredValueUsd: Number(e.target.value) })}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label htmlFor="calc-cat" className="block text-xs font-medium text-slate-700 mb-1">
                  Package Contents / Category
                </label>
                <select
                  id="calc-cat"
                  value={form.packageCategory}
                  onChange={(e) => setForm({ ...form, packageCategory: e.target.value as PackageCategory })}
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="Documents & Parcels">Documents & Parcels</option>
                  <option value="E-commerce Retail Goods">E-commerce Retail Goods</option>
                  <option value="Industrial Machinery & Parts">Industrial Machinery & Parts</option>
                  <option value="Electronics (Non-Hazmat)">Electronics (Non-Hazmat)</option>
                  <option value="Apparel & Textiles">Apparel & Textiles</option>
                  <option value="Medical & Laboratory Supplies">Medical & Laboratory Supplies</option>
                  <option value="Commercial Bulk Pallets">Commercial Bulk Pallets</option>
                  <option value="Restricted / Hazmat Review">Restricted / Hazmat Review</option>
                </select>
              </div>
              <div>
                <label htmlFor="calc-curr" className="block text-xs font-medium text-slate-700 mb-1">
                  Currency
                </label>
                <select
                  id="calc-curr"
                  value={form.currency}
                  onChange={(e) =>
                    setForm({ ...form, currency: e.target.value as CalculatorFormState['currency'] })
                  }
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="USD">USD ($)</option>
                  <option value="EUR">EUR (€)</option>
                  <option value="GBP">GBP (£)</option>
                  <option value="CAD">CAD ($)</option>
                </select>
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={form.isBusinessAccount}
                onChange={(e) => setForm({ ...form, isBusinessAccount: e.target.checked })}
                className="w-4 h-4 rounded border-slate-300 text-[#0B1F3A]"
              />
              <span>Preview Commercial Business Account Tariff (12% Negotiated Tier)</span>
            </label>

            <button
              type="submit"
              disabled={loading}
              className="w-full h-11 inline-flex items-center justify-center gap-2 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md transition-colors cursor-pointer disabled:opacity-60"
            >
              <Calculator className="w-4 h-4" />
              <span>{loading ? 'Calculating Rates...' : 'Calculate Shipping Rates'}</span>
            </button>
          </form>

          {/* Results Column */}
          <div className="lg:col-span-7 space-y-4">
            {error && (
              <div className="p-4 bg-red-50 border border-red-200 rounded-md text-sm text-red-800">
                {error}
              </div>
            )}

            {quotes.map((q) => (
              <div
                key={q.methodId}
                className={`border rounded-lg p-5 transition-colors ${
                  q.blocked
                    ? 'bg-amber-50/40 border-amber-300'
                    : 'bg-white border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span>{q.corridorName}</span>
                      <span aria-hidden="true">·</span>
                      <span>Est. {q.transitEstimate}</span>
                    </div>
                    <h3 className="text-lg font-display font-bold text-[#0B1F3A]">
                      {q.serviceName}
                    </h3>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 pt-1 tabular-nums">
                      <span>Actual: {q.actualWeightKg} kg</span>
                      <span>Dimensional: {q.dimensionalWeightKg} kg</span>
                      <span className="font-semibold text-slate-900">
                        Chargeable: {q.chargeableWeightKg} kg
                      </span>
                    </div>
                  </div>

                  <div className="sm:text-right shrink-0">
                    <div className="text-2xl font-display font-bold text-[#0B1F3A] font-mono tabular-nums">
                      {q.currency} {q.totalUsd.toFixed(2)}
                    </div>
                    <div className="text-xs text-slate-500">
                      {q.quoteId ? `${q.quoteId} · ` : ''}Estimated Total (24h lock)
                    </div>
                  </div>
                </div>

                {/* Fee Breakdown Strip */}
                <div className="mt-4 pt-3 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-6 gap-3 text-xs tabular-nums">
                  <div>
                    <span className="text-slate-500 block">Base Freight</span>
                    <span className="font-mono font-medium text-slate-900">{q.baseFreightUsd.toFixed(2)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Fuel Surcharge</span>
                    <span className="font-mono font-medium text-slate-900">{q.fuelSurchargeUsd.toFixed(2)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Handling</span>
                    <span className="font-mono font-medium text-slate-900">{(q.handlingFeeUsd ?? 0).toFixed(2)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Customs Filing</span>
                    <span className="font-mono font-medium text-slate-900">{q.customsBrokerageUsd.toFixed(2)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Est. Duties/Tax</span>
                    <span className="font-mono font-medium text-slate-900">{(q.taxesUsd ?? 0).toFixed(2)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Insurance / Disc.</span>
                    <span className="font-mono font-medium text-slate-900">
                      {q.insuranceUsd.toFixed(2)}{' '}
                      {q.businessDiscountUsd > 0 && (
                        <span className="text-emerald-700">(-{q.businessDiscountUsd.toFixed(2)})</span>
                      )}
                    </span>
                  </div>
                </div>

                {q.complianceAlerts.length > 0 && (
                  <div className="mt-3 p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 space-y-1">
                    {q.complianceAlerts.map((alert) => (
                      <div key={alert} className="flex items-start gap-2">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                        <span>{alert}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500">
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Includes Commercial Invoice, Packing List & Waybill PDFs</span>
                  </div>
                  <button
                    type="button"
                    disabled={q.blocked}
                    onClick={() => onBookQuote(q, form)}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <PackageCheck className="w-4 h-4" />
                    <span>{q.blocked ? 'Compliance Review Required' : 'Book This Shipment'}</span>
                  </button>
                </div>
              </div>
            ))}

            {disclaimer && (
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-md flex items-start gap-3 text-xs text-slate-600 leading-relaxed">
                <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                <div>
                  <strong className="text-slate-800">Customs, Duties & Rate Engine Notice: </strong>
                  {disclaimer}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
