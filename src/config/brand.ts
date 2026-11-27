export const BRAND_CONFIG = {
  companyName: 'NINECARGO',
  legalEntity: 'NINECARGO International Courier B.V.',
  tagline: 'Delivering Beyond Borders.',
  domain: 'ninecargo.com',
  canonicalOrigin: 'https://ninecargo.com',
  supportEmail: 'support@ninecargo.com',
  legacyTrackingPrefix: 'LBZ',
  storageBuckets: {
    documents: 'loadbaze-documents' as const,
    images: 'loadbaze-shipment-images' as const,
  },
} as const;
