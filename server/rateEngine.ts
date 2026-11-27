import crypto from 'node:crypto';
import type {
  ComplianceRule,
  CountryInfo,
  QuoteInput,
  QuoteOption,
  ServiceRateConfig,
  ZoneMultiplierConfig,
} from '../src/types/logistics.ts';

export const COUNTRIES: CountryInfo[] = [
  { code: 'GB', name: 'United Kingdom', region: 'Europe', zone: 'EU_NON_EU', customsRequired: true, primaryHub: 'London Heathrow Cargo Hub (LHR)', currency: 'GBP' },
  { code: 'DE', name: 'Germany', region: 'Europe', zone: 'EU_CORE', customsRequired: false, primaryHub: 'Frankfurt CargoCity Hub (FRA)', currency: 'EUR' },
  { code: 'FR', name: 'France', region: 'Europe', zone: 'EU_CORE', customsRequired: false, primaryHub: 'Paris Charles de Gaulle Hub (CDG)', currency: 'EUR' },
  { code: 'NL', name: 'Netherlands', region: 'Europe', zone: 'EU_CORE', customsRequired: false, primaryHub: 'Rotterdam Europort & Schiphol Hub (AMS)', currency: 'EUR' },
  { code: 'ES', name: 'Spain', region: 'Europe', zone: 'EU_CORE', customsRequired: false, primaryHub: 'Madrid Barajas Freight Terminal (MAD)', currency: 'EUR' },
  { code: 'IT', name: 'Italy', region: 'Europe', zone: 'EU_CORE', customsRequired: false, primaryHub: 'Milan Malpensa Cargo Terminal (MXP)', currency: 'EUR' },
  { code: 'BE', name: 'Belgium', region: 'Europe', zone: 'EU_CORE', customsRequired: false, primaryHub: 'Antwerp Port & Brussels Air Hub (BRU)', currency: 'EUR' },
  { code: 'CH', name: 'Switzerland', region: 'Europe', zone: 'EU_NON_EU', customsRequired: true, primaryHub: 'Zurich Freight Clearance Center (ZRH)', currency: 'CHF' },
  { code: 'IE', name: 'Ireland', region: 'Europe', zone: 'EU_CORE', customsRequired: false, primaryHub: 'Dublin Airport Cargo Terminal (DUB)', currency: 'EUR' },
  { code: 'AT', name: 'Austria', region: 'Europe', zone: 'EU_CORE', customsRequired: false, primaryHub: 'Vienna International Freight Hub (VIE)', currency: 'EUR' },
  { code: 'US', name: 'United States', region: 'North America', zone: 'NA_CORE', customsRequired: true, primaryHub: 'Newark Liberty, JFK & Chicago Gateway (JFK)', currency: 'USD' },
  { code: 'CA', name: 'Canada', region: 'North America', zone: 'NA_CORE', customsRequired: true, primaryHub: 'Toronto Pearson International Hub (YYZ)', currency: 'CAD' },
];

const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD'] as const;
const FX_MULTIPLIERS: Record<(typeof SUPPORTED_CURRENCIES)[number], number> = {
  USD: 1,
  EUR: 0.92,
  GBP: 0.79,
  CAD: 1.38,
};

export function getCountry(code: string): CountryInfo {
  return COUNTRIES.find((c) => c.code === code) || COUNTRIES[0];
}

export function calculateQuotes(
  input: QuoteInput,
  rates: ServiceRateConfig[],
  zones: ZoneMultiplierConfig[],
  compliance: ComplianceRule
): QuoteOption[] {
  const origin = getCountry(input.originCountry);
  const destination = getCountry(input.destinationCountry);
  const actualWeight = Math.max(0.5, Number(input.weightKg) || 1);
  const length = Math.max(1, Number(input.lengthCm) || 20);
  const width = Math.max(1, Number(input.widthCm) || 15);
  const height = Math.max(1, Number(input.heightCm) || 10);
  const declaredValue = Math.max(0, Number(input.declaredValueUsd) || 0);
  const currency: (typeof SUPPORTED_CURRENCIES)[number] = SUPPORTED_CURRENCIES.includes(
    input.currency as (typeof SUPPORTED_CURRENCIES)[number]
  )
    ? (input.currency as (typeof SUPPORTED_CURRENCIES)[number])
    : 'USD';
  const fx = FX_MULTIPLIERS[currency];

  const matchingZone =
    zones.find(
      (z) =>
        z.active &&
        ((z.originRegion === origin.region && z.destinationRegion === destination.region) ||
          (z.originRegion === destination.region && z.destinationRegion === origin.region))
    ) || {
      id: 'default-intl',
      originRegion: origin.region,
      destinationRegion: destination.region,
      corridorName: `${origin.region} ↔ ${destination.region} Corridor`,
      multiplier: origin.region === destination.region ? 0.85 : 1.35,
      transitAdjustmentDays: origin.region === destination.region ? 0 : 2,
      active: true,
    };

  const alerts: string[] = [];
  let blocked = false;

  if (
    compliance.restrictedCountries.includes(origin.code) ||
    compliance.restrictedCountries.includes(destination.code)
  ) {
    alerts.push('Destination or origin requires export control clearance before dispatch.');
    blocked = true;
  }

  if (input.packageCategory === 'Restricted / Hazmat Review') {
    alerts.push('Dangerous goods / hazmat classification requires certified IATA/IMDG declaration.');
    blocked = true;
  }

  const lowerCategory = input.packageCategory.toLowerCase();
  for (const kw of compliance.prohibitedKeywords) {
    if (lowerCategory.includes(kw.toLowerCase())) {
      alerts.push(`Item category flagged under prohibited/restricted goods policy (${kw}).`);
      blocked = true;
    }
  }

  if (declaredValue >= compliance.highValueThresholdUsd) {
    alerts.push(
      `High-value cargo ($${declaredValue.toLocaleString()}) requires Commercial Invoice + mandatory HS classification.`
    );
  }

  const isIntraEuFree =
    origin.zone === 'EU_CORE' && destination.zone === 'EU_CORE' && origin.code !== destination.code;
  const customsApplies = !isIntraEuFree && origin.code !== destination.code;

  const activeRates = rates.filter((r) => {
    if (!r.active) return false;
    if (input.methodId && r.id !== input.methodId) return false;
    return true;
  });

  if (activeRates.length === 0) {
    return [];
  }

  const quoteExpiresAt = new Date(Date.now() + 24 * 3600_000).toISOString();

  return activeRates.map((rate) => {
    const dimWeight = Number(((length * width * height) / rate.dimDivisor).toFixed(2));
    const chargeableWeight = Number(Math.max(actualWeight, dimWeight).toFixed(2));

    const overWeightNote =
      chargeableWeight > rate.maxWeightKg
        ? [...alerts, `Exceeds single-piece ${rate.maxWeightKg} kg limit; requires palletized consolidation.`]
        : [...alerts];

    const baseFreightUsd = Number(
      ((rate.baseFeeUsd + chargeableWeight * rate.perKgUsd) * matchingZone.multiplier).toFixed(2)
    );
    const fuelSurchargeUsd = Number(((baseFreightUsd * rate.fuelSurchargePct) / 100).toFixed(2));
    const handlingFeeUsd = chargeableWeight > 30 ? Number((14.5 + (chargeableWeight - 30) * 0.25).toFixed(2)) : 6.5;
    const customsFeeUsd = customsApplies ? rate.customsBrokerageUsd : 0;
    const insuranceUsd = declaredValue > 100 ? Number(Math.max(12, declaredValue * 0.012).toFixed(2)) : 0;
    // Estimated customs duty/VAT reserve when cross-border customs applies and declared value > de minimis
    const taxesUsd =
      customsApplies && declaredValue > 200
        ? Number((declaredValue * 0.045).toFixed(2))
        : 0;

    const subtotalUsd = baseFreightUsd + fuelSurchargeUsd + handlingFeeUsd + customsFeeUsd + insuranceUsd + taxesUsd;
    const discountPct = input.isBusinessAccount
      ? Math.min(35, Math.max(0, input.negotiatedDiscountPct ?? 12))
      : 0;
    const businessDiscountUsd = Number((((baseFreightUsd + fuelSurchargeUsd) * discountPct) / 100).toFixed(2));
    const totalUsd = Number(Math.max(15, subtotalUsd - businessDiscountUsd).toFixed(2));

    const minDays = Math.max(1, rate.minTransitDays + matchingZone.transitAdjustmentDays);
    const maxDays = Math.max(minDays + 1, rate.maxTransitDays + matchingZone.transitAdjustmentDays);

    return {
      quoteId: `QT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      quoteExpiresAt,
      methodId: rate.id,
      serviceName: rate.name,
      transitEstimate: `${minDays}–${maxDays} business days`,
      minTransitDays: minDays,
      maxTransitDays: maxDays,
      actualWeightKg: Number(actualWeight.toFixed(2)),
      dimensionalWeightKg: dimWeight,
      chargeableWeightKg: chargeableWeight,
      currency,
      baseFreightUsd: Number((baseFreightUsd * fx).toFixed(2)),
      fuelSurchargeUsd: Number((fuelSurchargeUsd * fx).toFixed(2)),
      handlingFeeUsd: Number((handlingFeeUsd * fx).toFixed(2)),
      customsBrokerageUsd: Number((customsFeeUsd * fx).toFixed(2)),
      insuranceUsd: Number((insuranceUsd * fx).toFixed(2)),
      taxesUsd: Number((taxesUsd * fx).toFixed(2)),
      businessDiscountUsd: Number((businessDiscountUsd * fx).toFixed(2)),
      totalUsd: Number((totalUsd * fx).toFixed(2)),
      corridorName: matchingZone.corridorName,
      rateSource: 'ninecargo_tariff_table',
      isEstimated: true,
      complianceAlerts: overWeightNote,
      blocked,
    };
  });
}
